/**
 * 手机原生壳 · TeX 子集纯解析器。
 *
 * 只做白名单递归下降解析，不执行任何 TeX 代码，不支持宏、环境或外部引用。
 * 输出受限节点树，未知命令、畸形分组、越界输入一律返回 undefined。
 */

export interface TexNode {
  kind: string;
  text: string;
  children: TexNode[];
}

const MAX_SOURCE_CHARS: number = 4096;
const MAX_DEPTH: number = 32;
const MAX_NODES: number = 512;

function isSpaceChar(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f' || ch === '~';
}

function isAsciiLetter(ch: string): boolean {
  if (ch.length !== 1) {
    return false;
  }
  const code: number = ch.charCodeAt(0);
  return (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a);
}

function isDigitChar(ch: string): boolean {
  if (ch.length !== 1) {
    return false;
  }
  const code: number = ch.charCodeAt(0);
  return code >= 0x30 && code <= 0x39;
}

function isGreekCode(code: number): boolean {
  return (code >= 0x0391 && code <= 0x03a9) || (code >= 0x03b1 && code <= 0x03c9);
}

function isSurrogateCode(code: number): boolean {
  return code >= 0xd800 && code <= 0xdfff;
}

function isPlainTextChar(ch: string): boolean {
  switch (ch) {
    case '+': case '=': case '<': case '>': case '(': case ')':
    case '[': case ']': case ',': case '.': case '/': case '|':
    case ':': case ';': case '!': case '?':
      return true;
    default:
      return false;
  }
}

function greekVar(name: string): string | undefined {
  switch (name) {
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
    default: return undefined;
  }
}

function bigSymbol(name: string): string | undefined {
  switch (name) {
    case 'sum': return '∑';
    case 'prod': return '∏';
    case 'int': return '∫';
    default: return undefined;
  }
}

function functionText(name: string): string | undefined {
  switch (name) {
    case 'sin': case 'cos': case 'tan': case 'cot': case 'sec': case 'csc':
    case 'arcsin': case 'arccos': case 'arctan':
    case 'sinh': case 'cosh': case 'tanh': case 'coth':
    case 'log': case 'ln': case 'lg': case 'exp':
    case 'lim': case 'max': case 'min': case 'sup': case 'inf':
    case 'det': case 'dim': case 'gcd': case 'deg': case 'arg':
    case 'Pr': case 'ker': case 'hom':
      return name;
    case 'limsup': return 'lim sup';
    case 'liminf': return 'lim inf';
    case 'bmod': case 'mod': return 'mod';
    default: return undefined;
  }
}

function symbolText(name: string): string | undefined {
  switch (name) {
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
    default: return undefined;
  }
}

function isIgnoredCommand(name: string): boolean {
  switch (name) {
    case 'quad': case 'qquad': case 'enspace': case 'thinspace': case 'negthinspace':
    case 'medspace': case 'thickspace': case 'negmedspace': case 'negthickspace':
    case 'displaystyle': case 'textstyle': case 'scriptstyle': case 'scriptscriptstyle':
    case 'limits': case 'nolimits':
      return true;
    default:
      return false;
  }
}

class TexParser {
  source: string;
  pos: number;
  nodes: number;

  constructor(source: string) {
    this.source = source;
    this.pos = 0;
    this.nodes = 0;
  }

  makeNode(kind: string, text: string, children: TexNode[]): TexNode | undefined {
    this.nodes += 1;
    if (this.nodes > MAX_NODES) {
      return undefined;
    }
    return { kind: kind, text: text, children: children };
  }

  makeEmptyRow(): TexNode | undefined {
    return this.makeNode('row', '', []);
  }

  skipSpace(): void {
    const n: number = this.source.length;
    while (this.pos < n && isSpaceChar(this.source.charAt(this.pos))) {
      this.pos += 1;
    }
  }

  commandNameAt(start: number): string {
    const n: number = this.source.length;
    if (start >= n || this.source.charAt(start) !== '\\' || start + 1 >= n) {
      return '';
    }
    if (!isAsciiLetter(this.source.charAt(start + 1))) {
      return '';
    }
    let i: number = start + 2;
    while (i < n && isAsciiLetter(this.source.charAt(i))) {
      i += 1;
    }
    return this.source.substring(start + 1, i);
  }

  collapse(nodes: TexNode[]): TexNode | undefined {
    if (nodes.length === 1) {
      return nodes[0];
    }
    return this.makeNode('row', '', nodes);
  }

  parseDocument(): TexNode | undefined {
    const nodes: TexNode[] | undefined = this.parseSequence(0);
    if (nodes === undefined) {
      return undefined;
    }
    this.skipSpace();
    if (this.pos !== this.source.length || nodes.length === 0) {
      return undefined;
    }
    return this.makeNode('row', '', nodes);
  }

