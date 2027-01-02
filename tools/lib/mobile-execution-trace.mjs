import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import assert from 'node:assert/strict';

const read = file => readFileSync(new URL('../../' + file, import.meta.url), 'utf8');
const mobile = name => read('phone/src/main/ets/mobile/' + name + '.ets');
const base = mobile('MobileTraceData');
const json = read('connection/src/main/ets/protocol/JsonValue.ets');
const method = (body, name) => body.match(new RegExp('^  (?:private )?(?:async )?' + name + '\\([\\s\\S]*?^  \\}', 'm'))[0];
const page = method(read('appstate/src/main/ets/store/SessionHub.ets'), 'readTracePage');
const ui = mobile('MobileExecutionTrace');
const plain=x=>JSON.parse(JSON.stringify(x));

function project(source) {
  const script = [json, mobile('MobileSecretDisplay'), source, '({ traceEvent,traceTurns,traceSpeed })'].join('\n')
    .replace(/^import .*$/gm,'').replaceAll('export ','');
  const {traceEvent,traceTurns,traceSpeed}=runInNewContext(stripTypeScriptTypes(script));
  let seq=0;
  const events=[];
  function send(type,data) {
    const row=traceEvent({seq,time:1000+seq++*25,type,data});
    if(row)events.push(row);
  }
  const text=value=>({type:'text',text:value});
  send('model/selection',{model:'Demo'});
  send('turn/start',{turn:1});
  send('step/start',{turn:1,step:1});
  send('system/message',{message:{content:[text('system-hidden')]}});
  send('user/message',{source:{kind:'runtime-context'},content:[text('hidden-context')]});
  send('user/message',{source:{kind:'user'},content:[text('hello')]});
  send('request/header',{header:{payload:'hidden-header'}});
  send('assistant/message',{turn:1,step:1,message:{content:[{type:'reasoning',text:'hidden-reasoning'},text('answer')]},
    stream:[{type:'reasoning-chunks',time0:1111,texts:['','hidden-thought'],dt:[4]}],
    usage:{inputTokens:3,outputTokens:7,cacheReadTokens:5,reasoningTokens:3}});
  send('tool/call',{turn:1,step:1,callId:'root',name:'run_code',arguments:'hidden-args'});
  const sub={rootCallId:'root',parentCallId:'root',subCallId:'one',name:'read'};
  send('tool/ptc-dispatch-start',sub);
  send('tool/ptc-dispatch-start',{...sub,parentCallId:'one',subCallId:'two',name:'bash'});
  send('tool/ptc-dispatch-start',{...sub,rootCallId:'wrong',parentCallId:'one',subCallId:'bad'});
  send('tool/ptc-dispatch-start',{...sub,parentCallId:'two'});
  send('tool/ptc-dispatch',{...sub,parentCallId:'one',subCallId:'two',name:'bash',isError:true,content:[text('failed')]});
  send('tool/ptc-dispatch',{...sub,isError:false,content:[text('ok')]});
  send('tool/result',{turn:2,step:1,message:{source:{kind:'tool',callId:'root'},content:[text('hidden-cross')]}});
  const token='sk-'+'abc12'.repeat(9);
  send('tool/result',{turn:1,step:1,message:{source:{kind:'tool',callId:'root'},isError:false,content:[text(token)]}});
  send('turn/end',{turn:1,reason:{kind:'completed'}});
  send('turn/start',{turn:2});
  send('turn/end',{turn:2,reason:{kind:'aborted'}});
  const turns=traceTurns(events);
  const boundary = events.findIndex(e=>e.type==='tool/ptc-dispatch-start');
  const older = events.slice(0,boundary);
  const newer = events.slice(boundary);
  assert.equal(traceTurns(newer).length,1,'do not invent a header for a partial turn');
  assert.deepEqual(plain(traceTurns(older.concat(newer))),plain(turns),'rejoin a split turn once');
  const startOnly = events.filter(e=>e.call!=='two'||e.type!=='tool/ptc-dispatch');
  const pending = traceTurns(startOnly)[1].lines.at(-1).children[0].children[0];
  assert.equal(pending.state,'interrupted');
  const rejected = events.filter(e=>e.call!=='two'||e.type!=='tool/ptc-dispatch-start');
  const partial = traceTurns(rejected)[1].lines.at(-1).children[0].children[0];
  assert.equal(partial.state,'error');
  assert.equal(partial.duration,-1);
  assert.equal(partial.start,0);
  assert.equal(turns.length,2);
  const t=turns[1];
  assert.equal(t.prompt,'hello');
  assert.equal(t.duration,400);
  assert.equal(t.next,turns[0].seq);
  assert.equal(turns[0].state,'aborted');
  assert.equal(JSON.stringify(turns).includes('hidden-'),false);
  assert.equal(JSON.stringify(turns).includes(token),false);
  const model=t.lines.find(l=>l.model);
  assert.equal(model.model,'Demo');
  assert.equal(model.duration,125);
  assert.equal(model.event.first,1115);
  assert.equal(model.event.output,7);
  assert.equal(traceSpeed(model.event),'116.7');
  assert.equal(traceSpeed({...model.event,first:0}),'');
  assert.equal(traceSpeed({...model.event,first:model.event.at}),'');
  assert.equal(traceSpeed({...model.event,output:-1}),'');
  const root=t.lines.at(-1);
  assert.equal(root.duration,200);
  assert.equal(root.children.length,1);
  assert.equal(root.children[0].children.length,1);
  assert.equal(root.children[0].children[0].result,'failed');
  assert.equal(root.children[0].children[0].depth,2);
  return turns;
}

