/**
 * 手机会话输入框的引用编辑纯逻辑。
 * raw 串保留 @[label](dsh-session:base64url)；TextArea 仅呈现 @label。
 * 不读取标识内容、不访问外部资源，所有映射与编辑都在有界内存内完成。
 */

const SESSION_MARKER: string = '](dsh-session:';
const MAX_REFERENCES: number = 256;
const MAX_MENTION_LENGTH: number = 4096;
const MAX_LABEL_LENGTH: number = 2048;

class ReferenceToken {
  wireStart: number;
  wireEnd: number;
  dispStart: number;
  dispEnd: number;
  raw: string;
  label: string;
  labelWireStart: number;
  labelWireEnd: number;

  constructor(wireStart: number, wireEnd: number, dispStart: number, dispEnd: number,
    raw: string, label: string, labelWireStart: number, labelWireEnd: number) {
    this.wireStart = wireStart;
    this.wireEnd = wireEnd;
    this.dispStart = dispStart;
    this.dispEnd = dispEnd;
    this.raw = raw;
    this.label = label;
    this.labelWireStart = labelWireStart;
    this.labelWireEnd = labelWireEnd;
  }

  visible(): string {
    return `@${this.label}`;
  }
}

function isControlCode(code: number): boolean {
  return code < 0x20 || (code >= 0x7f && code <= 0x9f);
}

function isBase64UrlCode(code: number): boolean {
  if (code >= 0x41 && code <= 0x5a) {
    return true;
  }
  if (code >= 0x61 && code <= 0x7a) {
    return true;
  }
  if (code >= 0x30 && code <= 0x39) {
    return true;
  }
  return code === 0x2d || code === 0x5f;
}

function isWholeNumber(value: number): boolean {
  return value >= 0 && Math.floor(value) === value;
}

/** Document excerpts can contain literal session markup in the path or passage. */
export function mobileQuoteDisplay(body: string): string {
  if (/^\[文档引用\] \/[^\r\n]{1,4096}\.(?:docx?|xlsx|pptx?)#[^\r\n]{1,300}\n/i.test(body)) {
    return body;
  }
  return new MobileReferenceEditor(body).display;
}

export class MobileReferenceEditor {
  readonly display: string;
  private readonly wireText: string;
  private readonly tokens: ReferenceToken[];
  private budget: number;

  constructor(wire: string) {
    this.wireText = wire;
    this.budget = wire.length * 2 + 1024;
    if (wire.indexOf(SESSION_MARKER) < 0) {
      this.display = wire;
      this.tokens = [];
      return;
    }
    const parsed: ReferenceToken[] = [];
    const parts: string[] = [];
    const total: number = wire.length;
    let literalStart: number = 0;
    let index: number = 0;
    let displayDone: number = 0;
    while (index < total) {
      if (this.budget < 0 || parsed.length >= MAX_REFERENCES) {
        break;
      }
      const at: number = wire.indexOf('@', index);
      if (at < 0) {
        break;
      }
      index = at;
      if (index + 1 < total && wire.charAt(index + 1) === '[') {
        const wantDisplay: number = displayDone + (index - literalStart);
        const token: ReferenceToken | undefined = this.tryParseAt(index, wantDisplay);
        if (token !== undefined) {
          parts.push(wire.substring(literalStart, index));
          parts.push(token.visible());
          parsed.push(token);
          displayDone = token.dispEnd;
          literalStart = token.wireEnd;
          index = token.wireEnd;
          continue;
        }
      }
      index++;
    }
    parts.push(wire.substring(literalStart));
    this.tokens = parsed;
    this.display = parts.join('');
  }

