#!/usr/bin/env node
/** 历史图片 OCR 文本插入会话草稿：源接线、过期守卫与隔离异步回放回归（纯内存桩，不触碰设备/网络/真实数据）。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = (rel) => readFileSync(new URL('../' + rel, import.meta.url), 'utf8');
const shellSource = read('phone/src/main/ets/mobile/MobileShell.ets');
const sentSource = read('phone/src/main/ets/mobile/MobileSentDocument.ets');
const ocrSource = read('platform/src/main/ets/system/OcrService.ets');
const hubSource = read('appstate/src/main/ets/store/SessionHub.ets');

/** 模型识别边界：端侧 OCR 绝不联网或自动进入提示词；发送只带原件回执，识别文字需用户显式插入草稿。 */
function verifyRecognitionBoundary(ocr, hub) {
  for (const token of ['@kit.CoreVisionKit', 'textRecognition.recognizeText(vision)', 'recognizeDataUrl']) {
    assert.ok(ocr.includes(token), '端侧 OCR 实现缺少 ' + token);
  }
  for (const banned of ['http', 'fetch(', 'WebSocket', 'upload', 'hilog', 'console.', 'preferences', 'writeFile']) {
    assert.ok(!ocr.includes(banned), '端侧 OCR 不得联网、上传或记录：' + banned);
  }
  const sendNow = method(hub, 'sendPromptNow');
  for (const part of ['const content: PromptContentPart[] = [textPart(text)];',
    'content.push(filePart(files[i].receiptId));', 'promptPayload(requestId, sessionId, mode, content, \'\')']) {
    assert.ok(sendNow.includes(part), '发送内容只能由文本与原件回执组成，缺少 ' + part);
  }
  assert.ok(!/ocr|Ocr|recognize/i.test(sendNow), '发送路径不得夹带端侧 OCR 文本或调用');
  const attach = method(hub, 'attachLocalFile');
  assert.ok(attach.includes('result = await this.conn.uploadImage(agentId, name, mediaType, base64, bytes);') ||
    attach.includes('result = await this.conn.uploadImage(agentId, name, mediaType, base64, bytes);'),
    '本机图片上传需直接发送原始字节');
  assert.ok(!/ocr|Ocr|recognize/i.test(attach), '附件上传不得混入 OCR 文本');
}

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
  assert.match(wire[0], /readOnly:\s*this\.snap\.subagentReadOnly \|\| !!this\.snap\.subagentParentId \|\|/);
  assert.match(wire[0], /ocrOpen:\s*this\.panelPage === 'historyImageOcr'/);
  assert.match(wire[0], /onOcrChange:\s*this\.historyImageOcr\(\)/);
  assert.match(wire[0], /onDecodeFailed:\s*\(\): void => \{ this\.onHistoryImageDecodeFailed\(\); \}/);
  assert.match(wire[0], /onInsertText:\s*this\.historyImageInsertSink\(\)/);
  const sentWire = source.match(/MobileSentDocument\(\{[\s\S]*?\}\)/);
  assert.ok(sentWire, '未找到 MobileSentDocument 接线');
  assert.match(sentWire[0], /readOnly:/);
  assert.match(sentWire[0], /ocrOpen:\s*this\.panelPage === 'sentDocumentOcr'/);
  assert.match(sentWire[0], /onOcrChange:\s*this\.sentDocumentOcr\(\)/);
  const sentImageWire = sentSource.match(/MobileHistoryImage\(\{[\s\S]*?\}\)/);
  assert.ok(sentImageWire, '待发图片未接入 MobileHistoryImage');
  assert.match(sentSource, /@Prop ocrOpen: boolean = false;/);
  assert.match(sentSource, /onOcrChange: \(open: boolean\) => void =/);
  assert.match(sentImageWire[0], /readOnly:\s*this\.readOnly/);
  assert.match(sentImageWire[0], /ocrOpen:\s*this\.ocrOpen/);
  assert.match(sentImageWire[0], /onOcrChange:\s*this\.onOcrChange/);
  const historyOcr = method(source, 'historyImageOcr');
  for (const part of ['this.historyImageTicket', 'this.historyImageOwner', 'this.historyImageGeneration',
    'this.composerHost', 'this.composerSession', 'this.activeHostId !== host',
    '!this.historyImageCurrent(owner, generation)', "this.panelPage = open ? 'historyImageOcr' : ''"]) {
    assert.ok(historyOcr.includes(part), '历史图片 OCR 回调绑定缺少 ' + part);
  }
  const sentOcr = method(source, 'sentDocumentOcr');
  for (const part of ['this.sentDocumentTicket', 'this.sentDocument', 'this.composerHost', 'this.composerSession',
    'this.connectGeneration', 'document.current()', "this.panelPage = open ? 'sentDocumentOcr' : ''"]) {
    assert.ok(sentOcr.includes(part), '待发图片 OCR 回调绑定缺少 ' + part);
  }
  const pictureNav = method(source, 'officePictureNavigator');
  for (const part of ['!this.featureSheetVisible', 'this.sheetDismissing', 'this.pendingSheetVisible',
    '!this.appForegroundActive', 'this.sentDocument !== item', '!item.current()',
    'host !== this.composerHost', 'session !== this.composerSession', 'connection !== this.connectGeneration',
    'this.activeHostId !== host', 'ticket !== this.fileOpenTicket', 'this.snap.filePreview !== file',
    'this.hub.snapshot().filePreview !== file', 'this.messageSessionCurrent(owner, generation)',
    'this.panelPage = page;']) {
    assert.ok(pictureNav.includes(part), '插图页面导航守卫缺少 ' + part);
  }
  assert.equal((source.match(/onPicturePage:\s*this\.officePictureNavigator\(/g) || []).length, 2,
    '工作区与待发/已发文档均需绑定 officePictureNavigator');
  assert.match(source, /if \(!home && \(this\.snap\.subagentReadOnly \|\| this\.snap\.subagentParentId \|\| this\.archiveSendBlocked\(\)\)\) \{/);
  const apply = method(source, 'applySnapshot');
  assert.ok(apply.includes('!this.sentDocument || !this.sentDocument.current()'), '快照同步需关闭失效的待发预览');
  assert.match(source, /if \(this\.sheet === 'sentDocument' && this\.sentDocument && !this\.sentDocument\.current\(\)\) \{\s*this\.closeSheet\(\);\s*\}/);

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
  assert.match(insert, /if \(this\.snap\.subagentReadOnly \|\| this\.snap\.subagentParentId \|\| this\.archiveSendBlocked\(\)\) \{\s*return false;\s*\}/);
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
  const names = ['messageSessionCurrent', 'archiveBlockStateFor', 'archiveSendBlocked',
    'historyImageCurrent', 'historyImageOcr', 'sentDocumentOcr', 'officePictureNavigator',
    'releaseHistoryImage', 'dismissHistoryImage', 'historyImageInsertSink', 'insertHistoryImageText',
    'presentDraftDocument', 'removeAttachment'];
  const code = ['class Shell {', ...names.map((name) => method(source, name)), '}', 'Shell'].join('\n');
  return runInNewContext(stripTypeScriptTypes(code), {});
}

function fixture(Shell) {
  const ui = new Shell();
  const calls = { sync: 0, close: 0, sends: 0, copies: 0, snapshot: 0 };
  const hub = {
    selectedSessionId: 'sess-a',
    archivedSessionIds: [],
    sessions: [],
    snapshot() {
      calls.snapshot++;
      return { selectedSessionId: this.selectedSessionId, archivedSessionIds: this.archivedSessionIds,
        sessions: this.sessions };
    },
    sendPrompt() { calls.sends++; return Promise.resolve(); },
    copyText() { calls.copies++; },
    pending: true,
    removeAttachment() { this.pending = false; }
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
    panelPage: '',
    featureSheetVisible: false,
    sheetDismissing: false,
    pendingSheetVisible: false,
    appForegroundActive: true,
    fileOpenTicket: 3,
    filesOwner: '5:host-a:sess-a',
    filesGeneration: 7,
    notice: '',
    editorRevision: 0,
    sessionHasText: false,
    sessionInput: new FakeDraft(''),
    homeInput: new FakeDraft('首页草稿'),
    sessionDrafts: new Map(),
    snap: { attachments, selectedSessionId: 'sess-a', archivedSessionIds: [], sessions: [] },
    sentDocumentTicket: 0,
    sentDocument: undefined,
    historyImageTicket: 0,
    historyImageFile: undefined,
    historyImageOwner: '',
    historyImageGeneration: -1,
    historyImageUri: '',
    historyImageLoading: false,
    historyImageFailed: false,
    historyImageInserting: false,
    onSync: undefined,
    showSheet(name) { this.sheet = name; },
    editHomeInput(text) { this.homeInput.text = text; },
    editSessionInput(text) { this.sessionInput.text = text; },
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
  ui.panelPage = '';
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

  // 只读会话、子代理与归档在动作执行前重验：隐藏之外仍拒绝写入，恢复后可插入。
  for (const [label, mutate, restore] of [
    ['只读会话', (ui) => { ui.snap.subagentReadOnly = true; }, (ui) => { ui.snap.subagentReadOnly = false; }],
    ['子代理父级', (ui) => { ui.snap.subagentParentId = 'parent'; }, (ui) => { ui.snap.subagentParentId = undefined; }],
    ['快照已归档', (ui) => { ui.snap.archivedSessionIds = ['sess-a']; }, (ui) => { ui.snap.archivedSessionIds = []; }],
    ['Hub 已归档', (ui) => { ui.hub.archivedSessionIds = ['sess-a']; }, (ui) => { ui.hub.archivedSessionIds = []; }]
  ]) {
    const { ui, calls } = fixture(Shell);
    ui.sessionInput = new FakeDraft('受保护草稿');
    const sink = openPreview(ui, fileA);
    mutate(ui);
    assert.equal(sink(label), false, label + ' 应拒绝插入');
    assert.equal(ui.sessionInput.text, '受保护草稿');
    assert.equal(ui.sheet, 'historyImage');
    assert.equal(calls.sync, 0);
    assert.equal(calls.close, 0);
    restore(ui);
    assert.equal(sink('恢复后插入'), true, label + ' 恢复后仍可插入');
    assert.equal(ui.sessionInput.text, '受保护草稿\n恢复后插入');
  }

  // OCR 回调绑定页面票据、会话与主机：旧回调不得改写重开后的 panelPage。
  {
    const { ui } = fixture(Shell);
    openPreview(ui, fileA);
    const first = ui.historyImageOcr();
    first(true);
    assert.equal(ui.panelPage, 'historyImageOcr');
    ui.composerHost = 'host-b';
    first(false);
    assert.equal(ui.panelPage, 'historyImageOcr');
    ui.composerHost = 'host-a';
    first(false);
    assert.equal(ui.panelPage, '');
    first(true);
    assert.equal(ui.panelPage, 'historyImageOcr');
    openPreview(ui, fileB);
    const second = ui.historyImageOcr();
    first(true);
    assert.equal(ui.panelPage, '', '重开前的旧回调不得打开新 OCR 子页');
    second(true);
    assert.equal(ui.panelPage, 'historyImageOcr');
    ui.composerSession = 'sess-b';
    second(false);
    assert.equal(ui.panelPage, 'historyImageOcr', '会话变化后旧回调失效');
    ui.composerSession = 'sess-a';
    second(false);
    assert.equal(ui.panelPage, '');
  }
  {
    const { ui } = fixture(Shell);
    ui.sheet = 'sentDocument';
    ui.featureSheetVisible = true;
    ui.sentDocumentTicket = 1;
    ui.sentDocument = { current: () => true };
    const oldCb = ui.sentDocumentOcr();
    oldCb(true);
    assert.equal(ui.panelPage, 'sentDocumentOcr');
    ui.composerSession = 'sess-b';
    oldCb(false);
    assert.equal(ui.panelPage, 'sentDocumentOcr');
    ui.composerSession = 'sess-a';
    ui.connectGeneration++;
    oldCb(false);
    assert.equal(ui.panelPage, 'sentDocumentOcr');
    ui.connectGeneration--;
    oldCb(false);
    assert.equal(ui.panelPage, '');
    const stale = ui.sentDocumentOcr();
    ui.sentDocumentTicket = 2;
    const live = { current: () => true };
    ui.sentDocument = live;
    stale(true);
    assert.equal(ui.panelPage, '', '重开前的旧回调不得打开新 OCR 子页');
    const cur = ui.sentDocumentOcr();
    cur(true);
    assert.equal(ui.panelPage, 'sentDocumentOcr');
    live.current = () => false;
    cur(false);
    assert.equal(ui.panelPage, 'sentDocumentOcr', '待发附件移除后旧回调失效');
  }

  // 待发图片预览：首页不受后台会话归档/只读影响；会话在动作执行前重验归档与只读。
  {
    const { ui, calls } = fixture(Shell);
    ui.snap.archivedSessionIds = ['sess-a'];
    ui.snap.subagentReadOnly = true;
    ui.homeInput = new FakeDraft('首页原稿');
    ui.presentDraftDocument('home.png', 3, true, () => true, async () => undefined, 'image/png');
    assert.equal(ui.sentDocument.image, true);
    assert.equal(ui.sentDocument.insert('首页识别'), true);
    assert.equal(ui.homeInput.text, '首页原稿\n首页识别');
    assert.equal(ui.sheet, '');
    assert.equal(calls.close, 1);
  }
  {
    const { ui, calls } = fixture(Shell);
    ui.presentDraftDocument('sess.png', 3, false, () => true, async () => undefined, 'image/png');
    const doc = ui.sentDocument;
    ui.snap.archivedSessionIds = ['sess-a'];
    assert.equal(doc.insert('已归档'), false);
    assert.equal(ui.sessionInput.text, '');
    assert.equal(ui.sheet, 'sentDocument');
    ui.snap.archivedSessionIds = [];
    ui.snap.subagentReadOnly = true;
    assert.equal(doc.insert('只读'), false);
    assert.equal(ui.sessionInput.text, '');
    ui.snap.subagentReadOnly = false;
    assert.equal(doc.insert('会话识别'), true);
    assert.equal(ui.sessionInput.text, '会话识别');
    assert.equal(calls.close, 1);
  }
  // 预览中的待发附件被移除后关闭失效浮窗，旧操作随之失效。
  {
    const { ui, calls } = fixture(Shell);
    ui.hub.pending = true;
    ui.presentDraftDocument('pending.png', 3, false, () => ui.hub.pending, async () => undefined, 'image/png');
    assert.equal(ui.sheet, 'sentDocument');
    ui.removeAttachment('r1');
    assert.equal(ui.sheet, '', '待发附件移除后必须关闭失效预览');
    assert.equal(calls.close, 1);
    assert.equal(ui.sentDocument.insert('迟到'), false);
  }

  // 插图页面导航：OCR 与返回只作用于当前文档/会话/主机/连接代际；迟到回调不得覆盖新子页。
  {
    const { ui } = fixture(Shell);
    ui.sheet = 'sentDocument';
    ui.featureSheetVisible = true;
    const live = { current: () => true };
    ui.sentDocument = live;
    const oldNav = ui.officePictureNavigator(true);
    oldNav('officePicture');
    assert.equal(ui.panelPage, 'officePicture');
    oldNav('officeOcr');
    assert.equal(ui.panelPage, 'officeOcr');
    oldNav('bogus');
    assert.equal(ui.panelPage, 'officeOcr', '非法页面不改变当前子页');
    ui.composerHost = 'host-b';
    oldNav('');
    assert.equal(ui.panelPage, 'officeOcr', '主机变化后旧回调失效');
    ui.composerHost = 'host-a';
    ui.composerSession = 'sess-b';
    oldNav('');
    assert.equal(ui.panelPage, 'officeOcr', '会话变化后旧回调失效');
    ui.composerSession = 'sess-a';
    ui.connectGeneration++;
    oldNav('');
    assert.equal(ui.panelPage, 'officeOcr', '连接代际变化后旧回调失效');
    ui.connectGeneration--;
    live.current = () => false;
    oldNav('');
    assert.equal(ui.panelPage, 'officeOcr', '附件移除后旧回调失效');
    live.current = () => true;
    ui.appForegroundActive = false;
    oldNav('');
    assert.equal(ui.panelPage, 'officeOcr', '退后台后旧回调失效');
    ui.appForegroundActive = true;
    oldNav('');
    assert.equal(ui.panelPage, '', '当前文档恢复后可返回');
    const oldDocNav = ui.officePictureNavigator(true);
    ui.sentDocument = { current: () => true };
    oldDocNav('officeOcr');
    assert.equal(ui.panelPage, '', '重开其他文档后旧回调不得打开子页');
    ui.officePictureNavigator(true)('officeOcr');
    assert.equal(ui.panelPage, 'officeOcr', '当前新文档可正常进入 OCR 子页');
  }
  {
    const { ui } = fixture(Shell);
    ui.sheet = 'files';
    ui.featureSheetVisible = true;
    const file = { path: 'docs/a.docx' };
    ui.snap.filePreview = file;
    ui.hub.snapshot = () => ({ selectedSessionId: 'sess-a', filePreview: file });
    const nav = ui.officePictureNavigator(false);
    nav('officePicture');
    assert.equal(ui.panelPage, 'officePicture');
    nav('officeOcr');
    assert.equal(ui.panelPage, 'officeOcr');
    ui.fileOpenTicket++;
    nav('');
    assert.equal(ui.panelPage, 'officeOcr', '预览票据变化后旧回调失效');
    const current = ui.officePictureNavigator(false);
    current('');
    assert.equal(ui.panelPage, '', '当前预览可返回图片页');
    current('officeOcr');
    assert.equal(ui.panelPage, 'officeOcr');
    ui.snap.filePreview = { path: 'docs/b.docx' };
    current('');
    assert.equal(ui.panelPage, 'officeOcr', '切换文件后旧回调失效');
    ui.snap.filePreview = file;
    ui.snap.selectedSessionId = 'sess-b';
    current('');
    assert.equal(ui.panelPage, 'officeOcr', '切换会话后旧回调失效');
  }
}

function verify(source) {
  verifyStatic(source);
  verifyReplay(source);
}

verify(shellSource);
verifyRecognitionBoundary(ocrSource, hubSource);

if (process.argv.includes('--self-test')) {
  const boundaryMutations = [
    ['ocr', 'textRecognition.recognizeText(vision)', 'textRecognition.recognizeText(vision); fetch("https://example.invalid")'],
    ['ocr', 'const value: string = data.value ?? \'\';', 'const value: string = data.value ?? \'\'; // hilog'],
    ['hub', 'content.push(filePart(files[i].receiptId));', 'content.push(filePart(files[i].receiptId)); // ocr']
  ];
  for (const [target, from, to] of boundaryMutations) {
    const source = target === 'ocr' ? ocrSource : hubSource;
    assert.ok(source.includes(from), '边界变异未命中：' + from);
    const mutant = source.replace(from, to);
    assert.throws(() => verifyRecognitionBoundary(target === 'ocr' ? mutant : ocrSource, target === 'hub' ? mutant : hubSource),
      assert.AssertionError, '未捕获边界变异：' + from);
  }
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
      '      return true;\n    }\n    const draft: MobileTextDraft = this.sessionInput;'],
    ['insertHistoryImageText', '    if (this.snap.subagentReadOnly || this.snap.subagentParentId || this.archiveSendBlocked()) {',
      '    if (false) {'],
    ['historyImageOcr', "      this.panelPage = open ? 'historyImageOcr' : '';", "      this.panelPage = '';"],
    ['sentDocumentOcr', "      this.panelPage = open ? 'sentDocumentOcr' : '';", "      this.panelPage = '';"],
    ['historyImageOcr', '    const ticket: number = this.historyImageTicket;', '    const ticket: number = 0;'],
    ['sentDocumentOcr', '    const ticket: number = this.sentDocumentTicket;', '    const ticket: number = 0;'],
    ['officePictureNavigator', '        if (!item || this.sheet !== \'sentDocument\' || this.sentDocument !== item || !item.current() ||',
      '        if (!item || this.sheet !== \'sentDocument\' || this.sentDocument !== item ||'],
    ['officePictureNavigator', '      if (!this.featureSheetVisible || this.sheetDismissing || this.pendingSheetVisible || !this.appForegroundActive ||',
      '      if (!this.featureSheetVisible || this.sheetDismissing || this.pendingSheetVisible ||'],
    ['officePictureNavigator', '          host !== this.composerHost || session !== this.composerSession || connection !== this.connectGeneration ||',
      '          host !== this.composerHost ||'],
    ['officePictureNavigator', '      this.panelPage = page;', '      this.panelPage = \'\';'],
    ['presentDraftDocument', '        if (!home && (this.snap.subagentReadOnly || this.snap.subagentParentId || this.archiveSendBlocked())) {',
          '        if (false) {'],
    ['removeAttachment', "    if (this.sheet === 'sentDocument' && this.sentDocument && !this.sentDocument.current()) {\n      this.closeSheet();\n    }\n", '']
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