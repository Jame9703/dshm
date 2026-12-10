import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import {
  settingsEmbedOnboardingSource,
  sessionHeaderCollapsedPanelSource,
  sessionHeaderUtilitiesSource,
} from './lib/settings-handoff.mjs';

const client = new URL('../hostcore/plugins/dshm-native-plugin-surface/lib/client.js', import.meta.url);
const original = readFileSync(client, 'utf8');
const addonId = 'original-qa-addon';

function boot(source, mode, fixture = {}) {
  const attributes = new Map();
  const rows = [{ options: { id: addonId, label: () => 'QA controls', order: 9 } }];
  const node = {
    setAttribute: (key, value) => attributes.set(key, value),
    removeAttribute: (key) => attributes.delete(key),
  };
  let apply;
  let panel;
  let active;
  const ctx = {
    effect: (start) => start(),
    slots: {
      entries: (name) => name === 'settings.section' ? rows : [],
      subscribe: () => () => {},
      inject: (_name, register) => register(),
      register: (entry, body) => {
        assert.equal(entry.name, 'main');
        panel = { key: entry.key, body };
        return () => {};
      },
    },
    layout: { selectPanel: (id) => { active = id; } },
  };
  Object.assign(ctx, fixture.ctx);
  const react = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useReducer: () => [0, () => {}],
    useEffect: (effect) => effect(),
    useCallback: (callback) => callback,
  };
  const sandbox = {
    __DSHM_NATIVE_PLUGIN_SURFACE_MODE__: mode,
    __ModuleLoader__: { load: (item) => { apply = item.factory(() => react).apply; } },
    document: {
      documentElement: node,
      head: { appendChild() {} },
      body: fixture.documentBody ?? null,
      querySelector: fixture.querySelector ?? (() => null),
      createElement: () => ({ dataset: {} }),
    },
  };
  Object.assign(sandbox, fixture.globals);
  sandbox.window = sandbox;
  runInNewContext(source, sandbox, { timeout: 3000 });
  apply(ctx);
  return { api: sandbox.__DSHM_NATIVE_PLUGIN_SURFACE__, panel, active };
}

function check(source) {
  for (const mode of [undefined, 'another-surface']) {
    const outside = boot(source, mode);
    assert.equal(outside.panel, undefined);
    assert.equal(outside.api, undefined);
  }
  const { api, panel, active } = boot(source, 'settings');
  assert.equal(active, panel.key);
  assert.equal(api.snapshot().ready, false);
  assert.equal(api.snapshot().sections[0].label, 'QA controls');
  assert.equal(api.select('unregistered'), false);
  assert.equal(api.select(addonId), true);
  let factory;
  let caller;
  panel.body({ renderFactorySlot: (name, args) => { factory = name; caller = args; } });
  assert.equal(factory, 'settings.section.view');
  assert.equal(caller.id, addonId);
  assert.equal(api.snapshot().ready, true);
  caller.close();
  assert.equal(api.snapshot().closeRequested, true);
}

function checkDock(source) {
  let attempts = 0;
  let open = false;
  const timers = [];
  const tab = { id: 'third-party-files', kind: 'files', title: () => 'Original files' };
  const fixture = {
    globals: {
      __DSHM_NATIVE_PLUGIN_SURFACE_SESSION_ID__: 'fixture-session',
      __DSHM_OPEN_WORKSPACE_SESSION__: (id) => {
        assert.equal(id, 'fixture-session');
        attempts++;
        return attempts > 1;
      },
      setTimeout: (run) => timers.push(run),
      clearTimeout: () => {},
    },
    ctx: {
      sidebarRightTabs: { entries: () => [tab], get: kind => kind === 'files' ? tab : undefined },
      sidebarRight: {
        actionsFor: id => attempts > 1 && id === 'fixture-session' ? { setExpanded() {} } : undefined,
        openTabIn: (id, kind) => {
          assert.equal(id, 'fixture-session');
          assert.equal(kind, 'files');
          open = true;
        },
      },
    },
    querySelector: selector => open && selector.includes('data-sidebar-right-session="fixture-session"') ? {} : null,
  };
  const state = boot(source, 'right-dock', fixture);
  assert.equal(state.panel, undefined);
  assert.equal(state.api.snapshot().ready, false);
  for (let i = 0; i < 8 && i < timers.length && !state.api.snapshot().ready; i++) timers[i]();
  const snapshot = state.api.snapshot();
  assert.equal(attempts, 2);
  assert.equal(snapshot.ready, true);
  assert.equal(snapshot.sections[0].label, 'Original files');
  assert.equal(snapshot.selected, 'files');
  assert.equal(state.api.select('unregistered'), false);
}