async function checkRead(body) {
  const script=[json,'class Hub {',body,'}','new Hub()'].join('\n').replaceAll('export ','');
  const hub=runInNewContext(stripTypeScriptTypes(script),{
    sessionPageEndpoint:()=>'/page',compactionSummaryEndpoint:()=>'/events',followSessionAddress:id=>id,
    followSubagentAddress:(parent,id,mode)=>[parent,id,mode],argsFor:(_endpoint,req)=>req
  });
  const calls=[];
  let pending;
  Object.assign(hub,{activity:{},unaryReady:true,followEpoch:1,hostRevision:3,selectedSessionId:'s',
    conn:{call:async (name,args)=>{calls.push([name,args]);return pending;}}});
  const seen=[];
  const load=(cut=-1,before=-1)=>hub.readTracePage('s',3,cut,before,e=>seen.push(e.seq));
  const result=(seqs,cursor=15)=>({ok:true,value:{cursor,hasMore:true,records:seqs.map(seq=>({type:'event',event:{seq,type:'turn/start'}}))}});
  pending=result([8,11,15]);
  assert.deepEqual(plain(await load()),{through:15,before:8,more:true});
  assert.deepEqual(seen,[8,11,15]);
  pending=result([4,5]);
  await load(15,8);
  assert.deepEqual(plain(calls[1]),['/page',{address:'s',maxMessages:30,throughSeq:15,beforeSeq:8}]);
  for(const bad of [result([4,5],17),result([4,8]),result([4,4]),result([4,2]),result([0,1])]) {
    pending=bad;
    assert.equal(await load(15,8),undefined);
  }
  const gate=Promise.withResolvers();
  pending=gate.promise;
  const late=load();
  hub.followEpoch++;
  gate.resolve(result([2]));
  assert.equal(await late,undefined);
  assert.deepEqual(seen,[8,11,15,4,5]);
}

export async function verifyTrace(selfTest) {
  const turns=project(base);
  const buildMethods=['collect','rebuild','toggle','expandCalls','toggleAll'].map(n=>method(ui,n)).join('\n');
  const controller=runInNewContext(stripTypeScriptTypes('class Panel {\n'+buildMethods+'\n}\nnew Panel()'));
  let visible=[];
  Object.assign(controller,{turns,expanded:new Set(),tree:new Set(),renderVersion:0,all:false,query:'',
    title:l=>l.event.name||l.event.type,source:{setData:rows=>{visible=rows;}}});
  controller.toggleAll();
  assert.ok(controller.all);
  assert.ok(visible.some(r=>r.line?.depth===2));
  controller.toggleAll();
  assert.equal(visible.length,2);
  controller.query='failed';
  controller.rebuild();
  assert.deepEqual(Array.from(visible,r=>r.line?.depth),[undefined,0,1,2]);
  controller.query='hidden-reasoning';
  controller.rebuild();
  assert.equal(visible.length,0);
  const scope=runInNewContext(stripTypeScriptTypes('class Scope {\n'+method(mobile('MobileShell'),'traceSessionCurrent')+'\n}\nnew Scope()'));
  Object.assign(scope,{sheet:'executionTrace',sheetDismissing:false,turnNavigationTicket:42,
    turnPanelOwner:'A',turnPanelGeneration:2,messageSessionCurrent:(key,g)=>key==='A'&&g===2});
  assert.equal(scope.traceSessionCurrent(42,'A',2),true);
  for(const args of [[41,'A',2],[42,'B',2],[42,'A',1]]) assert.equal(scope.traceSessionCurrent(...args),false);
  scope.sheetDismissing=true;
  assert.equal(scope.traceSessionCurrent(42,'A',2),false);
  await checkRead(page);
  const shell=mobile('MobileShell');
  assert.match(method(shell,'applySnapshot'),/this.sheet === 'executionTrace' && \(selectionChanged [\s\S]*?previous\?\.sessionActionHost !== snapshot.sessionActionHost[\s\S]*?this.closeSheet\(\)/);
  assert.ok(ui.includes('LazyForEach(this.source'));
  assert.ok(ui.includes('.systemMaterial(actionButtonMaterial('));
  assert.ok(ui.includes('this.jump(mark, turn.next)'));
  if(selfTest) {
    assert.throws(()=>project(base.replace('maskedDisplay(text)','text')),assert.AssertionError);
    assert.throws(()=>project(base.replace('(parent.event.root || parent.event.call) !== event.root','false')),assert.AssertionError);
    await assert.rejects(checkRead(page.replace('this.followEpoch === epoch','true')),assert.AssertionError);
    await assert.rejects(checkRead(page.replace('seq <= last','false')),assert.AssertionError);
  }
}
