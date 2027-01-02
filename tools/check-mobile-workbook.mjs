#!/usr/bin/env node
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = name => readFileSync(new URL('../phone/src/main/ets/mobile/Mobile' + name + '.ets', import.meta.url), 'utf8');
const format = read('WorkbookFormat');
const code = format + '\n' + read('OfficeArchive') + '\n' + read('Workbook');
const panel = read('TablePreview');

function zip(parts) {
  const body = [], central = [];
  let offset = 0;
  for (const [path, value, method = 8] of parts) {
    const name = Buffer.from(path);
    const input = Buffer.from(value);
    const packed = method === 8 ? deflateRawSync(input) : input;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc32(input), 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(input.length, 22);
    local.writeUInt16LE(name.length, 26);
    const info = Buffer.alloc(46);
    info.writeUInt32LE(0x02014b50);
    local.copy(info, 6, 4, 30);
    info.writeUInt32LE(offset, 42);
    body.push(local, name, packed);
    central.push(info, name);
    offset += local.length + name.length + packed.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(parts.length, 8);
  end.writeUInt16LE(parts.length, 10);
  end.writeUInt32LE(Buffer.concat(central).length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...body,...central,end]);
}

const el = (_name, _attributes = {}, ..._elements) => ({_name, _attributes, _elements});
const text = (name, _text) => el(name, {}, {_text});
const book = el('workbook', {}, el('sheets', {},
  el('sheet', {name:'first', 'r:id':'a'}), el('sheet', {name:'private', state:'hidden'}),
  el('sheet', {name:'second', 'r:id':'b'})));
const links = el('Relationships', {},
  el('Relationship', {Id:'s', Type:'/sharedStrings', Target:'strings.xml'}),
  el('Relationship', {Id:'b', Type:'/worksheet', Target:'/xl/worksheets/b.xml'}),
  el('Relationship', {Id:'a', Type:'/worksheet', Target:'worksheets/a.xml'}));
const strings = el('sst', {}, el('si', {}, el('r', {}, text('t', '01')), el('r', {}, text('t', '23'))));
const sheets = (r = '1') => el('worksheet', {}, el('sheetData', {}, el('row', { r },
  el('c', { r:'A'+r, t:'s' }, text('v', '0')),
  el('c', { r:'C'+r }, text('f','2*2'), text('v','55')),
  el('c', { r:'D'+r }, text('f','1+1'), text('v','')))));
