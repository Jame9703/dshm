/** 已加载历史图片的显式复制/保存。仅接收本机 data URL，不联网、不记录、不自动写入。 */
import { util } from '@kit.ArkTS';
import { picker } from '@kit.CoreFileKit';
import { image } from '@kit.ImageKit';
import { pasteboard } from '@kit.BasicServicesKit';
import type { BusinessError } from '@kit.BasicServicesKit';
import type { common } from '@kit.AbilityKit';
import { writeExport } from './MobileSessionExport';

const MAX_SOURCE_BYTES: number = 16 * 1024 * 1024;
const MAX_COPY_PIXELS: number = 12000000;
const MAX_NAME_BYTES: number = 255;
const MAX_THUMBNAIL_SIDE: number = 256;
const MAX_THUMBNAIL_BYTES: number = 24 * 1024;
const THUMBNAIL_JPEG_QUALITY: number = 80;

interface ImagePayload {
  mediaType: string;
  extension: string;
  payload: string;
  byteLength: number;
}

interface DecodeOutcome {
  status: string;
  mediaType: string;
  bytes: ArrayBuffer;
}

function decodeOutcome(status: string, mediaType: string, bytes: ArrayBuffer): DecodeOutcome {
  return { status: status, mediaType: mediaType, bytes: bytes };
}

function stillCurrent(current: () => boolean): boolean {
  try {
    return current() === true;
  } catch (_err) {
    return false;
  }
}

/** 系统保存框用户取消的已知错误码（含部分 ROM 的取消文案），只用于 picker，不用于写入。 */
function pickerCancelled(err: BusinessError): boolean {
  if (err.code === 13900020 || err.code === 0) {
    return true;
  }
  const message: string = err.message ?? '';
  return message.toLowerCase().indexOf('cancel') >= 0;
}

function parseSource(source: string): ImagePayload | undefined {
  let mediaType: string = '';
  let extension: string = '';
  let start: number = -1;
  if (source.startsWith('data:image/png;base64,')) {
    mediaType = 'png';
    extension = 'png';
    start = 'data:image/png;base64,'.length;
  } else if (source.startsWith('data:image/jpeg;base64,')) {
    mediaType = 'jpeg';
    extension = 'jpeg';
    start = 'data:image/jpeg;base64,'.length;
  } else if (source.startsWith('data:image/gif;base64,')) {
    mediaType = 'gif';
    extension = 'gif';
    start = 'data:image/gif;base64,'.length;
  } else if (source.startsWith('data:image/webp;base64,')) {
    mediaType = 'webp';
    extension = 'webp';
    start = 'data:image/webp;base64,'.length;
  }
  if (start < 0) {
    return undefined;
  }
  const payload: string = source.substring(start);
  if (payload.length === 0 || payload.length % 4 !== 0) {
    return undefined;
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(payload)) {
    return undefined;
  }
  let padding: number = 0;
  if (payload.endsWith('==')) {
    padding = 2;
  } else if (payload.endsWith('=')) {
    padding = 1;
  }
  const byteLength: number = (payload.length / 4) * 3 - padding;
  if (byteLength <= 0) {
    return undefined;
  }
  return { mediaType: mediaType, extension: extension, payload: payload, byteLength: byteLength };
}