function checkMainPanel(source) {
  const mainId = 'original-qa-main';
  const timers = [];
  let selected = '';
  let mounted = false;
  const state = boot(source, 'main-panel', {
    globals: { setTimeout: (run) => timers.push(run), clearTimeout() {} },
    ctx: {
      slots: {
        subscribe: () => () => {},
        entries: (name) => {
          if (name === 'main') return [{ options: { key: mainId } }, { options: { key: 'plugins' } }];
          if (name === 'sidebar.panellist') return [
            { options: { id: mainId, label: () => 'Original main panel' } },
            { options: { id: 'orphan' } },
            { options: { id: 'plugins' } },
          ];
          return [];
        },
      },
      layout: {
        panelInfo: { getSnapshot: () => ({ activePanelId: selected }) },
        selectPanel: (id) => { selected = id; },
      },
    },
    querySelector: (selector) => mounted && selector === '[data-global-panel]' ? {} : null,
  });
  assert.equal(state.panel, undefined);
  assert.equal(state.api.snapshot().sections.length, 1);
  assert.equal(state.api.snapshot().sections[0].label, 'Original main panel');
  assert.equal(state.api.select('orphan'), false);
  assert.equal(state.api.select('plugins'), false);
  assert.equal(state.api.select(mainId), true);
  assert.equal(selected, mainId);
  assert.equal(state.api.snapshot().ready, false);
  mounted = true;
  for (let i = 0; i < 4 && i < timers.length && !state.api.snapshot().ready; i++) timers[i]();
  assert.equal(state.api.snapshot().ready, true);
}

/*
 * 会话头弹窗（mode `session-header`）：
 *   · 只认 pack 补丁写入的 `data-dshm-session-header-utilities="<sessionId>"`；
 *   · `ready` 必须等到这条会话的真实头上屏才置真（旧会话的属性值不同 ⇒ 不命中）；
 *   · `snapshot()` 沿用 surface 形状：`sections=[]`、`selected=''`。
 */
function checkSessionHeader(source) {
  let attempts = 0;
  const timers = [];
  let mounted = '';
  const fixture = {
    globals: {
      __DSHM_NATIVE_PLUGIN_SURFACE_SESSION_ID__: 'fixture-session',
      __DSHM_OPEN_WORKSPACE_SESSION__: (id) => {
        assert.equal(id, 'fixture-session');
        attempts++;
        return attempts > 1;
      },
      setTimeout: (run) => timers.push(run),
      clearTimeout: () => {},
    },
    querySelector: (selector) => mounted && selector.includes('data-dshm-session-header-utilities="' + mounted + '"') ? {} : null,
  };
  const state = boot(source, 'session-header', fixture);
  assert.equal(state.panel, undefined);
  let snapshot = state.api.snapshot();
  assert.equal(snapshot.mode, 'session-header');
  assert.equal(snapshot.ready, false);
  assert.equal(snapshot.sections.length, 0);
  assert.equal(snapshot.selected, '');
  // 旧会话残留的头（另一个属性值）不能点亮 ready。
  mounted = 'stale-session';
  for (let i = 0; i < 8 && i < timers.length && !state.api.snapshot().ready; i++) timers[i]();
  assert.equal(state.api.snapshot().ready, false);
  // 目标会话真实头上屏后才有 ready；有界重试只调一次上屏接口。
  mounted = 'fixture-session';
  for (let i = 0; i < 8 && i < timers.length && !state.api.snapshot().ready; i++) timers[i]();
  snapshot = state.api.snapshot();
  assert.equal(attempts, 2);
  assert.equal(snapshot.ready, true);
  assert.equal(snapshot.sections.length, 0);
  assert.equal(snapshot.selected, '');
  assert.equal(snapshot.sessionId, 'fixture-session');
  assert.equal(state.api.select('anything'), false);
}

/** 缺会话 id 的会话头弹窗：不进入等待，直接落 `missing-session`。 */
function checkSessionHeaderMissing(source) {
  const state = boot(source, 'session-header', {
    globals: {
      __DSHM_OPEN_WORKSPACE_SESSION__: () => true,
      setTimeout: () => { throw new Error('missing-session must not schedule a retry'); },
      clearTimeout() {},
    },
    querySelector: () => null,
  });
  const snapshot = state.api.snapshot();
  assert.equal(snapshot.ready, false);
  assert.equal(snapshot.error, 'missing-session');
}

