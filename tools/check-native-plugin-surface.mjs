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
 * ArkUI 菜单投影（mode `native-menu`）：
 *   · 只用 `ctx.contextMenus.resolve(...)`，**绝不 open**（Web 菜单不能和 ArkUI 菜单叠）；
 *   · `ready` 等 `resolution.ready` 落定且投影出至少一条项；`source.subscribe` 后现算表更新；
 *   · `menuItems` 压平保留顺序 / 分隔标记 / 子项 parentId / disabled / checked / iconKey；
 *   · 选中启用叶子只调一次 `resolution.select(id)` 并 `dispose()`（stock 也是选中即 dispose）；
 *   · 选中后先等原版效果：toast（`role=alert`）只读 ⇒ `overlayInteractive=false`，
 *     modal（`role=dialog[aria-modal]`）⇒ true；效果消退走短宽限后 `closeRequested`。
 */
function checkNativeMenu(source) {
  const timers = [];
  let nextId = 1;
  let resolveCalls = 0;
  let openCalls = 0;
  let selectCalls = [];
  let disposed = 0;
  let toast = false;
  let modal = false;
  let menuPopup = false;
  let observer = null;
  const listeners = new Set();
  const views = [
    { id: 'p/rename', label: 'Rename' },
    { id: 'p/export', label: 'Export', separatorBefore: true, children: [
      { id: 'p/export/pdf', label: 'PDF', icon: { key: 'file', src: 'https://example.invalid/file.svg' } },
      { id: 'p/export/zip', label: 'Zip', disabled: true },
    ] },
    { id: 'p/archive', label: 'Archive', disabled: true, checked: true, danger: true },
  ];
  const resolution = {
    source: {
      getSnapshot: () => views,
      subscribe: (run) => { listeners.add(run); return () => { listeners.delete(run); }; },
    },
    ready: { then: (run) => { run(); } },
    select: (id) => { selectCalls.push(id); },
    dispose: () => { disposed += 1; },
  };
  const state = boot(source, 'native-menu', {
    globals: {
      __DSHM_NATIVE_PLUGIN_SURFACE_SESSION_ID__: 'fixture-session',
      __DSHM_OPEN_WORKSPACE_SESSION__: (id) => {
        assert.equal(id, 'fixture-session');
        return true;
      },
      setTimeout: (run) => { const id = nextId++; timers.push({ id, run, done: false }); return id; },
      clearTimeout: (id) => { for (const timer of timers) if (timer.id === id) timer.done = true; },
      MutationObserver: class {
        constructor(run) { this.run = run; observer = this; }
        observe() {}
        disconnect() { observer = null; }
      },
    },
    ctx: {
      contextMenus: {
        active: { getSnapshot: () => (menuPopup ? { kind: 'sessionHeader', value: { sessionId: 'fixture-session' } } : null) },
        registeredKinds: { getSnapshot: () => ['sessionHeader'] },
        open: () => { openCalls += 1; },
        resolve: (target) => {
          resolveCalls += 1;
          assert.equal(target.kind, 'sessionHeader');
          assert.equal(target.value.sessionId, 'fixture-session');
          return resolution;
        },
      },
    },
    querySelector: (selector) => {
      if (selector === '[role="dialog"][aria-modal="true"]') return modal ? {} : null;
      if (selector === '[role="alert"][style*="--dsh-toast-hold"]') return toast ? {} : null;
      if (selector === '[data-context-menu][role="menu"]') return menuPopup ? {} : null;
      return null;
    },
    documentBody: {},
  });
  const runNext = () => {
    const timer = timers.find((item) => !item.done);
    if (timer === undefined) return false;
    timer.done = true;
    timer.run();
    return true;
  };

  assert.equal(state.panel, undefined);
  let snapshot = state.api.snapshot();
  assert.equal(snapshot.mode, 'native-menu');
  assert.equal(snapshot.ready, true, 'a synchronous source table must project immediately');
  assert.equal(snapshot.sections.length, 0);
  assert.equal(snapshot.selected, '');
  assert.equal(snapshot.menuOpen, true);
  assert.equal(snapshot.overlayVisible, false);
  assert.equal(snapshot.overlayInteractive, false);
  assert.equal(resolveCalls, 1, 'exactly one resolution per mount');
  assert.equal(openCalls, 0, 'native projection must never open the Web menu');
  assert.equal(runNext(), false, 'no retry timer once the menu resolved');
  assert.equal(JSON.stringify(snapshot.menuItems.map((row) => [row.id, row.parentId, row.hasChildren])),
    JSON.stringify([['p/rename', '', false], ['p/export', '', true], ['p/export/pdf', 'p/export', false],
      ['p/export/zip', 'p/export', false], ['p/archive', '', false]]));
  assert.equal(snapshot.menuItems[1].separatorBefore, true);
  assert.equal(snapshot.menuItems[2].iconKey, 'file');
  assert.equal(Object.prototype.hasOwnProperty.call(snapshot.menuItems[2], 'iconSrc'), false,
    'projection must not leak an arbitrary icon URL');
  assert.equal(snapshot.menuItems[3].disabled, true);
  assert.equal(snapshot.menuItems[4].checked, true);
  assert.equal(snapshot.menuItems[4].danger, true);

  // 子项、禁用项都不是可执行叶子。
  assert.equal(state.api.select('p/export'), false);
  assert.equal(state.api.select('p/export/zip'), false);
  assert.equal(state.api.select('missing'), false);
  assert.equal(selectCalls.length, 0);
  assert.equal(menuPopup, false);

  // toast 只读：原生输入不被占用。
  toast = true;
  assert.equal(state.api.select('p/rename'), true);
  assert.deepEqual(selectCalls, ['p/rename']);
  assert.equal(disposed, 1, 'selection must dispose the occurrence once');
  snapshot = state.api.snapshot();
  assert.equal(snapshot.selected, 'p/rename');
  assert.equal(snapshot.menuOpen, false);
  assert.equal(snapshot.menuItems.length, 0);
  assert.equal(snapshot.overlayVisible, true);
  assert.equal(snapshot.overlayInteractive, false);
  assert.equal(snapshot.closeRequested, false);
  // 宽限不该在 toast 还在时判死（先跑掉已排的宽限）。
  while (runNext()) { if (state.api.snapshot().closeRequested === true) break; }
  assert.equal(state.api.snapshot().closeRequested, false);
  // toast 消退 ⇒ 短宽限后结束。
  toast = false;
  observer.run();
  assert.equal(state.api.snapshot().overlayVisible, false);
  assert.equal(runNext(), true, 'grace timer must be pending after the overlay leaves');
  assert.equal(state.api.snapshot().closeRequested, true);
  assert.equal(state.api.snapshot().overlayInteractive, false);
  assert.equal(listeners.size, 0, 'watch must be released after close');

  // 同一张表第二次选中不再执行（occurrence 已释放、已关闭）。
  assert.equal(state.api.select('p/rename'), false);
  assert.deepEqual(selectCalls, ['p/rename']);
  assert.equal(runNext(), false, 'no polling after close');

  // modal 是可交互的原版弹窗；空表给出 `menu-empty` 让原生回退 shell-overlay。
  const modalState = boot(source, 'native-menu', {
    globals: {
      __DSHM_NATIVE_PLUGIN_SURFACE_SESSION_ID__: 'fixture-session',
      __DSHM_OPEN_WORKSPACE_SESSION__: () => true,
      setTimeout: () => -1,
      clearTimeout() {},
    },
    ctx: {
      contextMenus: {
        registeredKinds: { getSnapshot: () => ['sessionHeader'] },
        resolve: () => ({
          source: { getSnapshot: () => [{ id: 'p/open', label: 'Open' }], subscribe: () => () => {} },
          ready: { then: (run) => { run(); } },
          select: () => {},
          dispose: () => {},
        }),
      },
    },
    querySelector: (selector) => selector === '[role="dialog"][aria-modal="true"]' ? {} : null,
  });
  assert.equal(modalState.api.snapshot().ready, true);
  assert.equal(modalState.api.snapshot().overlayInteractive, false, 'no effects before selection');
  assert.equal(modalState.api.select('p/open'), true);
  assert.equal(modalState.api.snapshot().overlayVisible, true);
  assert.equal(modalState.api.snapshot().overlayInteractive, true, 'an original modal stays interactive');
  assert.equal(modalState.api.snapshot().closeRequested, false);

  const emptyState = boot(source, 'native-menu', {
    globals: {
      __DSHM_NATIVE_PLUGIN_SURFACE_SESSION_ID__: 'fixture-session',
      __DSHM_OPEN_WORKSPACE_SESSION__: () => true,
      setTimeout: () => -1,
      clearTimeout() {},
    },
    ctx: {
      contextMenus: {
        registeredKinds: { getSnapshot: () => ['sessionHeader'] },
        resolve: () => ({
          source: { getSnapshot: () => [], subscribe: () => () => {} },
          ready: { then: (run) => { run(); } },
          select: () => {},
          dispose: () => {},
        }),
      },
    },
  });
  assert.equal(emptyState.api.snapshot().ready, false);
  assert.equal(emptyState.api.snapshot().error, 'menu-empty');
}