  private tryParseAt(start: number, dispStart: number): ReferenceToken | undefined {
    const text: string = this.wireText;
    const total: number = text.length;
    const limit: number = Math.min(total, start + MAX_MENTION_LENGTH);
    let cursor: number = start + 2;
    const labelParts: string[] = [];
    let labelLength: number = 0;
    let closed: boolean = false;
    while (cursor < limit) {
      this.budget--;
      if (this.budget < 0) {
        return undefined;
      }
      const code: number = text.charCodeAt(cursor);
      if (code === 0x5c) {
        if (cursor + 1 >= limit) {
          return undefined;
        }
        const nextChar: string = text.charAt(cursor + 1);
        if (nextChar !== '\\' && nextChar !== ']') {
          return undefined;
        }
        labelParts.push(nextChar);
        labelLength++;
        cursor += 2;
      } else if (code === 0x5d) {
        closed = true;
        break;
      } else {
        if (isControlCode(code)) {
          return undefined;
        }
        labelParts.push(text.charAt(cursor));
        labelLength++;
        cursor++;
      }
      if (labelLength > MAX_LABEL_LENGTH) {
        return undefined;
      }
    }
    if (!closed || labelLength === 0) {
      return undefined;
    }
    const labelWireEnd: number = cursor;
    if (!text.startsWith(SESSION_MARKER, cursor)) {
      return undefined;
    }
    cursor += SESSION_MARKER.length;
    const payloadStart: number = cursor;
    while (cursor < limit) {
      this.budget--;
      if (this.budget < 0) {
        return undefined;
      }
      const code: number = text.charCodeAt(cursor);
      if (code === 0x29) {
        break;
      }
      if (!isBase64UrlCode(code)) {
        return undefined;
      }
      cursor++;
    }
    if (cursor >= limit || text.charAt(cursor) !== ')') {
      return undefined;
    }
    if (cursor === payloadStart) {
      return undefined;
    }
    const wireEnd: number = cursor + 1;
    if (wireEnd > start + MAX_MENTION_LENGTH) {
      return undefined;
    }
    const label: string = labelParts.join('');
    const dispEnd: number = dispStart + 1 + label.length;
    const raw: string = text.substring(start, wireEnd);
    return new ReferenceToken(start, wireEnd, dispStart, dispEnd, raw, label, start + 2, labelWireEnd);
  }

  private rawOffsetForLabelChars(token: ReferenceToken, count: number): number {
    let cursor: number = token.labelWireStart;
    let done: number = 0;
    while (cursor < token.labelWireEnd && done < count) {
      const ch: string = this.wireText.charAt(cursor);
      cursor += ch === '\\' ? 2 : 1;
      done++;
    }
    return cursor;
  }

  // Keep the wire text unchanged. Only complete quote blocks ending in a blank
  // line (including those inserted by the quote menu) leave the editable view.
  private quoteStarts: number[] = [];
  private quoteEnds: number[] = [];
  private quotedWire: string = '';
  readonly excerpts: string[] = [];

