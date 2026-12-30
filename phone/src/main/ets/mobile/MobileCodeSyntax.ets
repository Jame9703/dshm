const MAX_TEXT: number = 8192;
const MAX_RUNS: number = 192;
const LONG_MAX_TEXT: number = 32768;
const LONG_MAX_RUNS: number = 1536;

export interface CodeRun {
  text: string;
  kind: string;
}

function isSpaceCode(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 12 || code === 11;
}

function isDigitCode(code: number): boolean {
  return code >= 48 && code <= 57;
}

function isWordStartCode(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95;
}

function isWordPartCode(code: number): boolean {
  return isWordStartCode(code) || isDigitCode(code);
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xD800 && code <= 0xDBFF;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xDC00 && code <= 0xDFFF;
}

function firstTag(info: string): string {
  const length: number = info.length;
  let i: number = 0;
  while (i < length && isSpaceCode(info.charCodeAt(i))) {
    i++;
  }
  const start: number = i;
  while (i < length && !isSpaceCode(info.charCodeAt(i))) {
    i++;
  }
  if (i === start) {
    return '';
  }
  return info.slice(start, i).toLowerCase();
}

function makeAliases(): Map<string, string> {
  const map: Map<string, string> = new Map<string, string>();
  const entries: string[] = [
    'typescript', 'ecma', 'ts', 'ecma', 'tsx', 'ecma', 'mts', 'ecma', 'cts', 'ecma',
    'javascript', 'ecma', 'js', 'ecma', 'jsx', 'ecma', 'mjs', 'ecma', 'cjs', 'ecma',
    'arkts', 'ecma', 'ets', 'ecma',
    'python', 'python', 'py', 'python', 'py3', 'python', 'python3', 'python',
    'java', 'java',
    'c', 'c', 'h', 'c',
    'cpp', 'cpp', 'c++', 'cpp', 'cc', 'cpp', 'cxx', 'cpp', 'hpp', 'cpp', 'hh', 'cpp',
    'hxx', 'cpp', 'h++', 'cpp',
    'csharp', 'csharp', 'cs', 'csharp', 'c#', 'csharp',
    'rust', 'rust', 'rs', 'rust',
    'go', 'go', 'golang', 'go',
    'json', 'json', 'jsonc', 'json',
    'sql', 'sql', 'mysql', 'sql', 'postgres', 'sql', 'postgresql', 'sql', 'sqlite', 'sql',
    'plsql', 'sql', 'tsql', 'sql',
    'shell', 'shell', 'sh', 'shell', 'bash', 'shell', 'zsh', 'shell', 'shellscript', 'shell',
    'ksh', 'shell',
    'diff', 'diff', 'patch', 'diff', 'udiff', 'diff'
  ];
  for (let i: number = 0; i + 1 < entries.length; i += 2) {
    map.set(entries[i], entries[i + 1]);
  }
  return map;
}

const ALIASES: Map<string, string> = makeAliases();

export function codeHint(info: string): string {
  const tag: string = firstTag(info);
  return tag.length > 0 && ALIASES.has(tag) ? tag : '';
}

function words(value: string): Set<string> {
  const result: Set<string> = new Set<string>();
  const parts: string[] = value.split(' ');
  for (let i: number = 0; i < parts.length; i++) {
    if (parts[i].length > 0) {
      result.add(parts[i]);
    }
  }
  return result;
}

