#!/usr/bin/env node
/**
 * 门禁：自带插件的**真实浏览器半边客户端**验收（离线 vm + 真壳垫片 + 合成桥响应）。
 *
 * 【为什么单开一条】`check-plugin-compat` 只对账"能力表 ↔ 两壳 methodList"，不证明插件
 * 真的把入口挂上了、按钮真的把动作发给了桥。已有的云同步 / 设备面板门禁各自很深，但没有
 * 一条把**多个代表性 UI 客户端**放在同一轮里、用同一份真垫片跑"注册 + 动作"的验收。
 *
 * 【怎么跑】对每个客户端：
 *   ① 从 `entry/.../WebApp.ets` 取**逐字**的 `PLUGIN_COMPAT_JS`（设备上跑的就是这段）；
 *   ② 在 vm 里注入 `__DSHM_BRIDGES__`（合成响应）与最小模块加载器（React / jsx-runtime /
 *      primitives / locale / slots / documentPreviews）；
 *   ③ 执行真实 `lib/client.js`，调用导出的 `apply(ctx)`，记录**实际注册**；
 *   ④ 渲染注册到的组件，点真实按钮，断言桥收到的参数与降级形态。
 *
 * 覆盖：云同步（settings.section + 动作）、远程/设备（sidebar.panellist + main 注册）、
 * 系统预览（documentPreviews + 槽位 + 打开路径）、朗读/分享（assistant-actions + 正文清洗）。
 *
 * 退出码：0 通过；1 判定失败；3 前置文件缺失。
 * 用法：node tools/check-plugin-ui-acceptance.mjs
 */
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import vm from 'node:vm';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SHELL = join(ROOT, 'entry/src/main/ets/pages/WebApp.ets');
const SHIM_START = 'const PLUGIN_COMPAT_JS: string = ' + String.fromCharCode(96);
const SHIM_END = '\n})();';

function readShim() {
  if (!existsSync(SHELL)) { return undefined; }
  const source = readFileSync(SHELL, 'utf8');
  const start = source.indexOf(SHIM_START);
  const end = start < 0 ? -1 : source.indexOf(SHIM_END, start);
  if (start < 0 || end < 0) { return undefined; }
  return source.slice(start + SHIM_START.length, end + SHIM_END.length);
}

const SHIM = readShim();
const CLIENTS = {
  cloud: 'hostcore/plugins/dshm-cloud-sync/lib/client.js',
  remote: 'hostcore/plugins/dshm-remote-pc-entry/lib/client.js',
  office: 'hostcore/plugins/dshm-office-system-preview/lib/client.js',
  readAloud: 'hostcore/plugins/dshm-read-aloud/lib/client.js'
};
for (const file of [SHELL, ...Object.values(CLIENTS).map((rel) => join(ROOT, rel))]) {
  if (!existsSync(file)) {
    console.error(`❌ 缺少前置文件：${file}`);
    process.exit(3);
  }
}

let passed = 0;
const failures = [];
function ok(name, condition, detail = '') {
  if (condition) { passed += 1; return true; }
  failures.push(name);
  console.log(`  FAIL  ${name}${detail ? `（${detail}）` : ''}`);
  return false;
}

