/** 逐行有序 Thompson NFA。原生 RegExp 仅接收单个字符或字符类，永不执行用户的量词和分支。 */
import type { FileMatch } from './MobileTextSearch';

class Expression {
  kind: string;
  children: Expression[] = [];
  test?: RegExp;
  min: number = 0;
  max: number = 0;
  lazy: boolean = false;

  constructor(kind: string) { this.kind = kind; }
}

interface Instruction {
  kind: string;
  next: number;
  other: number;
  test?: RegExp;
}

class Threads {
  pc: number[] = [];
  from: number[] = [];
  count: number = 0;
}

export class MobileLinePattern {
  private source: string;
  private flags: string;
  private whole: boolean;
  private cancelled: () => boolean;
  private at: number = 0;
  private program: Instruction[] = [];
  private entry: number = 0;
  private seen: number[] = [];
  private stamp: number = 0;
  private work: number = 0;
  private current: Threads = new Threads();
  private next: Threads = new Threads();
  private bestStart: number = -1;
  private bestEnd: number = -1;
  private word: RegExp = /[\p{L}\p{M}\p{N}_]/u;
  private ascii: RegExp = /\w/u;

  constructor(source: string, matchCase: boolean, whole: boolean, cancelled: () => boolean = (): boolean => false) {
    if (!source || source.length > 256 || /[\r\n]/.test(source)) { throw new Error('pattern'); }
    this.source = source;
    this.flags = matchCase ? 'u' : 'iu';
    this.ascii = new RegExp('\\w', this.flags);
    this.whole = whole;
    this.cancelled = cancelled;
    const root = this.parse(0);
    if (this.at !== source.length) { throw new Error('parenthesis'); }
    this.entry = this.compile(root, this.emit('end', -1));
  }

  private peek(): string { return this.source.charAt(this.at); }

  private parse(depth: number): Expression {
    if (depth > 32) { throw new Error('nesting'); }
    const choice = new Expression('or');
    while (true) {
      const sequence = new Expression('sequence');
      while (this.peek() && this.peek() !== ')' && this.peek() !== '|') {
        sequence.children.push(this.quantify(this.atom(depth)));
      }
      choice.children.push(sequence);
      if (this.peek() !== '|') { break; }
      this.at++;
    }
    return choice;
  }

  private atom(depth: number): Expression {
    const start = this.at;
    const ch = this.peek();
    this.at++;
    if (ch === '(') {
      if (this.source.startsWith('?:', this.at)) { this.at += 2; }
      else if (this.peek() === '?') { throw new Error('unsupported'); }
      const group = this.parse(depth + 1);
      if (this.peek() !== ')') { throw new Error('group'); }
      this.at++;
      return group;
    }
    if (ch === '^' || ch === '$') { return new Expression(ch); }
    if (ch === '[') {
      while (this.peek() && this.peek() !== ']') {
        if (this.peek() === '\\') { this.at++; }
        this.at++;
      }
      if (this.peek() !== ']') { throw new Error('class'); }
      this.at++;
    } else if (ch === '\\') {
      const escape = this.peek();
      if (!escape) { throw new Error('escape'); }
      if (/[1-9k]/.test(escape)) { throw new Error('unsupported'); }
      this.at++;
      if (escape === 'b' || escape === 'B') { return new Expression(escape); }
      if ((escape === 'p' || escape === 'P' || escape === 'u') && this.peek() === '{') {
        const close = this.source.indexOf('}', this.at);
        if (close < 0 || !/^[a-zA-Z0-9_=]+$/.test(this.source.slice(this.at + 1, close))) {
          throw new Error('property');
        }
        this.at = close + 1;
      } else if (escape === 'u' || escape === 'x') {
        const digits = escape === 'u' ? 4 : 2;
        if (!/^[a-fA-F0-9]+$/.test(this.source.slice(this.at, this.at + digits))) { throw new Error('hex'); }
        this.at += digits;
      }
    } else if ('*+?{}]'.includes(ch)) {
      throw new Error('unexpected operator');
    } else if ((this.source.codePointAt(start) ?? 0) > 65535) {
      this.at++;
    }
    const node = new Expression('char');
    node.test = new RegExp(this.source.slice(start, this.at), this.flags);
    return node;
  }

  private quantify(child: Expression): Expression {
    const op = this.peek();
    if (!op || !'*?+{'.includes(op)) { return child; }
    if (child.kind !== 'char' && child.kind !== 'or') { throw new Error('assertion'); }
    const node = new Expression('repeat');
    node.children.push(child);
    if (op === '{') {
      const range = /^\{([0-9]+)(,([0-9]*))?\}/.exec(this.source.slice(this.at));
      if (!range) { throw new Error('range'); }
      this.at += range[0].length;
      node.min = Number(range[1]);
      node.max = range[2] === undefined ? node.min : range[3] ? Number(range[3]) : -1;
      if (node.min > 256 || node.max > 256) { throw new Error('repeat limit'); }
      if (node.max !== -1 && node.max < node.min) { throw new Error('range'); }
    } else {
      this.at++;
      node.min = op === '+' ? 1 : 0;
      node.max = op === '?' ? 1 : -1;
    }
    if (this.peek() === '?') { node.lazy = true; this.at++; }
    return node;
  }

