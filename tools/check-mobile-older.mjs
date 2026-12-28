#!/usr/bin/env node
/** 使用 .52 事件形状回放原生向前分页。只使用合成数据，不连接 Host。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import { SessionActivity } from './lib/mobile-session-activity.mjs';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const hub = read('appstate/src/main/ets/store/SessionHub.ets');
const wire = read('appstate/src/main/ets/model/Wire.ets');
const model = read('appstate/src/main/ets/model/Trajectory.ets');
const replies = read('appstate/src/main/ets/model/QuestionReply.ets');
const shapes = read('dshcompat/src/main/ets/EventShape.ets');
const json = read('connection/src/main/ets/protocol/JsonValue.ets');

function extract(source, re) {
  const part = source.match(re);
  assert(part, '缺少 ' + re);
  return part[0];
}
const fn = (s, name) => extract(s, new RegExp('function ' + name + '\\([\\s\\S]*?^\\}', 'm'));
const method = (s, name) => extract(s, new RegExp('^  (?:private )?(?:async )?' + name + '\\([\\s\\S]*?^  \\}', 'm'));
function enumeration(source, name) {
  const block = extract(source, new RegExp('enum ' + name + ' \\{[\\s\\S]*?^\\}', 'm'));
  return Object.fromEntries([...block.matchAll(/(\w+)\s*=\s*'([^']+)'/g)].map(m => [m[1], m[2]]));
}

function compile(source, api) {
  assert.match(source, /historyHasMore: this\.historyWindow\?\.hasMore === true/);
  assert.match(source, /olderLoading: this\.historyWindow\?\.loading === true/);
  assert.match(source, /olderFailed: this\.historyWindow\?\.failed === true/);
  for (const name of ['bindMobileHost', 'openFollowSession', 'clearLocalCache']) {
    assert.match(method(source, name), /this\.historyWindow = undefined/, '切换或清理未取消旧窗口');
  }
  const code = [
    json, replies.replace(/^import .*$/gm, ''), extract(shapes, /export const SESSION_EVENT_SHAPES:[\s\S]*?^\];/m), fn(shapes, 'slotBinding'),
    'const eventShapeOf = type => SESSION_EVENT_SHAPES.find(shape => shape.type === type);',
    ...['makeItem', 'mergeTrajectoryItem', 'indexOfItem'].map(name => fn(model, name)),
    ...['sessionPagePayload', 'sessionPageEndpoint', 'projectSessionPage', 'emptyObjectList',
      'followSubagentAddress'].map(name => fn(api, name)),
    ...['historyWindowOf', 'projectHistory', 'historyWithPrefix', 'maxSeqOfRecords', 'appendOrMerge',
      'projectWireRecords', 'projectWireRecord', 'toolItemsOfRecord', 'firstStringOf', 'submittedPlanOf',
      'resolveSlot', 'splitBlocks',
      'isToolCallBlock', 'isReasoningBlock', 'boolSlot', 'applyToolSlots', 'textFromBlocks', 'asText',
      'attachmentLeaf', 'messageAttachment'].map(name => fn(source, name)),
    ...['PAGE_MAX_MESSAGES', 'OLDER_MAX_MESSAGES'].map(name =>
      extract(source, new RegExp('const ' + name + ': number = \\d+;'))),
    'class Hub {',
    ...['finishHistoryLoading', 'handleFollowFrame', 'acceptHistoryWindow', 'refreshTrajectoryByPage',
      'loadOlderHistory', 'cancelFollow', 'noteWorkflowTurnEnd', 'settleWorkflowItems'].map(name => method(source, name)),
    '}', '({Hub, sessionPagePayload})'
  ].join('\n').replaceAll('export ', '');
  return runInNewContext(stripTypeScriptTypes(code), {
    ContentSlot: enumeration(shapes, 'ContentSlot'), ToolState: enumeration(model, 'ToolState'),
    Speaker: enumeration(model, 'Speaker'), TrajectoryKind: enumeration(model, 'TrajectoryKind'),
    payloadFor: (name, payload) => ({ name, payload }), SESSION_PAGE_ENDPOINT: 'page',
    isAuditEventType: () => false, isUserAuthoredEvent: type => type === 'user/message',
    isSystemAuthoredEvent: () => false, isConversationVisibleEvent: () => true,
    classifyEventType: type => type.startsWith('tool/') ? 'tool' : 'message', familyKind: family => family,
    isKnownEventType: () => true, mayChangeTurnState: () => false, mayChangeSessionTitle: () => false,
    mayChangeSubagentRoster: () => false, EVENT_TURN_END: 'turn/end'
  });
}

function fixture(Hub) {
  const calls = [], notifications = [];
  const api = Object.assign(new Hub(), {
    activity: new SessionActivity(), selectedSessionId: 'first', selectedSubagentParentId: '', selectedSubagentMode: '',
    historyTimer: -1, historyPageRequest: 0, followLastSeq: -1, followEpoch: 1, unaryReady: true, trajectoryList: [],
    cursorOfSession() { return this.historyWindow?.last ?? 9; },
    notify() { notifications.push([this.historyWindow?.loading, this.historyWindow?.failed]); },
    conn: { call(name, args) {
      assert.equal(name, 'page');
      const req = Promise.withResolvers();
      calls.push({ ...req, ...args.payload });
      return req.promise;
    } },
    record() {}, applySessionProjections() {}, ensurePageFallback() {}, takePressPrefetch() {}
  });
  return { api, calls, notifications };
}
const event = (seq, type, data = {}) => ({ type: 'event', event: { seq, time: seq, type, data: { turn: 1, step: 1, ...data } } });
const message = (seq, body = 'synthetic-' + seq) => event(seq, 'user/message', { content: [{ type: 'text', text: body }] });
const snapshot = (records, hasMore = true) => ({ type: 'snapshot', records, hasMore, cursor: records.at(-1).event.seq });
const answer = (records, cursor = 9, hasMore = records[0]?.event.seq > 0) => ({ ok: true, value: { records, cursor, hasMore } });
const range = (first, end, label = 'row') => Array.from({length: end - first}, (_, i) => message(first + i, label + (first + i)));
const ids = api => Array.from(api.trajectoryList, x => x.id);

async function verify(source = hub, protocol = wire) {
  const {Hub, sessionPagePayload} = compile(source, protocol);
  assert.equal(sessionPagePayload('s', 9, 1, 0), undefined);
  assert.equal(sessionPagePayload('s', 9, 1, 10), undefined);
  assert.equal(sessionPagePayload('s', 9, 1, 1).payload.turnWindow.minMessages, 1);
  assert.equal(sessionPagePayload('s', 9, 200).payload.turnWindow, undefined, '首屏不改变读取预算');
  {
    const { api, calls, notifications } = fixture(Hub);
    api.handleFollowFrame(snapshot(range(6, 10)));
    assert.equal(calls.length, 0, '首屏不自动连续请求');
    const more = api.loadOlderHistory();
    const repeated = api.loadOlderHistory();
    assert.equal(calls.length, 1);
    assert.equal(await repeated, false, '同页只能有一个请求');
    assert.equal(calls[0].beforeSeq, 6);
    assert.equal(calls[0].throughSeq, 9);
    assert.equal(calls[0].maxMessages, 500);
    assert.deepEqual({ ...calls[0].address }, { kind: 'session', sessionId: 'first' });
    assert.deepEqual({ ...calls[0].turnWindow }, { minMessages: 50, minTurns: 2 });
    assert.deepEqual(notifications.at(-1), [true, false]);
    api.handleFollowFrame(message(10, 'live'));
    calls[0].resolve(answer(range(3, 6)));
    assert.equal(await more, true);
    assert.deepEqual(notifications.at(-1), [false, false]);
    assert.deepEqual(ids(api), range(3, 11).map(r => 'ev-' + r.event.seq));
    assert.equal(api.trajectoryList.at(-1).body, 'live');
    assert.equal(api.followLastSeq, 10, '旧历史不得回写追流游标');
    const older = api.loadOlderHistory();
    assert.equal(calls[1].beforeSeq, 3);
    assert.equal(calls[1].throughSeq, 10);
    calls[1].resolve(answer(range(0, 3), 10));
    assert.equal(await older, true);
    assert.equal(await api.loadOlderHistory(), false);
    assert.equal(calls.length, 2);
    const refresh = api.refreshTrajectoryByPage();
    calls[2].resolve(answer(range(8, 11, 'fresh'), 10));
    await refresh;
    assert.equal(api.trajectoryList.length, 11, '刷新尾页不能截掉已加载前缀');
    assert.equal(api.trajectoryList.at(-1).body, 'fresh10');
    api.handleFollowFrame(snapshot(range(9, 12, 'follow')));
    assert.equal(api.trajectoryList.length, 12, '重连短窗口保留旧页');
    assert.equal(api.historyWindow.hasMore, false);
    assert.equal(api.trajectoryList.at(-1).body, 'follow11');
  }
  {
    const {api, calls} = fixture(Hub);
    api.selectedSubagentParentId = 'parent';
    api.selectedSubagentMode = 'continuable';
    api.handleFollowFrame(snapshot(range(7, 10)));
    const read = api.loadOlderHistory();
    assert.deepEqual({ ...calls[0].address },
      { kind: 'subagent', parentSessionId: 'parent', childSessionId: 'first', mode: 'continuable' });
    const refresh = api.refreshTrajectoryByPage();
    calls[1].resolve(answer(range(4, 10)));
    await refresh;
    calls[0].resolve(answer(range(0, 7)));
    assert.equal(await read, false, '更早的头部已生效时丢弃错位结果');
    assert.equal(api.historyWindow.first, 4);
  }
  for (const invalid of [
    answer([]), answer(range(1, 6), 10), answer(range(1, 4)), answer(range(1, 7)),
    answer([message(2), message(5)]), answer([message(5), message(5)]),
    answer([message(3), message(3), message(5)]),
    answer([message(5), message(4)]), answer(range(2, 6), 9, false),
    answer(range(0, 6), 9, true), { ok: false }, undefined
  ]) {
    const {api, calls} = fixture(Hub);
    api.handleFollowFrame(snapshot(range(6, 10)));
    const original = api.trajectoryList;
    const read = api.loadOlderHistory();
    if (invalid) calls[0].resolve(invalid);
    else calls[0].reject(Error('offline'));
    assert.equal(await read, false);
    assert.equal(api.trajectoryList === original, true, '失败不能替换现有消息');
    assert.equal(api.historyWindow.failed, true, '失败后保留手动重试');
    assert.equal(api.historyWindow.loading, false);
    const retry = api.loadOlderHistory();
    calls[1].resolve(answer(range(0, 6)));
    assert.equal(await retry, true);
    assert.equal(api.historyWindow.failed, false);
  }
  for (const mode of ['generation', 'clear', 'switch']) {
    const {api, calls} = fixture(Hub);
    api.handleFollowFrame(snapshot(range(6, 10)));
    const waiting = api.loadOlderHistory();
    if (mode === 'generation') api.cancelFollow();
    if (mode === 'clear') api.historyWindow = undefined;
    if (mode === 'switch') api.selectedSessionId = 'other';
    calls[0].resolve(answer(range(0, 6)));
    assert.equal(await waiting, false, mode + ' 应使在途请求失效');
    assert.equal(api.trajectoryList.length, 4);
  }
  const usage = { inputTokens: 3, outputTokens: 2, totalTokens: 5 };
  const bundle = [
    event(0, 'turn/start'), event(1, 'user/message', {content: [
      {type:'file', attachment:{name:'/fake/summary.pdf', bytes:9, mediaType:'application/pdf', id:'private'}}
    ]}),
    event(2, 'step/start'), event(3, 'assistant/message', {usage, message:{content:[
      {type:'reasoning', text:'first thought'}, {type:'tool-call', name:'read', arguments:'{}', callId:'r'}
    ]}}),
    event(4, 'tool/result', {message:{source:{callId:'r'},content:[{type:'text',text:'result'}]}}),
    event(5,'step/end'), event(6,'step/start',{step:2}),
    event(7,'assistant/message',{step:2,usage,message:{content:[{type:'text',text:'answer text'}]}}),
    event(8,'step/end',{step:2}), event(9,'turn/end',{reason:{kind:'completed'}})
  ];
  {
    const {api, calls} = fixture(Hub);
    api.handleFollowFrame(snapshot(bundle.slice(7)));
    assert.equal(api.activity.replyTokens.size, 0);
    assert(!JSON.stringify(api.activity.head).includes('answer text'), '页首计量不另存正文');
    for (const [lo, hi] of [[4, 7], [1, 4], [0, 1]]) {
      const more = api.loadOlderHistory();
      calls.at(-1).resolve(answer(bundle.slice(lo, hi)));
      assert.equal(await more, true);
    }
    assert.deepEqual(ids(api), ['ev-1', 'ev-3', 'ev-call-r', 'ev-7']);
    const [user, assistant, tool, reply] = api.trajectoryList;
    assert.equal(user.userAttachments[0].name, 'summary.pdf');
    assert.equal(user.userText, '');
    assert(!JSON.stringify(user).includes('private'));
    assert.equal(assistant.reasoning, 'first thought');
    assert.equal(tool.toolName, 'read');
    assert.equal(tool.toolOutput, 'result');
    assert.equal(tool.toolState, 'success');
    assert.equal(reply.body, 'answer text');
    assert.equal(api.activity.replyTokens.get('ev-7'), 10);
    assert.equal(api.activity.replyUsage.get('ev-7').totalTokens, 10);
    assert.equal(api.activity.replyForkSeq.get('ev-7'), 9);
  }
  {
    const session = new SessionActivity();
    session.history(bundle.slice(4, 8), true);
    session.history(bundle.slice(0, 4), false);
    for (const r of bundle.slice(8)) session.event(r.event);
    assert.equal(session.replyTokens.get('ev-7'), 10, '补齐起点后仍接收本轮尾部');
  }
  {
    const session = new SessionActivity();
    session.history(bundle.slice(0, 8), false);
    session.history(bundle.slice(7, 8), true);
    for (const r of bundle.slice(8)) session.event(r.event);
    assert.equal(session.replyTokens.get('ev-7'), 10, '长轮完整页先到，短快照不能丢失轮次起点');
    assert.equal(session.replyForkSeq.get('ev-7'), 9);
  }
}

await verify();
if (process.argv.includes('--self-test')) {
  for (const [code, before, after] of [
    [wire, 'request.beforeSeq = beforeSeq;', ''],
    [wire, 'subagent ?? address', 'address'],
    [hub, '|| window.loading ||', '|| false ||'],
    [hub, 'page.cursor !== cut', 'false'],
    [hub, 'older.last !== before - 1', 'false'],
    [hub, 'seq !== first + i', 'false'],
    [hub, 'window === this.historyWindow', 'true'],
    [hub, 'this.historyWindow = older;', ''],
    [hub, 'mergeNeeded ? mergeTrajectoryItem(previous, item) : item', 'item'],
    [hub, 'historyWithPrefix(this.trajectoryList, items)', 'items']
  ]) {
    const mutant = code.replace(before, after);
    assert.notEqual(mutant, code, '变异未命中 ' + before);
    await assert.rejects(verify(code === hub ? mutant : hub, code === wire ? mutant : wire), assert.AssertionError, before);
  }
}
console.log('PASS 手机向前分页、前插及尾部刷新、并发隔离、跨页工具与附件、思考和整轮计量');
