#!/usr/bin/env node
/**
 * 手机端助手实时输出闸门：在同一假时钟下运行真实 LiveAssistant，
 * 并抽取执行 SessionHub 的真实 selectSession/openFollowSession/cancelFollow/bindMobileHost。
 *
 * 用法：
 *   node tools/check-mobile-assistant-stream.mjs              # 真实源码验收
 *   node tools/check-mobile-assistant-stream.mjs --self-test  # 真实用例 + 源码故障注入自检
 *
 * 协议形状来自上游 .52 的 client/sessions/assistant-stream.ts 与 dsh-llm/assistant-stream.ts。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const LIVE_FILE = 'appstate/src/main/ets/store/LiveAssistant.ets';
const HUB_FILE = 'appstate/src/main/ets/store/SessionHub.ets';
const SELF_TEST = process.argv.includes('--self-test');

/* ───────────────────────── 合成协议 fixture ───────────────────────── */

const start = (attemptId = 'att-1', extra = {}) => ({
  type: 'start', attemptId, revision: 1, startedAfterSeq: 5, turn: 1, step: 0, ...extra
});
const chunk = (attemptId, index, time, body) => ({
  type: 'chunk', attemptId, revision: 1, index, time, chunk: body
});
const endCommitted = (attemptId, index, seq = 9, eventType = 'assistant/message') => ({
  type: 'end', attemptId, revision: 1, index,
  outcome: { kind: 'committed', eventType, seq }
});
const endAbandoned = (attemptId, index) => ({
  type: 'end', attemptId, revision: 1, index, outcome: { kind: 'abandoned' }
});
const blockStart = (index, blockType) => ({ type: 'block-start', index, blockType });
const reasonDelta = (index, text) => ({ type: 'reasoning-delta', index, text });
const textDelta = (index, text) => ({ type: 'text-delta', index, text });
const blockEnd = (index, block) => ({ type: 'block-end', index, block });
const toolCallStart = index => blockStart(index, 'tool-call');
const toolCallDelta = (index, id, argumentsDelta, name) => ({
  type: 'tool-call-delta', index, id, argumentsDelta, ...(name === undefined ? {} : { name })
});
const durable = (seq, type, data, extra = {}) => ({
  type: 'event', event: { seq, time: 1000 + seq, type, data, ...extra }
});
const messageEntry = (seq, content, { turn = 1, step = 0, interrupted, surfaceOp = 'append' } = {}) => durable(seq, 'assistant/message', {
  turn, step, stream: [],
  message: { id: 'msg-' + seq, role: 'assistant', content },
  ...(interrupted ? { interrupted: true } : {})
}, { surfaceOp });
const attemptEntry = (seq, { turn = 1, step = 0, stream = [] } = {}) => durable(seq, 'assistant/attempt', { turn, step, stream });
const retryEntry = (seq, { turn = 1, step = 0, retry = 1 } = {}) => durable(seq, 'llm/retry', {
  retryId: 'retry-' + seq, turn, step, provider: 'synthetic', mode: 'normal', policyKey: 'syn',
  retry, maxRetries: 3, delayMs: 10, failure: { kind: 'network', message: 'synthetic' }
});
const stepEndEntry = (seq, { turn = 1, step = 0 } = {}) => durable(seq, 'step/end', { turn, step });

/* ───────────────────────── 真实源码装载 ───────────────────────── */

function makeClock() {
  const timers = new Map();
  let serial = 0;
  let now = 0;
  const env = {
    setTimeout(fn, ms) {
      timers.set(++serial, { fn, at: now + Math.max(0, Number(ms) || 0) });
      return serial;
    },
    clearTimeout(id) { timers.delete(id); },
    advance(ms) {
      const target = now + Math.max(0, Number(ms) || 0);
      for (let guard = 0; guard < 10000; guard++) {
        let nextId = 0;
        let next = null;
        for (const [id, timer] of timers) {
          if (timer.at <= target && (next === null || timer.at < next.at)) { next = timer; nextId = id; }
        }
        if (next === null) break;
        timers.delete(nextId);
        now = next.at;
        next.fn();
      }
      now = target;
    }
  };
  return { env, timers };
}

function stripTypes(code, file) {
  try {
    return stripTypeScriptTypes(code);
  } catch (first) {
    try {
      return stripTypeScriptTypes(code, { mode: 'transform' });
    } catch (second) {
      throw new Error(file + ' 类型剥离失败：' + (second?.message || first?.message));
    }
  }
}

function stripImports(source) {
  return source
    .replace(/^[ \t]*import\s+(?:type\s+)?[\s\S]*?from\s+['"][^'"]+['"];?[ \t]*$/gm, '')
    .replace(/^[ \t]*import\s+['"][^'"]+['"];?[ \t]*$/gm, '');
}

function decodeHelpers() {
  const field = (obj, key) => obj == null ? undefined : obj[key];
  return {
    getString: (v, k) => typeof field(v, k) === 'string' ? field(v, k) : undefined,
    getNumber: (v, k) => typeof field(v, k) === 'number' ? field(v, k) : undefined,
    getBoolean: (v, k) => typeof field(v, k) === 'boolean' ? field(v, k) : undefined,
    getRecord: (v, k) => field(v, k) !== null && typeof field(v, k) === 'object' && !Array.isArray(field(v, k)) ? field(v, k) : undefined,
    getArray: (v, k) => Array.isArray(field(v, k)) ? field(v, k) : undefined
  };
}

function loadLive(source, clock) {
  const code = stripImports(source)
    .replace(/^[ \t]*export\s+default\s+/gm, '')
    .replace(/^[ \t]*export\s+(?=(?:abstract\s+)?(?:class|function|const|let|var|enum)\b)/gm, '')
    + '\n;({ LiveAssistant, LiveAssistantSignal })';
  const sandbox = {
    ...decodeHelpers(),
    setTimeout: clock.env.setTimeout,
    clearTimeout: clock.env.clearTimeout,
    console: { log() {}, warn() {}, error() {} }
  };
  return runInNewContext(stripTypes(code, LIVE_FILE), sandbox, { filename: LIVE_FILE });
}

