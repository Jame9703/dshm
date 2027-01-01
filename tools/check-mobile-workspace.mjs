#!/usr/bin/env node
/** 只使用合成的 Host 响应，不访问用户目录、设备或网络。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import { setImmediate as tick } from 'node:timers/promises';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const hub = read('appstate/src/main/ets/store/SessionHub.ets');
const browser = read('appstate/src/main/ets/store/WorkspaceFiles.ets');
const files = read('appstate/src/main/ets/model/Workspace.ets');
const wire = read('appstate/src/main/ets/model/Wire.ets');
const json = read('connection/src/main/ets/protocol/JsonValue.ets');
const aliases = read('dshcompat/src/main/ets/Aliases.ets');

function take(source, name, method = false) {
  const start = method ? '^  (?:private )?(?:async )?' : 'function ';
  const part = source.match(new RegExp(start + name + '\\([\\s\\S]*?^' + (method ? '  ' : '') + '\\}', 'm'));
  assert.ok(part, '找不到待测方法 ' + name);
  return part[0];
}

function compile(impl, hubImpl = hub) {
  const code = [
    ...aliases.match(/^export const WORKSPACE_FILES_\w+_ENDPOINT:.*$/gm),
    wire.match(/^export const WORKSPACE_ROOT_REQUEST_PATH:.*$/m)[0], json,
    ...['workspaceListPayload', 'workspaceListEndpoint', 'workspaceEntryName', 'projectWorkspaceListing',
      'workspaceReadPayload', 'workspaceReadEndpoint', 'workspaceReadAllPayload', 'workspaceReadAllEndpoint',
      'projectWorkspaceBytes', 'projectWorkspaceText', 'projectWorkspaceFailure', 'readNumber', 'readString',
      'emptyFileNodes', 'containsPath'].map(name => take(wire, name)),
    take(files, 'previewKindOf'), take(files, 'languageOf'),
    impl.replace(/^import [^;]*;/gm, ''),
    take(hubImpl, 'workspaceDocumentPath'),
    'class Hub {',
    ...['confirmFileMention', 'fileRootFor', 'beginFileBrowser', 'openWorkspace', 'locateWorkspaceFile', 'refreshWorkspaceFiles',
      'toggleDirectory', 'closeFilePreview', 'openFile', 'attachWorkspaceFile', 'workspaceOriginal', 'bindMobileHost', 'deliverablePaths']
      .map(name => take(hubImpl, name, true)),
    '}', '({ Hub, workspaceDocumentPath })'
  ].join('\n').replaceAll('export ', '');
  return runInNewContext(stripTypeScriptTypes(code), {
    Speaker: { USER:'user' }, argsFor: (_, value) => value, NodeKind: { DIRECTORY: 'directory', FILE: 'file' },
    util: { TextEncoder, Base64Helper: class {
      async encodeToString(bytes) { return Buffer.from(bytes).toString('base64'); }
    } },
    PreviewKind: { BINARY: 'binary', MARKDOWN: 'markdown', CODE: 'code', TEXT: 'text', IMAGE: 'image', TOO_LARGE: 'too_large' },
    PREVIEW_LIMIT_BYTES: 512 * 1024, MAX_ATTACHMENT_BYTES: 1024 * 1024, SessionActivity: class {}
  });
}

const ok = value => ({ ok: true, value });
const failure = code => ({ ok: false, error: { code, message: '/private/not-shown' } });
const entry = (name, type = 'file') => ({ name, type, size: 128 });
const root = () => ok({ path: '', entries: [entry('a.txt'), entry('b.txt'), entry('src', 'directory'),
  entry('link', 'symlink'), entry('..'), entry('a/b'), entry('other', 'other')], truncated: false });

function pageHost(Hub, name, input, mobile = true) {
  const f = fixture(Hub);
  f.api.mobileAttachmentScoped = mobile;
  const identity = { version: 'v1', absolutePath: f.host.root + '/' + name, bytes: Buffer.byteLength(input) };
  f.hooks.set('list', () => ok({ path: '', entries: [entry(name)], truncated: false }));
  f.hooks.set('stat', () => ok({ ...identity }));
  const lines = input.length ? input.split('\n') : [];
  if (input.endsWith('\n')) lines.pop();
  const read = args => {
    const { offset, limit } = args.range;
    const chunk = lines.slice(offset - 1, offset - 1 + limit);
    const eof = offset - 1 + chunk.length >= lines.length;
    return ok({ ...identity, text: chunk.join('\n'), offset, lines: chunk.length, eof });
  };
  f.hooks.set('read', read);
  return { ...f, identity };
}

function fixture(Hub) {
  const calls = [], watches = [], uploads = [], uploadArgs = [], hooks = new Map();
  const rows = Array.from({ length: 250 }, (_, i) => 'text-' + (i + 1));
  const raw = { projections: { values: { workingDirectory: '/sandbox/project' } } };
  const host = {
    version: 'v1', root: '/sandbox/project', legacy: false,
    openStream(name, args, sink) {
      const watch = { name, args, sink, stopped: false };
      watches.push(watch);
      return () => { watch.stopped = true; };
    },
    async call(endpoint, args) {
      const name = endpoint.split('/').pop();
      calls.push({ name, ...JSON.parse(JSON.stringify(args)) });
      const override = hooks.get(name);
      if (override) return override(args);
      const { path, range } = args;
      const id = { absolutePath: host.root + '/' + path, version: host.version, bytes: 4800 };
      if (name === 'list') {
        if (path === '.') {
          const reply = root();
          if (host.legacy) reply.value.path = '.';
          return reply;
        }
        return ok({ path, entries: [entry('index.ts')], truncated: false });
      }
      if (name === 'stat') return ok(id);
      if (name === 'read') {
        const start = range.offset - 1;
        const chunk = rows.slice(start, start + range.limit);
        const eof = start + chunk.length >= rows.length;
        const text = chunk.join('\n') + (host.legacy && !eof ? '\n' : '');
        return ok({ ...id, offset: range.offset, lines: chunk.length, text, eof });
      }
      throw new Error('unexpected ' + name);
    },
    async workspaceBytes(scope, path, absolutePath, version, bytes) {
      const override = hooks.get('workspaceBytes');
      if (override) return override({ scope, path, absolutePath, version, bytes });
      return new Uint8Array(bytes).fill(0x41);
    }
  };
  const api = Object.assign(new Hub(), {
    conn: host, mobileHostId: 'local', mobileAttachmentScoped: true, hostRevision: 1,
    selectedSessionId: 's', unaryReady: true, sessions: [{ id: 's', cwd: '/old', raw }], trajectoryList: [],
    outboxList: [], parkedOutboxes: new Map(), stopRunWatch() {}, notify() {},
    attachLocalFile(name, data, bytes, mediaType, staged, previewUri, workspaceCopy, workspaceDocument) {
      uploads.push({ name, data, bytes });
      uploadArgs.push({ name, data, bytes, mediaType, staged, previewUri, workspaceCopy, workspaceDocument });
      return { ok: true };
    }
  });
  return { api, host, hooks, calls, raw, watches, uploads, uploadArgs };
}

function textHost(Hub, input, legacy = false) {
  const f = fixture(Hub);
  const identity = { version: 'original', absolutePath: '/sandbox/project/a.txt', bytes: Buffer.byteLength(input) };
  f.hooks.set('stat', () => ok({ ...identity }));
  const lines = input.length ? input.split('\n') : [];
  if (input.endsWith('\n')) lines.pop();
  const read = args => {
    const { offset, limit } = args.range;
    const chunk = lines.slice(offset - 1, offset - 1 + limit);
    const eof = offset - 1 + chunk.length >= lines.length;
    const end = legacy && (!eof || input.endsWith('\n')) ? '\n' : '';
    const value = { ...identity, text: chunk.join('\n') + end, offset, lines: chunk.length, eof };
    if (legacy) delete value.bytes;
    return ok(value);
  };
  f.hooks.set('read', read);
  return { ...f, identity, read };
}

async function verifyAttachments(Hub) {
  const mixed = '多行 🌍\r\n第一行\n\n'.repeat(601) + '保留末行空格  ';
  for (const legacy of [false, true]) {
    for (const input of [mixed, mixed + '\n', mixed + '\r\n\n', '\n', '\r\n', 'a\r', '\n'.repeat(2001)]) {
      const { api, calls, uploads, identity } = textHost(Hub, input, legacy);
      await api.openWorkspace('s');
      assert.equal((await api.attachWorkspaceFile('a.txt', 'a.txt', identity.bytes)).ok, false, '手机仅允许从预览中附加');
      await api.openFile('a.txt', 'a.txt');
      const before = calls.length;
      assert.ok((await api.attachWorkspaceFile('a.txt', 'a.txt', identity.bytes)).ok);
      assert.deepEqual(uploads, [{ name: 'a.txt', data: Buffer.from(input).toString('base64'), bytes: identity.bytes }],
        '附加必须保留 UTF-8 原件全部字节和行尾');
      assert.equal(calls.at(-1).name, 'stat');
      assert.ok(calls.slice(before).every(c => c.name === 'stat' || c.name === 'read'));
      if (input === mixed) assert.ok(calls.slice(before).filter(c => c.name === 'read').length > 1);
    }
  }
  for (const failureKind of ['empty', 'version', 'identity', 'bytes', 'nul', 'lossy', 'late', 'close', 'over', 'missing']) {
    const f = textHost(Hub, failureKind === 'empty' ? '' : mixed);
    await f.api.openWorkspace('s');
    await f.api.openFile('a.txt', 'a.txt');
    const original = f.api.fileBrowser.preview;
    let reads = 0, stats = 0;
    f.hooks.set('stat', () => {
      const result = { ...f.identity };
      if (failureKind === 'late' && ++stats === 2) result.version = 'changed';
      if (failureKind === 'bytes') result.bytes += 3;
      if (failureKind === 'over') result.bytes = 2 * 1024 * 1024;
      return ok(result);
    });
    f.hooks.set('read', args => {
      reads++;
      const result = f.read(args);
      if (failureKind === 'version') result.value.version = 'changed';
      if (failureKind === 'identity') result.value.absolutePath = '/outside/a.txt';
      if (failureKind === 'bytes') result.value.bytes += 3;
      if (failureKind === 'nul') result.value.text = result.value.text.replace('多', '\u0000');
      if (failureKind === 'lossy') result.value.text = result.value.text.replace('多', '\uFFFD');
      if (failureKind === 'missing') result.value.offset++;
      if (failureKind === 'close') f.api.closeFilePreview();
      return result;
    });
    assert.equal((await f.api.attachWorkspaceFile('a.txt', 'a.txt', f.identity.bytes)).ok, false, failureKind);
    assert.equal(f.uploads.length, 0);
    if (failureKind === 'over') assert.equal(reads, 0);
    if (failureKind !== 'close') assert.equal(f.api.fileBrowser.preview, original, '失败保留原预览');
  }
}

async function verifyHtmlFirstPage(Hub) {
  const rows = Array.from({ length: 122 }, (_, i) => '<p>line-' + (i + 1) + '</p>');
  const html = rows.join('\n');
  for (const name of ['page.html', 'PAGE.HTM']) {
    const f = pageHost(Hub, name, html, true);
    await f.api.openWorkspace('s');
    await f.api.openFile(name, name);
    const page = f.api.fileBrowser.preview;
    assert.equal(page.note, '');
    assert.equal(page.startLine, 1);
    assert.equal(page.text, html, '122 行小 HTML 首次预览应完整显示 ' + name);
    assert.equal(page.nextLine, undefined);
    assert.equal(page.previousLine, undefined);
    assert.equal(page.truncated, false);
    const reads = f.calls.filter(call => call.name === 'read');
    assert.equal(reads.at(-1).range.offset, 1);
    assert.equal(reads.at(-1).range.limit, 1000, '首次小 HTML 按 1000 行取首屏 ' + name);
  }
  const head = '<p>', tail = '</p>';
  const atLimit = head + 'a'.repeat(48000 - head.length - tail.length) + tail;
  assert.equal(Buffer.byteLength(atLimit), 48000);
  const max = pageHost(Hub, 'max.html', atLimit, true);
  await max.api.openWorkspace('s');
  await max.api.openFile('max.html', 'max.html');
  assert.equal(max.calls.filter(call => call.name === 'read').at(-1).range.limit, 1000,
    '48000 字节边界按 1000 行读取');
  assert.equal(max.api.fileBrowser.preview.truncated, false);
  const empty = pageHost(Hub, 'empty.html', '', true);
  await empty.api.openWorkspace('s');
  await empty.api.openFile('empty.html', 'empty.html');
  assert.equal(empty.calls.filter(call => call.name === 'read').at(-1).range.limit, 120,
    '0 字节文件仍按普通页读取');
  const largeRows = rows.slice();
  largeRows[0] = largeRows[0] + 'a'.repeat(48001 - Buffer.byteLength(html));
  const largeHtml = largeRows.join('\n');
  assert.equal(Buffer.byteLength(largeHtml), 48001);
  const large = pageHost(Hub, 'large.html', largeHtml, true);
  await large.api.openWorkspace('s');
  await large.api.openFile('large.html', 'large.html');
  const largePage = large.api.fileBrowser.preview;
  assert.equal(large.calls.filter(call => call.name === 'read').at(-1).range.limit, 120,
    '超过 48000 字节的大 HTML 仍按普通页读取');
  assert.equal(largePage.truncated, true);
  assert.equal(largePage.nextLine, 121);
  assert.equal(largePage.text.split('\n').length, 120);
  const text = pageHost(Hub, 'notes.txt', html, true);
  await text.api.openWorkspace('s');
  await text.api.openFile('notes.txt', 'notes.txt');
  assert.equal(text.calls.filter(call => call.name === 'read').at(-1).range.limit, 120,
    '普通文本保持 120 行分页');
  assert.equal(text.api.fileBrowser.preview.truncated, true);
  assert.equal(text.api.fileBrowser.preview.nextLine, 121);
  const jump = pageHost(Hub, 'jump.html', html, true);
  await jump.api.openWorkspace('s');
  await jump.api.openFile('jump.html', 'jump.html', 101);
  assert.equal(jump.calls.filter(call => call.name === 'read').at(-1).range.offset, 93);
  assert.equal(jump.calls.filter(call => call.name === 'read').at(-1).range.limit, 120,
    '跳行读取不扩大为 1000 行');
  assert.equal(jump.api.fileBrowser.preview.startLine, 93);
  assert.equal(jump.api.fileBrowser.preview.focusLine, 101);
  const desktop = pageHost(Hub, 'page.html', html, false);
  await desktop.api.openWorkspace('s');
  await desktop.api.openFile('page.html', 'page.html');
  assert.equal(desktop.calls.filter(call => call.name === 'read').at(-1).range.limit, 120,
    '非手机工作区保持 120 行分页');
  assert.equal(desktop.api.fileBrowser.preview.truncated, true);
  assert.equal(desktop.api.fileBrowser.preview.nextLine, 121);
  const many = Array.from({ length: 1500 }, (_, i) => '<p>' + (i + 1) + '</p>').join('\n');
  assert.ok(Buffer.byteLength(many) <= 48000);
  const paged = pageHost(Hub, 'many.html', many, true);
  await paged.api.openWorkspace('s');
  await paged.api.openFile('many.html', 'many.html');
  const first = paged.api.fileBrowser.preview;
  assert.equal(first.startLine, 1);
  assert.equal(first.nextLine, 1001);
  assert.equal(first.truncated, true);
  assert.equal(first.text.split('\n').length, 1000);
  const reads = () => paged.calls.filter(call => call.name === 'read');
  await paged.api.openFile('many.html', 'many.html', first.nextLine, true);
  const second = paged.api.fileBrowser.preview;
  assert.equal(second.startLine, 1001);
  assert.equal(second.text.split('\n')[0], '<p>1001</p>');
  assert.equal(second.text.split('\n').at(-1), '<p>1120</p>');
  assert.equal(reads().at(-1).range.offset, 1001);
  assert.equal(reads().at(-1).range.limit, 120);
  assert.equal(second.previousLine, 881);
  assert.equal(second.nextLine, 1121);
  await paged.api.openFile('many.html', 'many.html', second.previousLine, true);
  const back = paged.api.fileBrowser.preview;
  assert.equal(back.startLine, 881);
  assert.equal(back.text.split('\n')[0], '<p>881</p>');
  assert.equal(back.text.split('\n').at(-1), '<p>1000</p>');
  assert.equal(reads().at(-1).range.offset, 881);
  assert.equal(reads().at(-1).range.limit, 120);
  assert.equal(back.nextLine, 1001, '回翻必须衔接首屏末行');
  assert.equal(back.previousLine, 761);
  await paged.api.openFile('many.html', 'many.html', back.previousLine, true);
  const earlier = paged.api.fileBrowser.preview;
  assert.equal(earlier.startLine, 761);
  assert.equal(earlier.text.split('\n')[0], '<p>761</p>');
  assert.equal(earlier.text.split('\n').at(-1), '<p>880</p>');
  assert.equal(earlier.nextLine, 881, '连续回翻不得跳行');
  assert.equal(reads().at(-1).range.limit, 120);
  const stale = pageHost(Hub, 'many.html', many, true);
  await stale.api.openWorkspace('s');
  await stale.api.openFile('many.html', 'many.html');
  const staleNext = stale.api.fileBrowser.preview.nextLine;
  stale.identity.version = 'v2';
  const before = stale.calls.filter(call => call.name === 'read').length;
  await stale.api.openFile('many.html', 'many.html', staleNext, true);
  assert.ok(stale.api.fileBrowser.preview.note && !stale.api.fileBrowser.preview.text,
    '后续分页仍拦截版本变化');
  assert.equal(stale.calls.filter(call => call.name === 'read').length, before);
}

async function verify(impl = browser, hubImpl = hub) {
  const { Hub, workspaceDocumentPath } = compile(impl, hubImpl);
  {
    const {api,calls,hooks,watches}=fixture(Hub);
    const body='@a.txt @src/';
    Object.assign(api, {mobileAttachmentScoped:true,unaryReady:true,hostRevision:8,selectedSubagentParentId:'',
      trajectoryList:[{id:'ev-8',speaker:'user',humanPrompt:true,body}],mentionChecks:new Map(),confirmedMentions:new Set()});
    const check=(path='a.txt',folder=false)=>api.confirmFileMention('s','/sandbox/project','ev-8',body,path,folder);
    const confirm=async (answer,path,folder=false)=>{
      hooks.set('stat',()=>answer);
      return check(path,folder);
    };
    assert.equal(await check('../a.txt'),false);
    assert.equal(calls.length,0);
    assert.equal(await confirm(ok({version:'v',absolutePath:'/outside/a.txt'}),'a.txt'),false);
    assert.equal(await confirm(ok({absolutePath:'/sandbox/project/a.txt'}),'a.txt'),false);
    assert.equal(await confirm(failure('workspace-file/not-found'),'a.txt'),false);
    for(const kind of ['symlink','directory']) {
      const denied={ok:false,error:{code:'workspace-file/not-regular-file',details:JSON.stringify({kind})}};
      assert.equal(await confirm(denied,'src',true),kind==='directory');
    }
    let finish;
    hooks.set('stat',()=>new Promise(resolve=>{finish=resolve;}));
    const first=check(), second=check();
    await new Promise(setImmediate);
    const good=ok({version:'v',absolutePath:'/sandbox/project/a.txt'});
    api.hostRevision++;
    finish(good);
    assert.deepEqual(await Promise.all([first,second]),[false,false]);
    assert.equal(await confirm(good,'a.txt'),true);
    const count=calls.length;
    assert.equal(await check(),true);
    assert.equal(calls.length,count);
    assert.equal(watches.length,0);
    assert.ok(calls.every(call=>call.name==='stat'));
    assert.equal(calls.length,7, 'parallel callers share a single metadata request');
    assert.ok(!api.fileBrowser);
    api.trajectoryList=[];
    assert.equal(await check(),false);
  }
  for (const mobile of [true, false]) {
    const f = fixture(Hub);
    f.api.mobileAttachmentScoped = mobile;
    f.hooks.set('list', () => ok({ path: '', entries: [entry('sample.TSV')], truncated: false }));
    f.hooks.set('read', () => failure('workspace-file/not-text'));
    await f.api.openWorkspace('s');
    await f.api.openFile('sample.TSV', 'sample.TSV');
    const page = f.api.fileBrowser.preview;
    if (mobile) {
      assert.equal(page.kind, 'binary');
      assert.equal(page.note, '');
      assert.equal((await f.api.workspaceOriginal(page)).length, 4800);
      f.host.version = 'replaced';
      assert.equal(await f.api.workspaceOriginal(page), undefined);
      f.hooks.set('read', () => failure('permission-denied'));
      await f.api.openFile('sample.TSV', 'sample.TSV');
      assert.ok(f.api.fileBrowser.preview.note, 'do not bypass read denial');
    } else {
      assert.match(page.note, /UTF-8/);
    }
  }
  const { api, calls, watches, host, hooks, uploads } = fixture(Hub);
  await api.openWorkspace('s');
  const tree = api.fileBrowser;
  assert.equal(tree.root, '/sandbox/project');
  assert.deepEqual(Array.from(tree.nodes, n => n.name), ['a.txt', 'b.txt', 'src']);
  assert.deepEqual(calls, [{ name: 'list', workspaceFileScopeId: 's', path: '.' }]);
  assert.equal(watches[0].name, 'workspaceFiles/changes');
  assert.equal(watches[0].args.path, '.');
  watches[0].sink.onItem({ kind: 'ready' });
  assert.equal(calls.length, 1, 'ready 不重列也不重订阅');
  await api.toggleDirectory('src');
  assert.equal(tree.nodes[2].children[0].path, 'src/index.ts');
  await api.toggleDirectory('src');
  assert.equal(tree.nodes[2].children.length, 0);
  assert.equal(tree.nodes[2].loaded, false);

  // 本机和兼容桥的根目录与页尾略有差异，分页必须覆盖全部行且无重叠。
  for (const legacy of [false, true]) {
    host.legacy = legacy;
    await api.refreshWorkspaceFiles();
    await api.openFile('a.txt', 'a.txt');
    const pages = [];
    for (let i = 0; i < 4; i++) {
      const page = tree.preview;
      assert.equal(page.startLine, pages.length + 1);
      pages.push(...page.text.split('\n'));
      if (page.nextLine === undefined) break;
      assert.ok(page.nextLine > page.startLine);
      await api.openFile(page.path, page.name, page.nextLine, true);
    }
    assert.equal(pages.length, 250);
    assert.ok(pages.every((line, i) => line === 'text-' + (i + 1)));
    assert.equal(tree.preview.nextLine, undefined);
    assert.equal(tree.preview.previousLine, 121);
    await api.openFile('a.txt', 'a.txt', 101);
    assert.equal(tree.preview.startLine, 93);
    assert.equal(tree.preview.focusLine, 101);
    await api.openFile('a.txt', 'a.txt', tree.preview.previousLine, true);
    assert.equal(tree.preview.nextLine, 93, '带上下文的上一页不能越过起始行');
  }
  const page = tree.preview;
  const readers = calls.filter(c => c.name === 'read').length;
  watches[0].sink.onItem({ kind: 'change', change: { absent: true } });
  await tick();
  assert.equal(watches.length, 1);
  assert.equal(tree.preview, page);
  assert.equal(calls.filter(c => c.name === 'read').length, readers);
  host.version = 'v2';
  await api.openFile('a.txt', 'a.txt', page.nextLine, true);
  assert.ok(tree.preview.note && !tree.preview.text, '翻页不得拼接不同版本');
  await api.openFile('a.txt', 'a.txt', 500);
  assert.ok(tree.preview.note && tree.preview.nextLine === undefined);

  const deferred = Promise.withResolvers();
  hooks.set('read', () => deferred.promise);
  const late = api.openFile('a.txt', 'a.txt');
  await tick();
  hooks.delete('read');
  await api.openFile('b.txt', 'b.txt');
  deferred.resolve(failure('workspace-file/not-text'));
  await late;
  assert.equal(tree.preview.name, 'b.txt');
  const stat = Promise.withResolvers();
  hooks.set('stat', () => stat.promise);
  const cancelled = api.openFile('a.txt', 'a.txt');
  api.closeFilePreview();
  const before = calls.length;
  stat.resolve(ok({ absolutePath: '/sandbox/project/a.txt', version: 'v2' }));
  await cancelled;
  assert.equal(calls.length, before, '关闭后不再发出读取请求');
  assert.equal(tree.preview, undefined);

  const identity = { absolutePath: '/sandbox/project/a.txt', version: 'v2', offset: 1, text: 'a', lines: 1, eof: true };
  hooks.delete('stat');
  for (const change of [{ absolutePath: '/sandbox/sibling/a.txt' }, { version: 'stale' },
    { offset: 0 }, { text: '', lines: 0, eof: false }, { text: 'a\u0000b' }]) {
    hooks.set('read', () => ok({ ...identity, ...change }));
    await api.openFile('a.txt', 'a.txt');
    assert.ok(tree.preview.note && !tree.preview.text, '拒绝身份或内容不符的结果');
    assert.equal(tree.preview.nextLine, undefined);
  }
  hooks.set('read', () => failure('workspace-file/not-text'));
  await api.openFile('a.txt', 'a.txt');
  assert.match(tree.preview.note, /UTF-8/);
  assert.doesNotMatch(tree.preview.note, /private/);
  hooks.clear();

  const linkStart = calls.length;
  assert.equal(await api.locateWorkspaceFile('/sandbox/project/src/index.ts', 's'), true);
  assert.equal(api.fileBrowser.focus, 'src/index.ts');
  assert.deepEqual(calls.slice(linkStart).map(call => call.name), ['stat', 'list', 'list']);
  assert.ok(watches[0].stopped);
  const count = calls.length;
  watches[0].sink.onItem({ kind: 'change' });
  for (const path of ['../a.txt', 'a/../b', '/sandbox/project-2/a.txt', '//server/share', 'file:///private',
    'https://example.test/file', '%2e%2e/a', 'a%252fb', 'a\\b', '/etc/hosts', '~/a', 'a\u0000b']) {
    assert.equal(await api.locateWorkspaceFile(path, 's'), false);
  }
  assert.equal(await api.locateWorkspaceFile('a.txt', 'other'), false);
  assert.equal(calls.length, count, '不可信路径和过期监听均不得触发 RPC');
  for (const absolutePath of ['/outside/root', '/sandbox/project\\a.txt', '/sandbox/project/other.txt']) {
    hooks.set('stat', () => ok({ absolutePath, version: 'v' }));
    const start = calls.length;
    assert.equal(await api.locateWorkspaceFile('a.txt', 's'), false);
    assert.deepEqual(calls.slice(start).map(c => c.name), ['stat']);
  }
  hooks.clear();
  await api.openWorkspace('s');
  const delayedList = Promise.withResolvers();
  hooks.set('list', () => delayedList.promise);
  const staleTree = api.refreshWorkspaceFiles();
  hooks.delete('list');
  await api.refreshWorkspaceFiles();
  delayedList.resolve(failure('workspace-file/not-found'));
  await staleTree;
  assert.equal(api.fileBrowser.error, '');
  assert.equal(api.fileBrowser.nodes.length, 3);

  for (const change of ['host', 'session', 'cwd']) {
    const f = fixture(Hub);
    await f.api.openWorkspace('s');
    const ready = Promise.withResolvers();
    f.hooks.set('stat', () => ready.promise);
    const task = f.api.openFile('a.txt', 'a.txt');
    const attaching = f.api.attachWorkspaceFile('a.txt', 'a.txt', 128);
    if (change === 'host') f.api.bindMobileHost('another');
    if (change === 'session') f.api.selectedSessionId = 'different';
    if (change === 'cwd') f.raw.projections.values.workingDirectory = '/changed';
    ready.resolve(ok({ absolutePath: '/sandbox/project/a.txt', version: 'v', bytes: 128 }));
    await Promise.all([task, attaching]);
    assert.ok(!f.calls.some(call => call.name.startsWith('read')), '切换不得继续读取 ' + change);
    assert.equal(f.uploads.length, 0);
  }
  assert.equal(uploads.length, 0);
  const windows = fixture(Hub);
  windows.raw.projections.values.workingDirectory = 'D:\\Test';
  windows.host.root = 'D:\\Test';
  assert.ok(await windows.api.locateWorkspaceFile('D:\\Test\\a.txt', 's'));
  await windows.api.openFile('a.txt', 'a.txt');
  assert.equal(windows.api.fileBrowser.preview.startLine, 1);
  await verifyHtmlFirstPage(Hub);
  await verifyAttachments(Hub);
  await verifyDocumentAttachments(Hub, workspaceDocumentPath);
}

const DOCUMENT_NAMES = ['report.docx', 'data.xlsx', 'deck.pptx', 'guide.PDF', 'notes.txt'];

async function openDocumentBrowser(Hub, overrides = {}) {
  const f = fixture(Hub);
  Object.assign(f.api, overrides);
  f.hooks.set('list', args => {
    if (args.path === '.') return ok({ path: '', entries: [entry('docs', 'directory')], truncated: false });
    if (args.path === 'docs') {
      return ok({ path: 'docs', entries: DOCUMENT_NAMES.map(name => entry(name)), truncated: false });
    }
    return ok({ path: args.path, entries: [], truncated: false });
  });
  await f.api.openWorkspace('s');
  await f.api.toggleDirectory('docs');
  return f;
}

async function verifyDocumentAttachments(Hub, workspaceDocumentPath) {
  for (const path of ['report.docx', 'docs/report.docx', 'docs/data.xlsx', 'docs/deck.pptx', 'docs/guide.PDF',
    '团队/2026 汇总.xlsx', '表格/A.CSV', 'data.tsv', 'docs/旧版.DOC', 'docs/简报.ppt']) {
    assert.equal(workspaceDocumentPath(path), path);
  }
  const unsafe = [
    'docs/../data.tsv', 'table.csv.txt', '/test.csv', '', '..', '../private.docx', 'docs/../private.docx', '/sandbox/project/docs/report.docx', '/report.docx',
    'C:/docs/report.docx', 'docs\\report.docx', '~/report.docx', 'docs//report.docx', 'docs/./report.docx',
    'docs/report.docx ', ' docs/report.docx', 'docs/report.docx.', 'docs/.docx',
    'docs/a\r\n附件 2 注入.docx', 'docs/a\nb.docx', 'docs/a\rb.docx', 'docs/a\u0000b.docx',
    'docs/a\u007fb.docx', 'docs/a\u202eb.docx', 'docs/a\u2066b.docx', 'docs/a\u2028b.docx',
    'docs/a.txt', 'docs/a.docx.txt', 'docs/a', 'docs/a:stream.docx', 'docs/a?x.docx', 'docs/a*.docx'
  ];
  for (const path of unsafe) assert.equal(workspaceDocumentPath(path), '', JSON.stringify(path));

  const local = await openDocumentBrowser(Hub, { mobileHostId: '' });
  for (const [name, path] of [['report.docx', 'docs/report.docx'], ['data.xlsx', 'docs/data.xlsx'],
    ['deck.pptx', 'docs/deck.pptx'], ['guide.PDF', 'docs/guide.PDF']]) {
    await local.api.openFile(path, name);
    const page = local.api.fileBrowser.preview;
    assert.equal(page.kind, 'binary', name);
    assert.equal(page.note, '', name);
    const before = local.uploadArgs.length;
    const outcome = await local.api.attachWorkspaceFile(path, name, page.size);
    assert.equal(outcome.ok, true, name);
    assert.equal(local.uploadArgs.length, before + 1, name);
    const args = local.uploadArgs.at(-1);
    assert.equal(args.workspaceDocument, path, '本机显式选择工作区文档只传相对路径 ' + name);
    assert.equal(args.workspaceCopy, undefined, '工作区文档不得混入普通导入副本名 ' + name);
    assert.ok(!JSON.stringify(args).includes(local.host.root), '不得向 attachLocalFile 泄露绝对路径 ' + name);
  }

  for (const overrides of [{ mobileHostId: 'remote' }, { mobileAttachmentScoped: false }]) {
    const other = await openDocumentBrowser(Hub, overrides);
    await other.api.openFile('docs/report.docx', 'report.docx');
    const page = other.api.fileBrowser.preview;
    const before = other.uploadArgs.length;
    assert.equal((await other.api.attachWorkspaceFile(page.path, page.name, page.size)).ok, true);
    assert.equal(other.uploadArgs.length, before + 1);
    assert.equal(other.uploadArgs.at(-1).workspaceDocument, undefined, '非本机显式选择不得携带 workspaceDocument');
    assert.ok(!JSON.stringify(other.uploadArgs.at(-1)).includes(other.host.root));
  }

  const changed = await openDocumentBrowser(Hub, { mobileHostId: '' });
  await changed.api.openFile('docs/report.docx', 'report.docx');
  const page = changed.api.fileBrowser.preview;
  const before = changed.uploadArgs.length;
  changed.host.version = 'v2';
  assert.equal((await changed.api.attachWorkspaceFile(page.path, page.name, page.size)).ok, false,
    '文件在预览后变化必须拒绝附加');
  assert.equal(changed.uploadArgs.length, before);

  changed.host.version = 'v1';
  await changed.api.openFile('docs/report.docx', 'report.docx');
  let reopened = changed.api.fileBrowser.preview;
  let stats = 0;
  changed.hooks.set('stat', () => ok({ absolutePath: changed.host.root + '/docs/report.docx',
    version: ++stats === 1 ? 'v1' : 'v2', bytes: 4800 }));
  assert.equal((await changed.api.attachWorkspaceFile(reopened.path, reopened.name, reopened.size)).ok, false,
    '读取原件期间版本变化必须拒绝附加');
  assert.equal(stats, 2);
  assert.equal(changed.uploadArgs.length, before);
  changed.hooks.delete('stat');

  changed.host.version = 'v1';
  await changed.api.openFile('docs/report.docx', 'report.docx');
  reopened = changed.api.fileBrowser.preview;
  stats = 0;
  changed.hooks.set('stat', () => ok({ absolutePath: changed.host.root + '/docs/report.docx',
    version: 'v1', bytes: ++stats === 1 ? 4800 : 4801 }));
  assert.equal((await changed.api.attachWorkspaceFile(reopened.path, reopened.name, reopened.size)).ok, false,
    '读取原件期间大小变化必须拒绝附加');
  assert.equal(stats, 2);
  assert.equal(changed.uploadArgs.length, before);
  changed.hooks.delete('stat');
}

await verify(browser);
if (process.argv.includes('--self-test')) {
  for (const [source, replacement] of [
    ["getString(frame, 'kind') !== 'change'", 'false'],
    ['normalPath(absolutePath) !== this.root', 'false && normalPath(absolutePath) !== this.root'],
    ['expected.version !== this.previewVersion', 'false'],
    ['this.checkIdentity(value, expected);', ''],
    ['offset + lines;', 'offset + lines + 1;'],
    ['serial !== this.previewRead', 'false'],
    ['serial === this.treeRead', 'true'],
    ['children !== undefined : node.loaded', 'true : node.loaded'],
    ['!this.disposed && this.current()', 'true'],
    ['used + 1 === bytes.length', 'false'],
    ['finalStat.version !== expected.version', 'false'],
    ['expected.bytes > maxBytes', 'false'],
    ["page.text.includes('\\uFFFD')", 'false'],
    ['limit = ATTACHMENT_PAGE_LINES;', 'limit = PAGE_LINES;'],
    ['expected.bytes <= HTML_PREVIEW_MAX_BYTES', 'expected.bytes < HTML_PREVIEW_MAX_BYTES'],
    ['expected.bytes > 0 && expected.bytes <= HTML_PREVIEW_MAX_BYTES',
      'expected.bytes >= 0 && expected.bytes <= HTML_PREVIEW_MAX_BYTES'],
    ['/\\.html?$/i.test(name)', 'true'],
    ['this.tablePreview && !paging && line === 1 && /\\.html?$/i.test(name)',
      '!paging && line === 1 && /\\.html?$/i.test(name)']
  ]) {
    const changed = browser.replaceAll(source, replacement);
    assert.notEqual(changed, browser, source);
    await assert.rejects(verify(changed), assert.AssertionError, '未检出 ' + source);
  }
  for (const [source, replacement] of [
    ["if (part.length === 0 || part === '.' || part === '..' || part.trim() !== part || part.endsWith('.')) {",
      'if (part.length === 0) {'],
    ['\\u0000-\\u001f\\u007f-\\u009f', ''],
    ["path.startsWith('/') || path === '~' || path.startsWith('~/') ||", "path.startsWith('/') ||"],
    ["if (ext !== 'doc' && ext !== 'ppt' && ext !== 'docx' && ext !== 'xlsx' && ext !== 'pptx' && ext !== 'pdf' && ext !== 'csv' && ext !== 'tsv') { return ''; }",
      "if (ext.length === 0) { return ''; }"],
    ['documentPath.length > 0 ? documentPath : undefined', 'content.absolutePath'],
    ['documentPath.length > 0 ? documentPath : undefined', 'undefined'],
    ['if (this.mobileAttachmentScoped === true && this.mobileHostId.length === 0) {\n        const preview: FilePreview',
      'if (this.mobileAttachmentScoped === true) {\n        const preview: FilePreview']
  ]) {
    const changed = hub.replace(source, replacement);
    assert.notEqual(changed, hub, source);
    await assert.rejects(verify(browser, changed), assert.AssertionError, '未检出 ' + source);
  }
}
console.log('PASS 手机目录与文本预览：定位、版本、分页、订阅、乱序隔离和 UTF-8 附件原件');
