/**
 * 手机原生 ArkUI · 已完成回复中的 Markdown 本地图片拆分。
 * 只拆普通 PARAGRAPH 内可安全解析的本地工作区图片；其余文字与不支持的标记
 * 原样交给现有 Markdown。路径校验复用 MobileFileLink，不读文件、不访问网络。
 */
import { MdBlockKind, parseInline } from 'appstate';
import type { MdBlock } from 'appstate';
import { resolveMobileFileLink } from './MobileFileLink';
import { parseMarkdownTable, splitTableParagraph } from './MobileMarkdownTable';

export interface MarkdownPicture {
  /** 已校验的工作区安全相对路径。 */
  path: string;
  /** 已清理并截断的替代文字。 */
  alt: string;
}

const MAX_PARAGRAPH_CHARS: number = 32768;
const MAX_PICTURES: number = 16;
const MAX_ALT_CHARS: number = 200;
const MAX_PAREN_DEPTH: number = 8;
const MAX_LINK_LABEL_CHARS: number = 4096;
const MAX_LINK_DEPTH: number = 16;
const MAX_DEFINITIONS: number = 256;

interface ParsedImage {
  /** 已消费到的源码下标；无效构造也整体跳过，避免误拆内部标记。 */
  end: number;
  raw: string;
  alt: string;
  ok: boolean;
  /** 非空表示引用式图片的规范化定义键。 */
  ref: string;
}

interface PictureHit {
  start: number;
  end: number;
  path: string;
  alt: string;
  defKey: string;
}

interface DefinitionInfo {
  key: string;
  dest: string;
  block: number;
  line: number;
}

interface DefinitionLine {
  key: string;
  dest: string;
}

function isAsciiPunctuation(code: number): boolean {
  if (code < 0x21 || code > 0x7e) {
    return false;
  }
  return !((code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a));
}

function isControlCode(code: number): boolean {
  return code < 0x20 || code === 0x7f || (code >= 0x80 && code <= 0x9f) ||
    code === 0x2028 || code === 0x2029 || (code >= 0x202a && code <= 0x202e) ||
    (code >= 0x2066 && code <= 0x2069);
}

/** 去掉控制字符与双向覆盖字符，按字符边界截断。 */
function cleanAlt(raw: string): string {
  let out: string = '';
  for (let i: number = 0; i < raw.length && out.length <= MAX_ALT_CHARS + 1; i++) {
    const c: string = raw.charAt(i);
    if (c === '\\' && i + 1 < raw.length) {
      const next: string = raw.charAt(i + 1);
      if (isAsciiPunctuation(next.charCodeAt(0))) {
        out += next;
        i++;
        continue;
      }
    }
    if (isControlCode(raw.charCodeAt(i))) {
      continue;
    }
    out += c;
  }
  out = out.trim();
  if (out.length > MAX_ALT_CHARS) {
    let cut: number = MAX_ALT_CHARS;
    const prev: number = out.charCodeAt(cut - 1);
    if (prev >= 0xd800 && prev <= 0xdbff) {
      cut--;
    }
    out = out.substring(0, cut);
  }
  return out;
}

/** 拒绝网络、协议相对、UNC 与多字符 scheme；单字母盘符交给工作区边界校验。 */
function hasIllegalScheme(raw: string): boolean {
  let probe: string = raw.trim();
  if (probe.startsWith('<') && probe.endsWith('>')) {
    probe = probe.substring(1, probe.length - 1).trim();
  }
  if (probe.length === 0 || probe.length > 4096 || probe.startsWith('//') || probe.startsWith('\\\\')) {
    return true;
  }
  return /^[a-z][a-z0-9+.\-]+:/i.test(probe);
}

function resolvePicture(raw: string, workspace: string, documentPath: string): string {
  if (hasIllegalScheme(raw)) {
    return '';
  }
  const link = resolveMobileFileLink(raw, workspace, documentPath);
  if (link === undefined || link.line !== 0) {
    return '';
  }
  if (!/\.(?:png|jpe?g|webp|gif)$/i.test(link.path)) {
    return '';
  }
  return link.path;
}

