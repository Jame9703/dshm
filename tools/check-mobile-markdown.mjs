#!/usr/bin/env node
/** 直接运行共享解析器和手机视图的块更新逻辑。自检只在内存中注入回归。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const tableSource = read('phone/src/main/ets/mobile/MobileMarkdownTable.ets').replaceAll('export ', '');
const {liveMarkdownTable, splitTableParagraph, tableHitAt, parseMarkdownTable} = runInNewContext(stripTypeScriptTypes(tableSource) + '\n({liveMarkdownTable, splitTableParagraph, tableHitAt, parseMarkdownTable})');
const model = read('appstate/src/main/ets/model/Markdown.ets');
const source = read('phone/src/main/ets/mobile/MarkdownView.ets');
const frontmatterSource = read('phone/src/main/ets/mobile/MobileFrontmatter.ets').replaceAll('export ', '');
const { splitFrontmatter, parseFrontmatterFields } = runInNewContext(stripTypeScriptTypes(frontmatterSource) +
  '\n({ splitFrontmatter, parseFrontmatterFields })');
// strip 模式不转换 TS 枚举，取实际 MdBlockKind 值给同一份解析器使用。
const kinds = model.match(/export enum MdBlockKind \{([^}]+)\}/)[1];
const MdBlockKind = Object.fromEntries([...kinds.matchAll(/(\w+) = '([^']+)'/g)].map(m => [m[1], m[2]]));
const parser = model.slice(model.indexOf('function span(')).replaceAll('export ', '');
const { parseMarkdown, parseInline } = runInNewContext(stripTypeScriptTypes(parser) +
  '\n({ parseMarkdown, parseInline })', { MdBlockKind });
// The outer fence length controls closure. Inner Markdown examples stay selectable as one code block.
for (const mark of ['\x60','~']) {
  const open = mark.repeat(4), short = mark.repeat(3);
  const inner = ['Intro',short+'python','x = 7',short,'End[^a]'].join('\n');
  const result = parseMarkdown(open+'Markdown title=test\n'+inner+'\n'+open+mark+'\n\nOutside');
  assert.equal(result.length,2);
  assert.equal(result[0].text,inner);
  assert.equal(result[0].closed,true);
  assert.equal(result[1].text,'Outside');
  const partial = parseMarkdown(open+'python\n'+short+'\n'+short+' '+mark)[0];
  assert.equal(partial.closed,false);
  assert.equal(partial.text,short+'\n'+short+' '+mark);
}
const inlineOffsetSource = read('phone/src/main/ets/mobile/MobileInlineOffset.ets')
  .replace(/^import .*$/gm,'').replaceAll('export ','');
const inlineVisibleOffset = runInNewContext(stripTypeScriptTypes(inlineOffsetSource)+'\ninlineVisibleOffset');
function verifyInlineOffset(map) {
  const raw = '🍁 **bold** then *italic* ~~gone~~ and \x60code\x60 [链接](https://example.org) 末尾';
  const spans = parseInline(raw);
  const visible = spans.map(s=>s.text).join('');
  for(const phrase of ['🍁','bold','italic','gone','code','链接','末尾']){
    assert.equal(map(raw,spans,raw.indexOf(phrase)),visible.indexOf(phrase),phrase);
  }
  for(const offset of [1,-1,raw.length,raw.indexOf('https'),raw.indexOf('**')]){
    assert.equal(map(raw,spans,offset),-1,String(offset));
  }
  assert.equal(map(raw,parseInline(raw+'changed'),raw.indexOf('末尾')),-1);
  const cmd=String.raw`printf '%s\n' C:\Users\测试\a.txt 空\ 格`;
  assert.equal(parseInline(cmd).map(s=>s.text).join(''),cmd);
  assert.equal(map(cmd,parseInline(cmd),cmd.indexOf('a.txt')),cmd.indexOf('a.txt'));
  assert.equal(parseInline('\\*demo\\*').map(s=>s.text).join(''),'*demo*');
  const escaped='prefix \\* sample';
  assert.equal(map(escaped,parseInline(escaped),escaped.indexOf('sample')),7+2);
  assert.equal(map('**x** **x**',parseInline('**x** **x**'),8),2);
  assert.equal(map('['.repeat(131073),[],1),-1);
}
verifyInlineOffset(inlineVisibleOffset);
if(process.argv.includes('--self-test')){
  assert.throws(()=>verifyInlineOffset((raw,spans,i)=>i),assert.AssertionError);
  assert.throws(()=>verifyInlineOffset(()=>-1),assert.AssertionError);
}
const links = read('phone/src/main/ets/mobile/MobileFileLink.ets').replace(/^import .*;$/gm, '').replaceAll('export ', '');
const repairMobileLinkTargets = runInNewContext(stripTypeScriptTypes(links) + '\nrepairMobileLinkTargets');

function skipQuoted(text, index) {
  const quote = text[index];
  let i = index + 1;
  while (i < text.length) {
    if (text[i] === '\\') { i += 2; continue; }
    if (text[i] === quote) return i + 1;
    i++;
  }
  return i;
}

function skipRegex(text, index) {
  let i = index + 1;
  let inClass = false;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\\') { i += 2; continue; }
    if (ch === '[') { inClass = true; }
    else if (ch === ']') { inClass = false; }
    else if (ch === '/' && !inClass) {
      i++;
      while (i < text.length && /[a-z]/i.test(text[i])) i++;
      return i;
    } else if (ch === '\n') {
      return i;
    }
    i++;
  }
  return i;
}

function regexAllowed(prev) {
  return !prev || /[=(:,;!&|?{}\[\]\n]/.test(prev);
}

/** 从 open 位置的 { 找到配对的 }，跳过字符串、模板、注释和正则字面量。 */
function findMatchingBrace(text, open) {
  assert.equal(text[open], '{', '配对起点不是左花括号');
  let depth = 0;
  let prev = '';
  let i = open;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '/' && text[i + 1] === '/') {
      const next = text.indexOf('\n', i + 2);
      i = next < 0 ? text.length : next + 1;
      prev = '\n';
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      const next = text.indexOf('*/', i + 2);
      assert.ok(next >= 0, '块注释未闭合');
      i = next + 2;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      i = skipQuoted(text, i);
      prev = '"';
      continue;
    }
    if (ch === '/' && regexAllowed(prev)) {
      i = skipRegex(text, i);
      prev = '/';
      continue;
    }
    if (ch === '{') {
      depth++;
      prev = '{';
      i++;
      continue;
    }
    if (ch === '}') {
      depth--;
      prev = '}';
      if (depth === 0) return i;
      i++;
      continue;
    }
    if (!/\s/.test(ch)) prev = ch;
    i++;
  }
  throw new Error('花括号未闭合');
}