function methodBlock(source, signature) {
  const marker = '\n  ' + signature;
  const start = source.indexOf(marker);
  assert.ok(start >= 0, '找不到真实方法 ' + signature);
  const end = source.indexOf('\n  }\n', start + marker.length);
  assert.ok(end > start, '真实方法未闭合 ' + signature);
  return source.slice(start + 1, end + 4);
}

function createHub(hubSource, live, clock) {
  const methods = [
    'private cancelFollow(): void {',
    'async selectSession(sessionId: string): Promise<void> {',
    'private async openFollowSession(sessionId: string, subagentAddress: FollowSubagentAddress | undefined): Promise<void> {',
    'bindMobileHost(id: string): void {'
  ].map(signature => methodBlock(hubSource, signature)).join('\n');
  const source = `
class SessionActivity {
  snapshot(_projections) {}
  event(_event) {}
}
class HubFixture {
  constructor(live) {
    this.liveAssistant = live;
    this.conn = {
      openStreamCalls: 0,
      cancelled: 0,
      openStream(endpoint, args, sink) {
        this.openStreamCalls += 1;
        this.lastEndpoint = endpoint;
        this.lastArgs = args;
        this.lastSink = sink;
        return () => { this.cancelled += 1; };
      }
    };
    this.selectedSessionId = '';
    this.selectedSubagentParentId = '';
    this.selectedSubagentMode = '';
    this.followCancel = undefined;
    this.followEpoch = 0;
    this.followLastSeq = -1;
    this.followAwaitingSnapshot = true;
    this.followResyncs = 0;
    this.waterfallEventIds = new Map();
    this.backgroundJobs = undefined;
    this.fileBrowser = undefined;
    this.running = false;
    this.turnSettling = false;
    this.runAnchor = '';
    this.runBaselineId = '';
    this.runWatchTicks = 0;
    this.historyWindow = undefined;
    this.trajectoryList = [];
    this.commands = [];
    this.commandsFor = '';
    this.references = [];
    this.referencesFor = '';
    this.mobileReferenceTicket = 0;
    this.goalNote = '';
    this.mobileAttachmentScoped = false;
    this.parkedAttachments = undefined;
    this.attachmentList = [];
    this.parkedOutboxes = new Map();
    this.outboxList = [];
    this.mobileHostId = '';
    this.hostRevision = 0;
    this.sessions = [];
    this.activity = new SessionActivity();
    this.jobs = [];
    this.historyLoading = false;
    this.historyTimer = -1;
    this.lastError = '';
    this.pressPrefetch = undefined;
    this.pressPrefetchTimer = -1;
    this.workspaceRows = [];
    this.workspaceId = '';
    this.workspacePath = '';
    this.workspaceSelectionEpoch = 0;
    this.archivedIds = [];
    this.pinnedIds = [];
    this.sessionPinReady = false;
    this.pinRevision = 0;
    this.archiveRevision = 0;
    this.sessionActionWriter = undefined;
    this.confirmedTitles = new Map();
    this.models = [];
    this.defaultSelection = undefined;
    this.presetReadId = 0;
    this.presetRows = [];
    this.presetNote = '';
    this.presetHost = -1;
    this.settingsGroups = [];
    this.namespaceStates = [];
    this.pendingList = [];
    this.trace = [];
    this.notifyCount = 0;
    this.prefetchDrops = 0;
    this.pageRefreshes = 0;
  }
  dropPressPrefetch() { this.prefetchDrops += 1; }
  releaseQuestionWaits() {}
  stopRunWatch() {}
  stopWorkspaceStream() {}
  clearWaterfalls() { this.pendingList = []; }
  finishHistoryLoading() {
    this.historyLoading = false;
    if (this.historyTimer >= 0) {
      clearTimeout(this.historyTimer);
      this.historyTimer = -1;
    }
  }
  ensurePageFallback() {}
  record(line) { this.trace.push(line); }
  notify() { this.notifyCount += 1; }
  refreshTrajectoryByPage() { this.pageRefreshes += 1; }
  refreshFeedback() {}
  refreshSessionScoped() {}
  selectSubagent() {}
  ${methods}
}
;({ HubFixture })`;
  const sandbox = {
    ...decodeHelpers(),
    setTimeout: clock.env.setTimeout,
    clearTimeout: clock.env.clearTimeout,
    console: { log() {}, warn() {}, error() {} },
    SESSION_FOLLOW_ENDPOINT: 'session/follow',
    FOLLOW_MAX_MESSAGES: 100,
    PAGE_FALLBACK_INTERVAL_MS: 15000,
    argsFor: (_endpoint, request) => request,
    followSubagentAddress: (parentSessionId, childSessionId, mode) => ({
      kind: 'subagent', parentSessionId, childSessionId, mode
    })
  };
  const exported = runInNewContext(stripTypes(source, HUB_FILE), sandbox, { filename: HUB_FILE });
  return new exported.HubFixture(live);
}

/* ───────────────────────── 测试辅助 ───────────────────────── */

const viewOf = view => view === undefined ? undefined : ({
  sessionId: view.sessionId, attemptId: view.attemptId, body: view.body, reasoning: view.reasoning,
  reasoningActive: view.reasoningActive
});
const stateOf = state => ({
  reasoning: state.reasoning, text: state.text, active: state.active, settled: state.settled
});
const previewOf = live => viewOf(live.currentView());
const send = (live, frame, sessionId = 'session-A') => {
  const signal = live.acceptFrame(frame);
  if (signal === 'rebaseline') live.reset(sessionId);
  return signal;
};

function setupLive(ctx) {
  const liveMod = loadLive(ctx.liveSource, ctx.clock);
  const live = new liveMod.LiveAssistant(32);
  const observed = [];
  live.watch(view => { observed.push(viewOf(view)); });
  observed.length = 0;
  return { liveMod, live, observed };
}

