#!/usr/bin/env node
/** 无 UI 环境，回放 ArkTS 公式布局的真实几何计算和消息块路由。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
const read = path=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
const mobile = name=>read('phone/src/main/ets/mobile/'+name+'.ets');
const md = read('appstate/src/main/ets/model/Markdown.ets');
const MdBlockKind = Object.fromEntries([...md.match(/export enum MdBlockKind \{([^}]+)\}/)[1].matchAll(/(\w+) = '([^']+)'/g)].map(m=>[m[1],m[2]]));
function run(src,exports,context={}) {
  return runInNewContext(stripTypeScriptTypes(src.replace(/^import .*$/gm,'').replaceAll('export ',''))+'\n({'+exports+'})',context);
}
const {parseMarkdown,parseInline}=run(md.slice(md.indexOf('function span(')),'parseMarkdown,parseInline',{MdBlockKind});
const {inlineTexText}=run(mobile('MobileInlineTex'),'inlineTexText');
const {parseTex}=run(mobile('MobileTex'),'parseTex');
const layout=mobile('MobileFormulaLayout'),math=mobile('MobileMarkdownMath');
function verify(drawing, routing) {
  const {texLayout}=run(drawing,'texLayout');
  const {settledMath}=run(routing,'settledMath',{parseTex,inlineTexText,parseInline,MdBlockKind});
  const parse=src=>{const formulas=new Map();const blocks=settledMath(parseMarkdown(src),formulas);return {formulas,blocks};};
  const fraction=String.raw`x = \frac{-b \pm \sqrt{b^2 - 4ac}}{2a}`;
  const summation=String.raw`\sum_{k=1}^{n} k = \frac{n(n+1)}{2}`;
  const answer=['$x^2 + y^2 = 1$','\x60\x60\x60math\n'+fraction+'\n\x60\x60\x60','$$'+summation+'$$'].join('\n\n');
  const {formulas,blocks}=parse(answer);
  assert.equal(formulas.size,2);
  assert.equal(formulas.get(1).source,fraction);
  assert.equal(formulas.get(2).source,summation);
  assert.equal(blocks[0].spans.map(x=>x.text).join(''),'x² + y² = 1');
  assert.equal(blocks[0].text,'$x^2 + y^2 = 1$');
  const mixed=parse('intro\n\\[\na^2+b^2\n\\]\nend');
  assert.equal(mixed.formulas.get(1)?.source,'a^2+b^2');
  assert.equal(mixed.blocks.length,3);
  for (const raw of ['~~~ts\n$$x$$\n~~~','~~~math\nx^2','$$\\undefined{abc}$$','$$ a','\x60$$x$$\x60']) {
    assert.equal(parse(raw).formulas.size,0,raw);
  }
  assert.equal(parse(Array(30).fill('$$x$$').join('\n\n')).formulas.size,16);
  const measure=(s,em)=>s.length*em*.6;
  for (const src of [fraction,summation,'\\frac{a}{b}','\\sqrt{x^2}','a_i^2']){
    const n=parseTex(src);
    const b=texLayout(n,18,measure),large=texLayout(n,26,measure);
    assert.ok(b.width>0&&b.above>0&&b.below>0);
    assert.ok(large.width>b.width);
    for (const p of b.ink){
      assert.ok(p.x>=0&&p.x<=b.width+.01);
      assert.ok(p.y<=b.below+.01&&p.y>=-b.above-.01);
    }
    if(src==='\\frac{a}{b}'){
      const [top,bottom,line]=b.ink;
      assert.equal(top.text,'a');assert.equal(bottom.text,'b');
      assert.ok(top.y<line.y && bottom.y>line.y && line.dx>measure('a',15));
    }
    if(src==='\\sqrt{x^2}')assert.equal(b.ink.filter(p=>!p.text).length,4);
    if(src==='a_i^2'){
      const [a,power,sub]=b.ink;
      assert.ok(power.y<a.y && sub.y>a.y && power.x>=a.x+measure('a',18));
    }
  }
}
const formula=mobile('MobileFormula');
const font=run(formula.slice(0,formula.indexOf('@Component')),'formulaFont',{vp2px:n=>n*3}).formulaFont;
assert.equal(font(16,true),'italic 48.00px serif');
assert.equal(font(18,false),'54.00px serif');
const view=mobile('MarkdownView');
function verifyView(src){
  const methods=['blocksFor','sameBlock','blockKey'].map(name=>{
    const body=src.match(new RegExp('^  private '+name+'\\([\\s\\S]*?^  \\}', 'm'));
    assert.ok(body);return body[0];
  }).join('\n');
  const {settledMath}=run(math,'settledMath',{parseTex,inlineTexText,parseInline,MdBlockKind});
  const {Reader}=run('class Reader {\n'+methods+'\n}','Reader',{parseMarkdown,MdBlockKind,settledMath,parseInline});
  const reader=Object.assign(new Reader(),{parsedText:'',blocks:[],blockVersions:[],textVersion:0,
    streaming:true,bodySize:16,codeSize:14});
  const srcText='**check** $x^2$\n\n$$\\frac{1}{2}$$';
  const raw=reader.blocksFor(srcText);
  assert.equal(reader.formulas,undefined);
  assert.equal(raw[0].spans.at(-1).text.includes('$'),true);
  const keys=raw.map((_,i)=>reader.blockKey(i));
  reader.streaming=false;
  const result=reader.blocksFor(srcText);
  assert.equal(result[0].spans.at(-1).text.trim(),'x²');
  assert.equal(reader.formulas?.get(1)?.source,'\\frac{1}{2}');
  for(let i=0;i<2;i++)assert.notEqual(reader.blockKey(i),keys[i]);
  assert.equal(reader.blocksFor(srcText),result);
  assert.match(src,/copyMobileText\(this\.getUIContext\(\), text\)/);
  reader.blocksFor('ordinary text');
  assert.equal(reader.formulas,undefined);
}
verifyView(view);
verify(layout,math);
if(process.argv.includes('--self-test')){
  for(const [src,key,replace] of [[math,'block.closed &&',''],[math,'formulas.size < 16','false'],
    [layout,'-top.below - em * 0.11','top.below'],[layout,'0.28 * em','-9 * em'],
    [layout,'box.rule(0.87 * em, top, box.width + 0.08 * em, top, em);','']]){
    const mutant=src.replace(key,replace);assert.notEqual(mutant,src);
    assert.throws(()=>verify(src===layout?mutant:layout,src===math?mutant:math),assert.AssertionError,key);
  }
}
console.log('PASS 数学公式分流、源码保留、根号、分数与上下标布局');
