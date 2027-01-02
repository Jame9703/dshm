#!/usr/bin/env node
// 手机终端多标签回归：在内存中挂载 MobileTerminalPanel 的真实状态方法，
// 用合成客户端验证新建、切换、重命名、关闭与释放，不触碰设备、网络或真实进程。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import { setImmediate as settle } from 'node:timers/promises';

const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8').replace(/\r\n?/g, '\n');
const panelPath = 'phone/src/main/ets/mobile/MobileTerminalPanel.ets';
const resourcesPath = 'phone/src/main/resources/base/element/mobile_terminal.json';
const panel = read(panelPath);
const resources = JSON.parse(read(resourcesPath)).string.concat(
  JSON.parse(read('phone/src/main/resources/base/element/mobile_turn.json')).string.filter(row => row.name === 'chat_quote'),
  JSON.parse(read('phone/src/main/resources/base/element/chat_activity.json')).string.filter(row => row.name.startsWith('chat_link_open_')));
const UI_METHODS = new Set(['AgentChoices','ShellButton', 'ShellOptions', 'TerminalKeys', 'TerminalComposer', 'MoreEntry', 'TerminalTabChip', 'TerminalTabs', 'RenameEditor', 'CleanupNotice', 'TerminalOptions', 'TerminalFind', 'build']);

function skipQuoted(text, index) {
  const quote = text[index];
  let i = index + 1;
  while (i < text.length) {
    if (text[i] === '\\') { i += 2; continue; }
    if (text[i] === quote) return i + 1;
    i++;
  }
  return i;
}

