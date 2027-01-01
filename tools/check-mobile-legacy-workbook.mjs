#!/usr/bin/env node
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
const read = name => readFileSync(new URL('../phone/src/main/ets/mobile/Mobile' + name + '.ets', import.meta.url), 'utf8');
const source = ['Compound','WorkbookFormat','LegacyWorkbook'].map(read).join('\n')
  .replace(/^import .*$/gm,'').replaceAll('export ','');
function compile(code) {
  return runInNewContext(stripTypeScriptTypes(code) + '\nreadLegacyWorkbook', {
    taskpool: {Task:{isCanceled:()=>false}}
  });
}
function u16(n) { const buf = Buffer.alloc(2); buf.writeUInt16LE(n); return buf; }
function u32(n) { const buf = Buffer.alloc(4); buf.writeUInt32LE(n >>> 0); return buf; }
function real(n) { const buf = Buffer.alloc(8); buf.writeDoubleLE(n); return buf; }
function rec(n, ...parts) {
  const data = Buffer.concat(parts);
  return Buffer.concat([u16(n),u16(data.length),data]);
}
function entry(name, kind, first, length) {
  const dir = Buffer.alloc(128);
  dir.write(name, 0, 'utf16le');
  dir.writeUInt16LE(name.length * 2 + 2,64);
  dir[66] = kind;
  dir.fill(255,68,80);
  if (kind === 5) dir.writeUInt32LE(1,76);
  dir.writeInt32LE(first,116);
  dir.writeUInt32LE(length,120);
  return dir;
}
function compound(body, small) {
  const hdr = Buffer.alloc(512);
  Buffer.from('d0cf11e0a1b11ae1','hex').copy(hdr);
  hdr.writeUInt16LE(3,26);
  hdr.writeUInt16LE(0xfffe,28);
  hdr.writeUInt16LE(9,30);
  hdr.writeUInt16LE(6,32);
  hdr.writeUInt32LE(1,44);
  hdr.writeUInt32LE(1,48);
  hdr.writeUInt32LE(4096,56);
  hdr.writeInt32LE(small ? 2 : -2,60);
  hdr.writeUInt32LE(small ? 1 : 0,64);
  hdr.writeInt32LE(-2,68);
  hdr.fill(255,80);
  const fat = Buffer.alloc(512,255);
  fat.writeInt32LE(-3);
  fat.writeInt32LE(-2,4);
  const dir = Buffer.alloc(512);
  entry('Root Entry',5,small ? 3 : -2,small ? 512 : 0).copy(dir);
  entry('Workbook',2,small ? 0 : 2,small ? body.length : 4096).copy(dir,128);
  const stream = Buffer.alloc(small ? 512 : 4096);
  body.copy(stream);
  if (small) {
    const mini = Buffer.alloc(512,255);
    fat.writeInt32LE(-2,8);
    fat.writeInt32LE(-2,12);
    const count = Math.ceil(body.length / 64);
    for (let i=0;i<count;i++) mini.writeInt32LE(i+1<count ? i+1 : -2,i*4);
    return Buffer.concat([hdr,fat,dir,mini,stream]);
  }
  for (let i=2;i<10;i++) fat.writeInt32LE(i===9 ? -2 : i+1,i*4);
  return Buffer.concat([hdr,fat,dir,stream]);
}

