#!/usr/bin/env node
/** 在隔离 VM 内回放目标、计划与命令回执。不会连接 Host、创建真实目标或发送提示词。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const hub = read('appstate/src/main/ets/store/SessionHub.ets');
const activity = read('appstate/src/main/ets/model/SessionActivity.ets');
const json = read('connection/src/main/ets/protocol/JsonValue.ets');
const wire = read('appstate/src/main/ets/model/Wire.ets');
const aliases = read('dshcompat/src/main/ets/Aliases.ets');
const registry = read('dshcompat/src/main/ets/Endpoints.ets');
const events = read('dshcompat/src/main/ets/RemoteEvents.ets');

function body(source, name, method = false) {
  const prefix = method ? '^  (?:private )?(?:async )?' : 'function ';
  const found = source.match(new RegExp(prefix + name + '\\([\\s\\S]*?^' + (method ? '  ' : '') + '\\}', 'm'));
  assert.ok(found, '缺少方法 ' + name);
  return found[0];
}

function compile(service, model) {
  const constants = [
    ...aliases.match(/^export const (?:GOALS_\w+|COMMANDS_EXECUTE)_ENDPOINT:.*$/gm),
    ...events.match(/^export const (?:PROJECTION_\w+|EVENT_(?:SETTINGS_DOCUMENT_UPDATED|CREDENTIALS_REFERENCE_UPDATED|COMMANDS_CHANGE|PERMISSION_CATALOG_CHANGED|GOAL_ACTIVATION_CHANGED|SCHEDULE_CHANGED)):.*$/gm)
  ];
  const text = [
    ...constants, json, model.replace(/^import .*;$/gm, ''),
    ...['commandsExecutePayload', 'commandsExecuteEndpoint', 'filePart'].map(n => body(wire, n)),
    ...['notice', 'noticeWith', 'firstStringOf', 'goalTextFromReply'].map(n => body(service, n)),
    'class Hub {',
    ...['handleConnectionState', 'confirmGoalActivation', 'refreshGoal', 'writeGoal', 'createGoal', 'editGoal', 'pauseGoal', 'resumeGoal', 'clearGoal',
      'watchScheduleChanges', 'handleForwardedEvent', 'executeCommand', 'consumeSubmittedFiles'].map(n => body(service, n, true)),
    '}', '({SessionActivity, Hub})'
  ].join('\n').replaceAll('export ', '');
  return runInNewContext(stripTypeScriptTypes(text), {
    ConnectionState:{CONNECTED:'connected'}, isSessionListEvent: () => false, RemoteEventFrameType: { EMIT: 'emit' },
    friendlyFailure: (code, message) => message || code,
    argsFor: (endpoint, input) => {
      const pos = registry.indexOf('#' + endpoint + "'");
      assert.ok(pos >= 0 && registry.slice(pos, pos + 180).includes('shape: ArgsShape.NAMED'), endpoint);
      return input;
    }
  });
}

const goal = (revision, phase = 'active', activation = 'armed') => ({
  id: 'g', revision, phase, activation, objective: '任务' + revision, maxGoalRounds: 9, roundsStarted: 2
});
const copy = value => JSON.parse(JSON.stringify(value));
const ok = value => ({ ok: true, value });
function fixture(classes) {
  const calls = [], replies = [];
  const api = Object.assign(new classes.Hub(), {
    scheduleListeners:new Set(),
    activity: new classes.SessionActivity(), controlReady: true, unaryReady: true, hostRevision: 1,
    goalConnection: 0, goalNote: '',
    selectedSessionId: 'A', mobileHostId: 'local', attachmentList: [], attachmentRevision: 0,
    parkedAttachments: new Map(), record() {}, notify() {},
    conn: { async call(endpoint, args) {
      calls.push([endpoint, copy(args)]);
      assert.ok(replies.length > 0, '意外的 RPC ' + endpoint);
      return replies.shift();
    } }
  });
  return { api, calls, replies };
}

function verifyAutomaticSources(service) {
  const branch = service.match(/  item\.internal = !isConversationVisibleEvent\(eventType\);[\s\S]*?(?=\n  if \(shape === undefined\))/)?.[0];
  assert.ok(branch, 'missing structured notice filter');
  const code = "const Speaker = { USER: 'user' }; " + body(events, 'isUserAuthoredEvent') +
    " (source) => { const item = { speaker:'user', body:'<goal_round>demo' };" +
    "const eventType = 'user/message', data = { source }; " + branch + " return item.internal; }";
  const hidden = runInNewContext(stripTypeScriptTypes(code), {
    isConversationVisibleEvent: () => true, getRecord: (v, k) => v?.[k], getString: (v, k) => v?.[k], getNumber: (v, k) => v?.[k],
  });
  for (const kind of ['runtime-context','skill-catalog','time-context','compact-basic','ptc-mode','agent-instructions','plugin:legacy']) {
    assert.equal(hidden({kind}),true,'迁移上下文不属于真人气泡 ' + kind);
  }
  assert.equal(hidden({ kind: 'goal', goalId: 'g', round: 1 }), true);
  assert.equal(hidden({ kind: 'goal', round: 1 }), false);
  assert.equal(hidden({ kind: 'user' }), false, 'literal user tags must survive');
  assert.equal(hidden({ kind: 'user', form: 'instructions' }), false, '手写 XML 与用户输入不得按文本过滤');
  assert.equal(hidden({ kind: 'skill-invocation', name: 'ohos-document-view', form: 'instructions' }), true);
  assert.equal(hidden({ kind: 'skill-invocation' }), true);
  assert.equal(hidden(undefined), false);
  for (const kind of ['plan-mode', 'tool-goal']) {
    assert.equal(hidden({ kind, form: 'notice' }), true);
    assert.equal(hidden({ kind }), false);
  }
}

async function verify(service, model) {
  verifyAutomaticSources(service);
  const classes = compile(service, model);
  // Reconnect to a restarted host with identical durable state but a new local activation.
  for (const [before,after] of [['armed','disarmed'],['disarmed','armed']]) {
    const {api,calls,replies}=fixture(classes);
    const owner=api.activity;
    let treeResumes=0;
    api.fileBrowser={scope:api.selectedSessionId,resumeDirectoryWatches(){treeResumes++;}};
    owner.setGoal(goal(7,'active',before));
    let reopened=0;
    Object.assign(api,{clearGrace(){},refreshSessions(){},reopenSelectedFollow(){reopened++;},
      notify(){api.confirmGoalActivation();}});
    replies.push(ok(goal(7,'active',after)));
    api.handleConnectionState('connected','');
    assert.equal(owner.goalActivation,'');
    assert.equal(reopened,1);
    assert.equal(treeResumes,1);
    api.fileBrowser.scope='different';
    await new Promise(setImmediate);
    assert.equal(owner.goalActivation,after);
    assert.equal(calls.length,1);
    owner.setGoal(goal(8,'paused','disarmed'));
    api.handleConnectionState('connected','');
    assert.equal(treeResumes,1);
    await new Promise(setImmediate);
    assert.equal(calls.length,1);
  }
  // Handshake CONNECTED arrives before unaryReady: clear old process activation immediately,
  // then confirm once after activation; repeated notify must coalesce.
  {
    const { api, calls, replies } = fixture(classes);
    const owner = api.activity;
    owner.setGoal(goal(7, 'active', 'armed'));
    let reopened = 0;
    Object.assign(api, {
      clearGrace() {}, refreshSessions() {}, reopenSelectedFollow() { reopened++; },
      notify() { api.confirmGoalActivation(); }
    });
    api.unaryReady = false;
    api.handleConnectionState('connected', '');
    assert.equal(owner.goalActivation, '', '握手 CONNECTED 必须先清除旧进程激活');
    assert.equal(owner.goalActivationNeeded, true);
    assert.equal(reopened, 1);
    assert.equal(calls.length, 0, '握手阶段不读取 goals/get');
    api.notify();
    api.notify();
    assert.equal(calls.length, 0);
    assert.equal(owner.goalActivationNeeded, true, '激活前不得消费待确认标记');
    api.unaryReady = true;
    replies.push(ok(goal(7, 'active', 'disarmed')));
    api.notify();
    api.notify();
    assert.equal(calls.length, 1, '激活后合并为一次确认读取');
    await new Promise(setImmediate);
    assert.equal(owner.goalActivation, 'disarmed');
    assert.equal(owner.goalActivationNeeded, false);
    assert.equal(calls.length, 1);
  }
  // Confirmation failure must stop automatic retries but still allow manual refresh.
  {
    const { api, calls, replies } = fixture(classes);
    const owner = api.activity;
    owner.setGoal(goal(7, 'active', 'armed'));
    Object.assign(api, { clearGrace() {}, refreshSessions() {}, reopenSelectedFollow() {},
      notify() { api.confirmGoalActivation(); } });
    api.unaryReady = false;
    api.handleConnectionState('connected', '');
    api.unaryReady = true;
    replies.push({ ok: false, error: { code: 'carrier/timeout', message: '读取超时' } });
    api.notify();
    assert.equal(calls.length, 1);
    await new Promise(setImmediate);
    assert.equal(owner.goalActivation, '');
    assert.equal(owner.goalActivationNeeded, false);
    api.notify();
    api.notify();
    await Promise.resolve();
    assert.equal(calls.length, 1, '确认失败后不得自动循环重读');
    assert.match(api.goalNote, /目标读取失败/);
    replies.push(ok(goal(7, 'active', 'armed')));
    const manual = api.refreshGoal();
    assert.equal(calls.length, 2, '手动刷新仍可重试');
    await manual;
    assert.equal(owner.goalActivation, 'armed');
    assert.equal(owner.goalActivationNeeded, false);
    assert.equal(api.goalNote, '');
  }
  // Replies from a previous connection must not overwrite the new connection.
  for (const stale of [ok(goal(7, 'active', 'armed')),
    { ok: false, error: { code: 'carrier/timeout', message: '旧连接超时' } }]) {
    const { api, calls, replies } = fixture(classes);
    const owner = api.activity;
    owner.setGoal(goal(7, 'active', 'armed'));
    Object.assign(api, { clearGrace() {}, refreshSessions() {}, reopenSelectedFollow() {},
      notify() { api.confirmGoalActivation(); } });
    api.unaryReady = true;
    const oldRead = Promise.withResolvers();
    replies.push(oldRead.promise);
    const old = api.refreshGoal();
    assert.equal(calls.length, 1);
    api.unaryReady = false;
    api.handleConnectionState('connected', '');
    assert.equal(owner.goalActivation, '');
    assert.equal(owner.goalActivationNeeded, true);
    assert.equal(calls.length, 1, '握手中旧回包先到也不发起读取');
    oldRead.resolve(stale);
    await old;
    assert.equal(owner.goalActivation, '', '旧连接回包不能覆盖新连接激活态');
    assert.equal(api.goalNote, '', '旧连接失败也不能覆盖新连接提示');
    assert.equal(owner.goalActivationNeeded, true);
    api.unaryReady = true;
    const fresh = Promise.withResolvers();
    replies.push(fresh.promise);
    api.notify();
    assert.equal(calls.length, 2, '激活后发起新连接的确认读取');
    fresh.resolve(ok(goal(7, 'active', 'disarmed')));
    await new Promise(setImmediate);
    assert.equal(owner.goalActivation, 'disarmed');
    assert.equal(api.goalNote, '');
    assert.equal(calls.length, 2);
  }
  // Write reply from the old connection must not overwrite the new connection.
  {
    const { api, calls, replies } = fixture(classes);
    const owner = api.activity;
    owner.setGoal(goal(5, 'active', 'armed'));
    Object.assign(api, { clearGrace() {}, refreshSessions() {}, reopenSelectedFollow() {},
      notify() { api.confirmGoalActivation(); } });
    const edit = Promise.withResolvers();
    replies.push(edit.promise);
    const writing = api.editGoal('新目标', 'g', 5, 9);
    assert.equal(calls.length, 1);
    api.unaryReady = false;
    api.handleConnectionState('connected', '');
    assert.equal(owner.goalActivation, '', '重连并发写时先清除旧激活');
    assert.equal(owner.goalActivationNeeded, true);
    assert.equal(calls.length, 1, '写入在途时确认读取延后');
    edit.resolve(ok(goal(6, 'active', 'armed')));
    assert.notEqual((await writing).code, 'goal.edited', '旧连接的写入回执不得当作成功覆盖新连接');
    assert.equal(owner.goalRevision, 5, '旧写回包不能覆盖新连接目标');
    assert.equal(owner.goalText, '任务5');
    assert.equal(owner.goalActivation, '');
    assert.equal(owner.goalActivationNeeded, true);
    assert.equal(calls.length, 1);
    api.unaryReady = true;
    const confirm = Promise.withResolvers();
    replies.push(confirm.promise);
    api.notify();
    assert.equal(calls.length, 2, '写结束后补一次新连接确认');
    confirm.resolve(ok(goal(6, 'active', 'disarmed')));
    await new Promise(setImmediate);
    assert.equal(owner.goalRevision, 6);
    assert.equal(owner.goalText, '任务6');
    assert.equal(owner.goalActivation, 'disarmed');
    assert.equal(owner.goalActivationNeeded, false);
    assert.equal(calls.length, 2);
  }
  // Reopening can project an older revision than the current goals/get reply.
  for (const phase of ['paused','blocked','complete','active']) {
    const { api, calls, replies } = fixture(classes);
    const a = api.activity;
    a.setGoal({ goal: goal(7), roundsStarted: 2 });
    api.notify = () => api.confirmGoalActivation();
    replies.push(ok(goal(8, phase, 'disarmed')));
    api.notify();
    await new Promise(setImmediate);
    assert.equal(a.goalRevision, 8, '确认激活时应接纳同一目标更新的完整状态');
    assert.equal(a.goalPhase, phase);
    assert.equal(a.goalText, phase === 'complete' ? '' : '任务8');
    assert.equal(a.goalActivation,'disarmed');
    assert.equal(calls.length,1);
  }
  for (const value of [null, {...goal(9),id:'other'}, goal(6), {...goal(9),objective:''},
    {...goal(9),activation:'invalid'}, {...goal(9),roundsStarted:10}, {...goal(9),goal:goal(12)},
    {...goal(9),maxGoalRounds:0}, {...goal(9),maxGoalRounds:1.5}, {...goal(9),maxGoalRounds:-1}]) {
    const { api, replies } = fixture(classes);
    const a = api.activity;
    a.setGoal({goal:goal(7),roundsStarted:2});
    replies.push(ok(value));
    await api.refreshGoal(true);
    assert.deepEqual([a.goalId,a.goalRevision,a.goalText,a.goalActivation],['g',7,'任务7','']);
  }
  for (const race of ['other','clear','event','newer']) {
    const { api, replies } = fixture(classes);
    const a = api.activity;
    a.setGoal({goal:goal(7),roundsStarted:2});
    const reply = Promise.withResolvers();
    replies.push(reply.promise);
    const req = api.refreshGoal(true);
    if (race==='other') { api.selectedSessionId='B'; api.activity=new classes.SessionActivity(); }
    if (race==='clear') a.setGoal(null);
    if (race==='event') a.setGoalActivation(goal(7,'active','armed'));
    if (race==='newer') a.setGoal(goal(10));
    reply.resolve(ok(goal(8,'paused','disarmed')));
    await req;
    assert.notEqual(a.goalPhase,'paused',race);
    assert.notEqual(api.activity.goalPhase,'paused',race);
  }
  {
    const { api, calls, replies } = fixture(classes);
    const a = api.activity;
    api.notify = () => api.confirmGoalActivation();
    const project = revision => {
      const { activation, ...snapshot } = goal(revision);
      a.setGoal({ goal: snapshot, roundsStarted: 4 });
      api.notify();
    };
    a.setGoal(goal(1));
    project(1);
    assert.equal(a.goalActivation, 'armed');
    assert.equal(calls.length, 0);
    const first = Promise.withResolvers();
    replies.push(first.promise);
    project(2);
    assert.equal(a.goalActivation, '', '同阶段新版不得继承旧版本激活状态');
    project(2);
    assert.equal(calls.length, 1, '同版本投影只读一次');
    a.setGoalActivation(goal(2, 'active', 'disarmed'));
    first.resolve(ok(goal(2)));
    await new Promise(setImmediate);
    assert.equal(a.goalActivation, 'disarmed', '激活事件先于确认回包到达');
    replies.push(ok(goal(2)));
    project(3);
    await new Promise(setImmediate);
    assert.equal(a.goalActivation, '');
    assert.equal(a.goalRevision, 3);
    replies.push(ok(goal(4)));
    project(4);
    await new Promise(setImmediate);
    assert.equal(a.goalActivation, 'armed');
    assert.equal(a.goalRoundsStarted, 4);
    replies.push({ ok: false, error: { code: 'failed' } });
    project(5);
    await new Promise(setImmediate);
    assert.equal(calls.length, 4, '读取失败不重复触发');
    assert.equal(a.goalActivation, '');
    const edit = Promise.withResolvers();
    replies.push(edit.promise, ok(goal(6, 'active', 'disarmed')));
    const writing = api.editGoal('新目标', 'g', 5, 9);
    project(6);
    assert.equal(calls.at(-1)[0], 'goals/edit');
    edit.resolve(ok(goal(6)));
    await writing;
    await new Promise(setImmediate);
    assert.equal(a.goalActivation, 'disarmed', '写入期间先到的投影在回执后确认');
    const cleared = Promise.withResolvers();
    replies.push(cleared.promise);
    project(7);
    a.setGoal(null);
    cleared.resolve(ok(goal(7)));
    await new Promise(setImmediate);
    assert.equal(a.goalId, '');
    assert.equal(a.goalActivation, '');
  }
  const { api, calls, replies } = fixture(classes);
  const state = api.activity;
  // 与 control 和 follow 相同，按投影键各自维护 seq。
  const update = (seq, key, val) => state.update({ seq, changes: [{ key, val }] });
  state.snapshot({ asOfSeq: 1, values: { plan: { active: false, pending: false }, goal: null } });
  for (const [index, [active, pending]] of [[false, true], [true, false], [true, true], [false, false]].entries()) {
    assert.ok(update(index + 2, 'plan', { active, pending }));
    assert.deepEqual([state.planActive, state.planPending], [active, pending]);
  }
  assert.equal(update(4, 'plan', { active: true, pending: true }), false);
  assert.equal(update(6, 'plan', { pending: true }), false);
  assert.ok(update(2, 'goal', { goal: goal(1), roundsStarted: 2 }));
  assert.equal(state.goalText, '任务1');
  assert.equal(state.goalRoundsStarted, 2);
  assert.equal(state.goalMaxRounds, 9);
  const delayed = Promise.withResolvers();
  replies.push(delayed.promise);
  const waiting = api.refreshGoal();
  update(3, 'goal', { goal: { ...goal(2, 'blocked'), blockedReason: { code: 'model-reported', message: '额度不足' } } });
  delayed.resolve(ok(goal(1)));
  await waiting;
  assert.equal(state.goalBlockedReason, '额度不足');
  assert.equal(state.goalBlockedCode, 'model-reported');
  assert.equal(state.goalRevision, 2);
  assert.equal(update(2, 'goal', null), false);
  assert.equal(state.goalPhase, 'blocked');
  update(4, 'goal', { goal: goal(3, 'complete') });
  assert.equal(state.goalBlockedCode, '');
  assert.equal(state.goalBlockedReason, '');
  assert.equal(state.goalText, '');
  assert.ok(update(5, 'goal', null));
  assert.equal(state.goalId, '');
  replies.push(ok(undefined));
  await api.refreshGoal();
  assert.equal(api.goalNote, '', '无目标是合法空态');

  replies.push(ok({ ref: { id: 'g', revision: 1 } }));
  assert.equal((await api.createGoal('  目标  ', 1)).code, 'goal.created');
  assert.deepEqual(calls.at(-1), ['goals/create', { agentId: 'A', request: { objective: '目标', maxGoalRounds: 1 } }]);
  assert.equal(state.goalText, '目标');
  const before = calls.length;
  assert.equal((await api.editGoal('修改', 'g', 7)).code, 'goal.stale');
  for (const n of [-1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal((await api.editGoal('修改', 'g', 1, n)).code, 'goal.invalid-limit');
  }
  assert.equal(calls.length, before);
  replies.push(ok(goal(2)));
  assert.equal((await api.editGoal('任务2', 'g', 1, 9)).code, 'goal.edited');
  assert.deepEqual(calls.at(-1), ['goals/edit', {
    agentId: 'A', ref: { id: 'g', revision: 1 }, request: { objective: '任务2', maxGoalRounds: 9 }
  }]);
  assert.equal((await api.editGoal('修改', 'g', 2, 1)).code, 'goal.invalid-limit');
  replies.push(ok(goal(3)));
  await api.editGoal('任务3', 'g', 2);
  assert.deepEqual(calls.at(-1)[1].request, { objective: '任务3' });
  for (const [method, operation, code, value] of [
    ['pauseGoal', 'pause', 'goal.paused', goal(4, 'paused', 'disarmed')],
    ['resumeGoal', 'resume', 'goal.resumed', goal(5)],
    ['clearGoal', 'clear', 'goal.cleared', { id: 'g', revision: 6 }]
  ]) {
    const revision = state.goalRevision;
    replies.push(ok(value));
    assert.equal((await api[method]('g', revision)).code, code);
    assert.deepEqual(calls.at(-1), ['goals/' + operation, { agentId: 'A', ref: { id: 'g', revision } }]);
    assert.equal(state.goalPhase, value.phase ?? '');
  }

  const late = Promise.withResolvers();
  replies.push(late.promise);
  const creating = api.createGoal('不可重复');
  assert.equal((await api.createGoal('不可重复')).code, 'goal.busy');
  assert.deepEqual(calls.at(-1)[1].request, { objective: '不可重复' });
  // 会话 A → B → A：仅判断会话 id 无法隔离旧世代。
  api.activity = new classes.SessionActivity();
  late.resolve(ok({ ref: { id: 'old', revision: 1 } }));
  assert.equal((await creating).code, 'goal.needs-session');
  assert.equal(api.activity.goalId, '');

  const racing = Promise.withResolvers();
  replies.push(racing.promise);
  const oldCreate = api.createGoal('已被其他端清空');
  api.activity.update({ seq: 10, changes: [{ key: 'goal', val: { goal: goal(1) } }] });
  api.activity.update({ seq: 11, changes: [{ key: 'goal', val: null }] });
  racing.resolve(ok({ ref: { id: 'g', revision: 1 } }));
  await oldCreate;
  assert.equal(api.activity.goalId, '', '迟到的创建回执不能复活已清空的目标');
  replies.push(ok(undefined), ok(undefined));
  assert.equal((await api.createGoal('空回执')).code, 'goal.failed');
  assert.equal(api.activity.goalId, '');
  replies.push(ok({ ref: { id: 'g', revision: 0 } }), ok(undefined));
  assert.equal((await api.createGoal('错误版本')).code, 'goal.failed');
  assert.equal(api.activity.goalId, '');

  replies.push(ok(goal(8)));
  await api.refreshGoal();
  const read = Promise.withResolvers();
  replies.push(read.promise);
  const pending = api.refreshGoal();
  let refreshes = 0;
  const off = api.watchScheduleChanges(() => { refreshes++; });
  api.handleForwardedEvent({type:'emit',event:'schedule/changed'});
  assert.equal(refreshes,1);
  off();
  api.handleForwardedEvent({type:'emit',event:'schedule/changed'});
  assert.equal(refreshes,1,'unmounted panel must not refresh');
  api.handleForwardedEvent({ type: 'emit', event: 'goal/activation-changed',
    args: [{ sessionId: 'A', goal: { id: 'g', revision: 8, activation: 'disarmed' } }] });
  read.resolve(ok(goal(8)));
  await pending;
  assert.equal(api.activity.goalActivation, 'disarmed', '晚到读取不能覆盖激活事件');
  replies.push({ ok: false, error: { code: 'goal.stale', message: '已过期' } }, ok(goal(9)));
  assert.equal((await api.pauseGoal('g', 8)).code, 'goal.failed');
  assert.deepEqual(calls.slice(-2).map(c => c[0]), ['goals/pause', 'goals/get'], '冲突只回读，不自动重放动作');
  await Promise.resolve();
  assert.equal(api.activity.goalRevision, 9);

  const file = { receiptId: 'one' }, added = { receiptId: 'two' };
  api.attachmentList = [file];
  replies.push(ok(undefined), ok({ result: { kind: 'error', text: '命令被拒' } }));
  assert.notEqual((await api.executeCommand('/plan')).code, 'command.executed');
  assert.equal((await api.executeCommand('/plan off', [file])).params.reason, '命令被拒');
  assert.deepEqual(api.attachmentList, [file]);
  const ack = Promise.withResolvers();
  replies.push(ack.promise);
  const submitting = api.executeCommand('/plan 检查', [file]);
  assert.deepEqual(calls.at(-1), ['commands/execute', {
    agentId: 'A', line: '/plan 检查', submittedAttachments: [{ type: 'file', receiptId: 'one' }]
  }]);
  api.attachmentList = [file, added];
  ack.resolve(ok({ commandId: 'c', result: { kind: 'success' } }));
  assert.equal((await submitting).code, 'command.executed');
  assert.deepEqual([...api.attachmentList], [added]);
  const lateAck = Promise.withResolvers();
  replies.push(lateAck.promise);
  const another = api.executeCommand('/plan 附件', [added]);
  api.parkedAttachments.set('5:local:A', [added]);
  api.mobileHostId = 'other';
  api.hostRevision++;
  api.attachmentList = [file];
  lateAck.resolve(ok({ commandId: 'c2', result: { kind: 'success' } }));
  await another;
  assert.equal(api.parkedAttachments.size, 0);
  assert.deepEqual(api.attachmentList, [file], '同名会话的晚到命令只移除原主机的回执');
}

async function verifyPlanSwitch(source) {
  const stateGuard = source.match(/    if \(this\.planSwitchBusy && \(selectionChanged[\s\S]*?\n    \}/)?.[0];
  assert.ok(stateGuard);
  const calls = [], timers = new Map();
  let next = 0, latest, reply;
  const methods = ['planEnabled', 'canSwitchPlan', 'clearPlanSwitch', 'planAction', 'togglePlan'];
  const code = 'class Switch {\n' + methods.map(n => body(source,n,true)).join('\n') +
    '\napply(snapshot,selectionChanged){this.snap=snapshot;\n' + stateGuard + '\n}\n}\nSwitch';
  const Switch = runInNewContext(stripTypeScriptTypes(code), {
    setTimeout(fn) { timers.set(++next,fn); return next; }, clearTimeout(id) { timers.delete(id); },
    actionError: note => note.err || '', localized: (_,k) => k, $r: k => k, getContext: () => ({})
  });
  const snap = id => ({selectedSessionId:id,connected:true,planActive:false,planPending:false});
  latest = snap('a');
  const ui = Object.assign(new Switch(), {
    detailOpen:true, composerKey:'a', connectGeneration:1, planSwitchTimer:-1, planSwitchTicket:0,
    snap:latest, notice:'', sessionInput:{text:'draft',files:['f']},
    messageSessionCurrent(key,gen) { return key===this.composerKey && key===latest.selectedSessionId && gen===this.connectGeneration; },
    archiveSendBlocked:()=>false, flushSnapshotNow(){this.apply(latest,false);},
    hub:{snapshot:()=>latest,executeCommand(...args){calls.push(args);reply=Promise.withResolvers();return reply.promise;}}
  });
  const tick = () => new Promise(setImmediate);
  const enter=ui.planAction(true);
  enter();enter();
  assert.deepEqual(calls,[['/plan']]);
  reply.resolve({}); await tick();
  assert.equal(ui.planSwitchBusy,true);
  enter();
  assert.equal(calls.length,1);
  latest={...latest,planPending:true};
  ui.apply(latest,false);
  assert.equal(ui.planSwitchBusy,false);
  assert.equal(timers.size,0);
  const leave=ui.planAction(false);
  leave();
  latest=snap('a');ui.apply(latest,false);
  assert.equal(ui.planSwitchBusy,true);
  reply.resolve({});await tick();
  leave();
  assert.equal(ui.planSwitchBusy,false);
  assert.deepEqual(calls,[['/plan'],['/plan off']]);
  enter();const old=reply;
  latest=snap('b');ui.composerKey='b';ui.apply(latest,true);
  enter();assert.equal(calls.length,3);
  ui.planAction(true)();
  assert.equal(calls.length,4);
  old.resolve({err:'late'});await tick();
  assert.equal(ui.notice,'');
  assert.equal(ui.planSwitchBusy,true);
  reply.resolve({});await tick();
  timers.get(ui.planSwitchTimer)();
  assert.equal(ui.planSwitchBusy,false);
  assert.match(ui.notice,/unconfirmed/);
  latest={...latest,planActive:true};
  ui.planAction(true)();
  assert.equal(calls.length,4,'新快照已开启时不能反向切换');
  ui.flushSnapshotNow();
  ui.planAction(false)();reply.resolve({err:'rejected'});await tick();
  assert.match(ui.notice,/exit_failed.*rejected/);
  assert.equal(ui.planSwitchBusy,false);
  assert.deepEqual(ui.sessionInput,{text:'draft',files:['f']});
  assert.deepEqual(calls.at(-1),['/plan off']);
}
const shell = read('phone/src/main/ets/mobile/MobileShell.ets');
await verifyPlanSwitch(shell);
await verify(hub, activity);
if (process.argv.includes('--self-test')) {
  for (const guard of ['this.planSwitchAccepted && ', 'effective === wanted || ', '!this.planSwitchBusy &&']) {
    const start = guard === '!this.planSwitchBusy &&' ? shell.indexOf('  private canSwitchPlan()') : 0;
    assert.ok(start >= 0);
    const mutant = shell.slice(0, start) + shell.slice(start).replace(guard,'');
    assert.notEqual(mutant,shell);
    await assert.rejects(verifyPlanSwitch(mutant),assert.AssertionError,guard);
  }
  for (const [from, to] of [
    ['this.activity.goalActivationNeeded = true;', 'this.activity.goalActivationNeeded = false;'],
    ['this.activity.goalReadId++;', ''],
    ['connection !== (this.goalConnection ?? 0)', 'false'],
    ["origin === 'tool-goal'", "origin === 'user'"],
    ["origin === 'goal' && getString(source, 'goalId')", "origin === 'goal'"],
    ['owner.goalRevision !== revision', 'false'],
    ['owner.goalChangeId === before', 'true'],
    ["getNumber(ref, 'revision') !== revision + 1", 'false'],
    ['owner.goalWriting) { return', 'false) { return'],
    ['owner !== this.activity || agent !== this.selectedSessionId', 'agent !== this.selectedSessionId'],
    ['read !== owner.goalReadId', 'false'],
    ['next <= owner.goalRevision', 'true'],
    ['rounds > limit || !owner.setGoal(view)', '!owner.setGoal(view)'],
    ["getString(settled, 'kind') !== 'success'", 'false'],
    ['commandsExecutePayload(agent, name, attachments)', 'commandsExecutePayload(agent, name)'],
    ['this.consumeSubmittedFiles(scopeHost, agent, files)', 'this.notify()']
  ]) {
    const mutant = hub.replace(from, to);
    assert.notEqual(mutant, hub, '变异未生效 ' + from);
    await assert.rejects(verify(mutant, activity), assert.AssertionError, '未能检出 ' + from);
  }
  for (const [from, to] of [['seq <= (this.revisions.get(key) ?? -1)', 'false'],
    ['same && phase === this.goalPhase', 'id === this.goalId && phase === this.goalPhase'],
    ['this.planPending = pending', 'this.planPending = false'], ['this.goalText = phase', 'this.goalText = false && phase']]) {
    const mutant = activity.replace(from, to);
    assert.notEqual(mutant, activity);
    await assert.rejects(verify(hub, mutant), assert.AssertionError, '未能检出 ' + from);
  }
}
console.log('PASS 手机目标生命周期、计划投影、命令业务回执与附件隔离');
