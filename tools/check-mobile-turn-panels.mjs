#!/usr/bin/env node
/** 实际控制器回放。没有连接、真实聊天、权限选择或系统剪贴板。 */
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';
import {compileActivity,activitySource} from './lib/mobile-session-activity.mjs';

const read=n=>readFileSync(new URL('../phone/src/main/ets/mobile/'+n+'.ets',import.meta.url),'utf8');
const shell=read('MobileShell'), panels=read('MobileTurnPanels');
const rosterSource = readFileSync(new URL('../appstate/src/main/ets/model/SubagentRoster.ets', import.meta.url),'utf8');
const buildSubagentRoster = runInNewContext(stripTypeScriptTypes(rosterSource.replaceAll('export ','')+
  '\nbuildSubagentRoster',{mode:'transform'}));
const hubSource=readFileSync(new URL('../appstate/src/main/ets/store/SessionHub.ets',import.meta.url),'utf8');

function member(text,name) {
  const m=text.match(new RegExp('^  (?:private )?(?:async )?'+name+'\\([\\s\\S]*?^  \\}', 'm'));
  assert.ok(m,name);
  return m[0];
}
function functions(source,name) {
  const m=source.match(new RegExp('function '+name+'\\([\\s\\S]*?^\\}', 'm'));
  assert.ok(m,name);
  return m[0];
}

