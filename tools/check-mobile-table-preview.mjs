#!/usr/bin/env node
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = name => readFileSync(new URL('../phone/src/main/ets/mobile/Mobile' + name + '.ets', import.meta.url), 'utf8');
const parser = read('Delimited');
const ui = read('Workspace');
const panel = read('TablePreview');
function verify(source, widget) {
  const part = source.split('MobileTablePreview({')[1].split('MobileOfficePreview({')[0];
  assert.ok(part.includes('this.readDocument(path)'));
  assert.ok(part.includes('insert: this.draftWriter(path)'));
  assert.ok(read('Shell').includes('=> this.documentDraftTarget(),'));
  const method = source.match(/^  private draftWriter\([\s\S]*?^  \}/m)[0];
  const Writer = runInNewContext(stripTypeScriptTypes('class Test {\n' + method + '\n}\nTest'));
  let page = 1;
  const writer = new Writer();
  writer.bindDocument = () => {
    const bound = page;
    return (path, text) => bound === page && path === 's.csv' && text === 'value';
  };
  const old = writer.draftWriter('s.csv');
  page++;
  const current = writer.draftWriter('s.csv');
  assert.equal(old('value'), false);
  assert.equal(current('value'), true);
  assert.ok(source.includes("this.ReaderAction($r('app.string.mobile_table_view')"));
  assert.ok(source.includes('this.rawTablePath = this.page.path;'));
  assert.ok(source.includes("$r('app.string.mobile_table_attach')"));
  for (const part of ['new taskpool.Task(parseDelimited', 'LazyForEach(this.source', 'taskpool.cancel',
    'maskedDisplay(this.inspectCell())', 'tableSelection(this.rows', 'this.selected.length < 100',
    '.systemMaterial(actionButtonMaterial(accentTint()))', 'this.alive', 'this.unsupportedCodes()',
    'mobile_book_unsupported_prefix', 'this.mergeAt(', 'this.mergeLabel(', 'sheet?.comments']) {
    assert.ok(widget.includes(part), part);
  }
}
function test(source) {
  const code = source.replace(/^import .*$/gm, '').replaceAll('@Concurrent', '').replaceAll('export ', '');
  const util = { TextDecoder: { create(encoding, opts) {
    const decoder = new TextDecoder(encoding, opts);
    return { decodeToString: bytes => decoder.decode(bytes) };
  } } };
  const actions = panel.slice(panel.indexOf('  private mergeAt('), panel.indexOf('  @Builder'));
  const {parseDelimited, tableColumn, tableSelection, Selection} = runInNewContext(stripTypeScriptTypes(code + '\nclass Selection {\n' + actions + '\n}') +
    '\n({parseDelimited, tableColumn, tableSelection, Selection})', {util, ScrollAlign:{CENTER:1}, $r:id=>id});
  const parse = (data, tab = false) => structuredClone(parseDelimited(Buffer.from(data), tab));
  for (const eol of ['\n','\r','\r\n']) {
    assert.deepEqual(parse('a,b'+eol), [['a','b'],['']]);
    assert.deepEqual(parse('a,b'+eol+eol), [['a','b'],[''],['']]);
    assert.deepEqual(parse('"a ""b"""  ,c'+eol+'"x"   '+eol), [['a "b"','c'],['x'],['']]);
    assert.deepEqual(parse('"007"  \t"ink\tblue" '+eol, true), [['007','ink\tblue'],['']]);
  }
  assert.equal(parse('"x"   '), 'invalid');
  assert.equal(parse('"x" b,'), 'invalid');
  assert.deepEqual(parse('A,B,C\r\n001,"A, ""B""\nC",=123\r\n,,\r\n'), [
    ['A','B','C'], ['001','A, "B"\nC','=123'], ['','',''], ['']
  ]);
  assert.deepEqual(parse('\ufeff007,1.000,\r,,7'), [['007','1.000',''],['','','7']]);
  assert.deepEqual(parse('甲\t"乙\t丙"\r\n2\t"3\r\n4"', true), [['甲','乙\t丙'],['2','3\r\n4']]);
  const bytes = Buffer.from('\ufeff编号\t城市\n0009\t南京','utf16le');
  for (const encoded of [bytes, Buffer.from(bytes).swap16()]) {
    assert.deepEqual(parse(encoded, true), [['编号','城市'],['0009','南京']]);
  }
  assert.equal(parse([0xc0, 0x80]), 'encoding');
  assert.equal(parse('a\0b'), 'encoding');
  assert.equal(parse('a,"b"x'), 'invalid');
  assert.equal(parse('a,"b'), 'invalid');
  assert.equal(parse('a\n'.repeat(1000) + ','.repeat(250)), 'limit');
  assert.equal(parseDelimited(new Uint8Array(16777217), false), 'limit');
  const rows = parse('a,b\n'.repeat(119) + 'q,"x\ny"\nl,m');
  assert.deepEqual(rows[119], ['q', 'x\ny']);
  assert.equal(tableSelection(rows, [120,119]), '["q","x\\ny"]\n["l","m"]');
  const draft = [];
  const view = Object.assign(new Selection(), { rows, alive: true, selected: [], row: 119, column: 1,
    insert: value => { draft.push(value); return true; } });
  const details = Object.assign(new Selection(), { sheets: [], row: -1, column: 0, rows: [['278'], ['x\ny'], ['long value in bottom row']] });
  assert.equal(details.detailHeight(), 40);
  details.row = 0;
  assert.equal(details.detailHeight(), 40, 'short values keep the same footer height');
  details.row = 1;
  assert.equal(details.detailHeight(), 76);
  details.row = 2;
  assert.equal(details.detailHeight(), 76);
  const jumps = [], errors = [];
  const seeker = Object.assign(new Selection(), { alive:true, phase:'ready', locating:true, selected:[1],
    rows: Array.from({length:120}, (_, i) => Array(i === 0 ? 1 : 28).fill('')),
    rowCount:120, columnCount:28, row:1, column:0, first:0,
    list:{scrollToIndex:(index,animate,align)=>jumps.push([index,animate,align])},
    getUIContext:()=>({getPromptAction:()=>({showToast:()=>errors.push(true)})}) });
  for(const address of ['B1','A121','AC1','A0','4b','a99999999999','A-1','A1:B2','A01','']) {
    seeker.address = address;
    seeker.jumpToCell();
    assert.equal(seeker.locating,true);
    assert.deepEqual(seeker.selected,[1]);
  }
  assert.equal(errors.length,10);
  assert.equal(jumps.length,0);
  seeker.address=' $ab$120 ';
  seeker.jumpToCell();
  assert.deepEqual(jumps,[[119,false,1]]);
  assert.deepEqual([seeker.column,seeker.row,seeker.first,seeker.locating,seeker.selected.length],[27,119,25,false,0]);
  for (const [delta, expected] of [[-3,24],[-3,21],[3,24],[3,25]]) {
    seeker.shiftColumns(delta);
    assert.equal(seeker.first, expected);
  }
  seeker.locating=true;
  seeker.address='A1';
  seeker.jumpToCell();
  assert.deepEqual([seeker.column,seeker.row,seeker.first],[0,0,0]);
  view.add();
  assert.equal(draft.pop(), 'x\ny', 'cell value retains embedded newline');
  view.toggle(120);
  view.toggle(119);
  view.toggle(120);
  view.add();
  assert.equal(draft.pop(), JSON.stringify(rows[119]));
  view.workbook = true;
  view.sheetIndex = 0;
  view.sheets = [{formatted:true, displays:{'119:0':'0001'}}];
  view.add();
  assert.deepEqual(JSON.parse(draft.pop()), ['0001','x\ny']);
  view.rawValues = true;
  view.add();
  assert.deepEqual(JSON.parse(draft.pop()), ['q','x\ny']);
  view.alive = false;
  view.add();
  assert.deepEqual(draft, []);
  const annotated = Object.assign(new Selection(), { sheetIndex:0, sheets:[{ merges:[{r:0,c:0,rs:2,cs:2}],
    comments:{'0:0':'note'}, formulas:{}, displays:{} }], row:0, column:0, rows:[['v']] });
  assert.equal(annotated.inspectCell(), 'v\n批注：note\n合并单元格：A1:B2');
  annotated.row = 1;
  assert.equal(annotated.inspectCell(), '合并单元格：A1:B2');
  annotated.row = 0;
  annotated.column = 2;
  assert.equal(annotated.inspectCell(), '');
  const noticePanel = Object.assign(new Selection(), { sheets:[{ unsupported:['images','charts'] }], sheetIndex:0 });
  assert.deepEqual(Array.from(noticePanel.unsupportedCodes()), ['images','charts']);
  assert.equal(tableSelection(rows, [124]), '');
  assert.equal(tableSelection([['a'.repeat(31996)]], [0]).length, 32000);
  assert.equal(tableSelection([['a'.repeat(31991)],['']], [0,1]).length, 32000);
  assert.equal(tableSelection([['a'.repeat(31992)],['']], [0,1]), '');
  assert.equal(tableSelection([['a'.repeat(32000)]], [0]), '');
  assert.deepEqual([0,25,26,27,701,702].map(tableColumn), ['A','Z','AA','AB','ZZ','AAA']);
}
test(parser);
verify(ui, panel);
if (process.argv.includes('--self-test')) {
  assert.throws(() => verify(ui.replace('this.readDocument(path)', ''), panel));
  assert.throws(() => verify(ui, panel.replace('LazyForEach(this.source', '')));
  for (const [needle, bad] of [['quoteEnd >= 0 ? quoteEnd : i', 'i'], ['fatal: true', 'fatal: false'], ['width * (records.length + 1)', 'width'],
      ["if (quoted) {", "if (false) {"], ['a - b','b - a']]) {
    assert.throws(() => test(parser.replace(needle, bad)), assert.AssertionError);
  }
}
console.log('PASS CSV/TSV encodings, multiline values, boundaries, literal cells, ordered selections');
