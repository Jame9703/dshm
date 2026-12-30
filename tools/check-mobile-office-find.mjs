#!/usr/bin/env node
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = name => readFileSync(new URL('../phone/src/main/ets/mobile/Mobile' + name + '.ets', import.meta.url), 'utf8').replaceAll('\r','');
const source = read('OfficePreview');
async function verify(panel) {
  const jumps = [], copies = [], pending = [];
  class Task {
    static isCanceled() { return false; }
    constructor(fn, ...args) { this.run = () => fn(...args); }
  }
  const pool = { Task, cancel() {}, execute: task => new Promise(resolve => pending.push(async()=>{resolve(task.run()); await new Promise(setImmediate);})) };
  const code = [
    read('SecretDisplay'),
    read('TextSearch').split('const MAX_FILE_BYTES')[0],
    panel.slice(panel.indexOf('interface OfficeSearchLine'),panel.indexOf('@Component')),
    panel.slice(panel.indexOf('export struct'),panel.indexOf('  @Builder')).replace('export struct','class') + '\n}',
    '({ MobileOfficePreview, selectedOfficeDisplayText })'
  ].join('\n').replaceAll('export ', '').replace(/^import .*$/gm,'').replace(/@(Concurrent|Prop|State)/g, '');
  const { MobileOfficePreview,selectedOfficeDisplayText } = runInNewContext(stripTypeScriptTypes(code),{
    taskpool:pool, FrameCallback:class {}, RowListDataSource:class {}, Scroller:class {},
    ScrollAlign:{ CENTER:1 },copyMobileText:(_,value)=>copies.push(value), clearTimeout,setTimeout
  });
  const hidden='sk-'+'z0'.repeat(14);
  const blocks=[
    {title:'CEDAR',text:'',kind:'heading'},
    {title:'',text:'北\tCedar road',columns:['北','Cedar road'],kind:'row'},
    {title:'',text:'南\t'+hidden,columns:['南',hidden],kind:'row'},
    {title:'Hills',text:'Cedar & cedar',kind:'slide'}
  ];
  const view=new MobileOfficePreview();
  Object.assign(view,{alive:true,phase:'ready',blocks,hasText:true,selected:[3,2,1],
    onFinding:()=>{},getUIContext:()=>({postFrameCallback:cb=>cb.onFrame(1),getFocusController:()=>({clearFocus(){}})})});
  view.scroller.scrollToIndex=i=>jumps.push(i);
  view.openFind();
  view.findTerm='cedar';
  view.searchPage();
  assert.equal(pending.length,1);
  await pending.shift()();
  await pending.shift()();
  assert.deepEqual(Array.from(view.matches,m=>[m.block,m.field,m.start,m.end]),[[0,0,0,5],[1,3,0,5],[3,1,0,5],[3,1,8,13]]);
  view.stepMatch(-1);
  assert.equal(view.hitStart('Cedar & cedar',3,1),8);
  view.stepMatch(1);
  view.stepMatch(1);
  assert.deepEqual(jumps,[0,3,0,1]);
  assert.equal(view.hitStart('Cedar road',1,2),-1);
  assert.equal(view.hitEnd('Cedar road',1,3),5);
  view.copySelected();
  assert.equal(copies.length,1);
  assert.match(copies[0],/^北\tCedar road\n南\t.*\n\nHills\nCedar & cedar$/);
  assert.ok(!copies[0].includes(hidden));
  assert.equal(selectedOfficeDisplayText([{title:'',text:'z'.repeat(32001)}],[0]),'');
  view.closeFind();
  assert.equal(jumps.length,5);
  assert.equal(jumps.at(-1),1,'退出查找时须把刚才的命中留在恢复后的视口');
  view.openFind();
  view.findTerm='north';
  view.searchPage();
  view.findTerm='Hills';
  view.searchPage();
  await pending.pop()();
  await pending.shift()();
  assert.equal(view.matchLabel(),'1/1');
  view.findTerm=hidden;
  view.searchPage();
  await pending.shift()();
  assert.equal(view.matchLabel(),'0/0');
  view.findTerm='cedar';
  view.searchPage();
  view.closeFind();
  await pending.shift()();
  assert.equal(view.matches.length,0);
  assert.deepEqual(view.selected,[3,2,1]);
  view.aboutToDisappear();
  assert.equal(view.searchTexts.length,0);
  assert.match(panel,/\.onClick\(\(\): void => \{ this\.copySelected\(\); \}\)/);
}
await verify(source);
if (process.argv.includes('--self-test')) {
  for (const [from,to] of [['maskedDisplay(block.columns[i])','block.columns[i]'],
    ['this.findEpoch++;',''],['field: 2 + c','field: c'],['this.copySelected();',''],['if (block !== undefined) {','if (false) {']]) {
    await assert.rejects(verify(source.replace(from,to)),assert.AssertionError);
  }
}
console.log('PASS Office preview search, navigation, masked selection, stale results and cleanup');
