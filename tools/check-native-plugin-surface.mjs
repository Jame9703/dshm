import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { settingsEmbedOnboardingSource } from './lib/settings-handoff.mjs';

const client = new URL('../hostcore/plugins/dshm-native-plugin-surface/lib/client.js', import.meta.url);
const original = readFileSync(client, 'utf8');
const addonId = 'original-qa-addon';

function boot(source, mode) {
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
      querySelector: () => null,
      createElement: () => ({ dataset: {} }),
    },
  };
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

const picker = 'const onboardingActive=useSessions(state=>{return true;}); onboardingActive';
const adapted = settingsEmbedOnboardingSource(picker);
assert.equal(settingsEmbedOnboardingSource(adapted), adapted);
for (const mode of [undefined, 'settings']) {
  const active = runInNewContext(adapted, {
    __DSHM_NATIVE_PLUGIN_SURFACE_MODE__: mode,
    useSessions: (use) => use({}),
  });
  assert.equal(active, mode !== 'settings');
}
assert.throws(() => settingsEmbedOnboardingSource('changed upstream selector'));
check(original);
if (process.argv.includes('--self-test')) {
  const mutants = [
    original.replace('if (mode !== MODE_SETTINGS) return;', 'if (false) return;'),
    original.replace("const SECTION_VIEW_FACTORY = 'settings.section.view';",
      "const SECTION_VIEW_FACTORY = 'settings.invalid.view';"),
  ];
  mutants.forEach((source) => {
    assert.notEqual(source, original);
    assert.throws(() => check(source));
  });
}
console.log('Native plugin settings surface passed.');