const cases = [];
const test = (name, fn) => cases.push({ name, fn });

test('首段思考与正文分离且首个内容即时发布', ctx => {
  const { live, observed } = setupLive(ctx);
  live.reset('session-A');
  live.acceptFrame(start('att-1'));
  live.acceptFrame(chunk('att-1', 0, 100, blockStart(0, 'reasoning')));
  live.acceptFrame(chunk('att-1', 1, 101, reasonDelta(0, '先想')));
  assert.deepEqual(observed.at(-1), { sessionId: 'session-A', attemptId: 'att-1', body: '', reasoning: '先想', reasoningActive: true });
  live.acceptFrame(chunk('att-1', 2, 102, reasonDelta(0, '一下')));
  assert.equal(observed.length, 1, '后续增量进入合并窗口，不得逐块发布');
  ctx.clock.env.advance(32);
  assert.equal(observed.at(-1).reasoning, '先想一下');
  live.acceptFrame(chunk('att-1', 3, 103, blockEnd(0, { type: 'reasoning', text: '先想一下' })));
  live.acceptFrame(chunk('att-1', 4, 104, blockStart(1, 'text')));
  live.acceptFrame(chunk('att-1', 5, 105, textDelta(1, '你')));
  live.acceptFrame(chunk('att-1', 6, 106, textDelta(1, '好')));
  live.acceptFrame(chunk('att-1', 7, 107, blockEnd(1, { type: 'text', text: '你好' })));
  live.flush();
  assert.equal(observed.at(-1).reasoning, '先想一下');
  assert.equal(observed.at(-1).body, '你好');
  assert.equal(observed.at(-1).reasoningActive, false);
  assert.deepEqual(stateOf(live.view()), { reasoning: '先想一下', text: '你好', active: true, settled: false });
});

test('长回复按窗口节流且每个窗口只拼接一次', ctx => {
  const { live, observed } = setupLive(ctx);
  let currentViewCalls = 0;
  const original = live.currentView.bind(live);
  live.currentView = () => {
    currentViewCalls += 1;
    return original();
  };
  live.reset('session-A');
  live.acceptFrame(start('att-long'));
  let index = 0;
  const append = text => live.acceptFrame(chunk('att-long', index, 100 + index++, textDelta(0, text)));
  append('首');
  assert.equal(observed.length, 1, '首个正文立即发布');
  assert.equal(observed[0].body, '首');
  for (let i = 0; i < 3000; i++) append('字');
  assert.equal(currentViewCalls, 1, '合并窗口内不得逐 token currentView join/sort');
  assert.equal(observed.length, 1, '窗口内不逐块通知');
  ctx.clock.env.advance(32);
  assert.equal(currentViewCalls, 2, '到实际发布才拼接一次');
  assert.equal(observed.length, 2);
  assert.equal(observed.at(-1).body, '首' + '字'.repeat(3000));
  for (let round = 0; round < 3; round++) {
    for (let i = 0; i < 2000; i++) append('段');
    ctx.clock.env.advance(32);
  }
  assert.equal(currentViewCalls, 5, '每个发布窗口只拼接一次');
  assert.equal(observed.length, 5);
  assert.equal(observed.at(-1).body, '首' + '字'.repeat(3000) + '段'.repeat(6000));
  live.flush();
  assert.equal(observed.length, 5, '相同内容不得重复发布');
  let replay = 0;
  const off = live.watch(() => { replay += 1; });
  assert.equal(replay, 1, 'watch 立即回放当前预览');
  off();
  append('尾');
  ctx.clock.env.advance(32);
  assert.equal(replay, 1, '退订后不再回调');
  assert.equal(observed.at(-1).body, '首' + '字'.repeat(3000) + '段'.repeat(6000) + '尾');
});

test('block-end 以权威块替换草稿并忽略关闭后的增量', ctx => {
  const { live } = setupLive(ctx);
  live.reset('session-A');
  send(live, start('att-1'));
  assert.equal(send(live, chunk('att-1', 0, 100, textDelta(0, '草稿文本'))), 'updated');
  send(live, chunk('att-1', 1, 101, blockEnd(0, { type: 'text', text: '最终正文' })));
  assert.equal(live.view().text, '最终正文');
  assert.equal(send(live, chunk('att-1', 2, 102, textDelta(0, '尾巴'))), 'none');
  send(live, chunk('att-1', 3, 103, blockEnd(0, { type: 'text', text: '二次覆盖' })));
  assert.equal(live.view().text, '最终正文');
  send(live, chunk('att-1', 4, 104, reasonDelta(1, '旧思考')));
  send(live, chunk('att-1', 5, 105, blockEnd(1, { type: 'reasoning', text: '最终思考' })));
  send(live, chunk('att-1', 6, 106, textDelta(2, '工具前文本')));
  send(live, chunk('att-1', 7, 107, blockEnd(2, { type: 'tool-call', id: 'call-1', name: 'x', arguments: '{}' })));
  live.flush();
  assert.equal(live.view().reasoning, '最终思考');
  assert.equal(live.view().text, '最终正文');
});

test('丢帧与结束索引不符触发重基线', ctx => {
  const { live } = setupLive(ctx);
  live.reset('session-A');
  send(live, start('att-1'));
  send(live, chunk('att-1', 0, 100, textDelta(0, '甲')));
  assert.equal(send(live, chunk('att-1', 2, 102, textDelta(0, '丙'))), 'rebaseline');
  assert.equal(previewOf(live), undefined);
  assert.equal(live.isActive(), false);
  send(live, start('att-1'));
  send(live, chunk('att-1', 0, 100, textDelta(0, '甲')));
  assert.equal(send(live, endCommitted('att-1', 2, 9)), 'rebaseline', 'end.index 与已收块数不符');
  send(live, start('att-1'));
  assert.equal(send(live, endCommitted('att-1', 0, 9)), 'rebaseline', '缺少落盘条目');
  send(live, start('att-1'));
  send(live, chunk('att-1', 0, 100, textDelta(0, '甲')));
  live.acceptDurable(messageEntry(9, [{ type: 'text', text: '甲' }]));
  assert.equal(send(live, endCommitted('att-1', 1, 9, 'assistant/attempt')), 'rebaseline', '落盘事件类型不符');
});

