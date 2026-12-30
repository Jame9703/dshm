#!/usr/bin/env node
/** 历史图片 OCR 文本插入会话草稿：源接线、过期守卫与隔离异步回放回归（纯内存桩，不触碰设备/网络/真实数据）。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = (rel) => readFileSync(new URL('../' + rel, import.meta.url), 'utf8');
const shellSource = read('phone/src/main/ets/mobile/MobileShell.ets');

function method(source, name) {
  const match = source.match(new RegExp('^  (?:private )?(?:async )?' + name + '\\([\\s\\S]*?^  \\}', 'm'));
  assert.ok(match, '未找到方法 ' + name);
  return match[0];
}

function verifyStatic(source) {
  const sink = method(source, 'historyImageInsertSink');
  const insert = method(source, 'insertHistoryImageText');
  const current = method(source, 'historyImageCurrent');
  const session = method(source, 'messageSessionCurrent');
  const dismiss = method(source, 'dismissHistoryImage');
  const release = method(source, 'releaseHistoryImage');
  const reset = method(source, 'resetSheetState');
  const wire = source.match(/MobileHistoryImage\(\{[\s\S]*?\}\)/);
  assert.ok(wire, '未找到 MobileHistoryImage 接线');
  assert.match(wire[0], /source:\s*this\.historyImageUri/);
  assert.match(wire[0], /onDecodeFailed:\s*\(\): void => \{ this\.onHistoryImageDecodeFailed\(\); \}/);
  assert.match(wire[0], /onInsertText:\s*this\.historyImageInsertSink\(\)/);

  for (const part of ['this.historyImageTicket', 'this.historyImageFile', 'this.historyImageOwner',
    'this.historyImageGeneration', 'this.composerHost', 'this.composerSession', 'this.connectGeneration']) {
    assert.ok(sink.includes(part), '插入回调未捕获 ' + part);
  }
  assert.doesNotMatch(sink, /sessionInput/, '必须在按下插入时读取最新草稿，不能提前捕获草稿');

  for (const part of ['this.historyImageInserting ||', 'text.length === 0', 'file === undefined',
    'ticket !== this.historyImageTicket', 'this.historyImageFile !== file',
    'this.historyImageOwner !== owner', 'this.historyImageGeneration !== generation',
    'host !== this.composerHost', 'session !== this.composerSession', 'connection !== this.connectGeneration',
    'this.activeHostId !== host', "this.sheet !== 'historyImage'", '!this.historyImageCurrent(owner, generation)',
    'this.sending', 'this.connectBusy', 'this.systemPickerActive', 'this.attachBusy', 'this.homeAttachBusy',
    'this.dictationActive()']) {
    assert.ok(insert.includes(part), '插入守卫缺少 ' + part);
  }
  assert.match(insert, /if \(this\.historyImageInserting \|\|[\s\S]*?\) \{\s*return false;\s*\}/);
  assert.match(insert, /const draft: MobileTextDraft = this\.sessionInput;/);
  assert.match(insert, /const separator: string = current\.length > 0 && !current\.endsWith\('\\n'\) \? '\\n' : '';/);
  assert.match(insert, /draft\.edit\(next\);/);
  assert.match(insert, /draft\.caret = next\.length;/);
  assert.match(insert, /this\.syncEditor\(\);/);
  assert.match(insert, /this\.dismissHistoryImage\(\);\s*return true;/);
  assert.ok(insert.indexOf('draft.edit(next);') < insert.indexOf('this.dismissHistoryImage();'),
    '写入草稿成功后才可关闭浮窗');
  for (const part of ['sendPrompt', 'copyMobileText', 'hilog', 'console.', 'http', 'fetch', 'requestPermissions',
    'pasteboard', 'setClipboard', 'preferences', 'writeFile', 'appendFile', 'sendMessage']) {
    assert.ok(!insert.includes(part) && !sink.includes(part), '禁止自动发送/复制/日志/网络/持久化：' + part);
  }
  assert.match(current, /this\.sheet === 'historyImage' && this\.messageSessionCurrent\(owner, generation\)/);
  for (const part of ['this.active && this.detailOpen', 'this.composerKey === key',
    'generation === this.connectGeneration', 'this.activeHostId === this.composerHost',
    'this.composerSession.length > 0', 'this.snap.selectedSessionId === this.composerSession',
    'this.hub.snapshot().selectedSessionId === this.composerSession']) {
    assert.ok(session.includes(part), '会话当前态守卫缺少 ' + part);
  }
  assert.match(dismiss, /if \(this\.sheet === 'historyImage'\) \{\s*this\.closeSheet\(\);/);
  assert.match(reset, /this\.releaseHistoryImage\(\);/);
  assert.match(release, /this\.historyImageTicket\+\+;/);
}

class FakeDraft {
  constructor(text = '') {
    this.text = text;
    this.version = 0;
    this.caret = -1;
    this.editorExtra = 0;
    this.caretPending = false;
    this.caretPendingFocused = false;
  }
  edit(next) {
    if (next !== this.text) {
      this.version++;
      this.text = next;
    }
  }
  snapshot() {
    return { text: this.text, version: this.version, caret: this.caret,
      caretPending: this.caretPending, caretPendingFocused: this.caretPendingFocused };
  }
}

function compile(source) {
  const names = ['messageSessionCurrent', 'historyImageCurrent', 'releaseHistoryImage',
    'dismissHistoryImage', 'historyImageInsertSink', 'insertHistoryImageText'];
  const code = ['class Shell {', ...names.map((name) => method(source, name)), '}', 'Shell'].join('\n');
  return runInNewContext(stripTypeScriptTypes(code), {});
}

function fixture(Shell) {
  const ui = new Shell();
  const calls = { sync: 0, close: 0, sends: 0, copies: 0, snapshot: 0 };
  const hub = {
    selectedSessionId: 'sess-a',
    snapshot() {
      calls.snapshot++;
      return { selectedSessionId: this.selectedSessionId };
    },
    sendPrompt() { calls.sends++; return Promise.resolve(); },
    copyText() { calls.copies++; }
  };
  const attachments = [{ name: '已有附件.png', bytes: 12, mediaType: 'image/png', kind: 'image' }];
  Object.assign(ui, {
    hub,
    calls,
    active: true,
    detailOpen: true,
    activeHostId: 'host-a',
    composerHost: 'host-a',
    composerKey: '5:host-a:sess-a',
    composerSession: 'sess-a',
    connectGeneration: 7,
    connectBusy: false,
    sending: false,
    systemPickerActive: false,
    attachBusy: false,
    homeAttachBusy: false,
    dictating: false,
    sheet: '',
    featureSheetVisible: false,
    sheetDismissing: false,
    notice: '',
    editorRevision: 0,
    sessionHasText: false,
    sessionInput: new FakeDraft(''),
    homeInput: new FakeDraft('首页草稿'),
    sessionDrafts: new Map(),
    snap: { attachments, selectedSessionId: 'sess-a' },
    historyImageTicket: 0,
    historyImageFile: undefined,
    historyImageOwner: '',
    historyImageGeneration: -1,
    historyImageUri: '',
    historyImageLoading: false,
    historyImageFailed: false,
    historyImageInserting: false,
    onSync: undefined,
    dictationActive() { return this.dictating; },
    syncEditor() {
      calls.sync++;
      this.sessionHasText = this.sessionInput.text.trim().length > 0;
      this.editorRevision++;
      this.sessionInput.caretPending = this.sessionInput.text.length > 0;
      if (typeof this.onSync === 'function') {
        this.onSync();
      }
    },
    closeSheet() {
      calls.close++;
      if (this.featureSheetVisible) {
        this.sheetDismissing = true;
      }
      this.featureSheetVisible = false;
      this.sheet = '';
      this.releaseHistoryImage();
    }
  });
  return { ui, calls, attachments };
}

function openPreview(ui, file) {
  ui.releaseHistoryImage();
  ui.sheet = 'historyImage';
  ui.featureSheetVisible = true;
  ui.sheetDismissing = false;
  ui.historyImageOwner = ui.composerKey;
  ui.historyImageGeneration = ui.connectGeneration;
  ui.historyImageFile = file;
  ui.historyImageTicket++;
  ui.historyImageUri = 'data:image/png;base64,AAAA';
  return ui.historyImageInsertSink();
}

function switchSession(ui, sessionId, draft) {
  if (ui.composerKey.length > 0 && ui.sessionInput.text.length > 0) {
    ui.sessionDrafts.set(ui.composerKey, ui.sessionInput);
  }
  ui.composerKey = `5:${ui.composerHost}:${sessionId}`;
  ui.composerSession = sessionId;
  ui.sessionInput = draft;
  ui.hub.selectedSessionId = sessionId;
  ui.snap.selectedSessionId = sessionId;
}

function verifyReplay(source) {
  const Shell = compile(source);
  const fileA = { name: 'a.png', mediaType: 'image/png', previewable: true };
  const fileB = { name: 'b.png', mediaType: 'image/png', previewable: true };

  {
    const { ui, calls } = fixture(Shell);
    const original = openPreview(ui, undefined);
    assert.equal(original('没有附件或工作区图片'), false);
    ui.historyPictureName='figure.png';
    const fromPicture=ui.historyImageInsertSink();
    ui.sessionInput=new FakeDraft('原草稿');
    assert.equal(fromPicture('读取文字'),true);
    assert.equal(ui.sessionInput.text,'原草稿\n读取文字');
    assert.equal(calls.sends,0);
    assert.equal(calls.copies,0);
    openPreview(ui,fileB);
    assert.equal(fromPicture('过期文字'),false);
  }

  // 非空草稿换行追加，保留原文字、附件和光标同步；成功后由父级关闭浮窗并返回 true。
  {
    const { ui, calls, attachments } = fixture(Shell);
    ui.sessionInput = new FakeDraft('已有第一行');
    const sink = openPreview(ui, fileA);
    const attachmentRef = ui.snap.attachments;
    assert.equal(sink('识别第一行\n识别第二行'), true);
    assert.equal(ui.sessionInput.text, '已有第一行\n识别第一行\n识别第二行');
    assert.equal(ui.sessionInput.version, 1);
    assert.equal(ui.sessionInput.caret, ui.sessionInput.text.length);
    assert.equal(ui.sessionInput.caretPending, true);
    assert.equal(calls.sync, 1);
    assert.equal(calls.close, 1);
    assert.equal(calls.sends, 0);
    assert.equal(calls.copies, 0);
    assert.equal(ui.sheet, '');
    assert.equal(ui.featureSheetVisible, false);
    assert.equal(ui.historyImageFile, undefined);
    assert.equal(ui.snap.attachments, attachmentRef, '附件数组不得被替换或清空');
    assert.equal(ui.snap.attachments.length, 1);
    assert.equal(ui.homeInput.text, '首页草稿');
    // 顺序重复点击：第二次必须拒绝且不重复追加、不重复关闭。
    assert.equal(sink('识别第一行\n识别第二行'), false);
    assert.equal(ui.sessionInput.text, '已有第一行\n识别第一行\n识别第二行');
    assert.equal(ui.sessionInput.version, 1);
    assert.equal(calls.sync, 1);
    assert.equal(calls.close, 1);
  }

  // 空草稿直接写入不加前导换行；已以换行结尾的草稿不重复补换行；原文原样保留。
  {
    const { ui, calls } = fixture(Shell);
    ui.sessionInput = new FakeDraft('');
    const sink = openPreview(ui, fileA);
    assert.equal(sink('  原样\n文本  '), true);
    assert.equal(ui.sessionInput.text, '  原样\n文本  ');
    assert.equal(calls.sync, 1);
    assert.equal(calls.close, 1);
  }
  {
    const { ui } = fixture(Shell);
    ui.sessionInput = new FakeDraft('已有\n');
    const sink = openPreview(ui, fileA);
    assert.equal(sink('识别'), true);
    assert.equal(ui.sessionInput.text, '已有\n识别');
  }

  // 空串与无文字不可用返回 false，保持浮窗与草稿不变，之后仍可正常插入。
  {
    const { ui, calls } = fixture(Shell);
    ui.sessionInput = new FakeDraft('草稿');
    const sink = openPreview(ui, fileA);
    const ticketBefore = ui.historyImageTicket;
    assert.equal(sink(''), false);
    assert.equal(ui.sessionInput.text, '草稿');
    assert.equal(ui.sheet, 'historyImage');
    assert.equal(ui.historyImageFile, fileA);
    assert.equal(ui.historyImageTicket, ticketBefore);
    assert.equal(calls.sync, 0);
    assert.equal(calls.close, 0);
    assert.equal(sink('有效'), true);
    assert.equal(ui.sessionInput.text, '草稿\n有效');
  }

  // 跨会话：切换到别的会话后，旧图片回调迟到不得写入当前会话或旧会话，草稿严格隔离。
  {
    const { ui, calls } = fixture(Shell);
    const draftA = new FakeDraft('A 会话草稿');
    const draftB = new FakeDraft('B 会话草稿');
    ui.sessionInput = draftA;
    const sink = openPreview(ui, fileA);
    switchSession(ui, 'sess-b', draftB);
    assert.equal(sink('不应写入'), false);
    assert.equal(draftB.text, 'B 会话草稿');
    assert.equal(draftA.text, 'A 会话草稿');
    assert.equal(ui.sessionDrafts.get('5:host-a:sess-a'), draftA);
    assert.equal(ui.homeInput.text, '首页草稿');
    assert.equal(calls.sync, 0);
    assert.equal(calls.close, 0);
    assert.equal(calls.sends, 0);
    assert.equal(ui.sheet, 'historyImage');
  }

  // 各上下文守卫：逐一破坏会话字段、主机、代际、Hub 选中态、浮窗、活跃态与忙碌态，均返回 false 且不写草稿。
  {
    const check = (label, mutate) => {
      const { ui, calls } = fixture(Shell);
      ui.sessionInput = new FakeDraft('受保护草稿');
      const sink = openPreview(ui, fileA);
      const ticketBefore = ui.historyImageTicket;
      mutate(ui);
      assert.equal(sink(label), false, label + ' 应拒绝');
      assert.equal(ui.sessionInput.text, '受保护草稿', label + ' 不得改写草稿');
      assert.equal(ui.historyImageTicket, ticketBefore, label + ' 不得消费票据');
      assert.equal(calls.sync, 0, label + ' 不得同步输入框');
      assert.equal(calls.close, 0, label + ' 不得关闭浮窗');
      assert.equal(calls.sends, 0, label + ' 不得发送');
      assert.equal(calls.copies, 0, label + ' 不得复制');
    };
    check('仅会话字段', (ui) => { ui.composerSession = 'sess-b'; });
    check('仅 composerKey', (ui) => { ui.composerKey = '5:host-a:sess-b'; });
    check('主机切换', (ui) => { ui.composerHost = 'host-b'; });
    check('activeHost 切换', (ui) => { ui.activeHostId = 'host-b'; });
    check('连接代际', (ui) => { ui.connectGeneration++; });
    check('Hub 已选其他会话', (ui) => { ui.hub.selectedSessionId = 'sess-other'; });
    check('快照已选其他会话', (ui) => { ui.snap.selectedSessionId = 'sess-other'; });
    check('浮窗切换', (ui) => { ui.sheet = 'files'; });
    check('详情关闭', (ui) => { ui.detailOpen = false; });
    check('应用非活跃', (ui) => { ui.active = false; });
    check('连接忙碌', (ui) => { ui.connectBusy = true; });
    check('发送中', (ui) => { ui.sending = true; });
    check('听写中', (ui) => { ui.dictating = true; });
    check('系统选择器', (ui) => { ui.systemPickerActive = true; });
    check('附件处理', (ui) => { ui.attachBusy = true; });
    check('首页附件处理', (ui) => { ui.homeAttachBusy = true; });
  }

  // 上下文恢复不复活已失效的重复点击后的后续状态：同一回调仅在上下文仍一致时可成功一次。
  {
    const { ui, calls } = fixture(Shell);
    ui.sessionInput = new FakeDraft('受保护草稿');
    const sink = openPreview(ui, fileA);
    ui.composerSession = 'sess-b';
    assert.equal(sink('跨会话'), false);
    assert.equal(ui.sessionInput.text, '受保护草稿');
    assert.equal(ui.sheet, 'historyImage');
    assert.equal(calls.close, 0);
    ui.composerSession = 'sess-a';
    assert.equal(sink('恢复后插入'), true);
    assert.equal(ui.sessionInput.text, '受保护草稿\n恢复后插入');
    assert.equal(calls.sync, 1);
    assert.equal(calls.close, 1);
  }

  // 迟到与重开：重试/重新打开后旧票据与旧图片回调全部失效，不能污染新预览或新草稿。
  {
    const { ui, calls } = fixture(Shell);
    ui.sessionInput = new FakeDraft('新会话草稿');
    const oldSink = openPreview(ui, fileA);
    const oldTicket = ui.historyImageTicket;
    // 模拟重试：同一浮窗内重新请求，票据递增。
    ui.historyImageTicket++;
    const retrySink = ui.historyImageInsertSink();
    assert.equal(oldSink('旧票据迟到'), false);
    assert.equal(ui.sessionInput.text, '新会话草稿');
    assert.equal(ui.historyImageTicket, oldTicket + 1);
    assert.equal(retrySink('重试后成功'), true);
    assert.equal(ui.sessionInput.text, '新会话草稿\n重试后成功');
    assert.equal(calls.sync, 1);

    // 关闭并重新打开另一张图片后，旧回调迟到不能关闭新浮窗、不能写入新草稿。
    const sinkOldImage = openPreview(ui, fileA);
    calls.close = 0;
    calls.sync = 0;
    const draft = new FakeDraft('第二张前草稿');
    switchSession(ui, 'sess-c', draft);
    const sinkNewImage = openPreview(ui, fileB);
    const ticketNew = ui.historyImageTicket;
    assert.equal(sinkOldImage('旧图迟到'), false);
    assert.equal(draft.text, '第二张前草稿');
    assert.equal(ui.sheet, 'historyImage');
    assert.equal(ui.historyImageTicket, ticketNew);
    assert.equal(ui.historyImageFile, fileB);
    assert.equal(calls.close, 0);
    assert.equal(calls.sync, 0);
    assert.equal(sinkNewImage('新图文本'), true);
    assert.equal(draft.text, '第二张前草稿\n新图文本');
    assert.equal(calls.close, 1);
    // 新图片成功后的再次迟到旧回调仍拒绝。
    assert.equal(sinkOldImage('更晚迟到'), false);
    assert.equal(draft.text, '第二张前草稿\n新图文本');
  }

  // 防重复：同步输入框重入触发第二次插入必须被进行中标记拦截，只追加一次。
  {
    const { ui, calls } = fixture(Shell);
    ui.sessionInput = new FakeDraft('原草稿');
    const sink = openPreview(ui, fileA);
    let reentrant = null;
    ui.onSync = () => {
      reentrant = sink('重复文本');
    };
    assert.equal(sink('一次文本'), true);
    assert.equal(reentrant, false);
    assert.equal(ui.sessionInput.text, '原草稿\n一次文本');
    assert.equal(ui.sessionInput.version, 1);
    assert.equal(calls.sync, 1);
    assert.equal(calls.close, 1);
  }

  // 不同会话草稿隔离：在 A 插入只写 A，B 与首页草稿保持不变，切回 A 仍保留完整内容。
  {
    const { ui } = fixture(Shell);
    const draftA = new FakeDraft('A 原稿');
    const draftB = new FakeDraft('B 原稿');
    ui.sessionInput = draftA;
    ui.sessionDrafts.set('5:host-a:sess-b', draftB);
    const sink = openPreview(ui, fileA);
    assert.equal(sink('A 识别'), true);
    assert.equal(draftA.text, 'A 原稿\nA 识别');
    assert.equal(draftB.text, 'B 原稿');
    assert.equal(ui.sessionDrafts.get('5:host-a:sess-b'), draftB);
    assert.equal(ui.homeInput.text, '首页草稿');
  }
}

function verify(source) {
  verifyStatic(source);
  verifyReplay(source);
}

verify(shellSource);

if (process.argv.includes('--self-test')) {
  const mutations = [
    ['wire', '          onInsertText: this.historyImageInsertSink()', '          onInsertText: (): boolean => true'],
    ['historyImageInsertSink', '    const ticket: number = this.historyImageTicket;', '    const ticket: number = 0;'],
    ['historyImageInsertSink', '    const owner: string = this.historyImageOwner;', "    const owner: string = '';"],
    ['historyImageInsertSink', '    const generation: number = this.historyImageGeneration;', '    const generation: number = -1;'],
    ['historyImageInsertSink', '    const host: string = this.composerHost;', "    const host: string = '';"],
    ['historyImageInsertSink', '    const session: string = this.composerSession;', "    const session: string = '';"],
    ['historyImageInsertSink', '    const connection: number = this.connectGeneration;', '    const connection: number = 0;'],
    ['historyImageInsertSink', '      return this.insertHistoryImageText(text, ticket, file, owner, generation, host, session, connection);',
      '      return this.insertHistoryImageText(text, this.historyImageTicket, this.historyImageFile, owner, generation, host, session, connection);'],
    ['insertHistoryImageText', '(file === undefined && !this.historyPictureName)', 'file === undefined'],
    ['insertHistoryImageText', '    if (this.historyImageInserting || text.length === 0 || (file === undefined && !this.historyPictureName)',
      '    if (text.length === 0 || (file === undefined && !this.historyPictureName)'],
    ['insertHistoryImageText', '    if (this.historyImageInserting || text.length === 0 || (file === undefined && !this.historyPictureName)',
      '    if (this.historyImageInserting || (file === undefined && !this.historyPictureName)'],
    ['insertHistoryImageText', '      || ticket !== this.historyImageTicket || this.historyImageFile !== file',
      '      || this.historyImageFile !== file'],
    ['insertHistoryImageText', '      || ticket !== this.historyImageTicket || this.historyImageFile !== file',
      '      || ticket !== this.historyImageTicket'],
    ['insertHistoryImageText', '      || this.historyImageOwner !== owner || this.historyImageGeneration !== generation\n', ''],
    ['insertHistoryImageText', '      || this.historyImageOwner !== owner || this.historyImageGeneration !== generation\n',
      '      || this.historyImageOwner !== owner\n'],
    ['insertHistoryImageText', '      || host !== this.composerHost || session !== this.composerSession || connection !== this.connectGeneration\n', ''],
    ['insertHistoryImageText', '      || host !== this.composerHost || session !== this.composerSession || connection !== this.connectGeneration\n',
      '      || host !== this.composerHost || session !== this.composerSession\n'],
    ['insertHistoryImageText', '      || host !== this.composerHost || session !== this.composerSession || connection !== this.connectGeneration\n',
      '      || host !== this.composerHost || connection !== this.connectGeneration\n'],
    ['insertHistoryImageText', "      || this.activeHostId !== host || this.sheet !== 'historyImage'\n", ''],
    ['insertHistoryImageText', "      || this.activeHostId !== host || this.sheet !== 'historyImage'\n", "      || this.activeHostId !== host\n"],
    ['insertHistoryImageText', "      || this.activeHostId !== host || this.sheet !== 'historyImage'\n", "      || this.sheet !== 'historyImage'\n"],
    ['insertHistoryImageText', '      || !this.historyImageCurrent(owner, generation) || this.sending || this.connectBusy',
      '      || this.sending || this.connectBusy'],
    ['insertHistoryImageText', '      || !this.historyImageCurrent(owner, generation) || this.sending || this.connectBusy',
      '      || !this.historyImageCurrent(owner, generation) || this.connectBusy'],
    ['insertHistoryImageText', '      || this.systemPickerActive || this.attachBusy || this.homeAttachBusy || this.dictationActive()) {',
      '      || this.attachBusy || this.homeAttachBusy || this.dictationActive()) {'],
    ['insertHistoryImageText', '    const draft: MobileTextDraft = this.sessionInput;', '    const draft: MobileTextDraft = this.homeInput;'],
    ['insertHistoryImageText', "    const separator: string = current.length > 0 && !current.endsWith('\\n') ? '\\n' : '';",
      "    const separator: string = '';"],
    ['insertHistoryImageText', '      draft.edit(next);', '      draft.edit(text);'],
    ['insertHistoryImageText', '      draft.caret = next.length;\n      this.syncEditor();', '      this.syncEditor();'],
    ['insertHistoryImageText', '      draft.caret = next.length;\n      this.syncEditor();', '      draft.caret = next.length;'],
    ['insertHistoryImageText', '    this.historyImageInserting = true;', '    this.historyImageInserting = false;'],
    ['insertHistoryImageText', '    this.dismissHistoryImage();\n    return true;', '    return true;'],
    ['insertHistoryImageText', '      return false;\n    }\n    const draft: MobileTextDraft = this.sessionInput;',
      '      return true;\n    }\n    const draft: MobileTextDraft = this.sessionInput;']
  ];
  for (const [target, from, to] of mutations) {
    let mutant = '';
    if (target === 'wire') {
      mutant = shellSource.replace(from, to);
      assert.notEqual(mutant, shellSource, '变异未命中：' + from);
    } else {
      const original = method(shellSource, target);
      assert.ok(original.includes(from), '变异未命中方法 ' + target + '：' + from);
      const changed = original.replace(from, to);
      assert.notEqual(changed, original);
      mutant = shellSource.replace(original, changed);
      assert.notEqual(mutant, shellSource);
    }
    assert.throws(() => verify(mutant), /AssertionError|Error/, '未捕获变异：' + target + ' / ' + from);
  }
}

console.log('PASS 历史图片 OCR 插入草稿的票据/图片/会话/主机/代际守卫与跨会话、迟到、重复、草稿隔离回归');