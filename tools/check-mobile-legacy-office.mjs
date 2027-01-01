#!/usr/bin/env node
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

function compile(name, method, dependencies = {}) {
  const source = readFileSync(new URL('../phone/src/main/ets/mobile/Mobile' + name + '.ets', import.meta.url), 'utf8')
    .replace(/^import .*$/gm, '').replaceAll('export ', '');
  return runInNewContext(stripTypeScriptTypes(source) + '\n' + method, { ...dependencies });
}
const compoundStream = compile('Compound', 'compoundStream');
const deps = { compoundStream, taskpool: { Task: { isCanceled: () => false } } };
const word = compile('LegacyWord', 'legacyWordBlocks', deps);
const slides = compile('LegacySlides', 'legacySlideBlocks', deps);

// Two regular root streams. No external documents, native dependencies or filesystem access in the reader.
function file(first, second) {
  const bytes = Buffer.alloc(19 * 512);
  Buffer.from('d0cf11e0a1b11ae1', 'hex').copy(bytes);
  for (const [p,v] of [[26,3],[28,65534],[30,9],[32,6]]) bytes.writeUInt16LE(v,p);
  for (const [p,v] of [[44,1],[48,1],[56,4096],[60,-2],[68,-2]]) bytes.writeInt32LE(v,p);
  bytes.fill(255,80,1024);
  for (let i=0;i<18;i++) bytes.writeInt32LE(i===0 ? -3 : i%8===1 ? -2 : i+1,512+i*4);
  for (const [i,name] of ['Root Entry',first,second].entries()) {
    const p=1024+128*i;
    bytes.write(name,p,'utf16le');
    bytes.writeUInt16LE(name.length*2+2,p+64);
    bytes[p+66]=i ? 2 : 5;
    bytes.fill(255,p+68,p+80);
    if (i<2) bytes.writeUInt32LE(i+1,p+(i===0 ? 76 : 72));
    if (i) {
      bytes.writeUInt32LE(i===1 ? 2 : 10,p+116);
      bytes.writeUInt32LE(4096,p+120);
    }
  }
  return [bytes,bytes.subarray(1536,5632),bytes.subarray(5632)];
}
function doc() {
  const [bytes,w,t]=file('WordDocument','1Table');
  const raw='正文\r\x13CODE\x14结果\x15\r';
  for (const [p,v] of [[0,0xa5ec],[2,0xc1],[10,512],[32,14],[62,22],[152,93]]) w.writeUInt16LE(v,p);
  w.writeUInt32LE(raw.length,76);
  w.writeUInt32LE(21,422);
  w.write(raw+'私有页脚',1024,'utf16le');
  t[0]=2;
  t.writeUInt32LE(16,1);
  t.writeUInt32LE(raw.length+4,9);
  t.writeUInt32LE(1024,15);
  return bytes;
}
const u32 = n => { const b=Buffer.alloc(4); b.writeUInt32LE(n); return b; };
function record(type, body, flags=0) {
  return Buffer.concat([u32(type*65536+flags),u32(body.length),body]);
}
function deck(outline) {
  const [bytes,user,ppt]=file('Current User','PowerPoint Document');
  record(4086,Buffer.concat([u32(20),u32(0xe391c05f),u32(2800),Buffer.alloc(8)])).copy(user);
  const text = s => Buffer.concat([record(3999,u32(4)),record(4000,Buffer.from(s,'utf16le'))]);
  const ref = n => record(1011,Buffer.concat([u32(n),u32(0),u32(outline ? 1 : 0),u32(257+n),u32(0)]));
  const ids = Buffer.concat([ref(3),...(outline ? [text('大纲')] : []),ref(2)]);
  record(1000,record(4080,ids,15),15).copy(ppt);
  for (const i of [1,2]) {
    const box = outline && i===2 ? record(3998,u32(0)) : text(i===1 ? '隐藏' : '内嵌');
    const drawing=record(1036,record(0xf004,record(0xf00d,box,15),15),15);
    const show = Buffer.alloc(16);
    if (i===1) show[10]=4;
    record(1006,Buffer.concat([drawing,record(1017,show)]),15).copy(ppt,512*i);
  }
  record(6002,Buffer.concat([u32(3*1048576+1),u32(0),u32(512),u32(1024)])).copy(ppt,2400);
  const edit=Buffer.alloc(28);
  edit[7]=3;
  edit.writeUInt32LE(2400,12);
  edit.writeUInt32LE(1,16);
  record(4085,edit).copy(ppt,2800);
  return bytes;
}
const u16 = n => { const b=Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const shapeText = s => Buffer.concat([record(3999,u32(4)),record(4000,Buffer.from(s,'utf16le'))]);
const outlineRef = n => record(3998,u32(n));
const hiddenProps = () => record(0xf00b,Buffer.concat([u16(0x03bf),u32(0x00020002)]),16);
const clientBox = (...inner) => record(0xf00d,Buffer.concat(inner),15);
const sp = (children, hidden=false) => record(0xf004, hidden ? Buffer.concat([hiddenProps(),...children]) : Buffer.concat(children),15);
const spgr = (...children) => record(0xf003,Buffer.concat(children),15);
// Synthetic decks that isolate outline-index extraction for hidden shapes, hidden groups and nested groups.
function shapeDeck(specs) {
  const [bytes,user,ppt]=file('Current User','PowerPoint Document');
  record(4086,Buffer.concat([u32(20),u32(0xe391c05f),u32(2800),Buffer.alloc(8)])).copy(user);
  const ids=[];
  specs.forEach((spec,i)=> {
    ids.push(record(1011,Buffer.concat([u32(i+2),u32(0),u32(spec.outline ? 1 : 0),u32(259+i),u32(0)])));
    if (spec.outline) ids.push(shapeText(spec.outline));
  });
  record(1000,record(4080,Buffer.concat(ids),15),15).copy(ppt);
  const offsets=[0];
  specs.forEach((spec,i)=> {
    const body=[record(1036,Buffer.concat(spec.shapes),15)];
    if (spec.hidden) { const show=Buffer.alloc(16); show[10]=4; body.push(record(1017,show)); }
    record(1006,Buffer.concat(body),15).copy(ppt,512*(i+1));
    offsets.push(512*(i+1));
  });
  record(6002,Buffer.concat([u32(offsets.length*1048576+1),...offsets.map(o=>u32(o))])).copy(ppt,2400);
  const edit=Buffer.alloc(28);
  edit[7]=3;
  edit.writeUInt32LE(2400,12);
  edit.writeUInt32LE(1,16);
  record(4085,edit).copy(ppt,2800);
  return bytes;
}
function verifyShapeOutlines(readSlides) {
  const read = specs => Array.from(readSlides(shapeDeck(specs)),x=>[x.number,x.title,x.text]);
  // Counterexample: hidden shape with only an outline reference must not expose outline text when no visible inline text exists.
  assert.deepEqual(read([{outline:'隐藏形状大纲',shapes:[sp([clientBox(outlineRef(0))],true)]}]),[[1,'','']]);
  // Control: visible shape keeps normal outline extraction.
  assert.deepEqual(read([{outline:'可见形状大纲',shapes:[sp([clientBox(outlineRef(0))],false)]}]),[[1,'','可见形状大纲']]);
  // Hidden slide with outline-only shape stays hidden.
  assert.deepEqual(read([{outline:'隐藏幻灯片大纲',hidden:true,shapes:[sp([clientBox(outlineRef(0))],false)]}]),[]);
  // Counterexample: hidden group hides inline children and outline references in nested groups.
  assert.deepEqual(read([{outline:'隐藏组大纲',shapes:[spgr(
    sp([],true),
    sp([clientBox(shapeText('组内内联'))],false),
    spgr(sp([],false),sp([clientBox(outlineRef(0))],false))
  )]}]),[[1,'','']]);
  // Counterexample: hidden child inside a visible group does not leak outline; visible sibling text remains.
  assert.deepEqual(read([{outline:'隐藏子形状大纲',shapes:[spgr(
    sp([],false),
    sp([clientBox(outlineRef(0))],true),
    sp([clientBox(shapeText('可见子形状'))],false)
  )]}]),[[1,'','可见子形状']]);
  // Control: visible group and nested group keep normal outline extraction.
  assert.deepEqual(read([{outline:'嵌套组大纲',shapes:[spgr(
    sp([],false),
    spgr(sp([],false),sp([clientBox(outlineRef(0))],false))
  )]}]),[[1,'','嵌套组大纲']]);
}
function verify(readWord,readSlides) {
  assert.deepEqual(Array.from(readWord(doc()),x=>x.text),['正文','结果']);
  for (const outline of [false,true]) {
    assert.deepEqual(Array.from(readSlides(deck(outline)),x=>[x.number,x.text]),[[1,outline?'大纲':'内嵌']]);
  }
  verifyShapeOutlines(readSlides);
  const locked=doc();
  locked[1536+11]|=1;
  assert.throws(()=>readWord(locked));
  const encrypted=deck(false);
  encrypted.writeUInt32LE(0xf3d1c4df,1536+12);
  assert.throws(()=>readSlides(encrypted));
  const loop=deck(false);
  loop.writeUInt32LE(2800,5632+2800+16);
  assert.throws(()=>readSlides(loop));
  assert.throws(()=>readWord(deck(false)));
  assert.throws(()=>readSlides(doc()));
  assert.throws(()=>readWord(doc().subarray(0,512)));
  assert.throws(()=>compoundStream(doc(),'VBA'));
  assert.throws(()=>compoundStream(doc(),'Workbook'));
}
verify(word,slides);
if (process.argv.includes('--self-test')) {
  assert.throws(()=>verify(()=>[],slides),assert.AssertionError);
  assert.throws(()=>verify(word,()=>slides(deck(false))),assert.AssertionError);
}
console.log('PASS DOC and PPT compound text, main story, outlines, hidden slides, encryption and invalid input');