const fixture = [
  ['xl/workbook.xml','book'], ['xl/_rels/workbook.xml.rels','links'], ['xl/strings.xml','strings',0],
  ['xl/worksheets/a.xml','sheet'], ['xl/worksheets/b.xml','sheetB']
];
function run(source, changes = {}) {
  const tree = {book,links,strings,sheet:sheets(),sheetB:sheets('2'),...changes};
  const ts = source.replace(/^import .*$/gm, '').replaceAll('export ','');
  return runInNewContext(stripTypeScriptTypes(ts)+'\nreadWorkbook', {
    getString: (o,k) => o?.[k], getArray: (o,k) => o?.[k], getRecord: (o,k) => o?.[k],
    taskpool: { Task: { isCanceled: () => false } },
    util: {TextDecoder: {create: enc => ({decodeToString: b => new TextDecoder(enc).decode(b)})}},
    xml: {ConvertXML: class { fastConvertToJSObject(key) { return el('root', {}, tree[key]); } }},
    zlib: {
      ReturnStatus: {OK:0,STREAM_END:1}, CompressFlushMode: {FINISH:4},
      createChecksumSync: () => ({crc32: (_, data) => crc32(new Uint8Array(data))}),
      createZipSync: () => ({
        inflateInit2: (_, bits) => bits === -15 ? 0 : -1,
        inflate(stream) {
          const value = inflateRawSync(new Uint8Array(stream.nextIn));
          new Uint8Array(stream.nextOut).set(value);
          this.counts = { totalOut: value.length, totalIn: stream.nextIn.byteLength };
          return 1;
        },
        getZStream() { return this.counts; },
        inflateEnd() {}
      })
    }
  });
}
async function verify(source) {
  const parse = run(source);
  assert.ok(!source.includes('console.'));
  assert.ok(read('Delimited').includes('return await readWorkbook(bytes);'));
  const bytes = zip(fixture);
  const decoded = structuredClone(await parse(bytes));
  assert.ok(Array.isArray(decoded));
  assert.deepEqual(decoded.map(s => s.name), ['first','second']);
  assert.deepEqual(decoded[0].rows, [['0123','','55','=1+1']]);
  assert.equal(decoded[0].missing, 1);
  assert.equal(decoded[0].formulas['0:2'], '=2*2');
  assert.deepEqual(decoded[1].rows[0], ['','','','']);
  assert.equal(await run(source, {sheet:sheets('70000')})(bytes), 'bookLimit');
  const styledLinks = structuredClone(links);
  styledLinks._elements.push(el('Relationship',{Id:'styles',Type:'/styles',Target:'styles.xml'}));
  const styles = el('styleSheet',{},
    el('numFmts',{}, el('numFmt',{numFmtId:'164',formatCode:'000000'})),
    el('cellXfs',{}, ...['0','164','14','10','4'].map(numFmtId => el('xf',{numFmtId}))));
  const styled = el('worksheet',{},el('sheetData',{},el('row',{r:'1'},
    el('c',{r:'A1',s:'1'},text('v','42')),
    el('c',{r:'B1',s:'2'},text('v','46023')),
    el('c',{r:'C1',s:'3'},text('f','1/8'),text('v','0.125')),
    el('c',{r:'D1',s:'4'},text('v','1234.567')),
    el('c',{r:'E1',s:'1',t:'s'},text('v','0')))));
  const styleBytes = zip([...fixture,['xl/styles.xml','styles']]);
  const styleParts = { links:styledLinks, styles, sheet:styled };
  const [first] = structuredClone(await run(source,styleParts)(styleBytes));
  assert.deepEqual(first.rows[0], ['42','46023','0.125','1234.567','0123']);
  assert.equal(first.formatted,true);
  assert.deepEqual(first.displays, {'0:0':'000042','0:1':'1/1/26','0:2':'12.50%','0:3':'1,234.57'});
  assert.equal(first.formulas['0:2'], '=1/8');
  const offsetBook = structuredClone(book);
  offsetBook._elements.push(el('workbookPr',{date1904:'1'}));
  const [offset] = await run(source,{...styleParts,book:offsetBook})(styleBytes);
  assert.equal(offset.displays['0:1'],'1/2/30');
  const hiddenSheet = el('worksheet', {},
    el('cols', {},
      el('col', { min:'2', max:'2', hidden:'true' }),
      el('col', { min:'4', max:'6', hidden:'1' }),
      el('col', { min:'7', max:'7', hidden:'0' })),
    el('sheetData', {},
      el('row', { r:'1' },
        el('c', { r:'A1' }, text('v','10')),
        el('c', { r:'B1', t:'s', s:'1' }, text('v','0')),
        el('c', { r:'C1' }, text('f','1+1'), text('v','2')),
        el('c', { r:'D1', s:'1' }, text('f','2*2'), text('v','55')),
        el('c', { r:'G1' }, text('v','7'))),
      el('row', { r:'2', hidden:'1' },
        el('c', { r:'A2', s:'1' }, text('f','A1'), text('v',''))),
      el('row', { r:'3', hidden:'true' },
        el('c', { r:'C3', t:'s' }, text('v','0')))));
  const [hidden] = structuredClone(await run(source, { links: styledLinks, styles, sheet: hiddenSheet })(styleBytes));
  assert.equal(hidden.skippedHidden, true);
  assert.deepEqual(hidden.rows, [
    ['10','','2','','','','7'], ['','','','','','',''], ['','','','','','','']]);
  assert.equal(hidden.missing, 0);
  assert.deepEqual(hidden.formulas, {'0:2':'=1+1'});
  assert.deepEqual(hidden.displays, {});
  assert.equal(hidden.formatted, false);
  const idleSheet = el('worksheet', {},
    el('cols', {}, el('col', { min:'2', max:'3', hidden:'1' })),
    el('sheetData', {},
      el('row', { r:'1', hidden:'1' }),
      el('row', { r:'2' }, el('c', { r:'A2' }, text('v','5')))));
  const [idle] = structuredClone(await run(source, { sheet: idleSheet })(bytes));
  assert.equal(idle.skippedHidden, false);
  assert.deepEqual(idle.rows, [[''], ['5']]);
  const mergeSheet = el('worksheet', {},
    el('sheetData', {}, el('row', { r:'1' },
      el('c', { r:'A1' }, text('v','merged')),
      el('c', { r:'C1' }, text('v','7')))),
    el('mergeCells', {}, el('mergeCell', { ref:'A1:B2' })),
    el('conditionalFormatting', { sqref:'C1' }, el('cfRule', { type:'cellIs' })));
  const commentRels = el('Relationships', {},
    el('Relationship', { Id:'c1', Type:'/comments', Target:'../comments1.xml' }));
  const comments = el('comments', {},
    el('comment', { ref:'A1' }, el('text', {}, text('t','批注内容'))),
    el('comment', { ref:'C1' }, el('text', {}, text('t','第二条'))));
  const extraZip = zip([...fixture,
    ['xl/comments1.xml','comments'], ['xl/worksheets/_rels/a.xml.rels','commentRels'],
    ['xl/media/image1.png','media',0], ['xl/charts/chart1.xml','chart',0],
    ['xl/drawings/drawing1.xml','drawing',0]]);
  const [annotated] = structuredClone(await run(source, { sheet: mergeSheet, comments, commentRels })(extraZip));
  assert.deepEqual(annotated.merges, [{ r:0, c:0, rs:2, cs:2 }]);
  assert.deepEqual(annotated.comments, { '0:0':'批注内容', '0:2':'第二条' });
  assert.deepEqual(annotated.unsupported.slice().sort(), ['charts','conditionalFormatting','images','shapes']);
  const invalidMerges = [
    [el('mergeCells', {}, el('mergeCell', { ref:'A1:B2:C3' })), 'invalid'],
    [el('mergeCells', {}, el('mergeCell', { ref:'B2:A1' })), 'bookLimit'],
    [el('mergeCells', {}, el('mergeCell', { ref:'A1:XFD1048576' })), 'bookLimit']
  ];
  for (const [mergeCells, expected] of invalidMerges) {
    const invalidSheet = el('worksheet', {}, el('sheetData', {},
      el('row', { r:'1' }, el('c', { r:'A1' }, text('v','1')))), mergeCells);
    assert.equal(await run(source, { sheet: invalidSheet })(bytes), expected, JSON.stringify(mergeCells));
  }
  const externalComments = structuredClone(commentRels);
  externalComments._elements[0]._attributes.TargetMode = 'External';
  const [plain] = await run(source, { sheet: mergeSheet, comments, commentRels: externalComments })(extraZip);
  assert.equal(plain.comments, undefined, 'external comments are not loaded');
  for (const [min, max, expected] of [
    ['1','16385','bookLimit'], ['0','1','bookLimit'], ['3','1','bookLimit'],
    ['99999999999999999999','99999999999999999999','bookLimit'],
    ['x','2','invalid'], ['2','','invalid']
  ]) {
    const rangeSheet = el('worksheet', {},
      el('cols', {}, el('col', { min, max, hidden:'1' })),
      el('sheetData', {}, el('row', { r:'1' }, el('c', { r:'A1' }, text('v','1')))));
    assert.equal(await run(source, { sheet: rangeSheet })(bytes), expected, min + ':' + max);
  }
  const many = { _name:'cols', _attributes:{}, _elements: [] };
  for (let i = 0; i < 16385; i++) { many._elements.push(el('col', { min:'1', max:'1', hidden:'0' })); }
  const crowd = el('worksheet', {}, many, el('sheetData', {}, el('row', { r:'1' }, el('c', { r:'A1' }, text('v','1')))));
  assert.equal(await run(source, { sheet: crowd })(bytes), 'bookLimit');
  const badHidden = el('worksheet', {}, el('sheetData', {},
    el('row', { r:'1', hidden:'1' }, el('c', { r:'B2' }, text('v','1')))));
  assert.equal(await run(source, { sheet: badHidden })(bytes), 'invalid');
  const external = structuredClone(links);
  external._elements[1]._attributes.TargetMode = 'External';
  assert.equal(await run(source,{links:external})(bytes),'invalid');
  for (const bad of [bytes.subarray(0, -2), zip([...fixture,['XL/WORKBOOK.XML','book']]),
    zip([...fixture,['../out.xml','bad']]), zip([['xl/workbook.xml','<!DOCTYPE bad>'],...fixture.slice(1)])]) {
    assert.equal(await parse(bad), 'invalid');
  }
  const altered = Buffer.from(bytes);
  altered[altered.indexOf(Buffer.from('PK\x01\x02')) + 16] ^= 1;
  assert.equal(await parse(altered),'invalid');
}
function switchSheets(ui) {
  const methods = ui.slice(ui.indexOf('  private populate('), ui.indexOf('  private toggle('));
  const Panel = runInNewContext(stripTypeScriptTypes('class Panel {\n'+methods+'\n}\nPanel'),{Edge:{Top:0}});
  const p = Object.assign(new Panel(),{alive:true,selected:[1],first:3,column:1,row:1, phase:'ready',
    sheets:[{rows:[['a']]},{rows:[['b']]}],source:{setData(){}},list:{scrollEdge(){}}});
  p.showSheet(1);
  assert.equal(p.selected.length,0);
  assert.equal(p.row,-1);
  assert.equal(p.first,0);
  assert.equal(p.rows[0][0],'b');
}
function checkFormats(text) {
  const render = runInNewContext(stripTypeScriptTypes(text.replaceAll('export ','')) + '\nworkbookDisplay');
  for (const [raw, fmt, expected, epoch = false] of [
    ['60','yyyy-mm-dd','1900-02-29'], ['61','yyyy-mm-dd','1900-03-01'],
    ['0','yyyy-mm-dd','1904-01-01',true], ['1','yyyy-mm-dd','1900-01-01'],
    ['46023.75','yyyy-mm-dd hh:mm:ss','2026-01-01 18:00:00'],
    ['46023.5','yyyy"年"m"月"d"日"','2026年1月1日'],
    ['0.75','h:mm AM/PM','6:00 PM'], ['1.5','[h]:mm:ss','36:00:00'],
    ['0','00000','00000'],['-42','0000','-0042'],['1.005','0.00','1.01'],
    ['99.999','0.00','100.00'],['0.00005','0.00%','0.01%'],
    ['1234.567','¥#,##0.00','¥1,234.57'],['-1234.5','0.00;[Red](#,##0.00)','(1,234.50)'],
    ['1.20','0.0##','1.2'],['10240','0.00E+00','1.02E+04'],
    ['0.025','0.0E+00','2.5E-02'], ['1e-3','0.0%','0.1%'],
    ['1234567890123456789','0000','1234567890123456789'],
    ['123','[>1]0.0','123'],['42','0" kg"','42'],['#N/A','0.00','#N/A'],
    ['0.002','General','0.002'],['0042','@','0042']
  ]) assert.equal(render(raw, fmt, epoch),expected,raw+' '+fmt);
}
checkFormats(format);
await verify(code);
switchSheets(panel);
if (process.argv.includes('--self-test')) {
  assert.throws(()=>checkFormats(format.replace("days === 60 ? 29", "days === 60 ? 28")),assert.AssertionError);
  await assert.rejects(verify(code.replace('if (shown !== value)', 'if (false)')), assert.AssertionError);
  await assert.rejects(verify(code.replace('state && state !==', 'false && state !==')), assert.AssertionError);
  await assert.rejects(verify(code.replace('!== part.crc', '< 0')), assert.AssertionError);
  await assert.rejects(verify(code.replace("if (total > 16384)", "if (false)")), assert.AssertionError);
  await assert.rejects(verify(code.replace("if (rowHidden || hiddenColumn(columns, col))", "if (rowHidden)")), assert.AssertionError);
  await assert.rejects(verify(code.replace("const rowHidden = isHiddenFlag(attribute(row, 'hidden'));", "const rowHidden = false;")), assert.AssertionError);
  await assert.rejects(verify(code.replace("return value === '1' || value === 'true';", "return false;")), assert.AssertionError);
  await assert.rejects(verify(code.replace("skippedHidden = true;", "skippedHidden = false;")), assert.AssertionError);
  await assert.rejects(verify(code.replace("max > 16384 ||", "false ||")), assert.AssertionError);
  assert.throws(() => switchSheets(panel.replace('this.selected = [];','')), assert.AssertionError);
}
console.log('PASS workbook archive, relationships, sparse rows, formula cache, limits and sheet selection');