/** 缺会话 / 缺 provider：落明确原因，不排表、不抛。 */
function checkNativeMenuErrors(source) {
  const missing = boot(source, 'native-menu', {
    globals: {
      setTimeout: () => { throw new Error('missing-session must not schedule a retry'); },
      clearTimeout() {},
    },
    ctx: {},
  });
  assert.equal(missing.api.snapshot().ready, false);
  assert.equal(missing.api.snapshot().error, 'missing-session');
  assert.equal(missing.api.select('p/rename'), false);
}


/*
 * 捕获目标（native-menu）：侧栏 `session` / `workspace` 行必须按原生写入的
 * `{kind,value}` 精确解析，不把活动会话换进来，也不调用嵌入接口。
 */
function checkNativeMenuCapturedTargets(source) {
  const cases = [
    {
      raw: { kind: 'session', value: { sessionId: 'row-session', displayTitle: 'Row title' } },
      id: 'row-session', sessionId: 'row-session',
      views: [
        { id: 's/rename', label: 'Rename' },
        { id: 's/archive', label: 'Archive', danger: true, separatorBefore: true },
      ],
      action: 's/rename', danger: 's/archive',
    },
    {
      raw: { kind: 'workspace', value: { workspaceId: 'row-workspace', path: '/tmp/row', displayTitle: 'Row workspace' } },
      id: 'row-workspace', sessionId: '',
      views: [
        { id: 'w/rename', label: 'Rename' },
        { id: 'w/delete', label: 'Delete', danger: true, separatorBefore: true },
      ],
      action: 'w/rename', danger: 'w/delete',
    },
  ];
  for (const item of cases) {
    const timers = [];
    let nextId = 1;
    let resolveCalls = 0;
    let openCalls = 0;
    let adoptCalls = 0;
    let disposed = 0;
    const selectCalls = [];
    const resolution = {
      source: {
        getSnapshot: () => item.views,
        subscribe: () => () => {},
      },
      ready: { then: (run) => { run(); } },
      select: (id) => { selectCalls.push(id); },
      dispose: () => { disposed += 1; },
    };
    const state = boot(source, 'native-menu', {
      globals: {
        __DSHM_NATIVE_PLUGIN_MENU_TARGET__: item.raw,
        __DSHM_NATIVE_PLUGIN_SURFACE_SESSION_ID__: 'active-session',
        __DSHM_OPEN_WORKSPACE_SESSION__: () => { adoptCalls += 1; throw new Error('sidebar targets must not adopt'); },
        setTimeout: (run) => { const id = nextId++; timers.push({ id, run, done: false }); return id; },
        clearTimeout: (id) => { for (const timer of timers) if (timer.id === id) timer.done = true; },
      },
      ctx: {
        contextMenus: {
          active: { getSnapshot: () => null, subscribe: () => () => {} },
          registeredKinds: { getSnapshot: () => ['sessionHeader', 'session', 'workspace'] },
          open: () => { openCalls += 1; },
          resolve: (target) => {
            resolveCalls += 1;
            assert.equal(target.kind, item.raw.kind);
            for (const key of Object.keys(item.raw.value)) {
              assert.equal(target.value[key], item.raw.value[key]);
            }
            assert.equal(Object.keys(target.value).length, Object.keys(item.raw.value).length);
            return resolution;
          },
        },
      },
      documentBody: {},
    });
    let snapshot = state.api.snapshot();
    assert.equal(snapshot.mode, 'native-menu');
    assert.equal(snapshot.ready, true);
    assert.equal(snapshot.targetKind, item.raw.kind);
    assert.equal(snapshot.targetId, item.id);
    assert.equal(snapshot.sessionId, item.sessionId);
    assert.equal(resolveCalls, 1, 'one resolution for the captured target');
    assert.equal(openCalls, 0, 'native projection must never open the Web menu');
    assert.equal(adoptCalls, 0, 'a sidebar row target must not adopt a conversation');
    assert.equal(snapshot.menuItems.find((row) => row.id === item.danger).danger, true);
    assert.equal(state.api.select(item.action), true);
    assert.deepEqual(selectCalls, [item.action]);
    assert.equal(disposed, 1);
    snapshot = state.api.snapshot();
    assert.equal(snapshot.selected, item.action);
    assert.equal(resolveCalls, 1, 'selection must not re-resolve or retarget');
  }
}

