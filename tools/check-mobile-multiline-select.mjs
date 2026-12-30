#!/usr/bin/env node
/** 隔离 VM 回放 MarkdownView.ets 合并选择：分组、编号基线、引用偏移、排除项与多语言 Emoji。
 * 仅使用合成 Markdown，不读取任何实际会话内容。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const markdownSource = read('appstate/src/main/ets/model/Markdown.ets');
const tableSource = read('phone/src/main/ets/mobile/MobileMarkdownTable.ets');

const kinds = markdownSource.match(/export enum MdBlockKind \{([^}]+)\}/)[1];
const MdBlockKind = Object.fromEntries([...kinds.matchAll(/(\w+) = '([^']+)'/g)].map(m => [m[1], m[2]]));
const parserCode = markdownSource.slice(markdownSource.indexOf('function span(')).replaceAll('export ', '');
const parseMarkdown = runInNewContext(stripTypeScriptTypes(parserCode) + '\nparseMarkdown', { MdBlockKind });
const parseMarkdownTable = runInNewContext(
  stripTypeScriptTypes(tableSource).replaceAll('export ', '') + '\nparseMarkdownTable');

class MenuId {
  static of(key) { return new MenuId(key); }
  static COPY = MenuId.of('copy');
  constructor(key) { this.key = key; }
  equals(item) { return item.key === this.key; }
}
const items = [
  { id: MenuId.of('selectAll'), content: '全选' },
  { id: MenuId.of('copy'), content: '复制' },
  { id: MenuId.of('translate'), content: '翻译' }
];
const labels = list => Array.from(list, item => item.content);

function sliceOf(code, from, to, label) {
  const a = code.indexOf(from);
  const b = a < 0 ? -1 : code.indexOf(to, a + from.length);
  if (a < 0 || b < 0) { throw new Error('未找到源码区段: ' + label); }
  return code.slice(a, b);
}

function loadTop(code) {
  const src = sliceOf(code, 'const SYSTEM_TEXT_MENU:', '\nconst STREAM_FADE_DURATION_MS', '选区函数')
    .replace('export function copyMobileText', 'function copyMobileText');
  return runInNewContext(
    stripTypeScriptTypes(src) + '\n({ SYSTEM_TEXT_MENU, selectedBlockText, mergedSelectedText })',
    { MdBlockKind, $r: key => key, copyText: () => Promise.resolve(true) });
}

function loadView(code, top) {
  const groupSrc = sliceOf(code, '  private mergeableBlock(index: number): boolean {', '  build() {', '合并分组');
  const sizeSrc = sliceOf(code, '  private headingSize(level: number): number {', '  private bodyColor(): string {', '字号');
  const measureSrc = sliceOf(code, '  private mergedSpanSize(span: MergedSpan): number {', '  /** 相邻段落', '合并字号');
  const body = [groupSrc, sizeSrc, measureSrc].join('\n').trimEnd();
  return runInNewContext(stripTypeScriptTypes('class MarkedView {\n' + body + '\n}\nMarkedView'), {
    MdBlockKind, parseMarkdownTable, TextMenuItemId: MenuId, $r: key => key,
    SYSTEM_TEXT_MENU: top.SYSTEM_TEXT_MENU, mergedSelectedText: top.mergedSelectedText
  });
}

function createView(MarkedView, blocks, options = {}) {
  const view = new MarkedView();
  view.blocks = blocks;
  view.streaming = options.streaming === true;
  view.pictures = options.pictures;
  view.formulas = options.formulas;
  view.blockVersions = options.versions ?? [];
  view.quoteEnabled = options.quoteEnabled !== false;
  view.onQuote = options.onQuote;
  view.bodySize = 15;
  view.codeSize = 13;
  view.refreshMergedGroups();
  return view;
}

function verify(code) {
  const eq = (actual, expected, message) =>
    assert.deepEqual(JSON.parse(JSON.stringify(actual)), expected, message);
  const parse = md => parseMarkdown(md);
  const top = loadTop(code);
  const MarkedView = loadView(code, top);
  const M = top.mergedSelectedText;

  // 1. 相邻标题/段落/列表项合并分组与合并片段结构
  const SAMPLE = '# 标题 🌿\n\n第一段 αβ 2026\n\n- 项目 A\n\n2. 第二项 🌟';
  const sampleBlocks = parse(SAMPLE);
  eq(Array.from(sampleBlocks, b => b.kind),
    [MdBlockKind.HEADING, MdBlockKind.PARAGRAPH, MdBlockKind.LIST_ITEM, MdBlockKind.LIST_ITEM]);
  const view = createView(MarkedView, sampleBlocks);
  assert.equal(view.mergedStart(0), true);
  assert.equal(view.mergedFollower(0), false);
  for (const i of [1, 2, 3]) {
    assert.equal(view.mergedFollower(i), true, '跟随块 ' + i);
    assert.equal(view.mergedStart(i), false, '跟随块不作为组首 ' + i);
  }
  assert.equal(view.groupOwner.join(','), '0,0,0,0');
  assert.equal(view.groupEnds.join(','), '4,-1,-1,-1');
  const spans = view.groupSpansByStart(0);
  eq(Array.from(spans, s => [s.text, s.marker, s.separator]), [
    ['标题 🌿', false, false],
    ['\n', false, true],
    ['第一段 αβ 2026', false, false],
    ['\n', false, true],
    ['· ', true, false],
    ['项目 A', false, false],
    ['\n', false, true],
    ['2. ', true, false],
    ['第二项 🌟', false, false]
  ]);
  eq(Array.from(spans, s => s.headingLevel), [1, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.equal(view.groupSpansByStart(1).length, 0, '非组首不单独构建合并片段');
  assert.equal(view.groupSpansByStart(0), spans, '命中原生组缓存');
  view.blockVersions = [1, 2, 3, 4];
  assert.equal(view.groupStamp(0), ':0:4:4');
  assert.equal(view.groupStamp(1), '');
  view.blockVersions = [5, 2, 3, 4];
  assert.equal(view.groupStamp(0), ':0:4:5', '组内任一成员版本变化刷新组键');

  // 2. 配对要求、单块不合并、特殊块拆分与排除
  const pair = createView(MarkedView, parse('甲\n\n乙'));
  assert.equal(pair.mergedStart(0), true);
  assert.equal(pair.mergedFollower(1), true);
  eq(Array.from(pair.groupSpansByStart(0), s => s.text), ['甲', '\n', '乙']);
  const single = createView(MarkedView, parse('只有一个段落'));
  assert.equal(single.mergedStart(0), false);
  assert.equal(single.mergedFollower(0), false);
  assert.equal(single.groupSpansByStart(0).length, 0);

  const codeBlocks = parse('甲\n\n# 乙\n\n```js\nconst a = 1;\n```\n\n丙\n\n- 丁');
  eq(Array.from(codeBlocks, b => b.kind), [MdBlockKind.PARAGRAPH, MdBlockKind.HEADING, MdBlockKind.CODE,
    MdBlockKind.PARAGRAPH, MdBlockKind.LIST_ITEM]);
  const codeView = createView(MarkedView, codeBlocks);
  assert.equal(codeView.groupOwner.join(','), '0,0,-1,3,3');
  assert.equal(codeView.groupEnds.join(','), '2,-1,-1,5,-1');
  assert.equal(codeView.mergedStart(0), true);
  assert.equal(codeView.mergedFollower(1), true);
  assert.equal(codeView.mergedFollower(2), false);
  assert.equal(codeView.mergedStart(2), false);
  assert.equal(codeView.groupSpansByStart(2).length, 0, '代码块不参与合并');
  assert.equal(codeView.mergedStart(3), true);
  assert.equal(codeView.mergedFollower(4), true);
  assert.equal(codeView.mergedStart(4), false);

  const quoteView = createView(MarkedView, parse('甲\n\n> 引\n\n乙'));
  assert.equal(quoteView.groupOwner.join(','), '-1,-1,-1');
  assert.equal(quoteView.mergedStart(0), false);
  const ruleView = createView(MarkedView, parse('甲\n\n---\n\n乙'));
  assert.equal(ruleView.groupOwner.join(','), '-1,-1,-1');
  assert.equal(ruleView.mergedStart(0), false);

  const trio = parse('甲\n\n乙\n\n丙');
  const pictureMid = createView(MarkedView, trio, { pictures: new Map([[1, { path: 'pic.png', alt: '' }]]) });
  assert.equal(pictureMid.groupOwner.join(','), '-1,-1,-1');
  const pictureHead = createView(MarkedView, trio, { pictures: new Map([[0, { path: 'pic.png', alt: '' }]]) });
  assert.equal(pictureHead.mergedStart(0), false);
  assert.equal(pictureHead.mergedStart(1), true);
  assert.equal(pictureHead.mergedFollower(2), true);
  eq(Array.from(pictureHead.groupSpansByStart(1), s => s.text), ['乙', '\n', '丙']);
  const formulaMid = createView(MarkedView, trio, { formulas: new Map([[1, { source: 'x' }]]) });
  assert.equal(formulaMid.groupOwner.join(','), '-1,-1,-1');
  const both = createView(MarkedView, trio, {
    pictures: new Map([[0, { path: 'p.png', alt: '' }]]), formulas: new Map([[1, { source: 'x' }]])
  });
  assert.equal(both.groupOwner.join(','), '-1,-1,-1');

  const tableBlocks = parse('前\n\n| 名称 | 数 |\n| --- | --- |\n| 甲 | 1 |\n\n后');
  assert.equal(tableBlocks.length, 3);
  assert.equal(tableBlocks[1].kind, MdBlockKind.PARAGRAPH);
  assert.notEqual(parseMarkdownTable(tableBlocks[1].text), undefined);
  const tableView = createView(MarkedView, tableBlocks);
  assert.equal(tableView.groupOwner.join(','), '-1,-1,-1', '表格段落不参与合并');
  assert.equal(tableView.mergedStart(0), false);
  assert.equal(createView(MarkedView, parse('a | b\n\nc')).mergedStart(0), true, '单行竖线仍可合并');
  assert.equal(createView(MarkedView, parse('a | b\nc | d\n\n尾')).mergedStart(0), true, '非表格多行竖线仍可合并');

  // 3. 流式不合并与缓存刷新
  const streamView = createView(MarkedView, sampleBlocks, { streaming: true });
  assert.equal(streamView.groupOwner.join(','), '-1,-1,-1,-1');
  assert.equal(streamView.mergedStart(0), false);
  assert.equal(streamView.mergedFollower(1), false);
  assert.equal(streamView.groupSpansByStart(0).length, 0);
  const flipView = createView(MarkedView, sampleBlocks);
  const beforeSpan = flipView.groupSpansByStart(0);
  assert.equal(beforeSpan.length, 9);
  flipView.streaming = true;
  assert.equal(flipView.groupSpansByStart(0).length, 0);
  flipView.streaming = false;
  const rebuilt = flipView.groupSpansByStart(0);
  assert.equal(rebuilt.length, 9);
  assert.notEqual(rebuilt, beforeSpan, '流式结束重建合并片段');
  flipView.blocks = parse('# 标题 🌿\n\n第一段 αβ 2026\n\n- 项目 A\n\n2. 第二项 🟢');
  const changed = flipView.groupSpansByStart(0);
  assert.equal(changed[changed.length - 1].text, '第二项 🟢', '块数组替换后不使用旧缓存');
  assert.notEqual(changed, rebuilt);

  // 4. 引用偏移：换行、列表符号跳过、数字与边界
  const full = Array.from(spans, s => s.text).join('');
  assert.equal(full, '标题 🌿\n第一段 αβ 2026\n· 项目 A\n2. 第二项 🌟', '合并文本保留换行与列表数字');
  const at = text => {
    const index = full.indexOf(text);
    assert.ok(index >= 0, '样例缺少: ' + text);
    return index;
  };
  const sel = range => M(spans, range);
  const ALL = '标题 🌿\n第一段 αβ 2026\n项目 A\n第二项 🌟';
  assert.equal(sel({ start: 0, end: full.length }), ALL, '全选跳过列表符号并用换行衔接');
  assert.equal(sel({ start: full.length, end: 0 }), ALL, '逆序选区归一');
  assert.equal(sel({ start: at('题'), end: at('α') + 1 }), '题 🌿\n第一段 α', '跨标题与段落');
  assert.equal(sel({ start: at('β'), end: at('第二项') + 3 }), 'β 2026\n项目 A\n第二项', '跨段落与有序列表');
  const sep1 = full.indexOf('\n');
  assert.equal(sel({ start: sep1, end: at('第一段') + 3 }), '第一段', '从分隔符起始无前导换行');
  assert.equal(sel({ start: at('标题'), end: sep1 + 1 }), '标题 🌿', '止于分隔符无尾随换行');
  assert.equal(sel({ start: at('2. '), end: at('2. ') + 3 }), '', '仅选编号不回填');
  assert.equal(sel({ start: at('· '), end: at('· ') + 2 }), '', '仅选无序符号不回填');
  assert.equal(sel({ start: sep1, end: sep1 + 1 }), '', '仅选分隔符不回填');
  const sep2 = full.indexOf('\n· ');
  assert.equal(sel({ start: sep2, end: sep2 + 3 }), '', '仅跨分隔符与列表符号不回填');
  assert.equal(sel({ start: at('项目 A') + 2, end: at('项目 A') + 3 }), '', '纯空白不回填');
  const marker2 = at('2. ');
  assert.equal(sel({ start: marker2, end: at('第二项') + 2 }), '第二', '起始落在编号内不泄漏编号');
  assert.equal(sel({ start: marker2 + 1, end: at('第二项') + 3 }), '第二项');
  for (const range of [
    { start: 0, end: 0 }, { start: at('标题'), end: at('标题') }, { start: -1, end: 2 }, { start: 2, end: -3 },
    { start: 1.5, end: 3 }, { start: 0, end: Number.NaN }, { start: undefined, end: 2 }, { start: 0, end: null },
    { start: full.length + 5, end: full.length + 9 }
  ]) {
    assert.equal(M(spans, range), '', '无效选区 ' + JSON.stringify(range));
  }

  // 5. 多语言与 Emoji：整字形保留，切半代理对不回填
  const leaf = full.indexOf('🌿');
  assert.equal(leaf, 3);
  assert.equal(full.substring(leaf, leaf + 2), '🌿');
  assert.equal(sel({ start: leaf, end: leaf + 2 }), '🌿');
  assert.equal(sel({ start: leaf + 1, end: leaf + 2 }), '', '低位代理起头不回填');
  assert.equal(sel({ start: leaf, end: leaf + 1 }), '', '高位代理结尾不回填');
  assert.equal(sel({ start: leaf + 2, end: leaf }), '🌿', '逆序整字形保留');
  assert.equal(sel({ start: leaf, end: at('第一段') + 1 }), '🌿\n第');
  assert.equal(sel({ start: leaf + 1, end: at('第一段') + 1 }), '', '跨行但起头为半个 Emoji 不回填');
  assert.equal(sel({ start: 0, end: leaf + 1 }), '', '跨行但结尾为半个 Emoji 不回填');
  const intlSpans = createView(MarkedView, parse('# 日本語 🗾\n\nこんにちは 👋 안녕 مرحبا\n\n10. 한국어 🚀')).groupSpansByStart(0);
  const intlFull = Array.from(intlSpans, s => s.text).join('');
  assert.equal(intlFull, '日本語 🗾\nこんにちは 👋 안녕 مرحبا\n10. 한국어 🚀');
  assert.equal(intlSpans[4].marker, true);
  assert.equal(intlSpans[4].text, '10. ');
  assert.equal(M(intlSpans, { start: 0, end: intlFull.length }), '日本語 🗾\nこんにちは 👋 안녕 مرحبا\n한국어 🚀');
  const gear = intlFull.indexOf('🗾');
  assert.equal(M(intlSpans, { start: gear, end: gear + 2 }), '🗾');
  assert.equal(M(intlSpans, { start: gear + 1, end: gear + 2 }), '');
  assert.equal(M(intlSpans, { start: gear, end: gear + 1 }), '');
  const z1 = { text: 'A ', marker: false, separator: false };
  const z2 = { text: '👨‍👩‍👧', marker: false, separator: false };
  const z3 = { text: ' B', marker: false, separator: false };
  const zSpans = [z1, z2, z3];
  const zFull = 'A ' + z2.text + ' B';
  assert.equal(M(zSpans, { start: 0, end: zFull.length }), zFull);
  assert.equal(M(zSpans, { start: 2, end: 2 + z2.text.length }), z2.text);
  assert.equal(M(zSpans, { start: 3, end: 2 + z2.text.length }), '', 'ZWJ 序列中切代理对不回填');
  assert.equal(M(zSpans, { start: 0, end: 2 + z2.text.length - 1 }), '', 'ZWJ 序列尾切代理对不回填');

  // 6. 富文本样式透传与块内行内偏移
  const styledBlocks = parse('甲 **粗体** `码` 乙\n\n[链接](https://example.test) 丙');
  assert.equal(styledBlocks.length, 2);
  const styledSpans = createView(MarkedView, styledBlocks).groupSpansByStart(0);
  const bold = Array.from(styledSpans).find(s => s.text === '粗体');
  const codeSpan = Array.from(styledSpans).find(s => s.text === '码');
  const linkSpan = Array.from(styledSpans).find(s => s.text === '链接');
  assert.ok(bold && bold.bold === true && !bold.marker && !bold.separator);
  assert.ok(codeSpan && codeSpan.code === true);
  assert.ok(linkSpan && linkSpan.href === 'https://example.test');
  const styledFull = Array.from(styledSpans, s => s.text).join('');
  assert.equal(styledFull, '甲 粗体 码 乙\n链接 丙');
  assert.equal(M(styledSpans, { start: styledFull.indexOf('粗'), end: styledFull.indexOf('丙') + 1 }),
    '粗体 码 乙\n链接 丙');

  // 7. 编号基线：列表编号/分隔符与正文同字号同行高，标题按标题字号
  const headingSpan = spans[0];
  const bodySpan = spans[2];
  assert.equal(view.mergedSpanSize(headingSpan), 20);
  assert.equal(view.mergedSpanLineHeight(headingSpan), 31);
  assert.equal(view.mergedSpanSize(bodySpan), 15);
  assert.equal(view.mergedSpanLineHeight(bodySpan), 23.25);
  assert.equal(view.mergedSpanSize({ ...bodySpan, code: true }), 14, '行内代码字号取代码基准');
  assert.equal(view.mergedSpanLineHeight({ ...bodySpan, code: true }), 23.25);
  const render = sliceOf(code, '  mergedTextView(start: number) {', '  private cellBlock(value: string): MdBlock {', '合并文本渲染');
  const markerMatch = render.match(/if \(span\.marker\) \{([\s\S]*?)\} else if \(span\.separator\) \{/);
  const sepMatch = render.match(/if \(span\.separator\) \{([\s\S]*?)\} else if \(span\.href\.length/);
  assert.ok(markerMatch && sepMatch, '合并文本需区分编号与分隔符分支');
  const compact = text => text.replace(/\s+/g, ' ');
  const markerBody = compact(markerMatch[1]);
  assert.match(markerBody, /Span\(span\.text\)/);
  assert.match(markerBody, /\.fontSize\(this\.bodySize\)/);
  assert.match(markerBody, /\.fontWeight\(FontWeight\.Normal\)/);
  assert.match(markerBody, /\.fontColor\(this\.accentColor\)/);
  assert.match(markerBody, /\.lineHeight\(this\.bodySize \* 1\.55\)/);
  const sepBody = compact(sepMatch[1]);
  assert.match(sepBody, /Span\(span\.text\)/);
  assert.match(sepBody, /\.fontSize\(this\.bodySize\)/);
  assert.match(sepBody, /\.lineHeight\(this\.bodySize \* 1\.55\)/);
  assert.equal(view.mergedSpanLineHeight(bodySpan), 15 * 1.55, '编号/分隔行高与正文一致');
  assert.match(compact(render), /\.copyOption\(CopyOptions\.LocalDevice\) \.editMenuOptions\(this\.mergedQuoteMenu\(start\)\)/);
  assert.match(code, /if \(!this\.mergedFollower\(index\)\) \{\s*if \(this\.mergedStart\(index\)\) \{\s*this\.mergedTextView\(index\)/);

  // 8. 合并组引用菜单与系统菜单保护
  assert.equal(top.SYSTEM_TEXT_MENU.onCreateMenu(items), items);
  assert.equal(top.SYSTEM_TEXT_MENU.onMenuItemClick(items[0], { start: 0, end: 1 }), false);
  const quoted = [];
  const menuView = createView(MarkedView, sampleBlocks, { onQuote: text => quoted.push(text) });
  const options = menuView.mergedQuoteMenu(0);
  assert.notEqual(options, top.SYSTEM_TEXT_MENU);
  const shown = options.onCreateMenu(items);
  const withQuote = ['全选', '复制', 'app.string.chat_quote', '翻译'];
  eq(labels(shown), withQuote);
  eq(labels(options.onPrepareMenu(shown)), withQuote, '调整选区后只显示一项引用');
  eq(labels(options.onCreateMenu([{ id: MenuId.of('chat.reply.quote'), content: '旧' }, items[0], items[1]])),
    ['全选', '复制', 'app.string.chat_quote']);
  eq(labels(options.onCreateMenu([items[0]])), ['全选'], '系统禁用复制时不插入引用');
  assert.equal(items.length, 3, '不修改系统菜单入参');
  const quote = shown[2];
  const titleEnd = at('🌿') + 2;
  for (const item of items) { assert.equal(options.onMenuItemClick(item, { start: 0, end: titleEnd }), false); }
  assert.equal(quoted.length, 0);
  assert.equal(options.onMenuItemClick(quote, { start: 0, end: titleEnd }), true);
  eq(quoted.splice(0), ['标题 🌿']);
  assert.equal(options.onMenuItemClick(quote, { start: marker2, end: marker2 + 3 }), true);
  assert.equal(quoted.length, 0, '仅选编号不回调引用');
  assert.equal(options.onMenuItemClick(quote, { start: 0, end: full.length }), true);
  eq(quoted.splice(0), [ALL]);
  assert.equal(menuView.mergedQuoteMenu(1), top.SYSTEM_TEXT_MENU, '非组首没有合并引用菜单');
  for (const patch of [{ quoteEnabled: false }, { streaming: true }, { onQuote: undefined }]) {
    const gv = createView(MarkedView, sampleBlocks, { onQuote: text => quoted.push(text) });
    const opts = gv.mergedQuoteMenu(0);
    Object.assign(gv, patch);
    opts.onMenuItemClick(quote, { start: 0, end: titleEnd });
    assert.equal(quoted.length, 0, '状态改变后不能继续回填引用');
    assert.equal(gv.mergedQuoteMenu(0), top.SYSTEM_TEXT_MENU);
  }
  return top;
}

const viewSource = read('phone/src/main/ets/mobile/MarkdownView.ets');
verify(viewSource);
const summary = 'Markdown 合并选择：相邻块分组、编号基线、引用偏移、图片/公式/表格/代码排除、流式与缓存、跨行换行与列表数字、多语言 Emoji、引用菜单';

if (process.argv.includes('--self-test')) {
  const mutations = [
    ["selected += '\\n';", "selected += '';"],
    ['pendingBreak = true;', 'pendingBreak = false;'],
    ['} else if (!span.marker) {', '} else if (true) {'],
    ['!selected.trim()', 'false'],
    ['\\uDC00-\\uDFFF', '\\uDC00-\\uDC00'],
    ['Math.min(first, last)', 'first'],
    ['j - i >= 2', 'j - i >= 3'],
    ['this.streaming !== true', 'true'],
    [' &&\n      block.kind !== MdBlockKind.LIST_ITEM', ''],
    ['if (this.pictures?.has(index) || this.formulas?.has(index)) {', 'if (false) {'],
    ['parseMarkdownTable(block.text) !== undefined) {', 'false) {'],
    ["false, false, '', true, false));", "false, false, '', false, false));"],
    ["'', false, true));", "'', false, false));"],
    ['return `:${index}:${end}:${version}`;', 'return `:${index}:${end}:0`;'],
    ['    this.mergedCache = undefined;\n    const owner: number[] = [];', '    const owner: number[] = [];'],
    ['return owner >= 0 && owner !== index;', 'return owner >= 0;'],
    ['if (spans.length === 0) {', 'if (false) {'],
    ['if (selected) { this.onQuote(selected); }', 'this.onQuote(selected);'],
    ['return span.code ? this.inlineCodeSize(base) : base;', 'return base;'],
    ['return this.bodySize + 5;', 'return this.bodySize;'],
    ['.fontSize(this.bodySize)', '.fontSize(this.bodySize + 1)'],
    ['.lineHeight(this.bodySize * 1.55)', '.lineHeight(this.bodySize)']
  ];
  for (const [from, to] of mutations) {
    const mutant = viewSource.replaceAll(from, to);
    assert.notEqual(mutant, viewSource, '变异未命中: ' + from);
    assert.throws(() => verify(mutant), assert.AssertionError, '变异未被检出: ' + from);
  }
  console.log('self-test 通过: ' + mutations.length + ' 个源码变异均被检出');
}
console.log('PASS ' + summary);
