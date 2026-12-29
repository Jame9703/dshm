#!/usr/bin/env node
/** Pending plan preview. Run with --self-test to check negative cases. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = path => readFileSync(new URL('../phone/src/main/' + path, import.meta.url), 'utf8').replaceAll('\r','');
const source = read('ets/mobile/MobileShell.ets');
const labels = JSON.parse(read('resources/base/element/mobile_plan_review.json')).string;
const card = read('ets/mobile/MobileQuestionCard.ets');
function verify(text, question = card) {
  function method(name) {
    const found = text.match(new RegExp('^  (?:private )?' + name + '\\([\\s\\S]*?^  \\}', 'm'));
    assert.ok(found, name);
    return found[0];
  }
  const layer = method('PendingSheetLayer');
  const pending=method('PendingCard');
  assert.match(pending,/canCancel: false,\s*canDiscuss: this\.discussablePlan\(item\)/);
  assert.match(pending,/cancelGroup:[^\n]+this\.discussionGoalKey\(item\) === '' \? this\.hub\.cancelQuestionGroup\(item\) : Promise\.resolve\(false\)/);
  assert.match(question,/this\.canDiscuss && this\.draft\.current\(\)\.planReview && !this\.draft\.custom\.trim\(\) && !this\.draft\.selected\.length/);
  const confirm=question.match(/^  private confirmDiscuss\(\)[\s\S]*?^  }/m)?.[0];
  assert.ok(confirm);
  const Controller=runInNewContext(stripTypeScriptTypes('class Controller {\n'+
    ['discussablePlan','currentPlanDecision','pendingSheetHeight'].map(method).join('\n')+'\n'+confirm+
    '\n}\nController'),{PendingKind:{QUESTION:'q',APPROVAL:'approval'},SheetSize:{LARGE:1000},$r:key=>key});
  const choice={id:'plan-review',planReview:true,detail:'# Test',approveLabel:'Approve',
    choices:[{label:'Approve'},{label:'Keep planning'}]};
  const activePlan={kind:'q',sessionId:'S',questions:[choice],questionCanCancel:true};
  const live={connected:true,selectedSessionId:'S',archivedSessionIds:[],pending:[activePlan]};
  let dialog, requests=0, key='', changed=0;
  const pauses=[];
  const draft={current:()=>choice,selected:[],custom:'',submitting:false,cancel(fn){this.submitting=true;fn();}};
  const ctl=Object.assign(new Controller(),{composerSession:'S',snap:{...live},hub:{snapshot:()=>live},
    pendingSheetVisible:true,pendingSheetAllowed:()=>true,reviewingPlan:()=>false,firstPendingSheetItem:()=>activePlan,
    pendingSheetItems:()=>[activePlan],active:true,canDiscuss:true,draft,
    getUIContext:()=>({showAlertDialog:o=>{dialog=o},getPromptAction:()=>({showToast(){changed++}})}),
    discussionGoal:()=>key,pauseForDiscussion:id=>pauses.push(id),cancelGroup:()=>requests++});
  assert.equal(ctl.currentPlanDecision(activePlan),true);
  assert.ok(ctl.pendingSheetHeight()<600);
  ctl.keyboardOpen=true;assert.equal(ctl.pendingSheetHeight(),1000);ctl.keyboardOpen=false;
  for(const invalid of [{kind:'approval'},{sessionId:'B'},{questionCanCancel:false},{questionCallId:'wait'},
    {questionContinued:true},{questions:[choice,choice]},{questions:[]},
    ...[{id:'approval'},{detail:' '},{planReview:false},{multiSelect:true},{canSkip:true},
      {approvalKind:'system'},{approveLabel:'allow'},{choices:[{label:'Approve'},{label:'Other'}]}]
      .map(fields=>({questions:[{...choice,...fields}]}))]) {
    assert.equal(ctl.discussablePlan({...activePlan,...invalid}),false,JSON.stringify(invalid));
  }
  const original={...live};
  for(const changed of [{connected:false},{selectedSessionId:'T'},{archivedSessionIds:['S']},
    {subagentParentId:'other'},{subagentReadOnly:true},{pending:[{...activePlan}]}]) {
    Object.assign(live,changed);
    assert.equal(ctl.currentPlanDecision(activePlan),false);
    for(const key of Object.keys(changed)) live[key]=original[key];
  }
  ctl.reviewingPlan=()=>true;assert.equal(ctl.currentPlanDecision(activePlan),false);
  ctl.reviewingPlan=()=>false;
  ctl.confirmDiscuss();dialog.primaryButton.action();assert.equal(requests,0);
  for (const field of ['active','canDiscuss']) {
    ctl[field]=false;dialog.secondaryButton.action();assert.equal(requests,0);ctl[field]=true;
  }
  ctl.draft={...draft};dialog.secondaryButton.action();assert.equal(requests,0);ctl.draft=draft;
  draft.custom='unsent';dialog.secondaryButton.action();assert.equal(requests,0);draft.custom='';
  draft.selected=['Approve'];dialog.secondaryButton.action();assert.equal(requests,0);draft.selected=[];
  key='goal:1';dialog.secondaryButton.action();assert.equal(requests,0);assert.equal(changed,1);
  ctl.confirmDiscuss();
  assert.equal(dialog.secondaryButton.value,'app.string.mobile_plan_pause_action');
  key='goal:2';dialog.secondaryButton.action();assert.equal(pauses.length,0);
  ctl.confirmDiscuss();dialog.secondaryButton.action();dialog.secondaryButton.action();
  assert.deepEqual(pauses,['goal:2']);assert.equal(requests,0);
  draft.submitting=false;key=undefined;ctl.confirmDiscuss();assert.equal(changed,3);
  key='';ctl.confirmDiscuss();
  dialog.secondaryButton.action();dialog.secondaryButton.action();assert.equal(requests,1);

  assert.ok(method('PendingCard').includes('planHeaderProvided: this.pendingReviewText().length > 0'));
  const build = question.match(/^  build\(\) \{[\s\S]*?^  \}/m)?.[0] ?? '';
  assert.match(build, /Scroll\(this\.reviewScroller\) \{\s+this\.QuestionBody\(\)\s+\}[\s\S]*?\.layoutWeight\(1\)[\s\S]*?this\.QuestionActions\(\)/);
  assert.ok(build.includes("this.reviewGrew();"));
  assert.match(build, /Number\(current.height\) < Number\(previous.height\)/);
  assert.ok(read('ets/mobile/MobileQuestionCard.ets').includes('this.planHeaderProvided ? Visibility.None : Visibility.Visible'));
  const action = method('reviewAction');
  assert.doesNotMatch(layer, /Scroll\(/);
  assert.ok(method('PendingCard').includes('reviewScroller: this.pendingReviewScroller,'));
  assert.match(layer,/visibility\(this.reviewingPlan\(\) \? Visibility.Hidden : Visibility.Visible\)/);
  assert.ok(layer.includes('.enabled(!this.reviewingPlan())'));
  assert.match(layer,/if \(this.reviewingPlan\(\)\) \{\s+MobilePlanPreview\(\{\s+markdown: this.pendingReviewText\(\)/);
  for (const id of ['read','back','options']) assert.ok(layer.includes("this.ReviewControl(this.pendingSheetKey, '" + id + "'"));
  for (const label of labels) assert.ok(label.value.trim() && layer.includes('app.string.' + label.name));
  assert.ok(method('ReviewControl').includes('.systemMaterial('));
  assert.ok(method('hidePendingSheet').includes("this.pendingReviewKey = '';"));
  assert.ok(method('syncPendingSheet').includes('this.pendingReviewKey !== key'));
  assert.doesNotMatch(action,/submit\(|answerQuestion|decidePending|closeSheet|hidePendingSheet/);
  const code = 'class Review {\n' + ['pendingReviewText','reviewingPlan','reviewAction','keepReviewActionsVisible'].map(method).join('\n') + '\n}\nReview';
  const Review = runInNewContext(stripTypeScriptTypes(code), {PendingKind: {QUESTION:'question'}, Edge:{Bottom:'bottom'}});
  const item = {sessionId:'A',kind:'question',questions:[{planReview:true,detail:'Test plan'}]};
  let focusClears=0, scrolls=0, current='A', active=true;
  const ui = Object.assign(new Review(), {
    composerSession:'A',pendingReviewKey:'',pendingSheetKey:'first',
    pendingSheetItems:()=>[item],pendingSheetAllowed:()=>active,
    hub:{snapshot:()=>({selectedSessionId:current})},
    getUIContext:()=>({getFocusController:()=>({clearFocus(){focusClears++}})}),
    pendingReviewScroller:{scrollEdge(edge){ assert.equal(edge,'bottom'); scrolls++ }}
  });
  assert.equal(ui.pendingReviewText(),'Test plan');
  ui.reviewAction('first','read');
  assert.equal(ui.reviewingPlan(),true);
  ui.reviewAction('first','options');
  assert.equal(scrolls,0);
  ui.reviewAction('first','back');
  assert.equal(ui.reviewingPlan(),false);
  ui.reviewAction('first','options');
  assert.equal(scrolls,1);
  assert.ok(focusClears > 0);
  ui.reviewAction('first','read');
  ui.pendingSheetKey='next';
  assert.equal(ui.reviewingPlan(),false);
  ui.reviewAction('first','options');
  current='B';
  ui.reviewAction('next','options');
  current='A'; active=false;
  ui.reviewAction('next','options');
  assert.equal(scrolls,1);
  active=true;
  ui.pendingSheetVisible = true;
  ui.reviewEditorKey = 'first';
  ui.keepReviewActionsVisible();
  assert.equal(scrolls, 1, '过期输入焦点不得干扰下一个待答项');
  ui.reviewEditorKey = 'next';
  ui.keepReviewActionsVisible();
  assert.equal(scrolls, 2);
  const plainGroup = { ...item, questions: [{planReview:false}, {planReview:false}] };
  ui.pendingSheetItems = () => [plainGroup];
  ui.keepReviewActionsVisible();
  assert.equal(scrolls, 3, '普通多题编辑也须保留底部按钮');
  ui.pendingSheetItems = () => [{ ...plainGroup, sessionId:'B' }];
  ui.keepReviewActionsVisible();
  assert.equal(scrolls, 3, '旧会话不能移动当前题目');
  scrolls = 1;
  for (const bad of [{kind:'approval'},{sessionId:'B'},{questions:[]},
    {questions:[{detail:'raw',planReview:false}]},{questions:[...item.questions,...item.questions]}]) {
    ui.pendingSheetItems = () => [{...item,...bad}];
    assert.equal(ui.pendingReviewText(),'');
    ui.reviewAction('next','options');
    assert.equal(scrolls,1);
  }
}
function checkSearch(preview, reader) {
  assert.match(preview, /page: this\.searchPage\(\), searchOnly: true, readOnly: true/);
  assert.match(preview, /kind: PreviewKind\.TEXT, text: this\.markdown/);
  assert.match(preview, /visibility\(this\.finding \? Visibility.Hidden : Visibility.Visible\)/);
  assert.match(preview, /onCloseSearch: [^\n]*this\.closeSearch\(\)/);
  assert.doesNotMatch(preview, /submit\(|answerQuestion|decidePending|setRemember|onAttachFile|onSaveFile/);
  assert.match(reader, /if \(this.searchOnly\) this.openFind\(\)/);
  assert.match(reader, /if \(this.searchOnly\) this.onCloseSearch\(\)/);
  assert.match(reader, /if \(!this.searchOnly && !this.page.note\) \{\s+MobileSheetActions/);
  assert.match(reader, /if \(!this.searchOnly && !this.pdf\(\) && !this.office\(\) && !this.table\)/);
}
const preview = read('ets/mobile/MobilePlanPreview.ets');
const reader = read('ets/mobile/MobileWorkspace.ets');
checkSearch(preview,reader);
async function checkPause(page) {
  const functions = ['pauseForDiscussion','discussionGoalKey','goalActionKeyFor','goalTogglePending','goalCanPause']
    .map(name=>page.match(new RegExp('^  private (?:async )?'+name+'\\([\\s\\S]*?^  \\}', 'm'))[0]);
  const Controller = runInNewContext(stripTypeScriptTypes('class Controller {\n'+functions.join('\n')+'\n}\nController'));
  const plan = {sessionId:'S'};
  const live = {goalId:'G',goalRevision:5,selectedSessionId:'S',goalPhase:'active',goalActivation:'armed'};
  const calls=[];
  let owned=true, refreshed=0, defer=false;
  const gate=Promise.withResolvers();
  const ctl=Object.assign(new Controller(),{snap:{...live},connectGeneration:1,activeHostId:'H',
    currentPlanDecision:item=>item===plan,goalActionPendingKeys:[],goalToggleEnabled:()=>true,
    hub:{snapshot:()=>live,async pauseGoal(id,revision){calls.push([id,revision]);return defer?gate.promise:{code:'goal.paused'};},
      async refreshGoal(){refreshed++},cancelQuestionGroup(){assert.fail('a pause never also dismisses')}},
    goalActionStillOwned:()=>owned});
  const key=ctl.discussionGoalKey(plan);
  assert.ok(key);assert.equal(ctl.discussionGoalKey({...plan}),undefined);
  assert.equal(await ctl.pauseForDiscussion(plan,''),false);
  for (const changes of [{goalActivation:''},{goalActivation:'disarmed'},{goalPhase:'paused'},
    {goalRevision:6},{goalId:'different'}]) {
    Object.assign(live,changes);assert.equal(ctl.discussionGoalKey(plan),undefined);
    assert.equal(await ctl.pauseForDiscussion(plan,key),false);Object.assign(live,ctl.snap);
  }
  for(const [phase,activation,expected] of [['active','',undefined],['active','disarmed',''],['paused','disarmed',''],['complete','','']]){
    Object.assign(live,{goalPhase:phase,goalActivation:activation});ctl.snap={...live};
    assert.equal(ctl.discussionGoalKey(plan),expected);
  }
  Object.assign(live,{goalPhase:'active',goalActivation:'armed'});ctl.snap={...live};
  ctl.connectGeneration++;assert.equal(await ctl.pauseForDiscussion(plan,key),false);ctl.connectGeneration--;
  assert.equal(calls.length,0);
  defer=true;
  const first=ctl.pauseForDiscussion(plan,key);
  assert.deepEqual(calls,[['G',5]]);assert.equal(ctl.discussionGoalKey(plan),undefined);
  assert.equal(await ctl.pauseForDiscussion(plan,key),false);
  gate.resolve({code:'goal.paused'});assert.equal(await first,true);assert.equal(refreshed,1);
  assert.equal(ctl.goalActionPendingKeys.length,0);
  owned=false;assert.equal(await ctl.pauseForDiscussion(plan,key),false);assert.equal(refreshed,1);
  owned=true;ctl.hub.pauseGoal=async()=>({code:'goal.stale'});
  assert.equal(await ctl.pauseForDiscussion(plan,key),false);
  ctl.hub.pauseGoal=async()=>{throw Error('offline')};
  await assert.rejects(ctl.pauseForDiscussion(plan,key),/offline/);
  assert.equal(ctl.goalActionPendingKeys.length,0);
}
verify(source);
await checkPause(source);
if (process.argv.includes('--self-test')) {
  assert.throws(()=>checkSearch(preview.replace('readOnly: true','readOnly: false'),reader),assert.AssertionError);
  assert.throws(()=>checkSearch(preview,reader.replaceAll('!this.searchOnly && ','')),assert.AssertionError);
  for(const before of ['live.goalRevision !== this.snap.goalRevision','live.goalId !== this.snap.goalId',
    'key !== this.discussionGoalKey(item)',"note.code !== 'goal.paused'"]) {
    assert.ok(source.includes(before));
    await assert.rejects(checkPause(source.replace(before,'false')),assert.AssertionError);
  }
  for (const anchor of ['Scroll(this.reviewScroller)', 'this.QuestionActions()', 'this.reviewGrew(); }\n      })']) {
    assert.ok(card.includes(anchor));
    assert.throws(() => verify(source, card.replace(anchor, '')), assert.AssertionError);
  }
  for (const [before,after] of [
    ['reviewScroller: this.pendingReviewScroller,',''],
    ['canDiscuss: this.discussablePlan(item)', 'canDiscuss: true'],
    ['item.questionCanCancel !== true || item.questionContinued', 'false'],
    ['item.questionCallId !== undefined || item.questions?.length !== 1', 'item.questions?.length !== 1'],
    ['!this.discussablePlan(item) || !this.pendingSheetAllowed() || this.reviewingPlan()', 'false'],
    ['live.pending.includes(item)', 'true'],
    ['key !== this.pendingSheetKey || !this.pendingSheetAllowed()', 'false'],
    ['this.pendingReviewKey === this.pendingSheetKey &&',''],
    ["action === 'options' && !this.reviewingPlan()", "action === 'options'"],
    ['item.questions?.length !== 1','!item.questions?.length'],
    ['!item.questions[0].planReview','false'],
    ['.visibility(this.reviewingPlan() ? Visibility.Hidden : Visibility.Visible)', ''],
    ['this.pendingReviewScroller.scrollEdge(Edge.Bottom);','']
  ]) {
    assert.ok(source.includes(before));
    assert.throws(()=>verify(source.replace(before,after)),assert.AssertionError,before);
  }
}
console.log('PASS 待审计划全文、返回、定位审核、换题及会话隔离');