/*
 * ROOT 浮层（mode `shell-overlay`）：
 *   · 只用 stock `ctx.contextMenus.open({kind:'sessionHeader', value:{sessionId}}, point)` 开菜单；
 *   · `ready` 要"台账目标就是这条会话"且 `[data-context-menu][role="menu"]` 真的在屏；
 *   · 上屏过一次后转终态 ⇒ 短宽限内回来就撤销，仍是终态才 `closeRequested`，随后不再排表；
 *   · `snapshot()` 沿用 surface 形状（`sections=[]`、`selected=''`），`select()` 恒 false。
 */
function checkShellOverlay(source) {
  const timers = [];
  let nextId = 1;
  let marker = false;
  let target = { kind: 'sessionHeader', value: { sessionId: 'fixture-session' } };
  const listeners = new Set();
  const opened = [];
  const menus = {
    active: {
      getSnapshot: () => target,
      subscribe: (run) => {
        listeners.add(run);
        return () => { listeners.delete(run); };
      },
    },
    registeredKinds: { getSnapshot: () => ['sessionHeader'] },
    open: (t, point) => { opened.push({ target: t, point }); },
    close: () => { opened.push({ closed: true }); },
  };
  const state = boot(source, 'shell-overlay', {
    globals: {
      __DSHM_NATIVE_PLUGIN_SURFACE_SESSION_ID__: 'fixture-session',
      innerWidth: 80,
      innerHeight: 160,
      __DSHM_OPEN_WORKSPACE_SESSION__: (id) => {
        assert.equal(id, 'fixture-session');
        return true;
      },
      setTimeout: (run) => { const id = nextId++; timers.push({ id, run, done: false }); return id; },
      clearTimeout: (id) => { for (const timer of timers) if (timer.id === id) timer.done = true; },
    },
    ctx: { contextMenus: menus },
    querySelector: (selector) => marker && selector === '[data-context-menu][role="menu"]' ? {} : null,
    documentBody: {},
  });
  const runNext = () => {
    const timer = timers.find((item) => !item.done);
    if (timer === undefined) return false;
    timer.done = true;
    timer.run();
    return true;
  };
  const fire = () => { for (const run of Array.from(listeners)) run(); };

  assert.equal(state.panel, undefined);
  let snapshot = state.api.snapshot();
  assert.equal(snapshot.mode, 'shell-overlay');
  assert.equal(snapshot.ready, false);
  assert.equal(snapshot.sections.length, 0);
  assert.equal(snapshot.selected, '');
  // 只有 stock open，而且目标/开点都是显式给的。
  assert.equal(opened.length, 1);
  assert.equal(opened[0].target.kind, 'sessionHeader');
  assert.equal(opened[0].target.value.sessionId, 'fixture-session');
  assert.equal(opened[0].point.x, 40);
  assert.equal(opened[0].point.y, 80);
  assert.equal(state.api.select('sessionHeader'), false);

  // 浏览器异步解析菜单内容时，复查只等待上屏，原版 open 只调用一次。
  assert.equal(runNext(), true);
  assert.equal(runNext(), true);
  assert.equal(opened.length, 1);
  assert.equal(state.api.snapshot().ready, false);
  marker = true;
  assert.equal(runNext(), true);
  snapshot = state.api.snapshot();
  assert.equal(snapshot.ready, true);
  assert.equal(snapshot.sessionId, 'fixture-session');

  // 终态 → 宽限内又上屏：不判结束（覆盖退出动画 / toast 换面）。
  target = null;
  marker = false;
  fire();
  assert.equal(state.api.snapshot().ready, false);
  target = { kind: 'sessionHeader', value: { sessionId: 'fixture-session' } };
  marker = true;
  fire();
  assert.equal(state.api.snapshot().ready, true);
  assert.equal(state.api.snapshot().closeRequested, false);

  // 再转终态并走完宽限：closeRequested 为真，之后不再排任何定时器。
  target = null;
  marker = false;
  fire();
  assert.equal(runNext(), true, 'grace timer must be pending');
  assert.equal(state.api.snapshot().closeRequested, true);
  assert.equal(runNext(), false, 'no polling after close');
  assert.equal(listeners.size, 0, 'watch must be released after close');
  assert.equal(opened.length, 1, 'the same document must only initiate one menu');
}

