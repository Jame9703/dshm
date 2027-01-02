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
  const projection = service.match(/^function providerFailureKind\([\s\S]*?^\}/m)[0]+'\n'+service.match(/^export function projectWireRecord\([\s\S]*?^\}/m)[0].replace('export ','');
  const field = (o,k) => o?.[k];
  const project = runInNewContext(stripTypeScriptTypes(projection)+'\nprojectWireRecord',{
    getString:field,getRecord:field,getNumber:field,eventShapeOf:()=>({standalone:false}),
    isAuditEventType:()=>false,isUserAuthoredEvent:()=>false,
    makeItem:(id,kind,at)=>({id,kind,at}),Speaker:{SYSTEM:'system'},TrajectoryKind:{MESSAGE:'message'}
  });
  const retry = (patch={},type='llm/retry') => project({type:'event',event:{type,seq:7,time:9,
    data:{retryId:'chain',turn:1,step:0,retry:2,mode:'normal',maxRetries:3,delayMs:1300,
      failure:{status:429,message:'private /storage/test'},...patch}}});
  const pending = retry();
  assert.equal(pending.internal,true);
  assert.equal(pending.turnFailure,undefined);
  assert.equal(JSON.stringify(pending).includes('private'),false);
  assert.equal(pending.modelRetry.cause,'rate');
  assert.equal(pending.modelRetry.maximum,3);
  assert.equal(retry({mode:'always'}).modelRetry.maximum,0);
  assert.equal(retry({},'llm/retry-started').modelRetry.started,true);
  for (const patch of [{retryId:''},{turn:0},{retry:0},{step:-1},{delayMs:-1},{delayMs:Infinity},
    {maxRetries:1},{mode:'bogus'},{failure:undefined}]) assert.equal(retry(patch),undefined);
  const end = (kind, cause, seq=3) => project({type:'event',event:{type:'turn/end',seq,time:7,
    data:{turn:2,reason:{kind,reason:{kind:cause}}}}});
  const limited = end('max-tokens','user');
  assert.equal(limited?.outputLimited,true);
  assert.equal(limited.internal,true);
  assert.equal(limited.speaker,'system');
  assert.equal(limited.id,'ev-3');
  assert.ok(!limited.stoppedByUser && !limited.turnFailure);
  assert.equal(end('max-tokens','user',0),undefined);
  assert.equal(end('completed','max-tokens'),undefined);
  assert.equal(end('maxTokens','user'),undefined);
  const notice = method(page,'ConversationEntryRow').split("entry.role === 'limit'")[1].split("entry.role === 'failure'")[0];
  assert.match(notice,/mobile_output_limit_hint/);
  assert.doesNotMatch(notice,/Button\(|backgroundColor|openModelHelp|sendDraft|onClick/);
  assert.equal(end('aborted','user').stoppedByUser,true);
  assert.equal(end('aborted','user').internal,true);
  assert.equal(end('interrupted','process').turnFailure,'interrupted');
  for(const args of [['aborted','disposed'],['completed','user'],['aborted','user',-1]]) {
    assert.equal(end(...args),undefined);
  }
  for(const [error,category] of [[{code:'AUTH',message:'Insufficient AI credits to execute new tasks'},'quota'],
    [{code:'ACCOUNT_SIGN_IN_REQUIRED',status:401},'signIn'],[{code:'ACCOUNT_SIGNED_OUT'},'signedOut'],
    [{code:'ACCOUNT_QUOTA',status:403},'quota'],[{code:'TRANSPORT'},'network'],
    [{code:'EMPTY_RESPONSE'},'empty'],[{code:'INVALID_TOOL_ARGUMENTS'},'toolArgs'],
    [{code:'STREAM_CLOSED'},'stream'],[{code:'INTERRUPTED'},'interrupted'],[{status:503},'service'],
    [{code:'AUTH',status:403,message:'Insufficient AI credits to execute new tasks.'},'quota'],
    [{code:'AUTH',status:403,message:'New session request rate exceeded. Please retry later or set up a custom model.'},'rate'],
    [{status:403,message:'Forbidden'},'auth'],
    [{status:429,message:'Insufficient AI credits'},'rate'],
    [{status:503,message:'Insufficient AI credits'},'service'],
    [{code:'TRANSPORT',message:'Insufficient AI credits'},'network'],
    [{status:402},'quota'],[{code:'AUTH'},'auth'],[{status:429},'rate'],[{code:'TIMEOUT'},'network'],[{},'other']]){
    const projected = project({type:'event',event:{type:'turn/end',seq:7,data:{reason:{kind:'error',
      error:{...error,message:(error.message ?? '')+' private-marker'}}}}});
    assert.equal(projected.turnFailure, category);
    assert.ok(!JSON.stringify(projected).includes('private-marker'));
    assert.ok(!projected.stoppedByUser);
  }
  const rateError = {code:'AUTH',status:403,message:'New session request rate exceeded. Please retry later or set up a custom model. private-marker'};
  const rateProjected = project({type:'event',event:{type:'turn/end',seq:7,data:{reason:{kind:'error',error:rateError}}}});
  assert.equal(rateProjected.turnFailure,'rate');
  for (const secret of ['New session request rate exceeded','Please retry later','set up a custom model','private-marker']) {
    assert.ok(!JSON.stringify(rateProjected).includes(secret));
  }
  assert.ok(method(page,'ConversationEntryRow').includes("entry.role === 'stopped'"));
  const recovery = ['latestFailure','failedPrompt','failureActionLive','editFailedPrompt'].map(n=>method(page,n)).join('\n');
  assert.doesNotMatch(recovery,/sendDraft|sendPrompt|retryGeneration|attachLocalFile|setModel/);
  const Failure = runInNewContext(stripTypeScriptTypes('class Recovery {\n'+recovery+'\n}\nRecovery'), {
    needsMask:value=>value.includes('sensitive'),COMPOSER_INPUT_ID_CONVERSATION:'input',$r:key=>key
  });
  const prompt = {role:'user',body:'user message',item:{humanPrompt:true}};
  const failure = {role:'failure',item:{turnFailure:'quota'}};
  const live = {trajectory:[prompt.item,failure.item],attachments:[],pending:[],queued:[],outbox:0};
  const draft = {text:''};
  const ui = Object.assign(new Failure(),{
    sessionInput:draft,snap:live,cachedEntries:[prompt,failure],hub:{snapshot:()=>live},
    archiveBlockStateFor:()=>0,messageSessionCurrent:()=>true,dictationActive:()=>false,
    retryInputClear:()=>true,editSessionInput:value=>{draft.text=value;},syncEditor(){},
    getUIContext:()=>({getFocusController:()=>({requestFocus(){}}),getPromptAction:()=>({showToast(){}})})
  });
  for (const previous of [{...prompt,role:'assistant'}, {...prompt,body:'/run action'}, {...prompt,body:'sensitive'},
    {...prompt,sessionLabels:['other']},{...prompt,item:{humanPrompt:true,userAttachments:[{}]}},
    {...prompt,item:{humanPrompt:true,relayKind:'schedule'}},{...prompt,item:{humanPrompt:false}}]) {
    ui.cachedEntries=[previous,failure];
    assert.equal(ui.failedPrompt(failure),'');
  }
  ui.cachedEntries=[prompt,failure];
  for (const patch of [{running:true},{attachments:[{}]},{outbox:1},{pending:[{}]},{queued:[{}]},{subagentReadOnly:true}]) {
    ui.hub.snapshot=()=>({...live,...patch});
    ui.editFailedPrompt(failure);
    assert.equal(draft.text,'');
  }
  ui.hub.snapshot=()=>live;
  ui.editFailedPrompt({...failure});
  assert.equal(draft.text,'');
  draft.text='  ';
  ui.editFailedPrompt(failure);
  assert.equal(draft.text,'  ');
  draft.text='';
  ui.editFailedPrompt(failure);
  assert.equal(draft.text,prompt.body);
  assert.equal(draft.caret,prompt.body.length);
  const button = method(page,'ConversationStopButton');
  const surface = method(page,'ConversationBarSurface');
  assert.ok(button.includes('this.snap.running && !this.snap.subagentReadOnly'));
  assert.ok(button.includes('.focusOnTouch(false)') && button.includes('.onClick(this.stopHandler())'));
  assert.ok(method(page,'detailTitleBarContent').includes('action: this.stopHandler()'));
  assert.ok(surface.includes('this.ConversationStopButton()') && surface.includes('this.ConversationDictationButton()'));
  assert.ok(surface.includes('ConversationSendButton({') && surface.includes('this.sendDraft()'));
  const send = page.slice(page.indexOf('struct ConversationSendButton {'),page.indexOf('struct MobileAttachmentPreview {'));
  assert.ok(surface.indexOf('this.ConversationStopButton()') > surface.indexOf('ConversationSendButton({'));
  assert.ok(surface.includes('running: this.snap.running,') && surface.includes('pausing: this.stopPending,'));
  assert.ok(surface.includes('steer: this.snap.running && this.busySendSteers()'));
  assert.match(send, /if \(this.running\) \{[\s\S]*?this.composerExpanded && this.ready && !this.pausing[\s\S]*?mobile-chat-busy-send[\s\S]*?} else \{\s*Button[\s\S]*?sys.symbol.arrow_up/);
  assert.ok(send.includes('mobile_queue_steer') && send.includes('mobile_busy_queue'));
  assert.ok(button.includes('.systemMaterial(actionButtonMaterial(this.systemAccentTint()))'));
  assert.equal(button.split('Column().width(16).height(16).borderRadius(4).backgroundColor(Color.White)').length - 1,1);
  assert.ok(button.includes('.width(40).height(40)') && button.includes('mobile_pause_generation'));
  assert.ok(!button.includes('sendDraft') && !button.includes('stop_circle'));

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
async function usageTest(client) {
  const projection = client.match(/^export function projectDevEcoUsage\([\s\S]*?^\}/m)[0].replace('export ','');
  const field = (o,k) => o?.[k];
  const setup = projection+'\nclass Client {\n'+method(client,'devEcoUsage')+'\n}\n({Client, projectDevEcoUsage})';
  const {Client,projectDevEcoUsage:readUsage} = runInNewContext(stripTypeScriptTypes(setup), {
    getString:field,getRecord:field,getNumber:field,getArray:field,getBoolean:field
  });
  assert.equal(readUsage({ok:false,usage:{kind:'credits',balance:0}}),undefined);
  assert.equal(readUsage({ok:true,usage:{kind:'credits'}}),undefined);
  assert.equal(readUsage({ok:true,usage:{kind:'credits',balance:0}}).balance,0);
  assert.equal(readUsage({ok:true,usage:{kind:'credits',balance:42.5}}).balance,42.5);
  assert.deepEqual(Array.from(readUsage({ok:true,usage:{kind:'windows',windows:[
    {name:'每小时',used:4,limit:50},{name:'unexpected',used:1,limit:2},{name:'每周',used:1,limit:0}
  ]}}).periods),['每小时  4 / 50']);
  const calls = [];
  const local={isLoopback:true};
  const api=Object.assign(new Client(),{ address:{isLoopback:false},ensureAuth:async()=>true,
    send:async(path,post)=>{calls.push([path,post]);return {ok:true,usage:{kind:'credits',balance:1}};},
    parseBody:v=>v });
  assert.equal(await api.devEcoUsage(),undefined);
  assert.equal(calls.length,0);
  api.address=local;
  assert.equal((await api.devEcoUsage()).balance,1);
  assert.deepEqual(calls,[['/api/deveco-code/usage',false]]);
  const stale=api.devEcoUsage();
  api.address={isLoopback:true};
  assert.equal(await stale,undefined);
}
const client = read('phone/src/main/ets/mobile/MobileHostClient.ets');
function verifyHelp(page) {
  const methods = ['helpCanReviewGoal','helpCanSelect','goalToggleVisible','activityLabel','requestedPlanRevision','planRevisionTitle','openEntryHelp','offerModelHelp','helpTips','helpCanQuery','hasDevEcoUsage','readingPageVisible'];
  const Help = runInNewContext(stripTypeScriptTypes('(class Help {\n'+methods.map(k=>method(page,k)).join('\n')+'\n})'),
    { $r:id=>id, HubPhase:{LIVE:1},localized:(_,id)=>id,
      ToolState:{FAILED:'failed',REJECTED:'rejected',RUNNING:'running',SUCCESS:'success'} });
  const failure = {id:'ev-7',turnFailure:'network'};
  const snapshot = {selectedSessionId:'test',sessionActionHost:1,connected:true,phase:1,trajectory:[failure],
    models:[{provider:'deveco-code'}],sessionSelection:{provider:'deveco-code'},pending:[],running:false};
  const before = {...snapshot,running:true,trajectory:[]};
  const shown = [];
  const ui=Object.assign(new Help(),{appForegroundActive:true,active:true,detailOpen:true,detailAtBottom:true,
    composerSession:'test',composerHost:'',activeHostId:'',sessionInput:{text:''},sheet:'',scanMode:'',
    snap:snapshot,openModelHelp:key=>shown.push(key),helpReason:'network'});
  for (const patch of [{running:false},{trajectory:[failure]},{historyLoading:true},{selectedSessionId:'other'},
    {sessionActionHost:2}]) ui.offerModelHelp({...before,...patch},snapshot);
  for(const patch of [{pending:[{}]},{trajectory:[{stoppedByUser:true}]},{running:true},{trajectory:[]}])
    ui.offerModelHelp(before,{...snapshot,...patch});
  for(const patch of [{pendingSheetVisible:true},{detailAtBottom:false},{appForegroundActive:false},
    {sessionInput:{text:'draft'}},{sheet:'model'}]) ui.offerModelHelp.call(Object.assign(new Help(),ui,patch),before,snapshot);
  assert.deepEqual(shown,[]);
  ui.offerModelHelp(before,snapshot);
  assert.deepEqual(shown,['network']);
  const row = {key:'retry:7#2', role:'retry', item:{modelRetry:{cause:'rate'}}};
  ui.entriesReady = true;
  ui.cachedEntries = [row];
  ui.openEntryHelp({...row, key:'retry:7#1'});
  ui.openEntryHelp({...row, item:{modelRetry:{cause:'quota'}}});
  ui.cachedEntries = [];
  ui.openEntryHelp(row);
  assert.deepEqual(shown,['network','rate']);
  for(const [kind,first] of Object.entries({network:'network',quota:'limit',auth:'access',rate:'rate',
    service:'service',stream:'resume',empty:'resume',signIn:'access',signedOut:'access'})){
    const tips=ui.helpTips(kind);
    assert.equal(tips[0],'app.string.mobile_help_'+first);
    assert.equal(new Set(tips).size,3);
  }
  assert.equal(ui.helpCanQuery(),true);
  ui.helpReason='interrupted';
  ui.archiveBlockStateFor=()=>0;
  ui.getUIContext=()=>({getHostContext:()=>({})});
  snapshot.sessionModelSelectable=true;
  snapshot.goalText='Test';
  snapshot.goalId='g';
  snapshot.goalPhase='active';
  assert.equal(ui.helpCanQuery(),false);
  assert.equal(ui.helpCanSelect(),false);
  assert.equal(ui.helpCanReviewGoal(),true);
  assert.equal(ui.helpTips('interrupted')[2],'app.string.mobile_interrupted_next');
  snapshot.running=true;
  assert.equal(ui.helpCanReviewGoal(),false);
  snapshot.running=false;
  snapshot.goalPhase='complete';
  assert.equal(ui.helpCanReviewGoal(),false);
  assert.equal(ui.helpTips('interrupted')[2],'app.string.mobile_interrupted_complete');
  for(const [state,reason,expected] of [['failed','The tool call was interrupted after it was recorded, but no result','interrupted_review'],
    ['failed','PLAN_REVISION_REQUESTED','revision_requested'],['failed','bad','plan_unsuccessful'],
    ['rejected','','plan_rejected'],['running','','plan_waiting'],['success','','plan_reviewed']]){
    assert.equal(ui.activityLabel({toolName:'exit_plan_mode',toolState:state,toolOutput:reason},false),'app.string.mobile_'+expected);
  }
  assert.equal(ui.activityLabel({toolName:'exit_plan_mode',toolState:'failed',questionAborted:true,
    toolOutput:'Error: ask_user_question was aborted before the user answered'},false),'app.string.mobile_plan_review_cancelled');
  assert.equal(ui.activityLabel({toolName:'exit_plan_mode',toolState:'failed',toolOutput:'ASK_ABORTED'},false),
    'app.string.mobile_plan_unsuccessful');
  assert.equal(ui.activityLabel({toolName:'exit_plan_mode',toolState:'failed',
    toolOutput:'Error: The user chose to keep planning; revise the plan and present it again.\n[PlanModeError]'},false),
    'app.string.mobile_plan_kept', '未填写意见继续规划与文字修订分开记录');
  assert.equal(ui.activityLabel({toolName:'exit_plan_mode',toolState:'failed',
    toolOutput:'The user chose to keep planning; their feedback: revise the plan and present it again.\n[PlanModeError]'},false),
    'app.string.mobile_revision_requested', '反馈正文里的提示词不改变文字修订文案');
  assert.equal(ui.activityLabel({toolName:'exit_plan_mode',toolState:'success',
    toolOutput:'Plan approved — plan mode exited; carry out the plan starting with your next step.'},false),
    'app.string.mobile_plan_approved');
  assert.equal(ui.activityLabel({toolName:'exit_plan_mode',toolState:'success',
    toolOutput:'The user dismissed the plan review to reply in their own words; plan mode remains active.'},false),
    'app.string.mobile_plan_discussed');
  for (const [toolName,key] of [['get_goal','read'],['update_goal','updated']]) {
    assert.equal(ui.activityLabel({toolName,toolState:'success'},false),'app.string.mobile_plan_goal_'+key);
  }
  ui.helpReason='network';
  ui.activeHostId='remote';
  assert.equal(ui.helpCanQuery(),false);
  ui.activeHostId='';
  snapshot.sessionSelection.provider='other';
  assert.equal(ui.helpCanQuery(),false);
  assert.equal((method(page,'ModelHelpContent').match(/systemMaterial\(actionButtonMaterial/g)||[]).length,3);
}
function verifyTimer() {
  const code = shell.slice(shell.indexOf('struct MobileRetryCountdown'),shell.indexOf('  build() {',shell.indexOf('struct MobileRetryCountdown')))
    .replace('struct ', 'class ').replace(/@(State|Prop) /g,'')+'}\nMobileRetryCountdown';
  let now = 500, next, delay;
  const Clock = runInNewContext(stripTypeScriptTypes(code),{Date:{now:()=>now},setTimeout:(cb,ms)=>{
    next=cb;delay=ms;return 1;},clearTimeout:()=>{next=undefined;}});
  const clock = Object.assign(new Clock(),{deadline:2900});
  clock.aboutToAppear();
  assert.equal(clock.seconds,3);
  assert.equal(delay,400);
  now+=delay;next();
  assert.equal(clock.seconds,2);
  clock.aboutToDisappear();
  assert.equal(next,undefined);
  now=2300;
  clock.aboutToAppear();
  assert.equal(clock.seconds,1);
  now=3000;
  const cb=next;
  next=undefined;
  cb();
  assert.equal(clock.seconds,0);
  assert.equal(next,undefined);
}
function checkOneShot(page) {
  const surface = page.slice(page.indexOf('struct ConversationSendButton {'),page.indexOf('struct MobileAttachmentPreview {'));
  assert.ok(surface.includes('LongPressGesture({ duration: 460, repeat: false })'));
  assert.ok(surface.includes('!this.held && !this.choicesVisible'));
  assert.ok(surface.includes('focusable: false') && surface.includes('systemMaterial: adaptiveMaterial('));
  const code = ['class Host {', method(page,'prepareBusySend'), '}', 'class Control {',
    ...['openChoices','dismissChoices','choose'].map(name=>method(surface,name)), '} ({Host,Control})'].join('\n');
  const {Host,Control}=runInNewContext(stripTypeScriptTypes(code));
  const setup=()=>{
    const calls=[];
    const live={connected:true,running:true,visibleCompletedTurn:7};
    const host=Object.assign(new Host(),{appForegroundActive:true,composerKey:'a',connectGeneration:1,
      sessionInput:{version:4,text:'draft'},snap:{...live},revision:2,archiveSendBlocked:()=>false,
      hub:{snapshot:()=>live,mobileAttachmentDraftRevision:()=>host.revision},
      messageSessionCurrent:(key,gen)=>key===host.composerKey && gen===host.connectGeneration,
      sendDraft:async steer=>{calls.push(steer);}});
    const btn=Object.assign(new Control(),{ready:true,running:true,prepareChoice:()=>host.prepareBusySend()});
    return {calls,live,host,btn};
  };
  for(const steer of [true,false]){
    const {calls,btn}=setup();
    btn.openChoices();
    assert.equal(btn.held,true);
    assert.equal(btn.choicesVisible,true);
    assert.equal(calls.length,0);
    btn.choose(steer); btn.choose(!steer);
    assert.deepEqual(calls,[steer]);
  }
  for(const invalidate of [f=>f.btn.dismissChoices(),f=>f.host.revision++,f=>f.host.sessionInput.version++,
    f=>f.host.sessionInput={...f.host.sessionInput},f=>f.live.visibleCompletedTurn++,f=>f.live.running=false,
    f=>f.live.connected=false,f=>f.host.stopPending=true,f=>f.host.connectGeneration++,f=>f.host.composerKey='b',
    f=>f.host.archiveSendBlocked=()=>true,f=>f.host.appForegroundActive=false,f=>f.host.pendingSheetVisible=true]){
    const f=setup(); f.btn.openChoices(); invalidate(f); f.btn.choose(true); assert.equal(f.calls.length,0);
  }
  const command=setup();
  command.host.sessionInput.text=' /plan';
  command.btn.openChoices();
  assert.equal(command.btn.choicesVisible,false);
}
checkOneShot(shell);
verifyTimer();
verifyHelp(shell);
await usageTest(client);
await verify(shell,hub);
if (process.argv.includes('--self-test')) {
  assert.throws(()=>verifyHelp(shell.replace("if (this.helpReason === 'interrupted') { return false; }",'')),assert.AssertionError);
  assert.throws(()=>verifyHelp(shell.replace('previous.trajectory.some((row: TrajectoryItem): boolean => row.id === tail.id)','false')),assert.AssertionError);
  await assert.rejects(usageTest(client.replace('!source?.isLoopback || ','')),assert.AssertionError);
  for (const [from,to] of [['running: this.snap.running,\n            pausing: this.stopPending,','running: false,'],
    ['if (this.composerExpanded && this.ready && !this.pausing)', 'if (true)'],
    ['this.stopPending || !this.messageSessionCurrent','!this.messageSessionCurrent'],
    ['latest.visibleCompletedTurn !== completed','false'], ['.onClick(this.stopHandler())',''],
    ['.width(16).height(16).borderRadius(4).backgroundColor(Color.White)','.width(16).height(16).backgroundColor(Color.White)']]) {
    await assert.rejects(verify(shell.replace(from,to),hub),assert.AssertionError);
  }
  await assert.rejects(verify(shell.replace('this.sessionInput.text.length || this.sessionInput.restoredNeedsAttachments', 'this.sessionInput.restoredNeedsAttachments'),hub),assert.AssertionError);
  await assert.rejects(verify(shell,hub.replace("getString(getRecord(reason, 'reason'), 'kind') === 'user'",'true')),assert.AssertionError);
  await assert.rejects(verify(shell,hub.replace("getString(reason, 'kind') === 'max-tokens'",'false')),assert.AssertionError);
  await assert.rejects(verify(shell,hub.replace("this.record('cancel accepted');","this.running = false;")),assert.AssertionError);
}
console.log('PASS direct stop, draft and queue controls, duplicate taps and stale callbacks');
