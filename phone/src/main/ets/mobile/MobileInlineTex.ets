/**
 * 手机原生壳 · 行内 TeX 数学片段转可读 Unicode。
 *
 * 只转换完整匹配且全部结构都在白名单内的简单行内数学：
 *   $ ... $ 与 \( ... \)
 * 支持整数上下标、希腊字母、常用运算符、\sqrt{...} 与 \frac{...}{...}。
 * 金额、转义、Markdown 行内代码、链接目标、双美元块及无法安全显示的复杂
 * 表达式一律原样保留。纯字符串白名单解析，不执行任何 TeX 代码。
 */

const MAX_INPUT_LENGTH: number = 64 * 1024;
const MAX_MATH_LENGTH: number = 200;
const MAX_SCRIPT_DIGITS: number = 8;
const MAX_MATH_DEPTH: number = 8;
const MAX_LINK_DEPTH: number = 4;

class TexReplacement {
  text: string;
  end: number;

  constructor(text: string, end: number) {
    this.text = text;
    this.end = end;
  }
}

function isDigitChar(ch: string): boolean {
  if (ch.length !== 1) {
    return false;
  }
  const code: number = ch.charCodeAt(0);
  return code >= 0x30 && code <= 0x39;
}

function isAsciiLetter(ch: string): boolean {
  if (ch.length !== 1) {
    return false;
  }
  const code: number = ch.charCodeAt(0);
  return (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a);
}

function isSpaceChar(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r';
}

function isScriptSpace(ch: string): boolean {
  return ch === ' ' || ch === '\t';
}

function isAllSpaces(text: string): boolean {
  if (text.length === 0) {
    return false;
  }
  for (let i: number = 0; i < text.length; i++) {
    if (!isSpaceChar(text.charAt(i))) {
      return false;
    }
  }
  return true;
}

function trimEndSpaces(text: string): string {
  let end: number = text.length;
  while (end > 0 && text.charAt(end - 1) === ' ') {
    end--;
  }
  return text.substring(0, end);
}

function trimSpaces(text: string): string {
  let start: number = 0;
  let end: number = text.length;
  while (start < end && isScriptSpace(text.charAt(start))) {
    start++;
  }
  while (end > start && isScriptSpace(text.charAt(end - 1))) {
    end--;
  }
  return text.substring(start, end);
}

function scriptGlyphs(text: string, alphabet: string): string | undefined {
  if (!text) { return undefined; }
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const index = '0123456789+-'.indexOf(text.charAt(i));
    if (index < 0) { return undefined; }
    out += alphabet.charAt(index);
  }
  return out;
}

function toSuperscript(text: string): string | undefined {
  return scriptGlyphs(text, '⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻');
}

function toSubscript(text: string): string | undefined {
  return scriptGlyphs(text, '₀₁₂₃₄₅₆₇₈₉₊₋');
}

function fractionGlyph(numerator: string, denominator: string): string | undefined {
  const key: string = numerator + '/' + denominator;
  switch (key) {
    case '1/2': return '½';
    case '1/3': return '⅓';
    case '2/3': return '⅔';
    case '1/4': return '¼';
    case '3/4': return '¾';
    case '1/5': return '⅕';
    case '2/5': return '⅖';
    case '3/5': return '⅗';
    case '4/5': return '⅘';
    case '1/6': return '⅙';
    case '5/6': return '⅚';
    case '1/7': return '⅐';
    case '1/8': return '⅛';
    case '3/8': return '⅜';
    case '5/8': return '⅝';
    case '7/8': return '⅞';
    case '1/9': return '⅑';
    case '1/10': return '⅒';
    default: return undefined;
  }
}

function isScriptChar(ch: string): boolean {
  const code: number = ch.charCodeAt(0);
  if (code === 0xb2 || code === 0xb3 || code === 0xb9) {
    return true;
  }
  return code >= 0x2070 && code <= 0x209f;
}

