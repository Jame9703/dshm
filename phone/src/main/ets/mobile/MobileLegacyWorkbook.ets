import { taskpool } from '@kit.ArkTS';
import { workbookStream } from './MobileCompound';
import { builtinFormat, workbookDisplay } from './MobileWorkbookFormat';
import type { WorkbookSheet } from './MobileWorkbook';

// MS-XLS BIFF8. Only consume saved worksheet data; no formula evaluation,
// workbook links, embedded objects or VBA. Reject encrypted streams.
interface SheetLocation {
  name: string;
  position: number;
  visible: boolean;
}

interface LegacyBook {
  strings: string[];
  styles: number[];
  formats: Map<number, string>;
  use1904: boolean;
  cells: number;
  chars: number;
}

function check(ok: boolean): void {
  if (!ok) { throw new Error('invalid'); }
}

function bounded(ok: boolean): void {
  if (!ok || taskpool.Task.isCanceled()) { throw new Error('bookLimit'); }
}

class Records {
  data: DataView;
  pos: number;
  end: number;
  limit: number;
  id: number = 0;

  constructor(data: DataView, start: number, limit: number) {
    this.data = data;
    this.pos = start;
    this.end = start;
    this.limit = limit;
  }

  next(): number {
    const start = this.end;
    check(start + 4 <= this.limit);
    this.id = this.data.getUint16(start, true);
    const size = this.data.getUint16(start + 2, true);
    this.pos = start + 4;
    this.end = this.pos + size;
    check(this.end <= this.limit && size <= 8224);
    if (this.id === 0x002f) { throw new Error('bookLocked'); }
    return this.id;
  }

  bof(kind: number): void {
    check(this.next() === 0x0809 && this.u16() === 0x0600 && this.u16() === kind);
  }

  u8(): number {
    check(this.pos < this.end);
    return this.data.getUint8(this.pos++);
  }

  u16(): number {
    check(this.pos + 2 <= this.end);
    this.pos += 2;
    return this.data.getUint16(this.pos - 2, true);
  }

  u32(): number {
    check(this.pos + 4 <= this.end);
    this.pos += 4;
    return this.data.getUint32(this.pos - 4, true);
  }

  floating(): number {
    check(this.pos + 8 <= this.end);
    this.pos += 8;
    return this.data.getFloat64(this.pos - 8, true);
  }

  private more(): void {
    check(this.next() === 0x003c && this.pos < this.end);
  }

  // In a continued string only character data has a new width flag. Formatting
  // runs and phonetic text can cross boundaries without a flag.
  string(short: boolean = false): string {
    if (this.pos === this.end) { this.more(); }
    const length = short ? this.u8() : this.u16();
    const flags = this.u8();
    check((flags & 0xf2) === 0 && (!short || (flags & 0xfe) === 0));
    const runs = flags & 8 ? this.u16() : 0;
    const extension = flags & 4 ? this.u32() : 0;
    let wide = (flags & 1) !== 0;
    let text = '';
    for (let i = 0; i < length; i++) {
      if (this.pos === this.end) {
        this.more();
        const width = this.u8();
        check(width <= 1);
        wide = width === 1;
      }
      text += String.fromCharCode(wide ? this.u16() : this.u8());
    }
    let skip = runs * 4 + extension;
    while (skip > 0) {
      if (this.pos === this.end) { this.more(); }
      const part = Math.min(skip, this.end - this.pos);
      skip -= part;
      this.pos += part;
    }
    return text;
  }
}

function rk(bits: number, scratch: DataView): number {
  let value = bits >> 2;
  if (!(bits & 2)) {
    scratch.setUint32(4, bits & 0xfffffffc, true);
    value = scratch.getFloat64(0, true);
  }
  return bits & 1 ? value / 100 : value;
}

function booleanOrError(code: number, error: boolean): string {
  if (!error) { return code === 0 ? 'FALSE' : 'TRUE'; }
  switch (code) {
    case 0: return '#NULL!';
    case 7: return '#DIV/0!';
    case 15: return '#VALUE!';
    case 23: return '#REF!';
    case 29: return '#NAME?';
    case 36: return '#NUM!';
    case 42: return '#N/A';
    default: return '#ERROR!';
  }
}

