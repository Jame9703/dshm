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
const index = read('appstate/src/main/ets/Index.ets');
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

function compile(impl, hubImpl = hub, aliasImpl = aliases, clock = {}) {
  const code = [
    ...aliasImpl.match(/^export const WORKSPACE_FILES_\w+_ENDPOINT:.*$/gm),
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
      'toggleDirectory', 'closeFilePreview', 'reloadFilePreview', 'watchFilePreview', 'openFile', 'attachWorkspaceFile', 'attachLocalFile', 'workspaceOriginal', 'bindMobileHost', 'deliverablePaths',
      'hasPendingDocument', 'loadPendingDocument', 'sessionImageContextCurrent', 'removeAttachment', 'clearAttachments',
      'consumeSubmittedFiles', 'searchWorkspaceFiles', 'openWorkspaceMatch']
      .map(name => take(hubImpl, name, true)),
    '}', '({ Hub, WorkspaceFileBrowser, workspaceDocumentPath, defaultWorkspaceExclusions, normalizeWorkspaceExclusion, windowsWorkspaceRoot, workspacePathUnder, workspaceMentionExists, workspaceRoot })'
  ].join('\n').replaceAll('export ', '');
  return runInNewContext(stripTypeScriptTypes(code), {
    // Keep debounce ordering deterministic without waiting 350 ms in every mutant.
    setTimeout: (fn,ms) => setTimeout(fn, ms === 350 ? 0 : ms), clearTimeout, ...clock, Speaker: { USER:'user' }, argsFor: (_, value) => value, NodeKind: { DIRECTORY: 'directory', FILE: 'file' },
    PickOutcome: { PICKED: 'picked' },
    util: { TextEncoder, Base64Helper: class {
      async encodeToString(bytes) { return Buffer.from(bytes).toString('base64'); }
      async decode(value) { return new Uint8Array(Buffer.from(value, 'base64')); }
    } },
    PreviewKind: { BINARY: 'binary', MARKDOWN: 'markdown', CODE: 'code', TEXT: 'text', IMAGE: 'image', TOO_LARGE: 'too_large' },
    PREVIEW_LIMIT_BYTES: 512 * 1024, MAX_ATTACHMENT_BYTES: 1024 * 1024, SessionActivity: class {},
    friendlyFailure: (code, message) => message || code, attachmentLeaf: name => name,
    isDocumentAttachment: () => false,
    fileUploadPayload: (agent, data, name) => ({ agentId: agent, data: data, displayName: name }),
    fileUploadEndpoint: () => 'fileUpload',
    projectFileUpload: value => value && value.receiptId && value.file ? value : undefined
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
  const calls = [], endpoints = [], watches = [], uploads = [], uploadArgs = [], hooks = new Map();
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
      endpoints.push(endpoint);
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
    conn: host, mobileHostId: 'local', mobileAttachmentScoped: true, hostRevision: 1, connectionEpoch: 1,
    selectedSessionId: 's', unaryReady: true, sessions: [{ id: 's', cwd: '/old', raw }], trajectoryList: [],
    outboxList: [], parkedOutboxes: new Map(), stopRunWatch() {}, notify() {},
    attachLocalFile(name, data, bytes, mediaType, staged, previewUri, workspaceCopy, workspaceDocument, selection) {
      uploads.push({ name, data, bytes });
      uploadArgs.push({ name, data, bytes, mediaType, staged, previewUri, workspaceCopy, workspaceDocument, selection });
      return { ok: true };
    }
  });
  return { api, host, hooks, calls, endpoints, raw, watches, uploads, uploadArgs };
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
  for (const ending of ['', '\n', '\r\n']) {
    const input = '\uFEFF' + '原始文件 😄\n第二行' + ending;
    for (const variant of ['ok','body','prefix','absent','stale','suffix']) {
      if (variant === 'suffix' && !ending) continue;
      const f = textHost(Hub, input, false);
      f.hooks.set('read', args => {
        const result = f.read(args);
        result.value.text = result.value.text.replace(/^\uFEFF/,'');
        return result;
      });
      f.hooks.set('workspaceBytes', () => {
        if (variant === 'absent') return undefined;
        const bytes = new Uint8Array(Buffer.from(input));
        if (variant === 'prefix') bytes[0]=0;
        if (variant === 'body') bytes[3]^=1;
        if (variant === 'suffix') bytes[bytes.length-1]=0;
        if (variant === 'stale') f.api.closeFilePreview();
        return bytes;
      });
      await f.api.openWorkspace('s');
      await f.api.openFile('a.txt','a.txt');
      const outcome = await f.api.attachWorkspaceFile('a.txt','a.txt',f.identity.bytes);
      assert.equal(outcome.ok,variant==='ok',variant);
      assert.equal(f.uploads.length, Number(variant==='ok'));
      if (outcome.ok) assert.equal(f.uploads[0].data,Buffer.from(input).toString('base64'));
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

const THUMB_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82
]);
const THUMB_JPEG = 'data:image/jpeg;base64,' + Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]).toString('base64');

function imageHost(Hub, name, bytes, mobile = true) {
  const f = fixture(Hub);
  f.api.mobileAttachmentScoped = mobile;
  const data = Buffer.from(bytes);
  const identity = { version: 'v1', absolutePath: f.host.root + '/' + name, bytes: data.length };
  f.hooks.set('list', () => ok({ path: '', entries: [entry(name)], truncated: false }));
  f.hooks.set('stat', () => ok({ ...identity }));
  f.hooks.set('workspaceBytes', () => new Uint8Array(data));
  return { ...f, identity, data };
}

async function verifyMobileThumbnails(Hub) {
  const png = THUMB_PNG;
  const base64 = png.toString('base64');
  const thumb = THUMB_JPEG;
  const openImage = async (name = 'photo.png', mobile = true) => {
    const f = imageHost(Hub, name, png, mobile);
    await f.api.openWorkspace('s');
    await f.api.openFile(name, name);
    assert.equal(f.api.fileBrowser.preview.kind, 'image');
    return f;
  };

  const f = await openImage();
  const seen = [];
  const attached = await f.api.attachWorkspaceFile('photo.png', 'photo.png', png.length,
    async (data, mediaType) => { seen.push([data, mediaType]); return thumb; });
  assert.equal(attached.ok, true);
  assert.deepEqual(seen, [[base64, 'image/png']], '仅向回调传入纯 base64 与确认图片 MIME');
  const args = f.uploadArgs.at(-1);
  assert.equal(args.data, base64, '上传保持原件字节');
  assert.equal(args.bytes, png.length, '上传保持原文字节数');
  assert.equal(args.mediaType, 'image/png', '上传保持实际 MIME');
  assert.equal(args.previewUri, thumb, '合法 JPEG 缩略图传入 previewUri');
  assert.equal(args.staged, undefined);
  assert.equal(args.workspaceCopy, undefined);
  assert.equal(args.workspaceDocument, undefined, '缩略图不改变文档路径字段');

  const maxThumb = 'data:image/jpeg;base64,/9j/' + 'A'.repeat(32764);
  assert.equal(maxThumb.length, 32791);
  assert.equal((await f.api.attachWorkspaceFile('photo.png', 'photo.png', png.length,
    async () => maxThumb)).ok, true);
  assert.equal(f.uploadArgs.at(-1).previewUri, maxThumb, '恰好 24 KiB 缩略图可用');

  for (const bad of ['', 'data:image/png;base64,' + base64.slice(0, 16),
    'data:image/jpeg;base64,***', 'data:image/jpeg;base64,/9j/' + 'A'.repeat(32768),
    'https://example.test/thumb.jpg', 'file:///private/thumb.png', null, 42]) {
    const outcome = await f.api.attachWorkspaceFile('photo.png', 'photo.png', png.length, async () => bad);
    assert.equal(outcome.ok, true, '无效缩略图不阻断上传');
    assert.equal(f.uploadArgs.at(-1).previewUri, undefined, '无效缩略图降级为无预览');
    assert.equal(f.uploadArgs.at(-1).mediaType, 'image/png');
    assert.equal(f.uploadArgs.at(-1).data, base64);
    assert.equal(f.uploadArgs.at(-1).bytes, png.length);
  }
  const failed = await f.api.attachWorkspaceFile('photo.png', 'photo.png', png.length,
    async () => { throw new Error('thumbnail failed'); });
  assert.equal(failed.ok, true, '缩略图异常不阻断上传');
  assert.equal(f.uploadArgs.at(-1).previewUri, undefined);
  assert.equal(f.uploadArgs.at(-1).mediaType, 'image/png');

  const desktop = await openImage('photo.png', false);
  let desktopCalls = 0;
  assert.equal((await desktop.api.attachWorkspaceFile('photo.png', 'photo.png', png.length,
    async () => { desktopCalls++; return thumb; })).ok, true);
  assert.equal(desktopCalls, 0, '非手机作用域不调用缩略图回调');
  assert.equal(desktop.uploadArgs.at(-1).previewUri, undefined);
  assert.equal(desktop.uploadArgs.at(-1).mediaType, 'image/png');
  assert.equal(desktop.uploadArgs.at(-1).data, base64);

  const txt = textHost(Hub, 'hello');
  await txt.api.openWorkspace('s');
  await txt.api.openFile('a.txt', 'a.txt');
  let textCalls = 0;
  assert.equal((await txt.api.attachWorkspaceFile('a.txt', 'a.txt', txt.identity.bytes,
    async () => { textCalls++; return thumb; })).ok, true);
  assert.equal(textCalls, 0, '非图片不调用缩略图回调');
  assert.equal(txt.uploadArgs.at(-1).previewUri, undefined);
  assert.equal(txt.uploadArgs.at(-1).mediaType, '');

  for (const change of ['session', 'hostId', 'hostRevision', 'connection', 'epoch', 'browser', 'page', 'scoped', 'close']) {
    const x = await openImage();
    const started = Promise.withResolvers();
    const pending = Promise.withResolvers();
    const task = x.api.attachWorkspaceFile('photo.png', 'photo.png', png.length,
      async () => { started.resolve(); return pending.promise; });
    await started.promise;
    if (change === 'session') x.api.selectedSessionId = 'different';
    if (change === 'hostId') x.api.mobileHostId = 'another';
    if (change === 'hostRevision') x.api.hostRevision++;
    if (change === 'connection') x.api.conn = {};
    if (change === 'epoch') x.api.connectionEpoch++;
    if (change === 'browser') x.api.fileBrowser = undefined;
    if (change === 'page') x.api.fileBrowser.preview = { ...x.api.fileBrowser.preview };
    if (change === 'scoped') x.api.mobileAttachmentScoped = false;
    if (change === 'close') x.api.closeFilePreview();
    pending.resolve(thumb);
    const outcome = await task;
    assert.equal(outcome.ok, false, '缩略图异步期间切换 ' + change + ' 必须拒绝');
    assert.equal(x.uploadArgs.length, 0, '切换后不得串附件 ' + change);
  }

  for (const change of ['session', 'hostId', 'conn', 'page', 'browser']) {
    const x = await openImage();
    const gate = Promise.withResolvers();
    x.hooks.set('stat', () => gate.promise);
    let thumbCalls = 0;
    const task = x.api.attachWorkspaceFile('photo.png', 'photo.png', png.length,
      async () => { thumbCalls++; return thumb; });
    await tick();
    if (change === 'session') x.api.selectedSessionId = 'different';
    if (change === 'hostId') x.api.mobileHostId = 'another';
    if (change === 'conn') x.api.conn = {};
    if (change === 'page') x.api.fileBrowser.preview = { ...x.api.fileBrowser.preview };
    if (change === 'browser') x.api.fileBrowser = undefined;
    gate.resolve(ok({ ...x.identity }));
    const outcome = await task;
    assert.equal(outcome.ok, false, '读取原件期间切换 ' + change + ' 必须拒绝');
    assert.equal(x.uploadArgs.length, 0);
    assert.equal(thumbCalls, 0, '过期读取不得调用缩略图 ' + change);
  }
}

async function verifyLocalPreviewPolicy(Hub) {
  const png = THUMB_PNG;
  const base64 = png.toString('base64');
  const thumb = THUMB_JPEG;
  const maxThumb = 'data:image/jpeg;base64,/9j/' + 'A'.repeat(32764);
  const cases = [
    ['image/png', thumb, thumb],
    ['image/svg+xml', thumb, undefined],
    ['image/png', 'data:image/jpeg;base64,AAAA', undefined],
    ['image/jpeg', thumb, thumb],
    ['image/gif', thumb, thumb],
    ['image/webp', thumb, thumb],
    ['image/png', maxThumb, maxThumb],
    ['image/png', 'data:image/jpeg;base64,/9j/' + 'A'.repeat(32768), undefined],
    ['image/png', 'data:image/png;base64,' + base64.slice(0, 16), undefined],
    ['image/png', 'https://example.test/thumb.jpg', undefined],
    ['image/png', 'data:image/jpeg;base64,***', undefined],
    ['image/png', '', undefined],
    ['application/octet-stream', thumb, undefined],
    ['image/png', 'file:///private/thumb.jpg', 'file:///private/thumb.jpg']
  ];
  for (const [mediaType, previewUri, expected] of cases) {
    const f = fixture(Hub);
    delete f.api.attachLocalFile;
    Object.assign(f.api, {
      selectedSubagentParentId: '', mobileAttachmentScoped: true, mobileHostId: 'host',
      unaryReady: true, selectedSessionId: 's', hostRevision: 1, connectionEpoch: 1,
      attachmentList: [], attachmentRevision: 0, parkedAttachments: new Map(),
      pendingDocumentRefs: new Map(), record() {}, notify() {},
      conn: { async call() { return ok({ receiptId: 'r-1', file: { name: 'photo.png', bytes: png.length } }); } }
    });
    const outcome = await f.api.attachLocalFile('photo.png', base64, png.length, mediaType,
      undefined, previewUri, undefined, undefined);
    assert.equal(outcome.ok, true, '本地上传应成功 ' + mediaType + ' ' + previewUri);
    assert.equal(f.api.attachmentList.length, 1);
    assert.equal(f.api.attachmentList[0].previewUri, expected,
      '仅接受合法 JPEG 缩略图 ' + mediaType + ' ' + previewUri);
    assert.equal(f.api.attachmentList[0].mediaType, mediaType, 'pending MIME 保持原图类型');
    assert.equal(f.api.attachmentList[0].bytes, png.length, 'pending 字节保持原件');
  }
}

