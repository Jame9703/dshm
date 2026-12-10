// tools/lib/native-plugin-sidebar-session-details.mjs
// Sidebar session-details surface for the staged workspace client build.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { pathToFileURL } from 'node:url';

const WORKSPACE_CLIENT = 'node_modules/@deepseek-ai/dsh-client-ui-workspace/lib/client.js';
const ANCHOR_FN = 'function WorkspaceBrowser(';
const ANCHOR_REG = '},WorkspaceBrowser));';
const HELPER_NAME = 'DshmNativeSidebarSessionDetails';
const HELPER_DEF_ANCHOR = `function ${HELPER_NAME}(`;
const HELPER = `function DshmNativeSidebarSessionDetails({useSessions,renderSlot}){const sessionId=globalThis.__DSHM_NATIVE_PLUGIN_SURFACE_SESSION_ID__;const row=useSessions(s=>typeof sessionId==='string'&&Object.hasOwn(s.byId,sessionId)?s.byId[sessionId]:undefined);if(!row||row.blank||row.archived)return null;return(0,react_jsx_runtime.jsxs)('section',{'data-dshm-native-sidebar-session-details':sessionId,children:['leading','trailing','hover'].map(kind=>renderSlot('sidebar.session.row.'+kind,{sessionId}))})}`;
const REG_MODE = `globalThis.__DSHM_NATIVE_PLUGIN_SURFACE_MODE__==='sidebar-session-details'`;
const REG_PATCHED = `},${REG_MODE}?${HELPER_NAME}:WorkspaceBrowser));`;

function count(haystack, needle) {
  let total = 0;
  for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + needle.length)) total += 1;
  return total;
}

function transformSource(source) {
  const fnCount = count(source, ANCHOR_FN);
  const regOriginalCount = count(source, ANCHOR_REG);
  const regPatchedCount = count(source, REG_PATCHED);
  const helperCount = count(source, HELPER_DEF_ANCHOR);

  if (fnCount === 1 && regOriginalCount === 0 && regPatchedCount === 1 && helperCount === 1) {
    return source; // already fully patched, nothing to do
  }

  const fresh = fnCount === 1 && regOriginalCount === 1 && regPatchedCount === 0 && helperCount === 0;
  if (!fresh) {
    throw new Error(
      '[sidebar-session-details] refuse to patch: expected exactly one anchor pair, got ' +
        JSON.stringify({ fnCount, regOriginalCount, regPatchedCount, helperCount })
    );
  }

  const fnAt = source.indexOf(ANCHOR_FN);
  let out = source.slice(0, fnAt) + HELPER + '\n' + source.slice(fnAt);
  const regAt = out.indexOf(ANCHOR_REG);
  out = out.slice(0, regAt) + REG_PATCHED + out.slice(regAt + ANCHOR_REG.length);
  return out;
}

function resolveTarget(stage) {
  if (typeof stage !== 'string' || stage.length === 0) {
    throw new Error('[sidebar-session-details] stage must be a non-empty path string');
  }
  const direct = path.resolve(stage);
  if (fs.existsSync(direct) && fs.statSync(direct).isFile()) return direct;
  return path.join(direct, WORKSPACE_CLIENT);
}

function emit(log, message) {
  if (typeof log === 'function') log(message);
  else if (log && typeof log.log === 'function') log.log(message);
}

export function patchNativePluginSidebarSessionDetails(stage, log) {
  const target = resolveTarget(stage);
  const source = fs.readFileSync(target, 'utf8');
  const patched = transformSource(source);
  if (patched !== source) {
    fs.writeFileSync(target, patched, 'utf8');
    emit(log, `[sidebar-session-details] patched ${target}`);
  } else {
    emit(log, `[sidebar-session-details] already patched ${target}`);
  }
  return patched;
}

function runTransformSelfTest() {
  const checks = [];
  const check = (name, ok) => checks.push({ name, ok: Boolean(ok) });
  const sample =
    'a=1;\nfunction WorkspaceBrowser(p){return p}\nr=reg(mount({slot:"sidebar.workspaces"},WorkspaceBrowser));\nb=2;\n';

  const once = transformSource(sample);
  check('transform: helper injected', once.includes(HELPER));
  check('transform: registration conditional', once.includes(REG_PATCHED));
  check('transform: original anchor consumed', !once.includes(ANCHOR_REG));
  check('transform: idempotent', transformSource(once) === once);

  const registration = (mode) => {
    let registered;
    const sandbox = {
      reg: (value) => {
        registered = value;
      },
      mount: (_config, Component) => Component,
    };
    vm.createContext(sandbox);
    sandbox.__DSHM_NATIVE_PLUGIN_SURFACE_MODE__ = mode;
    vm.runInContext(once, sandbox);
    return registered;
  };

  const targetPick = registration('sidebar-session-details');
  check(
    'registration: target mode selects the helper',
    typeof targetPick === 'function' && targetPick.name === HELPER_NAME
  );
  for (const mode of ['workspace', 'assistant-actions', '', undefined, null]) {
    const pick = registration(mode);
    check(
      `registration: mode ${mode === undefined ? 'undefined' : JSON.stringify(mode)} keeps WorkspaceBrowser`,
      typeof pick === 'function' && pick.name === 'WorkspaceBrowser'
    );
  }

  let threw = false;
  try {
    transformSource(once.replace(REG_PATCHED, ANCHOR_REG));
  } catch {
    threw = true;
  }
  check('transform: half-patch rejected', threw);
  return checks;
}

function runBehaviorSelfTest() {
  const sandbox = { react_jsx_runtime: { jsxs: (type, props) => ({ type, props }) } };
  vm.createContext(sandbox);
  vm.runInContext(`${HELPER}\n;globalThis.__dshmFn = ${HELPER_NAME};`, sandbox);

  const checks = [];
  const check = (name, ok) => checks.push({ name, ok: Boolean(ok) });
  const byId = { exact: { blank: false, archived: false } };
  const calls = [];
  const renderSlot = (name, args) => {
    calls.push([name, args]);
    return name;
  };
  const useSessions = (selector) => selector({ byId });

  sandbox.__DSHM_NATIVE_PLUGIN_SURFACE_SESSION_ID__ = 'exact';
  const exact = sandbox.__dshmFn({ useSessions, renderSlot });
  check('exact: renders section', exact && exact.type === 'section');
  check('exact: carries session id', exact && exact.props['data-dshm-native-sidebar-session-details'] === 'exact');
  check(
    'exact: renders three slots',
    calls.length === 3 && calls[0][0] === 'sidebar.session.row.leading' && calls[2][0] === 'sidebar.session.row.hover'
  );

  byId.exact.blank = true;
  check('blank: returns null', sandbox.__dshmFn({ useSessions, renderSlot }) === null);

  sandbox.__DSHM_NATIVE_PLUGIN_SURFACE_SESSION_ID__ = 'outsider';
  check('outsider: returns null', sandbox.__dshmFn({ useSessions, renderSlot }) === null);
  return checks;
}

const isDirect = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isDirect) {
  const checks = [...runTransformSelfTest(), ...runBehaviorSelfTest()];
  const failed = checks.filter((entry) => !entry.ok);
  for (const entry of checks) console.log(`${entry.ok ? 'ok' : 'FAIL'} ${entry.name}`);
  if (failed.length > 0) {
    console.error(`[sidebar-session-details] selfTest failed ${failed.length}/${checks.length}`);
    process.exitCode = 1;
  } else {
    console.log(`[sidebar-session-details] selfTest passed ${checks.length}/${checks.length}`);
  }
}
