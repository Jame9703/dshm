#!/usr/bin/env node
/** 隔离异步回放：新建会话确认期间关闭/重开浮窗、切换主机或代际后不得继续建会话、错关浮层或回写预设。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const shellSource = read('phone/src/main/ets/mobile/MobileShell.ets');

function method(source, name) {
  const match = source.match(new RegExp('^  (?:private )?(?:async )?' + name + '\\([\\s\\S]*?^  \\}', 'm'));
  assert.ok(match, '未找到方法 ' + name);
  return match[0];
}

function verifyStatic(source) {
  const confirm = method(source, 'confirmNewSession');
  const guard = method(source, 'newSessionCurrent');
  const invalidate = method(source, 'invalidateNewSessionConfirm');
  const open = method(source, 'openNewSessionSheet');
  const reset = method(source, 'resetSheetState');
  assert.match(confirm, /const current = \(\): boolean => this\.newSessionCurrent\(ticket, host, generation\);/);
  assert.match(confirm, /await this\.hub\.createSession\(pendingAgent, current\);/);
  assert.doesNotMatch(confirm, /this\.hub\.createSession\(pendingAgent\)/);
  assert.doesNotMatch(confirm, /this\.hub\.createSession\(\);/);
  for (const part of ["this.active", "this.featureSheetVisible", "this.sheet === 'new'",
    "this.activeHostId === host", "this.composerHost === host",
    "generation === this.connectGeneration", "ticket === this.newSessionTicket"]) {
    assert.ok(guard.includes(part), '守卫缺少 ' + part);
  }
  assert.match(invalidate, /this\.newSessionTicket\+\+;/);
  assert.doesNotMatch(invalidate, /newPermissionPreset|newAgentPreset|permissionDefault|homeInput/);
  assert.match(open, /this\.invalidateNewSessionConfirm\(\);/);
  assert.match(reset, /this\.invalidateNewSessionConfirm\(\);/);
  assert.match(reset, /this\.clearToolDetail\(\);/);
  assert.doesNotMatch(reset, /newPermissionPreset\s*=|newAgentPreset\s*=|permissionDefault/);
  // 并发同事的 hub 守卫为可选参数，确认流程必须传入；首页提交流程保持不动。
  assert.match(method(source, 'submitHome'), /await this\.hub\.createSession\(agentPreset\)/);
}

function compile(source) {
  const names = ['confirmNewSession', 'newSessionCurrent', 'invalidateNewSessionConfirm',
    'openNewSessionSheet', 'closeSheet', 'onFeatureSheetWillDisappear', 'resetSheetState', 'clearUploadReport',
    'clearToolDetail', 'clearToolDetailReturn', 'clearReasoningPreview'];
  const code = ['class Shell {', ...names.map(name => method(source, name)), '}', 'Shell'].join('\n');
  return runInNewContext(stripTypeScriptTypes(code), {
    setAccountBrowserLogin: () => {},
    setTimeout, clearTimeout, setInterval, clearInterval
  });
}

function fixture(Shell) {
  const ui = new Shell();
  const state = {
    workspaces: 0, workspaceResolvers: [], creates: [], models: [], scheduled: [],
    flushed: 0, details: [], sheets: [], clearPermission: 0
  };
  const hub = {
    lastError: '', selectedSessionId: '',
    snapshot() { return { lastError: this.lastError, selectedSessionId: this.selectedSessionId }; },
    closeJobOutput() {},
    createSession(agentPreset = '', current) {
      const call = { preset: agentPreset, guard: current, rpc: false, aborted: '', resolve: undefined, forceResolve: undefined };
      state.creates.push(call);
      if (typeof current === 'function' && !current()) {
        call.aborted = 'before';
        return Promise.resolve(undefined);
      }
      call.rpc = true;
      const { promise, resolve } = Promise.withResolvers();
      call.resolve = value => {
        if (typeof current === 'function' && !current()) {
          call.aborted = 'after';
          resolve(undefined);
          return;
        }
        if (value !== undefined) {
          this.selectedSessionId = value;
        }
        resolve(value);
      };
      call.forceResolve = value => resolve(value);
      return promise;
    },
    selectSessionModel(provider, modelId, effort) {
      const call = { provider, modelId, effort, resolve: undefined };
      state.models.push(call);
      const { promise, resolve } = Promise.withResolvers();
      call.resolve = () => resolve({ code: 'model.selected', params: {} });
      return promise;
    }
  };
  Object.assign(ui, {
    hub,
    active: true, sheet: 'new', featureSheetVisible: true, sheetDismissing: false, closingSheetCount: 0,
    activeHostId: 'host-a', composerHost: 'host-a', connectGeneration: 4,
    newSessionTicket: 10, creatingSession: false, creatingSessionTicket: -1,
    newPermissionPreset: 'perm-a', newAgentPreset: 'agent-a',
    newModelProvider: '', newModelId: '', newModelEffort: '', newModelName: '',
    newSessionPage: '', notice: '', settingsTab: '', imeUnderlayHeight: 0, keyboardOpen: false,
    floatingPollTimer: -1, composerRevealTimer: -1, permissionCloseTimer: -1,
    snap: {
      defaultSelection: undefined, models: [], permissionDefaultOptions: [],
      permissionDefaultPreset: 'perm-default', selectedSessionId: ''
    },
    currentModelProvider: '', currentModelId: '', currentModelEffort: '', currentModelName: '',
    prepareWorkspaceForNewSession() {
      state.workspaces++;
      const { promise, resolve } = Promise.withResolvers();
      state.workspaceResolvers.push(resolve);
      return promise;
    },
    scheduleCreatedSessionPermission(id, preset) {
      if (id.length === 0 || preset.length === 0) {
        return;
      }
      state.scheduled.push([id, preset]);
    },
    flushSnapshotNow() { state.flushed++; },
    beginDetailOpen(fromTasks) { state.details.push(fromTasks); },
    showSheet(name) {
      state.sheets.push(name);
      this.sheet = name;
      this.featureSheetVisible = true;
      this.sheetDismissing = false;
    },
    releaseHistoryImage() {}, clearSheetTouchGuard() {}, closeAccountWeb() {}, stopOssPairPoll() {},
    resetNewSessionBottomFlip() {}, resetModelFlowBottomFlip() {}, clearPresetPreview() {},
    clearModelPickSubpage() {}, clearComposerFocusTimer() {}, restoreComposerFocus() {},
    clearPermissionSheetState() { state.clearPermission++; }
  });
  return { ui, state };
}

async function startConfirm(ui, state) {
  const done = ui.confirmNewSession();
  await nextTurn();
  assert.equal(state.workspaces, 1, '确认应先进入工作区准备');
  return { done };
}

async function verifyReplay(source) {
  const Shell = compile(source);

  // 正常成功：先等模型，再消费本次预设并打开详情；等待期间不提前清空下一次预设。
  {
    const { ui, state } = fixture(Shell);
    ui.newAgentPreset = 'chat';
    ui.newPermissionPreset = 'auto';
    ui.newModelProvider = 'provider-1';
    ui.newModelId = 'model-1';
    ui.newModelEffort = 'high';
    const { done } = await startConfirm(ui, state);
    assert.equal(ui.creatingSession, true);
    assert.equal(state.creates.length, 0, '工作区未就绪不得建会话');
    state.workspaceResolvers.shift()(true);
    await nextTurn();
    assert.equal(state.creates.length, 1);
    assert.equal(state.creates[0].preset, 'chat');
    assert.equal(typeof state.creates[0].guard, 'function', '必须把 current 守卫传给 hub');
    assert.equal(state.creates[0].guard(), true);
    assert.equal(state.creates[0].rpc, true);
    state.creates[0].resolve('s-new');
    await nextTurn();
    assert.equal(state.models.length, 1);
    assert.deepEqual([state.models[0].provider, state.models[0].modelId, state.models[0].effort],
      ['provider-1', 'model-1', 'high']);
    assert.equal(ui.newPermissionPreset, 'auto', '模型等待期间不得提前清空权限');
    assert.equal(ui.newAgentPreset, 'chat', '模型等待期间不得提前清空预设');
    state.models[0].resolve();
    await done;
    await nextTurn();
    assert.deepEqual(state.scheduled, [['s-new', 'auto']]);
    assert.equal(ui.newPermissionPreset, '');
    assert.equal(ui.newAgentPreset, '');
    assert.equal(ui.sheet, '');
    assert.equal(ui.featureSheetVisible, false);
    assert.equal(state.flushed, 1);
    assert.deepEqual(state.details, [false]);
    assert.equal(ui.creatingSession, false);
    assert.equal(ui.snap.permissionDefaultPreset, 'perm-default');
  }

  // 未选预设也传空串与 current 守卫，避免回落成无守卫调用。
  {
    const { ui, state } = fixture(Shell);
    ui.newAgentPreset = '';
    ui.newPermissionPreset = '';
    const { done } = await startConfirm(ui, state);
    state.workspaceResolvers.shift()(true);
    await nextTurn();
    assert.equal(state.creates.length, 1);
    assert.equal(state.creates[0].preset, '');
    assert.equal(typeof state.creates[0].guard, 'function');
    state.creates[0].resolve('s-default');
    await done;
    assert.deepEqual(state.scheduled, []);
    assert.deepEqual(state.details, [false]);
    assert.equal(ui.sheet, '');
  }

  // 工作区等待期间手势关闭：不建会话、不关掉随后打开的其它浮层、不清下一次预设。
  {
    const { ui, state } = fixture(Shell);
    const { done } = await startConfirm(ui, state);
    ui.onFeatureSheetWillDisappear();
    assert.equal(ui.sheet, '');
    assert.equal(ui.featureSheetVisible, false);
    assert.equal(ui.creatingSession, false);
    assert.equal(ui.newAgentPreset, 'agent-a');
    assert.equal(ui.newPermissionPreset, 'perm-a');
    ui.showSheet('settings');
    const clearBefore = state.clearPermission;
    state.workspaceResolvers.shift()(true);
    await done;
    await nextTurn();
    assert.equal(state.creates.length, 0, '关闭后不得再发建会话请求');
    assert.equal(ui.sheet, 'settings', '不得错关其它浮层');
    assert.equal(ui.featureSheetVisible, true);
    assert.equal(state.clearPermission, clearBefore);
    assert.equal(state.details.length, 0);
    assert.equal(state.flushed, 0);
    assert.equal(state.scheduled.length, 0);
    assert.equal(ui.notice, '');
    assert.equal(ui.newAgentPreset, 'agent-a');
    assert.equal(ui.newPermissionPreset, 'perm-a');
  }

  // 关闭后重开并立刻再次确认：旧流程失效且不能清掉新流程忙碌态或新选择的预设。
  {
    const { ui, state } = fixture(Shell);
    const oldDone = await startConfirm(ui, state);
    ui.closeSheet();
    ui.openNewSessionSheet();
    ui.newAgentPreset = 'chat-next';
    ui.newPermissionPreset = 'perm-next';
    const newDone = ui.confirmNewSession();
    await nextTurn();
    assert.equal(state.workspaces, 2, '重开后应允许重新确认');
    assert.equal(ui.creatingSession, true);
    const clearBefore = state.clearPermission;
    state.workspaceResolvers[0](true);
    await oldDone;
    await nextTurn();
    assert.equal(state.creates.length, 0, '旧确认不得创建会话');
    assert.equal(ui.creatingSession, true, '旧流程不得清掉新流程忙碌态');
    assert.equal(ui.sheet, 'new');
    assert.equal(ui.featureSheetVisible, true);
    assert.equal(state.clearPermission, clearBefore);
    assert.equal(ui.newAgentPreset, 'chat-next');
    assert.equal(ui.newPermissionPreset, 'perm-next');
    assert.equal(state.details.length, 0);
    state.workspaceResolvers[1](true);
    await nextTurn();
    assert.equal(state.creates.length, 1);
    assert.equal(state.creates[0].preset, 'chat-next');
    state.creates[0].resolve('s-next');
    await newDone;
    assert.deepEqual(state.scheduled, [['s-next', 'perm-next']]);
    assert.equal(ui.newAgentPreset, '');
    assert.equal(ui.newPermissionPreset, '');
    assert.equal(ui.creatingSession, false);
  }

  // 工作区等待期间主机、代际、active、浮窗类型或可见性失效：均不得继续。
  const mutations = [
    ['切换主机', ui => { ui.activeHostId = 'host-b'; ui.composerHost = 'host-b'; ui.connectGeneration++; }],
    ['仅 activeHostId 变化', ui => { ui.activeHostId = 'host-b'; }],
    ['仅 composerHost 变化', ui => { ui.composerHost = 'host-b'; }],
    ['连接代际变化', ui => { ui.connectGeneration++; }],
    ['页面失活', ui => { ui.active = false; }],
    ['浮窗被切到其它页', ui => { ui.sheet = 'permission'; }],
    ['浮窗隐藏', ui => { ui.featureSheetVisible = false; }]
  ];
  for (const [label, mutate] of mutations) {
    const { ui, state } = fixture(Shell);
    const { done } = await startConfirm(ui, state);
    mutate(ui);
    state.workspaceResolvers.shift()(true);
    await done;
    await nextTurn();
    assert.equal(state.creates.length, 0, label + '：不得继续建会话');
    assert.equal(state.details.length, 0, label + '：不得强开详情');
    assert.equal(state.flushed, 0, label + '：不得刷新快照');
    assert.equal(state.scheduled.length, 0, label + '：不得补发权限');
    assert.equal(ui.newAgentPreset, 'agent-a', label + '：不得清下一次预设');
    assert.equal(ui.newPermissionPreset, 'perm-a', label + '：不得清下一次权限');
    assert.equal(ui.creatingSession, false, label + '：结束应释放忙碌态');
    assert.equal(ui.notice, '', label + '：不得写入过期错误');
  }

  // 建会话 RPC 在途关闭：hub 守卫与 shell 后置守卫都不得继续或报错。
  {
    const { ui, state } = fixture(Shell);
    const { done } = await startConfirm(ui, state);
    state.workspaceResolvers.shift()(true);
    await nextTurn();
    assert.equal(state.creates.length, 1);
    const call = state.creates[0];
    ui.closeSheet();
    assert.equal(call.guard(), false, '关闭后 current 守卫应返回 false');
    call.resolve('s-stale');
    await done;
    await nextTurn();
    assert.equal(call.aborted, 'after', 'hub 应能在回包后中止');
    assert.equal(ui.notice, '', '过期回包不得显示失败');
    assert.equal(state.details.length, 0);
    assert.equal(state.scheduled.length, 0);
    assert.equal(ui.newAgentPreset, 'agent-a');
    assert.equal(ui.newPermissionPreset, 'perm-a');
  }
  {
    const { ui, state } = fixture(Shell);
    const { done } = await startConfirm(ui, state);
    state.workspaceResolvers.shift()(true);
    await nextTurn();
    const call = state.creates[0];
    ui.sheet = 'settings';
    call.forceResolve('s-late');
    await done;
    await nextTurn();
    assert.equal(ui.sheet, 'settings', '迟到的回包不得关闭已切换的浮层');
    assert.equal(state.details.length, 0, '迟到的回包不得强开详情');
    assert.equal(state.scheduled.length, 0);
    assert.equal(ui.newAgentPreset, 'agent-a');
    assert.equal(ui.newPermissionPreset, 'perm-a');
    assert.equal(ui.notice, '');
  }

  // 模型选择等待期间关闭浮窗：不得关闭新浮层、不得清空新选择的下一次预设与默认权限。
  {
    const { ui, state } = fixture(Shell);
    ui.newModelProvider = 'provider-1';
    ui.newModelId = 'model-1';
    const { done } = await startConfirm(ui, state);
    state.workspaceResolvers.shift()(true);
    await nextTurn();
    state.creates[0].resolve('s-model');
    await nextTurn();
    assert.equal(state.models.length, 1);
    ui.newPermissionPreset = 'perm-next';
    ui.newAgentPreset = 'agent-next';
    ui.closeSheet();
    ui.showSheet('settings');
    const clearBefore = state.clearPermission;
    state.models[0].resolve();
    await done;
    await nextTurn();
    assert.equal(state.scheduled.length, 0);
    assert.equal(state.details.length, 0);
    assert.equal(state.flushed, 0);
    assert.equal(ui.sheet, 'settings');
    assert.equal(state.clearPermission, clearBefore);
    assert.equal(ui.newPermissionPreset, 'perm-next');
    assert.equal(ui.newAgentPreset, 'agent-next');
    assert.equal(ui.creatingSession, false);
  }

  // 模型等待期间同一浮窗内改选下一次预设：成功后只清空仍等于本次快照的值。
  {
    const { ui, state } = fixture(Shell);
    ui.newModelProvider = 'provider-1';
    ui.newModelId = 'model-1';
    const { done } = await startConfirm(ui, state);
    state.workspaceResolvers.shift()(true);
    await nextTurn();
    state.creates[0].resolve('s-model');
    await nextTurn();
    ui.newPermissionPreset = 'perm-b';
    ui.newAgentPreset = 'agent-b';
    state.models[0].resolve();
    await done;
    await nextTurn();
    assert.deepEqual(state.scheduled, [['s-model', 'perm-a']]);
    assert.equal(ui.newPermissionPreset, 'perm-b', '不得清空用户新选的下一次权限');
    assert.equal(ui.newAgentPreset, 'agent-b', '不得清空用户新选的下一次预设');
    assert.equal(ui.snap.permissionDefaultPreset, 'perm-default');
  }

  // 当前目标下创建失败或工作区失败：保留预设与浮窗并释放忙碌态。
  {
    const { ui, state } = fixture(Shell);
    ui.hub.lastError = 'boom';
    const { done } = await startConfirm(ui, state);
    state.workspaceResolvers.shift()(true);
    await nextTurn();
    state.creates[0].resolve(undefined);
    await done;
    assert.equal(ui.notice, 'boom');
    assert.equal(ui.sheet, 'new');
    assert.equal(ui.featureSheetVisible, true);
    assert.equal(state.details.length, 0);
    assert.equal(ui.newAgentPreset, 'agent-a');
    assert.equal(ui.newPermissionPreset, 'perm-a');
    assert.equal(ui.creatingSession, false);
  }
  {
    const { ui, state } = fixture(Shell);
    const { done } = await startConfirm(ui, state);
    state.workspaceResolvers.shift()(false);
    await done;
    assert.equal(state.creates.length, 0);
    assert.equal(state.details.length, 0);
    assert.equal(ui.newAgentPreset, 'agent-a');
    assert.equal(ui.newPermissionPreset, 'perm-a');
    assert.equal(ui.creatingSession, false);
  }

  // 入口即不满足目标条件：不进入工作区、不创建，也不误释放他人忙碌态。
  for (const [label, mutate] of [
    ['非新建页', ui => { ui.sheet = 'settings'; }],
    ['浮窗未显示', ui => { ui.featureSheetVisible = false; }],
    ['页面失活', ui => { ui.active = false; }],
    ['主机未绑定一致', ui => { ui.composerHost = 'host-x'; }]
  ]) {
    const { ui, state } = fixture(Shell);
    mutate(ui);
    await ui.confirmNewSession();
    assert.equal(state.workspaces, 0, label + '：不得进入工作区准备');
    assert.equal(state.creates.length, 0, label + '：不得创建');
    assert.equal(ui.creatingSession, false, label + '：不应置忙碌态');
  }
  {
    const { ui, state } = fixture(Shell);
    ui.creatingSession = true;
    ui.creatingSessionTicket = 3;
    await ui.confirmNewSession();
    assert.equal(state.workspaces, 0);
    assert.equal(ui.creatingSession, true, '重入确认不得清掉进行中的忙碌态');
    assert.equal(ui.creatingSessionTicket, 3);
  }
}

async function verify(source) {
  verifyStatic(source);
  await verifyReplay(source);
}

await verify(shellSource);

if (process.argv.includes('--self-test')) {
  const mutations = [
    ['await this.hub.createSession(pendingAgent, current);', 'await this.hub.createSession(pendingAgent);'],
    ['if (!workspaceReady || !current()) {', 'if (!workspaceReady) {'],
    ['await this.hub.createSession(pendingAgent, current);\n      if (!current()) {\n        return;\n      }\n',
      'await this.hub.createSession(pendingAgent, current);\n'],
    ['await this.hub.selectSessionModel(this.newModelProvider, this.newModelId, this.newModelEffort);\n        if (!current()) {\n          return;\n        }\n',
      'await this.hub.selectSessionModel(this.newModelProvider, this.newModelId, this.newModelEffort);\n'],
    ['return this.active && this.featureSheetVisible && this.sheet === \'new\' &&',
      'return this.featureSheetVisible && this.sheet === \'new\' &&'],
    ['this.active && this.featureSheetVisible', 'this.featureSheetVisible'],
    ["this.featureSheetVisible && this.sheet === 'new' &&", "this.sheet === 'new' &&"],
    ["this.sheet === 'new' &&", 'true &&'],
    ['this.activeHostId === host && this.composerHost === host &&', 'this.composerHost === host &&'],
    ['this.activeHostId === host && this.composerHost === host &&', 'this.activeHostId === host &&'],
    ['generation === this.connectGeneration && ticket === this.newSessionTicket;',
      'ticket === this.newSessionTicket;'],
    ['generation === this.connectGeneration && ticket === this.newSessionTicket;',
      'generation === this.connectGeneration;'],
    ['this.newSessionTicket++;', ''],
    ['if (this.creatingSessionTicket >= 0) {', 'if (false) {'],
    ['if (this.creatingSessionTicket === ticket) {', 'if (true) {'],
    ['if (pendingPreset.length > 0 && this.newPermissionPreset === pendingPreset) {',
      'if (pendingPreset.length > 0) {'],
    ['if (this.newAgentPreset === pendingAgent) {', 'if (true) {'],
    ['  private openNewSessionSheet(): void {\n    this.invalidateNewSessionConfirm();',
      '  private openNewSessionSheet(): void {'],
    [method(shellSource, 'resetSheetState'),
      method(shellSource, 'resetSheetState').replace('this.invalidateNewSessionConfirm();', '')],
    [method(shellSource, 'resetSheetState'),
      method(shellSource, 'resetSheetState').replace('this.clearToolDetail();', '')]
  ];
  for (const [from, to] of mutations) {
    const mutant = shellSource.replace(from, to);
    assert.notEqual(mutant, shellSource, '变异未命中：' + from);
    let timer = undefined;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new assert.AssertionError({ message: '变异流程未按预期收敛' })), 500);
    });
    try {
      await assert.rejects(Promise.race([verify(mutant), timeout]), assert.AssertionError, '未捕获变异：' + from);
    } finally {
      clearTimeout(timer);
    }
  }
}

console.log('PASS 新建会话确认的主机/代际/active/浮窗/票号守卫与隔离异步回放');