  private emit(kind: string, next: number, other: number = -1, test?: RegExp): number {
    if (this.program.length >= 512) { throw new Error('size'); }
    this.program.push({ kind: kind, next: next, other: other, test: test });
    this.seen.push(0);
    return this.program.length - 1;
  }

  private compile(node: Expression, tail: number): number {
    if (++this.work > 4096) { throw new Error('compile limit'); }
    const children = node.children;
    if (node.kind === 'sequence') {
      for (let i = children.length - 1; i >= 0; i--) { tail = this.compile(children[i], tail); }
      return tail;
    }
    if (node.kind === 'or') {
      let pc = this.compile(children[children.length - 1], tail);
      for (let i = children.length - 2; i >= 0; i--) {
        pc = this.emit('split', this.compile(children[i], tail), pc);
      }
      return pc;
    }
    if (node.kind !== 'repeat') { return this.emit(node.kind, tail, -1, node.test); }
    if (node.max < 0) {
      const loop = this.emit('split', tail, tail);
      const step = this.compile(children[0], loop);
      if (node.lazy) { this.program[loop].other = step; } else { this.program[loop].next = step; }
      tail = loop;
    } else {
      for (let i = node.min; i < node.max; i++) {
        const step = this.compile(children[0], tail);
        tail = node.lazy ? this.emit('split', tail, step) : this.emit('split', step, tail);
      }
    }
    for (let i = 0; i < node.min; i++) { tail = this.compile(children[0], tail); }
    return tail;
  }

  // 同一输入位置只执行一次每条指令。遇到可接受结果后只保留更高优先级的候选。
  private advance(pc: number, from: number, pos: number, prev: string, ch: string): boolean {
    if (this.seen[pc] === this.stamp) { return false; }
    this.seen[pc] = this.stamp;
    if ((++this.work & 4095) === 0 && (this.work > 48000000 || this.cancelled())) {
      throw new Error('work limit');
    }
    const inst = this.program[pc];
    if (inst.kind === 'char') {
      if (ch && inst.test?.test(ch)) {
        const slot = this.next.count++;
        this.next.pc[slot] = inst.next;
        this.next.from[slot] = from;
      }
      return false;
    }
    if (inst.kind === 'end') {
      if (this.whole && this.word.test(ch)) { return false; }
      this.bestStart = from;
      this.bestEnd = pos;
      return true;
    }
    if (inst.kind === 'split') {
      return this.advance(inst.next, from, pos, prev, ch) || this.advance(inst.other, from, pos, prev, ch);
    }
    if ((inst.kind === '^' && pos !== 0) || (inst.kind === '$' && ch)) { return false; }
    if (inst.kind === 'b' || inst.kind === 'B') {
      const boundary = this.ascii.test(prev) !== this.ascii.test(ch);
      if (boundary !== (inst.kind === 'b')) { return false; }
    }
    return this.advance(inst.next, from, pos, prev, ch);
  }

  find(lines: string[], limit: number): FileMatch[] {
    const result: FileMatch[] = [];
    if (this.cancelled()) { throw new Error('cancelled'); }
    for (let row = 0; row < lines.length && result.length < limit; row++) {
      const line = lines[row];
      this.current.count = 0;
      this.bestEnd = -1;
      let pos = 0;
      let prev = '';
      while (pos <= line.length) {
        if ((pos & 4095) === 0 && this.cancelled()) { throw new Error('cancelled'); }
        const ch = pos < line.length ? String.fromCodePoint(line.codePointAt(pos) ?? 0) : '';
        this.stamp++;
        this.next.count = 0;
        let accepted = false;
        for (let k = 0; k < this.current.count && !accepted; k++) {
          accepted = this.advance(this.current.pc[k], this.current.from[k], pos, prev, ch);
        }
        if (!accepted && this.bestEnd < 0 && (!this.whole || !this.word.test(prev))) {
          this.advance(this.entry, pos, pos, prev, ch);
        }
        const old = this.current;
        this.current = this.next;
        this.next = old;
        if (!this.current.count && this.bestEnd >= 0) {
          if (this.bestEnd > this.bestStart) {
            result.push({ row: row, start: this.bestStart, end: this.bestEnd });
            if (result.length >= limit) { return result; }
            pos = this.bestEnd;
          } else {
            pos = this.bestStart + ((line.codePointAt(this.bestStart) ?? 0) > 65535 ? 2 : 1);
          }
          this.bestEnd = -1;
          const before = line.charCodeAt(pos - 1);
          prev = line.slice(before >= 0xdc00 && before <= 0xdfff ? pos - 2 : pos - 1, pos);
          continue;
        }
        prev = ch;
        pos += ch.length || 1;
      }
    }
    return result;
  }
}

/**
 * 将解析/执行阶段的错误消息归类，供界面区分不支持的语法、无效表达式和超限停止。
 * unsupported：环视、反向引用、命名捕获组、内联标志；complex：嵌套、量词、程序体积或运行步数超限；
 * cancelled：任务被取消；其余归为 invalid。
 */
export function patternErrorKind(message: string): string {
  if (message === 'unsupported') { return 'unsupported'; }
  if (message === 'cancelled') { return 'cancelled'; }
  if (message === 'work limit' || message === 'compile limit' || message === 'size' ||
    message === 'repeat limit' || message === 'nesting') { return 'complex'; }
  return 'invalid';
}
