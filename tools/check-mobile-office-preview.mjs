#!/usr/bin/env node
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
const read = name => readFileSync(new URL('../phone/src/main/ets/mobile/Mobile' + name + '.ets', import.meta.url), 'utf8');
const logic = read('OfficeText');
const panel = read('OfficePreview');
const shell = read('Shell');
const workspace = read('Workspace');
const node = (_name, _attributes = {}, ..._elements) => ({_name,_attributes,_elements});
const span = text => node('w:r',{},node('w:t',{}, {_text:text}));
const p = text => node('w:p',{},span(text));
const cells = (...cols) => node('w:tr',{},...cols.map(col => node('w:tc',{},p(col))));
const word = node('w:document',{},node('w:body',{},
  node('w:p',{}, node('w:pPr',{},node('w:pStyle',{'w:val':'1'})),span('Header')),
  node('w:p',{},span('Hello'),node('w:hyperlink',{},span(' world')),
    node('w:del',{},span('deleted')),node('w:r',{},node('w:rPr',{},node('w:vanish')),node('w:t',{}, {_text:'hidden'}))),
  node('w:sdt',{},node('w:sdtContent',{},p('new'))),
  node('w:tbl',{},cells('a','','c'),cells('x','y','z'))));
const styles = node('w:styles',{},node('w:style',{'w:styleId':'1'},node('w:name',{'w:val':'heading 1'})));
const slide = (label, show='1') => node('p:sld',{show},node('p:cSld',{},node('p:spTree',{},
  node('p:sp',{},node('p:nvSpPr',{},node('p:nvPr',{},node('p:ph',{type:'title'}))),
    node('p:txBody',{},p(label))),
  node('p:grpSp',{},node('p:sp',{},node('p:txBody',{},p('group')))),
  node('p:graphicFrame',{},node('a:graphic',{},node('a:graphicData',{},node('a:tbl',{},cells('a','b'))))))));
const rel = id => node('Relationship',{Id:id,Target:'slides/'+id+'.xml',Type:'internal/slide'});
const presentation = node('p:presentation',{},node('p:sldIdLst',{},
  ...['three','two','one'].map(id => node('p:sldId',{id:'123','r:id':id}))));
