#!/usr/bin/env node
/** 校验 MobileMarkdownImage.ets 真实源码；--self-test 在内存中变异源码，确认用例可检出回归。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const imageSource = read('phone/src/main/ets/mobile/MobileMarkdownImage.ets');
const model = read('appstate/src/main/ets/model/Markdown.ets');
const kinds = model.match(/export enum MdBlockKind \{([^}]+)\}/)[1];
const MdBlockKind = Object.fromEntries([...kinds.matchAll(/(\w+) = '([^']+)'/g)].map(m => [m[1], m[2]]));
const parser = model.slice(model.indexOf('function span(')).replaceAll('export ', '');
const links = read('phone/src/main/ets/mobile/MobileFileLink.ets')
  .replace(/^import .*;$/gm, '').replaceAll('export ', '');
const table = read('phone/src/main/ets/mobile/MobileMarkdownTable.ets')
  .replace(/^import .*;$/gm, '').replaceAll('export ', '');

function loadImage(text) {
  const body = text.replace(/^import .*;$/gm, '').replaceAll('export ', '');
  return runInNewContext(stripTypeScriptTypes([parser, links, table, body,
    '({ splitMarkdownPictures, parseMarkdown, parseInline })'].join('\n')), { MdBlockKind });
}

function verify(text) {
  assert.match(text, /export interface MarkdownPicture \{[\s\S]*?path: string;[\s\S]*?alt: string;[\s\S]*?\}/);
  assert.match(text,
    /export function splitMarkdownPictures\(blocks: MdBlock\[\], workspace: string, pictures: Map<number, MarkdownPicture>\): MdBlock\[\]/);
  const imports = Array.from(text.matchAll(/^import .*;$/gm), m => m[0]);
  assert.ok(imports.length === 4, '仅允许既定四个导入');
  for (const line of imports) {
    assert.match(line, /from '(?:appstate|\.\/MobileFileLink|\.\/MobileMarkdownTable)';/);
  }
  assert.doesNotMatch(text, /\b(?:any|unknown)\b/, '严格 ArkTS 禁止 any/unknown');
  assert.doesNotMatch(text, /\bas\s+[A-Za-z]/, '严格 ArkTS 禁止 as 断言');
  assert.doesNotMatch(text, /MobileShell|fetch\(|XMLHttpRequest|fileIo|fs\.|openExternal|startAbility/,
    '不得触碰设备、网络或真实 Shell');

  const { splitMarkdownPictures, parseMarkdown, parseInline } = loadImage(text);
  const WS = '/data/我的 工作区';
  const WIN = 'D:\\work\\proj';
  let count = 0;
  const eq = (a, b, label) => { assert.deepEqual(JSON.parse(JSON.stringify(a)), b, label); count++; };
  const run = (input, workspace = WS) => {
    const source = Array.isArray(input) ? input : parseMarkdown(input);
    const snapshot = JSON.stringify(source);
    const pictures = new Map();
    const blocks = splitMarkdownPictures(source, workspace, pictures);
    assert.equal(JSON.stringify(source), snapshot, '不得修改输入块或块内文本');
    return { source, blocks, pictures, entries: Array.from(pictures.entries()) };
  };
  const pic = (r, index) => {
    const p = r.pictures.get(index);
    assert.ok(p, '缺少图片索引 ' + index);
    assert.equal(r.blocks[index].kind, MdBlockKind.PARAGRAPH);
    assert.equal(r.blocks[index].text, '', '占位块不得回显原始地址');
    eq(r.blocks[index].spans, [], '占位块无文本片段');
    assert.ok(p.path.length > 0 && !p.path.startsWith('/') && !p.path.includes('\\'), '路径必须为相对路径');
    for (const seg of p.path.split('/')) {
      assert.ok(seg && seg !== '.' && seg !== '..' && seg === seg.trim(), '路径分段不安全: ' + p.path);
    }
    return p;
  };
  const onlyPic = (input, expected, workspace = WS) => {
    const r = run(input, workspace);
    assert.equal(r.blocks.length, 1, '应为单个图片块: ' + input);
    eq(r.blocks[0].kind, MdBlockKind.PARAGRAPH);
    eq(pic(r, 0), expected, input);
    assert.strictEqual(r.pictures.size, 1);
    return r;
  };
  const untouched = (input, label = input, workspace = WS) => {
    const r = run(input, workspace);
    assert.equal(r.pictures.size, 0, '不应拆分: ' + label);
    assert.equal(r.blocks, r.source, '原样返回原数组: ' + label);
    return r;
  };

  // 基础拆分：索引、前后文字逐字保留、原块不被改写
  const basic = run('看图：![示意图](screens/步骤 1.png) 完。');
  assert.equal(basic.blocks.length, 3);
  assert.equal(basic.blocks[0].kind, MdBlockKind.PARAGRAPH);
  assert.equal(basic.blocks[0].text, '看图：');
  eq(pic(basic, 1), { path: 'screens/步骤 1.png', alt: '示意图' });
  assert.equal(basic.blocks[2].text, ' 完。');
  eq(Array.from(basic.blocks[2].spans, s => s.text), [' 完。']);
  assert.equal(basic.source[0].text, '看图：![示意图](screens/步骤 1.png) 完。');
  assert.deepEqual(basic.entries.map(e => e[0]), [1]);
  count++;

  const adjacent = run('![a](1.png)![b](2.png)');
  assert.equal(adjacent.blocks.length, 2);
  eq(pic(adjacent, 0), { path: '1.png', alt: 'a' });
  eq(pic(adjacent, 1), { path: '2.png', alt: 'b' });
  count++;

  const mixed = run('# 标题\n\n前 ![a](a.png) 后\n\n普通段落\n\n![b](b.png)');
  assert.equal(mixed.blocks.length, 6);
  assert.equal(mixed.blocks[0], mixed.source[0]);
  assert.equal(mixed.blocks[1].text, '前 ');
  eq(pic(mixed, 2), { path: 'a.png', alt: 'a' });
  assert.equal(mixed.blocks[3].text, ' 后');
  assert.equal(mixed.blocks[4], mixed.source[2], '未拆分块保持原对象引用');
  eq(pic(mixed, 5), { path: 'b.png', alt: 'b' });
  count++;

  const again = run('前 ![a](a.png) 后');
  eq(again.blocks.map(b => b.text), ['前 ', '', ' 后']);
  eq(again.entries, [[1, { path: 'a.png', alt: 'a' }]]);
  count++;

  // 扩展名白名单与大小写
  onlyPic('![](a.png)', { path: 'a.png', alt: '' });
  onlyPic('![a](a.jpg)', { path: 'a.jpg', alt: 'a' });
  onlyPic('![a](a.JPEG)', { path: 'a.JPEG', alt: 'a' });
  onlyPic('![a](a.webp)', { path: 'a.webp', alt: 'a' });
  onlyPic('![a](a.GIF)', { path: 'a.GIF', alt: 'a' });
  for (const ext of ['svg', 'txt', 'bmp', 'pngx', 'jfif', 'html']) {
    untouched(`![a](a.${ext})`, ext);
  }

  // 相对路径、工作区绝对路径与越界
  onlyPic('![a](./docs/a.png)', { path: 'docs/a.png', alt: 'a' });
  onlyPic(`![a](${WS}/sub/b.png)`, { path: 'sub/b.png', alt: 'a' });
  onlyPic('![w](D:\\work\\proj\\img\\a.png)', { path: 'img/a.png', alt: 'w' }, WIN);
  onlyPic('![w](img\\a.png)', { path: 'img/a.png', alt: 'w' }, WIN);
  onlyPic('![w](<D:\\work\\proj\\my pic.png>)', { path: 'my pic.png', alt: 'w' }, WIN);

  // 空格、平衡括号与转义
  onlyPic('![a](my image.png)', { path: 'my image.png', alt: 'a' });
  onlyPic('![a](my\\ image.png)', { path: 'my image.png', alt: 'a' });
  onlyPic('![a](<my image.png>)', { path: 'my image.png', alt: 'a' });
  onlyPic('![a](  a.png  )', { path: 'a.png', alt: 'a' });
  onlyPic('![a](my image (1).png)', { path: 'my image (1).png', alt: 'a' });
  onlyPic('![a](img(a(b))c.png)', { path: 'img(a(b))c.png', alt: 'a' });
  onlyPic('![a](img(1).png)', { path: 'img(1).png', alt: 'a' });
  onlyPic('![a](img\\(1\\).png)', { path: 'img(1).png', alt: 'a' });
  onlyPic('![a](a%20b.png)', { path: 'a b.png', alt: 'a' });
  onlyPic('![a](<./x y.png>)', { path: 'x y.png', alt: 'a' });
  onlyPic('![a\\]b](a.png)', { path: 'a.png', alt: 'a]b' });
  onlyPic('![a\\*b](a.png)', { path: 'a.png', alt: 'a*b' });
  onlyPic('![a](a.png#frag)', { path: 'a.png', alt: 'a' });
  untouched('![a](p' + '('.repeat(9) + '1' + ')'.repeat(9) + '.png)', '过深括号');
  untouched('![a](img(1.png)', '未闭合括号');
  onlyPic('![a](a.png "title")', { path: 'a.png', alt: 'a' });
  onlyPic('![a](<a.png> "title")', { path: 'a.png', alt: 'a' });
  onlyPic('![a](<my pic.png> "标题")', { path: 'my pic.png', alt: 'a' });
  onlyPic('![a](a.png \'标题\')', { path: 'a.png', alt: 'a' });
  onlyPic('![a](a.png (标题))', { path: 'a.png', alt: 'a' });
  onlyPic('![a](a.png "标(题)"  )', { path: 'a.png', alt: 'a' });
  onlyPic('![a](a.png "标\\"题")', { path: 'a.png', alt: 'a' });
  untouched('![a](a.png "未闭合)');
  untouched('![a](a.png "标题" 多余)');
  untouched('![a](<a.png> "未闭合)');
  untouched('![a](< a.png >)');

  // 转义与嵌套：转义的 ! 不拆；链接包裹的图片不拆；嵌套 alt 不拆
  untouched('\\![a](a.png)', '转义感叹号');
  const escapedSlash = run('\\\\![a](a.png)');
  assert.equal(escapedSlash.blocks.length, 2);
  assert.equal(escapedSlash.blocks[0].text, '\\\\');
  eq(pic(escapedSlash, 1), { path: 'a.png', alt: 'a' });
  count++;
  untouched('[![a](a.png)](https://e.test)', '链接嵌套图片');
  untouched('[文字 ![a](a.png)](b.md)', '链接文字内图片');
  untouched('[![a](a.png)][ref]', '引用链接图片');
  untouched('前 [![a](a.png)](https://e.test) 后', '链接中图片前后文字');
  untouched('![a [b](x.png)](y.png)', '嵌套 alt');
  const inLink = run('[x](a(1).md "标题(含括号)") ![b](b.png)');
  assert.equal(inLink.blocks.length, 2);
  assert.equal(inLink.blocks[0].text, '[x](a(1).md "标题(含括号)") ');
  eq(pic(inLink, 1), { path: 'b.png', alt: 'b' });
  count++;

  // 行内代码、围栏、表格与其他块类型一律不动
  untouched('\x60![a](a.png)\x60', '单反引号');
  untouched('\x60\x60![a](a.png)\x60\x60', '双反引号');
  untouched('\x60\x60 \x60 ![a](a.png) \x60 \x60\x60', '多反引号含单反引号');
  untouched('\x60![a](a.png)\x60 后', '未闭合反引号');
  const codeMix = run('前 \x60![a](a.png)\x60 后 ![b](b.png)');
  assert.equal(codeMix.blocks.length, 2);
  assert.equal(codeMix.blocks[0].text, '前 \x60![a](a.png)\x60 后 ');
  eq(pic(codeMix, 1), { path: 'b.png', alt: 'b' });
  count++;
  const fence = untouched('\x60\x60\x60md\n![a](a.png)\n\x60\x60\x60', '围栏');
  assert.equal(fence.source[0].kind, MdBlockKind.CODE);
  for (const md of ['# ![a](a.png)', '- ![a](a.png)', '> ![a](a.png)']) {
    const r = untouched(md, md);
    assert.notEqual(r.source[0].kind, MdBlockKind.PARAGRAPH, '非普通段落: ' + md);
  }
  const tableRun = untouched('| 项 | 图 |\n| --- | --- |\n| a | ![x](a.png) |', '表格');
  assert.equal(tableRun.source.length, 1);
  assert.equal(tableRun.source[0].kind, MdBlockKind.PARAGRAPH);
  untouched('说明 ![a](a.png)\nA | B\n--- | ---\n![x](b.png) | 1', '同段夹带表格');
  const beforeTable = run('说明 ![a](a.png)\n\n| 项 | 图 |\n| --- | --- |\n| a | ![x](b.png) |');
  assert.equal(beforeTable.pictures.size, 1);
  assert.equal(beforeTable.blocks[0].text, '说明 ');
  eq(pic(beforeTable, 1), { path: 'a.png', alt: 'a' });
  assert.equal(beforeTable.blocks[2], beforeTable.source[1], '相邻表格段原样保留');

  // 网络、越界、编码、非法 scheme 全部拒绝并原样保留
  const rejected = [
    'https://e.test/a.png', 'http://e.test/a.png', '<https://e.test/a.png>', '//e.test/a.png',
    '\\\\host\\share\\a.png', 'data:image/png;base64,AAAA', 'file:///etc/a.png', 'javascript:alert(1)/a.png',
    'ftp://e/a.png', 'blob:https://e/1', 'C:/tmp/a.png', '../a.png', 'a/../../b.png', './a/../b.png',
    'a//b.png', 'a/./b.png', '/data/别的/a.png', WS + '-copy/a.png', WS + '/../a.png', 'a\\..\\b.png',
    'a%2f..%2fb.png', 'a%5c..%5cb.png', '%2e%2e/a.png', '%252e%252e/a.png', 'a%2520b.png', 'a.png?x=1',
    'a%3Fx.png', 'a.png#L2', '~', '~/a.png', '.', '..', 'a.png \u540e\u7f00', '', 'a%00.png', 'a%2Fb.png'
  ];
  for (const url of rejected) {
    untouched(`![x](${url})`, url);
  }
  untouched('![x](C:\\work\\other\\a.png)', '工作区外 Windows 绝对路径', WIN);
  untouched('![x](C:/tmp/a.png)', '其他盘符', WIN);

  // alt 与路径防敏感泄漏
  const secret = '/home/alice/secret-ws';
  const sensitive = run(`![图](${secret}/private/photo.png)`, secret);
  const secretPic = pic(sensitive, 0);
  eq(secretPic, { path: 'private/photo.png', alt: '图' });
  assert.ok(!secretPic.path.includes('alice') && !secretPic.path.includes('secret-ws'));
  assert.ok(!sensitive.blocks[0].text.includes('secret-ws') && !sensitive.blocks[0].text.includes('/home'));
  count++;
  const dirty = onlyPic('![图\u202Eevil\u0007](a.png)', { path: 'a.png', alt: '图evil' });
  assert.ok(!dirty.pictures.get(0).alt.includes('\u202E'));
  const longest = onlyPic('![' + 'a'.repeat(300) + '](a.png)', { path: 'a.png', alt: 'a'.repeat(200) });
  assert.equal(longest.pictures.get(0).alt.length, 200);
  const emoji = onlyPic('![' + 'a'.repeat(199) + '\uD83D\uDE00](a.png)', { path: 'a.png', alt: 'a'.repeat(199) });
  const cut = emoji.pictures.get(0).alt;
  const last = cut.charCodeAt(cut.length - 1);
  assert.ok(!(last >= 0xD800 && last <= 0xDBFF), '不得截断代理对');
  count++;

  // 有限上限
  const manyParagraphs = Array.from({ length: 17 }, (_, i) => `![p${i}](p${i}.png)`).join('\n\n');
  const capped = run(manyParagraphs);
  assert.equal(capped.pictures.size, 16);
  eq(Array.from(capped.pictures.keys()), Array.from({ length: 16 }, (_, i) => i));
  assert.equal(capped.blocks.length, 17);
  assert.equal(capped.blocks[16], capped.source[16], '超限段落保持原对象');
  assert.equal(capped.blocks[16].text, '![p16](p16.png)');
  count++;
  const oneParagraph = run(Array.from({ length: 20 }, (_, i) => `![p${i}](p${i}.png)`).join(''));
  assert.equal(oneParagraph.pictures.size, 16);
  assert.equal(oneParagraph.blocks.length, 17);
  assert.equal(oneParagraph.blocks[16].text, Array.from({ length: 4 }, (_, i) => `![p${i + 16}](p${i + 16}.png)`).join(''));
  count++;
  const huge = 'a'.repeat(32769) + '![x](a.png)';
  const hugeRun = run(huge);
  assert.equal(hugeRun.pictures.size, 0);
  assert.equal(hugeRun.blocks, hugeRun.source);
  assert.equal(hugeRun.blocks[0].text, huge);
  count++;

  // 空输入与无图片段落
  const empty = splitMarkdownPictures([], WS, new Map());
  assert.equal(empty.length, 0);
  const plain = run('普通段落\n\n也 **没有** 图片');
  assert.equal(plain.blocks, plain.source);
  assert.equal(plain.pictures.size, 0);
  count++;

  // 引用式图片：完整、折叠、快捷；定义可在后续段落，首项生效，只移除已渲染图片对应的定义行
  const fullRef = run('看图 ![图][id] 完\n\n[id]: img/a.png');
  eq(fullRef.blocks.map(b => b.text), ['看图 ', '', ' 完']);
  eq(pic(fullRef, 1), { path: 'img/a.png', alt: '图' });
  assert.equal(fullRef.blocks.length, 3);
  count++;
  const collapsedRef = onlyPic('![图][]\n\n[图]: a.png', { path: 'a.png', alt: '图' });
  eq(collapsedRef.blocks.length, 1);
  const shortcutRef = onlyPic('![图]\n\n[图]: ./a.png "标题"', { path: 'a.png', alt: '图' });
  eq(shortcutRef.blocks.length, 1);
  const caseRef = onlyPic('![x][My   ID]\n\n[ my id ]: <a b.png> \'标题\'', { path: 'a b.png', alt: 'x' });
  eq(caseRef.pictures.get(0), { path: 'a b.png', alt: 'x' });
  const escapedDef = onlyPic('![x][id]\n\n[id]: my\\ image.png', { path: 'my image.png', alt: 'x' });
  eq(escapedDef.pictures.get(0), { path: 'my image.png', alt: 'x' });
  const indentedDef = onlyPic('![x][id]\n\n   [id]: a.png', { path: 'a.png', alt: 'x' });
  eq(indentedDef.blocks.length, 1);
  untouched('![x][id]\n\n    [id]: a.png', '四空格缩进非定义');
  untouched('![x][id]\n\n[id] : a.png', '定义冒号前空白');
  untouched('![x][id]\n\n> [id]: a.png', '引用块内定义');
  untouched('![x][id]\n\n\x60\x60\x60\n[id]: a.png\n\x60\x60\x60', '围栏内定义');

  const firstWins = run('![x][id]\n\n[id]: a.png\n\n[id]: https://e.test/b.png');
  eq(firstWins.blocks.map(b => b.text), ['', '[id]: https://e.test/b.png']);
  eq(pic(firstWins, 0), { path: 'a.png', alt: 'x' });
  const firstBad = untouched('![x][id]\n\n[id]: https://e.test/a.png\n\n[id]: a.png', '首项网络定义不被后续覆盖');
  assert.equal(firstBad.blocks.length, 3);
  const mixedRef = run('前 ![x][id]\n[id]: a.png\n后');
  eq(mixedRef.blocks.map(b => b.text), ['前 ', '', '\n后']);
  eq(pic(mixedRef, 1), { path: 'a.png', alt: 'x' });
  assert.equal(mixedRef.blocks.length, 3);
  count++;

  const otherLink = run('[文档][doc] 和 ![图][pic]\n\n[doc]: doc.md\n[pic]: a.png');
  eq(otherLink.blocks.map(b => b.text), ['[文档][doc] 和 ', '', '[doc]: doc.md']);
  eq(pic(otherLink, 1), { path: 'a.png', alt: '图' });
  assert.equal(otherLink.blocks.length, 3);
  const sharedLink = run('[文档][pic]\n![图][pic]\n\n[pic]: a.png');
  eq(sharedLink.blocks.map(b => b.text), ['[文档][pic]\n', '', '[pic]: a.png']);
  eq(pic(sharedLink, 1), { path: 'a.png', alt: '图' });
  const shortcutLink = run('见 [pic]\n\n![图][pic]\n\n[pic]: a.png');
  eq(shortcutLink.blocks.map(b => b.text), ['见 [pic]', '', '[pic]: a.png']);
  eq(pic(shortcutLink, 1), { path: 'a.png', alt: '图' });
  count++;

  for (const label of ['missing', 'bad', 'HTTP']) {
    const defs = {
      bad: 'a.svg', HTTP: 'https://e.test/a.png'
    };
    if (label === 'missing') {
      untouched(`![图][${label}]\n\n中的文字`, label);
    } else {
      untouched(`![图][${label}]\n\n[${label}]: ${defs[label]}`, label);
    }
  }
  for (const url of ['../a.png', 'C:/tmp/a.png', '\\\\host\\share\\a.png', 'a//b.png', '/data/别的/a.png']) {
    untouched(`![图][pic]\n\n[pic]: ${url}`, url);
  }
  untouched('\\![图][pic]\n\n[pic]: a.png', '转义引用图片');
  untouched('![a [b]][pic]\n\n[pic]: a.png', '嵌套 alt 引用');
  untouched('![x][bad [nested]]\n\n[bad [nested]]: a.png', '嵌套引用标签');
  untouched('[![图][pic]][other]\n\n[pic]: a.png\n\n[other]: b.md', '链接嵌套引用图片');
  untouched('\x60![图][pic]\x60\n\n[pic]: a.png', '行内代码引用图片');
  untouched('\x60\x60\x60md\n![图][pic]\n\x60\x60\x60\n\n[pic]: a.png', '围栏引用图片');
  const tableRef = untouched('| 项 | 图 |\n| --- | --- |\n| a | ![图][pic] |\n\n[pic]: a.png', '表格引用图片');
  assert.equal(tableRef.blocks.length, 2);
  untouched('说明 ![图][pic]\nA | B\n--- | ---\n![x][pic] | 1\n\n[pic]: a.png', '同段夹带表格引用');
  untouched('![图][pic]\n\n[pic]: a.png "未闭合', '定义标题未闭合');
  untouched('![图][pic]\n\n[pic]: ', '空定义目标');
  count++;

  const manyRefs = Array.from({ length: 17 }, (_, i) => `![p${i}][d${i}]`).join('\n\n') + '\n\n' +
    Array.from({ length: 17 }, (_, i) => `[d${i}]: p${i}.png`).join('\n');
  const cappedRefs = run(manyRefs);
  assert.equal(cappedRefs.pictures.size, 16);
  const cappedTexts = cappedRefs.blocks.map(b => b.text);
  assert.ok(!cappedTexts.join('\n').includes('[d0]:'), '已渲染图片的定义应移除');
  assert.ok(cappedTexts.includes('![p16][d16]'), '超限引用原样保留');
  assert.ok(cappedTexts.includes('[d16]: p16.png'), '超限引用的定义保留');
  count++;
  return count;
}

const total = verify(imageSource);
console.log('基础用例通过: ' + total + ' 项');

if (process.argv.includes('--self-test')) {
  const mutations = [
    ["const end: number = findCodeEnd(text, i, run, budget);\n      if (end === -2) {\n        return undefined;\n      }\n      i = end < 0 ? i + run : end;",
      "const end: number = findCodeEnd(text, i, run, budget);\n      if (end === -2) {\n        return undefined;\n      }\n      i = i + 1;"],
    ['const linkEnd: number = skipLinkAt(text, i, budget, definitions, protectedKeys);', 'const linkEnd: number = 0;'],
    ["if (text.includes('|') && isTableParagraph(text)) {", 'if (false) {'],
    ['/\\.(?:png|jpe?g|webp|gif)$/i', '/\\.(?:png|jpe?g|webp|gif|svg)$/i'],
    ['if (link === undefined || link.line !== 0) {', 'if (link === undefined) {'],
    ['if (isControlCode(raw.charCodeAt(i))) {', 'if (false) {'],
    ['out = out.substring(0, cut);', 'out = out.substring(0, out.length);'],
    ['const MAX_PICTURES: number = 16;', 'const MAX_PICTURES: number = 17;'],
    ['const MAX_PARAGRAPH_CHARS: number = 32768;', 'const MAX_PARAGRAPH_CHARS: number = 65536;'],
    ['if (depth > MAX_PAREN_DEPTH) {', 'if (depth > 100) {'],
    ['if (block.kind !== MdBlockKind.PARAGRAPH || !isPlainImageParagraph(text)) {',
      'if (block.kind !== MdBlockKind.PARAGRAPH) {'],
    ["text: '', spans: [] };", "text: 'x', spans: [] };"],
    ['i += i + 1 < text.length ? 2 : 1;', 'i += 1;'],
    ['if (ch === \'[\') {\n      ok = false;\n      i++;\n      continue;\n    }',
      'if (ch === \'[\') {\n      i++;\n      continue;\n    }'],
    ['if (def !== undefined && !definitions.has(def.key)) {', 'if (def !== undefined) {'],
    ['if (def !== undefined && removedKeys.has(def.key)) {', 'if (def !== undefined) {'],
    ['if (!protectedKeys.has(renderedKeys[r])) {', 'if (true) {'],
    ["const key: string = markdownLabelKey(explicit.length > 0 ? explicit : altRaw);",
      "const key: string = markdownLabelKey(explicit);"],
    ['if (parsed.ref.length > 0) {', 'if (false) {'],
    ['raw = text.substring(destStart, destEnd);\n            end = t + 1;',
      'raw = text.substring(destStart, destEnd);\n            end = -1;']
  ];
  for (const [from, to] of mutations) {
    assert.equal(imageSource.split(from).length, 2, '变异锚点必须唯一: ' + from);
    const mutated = imageSource.replace(from, to);
    assert.throws(() => verify(mutated), assert.AssertionError, '未检出变异: ' + from);
  }
  console.log('self-test 通过: ' + mutations.length + ' 个真实源码变异均被检出');
}