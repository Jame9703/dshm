import assert from 'node:assert/strict';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import { readFileSync } from 'node:fs';

const skinPath = 'entry/src/main/ets/desktop/DesktopOriginalSkin.ets';
const dataPath = 'entry/src/main/ets/desktop/DesktopWorkspaceData.ets';
const workspacePath = 'entry/src/main/ets/pages/DesktopWorkspace.ets';
const surfacePath = 'entry/src/main/ets/desktop/DesktopNativePluginSurface.ets';
const settingsPath = 'entry/src/main/ets/view/SettingsPane.ets';
const webAppPath = 'entry/src/main/ets/pages/WebApp.ets';
const scriptPath = 'entry/src/main/ets/desktop/DesktopWorkspaceSkinScript.ets';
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

/**
 * 把「皮肤家族」的判据本身也从源码里取出来执行：这样"判据被改成恒真"的变异体
 * 会真的进到被测逻辑里，而不是被测试侧的桩掩盖。
 */
function executableSkinPredicate(source) {
  const constAt = source.indexOf('const SKIN_PLUGIN_SEGMENT');
  const fnAt = source.indexOf('function isSkinPlugin(');
  assert(constAt >= 0 && fnAt > constAt, 'the skin family predicate must stay extractable');
  const constEnd = source.indexOf('\n', constAt) + 1;
  const fnEnd = source.indexOf('\n}', fnAt) + 2;
  const code = source.slice(constAt, constEnd) + source.slice(fnAt, fnEnd) + '\nisSkinPlugin';
  return stripTypeScriptTypes(code, { mode: 'strip' });
}

function executableStorageSignal(source) {
  const start = source.indexOf('export function desktopWorkspaceSkinStorageSignalScript(');
  const end = source.indexOf('\nexport function desktopWorkspaceSkinStart(', start);
  assert(start >= 0 && end > start, 'shared storage signal function must remain extractable');
  const code = source.slice(start, end).replace('export function desktopWorkspaceSkinStorageSignalScript',
    'function desktopWorkspaceSkinStorageSignalScript') + '\ndesktopWorkspaceSkinStorageSignalScript';
  return stripTypeScriptTypes(code, { mode: 'strip' });
}

function verifyStorageProfileBoundary(surface, settings, skin, webApp) {
  // 共享存储的三条路径各自显式：输入浮层、行内投影、以及**只有**原版设置面才带 `shareOriginalWebStorage`。
  assert.ok(surface.includes('shareOriginalWebStorage: boolean = false') &&
    surface.includes('incognitoMode: !(this.inputOverlayMode() || this.rowProjectionMode() ||\n' +
      '        (this.shareOriginalWebStorage && this.mode === DESKTOP_NATIVE_PLUGIN_MODE_SETTINGS))'),
  'only the explicit original settings mode can opt into the regular profile');
  assert.equal((settings.match(/shareOriginalWebStorage:\s*true/g) ?? []).length, 1,
    'only the trusted original-plugin settings surface opts in');
  assert.ok(skin.includes("Web({ src: 'about:blank', controller: controller, incognitoMode: false })"),
    'the bounded same-origin skin sampler reads the regular browser profile');
  assert.ok(webApp.includes('this.installDesktopSkinStorageSignal(event.url)') &&
    webApp.includes('emitter.emit(DESKTOP_WORKSPACE_SKIN_STORAGE_EVENT, { data: origin })'),
  'the ordinary desktop WebUI sends same-origin invalidations to an active native skin');
  const script = read(scriptPath);
  assert.ok(script.includes('if (tracked && previous !== store.getItem(key)) signalChange();') &&
    script.includes('if (existed) signalChange();') && script.includes('if (changed) signalChange();'),
  'only actual localStorage mutations signal a recapture');
  assert.ok(surface.includes('emitter.emit(DESKTOP_WORKSPACE_SKIN_STORAGE_EVENT, { data: this.origin })'),
    'native settings reports only its already-bound Host origin');
}