/** 不支持的角度目标尾随内容时，找到整个图片构造的结束位置。 */
function findImageClose(text: string, from: number): number {
  let i: number = from;
  while (i < text.length) {
    const ch: string = text.charAt(i);
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '\n' || ch === '\r') {
      return i;
    }
    if (ch === '"' || ch === "'") {
      const quote: string = ch;
      i++;
      while (i < text.length && text.charAt(i) !== quote && text.charAt(i) !== '\n' && text.charAt(i) !== '\r') {
        if (text.charAt(i) === '\\') {
          i++;
        }
        i++;
      }
      if (i < text.length && text.charAt(i) === quote) {
        i++;
      }
      continue;
    }
    if (ch === ')') {
      return i + 1;
    }
    i++;
  }
  return text.length;
}

function parseTitleEnd(text: string, start: number): number {
  const opener: string = text.charAt(start);
  let closer: string = '';
  if (opener === '"') { closer = '"'; } else if (opener === '\'') { closer = '\''; } else if (opener === '(') { closer = ')'; } else { return -1; }
  let i: number = start + 1;
  while (i < text.length) {
    const ch: string = text.charAt(i);
    if (ch === '\\') {
      if (i + 1 >= text.length) {
        return -1;
      }
      const next: string = text.charAt(i + 1);
      if (next === '\n' || next === '\r') {
        return -1;
      }
      i += 2;
      continue;
    }
    if (ch === '\n' || ch === '\r' || (closer === ')' && ch === '(')) {
      return -1;
    }
    i++;
    if (ch === closer) {
      return i;
    }
  }
  return -1;
}

function markdownLabelKey(label: string): string {
  return label.trim().replace(/\s+/g, ' ').toLowerCase();
}

function markdownUnescape(raw: string): string {
  let out: string = '';
  let i: number = 0;
  while (i < raw.length) {
    if (raw.charAt(i) === '\\' && i + 1 < raw.length && isAsciiPunctuation(raw.charCodeAt(i + 1))) {
      out += raw.charAt(i + 1);
      i += 2;
      continue;
    }
    out += raw.charAt(i);
    i++;
  }
  return out;
}

/** 单行引用定义；首项生效，含可选的 <> 目标与标题。 */
function parseDefinition(line: string): DefinitionLine | undefined {
  let i: number = 0;
  while (i < line.length && i < 3 && line.charAt(i) === ' ') {
    i++;
  }
  if (i >= line.length || line.charAt(i) !== '[') {
    return undefined;
  }
  let j: number = i + 1;
  let found: number = -1;
  while (j < line.length && j - i <= MAX_LINK_LABEL_CHARS) {
    const ch: string = line.charAt(j);
    if (ch === '\\') {
      j += 2;
      continue;
    }
    if (ch === '[') {
      return undefined;
    }
    if (ch === ']') {
      found = j;
      break;
    }
    j++;
  }
  if (found < 0 || line.charAt(found + 1) !== ':') {
    return undefined;
  }
  const key: string = markdownLabelKey(line.substring(i + 1, found));
  if (key.length === 0 || key.length > MAX_LINK_LABEL_CHARS) {
    return undefined;
  }
  let k: number = found + 2;
  while (k < line.length && (line.charAt(k) === ' ' || line.charAt(k) === '\t')) {
    k++;
  }
  if (k >= line.length) {
    return undefined;
  }
  let dest: string = '';
  if (line.charAt(k) === '<') {
    let end: number = k + 1;
    while (end < line.length && line.charAt(end) !== '>' && end - k <= MAX_LINK_LABEL_CHARS) {
      if (line.charAt(end) === '\\' && end + 1 < line.length) {
        end += 2;
        continue;
      }
      if (line.charAt(end) === '<') {
        return undefined;
      }
      end++;
    }
    if (end >= line.length || line.charAt(end) !== '>') {
      return undefined;
    }
    dest = line.substring(k + 1, end);
    k = end + 1;
  } else {
    let end: number = k;
    while (end < line.length && end - k <= MAX_LINK_LABEL_CHARS) {
      const ch: string = line.charAt(end);
      if (ch === '\\' && end + 1 < line.length) {
        end += 2;
        continue;
      }
      if (ch === ' ' || ch === '\t') {
        break;
      }
      end++;
    }
    dest = line.substring(k, end);
    k = end;
  }
  if (dest.length === 0 || dest.length > MAX_LINK_LABEL_CHARS) {
    return undefined;
  }
  while (k < line.length && (line.charAt(k) === ' ' || line.charAt(k) === '\t')) {
    k++;
  }
  if (k < line.length) {
    const titleEnd: number = parseTitleEnd(line, k);
    if (titleEnd < 0 || titleEnd - k > MAX_LINK_LABEL_CHARS) {
      return undefined;
    }
    k = titleEnd;
    while (k < line.length && (line.charAt(k) === ' ' || line.charAt(k) === '\t')) {
      k++;
    }
    if (k !== line.length) {
      return undefined;
    }
  }
  return { key: key, dest: markdownUnescape(dest) };
}

