import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { settingsEmbedOnboardingSource } from './lib/settings-handoff.mjs';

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

const picker = 'const onboardingActive=useSessions(state=>{return true;}); onboardingActive';
const adapted = settingsEmbedOnboardingSource(picker);
assert.equal(settingsEmbedOnboardingSource(adapted), adapted);
for (const mode of [undefined, 'settings', 'right-dock', 'main-panel']) {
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
  mutants.forEach((source) => {
    assert.ok(source !== original, 'expected mutation anchor was not found');
    assert.throws(() => check(source));
  });
}
console.log('Native plugin settings, right-dock and main panels passed.');