/** 缺会话 / 缺 provider：落明确原因，不空转、不抛。 */
function checkShellOverlayErrors(source) {
  const missing = boot(source, 'shell-overlay', {
    ctx: {},
    globals: {
      setTimeout: () => { throw new Error('missing-session must not schedule a retry'); },
      clearTimeout() {},
    },
  });
  assert.equal(missing.api.snapshot().ready, false);
  assert.equal(missing.api.snapshot().error, 'missing-session');

  // provider 迟到：有界重试等到预算用尽，仍是明确原因、ready 保持 false。
  const timers = [];
  let nextId = 1;
  const noProvider = boot(source, 'shell-overlay', {
    globals: {
      __DSHM_NATIVE_PLUGIN_SURFACE_SESSION_ID__: 'fixture-session',
      setTimeout: (run) => { const id = nextId++; timers.push({ id, run, done: false }); return id; },
      clearTimeout: (id) => { for (const timer of timers) if (timer.id === id) timer.done = true; },
    },
  });
  for (let spins = 0; spins < 64; spins += 1) {
    const timer = timers.find((item) => !item.done);
    if (timer === undefined) break;
    timer.done = true;
    timer.run();
  }
  assert.equal(noProvider.api.snapshot().ready, false);
  assert.equal(noProvider.api.snapshot().error, 'context-menu-unavailable');
  assert.equal(timers.length <= 21, true, 'retry budget must stay bounded');
}

/*
 * pack 补丁 fixture：只给 `.headerUtilities` owner 加会话范围属性，锚点唯一。
 * 连带证明 idempotent（第二次原样返回）与 fail loudly（锚点/符号缺失即抛）。
 */
function checkSessionHeaderPatch() {
  const fixture = 'const a=(0,react_jsx_runtime.jsxs)(`div`,{className:ConversationRoot_module_css_default.headerUtilities,children:[renderSlot(`conversation.session.header.utilities`,{}),renderFactorySlot(`contextMenu.button`,{target:{kind:`sessionHeader`,value:{sessionId}},label:t(`header.more`),size:`sm`})]});'
    + 'const b={className:ConversationRoot_module_css_default.body,"data-conversation-content":``,"data-conversation-session":sessionId};';
  const adapted = sessionHeaderUtilitiesSource(fixture);
  assert.ok(adapted.includes('"data-dshm-session-header-utilities":sessionId,'), 'session header attribute was not inserted');
  assert.equal(adapted.split('data-dshm-session-header-utilities').length, 2, 'attribute must be inserted exactly once');
  assert.equal(adapted.split('className:ConversationRoot_module_css_default.headerUtilities').length, 2, 'owner class must stay once');
  assert.equal(sessionHeaderUtilitiesSource(adapted), adapted, 'patch must be idempotent');
  assert.equal(sessionHeaderUtilitiesSource(fixture, false), fixture, 'disabled patch must not modify source');
  assert.throws(() => sessionHeaderUtilitiesSource('changed upstream selector'), /anchor|Review/);
  assert.throws(() => sessionHeaderUtilitiesSource(fixture.replace('"data-conversation-session":sessionId', '"data-conversation-session":other')), /sessionId/);
}

/*
 * pack 补丁 fixture：sidebar-right 的宿主标记取值。原版 Better Sidebar 的 CSS 见到
 * `data-sidebar-right-panel="fullscreen"` 就隐藏底部工作台，所以 session-header 嵌入且
 * 收起时必须发 `push`；展开态仍 `fullscreen`，普通 WebUI 逐字节不变。
 */