/** 解析从 start 开始的图片构造；无效或超限构造也返回结束位置以便整体跳过。 */
function parseImageAt(text: string, start: number): ParsedImage | undefined {
  if (text.charAt(start) !== '!' || text.charAt(start + 1) !== '[') {
    return undefined;
  }
  const length: number = text.length;
  let i: number = start + 2;
  let altEnd: number = -1;
  let ok: boolean = true;
  while (i < length) {
    const ch: string = text.charAt(i);
    if (ch === '\\') {
      if (i + 1 >= length) {
        return { end: length, raw: '', alt: '', ok: false, ref: '' };
      }
      const next: string = text.charAt(i + 1);
      if (next === '\n' || next === '\r') {
        ok = false;
      }
      i += 2;
      continue;
    }
    if (ch === '\n' || ch === '\r') {
      ok = false;
      i++;
      continue;
    }
    if (ch === '[') {
      ok = false;
      i++;
      continue;
    }
    if (ch === ']') {
      altEnd = i;
      break;
    }
    i++;
  }
  if (altEnd < 0) {
    return { end: length, raw: '', alt: '', ok: false, ref: '' };
  }
  const altRaw: string = text.substring(start + 2, altEnd);
  const alt: string = cleanAlt(altRaw);
  const after: number = altEnd + 1;
  if (after < length && text.charAt(after) === '[') {
    let r: number = after + 1;
    let labelEnd: number = -1;
    while (r < length) {
      const ch: string = text.charAt(r);
      if (ch === '\\') {
        if (r + 1 >= length) {
          return { end: length, raw: '', alt: alt, ok: false, ref: '' };
        }
        const next: string = text.charAt(r + 1);
        if (next === '\n' || next === '\r') {
          ok = false;
        }
        r += 2;
        continue;
      }
      if (ch === '\n' || ch === '\r') {
        let stop: number = r;
        while (stop < length && text.charAt(stop) !== '\n' && text.charAt(stop) !== '\r') {
          stop++;
        }
        return { end: stop, raw: '', alt: alt, ok: false, ref: '' };
      }
      if (ch === '[' || r - after > MAX_LINK_LABEL_CHARS) {
        let stop: number = r;
        while (stop < length && text.charAt(stop) !== '\n' && text.charAt(stop) !== '\r') {
          stop++;
        }
        return { end: stop, raw: '', alt: alt, ok: false, ref: '' };
      }
      if (ch === ']') {
        labelEnd = r;
        break;
      }
      r++;
    }
    if (labelEnd < 0) {
      return { end: length, raw: '', alt: alt, ok: false, ref: '' };
    }
    const explicit: string = text.substring(after + 1, labelEnd);
    const key: string = markdownLabelKey(explicit.length > 0 ? explicit : altRaw);
    if (key.length === 0 || key.length > MAX_LINK_LABEL_CHARS) {
      return { end: labelEnd + 1, raw: '', alt: alt, ok: false, ref: '' };
    }
    return { end: labelEnd + 1, raw: '', alt: alt, ok: ok, ref: key };
  }
  if (after >= length || text.charAt(after) !== '(') {
    const key: string = markdownLabelKey(altRaw);
    if (key.length === 0 || key.length > MAX_LINK_LABEL_CHARS) {
      return { end: after, raw: '', alt: alt, ok: false, ref: '' };
    }
    return { end: after, raw: '', alt: alt, ok: ok, ref: key };
  }
  let j: number = after + 1;
  while (j < length && (text.charAt(j) === ' ' || text.charAt(j) === '\t')) {
    j++;
  }
  if (j >= length) {
    return { end: length, raw: '', alt: alt, ok: false, ref: '' };
  }
  let raw: string = '';
  let end: number = -1;
  if (text.charAt(j) === '<') {
    const destStart: number = j;
    j++;
    let close: number = -1;
    while (j < length) {
      const ch: string = text.charAt(j);
      if (ch === '\\') {
        if (j + 1 >= length) {
          break;
        }
        const next: string = text.charAt(j + 1);
        if (next === '\n' || next === '\r') {
          ok = false;
        }
        j += 2;
        continue;
      }
      if (ch === '\n' || ch === '\r') {
        ok = false;
        break;
      }
      if (ch === '<') {
        ok = false;
      }
      if (ch === '>') {
        close = j + 1;
        break;
      }
      j++;
    }
    if (close < 0) {
      return { end: length, raw: '', alt: alt, ok: false, ref: '' };
    }
    raw = text.substring(destStart, close);
    let k: number = close;
    while (k < length && (text.charAt(k) === ' ' || text.charAt(k) === '\t')) {
      k++;
    }
    if (k < length && text.charAt(k) === ')') {
      end = k + 1;
    } else {
      const titleEnd: number = parseTitleEnd(text, k);
      if (titleEnd > 0) {
        let t: number = titleEnd;
        while (t < length && (text.charAt(t) === ' ' || text.charAt(t) === '\t')) {
          t++;
        }
        if (t < length && text.charAt(t) === ')') {
          end = t + 1;
        }
      }
      if (end < 0) {
        end = findImageClose(text, k);
        ok = false;
      }
    }
  } else {
    const destStart: number = j;
    let p: number = j;
    let stdDepth: number = 0;
    let destEnd: number = -1;
    let stdOk: boolean = true;
    while (p < length) {
      const ch: string = text.charAt(p);
      if (ch === '\\') {
        if (p + 1 >= length || text.charAt(p + 1) === '\n' || text.charAt(p + 1) === '\r') {
          stdOk = false;
          break;
        }
        p += 2;
        continue;
      }
      if (ch === '\n' || ch === '\r' || ch === '<' || ch === '>') {
        stdOk = false;
        break;
      }
      if (ch === '(') {
        stdDepth++;
        if (stdDepth > MAX_PAREN_DEPTH) {
          stdOk = false;
          break;
        }
        p++;
        continue;
      }
      if (ch === ')') {
        if (stdDepth === 0) {
          destEnd = p;
          break;
        }
        stdDepth--;
        p++;
        continue;
      }
      if ((ch === ' ' || ch === '\t') && stdDepth === 0) {
        destEnd = p;
        break;
      }
      p++;
    }
    if (stdOk && destEnd >= 0) {
      let k: number = destEnd;
      while (k < length && (text.charAt(k) === ' ' || text.charAt(k) === '\t')) {
        k++;
      }
      if (k < length && text.charAt(k) === ')') {
        raw = text.substring(destStart, destEnd);
        end = k + 1;
      } else if (k < length) {
        const titleEnd: number = parseTitleEnd(text, k);
        if (titleEnd > 0) {
          let t: number = titleEnd;
          while (t < length && (text.charAt(t) === ' ' || text.charAt(t) === '\t')) {
            t++;
          }
          if (t < length && text.charAt(t) === ')') {
            raw = text.substring(destStart, destEnd);
            end = t + 1;
          }
        }
      }
    }
    if (end < 0) {
      let depth: number = 0;
      while (j < length) {
        const ch: string = text.charAt(j);
        if (ch === '\\') {
          if (j + 1 >= length) {
            break;
          }
          const next: string = text.charAt(j + 1);
          if (next === '\n' || next === '\r') {
            ok = false;
          }
          j += 2;
          continue;
        }
        if (ch === '\n' || ch === '\r') {
          ok = false;
          break;
        }
        if (ch === '(') {
          depth++;
          if (depth > MAX_PAREN_DEPTH) {
            ok = false;
          }
          j++;
          continue;
        }
        if (ch === ')') {
          if (depth === 0) {
            end = j + 1;
            break;
          }
          depth--;
          j++;
          continue;
        }
        j++;
      }
      if (end < 0) {
        return { end: length, raw: '', alt: alt, ok: false, ref: '' };
      }
      raw = text.substring(destStart, end - 1);
    }
  }
  return { end: end, raw: raw, alt: alt, ok: ok, ref: '' };
}