function isAtomic(rendered: string): boolean {
  if (rendered.length === 0) {
    return false;
  }
  if (rendered.length === 1) {
    return true;
  }
  let bases: number = 0;
  let allDigits: boolean = true;
  for (let i: number = 0; i < rendered.length; i++) {
    const ch: string = rendered.charAt(i);
    if (isScriptChar(ch)) {
      continue;
    }
    if (!isDigitChar(ch)) {
      allDigits = false;
    }
    bases++;
    if (bases > 1 && !allDigits) {
      return false;
    }
  }
  return bases === 1 || allDigits;
}

function isFullyParenthesized(text: string): boolean {
  if (text.length < 2 || text.charAt(0) !== '(' || text.charAt(text.length - 1) !== ')') {
    return false;
  }
  let depth: number = 0;
  for (let i: number = 0; i < text.length; i++) {
    const ch: string = text.charAt(i);
    if (ch === '(') {
      depth++;
    } else if (ch === ')') {
      depth--;
      if (depth < 0) {
        return false;
      }
      if (depth === 0 && i !== text.length - 1) {
        return false;
      }
    }
  }
  return depth === 0;
}

function fractionOperand(rendered: string): string {
  if (isAtomic(rendered) || isFullyParenthesized(rendered)) {
    return rendered;
  }
  return '(' + rendered + ')';
}

function isScriptBase(ch: string): boolean {
  if (ch.length !== 1) {
    return false;
  }
  if (isAsciiLetter(ch) || isDigitChar(ch)) {
    return true;
  }
  if (ch.charCodeAt(0) > 0x7e) {
    return true;
  }
  return ch === ')' || ch === ']' || ch === '|' || ch === '!' || ch === '′';
}

function plainChar(c: string): string | undefined {
  if (isAsciiLetter(c) || isDigitChar(c)) {
    return c;
  }
  if (c.charCodeAt(0) > 0x7e) {
    return c;
  }
  switch (c) {
    case '+': case '=': case '<': case '>': case '(': case ')':
    case '[': case ']': case ',': case '.': case '/': case '|':
    case ':': case ';': case '!': case '?':
      return c;
    case '-':
      return '−';
    case '*':
      return '∗';
    case '\'':
      return '′';
    default:
      return undefined;
  }
}

