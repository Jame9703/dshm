#!/usr/bin/env node
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const mobile = name => read('phone/src/main/ets/mobile/Mobile' + name + '.ets');
const card = mobile('QuestionCard');
const shell = mobile('Shell');
const store = mobile('DraftStore');
const hub = read('appstate/src/main/ets/store/SessionHub.ets');
function verify(ui) {
  assert.ok(ui.includes('questionDraftFor(item).attach(item, this.composerHost, this.questionStore, this.questionOpening)'));
  assert.ok(ui.includes('this.questionStore?.flush()'));
  assert.ok(ui.includes('MobileDraftStore.forQuestions()'));
  assert.ok(hub.includes('questionCallId: delivery.callId,'));
  assert.ok(store.includes("store.cacheName = 'dshm-question-progress-v1.cache'"));
  assert.ok(card.includes('maskedDisplay(this.draft.preview(i))'));
  assert.ok(card.includes('this.draft.revisit(i)'));
}
verify(shell);
const source = (mobile('SecretDisplay') + '\n' + card.split('@Component')[0])
  .replace(/^import .*$/gm, '').replace('@Observed', '').replaceAll('export ', '');
const question = id => ({
  id, title: id, canSkip: true, choices: ['Red', 'Blue'].map(label => ({ id: label, label, detail: '' })),
  allowFreeText: true, multiSelect: false, planReview: false
});
function recoveryApi(model) {
  return runInNewContext(stripTypeScriptTypes(model) + '\n({ questionDraftFor, withdrawnDraftFor })', {});
}
function memoryStorage(db) {
  const key = (host, session) => JSON.stringify([host, session]);
  return {
    read: (h, s) => db.get(key(h, s)),
    put(row) {
      const k = key(row.host, row.session);
      if (row.text) db.set(k, structuredClone(row));
      else db.delete(k);
    }
  };
}
async function run(model) {
  const api = recoveryApi(model);
  const create = api.questionDraftFor;
  const db = new Map();
  const key = (host, session) => JSON.stringify([host, session]);
  const storage = memoryStorage(db);
  function mount(patch = {}, host = 'one', ready) {
    const item = { id: 'transient', sessionId: 'session', questionCallId: 'call',
      questions: [question('first'), question('second'), question('third')], ...patch };
    return create(item).attach(item, host, storage, ready);
  }
  const planKey = (sessionId = 'S') => JSON.stringify(['plan-review', sessionId]);
  const review=(call='C',detail='Plan text',host='',sessionId='S',extra={})=>{
    const q={...question('plan-review'),planReview:true,detail,approveLabel:'Red',canSkip:false};
    const raw=JSON.stringify({questions:[{id:q.id,detail,intent:{kind:'plan-review',callId:call,approve:'Red'}}]});
    return mount({sessionId,questions:[q],questionCallId:undefined,raw,...extra},host);
  };
  const old=review();
  old.edit('  Keep my revision  ');
  assert.equal(db.size,1,'unsent plan opinion is written to the question store');
  assert.ok(db.has(key('',planKey())),'plan opinion has its own store key');
  assert.equal(db.get(key('',planKey())).session,planKey());
  assert.ok(!db.has(key('','["S",""]')) && !db.has(key('','S')) && !db.has(key('','S|plan-review')),
    'plan opinion never shares ordinary question keys');
  assert.equal(review('C','Plan text','remote').custom,'');
  assert.equal(review('C','Plan text','','other').custom,'');
  const next=review();
  assert.equal(next.custom,'  Keep my revision  ');
  assert.equal(next.selected.length,0);
  next.edit('more recent');
  old.edit('stale');
  assert.ok(db.get(key('',planKey())).text.includes('"text":"more recent"'),
    'superseded writer cannot overwrite the stored opinion');
  const recent=review();
  assert.equal(recent.custom,'more recent');
  await recent.submit(async()=>false);
  const retry=review();
  assert.equal(retry.custom,'more recent');
  await retry.submit(async values=>{
    assert.deepEqual(structuredClone(values),[{id:'plan-review',selected:[],custom:'more recent'}]);
    return true;
  });
  assert.equal(review().custom,'');
  assert.equal(db.size,0,'submitted plan opinion is cleared');
  const picked=review();
  picked.toggle('Red');
  assert.equal(picked.selected.length,1);
  assert.equal(review().selected.length,0,'approval is never restored');
  review().edit('do not cross revisions');
  assert.equal(review('D').custom,'');
  assert.equal(review().custom,'');
  review().edit('prior');
  assert.equal(review('C','Updated plan').custom,'');
  review().edit('discard');
  assert.equal(review('C','Plan text','','S',{raw:'invalid'}).custom,'');
  assert.equal(review().custom,'');
  review().edit('sk-'+'1'.repeat(31));
  assert.equal(db.size,0,'masked plan opinion is never persisted');
  assert.equal(review().custom,'');
  const cancelled=review();
  cancelled.edit('cancel test');
  await cancelled.cancel(async()=>true);
  assert.equal(review().custom,'');
  assert.equal(db.size,0);
  // 存储尚未打开时先输入，迟到的恢复不覆盖新输入。
  let openReview;
  const reviewOpening = new Promise(r => { openReview = r; });
  const latePlan = { id:'late', sessionId:'S', questions:[{...question('plan-review'),planReview:true,detail:'Plan text',approveLabel:'Red',canSkip:false}],
    raw: JSON.stringify({questions:[{id:'plan-review',detail:'Plan text',intent:{kind:'plan-review',callId:'C',approve:'Red'}}]}) };
  const lateReview = create(latePlan).attach(latePlan, '', storage, reviewOpening);
  lateReview.edit('typed before open');
  openReview();
  await reviewOpening;
  assert.equal(lateReview.custom,'typed before open');
  const reopenedReview = review();
  assert.equal(reopenedReview.custom,'typed before open');
  lateReview.edit('stale');
  assert.equal(reopenedReview.custom,'typed before open','superseded writer cannot overwrite the stored opinion');
  let lateSent;
  await reopenedReview.submit(async values => { lateSent = structuredClone(values); return true; });
  assert.deepEqual(lateSent,[{id:'plan-review',selected:[],custom:'typed before open'}]);
  assert.equal(db.size,0);
  assert.equal(review().custom,'');
  // The local host is represented by an empty string in MobileShell.
  const local = mount({}, '');
  local.edit('local only');
  assert.equal(mount({}, '').custom, 'local only');
  assert.equal(mount().custom, '');
  db.clear();
  const d = mount();
  const unused = () => assert.fail('unexpected submission');
  d.toggle('Red');
  d.takingTime = true;
  await d.submit(unused);
  await d.submit(unused, true);
  d.edit(' my text ');
  const reopened = mount({ id: 'new', questionContinued: true });
  assert.equal(reopened.index, 2);
  assert.equal(reopened.preview(0), 'Red');
  assert.equal(reopened.preview(1), '');
  assert.equal(reopened.takingTime, true);
  assert.equal(reopened.custom, ' my text ');
  for (const other of [mount({}, 'two'), mount({ sessionId: 'other' }), mount({ questionCallId: 'other' }),
    mount({ questionCallId: undefined }), mount({ questions: [question('a'), question('second'), question('third')] })]) {
    assert.equal(other.index, 0);
    assert.equal(other.custom, '');
  }
  for (const bad of [{ planReview: true }, { approvalKind: 'cua-app-access' }, { canSkip: false }]) {
    const locked = mount({ questions: [{ ...question('first'), ...bad }, question('second'), question('third')] });
    assert.equal(locked.index, 0);
    locked.edit('excluded');
    assert.equal(mount().custom, ' my text ');
  }
  const row = [...db.values()][0];
  const original = row.text;
  for (const invalid of [{ selected: ['unknown'] }, { selected: ['Red', 'Blue'] }, { skipped: true },
    { remember: true }, { custom: 1 }, { selected: [{ id: 'Red' }] }]) {
    const data = JSON.parse(original);
    Object.assign(data.answers[0], invalid);
    row.text = JSON.stringify(data);
    assert.equal(mount().index, 0);
  }
  row.text = '{';
  assert.equal(mount().index, 0);
  row.text = original;
  reopened.revisit(0);
  reopened.toggle('Blue');
  await reopened.submit(unused);
  assert.equal(reopened.skipped, true);
  await reopened.submit(unused);
  assert.equal(reopened.custom, ' my text ');
  await reopened.submit(async () => false);
  assert.equal(mount().custom, ' my text ');
  let sent;
  await reopened.submit(async values => { sent = structuredClone(values); return true; });
  assert.deepEqual(sent, [{ id: 'first', selected: ['Blue'] }, { id: 'second', selected: [] },
    { id: 'third', selected: [], custom: 'my text' }]);
  assert.equal(db.size, 0);
  mount().edit('saved');
  let resolve;
  const open = new Promise(r => { resolve = r; });
  const late = mount({}, 'one', open);
  late.edit('new');
  resolve();
  await open;
  assert.equal(late.custom, 'new');
  late.edit('sk-' + '1'.repeat(30));
  assert.equal(db.size, 0);
}
async function runWithdrawal(model) {
  const api = runInNewContext(stripTypeScriptTypes(model) + '\n({ questionDraftFor, withdrawnDraftFor })', {});
  const questionDraftFor = api.questionDraftFor;
  const withdrawnDraftFor = api.withdrawnDraftFor;
  const db = new Map();
  const key = (host, session) => JSON.stringify([host, session]);
  const storage = {
    read: (h, s) => db.get(key(h, s)),
    put(row) {
      const k = key(row.host, row.session);
      if (row.text) db.set(k, structuredClone(row));
      else db.delete(k);
    }
  };
  const itemOf = (questions, patch = {}) => ({ id: 'withdraw-item', sessionId: 'session',
    questionCallId: 'call', questions, ...patch });
  const mount = item => questionDraftFor(item).attach(item, 'one', storage);
  const keptOf = item => {
    const draft = withdrawnDraftFor(item);
    return draft === undefined ? '' : draft.withdrawnText();
  };
  const colorQuestion = (patch = {}) => ({
    ...question('color'), title: 'Pick a color', multiSelect: true, ...patch
  });

  // Mounted ordinary question with a call: selection plus custom answer, multiline preserved.
  const answered = itemOf([colorQuestion()]);
  const answeredDraft = mount(answered);
  answeredDraft.toggle('Red');
  answeredDraft.edit('  first line\nsecond line  ');
  const keptDraft = withdrawnDraftFor(answered);
  assert.ok(keptDraft, 'mounted ordinary question keeps a draft');
  const keptText = keptDraft.withdrawnText();
  assert.ok(keptText.startsWith('- ' + 'Pick a color'), 'kept answer starts with a list title');
  assert.match(keptText, /\n {2}\S/, 'answer follows the title on an indented line');
  assert.ok(keptText.indexOf('Pick a color') < keptText.indexOf('Red'));
  assert.ok(keptText.includes('Red'), 'selected option is kept');
  assert.match(keptText, /first line\n[ \t]*second line/, 'multiline custom answer keeps its line break');

  // Untouched recommended initial selection and skipped questions are not kept.
  const recommendedQuestion = {
    ...question('recommended'), title: 'Recommended choice', multiSelect: false,
    choices: [
      { id: 'Red', label: 'Red (Recommended)', detail: '' },
      { id: 'Blue', label: 'Blue', detail: '' }
    ]
  };
  const recommendedItem = itemOf([recommendedQuestion]);
  mount(recommendedItem);
  assert.equal(keptOf(recommendedItem), '', 'unchanged recommended selection is not kept');
  const skippedItem = itemOf([colorQuestion({ multiSelect: false })]);
  const skippedDraft = mount(skippedItem);
  await skippedDraft.submit(async () => false, true);
  assert.equal(keptOf(skippedItem), '', 'skipped answer is not kept');

  // Sensitive values never reach the kept text.
  const secret = 'sk-' + '1'.repeat(31);
  const sensitiveItem = itemOf([colorQuestion()]);
  const sensitiveDraft = mount(sensitiveItem);
  sensitiveDraft.toggle('Blue');
  sensitiveDraft.edit(secret);
  const sensitiveText = keptOf(sensitiveItem);
  assert.ok(!sensitiveText.includes(secret), 'secret custom answer is not kept');
  assert.ok(!sensitiveText.includes('1'.repeat(31)), 'masked secret content is not exposed');

  // Submitted answers, approvals and plan reviews are excluded.
  const submittedItem = itemOf([colorQuestion({ multiSelect: false })]);
  const submittedDraft = mount(submittedItem);
  submittedDraft.toggle('Red');
  await submittedDraft.submit(async () => true);
  assert.equal(keptOf(submittedItem), '', 'submitted answers are not kept');
  const approvalItem = itemOf([{
    id: 'cua-app-access', title: 'Allow?', canSkip: false,
    choices: [{ id: 'Allow', label: 'Allow', detail: '' }, { id: 'Deny', label: 'Deny', detail: '' }],
    allowFreeText: false, multiSelect: false, planReview: false,
    approvalKind: 'cua-app-access', approveLabel: 'Allow', rejectLabel: 'Deny'
  }], { id: 'approval-item' });
  const approvalDraft = mount(approvalItem);
  approvalDraft.toggle('Allow');
  assert.equal(withdrawnDraftFor(approvalItem), undefined, 'approval is excluded');
  const planQuestion = {
    ...question('plan-review'), title: 'Plan', planReview: true, canSkip: false, allowFreeText: true,
    detail: 'Plan text', approveLabel: 'Red',
    choices: [{ id: 'Red', label: 'Red', detail: '' }, { id: 'Blue', label: 'Blue', detail: '' }]
  };
  const planItem = itemOf([planQuestion], { id: 'plan-item', questionCallId: undefined,
    raw: JSON.stringify({ questions: [{ id: 'plan-review', detail: 'Plan text',
      intent: { kind: 'plan-review', callId: 'plan-call', approve: 'Red' } }] }) });
  const planDraft = mount(planItem);
  planDraft.edit('revision');
  assert.equal(withdrawnDraftFor(planItem), undefined, 'plan review is excluded');

  // Not mounted, draft without mount, and missing call identity are excluded.
  const neverMounted = itemOf([colorQuestion()]);
  assert.equal(withdrawnDraftFor(neverMounted), undefined, 'never mounted is excluded');
  const createdOnly = itemOf([colorQuestion()]);
  questionDraftFor(createdOnly);
  assert.equal(withdrawnDraftFor(createdOnly), undefined, 'draft without mount is excluded');
  const noCall = itemOf([colorQuestion()], { questionCallId: undefined });
  mount(noCall);
  assert.equal(withdrawnDraftFor(noCall), undefined, 'question without call identity is excluded');

  // Finishing clears the original question store and the same object cannot recover again.
  db.clear();
  const doneItem = itemOf([colorQuestion()]);
  const doneDraft = mount(doneItem);
  doneDraft.toggle('Blue');
  doneDraft.edit('keep me');
  assert.equal(db.size, 1, 'edited ordinary draft is stored');
  const finishable = withdrawnDraftFor(doneItem);
  assert.ok(finishable, 'mounted draft is recoverable');
  const once = finishable.withdrawnText();
  assert.ok(once.includes('Blue') && once.includes('keep me'));
  finishable.finishWithdrawal();
  assert.equal(db.size, 0, 'original question store is cleared');
  assert.equal(keptOf(doneItem), '', 'finished object cannot recover again');
}
async function runPlanRestart(model) {
  const db = new Map();
  const storage = memoryStorage(db);
  const keyOf = (host, session) => JSON.stringify([host, session]);
  const storeKey = keyOf('', JSON.stringify(['plan-review', 'S']));
  const itemOf = (call = 'C', detail = 'Plan text', patch = {}) => {
    const q = { ...question('plan-review'), planReview: true, detail, approveLabel: 'Red', canSkip: false };
    return { id: 'plan-restart', sessionId: 'S', questions: [q], questionCallId: undefined,
      raw: JSON.stringify({ questions: [{ id: q.id, detail, intent: { kind: 'plan-review', callId: call, approve: 'Red' } }] }), ...patch };
  };
  const mountWith = (api, host = '', call = 'C', detail = 'Plan text', patch = {}) => {
    const row = itemOf(call, detail, patch);
    return api.questionDraftFor(row).attach(row, host, storage);
  };
  const first = recoveryApi(model);
  const draft = mountWith(first);
  assert.equal(draft.custom, '');
  draft.edit('重启后要找回的意见');
  assert.equal(db.size, 1);
  // 重启：全新模块上下文与全新草稿对象，只共享持久化存储，没有进程内记忆。
  const second = recoveryApi(model);
  assert.equal(mountWith(second).custom, '重启后要找回的意见', 'same host, session, request and plan version restores the opinion');
  assert.equal(mountWith(second, 'remote').custom, '', 'another host never restores the local opinion');
  assert.equal(mountWith(second, '', 'C', 'Plan text', { sessionId: 'other' }).custom, '', 'another session never restores');
  assert.equal(mountWith(second).custom, '重启后要找回的意见', 'unrelated hosts and sessions leave the stored row intact');
  // 换计划后旧意见不可回填，即使之后又收到旧请求。
  assert.equal(mountWith(second, '', 'D').custom, '');
  assert.equal(mountWith(second, '', 'C').custom, '', 'superseded plan request is not restored');
  // 同一请求但计划改版（正文变化）不可回填。
  mountWith(second).edit('旧版计划意见');
  assert.equal(mountWith(second, '', 'C', 'Plan text updated').custom, '', 'updated plan version is not restored');
  assert.equal(mountWith(second).custom, '', 'stale version opinion stays cleared');
  // 未提交意见可跨重启连续编辑，提交成功后清除。
  mountWith(second).edit('最终意见');
  const third = recoveryApi(model);
  const restored = mountWith(third);
  assert.equal(restored.custom, '最终意见');
  restored.edit('最终意见（补充）');
  const fourth = recoveryApi(model);
  assert.equal(mountWith(fourth).custom, '最终意见（补充）');
  await mountWith(fourth).submit(async () => true);
  assert.equal(db.size, 0, 'submitted opinion is cleared across restart');
  assert.equal(mountWith(fourth).custom, '', 'handled request is never restored after restart');
  // 取消（回到对话）成功后同样清除。
  mountWith(fourth).edit('取消前的意见');
  await mountWith(fourth).cancel(async () => true);
  assert.equal(db.size, 0, 'cancelled opinion is cleared across restart');
  assert.equal(mountWith(fourth).custom, '');
  // 存储尚未打开时恢复延迟到达，不覆盖用户新输入。
  mountWith(fourth).edit('已保存意见');
  const fifth = recoveryApi(model);
  let open;
  const opening = new Promise(r => { open = r; });
  const row = itemOf();
  const late = fifth.questionDraftFor(row).attach(row, '', storage, opening);
  open();
  await opening;
  assert.equal(late.custom, '已保存意见');
  const sixth = recoveryApi(model);
  let open2;
  const opening2 = new Promise(r => { open2 = r; });
  const row2 = itemOf();
  const typed = sixth.questionDraftFor(row2).attach(row2, '', storage, opening2);
  typed.edit('打开前的新输入');
  open2();
  await opening2;
  assert.equal(typed.custom, '打开前的新输入', 'late restore never overwrites typing');
  assert.equal(mountWith(sixth).custom, '打开前的新输入');
  // 损坏、超限或不属于当前请求的缓存条目不会回填，并会被清除。
  const raw = db.get(storeKey).text;
  assert.ok(raw && raw.includes('"call":"C"'));
  for (const tamper of [
    row => { row.text = '{'; },
    row => { row.text = JSON.stringify({ ...JSON.parse(raw), call: 'D' }); },
    row => { row.text = JSON.stringify({ ...JSON.parse(raw), version: 'other' }); },
    row => { row.text = JSON.stringify({ ...JSON.parse(raw), text: '' }); },
    row => { row.text = JSON.stringify({ ...JSON.parse(raw), text: 'sk-' + '1'.repeat(31) }); },
    row => { row.text = JSON.stringify({ ...JSON.parse(raw), text: 'x'.repeat(65537) }); },
    row => { row.text = JSON.stringify({ ...JSON.parse(raw), pad: 'x'.repeat(524289) }); }
  ]) {
    const saved = structuredClone(db.get(storeKey));
    tamper(db.get(storeKey));
    assert.equal(mountWith(recoveryApi(model)).custom, '', 'tampered plan opinion is rejected');
    assert.equal(db.size, 0, 'rejected plan opinion is cleared');
    db.set(storeKey, saved);
  }
}
await run(source);
await runWithdrawal(source);
await runPlanRestart(source);
if (process.argv.includes('--self-test')) {
  assert.throws(() => verify(shell.replace('this.composerHost, this.questionStore', 'this.questionStore')));
  for (const [old, replacement] of [['prior.call === call','true'],['prior.version === version','true'],
    ['[host, item.sessionId]', '[item.sessionId]'], ['[item.sessionId, call]', '[call]'], ['[item.sessionId, call]', '[item.sessionId]'],
    ['!!q.approvalKind', 'false'], ["this.saveProgress?.('');", ''], ['needsMask(text) ?', 'false ?'],
    ['if (prior !== undefined) { prior.active = false; }', ''],
    ['value.length <= REVIEW_TEXT_MAX && !needsMask(value)', 'value.length <= REVIEW_TEXT_MAX'],
    ["store.read(host, key);\n      const persisted: string = restoredReviewText", "store.read('', key);\n      const persisted: string = restoredReviewText"],
    ['data.call !== call', 'false'], ['data.version !== version', 'false']]) {
    assert.ok(source.replace(old, replacement) !== source, 'self-test mutation target missing: ' + old);
    await assert.rejects(() => run(source.replace(old, replacement)), assert.AssertionError, old);
  }
  for (const [old, replacement] of [['prior.version === version', 'true'],
    ["store.read(host, key);\n      const persisted: string = restoredReviewText", "store.read('', key);\n      const persisted: string = restoredReviewText"],
    ['data.call !== call', 'false'],
    ['data.version !== version', 'false'], ['data.text.length > REVIEW_TEXT_MAX', 'false'],
    ['needsMask(data.text)', 'false'], ['raw.length > REVIEW_RAW_MAX', 'false'],
    ["this.saveProgress?.('');", '']]) {
    assert.ok(source.replace(old, replacement) !== source, 'self-test restart mutation target missing: ' + old);
    await assert.rejects(() => runPlanRestart(source.replace(old, replacement)), assert.AssertionError, old);
  }
  for (const [pattern, replacement, label] of [
    [/(function\s+withdrawnDraftFor\s*\([^)]*\)\s*:[^{]*\{\s*)/, '$1return undefined; ', 'withdrawn lookup'],
    [/(withdrawnText\s*\(\s*\)\s*(?::\s*string\s*)?\{\s*)/, "$1return ''; ", 'withdrawn text'],
    [/(finishWithdrawal\s*\(\s*\)\s*(?::\s*void\s*)?\{\s*)/, '$1return; ', 'finish withdrawal'],
    [/function\s+needsMask\s*\([^)]*\)\s*:\s*boolean\s*\{\s*return\s+displayPattern\(\)\.test\(text\);?\s*\}/,
      'function needsMask(): boolean { return false; }', 'sensitive mask guard']
  ]) {
    assert.match(source, pattern, 'self-test mutation target missing: ' + label);
    const mutated = source.replace(pattern, replacement);
    assert.notEqual(mutated, source, 'self-test mutation did not change source: ' + label);
    await assert.rejects(() => runWithdrawal(mutated), assert.AssertionError,
      'self-test mutation is not asserted: ' + label);
  }
}
console.log('PASS question recovery, withdrawal, plan opinion restart, isolation, navigation, validation and cleanup');