class LegacySheet {
  private width: number = 1;
  private sheet: WorkbookSheet;
  private book: LegacyBook;
  private scratch: DataView = new DataView(new ArrayBuffer(8));
  private hiddenRows: Uint8Array = new Uint8Array(8192);
  private hiddenCols: Uint8Array = new Uint8Array(32);

  constructor(name: string, book: LegacyBook) {
    this.sheet = { name: name, rows: [], formulas: {}, displays: {}, formatted: false, missing: 0 };
    this.book = book;
  }

  private place(row: number, column: number): string[] {
    const rows = this.sheet.rows;
    this.width = Math.max(this.width, column + 1);
    bounded(column < 256 && Math.max(rows.length, row + 1) * this.width <= this.book.cells);
    while (rows.length <= row) { rows.push([]); }
    const fields = rows[row];
    check(column >= fields.length);
    while (fields.length < column) { fields.push(''); }
    return fields;
  }

  private put(row: number, column: number, value: string, style: number = -1): void {
    const fields = this.place(row, column);
    fields.push(value);
    this.book.chars -= value.length;
    if (style >= 0 && style < this.book.styles.length) {
      const id = this.book.styles[style];
      const code = this.book.formats.get(id) ?? builtinFormat(id);
      const shown = workbookDisplay(value, code, this.book.use1904);
      if (shown !== value) {
        this.sheet.displays[String(row) + ':' + column] = shown;
        this.book.chars -= shown.length;
        this.sheet.formatted = true;
      }
    }
    bounded(this.book.chars >= 0);
  }

  private hole(row: number, column: number): void {
    const fields = this.place(row, column);
    fields.push('');
  }

  private skip(row: number, column: number): void {
    this.sheet.skippedHidden = true;
    this.hole(row, column);
  }

  private hiddenRow(row: number): boolean {
    return (this.hiddenRows[row >> 3] & (1 << (row & 7))) !== 0;
  }

  private hiddenColumn(column: number): boolean {
    return column < 256 && (this.hiddenCols[column >> 3] & (1 << (column & 7))) !== 0;
  }

  // Collect hidden state before reading cells so a ROW or COLINFO record that
  // follows cell records still hides those cells, and repeated records cannot
  // make a hidden row or column visible again.
  private scanHidden(record: Records): void {
    record.bof(0x0010);
    let depth = 0;
    let columnRecords = 0;
    let scanned = 0;
    while (true) {
      if ((scanned++ & 4095) === 0) { bounded(true); }
      const type = record.next();
      if (type === 0x0809) { depth++; continue; }
      if (type === 0x000a) {
        if (depth === 0) { break; }
        depth--;
        continue;
      }
      if (depth) { continue; }
      if (type === 0x0208) {
        check(record.end - record.pos >= 14);
        if ((record.data.getUint16(record.pos + 12, true) & 0x20) !== 0) {
          const row = record.data.getUint16(record.pos, true);
          const index = row >> 3;
          this.hiddenRows[index] = this.hiddenRows[index] | (1 << (row & 7));
        }
      } else if (type === 0x007d) {
        columnRecords++;
        bounded(columnRecords <= 16384);
        check(record.end - record.pos >= 10);
        const first = record.data.getUint16(record.pos, true);
        const last = record.data.getUint16(record.pos + 2, true);
        check(first <= last && last < 256);
        if ((record.data.getUint16(record.pos + 8, true) & 1) !== 0) {
          for (let column = first; column <= last; column++) {
            const index = column >> 3;
            this.hiddenCols[index] = this.hiddenCols[index] | (1 << (column & 7));
          }
        }
      }
    }
  }

  private number(row: number, column: number, value: number, style: number): void {
    check(Number.isFinite(value));
    this.put(row, column, String(value), style);
  }

  private formula(record: Records, row: number, col: number, style: number): void {
    check(record.pos + 16 <= record.end);
    if (record.data.getUint16(record.pos + 6, true) !== 0xffff) {
      this.number(row, col, record.floating(), style);
      return;
    }
    const type = record.u8();
    record.u8();
    const value = record.u8();
    check(type <= 3);
    if (type === 0) {
      if (record.end + 4 <= record.limit && record.data.getUint16(record.end, true) === 0x0207) {
        record.next();
        this.put(row, col, record.string());
      } else {
        this.sheet.missing++;
        this.put(row, col, '');
      }
    } else {
      this.put(row, col, type === 3 ? '' : booleanOrError(value, type === 2));
    }
  }

