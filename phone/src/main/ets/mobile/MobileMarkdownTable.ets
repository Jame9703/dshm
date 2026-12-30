/**
 * 手机原生壳 · Markdown GFM 表格纯解析与列宽估算。
 *
 * 整段输入必须恰好是一张独立的 GFM 表格（表头 + 对齐分隔行 + 可选数据行），
 * 可带或不带首尾竖线。混入正文、空行、围栏、非表格行或多余单元格时返回
 * undefined，由调用方回退显示原文。列宽按可见文字的显示单位估算为 vp。
 */

export interface MarkdownTable {
  rows: string[][];
  align: string[];
  widths: number[];
}

export interface TableHit {
  row: number;
  column: number;
}

const MAX_SOURCE_BYTES: number = 128 * 1024;
const MAX_COLUMNS: number = 24;
const MAX_DATA_ROWS: number = 1000;
const MIN_WIDTH: number = 76;
const MAX_WIDTH: number = 220;
const WIDTH_PER_UNIT: number = 8;
const MAX_WIDTH_UNITS: number = 25;
const WIDTH_SAMPLE_CHARS: number = 256;

/** UTF-8 字节数是否不超过上限；超限时提前结束。 */
function utf8BytesAtMost(source: string, limit: number): boolean {
  let bytes: number = 0;
  for (let i: number = 0; i < source.length; i++) {
    const code: number = source.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xD800 && code <= 0xDBFF && i + 1 < source.length) {
      const next: number = source.charCodeAt(i + 1);
      if (next >= 0xDC00 && next <= 0xDFFF) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
    if (bytes > limit) {
      return false;
    }
  }
  return true;
}

function isFenceLine(line: string): boolean {
  if (line.length < 3) {
    return false;
  }
  const c: string = line.charAt(0);
  return (c === '`' || c === '~') && line.charAt(1) === c && line.charAt(2) === c;
}

/** 行首是标题、引用或列表等块级结构时，它不属于表格段落。 */
function startsBlock(line: string): boolean {
  if (line.length === 0) {
    return false;
  }
  if (line.charAt(0) === '>' || /^#{1,6}(?:[ \t]|$)/.test(line)) {
    return true;
  }
  const first: string = line.charAt(0);
  if ((first === '-' || first === '*' || first === '+') && line.length > 1 &&
    (line.charAt(1) === ' ' || line.charAt(1) === '\t')) {
    return true;
  }
  return /^\d{1,9}[.)][ \t]/.test(line);
}

/** 管道前紧邻的连续反斜线为奇数时，该管道被转义。 */
function escapedPipe(line: string, index: number): boolean {
  let slashes: number = 0;
  let i: number = index - 1;
  while (i >= 0 && line.charAt(i) === '\\') {
    slashes += 1;
    i -= 1;
  }
  return (slashes % 2) === 1;
}

/** 拆分一行的单元格；无未转义管道、围栏行或超出列数上限时返回 undefined。 */
function parseRow(rawLine: string, maxCells: number): string[] | undefined {
  const line: string = rawLine.trim();
  if (line.length === 0 || isFenceLine(line)) {
    return undefined;
  }
  let start: number = 0;
  let end: number = line.length;
  let hasPipe: boolean = false;
  if (line.charAt(0) === '|') {
    start = 1;
    hasPipe = true;
  }
  if (end > start && line.charAt(end - 1) === '|' && !escapedPipe(line, end - 1)) {
    end -= 1;
    hasPipe = true;
  }
  if (start >= end) {
    return hasPipe ? [''] : undefined;
  }
  const cells: string[] = [];
  let cell: string = '';
  let slashes: number = 0;
  let i: number = start;
  while (i < end) {
    const c: string = line.charAt(i);
    if (c === '|') {
      if ((slashes % 2) === 1) {
        // 转义管道：去掉紧邻管道的反斜线，把管道值留在单元格内。
        cell = cell.substring(0, cell.length - 1) + '|';
      } else {
        hasPipe = true;
        if (cells.length >= maxCells) {
          return undefined;
        }
        cells.push(cell.trim());
        cell = '';
      }
      slashes = 0;
      i += 1;
      continue;
    }
    cell += c;
    if (c === '\\') {
      slashes += 1;
    } else {
      slashes = 0;
    }
    i += 1;
  }
  if (!hasPipe || cells.length >= maxCells) {
    return undefined;
  }
  cells.push(cell.trim());
  return cells;
}

/** 解析对齐标记单元格，返回 left/right/center；不合法时返回 undefined。 */
function alignmentOf(cell: string): string | undefined {
  if (!/^:?-+:?$/.test(cell)) {
    return undefined;
  }
  const left: boolean = cell.charAt(0) === ':';
  const right: boolean = cell.charAt(cell.length - 1) === ':';
  if (left && right) {
    return 'center';
  }
  if (right) {
    return 'right';
  }
  return 'left';
}

