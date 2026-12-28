#!/usr/bin/env node
/** 协议回放：session/create 的 agentPreset、主机隔离、回包校验与预设投影实读。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import { activitySource, compileActivity } from './lib/mobile-session-activity.mjs';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const hubSource = read('appstate/src/main/ets/store/SessionHub.ets');
const registry = read('dshcompat/src/main/ets/Endpoints.ets');
const copy = obj => JSON.parse(JSON.stringify(obj));

function method(source, name, member = false) {
  const prefix = member ? '^  (?:private )?(?:async )?' : '^function ';
  const match = source.match(new RegExp(prefix + name + '\\([\\s\\S]*?^' + (member ? '  ' : '') + '\\}', 'm'));
  assert.ok(match, '未找到 ' + name);
  return match[0];
}

function verifyContract() {
  const create = registry.slice(registry.indexOf("id: '@deepseek-ai/dsh-api-session-controller#session/create'"));
  assert.match(create.slice(0, 600), /shape: ArgsShape\.REQUEST[\s\S]*?params: \['request'\]/);
  const presets = registry.slice(registry.indexOf("id: '@deepseek-ai/dsh-agent-preset-registry#agentPresets/list'"));
  assert.match(presets.slice(0, 500), /shape: ArgsShape\.NONE/);
  assert.match(hubSource, /agentPreset: this\.activity\.agentPreset/);
}

function compileHub(source) {
  const room = [
    method(source, 'presetsFromReply'), 'class Hub {',
    method(source, 'createSession', true), method(source, 'refreshAgentPresets', true),
    '}', 'new Hub()'
  ].join('\n');
  return runInNewContext(stripTypeScriptTypes(room), {
    SESSION_CREATE_ENDPOINT: 'create', AGENT_PRESETS_LIST_ENDPOINT: 'presets',
    argsFor: (endpoint, payload) => endpoint === 'create' ? { request: payload }
      : endpoint === 'presets' ? {} : undefined,
    getString: (obj, key) => obj == null ? undefined : obj[key],
    getBoolean: (obj, key) => obj == null ? undefined : obj[key],
    getArray: (obj, key) => obj == null ? undefined : obj[key],
    friendlyFailure: code => code
  });
}

function compileWorkspace(source) {
  const room = [
    'class Hub {',
    method(source, 'bindMobileHost', true), method(source, 'ensureWorkspace', true),
    method(source, 'clearWorkspaceSelection', true), method(source, 'createSession', true),
    '}', 'new Hub()'
  ].join('\n');
  return runInNewContext(stripTypeScriptTypes(room), {
    WORKSPACE_CREATE_ENDPOINT: 'workspace/create', SESSION_CREATE_ENDPOINT: 'session/create',
    argsFor: (endpoint, payload) => endpoint === 'workspace/create' || endpoint === 'session/create'
      ? { request: payload } : undefined,
    getRecord: (obj, key) => obj == null ? undefined : obj[key],
    getString: (obj, key) => obj == null ? undefined : obj[key],
    getBoolean: (obj, key) => obj == null ? undefined : obj[key],
    friendlyFailure: code => code, SessionActivity: class {}
  });
}

function workspaceRig(source) {
  const calls = [], events = [], rpc = [];
  const hub = Object.assign(compileWorkspace(source), {
    unaryReady: true, hostRevision: 1, mobileHostId: '', workspaceId: '', workspacePath: '',
    workspaceSelectionEpoch: 0, defaultWorkspace: '', selectedSessionId: '',
    mobileAttachmentScoped: false, pressPrefetch: undefined, pressPrefetchTimer: -1,
    dropPressPrefetch() {}, backgroundJobs: undefined, cancelWorkspace: undefined,
    stopWorkspaceStream() {}, workspaceRows: [], archivedIds: [], pinnedIds: [],
    sessionPinReady: false, pinRevision: 0, archiveRevision: 0, sessionActionWriter: undefined,
    confirmedTitles: new Map(), fileBrowser: undefined, models: [], defaultSelection: undefined,
    presetReadId: 0, presetRows: [], presetNote: '', presetHost: -1, settingsGroups: [],
    namespaceStates: [], outboxList: [], parkedOutboxes: new Map(), parkedAttachments: undefined,
    attachmentList: [], attachmentRevision: 0, stopRunWatch() {}, followEpoch: 0,
    historyLoading: false, historyWindow: undefined, selectedSubagentParentId: '',
    selectedSubagentMode: '', sessions: [], commands: [], commandsFor: '', references: [],
    referencesFor: '', mobileReferenceTicket: 0, goalNote: '', trajectoryList: [],
    waterfallEventIds: new Set(), clearWaterfalls() {}, pendingList: [], activity: new (class {})(),
    jobs: [], running: false, turnSettling: false, lastError: '',
    record(message) { events.push(['record', message]); }, notify() { events.push(['notify']); },
    async refreshSessions() { events.push(['refresh']); },
    async selectSession(id) { events.push(['select', id]); },
    conn: {
      call(endpoint, args) {
        calls.push([endpoint, copy(args)]);
        const deferred = Promise.withResolvers();
        rpc.push({ endpoint, args: copy(args), resolve: deferred.resolve });
        return deferred.promise;
      }
    }
  });
  return { hub, calls, events, rpc };
}

async function verifyWorkspace(source) {
  // 主机切换清空旧主机工作区，新主机同路径必须重新注册，且后续建会话只带新 workspaceId。
  {
    const { hub, calls, rpc } = workspaceRig(source);
    hub.bindMobileHost('host-a');
    hub.workspaceId = 'ws-a';
    hub.workspacePath = '/same';
    hub.bindMobileHost('host-b');
    assert.deepEqual([hub.workspaceId, hub.workspacePath], ['', ''], '切主机必须清除旧工作区选择');
    const pending = hub.ensureWorkspace('/same');
    assert.deepEqual(calls[0], ['workspace/create', { request: { path: '/same' } }]);
    rpc.shift().resolve({ ok: true, value: { workspace: { workspaceId: 'ws-b' }, created: false } });
    assert.match(await pending, /工作区已/);
    assert.deepEqual([hub.workspaceId, hub.workspacePath], ['ws-b', '/same']);
    const created = hub.createSession();
    assert.deepEqual(calls.at(-1), ['session/create', { request: { workspaceId: 'ws-b' } }]);
    rpc.shift().resolve({ ok: true, value: { sessionId: 's-b' } });
    assert.equal(await created, 's-b');
  }
  // 同主机重连保留已选工作区，不重复注册。
  {
    const { hub, calls } = workspaceRig(source);
    hub.bindMobileHost('host-a');
    hub.workspaceId = 'ws-a';
    hub.workspacePath = '/same';
    hub.bindMobileHost('host-a');
    assert.deepEqual([hub.workspaceId, hub.workspacePath], ['ws-a', '/same']);
    assert.match(await hub.ensureWorkspace('/same'), /工作区已/);
    assert.equal(calls.length, 0);
  }
  // 切主机后迟到的旧注册回包不得写回新主机。
  {
    const { hub, rpc } = workspaceRig(source);
    hub.bindMobileHost('host-a');
    const pending = hub.ensureWorkspace('/same');
    hub.bindMobileHost('host-b');
    rpc.shift().resolve({ ok: true, value: { workspace: { workspaceId: 'ws-a-late' }, created: true } });
    assert.equal(await pending, '');
    assert.deepEqual([hub.workspaceId, hub.workspacePath], ['', '']);
  }
  // 清除选择后迟到回包不得复活旧选择。
  {
    const { hub, rpc } = workspaceRig(source);
    hub.bindMobileHost('host-a');
    const pending = hub.ensureWorkspace('/a');
    hub.clearWorkspaceSelection();
    rpc.shift().resolve({ ok: true, value: { workspace: { workspaceId: 'ws-a' } } });
    assert.equal(await pending, '');
    assert.deepEqual([hub.workspaceId, hub.workspacePath], ['', '']);
  }
  // 并发注册：先发晚到的回包不得覆盖后发已生效的选择。
  {
    const { hub, rpc } = workspaceRig(source);
    hub.bindMobileHost('host-a');
    const first = hub.ensureWorkspace('/a');
    const second = hub.ensureWorkspace('/b');
    const firstReq = rpc.shift();
    const secondReq = rpc.shift();
    secondReq.resolve({ ok: true, value: { workspace: { workspaceId: 'ws-b' } } });
    assert.match(await second, /工作区已/);
    firstReq.resolve({ ok: true, value: { workspace: { workspaceId: 'ws-a' } } });
    assert.equal(await first, '');
    assert.deepEqual([hub.workspaceId, hub.workspacePath], ['ws-b', '/b']);
  }
}

function rig(source) {
  const calls = [], events = [], rpc = [];
  const hub = Object.assign(compileHub(source), {
    unaryReady: true, hostRevision: 1, presetReadId: 0, presetRows: [], presetNote: '', presetHost: -1,
    workspaceId: '', defaultWorkspace: '', selectedSessionId: 'before', lastError: '',
    record(message) { events.push(['record', message]); },
    notify() { events.push(['notify']); },
    async refreshSessions() { events.push(['refresh']); },
    async selectSession(id) { events.push(['select', id]); },
    conn: {
      call(endpoint, args) {
        calls.push([endpoint, copy(args)]);
        const deferred = Promise.withResolvers();
        rpc.push({ endpoint, args: copy(args), resolve: deferred.resolve });
        return deferred.promise;
      }
    }
  });
  return { hub, calls, events, rpc };
}

async function loadPresets(hub, rpc, presets) {
  const pending = hub.refreshAgentPresets();
  const request = rpc.shift();
  assert.equal(request.endpoint, 'presets');
  assert.deepEqual(request.args, {});
  request.resolve({ ok: true, value: { presets } });
  await pending;
}

async function verifyHub(source) {
  if (source === hubSource) { verifyContract(); }
  // 空值：不校验/不发送 agentPreset，回包无 agentPreset 也保持旧行为。
  {
    const { hub, calls, events, rpc } = rig(source);
    hub.workspaceId = 'ws-empty';
    const pending = hub.createSession();
    assert.deepEqual(calls[0], ['create', { request: { workspaceId: 'ws-empty' } }]);
    rpc.shift().resolve({ ok: true, value: { sessionId: 'new-empty' } });
    assert.equal(await pending, 'new-empty');
    assert.equal(hub.lastError, '');
    assert.deepEqual(events.filter(e => e[0] === 'refresh' || e[0] === 'select').length, 2);
    assert.deepEqual(events.at(-1), ['select', 'new-empty']);
  }
  // 非空 preset：当前主机已加载且未损坏；与 workspaceId/cwd 共存；回包 agentPreset 必须匹配。
  {
    const { hub, calls, events, rpc } = rig(source);
    await loadPresets(hub, rpc, [{ id: 'standard', trust: 'system' },
      { id: 'chat', name: 'Custom' }, { id: 'broken', broken: 'missing tool' }]);
    assert.equal(hub.presetHost, 1);
    assert.deepEqual(copy(hub.presetRows.map(row => [row.id, row.broken])),
      [['standard', false], ['chat', false], ['broken', true]]);
    hub.workspaceId = 'ws-1';
    hub.defaultWorkspace = '/fallback';
    events.length = 0;
    const withWorkspace = hub.createSession('standard');
    assert.deepEqual(calls.at(-1), ['create', { request: { workspaceId: 'ws-1', agentPreset: 'standard' } }]);
    rpc.shift().resolve({ ok: true, value: { sessionId: 's-ws', agentPreset: 'standard' } });
    assert.equal(await withWorkspace, 's-ws');
    assert.deepEqual(events.filter(e => e[0] === 'select'), [['select', 's-ws']]);
    hub.workspaceId = '';
    hub.defaultWorkspace = '/proj';
    const withCwd = hub.createSession('chat');
    assert.deepEqual(calls.at(-1), ['create', { request: { cwd: '/proj', agentPreset: 'chat' } }]);
    rpc.shift().resolve({ ok: true, value: { sessionId: 's-cwd', agentPreset: 'chat' } });
    assert.equal(await withCwd, 's-cwd');
  }
  // 未加载、损坏、未知或仅属于旧主机的预设都在发 RPC 前拒绝；不写设置。
  for (const scenario of ['unloaded', 'unknown', 'broken', 'old-host']) {
    const { hub, calls, rpc } = rig(source);
    hub.workspaceId = 'ws-1';
    if (scenario !== 'unloaded') await loadPresets(hub, rpc, [{ id: 'standard' }, { id: 'broken', broken: 'bad' }]);
    const id = scenario === 'unknown' ? 'ghost' : scenario === 'broken' ? 'broken' : 'standard';
    if (scenario === 'old-host') hub.hostRevision++;
    const pending = hub.createSession(id);
    assert.equal(calls.filter(c => c[0] === 'create').length, 0, scenario + ' 不得误发');
    assert.equal(calls.some(c => c[0] === 'settings/describe' || c[0] === 'settings/mutate'), false);
    assert.match(hub.lastError, /预设/);
    assert.equal(await pending, undefined, scenario);
  }
  // 回包 agentPreset 缺失或不匹配：报错中止，不刷新也不选中。
  for (const reply of [{ sessionId: 's-bad', agentPreset: 'chat' }, { sessionId: 's-missing' },
    { sessionId: 's-empty', agentPreset: '' }]) {
    const { hub, calls, events, rpc } = rig(source);
    await loadPresets(hub, rpc, [{ id: 'standard' }]);
    events.length = 0;
    const pending = hub.createSession('standard');
    rpc.shift().resolve({ ok: true, value: reply });
    assert.equal(await pending, undefined);
    assert.match(hub.lastError, /预设/);
    assert.deepEqual(events.filter(e => e[0] === 'refresh' || e[0] === 'select'), []);
    assert.equal(calls.length, 2, '只允许 presets + create 两次 RPC');
  }
  // 创建在途切换主机：丢弃回包，不产生任何后续动作或跨主机报错。
  {
    const { hub, events, rpc } = rig(source);
    await loadPresets(hub, rpc, [{ id: 'standard' }]);
    events.length = 0;
    const pending = hub.createSession('standard');
    hub.hostRevision++;
    rpc.shift().resolve({ ok: true, value: { sessionId: 's-old', agentPreset: 'standard' } });
    assert.equal(await pending, undefined);
    assert.equal(hub.lastError, '');
    assert.deepEqual(events.filter(e => e[0] === 'refresh' || e[0] === 'select'), []);
  }
  // createSession 可选守卫：发送前与等待后的刷新/选会话前都必须检查；未传守卫保持旧行为。
  {
    const { hub, calls, events } = rig(source);
    hub.workspaceId = 'ws-1';
    const pending = hub.createSession('', () => false);
    assert.equal(calls.length, 0, '入口守卫为假不得发 RPC');
    assert.equal(await pending, undefined);
    assert.equal(hub.lastError, '');
    assert.deepEqual(events.filter(e => e[0] === 'refresh' || e[0] === 'select'), []);
  }
  {
    const { hub, calls } = rig(source);
    hub.workspaceId = 'ws-1';
    let checks = 0;
    const pending = hub.createSession('', () => { checks++; return checks === 1; });
    assert.equal(calls.length, 0, '发送前守卫为假不得发 RPC');
    assert.equal(await pending, undefined);
    assert.equal(hub.lastError, '');
    assert.ok(checks >= 2, '发送前须再次检查守卫');
  }
  {
    const { hub, calls, events, rpc } = rig(source);
    hub.workspaceId = 'ws-1';
    let alive = true;
    const pending = hub.createSession('', () => alive);
    assert.equal(calls.length, 1);
    alive = false;
    rpc.shift().resolve({ ok: true, value: { sessionId: 's-late' } });
    assert.equal(await pending, undefined, '等待期间失效不得完成新建');
    assert.equal(hub.lastError, '');
    assert.deepEqual(events.filter(e => e[0] === 'refresh' || e[0] === 'select'), []);
  }
  {
    const { hub, events, rpc } = rig(source);
    hub.workspaceId = 'ws-1';
    let alive = true;
    hub.refreshSessions = async () => { events.push(['refresh']); alive = false; };
    const pending = hub.createSession('', () => alive);
    rpc.shift().resolve({ ok: true, value: { sessionId: 's-refresh' } });
    assert.equal(await pending, undefined, '刷新后失效不得选中新会话');
    assert.deepEqual(events.filter(e => e[0] === 'select'), []);
  }
  {
    const { hub, events, rpc } = rig(source);
    hub.workspaceId = 'ws-1';
    let alive = true;
    const pending = hub.createSession('', () => alive);
    rpc.shift().resolve({ ok: true, value: { sessionId: 's-live' } });
    assert.equal(await pending, 's-live');
    assert.deepEqual(events.filter(e => e[0] === 'refresh' || e[0] === 'select'), [['refresh'], ['select', 's-live']]);
  }
  {
    const { hub, events, rpc } = rig(source);
    hub.workspaceId = 'ws-1';
    let alive = true;
    const pending = hub.createSession('', () => alive);
    alive = false;
    hub.hostRevision++;
    rpc.shift().resolve({ ok: true, value: { sessionId: 's-old' } });
    assert.equal(await pending, undefined);
    assert.equal(hub.lastError, '');
    assert.deepEqual(events.filter(e => e[0] === 'refresh' || e[0] === 'select'), []);
  }
  // refreshAgentPresets：后发先到覆盖，先发晚到不得覆盖；跨主机回包丢弃。
  {
    const { hub, calls, rpc } = rig(source);
    const first = hub.refreshAgentPresets();
    const second = hub.refreshAgentPresets();
    assert.equal(calls.filter(c => c[0] === 'presets').length, 2);
    const firstReq = rpc[0], secondReq = rpc[1];
    rpc.length = 0;
    secondReq.resolve({ ok: true, value: { presets: [{ id: 'chat' }] } });
    await second;
    assert.equal(hub.presetRows[0].id, 'chat');
    assert.equal(hub.presetHost, 1);
    firstReq.resolve({ ok: true, value: { presets: [{ id: 'stale' }] } });
    await first;
    assert.equal(hub.presetRows[0].id, 'chat', '过期回包不得覆盖新名单');
    const staleHost = hub.refreshAgentPresets();
    const staleReq = rpc.shift();
    hub.hostRevision++;
    staleReq.resolve({ ok: true, value: { presets: [{ id: 'old-host' }] } });
    await staleHost;
    assert.equal(hub.presetHost, 1, '旧主机名单不归属新主机');
    const oldHost = hub.createSession('chat');
    assert.equal(calls.filter(c => c[0] === 'create').length, 0, '旧主机预设不得串用');
    assert.match(hub.lastError, /预设/);
    assert.equal(await oldHost, undefined);
  }
}

async function verifyActivity(source) {
  const { SessionActivity } = compileActivity(source);
  const session = new SessionActivity();
  assert.equal(session.agentPreset, '');
  session.snapshot({ asOfSeq: 4, values: { agentPreset: 'standard' } });
  assert.equal(session.agentPreset, 'standard');
  assert.equal(session.update({ seq: 5, changes: [{ key: 'agentPreset', val: 'chat' }] }), true);
  assert.equal(session.agentPreset, 'chat');
  assert.equal(session.update({ seq: 6, changes: [{ key: 'agentPreset', val: null }] }), true);
  assert.equal(session.agentPreset, '');
  assert.equal(session.update({ seq: 7, changes: [{ key: 'agentPreset', val: 'ptc' }] }), true);
  assert.equal(session.update({ seq: 7, changes: [{ key: 'agentPreset', val: 'minimal' }] }), false);
  assert.equal(session.agentPreset, 'ptc');
  session.snapshot({ asOfSeq: 4, values: { agentPreset: 'standard' } });
  assert.equal(session.agentPreset, 'ptc', '旧快照不得覆盖较新投影');
  for (const malformed of [42, {}, [], true]) {
    assert.equal(session.update({ seq: 8, changes: [{ key: 'agentPreset', val: malformed }] }), false);
  }
  assert.equal(session.agentPreset, 'ptc', '畸形值不得冲掉已读预设');
  const fresh = new SessionActivity();
  fresh.snapshot({ asOfSeq: 2, values: { agentPreset: null } });
  assert.equal(fresh.agentPreset, '');
}

verifyContract();
await verifyHub(hubSource);
await verifyWorkspace(hubSource);
await verifyActivity(activitySource);
if (process.argv.includes('--self-test')) {
  const hubMutations = [
    ["if (current !== undefined && !current()) {\n      return undefined;\n    }\n    if (!this.unaryReady) {",
      "if (!this.unaryReady) {"],
    ["if (current !== undefined && !current()) {\n      this.record('create abort stale before call');\n      return undefined;\n    }", ""],
    ["if (current !== undefined && !current()) {\n      this.record('create abort stale after call');\n      return undefined;\n    }", ""],
    ["if (current !== undefined && !current()) {\n      this.record('create abort stale before select');\n      return undefined;\n    }", ""],
    ["inner['agentPreset'] = requested;", "inner['agentPreset'] = '';"],
    ["const applied: string | undefined = value === undefined ? undefined : getString(value, 'agentPreset');",
      "const applied: string | undefined = requested;"],
    ["if (this.presetHost === host) {", "if (true) {"],
    ["if (applied !== requested) {", "if (false) {"],
    ["this.presetHost = host;", "this.presetHost = -1;"],
    ["if (host !== this.hostRevision || revision !== this.hostRevision) {", "if (false) {"],
    ["if (read !== this.presetReadId || host !== this.hostRevision) { return; }", "if (false) { return; }"]
  ];
  for (const [from, to] of hubMutations) {
    const mutant = hubSource.replace(from, to);
    assert.notEqual(mutant, hubSource, from);
    await assert.rejects(verifyHub(mutant), assert.AssertionError, from);
  }
  const workspaceMutations = [
    ["this.workspaceId = '';\n    this.workspacePath = '';\n    this.workspaceSelectionEpoch++;", ""],
    ["if (host !== this.hostRevision || selection !== this.workspaceSelectionEpoch) { return ''; }",
      "if (host !== this.hostRevision) { return ''; }"],
    ["const selection: number = ++this.workspaceSelectionEpoch;",
      "const selection: number = this.workspaceSelectionEpoch;"]
  ];
  for (const [from, to] of workspaceMutations) {
    const mutant = hubSource.replace(from, to);
    assert.notEqual(mutant, hubSource, from);
    await assert.rejects(verifyWorkspace(mutant), assert.AssertionError, from);
  }
  const activityMutations = [
    ["if (value !== null && typeof value !== 'string') { return false; }", ""],
    ["this.agentPreset = typeof value === 'string' ? String(value) : '';", "this.agentPreset = '';"]
  ];
  for (const [from, to] of activityMutations) {
    const mutant = activitySource.replace(from, to);
    assert.notEqual(mutant, activitySource, from);
    await assert.rejects(verifyActivity(mutant), assert.AssertionError, from);
  }
}
console.log('PASS 新建会话 agentPreset 校验、回包匹配、主机隔离与预设投影实读');