function verifyStorageSignalBehavior(source) {
  const runStorageSignal = runInNewContext(executableStorageSignal(source), {
    DESKTOP_WORKSPACE_SKIN_STORAGE_SIGNAL_PREFIX: '__DSHM_DESKTOP_SKIN_STORAGE__:', JSON, Object, String
  });
  const values = new Map();
  class StorageMock {
    getItem(key) { return values.has(key) ? values.get(key) : null; }
    setItem(key, value) { values.set(key, String(value)); }
    removeItem(key) { values.delete(key); }
    clear() { values.clear(); }
    get length() { return values.size; }
  }
  const messages = [];
  const localStorage = new StorageMock();
  const page = { location: { origin: 'http://127.0.0.1:8787' }, localStorage: localStorage };
  page.top = page;
  const script = runStorageSignal(page.location.origin, 'epoch-5', false);
  runInNewContext(script, {
    window: page, location: page.location, Storage: StorageMock, Object, JSON, String,
    console: { info: message => messages.push(message) }
  });
  assert.equal(localStorage.setItem('preferences', 'on'), undefined);
  assert.equal(localStorage.getItem('preferences'), 'on');
  assert.deepEqual(messages, ['__DSHM_DESKTOP_SKIN_STORAGE__:epoch-5'],
    'an actual write emits immediately, with no key or value');
  localStorage.setItem('preferences', 'on');
  assert.equal(messages.length, 1, 'writing the existing value does not emit another invalidation');
  localStorage.removeItem('missing');
  assert.equal(messages.length, 1, 'removing a missing key is not a storage change');
  localStorage.removeItem('preferences');
  assert.equal(messages.length, 2, 'removing an existing key emits one invalidation');
  localStorage.clear();
  assert.equal(messages.length, 2, 'clearing empty storage is not a storage change');
  localStorage.setItem('one', '1');
  localStorage.clear();
  assert.equal(messages.length, 4, 'clear invalidates only when storage actually changed');

  const otherMessages = [];
  const otherStorage = new StorageMock();
  const otherPage = { location: { origin: 'http://other.example' }, localStorage: otherStorage };
  otherPage.top = otherPage;
  runInNewContext(runStorageSignal(page.location.origin, 'epoch-6', false), {
    window: otherPage, location: otherPage.location, Storage: StorageMock, Object, JSON, String,
    console: { info: value => otherMessages.push(value) }
  });
  otherStorage.setItem('key', 'value');
  assert.equal(otherMessages.length, 0, 'a different origin receives no storage observer');
}

