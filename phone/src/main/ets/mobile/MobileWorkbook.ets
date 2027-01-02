import { builtinFormat, workbookDisplay } from './MobileWorkbookFormat';
import { getArray } from 'connection';
import { OfficeArchive, localName, attribute, children, valueOfNode } from './MobileOfficeArchive';

export interface WorkbookMerge {
  r: number;
  c: number;
  rs: number;
  cs: number;
}

export interface WorkbookSheet {
  name: string;
  rows: string[][];
  missing: number;
  formulas: Record<string, string>;
  displays: Record<string, string>;
  formatted: boolean;
  skippedHidden?: boolean;
  merges?: WorkbookMerge[];
  comments?: Record<string, string>;
  unsupported?: string[];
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

interface HiddenRange {
  min: number;
  max: number;
}

function isHiddenFlag(value: string): boolean {
  return value === '1' || value === 'true';
}

function hiddenColumnRanges(document: Object): HiddenRange[] {
  const ranges: HiddenRange[] = [];
  let total = 0;
  for (const cols of children(document, 'cols')) {
    for (const col of children(cols, 'col')) {
      total++;
      if (total > 16384) { throw new Error('limit'); }
      if (!isHiddenFlag(attribute(col, 'hidden'))) { continue; }
      const minText = attribute(col, 'min');
      const maxText = attribute(col, 'max');
      if (!/^[0-9]+$/.test(minText) || !/^[0-9]+$/.test(maxText)) { throw new Error('xml'); }
      const min = Number(minText);
      const max = Number(maxText);
      if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || min < 1 || max > 16384 || min > max) {
        throw new Error('limit');
      }
      ranges.push({ min: min, max: max });
    }
  }
  if (!ranges.length) { return ranges; }
  ranges.sort((left: HiddenRange, right: HiddenRange): number => left.min - right.min);
  const merged: HiddenRange[] = [ranges[0]];
  for (let i = 1; i < ranges.length; i++) {
    const last = merged[merged.length - 1];
    const next = ranges[i];
    if (next.min <= last.max + 1) {
      if (next.max > last.max) { last.max = next.max; }
    } else {
      merged.push(next);
    }
  }
  return merged;
}

function hiddenColumn(ranges: HiddenRange[], col: number): boolean {
  let low = 0;
  let high = ranges.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const item = ranges[mid];
    if (col < item.min) {
      high = mid - 1;
    } else if (col > item.max) {
      low = mid + 1;
    } else {
      return true;
    }
  }
  return false;
}

interface CellRef {
  row: number;
  col: number;
}

function parseCellRef(ref: string): CellRef | undefined {
  const match = /^([A-Z]{1,3})([1-9][0-9]{0,6})$/.exec(ref);
  if (!match) { return undefined; }
  let col = 0;
  for (let i = 0; i < match[1].length; i++) { col = col * 26 + match[1].charCodeAt(i) - 64; }
  const row = Number(match[2]);
  if (!Number.isSafeInteger(row) || row < 1 || row > 1048576 || col > 16384) { return undefined; }
  return { row: row, col: col };
}

function worksheetMerges(document: Object): WorkbookMerge[] | undefined {
  const nodes = children(children(document, 'mergeCells')[0], 'mergeCell');
  if (!nodes.length) { return undefined; }
  if (nodes.length > 4096) { throw new Error('limit'); }
  const merges: WorkbookMerge[] = [];
  let area = 0;
  for (const node of nodes) {
    const match = /^([A-Z]{1,3}[1-9][0-9]{0,6}):([A-Z]{1,3}[1-9][0-9]{0,6})$/.exec(attribute(node, 'ref'));
    const start = match ? parseCellRef(match[1]) : undefined;
    const end = match ? parseCellRef(match[2]) : undefined;
    if (!start || !end) { throw new Error('xml'); }
    if (start.row > end.row || start.col > end.col) { throw new Error('limit'); }
    const size = (end.row - start.row + 1) * (end.col - start.col + 1);
    area += size;
    if (size > 250000 || area > 250000) { throw new Error('limit'); }
    merges.push({ r: start.row - 1, c: start.col - 1, rs: end.row - start.row + 1,
      cs: end.col - start.col + 1 });
  }
  return merges;
}