  compactQuotes(): MobileReferenceEditor {
    const text = this.wireText;
    if (!text.includes('>') || !text.includes('\n\n') && !text.includes('\r\n\r\n')) { return this; }
    const spans = /^(?:\[文档引用\] \/[^\r\n]{1,4096}\.(?:docx?|xlsx|pptx?)#[^\r\n]{1,300}\r?\n)? {0,3}>[^\r\n]*(?:\r?\n {0,3}>[^\r\n]*)*/gim;
    const starts: number[] = [];
    const ends: number[] = [];
    const labels: string[] = [];
    const plain: string[] = [];
    let last = 0;
    let match = spans.exec(text);
    while (match && labels.length < 32) {
      const end = spans.lastIndex;
      const gap = text.startsWith('\n\n', end) ? 2 : text.startsWith('\r\n\r\n', end) ? 4 : 0;
      if (gap > 0) {
        const body = match[0].replace(/\r\n?/g, '\n').replace(/^ {0,3}>[ \t]?/gm, '');
        if (body.trim().length > 0) {
          // Preserve a paragraph break between surrounding text. Never join
          // independent fragments into a command or a session mention.
          plain.push(text.slice(last, match.index));
          starts.push(match.index);
          last = end + gap;
          ends.push(last);
          labels.push(body);
        }
      }
      match = spans.exec(text);
    }
    if (!labels.length) { return this; }
    const result = new MobileReferenceEditor(plain.join('') + text.slice(last));
    result.quotedWire = text;
    result.quoteStarts = starts;
    result.quoteEnds = ends;
    for (const label of labels) { result.excerpts.push(label); }
    return result;
  }

  withoutQuote(index: number): string {
    if (!Number.isInteger(index) || index < 0 || index >= this.excerpts.length) { return this.quotedWire || this.wireText; }
    const before = this.quotedWire.slice(0, this.quoteStarts[index]);
    const after = this.quotedWire.slice(this.quoteEnds[index]);
    // Remove the adjoining separator only when deleting the final block.
    // Consecutive quotes own their own line endings, including identical quotes.
    if (!after && (index === 0 || this.quoteEnds[index - 1] !== this.quoteStarts[index])) {
      return before.replace(/(?:\r?\n){2}$/, '');
    }
    return before + after;
  }

  toWire(offset: number): number {
    let raw = this.plainOffset(offset);
    for (let i = 0; i < this.quoteStarts.length; i++) {
      if (raw < this.quoteStarts[i]) { break; }
      raw += this.quoteEnds[i] - this.quoteStarts[i];
    }
    return raw;
  }

  toDisplay(offset: number): number {
    let raw = offset;
    for (let i = 0; i < this.quoteStarts.length; i++) {
      if (offset <= this.quoteStarts[i]) { break; }
      raw -= Math.min(this.quoteEnds[i], offset) - this.quoteStarts[i];
    }
    return this.displayOffset(raw);
  }

  edit(next: string, start: number, end: number): string {
    const edited = this.editPlain(next, start, end);
    if (!this.quoteStarts.length) { return edited; }
    if (edited === this.wireText) { return this.quotedWire; }
    const old = this.wireText;
    const limit = Math.min(edited.length, old.length);
    let prefix = 0;
    const anchor = isWholeNumber(start) && start <= this.display.length ? this.plainOffset(start) : limit;
    while (prefix < limit && prefix < anchor && edited[prefix] === old[prefix]) { prefix++; }
    let suffix = 0;
    while (suffix < limit - prefix && edited[edited.length - suffix - 1] === old[old.length - suffix - 1]) { suffix++; }
    const parts: string[] = [];
    let removed = 0;
    let cursor = 0;
    for (let i = 0; i < this.quoteStarts.length; i++) {
      const at = this.quoteStarts[i] - removed;
      let pos = at <= prefix ? at : at >= old.length - suffix ? at + edited.length - old.length : prefix;
      // If an edit consumes the boundary, retain the quote before the affected
      // line. The only operation deleting hidden content is the chip's close action.
      if (pos > 0 && edited[pos - 1] !== '\n') { pos = edited.lastIndexOf('\n', pos - 1) + 1; }
      parts.push(edited.slice(cursor, pos));
      parts.push(this.quotedWire.slice(this.quoteStarts[i], this.quoteEnds[i]));
      cursor = pos;
      removed += this.quoteEnds[i] - this.quoteStarts[i];
    }
    return parts.join('') + edited.slice(cursor);
  }

  private plainOffset(offset: number): number {
    if (offset <= 0) {
      return 0;
    }
    if (offset >= this.display.length) {
      return this.wireText.length;
    }
    let prevDisplay: number = 0;
    let prevWire: number = 0;
    for (let i: number = 0; i < this.tokens.length; i++) {
      const token: ReferenceToken = this.tokens[i];
      if (offset <= token.dispStart) {
        return prevWire + (offset - prevDisplay);
      }
      if (offset < token.dispEnd) {
        const rel: number = offset - token.dispStart;
        if (rel <= 1) {
          return token.labelWireStart;
        }
        return this.rawOffsetForLabelChars(token, rel - 1);
      }
      prevDisplay = token.dispEnd;
      prevWire = token.wireEnd;
    }
    return prevWire + (offset - prevDisplay);
  }

  private labelCharsBefore(token: ReferenceToken, wireOffset: number): number {
    let cursor: number = token.labelWireStart;
    let done: number = 0;
    while (cursor < token.labelWireEnd && cursor < wireOffset) {
      const ch: string = this.wireText.charAt(cursor);
      if (ch === '\\') {
        if (cursor + 2 > wireOffset) {
          break;
        }
        cursor += 2;
      } else {
        cursor++;
      }
      done++;
    }
    return done;
  }

  private displayOffset(offset: number): number {
    if (offset <= 0) {
      return 0;
    }
    if (offset >= this.wireText.length) {
      return this.display.length;
    }
    let prevWire: number = 0;
    let prevDisplay: number = 0;
    for (let i: number = 0; i < this.tokens.length; i++) {
      const token: ReferenceToken = this.tokens[i];
      if (offset <= token.wireStart) {
        return prevDisplay + (offset - prevWire);
      }
      if (offset < token.wireEnd) {
        if (offset <= token.labelWireStart) {
          return token.dispStart + 1;
        }
        if (offset >= token.labelWireEnd) {
          return token.dispEnd;
        }
        let count: number = this.labelCharsBefore(token, offset);
        if (count > token.label.length) {
          count = token.label.length;
        }
        return token.dispStart + 1 + count;
      }
      prevWire = token.wireEnd;
      prevDisplay = token.dispEnd;
    }
    return prevDisplay + (offset - prevWire);
  }

  private emitEdited(next: string, aLo: number, aHi: number, removed: number, delta: number): string {
    const parts: string[] = [];
    let cursor: number = 0;
    let floor: number = aHi + removed;
    for (let i: number = 0; i < this.tokens.length; i++) {
      const token: ReferenceToken = this.tokens[i];
      let mappedStart: number = -1;
      let mappedEnd: number = -1;
      if (token.dispEnd <= aLo) {
        mappedStart = token.dispStart;
        mappedEnd = token.dispEnd;
      } else if (token.dispStart >= floor) {
        mappedStart = token.dispStart + delta;
        mappedEnd = token.dispEnd + delta;
      } else {
        continue;
      }
      if (mappedStart < cursor || mappedStart < 0 || mappedEnd > next.length || mappedEnd < mappedStart) {
        continue;
      }
      if (next.substring(mappedStart, mappedEnd) !== token.visible()) {
        continue;
      }
      parts.push(next.substring(cursor, mappedStart));
      parts.push(token.raw);
      cursor = mappedEnd;
    }
    parts.push(next.substring(cursor));
    return parts.join('');
  }

  private inferEdit(next: string): string {
    const oldText: string = this.display;
    const oldLength: number = oldText.length;
    const nextLength: number = next.length;
    const minLength: number = Math.min(oldLength, nextLength);
    let prefix: number = 0;
    while (prefix < minLength && oldText.charCodeAt(prefix) === next.charCodeAt(prefix)) {
      prefix++;
    }
    let suffix: number = 0;
    while (suffix < minLength &&
      oldText.charCodeAt(oldLength - 1 - suffix) === next.charCodeAt(nextLength - 1 - suffix)) {
      suffix++;
    }
    const delta: number = nextLength - oldLength;
    const suffixWireStart: number = oldLength - suffix;
    let removed: number = suffixWireStart - prefix;
    if (removed < 0) {
      removed = 0;
    }
    if (removed < -delta) {
      removed = -delta;
    }
    let aLo: number = suffixWireStart - removed;
    if (aLo < 0) {
      aLo = 0;
    }
    let aHi: number = prefix;
    const aHiLimit: number = oldLength - removed;
    if (aHi > aHiLimit) {
      aHi = aHiLimit;
    }
    if (aLo > aHi) {
      return next;
    }
    return this.emitEdited(next, aLo, aHi, removed, delta);
  }

  private stabilize(next: string, candidate: string): string {
    if (candidate === next) {
      return next;
    }
    const probe: MobileReferenceEditor = new MobileReferenceEditor(candidate);
    if (probe.display === next) {
      return candidate;
    }
    return next;
  }

  private editPlain(next: string, start: number, end: number): string {
    const oldText: string = this.display;
    if (next === oldText) {
      return this.wireText;
    }
    // TextArea edits (including paste) cannot mint an invisible reference.
    // The picker inserts authenticated mentions separately at a known raw range.
    if (next.indexOf(SESSION_MARKER) >= 0 && next.indexOf('@[') >= 0) {
      const literal: MobileReferenceEditor = new MobileReferenceEditor(next);
      if (literal.display !== next) {
        next = literal.display;
      }
    }
    if (this.tokens.length === 0) { return next; }
    if (isWholeNumber(start) && isWholeNumber(end) && start <= end && end <= oldText.length) {
      // A collapsed backspace at the trailing edge removes the complete reference.
      if (start === end && next.length < oldText.length && start > 0) {
        const removed: number = oldText.length - next.length;
        for (const token of this.tokens) {
          if (token.dispEnd !== start || removed > 2 || removed >= start - token.dispStart) { continue; }
          if (removed === 2 && (oldText.charCodeAt(start - 1) < 0xdc00 || oldText.charCodeAt(start - 1) > 0xdfff ||
            oldText.charCodeAt(start - 2) < 0xd800 || oldText.charCodeAt(start - 2) > 0xdbff)) { continue; }
          if (oldText.substring(0, start - removed) + oldText.substring(start) !== next) { continue; }
          const shortened: string = oldText.substring(0, token.dispStart) + oldText.substring(start);
          const wire: string = this.wireText.substring(0, token.wireStart) + this.wireText.substring(token.wireEnd);
          return this.stabilize(shortened, wire);
        }
      }
      const prefix: string = oldText.substring(0, start);
      const suffix: string = oldText.substring(end);
      if (next.length >= start + suffix.length && next.startsWith(prefix) && next.endsWith(suffix)) {
        const delta: number = next.length - oldText.length;
        return this.stabilize(next, this.emitEdited(next, start, start, end - start, delta));
      }
    }
    return this.stabilize(next, this.inferEdit(next));
  }
}