const files = {
  'word/document.xml':word, 'word/styles.xml':styles, 'ppt/presentation.xml':presentation,
  'ppt/_rels/presentation.xml.rels':node('Relationships',{},rel('one'),rel('two'),rel('three')),
  'ppt/slides/one.xml':slide('first'), 'ppt/slides/two.xml':slide('hidden','0'), 'ppt/slides/three.xml':slide('third')
};
async function verify(code) {
  const helpers = read('OfficeArchive').split('export function localName')[1];
  const joined = 'function localName'+helpers+'\n'+code;
  const ts = joined.replace(/^import .*$/gm,'').replaceAll('export ','');
  let parts = structuredClone(files);
  const {officeBlocks, selectedOfficeText} = runInNewContext(stripTypeScriptTypes(ts)+'\n({officeBlocks,selectedOfficeText})',{
    OfficeArchive: class {
      has(key) { return Object.hasOwn(parts,key); }
      async part(key) { assert.ok(Object.hasOwn(parts,key)); return parts[key]; }
    },
    taskpool:{Task:{isCanceled:()=>false}},
    getArray:(v,k)=>v?.[k],getString:(v,k)=>v?.[k],getRecord:(v,k)=>v?.[k]
  });
  const blocks = structuredClone(await officeBlocks(null,false));
  assert.equal(blocks[0].kind,'heading');
  assert.deepEqual(blocks[3].columns,['a','','c']);
  assert.equal(blocks[1].text,'Hello world');
  assert.equal(selectedOfficeText(blocks,[4,1,3]), 'Hello world\n\na\t\tc\nx\ty\tz');
  assert.equal(selectedOfficeText(blocks,[2]),'new');
  assert.equal(selectedOfficeText(blocks,[100]),'');
  assert.equal(selectedOfficeText([{text:'a'.repeat(32001),title:''}],[0]),'');
  const deck = structuredClone(await officeBlocks(null,true));
  assert.deepEqual(deck.map(x=>x.number),[1,3]);
  assert.equal(selectedOfficeText(deck,[1,0]),'third\ngroup\na\tb\n\nfirst\ngroup\na\tb');
  for (const patch of [{TargetMode:'External'}, {Target:'../outside.xml'}, {Target:'https://example.invalid'}]) {
    parts=structuredClone(files);
    Object.assign(parts['ppt/_rels/presentation.xml.rels']._elements[0]._attributes,patch);
    assert.equal(await officeBlocks(null,true),'failed');
  }
}
async function verifyExtraction(view) {
  const text = logic.slice(logic.indexOf('export function blockText('));
  const body = view.slice(view.indexOf('function allOfficeText('), view.indexOf('@Concurrent\nfunction officeSearchLines'));
  const ts = (text + '\n' + body).replaceAll('export ', '');
  let blocks = [{title:'',text:'A'}, {title:'',text:''}, {title:'B',text:'C'}];
  const calls = [];
  const extract = runInNewContext(stripTypeScriptTypes(ts)+'\ndraftOfficeText', {
    Uint8Array, loadOffice: () => {}, taskpool: {
      Task: class {
        constructor(_fn, bytes, slides, legacy) {
          calls.push([slides,legacy]);
          structuredClone(bytes, {transfer:[bytes.buffer]});
        }
      },
      execute: async () => blocks
    }
  });
  const original = Uint8Array.of(1,2,3);
  for (const ext of ['doc','PPT','DoCx','pptx']) {
    assert.equal(await extract(original,'sample.'+ext),'A\n\nB\nC');
    assert.equal(original.length,3);
  }
  assert.deepEqual(calls,[[false,true],[true,true],[false,false],[true,false]]);
  assert.equal(await extract(original,'sample.doc.exe'),'');
  assert.equal(await extract(new Uint8Array(16777217),'large.doc'),'');
  assert.equal(calls.length,4);
  for (blocks of [[], 'failed', 'limit', [{text:'x'.repeat(32001)}]]) {
    assert.equal(await extract(original,'a.doc'),'');
  }
}
function wiring(view) {
  const part = workspace.split('MobileOfficePreview({')[1].split('MobilePdfPreview({')[0];
  assert.ok(part.includes('this.draftWriter(path)') && part.includes('this.readDocument(path)'));
  assert.ok(shell.includes('xlsx?|docx?|pptx?'));
  assert.ok(part.includes('legacy: /\\.(doc|ppt)$/i.test(this.page.name)'));
  assert.ok(part.includes('slides: /\\.pptx?$/i.test(this.page.name)'));
  assert.ok(view.includes('new taskpool.Task(loadOffice, data, this.slides, this.legacy)'));
  for (const token of ['return await officeBlocks','taskpool.cancel','this.alive','LazyForEach(this.source',
    'maskedDisplay(block.text)','ForEach(block.columns','maskedDisplay(value)','this.insert(text)','actionButtonMaterial(accentTint())']) assert.ok(view.includes(token));
  assert.doesNotMatch(view,/sendDraft|openLink|console\.|hilog/);
}
wiring(panel);
await verifyExtraction(panel);
await verify(logic);
if (process.argv.includes('--self-test')) {
  await assert.rejects(verifyExtraction(panel.replace('new Uint8Array(data)', 'data')),assert.AssertionError);
  assert.throws(()=>wiring(panel.replace('this.insert(text)','')));
  for (const [a,b] of [["attribute(rel, 'TargetMode') === 'External'",'false'], ['a - b','b - a'],
    ["['0','false'].includes(attribute(source, 'show'))",'false']]) {
    await assert.rejects(verify(logic.replace(a,b)),assert.AssertionError);
  }
}
console.log('PASS Office preview, Word structure, slide order, relationship scope and draft selection');
