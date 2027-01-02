#!/usr/bin/env node
/** 手机待答卡：检查视图接线，在内存中执行实际 ArkTS 草稿和提交逻辑。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = file => readFileSync(new URL('../phone/src/main/' + file, import.meta.url), 'utf8');
const shell = read('ets/mobile/MobileShell.ets');
const card = read('ets/mobile/MobileQuestionCard.ets');
const strings = JSON.parse(read('resources/base/element/mobile_question.json')).string;

function stripComments(code) {
  return code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}

function checkView(page, component) {
  const placement = component.match(/^  private typeInHeader\(\)[\s\S]*?^  }/m)?.[0];
  const question = { title:'Pick fruit', choices:[{}] };
  const test = runInNewContext(stripTypeScriptTypes('new class {\n'+placement+'\n}'),{legalApproval:q=>!!q.approvalKind});
  test.draft={current:()=>question};
  for(const [header,expected] of [['',true],[' Pick fruit ',true],['Fruit',false]]) {
    question.header=header;
    assert.equal(test.typeInHeader(),expected);
  }
  question.header=question.title;
  for(const key of ['planReview','approvalKind']) {
    question[key]=true;
    assert.equal(test.typeInHeader(),false);
    delete question[key];
  }
  question.choices=[];
  assert.equal(test.typeInHeader(),false);
  assert.ok(component.includes('&& !this.typeInHeader()'));

  const pending = page.match(/^  PendingCard\(item: PendingItem\) \{[\s\S]*?^  \}/m)?.[0] ?? '';
  const sheet = page.match(/^  PendingSheetLayer\(\) \{[\s\S]*?^  \}/m)?.[0] ?? '';
  const mount = page.match(/\.bindSheet\(\$\$this\.pendingSheetVisible, this\.PendingSheetLayer\(\), \{[\s\S]*?\n        \}\)/m)?.[0] ?? '';
  const rows = page.match(/^  private rebuildConversationRows\(\): void \{[\s\S]*?^  \}/m)?.[0] ?? '';
  const rowItem = page.match(/^  ConversationRowItem\(row: ConversationRow\) \{[\s\S]*?^  \}/m)?.[0] ?? '';
  const back = page.match(/^  private onShellBackTick\(\): void \{[\s\S]*?^  \}/m)?.[0] ?? '';
  assert.match(sheet, /ForEach\(this\.pendingSheetItems\(\), \(item: PendingItem\) => \{\s+this\.PendingCard\(item\);/, '待答卡只由独立浮窗按当前条目挂载');
  assert.match(sheet, /\(item: PendingItem\): string => this\.pendingSheetItemKey\(item\)/, '浮窗按唯一键重建条目');
  assert.ok(rowItem.length > 0, '缺少会话行构建器');
  assert.doesNotMatch(rowItem, /PendingCard|row\.pending/, '消息列表不得挂载待答卡');
  assert.doesNotMatch(rows, /pendingForSelected|this\.PendingCard\(/, '普通会话行不再追加待答卡');
  assert.deepEqual([...rows.matchAll(/\bpending\s*:\s*([^\s,}\n]+)/g)].map(match => match[1]), ['undefined'],
    '普通会话行不得携带待答条目');
  assert.match(mount, /preferType: SheetType\.BOTTOM/);
  assert.match(mount, /height: this\.pendingSheetHeight\(\)/);
  assert.match(page, /private pendingSheetHeight\(\)[^}]+\}\s*if \(this\.keyboardOpen\) \{ return SheetSize\.LARGE;/);
  assert.match(mount, /dragBar: false/);
  assert.match(mount, /showClose: false/);
  assert.match(mount, /enableOutsideInteractive: false/, '待答浮窗关闭外侧透传');
  assert.match(mount, /systemMaterial: this\.sheetSystemMaterial\(\)/);
  assert.match(mount, /keyboardAvoidMode: this\.pendingReviewText\(\)\.length > 0 \? SheetKeyboardAvoidMode\.RESIZE_ONLY : SheetKeyboardAvoidMode\.TRANSLATE_AND_RESIZE/);
  const disappear = mount.match(/onDisappear:\s*\(\): void => \{\s*this\.onPendingSheetDisappear\([^;]*\);\s*\}/);
  assert.ok(disappear, '待答浮窗退场需交由重入安全的 onPendingSheetDisappear 归一');
  assert.doesNotMatch(stripComments(disappear[0]), /hidePendingSheet|pendingSheetVisible\s*=(?!=)/,
    '退场回调不得直接收起浮窗或清掉当前待答');
  assert.match(page, /^  private onPendingSheetDisappear\(\): void \{/m, '缺少待答浮窗退场归一方法');
  const willDismiss = mount.match(/onWillDismiss:[^\n]*\{([\s\S]*?)\n\s*\},/)?.[1] ?? '';
  assert(willDismiss.length > 0, '待答浮窗需注册关闭守卫');
  assert.doesNotMatch(stripComments(willDismiss), /\.dismiss\(|hidePendingSheet|onPendingSheetDisappear/,
    '关闭守卫不得放行外侧、下拉或返回键关闭');
  const backCode = stripComments(back);
  const guardAt = backCode.indexOf('if (this.pendingSheetVisible)');
  assert(guardAt >= 0, '返回键需先由待答浮窗守卫拦截');
  assert.match(backCode, /if \(this\.pendingSheetVisible\) \{\s*return;\s*\}/, '待答浮窗显示时返回键不生效');
  for (const later of ['this.onCloseCloudSync()', 'this.closeSheet()', 'this.closeDetail()', 'this.returnToParent()']) {
    const at = backCode.indexOf(later);
    assert(at < 0 || guardAt < at, '待答浮窗守卫必须先于 ' + later);
  }
  assert.match(pending, /this\.decidePending\(item, false\)/);
  assert.match(pending, /this\.decidePending\(item, true\)/);
  assert.match(pending, /MobileQuestionCard\(\{/);
  assert.match(pending, /draft: questionDraftFor\(item\)/);
  assert.match(pending, /waitVisible: this\.detailOpen && this\.appForegroundActive && this\.pendingSheetVisible,/);
  assert.match(pending, /watchWait:[\s\S]*?this\.hub\.watchQuestionWait\(item, update\)/);
  assert.match(component, /@Prop @Watch\('onWaitVisibilityChanged'\) waitVisible/);
  assert.match(component, /this\.waitState === 'counting' \|\| this\.waitState === 'focused'[\s\S]*?mobile_question_take_time[\s\S]*?this\.takeTime\(\)/);
  assert.match(component, /this\.waitState === 'rejecting'[\s\S]*?mobile_question_auto_reject/);
  assert.match(component, /TouchType\.Down[\s\S]*?this\.wait\?\.holdTimeout\(\)/);
  assert.match(component, /\.enabled\(this\.waitState !== 'expired'\)/);
  assert.match(pending, /canCancel: false,/, '浮窗内问题卡不提供放弃入口');
  assert.doesNotMatch(pending, /questionCanCancel/, '浮窗校验不得沿用可放弃标记');
  assert.match(pending, /return this\.hub\.answerQuestionGroup\(item, answers\)/);
  assert.match(pending, /cancelGroup:[^\n]+this\.hub\.cancelQuestionGroup\(item\)/);
  const conversation = page.match(/^  ConversationView\(\) \{[\s\S]*?^  \}/m)?.[0] ?? '';
  // 取出实际分支条件。加载中和空态均不能覆盖已有审批或提问。
  const branches = conversation.match(/if\s*\(([^\n]+)\)\s*\{\s*LoadingProgress\(\)[\s\S]*?\}\s*else if\s*\(([^\n]+)\)\s*\{\s*Column\([\s\S]*?\}\s*else\s*\{\s*List\([\s\S]*?LazyForEach\(this\.conversationRowSource,/);
  assert(branches, '详情需区分历史加载、空态和会话列表');
  const visible = runInNewContext('(function () { if (' + branches[1] + ') return "loading"; if (' +
    branches[2] + ') return "empty"; return "list"; })');
  for (const historyLoading of [true, false, undefined]) {
    for (const trajectory of [[], [{}]]) {
      for (const waiting of [[], [{ kind: 'approval' }], [{ kind: 'question' }]]) {
        const expected = waiting.length || trajectory.length ? 'list' : historyLoading ? 'loading' : 'empty';
        assert.equal(visible.call({ snap: { historyLoading, trajectory }, pendingForSelected: () => waiting }),
          expected, '有轨迹或待处理卡时直接展示列表，仅空会话区分加载和空态');
      }
    }
  }
  const content = component.match(/^  QuestionContent\(\) \{[\s\S]*?^  \}/m)?.[0] ?? '';
  assert.match(content, /ForEach\(this\.draft\.current\(\)\.choices,[\s\S]*?this\.Choice\(choice\)/, '全部选项可见');
  assert.match(component, /this\.draft\.toggle\(choice\.id\)/);
  assert.match(content, /if \(this\.draft\.current\(\)\.allowFreeText\) \{\s+TextArea\(/);
  assert.match(content, /text: this\.draft\.custom,/);
  assert.match(content, /\.onFocus\([^\n]*this\.wait\?\.focus\(true\)[\s\S]*?\.onBlur\([^\n]*this\.wait\?\.focus\(false\)/);
  assert.match(content, /\.onChange\([\s\S]*?text !== this\.draft\.custom[\s\S]*?this\.takeTime\(\)/);
  assert.match(component, /this\.takeTime\(\);\s*this\.draft\.toggle\(choice.id\)/);
  assert.match(content, /this\.draft\.edit\(text\)/);
  const actions = component.match(/^  QuestionActions\(\) \{[\s\S]*?^  \}/m)?.[0] ?? '';
  assert.match(actions, /MobileSheetActions\(\{ actionHeight: 44 \}\)/);
  assert.doesNotMatch(content, /this\.draft\.submit\(/);
  assert.match(actions, /this\.draft\.index > 0[\s\S]*?this\.draft\.previous\(\)/);
  assert.match(actions, /this\.draft\.current\(\)\.canSkip && !this\.draft\.current\(\)\.planReview[\s\S]*?this\.draft\.submit\(this\.sendAnswer, true\)/);
  assert.match(actions, /this\.draft\.index \+ 1 < this\.draft\.questions\.length \? \$r\('app\.string\.mobile_questions_next'\)/);
  assert.match(actions, /if \(this\.draft\.canSubmit\(\)\) \{[\s\S]*?this\.draft\.submit\(this\.sendAnswer\)[\s\S]*?else \{[\s\S]*?\.enabled\(false\)/);
  assert.match(actions, /if \(this\.draft\.failed\)/);
  assert.match(component, /if \(this\.canCancel\)[\s\S]*?this\.confirmDiscard\(\)/);
  assert.match(component, /if \(!this\.draft\.minimized\)[\s\S]*?this\.QuestionContent\(\)/);
  const names = new Set(strings.filter(entry => entry.value.trim()).map(entry => entry.name));
  for (const [, name] of component.matchAll(/\$r\('app\.string\.(\w+)'\)/g)) {
    assert(names.has(name), '缺失文案 ' + name);
  }
}

function compile(source) {
  const start = source.indexOf('interface SavedQuestion');
  const end = source.indexOf('@Component');
  assert.ok(start >= 0 && end > start);
  const model = source.slice(start, end).replace('@Observed', '').replaceAll('export ', '');
  // 运行正式的确认弹窗事件回调，不执行设备组件或连接 Host。
  const methods = ['aboutToAppear', 'aboutToDisappear', 'onWaitVisibilityChanged', 'takeTime', 'confirmDiscard', 'choiceTitle'].map(name => {
    const method = source.match(new RegExp('^  (?:private )?' + name + '\\([\\s\\S]*?^  \\}', 'm'));
    assert.ok(method, name);
    return method[0];
  });
  const program = [model, 'class Panel {', ...methods, '}', '({ questionDraftFor, Panel })'].join('\n');
  return runInNewContext(stripTypeScriptTypes(program), { Light: { DANGER: 'danger' }, $r: key => key });
}

const plain = value => JSON.parse(JSON.stringify(value));
const choices = (...labels) => labels.map(label => ({ id: label, label, detail: '' }));
const question = (id, patch = {}) => ({
  id, title: id, detail: '', header: '', choices: choices('first', 'second', 'third', 'fourth'),
  canSkip: true, allowFreeText: true, multiSelect: false, planReview: false, approveLabel: '', ...patch
});
const itemFor = (...questions) => ({ id: 'event#' + questions[0].id, questions });
const selected = draft => [...draft.selected];

async function checkDraft(source) {
  const { questionDraftFor: draftFor, Panel } = compile(source);
  const ordinary = question('single');
  const multi = question('multiple', { multiSelect: true });
  const free = question('free', { choices: [] });
  const item = itemFor(ordinary, multi, free);
  const draft = draftFor(item);
  assert.equal(draftFor(item), draft, '同一待答滚出后保留草稿');
  assert.notEqual(draftFor({ ...item }), draft, '同名不同请求隔离');
  const sent = [];
  const send = async answers => { sent.push(plain(answers)); return true; };

  draft.previous();
  draft.edit('   ');
  draft.toggle('unknown');
  await draft.submit(send);
  assert.equal(draft.index, 0, '空白不能继续');
  assert.equal(sent.length, 0);
  draft.toggle('first');
  draft.toggle('fourth');
  assert.deepEqual(selected(draft), ['fourth'], '单选互斥');
  draft.toggle('fourth');
  assert.equal(draft.canSubmit(), false);
  draft.toggle('first');
  draft.edit('  自定义  ');
  assert.deepEqual(selected(draft), [], '单选自定义替代选项');
  draft.toggle('third');
  assert.equal(draft.custom, '', '单选选项覆盖自定义');
  await draft.submit(send);
  assert.equal(draft.current().id, multi.id);
  draft.toggle('first');
  draft.toggle('second');
  draft.toggle('fourth');
  draft.toggle('second');
  assert.deepEqual(selected(draft), ['first', 'fourth'], '多选可单独取消');
  draft.edit('  补充  ');
  await draft.submit(send);
  draft.edit('  仅文字  ');
  draft.previous();
  assert.equal(draft.current().id, multi.id);
  assert.equal(draft.custom, '  补充  ');
  assert.deepEqual(selected(draft), ['first', 'fourth']);
  draft.previous();
  assert.deepEqual(selected(draft), ['third']);
  draft.edit('  改写第一题  ');
  await draft.submit(send);
  await draft.submit(send);
  assert.equal(draft.custom, '  仅文字  ', '回填第一题不得覆盖其他题目');
  assert.equal(sent.length, 0, '最后一题前不外发部分答案');

  const expected = [
    { id: 'single', selected: [], custom: '改写第一题' },
    { id: 'multiple', selected: ['first', 'fourth'], custom: '补充' },
    { id: 'free', selected: [], custom: '仅文字' }
  ];
  const finish = Promise.withResolvers();
  const submit = answers => { sent.push(plain(answers)); return finish.promise; };
  const saving = draft.submit(submit);
  assert.equal(draft.canSubmit(), false);
  draft.previous();
  draft.edit('不应覆盖');
  assert.equal(draft.current().id, free.id);
  await draft.submit(submit, true);
  let cancellations = 0;
  await draft.cancel(async () => { cancellations++; return true; });
  assert.equal(cancellations, 0);
  assert.deepEqual(sent, [expected], '整组在途锁定，提交、跳过和放弃不能重入');
  finish.resolve(false);
  await saving;
  assert.equal(draft.failed, true);
  assert.equal(draft.canSubmit(), true);
  await draft.submit(async answers => { sent.push(plain(answers)); throw Error('offline'); });
  assert.equal(draft.failed, true);
  assert.equal(draft.custom, '  仅文字  ');
  draft.previous();
  assert.equal(draft.custom, '  补充  ', '失败保留各题原始输入');
  assert.deepEqual(selected(draft), ['first', 'fourth']);
  await draft.submit(send);
  await draft.submit(send);
  await draft.submit(send);
  assert.deepEqual(sent, [expected, expected, expected], '重试整组，发送成功后不重复');
  assert.equal(draft.failed, false);
  assert.equal(draft.canSubmit(), false);

  const recommend = choices('first (recommended)', 'second', 'third（推荐）', 'fourth');
  const recommendedSingle = question('one', { choices: recommend });
  const recommendedMulti = question('many', { choices: recommend, multiSelect: true });
  const group = draftFor(itemFor(recommendedSingle, recommendedMulti, free));
  const panel = Object.assign(new Panel(), { draft: group });
  const watches = [];
  panel.watchWait = update => {
    const record = { disposed: 0, held: 0, update, dispose() { this.disposed++; }, takeTime() { this.held++; } };
    watches.push(record);
    return record;
  };
  panel.aboutToAppear();
  assert.equal(watches.length, 0);
  panel.waitVisible = true;
  panel.onWaitVisibilityChanged();
  watches[0].update('counting', 3);
  assert.equal(panel.waitSeconds, 3);
  panel.takeTime();
  assert.equal(watches[0].held, 1);
  panel.waitVisible = false;
  panel.onWaitVisibilityChanged();
  assert.equal(watches[0].disposed, 1);
  watches[0].update('expired', 0);
  assert.equal(panel.waitState, '');
  panel.waitVisible = true;
  panel.onWaitVisibilityChanged();
  assert.equal(watches[1].held, 1, '只恢复当前草稿的慢慢回答选择');
  panel.aboutToDisappear();
  assert.equal(watches[1].disposed, 1);
  panel.waitVisible = false;
  assert.equal(panel.choiceTitle(recommend[0]), 'first');
  assert.deepEqual(selected(group), [recommend[0].id], '单选仅首项推荐时初选');
  assert.deepEqual(selected(draftFor(itemFor(question('later', { choices: recommend.slice(1) })))), []);
  await group.submit(send, true);
  assert.deepEqual(selected(group), [recommend[0].id, recommend[2].id], '多选可初选多个推荐');
  group.previous();
  assert.equal(group.skipped, true);
  assert.deepEqual(selected(group), []);
  group.toggle('fourth');
  assert.equal(group.skipped, false);
  await group.submit(send);
  group.edit('跳过时清空');
  await group.submit(send, true);
  group.previous();
  assert.equal(group.skipped, true);
  assert.deepEqual(selected(group), []);
  assert.equal(group.custom, '');
  group.edit('  回填  ');
  assert.equal(group.skipped, false);
  group.toggle('second');
  await group.submit(send);
  assert.equal(sent.length, 3);
  await group.submit(send, true);
  assert.deepEqual(sent.at(-1), [
    { id: 'one', selected: ['fourth'] }, { id: 'many', selected: ['second'], custom: '回填' },
    { id: 'free', selected: [] }
  ]);

  for (const planReview of [false, true]) {
    const sensitive = question(planReview ? 'plan-review' : 'approval', {
      choices: recommend.slice(0, 2), allowFreeText: planReview, canSkip: false,
      planReview, approveLabel: recommend[0].id
    });
    const guard = draftFor(itemFor(sensitive));
    assert.deepEqual(selected(guard), [], '授权与计划审核不能预选推荐动作');
    assert.equal(guard.canSubmit(), false);
    const before = sent.length;
    await guard.submit(send, true);
    assert.equal(sent.length, before, '授权与计划审核不能跳过');
    guard.toggle(recommend[0].id);
    guard.edit('  请改方案  ');
    assert.deepEqual(selected(guard), planReview ? [] : [recommend[0].id]);
    assert.equal(guard.custom, planReview ? '  请改方案  ' : '');
    await guard.submit(send);
    assert.deepEqual(sent.at(-1), [planReview
      ? { id: sensitive.id, selected: [], custom: '请改方案' }
      : { id: sensitive.id, selected: [recommend[0].id] }]);
  }

  // 计划审核四种动作的实际提交内容：同意执行、文字修订、无意见继续规划、回到对话。
  {
    const planChoices = [
      { id: 'Approve', label: 'Approve', detail: 'Approve this plan' },
      { id: 'Keep planning', label: 'Keep planning', detail: 'Keep planning' }
    ];
    const planQ = question('plan-review', {
      choices: planChoices, allowFreeText: true, canSkip: false, planReview: true, approveLabel: 'Approve'
    });
    const before = sent.length;
    const approve = draftFor(itemFor(planQ));
    approve.toggle('Approve');
    await approve.submit(send);
    assert.deepEqual(sent.at(-1), [{ id: 'plan-review', selected: ['Approve'] }],
      '同意执行只提交批准选项');
    const revised = draftFor(itemFor(planQ));
    revised.edit('  请补充回滚步骤  ');
    await revised.submit(send);
    assert.deepEqual(sent.at(-1), [{ id: 'plan-review', selected: [], custom: '请补充回滚步骤' }],
      '文字修订只提交修改意见');
    const keep = draftFor(itemFor(planQ));
    keep.toggle('Keep planning');
    assert.equal(keep.canSubmit(), true);
    await keep.submit(send);
    assert.deepEqual(sent.at(-1), [{ id: 'plan-review', selected: ['Keep planning'] }],
      '无意见继续规划提交 Keep planning 选项且不带意见');
    const discuss = draftFor(itemFor(planQ));
    let discussed = 0;
    await discuss.cancel(async () => { discussed++; return true; });
    assert.equal(discussed, 1, '回到对话走放弃本轮审核');
    assert.equal(sent.length, before + 3, '回到对话不提交答案');
  }

  const fallback = draftFor({ ...multi, id: 'event#legacy' });
  assert.equal(fallback.current().id, 'legacy');
  fallback.toggle('fourth');
  fallback.edit('  补充  ');
  const hold = Promise.withResolvers();
  const frozen = fallback.submit(() => hold.promise);
  fallback.toggle('first');
  hold.resolve(false);
  await frozen;
  assert.deepEqual(selected(fallback), ['fourth']);
  assert.equal(fallback.custom, '  补充  ');
  await fallback.submit(send);
  assert.deepEqual(sent.at(-1), [{ id: 'legacy', selected: ['fourth'], custom: '补充' }]);

  const cancelDraft = draftFor(itemFor(ordinary, multi));
  cancelDraft.toggle('first');
  await cancelDraft.submit(send);
  cancelDraft.edit('保留');
  const discarded = Promise.withResolvers();
  const discard = async () => { cancellations++; return discarded.promise; };
  let alert;
  Object.assign(panel, { draft: cancelDraft, canCancel: false, cancelGroup: discard,
    getUIContext: () => ({ showAlertDialog: config => { alert = config; } }) });
  panel.aboutToAppear();
  panel.confirmDiscard();
  assert.equal(alert, undefined, '禁止取消的请求没有放弃入口');
  panel.canCancel = true;
  panel.confirmDiscard();
  assert.equal(alert.primaryButton.value, 'app.string.mobile_questions_keep');
  alert.primaryButton.action();
  panel.confirmDiscard();
  panel.aboutToDisappear();
  alert.secondaryButton.action();
  panel.aboutToAppear();
  panel.confirmDiscard();
  panel.draft = draftFor(itemFor(ordinary));
  alert.secondaryButton.action();
  panel.draft = cancelDraft;
  panel.confirmDiscard();
  panel.canCancel = false;
  alert.secondaryButton.action();
  assert.equal(cancellations, 0, '保留、关闭、切换卡片和取消资格变化均不得放弃');
  panel.canCancel = true;
  panel.confirmDiscard();
  alert.secondaryButton.action();
  alert.secondaryButton.action();
  await cancelDraft.submit(send);
  assert.equal(cancellations, 1);
  assert.equal(cancelDraft.submitting, true);
  discarded.resolve(false);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(cancelDraft.failed, true);
  assert.equal(cancelDraft.custom, '保留');
  cancelDraft.previous();
  assert.deepEqual(selected(cancelDraft), ['first']);
  await cancelDraft.cancel(async () => { throw Error('offline'); });
  assert.equal(cancelDraft.failed, true);
  assert.equal(cancelDraft.canSubmit(), true);
  await cancelDraft.cancel(async () => { cancellations++; return true; });
  await cancelDraft.cancel(discard);
  assert.equal(cancellations, 2);
  assert.equal(cancelDraft.canSubmit(), false, '成功放弃后移除前防重');
}

checkView(shell, card);
await checkDraft(card);
if (process.argv.includes('--self-test')) {
  assert.throws(() => checkView(shell.replace(
    'waitVisible: this.detailOpen && this.appForegroundActive && this.pendingSheetVisible,', 'waitVisible: true,'), card),
    assert.AssertionError);
  await assert.rejects(checkDraft(card.replace('this.wait?.dispose();', '')), assert.AssertionError);
  assert.throws(() => checkView(shell.replace('            this.PendingCard(item);\n', ''), card), assert.AssertionError);
  const rowItem = shell.match(/^  ConversationRowItem\(row: ConversationRow\) \{[\s\S]*?^  \}/m)?.[0] ?? '';
  assert.ok(rowItem.length > 0);
  assert.throws(() => checkView(shell.replace(rowItem,
    rowItem.replace(/^  \}$/m, '    if (row.pending !== undefined) {\n      this.PendingCard(row.pending);\n    }\n  }')), card), assert.AssertionError);
  assert.throws(() => checkView(shell.replace('canCancel: false,', 'canCancel: item.questionCanCancel === true,'), card),
    assert.AssertionError);
  assert.throws(() => checkView(shell.replace(
    'enableOutsideInteractive: false,\n          systemMaterial: this.sheetSystemMaterial(),',
    'enableOutsideInteractive: true,\n          systemMaterial: this.sheetSystemMaterial(),'), card), assert.AssertionError);
  assert.throws(() => checkView(shell.replace(
    '// 不调用 action.dismiss()：阻止点外侧、下拉与返回键误关，避免待答请求被无声撤回。', '_action.dismiss();'), card),
    assert.AssertionError);
  assert.throws(() => checkView(shell.replace('pending: undefined', 'pending: this.pendingForSelected()[0]'), card),
    assert.AssertionError);
  assert.throws(() => checkView(shell.replace(
    '    if (this.pendingSheetVisible) {\n      return;\n    }\n', ''), card), assert.AssertionError);
  const disappearRoute = shell.match(/onDisappear:\s*\(\): void => \{\s*this\.onPendingSheetDisappear\([^;]*\);\s*\}/)?.[0];
  assert.ok(disappearRoute, '缺少待答浮窗退场回调');
  assert.throws(() => checkView(shell.replace(disappearRoute, 'onDisappear: (): void => { this.hidePendingSheet(); }'), card),
    assert.AssertionError, '退场回调绕过重入归一时必须失败');
  const layerBlock = shell.match(/^  PendingSheetLayer\(\) \{[\s\S]*?^  \}/m)?.[0] ?? '';
  assert.ok(layerBlock.length > 0, '缺少待答浮窗层');
  assert.throws(() => checkView(shell.replace(layerBlock,
    layerBlock.replace('(item: PendingItem): string => this.pendingSheetItemKey(item)', '(item: PendingItem): string => item.id')), card),
    assert.AssertionError, '浮窗条目键退化为 id 时必须失败');
  const missing = shell.replace('this.decidePending(item, true);', '') + '\n  this.decidePending(item, true);';
  assert.throws(() => checkView(missing, card), assert.AssertionError, '其他位置的同名调用不能冒充审批按钮');
  assert.throws(() => checkView(shell, card.replace('ForEach(this.draft.current().choices,',
    'ForEach(this.draft.current().choices.slice(0, 3),')), assert.AssertionError);
  assert.throws(() => checkView(shell.replace('this.hub.answerQuestionGroup(item, answers)',
    'this.hub.answerQuestionGroup(item, answers.slice(0, 1))'), card), assert.AssertionError);
  assert.throws(() => checkView(shell.replace('this.hub.cancelQuestionGroup(item)', 'Promise.resolve(true)'), card),
    assert.AssertionError);
  assert.throws(() => checkView(shell, card.replace('TextArea(', 'Text(')));
  for (const guard of ['if (this.snap.historyLoading === true && ', 'else if (']) {
    const prefix = guard + 'this.snap.trajectory.length === 0';
    const mutant = shell.replace(prefix + ' && this.pendingForSelected().length === 0)', prefix + ')');
    assert.notEqual(mutant, shell, '未命中待答保护条件');
    assert.throws(() => checkView(mutant, card), assert.AssertionError);
  }
  assert.throws(() => checkView(shell.replace('if (this.snap.historyLoading === true && this.snap.trajectory', 'if (false && this.snap.trajectory'), card), assert.AssertionError);
  for (const [before, after] of [
    ['question.multiSelect ?', 'false ?'],
    ['!this.submitting &&', ''],
    ['this.failed = true;', "this.custom = ''; this.failed = true;"],
    ['this.revisit(this.index - 1);', 'this.revisit(0);'],
    ['question.canSkip && !question.planReview', 'true'],
    ['this.skipped = true;', 'this.skipped = false;'],
    ['if (!question.multiSelect && text.trim().length > 0)', 'if (false)'],
    ['if (await send(answers))', 'if (await send(answers.slice(0, 1)))'],
    ['this.active && this.canCancel && current === this.draft', 'true']
  ]) {
    const mutant = card.replace(before, after);
    assert.notEqual(mutant, card, before);
    await assert.rejects(checkDraft(mutant), assert.AssertionError, before);
  }
}
console.log('PASS 手机待答卡：组题导航、跳过回填、推荐与审批、自由输入、整组防重及失败重试、取消确认、空轨迹可见');