const ECMA_KEYWORDS: Set<string> = words(
  'async await break case catch class const continue debugger default delete do else export extends ' +
  'finally for from function get if import in instanceof let new of return set static super switch ' +
  'this throw try typeof var while with yield interface type enum implements namespace declare ' +
  'abstract readonly public private protected override as satisfies keyof infer is asserts module ' +
  'require struct'
);
const ECMA_TYPES: Set<string> = words(
  'string number boolean any unknown never void object symbol bigint'
);
const PYTHON_KEYWORDS: Set<string> = words(
  'and as assert async await break class continue def del elif else except finally for from global ' +
  'if import in is lambda nonlocal not or pass raise return try while with yield match case'
);
const PYTHON_TYPES: Set<string> = words(
  'int float complex bool str bytes bytearray list tuple dict set frozenset range type object memoryview'
);
const JAVA_KEYWORDS: Set<string> = words(
  'abstract assert break case catch class const continue default do else enum extends final finally ' +
  'for goto if implements import instanceof interface native new package private protected public ' +
  'return static strictfp super switch synchronized this throw throws transient try volatile while ' +
  'record sealed permits yield'
);
const JAVA_TYPES: Set<string> = words(
  'boolean byte char double float int long short void string integer character object'
);
const C_KEYWORDS: Set<string> = words(
  'auto break case const continue default do else enum extern for goto if inline register restrict ' +
  'return sizeof static struct switch typedef union volatile while _alignas _alignof _atomic ' +
  '_generic _noreturn _static_assert _thread_local'
);
const C_TYPES: Set<string> = words(
  'char double float int long short signed unsigned void bool size_t ssize_t ptrdiff_t int8_t ' +
  'uint8_t int16_t uint16_t int32_t uint32_t int64_t uint64_t file'
);
const CPP_KEYWORDS: Set<string> = words(
  'alignas alignof and and_eq asm auto bitand bitor break case catch class compl concept const ' +
  'consteval constexpr constinit const_cast continue co_await co_return co_yield decltype default ' +
  'delete do dynamic_cast else enum explicit export extern for friend goto if inline mutable namespace ' +
  'new noexcept not not_eq operator or or_eq override final private protected public reflexpr ' +
  'reinterpret_cast requires return sizeof static_assert static_cast struct switch template this ' +
  'thread_local throw try typedef typeid typename union using virtual volatile while xor xor_eq'
);
const CPP_TYPES: Set<string> = words(
  'char double float int long short signed unsigned void bool wchar_t char8_t char16_t char32_t ' +
  'string vector map set unordered_map unordered_set pair tuple array shared_ptr unique_ptr weak_ptr ' +
  'optional variant span function thread mutex size_t ssize_t ptrdiff_t int8_t uint8_t int16_t ' +
  'uint16_t int32_t uint32_t int64_t uint64_t'
);
const CSHARP_KEYWORDS: Set<string> = words(
  'abstract as base break case catch checked class const continue default delegate do else enum event ' +
  'explicit extern finally fixed for foreach goto if implicit in interface internal is lock namespace ' +
  'new operator out override params private protected public readonly ref return sealed sizeof ' +
  'stackalloc static struct switch this throw try typeof unchecked unsafe using virtual volatile ' +
  'while add alias ascending async await by descending equals from get global group into join let ' +
  'nameof on orderby partial remove select set value when where yield record init required'
);
const CSHARP_TYPES: Set<string> = words(
  'bool byte char decimal double float int long object sbyte short string uint ulong ushort void var dynamic'
);
const RUST_KEYWORDS: Set<string> = words(
  'as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod ' +
  'move mut pub ref return self static struct super trait type unsafe use where while abstract become ' +
  'box do final macro override priv typeof unsized virtual yield try union'
);
const RUST_TYPES: Set<string> = words(
  'bool char str i8 i16 i32 i64 i128 isize u8 u16 u32 u64 u128 usize f32 f64 string vec option result box'
);
const GO_KEYWORDS: Set<string> = words(
  'break default func interface select case defer go map struct chan else goto package switch const ' +
  'fallthrough if range type continue for import return var'
);
const GO_TYPES: Set<string> = words(
  'bool byte complex64 complex128 error float32 float64 int int8 int16 int32 int64 rune string uint ' +
  'uint8 uint16 uint32 uint64 uintptr any'
);
const SQL_KEYWORDS: Set<string> = words(
  'select from where insert into values update set delete create table alter drop index view join inner ' +
  'left right full outer cross on as and or not is in like between exists group by order having limit ' +
  'offset distinct union all case when then else end primary key foreign references default unique check ' +
  'constraint database schema if begin commit rollback transaction grant revoke trigger procedure ' +
  'function return returns declare while loop for elseif cursor fetch open close replace temp temporary ' +
  'asc desc over partition window with recursive returning conflict do nothing truncate rename column ' +
  'add modify change engine charset collate auto_increment unsigned zerofill enum comment describe ' +
  'explain use show databases tables variables straight_join natural using lateral first next rows only ' +
  'nulls last'
);
const SQL_TYPES: Set<string> = words(
  'int integer bigint smallint tinyint mediumint decimal numeric number float real double boolean bool ' +
  'char varchar nvarchar nchar clob text blob date time timestamp datetime interval json jsonb uuid ' +
  'serial bigserial bytea bit varbit year money smallmoney xml'
);
const SHELL_KEYWORDS: Set<string> = words(
  'if then else elif fi for in do done while until case esac function select time coproc return exit ' +
  'break continue local export readonly declare typeset unset shift source alias unalias eval exec trap ' +
  'set shopt'
);

