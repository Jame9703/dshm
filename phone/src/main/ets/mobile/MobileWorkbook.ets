import { builtinFormat, workbookDisplay } from './MobileWorkbookFormat';
import { zlib } from '@kit.BasicServicesKit';
import { util, taskpool } from '@kit.ArkTS';
import xml from '@ohos.convertxml';
import { getString, getArray, getRecord } from 'connection';

interface Part {
  start: number;
  compressed: number;
  size: number;
  method: number;
  crc: number;
}

export interface WorkbookSheet {
  name: string;
  rows: string[][];
  missing: number;
  formulas: Record<string, string>;
  displays: Record<string, string>;
  formatted: boolean;
}

// Read only the XML parts referenced by the workbook. Never extract archive paths
// to the filesystem or follow external relationships.
class WorkbookArchive {
  private parts: Map<string, Part> = new Map<string, Part>();
  private data: Uint8Array;
  private expanded: number = 0;

  constructor(data: Uint8Array) {
    this.data = data;
    if (data.length > 16777216) { throw new Error('limit'); }
    const view = new DataView(data.buffer, data.byteOffset, data.length);
    let end = data.length - 22;
    const min = Math.max(0, end - 65535);
    for (; end >= min; end--) {
      if (view.getUint32(end, true) === 0x06054b50 && end + 22 + view.getUint16(end + 20, true) === data.length) {
        break;
      }
    }
    if (end < min || view.getUint32(end + 4, true) !== 0) { throw new Error('archive'); }
    const count = view.getUint16(end + 10, true);
    let pos = view.getUint32(end + 16, true);
    const directory = pos;
    if (count > 4096 || count !== view.getUint16(end + 8, true) ||
      pos + view.getUint32(end + 12, true) !== end) { throw new Error('archive'); }
    for (let i = 0; i < count; i++) {
      if (pos + 46 > end || view.getUint32(pos, true) !== 0x02014b50) { throw new Error('archive'); }
      const length = view.getUint16(pos + 28, true);
      const next = pos + 46 + length + view.getUint16(pos + 30, true) + view.getUint16(pos + 32, true);
      if (!length || length > 2048 || next > end || view.getUint16(pos + 34, true) ||
        (view.getUint16(pos + 8, true) & 1)) { throw new Error('archive'); }
      const path = util.TextDecoder.create('utf-8', { fatal: true }).decodeToString(data.subarray(pos + 46, pos + 46 + length));
      if (path.startsWith('/') || /[\\:\x00-\x1f]/.test(path) || path.split('/').includes('..') ||
        this.parts.has(path.toLowerCase())) { throw new Error('archive'); }
      const local = view.getUint32(pos + 42, true);
      const method = view.getUint16(pos + 10, true);
      const compressed = view.getUint32(pos + 20, true);
      if (local + 30 + length > directory || view.getUint32(local, true) !== 0x04034b50 ||
        view.getUint16(local + 26, true) !== length || view.getUint16(local + 8, true) !== method ||
        (view.getUint16(local + 6, true) & 1)) { throw new Error('archive'); }
      for (let j = 0; j < length; j++) {
        if (data[local + 30 + j] !== data[pos + 46 + j]) { throw new Error('archive'); }
      }
      const start = local + 30 + length + view.getUint16(local + 28, true);
      if (start + compressed > directory) { throw new Error('archive'); }
      this.parts.set(path.toLowerCase(), { start: start, compressed: compressed, method: method,
        size: view.getUint32(pos + 24, true), crc: view.getUint32(pos + 16, true) });
      pos = next;
    }
    if (pos !== end) { throw new Error('archive'); }
  }

  private async inflate(input: ArrayBuffer, size: number): Promise<ArrayBuffer> {
    const zip = zlib.createZipSync();
    const out = new ArrayBuffer(size + 1);
    const stream: zlib.ZStream = { nextIn: input, availableIn: input.byteLength, totalIn: 0,
      nextOut: out, availableOut: out.byteLength, totalOut: 0 };
    if (await zip.inflateInit2(stream, -15) !== zlib.ReturnStatus.OK) { throw new Error('archive'); }
    try {
      stream.nextIn = input;
      stream.availableIn = input.byteLength;
      stream.nextOut = out;
      stream.availableOut = out.byteLength;
      const status = await zip.inflate(stream, zlib.CompressFlushMode.FINISH);
      // The system fills the output buffer but updates byte counts on Zip's stream,
      // not on the caller's input object.
      const totals = await zip.getZStream();
      if (status !== zlib.ReturnStatus.STREAM_END || totals.totalOut !== size || totals.totalIn !== input.byteLength) {
        throw new Error('archive');
      }
      return out.slice(0, size);
    } finally { await zip.inflateEnd(stream); }
  }