test('重连 baseline 重建前缀并从 nextIndex 续接', ctx => {
  const { live } = setupLive(ctx);
  const baseline = {
    revision: 4,
    activeAttempt: {
      attemptId: 'att-base', startedAfterSeq: 5, turn: 1, step: 0, nextIndex: 4,
      stream: [
        { type: 'reasoning-chunks', time0: 100, index: 0, dt: [5], texts: ['思考', '片段'] },
        { type: 'text-chunks', time0: 200, index: 1, dt: [3], texts: ['正文', '开头'] }
      ]
    }
  };
  live.applySnapshot('session-A', baseline);
  assert.deepEqual(stateOf(live.view()), { reasoning: '思考片段', text: '正文开头', active: true, settled: false });
  assert.equal(previewOf(live).body, '正文开头');
  assert.equal(send(live, chunk('att-base', 4, 300, textDelta(1, '继续'))), 'updated');
  live.flush();
  assert.equal(live.view().text, '正文开头继续');
  live.applySnapshot('session-A', { revision: 5, activeAttempt: { ...baseline.activeAttempt, nextIndex: 2 } });
  assert.deepEqual(stateOf(live.view()), { reasoning: '思考片段', text: '', active: true, settled: false });
  assert.equal(send(live, chunk('att-base', 2, 210, textDelta(1, '续'))), 'updated');
  live.flush();
  assert.equal(live.view().text, '续');
  assert.equal(live.view().reasoning, '思考片段');
});

test('迟到、重复与未知尝试帧不串内容', ctx => {
  const { live } = setupLive(ctx);
  live.reset('session-A');
  send(live, start('att-1'));
  send(live, chunk('att-1', 0, 100, textDelta(0, '甲')));
  assert.equal(send(live, chunk('att-old', 1, 101, textDelta(0, '乙'))), 'none');
  assert.equal(live.view().text, '甲');
  assert.equal(send(live, start('att-2')), 'rebaseline', '活跃期间重复 start');
  live.reset('session-A');
  send(live, start('att-1'));
  send(live, chunk('att-1', 0, 100, textDelta(0, '甲')));
  live.acceptDurable(messageEntry(9, [{ type: 'text', text: '落盘' }]));
  assert.deepEqual(stateOf(live.view()), { reasoning: '', text: '', active: true, settled: true });
  assert.equal(previewOf(live), undefined);
  assert.equal(send(live, endCommitted('att-1', 1, 9)), 'none');
  assert.deepEqual(stateOf(live.view()), { reasoning: '', text: '', active: false, settled: true });
  assert.equal(send(live, chunk('att-1', 1, 102, textDelta(0, '尾部'))), 'none');
  assert.equal(live.acceptDurable(messageEntry(9, [{ type: 'text', text: '落盘' }])), 'none');
  live.flush();
  assert.deepEqual(stateOf(live.view()), { reasoning: '', text: '', active: false, settled: true });
  assert.equal(previewOf(live), undefined);
});

test('重试清空旧尝试再收新尝试', ctx => {
  const { live } = setupLive(ctx);
  live.reset('session-A');
  send(live, start('att-1'));
  send(live, chunk('att-1', 0, 100, reasonDelta(0, '旧思考')));
  assert.equal(previewOf(live).reasoningActive, true);
  send(live, chunk('att-1', 1, 101, textDelta(1, '旧正文')));
  live.flush();
  assert.equal(previewOf(live).reasoningActive, false);
  assert.equal(live.view().reasoning, '旧思考');
  assert.equal(live.view().text, '旧正文');
  live.acceptDurable(attemptEntry(6));
  assert.deepEqual(stateOf(live.view()), { reasoning: '', text: '', active: true, settled: true });
  assert.equal(previewOf(live), undefined);
  assert.equal(send(live, endCommitted('att-1', 2, 6, 'assistant/attempt')), 'none');
  assert.deepEqual(stateOf(live.view()), { reasoning: '', text: '', active: false, settled: false });
  assert.equal(live.acceptDurable(retryEntry(7)), 'none');
  assert.equal(send(live, start('att-2')), 'none');
  send(live, chunk('att-2', 0, 200, blockStart(0, 'reasoning')));
  send(live, chunk('att-2', 1, 201, reasonDelta(0, '新思考')));
  assert.equal(previewOf(live).reasoningActive, true);
  send(live, chunk('att-2', 2, 202, textDelta(1, '新正文')));
  live.flush();
  assert.equal(previewOf(live).reasoningActive, false);
  assert.equal(live.view().reasoning, '新思考');
  assert.equal(live.view().text, '新正文');
  live.acceptDurable(retryEntry(8));
  assert.equal(previewOf(live), undefined);
  assert.equal(live.isActive(), false);
  send(live, start('att-3'));
  send(live, chunk('att-3', 0, 300, reasonDelta(0, '重试后思考')));
  assert.equal(previewOf(live).reasoningActive, true);
  send(live, chunk('att-3', 1, 301, blockStart(1, 'text')));
  live.flush();
  assert.equal(previewOf(live).reasoningActive, false);
});

