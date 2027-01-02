/** 行内图片校验：仅 PNG/JPEG 标准 base64，返回像素数或 0。 */
import { util } from '@kit.ArkTS';
const MAX_BASE64: number = 48000;
const MAX_SIDE: number = 4096;
const MAX_PIXELS: number = 4000000;
const ALPHABET: string = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function pixelsOf(w: number, h: number): number {
  if (w < 1 || h < 1 || w > MAX_SIDE || h > MAX_SIDE) return 0;
  const total: number = w * h;
  return total > MAX_PIXELS ? 0 : total;
}

function decodeStrict(base64: string): Uint8Array | undefined {
  const n: number = base64.length;
  if (n === 0 || n > MAX_BASE64 || n % 4 !== 0) return undefined;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) return undefined;
  let padding: number = 0;
  if (base64.endsWith('==')) padding = 2;
  else if (base64.endsWith('=')) padding = 1;
  if (padding > 0) {
    const value: number = ALPHABET.indexOf(base64.charAt(n - padding - 1));
    if (padding === 2 ? (value & 15) !== 0 : (value & 3) !== 0) return undefined;
  }
  try {
    const bytes: Uint8Array = new util.Base64Helper().decodeSync(base64);
    return bytes.length === (n / 4) * 3 - padding ? bytes : undefined;
  } catch (_err) {
    return undefined;
  }
}

function readU32(bytes: Uint8Array, pos: number): number {
  return bytes[pos] * 16777216 + bytes[pos + 1] * 65536 + bytes[pos + 2] * 256 + bytes[pos + 3];
}

function chunkType(bytes: Uint8Array, pos: number): string {
  return String.fromCharCode(bytes[pos]) + String.fromCharCode(bytes[pos + 1]) +
    String.fromCharCode(bytes[pos + 2]) + String.fromCharCode(bytes[pos + 3]);
}

function pngPixels(bytes: Uint8Array, dimensions?: number[]): number {
  const sig: number[] = [137, 80, 78, 71, 13, 10, 26, 10];
  if (bytes.length < 33) return 0;
  for (let i: number = 0; i < 8; i++) {
    if (bytes[i] !== sig[i]) return 0;
  }
  let pos: number = 8;
  let width: number = 0;
  let height: number = 0;
  let sawIhdr: boolean = false;
  let sawIdat: boolean = false;
  let sawIend: boolean = false;
  while (pos + 12 <= bytes.length) {
    const length: number = readU32(bytes, pos);
    if (length > bytes.length - pos - 12) return 0;
    const type: string = chunkType(bytes, pos + 4);
    const data: number = pos + 8;
    if (type === 'IHDR') {
      if (sawIhdr || pos !== 8 || length !== 13) return 0;
      sawIhdr = true;
      width = readU32(bytes, data);
      height = readU32(bytes, data + 4);
      if (pixelsOf(width, height) === 0) return 0;
    } else if (type === 'IDAT') {
      if (!sawIhdr || length < 1) return 0;
      sawIdat = true;
    } else if (type === 'IEND') {
      if (!sawIdat || length !== 0) return 0;
      sawIend = true;
      pos += 12;
      break;
    } else if (type === 'acTL' || type === 'fcTL' || type === 'fdAT') {
      return 0;
    }
    pos += 12 + length;
  }
  if (!sawIend || pos !== bytes.length) { return 0; }
  if (dimensions) { dimensions.push(width, height); }
  return pixelsOf(width, height);
}

function jpegPixels(bytes: Uint8Array, dimensions?: number[]): number {
  const n: number = bytes.length;
  if (n < 4 || bytes[0] !== 0xFF || bytes[1] !== 0xD8 || bytes[2] !== 0xFF) return 0;
  let pos: number = 2;
  let width: number = 0;
  let height: number = 0;
  let sawSof: boolean = false;
  let sawSos: boolean = false;
  let sawEoi: boolean = false;
  while (pos < n) {
    if (bytes[pos] !== 0xFF) return 0;
    while (pos < n && bytes[pos] === 0xFF) pos++;
    if (pos >= n) return 0;
    const marker: number = bytes[pos];
    pos++;
    if (marker === 0x00 || marker === 0xD8) return 0;
    if (marker === 0xD9) { sawEoi = true; break; }
    if (marker === 0x01 || (marker >= 0xD0 && marker <= 0xD7)) continue;
    if (pos + 2 > n) return 0;
    const length: number = bytes[pos] * 256 + bytes[pos + 1];
    if (length < 2 || pos + length > n) return 0;
    const payload: number = pos + 2;
    if (marker >= 0xC0 && marker <= 0xCF && marker !== 0xC4 && marker !== 0xC8 && marker !== 0xCC) {
      if ((marker !== 0xC0 && marker !== 0xC2) || sawSof || length < 8) return 0;
      const components: number = bytes[payload + 5];
      if (components < 1 || length !== 8 + 3 * components) return 0;
      height = bytes[payload + 1] * 256 + bytes[payload + 2];
      width = bytes[payload + 3] * 256 + bytes[payload + 4];
      if (pixelsOf(width, height) === 0) return 0;
      sawSof = true;
    } else if (marker === 0xDA) {
      if (!sawSof || length < 8) return 0;
      const count: number = bytes[payload];
      if (count < 1 || length !== 6 + 2 * count) return 0;
      sawSos = true;
      pos = pos + length;
      while (pos < n) {
        if (bytes[pos] !== 0xFF) { pos++; continue; }
        if (pos + 1 >= n) return 0;
        const next: number = bytes[pos + 1];
        if (next === 0x00) { pos += 2; continue; }
        if (next === 0xFF) { pos++; continue; }
        if (next >= 0xD0 && next <= 0xD7) { pos += 2; continue; }
        break;
      }
      continue;
    }
    pos += length;
  }
  if (!sawEoi || !sawSof || !sawSos || pos !== n) { return 0; }
  if (dimensions) { dimensions.push(width, height); }
  return pixelsOf(width, height);
}

export function embeddedImageRatio(bytes: Uint8Array, png: boolean): number {
  const dimensions: number[] = [];
  const pixels = png ? pngPixels(bytes, dimensions) : jpegPixels(bytes, dimensions);
  return pixels > 0 ? dimensions[0] / dimensions[1] : 0;
}

export function inlineImagePixels(mime: string, base64: string): number {
  if (mime !== 'image/png' && mime !== 'image/jpeg') return 0;
  const bytes: Uint8Array | undefined = decodeStrict(base64);
  if (bytes === undefined) return 0;
  return mime === 'image/png' ? pngPixels(bytes) : jpegPixels(bytes);
}