/** 宽字符（中日韩文字、全角符号等）记 2 个显示单位，其余记 1。 */
function isWideCode(code: number): boolean {
  return (code >= 0x1100 && code <= 0x115F) ||
    (code >= 0x2E80 && code <= 0xA4CF) ||
    (code >= 0xAC00 && code <= 0xD7A3) ||
    (code >= 0xF900 && code <= 0xFAFF) ||
    (code >= 0xFE10 && code <= 0xFE19) ||
    (code >= 0xFE30 && code <= 0xFE6F) ||
    (code >= 0xFF00 && code <= 0xFF60) ||
    (code >= 0xFFE0 && code <= 0xFFE6);
}

/** 只取有界前缀估算可见文字宽度，不逐字符扫描大单元格。 */
function visibleSample(cell: string): string {
  const cut: string = cell.length > WIDTH_SAMPLE_CHARS ?
    cell.substring(0, WIDTH_SAMPLE_CHARS) : cell;
  return cut
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1');
}

function displayUnits(text: string, limit: number): number {
  let units: number = 0;
  let i: number = 0;
  while (i < text.length && units < limit) {
    const code: number = text.charCodeAt(i);
    if (code >= 0xD800 && code <= 0xDBFF && i + 1 < text.length) {
      const low: number = text.charCodeAt(i + 1);
      if (low >= 0xDC00 && low <= 0xDFFF) {
        units += 2;
        i += 2;
        continue;
      }
    }
    units += isWideCode(code) ? 2 : 1;
    i += 1;
  }
  return units > limit ? limit : units;
}

function cellWidthUnits(cell: string): number {
  const units: number = displayUnits(visibleSample(cell), MAX_WIDTH_UNITS);
  // 超出采样长度且前缀可见宽度未达上限时，按长文本封顶，避免低估。
  if (cell.length > WIDTH_SAMPLE_CHARS && units < MAX_WIDTH_UNITS) {
    return MAX_WIDTH_UNITS;
  }
  return units;
}

/** 列宽取该列各单元格的最大可见宽度，换算为 76~220 vp。 */
function estimateWidths(rows: string[][], columns: number): number[] {
  const unitsByColumn: number[] = [];
  for (let c: number = 0; c < columns; c++) {
    unitsByColumn.push(0);
  }
  for (let r: number = 0; r < rows.length; r++) {
    const row: string[] = rows[r];
    for (let c: number = 0; c < columns; c++) {
      if (unitsByColumn[c] >= MAX_WIDTH_UNITS) {
        continue;
      }
      const units: number = cellWidthUnits(row[c]);
      if (units > unitsByColumn[c]) {
        unitsByColumn[c] = units;
      }
    }
  }
  const widths: number[] = [];
  for (let c: number = 0; c < columns; c++) {
    const width: number = 24 + unitsByColumn[c] * WIDTH_PER_UNIT;
    widths.push(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, width)));
  }
  return widths;
}

/**
 * 解析整段独立 GFM 表格。首尾空白行可忽略，表格内部空行、正文、围栏或
 * 非表格行均导致整段返回 undefined，绝不部分吞入。
 */
export function parseMarkdownTable(source: string): MarkdownTable | undefined {
  if (!source || source.length === 0 || source.length > MAX_SOURCE_BYTES) {
    return undefined;
  }
  if (source.length * 3 > MAX_SOURCE_BYTES && !utf8BytesAtMost(source, MAX_SOURCE_BYTES)) {
    return undefined;
  }
  const lines: string[] = source.split(/\r\n|\n|\r/);
  let first: number = 0;
  let last: number = lines.length - 1;
  while (first <= last && lines[first].trim() === '') {
    first += 1;
  }
  while (last >= first && lines[last].trim() === '') {
    last -= 1;
  }
  const count: number = last - first + 1;
  if (count < 2 || count - 2 > MAX_DATA_ROWS) {
    return undefined;
  }
  const headerLine: string = lines[first].trim();
  if (startsBlock(headerLine)) {
    return undefined;
  }
  const header: string[] | undefined = parseRow(headerLine, MAX_COLUMNS);
  if (header === undefined || header.length === 0) {
    return undefined;
  }
  const columns: number = header.length;
  const separator: string[] | undefined = parseRow(lines[first + 1], columns);
  if (separator === undefined || separator.length !== columns) {
    return undefined;
  }
  const align: string[] = [];
  for (let c: number = 0; c < columns; c++) {
    const value: string | undefined = alignmentOf(separator[c]);
    if (value === undefined) {
      return undefined;
    }
    align.push(value);
  }
  const rows: string[][] = [header];
  for (let r: number = first + 2; r <= last; r++) {
    const rawLine: string = lines[r];
    if (startsBlock(rawLine.trim())) {
      return undefined;
    }
    const cells: string[] | undefined = parseRow(rawLine, columns);
    if (cells === undefined) {
      return undefined;
    }
    for (let c: number = cells.length; c < columns; c++) {
      cells.push('');
    }
    rows.push(cells);
  }
  const widths: number[] = estimateWidths(rows, columns);
  const table: MarkdownTable = { rows: rows, align: align, widths: widths };
  return table;
}

