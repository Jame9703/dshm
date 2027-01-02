#!/usr/bin/env node
/** Replay phone launch methods with in-memory Hub, AppStorage, task state and Web stubs. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = file => readFileSync(new URL('../phone/src/main/ets/' + file, import.meta.url), 'utf8');
const mobile = read('mobile/MobileShell.ets');
const web = read('pages/WebApp.ets');

function method(source, name) {
  const match = source.match(new RegExp('^  private (?:async )?' + name + '\\([\\s\\S]*?^  \\}', 'm'));
  assert.ok(match, 'missing method ' + name);
  return match[0];
}

function compile(source, names, mocks) {
  const body = names.map(name => method(source, name)).join('\n');
  return runInNewContext(stripTypeScriptTypes('class Page {\n' + body + '\n}\nnew Page()'), { ...mocks });
}

function fixture(shellSource, webSource) {
  const storage = new Map();
  const opened = [], stopped = [], webOpened = [], toasts = [], replies = [], focusClears = [];
  const state = { connected: true, sessions: [], selectedSessionId: '', pending: [], phase: 'live', task: {} };
  const files = { accessSync: () => true, readTextSync: () => JSON.stringify(state.task) };
  const mocks = {
    AppStorage: { get: k => storage.get(k), setOrCreate: (k, v) => storage.set(k, v) },
    fs: files, fileIo: files, getContext: () => ({}), localized: (_, id) => id, $r: id => id,
    hilog: { info() {}, warn() {} }, DOMAIN: 0, TAG: '', TAB_HOME: 'home', COMPOSER_FOCUS_NONE: '',
    PendingKind: { APPROVAL: 'approval', QUESTION: 'question' },
    HubPhase: { IDLE: 'idle', CONNECTING: 'connecting', LIVE: 'live', DEGRADED: 'degraded' },
    parseNotifyRoute: json => JSON.parse(json)
  };
  const getUIContext = () => ({
    getHostContext: () => ({ filesDir: '/fake' }),
    getPromptAction: () => ({ showToast: ({ message }) => toasts.push(message) }),
    getFocusController: () => ({ clearFocus: () => focusClears.push(true) })
  });
  const shell = compile(shellSource, ['consumeNativeLaunchAction', 'resolveNativeLaunch',
    'onActiveHostStorageChanged', 'clearPresetPreview', 'showNativeTaskStatus',
    'syncPendingSheet', 'openLongPendingPlanOnce', 'hidePendingSheet', 'pendingSheetAllowed', 'firstPendingSheetItem',
    'pendingSheetItems', 'pendingSheetItemKey', 'pendingSheetItemIdentity', 'pendingForSelected',
    'cancelComposerFocusRestore', 'clearComposerFocusArm', 'clearComposerFocusTimer'], mocks);
  const page = compile(webSource, ['applyLaunchRoute', 'applyLaunchAction', 'onUiStyleChanged',
    'dispatchOpenSession', 'dispatchWebAction', 'showTaskStatus'], mocks);
  Object.assign(shell, {
    active: true, appForegroundActive: true, launchUrl: 'local', connectedKey: 'local|',
    activeHostId: '', connectBusy: false, notice: '', startOrRefresh() {}, bindComposerHost() {}, cancelEffortAutoSave() {}, clearModelPickSubpage() {},
    prefsReady: Promise.resolve(), async restoreMobileDefaultsCache() {}, getUIContext,
    snap: state, composerHost: '', composerSession: '', detailOpen: false,
    pendingApprovalTicket: -1, pendingSheetVisible: false, pendingSheetKey: '',
    openedPlanReviews: [], pendingSheetIdentity: new WeakMap(), pendingSheetIdentitySeq: 0,
    pendingReady: false, cachedPending: [], featureSheetVisible: false, sheetDismissing: false, sheet: '',
    hostPickerOpen: false, aboutOpen: false, scanMode: '', huaweiAccountOpen: false, cloudSyncOpen: false,
    systemPickerActive: false, dictationPermissionBusy: false, dictationPermissionDialogOpen: false,
    composerFocusToken: 0, composerFocusTarget: '', composerFocusContext: '', composerFocusTimer: -1,
    hub: {
      snapshot: () => state,
      refreshSessions: () => new Promise(resolve => replies.push(resolve)),
      cancelTurn: async id => { stopped.push(id); return true; }
    },
    openSession: row => opened.push(row.id)
  });
  Object.defineProperty(shell, 'nativeLaunchAction', { get: () => storage.get('dshNativeLaunchAction') ?? '' });
  Object.assign(page, {
    uiStyle: 'harmony', pendingLaunchAction: '', webReady: false, getUIContext,
    dirPickerBridge: { writeDiagMarkerPublic() {} }, applyNativeLightChrome() {}, releaseWebViewForNative() {},
    runOpenSessionAction: (id, title) => webOpened.push([id, title])
  });
  const notify = id => {
    page.launchRouteJson = JSON.stringify({ page: 'sessions', sessionId: id });
    page.applyLaunchRoute();
    shell.consumeNativeLaunchAction();
  };
  const action = (name, id = '') => {
    storage.set('dshLaunchSessionId', id);
    storage.set('dshLaunchTitle', 'Title');
    page.launchAction = name;
    page.applyLaunchAction();
    shell.consumeNativeLaunchAction();
  };
  return { shell, page, action, notify, state, opened, stopped, webOpened, toasts, replies, focusClears };
}

async function verify(shellSource, webSource) {
  assert.match(method(shellSource, 'startOrRefresh'), /await this\.connectConfiguredHost\(generation, hostId\)/,
    'initial connection must reach shared completion');
  assert.match(method(shellSource, 'retryInitialHost'), /this\.connectConfiguredHost\(generation, this\.activeHostId\)/,
    'retry must reach shared completion');
  for (const name of ['applySnapshot', 'connectConfiguredHost']) {
    assert.match(method(shellSource, name), /this\.resolveNativeLaunch\(\)/, name + ' must replay pending action');
  }
  const make = () => fixture(shellSource, webSource);
  const sessions = [{ id: 'A', updatedAt: 1 }, { id: 'B', updatedAt: 3 },
    { id: 'child', updatedAt: 5, origin: 'subagent' }];
  const cold = make();
  cold.state.connected = false;
  cold.notify('A');
  assert.equal(cold.page.pendingLaunchAction, '', 'native notification must not queue Web navigation');
  cold.state.connected = true;
  cold.shell.connectBusy = true;
  cold.shell.resolveNativeLaunch();
  assert.equal(cold.replies.length, 0, 'do not poll while first list is loading');
  cold.state.sessions = sessions;
  cold.shell.connectBusy = false;
  cold.shell.resolveNativeLaunch();
  cold.shell.resolveNativeLaunch();
  assert.deepEqual(cold.opened, ['A'], 'cold notification must open exactly once');
  cold.action('open-session', 'B');
  cold.action('open-last-session');
  cold.action('stop-task', 'A');
  assert.deepEqual(cold.opened, ['A', 'B', 'B'], 'hot card and recent main session');
  assert.deepEqual(cold.stopped, ['A']);

  const late = make();
  late.action('open-session', 'B');
  late.shell.resolveNativeLaunch();
  assert.equal(late.replies.length, 1);
  late.state.sessions = sessions;
  late.replies[0]();
  await Promise.resolve();
  assert.deepEqual(late.opened, ['B'], 'late list response');
  late.notify('missing');
  late.replies[1]();
  await Promise.resolve();
  late.shell.resolveNativeLaunch();
  assert.equal(late.replies.length, 2, 'missing id does not trigger unbounded polling');
  assert.deepEqual(late.opened, ['B'], 'missing id never falls back to another session');

  const superseded = make();
  superseded.notify('A');
  superseded.action('open-session', 'B');
  superseded.replies[0]();
  await Promise.resolve();
  superseded.state.sessions = sessions;
  superseded.replies[1]();
  await Promise.resolve();
  assert.deepEqual(superseded.opened, ['B'], 'earlier response must not complete a later route');

  const host = make();
  host.action('open-last-session');
  host.shell.activeHostId = 'old';
  host.shell.composerHost = 'old';
  host.shell.composerSession = 'A';
  host.shell.detailOpen = true;
  host.state.selectedSessionId = 'A';
  host.state.pending = [{ id: 'q1', sessionId: 'A', kind: 'question', at: 1, approvalTicket: 7 }];
  host.shell.pendingApprovalTicket = 7;
  host.shell.syncPendingSheet();
  assert.equal(host.shell.pendingSheetVisible, true, 'pending sheet opens on old host');
  assert.match(host.shell.pendingSheetKey, /^old\|old\|A\|A\|question\|/, 'pending sheet key binds old host');
  assert.equal(host.focusClears.length, 1, 'opening pending sheet clears composer focus');
  host.shell.activeHostId = 'remote';
  Object.assign(host.shell, {presetReadGeneration: 1, presetViewId: 'old', presetViewText: 'stale'});
  host.shell.onActiveHostStorageChanged();
  assert.equal(host.shell.presetReadGeneration, 2);
  assert.equal(host.shell.presetViewId, '');
  assert.equal(host.shell.presetViewText, '');
  assert.equal(host.shell.pendingSheetVisible, false, 'old host pending sheet must close on host switch');
  assert.equal(host.shell.pendingSheetItems().length, 0, 'old host pending item must not render after host switch');
  host.shell.connectedKey = 'local|remote';
  host.state.sessions = sessions;
  host.replies[0]();
  await Promise.resolve();
  host.notify('A');
  host.action('stop-task', 'B');
  assert.deepEqual(host.opened, [], 'no cross-host open');
  assert.deepEqual(host.stopped, [], 'no cross-host stop');

  const fallback = make();
  fallback.page.uiStyle = 'dsh';
  fallback.state.sessions = sessions;
  fallback.notify('B');
  assert.equal(fallback.page.pendingLaunchAction, 'open-session');
  fallback.page.uiStyle = 'harmony';
  fallback.page.onUiStyleChanged();
  fallback.shell.consumeNativeLaunchAction();
  assert.equal(fallback.page.pendingLaunchAction, '');
  assert.deepEqual(fallback.opened, ['B'], 'late native style restoration transfers pending route');
  fallback.page.uiStyle = 'dsh';
  fallback.page.webReady = true;
  fallback.notify('A');
  fallback.action('open-session', 'B');
  assert.deepEqual(fallback.webOpened, [['A', ''], ['B', 'Title']]);
  assert.deepEqual(fallback.opened, ['B']);

  for (const style of ['harmony', 'dsh']) {
    fallback.page.uiStyle = style;
    fallback.state.task = { active: false, anyActive: true, state: 'done', title: 'finished' };
    fallback.action('open-task-status');
    assert.equal(fallback.toasts.at(-1), 'app.string.mobile_task_other_active', style + ' concurrent task');
    fallback.state.task = { active: true, anyActive: true, title: 'work' };
    fallback.action('open-task-status');
    assert.match(fallback.toasts.at(-1), /work/);
    fallback.state.task = { active: false, state: 'done' };
    fallback.action('open-task-status');
    assert.match(fallback.toasts.at(-1), /已完成/);
  }
}

await verify(mobile, web);
if (process.argv.includes('--self-test')) {
  await assert.rejects(verify(mobile.replace('await this.connectConfiguredHost(generation, hostId);', ''), web),
    /initial connection must reach/);
  await assert.rejects(verify(mobile.replace('this.connectConfiguredHost(generation, this.activeHostId)', 'skip()'), web),
    /retry must reach/);
  await assert.rejects(verify(mobile, web.replace("this.dispatchOpenSession(sid, '');",
    "this.dispatchWebAction('open-session');")), /native notification/);
  await assert.rejects(verify(mobile.replace('rec.anyActive === true', 'false'), web), /concurrent task/);
  await assert.rejects(verify(mobile.replace('this.connectBusy || this.launchUrl.length', 'this.launchUrl.length'), web),
    /first list is loading/);
  await assert.rejects(verify(mobile.replace('    this.startOrRefresh(false);\n    this.syncPendingSheet();',
    '    this.startOrRefresh(false);'), web), /old host pending sheet/);
}
console.log('PASS mobile routing, delayed lists, host isolation and concurrent task status');
