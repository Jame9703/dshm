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

interface ParsedImage {
  /** 已消费到的源码下标；无效构造也整体跳过，避免误拆内部标记。 */
  end: number;
  raw: string;
  alt: string;
  ok: boolean;
}

interface PictureHit {
  start: number;
  end: number;
  path: string;
  alt: string;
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

function resolvePicture(raw: string, workspace: string): string {
  if (hasIllegalScheme(raw)) {
    return '';
  }
  const link = resolveMobileFileLink(raw, workspace);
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

/** 解析从 start 开始的 ![alt](url)；无效或超限构造也返回结束位置以便整体跳过。 */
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
        return { end: length, raw: '', alt: '', ok: false };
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
    return { end: length, raw: '', alt: '', ok: false };
  }
  const altRaw: string = text.substring(start + 2, altEnd);
  const after: number = altEnd + 1;
  if (after >= length || text.charAt(after) !== '(') {
    return { end: after, raw: '', alt: '', ok: false };
  }
  let j: number = after + 1;
  while (j < length && (text.charAt(j) === ' ' || text.charAt(j) === '\t')) {
    j++;
  }
  if (j >= length) {
    return { end: length, raw: '', alt: '', ok: false };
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
      return { end: length, raw: '', alt: '', ok: false };
    }
    raw = text.substring(destStart, close);
    let k: number = close;
    while (k < length && (text.charAt(k) === ' ' || text.charAt(k) === '\t')) {
      k++;
    }
    if (k < length && text.charAt(k) === ')') {
      end = k + 1;
    } else {
      end = findImageClose(text, k);
      ok = false;
    }
  } else {
    const destStart: number = j;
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
      return { end: length, raw: '', alt: '', ok: false };
    }
    raw = text.substring(destStart, end - 1);
  }
  return { end: end, raw: raw, alt: cleanAlt(altRaw), ok: ok };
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
function skipLinkAt(text: string, start: number, budget: number[]): number {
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
  if (close < 0 || close + 1 >= length) {
    return 0;
  }
  const next: number = close + 1;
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
        return j + 1;
      }
      if (ch === '[') {
        return -2;
      }
      j++;
    }
    return -2;
  }
  return 0;
}

/** 扫描普通段落，返回至多 limit 个可解析本地图片；预算耗尽返回 undefined 放弃整块。 */
function scanParagraph(text: string, workspace: string, limit: number): PictureHit[] | undefined {
  const hits: PictureHit[] = [];
  const budget: number[] = [text.length * 4 + 512];
  let i: number = 0;
  while (i < text.length) {
    if (hits.length >= limit) {
      break;
    }
    if (budget[0] <= 0) {
      return undefined;
    }
    budget[0]--;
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
        const path: string = resolvePicture(parsed.raw, workspace);
        if (path.length > 0) {
          hits.push({ start: i, end: parsed.end, path: path, alt: parsed.alt });
        }
      }
      i = parsed.end;
      continue;
    }
    if (ch === '[') {
      const linkEnd: number = skipLinkAt(text, i, budget);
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

function pictureBlock(): MdBlock {
  return { kind: MdBlockKind.PARAGRAPH, marker: '', lang: '', ordered: false, level: 0, closed: true,
    text: '', spans: [] };
}

/**
 * 把普通段落中的本地工作区图片拆成独立占位块，pictures 以输出块下标记录安全路径与替代文字。
 * 前后文字按原文切片保留 block.text；未拆分时返回原数组与原块对象。
 */
export function splitMarkdownPictures(blocks: MdBlock[], workspace: string, pictures: Map<number, MarkdownPicture>): MdBlock[] {
  let result: MdBlock[] | undefined = undefined;
  for (let i: number = 0; i < blocks.length; i++) {
    const block: MdBlock = blocks[i];
    if (pictures.size >= MAX_PICTURES || block.kind !== MdBlockKind.PARAGRAPH) {
      if (result !== undefined) {
        result.push(block);
      }
      continue;
    }
    const text: string = block.text;
    if (text.length > MAX_PARAGRAPH_CHARS || !text.includes('![')) {
      if (result !== undefined) {
        result.push(block);
      }
      continue;
    }
    if (text.includes('|') && isTableParagraph(text)) {
      if (result !== undefined) {
        result.push(block);
      }
      continue;
    }
    const remaining: number = MAX_PICTURES - pictures.size;
    const hits: PictureHit[] | undefined = scanParagraph(text, workspace, remaining);
    if (hits === undefined || hits.length === 0) {
      if (result !== undefined) {
        result.push(block);
      }
      continue;
    }
    if (result === undefined) {
      result = blocks.slice(0, i);
    }
    let cursor: number = 0;
    for (let h: number = 0; h < hits.length; h++) {
      const hit: PictureHit = hits[h];
      if (hit.start > cursor) {
        result.push(paragraphBlock(text.substring(cursor, hit.start)));
      }
      const picture: MarkdownPicture = { path: hit.path, alt: hit.alt };
      pictures.set(result.length, picture);
      result.push(pictureBlock());
      cursor = hit.end;
    }
    if (cursor < text.length) {
      result.push(paragraphBlock(text.substring(cursor)));
    }
  }
  return result === undefined ? blocks : result;
}