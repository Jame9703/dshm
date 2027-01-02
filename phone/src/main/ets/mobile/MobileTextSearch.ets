import { taskpool, util } from '@kit.ArkTS';
import { MobileLinePattern, patternErrorKind } from './MobileLinePattern';
import type { TextPageSpan } from './MobileTextPages';
export interface FileMatch {
  row: number;
  start: number;
  end: number;
}

/** 行正则查找的结构化结果：失败时给出原因分类，成功时标明结果是否到达上限。 */
export interface PatternOutcome {
  ok: boolean;
  reason: string;
  limited: boolean;
  matches: FileMatch[];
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
const MAX_MATCHES: number = 2000;
const MAX_RESULT_CHARS: number = 256 * 1024;

function stripPageBom(text: string): string {
  return text.startsWith('\uFEFF') ? text.substring(1) : text;
}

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

@Concurrent
export function searchPatternLines(lines: string[], term: string, matchCase: boolean, whole: boolean): string {
  try {
    const pattern = new MobileLinePattern(term, matchCase, whole, (): boolean => taskpool.Task.isCanceled());
    return JSON.stringify(pattern.find(lines, 2000));
  } catch (_err) {
    return '';
  }
}

/** 与 searchPatternLines 相同的查找，但区分不支持语法、无效表达式、超限停止与取消。 */
@Concurrent
export function searchPatternLinesResult(lines: string[], term: string, matchCase: boolean, whole: boolean): string {
  let outcome: PatternOutcome;
  try {
    const pattern = new MobileLinePattern(term, matchCase, whole, (): boolean => taskpool.Task.isCanceled());
    const matches: FileMatch[] = pattern.find(lines, 2000);
    outcome = { ok: true, reason: '', limited: matches.length >= 2000, matches: matches };
  } catch (err) {
    const message: string = err instanceof Error ? err.message : '';
    outcome = { ok: false, reason: patternErrorKind(message), limited: false, matches: [] };
  }
  return JSON.stringify(outcome);
}

export function findTextPages(bytes: ArrayBuffer, spansJson: string, term: string, matchCase: boolean, whole: boolean,
  pattern: boolean = false): string {
  if (taskpool.Task.isCanceled()) return '';
  const view: Uint8Array = new Uint8Array(bytes);
  const length: number = view.length;
  const spans: TextPageSpan[] | undefined = parseTextSpans(spansJson, length);
  if (spans === undefined) return '';
  const decoder = util.TextDecoder.create('utf-8', { fatal: true });
  const out: FileMatch[] = [];
  let compiled: MobileLinePattern | undefined = undefined;
  if (pattern) {
    try {
      compiled = new MobileLinePattern(term, matchCase, whole, (): boolean => taskpool.Task.isCanceled());
    } catch (_err) { return ''; }
  }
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
    text = stripPageBom(text);
    if (taskpool.Task.isCanceled() || !validPageText(text)) return '';
    const lines: string[] = splitPageLines(text);
    if (lines.length > MAX_PAGE_LINES || span.line !== expectedLine) return '';
    expectedLine += lines.length;
    let found: FileMatch[];
    try {
      found = compiled ? compiled.find(lines, MAX_MATCHES - out.length) :
        findFileMatches(lines, term, matchCase, whole);
    } catch (_err) { return ''; }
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

export function matchingLines(lines: string[], matches: FileMatch[]): string {
  if (!Array.isArray(lines) || !Array.isArray(matches) || matches.length > MAX_MATCHES) return '';
  const out: string[] = [];
  const seen: Set<number> = new Set<number>();
  let copied = 0;
  for (let i: number = 0; i < matches.length; i++) {
    const match: FileMatch = matches[i];
    if (!match || typeof match.row !== 'number' || typeof match.start !== 'number' ||
      typeof match.end !== 'number') return '';
    if (!Number.isSafeInteger(match.row) || !Number.isSafeInteger(match.start) ||
      !Number.isSafeInteger(match.end)) return '';
    if (match.row < 0 || match.row >= lines.length) return '';
    const line: string = lines[match.row];
    if (typeof line !== 'string') return '';
    if (match.start < 0 || match.end <= match.start || match.end > line.length) return '';
    if (seen.has(match.row)) continue;
    copied += line.length + (out.length ? 1 : 0);
    if (copied > MAX_RESULT_CHARS) return '';
    seen.add(match.row);
    out.push(line);
    if (out.length > MAX_MATCHES) return '';
  }
  const result: string = out.join('\n');
  if (result.length > MAX_RESULT_CHARS) return '';
  return result;
}

export function matchingPageLines(bytes: ArrayBuffer, spansJson: string, matchesJson: string): string {
  try {
    if (taskpool.Task.isCanceled()) return '';
    if (!(bytes instanceof ArrayBuffer)) return '';
    const view: Uint8Array = new Uint8Array(bytes);
    const spans: TextPageSpan[] | undefined = parseTextSpans(spansJson, view.length);
    if (spans === undefined) return '';
    const matches: FileMatch[] = JSON.parse(matchesJson);
    if (!Array.isArray(matches) || matches.length > MAX_MATCHES) return '';
    const byRow: Map<number, FileMatch[]> = new Map<number, FileMatch[]>();
    for (let i: number = 0; i < matches.length; i++) {
      if (taskpool.Task.isCanceled()) return '';
      const match: FileMatch = matches[i];
      if (!match || typeof match.row !== 'number' || typeof match.start !== 'number' ||
        typeof match.end !== 'number') return '';
      if (!Number.isSafeInteger(match.row) || !Number.isSafeInteger(match.start) ||
        !Number.isSafeInteger(match.end)) return '';
      if (match.row < 0 || match.start < 0 || match.end <= match.start) return '';
      const entry: FileMatch = { row: match.row, start: match.start, end: match.end };
      const list: FileMatch[] | undefined = byRow.get(match.row);
      if (list === undefined) {
        byRow.set(match.row, [entry]);
      } else {
        list.push(entry);
      }
    }
    const decoder = util.TextDecoder.create('utf-8', { fatal: true });
    const lineByRow: Map<number, string> = new Map<number, string>();
    let copied = 0;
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
      text = stripPageBom(text);
      if (taskpool.Task.isCanceled() || !validPageText(text)) return '';
      const lines: string[] = splitPageLines(text);
      if (lines.length > MAX_PAGE_LINES || span.line !== expectedLine) return '';
      expectedLine += lines.length;
      const base: number = span.line - 1;
      for (let j: number = 0; j < lines.length; j++) {
        const row: number = base + j;
        const rowMatches: FileMatch[] | undefined = byRow.get(row);
        if (rowMatches === undefined) continue;
        const line: string = lines[j];
        for (let k: number = 0; k < rowMatches.length; k++) {
          if (rowMatches[k].end > line.length) return '';
        }
        copied += line.length + (lineByRow.size ? 1 : 0);
        if (copied > MAX_RESULT_CHARS) return '';
        lineByRow.set(row, line);
      }
    }
    if (taskpool.Task.isCanceled()) return '';
    for (let i: number = 0; i < matches.length; i++) {
      if (!lineByRow.has(matches[i].row)) return '';
    }
    const out: string[] = [];
    const seen: Set<number> = new Set<number>();
    for (let i: number = 0; i < matches.length; i++) {
      const row: number = matches[i].row;
      if (seen.has(row)) continue;
      const line: string | undefined = lineByRow.get(row);
      if (line === undefined) return '';
      seen.add(row);
      out.push(line);
      if (out.length > MAX_MATCHES) return '';
    }
    const result: string = out.join('\n');
    if (result.length > MAX_RESULT_CHARS) return '';
    return result;
  } catch (_err) {
    return '';
  }
}