function texSymbol(name: string): string | undefined {
  switch (name) {
    // 小写希腊字母
    case 'alpha': return 'α';
    case 'beta': return 'β';
    case 'gamma': return 'γ';
    case 'delta': return 'δ';
    case 'epsilon': return 'ε';
    case 'varepsilon': return 'ε';
    case 'zeta': return 'ζ';
    case 'eta': return 'η';
    case 'theta': return 'θ';
    case 'vartheta': return 'ϑ';
    case 'iota': return 'ι';
    case 'kappa': return 'κ';
    case 'lambda': return 'λ';
    case 'mu': return 'μ';
    case 'nu': return 'ν';
    case 'xi': return 'ξ';
    case 'omicron': return 'ο';
    case 'pi': return 'π';
    case 'varpi': return 'ϖ';
    case 'rho': return 'ρ';
    case 'varrho': return 'ϱ';
    case 'sigma': return 'σ';
    case 'varsigma': return 'ς';
    case 'tau': return 'τ';
    case 'upsilon': return 'υ';
    case 'phi': return 'φ';
    case 'varphi': return 'φ';
    case 'chi': return 'χ';
    case 'psi': return 'ψ';
    case 'omega': return 'ω';
    // 大写希腊字母
    case 'Gamma': return 'Γ';
    case 'Delta': return 'Δ';
    case 'Theta': return 'Θ';
    case 'Lambda': return 'Λ';
    case 'Xi': return 'Ξ';
    case 'Pi': return 'Π';
    case 'Sigma': return 'Σ';
    case 'Upsilon': return 'Υ';
    case 'Phi': return 'Φ';
    case 'Psi': return 'Ψ';
    case 'Omega': return 'Ω';
    // 运算符与关系符
    case 'times': return '×';
    case 'div': return '÷';
    case 'pm': return '±';
    case 'mp': return '∓';
    case 'cdot': return '⋅';
    case 'ast': return '∗';
    case 'star': return '⋆';
    case 'circ': return '∘';
    case 'bullet': return '•';
    case 'le': case 'leq': return '≤';
    case 'ge': case 'geq': return '≥';
    case 'ne': case 'neq': return '≠';
    case 'approx': return '≈';
    case 'equiv': return '≡';
    case 'sim': return '∼';
    case 'simeq': return '≃';
    case 'cong': return '≅';
    case 'propto': return '∝';
    case 'll': return '≪';
    case 'gg': return '≫';
    case 'leqslant': return '⩽';
    case 'geqslant': return '⩾';
    case 'infty': return '∞';
    case 'partial': return '∂';
    case 'nabla': return '∇';
    case 'sum': return '∑';
    case 'prod': return '∏';
    case 'int': return '∫';
    case 'iint': return '∬';
    case 'oint': return '∮';
    case 'in': return '∈';
    case 'notin': return '∉';
    case 'ni': return '∋';
    case 'subset': return '⊂';
    case 'subseteq': return '⊆';
    case 'supset': return '⊃';
    case 'supseteq': return '⊇';
    case 'cup': return '∪';
    case 'cap': return '∩';
    case 'setminus': return '∖';
    case 'emptyset': case 'varnothing': return '∅';
    case 'forall': return '∀';
    case 'exists': return '∃';
    case 'nexists': return '∄';
    case 'neg': case 'lnot': return '¬';
    case 'land': case 'wedge': return '∧';
    case 'lor': case 'vee': return '∨';
    case 'oplus': return '⊕';
    case 'otimes': return '⊗';
    case 'to': case 'rightarrow': return '→';
    case 'leftarrow': case 'gets': return '←';
    case 'Rightarrow': case 'implies': return '⇒';
    case 'Leftarrow': return '⇐';
    case 'leftrightarrow': return '↔';
    case 'Leftrightarrow': case 'iff': return '⇔';
    case 'mapsto': return '↦';
    case 'uparrow': return '↑';
    case 'downarrow': return '↓';
    case 'longrightarrow': return '⟶';
    case 'longleftarrow': return '⟵';
    case 'angle': return '∠';
    case 'perp': return '⊥';
    case 'parallel': return '∥';
    case 'triangle': return '△';
    case 'square': return '□';
    case 'mid': return '∣';
    case 'nmid': return '∤';
    case 'prime': return '′';
    case 'langle': return '⟨';
    case 'rangle': return '⟩';
    case 'lfloor': return '⌊';
    case 'rfloor': return '⌋';
    case 'lceil': return '⌈';
    case 'rceil': return '⌉';
    case 'therefore': return '∴';
    case 'because': return '∵';
    case 'ell': return 'ℓ';
    case 'hbar': return 'ℏ';
    case 'aleph': return 'ℵ';
    case 'wp': return '℘';
    case 'Re': return 'ℜ';
    case 'Im': return 'ℑ';
    case 'dots': case 'ldots': return '…';
    case 'cdots': return '⋯';
    case 'vdots': return '⋮';
    case 'ddots': return '⋱';
    case 'vert': return '|';
    case 'Vert': return '‖';
    // 间距
    case 'quad': case 'qquad': case 'enspace': case 'thinspace': return ' ';
    case 'negthinspace': return '';
    default: return undefined;
  }
}

class MathParser {
  private src: string;
  private pos: number = 0;
  private depth: number;

  constructor(src: string, depth: number) {
    this.src = src;
    this.pos = 0;
    this.depth = depth;
  }

