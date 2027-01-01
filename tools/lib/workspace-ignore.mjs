/*
 * 工作区忽略规则编译（.gitignore / .ignore 常见子集）。
 *
 * compileIgnoreRules(text, base) 是纯 JS ESM 实现：
 *   - text：.gitignore 或 .ignore 文件内容；
 *   - base：工作区相对子目录，或空串（规则文件所在目录）；
 *   - 返回 predicate(relativePath, isDirectory): boolean | undefined：
 *       true = 命中忽略规则；false = 命中解除规则；undefined = 无规则命中。
 *
 * 支持的 Git 忽略语法子集：空行与 # 注释、行首 ! 取反、反斜杠转义、
 * 相对目录（由 base 限定）、前导 / 根锚定、多级路径中的 ** 整段、
 * 单星 *、问号 ?、字符类（含 [!...] / [^...] 与范围）、尾部 / 目录专用。
 * 规则按文件顺序匹配，最后命中的规则生效；目录被忽略时其后代也被忽略。
 *
 * 不支持且会抛错的写法：未转义的 ( ) { } |（正则分组/扩展 glob/花括号）、
 * 段内非整段 **、POSIX 字符类、非法范围/未闭合字符类、字母数字正则转义、
 * 非法路径段等。不做任何命令执行或文件访问。
 *
 * 有界输入（失败策略为抛错，不静默降级）：
 *   - text <= 256 KiB 字符、行数 <= 4096；
 *   - 单条规则 <= 1024 字符；
 *   - base <= 1024 字符；relativePath <= 4096 字符、路径段 <= 256。
 * predicate 对不在 base 下的合法路径返回 undefined；
 * 参数类型/格式/上限非法均抛 TypeError / RangeError，
 * 规则不合法或无法安全支持在编译期抛 Error（含行号）。
 */
import picomatch from 'picomatch';

const MAX_TEXT_CHARS = 256 * 1024;
const MAX_LINES = 4096;
const MAX_PATTERN_CHARS = 1024;
const MAX_BASE_CHARS = 1024;
const MAX_PATH_CHARS = 4096;
const MAX_PATH_SEGMENTS = 256;

const PICOMATCH_OPTIONS = Object.freeze({
  dot: true,
  nobrace: true,
  noextglob: true,
  nonegate: true,
  nocomment: true,
  posix: false,
  windows: false,
  bash: false,
  fastpaths: false,
  literalBrackets: false,
  strictSlashes: true,
  nocase: false,
  debug: true,
});

const LITERAL_ESCAPES = new Set([
  '\\', '*', '?', '[', ']', '!', '@', '+', '(', ')', '{', '}', '|',
]);

function failSyntax(lineNo, message) {
  throw new Error('unsupported ignore rule at line ' + lineNo + ': ' + message);
}

function emitLiteral(ch) {
  return LITERAL_ESCAPES.has(ch) ? '\\' + ch : ch;
}

function trimTrailingUnescapedSpaces(line) {
  let end = line.length;
  while (end > 0 && line.charCodeAt(end - 1) === 32) {
    let backslashes = 0;
    for (let i = end - 2; i >= 0 && line.charCodeAt(i) === 92; i -= 1) backslashes += 1;
    if (backslashes % 2 === 1) break;
    end -= 1;
  }
  return line.slice(0, end);
}

function isAsciiAlnum(ch) {
  return /[A-Za-z0-9_]/.test(ch);
}

function checkEscapedChar(ch, lineNo) {
  if (ch === '/' || ch === '\\' || isAsciiAlnum(ch)) {
    failSyntax(lineNo, 'unsupported escape sequence');
  }
  if (ch < ' ' && ch !== '\t') {
    failSyntax(lineNo, 'unsupported control character escape');
  }
}

function parseClassChar(segment, index, lineNo) {
  const ch = segment[index];
  if (ch === '\\') {
    if (index + 1 >= segment.length) failSyntax(lineNo, 'trailing escape');
    const next = segment[index + 1];
    checkEscapedChar(next, lineNo);
    return { ch: next, next: index + 2 };
  }
  if (ch === '[') failSyntax(lineNo, 'POSIX/nested character class is not supported');
  if (ch === '/') failSyntax(lineNo, 'slash is not allowed in a character class');
  if (ch === '\0') failSyntax(lineNo, 'NUL is not allowed in a character class');
  return { ch, next: index + 1 };
}

function escapeClassChar(ch) {
  if (ch === '\\' || ch === ']' || ch === '^' || ch === '-' || ch === '[') {
    return '\\' + ch;
  }
  return ch;
}

