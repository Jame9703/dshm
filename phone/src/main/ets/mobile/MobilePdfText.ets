import { pdfService } from '@kit.PDFKit';
import { textRecognition } from '@kit.CoreVisionKit';
import { image } from '@kit.ImageKit';
import { deviceInfo } from '@kit.BasicServicesKit';
import { taskpool, util } from '@kit.ArkTS';
import { fileIo as fs } from '@kit.CoreFileKit';
import fileIO from '@ohos.fileio';

// 同一页的文字层与图片识别可能包含同一行，按去空白后的文本合并并保持首次出现顺序。
export function mergePdfLines(layer: string, recognized: string): string {
  const lines: string[] = [];
  const seen: Set<string> = new Set<string>();
  for (const source of [layer, recognized]) {
    for (const raw of source.split(/\r?\n/)) {
      const line: string = raw.trim();
      if (!line) { continue; }
      const key: string = line.replace(/\s+/g, ' ');
      if (seen.has(key)) { continue; }
      seen.add(key);
      lines.push(line);
    }
  }
  return lines.join('\n');
}

// PdfDocument's text API is synchronous and path-based. Never use a workspace name or URI here.
// fullPage 只走图片识别；mixed 同时保留文字层并补充图片识别，识别失败时仍返回文字层。
@Concurrent
export async function readPdfPages(cache: string, bytes: ArrayBuffer, indices: number[], fullPage: boolean = false,
  mixed: boolean = false): Promise<string> {
  if (!cache.startsWith('/') || cache === '/' || indices.length < 1 || indices.length > 20 ||
    bytes.byteLength > 16777216) { return ''; }
  for (let i = 0; i < indices.length; i++) {
    if (!Number.isSafeInteger(indices[i]) || indices[i] < 0 || (i > 0 && indices[i] <= indices[i - 1])) { return ''; }
  }
  const path = cache + '/dshm-text-' + util.generateRandomUUID() + '.pdf';
  const fd = fileIO.openSync(path, fs.OpenMode.WRITE_ONLY | fs.OpenMode.CREATE | 0o200 | fs.OpenMode.NOFOLLOW, 0o600);
  if (fd < 0) { return ''; }
  try {
    try {
      if (fs.writeSync(fd, bytes) !== bytes.byteLength) { return ''; }
    } finally { fs.closeSync(fd); }
    const doc = new pdfService.PdfDocument();
    try {
      if (doc.loadDocument(path) !== pdfService.ParseResult.PARSE_SUCCESS || indices[indices.length - 1] >= doc.getPageCount()) { return ''; }
      const pages: Array<string | null> = [];
      let total: number = 0;
      for (const i of indices) {
        if (taskpool.Task.isCanceled()) { return ''; }
        taskpool.Task.sendData(pages.length + 1);
        let page: pdfService.PdfPage | undefined = undefined;
        try {
          page = doc.getPage(i);
          let text: string = '';
          if (!fullPage && deviceInfo.sdkApiVersion >= 23) {
            try { text = page.getTextContent().trim(); } catch (_err) { /* Try image recognition. */ }
          }
          let recognized: string = '';
          if (fullPage || text.length === 0 || mixed) {
            try {
              if (!canIUse('SystemCapability.AI.OCR.TextRecognition')) { throw new Error('ocr unavailable'); }
              const width = page.getWidth();
              const height = page.getHeight();
              if (!(width > 0 && height > 0 && Number.isFinite(width + height))) { throw new Error('page size'); }
              // Limit upsampling for mixed pages to 144 dpi while retaining the scan fallback's resolution.
              const fit = Math.min(1600 / width, 2000 / height);
              const scale = fullPage ? Math.min(2, fit) : fit;
              const matrix = new pdfService.PdfMatrix();
              matrix.width = Math.max(1, Math.floor(width * scale));
              matrix.height = Math.max(1, Math.floor(height * scale));
              matrix.x = 0;
              matrix.y = 0;
              matrix.rotate = 0;
              const bitmap = page.getAreaPixelMap(matrix, matrix.width, matrix.height, false, false);
              // PDFKit's native bitmap is rejected by VisionKit on device. Normalize it
              // through ImageKit, releasing the source before allocating the OCR image.
              let encoded: ArrayBuffer;
              try {
                const packer = image.createImagePacker();
                try {
                  encoded = await packer.packToData(bitmap, {
                    format: 'image/png', quality: 100, bufferSize: 16 * 1024 * 1024, needsPackProperties: false
                  });
                } finally { await packer.release(); }
              } finally { await bitmap.release(); }
              if (taskpool.Task.isCanceled()) { return ''; }
              const source = image.createImageSource(encoded);
              try {
                const pixels = await source.createPixelMap({ desiredPixelFormat: image.PixelMapFormat.RGBA_8888 });
                try {
                  const result = await textRecognition.recognizeText({ pixelMap: pixels });
                  recognized = result.value.trim();
                } finally { await pixels.release(); }
              } finally { await source.release(); }
            } catch (err) {
              // 图文混合模式下识别失败不能丢弃已有的文字层。
              if (fullPage || text.length === 0) { throw new Error(String(err)); }
            }
          }
          if (fullPage) {
            text = recognized;
          } else if (mixed) {
            const mergedLines: string[] = [];
            const seenLines: Set<string> = new Set<string>();
            const sources: string[] = [text, recognized];
            for (const sourceText of sources) {
              const rawLines: string[] = sourceText.split(/\r?\n/);
              for (const rawLine of rawLines) {
                const lineText: string = rawLine.trim();
                if (lineText.length === 0) { continue; }
                const keyText: string = lineText.replace(/\s+/g, ' ');
                if (seenLines.has(keyText)) { continue; }
                seenLines.add(keyText);
                mergedLines.push(lineText);
              }
            }
            text = mergedLines.join('\n');
          } else if (text.length === 0) {
            text = recognized;
          }
          if (taskpool.Task.isCanceled()) { return ''; }
          total += text.length;
          if (total > 32000) { return 'limit'; }
          pages.push(text);
        } catch (_err) {
          if (taskpool.Task.isCanceled()) { return ''; }
          // A single malformed page or failed OCR request must not discard other pages.
          pages.push(null);
        } finally { page?.release(); }
      }
      return JSON.stringify(pages);
    } finally { doc.releaseDocument(); }
  } finally {
    try { fs.unlinkSync(path); } catch (_err) { /* Private cache may have been evicted. */ }
  }
}
