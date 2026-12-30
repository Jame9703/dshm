#!/usr/bin/env node
import assert from 'node:assert/strict';
import { stripTypeScriptTypes } from 'node:module';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const read = name => readFileSync(new URL('../phone/src/main/ets/mobile/'+name+'.ets', import.meta.url),'utf8').replaceAll('\r','');
const module = read('MobileLongCodeText');
const renderer = read('MarkdownView');
const lexer = read('MobileCodeSyntax').replaceAll('export ','');
const syntax = runInNewContext(stripTypeScriptTypes(lexer)+'\n({codeHint,codeRuns,longCodeRuns})');
const sample = Array.from({length:64},(_,i)=>'a'+String(i+1).padStart(2,'0')+' = '+(i+1)+' + '+(i+1)+' # pine').join('\n');
const block = {lang:'python',text:sample,closed:true};

async function verify(src) {
  const queue=[], applied=[], canceled=[];
  const taskpool = {
    Task: class { constructor(fn,...args){this.run=()=>fn(...args)} },
    execute: job=>new Promise(resolve=>queue.push(()=>resolve(job.run()))),
    cancel: job=>canceled.push(job)
  };
  const code = src.slice(0,src.indexOf('  build() {')).replace(/^import .*$/gm,'')
    .replaceAll('export ','').replace('struct MobileLongCodeText','class MobileLongCodeText')
    .replace(/@(Component|Concurrent|Prop|State|Watch\('[^']+'\))/g,'');
  const Reader = runInNewContext(stripTypeScriptTypes(code+'\n}\nMobileLongCodeText'),{
    graphicsText:{RectWidthStyle:{TIGHT:0},RectHeightStyle:{TIGHT:0}},px2vp:x=>x/2,
    ...syntax,taskpool,StyledStringKey:{FONT:0,LINE_HEIGHT:1},LengthMetrics:{fp:n=>n,vp:n=>n},
    TextController:class{setStyledString(value){applied.push(value)}},
    TextStyle:class{constructor(style){Object.assign(this,style)}},
    LineHeightStyle:class{constructor(value){this.value=value}},
    StyledString:class{constructor(text,styles){this.text=text;this.styles=styles}}
  });
  const methods=['syntaxFor','useLongCode'].map(n=>renderer.match(new RegExp('^  private '+n+'\\([\\s\\S]*?^  }','m'))[0]);
  const View=runInNewContext(stripTypeScriptTypes('class View{\n'+methods.join('\n')+'\n}\nView'),{...syntax});
  const view=Object.assign(new View(),{syntaxCache:new WeakMap(),streaming:true});
  assert.equal(view.useLongCode({...block,closed:false}),false);
  assert.equal(view.useLongCode(block),true);
  assert.equal(view.useLongCode({...block,lang:'unknown'}),false);
  assert.equal(view.useLongCode({...block,text:'x'.repeat(32769)}),false);
  assert.equal(view.useLongCode({...block,text:'x'.repeat(510)}),false);
  view.streaming=false;
  assert.equal(view.useLongCode({...block,closed:false}),true);
  const make=()=>Object.assign(new Reader(),{source:sample,info:'python',family:'monospace',foreground:'#12151B'});
  const marked=make();
  marked.getUIContext=()=>({px2vp:n=>n/2});
  marked.source='A\n🌲中文';marked.matchOffset=2;marked.matchId='ev-12';
  let range;
  marked.controller.getLayoutManager=()=>({getRectsForRange:r=>{
    range=[r.start,r.end];return [{rect:{top:84,bottom:116}}];
  }});
  marked.measureHit();
  assert.deepEqual(range,[2,4]);
  assert.equal(marked.hitTop,40,'真实布局像素转为 vp，并对齐行中心');
  for(const offset of [-1,marked.source.length,999]){
    range=undefined; marked.matchOffset=offset; marked.measureHit();
    assert.equal(range,undefined);
  }
  assert.ok(src.includes("reply-content-line-"));
  assert.ok(src.includes('.hitTestBehavior(HitTestMode.None)'));
  const r=make();
  await r.highlight();
  assert.equal(queue.length,0);
  r.visible=true;
  const work=r.highlight();
  await r.highlight();
  assert.equal(queue.length,1);
  r.visible=false;
  queue.shift()();
  await work;
  assert.equal(applied.length,0);
  r.visible=true;
  r.paint();
  r.paint();
  assert.equal(applied.length,1);
  assert.equal(applied[0].text,sample);
  const fonts=applied[0].styles.filter(s=>s.styledKey===0);
  assert.ok(fonts.length>192 && fonts.length<=1536);
  assert.equal(fonts.map(s=>sample.slice(s.start,s.start+s.length)).join(''),sample);
  assert.equal(new Set(fonts.map(s=>s.styledValue.fontColor)).size,3);
  r.dark=true;
  r.invalidateStyle();
  assert.equal(applied.length,2);
  assert.notEqual(applied[1].styles[1].styledValue.fontColor,fonts[1].styledValue.fontColor);
  for(const mode of ['destroy','changed','corrupt']){
    const v=make();v.visible=true;
    const pending=v.highlight();
    if(mode==='destroy')v.aboutToDisappear();
    if(mode==='changed')v.source=sample.replace('pine','oak');
    if(mode==='corrupt')v.job.run=()=>[{text:'X'.repeat(sample.length),kind:'string'}];
    queue.shift()();
    await pending;
    assert.equal(applied.length,2,mode);
  }
  assert.equal(canceled.length,1);
  assert.match(src,/Text\(this\.source, \{ controller: this\.controller \}\)[\s\S]*\.copyOption\(CopyOptions.LocalDevice\)[\s\S]*\.editMenuOptions\(this.menu\)/);
}
await verify(module);
if(process.argv.includes('--self-test')){
  for(const [a,b] of [['this.painted = true;', ''],
    ['!this.source.startsWith(run.text, offset)','false'],['taskpool.cancel(this.job)','void 0']]){
    await assert.rejects(verify(module.replace(a,b)),assert.AssertionError);
  }
}
console.log('PASS long code routing, visibility, exact offsets, selection, repaint and stale jobs');