function isKeyword(lang: string, word: string): boolean {
  if (lang === 'ecma') { return ECMA_KEYWORDS.has(word); }
  if (lang === 'python') { return PYTHON_KEYWORDS.has(word); }
  if (lang === 'java') { return JAVA_KEYWORDS.has(word); }
  if (lang === 'c') { return C_KEYWORDS.has(word); }
  if (lang === 'cpp') { return CPP_KEYWORDS.has(word); }
  if (lang === 'csharp') { return CSHARP_KEYWORDS.has(word); }
  if (lang === 'rust') { return RUST_KEYWORDS.has(word); }
  if (lang === 'go') { return GO_KEYWORDS.has(word); }
  if (lang === 'sql') { return SQL_KEYWORDS.has(word); }
  if (lang === 'shell') { return SHELL_KEYWORDS.has(word); }
  return false;
}

function isTypeName(lang: string, word: string): boolean {
  if (lang === 'ecma') { return ECMA_TYPES.has(word); }
  if (lang === 'python') { return PYTHON_TYPES.has(word); }
  if (lang === 'java') { return JAVA_TYPES.has(word); }
  if (lang === 'c') { return C_TYPES.has(word); }
  if (lang === 'cpp') { return CPP_TYPES.has(word); }
  if (lang === 'csharp') { return CSHARP_TYPES.has(word); }
  if (lang === 'rust') { return RUST_TYPES.has(word); }
  if (lang === 'go') { return GO_TYPES.has(word); }
  if (lang === 'sql') { return SQL_TYPES.has(word); }
  return false;
}

function isLiteralConstant(lang: string, word: string): boolean {
  if (lang === 'ecma') {
    return word === 'true' || word === 'false' || word === 'null' || word === 'undefined' ||
      word === 'nan' || word === 'infinity';
  }
  if (lang === 'python' || lang === 'rust') {
    return word === 'true' || word === 'false' || word === 'none';
  }
  if (lang === 'java' || lang === 'csharp') {
    return word === 'true' || word === 'false' || word === 'null';
  }
  if (lang === 'c' || lang === 'cpp') {
    return word === 'true' || word === 'false' || word === 'null' || word === 'nullptr';
  }
  if (lang === 'go') {
    return word === 'true' || word === 'false' || word === 'nil' || word === 'iota';
  }
  if (lang === 'sql') {
    return word === 'null' || word === 'true' || word === 'false' || word === 'current_date' ||
      word === 'current_time' || word === 'current_timestamp' || word === 'current_user' ||
      word === 'session_user';
  }
  if (lang === 'shell') {
    return word === 'true' || word === 'false';
  }
  return false;
}

function isTypeDeclarator(word: string): boolean {
  return word === 'class' || word === 'interface' || word === 'struct' || word === 'enum' ||
    word === 'trait' || word === 'type' || word === 'union' || word === 'record' ||
    word === 'impl' || word === 'namespace' || word === 'module' || word === 'protocol';
}

function isFunctionDeclarator(word: string): boolean {
  return word === 'function' || word === 'def' || word === 'fn' || word === 'func' ||
    word === 'procedure';
}

function isTypePrefix(lang: string, word: string): boolean {
  if (word === 'new' || word === 'extends' || word === 'implements' || word === 'instanceof') {
    return true;
  }
  if (word === 'as') { return lang === 'ecma'; }
  if (word === 'impl') { return lang === 'rust'; }
  return false;
}

function isUpperConstant(word: string): boolean {
  if (word.length < 2) { return false; }
  let upper: number = 0;
  for (let i: number = 0; i < word.length; i++) {
    const code: number = word.charCodeAt(i);
    if (code >= 97 && code <= 122) { return false; }
    if (code >= 65 && code <= 90) { upper++; }
  }
  return upper > 0;
}

