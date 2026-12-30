import { taskpool } from '@kit.ArkTS';
import { compoundStream } from './MobileCompound';
import type { OfficeBlock } from './MobileOfficeText';

// MS-PPT binary presentation (.ppt). Only read the current edit's persisted
// slide containers. Do not evaluate macros, follow embedded objects, read
// masters/notes/history, or parse encrypted streams.

const RT_DOCUMENT: number = 0x03e8;
const RT_SLIDE: number = 0x03ee;
const RT_SLIDE_PERSIST: number = 0x03f3;
const RT_SLIDE_SHOW_INFO: number = 0x03f9;
const RT_DRAWING: number = 0x040c;
const RT_TEXT_HEADER: number = 0x0f9f;
const RT_TEXT_CHARS: number = 0x0fa0;
const RT_TEXT_BYTES: number = 0x0fa8;
const RT_OUTLINE_TEXT_REF: number = 0x0f9e;
const RT_SLIDE_LIST: number = 0x0ff0;
const RT_USER_EDIT: number = 0x0ff5;
const RT_CURRENT_USER: number = 0x0ff6;
const RT_PERSIST_DIR: number = 0x1772;
const RT_DG_CONTAINER: number = 0xf002;
const RT_SPGR_CONTAINER: number = 0xf003;
const RT_SP_CONTAINER: number = 0xf004;
const RT_FOPT: number = 0xf00b;
const RT_CLIENT_TEXTBOX: number = 0xf00d;
const RT_SECONDARY_FOPT: number = 0xf121;
const RT_TERTIARY_FOPT: number = 0xf122;

const MAX_SLIDES: number = 512;
const MAX_CHARS: number = 2097152;
const MAX_BLOCKS: number = 10000;
const MAX_EDITS: number = 4096;
const MAX_PERSIST: number = 65536;
const MAX_RECORDS: number = 200000;
const MAX_SHAPES: number = 50000;
const MAX_DEPTH: number = 48;
const MAX_WORK: number = 4000000;

const TOKEN_PLAIN: number = 0xe391c05f;
const TOKEN_ENCRYPTED: number = 0xf3d1c4df;

class OutlineEntry {
  textType: number = 4;
  segments: number[] = [];
}

class SlideOutline {
  entries: OutlineEntry[] = [];
  used: Set<number> = new Set<number>();
}

interface SlideRef {
  persistId: number;
  outline: SlideOutline;
}

class RecordInfo {
  ver: number = 0;
  instance: number = 0;
  type: number = 0;
  length: number = 0;
  body: number = 0;
  end: number = 0;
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
  records: number = 0;
  work: number = 0;
  shapes: number = 0;
  rawChars: number = 0;
  outputChars: number = 0;

  record(): void {
    this.records++;
    bounded(this.records <= MAX_RECORDS);
  }

  step(count: number): void {
    this.work += count;
    bounded(this.work <= MAX_WORK);
  }

