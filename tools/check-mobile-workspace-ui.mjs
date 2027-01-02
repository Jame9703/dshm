#!/usr/bin/env node
/** 在内存中执行手机端链接回调、分页、重试与读取显示。测试不会访问 Host 或剪贴板。 */
import assert from 'node:assert/strict';
import { stripTypeScriptTypes } from 'node:module';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const read = n => readFileSync(new URL('../phone/src/main/ets/mobile/' + n + '.ets', import.meta.url), 'utf8');
const utilContext = () => ({
  util: {
    Base64Helper: class {
      decodeSync(text) {
        if (typeof text !== 'string' || text.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) {
          throw new Error('decodeSync: invalid base64');
        }
        return new Uint8Array(Buffer.from(text, 'base64'));
      }
    }
  }
});
const stripModule = source => source.replace(/^import .*$/gm, '').replaceAll('export ', '');
function compileStaticHtml(source = read('MobileStaticHtml'), image = read('MobileHtmlImage')) {
  const code = stripModule(image) + '\n' + stripModule(source) + '\n({ staticHtmlDocument, inlineImagePixels })';
  return runInNewContext(stripTypeScriptTypes(code), utilContext());
}
const PNG_1X1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const JPEG_1X1 = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==';
const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function pngBase64(width, height, dataLength = 1) {
  const u32 = n => Buffer.from([n >>> 24 & 255, n >>> 16 & 255, n >>> 8 & 255, n & 255]);
  const ihdr = Buffer.concat([u32(13), Buffer.from('IHDR'), u32(width), u32(height), Buffer.from([8, 6, 0, 0, 0, 0, 0, 0, 0])]);
  const idat = Buffer.concat([u32(dataLength), Buffer.from('IDAT'), Buffer.alloc(dataLength), Buffer.alloc(4)]);
  const iend = Buffer.concat([u32(0), Buffer.from('IEND'), Buffer.alloc(4)]);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), ihdr, idat, iend]).toString('base64');
}
function badPadding(base64) {
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  if (!padding) throw new Error('missing padding');
  const index = base64.length - padding - 1;
  const value = B64_ALPHABET.indexOf(base64[index]);
  return base64.slice(0, index) + B64_ALPHABET[value + 1] + base64.slice(index + 1);
}
const shell = read('MobileShell');
const page = read('MobileWorkspace');
const usage = read('MobileReplyUsage');
const block = (s, fn) => {
  const pattern = new RegExp('^  private (?:async )?' + fn + '\\([\\s\\S]*?^  \\}', 'm');
  const m = s.match(pattern);
  assert.ok(m, fn);
  return m[0];
};

function checkMarkdownPosition(reader) {
  const methods = ['readMarkdownOffset','markdownInitialY'].map(name => block(reader, name));
  const View = runInNewContext(stripTypeScriptTypes(['class View {', ...methods, '}', 'View'].join('\n')));
  const view = new View();
  view.live = true;
  view.markdownStartY = 207.5;
  let calls = 0;
  view.markdownScroller = { currentOffset() { calls++; return { yOffset: 389.25 }; } };
  assert.equal(view.readMarkdownOffset(), 0);
  assert.equal(calls, 0, 'do not query a detached Scroll');
  assert.equal(view.markdownInitialY(), 207.5);
  view.markdownScrollLive = true;
  view.markdownStartConsumed = true;
  assert.equal(view.readMarkdownOffset(), 389.25);
  assert.equal(view.markdownInitialY(), 0, 'raw to formatted must not replay an old return');
  for (const value of [-1,NaN,Infinity]) {
    view.markdownScroller.currentOffset = () => ({ yOffset: value });
    assert.equal(view.readMarkdownOffset(), 0);
  }
  view.markdownScroller.currentOffset = () => { throw Error('detached'); };
  assert.equal(view.readMarkdownOffset(), 0);
  assert.match(reader, /Scroll\(this\.markdownScroller\)[\s\S]*?\.initialOffset\(\{ yOffset: this\.markdownInitialY\(\) \}\)/);
}
checkMarkdownPosition(page);

