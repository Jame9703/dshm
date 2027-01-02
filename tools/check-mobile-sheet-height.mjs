#!/usr/bin/env node
/** 在隔离 VM 回放 MobileShell.ets 的实际高度方法，无需设备、网络或会话数据。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const override = process.argv.find(arg => arg.startsWith('--shell='));
const source = readFileSync(override ? override.slice('--shell='.length) :
  new URL('../phone/src/main/ets/mobile/MobileShell.ets', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const SheetSize = { LARGE: 'large' };
const SettingKind = { TEXT: 'text', TOGGLE: 'toggle', CHOICE: 'choice', INFO: 'info' };

function binding(shell, start) {
  const from = shell.indexOf(start);
  const end = shell.indexOf('\n        })', from);
  assert.ok(from >= 0 && end > from, start);
  return shell.slice(from, end);
}

function replay(shell) {
  const feature = binding(shell, '.bindSheet(this.featureSheetVisible, this.FeatureSheetLayer(),');
  assert.match(feature, /height: this\.featureSheetHeight\(\),/);
  assert.match(feature, /SheetKeyboardAvoidMode\.NONE/);
  assert.match(feature, /SheetKeyboardAvoidMode\.RESIZE_ONLY/);
  assert.match(binding(shell, '.bindSheet($$this.hostPickerOpen, this.HostPickerLayer(),'),
    /height: this\.hostPickerHeight\(\),/);
  assert.match(shell, /@State private panelPage: string = '';/, '缺少 panelPage 状态');
  assert.match(shell, /MobileTerminalPanel\(\{\s*page: \$panelPage,/, '终端面板未绑定 panelPage');
  assert.match(shell, /MobileSchedulePanel\(\{\s*page: \$panelPage,/, '计划面板未绑定 panelPage');
  assert.match(shell, /private sheetCanGoBack\(\): boolean \{\s*if \(this\.panelPage\.length > 0\) \{ return true; \}/,
    '面板子页缺少标题栏返回');
  assert.match(shell, /private toolDetailReturnRoot\(\): boolean \{\s*if \(this\.panelPage\.length > 0\) \{ return false; \}/,
    '面板子页阻挡来源回退');
  assert.match(shell, /private sheetDismissHandled\(\): boolean \{\s*if \(this\.panelPage\.length > 0\) \{ return true; \}/,
    '面板子页未接管关闭回调');
  assert.match(shell, /if \(name !== this\.sheet \|\| name === 'files' \|\| name === 'terminal' \|\| name === 'sessionSchedule'\) \{\s*this\.panelPage = '';/,
    '切换浮窗未清理 panelPage');
  const names = ['queueSheetHeight', 'todoSheetHeight', 'backgroundJobOutputKey', 'jobOutputHoldCurrent', 'openBackgroundJobOutput',
    'closeBackgroundJobOutput', 'sheetFrameHeight', 'sheetLines', 'sheetNoteHeight', 'modelListHeight', 'modelsSettingsHeight',
    'permissionSheetHeight', 'generalSheetHeight', 'settingsSheetHeight', 'connectionSheetHeight',
    'compactFeatureHeight', 'planPreviewSheetHeight', 'planPreviewEstimate', 'planPreviewChrome',
    'featureSheetHeight', 'hostPickerHeight', 'hostEditAllowed', 'modelsSubActive',
    'modelsAddBottomActive', 'accountWebVisible', 'generalItemWritable', 'generalItemSaveVisible', 'generalItemRestoreVisible', 'generalItemActionVisible', 'openHarmonyPage', 'panelBackStep'];
  const methods = names.map(name => {
    const found = shell.match(new RegExp('^  private ' + name + '\\([\\s\\S]*?^  \\}', 'm'));
    assert.ok(found, '缺少浮窗高度方法 ' + name);
    return found[0];
  }).join('\n');
  const fitMaxMatch = shell.match(/^const PLAN_PREVIEW_FIT_MAX_VP: number = (\d+);/m);
  assert.ok(fitMaxMatch, '缺少短计划收敛上限 PLAN_PREVIEW_FIT_MAX_VP');
  const ui = runInNewContext(stripTypeScriptTypes('class Sheet {\n' + methods + '\n}\nnew Sheet()'),
    { SheetSize, SettingKind, maskedDisplay: text => text, jobOutputCopy: (out, both) => out.duplicateChannel && !both ?
      out.text.slice(0,out.text.length/2) : out.text, PLAN_PREVIEW_FIT_MAX_VP: Number(fitMaxMatch[1]), generalItemHint: item => item.hint });
  const list = n => Array.from({ length: n }, () => ({}));
  const item = { hostWritable: true, readOnly: false, kind: SettingKind.CHOICE, hint: '选择繁忙时的发送行为',
    choices: list(2), options: [] };
  Object.assign(ui, {
    bottomInset: 20, shellWidth: 390, keyboardOpen: false, materialSupported: true,
    notice: '', hosts: [], hostsError: '', hostsLoading: false, modelPickModel: 'qa', modelsPage: '',
    permissionTarget: 'session', permissionConfirmOpen: false, permissionNote: '', permissionCount: 3,
    settingsTab: '', settingsNote: '', generalItemKey: '', generalRows: 1, diagnosticsPage: '', diagnosticsNote: '',
    newSessionPage: '', pairingPage: '', devicePage: '', harmonyPage: '', pairingNote: '', deviceNote: '',
    floatingNote: '', ossCode: '', devEcoReading: '', account: { signedIn: false, loginAuthorizeUrl: '' },
    accountNote: '', accountWebUrl: '', chatBodyFontSize: 16, quoteBody: '一行', chatCompactUsage: true,
    planPreviewMarkdown: '', planPreviewBodyHeight: 0, planPreviewFinding: false,
    panelPage: '', terminalOptionsHeight: 0, fileToolsHeight: 0, scheduleBodyHeight: 0, terminalExpanded: false, retryFileName: '' , fileLoading: false,
    snap: { connected: true, models: list(1), piAiProviders: [], providerCatalog: [], credentials: [], presets: list(2),
      unknownEventTypes: [], trace: [], lastError: '', permissionDefaultPresent: true, permissionDefaultWritable: true,
      selectedSessionId: 'a', permissionError: '', todos: list(1), queued: list(1), agentPreset: '', statsTurns: 2 },
    generalActiveItems: () => list(ui.generalRows), generalActiveItem: () => item,
    visibleSettingChoices: entry => entry.choices, pickerWorkspaceRows: () => [], modelProviderGroups: () => list(1),
    accountLoginActive: () => false, showBonusBalanceRow: () => false, queuedFileCount: () => 0,
    hasDevEcoUsage: () => !!ui.usage, permissionOptionsFor: () => list(ui.permissionCount),
    permissionConfirmTitle: () => '确认启用完全权限？', permissionConfirmDescription: () => '文'.repeat(62),
    permissionConfirmAckLabel: () => '我已了解风险，并愿意继续'
  });
  const height = (sheet = ui.sheet, changes = {}) => {
    Object.assign(ui, changes, { sheet });
    return ui.featureSheetHeight();
  };
  const fit = (name, actual, min, max) => {
    assert.ok(Number.isFinite(actual) && actual >= min && actual <= max, name + ' ' + actual + ' vp');
    return actual;
  };

  // 短页面应留足可见控件空间，同时避免重新落入统一 620vp。
  const slider = fit('滑块页', height('model'), 354, 379);
  assert.ok(height('model', { modelPickShowList: true }) < slider);
  ui.snap.models = list(40);
  assert.equal(height(), 620);
  assert.equal(height('model', { modelPickShowList: false }), slider, '隐藏的长列表不撑高滑块');
  const home = fit('模型设置首页', height('modelsettings'), 601, 620);
  assert.ok(height('modelsettings', { usage: true }) >= 620);
  assert.equal(height('modelsettings', { devEcoReading: 'a\nb\nc' }), 620);
  fit('添加方式', height('modelsettings', { modelsPage: 'add' }), 270, 290);
  fit('服务商空态', height('modelsettings', { modelsPage: 'providers' }), 285, 320);
  const credentials = fit('凭据空态', height('modelsettings', { modelsPage: 'credentials' }), 310, 360);
  ui.snap.credentials = list(1);
  assert.ok(height() < credentials);
  assert.equal(height('modelsettings', { keyboardOpen: true }), 620);
  assert.equal(height('modelsettings', { keyboardOpen: false, usage: false, modelsPage: '' }), home);
  assert.equal(height('modelsettings', { modelsPage: 'retry' }), 620, '重试策略子页保持完整滚动视口');
  assert.equal(height('modelsettings', { modelsPage: 'websearch' }), 620, '网页搜索与获取子页保持完整滚动视口');
  assert.equal(height('modelsettings', { modelsPage: 'websearch', keyboardOpen: true }), 620, '网页搜索与获取表单键盘展开时保持大浮窗');
  assert.equal(height('modelsettings', { modelsPage: 'retry', keyboardOpen: true }), 620, '重试策略表单键盘展开时保持大浮窗');
  assert.ok(home >= 96 + 20 + 82 + 5 * 64 + 30 + 12 + 38,
    '模型设置首页为五行入口、帮助按钮与底部操作栏留足高度');
  ui.sheet = 'modelsettings';
  ui.modelsPage = '';
  assert.equal(ui.modelsAddBottomActive(), true, '模型设置首页保留添加模型底栏');
  ui.modelsPage = 'retry';
  assert.equal(ui.modelsAddBottomActive(), false, '重试策略子页不叠加首页底栏');
  ui.modelsPage = '';
  ui.sheet = '';

  const permission = fit('当前会话权限', height('permission'), 316, 335);
  assert.equal(height('permission', { permissionTarget: 'default' }), permission + 82);
  const confirm = fit('风险确认', height('permission', { permissionConfirmOpen: true }), 440, 490);
  assert.ok(height('permission', { shellWidth: 290 }) > confirm);
  assert.equal(height('permission', { shellWidth: 390, permissionConfirmOpen: false,
    permissionTarget: 'session', keyboardOpen: true }), permission);
  assert.ok(height('permission', { keyboardOpen: false, permissionNote: '提示' }) > permission);
  const create = fit('新会话', height('new', { permissionNote: '' }), 460, 480);
  assert.equal(height('new', { newSessionPage: 'permission' }), permission + 82);
  assert.equal(height('new', { newSessionPage: 'model' }), 620);
  fit('工作区', height('new', { newSessionPage: 'workspace' }), 365, 395);
  const preset = height('new', { newSessionPage: 'preset' });
  assert.equal(preset, height('agentPreset') + 82);
  assert.equal(height('new', { newSessionPage: '' }), create);

  const settings = (settingsTab, changes = {}) => height('settings', { settingsTab, ...changes });
  const theme = fit('主题', settings('theme'), 335, 360);
  assert.equal(settings('appearance'), theme);
  assert.ok(settings('style') < theme);
  const group = fit('单项设置分组', settings('general'), 280, 302);
  assert.equal(settings('general', { generalRows: 3 }), group + 124);
  const direct = fit('二选一立即生效', settings('general', { generalItemKey: 'qa' }), 313, 342);
  item.userSet = true;
  const choices = height();
  assert.equal(choices, direct + 82, '有用户覆盖才留恢复默认操作栏');
  item.choices.push({});
  assert.equal(height(), choices + 57);
  item.hostWritable = false;
  assert.ok(height() < choices + 57, '只读设置不留保存按钮占位');
  item.kind = SettingKind.TEXT;
  item.hostWritable = true;
  assert.ok(height() < choices);
  assert.equal(settings('general', { keyboardOpen: true }), 620);
  assert.equal(settings('general', { generalRows: 1, generalItemKey: '', keyboardOpen: false }), group);
  assert.equal(settings('diagnostics'), 620, '诊断首页包括实况窗调试卡');
  fit('连接状态', settings('diagnostics', { diagnosticsPage: 'status' }), 258, 300);
  fit('空事件', settings('diagnostics', { diagnosticsPage: 'events' }), 210, 230);
  fit('精简用量', settings('usage'), 385, 435);
  const statsHeight = (chatCompactUsage, usageToggled) => settings('usage', { chatCompactUsage, usageToggled });
  assert.equal(statsHeight(true, true), statsHeight(false, false));
  assert.equal(statsHeight(false, true), statsHeight(true, false));
  assert.ok(statsHeight(true, true) > statsHeight(true, false));
  fit('权限设置', settings('permissions'), 440, 480);

  const pairing = fit('配对首页', height('pairing'), 440, 475);
  const scan = height('pairing', { pairingPage: 'scan' });
  assert.ok(scan < pairing);
  assert.ok(height('pairing', { ossCode: '12345678' }) >= scan + 120);
  assert.equal(height('pairing', { pairingPage: '', pairingViewPage: 'scan' }), pairing);
  assert.equal(height('pairing', { pairingPage: 'link', keyboardOpen: true }), 620);
  const local = height('pairing', { pairingPage: 'local', keyboardOpen: false });
  assert.ok(height('pairing', { hostPairRunning: true, hostPairUri: 'qa' }) >= local + 200);
  const device = fit('设备管理', height('devicecontrol'), 385, 415);
  assert.ok(height('devicecontrol', { devicePage: 'wireless' }) > device);
  assert.ok(height('devicecontrol', { devicePage: 'headset' }) < 460);
  const harmony = fit('鸿蒙设置', height('harmony'), 470, 490);
  let opened = 0;
  ui.openNativeCloudSync = () => { opened++; };
  ui.openHarmonyPage('cloud');
  assert.equal(opened, 1, '直接进入原生备份浮窗');
  assert.equal(ui.harmonyPage, '', '不展示重复说明页');
  for (const page of ['floating', 'privacy']) {
    ui.openHarmonyPage(page);
    assert.equal(ui.harmonyPage, page);
    assert.ok(height('harmony') < harmony);
  }
  ui.snap.jobs = [{id:'demo',label:'echo demo',status:'completed'}];
  fit('单任务',height('backgroundJobs'),220,253);
  ui.snap.jobOutput = {jobId:'demo',text:'demo',done:true,duplicateChannel:true};
  fit('短输出',height('backgroundJobs'),325,355);
  const compactJob = height('backgroundJobs');
  ui.snap.jobOutput.text = 'one\ntwo\n'.repeat(2);
  assert.equal(height('backgroundJobs'),compactJob,'按已合并的两行输出测量，不预留重复输出和末尾换行');
  ui.snap.jobOutput.text = 'long\n'.repeat(90);
  assert.equal(height('backgroundJobs'),620);
  ui.snap.jobOutput = {jobId:'demo',text:'demo',done:false};
  assert.equal(height('backgroundJobs'),620);
  const running = { ...ui.snap.jobs[0], status: 'running' };
  ui.hub = { openJobOutput: () => true, closeJobOutput() {} };
  ui.messageSessionCurrent = () => true;
  assert.equal(ui.openBackgroundJobOutput(running), true);
  ui.snap.jobOutput.done = true;
  assert.equal(height('backgroundJobs'),620,'完成时保持正在阅读的任务输出高度');
  ui.snap.jobs[0].jobScope = 2;
  assert.equal(height('backgroundJobs'),620,'自动重订阅后完成时不改变阅读位置');
  ui.snap.jobs[0].startedAt = 123;
  assert.equal(height('backgroundJobs'),compactJob,'新任务复用同一编号不继承高度');
  delete ui.snap.jobs[0].startedAt;
  ui.turnPanelGeneration = 2;
  assert.equal(height('backgroundJobs'),compactJob,'另一会话的同名任务不继承高度');
  ui.turnPanelGeneration = undefined;
  ui.closeBackgroundJobOutput();
  assert.equal(height('backgroundJobs'),compactJob,'返回后清除保持标记');
  assert.equal(ui.openBackgroundJobOutput(ui.snap.jobs[0]),true);
  assert.equal(height('backgroundJobs'),compactJob,'重开已结束任务按内容收紧');
  ui.snap.jobOutput = undefined;
  ui.snap.todos = Array.from({length:4},()=>({content:'Draft outline'}));
  fit('四条短任务',height('turnTodos'),340,365);
  ui.snap.todos[0].content = '第一行\n第二行';
  assert.equal(height('turnTodos'),366);
  ui.snap.todos[0].content = '长任务'.repeat(600);
  assert.equal(height('turnTodos'),620);
  fit('MOSS', height('moss'), 325, 340);
  fit('账号入口', height('account'), 415, 450);
  assert.equal(height('account', { accountWebUrl: 'qa' }), 760);
  const host = fit('主机选择', ui.hostPickerHeight(), 405, 425);
  ui.hosts = list(2);
  assert.equal(ui.hostPickerHeight(), host + 130);
  ui.hosts = list(20);
  assert.equal(ui.hostPickerHeight(), 600);
  Object.assign(ui, { hosts: [{ id: 'paired' }], hostEditId: 'paired', hostEditName: ' New ', hostSaving: false,
    hostPickerOpen: true, hostNameOf: () => 'Old', activeHostId: 'paired' });
  ui.notice = '上一页状态';
  fit('主机编辑不重复计入按钮和上一页提示', ui.hostPickerHeight(), 250, 260);
  ui.notice = '';
  assert.equal(ui.hostEditAllowed(true), false, '当前主机不能移除');
  assert.equal(ui.hostEditAllowed(false), true);
  for (const name of ['   ', ' Old ']) {
    ui.hostEditName = name;
    assert.equal(ui.hostEditAllowed(false), false);
  }
  ui.activeHostId = '';
  assert.equal(ui.hostEditAllowed(true), true);
  for (const state of ['hostSaving', 'hostsChecking', 'hostsLoading', 'connectBusy']) {
    ui[state] = true;
    assert.equal(ui.hostEditAllowed(true), false);
    ui[state] = false;
  }
  ui.hostEditId = 'gone';
  assert.equal(ui.hostEditAllowed(true), false);
  ui.hostEditId = '';
  assert.equal(ui.hostEditAllowed(true), false);
  ui.hostPickerOpen = false;

  const capture = fit('四项扫描菜单', height('capture'), 320, 350);
  assert.equal(height('capture', { bottomInset: 0 }), capture - 20);
  assert.equal(height('capture', { bottomInset: 20, notice: '提示' }), capture + 48);
  assert.equal(height('capture', { notice: '一\n二\n三\n四' }), capture + 84);
  fit('添加菜单', height('composer', { notice: '' }), 440, 475);
  const quote = height('quotePreview', { quoteBody: '中'.repeat(20) });
  assert.ok(height('quotePreview', { shellWidth: 290 }) > quote);
  assert.equal(height('quotePreview', { quoteBody: '长'.repeat(8000) }), 438);
  const small = height('replyFeedback');
  assert.ok(height('replyFeedback', { shellWidth: 390 }) < small);
  assert.equal(height('sessionFeedback', { keyboardOpen: true }), 620);
  for (const key of ['goal', 'sessionGoal', 'turnQueue', 'officeReveal']) assert.equal(height(key), SheetSize.LARGE);
  ui.keyboardOpen = false;
  const oldQueue = ui.snap.queued;
  ui.snap.queued = [{placement:'queued', text:'First'}, {placement:'queued', text:'Second'}];
  ui.snap.running = true;
  const batch = height('turnQueue');
  assert.equal(batch, ui.sheetFrameHeight(false) + 22 + 2 * 94 + 68);
  ui.snap.queued[0].placement = 'steering';
  assert.equal(height('turnQueue'), batch - 68);
  ui.snap.queued[1].attachments = [{kind:'image',previewable:true}];
  assert.equal(height('turnQueue'), batch - 68 + 61);
  ui.snap.queued[1].text = 'long message '.repeat(200);
  assert.equal(height('turnQueue'), 620);
  ui.snap.queued = oldQueue;
  ui.snap.running = false;
  for (const key of ['messageSearch', 'turnOutline', 'historyImage', 'sentDocument',
    'changeReview', 'compactPreview']) assert.equal(height(key), SheetSize.LARGE);
  assert.equal(height('messageSearch', {searchPlanHeight: 210}),326);
  assert.equal(height('messageSearch', {searchPlanHeight: 610}),SheetSize.LARGE);
  assert.equal(height('messageSearch', {searchPlanHeight: 0}),SheetSize.LARGE);
  assert.equal(height('sessionSchedule', { panelPage: '', scheduleBodyHeight: 0 }), 248);
  assert.equal(height('sessionSchedule', { panelPage: '', scheduleBodyHeight: 200 }), 390);
  assert.equal(height('sessionSchedule', { panelPage: 'scheduleDetail', scheduleBodyHeight: 0 }), 400);
  assert.equal(height('sessionSchedule', { panelPage: 'scheduleEdit', scheduleBodyHeight: 0 }), 500);
  assert.equal(height('sessionSchedule', { panelPage: 'scheduleDetail', scheduleBodyHeight: 300 }), 490);
  assert.equal(height('sessionSchedule', { panelPage: 'scheduleEdit', scheduleBodyHeight: 470 }), 620);
  assert.equal(height('sessionSchedule', { panelPage: '', scheduleBodyHeight: 470 }), SheetSize.LARGE);
  assert.equal(height('sessionSchedule', { panelPage: 'scheduleNew', scheduleBodyHeight: 0, keyboardOpen: true }), SheetSize.LARGE);
  ui.keyboardOpen = false; ui.panelPage = ''; ui.scheduleBodyHeight = 0;
  const planPreview = (changes = {}) => height('planPreview', { planPreviewMarkdown: '短计划正文',
    planPreviewBodyHeight: 0, planPreviewFinding: false, keyboardOpen: false, notice: '', shellWidth: 390,
    materialSupported: true, ...changes });
  assert.equal(planPreview(), 239, '短计划按估算正文收敛，不再固定大浮窗');
  assert.equal(planPreview({ materialSupported: false }), 227, '不支持沉浸材质时按钮栏回落 44vp');
  assert.equal(planPreview({ planPreviewBodyHeight: 24 }), 230, '实测正文高度优先于首帧估算');
  assert.equal(planPreview({ planPreviewBodyHeight: 400 }), 606);
  assert.equal(planPreview({ planPreviewBodyHeight: 400, notice: '提示' }), SheetSize.LARGE, '提示把短计划推过上限时回落大浮窗');
  assert.equal(planPreview({ planPreviewMarkdown: '长'.repeat(400) }), SheetSize.LARGE, '超长估算保持大浮窗滚动');
  assert.equal(planPreview({ planPreviewBodyHeight: 600 }), SheetSize.LARGE, '超长实测保持大浮窗滚动');
  assert.equal(planPreview({ planPreviewFinding: true }), SheetSize.LARGE, '计划内搜索中保持大浮窗');
  assert.equal(planPreview({ keyboardOpen: true }), SheetSize.LARGE, '键盘展开时保持大浮窗');
  ui.keyboardOpen = false;
  assert.equal(height('officeReveal', { officeHeight: 351 }), 351);
  assert.equal(height('sessionExport'), 364);
  assert.equal(height('terminal', { panelPage: '', terminalExpanded: false }), 292);
  assert.equal(height('terminal', { panelPage: '', terminalExpanded: true }), 620);
  assert.equal(height('terminal', { panelPage: '', terminalExpanded: false, terminalAgentsVisible: true }), 340);
  assert.equal(height('terminal', { panelPage: '', terminalExpanded: false, terminalAgentsVisible: false }), 292);
  assert.equal(height('terminal', { terminalCleanupVisible:true }),344);
  assert.equal(height('terminal', { terminalAgentsVisible:true }),392);
  assert.equal(height('terminal', { terminalExpanded:true }),620);
  ui.terminalCleanupVisible=false;
  assert.equal(height('terminal', { panelPage: 'terminalOptions', terminalExpanded: false, terminalOptionsHeight: 90 }), 242);
  assert.equal(height('terminal', { panelPage: 'terminalOptions', terminalExpanded: true, terminalOptionsHeight: 310 }), 446);
  assert.equal(height('terminal', { panelPage: 'terminalOptions', keyboardOpen: true, terminalOptionsHeight: 720 }), 620);
  ui.keyboardOpen = false; ui.terminalExpanded = false; ui.panelPage = '';
  assert.equal(height('files', { panelPage: 'fileTools', fileToolsHeight: 208 }), 334);
  assert.equal(height('files', { panelPage: '' }), 620);
  ui.snap.filePreview = {name:'Report.HTM'};
  assert.equal(height('files'), SheetSize.LARGE);
  ui.snap.filePreview = {name:'report.txt'};
  assert.equal(height('files', { keyboardOpen:true }), SheetSize.LARGE);
  assert.equal(height('files', { keyboardOpen:false }), 620);
  delete ui.snap.filePreview;

  const back = (sheet, page) => {
    ui.sheet = sheet;
    ui.panelPage = page;
    return ui.panelBackStep();
  };
  assert.equal(back('sessionSchedule', 'scheduleEdit'), true);
  assert.equal(ui.panelPage, 'scheduleDetail');
  assert.equal(back('sessionSchedule', 'scheduleHistory'), true);
  assert.equal(ui.panelPage, 'scheduleDetail');
  assert.equal(back('sessionSchedule', 'scheduleDetail'), true);
  assert.equal(ui.panelPage, '');
  assert.equal(back('sessionSchedule', 'scheduleNew'), true);
  assert.equal(ui.panelPage, '');
  assert.equal(back('sessionSchedule', ''), false);
  assert.equal(ui.panelPage, '');
  assert.equal(height('terminal',{panelPage:'terminalFind',keyboardOpen:true}),SheetSize.LARGE);
  ui.getUIContext=()=>({getFocusController:()=>({clearFocus(){}})});
  assert.equal(back('terminal','terminalFind'),true);
  assert.equal(ui.panelPage,'');
  assert.equal(back('terminal', 'terminalOptions'), true);
  assert.equal(ui.panelPage, '');
  assert.equal(back('terminal', ''), false);
  assert.equal(back('files', 'fileTools'), true);
  assert.equal(ui.panelPage, '');
  assert.equal(back('files', ''), false);
  assert.equal(back('settings', 'terminalOptions'), false);
  assert.equal(ui.panelPage, 'terminalOptions');
  ui.sheet = '';
  ui.panelPage = '';
}

replay(source);
if (process.argv.includes('--self-test')) {
  const mutations = [
    ['height: this.featureSheetHeight(),', 'height: 620,'],
    ['height: this.hostPickerHeight(),', 'height: 600,'],
    ['96 + this.bottomInset', '96'],
    ['actions ? 82 : 0', '0'],
    ['this.modelPickShowList || !this.modelPickModel', 'false'],
    ['2 * 64 + 30;', '5 * 64 + 30;'],
    ['5 * 64 + 30', '4 * 64 + 30', 'modelsSettingsHeight'],
    ["this.sheet === 'modelsettings' && this.modelsPage === 'retry'", 'false', 'modelsSettingsHeight'],
    ["return this.sheet === 'modelsettings' && this.modelsPage.length === 0;", 'return false;', 'modelsAddBottomActive'],
    ['this.sheet === \'new\' || (defaults && this.snap.connected && count > 0)', 'false'],
    ['if (this.permissionConfirmOpen) {', 'if (false) {', 'permissionSheetHeight'],
    ['count * 62 : 196', 'count * 82 : 196'],
    ['Math.max(1, rows) * 57', '56'],
    ['this.sheetFrameHeight(this.generalItemActionVisible())', 'this.sheetFrameHeight(true)'],
    ['this.openNativeCloudSync();', '', 'openHarmonyPage'],
    ['jobOutputCopy(output, false).trimEnd()', 'output.text'],
    ['frame + 216 + (command - 1) * 21', 'frame + 216 + (command - 1) * 21 + (output.duplicateChannel ? 40 : 0)'],
    ['this.ossCode ? 136 : 0', '0'],
    ['this.shellWidth < 374 ? 45 : 0', '0'],
    ['this.keyboardOpen && ((this.sheet', 'false && ((this.sheet'],
    ['30 + 18 * this.sheetLines(this.notice, 12, 80, 3)', '0'],
    ['this.sheet === \'changeReview\' ? SheetSize.LARGE', 'this.sheet === \'changeReview\' ? 620'],
    ['this.sheet === \'planPreview\' ? this.planPreviewSheetHeight(notice)', 'this.sheet === \'planPreview\' ? SheetSize.LARGE'],
    ['if (this.keyboardOpen || this.planPreviewFinding) { return SheetSize.LARGE; }', 'if (this.keyboardOpen) { return SheetSize.LARGE; }', 'planPreviewSheetHeight'],
    ['this.planPreviewBodyHeight > 0 ? this.planPreviewBodyHeight', 'false ? this.planPreviewBodyHeight', 'planPreviewSheetHeight'],
    ['return total > PLAN_PREVIEW_FIT_MAX_VP ? SheetSize.LARGE : total;', 'return total;', 'planPreviewSheetHeight'],
    ['return 34 + (this.materialSupported ? 56 : 44);', 'return 56;', 'planPreviewChrome'],
    ['this.terminalOptionsHeight + 136','500', 'featureSheetHeight'],
    ['this.fileToolsHeight + 126','520', 'featureSheetHeight'],
    ["if (this.sheet === 'sessionSchedule' && !this.keyboardOpen) {", 'if (false) {', 'featureSheetHeight'],
    ["if (this.panelPage === 'scheduleEdit' || this.panelPage === 'scheduleHistory') {", 'if (false) {', 'panelBackStep'],
    ['page: $panelPage,', "page: '',"]
  ];
  for (const [from, to, method] of mutations) {
    const start = method ? source.indexOf('  private ' + method + '(') : 0;
    const at = source.indexOf(from, start);
    assert.ok(at >= 0, '找不到变异位置 ' + from);
    assert.throws(() => replay(source.slice(0, at) + to + source.slice(at + from.length)),
      assert.AssertionError, '未检出回归 ' + from);
  }
  console.log('PASS 浮窗高度回放与 ' + mutations.length + ' 项变异自检');
} else {
  console.log('PASS 浮窗高度、子页切换、提示、键盘避让和窄屏回放');
}