/** 解析结果统一做 16MiB 边界、Base64 解码、长度核对与原始字节复用；各异步边界复核 current。 */
async function decodeImageSource(parsed: ImagePayload, current: () => boolean): Promise<DecodeOutcome> {
  if (parsed.byteLength > MAX_SOURCE_BYTES) {
    return decodeOutcome('too-large', '', new ArrayBuffer(0));
  }
  let decoded: Uint8Array = new Uint8Array(0);
  try {
    decoded = await new util.Base64Helper().decode(parsed.payload);
  } catch (_err) {
    return decodeOutcome(stillCurrent(current) ? 'failed' : 'cancelled', '', new ArrayBuffer(0));
  }
  if (!stillCurrent(current)) {
    return decodeOutcome('cancelled', '', new ArrayBuffer(0));
  }
  if (decoded.byteLength !== parsed.byteLength || decoded.byteLength <= 0) {
    return decodeOutcome('failed', '', new ArrayBuffer(0));
  }
  if (decoded.byteLength > MAX_SOURCE_BYTES) {
    return decodeOutcome('too-large', '', new ArrayBuffer(0));
  }
  const backing = decoded.buffer;
  let buffer: ArrayBuffer;
  if (backing instanceof ArrayBuffer && decoded.byteOffset === 0 && backing.byteLength === decoded.byteLength) {
    buffer = backing;
  } else {
    buffer = new ArrayBuffer(decoded.byteLength);
    new Uint8Array(buffer).set(decoded);
  }
  if (!stillCurrent(current)) {
    return decodeOutcome('cancelled', '', new ArrayBuffer(0));
  }
  return decodeOutcome('ok', parsed.mediaType, buffer);
}

function trimNameSpaces(value: string): string {
  let begin: number = 0;
  let end: number = value.length;
  while (begin < end && (value.charAt(begin) === '.' || value.charAt(begin) === ' ')) {
    begin++;
  }
  while (end > begin && (value.charAt(end - 1) === '.' || value.charAt(end - 1) === ' ')) {
    end--;
  }
  return value.substring(begin, end);
}

function suffixCompatible(mediaType: string, suffix: string): boolean {
  const lower: string = suffix.toLowerCase();
  if (mediaType === 'jpeg') {
    return lower === 'jpg' || lower === 'jpeg' || lower === 'jpe';
  }
  return lower === mediaType;
}

function utf8Length(value: string): number {
  let bytes: number = 0;
  let index: number = 0;
  while (index < value.length) {
    const code: number = value.charCodeAt(index);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xD800 && code <= 0xDBFF && index + 1 < value.length) {
      const next: number = value.charCodeAt(index + 1);
      if (next >= 0xDC00 && next <= 0xDFFF) {
        bytes += 4;
        index++;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
    index++;
  }
  return bytes;
}

function truncateUtf8(value: string, maxBytes: number): string {
  let result: string = '';
  let bytes: number = 0;
  let index: number = 0;
  while (index < value.length) {
    const code: number = value.charCodeAt(index);
    let size: number = 1;
    let units: number = 1;
    if (code < 0x80) {
      size = 1;
    } else if (code < 0x800) {
      size = 2;
    } else if (code >= 0xD800 && code <= 0xDBFF && index + 1 < value.length) {
      const next: number = value.charCodeAt(index + 1);
      if (next >= 0xDC00 && next <= 0xDFFF) {
        size = 4;
        units = 2;
      } else {
        size = 3;
      }
    } else {
      size = 3;
    }
    if (bytes + size > maxBytes) {
      break;
    }
    result += value.substring(index, index + units);
    bytes += size;
    index += units;
  }
  return result;
}

/** 去掉路径与控制字符，修正常见非法字符；后缀必须对应实际媒体类型。 */
function safeFileName(name: string, mediaType: string): string {
  let value: string = name;
  let slash: number = value.lastIndexOf('/');
  const backslash: number = value.lastIndexOf('\\');
  if (backslash > slash) {
    slash = backslash;
  }
  if (slash >= 0) {
    value = value.substring(slash + 1);
  }
  value = value.replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, '_');
  value = value.replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '');
  value = trimNameSpaces(value);
  if (value.length === 0) {
    value = 'image';
  }
  const dot: number = value.lastIndexOf('.');
  let stem: string = value;
  let suffix: string = '';
  if (dot > 0 && dot < value.length - 1) {
    stem = value.substring(0, dot);
    suffix = value.substring(dot + 1);
  }
  let extension: string = mediaType;
  let cleanStem: string = stem;
  if (suffix.length > 0 && suffixCompatible(mediaType, suffix)) {
    extension = suffix;
  } else if (dot > 0 && dot < value.length - 1) {
    cleanStem = value.substring(0, dot);
  }
  if (cleanStem.length === 0) {
    cleanStem = 'image';
  }
  let clean: string = cleanStem + '.' + extension;
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(clean)) {
    clean = '_' + clean;
  }
  const tailDot: number = clean.lastIndexOf('.');
  const tail: string = tailDot > 0 ? clean.substring(tailDot) : '';
  const head: string = tailDot > 0 ? clean.substring(0, tailDot) : clean;
  const tailBytes: number = utf8Length(tail);
  const budget: number = MAX_NAME_BYTES - tailBytes > 0 ? MAX_NAME_BYTES - tailBytes : 0;
  const shortHead: string = truncateUtf8(head, budget);
  if (shortHead.length === 0) {
    return 'image' + tail;
  }
  return shortHead + tail;
}