  read(data: DataView, start: number, limit: number): WorkbookSheet {
    this.scanHidden(new Records(data, start, limit));
    const record = new Records(data, start, limit);
    record.bof(0x0010);
    let depth = 0;
    while (true) {
      const type = record.next();
      if (type === 0x0809) { depth++; continue; }
      if (type === 0x000a) {
        if (depth === 0) { break; }
        depth--;
        continue;
      }
      if (depth || (type !== 0x00fd && type !== 0x0203 && type !== 0x027e && type !== 0x00bd &&
        type !== 0x0205 && type !== 0x0204 && type !== 0x0006)) { continue; }
      const row = record.u16();
      const col = record.u16();
      const rowHidden = this.hiddenRow(row);
      if (type === 0x00bd) {
        let next = col;
        while (record.pos + 6 <= record.end - 2) {
          const format = record.u16();
          const bits = record.u32();
          if (rowHidden || this.hiddenColumn(next)) {
            this.skip(row, next);
          } else {
            this.number(row, next, rk(bits, this.scratch), format);
          }
          next++;
        }
        check(next > col && record.u16() === next - 1 && record.pos === record.end);
        continue;
      }
      if (rowHidden || this.hiddenColumn(col)) {
        this.skip(row, col);
        continue;
      }
      const style = record.u16();
      if (type === 0x00fd) {
        const index = record.u32();
        check(index < this.book.strings.length);
        this.put(row, col, this.book.strings[index]);
      } else if (type === 0x0204) {
        this.put(row, col, record.string());
      } else if (type === 0x0205) {
        this.put(row, col, booleanOrError(record.u8(), record.u8() !== 0));
      } else if (type === 0x0006) {
        this.formula(record, row, col, style);
      } else {
        this.number(row, col, type === 0x027e ? rk(record.u32(), this.scratch) : record.floating(), style);
      }
    }
    if (!this.sheet.rows.length) { this.sheet.rows.push(['']); }
    this.book.cells -= this.width * this.sheet.rows.length;
    bounded(this.book.cells >= 0);
    for (const fields of this.sheet.rows) { while (fields.length < this.width) { fields.push(''); } }
    return this.sheet;
  }
}

export function readLegacyWorkbook(bytes: Uint8Array): WorkbookSheet[] | string {
  try {
    const stream = workbookStream(bytes);
    const data = new DataView(stream.buffer, stream.byteOffset, stream.byteLength);
    const records = new Records(data, 0, stream.length);
    records.bof(5);
    const book: LegacyBook = {
      strings: [], styles: [], formats: new Map<number, string>(), use1904: false, cells: 250000, chars: 8388608
    };
    const tabs: SheetLocation[] = [];
    const offsets: number[] = [];
    while (records.next() !== 0x000a) {
      if (records.id === 0x0085) {
        const position = records.u32();
        const state = records.u8();
        const kind = records.u8();
        const name = records.string(true);
        bounded(tabs.length < 256);
        check(position < data.byteLength && !!name && !offsets.includes(position));
        offsets.push(position);
        tabs.push({ name: name, position: position, visible: state === 0 && kind === 0 });
      } else if (records.id === 0x00fc) {
        const total = records.u32();
        const count = records.u32();
        bounded(count <= 250000 && count <= total && !book.strings.length);
        for (let i = 0; i < count; i++) { book.strings.push(records.string()); }
      } else if (records.id === 0x00e0) {
        records.u16();
        book.styles.push(records.u16());
      } else if (records.id === 0x041e) {
        const id = records.u16();
        book.formats.set(id, records.string());
      } else if (records.id === 0x0022) {
        book.use1904 = records.u16() === 1;
      }
    }
    offsets.sort((a: number, b: number): number => a - b);
    const output: WorkbookSheet[] = [];
    for (const tab of tabs) {
      check(tab.position >= records.end);
      if (!tab.visible) { continue; }
      const stop = offsets[offsets.indexOf(tab.position) + 1] ?? data.byteLength;
      const sheet = new LegacySheet(tab.name, book);
      output.push(sheet.read(data, tab.position, stop));
    }
    return output.length ? output : 'invalid';
  } catch (err) {
    if (err instanceof Error && (err.message === 'bookLimit' || err.message === 'bookLocked')) { return err.message; }
    return 'invalid';
  }
}