  parse(): string | undefined {
    if (this.depth > MAX_MATH_DEPTH) {
      return undefined;
    }
    if (this.src.length === 0 || this.src.length > MAX_MATH_LENGTH) {
      return undefined;
    }
    const n: number = this.src.length;
    let out: string = '';
    let pendingSpace: boolean = false;
    let lastScript: string = '';
    while (this.pos < n) {
      const c: string = this.src.charAt(this.pos);
      if (isSpaceChar(c)) {
        if (out.length > 0) {
          pendingSpace = true;
        }
        this.pos++;
        continue;
      }
      if (c === '~') {
        if (out.length > 0) {
          pendingSpace = true;
        }
        this.pos++;
        continue;
      }
      if (c === '^' || c === '_') {
        if (out.length === 0 || lastScript === c) {
          return undefined;
        }
        const trimmed: string = trimEndSpaces(out);
        if (trimmed.length === 0 || !isScriptBase(trimmed.charAt(trimmed.length - 1))) {
          return undefined;
        }
        const script: string | undefined = this.readScript(c);
        if (script === undefined) {
          return undefined;
        }
        out = trimmed + script;
        pendingSpace = false;
        lastScript = c;
        continue;
      }
      if (c === '\\') {
        const piece: string | undefined = this.readCommand();
        if (piece === undefined) {
          return undefined;
        }
        if (piece.length === 0) {
          continue;
        }
        if (isAllSpaces(piece)) {
          if (out.length > 0) {
            pendingSpace = true;
          }
          continue;
        }
        if (pendingSpace && out.length > 0) {
          out += ' ';
        }
        pendingSpace = false;
        out += piece;
        lastScript = '';
        continue;
      }
      const mapped: string | undefined = plainChar(c);
      if (mapped === undefined) {
        return undefined;
      }
      if (pendingSpace && out.length > 0) {
        out += ' ';
      }
      pendingSpace = false;
      out += mapped;
      lastScript = '';
      this.pos++;
    }
    if (out.length === 0 || out.length > MAX_MATH_LENGTH) {
      return undefined;
    }
    if (out.indexOf('](') >= 0) {
      return undefined;
    }
    return out;
  }

  private readScript(kind: string): string | undefined {
    const n: number = this.src.length;
    this.pos++;
    while (this.pos < n && isScriptSpace(this.src.charAt(this.pos))) {
      this.pos++;
    }
    if (this.pos >= n) {
      return undefined;
    }
    let body: string = '';
    if (this.src.charAt(this.pos) === '{') {
      const close: number = this.src.indexOf('}', this.pos + 1);
      if (close < 0) {
        return undefined;
      }
      body = trimSpaces(this.src.substring(this.pos + 1, close));
      if (body.length === 0 || body.length > MAX_SCRIPT_DIGITS + 1) {
        return undefined;
      }
      this.pos = close + 1;
    } else {
      const ch: string = this.src.charAt(this.pos);
      if (!isDigitChar(ch)) {
        return undefined;
      }
      body = ch;
      this.pos++;
    }
    let digits: number = 0;
    for (let i: number = 0; i < body.length; i++) {
      const ch: string = body.charAt(i);
      if (isDigitChar(ch)) {
        digits++;
      } else if (i === 0 && (ch === '+' || ch === '-')) {
        // 允许整数带正负号
      } else {
        return undefined;
      }
    }
    if (digits === 0) {
      return undefined;
    }
    return kind === '^' ? toSuperscript(body) : toSubscript(body);
  }

  private readCommand(): string | undefined {
    const n: number = this.src.length;
    if (this.pos >= n || this.src.charAt(this.pos) !== '\\') {
      return undefined;
    }
    this.pos++;
    if (this.pos >= n) {
      return undefined;
    }
    const first: string = this.src.charAt(this.pos);
    if (!isAsciiLetter(first)) {
      this.pos++;
      switch (first) {
        case '{': return '{';
        case '}': return '}';
        case '%': return '%';
        case '$': return '$';
        case '#': return '#';
        case '&': return '&';
        case '_': return '_';
        case '|': return '‖';
        case ',': case ';': case ':': case ' ': return ' ';
        case '!': return '';
        default: return undefined;
      }
    }
    const start: number = this.pos;
    while (this.pos < n && isAsciiLetter(this.src.charAt(this.pos))) {
      this.pos++;
    }
    const name: string = this.src.substring(start, this.pos);
    if (name === 'frac') {
      return this.readFraction();
    }
    if (name === 'sqrt') {
      return this.readSqrt();
    }
    return texSymbol(name);
  }