/*
 * 捕获目标（shell-overlay）：stock `open` 必须收到同一个 `{kind,value}`；
 * `ready` 只认同 kind、同 id 的活动弹层（别的 kind/别的行都不能冒充）。
 */
function checkShellOverlayCapturedTargets(source) {
  const cases = [
    {
      raw: { kind: 'session', value: { sessionId: 'row-session', displayTitle: 'Row title' } },
      id: 'row-session', sessionId: 'row-session',
      wrong: { kind: 'sessionHeader', value: { sessionId: 'row-session' } },
    },
    {
      raw: { kind: 'workspace', value: { workspaceId: 'row-workspace', path: '/tmp/row', displayTitle: 'Row workspace' } },
      id: 'row-workspace', sessionId: '',
      wrong: { kind: 'session', value: { sessionId: 'row-workspace' } },
    },
  ];
  for (const item of cases) {
    const timers = [];
    let nextId = 1;
    let marker = false;
    let activeTarget = null;
    let adoptCalls = 0;
    const opened = [];
    const menus = {
      active: { getSnapshot: () => activeTarget, subscribe: () => () => {} },
      registeredKinds: { getSnapshot: () => ['sessionHeader', 'session', 'workspace'] },
      open: (target) => { opened.push(target); activeTarget = target; },
      close: () => {},
    };
    const state = boot(source, 'shell-overlay', {
      globals: {
        __DSHM_NATIVE_PLUGIN_MENU_TARGET__: item.raw,
        __DSHM_NATIVE_PLUGIN_SURFACE_SESSION_ID__: 'active-session',
        __DSHM_OPEN_WORKSPACE_SESSION__: () => { adoptCalls += 1; throw new Error('sidebar targets must not adopt'); },
        innerWidth: 80,
        innerHeight: 160,
        setTimeout: (run) => { const id = nextId++; timers.push({ id, run, done: false }); return id; },
        clearTimeout: (id) => { for (const timer of timers) if (timer.id === id) timer.done = true; },
      },
      ctx: { contextMenus: menus },
      querySelector: (selector) => marker && selector === '[data-context-menu][role="menu"]' ? {} : null,
      documentBody: {},
    });
    const runNext = () => {
      const timer = timers.find((row) => !row.done);
      if (timer === undefined) return false;
      timer.done = true;
      timer.run();
      return true;
    };

    assert.equal(opened.length, 1, 'shell overlay opens the captured target once');
    assert.equal(opened[0].kind, item.raw.kind);
    for (const key of Object.keys(item.raw.value)) {
      assert.equal(opened[0].value[key], item.raw.value[key]);
    }
    assert.equal(Object.keys(opened[0].value).length, Object.keys(item.raw.value).length);
    assert.equal(adoptCalls, 0, 'a sidebar row target must not adopt a conversation');
    assert.equal(state.api.snapshot().targetKind, item.raw.kind);
    assert.equal(state.api.snapshot().targetId, item.id);
    assert.equal(state.api.snapshot().sessionId, item.sessionId);

    // 同 id 但不同 kind 的活动弹层不能点亮 ready。
    activeTarget = item.wrong;
    marker = true;
    assert.equal(runNext(), true);
    assert.equal(state.api.snapshot().ready, false, 'the exact kind must match');
    // 换成 exact captured target 才 ready。
    activeTarget = item.raw;
    assert.equal(runNext(), true);
    const snapshot = state.api.snapshot();
    assert.equal(snapshot.ready, true);
    assert.equal(snapshot.error, '');
    assert.equal(snapshot.sessionId, item.sessionId);
  }
}

