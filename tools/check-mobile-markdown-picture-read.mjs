#!/usr/bin/env node
/** 校验手机 Markdown 图片只读路径；--self-test 在内存中变异真实源码，确认用例可检出回归。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import { setImmediate as tick } from 'node:timers/promises';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const hub = read('appstate/src/main/ets/store/SessionHub.ets');
const browser = read('appstate/src/main/ets/store/WorkspaceFiles.ets');


function take(source, name, method = false) {
  const start = method ? '^  (?:private )?(?:async )?' : 'function ';
  const part = source.match(new RegExp(start + name + '\\([\\s\\S]*?^' + (method ? '  ' : '') + '\\}', 'm'));
  assert.ok(part, '找不到待测方法 ' + name);
  return part[0];
}

function constLine(source, name) {
  const found = source.match(new RegExp('^const ' + name + ':.*$', 'm'));
  assert.ok(found, '找不到常量 ' + name);
  return found[0];
}

function compileBrowser(impl) {
  const code = [
    constLine(impl, 'FILE_CHANGED'),
    constLine(impl, 'BAD_LINK'),
    take(impl, 'normalPath'),
    take(impl, 'safeRelative'),
    take(impl, 'workspaceRelativePath'),
    take(impl, 'rasterImageMime'),
    take(impl, 'workspaceError'),
    take(impl, 'workspaceRoot'),
    'class Browser {',
    '  constructor(conn, scope, root, current) {',
    '    this.conn = conn; this.scope = scope; this.root = root; this.current = current;',
    '    this.disposed = false; this.directoryWatches = new Map();',
    '  }',
    take(impl, 'valid', true),
    take(impl, 'dispose', true),
    take(impl, 'stopDirectoryWatches', true),
    take(impl, 'request', true),
    take(impl, 'stat', true),
    take(impl, 'readPictureDataUri', true),
    '}',
    '({ Browser, workspaceRoot, workspaceRelativePath })'
  ].join('\n').replaceAll('export ', '');
  return runInNewContext(stripTypeScriptTypes(code), {
    argsFor: (_, value) => value,
    WORKSPACE_FILES_STAT_ENDPOINT: 'workspaceFiles/stat',
    getString: (value, key) => value && typeof value[key] === 'string' ? value[key] : undefined,
    getNumber: (value, key) => value && typeof value[key] === 'number' ? value[key] : undefined,
    util: { TextEncoder, Base64Helper: class { async encodeToString(bytes) { return Buffer.from(bytes).toString('base64'); } } }
  });
}

function compile(hubImpl, impl) {
  const ws = compileBrowser(impl);
  const code = [
    constLine(hubImpl, 'MARKDOWN_PICTURE_MAX_BYTES'),
    constLine(hubImpl, 'MARKDOWN_PICTURE_MAX_PENDING'),
    ...['markdownFenceStrip', 'maskMarkdownCodeSpan', 'markdownEscaped', 'markdownLabelKey', 'markdownUnescape',
      'markdownDefinition', 'markdownInlineDestination', 'markdownClosingBracket', 'markdownPictureMatches', 'markdownLineHasImage',
      'markdownBodyHasImage'].map(name => take(hubImpl, name)),
    'class Hub {',
    '  constructor(conn) {',
    '    this.conn = conn; this.mobileAttachmentScoped = true; this.mobileHostId = ""; this.unaryReady = true;',
    '    this.hostRevision = 7; this.selectedSessionId = "s"; this.selectedSubagentParentId = "";',
    '    this.activity = { id: "owner" }; this.sessions = []; this.trajectoryList = [];',
    '    this.markdownPicturePending = new Map(); this.markdownPictureActive=0; this.markdownPictureQueue=[];',
    '  }',
    ...['fileRootFor', 'markdownPictureMessage', 'markdownPictureCurrent', 'scheduleMarkdownPicture', 'fetchMarkdownPicture',
      'readMarkdownPicture', 'readPreviewPicture']
      .map(name => take(hubImpl, name, true)),
    '}',
    '({ Hub })'
  ].join('\n').replaceAll('export ', '');
  return runInNewContext(stripTypeScriptTypes(code), {
    WorkspaceFileBrowser: ws.Browser,
    workspaceRoot: ws.workspaceRoot,
    workspaceRelativePath: ws.workspaceRelativePath,
    TrajectoryKind: { MESSAGE: 'message', TOOL: 'tool' },
    PreviewKind: { TEXT: 'text', MARKDOWN: 'markdown', CODE: 'code', IMAGE: 'image', BINARY: 'binary', TOO_LARGE: 'too_large' },
    Speaker: { ASSISTANT: 'assistant', USER: 'user', SYSTEM: 'system' },
    getRecord: (value, key) => value && typeof value === 'object' ? value[key] : undefined,
    getString: (value, key) => value && typeof value[key] === 'string' ? value[key] : undefined
  });
}

const MAX = 6 * 1024 * 1024;
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 1, 2, 3]);
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1]);
const GIF89 = Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 0, 1, 0, 0, 0]);
const GIF87 = Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x37, 0x61, 1, 0, 1, 0, 0, 0]);
const WEBP = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 4, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38]);
const SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
const TRUNC_PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47]);
const BAD_PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x00, 1]);
const BAD_GIF = new TextEncoder().encode('GIF88a');
const BAD_WEBP = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 4, 0, 0, 0, 0x57, 0x45, 0x42, 0x58]);
const OVER = new Uint8Array(MAX + 1);
OVER.set(PNG, 0);

const assistant = (id, body, extra = {}) =>
  Object.assign({ id, kind: 'message', speaker: 'assistant', internal: false, streaming: false, body }, extra);

function initialFiles() {
  return new Map(Object.entries({
    'shots/a.png': { version: 'v1', bytes: PNG },
    'shots/b.jpg': { version: 'v1', bytes: JPEG },
    'shots/c.gif': { version: 'v1', bytes: GIF89 },
    'shots/g87.gif': { version: 'v1', bytes: GIF87 },
    'shots/d.webp': { version: 'v1', bytes: WEBP },
    'shots/a(1).png': { version: 'v1', bytes: PNG },
    'shots/svg.svg': { version: 'v1', bytes: SVG },
    'shots/trunc.png': { version: 'v1', bytes: TRUNC_PNG },
    'shots/badpng.png': { version: 'v1', bytes: BAD_PNG },
    'shots/badgif.gif': { version: 'v1', bytes: BAD_GIF },
    'shots/badwebp.webp': { version: 'v1', bytes: BAD_WEBP },
    'shots/empty.png': { version: 'v1', bytes: new Uint8Array(0) },
    'shots/over.png': { version: 'v1', bytes: OVER },
    'shots/p1.png': { version: 'v1', bytes: PNG },
    'shots/p2.png': { version: 'v1', bytes: PNG },
    'shots/p3.png': { version: 'v1', bytes: PNG },
    'shots/p4.png': { version: 'v1', bytes: PNG },
    'shots/p5.png': { version: 'v1', bytes: PNG }
  }));
}

function initialTrajectory() {
  return [
    assistant('ev-12', '结果如下：\n\n![预览图](shots/a.png)\n'),
    assistant('ev-30', [
      '![jpg](shots/b.jpg)', '![gif](shots/c.gif)', '![g87](shots/g87.gif)', '![webp](shots/d.webp)',
      '![svg](shots/svg.svg)', '![trunc](shots/trunc.png)', '![badpng](shots/badpng.png)',
      '![badgif](shots/badgif.gif)', '![badwebp](shots/badwebp.webp)', '![empty](shots/empty.png)',
      '![over](shots/over.png)'
    ].join('\n\n')),
    assistant('ev-40', '![x](shots/a.png "标题")'),
    assistant('ev-41', '![x](<shots/a.png>)'),
    assistant('ev-42', '![x][pic]\n\n[pic]: shots/a.png'),
    assistant('ev-43', '![pic][]\n\n[pic]: <shots/a.png> "t"'),
    assistant('ev-44', '![pic]\n\n[pic]: shots/a.png'),
    assistant('ev-45', '![x](shots/a\\(1\\).png)'),
    assistant('ev-46', '```\n![x](shots/a.png)\n```'),
    assistant('ev-47', '示例 `![x](shots/a.png)` 结束'),
    assistant('ev-48', '\\![x](shots/a.png)'),
    assistant('ev-49', '![x](shots/other.png)'),
    assistant('ev-50', '只是文本 shots/a.png'),
    assistant('ev-51', '```\ncode\n```\n![x](shots/a.png)'),
    assistant('ev-52', '~~~\n![x](shots/a.png)\n~~~'),
    assistant('ev-53', '``![x](shots/a.png)``'),
    assistant('ev-54', '![x](shots/a.png'),
    assistant('ev-55', '[链接](shots/a.png)'),
    assistant('ev-56', '```js\n![x](shots/a.png)\n'),
    assistant('ev-57', '~~~~\n```\n![x](shots/a.png)\n~~~\n~~~~'),
    assistant('ev-13', '![x](shots/a.png)', { speaker: 'user' }),
    assistant('ev-14', '![x](shots/a.png)', { internal: true }),
    assistant('ev-15', '![x](shots/a.png)', { streaming: true }),
    assistant('ev-16', '![x](shots/a.png)', { kind: 'tool' }),
    assistant('msg-1', '![x](shots/a.png)'),
    assistant('ev-call-1', '![x](shots/a.png)', { kind: 'tool' }),
    assistant('ev-60', ['![1](shots/p1.png)', '![2](shots/p2.png)', '![3](shots/p3.png)',
      '![4](shots/p4.png)', '![5](shots/p5.png)'].join('\n\n'))
  ];
}

function fixture(Hub, configure) {
  const calls = { stat: 0, bytes: 0, streams: 0, other: [], lastBytes: undefined };
  const hooks = { stat: [], bytes: [] };
  const files = initialFiles();
  const host = {
    async call(endpoint, args) {
      if (endpoint !== 'workspaceFiles/stat') {
        calls.other.push(endpoint);
        throw new Error('unexpected endpoint');
      }
      calls.stat++;
      const hook = hooks.stat.length > 0 ? hooks.stat.shift() : undefined;
      if (hook) { return await hook(args); }
      const entry = files.get(args.path);
      if (!entry) { return { ok: false, error: { code: 'workspace-file/not-found', message: 'x' } }; }
      return { ok: true, value: {
        version: entry.version, absolutePath: '/sandbox/project/' + args.path, bytes: entry.bytes.length
      } };
    },
    async workspaceBytes(scope, path, absolutePath, version, bytes) {
      calls.bytes++;
      calls.lastBytes = { scope, path, absolutePath, version, bytes };
      const hook = hooks.bytes.length > 0 ? hooks.bytes.shift() : undefined;
      if (hook) { return await hook({ scope, path, absolutePath, version, bytes }); }
      const entry = files.get(path);
      return entry === undefined ? undefined : entry.bytes;
    },
    openStream() {
      calls.streams++;
      throw new Error('markdown picture read must not open a stream');
    }
  };
  const h = new Hub(host);
  const raw = root => ({ projections: { values: { workingDirectory: root } } });
  h.sessions = [
    { id: 's', cwd: '/sandbox/project', raw: raw('/sandbox/project') },
    { id: 'other', cwd: '/sandbox/project', raw: raw('/sandbox/project') },
    { id: 'sub', origin: 'subagent', cwd: '/sandbox/project', raw: raw('/sandbox/project') },
    { id: 'badroot', cwd: '/', raw: raw('/') }
  ];
  h.trajectoryList = initialTrajectory();
  if (configure) { configure(h, { host, files, hooks, calls }); }
  return { hub: h, host, files, hooks, calls };
}

const ok = value => ({ ok: true, value });
const fail = code => ({ ok: false, error: { code, message: '/private/not-shown' } });
const pngUri = bytes => 'data:image/png;base64,' + Buffer.from(bytes).toString('base64');
const jpegUri = bytes => 'data:image/jpeg;base64,' + Buffer.from(bytes).toString('base64');
const gifUri = bytes => 'data:image/gif;base64,' + Buffer.from(bytes).toString('base64');
const webpUri = bytes => 'data:image/webp;base64,' + Buffer.from(bytes).toString('base64');

function pagePreview(extra = {}) {
  return Object.assign({
    path: 'docs/readme.md', name: 'readme.md', kind: 'markdown', text: '![x](shots/a.png)',
    language: '', size: 20, truncated: false, note: ''
  }, extra);
}

function previewFixture(Hub, configure) {
  const page = pagePreview();
  const state = { valid: true };
  const browser = { scope: 's', preview: page, valid() { return state.valid; } };
  const f = fixture(Hub, h => { h.fileBrowser = browser; });
  const out = Object.assign(f, { page, browser, browserState: state });
  if (configure) { configure(out); }
  return out;
}

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

function staticChecks(hubSource, impl) {
  assert.match(hubSource, /async readMarkdownPicture\(session: string, host: number, messageId: string, path: string\): Promise<string> \{/);
  assert.match(constLine(hubSource, 'MARKDOWN_PICTURE_MAX_BYTES'), /6 \* 1024 \* 1024/);
  assert.match(constLine(hubSource, 'MARKDOWN_PICTURE_MAX_PENDING'), /= 4;/);
  assert.match(impl, /export function workspaceRelativePath\(/);
  assert.match(impl, /async readPictureDataUri\(path: string, maxBytes: number\): Promise<string> \{/);
  const slice = ['markdownPictureMessage', 'markdownPictureCurrent', 'fetchMarkdownPicture',
    'readMarkdownPicture'].map(name => take(hubSource, name, true)).join('\n');
  assert.doesNotMatch(slice, /\btoken\b|(?<![A-Za-z])fetch\s*\(|XMLHttpRequest|https?:\/\/|openStream|this\.fileBrowser|this\.notify|attachmentList|outboxList|writeFile|requestPermissions/i);
  const wsSlice = take(impl, 'readPictureDataUri', true);
  assert.doesNotMatch(wsSlice, /\btoken\b|https?:\/\/|(?<![A-Za-z])fetch\s*\(|XMLHttpRequest|writeFile/i);
  assert.match(wsSlice, /this\.conn\.workspaceBytes\(this\.scope, path,/);
  {
    assert.match(hubSource, /async readPreviewPicture\(page: FilePreview, path: string\): Promise<string> \{/);
    const previewSlice = take(hubSource, 'readPreviewPicture', true);
    assert.doesNotMatch(previewSlice,
      /\btoken\b|(?<![A-Za-z])fetch\s*\(|XMLHttpRequest|https?:\/\/|openStream|this\.notify|attachmentList|outboxList|writeFile|requestPermissions/i);
    assert.match(previewSlice, /scheduleMarkdownPicture\(/);
  }
}

async function verify(hubImpl = hub, impl = browser) {
  staticChecks(hubImpl, impl);
  const { Hub } = compile(hubImpl, impl);
  let total = 0;
  const eq = (actual, expected, label) => { assert.equal(actual, expected, label); total++; };
  const same = (actual, expected, label) => { assert.deepEqual(actual, expected, label); total++; };

  // 基本成功路径及不干扰现有文件浏览、草稿、订阅与其他状态。
  {
    const f = fixture(Hub, h => {
      h.fileBrowser = { sentinel: 'browser' };
      h.outboxList = [{ id: 'outbox' }];
      h.attachmentList = [{ name: 'draft' }];
      h.parkedOutboxes = new Map([['k', []]]);
      h.parkedAttachments = new Map([['k', []]]);
    });
    const beforeTrajectory = f.hub.trajectoryList;
    const beforeText = JSON.stringify(f.hub.trajectoryList);
    const uri = await f.hub.readMarkdownPicture('s', 7, 'ev-12', 'shots/a.png');
    eq(uri, pngUri(PNG), 'PNG data URI');
    eq(f.calls.stat, 2, 'stat 读取前一次、读取后复核一次');
    eq(f.calls.bytes, 1, 'workspaceBytes 只调用一次');
    eq(f.calls.streams, 0, '不打开变更流');
    same(f.calls.other, [], '无其他 RPC');
    same(f.calls.lastBytes, {
      scope: 's', path: 'shots/a.png', absolutePath: '/sandbox/project/shots/a.png', version: 'v1', bytes: PNG.length
    }, 'workspaceBytes 携带已校验身份');
    eq(f.hub.fileBrowser.sentinel, 'browser', '不替换现有 fileBrowser');
    eq(f.hub.outboxList.length, 1, '不触碰待发队列');
    eq(f.hub.attachmentList.length, 1, '不触碰附件草稿');
    eq(f.hub.parkedOutboxes.size, 1, '不触碰暂存草稿');
    eq(f.hub.trajectoryList, beforeTrajectory, '不替换轨迹列表');
    eq(JSON.stringify(f.hub.trajectoryList), beforeText, '不写入轨迹');
    eq(f.hub.markdownPicturePending.size, 0, '完成后无在途残留');
    eq(await f.hub.readMarkdownPicture('s', 7, 'ev-12', 'shots/a.png'), pngUri(PNG), '重复只读仍成功');
  }

  // 支持的栅格格式与魔数。
  {
    const f = fixture(Hub);
    eq(await f.hub.readMarkdownPicture('s', 7, 'ev-30', 'shots/b.jpg'), jpegUri(JPEG), 'JPEG');
    eq(await f.hub.readMarkdownPicture('s', 7, 'ev-30', 'shots/c.gif'), gifUri(GIF89), 'GIF89a');
    eq(await f.hub.readMarkdownPicture('s', 7, 'ev-30', 'shots/g87.gif'), gifUri(GIF87), 'GIF87a');
    eq(await f.hub.readMarkdownPicture('s', 7, 'ev-30', 'shots/d.webp'), webpUri(WEBP), 'WEBP');
    for (const path of ['shots/svg.svg', 'shots/trunc.png', 'shots/badpng.png', 'shots/badgif.gif',
      'shots/badwebp.webp', 'shots/empty.png', 'shots/over.png']) {
      eq(await f.hub.readMarkdownPicture('s', 7, 'ev-30', path), '', '拒绝 ' + path);
    }
    eq(f.calls.streams, 0, '格式判定不打开流');
  }

  {
    const f = fixture(Hub);
    f.files.set('shots/预览 (2).png', f.files.get('shots/a.png'));
    for(const url of ['./shots/预览 (2).png','shots/预览%20(2).png','/sandbox/project/shots/预览 (2).png']) {
      f.hub.trajectoryList=[assistant('ev-18','![x]('+url+')')];
      eq(await f.hub.readMarkdownPicture('s',7,'ev-18','shots/预览 (2).png'),pngUri(PNG),url);
    }
    for (const url of ['./shots/a.png','/sandbox/project/shots/a.png','shots/%61.png','./shots/a.png']) {
      f.hub.trajectoryList=[assistant('ev-18','![x]('+url+')')];
      eq(await f.hub.readMarkdownPicture('s',7,'ev-18','shots/a.png'),pngUri(PNG),url);
    }
    for (const url of ['https://other/shots/a.png','../shots/a.png','/sandbox/project-2/shots/a.png',
      '%2e%2e/shots/a.png','shots/%2561.png','/sandbox/project/../shots/a.png']){
      f.hub.trajectoryList=[assistant('ev-18','![x]('+url+')')];
      eq(await f.hub.readMarkdownPicture('s',7,'ev-18','shots/a.png'),'',url);
    }
  }
  // 仅正式助手消息 ev-数字 且正文确实含指向该路径的 Markdown 图片。
  {
    const f = fixture(Hub);
    for (const id of ['ev-14','ev-15']) {
      eq(f.hub.markdownPictureMessage(id, 'shots/a.png', '/sandbox/project'),undefined, '拒绝内部或流式消息');
    }
    eq(await f.hub.readMarkdownPicture('s', 7, 'ev-40', 'shots/a.png'), pngUri(PNG), '标题语法');
    eq(await f.hub.readMarkdownPicture('s', 7, 'ev-41', 'shots/a.png'), pngUri(PNG), '尖括号目的地');
    eq(await f.hub.readMarkdownPicture('s', 7, 'ev-42', 'shots/a.png'), pngUri(PNG), '完整引用');
    eq(await f.hub.readMarkdownPicture('s', 7, 'ev-43', 'shots/a.png'), pngUri(PNG), '折叠引用');
    eq(await f.hub.readMarkdownPicture('s', 7, 'ev-44', 'shots/a.png'), pngUri(PNG), '快捷引用');
    eq(await f.hub.readMarkdownPicture('s', 7, 'ev-45', 'shots/a(1).png'), pngUri(PNG), '转义括号');
    eq(await f.hub.readMarkdownPicture('s', 7, 'ev-51', 'shots/a.png'), pngUri(PNG), '围栏关闭后的真实图片');
    for (const id of ['ev-46', 'ev-47', 'ev-48', 'ev-49', 'ev-50', 'ev-52', 'ev-53', 'ev-54', 'ev-55',
      'ev-56', 'ev-57']) {
      eq(await f.hub.readMarkdownPicture('s', 7, id, 'shots/a.png'), '', '拒绝正文用例 ' + id);
    }
    for (const id of ['ev-13', 'ev-14', 'ev-15', 'ev-16', 'msg-1', 'ev-call-1', 'ev-12x', 'ev-', 'ev- 12',
      'EV-12', '', 'ev-999']) {
      eq(await f.hub.readMarkdownPicture('s', 7, id, 'shots/a.png'), '', '拒绝消息类型或 id ' + id);
    }
    eq(await f.hub.readMarkdownPicture('s', 7, 'ev-12', 'shots/other.png'), '', '正文未指向该路径');
    const before = f.calls.stat;
    for (const path of ['', '/shots/a.png', '/sandbox/project/shots/a.png', '../outside.png', 'shots/../a.png',
      'shots\\a.png', 'C:/workspace/shots/a.png', './shots/a.png', 'shots//a.png', 'shots/a.png?x=1',
      'shots/a.png*', 'shots/ a.png', 'shots/a.png ', 'shots/a.', 'shots/\u0000a.png']) {
      eq(await f.hub.readMarkdownPicture('s', 7, 'ev-12', path), '', '拒绝路径 ' + JSON.stringify(path));
    }
    eq(f.calls.stat, before, '非法路径不发起 RPC');
  }

  // 本机、已鉴权、指定会话与工作区上下文。
  {
    const cases = [
      ['未鉴权', h => { h.unaryReady = false; }],
      ['未手机隔离', h => { h.mobileAttachmentScoped = false; }],
      ['非本机主机', h => { h.mobileHostId = 'remote-1'; }],
      ['子代理父标识', h => { h.selectedSubagentParentId = 'parent'; }],
      ['选中其他会话', h => { h.selectedSessionId = 'other'; }]
    ];
    for (const [label, change] of cases) {
      const f = fixture(Hub, change);
      eq(await f.hub.readMarkdownPicture('s', 7, 'ev-12', 'shots/a.png'), '', '上下文拒绝 ' + label);
      eq(f.calls.stat, 0, '上下文拒绝不发起 RPC ' + label);
    }
    const f = fixture(Hub);
    eq(await f.hub.readMarkdownPicture('s', 8, 'ev-12', 'shots/a.png'), '', '主机世代不符');
    eq(await f.hub.readMarkdownPicture('s', 6, 'ev-12', 'shots/a.png'), '', '旧主机世代');
    eq(await f.hub.readMarkdownPicture('other', 7, 'ev-12', 'shots/a.png'), '', '未指定会话');
    eq(f.calls.stat, 0, '会话或主机不符不发起 RPC');
    const sub = fixture(Hub, h => { h.selectedSessionId = 'sub'; });
    eq(await sub.hub.readMarkdownPicture('sub', 7, 'ev-12', 'shots/a.png'), '', '拒绝子代理会话');
    eq(sub.calls.stat, 0, '子代理会话不发起 RPC');
    const badroot = fixture(Hub, h => { h.selectedSessionId = 'badroot'; });
    eq(await badroot.hub.readMarkdownPicture('badroot', 7, 'ev-12', 'shots/a.png'), '', '拒绝根目录工作区');
    eq(badroot.calls.stat, 0, '非法根不发起 RPC');
  }

  // 严格身份校验、读取后复核与 6 MiB 上限。
  {
    const f = fixture(Hub);
    f.hooks.stat.push(() => fail('workspace-file/not-found'));
    eq(await f.hub.readMarkdownPicture('s', 7, 'ev-12', 'shots/a.png'), '', 'stat 失败');
    eq(f.calls.bytes, 0, 'stat 失败不读字节');
    f.hooks.stat.push(() => ok({ version: 'v1', absolutePath: '/outside/shots/a.png', bytes: PNG.length }));
    eq(await f.hub.readMarkdownPicture('s', 7, 'ev-12', 'shots/a.png'), '', '绝对路径越界');
    f.hooks.stat.push(() => ok({ version: '', absolutePath: '/sandbox/project/shots/a.png', bytes: PNG.length }));
    eq(await f.hub.readMarkdownPicture('s', 7, 'ev-12', 'shots/a.png'), '', '缺失版本');
    f.hooks.stat.push(() => ok({ version: 'v1', absolutePath: '/sandbox/project/shots/a.png', bytes: 0 }));
    eq(await f.hub.readMarkdownPicture('s', 7, 'ev-12', 'shots/a.png'), '', '零字节 stat');
    f.hooks.stat.push(() => ok({ version: 'v1', absolutePath: '/sandbox/project/shots/a.png', bytes: MAX + 1 }));
    eq(await f.hub.readMarkdownPicture('s', 7, 'ev-12', 'shots/a.png'), '', '超过 6MiB stat');
    eq(f.calls.bytes, 0, '大小或身份失败不读字节');
    const over = fixture(Hub);
    eq(await over.hub.readMarkdownPicture('s', 7, 'ev-30', 'shots/over.png'), '', '超过 6MiB 文件');
    eq(over.calls.bytes, 0, '超过 6MiB 不读字节');
    eq(over.calls.stat, 1, '超过 6MiB 读取前即拒绝');

    f.hooks.bytes.push(() => undefined);
    eq(await f.hub.readMarkdownPicture('s', 7, 'ev-12', 'shots/a.png'), '', '字节读取失败');
    f.hooks.bytes.push(() => PNG.slice(0, PNG.length - 1));
    eq(await f.hub.readMarkdownPicture('s', 7, 'ev-12', 'shots/a.png'), '', '字节长度过短');
    f.hooks.bytes.push(() => { throw new Error('boom'); });
    eq(await f.hub.readMarkdownPicture('s', 7, 'ev-12', 'shots/a.png'), '', '字节读取抛错');

    for (const [label, value] of [
      ['版本', { version: 'v2', absolutePath: '/sandbox/project/shots/a.png', bytes: PNG.length }],
      ['长度', { version: 'v1', absolutePath: '/sandbox/project/shots/a.png', bytes: PNG.length + 1 }],
      ['路径', { version: 'v1', absolutePath: '/sandbox/project/shots/b.jpg', bytes: PNG.length }]
    ]) {
      const changed = fixture(Hub);
      changed.hooks.stat.push(null, () => ok(value));
      eq(await changed.hub.readMarkdownPicture('s', 7, 'ev-12', 'shots/a.png'), '', '读后复核拒绝 ' + label);
      eq(changed.calls.bytes, 1, '读后复核仍已读取一次 ' + label);
    }
  }

  // 相同请求并发合并；最多 4 个不同在途请求。
  {
    const f = fixture(Hub);
    const gate = deferred();
    f.hooks.bytes.push(() => gate.promise);
    const p1 = f.hub.readMarkdownPicture('s', 7, 'ev-12', 'shots/a.png');
    const p2 = f.hub.readMarkdownPicture('s', 7, 'ev-12', 'shots/a.png');
    await tick();
    eq(f.calls.stat, 1, '并发合并只 stat 一次');
    eq(f.calls.bytes, 1, '并发合并只读一次字节');
    eq(f.hub.markdownPicturePending.size, 1, '在途表只有一项');
    gate.resolve(PNG);
    const both = await Promise.all([p1, p2]);
    eq(both[0], pngUri(PNG), '合并第一路结果');
    eq(both[1], pngUri(PNG), '合并第二路结果');
    eq(f.hub.markdownPicturePending.size, 0, '合并完成后清理');
  }
  {
    const f = fixture(Hub);
    const gates = [deferred(), deferred(), deferred(), deferred()];
    for (const gate of gates) { f.hooks.bytes.push(() => gate.promise); }
    const pending = [];
    for (let i = 1; i <= 4; i++) {
      pending.push(f.hub.readMarkdownPicture('s', 7, 'ev-60', 'shots/p' + i + '.png'));
    }
    const fifth = f.hub.readMarkdownPicture('s', 7, 'ev-60', 'shots/p5.png');
    await tick();
    eq(f.calls.stat, 4, '在途上限前 4 项进入读取');
    eq(f.calls.bytes, 4, '在途上限阻止第 5 项读取');
    const sameFifth = f.hub.readMarkdownPicture('s', 7, 'ev-60', 'shots/p5.png');
    eq(f.hub.markdownPictureQueue.length,1,'同图排队合并');
    for (let i = 0; i < gates.length; i++) { gates[i].resolve(PNG); }
    eq(await fifth,pngUri(PNG),'第 5 项获得槽位后自动加载');
    eq(await sameFifth,pngUri(PNG),'复用排队结果');
    eq(f.calls.bytes,5,'只发起五次读取');
    const results = await Promise.all(pending);
    for (let i = 0; i < results.length; i++) { eq(results[i], pngUri(PNG), '上限内第 ' + (i + 1) + ' 项成功'); }
    eq(f.hub.markdownPicturePending.size, 0, '上限内全部完成后清理');
  }

  {
    const f=fixture(Hub);
    const gates=Array.from({length:4},()=>deferred());
    gates.forEach(g=>f.hooks.bytes.push(()=>g.promise));
    const requests=Array.from({length:5},(_,i)=>f.hub.readMarkdownPicture('s',7,'ev-60','shots/p'+(i+1)+'.png'));
    await tick();
    f.hub.selectedSessionId='other';
    gates.forEach(g=>g.resolve(PNG));
    same(await Promise.all(requests),Array(5).fill(''),'失效排队项不应启动');
    eq(f.calls.bytes,4,'切会话后未继续读取');
    eq(f.hub.markdownPictureActive,0,'归还所有槽位');
    eq(f.hub.markdownPictureQueue.length,0,'等待队列释放');
  }
  // 切会话、换主机、失活、消息失效后不可继续交付结果。
  {
    const changes = [
      ['切会话', h => { h.selectedSessionId = 'other'; }],
      ['换主机', h => { h.hostRevision++; }],
      ['切远端主机', h => { h.mobileHostId = 'remote-2'; }],
      ['失去鉴权', h => { h.unaryReady = false; }],
      ['退出手机隔离', h => { h.mobileAttachmentScoped = false; }],
      ['活动对象更换', h => { h.activity = { id: 'other-owner' }; }],
      ['工作区根变化', h => { h.sessions[0].raw.projections.values.workingDirectory = '/elsewhere'; }],
      ['子代理标识出现', h => { h.selectedSubagentParentId = 'parent'; }],
      ['消息移除', h => { h.trajectoryList = h.trajectoryList.filter(item => item.id !== 'ev-12'); }],
      ['消息变为流式', h => { h.trajectoryList.find(item => item.id === 'ev-12').streaming = true; }],
      ['消息正文变更', h => { h.trajectoryList.find(item => item.id === 'ev-12').body = '无图'; }]
    ];
    for (const [label, change] of changes) {
      const f = fixture(Hub);
      const gate = deferred();
      f.hooks.bytes.push(() => gate.promise);
      const first = f.hub.readMarkdownPicture('s', 7, 'ev-12', 'shots/a.png');
      const second = label === '切会话' ? f.hub.readMarkdownPicture('s', 7, 'ev-12', 'shots/a.png') : undefined;
      await tick();
      eq(f.calls.bytes, 1, '失效前已进入读取 ' + label);
      change(f.hub);
      f.hub.markdownPicturePending.clear();
      eq(f.hub.markdownPicturePending.size, 0, '失效清理在途表 ' + label);
      gate.resolve(PNG);
      eq(await first, '', '失效后在途结果被丢弃 ' + label);
      if (second !== undefined) { eq(await second, '', '失效后合并等待者也丢弃 ' + label); }
      await tick();
      eq(f.hub.markdownPicturePending.size, 0, '失效后无残留 ' + label);
    }
  }
  {
    // readPreviewPicture：仅当前工作区 Markdown 预览的本地只读图片。
    {
      const f = previewFixture(Hub);
      f.files.set('shots/e.jpeg', { version: 'v1', bytes: JPEG });
      f.files.set('shots/预览 (2).png', f.files.get('shots/a.png'));
      f.hub.outboxList = [{ id: 'outbox' }];
      f.hub.attachmentList = [{ name: 'draft' }];
      const beforeText = JSON.stringify(f.hub.trajectoryList);
      eq(await f.hub.readPreviewPicture(f.page, 'shots/a.png'), pngUri(PNG), '预览 PNG');
      eq(await f.hub.readPreviewPicture(f.page, 'shots/b.jpg'), jpegUri(JPEG), '预览 JPG');
      eq(await f.hub.readPreviewPicture(f.page, 'shots/e.jpeg'), jpegUri(JPEG), '预览 JPEG');
      eq(await f.hub.readPreviewPicture(f.page, 'shots/c.gif'), gifUri(GIF89), '预览 GIF89a');
      eq(await f.hub.readPreviewPicture(f.page, 'shots/g87.gif'), gifUri(GIF87), '预览 GIF87a');
      eq(await f.hub.readPreviewPicture(f.page, 'shots/d.webp'), webpUri(WEBP), '预览 WEBP');
      eq(await f.hub.readPreviewPicture(f.page, 'shots/预览 (2).png'), pngUri(PNG), '预览相对安全中文路径');
      eq(f.calls.stat, 14, '预览每次读取前后各 stat');
      eq(f.calls.bytes, 7, '预览每次只读一次字节');
      eq(f.calls.streams, 0, '预览图片不打开变更流');
      same(f.calls.other, [], '预览图片无其他 RPC');
      same(f.calls.lastBytes, {
        scope: 's', path: 'shots/预览 (2).png', absolutePath: '/sandbox/project/shots/预览 (2).png',
        version: 'v1', bytes: PNG.length
      }, '预览携带当前工作区身份');
      eq(f.hub.fileBrowser, f.browser, '预览不替换浏览器实例');
      eq(f.hub.fileBrowser.preview, f.page, '预览不替换预览页');
      eq(f.browserState.valid, true, '预览不使浏览器失效');
      eq(f.hub.outboxList.length, 1, '预览不触碰待发队列');
      eq(f.hub.attachmentList.length, 1, '预览不触碰附件草稿');
      eq(JSON.stringify(f.hub.trajectoryList), beforeText, '预览不写入轨迹');
      eq(f.hub.markdownPicturePending.size, 0, '预览完成后无在途残留');
      eq(f.hub.markdownPictureActive, 0, '预览完成后归还槽位');
      eq(f.hub.markdownPictureQueue.length, 0, '预览完成后队列为空');
    }

    {
      const kinds = [['文本预览', 'text'], ['代码预览', 'code'], ['图片预览', 'image'],
        ['二进制预览', 'binary'], ['过大预览', 'too_large']];
      for (const [label, kind] of kinds) {
        const f = previewFixture(Hub);
        f.page.kind = kind;
        eq(await f.hub.readPreviewPicture(f.page, 'shots/a.png'), '', '预览拒绝 ' + label);
        eq(f.calls.stat, 0, '预览拒绝不发起 RPC ' + label);
      }
      for (const [label, change] of [['带说明', { note: '无法预览' }], ['已截断', { truncated: true }]]) {
        const f = previewFixture(Hub);
        Object.assign(f.page, change);
        eq(await f.hub.readPreviewPicture(f.page, 'shots/a.png'), '', '预览拒绝 ' + label);
        eq(f.calls.stat, 0, '预览拒绝不发起 RPC ' + label);
      }
      const f = previewFixture(Hub);
      eq(await f.hub.readPreviewPicture(pagePreview({ path: 'docs/other.md' }), 'shots/a.png'), '',
        '预览拒绝非当前预览对象');
      eq(f.calls.stat, 0, '预览非当前对象不发起 RPC');
      const missing = fixture(Hub);
      eq(await missing.hub.readPreviewPicture(pagePreview(), 'shots/a.png'), '', '预览拒绝无浏览器');
      eq(missing.calls.stat, 0, '预览无浏览器不发起 RPC');
      const invalid = previewFixture(Hub);
      invalid.browserState.valid = false;
      eq(await invalid.hub.readPreviewPicture(invalid.page, 'shots/a.png'), '', '预览拒绝失效浏览器');
      eq(invalid.calls.stat, 0, '预览失效浏览器不发起 RPC');
      const scoped = previewFixture(Hub);
      scoped.browser.scope = 'other';
      eq(await scoped.hub.readPreviewPicture(scoped.page, 'shots/a.png'), '', '预览拒绝作用域不一致');
      eq(scoped.calls.stat, 0, '预览作用域不一致不发起 RPC');
      const switched = previewFixture(Hub, f => { f.hub.selectedSessionId = 'other'; });
      eq(await switched.hub.readPreviewPicture(switched.page, 'shots/a.png'), '', '预览拒绝选中会话不一致');
      eq(switched.calls.stat, 0, '预览选中会话不一致不发起 RPC');
    }

    {
      const f = previewFixture(Hub);
      for (const path of ['', '/shots/a.png', '../outside.png', 'shots/../a.png', 'shots\\a.png',
        'C:/workspace/shots/a.png', './shots/a.png', 'shots//a.png', 'shots/a.png?x=1', 'shots/a.png*',
        'shots/ a.png', 'shots/a.png ', 'shots/a.', 'shots/\u0000a.png', '/sandbox/project/shots/a.png']) {
        eq(await f.hub.readPreviewPicture(f.page, path), '', '预览拒绝越界路径 ' + JSON.stringify(path));
      }
      for (const path of ['shots/fake.svg', 'shots/fake.txt', 'shots/fake.bmp', 'shots/fake.avif',
        'shots/fake', 'shots/fake.md']) {
        f.files.set(path, { version: 'v1', bytes: PNG });
        eq(await f.hub.readPreviewPicture(f.page, path), '', '预览拒绝扩展名 ' + path);
      }
      eq(f.calls.stat, 0, '预览非法路径与扩展名不发起 RPC');
    }

    {
      const cases = [
        ['未鉴权', f => { f.hub.unaryReady = false; }],
        ['未手机隔离', f => { f.hub.mobileAttachmentScoped = false; }],
        ['远端主机', f => { f.hub.mobileHostId = 'remote-1'; }],
        ['子代理父标识', f => { f.hub.selectedSubagentParentId = 'parent'; }],
        ['会话变子代理', f => { f.hub.sessions.find(row => row.id === 's').origin = 'subagent'; }],
        ['工作区根非法', f => { f.hub.sessions.find(row => row.id === 's').raw.projections.values.workingDirectory = '/'; }]
      ];
      for (const [label, change] of cases) {
        const f = previewFixture(Hub, change);
        eq(await f.hub.readPreviewPicture(f.page, 'shots/a.png'), '', '预览拒绝上下文 ' + label);
        eq(f.calls.stat, 0, '预览上下文拒绝不发起 RPC ' + label);
      }
      const sub = previewFixture(Hub, f => {
        f.hub.selectedSessionId = 'sub';
        f.browser.scope = 'sub';
      });
      eq(await sub.hub.readPreviewPicture(sub.page, 'shots/a.png'), '', '预览拒绝子代理会话');
      eq(sub.calls.stat, 0, '预览子代理会话不发起 RPC');
    }

    {
      const f = previewFixture(Hub);
      f.hooks.stat.push(() => fail('workspace-file/not-found'));
      eq(await f.hub.readPreviewPicture(f.page, 'shots/a.png'), '', '预览 stat 失败');
      eq(f.calls.bytes, 0, '预览 stat 失败不读字节');
      f.hooks.stat.push(() => ok({ version: 'v1', absolutePath: '/outside/shots/a.png', bytes: PNG.length }));
      eq(await f.hub.readPreviewPicture(f.page, 'shots/a.png'), '', '预览绝对路径越界');
      f.hooks.stat.push(() => ok({ version: '', absolutePath: '/sandbox/project/shots/a.png', bytes: PNG.length }));
      eq(await f.hub.readPreviewPicture(f.page, 'shots/a.png'), '', '预览缺失版本');
      f.hooks.stat.push(() => ok({ version: 'v1', absolutePath: '/sandbox/project/shots/a.png', bytes: MAX + 1 }));
      eq(await f.hub.readPreviewPicture(f.page, 'shots/a.png'), '', '预览超过 6MiB stat');
      eq(f.calls.bytes, 0, '预览越界或身份失败不读字节');
      const over = previewFixture(Hub);
      eq(await over.hub.readPreviewPicture(over.page, 'shots/over.png'), '', '预览超过 6MiB 文件');
      eq(over.calls.bytes, 0, '预览超限不读字节');
      eq(over.calls.stat, 1, '预览超限在读取前拒绝');

      f.hooks.bytes.push(() => undefined);
      eq(await f.hub.readPreviewPicture(f.page, 'shots/a.png'), '', '预览字节读取失败');
      f.hooks.bytes.push(() => PNG.slice(0, PNG.length - 1));
      eq(await f.hub.readPreviewPicture(f.page, 'shots/a.png'), '', '预览字节长度过短');
      f.hooks.bytes.push(() => { throw new Error('boom'); });
      eq(await f.hub.readPreviewPicture(f.page, 'shots/a.png'), '', '预览字节读取抛错');

      for (const [label, value] of [
        ['版本', { version: 'v2', absolutePath: '/sandbox/project/shots/a.png', bytes: PNG.length }],
        ['长度', { version: 'v1', absolutePath: '/sandbox/project/shots/a.png', bytes: PNG.length + 1 }],
        ['路径', { version: 'v1', absolutePath: '/sandbox/project/shots/b.jpg', bytes: PNG.length }]
      ]) {
        const changed = previewFixture(Hub);
        changed.hooks.stat.push(null, () => ok(value));
        eq(await changed.hub.readPreviewPicture(changed.page, 'shots/a.png'), '', '预览读后复核拒绝 ' + label);
        eq(changed.calls.bytes, 1, '预览读后复核仍已读取一次 ' + label);
      }
    }

    {
      const changes = [
        ['关闭预览', f => { f.browser.preview = undefined; }],
        ['切换预览', f => { f.browser.preview = pagePreview({ path: 'docs/other.md' }); }],
        ['浏览器失效', f => { f.browserState.valid = false; }],
        ['更换浏览器', f => { f.hub.fileBrowser = { scope: 's', preview: f.page, valid: () => true }; }],
        ['关闭浏览器', f => { f.hub.fileBrowser = undefined; }],
        ['浏览器作用域变化', f => { f.browser.scope = 'other'; }],
        ['切会话', f => { f.hub.selectedSessionId = 'other'; }],
        ['换连接', f => { f.hub.conn = { other: true }; }],
        ['活动对象更换', f => { f.hub.activity = { id: 'other-owner' }; }],
        ['换主机', f => { f.hub.hostRevision++; }],
        ['切远端主机', f => { f.hub.mobileHostId = 'remote-2'; }],
        ['失去鉴权', f => { f.hub.unaryReady = false; }],
        ['退出手机隔离', f => { f.hub.mobileAttachmentScoped = false; }],
        ['子代理标识出现', f => { f.hub.selectedSubagentParentId = 'parent'; }],
        ['工作区根变化', f => {
          f.hub.sessions.find(row => row.id === 's').raw.projections.values.workingDirectory = '/elsewhere';
        }],
        ['会话变为子代理', f => { f.hub.sessions.find(row => row.id === 's').origin = 'subagent'; }]
      ];
      for (const [label, change] of changes) {
        const f = previewFixture(Hub);
        const gate = deferred();
        f.hooks.bytes.push(() => gate.promise);
        const first = f.hub.readPreviewPicture(f.page, 'shots/a.png');
        await tick();
        eq(f.calls.bytes, 1, '预览失效前已进入读取 ' + label);
        change(f);
        gate.resolve(PNG);
        eq(await first, '', '预览失效后丢弃结果 ' + label);
        await tick();
        eq(f.hub.markdownPictureActive, 0, '预览失效后归还槽位 ' + label);
        eq(f.hub.markdownPictureQueue.length, 0, '预览失效后队列为空 ' + label);
      }
    }

    {
      const f = previewFixture(Hub);
      const gates = [deferred(), deferred(), deferred(), deferred()];
      for (const gate of gates) { f.hooks.bytes.push(() => gate.promise); }
      const pending = [];
      for (let i = 1; i <= 4; i++) {
        pending.push(f.hub.readPreviewPicture(f.page, 'shots/p' + i + '.png'));
      }
      const fifth = f.hub.readPreviewPicture(f.page, 'shots/p5.png');
      await tick();
      eq(f.calls.stat, 4, '预览并发上限前 4 项进入读取');
      eq(f.calls.bytes, 4, '预览上限阻止第 5 项读取');
      for (const gate of gates) { gate.resolve(PNG); }
      eq(await fifth, pngUri(PNG), '预览第 5 项获得槽位后成功');
      const results = await Promise.all(pending);
      for (let i = 0; i < results.length; i++) {
        eq(results[i], pngUri(PNG), '预览上限内第 ' + (i + 1) + ' 项成功');
      }
      eq(f.calls.bytes, 5, '预览只发起五次读取');
      eq(f.hub.markdownPictureActive, 0, '预览并发完成后归还槽位');
      eq(f.hub.markdownPictureQueue.length, 0, '预览并发完成后队列为空');
    }
    {
      const f = previewFixture(Hub);
      const gates = Array.from({ length: 4 }, () => deferred());
      gates.forEach(gate => f.hooks.bytes.push(() => gate.promise));
      const requests = Array.from({ length: 5 }, (_, i) =>
        f.hub.readPreviewPicture(f.page, 'shots/p' + (i + 1) + '.png'));
      await tick();
      f.browser.preview = pagePreview({ path: 'docs/other.md' });
      gates.forEach(gate => gate.resolve(PNG));
      same(await Promise.all(requests), Array(5).fill(''), '预览失效排队项不应启动');
      eq(f.calls.bytes, 4, '预览失效后未继续读取');
      eq(f.hub.markdownPictureActive, 0, '预览排队失效后归还槽位');
      eq(f.hub.markdownPictureQueue.length, 0, '预览排队失效后释放队列');
    }
  }
  return total;
}

const count = await verify();
console.log('基础用例通过: ' + count + ' 项');

if (process.argv.includes('--self-test')) {
  const mutations = [
    [hub, browser, '!/^ev-\\d+$/.test(messageId)', 'false', '非 ev-数字 id'],
    [hub, browser, 'item.internal || item.streaming || item.body.length === 0', 'false || false || item.body.length === 0', '内部或流式消息'],
    [hub, browser, 'return markdownBodyHasImage(item.body, path, root) ? item : undefined;', 'return item;', '正文无 Markdown 图片'],
    [hub, browser, 'if (!this.mobileAttachmentScoped || this.mobileHostId.length !== 0 || !this.unaryReady ||\n      this.hostRevision !== host || this.selectedSessionId !== session || this.selectedSubagentParentId.length !== 0 ||',
      'if (!this.mobileAttachmentScoped || !this.unaryReady ||\n      this.hostRevision !== host || this.selectedSessionId !== session || this.selectedSubagentParentId.length !== 0 ||', '远端主机未拒绝'],
    [hub, browser, 'this.hostRevision !== host || this.selectedSessionId !== session', 'this.selectedSessionId !== session', '主机世代未校验'],
    [hub, browser, 'this.hostRevision !== host || this.selectedSessionId !== session', 'this.hostRevision !== host', '选中会话未校验'],
    [hub, browser, 'this.activity !== owner || this.conn !== conn || root.length <= 1 || root !== this.fileRootFor(session) ||',
      'this.conn !== conn || root.length <= 1 || root !== this.fileRootFor(session) ||', '活动对象未校验'],
    [hub, browser, '!this.trajectoryList.includes(message)', 'false', '原消息对象失效未校验'],
    [hub, browser, 'MARKDOWN_PICTURE_MAX_BYTES: number = 6 * 1024 * 1024;', 'MARKDOWN_PICTURE_MAX_BYTES: number = 7 * 1024 * 1024;', '6MiB 上限'],
    [hub, browser, 'const pending: MarkdownPicturePendingEntry | undefined = this.markdownPicturePending.get(key);\n      if (pending !== undefined) {',
      'const pending: MarkdownPicturePendingEntry | undefined = this.markdownPicturePending.get(key);\n      if (false) {', '并发合并未复用'],
    [hub, browser, 'this.markdownPictureActive >= MARKDOWN_PICTURE_MAX_PENDING', 'false', '并发上限缺失'],
    [hub, browser, 'expected.bytes > maxBytes) { return \'\'; }', 'false) { return \'\'; }', '读取前大小上限缺失'],
    [hub, browser, 'data.byteLength !== expected.bytes) { return \'\'; }', 'false) { return \'\'; }', '字节长度未核对'],
    [hub, browser, 'if (!this.valid() || !finalStat.version || finalStat.version !== expected.version ||', 'if (!this.valid() || !finalStat.version || false ||', '读后版本未复核'],
    [hub, browser, 'raw[7] === 0x0a) { return \'png\'; }', 'true) { return \'png\'; }', 'PNG 魔数不完整'],
    [hub, browser, 'normalPath(absolutePath) !== this.root + \'/\' + path', 'false', 'Host 绝对路径身份未校验']
  ];
  for (const [hubSource, impl, from, to, label] of mutations) {
    const inHub = hubSource.split(from).length - 1;
    const inImpl = impl.split(from).length - 1;
    assert.equal(inHub + inImpl, 1, '变异锚点必须在真实源码中唯一: ' + from);
    const nextHub = inHub === 1 ? hubSource.replace(from, to) : hubSource;
    const nextImpl = inImpl === 1 ? impl.replace(from, to) : impl;
    await assert.rejects(verify(nextHub, nextImpl), assert.AssertionError, '未检出变异: ' + label);
    console.log('检出变异: ' + label);
  }
  console.log('self-test 通过: ' + mutations.length + ' 个真实源码变异均被检出');
}