import assert from 'node:assert/strict';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import { readFileSync } from 'node:fs';

const skinPath = 'entry/src/main/ets/desktop/DesktopOriginalSkin.ets';
const dataPath = 'entry/src/main/ets/desktop/DesktopWorkspaceData.ets';
const workspacePath = 'entry/src/main/ets/pages/DesktopWorkspace.ets';
const read = path => readFileSync(path, 'utf8');
const turn = () => new Promise(resolve => setImmediate(resolve));

function executableSkin(source) {
  const start = source.indexOf('@Component\nexport struct DesktopOriginalSkin {');
  const end = source.indexOf('  build() {', start);
  assert(start >= 0 && end > start, 'skin struct lifecycle methods must remain extractable');
  let code = source.slice(start, end) + '}';
  code = code.replace('@Component\n', '').replace('export struct DesktopOriginalSkin', 'class DesktopOriginalSkin');
  code = code.replace(/^\s*@Prop\s+@Watch\('[^']+'\)\s+/gm, '  ');
  code = code.replace(/^\s*@State\s+/gm, '  ');
  code = code.replace(/^\s*@Builder\s*$/gm, '');
  code = stripTypeScriptTypes(code, { mode: 'strip' });
  return code;
}

function makeSkin(source, calls = []) {
  class Cancellation { constructor() { this.cancelled = false; } cancel() { this.cancelled = true; } }
  class Controller { constructor() { this.id = Math.random(); } }
  class WebBuilder {
    constructor() { this.handlers = {}; }
    width() { return this; } height() { return this; } opacity() { return this; } position() { return this; }
    hitTestBehavior() { return this; } accessibilityLevel() { return this; } javaScriptAccess() { return this; }
    domStorageAccess() { return this; } databaseAccess() { return this; } fileAccess() { return this; }
    geolocationAccess() { return this; } darkMode() { return this; } forceDarkAccess() { return this; }
    mixedMode() { return this; } allowWindowOpenMethod() { return this; } multiWindowAccess() { return this; }
    runJavaScriptOnDocumentStart() { return this; }
    onControllerAttached(callback) { this.handlers.attached = callback; return this; }
    onPageBegin(callback) { this.handlers.pageBegin = callback; return this; }
    onPageEnd(callback) { this.handlers.pageEnd = callback; return this; }
    onErrorReceive(callback) { this.handlers.error = callback; return this; }
    onHttpErrorReceive(callback) { this.handlers.httpError = callback; return this; }
    onRenderExited(callback) { this.handlers.renderExited = callback; return this; }
    onLoadIntercept(callback) { this.handlers.intercept = callback; return this; }
    onPermissionRequest(callback) { this.handlers.permission = callback; return this; }
  }
  class Host {
    constructor(responses = []) { this.responses = responses; this.requests = []; }
    call(...args) {
      this.requests.push(args);
      calls.push(args);
      const response = this.responses.shift();
      if (typeof response === 'function') { return response(...args); }
      return Promise.resolve(response);
    }
  }
  const webBuilders = [];
  const Ctor = runInNewContext(executableSkin(source) + '\nDesktopOriginalSkin', {
    RpcCancellation: Cancellation,
    webview: { WebviewController: Controller },
    getBoolean: (row, key) => row?.[key], getString: (row, key) => row?.[key], parseJson: JSON.parse,
    desktopHostItems: result => result.items,
    desktopNativePluginTarget: value => value + '/plugin-runtime',
    desktopNativePluginOrigin: value => new URL(value).origin,
    MAID_SKIN_PLUGIN: '@smalltailqwq/dsh-client-ui-skin-maid-atelier',
    DESKTOP_WORKSPACE_SKIN_IMAGE_CHARS: 100,
    DESKTOP_WORKSPACE_SKIN_READ: 'read',
    desktopWorkspaceSkinStart: () => 'start',
    SKIN_TIMEOUT_MS: 9000, SKIN_POLL_MS: 250,
    HitTestMode: { None: 'None' }, WebDarkMode: { Auto: 'Auto' }, MixedMode: { None: 'None' },
    Web: () => { const builder = new WebBuilder(); webBuilders.push(builder); return builder; },
    setInterval: () => 4, clearInterval: () => {}, setTimeout: callback => { callback(); return 1; },
    Date, console, url: { URL: { parseURL: value => new URL(value) } },
    Object, Array, Promise, RegExp, Math
  });
  const item = enabled => ({ moduleName: '@smalltailqwq/dsh-client-ui-skin-maid-atelier', enabled });
  return { skin: new Ctor(), Host, item, Controller, Cancellation, webBuilders };
}

async function assertThrowsMutant(mutant, verifyMutant, label) {
  await assert.rejects(() => verifyMutant(mutant), undefined, `--self-test mutant must fail: ${label}`);
}

async function verifyStaleTimeoutDoesNotCancelNewRequest(source) {
  const { skin, Host, Cancellation } = makeSkin(source);
  const oldHost = new Host();
  const activeHost = new Host([() => new Promise(() => {})]);
  skin.alive = true; skin.host = activeHost; skin.launchUrl = 'https://new.example/'; skin.appearance = 'dark';
  skin.generation = 8;
  const activeRead = new Cancellation(); skin.pluginManagerRead = activeRead;
  skin.checkPlugin(7, oldHost, 'https://old.example/', 'light');
  assert.equal(activeRead.cancelled, false);
  assert.equal(oldHost.requests.length, 0);
}

async function verifyOutOfOrderRead(source) {
  const { skin, Host, item } = makeSkin(source);
  let resolveOld;
  let resolveNew;
  const host = new Host([
    () => new Promise(resolve => { resolveOld = resolve; }),
    () => new Promise(resolve => { resolveNew = resolve; })
  ]);
  skin.alive = true; skin.host = host; skin.launchUrl = 'https://skin.example/'; skin.appearance = 'dark';
  skin.generation = 3; skin.knownEnabled = false;
  skin.checkPlugin(3, host, skin.launchUrl, skin.appearance);
  const oldRead = skin.pluginManagerRead;
  skin.checkPlugin(3, host, skin.launchUrl, skin.appearance);
  assert.equal(oldRead.cancelled, true);
  resolveNew({ ok: true, items: [item(true)] });
  await turn();
  const currentController = skin.controller;
  assert.equal(skin.webMounted, true);
  resolveOld({ ok: true, items: [item(false)] });
  await turn();
  assert.equal(skin.webMounted, true);
  assert.equal(skin.controller, currentController);
}

async function verifyNoRecaptureAndEnableDisable(source) {
  const { skin, Host, item, webBuilders } = makeSkin(source);
  const host = new Host([
    { ok: true, items: [item(true)] },
    { ok: true, items: [item(true)] },
    { ok: true, items: [item(false)] },
    { ok: true, items: [item(true)] }
  ]);
  const artwork = [];
  skin.onArtwork = value => artwork.push(value);
  skin.alive = true; skin.host = host; skin.launchUrl = 'https://skin.example/'; skin.appearance = 'dark';
  skin.generation = 1;
  skin.checkPlugin(1, host, skin.launchUrl, skin.appearance);
  await turn();
  const firstController = skin.controller;
  assert.equal(skin.webMounted, true);
  skin.pluginManagerChanged();
  await turn();
  assert.equal(skin.controller, firstController, 'unrelated plugin event must not remount ArkWeb');
  skin.backdrop = 'data:image/png;base64,AA=='; skin.trim = 'trim';
  skin.artworkSwag = 'swag'; skin.artworkCorner = 'corner'; skin.artworkComposerLace = 'lace';
  skin.pluginManagerChanged();
  await turn();
  assert.equal(skin.webMounted, false);
  assert.equal(skin.backdrop, ''); assert.equal(skin.trim, '');
  assert.equal(JSON.stringify(artwork.at(-1)), '{"swag":"","corner":"","composerLace":""}');
  const oldController = firstController; const oldGeneration = 1;
  skin.probeWeb(oldController, oldGeneration);
  const oldCallbacks = webBuilders.at(-1).handlers;
  skin.pluginManagerChanged();
  await turn();
  const newController = skin.controller; const newGeneration = skin.generation;
  assert.equal(skin.webMounted, true);
  assert.notEqual(newController, oldController);
  const epoch = skin.documentEpoch;
  oldCallbacks.pageBegin({});
  oldCallbacks.renderExited({});
  assert.equal(skin.webMounted, true, 'late callbacks from retired ArkWeb must not discard the new capture');
  assert.equal(skin.controller, newController);
  assert.equal(skin.documentEpoch, epoch, 'retired page-begin must not mutate the new document state');
  assert.equal(skin.generation, newGeneration);
}

async function verify(source) {
  await verifyStaleTimeoutDoesNotCancelNewRequest(source);
  await verifyOutOfOrderRead(source);
  await verifyNoRecaptureAndEnableDisable(source);
}

const source = read(skinPath);
await verify(source);
if (process.argv.includes('--self-test')) {
  await assertThrowsMutant(source.replace(
    'if (!this.current(generation, host, launchUrl, appearance)) { return; }', ''),
  verifyStaleTimeoutDoesNotCancelNewRequest, 'stale setTimeout cancels current read');
  await assertThrowsMutant(source.replace(
    'if (this.probeCurrent(controller, generation)) { this.discard(); }', 'this.discard();'),
  verifyNoRecaptureAndEnableDisable, 'late error callback discards current ArkWeb');
  await assertThrowsMutant(source.replace(
    'if (previousEnabled !== undefined && !changed) { return; }', 'if (false) { return; }'),
  verifyNoRecaptureAndEnableDisable, 'unchanged plugin state remounts ArkWeb');
  console.log('--self-test: all lifecycle mutants were rejected');
}

console.log('Native skin lifecycle behavior passed.');