class RunWriter {
  private kinds: string[] = [];
  private parts: string[][] = [];
  private overflowed: boolean = false;
  private maxRuns: number;

  constructor(maxRuns: number) {
    this.maxRuns = maxRuns;
  }

  add(text: string, kind: string): void {
    if (text.length === 0 || this.overflowed) { return; }
    const count: number = this.kinds.length;
    if (count > 0 && this.kinds[count - 1] === kind) {
      this.parts[count - 1].push(text);
      return;
    }
    if (count >= this.maxRuns) {
      this.overflowed = true;
      return;
    }
    this.kinds.push(kind);
    const list: string[] = [text];
    this.parts.push(list);
  }

  overflow(): boolean {
    return this.overflowed;
  }

  finish(): CodeRun[] {
    if (this.overflowed) { return []; }
    const runs: CodeRun[] = [];
    for (let i: number = 0; i < this.kinds.length; i++) {
      runs.push({ text: this.parts[i].join(''), kind: this.kinds[i] });
    }
    return runs;
  }
}

class Lexer {
  private text: string;
  private length: number;
  private lang: string;
  private out: RunWriter;
  private prevWord: string = '';

  constructor(text: string, lang: string, maxRuns: number) {
    this.text = text;
    this.length = text.length;
    this.lang = lang;
    this.out = new RunWriter(maxRuns);
  }

  run(): CodeRun[] {
    if (this.lang === 'diff') {
      this.runDiff();
      return this.out.finish();
    }
    if (this.lang === 'json') {
      this.runJson();
      return this.out.finish();
    }
    let i: number = 0;
    while (i < this.length && !this.out.overflow()) {
      const c: string = this.text.charAt(i);
      const code: number = this.text.charCodeAt(i);
      if (isSpaceCode(code)) {
        let j: number = i + 1;
        while (j < this.length && isSpaceCode(this.text.charCodeAt(j))) { j++; }
        this.out.add(this.text.slice(i, j), 'plain');
        i = j;
        continue;
      }
      const commentEnd: number = this.commentEnd(i, c);
      if (commentEnd >= 0) { i = commentEnd; continue; }
      const stringEnd: number = this.stringEnd(i, c);
      if (stringEnd >= 0) { this.prevWord = ''; i = stringEnd; continue; }
      if (this.lang === 'shell' && c === '$') {
        const next: number = this.shellVariableEnd(i);
        this.out.add(this.text.slice(i, next), next > i + 1 ? 'constant' : 'plain');
        this.prevWord = '';
        i = next;
        continue;
      }
      if (isDigitCode(code) ||
        (c === '.' && i + 1 < this.length && isDigitCode(this.text.charCodeAt(i + 1)) &&
          (i === 0 || this.text.charAt(i - 1) !== '.'))) {
        const j: number = this.numberEnd(i);
        this.out.add(this.text.slice(i, j), 'number');
        this.prevWord = '';
        i = j;
        continue;
      }
      if (isWordStartCode(code) || (this.lang === 'ecma' && code === 36)) {
        let j: number = i + 1;
        while (j < this.length) {
          const part: number = this.text.charCodeAt(j);
          if (isWordPartCode(part) || (this.lang === 'ecma' && part === 36)) { j++; } else { break; }
        }
        const word: string = this.text.slice(i, j);
        const lower: string = word.toLowerCase();
        this.out.add(word, this.wordKind(word, lower, i, j));
        this.prevWord = lower;
        i = j;
        continue;
      }
      this.out.add(c, 'plain');
      this.prevWord = '';
      i++;
    }
    return this.out.finish();
  }

  private lineCommentEnd(start: number): number {
    let j: number = start;
    while (j < this.length) {
      const code: number = this.text.charCodeAt(j);
      if (code === 10 || code === 13) { break; }
      j++;
    }
    this.out.add(this.text.slice(start, j), 'comment');
    return j;
  }

  private blockCommentEnd(start: number): number {
    let j: number = start + 2;
    if (this.lang === 'rust') {
      let depth: number = 1;
      while (j < this.length && depth > 0) {
        if (this.text.charAt(j) === '/' && j + 1 < this.length && this.text.charAt(j + 1) === '*') {
          depth++;
          j += 2;
        } else if (this.text.charAt(j) === '*' && j + 1 < this.length && this.text.charAt(j + 1) === '/') {
          depth--;
          j += 2;
        } else {
          j++;
        }
      }
    } else {
      while (j < this.length) {
        if (this.text.charAt(j) === '*' && j + 1 < this.length && this.text.charAt(j + 1) === '/') {
          j += 2;
          break;
        }
        j++;
      }
    }
    this.out.add(this.text.slice(start, j), 'comment');
    return j;
  }