/** 返回配对的反引号代码段结束位置；-1 未闭合，-2 预算耗尽。 */
function findCodeEnd(text: string, openStart: number, run: number, budget: number[]): number {
  let i: number = openStart + run;
  while (i < text.length) {
    if (budget[0] <= 0) {
      return -2;
    }
    budget[0]--;
    if (text.charAt(i) === '\x60') {
      let m: number = 0;
      while (i + m < text.length && text.charAt(i + m) === '\x60') {
        m++;
      }
      if (m === run) {
        return i + m;
      }
      i += m;
    } else {
      i++;
    }
  }
  return -1;
}

/** 跳过真实链接（含包裹图片的标签）；0 不是链接，-2 超限放弃整块。 */
function skipLinkAt(text: string, start: number, budget: number[],
  definitions: Map<string, DefinitionInfo>, linked: Map<string, boolean>): number {
  if (text.charAt(start) !== '[') {
    return 0;
  }
  const length: number = text.length;
  let i: number = start + 1;
  let depth: number = 1;
  let close: number = -1;
  while (i < length) {
    if (budget[0] <= 0 || i - start > MAX_LINK_LABEL_CHARS) {
      return -2;
    }
    budget[0]--;
    const ch: string = text.charAt(i);
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '\x60') {
      let run: number = 0;
      while (i + run < length && text.charAt(i + run) === '\x60') {
        run++;
      }
      const end: number = findCodeEnd(text, i, run, budget);
      if (end === -2) {
        return -2;
      }
      i = end < 0 ? i + run : end;
      continue;
    }
    if (ch === '[') {
      depth++;
      if (depth > MAX_LINK_DEPTH) {
        return -2;
      }
      i++;
      continue;
    }
    if (ch === ']') {
      depth--;
      if (depth === 0) {
        close = i;
        break;
      }
      i++;
      continue;
    }
    i++;
  }
  if (close < 0) {
    return 0;
  }
  const next: number = close + 1;
  const labelKey: string = markdownLabelKey(text.substring(start + 1, close));
  if (next >= length) {
    if (labelKey.length > 0 && definitions.has(labelKey)) {
      linked.set(labelKey, true);
      return next;
    }
    return 0;
  }
  const marker: string = text.charAt(next);
  if (marker === '(') {
    let j: number = next + 1;
    let paren: number = 1;
    while (j < length) {
      if (budget[0] <= 0 || j - next > MAX_LINK_LABEL_CHARS) {
        return -2;
      }
      budget[0]--;
      const ch: string = text.charAt(j);
      if (ch === '\\') {
        j += 2;
        continue;
      }
      if ((ch === '"' || ch === "'") && j > next + 1 &&
        (text.charAt(j - 1) === ' ' || text.charAt(j - 1) === '\t' || text.charAt(j - 1) === '(')) {
        const quote: string = ch;
        j++;
        while (j < length && text.charAt(j) !== quote) {
          if (budget[0] <= 0) {
            return -2;
          }
          budget[0]--;
          if (text.charAt(j) === '\\') {
            j++;
          }
          j++;
        }
        if (j >= length) {
          return -2;
        }
        j++;
        continue;
      }
      if (ch === '(') {
        paren++;
        j++;
        continue;
      }
      if (ch === ')') {
        paren--;
        j++;
        if (paren === 0) {
          return j;
        }
        continue;
      }
      j++;
    }
    return -2;
  }
  if (marker === '[') {
    let j: number = next + 1;
    while (j < length) {
      if (budget[0] <= 0 || j - next > MAX_LINK_LABEL_CHARS) {
        return -2;
      }
      budget[0]--;
      const ch: string = text.charAt(j);
      if (ch === '\\') {
        j += 2;
        continue;
      }
      if (ch === ']') {
        const explicit: string = text.substring(next + 1, j);
        const key: string = markdownLabelKey(explicit.length > 0 ? explicit : text.substring(start + 1, close));
        if (key.length > 0 && definitions.has(key)) {
          linked.set(key, true);
        }
        return j + 1;
      }
      if (ch === '[') {
        return -2;
      }
      j++;
    }
    return -2;
  }
  if (labelKey.length > 0 && definitions.has(labelKey)) {
    linked.set(labelKey, true);
    return next;
  }
  return 0;
}