  async part(path: string, tag: string): Promise<Object> {
    const part = this.parts.get(path.toLowerCase());
    if (!part || !part.size || (part.method !== 0 && part.method !== 8)) { throw new Error('archive'); }
    this.expanded += part.size;
    if (part.size > 12 * 1024 * 1024 || this.expanded > 32 * 1024 * 1024 || taskpool.Task.isCanceled()) {
      throw new Error('limit');
    }
    const packed = new ArrayBuffer(part.compressed);
    new Uint8Array(packed).set(this.data.subarray(part.start, part.start + part.compressed));
    const raw = part.method === 0 ? packed : await this.inflate(packed, part.size);
    if (raw.byteLength !== part.size || (await zlib.createChecksumSync().crc32(0, raw) >>> 0) !== part.crc) {
      throw new Error('archive');
    }
    const content = util.TextDecoder.create('utf-8', { fatal: true }).decodeToString(new Uint8Array(raw));
    if (/<!\s*(DOCTYPE|ENTITY)|\x00/i.test(content)) { throw new Error('xml'); }
    let nodes = 0;
    for (let i = 0; i < content.length; i++) {
      if (content.charAt(i) === '<' && ++nodes > 1100000) { throw new Error('limit'); }
    }
    const tree = new xml.ConvertXML().fastConvertToJSObject(content);
    const root = children(tree, tag)[0];
    if (!root) { throw new Error('xml'); }
    return root;
  }
}

function localName(node: Object): string {
  const tag = getString(node, '_name') ?? '';
  return tag.slice(tag.indexOf(':') + 1);
}

function children(node: Object | undefined, name: string): Object[] {
  const items = getArray(node, '_elements') ?? [];
  return items.filter((item: Object): boolean => localName(item) === name);
}

function attribute(node: Object, name: string): string {
  return getString(getRecord(node, '_attributes'), name) ?? '';
}

function valueOfNode(node?: Object): string {
  let value = '';
  for (const child of getArray(node, '_elements') ?? []) {
    value += getString(child, '_text') ?? getString(child, '_cdata') ?? '';
  }
  return value;
}

function richText(node?: Object): string {
  let result = '';
  for (const child of getArray(node, '_elements') ?? []) {
    const tag = localName(child);
    if (tag === 't') { result += valueOfNode(child); }
    if (tag === 'r') { result += valueOfNode(children(child, 't')[0]); }
  }
  return result;
}

function savedValue(cell: Object, strings: string[]): string {
  const type = attribute(cell, 't');
  if (type === 'inlineStr') { return richText(children(cell, 'is')[0]); }
  const value = valueOfNode(children(cell, 'v')[0]);
  if (type === 's') {
    const index = Number(value);
    if (!value || !Number.isSafeInteger(index) || index < 0 || index >= strings.length) { throw new Error('xml'); }
    return strings[index];
  }
  if (type === 'b' && value) { return value === '1' || value === 'true' ? 'TRUE' : 'FALSE'; }
  return value;
}

function workbookFormats(styles: Object): string[] {
  const custom = new Map<number, string>();
  for (const fmt of children(children(styles, 'numFmts')[0], 'numFmt')) {
    const id = Number(attribute(fmt, 'numFmtId'));
    if (Number.isInteger(id) && id >= 0) { custom.set(id, attribute(fmt, 'formatCode')); }
  }
  return children(children(styles, 'cellXfs')[0], 'xf').map((item: Object): string => {
    const id = Number(attribute(item, 'numFmtId'));
    return custom.get(id) ?? builtinFormat(id);
  });
}

interface WorkbookBudget {
  formats: string[];
  use1904: boolean;
  cells: number;
  characters: number;
}