const bof = kind => rec(0x809,u16(0x600),u16(kind),Buffer.alloc(12));
const end = rec(10);
const address = (r,c,style=0) => Buffer.concat([u16(r),u16(c),u16(style)]);
const label = (r,c,text,style=0) => rec(0x204,address(r,c,style),u16(text.length),Buffer.from([0]),Buffer.from(text,'ascii'));
const rowRecord = (row, flags) => {
  const data = Buffer.alloc(16);
  data.writeUInt16LE(row,0);
  data.writeUInt16LE(flags,12);
  return rec(0x208,data);
};
const colInfo = (first, last, flags) => {
  const data = Buffer.alloc(12);
  data.writeUInt16LE(first,0);
  data.writeUInt16LE(last,2);
  data.writeUInt16LE(flags,8);
  return rec(0x7d,data);
};
function hiddenBook(records) {
  const globals = [bof(5), rec(0xe0,u16(0),u16(0)),rec(0xe0,u16(0),u16(10)),
    rec(0xfc,u32(1),u32(1),u16(3),Buffer.from([0,65])),
    rec(0x3c,Buffer.from([1]),Buffer.from('中文','utf16le'))];
  const name = Buffer.from('表','utf16le');
  const bound = pos => rec(0x85,u32(pos),Buffer.from([0,0,1,1]),name);
  const start = Buffer.concat([...globals,bound(0),end]).length;
  return Buffer.concat([...globals,bound(start),end,bof(16),...records,end]);
}
function hiddenSheetRecords(late) {
  const missing = (r,c) => rec(6,address(r,c),Buffer.from('000000000000ffff','hex'),Buffer.alloc(8));
  const cells = [
    label(0,0,'A'),
    rec(0x27e,address(0,1,1),u32(123*4+3)),
    rec(0x27e,address(0,2,1),u32(125*4+3)),
    rec(6,address(0,3),Buffer.from('000000000000ffff','hex'),Buffer.alloc(8)),
    rec(0x207,u16(4),Buffer.from([0]),Buffer.from('NOPE')),
    rec(0x203,address(0,4),real(9.5)),
    label(1,0,'HIDDEN_ROW'),
    rec(0x27e,address(1,1,1),u32(50*4+3)),
    missing(1,2),
    label(2,0,'R2'),
    rec(0x27e,address(2,1,1),u32(77*4+3)),
    missing(2,2),
    rec(0x27e,address(3,0,1),u32(99*4+3)),
    rec(0xbd,u16(4),u16(0),u16(0),u32(10*4+2),u16(0),u32(20*4+2),u16(0),u32(30*4+2),u16(2)),
    label(5,0,'TAIL')
  ];
  const hidden = [rowRecord(1,0x20),rowRecord(3,0x20),rowRecord(5,0x20),
    colInfo(1,1,1),colInfo(3,4,1),colInfo(2,2,2)];
  if (late) {
    const visible = [rowRecord(1,0),rowRecord(3,0),rowRecord(5,0),
      colInfo(1,1,0),colInfo(3,4,0),colInfo(2,2,0)];
    return [...cells,...hidden,...visible];
  }
  return [...hidden,...cells];
}
function verifyHidden(parse) {
  const normal = hiddenBook(hiddenSheetRecords(false));
  const late = hiddenBook(hiddenSheetRecords(true));
  for (const input of [normal,late,compound(normal,false)]) {
    const output = structuredClone(parse(input));
    assert.ok(Array.isArray(output));
    const [sheet] = output;
    assert.equal(sheet.name,'表');
    assert.deepEqual(sheet.rows,[
      ['A','','1.25','',''],
      ['','','','',''],
      ['R2','','','',''],
      ['','','','',''],
      ['10','','30','',''],
      ['','','','','']
    ]);
    assert.deepEqual(sheet.displays,{'0:2':'125.00%'});
    assert.deepEqual(sheet.formulas,{});
    assert.equal(sheet.missing,1);
    assert.equal(sheet.formatted,true);
    assert.equal(sheet.skippedHidden,true);
  }
  const onlyHiddenFormatted = hiddenBook([
    colInfo(1,1,1), label(0,0,'A'), rec(0x27e,address(0,1,1),u32(50*4+3))
  ]);
  const [hiddenFormatted] = structuredClone(parse(onlyHiddenFormatted));
  assert.deepEqual(hiddenFormatted.rows,[['A','']]);
  assert.deepEqual(hiddenFormatted.displays,{});
  assert.equal(hiddenFormatted.formatted,false);
  assert.equal(hiddenFormatted.missing,0);
  assert.equal(hiddenFormatted.skippedHidden,true);
  const metadataOnly = hiddenBook([rowRecord(0,0x20),colInfo(0,0,1),label(1,1,'B')]);
  const [metadataSheet] = structuredClone(parse(metadataOnly));
  assert.deepEqual(metadataSheet.rows,[['',''],['','B']]);
  assert.equal(metadataSheet.skippedHidden,undefined);
  const allColumns = hiddenBook([colInfo(0,255,1),label(0,5,'Z')]);
  const [hiddenColumns] = structuredClone(parse(allColumns));
  assert.deepEqual(hiddenColumns.rows,[['','','','','','']]);
  assert.equal(hiddenColumns.skippedHidden,true);
  assert.equal(parse(hiddenBook([colInfo(0,256,1),label(0,0,'A')])),'invalid');
  assert.equal(parse(hiddenBook([colInfo(2,1,1),label(0,0,'A')])),'invalid');
  assert.equal(parse(hiddenBook([rec(0x7d,Buffer.alloc(8)),label(0,0,'A')])),'invalid');
  assert.equal(parse(hiddenBook([rec(0x208,Buffer.alloc(12)),label(0,0,'A')])),'invalid');
  assert.equal(parse(hiddenBook([rowRecord(65535,0x20),rec(0x203,address(65535,254),real(7))])),'bookLimit');
}
function sample(more = [], hidden = false) {
  const globals = [bof(5), rec(0xe0,u16(0),u16(0)),rec(0xe0,u16(0),u16(10)),
    rec(0xfc,u32(1),u32(1),u16(3),Buffer.from([0,65])),
    rec(0x3c,Buffer.from([1]),Buffer.from('中文','utf16le'))];
  const name = Buffer.from('表','utf16le');
  const bound = pos => rec(0x85,u32(pos),Buffer.from([hidden ? 1 : 0,0,1,1]),name);
  const start = Buffer.concat([...globals,bound(0),end]).length;
  return Buffer.concat([...globals,bound(start),end,bof(16),
    rec(0xfd,address(0,0),u32(0)),
    rec(0x27e,address(0,2,1),u32(50*4+3)),
    rec(0xbd,u16(1),u16(0),u16(0),u32((-6<<2)|2),u16(0),u32(real(127).readUInt32LE(4)),u16(1)),
    rec(0x203,address(2,0),real(1.75)),
    rec(6,address(2,1),real(493),Buffer.alloc(8)),
    rec(0x205,address(2,2),Buffer.from([1,0])),
    rec(6,address(3,0),Buffer.from('000000000000ffff','hex'),Buffer.alloc(8)),
    rec(0x207,u16(3),Buffer.from([0]),Buffer.from('Yes')),
    ...more,end]);
}
function verify(code) {
  const parse = compile(code);
  const body = sample();
  for (const input of [body,compound(body,false),compound(body,true)]) {
    const output = structuredClone(parse(input));
    assert.ok(Array.isArray(output));
    const [sheet] = output;
    assert.equal(sheet.name,'表');
    assert.deepEqual(sheet.rows,[['A中文','','0.5'],['-6','127',''],['1.75','493','TRUE'],['Yes','','']]);
    assert.deepEqual(sheet.displays,{'0:2':'50.00%'});
  }
  const loop = compound(body,false);
  loop.writeInt32LE(2,512+8);
  const badMini = compound(body,true);
  badMini.writeInt32LE(12345,1536);
  const forged = compound(body,true);
  forged.writeUInt32LE(0x7fffffff,1024+128+120);
  for (const input of [loop,badMini,forged,body.subarray(0,body.length-1),
    Buffer.from('not a spreadsheet'),sample([],true),sample([rec(0xfd,address(7,1),u32(2))])]) {
    assert.equal(parse(input),'invalid');
  }
  assert.equal(parse(Buffer.concat([bof(5),rec(0x2f,u16(0)),end])),'bookLocked');
  assert.equal(parse(sample([rec(0x203,address(65535,254),real(7))])),'bookLimit');
  verifyHidden(parse);
}
verify(source);
assert.ok(read('Delimited').includes('if (legacy) { return readLegacyWorkbook(bytes); }'));
assert.ok(read('Workspace').includes("legacy: this.page.name.toLowerCase().endsWith('.xls')"));
if (process.argv.includes('--self-test')) {
  for (const [part, repl] of [['bits >> 2','bits >>> 2'], ['state === 0 && kind === 0','kind === 0'],
    ['if (this.id === 0x002f)','if (false)'], ['this.number(row, col, record.floating(), style)','this.number(row, col, 0, style)'],
    ['(record.data.getUint16(record.pos + 12, true) & 0x20) !== 0','false'],
    ['(record.data.getUint16(record.pos + 8, true) & 1) !== 0','false'],
    ['this.scanHidden(new Records(data, start, limit));',''],
    ['this.sheet.skippedHidden = true;','this.sheet.skippedHidden = false;'],
    ['this.hole(row, column);',''],
    ['first <= last && last < 256','first <= last']]) {
    assert.throws(()=>verify(source.replace(part,repl)),assert.AssertionError);
  }
}
console.log('PASS BIFF8 and compound workbook handling, shared strings, caches, sparse cells and bounds');
