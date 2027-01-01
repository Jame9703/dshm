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

function verify(links, viewSource) {
  const helpersAt = viewSource.indexOf('/** 常见私有凭据');
  const helpersEnd = viewSource.indexOf('interface MergedSpan {');
  assert(helpersAt >= 0 && helpersEnd > helpersAt, '缺少链接展示或复制辅助函数');
  const linkHelpers = viewSource.slice(helpersAt, helpersEnd).replaceAll('export ', '');
  assert.match(linkHelpers, /function linkDisplayText\(/);
  assert.match(linkHelpers, /function copyMobileText\(/);
  const component = markdownViewOf(viewSource);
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
  const code = [json, web, model.slice(model.indexOf('function span(')), links, math, read('phone/src/main/ets/mobile/MobileSecretDisplay.ets'), linkHelpers,
    'class View {', methods, click, '}',
    '({ View, resolveMobileFileLink, resolveToolFileLink, repairMobileLinkTargets, linkDisplayText })'].join('\n').replace(/^import .*;$/gm, '').replaceAll('export ', '');
  const external = [], opened = [], dialogs = [], copied = [], toasts = [];
  const material = { kind: 'dialogMaterial' };
  const ui = {
    showAlertDialog: options => { dialogs.push(options); },
    getPromptAction: () => ({ showToast: options => { toasts.push(options.message); } })
  };
  const api = runInNewContext(stripTypeScriptTypes(code), {
    parseTex, inlineTexText,
    MdBlockKind,
    $r: key => key,
    dialogMaterial: () => material,
    copyText: value => {
      copied.push(value);
      return { then: callback => { callback(true); return { catch: () => {} }; } };
    },
    openExternalUrl: async url => { external.push(url); return true; }
  });
  const viewAt = props => Object.assign(new api.View(), { getUIContext: () => ui }, props);
  const dialogButton = (dialog, value) => {
    const button = (dialog.buttons || []).find(item => item.value === value);
    assert(button, '缺少菜单按钮 ' + value);
    return button;
  };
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
  const docRoot = (href, document, dir = workspace) => api.resolveMobileFileLink(href, dir, document);
  assertTarget(docRoot('README.md', 'docs/指南.md'), 'docs/README.md');
  assertTarget(docRoot('./img/a.md', 'docs/指南.md'), 'docs/img/a.md');
  assertTarget(docRoot('./子 目录/a%20b.md#L12-L20', 'docs/指南 2026.md'), 'docs/子 目录/a b.md', 12);
  assertTarget(docRoot('../src/main.ts:42', 'docs/指南.md'), 'src/main.ts', 42);
  assertTarget(docRoot('../README.md', 'docs/指南.md'), 'README.md');
  assertTarget(docRoot('sub/../a.md#L3', 'docs/指南.md'), 'docs/a.md', 3);
  assertTarget(docRoot('%E6%96%87%E4%BB%B6.md#L7', 'docs/指南.md'), 'docs/文件.md', 7);
  assertTarget(docRoot('./a.md', 'README.md'), 'a.md');
  assertTarget(docRoot('./docs/a.md', 'README.md'), 'docs/a.md');
  assertTarget(docRoot('./a.md', './docs/指南.md'), 'docs/a.md');
  assertTarget(docRoot('./custom:123', 'docs/指南.md'), 'docs/custom', 123);
  assertTarget(docRoot(workspace + '/src/main.ets#L9', 'docs/指南.md'), 'src/main.ets', 9);
  assertTarget(docRoot('../src/a.ts', 'docs/guide.md', 'D:\\work'), 'src/a.ts');
  assertTarget(docRoot('D:\\work\\src\\a.ts', 'docs/guide.md', 'D:\\work'), 'src/a.ts');
  assertTarget(api.resolveMobileFileLink('src/main.ts:42', workspace, ''), 'src/main.ts', 42);
  assertTarget(api.resolveMobileFileLink('README.md', workspace, ''), 'README.md');
  for (const [href, document] of [
    ['../../a.md', 'docs/指南.md'], ['..', 'docs/指南.md'], ['.', 'docs/指南.md'], ['./', 'docs/指南.md'],
    ['../a.md', 'README.md'], ['a//b.md', 'docs/指南.md'], ['a/./b.md', 'docs/指南.md'], ['a/', 'docs/指南.md'],
    ['#L1', 'docs/指南.md'], ['#section', 'docs/指南.md'], ['~/a.md', 'docs/指南.md'],
    ['%2e%2e/src/a.ts', 'docs/指南.md'], ['sub/%2e%2e/a.md', 'docs/指南.md'],
    ['%2E%2E/src/a.ts', 'docs/指南.md'], ['%252e%252e/a.md', 'docs/指南.md'],
    ['a%2fb.md', 'docs/指南.md'], ['a%5cb.md', 'docs/指南.md'], ['a%3ab.md', 'docs/指南.md'],
    ['a%00b.md', 'docs/指南.md'], ['bad%FF', 'docs/指南.md'],
    ['C:/work/a.md', 'docs/指南.md'], ['C:\\work\\a.md', 'docs/指南.md'],
    ['\\\\host\\share\\a.md', 'docs/指南.md'], ['//host/share/a.md', 'docs/指南.md'],
    ['file:///data/a.md', 'docs/指南.md'], ['https://example.test/a.md', 'docs/指南.md'],
    ['mailto:x@y.z', 'docs/指南.md'], ['custom:123', 'docs/指南.md'],
    ['my-scheme+1:45', 'docs/指南.md'], ['%6aavascript:1', 'docs/指南.md'],
    ['custom://123', 'docs/指南.md'], ['want:123:4', 'docs/指南.md'],
    ['/tmp/private/a.md', 'docs/指南.md'], [workspace + '/../别的/a.md', 'docs/指南.md']
  ]) assert.equal(docRoot(href, document), undefined, '文档相对链接应拒绝 ' + document + ' -> ' + href);
  for (const href of ['../../x', 'E:/work/a.md', 'D:/workx/a.md']) {
    assert.equal(docRoot(href, 'docs/guide.md', 'D:\\work'), undefined, 'Windows 文档相对越界 ' + href);
  }
  for (const document of ['../x.md', '/docs/x.md', 'docs/../x.md', 'C:/docs/x.md', 'docs\\x.md',
    '~/x.md', 'docs/', './', 'docs/%2e%2e/x.md', 'docs/a%20b.md', 'docs/ x.md']) {
    assert.equal(docRoot('a.md', document), undefined, '无效文档路径 ' + document);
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
  const renderer = viewAt({ workspace, streaming: false, onFileLink: target => opened.push(target) });
  const input = '[源码](./src/报告\\(v2\\).ts#L8) 和 [说明](docs/my (test).md:3) 与 [网页](https://example.test/a?x=1#b)';
  const spans = renderer.blocksFor(input)[0].spans.filter(s => s.href);
  assert.equal(spans.length, 3);
  assert.equal(opened.length + external.length + dialogs.length, 0, '渲染不能读取文件或打开网址');
  assert(renderer.linkAvailable(spans[0].href));
  renderer.openLink(spans[0].href);
  renderer.openLink(spans[1].href);
  assertTarget(opened[0], 'src/报告(v2).ts', 8);
  assertTarget(opened[1], 'docs/my (test).md', 3);
  assert.deepEqual(external, [], '本地路径不能送入外部链接处理器');
  assert.equal(dialogs.length, 0, '本地文件点击不能弹网页菜单');
  const webHref = spans[2].href;
  renderer.openLink(webHref);
  assert.equal(dialogs.length, 1, '网页链接应先弹出确认菜单');
  assert.equal(external.length, 0, '弹出菜单时不能直接打开浏览器');
  const firstDialog = dialogs[0];
  assert.equal(firstDialog.systemMaterial, material, '网页菜单应使用 dialogMaterial');
  assert.equal(firstDialog.title, 'app.string.chat_link_open_title');
  assert.equal(firstDialog.message, webHref);
  assert.equal(firstDialog.autoCancel, true);
  assert.equal(typeof firstDialog.cancel, 'function');
  assert.equal(firstDialog.buttons.length, 3, '网页菜单应有取消、复制、浏览器三个按钮');
  assert.deepEqual([...firstDialog.buttons.map(button => button.value)], [
    'app.string.chat_link_open_cancel',
    'app.string.chat_link_open_copy',
    'app.string.chat_link_open_browser'
  ]);
  dialogButton(firstDialog, 'app.string.chat_link_open_cancel').action();
  firstDialog.cancel();
  assert.equal(external.length, 0, '取消菜单不能打开浏览器');
  assert.equal(copied.length, 0, '取消菜单不应复制链接');
  dialogButton(firstDialog, 'app.string.chat_link_open_copy').action();
  assert.deepEqual(copied, [webHref], '复制应写入精确原始链接');
  assert.equal(external.length, 0, '复制链接不能打开浏览器');
  assert.equal(toasts.length, 1, '复制成功后应提示');
  dialogButton(firstDialog, 'app.string.chat_link_open_browser').action();
  assert.deepEqual(external, [webHref], '点击浏览器后才打开原始链接');
  assert.equal(dialogs.length, 1);

  const secretHref = 'https://user:pass@example.test/p?token=abc123&x=1&api_key=SECRET#access_token=frag&ok=2';
  const secretShown = 'https://***@example.test/p?token=***&x=1&api_key=***#access_token=***&ok=2';
  assert.equal(api.linkDisplayText(secretHref), secretShown);
  assert.equal(api.linkDisplayText('https://example.test/?%74oken=hidden'),'https://example.test/?%74oken=***');
  assert.ok(!api.linkDisplayText('https://example.test/sk-123456789012345678901234').includes('123456789012345678901234'));
  renderer.openLink(secretHref);
  assert.equal(dialogs.length, 2, '敏感链接也应弹出确认菜单');
  assert.equal(external.length, 1, '敏感链接弹菜单时不能打开浏览器');
  const secretDialog = dialogs[1];
  assert.equal(secretDialog.systemMaterial, material);
  assert.equal(secretDialog.title, 'app.string.chat_link_open_title_masked', '敏感链接标题应标记已遮蔽');
  assert.equal(secretDialog.message, secretShown);
  for (const secret of ['pass', 'abc123', 'SECRET', 'frag']) {
    assert.equal(secretDialog.message.includes(secret), false, '菜单不能明文显示 ' + secret);
  }
  dialogButton(secretDialog, 'app.string.chat_link_open_cancel').action();
  secretDialog.cancel();
  assert.equal(external.length, 1, '取消敏感链接菜单不能打开浏览器');
  assert.equal(copied.length, 1, '取消菜单不应复制敏感链接');
  dialogButton(secretDialog, 'app.string.chat_link_open_copy').action();
  assert.equal(copied.length, 2);
  assert.equal(copied[1], secretHref, '复制应保留精确原始链接而不是遮蔽文本');
  assert.equal(external.length, 1, '复制敏感链接不能打开浏览器');
  dialogButton(secretDialog, 'app.string.chat_link_open_browser').action();
  assert.equal(external.length, 2, '确认后才打开原始链接');
  assert.equal(external[1], secretHref);
  assert.equal(dialogs.length, 2);

  for (const href of rejected.filter(h => !h.startsWith('http:') && !h.startsWith('https:'))) {
    assert.equal(renderer.linkAvailable(href), false);
    const before = [dialogs.length, external.length, opened.length];
    renderer.openLink(href);
    assert.deepEqual([dialogs.length, external.length, opened.length], before, '非 http(s) 不应弹菜单或打开目标 ' + href);
  }
  const beforeStreaming = [dialogs.length, external.length, opened.length];
  renderer.streaming = true;
  assert.equal(renderer.linkAvailable('docs/file.md'), false);
  renderer.openLink('docs/file.md');
  renderer.streaming = false;
  assert.deepEqual([dialogs.length, external.length, opened.length], beforeStreaming, '流式期间不能打开本地文件');
  const beforeStale = [dialogs.length, external.length, opened.length];
  renderer.workspace = '/new';
  renderer.openLink(workspace + '/old.md');
  assert.equal(opened.length, 2);
  assert.equal(external.length, 2);
  assert.equal(dialogs.length, 2);
  assert.deepEqual([dialogs.length, external.length, opened.length], beforeStale, '过期工作区链接不应打开目标');

  const webLinks = [], webFiles = [];
  const webView = viewAt({
    workspace, streaming: false,
    onWebLink: href => webLinks.push(href),
    onFileLink: target => webFiles.push(target)
  });
  const beforeOnWeb = [dialogs.length, external.length, copied.length];
  const customWeb = 'https://example.test/custom?token=HIDDEN';
  webView.openLink(customWeb);
  assert.deepEqual(webLinks, [customWeb], 'onWebLink 应继续接收原始链接');
  assert.deepEqual([dialogs.length, external.length, copied.length], beforeOnWeb, '有 onWebLink 时不应弹菜单、复制或调用浏览器');
  webView.openLink('docs/local.md');
  assert.deepEqual(webLinks, [customWeb, 'docs/local.md'], 'onWebLink 保留原有优先分发');
  assert.equal(webFiles.length, 0, '有 onWebLink 时不应走本地文件打开');
  assert.deepEqual([dialogs.length, external.length, copied.length], beforeOnWeb, '有 onWebLink 时不应产生副作用');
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
  const replyDialogsBefore = dialogs.length;
  const replyView = viewAt({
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
  assert.equal(dialogs.length, replyDialogsBefore, '本地文件点击不能弹网页菜单');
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
  assert.equal(external.length, replyExternalBefore, '本地文件与修复链接不能打开浏览器');
  assert.equal(dialogs.length, replyDialogsBefore, '本地文件与修复链接不能弹网页菜单');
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
    [source, 'if (hasDocument)', 'if (false)'],
    [source, 'if (slash >= 0)', 'if (false)'],
    [source, 'if (parts.length === 0)', 'if (false)'],
    [source, "if ((plain === '.' || plain === '..') && plain !== segment)", 'if (false)'],
    [source, 'if (suffix !== null && /^[a-z][a-z0-9+-]*$/i.test(decoded))', 'if (false)'],
    [source, 'if (toolName !==', "if (false && toolName !=="],
    [source, "getNumber(data, 'offset')", "getNumber(data, 'line')"],
    [view, 'if (!this.streaming)', 'if (true)'],
    [view, 'this.onFileLink(target);', 'openExternalUrl(href);'],
    [view, "return key + '=***';", 'return part;'],
    [view, 'const masked: boolean = shown !== url;', 'const masked: boolean = false;'],
    [view, 'message: shown,', 'message: url,'],
    [view, 'systemMaterial: dialogMaterial(),', 'systemMaterial: undefined,'],
    [view, 'this.openWebLinkDialog(href);', 'openExternalUrl(href);'],
    [view, "copyMobileText(ui, url);", 'copyMobileText(ui, shown);'],
    [view, "{ value: $r('app.string.chat_link_open_cancel'), action: (): void => {} },",
      "{ value: $r('app.string.chat_link_open_cancel'), action: (): void => { openExternalUrl(url); } },"],
    [view, 'if (this.onWebLink) { this.onWebLink(href); return; }',
      'if (false && this.onWebLink) { this.onWebLink(href); return; }'],
    [view, 'repairMobileLinkTargets(block.text)', 'block.text']
  ]) {
    const mutant = part.replace(before, after);
    assert.notEqual(mutant, part, '变异失效 ' + before);
    assert.throws(() => verify(part === source ? mutant : source, part === view ? mutant : view),
      assert.AssertionError, '未能检测回归 ' + before);
  }
}
console.log('PASS 手机 Markdown 与工具文件路径、行号、转义、工作区边界及点击分发');