test('取消、放弃与换会话清空且拒绝迟到帧', ctx => {
  const { live } = setupLive(ctx);
  live.reset('session-A');
  send(live, start('att-1'));
  send(live, chunk('att-1', 0, 100, textDelta(0, '部分')));
  assert.equal(send(live, endAbandoned('att-1', 1)), 'none');
  live.flush();
  assert.deepEqual(stateOf(live.view()), { reasoning: '', text: '', active: false, settled: false });
  assert.equal(send(live, chunk('att-1', 1, 101, textDelta(0, '复活'))), 'none');
  assert.equal(live.view().text, '');
  send(live, start('att-2'));
  send(live, chunk('att-2', 0, 200, textDelta(0, '二段')));
  live.flush();
  assert.equal(live.view().text, '二段');
  live.cancel();
  assert.equal(live.view().active, false);
  assert.equal(send(live, chunk('att-2', 1, 201, textDelta(0, '残留'))), 'none');
  send(live, start('att-3'));
  send(live, chunk('att-3', 0, 300, textDelta(0, '新段')));
  live.flush();
  assert.equal(live.view().text, '新段');
  live.reset('session-B');
  assert.equal(live.view().active, false);
  send(live, start('att-4'));
  send(live, chunk('att-4', 0, 400, textDelta(0, 'B段')));
  live.flush();
  assert.equal(live.view().text, 'B段');
  assert.equal(live.currentView().sessionId, 'session-B');
});

test('落盘撤销流式预览且不复活、不覆盖持久轨迹', ctx => {
  const { live, observed } = setupLive(ctx);
  live.reset('session-A');
  send(live, start('att-1'));
  send(live, chunk('att-1', 0, 100, reasonDelta(0, '想')));
  send(live, chunk('att-1', 1, 101, textDelta(1, '流式')));
  assert.equal(observed.length, 1, '首个思考已发布，正文在合并窗口内');
  live.acceptDurable(messageEntry(9, [{ type: 'reasoning', text: '想' }, { type: 'text', text: '最终' }]));
  assert.deepEqual(stateOf(live.view()), { reasoning: '', text: '', active: true, settled: true });
  assert.equal(previewOf(live), undefined);
  assert.equal(observed.at(-1), undefined, '落盘后监听方收到撤销');
  send(live, endCommitted('att-1', 2, 9));
  live.flush();
  assert.deepEqual(stateOf(live.view()), { reasoning: '', text: '', active: false, settled: true });
  assert.equal(previewOf(live), undefined);
  live.acceptDurable(stepEndEntry(10));
  live.flush();
  assert.deepEqual(stateOf(live.view()), { reasoning: '', text: '', active: false, settled: true });
  live.reset('session-A');
  send(live, start('att-2'));
  send(live, chunk('att-2', 0, 200, textDelta(0, '半句')));
  live.flush();
  assert.equal(previewOf(live).body, '半句');
  live.acceptDurable(messageEntry(12, [{ type: 'text', text: '半句' }], { interrupted: true }));
  assert.equal(previewOf(live), undefined);
  send(live, endCommitted('att-2', 1, 12));
  assert.deepEqual(stateOf(live.view()), { reasoning: '', text: '', active: false, settled: true });
  live.reset('session-A');
  live.acceptDurable(messageEntry(20, [{ type: 'text', text: '挂载即落盘' }]));
  assert.equal(previewOf(live), undefined);
  assert.equal(live.view().text, '');
});

test('同会话早退保留实时预览，断流重开才在守卫后重置', async ctx => {
  const { live, observed } = setupLive(ctx);
  const hub = createHub(ctx.hubSource, live, ctx.clock);
  hub.selectedSessionId = 'session-A';
  let cancelled = 0;
  hub.followCancel = () => { cancelled += 1; };
  live.reset('session-A');
  live.acceptFrame(start('att-1'));
  live.acceptFrame(chunk('att-1', 0, 100, textDelta(0, '前')));
  assert.equal(observed.at(-1).body, '前');
  await hub.selectSession('session-A');
  assert.equal(cancelled, 0, '同会话流存活时不得取消或重开');
  assert.equal(hub.conn.openStreamCalls, 0);
  assert.equal(hub.prefetchDrops, 1);
  assert.equal(observed.at(-1).body, '前', '早退不得清掉实时预览');
  assert.equal(send(live, chunk('att-1', 1, 101, textDelta(0, '后'))), 'updated');
  ctx.clock.env.advance(32);
  assert.equal(observed.at(-1).body, '前后', '后续流式帧必须继续发布');
  hub.followCancel = undefined;
  await hub.selectSession('session-A');
  assert.equal(hub.conn.openStreamCalls, 1, '同会话断流后应重开 follow');
  assert.equal(previewOf(live), undefined, '守卫通过后才重置助手流');
  assert.equal(observed.at(-1), undefined);
  live.applySnapshot('session-A', {
    revision: 6,
    activeAttempt: {
      attemptId: 'att-2', startedAfterSeq: 5, turn: 1, step: 0, nextIndex: 1,
      stream: [{ type: 'text-chunks', time0: 10, index: 0, dt: [], texts: ['重连基线'] }]
    }
  });
  assert.equal(previewOf(live).body, '重连基线');
});

test('跨主机切换清理助手流且相同主机重连保留', async ctx => {
  const { live, observed } = setupLive(ctx);
  const hub = createHub(ctx.hubSource, live, ctx.clock);
  hub.mobileHostId = 'host-a';
  hub.selectedSessionId = 'session-A';
  live.reset('session-A');
  live.acceptFrame(start('att-1'));
  live.acceptFrame(chunk('att-1', 0, 100, textDelta(0, '主机A正文')));
  assert.equal(observed.at(-1).body, '主机A正文');
  hub.bindMobileHost('host-a');
  assert.equal(hub.selectedSessionId, 'session-A');
  assert.equal(previewOf(live).body, '主机A正文');
  assert.equal(observed.at(-1).body, '主机A正文');
  hub.bindMobileHost('host-b');
  assert.equal(hub.mobileHostId, 'host-b');
  assert.equal(hub.selectedSessionId, '');
  assert.equal(previewOf(live), undefined, '切换主机必须清掉旧主机预览');
  assert.equal(live.isActive(), false);
  assert.equal(observed.at(-1), undefined, '切换主机通知监听方撤销');
  assert.equal(send(live, chunk('att-1', 1, 101, textDelta(0, '迟到')), ''), 'none');
  assert.equal(live.view().text, '');
  live.reset('session-C');
  send(live, start('att-9'));
  send(live, chunk('att-9', 0, 200, textDelta(0, '主机B正文')));
  ctx.clock.env.advance(32);
  assert.equal(observed.at(-1).body, '主机B正文');
  assert.equal(live.currentView().sessionId, 'session-C');
});

