#!/usr/bin/env node
/** 回放手机助手操作栏，包含补页后轨迹对象替换、旧会话回调和无用量记录。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
const read = name => readFileSync(new URL('../phone/src/main/ets/mobile/'+name+'.ets', import.meta.url),'utf8');
const shell = read('MobileShell');
const icons = read('WebUiIcon');
function check(source) {
  const card = source.match(/^  AssistantTurnCard\([\s\S]*?^  \}/m)?.[0];
  assert.ok(card);
  const bar = card.slice(card.indexOf("if (!entry.streaming && entry.body.length > 0)"));
  assert.ok(!bar.includes('Text(entry.model)'));
  assert.match(bar, /if \(this\.replyUsage\(entry\) > 0\) \{[\s\S]*?WebUiGlyph.USAGE[\s\S]*?this.openReplyUsage\(entry\)/);
  assert.ok(bar.includes('this.shareAssistantText(entry)'));
  assert.ok(bar.includes('Text(messageTime(entry.at))'));
  for(const key of ['COPY','SPEAKER','SHARE','FORK','FEEDBACK','DISLIKE','USAGE']){
    assert.ok(bar.includes('WebUiGlyph.'+key),key);
    assert.ok(icons.includes('this.glyph === WebUiGlyph.'+key),key);
  }
  assert.ok(!source.includes('mobile_realtime_short'));
  assert.match(source,/canRealtime: this\.mossCanRealtime\(\)[\s\S]*?onRealtime:[\s\S]*?this\.startRealtime\(\)/);
  assert.ok(bar.includes('Text(this.replyUsageLabel(this.replyUsage(entry)))'));
  const usageRow=bar.slice(bar.indexOf("if (this.replyUsage(entry) > 0)"),bar.indexOf("Text(messageTime(entry.at))"));
  assert.ok(usageRow.includes('WebUiGlyph.USAGE') && !usageRow.includes('.layoutWeight('));
  const formatter=source.match(/^  private replyUsageLabel\([\s\S]*?^  \}/m)?.[0];
  const labels=runInNewContext(stripTypeScriptTypes('new class {\n'+formatter+'\n}'));
  for(const [value,shown] of [[0,'0'],[517,'517'],[1000,'1K'],[12179,'12.2K'],[99999,'100K'],
    [104512,'105K'],[1000000,'1M'],[2100000,'2.1M'],[115740000,'116M']]){
    assert.equal(labels.replyUsageLabel(value),shown);
  }
  const code=source.match(/^  private openReplyUsage\([\s\S]*?^  \}/m)?.[0];
  assert.ok(code);
  const Shell=runInNewContext(stripTypeScriptTypes('class Test {\n'+code+'\n}\nTest'),{
    TrajectoryKind:{MESSAGE:'message'},Speaker:{ASSISTANT:'assistant'}
  });
  const item={id:'ev-31',speaker:'assistant',kind:'message'};
  const entry={parts:[{kind:'text',item}],streaming:false};
  let live=true;
  const current={...item}, usage={totalTokens:1234};
  const shown=[];
  const ui=Object.assign(new Shell(),{
    cachedEntries:[entry],snap:{trajectory:[current],replyUsage:new Map([[item.id,usage]])},
    messageSessionCurrent:()=>live,showSheet:x=>shown.push(x)
  });
  ui.openReplyUsage(entry);
  assert.deepEqual(shown,['replyUsage']);
  assert.equal(ui.usageDetail,usage);
  ui.openReplyUsage({...entry});
  live=false;
  ui.openReplyUsage(entry);
  live=true;
  current.internal=true;
  ui.openReplyUsage(entry);
  current.internal=false;
  ui.snap.replyUsage.clear();
  ui.openReplyUsage(entry);
  assert.equal(shown.length,1,'过期操作、内部消息和缺少用量时不弹窗');
}
check(shell);
if(process.argv.includes('--self-test')){
  for(const [from,to] of [
    ['if (this.replyUsage(entry) > 0)', 'if (!this.chatCompactUsage && this.replyUsage(entry) > 0)'],
    ['this.replyUsageLabel(this.replyUsage(entry))','String(this.replyUsage(entry))'],
    ['WebUiGlyph.USAGE','WebUiGlyph.MODEL'],['this.shareAssistantText(entry);',''],
    ['!this.cachedEntries.includes(entry) ||',''],['row.id === part.item.id','row === part.item'],
    ['!row.internal)) {','true)) {']
  ]){
    const start=from.includes('row.')||from.includes('cachedEntries') ? shell.indexOf('  private openReplyUsage(') : shell.indexOf('  AssistantTurnCard(');
    const i=shell.indexOf(from,start);
    assert.ok(i>=0,from);
    assert.throws(()=>check(shell.slice(0,i)+to+shell.slice(i+from.length)),assert.AssertionError,from);
  }
}
console.log('PASS 手机回复栏、旧会话补页和用量点击隔离');
