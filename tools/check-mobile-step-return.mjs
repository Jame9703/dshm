#!/usr/bin/env node
/** 手机工作步骤浮窗返回门禁：静态接线守卫 + 隔离 VM 回放 MobileShell 工具详情→子浮层的一次性返回状态机，不连接 Host、设备或网络。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8').replaceAll('\r', '');
const shell = read('phone/src/main/ets/mobile/MobileShell.ets');
const DismissReason = { PRESS_BACK: 'PRESS_BACK', SLIDE_DOWN: 'SLIDE_DOWN', TOUCH_OUTSIDE: 'TOUCH_OUTSIDE' };
const itemA = { id: 'a', kind: 'tool', toolOutput: 'RAW A' };
const itemB = { id: 'b', kind: 'tool', toolOutput: 'RAW B' };
const page = { path: 'docs/a.docx', name: 'a.docx' };
const todoModel = [
  read('connection/src/main/ets/protocol/JsonValue.ets'),
  read('phone/src/main/ets/mobile/MobileSecretDisplay.ets'),
  read('phone/src/main/ets/mobile/MobileTodoHistory.ets')
].join('\n').replace(/^import .*$/gm, '').replace(/^export /gm, '');
const realTodoHistory = runInNewContext(stripTypeScriptTypes(todoModel + '\n({ todoHistory })'), {
  ToolState: { PENDING: 'pending', RUNNING: 'running', SUCCESS: 'success', FAILED: 'failed', REJECTED: 'rejected' },
  TrajectoryKind: { MESSAGE: 'message', REASONING: 'reasoning', TOOL: 'tool', SUBAGENT: 'subagent',
    DELIVERABLE: 'deliverable', GOAL: 'goal', JOB: 'job', ERROR: 'error', COMPACTION: 'compaction', WORKFLOW: 'workflow' }
}).todoHistory;

const methodBlock = (source, name) => {
  const match = source.match(new RegExp('^  (?:private )?(?:async )?' + name + '\\([\\s\\S]*?^  \\}', 'm'));
  assert.ok(match, '缺少 MobileShell.' + name);
  return match[0];
};

const METHODS = ['closeBackgroundJobOutput', 'toolDetailCurrent', 'toolDetailOpen', 'clearToolDetail', 'toolDetailChildSheet',
  'clearToolDetailReturn', 'rememberToolDetailOrigin', 'toolDetailReturnCurrent', 'toolDetailReturnRoot',
  'toolDetailBackStep', 'restoreToolDetailSheet', 'clearDocumentNavigation', 'sheetDismissHandled', 'toolDetailReturnAvailable',
  'messageSessionCurrent', 'archiveBlockStateFor', 'archiveSendBlocked', 'attachPreviewFile', 'showSheet', 'confirmOfficeClose', 'backToOfficePreview', 'sheetCanGoBack',
  'sheetGoBack', 'onShellBackTick', 'panelBackStep', 'openToolDetail', 'openToolDetailRaw', 'closeToolDetailRaw'];

function featureSheetOptions(source) {
  const start = source.indexOf('.bindSheet(this.featureSheetVisible,');
  assert.ok(start >= 0, '缺少功能浮窗 bindSheet');
  const open = source.indexOf(', {', start);
  const endMarker = 'onDisappear: () => { this.onFeatureSheetDisappear(); }\n        })';
  const end = source.indexOf(endMarker, open);
  assert.ok(open > start && end > open, '功能浮窗 bindSheet 未闭合');
  return source.slice(open, end + endMarker.length);
}

function dismissHandlerBody(source) {
  const block = featureSheetOptions(source);
  const marker = 'onWillDismiss: this.sheetDismissHandled() ? (action: DismissSheetAction): void => {';
  const at = block.indexOf(marker);
  assert.ok(at >= 0, '缺少 onWillDismiss 的返回接管处理器');
  const start = at + marker.length;
  let depth = 1;
  let i = start;
  for (; i < block.length && depth > 0; i++) {
    if (block[i] === '{') depth++;
    else if (block[i] === '}') depth--;
  }
  assert.ok(depth === 0, 'onWillDismiss 处理器未闭合');
  return block.slice(start, i - 1);
}

function compileDismissHandler(source) {
  const code = 'function handler(action) {' + dismissHandlerBody(source) + '}\nhandler';
  return runInNewContext(stripTypeScriptTypes(code), { DismissReason });
}

function scalarFields(source) {
  const out = new Map();
  const pattern = /^  (?:@\w+(?:\([^)]*\))?\s+)*(?:private\s+|public\s+)?([A-Za-z_]\w*)\s*:\s*(?:number|boolean|string)\s*=\s*([^;\n]+);/gm;
  for (const match of source.matchAll(pattern)) {
    const value = match[2].trim();
    if (/^(?:-?\d+(?:\.\d+)?|true|false|'[^']*'|"[^"]*")$/.test(value) && !out.has(match[1])) {
      out.set(match[1], match[1] + ' = ' + value + ';');
    }
  }
  return [...out.values()];
}

function compile(source) {
  const blocks = METHODS.map(name => methodBlock(source, name));
  const code = 'class Shell {\n' + scalarFields(source).join('\n') + '\n' + blocks.join('\n') + '\n}\nShell';
  const Shell = runInNewContext(stripTypeScriptTypes(code), {
    $r: name => ({ name }),
    getContext: () => ({ moveAbilityToBackground: () => Promise.resolve() }),
    workspaceImageThumbnail: async () => '',
    todoHistory: realTodoHistory
  });
  return { Shell, handler: compileDismissHandler(source) };
}

function verifyWiring(source) {
  const has = (block, needle, label) => assert.ok(block.includes(needle), label);
  const feature = featureSheetOptions(source);
  assert.equal((feature.match(/onWillDismiss:/g) ?? []).length, 1, '功能浮窗只能有一个 onWillDismiss');
  has(feature, 'onWillDismiss: this.sheetDismissHandled() ? (action: DismissSheetAction): void => {',
    '功能浮窗 onWillDismiss 必须按 sheetDismissHandled 条件挂载');
  has(feature, "if (action.reason === DismissReason.PRESS_BACK && this.sheet === 'toolDetail' && this.featureSheetVisible) { return; }",
    '恢复后陈旧关闭回调必须忽略 PRESS_BACK');
  has(feature, "if (this.sheet === 'officeReveal' && this.officeDirty) {", 'onWillDismiss 必须保留未保存 Office 确认');
  has(feature, 'this.confirmOfficeClose(action.reason === DismissReason.PRESS_BACK && this.toolDetailReturnCurrent());',
    '未保存确认需区分 PRESS_BACK 来源');
  has(feature, 'if (action.reason === DismissReason.PRESS_BACK && this.toolDetailBackStep()) { return; }',
    'bindSheet 系统返回必须走 toolDetailBackStep');
  has(feature, 'action.dismiss();', '非返回或不能返回时必须放行系统关闭');
  has(feature, ': undefined,', '无需接管时不挂 onWillDismiss');
  has(feature, 'onWillDisappear: (): void => { this.onFeatureSheetWillDisappear(); },', '保留 onWillDisappear');
  has(feature, 'onDisappear: () => { this.onFeatureSheetDisappear(); }', '保留 onDisappear');
  const outside = source.replace(feature, '');
  assert.equal(outside.includes('DismissReason.PRESS_BACK'), false, '系统 BackPressed 仅由功能浮窗 onWillDismiss 接管');

  has(methodBlock(source, 'sheetDismissHandled'),
    "(this.sheet === 'officeReveal' && this.officeDirty) || this.toolDetailReturnCurrent()",
    'sheetDismissHandled 需覆盖未保存与有效来源');
  const show = methodBlock(source, 'showSheet');
  has(show, "if (this.sheet === 'toolDetail' && name !== 'toolDetail') {", '离开工具详情需记住来源');
  has(show, 'this.rememberToolDetailOrigin(name);', '离开工具详情需抓取现场');
  has(show, 'this.clearToolDetail();', '离开工具详情需清理详情');
  has(show, "} else if (this.toolDetailReturnTicket > 0 && !this.toolDetailChildSheet(name)) {", '子浮层切到非子浮层需丢弃来源');
  has(show, 'this.clearToolDetailReturn();', '切非子浮层需清空来源');
  has(methodBlock(source, 'resetSheetState'), 'this.clearToolDetail();\n    this.clearToolDetailReturn();',
    '重置浮窗需一并清理详情与返回来源');
  has(methodBlock(source, 'closeSheet'), 'this.resetSheetState();', '关闭浮窗走统一重置');
  const back = methodBlock(source, 'onShellBackTick');
  has(back, "if (this.sheet === 'officeReveal' && this.officeDirty) {\n        this.confirmOfficeClose(this.toolDetailReturnCurrent());\n        return;\n      }",
    '系统返回键保留未保存确认');
  has(back, 'if (this.toolDetailReturnCurrent() && this.toolDetailBackStep()) { return; }\n      this.closeSheet();',
    '系统返回键先逐级返回再关闭');
  has(methodBlock(source, 'sheetGoBack'), 'if (this.toolDetailReturnCurrent() && this.toolDetailBackStep()) { return; }',
    '顶栏返回需逐级返回');
  has(methodBlock(source, 'sheetCanGoBack'), 'if (this.toolDetailReturnAvailable()) { return true; }',
    '子浮层顶层需显示顶栏返回');
  has(source, "if (this.sheet === 'officeReveal' && this.officeDirty) { this.confirmOfficeClose(); return; }\n            this.closeSheet();",
    '点外部仍直接关闭且保留未保存确认');
  const copyTab = source.match(/^  ToolDetailCopyTabBar\(item: TrajectoryItem\) \{[\s\S]*?^  \}/m)?.[0] ?? '';
  assert.ok(copyTab.length > 0, '缺少 ToolDetailCopyTabBar');
  has(copyTab, 'else { this.closeSheet(); }', '主动完成动作仍直接关闭');
  assert.equal(/restoreToolDetailSheet|toolDetailBackStep/.test(copyTab), false, '主动完成动作不得走返回恢复');
  const remember = methodBlock(source, 'rememberToolDetailOrigin');
  for (const token of ['!this.toolDetailChildSheet(name)', 'item === undefined', '!this.featureSheetVisible',
    'this.sheetDismissing', 'this.toolDetailTicket <= 0', '!this.toolDetailCurrent(this.toolDetailTicket)']) {
    has(remember, token, '来源抓取守卫缺失: ' + token);
  }
  const restore = methodBlock(source, 'restoreToolDetailSheet');
  for (const token of ['this.clearToolDetailReturn();', 'this.toolDetailRaw = raw;', 'this.toolDetailBodyHeight = height;',
    "this.showSheet('toolDetail');", 'if (!this.toolDetailCurrent(this.toolDetailTicket)) { this.closeSheet(); }']) {
    has(restore, token, '恢复详情缺少: ' + token);
  }
  const forbidden = /openToolDetail\(|sendMessage\(|hub\.(?:read|retry|send|load|open|request)/;
  assert.equal(forbidden.test(restore), false, '恢复不得重读或重发工具调用');
  assert.equal(forbidden.test(remember), false, '抓取来源不得产生读取或调用');
  has(methodBlock(source, 'toolDetailBackStep'),
    "if (this.sheet === 'terminal' && this.terminalShelf.parkForReturn?.() !== true) { return true; }",
    '终端离开前必须 park 真实标签');
  // 新增：面板子页、新 schedule 子页与工具原始数据技术子页（替代旧 toggle）。
  assert.equal(source.includes('toggleToolDetailRaw'), false, '旧 toggle 应已由技术子页方法取代');
  const root = methodBlock(source, 'toolDetailReturnRoot');
  has(root, 'if (this.panelPage.length > 0) { return false; }', '面板子页不算子浮层最外层');
  const dismissHandled = methodBlock(source, 'sheetDismissHandled');
  has(dismissHandled, 'if (this.panelPage.length > 0) { return true; }', '面板子页需接管系统返回');
  has(dismissHandled, "if (this.sheet === 'toolDetail' && this.toolDetailRaw) { return true; }", '工具原始数据子页需接管系统返回');
  const canGoBack = methodBlock(source, 'sheetCanGoBack');
  has(canGoBack, 'if (this.panelPage.length > 0) { return true; }', '面板子页显示顶栏返回');
  has(canGoBack, "if (this.sheet === 'toolDetail' && this.toolDetailRaw) { return true; }", '技术子页显示顶栏返回');
  const goBack = methodBlock(source, 'sheetGoBack');
  has(goBack, 'if (this.panelBackStep()) { return; }', '顶栏返回先走面板子页逐级返回');
  has(goBack, "if (this.sheet === 'toolDetail' && this.toolDetailRaw) { this.closeToolDetailRaw(); return; }",
    '技术子页顶栏返回详情');
  has(back, "if (this.sheet === 'toolDetail' && this.toolDetailRaw) {\n      this.closeToolDetailRaw();\n      return;\n    }\n    if (this.panelBackStep()) { return; }",
    '系统返回先退技术子页与面板子页再处理来源');
  has(feature, "if (action.reason === DismissReason.PRESS_BACK && this.sheet === 'toolDetail' && this.toolDetailRaw) {\n              this.closeToolDetailRaw();\n              return;\n            }\n            if (action.reason === DismissReason.PRESS_BACK && this.panelBackStep()) { return; }",
    'onWillDismiss 系统返回先退技术子页与面板子页');
  const panel = methodBlock(source, 'panelBackStep');
  for (const token of [
    "if (this.panelPage === 'scheduleEdit' || this.panelPage === 'scheduleHistory') {",
    "this.panelPage = 'scheduleDetail';",
    "if (this.panelPage === 'scheduleDetail' || this.panelPage === 'scheduleNew') {",
    "if (this.sheet === 'terminal' && this.panelPage === 'terminalOptions') {",
    "if (this.sheet === 'files' && this.panelPage === 'fileTools') {",
    "if (this.sheet === 'files' && this.panelPage === 'fileOcr') {",
    "if (this.sheet === 'sentDocument' && this.panelPage === 'sentDocumentOcr') {",
    "if (this.sheet === 'historyImage' && this.panelPage === 'historyImageOcr') {"
  ]) { has(panel, token, 'panelBackStep 缺少: ' + token); }
  const title = methodBlock(source, 'sheetTitle');
  for (const token of ["if (this.panelPage === 'fileOcr') {",
    "if (this.panelPage === 'sentDocumentOcr') {", "if (this.panelPage === 'historyImageOcr') {"]) {
    has(title, token, 'sheetTitle 缺少 OCR 标题接管: ' + token);
  }
  const openRaw = methodBlock(source, 'openToolDetailRaw');
  has(openRaw, 'if (!this.toolDetailCurrent(this.toolDetailTicket) || this.toolDetailRaw) { return; }',
    '技术子页打开需校验详情有效且未打开');
  has(openRaw, 'this.toolDetailRaw = true;', '技术子页打开需置 raw');
  has(openRaw, 'this.toolDetailBodyHeight = 0;', '技术子页打开需清高度等待重测');
  const closeRaw = methodBlock(source, 'closeToolDetailRaw');
  has(closeRaw, 'if (!this.toolDetailCurrent(this.toolDetailTicket) || !this.toolDetailRaw) { return; }',
    '技术子页关闭需校验详情有效且已打开');
  has(closeRaw, 'this.toolDetailRaw = false;', '技术子页关闭需收起 raw');
  has(closeRaw, 'this.toolDetailBodyHeight = this.toolDetailSummaryHeight;', '技术子页返回恢复首页高度');
}

function makeState(Shell, patch = {}) {
  const state = new Shell();
  const calls = [];
  const dialogs = [];
  state.calls = calls;
  state.showCalls = [];
  state.dialogs = dialogs;
  Object.assign(state, {
    sheet: '', panelPage: '', featureSheetVisible: false, sheetDismissing: false, hostPickerOpen: false,
    active: true, appForegroundActive: true, detailOpen: true, connectBusy: false,
    activeHostId: 'hostA', composerHost: 'hostA', composerSession: 'sessA', composerKey: 'hostA|hostA|sessA',
    connectGeneration: 3, messageWorkspace: 'wsA',
    pendingSheetVisible: false, scanMode: '', cloudSyncOpen: false, huaweiAccountOpen: false,
    dictation: undefined, dictationPermissionBusy: false, dictationPermissionHome: false,
    inlineParent: '', inlineHost: '',
    officeView: undefined, officeSource: undefined, officeOpening: undefined, officeDirty: false, officeSaving: false,
    toolDetailSummaryHeight: 0, closeCalls: 0, focusClears: 0, parkCalls: 0, parkResult: true,
    settingsTab: '', modelsPage: '', diagnosticsPage: '', generalItemKey: '', newSessionPage: '', pairingPage: '',
    devicePage: '', harmonyPage: '', helpReason: '', modelPickShowList: false, modelFromSettings: false,
    permissionConfirmOpen: false, mossLoop: false
  });
  state.snap = {
    selectedSessionId: 'sessA', sessionActionHost: 2, connected: true, trajectory: [itemA, itemB],
    filePreview: undefined, jobOutput: undefined, jobs: [], todos: [], queued: [], sessions: [], archivedSessionIds: []
  };
  state.hubState = { selectedSessionId: 'sessA', trajectory: [itemA, itemB], filePreview: undefined, jobOutput: undefined };
  state.hubHostRev = 2;
  state.hub = {
    snapshot: () => state.hubState,
    terminalHostRevision: () => state.hubHostRev,
    closeFilePreview: () => {
      calls.push('closeFilePreview');
      state.hubState.filePreview = undefined;
      state.snap.filePreview = undefined;
    },
    closeJobOutput: () => {
      calls.push('closeJobOutput');
      state.hubState.jobOutput = undefined;
      state.snap.jobOutput = undefined;
    }
  };
  state.terminalShelf = {
    parkForReturn: () => {
      state.parkCalls++;
      calls.push('park');
      return state.parkResult;
    }
  };
  state.getUIContext = () => ({
    getFocusController: () => ({
      clearFocus: () => { state.focusClears++; calls.push('clearFocus'); },
      requestFocus: () => {}
    }),
    showAlertDialog: options => { dialogs.push(options); calls.push('alert'); },
    getPromptAction: () => ({ showToast: () => {} })
  });
  state.cancelComposerFocusRestore = () => calls.push('cancelFocusRestore');
  state.syncPendingSheet = () => {};
  state.stopMoss = () => {};
  state.stopEffortStarTimer = () => {};
  state.beginImeUnderlayHold = () => {};
  state.armSheetTouchGuard = () => {};
  state.clearUploadReport = () => {};
  state.releaseHistoryImage = () => {};
  state.clearSuggestions = () => {};
  state.dictationActive = () => false;
  state.accountWebVisible = () => false;
  state.cancelMobileScan = () => calls.push('scan');
  state.onCloseCloudSync = () => calls.push('cloud');
  state.onCloseHuaweiAccount = () => calls.push('huawei');
  state.cancelDictation = () => calls.push('dictation');
  state.closeDetail = () => calls.push('closeDetail');
  state.returnToParent = () => calls.push('returnToParent');
  state.showSheet = function (name) {
    this.showCalls.push(name);
    Shell.prototype.showSheet.call(this, name);
  };
  // Mirrors closeSheet → resetSheetState 的清理接线（真实 resetSheetState 由静态守卫验证）。
  state.closeSheet = function () {
    this.closeCalls++;
    calls.push('closeSheet');
    if (this.featureSheetVisible) { this.sheetDismissing = true; }
    this.featureSheetVisible = false;
    this.clearToolDetail();
    this.clearToolDetailReturn();
    this.sheet = '';
  };
  for (const [key, value] of Object.entries(patch)) {
    if (key === 'snap') Object.assign(state.snap, value);
    else if (key === 'hubState') Object.assign(state.hubState, value);
    else state[key] = value;
  }
  return state;
}

function openOrigin(state, options = {}) {
  state.openToolDetail(itemA);
  assert.equal(state.sheet, 'toolDetail', '基线应打开工具详情');
  assert.equal(state.featureSheetVisible, true);
  if (options.raw !== false) {
    state.openToolDetailRaw();
    assert.equal(state.toolDetailRaw, true, '基线应展开工具原始数据子页');
  }
  if (options.height !== undefined) { state.toolDetailBodyHeight = options.height; }
  const ticket = state.toolDetailTicket;
  state.showSheet(options.child || 'files');
  return ticket;
}

function officeState(Shell, options = {}) {
  const state = makeState(Shell);
  const ticket = openOrigin(state, { child: 'officeReveal', height: 320 });
  state.officeView = { current: () => true };
  state.officeDirty = options.dirty === true;
  state.officeSaving = options.saving === true;
  if (options.source === true) {
    state.officeSource = page;
    state.snap.filePreview = page;
    state.hubState.filePreview = page;
  }
  return { state, ticket };
}

function verifyState(Shell, handler) {
  const press = (state, reason = DismissReason.PRESS_BACK) => {
    const acts = [];
    handler.call(state, { reason, dismiss: () => acts.push('dismiss') });
    return acts;
  };

  // ---------- 文件列表：记住来源、恢复现场（含 raw 展开与高度）、一次性 ----------
  {
    const s = makeState(Shell);
    const ticket = openOrigin(s, { height: 240 });
    assert.equal(s.sheet, 'files');
    assert.equal(s.toolDetailReturnTicket, ticket);
    assert.equal(s.toolDetailTicket, ticket + 1, '离开工具详情只递增一次票据');
    assert.equal(s.toolDetailReturnItem, itemA);
    assert.equal(s.toolDetailReturnOwner, 'hostA|hostA|sessA');
    assert.equal(s.toolDetailReturnGeneration, 3);
    assert.equal(s.toolDetailReturnHost, 'hostA');
    assert.equal(s.toolDetailReturnHostRevision, 2);
    assert.equal(s.toolDetailReturnSession, 'sessA');
    assert.equal(s.toolDetailReturnWorkspace, 'wsA');
    assert.equal(s.toolDetailReturnRaw, true);
    assert.equal(s.toolDetailReturnHeight, 240);
    assert.equal(s.toolDetailReturnCurrent(), true, '来源有效');
    assert.equal(s.toolDetailReturnAvailable(), true, '文件列表顶层顶栏返回可用');
    assert.equal(s.sheetCanGoBack(), true, '文件列表顶层显示返回');
    assert.equal(s.sheetDismissHandled(), true, '有效来源需由 onWillDismiss 接管系统返回');
    const before = s.calls.length;
    s.sheetGoBack();
    assert.equal(s.sheet, 'toolDetail', '文件列表返回工具详情');
    assert.equal(s.toolDetailItem, itemA, '恢复原现场条目对象');
    assert.equal(s.toolDetailOwner, 'hostA|hostA|sessA');
    assert.equal(s.toolDetailGeneration, 3);
    assert.equal(s.toolDetailHost, 'hostA');
    assert.equal(s.toolDetailHostRevision, 2);
    assert.equal(s.toolDetailSession, 'sessA');
    assert.equal(s.toolDetailRaw, true, '恢复 raw 展开状态');
    assert.equal(s.toolDetailBodyHeight, 240, '恢复详情高度');
    assert.equal(s.toolDetailTicket, ticket + 2, '恢复只递增一次票据');
    assert.equal(s.featureSheetVisible, true);
    assert.equal(s.closeCalls, 0, '返回不得走关闭');
    assert.deepEqual(s.calls.slice(before), ['closeFilePreview'], '离开文件只清理预览，不重读不重发');
    assert.deepEqual(s.showCalls, ['toolDetail', 'files', 'toolDetail']);
    assert.equal(s.toolDetailReturnItem, undefined, '恢复后来源清空');
    assert.equal(s.toolDetailReturnTicket, 0);
    assert.equal(s.toolDetailReturnOwner, '');
    assert.equal(s.toolDetailReturnRaw, false);
    assert.equal(s.toolDetailReturnHeight, 0);
    const shows = s.showCalls.length;
    assert.equal(s.toolDetailBackStep(), false, '一次性：再次返回不重复恢复');
    assert.equal(s.restoreToolDetailSheet(), false, '一次性：再次恢复拒绝');
    assert.equal(s.showCalls.length, shows);
    assert.equal(s.sheet, 'toolDetail');
    assert.equal(s.toolDetailRaw, true);
    s.closeToolDetailRaw();
    assert.equal(s.toolDetailRaw, false, '技术子页返回详情可收起 raw');
    assert.equal(s.sheet, 'toolDetail');
    assert.equal(s.toolDetailBodyHeight, 0, '关闭技术子页后高度归零等待重测');
    s.openToolDetailRaw();
    assert.equal(s.toolDetailRaw, true, '详情仍可重新打开技术子页');
    assert.equal(s.toolDetailBodyHeight, 0);
  }
  // 系统返回键 tick 逐级回工具详情
  {
    const s = makeState(Shell);
    const ticket = openOrigin(s, { height: 111 });
    s.onShellBackTick();
    assert.equal(s.sheet, 'toolDetail', '系统返回键回工具详情');
    assert.equal(s.toolDetailItem, itemA);
    assert.equal(s.toolDetailRaw, true);
    assert.equal(s.toolDetailBodyHeight, 111);
    assert.equal(s.toolDetailTicket, ticket + 2);
    assert.equal(s.closeCalls, 0);
    s.onShellBackTick();
    assert.equal(s.sheet, 'toolDetail', '技术子页返回先回工具详情，不得跳级关闭');
    assert.equal(s.toolDetailRaw, false, '技术子页返回收起 raw');
    assert.equal(s.toolDetailBodyHeight, 0);
    assert.equal(s.closeCalls, 0, '技术子页返回不得关闭浮窗');
    s.onShellBackTick();
    assert.equal(s.closeCalls, 1, '详情层再按返回按原有逻辑关闭浮窗');
    assert.equal(s.sheet, '');
  }
  // PRESS_BACK onWillDismiss：默认 raw 收起态 + 陈旧回调防误关
  {
    const s = makeState(Shell);
    openOrigin(s, { raw: false, height: 77 });
    const acts = press(s);
    assert.deepEqual(acts, [], 'PRESS_BACK 已由状态机接管，不得 dismiss');
    assert.equal(s.sheet, 'toolDetail');
    assert.equal(s.toolDetailRaw, false, '默认收起态按原值恢复');
    assert.equal(s.toolDetailBodyHeight, 77);
    assert.equal(s.closeCalls, 0);
    const shows = s.showCalls.length;
    const stale = press(s);
    assert.deepEqual(stale, [], '恢复后同一返回的陈旧 onWillDismiss 回调不得关闭工具详情');
    assert.equal(s.sheet, 'toolDetail');
    assert.equal(s.featureSheetVisible, true);
    assert.equal(s.showCalls.length, shows);
    assert.equal(s.closeCalls, 0);
  }

  // Hub committed the child before the throttled shell snapshot caught up.
  for (const [child, field] of [['files','filePreview'],['backgroundJobs','jobOutput']]) {
    for (const via of ['top','back','dismiss']) {
      const s = makeState(Shell);
      openOrigin(s, {child});
      s.hubState[field] = {id:'fresh'};
      assert.equal(s.sheetCanGoBack(),true);
      if (via === 'top') s.sheetGoBack();
      else if (via === 'back') s.onShellBackTick();
      else assert.deepEqual(press(s),[]);
      assert.equal(s.sheet,child);
      assert.equal(s.hubState[field],undefined);
      assert.equal(s.closeCalls,0);
      s.sheetGoBack();
      assert.equal(s.sheet,'toolDetail');
    }
  }

  // ---------- 文件预览层次：先关预览再回详情 ----------
  {
    const s = makeState(Shell);
    const ticket = openOrigin(s, { height: 200 });
    s.snap.filePreview = page;
    s.hubState.filePreview = page;
    assert.equal(s.toolDetailReturnRoot(), false, '预览打开时文件浮层不在最外层');
    assert.equal(s.sheetCanGoBack(), true, '预览层次显示返回');
    const at = s.calls.length;
    assert.equal(s.toolDetailBackStep(), true);
    assert.equal(s.sheet, 'files', '先关文件预览，不直接跳回详情');
    assert.equal(s.hubState.filePreview, undefined);
    assert.equal(s.snap.filePreview, undefined);
    assert.equal(s.toolDetailReturnTicket, ticket, '关预览保留一次性来源');
    assert.equal(s.toolDetailReturnCurrent(), true);
    assert.deepEqual(s.calls.slice(at), ['closeFilePreview']);
    const second = s.calls.length;
    s.sheetGoBack();
    assert.equal(s.sheet, 'toolDetail');
    assert.equal(s.toolDetailRaw, true);
    assert.equal(s.toolDetailBodyHeight, 200);
    assert.deepEqual(s.calls.slice(second), ['closeFilePreview']);
    assert.equal(s.toolDetailReturnTicket, 0);
  }
  {
    const s = makeState(Shell);
    openOrigin(s, { height: 64 });
    s.snap.filePreview = page;
    s.hubState.filePreview = page;
    const acts = press(s);
    assert.deepEqual(acts, [], '预览层 PRESS_BACK 不得 dismiss');
    assert.equal(s.sheet, 'files');
    assert.equal(s.snap.filePreview, undefined);
    assert.equal(s.toolDetailReturnCurrent(), true);
    s.onShellBackTick();
    assert.equal(s.sheet, 'toolDetail', '预览关掉后再按系统返回回工具详情');
    assert.equal(s.toolDetailBodyHeight, 64);
  }
  {
    const t = makeState(Shell);
    openOrigin(t, { height: 64 });
    t.snap.filePreview = page;
    t.hubState.filePreview = page;
    t.onShellBackTick();
    assert.equal(t.sheet, 'files', '系统返回先关文件预览');
    assert.equal(t.hubState.filePreview, undefined);
    assert.equal(t.toolDetailReturnCurrent(), true);
    assert.equal(t.toolDetailReturnTicket !== 0, true);
    t.onShellBackTick();
    assert.equal(t.sheet, 'toolDetail', '再次系统返回回工具详情');
    assert.equal(t.toolDetailRaw, true);
    assert.equal(t.toolDetailBodyHeight, 64);
    assert.equal(t.calls.filter(call => call === 'closeFilePreview').length, 2);
  }

  // ---------- 后台任务：先关输出详情，再回工具详情 ----------
  {
    const s = makeState(Shell);
    openOrigin(s, { child: 'backgroundJobs', height: 150 });
    const job = { id: 'j1', status: 'running' };
    s.snap.jobOutput = job;
    s.hubState.jobOutput = job;
    s.turnNavigationTicket = 5;
    s.turnPanelOwner = 'owner-old';
    s.turnPanelGeneration = 7;
    assert.equal(s.toolDetailReturnRoot(), false, '后台输出打开时任务浮层不在最外层');
    let at = s.calls.length;
    assert.equal(s.toolDetailBackStep(), true);
    assert.equal(s.sheet, 'backgroundJobs', '先关后台输出，不直接跳回详情');
    assert.equal(s.hubState.jobOutput, undefined);
    assert.equal(s.toolDetailReturnCurrent(), true);
    assert.deepEqual(s.calls.slice(at), ['closeJobOutput']);
    at = s.calls.length;
    assert.equal(s.toolDetailBackStep(), true);
    assert.equal(s.sheet, 'toolDetail', '后台任务最外层返回工具详情');
    assert.equal(s.toolDetailRaw, true);
    assert.equal(s.toolDetailBodyHeight, 150);
    assert.equal(s.turnNavigationTicket, 6, '离开后台任务作废旧面板票据');
    assert.equal(s.turnPanelOwner, '');
    assert.equal(s.turnPanelGeneration, -1);
    assert.deepEqual(s.calls.slice(at), ['closeJobOutput']);
    assert.equal(s.toolDetailReturnTicket, 0);
  }
  {
    const r = makeState(Shell);
    openOrigin(r, { child: 'backgroundJobs', height: 88 });
    r.sheetGoBack();
    assert.equal(r.sheet, 'toolDetail', '后台任务根层直接回工具详情');
    assert.equal(r.toolDetailRaw, true);
    assert.equal(r.toolDetailBodyHeight, 88);
    assert.equal(r.calls.filter(call => call === 'closeJobOutput').length, 1);
  }

  // ---------- Office：层次、未保存确认、放弃后的去向 ----------
  {
    const { state: s } = officeState(Shell);
    assert.equal(s.toolDetailReturnRoot(), true, '无 officeSource 且未修改时 Office 在最外层');
    assert.equal(s.sheetCanGoBack(), true);
    s.sheetGoBack();
    assert.equal(s.sheet, 'toolDetail', 'Office 根层返回工具详情');
    assert.equal(s.officeView, undefined, '切回详情时清理 Office 视图');
    assert.equal(s.officeSource, undefined);
    assert.equal(s.toolDetailItem, itemA);
    assert.equal(s.toolDetailRaw, true);
    assert.equal(s.toolDetailBodyHeight, 320);
    assert.equal(s.closeCalls, 0);
    assert.equal(s.toolDetailReturnTicket, 0);
  }
  {
    const { state: s } = officeState(Shell, { saving: true });
    const before = s.showCalls.length;
    assert.equal(s.toolDetailBackStep(), true, 'Office 保存中吞掉返回');
    assert.equal(s.dialogs.length, 0, '保存中不弹放弃确认');
    assert.equal(s.sheet, 'officeReveal');
    assert.equal(s.showCalls.length, before);
    assert.equal(s.toolDetailReturnCurrent(), true);
    const acts = press(s);
    assert.deepEqual(acts, [], '保存中 PRESS_BACK 不得 dismiss');
    assert.equal(s.sheet, 'officeReveal');
    assert.equal(s.closeCalls, 0);
  }
  {
    const { state: s, ticket } = officeState(Shell, { dirty: true });
    const before = s.showCalls.slice();
    assert.equal(s.toolDetailReturnRoot(), false, '未保存文档不算最外层');
    assert.equal(s.toolDetailReturnAvailable(), true, '未保存且无 officeSource 时顶栏返回仍可用');
    assert.equal(s.sheetDismissHandled(), true, '未保存文档需由 onWillDismiss 接管系统返回');
    s.sheetGoBack();
    assert.equal(s.dialogs.length, 1, '未保存 Office 返回必须保留确认');
    assert.equal(s.sheet, 'officeReveal', '确认前不得离开');
    assert.equal(s.officeDirty, true);
    assert.equal(s.closeCalls, 0);
    assert.deepEqual(s.showCalls, before);
    s.dialogs[0].primaryButton.action();
    assert.equal(s.sheet, 'officeReveal', '保留编辑继续留在文档');
    assert.equal(s.officeDirty, true);
    assert.equal(s.closeCalls, 0);
    s.dialogs[0].secondaryButton.action();
    assert.equal(s.officeDirty, false);
    assert.equal(s.sheet, 'toolDetail', '放弃修改后回工具详情');
    assert.equal(s.toolDetailItem, itemA);
    assert.equal(s.toolDetailRaw, true, '放弃修改后仍恢复展开状态');
    assert.equal(s.toolDetailBodyHeight, 320);
    assert.equal(s.toolDetailTicket, ticket + 2);
    assert.equal(s.closeCalls, 0);
    assert.equal(s.toolDetailReturnTicket, 0);
  }
  {
    const { state: s } = officeState(Shell, { dirty: true });
    s.onShellBackTick();
    assert.equal(s.dialogs.length, 1, '系统返回键同样先弹未保存确认');
    assert.equal(s.sheet, 'officeReveal');
    assert.equal(s.closeCalls, 0);
    s.dialogs[0].secondaryButton.action();
    assert.equal(s.sheet, 'toolDetail', '系统返回键确认放弃后回工具详情');
    assert.equal(s.officeDirty, false);
    assert.equal(s.toolDetailRaw, true);
    assert.equal(s.closeCalls, 0);
  }
  {
    const { state: s } = officeState(Shell, { dirty: true });
    const acts = press(s);
    assert.deepEqual(acts, [], '未保存文档 PRESS_BACK 不得 dismiss');
    assert.equal(s.dialogs.length, 1);
    assert.equal(s.sheet, 'officeReveal');
    s.dialogs[0].primaryButton.action();
    assert.equal(s.sheet, 'officeReveal', '保留编辑后仍在文档');
    assert.equal(s.officeDirty, true);
    const acts2 = press(s);
    assert.deepEqual(acts2, []);
    assert.equal(s.dialogs.length, 2, '再次返回重新弹确认');
    s.dialogs[1].secondaryButton.action();
    assert.equal(s.sheet, 'toolDetail', 'onWillDismiss 确认放弃后回工具详情');
    assert.equal(s.toolDetailRaw, true);
    assert.equal(s.toolDetailReturnAvailable(), false);
  }
  {
    const { state: s } = officeState(Shell, { dirty: true, source: true });
    assert.equal(s.toolDetailReturnAvailable(), false, 'officeSource 预览由文件层次返回处理');
    assert.equal(s.sheetCanGoBack(), true, 'officeSource 预览仍显示顶栏返回');
    assert.equal(s.toolDetailReturnRoot(), false);
    assert.equal(s.toolDetailBackStep(), true);
    assert.equal(s.dialogs.length, 1, 'officeSource 未保存同样先确认');
    assert.equal(s.sheet, 'officeReveal');
    s.dialogs[0].secondaryButton.action();
    assert.equal(s.officeDirty, false);
    assert.equal(s.sheet, 'files', '放弃修改回文件预览');
    assert.equal(s.snap.filePreview, page, '文件预览层次保留');
    assert.equal(s.officeSource, undefined);
    assert.equal(s.toolDetailReturnCurrent(), true, '回到文件预览仍保留工具详情来源');
    assert.equal(s.toolDetailBackStep(), true);
    assert.equal(s.sheet, 'files');
    assert.equal(s.snap.filePreview, undefined, '再返回才关文件预览');
    assert.equal(s.toolDetailBackStep(), true);
    assert.equal(s.sheet, 'toolDetail', '最后返回工具详情');
    assert.equal(s.toolDetailRaw, true);
    assert.equal(s.toolDetailBodyHeight, 320);
    assert.equal(s.closeCalls, 0);
  }

  // ---------- 终端：park 成功后返回，失败/缺失不得关闭 ----------
  {
    const s = makeState(Shell);
    const ticket = openOrigin(s, { child: 'terminal', height: 260 });
    assert.equal(s.sheet, 'terminal');
    assert.equal(s.toolDetailReturnCurrent(), true);
    assert.equal(s.sheetDismissHandled(), true);
    assert.equal(s.toolDetailReturnAvailable(), true, '终端顶栏返回可用');
    s.parkResult = true;
    const acts = press(s);
    assert.deepEqual(acts, [], '终端 PRESS_BACK 不得 dismiss');
    assert.equal(s.parkCalls, 1, '离开终端前必须先 park 实时标签');
    assert.equal(s.sheet, 'toolDetail', 'park 成功后回工具详情');
    assert.equal(s.toolDetailItem, itemA);
    assert.equal(s.toolDetailRaw, true);
    assert.equal(s.toolDetailBodyHeight, 260);
    assert.equal(s.toolDetailTicket, ticket + 2);
    assert.equal(s.closeCalls, 0);
  }
  {
    const p = makeState(Shell);
    openOrigin(p, { child: 'terminal', height: 72 });
    p.parkResult = false;
    const acts = press(p);
    assert.deepEqual(acts, [], 'park 未完成不得 dismiss');
    assert.equal(p.sheet, 'terminal', 'park 未完成保持终端');
    assert.equal(p.closeCalls, 0, '终端不得被意外关闭');
    assert.equal(p.toolDetailReturnCurrent(), true, 'park 失败后保留来源可重试');
    assert.equal(p.toolDetailItem, undefined, '未恢复前不重建详情');
    p.parkResult = true;
    p.sheetGoBack();
    assert.equal(p.sheet, 'toolDetail', 'park 就绪后重试可返回');
    assert.equal(p.parkCalls, 2);
    assert.equal(p.toolDetailRaw, true);
    assert.equal(p.toolDetailBodyHeight, 72);
  }
  {
    const q = makeState(Shell);
    openOrigin(q, { child: 'terminal', height: 48 });
    q.terminalShelf = {};
    const acts = press(q);
    assert.deepEqual(acts, [], 'parkForReturn 缺失不得 dismiss');
    assert.equal(q.sheet, 'terminal');
    assert.equal(q.closeCalls, 0);
    assert.equal(q.toolDetailReturnCurrent(), true);
  }

  // ---------- 来源仅来自 toolDetail，且只在子浮层内保留 ----------
  {
    const s = makeState(Shell);
    s.openToolDetail(itemA);
    s.showSheet('settings');
    assert.equal(s.toolDetailReturnTicket, 0, '非子浮层不建立来源');
    assert.equal(s.toolDetailReturnItem, undefined);
    assert.equal(s.toolDetailReturnCurrent(), false);
    assert.equal(s.sheetDismissHandled(), false);
  }
  {
    const s = makeState(Shell);
    const ticket = openOrigin(s);
    s.showSheet('officeReveal');
    assert.equal(s.toolDetailReturnTicket, ticket, '子浮层内下钻不改写来源');
    assert.equal(s.toolDetailReturnItem, itemA);
    assert.equal(s.toolDetailReturnCurrent(), true);
    s.showSheet('settings');
    assert.equal(s.toolDetailReturnTicket, 0, '子浮层切到非子浮层丢弃来源');
    assert.equal(s.toolDetailReturnItem, undefined);
    assert.equal(s.toolDetailReturnCurrent(), false);
    assert.equal(s.toolDetailReturnRaw, false);
  }
  {
    const fresh = makeState(Shell);
    fresh.showSheet('files');
    assert.equal(fresh.toolDetailReturnTicket, 0, '普通入口进文件不建立返回');
    assert.equal(fresh.toolDetailReturnCurrent(), false);
    assert.equal(fresh.toolDetailBackStep(), false);
  }
  {
    const s = makeState(Shell);
    s.openToolDetail(itemA);
    s.sheetDismissing = true;
    s.rememberToolDetailOrigin('files');
    assert.equal(s.toolDetailReturnTicket, 0, '收起中不抓取来源');
    s.sheetDismissing = false;
    s.featureSheetVisible = false;
    s.rememberToolDetailOrigin('files');
    assert.equal(s.toolDetailReturnTicket, 0, '浮窗不可见不抓取来源');
    s.featureSheetVisible = true;
    s.rememberToolDetailOrigin('settings');
    assert.equal(s.toolDetailReturnTicket, 0, '非子浮层不抓取来源');
    s.snap.trajectory = [itemB];
    s.rememberToolDetailOrigin('files');
    assert.equal(s.toolDetailReturnTicket, 0, '旧现场失效不抓取来源');
  }

  // ---------- 切主机/会话/工作区、旧条目失效、票据推进等矩阵 ----------
  const invalid = [
    ['切主机 activeHostId/composerHost', s => { s.activeHostId = 'hostB'; s.composerHost = 'hostB'; }],
    ['切会话 snap.selectedSessionId', s => { s.snap.selectedSessionId = 'sessB'; }],
    ['切会话 hub.selectedSessionId', s => { s.hubState.selectedSessionId = 'sessB'; }],
    ['会话归属 composerSession', s => { s.composerSession = 'sessB'; }],
    ['composerKey 变化', s => { s.composerKey = 'hostA|hostA|sessB'; }],
    ['连接代际 generation', s => { s.connectGeneration = 4; }],
    ['主机版本 sessionActionHost', s => { s.snap.sessionActionHost = 3; }],
    ['主机版本 hub.terminalHostRevision', s => { s.hubHostRev = 3; }],
    ['工作区 messageWorkspace', s => { s.messageWorkspace = 'wsB'; }],
    ['断连 snap.connected', s => { s.snap.connected = false; }],
    ['后台 appForegroundActive', s => { s.appForegroundActive = false; }],
    ['详情已离开 active', s => { s.active = false; }],
    ['详情已关闭 detailOpen', s => { s.detailOpen = false; }],
    ['连接中 connectBusy', s => { s.connectBusy = true; }],
    ['浮窗不可见 featureSheetVisible', s => { s.featureSheetVisible = false; }],
    ['收起中 sheetDismissing', s => { s.sheetDismissing = true; }],
    ['旧条目从页面轨迹移除', s => { s.snap.trajectory = [itemB]; }],
    ['旧条目从 Hub 轨迹移除', s => { s.hubState.trajectory = [itemB]; }],
    ['旧条目被新对象替换', s => { s.snap.trajectory = [{ ...itemA }, itemB]; }],
    ['离开票据被推进', s => { s.toolDetailTicket += 1; }],
    ['来源 owner 为空', s => { s.toolDetailReturnOwner = ''; }],
    ['来源 session 为空', s => { s.toolDetailReturnSession = ''; }],
    ['来源 hostRevision 无效', s => { s.toolDetailReturnHostRevision = -1; }]
  ];
  for (const [label, mutate] of invalid) {
    const s = makeState(Shell);
    openOrigin(s, { height: 240 });
    mutate(s);
    assert.equal(s.toolDetailReturnCurrent(), false, '失效: ' + label);
    assert.equal(s.sheetDismissHandled(), false, '失效后不接管返回: ' + label);
    assert.equal(s.toolDetailReturnAvailable(), false, '失效后顶栏不显示返回: ' + label);
    assert.equal(s.sheetCanGoBack(), false, '失效后顶栏无返回: ' + label);
    const before = s.showCalls.length;
    assert.equal(s.toolDetailBackStep(), false, '失效后不得返回: ' + label);
    assert.equal(s.restoreToolDetailSheet(), false, '失效后不得恢复: ' + label);
    assert.equal(s.sheet, 'files', '失效后保持当前子浮层: ' + label);
    assert.equal(s.toolDetailItem, undefined, '失效后不得复活旧条目: ' + label);
    assert.equal(s.showCalls.length, before, '失效后不得重开 toolDetail: ' + label);
    assert.equal(s.toolDetailReturnItem, undefined, '失效后清空来源: ' + label);
    assert.equal(s.toolDetailReturnTicket, 0);
    assert.equal(s.toolDetailReturnRaw, false);
    assert.equal(s.toolDetailReturnHeight, 0);
    assert.equal(s.closeCalls, 0, '失效本身不关闭子浮层: ' + label);
  }
  {
    const s = makeState(Shell);
    openOrigin(s, { height: 44 });
    s.activeHostId = 'hostB';
    s.composerHost = 'hostB';
    const acts = press(s);
    assert.deepEqual(acts, ['dismiss'], '来源失效后 PRESS_BACK 交系统正常关闭');
    assert.equal(s.sheet, 'files');
    assert.equal(s.closeCalls, 0);
  }
  {
    const s = makeState(Shell);
    openOrigin(s, { height: 99 });
    s.snap.trajectory = [itemB];
    assert.equal(s.restoreToolDetailSheet(), false, '旧条目失效不得恢复');
    assert.equal(s.sheet, 'files');
    assert.equal(s.toolDetailReturnItem, undefined);
    assert.equal(s.toolDetailReturnTicket, 0);
    assert.equal(s.toolDetailItem, undefined, '不得复活旧条目');
    assert.equal(s.showCalls.filter(name => name === 'toolDetail').length, 1);
  }

  // ---------- 下滑/点外部与主动关闭仍直接关闭，并丢弃来源 ----------
  {
    const s = makeState(Shell);
    openOrigin(s, { height: 96 });
    const before = s.showCalls.length;
    const acts = press(s, DismissReason.SLIDE_DOWN);
    assert.deepEqual(acts, ['dismiss'], '下滑/点外部交系统关闭');
    assert.equal(s.sheet, 'files');
    assert.equal(s.showCalls.length, before);
    assert.equal(s.toolDetailReturnCurrent(), true, '下滑不由返回状态机抢先恢复');
    const acts2 = press(s, DismissReason.TOUCH_OUTSIDE);
    assert.deepEqual(acts2, ['dismiss'], '点击外部交系统关闭');
    assert.equal(s.sheet, 'files');
  }
  {
    const s = makeState(Shell);
    openOrigin(s, { height: 40 });
    s.closeSheet();
    assert.equal(s.closeCalls, 1);
    assert.equal(s.sheet, '');
    assert.equal(s.featureSheetVisible, false);
    assert.equal(s.toolDetailItem, undefined);
    assert.equal(s.toolDetailReturnItem, undefined, '直接关闭一并丢弃来源');
    assert.equal(s.toolDetailReturnTicket, 0);
    assert.equal(s.toolDetailReturnRaw, false);
    assert.equal(s.toolDetailReturnHeight, 0);
    assert.equal(s.toolDetailReturnCurrent(), false);
    assert.equal(s.toolDetailBackStep(), false);
    assert.equal(s.restoreToolDetailSheet(), false);
    assert.equal(s.showCalls.filter(name => name === 'toolDetail').length, 1, '直接关闭后不得再弹出工具详情');
  }
  {
    const s = makeState(Shell);
    openOrigin(s, { height: 55 });
    s.snap.trajectory = [itemB];
    s.closeSheet();
    assert.equal(s.toolDetailReturnTicket, 0);
    assert.equal(s.toolDetailReturnItem, undefined);
    assert.equal(s.closeCalls, 1);
  }

  // ---------- 工具原始数据技术子页：替代旧 toggle，打开/返回详情，不关闭浮窗 ----------
  {
    const s = makeState(Shell);
    s.openToolDetail(itemA);
    assert.equal(s.sheet, 'toolDetail');
    assert.equal(s.toolDetailRaw, false);
    assert.equal(s.sheetCanGoBack(), false, '普通详情不显示顶栏返回');
    assert.equal(s.sheetDismissHandled(), false, '普通详情无需接管系统返回');
    s.toolDetailBodyHeight = 180;
    s.openToolDetailRaw();
    assert.equal(s.toolDetailRaw, true, '技术子页只允许打开');
    assert.equal(s.sheet, 'toolDetail');
    assert.equal(s.toolDetailBodyHeight, 0, '打开技术子页清高度等待重测');
    assert.equal(s.sheetCanGoBack(), true, '技术子页显示顶栏返回');
    assert.equal(s.sheetDismissHandled(), true, '技术子页需接管系统返回');
    s.toolDetailBodyHeight = 123;
    s.openToolDetailRaw();
    assert.equal(s.toolDetailRaw, true, '重复打开保持技术子页');
    assert.equal(s.toolDetailBodyHeight, 123, '已打开技术子页不重复清高度');
    const shows = s.showCalls.length;
    const acts = press(s);
    assert.deepEqual(acts, [], '技术子页 PRESS_BACK 不得 dismiss');
    assert.equal(s.toolDetailRaw, false, 'PRESS_BACK 收起技术子页');
    assert.equal(s.sheet, 'toolDetail', '技术子页返回停留详情');
    assert.equal(s.toolDetailBodyHeight, 180, '恢复打开前的高度');
    assert.equal(s.closeCalls, 0, '技术子页返回不得关闭浮窗');
    assert.equal(s.showCalls.length, shows, '技术子页返回不重新打开浮窗');
    s.sheetGoBack();
    assert.equal(s.sheet, 'toolDetail', '详情无返回来源时顶栏返回不改层');
    s.toolDetailBodyHeight = 90;
    s.openToolDetailRaw();
    s.sheetGoBack();
    assert.equal(s.toolDetailRaw, false, '顶栏返回收起技术子页');
    assert.equal(s.toolDetailBodyHeight, 90);
    assert.equal(s.sheet, 'toolDetail');
    assert.equal(s.closeCalls, 0);
  }
  {
    const s = makeState(Shell);
    s.openToolDetail(itemA);
    s.sheetGoBack();
    s.closeToolDetailRaw();
    assert.equal(s.toolDetailRaw, false, '未打开技术子页时关闭为空操作');
    s.openToolDetailRaw();
    s.snap.trajectory = [itemB];
    s.toolDetailRaw = false;
    s.toolDetailBodyHeight = 55;
    const before = s.showCalls.length;
    s.openToolDetailRaw();
    assert.equal(s.toolDetailRaw, false, '详情失效不得打开技术子页');
    assert.equal(s.toolDetailBodyHeight, 55, '失效打开不得改写高度');
    s.toolDetailRaw = true;
    s.closeToolDetailRaw();
    assert.equal(s.toolDetailRaw, true, '详情失效不得关闭技术子页');
    assert.equal(s.toolDetailBodyHeight, 55);
    assert.equal(s.showCalls.length, before);
  }

  // ---------- 新 schedule 子页：编辑/投递记录返回详情，详情/新建返回列表 ----------
  for (const page of ['scheduleEdit', 'scheduleHistory']) {
    for (const via of ['top', 'back', 'dismiss']) {
      const s = makeState(Shell);
      s.sheet = 'sessionSchedule';
      s.panelPage = page;
      s.featureSheetVisible = true;
      assert.equal(s.sheetCanGoBack(), true, page + ' 显示顶栏返回');
      assert.equal(s.sheetDismissHandled(), true, page + ' 需由 onWillDismiss 接管');
      assert.equal(s.toolDetailReturnRoot(), false, page + ' 面板子页不算最外层');
      if (via === 'top') s.sheetGoBack();
      else if (via === 'back') s.onShellBackTick();
      else assert.deepEqual(press(s), [], page + ' PRESS_BACK 不得 dismiss');
      assert.equal(s.panelPage, 'scheduleDetail', page + ' 先返回任务详情');
      assert.equal(s.sheet, 'sessionSchedule', page + ' 返回详情不切换浮窗');
      assert.equal(s.closeCalls, 0, page + ' 返回详情不得关闭浮窗');
      if (via === 'top') s.sheetGoBack();
      else if (via === 'back') s.onShellBackTick();
      else assert.deepEqual(press(s), [], page + ' 详情再返回不得 dismiss');
      assert.equal(s.panelPage, '', page + ' 详情再返回任务列表');
      assert.equal(s.sheet, 'sessionSchedule', page + ' 回列表仍留在调度浮窗');
      assert.equal(s.closeCalls, 0, page + ' 回列表不得关闭浮窗');
    }
  }
  for (const page of ['scheduleDetail', 'scheduleNew']) {
    const s = makeState(Shell);
    s.sheet = 'sessionSchedule';
    s.panelPage = page;
    s.featureSheetVisible = true;
    assert.equal(s.sheetCanGoBack(), true);
    assert.equal(s.sheetDismissHandled(), true);
    s.panelBackStep();
    assert.equal(s.panelPage, '', page + ' 直接返回列表');
    assert.equal(s.sheet, 'sessionSchedule');
    assert.equal(s.panelBackStep(), false, '列表层交回原有返回流程');
    assert.equal(s.closeCalls, 0);
  }
  for (const [sheet, page] of [['terminal', 'terminalOptions'], ['files', 'fileTools'], ['files', 'fileOcr'],
    ['sentDocument', 'sentDocumentOcr'], ['historyImage', 'historyImageOcr']]) {
    const s = makeState(Shell);
    s.sheet = sheet;
    s.panelPage = page;
    s.featureSheetVisible = true;
    assert.equal(s.sheetCanGoBack(), true, page + ' 显示顶栏返回');
    assert.equal(s.sheetDismissHandled(), true, page + ' 接管系统返回');
    assert.equal(s.panelBackStep(), true, page + ' 子页返回主页面');
    assert.equal(s.panelPage, '');
    assert.equal(s.sheet, sheet, page + ' 仍留在原浮窗');
    assert.equal(s.closeCalls, 0, page + ' OCR 退图片不得直接关闭浮窗');
    assert.equal(s.toolDetailBackStep(), false, '无来源面板子页不得走工具返回');
    assert.equal(s.panelBackStep(), false, page + ' 图片层再返回交回原页关闭流程');
  }
  {
    const s = makeState(Shell);
    s.sheet = 'sessionSchedule';
    s.panelPage = '';
    assert.equal(s.panelBackStep(), false, '调度主页无子页返回');
    s.sheet = 'files';
    s.panelPage = '';
    assert.equal(s.panelBackStep(), false, '文件主页无子页返回');
  }

  // ---------- 工具来源返回不跳级：面板子页/预览/技术子页逐层退回 ----------
  for (const via of ['top', 'back', 'dismiss']) {
    const s = makeState(Shell);
    const ticket = openOrigin(s, { child: 'files', height: 210 });
    s.panelPage = 'fileTools';
    assert.equal(s.toolDetailReturnRoot(), false, '文件更多子页不算最外层');
    assert.equal(s.toolDetailBackStep(), false, 'toolDetailBackStep 不得跳过 fileTools');
    assert.equal(s.sheetCanGoBack(), true);
    if (via === 'top') s.sheetGoBack();
    else if (via === 'back') s.onShellBackTick();
    else assert.deepEqual(press(s), [], 'fileTools PRESS_BACK 不得 dismiss');
    assert.equal(s.panelPage, '', '先退出 fileTools');
    assert.equal(s.sheet, 'files', '退出 fileTools 不直接跳回详情');
    assert.equal(s.toolDetailReturnTicket, ticket, '面板子页返回保留来源');
    if (via === 'top') s.sheetGoBack();
    else if (via === 'back') s.onShellBackTick();
    else assert.deepEqual(press(s), [], '文件根层 PRESS_BACK 不得 dismiss');
    assert.equal(s.sheet, 'toolDetail', '文件最外层再返回详情');
    assert.equal(s.toolDetailRaw, true);
    assert.equal(s.toolDetailBodyHeight, 210);
    assert.equal(s.toolDetailReturnTicket, 0);
  }
  {
    const s = makeState(Shell);
    openOrigin(s, { child: 'files', height: 190 });
    s.snap.filePreview = page;
    s.hubState.filePreview = page;
    s.panelPage = 'fileTools';
    assert.equal(s.toolDetailBackStep(), true, '预览层先由自身返回处理');
    assert.equal(s.hubState.filePreview, undefined, '先关闭文件预览');
    assert.equal(s.snap.filePreview, undefined);
    assert.equal(s.sheet, 'files', '关预览不直接跳回详情');
    assert.equal(s.panelPage, 'fileTools', '关预览不改写面板子页');
    assert.equal(s.toolDetailReturnCurrent(), true, '关预览保留工具来源');
    s.onShellBackTick();
    assert.equal(s.panelPage, '', '再退出 fileTools');
    assert.equal(s.sheet, 'files');
    assert.equal(s.toolDetailReturnCurrent(), true);
    s.onShellBackTick();
    assert.equal(s.sheet, 'toolDetail', '最外层最后才回工具详情');
    assert.equal(s.toolDetailRaw, true);
    assert.equal(s.toolDetailBodyHeight, 190);
    assert.equal(s.toolDetailReturnTicket, 0);
  }
  for (const page of ['scheduleEdit', 'scheduleHistory', 'scheduleDetail', 'scheduleNew']) {
    const s = makeState(Shell);
    const ticket = openOrigin(s, { child: 'sessionSchedule', height: 130 });
    s.panelPage = page;
    assert.equal(s.toolDetailReturnRoot(), false, page + ' 不算最外层');
    assert.equal(s.toolDetailBackStep(), false, page + ' 不得跳过面板子页回详情');
    s.sheetGoBack();
    const afterFirst = page === 'scheduleEdit' || page === 'scheduleHistory' ? 'scheduleDetail' : '';
    assert.equal(s.panelPage, afterFirst, page + ' 先按面板层次返回');
    assert.equal(s.sheet, 'sessionSchedule', page + ' 不直接离开调度浮窗');
    assert.equal(s.toolDetailReturnTicket, ticket, page + ' 保留工具来源');
    if (afterFirst !== '') {
      s.sheetGoBack();
      assert.equal(s.panelPage, '', page + ' 再返回任务列表');
      assert.equal(s.sheet, 'sessionSchedule');
      assert.equal(s.toolDetailReturnTicket, ticket, '回列表仍保留工具来源');
    }
    s.onShellBackTick();
    assert.equal(s.sheet, 'toolDetail', page + ' 调度最外层返回工具详情');
    assert.equal(s.toolDetailRaw, true);
    assert.equal(s.toolDetailBodyHeight, 130);
    assert.equal(s.toolDetailReturnTicket, 0);
    assert.equal(s.closeCalls, 0);
  }
  {
    const s = makeState(Shell);
    openOrigin(s, { child: 'terminal', height: 80 });
    s.panelPage = 'terminalOptions';
    assert.equal(s.toolDetailBackStep(), false, '终端更多子页不得跳过并 park');
    assert.deepEqual(press(s), [], 'terminalOptions PRESS_BACK 不得 dismiss');
    assert.equal(s.panelPage, '');
    assert.equal(s.sheet, 'terminal');
    assert.equal(s.parkCalls, 0, '仅退出更多子页不 park 实时标签');
    assert.equal(s.toolDetailReturnCurrent(), true);
    assert.deepEqual(press(s), [], '终端最外层 PRESS_BACK 由 park 后恢复接管');
    assert.equal(s.parkCalls, 1);
    assert.equal(s.sheet, 'toolDetail');
    assert.equal(s.toolDetailRaw, true);
    assert.equal(s.toolDetailBodyHeight, 80);
    assert.equal(s.toolDetailReturnTicket, 0);
  }

  // ---------- 待办历史快照：打开复制、离开/返回重算、关闭复位 ----------
  {
    const todoA = { id: 'todo-a', kind: 'job', toolOutput: 'RAW A', todoSnapshot: [
      { content: '甲', status: 'completed' }, { content: '乙', status: 'in_progress' }] };
    const todoB = { id: 'todo-b', kind: 'job', toolOutput: 'RAW B', todoSnapshot: [
      { content: '甲', status: 'completed' }, { content: '乙', status: 'completed' }, { content: '丙', status: 'pending' }] };
    const s = makeState(Shell);
    s.snap.trajectory.push(todoA, todoB);
    s.hubState.trajectory.push(todoA, todoB);
    s.openToolDetail(todoB);
    assert.equal(s.sheet, 'toolDetail');
    assert.notEqual(s.toolDetailTodo, undefined, '打开待办快照需计算历史');
    assert.equal(s.toolDetailTodo.copy, '2/3\n✓ 甲\n✓ 乙\n· 丙', '已打开快照正确复制');
    const ticket = s.toolDetailTicket;
    s.toolDetailFull = true;
    s.showSheet('files');
    assert.equal(s.toolDetailFull, false);
    assert.equal(s.toolDetailTodo, undefined, '离开详情清理待办历史');
    s.sheetGoBack();
    assert.equal(s.sheet, 'toolDetail');
    assert.equal(s.toolDetailTicket, ticket + 2);
    assert.notEqual(s.toolDetailTodo, undefined, '返回后需重算待办历史');
    assert.equal(s.toolDetailFull,true,'返回同一份记录保留完整清单模式');
    assert.equal(s.toolDetailTodo.copy, '2/3\n✓ 甲\n✓ 乙\n· 丙', '返回后快照仍正确复制');
    s.closeSheet();
    assert.equal(s.toolDetailTodo, undefined, '关闭复位待办历史');
  }
}

function verify(source) {
  verifyWiring(source);
  const { Shell, handler } = compile(source);
  verifyState(Shell, handler);
}

function mutate(source, from, to) {
  assert.ok(source.includes(from), '变异点不存在: ' + from);
  const mutated = source.replace(from, () => to);
  assert.notEqual(mutated, source);
  return mutated;
}

function mutateInMethod(source, name, from, to) {
  const block = methodBlock(source, name);
  assert.ok(block.includes(from), name + ' 缺少变异点: ' + from);
  const changed = block.replace(from, () => to);
  assert.notEqual(changed, block);
  return mutate(source, block, changed);
}

async function verifyAttachment(source) {
  const {Shell}=compile(source);
  for (const replacement of [false,true]) {
    const state=makeState(Shell);
    openOrigin(state, {child:'files'});
    state.filesOwner=state.composerKey;
    state.filesGeneration=state.connectGeneration;
    state.snap.filePreview=state.hubState.filePreview=page;
    const gate=Promise.withResolvers();
    state.hub.attachWorkspaceFile=()=>gate.promise;
    let accepted=0;
    state.noteSessionDraftAttachmentAdded=()=>{accepted++;};
    const done=state.attachPreviewFile();
    if (replacement) {
      state.sheetGoBack();
      state.sheetGoBack();
      assert.equal(state.sheet,'toolDetail');
      state.showSheet('files');
      state.filesOwner=state.composerKey;
      state.filesGeneration=state.connectGeneration;
      state.snap.filePreview=state.hubState.filePreview={...page};
    }
    gate.resolve({ok:true});
    await done;
    assert.equal(accepted,1);
    assert.equal(state.closeCalls,replacement?0:1,'old upload cannot dismiss reopened preview');
  }
}
verify(shell);
await verifyAttachment(shell);
if (process.argv.includes('--self-test')) {
  await assert.rejects(verifyAttachment(shell.replace('this.snap.filePreview === page && this.hub.snapshot().filePreview === page;', 'this.snap.filePreview?.path === page.path;')),assert.AssertionError);
}

if (process.argv.includes('--self-test')) {
  const cases = [
    ['恢复 raw 展开状态缺失', source => mutateInMethod(source, 'restoreToolDetailSheet',
      'this.toolDetailRaw = raw;', 'this.toolDetailRaw = false;')],
    ['恢复详情高度缺失', source => mutateInMethod(source, 'restoreToolDetailSheet',
      'this.toolDetailBodyHeight = height;', 'this.toolDetailBodyHeight = 0;')],
    ['抓取来源未保存 raw 展开态', source => mutateInMethod(source, 'rememberToolDetailOrigin',
      'this.toolDetailReturnRaw = this.toolDetailRaw;', 'this.toolDetailReturnRaw = false;')],
    ['文件预览时误判子浮层已到最外层', source => mutateInMethod(source, 'toolDetailReturnRoot',
      'return this.snap.filePreview === undefined && this.hub.snapshot().filePreview === undefined;', 'return true;')],
    ['恢复未复用 showSheet toolDetail', source => mutateInMethod(source, 'restoreToolDetailSheet',
      "this.showSheet('toolDetail');", "this.showSheet('files');")],
    ['恢复未写回原条目', source => mutateInMethod(source, 'restoreToolDetailSheet',
      'this.toolDetailItem = item;', 'this.toolDetailItem = undefined;')],
    ['抓取来源未保存高度', source => mutateInMethod(source, 'rememberToolDetailOrigin',
      'this.toolDetailReturnHeight = this.toolDetailBodyHeight;', 'this.toolDetailReturnHeight = 0;')],
    ['子浮层切非子浮层不丢弃来源', source => mutateInMethod(source, 'showSheet',
      '} else if (this.toolDetailReturnTicket > 0 && !this.toolDetailChildSheet(name)) {', '} else if (false) {')],
    ['切主机校验缺失', source => mutateInMethod(source, 'toolDetailReturnCurrent',
      'this.toolDetailReturnHost === this.activeHostId && this.toolDetailReturnHost === this.composerHost &&', '')],
    ['工作区校验缺失', source => mutateInMethod(source, 'toolDetailReturnCurrent',
      'this.toolDetailReturnWorkspace === this.messageWorkspace &&', '')],
    ['离开票据推进校验缺失', source => mutateInMethod(source, 'toolDetailReturnCurrent',
      'this.toolDetailReturnTicket + 1 === this.toolDetailTicket', 'true')],
    ['Hub 轨迹缺失校验缺失', source => mutateInMethod(source, 'toolDetailReturnCurrent',
      'this.snap.trajectory.includes(item) && this.hub.snapshot().trajectory.includes(item);', 'this.snap.trajectory.includes(item);')],
    ['未保存 Office 确认缺失', source => mutateInMethod(source, 'toolDetailBackStep',
      'if (this.officeDirty) { this.confirmOfficeClose(true); return true; }', '')],
    ['保存中 Office 可被返回穿透', source => mutateInMethod(source, 'toolDetailBackStep',
      'if (this.officeSaving) { return true; }', '')],
    ['终端 park 守卫缺失', source => mutateInMethod(source, 'toolDetailBackStep',
      "if (this.sheet === 'terminal' && this.terminalShelf.parkForReturn?.() !== true) { return true; }", '')],
    ['陈旧 onWillDismiss 回调防护缺失', source => mutate(source,
      'if (action.reason === DismissReason.PRESS_BACK && this.sheet === \'toolDetail\' && this.featureSheetVisible) { return; }',
      'if (false) { return; }')],
    ['下滑也误走返回恢复', source => mutate(source,
      'if (action.reason === DismissReason.PRESS_BACK && this.toolDetailBackStep()) { return; }',
      'if (this.toolDetailBackStep()) { return; }')],
    ['系统返回键未逐级返回', source => mutateInMethod(source, 'onShellBackTick',
      'if (this.toolDetailReturnCurrent() && this.toolDetailBackStep()) { return; }\n      this.closeSheet();', '      this.closeSheet();')],
    ['重置浮窗未清来源', source => mutateInMethod(source, 'resetSheetState',
      'this.clearToolDetail();\n    this.clearToolDetailReturn();', 'this.clearToolDetail();')],
    ['sheetDismissHandled 漏掉有效来源', source => mutateInMethod(source, 'sheetDismissHandled',
      'return (this.sheet === \'officeReveal\' && this.officeDirty) || this.toolDetailReturnCurrent();',
      'return (this.sheet === \'officeReveal\' && this.officeDirty);')],
    ['离开工具详情未记住来源', source => mutateInMethod(source, 'showSheet',
      'this.rememberToolDetailOrigin(name);\n        this.clearToolDetail();', 'this.clearToolDetail();')],
    ['恢复未重算待办历史', source => mutateInMethod(source, 'restoreToolDetailSheet',
      'this.toolDetailTodo = todoHistory(item, this.snap.trajectory, this.snap.historyHasMore === true);',
      'this.toolDetailTodo = undefined;')],
    ['清理未复位待办历史', source => mutateInMethod(source, 'clearToolDetail',
      '    this.toolDetailTodo = undefined;\n', '')],
    ['编辑/投递记录返回未回详情', source => mutateInMethod(source, 'panelBackStep',
      "this.panelPage = 'scheduleDetail';", "this.panelPage = '';")],
    ['任务详情/新建返回未回列表', source => mutateInMethod(source, 'panelBackStep',
      "if (this.panelPage === 'scheduleDetail' || this.panelPage === 'scheduleNew') {\n        this.panelPage = '';",
      "if (this.panelPage === 'scheduleDetail' || this.panelPage === 'scheduleNew') {\n        this.panelPage = 'scheduleDetail';")],
    ['终端更多子页未逐级返回', source => mutateInMethod(source, 'panelBackStep',
      "if (this.sheet === 'terminal' && this.panelPage === 'terminalOptions') {", 'if (false) {')],
    ['文件更多子页未逐级返回', source => mutateInMethod(source, 'panelBackStep',
      "if (this.sheet === 'files' && this.panelPage === 'fileTools') {", 'if (false) {')],
    ['面板子页被当成工具来源最外层', source => mutateInMethod(source, 'toolDetailReturnRoot',
      'if (this.panelPage.length > 0) { return false; }', '')],
    ['顶栏返回跳过面板子页', source => mutateInMethod(source, 'sheetGoBack',
      'if (this.panelBackStep()) { return; }\n', '')],
    ['顶栏返回跳过技术子页', source => mutateInMethod(source, 'sheetGoBack',
      "if (this.sheet === 'toolDetail' && this.toolDetailRaw) { this.closeToolDetailRaw(); return; }\n", '')],
    ['系统返回跳过面板子页', source => mutateInMethod(source, 'onShellBackTick',
      'if (this.panelBackStep()) { return; }\n', '')],
    ['系统返回跳过技术子页', source => mutateInMethod(source, 'onShellBackTick',
      "if (this.sheet === 'toolDetail' && this.toolDetailRaw) {\n      this.closeToolDetailRaw();\n      return;\n    }\n", '')],
    ['技术子页打开未清高度', source => mutateInMethod(source, 'openToolDetailRaw',
      'this.toolDetailBodyHeight = 0;', '')],
    ['技术子页重复打开清高度', source => mutateInMethod(source, 'openToolDetailRaw',
      'if (!this.toolDetailCurrent(this.toolDetailTicket) || this.toolDetailRaw) { return; }',
      'if (!this.toolDetailCurrent(this.toolDetailTicket)) { return; }')],
    ['技术子页关闭未恢复高度', source => mutateInMethod(source, 'closeToolDetailRaw',
      'this.toolDetailBodyHeight = this.toolDetailSummaryHeight;', '')],
    ['技术子页未接管系统返回', source => mutateInMethod(source, 'sheetDismissHandled',
      "if (this.sheet === 'toolDetail' && this.toolDetailRaw) { return true; }\n", '')],
    ['面板子页未接管系统返回', source => mutateInMethod(source, 'sheetDismissHandled',
      'if (this.panelPage.length > 0) { return true; }\n', '')],
    ['技术子页未显示顶栏返回', source => mutateInMethod(source, 'sheetCanGoBack',
      "if (this.sheet === 'toolDetail' && this.toolDetailRaw) { return true; }\n", '')],
    ['面板子页未显示顶栏返回', source => mutateInMethod(source, 'sheetCanGoBack',
      'if (this.panelPage.length > 0) { return true; }\n', '')],
    ['文件 OCR 子页未逐级返回', source => mutateInMethod(source, 'panelBackStep',
      "if (this.sheet === 'files' && this.panelPage === 'fileOcr') {", 'if (false) {')],
    ['历史图片 OCR 子页未逐级返回', source => mutateInMethod(source, 'panelBackStep',
      "if (this.sheet === 'historyImage' && this.panelPage === 'historyImageOcr') {", 'if (false) {')],
    ['待发图片 OCR 子页未逐级返回', source => mutateInMethod(source, 'panelBackStep',
      "if (this.sheet === 'sentDocument' && this.panelPage === 'sentDocumentOcr') {", 'if (false) {')]
  ];
  for (const [label, makeMutant] of cases) {
    let mutated;
    try { mutated = makeMutant(shell); } catch (error) {
      throw new Error('自测变异构造失败 ' + label + ': ' + error.message);
    }
    assert.throws(() => verify(mutated), assert.AssertionError, '未检出变异: ' + label);
  }
  console.log('PASS self-test: ' + cases.length + ' 个返回状态机变异全部检出');
}
console.log('PASS 工具详情逐级返回：文件列表/预览、Office 未保存确认、后台任务、终端 park、一次性恢复 raw/高度、切主机会话工作区与旧条目失效、bindSheet PRESS_BACK 接管');