  shape(): void {
    this.shapes++;
    bounded(this.shapes <= MAX_SHAPES);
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

function headerAt(data: DataView, offset: number, limit: number, out: RecordInfo): void {
  check(offset >= 0 && offset + 8 <= limit);
  const flags = data.getUint16(offset, true);
  out.ver = flags & 0x000f;
  out.instance = flags >> 4;
  out.type = data.getUint16(offset + 2, true);
  out.length = data.getUint32(offset + 4, true);
  out.body = offset + 8;
  const end = out.body + out.length;
  check(end >= out.body && end <= limit);
  out.end = end;
}

function currentEditOffset(current: Uint8Array, budget: Budget): number {
  const data = viewOf(current);
  const info = new RecordInfo();
  headerAt(data, 0, data.byteLength, info);
  budget.record();
  check(info.ver === 0 && info.instance === 0 && info.type === RT_CURRENT_USER);
  check(info.length >= 20);
  check(data.getUint32(info.body, true) === 0x14);
  const token = data.getUint32(info.body + 4, true);
  if (token === TOKEN_ENCRYPTED) { throw new Error('encrypted'); }
  check(token === TOKEN_PLAIN);
  const offset = data.getUint32(info.body + 8, true);
  check(offset > 0);
  return offset;
}

function readPersistDirectory(data: DataView, start: number, directory: Map<number, number>,
  budget: Budget): void {
  const info = new RecordInfo();
  let pos = start;
  let found = false;
  while (pos + 8 <= data.byteLength) {
    headerAt(data, pos, data.byteLength, info);
    if (info.type !== RT_PERSIST_DIR || info.ver !== 0) { break; }
    found = true;
    budget.record();
    let cursor = info.body;
    while (cursor < info.end) {
      check(cursor + 4 <= info.end);
      const packed = data.getUint32(cursor, true);
      cursor += 4;
      const firstId = packed & 0x000fffff;
      const count = packed >>> 20;
      check(count > 0 && cursor + count * 4 <= info.end && firstId + count - 1 <= 0x000fffff);
      bounded(directory.size + count <= MAX_PERSIST);
      budget.step(count);
      for (let i = 0; i < count; i++) {
        const offset = data.getUint32(cursor, true);
        cursor += 4;
        check(offset + 8 <= data.byteLength);
        const id = firstId + i;
        if (!directory.has(id)) { directory.set(id, offset); }
      }
    }
    check(cursor === info.end);
    pos = info.end;
    if (pos + 8 <= data.byteLength) {
      const nextFlags = data.getUint16(pos, true);
      const nextType = data.getUint16(pos + 2, true);
      if (nextType !== RT_PERSIST_DIR || (nextFlags & 0x000f) !== 0) { break; }
    }
  }
  check(found);
}

function documentDirectory(data: DataView, startEdit: number,
  directory: Map<number, number>, budget: Budget): number {
  const info = new RecordInfo();
  const seen = new Set<number>();
  let current = startEdit;
  let documentRef = -1;
  let edits = 0;
  while (current !== 0) {
    bounded(edits < MAX_EDITS && !seen.has(current));
    check(current >= 0 && current + 8 <= data.byteLength);
    headerAt(data, current, data.byteLength, info);
    budget.record();
    check(info.ver === 0 && info.instance === 0 && info.type === RT_USER_EDIT && info.length === 28);
    check(data.getUint8(info.body + 7) >= 3);
    const lastEdit = data.getUint32(info.body + 8, true);
    const persistOffset = data.getUint32(info.body + 12, true);
    const docRef = data.getUint32(info.body + 16, true);
    if (edits === 0) { documentRef = docRef; }
    check(persistOffset >= 0 && persistOffset + 8 <= data.byteLength);
    readPersistDirectory(data, persistOffset, directory, budget);
    seen.add(current);
    edits++;
    current = lastEdit;
  }
  check(edits > 0 && documentRef >= 0);
  return documentRef;
}

function collectSlideRefs(data: DataView, start: number, end: number, refs: SlideRef[],
  budget: Budget): void {
  const info = new RecordInfo();
  let pos = start;
  let currentSlide = -1;
  let currentEntry = -1;
  while (pos < end) {
    headerAt(data, pos, end, info);
    budget.record();
    if (info.type === RT_SLIDE_PERSIST) {
      check(info.ver === 0 && info.instance === 0 && info.length === 20);
      check(info.body + 20 <= end);
      const persistId = data.getUint32(info.body, true);
      check(persistId > 0);
      const textCount = data.getInt32(info.body + 8, true);
      check(textCount >= 0 && textCount <= 8);
      refs.push({ persistId: persistId, outline: new SlideOutline() });
      bounded(refs.length <= MAX_SLIDES);
      currentSlide = refs.length - 1;
      currentEntry = -1;
    } else if (info.type === RT_TEXT_HEADER) {
      check(currentSlide >= 0);
      if (currentSlide < 0) { throw new Error('invalid'); }
      check(info.ver === 0 && info.instance <= 5 && info.length >= 4);
      const entry = new OutlineEntry();
      entry.textType = data.getUint32(info.body, true);
      refs[currentSlide].outline.entries.push(entry);
      currentEntry = refs[currentSlide].outline.entries.length - 1;
    } else if (info.type === RT_TEXT_CHARS || info.type === RT_TEXT_BYTES) {
      check(currentSlide >= 0 && currentEntry >= 0);
      if (currentSlide < 0 || currentEntry < 0) { throw new Error('invalid'); }
      if (info.type === RT_TEXT_CHARS) {
        check((info.end - info.body) % 2 === 0);
      }
      const segments = refs[currentSlide].outline.entries[currentEntry].segments;
      segments.push(info.type === RT_TEXT_CHARS ? 0 : 1);
      segments.push(info.body);
      segments.push(info.end);
    }
    pos = info.end;
  }
  check(pos === end);
}

function readDocumentSlides(data: DataView, directory: Map<number, number>, docRef: number,
  budget: Budget): SlideRef[] {
  const offset = directory.get(docRef);
  check(offset !== undefined);
  if (offset === undefined) { throw new Error('invalid'); }
  const info = new RecordInfo();
  headerAt(data, offset, data.byteLength, info);
  budget.record();
  check(info.ver === 15 && info.type === RT_DOCUMENT);
  const refs: SlideRef[] = [];
  const documentEnd = info.end;
  let pos = info.body;
  while (pos < documentEnd) {
    headerAt(data, pos, documentEnd, info);
    budget.record();
    if (info.type === RT_SLIDE_LIST && info.instance === 0) {
      check(info.ver === 15);
      collectSlideRefs(data, info.body, info.end, refs, budget);
    }
    pos = info.end;
  }
  check(pos === documentEnd);
  return refs;
}

function foptHidden(data: DataView, info: RecordInfo, budget: Budget): boolean {
  const count = info.instance;
  check(count >= 0 && count * 6 <= info.length);
  budget.step(count);
  const base = info.body;
  for (let i = 0; i < count; i++) {
    const pos = base + i * 6;
    const opid = data.getUint16(pos, true);
    if (opid === 0x03bf) {
      const value = data.getUint32(pos + 2, true);
      if ((value & 0x00020002) === 0x00020002) { return true; }
    }
  }
  return false;
}

function shapeHidden(data: DataView, start: number, end: number, budget: Budget): boolean {
  const info = new RecordInfo();
  let pos = start;
  let hidden = false;
  while (pos < end) {
    headerAt(data, pos, end, info);
    budget.record();
    if (info.type === RT_FOPT || info.type === RT_SECONDARY_FOPT || info.type === RT_TERTIARY_FOPT) {
      if (foptHidden(data, info, budget)) { hidden = true; }
    }
    pos = info.end;
  }
  check(pos === end);
  return hidden;
}

function cp1252(byte: number): string {
  if (byte < 0x80 || byte >= 0xa0) { return String.fromCharCode(byte); }
  switch (byte) {
    case 0x80: return '\u20ac';
    case 0x82: return '\u201a';
    case 0x83: return '\u0192';
    case 0x84: return '\u201e';
    case 0x85: return '\u2026';
    case 0x86: return '\u2020';
    case 0x87: return '\u2021';
    case 0x88: return '\u02c6';
    case 0x89: return '\u2030';
    case 0x8a: return '\u0160';
    case 0x8b: return '\u2039';
    case 0x8c: return '\u0152';
    case 0x8e: return '\u017d';
    case 0x91: return '\u2018';
    case 0x92: return '\u2019';
    case 0x93: return '\u201c';
    case 0x94: return '\u201d';
    case 0x95: return '\u2022';
    case 0x96: return '\u2013';
    case 0x97: return '\u2014';
    case 0x98: return '\u02dc';
    case 0x99: return '\u2122';
    case 0x9a: return '\u0161';
    case 0x9b: return '\u203a';
    case 0x9c: return '\u0153';
    case 0x9e: return '\u017e';
    case 0x9f: return '\u0178';
    default: return String.fromCharCode(byte);
  }
}

function decodeChars(data: DataView, start: number, end: number, budget: Budget): string {
  const size = end - start;
  check(size >= 0 && size % 2 === 0);
  const count = size / 2;
  budget.raw(count);
  let output = '';
  let chunk = '';
  for (let i = 0; i < count; i++) {
    if ((i & 4095) === 0) { bounded(true); }
    chunk += String.fromCharCode(data.getUint16(start + i * 2, true));
    if (chunk.length >= 4096) {
      output += chunk;
      chunk = '';
    }
  }
  return output + chunk;
}

function decodeBytes(data: DataView, start: number, end: number, budget: Budget): string {
  const count = end - start;
  check(count >= 0);
  budget.raw(count);
  let output = '';
  let chunk = '';
  for (let i = 0; i < count; i++) {
    if ((i & 4095) === 0) { bounded(true); }
    chunk += cp1252(data.getUint8(start + i));
    if (chunk.length >= 4096) {
      output += chunk;
      chunk = '';
    }
  }
  return output + chunk;
}

class SlideText {
  title: string = '';
  lines: string[] = [];
  outline: SlideOutline = new SlideOutline();

  addLine(textType: number, line: string): void {
    if (!line) { return; }
    if ((textType === 0 || textType === 6) && !this.title) {
      this.title = line;
    } else {
      this.lines.push(line);
    }
  }

  addText(textType: number, raw: string): void {
    let start = 0;
    for (let i = 0; i <= raw.length; i++) {
      const code = i < raw.length ? raw.charCodeAt(i) : 13;
      if (code === 13 || code === 10 || code === 11) {
        const line = raw.slice(start, i).trim();
        if (line) { this.addLine(textType, line); }
        start = i + 1;
      }
    }
  }
}

class TextReader {
  private data: DataView;
  private slide: SlideText;
  private budget: Budget;
  private textType: number = 4;
  private pending: string = '';
  private hasPending: boolean = false;
  private inlineSeen: boolean = false;
  private outlines: number[] = [];

  constructor(data: DataView, slide: SlideText, budget: Budget) {
    this.data = data;
    this.slide = slide;
    this.budget = budget;
  }

  private flush(): void {
    if (this.hasPending) {
      if (this.pending.length > 0) { this.inlineSeen = true; }
      this.slide.addText(this.textType, this.pending);
      this.pending = '';
      this.hasPending = false;
    }
  }

  private addOutlines(): void {
    const outline = this.slide.outline;
    for (let i = 0; i < this.outlines.length; i++) {
      const index = this.outlines[i];
      if (outline.used.has(index)) { continue; }
      outline.used.add(index);
      const entry = outline.entries[index];
      const segments = entry.segments;
      let raw = '';
      for (let j = 0; j + 2 < segments.length; j += 3) {
        const kind = segments[j];
        const start = segments[j + 1];
        const end = segments[j + 2];
        if (kind === 0) {
          raw += decodeChars(this.data, start, end, this.budget);
        } else {
          raw += decodeBytes(this.data, start, end, this.budget);
        }
      }
      this.slide.addText(entry.textType, raw);
    }
  }

  read(start: number, end: number): void {
    const info = new RecordInfo();
    let pos = start;
    while (pos < end) {
      headerAt(this.data, pos, end, info);
      this.budget.record();
      if (info.type === RT_TEXT_HEADER) {
        this.flush();
        check(info.length >= 4);
        this.textType = this.data.getUint32(info.body, true);
      } else if (info.type === RT_TEXT_CHARS) {
        this.pending += decodeChars(this.data, info.body, info.end, this.budget);
        this.hasPending = true;
      } else if (info.type === RT_TEXT_BYTES) {
        this.pending += decodeBytes(this.data, info.body, info.end, this.budget);
        this.hasPending = true;
      } else if (info.type === RT_OUTLINE_TEXT_REF) {
        check(info.ver === 0 && info.instance === 0 && info.length === 4);
        const index = this.data.getInt32(info.body, true);
        check(index >= 0 && index < this.slide.outline.entries.length);
        if (index < 0 || index >= this.slide.outline.entries.length) {
          throw new Error('invalid');
        }
        this.outlines.push(index);
      }
      pos = info.end;
    }
    check(pos === end);
    this.flush();
    if (!this.inlineSeen) { this.addOutlines(); }
  }
}

function extractShapeText(data: DataView, start: number, end: number, slide: SlideText,
  budget: Budget): void {
  const info = new RecordInfo();
  let pos = start;
  while (pos < end) {
    headerAt(data, pos, end, info);
    budget.record();
    if (info.type === RT_CLIENT_TEXTBOX && info.ver === 15) {
      const reader = new TextReader(data, slide, budget);
      reader.read(info.body, info.end);
    }
    pos = info.end;
  }
  check(pos === end);
}

function readGroup(data: DataView, start: number, end: number, slide: SlideText,
  budget: Budget, depth: number): void {
  bounded(depth <= MAX_DEPTH);
  const info = new RecordInfo();
  let pos = start;
  let firstShape = true;
  let groupHidden = false;
  while (pos < end) {
    headerAt(data, pos, end, info);
    budget.record();
    if (info.type === RT_SP_CONTAINER && info.ver === 15) {
      budget.shape();
      if (firstShape) {
        firstShape = false;
        groupHidden = shapeHidden(data, info.body, info.end, budget);
        if (!groupHidden) {
          extractShapeText(data, info.body, info.end, slide, budget);
        }
      } else if (!groupHidden) {
        if (!shapeHidden(data, info.body, info.end, budget)) {
          extractShapeText(data, info.body, info.end, slide, budget);
        }
      }
    } else if (info.type === RT_SPGR_CONTAINER && info.ver === 15) {
      if (!groupHidden) {
        readGroup(data, info.body, info.end, slide, budget, depth + 1);
      }
    }
    pos = info.end;
  }
  check(pos === end);
}

function scanDrawing(data: DataView, start: number, end: number, slide: SlideText,
  budget: Budget, depth: number): void {
  bounded(depth <= MAX_DEPTH);
  const info = new RecordInfo();
  let pos = start;
  while (pos < end) {
    headerAt(data, pos, end, info);
    budget.record();
    if ((info.type === RT_DRAWING || info.type === RT_DG_CONTAINER) && info.ver === 15) {
      scanDrawing(data, info.body, info.end, slide, budget, depth + 1);
    } else if (info.type === RT_SPGR_CONTAINER && info.ver === 15) {
      readGroup(data, info.body, info.end, slide, budget, depth + 1);
    } else if (info.type === RT_SP_CONTAINER && info.ver === 15) {
      budget.shape();
      if (!shapeHidden(data, info.body, info.end, budget)) {
        extractShapeText(data, info.body, info.end, slide, budget);
      }
    }
    pos = info.end;
  }
  check(pos === end);
}

function slideIsHidden(data: DataView, start: number, end: number, budget: Budget): boolean {
  const info = new RecordInfo();
  let pos = start;
  let hidden = false;
  while (pos < end) {
    headerAt(data, pos, end, info);
    budget.record();
    if (info.type === RT_SLIDE_SHOW_INFO) {
      check(info.length >= 16);
      const flags = data.getUint16(info.body + 10, true);
      if ((flags & 0x0004) !== 0) { hidden = true; }
    }
    pos = info.end;
  }
  check(pos === end);
  return hidden;
}

function readSlide(data: DataView, start: number, end: number, slide: SlideText,
  budget: Budget): void {
  const info = new RecordInfo();
  let pos = start;
  while (pos < end) {
    headerAt(data, pos, end, info);
    budget.record();
    if ((info.type === RT_DRAWING || info.type === RT_DG_CONTAINER) && info.ver === 15) {
      scanDrawing(data, info.body, info.end, slide, budget, 0);
    }
    pos = info.end;
  }
  check(pos === end);
}

class Blocks {
  values: OfficeBlock[] = [];

  add(kind: string, title: string, text: string, number: number, budget: Budget): void {
    bounded(this.values.length < MAX_BLOCKS);
    budget.output(title.length + text.length);
    this.values.push({ kind: kind, title: title, text: text, number: number });
  }
}

export function legacySlideBlocks(bytes: Uint8Array): OfficeBlock[] {
  const budget = new Budget();
  const current = compoundStream(bytes, 'Current User');
  const document = compoundStream(bytes, 'PowerPoint Document');
  const editOffset = currentEditOffset(current, budget);
  const data = viewOf(document);
  const directory = new Map<number, number>();
  const docRef = documentDirectory(data, editOffset, directory, budget);
  const refs = readDocumentSlides(data, directory, docRef, budget);
  const blocks = new Blocks();
  const slideInfo = new RecordInfo();
  for (let i = 0; i < refs.length; i++) {
    const offset = directory.get(refs[i].persistId);
    check(offset !== undefined);
    if (offset === undefined) { throw new Error('invalid'); }
    headerAt(data, offset, data.byteLength, slideInfo);
    budget.record();
    check(slideInfo.ver === 15 && slideInfo.type === RT_SLIDE);
    if (slideIsHidden(data, slideInfo.body, slideInfo.end, budget)) { continue; }
    const slide = new SlideText();
    slide.outline = refs[i].outline;
    readSlide(data, slideInfo.body, slideInfo.end, slide, budget);
    blocks.add('slide', slide.title, slide.lines.join('\n'), i + 1, budget);
  }
  return blocks.values;
}