function balancedEnd(text, openIndex) {
  const pairs = { '(': ')', '{': '}', '[': ']' };
  const open = text[openIndex];
  const close = pairs[open];
  let depth = 0;
  for (let i = openIndex; i < text.length; i++) {
    const ch = text[i];
    if (ch === "'" || ch === '"' || ch === '`') { i = skipQuoted(text, i) - 1; continue; }
    if (ch === '/' && text[i + 1] === '/') {
      const nl = text.indexOf('\n', i);
      if (nl < 0) return -1;
      i = nl;
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      if (end < 0) return -1;
      i = end + 1;
      continue;
    }
    if (ch === open) depth++;
    else if (ch === close) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function sliceBlock(source, marker) {
  const start = source.indexOf(marker);
  assert.ok(start >= 0, 'missing ' + marker);
  const open = source.indexOf('{', start);
  const close = balancedEnd(source, open);
  assert.ok(close > open, 'unclosed ' + marker);
  return source.slice(start, close + 1);
}

function extractMethods(source) {
  const structStart = source.indexOf('export struct MobileTerminalPanel {');
  assert.ok(structStart >= 0, 'missing MobileTerminalPanel');
  const bodyOpen = source.indexOf('{', structStart);
  const bodyClose = balancedEnd(source, bodyOpen);
  const body = source.slice(bodyOpen + 1, bodyClose);
  const re = /^  (?! )(?:private\s+)?(?:async\s+)?([A-Za-z0-9_]+)\([^\n]*\)[^\n]*\{/gm;
  const methods = [];
  let match;
  while ((match = re.exec(body))) {
    if (UI_METHODS.has(match[1])) continue;
    const start = match.index;
    const open = body.indexOf('{', start);
    const close = balancedEnd(body, open);
    assert.ok(close > open, 'unclosed method ' + match[1]);
    methods.push(body.slice(start, close + 1));
    re.lastIndex = close + 1;
  }
  return methods;
}

function buildHarness(source, sandbox) {
  const constants = [...source.matchAll(/^const (MAX_TERMINALS|TITLE_LIMIT|TERMINAL_FIT_DEBOUNCE_MS|TERMINAL_OUTPUT_PADDING): number = \d+;/gm)].map(m => m[0]).join('\n');
  assert.match(constants, /MAX_TERMINALS: number = 8/);
  const tabClass = sliceBlock(source, 'class MobileTerminalTab {');
  const frameClass = sliceBlock(source, 'class TerminalTabScrollFrame extends FrameCallback {');
  const methods = extractMethods(source);
  for (const name of [
    'release', 'startTerminal', 'selectTab', 'closeActive', 'confirmRename', 'onClientChanged', 'removeTab', 'syncTab',
    'revealTab', 'showHistoryToolbar', 'optionsOpen', 'findOpen', 'closeFind', 'openOptions', 'leaveOptions', 'onPageChanged'
  ]) {
    assert.ok(methods.some(m => new RegExp('\\b' + name + '\\(').test(m)), 'panel missing ' + name);
  }
  const code = [constants, tabClass, frameClass, 'class Harness {', ...methods, '}'].join('\n');
  return runInNewContext(stripTypeScriptTypes(code) + '\n;({ Harness })', sandbox).Harness;
}

function makeSandbox(instances) {
  let serial = 0;
  let cleanupCounts = new Map();
  let cleanupListeners = new Set();
  const retryCalls = [];
  const retryQueue = [];
  const cleanup = {
    opened: 0,
    reset() {
      cleanupCounts = new Map();
      cleanupListeners = new Set();
      retryCalls.length = 0;
      retryQueue.length = 0;
      cleanup.opened = 0;
    },
    open(_context) { cleanup.opened++; },
    subscribe(fn) { cleanupListeners.add(fn); return () => { cleanupListeners.delete(fn); }; },
    count(host, session) { return cleanupCounts.get(host + '\n' + session) ?? 0; },
    setCount(host, session, value) { cleanupCounts.set(host + '\n' + session, value); },
    notify() { for (const fn of Array.from(cleanupListeners)) fn(); },
    listenerCount() { return cleanupListeners.size; }
  };
  class FakeClient {
    constructor(sessionId, hostId, changed, agentId) {
      this.agentId = agentId;
      this.serial = ++serial;
      this.sessionId = sessionId;
      this.hostId = hostId;
      this.changed = changed;
      this.status = 'starting';
      this.exitCode = undefined;
      this.directory = '';
      this.writable = false;
      this.pending = false;
      this.acknowledged = 0;
      this.openCalls = 0;
      this.stopCalls = 0;
      this.stopResults = [];
      this.sendCalls = [];
      this.sendKeyCalls = [];
      this.scriptCalls = [];
      this.reconnectCalls = 0;
      this.renameCalls = [];
      this.text = '';
      this.historyCountValue = 0;
      this.browsingValue = false;
      this.historyUpValue = undefined;
      this.historyDownValue = undefined;
      this.historyUpArgs = [];
      this.historyDownArgs = [];
      this.renameHandler = undefined;
      instances.push(this);
    }
    get phase() { return this.status; }
    set phase(value) { this.status = value; }
    transcriptRuns() { return []; }
    transcript() { return this.text; }
    historyCount() { return this.historyCountValue; }
    browsingHistory() { return this.browsingValue; }
    async shells() { return [{ name: 'sh', path: '/bin/sh' }]; }
    async open(path) { this.shellPath = path; this.openCalls++; }
    async stop(result = 'closed') { this.stopCalls++; this.stopResults.push(result); }
    needsResendConfirmation(line) { return !!line && this.uncertainLine === line; }
    async send(line) { this.sendCalls.push(line); }
    async sendKey(key) { this.sendKeyCalls.push(key); }
    async sendScript(text) { this.scriptCalls.push(text); }
    reconnect() { this.reconnectCalls++; }
    clearScreen() { this.text = ''; this.emit(); }
    historyUp(currentLine) {
      this.historyUpArgs.push(currentLine);
      if (this.historyUpValue === undefined) return undefined;
      this.browsingValue = true;
      return this.historyUpValue;
    }
    historyDown() {
      this.historyDownArgs.push(true);
      if (this.historyDownValue === undefined) return undefined;
      this.browsingValue = false;
      return this.historyDownValue;
    }
    async rename(value) {
      this.renameCalls.push(value);
      if (this.renameHandler !== undefined) return await this.renameHandler(value);
      return true;
    }
    static async retryClosures(host, session) {
      retryCalls.push({ host, session });
      const pending = retryQueue.shift();
      if (pending !== undefined) await pending;
    }
    emit() { this.changed(); }
    emitReady(text) {
      this.status = 'ready';
      this.writable = true;
      this.pending = false;
      this.text = text;
      this.emit();
    }
    emitExited(code) {
      this.status = 'exited';
      this.exitCode = code;
      this.writable = false;
      this.pending = false;
      this.emit();
    }
  }
  return {
    setTimeout, clearTimeout,
    MobileTerminalClient: FakeClient, dialogMaterial: () => ({}),
    terminalCleanup: cleanup,
    retryCalls,
    retryQueue,
    FrameCallback: class {},
    Edge: { Bottom: 'bottom' },
    ScrollSource: { DRAG: 0, FLING: 1, SCROLL_BAR: 4, SCROLL_BAR_FLING: 5, OTHER_USER_INPUT: 3, SCROLLER: 6 },
    ScrollAlign: { AUTO: 'AUTO', START: 'START', CENTER: 'CENTER', END: 'END' },
    KeyCode: { KEYCODE_DPAD_UP: 2012, KEYCODE_DPAD_DOWN: 2013 },
    KeyType: { Down: 0, Up: 1 },
    $r: name => name,
    getContext: () => ({}),
    localizedOr: (_ctx, _id, fallback) => fallback,
    nativeFontList: () => 'monospace'
  };
}

function makePanel(Harness) {
  const h = new Harness();
  h.page = '';
  h.sessionId = 'S';
  h.hostId = '';
  h.watchToken = 0; h.agents = []; h.bundle = ''; h.bundleStatus = '';
  h.terminalSize = 13;
  h.terminalFamily = '';
  h.shellOptions = []; h.shellToken = 0; h.shellMode = '';
  h.tabs = [];
  h.activeId = '';
  h.editingId = '';
  h.renameDraft = '';
  h.renameError = '';
  h.renaming = false;
  h.phase = 'idle';
  h.exitCode = undefined;
  h.transcript = '';
  h.directory = '';
  h.line = '';
  h.multiEditor = { getCaretOffset: () => ({ index: 0 }), caretPosition: () => {} };
  h.editor = { getCaretOffset: () => ({ index: 0 }), caretPosition: () => {} };
  h.recallToken = 0;
  h.draftVersion = 0;
  h.composing = false;
  h.canWrite = false;
  h.waiting = false;
  h.historyCount = 0;
  h.browsing = false;
  h.renameToken = 0;
  h.fitToken = 0; h.fitTimer = -1;
  h.cleanupPending = 0;
  h.cleanupBusy = false;
  h.cleanupStop = undefined;
  h.cleanupToken = 0;
  h.cleanupHost = '';
  h.cleanupSession = '';
  h.serial = 0;
  h.titleSerial = 0;
  h.followEnd = true;
  h.scrollCalls = 0;
  h.readingToken = 0;
  h.movingTab = '';
  h.position = 0;
  h.end = true;
  h.transcriptScroller = {
    scrollEdge: () => { h.scrollCalls++; h.end = true; },
    scrollTo: ({yOffset}) => { h.position = yOffset; h.end = false; },
    currentOffset: () => ({yOffset: h.position}),
    isAtEnd: () => h.end
  };
  h.tabScrollToken = 0;
  h.tabScrollCalls = [];
  h.tabScrollFrames = [];
  h.tabScroller = {
    scrollToIndex: (index, smooth, align) => {
      h.tabScrollCalls.push({ index, smooth, align });
    }
  };
  h.getUIContext = () => ({
    postFrameCallback: frame => { h.tabScrollFrames.push(frame); }
  });
  return h;
}

function flushFrames(h, limit = h.tabScrollFrames.length) {
  let remaining = limit;
  while (h.tabScrollFrames.length > 0 && remaining > 0) {
    h.tabScrollFrames.shift().onFrame(0);
    remaining--;
  }
}

async function runLogic(source) {
  const instances = [];
  const sandbox = makeSandbox(instances);
  const Harness = buildHarness(source, sandbox);
  const fresh = () => makePanel(Harness);

  {
    const h = fresh();
    const timers = new Map();
    const prior = [sandbox.setTimeout, sandbox.clearTimeout];
    let id = 0;
    sandbox.setTimeout = fn => { timers.set(++id, fn); return id; };
    sandbox.clearTimeout = key => timers.delete(key);
    h.alive = true; h.terminalSize = 13;
    const ui = h.getUIContext();
    h.getUIContext = () => ({ ...ui, vp2px: x => x*3, fp2px: x => x*3,
      getMeasureUtils: () => ({ measureText: ({textContent}) => 24*textContent.length }) });
    h.handleAction();
    const grids = [];
    const first = h.activeTab();
    first.client.fitViewport = (...grid) => grids.push(grid);
    h.recordOutputArea({width: 389, height: 349});
    const stale = timers.get(id);
    h.recordOutputArea({width: 389, height: 189});
    assert.equal(timers.size, 1);
    stale(); assert.equal(grids.length, 0);
    timers.get(id)(); timers.clear();
    assert.deepEqual(grids, [[45, 8]]);
    h.hostId = 'remote';
    h.recordOutputArea({width:389,height:229});
    const interrupted = timers.get(id);
    h.keyboardOpen = true;
    h.onTerminalKeyboardChanged();
    interrupted();
    h.recordOutputArea({width:389,height:109});
    h.applyMeasuredToTab(first);
    assert.equal(timers.size,0);
    assert.deepEqual(grids,[[45,8]],'IME must not resize a remote PTY');
    h.keyboardOpen = false;
    h.onTerminalKeyboardChanged();
    h.recordOutputArea({width:389,height:349});
    assert.equal(timers.size,1);
    timers.get(id)(); timers.clear();
    assert.deepEqual(grids,[[45,8],[45,16]],'fit only the settled viewport');
    h.hostId = '';
    h.recordOutputArea({width: 389, height: 349});
    const late = timers.get(id);
    h.aboutToDisappear();
    assert.equal(timers.size, 0);
    late(); assert.equal(grids.length, 2);
    [sandbox.setTimeout, sandbox.clearTimeout] = prior;
    instances.length = 0;
  }
  {
    const h = fresh();
    const info = {id:'model-id',title:'live',control:'agent'};
    let push, cancelled = 0, enabled = false;
    h.canMinimize = () => true;
    h.source = {
      watch(id, update) { assert.equal(id,'S'); push=update; return () => cancelled++; },
      async bundle(on) {
        if (on === undefined) return enabled ? 'on' : 'off';
        enabled = on; return 'applied';
      }
    };
    h.aboutToAppear(); await settle();
    assert.equal(h.bundle,'off');
    await h.changeBundle();
    assert.equal(h.bundle,'on');
    push([info]);
    await h.changeBundle();
    assert.ok(enabled, 'must not unload active roster');
    assert.equal(instances.length,0,'passive until explicit selection');
    h.viewAgent(info); h.viewAgent(info);
    assert.equal(h.tabs.length,1);
    const c = h.activeClient();
    assert.equal(c.agentId,info.id);
    assert.equal(c.openCalls,1);
    c.control='agent'; c.emitReady('screen');
    h.startRename();
    assert.equal(h.editingId,h.activeId);
    h.setRenameDraft(h.activeId,'编译输出');
    h.confirmRename();
    await settle();
    assert.equal(h.activeTab().title,'编译输出');
    assert.equal(h.activeTab().agentId,info.id);
    assert.equal(c.control,'agent');
    assert.deepEqual(c.renameCalls,['编译输出']);
    c.control='user'; c.canReturn=true; c.emitReady('screen');
    const handBacks=[];
    c.handBack=async flag => { handBacks.push(flag);return flag?'returned':'needs-confirmation'; };
    await h.returnToAgent(true);
    assert.equal(handBacks.length,0);
    await h.returnToAgent(false);
    assert.equal(h.confirmReturn,h.activeId);
    await h.returnToAgent(true);
    assert.deepEqual(handBacks,[false,true]);
    h.release();
    assert.equal(cancelled,1);
    push([info]);
    assert.equal(h.agents.length,0,'stale roster rejected');
    h.viewAgent(info); assert.equal(h.tabs.length,0);
    instances.length=0;
  }

  instances.length = 0;
  // 精确 targetAgentId：首个有效 watch 列表精确命中才自动打开一次，不抢焦点、不重开、不发命令。
  {
    const h = fresh();
    h.targetAgentId = 'model-target';
    let push = () => {};
    let listed = 0;
    h.canMinimize = () => true;
    h.source = {
      watch(id, update) { assert.equal(id, 'S'); listed++; push = update; return () => {}; },
      async bundle() { return 'off'; }
    };
    h.aboutToAppear();
    await settle();
    assert.equal(listed, 1, 'watch registered on first mount');
    assert.equal(h.tabs.length, 0, 'target never opens before watch list');
    const decoy = { id: 'model-other', title: 'model-target', control: 'agent' };
    const target = { id: 'model-target', title: 'Agent 标题', control: 'agent' };
    const other = { id: 'model-second', title: '第二个', control: 'agent' };
    push([decoy]);
    assert.equal(h.tabs.length, 0, 'title alone never matches target');
    push([decoy, target, other]);
    assert.equal(h.tabs.length, 0, 'target only considered in the first valid watch list');
    push([]);
    assert.equal(h.tabs.length, 0);
  }
  {
    const h = fresh();
    h.targetAgentId = 'model-target';
    let push = () => {};
    h.canMinimize = () => true;
    h.source = {
      watch(_id, update) { push = update; return () => {}; },
      async bundle() { return 'off'; }
    };
    h.aboutToAppear();
    await settle();
    assert.equal(h.tabs.length, 0);
    const target = { id: 'model-target', title: 'Agent 标题', control: 'agent' };
    const other = { id: 'model-second', title: '另一个', control: 'agent' };
    push([other, target]);
    const opened = h.tabs.filter(tab => tab.agentId === 'model-target');
    assert.equal(opened.length, 1, 'exact target opens once');
    assert.equal(h.tabs.length, 1, 'non-target rows never open');
    assert.equal(h.activeId, opened[0].id, 'first target open activates its tab');
    const client = opened[0].client;
    assert.ok(client);
    assert.equal(client.agentId, 'model-target');
    assert.equal(client.openCalls, 1);
    assert.deepEqual(client.sendCalls, [], 'target open never sends commands');
    assert.deepEqual(client.sendKeyCalls, [], 'target open never sends keys');
    assert.deepEqual(client.scriptCalls, [], 'target open never sends scripts');
    assert.equal(client.stopCalls, 0);
    const targetTabId = opened[0].id;
    push([other, target]);
    push([target, other]);
    assert.equal(h.tabs.length, 1, 'repeat push never reopens');
    assert.equal(client.openCalls, 1);
    assert.equal(h.activeId, targetTabId, 'repeat push keeps active target tab');
    h.viewAgent(other);
    await settle();
    const others = h.tabs.filter(tab => tab.agentId === 'model-second');
    assert.equal(others.length, 1);
    const otherTabId = others[0].id;
    const otherClient = others[0].client;
    const otherOpens = otherClient.openCalls;
    assert.equal(h.activeId, otherTabId);
    push([target, other]);
    assert.equal(h.tabs.length, 2, 'repeat push opens no duplicate tab');
    assert.equal(client.openCalls, 1);
    assert.equal(otherClient.openCalls, otherOpens);
    assert.equal(h.activeId, otherTabId, 'repeat push never steals focus');
    assert.deepEqual(client.sendCalls, []);
    assert.deepEqual(otherClient.sendCalls, []);
  }
  // 没有目标时不自动打开任何代理终端。
  {
    instances.length = 0;
    const h = fresh();
    h.targetAgentId = '';
    let push = () => {};
    h.canMinimize = () => true;
    h.source = {
      watch(_id, update) { push = update; return () => {}; },
      async bundle() { return 'off'; }
    };
    h.aboutToAppear();
    await settle();
    push([{ id: 'model-target', title: 'Agent 标题', control: 'agent' }]);
    await settle();
    assert.equal(h.tabs.length, 0, 'no target never auto opens');
    assert.equal(instances.length, 0);
  }

  // 默认空闲，不自动分配；手动打开后才有第一个终端。
  {
    const h = fresh();
    assert.equal(h.tabs.length, 0);
    assert.equal(h.activeTab(), undefined);
    assert.equal(h.canStart(), true);
    h.handleAction();
    await settle();
    assert.equal(h.tabs.length, 1);
    assert.equal(instances.length, 1);
    assert.equal(instances[0].openCalls, 1);
    assert.equal(h.tabs[0].title, '终端 1');
  }

  {
    const h = fresh();
    h.toggleShells();
    h.sessionId = 'S2';
    h.onTargetChanged();
    await settle();
    assert.equal(h.shellOptions.length, 0, 'ignore stale discovery');
    h.toggleShells();
    await settle();
    assert.equal(h.tabs.length, 0);
    h.launchShell({name:'other', path:'/unknown'});
    assert.equal(h.tabs.length, 0);
    h.launchShell(h.shellOptions[0]);
    assert.equal(h.activeTab().client.shellPath, '/bin/sh');
    assert.equal(h.shellMode, '');
    const tab = h.activeTab();
    h.restartActive(tab);
    assert.equal(tab.client.shellPath, '/bin/sh');
    h.startTerminal();
    assert.equal(h.activeTab().client.shellPath, '');
  }

  const Shelf = runInNewContext(stripTypeScriptTypes(sliceBlock(source, 'class MobileTerminalShelf {')) + '\nMobileTerminalShelf', {});
  for (const mismatch of ['', 'hostId', 'sessionId', 'revision', 'scope', 'release']) {
    instances.length = 0;
    const shelf = new Shelf();
    const h = fresh();
    let dismissed = 0;
    const owner = { shelf, revision: 7, canMinimize: () => true, dismiss: () => { dismissed++; } };
    Object.assign(h, owner);
    h.aboutToAppear();
    assert.equal(instances.length, 0);
    h.startTerminal();
    const a = instances[0];
    a.emitReady('first');
    h.setActiveLine('unsent');
    h.startTerminal();
    const b = instances[1];
    b.emitReady('second');
    h.setActiveLine('echo marker');
    h.submit(h.activeId);
    h.renaming = true;
    h.minimize();
    assert.equal(shelf.tabs.length, 0);
    h.renaming = false;
    h.minimize();
    h.aboutToDisappear();
    assert.equal(shelf.tabs.length, 2);
    assert.equal(dismissed, 1);
    assert.equal(a.stopCalls + b.stopCalls, 0);
    b.acknowledged++;
    b.emitReady('completed in background');
    assert.equal(h.transcript, '');
    const next = Object.assign(fresh(), owner);
    if (mismatch === 'scope') next.canMinimize = () => false;
    else if (mismatch === 'release') shelf.release();
    else if (mismatch) next[mismatch] = mismatch === 'revision' ? 8 : 'other';
    next.aboutToAppear();
    assert.equal(shelf.tabs.length, 0);
    assert.equal(instances.length, 2);
    assert.equal(b.sendCalls.length, 1, 'restoring must never reissue input');
    if (mismatch) {
      assert.equal(next.tabs.length, 0, 'no recovery across ' + mismatch);
      assert.equal(a.stopCalls + b.stopCalls, 2);
    } else {
      assert.equal(next.tabs.length, 2);
      assert.equal(next.activeClient(), b);
      assert.equal(next.transcript, 'completed in background');
      assert.equal(next.line, '');
      b.emitReady('updated');
      assert.equal(next.transcript, 'updated');
      next.selectTab(next.tabs[0].id);
      assert.equal(next.line, 'unsent');
      next.startTerminal();
      assert.equal(next.activeId, 'terminal-3');
      next.aboutToDisappear();
      assert.equal(a.stopCalls + b.stopCalls, 2);
    }
  }

  // 目标代理已在 shelf：恢复后切到对应 tab，不新建客户端、不重开。
  {
    instances.length = 0;
    const shelf = new Shelf();
    const owner = { shelf, revision: 5, canMinimize: () => true, dismiss: () => {} };
    const first = Object.assign(fresh(), owner);
    const target = { id: 'model-target', title: 'Agent 标题', control: 'agent' };
    const other = { id: 'model-second', title: '另一个', control: 'agent' };
    let firstPush = () => {};
    first.source = {
      watch(_id, update) { firstPush = update; return () => {}; },
      async bundle() { return 'off'; }
    };
    first.aboutToAppear();
    firstPush([target, other]);
    first.viewAgent(target);
    const targetClient = first.activeTab().client;
    targetClient.emitReady('target ready');
    first.viewAgent(other);
    const otherClient = first.activeTab().client;
    otherClient.emitReady('other ready');
    assert.equal(first.tabs.length, 2);
    assert.equal(first.activeId, first.tabs[1].id);
    first.minimize();
    assert.equal(shelf.tabs.length, 2);
    const restored = Object.assign(fresh(), owner);
    restored.targetAgentId = 'model-target';
    let restoredPush = () => {};
    restored.source = {
      watch(_id, update) { restoredPush = update; return () => {}; },
      async bundle() { return 'off'; }
    };
    const mounted = instances.length;
    restored.aboutToAppear();
    assert.equal(restored.tabs.length, 2, 'shelf tabs restored first');
    const expected = restored.tabs.find(tab => tab.agentId === 'model-target');
    assert.ok(expected);
    restoredPush([target, other]);
    await settle();
    assert.equal(restored.tabs.length, 2, 'shelf hit opens no new tab');
    assert.equal(instances.length, mounted, 'shelf hit opens no new client');
    assert.equal(restored.activeId, expected.id, 'shelf hit selects the target tab');
    assert.equal(targetClient.openCalls, 1);
    assert.equal(otherClient.openCalls, 1);
    assert.deepEqual(targetClient.sendCalls, []);
    assert.deepEqual(otherClient.sendCalls, []);
  }

  // Returning to the source toolDetail parks live tabs without dismiss or process loss.
  {
    instances.length = 0;
    const shelf = new Shelf();
    const h = fresh();
    let dismissed = 0;
    const owner = { shelf, revision: 3, canMinimize: () => true, dismiss: () => { dismissed++; } };
    Object.assign(h, owner);
    assert.equal(shelf.parkForReturn, undefined);
    h.aboutToAppear();
    assert.equal(typeof shelf.parkForReturn, 'function', 'mount registers return hook');
    assert.equal(shelf.parkForReturn(), true, 'empty panel parks trivially');
    assert.equal(dismissed, 0);
    h.startTerminal();
    const a = instances[0];
    a.emitReady('first');
    h.setDraft(h.tabs[0].id, 'unsent one');
    h.startTerminal();
    const b = instances[1];
    b.emitReady('second');
    h.setDraft(h.tabs[1].id, 'unsent two');
    h.renaming = true;
    assert.equal(shelf.parkForReturn(), false, 'renaming refuses parking');
    assert.equal(h.tabs.length, 2);
    assert.equal(shelf.tabs.length, 0);
    h.renaming = false;
    h.editingId = h.tabs[0].id;
    assert.equal(shelf.parkForReturn(), false, 'open rename editor refuses parking');
    assert.equal(h.editingId, '', 'first back exits the name editor');
    assert.equal(h.tabs[1].line, 'unsent two');
    h.confirmReturn = h.tabs[1].id;
    assert.equal(shelf.parkForReturn(), false);
    assert.equal(h.confirmReturn, '');
    h.shellMode = 'ready';
    assert.equal(shelf.parkForReturn(), false);
    assert.equal(h.shellMode, '');
    h.canMinimize = () => false;
    assert.equal(shelf.parkForReturn(), false, 'scope mismatch refuses parking');
    assert.equal(h.tabs.length, 2);
    assert.equal(dismissed, 0);
    h.canMinimize = () => true;
    assert.equal(shelf.parkForReturn(), true);
    assert.equal(h.tabs.length, 0);
    assert.equal(h.activeId, '');
    assert.equal(dismissed, 0, 'parking must not dismiss the panel');
    assert.equal(shelf.tabs.length, 2);
    assert.equal(shelf.active, 'terminal-2');
    assert.equal(shelf.tabs[0].line, 'unsent one');
    assert.equal(shelf.tabs[1].line, 'unsent two');
    assert.equal(shelf.tabs[0].client, a);
    assert.equal(shelf.tabs[1].client, b);
    assert.equal(a.stopCalls + b.stopCalls, 0, 'parking keeps live processes');
    a.emitReady('after park');
    assert.equal(shelf.tabs[0].transcript, 'first', 'parked tabs detach from the old panel');
    assert.equal(shelf.parkForReturn(), true, 'nothing left to park');
    assert.equal(shelf.tabs.length, 2);

    // The next panel owns the hook; the old panel disappearing must not unbind it.
    const next = Object.assign(fresh(), owner);
    next.aboutToAppear();
    assert.equal(next.tabs.length, 2);
    assert.equal(next.activeId, 'terminal-2');
    assert.equal(next.activeClient(), b);
    assert.equal(next.transcript, 'second');
    assert.equal(next.line, 'unsent two');
    next.selectTab(next.tabs[0].id);
    assert.equal(next.line, 'unsent one');
    assert.equal(b.sendCalls.length + a.sendCalls.length, 0, 'restore never reissues input');
    const nextHook = shelf.parkForReturn;
    h.aboutToDisappear();
    assert.equal(shelf.parkForReturn, nextHook, 'old panel must not unbind new panel');
    assert.equal(shelf.tabs.length, 0, 'restored shelf is empty');
    assert.equal(next.tabs.length, 2);
    assert.equal(a.stopCalls + b.stopCalls, 0);
    next.startTerminal();
    const c = instances[2];
    c.emitReady('third');
    assert.equal(shelf.parkForReturn(), true);
    assert.equal(next.tabs.length, 0);
    assert.equal(shelf.tabs.length, 3);
    assert.equal(shelf.active, 'terminal-3');
    assert.equal(dismissed, 0);
    assert.equal(a.stopCalls + b.stopCalls + c.stopCalls, 0);
    next.aboutToDisappear();
    assert.equal(shelf.parkForReturn, undefined, 'last panel unregisters its own hook');
    assert.equal(shelf.tabs.length, 3, 'disappear keeps parked tabs');
    assert.equal(a.stopCalls + b.stopCalls + c.stopCalls, 0);
    const third = Object.assign(fresh(), owner);
    third.aboutToAppear();
    assert.equal(third.tabs.length, 3);
    assert.equal(third.activeId, 'terminal-3');
    third.aboutToDisappear();
    assert.equal(a.stopCalls + b.stopCalls + c.stopCalls, 3, 'explicit close still stops clients');
  }

  // Switching buffers invalidates frozen output and its search snapshot.
  {
    instances.length=0;
    const h=fresh();
    h.startTerminal();
    const client=instances[0];
    client.screenVersion=1;
    client.emitReady('temporary');
    const tab=h.activeTab();
    tab.followEnd=false;
    tab.readingY=127;
    h.findTab=tab.id;
    h.findPage={text:'temporary'};
    h.page='terminalFind';
    client.screenVersion=2;
    client.emitReady('primary');
    assert.equal(h.findPage,undefined);
    assert.equal(h.page,'');
    assert.equal(tab.readingY,0);
    assert.equal(h.transcript,'primary');
    assert.equal(h.followEnd,true);
    h.release();
  }

  // A tool can only refocus an already attached tab in its own live session.
  {
    instances.length=0;
    const shelf=new Shelf();
    const owner={shelf,revision:7,canMinimize:()=>true,dismiss(){}};
    const h=Object.assign(fresh(),owner);
    h.aboutToAppear();
    h.startTerminal();
    h.startTerminal();
    const [a,b]=instances;
    a.matchesTerminal=id=>id==='target-a';
    b.matchesTerminal=id=>id==='target-b';
    a.emitReady('first'); b.emitReady('second');
    h.minimize(); h.aboutToDisappear();
    const last=shelf.active;
    assert.equal(shelf.terminalTitle('target-a',shelf.session,shelf.host,7),shelf.tabs[0].title);
    assert.equal(shelf.terminalTitle('target-b',shelf.session,shelf.host,7),shelf.tabs[1].title);
    assert.equal(shelf.terminalTitle('target-b',shelf.session,shelf.host,9),'');
    assert.equal(shelf.terminalTitle('missing',shelf.session,shelf.host,7),'');
    assert.equal(shelf.active,last,'title lookup cannot focus a tab');
    for(const args of [['target-a','other',shelf.host,7],['target-a',shelf.session,'other',7],
      ['target-a',shelf.session,shelf.host,8],['unknown',shelf.session,shelf.host,7]]) {
      assert.equal(shelf.focusTerminal(...args),false);
      assert.equal(shelf.active,last);
    }
    assert.equal(shelf.focusTerminal('target-a',shelf.session,shelf.host,7),true);
    assert.notEqual(shelf.active,last);
    const restored=Object.assign(fresh(),owner);
    restored.aboutToAppear();
    assert.equal(restored.activeClient(),a);
    assert.equal(restored.transcript,'first');
    assert.equal(instances.length,2);
    assert.equal(a.sendCalls.length+b.sendCalls.length,0);
    restored.aboutToDisappear();
  }
  {
    const h=fresh(), watch=[], closed=[];
    h.source={watch(id,push){watch.push({id,push});return ()=>closed.push(id);},async bundle(){return 'off';}};
    h.canMinimize=()=>true;
    h.aboutToAppear();
    h.sessionId='new';
    h.onTargetChanged();
    assert.deepEqual(closed,['S']);
    assert.equal(watch.at(-1).id,'new');
    watch[0].push([{id:'stale'}]);
    assert.deepEqual(Array.from(h.agents),[]);
    h.observe();
    assert.deepEqual(closed,['S','new']);
    h.aboutToDisappear();
    assert.deepEqual(closed,['S','new','new']);
  }
  // Non-following tabs hold a stable reading snapshot, including across a panel remount.
  {
    instances.length = 0;
    const h = fresh();
    const shelf = new Shelf();
    const owner = { shelf, revision: 4, canMinimize: () => true, dismiss() {} };
    Object.assign(h, owner);
    h.startTerminal();
    const a = instances[0];
    a.emitReady('old');
    flushFrames(h);
    h.end = false;
    h.position = 310;
    h.beginMove(sandbox.ScrollSource.SCROLLER);
    h.recordPosition();
    assert.equal(h.followEnd, true, 'layout is not a drag');
    h.beginMove(sandbox.ScrollSource.DRAG);
    h.recordPosition();
    assert.equal(h.followEnd, false);
    a.emitReady('after wrap');
    assert.equal(h.transcript, 'old', 'reading snapshot must not change');
    assert.equal(h.newer, true);
    h.startTerminal();
    const b = instances[1];
    b.emitReady('another');
    flushFrames(h);
    h.position = 0;
    h.selectTab('terminal-1');
    flushFrames(h);
    assert.equal(h.position, 310, 'tab resumes at original offset');
    h.minimize();
    h.aboutToDisappear();
    a.emitReady('new tail');
    const next = Object.assign(fresh(), owner);
    next.aboutToAppear();
    flushFrames(next);
    assert.equal(next.position, 310);
    assert.equal(next.transcript, 'old');
    assert.equal(next.newer, true);
    next.resumeOutput();
    assert.equal(next.transcript, 'new tail');
    assert.equal(next.followEnd, true);
    assert.equal(next.newer, false);
    next.selectTab('terminal-2');
    next.position = 42;
    next.end = false;
    next.beginMove(sandbox.ScrollSource.FLING);
    next.recordPosition();
    const before = next.scrollCalls;
    flushFrames(next);
    assert.equal(next.scrollCalls, before, 'late frame cannot resume following');
    assert.equal(next.position, 42);
    b.emitReady('replacement');
    next.end = true;
    next.beginMove(sandbox.ScrollSource.DRAG);
    next.recordPosition();
    assert.equal(next.transcript, 'replacement');
    assert.equal(next.followEnd, true);
    next.end = false;
    next.beginMove(sandbox.ScrollSource.SCROLL_BAR);
    next.recordPosition();
    next.clearDisplay();
    assert.equal(next.transcript, '');
    assert.equal(next.followEnd, true);
    next.aboutToDisappear();
  }

  {
    const h = fresh();
    h.hostId = 'remote';
    h.handleAction();
    await settle();
    const tab = h.tabs[0], client = tab.client;
    client.emitReady('test');
    let caret = 1;
    h.editor = {getCaretOffset:()=>({index:caret}),caretPosition:v=>{caret=v;}};
    h.setDraft(tab.id,'a🚀b');
    h.moveDraft(tab.id,'→');
    assert.equal(caret,3);
    h.moveDraft(tab.id,'←');
    assert.equal(caret,1);
    h.moveDraft(tab.id,'End');
    assert.equal(caret,4);
    h.moveDraft(tab.id,'Home');
    assert.equal(caret,0);
    h.moveDraft('stale','clear');
    assert.equal(tab.line,'a🚀b');
    const sent = [];
    client.sendKey = async key=>sent.push(key);
    h.terminalKey(tab.id,'Ctrl+C');
    h.remoteKeysFor=tab.id;
    h.terminalKey('stale','Enter');
    assert.deepEqual(sent,[]);
    tab.submitted = tab.line;
    h.terminalKey(tab.id,'Tab');
    assert.deepEqual(sent,['Tab']);
    client.acknowledged++;
    client.emitReady('ready');
    assert.equal(tab.line,'a🚀b','ack must not clear a different draft');
    h.moveDraft(tab.id,'clear');
    assert.equal(h.line,'');
    assert.equal(client.sendCalls.length,0);
    h.release();
  }

  {
    const h = fresh();
    h.handleAction();
    await settle();
    const tab = h.activeTab(), client = tab.client;
    h.alive = true;
    let confirmation;
    h.getUIContext = () => ({showAlertDialog: value => {confirmation = value;}});
    client.emitReady('prompt');
    client.uncertainLine = 'echo once';
    h.setDraft(tab.id,'echo once');
    h.runAction(tab.id);
    assert.equal(client.sendCalls.length,0);
    assert.equal(h.runLabel(tab.id),'app.string.mobile_terminal_resend');
    confirmation.buttons[0].action();
    assert.equal(h.line,'echo once');
    h.submit(tab.id);
    h.setDraft(tab.id,'changed');
    confirmation.buttons[1].action();
    assert.equal(client.sendCalls.length,0);
    h.setDraft(tab.id,'echo once');
    h.submit(tab.id);
    client.screenVersion = 7;
    confirmation.buttons[1].action();
    assert.equal(client.sendCalls.length,0);
    h.runAction(tab.id);
    confirmation.buttons[1].action();
    confirmation.buttons[1].action();
    assert.deepEqual(client.sendCalls,['echo once']);
    h.release();
    instances.length=0;
  }
  // 切换保留输出、草稿、待确认和历史；旧 onChange 与回包不串标签；ack 只清对应命令。
  {
    instances.length = 0;
    const h = fresh();
    h.handleAction();
    await settle();
    const first = h.tabs[0];
    const c1 = first.client;
    c1.directory = '/work';
    c1.historyCountValue = 2;
    c1.emitReady('first output');
    h.setDraft(first.id, 'draft one');
    h.startTerminal();
    await settle();
    assert.equal(h.tabs.length, 2);
    const second = h.tabs[1];
    const c2 = second.client;
    assert.equal(h.activeId, second.id);
    c2.emitReady('second output');
    h.setDraft(second.id, 'cmd two');
    h.submit(second.id);
    assert.equal(c2.sendCalls[0], 'cmd two');
    assert.equal(second.submitted, 'cmd two');
    c2.pending = true;
    c2.emit();
    assert.equal(h.waiting, true);

    h.selectTab(first.id);
    assert.equal(h.activeId, first.id);
    assert.equal(h.line, 'draft one');
    assert.equal(h.transcript, 'first output');
    assert.equal(h.directory, '/work');
    assert.equal(h.historyCount, 2);
    assert.equal(h.waiting, false);
    // 旧标签的 onChange 迟到不得覆盖当前草稿。
    h.setDraft(second.id, 'stale second');
    assert.equal(h.line, 'draft one');
    assert.equal(second.line, 'cmd two');
    // 非活动标签的待确认与输出保留，且不得改动活动状态。
    c2.text = 'second output more';
    c2.emit();
    assert.equal(h.transcript, 'first output');
    assert.equal(h.line, 'draft one');
    const reconnect = h.reconnectAction(first);
    let reattached = 0;
    first.client.reconnect = () => { reattached++; };
    reconnect();
    assert.equal(reattached,1);
    assert.equal(h.line,'draft one');
    h.selectTab(second.id);
    reconnect();
    assert.equal(reattached,1,'stale reconnect after switching tabs');
    assert.equal(h.waiting, true);
    assert.equal(h.transcript, 'second output more');
    h.selectTab(first.id);
    // 在等待期间写入的新草稿与已提交命令不同，ack 只能清掉对应的已确认命令。
    h.selectTab(second.id);
    h.setDraft(second.id, 'cmd two changed');
    c2.pending = false;
    c2.acknowledged = 1;
    c2.emit();
    assert.equal(second.line, 'cmd two changed', 'ack must not clear a different draft');
    assert.equal(h.line, 'cmd two changed');
    h.selectTab(first.id);
    assert.equal(h.line, 'draft one', 'inactive ack must not touch active draft');
    assert.equal(h.transcript, 'first output');

    c1.historyUpValue = 'prev command';
    h.recallPrevious();
    assert.equal(h.line, 'prev command');
    assert.equal(first.line, 'prev command');
    assert.equal(c1.sendCalls.length, 0);
    c1.historyDownValue = 'draft one';
    h.recallNext();
    assert.equal(h.line, 'draft one');
    assert.equal(first.line, 'draft one');
    h.clearDisplay();
    assert.equal(h.transcript, '');
    assert.equal(second.transcript.length > 0, true);
    c1.emitReady('again');
    assert.equal(h.transcript, 'again');
  }

  // 重命名：空值/超长校验、取消、确认、后端失败与异常均保留明确错误，不串到其他标签。
  {
    instances.length = 0;
    const h = fresh();
    h.handleAction();
    await settle();
    const first = h.tabs[0];
    const client = first.client;
    client.emitReady('ready');
    h.startRename();
    assert.equal(h.editingId, first.id);
    assert.equal(h.renameDraft, '终端 1');
    assert.equal(h.renameError, '');
    h.setRenameDraft(first.id, '   ');
    h.confirmRename();
    assert.equal(h.renameError, 'empty');
    assert.equal(client.renameCalls.length, 0);
    h.setRenameDraft(first.id, 'x'.repeat(121));
    h.confirmRename();
    assert.equal(h.renameError, 'long');
    assert.equal(client.renameCalls.length, 0);
    h.setRenameDraft(first.id, '  改名后  ');
    assert.equal(h.renameError, '');
    h.confirmRename();
    assert.equal(h.renaming, true);
    assert.equal(client.renameCalls[0], '改名后');
    await settle();
    assert.equal(h.renaming, false);
    assert.equal(first.title, '改名后');
    assert.equal(h.editingId, '');
    // 未修改标题不发请求。
    h.startRename();
    h.confirmRename();
    assert.equal(client.renameCalls.length, 1);
    assert.equal(h.editingId, '');
    // 后端校验失败。
    h.startRename();
    client.renameHandler = () => false;
    h.setRenameDraft(first.id, '失败标题');
    h.confirmRename();
    await settle();
    assert.equal(h.renameError, 'failed');
    assert.equal(first.title, '改名后');
    assert.equal(h.editingId, first.id);
    assert.equal(h.renaming, false);
    h.setRenameDraft(first.id, '重试标题');
    assert.equal(h.renameError, '');
    // 请求异常同样提示失败，取消不提交且清状态。
    client.renameHandler = () => Promise.reject(new Error('offline'));
    h.confirmRename();
    await settle();
    assert.equal(h.renameError, 'failed');
    h.cancelRename();
    assert.equal(h.editingId, '');
    assert.equal(h.renameDraft, '');
    assert.equal(h.renameError, '');
    client.renameHandler = () => true;
    h.startRename();
    h.setRenameDraft(first.id, '请求中');
    const pending = Promise.withResolvers();
    client.renameHandler = () => pending.promise;
    h.confirmRename();
    assert.equal(h.renaming, true);
    h.startTerminal();
    assert.equal(h.tabs.length, 1, 'renaming blocks new terminal');
    h.cancelRename();
    assert.equal(h.editingId, first.id, 'cancel is ignored while pending');
    pending.resolve(true);
    await settle();
    assert.equal(first.title, '请求中');
    assert.equal(h.editingId, '');
  }

  // 关闭当前终端保留其他标签；关闭失败保留并重试；最后一个关闭后可重新打开。
  {
    instances.length = 0;
    const h = fresh();
    h.handleAction();
    await settle();
    const first = h.tabs[0];
    first.client.emitReady('one');
    h.startTerminal();
    await settle();
    const second = h.tabs[1];
    const c2 = second.client;
    c2.emitReady('two');
    h.closeActive();
    assert.equal(c2.stopCalls, 1);
    c2.status = 'stopping';
    c2.emit();
    assert.equal(h.phase, 'stopping');
    c2.status = 'closed';
    c2.emit();
    assert.equal(h.tabs.length, 1);
    assert.equal(h.activeId, first.id);
    assert.equal(h.transcript, 'one');
    assert.equal(h.phase, 'ready');

    // 关闭失败：保留标签并允许再次关闭。
    const c1 = first.client;
    h.closeActive();
    assert.equal(c1.stopCalls, 1);
    c1.status = 'closeFailed';
    c1.writable = false;
    c1.emit();
    assert.equal(h.tabs.length, 1);
    assert.equal(h.phase, 'closeFailed');
    assert.equal(h.canStart(), false);
    h.closeActive();
    assert.equal(c1.stopCalls, 2, 'close failure must allow retry');
    c1.status = 'stopping';
    c1.emit();
    c1.status = 'closed';
    c1.emit();
    assert.equal(h.tabs.length, 0);
    assert.equal(h.activeId, '');
    assert.equal(h.phase, 'idle');
    assert.equal(h.canStart(), true);
    h.handleAction();
    await settle();
    assert.equal(h.tabs.length, 1);
    assert.equal(h.tabs[0].title, '终端 3');
    assert.equal(h.tabs[0].client.openCalls, 1);
  }

  // 单会话上限 8 个；空会话不允许创建。
  {
    instances.length = 0;
    const h = fresh();
    h.sessionId = '';
    h.startTerminal();
    assert.equal(h.tabs.length, 0);
    h.sessionId = 'S';
    for (let i = 0; i < 10; i++) h.startTerminal();
    await settle();
    assert.equal(h.tabs.length, 8);
    assert.equal(instances.length, 8);
    assert.equal(h.tabs[7].title, '终端 8');
  }

  // 关闭浮窗（release）与目标变化释放全部客户端并忽略迟到回调。
  {
    instances.length = 0;
    const h = fresh();
    h.startTerminal();
    h.startTerminal();
    h.startTerminal();
    await settle();
    const oldClients = instances.slice();
    const oldTabs = Array.from(h.tabs);
    h.sessionId = 'S2';
    h.hostId = 'host-2';
    h.onTargetChanged();
    assert.equal(h.tabs.length, 0);
    assert.equal(h.activeId, '');
    assert.equal(h.phase, 'idle');
    for (const client of oldClients) assert.equal(client.stopCalls, 1);
    oldClients[0].emitReady('late output');
    assert.equal(h.tabs.length, 0);
    assert.equal(h.transcript, '');
    h.sessionId = 'S3';
    h.startTerminal();
    await settle();
    const current = h.tabs[0];
    const currentClient = current.client;
    currentClient.emitReady('current');
    h.aboutToDisappear();
    assert.equal(h.tabs.length, 0);
    assert.equal(currentClient.stopCalls, 1);
    currentClient.emitReady('after release');
    assert.equal(h.tabs.length, 0);
    assert.equal(h.phase, 'idle');
    assert.equal(oldTabs.length, 3);
  }

  // 新建终端（含第 4 个之后）滚到选中项，旧回调被令牌拦截，逐帧输出不触发滚动。
  {
    instances.length = 0;
    const h = fresh();
    for (let i = 0; i < 5; i++) h.startTerminal();
    await settle();
    assert.equal(h.tabs.length, 5);
    assert.equal(h.tabScrollFrames.length, 5);
    h.tabScrollFrames[0].onFrame(0);
    assert.equal(h.tabScrollCalls.length, 0, 'stale creation frame ignored');
    flushFrames(h);
    assert.equal(h.tabScrollCalls.length, 1);
    assert.deepEqual(h.tabScrollCalls[0], { index: 4, smooth: false, align: 'AUTO' });
    assert.equal(h.activeId, h.tabs[4].id);

    // 点选半露出标签：只认最新一次选择回调。
    h.tabScrollFrames.length = 0;
    h.tabScrollCalls.length = 0;
    h.selectTab(h.tabs[1].id);
    h.selectTab(h.tabs[2].id);
    assert.equal(h.tabScrollFrames.length, 2);
    h.tabScrollFrames[0].onFrame(0);
    assert.equal(h.tabScrollCalls.length, 0, 'old selection callback ignored');
    flushFrames(h);
    assert.deepEqual(h.tabScrollCalls, [{ index: 2, smooth: false, align: 'AUTO' }]);

    // 输出帧、等待状态和手动草稿均不得触发标签滚动。
    h.tabScrollFrames.length = 0;
    h.tabScrollCalls.length = 0;
    h.tabs[2].client.emitReady('line one');
    h.tabs[1].client.emitReady('other line');
    h.tabs[2].client.text = 'line one more';
    h.tabs[2].client.pending = true;
    h.tabs[2].client.emit();
    h.setDraft(h.tabs[2].id, 'draft stays');
    assert.equal(h.tabScrollFrames.length, 0, 'stream output must not schedule tab scroll');
    assert.equal(h.tabScrollCalls.length, 0);
    assert.equal(h.line, 'draft stays');
    assert.equal(h.activeId, h.tabs[2].id);
  }

  // 重命名变宽成功后滚到选中项；失败与取消不滚动。
  {
    instances.length = 0;
    const h = fresh();
    for (let i = 0; i < 4; i++) h.startTerminal();
    await settle();
    h.tabScrollFrames.length = 0;
    h.tabScrollCalls.length = 0;
    const target = h.tabs[1];
    h.selectTab(target.id);
    flushFrames(h);
    h.tabScrollCalls.length = 0;

    h.startRename();
    h.setRenameDraft(target.id, '一个明显变宽的终端名称');
    target.client.renameHandler = () => false;
    h.confirmRename();
    await settle();
    assert.equal(h.renameError, 'failed');
    assert.equal(h.tabScrollFrames.length, 0, 'failed rename does not scroll');

    target.client.renameHandler = () => true;
    h.setRenameDraft(target.id, '一个明显变宽的终端名称');
    h.confirmRename();
    await settle();
    assert.equal(target.title, '一个明显变宽的终端名称');
    assert.equal(h.editingId, '');
    assert.equal(h.tabScrollFrames.length, 1);
    flushFrames(h);
    assert.deepEqual(h.tabScrollCalls, [{ index: 1, smooth: false, align: 'CENTER' }]);
  }

  // 关闭当前标签切换到后继标签时滚到新的选中项，关闭前的旧选择回调失效。
  {
    instances.length = 0;
    const h = fresh();
    for (let i = 0; i < 4; i++) h.startTerminal();
    await settle();
    h.tabScrollFrames.length = 0;
    h.tabScrollCalls.length = 0;
    h.selectTab(h.tabs[2].id);
    assert.equal(h.tabScrollFrames.length, 1);
    const closing = h.tabs[2];
    const successor = h.tabs[3].id;
    closing.client.status = 'closed';
    closing.client.emit();
    assert.equal(h.tabs.length, 3);
    assert.equal(h.activeId, successor);
    assert.equal(h.tabs[2].id, successor);
    assert.equal(h.tabScrollFrames.length, 2);
    h.tabScrollFrames[0].onFrame(0);
    assert.equal(h.tabScrollCalls.length, 0, 'pending select frame ignored after close');
    flushFrames(h);
    assert.deepEqual(h.tabScrollCalls, [{ index: 2, smooth: false, align: 'AUTO' }]);

    // 释放/切换目标后，已排队回调不得再操作滚动。
    h.tabScrollFrames.length = 0;
    h.tabScrollCalls.length = 0;
    h.selectTab(h.tabs[0].id);
    assert.equal(h.tabScrollFrames.length, 1);
    h.onTargetChanged();
    h.tabScrollCalls.length = 0;
    flushFrames(h);
    assert.equal(h.tabScrollCalls.length, 0, 'released panel ignores queued scroll');
  }

  // idle/closed 无内容不显示无效工具栏；有输出或历史才显示，错误/uncertain 仍有完整状态文案。
  {
    instances.length = 0;
    const h = fresh();
    assert.equal(h.phase, 'idle');
    assert.equal(h.showHistoryToolbar(), false, 'idle hides toolbar');
    h.phase = 'closed';
    h.transcript = 'stale output';
    h.historyCount = 2;
    assert.equal(h.showHistoryToolbar(), false, 'closed hides toolbar');
    h.phase = 'idle';
    h.transcript = '';
    h.historyCount = 0;
    h.handleAction();
    await settle();
    assert.equal(h.phase, 'starting');
    assert.equal(h.showHistoryToolbar(), false, 'empty starting hides toolbar');
    const first = h.tabs[0];
    const client = first.client;
    client.emitReady('output');
    assert.equal(h.showHistoryToolbar(), true);
    h.clearDisplay();
    assert.equal(h.transcript, '');
    assert.equal(h.showHistoryToolbar(), false, 'cleared output with no history hides toolbar');
    client.emitReady('again');
    client.status = 'uncertain';
    client.emit();
    assert.equal(h.phase, 'uncertain');
    assert.equal(h.statusLabel(), 'app.string.mobile_terminal_uncertain');
    assert.equal(h.showHistoryToolbar(), true);
    client.status = 'closed';
    client.emit();
    assert.equal(h.phase, 'idle');
    assert.equal(h.showHistoryToolbar(), false);
  }

  // 终端主视图与更多页：page 双向切换、重命名与 shell 状态保护、挂起改名不提前结束。
  {
    instances.length = 0;
    const h = fresh();
    h.handleAction();
    await settle();
    const tab = h.tabs[0];
    const client = tab.client;
    client.emitReady('output');
    assert.equal(h.optionsOpen(), false);
    assert.equal(h.page, '');
    h.leaveOptions();
    assert.equal(h.page, '');
    h.startRename();
    h.leaveOptions();
    assert.equal(h.editingId, tab.id, 'leave from main view keeps rename editor');
    h.cancelRename();
    assert.equal(h.editingId, '');
    h.openOptions();
    assert.equal(h.optionsOpen(), true);
    assert.equal(h.page, 'terminalOptions');
    assert.equal(h.activeId, tab.id);
    assert.equal(h.tabs.length, 1);

    h.toggleShells();
    await settle();
    assert.equal(h.shellMode, 'ready');
    h.startRename();
    h.onPageChanged();
    assert.equal(h.editingId, tab.id, 'options page keeps rename editor');
    assert.equal(h.shellMode, 'ready', 'options page keeps shell list');
    h.page = '';
    h.onPageChanged();
    assert.equal(h.editingId, '', 'leaving options cancels rename');
    assert.equal(h.renameDraft, '');
    assert.equal(h.shellMode, '', 'leaving options hides shell options');
    assert.equal(h.shellOptions.length, 0);
    assert.equal(h.tabs.length, 1);
    assert.equal(client.stopCalls, 0);

    h.openOptions();
    h.startRename();
    h.leaveOptions();
    assert.equal(h.page, '');
    assert.equal(h.editingId, '', 'back from options cancels rename');
    assert.equal(h.optionsOpen(), false);
    h.openOptions();
    h.startRename();
    h.setRenameDraft(tab.id, '请求中');
    const pending = Promise.withResolvers();
    client.renameHandler = () => pending.promise;
    h.confirmRename();
    assert.equal(h.renaming, true);
    h.leaveOptions();
    assert.equal(h.page, '');
    assert.equal(h.editingId, tab.id, 'pending rename survives leaving options');
    h.openOptions();
    assert.equal(h.optionsOpen(), false, 'renaming refuses opening more page');
    assert.equal(h.page, '');
    pending.resolve(true);
    await settle();
    assert.equal(tab.title, '请求中');
    assert.equal(h.renaming, false);
    assert.equal(h.editingId, '');
    h.openOptions();
    assert.equal(h.optionsOpen(), true);
    h.release();
  }

  // 自然退出保留终态输出及退出码，禁止再输入或重连；用户可新建与关闭标签。
  {
    instances.length = 0;
    const h = fresh();
    h.handleAction();
    await settle();
    const exitedTab = h.tabs[0];
    const exited = exitedTab.client;
    exited.emitReady('$ echo bye\nbye\n$ ');
    const finalOutput = exited.text;
    exited.emitExited(7);
    assert.equal(h.tabs.length, 1, 'natural exit keeps the tab');
    assert.equal(h.activeId, exitedTab.id);
    assert.equal(h.phase, 'exited', 'panel adopts exited client phase');
    assert.equal(exitedTab.phase, 'exited');
    assert.equal(h.transcript, finalOutput, 'final output is retained');
    assert.equal(h.canWrite, false, 'exited terminal is not writable');
    assert.equal(exited.exitCode, 7, 'exit code stays available');

    h.setDraft(exitedTab.id, 'after exit');
    const sendsBefore = exited.sendCalls.length;
    const keysBefore = exited.sendKeyCalls.length;
    h.submit(exitedTab.id);
    h.remoteKeysFor = exitedTab.id;
    h.terminalKey(exitedTab.id, 'Enter');
    assert.equal(exited.sendCalls.length, sendsBefore, 'exited terminal sends no input');
    assert.equal(exited.sendKeyCalls.length, keysBefore, 'exited terminal sends no keys');
    const reconnect = h.reconnectAction(exitedTab);
    reconnect();
    assert.equal(exited.reconnectCalls, 0, 'exited terminal does not reconnect');

    h.startTerminal();
    await settle();
    assert.equal(h.tabs.length, 2, 'can create a new tab after exit');
    const liveTab = h.tabs[1];
    const live = liveTab.client;
    live.emitReady('live output');
    h.selectTab(exitedTab.id);
    assert.equal(h.phase, 'exited');
    assert.equal(h.transcript, finalOutput, 'retained output survives tab switch');
    assert.equal(h.canWrite, false);
    h.submit(exitedTab.id);
    assert.equal(exited.sendCalls.length, sendsBefore, 'no input after returning to exited tab');
    reconnect();
    assert.equal(exited.reconnectCalls, 0, 'no reconnect after returning to exited tab');

    h.closeActive();
    assert.equal(exited.stopCalls, 1, 'explicit close stops exited client');
    exited.status = 'closed';
    exited.emit();
    assert.equal(h.tabs.length, 1);
    assert.equal(h.activeId, liveTab.id);
    assert.equal(h.transcript, 'live output');
    assert.equal(h.phase, 'ready');
    h.aboutToDisappear();
    assert.equal(h.tabs.length, 0, 'release still removes remaining tabs');
    assert.equal(live.stopCalls, 1);
  }

  // 退出码 0/缺省均保留；断连与失败不当作自然退出；显式释放移除已退出标签。
  {
    instances.length = 0;
    const h = fresh();
    h.startTerminal();
    await settle();
    const zeroTab = h.tabs[0];
    const zero = zeroTab.client;
    zero.emitReady('zero output');
    zero.emitExited(0);
    assert.equal(zero.exitCode, 0, 'zero exit code is kept');
    assert.equal(h.phase, 'exited');
    assert.equal(h.transcript, 'zero output');
    assert.equal(zero.stopCalls, 0, 'natural exit does not stop the client');

    h.startTerminal();
    await settle();
    const unknownTab = h.tabs[1];
    const unknown = unknownTab.client;
    unknown.emitReady('unknown output');
    unknown.emitExited(undefined);
    assert.equal(unknown.exitCode, undefined, 'missing exit code stays undefined');
    assert.equal(h.phase, 'exited');
    assert.equal(h.transcript, 'unknown output');

    h.selectTab(zeroTab.id);
    assert.equal(h.phase, 'exited');
    assert.equal(h.transcript, 'zero output', 'inactive exited tab keeps its own output');

    h.startTerminal();
    await settle();
    const brokenTab = h.tabs[2];
    const broken = brokenTab.client;
    broken.emitReady('before drop');
    broken.status = 'disconnected';
    broken.writable = false;
    broken.emit();
    assert.equal(h.phase, 'disconnected', 'disconnect stays distinct from exit');
    assert.notEqual(h.phase, 'exited');
    assert.equal(broken.exitCode, undefined);
    assert.equal(h.transcript, 'before drop');
    h.reconnectAction(brokenTab)();
    assert.equal(broken.reconnectCalls, 1, 'disconnected tab still reconnects');
    broken.status = 'failed';
    broken.emit();
    assert.equal(h.phase, 'failed', 'failure stays distinct from exit');
    assert.notEqual(h.phase, 'exited');
    assert.equal(broken.reconnectCalls, 1);

    h.aboutToDisappear();
    assert.equal(h.tabs.length, 0, 'explicit release removes exited tabs');
    assert.equal(zero.stopCalls, 1);
    assert.equal(unknown.stopCalls, 1);
    assert.equal(broken.stopCalls, 1);
    assert.equal(h.phase, 'idle');
    assert.equal(h.transcript, '');
  }

  // 切换会话显式释放已退出标签，不把旧退出状态带入新会话。
  {
    instances.length = 0;
    const h = fresh();
    h.startTerminal();
    await settle();
    const exited = h.tabs[0].client;
    exited.emitReady('final line');
    exited.emitExited(5);
    assert.equal(h.tabs.length, 1);
    h.sessionId = 'S2';
    h.hostId = 'host-2';
    h.onTargetChanged();
    assert.equal(h.tabs.length, 0, 'session switch releases exited tab');
    assert.equal(exited.stopCalls, 1, 'session switch stops exited client');
    assert.equal(h.phase, 'idle');
    assert.equal(h.transcript, '', 'switch does not keep old terminal output');
    assert.equal(h.activeTab(), undefined);

    h.startTerminal();
    await settle();
    const freshTab = h.tabs[0];
    const freshClient = freshTab.client;
    assert.notEqual(freshClient, exited);
    assert.equal(freshTab.phase, 'starting');
    freshClient.emitReady('new session');
    assert.equal(h.phase, 'ready');
    assert.equal(h.transcript, 'new session');
    h.release();
    assert.equal(freshClient.stopCalls, 1);
  }

  // 关闭未确认重试：挂载加载、按主机与会话计数、换目标重订、卸载退订与显式重试。
  {
    sandbox.terminalCleanup.reset();
    instances.length = 0;
    sandbox.terminalCleanup.setCount('', 'S', 2);
    sandbox.terminalCleanup.setCount('remote', 'S', 1);
    sandbox.terminalCleanup.setCount('', 'other', 3);
    const h = fresh();
    h.hostId = '';
    h.sessionId = 'S';
    h.aboutToAppear();
    assert.equal(sandbox.terminalCleanup.opened, 1, 'mount opens cleanup store');
    assert.equal(h.cleanupPending, 2, 'count scoped to host and session');
    assert.equal(sandbox.terminalCleanup.listenerCount(), 1, 'mount subscribes cleanup');
    h.startTerminal();
    await settle();
    assert.equal(h.tabs.length, 1, 'normal tab remains usable');
    assert.equal(h.cleanupBlocked(), true, 'starting manual tab blocks batch cleanup');
    h.retryCleanup();
    assert.equal(sandbox.retryCalls.length, 0, 'starting manual tab must not batch retry');
    h.tabs[0].agentId = 'agent-owned';
    assert.equal(h.cleanupBlocked(), false, 'agent tab does not block manual cleanup');
    h.tabs[0].agentId = '';
    assert.equal(h.cleanupBlocked(), true, 'starting manual tab still blocks');
    h.tabs[0].client.emitReady('ready');
    assert.equal(h.cleanupBlocked(), false, 'ready manual tab allows batch cleanup');
    const pendingRetry = Promise.withResolvers();
    sandbox.retryQueue.push(pendingRetry.promise);
    h.retryCleanup();
    assert.equal(h.cleanupBusy, true);
    assert.deepEqual(sandbox.retryCalls, [{ host: '', session: 'S' }], 'retry uses mounted target');
    h.retryCleanup();
    assert.equal(sandbox.retryCalls.length, 1, 'in-flight retry is deduplicated');
    sandbox.terminalCleanup.setCount('', 'S', 0);
    sandbox.terminalCleanup.notify();
    assert.equal(h.cleanupPending, 0, 'in-flight entries are excluded');
    pendingRetry.resolve();
    await settle();
    assert.equal(h.cleanupBusy, false);
    sandbox.terminalCleanup.setCount('', 'S', 1);
    sandbox.terminalCleanup.notify();
    assert.equal(h.cleanupPending, 1, 'failed entry stays retryable');
    const failed = Promise.withResolvers();
    sandbox.retryQueue.push(failed.promise);
    h.retryCleanup();
    failed.reject(new Error('offline'));
    await settle();
    assert.equal(h.cleanupBusy, false, 'failed retry unlocks');
    assert.equal(h.cleanupPending, 1, 'failed retry keeps pending entry');
    h.hostId = 'remote';
    h.sessionId = 'S';
    h.onTargetChanged();
    assert.equal(h.cleanupPending, 1, 'target change rebinds exact host and session');
    assert.equal(sandbox.terminalCleanup.listenerCount(), 1, 'old subscription replaced');
    const callsBefore = sandbox.retryCalls.length;
    h.cleanupHost = 'other';
    h.retryCleanup();
    assert.equal(sandbox.retryCalls.length, callsBefore, 'host mismatch blocks retry');
    h.cleanupHost = 'remote';
    h.cleanupSession = 'other';
    h.retryCleanup();
    assert.equal(sandbox.retryCalls.length, callsBefore, 'session mismatch blocks retry');
    h.cleanupSession = 'S';
    h.retryCleanup();
    assert.deepEqual(sandbox.retryCalls.slice(callsBefore), [{ host: 'remote', session: 'S' }]);
    await settle();
    h.aboutToDisappear();
    assert.equal(sandbox.terminalCleanup.listenerCount(), 0, 'unmount unsubscribes');
    sandbox.terminalCleanup.reset();
  }

  // 手动标签关闭中/关闭失败优先标签重试；标签清空后遗留记录才可批量重试，且在途不重复触发。
  {
    sandbox.terminalCleanup.reset();
    instances.length = 0;
    sandbox.terminalCleanup.setCount('', 'S', 1);
    const h = fresh();
    h.hostId = '';
    h.sessionId = 'S';
    h.aboutToAppear();
    h.startTerminal();
    await settle();
    const tab = h.tabs[0];
    tab.client.emitReady('one');
    assert.equal(h.cleanupBlocked(), false, 'ready manual tab leaves batch cleanup available');
    h.closeActive();
    assert.equal(tab.client.stopCalls, 1);
    tab.client.status = 'stopping';
    tab.client.emit();
    assert.equal(h.phase, 'stopping');
    assert.equal(h.cleanupBlocked(), true, 'stopping manual tab blocks batch cleanup');
    h.retryCleanup();
    assert.equal(sandbox.retryCalls.length, 0, 'stopping manual tab must not batch retry');
    assert.equal(h.cleanupBusy, false, 'blocked batch retry stays idle');
    tab.client.status = 'closeFailed';
    tab.client.emit();
    assert.equal(h.phase, 'closeFailed');
    assert.equal(h.cleanupBlocked(), true, 'closeFailed manual tab blocks batch cleanup');
    h.retryCleanup();
    assert.equal(sandbox.retryCalls.length, 0, 'closeFailed manual tab must not batch retry');
    assert.equal(h.cleanupPending, 1, 'failed tab keeps pending entry for tab retry first');
    h.closeActive();
    assert.equal(tab.client.stopCalls, 2, 'close failure still retries through the tab');
    tab.client.status = 'closed';
    tab.client.emit();
    assert.equal(h.tabs.length, 0, 'confirmed close removes the failed tab');
    assert.equal(h.cleanupBlocked(), false, 'no manual tabs left to block batch cleanup');
    sandbox.terminalCleanup.setCount('', 'S', 1);
    sandbox.terminalCleanup.notify();
    assert.equal(h.cleanupPending, 1, 'orphan retry entry appears after failed tab is gone');
    const pendingRetry = Promise.withResolvers();
    sandbox.retryQueue.push(pendingRetry.promise);
    h.retryCleanup();
    assert.equal(h.cleanupBusy, true);
    assert.deepEqual(sandbox.retryCalls, [{ host: '', session: 'S' }], 'orphan cleanup retries without failed tab');
    sandbox.terminalCleanup.setCount('', 'S', 2);
    sandbox.terminalCleanup.notify();
    assert.equal(h.cleanupPending, 2, 'remaining entries stay visible while retry is in flight');
    h.retryCleanup();
    assert.equal(sandbox.retryCalls.length, 1, 'batch retry does not re-trigger while in flight');
    pendingRetry.resolve();
    await settle();
    assert.equal(h.cleanupBusy, false, 'batch retry unlocks after completion');
    h.aboutToDisappear();
    sandbox.terminalCleanup.reset();
  }

  // 本机多行草稿：换行插入、按钮显式运行、键盘只提交单行、旧标签延迟点击、ACK 与历史、切标签。
  {
    instances.length = 0;
    const h = fresh();
    h.hostId = '';
    h.handleAction();
    await settle();
    const first = h.tabs[0];
    const c1 = first.client;
    c1.emitReady('first ready');
    assert.equal(h.canWrite, true);
    let caret = 0;
    h.multiEditor = {
      getCaretOffset: () => ({ index: caret }),
      caretPosition: (v) => { caret = v; }
    };
    h.setDraft(first.id, 'echohi');
    caret = 4;
    h.insertNewline(first.id);
    assert.equal(h.line, 'echo\nhi', 'newline inserted at caret');
    assert.equal(first.line, 'echo\nhi');
    assert.equal(caret, 5, 'caret moves after inserted newline');
    assert.equal(h.draftMultiline(), true);
    assert.equal(h.lineCount(), 2);
    h.setDraft(first.id, 'echo one\necho two');
    assert.equal(h.runLabel(first.id), 'app.string.mobile_terminal_run_lines', 'multiline run label');
    h.submit(first.id);
    assert.equal(c1.sendCalls.length, 0, 'enter must not send multiline draft');
    assert.equal(c1.scriptCalls.length, 0, 'enter must not run multiline script');
    assert.equal(first.submitted, '', 'enter must not mark multiline submitted');
    h.runAction(first.id);
    assert.equal(c1.sendCalls.length, 0, 'run button sends multiline through script channel');
    assert.deepEqual(c1.scriptCalls, ['echo one\necho two']);
    assert.equal(first.submitted, 'echo one\necho two');
    h.setDraft(first.id, 'old one\nold two');
    h.startTerminal();
    await settle();
    const second = h.tabs[1];
    const c2 = second.client;
    c2.emitReady('second ready');
    assert.equal(h.activeId, second.id);
    h.setDraft(second.id, 'echo second');
    assert.equal(h.runLabel(second.id), 'app.string.mobile_terminal_run', 'single line run label');
    const c1Sends = c1.sendCalls.length;
    const c1Scripts = c1.scriptCalls.length;
    const c2Sends = c2.sendCalls.length;
    const c2Scripts = c2.scriptCalls.length;
    h.runAction(first.id);
    h.submit(first.id);
    h.insertNewline(first.id);
    assert.equal(second.line, 'echo second', 'stale newline click ignored');
    assert.equal(c1.sendCalls.length, c1Sends, 'stale click never sends on old tab');
    assert.equal(c1.scriptCalls.length, c1Scripts, 'stale click never runs on old tab');
    assert.equal(c2.sendCalls.length, c2Sends, 'stale click never sends on active tab');
    assert.equal(c2.scriptCalls.length, c2Scripts, 'stale click never runs on active tab');
    assert.equal(second.submitted, '');
    h.submit(second.id);
    assert.deepEqual(c2.sendCalls, ['echo second'], 'keyboard submits single line');
    assert.equal(second.submitted, 'echo second');
    h.setDraft(second.id, 'echo third');
    h.runAction(second.id);
    assert.deepEqual(c2.sendCalls, ['echo second', 'echo third'], 'run button submits single line');
    assert.equal(c2.scriptCalls.length, 0, 'single line run does not use sendScript');
    c2.pending = true;
    c2.emit();
    assert.equal(h.waiting, true);
    c2.pending = false;
    c2.acknowledged++;
    c2.emit();
    assert.equal(second.line, '', 'ack clears the matching submitted draft');
    assert.equal(h.line, '');
    assert.equal(h.waiting, false);
    h.selectTab(first.id);
    assert.equal(h.line, 'old one\nold two', 'tab switch keeps multiline draft');
    assert.equal(first.line, 'old one\nold two');
    c1.historyUpValue = 'echo previous';
    h.recallPrevious();
    assert.equal(h.line, 'echo previous', 'history recall replaces draft');
    assert.equal(first.line, 'echo previous');
    assert.equal(c1.sendCalls.length, c1Sends, 'history recall never sends');
    h.setDraft(first.id, 'old one\nold two');
    h.runAction(first.id);
    assert.deepEqual(c1.scriptCalls, ['echo one\necho two', 'old one\nold two'], 'multiline run uses sendScript once');
    assert.equal(c1.sendCalls.length, c1Sends, 'multiline run button never uses send');
    assert.equal(c1.scriptCalls.length, c1Scripts + 1);
    h.setDraft(first.id, 'old one\nold two edited');
    c1.acknowledged++;
    c1.emit();
    assert.equal(first.line, 'old one\nold two edited', 'ack must not clear an edited multiline draft');
    assert.equal(h.line, 'old one\nold two edited');
    h.setDraft(first.id, 'echo previous');
    h.submit(first.id);
    assert.deepEqual(c1.sendCalls, ['echo previous'], 'keyboard submits single line after recall');
    assert.equal(c1.scriptCalls.length, c1Scripts + 1);
    h.release();
  }

  // 本地手动终端：编辑键行历史快捷、草稿往返、光标末尾与切标签/续编防串写。
  {
    instances.length = 0;
    const h = fresh();
    h.hostId = '';
    h.handleAction();
    await settle();
    const first = h.tabs[0];
    const c1 = first.client;
    c1.emitReady('ready');
    let caret = 2;
    const caretWrites = [];
    h.multiEditor = {
      getCaretOffset: () => ({ index: caret }),
      caretPosition: (value) => { caret = value; caretWrites.push(value); }
    };
    h.tabScrollFrames.length = 0;
    const takeFrames = () => {
      const frames = h.tabScrollFrames.slice();
      h.tabScrollFrames.length = 0;
      return frames;
    };
    h.setDraft(first.id, 'draft keep');
    assert.equal(h.historyKeysVisible(first.id), false, 'history keys hidden without history');
    c1.historyCountValue = 2;
    c1.browsingValue = false;
    c1.emitReady('ready two');
    assert.equal(h.historyCount, 2);
    assert.equal(h.historyKeysVisible(first.id), true, 'history keys shown with history');
    assert.equal(h.canRecallPrevious(first.id), true);
    assert.equal(h.canRecallNext(first.id), false, 'down disabled before browsing');
    const sends = c1.sendCalls.length;
    const scripts = c1.scriptCalls.length;
    c1.historyUpValue = 'echo previous command';
    h.recallPrevious(first.id);
    assert.equal(h.line, 'echo previous command', 'up fills previous command');
    assert.equal(first.line, 'echo previous command');
    assert.deepEqual(c1.historyUpArgs, ['draft keep'], 'up hands current draft for restoration');
    assert.equal(h.browsing, true, 'browsing state follows client');
    assert.equal(h.canRecallNext(first.id), true, 'down enabled while browsing');
    const upFrames = takeFrames();
    assert.equal(caretWrites.length, 0, 'caret waits for next frame');
    for (const frame of upFrames) frame.onFrame(0);
    assert.equal(caret, 'echo previous command'.length, 'history fill moves caret to end');
    assert.equal(caretWrites.length, 1);
    assert.equal(c1.sendCalls.length, sends, 'history shortcut never sends');
    assert.equal(c1.scriptCalls.length, scripts, 'history shortcut never runs script');
    c1.historyDownValue = 'draft keep';
    c1.browsingValue = true;
    h.recallNext(first.id);
    assert.equal(h.line, 'draft keep', 'down restores original draft');
    assert.equal(first.line, 'draft keep');
    assert.equal(h.browsing, false, 'leaving history clears browsing state');
    for (const frame of takeFrames()) frame.onFrame(0);
    assert.equal(caret, 'draft keep'.length, 'restored draft caret at end');
    assert.equal(c1.sendCalls.length, sends, 'draft restoration never sends');

    c1.historyUpValue = 'echo stale place';
    h.recallPrevious(first.id);
    const staleTabFrames = takeFrames();
    h.startTerminal();
    await settle();
    assert.equal(h.activeId, h.tabs[1].id);
    h.tabScrollFrames.length = 0;
    const beforeStale = caretWrites.length;
    for (const frame of staleTabFrames) frame.onFrame(0);
    assert.equal(caretWrites.length, beforeStale, 'late caret must not write after tab switch');
    h.selectTab(first.id);
    h.tabScrollFrames.length = 0;
    h.setDraft(first.id, 'draft for stale click');
    c1.historyUpValue = 'should stay';
    h.recallPrevious(h.tabs[1].id);
    assert.equal(h.line, 'draft for stale click', 'stale history button ignored');
    assert.equal(takeFrames().length, 0, 'stale history click schedules nothing');

    c1.historyUpValue = 'echo recalled';
    h.recallPrevious(first.id);
    const continuationFrames = takeFrames();
    assert.equal(h.line, 'echo recalled');
    h.onDraftChanged(first.id, 'echo recalled more', undefined);
    h.onDraftChanged(first.id, 'echo recalled', undefined);
    const beforeEdit = caretWrites.length;
    for (const frame of continuationFrames) frame.onFrame(0);
    assert.equal(caretWrites.length, beforeEdit, 'late caret must ignore user edits');

    h.setDraft(first.id, 'draft next');
    c1.historyUpValue = 'echo first';
    h.recallPrevious(first.id);
    const olderFrames = takeFrames();
    c1.historyUpValue = 'echo second';
    h.recallPrevious(first.id);
    const newerFrames = takeFrames();
    for (const frame of olderFrames) frame.onFrame(0);
    assert.equal(caretWrites.length, beforeEdit, 'superseded recall frame ignored');
    for (const frame of newerFrames) frame.onFrame(0);
    assert.equal(caret, 'echo second'.length, 'latest recall sets caret');
    h.release();
  }

  // 本地手动终端：物理键盘单行无修饰上下键回看，不动多行/IME/远程/代理且不发送。
  {
    instances.length = 0;
    const h = fresh();
    h.hostId = '';
    h.handleAction();
    await settle();
    const tab = h.tabs[0];
    const client = tab.client;
    client.historyCountValue = 1;
    client.browsingValue = false;
    client.emitReady('ready');
    let caret = 0;
    const caretWrites = [];
    h.multiEditor = {
      getCaretOffset: () => ({ index: caret }),
      caretPosition: (value) => { caret = value; caretWrites.push(value); }
    };
    h.tabScrollFrames.length = 0;
    const takeFrames = () => {
      const frames = h.tabScrollFrames.slice();
      h.tabScrollFrames.length = 0;
      return frames;
    };
    const key = (type, keyCode, modifiers, metaKey) => ({
      type, keyCode, keyText: '', keySource: 0, deviceId: 0, metaKey: metaKey ?? 0, timestamp: 0,
      intentionCode: 0, stopPropagation: () => {},
      getModifierKeyState: names => names.some(name => (modifiers ?? []).includes(name))
    });
    const up = (modifiers, metaKey, type = 0) => key(type, 2012, modifiers, metaKey);
    const down = (modifiers) => key(0, 2013, modifiers, 0);
    h.setDraft(tab.id, 'draft keyboard');
    assert.equal(h.handleDraftKey(tab.id, up([], 0, 1)), false, 'key up is not consumed');
    assert.equal(h.line, 'draft keyboard');
    assert.equal(client.historyUpArgs.length, 0, 'key up must not recall');
    assert.equal(h.handleDraftKey(tab.id, up(['Shift'])), false, 'modified up ignored');
    assert.equal(h.handleDraftKey(tab.id, up(['Alt'])), false, 'alt up ignored');
    assert.equal(h.handleDraftKey(tab.id, up(['Ctrl'])), false, 'ctrl up ignored');
    assert.equal(h.handleDraftKey(tab.id, up([], 1)), false, 'meta-modified up ignored');
    assert.equal(h.line, 'draft keyboard', 'modified keys keep draft');
    assert.equal(client.historyUpArgs.length, 0);
    h.setDraft(tab.id, 'line one\nline two');
    assert.equal(h.handleDraftKey(tab.id, up([], 0)), false, 'multiline draft keeps arrow keys');
    assert.equal(h.line, 'line one\nline two', 'multiline draft untouched');
    assert.equal(client.historyUpArgs.length, 0);
    h.setDraft(tab.id, 'ni');
    h.onDraftChanged(tab.id, 'ni', { offset: 0, value: 'ni' });
    assert.equal(h.composing, true, 'preview text marks IME pre-edit');
    assert.equal(h.handleDraftKey(tab.id, up([], 0)), false, 'IME pre-edit keeps arrow keys');
    assert.equal(h.line, 'ni', 'IME pre-edit draft untouched');
    assert.equal(client.historyUpArgs.length, 0);
    assert.equal(h.handleDraftKey(tab.id, down([])), false, 'down ignored when not browsing');
    h.onDraftChanged(tab.id, '你', undefined);
    assert.equal(h.composing, false, 'committed IME text ends pre-edit');
    h.setDraft(tab.id, 'draft keyboard');
    client.historyUpValue = 'ls -la';
    client.browsingValue = false;
    assert.equal(h.handleDraftKey(tab.id, up([], 0)), true, 'plain up recalls history');
    assert.equal(h.line, 'ls -la', 'physical up fills history');
    assert.equal(tab.line, 'ls -la');
    assert.equal(client.browsingValue, true);
    assert.deepEqual(client.historyUpArgs, ['draft keyboard'], 'physical up preserves draft');
    for (const frame of takeFrames()) frame.onFrame(0);
    assert.equal(caret, 'ls -la'.length, 'physical recall moves caret to end');
    assert.equal(client.sendCalls.length, 0, 'physical recall never sends');
    assert.equal(client.scriptCalls.length, 0, 'physical recall never runs script');
    assert.equal(tab.submitted, '', 'physical recall never marks submitted');
    client.historyDownValue = 'draft keyboard';
    assert.equal(h.handleDraftKey(tab.id, down([])), true, 'plain down restores draft while browsing');
    assert.equal(h.line, 'draft keyboard', 'physical down restores draft');
    for (const frame of takeFrames()) frame.onFrame(0);
    assert.equal(caret, 'draft keyboard'.length, 'restored physical draft caret at end');
    assert.equal(client.sendCalls.length, 0, 'physical down never sends');

    h.setDraft(tab.id, 'remote draft');
    client.historyUpValue = 'remote history';
    client.historyCountValue = 1;
    h.hostId = 'remote';
    h.tabScrollFrames.length = 0;
    assert.equal(h.handleDraftKey(tab.id, up([], 0)), false, 'remote tab ignores history arrows');
    assert.equal(h.line, 'remote draft', 'remote draft untouched');
    h.hostId = '';
    tab.agentId = 'agent-1';
    assert.equal(h.handleDraftKey(tab.id, up([], 0)), false, 'agent tab ignores history arrows');
    assert.equal(h.line, 'remote draft', 'agent draft untouched');
    assert.equal(takeFrames().length, 0, 'blocked history arrows schedule nothing');
    tab.agentId = '';
    client.historyCountValue = 0;
    client.emit();
    assert.equal(h.historyCount, 0);
    h.setDraft(tab.id, 'no history');
    assert.equal(h.handleDraftKey(tab.id, up([], 0)), false, 'up without history keeps native behavior');
    assert.equal(h.line, 'no history', 'empty history draft untouched');
    assert.equal(client.sendCalls.length, 0, 'history keys never send');
    h.release();
  }
}

function verifyStatic(source, table) {
  const names = new Set(table.map(row => row.name));
  for (const row of table) assert.ok(row.name && typeof row.value === 'string' && row.value.length > 0, 'empty resource ' + row.name);
  for (const match of source.matchAll(/app\.string\.([A-Za-z0-9_]+)/g)) {
    assert.ok(names.has(match[1]), 'missing resource ' + match[1]);
  }
  for (const name of [
    'mobile_terminal_prev', 'mobile_terminal_next', 'mobile_terminal_clear',
    'mobile_terminal_prev_accessibility', 'mobile_terminal_next_accessibility', 'mobile_terminal_clear_accessibility',
    'mobile_terminal_default_title', 'mobile_terminal_new', 'mobile_terminal_limit_reached', 'mobile_terminal_limit_hint',
    'mobile_terminal_tab_accessibility', 'mobile_terminal_rename', 'mobile_terminal_rename_accessibility',
    'mobile_terminal_rename_placeholder', 'mobile_terminal_rename_confirm', 'mobile_terminal_rename_cancel',
    'mobile_terminal_rename_error_empty', 'mobile_terminal_rename_error_long', 'mobile_terminal_rename_error_failed',
    'mobile_terminal_more', 'mobile_terminal_more_accessibility', 'mobile_terminal_back',
    'mobile_terminal_cleanup_hint', 'mobile_terminal_cleanup_retry'
  ]) assert.ok(names.has(name), 'missing ' + name);
  assert.match(source, /const MAX_TERMINALS: number = 8;/);
  assert.match(source, /parkForReturn\?: \(\) => boolean = undefined;/, 'shelf exposes return parking hook');
  const disappear = sliceBlock(source, 'aboutToDisappear(): void');
  assert.match(disappear, /shelf\.parkForReturn === this\.parkHandler/, 'disappear only clears its own hook');
  assert.ok(disappear.includes('this.release();'), 'disappear still releases tabs');
  assert.match(source, /import \{ terminalCleanup \} from '\.\/MobileTerminalCleanup';/, 'cleanup singleton imported');
  assert.match(disappear, /this\.unbindCleanup\(\);/, 'unmount unsubscribes cleanup');
  assert.match(sliceBlock(source, 'private onTargetChanged(): void'), /this\.bindCleanup\(\);/, 'target change rebinds cleanup');
  assert.match(source, /MobileTerminalClient\.retryClosures\(this\.hostId, this\.sessionId\)/, 'retry calls live client guard');
  const blocked = sliceBlock(source, 'private cleanupBlocked(): boolean {');
  assert.match(blocked, /if \(tab\.agentId\) continue;/, 'only manual tabs block batch cleanup');
  assert.match(blocked,
    /tab\.phase === 'starting' \|\| tab\.phase === 'stopping' \|\| tab\.phase === 'closeFailed'/,
    'starting, stopping and closeFailed tabs block batch cleanup');
  assert.match(sliceBlock(source, 'private retryCleanup(): void'),
    /if \(this\.cleanupBlocked\(\)\) return;/, 'batch retry execution honors the manual tab guard');
  const notice = sliceBlock(source, 'CleanupNotice() {');
  assert.match(notice, /if \(\(this\.cleanupPending > 0 \|\| this\.cleanupBusy\)/, 'cleanup notice only renders with pending failures');
  assert.match(notice, /!this\.cleanupBlocked\(\)/, 'cleanup notice hides while a manual tab owns the retry');
  assert.match(notice, /mobile_terminal_cleanup_hint/, 'cleanup hint rendered');
  assert.match(notice, /mobile_terminal_cleanup_retry/, 'cleanup retry button rendered');
  assert.match(notice, /immersiveMaterialSupported\(\)/, 'retry button uses immersive material');
  assert.match(notice, /systemMaterial\(actionButtonMaterial\(/, 'retry button material applied');
  assert.match(notice, /this\.retryCleanup\(\)/, 'retry button triggers cleanup retry');
  assert.doesNotMatch(sliceBlock(source, 'private parkForReturn(): boolean'), /dismiss/, 'return parking never dismisses');
  assert.match(sliceBlock(source, 'private minimize(): void'), /if \(this\.park\(\)\) \{ this\.dismiss\(\); \}/, 'minimize reuses park then dismisses');
  const mount = sliceBlock(source, 'aboutToAppear(): void');
  assert.match(mount, /terminalCleanup\.open\(getContext\(this\)\);/, 'mount opens cleanup store');
  assert.match(mount, /this\.bindCleanup\(\);/, 'mount subscribes cleanup');
  assert.doesNotMatch(mount, /new MobileTerminalClient|startTerminal\(|openClient\(|\.send\(/, 'mount may only resume held clients');
  assert.ok(mount.indexOf('this.restoreTabs();') >= 0 && mount.indexOf('this.restoreTabs();') < mount.indexOf('this.observe(this.targetAgentId);'));
  const restore = sliceBlock(source, 'private restoreTabs(): void');
  assert.doesNotMatch(restore, /new MobileTerminalClient|startTerminal\(|openClient\(|\.send\(/);
  assert.match(restore, /shelf\.matches\(this.sessionId, this.hostId, this.revision\)/);
  assert.match(source, /mobile_terminal_minimize/);
  assert.match(source, /mobile_terminal_resume|this\.dismiss\(\)/);
  assert.match(source, /@Link @Watch\('onPageChanged'\) page: string;/, 'panel page link');
  assert.match(source, /private optionsOpen\(\): boolean \{\s*return this\.page === 'terminalOptions';\s*\}/, 'more page predicate');
  assert.match(source, /private openOptions\(\): void \{\s*if \(this\.renaming\) return;\s*this\.page = 'terminalOptions';\s*\}/, 'more entry guard');
  assert.match(source, /private leaveOptions\(\): void \{\s*if \(!this\.optionsOpen\(\)\) return;\s*if \(this\.editingId\.length > 0\) \{ this\.cancelRename\(\); \}\s*this\.page = '';\s*\}/, 'more back restores main view');
  assert.match(source, /private onPageChanged\(\): void \{[\s\S]*?this\.findPage = undefined;[\s\S]*?if \(this\.optionsOpen\(\)\) return;\s*if \(this\.editingId\.length > 0\) \{ this\.cancelRename\(\); \}\s*this\.hideShells\(\);\s*\}/, 'external page change closes editors and shells');
  const more = sliceBlock(source, 'MoreEntry() {');
  assert.match(more, /\.enabled\(!this\.renaming\)/, 'more entry disabled while renaming');
  assert.match(more, /accessibilityText\(\$r\('app\.string\.mobile_terminal_more_accessibility'\)\)/, 'more entry accessibility');
  assert.match(more, /\.onClick\(\(\): void => \{ this\.openOptions\(\); \}\)/, 'more entry opens options');
  const options = sliceBlock(source, 'TerminalOptions() {');
  assert.doesNotMatch(options, /mobile_terminal_back|leaveOptions\(\)/, 'duplicate back button removed from more page');
  const renameEditor=source.slice(source.indexOf('  RenameEditor(tabId:'),source.indexOf('      if (this.renameError.length > 0)'));
  assert.ok(renameEditor.includes('MobileSheetActions({ actionHeight: 36 })'));
  assert.equal(renameEditor.split('.systemMaterial(actionButtonMaterial(').length,3);
  assert.ok(options.includes('.enabled(this.renameAvailable())'));
  assert.ok(!options.includes('!this.activeTab()?.agentId'));
  assert.doesNotMatch(options, /Button\(\$r\('app\.string\.mobile_terminal_(rename|shell|prev|next|clear|reconnect)'\)/, 'options actions use full rows instead of old compact buttons');
  for (const handler of ['this.startRename()', 'this.toggleShells()', 'this.launchShell(shell)', 'this.recallPrevious()',
    'this.recallNext()', 'this.clearDisplay()', 'this.reconnectAction(this.activeTab())']) {
    assert.ok(options.includes(handler), 'missing option action ' + handler);
  }
  assert.ok((options.match(/\.constraintSize\(\{ minHeight: 52 \}\)/g) ?? []).length >= 8, 'option actions are full-height rows');
  assert.ok(options.includes('this.ShellOptions') === false && options.includes('this.ShellButton') === false, 'shell controls are inline rows');
  assert.ok(options.includes('this.changeBundle()'), 'agent feature toggle lives in more page');
  assert.match(options, /if \(this\.phase === 'ready' && this\.followEnd && !this\.confirmReturn\)/, 'refresh visibility guard');
  assert.match(options, /\.id\('mobile-terminal-refresh'\)/, 'refresh retained in more page');
  assert.match(options, /\.accessibilityText\(\$r\('app\.string\.mobile_terminal_refresh'\)\)/, 'refresh accessibility retained');
  assert.match(options, /\.onClick\(this\.reconnectAction\(this\.activeTab\(\)\)\)/, 'refresh reconnects active tab');
  const buildBlock = sliceBlock(source, 'build() {');
  assert.match(buildBlock, /Stack\(\{ alignContent: Alignment\.TopStart \}\)/, 'terminal panel uses stacked main and more views');
  assert.match(buildBlock, /this\.MoreEntry\(\)/, 'more entry reachable with and without tabs');
  assert.match(buildBlock, /this\.TerminalOptions\(\)/, 'more view mounted in panel');
  assert.ok(buildBlock.includes('this.CleanupNotice()'), 'cleanup retry available on main view');
  assert.ok(options.includes('this.CleanupNotice()'), 'cleanup retry available in options view');
  assert.match(buildBlock, /\.opacity\(this\.optionsOpen\(\) \? 0 : 1\)/, 'main view fades behind more page');
  assert.match(buildBlock, /\.hitTestBehavior\(this\.optionsOpen\(\) \|\| this\.findOpen\(\) \? HitTestMode\.BLOCK_DESCENDANTS : HitTestMode\.Default\)/, 'main view blocks input behind more page');
  assert.match(buildBlock, /\.clip\(true\)/, 'sliding views stay clipped');
  assert.match(options, /\.opacity\(this\.optionsOpen\(\) \? 1 : 0\)/, 'more page hidden until opened');
  assert.match(options, /\.hitTestBehavior\(this\.optionsOpen\(\) \? HitTestMode\.Default : HitTestMode\.BLOCK_DESCENDANTS\)/, 'hidden more page blocks input');
  assert.doesNotMatch(buildBlock, /this\.ShellButton\(\)|this\.ShellOptions\(\)|RefreshTerminal/, 'main view keeps only terminal output and status');
  assert.doesNotMatch(options, /RefreshTerminal/, 'legacy refresh helper removed');
  assert.match(source, /Text\('\+'\)/, 'plus button retained');
  assert.match(source, /\.maxLength\(TITLE_LIMIT\)/, 'rename input uses shared title limit');
  assert.match(source, /current\.rename\(value\)\.then\(\(ok: boolean\): void =>/, 'rename waits for backend boolean');
  assert.match(source, /private finishRename\([\s\S]*?tab\.title = value;[\s\S]*?this\.tabs = this\.tabs\.slice\(\);/, 'rename failure keeps title, success refreshes');
  assert.match(source, /accessibilityText\(\$r\('app\.string\.mobile_terminal_tab_accessibility', tab\.title\)\)/, 'tab accessibility');
  assert.match(source, /accessibilityText\(\$r\('app\.string\.mobile_terminal_rename_accessibility'\)\)/, 'rename entry accessibility');
  assert.match(source, /ForEach\(\[this\.activeId\], \(tabId: string\) =>/, 'composer keyed by active tab');
  assert.match(source, /if \(tabId !== this\.activeId\) return;/, 'stale draft guarded by tab id');
  assert.match(source, /tab\.id \+ ':' \+ tab\.title \+ ':' \+ tab\.phase/, 'tab chip key tracks title and status');
  const composer = sliceBlock(source, 'TerminalComposer(tabId: string) {');
  assert.equal((composer.match(/\.onSubmit\(\(\): void => \{ this\.submit\(tabId\); \}\)/g) ?? []).length, 2,
    'both composer inputs submit their own tab id from the keyboard');
  assert.doesNotMatch(composer, /\.onSubmit\(\(\): void => \{ this\.submit\(\); \}\)/, 'keyboard submit must carry tab id');
  assert.doesNotMatch(composer, /\.onSubmit\(\(\): void => \{ this\.submitScript\(tabId\); \}\)/, 'keyboard submit must not run scripts');
  assert.match(composer, /\.enterKeyType\(EnterKeyType\.Send\)/, 'composer keeps send keyboard action');
  assert.match(composer, /\.onClick\(\(\): void => \{ this\.runAction\(tabId\); \}\)/, 'run button uses runAction with tab id');
  assert.doesNotMatch(composer, /\.onClick\(\(\): void => \{ this\.submit\(tabId\); \}\)/, 'run button must not bypass runAction');
  assert.match(composer, /this\.runLabel\(tabId\)/, 'run label keyed by tab');
  assert.match(composer, /\.onChange\(\(value: string, previewText\?: PreviewText\): void => \{\s*this\.onDraftChanged\(tabId, value, previewText\);\s*\}\)/,
    'local draft callback tracks IME preview');
  assert.equal((composer.match(/\.onKeyPreIme\(\(event: KeyEvent\): boolean => this\.handleDraftKey\(tabId, event\)\)/g) ?? []).length, 1,
    'only local composer handles hardware history keys');
  const runAction = sliceBlock(source, 'private runAction(tabId: string): void');
  assert.match(runAction, /this\.deliver\(tabId, this\.localManual\(tabId\) && this\.draftMultiline\(\)\)/,
    'run button routes multiline local drafts to script delivery');
  const submitBlock = sliceBlock(source, 'private submit(tabId: string): void');
  assert.match(submitBlock, /if \(this\.localManual\(tabId\) && this\.draftMultiline\(\)\) return;/, 'keyboard submit refuses multiline local draft');
  assert.match(submitBlock, /this\.deliver\(tabId, false\)/, 'keyboard submit always uses send');
  const deliverBlock = sliceBlock(source, 'private deliver(tabId: string, script: boolean): void');
  assert.match(deliverBlock, /if \(this\.activeId !== tabId\) return;/, 'stale tab id never delivers input');
  assert.match(deliverBlock, /if \(script\) \{ current\.sendScript\(this\.line\)\.catch\(failed\); \}/, 'script delivery uses sendScript');
  assert.match(deliverBlock, /else \{ current\.send\(this\.line\)\.catch\(failed\); \}/, 'line delivery uses send');
  const newlineBlock = sliceBlock(source, 'private insertNewline(tabId: string): void');
  assert.match(newlineBlock, /this\.activeId !== tabId \|\| !this\.canWrite/, 'newline ignores stale or readonly tab');
  assert.match(newlineBlock, /if \(!this\.localManual\(tabId\)\) return;/, 'newline only for local manual tab');
  assert.match(newlineBlock, /'\\n'/, 'newline inserted at caret');
  assert.match(source, /import \{ FrameCallback, curves \} from '@kit\.ArkUI';/, 'frame callback and curve import');
  assert.match(source, /List\(\{ space: 6, scroller: this\.tabScroller \}\)/, 'horizontal tab List uses scroller');
  assert.match(source, /ListItem\(\) \{\s*this\.TerminalTabChip\(tab\)/, 'each tab chip is a ListItem');
  assert.match(source, /\.listDirection\(Axis\.Horizontal\)/, 'tab List scrolls horizontally');
  assert.match(source, /scrollToIndex\(index, false, resized \? ScrollAlign\.CENTER : ScrollAlign\.AUTO\)/, 'recenter resized labels without moving already visible tabs on selection');
  assert.match(source, /postFrameCallback\(new TerminalTabScrollFrame/, 'one-shot post-layout reveal');
  assert.doesNotMatch(source, /Scroll\(this\.tabScroller\)/, 'legacy horizontal Scroll removed');
  const fit = sliceBlock(source, 'private scheduleFit(): void');
  assert.equal((fit.match(/\bsetTimeout\b/g) ?? []).length, 1);
  assert.match(fit, /this\.cancelFit\(\)/);
  assert.doesNotMatch(source.replace(fit, ''), /\bsetInterval\b|\bsetTimeout\b/, 'only one cancellable layout timeout');
  for (const [marker, call] of [
    ['private startTerminal(', 'this.revealTab(tab.id);'],
    ['private selectTab(', 'this.revealTab(id);'],
    ['private removeTab(', 'this.revealTab(target.id);'],
    ['private finishRename(', 'this.revealTab(tabId, true);']
  ]) {
    assert.ok(sliceBlock(source, marker).includes(call), 'missing reveal in ' + marker);
  }
  assert.doesNotMatch(sliceBlock(source, 'private onClientChanged('), /revealTab/, 'output updates never scroll tabs');
  const statusStart = source.indexOf('Text(this.statusLabel())');
  const statusBlock = source.slice(statusStart, source.indexOf('Blank()', statusStart));
  assert.ok(statusBlock.length > 0 && statusBlock.includes('Light.TEXT'), 'status text block');
  assert.doesNotMatch(statusBlock, /maxLines|textOverflow/, 'status must stay fully readable');
  assert.match(statusBlock, /Text\(this\.statusLabel\(\)\)\.layoutWeight\(1\)/, 'status shares full row width');
  assert.match(statusBlock, /\.width\('100%'\)\.alignItems\(VerticalAlign\.Center\)/, 'status row uses full width');
  assert.doesNotMatch(statusBlock, /mobile-terminal-refresh|RefreshTerminal/, 'main status keeps only resume/reconnect');
  assert.ok(statusBlock.includes('this.resumeOutput()'), 'reading view keeps jump-to-latest in status row');
  assert.ok(statusBlock.includes('this.reconnectAction(this.activeTab())'), 'disconnected states keep reconnect in status row');
  assert.ok(composer.includes('(this.hostId || this.line.length || this.historyKeysVisible(tabId))'),
    'history keys remain reachable after run clears the draft');
  const keysBlock = sliceBlock(source, 'TerminalKeys(tabId: string) {');
  assert.match(keysBlock, /if \(this\.historyKeysVisible\(tabId\)\) \{/, 'history keys only rendered when useful');
  assert.match(keysBlock, /Button\('↑'\)/, 'up history key present');
  assert.match(keysBlock, /Button\('↓'\)/, 'down history key present');
  assert.match(keysBlock, /accessibilityText\(\$r\('app\.string\.mobile_terminal_prev_accessibility'\)\)/, 'up history accessibility');
  assert.match(keysBlock, /accessibilityText\(\$r\('app\.string\.mobile_terminal_next_accessibility'\)\)/, 'down history accessibility');
  assert.match(keysBlock, /\.enabled\(this\.canRecallPrevious\(tabId\)\)/, 'up history disabled state');
  assert.match(keysBlock, /\.enabled\(this\.canRecallNext\(tabId\)\)/, 'down history disabled state');
  assert.match(keysBlock, /\.opacity\(this\.canRecallPrevious\(tabId\) \? 1 : 0\.4\)/, 'up history disabled opacity');
  assert.match(keysBlock, /\.opacity\(this\.canRecallNext\(tabId\) \? 1 : 0\.4\)/, 'down history disabled opacity');
  assert.match(keysBlock, /this\.recallPrevious\(tabId\)/, 'history key recalls previous');
  assert.match(keysBlock, /this\.recallNext\(tabId\)/, 'history key recalls next');
  assert.equal((keysBlock.match(/scrollable\(ScrollDirection\.Horizontal\)/g) ?? []).length, 2,
    'remote and local key rows scroll horizontally to avoid squeeze');
  assert.doesNotMatch(keysBlock, /layoutWeight\(key === 'clear'/, 'local edit keys no longer squeeze by weights');
  const recallCaret = sliceBlock(source, 'private scheduleRecallCaret(tabId: string, value: string): void {');
  assert.match(recallCaret, /token !== this\.recallToken/, 'caret frame ignores superseded recall');
  assert.match(recallCaret, /version !== this\.draftVersion/, 'caret frame ignores user edits');
  assert.match(recallCaret, /this\.activeId !== tabId/, 'caret frame ignores tab switch');
  assert.match(recallCaret, /this\.line !== value/, 'caret frame matches recalled text');
  assert.match(recallCaret, /this\.multiEditor\.caretPosition\(value\.length\)/, 'caret placed at recalled end');
  const draftKey = sliceBlock(source, 'private handleDraftKey(tabId: string, event: KeyEvent): boolean {');
  assert.match(draftKey, /event\.type !== KeyType\.Down/, 'history keys only on key down');
  assert.match(draftKey, /this\.composing \|\| this\.draftMultiline\(\) \|\| this\.draftKeyHasModifier\(event\)/,
    'history keys skip IME pre-edit, multiline and modified keys');
  assert.match(draftKey, /KeyCode\.KEYCODE_DPAD_UP/, 'hardware up handled');
  assert.match(draftKey, /KeyCode\.KEYCODE_DPAD_DOWN/, 'hardware down handled');
  assert.doesNotMatch(draftKey, /submit\(|deliver\(|send\(|sendScript\(/, 'history keys never send');
  assert.match(source, /if \(this\.showHistoryToolbar\(\) && \(this\.historyCount > 0 \|\| this\.browsing\)\) \{/, 'history navigation only rendered when useful');
  assert.ok(options.includes('$r(\'app.string.mobile_terminal_prev\')') && options.includes('$r(\'app.string.mobile_terminal_next\')'), 'history navigation lives in more page');
  assert.match(sliceBlock(source, 'private showHistoryToolbar()'),
    /phase === 'idle' \|\| this\.phase === 'closed'/, 'idle and closed hide toolbar');
  assert.match(source, /\.systemMaterial\(actionButtonMaterial\(this\.canStart\(\) \? accentTint\(\) : dangerTint\(\)\)\)/,
    'bottom material retained');
  assert.match(source, /\.width\('100%'\)\s*\.height\('100%'\)\s*\.padding\(\{ left: 16, right: 16, bottom: 14 \}\)/,
    'compact bottom layout retained');
  assert.doesNotMatch(source, /\bany\b|\bunknown\b|\)\s*as\s+\w+/, 'strict ArkTS subset');
}

async function main() {
  verifyStatic(panel, resources);
  await runLogic(panel);
  if (process.argv.includes('--self-test')) {
    await assert.rejects(runLogic(panel.replace(/if \(tab\.followEnd\) \{\s+tab\.transcript = latest;/, 'if (true) { tab.transcript = latest;')),
      /reading snapshot must not change/);
    await assert.rejects(runLogic(panel.replace('yOffset: tab.readingY', 'yOffset: 0')), /tab resumes at original offset/);
    const stale = panel.replace('this.revision === revision', 'true');
    await assert.rejects(runLogic(stale), /no recovery across revision/);
    const ackCleared = panel.replace('if (tab.line === tab.submitted) tab.line = \'\';', 'tab.line = \'\';');
    assert.notEqual(ackCleared, panel);
    await assert.rejects(runLogic(ackCleared), /ack must not clear a different draft/);
    const noRetry = panel.replace(
      "if (current === undefined || current.status === 'stopping') return;",
      "if (current === undefined || current.status === 'stopping' || current.status === 'closeFailed') return;");
    assert.notEqual(noRetry, panel);
    await assert.rejects(runLogic(noRetry), /close failure must allow retry/);
    const noCap = panel.replace('this.tabs.length >= MAX_TERMINALS || this.renaming', 'this.renaming');
    assert.notEqual(noCap, panel);
    await assert.rejects(runLogic(noCap), /8/);
    const noTokenGuard = panel.replace('if (token !== this.tabScrollToken || this.activeId !== id) return;', '');
    assert.notEqual(noTokenGuard, panel);
    await assert.rejects(runLogic(noTokenGuard), /stale creation frame ignored/);
    const noSelectScroll = panel.replace('this.revealTab(id);', '');
    assert.notEqual(noSelectScroll, panel);
    await assert.rejects(runLogic(noSelectScroll));
    const parkDismisses = panel.replace('    if (!this.tabs.length) { return true; }\n    return this.park();', '    if (!this.tabs.length) { return true; }\n    if (!this.park()) { return false; }\n    this.dismiss();\n    return true;');
    assert.notEqual(parkDismisses, panel);
    await assert.rejects(runLogic(parkDismisses), /parking must not dismiss the panel/);
    const staleUnbind = panel.replace('shelf && this.parkHandler !== undefined && shelf.parkForReturn === this.parkHandler', 'shelf');
    assert.notEqual(staleUnbind, panel);
    await assert.rejects(runLogic(staleUnbind), /old panel must not unbind new panel/);
    const renamingParks = panel.replace('if (!shelf || shelf.tabs.length || !this.tabs.length || this.renaming ||', 'if (!shelf || shelf.tabs.length || !this.tabs.length ||');
    assert.notEqual(renamingParks, panel);
    await assert.rejects(runLogic(renamingParks), /2 !== 0/, 'renaming guard stays shared by minimize and return parking');
    const noToolbarGuard = panel.replace("if (this.phase === 'idle' || this.phase === 'closed') return false;", '');
    assert.notEqual(noToolbarGuard, panel);
    await assert.rejects(runLogic(noToolbarGuard), /closed hides toolbar/);
    const openWhileRenaming = panel.replace('if (this.renaming) return;\n    this.page = \'terminalOptions\';', 'this.page = \'terminalOptions\';');
    assert.notEqual(openWhileRenaming, panel);
    await assert.rejects(runLogic(openWhileRenaming), /renaming refuses opening more page/);
    const leaveOnMain = panel.replace('if (!this.optionsOpen()) return;\n    if (this.editingId.length > 0)', 'if (this.editingId.length > 0)');
    assert.notEqual(leaveOnMain, panel);
    await assert.rejects(runLogic(leaveOnMain), /leave from main view keeps rename editor/);
    const pageChangeWhileOpen = panel.replace('if (this.optionsOpen()) return;', 'if (false) return;');
    assert.notEqual(pageChangeWhileOpen, panel);
    await assert.rejects(runLogic(pageChangeWhileOpen), /options page keeps rename editor/);
    const shellLeak = panel.replace('if (this.editingId.length > 0) { this.cancelRename(); }\n    this.hideShells();', 'if (this.editingId.length > 0) { this.cancelRename(); }');
    assert.notEqual(shellLeak, panel);
    await assert.rejects(runLogic(shellLeak), /leaving options hides shell options/);
    const keyboardMultiline = panel.replace('if (this.localManual(tabId) && this.draftMultiline()) return;', '');
    assert.notEqual(keyboardMultiline, panel);
    await assert.rejects(runLogic(keyboardMultiline), /enter must not send multiline draft/);
    const runWithoutScript = panel.replace('this.deliver(tabId, this.localManual(tabId) && this.draftMultiline());', 'this.deliver(tabId, false);');
    assert.notEqual(runWithoutScript, panel);
    await assert.rejects(runLogic(runWithoutScript), /run button sends multiline/);
    const newlineCaret = panel.replace('this.multiEditor.caretPosition(caret + 1);', 'this.multiEditor.caretPosition(caret);');
    assert.notEqual(newlineCaret, panel);
    await assert.rejects(runLogic(newlineCaret), /caret moves after inserted newline/);
    const keyboardNoTab = panel.replace('.onSubmit((): void => { this.submit(tabId); })', '.onSubmit((): void => { this.submit(); })');
    assert.notEqual(keyboardNoTab, panel);
    assert.throws(() => verifyStatic(keyboardNoTab, resources), /composer inputs submit their own tab id/);
    const buttonBypass = panel.replace('.onClick((): void => { this.runAction(tabId); })', '.onClick((): void => { this.submit(tabId); })');
    assert.notEqual(buttonBypass, panel);
    assert.throws(() => verifyStatic(buttonBypass, resources), /run button uses runAction/);
    const noComposing = panel.replace('if (this.composing || this.draftMultiline() || this.draftKeyHasModifier(event)) return false;',
      'if (this.draftMultiline() || this.draftKeyHasModifier(event)) return false;');
    assert.notEqual(noComposing, panel);
    await assert.rejects(runLogic(noComposing), /IME pre-edit keeps arrow keys/);
    const noMultiline = panel.replace('if (this.composing || this.draftMultiline() || this.draftKeyHasModifier(event)) return false;',
      'if (this.composing || this.draftKeyHasModifier(event)) return false;');
    assert.notEqual(noMultiline, panel);
    await assert.rejects(runLogic(noMultiline), /multiline draft keeps arrow keys/);
    const noDraftVersion = panel.replace('version !== this.draftVersion || ', '');
    assert.notEqual(noDraftVersion, panel);
    await assert.rejects(runLogic(noDraftVersion), /late caret must ignore user edits/);
  }
  console.log('PASS mobile terminal tabs: manual open, up to 8 tabs, switch/ack isolation, rename states, close retry, release, tab reveal and status toolbar');
}

main().catch(error => { console.error(error); process.exit(1); });