async function saveImage(mediaType: string, bytes: ArrayBuffer, name: string, context: common.Context,
  current: () => boolean): Promise<string> {
  try {
    if (!stillCurrent(current)) {
      return 'cancelled';
    }
    const fileName: string = safeFileName(name, mediaType);
    const view: picker.DocumentViewPicker = new picker.DocumentViewPicker(context);
    if (!stillCurrent(current)) {
      return 'cancelled';
    }
    const uris: string[] = await view.save({ newFileNames: [fileName] }).catch(
      (err: BusinessError): string[] => {
        if (pickerCancelled(err)) {
          return [];
        }
        throw new Error('Document picker failed: ' + err.code);
      });
    if (!stillCurrent(current)) {
      return 'cancelled';
    }
    if (uris.length === 0) {
      return 'cancelled';
    }
    if (uris.length !== 1 || !uris[0]) {
      return 'failed';
    }
    const saved: boolean = await writeExport(uris[0], bytes, (): boolean => stillCurrent(current));
    if (!stillCurrent(current)) {
      return 'cancelled';
    }
    return saved ? 'saved' : 'failed';
  } catch (_err) {
    return stillCurrent(current) ? 'failed' : 'cancelled';
  }
}

async function copyImage(bytes: ArrayBuffer, current: () => boolean): Promise<string> {
  let source: image.ImageSource | undefined = undefined;
  let pixelMap: image.PixelMap | undefined = undefined;
  try {
    if (!stillCurrent(current)) {
      return 'cancelled';
    }
    source = image.createImageSource(bytes);
    if (source === undefined) {
      return 'failed';
    }
    const info: image.ImageInfo = await source.getImageInfo();
    if (!stillCurrent(current)) {
      return 'cancelled';
    }
    if (info.size.width <= 0 || info.size.height <= 0) {
      return 'failed';
    }
    if (info.size.width * info.size.height > MAX_COPY_PIXELS) {
      return 'too-large';
    }
    pixelMap = await source.createPixelMap();
    if (!stillCurrent(current)) {
      return 'cancelled';
    }
    if (pixelMap === undefined) {
      return 'failed';
    }
    const decoded: image.ImageInfo = await pixelMap.getImageInfo();
    if (!stillCurrent(current)) {
      return 'cancelled';
    }
    if (decoded.size.width <= 0 || decoded.size.height <= 0) {
      return 'failed';
    }
    if (decoded.size.width * decoded.size.height > MAX_COPY_PIXELS) {
      return 'too-large';
    }
    const data: pasteboard.PasteData = pasteboard.createData(pasteboard.MIMETYPE_PIXELMAP, pixelMap);
    const options: pasteboard.PasteDataProperty = data.getProperty();
    options.shareOption = pasteboard.ShareOption.LOCALDEVICE;
    data.setProperty(options);
    await pasteboard.getSystemPasteboard().setData(data);
    if (!stillCurrent(current)) {
      return 'cancelled';
    }
    return 'copied';
  } catch (_err) {
    return stillCurrent(current) ? 'failed' : 'cancelled';
  } finally {
    if (pixelMap !== undefined) {
      try {
        await pixelMap.release();
      } catch (_err) {
        // PixelMap already released or invalidated; nothing else to do.
      }
    }
    if (source !== undefined) {
      try {
        await source.release();
      } catch (_err) {
        // ImageSource already released or invalidated; nothing else to do.
      }
    }
  }
}