/*
 * 显式非法目标：多字段、少字段、错类型、错 kind、null 都必须报
 * `invalid-menu-target`，并证明没有回退到旧 SESSION_ID、没有解析/打开/嵌入。
 */
function checkInvalidMenuTarget(source) {
  const invalid = [
    null,
    { kind: 'file', value: { sessionId: 'x', path: '/tmp' } },
    { kind: 'session', value: { sessionId: 'x' } },
    { kind: 'session', value: { sessionId: 'x', displayTitle: 3 } },
    { kind: 'sessionHeader', value: { sessionId: 'x', extra: true } },
    { kind: 'workspace', value: { workspaceId: 'w', path: '/tmp', displayTitle: 't', extra: 'nope' } },
  ];
  for (const mode of ['native-menu', 'shell-overlay']) {
    for (const raw of invalid) {
      let resolveCalls = 0;
      let openCalls = 0;
      let adoptCalls = 0;
      const state = boot(source, mode, {
        globals: {
          __DSHM_NATIVE_PLUGIN_MENU_TARGET__: raw,
          __DSHM_NATIVE_PLUGIN_SURFACE_SESSION_ID__: 'legacy-session',
          __DSHM_OPEN_WORKSPACE_SESSION__: () => { adoptCalls += 1; return true; },
          setTimeout: () => { throw new Error('an invalid captured target must not schedule a retry'); },
          clearTimeout() {},
        },
        ctx: {
          contextMenus: {
            active: { getSnapshot: () => null },
            registeredKinds: { getSnapshot: () => ['sessionHeader', 'session', 'workspace'] },
            open: () => { openCalls += 1; },
            resolve: () => { resolveCalls += 1; throw new Error('invalid target must not resolve'); },
          },
        },
        querySelector: () => null,
      });
      const snapshot = state.api.snapshot();
      assert.equal(snapshot.ready, false);
      assert.equal(snapshot.error, 'invalid-menu-target');
      assert.equal(snapshot.targetKind, '');
      assert.equal(snapshot.targetId, '');
      assert.equal(snapshot.sessionId, '');
      assert.equal(resolveCalls, 0, 'no resolve for an invalid target');
      assert.equal(openCalls, 0, 'no Web popup for an invalid target');
      assert.equal(adoptCalls, 0, 'no legacy session fallback for an invalid target');
    }
  }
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
for (const mode of [undefined, 'settings', 'right-dock', 'main-panel', 'session-header', 'shell-overlay', 'native-menu']) {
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
checkNativeMenu(original);
checkNativeMenuErrors(original);
checkNativeMenuCapturedTargets(original);
checkShellOverlayCapturedTargets(original);
checkInvalidMenuTarget(original);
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
  // ArkUI 菜单投影：改成打开 Web 菜单、或不再等原版效果 ⇒ fixture 必须红。
  const menuOpens = original.replace(
    'resolution = menus.resolve(target);',
    'menus.open(target, { x: 0, y: 0 }); resolution = undefined;');
  assert.ok(menuOpens !== original, 'expected native menu resolve mutation anchor was not found');
  assert.throws(() => checkNativeMenu(menuOpens));
  const menuNoGrace = original.replace('if (menu.overlayShown === true) return;', 'if (menu.overlayShown === true) finish();');
  assert.ok(menuNoGrace !== original, 'expected native menu grace mutation anchor was not found');
  assert.throws(() => checkNativeMenu(menuNoGrace));
  const menuNoLeafGuard = original.replace(
    'if (row === undefined || row.disabled === true || row.hasChildren === true) return false;',
    'if (row === undefined) return false;');
  assert.ok(menuNoLeafGuard !== original, 'expected native menu leaf guard mutation anchor was not found');
  assert.throws(() => checkNativeMenu(menuNoLeafGuard));
  // 显式 null 被当成"没写目标" ⇒ 非法目标 fixture 必须红。
  const nullFallsBack = original.replace('if (raw === undefined) {', 'if (raw === undefined || raw === null) {');
  assert.ok(nullFallsBack !== original, 'expected menu target absence mutation anchor was not found');
  assert.throws(() => checkInvalidMenuTarget(nullFallsBack));
  // 活动弹层只比 id、不认 kind ⇒ 同 id 异 kind 的 fixture 必须红。
  const popupIgnoresKind = original.replace(
    'if (!isRecord(target) || target.kind !== expected.kind) return false;',
    'if (!isRecord(target)) return false;');
  assert.ok(popupIgnoresKind !== original, 'expected menu popup kind mutation anchor was not found');
  assert.throws(() => checkShellOverlayCapturedTargets(popupIgnoresKind));
  // 侧栏行也去嵌入会话 ⇒ 不导航的 fixture 必须红。
  const sidebarAdopts = original.replace(
    'if (target.kind === OVERLAY_MENU_KIND) {\n\t\t\t\tif (!menu.opened)',
    'if (target !== null) {\n\t\t\t\tif (!menu.opened)');
  assert.ok(sidebarAdopts !== original, 'expected native menu adoption mutation anchor was not found');
  assert.throws(() => checkNativeMenuCapturedTargets(sidebarAdopts));
  // danger 不再透出 ⇒ 投影 fixture 必须红。
  const dangerDropped = original.replace('danger: view.danger === true,', 'danger: false,');
  assert.ok(dangerDropped !== original, 'expected menu danger mutation anchor was not found');
  assert.throws(() => checkNativeMenu(dangerDropped));
  mutants.forEach((source) => {
    assert.ok(source !== original, 'expected mutation anchor was not found');
    assert.throws(() => check(source));
  });
}
console.log('Native plugin settings, right-dock, main panels, session header, shell overlay and native menu passed.');
