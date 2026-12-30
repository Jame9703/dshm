// Read only named root-level Office streams (MS-CFB). Do not walk embedded storage,
// execute macros, resolve references, or extract arbitrary stream names to disk.
const FREE_SECTOR: number = 0xffffffff;
const END_CHAIN: number = 0xfffffffe;

function validate(ok: boolean): void {
  if (!ok) { throw new Error('compound'); }
}

function viewOf(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
}

function chain(source: Uint8Array, offset: number, unit: number, first: number,
  table: number[], size: number): Uint8Array {
  const count = Math.floor((source.length - offset) / unit);
  validate(size >= -1 && size <= source.length);
  const seen = new Set<number>();
  const sectors: number[] = [];
  let current = first;
  while (current !== END_CHAIN) {
    validate(current < count && current < table.length && !seen.has(current));
    seen.add(current);
    sectors.push(current);
    current = table[current];
  }
  const length = size < 0 ? sectors.length * unit : size;
  validate(Math.ceil(length / unit) === sectors.length);
  const result = new Uint8Array(length);
  for (let i = 0; i < sectors.length; i++) {
    const pos = offset + sectors[i] * unit;
    result.set(source.subarray(pos, pos + Math.min(unit, length - i * unit)), i * unit);
  }
  return result;
}

function fat(data: DataView, sector: number): number[] {
  const count = data.byteLength / sector - 1;
  const expected = data.getUint32(44, true);
  const extra = data.getUint32(72, true);
  validate(expected > 0 && expected <= count && extra <= count);
  const tables: number[] = [];
  const seen = new Set<number>();
  let pos = 76;
  let slots = 109;
  let next = data.getUint32(68, true);
  for (let i = 0; i <= extra; i++) {
    for (let j = 0; j < slots; j++) {
      const index = data.getUint32(pos + j * 4, true);
      if (index === FREE_SECTOR) { continue; }
      validate(index < count && !seen.has(index) && tables.length < expected);
      seen.add(index);
      tables.push(index);
    }
    if (i === extra) { break; }
    validate(next < count && !seen.has(next));
    seen.add(next);
    pos = (next + 1) * sector;
    slots = sector / 4 - 1;
    next = data.getUint32(pos + sector - 4, true);
  }
  validate(tables.length === expected);
  const result: number[] = [];
  for (const index of tables) {
    const start = (index + 1) * sector;
    for (let j = 0; j < sector && result.length < count; j += 4) {
      result.push(data.getUint32(start + j, true));
    }
  }
  validate(result.length === count);
  return result;
}

function officeStreamEntry(dir: DataView, wanted: string): number {
  validate(dir.byteLength >= 128 && dir.getUint8(66) === 5);
  const remaining: number[] = [dir.getUint32(76, true)];
  const seen = new Set<number>();
  let found = -1;
  while (remaining.length) {
    const id = remaining.pop();
    if (id === undefined || id === FREE_SECTOR) { continue; }
    validate(id > 0 && id < dir.byteLength / 128 && !seen.has(id));
    seen.add(id);
    const p = id * 128;
    remaining.push(dir.getUint32(p + 68, true), dir.getUint32(p + 72, true));
    if (dir.getUint8(p + 66) !== 2) { continue; }
    const len = dir.getUint16(p + 64, true);
    validate(len >= 2 && len <= 64 && len % 2 === 0 && dir.getUint16(p + len - 2, true) === 0);
    let name = '';
    for (let j = 0; j < len - 2; j += 2) { name += String.fromCharCode(dir.getUint16(p + j, true)); }
    if (wanted === 'Workbook' ? /^(Workbook|Book)$/i.test(name) : name === wanted) {
      validate(found < 0);
      found = p;
    }
  }
  validate(found > 0);
  return found;
}

export function workbookStream(bytes: Uint8Array): Uint8Array {
  validate(bytes.length >= 8 && bytes.length <= 16 * 1024 * 1024);
  if (viewOf(bytes).getUint16(0, true) === 0x0809) { return bytes; }
  return compoundStream(bytes, 'Workbook');
}

export function compoundStream(bytes: Uint8Array, name: string): Uint8Array {
  validate(['Workbook', 'WordDocument', '0Table', '1Table', 'Current User', 'PowerPoint Document'].includes(name));
  validate(bytes.length <= 16 * 1024 * 1024);
  const data = viewOf(bytes);
  validate(bytes.length >= 512 && data.getUint32(0) === 0xd0cf11e0 && data.getUint32(4) === 0xa1b11ae1);
  const version = data.getUint16(26, true);
  const shift = data.getUint16(30, true);
  validate((version === 3 && shift === 9) || (version === 4 && shift === 12));
  const sector = 1 << shift;
  validate(data.getUint16(28, true) === 0xfffe && data.getUint16(32, true) === 6 &&
    data.getUint32(56, true) === 4096 && bytes.length % sector === 0);
  const table = fat(data, sector);
  const dir = viewOf(chain(bytes, sector, sector, data.getUint32(48, true), table, -1));
  const record = officeStreamEntry(dir, name);
  const first = dir.getUint32(record + 116, true);
  const length = dir.getUint32(record + 120, true);
  validate(length >= 8 && (version === 3 || dir.getUint32(record + 124, true) === 0));
  if (length >= 4096) { return chain(bytes, sector, sector, first, table, length); }
  const root = chain(bytes, sector, sector, dir.getUint32(116, true), table, dir.getUint32(120, true));
  const small = viewOf(chain(bytes, sector, sector, data.getUint32(60, true), table, data.getUint32(64, true) * sector));
  const mini: number[] = [];
  for (let i = 0; i < small.byteLength && mini.length * 64 < root.length; i += 4) {
    mini.push(small.getUint32(i, true));
  }
  return chain(root, 0, 64, first, mini, length);
}
