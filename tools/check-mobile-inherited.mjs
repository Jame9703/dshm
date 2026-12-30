#!/usr/bin/env node
/** 回放手机继承历史分隔标记的真实 VM 测试：只使用合成事件，不连接 Host。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import { SessionActivity, activitySource, compileActivity } from './lib/mobile-session-activity.mjs';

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

function compile(source, api = wire) {
  assert.match(source, /inheritedSeq\?: number;/);
  assert.match(source, /historyHasMore: this\.historyWindow\?\.hasMore === true/);
  assert.match(source, /olderLoading: this\.historyWindow\?\.loading === true/);
  assert.match(source, /olderFailed: this\.historyWindow\?\.failed === true/);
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
    ...['PAGE_FALLBACK_INTERVAL_MS', 'PAGE_MAX_MESSAGES', 'FOLLOW_MAX_MESSAGES', 'OLDER_MAX_MESSAGES'].map(name =>
      extract(source, new RegExp('const ' + name + ': number = \\d+;'))),
    'class Hub {',
    ...['finishHistoryLoading', 'handleFollowFrame', 'acceptHistoryWindow', 'refreshTrajectoryByPage',
      'loadOlderHistory', 'cancelFollow', 'noteWorkflowTurnEnd', 'settleWorkflowItems',
      'visibleInheritedSeq', 'snapshot', 'clearLocalCache', 'openFollowSession'].map(name => method(source, name)),
    '}', '({Hub, sessionPagePayload})'
  ].join('\n').replaceAll('export ', '');
  return runInNewContext(stripTypeScriptTypes(code), {
    SessionActivity,
    ContentSlot: enumeration(shapes, 'ContentSlot'), ToolState: enumeration(model, 'ToolState'),
    Speaker: enumeration(model, 'Speaker'), TrajectoryKind: enumeration(model, 'TrajectoryKind'),
    payloadFor: (name, payload) => ({ name, payload }), SESSION_PAGE_ENDPOINT: 'page',
    SESSION_FOLLOW_ENDPOINT: 'follow', argsFor: (_, args) => args,
    setTimeout: () => 1, clearTimeout: () => {},
    isAuditEventType: () => false, isUserAuthoredEvent: type => type === 'user/message',
    isSystemAuthoredEvent: () => false, isConversationVisibleEvent: () => true,
    classifyEventType: type => type.startsWith('tool/') ? 'tool' : 'message', familyKind: family => family,
    isKnownEventType: () => true, mayChangeTurnState: () => false, mayChangeSessionTitle: () => false,
    mayChangeSubagentRoster: () => false, EVENT_TURN_END: 'turn/end'
  });
}

const event = (seq, type, data = {}) => ({ type: 'event', event: { seq, time: seq, type, data: { turn: 1, step: 1, ...data } } });
const message = (seq, body = 'synthetic-' + seq) => event(seq, 'user/message', { content: [{ type: 'text', text: body }] });
const markerFrame = (seq, data = { inherited: true }) => ({ type: 'event', event: { seq, time: seq, type: 'session/end-seed', data } });
const range = (first, end, label = 'row') => Array.from({ length: end - first }, (_, i) => message(first + i, label + (first + i)));
const snapshot = (records, hasMore = (records[0]?.event.seq ?? 0) > 0) =>
  ({ type: 'snapshot', records, hasMore, cursor: records.at(-1)?.event.seq ?? -1 });
const answer = (records, cursor, hasMore = (records[0]?.event.seq ?? 0) > 0) =>
  ({ ok: true, value: { records, cursor, hasMore } });
const withMarker = (records, seq, data = { inherited: true }) => {
  const out = records.slice();
  const at = out.findIndex(r => r.event.seq === seq);
  assert(at >= 0, '缺少标记序号 ' + seq);
  out[at] = { type: 'event', event: { seq, time: seq, type: 'session/end-seed', data } };
  return out;
};

function fixture(Hub) {
  const timers = new Map(), calls = [], streams = [], notifications = [];
  let serial = 0;
  const field = (obj, key) => obj == null ? undefined : obj[key];
  const api = new Hub();
  Object.assign(api, {
    phase: 'live', hostName: 'test', authority: '', sessions: [{ id: 'A', origin: '' }],
    pendingCards: () => [], trajectoryList: [], historyLoading: false, historyWindow: undefined,
    retryableFailure: () => -1, currentFeedbackRevision: () => -1, feedbackRatings: new Map(),
    titleOf: () => '', selectedSessionId: 'A', selectedSubagentParentId: '', selectedSubagentMode: '',
    running: false, eventsReady: false, controlReady: false, unaryReady: true,
    activeStreamCount: () => 0, outboxList: [], lastError: '', traceLines: [], unknownTypes: [],
    models: [], defaultSelection: undefined, activity: new SessionActivity(),
    permissionsCurrent: '', permissionsOptions: [], permissionError: '', permissionSaving: false,
    permissionCatalog: { options: [], defaultOptions: [], defaultPreset: '', loaded: false },
    permissionSettings: { present: false, revision: 0, writable: false, defaultPreset: '' },
    replyForks: () => new Map(), workspaceRows: [], archivedIds: [], pinnedIds: [], sessionPinReady: false,
    hostRevision: 0, readingModel: undefined, visibleCompletedTurn: 0, activityHost: 0,
    skillRows: [], skillNote: '', presetRows: [], presetNote: '', providerCatalog: [], providerCatalogNote: '',
    plugins: [], credentials: [], settingsGroups: [], namespaceStates: [], piAiViews: [], piAiProtocolList: [],
    commands: [], commandsFor: '', references: [], attachments: [], attachmentList: [], jobs: [],
    backgroundJobs: undefined, fileBrowser: undefined, emptyFileTree: [], sessionImageScope: undefined,
    pendingCompactionSummaries: undefined, pendingWorkflows: undefined, compactionTurnEndAt: -1,
    workflowTurnBoundaryAt: -1, workflowAbandonFrom: -1, workflowAbandonAt: -1,
    followEpoch: 0, followResyncs: 0, followLastSeq: -1, followAwaitingSnapshot: true,
    followCancel: undefined, mobileHostId: '', mobileAttachmentScoped: false, mobileReferenceTicket: 0,
    parkedOutboxes: new Map(), parkedAttachments: undefined, historyTimer: -1, historyPageRequest: 0,
    projectQueueAttachment: undefined, liveAssistant: undefined, waterfallEventIds: undefined,
    goalNote: '', pressPrefetch: undefined, pressPrefetchTimer: -1,
    cursorOfSession: () => 99,
    record() {}, applySessionProjections() {}, ensurePageFallback() {}, dropPressPrefetch() {},
    stopRunWatch() {}, startRunWatch() {}, captureRunStart() {},
    refreshFeedback() {}, refreshSessionScoped() {}, invalidateSessionImageCache() {}, takePressPrefetch() {},
    clearWaterfalls() {}, finishHistoryLoading() {
      api.historyLoading = false;
      if (api.historyTimer >= 0) { timers.delete(api.historyTimer); api.historyTimer = -1; }
    },
    notify() { notifications.push(api.snapshot()); },
    conn: {
      openStream(_, args, sink) { streams.push({ args, sink }); return () => {}; },
      call(_, args) {
        const reply = Promise.withResolvers();
        calls.push({ ...reply, args });
        return reply.promise;
      }
    }
  });
  // snapshot 路径的直接依赖（真实方法来自源码，这里只补齐旁路数据）
  api.currentFeedbackRevision = () => -1;
  api.pendingCards = () => [];
  api.titleOf = () => '';
  api.retryableFailure = () => -1;
  api.replyForks = () => new Map();
  api.activeStreamCount = () => 0;
  const tick = delay => {
    for (const [key, timer] of [...timers]) {
      if (timer.ms <= delay) { timers.delete(key); timer.fn(); }
    }
  };
  return { api, calls, streams, notifications, tick };
}

function verifyActivity(Model) {
  const eventOf = (seq, type, data = {}) => ({ seq, type, data });
  {
    const session = new Model();
    assert.equal(session.inheritedSeq, -1, '初始没有标记');
    const records = range(0, 6).map((row, i) => i === 2 ? withMarker([row], 2)[0] : row);
    records[4] = { type: 'event', event: { seq: 4, type: 'session/end-seed', data: { inherited: false } } };
    records[5] = { type: 'event', event: { seq: 5, type: 'session/end-seed', data: { inherited: true } } };
    session.history(records, false);
    assert.equal(session.inheritedSeq, 5, '取窗口内最后一条有效标记');
    assert.equal(session.todos.length, 0);
    assert.equal(session.replyTokens.size, 0, '标记不参与计量');
    assert.equal(session.statsTurns, 0);
    const older = [withMarker(range(0, 2), 1)[0], message(1)];
    session.history(older, false);
    assert.equal(session.inheritedSeq, 5, '旧页较小标记不得覆盖较新标记');
    session.event(eventOf(6, 'session/end-seed', { inherited: false }));
    session.event(eventOf(7, 'session/end-seed', { inherited: 'true' }));
    session.event(eventOf(8, 'session/end-seed', {}));
    session.event(eventOf(9, 'message', { inherited: true }));
    assert.equal(session.inheritedSeq, 5, '非严格 true 或错误类型不得更新');
    session.event(eventOf(10, 'session/end-seed', { inherited: true }));
    assert.equal(session.inheritedSeq, 10, '实时有效标记更新');
    session.event(eventOf(3, 'session/end-seed', { inherited: true }));
    assert.equal(session.inheritedSeq, 10, '不回退到更旧标记');
    session.resetInherited();
    assert.equal(session.inheritedSeq, -1, '重置清空标记');
    session.event(eventOf(1, 'session/end-seed', { inherited: true }));
    assert.equal(session.inheritedSeq, 1);
  }
  for (const invalid of [
    eventOf(2, 'session/end-seed', { inherited: false }),
    eventOf(2, 'session/end-seed', { inherited: 'true' }),
    eventOf(2, 'session/end-seed', { inherited: 1 }),
    eventOf(2, 'session/end-seed', {}),
    eventOf(2, 'session/end-seed', undefined),
    eventOf(2, 'message', { inherited: true }),
    eventOf(-1, 'session/end-seed', { inherited: true }),
    eventOf(1.5, 'session/end-seed', { inherited: true }),
    eventOf('2', 'session/end-seed', { inherited: true }),
    { seq: 2, type: 'session/end-seed' }
  ]) {
    const session = new Model();
    session.event(invalid);
    assert.equal(session.inheritedSeq, -1, '无效标记 ' + JSON.stringify(invalid));
  }
  {
    const session = new Model();
    session.history([{ type: 'event' }, { type: 'event', event: { seq: 2, type: 'session/end-seed' } }], false);
    assert.equal(session.inheritedSeq, -1);
  }
}

async function verifyHub(source) {
  const { Hub } = compile(source);
  {
    const { api } = fixture(Hub);
    assert.equal(Object.hasOwn(api.snapshot(), 'inheritedSeq'), false, '无标记时不输出字段');
    api.handleFollowFrame(snapshot(range(6, 10)));
    assert.equal(Object.hasOwn(api.snapshot(), 'inheritedSeq'), false);
    const items = api.trajectoryList.length;
    api.handleFollowFrame(markerFrame(10));
    assert.equal(api.snapshot().inheritedSeq, 10, '实时标记输出真实序号');
    assert.equal(api.trajectoryList.length, items, '标记不进入 trajectory');
    api.handleFollowFrame(markerFrame(11, { inherited: false }));
    api.handleFollowFrame(markerFrame(12, {}));
    api.handleFollowFrame(markerFrame(13, { inherited: 'true' }));
    assert.equal(api.snapshot().inheritedSeq, 10, '无效实时标记不覆盖');
    api.handleFollowFrame(markerFrame(14));
    assert.equal(api.snapshot().inheritedSeq, 14, '后续有效标记取代旧值');
    assert.equal(api.trajectoryList.length, items);
    assert.equal(api.trajectoryList.some(x => x.id.includes('end-seed')), false, '不显示为普通消息');
  }
  {
    const { api } = fixture(Hub);
    const records = withMarker(withMarker(range(0, 6), 2), 5);
    records[4] = { type: 'event', event: { seq: 4, type: 'session/end-seed', data: { inherited: false } } };
    api.handleFollowFrame(snapshot(records));
    assert.equal(api.snapshot().inheritedSeq, 5, '窗口内多条取最后一条有效');
    assert.equal(api.trajectoryList.length, 3, '分隔事件不增加普通消息');
  }
  {
    const { api, calls } = fixture(Hub);
    api.handleFollowFrame(snapshot(withMarker(range(6, 10), 8)));
    assert.equal(api.snapshot().inheritedSeq, 8);
    const older = withMarker(range(0, 6), 2);
    const reading = api.loadOlderHistory();
    assert.equal(calls.length, 1);
    calls[0].resolve(answer(older, 9, false));
    assert.equal(await reading, true);
    assert.equal(api.snapshot().inheritedSeq, 8, '翻页不覆盖更新标记');
    assert.equal(api.historyWindow.first, 0);
  }
  {
    const { api, calls } = fixture(Hub);
    api.handleFollowFrame(snapshot(range(6, 10)));
    assert.equal(Object.hasOwn(api.snapshot(), 'inheritedSeq'), false);
    const older = withMarker(range(0, 6), 2);
    const reading = api.loadOlderHistory();
    calls[0].resolve(answer(older, 9, false));
    assert.equal(await reading, true);
    assert.equal(api.snapshot().inheritedSeq, 2, '翻页补出旧标记后才显示');
  }
  {
    const { api } = fixture(Hub);
    api.handleFollowFrame(snapshot(withMarker(range(6, 10), 8)));
    assert.equal(api.snapshot().inheritedSeq, 8);
    api.handleFollowFrame(snapshot(range(8, 10)));
    assert.equal(api.snapshot().inheritedSeq, 8, '重连短快照保留已装载前缀的标记');
    api.handleFollowFrame(snapshot(range(20, 23)));
    assert.equal(Object.hasOwn(api.snapshot(), 'inheritedSeq'), false, '新窗口丢弃旧页后隐藏旧标记');
  }
  {
    const { api, streams } = fixture(Hub);
    api.handleFollowFrame(snapshot(withMarker(range(6, 10), 8)));
    api.unaryReady = false;
    await api.openFollowSession('B', undefined);
    assert.equal(api.selectedSessionId, 'B');
    assert.equal(api.activity.inheritedSeq, -1, '切换会话重置标记');
    assert.equal(Object.hasOwn(api.snapshot(), 'inheritedSeq'), false);
    streams.at(-1).sink.onItem(snapshot(withMarker(range(0, 4), 1)));
    assert.equal(api.snapshot().inheritedSeq, 1, '新会话使用自己的标记');
  }
  {
    const { api } = fixture(Hub);
    api.handleFollowFrame(snapshot(withMarker(range(6, 10), 8)));
    assert.equal(api.snapshot().inheritedSeq, 8);
    api.clearLocalCache();
    assert.equal(api.activity.inheritedSeq, -1, '清理缓存重置标记');
    assert.equal(api.historyWindow, undefined);
    assert.equal(api.trajectoryList.length, 0);
    assert.equal(Object.hasOwn(api.snapshot(), 'inheritedSeq'), false);
    api.handleFollowFrame(snapshot(range(6, 10)));
    assert.equal(Object.hasOwn(api.snapshot(), 'inheritedSeq'), false, '清理后新窗口不复活旧标记');
  }
  {
    const { api } = fixture(Hub);
    api.handleFollowFrame(snapshot(withMarker(range(6, 10), 8)));
    api.sessions = [{ id: 'A', origin: 'rewind' }];
    assert.equal(Object.hasOwn(api.snapshot(), 'inheritedSeq'), false, 'rewind 会话不输出序号');
    api.sessions = [{ id: 'A', origin: '' }];
    assert.equal(api.snapshot().inheritedSeq, 8, '普通会话恢复输出');
  }
}

verifyActivity(SessionActivity);
await verifyHub(hub);
if (process.argv.includes('--self-test')) {
  for (const [before, after] of [
    ['this.noteInherited(event);', ''],
    ['this.noteInherited(value);', ''],
    ["if (getBoolean(data, 'inherited') !== true) { return; }", "if (getBoolean(data, 'inherited') === true) { return; }"],
    ['if (seq > this.inheritedSeq) { this.inheritedSeq = seq; }', 'this.inheritedSeq = seq;'],
    ['this.inheritedSeq = -1;', '']
  ]) {
    const mutated = compileActivity(activitySource.replace(before, after));
    assert.notEqual(mutated.SessionActivity, undefined);
    assert.throws(() => verifyActivity(mutated.SessionActivity), assert.AssertionError, '漏检 ' + before);
  }
  for (const [before, after] of [
    ['if (selected !== undefined && selected.origin === \'rewind\') { return -1; }', ''],
    ['!Number.isSafeInteger(seq) || seq < 0 || window === undefined || seq < window.first || seq > window.last',
      '!Number.isSafeInteger(seq) || seq < 0 || window === undefined'],
    ['if (inheritedSeq >= 0) { snap.inheritedSeq = inheritedSeq; }', 'snap.inheritedSeq = inheritedSeq;'],
    ['this.activity.resetInherited();', ''],
    ['const inheritedSeq: number = this.visibleInheritedSeq();', 'const inheritedSeq: number = -1;']
  ]) {
    const mutant = hub.replace(before, after);
    assert.notEqual(mutant, hub, '变异未命中 ' + before);
    await assert.rejects(() => verifyHub(mutant), assert.AssertionError, '漏检 ' + before);
  }
}
console.log('PASS 手机继承历史分隔标记：真实序号、实时/重连/翻页/切换/重置及 rewind 隐藏');