async function verifyRemoteWorkspaceImagePreviews(Hub) {
  const png = THUMB_PNG;
  const base64 = png.toString('base64');
  const thumb = THUMB_JPEG;
  const openRemoteImage = async (name = 'photo.png', mobile = true) => {
    const f = imageHost(Hub, name, png, mobile);
    Object.assign(f.api, {
      mobileHostId: 'host-A', selectedSubagentParentId: '', attachmentRevision: 0, record() {}
    });
    await f.api.openWorkspace('s');
    await f.api.openFile(name, name);
    return f;
  };

  const shape = await openRemoteImage();
  assert.equal(shape.api.fileBrowser.preview.kind, 'image');
  const shaped = await shape.api.attachWorkspaceFile('photo.png', 'photo.png', png.length,
    async () => thumb);
  assert.equal(shaped.ok, true);
  const shapedArgs = shape.uploadArgs.at(-1);
  assert.equal(shapedArgs.data, base64, '远端工作区图片上传字节保持原件');
  assert.equal(shapedArgs.bytes, png.length);
  assert.equal(shapedArgs.mediaType, 'image/png');
  assert.equal(shapedArgs.previewUri, thumb);
  assert.equal(shapedArgs.workspaceDocument, undefined);
  assert.ok(shapedArgs.selection, '远端手机当前显式打开的图片必须传入内存副本引用');
  assert.equal(shapedArgs.selection.outcome, 'picked');
  assert.equal(shapedArgs.selection.uri, '');
  assert.equal(shapedArgs.selection.name, 'photo.png');
  assert.equal(shapedArgs.selection.mediaType, 'image/png');
  assert.equal(shapedArgs.selection.bytes, png.length);
  assert.equal(shapedArgs.selection.base64, base64);
  assert.equal(shapedArgs.selection.reason, '');
  assert.equal(shapedArgs.selection.snapshot, undefined);
  assert.equal(shapedArgs.selection.workspaceCopy, undefined);
  assert.equal(shapedArgs.selection.workspaceRoot, undefined);
  assert.ok(!JSON.stringify(shapedArgs.selection).includes(shape.host.root), '选中引用不得携带主机路径');
  assert.ok(!JSON.stringify(shapedArgs.selection).includes('sha256'), '选中引用不得携带本地哈希');

  const real = await openRemoteImage();
  Object.assign(real.api, {
    attachmentList: [], pendingDocumentRefs: new WeakMap(), parkedAttachments: new Map(), activity: {}
  });
  delete real.api.attachLocalFile;
  let receipt = 0;
  let response = { name: 'photo.png', bytes: png.length };
  real.hooks.set('fileUpload', () => ok({ receiptId: 'r-' + (++receipt), file: response }));
  const openedCalls = real.calls.length;
  const bound = await real.api.attachWorkspaceFile('photo.png', 'photo.png', png.length);
  assert.equal(bound.ok, true, '真实上传路径应成功');
  assert.equal(real.api.attachmentList.length, 1);
  const pending = real.api.attachmentList[0];
  const ref = real.api.pendingDocumentRefs.get(pending);
  assert.ok(ref && ref.picked, '上传成功后按对象身份绑定内存原件');
  assert.equal(ref.hash, '');
  assert.equal(ref.host, 'host-A');
  assert.equal(ref.session, 's');
  assert.equal(ref.name, 'photo.png');
  assert.equal(ref.size, png.length);
  assert.equal(ref.picked.outcome, 'picked');
  assert.equal(ref.picked.uri, '');
  assert.equal(ref.picked.base64, base64);
  assert.equal(real.api.hasPendingDocument(pending), true);
  assert.equal(real.api.hasPendingDocument({ ...pending }), false, '副本对象不得复用绑定');
  assert.ok(!JSON.stringify(pending).includes(base64), '待发快照不得持久化原件 base64');
  assert.ok(!JSON.stringify(pending).includes(real.host.root), '待发快照不得包含主机路径');
  const upload = real.calls.slice(openedCalls).find(call => call.name === 'fileUpload');
  assert.ok(upload, '必须经过原有上传端点');
  assert.equal(upload.data, base64, '上传字节未改变');
  assert.equal(upload.displayName, 'photo.png');
  const callsBeforeRead = real.calls.length;
  const readBytes = await real.api.loadPendingDocument(pending, '/never-read');
  assert.ok(readBytes);
  assert.deepEqual(Array.from(readBytes), Array.from(png));
  assert.equal(real.calls.length, callsBeforeRead, '待发图片预览不得再访问主机路径或读取主机文件');

  real.api.mobileHostId = 'host-B';
  assert.equal(real.api.hasPendingDocument(pending), false, '换主机后绑定失效');
  assert.equal(await real.api.loadPendingDocument(pending, '/never-read'), undefined);
  real.api.mobileHostId = 'host-A';
  real.api.selectedSessionId = 'other';
  assert.equal(real.api.hasPendingDocument(pending), false, '换会话后绑定失效');
  assert.equal(await real.api.loadPendingDocument(pending, '/never-read'), undefined);
  real.api.selectedSessionId = 's';
  assert.equal(real.api.hasPendingDocument(pending), true);

  const pngB = Buffer.from([...png, 0x01, 0x02, 0x03]);
  const base64B = pngB.toString('base64');
  real.identity.version = 'v2';
  real.identity.bytes = pngB.length;
  real.hooks.set('workspaceBytes', () => new Uint8Array(pngB));
  await real.api.openFile('photo.png', 'photo.png');
  assert.equal(real.api.fileBrowser.preview.kind, 'image');
  response = { name: 'photo.png', bytes: pngB.length };
  const boundB = await real.api.attachWorkspaceFile('photo.png', 'photo.png', pngB.length);
  assert.equal(boundB.ok, true);
  assert.equal(real.api.attachmentList.length, 2);
  const pendingB = real.api.attachmentList[1];
  const refB = real.api.pendingDocumentRefs.get(pendingB);
  assert.ok(refB && refB.picked);
  assert.notEqual(refB, ref);
  assert.equal(refB.picked.base64, base64B);
  assert.equal(ref.picked.base64, base64);
  assert.equal(real.api.hasPendingDocument(pending), true);
  assert.equal(real.api.hasPendingDocument(pendingB), true);
  assert.deepEqual(Array.from(await real.api.loadPendingDocument(pending, '/never-read')), Array.from(png));
  assert.deepEqual(Array.from(await real.api.loadPendingDocument(pendingB, '/never-read')), Array.from(pngB));
  real.api.removeAttachment(pending.receiptId);
  assert.equal(real.api.hasPendingDocument(pending), false);
  assert.equal(await real.api.loadPendingDocument(pending, '/never-read'), undefined);
  assert.equal(real.api.pendingDocumentRefs.get(pending), undefined);
  assert.equal(real.api.hasPendingDocument(pendingB), true, '移除同名旧图不得影响新图');
  assert.deepEqual(Array.from(await real.api.loadPendingDocument(pendingB, '/never-read')), Array.from(pngB));
  real.api.consumeSubmittedFiles('host-A', 's', [pendingB]);
  assert.equal(real.api.hasPendingDocument(pendingB), false);
  assert.equal(await real.api.loadPendingDocument(pendingB, '/never-read'), undefined);
  assert.equal(real.api.pendingDocumentRefs.get(pendingB), undefined);
  assert.equal(real.api.attachmentList.length, 0);

  const limit = await openRemoteImage();
  assert.equal((await limit.api.attachWorkspaceFile('photo.png', 'photo.png', 1024 * 1024 + 1)).ok, false,
    '超过端侧附件上限必须拒绝');
  assert.equal(limit.uploadArgs.length, 0, '越界不得上传或绑定');
  limit.identity.bytes = 1024 * 1024 + 1;
  assert.equal((await limit.api.attachWorkspaceFile('photo.png', 'photo.png', 10)).ok, false,
    '实际文件超过端侧附件上限必须拒绝');
  assert.equal(limit.uploadArgs.length, 0);

  const local = await openRemoteImage();
  local.api.mobileHostId = '';
  assert.equal((await local.api.attachWorkspaceFile('photo.png', 'photo.png', png.length)).ok, true);
  assert.equal(local.uploadArgs.at(-1).selection, undefined, '本机图片不构造远端内存绑定');
  assert.equal(local.uploadArgs.at(-1).data, base64);

  const desktop = await openRemoteImage('photo.png', false);
  assert.equal((await desktop.api.attachWorkspaceFile('photo.png', 'photo.png', png.length)).ok, true);
  assert.equal(desktop.uploadArgs.at(-1).selection, undefined, '非手机作用域不构造内存绑定');
  assert.equal(desktop.uploadArgs.at(-1).data, base64);

  const text = textHost(Hub, 'hello');
  text.api.mobileHostId = 'host-A';
  await text.api.openWorkspace('s');
  await text.api.openFile('a.txt', 'a.txt');
  assert.equal((await text.api.attachWorkspaceFile('a.txt', 'a.txt', text.identity.bytes)).ok, true);
  assert.equal(text.uploadArgs.at(-1).selection, undefined, '远端非图片不构造内存绑定');
  assert.equal(text.uploadArgs.at(-1).workspaceDocument, undefined);

  const binary = await openRemoteImage('payload.bin');
  assert.equal(binary.api.fileBrowser.preview.kind, 'binary');
  assert.equal((await binary.api.attachWorkspaceFile('payload.bin', 'payload.bin', png.length)).ok, true);
  assert.equal(binary.uploadArgs.at(-1).mediaType, 'image/png');
  assert.equal(binary.uploadArgs.at(-1).selection, undefined, '仅显式打开的图片预览可绑定');

  const invalid = await openRemoteImage();
  invalid.hooks.set('workspaceBytes', () => new Uint8Array(png.length));
  assert.equal((await invalid.api.attachWorkspaceFile('photo.png', 'photo.png', png.length)).ok, true);
  assert.equal(invalid.uploadArgs.at(-1).mediaType, '');
  assert.equal(invalid.uploadArgs.at(-1).selection, undefined, '字节签名未核对不得绑定');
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


const SEARCH_EXCLUDED = ['.git', '.hg', '.next', '.pnpm-store', '.svn', '.turbo', '.yarn', 'build', 'coverage',
  'dist', 'node_modules', '.DS_Store', '.Spotlight-V100', '.Trashes', '.fseventsd', 'Thumbs.db', 'desktop.ini',
  '$RECYCLE.BIN', 'System Volume Information'];

async function searchFixture(Hub) {
  const f = fixture(Hub);
  await f.api.openWorkspace('s');
  f.calls.length = 0;
  f.endpoints.length = 0;
  return f;
}

function searchReply(paths, incomplete = false, truncated = false) {
  return ok({ matches: paths.map(item => typeof item === 'string' ? { path: item, type: 'file' } : item),
    incomplete, truncated });
}

async function verifySearch(Hub, Browser, defaultWorkspaceExclusions, normalizeWorkspaceExclusion) {
  const f = await searchFixture(Hub);
  f.hooks.set('search', () => searchReply([
    { path: 'src/index.ts', type: 'file' }, { path: 'src', type: 'directory' },
    { path: 'docs/index.ts', type: 'file' }, { path: 'src/index.ts', type: 'file' },
    { path: 'src/index.ts', type: 'directory' }, { path: '团队/2026 汇总.txt', type: 'file' }
  ], true, false));
  const page = await f.api.fileBrowser.search('  index  ', false, true);
  assert.ok(page, '合法搜索应返回结果页');
  assert.equal(f.endpoints.at(-1), 'workspaceFiles/search', '必须调用新搜索端点别名');
  assert.deepEqual(f.calls, [{
    name: 'search', workspaceFileScopeId: 's',
    request: { query: 'index', excludedPaths: SEARCH_EXCLUDED, includeHidden: false, respectGitignore: true }
  }], '搜索请求必须携带 scope、裁剪后的查询、默认排除项和两个开关');
  assert.deepEqual(Object.keys(page).sort(), ['incomplete', 'matches', 'truncated'], 'WorkspaceSearchPage 字段必须完整');
  assert.equal(page.incomplete, true);
  assert.equal(page.truncated, false);
  const nodes = Array.from(page.matches).map(n => ({
    name: n.name, path: n.path, kind: n.kind, size: n.size, modifiedAt: n.modifiedAt,
    loaded: n.loaded, children: Array.from(n.children).length, deliverable: n.deliverable
  }));
  assert.deepEqual(nodes, [
    { name: 'index.ts', path: 'src/index.ts', kind: 'file', size: 0, modifiedAt: 0, loaded: false, children: 0, deliverable: false },
    { name: 'src', path: 'src', kind: 'directory', size: 0, modifiedAt: 0, loaded: false, children: 0, deliverable: false },
    { name: 'index.ts', path: 'docs/index.ts', kind: 'file', size: 0, modifiedAt: 0, loaded: false, children: 0, deliverable: false },
    { name: '2026 汇总.txt', path: '团队/2026 汇总.txt', kind: 'file', size: 0, modifiedAt: 0, loaded: false, children: 0, deliverable: false }
  ], '同名不同路径保留、重复路径去重、目录与文件类型正确');
  assert.ok(!f.calls.some(c => c.name !== 'search'), '搜索不得列表、stat 或读取正文');

  // 第四参排除项：缺省19条默认副本、显式空数组不排除、自定义拷贝后传递。
  assert.deepEqual(Array.from(defaultWorkspaceExclusions()), SEARCH_EXCLUDED, '默认排除项必须保持19条既有规则');
  const defaultCopy = defaultWorkspaceExclusions();
  defaultCopy.push('changed');
  assert.deepEqual(Array.from(defaultWorkspaceExclusions()), SEARCH_EXCLUDED, '默认排除项每次必须返回新副本');
  f.calls.length = 0;
  f.hooks.set('search', () => ok({ matches: [], incomplete: false, truncated: false }));
  await f.api.fileBrowser.search('index', false, true);
  assert.deepEqual(f.calls.at(-1).request.excludedPaths, SEARCH_EXCLUDED, '缺省搜索仍发送19条默认排除项');
  await f.api.fileBrowser.search('index', false, true, []);
  assert.deepEqual(f.calls.at(-1).request.excludedPaths, [], '显式空数组不排除任何路径');
  const customExclusions = ['团队/报告 草稿', 'node_modules'];
  await f.api.fileBrowser.search('index', false, true, customExclusions);
  assert.deepEqual(f.calls.at(-1).request.excludedPaths, customExclusions, '自定义排除项必须原样传递');
  let capturedExclusions;
  const rawBrowser = new Browser({
    async call(_endpoint, args) {
      capturedExclusions = args.request.excludedPaths;
      return ok({ matches: [], incomplete: false, truncated: false });
    },
    openStream() { return () => {}; }
  }, 's', '/sandbox/project', () => true, () => {}, () => [], true);
  const mutableExclusions = ['build'];
  const rawTask = rawBrowser.search('index', false, true, mutableExclusions);
  mutableExclusions.push('late');
  assert.ok(await rawTask, '原始连接搜索应返回结果页');
  assert.deepEqual(Array.from(capturedExclusions), ['build'], '排除项必须拷贝后传递，不受调用方后续修改影响');

  // 排除项规范化：遵循 .52 search-rules.ts 规则，保留中文与空格，拒绝非法输入。
  const validExclusions = [
    ['  ./src//app/  ', 'src/app'], ['lib\\win\\', 'lib/win'], ['  .\\src\\app  ', 'src/app'],
    ['团队/2026 汇总', '团队/2026 汇总'], ['我的 文件/子 文件夹/', '我的 文件/子 文件夹'],
    ['.github/workflows', '.github/workflows'], ['a//b///c/', 'a/b/c'], ['./.hidden', '.hidden']
  ];
  for (const [input, expected] of validExclusions) {
    assert.equal(normalizeWorkspaceExclusion(input), expected, '规范化排除项 ' + input);
  }
  for (const input of ['', '   ', '/etc/passwd', 'C:/Windows', 'c:\\temp', '~/secret', '~',
    'foo/../bar', 'foo/./bar', './', '.', '..', 'foo//..//bar', 'a*b', 'a?b', 'a[1]', 'a{b}', 'a!b',
    'a\u0000b', 'a\u0001b', 'a\nb', 'a\u007fb', 'a\u009fb']) {
    assert.equal(normalizeWorkspaceExclusion(input), '', '非法排除项必须返回空串 ' + JSON.stringify(input));
  }

  // 空结果与截断/不完整标志原样透传；重复查询各自发 RPC，不缓存查询内容。
  f.hooks.set('search', () => ok({ matches: [], incomplete: false, truncated: true }));
  const empty = await f.api.fileBrowser.search('none', false, false);
  assert.deepEqual(Array.from(empty.matches), [], '空匹配返回空数组');
  assert.equal(empty.incomplete, false);
  assert.equal(empty.truncated, true);
  assert.equal(f.calls.at(-1).request.respectGitignore, false);

  // 隐藏路径：客户端在 includeHidden=false 时再过滤一次，包含多级隐藏与点前缀。
  const hidden = await searchFixture(Hub);
  const hiddenEntries = [
    { path: '.env', type: 'file' }, { path: '.config/settings.json', type: 'file' },
    { path: 'src/.secret.ts', type: 'file' }, { path: '..hidden', type: 'file' },
    { path: 'src/visible.ts', type: 'file' }, { path: 'src/..', type: 'file' }
  ];
  hidden.hooks.set('search', () => ok({ matches: hiddenEntries, incomplete: false, truncated: false }));
  const visiblePage = await hidden.api.fileBrowser.search('x', false, true);
  assert.deepEqual(Array.from(visiblePage.matches).map(n => n.path), ['src/visible.ts'], '关闭隐藏时过滤全部点段');
  assert.equal(hidden.calls.at(-1).request.includeHidden, false);
  hidden.hooks.set('search', () => ok({ matches: hiddenEntries, incomplete: false, truncated: false }));
  const allPage = await hidden.api.fileBrowser.search('x', true, false);
  assert.deepEqual(Array.from(allPage.matches).map(n => n.path),
    ['.env', '.config/settings.json', 'src/.secret.ts', '..hidden', 'src/visible.ts'], '开启隐藏时允许点段但不允许越界');
  assert.equal(hidden.calls.at(-1).request.includeHidden, true);
  assert.equal(hidden.calls.at(-1).request.respectGitignore, false);

  // 路径与类型校验：根外、绝对路径、穿越、编码、控制字符、超长与未知类型全部丢弃。
  const invalid = await searchFixture(Hub);
  const badPaths = ['', ' ', '../escape.txt', 'a/../../escape', '/etc/hosts', 'C:/Windows/win.ini', 'a\\b.txt',
    'a//b.txt', 'a/./b.txt', 'a/../b.txt', '~/secret', 'a\u0000b', 'a\u202eb', ' a.txt', 'a.txt ', 'a.',
    'a/', 'a:b', 'x'.repeat(4097)];
  const badEntries = [null, 'bad', 7, {}, { type: 'file' }, { path: 8, type: 'file' },
    { path: 'valid/unsupported', type: 'symlink' }, { path: 'valid/other', type: 'other' },
    ...badPaths.map(path => ({ path, type: 'file' }))];
  invalid.hooks.set('search', () => ok({ matches: [
    ...badEntries, { path: 'valid/ok.txt', type: 'file' }, { path: 'valid/dir', type: 'directory' }
  ], incomplete: false, truncated: false }));
  const filtered = await invalid.api.fileBrowser.search('x', true, true);
  assert.deepEqual(Array.from(filtered.matches).map(n => n.kind + ':' + n.path),
    ['file:valid/ok.txt', 'directory:valid/dir'], '跳过非法路径与未知类型而不中断');
  assert.ok(!invalid.calls.some(c => c.name !== 'search'), '过滤非法命中不得触碰其他端点');

  // scope 与实例有效性：空 scope、失效实例、已关闭实例都不得发出 RPC。
  const scopeFixture = fixture(Hub);
  const emptyScope = new Browser(scopeFixture.host, '', '/sandbox/project', () => true, () => {}, () => [], true);
  assert.equal(await emptyScope.search('a', false, true), undefined, '空 scope 不得搜索');
  const inactive = new Browser(scopeFixture.host, 's', '/sandbox/project', () => false, () => {}, () => [], true);
  assert.equal(await inactive.search('a', false, true), undefined, '失效实例不得搜索');
  const disposedBrowser = new Browser(scopeFixture.host, 's', '/sandbox/project', () => true, () => {}, () => [], true);
  disposedBrowser.dispose();
  assert.equal(await disposedBrowser.search('a', false, true), undefined, '关闭实例不得搜索');
  assert.equal(scopeFixture.calls.length, 0, '非法 scope 或失效实例不得发出 RPC');

  // 空查询、控制字符与超长查询直接拒绝。
  const qf = await searchFixture(Hub);
  qf.hooks.set('search', () => ok({ matches: [], incomplete: false, truncated: false }));
  for (const query of ['', '   ', '\t\n', 'a\u0000b', 'a\nb', 'a\u007fb', 'a\u009fb', 'x'.repeat(4097)]) {
    assert.equal(await qf.api.fileBrowser.search(query, false, true), undefined, '无效查询必须拒绝');
  }
  assert.equal(qf.calls.length, 0, '无效查询不得发出搜索 RPC');
  const maxQuery = 'y'.repeat(4096);
  assert.ok(await qf.api.fileBrowser.search(maxQuery, false, true), '4096 字符边界允许');
  assert.equal(qf.calls.at(-1).request.query, maxQuery);

  // 过期搜索：后发先至时旧结果必须丢弃；上下文变化或关闭实例也使在途搜索失效。
  const sf = await searchFixture(Hub);
  const first = Promise.withResolvers(), second = Promise.withResolvers();
  let searchCalls = 0;
  sf.hooks.set('search', () => (++searchCalls === 1 ? first.promise : second.promise));
  const older = sf.api.fileBrowser.search('old', false, true);
  const newer = sf.api.fileBrowser.search('new', true, false);
  assert.equal(sf.calls.filter(c => c.name === 'search').length, 2);
  second.resolve(ok({ matches: [{ path: 'new.txt', type: 'file' }], incomplete: false, truncated: true }));
  const newerPage = await newer;
  assert.deepEqual(Array.from(newerPage.matches).map(n => n.path), ['new.txt']);
  assert.equal(newerPage.truncated, true);
  first.resolve(ok({ matches: [{ path: 'old.txt', type: 'file' }], incomplete: false, truncated: false }));
  assert.equal(await older, undefined, '过期搜索不得覆盖新结果');
  for (const change of ['host', 'session', 'cwd', 'dispose']) {
    const cf = fixture(Hub);
    await cf.api.openWorkspace('s');
    const deferred = Promise.withResolvers();
    cf.hooks.set('search', () => deferred.promise);
    const task = cf.api.fileBrowser.search('x', false, true);
    if (change === 'host') cf.api.bindMobileHost('another');
    if (change === 'session') cf.api.selectedSessionId = 'different';
    if (change === 'cwd') cf.raw.projections.values.workingDirectory = '/changed';
    if (change === 'dispose') cf.api.fileBrowser.dispose();
    deferred.resolve(ok({ matches: [{ path: 'x.txt', type: 'file' }], incomplete: false, truncated: false }));
    assert.equal(await task, undefined, '上下文变化后旧搜索必须丢弃 ' + change);
  }

  // 失败、缺失或畸形回包统一返回 undefined。
  const mf = await searchFixture(Hub);
  const badResults = [
    () => failure('workspace-file/search-failed'), () => ok(undefined), () => ok(null),
    () => ok({ matches: 'x', incomplete: false, truncated: false }),
    () => ok({ matches: [], incomplete: 'no', truncated: false }),
    () => ok({ matches: [], incomplete: false, truncated: 1 }),
    () => ok({ matches: [], incomplete: false }), () => ok({}),
    () => { throw new Error('boom'); }
  ];
  for (let i = 0; i < badResults.length; i++) {
    mf.hooks.set('search', badResults[i]);
    assert.equal(await mf.api.fileBrowser.search('q' + i, false, true), undefined, '畸形或失败回包必须拒绝 ' + i);
  }
  assert.equal(mf.calls.filter(c => c.name === 'search').length, badResults.length);
  assert.ok(!mf.calls.some(c => ['read', 'readAll', 'stat', 'list'].includes(c.name)));

  // 上限：512 项匹配、4096 项扫描，超限标记不完整/截断。
  const lf = await searchFixture(Hub);
  const many = Array.from({ length: 513 }, (_, i) => ({
    path: 'f' + String(i).padStart(3, '0') + '.txt', type: 'file'
  }));
  lf.hooks.set('search', () => ok({ matches: many, incomplete: false, truncated: false }));
  const capped = await lf.api.fileBrowser.search('f', false, true);
  assert.equal(capped.matches.length, 512, '最多返回 512 项');
  assert.equal(capped.truncated, true, '超过 512 项标记截断');
  assert.equal(capped.incomplete, false);
  lf.hooks.set('search', () => ok({ matches: many.slice(0, 512), incomplete: true, truncated: false }));
  const exact = await lf.api.fileBrowser.search('f', false, true);
  assert.equal(exact.matches.length, 512);
  assert.equal(exact.truncated, false);
  assert.equal(exact.incomplete, true);
  const late = Array.from({ length: 4097 }, (_, i) =>
    i === 4096 ? { path: 'late.txt', type: 'file' } : { path: '.hidden' + i, type: 'file' });
  lf.hooks.set('search', () => ok({ matches: late, incomplete: false, truncated: false }));
  const scanned = await lf.api.fileBrowser.search('late', false, true);
  assert.deepEqual(Array.from(scanned.matches), [], '超过 4096 项扫描边界后的命中不得返回');
  assert.equal(scanned.truncated, true, '超过扫描边界标记截断');

  // 搜索返回目录只给路径提示；展开目录逐层 list，不 stat 也不读取正文。
  const df = await searchFixture(Hub);
  df.hooks.set('search', () => searchReply([{ path: 'src/lib', type: 'directory' },
    { path: 'src/lib/deep.ts', type: 'file' }]));
  const dirPage = await df.api.fileBrowser.search('lib', false, true);
  assert.equal(dirPage.matches[0].kind, 'directory');
  assert.equal(dirPage.matches[0].loaded, false);
  assert.equal(dirPage.matches[0].children.length, 0);
  assert.deepEqual(df.calls.map(c => c.name), ['search'], '搜索不自动展开目录也不读正文');
  df.calls.length = 0;
  df.endpoints.length = 0;
  const listings = {
    '': [entry('src', 'directory'), entry('readme.md')],
    src: [entry('lib', 'directory'), entry('index.ts')],
    'src/lib': [entry('deep.ts')]
  };
  df.hooks.set('list', args => {
    const path = args.path === '.' ? '' : args.path;
    return ok({ path, entries: listings[path] ?? [], truncated: false });
  });
  assert.ok(await df.api.fileBrowser.locate('src/lib', true), '已返回目录可逐层定位展开');
  assert.deepEqual(df.calls.map(c => c.name), ['list', 'list', 'list'], '目录展开只列目录');
  assert.deepEqual(df.calls.map(c => c.path), ['.', 'src', 'src/lib']);
  assert.ok(!df.calls.some(c => ['stat', 'read', 'readAll'].includes(c.name)), '目录展开不得读正文');
  assert.equal(df.api.fileBrowser.focus, 'src/lib');
  assert.equal(df.api.fileBrowser.preview, undefined);
}

async function verifyDirectoryLocate(Hub) {
  const make = async (listings) => {
    const f = fixture(Hub);
    f.hooks.set('list', args => {
      const path = args.path === '.' ? '' : args.path;
      return ok({ path, entries: listings[path]?.entries ?? [], truncated: listings[path]?.truncated === true });
    });
    await f.api.openWorkspace('s');
    f.calls.length = 0;
    f.endpoints.length = 0;
    return f;
  };
  const listings = {
    '': { entries: [entry('src', 'directory'), entry('a.txt'), entry('other', 'directory'), entry('empty', 'directory')] },
    src: { entries: [entry('lib', 'directory'), entry('index.ts')] },
    'src/lib': { entries: [entry('deep.ts'), entry('nested', 'directory')] },
    'src/lib/nested': { entries: [entry('leaf.ts')] },
    other: { entries: [entry('b.txt')] },
    empty: { entries: [] }
  };
  const sf = await make(listings);
  const browser = sf.api.fileBrowser;
  assert.ok(await browser.locate('/sandbox/project/src/lib', true), '根内绝对路径目录可定位');
  assert.deepEqual(sf.calls.map(c => c.name), ['list', 'list', 'list']);
  assert.deepEqual(sf.calls.map(c => c.path), ['.', 'src', 'src/lib']);
  assert.equal(sf.calls[0].workspaceFileScopeId, 's');
  assert.equal(browser.focus, 'src/lib');
  assert.equal(browser.error, '');
  assert.equal(browser.preview, undefined);
  assert.ok(!sf.calls.some(c => ['stat', 'read', 'readAll'].includes(c.name)), '目录定位不 stat 也不读正文');
  const srcNode = Array.from(browser.nodes).find(n => n.path === 'src');
  const libNode = Array.from(srcNode.children).find(n => n.path === 'src/lib');
  const nestedNode = Array.from(libNode.children).find(n => n.path === 'src/lib/nested');
  assert.equal(srcNode.loaded, true);
  assert.equal(libNode.loaded, true);
  assert.equal(nestedNode.loaded, false);
  assert.deepEqual(Array.from(libNode.children).map(n => n.path), ['src/lib/deep.ts', 'src/lib/nested']);
  assert.ok(await browser.locate('src/lib/nested', true));
  assert.equal(browser.focus, 'src/lib/nested');
  assert.equal(Array.from(browser.nodes).find(n => n.path === 'src').children[0].children[1].loaded, true);
  assert.ok(!sf.calls.some(c => ['stat', 'read', 'readAll'].includes(c.name)));
  sf.calls.length = 0;
  assert.ok(await browser.locate('empty', true), '空目录可定位');
  assert.equal(browser.focus, 'empty');
  assert.deepEqual(Array.from(Array.from(browser.nodes).find(n => n.path === 'empty').children), []);
  assert.deepEqual(sf.calls.map(c => c.name), ['list', 'list']);
  assert.deepEqual(sf.calls.map(c => c.path), ['.', 'empty']);

  // 非法目录路径、根外与 scope 不匹配均不触发 RPC。
  const bad = await make({ '': { entries: [entry('src', 'directory')] } });
  const badBrowser = bad.api.fileBrowser;
  const invalidPaths = ['', ' ', '../x', 'a/../b', '/outside/x', '/sandbox/project-2/x', 'file:///x',
    'https://example.test/x', '%2e%2e/x', 'a%252fb', 'a\\b', '~/x', 'a\u0000b', 'a//b', 'a/./b', 'a.',
    'x'.repeat(4097)];
  for (const path of invalidPaths) {
    assert.equal(await badBrowser.locate(path, true), false, '目录定位拒绝非法路径 ' + JSON.stringify(path));
  }
  assert.equal(bad.calls.length, 0, '非法目录路径不得发出 RPC');
  assert.match(badBrowser.error, /当前会话工作区内的目录/);
  assert.equal(await bad.api.locateWorkspaceFile('src', 'other'), false, '过期会话 scope 不得定位目录');
  assert.equal(bad.calls.length, 0);

  // 同名文件/目录分布在不同父目录：只按完整路径定位，不能串位。
  const same = await make({
    '': { entries: [entry('a', 'directory'), entry('b', 'directory')] },
    a: { entries: [entry('same.txt'), entry('dup', 'directory')] },
    b: { entries: [entry('same.txt'), entry('dup', 'directory')] },
    'a/dup': { entries: [entry('only-a.txt')] },
    'b/dup': { entries: [entry('only-b.txt')] }
  });
  same.hooks.set('stat', args => ok({ absolutePath: same.host.root + '/' + args.path, version: 'v', bytes: 16 }));
  const sameBrowser = same.api.fileBrowser;
  assert.ok(await sameBrowser.locate('b/same.txt'));
  assert.equal(sameBrowser.focus, 'b/same.txt');
  assert.deepEqual(same.calls.map(c => c.name), ['stat', 'list', 'list']);
  assert.deepEqual(same.calls.map(c => c.path), ['b/same.txt', '.', 'b']);
  assert.equal(sameBrowser.preview, undefined);
  assert.deepEqual(Array.from(sameBrowser.nodes).find(n => n.path === 'a').loaded, false);
  assert.equal(Array.from(sameBrowser.nodes).find(n => n.path === 'b').loaded, true);
  same.calls.length = 0;
  assert.ok(await sameBrowser.locate('b/dup', true));
  assert.equal(sameBrowser.focus, 'b/dup');
  assert.deepEqual(same.calls.map(c => c.name), ['list', 'list', 'list']);
  assert.deepEqual(same.calls.map(c => c.path), ['.', 'b', 'b/dup']);
  const sameDup = Array.from(Array.from(sameBrowser.nodes).find(n => n.path === 'b').children)
    .find(n => n.path === 'b/dup');
  assert.deepEqual(Array.from(sameDup.children).map(n => n.path), ['b/dup/only-b.txt']);

  // 防目录伪装：文件/其他类型不能当目录，目录不能当普通文件；搜索伪目录仍须列目录复核。
  const mf = await make({
    '': { entries: [entry('src', 'directory'), entry('plain', 'file'), entry('link', 'symlink'),
      entry('other', 'other')] },
    src: { entries: [entry('index.ts')] }
  });
  const mb = mf.api.fileBrowser;
  assert.equal(await mb.locate('plain', true), false, '普通文件不能作为目录定位');
  assert.equal(await mb.locate('link', true), false, '链接不能作为目录定位');
  assert.equal(await mb.locate('plain/child', true), false, '文件路径前缀不能展开为目录');
  assert.ok(mf.calls.every(c => c.name === 'list' && c.path === '.'), '伪装目录不得继续列子目录或读取正文');
  assert.ok(!mf.calls.some(c => c.path === 'plain' || c.path === 'link'));
  mf.calls.length = 0;
  mf.hooks.set('stat', () => ok({ absolutePath: '/sandbox/project/src', version: 'v', bytes: 0 }));
  assert.equal(await mb.locate('src'), false, '目录不能伪装成普通文件定位');
  assert.deepEqual(mf.calls.map(c => c.name), ['stat', 'list'], '目录伪装文件列根后即拒绝');
  assert.deepEqual(mf.calls.map(c => c.path), ['src', '.']);
  assert.match(mb.error, /普通文件/);
  mf.calls.length = 0;
  mf.hooks.delete('stat');
  mf.hooks.set('search', () => searchReply([{ path: 'plain', type: 'directory' }]));
  const fake = await mb.search('plain', false, true);
  assert.equal(fake.matches[0].kind, 'directory');
  mf.calls.length = 0;
  assert.equal(await mb.locate(fake.matches[0].path, true), false, '搜索伪目录必须复核文件类型');
  assert.ok(mf.calls.every(c => c.name === 'list' && c.path === '.'));

  // 列表截断：目标缺失时说明截断，不设置焦点、不读取。
  const tf = fixture(Hub);
  tf.hooks.set('list', args => {
    const path = args.path === '.' ? '' : args.path;
    return ok({ path, entries: [entry('src', 'directory')], truncated: true });
  });
  await tf.api.openWorkspace('s');
  tf.calls.length = 0;
  assert.equal(await tf.api.fileBrowser.locate('missing', true), false);
  assert.match(tf.api.fileBrowser.error, /目录列表已截断/);
  assert.equal(tf.api.fileBrowser.focus, '');
  assert.deepEqual(tf.calls.map(c => c.name), ['list']);
  assert.equal(tf.api.fileBrowser.preview, undefined);

  // 过期目录定位：新的定位递增序列后，旧回包不得写入目录树或焦点。
  const df = fixture(Hub);
  const pending = Promise.withResolvers();
  df.hooks.set('list', args => {
    const path = args.path === '.' ? '' : args.path;
    if (path === '') return ok({ path: '', entries: [entry('src', 'directory'), entry('a.txt')], truncated: false });
    if (path === 'src') return pending.promise;
    return ok({ path, entries: [], truncated: false });
  });
  df.hooks.set('stat', args => ok({ absolutePath: df.host.root + '/' + args.path, version: 'v', bytes: 1 }));
  await df.api.openWorkspace('s');
  df.calls.length = 0;
  df.endpoints.length = 0;
  const staleTask = df.api.fileBrowser.locate('src', true);
  await tick();
  assert.deepEqual(df.calls.map(c => c.name), ['list', 'list']);
  assert.ok(await df.api.fileBrowser.locate('a.txt'));
  assert.equal(df.api.fileBrowser.focus, 'a.txt');
  const settled = df.calls.length;
  pending.resolve(ok({ path: 'src', entries: [entry('late.ts')], truncated: false }));
  assert.equal(await staleTask, false, '过期目录定位不得生效');
  assert.equal(df.api.fileBrowser.focus, 'a.txt');
  assert.equal(df.api.fileBrowser.preview, undefined);
  assert.equal(Array.from(df.api.fileBrowser.nodes).find(n => n.path === 'src').loaded, false);
  assert.equal(df.calls.length, settled);
  assert.ok(!df.calls.some(c => ['read', 'readAll'].includes(c.name)));

  // 根列表过期：新定位已完成后旧根回包不得继续目录展开或覆盖焦点。
  const rs = fixture(Hub);
  rs.hooks.set('list', args => {
    const path = args.path === '.' ? '' : args.path;
    return ok({ path, entries: path === '' ? [entry('src', 'directory'), entry('a.txt')] : [], truncated: false });
  });
  rs.hooks.set('stat', args => ok({ absolutePath: rs.host.root + '/' + args.path, version: 'v', bytes: 1 }));
  await rs.api.openWorkspace('s');
  rs.calls.length = 0;
  rs.endpoints.length = 0;
  const rootDeferred = Promise.withResolvers();
  let firstRoot = true;
  rs.hooks.set('list', args => {
    const path = args.path === '.' ? '' : args.path;
    if (path === '') {
      if (firstRoot) { firstRoot = false; return rootDeferred.promise; }
      return ok({ path: '', entries: [entry('src', 'directory'), entry('a.txt')], truncated: false });
    }
    return ok({ path, entries: [], truncated: false });
  });
  const pendingDir = rs.api.fileBrowser.locate('src', true);
  await tick();
  assert.equal(rs.calls.filter(c => c.name === 'list').length, 1);
  assert.ok(await rs.api.fileBrowser.locate('a.txt'));
  const settledRoot = rs.calls.length;
  rootDeferred.resolve(ok({ path: '', entries: [entry('src', 'directory'), entry('a.txt')], truncated: false }));
  assert.equal(await pendingDir, false, '过期根列表回包不得定位目录');
  assert.equal(rs.api.fileBrowser.focus, 'a.txt');
  assert.equal(rs.calls.length, settledRoot, '过期目录定位不得继续列子目录');
}

async function verifyHubSearchOpen(Hub) {
  const opened = async (extra = {}) => {
    const f = fixture(Hub);
    Object.assign(f.api, extra);
    await f.api.openWorkspace('s');
    f.calls.length = 0;
    f.endpoints.length = 0;
    return f;
  };
  const match = (path, kind = 'file') => ({
    name: path.slice(path.lastIndexOf('/') + 1), path, kind, size: 0, modifiedAt: 0,
    loaded: false, children: [], deliverable: false
  });
  const entries = () => [entry('a.txt'), entry('b.txt'), entry('src', 'directory')];

  // 搜索：成功路径复用浏览器请求形状，不额外列目录或读取正文。
  const basic = await opened();
  basic.hooks.set('search', () => searchReply([
    { path: 'src/index.ts', type: 'file' }, { path: 'src', type: 'directory' },
    { path: 'a.txt', type: 'file' }, { path: 'src/index.ts', type: 'file' }
  ], false, true));
  const page = await basic.api.searchWorkspaceFiles('  index  ', false, true);
  assert.ok(page, 'Hub 搜索应返回结果页');
  assert.equal(basic.endpoints.at(-1), 'workspaceFiles/search');
  assert.deepEqual(basic.calls, [{
    name: 'search', workspaceFileScopeId: 's',
    request: { query: 'index', excludedPaths: SEARCH_EXCLUDED, includeHidden: false, respectGitignore: true }
  }], 'Hub 搜索请求必须带 scope、裁剪查询与默认排除项');
  assert.equal(page.incomplete, false);
  assert.equal(page.truncated, true);
  assert.deepEqual(Array.from(page.matches).map(n => n.kind + ':' + n.path),
    ['file:src/index.ts', 'directory:src', 'file:a.txt'], '结果保留目录与文件类型并去重');
  assert.ok(!basic.calls.some(c => ['list', 'stat', 'read', 'readAll'].includes(c.name)),
    'Hub 搜索不得额外列目录或读取正文');
  basic.calls.length = 0;
  for (const query of ['', '   ', 'a\u0000b', 'x'.repeat(4097)]) {
    assert.equal(await basic.api.searchWorkspaceFiles(query, false, true), undefined, '无效查询不得返回结果');
  }
  assert.equal(basic.calls.length, 0, '无效查询不得发出搜索 RPC');
  basic.hooks.set('search', () => ok({ matches: [], incomplete: true, truncated: false }));
  const empty = await basic.api.searchWorkspaceFiles('none', true, false);
  assert.deepEqual(Array.from(empty.matches), []);
  assert.equal(empty.incomplete, true);
  assert.equal(empty.truncated, false);
  assert.equal(basic.calls.at(-1).request.includeHidden, true);
  assert.equal(basic.calls.at(-1).request.respectGitignore, false);

  // 第四参：缺省默认、自定义原样传递、显式空数组不排除，且拷贝后传递。
  const excludedHub = await opened();
  excludedHub.hooks.set('search', () => ok({ matches: [], incomplete: false, truncated: false }));
  const hubExclusions = ['团队/报告 草稿', 'build'];
  await excludedHub.api.searchWorkspaceFiles('x', false, true, hubExclusions);
  assert.deepEqual(excludedHub.calls.at(-1).request.excludedPaths, hubExclusions, 'Hub 必须传递自定义排除项');
  await excludedHub.api.searchWorkspaceFiles('x', false, true, []);
  assert.deepEqual(excludedHub.calls.at(-1).request.excludedPaths, [], 'Hub 显式空数组不排除');
  await excludedHub.api.searchWorkspaceFiles('x', false, true);
  assert.deepEqual(excludedHub.calls.at(-1).request.excludedPaths, SEARCH_EXCLUDED, 'Hub 缺省仍发送19条默认排除项');
  const copyHub = await opened();
  let hubReceived;
  copyHub.api.fileBrowser.search = (query, includeHidden, respectGitignore, excludedPaths) => {
    hubReceived = excludedPaths;
    return Promise.resolve(undefined);
  };
  const hubMutable = ['build'];
  const hubCopyTask = copyHub.api.searchWorkspaceFiles('x', false, true, hubMutable);
  hubMutable.push('late');
  await hubCopyTask;
  assert.deepEqual(Array.from(hubReceived), ['build'], 'Hub 必须在传递前拷贝排除项');
  await copyHub.api.searchWorkspaceFiles('x', false, true);
  assert.equal(hubReceived, undefined, 'Hub 缺省不得伪造排除项参数');

  // 搜索前置校验：未打开、非手机、会话不匹配、预览打开、实例失效、换主机都不得发 RPC。
  const noBrowser = fixture(Hub);
  assert.equal(await noBrowser.api.searchWorkspaceFiles('a', false, true), undefined, '未打开工作区不得搜索');
  assert.equal(noBrowser.calls.length, 0);
  const notMobile = await opened();
  notMobile.api.mobileAttachmentScoped = false;
  assert.equal(await notMobile.api.searchWorkspaceFiles('a', false, true), undefined, '非手机工作区不得搜索');
  assert.equal(notMobile.calls.length, 0);
  const otherSession = await opened();
  otherSession.api.selectedSessionId = 'other';
  assert.equal(await otherSession.api.searchWorkspaceFiles('a', false, true), undefined, '会话不匹配不得搜索');
  assert.equal(otherSession.calls.length, 0);
  const previewed = await opened();
  previewed.hooks.set('search', () => searchReply([{ path: 'a.txt', type: 'file' }]));
  await previewed.api.openFile('a.txt', 'a.txt');
  assert.ok(previewed.api.fileBrowser.preview);
  previewed.calls.length = 0;
  assert.equal(await previewed.api.searchWorkspaceFiles('a.txt', false, true), undefined, '预览打开时不得搜索');
  assert.equal(previewed.calls.length, 0);
  previewed.api.closeFilePreview();
  const reopened = await previewed.api.searchWorkspaceFiles('a.txt', false, true);
  assert.ok(reopened, '关闭预览后可继续搜索');
  assert.deepEqual(Array.from(reopened.matches).map(n => n.path), ['a.txt']);
  const disposedBrowser = await opened();
  disposedBrowser.api.fileBrowser.dispose();
  assert.equal(await disposedBrowser.api.searchWorkspaceFiles('a', false, true), undefined, '关闭实例不得搜索');
  assert.equal(disposedBrowser.calls.length, 0);
  const movedRoot = await opened();
  movedRoot.raw.projections.values.workingDirectory = '/changed';
  assert.equal(await movedRoot.api.searchWorkspaceFiles('a', false, true), undefined, '工作区变化不得搜索');
  assert.equal(movedRoot.calls.length, 0);
  const hostSwitched = await opened();
  hostSwitched.api.bindMobileHost('another');
  assert.equal(await hostSwitched.api.searchWorkspaceFiles('a', false, true), undefined, '换主机不得搜索');
  assert.equal(hostSwitched.calls.length, 0);

  // 搜索在途期间：换主机、换会话、工作区变化、开预览、换连接、重开工作区或关闭实例都必须丢弃结果。
  for (const change of ['host', 'session', 'cwd', 'preview', 'epoch', 'replace', 'dispose']) {
    const f = await opened();
    const deferred = Promise.withResolvers();
    f.hooks.set('search', () => deferred.promise);
    const task = f.api.searchWorkspaceFiles('x', false, true);
    await tick();
    assert.equal(f.calls.filter(c => c.name === 'search').length, 1);
    if (change === 'host') f.api.bindMobileHost('another');
    if (change === 'session') f.api.selectedSessionId = 'different';
    if (change === 'cwd') f.raw.projections.values.workingDirectory = '/changed';
    if (change === 'preview') await f.api.openFile('b.txt', 'b.txt');
    if (change === 'epoch') f.api.connectionEpoch++;
    if (change === 'replace') await f.api.openWorkspace('s');
    if (change === 'dispose') f.api.fileBrowser.dispose();
    deferred.resolve(searchReply([{ path: 'late.txt', type: 'file' }]));
    assert.equal(await task, undefined, '搜索期间上下文变化必须丢弃结果 ' + change);
  }
  const inFlight = await opened();
  const pendingSearch = Promise.withResolvers();
  inFlight.hooks.set('search', () => pendingSearch.promise);
  const liveTask = inFlight.api.searchWorkspaceFiles('x', false, true);
  await tick();
  pendingSearch.resolve(searchReply([{ path: 'x.txt', type: 'file' }], true, false));
  const arrived = await liveTask;
  assert.ok(arrived, '上下文未变化时在途搜索应返回结果');
  assert.equal(arrived.incomplete, true);
  assert.deepEqual(Array.from(arrived.matches).map(n => n.path), ['x.txt']);
  inFlight.hooks.set('search', () => failure('workspace-file/search-failed'));
  assert.equal(await inFlight.api.searchWorkspaceFiles('x', false, true), undefined, '失败回包不得返回结果');

  // 点选文件：必须先 stat 与逐层 list 复核，再打开预览。
  const fileCase = await opened();
  assert.equal(await fileCase.api.openWorkspaceMatch(match('src/index.ts'), () => true), true);
  assert.equal(fileCase.api.fileBrowser.focus, 'src/index.ts');
  const filePreview = fileCase.api.fileBrowser.preview;
  assert.ok(filePreview, '文件点选成功应打开预览');
  assert.equal(filePreview.path, 'src/index.ts');
  assert.equal(filePreview.name, 'index.ts');
  assert.equal(filePreview.startLine, 1);
  assert.equal(filePreview.text.split('\n')[0], 'text-1');
  assert.deepEqual(fileCase.calls.map(c => c.name), ['stat', 'list', 'list', 'stat', 'read'],
    '文件点选须核实身份与目录后再读取正文');
  assert.deepEqual(fileCase.calls.map(c => c.path), ['src/index.ts', '.', 'src', 'src/index.ts', 'src/index.ts']);
  assert.ok(fileCase.calls.every(c => c.workspaceFileScopeId === 's'));

  // 点选目录：只逐层列目录，不 stat、不读正文、不打开预览。
  const dirCase = await opened();
  assert.equal(await dirCase.api.openWorkspaceMatch(match('src', 'directory'), () => true), true);
  assert.equal(dirCase.api.fileBrowser.focus, 'src');
  assert.equal(dirCase.api.fileBrowser.preview, undefined);
  assert.deepEqual(dirCase.calls.map(c => c.name), ['list', 'list'], '目录点选只列目录');
  assert.deepEqual(dirCase.calls.map(c => c.path), ['.', 'src']);
  const srcNode = Array.from(dirCase.api.fileBrowser.nodes).find(n => n.path === 'src');
  assert.equal(srcNode.loaded, true);
  assert.deepEqual(Array.from(srcNode.children).map(n => n.path), ['src/index.ts']);

  // 搜索返回的节点可直接点选：目录收起结果，文件进入预览。
  const fromSearch = await opened();
  fromSearch.hooks.set('search', () => searchReply([
    { path: 'src/index.ts', type: 'file' }, { path: 'src', type: 'directory' }
  ]));
  const found = await fromSearch.api.searchWorkspaceFiles('src', false, true);
  fromSearch.calls.length = 0;
  assert.equal(await fromSearch.api.openWorkspaceMatch(found.matches[1], () => true), true);
  assert.equal(fromSearch.api.fileBrowser.focus, 'src');
  assert.equal(fromSearch.api.fileBrowser.preview, undefined);
  assert.deepEqual(fromSearch.calls.map(c => c.name), ['list', 'list']);
  fromSearch.calls.length = 0;
  assert.equal(await fromSearch.api.openWorkspaceMatch(found.matches[0], () => true), true);
  assert.equal(fromSearch.api.fileBrowser.preview.path, 'src/index.ts');
  assert.equal(fromSearch.api.fileBrowser.focus, 'src/index.ts');

  // 点选前置校验：未打开、非手机、活跃校验失败、已有预览、实例失效、换会话/工作区或加载中均不得发 RPC。
  const noBrowserMatch = fixture(Hub);
  assert.equal(await noBrowserMatch.api.openWorkspaceMatch(match('a.txt'), () => true), false, '未打开工作区不得点选');
  assert.equal(noBrowserMatch.calls.length, 0);
  const notMobileMatch = await opened();
  notMobileMatch.api.mobileAttachmentScoped = false;
  assert.equal(await notMobileMatch.api.openWorkspaceMatch(match('a.txt'), () => true), false, '非手机工作区不得点选');
  assert.equal(notMobileMatch.calls.length, 0);
  const guarded = await opened();
  assert.equal(await guarded.api.openWorkspaceMatch(match('a.txt'), () => false), false, '活跃校验失败不得点选');
  assert.equal(guarded.calls.length, 0);
  await guarded.api.openFile('a.txt', 'a.txt');
  guarded.calls.length = 0;
  assert.equal(await guarded.api.openWorkspaceMatch(match('b.txt'), () => true), false, '预览打开时不得点选匹配');
  assert.equal(guarded.calls.length, 0);
  const staleMatch = await opened();
  staleMatch.api.fileBrowser.dispose();
  assert.equal(await staleMatch.api.openWorkspaceMatch(match('a.txt'), () => true), false, '关闭实例不得点选');
  assert.equal(staleMatch.calls.length, 0);
  const otherMatch = await opened();
  otherMatch.api.selectedSessionId = 'other';
  assert.equal(await otherMatch.api.openWorkspaceMatch(match('a.txt'), () => true), false, '会话不匹配不得点选');
  assert.equal(otherMatch.calls.length, 0);
  const movedMatch = await opened();
  movedMatch.raw.projections.values.workingDirectory = '/changed';
  assert.equal(await movedMatch.api.openWorkspaceMatch(match('a.txt'), () => true), false, '工作区变化不得点选');
  assert.equal(movedMatch.calls.length, 0);
  const busy = await opened();
  const listingDeferred = Promise.withResolvers();
  busy.hooks.set('list', () => listingDeferred.promise);
  const refreshing = busy.api.refreshWorkspaceFiles();
  await tick();
  assert.equal(busy.api.fileBrowser.loading(), true);
  busy.calls.length = 0;
  const blocked = busy.api.openWorkspaceMatch(match('a.txt'), () => true);
  await tick();
  assert.equal(busy.calls.length, 0, '加载中不得发出额外 RPC');
  listingDeferred.resolve(ok({ path: '', entries: entries(), truncated: false }));
  await refreshing;
  busy.hooks.delete('list');
  assert.equal(await blocked, false, '加载中不得点选');
  busy.calls.length = 0;
  assert.equal(await busy.api.openWorkspaceMatch(match('a.txt'), () => true), true, '刷新完成后可点选');

  // 伪造路径、名称与类型：无需也无法发起 RPC。
  const forged = await opened();
  const forgedNodes = [
    { name: 'escape.txt', path: '../escape.txt', kind: 'file' },
    { name: 'hosts', path: '/etc/hosts', kind: 'file' },
    { name: 'a.txt', path: '/sandbox/project/a.txt', kind: 'file' },
    { name: 'win.ini', path: 'C:/Windows/win.ini', kind: 'file' },
    { name: 'a\\b.txt', path: 'a\\b.txt', kind: 'file' },
    { name: 'b.txt', path: 'a/../b.txt', kind: 'file' },
    { name: 'b.txt', path: 'a//b.txt', kind: 'file' },
    { name: 'b.txt', path: 'a/./b.txt', kind: 'file' },
    { name: 'a\u0000b', path: 'a\u0000b', kind: 'file' },
    { name: 'a\u202eb', path: 'a\u202eb', kind: 'file' },
    { name: 'a.txt', path: 'a.txt/', kind: 'file' },
    { name: 'a.txt', path: ' a.txt', kind: 'file' },
    { name: 'secret', path: '~/secret', kind: 'file' },
    { name: 'x'.repeat(4097), path: 'x'.repeat(4097), kind: 'file' },
    { name: 'evil.ts', path: 'src/index.ts', kind: 'file' },
    { name: 'src/index.ts', path: 'src/index.ts', kind: 'file' },
    { name: 'index.ts', path: 'src/index.ts', kind: 'symlink' },
    { name: 'index.ts', path: 'src/index.ts', kind: 'other' },
    { name: 'index.ts', path: 'src/index.ts', kind: undefined },
    { path: 'a.txt', kind: 'file' },
    { name: '', path: '', kind: 'file' },
    { name: '', path: 'src/', kind: 'directory' }
  ];
  for (const node of forgedNodes) {
    const before = forged.calls.length;
    assert.equal(await forged.api.openWorkspaceMatch(node, () => true), false,
      '拒绝伪造匹配 ' + JSON.stringify(node));
    assert.equal(forged.calls.length, before, '伪造匹配不得发出 RPC');
  }

  // 列表复核：不存在、同名不同路径、类型伪装与根外身份均在读取前拒绝。
  const ghost = await opened();
  assert.equal(await ghost.api.openWorkspaceMatch({ name: 'ghost.txt', path: 'ghost.txt', kind: 'file' }, () => true),
    false, '列表不存在的文件不得点选');
  assert.deepEqual(ghost.calls.map(c => c.name), ['stat', 'list']);
  assert.equal(ghost.api.fileBrowser.preview, undefined);
  assert.match(ghost.api.fileBrowser.error, /普通文件/);
  ghost.calls.length = 0;
  assert.equal(await ghost.api.openWorkspaceMatch({ name: 'ghost.ts', path: 'src/ghost.ts', kind: 'file' }, () => true),
    false, '深层不存在文件不得点选');
  assert.deepEqual(ghost.calls.map(c => c.name), ['stat', 'list', 'list']);
  ghost.calls.length = 0;
  assert.equal(await ghost.api.openWorkspaceMatch({ name: 'index.ts', path: 'index.ts', kind: 'file' }, () => true),
    false, '同名文件必须按完整路径核对');
  assert.deepEqual(ghost.calls.map(c => c.name), ['stat', 'list']);
  ghost.calls.length = 0;
  const disguised = await opened();
  assert.equal(await disguised.api.openWorkspaceMatch({ name: 'src', path: 'src', kind: 'file' }, () => true),
    false, '目录不得伪装成文件点选');
  assert.deepEqual(disguised.calls.map(c => c.name), ['stat', 'list']);
  assert.deepEqual(disguised.calls.map(c => c.path), ['src', '.']);
  assert.equal(disguised.api.fileBrowser.preview, undefined);
  assert.match(disguised.api.fileBrowser.error, /普通文件/);
  disguised.calls.length = 0;
  assert.equal(await disguised.api.openWorkspaceMatch({ name: 'a.txt', path: 'a.txt', kind: 'directory' }, () => true),
    false, '文件不得伪装成目录点选');
  assert.deepEqual(disguised.calls.map(c => c.name), ['list']);
  assert.deepEqual(disguised.calls.map(c => c.path), ['.']);
  assert.equal(disguised.api.fileBrowser.preview, undefined);
  disguised.calls.length = 0;
  assert.equal(await disguised.api.openWorkspaceMatch({ name: 'link', path: 'link', kind: 'directory' }, () => true),
    false, '链接不得作为目录点选');
  assert.deepEqual(disguised.calls.map(c => c.name), ['list']);
  disguised.calls.length = 0;
  assert.equal(await disguised.api.openWorkspaceMatch({ name: 'link', path: 'link', kind: 'file' }, () => true),
    false, '链接不得作为文件点选');
  assert.deepEqual(disguised.calls.map(c => c.name), ['stat', 'list']);
  assert.ok(!disguised.calls.some(c => c.name === 'read' || c.name === 'readAll'));
  const outside = await opened();
  outside.hooks.set('stat', () => ok({ absolutePath: '/outside/a.txt', version: 'v', bytes: 1 }));
  assert.equal(await outside.api.openWorkspaceMatch(match('a.txt'), () => true), false, '根外身份必须拒绝');
  assert.deepEqual(outside.calls.map(c => c.name), ['stat']);
  assert.equal(outside.api.fileBrowser.preview, undefined);

  // 定位成功但未设置焦点或出现预览，不得视为点选成功。
  const focusless = await opened();
  focusless.api.fileBrowser.locate = async () => true;
  assert.equal(await focusless.api.openWorkspaceMatch(match('src', 'directory'), () => true), false,
    '定位未设置焦点不得视为成功');
  assert.equal(focusless.calls.length, 0);
  const previewAfter = await opened();
  const previewBrowser = previewAfter.api.fileBrowser;
  const originalLocate = previewBrowser.locate;
  previewBrowser.locate = async (path, directory) => {
    const located = await originalLocate.call(previewBrowser, path, directory);
    previewBrowser.preview = { path: 'a.txt', name: 'a.txt', kind: 'text', text: '', language: '',
      note: '', truncated: false };
    return located;
  };
  assert.equal(await previewAfter.api.openWorkspaceMatch(match('src', 'directory'), () => true), false,
    '定位后出现预览不得视为点选成功');
  assert.deepEqual(previewAfter.calls.map(c => c.name), ['list', 'list']);

  // 文件点选在途变化：换主机、换会话、工作区变化、换连接、关闭实例、重开工作区、出预览或活跃失效都失败。
  for (const change of ['host', 'session', 'cwd', 'epoch', 'dispose', 'replace', 'preview', 'active']) {
    const f = await opened();
    const pendingList = Promise.withResolvers();
    f.hooks.set('list', args => {
      const path = args.path === '.' ? '' : args.path;
      if (path === '') return ok({ path: '', entries: entries(), truncated: false });
      if (path === 'src') return pendingList.promise;
      return ok({ path, entries: [], truncated: false });
    });
    let live = true;
    const task = f.api.openWorkspaceMatch(match('src/index.ts'), () => live);
    await tick();
    assert.deepEqual(f.calls.map(c => c.name), ['stat', 'list', 'list']);
    if (change === 'host') f.api.bindMobileHost('another');
    if (change === 'session') f.api.selectedSessionId = 'different';
    if (change === 'cwd') f.raw.projections.values.workingDirectory = '/changed';
    if (change === 'epoch') f.api.connectionEpoch++;
    if (change === 'dispose') f.api.fileBrowser.dispose();
    if (change === 'replace') await f.api.openWorkspace('s');
    if (change === 'preview') {
      f.api.fileBrowser.preview = { path: 'a.txt', name: 'a.txt', kind: 'text', text: '', language: '',
        note: '', truncated: false };
    }
    if (change === 'active') live = false;
    pendingList.resolve(ok({ path: 'src', entries: [entry('index.ts')], truncated: false }));
    assert.equal(await task, false, '点选期间上下文变化必须失败 ' + change);
    assert.ok(!f.calls.some(c => c.name === 'read' || c.name === 'readAll'),
      '失效点选不得读取正文 ' + change);
  }

  // 目录点选在途变化同样失败，且不得留下成功焦点。
  for (const change of ['host', 'session', 'cwd', 'active']) {
    const f = await opened();
    const pendingList = Promise.withResolvers();
    f.hooks.set('list', args => {
      const path = args.path === '.' ? '' : args.path;
      if (path === '') return ok({ path: '', entries: entries(), truncated: false });
      return pendingList.promise;
    });
    let live = true;
    const task = f.api.openWorkspaceMatch(match('src', 'directory'), () => live);
    await tick();
    assert.deepEqual(f.calls.map(c => c.name), ['list', 'list']);
    if (change === 'host') f.api.bindMobileHost('another');
    if (change === 'session') f.api.selectedSessionId = 'different';
    if (change === 'cwd') f.raw.projections.values.workingDirectory = '/changed';
    if (change === 'active') live = false;
    pendingList.resolve(ok({ path: 'src', entries: [entry('index.ts')], truncated: false }));
    assert.equal(await task, false, '目录点选期间上下文变化必须失败 ' + change);
    assert.ok(!f.calls.some(c => ['stat', 'read', 'readAll'].includes(c.name)));
    if (change !== 'active' && f.api.fileBrowser) {
      assert.notEqual(f.api.fileBrowser.focus, 'src', '失效目录点选不得设置成功焦点 ' + change);
    }
  }

  // 文件打开阶段活跃校验失效：即使已取得预览也不得报告成功。
  const lateActive = await opened();
  let live = true;
  let statCalls = 0;
  const secondStat = Promise.withResolvers();
  const normalStat = args => ok({ absolutePath: lateActive.host.root + '/' + args.path,
    version: lateActive.host.version, bytes: 4800 });
  lateActive.hooks.set('stat', args => {
    statCalls++;
    return statCalls === 2 ? secondStat.promise : normalStat(args);
  });
  const opening = lateActive.api.openWorkspaceMatch(match('src/index.ts'), () => live);
  await tick();
  assert.equal(statCalls, 2, '定位与打开前各自核实身份');
  live = false;
  secondStat.resolve(normalStat({ path: 'src/index.ts' }));
  assert.equal(await opening, false, '打开期间活跃校验失败不得视为成功');
}

async function verifyWatches(impl, hubImpl, aliasImpl) {
  const timers = new Map();
  let serial = 0;
  const { Hub } = compile(impl, hubImpl, aliasImpl, {
    setTimeout(fn, ms) { timers.set(++serial, {fn, ms}); return serial; },
    clearTimeout(id) { timers.delete(id); }
  });
  const {api, calls, watches} = fixture(Hub);
  const fire = () => {
    assert.equal(timers.size, 1);
    const [id, item] = [...timers][0];
    timers.delete(id);
    item.fn();
    return item.ms;
  };
  await api.openWorkspace('s');
  const first = watches[0].sink;
  first.onItem({kind:'ready'});
  first.onError('carrier/closed','');
  first.onEnd();
  assert.equal(fire(),750);
  assert.equal(watches.length,2);
  first.onItem({kind:'change'});
  assert.equal(calls.length,1);
  const resumed = watches[1].sink;
  resumed.onItem({kind:'ready'});
  resumed.onItem({kind:'ready'});
  await tick();
  assert.equal(calls.length,2,'relist exactly once after a gap');
  await api.toggleDirectory('src');
  const child = watches[2];
  assert.equal(child.args.path,'src');
  child.sink.onItem({kind:'ready'});
  await tick();
  const before = calls.length;
  child.sink.onItem({kind:'change'});
  await tick();
  assert.equal(calls.length,before+2);
  await api.toggleDirectory('src');
  assert.ok(child.stopped);
  child.sink.onEnd();
  assert.equal(timers.size,0);
  resumed.onEnd();
  const stale = [...timers.values()][0];
  api.closeFilePreview(true);
  assert.equal(timers.size,0);
  stale.fn();
  assert.equal(watches.length,3,'late retry cannot resurrect a closed browser');
  const f=fixture(Hub);
  let attempts=0, released=0;
  f.host.openStream=(_name,_args,sink)=>{
    attempts++;
    sink.onError('carrier/closed','');
    return () => { released++; };
  };
  await f.api.openWorkspace('s');
  assert.deepEqual([fire(),fire(),fire(),fire()],[750,1500,3000,6000]);
  assert.equal(attempts,5);
  assert.equal(released,5);
  assert.equal(timers.size,0);
  f.host.openStream=(_name,_args,sink)=>{sink.onError('workspace-file/watch-unsupported','');return ()=>{};};
  await f.api.refreshWorkspaceFiles();
  assert.equal(timers.size,0,'no automatic retry on unsupported hosts');
  const long = fixture(Hub);
  await long.api.openWorkspace('s');
  await long.api.toggleDirectory('src');
  const original = long.api.fileBrowser;
  await long.api.openFile('a.txt','a.txt');
  const preview = original.preview;
  const liveOpen = long.host.openStream;
  long.host.openStream = () => undefined;
  long.watches[0].sink.onEnd();
  for (let attempt=0; attempt<4; attempt++) fire();
  assert.equal(timers.size,0);
  long.host.openStream = liveOpen;
  const beforeReturn = long.calls.length;
  original.resumeDirectoryWatches();
  await tick();
  assert.deepEqual(long.watches.slice(-2).map(w=>w.args.path),['.','src']);
  assert.equal(long.calls.length,beforeReturn+2);
  assert.equal(original.preview,preview);
  assert.ok(original.nodes[2].loaded);
  assert.ok(long.watches[1].stopped);
  long.watches[1].sink.onEnd();
  assert.equal(timers.size,0);
  long.api.closeFilePreview(true);
  original.resumeDirectoryWatches();
  assert.equal(long.calls.length,beforeReturn+2);
  const cold = fixture(Hub);
  const open = cold.host.openStream;
  cold.host.openStream = () => undefined;
  await cold.api.openWorkspace('s');
  cold.host.openStream = open;
  assert.equal(fire(),750);
  assert.equal(cold.watches.length,1);
  cold.api.closeFilePreview(true);
  assert.ok(cold.watches[0].stopped);
}

// F09：Windows 路径语义对照 WebUI sidebar-files 的 windowsRoot / relativePathUnder / locateFile
// 以及 workspace-path 的 relativePathUnder、caselessRoot。只在确认宿主语义的范围内放宽根前缀与名称大小写；
// 越界、上跳、盘符前缀混淆、点段与规范化根要求都不放宽。
async function verifyWindowsPaths(Hub, windowsWorkspaceRoot, workspacePathUnder, workspaceMentionExists, workspaceRoot) {
  assert.equal(windowsWorkspaceRoot('D:\\Work'), true);
  assert.equal(windowsWorkspaceRoot('d:/Work'), true);
  assert.equal(windowsWorkspaceRoot('//server/share'), true);
  assert.equal(windowsWorkspaceRoot('\\\\server\\share'), true);
  assert.equal(windowsWorkspaceRoot('/sandbox'), false);
  assert.equal(windowsWorkspaceRoot('Docs/a'), false);
  const winRoot = 'D:\\Work\\项目 App';
  assert.equal(workspacePathUnder(winRoot, 'D:/Work/项目 App/文档/readme.md'), '文档/readme.md');
  assert.equal(workspacePathUnder(winRoot, 'd:/work/项目 app/文档/readme.md'), '文档/readme.md', '盘符和根目录名大小写不影响 Windows 根前缀');
  assert.equal(workspacePathUnder('d:/WORK/项目 App', 'D:/work/项目 App/文档/readme.md'), '文档/readme.md');
  assert.equal(workspacePathUnder(winRoot, 'D:/Work/项目 App'), undefined, '与 Web relativePathUnder 一致：根自身不带尾部斜杠时不算子路径');
  assert.equal(workspacePathUnder(winRoot, 'd:/work/项目 app/'), '', '根加尾部分隔符时子路径为空');
  for (const outside of ['D:/Work/项目 App2/a', 'D:/Work/其他目录/a', 'E:/Work/项目 App/a', '/Work/项目 App/a',
    'D:/Work/项目 App.md', 'docs/readme.md']) {
    assert.equal(workspacePathUnder(winRoot, outside), undefined, '根外路径不得视为工作区子路径：' + outside);
  }
  assert.equal(workspacePathUnder(winRoot, 'D:/Work/项目 App/../secret'), '../secret',
    '点段原样返回，交由 safeRelative 拒绝，不在这里解析');
  assert.equal(workspacePathUnder('/sandbox/project', '/sandbox/project/Docs/Guide.md'), 'Docs/Guide.md');
  assert.equal(workspacePathUnder('/sandbox/project', '/Sandbox/project/Docs/Guide.md'), undefined, 'POSIX 根必须大小写精确');
  assert.equal(workspacePathUnder('/sandbox/project', '/sandbox/project-2/a'), undefined);
  assert.equal(workspacePathUnder('', '/a'), undefined);
  assert.equal(workspaceRoot('D:\\Work\\项目 App\\'), 'D:/Work/项目 App');
  assert.equal(workspaceRoot('\\\\server\\share'), '', 'UNC 根保持保守拒绝');

  const f = fixture(Hub);
  const root = 'd:/Temp/项目 目录';
  f.api.sessions[0].raw.projections.values.workingDirectory = root;
  const files = {
    'Docs/Guide.md': { text: 'hello', abs: 'D:\\Temp\\项目 目录\\Docs\\Guide.md' },
    'Docs/readme.md': { text: 'doc readme', abs: 'D:\\Temp\\项目 目录\\Docs\\readme.md' },
    'readme.md': { text: 'root readme', abs: 'D:\\Temp\\项目 目录\\readme.md' },
    '同 名.txt': { text: 'cn', abs: 'D:\\Temp\\项目 目录\\同 名.txt' }
  };
  const entries = {
    '': [entry('Docs', 'directory'), entry('readme.md'), entry('同 名.txt')],
    Docs: [entry('Guide.md'), entry('readme.md')]
  };
  f.hooks.set('list', args => {
    const path = args.path === '.' ? '' : args.path;
    return ok({ path, entries: entries[path] ?? [], truncated: false });
  });
  const lookup = path => {
    const key = Object.keys(files).find(name => name.toLowerCase() === path.toLowerCase());
    return key === undefined ? undefined : files[key];
  };
  f.hooks.set('stat', args => {
    const outside = {
      'secret.txt': 'D:\\Temp\\项目 目录-备份\\secret.txt',
      'other-drive.txt': 'E:\\Temp\\项目 目录\\other-drive.txt',
      'dotdot.txt': 'D:\\Temp\\项目 目录\\..\\dotdot.txt',
      'secret-link.txt': 'C:\\Windows\\secret-link.txt'
    }[args.path];
    if (outside) return ok({ version: 'v1', absolutePath: outside, bytes: 3 });
    const file = lookup(args.path);
    return file ? ok({ version: 'v1', absolutePath: file.abs, bytes: Buffer.byteLength(file.text) })
      : failure('workspace-file/not-found');
  });
  f.hooks.set('read', args => {
    const file = lookup(args.path);
    const lines = file ? file.text.split('\n') : [];
    const chunk = lines.slice(args.range.offset - 1, args.range.offset - 1 + args.range.limit);
    return ok({ version: 'v1', absolutePath: file.abs, bytes: Buffer.byteLength(file.text),
      text: chunk.join('\n'), offset: args.range.offset, lines: chunk.length, eof: true });
  });
  await f.api.openWorkspace('s');
  const browser = f.api.fileBrowser;
  assert.equal(browser.root, root, '根只做分隔符语法规范化，不改写大小写与分隔符拼写');
  // 绝对路径、反斜杠、盘符大小写、中文和空格目录混用；Host 返回规范拼写的反斜杠绝对路径。
  const base = f.calls.length;
  assert.ok(await browser.locate('D:\\Temp\\项目 目录\\docs\\guide.md'), 'Windows 根前缀大小写与分隔符差异可定位');
  assert.equal(browser.focus, 'Docs/Guide.md', '定位结果采用 Host 列表返回的规范拼写');
  assert.equal(browser.error, '');
  assert.deepEqual(f.calls.slice(base).map(c => c.name), ['stat', 'list', 'list']);
  assert.deepEqual(f.calls.slice(base).filter(c => c.name === 'list').map(c => c.path), ['.', 'Docs']);
  assert.equal(f.calls[base].path, 'docs/guide.md', 'stat 按相对路径请求，绝对路径只用于核对归属');
  // 规范路径可继续打开预览，正文身份核对使用同一规范绝对路径。
  await browser.open('Docs/Guide.md', 'Guide.md', 1, false);
  assert.equal(browser.preview?.path, 'Docs/Guide.md');
  assert.equal(browser.preview?.text, 'hello');
  // 不同目录下的同名文件按完整路径区分，不串位。
  assert.ok(await browser.locate('readme.md'));
  assert.equal(browser.focus, 'readme.md');
  assert.ok(await browser.locate('docs/README.md'));
  assert.equal(browser.focus, 'Docs/readme.md');
  assert.ok(await browser.locate('同 名.txt'));
  assert.equal(browser.focus, '同 名.txt');
  // 根外、上跳、盘符前缀混淆、UNC 与其它盘符在发起 RPC 前就被拒绝。
  const beforeInvalid = f.calls.length;
  for (const bad of ['../outside.txt', '..\\outside.txt', '/etc/passwd', 'D:/Temp/项目 目录-备份/a.txt',
    'D:/Temp/项目 目录/../secret', 'E:/Temp/项目 目录/a.txt', '\\\\server\\share\\a.txt', 'docs\\..\\..\\a.txt']) {
    assert.equal(await browser.locate(bad), false, '根外路径必须拒绝：' + bad);
    assert.equal(await browser.locate(bad, true), false, '根外目录必须拒绝：' + bad);
  }
  assert.equal(f.calls.length, beforeInvalid, '根外路径不得触发 stat 或列目录');
  // Host 声明的绝对路径不在根下（前缀相近、其它盘符、上跳、链接外指）必须拒绝。
  for (const bad of ['secret.txt', 'other-drive.txt', 'dotdot.txt', 'secret-link.txt']) {
    assert.equal(await browser.locate(bad), false, 'Host 声明越界必须拒绝：' + bad);
    assert.equal(browser.preview, undefined);
    assert.match(browser.error, /当前会话工作区内的普通文件/);
  }
  // 提及目标的只读核对沿用同一归属规则，且仍要求传入已规范化的根。
  assert.equal(await workspaceMentionExists(f.host, 's', root, 'Docs/Guide.md', false), true);
  assert.equal(await workspaceMentionExists(f.host, 's', root, 'docs/guide.md', false), true, 'Windows 根相对路径按大小写不敏感核对');
  assert.equal(await workspaceMentionExists(f.host, 's', root, 'secret.txt', false), false, '根外绝对路径必须拒绝');
  assert.equal(await workspaceMentionExists(f.host, 's', root, '../secret.txt', false), false, '上跳路径必须拒绝');
  assert.equal(await workspaceMentionExists(f.host, 's', 'D:\\Temp\\项目 目录', 'Docs/Guide.md', false), false,
    '未规范化的根不得参与核对');
  // 文件与目录类型不匹配仍拒绝：不能把文件当目录展开，也不能把目录当普通文件 stat。
  assert.equal(await browser.locate('readme.md', true), false, '普通文件不能按目录定位');
  assert.equal(await browser.locate('Docs'), false, '目录不能按普通文件定位');
  // POSIX 根保持大小写敏感，不因 Windows 放宽而改变。
  const posix = fixture(Hub);
  await posix.api.openWorkspace('s');
  assert.equal(await posix.api.fileBrowser.locate('SRC', true), false, 'POSIX 根下目录名大小写必须精确');
  assert.equal(await posix.api.fileBrowser.locate('src', true), true);
  assert.equal(posix.api.fileBrowser.focus, 'src');
}

async function verify(impl = browser, hubImpl = hub, aliasImpl = aliases) {
  await verifyWatches(impl, hubImpl, aliasImpl);
  const { Hub, WorkspaceFileBrowser, workspaceDocumentPath, defaultWorkspaceExclusions,
    normalizeWorkspaceExclusion, windowsWorkspaceRoot, workspacePathUnder, workspaceMentionExists, workspaceRoot } = compile(impl, hubImpl, aliasImpl);
  assert.match(index,
    /export \{ defaultWorkspaceExclusions, normalizeWorkspaceExclusion \} from '\.\/store\/WorkspaceFiles';/,
    'Index.ets 必须导出排除项规范化接口');
  assert.match(aliasImpl, /export const WORKSPACE_FILES_SEARCH_ENDPOINT: string = 'workspaceFiles\/search';/,
    '新别名必须是 WORKSPACE_FILES_SEARCH_ENDPOINT=workspaceFiles/search');
  const searchType = impl.match(/export interface WorkspaceSearchPage \{([\s\S]*?)\}/);
  assert.ok(searchType, '缺少 WorkspaceSearchPage');
  assert.match(searchType[1], /\bmatches\s*:\s*FileNode\[\]/, 'WorkspaceSearchPage.matches 类型');
  assert.match(searchType[1], /\bincomplete\s*:\s*boolean\b/, 'WorkspaceSearchPage.incomplete 类型');
  assert.match(searchType[1], /\btruncated\s*:\s*boolean\b/, 'WorkspaceSearchPage.truncated 类型');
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
  {
    const f = fixture(Hub);
    await f.api.openWorkspace('s');
    await f.api.openFile('a.txt', 'a.txt');
    const page = f.api.fileBrowser.preview;
    let n = 0;
    const watch = () => f.api.watchFilePreview(page, () => n++);
    const pause = () => new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(f.api.watchFilePreview({...page}, () => n++), undefined);
    watch();
    assert.equal(f.watches[1].args.path, 'a.txt');
    f.calls.length = 0;
    f.watches[1].sink.onItem({kind:'ready'});
    f.watches[1].sink.onItem({kind:'change',change:{absolutePath:'/other',version:'fake'}});
    await pause();
    assert.equal(n,0);
    assert.deepEqual(f.calls.map(c=>[c.name,c.path]), [['stat','a.txt']]);
    f.host.version = 'v2';
    f.watches[1].sink.onItem({kind:'change'});
    await pause();
    assert.equal(n,1);
    assert.equal(f.watches[1].stopped,true);
    const off = watch();
    f.watches[2].sink.onItem({kind:'ready'});
    off();
    f.watches[2].sink.onItem({kind:'change'});
    watch();
    f.watches[3].sink.onError('workspace-file/watch-unsupported','');
    await pause();
    assert.equal(n,2);
    watch();
    f.watches[4].sink.onItem({kind:'change'});
    f.api.closeFilePreview();
    assert.equal(f.watches[4].stopped,true);
    await pause();
    assert.equal(n,2);
  }
  for (const changedAgain of [false,true]) {
    const f=fixture(Hub);
    await f.api.openWorkspace('s');
    await f.api.openFile('a.txt','a.txt');
    const browser=f.api.fileBrowser;
    const first=browser.preview;
    await f.api.openFile(first.path,first.name,first.nextLine,true);
    const second=browser.preview;
    assert.equal(second.startLine,121);
    f.calls.length=0;
    await f.api.reloadFilePreview(first);
    assert.equal(f.calls.length,0,'stale page cannot initiate reload');
    f.host.version='v2';
    await f.api.reloadFilePreview(second);
    assert.equal(browser.preview.startLine,121);
    assert.equal(browser.preview.nextLine,241);
    assert.equal(browser.preview.previousLine,1);
    assert.equal(browser.preview.note,'');
    const offsets=[];
    f.hooks.set('read',({range})=>{
      offsets.push(range.offset);
      return ok({version:changedAgain && range.offset===1?'v3':'v2',bytes:4800,absolutePath:'/sandbox/project/a.txt',
        offset:range.offset,lines:range.offset===1?1:0,text:range.offset===1?'short':'',eof:true});
    });
    await f.api.reloadFilePreview(browser.preview);
    assert.deepEqual(offsets,[121,1]);
    if(changedAgain){
      assert.ok(browser.preview.note && !browser.preview.text);
    }else{
      assert.equal(browser.preview.startLine,1);
      assert.equal(browser.preview.text,'short');
      assert.equal(browser.preview.previousLine,undefined);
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
  assert.equal(watches.length, 2);
  assert.ok(watches[1].stopped, '折叠后终止子目录监听');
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
  await verifySearch(Hub, WorkspaceFileBrowser, defaultWorkspaceExclusions, normalizeWorkspaceExclusion);
  await verifyHubSearchOpen(Hub);
  await verifyDirectoryLocate(Hub);
  await verifyHtmlFirstPage(Hub);
  await verifyAttachments(Hub);
  await verifyMobileThumbnails(Hub);
  await verifyLocalPreviewPolicy(Hub);
  await verifyRemoteWorkspaceImagePreviews(Hub);
  await verifyDocumentAttachments(Hub, workspaceDocumentPath);
  await verifyWindowsPaths(Hub, windowsWorkspaceRoot, workspacePathUnder, workspaceMentionExists, workspaceRoot);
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

async function checkSearchPreferences() {
  const options = read('phone/src/main/ets/mobile/MobileSearchOptions.ets');
  const editor = read('phone/src/main/ets/mobile/MobileSearchRules.ets');
  const {defaultWorkspaceExclusions,normalizeWorkspaceExclusion} = compile(browser);
  const records=new Map();
  let fail=false;
  const prefs={
    getSync:(key,d)=>records.get(key)??d,putSync:(key,value)=>records.set(key,value),
    deleteSync:key=>records.delete(key),flush:async()=>{if(fail)throw Error('storage');}
  };
  const code=[json,options.replace(/^import .*$/gm,''),'class Rules {',
    ...['editableRules','addRule','removeRule','setEnabled','restoreDefaults','isDefaultRules'].map(n=>take(editor,n,true)),
    '} ({Rules,readSearchOptions,writeSearchOptions,defaultSearchOptions})'].join('\n').replaceAll('export ','');
  const {Rules,readSearchOptions:load,writeSearchOptions:save,defaultSearchOptions:defaults} =
    runInNewContext(stripTypeScriptTypes(code),{preferences:{getPreferencesSync:()=>prefs},defaultWorkspaceExclusions,normalizeWorkspaceExclusion});
  const a='local/project-a', b='remote/project-a';
  const ui=Object.assign(new Rules(),{rules:defaults().rules,onChange:rules=>{ui.rules=rules;}});
  assert.ok(ui.isDefaultRules());
  assert.equal(ui.editableRules().length,16);
  for(const path of ['../a','./.git','foo/.svn','/outside','*.csv']){
    ui.draft=path;
    ui.addRule();
    assert.ok(ui.invalid && ui.isDefaultRules());
  }
  ui.draft='./docs//临时 文件/';
  ui.addRule();
  assert.equal(ui.rules[0].path,'docs/临时 文件');
  ui.setEnabled('docs/临时 文件',false);
  assert.equal(ui.rules[0].enabled,false);
  ui.draft='docs/临时 文件';
  ui.addRule();
  assert.equal(ui.rules[0].enabled,true);
  assert.equal(ui.rules.length,20);
  ui.removeRule('build');
  assert.ok(!ui.rules.some(x=>x.path==='build'));
  const prefsA={rules:ui.rules,showHidden:true,respectGitignore:false};
  assert.equal(await save({},a,prefsA),true);
  assert.equal(JSON.stringify(load({},a)),JSON.stringify(prefsA));
  assert.equal(JSON.stringify(load({},b)),JSON.stringify(defaults()));
  assert.equal(await save({},b,{...prefsA,rules:[]}),true);
  assert.equal(load({},b).rules.length,0);
  const key=Array.from(records.keys())[0];
  assert.ok(!key.includes('project-a'));
  records.set(key,JSON.stringify({showHidden:1,respectGitignore:false,rules:[
    {path:'a',enabled:true},{path:'./a',enabled:false},{path:'../b',enabled:true},null]}));
  const patched=load({},a);
  assert.equal(patched.showHidden,false);
  assert.equal(patched.respectGitignore,false);
  assert.equal(patched.rules.length,1);
  assert.equal(patched.rules[0].enabled,true);
  ui.restoreDefaults();
  assert.ok(ui.isDefaultRules());
  assert.equal(await save({},a,defaults()),true);
  assert.equal(records.size,1,'reset only removes the current scope');
  assert.equal(load({},b).rules.length,0);
  fail=true;
  assert.equal(await save({},a,prefsA),false);
}
await checkSearchPreferences();

await verify(browser);
if (process.argv.includes('--self-test')) {
  for (const [source, replacement] of [
    ['raw[i + 3] !== bytes[i]', 'false'],
    ['raw[0] !== 0xef', 'false'],
    ['raw[raw.length - 1] !== 10', 'false'],
    ["attempts === 0 && path === WORKSPACE_ROOT_REQUEST_PATH", 'false'],
    ["this.directoryWatches.get(path) === watch", 'true'],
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
      '!paging && line === 1 && /\\.html?$/i.test(name)'],
    ["if (!this.valid() || this.scope.length === 0) { return undefined; }",
      'if (!this.valid()) { return undefined; }'],
    ['needle.length === 0 || ', ''],
    ['const needle: string = query.trim();', 'const needle: string = query;'],
    ['serial !== this.searchRead', 'false'],
    ['if (!this.valid() || serial !== this.searchRead)', 'if (serial !== this.searchRead)'],
    ['if (!includeHidden && searchPathHidden(path)) { continue; }',
      'if (false && searchPathHidden(path)) { continue; }'],
    ['(type !== \'file\' && type !== \'directory\')', 'false'],
    ['|| !safeRelative(path)) {\n          continue;', '|| false) {\n          continue;'],
    ['if (seen.has(path)) { continue; }', 'if (false) { continue; }'],
    ['if (matches.length >= SEARCH_MAX_MATCHES) { truncated = true; break; }',
      'if (matches.length > SEARCH_MAX_MATCHES) { truncated = true; break; }'],
    ['const scanLimit: number = rawMatches.length > SEARCH_MAX_SCAN ? SEARCH_MAX_SCAN : rawMatches.length;',
      'const scanLimit: number = rawMatches.length;'],
    ['if (rawMatches === undefined || hostTruncated === undefined || incomplete === undefined) {',
      'if (rawMatches === undefined || hostTruncated === undefined) {'],
    ['return { matches: matches, incomplete: incomplete, truncated: truncated };',
      'return { matches: matches, incomplete: false, truncated: truncated };'],
    ['const body: WorkspaceSearchArgs = { workspaceFileScopeId: this.scope, request: request };',
      "const body: WorkspaceSearchArgs = { workspaceFileScopeId: '', request: request };"],
    ['return DEFAULT_SEARCH_EXCLUDED_PATHS.slice();', 'return DEFAULT_SEARCH_EXCLUDED_PATHS;'],
    ['const exclusions: string[] = excludedPaths === undefined ?\n        defaultWorkspaceExclusions() : excludedPaths.slice();',
      'const exclusions: string[] = defaultWorkspaceExclusions();'],
    ['const exclusions: string[] = excludedPaths === undefined ?\n        defaultWorkspaceExclusions() : excludedPaths.slice();',
      'const exclusions: string[] = excludedPaths === undefined ?\n        defaultWorkspaceExclusions() : excludedPaths;'],
    ["const slashed: string = input.trim().replace(/\\\\/g, '/');", "const slashed: string = input.trim();"],
    ["const relative: string = slashed.replace(/\\/{2,}/g, '/').replace(/^(?:\\s|\\.\\/)+/, '');", "const relative: string = slashed.replace(/\\/{2,}/g, '/');"],
    ["const relative: string = slashed.replace(/\\/{2,}/g, '/').replace(/^(?:\\s|\\.\\/)+/, '');", "const relative: string = slashed.replace(/^(?:\\s|\\.\\/)+/, '');"],
    ["const path: string = relative.replace(/[\\s/]+$/, '');", "const path: string = relative;"],
    ["if (slashed.length === 0 || EXCLUSION_CONTROL.test(slashed)) { return ''; }", "if (slashed.length === 0) { return ''; }"],
    ["if (slashed.startsWith('/') || /^(\\/|~|[A-Za-z]:)/.test(relative)) { return ''; }", "if (false) { return ''; }"],
    ["if (path.length === 0 || EXCLUSION_GLOB.test(path)) { return ''; }", "if (path.length === 0) { return ''; }"],
    ["if (parts[i] === '.' || parts[i] === '..') { return ''; }", "if (false) { return ''; }"],
    ['respectGitignore: respectGitignore', 'respectGitignore: true'],
    ['const wantDirectory: boolean = i !== parts.length - 1 || directory;', 'const wantDirectory: boolean = i !== parts.length - 1;'],
    ['if (!directory) {\n        await this.stat(requested);', 'if (true) {\n        await this.stat(requested);'],
    ['candidate.kind === (wantDirectory ? NodeKind.DIRECTORY : NodeKind.FILE)', 'true'],
    ['this.focus = canonical;', "this.focus = '';"],
    // F09 Windows 路径语义：根前缀、相对路径与列表名称的大小写放宽都必须被测试检出。
    ['const under: boolean = windowsWorkspaceRoot(prefix) ? head.toLowerCase() === prefix.toLowerCase() : head === prefix;', 'const under: boolean = head === prefix;'],
    ['return windowsWorkspaceRoot(root) ? under.toLowerCase() === relative.toLowerCase() : under === relative;', 'return under === relative;'],
    ['const under: string | undefined = workspacePathUnder(root, path);', 'const under: string | undefined = undefined;'],
    ['return /^[A-Za-z]:\\//.test(path) || path.startsWith(\'//\');', 'return /^[A-Za-z]:\\//.test(path);'],
    ['const caseless: boolean = windowsWorkspaceRoot(this.root);', 'const caseless: boolean = true;'],
    ['const node: FileNode | undefined = typed ?? (caseless ? level.find((candidate: FileNode): boolean =>', 'const node: FileNode | undefined = typed ?? (false ? level.find((candidate: FileNode): boolean =>'],
    ['return version.length > 0 && sameWorkspacePath(checkedRoot, absolutePath, path);', 'return version.length > 0 && normalPath(absolutePath) === checkedRoot + \'/\' + path;'],
    ['if (!this.valid() || serial !== this.treeRead) { return false; }', 'if (!this.valid()) { return false; }'],
    ['node.loaded = true;\n          node.children = child.nodes;', 'node.children = child.nodes;'],
    ['incomplete: boolean;\n  truncated: boolean;', 'incomplete: number;\n  truncated: boolean;']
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
      'if (this.mobileAttachmentScoped === true) {\n        const preview: FilePreview'],
    ["!browser.valid() || browser.preview) { return undefined; }", "!browser.valid()) { return undefined; }"],
    ["return browser === this.fileBrowser && browser.valid() && !browser.preview &&", "return browser === this.fileBrowser && browser.valid() &&"],
    ["epoch === this.connectionEpoch && browser.scope === this.selectedSessionId ? page : undefined;", "browser.scope === this.selectedSessionId ? page : undefined;"],
    ["if (!browser || !this.mobileAttachmentScoped || browser.scope !== this.selectedSessionId ||", "if (!browser || browser.scope !== this.selectedSessionId ||"],
    ["if (!browser || !this.mobileAttachmentScoped || browser.loading() || browser.preview ||", "if (!browser || browser.loading() || browser.preview ||"],
    ["if (!browser || !this.mobileAttachmentScoped || browser.loading() || browser.preview ||", "if (!browser || !this.mobileAttachmentScoped || browser.preview ||"],
    ["!workspaceRelativePath(node.path) || node.name !== node.path.slice(node.path.lastIndexOf('/') + 1) ||", "node.name !== node.path.slice(node.path.lastIndexOf('/') + 1) ||"],
    ["!workspaceRelativePath(node.path) || node.name !== node.path.slice(node.path.lastIndexOf('/') + 1) ||", "!workspaceRelativePath(node.path) ||"],
    ["(node.kind !== NodeKind.FILE && node.kind !== NodeKind.DIRECTORY)) { return false; }", "false) { return false; }"],
    ["epoch === this.connectionEpoch && browser.scope === this.selectedSessionId && active();", "epoch === this.connectionEpoch && browser.scope === this.selectedSessionId;"],
    ["epoch === this.connectionEpoch && browser.scope === this.selectedSessionId && active();", "browser.scope === this.selectedSessionId && active();"],
    ["if (!browser || !this.mobileAttachmentScoped || browser.loading() || browser.preview ||", "if (!browser || !this.mobileAttachmentScoped || browser.loading() ||"],
    ["browser.focus !== node.path || browser.preview) { return false; }", "browser.preview) { return false; }"],
    ["browser.focus !== node.path || browser.preview) { return false; }", "browser.focus !== node.path) { return false; }"],
    ["if (directory) { return true; }", "if (false) { return true; }"],
    ["await browser.open(node.path, node.name, 1, false);", ""],
    ["return current() && this.fileBrowser?.preview?.path === node.path;", "return true;"],
    ["if (thumbnail !== undefined && mobileScoped && actualMime.length > 0) {",
      "if (thumbnail !== undefined && actualMime.length > 0) {"],
    ["if (typeof uri === 'string' && uri.length <= 32791 &&", "if (typeof uri === 'string' &&"],
    ["browser.preview === page && browser.scope === session && session === this.selectedSessionId &&",
      "browser.scope === session && session === this.selectedSessionId &&"],
    ["if (!current()) {\n          return { ok: false, name: name, reason: '无法确认完整的文件原件，请刷新后重试或选择本地文件。' };\n        }",
      "if (false) {\n          return { ok: false, name: name, reason: '无法确认完整的文件原件，请刷新后重试或选择本地文件。' };\n        }"],
    ["if (mediaType.startsWith('image/') && previewUri !== undefined &&\n        (previewUri.startsWith('file://') || (previewUri.length <= 32791",
      "if (mediaType === 'image/jpeg' && previewUri !== undefined &&\n        (previewUri.startsWith('file://') || (previewUri.length <= 32791"],
    ["(previewUri.startsWith('file://') || (previewUri.length <= 32791", "(true || (previewUri.length <= 32791"],
    ['this.mobileHostId.length > 0 &&', 'true &&'],
    ['page.kind === PreviewKind.IMAGE && page.path === path', 'page.path === path'],
    ['actualMime.length > 0 && content.bytes > 0', 'content.bytes > 0'],
    ['outcome: PickOutcome.PICKED,', 'outcome: PickOutcome.FAILED,'],
    ['base64: content.data,', "base64: '',"],
    ['selection = picked;', 'selection = undefined;'],
    ['documentPath.length > 0 ? documentPath : undefined, selection);',
      'documentPath.length > 0 ? documentPath : undefined);'],
    ['const exclusions: string[] | undefined = excludedPaths === undefined ? undefined : excludedPaths.slice();',
      'const exclusions: string[] | undefined = excludedPaths;'],
    ['const page = await browser.search(query, includeHidden, respectGitignore, exclusions);',
      'const page = await browser.search(query, includeHidden, respectGitignore);'],
    ['if (bytes > MAX_ATTACHMENT_BYTES) {', 'if (false) {']
  ]) {
    const changed = hub.replace(source, replacement);
    assert.notEqual(changed, hub, source);
    await assert.rejects(verify(browser, changed), assert.AssertionError, '未检出 ' + source);
  }
  const wrongAlias = aliases.replaceAll("export const WORKSPACE_FILES_SEARCH_ENDPOINT: string = 'workspaceFiles/search';",
    "export const WORKSPACE_FILES_SEARCH_ENDPOINT: string = 'workspaceFiles/find';");
  assert.notEqual(wrongAlias, aliases);
  await assert.rejects(verify(browser, hub, wrongAlias), assert.AssertionError, '未检出搜索端点别名');
}
console.log('PASS 手机目录与文本预览：定位、版本、分页、订阅、乱序隔离和 UTF-8 附件原件');
