#!/usr/bin/env node
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = name => readFileSync(new URL('../phone/src/main/ets/mobile/' + name + '.ets', import.meta.url), 'utf8');
const source = read('MobileMarkdownFootnotes');
const view = read('MarkdownView');
function verify(code, ui) {
  const render = runInNewContext(stripTypeScriptTypes(code.replaceAll('export ',''))+'\nrenderMobileFootnotes');
  assert.match(ui, /parseMarkdown\(!this\.streaming && text\.includes\('\[\^'\) \? renderMobileFootnotes\(text\) : text\)/);
  const ticks = '\x60\x60\x60';
  const table = '|Name|Count|\n|---|---:|\n|Oak|123|\n|Elm|456|';
  const python = ticks+'python\nprint("[^b]")\n'+ticks;
  const body = 'Garden[^b] and lake[^a]. Garden again[^b].\n\n'+table+'\n\n'+python;
  const notes = '\n\n[^a]: Lake notes\n[^b]: Garden notes';
  assert.equal(render(body+notes),'Garden¹ and lake². Garden again¹.\n\n'+table+'\n\n'+python+
    '\n\n1. Garden notes ↵ ↵²\n2. Lake notes ↵');
  const nested = ticks+'\x60Markdown title=test\nIntro\n'+python+'\nEnd[^a]\n'+ticks+'\x60';
  assert.equal(render(nested+'\n\nOutside[^a]'+notes),nested+'\n\nOutside¹\n\n1. Lake notes ↵');
  assert.equal(render('Code \x60[^w]\x60 and real[^w].\n\n[^w]: Tree count is 2.'),
    'Code \x60[^w]\x60 and real¹.\n\n1. Tree count is 2. ↵');
  const keep = ['\\[^a]', '![image[^a]](a.png)', '[x](https://example.org/a(b)[^a])',
    '\x60\x60 a \x60 [^a] \x60\x60','[^missing]','[^a](url)'].join(' ');
  assert.equal(render(keep+' use[^A]'+notes),keep+' use¹\n\n1. Lake notes ↵');
  assert.equal(render('中文[^注][^B]\r\n\r\n[^注]: 说明\r\n    续行[^b]\r\n[^b]: 示例'),
    '中文¹²\n\n1. 说明\n续行² ↵\n2. 示例 ↵ ↵²');
  assert.equal(render('A[^a]\n\n[^a]: B[^b]\n[^b]: A[^a]'),'A¹\n\n1. B² ↵ ↵²\n2. A¹ ↵');
  assert.equal(render('~~~\n[^a]: not a definition\n~~~\n\nA[^a]'),'~~~\n[^a]: not a definition\n~~~\n\nA[^a]');
  assert.equal(render('    A[^a]\n\nB[^a]'+notes),'    A[^a]\n\nB¹\n\n1. Lake notes ↵');
  assert.equal(render('A[^b]'+notes+'\n[^b]: second'),'A¹\n\n1. Garden notes ↵');
  for (const input of ['no notes', 'A[^a]', 'A[^a]'+notes+'\n~~~js\nx', 'A[^a]'.repeat(2049)+notes,
    'A[^a]'+' '.repeat(262144)+notes]) assert.equal(render(input),input);
}
verify(source,view);
if(process.argv.includes('--self-test')){
  for(const [before,after] of [['const key = id.toLowerCase()', 'const key = id'],
    ['if (ticks) { continue; }',''],['REFERENCE_LIMIT: number = 2048','REFERENCE_LIMIT: number = 3000']]){
    assert.throws(()=>verify(source.replace(before,after),view),assert.AssertionError);
  }
  assert.throws(()=>verify(source,view.replace('!this.streaming && text.includes','text.includes')),assert.AssertionError);
}
console.log('PASS Markdown footnotes: repeated, nested, order, safety, streaming boundary and limits');
