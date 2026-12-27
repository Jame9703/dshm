#!/usr/bin/env node
/** 实际控制器回放。没有连接、真实聊天、权限选择或系统剪贴板。 */
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';
import {compileActivity,activitySource} from './lib/mobile-session-activity.mjs';

const read=n=>readFileSync(new URL('../phone/src/main/ets/mobile/'+n+'.ets',import.meta.url),'utf8');
const shell=read('MobileShell'), panels=read('MobileTurnPanels');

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

async function verify(body,view,model) {
  const {SessionActivity}=compileActivity(model);
  const real=runInNewContext(stripTypeScriptTypes([
    functions(view,'todoSummary'),functions(view,'sameQueuedVersion'),
    'class Panel{',...['current','startEdit','closeEdit','run'].map(n=>member(view,n)),'}',
    'class Shell{',...['quoteAction','messageSessionCurrent','returnToParent','changeQueued','openChild','decidePending','locateMessage','clearLocatedMessage'].map(n=>member(body,n)),'}',
    '({Panel,Shell,todoSummary})'
  ].join('\n')),{Speaker:{ASSISTANT:'assistant'}, TrajectoryKind:{MESSAGE:'message'},PendingKind:{APPROVAL:'approval'},
    TAB_TASKS:'tasks',COMPOSER_INPUT_ID_CONVERSATION:'qa',ScrollAlign:{START:'s'},
    ConversationFrame:class { constructor(run){this.run=run;} },setTimeout:()=>1,clearTimeout(){} });
  const item=(content,status)=>({content,status});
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
  const snapshot={selectedSessionId:'session',running:true,subagentParentId:'',subagentReadOnly:false,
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
  const frames=[],moves=[];
  Object.assign(ctl, {
    sheet:'messageSearch', locateEpoch:0, historyMotion:0, locateTimer:-1, visibleBodyY(){return 165;},
    conversationEntries:()=>[{id:'prev',role:'user',item:{id:'old'}},
      {id:'answer',role:'assistant',parts:[{id:'piece',kind:'text',item:{id:'part2'}}]}],
    getUIContext:()=>({getFocusController:()=>({clearFocus(){}}),postFrameCallback:frame=>frames.push(frame)}),
    cancelComposerFocusRestore(){},detailScroller:{scrollToIndex(i){moves.push(i);},scrollBy(_,d){moves.push(d);}}
  });
  ctl.locateMessage({id:'another'},'old');
  assert.equal(frames.length,0);
  ctl.locateMessage({id:'session'},'part2');
  frames.shift().run();frames.shift().run();
  assert.deepEqual(moves,[1,53]);
  ctl.locateMessage({id:'session'},'old');
  ctl.connectGeneration++;
  frames.shift().run();
  assert.deepEqual(moves,[1,53],'切换主机后不执行过期定位');
  ctl.clearLocatedMessage();
  assert.equal(ctl.locatedEntryId,'');
  assert.match(body,/Text\(name === 'backgroundJobs' \? jobCountLabel\(this\.snap\.jobs\) : name === 'turnTodos'[\s\S]*?this\.snap\.queued\[0\]\?\.text/,'浮层标签实时订阅队列');
  assert.match(body,/if \(this\.snap\.subagentReadOnly\) \{[\s\S]*?mobile_agent_back[\s\S]*?else \{\s+this\.ConversationComposer/);
}
await verify(shell,panels,activitySource);
if(process.argv.includes('--self-test')){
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
  await assert.rejects(verify(shell,panels.replace('original.queueOwner === current.queueOwner','true'),activitySource),assert.AssertionError);
  await assert.rejects(verify(shell,panels,activitySource.replace('this.todos = list;', 'this.todos = [];')),assert.AssertionError);
}
console.log('PASS 轮次任务、待发编辑、单次授权、选文引用、子代理与会话作用域');