  private parseSub(raw: string): string | undefined {
    if (raw.length === 0 || raw.length > MAX_MATH_LENGTH) {
      return undefined;
    }
    if (this.depth + 1 > MAX_MATH_DEPTH) {
      return undefined;
    }
    const parser: MathParser = new MathParser(raw, this.depth + 1);
    return parser.parse();
  }

  private readArgument(): string | undefined {
    const n: number = this.src.length;
    while (this.pos < n && isScriptSpace(this.src.charAt(this.pos))) {
      this.pos++;
    }
    if (this.pos >= n) {
      return undefined;
    }
    const first: string = this.src.charAt(this.pos);
    if (first === '{') {
      let depth: number = 0;
      const start: number = this.pos + 1;
      let i: number = this.pos;
      while (i < n) {
        const ch: string = this.src.charAt(i);
        if (ch === '\\' && i + 1 < n) {
          i += 2;
          continue;
        }
        if (ch === '{') {
          depth++;
        } else if (ch === '}') {
          depth--;
          if (depth === 0) {
            const raw: string = this.src.substring(start, i);
            if (raw.length > MAX_MATH_LENGTH) {
              return undefined;
            }
            this.pos = i + 1;
            return raw;
          }
        }
        i++;
      }
      return undefined;
    }
    if (first === '\\') {
      const start: number = this.pos;
      this.pos++;
      if (this.pos >= n) {
        return undefined;
      }
      if (isAsciiLetter(this.src.charAt(this.pos))) {
        while (this.pos < n && isAsciiLetter(this.src.charAt(this.pos))) {
          this.pos++;
        }
      } else {
        this.pos++;
      }
      return this.src.substring(start, this.pos);
    }
    if (isAsciiLetter(first) || isDigitChar(first) || first.charCodeAt(0) > 0x7e) {
      this.pos++;
      return first;
    }
    return undefined;
  }

  private readFraction(): string | undefined {
    const numRaw: string | undefined = this.readArgument();
    if (numRaw === undefined) {
      return undefined;
    }
    const denRaw: string | undefined = this.readArgument();
    if (denRaw === undefined) {
      return undefined;
    }
    const numerator: string | undefined = this.parseSub(numRaw);
    if (numerator === undefined) {
      return undefined;
    }
    const denominator: string | undefined = this.parseSub(denRaw);
    if (denominator === undefined) {
      return undefined;
    }
    const glyph: string | undefined = fractionGlyph(numerator, denominator);
    if (glyph !== undefined) {
      return glyph;
    }
    return fractionOperand(numerator) + '/' + fractionOperand(denominator);
  }

  private readSqrt(): string | undefined {
    const n: number = this.src.length;
    while (this.pos < n && isScriptSpace(this.src.charAt(this.pos))) {
      this.pos++;
    }
    let prefix: string = '';
    if (this.pos < n && this.src.charAt(this.pos) === '[') {
      const close: number = this.src.indexOf(']', this.pos + 1);
      if (close < 0) {
        return undefined;
      }
      const indexText: string = trimSpaces(this.src.substring(this.pos + 1, close));
      if (indexText.length === 0 || indexText.length > MAX_SCRIPT_DIGITS) {
        return undefined;
      }
      for (let i: number = 0; i < indexText.length; i++) {
        if (!isDigitChar(indexText.charAt(i))) {
          return undefined;
        }
      }
      if (indexText === '0' || indexText === '1') {
        return undefined;
      }
      if (indexText !== '2') {
        const sup: string | undefined = toSuperscript(indexText);
        if (sup === undefined) {
          return undefined;
        }
        prefix = sup;
      }
      this.pos = close + 1;
    }
    const raw: string | undefined = this.readArgument();
    if (raw === undefined) {
      return undefined;
    }
    const inner: string | undefined = this.parseSub(raw);
    if (inner === undefined) {
      return undefined;
    }
    const body: string = inner.length === 1 ? inner : '(' + inner + ')';
    return prefix + '√' + body;
  }
}