function resolveRelative(base: string, target: string): string {
  const parts = (target.startsWith('/') ? target.slice(1) : base + target).split('/');
  const out: string[] = [];
  for (const segment of parts) {
    if (!segment || segment === '.') { continue; }
    if (segment === '..') {
      if (!out.length) { throw new Error('archive'); }
      out.pop();
      continue;
    }
    out.push(segment);
  }
  const path = out.join('/');
  if (!/^xl\/[^\\:?#%]+\.xml$/i.test(path)) { throw new Error('archive'); }
  return path;
}

async function sheetComments(archive: OfficeArchive, sheetPath: string): Promise<Record<string, string>> {
  const comments: Record<string, string> = {};
  const split = sheetPath.lastIndexOf('/') + 1;
  const relsPath = sheetPath.slice(0, split) + '_rels/' + sheetPath.slice(split) + '.rels';
  if (!archive.has(relsPath)) { return comments; }
  try {
    const rels = await archive.part(relsPath, 'Relationships');
    let total = 0;
    for (const rel of children(rels, 'Relationship')) {
      if (!attribute(rel, 'Type').endsWith('/comments')) { continue; }
      const mode = attribute(rel, 'TargetMode');
      if (mode.length > 0 && mode !== 'Internal') { continue; }
      const path = resolveRelative(sheetPath.slice(0, split), attribute(rel, 'Target'));
      if (!archive.has(path)) { continue; }
      const doc = await archive.part(path, 'comments');
      for (const comment of children(doc, 'comment')) {
        const ref = parseCellRef(attribute(comment, 'ref'));
        if (!ref) { continue; }
        let text = richText(children(comment, 'text')[0]).trim();
        if (!text) { continue; }
        if (text.length > 1000) { text = text.slice(0, 1000); }
        const key = String(ref.row - 1) + ':' + String(ref.col - 1);
        if (comments[key] === undefined) {
          total += text.length;
          if (Object.keys(comments).length >= 2048 || total > 65536) { throw new Error('limit'); }
          comments[key] = text;
        }
      }
    }
  } catch (err) {
    if (err instanceof Error && err.message === 'limit') { throw err; }
    return {};
  }
  return comments;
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
  const columns = hiddenColumnRanges(document);
  let skippedHidden = false;
  for (const row of children(data, 'row')) {
    const r = Number(attribute(row, 'r') || String(rows.length + 1));
    if (!Number.isSafeInteger(r) || r <= rows.length || r * width > remaining) { throw new Error('limit'); }
    const rowHidden = isHiddenFlag(attribute(row, 'hidden'));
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
      if (rowHidden || hiddenColumn(columns, col)) {
        skippedHidden = true;
        fields.push('');
        continue;
      }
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
  const sheet: WorkbookSheet = { name: name, rows: rows, missing: missing, formulas: formulas, displays: displays,
    formatted: formatted, skippedHidden: skippedHidden };
  const merges = worksheetMerges(document);
  if (merges) { sheet.merges = merges; }
  if (children(document, 'conditionalFormatting').length) { sheet.unsupported = ['conditionalFormatting']; }
  return sheet;
}

function relatedPath(target: string): string {
  const path = target.startsWith('/xl/') ? target.slice(1) : 'xl/' + target;
  if (!target || !/^xl\/[^\\:?#%]+\.xml$/i.test(path) || path.split('/').includes('..')) { throw new Error('archive'); }
  return path;
}

export async function readWorkbook(data: Uint8Array): Promise<WorkbookSheet[] | string> {
  try {
    const archive = new OfficeArchive(data);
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
    const unsupported: string[] = [];
    if (archive.hasPrefix('xl/charts/')) { unsupported.push('charts'); }
    if (archive.hasPrefix('xl/media/')) { unsupported.push('images'); }
    if (archive.hasPrefix('xl/drawings/')) { unsupported.push('shapes'); }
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
      const document = await archive.part(path, 'worksheet');
      const sheet = sheetData(name, document, strings, budget);
      const comments = await sheetComments(archive, path);
      if (Object.keys(comments).length) { sheet.comments = comments; }
      const own = sheet.unsupported ?? [];
      const flags = unsupported.concat(own.filter((code: string): boolean => !unsupported.includes(code)));
      if (flags.length) { sheet.unsupported = flags; }
      budget.cells -= sheet.rows.length * sheet.rows[0].length;
      sheets.push(sheet);
    }
    return sheets.length ? sheets : 'invalid';
  } catch (err) {
    return err instanceof Error && err.message === 'limit' ? 'bookLimit' : 'invalid';
  }
}
