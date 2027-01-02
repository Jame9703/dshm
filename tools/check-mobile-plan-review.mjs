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
  const planTitle = text.match(/if \(this\.sheet === 'planPreview'\) \{\s*return ([^;]*mobile_plan_entry_title[^;]*);/);
  assert.ok(planTitle, '计划浮窗应显示对应计划的标题');
  const header = runInNewContext('(function(){return '+planTitle[1]+'})', {
    maskedDisplay: s => s.replace('sensitive','***'), localized: () => '计划预览', getContext: () => ({}), $r: s => s
  });
  assert.equal(header.call({ planPreviewTitle:'  方案一  ' }), '方案一');
  assert.equal(header.call({ planPreviewTitle:'方案二 sensitive' }), '方案二 ***');
  assert.equal(header.call({ planPreviewTitle:' ' }), '计划预览');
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
  const originalHeight = ctl.pendingSheetHeight();
  ctl.shellWidth=390;
  assert.ok(ctl.pendingSheetHeight()<originalHeight);
  const originalDetail=choice.detail;
  choice.detail='plan'.repeat(50);
  Object.assign(ctl,{planDecisionKey:'a',pendingSheetKey:'a',shellHeight:825,planDecisionHeight:465});
  assert.equal(ctl.pendingSheetHeight(),627);
  ctl.planDecisionKey='previous';
  assert.equal(ctl.pendingSheetHeight(),1000);
  ctl.planDecisionKey='a';
  ctl.planDecisionHeight=1200;
  assert.equal(ctl.pendingSheetHeight(),1000);
  choice.detail=originalDetail;
  const q={title:'Pick a fruit', detail:'',choices:[{label:'Apple'},{label:'Pear'}]};
  const questions=[q,{...q}];
  ctl.pendingSheetItems=()=>[{kind:'q',questions}];
  ctl.pendingSheetKey="group";
  const shortHeight=ctl.pendingSheetHeight();
  assert.ok(shortHeight>=390 && shortHeight<475);
  questions[1].choices=[{label:'Apple',detail:'long detail'},{label:'Pear'}];
  assert.ok(ctl.pendingSheetHeight()>shortHeight);
  ctl.planDecisionKey='group';
  ctl.planDecisionHeight=155;
  assert.equal(ctl.pendingSheetHeight(),333,'short question fits the current page');
  ctl.planDecisionHeight=347;
  assert.equal(ctl.pendingSheetHeight(),525,'next question can grow');
  ctl.planDecisionKey='old';
  assert.notEqual(ctl.pendingSheetHeight(),525,'ignore measurements of a different question group');
  ctl.planDecisionKey='group';
  ctl.planDecisionHeight=700;
  assert.equal(ctl.pendingSheetHeight(),1000);
  ctl.planDecisionHeight=0;
  ctl.pendingSheetItems=()=>[activePlan];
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
  // 顶部页头必须显示提取出的标题并先脱敏，空标题才回退到“计划全文”。
  assert.ok(text.includes("? maskedDisplay(this.reviewPlanTitle()) || localized(getContext(this), $r('app.string.mobile_plan_full_title'))"),
    '顶部页头应使用脱敏后的审核标题并保留回退');
  const build = question.match(/^  build\(\) \{[\s\S]*?^  \}/m)?.[0] ?? '';
  assert.match(build, /Scroll\(this\.reviewScroller\) \{\s+this\.QuestionBody\(\)\s+\}[\s\S]*?\.layoutWeight\(1\)[\s\S]*?this\.QuestionActions\(\)/);
  assert.ok(build.includes("this.reviewGrew();"));
  assert.match(build, /Number\(current.height\) < Number\(previous.height\)/);
  assert.ok(read('ets/mobile/MobileQuestionCard.ets').includes('this.planHeaderProvided ? Visibility.None : Visibility.Visible'));
  // 待审批全文传入首行 Markdown 的真实标题，避免预览标题与正文首行重复。
  const reviewCall = layer.match(/if \(this\.reviewingPlan\(\)\) \{\s+MobilePlanPreview\(\{([\s\S]*?)\n\s*\}\)/);
  assert.ok(reviewCall, '待审批全文应渲染 MobilePlanPreview');
  const reviewed = reviewCall[1];
  const titleStart = reviewed.match(/\bheaderTitle:\s*/);
  assert.ok(titleStart, '待审批全文 MobilePlanPreview 应传入 headerTitle');
  let titleEnd = -1, titleDepth = 0, titleQuote = '';
  for (let i = titleStart.index + titleStart[0].length; i < reviewed.length; i++) {
    const ch = reviewed[i];
    if (titleQuote) {
      if (ch === '\\') { i++; continue; }
      if (ch === titleQuote) { titleQuote = ''; }
      continue;
    }
    if (ch === "'" || ch === '"') { titleQuote = ch; continue; }
    if (ch === '(' || ch === '[' || ch === '{') { titleDepth++; }
    else if (ch === ')' || ch === ']' || ch === '}') { titleDepth--; }
    else if (ch === ',' && titleDepth === 0) { titleEnd = i; break; }
  }
  assert.ok(titleEnd > titleStart.index, '待审批全文 headerTitle 参数未结束');
  const headerExpr = reviewed.slice(titleStart.index + titleStart[0].length, titleEnd).trim();
  const helperCodes = new Map();
  let helperFrontier = [headerExpr];
  while (helperFrontier.length > 0) {
    const names = new Set();
    for (const sourceCode of helperFrontier) {
      for (const match of sourceCode.matchAll(/this\.([A-Za-z_$][\w$]*)\s*\(/g)) { names.add(match[1]); }
    }
    const next = [];
    for (const name of names) {
      if (helperCodes.has(name)) { continue; }
      const found = text.match(new RegExp('^  (?:private )?' + name + '\\([\\s\\S]*?^  \\}', 'm'));
      assert.ok(found, '缺少待审批标题辅助方法 ' + name);
      helperCodes.set(name, found[0]);
      next.push(found[0]);
    }
    helperFrontier = next;
  }
  const Header = runInNewContext(stripTypeScriptTypes(heading+'\nclass Header {\n' +
    [...helperCodes.values()].join('\n') + '\n}\nHeader'), {});
  const headerGetter = runInNewContext('(function(){ return (' + headerExpr + '); })', {});
  for (const [markdown, expectedTitle, expectedBody] of [
    ['# 计划标题\n\n正文第一段', '计划标题', '正文第一段'],
    ['# 计划标题\n\n- 步骤一\n- 步骤二', '计划标题', '- 步骤一\n- 步骤二'],
    ['# 计划标题  \r\n\r\n正文第一段\r\n第二行', '计划标题', '正文第一段\r\n第二行'],
    ['# 计划标题\n正文第一段', '计划标题', '正文第一段'],
    ['普通正文无标题\n第二行', '', '普通正文无标题\n第二行'],
    ['## 二级标题\n正文', '', '## 二级标题\n正文'],
    ['\uFEFF# 计划标题\n\n正文第一段', '计划标题', '正文第一段'],
    ['\n\n# 计划标题\r\n\r\n正文第一段\r\n第二行', '计划标题', '正文第一段\r\n第二行'],
    ['\uFEFF\r\n  # 计划标题  \r\n\r\n    正文缩进\r\n', '计划标题', '    正文缩进\r\n'],
    ['   # 计划标题 ###\n\n正文', '计划标题', '正文'],
    ['    # 缩进代码\n正文', '', '    # 缩进代码\n正文'],
    ['\t# 缩进代码\n正文', '', '\t# 缩进代码\n正文'],
    ['   ## 二级标题\n正文', '', '   ## 二级标题\n正文'],
    ['# 计划\u0001标题\n正文', '', '# 计划\u0001标题\n正文'],
    ['只有标题', '', '只有标题']
  ]) {
    const instance = new Header();
    instance.pendingReviewText = () => markdown;
    const title = headerGetter.call(instance);
    assert.ok(typeof title === 'string', '待审批全文标题应为字符串');
    if (expectedTitle !== undefined) { assert.equal(title.trim(), expectedTitle); }
    const formatted = Object.assign(new Format(), { markdown, headerTitle: title }).formattedBody();
    assert.equal(formatted, expectedBody, JSON.stringify(markdown));
  }
  const action = method('reviewAction');
  assert.doesNotMatch(layer, /Scroll\(/);
  assert.ok(method('PendingCard').includes('reviewScroller: this.pendingReviewScroller,'));
  assert.match(layer,/visibility\(this.reviewingPlan\(\) \? Visibility.Hidden : Visibility.Visible\)/);
  assert.ok(layer.includes('.enabled(!this.reviewingPlan())'));
  assert.match(layer,/if \(this.reviewingPlan\(\)\) \{\s+MobilePlanPreview\(\{\s+sessionId: this.composerSession,[\s\S]*?workspace: this.hub.planWorkspace\(this.composerSession, this.snap.sessionActionHost\),[\s\S]*?markdown: this.pendingReviewText\(\)/);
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
  assert.match(reader, /if \(!this.searchOnly && !this.referenceOnly && !this.page.note && !this.embeddedImage\(\) &&\s+this.pdfControlsPath !== this.page.path && this.officeFindPath !== this.page.path\) \{\s+MobileSheetActions/);
  assert.match(reader, /if \(!this\.searchOnly && !this\.pdf\(\) && !this\.office\(\) && !this\.table &&\s+\(this\.page\.previousLine !== undefined \|\| this\.page\.nextLine !== undefined\)\)/);
}
const preview = read('ets/mobile/MobilePlanPreview.ets');
const reader = read('ets/mobile/MobileWorkspace.ets');
checkSearch(preview,reader);
const heading = preview.match(/^export function mobilePlanHeading\([\s\S]*?^}/m)[0].replace('export ', '');
const formatted = preview.match(/^  private formattedBody\(\)[\s\S]*?^  }/m)[0];
const Format = runInNewContext(stripTypeScriptTypes(heading+'\nclass Format {\n'+formatted+'\n}\nFormat'));
const body = (markdown,headerTitle) => Object.assign(new Format(),{markdown,headerTitle}).formattedBody();
assert.equal(body('# Pine\r\n\r\n    code','Pine'),'    code');
assert.equal(body('# Pine\n\nText','Cove'),'# Pine\n\nText');
assert.equal(body('# Pine\n\nText',''),'# Pine\n\nText');
assert.equal(body('# Pine\n','Pine'),'# Pine\n');
assert.equal(body('\uFEFF# Pine\n\nText','Pine'),'Text');
assert.equal(body('\n\n# Pine\r\n\r\nText\r\nNext','Pine'),'Text\r\nNext');
assert.equal(body('   # Pine\n\n    code\n','Pine'),'    code\n');
assert.equal(body(' # Pine\n\n  - item\n    nested','Pine'),'  - item\n    nested');
assert.equal(body('# Pine ###\n\nText','Pine'),'Text');
assert.equal(body('    # Pine\n\nText','Pine'),'    # Pine\n\nText');
assert.equal(body('\t# Pine\n\nText','Pine'),'\t# Pine\n\nText');
assert.equal(body('## Pine\n\nText','Pine'),'## Pine\n\nText');
assert.equal(body('# Pine','Pine'),'# Pine');
assert.equal(body('\uFEFF# Pine\r\n\r\n','Pine'),'\uFEFF# Pine\r\n\r\n');
assert.ok(source.includes('headerTitle: this.planPreviewTitle'));
assert.ok(preview.includes('text: this.formattedBody()'));
assert.ok(preview.includes('Text(this.markdown)'));
assert.ok(preview.includes('copyMobileText(this.getUIContext(), this.markdown)'));
assert.ok(preview.includes('text: this.markdown'));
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
function memberOf(text, name) {
  const lines = text.split('\n');
  const head = new RegExp('^  (?:private )?(?:async )?' + name + '\\(');
  const start = lines.findIndex(line => head.test(line));
  assert.ok(start >= 0, name);
  if (lines[start].includes('{') && lines[start].trimEnd().endsWith('}')) return lines[start];
  let end = start + 1;
  while (end < lines.length && lines[end] !== '  }') end++;
  assert.ok(end < lines.length, name);
  return lines.slice(start, end + 1).join('\n');
}
function checkPlanSheet(text) {
  const names = ['planPreviewChrome','planPreviewEstimate','pendingPlanPreviewHeight','planPreviewSheetHeight',
    'planPreviewHeightHandler','planPreviewFindingHandler','planPreviewCurrent','planReviewCurrent',
    'planReviewHeightHandler','planReviewFindingHandler','planReviewOverflows','sheetFrameHeight','sheetLines','messageSessionCurrent',
    'pendingReviewText','reviewingPlan','pendingSheetHeight','reviewAction'];
  const fitMax = Number(text.match(/const PLAN_PREVIEW_FIT_MAX_VP: number = (\d+);/)?.[1]);
  assert.equal(fitMax, 620);
  const Shell = runInNewContext(stripTypeScriptTypes('class Shell {\n' + names.map(name => memberOf(text, name)).join('\n')
    + '\n}\nShell'), {PendingKind: {QUESTION: 'q', APPROVAL: 'approval'}, SheetSize: {LARGE: 1000}, PLAN_PREVIEW_FIT_MAX_VP: fitMax});
  const plan = {id: 'p', kind: 'q', sessionId: 'S', questions: [{id: 'plan-review', planReview: true, detail: '# 计划\n- a', choices: []}]};
  const live = {connected: true, selectedSessionId: 'S', sessionActionHost: 3};
  const shortPlan = '# 短计划\n- 步骤一';
  const longPlan = '# 长计划\n' + '步骤说明内容\n'.repeat(120);
  let focused = 0;
  const shell = Object.assign(new Shell(), {
    sheet: 'planPreview', sheetDismissing: false, materialSupported: true, bottomInset: 0,
    keyboardOpen: false, shellWidth: 390, shellHeight: 825, chatBodyFontSize: 15,
    active: true, detailOpen: true, connectBusy: false, composerKey: 'S|H|1', connectGeneration: 1,
    activeHostId: 'H', composerHost: 'H', composerSession: 'S',
    snap: {...live}, hub: {snapshot: () => live, terminalHostRevision: () => 3},
    planPreviewTicket: 7, planPreviewOwner: 'S|H|1', planPreviewGeneration: 1, planPreviewSession: 'S',
    planPreviewHost: 'H', planPreviewHostRevision: 3, planPreviewTitle: '计划', planPreviewMarkdown: shortPlan,
    planPreviewBodyHeight: 0, planPreviewFinding: false,
    pendingSheetVisible: true, pendingSheetKey: 'k1', pendingReviewKey: '', pendingSheetItems: () => [plan],
    pendingSheetAllowed: () => true, planReviewTicket: 5, planReviewBodyHeight: 0, planReviewFinding: false,
    getUIContext: () => ({getFocusController: () => ({clearFocus() { focused++; }})})
  });
  assert.equal(shell.sheetFrameHeight(false), 96);
  assert.equal(shell.planPreviewChrome(), 90);
  shell.materialSupported = false; assert.equal(shell.planPreviewChrome(), 78); shell.materialSupported = true;
  assert.equal(shell.planPreviewCurrent(7), true);
  assert.equal(shell.planPreviewCurrent(6), false);
  // 历史预览：首帧估算、实测、边界、长文、搜索与键盘
  assert.equal(shell.planPreviewEstimate(shortPlan, 40), 54);
  assert.equal(shell.planPreviewSheetHeight(0), 240);
  assert.equal(shell.planPreviewSheetHeight(58), 308);
  const h7 = shell.planPreviewHeightHandler(7), f7 = shell.planPreviewFindingHandler(7);
  h7(180.4);
  assert.equal(shell.planPreviewBodyHeight, 181);
  assert.equal(shell.planPreviewSheetHeight(0), 367);
  assert.equal(shell.planPreviewSheetHeight(58), 435);
  for (const bad of [NaN, 0, -20, Infinity, '180px']) h7(bad);
  assert.equal(shell.planPreviewBodyHeight, 181);
  h7(434); assert.equal(shell.planPreviewBodyHeight, 434); assert.equal(shell.planPreviewSheetHeight(0), 620);
  h7(435); assert.equal(shell.planPreviewSheetHeight(0), 1000);
  h7(181); assert.equal(shell.planPreviewSheetHeight(0), 367);
  f7(true); assert.equal(shell.planPreviewFinding, true); assert.equal(shell.planPreviewSheetHeight(0), 1000);
  f7(false); assert.equal(shell.planPreviewSheetHeight(0), 367);
  shell.keyboardOpen = true; assert.equal(shell.planPreviewSheetHeight(0), 1000); shell.keyboardOpen = false;
  assert.equal(shell.planPreviewSheetHeight(0), 367);
  shell.planPreviewBodyHeight = 0; shell.planPreviewMarkdown = longPlan;
  assert.equal(shell.planPreviewEstimate(longPlan, 40), 1848);
  assert.equal(shell.planPreviewSheetHeight(0), 1000);
  shell.planPreviewMarkdown = shortPlan;
  shell.planPreviewBodyHeight = 181;
  // 收起中、旧票据与切换会话/浮层的迟到回调一律失效
  shell.sheetDismissing = true;
  h7(300); f7(true);
  assert.equal(shell.planPreviewBodyHeight, 181); assert.equal(shell.planPreviewFinding, false);
  shell.sheetDismissing = false;
  shell.planPreviewTicket = 8; shell.planPreviewBodyHeight = 0; shell.planPreviewFinding = false;
  h7(300); f7(true);
  assert.equal(shell.planPreviewBodyHeight, 0); assert.equal(shell.planPreviewFinding, false);
  const h8 = shell.planPreviewHeightHandler(8), f8 = shell.planPreviewFindingHandler(8);
  h8(300); assert.equal(shell.planPreviewBodyHeight, 300);
  f8(true); assert.equal(shell.planPreviewFinding, true);
  f8(true); assert.equal(shell.planPreviewFinding, true);
  f8(false); assert.equal(shell.planPreviewFinding, false);
  shell.snap.selectedSessionId = 'T'; live.selectedSessionId = 'T';
  h8(420); f8(true);
  assert.equal(shell.planPreviewBodyHeight, 300); assert.equal(shell.planPreviewFinding, false);
  shell.snap.selectedSessionId = 'S'; live.selectedSessionId = 'S';
  live.connected = false; h8(420); assert.equal(shell.planPreviewBodyHeight, 300); live.connected = true;
  shell.sheet = ''; h8(420); assert.equal(shell.planPreviewBodyHeight, 300); shell.sheet = 'planPreview';
  // 审批页全文：估算、实测、搜索、键盘、长文及边界
  shell.pendingReviewKey = 'k1'; shell.planReviewTicket = 5; shell.planReviewBodyHeight = 0; shell.planReviewFinding = false;
  assert.equal(shell.reviewingPlan(), true);
  assert.equal(shell.pendingPlanPreviewHeight(), 212);
  assert.equal(shell.pendingSheetHeight(), 212);
  const rh5 = shell.planReviewHeightHandler('k1', 5), rf5 = shell.planReviewFindingHandler('k1', 5);
  rh5(200.6); assert.equal(shell.planReviewBodyHeight, 201);
  assert.equal(shell.pendingPlanPreviewHeight(), 359);
  assert.equal(shell.pendingSheetHeight(), 359);
  rf5(true); assert.equal(shell.planReviewFinding, true);
  assert.equal(shell.pendingPlanPreviewHeight(), 1000); assert.equal(shell.pendingSheetHeight(), 1000);
  rf5(false); assert.equal(shell.pendingSheetHeight(), 359);
  shell.keyboardOpen = true;
  assert.equal(shell.pendingPlanPreviewHeight(), 1000); assert.equal(shell.pendingSheetHeight(), 1000);
  shell.keyboardOpen = false;
  rh5(462); assert.equal(shell.pendingPlanPreviewHeight(), 620);
  rh5(463); assert.equal(shell.pendingPlanPreviewHeight(), 1000);
  for (const bad of [NaN, 0, -3, Infinity]) rh5(bad);
  assert.equal(shell.planReviewBodyHeight, 463);
  rh5(201);
  const longReview = '# 长计划\n' + '审批说明内容\n'.repeat(120);
  plan.questions[0].detail = longReview; shell.planReviewBodyHeight = 0;
  assert.equal(shell.planPreviewEstimate(longReview, 72), 1848);
  assert.equal(shell.pendingPlanPreviewHeight(), 1000);
  plan.questions[0].detail = '# 计划\n- a';
  // 审批页迟到回调：旧票据、换题、隐藏、空题、清键与 0 票据均失效
  shell.planReviewTicket = 6; shell.planReviewBodyHeight = 0; shell.planReviewFinding = false;
  rh5(400); rf5(true);
  assert.equal(shell.planReviewBodyHeight, 0); assert.equal(shell.planReviewFinding, false);
  const rh6 = shell.planReviewHeightHandler('k1', 6), rf6 = shell.planReviewFindingHandler('k1', 6);
  rh6(240.2); rf6(true);
  assert.equal(shell.planReviewBodyHeight, 241); assert.equal(shell.planReviewFinding, true);
  assert.equal(shell.pendingSheetHeight(), 1000);
  rf6(false); assert.equal(shell.pendingSheetHeight(), 399);
  shell.pendingSheetKey = 'k2';
  rh6(500); rf6(true);
  assert.equal(shell.planReviewBodyHeight, 241); assert.equal(shell.planReviewFinding, false);
  shell.pendingSheetKey = 'k1';
  shell.pendingSheetVisible = false; rh6(500); rf6(true);
  assert.equal(shell.planReviewBodyHeight, 241); assert.equal(shell.planReviewFinding, false);
  shell.pendingSheetVisible = true;
  shell.pendingSheetItems = () => []; rh6(500); rf6(true);
  assert.equal(shell.planReviewBodyHeight, 241); assert.equal(shell.planReviewFinding, false);
  shell.pendingSheetItems = () => [plan];
  shell.pendingReviewKey = ''; rh6(500); rf6(true);
  assert.equal(shell.planReviewBodyHeight, 241); assert.equal(shell.planReviewFinding, false);
  shell.pendingReviewKey = 'k1'; shell.planReviewTicket = 0;
  const rh0 = shell.planReviewHeightHandler('k1', 0), rf0 = shell.planReviewFindingHandler('k1', 0);
  rh0(100); rf0(true);
  assert.equal(shell.planReviewBodyHeight, 241); assert.equal(shell.planReviewFinding, false);
  shell.planReviewTicket = 6;
  // 进入/退出全文即换票据并清空实测与搜索态
  shell.planReviewBodyHeight = 313; shell.planReviewFinding = true;
  shell.reviewAction('k1', 'read');
  assert.equal(shell.pendingReviewKey, 'k1');
  assert.equal(shell.planReviewTicket, 7);
  assert.equal(shell.planReviewBodyHeight, 0);
  assert.equal(shell.planReviewFinding, false);
  assert.ok(focused > 0);
  rh6(321); rf6(true);
  assert.equal(shell.planReviewBodyHeight, 0); assert.equal(shell.planReviewFinding, false);
  const rh7 = shell.planReviewHeightHandler('k1', 7);
  rh7(222); assert.equal(shell.planReviewBodyHeight, 222);
  shell.reviewAction('k1', 'back');
  assert.equal(shell.pendingReviewKey, '');
  assert.equal(shell.planReviewTicket, 8);
  assert.equal(shell.planReviewBodyHeight, 0);
  assert.equal(shell.planReviewFinding, false);
  rh7(333); assert.equal(shell.planReviewBodyHeight, 0);
  // 单计划已测量高度一律优先（含短计划与空行），固定加 162，触及窗口上限取大窗
  plan.questions[0].detail = '# 短计划\n\n- 步骤一';
  shell.planDecisionKey = 'k1'; shell.planDecisionHeight = 200;
  assert.equal(shell.pendingSheetHeight(), 362);
  assert.match(text, /@State private shellHeight: number = 0;/);
  shell.shellHeight = 390;
  assert.equal(shell.pendingSheetHeight(), 1000);
  shell.shellHeight = 825;
  assert.equal(shell.pendingSheetHeight(), 362, '收起键盘后恢复紧凑审核');
  shell.planDecisionHeight = 626; assert.equal(shell.pendingSheetHeight(), 788);
  shell.planDecisionHeight = 627; assert.equal(shell.pendingSheetHeight(), 1000);
  shell.planDecisionKey = 'stale'; shell.planDecisionHeight = 200;
  assert.equal(shell.pendingSheetHeight(), 416, '过期键回退现有预估');
  plan.questions[0].detail = '# 计划\n- a';
  // 前往审核仅在双键一致、视口已测且内容超出 2vp 阈值时溢出
  Object.assign(shell, {planDecisionKey: 'k1', planViewportKey: 'k1', planDecisionHeight: 503, planViewportHeight: 500});
  assert.equal(shell.planReviewOverflows(), true);
  const overflowCases = [
    [{planDecisionHeight: 502}, '阈值内不溢出'], [{planDecisionKey: ''}, '空决策键'],
    [{planDecisionKey: 'stale'}, '过期决策键'], [{planViewportKey: ''}, '空视口键'],
    [{planViewportKey: 'stale'}, '过期视口键'], [{planViewportHeight: 0}, '未测视口'],
    [{pendingSheetKey: ''}, '待答键为空'], [{pendingSheetKey: 'k2'}, '待答键切换']
  ];
  for (const [changes, reason] of overflowCases) {
    const saved = {planDecisionHeight: shell.planDecisionHeight, planViewportHeight: shell.planViewportHeight,
      planDecisionKey: shell.planDecisionKey, planViewportKey: shell.planViewportKey,
      pendingSheetKey: shell.pendingSheetKey};
    Object.assign(shell, changes);
    assert.equal(shell.planReviewOverflows(), false, reason);
    Object.assign(shell, saved);
    assert.equal(shell.planReviewOverflows(), true);
  }
  assert.match(memberOf(text, 'PendingSheetLayer'), /if \(this\.planReviewOverflows\(\)\) \{\s+this\.ReviewControl\(this\.pendingSheetKey, 'options',/);
  // 清理点与组件接线
  const reset = memberOf(text, 'resetSheetState');
  assert.ok(reset.includes('this.planPreviewTicket++;'));
  assert.ok(reset.includes('this.planPreviewBodyHeight = 0;'));
  assert.ok(reset.includes('this.planPreviewFinding = false;'));
  const open = memberOf(text, 'openPlanPreview');
  assert.ok(open.includes('const ticket: number = ++this.planPreviewTicket;'));
  assert.match(open, /this\.planPreviewBodyHeight = 0;\s+this\.planPreviewFinding = false;[\s\S]*this\.showSheet\('planPreview'\)/);
  assert.match(text, /if \(this\.sheet === 'planPreview' && name !== 'planPreview'\) \{\s+this\.planPreviewBodyHeight = 0;\s+this\.planPreviewFinding = false;\s+\}/);
  const sync = memberOf(text, 'syncPendingSheet');
  assert.match(sync, /this\.pendingReviewKey !== key\) \{\s+this\.pendingReviewKey = '';\s+this\.planReviewTicket\+\+;\s+this\.planReviewBodyHeight = 0;\s+this\.planReviewFinding = false;/);
  const hide = memberOf(text, 'hidePendingSheet');
  assert.match(hide, /this\.reviewEditorKey = '';\s+this\.pendingReviewKey = '';\s+this\.planReviewTicket\+\+;\s+this\.planReviewBodyHeight = 0;\s+this\.planReviewFinding = false;/);
  const gone = memberOf(text, 'onPendingSheetDisappear');
  assert.match(text, /private onPendingSheetDisappear\(\): void \{\s+if \(this\.pendingSheetVisible[\s\S]*?return;\s+\}\s+this\.planReviewTicket\+\+;\s+this\.planReviewBodyHeight = 0;\s+this\.planReviewFinding = false;/);
  assert.match(text, /if \(this\.sheet === 'planPreview' && !this\.planPreviewCurrent\(this\.planPreviewTicket\)\) \{\s+this\.closeSheet\(\);\s+\}/);
  assert.ok(text.includes("if (this.reviewingPlan()) { return this.pendingPlanPreviewHeight(); }"));
  assert.ok(text.includes(": this.sheet === 'planPreview' ? this.planPreviewSheetHeight(notice)"));
  assert.ok(text.includes("this.sheet === 'planPreview' && this.planPreviewCurrent(this.planPreviewTicket)"));
  assert.ok(text.includes('onBodyHeight: this.planPreviewHeightHandler(this.planPreviewTicket),'));
  assert.ok(text.includes('onFinding: this.planPreviewFindingHandler(this.planPreviewTicket)'));
  assert.ok(text.includes('onBodyHeight: this.planReviewHeightHandler(this.pendingSheetKey, this.planReviewTicket),'));
  assert.ok(text.includes('onFinding: this.planReviewFindingHandler(this.pendingSheetKey, this.planReviewTicket)'));
}
function checkPlanWidget(ui) {
  const names = ['aboutToAppear','aboutToDisappear','currentBodyHeight','emitHeight','reportHeight','updateFinding','closeSearch'];
  const Widget = runInNewContext(stripTypeScriptTypes('class Widget {\n' + names.map(name => memberOf(ui, name)).join('\n')
    + '\n}\nWidget'), {});
  const emitted = [], found = [];
  let focused = 0;
  const w = Object.assign(new Widget(), {
    mounted: false, raw: false, finding: false, rawHeight: 0, formattedHeight: 0, reportedHeight: 0, reportedFinding: false,
    onBodyHeight: height => emitted.push(height), onFinding: finding => found.push(finding),
    getUIContext: () => ({getFocusController: () => ({clearFocus() { focused++; }})})
  });
  w.reportHeight(100, false);
  w.updateFinding(true);
  assert.deepEqual(emitted, []); assert.deepEqual(found, []);
  w.finding = false;
  w.aboutToAppear();
  w.reportHeight(120.3, false);
  assert.deepEqual(emitted, [121]);
  w.reportHeight(121, false);
  assert.deepEqual(emitted, [121]);
  w.reportHeight(150, true);
  assert.equal(w.rawHeight, 0); assert.deepEqual(emitted, [121]);
  w.raw = true;
  w.reportHeight(80.1, true);
  assert.deepEqual(emitted, [121, 81]);
  w.reportHeight(200, false);
  assert.equal(w.formattedHeight, 121); assert.deepEqual(emitted, [121, 81]);
  w.raw = false;
  w.reportHeight(120.9, false);
  assert.deepEqual(emitted, [121, 81, 121]);
  w.updateFinding(true);
  assert.deepEqual(found, [true]); assert.equal(w.finding, true);
  w.raw = true;
  w.reportHeight(95, true);
  assert.equal(w.rawHeight, 95); assert.deepEqual(emitted, [121, 81, 121]);
  w.closeSearch();
  assert.equal(focused, 1); assert.equal(w.finding, false); assert.deepEqual(found, [true, false]);
  assert.deepEqual(emitted, [121, 81, 121, 95]);
  w.updateFinding(false);
  assert.deepEqual(found, [true, false]);
  w.updateFinding(true);
  assert.deepEqual(found, [true, false, true]);
  w.closeSearch();
  assert.equal(focused, 2); assert.deepEqual(found, [true, false, true, false]);
  assert.deepEqual(emitted, [121, 81, 121, 95, 95]);
  for (const bad of [NaN, 0, -5, Infinity, '12px']) w.reportHeight(bad, true);
  assert.equal(w.rawHeight, 95); assert.deepEqual(emitted, [121, 81, 121, 95, 95]);
  w.raw = false;
  w.reportHeight(120.2, false);
  assert.deepEqual(emitted, [121, 81, 121, 95, 95, 121]);
  w.aboutToDisappear();
  w.reportHeight(300, false);
  w.updateFinding(true);
  w.closeSearch();
  assert.equal(focused, 3);
  assert.equal(w.formattedHeight, 121);
  assert.deepEqual(found, [true, false, true, false]);
  assert.deepEqual(emitted, [121, 81, 121, 95, 95, 121]);
  assert.equal((ui.match(/this\.reportHeight\(Number\(area\.height\), false\)/g) ?? []).length, 1);
  assert.equal((ui.match(/this\.reportHeight\(Number\(area\.height\), true\)/g) ?? []).length, 1);
  assert.ok(ui.includes('if (this.finding) this.closeSearch();\n            else this.updateFinding(true);'));
}
verify(source);
await checkPause(source);
checkPlanSheet(source);
checkPlanWidget(preview);
if (process.argv.includes('--self-test')) {
  assert.throws(()=>checkSearch(preview.replace('readOnly: true','readOnly: false'),reader),assert.AssertionError);
  assert.throws(()=>checkSearch(preview,reader.replaceAll('!this.searchOnly && ','')),assert.AssertionError);
  assert.throws(()=>checkSearch(preview,reader.replace('this.pdfControlsPath !== this.page.path && this.officeFindPath !== this.page.path) {','true && this.officeFindPath !== this.page.path) {')),assert.AssertionError);
  for(const before of ['live.goalRevision !== this.snap.goalRevision','live.goalId !== this.snap.goalId',
    'key !== this.discussionGoalKey(item)',"note.code !== 'goal.paused'"]) {
    assert.ok(source.includes(before));
    await assert.rejects(checkPause(source.replace(before,'false')),assert.AssertionError);
  }
  for (const anchor of ['Scroll(this.reviewScroller)', 'this.QuestionActions()', 'this.reviewGrew(); }\n      })']) {
    assert.ok(card.includes(anchor));
    assert.throws(() => verify(source, card.replace(anchor, '')), assert.AssertionError);
  }
  const pendingLayer = source.match(/^  PendingSheetLayer\(\)[\s\S]*?^  \}/m)?.[0];
  assert.ok(pendingLayer, '待审批全文浮层缺失');
  const pendingHeaderLine = pendingLayer.match(/\bheaderTitle:\s*[^\n]+/)?.[0];
  assert.ok(pendingHeaderLine, '待审批全文缺少 headerTitle');
  assert.throws(() => verify(source.replace(pendingHeaderLine, "headerTitle: '',")), assert.AssertionError);
  assert.throws(() => verify(source.replace(pendingHeaderLine, "headerTitle: '固定标题',")), assert.AssertionError);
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
  for (const [before, after] of [
    ["if (this.reviewingPlan()) { return this.pendingPlanPreviewHeight(); }", ''],
    [": this.sheet === 'planPreview' ? this.planPreviewSheetHeight(notice)", ": this.sheet === 'planPreview' ? SheetSize.LARGE"],
    ['this.keyboardOpen || this.planPreviewFinding) { return SheetSize.LARGE; }', 'this.planPreviewFinding) { return SheetSize.LARGE; }'],
    ['this.keyboardOpen || this.planReviewFinding) { return SheetSize.LARGE; }', 'this.planReviewFinding) { return SheetSize.LARGE; }'],
    ['this.sheetDismissing || !Number.isFinite(measured) || measured <= 0 || !this.planPreviewCurrent(ticket)', '!Number.isFinite(measured) || measured <= 0'],
    ['if (this.sheetDismissing || this.planPreviewFinding === finding || !this.planPreviewCurrent(ticket)) {', 'if (this.planPreviewFinding === finding) {'],
    ['ticket > 0 && ticket === this.planReviewTicket && key.length > 0', 'ticket > 0 && key.length > 0'],
    ['&& key === this.pendingReviewKey\n', ''],
    ['this.planReviewBodyHeight > 0 ? this.planReviewBodyHeight', 'false ? 0'],
    ['this.planPreviewBodyHeight > 0 ? this.planPreviewBodyHeight', 'false ? 0'],
    ['this.planPreviewTicket++;\n    this.planPreviewOwner', 'this.planPreviewOwner'],
    ['const ticket: number = ++this.planPreviewTicket;', 'const ticket: number = this.planPreviewTicket;'],
    ["this.pendingReviewKey = '';\n          this.planReviewTicket++;", "this.pendingReviewKey = '';"],
    ["this.reviewEditorKey = '';\n    this.pendingReviewKey = '';\n    this.planReviewTicket++;", "this.reviewEditorKey = '';\n    this.pendingReviewKey = '';"],
    ["if (this.sheet === 'planPreview' && name !== 'planPreview') {\n        this.planPreviewBodyHeight = 0;\n        this.planPreviewFinding = false;\n      }", ''],
    ['onBodyHeight: this.planPreviewHeightHandler(this.planPreviewTicket),', ''],
    ['onFinding: this.planPreviewFindingHandler(this.planPreviewTicket)', ''],
    ['onBodyHeight: this.planReviewHeightHandler(this.pendingSheetKey, this.planReviewTicket),', ''],
    ['onFinding: this.planReviewFindingHandler(this.pendingSheetKey, this.planReviewTicket)', ''],
    ["this.sheet === 'planPreview' && this.planPreviewCurrent(this.planPreviewTicket)", 'true'],
    ["if (this.sheet === 'planPreview' && !this.planPreviewCurrent(this.planPreviewTicket)) {", 'if (false) {'],
    ['if (this.planReviewOverflows()) {', "if (this.pendingReviewText().length > 180 || this.pendingReviewText().split('\\n').length > 6) {"],
    ['this.planDecisionHeight + 162', 'this.planDecisionHeight + 208'],
    ['this.planDecisionHeight > this.planViewportHeight + 2', 'this.planDecisionHeight > this.planViewportHeight']
  ]) {
    assert.ok(source.includes(before), before);
    assert.throws(() => checkPlanSheet(source.replace(before, after)), assert.AssertionError, before);
  }
  const fit = 'return total > PLAN_PREVIEW_FIT_MAX_VP ? SheetSize.LARGE : total;';
  for (const name of ['pendingPlanPreviewHeight', 'planPreviewSheetHeight']) {
    const body = memberOf(source, name);
    assert.equal(body.split(fit).length, 2, name);
    const broken = source.replace(body, () => body.replace(fit, 'return total;'));
    assert.throws(() => checkPlanSheet(broken), assert.AssertionError, name);
  }
  for (const [before, after] of [
    ['if (!this.mounted || this.finding) { return; }', 'if (this.finding) { return; }'],
    ['if (!this.mounted || raw !== this.raw) { return; }', 'if (raw !== this.raw) { return; }'],
    ['if (height <= 0 || height === this.reportedHeight) { return; }', 'if (height <= 0) { return; }'],
    ['if (!this.mounted || this.reportedFinding === finding) { return; }', 'if (!this.mounted) { return; }'],
    ['this.reportedHeight = 0;\n    this.emitHeight();', 'this.reportedHeight = 0;'],
    ['    this.updateFinding(false);\n    // 退出搜索后强制重报', '    // 退出搜索后强制重报'],
    ['if (!Number.isFinite(measured) || measured <= 0) { return; }', 'if (measured <= 0) { return; }'],
    ['this.reportHeight(Number(area.height), true);', 'this.reportHeight(Number(area.height), false);'],
    ['this.reportHeight(Number(area.height), false);', ''],
    ['else this.updateFinding(true);', 'else this.finding = true;']
  ]) {
    assert.ok(preview.includes(before), before);
    assert.throws(() => checkPlanWidget(preview.replaceAll(before, after)), assert.AssertionError, before);
  }
}
console.log('PASS 待审计划全文、返回、定位审核、换题及会话隔离');
