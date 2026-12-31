#!/usr/bin/env node
/** 手机端文件定位。在内存中运行真实路径解析、Markdown 分块和点击分发，不读取目标或打开网址。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const source = read('phone/src/main/ets/mobile/MobileFileLink.ets');
const view = read('phone/src/main/ets/mobile/MarkdownView.ets');
const json = read('connection/src/main/ets/protocol/JsonValue.ets');
const model = read('appstate/src/main/ets/model/Markdown.ets');
const kinds = model.match(/export enum MdBlockKind \{([^}]+)\}/)[1];
const MdBlockKind = Object.fromEntries([...kinds.matchAll(/(\w+) = '([^']+)'/g)].map(m => [m[1], m[2]]));
const web = read('platform/src/main/ets/system/OpenLink.ets').match(/function isOpenableUrl\([\s\S]+?^\}/m)[0];

function markdownViewOf(source) {
  const start = source.indexOf('export struct MarkdownView {');
  assert.notEqual(start, -1, '缺少 MarkdownView 组件');
  const end = source.indexOf('\n}', start);
  assert.notEqual(end, -1, 'MarkdownView 组件未闭合');
  return source.slice(start, end + 2);
}

function mathExport(file,name) {
  const src = read('phone/src/main/ets/mobile/'+file+'.ets').replaceAll('export ', '');
  return runInNewContext(stripTypeScriptTypes(src)+'\n'+name);
}
const parseTex = mathExport('MobileTex','parseTex');
const inlineTexText = mathExport('MobileInlineTex','inlineTexText');
const math = read('phone/src/main/ets/mobile/MobileMarkdownMath.ets');

function verify(links, component) {
  component = markdownViewOf(component);
  assert.doesNotMatch(links, /openExternalUrl|openFile\(|fs\.|fileIo|sendPrompt|fetch\(/);
  assert.match(component, /if \(sp\.href\.length > 0 && this\.linkAvailable\(sp\.href\)\)/);
  assert.match(component, /\.onClick\(\(\) => \{\s*this\.openLink\(sp\.href\);\s*\}\)/);
  const methodsAt = component.indexOf('  private parsedText:');
  const buildAt = component.indexOf('\n  build() {') + 1;
  assert(methodsAt > 0 && buildAt > methodsAt, '缺少 MarkdownView 方法边界');
  const methods = component.slice(methodsAt, buildAt);
  const clickAt = component.indexOf('\n  private linkAvailable(') + 1;
  assert(clickAt > 0, '缺少 linkAvailable 方法');
  const click = component.slice(clickAt, component.lastIndexOf('\n}'));
  const code = [json, web, model.slice(model.indexOf('function span(')), links, math, 'class View {', methods, click, '}',
    '({ View, resolveMobileFileLink, resolveToolFileLink, repairMobileLinkTargets })'].join('\n').replace(/^import .*;$/gm, '').replaceAll('export ', '');
  const external = [], opened = [];
  const api = runInNewContext(stripTypeScriptTypes(code), {
    parseTex, inlineTexText,
    MdBlockKind, openExternalUrl: async url => { external.push(url); return true; }
  });
  const workspace = '/data/我的 工作区';
  const root = (href, dir = workspace) => api.resolveMobileFileLink(href, dir);
  const tool = (name, args, dir = workspace) => api.resolveToolFileLink(name, JSON.stringify(args), dir);
  const assertTarget = (target, path, line = 0) => {
    assert(target, '未解析 ' + path);
    assert.deepEqual({ ...target }, { path, line });
  };
  for (const [href, path, line] of [
    ['README.md', 'README.md'], ['./目录/中 文.md', '目录/中 文.md'],
    ['文档/a\\ b.md:32', '文档/a b.md', 32], ['<文档/a b.md#L3>', '文档/a b.md', 3],
    ['docs/a%20b%23c.txt#L10-L21', 'docs/a b#c.txt', 10],
    ['docs/%E6%96%87%E4%BB%B6.md:42:7', 'docs/文件.md', 42],
    ['docs/demo\\(1\\).ts:8-13', 'docs/demo(1).ts', 8],
    ['src/main.ts:42', 'src/main.ts', 42], ['a.ts:1', 'a.ts', 1],
    ['docs/a\\#b.md#L2', 'docs/a#b.md', 2], ['a.ts#L33-L1', 'a.ts'],
    ['a.ts#section', 'a.ts'], ['./README:44', 'README', 44], ['a.ts#L0', 'a.ts'],
    [workspace + '/main.ets#L999', 'main.ets', 999], ['a.ts#L9007199254740992', 'a.ts']
  ]) assertTarget(root(href), path, line);
  assertTarget(root('/repo/a.ts', '/repo/'), 'a.ts');
  assertTarget(root('D:\\work\\src\\a.ts:10', 'D:\\work'), 'src/a.ts', 10);
  assertTarget(root('src\\a.ts', 'D:/work'), 'src/a.ts');
  for (const dir of ['', '/', '../root', '/a/../b', 'file:///a', '//host', 'C:\\']) {
    assert.equal(root('a.ts', dir), undefined, '无效根目录 ' + dir);
  }
  const rejected = [
    '', '.', '..', '../a', './..', './a/../b', 'a//b', 'a/./b', 'a/', '~/x', '?url=x', 'a%3Fx',
    '/data/别的/a.md', workspace, workspace + '-copy/a', workspace + '/../a',
    '//host/path', '\\\\host\\file', 'C:/tmp/a', 'a\\..\\b', 'a%5c..%5Cb',
    'a/%2E%2E/b', '%252e%252e/file', '%2e./a', 'foo%2fbar', '%2fetc/passwd', 'a%00b',
    'bad%FF', 'bad%', 'a\rb', 'a%0Ab', 'a\u202eb', '#L30', 'a.md?query=1',
    'file:///data/a', 'want://path', 'data:text/plain,abc', 'javascript:alert(1)',
    'javascript:123', '%6aavascript:1', 'mailto:x@y.z', 'https%3A%2F%2Fexample.test',
    'http://example.test/file', 'https://example.test/file:5'
  ];
  for (const href of rejected) assert.equal(root(href), undefined, '应拒绝 ' + href);
  for (const href of ['C:/workx/test', 'C:\\work\\..\\test', '\\\\server\\work\\file', 'D:/work/f']) {
    assert.equal(root(href, 'C:/work'), undefined, 'Windows 越界 ' + href);
  }
  for (const name of ['read', 'read_image', 'edit', 'write']) {
    assertTarget(tool(name, { file_path: './文 档.ts', offset: 11 }), '文 档.ts', name === 'read' ? 11 : 0);
    assert.equal(tool(name, { path: 'not-ok' }), undefined);
    assert.equal(tool(name, { file_path: '../oops' }), undefined);
    assert.equal(tool(name, { file_path: 'a%2Fb' }), undefined);
  }
  assertTarget(tool('read', { file_path: workspace + '/src/a.ts' }), 'src/a.ts', 1);
  assertTarget(tool('doc_read', { path: workspace + '/表格.xlsx', page: 2, anchor: 'cell1' }), '表格.xlsx');
  assert.equal(tool('doc_read', { file_path: 'bad' }), undefined);
  assert.equal(tool('doc_read', { path: '/tmp/private' }), undefined);
  for (const offset of [0, -1, 1.5, '10', null, 1e30]) {
    assert.equal(tool('read', { file_path: 'a', offset }), undefined);
  }
  for (const args of ['{"file_path":', 'cat a', '[{"file_path":"a"}]', '{"file_path":1}', '{"output":"file_path"}']) {
    assert.equal(api.resolveToolFileLink('read', args, workspace), undefined);
  }
  for (const name of ['bash', 'shell', 'Read', 'cat', 'other.read', 'doc_search']) {
    assert.equal(tool(name, { file_path: 'a', path: 'b', command: 'cat a' }), undefined);
  }
  const renderer = Object.assign(new api.View(), { workspace, streaming: false, onFileLink: target => opened.push(target) });
  const input = '[源码](./src/报告\\(v2\\).ts#L8) 和 [说明](docs/my (test).md:3) 与 [网页](https://example.test/a?x=1#b)';
  const spans = renderer.blocksFor(input)[0].spans.filter(s => s.href);
  assert.equal(spans.length, 3);
  assert.equal(opened.length + external.length, 0, '渲染不能读取文件或打开网址');
  assert(renderer.linkAvailable(spans[0].href));
  renderer.openLink(spans[0].href);
  renderer.openLink(spans[1].href);
  assertTarget(opened[0], 'src/报告(v2).ts', 8);
  assertTarget(opened[1], 'docs/my (test).md', 3);
  assert.deepEqual(external, [], '本地路径不能送入外部链接处理器');
  renderer.openLink(spans[2].href);
  assert.deepEqual(external, ['https://example.test/a?x=1#b']);
  for (const href of rejected.filter(h => !h.startsWith('http:') && !h.startsWith('https:'))) {
    assert.equal(renderer.linkAvailable(href), false);
    renderer.openLink(href);
  }
  renderer.streaming = true;
  assert.equal(renderer.linkAvailable('docs/file.md'), false);
  renderer.openLink('docs/file.md');
  renderer.streaming = false;
  renderer.workspace = '/new';
  renderer.openLink(workspace + '/old.md');
  assert.equal(opened.length, 2);
  assert.equal(external.length, 1);
  const linkedMath=renderer.blocksFor('公式 $x^2$ [文件](docs/$x$.md)')[0];
  assert.equal(linkedMath.spans[0].text.trim(),'公式 x²');
  assert.equal(linkedMath.spans.find(s=>s.href).href,'docs/$x$.md');
  const codeSample = '[源码](docs/a(1).ts)';
  assert.equal(renderer.blocksFor('~~~\n' + codeSample + '\n~~~')[0].text, codeSample);
  const inline = renderer.blocksFor('\x60' + codeSample + '\x60')[0].spans[0];
  assert.equal(inline.href, '');
  assert.equal(inline.text, codeSample);
  const repairLink = api.repairMobileLinkTargets;
  assert.equal(typeof repairLink, 'function', '缺少 repairMobileLinkTargets');
  const replyTargets = [];
  const replyExternalBefore = external.length;
  const replyView = Object.assign(new api.View(), {
    workspace, streaming: false, onFileLink: target => replyTargets.push(target)
  });
  const realReply = '【QAFind1945.pdf](QAFind1945.pdf)';
  assert.equal(repairLink(realReply), '[QAFind1945.pdf](QAFind1945.pdf)', '真实回复应容错为标准 Markdown 链接');
  const realLinks = replyView.blocksFor(realReply).flatMap(block => block.spans).filter(s => s.href);
  assert.equal(realLinks.length, 1, '真实回复应渲染一个链接');
  assert.equal(realLinks[0].text, 'QAFind1945.pdf');
  assert.equal(realLinks[0].href, 'QAFind1945.pdf');
  assert.equal(replyView.linkAvailable(realLinks[0].href), true, '真实回复链接应可点击');
  replyView.openLink(realLinks[0].href);
  assert.equal(replyTargets.length, 1, '点击应打开真实回复文件');
  assertTarget(replyTargets[0], 'QAFind1945.pdf');
  assert.equal(external.length, replyExternalBefore, '本地文件点击不能走外部链接');
  for (const [broken, fixed, href, path] of [
    ['【QAFind1945.pdf](./QAFind1945.pdf)', '[QAFind1945.pdf](./QAFind1945.pdf)', './QAFind1945.pdf', 'QAFind1945.pdf'],
    ['【QAFind1945.pdf](docs/QAFind1945.pdf)', '[QAFind1945.pdf](docs/QAFind1945.pdf)', 'docs/QAFind1945.pdf', 'docs/QAFind1945.pdf'],
    ['【报告 2026.pdf](docs/%E6%8A%A5%E5%91%8A%202026.pdf)',
      '[报告 2026.pdf](docs/%E6%8A%A5%E5%91%8A%202026.pdf)', 'docs/%E6%8A%A5%E5%91%8A%202026.pdf', 'docs/报告 2026.pdf'],
    ['请查收【QAFind1945.pdf](QAFind1945.pdf) 附件',
      '请查收[QAFind1945.pdf](QAFind1945.pdf) 附件', 'QAFind1945.pdf', 'QAFind1945.pdf']
  ]) {
    assert.equal(repairLink(broken), fixed, '应修复为标准链接 ' + broken);
    const before = replyTargets.length;
    const links = replyView.blocksFor(broken).flatMap(block => block.spans).filter(s => s.href);
    assert.equal(links.length, 1, '修复后应渲染一个链接 ' + broken);
    assert.equal(links[0].text, broken.slice(broken.indexOf('【') + 1, broken.indexOf('](')));
    assert.equal(links[0].href, href);
    assert.equal(replyView.linkAvailable(href), true, '修复后链接应可点击 ' + broken);
    replyView.openLink(href);
    assert.equal(replyTargets.length, before + 1, '点击应打开文件 ' + broken);
    assertTarget(replyTargets[replyTargets.length - 1], path);
  }
  const rejectedReplies = [
    '【report.pdf](a%2Freport.pdf)',
    '【report.pdf](a%5creport.pdf)',
    '【report.pdf](%E2%80%AE/report.pdf)',
    '【report.pdf](%252e%252e/report.pdf)',
    '【report.pdf](~/report.pdf)',
    '【report.pdf](a%00/report.pdf)',
    '【QAFind1945.pdf](https://example.test/QAFind1945.pdf)',
    '【QAFind1945.pdf](http://example.test/QAFind1945.pdf)',
    '【QAFind1945.pdf](mailto:someone@example.test)',
    '【QAFind1945.pdf](file:///data/QAFind1945.pdf)',
    '【QAFind1945.pdf](javascript:alert(1))',
    '【QAFind1945.pdf](../QAFind1945.pdf)',
    '【QAFind1945.pdf](docs/../../QAFind1945.pdf)',
    '【QAFind1945.pdf](%2e%2e/QAFind1945.pdf)',
    '【QAFind1945.pdf](/data/QAFind1945.pdf)',
    '【QAFind1945.pdf](/data/别的/QAFind1945.pdf)',
    '【QAFind1945.pdf](other.pdf)',
    '【QAFind1945.pdf](docs/other.pdf)',
    '【QAFind1945.pdf】](QAFind1945.pdf)',
    '【QAFind1945.pdf](QAFind1945.pdf?download=1)',
    '【README](README)',
    '【QAFind1945.pdf]()',
    '【QAFind1945.pdf](QAFind1945.pdf',
    '【QAFind1945.pdf]（QAFind1945.pdf）',
    '【QAFind1945.pdf](QAFind1945.pdf）',
    '\\【QAFind1945.pdf](QAFind1945.pdf)',
    '【QAFind1945.pdf\\](QAFind1945.pdf)',
    '【QAFind1945.pdf]\n(QAFind1945.pdf)',
    '【QAFind1945.pdf\n](QAFind1945.pdf)'
  ];
  for (const broken of rejectedReplies) {
    assert.equal(repairLink(broken), broken, '不应转换 ' + broken);
    const links = replyView.blocksFor(broken).flatMap(block => block.spans).filter(s => s.href);
    assert.equal(links.length, 0, '不应渲染链接 ' + broken);
  }
  for (const image of ['!【QAFind1945.pdf](QAFind1945.pdf)', '!【预览 1.png](docs/%E9%A2%84%E8%A7%88%201.png)']) {
    assert.equal(repairLink(image), image, '图片不转换 ' + image);
    const links = replyView.blocksFor(image).flatMap(block => block.spans).filter(s => s.href);
    assert.equal(links.length, 0, '图片不渲染成链接 ' + image);
  }
  const mdImage = '![QAFind1945.pdf](QAFind1945.pdf)';
  assert.equal(repairLink(mdImage), mdImage, '标准图片不转换');
  const decoy = '【注意】[QAFind1945.pdf](QAFind1945.pdf)';
  assert.equal(repairLink(decoy), decoy, '伪装标签不转换');
  const decoyLinks = replyView.blocksFor(decoy).flatMap(block => block.spans).filter(s => s.href);
  assert.equal(decoyLinks.length, 1);
  assert.equal(decoyLinks[0].text, 'QAFind1945.pdf');
  assert.equal(decoyLinks[0].href, 'QAFind1945.pdf');
  const inlineCode = '\x60' + realReply + '\x60';
  assert.equal(repairLink(inlineCode), inlineCode, '行内代码不转换');
  const codeSpans = replyView.blocksFor(inlineCode)[0].spans;
  assert.equal(codeSpans.length, 1);
  assert.equal(codeSpans[0].code, true);
  assert.equal(codeSpans[0].href, '');
  assert.equal(codeSpans[0].text, realReply);
  const fenced = replyView.blocksFor('~~~\n' + realReply + '\n~~~')[0];
  assert.equal(fenced.kind, MdBlockKind.CODE);
  assert.equal(fenced.text, realReply);
  assert.equal(fenced.spans.length, 0);
}

verify(source, view);
if (process.argv.includes('--self-test')) {
  for (const [part, before, after] of [
    [source, "c === '【'", "c === '】'"],
    [source, "path.slice(path.lastIndexOf('/') + 1) !== label", "false"],
    [source, "if (/%(?!20|[89A-F][0-9A-F])/i.test(target))", "if (false)"],
    [source, "segment === '..'", 'false'],
    [source, "target.startsWith(root + '/')", 'target.startsWith(root)'],
    [source, 'decodeURIComponent(destination)', 'destination'],
    [source, 'if (toolName !==', "if (false && toolName !=="],
    [source, "getNumber(data, 'offset')", "getNumber(data, 'line')"],
    [view, 'if (!this.streaming)', 'if (true)'],
    [view, 'this.onFileLink(target);', 'openExternalUrl(href);'],
    [view, 'repairMobileLinkTargets(block.text)', 'block.text']
  ]) {
    const mutant = part.replace(before, after);
    assert.notEqual(mutant, part, '变异失效 ' + before);
    assert.throws(() => verify(part === source ? mutant : source, part === view ? mutant : view),
      assert.AssertionError, '未能检测回归 ' + before);
  }
}
console.log('PASS 手机 Markdown 与工具文件路径、行号、转义、工作区边界及点击分发');
