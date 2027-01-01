#!/usr/bin/env node
/** 手机计划工作区引用校验：从 SessionHub.ets 提取 planWorkspace/readPlanPicture/openPlanFile，
 * 用 mock 的 WorkspaceFileBrowser、workspaceRelativePath、markdownBodyHasImage、
 * scheduleMarkdownPicture、fileRootFor 验证本机/鉴权/根/会话/过期/恶意路径/伪图片边界。
 * --self-test 对实际方法注入变异，确认每个回归都能被检出。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8').replaceAll('\r', '');
const ROOT = '/sandbox/project';
const SESSION = 's-plan';
const SUBAGENT = 's-sub';
const HOST = 9;
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 1, 2, 3]);
const SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
const TEXT = new TextEncoder().encode('plain text');

function takeMethod(source, name) {
  const found = source.match(new RegExp('^  (?:private\\s+)?(?:async\\s+)?' + name + '\\([\\s\\S]*?^  \\}', 'm'));
  if (!found) { throw new Error('找不到方法 ' + name); }
  return found[0];
}

const MOCKED = new Set(['fileRootFor', 'scheduleMarkdownPicture']);

function extractMethods(source) {
  const out = [];
  const seen = new Set();
  const add = name => {
    if (seen.has(name)) { return; }
    seen.add(name);
    const code = takeMethod(source, name);
    out.push(code);
    for (const match of code.matchAll(/this\.([A-Za-z_$][\w$]*)\(/g)) {
      const dep = match[1];
      if (seen.has(dep) || MOCKED.has(dep)) { continue; }
      if (new RegExp('^  (?:private\\s+)?(?:async\\s+)?' + dep + '\\(', 'm').test(source)) { add(dep); }
    }
  };
  ['planWorkspace', 'readPlanPicture', 'openPlanFile'].forEach(add);
  return out;
}

function safeRelative(path) {
  if (typeof path !== 'string' || !path || path.length > 4096 || path === '~' || path.startsWith('~/') ||
    /[\\:?*\u0000-\u001f\u007f-\u009f]/.test(path)) { return false; }
  for (const part of path.split('/')) {
    if (!part || part === '.' || part === '..' || part.trim() !== part || part.endsWith('.')) { return false; }
  }
  return true;
}

function markdownHasImage(body, target, root) {
  if (typeof body !== 'string') { return false; }
  for (const match of body.matchAll(/!\[[^\]]*\]\(([^)\s]+)\)/g)) {
    let dest = match[1];
    if (dest.startsWith(root + '/')) { dest = dest.slice(root.length + 1); }
    else if (dest.startsWith('./')) { dest = dest.slice(2); }
    if (dest === target) { return true; }
  }
  return false;
}

function rasterMime(raw) {
  const n = raw.length;
  if (n >= 8 && raw[0] === 0x89 && raw[1] === 0x50 && raw[2] === 0x4e && raw[3] === 0x47 &&
    raw[4] === 0x0d && raw[5] === 0x0a && raw[6] === 0x1a && raw[7] === 0x0a) { return 'png'; }
  if (n >= 3 && raw[0] === 0xff && raw[1] === 0xd8 && raw[2] === 0xff) { return 'jpeg'; }
  if (n >= 6 && raw[0] === 0x47 && raw[1] === 0x49 && raw[2] === 0x46 && raw[3] === 0x38 &&
    (raw[4] === 0x37 || raw[4] === 0x39) && raw[5] === 0x61) { return 'gif'; }
  if (n >= 12 && raw[0] === 0x52 && raw[1] === 0x49 && raw[2] === 0x46 && raw[3] === 0x46 &&
    raw[8] === 0x57 && raw[9] === 0x45 && raw[10] === 0x42 && raw[11] === 0x50) { return 'webp'; }
  return '';
}

function fixture(overrides = {}) {
  return Object.assign({
    files: new Map([['plans/plan.md', { text: '# 计划\n', bytes: new TextEncoder().encode('# 计划\n') }]]),
    pictures: new Map([
      ['plans/ok.png', { bytes: PNG }],
      ['plans/fake.png', { bytes: SVG }],
      ['plans/note.txt', { bytes: TEXT }]
    ]),
    browsers: [],
    pictureReads: [],
    gate: undefined,
    scheduleGate: undefined
  }, overrides);
}

function makeBrowserClass(fix) {
  return class WorkspaceFileBrowser {
    constructor(conn, scope, root, current, notify, marks, tablePreview) {
      this.conn = conn; this.scope = scope; this.root = root; this.current = current;
      this.notify = notify; this.marks = marks; this.tablePreview = tablePreview;
      this.preview = undefined; this.nodes = []; this.error = ''; this.disposed = false;
      this.openCalls = [];
      fix.browsers.push(this);
    }
    valid() { return !this.disposed && this.current(); }
    loading() { return false; }
    dispose() { this.disposed = true; }
    close() { this.preview = undefined; }
    async locate(path) {
      if (fix.gate) { await fix.gate; }
      return this.valid() && fix.files.has(path);
    }
    async original(page) {
      const entry = fix.files.get(page.path);
      return entry && entry.bytes ? entry.bytes : undefined;
    }
    async open(path, name, line, paging) {
      this.openCalls.push({ path, name, line, paging });
      if (fix.gate) { await fix.gate; }
      if (!this.valid()) { return; }
      if (!Number.isSafeInteger(line) || line < 1 || line > Number.MAX_SAFE_INTEGER - 121) { this.preview = undefined; return; }
      const expectedName = path.slice(path.lastIndexOf('/') + 1);
      if (name !== expectedName || !fix.files.has(path)) { this.error = 'missing'; this.preview = undefined; return; }
      this.preview = { path, name, note: '', kind: 'text', text: fix.files.get(path).text,
        startLine: paging ? line : 1, nextLine: paging ? undefined : 121, previousLine: paging && line > 1 ? 1 : undefined };
    }
    async readPictureDataUri(path, maxBytes) {
      fix.pictureReads.push({ path, maxBytes, scope: this.scope, root: this.root });
      if (!this.valid() || !safeRelative(path) || !Number.isSafeInteger(maxBytes) || maxBytes <= 0) { return ''; }
      const entry = fix.pictures.get(path);
      if (!entry || entry.bytes.length > maxBytes) { return ''; }
      const mime = rasterMime(entry.bytes);
      if (!mime) { return ''; }
      return 'data:image/' + mime + ';base64,' + Buffer.from(entry.bytes).toString('base64');
    }
  };
}

function build(source, fix) {
  const code = [
    'class Hub {',
    '  constructor() {',
    '    this.conn = { tag: "conn" }; this.mobileAttachmentScoped = true; this.mobileHostId = "";',
    '    this.unaryReady = true; this.hostRevision = ' + HOST + '; this.connectionEpoch = 3; this.selectedSessionId = ' + JSON.stringify(SESSION) + ';',
    '    this.selectedSubagentParentId = ""; this.activity = { id: "owner" };',
    '    this.sessions = [' + JSON.stringify({ id: SESSION, cwd: ROOT, origin: 'user' }) + ', ' +
      JSON.stringify({ id: SUBAGENT, cwd: ROOT, origin: 'subagent' }) + '];',
    '  }',
    ...extractMethods(source),
    '}',
    '({ Hub })'
  ].join('\n').replaceAll('export ', '');
  const sandbox = {
    WorkspaceFileBrowser: makeBrowserClass(fix),
    workspaceRelativePath: safeRelative,
    markdownBodyHasImage: markdownHasImage
  };
  const { Hub } = runInNewContext(stripTypeScriptTypes(code), sandbox);
  const hub = new Hub();
  hub.roots = new Map([[SESSION, ROOT], [SUBAGENT, ROOT]]);
  hub.fileRootFor = scope => hub.roots.get(scope) ?? '';
  hub.scheduleCalls = [];
  hub.scheduleMarkdownPicture = async (conn, session, root, path, current) => {
    hub.scheduleCalls.push({ conn, session, root, path });
    if (fix.scheduleGate) { await fix.scheduleGate; }
    if (!current()) { return ''; }
    const browser = new sandbox.WorkspaceFileBrowser(conn, session, root, current, () => {}, () => [], true);
    try { return await browser.readPictureDataUri(path, 6 * 1024 * 1024); } finally { browser.dispose(); }
  };
  return hub;
}

async function runSuite(source, label) {
  const at = text => label + ': ' + text;
  const fresh = (overrides = {}) => {
    const fix = fixture(overrides);
    return { fix, hub: build(source, fix) };
  };

  // planWorkspace
  {
    const { hub } = fresh();
    assert.equal(hub.planWorkspace(SESSION, HOST), ROOT, at('本机会话返回工作区根'));
    assert.equal(hub.planWorkspace(SESSION, HOST + 1), '', at('主机版本过期'));
    assert.equal(hub.planWorkspace('other', HOST), '', at('非当前会话'));
    hub.mobileHostId = 'remote';
    assert.equal(hub.planWorkspace(SESSION, HOST), '', at('非本机'));
    hub.mobileHostId = '';
    hub.unaryReady = false;
    assert.equal(hub.planWorkspace(SESSION, HOST), '', at('未鉴权'));
    hub.unaryReady = true;
    hub.mobileAttachmentScoped = false;
    assert.equal(hub.planWorkspace(SESSION, HOST), '', at('非手机作用域'));
    hub.mobileAttachmentScoped = true;
    hub.selectedSubagentParentId = 'parent';
    assert.equal(hub.planWorkspace(SESSION, HOST), '', at('子代理上下文'));
    hub.selectedSubagentParentId = '';
    hub.selectedSessionId = SUBAGENT;
    assert.equal(hub.planWorkspace(SUBAGENT, HOST), '', at('子代理会话'));
    hub.selectedSessionId = SESSION;
    hub.roots.set(SESSION, '/');
    assert.equal(hub.planWorkspace(SESSION, HOST), '', at('非法根'));
    hub.roots.set(SESSION, '/sandbox/other');
    assert.equal(hub.planWorkspace(SESSION, HOST), '/sandbox/other', at('根变化返回新根'));
  }

  // readPlanPicture
  {
    const { hub } = fresh();
    const body = '# 计划\n\n![预览](plans/ok.png)\n';
    const got = await hub.readPlanPicture(SESSION, HOST, ROOT, body, 'plans/ok.png', () => true);
    assert.ok(got.startsWith('data:image/png;base64,'), at('真实栅格图片返回 data URI'));
    assert.equal(hub.scheduleCalls.length, 1, at('只调度一次'));
    assert.equal(hub.scheduleCalls[0].root, ROOT, at('调度使用当前根'));
  }
  {
    for (const item of [
      { name: 'active 失效', active: false },
      { name: '非本机', setup: hub => { hub.mobileHostId = 'remote'; } },
      { name: '未鉴权', setup: hub => { hub.unaryReady = false; } },
      { name: '主机版本过期', host: HOST + 1 },
      { name: '切会话', setup: hub => { hub.selectedSessionId = 'other'; } },
      { name: '子代理上下文', setup: hub => { hub.selectedSubagentParentId = 'p'; } },
      { name: '子代理会话', setup: hub => { hub.selectedSessionId = SUBAGENT; }, session: SUBAGENT },
      { name: '根不一致', root: '/sandbox/other' },
      { name: '根变化为非法', setup: hub => { hub.roots.set(SESSION, ''); } }
    ]) {
      const { hub } = fresh();
      if (item.setup) { item.setup(hub); }
      const result = await hub.readPlanPicture(item.session ?? SESSION, item.host ?? HOST,
        item.root ?? ROOT, '![预览](plans/ok.png)', 'plans/ok.png', () => item.active !== false);
      assert.equal(result, '', at(item.name + ' 拒绝'));
      assert.equal(hub.scheduleCalls.length, 0, at(item.name + ' 不调度'));
    }
  }
  {
    const { hub } = fresh();
    const badPaths = ['../secret.png', '/abs/plans/ok.png', 'plans\\ok.png', 'plans/./ok.png',
      '~/ok.png', '', 'plans/ok.png\u0000', 'C:/plans/ok.png', 'plans/ok.svg', 'plans/ok.txt'];
    for (const path of badPaths) {
      const body = '![x](' + path + ')';
      assert.equal(await hub.readPlanPicture(SESSION, HOST, ROOT, body, path, () => true), '', at('恶意路径 ' + JSON.stringify(path)));
    }
    assert.equal(hub.scheduleCalls.length, 0, at('恶意路径不调度'));
    assert.equal(await hub.readPlanPicture(SESSION, HOST, ROOT, '![x](plans/%2e%2e/ok.png)', 'plans/%2e%2e/ok.png', () => true), '', at('编码穿越不落到真实文件'));

  }
  {
    const { hub, fix } = fresh();
    assert.equal(await hub.readPlanPicture(SESSION, HOST, ROOT, '[链接](plans/ok.png)', 'plans/ok.png', () => true), '', at('链接不是图片'));
    assert.equal(await hub.readPlanPicture(SESSION, HOST, ROOT, '![x](plans/other.png)', 'plans/ok.png', () => true), '', at('图片指向其它路径'));
    assert.equal(await hub.readPlanPicture(SESSION, HOST, ROOT, '![x](plans/fake.png)', 'plans/fake.png', () => true), '', at('SVG 伪装 png 拒绝'));
    assert.equal(await hub.readPlanPicture(SESSION, HOST, ROOT, '![x](plans/note.txt)', 'plans/note.txt', () => true), '', at('文本伪图片拒绝'));
    assert.equal(await hub.readPlanPicture(SESSION, HOST, ROOT, '![x](plans/missing.png)', 'plans/missing.png', () => true), '', at('缺失文件拒绝'));
    assert.equal(fix.pictureReads.every(call => call.maxBytes > 0), true, at('图片读取有字节上限'));
  }
  {
    const { hub, fix } = fresh();
    let release;
    fix.scheduleGate = new Promise(resolve => { release = resolve; });
    const pending = hub.readPlanPicture(SESSION, HOST, ROOT, '![x](plans/ok.png)', 'plans/ok.png', () => true);
    hub.selectedSessionId = 'other';
    release();
    assert.equal(await pending, '', at('在途切会话后丢弃结果'));
  }
  {
    const { hub, fix } = fresh();
    let release;
    fix.scheduleGate = new Promise(resolve => { release = resolve; });
    const pending = hub.readPlanPicture(SESSION, HOST, ROOT, '![x](plans/ok.png)', 'plans/ok.png', () => true);
    hub.hostRevision++;
    release();
    assert.equal(await pending, '', at('在途主机版本变化后丢弃结果'));
  }
  {
    const { hub, fix } = fresh();
    let release;
    fix.scheduleGate = new Promise(resolve => { release = resolve; });
    hub.scheduleMarkdownPicture = async () => { await fix.scheduleGate; return 'data:image/png;base64,AAAA'; };
    const pending = hub.readPlanPicture(SESSION, HOST, ROOT, '![x](plans/ok.png)', 'plans/ok.png', () => true);
    hub.selectedSessionId = 'other';
    release();
    assert.equal(await pending, '', at('调度返回内容也会读后复核'));
  }
  {
    const { hub, fix } = fresh();
    let release;
    fix.scheduleGate = new Promise(resolve => { release = resolve; });
    const pending = hub.readPlanPicture(SESSION, HOST, ROOT, '![x](plans/ok.png)', 'plans/ok.png', () => true);
    hub.conn = { tag: 'other' };
    release();
    assert.equal(await pending, '', at('在途连接变化后丢弃结果'));
  }
  {
    const { hub, fix } = fresh();
    let release;
    fix.scheduleGate = new Promise(resolve => { release = resolve; });
    let alive = true;
    const pending = hub.readPlanPicture(SESSION, HOST, ROOT, '![x](plans/ok.png)', 'plans/ok.png', () => alive);
    alive = false;
    release();
    assert.equal(await pending, '', at('在途 active 失效后丢弃结果'));
  }

  // openPlanFile
  {
    const { hub, fix } = fresh();
    const reader = await hub.openPlanFile(SESSION, HOST, ROOT, 'plans/plan.md', 1, () => true);
    assert.ok(reader, at('合法计划文件返回读取器'));
    assert.equal(reader.page && reader.page.path, 'plans/plan.md', at('读取器 page 指向计划文件'));
    assert.equal(reader.current(), true, at('读取器初始有效'));
    assert.equal(fix.browsers.length, 1, at('创建独立浏览实例'));
    assert.equal(fix.browsers[0].scope, SESSION, at('浏览实例绑定会话'));
    assert.equal(fix.browsers[0].root, ROOT, at('浏览实例绑定根'));
    assert.equal(fix.browsers[0].tablePreview, true, at('计划文件启用表格预览模式'));
    assert.equal(fix.browsers[0].openCalls.length, 1, at('打开调用一次'));
    assert.equal(fix.browsers[0].openCalls[0].paging, false, at('首次打开不是翻页'));
    hub.selectedSessionId = 'other';
    assert.equal(reader.current(), false, at('切会话后读取器失效'));
    hub.selectedSessionId = SESSION;
    assert.equal(reader.current(), true, at('会话恢复后读取器有效'));
    hub.hostRevision++;
    assert.equal(reader.current(), false, at('主机版本变化后读取器失效'));
    hub.hostRevision--;
    hub.roots.set(SESSION, '/sandbox/other');
    assert.equal(reader.current(), false, at('根变化后读取器失效'));
    hub.roots.set(SESSION, ROOT);
    const reloaded = await reader.read();
    assert.ok(reloaded instanceof Uint8Array && reloaded.length > 0, at('read 返回原件字节'));
    assert.equal(fix.browsers[0].disposed, false, at('read 不释放浏览实例'));
    const turned = await reader.turn(121);
    assert.ok(turned && turned.path === 'plans/plan.md' && turned !== reader.page, at('turn 翻到下一页'));
    assert.equal(await reader.turn(999), undefined, at('turn 拒绝非相邻页'));
    assert.equal(fix.browsers[0].disposed, false, at('turn 不释放浏览实例'));
    const last = fix.browsers[0].openCalls[fix.browsers[0].openCalls.length - 1];
    assert.equal(last.line, 121, at('turn 定位指定行'));
    assert.equal(last.paging, true, at('turn 使用翻页'));
    reader.close();
    assert.equal(reader.current(), false, at('close 后读取器失效'));
    assert.equal(fix.browsers[0].disposed, true, at('close 释放浏览实例'));
  }
  {
    for (const item of [
      { name: '非本机', setup: hub => { hub.mobileHostId = 'remote'; } },
      { name: '未鉴权', setup: hub => { hub.unaryReady = false; } },
      { name: '非手机作用域', setup: hub => { hub.mobileAttachmentScoped = false; } },
      { name: '切会话', setup: hub => { hub.selectedSessionId = 'other'; } },
      { name: '子代理上下文', setup: hub => { hub.selectedSubagentParentId = 'p'; } },
      { name: '子代理会话', setup: hub => { hub.selectedSessionId = SUBAGENT; }, session: SUBAGENT },
      { name: '主机版本过期', host: HOST + 1 },
      { name: '根不一致', root: '/sandbox/other' },
      { name: 'active 失效', active: false },
      { name: '行号为负', line: -3 },
      { name: '行号非整数', line: 1.5 },
      { name: '行号非数', line: Number.NaN },
      { name: '恶意路径', path: '../plan.md' },
      { name: '绝对路径', path: '/sandbox/project/plans/plan.md' },
    ]) {
      const { hub, fix } = fresh();
      if (item.setup) { item.setup(hub); }
      const result = await hub.openPlanFile(item.session ?? SESSION, item.host ?? HOST, item.root ?? ROOT,
        item.path ?? 'plans/plan.md', item.line ?? 1, () => item.active !== false);
      assert.equal(result, undefined, at(item.name + ' 拒绝'));
      assert.equal(fix.browsers.length, 0, at(item.name + ' 不创建浏览实例'));
    }
  }
  {
    const { hub: rangeHub, fix: rangeFix } = fresh();
    assert.equal(await rangeHub.openPlanFile(SESSION, HOST, ROOT, 'plans/plan.md', Number.MAX_SAFE_INTEGER, () => true), undefined, at('行号越界拒绝'));
    assert.equal(rangeFix.browsers.length, 1, at('越界创建浏览实例后丢弃'));
    assert.equal(rangeFix.browsers[0].disposed, true, at('越界释放浏览实例'));
    assert.equal(await rangeHub.openPlanFile(SESSION, HOST, ROOT, 'plans/%2e%2e/plan.md', 1, () => true), undefined, at('编码路径不落到真实文件'));
    assert.equal(rangeFix.browsers[1].disposed, true, at('编码路径释放浏览实例'));
  }
  {
    for (const [name, mutate] of [
      ['缺失文件', () => {}],
      ['打开过程中切会话', hub => { hub.selectedSessionId = 'other'; }],
      ['打开过程中主机版本变化', hub => { hub.hostRevision++; }],
      ['打开过程中 active 失效', (hub, state) => { state.alive = false; }]
    ]) {
      const { hub, fix } = fresh();
      let release;
      fix.gate = new Promise(resolve => { release = resolve; });
      const state = { alive: true };
      const pending = hub.openPlanFile(SESSION, HOST, ROOT, name === '缺失文件' ? 'plans/missing.md' : 'plans/plan.md',
        1, () => state.alive);
      mutate(hub, state);
      release();
      assert.equal(await pending, undefined, at(name + ' 丢弃结果'));
      assert.equal(fix.browsers.length, 1, at(name + ' 创建了浏览实例'));
      assert.equal(fix.browsers[0].disposed, true, at(name + ' 释放浏览实例'));
    }
  }
}

const REFERENCE = extractMethods(read('appstate/src/main/ets/store/SessionHub.ets')).join('\n');

const MUTATIONS = [
  ["忽略主机版本", "this.hostRevision !== host || ", ""],
  ["忽略本机限制", "|| this.mobileHostId || ", ""],
  ["忽略鉴权", "|| !this.unaryReady ||", "||"],
  ["忽略子代理会话", "this.sessions.some((row: SessionListItem): boolean => row.id === session && row.origin === 'subagent')) return '';", "false) return '';"],
  ["返回非法根", "return root.length > 1 ? root : '';", "return root;"],
  ["忽略 active", "active() && this.activity === owner", "this.activity === owner"],
  ["忽略连接变化", "this.conn === conn &&", "true &&"],
  ["跳过图片扩展名校验", "|| !/\\.(png|jpe?g|gif|webp)$/i.test(path) ", ""],
  ["跳过正文图片校验", "|| !markdownBodyHasImage(body, path, root)", ""],
  ["读取前不校验当前性", "if (!root || !workspaceRelativePath(path) || !/\\.(png|jpe?g|gif|webp)$/i.test(path) ||\n      !current() || !markdownBodyHasImage(body, path, root))", "if (!root || !workspaceRelativePath(path) || !/\\.(png|jpe?g|gif|webp)$/i.test(path) ||\n      !markdownBodyHasImage(body, path, root))"],
  ["读后不复核", "return current() ? uri : '';", "return uri;"],
  ["跳过行号校验", "|| line < 0", "|| false"],
  ["读取前不校验当前性（文件）", "|| !current()) return undefined;", ") return undefined;"],
  ["失败不释放", "if (!handedOff) close();", ""],
  ["close 不置失效", "!closed && active()", "active()"],
  ["turn 跳过相邻页校验", "(target !== before.nextLine && target !== before.previousLine)", "false"]
];

// Replay the preview callbacks against a late file read and an obsolete image handle.
async function verifyReferencePage() {
  const ui = read('phone/src/main/ets/mobile/MobilePlanPreview.ets');
  const calls = [];
  const hub = {
    planWorkspace: () => ROOT,
    async readPlanPicture() { return 'data:image/png;base64,AA=='; },
    async openPlanFile(session, host, root, path, line, current) {
      calls.push({session,host,root,path,line,current});
    }
  };
  const methods = ['ownsPlan','openReference','closeReference','readReference','readPicture'].map(name=>takeMethod(ui,name));
  const Page = runInNewContext(stripTypeScriptTypes('class Page {\n'+methods.join('\n')+'\n}\nPage'),{
    SessionHub:{shared:()=>hub},workspaceFile:(path,root,line)=>safeRelative(path)?{path,line}:undefined
  });
  let valid = true;
  const sizes = [];
  const page = Object.assign(new Page(), {
    sessionId:SESSION,host:HOST,workspace:ROOT,mounted:true,markdown:'![Chart](ok.png)',
    raw:false,finding:false,referencePath:'',referenceVersion:0,
    isCurrent:()=>valid,emitHeight(){},onFinding:state=>sizes.push(state),
    getUIContext:()=>({getFocusController:()=>({clearFocus(){}})})
  });
  const image = await page.readPicture('ok.png');
  page.openReference({path:'../bad.txt',line:1});
  assert.equal(page.referencePath,'');
  page.openReference({path:'notes.txt',line:12});
  await page.readReference(page.referencePath,page.referenceLine,()=>true);
  assert.equal(calls[0].current(),true);
  assert.equal(calls[0].line,12);
  page.closeReference();
  assert.equal(calls[0].current(),false);
  page.openReference({path:'notes.txt',line:12});
  assert.equal(calls[0].current(),false,'reopening the same link must not revive a pending read');
  page.closeReference();
  valid=false;
  image.open();
  assert.equal(page.referencePath,'');
  assert.deepEqual(sizes,[true,false,true,false]);
  valid=true;
  image.open();
  assert.equal(page.referencePath,'ok.png');
}
await verifyReferencePage();

const selfTest = process.argv.includes('--self-test');
if (selfTest) {
  assert.throws(() => extractMethods('class Empty {}'), /找不到方法/, '缺失方法应报错');
  for (const [label, from, to] of MUTATIONS) {
    const mutated = REFERENCE.replace(from, to);
    assert.notEqual(mutated, REFERENCE, '变异未生效: ' + label);
    let failed = false;
    try { await runSuite(mutated, label); } catch (err) { failed = true; }
    assert.equal(failed, true, '自检未检出回归: ' + label);
  }
  console.log('计划引用校验自检通过: ' + MUTATIONS.length + ' 个变异均被检出');
} else {
  const hubSource = read('appstate/src/main/ets/store/SessionHub.ets');
  for (const name of ['planWorkspace', 'readPlanPicture', 'openPlanFile']) { takeMethod(hubSource, name); }
  await runSuite(hubSource, 'SessionHub.ets');
  console.log('手机计划工作区引用校验通过');
}
