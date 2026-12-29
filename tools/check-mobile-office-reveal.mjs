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
  return [parts.json, parts.links, parts.model, '({ officeTarget, officePage, officeReference })'].join('\n')
    .replace(/^import .*;$/gm, '')
    .replaceAll('export ', '');
}

const plain = value => JSON.parse(JSON.stringify(value));

function verify(parts = sources) {
  assert.doesNotMatch(parts.model, /@ohos|fileIo|readFile|fs\.|fetch\(|openExternalUrl|sendPrompt/, 'Office 定位模型不得触碰设备或文件');
  assert.doesNotMatch(parts.links, /@ohos|fileIo|fs\.|fetch\(|openExternalUrl|sendPrompt/, '文件链接模块不得触碰设备或文件');
  const api = runInNewContext(stripTypeScriptTypes(buildCode(parts)), { ToolState, TrajectoryKind });
  for (const name of ['officeTarget', 'officePage', 'officeReference']) {
    assert.equal(typeof api[name], 'function', '缺少 ' + name);
  }
  const workspace = '/data/工作 区';
  const docPath = workspace + '/报告.docx';
  const args = (extra = {}) => Object.assign({ path: docPath, anchor: 'p1', quote: '引用', note: '说明' }, extra);
  const argsText = value => typeof value === 'string' ? value : JSON.stringify(value);
  const item = (overrides = {}, toolArgs = args()) => Object.assign({
    id: 'ev-call-c1', callId: 'c1', toolName: 'doc_reveal', kind: TrajectoryKind.TOOL,
    toolState: ToolState.SUCCESS, toolCallTurn: 1, toolSuccessTurn: 1,
    toolArgs: argsText(toolArgs)
  }, overrides);
  const target = (it, root = workspace) => api.officeTarget(it, root);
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
    workspace + '/a\u202eb.docx', workspace + '/报告.pdf', workspace + '/报告.doc',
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
        return { responseCode: 200, result: new TextEncoder().encode('{"ok":true}').buffer };
      },
      destroy() { closed++; }
    }) };
  const script = (sources.json + '\n' + code).replace(/^import .*;$/gm,'').replaceAll('export ','');
  const run = runInNewContext(stripTypeScriptTypes(script)+'\nreadOfficePage', {
    http, ArrayBuffer, util: {
      TextEncoder: class { encodeInto(value) { return new TextEncoder().encode(value); } },
      TextDecoder: { create: (...args) => ({decodeToString: bytes => new TextDecoder(...args).decode(bytes)}) }
    }
  });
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
  assert.equal(opts.usingProxy,false);
  assert.equal(opts.usingCache,false);
  assert.equal(opts.header.origin,url);
  assert.equal(opts.header.cookie,'mock=local');
  assert.equal(opts.header['content-length'],String(opts.extraData.byteLength));
  assert.deepEqual(JSON.parse(new TextDecoder().decode(opts.extraData)),{action:'read',path,anchor:'xlsx:数据:B3',page:0,query:''});
}

const transport = read('connection/src/main/ets/protocol/OfficeRead.ets');
await verifyRequest(transport);
verify();
if (process.argv.includes('--self-test')) {
  for (const [from,to] of [['maxRedirects: 0','maxRedirects: 2'],["'action': 'read'","'action': 'edit'"],
    ['request.destroy();',''],['address.baseUrl !== address.origin','false']]) {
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
    ['links', "target.startsWith(root + '/')", 'target.startsWith(root)']
  ];
  for (const [key, before, after] of mutations) {
    const original = sources[key];
    const mutated = original.replace(before, after);
    assert.notEqual(mutated, original, '变异失效 ' + before);
    assert.throws(() => verify({ ...sources, [key]: mutated }), assert.AssertionError, '未能检测回归 ' + before);
  }
  console.log('PASS 手机 Office 文档定位目标、分页校验与引用截断，自检变异 ' + mutations.length + ' 项与 4 项传输变异全部检出');
} else {
  console.log('PASS 手机 Office 文档定位目标、分页校验与引用截断');
}