/* ── 最小 React / JSX 运行时（一次遍历渲染，够断言注册与点击）────────────── */
function createRuntime() {
  const registrations = [];
  const previews = [];
  const dictionaries = new Map();
  const hookValues = [];
  const hookRefs = [];
  let hookCursor = 0;

  const Fragment = Symbol.for('dshm.fragment');
  const React = {
    Fragment,
    createElement(type, props, ...children) {
      return { type, props: props === null || props === undefined ? {} : props, children: children.flat(Infinity) };
    },
    useState(initial) {
      const index = hookCursor++;
      if (!(index in hookValues)) {
        hookValues[index] = typeof initial === 'function' ? initial() : initial;
      }
      return [hookValues[index], (value) => { hookValues[index] = typeof value === 'function' ? value(hookValues[index]) : value; }];
    },
    useRef(initial) {
      const index = hookCursor++;
      if (!(index in hookRefs)) { hookRefs[index] = { current: initial }; }
      return hookRefs[index];
    },
    useMemo(factory) { return factory(); },
    useCallback(fn) { return fn; },
    useEffect(effect) { const off = effect(); if (typeof off === 'function') { void off; } }
  };
  const jsxRuntime = { jsx: React.createElement, jsxs: React.createElement, Fragment };
  const primitives = new Proxy({}, {
    get(_target, key) {
      if (key === 'classifyFileType') { return () => 'document'; }
      if (key === 'fileSizeText') { return () => ''; }
      if (typeof key !== 'string') { return undefined; }
      return (props) => React.createElement(key === 'Button' ? 'button' : 'div', props, props === undefined ? [] : props.children);
    }
  });
  const locale = {
    register(namespace, dictionary) { dictionaries.set(namespace, dictionary); },
    bind(namespace) {
      return (key) => {
        const dict = dictionaries.get(namespace);
        return dict && dict.zh && dict.zh[key] !== undefined ? dict.zh[key] : key;
      };
    }
  };
  const slots = {
    inject(_name, factory) { return factory(); },
    register(options, Component) { registrations.push({ ...options, Component }); return () => {}; }
  };
  return { React, jsxRuntime, primitives, locale, slots, registrations, previews, resetHooks: () => { hookCursor = 0; } };
}

/* ── 展开函数组件，只留原生节点；用于找文案与按钮 ──────────────────────── */
function flatten(node, React) {
  if (node === null || node === undefined || node === false || node === true) { return null; }
  if (Array.isArray(node)) { return node.map((item) => flatten(item, React)).filter((item) => item !== null); }
  if (typeof node === 'string' || typeof node === 'number') { return String(node); }
  const children = node.children.length > 0
    ? node.children
    : (node.props && node.props.children !== undefined ? [].concat(node.props.children) : []);
  if (node.type === React.Fragment) { return flatten(children, React); }
  if (typeof node.type === 'function') {
    try {
      return flatten(node.type({ ...node.props, ...(children.length === 0 ? {} : { children }) }), React);
    } catch (error) {
      return `[component-error:${error.message}]`;
    }
  }
  return { tag: String(node.type), props: node.props, children: children.map((item) => flatten(item, React)).filter((item) => item !== null) };
}

function textOf(node) {
  if (node === null || node === undefined) { return ''; }
  if (typeof node === 'string') { return node; }
  if (Array.isArray(node)) { return node.map(textOf).join(' '); }
  return node.children.map(textOf).join(' ');
}

function nodesOf(node, out = []) {
  if (node === null || node === undefined) { return out; }
  if (Array.isArray(node)) { for (const item of node) { nodesOf(item, out); } return out; }
  if (typeof node === 'object') {
    out.push(node);
    for (const child of node.children) { nodesOf(child, out); }
  }
  return out;
}

/* ── 挂载一个真实客户端 ────────────────────────────────────────────────── */
function cloudSourceOf(text) {
  const mutation = process.env.DSHM_ACCEPT_MUTATION || '';
  if (mutation === 'unit') {
    /* 修复前：清单统计说「已同步」而非原生口径「同步表 N 项」。 */
    return text.split("'unit.synced': '同步表 {count} 项 · {size}'")
      .join("'unit.synced': '已同步 {count} 项 · {size}'");
  }
  if (mutation === 'progress') {
    /* 修复前：上传中也一律显示「成功 N」，而不是本地阶段「本地已准备 N」。 */
    return text.split("p.task === 'upload' && p.stage !== 'done'\n\t\t\t\t\t\t? t('progress.prepared', { count: p.succeeded })\n\t\t\t\t\t\t: t('progress.success', { count: p.succeeded })")
      .join("t('progress.success', { count: p.succeeded })");
  }
  return text;
}

