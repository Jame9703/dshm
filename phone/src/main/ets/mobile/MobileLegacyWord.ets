import { taskpool } from '@kit.ArkTS';
import { compoundStream } from './MobileCompound';
import type { OfficeBlock } from './MobileOfficeText';

// MS-DOC binary document (.doc, Word 97-2003). Only read the persisted main
// document text through the FIB piece table in the table stream. Do not
// execute macros, resolve fields, read other stories/streams, or parse
// encrypted documents.

const MAX_CHARS: number = 2097152;
const MAX_BLOCKS: number = 10000;
const MAX_WORK: number = 8000000;
const MAX_PIECES: number = 200000;
const MAX_FIELDS: number = 64;
const MAX_FILE: number = 16 * 1024 * 1024;

interface DocIndex {
  textLength: number;
  clxOffset: number;
  clxLength: number;
  table: string;
}

interface Pieces {
  cpOffset: number;
  pcdOffset: number;
  count: number;
}

function viewOf(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
}

function check(ok: boolean): void {
  if (!ok) { throw new Error('invalid'); }
}

function bounded(ok: boolean): void {
  if (!ok || taskpool.Task.isCanceled()) { throw new Error('limit'); }
}

class Budget {
  rawChars: number = 0;
  outputChars: number = 0;
  work: number = 0;

  step(count: number): void {
    this.work += count;
    bounded(this.work <= MAX_WORK);
  }

  raw(count: number): void {
    this.rawChars += count;
    bounded(this.rawChars <= MAX_CHARS);
  }

  output(count: number): void {
    this.outputChars += count;
    bounded(this.outputChars <= MAX_CHARS);
  }
}

class Blocks {
  values: OfficeBlock[] = [];

  add(text: string, budget: Budget): void {
    bounded(this.values.length < MAX_BLOCKS);
    budget.output(text.length);
    this.values.push({ kind: 'paragraph', title: '', text: text, number: 0 });
  }
}

class Paragraphs {
  private parts: string[] = [];
  private buffer: string = '';
  private blocks: Blocks;
  private budget: Budget;

  constructor(blocks: Blocks, budget: Budget) {
    this.blocks = blocks;
    this.budget = budget;
  }

  append(value: string): void {
    this.buffer += value;
    if (this.buffer.length >= 1024) {
      this.parts.push(this.buffer);
      this.buffer = '';
    }
  }

  flush(): void {
    if (this.buffer.length > 0) {
      this.parts.push(this.buffer);
      this.buffer = '';
    }
    if (!this.parts.length) { return; }
    const text = this.parts.join('').trim();
    this.parts = [];
    if (text) { this.blocks.add(text, this.budget); }
  }
}

function cp1252Code(byte: number): number {
  if (byte < 0x80 || byte >= 0xa0) { return byte; }
  switch (byte) {
    case 0x80: return 0x20ac;
    case 0x82: return 0x201a;
    case 0x83: return 0x0192;
    case 0x84: return 0x201e;
    case 0x85: return 0x2026;
    case 0x86: return 0x2020;
    case 0x87: return 0x2021;
    case 0x88: return 0x02c6;
    case 0x89: return 0x2030;
    case 0x8a: return 0x0160;
    case 0x8b: return 0x2039;
    case 0x8c: return 0x0152;
    case 0x8e: return 0x017d;
    case 0x91: return 0x2018;
    case 0x92: return 0x2019;
    case 0x93: return 0x201c;
    case 0x94: return 0x201d;
    case 0x95: return 0x2022;
    case 0x96: return 0x2013;
    case 0x97: return 0x2014;
    case 0x98: return 0x02dc;
    case 0x99: return 0x2122;
    case 0x9a: return 0x0161;
    case 0x9b: return 0x203a;
    case 0x9c: return 0x0153;
    case 0x9e: return 0x017e;
    case 0x9f: return 0x0178;
    default: return byte;
  }
}

function emitCode(code: number, paragraphs: Paragraphs): void {
  if (code === 0x0d || code === 0x0c || code === 0x07) {
    paragraphs.flush();
  } else if (code === 0x0b || code === 0x0e) {
    paragraphs.append('\n');
  } else if (code === 0x09) {
    paragraphs.append('\t');
  } else if (code === 0x1e) {
    paragraphs.append('-');
  } else if (code === 0x1f || code === 0xad) {
    return;
  } else if (code === 0xa0) {
    paragraphs.append(' ');
  } else if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) {
    return;
  } else {
    paragraphs.append(String.fromCharCode(code));
  }
}

