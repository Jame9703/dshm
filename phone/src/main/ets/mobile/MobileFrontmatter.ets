/**
 * 文档预览 · Markdown 开头 YAML frontmatter 拆分与元数据字段解析。
 *
 * 对齐 Web 文档预览的 splitFrontmatter / frontmatter-fields：只识别首行开始的
 * `---` 块；空块与合法顶层映射显示为字段，列表/对象等块集合保留作者原文，
 * 无效 YAML 或非映射文档返回 undefined 由视图回退原文。解析限制体量，不依赖
 * 第三方 YAML 库，也不联网。
 */

export interface FrontmatterSplit {
  source: string;
  body: string;
}

export interface FrontmatterField {
  key: string;
  value: string;
  block: boolean;
}

class Decoded {
  ok: boolean = false;
  text: string = '';
}

class QuotedResult {
  ok: boolean = false;
  value: string = '';
  end: number = 0;
}

class KeyResult {
  ok: boolean = false;
  key: string = '';
  rest: string = '';
}

class NestedResult {
  ok: boolean = false;
  value: string = '';
  block: boolean = false;
  next: number = 0;
}

class FlowResult {
  ok: boolean = false;
  value: string = '';
  next: number = 0;
}

const MAX_FRONTMATTER: number = 16384;

export function splitFrontmatter(text: string): FrontmatterSplit | undefined {
  if (text.length > MAX_FRONTMATTER) { return undefined; }
  const match = /^\uFEFF?---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)??(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(text);
  if (match === null) { return undefined; }
  return { source: match[1] ?? '', body: text.substring(match[0].length) };
}

function indentOf(line: string): number {
  let count: number = 0;
  while (count < line.length && line.charAt(count) === ' ') { count++; }
  return count;
}

function badIndent(line: string): boolean {
  for (let i = 0; i < line.length; i++) {
    const ch: string = line.charAt(i);
    if (ch === ' ') { continue; }
    return ch === '\t';
  }
  return false;
}

function blankOrComment(line: string): boolean {
  const trimmed: string = line.trim();
  return trimmed.length === 0 || trimmed.startsWith('#');
}

function isSequenceLine(line: string): boolean {
  return line === '-' || line.startsWith('- ') || line.startsWith('-\t');
}

function stripInlineComment(text: string): string {
  let quote: string = '';
  for (let i = 0; i < text.length; i++) {
    const ch: string = text.charAt(i);
    if (quote.length > 0) {
      if (quote === '"' && ch === '\\') { i++; continue; }
      if (ch === quote) {
        if (quote === '\'' && text.charAt(i + 1) === '\'') { i++; continue; }
        quote = '';
      }
      continue;
    }
    if (ch === '\'' || ch === '"') { quote = ch; continue; }
    if (ch === '#' && (i === 0 || text.charAt(i - 1) === ' ' || text.charAt(i - 1) === '\t')) {
      return text.substring(0, i);
    }
  }
  return text;
}

function trailingOk(text: string): boolean {
  const trimmed: string = text.trimStart();
  return trimmed.length === 0 || trimmed.startsWith('#');
}

function decodeDouble(raw: string): Decoded {
  const out = new Decoded();
  let value: string = '';
  for (let i = 0; i < raw.length; i++) {
    const ch: string = raw.charAt(i);
    if (ch !== '\\') { value += ch; continue; }
    i++;
    if (i >= raw.length) { return out; }
    const esc: string = raw.charAt(i);
    if (esc === 'n') { value += '\n'; } else if (esc === 't') { value += '\t'; }
    else if (esc === 'r') { value += '\r'; } else if (esc === '"') { value += '"'; }
    else if (esc === '\\') { value += '\\'; } else if (esc === '/') { value += '/'; }
    else if (esc === '0') { value += '\0'; } else if (esc === 'b') { value += '\b'; }
    else if (esc === 'f') { value += '\f'; } else if (esc === ' ') { value += ' '; }
    else if (esc === 'x' || esc === 'u' || esc === 'U') {
      const width: number = esc === 'x' ? 2 : (esc === 'u' ? 4 : 8);
      if (i + width >= raw.length) { return out; }
      const hex: string = raw.substring(i + 1, i + 1 + width);
      if (!/^[0-9a-fA-F]+$/.test(hex)) { return out; }
      const code: number = parseInt(hex, 16);
      if (!Number.isFinite(code) || code > 1114111) { return out; }
      value += String.fromCodePoint(code);
      i += width;
    } else {
      return out;
    }
  }
  out.ok = true;
  out.text = value;
  return out;
}