function protectAllDefinitions(definitions: Map<string, DefinitionInfo>, protectedKeys: Map<string, boolean>): void {
  definitions.forEach((info: DefinitionInfo, key: string): void => { protectedKeys.set(key, true); });
}

/** 保守保护无法安全拆分的块中可能引用到的定义键，宁可保留定义行。 */
function protectReferences(text: string, definitions: Map<string, DefinitionInfo>,
  protectedKeys: Map<string, boolean>): void {
  if (definitions.size === 0 || !text.includes('[')) {
    return;
  }
  if (text.length > MAX_PARAGRAPH_CHARS) {
    protectAllDefinitions(definitions, protectedKeys);
    return;
  }
  let budget: number = text.length * 4 + 512;
  for (let i: number = 0; i < text.length; i++) {
    if (i === 0 || text.charAt(i - 1) === '\n') {
      let lineEnd: number = i;
      while (lineEnd < text.length && text.charAt(lineEnd) !== '\n') {
        lineEnd++;
      }
      const rawLine: string = text.substring(i, lineEnd);
      const line: string = rawLine.endsWith('\r') ? rawLine.substring(0, rawLine.length - 1) : rawLine;
      if (parseDefinition(line) !== undefined) {
        i = lineEnd;
        continue;
      }
    }
    if (text.charAt(i) !== '[') {
      continue;
    }
    let j: number = i + 1;
    let close: number = -1;
    while (j < text.length && text.charAt(j) !== '\n' && text.charAt(j) !== '\r') {
      budget--;
      if (budget <= 0) {
        protectAllDefinitions(definitions, protectedKeys);
        return;
      }
      const ch: string = text.charAt(j);
      if (ch === '\\') {
        j += 2;
        continue;
      }
      if (ch === '[') {
        break;
      }
      if (ch === ']') {
        close = j;
        break;
      }
      j++;
    }
    if (close < 0) {
      continue;
    }
    const first: string = markdownLabelKey(text.substring(i + 1, close));
    if (first.length > 0 && definitions.has(first)) {
      protectedKeys.set(first, true);
    }
    if (close + 1 < text.length && text.charAt(close + 1) === '[') {
      let k: number = close + 2;
      let secondEnd: number = -1;
      while (k < text.length && text.charAt(k) !== '\n' && text.charAt(k) !== '\r') {
        budget--;
        if (budget <= 0) {
          protectAllDefinitions(definitions, protectedKeys);
          return;
        }
        const ch: string = text.charAt(k);
        if (ch === '\\') {
          k += 2;
          continue;
        }
        if (ch === '[') {
          break;
        }
        if (ch === ']') {
          secondEnd = k;
          break;
        }
        k++;
      }
      if (secondEnd > 0) {
        const explicit: string = markdownLabelKey(text.substring(close + 2, secondEnd));
        const key: string = explicit.length > 0 ? explicit : first;
        if (key.length > 0 && definitions.has(key)) {
          protectedKeys.set(key, true);
        }
      }
    }
  }
}

