/**
 * 手机已选会话输入框 @ 引用与 / 命令技能建议的纯函数：
 * 只负责触发检测、选项过滤、写回替换与光标修正，不触碰主机、组件状态或 UI。
 */

export interface MobileSuggestionTrigger {
  /** '@' 或 '/' */
  trigger: string;
  /** 触发符起始下标 */
  start: number;
  /** 替换终点：光标位置，保留光标后的正文 */
  end: number;
  /** 不含触发符的查询词 */
  query: string;
  /** 是否为 @"带空格路径" 形式 */
  quoted: boolean;
}

export interface MobileSuggestionEdit {
  text: string;
  caret: number;
}

export interface MobileSuggestionOption {
  inlineDefinition?: string;
  kind: string;
  title: string;
  detail: string;
  insert: string;
}

function isSuggestionSpace(ch: string): boolean {
  return ch === ' ' || ch === '\n' || ch === '\r' || ch === '\t' || ch === '\u00A0' || ch === '\u3000';
}

function isSuggestionPunctuation(ch: string): boolean {
  return ch === '，' || ch === '。' || ch === '！' || ch === '？' || ch === '；' || ch === '：'
    || ch === '、' || ch === ',' || ch === ';' || ch === '!' || ch === '?' || ch === ')'
    || ch === '）' || ch === ']' || ch === '】' || ch === '}' || ch === '》' || ch === '」' || ch === '』';
}

function isSuggestionBoundary(text: string, index: number): boolean {
  if (index <= 0) {
    return true;
  }
  return isSuggestionSpace(text.charAt(index - 1));
}

function lineStartOf(text: string, index: number): number {
  let i: number = index;
  while (i > 0) {
    const ch: string = text.charAt(i - 1);
    if (ch === '\n' || ch === '\r') {
      break;
    }
    i--;
  }
  return i;
}

/** 判断 index 是否处于 Markdown 围栏代码块或当前行内联代码中，避免把代码里的 @ 当引用。 */
export function mobileSuggestionInCode(text: string, index: number): boolean {
  if (index < 0 || index > text.length) {
    return false;
  }
  let inFence: boolean = false;
  let cursor: number = 0;
  const currentLine: number = lineStartOf(text, index);
  while (cursor < currentLine) {
    let lineEnd: number = cursor;
    while (lineEnd < currentLine && text.charAt(lineEnd) !== '\n' && text.charAt(lineEnd) !== '\r') {
      lineEnd++;
    }
    const line: string = text.substring(cursor, lineEnd);
    if (line.trim().startsWith('```')) {
      inFence = !inFence;
    }
    cursor = lineEnd;
    if (cursor < currentLine && text.charAt(cursor) === '\r') {
      cursor++;
    }
    if (cursor < currentLine && text.charAt(cursor) === '\n') {
      cursor++;
    }
  }
  if (inFence) {
    return true;
  }
  const currentPrefix: string = text.substring(currentLine, index);
  if (currentPrefix.trim().startsWith('```')) {
    return true;
  }
  let ticks: number = 0;
  for (let i: number = 0; i < currentPrefix.length; i++) {
    if (currentPrefix.charAt(i) === '`') {
      ticks++;
    }
  }
  return ticks % 2 === 1;
}