/**
 * action 仅接受 save/copy；source 必须是 Hub 已校验的本机 data URL。
 * 所有异步边界重新校验 current；未保存/未复制时绝不返回成功值。
 */
export async function runImageAction(action: string, source: string, name: string,
  context: common.Context, current: () => boolean): Promise<string> {
  try {
    if (action !== 'save' && action !== 'copy') {
      return 'failed';
    }
    if (!stillCurrent(current)) {
      return 'cancelled';
    }
    const parsed: ImagePayload | undefined = parseSource(source);
    if (parsed === undefined) {
      return 'failed';
    }
    if (!context) {
      return 'failed';
    }
    const outcome: DecodeOutcome = await decodeImageSource(parsed, current);
    if (outcome.status !== 'ok') {
      return outcome.status;
    }
    if (action === 'save') {
      return await saveImage(outcome.mediaType, outcome.bytes, name, context, current);
    }
    return await copyImage(outcome.bytes, current);
  } catch (_err) {
    return stillCurrent(current) ? 'failed' : 'cancelled';
  }
}

/**
 * 复用本机 data URL 解析、Base64 解码与边界校验后，把原始图片字节交给调用方分享。
 * 已过期、非图片、无效或超过 16MiB 返回 false；不转码，不直接调用系统分享能力。
 */
export async function shareImageSource(source: string, name: string, current: () => boolean,
  share: (name: string, bytes: ArrayBuffer, current: () => boolean) => Promise<boolean>): Promise<boolean> {
  try {
    if (!stillCurrent(current)) {
      return false;
    }
    const parsed: ImagePayload | undefined = parseSource(source);
    if (parsed === undefined) {
      return false;
    }
    const outcome: DecodeOutcome = await decodeImageSource(parsed, current);
    if (outcome.status !== 'ok') {
      return false;
    }
    const shareName: string = safeFileName(name, outcome.mediaType);
    if (!stillCurrent(current)) {
      return false;
    }
    const shared: boolean = await share(shareName, outcome.bytes, (): boolean => stillCurrent(current));
    if (!stillCurrent(current)) {
      return false;
    }
    return shared === true;
  } catch (_err) {
    return false;
  }
}

function thumbnailMediaAllowed(mediaType: string): boolean {
  return mediaType === 'image/png' || mediaType === 'image/jpeg' ||
    mediaType === 'image/gif' || mediaType === 'image/webp' ||
    mediaType === 'png' || mediaType === 'jpeg' ||
    mediaType === 'gif' || mediaType === 'webp';
}

function thumbnailPayloadBytes(data: string): number {
  if (typeof data !== 'string' || data.length === 0 || data.length % 4 !== 0) {
    return -1;
  }
  let padding: number = 0;
  if (data.endsWith('==')) {
    padding = 2;
  } else if (data.endsWith('=')) {
    padding = 1;
  }
  const byteLength: number = (data.length / 4) * 3 - padding;
  if (byteLength <= 0 || byteLength > MAX_SOURCE_BYTES) {
    return -1;
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(data)) {
    return -1;
  }
  return byteLength;
}