test('reasoningActive 按 .52 块语义切换并仅状态变化也发布', ctx => {
  const { live, observed } = setupLive(ctx);
  live.reset('session-A');
  send(live, start('att-1'));
  assert.equal(live.currentView(), undefined);
  assert.equal(send(live, chunk('att-1', 0, 100, blockStart(0, 'reasoning'))), 'updated');
  assert.equal(observed.length, 0, '尚无可见内容不进入预览');
  assert.equal(send(live, chunk('att-1', 1, 101, reasonDelta(0, '想甲'))), 'updated');
  assert.deepEqual(observed.at(-1), {
    sessionId: 'session-A', attemptId: 'att-1', body: '', reasoning: '想甲', reasoningActive: true
  });
  const beforeEnd = observed.length;
  assert.equal(send(live, chunk('att-1', 2, 102, blockEnd(0, { type: 'reasoning', text: '想甲' }))), 'updated',
    'block-end 内容未变但思考态结束也必须触发更新');
  assert.equal(observed.length, beforeEnd, '后续状态更新进入合并窗口');
  ctx.clock.env.advance(32);
  assert.equal(observed.length, beforeEnd + 1, '仅 reasoningActive 变化也必须发布');
  assert.deepEqual(observed.at(-1), {
    sessionId: 'session-A', attemptId: 'att-1', body: '', reasoning: '想甲', reasoningActive: false
  });
  const beforeSecond = observed.length;
  assert.equal(send(live, chunk('att-1', 3, 103, blockStart(1, 'reasoning'))), 'updated');
  ctx.clock.env.advance(32);
  assert.equal(observed.length, beforeSecond + 1, '同尝试第二段思考开始应立即恢复思考态');
  assert.deepEqual(observed.at(-1), {
    sessionId: 'session-A', attemptId: 'att-1', body: '', reasoning: '想甲', reasoningActive: true
  });
  send(live, chunk('att-1', 4, 104, reasonDelta(1, '再想')));
  assert.equal(send(live, chunk('att-1', 5, 105, blockStart(2, 'text'))), 'updated');
  ctx.clock.env.advance(32);
  assert.equal(observed.at(-1).reasoningActive, false, '当前 text 开始必须结束思考态');
  assert.equal(observed.at(-1).body, '');
  assert.equal(observed.at(-1).reasoning, '想甲再想');
  send(live, chunk('att-1', 6, 106, textDelta(2, '答')));
  live.flush();
  assert.equal(observed.at(-1).reasoningActive, false);
  assert.equal(observed.at(-1).body, '答');
  send(live, chunk('att-1', 7, 107, reasonDelta(3, '又思考')));
  ctx.clock.env.advance(32);
  assert.equal(observed.at(-1).reasoningActive, true);
  assert.equal(observed.at(-1).body, '答');
  assert.equal(send(live, chunk('att-1', 8, 108, toolCallStart(4))), 'updated');
  ctx.clock.env.advance(32);
  assert.equal(observed.at(-1).reasoningActive, false, '工具调用开始必须结束思考态');
  assert.equal(observed.at(-1).body, '答');
  send(live, chunk('att-1', 9, 109, blockEnd(4, { type: 'tool-call', id: 'call-1', name: 'x', arguments: '{}' })));
  live.flush();
  assert.equal(observed.at(-1).reasoningActive, false);
  assert.equal(observed.at(-1).body, '答');
});

test('reasoningActive 处理无 block-start 的 delta 工具流与块结束边界', ctx => {
  const { live, observed } = setupLive(ctx);
  live.reset('session-A');
  send(live, start('att-1'));
  send(live, chunk('att-1', 0, 100, reasonDelta(0, '甲')));
  assert.equal(observed.at(-1).reasoningActive, true);
  send(live, chunk('att-1', 1, 101, toolCallDelta(0, 'call-1', '{"a":', 'run')));
  ctx.clock.env.advance(32);
  assert.equal(observed.at(-1).reasoningActive, false, 'tool-call-delta 开始工具调用即结束思考态');
  assert.equal(observed.at(-1).reasoning, '甲');
  send(live, chunk('att-1', 2, 102, reasonDelta(1, '乙')));
  ctx.clock.env.advance(32);
  assert.equal(observed.at(-1).reasoningActive, true);
  send(live, chunk('att-1', 3, 103, blockEnd(1, { type: 'reasoning' })));
  ctx.clock.env.advance(32);
  assert.equal(observed.at(-1).reasoningActive, false, '缺少 text 的 reasoning block-end 仍结束思考态');
  send(live, chunk('att-1', 4, 104, reasonDelta(2, '丙')));
  ctx.clock.env.advance(32);
  assert.equal(observed.at(-1).reasoningActive, true);
  send(live, chunk('att-1', 5, 105, blockEnd(2, { type: 'reasoning', text: '丙' })));
  ctx.clock.env.advance(32);
  assert.equal(observed.at(-1).reasoningActive, false);
});