function foldQuoted(raw: string): string {
  if (!raw.includes('\n')) { return raw; }
  const lines: string[] = raw.split('\n');
  let result: string = '';
  for (let i = 0; i < lines.length; i++) {
    let line: string = lines[i];
    if (i > 0) { line = line.replace(/^[ \t]+/, ''); }
    if (i < lines.length - 1) { line = line.replace(/[ \t]+$/, ''); }
    if (i === 0) { result = line; continue; }
    if (line.length > 0 && !result.endsWith('\n')) {
      if (lines[i - 1].length === 0 && result.length > 0) { result += '\n'; }
      else if (lines[i - 1].length > 0) { result += ' '; }
    }
    result += line;
  }
  return result;
}

function parseQuoted(text: string): QuotedResult {
  const result = new QuotedResult();
  const quote: string = text.charAt(0);
  if (quote !== '\'' && quote !== '"') { return result; }
  let raw: string = '';
  for (let i = 1; i < text.length; i++) {
    const ch: string = text.charAt(i);
    if (quote === '"' && ch === '\\') {
      if (i + 1 >= text.length) { return result; }
      raw += ch + text.charAt(i + 1);
      i++;
      continue;
    }
    if (ch === quote) {
      if (quote === '\'' && text.charAt(i + 1) === '\'') {
        raw += '\'';
        i++;
        continue;
      }
      result.end = i + 1;
      if (quote === '"') {
        const decoded = decodeDouble(foldQuoted(raw));
        if (!decoded.ok) { return result; }
        result.value = decoded.text.trimEnd();
      } else {
        result.value = foldQuoted(raw).trimEnd();
      }
      result.ok = true;
      return result;
    }
    raw += ch;
  }
  return result;
}

function parseKeyLine(line: string): KeyResult {
  const result = new KeyResult();
  if (line.length === 0) { return result; }
  const first: string = line.charAt(0);
  if (first === '\'' || first === '"') {
    const quoted = parseQuoted(line);
    if (!quoted.ok) { return result; }
    let i: number = quoted.end;
    while (i < line.length && (line.charAt(i) === ' ' || line.charAt(i) === '\t')) { i++; }
    if (line.charAt(i) !== ':') { return result; }
    if (quoted.value.trim().length === 0) { return result; }
    result.ok = true;
    result.key = quoted.value.trimEnd();
    result.rest = line.substring(i + 1).trimStart();
    return result;
  }
  for (let i = 0; i < line.length; i++) {
    if (line.charAt(i) !== ':') { continue; }
    const next: string = i + 1 < line.length ? line.charAt(i + 1) : '';
    if (i + 1 < line.length && next !== ' ' && next !== '\t') { continue; }
    const key: string = line.substring(0, i).trim();
    if (key.length === 0 || key.startsWith('-') || key.startsWith('?') || key.startsWith('#') ||
      key.includes(': ') || key.includes(' #')) {
      return result;
    }
    result.ok = true;
    result.key = key;
    result.rest = line.substring(i + 1).trimStart();
    return result;
  }
  return result;
}

function quotedScalar(text: string): Decoded {
  const out = new Decoded();
  const trimmed: string = text.trimEnd();
  if (trimmed.length < 2) { return out; }
  const first: string = trimmed.charAt(0);
  if (first !== '\'' && first !== '"') { return out; }
  // 去掉闭合引号后的注释，再校验没有多余内容。
  const comment = stripInlineComment(trimmed);
  let end: number = comment.length;
  while (end > 0 && (comment.charAt(end - 1) === ' ' || comment.charAt(end - 1) === '\t')) { end--; }
  const parsed = parseQuoted(comment.substring(0, end));
  if (!parsed.ok || parsed.end !== end) { return out; }
  out.ok = true;
  out.text = parsed.value;
  return out;
}

