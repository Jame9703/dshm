#!/usr/bin/env node
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = name => readFileSync(new URL('../phone/src/main/ets/mobile/Mobile' + name + '.ets', import.meta.url), 'utf8');
const code = read('Workbook');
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
await verify(code);
switchSheets(panel);
if (process.argv.includes('--self-test')) {
  await assert.rejects(verify(code.replace('state && state !==', 'false && state !==')), assert.AssertionError);
  await assert.rejects(verify(code.replace('!== part.crc', '< 0')), assert.AssertionError);
  assert.throws(() => switchSheets(panel.replace('this.selected = [];','')), assert.AssertionError);
}
console.log('PASS workbook archive, relationships, sparse rows, formula cache, limits and sheet selection');