/** 本机 ImageKit 将纯 base64 图片解码为缩略 JPEG data URL；任何超限、损坏或异常返回空串。 */
export async function workspaceImageThumbnail(data: string, mediaType: string): Promise<string> {
  let source: image.ImageSource | undefined = undefined;
  let pixelMap: image.PixelMap | undefined = undefined;
  let packer: image.ImagePacker | undefined = undefined;
  try {
    if (!thumbnailMediaAllowed(mediaType)) {
      return '';
    }
    const declaredBytes: number = thumbnailPayloadBytes(data);
    if (declaredBytes < 0) {
      return '';
    }
    const decoded: Uint8Array = await new util.Base64Helper().decode(data);
    if (decoded.byteLength !== declaredBytes || decoded.byteLength <= 0) {
      return '';
    }
    if (decoded.byteLength > MAX_SOURCE_BYTES) {
      return '';
    }
    const backing = decoded.buffer;
    let buffer: ArrayBuffer;
    if (backing instanceof ArrayBuffer && decoded.byteOffset === 0 && backing.byteLength === decoded.byteLength) {
      buffer = backing;
    } else {
      buffer = new ArrayBuffer(decoded.byteLength);
      new Uint8Array(buffer).set(decoded);
    }
    source = image.createImageSource(buffer);
    if (source === undefined) {
      return '';
    }
    const info: image.ImageInfo = await source.getImageInfo();
    const width: number = info.size.width;
    const height: number = info.size.height;
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) {
      return '';
    }
    if (width * height > MAX_COPY_PIXELS) {
      return '';
    }
    const longest: number = Math.max(width, height);
    const scale: number = longest > MAX_THUMBNAIL_SIDE ? MAX_THUMBNAIL_SIDE / longest : 1;
    const desired: image.Size = {
      width: Math.max(1, Math.round(width * scale)),
      height: Math.max(1, Math.round(height * scale))
    };
    if (desired.width > MAX_THUMBNAIL_SIDE || desired.height > MAX_THUMBNAIL_SIDE) {
      return '';
    }
    const decodeOptions: image.DecodingOptions = { desiredSize: desired };
    pixelMap = await source.createPixelMap(decodeOptions);
    if (pixelMap === undefined) {
      return '';
    }
    const actual: image.ImageInfo = await pixelMap.getImageInfo();
    const actualWidth: number = actual.size.width;
    const actualHeight: number = actual.size.height;
    if (!Number.isSafeInteger(actualWidth) || !Number.isSafeInteger(actualHeight) ||
      actualWidth <= 0 || actualHeight <= 0 ||
      actualWidth > MAX_THUMBNAIL_SIDE || actualHeight > MAX_THUMBNAIL_SIDE ||
      actualWidth * actualHeight > MAX_COPY_PIXELS) {
      return '';
    }
    packer = image.createImagePacker();
    if (packer === undefined) {
      return '';
    }
    const packOptions: image.PackingOption = {
      format: 'image/jpeg',
      quality: THUMBNAIL_JPEG_QUALITY,
      bufferSize: MAX_THUMBNAIL_BYTES + 1,
      needsPackProperties: false
    };
    const encoded: ArrayBuffer = await packer.packToData(pixelMap, packOptions);
    if (!(encoded instanceof ArrayBuffer) || encoded.byteLength <= 0 ||
      encoded.byteLength > MAX_THUMBNAIL_BYTES) {
      return '';
    }
    const base64: string = await new util.Base64Helper().encodeToString(new Uint8Array(encoded));
    if (typeof base64 !== 'string' || base64.length === 0) {
      return '';
    }
    return 'data:image/jpeg;base64,' + base64;
  } catch (_err) {
    return '';
  } finally {
    if (pixelMap !== undefined) {
      try {
        await pixelMap.release();
      } catch (_err) {
        // 已释放或失效。
      }
    }
    if (packer !== undefined) {
      try {
        await packer.release();
      } catch (_err) {
        // 已释放或失效。
      }
    }
    if (source !== undefined) {
      try {
        await source.release();
      } catch (_err) {
        // 已释放或失效。
      }
    }
  }
}