  parseSequence(depth: number): TexNode[] | undefined {
    if (depth > MAX_DEPTH) {
      return undefined;
    }
    const out: TexNode[] = [];
    const n: number = this.source.length;
    while (true) {
      this.skipSpace();
      if (this.pos >= n) {
        break;
      }
      const c: string = this.source.charAt(this.pos);
      if (c === '}') {
        break;
      }
      if (c === '\\') {
        const name: string = this.commandNameAt(this.pos);
        if (name === 'right') {
          break;
        }
        if (name.length > 0 && isIgnoredCommand(name)) {
          this.pos += 1 + name.length;
          continue;
        }
        if (name.length === 0 && this.pos + 1 < n) {
          const next: string = this.source.charAt(this.pos + 1);
          if (next === ',' || next === ';' || next === ':' || next === '!' || next === ' ') {
            this.pos += 2;
            continue;
          }
        }
      }
      const atom: TexNode | undefined = this.parseAtom(depth);
      if (atom === undefined) {
        return undefined;
      }
      out.push(atom);
      if (out.length > MAX_NODES) {
        return undefined;
      }
    }
    return out;
  }

  parseAtom(depth: number): TexNode | undefined {
    if (depth > MAX_DEPTH) {
      return undefined;
    }
    const c: string = this.source.charAt(this.pos);
    let base: TexNode | undefined = undefined;
    if (c === '^' || c === '_') {
      base = this.makeEmptyRow();
    } else {
      base = this.parsePrimary(depth);
    }
    if (base === undefined) {
      return undefined;
    }
    return this.parseScripts(base, depth);
  }

  parseScripts(base: TexNode, depth: number): TexNode | undefined {
    const n: number = this.source.length;
    let sup: TexNode | undefined = undefined;
    let sub: TexNode | undefined = undefined;
    while (true) {
      this.skipSpace();
      if (this.pos >= n) {
        break;
      }
      const c: string = this.source.charAt(this.pos);
      if (c === '\\') {
        const skipped: string = this.commandNameAt(this.pos);
        if (skipped.length > 0 && isIgnoredCommand(skipped)) {
          this.pos += 1 + skipped.length;
          continue;
        }
      }
      if (c === '^') {
        if (sup !== undefined) {
          return undefined;
        }
        this.pos += 1;
        const arg: TexNode | undefined = this.parseScriptArg(depth + 1);
        if (arg === undefined) {
          return undefined;
        }
        sup = arg;
      } else if (c === '_') {
        if (sub !== undefined) {
          return undefined;
        }
        this.pos += 1;
        const arg: TexNode | undefined = this.parseScriptArg(depth + 1);
        if (arg === undefined) {
          return undefined;
        }
        sub = arg;
      } else if (c === '\'') {
        if (sup !== undefined) {
          return undefined;
        }
        let primes: string = '';
        while (this.pos < n && this.source.charAt(this.pos) === '\'') {
          primes += '′';
          this.pos += 1;
        }
        const prime: TexNode | undefined = this.makeNode('text', primes, []);
        if (prime === undefined) {
          return undefined;
        }
        sup = prime;
      } else {
        break;
      }
    }
    if (sup === undefined && sub === undefined) {
      return base;
    }
    let supNode: TexNode;
    let subNode: TexNode;
    if (sup !== undefined) {
      supNode = sup;
    } else {
      const emptySup: TexNode | undefined = this.makeEmptyRow();
      if (emptySup === undefined) {
        return undefined;
      }
      supNode = emptySup;
    }
    if (sub !== undefined) {
      subNode = sub;
    } else {
      const emptySub: TexNode | undefined = this.makeEmptyRow();
      if (emptySub === undefined) {
        return undefined;
      }
      subNode = emptySub;
    }
    const children: TexNode[] = [base, supNode, subNode];
    return this.makeNode('scripts', '', children);
  }

  parseScriptArg(depth: number): TexNode | undefined {
    this.skipSpace();
    if (this.pos >= this.source.length) {
      return undefined;
    }
    if (this.source.charAt(this.pos) === '{') {
      return this.parseGroup(depth);
    }
    return this.parsePrimary(depth);
  }

  parseArg(depth: number): TexNode | undefined {
    this.skipSpace();
    if (this.pos >= this.source.length) {
      return undefined;
    }
    const c: string = this.source.charAt(this.pos);
    if (c === '{') {
      return this.parseGroup(depth);
    }
    if (c === '}' || c === '^' || c === '_' || c === '\'') {
      return undefined;
    }
    if (isDigitChar(c)) {
      this.pos += 1;
      return this.makeNode('text', c, []);
    }
    return this.parsePrimary(depth);
  }