test('reasoningActive 覆盖 snapshot 基线、多段基线与重连续接', ctx => {
  const { live, observed } = setupLive(ctx);
  const snapshotWith = (attemptId, stream, nextIndex) => live.applySnapshot('session-A', {
    revision: 7,
    activeAttempt: { attemptId, startedAfterSeq: 5, turn: 1, step: 0, nextIndex, stream }
  });
  snapshotWith('att-base', [
    { type: 'reasoning-chunks', time0: 100, index: 0, dt: [5], texts: ['思考', '基线'] }
  ], 2);
  assert.equal(previewOf(live).reasoningActive, true, '基线止于思考块时应为思考态');
  assert.equal(previewOf(live).reasoning, '思考基线');
  snapshotWith('att-base', [
    { type: 'reasoning-chunks', time0: 100, index: 0, dt: [], texts: ['思考'] },
    { type: 'text-chunks', time0: 110, index: 1, dt: [], texts: ['正文'] }
  ], 2);
  assert.equal(previewOf(live).reasoningActive, false, '基线开始正文后思考态为 false');
  assert.equal(previewOf(live).body, '正文');
  snapshotWith('att-base', [
    { type: 'reasoning-chunks', time0: 100, index: 0, dt: [], texts: ['想'] },
    { type: 'text-chunks', time0: 110, index: 1, dt: [], texts: ['说'] },
    { type: 'reasoning-chunks', time0: 120, index: 2, dt: [], texts: ['再想'] }
  ], 3);
  assert.equal(previewOf(live).reasoningActive, true, '基线多段思考止于第二段思考应恢复思考态');
  assert.equal(previewOf(live).reasoning, '想再想');
  assert.equal(previewOf(live).body, '说');
  snapshotWith('att-base', [
    { type: 'reasoning-chunks', time0: 100, index: 0, dt: [], texts: ['想'] },
    { type: 'chunk', time: 110, chunk: blockEnd(0, { type: 'reasoning', text: '想' }) }
  ], 2);
  assert.equal(previewOf(live).reasoningActive, false, '基线块结束应结束思考态');
  snapshotWith('att-base', [
    { type: 'reasoning-chunks', time0: 100, index: 0, dt: [], texts: ['想'] },
    { type: 'chunk', time: 110, chunk: blockStart(1, 'tool-call') }
  ], 2);
  assert.equal(previewOf(live).reasoningActive, false, '基线工具块开始应结束思考态');
  snapshotWith('att-base', [
    { type: 'reasoning-chunks', time0: 100, index: 0, dt: [], texts: ['想'] },
    { type: 'tool-call-chunks', time0: 110, index: 1, dt: [], id: 'call-1', name: 'x', args: ['{}'] }
  ], 2);
  assert.equal(previewOf(live).reasoningActive, false, '基线工具参数流应结束思考态');
  snapshotWith('att-base', [
    { type: 'reasoning-chunks', time0: 100, index: 0, dt: [], texts: ['想'] }
  ], 1);
  assert.equal(send(live, chunk('att-base', 1, 120, reasonDelta(1, '续'))), 'updated');
  ctx.clock.env.advance(32);
  assert.equal(previewOf(live).reasoningActive, true);
  assert.equal(previewOf(live).reasoning, '想续');
  assert.equal(send(live, chunk('att-base', 2, 121, textDelta(2, '答'))), 'updated');
  ctx.clock.env.advance(32);
  assert.equal(previewOf(live).reasoningActive, false);
  assert.equal(observed.at(-1).reasoningActive, false);
});

test('reasoningActive 在放弃、落盘、取消与换会话时归零', ctx => {
  const { live, observed } = setupLive(ctx);
  live.reset('session-A');
  send(live, start('att-1'));
  send(live, chunk('att-1', 0, 100, reasonDelta(0, '想')));
  assert.equal(previewOf(live).reasoningActive, true);
  assert.equal(send(live, endAbandoned('att-1', 1)), 'none');
  assert.equal(previewOf(live), undefined);
  assert.equal(observed.at(-1), undefined);
  assert.equal(live.view().active, false);
  send(live, start('att-2'));
  send(live, chunk('att-2', 0, 200, reasonDelta(0, '再想')));
  assert.equal(previewOf(live).reasoningActive, true);
  live.acceptDurable(messageEntry(9, [{ type: 'reasoning', text: '再想' }]));
  assert.equal(previewOf(live), undefined);
  assert.equal(observed.at(-1), undefined, '落盘撤销后不得残留思考态预览');
  send(live, endCommitted('att-2', 1, 9));
  send(live, start('att-3'));
  send(live, chunk('att-3', 0, 300, reasonDelta(0, '三想')));
  assert.equal(previewOf(live).reasoningActive, true);
  live.cancel();
  assert.equal(previewOf(live), undefined);
  send(live, start('att-4'));
  send(live, chunk('att-4', 0, 400, reasonDelta(0, '四想')));
  assert.equal(previewOf(live).reasoningActive, true);
  live.reset('session-B');
  assert.equal(previewOf(live), undefined);
  send(live, start('att-5'));
  send(live, chunk('att-5', 0, 500, textDelta(0, '五答')));
  assert.equal(previewOf(live).reasoningActive, false);
});

/* ───────────────────────── 执行与接线检查 ───────────────────────── */

async function runCases(liveSource, hubSource) {
  let passed = 0;
  const failures = [];
  for (const item of cases) {
    const clock = makeClock();
    try {
      await item.fn({ clock, liveSource, hubSource });
      passed += 1;
    } catch (error) {
      failures.push({ name: item.name, error });
    }
  }
  return { passed, failures };
}

