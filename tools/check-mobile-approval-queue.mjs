#!/usr/bin/env node
/** Replay the actual approval and queue paths. No Host, shell, device or network is used. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import { SessionActivity } from './lib/mobile-session-activity.mjs';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const hub = read('appstate/src/main/ets/store/SessionHub.ets');
const wire = read('appstate/src/main/ets/model/Wire.ets');
const json = read('connection/src/main/ets/protocol/JsonValue.ets');
const rpc = read('connection/src/main/ets/protocol/RpcTypes.ets');
const compat = file => read('dshcompat/src/main/ets/' + file + '.ets');
const events = compat('RemoteEvents');
const aliases = compat('Aliases');
const plain = value => JSON.parse(JSON.stringify(value));
const text = value => ({ type: 'text', text: value });
const accepted = { ok: true, value: { accepted: true } };
const failed = { ok: false, error: { code: 'test', message: 'do-not-copy' } };

function extract(source, name, member = false) {
  const start = member ? '^  (?:private )?(?:async )?' : 'function ';
  const found = source.match(new RegExp(start + name + '\\([\\s\\S]*?^' + (member ? '  ' : '') + '\\}', 'm'));
  assert.ok(found, name);
  return found[0];
}

function compile(source) {
  const shape = compat('Endpoints').match(/#session\/updateQueue',\s+ns: 'session',\s+method: 'updateQueue',\s+shape: ArgsShape\.(\w+)/);
  assert.ok(shape);
  const methods = [
    'handleWaterfall', 'addApprovalPending', 'upsertPending', 'resolvePending', 'removePending', 'resolvePendingById',
    'approvalCommand', 'decideApproval', 'answerWithResultValue', 'sendEventResult', 'declineToHandle',
    'editQueuedItem', 'removeQueuedItem', 'steerQueuedItem', 'updateQueue'
  ];
  const parts = [
    json, ...rpc.match(/^export const EVENTS_RESULT_ENDPOINT:.*$/gm),
    ...events.match(/^export const (?:WATERFALL_APPROVAL|APPROVAL_ALLOWED_ONCE|APPROVAL_REJECTED):.*$/gm),
    ...aliases.match(/^export const SESSION_UPDATE_QUEUE_ENDPOINT:.*$/gm),
    extract(aliases, 'argsFor'), extract(compat('CompatIndex'), 'buildArgs'),
    wire.match(/^let nextQueueAttachmentRevision:.*$/m)[0],
    ...['payloadFor', 'sessionUpdateQueuePayload', 'queueRemoveAction', 'queueSteerAction', 'queueEditAction',
      'readQueuedArray', 'optionalString', 'projectQueuedItems', 'queuedTextOf', 'readString'].map(n => extract(wire, n)),
    'class Hub {', ...methods.map(n => extract(source, n, true)), '}',
    '({ Hub, projectQueuedItems, readQueuedArray })'
  ];
  return runInNewContext(stripTypeScriptTypes(parts.join('\n').replaceAll('export ', '')), {
    ArgsShape: { REQUEST: 'REQUEST' }, endpointOf: () => ({ shape: shape[1] }),
    PendingKind: { APPROVAL: 'approval' }, TrajectoryKind: { TOOL: 'tool' }, ToolState: { RUNNING: 'running' },
    riskOfTool: () => '', approvalChoices: () => []
  });
}

function fixture(Hub) {
  const calls = [], logs = [];
  const api = Object.assign(new Hub(), {
    hostRevision: 3, clientId: 'stream', selectedSessionId: 'A', mobileAttachmentScoped: true,
    selectedSubagentParentId: '', selectedSubagentMode: '', running: true, activity: new SessionActivity(),
    unaryReady: true, eventsReady: true, lastError: '', pendingList: [], trajectoryList: [],
    approvalDeliveries: new WeakMap(), approvalSequence: 0, waterfallEventIds: new Map(),
    notify() {}, record(message) { logs.push(message); }, publishPendingNotice() {}, titleOf: () => 'fixture',
    conn: {
      getHostFactsClientId: () => api.clientId,
      call(endpoint, args, options) {
        const deferred = Promise.withResolvers();
        calls.push({ endpoint, args, options, ...deferred });
        return deferred.promise;
      }
    }
  });
  async function blocked(action) {
    const count = calls.length;
    const pending = action();
    assert.equal(calls.length, count, 'stale, busy or forbidden operation reached Host');
    assert.equal(await pending, false);
  }
  function request(action, endpoint, args) {
    const index = calls.length;
    const pending = action();
    assert.equal(calls.length, index + 1, 'one RPC per operation');
    const call = calls[index];
    assert.equal(call.endpoint, endpoint);
    assert.equal(call.options.allowAuthRetry, false);
    assert.deepEqual(plain(call.args), args);
    return async (result, expected) => {
      const count = calls.length;
      if (result instanceof Error) { call.reject(result); } else { call.resolve(result); }
      assert.equal(await pending, expected);
      assert.equal(calls.length, count, 'a response triggered an unexpected replay');
      assert.doesNotMatch(api.lastError + logs.join(''), /do-not-copy|command-marker/);
    };
  }
  return { api, calls, blocked, request };
}

async function approvals(Hub) {
  const { api, calls, blocked, request } = fixture(Hub);
  const offer = (toolName = 'shell', agentId = 'A') => {
    api.handleWaterfall({ event: 'approval/request', eventId: 'event', agentId,
      request: { toolName, callId: 'call', reason: 'raw reason', displayReason: { zh: '本次操作' } } });
    return api.pendingList[0];
  };
  const row = offer();
  const approve = () => api.decideApproval('event', true, false, row.approvalTicket);
  const result = value => ({ clientId: 'stream', eventId: 'event', outcome: { kind: 'result', value } });
  assert.equal(offer(), row, 'duplicate delivery must not replace a pending card');
  assert.equal(row.detail, '本次操作');
  assert.equal(row.approvalCallId, 'call');
  const tool = { kind: 'tool', callId: 'call', toolName: 'shell', toolState: 'running',
    toolArgs: JSON.stringify({ command: 'command-marker\n\u202etest', secret: 'do-not-copy' }) };
  for (const patch of [{ callId: 'other' }, { toolName: 'foreign' }, { toolState: 'success' },
    { kind: 'message' }, { toolArgs: '{' }, { toolArgs: '{"text":"other"}' }]) {
    api.trajectoryList = [{ ...tool, ...patch }];
    assert.equal(api.approvalCommand(row), '');
  }
  api.trajectoryList = [tool];
  assert.equal(api.approvalCommand(plain(row)), 'command-marker\n\\u202etest');
  assert.doesNotMatch(JSON.stringify(row), /command-marker/);
  assert.equal(calls.length, 0, 'no automatic approval');
  await blocked(() => api.decideApproval('event', true, false));
  await blocked(() => api.decideApproval('event', true, false, row.approvalTicket + 1));
  for (const patch of [{ hostRevision: 4 }, { clientId: 'other' }, { selectedSessionId: 'B' },
    { eventsReady: false }, { unaryReady: false }]) {
    const key = Object.keys(patch)[0], prior = api[key];
    Object.assign(api, patch);
    await blocked(approve);
    if (key === 'selectedSessionId') { assert.equal(api.approvalCommand(row), ''); }
    api[key] = prior;
  }
  const pending = request(approve, '$events/result', result('allowed-once'));
  await blocked(() => api.decideApproval('event', false, false, row.approvalTicket));
  await pending(failed, false);
  assert.equal(api.pendingList[0], row);
  const stale = request(approve, '$events/result', result('allowed-once'));
  api.resolvePendingById('event', 'cancelled');
  const next = offer('terminal_send');
  api.trajectoryList = [{ ...tool, toolName: 'terminal_send', toolArgs: '{"text":"input","command":"wrong"}' }];
  assert.equal(api.approvalCommand(next), 'input');
  await stale({ ok: true }, false);
  assert.equal(api.pendingList[0], next);
  await blocked(approve);
  assert.equal(api.approvalCommand(row), '');
  const reject = () => api.decideApproval('event', false, false, next.approvalTicket);
  const delayed = request(reject, '$events/result', result('rejected'));
  api.clientId = 'new';
  api.lastError = 'untouched';
  await delayed(failed, false);
  assert.equal(api.lastError, 'untouched');
  api.clientId = 'stream';
  await request(reject, '$events/result', result('rejected'))({ ok: true }, true);
  await blocked(reject);
  assert.equal(api.pendingList.length, 0);
  api.mobileAttachmentScoped = false;
  offer('shell', 'B');
  await request(() => api.decideApproval('event', true, true), '$events/result', result('allowed-once'))({ ok: true }, true);
}

async function queues({ Hub, projectQueuedItems, readQueuedArray }) {
  const { api, blocked, request } = fixture(Hub);
  const message = (id, content, kind = 'user') => ({ id, content, source: { kind } });
  const rows = [
    message('a', [text('  before'), text('after ')]),
    message('b', [text('text'), { type: 'file', path: 'do-not-copy' }]),
    message('c', [text('third')]), message('d', [{ type: 'text', text: 42 }])
  ];
  const project = (seq, messages = rows) => api.activity.update({ seq, changes: [{ key: 'inbox', val: {
    'next-turn': messages, 'next-step': [message('context', [], 'system'), message('e', [text('steer')])]
  } }] });
  project(1);
  const lookup = id => api.activity.queued.find(item => item.id === id);
  const row = plain(lookup('a'));
  assert.equal(api.activity.queued.length, 5);
  assert.equal(row.editableText, '  beforeafter ');
  assert.equal(typeof row.queueOwner, 'number');
  assert.equal(lookup('context'), undefined);
  assert.equal(lookup('c').editableText, 'third');
  assert.doesNotMatch(JSON.stringify(lookup('b')), /do-not-copy/);
  for (const id of ['b', 'd', 'e']) {
    assert.equal(lookup(id).editableText, undefined);
    await blocked(() => api.editQueuedItem(id, 'replacement', lookup(id)));
  }
  const legacy = projectQueuedItems(readQueuedArray([
    { id: '1', placement: 'queued', content: [text('flat')] },
    { id: '2', placement: 'queued', message: { content: [text('nested')] } },
    { id: '3', placement: 'context', content: [text('do-not-copy')] }
  ]));
  assert.deepEqual(plain(legacy.map(item => item.editableText)), ['flat', 'nested']);
  const files = () => projectQueuedItems(readQueuedArray([
    {id:'mixed', placement:'queued', message:{content:[text('正文'), {type:'file', attachment:{name:'a.txt'}}]}}
  ]), row.queueOwner, (kind, block) => ({kind, name:block.attachment.name, bytes:1, mediaType:'text/plain'}))[0];
  const oldFile = files();
  const replacement = files();
  assert.notEqual(oldFile.attachmentRevision, replacement.attachmentRevision);
  api.activity.queued.push(replacement);
  await blocked(() => api.removeQueuedItem('mixed', oldFile));
  await blocked(() => api.steerQueuedItem('mixed', oldFile));
  const content = '  edited\n  indent  ';
  const edit = () => api.editQueuedItem('a', content, row);
  const steer = () => api.steerQueuedItem('a', row);
  const remove = () => api.removeQueuedItem('a', row);
  const send = (action, kind) => request(action, 'session/updateQueue', { request: {
    sessionId: 'A', itemId: 'a', action: kind === 'edit' ? { kind, content: [text(content)] } : { kind }
  } });
  await blocked(() => api.editQueuedItem('a', '   ', row));
  await blocked(() => api.steerQueuedItem('e', lookup('e')));
  await blocked(() => api.removeQueuedItem('context'));
  for (const patch of [{ id: 'b' }, { placement: 'steering' }, { text: 'changed' }, { editableText: 'changed' }]) {
    await blocked(() => api.editQueuedItem('a', content, { ...row, ...patch }));
  }
  api.running = false;
  await blocked(steer);
  api.running = true;
  api.unaryReady = false;
  await blocked(edit);
  api.unaryReady = true;
  api.selectedSubagentParentId = 'parent';
  for (const mode of ['one-shot', 'unknown']) {
    api.selectedSubagentMode = mode;
    for (const action of [edit, steer, remove]) { await blocked(action); }
  }
  api.selectedSubagentMode = 'continuable';
  const pending = send(edit, 'edit');
  await blocked(remove);
  await blocked(steer);
  project(2, [message('a', [text(content)])]);
  await pending(accepted, true);
  assert.equal(lookup('a').editableText, content);
  await blocked(edit);
  project(3);
  for (const reply of [{ ok: true }, { ok: true, value: { accepted: false } }, failed, new Error('do-not-copy')]) {
    await send(steer, 'steer')(reply, false);
    assert.equal(lookup('a').placement, 'queued');
  }
  await send(steer, 'steer')(accepted, true);
  const stale = send(remove, 'remove');
  api.hostRevision++;
  api.lastError = 'untouched';
  await stale(failed, false);
  assert.equal(api.lastError, 'untouched');
  const switched = send(edit, 'edit');
  api.selectedSessionId = 'B';
  await switched(accepted, false);
  api.selectedSessionId = 'A';
  const previous = send(remove, 'remove');
  api.activity = new SessionActivity();
  project(4);
  await previous(accepted, false);
  await blocked(remove);
  const final = send(() => api.removeQueuedItem('a', plain(lookup('a'))), 'remove');
  project(5, []);
  await final(accepted, true);
  assert.equal(lookup('a'), undefined);
}

async function verify(source) {
  const api = compile(source);
  await approvals(api.Hub);
  await queues(api);
}
await verify(hub);
if (process.argv.includes('--self-test')) {
  for (const [before, after] of [
    ["outcome['value'] = value;", "outcome['value'] = { value: value };"],
    ['row.callId === item.approvalCallId', 'true'],
    ['row.approvalTicket !== observedTicket', 'false'],
    ['delivery.sending || row.sessionId', 'false || row.sessionId'],
    ['observed.queueOwner !== row.queueOwner', 'false'],
    ['observed.attachmentRevision !== row.attachmentRevision', 'false'],
    ['row.editableText === undefined', 'false'],
    ["getBoolean(result.value, 'accepted') === true", 'true'],
    ['this.queueWriter === owner ||', 'false ||']
  ]) {
    assert.ok(hub.includes(before), before);
    await assert.rejects(verify(hub.replaceAll(before, after)), { name: 'AssertionError' }, before);
  }
}
console.log('PASS mobile approvals and queue: exact scope, single delivery, raw outcome, text-only edits, stale receipts');