function readIndex(word: DataView): DocIndex {
  check(word.byteLength >= 154);
  check(word.getUint16(0, true) === 0xa5ec);
  const nFib = word.getUint16(2, true);
  check(nFib >= 0x00c1 && nFib <= 0x0112);
  const flags = word.getUint16(10, true);
  if ((flags & 0x0100) !== 0 || (flags & 0x8000) !== 0 || word.getUint32(14, true) !== 0) {
    throw new Error('encrypted');
  }
  let pos = 32;
  const csw = word.getUint16(pos, true);
  check(csw === 14);
  pos += 2 + csw * 2;
  const cslw = word.getUint16(pos, true);
  check(cslw === 22);
  const lw = pos + 2;
  check(lw + cslw * 4 <= word.byteLength);
  pos = lw + cslw * 4;
  const cb = word.getUint16(pos, true);
  check(cb >= 34);
  const blob = pos + 2;
  check(blob + cb * 8 <= word.byteLength);
  const textLength = word.getUint32(lw + 12, true);
  bounded(textLength <= MAX_CHARS);
  const clxOffset = word.getUint32(blob + 33 * 8, true);
  const clxLength = word.getUint32(blob + 33 * 8 + 4, true);
  return {
    textLength: textLength,
    clxOffset: clxOffset,
    clxLength: clxLength,
    table: (flags & 0x0200) !== 0 ? '1Table' : '0Table'
  };
}

function locatePieces(table: DataView, start: number, length: number, budget: Budget): Pieces {
  check(start >= 0 && length >= 5 && start + length <= table.byteLength);
  const end = start + length;
  let pos = start;
  let found = -1;
  let size = 0;
  while (pos < end) {
    budget.step(3);
    const kind = table.getUint8(pos);
    if (kind === 0x01) {
      check(pos + 3 <= end);
      const cb = table.getUint16(pos + 1, true);
      pos += 3 + cb;
      check(pos <= end);
      budget.step(cb);
    } else if (kind === 0x02) {
      check(found < 0 && pos + 5 <= end);
      size = table.getUint32(pos + 1, true);
      check(size >= 4 && pos + 5 + size === end);
      found = pos + 5;
      pos = end;
    } else {
      throw new Error('invalid');
    }
  }
  check(found >= 0 && (size - 4) % 12 === 0);
  const count = (size - 4) / 12;
  bounded(count <= MAX_PIECES);
  check(found + 4 * (count + 1) + 8 * count === end);
  return { cpOffset: found, pcdOffset: found + 4 * (count + 1), count: count };
}

function extractBody(word: DataView, table: DataView, index: DocIndex, budget: Budget): OfficeBlock[] {
  const blocks = new Blocks();
  if (index.textLength === 0) { return blocks.values; }
  const pieces = locatePieces(table, index.clxOffset, index.clxLength, budget);
  check(pieces.count > 0);
  const cpOffset = pieces.cpOffset;
  const pcdOffset = pieces.pcdOffset;
  check(table.getUint32(cpOffset, true) === 0);
  const paragraphs = new Paragraphs(blocks, budget);
  const states: number[] = [];
  let hidden = 0;
  let covered = 0;
  for (let i = 0; i < pieces.count; i++) {
    budget.step(8);
    const cpStart = table.getUint32(cpOffset + i * 4, true);
    const cpNext = table.getUint32(cpOffset + (i + 1) * 4, true);
    check(cpNext >= cpStart);
    if (cpStart >= index.textLength) { break; }
    const cpEnd = Math.min(cpNext, index.textLength);
    if (cpEnd <= cpStart) { continue; }
    covered = cpEnd;
    const pcd = pcdOffset + i * 8;
    check(pcd + 8 <= table.byteLength);
    const fcRaw = table.getUint32(pcd + 2, true);
    check(fcRaw < 0x80000000);
    const compressed = (fcRaw & 0x40000000) !== 0;
    const fcValue = fcRaw & 0x3fffffff;
    const offset = compressed ? fcValue >>> 1 : fcValue;
    const count = cpEnd - cpStart;
    const bytes = compressed ? count : count * 2;
    budget.raw(count);
    budget.step(count);
    check(offset + bytes <= word.byteLength);
    for (let j = 0; j < count; j++) {
      if ((j & 4095) === 0) { bounded(true); }
      const code = compressed ? cp1252Code(word.getUint8(offset + j)) :
        word.getUint16(offset + j * 2, true);
      if (code === 0x13) {
        check(states.length < MAX_FIELDS);
        states.push(0);
        hidden++;
        continue;
      }
      if (code === 0x14) {
        if (states.length > 0 && states[states.length - 1] === 0) {
          states[states.length - 1] = 1;
          hidden--;
        }
        continue;
      }
      if (code === 0x15) {
        if (states.length > 0) {
          const state = states.pop();
          if (state === 0) { hidden--; }
        }
        continue;
      }
      if (hidden > 0) { continue; }
      emitCode(code, paragraphs);
    }
  }
  check(covered >= index.textLength);
  paragraphs.flush();
  return blocks.values;
}

export function legacyWordBlocks(bytes: Uint8Array): OfficeBlock[] {
  const budget = new Budget();
  bounded(bytes.length <= MAX_FILE);
  const word = compoundStream(bytes, 'WordDocument');
  const data = viewOf(word);
  const index = readIndex(data);
  const table = compoundStream(bytes, index.table);
  return extractBody(data, viewOf(table), index, budget);
}