function collectIndented(lines: string[], start: number, base: number, sameIndentSequence: boolean): number {
  let end: number = start;
  for (let i = start; i < lines.length; i++) {
    const line: string = lines[i];
    if (badIndent(line)) { break; }
    if (line.trim().length === 0) { continue; }
    const indent: number = indentOf(line);
    if (indent > base || (indent === base && (base > 0 || (sameIndentSequence && isSequenceLine(line))))) {
      end = i + 1;
      continue;
    }
    break;
  }
  return end;
}

function dedentBlock(lines: string[], start: number, end: number, base: number): string {
  const out: string[] = [];
  for (let i = start; i < end; i++) {
    const line: string = lines[i];
    let strip: number = 0;
    while (strip < base && strip < line.length && line.charAt(strip) === ' ') { strip++; }
    out.push(line.substring(strip));
  }
  return out.join('\n').trimEnd();
}

function foldPlain(lines: string[]): string {
  let result: string = '';
  let pendingBlank: number = 0;
  let has: boolean = false;
  for (let i = 0; i < lines.length; i++) {
    const line: string = lines[i].trim();
    if (line.length === 0) {
      if (has) { pendingBlank++; }
      continue;
    }
    if (!has) { result = line; has = true; continue; }
    if (pendingBlank > 0) {
      result += '\n'.repeat(pendingBlank) + line;
      pendingBlank = 0;
    } else {
      result += ' ' + line;
    }
  }
  return result.trimEnd();
}

function foldBlock(lines: string[]): string {
  let result: string = '';
  for (let i = 0; i < lines.length; i++) {
    const line: string = lines[i];
    if (line.length === 0) {
      result += '\n';
      continue;
    }
    if (result.length === 0) { result = line; continue; }
    if (result.endsWith('\n')) { result += line; continue; }
    const prev: string = lines[i - 1];
    if (line.startsWith(' ') || prev.startsWith(' ')) {
      result += '\n' + line;
    } else {
      result += ' ' + line;
    }
  }
  return result.trimEnd();
}