function convertMath(raw: string): string | undefined {
  if (raw.length === 0 || raw.length > MAX_MATH_LENGTH) {
    return undefined;
  }
  const parser: MathParser = new MathParser(raw, 0);
  return parser.parse();
}

function convertDollarAt(text: string, start: number): TexReplacement | undefined {
  const n: number = text.length;
  const openerNext: string = start + 1 < n ? text.charAt(start + 1) : '';
  if (openerNext === '' || isSpaceChar(openerNext) || openerNext === '$') {
    return undefined;
  }
  let j: number = start + 1;
  while (j < n) {
    if (j - (start + 1) > MAX_MATH_LENGTH) {
      return undefined;
    }
    const ch: string = text.charAt(j);
    if (ch === '\n' || ch === '\r') {
      return undefined;
    }
    if (ch === '\\') {
      if (j + 1 < n) {
        j += 2;
        continue;
      }
      return undefined;
    }
    if (ch === '$') {
      const prev: string = text.charAt(j - 1);
      const after: string = j + 1 < n ? text.charAt(j + 1) : '';
      if (isSpaceChar(prev) || isDigitChar(after) || after === '$') {
        return undefined;
      }
      const raw: string = text.substring(start + 1, j);
      if (raw.length === 0 || raw.length > MAX_MATH_LENGTH) {
        return undefined;
      }
      const converted: string | undefined = convertMath(raw);
      if (converted !== undefined) {
        return new TexReplacement(converted, j + 1);
      }
      return new TexReplacement(text.substring(start, j + 1), j + 1);
    }
    j++;
  }
  return undefined;
}

function convertParenAt(text: string, start: number): TexReplacement | undefined {
  const n: number = text.length;
  const contentStart: number = start + 2;
  let j: number = contentStart;
  while (j < n) {
    if (j - contentStart > MAX_MATH_LENGTH) {
      return undefined;
    }
    const ch: string = text.charAt(j);
    if (ch === '\n' || ch === '\r') {
      return undefined;
    }
    if (ch === '\\') {
      const after: string = j + 1 < n ? text.charAt(j + 1) : '';
      if (after === ')') {
        const raw: string = text.substring(contentStart, j);
        if (raw.length === 0 || raw.length > MAX_MATH_LENGTH) {
          return undefined;
        }
        const converted: string | undefined = convertMath(raw);
        if (converted !== undefined) {
          return new TexReplacement(converted, j + 2);
        }
        return new TexReplacement(text.substring(start, j + 2), j + 2);
      }
      if (after === '') {
        return undefined;
      }
      j += 2;
      continue;
    }
    j++;
  }
  return undefined;
}

function findCodeClose(text: string, from: number, run: number): number {
  const n: number = text.length;
  let i: number = from;
  while (i < n) {
    if (text.charAt(i) !== '`') {
      i++;
      continue;
    }
    let j: number = i;
    while (j < n && text.charAt(j) === '`') {
      j++;
    }
    if (j - i === run) {
      return i;
    }
    i = j;
  }
  return -1;
}

function findLinkClose(text: string, from: number): number {
  const n: number = text.length;
  let depth: number = 1;
  let i: number = from;
  while (i < n) {
    const ch: string = text.charAt(i);
    if (ch === '\n' || ch === '\r') {
      return -1;
    }
    if (ch === '\\' && i + 1 < n) {
      i += 2;
      continue;
    }
    if (ch === '(') {
      depth++;
    } else if (ch === ')') {
      depth--;
      if (depth === 0) {
        return i;
      }
    }
    i++;
  }
  return -1;
}

