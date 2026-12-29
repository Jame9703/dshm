import { taskpool, util } from '@kit.ArkTS';

export interface TextPageSpan {
  start: number;
  end: number;
  line: number;
}

// Index complete UTF-8 lines into bounded pages without decoding the whole file.
@Concurrent
export function indexTextPages(bytes: ArrayBuffer): string {
  const maxFileBytes: number = 16 * 1024 * 1024;
  const maxPageBytes: number = 128 * 1024;
  const maxPageLines: number = 1000;
  const view = new Uint8Array(bytes);
  const length = view.length;
  if (length === 0 || length > maxFileBytes) { return ''; }

  const pages: TextPageSpan[] = [];
  let pageStart = 0;
  let pageLine = 1;
  let pageLines = 0;
  let lineStart = 0;
  let lineNumber = 1;

  while (lineStart < length) {
    if ((lineNumber & 1023) === 1 && taskpool.Task.isCanceled()) { return ''; }
    let lineEnd = lineStart;
    while (lineEnd < length && view[lineEnd] !== 10) {
      lineEnd++;
      if (lineEnd - lineStart > maxPageBytes) { return 'long'; }
    }
    if (lineEnd < length) { lineEnd++; }
    if (lineEnd - lineStart > maxPageBytes) { return 'long'; }

    if (pageLines >= maxPageLines || (pageLines > 0 && lineEnd - pageStart > maxPageBytes)) {
      if (taskpool.Task.isCanceled()) { return ''; }
      const span: TextPageSpan = { start: pageStart, end: lineStart, line: pageLine };
      pages.push(span);
      pageStart = lineStart;
      pageLine = lineNumber;
      pageLines = 0;
    }
    pageLines++;
    lineStart = lineEnd;
    lineNumber++;
  }
  if (pageLines > 0) {
    const last: TextPageSpan = { start: pageStart, end: length, line: pageLine };
    pages.push(last);
  }

  const decoder = util.TextDecoder.create('utf-8', { fatal: true });
  for (let i = 0; i < pages.length; i++) {
    if (taskpool.Task.isCanceled()) { return ''; }
    const span = pages[i];
    let text = '';
    try {
      text = decoder.decodeToString(view.subarray(span.start, span.end));
    } catch (_err) {
      return '';
    }
    for (let j = 0; j < text.length; j++) {
      const code = text.charCodeAt(j);
      if ((code < 32 && code !== 9 && code !== 10 && code !== 13) || (code >= 127 && code <= 159)) {
        return '';
      }
    }
  }
  return JSON.stringify(pages);
}
