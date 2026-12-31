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
  const create = runInNewContext(stripTypeScriptTypes(model) + '\nquestionDraftFor', {});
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
await run(source);
if (process.argv.includes('--self-test')) {
  assert.throws(() => verify(shell.replace('this.composerHost, this.questionStore', 'this.questionStore')));
  for (const [old, replacement] of [['prior.call === call','true'],['prior.detail === detail','true'],
    ['[host, item.sessionId]', '[item.sessionId]'], ['[item.sessionId, call]', '[call]'], ['[item.sessionId, call]', '[item.sessionId]'],
    ['!!q.approvalKind', 'false'], ["this.saveProgress?.('');", ''], ['needsMask(text) ?', 'false ?']]) {
    await assert.rejects(() => run(source.replace(old, replacement)), assert.AssertionError);
  }
}
console.log('PASS question recovery, isolation, navigation, validation and cleanup');