function makeSkin(source, calls = []) {
  class Cancellation { constructor() { this.cancelled = false; } cancel() { this.cancelled = true; } }
  class Controller { constructor() { this.id = Math.random(); } }
  class WebBuilder {
    constructor() { this.handlers = {}; }
    width() { return this; } height() { return this; } opacity() { return this; } position() { return this; }
    incognitoMode(value) { this.incognito = value; return this; }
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
    onConsole(callback) { this.handlers.console = callback; return this; }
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
  const emitterHandlers = new Map();
  const emitter = {
    on: (eventId, callback) => emitterHandlers.set(eventId, callback),
    off: (eventId, callback) => { if (emitterHandlers.get(eventId) === callback) emitterHandlers.delete(eventId); }
  };
  const Ctor = runInNewContext(executableSkin(source) + '\nDesktopOriginalSkin', {
    RpcCancellation: Cancellation,
    webview: { WebviewController: Controller },
    getBoolean: (row, key) => row?.[key], getString: (row, key) => row?.[key], parseJson: JSON.parse,
    skinImage: value => typeof value === 'string' && value.startsWith('data:image/') ? value : '',
    desktopHostItems: result => result.items,
    desktopNativePluginTarget: value => value + '/plugin-runtime',
    desktopNativePluginOrigin: value => new URL(value).origin,
    desktopWorkspaceSkinOrigin: value => new URL(value).origin,
    DESKTOP_WORKSPACE_SKIN_STORAGE_EVENT: 'dshm.desktop.skin.storage.invalidated',
    emitter,
    SKIN_DIAG_DOMAIN: 0, SKIN_DIAG_TAG: '', hilog: { debug() {}, info() {}, warn() {} },
    isSkinPlugin: runInNewContext(executableSkinPredicate(source), {}),
    DESKTOP_WORKSPACE_SKIN_IMAGE_CHARS: 100,
    DESKTOP_WORKSPACE_SKIN_READ: 'read',
    desktopWorkspaceSkinStart: () => 'start',
    SKIN_TIMEOUT_MS: 9000, SKIN_POLL_MS: 250,
    HitTestMode: { None: 'None' }, WebDarkMode: { Auto: 'Auto' }, MixedMode: { None: 'None' },
    Web: () => { const builder = new WebBuilder(); webBuilders.push(builder); return builder; },
    setInterval: () => 4, clearInterval: () => {}, clearTimeout: () => {},
    setTimeout: callback => { callback(); return 1; },
    Date, console, url: { URL: { parseURL: value => new URL(value) } },
    Object, Array, Promise, RegExp, Math
  });
  const item = enabled => ({ moduleName: '@smalltailqwq/dsh-client-ui-skin-maid-atelier', enabled });
  return { skin: new Ctor(), Host, item, Controller, Cancellation, webBuilders, emitterHandlers };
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
  skin.consume(JSON.stringify({ state: 'ready', backdrop: 'data:image/png;base64,AA==', trim: 'trim',
    sidebarSwag: 'data:image/png;base64,AA==', sidebarCorner: 'data:image/png;base64,AA==',
    composerLace: 'data:image/png;base64,AA==' }));
  skin.pluginManagerChanged();
  await turn();
  assert.equal(skin.webMounted, false, 'unchanged manager state does not recapture after a finished sample');
  assert.equal(skin.controller, firstController);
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

async function verifyStorageInvalidationCoalescesAndKeepsDirtyState(source) {
  const { skin, Host, item, emitterHandlers } = makeSkin(source);
  const host = new Host([
    { ok: true, items: [item(true)] },
    { ok: true, items: [item(true)] },
    { ok: true, items: [item(true)] }
  ]);
  const artwork = [];
  skin.onArtwork = value => artwork.push(value);
  skin.host = host;
  skin.launchUrl = 'https://skin.example/';
  skin.appearance = 'dark';
  skin.aboutToAppear();
  await turn();
  assert.equal(skin.webMounted, true, 'enabled skin mounts a bounded sampler');
  assert.equal(skin.sampleStorageRevision, 0);
  skin.controllerAttached = true;
  skin.readyDoc = true;

  const notify = emitterHandlers.get('dshm.desktop.skin.storage.invalidated');
  assert.equal(typeof notify, 'function', 'active ArkUI skin listens to value-free invalidations');
  notify({ data: 'https://skin.example' });
  notify({ data: 'https://skin.example' });
  assert.equal(skin.storageRevision, 2);
  assert.equal(skin.webMounted, true, 'in-flight capture is not cancelled by a storage write');

  skin.consume(JSON.stringify({ state: 'ready', backdrop: 'data:image/png;base64,AA==',
    trim: '', sidebarSwag: '', sidebarCorner: '', composerLace: '' }));
  await turn();
  assert.equal(skin.webMounted, true, 'dirty revision gets one trailing bounded recapture');
  assert.equal(skin.sampleStorageRevision, 2, 'trailing sample binds to the newest dirty revision');
  skin.consume(JSON.stringify({ state: 'ready', backdrop: 'data:image/png;base64,AQ==',
    trim: '', sidebarSwag: '', sidebarCorner: '', composerLace: '' }));
  assert.equal(skin.storageDirty, false, 'successful current revision clears the dirty latch');
  assert.equal(skin.webMounted, false, 'successful capture releases ArkWeb');
  assert.equal(skin.backdrop, 'data:image/png;base64,AQ==');

  notify({ data: 'https://other.example' });
  assert.equal(skin.storageRevision, 2, 'another Host origin is ignored');
  notify({ data: 'https://skin.example' });
  await turn();
  assert.equal(skin.webMounted, true, 'a later same-origin write starts one short sample');
  assert.equal(host.requests.length, 3, 'coalesced bursts perform one current loader read each');
}

async function verifyDefaultThenStockReenable(source) {
  const { skin, Host, item, emitterHandlers } = makeSkin(source);
  const host = new Host([
    { ok: true, items: [item(true)] },
    { ok: true, items: [item(false)] },
    { ok: true, items: [item(false)] },
    { ok: true, items: [item(true)] }
  ]);
  skin.host = host;
  skin.launchUrl = 'https://skin.example/';
  skin.appearance = 'dark';
  skin.aboutToAppear();
  await turn();
  assert.equal(skin.knownEnabled, true);
  assert.equal(skin.webMounted, true);
  skin.consume(JSON.stringify({ state: 'ready', backdrop: 'data:image/png;base64,AA==', trim: '',
    sidebarSwag: 'data:image/png;base64,AA==', sidebarCorner: '', composerLace: 'data:image/png;base64,AA==' }));
  assert.equal(skin.backdrop.length > 0, true);

  skin.pluginManagerChanged();
  await turn();
  assert.equal(skin.knownEnabled, false, 'default selection is confirmed by the real disabled loader row');
  assert.equal(skin.webMounted, false, 'disabled row creates no hidden sampler');
  assert.equal(skin.backdrop, '', 'default state clears the old native art');

  const notify = emitterHandlers.get('dshm.desktop.skin.storage.invalidated');
  notify({ data: 'https://skin.example' });
  await turn();
  assert.equal(skin.knownEnabled, false, 'a reenable invalidation first rechecks the disabled Host row');
  assert.equal(skin.storageDirty, false, 'confirmed still-disabled state consumes the dirty signal');
  assert.equal(skin.webMounted, false, 'confirmed disabled state remains WebView-free');

  notify({ data: 'https://other.example' });
  assert.equal(host.requests.length, 3, 'foreign origin cannot recheck or mount another Host');
  notify({ data: 'https://skin.example' });
  await turn();
  assert.equal(skin.knownEnabled, true, 'stock reenable is confirmed by the real enabled loader row');
  assert.equal(skin.webMounted, true, 'confirmed reenable remounts the original same-origin sampler');
  assert.equal(skin.storageDirty, true, 'the new sample retains the latest storage revision until captured');
  assert.equal(host.requests.length, 4);
}

/**
 * 皮肤家族的识别不看具体包：任何模块名带 `-skin-` 的已启用插件都会让探针挂载，
 * 画不画由探针读到的图形变量决定；非皮肤插件即使启用也不挂探针。
 * 这条同时锁住"点名单一包"的退化（原生绘制只该认契约，不该认包名）。
 */
async function verifySkinFamilyGate(source) {
  const fork = makeSkin(source);
  fork.skin.alive = true;
  fork.skin.launchUrl = 'https://skin.example/'; fork.skin.appearance = 'dark';
  fork.skin.generation = 1;
  const forkHost = new fork.Host([{ ok: true, items: [{ moduleName: '@someone/another-skin-fork', enabled: true }] }]);
  fork.skin.host = forkHost;
  fork.skin.checkPlugin(1, forkHost, fork.skin.launchUrl, fork.skin.appearance);
  await turn();
  assert.equal(fork.skin.webMounted, true, 'any enabled -skin- module must start the artwork probe');

  const other = makeSkin(source);
  other.skin.alive = true;
  other.skin.launchUrl = 'https://skin.example/'; other.skin.appearance = 'dark';
  other.skin.generation = 1;
  const otherHost = new other.Host([{ ok: true, items: [
    { moduleName: '@deepseek-ai/dsh-client-ui-schedule', enabled: true },
    { moduleName: '@someone/another-skin-fork', enabled: false }
  ] }]);
  other.skin.host = otherHost;
  other.skin.checkPlugin(1, otherHost, other.skin.launchUrl, other.skin.appearance);
  await turn();
  assert.equal(other.skin.webMounted, false,
    'a disabled skin or a non-skin plugin must not start the probe');
}

async function verify(source) {
  await verifyStaleTimeoutDoesNotCancelNewRequest(source);
  await verifyOutOfOrderRead(source);
  await verifyNoRecaptureAndEnableDisable(source);
  await verifyStorageInvalidationCoalescesAndKeepsDirtyState(source);
  await verifyDefaultThenStockReenable(source);
  await verifySkinFamilyGate(source);
}

const source = read(skinPath);
await verify(source);
const surfaceSource = read(surfacePath);
const settingsSource = read(settingsPath);
const webAppSource = read(webAppPath);
const storageScriptSource = read(scriptPath);
verifyStorageProfileBoundary(surfaceSource, settingsSource, source, webAppSource);
verifyStorageSignalBehavior(storageScriptSource);
if (process.argv.includes('--self-test')) {
  await assertThrowsMutant(source.replace(
    'if (!this.current(generation, host, launchUrl, appearance)) { return; }', ''),
  verifyStaleTimeoutDoesNotCancelNewRequest, 'stale setTimeout cancels current read');
  await assertThrowsMutant(source.replace(
    'if (this.probeCurrent(controller, generation)) { this.discard(); }', 'this.discard();'),
  verifyNoRecaptureAndEnableDisable, 'late error callback discards current ArkWeb');
  await assertThrowsMutant(source.replace(
    'if (previousEnabled !== undefined && !changed && !this.storageDirty) { return; }',
    'if (false) { return; }'),
  verifyNoRecaptureAndEnableDisable, 'unchanged plugin state remounts ArkWeb');
  await assertThrowsMutant(source.replace(
    'if (!this.alive || host === undefined || !originMatches)',
    'if (!this.alive || this.knownEnabled !== true || host === undefined || !originMatches)'),
  verifyDefaultThenStockReenable, 'storage invalidation cannot wake a known-disabled plugin');
  await assertThrowsMutant(source.replace(
    'if (!this.current(generation, host, launchUrl, appearance) ||\n        !this.storageDirty || this.webMounted)',
    'if (!this.current(generation, host, launchUrl, appearance) || this.knownEnabled !== true ||\n        !this.storageDirty || this.webMounted)'),
  verifyDefaultThenStockReenable, 'scheduled storage recheck cannot run while the loader is disabled');
  await assert.rejects(async () => verifyStorageProfileBoundary(
    surfaceSource.replace('this.shareOriginalWebStorage && this.mode === DESKTOP_NATIVE_PLUGIN_MODE_SETTINGS', 'true'),
    settingsSource, source, webAppSource), undefined, 'non-settings surfaces must remain incognito');
  await assert.rejects(async () => verifyStorageProfileBoundary(
    surfaceSource, settingsSource.replace('shareOriginalWebStorage: true,', ''), source, webAppSource),
  undefined, 'trusted settings opt-in must stay explicit');
  await assert.rejects(async () => verifyStorageProfileBoundary(
    surfaceSource, settingsSource, source.replace("incognitoMode: false", "incognitoMode: true"), webAppSource),
  undefined, 'bounded skin sampler must share the regular browser storage profile');
  const storageMutant = storageScriptSource.replace(
    'previous !== store.getItem(key)', 'true');
  assert.notEqual(storageMutant, storageScriptSource, 'storage mutation applied');
  assert.throws(() => verifyStorageSignalBehavior(storageMutant),
    'same-value writes must not trigger an invalidation loop');
  await assertThrowsMutant(source.replace(
    'isSkinPlugin(getString(row, \'moduleName\') ?? \'\') && getBoolean(row, \'enabled\') === true',
    'getString(row, \'moduleName\').length > 0 && getBoolean(row, \'enabled\') === true'),
  verifySkinFamilyGate, 'any enabled plugin mounts the skin probe');
  await assertThrowsMutant(source.replace(
    'return moduleName.includes(SKIN_PLUGIN_SEGMENT);', 'return true;'),
  verifySkinFamilyGate, 'the skin family predicate ignores the module segment');
  console.log('--self-test: all lifecycle mutants were rejected');
}

console.log('Native skin lifecycle behavior passed.');
