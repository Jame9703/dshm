import { util } from '@kit.ArkTS';
import { image } from '@kit.ImageKit';
import type { DesktopMarkdownMathPicture } from './DesktopMarkdownMathEngine';

/** Decode the trusted local outline into an ArkUI ImageSpan-compatible PixelMap. */
export async function decodeDesktopMarkdownMath(picture: DesktopMarkdownMathPicture, fontPixels: number):
  Promise<image.PixelMap | undefined> {
  const bytes = new util.TextEncoder().encodeInto(picture.svg);
  const buffer = new ArrayBuffer(bytes.length);
  new Uint8Array(buffer).set(bytes);
  let source: image.ImageSource | undefined;
  try {
    source = image.createImageSource(buffer);
    const scale = Math.min(Math.max(1, fontPixels), 2048 / Math.max(picture.width, picture.height));
    return await source.createPixelMap({ desiredSize: {
      width: Math.max(1, Math.round(picture.width * scale)), height: Math.max(1, Math.round(picture.height * scale))
    } });
  } catch (_) { return undefined; }
  finally { source?.release().catch((): void => {}); }
}