function parseBlockScalar(lines: string[], start: number, header: string, parentIndent: number): Decoded {
  const out = new Decoded();
  const match = /^([|>])([+-]?)([1-9]?)[ \t]*(?:#.*)?$/.exec(header);
  if (match === null) { return out; }
  const folded: boolean = match[1] === '>';
  const explicit: number = match[3].length > 0 ? Number(match[3]) : 0;
  let contentIndent: number = explicit > 0 ? parentIndent + explicit : -1;
  let i: number = start;
  const content: string[] = [];
  while (i < lines.length) {
    const line: string = lines[i];
    if (badIndent(line)) { return out; }
    if (line.trim().length === 0) {
      content.push('');
      i++;
      continue;
    }
    const indent: number = indentOf(line);
    if (contentIndent < 0) {
      if (indent <= parentIndent) { break; }
      contentIndent = indent;
    }
    if (indent < contentIndent) { break; }
    content.push(line.substring(contentIndent));
    i++;
  }
  while (content.length > 0 && content[content.length - 1].length === 0) { content.pop(); }
  out.ok = true;
  out.text = (folded ? foldBlock(content) : content.join('\n')).trimEnd();
  return out;
}

function scanFlow(text: string): number {
  const stack: string[] = [];
  let quote: string = '';
  for (let i = 0; i < text.length; i++) {
    const ch: string = text.charAt(i);
    if (quote.length > 0) {
      if (quote === '"' && ch === '\\') { i++; continue; }
      if (ch === quote) {
        if (quote === '\'' && text.charAt(i + 1) === '\'') { i++; continue; }
        quote = '';
      }
      continue;
    }
    if (ch === '\'' || ch === '"') { quote = ch; continue; }
    if (ch === '#' && (i === 0 || text.charAt(i - 1) === ' ' || text.charAt(i - 1) === '\t')) {
      const nl: number = text.indexOf('\n', i);
      if (nl < 0) { return stack.length === 0 ? i : -1; }
      i = nl;
      continue;
    }
    if (ch === '[') { stack.push(']'); }
    else if (ch === '{') { stack.push('}'); }
    else if (ch === ']' || ch === '}') {
      if (stack.length === 0 || stack[stack.length - 1] !== ch) { return -2; }
      stack.pop();
      if (stack.length === 0) { return i + 1; }
    }
  }
  return -1;
}

function parseFlowValue(lines: string[], startLine: number, first: string, nodeIndent: number): FlowResult {
  const out = new FlowResult();
  let combined: string = first;
  let next: number = startLine;
  let finish: number = scanFlow(combined);
  while (finish === -1 && next < lines.length) {
    if (badIndent(lines[next])) { return out; }
    combined += '\n' + lines[next];
    next++;
    finish = scanFlow(combined);
  }
  if (finish < 0) { return out; }
  if (finish > combined.length || !trailingOk(combined.substring(finish))) { return out; }
  const parts: string[] = combined.split('\n');
  const outLines: string[] = [parts[0].trimEnd()];
  for (let i = 1; i < parts.length; i++) {
    const part: string = parts[i];
    let strip: number = 0;
    while (strip < nodeIndent && strip < part.length && part.charAt(strip) === ' ') { strip++; }
    outLines.push(part.substring(strip));
  }
  out.ok = true;
  out.value = outLines.join('\n').trimEnd();
  out.next = next;
  return out;
}

function nestedValue(lines: string[], start: number, parentIndent: number): NestedResult {
  const result = new NestedResult();
  result.next = start;
  let i: number = start;
  while (i < lines.length && blankOrComment(lines[i])) { i++; }
  if (i >= lines.length) { return result; }
  const firstLine: string = lines[i];
  if (badIndent(firstLine)) { return result; }
  const indent: number = indentOf(firstLine);
  const sameSequence: boolean = indent === parentIndent && isSequenceLine(firstLine);
  if (indent <= parentIndent && !sameSequence) { return result; }
  const base: number = sameSequence ? parentIndent : indent;
  const end: number = collectIndented(lines, i, base, sameSequence);
  if (end <= i) { return result; }
  result.next = end;
  const trimmedFirst: string = firstLine.trimStart();
  if (isSequenceLine(trimmedFirst)) {
    result.ok = true;
    result.value = dedentBlock(lines, i, end, base);
    result.block = true;
    return result;
  }
  const firstCh: string = trimmedFirst.charAt(0);
  if (firstCh === '[' || firstCh === '{') {
    const flow = parseFlowValue(lines, i + 1, trimmedFirst, indent);
    if (!flow.ok) { return result; }
    result.ok = true;
    result.block = true;
    result.next = flow.next;
    const rawLines: string[] = [trimmedFirst];
    for (let j = i + 1; j < flow.next; j++) {
      const line: string = lines[j];
      let strip: number = 0;
      while (strip < indent && strip < line.length && line.charAt(strip) === ' ') { strip++; }
      rawLines.push(line.substring(strip));
    }
    result.value = rawLines.join('\n').trimEnd();
    return result;
  }
  if (firstCh === '\'' || firstCh === '"') {
    let combined: string = '';
    for (let j = i; j < end; j++) {
      if (j > i) { combined += '\n'; }
      const line: string = lines[j];
      let strip: number = 0;
      while (strip < base && strip < line.length && line.charAt(strip) === ' ') { strip++; }
      combined += line.substring(strip);
    }
    const decoded = quotedScalar(combined);
    if (!decoded.ok) { return result; }
    result.ok = true;
    result.value = decoded.text;
    result.block = false;
    return result;
  }
  if (parseKeyLine(trimmedFirst).ok) {
    result.ok = true;
    result.value = dedentBlock(lines, i, end, base);
    result.block = true;
    return result;
  }
  if (isSequenceLine(trimmedFirst) || trimmedFirst.startsWith('? ')) { return result; }
  const plainLines: string[] = [];
  for (let j = i; j < end; j++) {
    const line: string = lines[j];
    if (blankOrComment(line)) { plainLines.push(''); continue; }
    plainLines.push(stripInlineComment(line.substring(base)));
  }
  result.ok = true;
  result.value = foldPlain(plainLines);
  result.block = false;
  return result;
}

function anchorStripped(rest: string): string | undefined {
  if (rest.charAt(0) !== '&') { return rest; }
  const match = /^&([^\s]+)(?:[ \t]+([\s\S]*))?$/.exec(rest);
  if (match === null || match[1].length === 0) { return undefined; }
  return (match[2] ?? '').trimStart();
}

export function parseFrontmatterFields(source: string): FrontmatterField[] | undefined {
  if (source.length > MAX_FRONTMATTER) { return undefined; }
  const lines: string[] = source.split(/\r?\n/);
  const fields: FrontmatterField[] = [];
  const seen: Map<string, boolean> = new Map<string, boolean>();
  let i: number = 0;
  while (i < lines.length) {
    const line: string = lines[i];
    if (blankOrComment(line)) { i++; continue; }
    if (badIndent(line)) { return undefined; }
    if (indentOf(line) > 0) { return undefined; }
    if (isSequenceLine(line) || line === '?' || line.startsWith('? ')) { return undefined; }
    const keyLine = parseKeyLine(line);
    if (!keyLine.ok) { return undefined; }
    if (seen.has(keyLine.key)) { return undefined; }
    seen.set(keyLine.key, true);
    let rest: string = keyLine.rest;
    i++;
    let value: string = '';
    let block: boolean = false;
    let anchored: string = '';
    if (rest.length > 0) {
      const stripped: string | undefined = anchorStripped(rest);
      if (stripped === undefined) { return undefined; }
      anchored = stripped;
    }
    const nestedOnly: boolean = rest.length === 0 || anchored.length === 0;
    if (nestedOnly) {
      const nested = nestedValue(lines, i, 0);
      if (nested.ok) {
        value = nested.value;
        block = nested.block;
        i = nested.next;
      }
    } else {
      rest = anchored;
      const firstCh: string = rest.charAt(0);
      if (firstCh === '|' || firstCh === '>') {
        const header: string = stripInlineComment(rest).trimEnd();
        const parsed = parseBlockScalar(lines, i, header, 0);
        if (!parsed.ok) { return undefined; }
        value = parsed.text;
        while (i < lines.length) {
          const current: string = lines[i];
          if (badIndent(current)) { return undefined; }
          if (current.trim().length === 0 || indentOf(current) > 0) { i++; continue; }
          break;
        }
      } else if (firstCh === '[' || firstCh === '{') {
        let nodeIndent: number = line.indexOf(firstCh);
        if (nodeIndent < 0) { nodeIndent = 0; }
        const flow = parseFlowValue(lines, i, rest, nodeIndent);
        if (!flow.ok) { return undefined; }
        value = flow.value;
        block = true;
        i = flow.next;
      } else if (firstCh === '*') {
        const alias: string = stripInlineComment(rest).trimEnd();
        if (!/^\*[^\s]+$/.test(alias)) { return undefined; }
        value = alias;
        block = true;
      } else if (firstCh === '\'' || firstCh === '"') {
        let combined: string = rest;
        let endLine: number = i;
        let parsed = parseQuoted(combined);
        while (!parsed.ok && endLine < lines.length) {
          const nextLine: string = lines[endLine];
          if (badIndent(nextLine)) { return undefined; }
          combined += '\n' + nextLine.trim();
          endLine++;
          parsed = parseQuoted(combined);
        }
        if (!parsed.ok) { return undefined; }
        const trailing: string = combined.substring(parsed.end);
        if (!trailingOk(stripInlineComment(trailing))) { return undefined; }
        value = parsed.value;
        i = endLine;
      } else {
        const plainFirst: string = stripInlineComment(rest).trimEnd();
        if (isSequenceLine(plainFirst) || plainFirst.startsWith('? ') || plainFirst.includes(': ') ||
          plainFirst.includes(':\t') || plainFirst.startsWith(']') || plainFirst.startsWith('}') ||
          plainFirst.startsWith(',') || plainFirst.startsWith('@') || plainFirst.startsWith('\x60')) {
          return undefined;
        }
        const plainLines: string[] = [plainFirst];
        while (i < lines.length) {
          const nextLine: string = lines[i];
          if (badIndent(nextLine)) { return undefined; }
          if (nextLine.trim().length === 0) {
            plainLines.push('');
            i++;
            continue;
          }
          if (indentOf(nextLine) === 0) { break; }
          if (nextLine.trim().startsWith('#')) { i++; continue; }
          plainLines.push(stripInlineComment(nextLine).trim());
          i++;
        }
        value = foldPlain(plainLines);
      }
    }
    fields.push({ key: keyLine.key, value: value, block: block });
  }
  return fields;
}
