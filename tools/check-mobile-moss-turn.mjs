#!/usr/bin/env node
/** 回放真实用户消息投影与轮次边界，不连接模型或读取任何设备消息。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import { SessionActivity } from './lib/mobile-session-activity.mjs';

const read = path => readFileSync(new URL('../'+path,import.meta.url),'utf8');
const source = read('phone/src/main/ets/mobile/MobileMossTurn.ets');
const hub = read('appstate/src/main/ets/store/SessionHub.ets');
const trajectory = read('appstate/src/main/ets/model/Trajectory.ets');
const events = read('dshcompat/src/main/ets/RemoteEvents.ets');
const pick = (text,name) => {
  const found=text.match(new RegExp('function '+name+'\\([\\s\\S]*?^\\}', 'm'));
  assert.ok(found,name);
  return found[0];
};

function project(raw,model) {
  const code = [
    read('connection/src/main/ets/protocol/JsonValue.ets'),
    read('appstate/src/main/ets/model/QuestionReply.ets').replace(/^import .*$/gm,''),
    ...['makeItem','mergeTrajectoryItem'].map(name=>pick(model,name)),
    ...['isUserAuthoredEvent','isSystemAuthoredEvent','isConversationVisibleEvent'].map(name=>pick(events,name)),
    pick(read('dshcompat/src/main/ets/EventShape.ets'),'slotBinding'),
    ...['projectWireRecord','mintRequestId','resolveSlot','isReasoningBlock','isToolCallBlock','asText',
      'submittedPlanOf','splitBlocks','textFromBlocks'].map(name=>pick(raw,name)),
    '({projectWireRecord,mergeTrajectoryItem,mintRequestId})'
  ].join('\n').replaceAll('export ','');
  return runInNewContext(stripTypeScriptTypes(code),{
    Speaker:{USER:'user',ASSISTANT:'assistant',SYSTEM:'system'},ToolState:{PENDING:'pending'},
    TrajectoryKind:{MESSAGE:'message'},ContentSlot:{CONTENT_BLOCKS:'content',MODEL:'model'},EventFamily:{},
    classifyEventType:()=> 'message', familyKind:()=> 'message', isAuditEventType:()=>false,
    eventShapeOf:type=>({standalone:true,slots:[{slot:'content',path:type==='user/message'?'content':'message.content'}]})
  });
}

const ask='你好';
const answer='本轮最终回答';
const id='req-12345678-1234-1234-1234-123456789abc';
const text=value=>[{type:'text',text:value}];
function records() {
  const row=(seq,type,extra={})=>({type:'event',event:{seq,type,data:{turn:2,step:1,...extra}}});
  return [
    row(10,'turn/start'),row(11,'step/start'),
    row(12,'user/message',{source:{kind:'user',rpcId:id},content:text(ask)}),
    row(13,'assistant/message',{message:{content:text('正在处理')}}),
    row(14,'tool/call'),row(15,'tool/result'),row(16,'step/end'),
    row(17,'step/start',{step:2}),row(18,'assistant/message',{step:2,message:{content:text(answer)}}),
    row(19,'step/end',{step:2}),row(20,'turn/end',{step:2,reason:{kind:'completed'}})
  ];
}

function verify(raw,hubCode=hub,model=trajectory) {
  const {projectWireRecord:parse,mergeTrajectoryItem:merge,mintRequestId}=project(hubCode,model);
  const {available,start,reply}=runInNewContext(stripTypeScriptTypes(raw.replace(/^import .*$/gm,'').replaceAll('export ','')+
    '\n({available:mossTurnAvailable,start:mossTurnStart,reply:mossTurnReply})'),{
    Speaker:{USER:'user',ASSISTANT:'assistant'},TrajectoryKind:{MESSAGE:'message'}
  });
  const events=records();
  const activity=new SessionActivity();
  activity.history(events,true);
  assert.equal(activity.replyForkSeq.get('ev-18'),20);
  const user=parse(events[2]);
  const interim=parse(events[3]);
  const tail=parse(events[8]);
  assert.equal(tail.artifactTurn,2);
  assert.equal(user.promptRequestId,id);
  assert.equal(merge(user,{...user,promptRequestId:undefined}).promptRequestId,id);
  assert.equal(merge({...user,promptRequestId:undefined},user).promptRequestId,id);
  for (const [kind,rpcId] of [['user',mintRequestId()],['user','untrusted'],['retry',id],['schedule',id]]) {
    const record=records()[2];
    record.event.data.source={kind,rpcId};
    assert.equal(parse(record).promptRequestId,kind==='user'&&rpcId!=='untrusted'?rpcId:undefined);
  }
  const previous={...tail,id:'ev-7',artifactTurn:1,body:'历史消息'};
  const base={
    connected:true,selectedSessionId:'s',sessionActionHost:7,visibleCompletedTurn:1,trajectory:[previous],
    running:false,activeRetrySeq:0,archivedSessionIds:[],queued:[],outbox:0,pending:[],replyForkSeq:new Map([['ev-7',9]])
  };
  const turn=start(base,ask,id);
  assert.ok(turn);
  assert.equal(available({...base,trajectory:{get length(){throw Error('入口不扫描历史');}}}),true);
  const finished={...base,visibleCompletedTurn:2,trajectory:[previous,user,interim,tail],replyForkSeq:activity.replyForkSeq};
  const result=(patch={})=>reply({...finished,...patch},turn);
  assert.equal(result().state,'ready');
  assert.equal(result().text,answer);
  assert.equal(result({replyForkSeq:new Map()}).state,'waiting');
  assert.equal(result({replyForkSeq:new Map(),completedReplySeq:activity.replyForkSeq}).state,'ready',
    '非根会话没有再分支权限，成功边界仍然可用');
  assert.equal(result({completedReplySeq:new Map()}).state,'failed','不能用历史分支资格替代缺失的成功边界');
  assert.equal(result({running:true,visibleCompletedTurn:1,queued:[{text:ask}],trajectory:[user]}).state,'waiting');
  {
    // 真机首轮顺序：用户事件 9、三个宿主上下文 10–12、最终助手消息 17。
    const firstBase={...base,trajectory:[],visibleCompletedTurn:0,historyLoading:true,replyForkSeq:new Map()};
    const first=start(firstBase,ask,id);
    const row=(seq,type,extra={})=>({type:'event',event:{seq,type,data:{turn:1,step:1,...extra}}});
    const message=(seq,kind)=>row(seq,'user/message',{source:{kind},content:text('context')});
    const firstRecords=[
      row(8,'turn/start'),row(9,'user/message',{source:{kind:'user',rpcId:id},content:text(ask)}),
      message(10,'runtime-context'),message(11,'skill-catalog'),message(12,'time-context'),
      row(13,'step/start'),row(14,'tool/catalog'),row(15,'system/message'),row(16,'llm/request'),
      row(17,'assistant/message',{message:{content:text(answer)}}),
      row(18,'step/end'),row(19,'turn/end',{reason:{kind:'completed'}})
    ];
    const a=new SessionActivity();
    a.history(firstRecords,true);
    const items=[1,2,3,4,9].map(i=>parse(firstRecords[i]));
    const status=(trajectory)=>reply({...firstBase,historyLoading:false,trajectory,
      visibleCompletedTurn:1,completedReplySeq:a.replyForkSeq},first).state;
    assert.equal(status(items),'ready');
    for (const hostItem of items.slice(1,4)) {
      assert.equal(hostItem.hostContext,true);
      assert.equal(merge(hostItem,hostItem).hostContext,true);
    }
    for (const kind of ['user','schedule','retry','unknown']) {
      assert.equal(status([...items.slice(0,4),parse(message(13,kind)),items[4]]),'blocked');
    }
    for (const override of [{hostContext:true},{internal:true}]) {
      assert.equal(status([...items.slice(0,4),{...items[0],id:'ev-13',...override},items[4]]),'blocked');
    }
  }
  assert.equal(result({pending:[{sessionId:'other'}]}).state,'ready');
  assert.equal(result({trajectory:[{...user,id:'ev-2'},previous,user,tail]}).state,'ready','前插历史不参与');
  assert.equal(result({trajectory:[previous,user,{...user,id:'ev-14',internal:true,humanPrompt:false},tail]}).state,'ready');
  assert.ok(start({...base,historyLoading:true,visibleCompletedTurn:0,trajectory:[]},ask,id));
  assert.equal(start(base,' ',id),undefined);
  assert.equal(start(base,ask,''),undefined);
  for (const patch of [
    {connected:false},{planPending:true},{archivedSessionIds:['s']},{subagentParentId:'parent'},
    {subagentReadOnly:true},{outbox:1},{pending:[{sessionId:''}]},{pending:[{sessionId:'s'}]},
    {goalPhase:'active',goalActivation:'armed'},{goalPhase:'active',goalActivation:''}
  ]) {
    assert.equal(start({...base,...patch},ask,id),undefined);
    assert.equal(result(patch).state,'blocked');
  }
  for (const patch of [{running:true},{queued:[{}]},{activeRetrySeq:11},{historyLoading:true},
    {trajectory:[{...previous,streaming:true}]},{trajectory:[user]}]) {
    assert.equal(start({...base,...patch},ask,id),undefined);
  }
  assert.equal(reply(base,turn).state,'waiting');
  assert.equal(reply({...base,queued:[{text:ask}]},turn).state,'waiting');
  for (const patch of [{running:true},{activeRetrySeq:12},{historyLoading:true},{visibleCompletedTurn:1},
    {trajectory:[user,{...tail,streaming:true}]}]) {
    assert.equal(result(patch).state,'waiting');
  }
  for (const patch of [{sessionActionHost:8},{selectedSessionId:'other'},{queued:[{}]}]) {
    assert.equal(result(patch).state,'blocked');
  }
  for (const patch of [{promptRequestId:mintRequestId()},{promptRequestId:undefined},{humanPrompt:false},
    {userAttachments:[{}]},{body:'消息已编辑'}]) {
    assert.equal(result({trajectory:[{...user,...patch},tail]}).state,'blocked');
  }
  for (const extra of [{...user,id:'ev-15'}, {...user,id:'ev-19',promptRequestId:mintRequestId()}]) {
    assert.equal(result({trajectory:[user,extra,tail]}).state,'blocked');
  }
  for (const patch of [
    {trajectory:[tail]},{trajectory:[user]},{trajectory:[user,interim]},{trajectory:[user,{...tail,internal:true}]},
    {trajectory:[user,{...tail,body:'  '}]},{trajectory:[user,{...tail,artifactTurn:3}]},
    {trajectory:[{...user,id:'ev-21'},tail]},{trajectory:[{...user,id:'ev-1'},tail]},
    {visibleCompletedTurn:3},{replyForkSeq:new Map([['ev-18',18]])}
  ]) {
    assert.equal(result(patch).state,'failed');
  }
  for (const failure of [{stoppedByUser:true},{turnFailure:'interrupted'},{outputLimited:true}]) {
    assert.equal(result({trajectory:[user,tail,{id:'ev-20',internal:true,...failure}]}).state,'failed');
  }
}
verify(source);
if (process.argv.includes('--self-test')) {
  for (const [from,to] of [
    ['item.promptRequestId !== turn.requestId','false'],
    ['!item.humanPrompt','false'],
    ['item.artifactTurn !== turn.expectedTurn','false'],
    ['seq <= turn.afterSeq','false'],
    ['seq <= promptSeq','false'],
    ['end <= answerSeq','false'],
    ["snapshot.goalPhase === 'active'",'false'],
    ['snapshot.queued.length === 0','true'],
    ['snapshot.visibleCompletedTurn > turn.expectedTurn','false'],
    ['if (item.streaming)','if (false)']
  ]) {
    const mutant=source.replace(from,to);
    assert.notEqual(mutant,source);
    assert.throws(()=>verify(mutant),assert.AssertionError,from);
  }
  assert.throws(()=>verify(source,hub.replace('item.promptRequestId = rpcId;', '')),assert.AssertionError);
  assert.throws(()=>verify(source,hub.replace('item.hostContext = true;', '')),assert.AssertionError);
  assert.throws(()=>verify(source.replace('snapshot.completedReplySeq ?? snapshot.replyForkSeq',
    'snapshot.replyForkSeq')),assert.AssertionError);
  assert.throws(()=>verify(source,hub,trajectory.replace('next.promptRequestId ?? previous.promptRequestId',
    'next.promptRequestId')),assert.AssertionError);
}
console.log('PASS MOSS 用户请求标识、当前会话、本轮终稿及审批/插话/目标隔离');
