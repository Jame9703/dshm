#!/usr/bin/env node
/** 手机端 Office 文档定位校验。在内存中执行真实 MobileRevealModel、MobileFileLink 与 JsonValue，不读取设备或真实文件。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const files = {
  model: 'phone/src/main/ets/mobile/MobileRevealModel.ets',
  links: 'phone/src/main/ets/mobile/MobileFileLink.ets',
  json: 'connection/src/main/ets/protocol/JsonValue.ets'
};
const sources = { model: read(files.model), links: read(files.links), json: read(files.json) };
const trajectory = read('appstate/src/main/ets/model/Trajectory.ets');

function readEnum(text, name) {
  const match = text.match(new RegExp('export enum ' + name + ' \\{([^}]+)\\}'));
  assert(match, '缺少枚举 ' + name);
  return Object.fromEntries([...match[1].matchAll(/(\w+) = '([^']+)'/g)].map(m => [m[1], m[2]]));
}
const ToolState = readEnum(trajectory, 'ToolState');
const TrajectoryKind = readEnum(trajectory, 'TrajectoryKind');

function buildCode(parts) {
  return [parts.json, parts.links, parts.model,
    '({ officeTarget, officePage, officeReference, officeCaption, documentWindow, isOfficePageOverflow })'].join('\n')
    .replace(/^import .*;$/gm, '')
    .replaceAll('export ', '');
}

const plain = value => { assert.notEqual(value, undefined, '期望结果不应为 undefined'); return JSON.parse(JSON.stringify(value)); };

function verify(parts = sources) {
  assert.doesNotMatch(parts.model, /@ohos|fileIo|readFile|fs\.|fetch\(|openExternalUrl|sendPrompt/, 'Office 定位模型不得触碰设备或文件');
  assert.doesNotMatch(parts.links, /@ohos|fileIo|fs\.|fetch\(|openExternalUrl|sendPrompt/, '文件链接模块不得触碰设备或文件');
  const api = runInNewContext(stripTypeScriptTypes(buildCode(parts)), { ToolState, TrajectoryKind });
  for (const name of ['officeTarget', 'officePage', 'officeReference', 'officeCaption', 'documentWindow', 'isOfficePageOverflow']) {
    assert.equal(typeof api[name], 'function', '缺少 ' + name);
  }
  const workspace = '/data/工作 区';
  const docPath = workspace + '/报告.docx';
  const args = (extra = {}) => Object.assign({ path: docPath, anchor: 'p1', quote: '引用', note: '说明' }, extra);
  const argsText = value => typeof value === 'string' ? value : JSON.stringify(value);
  const item = (overrides = {}, toolArgs = args()) => Object.assign({
    id: 'ev-call-c1', callId: 'c1', toolName: 'doc_reveal', kind: TrajectoryKind.TOOL,
    toolState: ToolState.SUCCESS, toolCallTurn: 1, toolSuccessTurn: 1,
    toolArgs: argsText(toolArgs), toolOutput: ''
  }, overrides);
  const target = (it, root = workspace) => api.officeTarget(it, root);
  const manual = (it, root = workspace) => api.officeTarget(it, root, true);
  const windowOf = (raw, anchor = '', requested = 0) => api.documentWindow(raw, anchor, requested);
  const winRaw = (extra = {}) => Object.assign({
    ok: true, pageSize: 20, items: [entry({ id: 'p1-a' })], page: 0, pages: 1, total: 1,
    version: 'a'.repeat(64)
  }, extra);
  const entry = (extra = {}) => Object.assign({ id: 'p1-a', label: '段落一', value: '内容' }, extra);
  const page = (overrides = {}) => Object.assign({ ok: true, pageSize: 20, items: [entry()] }, overrides);
  const parsePage = (raw, anchor = '') => api.officePage(raw, anchor);
  const reference = (value, path = docPath, id = 'p1') => api.officeReference(path, { id: id, label: '标签', value: value });

  // 真工具成功、字段与裁剪边界
  assert.deepEqual(plain(target(item())), { path: docPath, anchor: 'p1', quote: '引用', note: '说明' });
  assert.deepEqual(plain(target(item({}, args({ path: workspace + '/sub/DECK.PPTX', anchor: ' p1 ' })))),
    { path: workspace + '/sub/DECK.PPTX', anchor: 'p1', quote: '引用', note: '说明' });
  assert.deepEqual(plain(target(item({}, args({ path: workspace + '/表.XLSX', anchor: '', quote: undefined, note: 7 })))),
    { path: workspace + '/表.XLSX', anchor: '', quote: '', note: '' });
  assert.deepEqual(plain(target(item({}, args({ path: workspace + '/子目录/报告.docx' })))).path, workspace + '/子目录/报告.docx');
  const limited = target(item({}, args({ quote: 'q'.repeat(1001), note: 'n'.repeat(501) })));
  assert(limited);
  assert.equal(limited.quote, 'q'.repeat(1000));
  assert.equal(limited.note, 'n'.repeat(500));
  const anchor300 = 'a'.repeat(300);
  assert.equal(target(item({}, args({ anchor: anchor300 }))).anchor, anchor300);
  assert.equal(target(item({}, { path: docPath })).anchor, '');
  const otherTurn = target(item({ toolCallTurn: 2, toolSuccessTurn: 2 }));
  assert(otherTurn);
  assert.equal(otherTurn.path, docPath);
  assert.equal(target(item({ toolDiffStatus: 'none' })).path, docPath);

  // 工具错误状态、错误工具名与非法轨迹
  for (const state of [ToolState.FAILED, ToolState.RUNNING, ToolState.PENDING, ToolState.REJECTED, undefined]) {
    assert.equal(target(item({ toolState: state })), undefined, '错误工具状态 ' + state);
  }
  for (const kind of [TrajectoryKind.MESSAGE, TrajectoryKind.REASONING, TrajectoryKind.SUBAGENT, undefined]) {
    assert.equal(target(item({ kind })), undefined, '非工具轨迹 ' + kind);
  }
  for (const name of ['doc_read', 'read', 'doc_reveal ', 'DOC_REVEAL', '', undefined]) {
    assert.equal(target(item({ toolName: name })), undefined, '错误工具名 ' + name);
  }
  assert.equal(target(item({ callId: '' })), undefined);
  assert.equal(target(item({ callId: undefined })), undefined);
  assert.equal(target(item({ id: 'ev-call-c2' })), undefined);
  assert.equal(target(item({ id: 'ev-call-c1-extra' })), undefined);
  assert.equal(target(item({ id: undefined })), undefined);
  assert.equal(target(item({ id: 'wrong-c1' })), undefined);

  // 错误 turn、嵌套调用
  assert.equal(target(item({ toolCallTurn: '' })), undefined);
  assert.equal(target(item({ toolCallTurn: undefined })), undefined);
  assert.equal(target(item({ toolSuccessTurn: 2 })), undefined);
  assert.equal(target(item({ toolSuccessTurn: '' })), undefined);
  assert.equal(target(item({ toolSuccessTurn: undefined })), undefined);
  assert.equal(target(item({ toolDiffStatus: 'nested' })), undefined);

  // 越界与非法路径
  const rejectedPaths = [
    '报告.docx', './报告.docx', 'docs/报告.docx', '/tmp/报告.docx',
    '/data/工作 区-copy/报告.docx', workspace + '-副本/报告.docx',
    workspace + '/../秘密.docx', workspace + '//报告.docx',
    workspace + '/目录//报告.docx', workspace + '/%2e%2e/x.docx', workspace + '/a%2Fb.docx',
    workspace + '/a\\b.docx', workspace + '/a\u0000b.docx', workspace + '/a\nb.docx',
    workspace + '/a\u202eb.docx', workspace + '/报告.pdf', workspace + '/报告.doc', workspace + '/报告.ppt',
    workspace + '/报告.docx.bak', workspace + '/报告', workspace + '/..'
  ];
  for (const path of rejectedPaths) {
    assert.equal(target(item({}, args({ path: path }))), undefined, '应拒绝路径 ' + path);
  }
  for (const root of ['', '/', '../root', '/data/../data', 'file:///data']) {
    assert.equal(target(item(), root), undefined, '无效工作区 ' + root);
  }

  // 恶意 anchor 与非字符串参数
  const badAnchors = ['a\nb', 'a\rb', 'a\tb', '\u0000', '\u001f', '\u007f', '\u009f',
    'a\u2028x', 'a\u2029b', '\u202e', '\u2066', '\u2069', 'a'.repeat(301)];
  for (const anchor of badAnchors) {
    assert.equal(target(item({}, args({ anchor }))), undefined, '应拒绝锚点 ' + JSON.stringify(anchor));
  }
  for (const anchor of [1, true, null, [], {}]) {
    assert.equal(target(item({}, args({ anchor }))), undefined, '应拒绝非字符串锚点 ' + String(anchor));
  }
  assert.equal(target(item({}, args({ path: 123 }))), undefined, '非字符串路径');
  for (const field of ['quote', 'note']) {
    const result = target(item({}, args({ [field]: 99 })));
    assert(result);
    assert.equal(result[field], '', '非字符串 ' + field);
  }
  for (const raw of ['', 'not json', '[]', 'null', '{"path":', '{"output":"path"}', 'cat a']) {
    assert.equal(target(item({ toolArgs: raw })), undefined, '非法参数 ' + raw);
  }

  // 分页空结果、结构上限与条目校验
  assert.deepEqual(plain(parsePage(page())), { items: [{ id: 'p1-a', label: '段落一', value: '内容' }], focus: -1 });
  const multi = parsePage(page({ items: [entry(), entry({ id: 'p1-b', label: '段落二', value: '第二段' })], focus: 'p1-b' }));
  assert.deepEqual(plain(multi), {
    items: [{ id: 'p1-a', label: '段落一', value: '内容' }, { id: 'p1-b', label: '段落二', value: '第二段' }],
    focus: 1
  });
  assert.equal(parsePage(page({ focus: 'p1-a' })).focus, 0);
  assert.deepEqual(plain(parsePage(page({ items: [] }))), { items: [], focus: -1 });
  assert.equal(parsePage(page({ anchor: 'docx:p:1', focus: 'docx:p:10', items: [entry({ id: 'docx:p:10' })] }), 'docx:p:1'), undefined);
  const twenty = Array.from({ length: 20 }, (_, i) => entry({ id: 'id-' + i, value: 'v' + i }));
  assert.equal(parsePage(page({ items: twenty })).items.length, 20);
  assert.equal(parsePage(page({ items: twenty.concat([entry({ id: 'id-20' })]) })), undefined);
  assert.equal(parsePage(page({ items: twenty.slice(0, 19).concat([entry({ id: 'id-0', value: '重复' })]) })), undefined);
  for (const raw of [undefined, null, {}, page({ ok: false }), page({ ok: 'true' }), page({ ok: undefined }),
    page({ pageSize: 19 }), page({ pageSize: 21 }), page({ pageSize: '20' }), page({ pageSize: undefined }),
    page({ items: undefined }), page({ items: {} }), page({ items: 'x' })]) {
    assert.equal(parsePage(raw), undefined, '非法分页结构');
  }

  // 锚点匹配
  assert.equal(parsePage(page({ anchor: 'p1', focus: 'p1-a' }), 'p1').focus, 0);
  assert.equal(parsePage(page({ anchor: 'p1', focus: 'p1-extra', items: [entry({ id: 'p1-extra' })] }), 'p1').focus, 0);
  assert.equal(parsePage(page({ anchor: 'p2', focus: 'p1-a' }), 'p1'), undefined);
  assert.equal(parsePage(page({ focus: 'p1-a' }), 'p1'), undefined);
  assert.equal(parsePage(page({ anchor: 'p1', focus: 'p2-a', items: [entry({ id: 'p2-a' })] }), 'p1'), undefined);
  assert.equal(parsePage(page({ anchor: 'p1', focus: 'z-p1', items: [entry({ id: 'z-p1' })] }), 'p1'), undefined);
  assert.equal(parsePage(page({ anchor: 'p1', focus: 'p1-a' }), '').focus, 0);
  assert.equal(parsePage(page({ anchor: 'p1', items: [] }), 'p1'), undefined);
  assert.equal(parsePage(page({ items: [], focus: 'p1' }), ''), undefined);
  assert.equal(parsePage(page({ focus: 'missing' }), ''), undefined);
  assert.equal(parsePage(page({ anchor: 'p1\u0000', focus: 'p1-a' }), 'p1'), undefined);

  // 旧版只读分页与分片后缀：doc:p:0 / ppt:s:1 可定位到 :n 分片
  const legacyChunk = parsePage(page({
    anchor: 'doc:p:0', focus: 'doc:p:0:1',
    items: [entry({ id: 'doc:p:0:0', label: 'Paragraph 1', value: '前', readOnly: true }),
      entry({ id: 'doc:p:0:1', label: 'Paragraph 1', value: '正文', readOnly: true })]
  }), 'doc:p:0');
  assert.deepEqual(plain(legacyChunk), {
    items: [
      { id: 'doc:p:0:0', label: 'Paragraph 1', value: '前', readOnly: true },
      { id: 'doc:p:0:1', label: 'Paragraph 1', value: '正文', readOnly: true }
    ],
    focus: 1
  });
  const pptChunk = parsePage(page({
    anchor: 'ppt:s:1', focus: 'ppt:s:1:2',
    items: [entry({ id: 'ppt:s:1:1', label: 'Slide 1', value: '一', readOnly: true }),
      entry({ id: 'ppt:s:1:2', label: 'Slide 1', value: '二', readOnly: true })]
  }), 'ppt:s:1');
  assert(pptChunk && pptChunk.focus === 1);
  assert.equal(parsePage(page({ anchor: 'doc:p:0', focus: 'doc:p:01', items: [entry({ id: 'doc:p:01' })] }), 'doc:p:0'), undefined);
  assert.equal(parsePage(page({ anchor: 'ppt:s:1', focus: 'ppt:s:10', items: [entry({ id: 'ppt:s:10' })] }), 'ppt:s:1'), undefined);
  assert.equal(parsePage(page({ items: [entry({ id: 'doc:p:0:1' }), entry({ id: 'doc:p:0:1' })] })), undefined);
  const readOnlyEntries = parsePage(page({ truncated: true, items: [
    entry({ id: 'doc:p:0', label: 'Paragraph 1', value: '正文', readOnly: false }),
    entry({ id: 'ppt:s:1', label: 'Slide 1', value: '大纲' })] }));
  assert(readOnlyEntries);
  assert.equal(readOnlyEntries.items[0].readOnly, true);
  assert.equal(readOnlyEntries.items[1].readOnly, undefined);
  const readOnlyWindow = windowOf(winRaw({ version: 'c'.repeat(64), items: [
    entry({ id: 'doc:p:0:1', label: 'Paragraph 1', value: '正文', readOnly: true })],
    anchor: 'doc:p:0', focus: 'doc:p:0:1' }), 'doc:p:0', 9);
  assert(readOnlyWindow && readOnlyWindow.focus === 0 && readOnlyWindow.items[0].readOnly === true);

  // 重复 id、长度与标签裁剪
  assert.equal(parsePage(page({ items: [entry(), entry()] })), undefined);
  assert.equal(parsePage(page({ items: [entry({ id: 'p1-a' }), entry({ id: 'p1-a', value: '别的' })] })), undefined);
  for (const badEntry of [null, 'x', 5, [], entry({ id: '' }), entry({ id: undefined }), entry({ id: 3 }),
    entry({ id: 'a\nb' }), entry({ id: 'a\u202eb' }), entry({ id: 'i'.repeat(301) }),
    entry({ value: undefined }), entry({ value: null }), entry({ value: 1 }), entry({ value: [] }),
    entry({ value: 'v'.repeat(8193) })]) {
    assert.equal(parsePage(page({ items: [badEntry] })), undefined, '应拒绝条目 ' + JSON.stringify(badEntry));
  }
  assert.equal(parsePage(page({ items: [entry({ id: 'i'.repeat(300) })] })).items[0].id.length, 300);
  assert.equal(parsePage(page({ items: [entry({ value: '' })] })).items[0].value, '');
  assert.equal(parsePage(page({ items: [entry({ value: 'v'.repeat(8192) })] })).items[0].value.length, 8192);
  assert.equal(parsePage(page({ items: [entry({ label: '标'.repeat(301) })] })).items[0].label, '标'.repeat(300));
  assert.equal(parsePage(page({ items: [entry({ label: undefined, id: 'x' })] })).items[0].label, '');

  // 引用格式、400 字上限、换行与 emoji 截断
  assert.equal(reference('第一行\n第二行'), '[文档引用] /data/工作 区/报告.docx#p1\n> 第一行\n> 第二行\n');
  assert.equal(reference('a\r\nb\rc'), '[文档引用] /data/工作 区/报告.docx#p1\n> a\n> b\n> c\n');
  assert.equal(reference('a\r\n\r\nb'), '[文档引用] /data/工作 区/报告.docx#p1\n> a\n> \n> b\n');
  assert.equal(reference(''), '[文档引用] /data/工作 区/报告.docx#p1\n');
  assert.equal(reference('  \n\t  '), '[文档引用] /data/工作 区/报告.docx#p1\n');
  assert.equal(reference('  hi  '), '[文档引用] /data/工作 区/报告.docx#p1\n> hi\n');
  assert.equal(reference('\n hi \n'), '[文档引用] /data/工作 区/报告.docx#p1\n> hi\n');
  assert.equal(api.officeReference('/x/a.docx', { id: 'k-2', label: '标签', value: 'v' }),
    '[文档引用] /x/a.docx#k-2\n> v\n');
  const chars400 = '甲'.repeat(400);
  assert.equal(reference(chars400), '[文档引用] /data/工作 区/报告.docx#p1\n> ' + chars400 + '\n');
  assert.equal(reference('甲'.repeat(401)), '[文档引用] /data/工作 区/报告.docx#p1\n> ' + chars400 + '\n');
  const emoji = '\uD83D\uDE00';
  assert.equal(reference('a'.repeat(399) + emoji + 'b'),
    '[文档引用] /data/工作 区/报告.docx#p1\n> ' + 'a'.repeat(399) + '\n');
  assert.equal(reference('a'.repeat(398) + emoji + 'b'),
    '[文档引用] /data/工作 区/报告.docx#p1\n> ' + 'a'.repeat(398) + emoji + '\n');
  assert.equal(reference('a'.repeat(400) + emoji + 'b'),
    '[文档引用] /data/工作 区/报告.docx#p1\n> ' + 'a'.repeat(400) + '\n');
  const longLines = Array.from({ length: 25 }, (_, i) => '行' + i).join('\n');
  assert.equal(reference(longLines), '[文档引用] /data/工作 区/报告.docx#p1\n' +
    longLines.split('\n').map(line => '> ' + line).join('\n') + '\n');
  assert.doesNotMatch(reference('a'.repeat(399) + emoji + 'b'), /[\uD800-\uDFFF]/, '引用不得含孤立代理项');
  const pageWithAnchor = parsePage(page({ anchor: 'p1', focus: 'p1-a' }), 'p1');
  assert.equal(api.officeReference(docPath, pageWithAnchor.items[pageWithAnchor.focus]),
    '[文档引用] /data/工作 区/报告.docx#p1-a\n> 内容\n');
  // 旧版 .doc/.ppt 引用与引用摘要：分片后缀 ID 必须保留
  assert.equal(api.officeReference(workspace + '/旧版.doc', { id: 'doc:p:0:1', label: 'Paragraph 1', value: '正文' }),
    '[文档引用] /data/工作 区/旧版.doc#doc:p:0:1\n> 正文\n');
  assert.equal(api.officeReference(workspace + '/旧版.ppt', { id: 'ppt:s:1:2', label: 'Slide 1', value: '大纲' }),
    '[文档引用] /data/工作 区/旧版.ppt#ppt:s:1:2\n> 大纲\n');
  assert.equal(api.officeCaption('[文档引用] /data/工作 区/旧版.doc#doc:p:0:1\n> 正文\n'),
    '旧版.doc · > 正文\n');
  assert.equal(api.officeCaption('[文档引用] /data/工作 区/旧版.ppt#ppt:s:1\n> 大纲\n'),
    '旧版.ppt · > 大纲\n');

  // 默认模式只接受 doc_reveal；手动查看才接受 doc_read/doc_search/doc_outline
  const manualArgs = (extra = {}) => ({ path: docPath, anchor: 'p1', page: 0, query: 'x', ...extra });
  for (const toolName of ['doc_read', 'doc_search', 'doc_outline']) {
    assert.equal(target(item({ toolName, toolOutput: '' }, manualArgs())), undefined, '默认模式应拒绝 ' + toolName);
    assert(manual(item({ toolName, toolOutput: '' }, manualArgs())), '手动模式应接受 ' + toolName);
  }
  for (const toolName of ['read', 'doc_reveal ', 'DOC_REVEAL', 'doc_outline ', '', undefined]) {
    assert.equal(manual(item({ toolName }, manualArgs())), undefined, '手动模式应拒绝未授权工具 ' + toolName);
  }
  assert.deepEqual(plain(manual(item({ toolName: 'doc_read' }, { path: docPath, anchor: 'docx:p:0', page: 2, query: '标题' }))),
    { path: docPath, anchor: 'docx:p:0', page: 2, query: '标题', quote: '', note: '' });
  assert.deepEqual(plain(manual(item({ toolName: 'doc_read' }, { path: docPath }))),
    { path: docPath, anchor: '', page: 0, query: '', quote: '', note: '' });
  assert.equal(manual(item({ toolName: 'doc_read' }, { path: docPath, anchor: 'p1', page: 100000 })).page, 100000);
  assert.equal(manual(item({ toolName: 'doc_read' }, { path: docPath, query: 'q'.repeat(500) })).query.length, 500);
  assert.equal(manual(item({ toolName: 'doc_read' }, { path: docPath, query: '   ' })).query, '   ');
  for (const extra of [{ page: 100001 }, { page: -1 }, { page: 1.5 }, { page: '1' }, { page: null },
    { query: 'q'.repeat(501) }, { query: 5 }, { query: null }, { anchor: 1 }, { anchor: 'a\nb' }]) {
    assert.equal(manual(item({ toolName: 'doc_read' }, manualArgs(extra))), undefined, '手动 doc_read 应拒绝 ' + JSON.stringify(extra));
  }
  for (const bad of [item({ toolName: 'doc_read', toolState: ToolState.FAILED }, manualArgs()),
    item({ toolName: 'doc_read', toolDiffStatus: 'nested' }, manualArgs()),
    item({ toolName: 'doc_read', id: 'wrong' }, manualArgs()),
    item({ toolName: 'doc_read' }, manualArgs({ path: workspace + '/../秘密.docx' }))]) {
    assert.equal(manual(bad), undefined, '手动查看仍须通过轨迹与路径校验');
  }
  assert.deepEqual(plain(manual(item({ toolName: 'doc_search' }, { path: docPath, anchor: 'p1', page: 3, query: '查找' }))),
    { path: docPath, anchor: '', page: 3, query: '查找', quote: '', note: '' });
  assert.deepEqual(plain(manual(item({ toolName: 'doc_search' }, { path: docPath, query: '查找' }))),
    { path: docPath, anchor: '', page: 0, query: '查找', quote: '', note: '' });
  for (const extra of [{ query: '' }, { query: '   ' }, { query: undefined }, { query: 7 },
    { query: 'q'.repeat(501) }, { page: 100001 }, { page: -1 }, { page: 0.5 }, { page: '0' }]) {
    assert.equal(manual(item({ toolName: 'doc_search' }, { path: docPath, query: '有效', ...extra })), undefined,
      '手动 doc_search 应拒绝 ' + JSON.stringify(extra));
  }
  const outlineText = [
    '[docx:p:0] heading · Heading 1 — Title',
    '[docx:t:3] table · 表 1 — 单元格',
    '[xlsx:sheet:0] sheet · Sheet 1 — A1',
    '[pptx:slide:1] slide · 开场 — 副标题',
    '[docx:p:0] heading · 重复 — 忽略',
    '[docx:p:2] paragraph · 非导航 — 忽略',
    '[docx:p:3] heading · 无值',
    '[docx:p:4] heading · 多段 — A — B',
    '[docx:p:\u0001] heading · 控制字符 — 忽略'
  ].join('\n');
  assert.deepEqual(plain(manual(item({ toolName: 'doc_outline', toolOutput: outlineText },
    { path: docPath, anchor: 'p1', page: 7, query: '忽略' }))), {
    path: docPath, anchor: '', page: 0, query: '', quote: '', note: '',
    outline: [
      { id: 'docx:p:0', label: 'Heading 1', value: 'Title' },
      { id: 'docx:t:3', label: '表 1', value: '单元格' },
      { id: 'xlsx:sheet:0', label: 'Sheet 1', value: '' },
      { id: 'pptx:slide:1', label: '开场', value: '副标题' },
      { id: 'docx:p:3', label: '无值', value: '' },
      { id: 'docx:p:4', label: '多段', value: 'A — B' }
    ]
  });
  assert.deepEqual(plain(manual(item({ toolName: 'doc_outline' }, { path: docPath })).outline), []);
  const outlineMany = Array.from({ length: 205 }, (_, i) => '[docx:p:' + i + '] heading · H' + i + ' — V' + i).join('\n');
  const capped = manual(item({ toolName: 'doc_outline', toolOutput: outlineMany }, { path: docPath })).outline;
  assert.equal(capped.length, 200);
  assert.deepEqual(plain(capped[199]), { id: 'docx:p:199', label: 'H199', value: 'V199' });
  assert.deepEqual(plain(manual(item({ toolName: 'doc_outline',
    toolOutput: 'x'.repeat(131072) + '\n[docx:p:0] heading · 越界 — 忽略' }, { path: docPath })).outline), []);

  // 手动 .doc/.ppt 只读查看：仅 doc_read/doc_search/doc_outline 放行，doc_reveal 仍拒绝
  const legacyDoc = workspace + '/旧版.DOC';
  const legacyPpt = workspace + '/旧版.PPT';
  for (const legacyPath of [legacyDoc, legacyPpt, workspace + '/a.doc', workspace + '/子/old.PPT']) {
    assert.equal(target(item({ toolName: 'doc_reveal' }, args({ path: legacyPath }))), undefined,
      '自动 doc_reveal 仍应拒绝旧版 ' + legacyPath);
    assert.equal(manual(item({ toolName: 'doc_reveal' }, args({ path: legacyPath }))), undefined,
      '手动 doc_reveal 仍应拒绝旧版 ' + legacyPath);
  }
  for (const legacyPath of [legacyDoc, legacyPpt]) {
    for (const toolName of ['doc_read', 'doc_search', 'doc_outline']) {
      assert(manual(item({ toolName, toolOutput: '' },
        { path: legacyPath, anchor: 'doc:p:0', page: 0, query: 'x' })), '手动 ' + toolName + ' 应允许 ' + legacyPath);
    }
    for (const toolName of ['read', 'doc_reveal ', 'DOC_READ', 'doc_outline ', '', undefined]) {
      assert.equal(manual(item({ toolName, toolOutput: '' },
        { path: legacyPath, anchor: 'doc:p:0', page: 0, query: 'x' })), undefined,
        '手动旧版应拒绝未授权工具 ' + toolName);
    }
  }
  const legacyRead = manual(item({ toolName: 'doc_read' },
    { path: legacyDoc, anchor: 'doc:p:0', page: 1, query: '正文' }));
  assert(legacyRead, '手动 doc_read 应允许 .doc');
  assert.equal(legacyRead.path, legacyDoc);
  assert.equal(legacyRead.anchor, 'doc:p:0');
  assert.equal(legacyRead.page, 1);
  assert.equal(legacyRead.query, '正文');
  assert.equal(legacyRead.quote, '');
  assert.equal(legacyRead.note, '');
  const legacyPptRead = manual(item({ toolName: 'doc_read' },
    { path: legacyPpt, anchor: 'ppt:s:1', page: 0, query: '' }));
  assert(legacyPptRead, '手动 doc_read 应允许 .ppt');
  assert.equal(legacyPptRead.path, legacyPpt);
  assert.equal(legacyPptRead.anchor, 'ppt:s:1');
  assert.equal(legacyPptRead.page, 0);
  assert.equal(legacyPptRead.query, '');
  const legacySearch = manual(item({ toolName: 'doc_search' },
    { path: legacyPpt, anchor: 'ppt:s:1', page: 2, query: '大纲' }));
  assert(legacySearch);
  assert.equal(legacySearch.path, legacyPpt);
  assert.equal(legacySearch.anchor, '');
  assert.equal(legacySearch.page, 2);
  assert.equal(legacySearch.query, '大纲');
  assert.equal(legacySearch.quote, '');
  assert.equal(legacySearch.note, '');
  for (const extra of [{ page: 100001 }, { page: -1 }, { page: 1.5 }, { page: '1' }, { page: null },
    { query: 'q'.repeat(501) }, { query: 5 }, { query: null }, { anchor: 1 }, { anchor: 'a\nb' },
    { anchor: 'a'.repeat(301) }, { anchor: 'doc:p:0\u0000' }]) {
    assert.equal(manual(item({ toolName: 'doc_read' }, { path: legacyDoc, ...extra })), undefined,
      '手动旧版 doc_read 应拒绝 ' + JSON.stringify(extra));
  }
  for (const extra of [{ query: '' }, { query: '   ' }, { query: undefined }, { query: 7 },
    { query: 'q'.repeat(501) }, { page: 100001 }, { page: -1 }, { page: 0.5 }, { page: '0' }]) {
    assert.equal(manual(item({ toolName: 'doc_search' }, { path: legacyDoc, query: '有效', ...extra })), undefined,
      '手动旧版 doc_search 应拒绝 ' + JSON.stringify(extra));
  }
  for (const bad of [item({ toolName: 'doc_read', toolState: ToolState.FAILED }, { path: legacyDoc }),
    item({ toolName: 'doc_read', toolDiffStatus: 'nested' }, { path: legacyDoc }),
    item({ toolName: 'doc_read', id: 'wrong' }, { path: legacyDoc }),
    item({ toolName: 'doc_read' }, { path: workspace + '/../秘密.doc' }),
    item({ toolName: 'doc_read' }, { path: '/tmp/秘密.doc' }),
    item({ toolName: 'doc_read' }, { path: workspace + '-副本/秘密.doc' }),
    item({ toolName: 'doc_read' }, { path: '秘密.doc' }),
    item({ toolName: 'doc_read' }, { path: workspace + '/子/../秘密.ppt' }),
    item({ toolName: 'doc_read' }, { path: workspace + '/a\\b.doc' }),
    item({ toolName: 'doc_read' }, { path: workspace + '/a\u0000b.doc' }),
    item({ toolName: 'doc_read' }, { path: workspace + '/a\nb.ppt' }),
    item({ toolName: 'doc_read' }, { path: workspace + '/%2e%2e/秘密.doc' }),
    item({ toolName: 'doc_read' }, { path: workspace + '/秘密.pdf' }),
    item({ toolName: 'doc_read' }, { path: workspace + '/秘密.docm' }),
    item({ toolName: 'doc_read' }, { path: workspace + '/秘密.doc.bak' }),
    item({ toolName: 'doc_read' }, { path: workspace + '/秘密.rtf' })]) {
    assert.equal(manual(bad), undefined, '手动旧版仍须通过轨迹与路径校验');
  }
  // 手动旧版大纲：doc:p:0 / ppt:s:1 及分片后缀 ID
  const legacyOutlineText = [
    '[doc:p:0] heading · Paragraph 1 — 正文',
    '[doc:p:1] heading · Paragraph 2 — 结果',
    '[ppt:s:1] slide · Slide 1 — 大纲',
    '[doc:p:0:2] heading · Paragraph 1 — 分片',
    '[doc:p:0] heading · 重复 — 忽略',
    '[doc:p:\u0001] heading · 控制字符 — 忽略'
  ].join('\n');
  const legacyOutline = manual(item({ toolName: 'doc_outline', toolOutput: legacyOutlineText },
    { path: legacyDoc, anchor: 'doc:p:0', page: 7, query: '忽略' }));
  assert(legacyOutline);
  assert.equal(legacyOutline.path, legacyDoc);
  assert.equal(legacyOutline.anchor, '');
  assert.equal(legacyOutline.page, 0);
  assert.equal(legacyOutline.query, '');
  assert.deepEqual(plain(legacyOutline.outline), [
    { id: 'doc:p:0', label: 'Paragraph 1', value: '正文' },
    { id: 'doc:p:1', label: 'Paragraph 2', value: '结果' },
    { id: 'ppt:s:1', label: 'Slide 1', value: '大纲' },
    { id: 'doc:p:0:2', label: 'Paragraph 1', value: '分片' }
  ]);
  assert.deepEqual(plain(manual(item({ toolName: 'doc_outline' }, { path: legacyPpt })).outline), []);

  // documentWindow 分页、版本、错页、空页与边界
  const version = '0123456789abcdef'.repeat(4);
  const rows = (count, prefix = 'r') => Array.from({ length: count },
    (_, i) => entry({ id: prefix + i, label: '段' + i, value: '值' + i }));
  assert.deepEqual(plain(windowOf(winRaw({ version }), '', 0)), {
    items: [{ id: 'p1-a', label: '段落一', value: '内容' }], focus: -1,
    version, page: 0, pages: 1, total: 1
  });
  assert.equal(windowOf(winRaw({ version: version.toUpperCase() }), '', 0).version, version.toUpperCase());
  assert.deepEqual(plain(windowOf(winRaw({ items: [], page: 0, pages: 0, total: 0, version }), '', 0)), {
    items: [], focus: -1, version, page: 0, pages: 0, total: 0
  });
  const page0 = windowOf(winRaw({ items: rows(20), page: 0, pages: 2, total: 25, version }), '', 0);
  assert.equal(page0.items.length, 20);
  assert.equal(page0.pages, 2);
  assert.equal(page0.total, 25);
  const page1 = windowOf(winRaw({ items: rows(5, 's'), page: 1, pages: 2, total: 25, version }), '', 1);
  assert.equal(page1.items.length, 5);
  assert.equal(page1.page, 1);
  assert.equal(windowOf(winRaw({ items: rows(20), page: 0, pages: 2, total: 25, version }), '', 1), undefined);
  assert.equal(windowOf(winRaw({ items: rows(5, 's'), page: 1, pages: 2, total: 25, version }), '', 0), undefined);
  assert.equal(windowOf(winRaw({ items: [], page: 1, pages: 1, total: 20, version }), '', 1), undefined);
  assert.equal(windowOf(winRaw({ items: rows(4, 's'), page: 1, pages: 2, total: 25, version }), '', 1), undefined);
  assert.equal(windowOf(winRaw({ items: rows(20, 's'), page: 1, pages: 2, total: 25, version }), '', 1), undefined);
  assert.equal(windowOf(winRaw({ items: [], page: 0, pages: 1, total: 5, version }), '', 0), undefined);
  assert.equal(windowOf(winRaw({ items: rows(1), page: 0, pages: 0, total: 0, version }), '', 0), undefined);
  const anchoredRaw = winRaw({ items: [entry({ id: 'p1-a' })], anchor: 'p1', focus: 'p1-a', version });
  const anchoredWin = windowOf(anchoredRaw, 'p1', 9);
  assert(anchoredWin, '带锚点窗口应忽略 requested');
  assert.equal(anchoredWin.focus, 0);
  assert.equal(anchoredWin.page, 0);
  assert.equal(windowOf(winRaw({ items: [entry({ id: 'p1-a' })], focus: 'p1-a', version }), '', 0), undefined);
  for (const badVersion of ['', 'a'.repeat(63), 'a'.repeat(65), 'g'.repeat(64), undefined, 7, 'a'.repeat(64) + ' ']) {
    assert.equal(windowOf(winRaw({ version: badVersion }), '', 0), undefined, '非法版本 ' + String(badVersion));
  }
  assert.equal(windowOf(winRaw({ items: rows(20), page: 0, pages: 2, total: 20, version }), '', 0), undefined);
  assert.equal(windowOf(winRaw({ items: rows(20), page: 0, pages: 1, total: 20, version }), '', 0).total, 20);
  assert.equal(windowOf(winRaw({ items: rows(20), page: 0, pages: 0, total: 0, version }), '', 0), undefined);
  assert.equal(windowOf(winRaw({ items: rows(20), page: -1, pages: 1, total: 20, version }), '', -1), undefined);
  assert.equal(windowOf(winRaw({ items: rows(10), page: 0.5, pages: 1, total: 20, version }), '', 0.5), undefined);
  assert.equal(windowOf(winRaw({ items: rows(20), page: 0, pages: 2, total: 20.5, version }), '', 0), undefined);
  assert.equal(windowOf(winRaw({ items: rows(20, 'z'), page: 599, pages: 600, total: 12000, version }), '', 599).total, 12000);
  assert.equal(windowOf(winRaw({ items: [entry({ id: 'last' })], page: 600, pages: 601, total: 12001, version }), '', 600), undefined);
  assert.equal(windowOf(winRaw({ items: [], page: 0, pages: 0, total: -1, version }), '', 0), undefined);
  assert.equal(windowOf(winRaw({ items: [], page: 0, pages: 1, total: 0, version }), '', 0), undefined);
  for (const raw of [undefined, null, winRaw({ ok: false, version }), winRaw({ version, items: undefined }),
    winRaw({ version, page: '0' }), winRaw({ version, pages: '1' }), winRaw({ version, total: '1' }),
    winRaw({ version, page: undefined }), winRaw({ version, pages: undefined }), winRaw({ version, total: undefined })]) {
    assert.equal(windowOf(raw, '', 0), undefined, '非法窗口结构');
  }

  // 宿主会照原页码返回越界空切片。它仅允许重新请求首页，不能当作有效窗口直接展示。
  const overflow = (extra = {}, requested = 1, anchor = '') =>
    api.isOfficePageOverflow(winRaw({ page: 1, items: [], ...extra }), anchor, requested);
  assert.equal(overflow(), true);
  assert.equal(overflow({ total: 0, pages: 0 }), true);
  assert.equal(overflow({ total: 12000, pages: 600, page: 100000 }, 100000), true);
  assert.equal(overflow({ page: 0, total: 0, pages: 0 }, 0), false, '空文档首页不可重试');
  assert.equal(overflow({ page: 2 }, 1), false, '响应页码必须与请求相同');
  assert.equal(overflow({ page: 100001 }, 100001), false);
  assert.equal(overflow({ page: 1.5 }, 1.5), false);
  assert.equal(overflow({}, 1, 'docx:p:0'), false);
  for (const extra of [{ ok: false }, { pageSize: 10 }, { page: '1' }, { items: undefined }, { items: [entry()] },
    { total: 21, pages: 2 }, { total: 21, pages: 1 }, { total: -1, pages: 0 }, { total: 0.5 }, { version: 'a' },
    { anchor: 'docx:p:0' }, { anchor: null }, { focus: '' }, { focus: 1 }]) {
    assert.equal(overflow(extra), false, '非法越界响应 ' + JSON.stringify(extra));
  }
}

async function verifyRequest(code) {
  const url = 'http://127.0.0.1:8765';
  const address = { authority: '127.0.0.1:8765', origin: url, baseUrl: url };
  const jar = { headerFor: host => host === address.authority ? 'mock=local' : '' };
  let calls = 0, closed = 0;
  const endpoints = [];
  const http = { RequestMethod: { POST: 'POST' }, HttpDataType: { ARRAY_BUFFER: 2 },
    createHttp: () => ({
      async request(route, options) {
        calls++;
        endpoints.push([route,options]);
        const payload = new TextDecoder().decode(options.extraData);
        if (payload.includes('/work/big.xlsx')) {
          return { responseCode: 200, result: new TextEncoder().encode(JSON.stringify({ ok: true, pad: 'a'.repeat(1048576) })).buffer };
        }
        return { responseCode: 200, result: new TextEncoder().encode('{"ok":true}').buffer };
      },
      destroy() { closed++; }
    }) };
  const script = (sources.json + '\n' + code).replace(/^import .*;$/gm,'').replaceAll('export ','');
  const contentApi = runInNewContext(stripTypeScriptTypes(script)+'\n({ readOfficePage, postOfficeContent })', {
    http, ArrayBuffer, util: {
      TextEncoder: class { encodeInto(value) { return new TextEncoder().encode(value); } },
      TextDecoder: { create: (...args) => ({decodeToString: bytes => new TextDecoder(...args).decode(bytes)}) }
    }
  });
  const run = (...args) => contentApi.readOfficePage(...args);
  const post = (payload, target = address, jarArg = jar) => contentApi.postOfficeContent(target, jarArg, payload);
  const path = '/work/表格.xlsx';
  for (const target of [{...address, baseUrl: url+'/proxy'}, {...address, origin:'http://localhost:8765'},
    {authority:'other.test', origin:'http://other.test',baseUrl:'http://other.test'},undefined]) {
    assert.equal(await run(target,jar,path,''),undefined);
  }
  for (const invalid of ['/work/b.pdf','../work/c.xlsx','/work/../c.xlsx','/data/a\n.xlsx']) {
    assert.equal(await run(address,jar,invalid,''),undefined);
  }
  assert.equal(await run(address,{headerFor:()=>''},path,''),undefined);
  assert.equal(calls,0);
  assert.equal((await run(address,jar,path,'xlsx:数据:B3'))?.ok,true);
  assert.equal(calls,1);
  assert.equal(closed,1);
  const [route,opts]=endpoints[0];
  assert.equal(route,url+'/dshm-office/content');
  assert.equal(opts.method,'POST');
  assert.equal(opts.maxRedirects,0);
  assert.equal(opts.readTimeout,130000);
  assert.equal(opts.usingProxy,false);
  assert.equal(opts.usingCache,false);
  assert.equal(opts.header.origin,url);
  assert.equal(opts.header.cookie,'mock=local');
  assert.equal(opts.header['content-length'],String(opts.extraData.byteLength));
  assert.deepEqual(JSON.parse(new TextDecoder().decode(opts.extraData)),{action:'read',path,anchor:'xlsx:数据:B3',page:0,query:''});

  // page/query 传递与大小边界
  const beforeInvalid = { calls, closed };
  const badPath = '/work/' + 'a'.repeat(4090) + '.xlsx';
  for (const [p,a,pg,q] of [[path,'',-1,''],[path,'',100001,''],[path,'',1.5,''],[path,'',Number.NaN,''],
    [path,'',0,'q'.repeat(501)],[path,'a'.repeat(301),0,''],[badPath,'',0,'']]) {
    assert.equal(await run(address,jar,p,a,pg,q),undefined,'非法传输参数应被拒绝');
  }
  assert.equal(calls,beforeInvalid.calls);
  assert.equal(closed,beforeInvalid.closed);
  const boundaryPath = '/work/' + 'b'.repeat(4085) + '.xlsx';
  assert.equal(boundaryPath.length,4096);
  const boundaryAnchor = 'a'.repeat(300);
  const boundaryQuery = 'q'.repeat(500);
  const beforeBoundary = calls;
  const boundary = await run(address,jar,boundaryPath,boundaryAnchor,100000,boundaryQuery);
  assert.equal(boundary?.ok,true);
  assert.equal(calls,beforeBoundary + 1);
  const [,boundaryOpts] = endpoints[endpoints.length - 1];
  assert.deepEqual(JSON.parse(new TextDecoder().decode(boundaryOpts.extraData)),
    {action:'read',path:boundaryPath,anchor:boundaryAnchor,page:100000,query:boundaryQuery});
  const beforeBig = { calls, closed };
  assert.equal(await run(address,jar,'/work/big.xlsx','',0,''),undefined);
  assert.equal(calls,beforeBig.calls + 1);
  assert.equal(closed,beforeBig.closed + 1);

  // 旧版 .doc/.ppt 只允许 read；非 read 在发起请求前拒绝
  const legacyDocPath = '/work/旧版.doc';
  const legacyPptPath = '/work/旧版.PPT';
  const beforeLegacyRead = { calls, closed };
  const legacyDoc = await run(address, jar, legacyDocPath, 'doc:p:0', 1, '正文');
  assert.equal(legacyDoc?.ok, true);
  assert.equal(calls, beforeLegacyRead.calls + 1);
  assert.equal(closed, beforeLegacyRead.closed + 1);
  assert.equal(endpoints[endpoints.length - 1][0], url + '/dshm-office/content');
  assert.deepEqual(JSON.parse(new TextDecoder().decode(endpoints[endpoints.length - 1][1].extraData)),
    { action: 'read', path: legacyDocPath, anchor: 'doc:p:0', page: 1, query: '正文' });
  const beforeLegacyPpt = calls;
  assert.equal((await run(address, jar, legacyPptPath, 'ppt:s:1', 0, ''))?.ok, true);
  assert.equal(calls, beforeLegacyPpt + 1);
  assert.deepEqual(JSON.parse(new TextDecoder().decode(endpoints[endpoints.length - 1][1].extraData)),
    { action: 'read', path: legacyPptPath, anchor: 'ppt:s:1', page: 0, query: '' });
  assert.equal((await post({ action: 'read', path: '/work/旧版.PPT', anchor: 'ppt:s:1', page: 0, query: '' }))?.status, 200);
  const beforeLegacyReject = { calls, closed };
  for (const legacyPath of [legacyDocPath, '/work/旧版.ppt', '/work/OLD.DOC', '/work/OLD.PPT']) {
    for (const payload of [
      { action: 'edit', path: legacyPath, version: '0'.repeat(64), changes: [{ id: 'doc:p:0', value: 'x' }] },
      { action: 'reveal', path: legacyPath, anchor: 'doc:p:0' },
      { action: 'outline', path: legacyPath },
      { action: '', path: legacyPath },
      { action: 'READ', path: legacyPath },
      { action: 'read ', path: legacyPath },
      { action: 7, path: legacyPath },
      { path: legacyPath }
    ]) {
      assert.equal(await post(payload), undefined, '旧版非 read 应在发请求前拒绝 ' + JSON.stringify(payload));
    }
  }
  assert.equal(calls, beforeLegacyReject.calls);
  assert.equal(closed, beforeLegacyReject.closed);
  const beforeLegacyBadPath = { calls, closed };
  for (const invalid of ['work/a.doc', '../work/a.doc', '/work/../a.doc', '/work/./a.ppt',
    '/work/a\\b.doc', '/work/a\u0000b.ppt', '/work/a\nb.doc', '/work/a.pdf', '/work/a.docm',
    '/data/' + 'a'.repeat(4090) + '.doc']) {
    assert.equal(await run(address, jar, invalid, '', 0, ''), undefined, '非法旧版路径应拒绝 ' + invalid);
  }
  assert.equal(calls, beforeLegacyBadPath.calls);
  assert.equal(closed, beforeLegacyBadPath.closed);
  const beforeModernEdit = { calls, closed };
  assert.equal((await post({ action: 'edit', path: '/work/表格.docx', version: '0'.repeat(64), changes: [] }))?.status, 200);
  assert.equal(calls, beforeModernEdit.calls + 1);
  assert.equal(closed, beforeModernEdit.closed + 1);
}

async function verifyNavigation(source) {
  const begin=source.indexOf("  @State private phase:");
  const end=source.indexOf('  @Builder',begin);
  assert.ok(begin>0&&end>begin);
  const validate=read('connection/src/main/ets/protocol/OfficeCopy.ets').match(/^export function officeChangeValid\([\s\S]*?^\}/m)?.[0];
  assert.ok(validate);
  const code=[buildCode(sources).split('({ officeTarget,')[0],read('phone/src/main/ets/mobile/MobileSecretDisplay.ets'),
    validate, read('phone/src/main/ets/mobile/MobileOfficeDraft.ets'), 'class Reader {',
    source.slice(begin,end).replaceAll('@State ',''), '}', '({ Reader, MobileOfficeDraft })']
    .join('\n').replace(/^import .*;$/gm,'').replace(/^export /gm,'');
  const {Reader,MobileOfficeDraft}=runInNewContext(stripTypeScriptTypes(code),{Scroller:class {}});
  const target={path:'/qa/demo.docx',anchor:'',quote:'',note:''};
  const reader=()=>Object.assign(new Reader(),{live:true,draft:new MobileOfficeDraft(target.path)});
  const calls=[], inserts=[];
  let current=true;
  const h=reader();
  h.view={target,current:()=>current,fit:()=>{},protect:()=>{},
    insert:text=>{inserts.push(text);return true;},
    read:(anchor,page,query)=>{const pending=Promise.withResolvers();calls.push({anchor,page,query,pending});return pending.promise;}};
  const window=(n,version='a')=>({ok:true,page:0,pages:1,total:1,pageSize:20,version:version.repeat(64),
    items:[{id:'docx:p:'+n,label:'Paragraph',value:'Read '+n}]});
  const old=h.load('',0,'old');
  const latest=h.load('',0,'new');
  calls[1].pending.resolve(window(2)); await latest;
  calls[0].pending.resolve(window(1)); await old;
  assert.equal(h.phase,'ready');assert.equal(h.query,'new');assert.equal(h.selected,0);
  assert.equal(h.rows[0].value,'Read 2');
  h.context();h.quote();assert.equal(inserts.length,0);
  assert.equal(calls[2].query,'');assert.equal(calls[2].anchor,'docx:p:2');
  const anchored={...window(2),focus:'docx:p:2',anchor:'docx:p:2'};
  calls[2].pending.resolve(anchored);await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.returnQuery,'new');assert.equal(h.phase,'ready');
  h.backToMatches();assert.equal(calls[3].query,'new');assert.equal(calls[3].anchor,'docx:p:2');
  calls[3].pending.resolve(anchored);await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.phase,'ready');assert.equal(h.query,'new');h.quote();
  assert.deepEqual(inserts,['[文档引用] /qa/demo.docx#docx:p:2\n> Read 2\n']);
  const changed=h.load('',0,'');calls[4].pending.resolve(window(0,'b'));await changed;
  assert.equal(h.phase,'stale');assert.equal(h.rows.length,0);h.quote();assert.equal(inserts.length,1);
  h.retry();assert.equal(calls.length,6);
  calls[5].pending.resolve(window(0,'b'));await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.phase,'ready');current=false;h.quote();assert.equal(inserts.length,1);
  current=true;const late=h.load('',0,'');h.aboutToDisappear();calls[6].pending.resolve(window(3,'b'));await late;
  assert.notEqual(h.phase,'ready');assert.notEqual(h.rows[0]?.value,'Read 3');

  const fallback=reader();
  const reads=[];
  const outOfRange={...window(0),page:1,items:[]};
  const secret='sk-'+'1'.repeat(24);
  fallback.view={...h.view,read:async (anchor,page,query)=>{
    reads.push({anchor,page,query});
    return page===0 ? window(1) : outOfRange;
  }};
  await fallback.load('',1,secret);
  assert.deepEqual(reads,[{anchor:'',page:1,query:secret},{anchor:'',page:0,query:secret}]);
  assert.equal(fallback.phase,'ready');assert.equal(fallback.page,0);
  assert.equal(fallback.query,secret);assert.equal(fallback.input,'');
  fallback.rows[0].value='  \n';
  fallback.quote();assert.equal(inserts.length,1);
  await fallback.load('',2,'wrong page');
  assert.equal(fallback.phase,'failed');assert.equal(reads.length,3);
  outOfRange.version='b'.repeat(64);
  await fallback.load('',1,'changed');
  assert.equal(fallback.phase,'stale');assert.equal(reads.length,4);
  const changedBetweenReads=reader();
  changedBetweenReads.view=fallback.view;
  await changedBetweenReads.load('',1,'changed again');
  assert.equal(changedBetweenReads.phase,'stale');assert.equal(reads.length,6);

  // 手动 .doc/.ppt 只读查看：分片 ID 可读可引用，但不能进入编辑或另存
  const legacyTarget={path:'/qa/legacy.doc',anchor:'doc:p:0',quote:'',note:''};
  const hp=Object.assign(new Reader(),{live:true,draft:new MobileOfficeDraft(legacyTarget.path)});
  const hpInserts=[];
  hp.view={...h.view,target:legacyTarget,
    insert:text=>{hpInserts.push(text);return true;},
    read:async (anchor,page,query)=>{
      assert.deepEqual([anchor,page,query],['doc:p:0',0,'']);
      return {ok:true,page:0,pages:1,total:2,pageSize:20,version:'c'.repeat(64),
        anchor:'doc:p:0',focus:'doc:p:0:1',
        items:[{id:'doc:p:0:1',label:'Paragraph 1',value:'旧版正文',readOnly:true},
          {id:'doc:p:1',label:'Paragraph 2',value:'第二段',readOnly:true}]};}};
  await hp.load('doc:p:0',0,'');
  assert.equal(hp.phase,'ready');assert.equal(hp.selected,0);
  assert.equal(hp.rows[0].id,'doc:p:0:1');assert.equal(hp.rows[0].readOnly,true);
  assert.equal(hp.editable(),false);hp.beginEdit();assert.equal(hp.phase,'ready');assert.equal(hp.editCount,0);
  hp.quote();assert.deepEqual(hpInserts,['[文档引用] /qa/legacy.doc#doc:p:0:1\n> 旧版正文\n']);
  const pptTarget={path:'/qa/legacy.ppt',anchor:'ppt:s:1',quote:'',note:''};
  const hq=Object.assign(new Reader(),{live:true,draft:new MobileOfficeDraft(pptTarget.path)});
  const hqInserts=[];
  hq.view={...hp.view,target:pptTarget,
    insert:text=>{hqInserts.push(text);return true;},
    read:async (anchor,page,query)=>{
      assert.deepEqual([anchor,page,query],['ppt:s:1',0,'']);
      return {ok:true,page:0,pages:1,total:1,pageSize:20,version:'d'.repeat(64),
        anchor:'ppt:s:1',focus:'ppt:s:1:2',
        items:[{id:'ppt:s:1:2',label:'Slide 1',value:'大纲',readOnly:true}]};}};
  await hq.load('ppt:s:1',0,'');
  assert.equal(hq.phase,'ready');assert.equal(hq.selected,0);
  assert.equal(hq.editable(),false);hq.beginEdit();assert.equal(hq.phase,'ready');assert.equal(hq.editCount,0);
  hq.quote();assert.deepEqual(hqInserts,['[文档引用] /qa/legacy.ppt#ppt:s:1:2\n> 大纲\n']);
  const legacyDraft=new MobileOfficeDraft('/qa/legacy.doc');
  assert.equal(legacyDraft.canEdit({id:'doc:p:0:1',label:'Paragraph 1',value:'正文',readOnly:true}),false);
  assert.equal(legacyDraft.canEdit({id:'doc:p:0',label:'Paragraph 1',value:'正文',readOnly:false}),false);
  assert.equal(legacyDraft.set({id:'doc:p:0:1',label:'Paragraph 1',value:'正文',readOnly:true},'改动'),'invalid');
  assert.equal(legacyDraft.count(),0);
  assert.equal(new MobileOfficeDraft('/qa/legacy.ppt').canEdit({id:'ppt:s:1:2',label:'Slide 1',value:'大纲'}),false);
}
function verifyStaleContent(source) {
  const start = source.indexOf('StaleContent()');
  assert.ok(start > 0, '缺少 StaleContent');
  const open = source.indexOf('{', start);
  let depth = 0, end = -1;
  for (let i = open; i < source.length; i++) {
    if (source[i] === '{') { depth++; }
    else if (source[i] === '}') { depth--; if (depth === 0) { end = i; break; } }
  }
  assert.ok(end > open, 'StaleContent 不完整');
  const block = source.slice(open + 1, end);
  assert.doesNotMatch(block, /Text\s*\(\s*maskedDisplay\s*\(\s*change\.id\s*\)/, '版本冲突时不得用 Text(maskedDisplay(change.id)) 展示裸技术 ID');
  assert.doesNotMatch(block, /Text\s*\(\s*change\.id\b/, '版本冲突时不得直接展示裸技术 ID');
  assert.match(block, /Text\s*\([^)]*change\.value[^)]*\)[\s\S]*?\.copyOption\s*\(\s*CopyOptions\.LocalDevice\s*\)/,
    '版本冲突时须保留可复制的已修改内容');
}
function verifyStepLabel(source) {
  const method = source.slice(source.indexOf('  private officeStepLabel('), source.indexOf('  private activityLabel('));
  const code = 'class Shell {\n' + method + '}\nnew Shell()';
  const shell = runInNewContext(stripTypeScriptTypes(code), { maskedDisplay: s => s.replace('secret', '***') });
  shell.manualOfficeTarget = target => target;
  assert.equal(shell.officeStepLabel(undefined, 'Read'), 'Read');
  assert.equal(shell.officeStepLabel({ path: '/private/path/secret.xlsx', query:'hidden' }, 'Read'), 'Read · ***.xlsx');
  for (const key of ['read', 'searched', 'listed']) {
    assert.ok(source.includes("this.officeStepLabel(item, localized(ctx, $r('app.string.mobile_office_" + key + "')))"));
  }
}
const shell = read('phone/src/main/ets/mobile/MobileShell.ets');
verifyStepLabel(shell);
const reader=read('phone/src/main/ets/mobile/MobileOfficeReveal.ets');
await verifyNavigation(reader);
verifyStaleContent(reader);

const transport = read('connection/src/main/ets/protocol/OfficeRead.ets');
await verifyRequest(transport);
verify();
if (process.argv.includes('--self-test')) {
  assert.throws(() => verifyStepLabel(shell.replace('const name = maskedDisplay(target.path.substring', 'const name = (target.path.substring')), assert.AssertionError);
  const staleBase = ['  @Builder','  StaleContent() {','    Text($r(\'app.string.mobile_office_changed\'))',
    '    if (this.editCount) {','      ForEach(this.draft?.changes() ?? [], (change: OfficeChange) => {',
    '        Column({ space: 6 }) {',
    '          Text(maskedDisplay(change.value)).fontSize(16).copyOption(CopyOptions.LocalDevice)',
    '        }','      })','    }','  }','  build() {','  }'].join('\n');
  verifyStaleContent(staleBase);
  for (const bad of [
    staleBase.replace('Text(maskedDisplay(change.value))', 'Text(maskedDisplay(change.id)).fontSize(12) Text(maskedDisplay(change.value))'),
    staleBase.replace('Text(maskedDisplay(change.value))', 'Text(change.id) Text(maskedDisplay(change.value))'),
    staleBase.replace('.copyOption(CopyOptions.LocalDevice)', ''),
    staleBase.replace('maskedDisplay(change.value)', "$r('app.string.mobile_office_changed')")
  ]) {
    assert.throws(() => verifyStaleContent(bad), assert.AssertionError, '未能检测 StaleContent 反例');
  }
  const transportCases = [['readTimeout: 130000','readTimeout: 30000'],['maxRedirects: 0','maxRedirects: 2'],["'action': 'read'","'action': 'edit'"],
    ["getString(payload, 'action') === 'read' && /\\.(doc|ppt)$/i.test(path)", 'false'],
    ["getString(payload, 'action') === 'read' && /\\.(doc|ppt)$/i.test(path)", 'true'],
    ['request.destroy();',''],['address.baseUrl !== address.origin','false'],
    ['page > 100000','false'],['query.length > 500','false'],['page < 0','false'],
    ['!Number.isSafeInteger(page)','false'],["'page': page","'page': 0"],["'query': query","'query': ''"],
    ['anchor.length > 300','false'],['path.length > 4096','false'],
    ['reply.result.byteLength > 1048576','false']];
  for (const [from,to] of transportCases) {
    await assert.rejects(verifyRequest(transport.replace(from,to)),assert.AssertionError);
  }
  const mutations = [
    ['model', "item.toolDiffStatus === 'nested'", 'false'],
    ['model', 'item.toolState !== ToolState.SUCCESS', 'false'],
    ['model', 'item.toolCallTurn !== item.toolSuccessTurn', 'false'],
    ['model', "item.id !== 'ev-call-' + item.callId", 'false'],
    ['model', 'value.length <= 300', 'true'],
    ['model', '!/[\\x00-\\x1F\\x7F-\\x9F\\u2028-\\u202E\\u2066-\\u2069]/.test(value)', 'true'],
    ['model', "!/\\.(docx|pptx|xlsx)$/i.test(path)", 'false'],
    ['model', "!/\\.(?:doc|docx|ppt|pptx|xlsx)$/i.test(path)", 'false'],
    ['model', "name !== 'doc_reveal' ?", 'true ?'],
    ['model', '(?:doc|docx|ppt|pptx|xlsx):', '(?:docx|pptx|xlsx):'],
    ['model', "!resolveToolFileLink('doc_reveal', item.toolArgs, root)", 'false'],
    ['model', "!path.startsWith('/')", 'false'],
    ['model', "(getField(data, 'anchor') !== undefined && getString(data, 'anchor') === undefined)", 'false'],
    ['model', '.slice(0, 1000)', '.slice(0, 999)'],
    ['model', '.slice(0, 500)', '.slice(0, 499)'],
    ['model', "!getBoolean(raw, 'ok')", 'false'],
    ['model', 'entries.length > 20', 'false'],
    ['model', "getNumber(raw, 'pageSize') !== 20", 'false'],
    ['model', "getString(raw, 'anchor') !== anchor", 'false'],
    ['model', '!focus.startsWith(anchor)', 'false'],
    ['model', 'seen.has(id)', 'false'],
    ['model', 'value.length > 8192', 'false'],
    ['model', 'focus && index < 0', 'focus && false'],
    ['model', 'label.slice(0, 300)', 'label'],
    ['model', '.slice(0, 400)', '.slice(0, 401)'],
    ['model', ".replace(/[\\uD800-\\uDBFF]$/, '')", ''],
    ['model', ".replace(/\\r\\n?/g, '\\n')", ".replace(/\\r\\n/g, '\\n')"],
    ['model', "value.replace(/\\n/g, '\\n> ')", 'value'],
    ['model', '.trim().slice(0, 400)', '.slice(0, 400)'],
    ['model', '!manual ||', 'false ||'],
    ['model', "name !== 'doc_outline'", 'false'],
    ['model', "name === 'doc_read' ? anchor : ''", 'anchor'],
    ['model', 'target.page = 0;', 'target.page = 1;'],
    ['model', "target.query = '';", 'target.query = query;'],
    ['model', 'target.outline = officeOutline(item.toolOutput);', 'target.outline = [];'],
    ['model', 'index > 100000', 'false'],
    ['model', 'query.length > 500', 'false'],
    ['model', '!Number.isSafeInteger(index)', 'false'],
    ['model', "(name === 'doc_search' && !query.trim())", 'false'],
    ['model', "(getField(data, 'page') !== undefined && getNumber(data, 'page') === undefined)", 'false'],
    ['model', "(getField(data, 'query') !== undefined && getString(data, 'query') === undefined)", 'false'],
    ['model', 'const label = parts[0];', 'const label = match[3];'],
    ['model', "const value = match[2] === 'sheet' ? '' : parts.slice(1).join(' — ');", "const value = parts.slice(1).join(' — ');"],
    ['model', 'heading|table|sheet|slide', 'heading|table|sheet'],
    ['model', 'if (result.length === 200) { break; }', 'if (result.length === 201) { break; }'],
    ['model', 'seen.has(match[1])', 'false'],
    ['model', '!cleanId(match[1])', 'false'],
    ['model', 'text.slice(0, 131072)', 'text'],
    ['model', '!/^[0-9a-f]{64}$/i.test(version)', 'false'],
    ['model', '!Number.isSafeInteger(total)', 'false'],
    ['model', 'total > 12000', 'false'],
    ['model', 'pages !== Math.ceil(total / 20)', 'false'],
    ['model', '!Number.isSafeInteger(page)', 'false'],
    ['model', 'page < 0', 'false'],
    ['model', 'page >= Math.max(1, content.pages)', 'false'],
    ['model', '!anchor && (requested !== page || content.focus >= 0)', 'true && (requested !== page || content.focus >= 0)'],
    ['model', 'requested !== page', 'false'],
    ['model', 'content.focus >= 0', 'false'],
    ['model', 'content.items.length !== Math.min(20, content.total - page * 20)', 'false'],
    ['model', 'page > 100000', 'false'],
    ['model', "if (anchor || getField(raw, 'anchor')", "if (false || getField(raw, 'anchor')"],
    ['model', "getField(raw, 'anchor') !== undefined", 'false'],
    ['model', "getField(raw, 'focus') !== undefined", 'false'],
    ['model', 'content.page === requested', 'true'],
    ['model', 'requested >= Math.max(1, content.pages)', 'true'],
    ['model', 'content.items.length === 0', 'true'],
    ['links', "target.startsWith(root + '/')", 'target.startsWith(root)']
  ];
  for (const [key, before, after] of mutations) {
    const original = sources[key];
    const mutated = original.replace(before, after);
    assert.notEqual(mutated, original, '变异失效 ' + before);
    assert.throws(() => verify({ ...sources, [key]: mutated }), assert.AssertionError, '未能检测回归 ' + before);
  }
  console.log('PASS 手机 Office 文档定位目标、手动查看、分页窗口、引用截断与传输边界，自检变异 ' + mutations.length + ' 项与 ' + transportCases.length + ' 项传输变异全部检出');
} else {
  console.log('PASS 手机 Office 文档定位目标、分页校验与引用截断');
}
