#!/usr/bin/env node
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const mobile = name => read('phone/src/main/ets/mobile/Mobile' + name + '.ets');
const model = mobile('WebResult'), page = mobile('Shell');
function verify(code, shell) {
  const method = name => shell.match(new RegExp('^  private '+name+'\\([\\s\\S]*?^  \\}', 'm'))?.[0];
  const source = [read('connection/src/main/ets/protocol/JsonValue.ets'), mobile('SecretDisplay'), code,
    'class Shell {', method('inlineToolResultCurrent'), method('toolDetailCurrent'), method('toolDetailOpen'),
    method('clearToolDetail'), method('webSourceAction'),
    '}','({Shell, mobileWebResult, webDomain})'].join('\n').replace(/^import .*;$/gm,'').replaceAll('export ','');
  const {Shell, mobileWebResult: result, webDomain} = runInNewContext(stripTypeScriptTypes(source), {
    ToolState: {SUCCESS:'success'}, TrajectoryKind: {TOOL:'tool'}
  });
  const url='https://example.org:8080/doc?id=4';
  const item={toolName:'web_search',kind:'tool',toolState:'success',toolArgs:'{"queries":["Q"]}',
    id:'ev-call-c',callId:'c',cardCall:true,toolSingleText:true,toolCallTurn:2,toolSuccessTurn:2,
    webResultMeta:{sources:[{url,title:'Title',snippet:'First',publishedAt:'2026'},{url:'https://example.com/'}],
      answer:'**A**',truncated:true}};
  const search=result(item);
  assert.equal(search.sources.length,2);
  const excerpt=result({...item,webResultMeta:{sources:[{url,title:'Example',
    snippet:'# Example\nUseful information',publishedAt:'2026-12-01T00:00:00+08:00'}],truncated:false}});
  assert.equal(excerpt.sources[0].snippet,'Useful information');
  assert.equal(excerpt.sources[0].date,'2026-12-01');
  assert.equal(search.sources[0].domain,'example.org:8080');
  assert.equal(search.sources[0].url,url);
  assert.equal(search.sources[1].title,'example.com');
  assert.equal(search.sources[0].snippet,'First');
  assert.equal(search.sources[0].date,'2026');
  assert.equal(search.answer,'**A**');
  assert.equal(search.truncated,true);
  assert.equal(result({...item,webResultMeta:{sources:[],truncated:false}}).sources.length,0);
  const fetch = {...item,toolName:'web_fetch',toolArgs:'{"url":"http://example.com/"}',
    webResultMeta:{url,statusCode:200,truncated:false}};
  assert.equal(result(fetch).sources[0].url,url,'final URL after redirect');
  assert.equal(result(fetch).status,200);
  for (const invalid of [0,99,600,200.5,'200']) {
    assert.equal(result({...fetch,webResultMeta:{...fetch.webResultMeta,statusCode:invalid}}),undefined);
  }
  for (const patch of [{toolState:'failed'},{kind:'message'},{toolName:'fake'},{toolArgs:'{}'},
    {toolArgs:'{"queries":[" "]} '},{toolSuccessTurn:1},{cardCall:false},{toolSingleText:false},
    {id:'other'},{streaming:true},{toolDiffStatus:'nested'},{webResultMeta:undefined}]) {
    assert.equal(result({...item,...patch}),undefined);
  }
  const secret='sk-'+'q0'.repeat(15);
  const hidden=result({...fetch,webResultMeta:{...fetch.webResultMeta,url:url+'&token=hidden'}});
  assert.equal(hidden.sources[0].url,'');
  assert.ok(!JSON.stringify(hidden).includes('hidden'));
  for (const bad of ['file:///x','want://a','https://a@b','http://x:65536','https://a\\b',
    'https://x/ '+secret,'https://x/'+secret,'https://x/\u202e','https://..','https:////x']) {
    assert.equal(webDomain(bad),'',bad);
  }
  const opened=[];
  let hostRevision=5;
  let hubSnapshot;
  const vm = Object.assign(new Shell(),{composerKey:'A',connectGeneration:3,activeHostId:'',composerHost:'',
    messageWorkspace:'/work',appForegroundActive:true,
    snap:{trajectory:[item],selectedSessionId:'s1',sessionActionHost:5},
    sheet:'toolDetail',toolDetailItem:item,toolDetailTicket:7,toolDetailRaw:false,toolDetailBodyHeight:0,
    toolDetailOwner:'A',toolDetailGeneration:3,toolDetailHost:'',toolDetailHostRevision:5,toolDetailSession:'s1',
    hub:{snapshot:()=>hubSnapshot ?? vm.snap,terminalHostRevision:()=>hostRevision},
    messageSessionCurrent:(k,g)=>k===vm.composerKey && g===vm.connectGeneration,
    commandEntry:()=>({web:search}),openBrowserLink:u=>opened.push(u)});
  const tap=vm.webSourceAction(item,search);
  tap('javascript:noop');tap(url);
  assert.deepEqual(opened,[url]);
  for (const [key,value] of Object.entries({composerKey:'B',activeHostId:'other',connectGeneration:5,
    appForegroundActive:false,sheet:'settings',messageWorkspace:'/other',snap:{trajectory:[]},
    commandEntry:()=>({web:{}})})) {
    const old=vm[key];vm[key]=value;tap(url);vm[key]=old;
    assert.equal(opened.length,1,key);
  }
  for (const [key,value] of Object.entries({composerHost:'other',toolDetailItem:{...item},toolDetailTicket:0,
    toolDetailOwner:'B',toolDetailGeneration:4,toolDetailHost:'remote',toolDetailSession:'other',
    toolDetailHostRevision:-1,toolDetailHostRevision:6})) {
    const old=vm[key];vm[key]=value;tap(url);vm[key]=old;
    assert.equal(opened.length,1,key);
  }
  hubSnapshot={...vm.snap,selectedSessionId:'other'};tap(url);hubSnapshot=undefined;
  hostRevision=6;tap(url);hostRevision=5;
  vm.snap.selectedSessionId='other';tap(url);vm.snap.selectedSessionId='s1';
  vm.snap.sessionActionHost=6;tap(url);vm.snap.sessionActionHost=5;
  vm.clearToolDetail();tap(url);
  assert.equal(opened.length,1,'过期工具详情不得跳转');
}
function verifyCard(view) {
  const toggle = view.match(/^  private toggleSource[\s\S]*?^  \}/m)?.[0];
  const code = 'class Card { expanded = -1; ' + toggle + ' }\nnew Card()';
  const card = runInNewContext(stripTypeScriptTypes(code));
  card.toggleSource(0);
  assert.equal(card.expanded, 0);
  card.toggleSource(8);
  assert.equal(card.expanded, 8);
  card.toggleSource(8);
  assert.equal(card.expanded, -1);
  assert.match(view,/Text\(row.snippet\)[\s\S]*?copyOption\(CopyOptions.LocalDevice\)[^{}]*?\.maxLines\(this.expanded === index \? 65536 : 2\)[^\n]*\n\s*\.onClick\(\(\): void => \{ this.toggleSource\(index\);/);
  assert.equal((view.match(/this\.toggleSource\(index\)/g) ?? []).length, 2);
}
const card = mobile('WebCard');
verifyCard(card);
verify(model,page);
if(process.argv.includes('--self-test')) {
  assert.throws(()=>verifyCard(card.replace('this.toggleSource(index);','')),assert.AssertionError);
  for (const [a,b] of [['item.toolCallTurn !== item.toolSuccessTurn','false'],['needsMask(value)','false'],
    ['!Number.isInteger(status)','false'],['!item.toolSingleText','false']]) {
    assert.throws(()=>verify(model.replace(a,b),page),assert.AssertionError,a);
  }
  assert.throws(()=>verify(model,page.replace('this.commandEntry(item)?.web !== result','false')),assert.AssertionError);
  for (const [from,to] of [
    ['!this.toolDetailOpen(item) || !this.inlineToolResultCurrent(item, key, generation, host, root) ||',
      '!this.inlineToolResultCurrent(item, key, generation, host, root) ||'],
    ['this.toolDetailItem === item && this.toolDetailCurrent(this.toolDetailTicket)', 'this.toolDetailItem === item'],
    ['&& this.toolDetailSession === this.hub.snapshot().selectedSessionId', ''],
    ['&& this.toolDetailHostRevision === this.hub.terminalHostRevision()', '']
  ]) {
    assert.throws(()=>verify(model,page.replace(from,to)),assert.AssertionError,from);
  }
}
console.log('PASS 手机网页工具：查询、来源顺序、跳转、无效回执、过期点击');
