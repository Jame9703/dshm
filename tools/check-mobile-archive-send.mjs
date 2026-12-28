#!/usr/bin/env node
/**
 * 离线 VM 门禁：已归档会话（含子代理后代，独立 fork 除外）禁止发送提示词。
 * 覆盖普通/排队/重试/子代理/离线补发、失败保留附件、跨会话出站队列与归档竞态。
 * Usage: node tools/check-mobile-archive-send.mjs [--self-test]
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const hub = read('appstate/src/main/ets/store/SessionHub.ets');
const wire = read('appstate/src/main/ets/model/Wire.ets');
const aliases = read('dshcompat/src/main/ets/Aliases.ets');
const descriptor = read('dshcompat/src/main/ets/Endpoints.ets');
const compat = read('dshcompat/src/main/ets/CompatIndex.ets');
const json = read('connection/src/main/ets/protocol/JsonValue.ets');
const PromptMode = { QUEUE: 'queue', STEER: 'steer' };

function code(text, name, member = false) {
  const start = member ? '^  (?:private )?(?:async )?' : 'function ';
  const found = text.match(new RegExp(start + name + '\\([\\s\\S]*?^' + (member ? '  ' : '') + '\\}', 'm'));
  assert.ok(found, '找不到方法 ' + name);
  return found[0];
}

function compile(service, protocol) {
  const methods = ['archiveBlocksSend', 'sendPrompt', 'sendSubagentPrompt', 'sendPromptNow', 'sendPreparedPrompt',
    'consumeSubmittedFiles', 'flushOutbox', 'retryableFailure', 'retryGeneration',
    'archiveSession', 'unarchiveSession', 'acceptArchiveSet', 'registrySessionIds'];
  const src = [
    code(service, 'getStringArray'),
    ...aliases.match(/^export const (?:SESSION_PROMPT|SUBAGENT_PROMPT|WORKSPACE_ARCHIVE_SESSION|WORKSPACE_UNARCHIVE_SESSION)_ENDPOINT:.*$/gm),
    code(aliases, 'argsFor'), code(compat, 'buildArgs'), json,
    ...['subagentPromptPayload', 'subagentPromptAccepted', 'textPart', 'filePart', 'promptPayload',
      'projectSessionPrompt', 'readBoolean'].map(n => code(protocol, n)),
    'new class {',
    ...methods.map(n => code(service, n, true)),
    '}'
  ].join('\n').replaceAll('export ', '');
  return runInNewContext(stripTypeScriptTypes(src), {
    PromptMode, ArgsShape: { REQUEST: 'REQUEST', NAMED: 'NAMED' }, HubPhase: { LIVE: 'live' },
    endpointOf(endpoint) {
      const row = descriptor.split('  },').find(s => s.includes('#' + endpoint + "'"));
      assert.ok(row, '未知端点 ' + endpoint);
      return { shape: row.match(/shape: ArgsShape\.(\w+)/)[1] };
    },
    mintRequestId: () => 'minted', friendlyFailure: value => value,
    notice: value => ({ code: value }), noticeWith: (value, key, item) => ({ code: value, key, item })
  });
}

function create(service, protocol) {
  const api = compile(service, protocol);
  const calls = [];
  const replies = [];
  const logs = [];
  const sessions = [
    { id: 'A', origin: '', parentSessionId: '', running: false },
    { id: 'B', origin: '', parentSessionId: '', running: false },
    { id: 'P', origin: '', parentSessionId: '', running: false },
    { id: 'child', origin: 'subagent', parentSessionId: 'P', running: false },
    { id: 'grand', origin: 'subagent', parentSessionId: 'child', running: false },
    { id: 'fork', origin: 'side', parentSessionId: 'P', running: false },
    { id: 'fork0', origin: '', parentSessionId: 'P', running: false }
  ];
  const activity = {
    retryFailureSeq: 5, retryPending: false, retryInboxClear: true, queued: [],
    retryRequestId: '', retireRetry() { this.retryFailureSeq = -1; }
  };
  Object.assign(api, {
    selectedSessionId: 'A', selectedSubagentParentId: '', selectedSubagentMode: '',
    hostRevision: 1, mobileHostId: 'local', followEpoch: 1, followLastSeq: 0,
    phase: 'live', controlReady: true, historyLoading: false, unaryReady: true, running: false,
    lastError: '', promptQueuedOffline: false, attachmentRevision: 0, mobileAttachmentScoped: true,
    attachmentList: [], outboxList: [], pendingList: [], sessions,
    archivedIds: [], pendingArchiveIds: [], pinnedIds: [], pinRevision: 0, archiveRevision: 0,
    activity,
    notify() {}, record(line) { logs.push(line); },
    newPromptId() { return 'minted'; },
    stopRunWatch() {}, startRunWatch() {}, captureRunStart() {},
    scheduleSessionRefresh() {}, refreshPageSoon() {}, cancelFollow() { this.followEpoch++; },
    conn: {
      call(name, args) {
        calls.push([name, JSON.parse(JSON.stringify(args))]);
        assert.ok(replies.length, '意外发出的 RPC ' + name);
        return replies.shift();
      }
    }
  });
  const accepted = () => ({ ok: true, value: { accepted: true } });
  return { api, calls, replies, logs, activity, accepted };
}

function select(api, id, parent = '', mode = '') {
  api.selectedSessionId = id;
  api.selectedSubagentParentId = parent;
  api.selectedSubagentMode = mode;
  api.running = false;
}

const attachment = receiptId => ({ receiptId, name: receiptId + '.txt', bytes: 3, mediaType: 'text/plain' });
const accepted = () => ({ ok: true, value: { accepted: true } });

async function verify(service, protocol) {
  // 1) 已归档的直接目标：普通、排队、steer、prepared 与 sendPromptNow 均拒绝，保留附件草稿且不消费出站队列。
  {
    const { api, calls, logs } = create(service, protocol);
    select(api, 'A');
    api.archivedIds = ['A'];
    api.attachmentList = [attachment('keep-a')];
    const outbox = [{ requestId: 'old', sessionId: 'A', text: 'old', at: 1 }];
    api.outboxList = outbox;
    assert.equal(await api.sendPrompt('hello'), false);
    assert.equal(await api.sendPrompt('hello steer', true), false);
    assert.equal(await api.sendPromptNow('q1', 'A', 'queued', PromptMode.QUEUE), false);
    assert.equal(await api.sendPreparedPrompt('A', 'home', [attachment('staged')], 'q2'), false);
    assert.equal(calls.length, 0, '归档目标不得发出任何 RPC');
    assert.equal(api.promptQueuedOffline, false);
    assert.ok(api.lastError.length > 0);
    assert.equal(api.attachmentList.length, 1, '草稿附件必须保留');
    assert.equal(api.attachmentList[0].receiptId, 'keep-a');
    assert.equal(api.outboxList.length, 1, '不得消费已有出站队列');
    assert.equal(api.outboxList[0], outbox[0]);
    assert.equal(logs.some(line => line.includes('blocked archived')), true);
    assert.equal(calls.filter(item => item[0].startsWith('workspace/')).length, 0, '绝不能自动取消归档');
  }

  // 2) 离线排队：归档目标不得进入出站队列；普通离线排队保持原行为。
  {
    const { api, calls } = create(service, protocol);
    select(api, 'A');
    api.archivedIds = ['A'];
    api.unaryReady = false;
    api.attachmentList = [attachment('keep-offline')];
    assert.equal(await api.sendPrompt('offline archived'), false);
    assert.equal(api.promptQueuedOffline, false);
    assert.equal(api.outboxList.length, 0, '归档目标不能进入离线队列');
    assert.equal(api.attachmentList.length, 1);
    assert.equal(calls.length, 0);

    const normal = create(service, protocol);
    select(normal.api, 'B');
    normal.api.unaryReady = false;
    assert.equal(await normal.api.sendPrompt('offline b'), false);
    assert.equal(normal.api.promptQueuedOffline, true, '未归档会话仍可离线排队');
    assert.equal(normal.api.outboxList.length, 1);
    assert.equal(normal.calls.length, 0);

    // 离线队列中的会话在补发前被归档：flush 不发送、不消费、不清附件。
    normal.api.attachmentList = [attachment('draft-b-offline')];
    normal.api.archivedIds = ['B'];
    normal.api.unaryReady = true;
    await normal.api.flushOutbox();
    assert.equal(normal.calls.length, 0, '归档后补发必须阻止');
    assert.equal(normal.api.outboxList.length, 1, '未发送条目必须保留');
    assert.equal(normal.api.attachmentList.length, 1);
  }

  // 3) 子代理后代沿 parentId 继承归档门禁；独立 fork/side（origin 非 subagent）不误伤。
  {
    const { api, calls, replies } = create(service, protocol);
    const allSessions = api.sessions.slice();
    api.archivedIds = ['P'];
    select(api, 'child', 'P', 'continuable');
    assert.equal(await api.sendPrompt('child blocked'), false);
    select(api, 'grand', 'child', 'continuable');
    assert.equal(await api.sendPrompt('grand blocked'), false);
    select(api, 'child', 'P', 'continuable');
    assert.equal(await api.sendSubagentPrompt('sub-1', 'child', 'sub blocked', false), false);
    assert.equal(calls.length, 0, '归档子代理链不得发包');
    assert.ok(api.lastError.length > 0);

    // 子会话行缺失时按 selectedSubagentParentId 追溯。
    api.sessions = allSessions.filter(row => row.id !== 'child');
    select(api, 'ghost', 'P', 'continuable');
    assert.equal(await api.sendPrompt('missing row blocked'), false);
    assert.equal(calls.length, 0);

    // 自身归档同样阻止。
    api.sessions = allSessions;
    api.archivedIds = ['child'];
    select(api, 'child', 'P', 'continuable');
    assert.equal(await api.sendPrompt('child archived'), false);
    assert.equal(calls.length, 0);

    // 独立 fork/side 不是 subagent 后代：父会话归档不影响发送。
    api.sessions = allSessions;
    api.archivedIds = ['P'];
    for (const id of ['fork', 'fork0']) {
      select(api, id);
      replies.push(accepted());
      assert.equal(await api.sendPrompt('fork-' + id), true, '独立分支不得被归档父会话误伤 ' + id);
      const last = calls.at(-1);
      assert.equal(last[0], 'session/prompt');
      assert.equal(last[1].request.sessionId, id);
      api.running = false;
    }
  }

  // 4) 重试入口：归档或归档在途均拒绝，不置 retryPending、不发请求、保留状态；未归档时既有路径可用。
  {
    const { api, calls, replies } = create(service, protocol);
    select(api, 'A');
    api.archivedIds = ['A'];
    assert.equal(api.retryableFailure(), -1);
    assert.equal(await api.retryGeneration('A', 5, true), false);
    assert.equal(calls.length, 0);
    assert.equal(api.activity.retryPending, false);

    api.archivedIds = [];
    api.pendingArchiveIds = ['A'];
    assert.equal(api.retryableFailure(), -1, '归档在途不得显示可重试');
    assert.equal(await api.retryGeneration('A', 5, true), false);
    assert.equal(calls.length, 0);
    assert.equal(api.activity.retryPending, false);

    api.pendingArchiveIds = [];
    replies.push(accepted());
    assert.equal(await api.retryGeneration('A', 5, true), true);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0], ['session/prompt', { request: {
      requestId: 'minted', sessionId: 'A', mode: 'queue', content: []
    } }]);
  }

  // 5) 异步归档竞态：archiveSession 在途即阻止发送；成功后需用户手动取消归档，失败后解除阻止。
  {
    const { api, calls, replies } = create(service, protocol);
    select(api, 'A');
    api.attachmentList = [attachment('race-keep')];
    const deferred = Promise.withResolvers();
    replies.push(deferred.promise);
    const archiving = api.archiveSession('A');
    assert.equal((await api.archiveSession('A')).code, 'archive.failed', '同一会话的归档只允许一个在途请求');
    assert.equal(api.pendingArchiveIds.includes('A'), true);
    assert.equal(await api.sendPrompt('race send'), false, '归档在途必须拒绝发送');
    assert.equal(calls.filter(item => item[0] === 'session/prompt').length, 0);
    assert.equal(api.attachmentList.length, 1);
    deferred.resolve({ ok: true, value: { archivedSessionIds: ['A'] } });
    assert.equal((await archiving).code, 'session.archived');
    assert.equal(api.archivedIds.includes('A'), true);
    assert.equal(api.pendingArchiveIds.includes('A'), false);
    assert.equal(await api.sendPrompt('still archived'), false);
    assert.equal(calls.filter(item => item[0] === 'session/prompt').length, 0);

    const manual = Promise.withResolvers();
    replies.push(manual.promise);
    const unarchiving = api.unarchiveSession('A');
    assert.equal(await api.sendPrompt('while unarchiving'), false, '取消归档确认前仍保持阻止');
    manual.resolve({ ok: true, value: { archivedSessionIds: [] } });
    assert.equal((await unarchiving).code, 'session.unarchived');
    assert.equal(api.archivedIds.length, 0);
    replies.push(accepted());
    assert.equal(await api.sendPrompt('after manual unarchive'), true, '用户手动取消归档后可发送');
    assert.equal(api.attachmentList.length, 0, '成功后仍正常消费本次附件');
    assert.equal(calls.filter(item => item[0] === 'workspace/unarchiveSession').length, 1, '只允许用户显式取消归档');
    assert.equal(calls.filter(item => item[0] === 'workspace/archiveSession').length, 1);

    const failed = create(service, protocol);
    select(failed.api, 'A');
    failed.replies.push({ ok: false, error: { code: 'simulated', message: '' } });
    assert.equal((await failed.api.archiveSession('A')).code, 'archive.failed');
    assert.equal(failed.api.archivedIds.length, 0);
    assert.equal(failed.api.pendingArchiveIds.length, 0, '归档失败后解除保守阻止');
    failed.replies.push(accepted());
    assert.equal(await failed.api.sendPrompt('after archive failure'), true);
    assert.equal(failed.calls.length, 2, '仅发送与用户归档请求，绝不自动取消归档');
  }

  // 6) 离线 flush：归档条目留在原队列且不阻塞其它会话；失败同样保留后续条目；竞态在发包前阻止。
  {
    const { api, calls, replies } = create(service, protocol);
    select(api, 'B');
    api.archivedIds = ['A', 'P'];
    api.attachmentList = [attachment('draft-b')];
    const outbox = [
      { requestId: 'rA', sessionId: 'A', text: 'archived A', at: 1 },
      { requestId: 'rChild', sessionId: 'child', text: 'archived child', at: 2 },
      { requestId: 'rB', sessionId: 'B', text: 'healthy B', at: 3 }
    ];
    api.outboxList = outbox;
    replies.push(accepted());
    await api.flushOutbox();
    assert.equal(calls.length, 1, '只允许发送未归档的其它会话');
    assert.deepEqual(calls[0], ['session/prompt', { request: {
      requestId: 'rB', sessionId: 'B', mode: 'queue', content: [{ type: 'text', text: 'healthy B' }]
    } }]);
    assert.equal(api.outboxList.length, 2, '归档条目必须保留且顺序不变');
    assert.equal(api.outboxList[0].requestId, 'rA');
    assert.equal(api.outboxList[1].requestId, 'rChild');
    assert.equal(api.attachmentList.length, 1);

    const failing = create(service, protocol);
    select(failing.api, 'B');
    failing.api.archivedIds = ['A'];
    failing.api.attachmentList = [attachment('draft-fail')];
    failing.api.outboxList = [
      { requestId: 'fA', sessionId: 'A', text: 'archived', at: 1 },
      { requestId: 'fB1', sessionId: 'B', text: 'first fail', at: 2 },
      { requestId: 'fB2', sessionId: 'B', text: 'second keep', at: 3 }
    ];
    failing.replies.push({ ok: false, error: { code: 'offline', message: '' } });
    await failing.api.flushOutbox();
    assert.equal(failing.calls.length, 1, '归档项不发包且失败后停止');
    assert.deepEqual(failing.api.outboxList.map(item => item.requestId), ['fA', 'fB1', 'fB2']);
    assert.equal(failing.api.attachmentList.length, 1, '失败保留附件');
    failing.replies.push(accepted(), accepted());
    await failing.api.flushOutbox();
    assert.deepEqual(failing.api.outboxList.map(item => item.requestId), ['fA'], '成功后仅消费非归档条目');
    assert.deepEqual(failing.calls.map(item => item[1].request.requestId), ['fB1', 'fB1', 'fB2']);

    // 选择条目后、真正发包前会话被异步归档：sendPromptNow 在 RPC 前阻止，flush 保留该项继续其它会话。
    const racing = create(service, protocol);
    select(racing.api, 'C');
    racing.api.sessions.push({ id: 'C', origin: '', parentSessionId: '' });
    racing.api.outboxList = [
      { requestId: 'raceB', sessionId: 'B', text: 'raced', at: 1 },
      { requestId: 'raceC', sessionId: 'C', text: 'other session', at: 2 }
    ];
    const original = racing.api.sendPromptNow.bind(racing.api);
    racing.api.sendPromptNow = async (...args) => {
      if (args[1] === 'B') { racing.api.archivedIds = ['B']; }
      return await original(...args);
    };
    racing.replies.push(accepted());
    await racing.api.flushOutbox();
    assert.equal(racing.calls.length, 1, '竞态归档条目不得发包，其它会话仍补发');
    assert.equal(racing.calls[0][1].request.sessionId, 'C');
    assert.equal(racing.api.outboxList.length, 1, '竞态阻止的条目保留不消费');
    assert.equal(racing.api.outboxList[0].requestId, 'raceB');
  }
}

await verify(hub, wire);
if (process.argv.includes('--self-test')) {
  for (const [from, to, label] of [
    ['this.archivedIds?.includes(archiveCursor) === true', 'false', '已归档集合门禁失效'],
    ['this.pendingArchiveIds?.includes(archiveCursor) === true', 'false', '归档在途门禁失效'],
    ["if (archiveOrigin !== 'subagent' || archiveNext.length === 0) { break; }",
      'if (archiveNext.length === 0) { break; }', '子代理祖先过滤失效误伤独立 fork'],
    ['          cursor++;', '          queue.splice(cursor, 1);', '并发归档竞态消费出站条目'],
    ['this.pendingArchiveIds.push(sessionId);',
      '', '归档在途标记缺失']
  ]) {
    const mutated = hub.replaceAll(from, to);
    assert.notEqual(mutated, hub, '自测变异未生效 ' + label);
    await assert.rejects(verify(mutated, wire), assert.AssertionError, label);
  }
}
console.log('PASS 归档会话禁发：普通/排队/重试/子代理/离线补发、附件与队列保留、独立 fork 与竞态');