/** 偏移是否落在已去掉两端空白的单元格原文范围内。 */
function insideCell(line: string, start: number, end: number, offset: number): boolean {
  const raw: string = line.substring(start, end);
  const text: string = raw.trim();
  if (text.length === 0) {
    return false;
  }
  const lead: number = raw.indexOf(text);
  return offset >= start + lead && offset < start + lead + text.length;
}

/** 在已去除整行首尾空白的表格行内定位列号；分隔管道、边缘空白与空单元格均拒绝。 */
function rowCellColumn(line: string, offset: number): number | undefined {
  let start: number = 0;
  let end: number = line.length;
  if (line.charAt(0) === '|') {
    start = 1;
  }
  if (end > start && line.charAt(end - 1) === '|' && !escapedPipe(line, end - 1)) {
    end -= 1;
  }
  if (start >= end || offset < start || offset >= end) {
    return undefined;
  }
  let column: number = 0;
  let cellStart: number = start;
  let slashes: number = 0;
  for (let i: number = start; i < end; i++) {
    const c: string = line.charAt(i);
    if (c === '|') {
      const odd: boolean = (slashes % 2) === 1;
      if (odd) {
        slashes = 0;
        continue;
      }
      if (offset === i) {
        return undefined;
      }
      if (offset >= cellStart && offset < i) {
        return insideCell(line, cellStart, i, offset) ? column : undefined;
      }
      column += 1;
      cellStart = i + 1;
      slashes = 0;
      continue;
    }
    if (c === '\\') {
      slashes += 1;
    } else {
      slashes = 0;
    }
  }
  if (offset >= cellStart && offset < end) {
    return insideCell(line, cellStart, end, offset) ? column : undefined;
  }
  return undefined;
}

/**
 * 将原始 UTF-16 偏移映射到合法 GFM 表格单元格（表头 row=0，数据行从 1 开始，列从 0 开始）。
 * 无效表、越界偏移、分隔行、未转义竖线分隔符本身、单元格两端空白与空表格行返回 undefined。
 */
export function tableHitAt(source: string, offset: number): TableHit | undefined {
  if (!Number.isInteger(offset) || offset < 0 || offset >= source.length) {
    return undefined;
  }
  const table: MarkdownTable | undefined = parseMarkdownTable(source);
  if (table === undefined) {
    return undefined;
  }
  const lines: string[] = [];
  const starts: number[] = [];
  const ends: number[] = [];
  let lineStart: number = 0;
  for (let i: number = 0; i < source.length; i++) {
    const code: number = source.charCodeAt(i);
    if (code === 13) {
      lines.push(source.substring(lineStart, i));
      starts.push(lineStart);
      ends.push(i);
      if (i + 1 < source.length && source.charCodeAt(i + 1) === 10) {
        i += 1;
      }
      lineStart = i + 1;
    } else if (code === 10) {
      lines.push(source.substring(lineStart, i));
      starts.push(lineStart);
      ends.push(i);
      lineStart = i + 1;
    }
  }
  lines.push(source.substring(lineStart));
  starts.push(lineStart);
  ends.push(source.length);
  let lineIndex: number = -1;
  for (let i: number = 0; i < starts.length; i++) {
    if (offset >= starts[i] && offset < ends[i]) {
      lineIndex = i;
      break;
    }
    if (offset < starts[i]) {
      break;
    }
  }
  if (lineIndex < 0) {
    return undefined;
  }
  let first: number = 0;
  let last: number = lines.length - 1;
  while (first <= last && lines[first].trim() === '') {
    first += 1;
  }
  while (last >= first && lines[last].trim() === '') {
    last -= 1;
  }
  if (lineIndex < first || lineIndex > last || lineIndex === first + 1) {
    return undefined;
  }
  const row: number = lineIndex === first ? 0 : lineIndex - first - 1;
  const rawLine: string = lines[lineIndex];
  const trimmed: string = rawLine.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  const lead: number = rawLine.indexOf(trimmed);
  const local: number = offset - starts[lineIndex] - lead;
  if (local < 0 || local >= trimmed.length) {
    return undefined;
  }
  const column: number | undefined = rowCellColumn(trimmed, local);
  if (column === undefined) {
    return undefined;
  }
  const hit: TableHit = { row: row, column: column };
  return hit;
}