  private commentEnd(start: number, c: string): number {
    if (this.lang === 'python') {
      return c === '#' ? this.lineCommentEnd(start) : -1;
    }
    if (this.lang === 'shell') {
      if (c !== '#' || !this.shellCommentStart(start)) { return -1; }
      return this.lineCommentEnd(start);
    }
    if (c === '/') {
      const next: string = start + 1 < this.length ? this.text.charAt(start + 1) : '';
      if (next === '/') { return this.lineCommentEnd(start); }
      if (next === '*') { return this.blockCommentEnd(start); }
    }
    if (this.lang === 'sql' && c === '-' && start + 1 < this.length && this.text.charAt(start + 1) === '-') {
      return this.lineCommentEnd(start);
    }
    return -1;
  }

  private shellCommentStart(start: number): boolean {
    if (start === 0) { return true; }
    const previous: string = this.text.charAt(start - 1);
    return isSpaceCode(this.text.charCodeAt(start - 1)) || previous === ';' || previous === '|' ||
      previous === '&' || previous === '(' || previous === ')';
  }

  private quotedEnd(start: number, quoteIndex: number, quote: string, multiline: boolean,
    doubled: boolean, backslash: boolean): number {
    let j: number = quoteIndex + 1;
    while (j < this.length) {
      const ch: string = this.text.charAt(j);
      if (backslash && ch === '\\') {
        j += 2;
        continue;
      }
      if (ch === quote) {
        if (doubled && j + 1 < this.length && this.text.charAt(j + 1) === quote) {
          j += 2;
          continue;
        }
        j++;
        break;
      }
      if (!multiline && (ch === '\n' || ch === '\r')) { break; }
      j++;
    }
    if (j > this.length) { j = this.length; }
    this.out.add(this.text.slice(start, j), 'string');
    return j;
  }

  private pythonQuoteIndex(start: number): number {
    let j: number = start;
    let letters: number = 0;
    while (j < this.length && letters < 2) {
      const letter: string = this.text.charAt(j).toLowerCase();
      if (letter === 'r' || letter === 'b' || letter === 'f' || letter === 'u') {
        j++;
        letters++;
      } else {
        break;
      }
    }
    if (j < this.length && (this.text.charAt(j) === '"' || this.text.charAt(j) === "'")) {
      return j;
    }
    return -1;
  }

  private pythonStringEnd(start: number, quoteIndex: number): number {
    const quote: string = this.text.charAt(quoteIndex);
    if (quoteIndex + 2 < this.length && this.text.charAt(quoteIndex + 1) === quote &&
      this.text.charAt(quoteIndex + 2) === quote) {
      let j: number = quoteIndex + 3;
      while (j < this.length) {
        if (this.text.charAt(j) === '\\') {
          j += 2;
          continue;
        }
        if (j + 2 < this.length && this.text.charAt(j) === quote &&
          this.text.charAt(j + 1) === quote && this.text.charAt(j + 2) === quote) {
          j += 3;
          break;
        }
        j++;
      }
      if (j > this.length) { j = this.length; }
      this.out.add(this.text.slice(start, j), 'string');
      return j;
    }
    return this.quotedEnd(start, quoteIndex, quote, false, false, true);
  }

  private rustRawEnd(start: number): number {
    let j: number = start + 1;
    while (j < this.length && this.text.charAt(j) === '#') { j++; }
    if (j >= this.length || this.text.charAt(j) !== '"') { return -1; }
    const hashes: number = j - start - 1;
    j++;
    while (j < this.length) {
      if (this.text.charAt(j) === '"') {
        let matched: number = 0;
        while (matched < hashes && j + 1 + matched < this.length &&
          this.text.charAt(j + 1 + matched) === '#') {
          matched++;
        }
        if (matched === hashes) {
          j += hashes + 1;
          break;
        }
      }
      j++;
    }
    this.out.add(this.text.slice(start, j), 'string');
    return j;
  }