function mount(relativeFile, bridges) {
  const runtime = createRuntime();
  let exported;
  const sandbox = {
    __DSHM_BRIDGES__: bridges,
    document: {
      createElement: () => ({ dataset: {}, appendChild() {}, textContent: '' }),
      head: { appendChild() {} },
      querySelector: () => null
    },
    navigator: {},
    console: { warn() {}, error() {}, log() {} },
    setTimeout: (fn) => { fn(); return 1; },
    clearTimeout() {},
    setInterval: () => 1,
    clearInterval() {}
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  const services = {
    react: runtime.React,
    'react/jsx-runtime': runtime.jsxRuntime,
    '@deepseek-ai/dsh-client-ui-primitives': runtime.primitives
  };
  sandbox.window.__ModuleLoader__ = {
    load(module) {
      exported = module.factory((spec) => services[spec] ?? {});
    }
  };
  vm.runInNewContext(SHIM, sandbox, { timeout: 5000 });
  const source = readFileSync(join(ROOT, relativeFile), 'utf8');
  vm.runInNewContext(relativeFile === CLIENTS.cloud ? cloudSourceOf(source) : source, sandbox, { timeout: 5000 });
  const ctx = {
    effect: (effect) => { const off = effect(); if (typeof off === 'function') { void off; } },
    slots: runtime.slots,
    locale: runtime.locale,
    documentPreviews: { register: (definition) => { runtime.previews.push(definition); } },
    layout: { selectPanel() {} }
  };
  if (exported === undefined || typeof exported.apply !== 'function') {
    throw new Error(`${relativeFile} 材料化后没有导出 apply`);
  }
  exported.apply(ctx);
  const render = (Component, props) => {
    runtime.resetHooks();
    return flatten(runtime.React.createElement(Component, props), runtime.React);
  };
  const click = (tree, predicate) => {
    const node = nodesOf(tree).find((item) => typeof item.props.onClick === 'function' && predicate(item));
    if (node === undefined) { return false; }
    node.props.onClick();
    return true;
  };
  return { ...runtime, sandbox, exported, render, click, ctx };
}

/* ── A. 云同步：分区注册 + 进度/同步表文案 + 三个动作 ─────────────────── */
function checkCloud() {
  const actions = [];
  let stateCalls = 0;
  const state = {
    ready: true, signedIn: true, accountLabel: '138****5678', displayName: '华为账号用户',
    cloudBadge: '已连接', cloudOk: true, enabled: true, lastSyncText: '上传 12 项',
    pendingSessions: 13, pendingBytes: 2048, pluginCount: 0, plugins: [],
    units: { session: { count: 12, bytes: 2048 }, skill: { count: 4, bytes: 0 }, plugin_manifest: { count: 1, bytes: 512 } },
    busy: true, progress: { task: 'upload', stage: 'cloud_sync', total: 12, succeeded: 9, failed: 0, skipped: 0, note: '正在云端同步 9/12', finished: false }
  };
  const live = mount(CLIENTS.cloud, {
    cloudSyncState: () => { stateCalls += 1; return JSON.stringify(state); },
    cloudSyncAction: (action) => { actions.push(action); return JSON.stringify({ ok: true, message: `受理 ${action}` }); }
  });
  const section = live.registrations.find((entry) => entry.name === 'settings.section' && entry.id === 'dshm-cloud-sync');
  ok('云同步：注册 settings.section/dshm-cloud-sync', section !== undefined);
  ok('云同步：分区标签为「云同步」', section !== undefined && section.label() === '云同步');
  const props = { close() {}, renderSlot: () => [], t: (key) => key };
  const tree = live.render(section.Component, props);
  const text = textOf(tree);
  ok('云同步：读到合成状态（账号）', text.includes('138****5678'), text.slice(0, 120));
  ok('云同步：同步表计数用「同步表 N 项」', text.includes('同步表 12 项'), text.slice(0, 240));
  ok('云同步：上传中显示「本地已准备 9」', text.includes('本地已准备 9'), text.slice(0, 240));

  /* 动作用一份空闲态的独立挂载：真实组件会把首次状态留在 hooks 里，
   * 不能靠改桥里的对象让已渲染的实例自动变成空闲。 */
  state.busy = false;
  state.progress = { task: 'upload', stage: 'done', total: 12, succeeded: 12, failed: 0, skipped: 0, note: '', finished: true };
  const idle = mount(CLIENTS.cloud, {
    cloudSyncState: () => { stateCalls += 1; return JSON.stringify(state); },
    cloudSyncAction: (action) => { actions.push(action); return JSON.stringify({ ok: true, message: `受理 ${action}` }); }
  });
  const idleSection = idle.registrations.find((entry) => entry.id === 'dshm-cloud-sync');
  const idleTree = idle.render(idleSection.Component, props);
  ok('云同步：点上传发 upload', idle.click(idleTree, (item) => textOf(item).includes('上传本机数据')) && actions[0] === 'upload', actions.join(','));
  const afterUpload = idle.render(idleSection.Component, props);
  ok('云同步：点拉取发 pull', idle.click(afterUpload, (item) => textOf(item).includes('拉取并导入')) && actions[1] === 'pull', actions.join(','));
  const afterPull = idle.render(idleSection.Component, props);
  ok('云同步：点退出发 signout', idle.click(afterPull, (item) => textOf(item).includes('退出登录')) && actions[2] === 'signout', actions.join(','));
  ok('云同步：状态确实经桥读取', stateCalls >= 3, String(stateCalls));

  const degraded = mount(CLIENTS.cloud, {});
  const degradedSection = degraded.registrations.find((entry) => entry.id === 'dshm-cloud-sync');
  const degradedText = textOf(degraded.render(degradedSection.Component, props));
  ok('云同步：无桥时说明尚未就绪', degradedText.includes('尚未就绪'), degradedText.slice(0, 80));
  ok('云同步：无桥时不给动作按钮', !degradedText.includes('上传本机数据'));
}

/* ── B. 远程/设备：侧栏 + 主面板注册确实挂上 ───────────────────────────── */
function checkRemote() {
  const live = mount(CLIENTS.remote, {
    platformForm: () => 'phone',
    deviceControlDiscover: () => 'ok',
    deviceControlProbe: () => 'ok'
  });
  const sidebar = live.registrations.find((entry) => entry.name === 'sidebar.panellist' && entry.id === 'dshm-device-control');
  const main = live.registrations.find((entry) => entry.name === 'main' && entry.key === 'dshm-device-control');
  ok('远程/设备：注册 sidebar.panellist/dshm-device-control', sidebar !== undefined);
  ok('远程/设备：侧栏标签为「设备与连接」', sidebar !== undefined && sidebar.label() === '设备与连接');
  ok('远程/设备：侧栏 order=2', sidebar !== undefined && sidebar.order === 2);
  ok('远程/设备：注册 main/dshm-device-control', main !== undefined);
  ok('远程/设备：真垫片认 deviceControlDiscover', live.sandbox.__DSHM_COMPAT__.has('deviceControlDiscover') === true);
  ok('远程/设备：真垫片认 deviceControlProbe', live.sandbox.__DSHM_COMPAT__.has('deviceControlProbe') === true);
}

/* ── C. 系统预览：认领后缀 + 三个槽位 + 真实打开路径 ─────────────────── */
function checkOffice() {
  const calls = [];
  const live = mount(CLIENTS.office, {
    openFilePreview: (path) => { calls.push(['preview', path]); return 'ok'; },
    openFileLocation: (path) => { calls.push(['location', path]); return 'ok'; }
  });
  const claim = live.previews[0];
  ok('系统预览：认领 docx', claim !== undefined && claim.extensions.includes('docx'));
  ok('系统预览：认领 pptx', claim !== undefined && claim.extensions.includes('pptx'));
  ok('系统预览：priority=extension', claim !== undefined && claim.priority === 'extension');
  for (const name of ['sidebar.right.tab.document', 'sidebar.right.tab.document.actions', 'sidebar.right.tab.document.unpreviewable']) {
    ok(`系统预览：注册 ${name}`, live.registrations.some((entry) => entry.name === name));
  }
  const header = live.registrations.find((entry) => entry.name === 'sidebar.right.tab.document.actions');
  const path = '/storage/Users/currentUser/Documents/demo.docx';
  const tree = live.render(header.Component, { absolutePath: path, t: (key) => key });
  ok('系统预览：点「系统预览」把绝对路径交给桥',
    live.click(tree, (item) => item.props['data-dshm-office-preview'] === 'action') &&
    calls.some(([kind, value]) => kind === 'preview' && value === path), JSON.stringify(calls));
  const afterPreview = live.render(header.Component, { absolutePath: path, t: (key) => key });
  ok('系统预览：点「在文件夹中显示」把绝对路径交给桥',
    live.click(afterPreview, (item) => item.props['data-dshm-file-location'] === 'action') &&
    calls.some(([kind, value]) => kind === 'location' && value === path), JSON.stringify(calls));
}

/* ── D. 朗读/分享：动作条注册 + 正文清洗 + 缺能力禁用 ─────────────────── */
function checkReadAloud() {
  const calls = [];
  const live = mount(CLIENTS.readAloud, {
    readAloud: (text) => { calls.push(['read', text]); return 'ok'; },
    shareText: (text) => { calls.push(['share', text]); return 'ok'; }
  });
  const slot = live.registrations.find((entry) => entry.name === 'conversation.chat.assistant-actions');
  ok('朗读：注册 assistant-actions/dshm-read-aloud', slot !== undefined);
  const snapshot = {
    legacy: { nodes: [{ kind: 'assistant', messageId: 'm1', blocks: [{ kind: 'text', text: '**你好** [链接](https://example.com)' }] }] }
  };
  const props = { messageId: 'm1', useChat: (selector) => selector(snapshot) };
  const tree = live.render(slot.Component, props);
  ok('朗读：点朗读把清洗后的正文交给桥',
    live.click(tree, (item) => item.props['aria-label'] === '朗读这条回答') &&
    calls.some(([kind, text]) => kind === 'read' && text === '你好 链接'), JSON.stringify(calls));
  const afterRead = live.render(slot.Component, props);
  ok('朗读：点分享把同一正文交给桥',
    live.click(afterRead, (item) => item.props['aria-label'] === '分享这条回答') &&
    calls.some(([kind, text]) => kind === 'share' && text === '你好 链接'), JSON.stringify(calls));

  const degraded = mount(CLIENTS.readAloud, {});
  const degradedSlot = degraded.registrations.find((entry) => entry.name === 'conversation.chat.assistant-actions');
  const degradedTree = degraded.render(degradedSlot.Component, props);
  const labels = nodesOf(degradedTree).map((item) => item.props['aria-label']).filter(Boolean);
  ok('朗读：无桥时按钮禁用并说明不可用',
    labels.includes('当前无法调用系统朗读') && labels.includes('当前无法调用系统分享'), labels.join(' / '));
}

checkCloud();
checkRemote();
checkOffice();
checkReadAloud();

/*
 * --self-test：把云同步两处修复回退成修复前的源码，本门禁必须判红。
 * 子进程跑真实脚本，证明判据有牙（而不是只在本进程里改个变量）。
 */
if (process.argv.includes('--self-test') && !process.env.DSHM_ACCEPT_MUTATION) {
  if (failures.length > 0) {
    console.error('❌ 基线 UI 回归未通过，无法验证自检变异体');
    process.exit(1);
  }
  const arms = [
    ['unit', 'FAIL  云同步：同步表计数用'],
    ['progress', 'FAIL  云同步：上传中显示']
  ];
  let red = 0;
  for (const [mutation, expected] of arms) {
    let status = 0;
    let output = '';
    try {
      output = execFileSync(process.execPath, [fileURLToPath(import.meta.url)], {
        encoding: 'utf8',
        env: { ...process.env, DSHM_ACCEPT_MUTATION: mutation },
        stdio: ['ignore', 'pipe', 'pipe']
      });
    } catch (error) {
      status = error.status ?? 1;
      output = `${error.stdout ?? ''}${error.stderr ?? ''}`;
    }
    const detected = status === 1 && output.includes(expected);
    console.log(`  ${detected ? 'ok    ' : 'FAIL  '}判红：回退 ${mutation} 变异体${detected ? '' : `（期望「${expected}」/ exit 1）`}`);
    if (detected) { red += 1; }
  }
  console.log(red === arms.length ? `✅ 自检通过：${red}/${arms.length} 个变异体判红` : '❌ 自检失败：变异体没有判红');
  process.exit(red === arms.length ? 0 : 1);
}

if (failures.length > 0) {
  console.error(`\n❌ 插件 UI 验收失败：${failures.length} 处（通过 ${passed}）`);
  process.exit(1);
}
console.log(`\n✅ 通过：4 个真实 UI 客户端 / ${passed} 条断言（合成桥响应 + 实际注册 + 动作参数）`);