async function verifyQueueAttachments(real,view,q){
  const {Panel,queueBody,queueAttachmentKey:key}=real;
  const image={kind:'image',name:'图.png',bytes:23,mediaType:'image/png',previewable:true};
  const file={kind:'file',name:'文档.pdf',bytes:0,mediaType:'application/pdf'};
  const item={...q,text:'summary',editableText:undefined,attachmentBody:'',attachmentRevision:3,
    attachments:[file,image,{...image},{...image,previewable:false}]};
  const clone=structuredClone(item);
  const uri='data:image/png;base64,AA==';
  const loads=[];
  const panel=Object.assign(new Panel(),{items:[clone],active:true,expandedThumbnail:'',
    loadThumbnail:async(row,index)=>{loads.push([row,index]);return uri;}});
  assert.equal(queueBody(q),q.text);
  assert.equal(queueBody(item),'');
  assert.equal(queueBody({...item,attachmentBody:'正文'}),'正文');
  assert.equal(queueBody({...item,attachmentBody:file.name,attachments:[file]}),'');
  assert.equal(panel.current(item),true,'Prop 深拷贝仍可按版本匹配');
  assert.equal(key(item,1),key(clone,1));
  assert.notEqual(key(item,1),key(item,2),'同名图片按原始附件下标区分');
  for(const change of [{queueOwner:9},{id:'other'},{attachmentRevision:4}]){
    const changed={...item,...change};
    assert.notEqual(key(item,1),key(changed,1));
    assert.equal(panel.current(changed),false);
    assert.equal(await panel.thumbnail(changed,1),'');
  }
  panel.startEdit(item);
  assert.equal(panel.editItem,undefined);
  for(const index of [0,3,4,-1]){
    assert.equal(await panel.thumbnail(item,index),'');
    panel.toggleThumbnail(item,index);
    assert.equal(panel.expandedThumbnail,'');
  }
  assert.equal(await panel.thumbnail(item,1),uri);
  panel.toggleThumbnail(item,1);
  assert.equal(panel.expandedThumbnail,key(item,1));
  panel.toggleThumbnail(item,1);
  assert.equal(panel.expandedThumbnail,'');
  assert.deepEqual(loads,[[item,1]],'放大和收起不另取原图');
  for(const source of ['file:///a.png','https://example.invalid/a','data:image/svg+xml;base64,AA==','']){
    panel.loadThumbnail=async()=>source;
    assert.equal(await panel.thumbnail(item,1),'');
  }
  panel.loadThumbnail=async()=>uri;
  const request=panel.thumbnail(item,2);
  panel.items=[{...clone,attachmentRevision:4}];
  assert.equal(await request,'','同名同大小图片替换后丢弃旧回包');
  panel.items=[clone];
  const closing=panel.thumbnail(item,1);
  panel.active=false;
  assert.equal(await closing,'');
  assert.match(view,/ForEach\(item\.attachments \?\? \[\],[\s\S]*?this\.QueueAttachment\(item, file, index\)/);
  assert.match(view,/JSON\.stringify\(\[item\.queueOwner, item\.id, item\.placement,[^\]]*item\.attachmentRevision\]/);
  const tile=member(view,'QueueAttachment');
  assert.match(tile,/MobileThumbnail\(\{[\s\S]*?identity: queueAttachmentKey\(item, index\)/);
  assert.match(tile,/load: .*this\.thumbnail\(item, index\)/);
  assert.match(tile,/onOpen: .*this\.toggleThumbnail\(item, index\)/);
  assert.match(tile,/Image\(fileArtwork\(file\.name,/);
  assert.match(tile,/if \(file\.bytes >= 0\)[\s\S]*?formatBytes\(file\.bytes\)/);
}

async function verifyQueueReturn(Panel,view,q) {
  assert.match(view, /@Watch\('onItemsChanged'\)\s+items:/);
  assert.match(view, /mobile_queue_copy[\s\S]*?copyMobileText\(this\.getUIContext\(\), this\.draft\)/);
  const draft='  草稿\n第二行 🚀  ';
  const setup=(accept=true)=>{
    const returned=[];
    const panel=Object.assign(new Panel(),{items:[{...q}],active:true,running:true,busy:'',failed:false,
      returnBlocked:false,returnEdit(item,text){
        returned.push([item,text]);
        if(returned.length===1) panel.onItemsChanged();
        return accept;
      }});
    panel.startEdit(q);
    panel.draft=draft;
    const update=items=>{panel.items=items;panel.onItemsChanged();};
    return {panel,returned,update};
  };
  for(const items of [[],[{...q,placement:'steering'}],[{...q,id:'other'}]]){
    const {panel,returned,update}=setup();
    update(items);update(items);
    assert.deepEqual(returned,[[q,draft]],'离队或转为引导后仅回填一次，保留空格与换行');
    assert.equal(panel.editItem,undefined);
    assert.equal(panel.draft,'');
  }
  for(const result of ['saved','failed','threw']){
    const {panel,returned,update}=setup();
    const pending=Promise.withResolvers();
    panel.perform=()=>pending.promise;
    const saving=panel.run('edit',q);
    assert.equal(panel.busy,q.id);
    update([]);
    assert.deepEqual(returned,[],'保存尚未结束，先等待保存结果');
    assert.equal(panel.draft,draft);
    if(result==='threw') pending.reject(new Error('save failed'));
    else pending.resolve(result==='saved');
    await saving;
    assert.equal(panel.busy,'');
    const expected=result==='saved'?[]:[[q,draft]];
    assert.deepEqual(returned,expected,'保存完成后无需等下一次队列变化');
    update([]);
    assert.deepEqual(returned,expected);
    assert.equal(panel.editItem,undefined);
  }
  for(const change of [{text:'B'},{editableText:'B'},{queueOwner:2}]){
    const {panel,returned,update}=setup();
    update([{...q,...change}]);
    assert.deepEqual(returned,[],'同 id 的队列项有变化时不得覆盖');
    assert.equal(panel.draft,draft);
    assert.equal(panel.current(q),false);
  }
  for(const value of [q.editableText,'  \n']){
    const {panel,returned,update}=setup();
    panel.draft=value;
    update([]);
    assert.deepEqual(returned,[]);
    assert.equal(panel.editItem,undefined);
  }
  {
    const {panel,returned,update}=setup();
    panel.closeEdit();
    update([]);
    assert.deepEqual(returned,[],'用户主动取消后不回填');
  }
  {
    const {panel,returned,update}=setup();
    panel.perform=async op=>{update([]);return op==='remove';};
    await panel.run('remove',q);
    update([]);
    assert.deepEqual(returned,[],'主动删除成功后不回填');
    assert.equal(panel.editItem,undefined);
  }
  {
    const {panel,returned,update}=setup(false);
    update([]);update([]);
    assert.deepEqual(returned,[[q,draft]],'拒绝回填后不重复尝试');
    assert.equal(panel.editItem,q);
    assert.equal(panel.current(q),false);
    assert.equal(panel.draft,draft,'保留原文供复制');
    panel.closeEdit();
    update([q]);
    panel.startEdit(q);
    panel.draft='another';
    update([]);
    assert.deepEqual(returned,[[q,draft],[q,'another']],'新一轮编辑可再次回填');
  }
  {
    const {panel,returned,update}=setup();
    panel.active=false;
    update([]);
    assert.deepEqual(returned,[],'已关闭面板不回填');
  }
}

function verifyComposerReturn(body,hubText) {
  assert.match(body,/returnEdit: .*=> this\.returnQueuedEdit\(item, draft\)/);
  const {SessionActivity}=compileActivity(activitySource);
  const {Hub,Shell}=runInNewContext(stripTypeScriptTypes([
    read('MobileReferenceEditor').replace(/^export /gm,''),
    'class Hub{',member(hubText,'canReturnQueuedEdit'),'}',
    'class Shell{',...['messageSessionCurrent','archiveBlockStateFor','archiveSendBlocked','returnQueuedEdit']
      .map(name=>member(body,name)),'}','({Hub,Shell})'
  ].join('\n')),{$r:key=>key});
  const draft=' 编辑后\n保留空格 🚀 ';
  function setup(){
    const activity=new SessionActivity();
    const item={id:'f',queueOwner:activity.queueOwner,placement:'queued',text:'A',editableText:'A'};
    const live={selectedSessionId:'session',connected:true,subagentParentId:'',subagentReadOnly:false,
      queued:[],archivedSessionIds:[],attachments:[]};
    const hub=Object.assign(new Hub(),{selectedSessionId:'session',activity,unaryReady:true,controlReady:true,archivedIds:[],
      selectedSubagentParentId:'',snapshot:()=>live});
    const writes=[];
    const ctl=Object.assign(new Shell(),{hub,snap:{...live},active:true,detailOpen:true,sheet:'turnQueue',
      appForegroundActive:true,composerKey:'A',turnPanelOwner:'A',composerSession:'session',
      activeHostId:'h',composerHost:'h',connectGeneration:42,turnPanelGeneration:42,
      featureSheetVisible:true,sessionInput:{text:'',caret:0,draftHost:'h',draftSession:'session'},dictationActive:()=>false,
      editSessionInput(text){writes.push(text);this.sessionInput.text=text;},
      syncEditor(){this.synced=this.sessionInput.text;},
      getUIContext:()=>({getPromptAction:()=>({showToast(){}})})});
    return {ctl,hub,live,item,writes};
  }
  const wire='@[已有](dsh-session:IjEi)';
  for(const steering of [false,true]){
    const {ctl,hub,item,writes}=setup();
    const prefix=steering?wire:'';
    ctl.sessionInput.text=prefix;
    hub.activity.queued=[{...item,id:'other'}];
    if(steering) hub.activity.queued.push({...item,placement:'steering'});
    const text=steering?'@[新增](dsh-session:IjIi)\uE100\uFFFC\uE11D':draft;
    const expected=steering?wire+'\n@新增':draft;
    assert.equal(ctl.returnQueuedEdit(item,text),true);
    assert.deepEqual(writes,[expected],'保留原有引用，仅将新内容作为纯文本追加一次');
    assert.equal(ctl.sessionInput.caret,expected.length);
    assert.equal(ctl.synced,expected);
  }
  function blocked(name,change,text=draft){
    const state=setup();
    const {ctl,item,writes}=state;
    ctl.sessionInput.text=wire;
    change(state);
    assert.equal(ctl.returnQueuedEdit(item,text),false,name);
    assert.deepEqual(writes,[],name);
    assert.equal(ctl.sessionInput.text,wire);
    assert.equal(ctl.sessionInput.caret,0);
  }
  for(const [target,fields] of [
    ['ctl',{active:false,turnPanelOwner:'other',turnPanelGeneration:41,activeHostId:'other',sheet:'',
      featureSheetVisible:false,sheetDismissing:true,sending:true,attachBusy:true,dictationActive:()=>true}],
    ['hub',{unaryReady:false,controlReady:false,selectedSessionId:'other',selectedSubagentParentId:'parent',
      archivedIds:['session']}],
    ['live',{selectedSessionId:'other',archivedSessionIds:['session']}],
    ['item',{id:'',placement:'steering',editableText:undefined,queueOwner:undefined}]
  ]){
    for(const [key,value] of Object.entries(fields)){
      blocked(target+'.'+key,state=>{state[target][key]=value;});
    }
  }
  for(const key of ['draftHost','draftSession']) blocked(key,({ctl})=>{ctl.sessionInput[key]='other';});
  for(const [key,value] of Object.entries({connected:false,subagentReadOnly:true,archivedSessionIds:['session']})){
    blocked('snap.'+key,({ctl})=>{ctl.snap[key]=value;});
  }
  blocked('切换后返回同会话，旧队列已失效',({hub})=>{hub.activity=new SessionActivity();});
  blocked('同 id 尚未离队',({hub,item})=>{hub.activity.queued=[{...item,text:'changed'}];});
  for(const text of ['A',' \n','\uE100\uFFFC']) blocked('无新文本',()=>{},text);
}

async function verify(body,view,model) {
  const {SessionActivity}=compileActivity(model);
  const real=runInNewContext(stripTypeScriptTypes([
    read('MobileSecretDisplay').replaceAll('export ', ''),
    functions(view,'todoSummary'),functions(view,'sameQueuedVersion'),
    ...['queueBody','queueAttachmentKey','queuePreviewable'].map(n=>functions(view,n)),
    'class Panel{',...['current','thumbnail','toggleThumbnail','startEdit','closeEdit','onItemsChanged','run','queuedCount','steerAll','confirmRemove'].map(n=>member(view,n)),'}',
    'class Shell{',member(body,'todoSubtitle'),...['quoteAction','messageSessionCurrent','returnToParent','changeQueued','agentPanelRoot','agentPanelRows','agentHasChildren','toggleAgentBranch','openRosterChild','openChild','decidePending','locateMessage','clearLocatedMessage'].map(n=>member(body,n)),'}',
    '({Panel,Shell,todoSummary,queueBody,queueAttachmentKey})'
  ].join('\n')),{Light:{DANGER:'danger'},QUEUE_BATCH_BUSY:'batch',Speaker:{ASSISTANT:'assistant'}, TrajectoryKind:{MESSAGE:'message'},PendingKind:{APPROVAL:'approval'},
    buildSubagentRoster,
    TAB_TASKS:'tasks',COMPOSER_INPUT_ID_CONVERSATION:'qa',getContext:()=>null,$r:key=>key,localized:(_,key)=>key.split('_').at(-1),ScrollAlign:{START:'s'},
    ConversationFrame:class { constructor(run){this.run=run;} },setTimeout:()=>1,clearTimeout(){} });
  const item=(content,status)=>({content,status});
  const todoPage = Object.assign(new real.Shell(),{snap:{todos:[]}});
  assert.equal(todoPage.todoSubtitle(),'');
  const sample = 'sk-' + 'x1'.repeat(16);
  todoPage.snap.todos = [item('A','completed'), item(sample,'in_progress'), item('C','in_progress'),item('D','pending')];
  assert.equal(todoPage.todoSubtitle(),'done 1 · active 2 · pending 1');
  assert.match(real.todoSummary(todoPage.snap.todos),/^1\/4  \+1  sk-.*\*$/);
  assert.ok(!real.todoSummary(todoPage.snap.todos).includes(sample));
  assert.equal(todoPage.snap.todos[1].content,sample);
  todoPage.snap.todos = [item('A','completed')];
  assert.equal(todoPage.todoSubtitle(),'done 1');
  const first=[item('A','completed'),item('B','in_progress')];
  const finished=[item('A','completed'),item('B','completed')];
  const ev=(seq,type,todos)=>({seq,type,data:{todos}});
  const a=new SessionActivity();
  a.event(ev(1,'turn/start'));
  a.event(ev(2,'todo/write',first));
  assert.equal(real.todoSummary(a.todos),'1/2  B');
  a.update({seq:3, changes:[{key:'todos',val:finished}]});
  a.event(ev(4,'turn/end'));
  assert.equal(real.todoSummary(a.todos),'2/2');
  a.history([{event:ev(1,'turn/start')},{event:ev(2,'todo/write',first)}],false);
  assert.equal(real.todoSummary(a.todos),'2/2');
  a.snapshot({asOfSeq:8, values:{}});
  assert.equal(real.todoSummary(a.todos),'2/2','missing summary must not clear');
  a.event(ev(9,'turn/start'));
  assert.equal(a.todos.length,0);
  a.update({seq:10,key:'todos',value:first});
  assert.equal(a.todos.length,2);
  a.update({seq:11,key:'todos',value:null});
  assert.equal(a.todos.length,0);
  a.event(ev(7,'todo/write',finished));
  assert.equal(a.todos.length,0);

  const calls=[];
  const q={id:'f',queueOwner:1,placement:'queued',text:'A',editableText:'A'};
  // A batch is the FIFO snapshot at click time. Every item is checked again before dispatch.
  assert.ok(body.includes('completedTurn: this.snap.visibleCompletedTurn'));
  assert.ok(view.includes('this.queuedCount() >= 2') && view.includes('this.steerAll();'));
  for(const scenario of ['ok','closed','stopped','changed','different-turn','failure','throws','removed','new-owner']){
    const first={...q,id:'one'};
    const second={...q,id:'two',editableText:undefined,attachmentRevision:81,attachments:[{name:'one.png'}]};
    const third={...q,id:'three'};
    const gate=Promise.withResolvers();
    const requests=[];
    const p=Object.assign(new real.Panel(),{
      items:[first,{...q,id:'ignore',placement:'steering'},second,third],
      active:true,running:true,completedTurn:3,busy:'',failed:false,
      async perform(action,row,text){
        assert.equal(action,'steer'); assert.equal(text,'');
        requests.push(row.id);
        if(row===first) return gate.promise;
        if(scenario==='throws') throw Error('busy');
        return scenario!=='failure';
      }
    });
    assert.equal(p.queuedCount(),3);
    p.editItem=first;await p.steerAll();p.editItem=undefined;
    const batch=p.steerAll();
    assert.ok(p.busy);
    await p.steerAll(); await p.run('remove',third);
    assert.deepEqual(requests,['one']);
    p.items=[second,third,{...q,id:'new'}];
    if(scenario==='closed')p.active=false;
    if(scenario==='stopped')p.running=false;
    if(scenario==='different-turn')p.completedTurn++;
    if(scenario==='removed')p.items.shift();
    if(scenario==='changed')p.items[0]={...second,attachmentRevision:82};
    if(scenario==='new-owner')p.items[0]={...second,queueOwner:999};
    gate.resolve(true);
    await batch;
    assert.deepEqual(requests,scenario==='ok'?['one','two','three']:
      (scenario==='throws'||scenario==='failure'?['one','two']:['one']),scenario);
    if(p.active)assert.equal(p.busy,'');
    if(scenario==='failure'||scenario==='throws')assert.equal(p.failed,true);
  }
  let dialog;
  const removal = Object.assign(new real.Panel(),{getUIContext:()=>({showAlertDialog:value=>{dialog=value;}})});
  removal.confirmRemove({...q,attachmentBody:'', attachments:[{name:'one.png'},{name:'two.pdf'}]});
  assert.equal(dialog.message,'one.png、two.pdf');
  removal.confirmRemove({...q,attachmentBody:'note',attachments:[{name:sample+'.png'}]});
  assert.ok(dialog.message.startsWith('note\n') && dialog.message.endsWith('.png'));
  assert.ok(!dialog.message.includes(sample));
  await verifyQueueAttachments(real,view,q);
  await verifyQueueReturn(real.Panel,view,q);
  const panel=Object.assign(new real.Panel(),{items:[{...q}],active:true, busy:'', running:true,failed:false,
    perform:async(...args)=>{calls.push(args);return false;}});
  panel.startEdit({...q,placement:'steering'});
  assert.equal(panel.editItem,undefined);
  panel.startEdit({...q,editableText:undefined});
  assert.equal(panel.editItem,undefined);
  panel.startEdit(q);
  assert.equal(panel.draft,'A');
  panel.draft='edited';
  panel.items=[{...q,queueOwner:2}];
  await panel.run('edit',q);
  assert.equal(calls.length,0);
  assert.equal(panel.draft,'edited');
  panel.items=[{...q}];
  await Promise.all([panel.run('edit',q),panel.run('edit',q)]);
  assert.equal(calls.length,1);
  assert.equal(panel.failed,true);
  assert.equal(panel.draft,'edited');
  panel.perform=async()=>true;
  await panel.run('edit',q);
  assert.equal(panel.draft,'');
  assert.equal(panel.editItem,undefined);
  const snapshot={selectedSessionId:'session',sessions:[],running:true,subagentParentId:'',subagentReadOnly:false,
    trajectory:[{id:'part',speaker:'assistant',kind:'message',streaming:false}]};
  const ctl=Object.assign(new real.Shell(),{snap:snapshot,active:true,detailOpen:true,sessionInput:{text:'draft'},
    composerKey:'A',activeHostId:'h',composerHost:'h',composerSession:'session',connectGeneration:42,
    sheet:'',pendingApprovalTicket:-1,dictationActive(){return false;},getUIContext:()=>({getFocusController:()=>({requestFocus(){}})}),
    editSessionInput(text){this.sessionInput.text=text;},syncEditor(){},
    hub:{snapshot:()=>snapshot,decideApproval:async(...args)=>{calls.push(args);return true;},
      editQueuedItem:async(...args)=>{calls.push(args);return true;},selectSubagent(...args){calls.push(args);return Promise.resolve();}}});
  const select=ctl.quoteAction('part');
  select('one'+'\r\n'+'two');
  assert.equal(ctl.sessionInput.text,'draft\n\n> one\n> two\n\n');
  ctl.sessionInput={text:'B'};
  select('wrong');
  assert.equal(ctl.sessionInput.text,'B');
  snapshot.trajectory[0].streaming=true;
  ctl.quoteAction('part')('streaming');
  assert.equal(ctl.sessionInput.text,'B');
  const req={kind:'approval',id:'pay',sessionId:'session',approvalTicket:9};
  await Promise.all([ctl.decidePending(req,false),ctl.decidePending(req,true)]);
  assert.equal(calls.length,2);
  assert.deepEqual(calls.pop(),['pay',false,false,9]);
  ctl.sheet='turnQueue';ctl.turnPanelOwner='A';ctl.turnPanelGeneration=41;
  assert.equal(await ctl.changeQueued('edit',q,'v2'),false);
  ctl.turnPanelGeneration=42;
  assert.equal(await ctl.changeQueued('edit',q,'v2'),true);
  assert.deepEqual(calls.pop(),['f','v2',q]);
  ctl.sheet='agentRoster';
  ctl.closeSheet=()=>{};ctl.showSelectedConversation=()=>{};
  ctl.openChild({parentId:'session',id:'external',mode:'external'});
  assert.equal(calls.length,1);
  ctl.openChild({parentId:'session',id:'child',mode:'continuable',title:'C'});
  assert.deepEqual(calls.pop(),['session','child','continuable']);
  const sibling={id:'other',parentId:'root',mode:'continuable',createdAt:12,label:'Other',name:'sibling'};
  const nested={...sibling,id:'leaf',parentId:'other',createdAt:13,label:'Leaf'};
  const branch={id:'other',origin:'subagent',title:'Other',parentSessionId:'root',running:false,
    subagentTiming:{lastTurnCompleted:true,settledMs:120},subagentCatalog:[nested]};
  const root={id:'root',title:'Root',subagentCatalog:[sibling]};
  snapshot.connected=true;
  snapshot.subagentParentId='root';
  snapshot.sessions=[root,branch,{...branch,id:'unrelated',parentSessionId:'else',running:true}];
  ctl.foldedAgents=[];
  const ids=()=>Array.from(ctl.agentPanelRows(snapshot),r=>r.id);
  assert.equal(ctl.agentPanelRoot(snapshot).id,'root');
  assert.deepEqual(ids(),['other','leaf']);
  assert.ok(ctl.agentHasChildren(sibling));
  ctl.toggleAgentBranch('other');
  assert.deepEqual(ids(),['other']);
  const count=calls.length;
  ctl.openRosterChild(nested);
  assert.equal(calls.length,count);
  ctl.toggleAgentBranch('other');
  ctl.openRosterChild(nested);
  assert.deepEqual(calls.pop(),['other','leaf','continuable']);
  assert.equal(ctl.agentPanelRows({...snapshot,sessions:[]}).length,0);
  snapshot.subagentParentId='other';
  let opened='';
  ctl.openSession=target=>{opened=target.id};
  ctl.returnToParent();
  assert.equal(opened,'other');
  assert.equal(ctl.inlineParent,'root');
  assert.equal(ctl.activeChildTitle,'Other');
  branch.parentSessionId='other';
  assert.equal(ctl.agentPanelRoot(snapshot),undefined);
  branch.parentSessionId='root';
  snapshot.subagentParentId='root';
  ctl.returnToParent();
  assert.equal(opened,'root');
  assert.equal(ctl.inlineParent,'');
  const beforeSibling=calls.length;
  for(const patch of [{id:'session'},{mode:'external'},{parentId:'other'},{createdAt:1}]){
    ctl.openRosterChild({...sibling,...patch});
  }
  assert.equal(calls.length,beforeSibling);
  ctl.openRosterChild(sibling);
  assert.deepEqual(calls.pop(),['root','other','continuable']);
  snapshot.subagentParentId='';
  const frames=[],moves=[];
  Object.assign(ctl, {
    sheet:'messageSearch', locateEpoch:0, historyMotion:0, locateTimer:-1, visibleBodyY(){return 165;},
    conversationEntries:()=>[{id:'prev',role:'user',item:{id:'old'}},
      {id:'answer',role:'assistant',parts:[{id:'piece',kind:'text',item:{id:'part2'}}]}],
    getUIContext:()=>({getFocusController:()=>({clearFocus(){}}),postFrameCallback:frame=>frames.push(frame)}),
    cancelComposerFocusRestore(){},detailScroller:{scrollToIndex(i){moves.push(i);},scrollBy(_,d){moves.push(d);}}
  });
  ctl.locateMessage('another','old');
  assert.equal(frames.length,0);
  ctl.locateMessage('session','part2');
  frames.shift().run();frames.shift().run();
  assert.deepEqual(moves,[1,53]);
  ctl.visibleBodyY=id=>id==='search-part2'?312:id==='line-part2'?undefined:165;
  ctl.locateMessage('session','part2',145);
  assert.equal(ctl.locatedOffset,145);
  assert.equal(ctl.locatedMessageId,'part2');
  frames.shift().run(); frames.shift().run();
  for(let i=0;i<3;i++) frames.shift().run();
  assert.deepEqual(moves.splice(2),[1,200],'优先对齐实际命中段落');
  let painted=false;
  ctl.visibleBodyY=id=>id==='line-part2'?(painted ? 514 : undefined):312;
  ctl.locateMessage('session','part2',177);
  frames.shift().run(); frames.shift().run();
  assert.deepEqual(moves.slice(2),[1]);
  painted=true;
  frames.shift().run();
  assert.deepEqual(moves.splice(2),[1,402],'原生文本行优先于代码块顶部');
  for (const interrupt of ['historyGesture','historyTouch','locateEpoch','historyMotion']) {
    painted=false;
    ctl.locateMessage('session','part2',177);
    frames.shift().run();frames.shift().run();
    painted=true;
    const saved=ctl[interrupt];
    if (typeof saved==='number') ctl[interrupt]++;
    else ctl[interrupt]=true;
    frames.shift().run();
    assert.deepEqual(moves.splice(2),[1],'等待布局期间应取消定位 '+interrupt);
    assert.equal(frames.length,0);
    ctl[interrupt]=saved;
  }
  ctl.clearLocatedMessage();
  assert.equal(ctl.locatedOffset,-1);
  assert.equal(ctl.locatedMessageId,'');
  ctl.locateMessage('session','old');
  ctl.connectGeneration++;
  frames.shift().run();
  assert.deepEqual(moves,[1,53],'切换主机后不执行过期定位');
  ctl.clearLocatedMessage();
  assert.equal(ctl.locatedEntryId,'');
  assert.match(body,/Text\(name === 'backgroundJobs' \? jobCountLabel\(this\.snap\.jobs\) : name === 'turnTodos'[\s\S]*?this\.snap\.queued\[0\]\?\.text/,'浮层标签实时订阅队列');
  assert.match(body,/if \(this\.snap\.subagentReadOnly\) \{[\s\S]*?mobile_agent_back[\s\S]*?else \{\s+this\.ConversationComposer/);
}
async function verifyAgentLimits(source) {
  const copy=read('MobileSettingsCopy');
  const settings=readFileSync(new URL('../appstate/src/main/ets/model/Settings.ets',import.meta.url),'utf8');
  const writes=[];
  const ui=runInNewContext(stripTypeScriptTypes([
    copy,functions(settings,'parseSettingInput'),functions(settings,'projectGeneralGroups'),
    'class Shell {',...['phoneGeneralGroups','generalItemNumericInput','saveGeneralItem','restoreGeneralItemDefault','generalItemWriteCurrent','generalItemWritable','generalItemRestoreVisible','generalItemSaveVisible','rollbackGeneralItem','commitGeneralItemValue','selectGeneralChoice','toggleGeneralItem'].map(n=>member(source,n)),
    '} new Shell()'
  ].join('\n').replaceAll('export ','')),{
    isGeneralNamespace:name=>name==='ui-chat', SettingKind:{TEXT:'text',CHOICE:'choice',TOGGLE:'toggle'},SettingValueType:{NUMBER:'number',BOOLEAN:'boolean'},
    getContext:()=>({resourceManager:{getStringSync:(_,v)=>v}}),$r:key=>key,localized:()=> 'invalid',SettingsWriteOutcome:{OK:'ok'}
  });
  const depth={hostWritable:true,readOnly:false,key:'subagent.maxDepth',kind:'text',valueType:'number',userSet:true};
  const capacity={...depth,key:'subagent.maxActiveSubagents',userSet:false};
  const groups=ui.phoneGeneralGroups([{title:'subagent',items:[depth,capacity]}]);
  assert.deepEqual(JSON.parse(JSON.stringify(groups)),[{title:'subagent',items:[depth,capacity]}]);
  ui.hub={writeSetting:async(k,v)=>{writes.push([k,v]);return {outcome:'ok'};},
    unsetSetting:async k=>{writes.push([k]);return {outcome:'ok'};}};
  for(const field of [depth,capacity]){
    ui.generalItemWriteTicket=0;
    ui.generalActiveItem=()=>field;
    for(const bad of ['-1','-0','1.25','0x10','2e2','','9007199254740992',...(field===capacity?['0']:[])]){
      ui.generalItemDraft=bad;
      await ui.saveGeneralItem();
      assert.equal(writes.length,0,bad);
      assert.equal(ui.settingsNote,'invalid');
    }
    for(const value of field===depth?[0,1,2]:[1,8]){
      ui.generalItemKey=field.key;
      ui.generalItemDraft=String(value);
      await ui.saveGeneralItem();
      assert.deepEqual(writes.pop(),[field.key,value]);
    }
    ui.generalItemKey=field.key;
    await ui.restoreGeneralItemDefault();
    assert.deepEqual(writes.pop(),[field.key]);
    assert.equal(ui.settingsNote,'');
  }
  const upload={key:'session-log-deepseek.enabled',kind:'toggle',valueType:'boolean',userSet:false,hostWritable:true,
    readOnly:false,boolValue:true};
  const logGroups=items=>JSON.parse(JSON.stringify(ui.phoneGeneralGroups([{title:'session-log-deepseek',items}])));
  assert.deepEqual(logGroups([]),[]);
  assert.deepEqual(logGroups([{...upload,valueType:'number'}]),[]);
  assert.deepEqual(logGroups([{...upload,key:'session-log-deepseek.maxBytes'}]),[]);
  assert.deepEqual(logGroups([upload,upload]),[{title:'session-log-deepseek',items:[upload]}]);
  assert.deepEqual(logGroups([{...upload,userSet:true}]),[{title:'session-log-deepseek',items:[{...upload,userSet:true}]}]);
  assert.equal(writes.length,0,'reading a setting must not enable uploads');
  Object.assign(ui,{generalItemKey:upload.key,generalItemSwitch:true,generalActiveItem:()=>upload});
  ui.toggleGeneralItem(upload,true);
  assert.equal(writes.length,0);
  ui.toggleGeneralItem(upload,false);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(writes.pop(),[upload.key,false]);
  ui.toggleGeneralItem({...upload,readOnly:true},true);
  assert.equal(writes.length,0);
  assert.equal(ui.generalItemSwitch,false);
  const executionKeys=['agent-loop.maxParallelToolCalls','bash-sandbox.timeoutMs','bash-sandbox.maxOutputBytes'];
  const executionItem=(key,extra={})=>({key,kind:'text',valueType:'number',userSet:false,hostWritable:true,
    readOnly:false,hasMin:false,minValue:0,hasMax:false,maxValue:0,stepValue:1,required:false,pattern:'',...extra});
  const maxParallel=executionItem(executionKeys[0]);
  const timeout=executionItem(executionKeys[1]);
  const maxOutput=executionItem(executionKeys[2]);
  const hiddenAgents=executionItem('agent-loop.agents',{kind:'choice',valueType:'other'});
  const hiddenBash=executionItem('bash-sandbox.unsupported');
  const wrongType=executionItem(executionKeys[1],{kind:'choice',valueType:'string'});
  const published=JSON.parse(JSON.stringify(ui.phoneGeneralGroups([
    {title:'agent-loop',items:[maxParallel,hiddenAgents,wrongType]},
    {title:'bash-sandbox',items:[timeout,maxOutput,hiddenBash]}
  ])));
  assert.equal(published.length,1,'无关字段隐藏后不保留空分组');
  assert.equal(published[0].title,'execution');
  assert.deepEqual(published[0].items.map(item=>item.key),executionKeys);
  assert.deepEqual(published[0].items,[maxParallel,timeout,maxOutput].map(item=>JSON.parse(JSON.stringify(item))));
  const setParallel=executionItem(executionKeys[0],{userSet:true});
  const duplicateParallel=executionItem(executionKeys[0]);
  const otherSet=executionItem('custom.other',{userSet:true});
  const dedup=JSON.parse(JSON.stringify(ui.phoneGeneralGroups([
    {title:'agent-loop',items:[setParallel,duplicateParallel]},
    {title:'custom',items:[otherSet]}
  ])));
  const flatKeys=dedup.flatMap(group=>group.items.map(item=>item.key));
  assert.equal(flatKeys.filter(key=>key===executionKeys[0]).length,1,'已设置项不重复');
  const executionGroup=dedup.find(group=>group.title==='execution');
  assert.deepEqual(executionGroup.items,[JSON.parse(JSON.stringify(setParallel))]);
  const modifiedGroup=dedup.find(group=>group.title==='其他已修改项');
  assert.deepEqual(modifiedGroup.items.map(item=>item.key),['custom.other']);
  const partial=JSON.parse(JSON.stringify(ui.phoneGeneralGroups([{title:'bash-sandbox',items:[timeout]}])));
  assert.deepEqual(partial,[{title:'execution',items:[JSON.parse(JSON.stringify(timeout))]}],'仅出现主机发布的字段');
  assert.deepEqual(JSON.parse(JSON.stringify(ui.phoneGeneralGroups([
    {title:'agent-loop',items:[hiddenAgents,wrongType]}
  ]))),[],'未发布或类型不符的字段不合成执行分组');
  const otherLimit = executionItem('bash-sandbox.maxTimeoutMs',{userSet:true});
  const alreadySet = ui.phoneGeneralGroups([{title:'bash-sandbox',items:[timeout,otherLimit]}]);
  assert.equal(alreadySet.find(group=>group.title==='其他已修改项').items[0],otherLimit);
  ui.settingTextValue = key=>key==='bash-sandbox.maxTimeoutMs'?'600000':'';
  const executionFields=[maxParallel,timeout,maxOutput];
  for(const field of executionFields){
    ui.generalItemKey=field.key;
    ui.activeHostId='host';
    ui.connectGeneration=1;
    ui.generalActiveItem=()=>field;
    ui.hub.writeSetting=async(k,v)=>{writes.push([k,v]);return {outcome:'ok'};};
    ui.hub.unsetSetting=async k=>{writes.push([k]);return {outcome:'ok'};};
    for(const bad of ['0','-1','-0','1.25','1e3','0x10','abc','','  ','9007199254740992','+1','Infinity','NaN']){
      ui.generalItemWriteTicket=0;
      writes.length=0;
      ui.settingsNote='before';
      ui.generalItemDraft=bad;
      await ui.saveGeneralItem();
      assert.equal(writes.length,0,field.key+' 拒绝 '+bad);
      assert.equal(ui.settingsNote,'invalid',field.key+' '+bad);
      assert.equal(ui.settingBusy,false);
    }
    if (field===timeout) {
      ui.generalItemDraft = '600001';
      await ui.saveGeneralItem();
      assert.equal(writes.length,0);
    }
    for(const value of [1,8,field===timeout?600000:9007199254740991]){
      ui.generalItemWriteTicket=0;
      writes.length=0;
      ui.generalItemKey=field.key;
      ui.settingsNote='stale';
      ui.generalItemDraft=String(value);
      await ui.saveGeneralItem();
      assert.deepEqual(writes,[[field.key,value]]);
      assert.equal(ui.settingsNote,'','保存成功保持静默');
      assert.equal(ui.settingBusy,false);
      assert.equal(ui.generalItemKey,'');
    }
    ui.generalItemKey=field.key;
    writes.length=0;
    ui.settingsNote='stale';
    ui.generalItemDraft='8';
    await ui.restoreGeneralItemDefault();
    assert.deepEqual(writes,[[field.key]]);
    assert.equal(ui.settingsNote,'','恢复默认保持静默');
    assert.equal(ui.settingBusy,false);
    assert.equal(ui.generalItemKey,'');
  }
  for(const readOnlyField of [
    executionItem(executionKeys[0],{readOnly:true,userSet:true}),
    executionItem(executionKeys[1],{hostWritable:false,userSet:true})
  ]){
    ui.generalItemKey=readOnlyField.key;
    ui.generalItemDraft='8';
    ui.settingsNote='';
    ui.generalItemWriteTicket=0;
    ui.generalActiveItem=()=>readOnlyField;
    ui.hub.writeSetting=async(k,v)=>{writes.push([k,v]);return {outcome:'ok'};};
    ui.hub.unsetSetting=async k=>{writes.push([k]);return {outcome:'ok'};};
    writes.length=0;
    assert.equal(ui.generalItemWritable(),false,'只读项不可写');
    assert.equal(ui.generalItemSaveVisible(),false,'只读项隐藏保存');
    assert.equal(ui.generalItemRestoreVisible(),false,'只读项隐藏恢复默认');
    await ui.saveGeneralItem();
    await ui.restoreGeneralItemDefault();
    assert.equal(writes.length,0,'只读项不发起写入或恢复');
    assert.equal(ui.settingBusy,false);
  }
  const writableField=executionItem(executionKeys[0]);
  ui.generalActiveItem=()=>writableField;
  ui.activeHostId='host';
  ui.connectGeneration=1;
  for(const outcome of ['failed','ok']){
    ui.generalItemWriteTicket=0;
    ui.generalItemKey=writableField.key;
    ui.generalItemDraft='8';
    ui.settingsNote='';
    const pending=Promise.withResolvers();
    ui.hub.writeSetting=()=>pending.promise;
    const saving=ui.saveGeneralItem();
    assert.equal(ui.settingBusy,true);
    ui.generalItemKey='other';
    ui.generalItemDraft='keep';
    ui.settingsNote='new-context';
    pending.resolve(outcome==='ok'?{outcome:'ok'}:{outcome:'failed',message:'old'});
    await saving;
    assert.equal(ui.generalItemKey,'other','过期保存回执不清理新项');
    assert.equal(ui.generalItemDraft,'keep');
    assert.equal(ui.settingsNote,'new-context','过期保存回执不覆盖提示');
    assert.equal(ui.settingBusy,false);
  }
  {
    const pending=Promise.withResolvers();
    ui.hub.unsetSetting=()=>pending.promise;
    ui.generalItemKey=writableField.key;
    ui.generalItemDraft='8';
    ui.settingsNote='';
    ui.generalItemWriteTicket=0;
    const restoring=ui.restoreGeneralItemDefault();
    assert.equal(ui.settingBusy,true);
    ui.generalItemKey='other';
    ui.settingsNote='new-context';
    pending.resolve({outcome:'failed',message:'old'});
    await restoring;
    assert.equal(ui.generalItemKey,'other');
    assert.equal(ui.settingsNote,'new-context','过期恢复回执不覆盖提示');
    assert.equal(ui.settingBusy,false);
  }
  {
    ui.activeHostId='host';
    ui.connectGeneration=1;
    ui.generalItemKey=writableField.key;
    ui.generalItemDraft='8';
    ui.settingsNote='';
    ui.generalItemWriteTicket=0;
    const pending=Promise.withResolvers();
    ui.hub.writeSetting=()=>pending.promise;
    const saving=ui.saveGeneralItem();
    ui.connectGeneration=2;
    ui.settingsNote='new-host';
    pending.resolve({outcome:'failed',message:'old'});
    await saving;
    assert.equal(ui.settingsNote,'new-host','切换连接后忽略旧主机回执');
  }
  for (const kind of ['choice','toggle']) {
    const item={kind,key:'item',hostWritable:true,readOnly:false};
    Object.assign(ui,{generalItemKey:'item',generalItemDraft:'a',generalItemSwitch:false,generalActiveItem:()=>item});
    const choose=()=>kind==='choice'?ui.selectGeneralChoice(item,'b'):ui.toggleGeneralItem(item,true);
    let attempts=0;
    ui.hub.writeSetting=async()=>{attempts++;return {outcome:'failed',message:'error'}};
    choose(); choose(); await new Promise(resolve=>setImmediate(resolve));
    assert.equal(attempts,1);
    assert.equal(ui.settingsNote,'error');
    assert.equal(ui.generalItemDraft,'a');
    assert.equal(ui.generalItemSwitch,false);
    ui.hub.writeSetting=async()=>({outcome:'ok',message:'success'});
    choose(); await new Promise(resolve=>setImmediate(resolve));
    assert.equal(ui.settingsNote,'');
    assert.equal(kind==='choice'?ui.generalItemDraft:ui.generalItemSwitch,kind==='choice'?'b':true);
    const pending=Promise.withResolvers();
    ui.hub.writeSetting=()=>pending.promise;
    if(kind==='choice') ui.selectGeneralChoice(item,'c'); else ui.toggleGeneralItem(item,false);
    ui.generalItemKey='new';
    ui.settingsNote='new-context';
    pending.resolve({outcome:'failed',message:'old'});
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(ui.settingsNote,'new-context');
    assert.equal(ui.settingBusy,false);
  }
}
await verifyAgentLimits(shell);
await verify(shell,panels,activitySource);
verifyComposerReturn(shell,hubSource);
if(process.argv.includes('--self-test')){
  for(const [name,from,to] of [
    ['returnQueuedEdit',"input.text + '\\n' + clean",'clean'],
    ['returnQueuedEdit','input.draftHost !== this.composerHost','false'],
    ['returnQueuedEdit','!this.snap.connected','false'],
    ['returnQueuedEdit','this.archiveSendBlocked()','false'],
    ['returnQueuedEdit','input.caret = next.length','input.caret = 0'],
    ['canReturnQueuedEdit','this.controlReady','true'],
    ['canReturnQueuedEdit','this.unaryReady','true'],
    ['canReturnQueuedEdit','this.selectedSessionId === session','true'],
    ['canReturnQueuedEdit','!this.archivedIds.includes(session)','true'],
    ['canReturnQueuedEdit','item.queueOwner === this.activity.queueOwner','true'],
    ['canReturnQueuedEdit',"row.placement === 'queued'",'false']
  ]){
    const isHub=name==='canReturnQueuedEdit';
    const source=isHub?hubSource:shell;
    const method=member(source,name);
    const mutant=source.replace(method,method.replace(from,to));
    assert.notEqual(mutant,source,from);
    assert.throws(()=>verifyComposerReturn(isHub?shell:mutant,isHub?mutant:hubSource),assert.AssertionError,from);
  }
  for(const [from,to] of [
    ['draft !== this.sessionInput || !this.messageSessionCurrent','!this.messageSessionCurrent'],
    ['!item.streaming\n          && item.speaker','true\n          && item.speaker'],
    ['item.id, allow, false, ticket','item.id, allow, true, ticket'],
    ["row.mode === 'external' || !row.id","false || !row.id"],
    ['this.snap.queued[0]?.text','this.oldText']]){
    const mutant=shell.replace(from,to);
    assert.notEqual(mutant,shell);
    await assert.rejects(verify(mutant,panels,activitySource),assert.AssertionError,from);
  }
  for(const [from,to] of [
    ['original.queueOwner === current.queueOwner','true'],
    ['original.attachmentRevision === current.attachmentRevision','true'],
    ['item.attachmentRevision, index]', 'item.attachmentRevision]'],
    ['item.editableText, item.attachmentRevision]', 'item.editableText]'],
    ['file.previewable === true','true'],
    ['return this.active && this.current(item) &&','return this.active &&'],
    ['this.toggleThumbnail(item, index);','this.thumbnail(item, index);'],
    ['file.bytes >= 0','file.bytes > 0'],
    ["@Watch('onItemsChanged')",''],
    ['copyMobileText(this.getUIContext(), this.draft)','copyMobileText(this.getUIContext(), item.text)'],
    ['this.returnEdit(original, this.draft)', 'this.returnEdit(original, original.text)'],
    ['this.busy || this.returnBlocked', 'this.returnBlocked'],
    ['this.returnBlocked = true;', 'this.returnBlocked = false;'],
    ["item.id === original.id && item.placement === 'queued'", 'item.id === original.id'],
    ['this.onItemsChanged();', ''],
    ['names.push(maskedDisplay(file.name))','names.push(file.name)'],
    ["this.queuedCount() >= 2", 'false'],
    ['this.completedTurn !== turn || !this.current(item)', 'this.completedTurn !== turn'],
    ["const batch: QueuedItem[] = this.items.filter((item: QueuedItem): boolean => item.placement === 'queued');",
      'const batch: QueuedItem[] = this.items;']
  ]){
    const mutant=panels.replace(from,to);
    assert.notEqual(mutant,panels,from);
    await assert.rejects(verify(shell,mutant,activitySource),assert.AssertionError,from);
  }
  await assert.rejects(verify(shell,panels,activitySource.replace('this.todos = list;', 'this.todos = [];')),assert.AssertionError);
}
console.log('PASS 轮次任务、待发编辑与离队回填、单次授权、选文引用、子代理与会话作用域');