  private rustStringEnd(start: number, c: string): number {
    if (c === '"') {
      return this.quotedEnd(start, start, '"', true, false, true);
    }
    if (c === 'r') {
      return this.rustRawEnd(start);
    }
    if (c !== "'") { return -1; }
    if (start + 1 < this.length && this.text.charAt(start + 1) === '\\') {
      let j: number = start + 3;
      while (j < this.length) {
        const ch: string = this.text.charAt(j);
        if (ch === '\n' || ch === '\r') { break; }
        if (ch === "'") {
          j++;
          this.out.add(this.text.slice(start, j), 'string');
          return j;
        }
        j++;
      }
      this.out.add("'", 'plain');
      return start + 1;
    }
    if (start + 2 < this.length && this.text.charAt(start + 2) === "'") {
      this.out.add(this.text.slice(start, start + 3), 'string');
      return start + 3;
    }
    if (start + 3 < this.length && isHighSurrogate(this.text.charCodeAt(start + 1)) &&
      isLowSurrogate(this.text.charCodeAt(start + 2)) && this.text.charAt(start + 3) === "'") {
      this.out.add(this.text.slice(start, start + 4), 'string');
      return start + 4;
    }
    let j: number = start + 1;
    if (j < this.length && isWordStartCode(this.text.charCodeAt(j))) {
      j++;
      while (j < this.length && isWordPartCode(this.text.charCodeAt(j))) { j++; }
    }
    this.out.add(this.text.slice(start, j), 'plain');
    return j;
  }

  private stringEnd(start: number, c: string): number {
    if (this.lang === 'ecma') {
      if (c === '"' || c === "'") {
        return this.quotedEnd(start, start, c, false, false, true);
      }
      if (c === '\u0060') {
        return this.quotedEnd(start, start, c, true, false, true);
      }
      return -1;
    }
    if (this.lang === 'python') {
      const quoteIndex: number = this.pythonQuoteIndex(start);
      return quoteIndex >= 0 ? this.pythonStringEnd(start, quoteIndex) : -1;
    }
    if (this.lang === 'java' || this.lang === 'c' || this.lang === 'cpp' || this.lang === 'csharp') {
      if (c === '"' || c === "'") {
        return this.quotedEnd(start, start, c, false, false, true);
      }
      if (this.lang === 'csharp' && c === '@' && start + 1 < this.length &&
        this.text.charAt(start + 1) === '"') {
        return this.quotedEnd(start, start + 1, '"', true, true, false);
      }
      return -1;
    }
    if (this.lang === 'rust') {
      return this.rustStringEnd(start, c);
    }
    if (this.lang === 'go') {
      if (c === '"' || c === "'") {
        return this.quotedEnd(start, start, c, false, false, true);
      }
      if (c === '\u0060') {
        return this.quotedEnd(start, start, c, true, false, false);
      }
      return -1;
    }
    if (this.lang === 'sql') {
      if (c === "'" || c === '"') {
        return this.quotedEnd(start, start, c, true, true, true);
      }
      return -1;
    }
    if (this.lang === 'shell') {
      if (c === "'") {
        return this.quotedEnd(start, start, c, true, false, false);
      }
      if (c === '"') {
        return this.quotedEnd(start, start, c, true, false, true);
      }
      return -1;
    }
    return -1;
  }

  private numberExponentEnd(start: number): number {
    let j: number = start;
    if (j < this.length) {
      const marker: string = this.text.charAt(j);
      if (marker === 'e' || marker === 'E') {
        let k: number = j + 1;
        if (k < this.length && (this.text.charAt(k) === '+' || this.text.charAt(k) === '-')) { k++; }
        let digits: number = 0;
        while (k < this.length &&
          (isDigitCode(this.text.charCodeAt(k)) || this.text.charAt(k) === '_')) {
          k++;
          digits++;
        }
        if (digits > 0) { j = k; }
      }
    }
    return j;
  }

  private numberSuffixEnd(start: number): number {
    let j: number = start;
    while (j < this.length && isWordPartCode(this.text.charCodeAt(j))) { j++; }
    return j;
  }

