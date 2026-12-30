import { Light, isNativeDark } from './MobileTheme';

export interface CommandRun {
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

function visibleRgb(code: number): string {
  const red = (code >> 16) & 255;
  const green = (code >> 8) & 255;
  const blue = code & 255;
  // Move extreme colors toward the theme label without painting opaque terminal backgrounds.
  const level = (red * 299 + green * 587 + blue * 114) / 1000;
  const dark = isNativeDark();
  const factor = dark ? Math.max(0, (140 - level) / Math.max(1, 255 - level)) :
    Math.max(0, (level - 110) / Math.max(1, level));
  const bias = dark ? 255 * factor : 0;
  const adjusted = rgb(Math.round(red * (1 - factor) + bias), Math.round(green * (1 - factor) + bias),
    Math.round(blue * (1 - factor) + bias));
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