  parseGroup(depth: number): TexNode | undefined {
    const n: number = this.source.length;
    if (this.pos >= n || this.source.charAt(this.pos) !== '{') {
      return undefined;
    }
    this.pos += 1;
    const nodes: TexNode[] | undefined = this.parseSequence(depth + 1);
    if (nodes === undefined) {
      return undefined;
    }
    this.skipSpace();
    if (this.pos >= n || this.source.charAt(this.pos) !== '}') {
      return undefined;
    }
    this.pos += 1;
    if (nodes.length === 0) {
      return undefined;
    }
    return this.collapse(nodes);
  }

  parsePrimary(depth: number): TexNode | undefined {
    const n: number = this.source.length;
    if (this.pos >= n || depth > MAX_DEPTH) {
      return undefined;
    }
    const c: string = this.source.charAt(this.pos);
    if (c === '{') {
      return this.parseGroup(depth);
    }
    if (c === '\\') {
      return this.parseCommand(depth + 1);
    }
    if (isAsciiLetter(c)) {
      this.pos += 1;
      return this.makeNode('var', c, []);
    }
    if (isDigitChar(c)) {
      return this.parseNumber();
    }
    if (c === '-') {
      this.pos += 1;
      return this.makeNode('text', '−', []);
    }
    if (c === '*') {
      this.pos += 1;
      return this.makeNode('text', '∗', []);
    }
    if (c === '}' || c === '^' || c === '_' || c === '\'' ||
      c === '$' || c === '#' || c === '%' || c === '&' || c === '`') {
      return undefined;
    }
    const code: number = c.charCodeAt(0);
    if (code > 0x7e) {
      if (code >= 0x7f && code <= 0x9f) {
        return undefined;
      }
      if (isSurrogateCode(code)) {
        return undefined;
      }
      if (isGreekCode(code)) {
        this.pos += 1;
        return this.makeNode('var', c, []);
      }
      const start: number = this.pos;
      this.pos += 1;
      while (this.pos < n) {
        const nextCode: number = this.source.charCodeAt(this.pos);
        if (nextCode <= 0x7e || (nextCode >= 0x7f && nextCode <= 0x9f)) {
          break;
        }
        if (isSurrogateCode(nextCode) || isGreekCode(nextCode)) {
          break;
        }
        this.pos += 1;
      }
      return this.makeNode('text', this.source.substring(start, this.pos), []);
    }
    if (isPlainTextChar(c)) {
      this.pos += 1;
      return this.makeNode('text', c, []);
    }
    return undefined;
  }

  parseNumber(): TexNode | undefined {
    const n: number = this.source.length;
    const start: number = this.pos;
    while (this.pos < n && isDigitChar(this.source.charAt(this.pos))) {
      this.pos += 1;
    }
    if (this.pos + 1 < n && this.source.charAt(this.pos) === '.' &&
      isDigitChar(this.source.charAt(this.pos + 1))) {
      this.pos += 1;
      while (this.pos < n && isDigitChar(this.source.charAt(this.pos))) {
        this.pos += 1;
      }
    }
    return this.makeNode('text', this.source.substring(start, this.pos), []);
  }

  parseCommand(depth: number): TexNode | undefined {
    const n: number = this.source.length;
    const start: number = this.pos + 1;
    if (start >= n || depth > MAX_DEPTH) {
      return undefined;
    }
    const first: string = this.source.charAt(start);
    if (!isAsciiLetter(first)) {
      this.pos = start + 1;
      switch (first) {
        case '{': return this.makeNode('text', '{', []);
        case '}': return this.makeNode('text', '}', []);
        case '%': return this.makeNode('text', '%', []);
        case '$': return this.makeNode('text', '$', []);
        case '#': return this.makeNode('text', '#', []);
        case '&': return this.makeNode('text', '&', []);
        case '_': return this.makeNode('text', '_', []);
        case '|': return this.makeNode('text', '‖', []);
        default: return undefined;
      }
    }
    let i: number = start + 1;
    while (i < n && isAsciiLetter(this.source.charAt(i))) {
      i += 1;
    }
    const name: string = this.source.substring(start, i);
    this.pos = i;
    if (name === 'frac' || name === 'dfrac' || name === 'tfrac') {
      const top: TexNode | undefined = this.parseArg(depth);
      if (top === undefined) {
        return undefined;
      }
      const bottom: TexNode | undefined = this.parseArg(depth);
      if (bottom === undefined) {
        return undefined;
      }
      return this.makeNode('frac', '', [top, bottom]);
    }
    if (name === 'sqrt') {
      this.skipSpace();
      if (this.pos < n && this.source.charAt(this.pos) === '[') {
        return undefined;
      }
      const inside: TexNode | undefined = this.parseArg(depth);
      if (inside === undefined) {
        return undefined;
      }
      return this.makeNode('sqrt', '', [inside]);
    }
    if (name === 'text' || name === 'operatorname') {
      return this.parseText();
    }
    if (name === 'left') {
      return this.parseLeft(depth);
    }
    if (name === 'right') {
      return undefined;
    }
    const big: string | undefined = bigSymbol(name);
    if (big !== undefined) {
      return this.makeNode('big', big, []);
    }
    const greek: string | undefined = greekVar(name);
    if (greek !== undefined) {
      return this.makeNode('var', greek, []);
    }
    const fn: string | undefined = functionText(name);
    if (fn !== undefined) {
      return this.makeNode('text', fn, []);
    }
    const sym: string | undefined = symbolText(name);
    if (sym !== undefined) {
      return this.makeNode('text', sym, []);
    }
    return undefined;
  }