function parseCharClass(segment, start, lineNo) {
  const length = segment.length;
  let i = start + 1;
  if (i >= length) failSyntax(lineNo, 'unclosed character class');
  let negate = false;
  if (segment[i] === '!' || segment[i] === '^') {
    negate = true;
    i += 1;
  }
  if (i >= length) failSyntax(lineNo, 'unclosed character class');
  if (segment[i] === ']') failSyntax(lineNo, 'empty character class is not supported');

  const items = [];
  let closed = false;
  while (i < length) {
    if (segment[i] === ']') {
      closed = true;
      i += 1;
      break;
    }
    const first = parseClassChar(segment, i, lineNo);
    i = first.next;
    if (i < length && segment[i] === '-' && i + 1 < length && segment[i + 1] !== ']') {
      const second = parseClassChar(segment, i + 1, lineNo);
      if (first.ch.charCodeAt(0) > second.ch.charCodeAt(0)) {
        failSyntax(lineNo, 'invalid character class range');
      }
      const unsafeRange = /[\[\]\\^\-/]/;
      if (unsafeRange.test(first.ch) || unsafeRange.test(second.ch)) {
        failSyntax(lineNo, 'unsupported character class range endpoint');
      }
      items.push({ kind: 'range', from: first.ch, to: second.ch });
      i = second.next;
      continue;
    }
    items.push({ kind: 'char', ch: first.ch });
  }
  if (!closed) failSyntax(lineNo, 'unclosed character class');
  if (items.length === 0) failSyntax(lineNo, 'empty character class is not supported');

  let body = '';
  for (const item of items) {
    if (item.kind === 'range') {
      body += escapeClassChar(item.from) + '-' + escapeClassChar(item.to);
    } else {
      body += escapeClassChar(item.ch);
    }
  }
  return { text: '[' + (negate ? '^' : '') + body + ']', next: i };
}

function compileSegment(segment, lineNo) {
  let out = '';
  let i = 0;
  while (i < segment.length) {
    const ch = segment[i];
    if (ch === '\\') {
      if (i + 1 >= segment.length) failSyntax(lineNo, 'trailing escape');
      const next = segment[i + 1];
      checkEscapedChar(next, lineNo);
      out += emitLiteral(next);
      i += 2;
      continue;
    }
    if (ch === '*') {
      if (segment[i + 1] === '*') {
        failSyntax(lineNo, 'double star must be a whole path segment');
      }
      out += '*';
      i += 1;
      continue;
    }
    if (ch === '?') {
      out += '?';
      i += 1;
      continue;
    }
    if (ch === '[') {
      const parsed = parseCharClass(segment, i, lineNo);
      out += parsed.text;
      i = parsed.next;
      continue;
    }
    if (ch === '(' || ch === ')' || ch === '{' || ch === '}' || ch === '|') {
      failSyntax(lineNo, 'regex/extglob/brace syntax is not supported');
    }
    out += emitLiteral(ch);
    i += 1;
  }
  if (out.length === 0) failSyntax(lineNo, 'empty pattern');
  return out;
}

function compileMatcher(pattern, lineNo) {
  try {
    return picomatch(pattern, PICOMATCH_OPTIONS);
  } catch (error) {
    const detail = error && typeof error.message === 'string' ? error.message : String(error);
    throw new Error('unsupported ignore rule at line ' + lineNo + ': ' + detail);
  }
}

function parseRule(rawLine, lineNo) {
  if (rawLine.length > MAX_PATTERN_CHARS) {
    throw new RangeError('ignore rule at line ' + lineNo + ' exceeds ' + MAX_PATTERN_CHARS + ' characters');
  }
  let line = trimTrailingUnescapedSpaces(rawLine);
  if (line.length === 0) return null;
  if (line.charCodeAt(0) === 35) return null; // '#'

  let negated = false;
  if (line.charCodeAt(0) === 33) { // '!'
    negated = true;
    line = line.slice(1);
    if (line.length === 0) failSyntax(lineNo, 'negation without a pattern');
  }

  let anchoredLeading = false;
  if (line.charCodeAt(0) === 47) { // '/'
    anchoredLeading = true;
    line = line.slice(1);
    if (line.length === 0) failSyntax(lineNo, 'empty anchored pattern');
  }

  let dirOnly = false;
  if (line.endsWith('/')) {
    dirOnly = true;
    line = line.slice(0, -1);
    if (line.length === 0) failSyntax(lineNo, 'empty directory pattern');
  }

  const rawSegments = line.split('/');
  const compiledSegments = [];
  for (const segment of rawSegments) {
    if (segment.length === 0) failSyntax(lineNo, 'empty path segment');
    if (segment === '.' || segment === '..') failSyntax(lineNo, 'dot path segments are not supported');
    if (segment === '**') {
      if (compiledSegments[compiledSegments.length - 1] !== '**') compiledSegments.push('**');
      continue;
    }
    if (segment.includes('**')) {
      failSyntax(lineNo, 'double star must be a whole path segment');
    }
    compiledSegments.push(compileSegment(segment, lineNo));
  }

  const fullPath = anchoredLeading || rawSegments.length > 1;
  let normalized;
  if (fullPath) {
    normalized = compiledSegments.join('/');
  } else {
    normalized = compiledSegments[0] === '**' ? '*' : compiledSegments[0];
  }

  return {
    negated,
    dirOnly,
    fullPath,
    matcher: compileMatcher(normalized, lineNo),
  };
}

