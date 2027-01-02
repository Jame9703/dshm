import { Light, isNativeDark } from './MobileTheme';

export interface CommandRun {
  href?: string;
  text: string;
  color: number;
  bold: boolean;
}

// The marker distinguishes RGB black from the default theme foreground.
function rgb(red: number, green: number, blue: number): number {
  return 0x1000000 + red * 65536 + green * 256 + blue;
}

function cube(n: number): number {
  return n === 0 ? 0 : 55 + n * 40;
}

function indexed(n: number): number {
  if (n < 8) { return 30 + n; }
  if (n < 16) { return 90 + n - 8; }
  if (n < 232) {
    const index = n - 16;
    return rgb(cube(Math.floor(index / 36)), cube(Math.floor(index / 6) % 6), cube(index % 6));
  }
  const gray = 8 + 10 * (n - 232);
  return rgb(gray, gray, gray);
}

export class AnsiStyle {
  color: number = 0;
  bold: boolean = false;

  apply(params: string): boolean {
    if (params.length > 48 || /[^0-9;]/.test(params)) { return false; }
    const parts = params.split(';');
    let color = this.color;
    let bold = this.bold;
    for (let i = 0; i < parts.length; i++) {
      const code = Number(parts[i]);
      if (code === 0) { color = 0; bold = false; }
      else if (code === 1) { bold = true; }
      else if (code === 22) { bold = false; }
      else if (code === 39) { color = 0; }
      else if ((code >= 30 && code <= 37) || (code >= 90 && code <= 97)) { color = code; }
      else if (code === 38 || code === 48 || code === 58) {
        // Consume background/underline arguments too: RGB components are not new SGR codes.
        const mode = parts[++i];
        const size = mode === '2' ? 3 : mode === '5' ? 1 : 0;
        if (!size || i + size >= parts.length) { return false; }
        for (let j = 1; j <= size; j++) {
          if (!parts[i + j] || Number(parts[i + j]) > 255) { return false; }
        }
        if (code === 38) {
          color = size === 1 ? indexed(Number(parts[i + 1])) :
            rgb(Number(parts[i + 1]), Number(parts[i + 2]), Number(parts[i + 3]));
        }
        i += size;
      }
    }
    this.color = color;
    this.bold = bold;
    return true;
  }
}

const MIN_CONTRAST: number = 4.5;
const COLOR_CACHE_LIMIT: number = 2048;
const colorCache: Map<number, number> = new Map<number, number>();

// WCAG sRGB relative luminance.
function linearChannel(channel: number): number {
  const value = channel / 255;
  return value <= 0.04045 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4);
}

function luminance(red: number, green: number, blue: number): number {
  return 0.2126 * linearChannel(red) + 0.7152 * linearChannel(green) + 0.0722 * linearChannel(blue);
}

function hexLuminance(hex: string): number {
  const value = Number('0x' + hex.slice(1, 7));
  return luminance((value >> 16) & 255, (value >> 8) & 255, value & 255);
}

function contrastRatio(red: number, green: number, blue: number, background: number): number {
  const foreground = luminance(red, green, blue);
  return (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05);
}

function blendChannel(value: number, target: number, amount: number): number {
  return Math.round(value + (target - value) * amount);
}

// Keep legacy adjustment when it already passes; otherwise move minimally toward black/white.
function readableRgb(red: number, green: number, blue: number, dark: boolean): number {
  const background = hexLuminance(Light.SURFACE_ALT);
  if (contrastRatio(red, green, blue, background) >= MIN_CONTRAST) {
    return rgb(red, green, blue);
  }
  const target = dark ? 255 : 0;
  let low = 0;
  let high = 1;
  for (let i = 0; i < 9; i++) {
    const mid = (low + high) / 2;
    const r = blendChannel(red, target, mid);
    const g = blendChannel(green, target, mid);
    const b = blendChannel(blue, target, mid);
    if (contrastRatio(r, g, b, background) >= MIN_CONTRAST) {
      high = mid;
    } else {
      low = mid;
    }
  }
  // The upper endpoint always passes, including after channel rounding.
  return rgb(blendChannel(red, target, high), blendChannel(green, target, high), blendChannel(blue, target, high));
}

function visibleRgb(code: number): string {
  const dark = isNativeDark();
  const cacheKey = dark ? code + 0x2000000 : code;
  const cached = colorCache.get(cacheKey);
  if (cached !== undefined) {
    return '#' + cached.toString(16).slice(1);
  }
  const red = (code >> 16) & 255;
  const green = (code >> 8) & 255;
  const blue = code & 255;
  // Move extreme colors toward the theme label without painting opaque terminal backgrounds.
  const level = (red * 299 + green * 587 + blue * 114) / 1000;
  const factor = dark ? Math.max(0, (140 - level) / Math.max(1, 255 - level)) :
    Math.max(0, (level - 110) / Math.max(1, level));
  const bias = dark ? 255 * factor : 0;
  const readRed = Math.round(red * (1 - factor) + bias);
  const readGreen = Math.round(green * (1 - factor) + bias);
  const readBlue = Math.round(blue * (1 - factor) + bias);
  const adjusted = readableRgb(readRed, readGreen, readBlue, dark);
  if (colorCache.size >= COLOR_CACHE_LIMIT) {
    colorCache.clear();
  }
  colorCache.set(cacheKey, adjusted);
  return '#' + adjusted.toString(16).slice(1);
}

export function runColor(code: number): string {
  if (code >= 0x1000000) { return visibleRgb(code); }
  if (code === 30) { return Light.TEXT; }
  if (!code) { return Light.TEXT; }
  switch (code % 10) {
    case 0: return Light.TEXT_SECONDARY;
    case 1: return Light.DANGER;
    case 2: return Light.SUCCESS;
    case 3: return Light.WARNING;
    case 4: return Light.ACCENT;
    case 5: return isNativeDark() ? '#D9A3FF' : '#8939AD';
    case 6: return isNativeDark() ? '#66D5EA' : '#006E82';
    default: return Light.TEXT;
  }
}