// The last row may still change, including escaped pipes and inline formatting.
// Only newline-terminated rows belong to the reusable prefix.
export interface LiveMarkdownTable {
  prefix: string;
  committed: number;
  table: MarkdownTable;
}

export function liveMarkdownTable(source: string, previous?: LiveMarkdownTable): LiveMarkdownTable | undefined {
  if (source.length > MAX_SOURCE_BYTES || !source.includes('|') ||
    (source.length * 3 > MAX_SOURCE_BYTES && !utf8BytesAtMost(source, MAX_SOURCE_BYTES))) return undefined;
  const headerEnd = source.indexOf('\n');
  if (headerEnd < 0) return undefined;
  const dividerEnd = source.indexOf('\n', headerEnd + 1);
  const head = dividerEnd < 0 ? source : source.substring(0, dividerEnd);
  const reuse = previous !== undefined && previous.prefix.length > 0 && source.startsWith(previous.prefix);
  const base: MarkdownTable | undefined = reuse && previous ? previous.table : parseMarkdownTable(head);
  if (!base) return undefined;
  if (dividerEnd < 0) return { prefix: '', committed: 1, table: base };
  const columns = base.widths.length;
  const rows: string[][] = reuse && previous ? base.rows.slice(0, previous.committed) : [base.rows[0]];
  let start = reuse && previous ? previous.prefix.length : dividerEnd + 1;
  const firstChanged = rows.length;
  let committed = firstChanged;
  while (start < source.length) {
    if (rows.length > MAX_DATA_ROWS) return undefined;
    const end = source.indexOf('\n', start);
    const line = source.substring(start, end < 0 ? source.length : end);
    if (startsBlock(line.trim()) || isFenceLine(line.trim())) return undefined;
    let values = parseRow(line, columns);
    if (!values) {
      if (end >= 0 || line.includes('|')) return undefined;
      values = [line.trim()];
    }
    while (values.length < columns) values.push('');
    rows.push(values);
    if (end < 0) break;
    start = end + 1;
    committed++;
  }
  // Reuse the header and horizontal scroller. Grow columns from changed rows only.
  // The compact (two/three-column) layout divides the viewport evenly.
  if (columns > 3 && rows.length > firstChanged) {
    const widths = estimateWidths(rows.slice(firstChanged), columns);
    for (let i = 0; i < columns; i++) {
      if (widths[i] > base.widths[i]) base.widths[i] = widths[i];
    }
  }
  const table: MarkdownTable = { rows: rows, align: base.align, widths: base.widths };
  return { prefix: source.substring(0, start), committed: committed, table: table };
}

// The shared parser intentionally preserves pipe lines as a single paragraph.
// Find table boundaries only inside such paragraphs, never inside fenced code.
function tableOpener(lines: string[], index: number): boolean {
  if (index + 1 >= lines.length || !lines[index].includes('|')) return false;
  const divider = lines[index + 1];
  if (!divider.includes('-') || !divider.includes('|') || /[^|:\- \t]/.test(divider)) return false;
  const header = parseRow(lines[index], MAX_COLUMNS);
  if (!header || header.length === 0 || startsBlock(lines[index].trim())) return false;
  const cells = parseRow(divider, header.length);
  return !!cells && cells.length === header.length &&
    cells.every((cell: string): boolean => alignmentOf(cell) !== undefined);
}

function hasCellBoundary(line: string): boolean {
  for (let pos = line.indexOf('|'); pos >= 0; pos = line.indexOf('|', pos + 1)) {
    if (!escapedPipe(line, pos)) return true;
  }
  return false;
}

/** Empty means keep the existing block and its inline spans. Preserve every source line. */
export function splitTableParagraph(text: string): string[] {
  if (text.length > MAX_SOURCE_BYTES || !text.includes('|') || !text.includes('\n') ||
    !text.includes('-')) return [];
  const lines = text.split('\n');
  const parts: string[] = [];
  let start = 0;
  let index = 0;
  while (index + 1 < lines.length) {
    if (!tableOpener(lines, index)) {
      index++;
      continue;
    }
    if (start < index) parts.push(lines.slice(start, index).join('\n'));
    let end = index + 2;
    while (end < lines.length && hasCellBoundary(lines[end]) && !tableOpener(lines, end)) end++;
    if (index === 0 && end === lines.length) return [];
    parts.push(lines.slice(index, end).join('\n'));
    start = end;
    index = end;
  }
  if (!parts.length) return [];
  if (start < lines.length) parts.push(lines.slice(start).join('\n'));
  return parts;
}
