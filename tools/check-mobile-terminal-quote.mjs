#!/usr/bin/env node
/**
 * 门禁：手机终端选中文本“引用到输入框”回放。
 *
 * 从 phone/src/main/ets/mobile/MobileShell.ets 抽取真实的
 *   private terminalQuoteHandler(): (text: string, park: () => boolean) => boolean
 * 经 stripTypeScriptTypes 剥离类型后在 node:vm 中执行，仅 mock 终端回调、草稿与 UI 上下文，
 * 不触碰设备、剪贴板、网络或真实终端。
 *
 * 覆盖：
 *   1) 选择引用只追加：保留原草稿文本与附件字段，只在末尾追加引用块（每行 > 前缀，空行分隔，末尾两个换行）；
 *   2) 空白选区不回填；
 *   3) 会话切换、草稿替换、退到后台、归档、超过 32000 字符、park 失败均拒绝且不改草稿；
 *   4) --self-test 对内存中的方法副本注入变异并确认断言判红。
 *
 * 用法：node tools/check-mobile-terminal-quote.mjs [--self-test]
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const SHELL_PATH = 'phone/src/main/ets/mobile/MobileShell.ets';
const METHOD_SIGNATURE = /^  private terminalQuoteHandler\(\): \(text: string, park: \(\) => boolean\) => boolean \{/m;
const LIMIT = 32000;

const shellSource = readFileSync(new URL('../' + SHELL_PATH, import.meta.url), 'utf8').replace(/\r\n?/g, '\n');

function extractMethod(source) {
  const start = source.search(METHOD_SIGNATURE);
  assert.ok(start >= 0, '缺少 terminalQuoteHandler');
  return source.slice(start).match(/^[\s\S]*?^  }/m)[0];
}

function compileShell(methodSource, fullSource) {
  const guard = fullSource.match(/^  private terminalGuard\([\s\S]*?^  }/m)[0];
  return runInNewContext(stripTypeScriptTypes(['class Shell {',guard,methodSource,'}','Shell'].join('\n')), {});
}

function makeDraft(text, attachments) {
  return {
    text,
    version: 0,
    caret: text.length,
    editorExtra: 0,
    caretPending: false,
    caretPendingFocused: false,
    draftHost: 'host',
    draftSession: 'S',
    restoredNeedsAttachments: false,
    requiredFiles: attachments ? 2 : 0,
    attachedCount: attachments ? 2 : 0,
    draftHasAttachments: !!attachments,
    draftAttachmentKnown: true,
    edit(next) {
      if (next !== this.text) {
        this.version++;
        this.text = next;
      }
    }
  };
}

function makeShell(Shell, initialText = '', attachments = false) {
  const draft = makeDraft(initialText, attachments);
  const snap = {
    selectedSessionId: 'S',
    subagentReadOnly: false,
    archivedSessionIds: [],
    subagentParentId: '',
    connected: true
  };
  const hubState = {
    selectedSessionId: 'S',
    subagentReadOnly: false,
    archivedSessionIds: [],
    subagentParentId: '',
    connected: true
  };
  const shell = new Shell();
  Object.assign(shell, {
    active: true,
    detailOpen: true,
    connectBusy: false,
    sending: false,
    attachBusy: false,
    featureSheetVisible: true,
    sheetDismissing: false,
    pendingSheetVisible: false,
    sheet: 'terminal',
    appForegroundActive: true,
    composerKey: 'S',
    composerHost: 'host',
    composerSession: 'S',
    activeHostId: 'host',
    connectGeneration: 1,
    sessionInput: draft,
    editorRevision: 7,
    notice: '',
    snap,
    hub: {
      snapshot: () => hubState,
      terminalHostRevision: () => 3
    },
    edits: [],
    editCalls: 0,
    syncCalls: 0,
    focuses: [],
    closed: 0,
    dictating: false,
    writable: true,
    dictationActive() { return this.dictating === true; },
    messageSessionCurrent(key, generation) {
      return this.active && this.detailOpen && !this.connectBusy &&
        this.composerKey === key && generation === this.connectGeneration &&
        this.activeHostId === this.composerHost && this.composerSession.length > 0 &&
        this.snap.selectedSessionId === this.composerSession &&
        hubState.selectedSessionId === this.composerSession;
    },
    archiveBlockStateFor(snapshot) {
      if (!snapshot) return 0;
      const archived = snapshot.archivedSessionIds ?? [];
      if (archived.includes(snapshot.selectedSessionId ?? '')) return 1;
      if (archived.includes(snapshot.subagentParentId ?? '')) return 1;
      return 0;
    },
    editSessionInput(next) {
      this.editCalls++;
      this.edits.push(next);
      this.sessionInput.edit(next);
    },
    syncEditor() { this.syncCalls++; },
    closeSheet() { this.closed++; this.sheet = ''; },
    restoreToolDetailSheet() { return true; },
    scheduleConversationEditorMeasure() {},
    showToast() {},
    getUIContext() {
      const host = this;
      return {
        getFocusController: () => ({
          requestFocus(id) { host.focuses.push(id); }
        }),
        postFrameCallback(callback) {
          if (callback && typeof callback.onFrame === 'function') callback.onFrame(0);
          else if (typeof callback === 'function') callback();
        },
        getPromptAction: () => ({ showToast() {} })
      };
    }
  });
  return { shell, draft, snap, hubState };
}

function verifyMethod(methodSource, fullSource) {
  const Shell = compileShell(methodSource, fullSource);

  function quote(initialText, text, options = {}) {
    const { attachments = true, parkResult = true } = options;
    const fixture = makeShell(Shell, initialText, attachments);
    const { shell, draft } = fixture;
    const beforeVersion = draft.version;
    const handler = shell.terminalQuoteHandler();
    let parks = 0;
    const result = handler(text, () => { parks++; return parkResult; });
    return { ...fixture, beforeVersion, handler, parks, result, shell, draft };
  }

  function expectRejected(mutate, text = '选中的终端文本', options = {}) {
    const fixture = makeShell(Shell, '原草稿', true);
    const { shell, draft, snap, hubState } = fixture;
    const handler = shell.terminalQuoteHandler();
    if (mutate) mutate(fixture);
    const target = shell.sessionInput;
    const targetText = target.text;
    const targetVersion = target.version;
    let parks = 0;
    const result = handler(text, () => { parks++; return options.parkResult !== false; });
    assert.equal(result, false, '应拒绝引用');
    assert.equal(parks, options.expectPark === true ? 1 : 0, '拒绝时 park 调用次数');
    assert.equal(shell.editCalls, 0, '拒绝时不得改写草稿');
    assert.equal(draft.text, '原草稿', '拒绝时原草稿文本不变');
    assert.equal(shell.sessionInput, target, '拒绝时当前草稿对象不变');
    assert.equal(target.text, targetText, '拒绝时当前草稿文本不变');
    assert.equal(target.version, targetVersion, '拒绝时当前草稿版本不变');
    assert.equal(draft.attachedCount, 2, '附件数量保留');
    assert.equal(draft.draftHasAttachments, true, '附件标记保留');
    assert.equal(draft.version, 0, '拒绝时原草稿版本不变');
    assert.equal(shell.syncCalls, 0, '拒绝时不同步编辑器');
    assert.equal(shell.focuses.length, 0, '拒绝时不抢焦点');
    assert.ok(snap, '会话快照可读');
    assert.ok(hubState, 'hub 快照可用');
    return fixture;
  }

  // 1) 选择引用只追加：空草稿、CRLF/CR 归一、每行 > 前缀与末尾空行。
  {
    const run = quote('', '第一行\r\n第二行\r第三行');
    assert.equal(run.result, true, '有效选区应成功');
    assert.equal(run.parks, 1, '成功引用前先 park 终端');
    assert.equal(run.shell.editCalls, 1, '只写入一次草稿');
    assert.equal(run.draft.text, '> 第一行\n> 第二行\n> 第三行\n\n');
    assert.equal(run.draft.caret, run.draft.text.length, '光标落到追加后的末尾');
    assert.equal(run.shell.syncCalls, 1, '追加后同步编辑器');
  }

  // 末尾多余换行不产生空白引用行。
  {
    const run = quote('', '第一行\r\n第二行\r\n\r\n');
    assert.equal(run.result, true);
    assert.equal(run.draft.text, '> 第一行\n> 第二行\n\n');
  }

  // 2) 保留原草稿文本与附件，只在末尾追加。
  {
    const run = quote('已有草稿文本', '选中内容');
    assert.equal(run.result, true);
    assert.equal(run.shell.editCalls, 1);
    assert.equal(run.draft.text, '已有草稿文本\n\n> 选中内容\n\n');
    assert.equal(run.draft.attachedCount, 2, '原附件数量不变');
    assert.equal(run.draft.draftHasAttachments, true, '原附件标记不变');
    assert.equal(run.draft.draftAttachmentKnown, true, '附件确认状态不变');
    assert.equal(run.draft.restoredNeedsAttachments, false, '不产生附件丢失提示');
    assert.equal(run.draft.version, run.beforeVersion + 1, '草稿只递增一次版本');
  }

  // 3) 已有草稿换行结尾的间隔规则：单换行补成两行，已有空行不叠加。
  for (const [initial, expected] of [
    ['已有草稿\n', '已有草稿\n\n> X\n\n'],
    ['已有草稿\n\n', '已有草稿\n\n> X\n\n'],
    ['第一段\n第二段', '第一段\n第二段\n\n> X\n\n']
  ]) {
    const run = quote(initial, 'X');
    assert.equal(run.result, true, initial);
    assert.equal(run.shell.sheetDraftInserted,true);
    assert.equal(run.draft.text, expected, initial);
  }

  // 4) 空白选区不回填。
  expectRejected(null, '   \n\t  ');

  // 5) 会话切换：会话键或选中会话改变后旧回调拒绝。
  expectRejected(({ shell }) => { shell.composerKey = 'other-session'; });
  expectRejected(({ snap, hubState }) => {
    snap.selectedSessionId = 'other-session';
    hubState.selectedSessionId = 'other-session';
  });
  expectRejected(({ shell, snap, hubState }) => {
    shell.connectGeneration = 2;
    shell.activeHostId = 'other-host';
    shell.composerHost = 'other-host';
    snap.selectedSessionId = 'S2';
    hubState.selectedSessionId = 'S2';
  });

  // 6) 草稿替换、正文变动或附件变动后旧回调拒绝。
  expectRejected(({ shell }) => {
    shell.sessionInput = makeDraft('另一份草稿', true);
  });
  {
    const fixture = makeShell(Shell, '原草稿', true);
    const handler = fixture.shell.terminalQuoteHandler();
    fixture.draft.edit('外部编辑后的草稿');
    let parks = 0;
    const result = handler('选中内容', () => { parks++; return true; });
    assert.equal(result, false, '草稿正文变动后拒绝');
    assert.equal(parks, 0);
    assert.equal(fixture.shell.editCalls, 0);
    assert.equal(fixture.draft.text, '外部编辑后的草稿');
  }
  {
    const fixture = makeShell(Shell, '原草稿', true);
    const handler = fixture.shell.terminalQuoteHandler();
    fixture.draft.attachedCount = 3;
    let parks = 0;
    const result = handler('选中内容', () => { parks++; return true; });
    assert.equal(result, false, '附件数量变动后拒绝');
    assert.equal(parks, 0);
    assert.equal(fixture.shell.editCalls, 0);
    assert.equal(fixture.draft.attachedCount, 3);
  }
  {
    const fixture = makeShell(Shell, '原草稿', true);
    const handler = fixture.shell.terminalQuoteHandler();
    fixture.draft.draftHasAttachments = false;
    let parks = 0;
    const result = handler('选中内容', () => { parks++; return true; });
    assert.equal(result, false, '附件标记变动后拒绝');
    assert.equal(parks, 0);
    assert.equal(fixture.shell.editCalls, 0);
  }

  // 7) 后台或页面失活拒绝。
  expectRejected(({ shell }) => { shell.appForegroundActive = false; });
  expectRejected(({ shell }) => { shell.active = false; });
  expectRejected(({ shell }) => { shell.detailOpen = false; });

  // 8) 已归档会话（当前或父会话）拒绝。
  expectRejected(({ snap }) => { snap.archivedSessionIds = ['S']; });
  expectRejected(({ hubState }) => { hubState.archivedSessionIds = ['S']; });
  expectRejected(({ snap }) => {
    snap.subagentParentId = 'parent';
    snap.archivedSessionIds = ['parent'];
  });

  // 9) 选中文本超过 32000 字符拒绝且不 park、不改草稿；恰好 32000 允许。
  expectRejected(null, 'x'.repeat(LIMIT + 1));
  {
    const run = quote('', 'x'.repeat(LIMIT));
    assert.equal(run.result, true, '恰好 32000 字符应允许');
    assert.equal(run.parks, 1);
    assert.equal(run.draft.text, '> ' + 'x'.repeat(LIMIT) + '\n\n');
  }

  // 10) park 失败：返回 false，不写草稿、不同步、不抢焦点。
  {
    const fixture = makeShell(Shell, '原草稿', true);
    const handler = fixture.shell.terminalQuoteHandler();
    let parks = 0;
    const result = handler('选中内容', () => { parks++; return false; });
    assert.equal(result, false, 'park 失败应返回 false');
    assert.equal(parks, 1, 'park 失败时已尝试 park');
    assert.equal(fixture.shell.editCalls, 0, 'park 失败不得写草稿');
    assert.equal(fixture.draft.text, '原草稿');
    assert.equal(fixture.shell.syncCalls, 0);
    assert.equal(fixture.shell.focuses.length, 0);
  }
}

const panelSource = readFileSync(new URL('../phone/src/main/ets/mobile/MobileTerminalPanel.ets',import.meta.url),'utf8').replaceAll('\r','');
function verifyPanel(source) {
  const methods = ['activeTab','findOpen','optionsOpen','outputMenu','quoteOutput','quoteMatches','closeFind','park']
    .map(name => source.match(new RegExp('^  private '+name+'\\([\\s\\S]*?^  \\}', 'm'))[0]);
  const id = name => ({name, equals(other){ return other.name === this.name; }});
  const Panel = runInNewContext(stripTypeScriptTypes('class Panel {\n'+methods.join('\n')+'\n}\nPanel'), {
    TextMenuItemId:{of:id,COPY:id('copy')},$r:key=>key
  });
  function open() {
    const tab={id:'one',line:'unsubmitted',client:{},notify(){}};
    const other={id:'two',line:'also unsubmitted',client:{},notify(){}};
    const quotes=[];
    const ui=Object.assign(new Panel(),{
      alive:true,tabs:[tab,other],activeId:tab.id,shelf:{tabs:[]},page:'',editingId:'',
      transcript:'前😀\nresult 42',sessionId:'chat',hostId:'',revision:3,tabScrollToken:0,
      canMinimize:()=>true,cancelFit(){},scheduleFit(){},dismiss(){this.dismissed=true;},
      getUIContext:()=>({getFocusController:()=>({clearFocus(){}}),getPromptAction:()=>({showToast(){}})}),
      onQuote(text,park){ if(!park())return false; quotes.push(text); return true; }
    });
    const menu=ui.outputMenu(),copy={id:id('copy')};
    const actions=menu.onPrepareMenu(menu.onCreateMenu([copy]));
    assert.deepEqual(Array.from(actions,item=>item.id.name),['copy','dshm.terminal.quote']);
    assert.equal(menu.onMenuItemClick(copy,{start:0,end:1}),false);
    const click=(start,end)=>menu.onMenuItemClick(actions[1],{start,end});
    return {ui,quotes,tab,other,click};
  }
  const {ui,quotes,tab,other,click}=open();
  ui.transcript+='\nmore';
  assert.equal(click(3,1),true);
  click(3,1);
  assert.deepEqual(quotes,['😀']);
  assert.equal(ui.dismissed,true);
  assert.equal(ui.shelf.active,'one');
  assert.equal(ui.shelf.tabs[0],tab);
  assert.equal(ui.shelf.tabs[1],other);
  assert.equal(tab.line,'unsubmitted');
  assert.equal(other.line,'also unsubmitted');
  assert.equal(tab.notify,undefined);
  assert.equal(ui.tabs.length,0);
  for(const [patch,start,end] of [[{transcript:'前AB'},1,3],[{activeId:'two'},1,3],[{alive:false},1,3],
    [{page:'terminalOptions'},1,3],[{canMinimize:()=>false},1,3],[{},1,2],[{},2,3],[{},-1,2],[{},0,1.5],[{},0,100]]){
    const test=open();
    Object.assign(test.ui,patch);
    test.click(start,end);
    assert.equal(test.quotes.length,0);
    assert.equal(test.ui.tabs.length,2);
    assert.ok(!test.ui.dismissed);
  }
  for (const delivered of [false,true]) {
    const stale=open();
    stale.tab.client.screenVersion=1;
    if(delivered) stale.tab.screenVersion=1;
    stale.click(3,1);
    assert.deepEqual(stale.quotes,[],'identical text on another screen must not revive a selection');
  }
  const find=open();
  Object.assign(find.ui,{page:'terminalFind',findTab:'one',findPage:{text:'current'}});
  find.tab.client.screenVersion=1;
  find.ui.quoteMatches({text:'current'},'foreign');
  find.tab.screenVersion=1;
  find.ui.quoteMatches({text:'old'},'foreign');
  assert.deepEqual(find.quotes,[]);
  find.ui.quoteMatches({text:'current'},'current');
  assert.deepEqual(find.quotes,['current']);
  assert.equal(find.ui.shelf.tabs.length,2);
}
verifyPanel(panelSource);
if (process.argv.includes('--self-test')) {
  for (const key of ['selected !== this.transcript.slice(start, end)', 'tab !== this.activeTab()', 'this.findPage?.text === page.text']) {
    const mutant = panelSource.replaceAll(key, key.startsWith('this.findPage')?'true':'false');
    assert.notEqual(mutant,panelSource);
    assert.throws(()=>verifyPanel(mutant),assert.AssertionError,key);
  }
}

const methodSource = extractMethod(shellSource);
verifyMethod(methodSource, shellSource);

if (process.argv.includes('--self-test')) {
  const mutations = [
    ['guards-return-true', source => source.replace('return false;', 'return true;'), source => source],
    ['success-returns-false', source => source.replace('return true;', 'return false;'), source => source],
    ['drop-park-guard', source => source.replace(/!\s*park\s*\(\s*\)/, 'false'), source => source],
    ['drop-draft-guard', source => source.replace(/\bdraft\s*!==\s*this\.sessionInput\b/, 'false'), source => source],
    ['drop-background-guard', source => source.replace(/!\s*this\.appForegroundActive\b/, 'false'), source => source],
    ['quote-prefix', source => source.replace(/(['"])> \1/g, '$1>$1'), source => source],
    ['quote-trailing-newlines', source => source.replace(/\\n\\n/g, '\\n'), source => source],
    ['raise-length-limit', source => source.replace(/\b32000\b/g, '320000'),
      source => source.replace(/(^const [A-Z][A-Z0-9_]*: number = )32000;/gm, '$1320000;')]
  ];
  let applied = 0;
  for (const [name, mutateMethod, mutateShell] of mutations) {
    const mutantMethod = mutateMethod(methodSource);
    const mutantShell = mutateShell(shellSource);
    if (mutantMethod === methodSource && mutantShell === shellSource) continue;
    applied++;
    assert.throws(() => verifyMethod(mutantMethod, mutantShell), assert.AssertionError, name);
  }
  assert.equal(applied, mutations.length, '--self-test 缺少可注入变异');
}

console.log('PASS 手机终端引用：选中文本只追加到草稿并保留附件，拒绝空白/会话切换/草稿替换/后台/归档/超长/park 失败');
