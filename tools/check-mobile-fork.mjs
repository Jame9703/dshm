#!/usr/bin/env node
/** 离线回放 turn/end 切点与分支请求，绝不连接 Host 或创建真实会话。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import { activitySource, compileActivity } from './lib/mobile-session-activity.mjs';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const hub = read('appstate/src/main/ets/store/SessionHub.ets');
const wire = read('appstate/src/main/ets/model/Wire.ets');
const aliases = read('dshcompat/src/main/ets/Aliases.ets');
const compat = read('dshcompat/src/main/ets/CompatIndex.ets');
const registry = read('dshcompat/src/main/ets/Endpoints.ets');
const json = read('connection/src/main/ets/protocol/JsonValue.ets');
const endpoint = aliases.match(/SESSION_FORK_ENDPOINT: string = '([^']+)'/)[1];
assert.equal(endpoint, 'session/fork');
assert.match(registry, /#session\/fork',\s*ns: 'session',\s*method: 'fork',\s*shape: ArgsShape\.REQUEST,/);
assert.match(hub, /replyForkSeq: this\.replyForks\(\)/);

const event = (seq, type, data = {}) => ({ type, seq, data: { turn: 1, step: 1, ...data } });
const text = value => ({ content: [{ type: 'text', text: value }] });
const turn = [
  event(1, 'turn/start'), event(2, 'step/start'), event(3, 'user/message'),
  event(4, 'assistant/message', { message: text('我先确认') }),
  event(5, 'tool/call'), event(6, 'tool/result'), event(7, 'step/end'),
  event(8, 'step/start', { step: 2 }),
  event(9, 'assistant/message', { step: 2, message: text('最终答复') }),
  event(10, 'step/end', { step: 2 }), event(11, 'turn/end', { reason: { kind: 'completed' } })
];
const records = events => events.map(event => ({ type: 'event', event }));
const variant = (seq, patch) => turn.map(e => e.seq === seq ? { ...e, data: { ...e.data, ...patch } } : e);

function verifyBoundaries(source) {
  const { SessionActivity } = compileActivity(source);
  const state = new SessionActivity();
  state.history(records(turn.slice(0, 9)), true);
  state.history(records(turn.slice(4)), false);
  assert.equal(state.replyForkSeq.size, 0, '不能拼接不完整的历史猜测分支点');
  state.event(turn[9]);
  assert.equal(state.replyForkSeq.size, 0, 'step/end 不能替代 turn/end');
  state.event(turn[10]);
  assert.equal(state.replyForkSeq.size, 1);
  assert.equal(state.replyForkSeq.get('ev-9'), 11, '锚定最终回复，切点为包含 turn/end 的序号');
  assert.equal(state.replyTokens.size, 0, '缺少 usage 不能伪造 Token 数据');
  const prior = new SessionActivity();
  prior.history(records(turn), false);
  assert.equal(prior.replyForkSeq.get('ev-9'), 11);
  for (const invalid of [
    turn.slice(1), turn.slice(0, -1), turn.filter(e => e.seq !== 5),
    variant(11, { turn: 2 }), variant(10, { step: 3 }),
    variant(9, { message: text('  ') }), variant(9, { message: text('<system-reminder>hidden') }),
    variant(9, { message: { content: [{ type: 'reasoning', text: '没有正文' }] } }),
    variant(9, { message: { content: [{ type: 'text', text: '说明' }, { type: 'tool-call' }] } }),
    ...['aborted', 'error', 'interrupted', 'max-tokens', 'blocked', ''].map(kind => variant(11, { reason: { kind } }))
  ]) {
    const bad = new SessionActivity();
    bad.history(records(invalid), true);
    assert.equal(bad.replyForkSeq.size, 0, '异常、缺帧或没有最终正文的轮次必须隐藏分支');
  }
  return state;
}

function method(source, name, member = false) {
  const start = member ? '^  (?:private )?(?:async )?' : 'function ';
  const match = source.match(new RegExp(start + name + '\\([\\s\\S]*?^' + (member ? '  ' : '') + '\\}', 'm'));
  assert.ok(match, '找不到方法 ' + name);
  return match[0];
}

async function verifyFork(source) {
  const script = [
    json, method(aliases, 'argsFor'), method(compat, 'buildArgs'), method(wire, 'payloadFor'),
    method(wire, 'sessionForkPayload'), method(wire, 'projectSessionFork'),
    'new class {', method(source, 'replyForks', true), method(source, 'forkReply', true), '}'
  ].join('\n').replaceAll('export ', '');
  const api = runInNewContext(stripTypeScriptTypes(script), {
    SESSION_FORK_ENDPOINT: endpoint, endpointOf: key => key === endpoint ? { shape: 'request' } : undefined,
    ArgsShape: { REQUEST: 'request' }, Speaker: { ASSISTANT: 'assistant' }, TrajectoryKind: { MESSAGE: 'message' }
  });
  const activity = verifyBoundaries(activitySource);
  const selected = { id: 'parent', origin: '', parentSessionId: '' };
  const message = { id: 'ev-9', kind: 'message', speaker: 'assistant', body: '最终答复', internal: false, streaming: false };
  const calls = [];
  let reply;
  Object.assign(api, {
    activity, unaryReady: true, selectedSessionId: 'parent', selectedSubagentParentId: '', hostRevision: 2, followEpoch: 4,
    sessions: [selected], trajectoryList: [message], attachmentList: [{ receiptId: 'keep' }],
    conn: { call: (name, args) => { calls.push([name, JSON.parse(JSON.stringify(args))]); return reply; } }
  });
  const fork = () => api.forkReply('ev-9', 11, 'parent');
  assert.equal(api.replyForks().get('ev-9'), 11);
  for (const origin of ['subagent', 'side', 'rewind']) {
    selected.origin = origin;
    assert.equal(api.replyForks().size, 0);
    assert.equal(await fork(), '');
  }
  selected.origin = '';
  for (const [field, change] of [['selectedSubagentParentId', 'other'], ['unaryReady', false], ['sessions', []],
    ['trajectoryList', []], ['trajectoryList', [{ ...message, streaming: true }]]]) {
    const before = api[field];
    api[field] = change;
    assert.equal(await fork(), '');
    api[field] = before;
  }
  for (const args of [['ev-4', 11], ['ev-9', -1], ['ev-9', 9], ['ev-9', 11, 'other']]) {
    assert.equal(await api.forkReply(...args), '');
  }
  assert.equal(calls.length, 0, '无效目标不能发出 RPC');
  const success = { ok: true, value: { sessionId: 'child' } };
  for (const failure of [{ ok: false }, { ok: true }, { ok: true, value: { sessionId: 'parent' } }]) {
    reply = failure;
    assert.equal(await fork(), '');
  }
  for (const property of ['hostRevision', 'followEpoch', 'activity', 'selectedSessionId']) {
    const deferred = Promise.withResolvers();
    reply = deferred.promise;
    const pending = fork();
    const count = calls.length;
    const duplicate = fork();
    assert.equal(calls.length, count, '重复点击不能并发创建分支');
    const before = api[property];
    api[property] = property === 'activity' ? { ...activity } : property === 'selectedSessionId' ? 'other' : before + 1;
    deferred.resolve(success);
    assert.equal(await pending, '', '已切换不能自动打开旧分支 ' + property);
    assert.equal(await duplicate, '');
    api[property] = before;
  }
  reply = success;
  assert.equal(await fork(), 'child');
  assert.deepEqual(calls.at(-1), ['session/fork', { request: { sessionId: 'parent', atSeq: 11 } }]);
  assert.equal(api.selectedSessionId, 'parent', '数据层不导航');
  assert.deepEqual(api.attachmentList, [{ receiptId: 'keep' }], '分支不改变原会话的附件草稿');
}

verifyBoundaries(activitySource);
await verifyFork(hub);
if (process.argv.includes('--self-test')) {
  for (const [from, to] of [
    ['forks.set(id, seq)', 'forks.set(id, this.reply)'],
    ["=== 'completed'", "!== 'missing'"],
    ['this.canFork = hasForkReply(data)', 'this.canFork = true'],
    ['seq !== this.lastSeq + 1', 'false']
  ]) {
    const changed = activitySource.replace(from, to);
    assert.notEqual(changed, activitySource);
    assert.throws(() => verifyBoundaries(changed), assert.AssertionError, from);
  }
  for (const [from, to] of [
    ["row.origin === '' && row.parentSessionId === ''", 'true'],
    ['owner.forkPending ||', 'false ||'],
    ['SESSION_FORK_ENDPOINT, parent, atSeq', 'SESSION_FORK_ENDPOINT, parent, -1'],
    ['host !== this.hostRevision || epoch !== this.followEpoch || this.replyForks()', 'epoch !== this.followEpoch || this.replyForks()']
  ]) {
    const changed = hub.replace(from, to);
    assert.notEqual(changed, hub);
    await assert.rejects(verifyFork(changed), assert.AssertionError, from);
  }
}
console.log('PASS 已完成轮次分支：真实结束序号、主会话、回包隔离与草稿保护');
