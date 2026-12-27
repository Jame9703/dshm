#!/usr/bin/env node
/** 在内存中执行手机端链接回调、分页、重试与读取显示。测试不会访问 Host 或剪贴板。 */
import assert from 'node:assert/strict';
import { stripTypeScriptTypes } from 'node:module';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const read = n => readFileSync(new URL('../phone/src/main/ets/mobile/' + n + '.ets', import.meta.url), 'utf8');
const shell = read('MobileShell');
const page = read('MobileWorkspace');
const usage = read('MobileReplyUsage');
const block = (s, fn) => {
  const pattern = new RegExp('^  private (?:async )?' + fn + '\\([\\s\\S]*?^  \\}', 'm');
  const m = s.match(pattern);
  assert.ok(m, fn);
  return m[0];
};

async function check(source) {
  const frames = [];
  const methods = ['messageSessionCurrent','openFilesSheet','fileLinkAction','tapFileNode','pageFile',
    'requestOlder','preserveOlderAnchor','retryInputClear','retryFailure','openReplyUsage'];
  const code = [
    page.slice(page.indexOf('function flattenVisible'), page.indexOf('@Component')),
    usage.slice(usage.indexOf('function tokenLabel'), usage.indexOf('@Component')),
    'class Actions {', ...methods.map(name => block(source, name)), '}',
    '({Actions, visibleFiles, flattenVisible, fileLines, tokenLabel, cacheRate})'
  ].join('\n');
  const { Actions, visibleFiles, flattenVisible, fileLines, tokenLabel, cacheRate } = runInNewContext(
    stripTypeScriptTypes(code), {
      NodeKind:{DIRECTORY:'directory'}, ConversationFrame: class { constructor(run) { frames.push(run); } },
      ScrollAlign: { START: 'start' }, LengthMetrics:{vp:v=>v}, $r:v=>v
    });
  const list = [];
  flattenVisible([{name:'dir',path:'dir',kind:'directory', loaded:true, children:[
    {name:'A b.md',path:'dir/A b.md',kind:'file',children:[]}
  ]},{name:'隐藏',path:'隐藏',kind:'directory',loaded:false,children:[{path:'不可见'}]}],0,list);
  assert.deepEqual(list.map(r=>r.depth),[0,1,0]);
  assert.equal(visibleFiles(list,'DIR/A B')[0].node.path,'dir/A b.md');
  assert.deepEqual([...fileLines('one  \r\n\r\nfour\n')], ['one  ','','four']);
  assert.equal(fileLines('').length,0);
  assert.equal(tokenLabel(1012345),'1,012,345');
  assert.equal(cacheRate({totalTokens:46617,outputTokens:608,cacheReadTokens:46006}),'>99.9%');
  assert.equal(cacheRate({totalTokens:16,outputTokens:12,cacheReadTokens:3}),'75.0%');
  assert.equal(cacheRate({totalTokens:16,outputTokens:12}),'');
  const log = [];
  const ui = Object.assign(new Actions(), {
    active:true,detailOpen:true,composerKey:'A:1',connectGeneration:9,activeHostId:'A',composerHost:'A',
    composerSession:'1',messageWorkspace:'/home/test',showSheet:name=>{ui.sheet=name;},
    snap:{selectedSessionId:'1',fileFocusPath:'test.txt',historyHasMore:true,attachments:[],queued:[],retryFailureSeq:0},
    hub:{
      snapshot:()=>ui.snap,closeFilePreview() {},openFile:async(...args)=>log.push(args),
      locateWorkspaceFile:async(path,sid)=>log.push(['locate',path,sid]),
      loadOlderHistory:async()=>log.push(['older']),
      retryGeneration:async(...args)=>{ log.push(['retry',...args]); return true; }
    },
    sessionInput:{text:''},pendingForSelected:()=>[],dictationActive:()=>false,chosenCommands:new WeakMap(),
    flushSnapshotNow(){}, olderTicket:0, olderRequestKey:'', detailFirstVisible:0, detailAtBottom:false
  });
  const open=ui.fileLinkAction(), link={path:'test.txt',line:25};
  ui.connectGeneration++;
  open(link);
  assert.equal(log.length,0);
  const next=ui.fileLinkAction();
  ui.messageWorkspace='/home/other';
  next(link);
  assert.equal(log.length,0);
  ui.messageWorkspace='/home/test';
  ui.fileLinkAction()(link);
  assert.deepEqual(log.splice(0), [['locate','test.txt','1']]);
  ui.tapFileNode({path:'test.txt',name:'test.txt',kind:'file'});
  assert.deepEqual(log.splice(0), [['test.txt','test.txt',25]]);
  ui.snap.filePreview={path:'test.txt',name:'test.txt',nextLine:137,previousLine:1};
  ui.pageFile(12);
  ui.pageFile(137);
  assert.deepEqual(log.splice(0), [['test.txt','test.txt',137,true]]);
  ui.activeHostId='B';
  ui.pageFile(1);
  assert.equal(log.length,0);
  ui.activeHostId='A';ui.sheet='';
  ui.detailAtBottom=true;
  await ui.requestOlder(false);
  ui.detailAtBottom=false;ui.snap.olderFailed=true;
  await ui.requestOlder(false);
  assert.equal(log.length,0);
  await ui.requestOlder(true);
  assert.deepEqual(log.splice(0),[['older']]);
  ui.sessionInput.text='do not submit';
  await ui.retryFailure('1',0,10);
  assert.equal(ui.sessionInput.text,'do not submit');
  ui.sessionInput.text='';
  await ui.retryFailure('1',0,9);
  await ui.retryFailure('1',1,10);
  ui.snap.attachments=[{receiptId:'private'}];
  await ui.retryFailure('1',0,10);
  assert.equal(log.length,0);
  ui.snap.attachments=[];
  await ui.retryFailure('1',0,10);
  assert.deepEqual(log.splice(0),[['retry','1',0,true]]);
  const old=[{key:'A',entry:{id:'a',parts:[]}},{key:'B',entry:{id:'b',parts:[]}}];
  const prefix={key:'P',entry:{id:'p',parts:[]}};
  ui.conversationRowSource={getData:i=>old[i]};
  ui.conversationTopExtension=()=>100;
  ui.detailScroller={getItemRect:i=>({y:i?232:90,height:132}),scrollBy:(x,y)=>log.push([x,y])};
  ui.getUIContext=()=>({postFrameCallback(){}});
  ui.preserveOlderAnchor([prefix,...old],2);
  assert.equal(frames.length,0,'pure prepend uses native anchoring');
  const merged=[prefix,{key:'C',entry:{id:'c',parts:[]}},old[1]];
  ui.preserveOlderAnchor(merged,2);
  ui.conversationRowSource={getData:i=>merged[i]};
  ui.detailScroller.getItemRect=()=>({y:282,height:132});
  frames.shift()();
  assert.deepEqual(log.splice(0),[[0,50]]);
  const part={kind:'text',id:'text:ev-58'};
  const partial = [{key:'first',entry:{id:'ev-58',parts:[part]}}];
  const restored = [prefix,{key:'whole',entry:{id:'ev-12',parts:[{id:'tool:ev-12'},part]}}];
  ui.conversationRowSource={getData:i=>partial[i]};
  ui.detailScroller.getItemRect=()=>({y:168,height:890});
  ui.preserveOlderAnchor(restored,1);
  ui.conversationRowSource={getData:i=>restored[i]};
  ui.detailScroller.getItemRect=()=>({y:676,height:982});
  frames.shift()();
  assert.deepEqual(log.splice(0),[[0,600]],'正文前的工具卡高度也要计入');

  assert.match(source,/if \(this\.historyGesture && this\.historyReachedStart && this\.snap\.historyHasMore\)/);
  assert.match(source,/onFileLink: this\.fileLinkAction\(\)/);
  assert.match(source,/this\.hub\.attachWorkspaceFile\(page\.path, page\.name, page\.size\)/);
  assert.match(page,/LazyForEach\(this\.rows,/);
}

await check(shell);
if (process.argv.includes('--self-test')) {
  for (const [from,to] of [
    ['root === this.messageWorkspace && this.messageSessionCurrent(key, generation)','true'],
    ['this.hub.locateWorkspaceFile(link.path, this.composerSession)',"this.hub.openFile(link.path, '')"],
    ['(page.nextLine !== line && page.previousLine !== line)','false'],
    ['this.snap.olderFailed || this.detailAtBottom','false'],
    ['!this.sessionInput.text.trim() && !this.chosenCommands','!this.chosenCommands'],
    ['seq !== this.snap.retryFailureSeq','false'],
    ['current.y - y +','0 +'],
  ]) {
    const mutant = shell.replace(from,to);
    assert.notEqual(mutant, shell, from);
    await assert.rejects(check(mutant), assert.AssertionError, from);
  }
}
console.log('PASS workspace UI, file navigation, cache display, history anchors and explicit retry');