/** 按组件名提取 struct 内部，不依赖缩进，也不会先撞到前面的子组件。 */
function extractStructBody(text, name) {
  const match = new RegExp('(?:^|[^\\w$])struct\\s+' + name + '\\b').exec(text);
  assert.ok(match, '找不到组件 ' + name);
  const open = text.indexOf('{', match.index + match[0].length);
  assert.ok(open >= 0, '组件缺少左花括号 ' + name);
  const close = findMatchingBrace(text, open);
  return text.slice(open + 1, close);
}

function stripDecorators(header) {
  let out = header;
  for (let guard = 0; guard < 20; guard++) {
    const next = out.replace(/^\s*@[\w$]+(?:\([^)]*\))?\s*/, '');
    if (next === out) break;
    out = next;
  }
  return out;
}

/** 提取结构体顶层成员方法，头部与闭合由括号配对决定，与缩进无关。 */
function topLevelMethods(body) {
  const methods = new Map();
  let header = '';
  let headerStart = 0;
  let i = 0;
  while (i < body.length) {
    const ch = body[i];
    if (ch === '/' && body[i + 1] === '/') {
      const next = body.indexOf('\n', i + 2);
      i = next < 0 ? body.length : next + 1;
      header += '\n';
      continue;
    }
    if (ch === '/' && body[i + 1] === '*') {
      const next = body.indexOf('*/', i + 2);
      assert.ok(next >= 0, '块注释未闭合');
      i = next + 2;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      const next = skipQuoted(body, i);
      header += '""';
      i = next;
      continue;
    }
    if (ch === '{') {
      const close = findMatchingBrace(body, i);
      const cleaned = stripDecorators(header).trim();
      const match = cleaned.match(/^(?:(?:private|public|protected|static|readonly|async|get|set)\s+)*([A-Za-z_$][\w$]*)\s*(?:<[^>{}]*>)?\s*\(/);
      if (match && !['if', 'for', 'while', 'switch', 'catch', 'function'].includes(match[1])) {
        methods.set(match[1], {
          name: match[1],
          text: body.slice(headerStart, close + 1),
          inner: body.slice(i + 1, close),
          builder: /@Builder\b/.test(header)
        });
      }
      i = close + 1;
      header = '';
      headerStart = i;
      continue;
    }
    if (ch === ';') {
      i++;
      header = '';
      headerStart = i;
      continue;
    }
    if (header.length === 0 && /\s/.test(ch)) {
      i++;
      headerStart = i;
      continue;
    }
    header += ch;
    i++;
  }
  return methods;
}

function methodOf(body, name, label) {
  const method = topLevelMethods(body).get(name);
  assert.ok(method, label + ' 缺少方法 ' + name);
  return method;
}

/** 提取源码顶层函数或类声明，结束位置由配对花括号确定。 */
function topLevelDeclaration(text, pattern, label) {
  const match = pattern.exec(text);
  assert.ok(match, '缺少顶层声明 ' + label);
  const open = text.indexOf('{', match.index + match[0].length);
  assert.ok(open >= 0, '顶层声明缺少花括号 ' + label);
  const close = findMatchingBrace(text, open);
  return text.slice(match.index, close + 1);
}

function fadeLibrary(view) {
  const helpers = [
    topLevelDeclaration(view, /(?:^|\n)[ \t]*function\s+streamFadeStartColor\s*\(/, 'streamFadeStartColor'),
    topLevelDeclaration(view, /(?:^|\n)[ \t]*function\s+fadeSpan\s*\(/, 'fadeSpan'),
    topLevelDeclaration(view, /(?:^|\n)[ \t]*function\s+fadeSpanCopy\s*\(/, 'fadeSpanCopy'),
    topLevelDeclaration(view, /(?:^|\n)[ \t]*class\s+FadeRun\b/, 'FadeRun'),
    topLevelDeclaration(view, /(?:^|\n)[ \t]*class\s+FadeSpanSplit\b/, 'FadeSpanSplit'),
    topLevelDeclaration(view, /(?:^|\n)[ \t]*function\s+splitFadeSpans\s*\(/, 'splitFadeSpans'),
    topLevelDeclaration(view, /(?:^|\n)[ \t]*class\s+StreamFadeFrame\b/, 'StreamFadeFrame')
  ].join('\n');
  const durationMatch = view.match(/(?:^|\n)[ \t]*const\s+STREAM_FADE_DURATION_MS\s*:\s*number\s*=\s*([^;]+);/);
  assert.ok(durationMatch, '缺少 STREAM_FADE_DURATION_MS');
  const duration = Number(durationMatch[1]);
  assert.ok(Number.isFinite(duration) && duration > 0, '渐显时长必须为正数');
  const alphaMatch = view.match(/(?:^|\n)[ \t]*const\s+STREAM_FADE_START_ALPHA\s*:\s*string\s*=\s*'([^']*)';/);
  assert.ok(alphaMatch, '缺少 STREAM_FADE_START_ALPHA');
  const startAlpha = alphaMatch[1];
  assert.match(startAlpha, /^#[0-9a-fA-F]{2}$/, '渐显起始透明度必须是两位十六进制颜色前缀');
  const lib = runInNewContext(stripTypeScriptTypes(helpers) +
    '\n({ streamFadeStartColor, fadeSpan, fadeSpanCopy, splitFadeSpans, FadeRun, FadeSpanSplit, StreamFadeFrame })',
    { FrameCallback: class {}, STREAM_FADE_START_ALPHA: startAlpha });
  return { lib, duration, startAlpha };
}

function verify(view) {
  const markdown = extractStructBody(view, 'MarkdownView');
  const fade = extractStructBody(view, 'StreamFadeText');
  const markdownBuild = methodOf(markdown, 'build', 'MarkdownView').inner;
  assert.match(markdown, /@Prop text: string/);
  assert.ok(markdown.includes('copyMobileText(this.getUIContext(), block.text)'));
  assert.ok(markdown.includes('.fontFamily(this.codeFamily)') && markdown.includes('.fontFamily(this.bodyFamily)'));
  const messageColumn = methodOf(markdown, 'messageColumn', 'MarkdownView').inner;
  assert.match(markdownBuild, /if \(this\.settledSelection\(\)\) \{\s*SelectionContainer\(\{ controller: this\.selectionControllerValue\(\) \}\) \{\s*this\.messageColumn\(\)\s*\}[\s\S]*?this\.selectionQuoteMenu\(\)[\s\S]*?\} else \{\s*this\.messageColumn\(\)/);
  assert.match(messageColumn, /ForEach\(this\.blocksFor\(this\.text\),/);
  assert.match(messageColumn, /this\.blockView\(block, index\)/);
  assert.match(messageColumn, /=> this\.blockKey\(index\)/);
  assert.match(messageColumn, /this\.previewDocument && !this\.streaming[\s\S]*?this\.FrontmatterBox\(\)/);
  const markdownMethods = topLevelMethods(markdown);
  assert.ok(markdownMethods.has('FrontmatterBox') && markdownMethods.get('FrontmatterBox').builder, '缺少元数据卡片');
  for (const part of ['this.frontmatterFallback()', 'this.frontmatterFields()', 'field.key', 'field.value',
    'field.block ? this.codeFamily : this.bodyFamily', 'CopyOptions.LocalDevice']) {
    assert.ok(markdownMethods.get('FrontmatterBox').text.includes(part), '元数据卡片缺少 ' + part);
  }
  assert.doesNotMatch(markdown, /@State\s+private blocks|@Watch\('onTextChanged'\)|aboutToAppear\(/);
  for (const needed of ['fadeStartFor', 'fadeStartOf', 'blocksFor', 'sameBlock', 'isPlainText', 'blockKey', 'quoteMenu']) {
    assert.ok(markdownMethods.has(needed), 'MarkdownView 缺少方法 ' + needed);
  }
  const methods = Array.from(markdownMethods.values())
    .filter(method => method.name !== 'build' && !method.builder)
    .map(method => method.text).join('\n');
  let lexes = 0;
  let parses = 0;
  const create = runInNewContext(stripTypeScriptTypes('() => new class {\n' + methods + '\n}'), {
    inlineVisibleOffset, StreamFadeFrame: class { constructor(fn){this.onFrame=fn;} },
    codeRuns(text, lang) {
      lexes++;
      return lang === 'ts' ? [{text, kind:'plain'}] : [];
    },
    parseMarkdown(text) { parses++; return parseMarkdown(text); }, MdBlockKind, parseInline, repairMobileLinkTargets, liveMarkdownTable, splitTableParagraph, tableHitAt, parseMarkdownTable,
    splitFrontmatter, parseFrontmatterFields
  });
  function newState(streaming) {
    const state = create();
    Object.assign(state, {
      parsedText: '', blocks: [], blockVersions: [], blockFadeStart: [], textVersion: 0,
      text: '普通段落\n\n普通段落', bodySize: 15, codeSize: 13,
      textColor: '#12151B', secondaryColor: '#5B6475', muted: false, streaming
    });
    return state;
  }
  const state = newState(false);
  const located = newState(false);
  located.locateId='ev-31';
  located.mergedFollower=()=>false;
  located.text='😀 heading\r\n\r\n'+Array.from({length:31},(_,i)=>(i+1)+'. repeated word').join('\r\n');
  located.blocks=parseMarkdown(located.text);
  located.locateOffset=located.text.indexOf('25. repeated')+4;
  assert.equal(located.searchBlock(),25,'UTF-16 位置区分重复正文及回车换行');
  assert.equal(located.searchBlock(),25);
  located.locateOffset=located.text.lastIndexOf('word');
  assert.equal(located.searchBlock(),31);
  located.streaming=true;
  assert.equal(located.searchBlock(),-1);
  located.streaming=false;
  located.locateOffset=located.text.length;
  assert.equal(located.searchBlock(),-1);
  located.locateOffset=-1;
  assert.equal(located.searchBlock(),-1);
  const target=newState(false);
  target.locateId='ev-11';
  target.mergedFollower=()=>false;
  target.text='🚲 intro\r\n\r\n~~~python\r\npython\r\nx=2\r\nx=2\r\n~~~';
  target.blocks=parseMarkdown(target.text);
  target.locateOffset=target.text.lastIndexOf('x=2');
  assert.equal(target.searchBlock(),1);
  assert.equal(target.lineOffset(target.blocks[1]),'python\nx=2\n'.length);
  assert.equal(target.lineOffset(target.blocks[0]),-1);
  target.text='first\nsecond\nthird';
  target.blocks=parseMarkdown(target.text);
  target.locateOffset=target.text.indexOf('third');
  assert.equal(target.searchBlock(),0);
  assert.equal(target.lineOffset(target.blocks[0]),13);
  target.text='~~~js\nfoo\n~~~\n~~~js\njs\n~~~';
  target.blocks=parseMarkdown(target.text);
  target.locateOffset=target.text.lastIndexOf('js');
  assert.equal(target.searchBlock(),1,'前一块的闭围栏不能充当下一块的开围栏');
  assert.equal(target.lineOffset(target.blocks[1]),0);
  target.locateOffset=target.text.indexOf('js');
  assert.equal(target.searchBlock(),0,'搜索围栏语言应定位到代码块');
  assert.equal(target.lineOffset(target.blocks[0]),-1);
  target.text='~~~\n~~~\n~~~x\nx\n~~~';
  target.blocks=parseMarkdown(target.text);
  target.locateOffset=target.text.lastIndexOf('x');
  assert.equal(target.searchBlock(),1,'空代码块不消耗下一块的匹配');
  target.text='前文\n\n~~~python\nx = 1\n# 🌱';
  target.blocks=parseMarkdown(target.text);
  target.locateOffset=target.text.lastIndexOf('🌱');
  assert.equal(target.searchBlock(),1);
  assert.equal(target.lineOffset(target.blocks[1]),8);
  target.text='**heading** and [x](https://example.org) then **find**';
  target.blocks=parseMarkdown(target.text);
  target.locateOffset=target.text.indexOf('find');
  assert.equal(target.searchBlock(),0);
  assert.equal(target.lineOffset(target.blocks[0]),'heading and x then '.length);
  target.locateOffset=target.text.indexOf('https');
  assert.equal(target.searchBlock(),0);
  assert.equal(target.lineOffset(target.blocks[0]),-1);
  const tabView=newState(false);
  const rows=Array.from({length:30},(_,i)=>'|'+[i+1,'A','B','C','D','E','amber'+(i+1)].join('|')+'|');
  const src=['|Row|N|S|W|E|Center|Key|','|-|-|-|-|-|-|-|',...rows].join('\n');
  tabView.locateId='ev-83';
  tabView.text='Intro\n\n'+src;
  tabView.blocks=parseMarkdown(tabView.text);
  tabView.mergedFollower=()=>false;
  tabView.tableOffsets=[];
  tabView.locateOffset=tabView.text.indexOf('amber27');
  const parsedTable=parseMarkdownTable(src);
  assert.equal(tabView.searchBlock(),1);
  assert.equal(tabView.cellMatches(1,27,6),true);
  assert.equal(tabView.cellMatches(1,27,5),false);
  assert.equal(tabView.cellMatches(0,27,6),false);
  assert.equal(tabView.tableStart(1,parsedTable),17);
  const frames=[],shifts=[];
  tabView.getUIContext=()=>({postFrameCallback:f=>frames.push(f)});
  tabView.tableScroller=()=>({scrollTo:p=>shifts.push(p.xOffset)});
  tabView.revealCell(1,parsedTable,27,6);
  frames.shift().onFrame(0);
  assert.equal(shifts[0],parsedTable.widths.slice(0,6).reduce((x,y)=>x+y,0));
  tabView.revealCell(1,parsedTable,27,6);
  tabView.locateOffset=-1;
  tabView.locationChanged();
  frames.shift().onFrame(0);
  assert.equal(shifts.length,1,'失效回调不重复移动');
  assert.equal(tabView.tableStart(1,parsedTable),17,'高亮消失后保留目标页');
  tabView.turnTable(1,parsedTable,-1);
  assert.equal(tabView.tableStart(1,parsedTable),0);
  state.syntaxCache = new WeakMap();
  const fence = {closed:false,text:'abc',lang:'ts'};
  state.streaming = true;
  assert.equal(state.syntaxFor(fence).length,0);
  assert.equal(lexes,0,'未闭合的流式代码不反复着色');
  const complete = {...fence,closed:true};
  const runs = state.syntaxFor(complete);
  assert.equal(state.syntaxFor(complete),runs);
  assert.equal(lexes,1,'横滚、重绘复用已完成代码');
  state.streaming = false;
  assert.equal(state.syntaxFor(fence)[0].text,'abc','未闭合但已停止输出的文本可着色');
  const other = {...complete,text:'def'};
  assert.equal(state.syntaxFor(other)[0].text,'def','等长内容替换后不能复用旧文本');
  assert.equal(lexes,3);
  const unsupported = {...complete,lang:'custom'};
  assert.equal(state.syntaxFor(unsupported),state.syntaxFor(unsupported));
  assert.equal(lexes,4);
  state.horizontalCode = [];
  state.toggleCodeWrap('a');
  state.toggleCodeWrap('b');
  state.toggleCodeWrap('a');
  assert.deepEqual([...state.horizontalCode], ['b'], '切换同一代码块不改变其他代码块');
  const documentState = newState(false);
  documentState.previewDocument = true;
  documentState.text = '---\ntitle: 文档\ntags:\n  - one\n  - two\n---\n# 标题\n\n正文';
  const documentBlocks = documentState.blocksFor(documentState.text);
  assert.equal(documentBlocks.length, 2, '文档预览剥离 frontmatter 后解析正文');
  assert.equal(documentBlocks[0].kind, MdBlockKind.HEADING);
  assert.equal(documentBlocks[0].text, '标题');
  assert.equal(documentBlocks[1].text, '正文');
  assert.equal(documentState.frontmatterVisible(), true);
  assert.equal(documentState.frontmatterFallback(), '');
  const metaFields = Array.from(documentState.frontmatterFields(), field => [field.key, field.value, field.block]);
  assert.deepEqual(metaFields, [['title', '文档', false], ['tags', '- one\n- two', true]]);
  const invalidDocument = newState(false);
  invalidDocument.previewDocument = true;
  invalidDocument.text = '---\ntitle: [bad\n---\n正文';
  const invalidBlocks = invalidDocument.blocksFor(invalidDocument.text);
  assert.equal(invalidBlocks.length, 1);
  assert.equal(invalidBlocks[0].text, '正文');
  assert.equal(invalidDocument.frontmatterVisible(), true, '无效 YAML 回退展示原文');
  assert.equal(invalidDocument.frontmatterFallback(), 'title: [bad');
  assert.equal(Array.from(invalidDocument.frontmatterFields()).length, 0);
  const emptyDocument = newState(false);
  emptyDocument.previewDocument = true;
  emptyDocument.text = '---\n---\n正文';
  assert.equal(emptyDocument.frontmatterVisible(), false, '空 frontmatter 不显示空卡片');
  assert.equal(emptyDocument.blocksFor(emptyDocument.text)[0].text, '正文');
  const chatState = newState(false);
  chatState.text = '---\na: 1\n---\n正文';
  assert.equal(chatState.frontmatterVisible(), false, '聊天正文不解析 frontmatter');
  assert.ok(chatState.blocksFor(chatState.text).some(block => block.text.includes('a: 1') || block.text.includes('---')),
    '未开启文档预览时保留原始正文');
  documentState.streaming = true;
  assert.equal(documentState.frontmatterVisible(), false, '流式正文不显示元数据卡片');
  assert.equal(documentState.frontmatterFields().length, 0);
  documentState.streaming = false;
  parses = 0;
  const grid = {widths:Array(24).fill(100),rows:Array(16).fill([])};
  state.tableOffsets = [];
  state.turnTable(3,grid,1);
  assert.equal(state.tableStart(3,grid),5);
  assert.equal(state.tableStart(1,grid),0);
  state.turnTable(3,grid,1);
  state.turnTable(3,grid,1);
  assert.equal(state.tableStart(3,grid),10,'不翻出最后一页');
  state.turnTable(3,grid,-1);
  assert.equal(state.tableStart(3,grid),5);
  assert.match(markdown, /!this.streaming && block.kind === MdBlockKind.PARAGRAPH[\s\S]*?parseMarkdownTable\(block.text\)/);
  const table = methodOf(markdown, 'tableOrText', 'MarkdownView').inner;
  assert.match(table, /ForEach\(\[this\.tableStart\(index, table\)\][\s\S]*?this\.tableRows\(table, start, index\)[\s\S]*?=> String\(start\)/);
  assert.equal((table.match(/=> String\(start\)/g) ?? []).length,2,'宽表窄表均须按页重建行');
  assert.match(table,/Scroll\(this.tableScroller\(index\)\) \{\s*Column\(\) \{\s*ForEach/);
  assert.match(table, /scrollable\(ScrollDirection.Horizontal\)/);
  assert.match(table, /copyMobileText\(this.getUIContext\(\), block.text\)/);
  const first = state.blocksFor(state.text);
  assert.equal(first.length, 2);
  assert.equal(state.blockVersions.length, 0, '首次挂载无需填充版本表');
  assert.equal(state.blocksFor(state.text), first, '相同正文复用当前视图解析结果');
  assert.equal(parses, 1);
  const another = create();
  Object.assign(another, {
    parsedText: '', blocks: [], blockVersions: [], blockFadeStart: [], textVersion: 0,
    text: '', bodySize: 15, codeSize: 13, textColor: '#12151B', secondaryColor: '#5B6475', muted: false, streaming: false
  });
  assert.notEqual(another.blocksFor(state.text), first, '不同视图不共享可变块');
  assert.equal(parses, 2);
  const keys = () => Array.from(state.blocks, (_, index) => state.blockKey(index));
  function update(text) {
    state.text = text;
    const blocks = state.blocksFor(text);
    assert.equal(blocks, state.blocks);
    assert.ok(!state.blockVersions.length || state.blockVersions.length === blocks.length, '版本表仅保留当前块');
    return keys();
  }

  const initial = keys();
  assert.notEqual(initial[0], initial[1], '相同段落也要有独立键');
  const appended = update(state.text + '追加');
  assert.equal(appended[0], initial[0], '追加时前段复用');
  assert.notEqual(appended[1], initial[1], '追加时尾段更新');
  assert.deepEqual(update(state.text), appended);
  state.bodySize++;
  assert.notEqual(keys()[0], appended[0]);
  const resized = keys();
  state.codeSize++;
  assert.notEqual(keys()[0], resized[0]);
  state.textColor = '#F4F5F7';
  state.secondaryColor = '#A0A6B2';
  assert.equal(state.bodyColor(), '#F4F5F7');
  state.muted = true;
  assert.equal(state.bodyColor(), '#A0A6B2');
  update(state.text);
  assert.equal(parses, 3, '字号和配色切换不重复解析正文');
  for (const [before, after] of [
    ['甲', '乙'], ['**甲**', '~~甲~~'], ['[站点](https://a.test)', '[站点](https://b.test)'],
    ['# 标题', '## 标题'], ['正文', '> 正文'], ['1. 列表', '2. 列表'],
    ['~~~js\nx', '~~~js\nx\n~~~'], ['~~~js\nx\n~~~', '~~~ts\nx\n~~~']
  ]) {
    assert.notEqual(update(before)[0], update(after)[0], '更新块键：' + before);
  }
  const longKey = update('~~~ts\n' + 'x'.repeat(65536) + '\n~~~')[0];
  assert.ok(longKey.length < 64);
  assert.doesNotMatch(methods, /charCodeAt|codePointAt/, '生成块键不再逐字扫描正文');

  update('# 标题\n\n段落\n\n- 列表\n\n> 引用\n\n\\*原文\\*');
  assert.equal(state.blocks.length, 5);
  assert.ok(state.blocks.every(block => state.isPlainText(block)));
  assert.equal(state.blocks[4].spans[0].text, '*原文*');

  const inlineText = methodOf(markdown, 'inlineText', 'MarkdownView').inner;
  assert.match(inlineText,
    /if \(this\.fadeStartOf\(block\) >= 0\) \{\s*this\.fadeInlineText\(block, size, weight, color\)\s*\} else if \(this\.isPlainText\(block\)\)/);
  const plain = inlineText.match(/if \(this\.isPlainText\(block\)\) \{([\s\S]*?)\} else \{/)[1];
  for (const attr of ['Text(block.spans[0].text)', '.fontSize(size)', '.fontWeight(weight)', '.fontColor(color)',
    '.lineHeight(size * 1.55)', ".width('100%')", '.textAlign(TextAlign.Start)', '.copyOption(CopyOptions.LocalDevice)']) {
    assert.ok(plain.includes(attr), '普通文本保留 ' + attr);
  }
  assert.doesNotMatch(plain, /(?:Span|ForEach|onClick)\(/);
  for (const text of ['**加粗**', '*斜体*', '~~删除~~', '[链接](https://example.test)', '\x60代码\x60', '混合 **样式**']) {
    update(text);
    assert.equal(state.isPlainText(state.blocks[0]), false, '保留富文本：' + text);
  }
  assert.match(inlineText, /this\.richTextBlock\(block, size, weight, color, TextAlign\.Start\)/);
  assert.match(markdown, /this\.openLink\(sp\.href\)/);
  const list = methodOf(markdown, 'listRow', 'MarkdownView').inner;
  assert.match(list, /Row\(\{ space: 8 \}\)/);
  assert.match(list, /Text\(block\.marker\)[\s\S]*\.width\(24\)\s*this\.inlineText\(block,/);
  assert.doesNotMatch(list, /Column\(/, '列表项正文直接参与行布局');
  const rich = methodOf(markdown, 'richTextBlock', 'MarkdownView').inner;
  const code = methodOf(markdown, 'codeBlock', 'MarkdownView').inner;
  assert.match(code, /this\.toggleCodeWrap\(key\)/);
  assert.doesNotMatch(code, /block\.closed|▌/, '未闭合围栏也能切换横滚，且显示和复制内容不加合成光标');
  assert.match(code, /if \(block\.text\.length > 0\)/);
  assert.match(code, /this.horizontalCode.includes\(key\)[\s\S]*?Scroll\(\) \{\s*this\.codeText\(block, true\)[\s\S]*?scrollable\(ScrollDirection.Horizontal\)/);
  const codeBody = methodOf(markdown,'codeText','MarkdownView').inner;
  assert.match(codeBody,/Span\(run\.text\)\.fontColor\(this\.tokenColor\(run\.kind\)\)/);
  assert.match(codeBody,/Span\(block\.text\)/);
  assert.match(codeBody,/width\(horizontal \? undefined : '100%'\)/);
  assert.equal((codeBody.match(/editMenuOptions\(this\.blockMenu\(block\)\)/g) ?? []).length,1);
  for (const content of [plain, rich, codeBody]) {
    assert.match(content, /\.copyOption\(CopyOptions\.LocalDevice\)\s*\.editMenuOptions\(this\.blockMenu\(block\)\)/,
      '普通、富文本和代码块均扩展系统选区菜单');
    assert.doesNotMatch(content, /\.bindSelectionMenu\(|\.onTouch\(|\.gesture\(/, '不替换系统手势');
  }
  for (const part of [plain, rich]) {
    assert.match(part, /\.layoutWeight\(block\.kind === MdBlockKind\.LIST_ITEM \? 1 : 0\)/);
    assert.match(part, /\.copyOption\(CopyOptions\.LocalDevice\)/);
  }
  const branches = rich.split(/}\s*else\s*{/);
  assert.equal(branches.length, 2, '富文本片段区分链接与普通样式');
  assert.match(branches[0], /if \(sp\.href\.length > 0 && this\.linkAvailable\(sp\.href\)\)/);
  const linkedSpan = branches[0].slice(branches[0].indexOf('Span(sp.text)'));
  const styledSpan = branches[1].slice(branches[1].indexOf('Span(sp.text)'), branches[1].indexOf(', (sp: MdSpan'));
  assert.match(linkedSpan, /\.onClick\(\(\) => \{\s*this\.openLink\(sp\.href\);\s*\}\)/);
  assert.doesNotMatch(styledSpan, /\.onClick\(|openLink\(/, '普通样式片段不注册点击回调');
  for (const attr of ['.fontSize(sp.code ? this.inlineCodeSize(size) : size)',
    '.fontWeight(sp.bold ? FontWeight.Bold : weight)', '.fontStyle(sp.italic ? FontStyle.Italic : FontStyle.Normal)',
    '.fontFamily(sp.code ? this.codeFamily : this.bodyFamily)']) {
    assert.ok(linkedSpan.includes(attr), '链接片段保留 ' + attr);
    assert.ok(styledSpan.includes(attr), '普通样式片段保留 ' + attr);
  }
  assert.match(linkedSpan, /\.fontColor\(this\.accentColor\)/);
  assert.match(linkedSpan, /\.decoration\(\{\s*type: sp\.strike \? TextDecorationType\.LineThrough : TextDecorationType\.Underline,\s*color: this\.accentColor\s*\}\)/);
  assert.match(styledSpan, /\.fontColor\(sp\.code \? this\.accentColor : color\)/);
  assert.match(styledSpan, /\.decoration\(\{\s*type: sp\.strike \? TextDecorationType\.LineThrough : TextDecorationType\.None,\s*color: color\s*\}\)/);
  update('- 普通\n- [链接](https://example.test)');
  assert.equal(state.blocks[0].kind, MdBlockKind.LIST_ITEM);
  assert.ok(state.isPlainText(state.blocks[0]));
  assert.equal(state.blocks[1].spans[0].href, 'https://example.test');
  assert.equal(state.isPlainText(state.blocks[1]), false);
  assert.deepEqual(update(''), []);
  assert.equal(state.blockVersions.length, 0);
  assert.equal(update('重新输入').length, 1);
  assert.equal(state.blocks[0].text, '重新输入');

  assert.match(code, /if \(this\.fadeStartOf\(block\) >= 0\) \{\s*this\.fadeCodeText\(block\)\s*\} else \{\s*this\.codeText\(block, false\)/);
  const fadeInline = methodOf(markdown, 'fadeInlineText', 'MarkdownView').inner;
  assert.match(fadeInline, /StreamFadeText\(\{[\s\S]*spans: block\.spans,\s*split: this\.fadeStartOf\(block\),\s*suffixText: ''/);
  assert.match(fadeInline, /\.width\('100%'\)/);
  assert.match(fadeInline, /\.layoutWeight\(block\.kind === MdBlockKind\.LIST_ITEM \? 1 : 0\)/);
  const fadeCode = methodOf(markdown, 'fadeCodeText', 'MarkdownView').inner;
  assert.match(fadeCode, /StreamFadeText\(\{[\s\S]*spans: \[fadeSpan\(block\.text\)\],\s*split: this\.fadeStartOf\(block\),\s*suffixText: ''/);
  assert.match(fadeCode, /bodyFamily: this\.codeFamily[\s\S]*codeFamily: this\.codeFamily/);
  assert.match(fadeCode, /\.width\('100%'\)/);
  assert.match(fade, /@Prop spans: MdSpan\[\] = \[\]/);
  assert.match(fade, /\.fontColor\(run\.faded/);
  assert.match(fade, /\.copyOption\(CopyOptions\.LocalDevice\)/);
  assert.match(fade, /\.editMenuOptions\(SYSTEM_TEXT_MENU\)/);
  assert.match(fade, /\.onAppear\(\(\): void => \{ this\.startFade\(\); \}\)/);
  assert.doesNotMatch(fade, /\.opacity\(|\.translate\(|\.scale\(|\.height\(/, '动画只改颜色，不使用整组件透明度、位移或固定高度');

  const { lib, duration, startAlpha } = fadeLibrary(view);
  assert.equal(lib.streamFadeStartColor('#12151B'), startAlpha + '12151B');
  assert.equal(lib.streamFadeStartColor('#80123456'), startAlpha + '123456');
  assert.equal(lib.streamFadeStartColor('red'), 'red');
  assert.equal(lib.streamFadeStartColor('#123'), '#123');

  function newStreamState() {
    return newState(true);
  }
  const live = methodOf(markdown, 'liveTableView', 'MarkdownView').inner;
  assert.match(live,/scrollable\(ScrollDirection.Horizontal\)/);
  assert.match(live,/this.liveTableCount\(index, this.text\)/);
  assert.match(methodOf(markdown,'liveGrid','MarkdownView').inner,/this.liveTableRows\(index, this.text\)/);
  const mixed = newStreamState();
  const prefix = 'Before **table**\n| Name | Qty |\n| :--- | ---: |\n| Apple | 17 |';
  const before = mixed.blocksFor(prefix);
  assert.equal(before.length, 2);
  assert.ok(before[0].spans.some(s => s.bold));
  assert.equal(mixed.liveTableCount(1,''),1);
  const key = mixed.blockKey(1);
  const completed = mixed.blocksFor(prefix + '\n| Berry | 24 |\nTotal 41');
  assert.equal(completed.length,3);
  assert.equal(mixed.blockKey(1),key);
  assert.equal(mixed.liveTableCount(1,''),2);
  assert.equal(completed[1].text, prefix.slice(prefix.indexOf('|')) + '\n| Berry | 24 |');
  assert.equal(completed[2].text,'Total 41');
  assert.equal(mixed.blocksFor('~~~md\n' + prefix + '\n~~~')[0].kind, MdBlockKind.CODE);
  const tableStream = newStreamState();
  const head = '| Key | Count |\n| :-- | --: |\n';
  tableStream.blocksFor(head + '| one | 1 |\n| two | 2');
  const oldKey = tableStream.blockKey(0);
  const one = tableStream.liveTableRows(0,'')[0];
  tableStream.blocksFor(head + '| one | 1 |\n| two | 23 |');
  assert.equal(tableStream.blockKey(0),oldKey,'不重建相同表头');
  assert.equal(tableStream.liveTableRows(0,'')[0],one,'第一行保留原引用');
  assert.equal(tableStream.liveTableRows(0,'')[1][1],'23');
  assert.equal(tableStream.liveTableCount(0,''),2);
  const finalBody=head+'| one | 1 |\n| two | 23 |';
  tableStream.streaming=false;
  tableStream.blocksFor(finalBody);
  assert.notEqual(tableStream.blockKey(0),oldKey,'原文不变的流式收尾仍需显示最终工具栏');
  assert.equal(tableStream.liveTableCount(0,''),0);
  const streaming = newStreamState();
  const history = '第一段\n\n历史正文';
  const historyBlocks = streaming.blocksFor(history);
  const historyKey = streaming.blockKey(0);
  assert.ok(Array.from(streaming.blockFadeStart).every(value => value < 0), '首次挂载静态历史不渐显');
  for (const block of historyBlocks) assert.equal(streaming.fadeStartOf(block), -1);
  const grown = streaming.blocksFor(history + '新增');
  assert.deepEqual(Array.from(streaming.blockFadeStart), [-1, 4], '仅末尾追加块标记新增起点');
  assert.equal(streaming.fadeStartOf(grown[0]), -1, '历史块不渐显');
  assert.equal(streaming.fadeStartOf(grown[1]), 4, '仅新增部分从旧长度起渐显');
  assert.equal(grown[1].spans[0].text, '历史正文新增');
  assert.equal(streaming.blockKey(0), historyKey, '历史块键保持稳定');
  const sameAgain = streaming.blocksFor(history + '新增');
  assert.equal(streaming.blockFadeStart.length, 0, '相同正文再次取值清空渐显队列');
  assert.equal(streaming.fadeStartOf(sameAgain[1]), -1, '同文重取不重放渐显');
  const newBlock = streaming.blocksFor(history + '新增\n\n全新段落');
  assert.deepEqual(Array.from(streaming.blockFadeStart), [-1, -1, 0], '新增整块从头渐显');
  assert.equal(streaming.fadeStartOf(newBlock[0]), -1);
  assert.equal(streaming.fadeStartOf(newBlock[1]), -1);
  assert.equal(streaming.fadeStartOf(newBlock[2]), 0);
  const staleBlock = newBlock[2];
  streaming.streaming = false;
  const stopped = streaming.blocksFor(history + '新增\n\n全新段落继续');
  assert.ok(Array.from(streaming.blockFadeStart).every(value => value === -1), '非流式追加不渐显');
  assert.equal(streaming.fadeStartOf(stopped[2]), -1);
  streaming.blocks = [];
  streaming.blockFadeStart = [0];
  assert.equal(streaming.fadeStartOf(staleBlock), -1, '视图外块不渐显');

  const staticState = newState(false);
  staticState.blocksFor(history);
  const staticGrown = staticState.blocksFor(history + '追加');
  assert.ok(Array.from(staticState.blockFadeStart).every(value => value === -1), '静态历史追加不渐显');
  for (const block of staticGrown) assert.equal(staticState.fadeStartOf(block), -1);
  staticState.blockFadeStart = [0, 0];
  assert.equal(staticState.fadeStartOf(staticGrown[1]), -1, 'streaming 关闭时强制不渐显');

  for (const [before, after] of [
    ['旧段落', '新段落更长'], ['abcd', 'abce'], ['abcd', 'abc'],
    ['abcd', 'abXYef'], ['abcd', '**abcd**ef']
  ]) {
    const stateForReplace = newStreamState();
    stateForReplace.blocksFor(before);
    const afterBlocks = stateForReplace.blocksFor(after);
    assert.ok(Array.from(stateForReplace.blockFadeStart).every(value => value === -1), '替换不渐显：' + before + '→' + after);
    for (const block of afterBlocks) assert.equal(stateForReplace.fadeStartOf(block), -1);
  }
  const afterReplace = newStreamState();
  afterReplace.blocksFor('abcd');
  afterReplace.blocksFor('abXYef');
  const replacedThenAppended = afterReplace.blocksFor('abXYef追加');
  assert.deepEqual(Array.from(afterReplace.blockFadeStart), [6], '替换后的新基准再追加仅渐显新增');
  assert.equal(afterReplace.fadeStartOf(replacedThenAppended[0]), 6);

  const richState = newStreamState();
  richState.blocksFor('**历史**');
  const richAppended = richState.blocksFor('**历史**新增');
  assert.deepEqual(Array.from(richState.blockFadeStart), [2], '富文本仅渐显追加文字');
  assert.equal(richAppended[0].spans[0].bold, true);
  const richRuns = lib.splitFadeSpans(richAppended[0].spans, 2, '');
  assert.deepEqual(Array.from(richRuns.runs, run => [run.span.text, run.faded, run.span.bold]),
    [['历史', false, true], ['新增', true, false]]);

  const codeState = newStreamState();
  const codeBefore = '```ts\nconst a =';
  const codeAfter = '```ts\nconst a = 1';
  const codeOld = codeState.blocksFor(codeBefore);
  assert.equal(codeOld[0].kind, MdBlockKind.CODE);
  const codeNew = codeState.blocksFor(codeAfter);
  assert.equal(codeNew[0].kind, MdBlockKind.CODE);
  assert.deepEqual(Array.from(codeState.blockFadeStart), [9], '流式代码块仅标记追加字符');
  assert.equal(codeState.fadeStartOf(codeNew[0]), 9);
  const codeRuns = lib.splitFadeSpans([lib.fadeSpan(codeNew[0].text)], codeState.fadeStartOf(codeNew[0]), ' ▌');
  assert.deepEqual(Array.from(codeRuns.runs, run => [run.span.text, run.faded]),
    [['const a =', false], [' 1', true], [' ▌', false]], '代码块已显示前缀与光标后缀不渐显');
  const closedCode = codeState.blocksFor(codeAfter + '\n```');
  assert.equal(closedCode[0].closed, true);
  assert.deepEqual(Array.from(codeState.blockFadeStart), [-1], '闭合围栏不渐显静态代码');
  assert.equal(codeState.fadeStartOf(closedCode[0]), -1);

  function splitOf(before, after) {
    const stateForUnicode = newStreamState();
    stateForUnicode.blocksFor(before);
    const next = stateForUnicode.blocksFor(after);
    assert.equal(next.length, 1);
    assert.equal(next[0].kind, MdBlockKind.PARAGRAPH);
    return stateForUnicode.blockFadeStart[0];
  }
  assert.equal(splitOf('A', 'A\uD83D\uDE00'), 1, '完整 emoji 追加从边界起渐显');
  assert.equal(splitOf('A\uD83D', 'A\uD83D\uDE00'), -1, '旧尾半个代理补齐时不拆代理对也不渐显半个字形');
  assert.equal(splitOf('A\uD83D', 'A\uD83D\uDE00X'), 3, '补齐代理对后仅渐显其后的字符');
  assert.equal(splitOf('A\uD83D\uDE00', 'A\uD83D\uDE00B'), 3, '已有 emoji 后的新字符从边界渐显');
  assert.equal(splitOf('A\uD83D\uDE00', 'A\uD83D\uDE00\uD83D\uDE00'), 3, '追加完整 emoji 不拆代理对');
  const unicodeState = newStreamState();
  unicodeState.blocksFor('A\uD83D');
  const unicodeNext = unicodeState.blocksFor('A\uD83D\uDE00X');
  const unicodeRuns = lib.splitFadeSpans(unicodeNext[0].spans, unicodeState.fadeStartOf(unicodeNext[0]), '');
  assert.deepEqual(Array.from(unicodeRuns.runs, run => [run.span.text, run.faded]),
    [['A\uD83D\uDE00', false], ['X', true]]);

  const fadeMethods = ['splitViews', 'startFade', 'aboutToDisappear']
    .map(name => methodOf(fade, name, 'StreamFadeText').text).join('\n');
  const createFade = runInNewContext(stripTypeScriptTypes('() => new class {\n' + fadeMethods + '\n}'), {
    ...lib,
    STREAM_FADE_DURATION_MS: duration,
    Curve: { EaseOut: 'ease-out' },
    FrameCallback: class {}
  });
  function fadeHarness(overrides) {
    const frames = [];
    const animations = [];
    const ui = {
      postFrameCallback(callback) { frames.push(callback); },
      animateTo(options, action) {
        animations.push({ options, action });
        action();
      }
    };
    const instance = createFade();
    Object.assign(instance, {
      spans: [], split: 0, suffixText: '', textSize: 15, lineHeightValue: 23, inlineSize: 14,
      weight: 'normal', color: '#12151B', accentColor: '#0A59F7', bodyFamily: '',
      codeFamily: 'monospace', tailColor: '', tailAccentColor: '', fadeStarted: false,
      fadeAlive: true, splitCache: undefined
    }, overrides);
    instance.getUIContext = () => ui;
    return {
      state: instance,
      frames,
      animations,
      flushFrames() {
        const pending = frames.splice(0);
        for (const callback of pending) callback.onFrame(0);
      }
    };
  }

  const splitHarness = fadeHarness({ spans: parseInline('**加粗**后续'), split: 1, suffixText: '' });
  const splitResult = splitHarness.state.splitViews();
  assert.deepEqual(Array.from(splitResult.runs, run => [run.span.text, run.faded, run.span.bold]),
    [['加', false, true], ['粗', true, true], ['后续', true, false]], '同一 Text 内仅切分新增片段');
  assert.equal(splitHarness.state.splitViews(), splitResult, '同视图复用拆分缓存');
  const suffixHarness = fadeHarness({ spans: [lib.fadeSpan('code')], split: 2, suffixText: ' ▌' });
  assert.deepEqual(Array.from(suffixHarness.state.splitViews().runs, run => [run.span.text, run.faded]),
    [['co', false], ['de', true], [' ▌', false]]);

  const anim = fadeHarness({ spans: parseInline('历史新增'), split: 2 });
  anim.state.startFade();
  assert.equal(anim.state.fadeStarted, true);
  assert.equal(anim.state.fadeAlive, true);
  assert.equal(anim.state.tailColor, startAlpha + '12151B', '新增尾部先落到低透明度起始色');
  assert.equal(anim.state.tailAccentColor, startAlpha + '0A59F7');
  assert.equal(anim.frames.length, 1, 'onAppear 仅登记下一帧回调');
  assert.equal(anim.animations.length, 0, '下一帧前尚未启动动画');
  anim.flushFrames();
  assert.equal(anim.animations.length, 1, '下一帧启动一次颜色过渡');
  assert.equal(anim.animations[0].options.duration, duration);
  assert.equal(anim.animations[0].options.curve, 'ease-out');
  assert.equal(anim.state.tailColor, '#12151B', '动画结束回到最终正文颜色');
  assert.equal(anim.state.tailAccentColor, '#0A59F7');
  anim.state.startFade();
  assert.equal(anim.frames.length, 0, '重复出现不登记新帧');
  assert.equal(anim.animations.length, 1, '不重放已消费的尾部动画');
  assert.equal(anim.state.tailColor, '#12151B');

  const cancelled = fadeHarness({ spans: parseInline('历史新增'), split: 2 });
  cancelled.state.startFade();
  assert.equal(cancelled.frames.length, 1);
  cancelled.state.aboutToDisappear();
  assert.equal(cancelled.state.fadeAlive, false);
  cancelled.flushFrames();
  assert.equal(cancelled.animations.length, 0, '离屏后待执行帧取消，不启动动画');
  assert.equal(cancelled.state.tailColor, startAlpha + '12151B');
  cancelled.state.startFade();
  assert.equal(cancelled.frames.length, 0);
  assert.equal(cancelled.animations.length, 0, '再次出现不重放动画');
  assert.equal(cancelled.state.tailColor, '#12151B');
  assert.equal(cancelled.state.tailAccentColor, '#0A59F7');
}

verify(source);
if (process.argv.includes('--self-test')) {
  for (const [from, to] of [
    ['.editMenuOptions(this.blockMenu(block))', ''],
    ['a.text === b.text', 'a.text.length === b.text.length'],
    ['a.closed === b.closed', 'true'],
    ['a.marker === b.marker', 'true'],
    ['span.href.length === 0', 'true'],
    ['Text(block.spans[0].text)', 'Text(block.text)'],
    ['(this.blockVersions[i] ?? 0) : this.textVersion', 'this.textVersion : this.textVersion'],
    ['text === this.parsedText', 'false'],
    ['this.blocks.length > 0', 'true'],
    ['this.blocksFor(this.text)', 'this.blocks'],
    ['(start: number): string => String(start)', "(start: number): string => 'fixed'"],
    ['this.toggleCodeWrap(key)', 'this.toggleCodeWrap("a")'],
    ['this.separateTables(parsed)', 'parsed'],
    ['before.table.align === after.table.align','false'],
    ['this.parsedStreaming === this.streaming','true'],
    ['.scrollable(ScrollDirection.Horizontal)', '.scrollable(ScrollDirection.Vertical)'],
    ['.width(24)', '.width(24)\n      Column()'],
    ['.layoutWeight(block.kind === MdBlockKind.LIST_ITEM ? 1 : 0)', ''],
    [".fontFamily(sp.code ? this.codeFamily : this.bodyFamily)\n            .onClick(() => {\n              this.openLink(sp.href);\n            })",
      ".fontFamily(sp.code ? this.codeFamily : this.bodyFamily)"],
    [".fontFamily(sp.code ? this.codeFamily : this.bodyFamily)\n        }\n      }, (sp: MdSpan",
      ".fontFamily(sp.code ? this.codeFamily : this.bodyFamily)\n            .onClick(() => {})\n        }\n      }, (sp: MdSpan"],
    ['const appendOnly: boolean = this.streaming === true && previousBlocks.length > 0 && previousText.length > 0',
      'const appendOnly: boolean = previousBlocks.length > 0 && previousText.length > 0'],
    ['&& text.length > previousText.length && text.startsWith(previousText)',
      '&& text.length > previousText.length'],
    ['if (/^[\\uD800-\\uDBFF]$/.test(prevUnit) && /^[\\uDC00-\\uDFFF]$/.test(nextUnit))', 'if (false)'],
    ['if (block.kind === MdBlockKind.CODE) {\n      return block.text;',
      "if (block.kind === MdBlockKind.CODE) {\n      return '';"],
    ['result.runs.push(new FadeRun(sp, false));', 'result.runs.push(new FadeRun(sp, true));'],
    ['if (this.fadeStarted) {', 'if (false) {'],
    ['if (!this.fadeAlive) {', 'if (false) {']
  ]) {
    const mutant = source.replace(from, to);
    assert.notEqual(mutant, source, '变异未生效 ' + from);
    assert.throws(() => verify(mutant), assert.AssertionError, '未检出回归 ' + from);
  }
  const noFrontmatter = source.replace(
    'const split = this.previewDocument && !this.streaming ? splitFrontmatter(text) : undefined;', 'const split = undefined;');
  assert.notEqual(noFrontmatter, source, 'frontmatter 变异未生效');
  assert.throws(() => verify(noFrontmatter), assert.AssertionError, '未检出文档 frontmatter 未剥离回归');
  const reindented = source.replace(/^ +/gm, spaces => ' '.repeat((spaces.length * 2) % 7 + 1));
  assert.notEqual(reindented, source, '缩进变异未生效');
  verify(reindented);
}
console.log('PASS 手机 Markdown 实例缓存、块键复用、等长替换、字号、配色、围栏、链接、仅链接片段点击、列表、复制与流式尾部渐显');