function findDollarRun(text: string, from: number): number {
  const n: number = text.length;
  let i: number = from;
  while (i < n) {
    if (text.charAt(i) !== '$') {
      i++;
      continue;
    }
    let j: number = i;
    while (j < n && text.charAt(j) === '$') {
      j++;
    }
    if (j - i >= 2) {
      return i;
    }
    i = j;
  }
  return -1;
}

function convertText(text: string, depth: number): string {
  if (depth > MAX_LINK_DEPTH) {
    return text;
  }
  const n: number = text.length;
  const parts: string[] = [];
  let i: number = 0;
  while (i < n) {
    const c: string = text.charAt(i);
    if (c === '\\') {
      const next: string = i + 1 < n ? text.charAt(i + 1) : '';
      if (next === '(') {
        const found: TexReplacement | undefined = convertParenAt(text, i);
        if (found !== undefined) {
          parts.push(found.text);
          i = found.end;
          continue;
        }
      }
      if (next !== '') {
        parts.push(text.substring(i, i + 2));
        i += 2;
      } else {
        parts.push('\\');
        i++;
      }
      continue;
    }
    if (c === '`') {
      let runEnd: number = i;
      while (runEnd < n && text.charAt(runEnd) === '`') {
        runEnd++;
      }
      const run: number = runEnd - i;
      const close: number = findCodeClose(text, runEnd, run);
      if (close >= 0) {
        parts.push(text.substring(i, close + run));
        i = close + run;
      } else {
        parts.push(text.substring(i, runEnd));
        i = runEnd;
      }
      continue;
    }
    if (c === '[') {
      const mid: number = text.indexOf('](', i + 1);
      if (mid > 0) {
        const close: number = findLinkClose(text, mid + 2);
        if (close > mid) {
          const label: string = text.substring(i + 1, mid);
          const convertedLabel: string = convertText(label, depth + 1);
          const target: string = text.substring(mid + 2, close);
          parts.push('[' + convertedLabel + '](' + target + ')');
          i = close + 1;
          continue;
        }
      }
      parts.push('[');
      i++;
      continue;
    }
    if (c === '$') {
      if (i + 1 < n && text.charAt(i + 1) === '$') {
        let runEnd: number = i;
        while (runEnd < n && text.charAt(runEnd) === '$') {
          runEnd++;
        }
        const run: number = runEnd - i;
        if (run === 2) {
          const close: number = findDollarRun(text, runEnd);
          if (close >= 0) {
            let closeEnd: number = close;
            while (closeEnd < n && text.charAt(closeEnd) === '$') {
              closeEnd++;
            }
            parts.push(text.substring(i, closeEnd));
            i = closeEnd;
            continue;
          }
        }
        parts.push(text.substring(i, runEnd));
        i = runEnd;
        continue;
      }
      const found: TexReplacement | undefined = convertDollarAt(text, i);
      if (found !== undefined) {
        parts.push(found.text);
        i = found.end;
        continue;
      }
      parts.push('$');
      i++;
      continue;
    }
    parts.push(c);
    i++;
  }
  return parts.join('');
}

/**
 * 将完整匹配的简单行内 TeX 转为可读 Unicode；其余内容原样返回。
 * 任何异常或超限输入都不抛错，直接返回原文。
 */
export function inlineTexText(text: string): string {
  try {
    if (text.length === 0 || text.length > MAX_INPUT_LENGTH) {
      return text;
    }
    if (text.indexOf('$') < 0 && text.indexOf('\\(') < 0) {
      return text;
    }
    const result: string = convertText(text, 0);
    if (result.length > text.length) {
      return text;
    }
    return result;
  } catch (_err) {
    return text;
  }
}