function collectDefinitions(blocks: MdBlock[], definitions: Map<string, DefinitionInfo>): void {
  for (let i: number = 0; i < blocks.length; i++) {
    const block: MdBlock = blocks[i];
    if (block.kind !== MdBlockKind.PARAGRAPH) {
      continue;
    }
    const text: string = block.text;
    if (!isPlainImageParagraph(text) || !text.includes('[') || !text.includes(':')) {
      continue;
    }
    const lines: string[] = text.split('\n');
    for (let l: number = 0; l < lines.length; l++) {
      if (definitions.size >= MAX_DEFINITIONS) {
        return;
      }
      const rawLine: string = lines[l];
      const line: string = rawLine.endsWith('\r') ? rawLine.substring(0, rawLine.length - 1) : rawLine;
      const def: DefinitionLine | undefined = parseDefinition(line);
      if (def !== undefined && !definitions.has(def.key)) {
        definitions.set(def.key, { key: def.key, dest: def.dest, block: i, line: l });
      }
    }
  }
}

/** 扫描普通段落，返回至多 limit 个可解析本地图片；预算耗尽返回 undefined 放弃整块。 */
function scanParagraph(text: string, workspace: string, limit: number, definitions: Map<string, DefinitionInfo>,
  protectedKeys: Map<string, boolean>, documentPath: string): PictureHit[] | undefined {
  const hits: PictureHit[] = [];
  const budget: number[] = [text.length * 4 + 512];
  let i: number = 0;
  while (i < text.length) {
    if (hits.length >= limit) {
      protectReferences(text.substring(i), definitions, protectedKeys);
      break;
    }
    if (budget[0] <= 0) {
      return undefined;
    }
    budget[0]--;
    if (i === 0 || text.charAt(i - 1) === '\n') {
      let lineEnd: number = i;
      while (lineEnd < text.length && text.charAt(lineEnd) !== '\n') {
        lineEnd++;
      }
      const rawLine: string = text.substring(i, lineEnd);
      const line: string = rawLine.endsWith('\r') ? rawLine.substring(0, rawLine.length - 1) : rawLine;
      if (parseDefinition(line) !== undefined) {
        i = lineEnd < text.length ? lineEnd + 1 : text.length;
        continue;
      }
    }
    const ch: string = text.charAt(i);
    if (ch === '\\') {
      i += i + 1 < text.length ? 2 : 1;
      continue;
    }
    if (ch === '\x60') {
      let run: number = 0;
      while (i + run < text.length && text.charAt(i + run) === '\x60') {
        run++;
      }
      const end: number = findCodeEnd(text, i, run, budget);
      if (end === -2) {
        return undefined;
      }
      i = end < 0 ? i + run : end;
      continue;
    }
    if (ch === '!' && text.charAt(i + 1) === '[') {
      const parsed: ParsedImage | undefined = parseImageAt(text, i);
      if (parsed === undefined || parsed.end <= i) {
        i++;
        continue;
      }
      if (parsed.ok) {
        let path: string = '';
        let defKey: string = '';
        if (parsed.ref.length > 0) {
          const definition: DefinitionInfo | undefined = definitions.get(parsed.ref);
          if (definition !== undefined) {
            path = resolvePicture(definition.dest, workspace, documentPath);
            if (path.length > 0) {
              defKey = parsed.ref;
            }
          }
        } else {
          path = resolvePicture(parsed.raw, workspace, documentPath);
        }
        if (path.length > 0) {
          hits.push({ start: i, end: parsed.end, path: path, alt: parsed.alt, defKey: defKey });
        }
      }
      i = parsed.end;
      continue;
    }
    if (ch === '[') {
      const linkEnd: number = skipLinkAt(text, i, budget, definitions, protectedKeys);
      if (linkEnd === -2) {
        return undefined;
      }
      if (linkEnd > i) {
        i = linkEnd;
        continue;
      }
    }
    i++;
  }
  return hits;
}

