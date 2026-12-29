import { taskpool, util } from '@kit.ArkTS';
import type { TextPageSpan } from './MobileTextPages';
export interface FileMatch {
  row: number;
  start: number;
  end: number;
}

// Literal terms only. Escaping protects punctuation in paths, code and user text.
export function findFileMatches(lines: string[], term: string, matchCase: boolean, whole: boolean): FileMatch[] {
  const out: FileMatch[] = [];
  if (!term || term.length > 256) return out;
  const escaped: string = term.replace(/[.*+?^\x24{}()|[\]\\]/g, '\\$&');
  const pattern: RegExp = new RegExp(whole ? '(?<![\\p{L}\\p{M}\\p{N}_])' + escaped +
    '(?![\\p{L}\\p{M}\\p{N}_])' : escaped, matchCase ? 'gu' : 'giu');
  for (let i: number = 0; i < lines.length; i++) {
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null = pattern.exec(lines[i]);
    while (match !== null) {
      out.push({ row: i, start: match.index, end: pattern.lastIndex });
      if (out.length >= 2000) return out;
      match = pattern.exec(lines[i]);
    }
  }
  return out;
}
const MAX_FILE_BYTES: number = 16 * 1024 * 1024;
const MAX_PAGE_BYTES: number = 128 * 1024;
const MAX_PAGE_LINES: number = 1000;

function parseTextSpans(spansJson: string, fileSize: number): TextPageSpan[] | undefined {
  if (fileSize <= 0 || fileSize > MAX_FILE_BYTES) return undefined;
  try {
    const spans: TextPageSpan[] = JSON.parse(spansJson);
    if (!Array.isArray(spans) || spans.length === 0) return undefined;
    let cursor: number = 0;
    let line: number = 0;
    for (let i: number = 0; i < spans.length; i++) {
      if (taskpool.Task.isCanceled()) return undefined;
      const span: TextPageSpan = spans[i];
      if (typeof span.start !== 'number' || typeof span.end !== 'number' ||
        typeof span.line !== 'number') return undefined;
      if (!Number.isSafeInteger(span.start) || !Number.isSafeInteger(span.end) ||
        !Number.isSafeInteger(span.line)) return undefined;
      if (span.start !== cursor || span.end <= span.start || span.end > fileSize) return undefined;
      if (span.end - span.start > MAX_PAGE_BYTES) return undefined;
      if (i === 0 && span.line !== 1) return undefined;
      if (span.line <= line) return undefined;
      line = span.line;
      cursor = span.end;
    }
    if (cursor !== fileSize) return undefined;
    return spans;
  } catch (_err) {
    return undefined;
  }
}

function splitPageLines(text: string): string[] {
  if (!text) return [];
  const lines: string[] = text.split(/\r?\n/);
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
}

function validPageText(text: string): boolean {
  for (let i: number = 0; i < text.length; i++) {
    const code: number = text.charCodeAt(i);
    if ((code < 32 && code !== 9 && code !== 10 && code !== 13) || (code >= 127 && code <= 159)) {
      return false;
    }
  }
  return true;
}

export function findTextPages(bytes: ArrayBuffer, spansJson: string, term: string, matchCase: boolean, whole: boolean): string {
  if (taskpool.Task.isCanceled()) return '';
  const view: Uint8Array = new Uint8Array(bytes);
  const length: number = view.length;
  const spans: TextPageSpan[] | undefined = parseTextSpans(spansJson, length);
  if (spans === undefined) return '';
  const decoder = util.TextDecoder.create('utf-8', { fatal: true });
  const out: FileMatch[] = [];
  let expectedLine: number = 1;
  for (let i: number = 0; i < spans.length; i++) {
    if (taskpool.Task.isCanceled()) return '';
    const span: TextPageSpan = spans[i];
    if (i + 1 < spans.length && view[span.end - 1] !== 10) return '';
    let text: string = '';
    try {
      text = decoder.decodeToString(view.subarray(span.start, span.end));
    } catch (_err) {
      return '';
    }
    if (taskpool.Task.isCanceled() || !validPageText(text)) return '';
    const lines: string[] = splitPageLines(text);
    if (lines.length > MAX_PAGE_LINES || span.line !== expectedLine) return '';
    expectedLine += lines.length;
    const found: FileMatch[] = findFileMatches(lines, term, matchCase, whole);
    if (taskpool.Task.isCanceled()) return '';
    const base: number = span.line - 1;
    for (let j: number = 0; j < found.length; j++) {
      const match: FileMatch = found[j];
      const shifted: FileMatch = { row: base + match.row, start: match.start, end: match.end };
      out.push(shifted);
      if (out.length >= 2000) {
        if (taskpool.Task.isCanceled()) return '';
        return JSON.stringify(out);
      }
    }
  }
  if (taskpool.Task.isCanceled()) return '';
  return JSON.stringify(out);
}
