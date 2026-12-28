#!/usr/bin/env node
/**
 * 离线验证手机端会话已读状态：真实 SessionReadingModel、SessionHub 的 follow/mark/ack 与可见轮次投影。
 * 只读取项目源码与合成帧/合成响应，不连接 Host，不访问任何用户数据。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const hubSource = read('appstate/src/main/ets/store/SessionHub.ets');
let readingSource = read('appstate/src/main/ets/store/SessionReading.ets');
const json = read('connection/src/main/ets/protocol/JsonValue.ets');
const compat = file => read('dshcompat/src/main/ets/' + file + '.ets');
const aliases = compat('Aliases');
const endpoints = compat('Endpoints');
const compatIndex = compat('CompatIndex');
const plain = value => JSON.parse(JSON.stringify(value));

function extract(source, pattern) {
  const found = source.match(pattern);
  assert.ok(found, 'missing source ' + pattern);
  return found[0];
}
function method(source, name) {
  return extract(source, new RegExp('^  (?:private )?(?:async )?' + name + '\\([\\s\\S]*?^  \\}', 'm'));
}
function block(source, name) {
  return method(source, name);
}
function compile(parts, context) {
  return runInNewContext(stripTypeScriptTypes(parts.join('\n').replaceAll('export ', '')), context);
}

const shapes = new Map(Array.from(endpoints.matchAll(
  /ns: '(sessionStatus)',\s+method: '(\w+)',\s+shape: ArgsShape\.(\w+),/g,
), match => [match[1] + '/' + match[2], { shape: match[3] }]));
assert.equal(shapes.get('sessionStatus/follow')?.shape, 'NONE');
assert.equal(shapes.get('sessionStatus/mark')?.shape, 'NAMED');

let activeHubSource = hubSource;
function readingContext() {
  const body = readingSource.replace(/^import .*$/gm, '');
  const code = [
    json, extract(aliases, /function argsFor\([\s\S]*?^}/m),
    extract(compatIndex, /function buildArgs\([\s\S]*?^}/m),
    body,
    'class Hub {',
    ...['stopSessionReadingStream', 'openSessionReadingStream', 'markSessionReading', 'acknowledgeReading']
      .map(name => method(activeHubSource, name)),
    '}',
    '({ Hub, Model: SessionReadingModel })'
  ].join('\n');
  return compile([code], {
    ArgsShape: { REQUEST: 'REQUEST', UNDERSCORE_REQUEST: 'UNDERSCORE_REQUEST', NONE: 'NONE', NAMED: 'NAMED' },
    endpointOf: key => shapes.get(key)
  });
}

function readingFixture() {
  const { Hub, Model } = readingContext();
  const calls = [], streams = [], logs = [];
  let notifications = 0;
  const api = new Hub();
  Object.assign(api, {
    readingModel: new Model(), readingEpoch: 0, readingSerial: 0, cancelSessionReading: undefined,
    sessionReadingWriter: new Map(), sessionReadingAttempts: new Map(), sessionReadingEnteredId: '',
    visibleCompletedTurn: 0, hostRevision: 7, unaryReady: true, selectedSessionId: 'A',
    sessions: [{ id: 'A' }, { id: 'B' }, { id: 'C' }],
    record(line) { logs.push(line); }, notify() { notifications += 1; },
    conn: {
      openStream(endpoint, args, sink) {
        assert.equal(endpoint, 'sessionStatus/follow');
        assert.deepEqual(plain(args), {});
        const stream = { endpoint, args: plain(args), sink, closed: 0 };
        streams.push(stream);
        return () => { stream.closed += 1; };
      },
      call(endpoint, args, options) {
        assert.equal(endpoint, 'sessionStatus/mark');
        const pending = Promise.withResolvers();
        calls.push({ endpoint, args: plain(args), options: options === undefined ? undefined : plain(options), ...pending });
        return pending.promise;
      }
    }
  });
  const open = () => { api.openSessionReadingStream(); return streams.at(-1); };
  const emit = (item, stream = streams.at(-1)) => { stream.sink.onItem(item); };
  const stop = stream => { stream.sink.onEnd(); };
  return { api, calls, streams, logs, open, emit, stop, get notifications() { return notifications; } };
}

const row = (id, fields = {}) => ({
  sessionId: id, completedTurn: 0, readTurn: 0, manualUnread: false, failed: false, ...fields
});
const baseline = (...items) => ({ type: 'baseline', items });
const changed = state => ({ type: 'changed', state });
const ok = () => ({ ok: true, value: {} });
const fail = (code = 'session-status/unavailable') => ({ ok: false, error: { code } });

async function verifyReading(hub) {
  const verifySource = hub === hubSource;
  activeHubSource = hub;
  if (verifySource) {
    assert.match(method(hub, 'bindMobileHost'), /this\.readingModel !== undefined\) \{ this\.readingModel\.reset\(\)/);
    assert.match(method(hub, 'bindMobileHost'), /this\.visibleCompletedTurn = 0/);
    assert.match(method(hub, 'connect'), /this\.openSessionReadingStream\(\)/);
    assert.match(method(hub, 'disconnect'), /this\.stopSessionReadingStream\(\)/);
    assert.match(method(hub, 'openFollowSession'), /this\.visibleCompletedTurn = 0/);
    assert.match(method(hub, 'openFollowSession'), /this\.sessionReadingEnteredId = sessionId/);
    assert.match(method(hub, 'snapshot'), /sessionReading: this\.readingModel === undefined/);
    assert.match(method(hub, 'snapshot'), /sessionReadingReady:/);
    assert.match(method(hub, 'snapshot'), /visibleCompletedTurn: this\.visibleCompletedTurn \?\? 0/);
    assert.match(readingSource, /export interface SessionReadingRow \{/);
    assert.match(read('appstate/src/main/ets/Index.ets'), /export type \{ SessionReadingRow \} from '\.\/store\/SessionReading'/);
  }

  // 帧顺序、严格校验、整表替换与断开保留。
  {
    const f = readingFixture();
    const { api } = f;
    assert.equal(api.readingModel.ready, false);
    const first = f.open();
    assert.equal(f.streams.length, 1);
    f.emit(changed(row('A', { completedTurn: 2, readTurn: 1 })), first);
    assert.equal(api.readingModel.ready, false, 'changed before baseline');
    assert.equal(api.readingModel.row('A'), undefined);
    for (const bad of [{}, { type: 'baseline' }, { type: 'baseline', items: 'x' },
      { type: 'baseline', items: [row('A', { completedTurn: -1 })] },
      { type: 'baseline', items: [row('A', { readTurn: 1.5 })] },
      { type: 'baseline', items: [row('A', { manualUnread: 'no' })] },
      { type: 'baseline', items: [row('A'), row('A', { completedTurn: 1 })] },
      { type: 'baseline', items: [row('')] }, { type: 'baseline', items: [row('A\u0000')] }]) {
      f.emit(bad, first);
      assert.equal(api.readingModel.ready, false);
      assert.equal(api.readingModel.row('A'), undefined);
    }
    f.emit(baseline(row('A', { completedTurn: 2, readTurn: 1 }),
      row('B', { completedTurn: 1, readTurn: 1, manualUnread: true, failed: true })), first);
    assert.equal(api.readingModel.ready, true);
    let rows = api.readingModel.rowsSnapshot();
    assert.deepEqual(plain(rows.get('A')), row('A', { completedTurn: 2, readTurn: 1, unread: true }));
    assert.deepEqual(plain(rows.get('B')), row('B', { completedTurn: 1, readTurn: 1, manualUnread: true, failed: true, unread: true }));
    rows.get('A').readTurn = 99;
    assert.equal(api.readingModel.row('A').readTurn, 1, 'snapshot map is isolated');
    for (const bad of [{ type: 'changed' }, { type: 'changed', state: row('A', { completedTurn: '3' }) },
      { type: 'changed', state: row('A', { failed: 1 }) }, { type: 'unknown' }]) {
      f.emit(bad, first);
      assert.equal(api.readingModel.row('A').completedTurn, 2);
      assert.equal(api.readingModel.ready, true);
    }
    f.emit(changed(row('A', { completedTurn: 3, readTurn: 3, failed: true })), first);
    assert.deepEqual(plain(api.readingModel.row('A')), row('A', { completedTurn: 3, readTurn: 3, failed: true, unread: false }));
    f.emit(baseline(row('A', { completedTurn: 1, readTurn: 0 })), first);
    assert.equal(api.readingModel.row('B'), undefined, 'baseline replaces complete table');
    assert.equal(api.readingModel.row('A').completedTurn, 1);

    const second = f.open();
    assert.equal(first.closed, 1);
    f.emit(baseline(row('A', { completedTurn: 9, readTurn: 9 })), first);
    assert.equal(api.readingModel.row('A').completedTurn, 1, 'old generation frame discarded');
    f.emit(baseline(row('B', { completedTurn: 4, readTurn: 2 })), second);
    second.sink.onError('session-status/unavailable', 'synthetic');
    assert.equal(api.readingModel.ready, false, 'stream failure disables writes');
    assert.equal(api.readingModel.row('B').completedTurn, 4, 'records retained while degraded');
    assert.equal(await api.markSessionReading('B', 7, true), false);
    assert.equal(f.calls.length, 0);
    const third = f.open();
    f.emit(baseline(row('B', { completedTurn: 4, readTurn: 3 })), third);
    second.sink.onItem(changed(row('B', { completedTurn: 99, readTurn: 99 })));
    third.sink.onEnd();
    assert.equal(api.readingModel.ready, false);
    second.sink.onItem(changed(row('B', { completedTurn: 100, readTurn: 100 })));
    assert.equal(api.readingModel.row('B').completedTurn, 4, 'old stream end/frames inert');
  }

  // 显式 mark：参数/主机/就绪/篡改 id 校验、同会话去重、乱序回执与失败不自动重放。
  {
    const f = readingFixture();
    const { api } = f;
    const stream = f.open();
    f.emit(baseline(row('A', { completedTurn: 2, readTurn: 1 }), row('B', { completedTurn: 4, readTurn: 2 })), stream);
    for (const args of [['A', 6, true], ['A', 7, 'x'], ['', 7, true], ['A ', 7, true], ['__proto__', 7, true],
      ['missing', 7, true], ['x'.repeat(513), 7, true]]) {
      const invalid = api.markSessionReading(...args);
      assert.equal(f.calls.length, 0, 'invalid mark never calls Host: ' + args);
      assert.equal(await invalid, false);
    }
    api.unaryReady = false;
    const closedUnary = api.markSessionReading('A', 7, true);
    assert.equal(f.calls.length, 0);
    assert.equal(await closedUnary, false);
    api.unaryReady = true;
    api.readingModel.disconnect();
    const degraded = api.markSessionReading('A', 7, true);
    assert.equal(f.calls.length, 0);
    assert.equal(await degraded, false);
    f.emit(baseline(row('A', { completedTurn: 2, readTurn: 1 }), row('B', { completedTurn: 4, readTurn: 2 })), stream);
    assert.equal(f.calls.length, 0, 'invalid marks never reach Host');
    const p = api.markSessionReading('A', 7, true);
    assert.equal(f.calls.length, 1);
    assert.deepEqual(f.calls[0].args, { sessionId: 'A', action: { type: 'unread' } });
    assert.deepEqual(f.calls[0].options, { allowAuthRetry: false });
    const duplicateMark = api.markSessionReading('A', 7, true);
    assert.equal(f.calls.length, 1, 'same-session pending duplicate');
    assert.equal(await duplicateMark, false);
    const q = api.markSessionReading('B', 7, false);
    assert.equal(f.calls.length, 2);
    assert.deepEqual(f.calls[1].args, { sessionId: 'B', action: { type: 'read', throughTurn: 4 } });
    f.calls[1].resolve(ok());
    assert.equal(await q, true);
    f.calls[0].resolve(ok());
    assert.equal(await p, true);
    assert.equal(api.readingModel.row('A').unread, true, 'mark response never writes projection');
    const read = api.markSessionReading('A', 7, false);
    assert.deepEqual(f.calls[2].args, { sessionId: 'A', action: { type: 'read', throughTurn: 2 } });
    f.calls[2].resolve(fail());
    assert.equal(await read, false);
    assert.equal(f.logs.join('\n').includes('session-status/unavailable'), true);
    const retry = api.markSessionReading('A', 7, false);
    assert.equal(f.calls.length, 4, 'explicit retry allowed after receipt');
    f.calls[3].resolve(ok());
    assert.equal(await retry, true);
    const absent = api.markSessionReading('C', 7, false);
    assert.deepEqual(f.calls[4].args, { sessionId: 'C', action: { type: 'read', throughTurn: 0 } });
    f.calls[4].resolve(ok());
    assert.equal(await absent, true);
    const thrown = api.markSessionReading('A', 7, true);
    f.calls[5].reject(new Error('synthetic'));
    assert.equal(await thrown, false);
    const again = api.markSessionReading('A', 7, true);
    assert.equal(f.calls.length, 7);
    f.calls[6].resolve(ok());
    assert.equal(await again, true);
  }

  // 跨主机/重连：旧回执不得清除新主机的新在途请求。
  {
    const f = readingFixture();
    const { api } = f;
    const firstStream = f.open();
    f.emit(baseline(row('A', { completedTurn: 2, readTurn: 1 })), firstStream);
    const old = api.markSessionReading('A', 7, true);
    assert.equal(f.calls.length, 1);
    api.stopSessionReadingStream();
    api.hostRevision = 8;
    api.readingModel.reset();
    api.visibleCompletedTurn = 0;
    const nextStream = f.open();
    assert.equal(firstStream.closed, 1);
    f.emit(baseline(row('A', { completedTurn: 1, readTurn: 0 })), nextStream);
    const fresh = api.markSessionReading('A', 8, false);
    assert.equal(f.calls.length, 2);
    assert.deepEqual(f.calls[1].args, { sessionId: 'A', action: { type: 'read', throughTurn: 1 } });
    f.calls[0].resolve(ok());
    assert.equal(await old, false, 'stale host receipt');
    assert.equal(await api.markSessionReading('A', 8, true), false, 'new pending still guarded');
    assert.equal(f.calls.length, 2);
    f.calls[1].resolve(ok());
    assert.equal(await fresh, true);
    const oldHost = api.markSessionReading('A', 7, true);
    assert.equal(f.calls.length, 2, 'old sessionActionHost rejected');
    assert.equal(await oldHost, false);
    const sameHostOld = api.markSessionReading('A', 8, true);
    assert.equal(f.calls.length, 3);
    f.open();
    assert.equal(firstStream.closed, 1);
    f.emit(baseline(row('A', { completedTurn: 3, readTurn: 1 })), f.streams.at(-1));
    const sameHostFresh = api.markSessionReading('A', 8, false);
    assert.equal(f.calls.length, 4);
    f.calls[2].resolve(ok());
    assert.equal(await sameHostOld, false, 'stale receipt after same-host reconnect');
    const freshDuplicate = api.markSessionReading('A', 8, true);
    assert.equal(f.calls.length, 4, 'fresh pending retained');
    assert.equal(await freshDuplicate, false);
    f.calls[3].resolve(ok());
    assert.equal(await sameHostFresh, true);
  }

  // acknowledgeReading：仅当前可见正文轮次可确认；手动提醒只在新进入会话清除；失败不循环重试。
  {
    const f = readingFixture();
    const { api } = f;
    const stream = f.open();
    f.emit(baseline(row('A', { completedTurn: 2, readTurn: 0 })), stream);
    api.visibleCompletedTurn = 2;
    for (const args of [['A', 6, 2, false], ['B', 7, 2, false], ['A', 7, 1, false],
      ['A', 7, 3, false], ['A', 7, -1, false], ['A', 7, 1.5, false]]) {
      const invalid = api.acknowledgeReading(...args);
      assert.equal(f.calls.length, 0, 'invalid ack never calls Host: ' + args);
      assert.equal(await invalid, false);
    }
    const ack = api.acknowledgeReading('A', 7, 2, false);
    assert.equal(f.calls.length, 1);
    assert.deepEqual(f.calls[0].args, { sessionId: 'A', action: { type: 'acknowledge', throughTurn: 2 } });
    assert.deepEqual(f.calls[0].options, { allowAuthRetry: false });
    const duplicateAck = api.acknowledgeReading('A', 7, 2, false);
    assert.equal(f.calls.length, 1, 'same-session pending duplicate');
    assert.equal(await duplicateAck, false);
    f.calls[0].resolve(ok());
    assert.equal(await ack, true);
    assert.equal(api.readingModel.row('A').readTurn, 0, 'ack receipt never writes projection');
    api.unaryReady = false;
    const closedUnary = api.acknowledgeReading('A', 7, 2, false);
    assert.equal(f.calls.length, 1);
    assert.equal(await closedUnary, false);
    api.unaryReady = true;
    api.readingModel.disconnect();
    const degraded = api.acknowledgeReading('A', 7, 2, false);
    assert.equal(f.calls.length, 1);
    assert.equal(await degraded, false);
    f.emit(baseline(row('A', { completedTurn: 2, readTurn: 0 })), stream);
    f.emit(changed(row('A', { completedTurn: 2, readTurn: 2 })), stream);
    assert.equal(api.readingModel.row('A').unread, false);
    assert.equal(await api.acknowledgeReading('A', 7, 2, false), false, 'nothing new to acknowledge');
    assert.equal(f.calls.length, 1);
  }
  {
    const f = readingFixture();
    const { api } = f;
    const stream = f.open();
    f.emit(baseline(row('A', { completedTurn: 2, readTurn: 2, manualUnread: true })), stream);
    api.visibleCompletedTurn = 2;
    // 新进入会话才 armed；已结算（非新进入）时 even entered=true 也不能清除手动提醒。
    api.sessionReadingEnteredId = '';
    const staleEntered = api.acknowledgeReading('A', 7, 2, true);
    assert.equal(f.calls.length, 0, 'stale entered cannot clear manual reminder');
    assert.equal(await staleEntered, false);
    assert.equal(api.readingModel.row('A').manualUnread, true);
    api.sessionReadingEnteredId = 'A';
    const clearing = api.acknowledgeReading('A', 7, 2, true);
    assert.equal(f.calls.length, 1);
    assert.deepEqual(f.calls[0].args, { sessionId: 'A', action: { type: 'read', throughTurn: 2 } });
    assert.equal(api.sessionReadingEnteredId, '');
    const clearingDuplicate = api.acknowledgeReading('A', 7, 2, true);
    assert.equal(f.calls.length, 1);
    assert.equal(await clearingDuplicate, false, 'clearing duplicate');
    f.calls[0].resolve(ok());
    assert.equal(await clearing, true);
    f.emit(changed(row('A', { completedTurn: 2, readTurn: 2, manualUnread: false })), stream);
    assert.equal(api.readingModel.row('A').unread, false);
  }
  {
    const f = readingFixture();
    const { api } = f;
    const stream = f.open();
    f.emit(baseline(row('A', { completedTurn: 3, readTurn: 0, manualUnread: true })), stream);
    api.visibleCompletedTurn = 2;
    api.sessionReadingEnteredId = 'A';
    const unseen = api.acknowledgeReading('A', 7, 2, true);
    assert.equal(f.calls.length, 0, 'unseen completed turn');
    assert.equal(await unseen, false);
    assert.equal(api.sessionReadingEnteredId, 'A', 'unconsumed entry');
    api.visibleCompletedTurn = 3;
    const clearing = api.acknowledgeReading('A', 7, 3, true);
    assert.equal(f.calls.length, 1);
    assert.deepEqual(f.calls[0].args, { sessionId: 'A', action: { type: 'read', throughTurn: 3 } });
    f.calls[0].resolve(fail('session-status/unavailable'));
    assert.equal(await clearing, false);
    assert.equal(api.sessionReadingEnteredId, '', 'failed clear consumed');
    const retryLoop = api.acknowledgeReading('A', 7, 3, true);
    assert.equal(f.calls.length, 1, 'no automatic retry loop');
    assert.equal(await retryLoop, false);
    f.emit(changed(row('A', { completedTurn: 3, readTurn: 2 })), stream);
    const sameTurn = api.acknowledgeReading('A', 7, 3, true);
    assert.equal(f.calls.length, 1, 'same turn still attempted');
    assert.equal(await sameTurn, false);
    const reopened = f.open();
    f.emit(baseline(row('A', { completedTurn: 3, readTurn: 2, manualUnread: true })), reopened);
    api.sessionReadingEnteredId = 'A';
    const retry = api.acknowledgeReading('A', 7, 3, true);
    assert.equal(f.calls.length, 2, 'new baseline allows fresh attempt');
    f.calls[1].resolve(ok());
    assert.equal(await retry, true);
  }
  {
    const f = readingFixture();
    const { api } = f;
    const stream = f.open();
    f.emit(baseline(row('A', { completedTurn: 2, readTurn: 0 }), row('B', { completedTurn: 1, readTurn: 0 })), stream);
    api.visibleCompletedTurn = 2;
    const mark = api.markSessionReading('A', 7, true);
    assert.equal(f.calls.length, 1);
    const blockedAck = api.acknowledgeReading('A', 7, 2, false);
    assert.equal(f.calls.length, 1, 'mark pending blocks ack');
    assert.equal(await blockedAck, false);
    f.calls[0].resolve(ok());
    assert.equal(await mark, true);
    api.selectedSessionId = 'B';
    api.visibleCompletedTurn = 1;
    const staleAck = api.acknowledgeReading('B', 7, 1, false);
    assert.equal(f.calls.length, 2);
    api.selectedSessionId = 'A';
    api.visibleCompletedTurn = 2;
    f.calls[1].resolve(ok());
    assert.equal(await staleAck, false, 'selection switched before receipt');
    const failed = api.acknowledgeReading('A', 7, 2, false);
    assert.equal(f.calls.length, 3);
    f.calls[2].resolve(fail());
    assert.equal(await failed, false);
    const failedAgain = api.acknowledgeReading('A', 7, 2, false);
    assert.equal(f.calls.length, 3, 'failed acknowledgement not retried in loop');
    assert.equal(await failedAgain, false);
    f.emit(changed(row('A', { completedTurn: 3, readTurn: 2 })), stream);
    api.visibleCompletedTurn = 3;
    const nextTurn = api.acknowledgeReading('A', 7, 3, false);
    assert.equal(f.calls.length, 4, 'new completion is a fresh attempt');
    assert.deepEqual(f.calls[3].args, { sessionId: 'A', action: { type: 'acknowledge', throughTurn: 3 } });
    f.calls[3].resolve(ok());
    assert.equal(await nextTurn, true);
  }
}

function visibleContext(source = hubSource) {
  const getters = ['isRecord', 'getField', 'getString', 'getNumber', 'getRecord', 'getBoolean', 'getArray'];
  const code = [
    ...getters.map(name => extract(json, new RegExp('function ' + name + '\\([\\s\\S]*?^}', 'm'))),
    'function historyWindowOf(records, more) { if (!records.length) return undefined; let first = -1; for (let i = 0; i < records.length; i++) { const r = records[i]; const ev = getRecord(r, "event"); if (getString(r, "type") !== "event" || ev === undefined) return undefined; const seq = getNumber(ev, "seq") ?? -1; if (i === 0) first = seq; if (!Number.isSafeInteger(seq) || seq < 0 || seq !== first + i) return undefined; } return { first, last: first + records.length - 1, hasMore: more && first > 0, loading: false, failed: false }; }',
    'function projectHistory(records) { return records.map((r, i) => ({ id: "item-" + i })); }',
    'function historyWithPrefix(older, live) { return older.concat(live); }',
    'function projectWireRecords(value) { return []; }',
    'function maxSeqOfRecords(records) { let max = -1; for (let i = 0; i < records.length; i++) { const ev = getRecord(records[i], "event"); const seq = ev === undefined ? -1 : (getNumber(ev, "seq") ?? -1); if (seq > max) max = seq; } return max; }',
    'function appendOrMerge() {}',
    'const EVENT_TURN_END = "turn/end";',
    'class Hub {',
    method(source, 'acceptHistoryWindow'),
    method(source, 'handleFollowFrame'),
    method(source, 'noteWorkflowTurnEnd'),
    method(source, 'settleWorkflowItems'),
    '}',
    'new Hub()'
  ].join('\n');
  return compile([code], {
    isKnownEventType: () => true, mayChangeTurnState: () => false,
    mayChangeSessionTitle: () => false, mayChangeSubagentRoster: () => false
  });
}

async function verifyVisible(source = hubSource) {
  const api = visibleContext(source);
  const resyncs = [];
  Object.assign(api, {
    selectedSessionId: 'A', followAwaitingSnapshot: true, followLastSeq: -1, followResyncs: 0,
    historyWindow: undefined, trajectoryList: [], visibleCompletedTurn: 0, running: false, turnSettling: false,
    liveAssistant: { applySnapshot() {}, applyDurable() {}, reset() {} },
    activity: { history() {}, event() {} },
    record() {}, notify() {}, finishHistoryLoading() {}, applySessionProjections() {},
    requestFollowResync(reason) { resyncs.push(reason); }, startRunWatch() {}, scheduleRunProbe() {},
    publishTurnNotice() {}, scheduleSessionRefresh() {}, noteUnknown() {}, captureRunStart() {}
  });
  const eventRecord = (seq, type, data = {}) => ({ type: 'event', event: { seq, time: seq, type, data: { turn: 1, ...data } } });
  const snapshot = records => ({ type: 'snapshot', records, hasMore: false });
  const live = (seq, turn) => ({ type: 'event', event: { seq, time: seq, type: 'turn/end', data: { turn, reason: { kind: 'completed' } } } });
  const message = seq => eventRecord(seq, 'user/message', { content: [] });
  api.handleFollowFrame(snapshot([
    eventRecord(1, 'turn/end', { turn: 2 }), eventRecord(2, 'turn/end', { turn: 1 }), message(3)
  ]));
  assert.equal(api.visibleCompletedTurn, 2, 'snapshot scans actual turn/end');
  api.notify = () => { throw new Error('live turn/end should notify'); };
  api.notify = () => {};
  api.handleFollowFrame(live(4, 4));
  assert.equal(api.visibleCompletedTurn, 4, 'live turn/end advances visible turn');
  api.handleFollowFrame(live(4, 99));
  assert.equal(api.visibleCompletedTurn, 4, 'duplicate seq ignored');
  api.handleFollowFrame(live(10, 99));
  assert.deepEqual(resyncs, ['seq-gap']);
  assert.equal(api.visibleCompletedTurn, 4, 'seq gap cannot raise visible turn');
  api.followLastSeq = 4;
  api.handleFollowFrame(live(5, 3));
  assert.equal(api.visibleCompletedTurn, 4, 'older completion never lowers');
  api.followAwaitingSnapshot = false;
  api.handleFollowFrame({ type: 'event', event: { seq: 6, type: 'turn/start', data: { turn: 99 } } });
  assert.equal(api.visibleCompletedTurn, 4, 'turn/start is not actual turn/end');
  // 已被保留的更长窗口忽略的旧快照/旧页不得抬高可见轮次。
  assert.equal(api.acceptHistoryWindow([
    eventRecord(2, 'turn/end', { turn: 99 }), eventRecord(3, 'user/message')
  ], false, false, false), false);
  assert.equal(api.visibleCompletedTurn, 4);
  api.handleFollowFrame(snapshot([eventRecord(4, 'turn/end', { turn: 2 })]));
  assert.equal(api.visibleCompletedTurn, 4, 'resync snapshot keeps longer loaded tail max');
  assert.equal(api.historyWindow.last >= 4, true);
}

await verifyReading(hubSource);
await verifyVisible();

if (process.argv.includes('--self-test')) {
  const mutations = [
    ['mark/ack host guard removed', 'if (host !== this.hostRevision) { return false; }',
      'if (false) { return false; }', 'hub'],
    ['same-session pending dedupe removed', 'if (currentPending.has(id)) { return false; }',
      'if (false) { return false; }', 'hub'],
    ['stale entered flag clears manual reminder', 'const clearing: boolean = entered === true && this.sessionReadingEnteredId === id;',
      'const clearing: boolean = entered === true;', 'hub'],
    ['throughTurn must match visible history', 'if (throughTurn !== visible) { return false; }',
      'if (false) { return false; }', 'hub'],
    ['unseen completed turn guard removed', 'if (row.completedTurn !== 0 && row.completedTurn > visible) { return false; }',
      'if (false) { return false; }', 'hub'],
    ['ack attempted retry loop', 'if (attempts.get(id) === attemptKey) { return false; }',
      'if (false) { return false; }', 'hub'],
    ['stale response accepted after same-host reconnect', 'epoch === (this.readingEpoch ?? 0)\n      && this.readingModel === model && model.ready && this.sessionReadingWriter === pendingOwner;',
      'true;', 'hub'],
    ['baseline visible turn scan removed', 'if (latestVisibleTurn > (this.visibleCompletedTurn ?? 0)) { this.visibleCompletedTurn = latestVisibleTurn; }',
      'if (false) { this.visibleCompletedTurn = latestVisibleTurn; }', 'visible'],
    ['live turn/end visible scan removed', 'if (endedTurn !== undefined && Number.isSafeInteger(endedTurn) && endedTurn > (this.visibleCompletedTurn ?? 0)) {',
      'if (false) {', 'visible'],
    ['changed before baseline accepted', 'if (!this.ready) {\n        return false;\n      }\n      const state: Object | undefined = getRecord(frame, \'state\');',
      'if (false) {\n        return false;\n      }\n      const state: Object | undefined = getRecord(frame, \'state\');', 'reading'],
    ['duplicate baseline ids accepted', 'if (row === undefined || next.has(row.sessionId)) {',
      'if (row === undefined) {', 'reading']
  ];
  for (const [name, from, to, target] of mutations) {
    const source = target === 'reading' ? readingSource : hubSource;
    assert.ok(source.includes(from), 'mutation anchor missing: ' + name);
    const mutated = source.replaceAll(from, to);
    assert.notEqual(mutated, source, 'mutation no-op: ' + name);
    if (target === 'hub') {
      await assert.rejects(verifyReading(mutated), { name: 'AssertionError' }, name);
    } else if (target === 'visible') {
      await assert.rejects(verifyVisible(mutated), { name: 'AssertionError' }, name);
    } else {
      await assert.rejects(verifyReadingSourceOnly(mutated), { name: 'AssertionError' }, name);
    }
  }
}

async function verifyReadingSourceOnly(source) {
  // 只替换模型源码，避免把静态断言当作该变异的失败原因。
  const saved = readingSource;
  try {
    readingSource = source;
    await verifyReadingModelOnly();
  } finally {
    readingSource = saved;
  }
}
async function verifyReadingModelOnly() {
  const code = [
    json, readingSource.replace(/^import .*$/gm, ''), 'new SessionReadingModel()'
  ].join('\n');
  const model = compile([code], {});
  assert.equal(model.applyFrame({ type: 'changed', state: row('A', { completedTurn: 1 }) }), false);
  assert.equal(model.row('A'), undefined);
  assert.equal(model.applyFrame(baseline(row('A'), row('A', { completedTurn: 2 }))), false);
  assert.equal(model.ready, false);
  assert.equal(model.row('A'), undefined);
  assert.equal(model.applyFrame(baseline(row('A'), row('B', { completedTurn: 2 }))), true);
  assert.equal(model.ready, true);
  assert.equal(model.row('B').completedTurn, 2);
}

console.log('PASS 手机端会话已读：sessionStatus/follow 基线/增量、显式标记、可见确认与可见已完成轮次');