  private numberEnd(start: number): number {
    let j: number = start;
    if (j >= this.length) { return j; }
    const first: string = this.text.charAt(j);
    if (first === '.') {
      j++;
      while (j < this.length && (isDigitCode(this.text.charCodeAt(j)) || this.text.charAt(j) === '_')) {
        j++;
      }
      return this.numberSuffixEnd(this.numberExponentEnd(j));
    }
    if (first === '0' && j + 1 < this.length) {
      const second: string = this.text.charAt(j + 1);
      if (second === 'x' || second === 'X') {
        j += 2;
        while (j < this.length) {
          const code: number = this.text.charCodeAt(j);
          if (isDigitCode(code) || (code >= 65 && code <= 70) || (code >= 97 && code <= 102) ||
            code === 95) { j++; } else { break; }
        }
        return this.numberSuffixEnd(j);
      }
      if (second === 'b' || second === 'B') {
        j += 2;
        while (j < this.length &&
          (this.text.charAt(j) === '0' || this.text.charAt(j) === '1' || this.text.charAt(j) === '_')) {
          j++;
        }
        return this.numberSuffixEnd(j);
      }
      if (second === 'o' || second === 'O') {
        j += 2;
        while (j < this.length) {
          const ch: string = this.text.charAt(j);
          if ((ch >= '0' && ch <= '7') || ch === '_') { j++; } else { break; }
        }
        return this.numberSuffixEnd(j);
      }
    }
    while (j < this.length && (isDigitCode(this.text.charCodeAt(j)) || this.text.charAt(j) === '_')) {
      j++;
    }
    if (j < this.length && this.text.charAt(j) === '.' &&
      !(j + 1 < this.length && this.text.charAt(j + 1) === '.')) {
      j++;
      while (j < this.length && (isDigitCode(this.text.charCodeAt(j)) || this.text.charAt(j) === '_')) {
        j++;
      }
    }
    return this.numberSuffixEnd(this.numberExponentEnd(j));
  }

  private shellVariableEnd(start: number): number {
    let j: number = start + 1;
    if (j >= this.length) { return j; }
    const next: string = this.text.charAt(j);
    if (next === '{') {
      j++;
      while (j < this.length && this.text.charAt(j) !== '}') { j++; }
      if (j < this.length) { j++; }
      return j;
    }
    if (isWordStartCode(this.text.charCodeAt(j)) || isDigitCode(this.text.charCodeAt(j))) {
      j++;
      while (j < this.length && isWordPartCode(this.text.charCodeAt(j))) { j++; }
      return j;
    }
    if ('?#@$!*0123456789-'.indexOf(next) >= 0) { return j + 1; }
    return j;
  }

  private afterDot(start: number): boolean {
    let j: number = start - 1;
    while (j >= 0 && isSpaceCode(this.text.charCodeAt(j))) { j--; }
    if (j < 0 || this.text.charAt(j) !== '.') { return false; }
    if (j > 0 && this.text.charAt(j - 1) === '.') { return false; }
    return true;
  }

  private nextNonSpace(start: number): string {
    let j: number = start;
    while (j < this.length && isSpaceCode(this.text.charCodeAt(j))) { j++; }
    return j < this.length ? this.text.charAt(j) : '';
  }

  private wordKind(word: string, lower: string, start: number, end: number): string {
    if (this.lang === 'rust' && word === 'Self') { return 'type'; }
    if (isKeyword(this.lang, lower)) { return 'keyword'; }
    if (isTypeName(this.lang, lower)) { return 'type'; }
    if (isLiteralConstant(this.lang, lower)) { return 'constant'; }
    if (isTypeDeclarator(this.prevWord)) { return 'type'; }
    if (isFunctionDeclarator(this.prevWord)) { return 'function'; }
    if (this.afterDot(start)) {
      return this.nextNonSpace(end) === '(' ? 'function' : 'property';
    }
    if (isTypePrefix(this.lang, this.prevWord)) { return 'type'; }
    if (this.nextNonSpace(end) === '(') { return 'function'; }
    if (this.lang !== 'sql' && this.lang !== 'shell' && isUpperConstant(word)) { return 'constant'; }
    const first: number = this.text.charCodeAt(start);
    if (first >= 65 && first <= 90) { return 'type'; }
    return 'plain';
  }

