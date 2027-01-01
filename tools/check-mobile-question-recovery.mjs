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
async function run(model) {
  const api = runInNewContext(stripTypeScriptTypes(model) + '\n({ questionDraftFor, withdrawnDraftFor })', {});
  const create = api.questionDraftFor;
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
  function mount(patch = {}, host = 'one', ready) {
    const item = { id: 'transient', sessionId: 'session', questionCallId: 'call',
      questions: [question('first'), question('second'), question('third')], ...patch };
    return create(item).attach(item, host, storage, ready);
  }
  const review=(call='C',detail='Plan text',host='',sessionId='S',extra={})=>{
    const q={...question('plan-review'),planReview:true,detail,approveLabel:'Red',canSkip:false};
    const raw=JSON.stringify({questions:[{id:q.id,detail,intent:{kind:'plan-review',callId:call,approve:'Red'}}]});
    return mount({sessionId,questions:[q],questionCallId:undefined,raw,...extra},host);
  };
  const old=review();
  old.edit('  Keep my revision  ');
  assert.equal(db.size,0,'plan text never enters persistent question cache');
  assert.equal(review('C','Plan text','remote').custom,'');
  assert.equal(review('C','Plan text','','other').custom,'');
  const next=review();
  assert.equal(next.custom,'  Keep my revision  ');
  assert.equal(next.selected.length,0);
  next.edit('more recent');
  old.edit('stale');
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
  assert.equal(review().custom,'');
  const cancelled=review();
  cancelled.edit('cancel test');
  await cancelled.cancel(async()=>true);
  assert.equal(review().custom,'');
  assert.equal(db.size,0);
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
await run(source);
await runWithdrawal(source);
if (process.argv.includes('--self-test')) {
  assert.throws(() => verify(shell.replace('this.composerHost, this.questionStore', 'this.questionStore')));
  for (const [old, replacement] of [['prior.call === call','true'],['prior.detail === detail','true'],
    ['[host, item.sessionId]', '[item.sessionId]'], ['[item.sessionId, call]', '[call]'], ['[item.sessionId, call]', '[item.sessionId]'],
    ['!!q.approvalKind', 'false'], ["this.saveProgress?.('');", ''], ['needsMask(text) ?', 'false ?']]) {
    await assert.rejects(() => run(source.replace(old, replacement)), assert.AssertionError);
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
console.log('PASS question recovery, withdrawal, isolation, navigation, validation and cleanup');