function paragraphBlock(text: string): MdBlock {
  return { kind: MdBlockKind.PARAGRAPH, marker: '', lang: '', ordered: false, level: 0, closed: true,
    text: text, spans: parseInline(text) };
}

/** 整段表格由 parseMarkdownTable 识别，夹带正文的表格段落由 splitTableParagraph 识别。 */
function isTableParagraph(text: string): boolean {
  return parseMarkdownTable(text) !== undefined || splitTableParagraph(text).length > 0;
}

function isPlainImageParagraph(text: string): boolean {
  if (text.length > MAX_PARAGRAPH_CHARS) {
    return false;
  }
  if (text.includes('|') && isTableParagraph(text)) {
    return false;
  }
  return true;
}

function pictureBlock(): MdBlock {
  return { kind: MdBlockKind.PARAGRAPH, marker: '', lang: '', ordered: false, level: 0, closed: true,
    text: '', spans: [] };
}

/**
 * 把普通段落中的本地工作区图片拆成独立占位块，pictures 以输出块下标记录安全路径与替代文字。
 * 前后文字按原文切片保留 block.text；未拆分时返回原数组与原块对象。
 * documentPath 非空时为工作区相对完整文档路径，用于按文档目录解析相对图片；空字符串保持消息路径行为。
 */