function detectSlashTrigger(text: string, caret: number): MobileSuggestionTrigger | undefined {
  if (caret <= 0) {
    return undefined;
  }
  let lead = caret - 1;
  while (lead >= 0 && text.charAt(lead) !== '/') {
    if (isSuggestionSpace(text.charAt(lead))) { return undefined; }
    lead--;
  }
  if (lead < 0) { return undefined; }
  // Inline shortcuts are local UI actions or skills. Avoid schemes, path
  // segments, Markdown links and URL query strings while typing.
  if (!isSuggestionBoundary(text, lead)) {
    const prev = text.charAt(lead - 1);
    if (!isSuggestionPunctuation(prev) && !'（【《「『(“'.includes(prev)) { return undefined; }
    const prefix = text.substring(lineStartOf(text, lead), lead);
    if (/(?:\w+:\/\/|\/\/|www\.)\S*$/i.test(prefix) || prefix.endsWith('](')) { return undefined; }
  }
  if (mobileSuggestionInCode(text, lead)) { return undefined; }
  let tokenEnd: number = lead + 1;
  while (tokenEnd < text.length) {
    const ch: string = text.charAt(tokenEnd);
    if (isSuggestionSpace(ch) || isSuggestionPunctuation(ch)) {
      break;
    }
    if (ch === '/' || ch === '\\' || ch === '@' || ch === '"' || ch === '\'') {
      return undefined;
    }
    // 命令与技能名只由 ASCII 组成：中文等非 ASCII 正文紧贴时视为词边界，
    // 既不把「中文/路径」误判成指令，也不让写回吞掉后面的中文。
    if (text.charCodeAt(tokenEnd) >= 128) {
      break;
    }
    tokenEnd++;
  }
  if (caret > tokenEnd) {
    return undefined;
  }
  let query: string = text.substring(lead + 1, caret);
  if (query.length > 0 && isSuggestionPunctuation(query.charAt(0))) {
    return undefined;
  }
  // 光标停在命令词中间时，替换终点取到整个命令词的末尾，选中建议后不残留半截尾字母。
  return { trigger: '/', start: lead, end: tokenEnd, query: query, quoted: false };
}

function detectAtTrigger(text: string, caret: number): MobileSuggestionTrigger | undefined {
  if (caret <= 0) {
    return undefined;
  }
  let nearestQuote: number = -1;
  for (let i: number = caret - 1; i >= 0; i--) {
    if (text.charAt(i) === '"') {
      nearestQuote = i;
      break;
    }
  }
  if (nearestQuote >= 1 && text.charAt(nearestQuote - 1) === '@' && isSuggestionBoundary(text, nearestQuote - 1)) {
    const start: number = nearestQuote - 1;
    if (mobileSuggestionInCode(text, start)) {
      return undefined;
    }
    const quotedQuery: string = text.substring(nearestQuote + 1, caret);
    if (quotedQuery.indexOf('\n') >= 0 || quotedQuery.indexOf('\r') >= 0 || quotedQuery.indexOf('"') >= 0) {
      return undefined;
    }
    return { trigger: '@', start: start, end: caret, query: quotedQuery, quoted: true };
  }
  let tokenStart: number = caret;
  while (tokenStart > 0 && !isSuggestionSpace(text.charAt(tokenStart - 1))) {
    tokenStart--;
  }
  if (tokenStart >= caret || text.charAt(tokenStart) !== '@') {
    return undefined;
  }
  if (!isSuggestionBoundary(text, tokenStart)) {
    return undefined;
  }
  if (mobileSuggestionInCode(text, tokenStart)) {
    return undefined;
  }
  const query: string = text.substring(tokenStart + 1, caret);
  if (query.indexOf('@') >= 0 || query.indexOf('"') >= 0 || query.indexOf('\n') >= 0 || query.indexOf('\r') >= 0) {
    return undefined;
  }
  if (query.length > 0 && isSuggestionPunctuation(query.charAt(0))) {
    return undefined;
  }
  return { trigger: '@', start: tokenStart, end: caret, query: query, quoted: false };
}

/**
 * 检测光标前的 @ 引用或 / 命令技能触发。
 * @ 必须位于行首或空白之后，排除邮箱、行内/围栏代码和普通正文；
 * / 允许在空白和常用标点之后触发，优先保留文件引用中的斜杠。
 */
export function detectMobileSuggestion(text: string, caretInput: number): MobileSuggestionTrigger | undefined {
  if (caretInput < 0 || caretInput > text.length) {
    return undefined;
  }
  return detectAtTrigger(text, caretInput) ?? detectSlashTrigger(text, caretInput);
}

function normalizeSuggestionName(value: string): string {
  let name: string = value.trim().toLowerCase();
  while (name.startsWith('/')) {
    name = name.substring(1);
  }
  return name;
}

/**
 * 过滤 / 建议选项：忽略大小写与前导 /，前缀命中排在包含命中之前，
 * 同名选项只保留最先出现者（命令优先于同名技能），保持各自原始顺序。
 */