async function checkFind(reader) {
  const workspaceStrings = readFileSync(new URL('../phone/src/main/resources/base/element/mobile_workspace.json', import.meta.url), 'utf8');
  const frames = [], jumps = [], timers = new Map();
  const taskCalls = [], canceledTasks = [], taskWorkers = [];
  let serial = 0;
  const methods = ['matchSpans','firstMatchAt','canRender','searchAcrossPages','syncMatchPage','acceptSearch','scrollMatch','lineNumber','findButtonEnabled', 'openFind', 'focusFind', 'cancelFind', 'closeFind', 'searchPage', 'stepMatch', 'onPage'];
  const code = [
    read('MobileTextSearch').replace(/^import .*$/gm,'').replaceAll('@Concurrent','').replaceAll('export ',''),
    reader.slice(reader.indexOf('function fileLines('), reader.indexOf('@Component')),
    'class Reader {', ...methods.map(n => block(reader, n)), '}',
    '({ Reader, findFileMatches, patternUnsupported, parsePatternMatches, parsePatternResult, searchEmptyHintKind })'
  ].join('\n');
  class FakeTask {
    constructor(func, ...args) { this.func = func; this.args = args; taskCalls.push(this); }
  }
  const { Reader, findFileMatches: find, patternUnsupported, parsePatternMatches, parsePatternResult, searchEmptyHintKind } =
    runInNewContext(stripTypeScriptTypes(code), {
    PreviewKind: { TEXT:'text', CODE:'code', MARKDOWN:'markdown' },
    staticHtmlDocument: compileStaticHtml().staticHtmlDocument,
    FileFocusCallback: class { constructor(fn) { frames.push(fn); } }, ScrollAlign: { CENTER: 'center' },
    setTimeout: fn => { timers.set(++serial, fn); return serial; },
    clearTimeout: id => timers.delete(id),
    searchPatternLines: () => '',
    taskpool: {
      Task: FakeTask,
      execute: task => {
        const worker = Promise.withResolvers();
        worker.task = task;
        taskWorkers.push(worker);
        return worker.promise;
      },
      cancel: task => { canceledTasks.push(task); }
    }
  });
  const flush = () => new Promise(setImmediate);
  const lines = ['Dog dog dog_1', '', '爱猫 猫 犬', 'DOG and dogs', '🐶.[]+.[]+'];
  assert.equal(find(lines, 'dog', false, false).length, 5);
  assert.equal(find(lines, 'dog', false, true).length, 3);
  assert.equal(find(lines, 'dog', true, true).length, 1);
  assert.equal(find(lines, '猫', true, true)[0].start, 3);
  assert.equal(find(lines, '.[]+', true, false).length, 2);
  assert.equal(find(lines, '.[]+', true, false)[0].start, 2);
  assert.equal(find(['x'.repeat(10000)], 'x', true, false).length, 2000);
  assert.equal(find(['a'], '', false, false).length, 0);
  assert.equal(find(['@$.[]+(*)?^|{}'], '$.[]+(*)?^|{}', false, false).length, 1);
  const ui = Object.assign(new Reader(), {
    live: true, finding: true, findTerm: 'dog', matchCase: false, wholeWord: true, findEpoch: 0,
    findTimer: -1, lines, lineCount:lines.length, getUIContext: () => ({ postFrameCallback(){} }),
    controller: { scrollToIndex: i => jumps.push(i) },
    rows: { setData() {} }, findPath: '/a', spreadsheet: () => false, canRender: () => false, locateLine() {}
  });
  let watches = 0;
  const same = Object.assign(new Reader(), {...ui, finding:false, watchFile:()=>{},syncFileWatch:()=>watches++,
    page:{path:'/one.ts',name:'one.ts',kind:'code',text:'/* abc */',size:9,startLine:1}});
  same.onPage();
  same.lineOffset=78;
  same.firstVisibleLine=5;
  same.page={...same.page};
  same.onPage();
  assert.deepEqual([same.lineOffset,same.firstVisibleLine,watches],[78,5,1]);
  same.page={...same.page,text:'/* def */'};
  same.onPage();
  assert.deepEqual([same.lineOffset,same.firstVisibleLine,watches],[0,0,2]);
  same.page={...same.page,startLine:121};
  same.onPage();
  assert.equal(watches,3);
  const report = { path:'/report.html', name:'REPORT.HTML', kind:'code', text:'<b>report</b>' };
  const preview = Object.assign(new Reader(), { ...ui, htmlRevision:0, finding:false, live:true,
    page:report, canRender: Reader.prototype.canRender });
  preview.onPage();
  assert.equal(preview.markdown, true);
  assert.ok(preview.htmlBody.includes('<b>report</b>'));
  preview.openFind();
  assert.equal(preview.markdown,false);
  preview.closeFind();
  assert.equal(preview.markdown,true);
  preview.page = { ...report, text:'<h1>new</h1>', kind:'text' };
  preview.onPage();
  assert.equal(preview.htmlRevision,2);
  assert.ok(preview.htmlBody.includes('<h1>new</h1>'));
  for (const patch of [{ truncated:true }, { startLine:2 }, { text:'<script>nothing()</script>' },
    { kind:'binary' }, { name:'file.txt' }, { note:'unavailable' }]) {
    preview.page = { ...report, ...patch };
    preview.onPage();
    assert.equal(preview.markdown,false);
    assert.equal(preview.htmlBody,'');
  }
  preview.page = { ...report, focusLine:5 };
  preview.onPage();
  assert.equal(preview.markdown,false);
  const focus = Object.assign(new Reader(), { live: true, getUIContext: () => ({
    getFocusController: () => ({ requestFocus() { throw Error('150003'); } })
  }) });
  focus.openFind();
  focus.focusFind();
  assert.equal(focus.finding, true);
  assert.match(reader, /onAppear\(\(\): void => \{ this\.focusFind\(\);/);
  assert.match(reader, /\.enabled\(this\.findButtonEnabled\(kind\)\)/);
  ui.matches = [];
  assert.equal(ui.findButtonEnabled('next'), false);
  assert.equal(ui.findButtonEnabled('close'), true);
  ui.searchPage();
  assert.equal(ui.findButtonEnabled('next'), true);
  assert.equal(ui.findButtonEnabled('prev'), true);
  assert.equal(ui.matchIndex, 0);
  ui.stepMatch(1);
  assert.equal(ui.matches[ui.matchIndex].start, 4);
  ui.stepMatch(1);
  assert.equal(ui.matchRow, 3);
  frames.splice(0).forEach(fn => fn());
  assert.deepEqual(jumps.splice(0), [3], '快速定位只允许最后一次滚动');
  ui.stepMatch(1);
  assert.equal(ui.matchIndex, 0);
  ui.stepMatch(-1);
  assert.equal(ui.matchIndex, 2);
  ui.terminalSearch = true;
  ui.findText = lines.join('\n');
  ui.page = { path: '/a', text: ui.findText + '\nDog' };
  ui.onPage();
  assert.equal(ui.matchIndex, 2, '末尾有新输出时保留原命中');
  assert.equal(ui.matches.length, 4);
  ui.page = { path: '/a', text: 'empty' };
  ui.onPage();
  assert.equal(ui.matches.length, 0);
  ui.page = { path: '/a', text: 'empty\ndog' };
  ui.onPage();
  assert.equal(ui.matchRow, 1, '等待中的输出抵达后定位新增命中');
  assert.equal(ui.wholeWord, true);
  ui.terminalSearch = false;
  ui.page = { path: '/a', text: 'next\nDog' };
  ui.onPage();
  assert.equal(ui.matchRow, 1);
  ui.page = { path: '/a', text: 'no match' };
  ui.onPage();
  frames.splice(0).forEach(fn => fn());
  assert.deepEqual(jumps.splice(0), [0], '没有命中时从新页的第一行开始');
  assert.equal(ui.findTerm, 'dog');
  ui.searchPage(true);
  const delayed = timers.get(ui.findTimer);
  ui.page = { path: '/b', text: 'other dog' };
  ui.onPage();
  delayed();
  frames.splice(0).forEach(fn => fn());
  assert.equal(ui.finding, false);
  assert.equal(ui.findTerm, '');
  assert.equal(ui.matchRow, -1);
  assert.equal(timers.size, 0);
  assert.deepEqual(jumps, []);
  ui.markdown = true;
  ui.canRender = () => true;
  ui.openFind();
  assert.equal(ui.markdown, false);
  ui.closeFind();
  assert.equal(ui.markdown, true, '关闭查找恢复排版视图');
  ui.rawMarkdownPath = ui.page.path;
  ui.onPage();
  assert.equal(ui.markdown, false, 'closing file actions preserves the requested source view');
  ui.rawMarkdownPath = '';
  ui.onPage();
  assert.equal(ui.markdown,true);
  const requested = [];
  const results = [{row:3,start:0,end:2}, {row:2010,start:0,end:2},{row:5199,start:1,end:3}];
  Object.assign(ui, { finding:true, findTerm:'do', fullSearch:true, fullSearchAvailable:true, markdown:false,
    matches:[],matchIndex:-1,page:{path:'/b',startLine:1},lineCount:1000, revealMatch(row){ requested.push(row);return true; } });
  ui.acceptSearch(ui.findEpoch-1,results);
  assert.equal(ui.matches.length,0,'过期索引不可跳转');
  ui.acceptSearch(ui.findEpoch,results);
  assert.equal(ui.matchRow,3);
  ui.stepMatch(1);
  assert.deepEqual(requested.splice(0),[2010]);
  const pageAt = n => { ui.page={path:'/b',text:'row\n'.repeat(1000),startLine:n};ui.onPage(); };
  pageAt(2001);
  assert.equal(ui.matchRow,10);
  assert.equal(ui.matchIndex,1);
  pageAt(1001);
  assert.equal(ui.matchIndex,-1,'没有命中的页面不能高亮其他行');
  ui.stepMatch(-1);
  assert.deepEqual(requested.splice(0),[3]);
  pageAt(1);
  ui.stepMatch(-1);
  assert.deepEqual(requested.splice(0),[5199]);
  pageAt(5001);
  assert.equal(ui.matchRow,199);
  ui.stepMatch(1);
  assert.deepEqual(requested.splice(0),[3]);
  assert.match(reader, /ForEach\(this\.matchSpans\(line, index\)[\s\S]*?Span\(line\.slice\(part\.start, part\.end\)\)[\s\S]*?textBackgroundStyle/);
  const rich = Object.assign(new Reader(),{matches:find(lines,'dog',false,false),matchIndex:1});
  const spans=rich.matchSpans(lines[0],0);
  assert.deepEqual(Array.from(spans,s=>s.kind),[1,0,2,0,1,0]);
  assert.equal(spans.map(s=>lines[0].slice(s.start,s.end)).join(''),lines[0]);
  assert.equal(rich.matchSpans(lines[3],3).filter(x=>x.kind===1).length,2);
  rich.fullSearchAvailable=rich.fullSearch=true;
  rich.page={startLine:4};
  assert.equal(rich.matchSpans(lines[3],0).filter(x=>x.kind===1).length,2);
  rich.fullSearch=false;
  rich.matches=find(['x'.repeat(3000)],'x',false,false);
  rich.matchIndex=1301;
  const dense=rich.matchSpans('x'.repeat(3000),0);
  assert.equal(dense.find(x=>x.kind===2).start,1301);
  assert.ok(dense.length<=193);
  assert.equal(dense.reduce((n,s)=>n+s.end-s.start,0),3000);
  assert.match(reader, /if \(this\.page\.truncated && !this\.searchAcrossPages\(\)\)[\s\S]*?mobile_find_partial/,
    'truncated page must state the unsearched range');
  assert.ok(reader.includes("$r('app.string.mobile_find_partial', this.lineNumber(0), this.lineNumber(Math.max(0, this.lineCount - 1)))"),
    'partial hint names the searched line range');
  assert.ok(reader.includes("$r('app.string.mobile_find_pattern_line')"), 'line-only regex hint');
  assert.ok(reader.includes("@State private findReason: string = '';") && reader.includes('@State private findLimited: boolean = false;'),
    'regex failure reason and truncation flags');
  assert.ok(reader.includes('@State private pattern: boolean = false;'), 'regex option defaults off');
  assert.ok(reader.includes("this.pattern = !this.pattern; this.searchPage();"), 'regex button reruns search');
  assert.ok(reader.includes("$r('app.string.mobile_find_pattern')"), 'regex option label');
  assert.ok(reader.includes("accessibilityChecked(this.pattern)"), 'regex option exposes checked state');
  assert.match(reader, /if \(this\.pattern && patternUnsupported\(this\.findTerm\)\)[\s\S]*?mobile_find_pattern_hint/,
    'unsupported hint only with regex enabled and matching term');
  assert.ok(reader.includes("this.findFailed ? (this.pattern ? (this.findReason === 'unsupported' ? $r('app.string.mobile_find_pattern_unsupported')"),
    'regex failure distinguishes unsupported syntax');
  assert.ok(reader.includes("this.findReason === 'complex' ? $r('app.string.mobile_find_pattern_complex')") &&
    reader.includes("this.findReason === 'invalid' ? $r('app.string.mobile_find_pattern_invalid')") &&
    reader.includes("$r('app.string.mobile_find_pattern_failed'))"), 'regex failure explains complex/invalid/generic cases');
  assert.ok(parsePatternResult('') === undefined && parsePatternResult('bad') === undefined &&
    parsePatternResult('{}') === undefined && parsePatternResult('[]') === undefined &&
    parsePatternResult(JSON.stringify({ ok: false, reason: 'unsupported', limited: false, matches: [] })).reason === 'unsupported',
    'structured pattern result validation');
  assert.ok(reader.includes('findAll: (term: string, matchCase: boolean, whole: boolean, pattern?: boolean) => Promise<FileMatch[] | undefined>'),
    'full search accepts optional pattern flag');
  assert.ok(patternUnsupported('a\\1') && patternUnsupported('a\\k<name>') &&
    patternUnsupported('(?=x)') && patternUnsupported('(?!x)') &&
    patternUnsupported('(?<=x)') && patternUnsupported('(?<!x)'));
  assert.equal(patternUnsupported('(?<name>x)'), false);
  assert.equal(patternUnsupported('dog'), false);
  assert.equal(parsePatternMatches(''), undefined);
  assert.equal(parsePatternMatches('bad'), undefined);
  assert.equal(parsePatternMatches('{}'), undefined);
  assert.deepEqual(Array.from(parsePatternMatches('[]')), []);
  // F08: 与 Web FileNavigator.emptyHint 同口径的无结果原因分类。
  assert.equal(searchEmptyHintKind(false, false, false), '');
  assert.equal(searchEmptyHintKind(true, false, false), 'hidden');
  assert.equal(searchEmptyHintKind(false, true, false), 'excluded');
  assert.equal(searchEmptyHintKind(false, false, true), 'ignored');
  assert.equal(searchEmptyHintKind(true, true, false), 'both');
  assert.equal(searchEmptyHintKind(true, false, true), 'hiddenIgnored');
  assert.equal(searchEmptyHintKind(false, true, true), 'excludedIgnored');
  assert.equal(searchEmptyHintKind(true, true, true), 'all');
  const page = read('MobileWorkspace');
  for (const name of ['mobile_files_empty_hidden', 'mobile_files_empty_excluded', 'mobile_files_empty_both',
    'mobile_files_empty_ignored', 'mobile_files_empty_hidden_ignored', 'mobile_files_empty_excluded_ignored',
    'mobile_files_empty_all', 'mobile_files_search_name_only', 'mobile_files_search_include_hidden',
    'mobile_files_search_show_ignored', 'mobile_files_search_edit_excluded']) {
    assert.ok(workspaceStrings.includes('"' + name + '"'), '缺少资源 ' + name);
    assert.ok(page.includes("app.string." + name), '界面未使用资源 ' + name);
  }
  assert.ok(page.includes('return searchEmptyHintKind(!this.includeHidden, this.enabledPaths().length > 0, this.respectGitignore);'),
    '无结果原因必须由隐藏项、排除规则和 Git 忽略三个实际开关推导');
  assert.match(page, /if \(this\.resultMode && !this\.searchFailed && this\.emptyHintKind\(\)\)[\s\S]*?mobile_files_search_include_hidden[\s\S]*?toggleHidden\(\)/,
    '无结果时就地提供包含隐藏项');
  assert.match(page, /mobile_files_search_show_ignored[\s\S]*?toggleGitignore\(\)/, '无结果时就地提供包含被忽略文件');
  assert.match(page, /mobile_files_search_edit_excluded[\s\S]*?this\.onRules\(\)/, '无结果时就地调整排除规则');
  assert.ok(page.includes("Text(this.resultMode && !this.searchFailed ? this.emptyHintText() : $r('app.string.mobile_files_search_empty'))"),
    '仅在已结算的路径搜索无结果时显示原因，不把失败回退或树筛选当作全仓结果');
  assert.ok(page.includes('mobile_files_search_name_only') &&
    workspaceStrings.includes('仅按文件名和路径搜索，不搜索文件内容'),
    '界面需说明名称与路径搜索不是全仓正文搜索');

  // Regex search runs in taskpool with a lines copy and guards stale completions.
  const regex = Object.assign(new Reader(), {
    live: true, finding: true, findTerm: 'd.g', matchCase: false, wholeWord: false, pattern: true,
    findEpoch: 0, findTimer: -1, matchIndex: -1, matchRow: -1, matches: [], findTask: undefined,
    fullSearchAvailable: false, fullSearch: false, lines: ['Dog', 'dig'], lineCount: 2,
    page: { path: '/r', startLine: 1 }, findPath: '/r', spreadsheet: () => false, canRender: () => false,
    locateLine() {}, getUIContext: () => ({ postFrameCallback(fn) { frames.push(fn); } }),
    controller: { scrollToIndex(i) { jumps.push(i); } }, rows: { setData() {} }
  });
  const regexCallBase = taskCalls.length;
  regex.searchPage();
  assert.equal(taskCalls.length, regexCallBase + 1);
  const firstTask = taskCalls[taskCalls.length - 1];
  assert.deepEqual(Array.from(firstTask.args[0]), ['Dog', 'dig']);
  assert.notEqual(firstTask.args[0], regex.lines, 'task receives a copy of page lines');
  assert.deepEqual(firstTask.args.slice(1), ['d.g', false, false]);
  assert.equal(regex.findTask, firstTask);
  assert.equal(regex.matches.length, 0);
  const firstWorker = taskWorkers[taskWorkers.length - 1];
  assert.equal(firstWorker.task, firstTask);
  const found = (matches, limited = false) => JSON.stringify({ ok: true, reason: '', limited, matches });
  const failedOutcome = (reason) => JSON.stringify({ ok: false, reason, limited: false, matches: [] });
  firstWorker.resolve(found([{ row: 0, start: 0, end: 3 }, { row: 1, start: 0, end: 3 }]));
  await flush();
  assert.equal(regex.findTask, undefined);
  assert.equal(regex.findFailed, false);
  assert.equal(regex.findReason, '');
  assert.equal(regex.findLimited, false);
  assert.equal(regex.matches.length, 2);
  assert.equal(regex.matchIndex, 0);
  assert.equal(regex.matchRow, 0);
  assert.deepEqual(Array.from(regex.matchSpans('Dog', 0), s => s.kind), [2]);
  assert.equal(firstTask.func && firstTask.func.name, 'searchPatternLinesResult', 'regex task uses the structured pattern worker');
  for (const [reason, failed] of [['unsupported', true], ['invalid', true], ['complex', true], ['cancelled', false]]) {
    regex.findTerm = 'a+';
    regex.searchPage();
    taskWorkers[taskWorkers.length - 1].resolve(failedOutcome(reason));
    await flush();
    assert.equal(regex.findFailed, failed, '失败分类 findFailed：' + reason);
    assert.equal(regex.findReason, failed ? reason : '', '失败分类 findReason：' + reason);
    assert.equal(regex.findLimited, false);
    assert.equal(regex.matches.length, 0);
    assert.equal(regex.matchIndex, -1);
    assert.equal(regex.findTask, undefined);
  }
  regex.findTerm = 'a+';
  regex.searchPage();
  taskWorkers[taskWorkers.length - 1].resolve(found([{ row: 0, start: 0, end: 1 }], true));
  await flush();
  assert.equal(regex.findFailed, false);
  assert.equal(regex.findLimited, true, '结果达到 2000 上限时提示截断');
  assert.equal(regex.matches.length, 1);
  regex.findTerm = '[';
  regex.searchPage();
  taskWorkers[taskWorkers.length - 1].resolve('');
  await flush();
  assert.equal(regex.findFailed, true);
  assert.equal(regex.findReason, 'invalid');
  assert.equal(regex.matches.length, 0);
  assert.equal(regex.matchIndex, -1);
  assert.equal(regex.findTask, undefined);
  regex.searchPage();
  taskWorkers[taskWorkers.length - 1].reject(new Error('worker'));
  await flush();
  assert.equal(regex.findFailed, true);
  regex.findTerm = 'a+';
  regex.searchPage();
  const staleTask = taskCalls[taskCalls.length - 1];
  const staleWorker = taskWorkers[taskWorkers.length - 1];
  const canceledBase = canceledTasks.length;
  regex.findTerm = 'b+';
  regex.searchPage();
  assert.ok(canceledTasks.slice(canceledBase).includes(staleTask), 'old regex task is canceled');
  const freshTask = taskCalls[taskCalls.length - 1];
  const freshWorker = taskWorkers[taskWorkers.length - 1];
  assert.notEqual(freshTask, staleTask);
  assert.equal(regex.findTask, freshTask);
  staleWorker.resolve(found([{ row: 0, start: 0, end: 1 }, { row: 1, start: 0, end: 1 }]));
  await flush();
  assert.equal(regex.matches.length, 0, 'stale regex callback cannot touch new state');
  assert.equal(regex.matchIndex, -1);
  assert.equal(regex.findTask, freshTask);
  freshWorker.resolve(found([{ row: 1, start: 0, end: 1 }]));
  await flush();
  assert.equal(regex.matches.length, 1);
  assert.equal(regex.matchRow, 1);
  assert.equal(regex.matchIndex, 0);
  const timerBase = taskCalls.length;
  regex.findTerm = 'x';
  regex.searchPage(true);
  const staleTimerId = regex.findTimer;
  assert.ok(staleTimerId >= 0 && timers.has(staleTimerId));
  const staleFire = timers.get(staleTimerId);
  timers.delete(staleTimerId);
  regex.findTerm = 'y';
  regex.searchPage(true);
  assert.equal(timers.has(staleTimerId), false, 'debounce cancels old timer');
  staleFire();
  assert.equal(taskCalls.length, timerBase, 'stale debounce cannot launch a task');
  const currentTimer = regex.findTimer;
  const fire = timers.get(currentTimer);
  timers.delete(currentTimer);
  fire();
  assert.equal(taskCalls.length, timerBase + 1);
  assert.equal(taskCalls[taskCalls.length - 1].args[1], 'y');
  const pendingTask = taskCalls[taskCalls.length - 1];
  const pendingWorker = taskWorkers[taskWorkers.length - 1];
  const closeCanceledBase = canceledTasks.length;
  regex.closeFind();
  assert.ok(canceledTasks.slice(closeCanceledBase).includes(pendingTask), 'closing find cancels task');
  assert.equal(regex.pattern, false);
  assert.equal(regex.findTask, undefined);
  assert.equal(regex.findTerm, '');
  assert.equal(regex.matches.length, 0);
  pendingWorker.resolve(found([{ row: 0, start: 0, end: 1 }]));
  await flush();
  assert.equal(regex.matches.length, 0, 'closed find ignores canceled task result');

  // Full-text mode keeps findAll and passes the regex flag as its fourth argument.
  const fullCalls = [];
  const full = Object.assign(new Reader(), {
    live: true, finding: true, findTerm: 'a+', matchCase: true, wholeWord: false, pattern: true,
    findEpoch: 0, findTimer: -1, matchIndex: -1, matchRow: -1, matches: [], findTask: undefined,
    fullSearchAvailable: true, fullSearch: true, lines: [], lineCount: 0,
    page: { path: '/full', startLine: 1 }, findPath: '/full', spreadsheet: () => false, canRender: () => false,
    locateLine() {}, getUIContext: () => ({ postFrameCallback() {} }),
    controller: { scrollToIndex() {} }, rows: { setData() {} }
  });
  full.findAll = (term, matchCase, whole, pattern) => {
    fullCalls.push([term, matchCase, whole, pattern]);
    return Promise.resolve([{ row: 0, start: 0, end: 1 }]);
  };
  full.searchPage();
  await flush();
  assert.deepEqual(fullCalls, [['a+', true, false, true]]);
  assert.equal(full.searching, false);
  assert.equal(full.matches.length, 1);
  assert.equal(full.matchIndex, 0);
  assert.equal(full.findFailed, false);
  full.findTerm = 'a';
  full.pattern = false;
  full.findAll = (term, matchCase, whole, pattern) => {
    fullCalls.push([term, matchCase, whole, pattern]);
    return Promise.resolve(undefined);
  };
  full.searchPage();
  await flush();
  assert.deepEqual(fullCalls, [['a+', true, false, true], ['a', true, false, false]]);
  assert.equal(full.findFailed, true);
}

function checkReaderTools(reader) {
  const methods = ['toolsHas', 'toolsDividerAfter','canLocateFile','pageCopyText','reloadAnchor','lineNumber','alignLineOffset','panLines','setLineWrap','stopMonitoring','syncFileWatch','applyFileChange','fileToolsEnabled'].map(name => block(reader, name));
  let tick;
  const Tools = runInNewContext(stripTypeScriptTypes(['class Tools {', ...methods, '}', 'Tools'].join('\n')), {
    canIUse: name => name === 'SystemCapability.FileManagement.FilePreview.Core',
    readAnchorInset:()=>7,util:{TextEncoder:class {encodeInto(value){return Buffer.from(value);}}},
    ScrollAlign:{START:0},FileFocusCallback: class {constructor(fn) {return fn;}},
    setTimeout: fn => {tick=fn;return 1;}, clearTimeout: () => {tick=undefined;}
  });
  const state = (patch = {}) => Object.assign(new Tools(), {
    sent: false, table: false, searchOnly: false, loading: false, attaching: false,
    markdown: false, onShareFile: undefined, onOpenWith: undefined, onLocateFile: undefined, pdfControlsPath: '',
    page: { path: '/a.txt', name: 'a.txt', kind: 'text', text: 'hi', size: 10, note: '' },
    canRender: () => false, spreadsheet: () => false, canEditOfficeCopy: () => false
  }, patch);
  const base = state();
  const doc = { onPreviewOriginal: () => {}, page: { ...base.page, name: 'abc.DOCX' } };
  assert.ok(state(doc).toolsHas('original'));
  for (const change of [{sent:true},{referenceOnly:true},{searchOnly:true},{onPreviewOriginal:undefined},{page:base.page}]) {
    assert.equal(state({...doc,...change}).toolsHas('original'),false);
  }
  assert.ok(base.toolsHas('wrap'));
  for (const patch of [{markdown:true},{table:true},{searchOnly:true},{page:{text:''}}]) {
    assert.equal(state(patch).toolsHas('wrap'), false);
  }
  const jumps = [];
  let afterFrame;
  const code = state({live:true,wrapLines:true,lineCount:36,firstVisibleLine:12,
    controller:{scrollToIndex:i=>jumps.push(i)}, getUIContext:()=>({postFrameCallback:fn=>{afterFrame=fn;}})});
  code.setLineWrap(false);
  afterFrame();
  assert.deepEqual(jumps,[12]);
  assert.equal(code.reloadAnchor().index,13);
  assert.equal(code.reloadAnchor().wrap,false);
  Object.assign(code,{lineViewport:280,lineExtent:730,lineOrigin:120});
  code.restoreLineX=320;
  code.lineExtent=390;
  code.alignLineOffset();
  assert.equal(code.lineOffset,110);
  code.lineExtent=730;
  code.alignLineOffset();
  assert.equal(code.reloadAnchor().textX,320);
  assert.equal(code.reloadAnchor().inset,7);
  assert.equal(code.restoreLineX,0);
  code.panLines(-90);
  assert.equal(code.lineOffset,210);
  code.panLines(-2000);
  assert.equal(code.lineOffset,450);
  code.panLines(900);
  assert.equal(code.lineOffset,0);
  code.finding=true;
  code.panLines(-30);
  assert.equal(code.lineOffset,0);
  code.finding=false;
  code.setLineWrap(true);
  code.page={...code.page,path:'other'};
  afterFrame();
  assert.deepEqual(jumps,[12]);
  assert.ok(reader.includes('if (this.wrapLines || this.finding)'));
  assert.ok(reader.includes('.translate({ x: -this.lineOffset })'));
  assert.ok(reader.includes('copyMobileText(this.getUIContext(), this.pageCopyText())'));
  const content='长行 🐢\r\nend\r';
  const complete = {text:content,startLine:1,size:Buffer.byteLength(content)+1};
  const copy = state({watchFile:()=>{},page:complete});
  assert.equal(copy.pageCopyText(),content+'\n');
  for (const change of [{startLine:2},{nextLine:121},{truncated:true},{size:complete.size-1},{size:complete.size+2}]) {
    copy.page={...complete,...change};
    assert.equal(copy.pageCopyText(),content);
  }
  assert.equal(state({page:complete}).pageCopyText(),content);
  let change;
  let stopped = 0;
  let updates = 0;
  const viewer = state({watchEpoch:0,live:true,monitorVisible:true,autoRefresh:true,onAutoRefresh:()=>{},
    watchFile: fn => {change=fn;return ()=>stopped++;},onReloadFile:()=>updates++});
  assert.ok(viewer.toolsHas('auto'));
  assert.equal(base.toolsHas('auto'),false);
  viewer.syncFileWatch();
  viewer.toolsOpen = true;
  change();
  assert.equal(updates,0);
  viewer.toolsOpen = false;
  viewer.readerBusy = () => true;
  tick();
  assert.equal(updates,0);
  viewer.readerBusy = () => false;
  tick();
  assert.equal(updates,1);
  viewer.monitorVisible=false;
  viewer.syncFileWatch();
  change();
  assert.equal(stopped,1);
  assert.equal(updates,1);
  viewer.monitorVisible=true;
  viewer.syncFileWatch();
  viewer.autoRefresh=false;
  viewer.syncFileWatch();
  change();
  assert.equal(stopped,2);
  assert.equal(updates,1);
  assert.equal(base.toolsHas('reload'), false);
  const reload = {onReloadFile: () => {}};
  assert.equal(state(reload).toolsHas('reload'), true);
  for (const patch of [{sent:true},{loading:true},{attaching:true},{searchOnly:true},{referenceOnly:true},
    {imageOcrOpen:true},{pdfControlsPath:'/a.txt'},{officeFindPath:'/a.txt'}]) {
    assert.equal(state({...reload,...patch}).toolsHas('reload'), false);
  }
  assert.equal(state({...reload,page:{...base.page,note:'读取失败'}}).toolsHas('reload'), true);
  assert.equal(base.toolsHas('share'), false, 'share requires the optional callback');
  const shared = state({ onShareFile: () => {} });
  assert.equal(shared.toolsHas('share'), true, 'callback without note allows share');
  assert.equal(state({ onShareFile: () => {}, page: { ...base.page, note: '不可用' } }).toolsHas('share'), false,
    'unavailable note blocks share');
  assert.equal(state({ onShareFile: () => {}, searchOnly: true }).toolsHas('share'), false,
    'find-only view hides share');
  const reference = state({ onShareFile: () => {}, referenceOnly: true });
  assert.equal(reference.toolsHas('share'),false);
  assert.equal(reference.toolsHas('save'),false);
  const pdf = state({ onShareFile: () => {}, pdfControlsPath: '/pdf.pdf',
    page: { path: '/pdf.pdf', name: 'report.pdf', kind: 'binary', text: '', size: 10, note: '' } });
  assert.equal(pdf.toolsHas('save'), false, 'loaded PDF controls own save');
  assert.equal(pdf.toolsHas('share'), true, 'loaded PDF still allows share');
  assert.equal(pdf.toolsDividerAfter('share'), false, 'share is last when save is hidden');
  assert.equal(shared.toolsHas('save'), true);
  assert.equal(shared.toolsDividerAfter('share'), true, 'divider between share and save');
  assert.equal(shared.toolsDividerAfter('save'), false, 'no divider after save');
  const shareOnly = state({ onShareFile: () => {}, pdfControlsPath: '/a.txt' });
  assert.equal(shareOnly.toolsHas('save'), false);
  assert.equal(shareOnly.toolsHas('share'), true);
  assert.equal(shareOnly.toolsDividerAfter('share'), false, 'no trailing divider on share only');
  const editAndShare = state({ onShareFile: () => {}, canEditOfficeCopy: () => true });
  assert.equal(editAndShare.toolsHas('edit'), true);
  assert.equal(editAndShare.toolsDividerAfter('edit'), true, 'divider before share');
  assert.equal(base.toolsHas('openWith'), false, 'open with requires callback');
  assert.equal(base.toolsHas('locate'), false, 'locate requires callback');
  const openWith = state({ onOpenWith: () => {} });
  assert.equal(openWith.toolsHas('openWith'), true);
  for (const patch of [{ searchOnly: true }, { referenceOnly: true }, { page: { ...base.page, note: 'x' } }]) {
    assert.equal(state({ ...openWith, ...patch }).toolsHas('openWith'), false, 'hidden in non-workspace views');
  }
  const visible = '/storage/Users/currentUser/Download/app/report.pdf';
  const located = state({ onLocateFile: () => {}, page: { ...base.page, path: visible } });
  assert.equal(located.toolsHas('locate'), true, 'user visible workspace file can locate');
  for (const path of ['/data/storage/el2/base/haps/entry/files/a.txt', '/storage/Users/currentUser/../secret.txt',
    '/storage/Users/currentUser/Download/./a.txt', '/storage/Users/currentUser/Download\\a.txt', '']) {
    assert.equal(state({ ...located, page: { ...base.page, path } }).toolsHas('locate'), false, `not locatable: ${path}`);
  }
  for (const patch of [{ sent: true }, { searchOnly: true }, { referenceOnly: true }, { page: { ...base.page, path: visible, note: 'x' } }]) {
    assert.equal(state({ ...located, ...patch }).toolsHas('locate'), false, 'hidden in non-workspace views');
  }
  const external = state({ onOpenWith: () => {}, onShareFile: () => {}, onLocateFile: () => {},
    page: { ...base.page, path: visible } });
  assert.equal(external.toolsDividerAfter('openWith'), true, 'divider after open with before share');
  assert.equal(external.toolsDividerAfter('share'), true, 'divider after share before save');
  assert.equal(external.toolsDividerAfter('save'), true, 'divider after save before locate');
  assert.equal(external.toolsDividerAfter('locate'), false, 'locate is last');
  assert.ok(reader.includes('onShareFile?: () => void;'), 'optional share callback prop');
  assert.ok(reader.includes('onOpenWith?: () => void;'), 'optional open-with callback prop');
  assert.ok(reader.includes('onLocateFile?: () => void;'), 'optional locate callback prop');
  assert.ok(reader.includes("this.materialSupported ? Color.Transparent : Light.SURFACE_ALT") &&
    reader.includes('immersiveMaterialSupported()') && reader.includes('.systemMaterial(actionButtonMaterial('),
    'immersive material is preserved');
  const header = reader.slice(reader.indexOf('  MinimalHeader() {'), reader.indexOf('  @Builder\n  ToolsPage()'));
  assert.ok(header.includes("Button($r('app.string.mobile_file_more'))"), 'menu button stays available');
  assert.match(header, /Button\(\$r\('app\.string\.mobile_file_more'\)\)[\s\S]*?\.height\(40\)/, 'menu button height');
  assert.ok(header.includes("for (const key of ['copyPath', 'copyPage', 'wrap', 'reload', 'auto', 'render', 'sheet', 'original', 'edit', 'openWith', 'share', 'save', 'locate']) {"),
    'menu height estimate counts open with and locate');
  assert.ok(header.includes('this.onToolsHeight?.(rows * 53);'), 'menu height estimate keeps row unit');
  const tools = reader.slice(reader.indexOf('  ToolsPage() {'), reader.indexOf('  @Builder\n  ReaderPage()'));
  assert.ok(reader.includes('.enabled(!requiresOriginal || this.canExportOriginal())'));
  assert.ok(reader.includes('.opacity(!requiresOriginal || this.canExportOriginal() ? 1 : 0.4)'));
  assert.ok(tools.includes("mobile_files_save_original'), true,"));
  assert.ok(tools.includes("mobile_files_share_original'), true,"));
  assert.ok(tools.includes("mobile_files_open_with'), true,"));
  assert.ok(tools.includes("mobile_files_locate_file'), false,"));
  const openWithAt = tools.indexOf("$r('app.string.mobile_files_open_with')");
  const shareAt = tools.indexOf("$r('app.string.mobile_files_share_original')");
  const saveAt = tools.indexOf("$r('app.string.mobile_files_save_original')");
  const locateAt = tools.indexOf("$r('app.string.mobile_files_locate_file')");
  assert.ok(openWithAt > 0 && shareAt > openWithAt && saveAt > shareAt && locateAt > saveAt,
    'open with, share, save and locate rows keep order');
  assert.match(tools, /if \(this\.toolsHas\('openWith'\)\) \{[\s\S]*?this\.onOpenWith\?\.\(\);[\s\S]*?this\.onTools\(false\);/,
    'open with invokes callback and closes tools');
  assert.match(tools, /if \(this\.toolsHas\('locate'\)\) \{[\s\S]*?this\.onLocateFile\?\.\(\);[\s\S]*?this\.onTools\(false\);/,
    'locate invokes callback and closes tools');
  assert.ok(tools.includes("if (this.toolsHas('share')) {") && tools.includes("$r('sys.symbol.share')"));
  assert.match(tools, /if \(this\.toolsHas\('share'\)\) \{[\s\S]*?this\.onShareFile\?\.\(\);[\s\S]*?this\.onTools\(false\);/,
    'share invokes callback and closes tools');
  assert.ok(reader.includes('.constraintSize({ minHeight: 52 })') && reader.includes('.strokeWidth(0.5)') &&
    reader.includes('.margin({ left: 56, right: 16 })'), 'tool row and divider metrics');
  assert.ok(tools.includes('.height(\'100%\')') && tools.includes('.onAreaChange((_old: Area, area: Area): void => { this.onToolsHeight?.(Number(area.height)); })'),
    'tool page reports its height');
  assert.ok(reader.includes("const order: string[] = ['copyPath', 'copyPage', 'wrap', 'reload', 'auto', 'render', 'sheet', 'original', 'edit', 'openWith', 'share', 'save', 'locate'];"));
}

async function checkWorkspaceBrowser(source) {
  const timers = new Map();
  const frames = [];
  let serial = 0;
  const flush = () => new Promise(setImmediate);
  const deferred = () => {
    let resolve, reject;
    const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
  };
  const paths = rows => Array.from(rows, row => row.node.path);
  const depths = rows => Array.from(rows, row => row.depth);
  const privateNames = ['cancelSearch', 'clearSearch', 'onOwner', 'restoreOptions','saveOptions','rulesHandler','enabledPaths', 'onListing', 'onFocusPath', 'reloadTree',
    'onFilterChange', 'startSearch', 'requestSearch', 'acceptWorkspaceSearch', 'applyTree', 'applyResults',
    'toggleHidden', 'toggleGitignore', 'fileHit', 'fileParent', 'refresh', 'chooseRow', 'chooseResult', 'finishChoose'];
  const lifecycle = source.slice(source.indexOf('  aboutToAppear(): void {'),
    source.indexOf('  private cancelSearch(): void {'));
  const code = [
    source.slice(source.indexOf('function flattenVisible'), source.indexOf('/** 行号来自服务器')),
    'class Browser {', lifecycle, ...privateNames.map(name => block(source, name)), '}',
    '({ Browser, SEARCH_DEBOUNCE_MS })'
  ].join('\n');
  const stored = new Map();
  const defaults = () => ({showHidden:false,respectGitignore:true,rules:[{path:'build',enabled:true}]});
  const { Browser, SEARCH_DEBOUNCE_MS } = runInNewContext(stripTypeScriptTypes(code), {
    searchMetadataPath:path=>path==='.git', defaultSearchOptions: defaults,
    readSearchOptions: (_,scope) => stored.get(scope) ?? defaults(),
    writeSearchOptions: async (_,scope,value) => {stored.set(scope,value);return true;},
    NodeKind: { DIRECTORY: 'directory', FILE: 'file' },
    FileFocusCallback: class { constructor(fn) { frames.push(fn); } },
    ScrollAlign: { CENTER: 'center', START: 'start' },
    setTimeout: (fn, delay) => {
      const id = ++serial;
      timers.set(id, { fn, delay });
      return id;
    },
    clearTimeout: id => { timers.delete(id); }
  });
  const fireTimer = state => {
    const id = state.queryTimer;
    assert.ok(id >= 0 && timers.has(id), 'expected pending query timer');
    const timer = timers.get(id);
    timers.delete(id);
    timer.fn();
  };
  const alpha = { name: 'alpha', path: 'alpha', kind: 'directory', loaded: true, size: 0, children: [] };
  const alphaNote = { name: 'note.md', path: 'alpha/note.md', kind: 'file', size: 10, children: [] };
  const alphaGuide = { name: 'guide.txt', path: 'alpha/guide.txt', kind: 'file', size: 20, children: [] };
  const beta = { name: 'beta', path: 'beta', kind: 'directory', loaded: true, size: 0, children: [] };
  const betaNote = { name: 'note.md', path: 'beta/note.md', kind: 'file', size: 30, children: [] };
  alpha.children = [alphaNote, alphaGuide];
  beta.children = [betaNote];
  const roots = [alpha, beta];
  function makeBrowser(options = {}) {
    const searches = [], chooses = [];
    const state = Object.assign(new Browser(), {
      revision: 0, focusPath: options.focusPath || '', owner: options.owner || 'A', focusLine: 0,
      loading: false, error: '', truncated: false, filter: '', shown: 0, includeHidden: false,
      respectGitignore: true, searching: false, searchFailed: false, resultMode: false,
      resultTruncated: false, resultIncomplete: false, locateFailed: false, choosing: false,
      controller: { scrolled: [], scrollToIndex(index, smooth, align) { this.scrolled.push([index, smooth, align]); } },
      rows: { data: [], setData(items) { this.data = items; }, getData(i) { return this.data[i]; } },
      all: [], results: [], focused: '', queryTimer: -1, searchEpoch: 0, live: false, previewSearch: false,
      chosen: [], refreshed: 0,
      getRoots: () => roots,
      onChoose: node => { state.chosen.push(node); },
      onSearch: (query, includeHidden, respectGitignore, excludedPaths) => {
        const pending = deferred();
        searches.push({ query, includeHidden, respectGitignore, pending, excludedPaths });
        return pending.promise;
      },
      onSearchChoose: node => {
        const pending = deferred();
        chooses.push({ node, pending });
        return pending.promise;
      },
      onRefresh: () => { state.refreshed++; },
      searchScope:options.scope ?? '', saveVersion:0,
      getUIContext: () => ({ postFrameCallback() {}, getHostContext:()=>({}) })
    });
    return { state, searches, chooses };
  }

  {
    const {state,searches}=makeBrowser({scope:'local/a'});
    state.aboutToAppear();
    state.toggleHidden();
    state.toggleGitignore();
    state.rulesOpen=true;
    const change=state.rulesHandler();
    state.onFilterChange('note');
    change([{path:'alpha',enabled:true},{path:'beta',enabled:false}]);
    fireTimer(state);
    assert.deepEqual(Array.from(searches[0].excludedPaths),['alpha']);
    state.searchScope='remote/a';
    state.onOwner();
    change([]);
    assert.deepEqual(Array.from(state.enabledPaths()),['build'],'ignore old rule callbacks');
    assert.equal(state.includeHidden,false);
    assert.equal(state.respectGitignore,true);
    state.aboutToDisappear();
    const reopened=makeBrowser({scope:'local/a'}).state;
    reopened.aboutToAppear();
    assert.equal(reopened.includeHidden,true);
    assert.equal(reopened.respectGitignore,false);
    assert.equal(reopened.rules.length,2);
    assert.equal(reopened.filter,'');
    reopened.aboutToDisappear();
  }
  {
    const {state,searches}=makeBrowser();
    const hidden = { ...alpha, name:'.private', path:'.private', children:[
      {...alphaNote, path:'.private/note.md'}, {...alphaGuide,path:'.private/guide.txt'}] };
    state.getRoots=()=>[hidden, {...alphaGuide,path:'Guide.txt'}];
    state.aboutToAppear();
    assert.deepEqual(paths(state.rows.data),['Guide.txt']);
    assert.equal(state.hiddenInTree,true);
    state.toggleHidden();
    assert.deepEqual(paths(state.rows.data),['.private','.private/note.md','.private/guide.txt','Guide.txt']);
    state.toggleHidden();
    state.focusPath='.private/note.md';
    state.onFocusPath();
    assert.deepEqual(paths(state.rows.data),['.private','.private/note.md','Guide.txt']);
    assert.equal(searches.length,0);
    state.filter=' UID ';
    assert.equal(state.fileHit('Guide.txt'),1);
    assert.equal(state.fileHit('other.txt'),-1);
    assert.equal(state.fileParent('Guide.txt'),'');
    assert.equal(state.fileParent('docs/ref/Guide.txt'),'docs/ref');
    state.aboutToDisappear();
  }
  // Debounce, stale responses, query mismatch and trimmed query acceptance.
  {
    const { state, searches } = makeBrowser();
    state.aboutToAppear();
    assert.equal(state.live, true);
    assert.deepEqual(paths(state.rows.data), ['alpha', 'alpha/note.md', 'alpha/guide.txt', 'beta', 'beta/note.md']);
    assert.equal(state.shown, 5);
    state.onFilterChange('note');
    assert.equal(state.filter, 'note');
    assert.equal(state.searching, true);
    assert.equal(state.resultMode, false);
    assert.equal(timers.size, 1);
    assert.equal(timers.get(state.queryTimer).delay, SEARCH_DEBOUNCE_MS);
    assert.equal(searches.length, 0, 'debounce delays the request');
    assert.deepEqual(paths(state.rows.data), [], 'no unfiltered rows during search');
    const staleId = state.queryTimer;
    const staleTimer = timers.get(staleId).fn;
    state.onFilterChange('beta');
    assert.equal(timers.size, 1, 'new input cancels the old timer');
    assert.equal(timers.has(staleId), false);
    assert.deepEqual(paths(state.rows.data), [], 'no unfiltered rows during search');
    fireTimer(state);
    assert.equal(searches.length, 1);
    assert.equal(searches[0].query, 'beta');
    assert.equal(searches[0].includeHidden, false);
    assert.equal(searches[0].respectGitignore, true);
    staleTimer();
    assert.equal(searches.length, 1, 'stale debounce callback cannot start a search');
    state.onFilterChange('note');
    assert.equal(timers.size, 1);
    searches[0].pending.resolve({ matches: [alphaNote], truncated: true, incomplete: true });
    await flush();
    assert.equal(state.resultMode, false, 'earlier response cannot replace newer query');
    assert.equal(state.results.length, 0);
    assert.equal(state.searching, true);
    assert.deepEqual(paths(state.rows.data), [], 'no unfiltered rows during search');
    fireTimer(state);
    assert.equal(searches.length, 2);
    assert.equal(searches[1].query, 'note');
    searches[1].pending.resolve({ matches: [alphaNote, betaNote], truncated: true, incomplete: true });
    await flush();
    assert.equal(state.searching, false);
    assert.equal(state.searchFailed, false);
    assert.equal(state.resultMode, true);
    assert.equal(state.resultTruncated, true);
    assert.equal(state.resultIncomplete, true);
    assert.deepEqual(paths(state.rows.data), ['alpha/note.md', 'beta/note.md']);
    assert.deepEqual(depths(state.rows.data), [1, 1]);
    assert.equal(state.shown, 2);
    state.onListing();
    assert.equal(state.resultMode, true, 'listing refresh keeps active results');
    assert.deepEqual(paths(state.rows.data), ['alpha/note.md', 'beta/note.md']);
    state.acceptWorkspaceSearch('note', state.searchEpoch - 1, state.owner,
      { matches: [betaNote], truncated: false, incomplete: false });
    assert.deepEqual(paths(state.rows.data), ['alpha/note.md', 'beta/note.md']);
    assert.equal(state.resultTruncated, true, 'stale epoch cannot replace results');
    state.acceptWorkspaceSearch('beta', state.searchEpoch, state.owner,
      { matches: [betaNote], truncated: false, incomplete: false });
    assert.deepEqual(paths(state.rows.data), ['alpha/note.md', 'beta/note.md']);
    assert.equal(state.resultTruncated, true, 'mismatched query cannot replace results');
    state.filter = ' note ';
    state.acceptWorkspaceSearch('note', state.searchEpoch, state.owner,
      { matches: [betaNote], truncated: false, incomplete: false });
    assert.deepEqual(paths(state.rows.data), ['beta/note.md']);
    assert.equal(state.resultTruncated, false);
  }

  // Search failure returns to the filtered tree; retry/refresh clear and set failure state.
  {
    const { state, searches } = makeBrowser();
    state.aboutToAppear();
    state.onFilterChange('note');
    fireTimer(state);
    searches[0].pending.resolve({ matches: [alphaNote, beta], truncated: true, incomplete: true });
    await flush();
    assert.equal(state.resultMode, true);
    assert.deepEqual(paths(state.rows.data), ['alpha/note.md', 'beta']);
    state.acceptWorkspaceSearch('note', state.searchEpoch, state.owner, undefined);
    assert.equal(state.searching, false);
    assert.equal(state.searchFailed, true);
    assert.equal(state.resultMode, false);
    assert.equal(state.resultTruncated, false);
    assert.equal(state.resultIncomplete, false);
    assert.equal(state.results.length, 0);
    assert.deepEqual(paths(state.rows.data), ['alpha/note.md', 'beta/note.md']);
    assert.deepEqual(depths(state.rows.data), [1, 1]);
    state.refresh();
    assert.equal(state.refreshed, 1);
    assert.equal(state.searchFailed, false);
    assert.equal(state.searching, true);
    assert.equal(state.resultMode, false);
    assert.equal(state.resultTruncated, false);
    assert.equal(state.resultIncomplete, false);
    assert.equal(searches.length, 2);
    assert.equal(searches[1].query, 'note');
    assert.deepEqual(paths(state.rows.data), [], 'no unfiltered rows during search');
    searches[1].pending.resolve(undefined);
    await flush();
    assert.equal(state.searching, false);
    assert.equal(state.searchFailed, true);
    assert.equal(state.resultMode, false);
    assert.equal(state.filter, 'note', 'failure keeps the typed filter');
    assert.deepEqual(paths(state.rows.data), ['alpha/note.md', 'beta/note.md']);
    assert.ok(state.rows.data.some(row => row.depth === 1), 'loaded directories remain expanded');
    state.toggleHidden();
    assert.equal(state.includeHidden, true);
    assert.equal(state.searchFailed, false);
    assert.equal(state.searching, true);
    assert.equal(searches.length, 3);
    assert.equal(searches[2].query, 'note');
    assert.equal(searches[2].includeHidden, true);
    searches[2].pending.reject(new Error('network'));
    await flush();
    assert.equal(state.searching, false);
    assert.equal(state.searchFailed, true);
    assert.equal(state.resultMode, false);
    assert.deepEqual(paths(state.rows.data), ['alpha/note.md', 'beta/note.md']);
    state.onSearch = () => { throw new Error('boom'); };
    state.toggleGitignore();
    assert.equal(state.respectGitignore, false);
    assert.equal(state.searching, false);
    assert.equal(state.searchFailed, true);
    assert.equal(state.resultMode, false);
    assert.deepEqual(paths(state.rows.data), ['alpha/note.md', 'beta/note.md']);
  }

  // Owner switch clears query/toggles/timers and rejects stale owner work.
  {
    const { state, searches } = makeBrowser({ owner: 'A' });
    state.aboutToAppear();
    state.includeHidden = true;
    state.respectGitignore = false;
    state.onFilterChange('note');
    fireTimer(state);
    assert.equal(searches.length, 1);
    assert.equal(searches[0].includeHidden, true);
    assert.equal(searches[0].respectGitignore, false);
    state.owner = 'B';
    state.onOwner();
    assert.equal(state.filter, '', 'owner switch clears query');
    assert.equal(state.includeHidden, false);
    assert.equal(state.respectGitignore, true);
    assert.equal(state.searching, false);
    assert.equal(state.resultMode, false);
    assert.equal(state.results.length, 0);
    assert.equal(timers.size, 0);
    assert.deepEqual(paths(state.rows.data), ['alpha', 'alpha/note.md', 'alpha/guide.txt', 'beta', 'beta/note.md']);
    searches[0].pending.resolve({ matches: [alphaNote], truncated: false, incomplete: false });
    await flush();
    assert.equal(state.resultMode, false, 'previous owner response ignored');
    assert.equal(state.rows.data.length, 5);
    state.onFilterChange('note');
    fireTimer(state);
    assert.equal(searches.length, 2);
    assert.equal(searches[1].query, 'note');
    state.requestSearch('note', state.searchEpoch, 'A');
    assert.equal(searches.length, 2, 'requestSearch rejects stale owner');
    state.acceptWorkspaceSearch('note', state.searchEpoch, 'A',
      { matches: [betaNote], truncated: false, incomplete: false });
    assert.equal(state.resultMode, false, 'acceptWorkspaceSearch rejects stale owner');
    assert.deepEqual(paths(state.rows.data), [], 'no unfiltered rows during search');
    state.owner = 'C';
    state.onOwner();
    assert.equal(timers.size, 0, 'owner switch cancels debounce');
    searches[1].pending.resolve({ matches: [betaNote], truncated: false, incomplete: false });
    await flush();
    assert.equal(state.resultMode, false);
    assert.equal(state.filter, '');
    assert.equal(state.rows.data.length, 5);
  }

  // Destruction cancels timers and ignores pending callbacks/requests.
  {
    const { state, searches } = makeBrowser();
    state.aboutToAppear();
    state.onFilterChange('note');
    const staleId = state.queryTimer;
    const staleTimer = timers.get(staleId).fn;
    assert.equal(timers.size, 1);
    state.aboutToDisappear();
    assert.equal(state.live, false);
    assert.equal(state.filter, '', 'destroy clears query');
    assert.equal(state.searching, false);
    assert.equal(timers.size, 0, 'destroy cancels pending debounce');
    staleTimer();
    assert.equal(searches.length, 0, 'destroyed browser cannot request');
    state.requestSearch('note', state.searchEpoch, state.owner);
    assert.equal(searches.length, 0, 'requestSearch requires live');
    state.acceptWorkspaceSearch('', state.searchEpoch, state.owner,
      { matches: [alphaNote], truncated: false, incomplete: false });
    assert.equal(state.resultMode, false, 'acceptWorkspaceSearch requires live');
    assert.equal(state.results.length, 0);
    const live = makeBrowser();
    live.state.aboutToAppear();
    live.state.onFilterChange('note');
    fireTimer(live.state);
    assert.equal(live.searches.length, 1);
    live.state.aboutToDisappear();
    live.searches[0].pending.resolve({ matches: [alphaNote, beta], truncated: false, incomplete: false });
    await flush();
    assert.equal(live.state.resultMode, false, 'in-flight response ignored after destroy');
    assert.equal(live.state.results.length, 0);
    assert.equal(live.state.filter, '');
  }

  // Same-name paths, file preview retention and failure/retry behavior.
  {
    frames.length = 0;
    const { state, searches, chooses } = makeBrowser({ focusPath: 'beta/note.md' });
    state.aboutToAppear();
    assert.equal(state.focused, 'beta/note.md', 'focus matches full path for duplicate names');
    assert.equal(frames.length, 1);
    frames.shift()();
    assert.deepEqual(state.controller.scrolled.splice(0), [[4, false, 'center']]);
    state.onFilterChange('note');
    fireTimer(state);
    searches[0].pending.resolve({ matches: [alphaNote, betaNote], truncated: false, incomplete: false });
    await flush();
    assert.equal(state.resultMode, true);
    assert.equal(state.results.length, 2);
    assert.deepEqual(paths(state.rows.data), ['alpha/note.md', 'beta/note.md'], 'same names keep distinct paths');
    state.chooseRow({ node: alphaGuide, depth: 1 });
    assert.equal(chooses.length, 0, 'only result nodes can be chosen');
    state.chooseRow({ node: betaNote, depth: 1 });
    assert.equal(chooses.length, 1);
    assert.equal(chooses[0].node, betaNote);
    assert.equal(chooses[0].node.path, 'beta/note.md');
    assert.equal(state.choosing, true);
    assert.equal(state.previewSearch, true);
    assert.equal(state.locateFailed, false);
    state.chooseRow({ node: alphaNote, depth: 1 });
    state.chooseRow({ node: betaNote, depth: 1 });
    assert.equal(chooses.length, 1, 'choosing locks duplicate selection');
    state.onFilterChange('beta');
    assert.equal(state.filter, 'note', 'filter input frozen while locating');
    assert.equal(timers.size, 0);
    state.focusPath = 'beta/note.md';
    state.onFocusPath();
    assert.equal(state.resultMode, true, 'focus change keeps pending preview results');
    assert.equal(state.filter, 'note');
    assert.equal(state.results.length, 2);
    assert.deepEqual(paths(state.rows.data), ['alpha/note.md', 'beta/note.md']);
    chooses[0].pending.resolve(true);
    await flush();
    assert.equal(state.choosing, false);
    assert.equal(state.locateFailed, false);
    assert.equal(state.resultMode, true, 'file preview keeps result list');
    assert.equal(state.previewSearch, true);
    assert.equal(state.filter, 'note');
    assert.equal(state.results.length, 2);
    assert.deepEqual(paths(state.rows.data), ['alpha/note.md', 'beta/note.md']);
    assert.equal(state.shown, 2);
    state.chooseRow({ node: alphaNote, depth: 1 });
    assert.equal(chooses.length, 2);
    assert.equal(state.choosing, true);
    chooses[1].pending.resolve(false);
    await flush();
    assert.equal(state.choosing, false);
    assert.equal(state.locateFailed, true, 'failed preview sets failure marker');
    assert.equal(state.resultMode, true);
    assert.equal(state.results.length, 2);
    assert.deepEqual(paths(state.rows.data), ['alpha/note.md', 'beta/note.md']);
    state.chooseRow({ node: alphaNote, depth: 1 });
    assert.equal(chooses.length, 3);
    assert.equal(state.choosing, true);
    assert.equal(state.locateFailed, false);
    chooses[2].pending.reject(new Error('denied'));
    await flush();
    assert.equal(state.choosing, false);
    assert.equal(state.locateFailed, true);
    assert.equal(state.resultMode, true);
    assert.equal(state.results.length, 2);
    assert.deepEqual(paths(state.rows.data), ['alpha/note.md', 'beta/note.md']);
    const epoch = state.searchEpoch, owner = state.owner;
    state.finishChoose(true, epoch, 'otherOwner', true);
    assert.equal(state.resultMode, true, 'stale owner cannot finish choose');
    assert.equal(state.filter, 'note');
    assert.deepEqual(paths(state.rows.data), ['alpha/note.md', 'beta/note.md']);
    state.finishChoose(true, epoch - 1, owner, true);
    assert.equal(state.resultMode, true, 'stale epoch cannot finish choose');
    assert.equal(state.filter, 'note');
    assert.deepEqual(paths(state.rows.data), ['alpha/note.md', 'beta/note.md']);
    state.live = false;
    state.finishChoose(true, epoch, owner, true);
    assert.equal(state.resultMode, true, 'destroyed browser cannot finish choose');
    assert.equal(state.filter, 'note');
    state.live = true;
  }

  // Directory locate failure keeps results; stale success ignored; success returns to tree.
  {
    const { state, searches, chooses } = makeBrowser();
    state.aboutToAppear();
    state.onFilterChange('be');
    fireTimer(state);
    searches[0].pending.resolve({ matches: [alphaNote, betaNote, beta], truncated: true, incomplete: true });
    await flush();
    assert.equal(state.resultMode, true);
    assert.equal(state.resultTruncated, true);
    assert.equal(state.resultIncomplete, true);
    assert.deepEqual(paths(state.rows.data), ['alpha/note.md', 'beta/note.md', 'beta']);
    assert.deepEqual(depths(state.rows.data), [1, 1, 1]);
    state.chooseRow({ node: beta, depth: 1 });
    assert.equal(chooses.length, 1);
    assert.equal(chooses[0].node, beta);
    assert.equal(state.choosing, true);
    assert.equal(state.previewSearch, false, 'directory locate is not a preview');
    chooses[0].pending.resolve(false);
    await flush();
    assert.equal(state.choosing, false);
    assert.equal(state.locateFailed, true);
    assert.equal(state.resultMode, true);
    assert.equal(state.filter, 'be');
    assert.deepEqual(paths(state.rows.data), ['alpha/note.md', 'beta/note.md', 'beta']);
    state.chooseRow({ node: beta, depth: 1 });
    assert.equal(chooses.length, 2);
    assert.equal(state.choosing, true);
    assert.equal(state.locateFailed, false);
    state.toggleGitignore();
    assert.equal(state.respectGitignore, false);
    assert.equal(state.filter, 'be');
    assert.equal(state.searching, true);
    assert.equal(state.resultMode, false);
    assert.equal(searches.length, 2);
    assert.equal(searches[1].query, 'be');
    assert.equal(searches[1].respectGitignore, false);
    assert.deepEqual(paths(state.rows.data), [], 'no unfiltered rows during search');
    chooses[1].pending.resolve(true);
    await flush();
    assert.equal(state.filter, 'be', 'stale directory locate cannot clear newer search');
    assert.equal(state.searching, true);
    assert.equal(state.resultMode, false);
    assert.equal(state.choosing, false);
    assert.deepEqual(paths(state.rows.data), [], 'no unfiltered rows during search');
    searches[1].pending.resolve({ matches: [betaNote, beta], truncated: true, incomplete: true });
    await flush();
    assert.equal(state.searching, false);
    assert.equal(state.resultMode, true);
    assert.deepEqual(paths(state.rows.data), ['beta/note.md', 'beta']);
    state.controller.scrolled.length = 0;
    state.chooseRow({ node: beta, depth: 1 });
    assert.equal(chooses.length, 3);
    assert.equal(state.choosing, true);
    assert.equal(state.previewSearch, false);
    chooses[2].pending.resolve(true);
    await flush();
    assert.equal(state.choosing, false);
    assert.equal(state.filter, '', 'directory success clears search');
    assert.equal(state.resultMode, false);
    assert.equal(state.results.length, 0);
    assert.equal(state.resultTruncated, false);
    assert.equal(state.resultIncomplete, false);
    assert.equal(state.previewSearch, false);
    assert.equal(state.locateFailed, false);
    assert.equal(state.shown, 5);
    assert.deepEqual(paths(state.rows.data), ['alpha', 'alpha/note.md', 'alpha/guide.txt', 'beta', 'beta/note.md']);
    assert.deepEqual(state.controller.scrolled[state.controller.scrolled.length - 1], [0, false, 'start']);
    state.chooseRow({ node: alphaNote, depth: 1 });
    assert.deepEqual(state.chosen, [alphaNote]);
    assert.equal(chooses.length, 3, 'tree click chooses directly without locate');
  }
}

async function check(source) {
  const retryPanel = source.slice(source.indexOf('  FilesSheetContent() {'), source.indexOf('  WorkspaceBrowserBody() {'));
  assert.match(retryPanel,/this\.retryFileOpen\?\.\(\);[\s\S]*?\.layoutWeight\(1\)/,'retry must fit under sheet header');
  const frames = [];
  const methods = ['deliverableSessionCurrent','deliverableFileAction','deliverableLocateAction','deliverablePathAllowed','messageSessionCurrent','openFilesSheet','fileLinkAction','tapFileNode','pageFile','documentReloadAction',
    'documentActive','documentPictureLoader','documentLinkHandler','clearDocumentNavigation','followDocumentLink','openDocumentTarget','backToDocument','panelBackStep','sheetDismissHandled',
    'documentOffsetValue','documentRecordCurrent','markdownDocumentMatches','documentMarkdownStartY',
    'documentMarkdownBinder','documentMarkdownOffset','chooseWorkspaceMatch',
    'requestOlder','preserveOlderAnchor','retryInputClear','retryFailure','openReplyUsage'];
  const code = [
    page.slice(page.indexOf('function flattenVisible'), page.indexOf('@Component')),
    usage.slice(usage.indexOf('function tokenLabel'), usage.indexOf('@Component')),
    read('MobileFileLink').split('/** 与 WebUI')[0].replace(/^import .*$/gm,'').replaceAll('export ',''),
    'class Actions {', ...methods.map(name => block(source, name)), '}',
    '({Actions, visibleFiles, flattenVisible, fileLines, tokenLabel, cacheRate})'
  ].join('\n');
  const { Actions, visibleFiles, flattenVisible, fileLines, tokenLabel, cacheRate } = runInNewContext(
    stripTypeScriptTypes(code), {
      searchMetadataPath:path=>path==='.git', copyMobileText:(ctx,name)=>ctx.copy(name), PreviewKind:{MARKDOWN:'markdown'}, NodeKind:{DIRECTORY:'directory'}, ConversationFrame: class { constructor(run) { frames.push(run); } },
      ScrollAlign: { START: 'start' }, LengthMetrics:{vp:v=>v}, $r:v=>v
    });
  // Direct preview starts only on an explicit action and rechecks the live file owner.
  const entry = {id:'entry',deliverables:[{path:'/ws/dir/a#3.txt'}]};
  function delivery() {
    const opened = [], resolvers = [];
    const state = Object.assign(new Actions(), {
      active:true, appForegroundActive:true, detailOpen:true, composerKey:'A:1', connectGeneration:9,
      activeHostId:'A', composerHost:'A', composerSession:'1', messageWorkspace:'/ws', fileOpenTicket:0,
      snap:{selectedSessionId:'1',fileFocusPath:'dir/a#3.txt'}, conversationEntries:()=>[entry],
      showSheet(name){ this.sheet=name;this.featureSheetVisible=true; },
      hub:{
        snapshot:()=>state.snap,closeFilePreview(){},
        openFile:async(...args)=>opened.push(args),
        locateWorkspaceFile:(path,sid)=>new Promise(resolve=>{
          assert.equal(path,'dir/a#3.txt');assert.equal(sid,'1');resolvers.push(resolve);
        })
      }
    });
    return {state,opened,resolvers,click:state.deliverableLocateAction(entry,true)};
  }
  // A fast back/forward may not render the intermediate empty preview.
  assert.ok(source.includes("ForEach([this.fileOpenTicket.toString() + ':' + this.snap.filePreview.path]"));
  assert.ok(page.includes('loadPicture: this.loadPicture') && page.includes('onFileLink: this.onFileLink'));
  {
    const {state}=delivery();
    const doc={path:'docs/a.md',kind:'markdown'};
    const navigated=[];
    Object.assign(state,{activeHostId:'',composerHost:'',filesOwner:'A:1',filesGeneration:9,featureSheetVisible:true,
      sheet:'files',documentTrail:[],openFilesSheet(link,current){assert.ok(current());navigated.push([link.path,link.line]);}});
    state.snap.filePreview=doc;
    state.hub.readPreviewPicture=async(page,path)=>{assert.equal(doc,page);assert.equal(path,'a.png');return 'image';};
    const click=state.documentLinkHandler(doc),load=state.documentPictureLoader(doc);
    assert.equal(await load('../a.png'),undefined);
    const handle=await load('a.png');
    const pending=load('a.png');
    state.snap.filePreview={...doc};
    assert.equal(await pending,undefined);
    click({path:'next.txt',line:3});
    handle.open();
    assert.equal(navigated.length,0,'a new preview of the same path invalidates old callbacks');
    state.snap.filePreview=doc;
    click({path:'../outside',line:1});
    assert.equal(navigated.length,0);
    click({path:'next.txt',line:3});
    state.panelPage='fileTools';
    assert.equal(state.panelBackStep(),true);
    assert.equal(state.panelPage,'');
    assert.equal(state.sheetDismissHandled(),true);
    assert.equal(state.panelBackStep(),true);
    assert.equal(state.backToDocument(),false);
    handle.open();
    assert.deepEqual(navigated,[['next.txt',3],['docs/a.md',1],['a.png',0]]);
    state.snap.selectedSessionId='other';
    assert.equal(await load('a.png'),undefined);
    click({path:'next.txt',line:3});
    assert.equal(navigated.length,3);
  }
  // 文档链路返回与 Markdown 滚动位置恢复：跳转/返回/重试恢复、身份隔离与边界容错。
  {
    const flush = () => new Promise(setImmediate);
    const pageOf = (path, text, extra = {}) => ({
      path, name: path.slice(path.indexOf('/') + 1), kind: 'markdown', text, size: text.length + 16,
      note: '', truncated: false, ...extra
    });
    const A = pageOf('docs/a.md', '# A\n' + 'alpha line\n'.repeat(80));
    const B = pageOf('docs/b.md', '# B\n' + 'beta line\n'.repeat(80));
    const C = pageOf('docs/c.md', '# C\n' + 'gamma line\n'.repeat(80));
    function harness(page) {
      const ops = { closed: 0, located: [], opened: [], opens: [] };
      const state = Object.assign(new Actions(), {
        active: true, appForegroundActive: true, detailOpen: true, composerKey: 'A:1',
        connectGeneration: 9, activeHostId: '', composerHost: '', composerSession: '1',
        messageWorkspace: '/ws', filesOwner: 'A:1', filesGeneration: 9,
        sheet: 'files', featureSheetVisible: true, sheetDismissing: false,
        pendingSheetVisible: false, panelPage: '', attachBusy: false, fileOpenTicket: 1,
        documentTrail: [],
        showSheet(name) { this.sheet = name; this.featureSheetVisible = true; },
        snap: { selectedSessionId: '1', filePreview: page, fileLoading: false, fileError: '', fileFocusPath: '' }
      });
      state.hub = {
        snapshot: () => state.snap,
        closeFilePreview() {
          ops.closed++;
          state.snap = { ...state.snap, filePreview: undefined, fileLoading: false, fileError: '' };
        },
        locateWorkspaceFile: (path, sid) => {
          ops.located.push([path, sid]);
          return Promise.resolve(true).then((ok) => {
            state.snap = { ...state.snap, fileFocusPath: path };
            return ok;
          });
        },
        openFile: (path, name, line, paging) => {
          ops.opened.push([path, name, line, paging]);
          return new Promise((resolve) => ops.opens.push(resolve));
        },
        readPreviewPicture: async (_page, path) => path === 'docs/pic.png' ? 'uri' : ''
      };
      const finish = async (nextPage, options = {}) => {
        assert.ok(ops.opens.length > 0, 'openFile must have been requested');
        const resolve = ops.opens.shift();
        state.snap = { ...state.snap, filePreview: nextPage, fileLoading: false,
          fileError: options.error ?? '', fileFocusPath: nextPage && nextPage.path ? nextPage.path : state.snap.fileFocusPath };
        resolve();
        await flush();
      };
      return { state, ops, finish };
    }
    function bind(state, page, y) {
      let value = y, reads = 0;
      const binder = state.documentMarkdownBinder(state.fileOpenTicket, page);
      binder(() => { reads++; return value; });
      return { binder, set(next) { value = next; }, get reads() { return reads; } };
    }

    // 两级跳转返回：每次点击只读一次偏移，返回按层恢复且只消费一次；普通打开不继承。
    {
      const { state, ops, finish } = harness(A);
      const scrollA = bind(state, A, 512);
      assert.equal(state.documentMarkdownOffset(A), 512);
      assert.equal(scrollA.reads, 1);
      assert.equal(state.documentMarkdownStartY(state.fileOpenTicket, A), 0);
      assert.equal(scrollA.reads, 1, 'building markdownStartY must not read scroll offset');
      state.followDocumentLink(A, { path: 'docs/b.md', line: 1 });
      assert.equal(scrollA.reads, 2, 'link click reads the offset exactly once');
      await flush();
      assert.deepEqual(ops.located.at(-1), ['docs/b.md', '1']);
      assert.equal(state.documentMarkdownOffset(A), 0, 'old binder is cleared when opening next page');
      scrollA.binder(() => 999);
      assert.equal(state.documentMarkdownOffset(A), 0, 'stale reader cannot bind the new ticket');
      await finish(B);
      assert.equal(state.documentMarkdownStartY(state.fileOpenTicket, B), 0, 'forward target must not inherit scroll');
      const scrollB = bind(state, B, 300);
      state.followDocumentLink(B, { path: 'docs/c.md', line: 1 });
      assert.equal(scrollB.reads, 1);
      await flush();
      await finish(C);
      assert.equal(state.documentMarkdownStartY(state.fileOpenTicket, C), 0);
      assert.equal(state.backToDocument(), true);
      await flush();
      assert.deepEqual(ops.opened.at(-1), ['docs/b.md', 'b.md', 1, undefined]);
      await finish(B);
      assert.equal(state.documentMarkdownStartY(state.fileOpenTicket, B), 300);
      const restoredB = bind(state, B, 300);
      assert.equal(state.documentMarkdownStartY(state.fileOpenTicket, B), 0, 'restore position is consumed once');
      assert.equal(restoredB.reads, 0);
      assert.equal(state.backToDocument(), true);
      await flush();
      await finish(A);
      assert.equal(state.documentMarkdownStartY(state.fileOpenTicket, A), 512);
      const again = bind(state, A, 512);
      state.openFilesSheet({ path: 'docs/a.md', line: 1 });
      await flush();
      assert.equal(state.documentMarkdownOffset(A), 0);
      assert.equal(again.reads, 0);
      assert.equal(state.backToDocument(), false, 'ordinary open clears trail');
    }

    // 原文变化时不恢复偏移。
    {
      const { state, ops, finish } = harness(A);
      bind(state, A, 480);
      state.followDocumentLink(A, { path: 'docs/b.md', line: 1 });
      await flush();
      await finish(B);
      assert.equal(state.backToDocument(), true);
      await flush();
      const changed = pageOf('docs/a.md', '# A changed\n' + 'alpha line\n'.repeat(80));
      await finish(changed);
      assert.equal(state.documentMarkdownStartY(state.fileOpenTicket, changed), 0);
      assert.equal(state.documentMarkdownStartY(state.fileOpenTicket, A), 0, 'stale page object cannot restore');
      bind(state, changed, 500);
      assert.equal(state.documentMarkdownStartY(state.fileOpenTicket, changed), 0);
      assert.equal(ops.opened.at(-1)[0], 'docs/a.md');
    }

    // 重读失败保留返回上下文，显式重试成功后恢复偏移且只消费一次。
    {
      const { state, ops, finish } = harness(A);
      bind(state, A, 640);
      state.followDocumentLink(A, { path: 'docs/b.md', line: 1 });
      await flush();
      await finish(B);
      assert.equal(state.backToDocument(), true);
      await flush();
      const failed = pageOf('docs/a.md', '', { note: '读取失败' });
      await finish(failed, { error: '读取失败' });
      assert.equal(state.documentMarkdownStartY(state.fileOpenTicket, failed), 0);
      assert.equal(typeof state.retryFileOpen, 'function');
      state.retryFileOpen();
      await flush();
      assert.deepEqual(ops.located.at(-1), ['docs/a.md', '1']);
      await finish(A);
      assert.equal(state.documentMarkdownStartY(state.fileOpenTicket, A), 640);
      const restored = bind(state, A, 640);
      assert.equal(state.documentMarkdownStartY(state.fileOpenTicket, A), 0);
      assert.equal(restored.reads, 0);
    }

    // 越界路径链接与损坏的读回调均安全拒绝，坏绑定不覆盖有效绑定。
    {
      const { state, ops } = harness(A);
      const scrollA = bind(state, A, 123);
      for (const bad of ['../outside.md', '/etc/passwd', '/ws/../outside.md', '', 'docs/../a.md']) {
        state.followDocumentLink(A, { path: bad, line: 1 });
      }
      assert.equal(scrollA.reads, 0, 'rejected links must not read the offset');
      assert.equal(ops.located.length, 0);
      assert.equal(state.documentMarkdownStartY(1, undefined), 0);
      assert.equal(state.documentMarkdownOffset(undefined), 0);
      state.followDocumentLink(undefined, { path: 'docs/b.md', line: 1 });
      state.followDocumentLink(A, undefined);
      state.followDocumentLink(A, { path: 'docs/b.md', line: 'bad' });
      assert.equal(ops.located.length, 0);
      for (const bad of [() => NaN, () => Infinity, () => -5, () => '100', () => null, () => { throw new Error('gone'); }]) {
        const binder = state.documentMarkdownBinder(state.fileOpenTicket, A);
        binder(bad);
        assert.equal(state.documentMarkdownOffset(A), 0);
      }
      bind(state, A, 88);
      const nullBinder = state.documentMarkdownBinder(state.fileOpenTicket, A);
      nullBinder(null);
      nullBinder(undefined);
      assert.equal(state.documentMarkdownOffset(A), 88, 'invalid bind must not clobber valid reader');
    }

    // 会话/工作区/主机/浮层状态切换后过期记录不可返回，旧页绑定失效且新绑定覆盖旧回调。
    {
      for (const mutate of [
        (s) => { s.snap = { ...s.snap, selectedSessionId: '2' }; },
        (s) => { s.messageWorkspace = '/other'; },
        (s) => { s.filesOwner = 'A:2'; s.composerKey = 'A:2'; },
        (s) => { s.filesGeneration = 10; s.connectGeneration = 10; },
        (s) => { s.activeHostId = 'B'; s.composerHost = 'B'; },
        (s) => { s.featureSheetVisible = false; },
        (s) => { s.sheetDismissing = true; }
      ]) {
        const { state, ops, finish } = harness(A);
        bind(state, A, 700);
        state.followDocumentLink(A, { path: 'docs/b.md', line: 1 });
        await flush();
        await finish(B);
        const located = ops.located.length, opened = ops.opened.length;
        mutate(state);
        assert.equal(state.backToDocument(), false, String(mutate));
        assert.equal(ops.located.length, located);
        assert.equal(ops.opened.length, opened);
      }
      {
        const { state, finish } = harness(A);
        const oldScroll = bind(state, A, 111);
        state.openFilesSheet({ path: 'docs/b.md', line: 1 }, () => true);
        await flush();
        await finish(B);
        oldScroll.binder(() => 888);
        assert.equal(state.documentMarkdownOffset(B), 0);
        const newScroll = bind(state, B, 77);
        assert.equal(state.documentMarkdownOffset(B), 77);
        state.followDocumentLink(B, { path: 'docs/c.md', line: 1 });
        assert.equal(newScroll.reads, 2);
        await flush();
        await finish(C);
        assert.equal(state.backToDocument(), true);
        await flush();
        await finish(B);
        assert.equal(state.documentMarkdownStartY(state.fileOpenTicket, B), 77);
      }
      {
        const { state, finish } = harness(C);
        const first = bind(state, C, 33);
        const second = bind(state, C, 44);
        assert.equal(state.documentMarkdownOffset(C), 44);
        state.followDocumentLink(C, { path: 'docs/a.md', line: 1 });
        assert.equal(second.reads, 2);
        assert.equal(first.reads, 0);
        await flush();
        await finish(A);
        assert.equal(state.backToDocument(), true);
        await flush();
        await finish(C);
        assert.equal(state.documentMarkdownStartY(state.fileOpenTicket, C), 44);
      }
    }

    // 返回链路最多保留 12 层。
    {
      const pages = [];
      for (let i = 0; i < 15; i++) pages.push(pageOf('docs/p' + i + '.md', '# P' + i + '\n' + 'line\n'.repeat(80)));
      const { state, ops, finish } = harness(pages[0]);
      for (let i = 0; i < 14; i++) {
        state.followDocumentLink(pages[i], { path: pages[i + 1].path, line: 1 });
        await flush();
        await finish(pages[i + 1]);
      }
      const opened = ops.opened.length;
      for (let k = 0; k < 12; k++) {
        assert.equal(state.backToDocument(), true, 'layer ' + k);
        await flush();
        await finish(pages[13 - k]);
      }
      assert.equal(state.backToDocument(), false, '12 layers maximum');
      assert.equal(ops.opened.length, opened + 12);
    }

    assert.match(source, /MobileFileReader\(\{[\s\S]*?markdownStartY:\s*this\.documentMarkdownStartY\(this\.fileOpenTicket, this\.snap\.filePreview\)/);
    assert.match(source, /MobileFileReader\(\{[\s\S]*?bindMarkdownOffset:\s*this\.documentMarkdownBinder\(this\.fileOpenTicket, this\.snap\.filePreview\)/);
    assert.match(source, /resetSheetState\(\)[\s\S]*?this\.clearDocumentNavigation\(\);/);
  }
  const path=entry.deliverables[0].path;
  {
    const {state,resolvers}=delivery();
    const files=[path,'/ws/A b.txt','/ws/notes.md','/ws/other.csv'].map(path=>({path}));
    const message={id:'doc',deliverables:files};
    const copies=[], errors=[];
    Object.assign(state,{cachedEntries:[message],sessionInput:{text:'existing'},conversationEntries:()=>[message],
      userTextWritable:()=>true,editSessionInput(value){this.sessionInput.text=value;},syncEditor(){},
      getUIContext:()=>({copy:name=>copies.push(name),getPromptAction:()=>({showToast:e=>errors.push(e)})})});
    const act=state.deliverableFileAction(message);
    act(path,'copy');
    assert.deepEqual(copies,['dir/a#3.txt']);
    act('/ws/A b.txt','mention');
    assert.equal(state.sessionInput.text,'existing @"A b.txt" ');
    act(path,'all'); act(path,'all');
    const expected='existing @"A b.txt" @dir/a#3.txt @notes.md @other.csv ';
    assert.equal(state.sessionInput.text,expected);
    assert.equal(state.sessionInput.caret,expected.length);
    files.push({path:'/ws/../bad.txt'});
    act(path,'all');
    assert.equal(errors.length,1);
    assert.equal(state.sessionInput.text,expected);
    state.userTextWritable=()=>false;
    act(path,'mention');
    assert.equal(state.sessionInput.text,expected);
    assert.equal(resolvers.length,0);
    state.cachedEntries=[];
    act(path,'copy'); act(path,'save');
    assert.equal(copies.length,1);
    assert.equal(resolvers.length,0);
  }
  for (const kind of ['save','share']) for (const race of ['ok','session','removed','closed','path','ticket']) {
    const {state,resolvers}=delivery();
    const saved=[];
    Object.assign(state,{cachedEntries:[entry],flushSnapshotNow(){},saveWorkspaceOriginal:async(current,share)=>saved.push(share)});
    state.hub.openFile=async(p,name)=>{
      state.snap.filePreview={path:p,name};
      if(race==='session')state.composerKey='wrong';
      if(race==='removed')state.cachedEntries=[];
      if(race==='closed')state.sheet='';
      if(race==='ticket')state.fileOpenTicket++;
      if(race==='path')state.snap.filePreview.path='mismatch';
    };
    const action=state.deliverableFileAction(entry);
    action(path,kind);
    assert.equal(resolvers.length,1,kind+' must validate the workspace file before opening');
    resolvers[0](true);
    await new Promise(setImmediate);
    assert.deepEqual(saved,race==='ok'?[kind==='share']:[],kind+' '+race);
  }
  {
    const {state,click,resolvers,opened} = delivery();
    for(const outside of ['/ws/other.txt','/ws/../a','https://example.org','file:///tmp/a']) click(outside);
    assert.equal(resolvers.length,0);
    click(path);
    click(path);
    assert.equal(resolvers.length,1);
    assert.deepEqual(opened,[]);
    resolvers[0](true); await Promise.resolve();
    assert.deepEqual(opened,[['dir/a#3.txt','a#3.txt',1]]);
    state.featureSheetVisible=false;
    state.deliverableLocateAction(entry)(path);
    resolvers[1](true); await Promise.resolve();
    assert.equal(opened.length,1,'locate does not preview');
  }
  for(const mutate of [
    s=>s.sheetDismissing=true, s=>s.featureSheetVisible=false, s=>s.appForegroundActive=false,
    s=>s.activeHostId='B', s=>s.connectGeneration++, s=>s.composerSession='2', s=>s.messageWorkspace='/other',
    s=>s.snap.fileFocusPath='other', s=>s.snap.fileError='failed', s=>s.snap.fileLoading=true,
    s=>s.conversationEntries=()=>[],s=>s.snap.filePreview={path:'other'},s=>s.fileOpenTicket++
  ]) {
    const {state,click,resolvers,opened}=delivery();
    click(path); mutate(state); resolvers[0](true); await Promise.resolve();
    assert.equal(opened.length,0,String(mutate));
  }
  {
    const {state,click,resolvers,opened}=delivery();
    click(path);state.featureSheetVisible=false;click(path);
    resolvers[0](true);await Promise.resolve();assert.equal(opened.length,0);
    resolvers[1](false);await Promise.resolve();assert.equal(opened.length,0);
  }
  {
    const {state,click,resolvers,opened}=delivery();
    click(path);
    state.snap.fileError = 'missing';
    resolvers[0](false);
    await Promise.resolve();
    const retry = state.retryFileOpen;
    assert.equal(state.retryFileName,'a#3.txt');
    retry(); retry();
    assert.equal(resolvers.length,2,'stale retry cannot reopen');
    state.snap.fileError='';
    resolvers[1](true);
    await new Promise(setImmediate);
    assert.deepEqual(opened,[['dir/a#3.txt','a#3.txt',1]]);
    assert.equal(state.retryFileOpen,undefined);
  }
  async function replayFail(previewOnly = false) {
    const {state,resolvers,opened}=delivery();
    const opens=[], saved=[], flushed=[];
    Object.assign(state,{cachedEntries:[entry],pendingSheetVisible:false,
      flushSnapshotNow(){flushed.push(1);},
      saveWorkspaceOriginal:async()=>{saved.push(1);}});
    state.hub.closeFilePreview=()=>{
      state.snap.fileError='';state.snap.filePreview=undefined;state.snap.fileLoading=false;
    };
    state.hub.openFile=(p,name,line)=>{
      assert.deepEqual([p,name,line],['dir/a#3.txt','a#3.txt',1]);
      opened.push([p,name,line]);
      return new Promise(resolve=>opens.push(resolve));
    };
    const h={state,resolvers,opened,opens,saved,flushed};
    if(previewOnly)state.deliverableLocateAction(entry,true)(path);
    else state.deliverableFileAction(entry)(path,'save');
    assert.equal(resolvers.length,1,'first open locates before preview');
    resolvers[0](true);
    await new Promise(setImmediate);
    assert.equal(opens.length,1,'first open reads after locate');
    state.snap.fileError='missing';
    state.snap.filePreview={path:'dir/a#3.txt',name:'a#3.txt',note:'missing'};
    opens[0]();
    await new Promise(setImmediate);
    assert.equal(saved.length,0,'failed first open must not save');
    assert.equal(typeof state.retryFileOpen,'function');
    assert.equal(state.retryFileName,'a#3.txt');
    return h;
  }
  {
    const h=await replayFail();
    const retry=h.state.retryFileOpen;
    retry(); retry();
    assert.equal(h.resolvers.length,2,'retry reopens exactly once');
    h.resolvers[1](true);
    await new Promise(setImmediate);
    assert.equal(h.opens.length,2,'retry reads once');
    h.state.snap.fileError='';
    h.state.snap.filePreview={path:'dir/a#3.txt',name:'a#3.txt',note:''};
    h.opens[1]();
    await new Promise(setImmediate);
    assert.equal(h.saved.length,1,'retry success saves original exactly once');
    assert.equal(h.flushed.length,1,'save intent flushes snapshot once');
    assert.equal(h.state.retryFileOpen,undefined);
    retry();
    await new Promise(setImmediate);
    assert.equal(h.resolvers.length,2,'stale retry cannot reopen after success');
    assert.equal(h.opens.length,2);
    assert.equal(h.saved.length,1,'stale retry cannot save again');
  }
  {
    const h=await replayFail(true);
    const retry=h.state.retryFileOpen;
    retry(); retry();
    assert.equal(h.resolvers.length,2,'plain preview retry reopens once');
    h.resolvers[1](true);
    await new Promise(setImmediate);
    assert.equal(h.opens.length,2);
    h.state.snap.fileError='';
    h.state.snap.filePreview={path:'dir/a#3.txt',name:'a#3.txt',note:''};
    h.opens[1]();
    await new Promise(setImmediate);
    assert.equal(h.saved.length,0,'plain preview retry must not save');
    assert.equal(h.flushed.length,0,'plain preview retry must not flush for save');
    assert.equal(h.state.retryFileOpen,undefined);
  }
  for(const [label,mutate] of [
    ['switch session', h=>{h.state.composerKey='A:2';h.state.composerSession='2';h.state.snap.selectedSessionId='2';}],
    ['close sheet', h=>{h.state.sheet='';h.state.featureSheetVisible=false;h.state.sheetDismissing=true;
      h.state.fileOpenTicket++;h.state.retryFileOpen=undefined;h.state.retryFileName='';}],
    ['sheet hidden', h=>{h.state.featureSheetVisible=false;}],
    ['sheet dismissing', h=>{h.state.sheetDismissing=true;}],
    ['background', h=>{h.state.appForegroundActive=false;}],
    ['pending sheet', h=>{h.state.pendingSheetVisible=true;}],
    ['stale ticket', h=>{h.state.fileOpenTicket++;}],
    ['removed deliverable', h=>{h.state.cachedEntries=[];}],
  ]) {
    const h=await replayFail();
    const retry=h.state.retryFileOpen;
    mutate(h);
    retry();
    await new Promise(setImmediate);
    assert.equal(h.resolvers.length,1,label+' retry must not reopen');
    assert.equal(h.opens.length,1,label+' retry must not read');
    assert.equal(h.saved.length,0,label+' retry must not save');
  }
  for(const [label,mutate] of [
    ['switch session', h=>{h.state.composerKey='A:2';h.state.composerSession='2';h.state.snap.selectedSessionId='2';}],
    ['close sheet', h=>{h.state.sheet='';h.state.featureSheetVisible=false;h.state.sheetDismissing=true;}],
    ['background', h=>{h.state.appForegroundActive=false;}],
    ['pending sheet', h=>{h.state.pendingSheetVisible=true;}],
  ]) {
    const h=await replayFail();
    const retry=h.state.retryFileOpen;
    retry();
    assert.equal(h.resolvers.length,2);
    h.resolvers[1](true);
    await new Promise(setImmediate);
    assert.equal(h.opens.length,2);
    mutate(h);
    h.state.snap.fileError='';
    h.state.snap.filePreview={path:'dir/a#3.txt',name:'a#3.txt',note:''};
    h.opens[1]();
    await new Promise(setImmediate);
    assert.equal(h.saved.length,0,label+' stale retry completion must not save');
    assert.equal(h.flushed.length,0,label+' stale retry must not flush for save');
  }
  const list = [];
  flattenVisible([{name:'dir',path:'dir',kind:'directory', loaded:true, children:[
    {name:'A b.md',path:'dir/A b.md',kind:'file',children:[]}
  ]},{name:'隐藏',path:'隐藏',kind:'directory',loaded:false,children:[{path:'不可见'}]}],0,list);
  assert.deepEqual(list.map(r=>r.depth),[0,1,0]);
  assert.equal(visibleFiles(list,'DIR/A B')[0].node.path,'dir/A b.md');
  assert.deepEqual([...fileLines('one  \r\n\r\nfour\n')], ['one  ','','four']);
  assert.equal(fileLines('').length,0);
  assert.equal(tokenLabel(1012345),'1,012,345');
  assert.equal(cacheRate({totalTokens:46617,outputTokens:608,cacheReadTokens:46006}),'>99.9%');
  assert.equal(cacheRate({totalTokens:16,outputTokens:12,cacheReadTokens:3}),'75.0%');
  assert.equal(cacheRate({totalTokens:16,outputTokens:12}),'');
  const log = [];
  const ui = Object.assign(new Actions(), {
    active:true,detailOpen:true,composerKey:'A:1',connectGeneration:9,activeHostId:'A',composerHost:'A',
    composerSession:'1',messageWorkspace:'/home/test',showSheet:name=>{ui.sheet=name;},
    snap:{selectedSessionId:'1',fileFocusPath:'test.txt',historyHasMore:true,attachments:[],queued:[],retryFailureSeq:0},
    hub:{
      snapshot:()=>ui.snap,closeFilePreview() {},openFile:async(...args)=>log.push(args),
      locateWorkspaceFile:async(path,sid)=>log.push(['locate',path,sid]),
      loadOlderHistory:async()=>log.push(['older']),
      retryGeneration:async(...args)=>{ log.push(['retry',...args]); return true; }
    },
    sessionInput:{text:''},pendingForSelected:()=>[],dictationActive:()=>false,chosenCommands:new WeakMap(),
    flushSnapshotNow(){}, olderTicket:0, olderRequestKey:'', detailFirstVisible:0, detailAtBottom:false
  });
  const open=ui.fileLinkAction(), link={path:'test.txt',line:25};
  ui.connectGeneration++;
  open(link);
  assert.equal(log.length,0);
  const next=ui.fileLinkAction();
  ui.messageWorkspace='/home/other';
  next(link);
  assert.equal(log.length,0);
  ui.messageWorkspace='/home/test';
  ui.fileLinkAction()(link);
  assert.deepEqual(log.splice(0), [['locate','test.txt','1']]);
  ui.tapFileNode({path:'test.txt',name:'test.txt',kind:'file'});
  assert.deepEqual(log.splice(0), [['test.txt','test.txt',25]]);
  ui.snap.filePreview={path:'test.txt',name:'test.txt',nextLine:137,previousLine:1};
  {
    const snap = {...ui.snap};
    let finish;
    const events = [];
    const viewer = Object.assign(Object.create(Object.getPrototypeOf(ui)), ui, {
      snap, featureSheetVisible:true, appForegroundActive:true, fileOpenTicket:81,
      hub:{snapshot:()=>snap,reloadFilePreview:page=>new Promise(resolve=>{events.push(page);finish=resolve;})},
      flushSnapshotNow:()=>events.push('render')
    });
    const reload = viewer.documentReloadAction(81);
    for (const flag of ['sheetDismissing','pendingSheetVisible','sending','attachBusy']) {
      viewer[flag]=true;reload();viewer[flag]=false;
    }
    snap.fileLoading=true;reload();snap.fileLoading=false;
    viewer.activeHostId='B';reload();viewer.activeHostId='A';
    viewer.documentReloadAction(80)();
    assert.deepEqual(events,[]);
    const original=snap.filePreview;
    original.startLine=121;
    reload({index:128,wrap:false,textX:60});
    assert.deepEqual(events,[original]);
    snap.filePreview={...snap.filePreview,size:48};
    finish();await new Promise(setImmediate);
    assert.equal(viewer.fileOpenTicket,82);
    assert.equal(viewer.fileAnchorTicket,82);
    assert.equal(viewer.fileAnchor.index,128);
    assert.equal(viewer.fileAnchor.textX,60);
    reload();
    assert.deepEqual(events,[original,'render']);
    viewer.documentReloadAction(82)();
    viewer.fileOpenTicket++;
    snap.filePreview={...snap.filePreview,size:77};
    finish();await new Promise(setImmediate);
    assert.equal(viewer.fileOpenTicket,83);
    assert.equal(events.length,3);
    viewer.documentReloadAction(83)({index:127,wrap:false});
    snap.filePreview={...snap.filePreview,startLine:1};
    finish();await new Promise(setImmediate);
    assert.equal(viewer.fileAnchor.index,1);
    assert.equal(viewer.fileAnchor.wrap,false);
    assert.equal(viewer.fileAnchor.textX,undefined);
    viewer.documentReloadAction(84)({index:5,wrap:false});
    snap.filePreview={...snap.filePreview,note:'read failed'};
    finish();await new Promise(setImmediate);
    assert.equal(viewer.fileAnchor,undefined);
  }
  ui.pageFile(12);
  ui.pageFile(137);
  assert.deepEqual(log.splice(0), [['test.txt','test.txt',137,true]]);
  ui.activeHostId='B';
  ui.pageFile(1);
  assert.equal(log.length,0);
  ui.activeHostId='A';ui.sheet='';
  ui.detailAtBottom=true;
  await ui.requestOlder(false);
  ui.detailAtBottom=false;ui.snap.olderFailed=true;
  await ui.requestOlder(false);
  assert.equal(log.length,0);
  await ui.requestOlder(true);
  assert.deepEqual(log.splice(0),[['older']]);
  ui.sessionInput.text='do not submit';
  await ui.retryFailure('1',0,10);
  assert.equal(ui.sessionInput.text,'do not submit');
  ui.sessionInput.text='';
  await ui.retryFailure('1',0,9);
  await ui.retryFailure('1',1,10);
  ui.snap.attachments=[{receiptId:'private'}];
  await ui.retryFailure('1',0,10);
  assert.equal(log.length,0);
  ui.snap.attachments=[];
  await ui.retryFailure('1',0,10);
  assert.deepEqual(log.splice(0),[['retry','1',0,true]]);
  const old=[{key:'A',entry:{id:'a',parts:[]}},{key:'B',entry:{id:'b',parts:[]}}];
  const prefix={key:'P',entry:{id:'p',parts:[]}};
  ui.conversationRowSource={getData:i=>old[i]};
  ui.conversationTopExtension=()=>100;
  ui.detailScroller={getItemRect:i=>({y:i?232:90,height:132}),scrollBy:(x,y)=>log.push([x,y])};
  ui.getUIContext=()=>({postFrameCallback(){}});
  ui.preserveOlderAnchor([prefix,...old],2);
  assert.equal(frames.length,0,'pure prepend uses native anchoring');
  const merged=[prefix,{key:'C',entry:{id:'c',parts:[]}},old[1]];
  ui.preserveOlderAnchor(merged,2);
  ui.conversationRowSource={getData:i=>merged[i]};
  ui.detailScroller.getItemRect=()=>({y:282,height:132});
  frames.shift()();
  assert.deepEqual(log.splice(0),[[0,50]]);
  const part={kind:'text',id:'text:ev-58'};
  const partial = [{key:'first',entry:{id:'ev-58',parts:[part]}}];
  const restored = [prefix,{key:'whole',entry:{id:'ev-12',parts:[{id:'tool:ev-12'},part]}}];
  ui.conversationRowSource={getData:i=>partial[i]};
  ui.detailScroller.getItemRect=()=>({y:168,height:890});
  ui.preserveOlderAnchor(restored,1);
  ui.conversationRowSource={getData:i=>restored[i]};
  ui.detailScroller.getItemRect=()=>({y:676,height:982});
  frames.shift()();
  assert.deepEqual(log.splice(0),[[0,600]],'正文前的工具卡高度也要计入');

  assert.match(source,/if \(this\.historyGesture && this\.historyReachedStart && this\.snap\.historyHasMore\)/);
  assert.match(source,/onFileLink: this\.fileLinkAction\(\)/);
  assert.match(source,/this\.hub\.attachWorkspaceFile\(page\.path, page\.name, page\.size, workspaceImageThumbnail\)/);
  assert.match(page, /PageAction\(label: Resource,[\s\S]*?\.focusOnTouch\(false\)\s*\.onClick\(action\)/);
  assert.match(page,/LazyForEach\(this\.rows,/);
}

function checkStaticHtml(reader, source, image = read('MobileHtmlImage')) {
  assert.doesNotMatch(reader,/this\.ReaderAction\(this\.markdown \?/);
  assert.ok(reader.includes("this.ReaderAction($r('app.string.mobile_files_markdown')"));
  const { staticHtmlDocument: doc, inlineImagePixels } = compileStaticHtml(source, image);
  const body = doc('<!doctype html><title>PrivateTitle</title><style>.card{color:#123}</style>' +
    '<div class="card" style="padding:12px" onclick="bad()">A &amp; B</div>' +
    '<table><tr><td colspan="2">合计</td></tr></table><script>bad()</script>' +
    '<a href="https://example.invalid">text</a><form><input value="hidden"></form>' +
    '<iframe src="file:///sample">frame</iframe><svg>graphic</svg>' +
    '<img src="https://example.invalid/image"><meta http-equiv="refresh" content="0;url=outside">' +
    '<style>@import "outside";</style><b style="background:url(outside)">ok</b>');
  assert.ok(body.includes('default-src \'none\'') && body.indexOf('Content-Security-Policy') < body.indexOf('<style>'));
  assert.ok(body.includes('.card{color:#123}') && body.includes('<div class="card" style="padding:12px">A &amp; B</div>'));
  assert.ok(body.includes('<td colspan="2">合计</td>'));
  assert.doesNotMatch(body,/PrivateTitle|bad\(\)|outside|hidden|example\.invalid|file:|<(?:script|form|iframe|svg|img|input)|href=|refresh/i);
  const sheet = css => doc('<style>' + css + '</style><p>sample</p>');
  const responsive = '.intro{color:red} @media (max-width:480px){.intro{color:blue}}';
  assert.ok(sheet(responsive).includes(responsive));
  const dark = '@media (prefers-color-scheme: dark){.intro{color:white}}';
  assert.ok(sheet(dark).includes(dark));
  for (const bad of ['@import "external";', '@font-face{font-family:foo;src:local(external)}',
    '@media (max-width:480px){a{background:url(external)}}',
    '@media (max-width:480px){@import "external";}',
    '@media (max-width:480px){a{background:image-set("external" 1x)}}']) {
    assert.ok(!sheet(bad).includes('external'));
  }
  assert.equal(doc('<script>blank()</script>'), '');
  assert.equal(doc('x'.repeat(48001)), '');
  assert.equal(doc('<p>hi</p><script>incomplete'), '');
  for (const guard of ['incognitoMode: true', '.javaScriptAccess(false)', '.blockNetwork(true)',
    '.fileAccess(false)', '.domStorageAccess(false)', '.databaseAccess(false)', '.geolocationAccess(false)',
    '.multiWindowAccess(false)', ".imageAccess(this.documentText.includes('<img src=\"data:image/'))",
    ".onlineImageAccess(this.documentText.includes('<img src=\"data:image/'))", '.mixedMode(MixedMode.None)', '.onShowFileSelector((): boolean => true)',
    "return !request.getRequestUrl().startsWith('data:text/html')",
    'this.controller.loadData(encodeURIComponent(this.documentText),', '!this.page.truncated', 'staticHtmlDocument(this.page.text)',
    'this.markdown && this.htmlBody', 'this.htmlRevision++']) {
    assert.ok(reader.includes(guard), guard);
  }
  assert.ok(inlineImagePixels('image/png', PNG_1X1) > 0, 'small PNG');
  assert.ok(inlineImagePixels('image/jpeg', JPEG_1X1) > 0, 'small JPEG');
  const pngPage = doc(`<p>png</p><img src="data:image/PNG;base64,${PNG_1X1}" alt="p" width="32" class="pic">`);
  assert.ok(pngPage.includes(`<img src="data:image/png;base64,${PNG_1X1}" alt="p" class="pic" width="32">`));
  assert.ok(pngPage.includes("default-src 'none'; img-src data:;"));
  const jpegPage = doc(`<p>jpg</p><img src="data:image/jpeg;base64,${JPEG_1X1}" alt="j">`);
  assert.ok(jpegPage.includes(`<img src="data:image/jpeg;base64,${JPEG_1X1}" alt="j">`));
  assert.ok(jpegPage.includes('img-src data:'));
  // Wrong MIME, truncated data, per-image pixel/side caps and base64 length cap.
  assert.equal(inlineImagePixels('image/gif', PNG_1X1), 0);
  assert.equal(inlineImagePixels('image/svg+xml', PNG_1X1), 0);
  assert.equal(inlineImagePixels('image/png', JPEG_1X1), 0);
  assert.equal(inlineImagePixels('image/jpeg', PNG_1X1), 0);
  assert.equal(inlineImagePixels('image/png', PNG_1X1.slice(0, -4)), 0);
  assert.equal(inlineImagePixels('image/png', PNG_1X1.slice(0, -1)), 0);
  assert.equal(inlineImagePixels('image/jpeg', JPEG_1X1.slice(0, -4)), 0);
  assert.equal(inlineImagePixels('image/png', pngBase64(2000, 2000)), 4000000);
  assert.equal(inlineImagePixels('image/png', pngBase64(2001, 2000)), 0);
  assert.equal(inlineImagePixels('image/png', pngBase64(4097, 1)), 0);
  assert.equal(inlineImagePixels('image/png', pngBase64(0, 1)), 0);
  const oversized = pngBase64(1, 1, 36000);
  assert.ok(oversized.length > 48000);
  assert.equal(inlineImagePixels('image/png', oversized), 0);
  const svgBase64 = Buffer.from('<svg onload="alert(1)"></svg>').toString('base64');
  const rejectedSources = [
    `data:image/gif;base64,${PNG_1X1}`,
    `data:image/svg+xml;base64,${svgBase64}`,
    `data:text/html;base64,${Buffer.from('<script>bad()</script>').toString('base64')}`,
    `data:image/webp;base64,${PNG_1X1}`,
    `data:image/png;base64,${JPEG_1X1}`,
    `data:image/jpeg;base64,${PNG_1X1}`,
    `data:image/png;base64,${PNG_1X1.slice(0, -4)}`,
    'https://example.invalid/p.png', 'file:///tmp/p.png', '/relative/p.png', 'javascript:alert(1)'
  ];
  for (const src of rejectedSources) {
    const output = doc(`<p>bad</p><img src="${src}" alt="fallback">`);
    assert.ok(output.includes('fallback'), src);
    assert.doesNotMatch(output, /<img|img-src|svg|script|example\.invalid|file:|\/relative\/|javascript:/i, src);
  }
  // Non-standard base64: bad padding bits, whitespace, URL-safe alphabet, missing padding, empty.
  const badPadPng = badPadding(PNG_1X1);
  const badPadJpeg = badPadding(JPEG_1X1);
  assert.notEqual(badPadPng, PNG_1X1);
  assert.notEqual(badPadJpeg, JPEG_1X1);
  assert.equal(inlineImagePixels('image/png', badPadPng), 0);
  assert.equal(inlineImagePixels('image/jpeg', badPadJpeg), 0);
  for (const value of [badPadPng, badPadJpeg, PNG_1X1.slice(0, 4) + ' ' + PNG_1X1.slice(4),
    PNG_1X1.slice(0, 4) + '\n' + PNG_1X1.slice(4), '-' + PNG_1X1.slice(1), '_' + PNG_1X1.slice(1),
    PNG_1X1.replace(/=+$/, ''), '']) {
    assert.equal(inlineImagePixels('image/png', value), 0, value);
  }
  const badPadDoc = doc(`<p>b64</p><img src="data:image/png;base64,${badPadPng}" alt="badpad">`);
  assert.ok(badPadDoc.includes('badpad') && !badPadDoc.includes('<img'));
  const spacedDoc = doc(`<p>b64</p><img src="data:image/png;base64,${PNG_1X1.slice(0, 4)} ${PNG_1X1.slice(4)}" alt="spaced">`);
  assert.ok(spacedDoc.includes('spaced') && !spacedDoc.includes('<img'));
  // Event handlers and embedded layout styles are stripped.
  const events = doc(`<p>x</p><div onmouseover="evil">t</div>` +
    `<img src="data:image/png;base64,${PNG_1X1}" alt="e" onerror="alert(1)" onload="evil" onclick="bad()" style="background:url(outside)" srcset="https://example.invalid/x.png">`);
  assert.ok(events.includes('<div>t</div>'));
  assert.ok(events.includes(`<img src="data:image/png;base64,${PNG_1X1}" alt="e">`));
  assert.doesNotMatch(events, /onerror|onload|onclick|onmouseover|style=|srcset|alert|evil|outside|example\.invalid/i);
  // External/file images, SVG, stylesheet links and CSS URLs are rejected.
  const links = doc(`<p>links</p><style>@import url("https://example.invalid/a.css");</style>` +
    `<style>.x{background:url(https://example.invalid/b.png)}</style>` +
    `<style>.ok{color:#123}</style>` +
    `<link rel="stylesheet" href="https://example.invalid/c.css">` +
    `<link rel="stylesheet" href="file:///tmp/d.css">` +
    `<img src="https://example.invalid/p.png"><img src="file:///tmp/p.png">` +
    `<img src="data:image/svg+xml;base64,${svgBase64}">` +
    `<a href="https://example.invalid">link text</a>`);
  assert.ok(links.includes('link text'));
  assert.ok(links.includes('.ok{color:#123}'));
  assert.doesNotMatch(links, /@import|url\(|<link|<img|<svg|<a |href=|https?:|file:|\/tmp\//i);
  // At most 8 images and 8,000,000 cumulative pixels (each image capped at 4,000,000).
  const nine = Array.from({ length: 9 }, (_, i) => `<img src="data:image/png;base64,${PNG_1X1}" alt="n${i}">`).join('');
  const nineDoc = doc(`<p>many</p>${nine}`);
  assert.equal((nineDoc.match(/<img /g) || []).length, 8);
  assert.ok(nineDoc.includes('alt="n0"') && nineDoc.includes('alt="n7"'));
  assert.ok(!nineDoc.includes('alt="n8"') && nineDoc.includes('n8'));
  assert.ok(nineDoc.includes('img-src data:'));
  const twoMPng = pngBase64(2000, 2000);
  const budgetDoc = doc(`<p>budget</p><img src="data:image/png;base64,${twoMPng}" alt="b1">` +
    `<img src="data:image/png;base64,${twoMPng}" alt="b2"><img src="data:image/png;base64,${twoMPng}" alt="b3">`);
  assert.equal((budgetDoc.match(/<img /g) || []).length, 2);
  assert.ok(budgetDoc.includes('alt="b1"') && budgetDoc.includes('alt="b2"'));
  assert.ok(!budgetDoc.includes('alt="b3"') && budgetDoc.includes('b3'));
  // Alt text is escaped, bounded to 256 code units and escaped when an image is dropped.
  const altDoc = doc(`<p>esc</p><img src="data:image/png;base64,${PNG_1X1}" alt='a<b>&"c'>`);
  assert.ok(altDoc.includes('alt="a&lt;b&gt;&amp;&quot;c"'));
  assert.doesNotMatch(altDoc, /alt="a<b>/);
  const longAlt = 'y'.repeat(300);
  const longDoc = doc(`<p>long</p><img src="data:image/png;base64,${PNG_1X1}" alt="${longAlt}">`);
  assert.ok(longDoc.includes(`alt="${'y'.repeat(256)}"`));
  assert.ok(!longDoc.includes(`alt="${longAlt}"`));
  const rejectedAlt = doc('<p>r</p><img src="https://example.invalid/x" alt="<script>x</script>">');
  assert.ok(rejectedAlt.includes('&lt;script&gt;x&lt;/script&gt;'));
  assert.doesNotMatch(rejectedAlt, /<script|<\/script/i);
}
const html = read('MobileStaticHtml');
checkStaticHtml(page,html);
async function checkCopyHits(source) {
  const copied=[], errors=[];
  const code=[
    read('MobileTextSearch').replace(/^import .*$/gm,'').replaceAll('@Concurrent','').replaceAll('export ',''),
    'class View {',...['copyMatchedRows','searchAcrossPages','cancelFind'].map(n=>block(source,n)),'} View'
  ].join('\n');
  const View=runInNewContext(stripTypeScriptTypes(code),{
    copyMobileText:(_ctx,value)=>copied.push(value),$r:key=>key
  });
  const page={path:'qa.txt'};
  const ui=Object.assign(new View(),{
    live:true,finding:true,findTimer:-1,findEpoch:1,copyTicket:0,findTerm:'a',page,lines:['a  a','b','  A'],
    matches:[{row:0,start:0,end:1},{row:0,start:3,end:4},{row:2,start:2,end:3}],
    getUIContext:()=>({getPromptAction:()=>({showToast:e=>errors.push(e)})}),
    cancelAll:()=>{},fullSearchAvailable:false,fullSearch:false
  });
  await ui.copyMatchedRows();
  assert.deepEqual(copied,['a  a\n  A']);
  ui.fullSearchAvailable=ui.fullSearch=true;
  let attempts=0;
  for(const change of [()=>ui.cancelFind(),()=>{ui.live=false;},()=>{ui.findTerm='b';},()=>{ui.page={path:'other'};},
    ()=>{ui.matches=ui.matches.slice();}]){
    Object.assign(ui,{live:true,copyingMatches:false,findTerm:'a',page});
    const gate=Promise.withResolvers();
    ui.readMatchLines=()=>{attempts++;return gate.promise;};
    const before=attempts;
    const task=ui.copyMatchedRows();
    await ui.copyMatchedRows();
    assert.equal(attempts,before+1);
    change();gate.resolve('stale');await task;
    assert.equal(copied.length,1,'stale worker result must not reach clipboard');
  }
  ui.readMatchLines=async()=> 'page one\npage three';
  await ui.copyMatchedRows();
  assert.deepEqual(copied,['a  a\n  A','page one\npage three']);
  ui.readMatchLines=async()=> '';
  await ui.copyMatchedRows();
  assert.equal(errors.length,1);
  assert.equal(copied.length,2);
}
await checkCopyHits(page);
async function checkQuoteMatches(source) {
  let clipboard=0, quoted=[];
  const code=[
    read('MobileTextSearch').replace(/^import .*$/gm,'').replaceAll('@Concurrent','').replaceAll('export ',''),
    'class View {',...['quoteMatchedRows'].map(n=>block(source,n)),'} View'
  ].join('\n');
  const View=runInNewContext(stripTypeScriptTypes(code),{
    copyMobileText:()=>{clipboard++;},$r:key=>key
  });
  const page={path:'qa.txt'};
  const onQuoteMatches=(p,text)=>quoted.push({p,text});
  const ui=Object.assign(new View(),{
    terminalSearch:true,onQuoteMatches,live:true,finding:true,searching:false,copyingMatches:false,
    findTimer:-1,loading:false,toolsOpen:false,findPath:page.path,page,
    lines:['a  a','b','  A'],matches:[{row:0,start:0,end:1},{row:0,start:3,end:4},{row:2,start:2,end:3}]
  });
  ui.quoteMatchedRows();
  assert.equal(quoted.length,1,'normal quote');
  assert.equal(quoted[0].p,page);
  assert.equal(quoted[0].text,'a  a\n  A','matchingLines dedupe rows');
  assert.equal(clipboard,0,'quote must not touch clipboard');
  for(const [patch,label] of [
    [{terminalSearch:false},'terminalSearch false'],
    [{onQuoteMatches:undefined},'no callback'],
    [{live:false},'stale live'],
    [{finding:false},'not finding'],
    [{searching:true},'searching'],
    [{copyingMatches:true},'copying'],
    [{findTimer:0},'timer pending'],
    [{matches:[]},'no matches'],
    [{loading:true},'loading'],
    [{toolsOpen:true},'tools open'],
    [{findPath:'other.txt'},'stale page'],
    [{matches:[{row:9,start:0,end:1}]},'no result']
  ]) {
    const before=quoted.length;
    Object.assign(ui,{terminalSearch:true,onQuoteMatches,live:true,finding:true,searching:false,copyingMatches:false,
      findTimer:-1,loading:false,toolsOpen:false,findPath:page.path,page,
      matches:[{row:0,start:0,end:1},{row:0,start:3,end:4},{row:2,start:2,end:3}]},patch);
    ui.quoteMatchedRows();
    assert.equal(quoted.length,before,label+' must reject');
  }
  assert.equal(clipboard,0);
  assert.match(source,/onQuoteMatches\?:\s*\(page: FilePreview, text: string\) => void;/);
  assert.match(source,/this\.terminalSearch && this\.onQuoteMatches[\s\S]*?chat_quote[\s\S]*?quoteMatchedRows\(\)[\s\S]*?mobile_copy_hits/);
  assert.doesNotMatch(block(source,'quoteMatchedRows'),/await|copyMobileText|taskpool|setTimeout/);
}
await checkQuoteMatches(page);
await checkFind(page);
function checkRefreshPosition(table, office) {
  const models = read('MobileModels');
  const helpers = models.slice(models.indexOf('export function readAnchorInset')).replaceAll('export ', '');
  const {readAnchorInset, applyAnchorInset} = runInNewContext(stripTypeScriptTypes(helpers + '\n({readAnchorInset,applyAnchorInset})'));
  const deltas = [];
  const list = {getItemRect: () => ({y:-30,height:44}),scrollBy: (x,y) => deltas.push(y)};
  assert.equal(readAnchorInset(list,0),30);
  applyAnchorInset(list,0,30);
  list.getItemRect = () => ({y:0,height:44});
  applyAnchorInset(list,0,30);
  applyAnchorInset(list,0,80);
  assert.deepEqual(deltas,[30,43]);
  const load = source => {
    assert.ok(source.includes('initialIndex: this.initialRow'));
    assert.ok(source.includes('this.bindAnchor?.((): MobileReadAnchor | undefined => this.captureAnchor())'));
    const methods = ['captureAnchor','restoreAnchor'].map(name => block(source, name));
    return runInNewContext(stripTypeScriptTypes(['class Reader {', ...methods, '}', 'Reader'].join('\n')), {readAnchorInset});
  };
  const Table = load(table);
  const first = Object.assign(new Table(), {alive:true,phase:'ready',topIndex:33,first:9,
    sheets:[{name:'Spring'},{name:'Winter'}],sheetIndex:1,rawValues:true,selected:[33]});
  const readAnchor = first.captureAnchor();
  assert.equal(readAnchor.sheet,'Winter');
  assert.equal(readAnchor.selected,undefined);
  const updated = Object.assign(new Table(), {readAnchor,initialRow:0,columnCount:7,rowCount:19,
    sheets:[{name:'Winter',formatted:true}],sheetIndex:0});
  updated.restoreAnchor();
  assert.deepEqual([updated.topIndex,updated.initialRow,updated.first,updated.rawValues],[18,18,4,true]);
  updated.sheets = [{name:'Spring'}];
  updated.initialRow = 0;
  updated.restoreAnchor();
  assert.equal(updated.initialRow,0);
  first.alive=false;
  assert.equal(first.captureAnchor(),undefined);
  const Office = load(office);
  const ppt = Object.assign(new Office(),{alive:true,phase:'ready',slides:true,blocks:[{number:1},{number:5}],topIndex:1});
  ppt.readAnchor=ppt.captureAnchor();
  ppt.blocks=[{number:1},{number:3},{number:5}];
  ppt.restoreAnchor();
  assert.equal(ppt.initialRow,2);
  ppt.blocks=[{number:1}];
  ppt.restoreAnchor();
  assert.equal(ppt.initialRow,0);
  ppt.slides=false;
  ppt.readAnchor={index:6};
  ppt.blocks=Array(10).fill({});
  ppt.restoreAnchor();
  assert.equal(ppt.initialRow,6);
}

async function checkFileActions(shell, shareSource) {
  assert.ok(shell.includes('onOpenWith: (): void => { this.openWorkspaceOriginalWith().catch((_err: Object) => {}); },'),
    'shell wires open with');
  assert.ok(shell.includes('onLocateFile: (): void => { this.locateWorkspaceOriginal().catch((_err: Object) => {}); },'),
    'shell wires locate');
  const openStart = shell.indexOf('  private async openWorkspaceOriginalWith(): Promise<void> {');
  const locateStart = shell.indexOf('  private async locateWorkspaceOriginal(): Promise<void> {');
  const attachStart = shell.indexOf('  private async attachPreviewFile(): Promise<void> {');
  assert.ok(openStart > 0 && locateStart > openStart && attachStart > locateStart, 'file action methods present');
  const openBody = shell.slice(openStart, locateStart);
  const locateBody = shell.slice(locateStart, attachStart);
  assert.ok(openBody.includes('this.openDocumentBytes(page.name, page.size, current,') &&
    openBody.includes('this.hub.workspaceOriginal(page)'), 'open with reads the original bytes');
  assert.ok(!openBody.includes('closeSheet'), 'open-with failure keeps the reader open');
  assert.ok(locateBody.includes('isUserVisiblePath(page.path)') && locateBody.includes('locateFileInManager(ctx, page.path)'),
    'locate checks visibility and uses the public picker');
  assert.ok(locateBody.includes("status !== 'ok' && status !== 'cancelled'") && !locateBody.includes('closeSheet'),
    'cancel/failure keeps the original position');
  const docStart = shell.indexOf('  private async openDocumentBytes(');
  const docBody = shell.slice(docStart, locateStart);
  assert.ok(docBody.includes("$r('app.string.mobile_files_open_with_failed')") &&
    docBody.includes('this.attachBusy = false;') && docBody.includes('openOriginalWith(ctx, name, buffer, active)'),
    'open-with shares busy guard, callback and failure toast');
  assert.ok(shareSource.includes("import { mimeTypeForName, openFileWithApp } from 'platform';"));
  const dirs = [], removed = [], timers = [], opened = [];
  let owned = true, allowed = true, written;
  const api = runInNewContext(stripTypeScriptTypes(stripModule(shareSource) +
    '\n({openOriginalWith,shareOriginal,pruneFileShares})'), {
    mimeTypeForName: name => 'mime/' + name.split('.').pop(),
    openFileWithApp: async (_ctx, path, mime) => { opened.push([path, mime]); return allowed; },
    filePreview: { canPreview: async () => true, openPreview: async () => {} },
    fileUri: { getUriFromPath: p => 'file://' + p },
    systemShare: { SelectionMode: { SINGLE: 1 }, SharePreviewMode: { DEFAULT: 1 },
      SharedData: class {}, ShareController: class { async show() { throw Error('unused'); } } },
    utd: { UniformDataType: { FILE: 'general.file', IMAGE: 'general.image' } },
    fs: {
      OpenMode: { CREATE: 1, WRITE_ONLY: 2 },
      mkdir: async p => dirs.push(p), rmdir: async p => removed.push(p),
      open: async p => ({ fd: p }), write: async (_fd, data) => { written = data; return data.byteLength; },
      stat: async () => ({ size: written.byteLength }), close: async () => {}, listFile: async () => []
    },
    util: { generateRandomUUID: () => 'ec74b203-0f2d-479e-9e83-100000000000' },
    Date: { now: () => 1800000000000 }, setTimeout: (fn, ms) => timers.push({ fn, ms })
  });
  const bytes = new Uint8Array([1, 2, 3]).buffer;
  const ctx = { cacheDir: '/cache' };
  for (const name of ['', '..', 'a/../b.txt', 'a\\b', 'x\u202e.exe']) {
    assert.equal(await api.openOriginalWith(ctx, name, bytes, () => owned), false);
  }
  assert.equal(dirs.length, 0, 'invalid names never stage a cache copy');
  assert.equal(await api.openOriginalWith(ctx, 'report.docx', bytes, () => owned), true);
  assert.equal(opened.length, 1);
  assert.equal(opened[0][1], 'mime/docx');
  assert.ok(opened[0][0].startsWith(dirs[0] + '/') && opened[0][0].endsWith('/report.docx'));
  assert.equal(timers.length, 1); assert.equal(timers[0].ms, 3600000);
  allowed = false;
  assert.equal(await api.openOriginalWith(ctx, 'report.docx', bytes, () => owned), false);
  assert.deepEqual(removed, [dirs[1]], 'missing target app cleans cache immediately');
  assert.equal(timers.length, 1);
  allowed = true; owned = false;
  assert.equal(await api.openOriginalWith(ctx, 'report.docx', bytes, () => owned), false);
  assert.equal(dirs.length, 2, 'stale preview never stages bytes');
  owned = true;
  timers[0].fn();
  assert.ok(removed.includes(dirs[0]), 'successful open cleans cache after one hour');
}

checkRefreshPosition(read('MobileTablePreview'),read('MobileOfficePreview'));
checkReaderTools(page);
await checkFileActions(shell, read('MobileFileShare'));
const searchSource = read('MobileTextSearch');
assert.match(searchSource,
  /@Concurrent\s+export function searchPatternLines\(\s*lines: string\[\],\s*term: string,\s*matchCase: boolean,\s*whole: boolean\s*\): string/,
  'searchPatternLines stays exported and concurrent');
assert.doesNotThrow(() => stripTypeScriptTypes(
  searchSource.replace(/^import .*$/gm,'').replaceAll('@Concurrent','').replaceAll('export ','')),
  'stripTypeScriptTypes keeps search module testable after removing @Concurrent');
await check(shell);
await checkWorkspaceBrowser(page);
if (process.argv.includes('--self-test')) {
  assert.throws(()=>checkStaticHtml(page.replace('.blockNetwork(true)', ''),html),assert.AssertionError);
  assert.throws(()=>checkStaticHtml(page,html.replace('source.length > 48000', 'false')),assert.AssertionError);
  for (const [from, to] of [
    ["if (kind === 'share') return !!this.onShareFile && !this.searchOnly && !this.referenceOnly && !this.page.note;",
      "if (kind === 'share') return !!this.onShareFile && !this.page.note;"],
    ["if (kind === 'share') return !!this.onShareFile && !this.searchOnly && !this.referenceOnly && !this.page.note;",
      "if (kind === 'share') return !!this.onShareFile && !this.searchOnly;"],
    ["if (kind === 'share') return !!this.onShareFile && !this.searchOnly && !this.referenceOnly && !this.page.note;",
      "if (kind === 'share') return !this.searchOnly && !this.page.note;"],
    ["if (kind === 'share') return !!this.onShareFile && !this.searchOnly && !this.referenceOnly && !this.page.note;",
      "if (kind === 'share') return !!this.onShareFile && !this.searchOnly && !this.page.note && this.pdfControlsPath !== this.page.path;"],
    ["const order: string[] = ['copyPath', 'copyPage', 'wrap', 'reload', 'auto', 'render', 'sheet', 'original', 'edit', 'openWith', 'share', 'save', 'locate'];",
      "const order: string[] = ['copyPath', 'copyPage', 'wrap', 'reload', 'auto', 'render', 'sheet', 'edit', 'save', 'share'];"],
    ["for (const key of ['copyPath', 'copyPage', 'wrap', 'reload', 'auto', 'render', 'sheet', 'original', 'edit', 'openWith', 'share', 'save', 'locate']) {",
      "for (const key of ['copyPath', 'copyPage', 'wrap', 'reload', 'auto', 'render', 'sheet', 'edit', 'save']) {"],
    ["if (kind === 'openWith') return !!this.onOpenWith && !this.searchOnly && !this.referenceOnly && !this.page.note;",
      "if (kind === 'openWith') return !!this.onOpenWith && !this.page.note;"],
    ["if (path.indexOf(root) !== 0 || path.indexOf('\\\\') >= 0) return false;",
      "if (path.indexOf(root) !== 0) return false;"],
    ["if (segments[i] === '.' || segments[i] === '..') return false;", ""],
  ]) {
    const mutant = page.replace(from, to);
    assert.notEqual(mutant, page, from);
    assert.throws(() => checkReaderTools(mutant), assert.AssertionError, from);
  }
  const shareRow = "        if (this.toolsHas('share')) {\n          this.FileToolsRow($r('sys.symbol.share'), $r('app.string.mobile_files_share_original'), true,\n            this.toolsDividerAfter('share'), (): void => {\n              this.onShareFile?.();\n              this.onTools(false);\n            })\n        }\n";
  const noShare = page.replace(shareRow, '');
  assert.notEqual(noShare, page, 'share row exists before save');
  assert.throws(() => checkReaderTools(noShare), assert.AssertionError, 'missing share row is rejected');
  const swappedShare = noShare.replace(/(        if \(this\.toolsHas\('save'\)\) \{[\s\S]*?\n        }\n)/, block => block + shareRow);
  assert.notEqual(swappedShare, page, 'share row precedes save row');
  assert.throws(() => checkReaderTools(swappedShare), assert.AssertionError, 'share row after save is rejected');
  for (const [from, to] of [
    [".onlineImageAccess(this.documentText.includes('<img src=\"data:image/'))", '.onlineImageAccess(true)'],
    [".imageAccess(this.documentText.includes('<img src=\"data:image/'))", '.imageAccess(true)'],
  ]) {
    const mutant = page.replace(from, to);
    assert.notEqual(mutant, page, from);
    assert.throws(() => checkStaticHtml(mutant, html), assert.AssertionError, from);
  }
  for (const [from, to] of [
    ['budget.count >= 8', 'budget.count >= 9'],
    ['budget.pixels + pixels > 8000000', 'budget.pixels + pixels >= 8000000'],
    [".replace(/&/g, '&amp;')", ''],
    ['(?:url|image|', '(?:image|'],
    [`} else if (key === 'class' &&`, `} else if (key === 'onerror') { classes += pair[0]; } else if (key === 'class' &&`],
  ]) {
    const mutant = html.replace(from, to);
    assert.notEqual(mutant, html, from);
    assert.throws(() => checkStaticHtml(page, mutant), assert.AssertionError, from);
  }
  const image = read('MobileHtmlImage');
  for (const [from, to] of [
    ['const MAX_PIXELS: number = 4000000;', 'const MAX_PIXELS: number = 8000000;'],
    ['const MAX_SIDE: number = 4096;', 'const MAX_SIDE: number = 5000;'],
    ['const MAX_BASE64: number = 48000;', 'const MAX_BASE64: number = 60000;'],
    ['if (padding === 2 ? (value & 15) !== 0 : (value & 3) !== 0) return undefined;', 'if (false) return undefined;'],
  ]) {
    const mutant = image.replace(from, to);
    assert.notEqual(mutant, image, from);
    assert.throws(() => checkStaticHtml(page, html, mutant), assert.AssertionError, from);
  }
  for (const guard of ['this.findPath !== this.page.path || ', 'epoch !== this.findEpoch || ', 'this.cancelFind();']) {
    assert.ok(page.includes(guard));
    await assert.rejects(checkFind(page.replaceAll(guard, '')), assert.AssertionError, guard);
  }
  for (const [from,to] of [
    ['if (!mentioned.has(file.path))', 'if (true)'],
    ['ticket !== this.fileOpenTicket', 'false'],
    ['!previewCurrent || !located', '!previewCurrent'],
    ['live.fileFocusPath !== link.path', 'false'],
    ['root === this.messageWorkspace && this.messageSessionCurrent(key, generation)','true'],
    ['this.hub.locateWorkspaceFile(link.path, this.composerSession)',"this.hub.openFile(link.path, '')"],
    ['(page.nextLine !== line && page.previousLine !== line)','false'],
    ['this.snap.olderFailed || this.detailAtBottom','false'],
    ['!this.sessionInput.text.trim() && !this.chosenCommands','!this.chosenCommands'],
    ['seq !== this.snap.retryFailureSeq','false'],
    ['current.y - y +','0 +'],
    ['this.openFilesSheet(link, previewCurrent, save, navigation, share)', 'this.openFilesSheet(link, previewCurrent, false, navigation, share)'],
    ['this.openFilesSheet(link, previewCurrent, save, navigation, share)', 'this.openFilesSheet(link, previewCurrent, save)'],
    ["if ((save || share) && this.sheet === 'files'", "if (this.sheet === 'files'"],
    ["if (this.sheet !== 'files' || !this.featureSheetVisible || this.sheetDismissing ||", "if (this.sheet !== 'files' || this.sheetDismissing ||"],
  ]) {
    const mutant = shell.replace(from,to);
    assert.notEqual(mutant, shell, from);
    await assert.rejects(check(mutant), assert.AssertionError, from);
  }
  for (const [from, to] of [
    ['}, delay);', '}, 0);'],
    ['clearTimeout(this.queryTimer);', ''],
    ['if (!this.live || epoch !== this.searchEpoch || owner !== this.owner) {', 'if (false) {'],
    ['!this.live || epoch !== this.searchEpoch || owner !== this.owner ||', 'epoch !== this.searchEpoch || owner !== this.owner ||'],
    ['!this.live || epoch !== this.searchEpoch || owner !== this.owner ||', '!this.live || owner !== this.owner ||'],
    ['!this.live || epoch !== this.searchEpoch || owner !== this.owner ||', '!this.live || epoch !== this.searchEpoch ||'],
    ['query !== this.filter.trim()) {', 'false) {'],
    ['this.searchFailed = true;', ''],
    ['      this.results = [];\n      this.applyTree(false);\n      return;', '      this.results = [];\n      return;'],
    ['this.resultMode = true;', ''],
    ['this.previewSearch = true;', ''],
    ['if (this.previewSearch && this.resultMode) {', 'if (false) {'],
    ['if (this.choosing) { return; }', ''],
    ['if (this.choosing || !this.live || !this.results.includes(node)) { return; }', 'if (false) { return; }'],
    ['if (this.choosing || !this.live || !this.results.includes(node)) { return; }', 'if (this.choosing || !this.live) { return; }'],
    ['if (!this.live || owner !== this.owner || epoch !== this.searchEpoch) {', 'if (false) {'],
    ['this.locateFailed = true;', ''],
    ['    if (!directory) {\n      return;\n    }\n    this.clearSearch(true);\n    this.reloadTree(true);', ''],
    ['this.includeHidden = options.showHidden;', ''],
    ['this.respectGitignore = options.respectGitignore;', ''],
    ['  private onOwner(): void {\n    this.restoreOptions();\n    this.clearSearch(true);\n    this.reloadTree(true);\n  }', '  private onOwner(): void {\n    this.restoreOptions();\n  }'],
    ['  aboutToDisappear(): void {\n    this.live = false;\n    this.clearSearch(true);\n  }', '  aboutToDisappear(): void {\n    this.clearSearch(true);\n  }'],
    ['  aboutToDisappear(): void {\n    this.live = false;\n    this.clearSearch(true);\n  }', '  aboutToDisappear(): void {\n    this.live = false;\n  }'],
    ['items.findIndex((row: FileTreeRow): boolean => row.node.path === this.focusPath)', 'items.findIndex((row: FileTreeRow): boolean => row.node.name === this.focusPath)'],
  ]) {
    const mutant = page.replace(from, to);
    assert.notEqual(mutant, page, from);
    await assert.rejects(checkWorkspaceBrowser(mutant), assert.AssertionError, from);
  }
}
console.log('PASS workspace UI, file navigation, cache display, history anchors and explicit retry');