  parseText(): TexNode | undefined {
    const n: number = this.source.length;
    this.skipSpace();
    if (this.pos >= n || this.source.charAt(this.pos) !== '{') {
      return undefined;
    }
    this.pos += 1;
    let out: string = '';
    let closed: boolean = false;
    let hasText: boolean = false;
    while (this.pos < n) {
      const c: string = this.source.charAt(this.pos);
      if (c === '}') {
        this.pos += 1;
        closed = true;
        break;
      }
      if (c === '{') {
        return undefined;
      }
      if (c === '\\') {
        if (this.pos + 1 >= n) {
          return undefined;
        }
        const esc: string = this.source.charAt(this.pos + 1);
        if (esc === '{' || esc === '}' || esc === '%' || esc === '$' ||
          esc === '#' || esc === '&' || esc === '_') {
          out += esc;
          hasText = true;
          this.pos += 2;
          continue;
        }
        if (esc === ' ') {
          out += ' ';
          this.pos += 2;
          continue;
        }
        return undefined;
      }
      if (c === '\n' || c === '\r' || c === '\t' || c === '~') {
        out += ' ';
        this.pos += 1;
        continue;
      }
      const code: number = c.charCodeAt(0);
      if (code < 0x20 || code === 0x7f || isSurrogateCode(code)) {
        return undefined;
      }
      if (c === '$' || c === '%' || c === '#' || c === '&') {
        return undefined;
      }
      if (c !== ' ') {
        hasText = true;
      }
      out += c;
      this.pos += 1;
    }
    if (!closed || !hasText) {
      return undefined;
    }
    return this.makeNode('text', out, []);
  }

  readDelimiter(): string | undefined {
    const n: number = this.source.length;
    this.skipSpace();
    if (this.pos >= n) {
      return undefined;
    }
    const c: string = this.source.charAt(this.pos);
    if (c === '(' || c === ')' || c === '[' || c === ']' || c === '|') {
      this.pos += 1;
      return c;
    }
    if (c === '\\' && this.pos + 1 < n) {
      const next: string = this.source.charAt(this.pos + 1);
      if (next === '{' || next === '}') {
        this.pos += 2;
        return next;
      }
    }
    return undefined;
  }

  parseLeft(depth: number): TexNode | undefined {
    const left: string | undefined = this.readDelimiter();
    if (left === undefined || (left !== '(' && left !== '[' && left !== '{' && left !== '|')) {
      return undefined;
    }
    const nodes: TexNode[] | undefined = this.parseSequence(depth + 1);
    if (nodes === undefined) {
      return undefined;
    }
    this.skipSpace();
    if (this.commandNameAt(this.pos) !== 'right') {
      return undefined;
    }
    this.pos += 6;
    const right: string | undefined = this.readDelimiter();
    if (right === undefined) {
      return undefined;
    }
    let pair: string = '';
    if (left === '(' && right === ')') {
      pair = '()';
    } else if (left === '[' && right === ']') {
      pair = '[]';
    } else if (left === '{' && right === '}') {
      pair = '{}';
    } else if (left === '|' && right === '|') {
      pair = '||';
    } else {
      return undefined;
    }
    let content: TexNode | undefined = undefined;
    if (nodes.length === 0) {
      content = this.makeEmptyRow();
    } else {
      content = this.collapse(nodes);
    }
    if (content === undefined) {
      return undefined;
    }
    return this.makeNode('delim', pair, [content]);
  }
}

export function parseTex(source: string): TexNode | undefined {
  if (typeof source !== 'string') {
    return undefined;
  }
  if (source.length === 0 || source.length > MAX_SOURCE_CHARS) {
    return undefined;
  }
  const parser: TexParser = new TexParser(source);
  return parser.parseDocument();
}