#!/usr/bin/env node
/** 在内存中执行手机端链接回调、分页、重试与读取显示。测试不会访问 Host 或剪贴板。 */
import assert from 'node:assert/strict';
import { stripTypeScriptTypes } from 'node:module';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const read = n => readFileSync(new URL('../phone/src/main/ets/mobile/' + n + '.ets', import.meta.url), 'utf8');
const shell = read('MobileShell');
const page = read('MobileWorkspace');
const usage = read('MobileReplyUsage');
const block = (s, fn) => {
  const pattern = new RegExp('^  private (?:async )?' + fn + '\\([\\s\\S]*?^  \\}', 'm');
  const m = s.match(pattern);
  assert.ok(m, fn);
  return m[0];
};

function checkFind(reader) {
  const frames = [], jumps = [], timers = new Map();
  let serial = 0;
  const methods = ['canRender','searchAcrossPages','syncMatchPage','acceptSearch','scrollMatch','lineNumber','findButtonEnabled', 'openFind', 'focusFind', 'cancelFind', 'closeFind', 'searchPage', 'stepMatch', 'onPage'];
  const code = [
    read('MobileTextSearch').replace(/^import .*$/gm,'').replace('@Concurrent','').replaceAll('export ',''),
    reader.slice(reader.indexOf('function fileLines('), reader.indexOf('@Component')),
    'class Reader {', ...methods.map(n => block(reader, n)), '}',
    '({ Reader, findFileMatches })'
  ].join('\n');
  const { Reader, findFileMatches: find } = runInNewContext(stripTypeScriptTypes(code), {
    PreviewKind: { TEXT:'text', CODE:'code', MARKDOWN:'markdown' },
    staticHtmlDocument: runInNewContext(stripTypeScriptTypes(read('MobileStaticHtml').replaceAll('export ','') + '\nstaticHtmlDocument')),
    FileFocusCallback: class { constructor(fn) { frames.push(fn); } }, ScrollAlign: { CENTER: 'center' },
    setTimeout: fn => { timers.set(++serial, fn); return serial; },
    clearTimeout: id => timers.delete(id)
  });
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
  assert.match(reader, /Span\(line\.slice\(this\.matches\[this\.matchIndex\]\.start,[\s\S]*?textBackgroundStyle/);
  assert.match(reader, /if \(this\.page\.truncated\)[\s\S]*?mobile_find_partial/);
}

async function check(source) {
  const retryPanel = source.slice(source.indexOf('  FilesSheetContent() {'), source.indexOf('  WorkspaceBrowserBody() {'));
  assert.match(retryPanel,/this\.retryFileOpen\?\.\(\);[\s\S]*?\.layoutWeight\(1\)/,'retry must fit under sheet header');
  const frames = [];
  const methods = ['deliverableSessionCurrent','deliverableFileAction','deliverableLocateAction','deliverablePathAllowed','messageSessionCurrent','openFilesSheet','fileLinkAction','tapFileNode','pageFile',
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
      copyMobileText:(ctx,name)=>ctx.copy(name), NodeKind:{DIRECTORY:'directory'}, ConversationFrame: class { constructor(run) { frames.push(run); } },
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
  for (const race of ['ok','session','removed','closed','path','ticket']) {
    const {state,resolvers}=delivery();
    const saved=[];
    Object.assign(state,{cachedEntries:[entry],flushSnapshotNow(){},saveWorkspaceOriginal:async()=>saved.push(1)});
    state.hub.openFile=async(p,name)=>{
      state.snap.filePreview={path:p,name};
      if(race==='session')state.composerKey='wrong';
      if(race==='removed')state.cachedEntries=[];
      if(race==='closed')state.sheet='';
      if(race==='ticket')state.fileOpenTicket++;
      if(race==='path')state.snap.filePreview.path='mismatch';
    };
    const action=state.deliverableFileAction(entry);
    action(path,'save');
    assert.equal(resolvers.length,1,'save must validate the workspace file before opening');
    resolvers[0](true);
    await new Promise(setImmediate);
    assert.equal(saved.length,race==='ok'?1:0,race);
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
  assert.match(source,/this\.hub\.attachWorkspaceFile\(page\.path, page\.name, page\.size\)/);
  assert.match(page, /PageAction\(label: Resource,[\s\S]*?\.focusOnTouch\(false\)\s*\.onClick\(action\)/);
  assert.match(page,/LazyForEach\(this\.rows,/);
}

function checkStaticHtml(reader, source) {
  assert.doesNotMatch(reader,/this\.ReaderAction\(this\.markdown \?/);
  assert.ok(reader.includes("this.ReaderAction($r('app.string.mobile_files_markdown')"));
  const doc = runInNewContext(stripTypeScriptTypes(source.replaceAll('export ', '') + '\nstaticHtmlDocument'));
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
  assert.equal(doc('<script>blank()</script>'), '');
  assert.equal(doc('x'.repeat(48001)), '');
  assert.equal(doc('<p>hi</p><script>incomplete'), '');
  for (const guard of ['incognitoMode: true','.javaScriptAccess(false)', '.blockNetwork(true)',
    '.fileAccess(false)', '.domStorageAccess(false)', '.imageAccess(false)', "return !request.getRequestUrl().startsWith('data:text/html')",
    'this.controller.loadData(encodeURIComponent(this.documentText),', '!this.page.truncated', 'staticHtmlDocument(this.page.text)',
    'this.markdown && this.htmlBody', 'this.htmlRevision++']) {
    assert.ok(reader.includes(guard), guard);
  }
}
const html = read('MobileStaticHtml');
checkStaticHtml(page,html);
checkFind(page);
await check(shell);
if (process.argv.includes('--self-test')) {
  assert.throws(()=>checkStaticHtml(page.replace('.blockNetwork(true)', ''),html),assert.AssertionError);
  assert.throws(()=>checkStaticHtml(page,html.replace('source.length > 48000', 'false')),assert.AssertionError);
  for (const guard of ['this.findPath !== this.page.path || ', 'epoch !== this.findEpoch || ', 'this.cancelFind();']) {
    assert.ok(page.includes(guard));
    assert.throws(() => checkFind(page.replaceAll(guard, '')), assert.AssertionError, guard);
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
  ]) {
    const mutant = shell.replace(from,to);
    assert.notEqual(mutant, shell, from);
    await assert.rejects(check(mutant), assert.AssertionError, from);
  }
}
console.log('PASS workspace UI, file navigation, cache display, history anchors and explicit retry');