function checkWiring(hubSource) {
  const problems = [];
  const passes = [];
  const need = (label, condition, hint) => {
    if (condition) passes.push(label);
    else problems.push(label + '：' + hint);
  };
  need('watchLiveAssistant 委托 watch', /watchLiveAssistant\s*\([\s\S]{0,200}\.watch\(\s*listener\s*\)/.test(hubSource), '未委托支持回放与退订的 watch');
  need('snapshot 应用 assistantStream 基线', /applySnapshot\(this\.selectedSessionId,\s*getRecord\(value,\s*'assistantStream'\)\)/.test(hubSource), '快照分支未应用 assistantStream');
  need('assistant-stream 帧进入 LiveAssistant', /liveAssistant\?\.acceptFrame\(inner\)/.test(hubSource), '未转发瞬态帧');
  need('落盘事件撤销预览', /liveAssistant\?\.applyDurable\(event\)/.test(hubSource), '未转发落盘事件');
  need('rebaseline 重置并重开 follow', /signal === 'rebaseline'[\s\S]{0,160}requestFollowResync/.test(hubSource), '未处理重基线');
  const streamAt = hubSource.indexOf("if (type === 'assistant-stream')");
  const frameAt = hubSource.indexOf('acceptFrame(inner)', streamAt);
  const branchEnd = frameAt >= 0 ? hubSource.indexOf('return;', frameAt) : -1;
  need('assistant-stream 逐块路径不触发全量 notify', frameAt > streamAt && branchEnd > frameAt && !/this\.notify\(\)/.test(hubSource.slice(frameAt, branchEnd)), '逐块帧直接 notify');
  const cancelBlock = methodBlock(hubSource, 'private cancelFollow(): void {');
  need('cancelFollow 清理助手流', /liveAssistant\?\.reset\(''\)/.test(cancelBlock), '取消 follow 未清理助手流');
  const selectBlock = methodBlock(hubSource, 'async selectSession(sessionId: string): Promise<void> {');
  need('selectSession 不在守卫前操作助手流', !/liveAssistant/.test(selectBlock), 'selectSession 仍直接 reset/setSession');
  const openBlock = methodBlock(hubSource, 'private async openFollowSession(sessionId: string, subagentAddress: FollowSubagentAddress | undefined): Promise<void> {');
  const guardAt = openBlock.indexOf('this.followCancel !== undefined');
  const resetAt = openBlock.indexOf('this.liveAssistant?.reset(sessionId)');
  need('openFollowSession 守卫后才重置助手流', guardAt >= 0 && resetAt > guardAt, '重置位置早于同会话守卫');
  const hostBlock = methodBlock(hubSource, 'bindMobileHost(id: string): void {');
  need('跨主机切换清理助手流', /liveAssistant\?\.reset\(''\)/.test(hostBlock), 'bindMobileHost 未清理助手流');
  return { passes, problems };
}

async function runSelfTest(liveSource, hubSource) {
  const good = await runCases(liveSource, hubSource);
  assert.equal(good.failures.length, 0, '真实源码用例失败：\n' + good.failures.map(f => f.name + ': ' + f.error.message).join('\n'));
  const mutations = [
    ['同会话早退前重置', HUB_FILE, source => source.replace(
      'await this.openFollowSession(sessionId, undefined);',
      'this.liveAssistant?.reset(sessionId);\n    await this.openFollowSession(sessionId, undefined);'
    )],
    ['逐 token 拼接视图', LIVE_FILE, source => source.replace(
      'if (this.timer < 0) {\n      this.timer = setTimeout',
      'this.currentView();\n    if (this.timer < 0) {\n      this.timer = setTimeout'
    )],
    ['跨主机不清理助手流', HUB_FILE, source => source.replace(
      'this.followEpoch++;\n    this.liveAssistant?.reset(\'\');\n    this.historyLoading = false;',
      'this.followEpoch++;\n    this.historyLoading = false;'
    )],
    ['仅状态变化不触发发布', LIVE_FILE, source => source.replace(
      'return changed || activeChanged;',
      'return changed;'
    )],
    ['block-start 不置位思考态', LIVE_FILE, source => source.replace(
      'const activeChanged: boolean = this.setReasoningActive(blockType === \'reasoning\');',
      'const activeChanged: boolean = false;'
    )],
    ['基线折叠忽略思考态', LIVE_FILE, source => source.replace(
      'if (text.length > 0) {\n      this.setReasoningActive(kind === \'reasoning\');\n    }',
      'if (text.length > 0) {\n    }'
    )],
    ['发射去重忽略思考态', LIVE_FILE, source => source.replace(
      '\n      && active === this.emittedReasoningActive;',
      ';'
    )]
  ];
  let caughtCount = 0;
  for (const [name, file, mutate] of mutations) {
    const mutated = mutate(file === HUB_FILE ? hubSource : liveSource);
    assert.notEqual(mutated, file === HUB_FILE ? hubSource : liveSource, '故障注入未命中：' + name);
    const result = file === LIVE_FILE
      ? await runCases(mutated, hubSource)
      : await runCases(liveSource, mutated);
    assert.ok(result.failures.length > 0, '故障注入未被捕获：' + name);
    caughtCount += 1;
  }
  console.log('[self-test] 通过：' + good.passed + '/' + cases.length + ' 个真实用例 + ' + caughtCount + ' 个源码故障注入均被捕获');
}

async function main() {
  const liveSource = readFileSync(join(ROOT, LIVE_FILE), 'utf8');
  const hubSource = readFileSync(join(ROOT, HUB_FILE), 'utf8');
  if (SELF_TEST) {
    await runSelfTest(liveSource, hubSource);
    return;
  }
  const wiring = checkWiring(hubSource);
  const result = await runCases(liveSource, hubSource);
  if (wiring.problems.length > 0) {
    console.error('[接线不通过]');
    for (const problem of wiring.problems) console.error('  - ' + problem);
  }
  if (result.failures.length > 0) {
    console.error('[真实源码回放不通过] 通过 ' + result.passed + '/' + cases.length);
    for (const failure of result.failures) console.error('  - ' + failure.name + '：' + (failure.error?.message || failure.error));
  }
  if (wiring.problems.length > 0 || result.failures.length > 0) {
    process.exitCode = 1;
    return;
  }
  console.log('[通过] 真实 LiveAssistant 与 SessionHub 方法回放 ' + result.passed + '/' + cases.length + '；接线检查 ' + wiring.passes.length + ' 项');
}

main().catch(error => {
  console.error('[' + (SELF_TEST ? 'self-test 失败' : '失败') + '] ' + (error?.message || error));
  process.exitCode = 1;
});
