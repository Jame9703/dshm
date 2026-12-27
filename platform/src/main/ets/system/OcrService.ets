/**
 * 图片文字识别（Core Vision Kit · textRecognition，2026-12-07）。
 *
 * 相册和扫描组件共享端侧文字识别。只返回正文，不记录图片、路径或识别结果。
 */
import { image } from '@kit.ImageKit';
import { photoAccessHelper } from '@kit.MediaLibraryKit';
import { textRecognition } from '@kit.CoreVisionKit';
import { fileIo as fs } from '@kit.CoreFileKit';
import type { BusinessError } from '@kit.BasicServicesKit';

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
    try {
      const info: image.ImageInfo = await source.getImageInfo();
      const options: image.DecodingOptions = { desiredPixelFormat: image.PixelMapFormat.RGBA_8888 };
      // 将 RGBA 位图约束在 48 MiB 内，保持比例，不放大小图。
      const ratio: number = Math.sqrt((12 * 1024 * 1024) / (info.size.width * info.size.height));
      if (ratio < 1) {
        const size: image.Size = {
          width: Math.max(1, Math.floor(info.size.width * ratio)),
          height: Math.max(1, Math.floor(info.size.height * ratio))
        };
        options.desiredSize = size;
      }
      const pixelMap: image.PixelMap = await source.createPixelMap(options);
      try {
        const vision: textRecognition.VisionInfo = { pixelMap: pixelMap };
        const data: textRecognition.TextRecognitionResult = await textRecognition.recognizeText(vision);
        return data.value ?? '';
      } finally {
        await pixelMap.release();
      }
    } finally {
      await source.release();
    }
  }
}
