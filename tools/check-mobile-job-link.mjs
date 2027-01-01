#!/usr/bin/env node
/** 后台任务入口仅绑定同一会话的当前任务；历史通知只渲染，不控制进程。 */
import assert from 'node:assert/strict';
import { SessionActivity, compileActivity, activitySource } from './lib/mobile-session-activity.mjs';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
const read=path=>readFileSync(new URL('../'+path, import.meta.url),'utf8');
const mobile=name=>read('phone/src/main/ets/mobile/Mobile'+name+'.ets');
const code=mobile('CommandResult');
const shell=mobile('Shell');
function test(model, page) {
  const method=name=>page.match(new RegExp('^  private '+name+'\\([\\s\\S]*?^  \\}', 'm'))?.[0];
  const source=[read('connection/src/main/ets/protocol/JsonValue.ets'),mobile('SecretDisplay'),mobile('Ansi'),model,
    'class Shell {',method('inlineToolResultCurrent'),method('toolDetailCurrent'),method('toolDetailOpen'),
    method('clearToolDetail'),method('launchTarget'),method('inspectLaunchedJob'),
    method('openBackgroundJobOutput'),method('backgroundJobOutputKey'),
    '}','({launchJob,jobNoticeResult,Shell})'].join('\n').replace(/^import .*;$/gm,'').replaceAll('export ','');
  const {launchJob,jobNoticeResult,Shell}=runInNewContext(stripTypeScriptTypes(source),{
    ToolState:{SUCCESS:'ok'},TrajectoryKind:{TOOL:'tool',MESSAGE:'message'}
  });
  const id='bash-0033445566778899';
  const command='echo demo';
  const job={id,kind:'bash',label:command,owner:'first',jobScope:3,startedAt:41,canObserve:true};
  const call={id:'ev-call-root',callId:'root',kind:'tool',toolName:'bash',toolState:'ok',toolOutput:'started background job '+id,
    toolArgs:JSON.stringify({command,run_in_background:true}),toolCallTurn:1,toolSuccessTurn:1,cardCall:true,toolSingleText:true};
  assert.equal(launchJob(call,'first',[job]),job);
  for(const patch of [{id:'ignored'},{kind:'message'},{toolName:'pwsh'},{toolCallTurn:2},{toolSingleText:false},
      {cardCall:false},{toolDiffStatus:'nested'},{streaming:true},{toolState:'failed'},
      {toolArgs:JSON.stringify({command,run_in_background:false})},{toolOutput:'extra '+call.toolOutput}]){
    assert.equal(launchJob({...call,...patch},'first',[job]),undefined,JSON.stringify(patch));
  }
  for(const patch of [{owner:undefined},{owner:'second'},{id:'other'},{kind:'pwsh'},{label:'another'},{jobScope:undefined},{canObserve:false}]){
    assert.equal(launchJob(call,'first',[{...job,...patch}]),undefined,JSON.stringify(patch));
  }
  const clicked=[];
  const snap={connected:true,jobs:[job],trajectory:[call],selectedSessionId:'first',sessionActionHost:2};
  const host={revision:2};
  const ui=Object.assign(new Shell(),{activeHostId:'local',composerHost:'local',composerKey:'k1',composerSession:'first',
    connectGeneration:1,messageWorkspace:'/a',appForegroundActive:true,pendingSheetVisible:false,snap,sheet:'toolDetail',
    toolDetailItem:call,toolDetailTicket:5,toolDetailRaw:false,toolDetailBodyHeight:0,toolDetailOwner:'k1',
    toolDetailGeneration:1,toolDetailHost:'local',toolDetailHostRevision:2,toolDetailSession:'first',
    messageSessionCurrent:(key,generation)=>ui.composerKey===key && generation===ui.connectGeneration,
    isToolExpanded:()=>true,openTurnPanel:name=>{ui.sheet=name;ui.turnPanelOwner=ui.composerKey;ui.turnPanelGeneration=ui.connectGeneration;},
    hub:{matchesJobCall:(row,id)=>id==='root' && row.owner==='first',snapshot:()=>snap,
      terminalHostRevision:()=>host.revision,openJobOutput:row=>{clicked.push(row);return true;}}});
  const tap=ui.inspectLaunchedJob(call,job);
  assert.equal(clicked.length,0);
  for(const patch of [{appForegroundActive:false},{composerSession:'other'},{connectGeneration:4},{activeHostId:'remote'},
    {sheet:'other'},{pendingSheetVisible:true},{messageWorkspace:'/else'}]){
    const prev={...ui};Object.assign(ui,patch);tap();Object.assign(ui,prev);
  }
  for(const patch of [{toolDetailItem:{...call}},{toolDetailTicket:0},{toolDetailOwner:'other'},
      {toolDetailGeneration:2},{toolDetailHost:'remote'},{toolDetailSession:'other'},
      {toolDetailHostRevision:-1},{toolDetailHostRevision:3}]){
    const prev={...ui};Object.assign(ui,patch);tap();Object.assign(ui,prev);
  }
  const session=snap.selectedSessionId;snap.selectedSessionId='other';tap();snap.selectedSessionId=session;
  const revision=host.revision;host.revision=3;tap();host.revision=revision;
  const actionHost=snap.sessionActionHost;snap.sessionActionHost=3;tap();snap.sessionActionHost=actionHost;
  const trajectory=snap.trajectory;snap.trajectory=[];tap();snap.trajectory=trajectory;
  for(const patch of [{startedAt:55},{jobScope:7}]){snap.jobs=[{...job,...patch}];tap();}
  snap.jobs=[job];
  const matches=ui.hub.matchesJobCall;
  ui.hub.matchesJobCall=()=>false; tap(); ui.hub.matchesJobCall=matches;
  assert.deepEqual(clicked,[]);
  snap.jobs=[job];tap();tap();
  assert.equal(ui.sheet,'backgroundJobs');assert.deepEqual(clicked,[job]);
  clicked.length=0;ui.sheet='toolDetail';ui.clearToolDetail();tap();
  assert.equal(ui.sheet,'toolDetail');assert.deepEqual(clicked,[]);
  const notice={kind:'message',relayKind:'tool-jobs',progress:'bash echo demo [status: completed, exit code: 0]',
    body:'background job '+id+' (bash: echo demo) finished [status: completed, exit code: 0]. Output:\ndemo\n[stderr]\ndemo'};
  const result=jobNoticeResult(notice);
  assert.equal(result.output,'demo');assert.equal(result.command,command);assert.equal(result.repeated,true);
  assert.equal(jobNoticeResult({...notice,body:notice.body+'!'}).output,'demo\n[stderr]\ndemo!');
  assert.equal(jobNoticeResult({...notice,body:notice.body.replace('Output:\n','Output:\nsk-123456789012345678901234')}).output.includes('123456789012345678901234'),false);
  for(const patch of [{relayKind:''},{internal:true},{humanPrompt:true},{streaming:true},{progress:'other'},{body:'demo'}]){
    assert.equal(jobNoticeResult({...notice,...patch}),undefined);
  }
}
function verifyBindings(Activity) {
  const job={id:'bash-0033445566778899',kind:'bash',label:'echo demo',startedAt:41,owner:'one'};
  const registration={seq:1,type:'job/registered',data:{jobId:job.id,owner:job.owner,kind:job.kind,label:job.label,
    startedAt:job.startedAt,toolCall:{callId:'root',rootCallId:'root'}}};
  for (const type of ['job/registered','job/settled']) {
    for (const live of [true,false]) {
      const activity=new Activity();
      const event={...registration,type};
      assert.equal(activity.matchesJobCall(job,'root'),false);
      if (live) activity.event(event); else activity.history([{type:'event',event}],true);
      assert.equal(activity.matchesJobCall(job,'root'),true);
      assert.equal(activity.matchesJobCall(job,'other'),false);
      for (const patch of [{owner:'other'},{label:'echo other'},{startedAt:42},{kind:'pwsh'},{id:'bash-other'}]){
        assert.equal(activity.matchesJobCall({...job,...patch},'root'),false);
      }
      activity.event({...event,seq:2,data:{...event.data,startedAt:55}});
      assert.equal(activity.matchesJobCall(job,'root'),false);
      assert.equal(activity.matchesJobCall({...job,startedAt:55},'root'),false);
    }
  }
  const nested=new Activity();
  nested.event({...registration,data:{...registration.data,toolCall:{callId:'leaf',rootCallId:'root'}}});
  assert.equal(nested.matchesJobCall(job,'leaf'),false);
}
verifyBindings(SessionActivity);
test(code,shell);
if(process.argv.includes('--self-test')){
  for(const key of ["call !== getString(tool, 'rootCallId')", "previous !== undefined && previous !== identity"]){
    assert.ok(activitySource.includes(key));
    assert.throws(()=>verifyBindings(compileActivity(activitySource.replace(key,'false')).SessionActivity),assert.AssertionError);
  }
  for(const [src,key,to] of [[code,'job.owner === session && '],[code,'job.label === command && '],
    [code,'item.toolCallTurn !== item.toolSuccessTurn ||'],[code,'item.humanPrompt ||'],
    [shell,'this.hub.matchesJobCall(row, item.callId)'],
    [shell,'this.toolDetailItem === item && this.toolDetailCurrent(this.toolDetailTicket)','this.toolDetailItem === item'],
    [shell,'this.sheet === \'toolDetail\' && ticket > 0 && ticket === this.toolDetailTicket','this.sheet === \'toolDetail\' && ticket === this.toolDetailTicket'],
    [code,'item.streaming || item.internal ||'],[shell,'row.startedAt !== job.startedAt'],
    [shell,'row.jobScope !== job.jobScope'],[shell,'return this.messageWorkspace === root && this.activeHostId === host &&','return this.activeHostId === host &&']]){
    const mutant=src.replace(key,to ?? (key.startsWith('this.hub.matchesJobCall')?'true':key.endsWith(' &&')||key.endsWith(' && ')||key.endsWith('||')?'':'false'));
    assert.notEqual(mutant,src,key);
    assert.throws(()=>test(src===code?mutant:code,src===shell?mutant:shell),assert.AssertionError,key);
  }
}
console.log('PASS 后台任务定位、只读通知、独立输出与过期操作隔离');
