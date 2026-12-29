#!/usr/bin/env node
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = path => readFileSync(new URL('../'+path, import.meta.url), 'utf8');
const shell = read('phone/src/main/ets/mobile/MobileShell.ets');
const hub = read('appstate/src/main/ets/store/SessionHub.ets');
function method(code, name) {
  const m = code.match(new RegExp('^  (?:private )?(?:async )?' + name + '\\([\\s\\S]*?^  \\}', 'm'));
  assert.ok(m,name);
  return m[0];
}
async function verify(page, service) {
  const projection = service.match(/^export function projectWireRecord\([\s\S]*?^\}/m)[0].replace('export ','');
  const field = (o,k) => o?.[k];
  const project = runInNewContext(stripTypeScriptTypes(projection)+'\nprojectWireRecord',{
    getString:field,getRecord:field,getNumber:field,eventShapeOf:()=>({standalone:false}),
    isAuditEventType:()=>false,isUserAuthoredEvent:()=>false,
    makeItem:(id,kind,at)=>({id,kind,at}),Speaker:{SYSTEM:'system'},TrajectoryKind:{MESSAGE:'message'}
  });
  const end = (kind, cause, seq=3) => project({type:'event',event:{type:'turn/end',seq,time:7,
    data:{turn:2,reason:{kind,reason:{kind:cause}}}}});
  assert.equal(end('aborted','user').stoppedByUser,true);
  assert.equal(end('aborted','user').internal,true);
  for(const args of [['aborted','disposed'],['completed','user'],['aborted','user',-1]]) {
    assert.equal(end(...args),undefined);
  }
  for(const [error,category] of [[{code:'AUTH',message:'Insufficient AI credits to execute new tasks'},'quota'],
    [{status:402},'quota'],[{code:'AUTH'},'auth'],[{status:429},'rate'],[{code:'TIMEOUT'},'network'],[{},'other']]){
    const projected = project({type:'event',event:{type:'turn/end',seq:7,data:{reason:{kind:'error',
      error:{...error,message:(error.message ?? '')+' private-marker'}}}}});
    assert.equal(projected.turnFailure, category);
    assert.ok(!JSON.stringify(projected).includes('private-marker'));
    assert.ok(!projected.stoppedByUser);
  }
  assert.ok(method(page,'ConversationEntryRow').includes("entry.role === 'stopped'"));
  const button = method(page,'ConversationStopButton');
  const surface = method(page,'ConversationBarSurface');
  assert.ok(button.includes('this.snap.running && !this.snap.subagentReadOnly'));
  assert.ok(button.includes('.focusOnTouch(false)') && button.includes('.onClick(this.stopHandler())'));
  assert.ok(method(page,'detailTitleBarContent').includes('action: this.stopHandler()'));
  assert.ok(surface.includes('this.ConversationStopButton()') && surface.includes('this.ConversationDictationButton()'));
  assert.ok(surface.includes('ConversationSendButton({') && surface.includes('this.sendDraft()'));
  assert.ok(method(page,'ConversationComposer').includes("'calc(100% - 214vp)'"));
  const cancel = method(service,'cancelTurn');
  assert.match(cancel,/allowAuthRetry: false/);
  assert.doesNotMatch(cancel,/this\.running = false|liveAssistant.*reset|this\.stopRunWatch\(/);
  assert.ok(method(page,'applySnapshot').includes('previous?.visibleCompletedTurn !== snapshot.visibleCompletedTurn'));
  const src = ['class StopPanel {',...['stopHandler','stopTurn','clearStopRequest'].map(n=>method(page,n)),'}'].join('\n');
  const timers = new Map(), calls = [], errors = [];
  let serial = 0;
  const Panel = runInNewContext(stripTypeScriptTypes(src)+'\nStopPanel', {
    $r:key=>key,setTimeout:cb=>{timers.set(++serial,cb);return serial;},clearTimeout:id=>timers.delete(id)
  });
  const snap = { selectedSessionId:'a',visibleCompletedTurn:1,connected:true,running:true,subagentReadOnly:false };
  const wait = Promise.withResolvers();
  const panel = Object.assign(new Panel(),{
    snap,composerKey:'one',connectGeneration:1,stopTicket:0,stopTimer:-1,stopPending:false,
    getUIContext:()=>({getPromptAction:()=>({showToast:({message})=>errors.push(message)})}),
    messageSessionCurrent(key,g){return key===this.composerKey && g===this.connectGeneration;},
    hub:{snapshot:()=>snap,cancelTurn(id){ calls.push(id);return wait.promise; }}
  });
  const stop = panel.stopHandler();
  for (const change of [{running:false},{connected:false},{selectedSessionId:'b'},{visibleCompletedTurn:2},{subagentReadOnly:true}]) {
    const before = {...snap};
    Object.assign(snap,change);
    stop();
    Object.assign(snap,before);
  }
  panel.composerKey='other';
  stop();
  assert.equal(calls.length,0);
  panel.composerKey='one';
  stop();
  stop();
  assert.deepEqual(calls,['a']);
  assert.equal(panel.stopPending,true);
  panel.clearStopRequest();
  snap.visibleCompletedTurn++;
  wait.resolve(true);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(timers.size,0,'stale reply must not hold the next turn');
  assert.equal(errors.length,0);
  stop();
  assert.equal(calls.length,1,'old menu cannot stop a new turn');
  panel.stopHandler()();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(timers.size,1);
  const timer = [...timers.values()][0];
  timer();
  assert.equal(panel.stopPending,false);
  assert.equal(errors.length,1);
  assert.equal(calls.length,2,'timeout does not retry');
  panel.hub.cancelTurn = async()=>false;
  panel.stopHandler()();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(panel.stopPending,false);
  assert.equal(errors.length,2);
}
await verify(shell,hub);
if (process.argv.includes('--self-test')) {
  for (const [from,to] of [['this.stopPending || !this.messageSessionCurrent','!this.messageSessionCurrent'],
    ['latest.visibleCompletedTurn !== completed','false'], ['.onClick(this.stopHandler())','']]) {
    await assert.rejects(verify(shell.replace(from,to),hub),assert.AssertionError);
  }
  await assert.rejects(verify(shell,hub.replace("getString(getRecord(reason, 'reason'), 'kind') === 'user'",'true')),assert.AssertionError);
  await assert.rejects(verify(shell,hub.replace("this.record('cancel accepted');","this.running = false;")),assert.AssertionError);
}
console.log('PASS direct stop, draft and queue controls, duplicate taps and stale callbacks');
