#!/usr/bin/env node
/** Replay SessionHub history races without network, a device, or real session data. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';
import { SessionActivity, activitySource, compileActivity } from './lib/mobile-session-activity.mjs';

const read = file => readFileSync(new URL('../appstate/src/main/ets/' + file, import.meta.url), 'utf8');
const hub = read('store/SessionHub.ets');
const trajectory = read('model/Trajectory.ets');
function extract(source, pattern) {
  const match = source.match(pattern);
  assert.ok(match, 'missing source ' + pattern.source);
  return match[0];
}
function compile(source) {
  assert.match(source, /historyLoading\?: boolean;/);
  assert.match(source, /historyLoading: this\.historyLoading,/);
  const methods = ['selectSession', 'selectSubagent', 'openFollowSession', 'cancelFollow', 'bindMobileHost',
    'finishHistoryLoading', 'refreshTrajectoryByPage', 'acceptHistoryWindow', 'handleFollowFrame', 'requestFollowResync',
    'noteWorkflowTurnEnd', 'settleWorkflowItems',
    'reopenSelectedFollow', 'prefetchSessionOnPress', 'cancelPressPrefetch', 'dropPressPrefetch',
    'clearPressPrefetchTimer', 'isPressPrefetchExpired', 'startPressPrefetch', 'finishPressPrefetch',
    'takePressPrefetch'].map(name => extract(source,
    new RegExp('^  (?:private )?(?:async )?' + name + '\\([\\s\\S]*?^  \\}', 'm')));
  const helpers = ['projectHistory', 'historyWindowOf', 'historyWithPrefix', 'maxSeqOfRecords', 'appendOrMerge']
    .map(name => extract(source, new RegExp('^function ' + name + '\\([\\s\\S]*?^\\}', 'm')));
  helpers.push(extract(trajectory, /function indexOfItem\([\s\S]*?^\}/m));
  const constants = ['PAGE_FALLBACK_INTERVAL_MS', 'PAGE_MAX_MESSAGES', 'FOLLOW_MAX_MESSAGES',
    'PRESS_PREFETCH_DELAY_MS', 'PRESS_PREFETCH_TTL_MS', 'PRESS_PREFETCH_MIN_INTERVAL_MS']
    .map(name => extract(source, new RegExp('^const ' + name + ': number = \\d+;', 'm')));
  return stripTypeScriptTypes([...constants, ...helpers, 'class Hub {', ...methods, '}', 'new Hub()'].join('\n'));
}

function fixture(code, { cursor = 199, stream = true } = {}) {
  const timers = new Map(), pages = [], streams = [], notifications = [];
  let serial = 0;
  const field = (obj, key) => obj[key];
  const api = runInNewContext(code, {
    SessionActivity,
    setTimeout(fn, ms) { timers.set(++serial, { fn, ms }); return serial; },
    clearTimeout(id) { timers.delete(id); },
    getArray: field, getRecord: field, getString: field, getNumber: field, getBoolean: field,
    SESSION_FOLLOW_ENDPOINT: 'follow', argsFor: (_, args) => args, EVENT_TURN_END: 'turn/end',
    followSubagentAddress: (parentSessionId, childSessionId, mode) =>
      ({ kind: 'subagent', parentSessionId, childSessionId, mode }),
    sessionPageEndpoint: () => 'page', sessionPagePayload: (id, seq, max) => ({ id, seq, max }),
    projectSessionPage: value => value, projectWireRecords: row => row.items,
    mergeTrajectoryItem: (prior, next) => ({ ...prior, ...next }),
    isKnownEventType: () => true, mayChangeTurnState: () => false,
    mayChangeSessionTitle: () => false, mayChangeSubagentRoster: () => false
  });
  Object.assign(api, {
    activity: new SessionActivity(),
    selectedSessionId: '', selectedSubagentParentId: '', followEpoch: 0, followResyncs: 0,
    hostRevision: 0, mobileHostId: '', outboxList: [], parkedOutboxes: new Map(),
    trajectoryList: [], historyTimer: -1, historyPageRequest: 0, historyLoading: false,
    unaryReady: true, lastError: '', cursorOfSession: () => cursor,
    pressPrefetch: undefined, pressPrefetchTimer: -1, pressPrefetchGeneration: 0, pressPrefetchLastAt: -1000000,
    record() {}, stopRunWatch() {}, ensurePageFallback() {}, applySessionProjections() {},
    refreshFeedback() {}, refreshSessionScoped() {},
    notify() { notifications.push([api.selectedSessionId, api.historyLoading, api.trajectoryList.length]); },
    conn: {
      openStream(_, args, sink) {
        if (!stream) return undefined;
        streams.push({ args, sink });
        return () => {};
      },
      call(_, args) {
        const reply = Promise.withResolvers();
        pages.push({ ...reply, args });
        return reply.promise;
      }
    }
  });
  const tick = delay => {
    for (const [key, timer] of [...timers]) {
      if (timer.ms <= delay) {
        timers.delete(key);
        timer.fn();
      }
    }
  };
  return { api, streams, pages, notifications, timers, tick };
}

const record = (seq, body = 'live') => ({
  type: 'event', event: { seq, type: 'message' }, items: [{ id: 'item-' + seq, body }]
});
const page = records => ({ ok: true, value: { records } });
const snapshot = records => ({ type: 'snapshot', records });

async function verify(source) {
  const code = compile(source);
  for (const pageFirst of [true, false]) {
    const { api, notifications, pages, streams, timers } = fixture(code);
    const opening = api.selectSession('A');
    assert.deepEqual(notifications[0], ['A', true, 0], 'first synchronous notification');
    await opening;
    assert.equal(api.historyLoading, true, 'subscribe is not first history');
    assert.equal(pages[0].args.max, 200);
    assert.equal(streams[0].args.maxMessages, 60);
    const records = Array.from({ length: 200 }, (_, i) => record(i, 'page'));
    const live = snapshot(records.slice(-60).map(row => record(row.event.seq)));
    if (pageFirst) {
      pages[0].resolve(page(records));
      await nextTurn();
      assert.equal(api.historyLoading, false);
      streams[0].sink.onItem(live);
    } else {
      streams[0].sink.onItem(live);
      assert.equal(api.historyLoading, false);
      streams[0].sink.onItem(record(200, 'new event'));
      pages[0].resolve(page(records));
      await nextTurn();
      assert.equal(api.trajectoryList.at(-1).body, 'new event', 'late page dropped live event');
    }
    assert.equal(api.trajectoryList.length, pageFirst ? 200 : 201, 'preserve the longer history');
    assert.equal(api.trajectoryList[0].body, 'page');
    assert.equal(api.trajectoryList[199].body, 'live', 'live tail takes precedence');
    assert.equal(timers.size, 0);
    const saved = api.trajectoryList;
    await api.selectSession('A');
    assert.equal(streams.length, 1, 'do not reopen a live session');
    streams[0].sink.onEnd();
    await api.selectSession('A');
    assert.equal(api.trajectoryList, saved, 'reconnecting cleared visible rows');
    assert.equal(api.historyLoading, false);
    streams[0].sink.onEnd();
    streams[0].sink.onError('late', 'late');
    assert.ok(api.followCancel, 'old stream terminated new stream');
    assert.equal(api.lastError, '');
  }
  for (const changeHost of [false, true]) {
    const { api, streams, pages, notifications } = fixture(code);
    await api.selectSession('A');
    streams[0].sink.onItem(snapshot([record(1)]));
    if (changeHost) api.bindMobileHost('other');
    else await api.selectSession('B');
    assert.deepEqual(notifications.at(-1).slice(1), [!changeHost, 0]);
    await api.selectSession('A');
    pages[0].resolve(page([record(1, 'stale')]));
    streams[0].sink.onItem(snapshot([record(2)]));
    await nextTurn();
    assert.equal(api.historyLoading, true, 'old generation ended current loading');
    assert.equal(api.trajectoryList.length, 0);
    streams.at(-1).sink.onItem(snapshot([]));
    assert.equal(api.historyLoading, false, 'empty snapshot must finish loading');
  }
  {
    const { api, streams, pages } = fixture(code);
    await api.selectSession('A');
    const pending = api.refreshTrajectoryByPage();
    pages[1].resolve(page([record(1, 'fresh')]));
    await pending;
    pages[0].resolve(page([record(1, 'stale')]));
    await nextTurn();
    assert.equal(api.trajectoryList[0].body, 'fresh', 'earlier page won');
    streams[0].sink.onItem(snapshot([{ ...record(1), items: [{ id: 'tool', name: 'call' }, { id: 'tool', result: 'ok' }] }]));
    assert.equal(api.trajectoryList.length, 1);
    assert.equal(api.trajectoryList[0].name + ':' + api.trajectoryList[0].result, 'call:ok');
  }
  {
    const { api, streams, tick } = fixture(code, { cursor: -1 });
    await api.selectSubagent('parent', 'child', 'continuable');
    streams[0].sink.onItem(snapshot([record(1)]));
    streams[0].sink.onItem(record(3));
    assert.equal(api.selectedSessionId, 'child', 'resync cleared selection');
    tick(300);
    assert.equal(streams[1].args.address.parentSessionId, 'parent');
    assert.equal(api.trajectoryList.length, 1);
    streams[1].sink.onItem(record(4));
    await api.selectSession('other');
    tick(300);
    assert.equal(api.selectedSessionId, 'other');
    assert.equal(streams.length, 3);
    tick(10000);
    assert.equal(api.historyLoading, false, 'silent stream must time out');
  }
  for (const response of [page([]), { ok: false }, undefined]) {
    const { api, pages } = fixture(code, { stream: false });
    await api.selectSession('A');
    if (response) pages[0].resolve(response);
    else pages[0].reject(new Error('unavailable'));
    await nextTurn();
    assert.equal(api.historyLoading, false, 'empty or failed page must finish loading');
  }
  const { api, streams } = fixture(code, { cursor: -1 });
  await api.selectSession('A');
  streams[0].sink.onError('failure', 'failure');
  assert.equal(api.historyLoading, false);
}

function verifyActivity(Model) {
  const session = new Model();
  const first = {
    asOfSeq: 8, values: {
      sessionStats: { turns: 1, steps: 2, llmMs: 2124, decodeMs: 791, decodeTokens: 232 },
      agentPreset: 'standard', tokenUsage: { outputTokens: 232 },
      contextPressure: {projectedTokens:0,pressureTokens:850,contextWindow:1000},
      contextBreakdown: {systemTokens:32,toolsTokens:41,messageTokens:105},
      inbox: { 'next-turn': [], 'next-step': [] }
    }
  };
  session.snapshot(first);
  assert.equal(session.statsSteps, 2);
  assert.equal(session.agentPreset, 'standard');
  const put = (seq, key, val) => session.update({ seq, changes: [{ key, val }] });
  assert.deepEqual([session.contextUsed,session.contextCapacity,session.contextSystem,session.contextTools,session.contextMessages],
    [0,1000,32,41,105]);
  assert.equal(put(12,'contextPressure',{contextWindow:2000,pressureTokens:930}),true);
  assert.equal(put(11,'contextPressure',{contextWindow:1000,projectedTokens:510}),false);
  assert.equal(session.contextUsed,930);
  put(10,'contextBreakdown',{systemTokens:7,messageTokens:10});
  assert.equal(session.contextTools,-1);
  assert.equal(session.contextSystem,7);
  assert.equal(session.contextCapacity,2000);
  put(13,'contextPressure',{projectedTokens:-9,contextWindow:0});
  assert.equal(session.contextUsed,-1);
  assert.equal(session.contextCapacity,0);
  put(14,'contextPressure',{pressureTokens:23.3,contextWindow:2000});
  assert.equal(session.contextUsed,-1);
  put(15,'contextPressure',{projectedTokens:1210,pressureTokens:80,contextWindow:2500});
  assert.equal(session.contextUsed,1210);
  put(16,'contextPressure',{projectedTokens:20});
  assert.equal(session.contextCapacity,0);
  const message = { source: {kind:'user'}, id:'q1', content:[{type:'text',text:'second'}] };
  const context = { ...message, source: {kind:'context'}, id:'hidden' };
  put(11, 'inbox', {'next-turn':[message], 'next-step':[context]});
  assert.equal(session.queued.length, 1);
  assert.equal(session.queued[0].placement, 'queued');
  assert.equal(session.queued[0].text, 'second');
  put(12, 'inbox', {'next-turn':[], 'next-step':[message,context]});
  assert.equal(session.queued[0].placement, 'steering');
  put(13, 'inbox', {'next-step':[], 'next-turn':[]});
  assert.equal(session.queued.length, 0);
  assert.equal(put(12, 'inbox', {'next-turn':[message]}), false);
  session.update({seq:16,changes:[
    {key:'sessionStats',val:{turns:3,steps:7,ttftMs:5830,ttftSteps:7,decodeTokens:1096,decodeMs:3186}},
    {key:'tokenUsage',val:{uncachedInputTokens:16354,cacheReadTokens:94976,outputTokens:1096}}
  ]});
  session.snapshot(first);
  assert.equal(session.statsTurns, 3);
  assert.equal(session.statsSteps, 7);
  assert.equal(session.tokensOutput, 1096);
  assert.equal(session.tokensCacheRead, 94976);
  assert.equal(put(17, 'title', 'unrelated'), false);
  const event = (seq, type, data = {}) => ({type,seq,data:{turn:1,step:1,...data}});
  const usage = {inputTokens:4,outputTokens:6,cacheReadTokens:2,cacheWriteTokens:1,reasoningTokens:3};
  const history = [
    event(1,'turn/start'),event(2,'step/start'),event(3,'assistant/message',{usage}),
    event(4,'tool/call'),event(5,'tool/result'),event(6,'step/end'),
    event(7,'step/start',{step:2}),event(8,'assistant/message',{step:2,usage:{inputTokens:6,outputTokens:1,totalTokens:8}}),
    event(9,'step/end',{step:2}),event(10,'turn/end',{reason:{kind:'completed'}})
  ];
  const records = arr => arr.map(event => ({type:'event',event}));
  session.history(records(history.slice(0,8)), true);
  session.history(records(history.slice(2)), false);
  assert.equal(session.replyTokens.size,0);
  for(const e of history.slice(8)) session.event(e);
  assert.equal(session.replyTokens.get('ev-8'),21);
  assert.equal(session.replyTokens.size,1);
  const replay = new Model();
  assert.equal(replay.statsTurns,0);
  assert.equal(replay.agentPreset,'');
  replay.history(records(history),false);
  assert.equal(replay.replyTokens.get('ev-8'),21);
  const stream = [{type:'chunk',chunk:{type:'usage',usage}}];
  const waiting = new Model();
  const delayed = event(10, 'llm/retry', {retryId:'a',delayMs:7600});
  waiting.event(delayed);
  assert.equal(waiting.activeRetrySeq,10);
  const due = waiting.retryDeadline;
  assert.ok(due>0);
  waiting.history(records([event(9,'step/end'), delayed]),false);
  assert.equal(waiting.retryDeadline,due);
  waiting.event(event(11,'llm/retry-started'));
  assert.equal(waiting.activeRetrySeq,10);
  waiting.event(event(12,'step/end'));
  assert.equal(waiting.activeRetrySeq,0);
  waiting.history(records([delayed]),false);
  assert.equal(waiting.activeRetrySeq,0,'older history must not reactivate a closed retry');
  waiting.history(records([event(20,'llm/retry',{retryId:'b', delayMs:2}),event(21,'turn/end')]),true);
  assert.equal(waiting.activeRetrySeq,0);
  const retry = [event(1,'turn/start'),event(2,'step/start'),event(3,'assistant/attempt',{stream}),
    event(4,'llm/retry'),event(5,'llm/retry-started'),event(6,'assistant/message',{usage}),
    event(7,'step/end'),event(8,'turn/end',{reason:{kind:'completed'}})];
  replay.history(records(retry),false);
  assert.equal(replay.replyTokens.get('ev-6'),26);
  for (const partial of [history.slice(1), history.slice(0,-1), history.filter(e=>e.seq!==4),
    history.map(e=>e.seq===3?event(3,'assistant/message',{usage:{...usage,totalTokens:99}}):e),
    history.map(e=>e.seq===10?event(10,'turn/end',{reason:{kind:'interrupted'}}):e)]) {
    const empty = new Model();
    empty.history(records(partial),true);
    assert.equal(empty.replyTokens.size,0);
  }
}
function verifyLiveControl(source) {
  const methods = ['openControlStream', 'cancelControl'].map(name => extract(source,
    new RegExp('^  private ' + name + '\\([\\s\\S]*?^  \\}', 'm')));
  const controls = [];
  const state = runInNewContext(stripTypeScriptTypes(['class Hub {', ...methods, '}', 'new Hub()'].join('\n')), {
    SESSION_CONTROL_ENDPOINT: 'control', argsFor: () => ({}),
    ControlFrameType: { BASELINE: 'baseline', QUEUE: 'queue', JOBS: 'jobs', PROJECTION: 'projection' },
    PROJECTION_INBOX: 'inbox', getRecord: (v, key) => v?.[key],
    readControlFrame: raw => ({ ...raw, baseline: raw.value }),
    jobsOf: () => [], queuedItemsOf: (obj, key) => obj?.[key] ?? [], projectQueuedItems: rows => rows
  });
  Object.assign(state, {
    hostRevision: 1, controlEpoch: 0, controlRetryTimer: -1, selectedSessionId: 'A',
    activity: new SessionActivity(), record() {}, notify() {}, noteUnknown() {},
    conn: { openStream(_, args, sink) { controls.push(sink); return () => {}; } }
  });
  state.openControlStream();
  const emit = (sink, sessionId, seq, turns) => sink.onItem({
    type: 'projection', sessionId, seq, changes: [{key:'sessionStats',val:{turns}}]
  });
  controls[0].onItem({ type:'baseline', value: {projections: {
    A: {asOfSeq:1, values:{sessionStats:{turns:3},agentPreset:'standard'}},
    B: {asOfSeq:1, values:{sessionStats:{turns:9}}}
  }}});
  assert.equal(state.activity.statsTurns, 3);
  emit(controls[0], 'B', 20, 4);
  assert.equal(state.activity.statsTurns, 3, 'foreign session');
  emit(controls[0], 'A', 2, 5);
  assert.equal(state.activity.statsTurns, 5, 'live projection');
  const pressure=(sessionId,seq,used)=>controls[0].onItem({type:'projection',sessionId,seq,
    changes:[{key:'contextPressure',val:{projectedTokens:used,contextWindow:1000}}]});
  pressure('A',3,75);
  pressure('B',8,900);
  assert.equal(state.activity.contextUsed,75);
  assert.equal(new SessionActivity().contextCapacity,0);
  state.openControlStream();
  controls[1].onItem({type:'baseline',value:{queues:{A:[{id:'old'}]}}});
  assert.equal(state.activity.queued[0].id, 'old');
  controls[1].onItem({type:'queue',sessionId:'A',items:[]});
  assert.equal(state.activity.queued.length,0);
  emit(controls[0], 'A', 10, 7);
  assert.equal(state.activity.statsTurns,5,'late stream');
  state.hostRevision++;
  emit(controls[1], 'A', 12, 9);
  assert.equal(state.activity.statsTurns,5,'late host');
}

verifyLiveControl(hub);

function verifyMeter() {
  const file=name=>readFileSync(new URL('../phone/src/main/ets/mobile/'+name+'.ets',import.meta.url),'utf8');
  const shell=file('MobileShell');
  const methods=['contextAvailable','contextMeterVisible','contextPercent'].map(name=>extract(shell,
    new RegExp('^  private '+name+'\\([\\s\\S]*?^  \\}', 'm')));
  const ui=runInNewContext(stripTypeScriptTypes(['class Test {',...methods,'}','new Test()'].join('\n')));
  const snap={connected:true,selectedSessionId:'A',contextUsed:16049,contextCapacity:1000000};
  Object.assign(ui,{snap,detailAtBottom:true,shellWidth:390});
  assert.ok(ui.contextMeterVisible());
  assert.equal(ui.contextPercent(),2);
  snap.contextUsed=1800000;
  assert.equal(ui.contextPercent(),100);
  snap.contextUsed=0;
  assert.equal(ui.contextPercent(),0);
  assert.ok(ui.contextMeterVisible());
  for(const change of [{running:true},{connected:false},{subagentParentId:'other'},{contextCapacity:0},{contextUsed:-1}]) {
    ui.snap={...snap,...change};
    assert.equal(ui.contextMeterVisible(),false);
  }
  ui.snap=snap;
  ui.shellWidth=320;
  assert.equal(ui.contextMeterVisible(),false);
  const card=file('MobileReplyUsage');
  assert.match(card,/this\.system < 0 \|\| this\.tools < 0 \|\| this\.messages < 0/);
  assert.ok(shell.includes("this.contextMeterVisible() ? 'calc(100% - 171vp)'"));
}
verifyMeter();
verifyActivity(SessionActivity);

await verify(hub);
if (process.argv.includes('--self-test')) {
  assert.throws(() => verifyLiveControl(hub.replace('frame.sessionId === this.selectedSessionId && frame.sessionId.length', 'frame.sessionId.length')), /foreign session/);
  assert.throws(() => verifyLiveControl(hub.replace('this.activity.update(value)', 'false')), /live projection/);
  for (const [before, after] of [
    ['seq <= (this.revisions.get(key) ?? -1)', 'false'],
    ["!== 'user'", "=== 'blocked'"],
    ["projected === undefined || projected === null","!projected"],
    ["this.contextCapacity = Math.max(0, contextCount(value, 'contextWindow'))","this.contextCapacity = 1"],
    ['this.sum += total;', 'this.sum = total;'],
    ['seq !== this.lastSeq + 1', 'false'],
    ["=== 'completed'", "!== 'missing'"]
  ]) {
    const mutated = compileActivity(activitySource.replace(before, after));
    assert.throws(() => verifyActivity(mutated.SessionActivity), {code:'ERR_ASSERTION'}, 'missing: '+before);
  }
  await assert.rejects(verify(hub.replace('this.historyLoading = true;', 'this.historyLoading = false;')),
    /first synchronous notification/);
  await assert.rejects(verify(hub.replace('historyWithPrefix(this.trajectoryList, items)', 'items')),
    /preserve the longer history/);
  await assert.rejects(verify(hub.replace('epoch !== this.followEpoch || request !== this.historyPageRequest || ', '')),
    /old generation ended current loading/);
}
console.log('PASS history loading, page/follow ordering, reconnect and stale responses');