function checkSessionHeaderPanelPatch() {
  const fixture = 'const node={"data-sidebar-right-session":sessionId,"data-sidebar-right-panel":fullscreen?`fullscreen`:`push`,"data-sidebar-right-open":expanded||void 0,"data-sidebar-right-opening":opening||void 0,};';
  const adapted = sessionHeaderCollapsedPanelSource(fixture);
  assert.notEqual(adapted, fixture);
  assert.equal(adapted.split('DSHM_SESSION_HEADER_COLLAPSED_PANEL').length, 2, 'marker must be inserted exactly once');
  assert.equal(adapted.split('"data-sidebar-right-panel":').length, 2, 'panel marker must stay once');
  assert.equal(sessionHeaderCollapsedPanelSource(adapted), adapted, 'patch must be idempotent');
  assert.equal(sessionHeaderCollapsedPanelSource(fixture, false), fixture, 'disabled patch must not modify source');
  assert.throws(() => sessionHeaderCollapsedPanelSource('"data-sidebar-right-panel":fullscreen?`x`:`y`,'), /anchor|Review/);

  const panelOf = (text, mode, fullscreen, expanded) => runInNewContext(text + ';node["data-sidebar-right-panel"]', {
    __DSHM_NATIVE_PLUGIN_SURFACE_MODE__: mode,
    sessionId: 'fixture-session',
    opening: undefined,
    fullscreen,
    expanded,
  });
  // session-header 且收起：fullscreen 标记必须降为 push（底部工作台才可见）。
  assert.equal(panelOf(adapted, 'session-header', true, false), 'push');
  assert.equal(panelOf(adapted, 'session-header', true, undefined), 'push');
  // session-header 但真的展开：保持 stock 的 fullscreen。
  assert.equal(panelOf(adapted, 'session-header', true, true), 'fullscreen');
  // 其余嵌入载体与普通 WebUI：逐字节保持 stock 语义。
  for (const mode of [undefined, 'settings', 'right-dock', 'main-panel']) {
    assert.equal(panelOf(adapted, mode, true, false), 'fullscreen');
    assert.equal(panelOf(adapted, mode, false, false), 'push');
  }
}

const picker = 'const onboardingActive=useSessions(state=>{return true;}); onboardingActive';
const adapted = settingsEmbedOnboardingSource(picker);
assert.equal(settingsEmbedOnboardingSource(adapted), adapted);
for (const mode of [undefined, 'settings', 'right-dock', 'main-panel', 'session-header', 'shell-overlay']) {
  const active = runInNewContext(adapted, {
    __DSHM_NATIVE_PLUGIN_SURFACE_MODE__: mode,
    useSessions: (use) => use({}),
  });
  assert.equal(active, mode === undefined);
}
assert.throws(() => settingsEmbedOnboardingSource('changed upstream selector'));
check(original);
checkDock(original);
checkMainPanel(original);
checkSessionHeader(original);
checkSessionHeaderMissing(original);
checkShellOverlay(original);
checkShellOverlayErrors(original);
checkSessionHeaderPatch();
checkSessionHeaderPanelPatch();
if (process.argv.includes('--self-test')) {
  const mutants = [
    original.replace('if (mode === MODE_SETTINGS) {', 'if (true) {'),
    original.replace("const SECTION_VIEW_FACTORY = 'settings.section.view';",
      "const SECTION_VIEW_FACTORY = 'settings.invalid.view';"),
  ];
  const noRetry = original.replace('dock.opened = openSessionOnce(dock.sessionId);', 'dock.opened = true;');
  assert.ok(noRetry !== original, 'expected dock retry mutation anchor was not found');
  assert.throws(() => checkDock(noRetry));
  const withoutMainEntry = original.replace('RESERVED_MAIN_KEYS.has(id) || !mainKeys.has(id)', 'RESERVED_MAIN_KEYS.has(id)');
  assert.ok(withoutMainEntry !== original, 'expected main panel registration mutation anchor was not found');
  assert.throws(() => checkMainPanel(withoutMainEntry));
  // 会话头 ready 不再看真实头 ⇒ fixture 必须红。
  const headerNoProbe = original.replace(
    'const present = headerUtilitiesPresent(header.sessionId);',
    'const present = true;');
  assert.ok(headerNoProbe !== original, 'expected session header probe mutation anchor was not found');
  assert.throws(() => checkSessionHeader(headerNoProbe));
  // ROOT 浮层：ready 不再看真实菜单锚点 ⇒ fixture 必须红。
  const overlayNoProbe = original.replace(
    'const live = overlayMenuPresent() && overlayMenuActive(ctx);',
    'const live = true;');
  assert.ok(overlayNoProbe !== original, 'expected shell overlay probe mutation anchor was not found');
  assert.throws(() => checkShellOverlay(overlayNoProbe));
  // 没上屏过就判结束 ⇒ 宽限语义被破坏，fixture 必须红。
  const overlayNoShown = original.replace('overlay.shown = true;', 'overlay.shown = overlay.shown;');
  assert.ok(overlayNoShown !== original, 'expected shell overlay shown mutation anchor was not found');
  assert.throws(() => checkShellOverlay(overlayNoShown));
  mutants.forEach((source) => {
    assert.ok(source !== original, 'expected mutation anchor was not found');
    assert.throws(() => check(source));
  });
}
console.log('Native plugin settings, right-dock, main panels, session header and shell overlay passed.');
