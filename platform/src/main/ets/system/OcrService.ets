/**
 * 图片文字识别（Core Vision Kit · textRecognition，2026-12-07）。
 *
 * 相册、扫描组件与内存图片预览共享端侧文字识别。只返回正文，不记录图片、路径、data URL 或识别结果。
 */
import { image } from '@kit.ImageKit';
import { photoAccessHelper } from '@kit.MediaLibraryKit';
import { textRecognition } from '@kit.CoreVisionKit';
import { fileIo as fs } from '@kit.CoreFileKit';
import { util } from '@kit.ArkTS';
import type { BusinessError } from '@kit.BasicServicesKit';
import { MAX_ATTACHMENT_BYTES } from './FilePicker';

export class OcrService {
  /** 保留 Web 面板的原有返回类型，调用方处理系统识别异常。 */
  static async pickAndRecognize(): Promise<string> {
    return (await OcrService.pickImageText()) ?? '';
  }

  /** 区分用户取消（undefined）、图片无文字（空串）和识别异常。 */
  static async pickImageText(current?: () => boolean): Promise<string | undefined> {
    const picker = new photoAccessHelper.PhotoViewPicker();
    const options: photoAccessHelper.PhotoSelectOptions = {
      MIMEType: photoAccessHelper.PhotoViewMIMETypes.IMAGE_TYPE,
      maxSelectNumber: 1,
    };
    const result: photoAccessHelper.PhotoSelectResult | undefined =
      await picker.select(options).catch((error: BusinessError): undefined => {
        if (error.code === 13900020 || (error.message ?? '').toLowerCase().includes('cancel')) {
          return undefined;
        }
        throw new Error('Photo picker failed: ' + error.code);
      });
    const uris: string[] = result?.photoUris ?? [];
    if (uris.length === 0 || (current !== undefined && !current())) {
      return undefined;
    }
    const file = fs.openSync(uris[0], fs.OpenMode.READ_ONLY);
    try {
      return await OcrService.recognizeFile(file.fd);
    } finally {
      fs.closeSync(file);
    }
  }

  /** 描述符归调用方。逐页解码并释放，避免大幅扫描件同时驻留多张位图。 */
  static async recognizeFile(fd: number): Promise<string> {
    const source: image.ImageSource = image.createImageSource(fd);
    return await OcrService.recognizeSource(source, (): boolean => true);
  }

  /**
   * 识别已加载到内存的图片 data URL。仅接受消息图片白名单内的规范 base64，
   * 按 16 MiB 原始字节上限校验，不写临时文件；无文字或请求过期返回空串，失败抛出异常。
   */
  static async recognizeDataUrl(source: string, current: () => boolean): Promise<string> {
    if (!current()) {
      return '';
    }
    const payload: string = OcrService.dataUrlPayload(source);
    const expected: number = OcrService.dataUrlByteLength(payload);
    let decoded: Uint8Array;
    try {
      decoded = await new util.Base64Helper().decode(payload);
    } catch (err) {
      if (!current()) {
        return '';
      }
      throw new Error('Image data URL decode failed');
    }
    if (!current()) {
      return '';
    }
    if (decoded.byteLength !== expected) {
      throw new Error('Invalid image data URL');
    }
    const backing = decoded.buffer;
    let buffer: ArrayBuffer;
    if (backing instanceof ArrayBuffer && decoded.byteOffset === 0 && backing.byteLength === decoded.byteLength) {
      buffer = backing;
    } else {
      buffer = new ArrayBuffer(decoded.byteLength);
      new Uint8Array(buffer).set(decoded);
    }
    let imageSource: image.ImageSource;
    try {
      imageSource = image.createImageSource(buffer);
    } catch (err) {
      if (!current()) {
        return '';
      }
      throw new Error('Image data URL decode failed');
    }
    try {
      return await OcrService.recognizeSource(imageSource, current);
    } catch (err) {
      if (!current()) {
        return '';
      }
      throw new Error('Image recognition failed');
    }
  }