export function splitMarkdownPictures(blocks: MdBlock[], workspace: string, pictures: Map<number, MarkdownPicture>,
  documentPath: string = ''): MdBlock[] {
  const definitions: Map<string, DefinitionInfo> = new Map<string, DefinitionInfo>();
  collectDefinitions(blocks, definitions);
  const hitsByBlock: Map<number, PictureHit[]> = new Map<number, PictureHit[]>();
  const renderedKeys: string[] = [];
  const protectedKeys: Map<string, boolean> = new Map<string, boolean>();
  let planned: number = pictures.size;
  for (let i: number = 0; i < blocks.length; i++) {
    const block: MdBlock = blocks[i];
    if (block.kind === MdBlockKind.CODE || block.kind === MdBlockKind.RULE) {
      continue;
    }
    const text: string = block.text;
    if (block.kind !== MdBlockKind.PARAGRAPH || !isPlainImageParagraph(text)) {
      protectReferences(text, definitions, protectedKeys);
      continue;
    }
    if (!text.includes('![') && (definitions.size === 0 || !text.includes('['))) {
      continue;
    }
    if (planned >= MAX_PICTURES) {
      protectReferences(text, definitions, protectedKeys);
      continue;
    }
    const hits: PictureHit[] | undefined = scanParagraph(text, workspace, MAX_PICTURES - planned, definitions,
      protectedKeys, documentPath);
    if (hits === undefined) {
      protectReferences(text, definitions, protectedKeys);
      continue;
    }
    if (hits.length === 0) {
      continue;
    }
    hitsByBlock.set(i, hits);
    planned += hits.length;
    for (let h: number = 0; h < hits.length; h++) {
      if (hits[h].defKey.length > 0) {
        renderedKeys.push(hits[h].defKey);
      }
    }
  }
  const removedKeys: Map<string, boolean> = new Map<string, boolean>();
  for (let r: number = 0; r < renderedKeys.length; r++) {
    if (!protectedKeys.has(renderedKeys[r])) {
      removedKeys.set(renderedKeys[r], true);
    }
  }
  let result: MdBlock[] | undefined = undefined;
  for (let i: number = 0; i < blocks.length; i++) {
    const block: MdBlock = blocks[i];
    const hits: PictureHit[] | undefined = hitsByBlock.get(i);
    let cleanedText: string = block.text;
    let removedLines: boolean = false;
    if (removedKeys.size > 0 && block.kind === MdBlockKind.PARAGRAPH &&
      block.text.includes('[') && block.text.includes(':')) {
      const lines: string[] = block.text.split('\n');
      const kept: string[] = [];
      let removedAny: boolean = false;
      for (let l: number = 0; l < lines.length; l++) {
        const def: DefinitionLine | undefined = parseDefinition(lines[l]);
        if (def !== undefined && removedKeys.has(def.key)) {
          const info: DefinitionInfo | undefined = definitions.get(def.key);
          if (info !== undefined && info.block === i && info.line === l) {
            removedAny = true;
            continue;
          }
        }
        kept.push(lines[l]);
      }
      if (removedAny) {
        cleanedText = kept.join('\n');
        removedLines = true;
      }
    }
    let workText: string = block.text;
    let workHits: PictureHit[] | undefined = hits;
    if (removedLines) {
      if (hits === undefined) {
        if (cleanedText.length === 0) {
          if (result === undefined) {
            result = blocks.slice(0, i);
          }
          continue;
        }
        if (result === undefined) {
          result = blocks.slice(0, i);
        }
        result.push(paragraphBlock(cleanedText));
        continue;
      }
      const again: PictureHit[] | undefined = scanParagraph(cleanedText, workspace, hits.length,
        definitions, new Map<string, boolean>(), documentPath);
      if (again !== undefined && again.length === hits.length) {
        workText = cleanedText;
        workHits = again;
      }
    }
    if (workHits === undefined || workHits.length === 0) {
      if (result !== undefined) {
        result.push(block);
      }
      continue;
    }
    if (result === undefined) {
      result = blocks.slice(0, i);
    }
    let cursor: number = 0;
    for (let h: number = 0; h < workHits.length; h++) {
      const hit: PictureHit = workHits[h];
      if (hit.start > cursor) {
        result.push(paragraphBlock(workText.substring(cursor, hit.start)));
      }
      const picture: MarkdownPicture = { path: hit.path, alt: hit.alt };
      pictures.set(result.length, picture);
      result.push(pictureBlock());
      cursor = hit.end;
    }
    if (cursor < workText.length) {
      result.push(paragraphBlock(workText.substring(cursor)));
    }
  }
  return result === undefined ? blocks : result;
}