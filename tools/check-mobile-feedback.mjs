#!/usr/bin/env node
/** 只执行内存中的事件投影与反馈 RPC 回放，所有响应由测试显式提供。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const hub = read('appstate/src/main/ets/store/SessionHub.ets');
const model = read('appstate/src/main/ets/model/Trajectory.ets');
const replies = read('appstate/src/main/ets/model/QuestionReply.ets');
const json = read('connection/src/main/ets/protocol/JsonValue.ets');
const compat = file => read('dshcompat/src/main/ets/' + file + '.ets');
const aliases = compat('Aliases');
const endpoints = compat('Endpoints');
const events = compat('RemoteEvents');
const plain = value => JSON.parse(JSON.stringify(value));

function extract(source, name, member = false) {
  const start = member ? '^  (?:private )?(?:async )?' : 'function ';
  const found = source.match(new RegExp(start + name + '\\([\\s\\S]*?^' + (member ? '  ' : '') + '\\}', 'm'));
  assert.ok(found, '缺少函数 ' + name);
  return found[0];
}

function compile(source) {
  const parts = [
    json, replies.replace(/^import .*$/gm, ''), extract(compat('EventShape'), 'slotBinding'),
    ...['makeItem', 'mergeTrajectoryItem'].map(n => extract(model, n)),
    ...['isUserAuthoredEvent', 'isSystemAuthoredEvent', 'isConversationVisibleEvent'].map(n => extract(events, n)),
    ...aliases.match(/^export const (?:SESSION|MESSAGE)_FEEDBACK_\w+_ENDPOINT:.*$/gm),
    extract(compat('CompatIndex'), 'buildArgs'), extract(aliases, 'argsFor'),
    source.match(/^export const FEEDBACK_CATEGORIES:[\s\S]*?^\];/m)[0],
    ...['projectWireRecord', 'resolveSlot', 'isReasoningBlock', 'isToolCallBlock', 'asText', 'submittedPlanOf',
      'messageAttachment',
      'attachmentLeaf', 'splitBlocks', 'textFromBlocks', 'notice', 'noticeWith', 'feedbackRow',
      'feedbackFromReply'].map(n => extract(source, n)),
    'class Hub {',
    ...['feedbackSession', 'recordSessionFeedback', 'currentFeedbackRevision', 'setFeedbackRows', 'refreshFeedback', 'feedbackOf',
      'submitFeedback', 'putFeedback', 'clearFeedback', 'writeFeedback'].map(n => extract(source, n, true)),
    '}', '({Hub, projectWireRecord, mergeTrajectoryItem})'
  ];
  const shapes = new Map(Array.from(endpoints.matchAll(
    /ns: '(messageFeedback|sessionFeedback)',\s+method: '(\w+)',\s+shape: ArgsShape\.(\w+),/g),
  m => [m[1] + '/' + m[2], { shape: m[3] }]));
  return runInNewContext(stripTypeScriptTypes(parts.join('\n').replaceAll('export ', '')), {
    EventFamily: {}, ToolState: { PENDING: 'pending' }, Speaker: { USER: 'user', ASSISTANT: 'assistant', SYSTEM: 'system' },
    TrajectoryKind: { MESSAGE: 'message' }, ContentSlot: { CONTENT_BLOCKS: 'content', MODEL: 'model' },
    classifyEventType: () => 'message', familyKind: family => family, isAuditEventType: () => false,
    eventShapeOf: type => ({ standalone: true,
      slots: [{ slot: 'content', path: type === 'user/message' ? 'content' : 'message.content' }] }),
    ArgsShape: { REQUEST: 'REQUEST' }, endpointOf: key => shapes.get(key),
    util: { TextEncoder: class { encodeInto(note) { return Buffer.from(note); } } }
  });
}

const id = 'actual-message';
const draft = { messageId: id, rating: 'positive', note: '', category: '', version: '' };
const first = { ...draft, version: 'v1' };
const changed = { ...first, rating: 'negative', note: '测试', category: 'task-result', version: 'v2' };
const ok = value => ({ ok: true, value: { ok: true, value } });
const failure = error => ({ ok: true, value: { ok: false, error } });
const conflict = current => failure({ code: 'version-conflict', current });

async function verify(source) {
  const { Hub, projectWireRecord, mergeTrajectoryItem } = compile(source);
  const content = [{ type: 'text', text: '答复' }];
  const project = (event = {}, message = {}) => projectWireRecord({ type: 'event', event: {
    seq: 42, type: 'assistant/message', surfaceOp: 'append',
    data: { messageId: 'wrong', content, message: { id, content, ...message } }, ...event
  } });
  const answer = project();
  assert.equal(answer.id, 'ev-42');
  assert.equal(answer.feedbackMessageId, id);
  assert.equal(mergeTrajectoryItem(answer, project()).feedbackMessageId, id);
  assert.equal(mergeTrajectoryItem(answer, project({ surfaceOp: 'replace' })).feedbackMessageId, undefined);
  for (const item of [project({ surfaceOp: 'replace' }), project({ surfaceOp: undefined }),
    project({ type: 'user/message' }), project({ type: 'system/message' }), project({}, { id: undefined }),
    project({}, { content: '旧正文' }), project({}, { content: [] })]) {
    assert.equal(item?.feedbackMessageId, undefined);
  }

  function fixture() {
    const calls = [];
    const api = Object.assign(new Hub(), {
      activity: {}, hostRevision: 1, selectedSessionId: 'A', selectedSubagentParentId: '',
      sessions: [{ id: 'A' }, { id: 'B' }], archivedIds: [], unaryReady: true, trajectoryList: [answer],
      mobileAttachmentScoped: true, feedbackRows: [], feedbackRatings: new Map(), feedbackFor: '',
      feedbackHost: -1, feedbackRevision: 0, notify() {},
      conn: { call(endpoint, args, options) {
        const pending = Promise.withResolvers();
        calls.push({ endpoint, args, options, ...pending });
        return pending.promise;
      } }
    });
    const revision = () => api.currentFeedbackRevision();
    const invoke = (row = draft, rev = revision(), withdraw = false, confirmed = true, session = 'A') =>
      api.submitFeedback(session, row, rev, confirmed, withdraw);
    async function noCall(action, code) {
      const count = calls.length;
      const pending = action();
      assert.equal(calls.length, count, '未授权或过期操作不应发请求');
      if (code) { assert.equal((await pending).code, 'feedback.' + code); }
      else { await pending; }
    }
    function request(action, method, body) {
      const count = calls.length;
      const pending = action();
      assert.equal(calls.length, count + 1, '每次操作只允许发一个请求 ' + method);
      const call = calls[count];
      assert.equal(call.endpoint, method === 'record' ? 'sessionFeedback/record' : 'messageFeedback/' + method);
      assert.deepEqual(plain(call.args), { request: { sessionId: 'A', ...body } });
      assert.equal(call.options.allowAuthRetry, false);
      return async (response, code) => {
        const before = calls.length;
        if (response instanceof Error) { call.reject(response); } else { call.resolve(response); }
        const result = await pending;
        assert.equal(calls.length, before, '回包不得触发重放');
        if (code) { assert.equal(result.code, 'feedback.' + code); }
      };
    }
    const readList = () => request(() => api.refreshFeedback(), 'list', {});
    const create = () => request(() => invoke(), 'put', { messageId: id, ifVersion: null, rating: 'positive' });
    return { api, revision, invoke, noCall, request, readList, create };
  }

  const { api, revision, invoke, noCall, request, readList, create } = fixture();
  // 只对隔离的 Remote 发送反馈，空表单也必须有独立的用户确认。
  const record = (text = '', category = '') => api.recordSessionFeedback('A', 1, category, text, true);
  await noCall(() => api.recordSessionFeedback('A', 1, '', '', false), 'cancelled');
  await noCall(() => api.recordSessionFeedback('B', 1, '', '', true), 'unavailable');
  await noCall(() => api.recordSessionFeedback('A', 2, '', '', true), 'unavailable');
  await noCall(() => record('ignore', 'invalid'), 'unavailable');
  for (const patch of [{ archivedIds: ['A'] }, { selectedSubagentParentId: 'parent' }, { unaryReady: false }]) {
    const old = Object.assign({}, api);
    Object.assign(api, patch);
    await noCall(() => record(), 'unavailable');
    Object.assign(api, old);
  }
  const blank = request(() => record('  '), 'record', {});
  await noCall(() => record(), 'unavailable');
  await blank(ok({ recorded: true }), 'saved');
  await request(() => record('  test  ', 'other'), 'record', { text: 'test', category: 'other' })(
    ok({ recorded: true }), 'saved');
  for (const response of [new Error('lost'), failure({ code: 'session-not-found' }), { ok: false },
    ok({}), ok({ recorded: false }), ok({ recorded: 'true' })]) {
    await request(() => record(), 'record', {})(response, 'failed');
  }
  for (const patch of [{ activity: {} }, { hostRevision: 2 }, { selectedSessionId: 'B' }]) {
    const isolated = fixture();
    const finish = isolated.request(() => isolated.api.recordSessionFeedback('A', 1, '', '', true), 'record', {});
    Object.assign(isolated.api, patch);
    await finish(ok({ recorded: true }), 'unavailable');
  }
  await noCall(() => invoke(), 'unavailable');
  for (const response of [{ ok: false }, failure({ code: 'denied' }), ok({}), ok({ items: [draft] }),
    ok({ items: [first, first] }), new Error('private-marker')]) {
    await readList()(response);
    assert.equal(revision(), -1, '读取失败不等于没有评分');
  }
  const old = readList();
  await readList()(ok({ items: [] }));
  await old(ok({ items: [first] }));
  assert.equal(api.feedbackOf(id), undefined);
  const initial = revision();
  assert.ok(initial >= 0);
  await noCall(() => invoke(draft, initial, false, false), 'cancelled');
  await noCall(() => invoke(draft, initial, false, true, 'B'), 'unavailable');
  await noCall(() => invoke(first), 'conflict');
  await noCall(() => invoke(draft, initial, true), 'unavailable');
  await noCall(() => api.putFeedback(id, 'positive', ''), 'incomplete');
  for (const patch of [{ messageId: 'ev-42' }, { messageId: 'missing' }, { category: 'bogus' }, { rating: 'neutral' }]) {
    await noCall(() => invoke({ ...draft, ...patch }), 'unavailable');
  }
  for (const patch of [{ streaming: true }, { internal: true }, { speaker: 'user' }, { kind: 'tool' }]) {
    api.trajectoryList = [{ ...answer, ...patch }];
    await noCall(() => invoke(), 'unavailable');
  }
  api.trajectoryList = [answer];
  await noCall(() => invoke({ ...draft, note: '汉'.repeat(2731) }), 'note-too-large');
  const save = create();
  await noCall(() => invoke(), 'unavailable');
  await noCall(() => api.refreshFeedback());
  await save(ok(first), 'saved');
  const copy = api.feedbackOf(id);
  copy.version = 'changed';
  assert.deepEqual(plain(api.feedbackOf(id)), first);
  assert.equal(api.feedbackRatings.get(id), 'positive');
  await noCall(() => invoke(draft, initial), 'conflict');
  await noCall(() => invoke(first, revision(), true, false), 'cancelled');
  await noCall(() => api.clearFeedback(id), 'incomplete');
  await request(() => invoke({ ...changed, note: '  测试 ', version: 'v1' }), 'put',
    { messageId: id, ifVersion: 'v1', rating: 'negative', note: '测试', category: 'task-result' })(ok(changed), 'saved');
  const remove = () => request(() => invoke(changed, revision(), true), 'delete', { messageId: id, ifVersion: 'v2' });
  await remove()(ok({}), 'failed');
  assert.deepEqual(plain(api.feedbackOf(id)), changed);
  await remove()(ok({ absent: true }), 'withdrawn');
  assert.equal(api.feedbackRatings.has(id), false);

  for (const response of [{ ok: false }, failure({ code: 'denied' }), ok(draft),
    ok({ ...first, messageId: 'foreign' }), ok(changed), new Error('private-marker')]) {
    const rev = revision();
    await create()(response, 'failed');
    await noCall(() => invoke(draft, rev), 'conflict');
    assert.equal(api.feedbackOf(id), undefined);
  }
  await create()(conflict(changed), 'conflict');
  assert.deepEqual(plain(api.feedbackOf(id)), changed);
  await remove()(conflict(null), 'conflict');
  assert.equal(api.feedbackOf(id), undefined);

  for (const patch of [{ selectedSessionId: 'B' }, { activity: {} }, { hostRevision: 2 }, { unaryReady: false },
    { archivedIds: ['A'] }, { selectedSubagentParentId: 'root' }, { sessions: [{ id: 'A', origin: 'subagent' }] },
    { sessions: [{ id: 'A', parentSessionId: 'root' }] }, { sessions: [] }]) {
    const f = fixture();
    await f.readList()(ok({ items: [] }));
    const rev = f.revision();
    const complete = f.create();
    Object.assign(f.api, patch);
    await complete(ok(first), 'unavailable');
    assert.equal(f.api.feedbackRatings.has(id), false);
    assert.equal(f.revision(), -1);
    await f.noCall(() => f.invoke(draft, rev));
    if (!patch.hostRevision && !patch.activity && !patch.selectedSessionId) {
      await f.noCall(() => f.api.refreshFeedback());
    } else {
      const other = fixture();
      const reply = other.readList();
      Object.assign(other.api, patch);
      await reply(ok({ items: [first] }));
      assert.equal(other.api.feedbackRatings.size, 0);
    }
  }

  api.mobileAttachmentScoped = false;
  await noCall(() => api.putFeedback('ev-42', 'positive', ''), 'incomplete');
  await noCall(() => api.clearFeedback('ev-42'), 'incomplete');
  await request(() => api.putFeedback(id, 'positive', ''), 'put',
    { messageId: id, ifVersion: null, rating: 'positive' })(ok(first), 'saved');
  await request(() => api.clearFeedback(id), 'delete',
    { messageId: id, ifVersion: 'v1' })(ok({ absent: true }), 'withdrawn');
}

function verifyConfirmation(source) {
  const methods = ['aboutToAppear', 'aboutToDisappear', 'changed', 'confirmFeedback', 'submitConfirmed'];
  const code = ['class Dialog {', ...methods.map(n => extract(source, n, true)), '}', 'Dialog'].join('\n');
  const Dialog = runInNewContext(stripTypeScriptTypes(code), { $r: (...args) => args });
  {
    const requests = [];
    let prompt;
    const empty = { messageId: '', version: '', rating: '', category: '', note: '' };
    const dialog = Object.assign(new Dialog(), {
      sessionLevel: true, original: empty, hostLabel: 'test-host', canSubmit: true,
      getUIContext: () => ({ showAlertDialog(value) { prompt = value; } }),
      async send(row, remove) { requests.push([plain(row), remove]); return 'feedback.saved'; }
    });
    dialog.aboutToAppear();
    dialog.confirmFeedback(false);
    assert.deepEqual(plain(prompt.message), ['app.string.mobile_session_feedback_notice', 'test-host']);
    prompt.primaryButton.action();
    assert.equal(requests.length, 0);
    dialog.confirmFeedback(false);
    dialog.category = 'other';
    prompt.secondaryButton.action();
    assert.equal(requests.length, 0, '不能确认过期的说明或分类');
    dialog.confirmFeedback(false);
    prompt.secondaryButton.action();
    prompt.secondaryButton.action();
    assert.deepEqual(requests, [[{ ...empty, category: 'other' }, false]]);
  }
  for (const choice of ['positive','negative']) {
    for (const original of [{...draft,rating:''},first,changed]) {
      const requests=[];
      let prompt;
      const dialog=Object.assign(new Dialog(),{
        original:{...original}, choice, canSubmit:true, hostLabel:'test-host',
        getUIContext:()=>({showAlertDialog(value){prompt=value;}}),
        async send(row,remove){requests.push([plain(row),remove]);return 'feedback.saved';}
      });
      dialog.aboutToAppear();
      assert.equal(dialog.rating,choice);
      assert.equal(dialog.changed(),choice!==original.rating);
      assert.equal(dialog.note,original.note);
      assert.equal(dialog.category,original.category);
      assert.deepEqual(dialog.original,original);
      dialog.confirmFeedback(choice===original.rating);
      prompt.primaryButton.action();
      assert.equal(requests.length,0,'rating pick and cancellation must never write');
      dialog.confirmFeedback(choice===original.rating);
      prompt.secondaryButton.action();
      assert.deepEqual(requests,[[{...original,rating:choice},choice===original.rating]]);
    }
  }
  for (const withdraw of [false, true]) {
    const requests = [];
    let prompt;
    const dialog = Object.assign(new Dialog(), {
      original: withdraw ? first : { ...draft, rating: '' }, hostLabel: 'test-host', canSubmit: true,
      getUIContext: () => ({ showAlertDialog(value) { prompt = value; } }),
      async send(row, remove) { requests.push([plain(row), remove]); return 'feedback.saved'; }
    });
    dialog.aboutToAppear();
    dialog.confirmFeedback(false);
    assert.equal(prompt, undefined, '未修改时不能提交');
    if (!withdraw) { dialog.rating = draft.rating; }
    dialog.confirmFeedback(withdraw);
    assert.deepEqual(plain(prompt.message), ['app.string.mobile_feedback_notice', 'test-host']);
    assert.equal(prompt.primaryButton.value[0], 'app.string.mobile_feedback_cancel');
    prompt.primaryButton.action();
    assert.equal(requests.length, 0, '打开、选中、取消均不得写入');

    dialog.confirmFeedback(withdraw);
    dialog.aboutToDisappear();
    prompt.secondaryButton.action();
    dialog.aboutToAppear();
    if (!withdraw) { dialog.rating = draft.rating; }
    dialog.confirmFeedback(withdraw);
    dialog.note = '确认后修改';
    prompt.secondaryButton.action();
    assert.equal(requests.length, 0, '关闭面板、修改内容后不能沿用先前确认');

    dialog.note = '';
    dialog.confirmFeedback(withdraw);
    prompt.secondaryButton.action();
    prompt.secondaryButton.action();
    assert.deepEqual(requests, [[withdraw ? first : draft, withdraw]], '确认时仅写入一次');
  }
}

async function verifyReplyChoice(shell) {
  const code=['class Page {',extract(shell,'feedbackTarget',true),extract(shell,'openMessageFeedback',true),'}','new Page()'].join('\n');
  const view=runInNewContext(stripTypeScriptTypes(code));
  const item={feedbackMessageId:id,streaming:false};
  const entry={parts:[{kind:'text',item}]};
  const pending=[], opened=[];
  const snapshot={feedbackRevision:-1,trajectory:[item]};
  Object.assign(view,{
    composerKey:'host/session',composerSession:'session',connectGeneration:7,feedbackTicket:0,
    cachedEntries:[entry],sheet:'',snap:snapshot,flushSnapshotNow(){},
    messageSessionCurrent(key,generation){return key===this.composerKey && generation===this.connectGeneration;},
    showSheet(name){opened.push(name);},
    hub:{snapshot:()=>snapshot,feedbackOf:()=>first,refreshFeedback:()=>new Promise(done=>pending.push(done))}
  });
  await view.openMessageFeedback({...entry},'positive');
  const old=view.openMessageFeedback(entry,'positive');
  const latest=view.openMessageFeedback(entry,'negative');
  snapshot.feedbackRevision=3;
  pending[0]();
  await old;
  assert.deepEqual(opened,[]);
  pending[1]();
  await latest;
  assert.deepEqual(opened,['replyFeedback']);
  assert.equal(view.feedbackChoice,'negative');
  assert.equal(view.selectedFeedback,first);
  assert.equal(view.selectedFeedback.rating,'positive');
  snapshot.feedbackRevision=-1;
  const lost=view.openMessageFeedback(entry,'positive');
  view.composerKey='other';
  snapshot.feedbackRevision=4;
  pending[2]();
  await lost;
  assert.equal(opened.length,1);
}
const shell = read('phone/src/main/ets/mobile/MobileShell.ets');
await verifyReplyChoice(shell);
const panel = read('phone/src/main/ets/mobile/MobileFeedback.ets');
verifyConfirmation(panel);
await verify(hub);
if (process.argv.includes('--self-test')) {
  await assert.rejects(verifyReplyChoice(shell.replace('this.feedbackChoice = rating;', "this.feedbackChoice = '';")),assert.AssertionError);
  assert.throws(() => verifyConfirmation(panel.replace('? this.choice : this.original.rating','? this.original.rating : this.original.rating')),assert.AssertionError);
  assert.throws(() => verifyConfirmation(panel.replaceAll('!this.mounted', 'false')), { name: 'AssertionError' });
  for (const [before, after] of [
    ["getString(event, 'surfaceOp') === 'append'", 'true'],
    ['confirmed !== true', 'false'],
    ['this.sessionFeedbackWriting || !this.feedbackSession()', '!this.feedbackSession()'],
    ["getBoolean(getRecord(result.value, 'value'), 'recorded') === true", 'true'],
    ['ifVersion: row.version || null', 'ifVersion: row.version || undefined'],
    ["const ok = getBoolean(result.value, 'ok');", 'const ok = true;'],
    ['this.feedbackHost === this.hostRevision', 'true']
  ]) {
    assert.ok(hub.includes(before), before);
    await assert.rejects(verify(hub.replaceAll(before, after)), { name: 'AssertionError' }, before);
  }
}
console.log('PASS mobile feedback: append IDs, explicit consent, versions, conflicts, stale replies and offline guards');