  /** 校验 data URL 前缀与规范 base64，限制解码后字节数不超过端侧附件上限。 */
  private static dataUrlPayload(source: string): string {
    const prefixes: string[] = [
      'data:image/png;base64,',
      'data:image/jpeg;base64,',
      'data:image/webp;base64,',
      'data:image/gif;base64,'
    ];
    let prefix: string = '';
    for (let i = 0; i < prefixes.length; i++) {
      if (source.indexOf(prefixes[i]) === 0) {
        prefix = prefixes[i];
        break;
      }
    }
    if (prefix.length === 0) {
      throw new Error('Invalid image data URL');
    }
    const payload: string = source.substring(prefix.length);
    const maxBytes: number = MAX_ATTACHMENT_BYTES;
    const maxChars: number = Math.ceil(maxBytes / 3) * 4;
    if (payload.length < 4 || payload.length > maxChars || payload.length % 4 !== 0 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(payload)) {
      throw new Error('Invalid image data URL');
    }
    let padding: number = 0;
    if (payload.charAt(payload.length - 1) === '=') {
      padding = payload.charAt(payload.length - 2) === '=' ? 2 : 1;
    }
    const alphabet: string = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    if (padding === 1) {
      const tail: number = alphabet.indexOf(payload.charAt(payload.length - 2));
      if (tail < 0 || (tail & 3) !== 0) {
        throw new Error('Invalid image data URL');
      }
    } else if (padding === 2) {
      const tail: number = alphabet.indexOf(payload.charAt(payload.length - 3));
      if (tail < 0 || (tail & 15) !== 0) {
        throw new Error('Invalid image data URL');
      }
    }
    const bytes: number = (payload.length / 4) * 3 - padding;
    if (bytes < 1 || bytes > maxBytes) {
      throw new Error('Invalid image data URL');
    }
    return payload;
  }

  private static dataUrlByteLength(payload: string): number {
    let padding: number = 0;
    if (payload.charAt(payload.length - 1) === '=') {
      padding = payload.charAt(payload.length - 2) === '=' ? 2 : 1;
    }
    return (payload.length / 4) * 3 - padding;
  }

  /** ImageSource 归调用方，逐层释放位图与来源；取消时也保证释放。 */
  private static async recognizeSource(source: image.ImageSource, current: () => boolean): Promise<string> {
    try {
      if (!current()) {
        return '';
      }
      const info: image.ImageInfo = await source.getImageInfo();
      if (!current()) {
        return '';
      }
      const width: number = info.size.width;
      const height: number = info.size.height;
      if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) {
        throw new Error('Invalid image size');
      }
      const total: number = width * height;
      if (!Number.isSafeInteger(total) || total <= 0) {
        throw new Error('Invalid image size');
      }
      const maxPixels: number = 12 * 1024 * 1024;
      const options: image.DecodingOptions = { desiredPixelFormat: image.PixelMapFormat.RGBA_8888 };
      // 将 RGBA 位图约束在 48 MiB 内，保持比例，不放大小图。
      const ratio: number = Math.sqrt(maxPixels / total);
      if (ratio < 1) {
        let targetWidth: number = Math.max(1, Math.floor(width * ratio));
        let targetHeight: number = Math.max(1, Math.floor(height * ratio));
        if (targetWidth * targetHeight > maxPixels) {
          if (targetWidth >= targetHeight) {
            targetWidth = Math.max(1, Math.floor(maxPixels / targetHeight));
          } else {
            targetHeight = Math.max(1, Math.floor(maxPixels / targetWidth));
          }
        }
        const size: image.Size = { width: targetWidth, height: targetHeight };
        options.desiredSize = size;
      }
      const pixelMap: image.PixelMap = await source.createPixelMap(options);
      try {
        if (!current()) {
          return '';
        }
        const vision: textRecognition.VisionInfo = { pixelMap: pixelMap };
        const data: textRecognition.TextRecognitionResult = await textRecognition.recognizeText(vision);
        if (!current()) {
          return '';
        }
        const value: string = data.value ?? '';
        return value.trim().length === 0 ? '' : value;
      } finally {
        await pixelMap.release();
      }
    } finally {
      await source.release();
    }
  }
}
