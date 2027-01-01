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
import { doc, deck, shapeDeck, u16, u32, record, shapeText, outlineRef, hiddenProps, clientBox, sp, spgr } from './lib/legacy-office-samples.mjs';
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