function sheetData(name: string, document: Object, strings: string[], budget: WorkbookBudget): WorkbookSheet {
  const remaining = budget.cells;
  if (remaining < 1) { throw new Error('limit'); }
  const rows: string[][] = [];
  const formulas: Record<string, string> = {};
  const displays: Record<string, string> = {};
  let formatted = false;
  let missing = 0;
  let width = 1;
  const data = children(document, 'sheetData')[0];
  if (!data) { throw new Error('xml'); }
  for (const row of children(data, 'row')) {
    const r = Number(attribute(row, 'r') || String(rows.length + 1));
    if (!Number.isSafeInteger(r) || r <= rows.length || r * width > remaining) { throw new Error('limit'); }
    while (rows.length < r) { rows.push([]); }
    const fields = rows[r - 1];
    for (const cell of children(row, 'c')) {
      const address = attribute(cell, 'r');
      let col = fields.length + 1;
      if (address) {
        const match = /^([A-Z]{1,3})([1-9][0-9]*)$/.exec(address);
        if (!match || Number(match[2]) !== r) { throw new Error('xml'); }
        col = 0;
        for (let i = 0; i < match[1].length; i++) { col = col * 26 + match[1].charCodeAt(i) - 64; }
      }
      if (col <= fields.length || col > 16384 || r * col > remaining) { throw new Error('limit'); }
      width = Math.max(width, col);
      while (fields.length < col - 1) { fields.push(''); }
      let value = savedValue(cell, strings);
      const formula = children(cell, 'f')[0];
      if (formula) {
        const expression = valueOfNode(formula);
        if (expression) { formulas[String(r - 1) + ':' + (col - 1)] = '=' + expression; }
        // Writers such as openpyxl may emit an empty numeric <v/> for a formula.
        if (!value && (!children(cell, 'v').length || attribute(cell, 't') !== 'str')) {
          missing++;
          value = expression ? '=' + expression : '';
        }
      }
      const type = attribute(cell, 't');
      if (value && (!type || type === 'n') && budget.formats.length > 0) {
        const style = Number(attribute(cell, 's'));
        const code = budget.formats[style];
        if (code) {
          const shown = workbookDisplay(value, code, budget.use1904);
          if (shown !== value) {
            displays[String(r - 1) + ':' + (col - 1)] = shown;
            budget.characters -= shown.length;
            formatted = true;
          }
        }
      }
      budget.characters -= value.length;
      if (budget.characters < 0) { throw new Error('limit'); }
      fields.push(value);
    }
  }
  if (!rows.length) { rows.push(['']); }
  for (const fields of rows) { while (fields.length < width) { fields.push(''); } }
  return { name: name, rows: rows, missing: missing, formulas: formulas, displays: displays, formatted: formatted };
}

function relatedPath(target: string): string {
  const path = target.startsWith('/xl/') ? target.slice(1) : 'xl/' + target;
  if (!target || !/^xl\/[^\\:?#%]+\.xml$/i.test(path) || path.split('/').includes('..')) { throw new Error('archive'); }
  return path;
}

export async function readWorkbook(data: Uint8Array): Promise<WorkbookSheet[] | string> {
  try {
    const archive = new WorkbookArchive(data);
    const book = await archive.part('xl/workbook.xml', 'workbook');
    const rels = await archive.part('xl/_rels/workbook.xml.rels', 'Relationships');
    const targets = new Map<string, string>();
    let strings: string[] = [];
    let formats: string[] = [];
    for (const rel of children(rels, 'Relationship')) {
      const type = attribute(rel, 'Type');
      if (attribute(rel, 'TargetMode') === 'External') { continue; }
      if (type.endsWith('/worksheet')) {
        const id = attribute(rel, 'Id');
        if (!id || targets.has(id)) { throw new Error('archive'); }
        targets.set(id, relatedPath(attribute(rel, 'Target')));
      } else if (type.endsWith('/styles')) {
        formats = workbookFormats(await archive.part(relatedPath(attribute(rel, 'Target')), 'styleSheet'));
      } else if (type.endsWith('/sharedStrings')) {
        const table = await archive.part(relatedPath(attribute(rel, 'Target')), 'sst');
        strings = children(table, 'si').map((item: Object): string => richText(item));
      }
    }
    const sheets: WorkbookSheet[] = [];
    const properties = children(book, 'workbookPr')[0];
    const epoch = properties ? attribute(properties, 'date1904') : '';
    const budget: WorkbookBudget = {
      cells: 250000, characters: 8388608, formats: formats, use1904: epoch === '1' || epoch === 'true'
    };
    for (const entry of children(children(book, 'sheets')[0], 'sheet')) {
      const state = attribute(entry, 'state');
      if (state && state !== 'visible') { continue; }
      const name = attribute(entry, 'name');
      const path = targets.get(attribute(entry, 'r:id') || attribute(entry, 'id'));
      if (sheets.length >= 256) { throw new Error('limit'); }
      if (!name || !path) { throw new Error('xml'); }
      const sheet = sheetData(name, await archive.part(path, 'worksheet'), strings, budget);
      budget.cells -= sheet.rows.length * sheet.rows[0].length;
      sheets.push(sheet);
    }
    return sheets.length ? sheets : 'invalid';
  } catch (err) {
    return err instanceof Error && err.message === 'limit' ? 'bookLimit' : 'invalid';
  }
}