function normalizeBase(base) {
  if (typeof base !== 'string') throw new TypeError('base must be a string');
  if (base.length > MAX_BASE_CHARS) throw new RangeError('base exceeds ' + MAX_BASE_CHARS + ' characters');
  if (base.includes('\0')) throw new RangeError('base must not contain NUL');
  let norm = base.replace(/\\/g, '/');
  while (norm.length > 1 && norm.endsWith('/')) norm = norm.slice(0, -1);
  if (norm === '') return '';
  if (norm.startsWith('/') || /^[A-Za-z]:/.test(norm)) {
    throw new RangeError('base must be a workspace-relative directory');
  }
  const segments = norm.split('/');
  if (segments.length > MAX_PATH_SEGMENTS) throw new RangeError('base has too many path segments');
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..') {
      throw new RangeError('base must be a normalized workspace-relative directory');
    }
  }
  return segments.join('/');
}

function normalizeRelativePath(relativePath) {
  if (typeof relativePath !== 'string') throw new TypeError('relativePath must be a string');
  if (relativePath.length === 0) throw new RangeError('relativePath must not be empty');
  if (relativePath.length > MAX_PATH_CHARS) {
    throw new RangeError('relativePath exceeds ' + MAX_PATH_CHARS + ' characters');
  }
  if (relativePath.includes('\0')) throw new RangeError('relativePath must not contain NUL');
  let norm = relativePath.replace(/\\/g, '/');
  while (norm.length > 1 && norm.endsWith('/')) norm = norm.slice(0, -1);
  if (norm.length === 0 || norm.startsWith('/') || /^[A-Za-z]:/.test(norm)) {
    throw new RangeError('relativePath must be a workspace-relative path');
  }
  const segments = norm.split('/');
  if (segments.length > MAX_PATH_SEGMENTS) throw new RangeError('relativePath has too many path segments');
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..') {
      throw new RangeError('relativePath must be a normalized workspace-relative path');
    }
  }
  return segments.join('/');
}

/**
 * 编译一个 .gitignore / .ignore 内容。
 *
 * @param {string} text 忽略规则文本
 * @param {string} [base=''] 规则文件所在的工作区相对子目录，空串表示工作区根
 * @returns {(relativePath: string, isDirectory?: boolean) => boolean | undefined}
 */
export function compileIgnoreRules(text, base = '') {
  if (typeof text !== 'string') throw new TypeError('text must be a string');
  const basePath = normalizeBase(base);
  if (text.length > MAX_TEXT_CHARS) {
    throw new RangeError('ignore text exceeds ' + MAX_TEXT_CHARS + ' characters');
  }
  if (text.includes('\0')) throw new RangeError('ignore text must not contain NUL');

  let source = text;
  if (source.charCodeAt(0) === 0xfeff) source = source.slice(1);
  const lines = source.split(/\r\n|\n|\r/);
  if (lines.length > MAX_LINES) throw new RangeError('ignore text exceeds ' + MAX_LINES + ' lines');

  const rules = [];
  for (let i = 0; i < lines.length; i += 1) {
    const rule = parseRule(lines[i], i + 1);
    if (rule !== null) rules.push(rule);
  }

  const basePrefix = basePath === '' ? '' : basePath + '/';

  function directDecision(path, isDirectory) {
    let decision;
    for (const rule of rules) {
      if (rule.dirOnly && !isDirectory) continue;
      const candidate = rule.fullPath ? path : path.slice(path.lastIndexOf('/') + 1);
      if (rule.matcher(candidate)) decision = !rule.negated;
    }
    return decision;
  }

  return function predicate(relativePath, isDirectory = false) {
    if (typeof isDirectory !== 'boolean') throw new TypeError('isDirectory must be a boolean');
    const path = normalizeRelativePath(relativePath);
    let relative;
    if (basePath === '') {
      relative = path;
    } else {
      if (path === basePath) return undefined;
      if (!path.startsWith(basePrefix)) return undefined;
      relative = path.slice(basePrefix.length);
      if (relative.length === 0) return undefined;
    }
    const segments = relative.split('/');
    let prefix = '';
    for (let i = 0; i < segments.length - 1; i += 1) {
      prefix = i === 0 ? segments[i] : prefix + '/' + segments[i];
      if (directDecision(prefix, true) === true) return true;
    }
    return directDecision(relative, isDirectory);
  };
}