export function filterMobileSuggestionOptions(query: string, options: MobileSuggestionOption[]): MobileSuggestionOption[] {
  const needle: string = normalizeSuggestionName(query);
  const seen: Set<string> = new Set<string>();
  const prefix: MobileSuggestionOption[] = [];
  const contains: MobileSuggestionOption[] = [];
  for (let i: number = 0; i < options.length; i++) {
    const option: MobileSuggestionOption = options[i];
    const name: string = normalizeSuggestionName(option.title);
    if (name.length === 0 || seen.has(name)) {
      continue;
    }
    if (needle.length === 0) {
      seen.add(name);
      prefix.push(option);
      continue;
    }
    const at: number = name.indexOf(needle);
    if (at === 0) {
      seen.add(name);
      prefix.push(option);
    } else if (at > 0) {
      seen.add(name);
      contains.push(option);
    }
  }
  const result: MobileSuggestionOption[] = prefix.slice();
  for (let i: number = 0; i < contains.length; i++) {
    result.push(contains[i]);
  }
  return result;
}

/** 清理写回文本：拒绝空串、控制字符和换行，避免候选内容破坏草稿结构。 */
export function mobileSuggestionSafeInsert(insert: string): string {
  const value: string = insert.trim();
  if (value.length === 0) {
    return '';
  }
  for (let i: number = 0; i < value.length; i++) {
    const code: number = value.charCodeAt(i);
    if (code < 32 || code === 127) {
      return '';
    }
  }
  return value;
}

/** / 命令与技能写回补齐前导斜杠；@ 引用直接采用上游给的 mention，不自行拼装。 */
export function mobileSuggestionInsertFor(trigger: string, insert: string): string {
  let value: string = mobileSuggestionSafeInsert(insert);
  if (value.length === 0) {
    return '';
  }
  if (trigger === '/') {
    if (!value.startsWith('/')) {
      value = '/' + value;
    }
    while (value.startsWith('//')) {
      value = value.substring(1);
    }
  }
  return value;
}

/**
 * 将光标前的触发区间替换为 insert，保留光标后的所有正文，并返回新光标。
 * 触发内容为 @ 引用或 / 命令时，若后文会粘连则补一个分隔空格；后文已有空白或标点时不重复补空格。
 */
export function applyMobileSuggestionEdit(text: string, start: number, end: number, insert: string): MobileSuggestionEdit {
  let safeStart: number = start < 0 ? 0 : start;
  if (safeStart > text.length) {
    safeStart = text.length;
  }
  let safeEnd: number = end < safeStart ? safeStart : end;
  if (safeEnd > text.length) {
    safeEnd = text.length;
  }
  const value: string = mobileSuggestionSafeInsert(insert);
  if (value.length === 0) {
    return { text: text, caret: safeStart };
  }
  const before: string = text.substring(0, safeStart);
  const after: string = text.substring(safeEnd);
  let piece: string = value;
  if (piece.startsWith('/') || piece.startsWith('@')) {
    let needsSpace: boolean = true;
    if (after.length > 0) {
      const next: string = after.charAt(0);
      if (isSuggestionSpace(next) || isSuggestionPunctuation(next)) {
        needsSpace = false;
      }
    }
    if (needsSpace) {
      piece = piece + ' ';
    }
  }
  return { text: before + piece + after, caret: before.length + piece.length };
}

/** 依据草稿前后差异把光标放到用户刚刚编辑的位置，中间编辑和尾部增删都不会跳回末尾。 */
export function adjustMobileCaretAfterEdit(previousText: string, nextText: string, previousCaret: number): number {
  if (previousCaret < 0) {
    return nextText.length;
  }
  if (previousText === nextText) {
    return previousCaret > nextText.length ? nextText.length : previousCaret;
  }
  const minLength: number = Math.min(previousText.length, nextText.length);
  let prefix: number = 0;
  while (prefix < minLength && previousText.charAt(prefix) === nextText.charAt(prefix)) {
    prefix++;
  }
  let suffix: number = 0;
  while (suffix < minLength - prefix
    && previousText.charAt(previousText.length - 1 - suffix) === nextText.charAt(nextText.length - 1 - suffix)) {
    suffix++;
  }
  let caret: number = previousCaret;
  if (previousCaret >= prefix && previousCaret <= previousText.length - suffix) {
    caret = previousCaret + (nextText.length - previousText.length);
  }
  if (caret < 0) {
    caret = 0;
  }
  if (caret > nextText.length) {
    caret = nextText.length;
  }
  return caret;
}