  private runJson(): void {
    let i: number = 0;
    while (i < this.length && !this.out.overflow()) {
      const c: string = this.text.charAt(i);
      const code: number = this.text.charCodeAt(i);
      if (isSpaceCode(code)) {
        let j: number = i + 1;
        while (j < this.length && isSpaceCode(this.text.charCodeAt(j))) { j++; }
        this.out.add(this.text.slice(i, j), 'plain');
        i = j;
        continue;
      }
      if (c === '/' && i + 1 < this.length) {
        const next: string = this.text.charAt(i + 1);
        if (next === '/') { i = this.lineCommentEnd(i); continue; }
        if (next === '*') { i = this.blockCommentEnd(i); continue; }
      }
      if (c === '"' || c === "'") {
        let j: number = i + 1;
        while (j < this.length) {
          const ch: string = this.text.charAt(j);
          if (ch === '\\') { j += 2; continue; }
          if (ch === c) { j++; break; }
          if (ch === '\n' || ch === '\r') { break; }
          j++;
        }
        if (j > this.length) { j = this.length; }
        let k: number = j;
        while (k < this.length && isSpaceCode(this.text.charCodeAt(k))) { k++; }
        const key: boolean = k < this.length && this.text.charAt(k) === ':';
        this.out.add(this.text.slice(i, j), key ? 'property' : 'string');
        i = j;
        continue;
      }
      const nextIsDigit: boolean = i + 1 < this.length && isDigitCode(this.text.charCodeAt(i + 1));
      const nextIsDotDigit: boolean = i + 2 < this.length && this.text.charAt(i + 1) === '.' &&
        isDigitCode(this.text.charCodeAt(i + 2));
      if (isDigitCode(code) || (c === '-' && (nextIsDigit || nextIsDotDigit)) ||
        (c === '.' && nextIsDigit && (i === 0 || this.text.charAt(i - 1) !== '.'))) {
        const j: number = this.numberEnd(c === '-' ? i + 1 : i);
        this.out.add(this.text.slice(i, j), 'number');
        i = j;
        continue;
      }
      if (isWordStartCode(code)) {
        let j: number = i + 1;
        while (j < this.length && isWordPartCode(this.text.charCodeAt(j))) { j++; }
        const lower: string = this.text.slice(i, j).toLowerCase();
        const kind: string = lower === 'true' || lower === 'false' || lower === 'null' ?
          'constant' : 'plain';
        this.out.add(this.text.slice(i, j), kind);
        i = j;
        continue;
      }
      this.out.add(c, 'plain');
      i++;
    }
  }

  private runDiff(): void {
    let i: number = 0;
    while (i < this.length && !this.out.overflow()) {
      let j: number = i;
      while (j < this.length) {
        const code: number = this.text.charCodeAt(j);
        if (code === 10 || code === 13) { break; }
        j++;
      }
      const line: string = this.text.slice(i, j);
      let kind: string = 'plain';
      if (line.startsWith('+') && !line.startsWith('+++ ')) {
        kind = 'added';
      } else if (line.startsWith('-') && !line.startsWith('--- ')) {
        kind = 'removed';
      }
      this.out.add(line, kind);
      if (j < this.length) {
        if (this.text.charCodeAt(j) === 13 && j + 1 < this.length &&
          this.text.charCodeAt(j + 1) === 10) {
          this.out.add(this.text.slice(j, j + 2), 'plain');
          j += 2;
        } else {
          this.out.add(this.text.slice(j, j + 1), 'plain');
          j++;
        }
      }
      i = j;
    }
  }
}

export function codeRuns(text: string, info: string): CodeRun[] {
  if (text.length === 0 || text.length > MAX_TEXT) { return []; }
  const tag: string = firstTag(info);
  if (tag.length === 0) { return []; }
  const lang: string | undefined = ALIASES.get(tag);
  if (lang === undefined) { return []; }
  const lexer: Lexer = new Lexer(text, lang, MAX_RUNS);
  return lexer.run();
}

export function longCodeRuns(text: string, info: string): CodeRun[] {
  if (text.length === 0 || text.length > LONG_MAX_TEXT) { return []; }
  const tag: string = firstTag(info);
  if (tag.length === 0) { return []; }
  const lang: string | undefined = ALIASES.get(tag);
  if (lang === undefined) { return []; }
  const lexer: Lexer = new Lexer(text, lang, LONG_MAX_RUNS);
  return lexer.run();
}
