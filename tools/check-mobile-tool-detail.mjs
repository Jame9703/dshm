#!/usr/bin/env node
/** 手机工具详情浮窗门禁：静态接线守卫 + 隔离 VM 回放 MobileShell 工具详情状态机，不连接 Host、设备或网络。 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8').replaceAll('\r', '');
const shell = read('phone/src/main/ets/mobile/MobileShell.ets');
const replyComponent = read('phone/src/main/ets/mobile/MobileQuestionReply.ets');
const resourceDir = 'phone/src/main/resources/base/element/';
const resources = new Map();
for (const file of readdirSync(new URL('../' + resourceDir, import.meta.url))) {
  if (!file.endsWith('.json')) { continue; }
  let data;
  try { data = JSON.parse(read(resourceDir + file)); } catch { continue; }
  for (const entry of Array.isArray(data.string) ? data.string : []) {
    if (entry && typeof entry.name === 'string' && typeof entry.value === 'string') resources.set(entry.name, entry.value);
  }
}
const skippedLabel = resources.get('mobile_question_reply_skipped') ?? '已跳过';
const answerLabel = resources.get('mobile_question_reply_answer_label') ?? '回答：';

const itemA = { id: 'a', toolOutput: 'RAW OUTPUT A' };
const itemB = { id: 'b', toolOutput: 'RAW OUTPUT B' };

const methodBlock = (source, name) => {
  const match = source.match(new RegExp('^  (?:private )?(?:async )?' + name + '\\([\\s\\S]*?^  \\}', 'm'));
  assert.ok(match, '缺少 MobileShell.' + name);
  return match[0];
};

const declaredMethods = (source) => {
  const names = new Set();
  for (const line of source.split('\n')) {
    const match = line.match(/^  (?:(?:private|public|protected|async)\s+)*([A-Za-z_]\w*)\s*\(/);
    if (match) { names.add(match[1]); }
  }
  return names;
};

function toolDetailFields(source) {
  const names = ['toolDetailRaw', 'toolDetailBodyHeight', 'toolDetailTicket', 'toolDetailOwner',
    'toolDetailGeneration', 'toolDetailHost', 'toolDetailHostRevision', 'toolDetailSession'];
  const fields = names.map(name => {
    const match = source.match(new RegExp(
      '^  (?:@\\w+(?:\\([^)]*\\))?\\s+)*(?:private\\s+)?' + name +
      '\\s*:\\s*(?:number|boolean|string)\\s*=\\s*([^;\\n]+);', 'm'));
    assert.ok(match, '缺少工具详情字段 ' + name);
    const value = match[1].trim();
    assert.ok(/^(?:-?\d+(?:\.\d+)?|true|false|'[^']*'|"[^"]*")$/.test(value), '字段初值必须为常量: ' + name);
    return name + ' = ' + value + ';';
  });
  assert.ok(source.match(
    /^  (?:@\w+(?:\([^)]*\))?\s+)*(?:private\s+)?toolDetailTodo\s*:\s*TodoHistory\s*\|\s*undefined\s*=\s*undefined;/m),
  '缺少工具详情字段 toolDetailTodo');
  fields.push('toolDetailTodo = undefined;');
  return fields.join('\n');
}

const METHODS = ['toolDetailCurrent', 'toolDetailOpen', 'clearToolDetail', 'openToolDetail',
  'openToolDetailRaw', 'closeToolDetailRaw', 'toolDetailCopyText', 'toolDetailCopyAvailable', 'copyToolDetailResult',
  'messageSessionCurrent'];

const ToolState = { PENDING: 'pending', RUNNING: 'running', SUCCESS: 'success', FAILED: 'failed', REJECTED: 'rejected' };
const TrajectoryKind = { MESSAGE: 'message', REASONING: 'reasoning', TOOL: 'tool', SUBAGENT: 'subagent',
  DELIVERABLE: 'deliverable', GOAL: 'goal', JOB: 'job', ERROR: 'error', COMPACTION: 'compaction', WORKFLOW: 'workflow' };

const todoModel = [
  read('connection/src/main/ets/protocol/JsonValue.ets'),
  read('phone/src/main/ets/mobile/MobileSecretDisplay.ets'),
  read('phone/src/main/ets/mobile/MobileTodoHistory.ets')
].join('\n').replace(/^import .*$/gm, '').replace(/^export /gm, '');
const realTodoHistory = runInNewContext(stripTypeScriptTypes(todoModel + '\n({ todoHistory })'),
  { ToolState, TrajectoryKind }).todoHistory;

const resourceName = (value) => {
  if (typeof value === 'string') { return value.startsWith('app.string.') ? value.slice(11) : value; }
  if (value && typeof value === 'object' && typeof value.name === 'string') {
    return value.name.startsWith('app.string.') ? value.name.slice(11) : value.name;
  }
  return '';
};
const $r = (name) => ({ name: typeof name === 'string' ? name : '' });
const localized = (_context, resource) => {
  const key = resourceName(resource);
  return resources.get(key) ?? (typeof resource === 'string' ? resource : '');
};
const localizedOr = (context, resource, fallback) => {
  const value = localized(context, resource);
  return value.length > 0 ? value : (typeof fallback === 'string' ? fallback : '');
};
const getContext = () => ({});
const vmWithResources = (extra) => ({
  $r, localized, localizedOr, getContext, ToolState, TrajectoryKind, ...extra
});

function collectMethods(source) {
  const names = declaredMethods(source);
  for (const name of METHODS) { assert.ok(names.has(name), '缺少 MobileShell.' + name); }
  const queue = METHODS.slice();
  if (names.has('replyCopyText')) { queue.push('replyCopyText'); }
  if (names.has('toolOutcome') && methodBlock(source, 'toolOutcome').includes('TrajectoryKind.GOAL')) {
    queue.push('toolOutcome');
  }
  const seen = new Set();
  const blocks = [];
  while (queue.length > 0) {
    const name = queue.shift();
    if (seen.has(name) || !names.has(name)) { continue; }
    seen.add(name);
    const block = methodBlock(source, name);
    blocks.push(block);
    for (const call of block.matchAll(/this\.([A-Za-z_]\w*)\s*\(/g)) {
      if (names.has(call[1]) && !seen.has(call[1])) { queue.push(call[1]); }
    }
  }
  return { code: blocks.join('\n'), names, included: seen };
}

function extraFields(source, code, methodNames, existing) {
  let out = '';
  for (const ref of new Set([...code.matchAll(/this\.([A-Za-z_]\w*)/g)].map(match => match[1]))) {
    if (existing.has(ref) || methodNames.has(ref)) { continue; }
    const scalar = source.match(new RegExp('^  (?:@\\w+(?:\\([^)]*\\))?\\s+)*(?:private\\s+)?' + ref +
      '\\s*:\\s*(?:number|boolean|string)\\s*=\\s*([^;\\n]+);', 'm'));
    if (scalar && /^(?:-?\d+(?:\.\d+)?|true|false|'[^']*'|"[^"]*")$/.test(scalar[1].trim())) {
      existing.add(ref);
      out += ref + ' = ' + scalar[1].trim() + ';\n';
      continue;
    }
    const list = source.match(new RegExp('^  (?:@\\w+(?:\\([^)]*\\))?\\s+)*(?:private\\s+)?' + ref +
      '\\s*:\\s*[^=\\n]+=\\s*\\[\\];', 'm'));
    if (list) {
      existing.add(ref);
      out += ref + ' = [];\n';
    }
  }
  return out;
}

function exportedReplyCopy(source) {
  const match = source.match(/^export function replyCopyText\([\s\S]*?^}/m);
  if (!match) { return undefined; }
  try {
    const helpers = [...source.matchAll(/^(?:export )?function [A-Za-z_]\w*\([\s\S]*?^}/gm)]
      .map(entry => entry[0]).filter(entry => !entry.startsWith('export function replyCopyText')).join('\n');
    const constants = [...source.matchAll(/^(?:export )?const [A-Za-z_]\w*[^=\n]*=\s*[^;\n]+;/gm)]
      .map(entry => entry[0]).join('\n');
    return runInNewContext(stripTypeScriptTypes(constants + '\n' + match[0].replace(/^export /, '') + '\n' +
      helpers + '\nreplyCopyText'), vmWithResources({ copyMobileText() {} }));
  } catch {
    return undefined;
  }
}

function compile(source) {
  const existing = new Set();
  const baseFields = toolDetailFields(source);
  for (const line of baseFields.split('\n')) { existing.add(line.split(' ')[0]); }
  const methods = collectMethods(source);
  const fields = baseFields + '\n' + extraFields(source, methods.code, declaredMethods(source), existing);
  const code = 'class Shell {\n' + fields + '\n' + methods.code + '\n}\nShell';
  const copied = [];
  const masked = [];
  const externalReplyCopy = exportedReplyCopy(replyComponent);
  assert.equal(typeof externalReplyCopy, 'function', 'MobileQuestionReply 需导出可执行的 replyCopyText');
  const Shell = runInNewContext(stripTypeScriptTypes(code), vmWithResources({
    copyMobileText(context, text) { copied.push({ context, text }); },
    maskedDisplay(text) { masked.push(text); return 'MASKED[' + text + ']'; },
    replyCopyText: externalReplyCopy,
    todoHistory: realTodoHistory
  }));
  return { Shell, copied, masked, methodNames: methods.included, externalReplyCopy };
}

function makeState(Shell) {
  const state = new Shell();
  const ui = { getFocusController: () => ({ clearFocus: () => { state.focusClears++; } }),
    getHostContext: () => ({}) };
  Object.assign(state, {
    sheet: '', pendingSheetVisible: false, connectBusy: false, notice: '',
    active: true, detailOpen: true, activeHostId: 'hostA', composerHost: 'hostA',
    composerSession: 'sessA', composerKey: 'hostA|hostA|sessA', connectGeneration: 3,
    focusClears: 0, focusRestores: 0, showCalls: [], closeCount: 0,
    fileResults: new Map(), commandResults: new Map()
  });
  state.snap = { selectedSessionId: 'sessA', sessionActionHost: 2, trajectory: [itemA, itemB] };
  state.hubState = { selectedSessionId: 'sessA', trajectory: [itemA, itemB] };
  state.hubHostRev = 2;
  state.hub = {
    snapshot: () => state.hubState,
    terminalHostRevision: () => state.hubHostRev
  };
  state.uiContext = ui;
  state.getUIContext = () => state.uiContext;
  state.showSheet = function (name) { this.showCalls.push(name); this.sheet = name; };
  state.closeSheet = function () { this.closeCount++; this.sheet = ''; };
  state.cancelComposerFocusRestore = function () { this.focusRestores++; };
  state.expandedFileResult = function (item) { return this.fileResults.get(item); };
  state.expandedCommandResult = function (item) { return this.commandResults.get(item); };
  return state;
}

function verifyView(source, labels) {
  for (const name of ['mobile_tool_show_raw', 'mobile_tool_hide_raw', 'mobile_tool_copy_result']) {
    assert.ok((labels.get(name) ?? '').trim().length > 0, '缺少工具详情文案 ' + name);
  }
  assert.match(source, /@State private toolDetailRaw: boolean = false;/, '原始数据必须默认隐藏');
  assert.match(source, /private toolDetailItem: TrajectoryItem \| undefined = undefined;/);
  const body = methodBlock(source, 'ToolDetailBody');
  assert.ok(!body.includes('toolDetailRaw') && !body.includes('toggleToolDetailRaw'),
    '工具详情默认页不得内联展开或开关原始数据');
  assert.ok(!body.includes('activityLabel(item, true)'), '工具详情默认页不得渲染原始数据');
  assert.ok(body.includes("Button($r('app.string.mobile_tool_show_raw'))"), '原始数据按钮需固定进入独立子页文案');
  assert.ok(/\.onClick\(\(\): void => \{\s*if \(this\.toolDetailOpen\(item\)\) \{ this\.openToolDetailRaw\(\); \}\s*\}\)/.test(body),
    '原始数据按钮需校验当前条目后打开独立子页');
  const raw = methodBlock(source, 'ToolDetailRawContent');
  const rawGuard = '  ToolDetailRawContent(item: TrajectoryItem) {\n    if (this.toolDetailOpen(item) && this.toolDetailRaw) {\n      Scroll() {';
  const rawAt = raw.indexOf(rawGuard);
  assert.ok(rawAt === 0, '原始数据子页必须同时受当前条目与子页态保护');
  assert.ok(raw.includes("if (this.toolDetailOpen(item) && this.toolDetailRaw) { this.toggleTool('stderr:' + item.id); }"),
    '原始数据子页的重复输出开关同样需校验当前性与子页态');
  assert.equal([...source.matchAll(/activityLabel\(item, true\)/g)].length, 1, '原始数据仅在独立子页渲染一次');
  const rawLabels = [...raw.matchAll(/activityLabel\(item, true\)/g)];
  assert.equal(rawLabels.length, 1, '独立子页仅渲染原始数据一次');
  assert.ok(rawLabels[0].index > rawAt, '子页默认关闭时不得渲染原始数据');
  assert.ok(raw.includes('.copyOption(CopyOptions.LocalDevice)') && !raw.includes('.maxLines('), '原始数据子页需完整可选展示');
  assert.ok(raw.includes('if (this.toolDetailOpen(item) && this.toolDetailRaw && Number.isFinite(height)'),
    '原始数据子页高度回传需校验当前性与子页态');
  const sheet = methodBlock(source, 'ToolDetailSheetContent');
  assert.ok(sheet.includes('if (this.toolDetailOpen(item)) {'), '工具详情浮窗需校验当前条目');
  assert.ok(sheet.includes('Stack({ alignContent: Alignment.TopStart })'), '工具详情需以层叠容器承载常驻原页与独立技术详情层');
  const rawCallGuard = '          if (this.toolDetailRaw) {\n            this.ToolDetailRawContent(item)\n          }';
  const rawCallAt = sheet.indexOf(rawCallGuard);
  assert.ok(rawCallAt > 0, '原始数据子页必须受子页态门控后才加载');
  const defaultLayer = sheet.slice(0, rawCallAt);
  const rawLayer = sheet.slice(rawCallAt);
  assert.ok(defaultLayer.includes('this.ToolDetailBody(item)'), '原详情页需常驻于技术详情层之前');
  assert.ok(defaultLayer.includes(".translate({ x: this.toolDetailRaw ? '-28%' : '0%' })"), '技术详情展开时原详情页需滑出');
  assert.ok(defaultLayer.includes('.opacity(this.toolDetailRaw ? 0 : 1)'), '技术详情展开时原详情页必须隐藏');
  assert.ok(defaultLayer.includes('.hitTestBehavior(this.toolDetailRaw ? HitTestMode.BLOCK_DESCENDANTS : HitTestMode.Default)'),
    '技术详情展开时原详情页必须阻止触摸');
  assert.ok(rawLayer.includes(".translate({ x: this.toolDetailRaw ? '0%' : '28%' })"), '技术详情层需独立弹簧滑入');
  assert.ok(rawLayer.includes('.opacity(this.toolDetailRaw ? 1 : 0)'), '技术详情层仅在子页态显示');
  assert.ok(rawLayer.includes('.hitTestBehavior(this.toolDetailRaw ? HitTestMode.Default : HitTestMode.BLOCK_DESCENDANTS)'),
    '技术详情层隐藏时必须阻止触摸');
  assert.equal([...sheet.matchAll(/curves\.springMotion\(0\.34, 0\.86\)/g)].length, 2, '原详情页与技术详情层均需弹簧滑动');
  assert.equal([...source.matchAll(/this\.ToolDetailRawContent\(/g)].length, 1,
    '原始数据子页仅允许从工具详情浮窗进入');
  const ownerAt = source.indexOf('export struct MobileShell {');
  assert.ok(ownerAt >= 0, '缺少 MobileShell 组件');
  const rootAt = source.indexOf('\n  build() {\n', ownerAt);
  assert.ok(rootAt > ownerAt, '缺少 MobileShell 根页面 build');
  const rootEnd = source.indexOf('\n  }\n', rootAt + 1);
  const root = source.slice(rootAt, rootEnd > rootAt ? rootEnd : source.length);
  assert.ok(!root.includes('ToolDetailRawContent') && !root.includes('activityLabel(item, true)') &&
    !root.includes('openToolDetailRaw'), '主页不得直接展开原始数据');
  const tabs = methodBlock(source, 'RootTabsStack');
  assert.ok(!tabs.includes('ToolDetailRawContent') && !tabs.includes('activityLabel(item, true)'),
    '主页页签不得直接展开原始数据');
  for (const name of ['openToolDetailRaw', 'closeToolDetailRaw']) {
    assert.ok(methodBlock(source, name).includes('this.toolDetailCurrent(this.toolDetailTicket)'),
      name + '需校验当前性');
  }
  assert.ok(methodBlock(source, 'sheetDismissHandled').includes(
    "    if (this.sheet === 'toolDetail' && this.toolDetailRaw) { return true; }\n"),
  '系统关闭回调需接管原始数据子页');
  assert.ok(methodBlock(source, 'sheetCanGoBack').includes(
    "    if (this.sheet === 'toolDetail' && this.toolDetailRaw) { return true; }\n"),
  '顶栏返回钮需识别原始数据子页');
  assert.ok(methodBlock(source, 'sheetGoBack').includes(
    "    if (this.sheet === 'toolDetail' && this.toolDetailRaw) { this.closeToolDetailRaw(); return; }\n"),
  '顶栏返回需先退出原始数据子页');
  assert.ok(methodBlock(source, 'onShellBackTick').includes(
    "    if (this.sheet === 'toolDetail' && this.toolDetailRaw) {\n      this.closeToolDetailRaw();\n      return;\n    }\n"),
  '系统返回键需先退出原始数据子页');
  assert.match(source,
    /if \(action\.reason === DismissReason\.PRESS_BACK && this\.sheet === 'toolDetail' && this\.toolDetailRaw\) \{\s*this\.closeToolDetailRaw\(\);\s*return;\s*\}/,
    '系统返回手势需先退出原始数据子页');
  const copyTab = methodBlock(source, 'ToolDetailCopyTabBar');
  assert.ok(copyTab.includes("this.toolDetailTodo?.baseline === 'previous'"));
  assert.ok(copyTab.includes("this.toolDetailFull = !this.toolDetailFull;"));
  assert.ok(copyTab.includes("actionButtonMaterial(neutralTint())"));
  assert.ok(copyTab.includes("mobile_todo_history_copy_list"));
  assert.ok(copyTab.includes("app.string.mobile_tool_copy_result"), '复制按钮缺少文案');
  assert.ok(copyTab.includes('.enabled(this.toolDetailOpen(item))') && copyTab.includes('mobile_tool_done'), '无可复制内容时显示完成');
  assert.ok(copyTab.includes('if (this.toolDetailCopyAvailable(item)) { this.copyToolDetailResult(item); }') && copyTab.includes('else { this.closeSheet(); }'), '复制与完成动作');

  assert.ok(methodBlock(source, 'showSheet').includes(
    "      if (this.sheet === 'toolDetail' && name !== 'toolDetail') {\n" +
    "        this.rememberToolDetailOrigin(name);\n" +
    "        this.clearToolDetail();\n" +
    "      } else if (this.toolDetailReturnTicket > 0 && !this.toolDetailChildSheet(name)) {\n" +
    "        this.clearToolDetailReturn();\n" +
    "      }"),
  '切换到其它浮窗时必须清理工具详情，仅保留来自 toolDetail 的子浮层一次性返回来源');
  assert.ok(methodBlock(source, 'resetSheetState').includes(
    '    this.clearToolDetail();\n    this.clearToolDetailReturn();'),
  '关闭浮窗时必须清理工具详情及返回来源');
  assert.ok(methodBlock(source, 'onActiveHostStorageChanged').includes(
    "if (this.sheet === 'toolDetail') { this.closeSheet(); }"), '主机存储变化必须关闭工具详情');
  assert.ok(source.includes(
    "    if (this.sheet === 'toolDetail' && !this.toolDetailCurrent(this.toolDetailTicket)) {\n" +
    "      this.closeSheet();\n    }"), '快照更新后失效的工具详情必须关闭');
  assert.ok(source.includes(
    "      } else if (this.sheet === 'toolDetail' && this.toolDetailItem !== undefined &&\n" +
    "        this.toolDetailCurrent(this.toolDetailTicket)) {\n" +
    "        this.ToolDetailSheetContent(this.toolDetailItem)"), '工具详情正文需校验当前性');
  assert.ok(source.includes(
    "      } else if (this.sheet === 'toolDetail' && this.toolDetailItem !== undefined &&\n" +
    "        this.toolDetailCurrent(this.toolDetailTicket)) {\n" +
    "        this.ToolDetailCopyButton(this.toolDetailItem)"), '工具详情复制条需校验当前性');
}

function verifyState(source) {
  const { Shell, copied, masked } = compile(source);

  const fresh = makeState(Shell);
  assert.equal(fresh.toolDetailRaw, false, '原始数据默认关闭');
  assert.equal(fresh.toolDetailBodyHeight, 0);
  {
    const s = makeState(Shell);
    const current = { ...itemA };
    s.reusedToolItems = new WeakMap([[itemA, current]]);
    s.snap.trajectory = [current];
    s.openToolDetail(itemA);
    assert.equal(s.sheet, '', '快照与 Hub 不同步不得打开');
    s.hubState.trajectory = [current];
    s.openToolDetail({ ...itemA });
    assert.equal(s.sheet, '', '同 ID 的非复用对象不能冒用本轮映射');
    s.openToolDetail(itemA);
    assert.equal(s.toolDetailItem, current, '复用行的点击应绑定当前快照对象');
    assert.equal(s.toolDetailOpen(current), true);
    assert.equal(s.toolDetailOpen(itemA), false);
  }
  assert.equal(fresh.toolDetailTicket, 0);
  assert.equal(fresh.toolDetailItem, undefined);
  assert.equal(fresh.toolDetailOwner, '');
  assert.equal(fresh.toolDetailGeneration, -1);
  assert.equal(fresh.toolDetailHost, '');
  assert.equal(fresh.toolDetailHostRevision, -1);
  assert.equal(fresh.toolDetailSession, '');
  assert.equal(fresh.toolDetailOpen(itemA), false);
  assert.equal(fresh.toolDetailCurrent(0), false);
  fresh.openToolDetailRaw();
  fresh.closeToolDetailRaw();
  assert.equal(fresh.toolDetailRaw, false, '无有效详情时打开原始子页不得生效');
  assert.equal(fresh.toolDetailBodyHeight, 0);

  for (const [label, change] of [
    ['已有浮窗', state => { state.sheet = 'model'; }],
    ['连接忙碌', state => { state.connectBusy = true; }],
    ['待答浮层显示', state => { state.pendingSheetVisible = true; }],
    ['非激活', state => { state.active = false; }],
    ['详情关闭', state => { state.detailOpen = false; }],
    ['输入主机不一致', state => { state.composerHost = 'hostB'; }],
    ['输入会话不一致', state => { state.composerSession = 'sessB'; }],
    ['快照选中会话不一致', state => { state.snap.selectedSessionId = 'sessB'; }],
    ['Hub 选中会话不一致', state => { state.hubState.selectedSessionId = 'sessB'; }],
    ['快照轨迹缺失', state => { state.snap.trajectory = [itemB]; }],
    ['Hub 轨迹缺失', state => { state.hubState.trajectory = [itemB]; }]
  ]) {
    const state = makeState(Shell);
    change(state);
    const originalSheet = state.sheet;
    state.openToolDetail(itemA);
    assert.equal(state.showCalls.length, 0, label + '不得打开工具详情');
    assert.equal(state.sheet, originalSheet, label + '不得切换浮窗');
    assert.equal(state.toolDetailTicket, 0, label + '不得消耗票据');
    assert.equal(state.toolDetailItem, undefined, label + '不得绑定条目');
    assert.equal(state.toolDetailOpen(itemA), false, label + '不得视为打开');
  }

  {
    const state = makeState(Shell);
    state.toolDetailRaw = true;
    state.toolDetailBodyHeight = 120;
    state.notice = '旧提示';
    state.openToolDetail(itemA);
    assert.deepEqual(state.showCalls, ['toolDetail']);
    assert.equal(state.closeCount, 0);
    assert.equal(state.sheet, 'toolDetail');
    assert.equal(state.toolDetailItem, itemA);
    assert.equal(state.toolDetailRaw, false, '打开时默认隐藏原始数据');
    assert.equal(state.toolDetailBodyHeight, 0);
    assert.equal(state.toolDetailOwner, 'hostA|hostA|sessA');
    assert.equal(state.toolDetailGeneration, 3);
    assert.equal(state.toolDetailHost, 'hostA');
    assert.equal(state.toolDetailHostRevision, 2);
    assert.equal(state.toolDetailSession, 'sessA');
    assert.equal(state.notice, '');
    assert.equal(state.focusClears, 1, '打开需清除输入焦点');
    assert.equal(state.focusRestores, 1, '打开需取消焦点恢复');
    assert.equal(state.toolDetailTicket, 1);
    assert.equal(state.toolDetailCurrent(1), true);
    assert.equal(state.toolDetailCurrent(0), false);
    assert.equal(state.toolDetailCurrent(2), false);
    assert.equal(state.toolDetailCurrent(-1), false);
    assert.equal(state.toolDetailOpen(itemA), true);
    assert.equal(state.toolDetailOpen(itemB), false);
    assert.equal(state.toolDetailOpen({ ...itemA }), false, '仅同一轨迹对象可打开');
    state.toolDetailBodyHeight = 44;
    state.closeToolDetailRaw();
    assert.equal(state.toolDetailBodyHeight, 44, '未处于原始子页时关闭应为空操作');
    state.toolDetailBodyHeight = 0;
    state.openToolDetailRaw();
    assert.equal(state.toolDetailRaw, true, '打开独立原始数据子页');
    assert.equal(state.toolDetailBodyHeight, 0, '进入子页需重新测量高度');
    state.toolDetailBodyHeight = 33;
    state.openToolDetailRaw();
    assert.equal(state.toolDetailBodyHeight, 33, '已在原始子页时重复打开应为空操作');
    state.closeToolDetailRaw();
    assert.equal(state.toolDetailRaw, false, '返回详情需隐藏原始数据');
    assert.equal(state.toolDetailBodyHeight, 0, '返回详情需重置高度');
    state.toolDetailBodyHeight = 55;
    state.openToolDetailRaw();
    assert.equal(state.toolDetailRaw, true);
    assert.equal(state.toolDetailBodyHeight, 0, '再次进入子页需重置高度');
    state.closeToolDetailRaw();
    assert.equal(state.toolDetailRaw, false);
    assert.equal(state.toolDetailBodyHeight, 55, '返回详情需恢复进入子页前的详情高度');

    const identity = makeState(Shell);
    identity.openToolDetail(itemA);
    identity.toolDetailItem = itemB;
    assert.equal(identity.toolDetailOpen(itemA), false);
    assert.equal(identity.toolDetailOpen(itemB), true);

    const zeroTicket = makeState(Shell);
    zeroTicket.openToolDetail(itemA);
    zeroTicket.toolDetailTicket = 0;
    assert.equal(zeroTicket.toolDetailCurrent(0), false, '零票据必须无效');
  }

  {
    const race = makeState(Shell);
    race.showSheet = function (name) {
      this.showCalls.push(name);
      this.sheet = name;
      this.snap.selectedSessionId = 'sessB';
    };
    race.openToolDetail(itemA);
    assert.deepEqual(race.showCalls, ['toolDetail']);
    assert.equal(race.closeCount, 1, '打开后失效必须立即关闭');
    assert.equal(race.sheet, '');
    assert.equal(race.toolDetailOpen(itemA), false);
  }

  function expectInvalid(label, apply, undo) {
    const state = makeState(Shell);
    state.openToolDetail(itemA);
    assert.equal(state.toolDetailOpen(itemA), true, label + '基线必须打开');
    assert.equal(state.toolDetailRaw, false);
    apply(state);
    assert.equal(state.toolDetailCurrent(state.toolDetailTicket), false, label + '必须失效');
    assert.equal(state.toolDetailOpen(itemA), false, label + '不得继续指向旧条目');
    state.openToolDetailRaw();
    assert.equal(state.toolDetailRaw, false, label + '失效后不得展开原始数据');
    state.toolDetailRaw = true;
    state.closeToolDetailRaw();
    assert.equal(state.toolDetailRaw, true, label + '失效后迟到返回不得改写子页状态');
    state.toolDetailRaw = false;
    undo(state);
    assert.equal(state.toolDetailCurrent(state.toolDetailTicket), true, label + '恢复后应重新有效');
    state.openToolDetailRaw();
    assert.equal(state.toolDetailRaw, true, label + '恢复后原始子页应正常');
    state.closeToolDetailRaw();
    assert.equal(state.toolDetailRaw, false, label + '恢复后返回详情应正常');
    undo(state);
  }

  const invalidCases = [
    ['浮窗非详情', state => { state.sheet = 'model'; }, state => { state.sheet = 'toolDetail'; }],
    ['页面失活', state => { state.active = false; }, state => { state.active = true; }],
    ['详情关闭', state => { state.detailOpen = false; }, state => { state.detailOpen = true; }],
    ['连接忙碌', state => { state.connectBusy = true; }, state => { state.connectBusy = false; }],
    ['输入会话键变化', state => { state.composerKey = 'hostA|hostA|sessB'; },
      state => { state.composerKey = 'hostA|hostA|sessA'; }],
    ['连接代际变化', state => { state.connectGeneration = 4; }, state => { state.connectGeneration = 3; }],
    ['输入主机变化', state => { state.composerHost = 'hostB'; }, state => { state.composerHost = 'hostA'; }],
    ['活动主机变化', state => { state.activeHostId = 'hostB'; }, state => { state.activeHostId = 'hostA'; }],
    ['跨主机切换', state => { state.activeHostId = 'hostB'; state.composerHost = 'hostB'; },
      state => { state.activeHostId = 'hostA'; state.composerHost = 'hostA'; }],
    ['输入会话变化', state => { state.composerSession = 'sessB'; }, state => { state.composerSession = 'sessA'; }],
    ['快照会话变化', state => { state.snap.selectedSessionId = 'sessB'; },
      state => { state.snap.selectedSessionId = 'sessA'; }],
    ['Hub 会话变化', state => { state.hubState.selectedSessionId = 'sessB'; },
      state => { state.hubState.selectedSessionId = 'sessA'; }],
    ['跨会话切换', state => {
      state.composerSession = 'sessB'; state.snap.selectedSessionId = 'sessB'; state.hubState.selectedSessionId = 'sessB';
    }, state => {
      state.composerSession = 'sessA'; state.snap.selectedSessionId = 'sessA'; state.hubState.selectedSessionId = 'sessA';
    }],
    ['快照主机版本变化', state => { state.snap.sessionActionHost = 3; },
      state => { state.snap.sessionActionHost = 2; }],
    ['Hub 主机版本变化', state => { state.hubHostRev = 3; }, state => { state.hubHostRev = 2; }],
    ['主机版本同时变化', state => { state.snap.sessionActionHost = 3; state.hubHostRev = 3; },
      state => { state.snap.sessionActionHost = 2; state.hubHostRev = 2; }],
    ['快照轨迹移除', state => { state.snap.trajectory = [itemB]; },
      state => { state.snap.trajectory = [itemA, itemB]; }],
    ['Hub 轨迹移除', state => { state.hubState.trajectory = [itemB]; },
      state => { state.hubState.trajectory = [itemA, itemB]; }],
    ['详情归属为空', state => { state.toolDetailOwner = ''; },
      state => { state.toolDetailOwner = 'hostA|hostA|sessA'; }],
    ['详情归属变化', state => { state.toolDetailOwner = 'hostA|hostA|other'; },
      state => { state.toolDetailOwner = 'hostA|hostA|sessA'; }],
    ['详情代际变化', state => { state.toolDetailGeneration = -1; },
      state => { state.toolDetailGeneration = 3; }],
    ['详情主机变化', state => { state.toolDetailHost = 'hostB'; },
      state => { state.toolDetailHost = 'hostA'; }],
    ['详情主机版本变化', state => { state.toolDetailHostRevision = 1; },
      state => { state.toolDetailHostRevision = 2; }],
    ['详情会话变化', state => { state.toolDetailSession = 'sessB'; },
      state => { state.toolDetailSession = 'sessA'; }]
  ];
  for (const [label, apply, undo] of invalidCases) expectInvalid(label, apply, undo);

  {
    const state = makeState(Shell);
    state.openToolDetail(itemA);
    state.openToolDetailRaw();
    assert.equal(state.toolDetailRaw, true);
    state.snap.selectedSessionId = 'sessB';
    assert.equal(state.toolDetailCurrent(state.toolDetailTicket), false, '原始数据子页随会话变化失效');
    assert.equal(state.toolDetailOpen(itemA), false, '原始数据子页失效后不得继续指向旧条目');
    assert.equal(state.toolDetailCopyAvailable(itemA), false, '原始子页失效后不可复制');
    copied.length = 0;
    state.copyToolDetailResult(itemA);
    assert.equal(copied.length, 0, '原始子页失效后不得复制');
    state.closeToolDetailRaw();
    assert.equal(state.toolDetailRaw, true, '失效后迟到返回不得改写子页状态');
    assert.equal(state.sheet, 'toolDetail', '失效后迟到返回不得切换浮窗');
  }

  {
    const state = makeState(Shell);
    state.openToolDetail(itemA);
    const oldTicket = state.toolDetailTicket;
    state.openToolDetailRaw();
    assert.equal(state.toolDetailRaw, true);
    state.toolDetailBodyHeight = 88;
    state.clearToolDetail();
    assert.equal(state.toolDetailTicket, oldTicket + 1, '清理需递增票据');
    assert.equal(state.toolDetailItem, undefined);
    assert.equal(state.toolDetailRaw, false);
    assert.equal(state.toolDetailBodyHeight, 0);
    assert.equal(state.toolDetailOwner, '');
    assert.equal(state.toolDetailGeneration, -1);
    assert.equal(state.toolDetailHost, '');
    assert.equal(state.toolDetailHostRevision, -1);
    assert.equal(state.toolDetailSession, '');
    assert.equal(state.toolDetailCurrent(oldTicket), false);
    assert.equal(state.toolDetailOpen(itemA), false);
    state.openToolDetailRaw();
    assert.equal(state.toolDetailRaw, false, '清理后迟到打开不得展开原始数据');
    state.toolDetailRaw = true;
    state.closeToolDetailRaw();
    assert.equal(state.toolDetailRaw, true, '清理后迟到返回不得改写子页状态');
    state.toolDetailRaw = false;
    state.sheet = '';
    state.openToolDetail(itemA);
    assert.equal(state.toolDetailTicket, oldTicket + 2, '重开必须使用新票据');
    assert.equal(state.toolDetailOpen(itemA), true);
    assert.equal(state.toolDetailRaw, false, '重开仍默认隐藏原始数据');
    assert.equal(state.toolDetailCurrent(oldTicket), false, '旧票据不得复活');
    assert.equal(state.toolDetailCurrent(oldTicket + 1), false);
    assert.equal(state.toolDetailCurrent(state.toolDetailTicket), true);
  }

  {
    const state = makeState(Shell);
    state.openToolDetail(itemA);
    copied.length = 0;
    masked.length = 0;
    assert.equal(state.toolDetailCopyAvailable(itemA), true);
    assert.equal(state.toolDetailCopyText(itemA), 'MASKED[RAW OUTPUT A]');
    assert.ok(masked.length >= 1 && masked.every(text => text === 'RAW OUTPUT A'));
    state.copyToolDetailResult(itemA);
    assert.equal(copied.length, 1);
    assert.equal(copied[0].context, state.uiContext);
    assert.equal(copied[0].text, 'MASKED[RAW OUTPUT A]');

    state.fileResults.set(itemA, { copy: 'FILE TEXT' });
    state.commandResults.set(itemA, { output: 'CMD TEXT' });
    masked.length = 0;
    assert.equal(state.toolDetailCopyText(itemA), 'FILE TEXT', '文件结果优先复制');
    assert.equal(masked.length, 0, '优先文件结果时不得回退原始输出');
    state.copyToolDetailResult(itemA);
    assert.equal(copied.at(-1).text, 'FILE TEXT');

    state.fileResults.set(itemA, { copy: '' });
    assert.equal(state.toolDetailCopyText(itemA), 'CMD TEXT', '空文件结果回退命令输出');
    state.copyToolDetailResult(itemA);
    assert.equal(copied.at(-1).text, 'CMD TEXT');

    state.commandResults.set(itemA, { output: '' });
    assert.equal(state.toolDetailCopyText(itemA), 'MASKED[RAW OUTPUT A]', '空命令结果回退脱敏输出');
    state.copyToolDetailResult(itemA);
    assert.equal(copied.at(-1).text, 'MASKED[RAW OUTPUT A]');

    const opened = { id: 'terminal', toolName: 'terminal_open', toolOutput: 'hidden header' };
    state.commandEntry = item => item === opened ? { receipt: [{output: 'visible text'}] } : undefined;
    assert.equal(state.toolDetailCopyText(opened), 'visible text');
    state.commandEntry = () => ({receipt: [{output: '  '}]});
    assert.equal(state.toolDetailCopyText(opened), '');
    const job = { id: 'job', toolName: 'job_list', toolOutput: 'bash-deadbeef [bash] completed' };
    assert.equal(state.toolDetailCopyText(job), '', '不把未展示的原始数据复制到剪贴板');
    state.openToolDetailRaw();
    assert.equal(state.toolDetailCopyText(job), 'MASKED[' + job.toolOutput + ']');
    state.closeToolDetailRaw();
    assert.equal(state.toolDetailCopyText(job), '', '返回详情后不得复制未展示原始数据');
    assert.equal(state.toolDetailCopyAvailable(itemB), false, '未打开条目不可复制');
    const before = copied.length;
    state.copyToolDetailResult(itemB);
    assert.equal(copied.length, before, '未打开条目不得复制');
    state.clearToolDetail();
    assert.equal(state.toolDetailCopyAvailable(itemA), false, '失效条目不可复制');
    state.copyToolDetailResult(itemA);
    assert.equal(copied.length, before, '失效条目不得复制');
  }

  {
    const empty = { id: 'empty', toolOutput: '' };
    const state = makeState(Shell);
    state.snap.trajectory.push(empty);
    state.hubState.trajectory.push(empty);
    state.openToolDetail(empty);
    assert.equal(state.toolDetailCopyText(empty), '');
    assert.equal(state.toolDetailCopyAvailable(empty), false);
    const before = copied.length;
    state.copyToolDetailResult(empty);
    assert.equal(copied.length, before, '空结果不得触发复制');
  }

  {
    const before = { id:'order-old', kind:'job',todoSnapshot:[
      {content:'Keep',status:'pending'},{content:'Remove',status:'pending'},{content:'Second',status:'pending'}]};
    const after = { id:'order-new', kind:'job',todoSnapshot:[
      {content:'Second',status:'in_progress'},{content:'Keep',status:'pending'}]};
    const state = makeState(Shell);
    state.snap.trajectory.push(before,after);
    state.hubState.trajectory.push(before,after);
    state.openToolDetail(after);
    assert.ok(state.toolDetailTodo);
    assert.equal(state.toolDetailFull,false);
    const full = '0/2\n▸ Second\n· Keep';
    assert.equal(state.toolDetailCopyText(after),full+'\n− · Remove');
    state.toolDetailFull=true;
    copied.length=0;
    state.copyToolDetailResult(after);
    assert.equal(copied[0].text,full);
    state.clearToolDetail();
    assert.equal(state.toolDetailFull,false,'close clears the toggle');
    assert.equal(state.toolDetailCopyAvailable(after),false);
    state.openToolDetail(before);
    assert.equal(state.toolDetailFull,false,'opening another snapshot never reuses the last mode');
    state.clearToolDetail();
  }

  {
    const todoA = { id: 'todo-a', kind: 'job', toolOutput: 'RAW JOB A', todoSnapshot: [
      { content: '甲', status: 'completed' }, { content: '乙', status: 'in_progress' }] };
    const todoB = { id: 'todo-b', kind: 'job', toolOutput: 'RAW JOB B', todoSnapshot: [
      { content: '甲', status: 'completed' }, { content: '乙', status: 'completed' }, { content: '丙', status: 'pending' }] };
    const state = makeState(Shell);
    state.snap.trajectory.push(todoA, todoB);
    state.hubState.trajectory.push(todoA, todoB);
    state.openToolDetail(todoB);
    assert.equal(state.toolDetailOpen(todoB), true, '待办快照条目可打开');
    assert.notEqual(state.toolDetailTodo, undefined, '打开需复制待办历史快照');
    assert.equal(state.toolDetailTodo.copy, '2/3\n✓ 甲\n✓ 乙\n· 丙', '已打开快照需按上一条快照对照复制');
    assert.equal(state.toolDetailCopyText(todoB), '2/3\n✓ 甲\n✓ 乙\n· 丙');
    assert.equal(state.toolDetailCopyAvailable(todoB), true, '已打开待办快照可复制');
    copied.length = 0;
    state.copyToolDetailResult(todoB);
    assert.equal(copied.length, 1);
    assert.equal(copied[0].text, '2/3\n✓ 甲\n✓ 乙\n· 丙');
    state.clearToolDetail();
    assert.equal(state.toolDetailTodo, undefined, '关闭需复位待办历史快照');
    assert.equal(state.toolDetailCopyAvailable(todoB), false, '关闭后待办历史不可复制');
  }
}

function mobileQuestionReplyCalls(source) {
  const calls = [];
  for (const match of source.matchAll(/MobileQuestionReply\(\{/g)) {
    const rest = source.slice(match.index);
    const end = rest.search(/\n\s*\}\)/);
    calls.push(end > 0 ? rest.slice(0, end) : rest.slice(0, 800));
  }
  return calls;
}

function verifyAnsweredSource(source, replySource) {
  const copyBlock = methodBlock(source, 'toolDetailCopyText');
  const sheetBlock = methodBlock(source, 'ToolDetailSheetContent');
  const usesQuestionReply = (block) => /questionReply/.test(block) || [...block.matchAll(/this\.([A-Za-z_]\w*)\s*\(/g)]
    .some(match => { try { return methodBlock(source, match[1]).includes('questionReply'); } catch { return false; } });
  assert.equal(declaredMethods(source).has('replyCopyText'), false, 'MobileShell 不得内置 replyCopyText stub 替代真实实现');
  assert.ok(usesQuestionReply(copyBlock), '工具详情复制需识别已回答历史 questionReply');
  assert.ok(/replyCopyText\s*\(/.test(copyBlock), '已回答历史复制需调用 replyCopyText(questions, skipped)');
  assert.ok(/MobileQuestionReply\s*\(/.test(sheetBlock), 'ToolDetailSheetContent 需渲染 MobileQuestionReply');
  assert.ok(/detail\s*:\s*true/.test(sheetBlock), 'ToolDetailSheetContent 的 MobileQuestionReply 需 detail: true');
  assert.ok(usesQuestionReply(sheetBlock), '工具详情浮窗仅对已回答历史条目渲染问答卡片');
  const wired = mobileQuestionReplyCalls(source).some(call => /openToolDetail\s*\(/.test(call) && /part\.item|questionReply/.test(call));
  assert.ok(wired, '已回答历史需通过现有 openToolDetail 打开');
  if (!/this\.replyCopyText\s*\(/.test(copyBlock)) {
    assert.match(replySource, /^export function replyCopyText\(/m,
      '工具详情直接调用 replyCopyText 时需由 MobileQuestionReply 导出');
  }
  assert.match(replySource, /@Prop\s+detail\s*:\s*boolean/, 'MobileQuestionReply 需声明 detail 属性支持浮窗嵌入');
  return true;
}

function verifyAnsweredBehavior(compiled) {
  const { Shell, copied, externalReplyCopy } = compiled;
  assert.equal(typeof externalReplyCopy, 'function', '缺少真实 replyCopyText 实现');
  const replyQuestions = [
    { id: 'q1', header: '发布方式', question: '怎么发布？', values: ['灰度', '   ', '自定义'] },
    { id: 'q2', header: '回滚', question: '回滚', values: ['是'] },
    { id: 'q3', header: '', question: '备注', values: ['   ', ''] }
  ];
  const expected = '发布方式 — 怎么发布？\n' + answerLabel + '灰度, 自定义\n\n回滚\n' + answerLabel +
    '是\n\n备注\n' + skippedLabel;
  const probe = makeState(Shell);
  assert.equal(typeof probe.replyCopyText, 'undefined', '不得以 Shell 内 stub 替代真实 replyCopyText');
  assert.equal(externalReplyCopy(replyQuestions, skippedLabel), expected,
    '真实 replyCopyText 需按题拼接、过滤空白答案并标注跳过');

  const withItem = (item) => {
    const state = makeState(Shell);
    state.snap.trajectory.push(item);
    state.hubState.trajectory.push(item);
    return state;
  };
  const ask = { id: 'ask-1', callId: 'ask-1', kind: 'tool', toolName: 'ask_user_question', toolState: 'success',
    toolArgs: '{"questions":[{"id":"q1","question":"秘密参数"}]}',
    toolOutput: '{"answers":[{"id":"q1","selected":["秘密输出"]}]}', questionReply: replyQuestions };
  {
    const state = withItem(ask);
    state.openToolDetail(ask);
    assert.deepEqual(state.showCalls, ['toolDetail'], '已回答历史通过现有 toolDetail 浮窗打开');
    assert.equal(state.toolDetailItem, ask);
    assert.equal(state.toolDetailRaw, false, '已回答历史默认不展开原始数据');
    assert.equal(state.toolDetailOpen(ask), true);
    assert.equal(state.toolDetailCopyAvailable(ask), true, '已回答历史可复制问答');
    assert.equal(state.toolDetailCopyText(ask), expected, '工具详情优先复制格式化问答而非工具原始输出');
    assert.ok(!state.toolDetailCopyText(ask).includes('秘密'), '已回答历史复制不得泄露原始参数或输出');
    copied.length = 0;
    state.copyToolDetailResult(ask);
    assert.equal(copied.length, 1);
    assert.equal(copied[0].context, state.uiContext);
    assert.equal(copied[0].text, expected);
    state.openToolDetailRaw();
    assert.equal(state.toolDetailRaw, true);
    assert.equal(state.toolDetailCopyText(ask), expected, '展开原始数据后仍复制格式化问答');
    state.closeToolDetailRaw();
    assert.equal(state.toolDetailRaw, false);
    state.clearToolDetail();
    assert.equal(state.toolDetailCopyAvailable(ask), false, '清理后已回答历史不可复制');
    const before = copied.length;
    state.copyToolDetailResult(ask);
    assert.equal(copied.length, before, '清理后不得复制已回答历史');
  }
  {
    const late = { id: 'late-1', callId: '', kind: 'message', toolName: '', toolOutput: '', toolState: 'success',
      body: '回答正文', questionReply: [{ id: 'q1', header: '', question: '继续吗', values: ['继续'] }] };
    const state = withItem(late);
    state.openToolDetail(late);
    assert.equal(state.toolDetailOpen(late), true, '迟到已回答历史同样通过 openToolDetail 打开');
    assert.equal(state.toolDetailCopyText(late), '继续吗\n' + answerLabel + '继续');
    state.snap.selectedSessionId = 'sessB';
    assert.equal(state.toolDetailOpen(late), false, '会话变化后已回答历史详情失效');
    assert.equal(state.toolDetailCopyAvailable(late), false);
  }
  {
    const emptyReply = { id: 'read-1', callId: 'read-1', kind: 'tool', toolName: 'read', toolState: 'success',
      toolArgs: '', toolOutput: 'RAW READ', questionReply: [] };
    const state = withItem(emptyReply);
    state.openToolDetail(emptyReply);
    assert.equal(state.toolDetailCopyText(emptyReply), '', '空 questionReply 不当作已回答历史复制');
    assert.equal(state.toolDetailCopyAvailable(emptyReply), false);
  }
  for (const [label, change] of [
    ['已有浮窗', state => { state.sheet = 'model'; }],
    ['连接忙碌', state => { state.connectBusy = true; }],
    ['待答浮层显示', state => { state.pendingSheetVisible = true; }],
    ['输入会话不一致', state => { state.composerSession = 'sessB'; }],
    ['快照会话不一致', state => { state.snap.selectedSessionId = 'sessB'; }],
    ['Hub 会话不一致', state => { state.hubState.selectedSessionId = 'sessB'; }]
  ]) {
    const state = makeState(Shell);
    state.snap.trajectory.push(ask);
    state.hubState.trajectory.push(ask);
    change(state);
    const originalSheet = state.sheet;
    state.openToolDetail(ask);
    assert.equal(state.showCalls.length, 0, label + '不得打开已回答历史详情');
    assert.equal(state.sheet, originalSheet, label + '不得切换浮窗');
    assert.equal(state.toolDetailTicket, 0, label + '不得消耗票据');
    assert.equal(state.toolDetailItem, undefined, label + '不得绑定条目');
  }
}

function goalDetailRegion(source) {
  const body = methodBlock(source, 'ToolDetailBody');
  const helpers = [];
  let region = body;
  for (const match of body.matchAll(/this\.([A-Za-z_]\w*)\s*\(/g)) {
    const name = match[1];
    if (helpers.indexOf(name) >= 0) { continue; }
    try {
      const block = methodBlock(source, name);
      if (block.includes('TrajectoryKind.GOAL')) {
        helpers.push(name);
        region += '\n' + block;
      }
    } catch { /* 非 MobileShell 方法或未声明 */ }
  }
  return { body, region, helpers };
}

function verifyGoalSource(source) {
  const { body, region, helpers } = goalDetailRegion(source);
  assert.ok(region.includes('TrajectoryKind.GOAL'), 'GOAL 详情需识别 TrajectoryKind.GOAL');
  assert.ok(!/ToolState\.PENDING/.test(region), 'GOAL 默认详情不得使用 ToolState.PENDING');
  assert.ok(/item\.title|item\.goalProgress|activityLabel\(\s*item|activitySummary\(\s*item|activityDetail\(\s*item/.test(region),
    'GOAL 详情需显示真实标题');
  assert.ok(/item\.progress|item\.goalProgress|activityLabel\(\s*item|activitySummary\(\s*item|activityDetail\(\s*item|mobile_goal_|goalBarStateLabel|goalStateLabel/.test(region),
    'GOAL 详情需显示真实状态');
  for (const name of helpers) {
    const block = methodBlock(source, name);
    assert.ok(!/toolOutcome\s*\(/.test(block) && !/ToolState\.PENDING/.test(block),
      'GOAL 专属分支不得回退通用工具 PENDING 文案: ' + name);
  }
  const fallbackAt = body.lastIndexOf('this.toolOutcome(item)');
  let goalAt = body.search(/item\.kind\s*===\s*TrajectoryKind\.GOAL/);
  if (goalAt < 0) { goalAt = body.indexOf('TrajectoryKind.GOAL'); }
  for (const name of helpers) {
    const index = body.indexOf('this.' + name + '(');
    if (index >= 0 && (goalAt < 0 || index < goalAt)) { goalAt = index; }
  }
  if (fallbackAt >= 0) {
    const excludesGoal = /item\.kind\s*!==\s*TrajectoryKind\.GOAL/.test(body.slice(0, fallbackAt));
    assert.ok((goalAt >= 0 && goalAt < fallbackAt) || excludesGoal, 'GOAL 分支需先于通用工具状态回退渲染');
  }
  return true;
}

function verifyGoals(compiled, source) {
  verifyGoalSource(source);
  if (compiled.methodNames.has('toolOutcome') && methodBlock(source, 'toolOutcome').includes('TrajectoryKind.GOAL')) {
    const state = makeState(compiled.Shell);
    for (const progress of ['active', 'paused', 'blocked', 'complete']) {
      const goal = { id: 'g-' + progress, kind: 'goal', progress, title: '完成发布', toolState: 'pending' };
      const label = resourceName(state.toolOutcome(goal));
      assert.notEqual(label, 'mobile_tool_working', 'GOAL ' + progress + ' 不得显示工具处理中');
      assert.ok(label.includes('goal'), 'GOAL ' + progress + ' 需返回目标状态文案');
    }
  }
}

function verify(source, labels) {
  verifyView(source, labels);
  verifyState(source);
  const compiled = compile(source);
  verifyAnsweredSource(source, replyComponent);
  verifyAnsweredBehavior(compiled);
  verifyGoals(compiled, source);
}

function verifyTerminalTarget(source) {
  const Handler=runInNewContext(stripTypeScriptTypes('class Shell {\n'+methodBlock(source,'userTerminalId')+'\n'+methodBlock(source,'focusUserTerminal')+'\n}\nShell'),{
    getString:(args,key)=>args?.[key],parseJson:JSON.parse,$r:name=>name
  });
  const item={toolName:'user_terminal_read',toolArgs:JSON.stringify({id:'read-id'})};
  const calls=[];
  const opened=[];
  const ui=Object.assign(new Handler(),{
    composerSession:'chat',activeHostId:'host',appForegroundActive:true,snap:{connected:true},
    toolDetailOpen:candidate=>candidate===item,archiveSendBlocked:()=>false,
    commandEntry:()=>({result:{},receipt:[{},{}]}),hub:{terminalHostRevision:()=>8},
    terminalShelf:{focusTerminal(...args){calls.push(args);return args[0]!=='missing';}},
    getUIContext:()=>({getPromptAction:()=>({showToast(){}})}),
    openSessionTerminal:()=>opened.push(1)
  });
  ui.focusUserTerminal(item,0);
  assert.deepEqual(calls.pop(),['read-id','chat','host',8]);
  ui.focusUserTerminal(item,1);
  ui.focusUserTerminal({...item},0);
  ui.appForegroundActive=false;ui.focusUserTerminal(item,0);ui.appForegroundActive=true;
  ui.pendingSheetVisible=true;ui.focusUserTerminal(item,0);ui.pendingSheetVisible=false;
  assert.equal(calls.length,0);
  item.toolName='user_terminal_list';
  item.toolOutput='left · duplicate · /tmp · command running: no\nright · duplicate · /tmp · command running: no';
  ui.focusUserTerminal(item,1);
  assert.deepEqual(calls.pop(),['right','chat','host',8]);
  item.toolOutput='missing · name · /tmp · command running: no';
  ui.focusUserTerminal(item,0);
  assert.equal(opened.length,2,'missing terminal must not fall back to a different tab');
  ui.commandEntry=()=>undefined;
  ui.focusUserTerminal(item,0);
  assert.equal(calls.length,1,'reject stale entry');
}
verifyTerminalTarget(shell);
verify(shell, resources);

if (process.argv.includes('--self-test')) {
  const mutateMethod = (source, name, from, to) => {
    const block = methodBlock(source, name);
    assert.ok(block.includes(from), name + ' 缺少变异点: ' + from);
    const changed = block.replace(from, () => to);
    assert.notEqual(changed, block);
    const mutated = source.replace(block, () => changed);
    assert.notEqual(mutated, source);
    return mutated;
  };
  const mutateMethodAll = (source, name, pairs) => {
    const block = methodBlock(source, name);
    let changed = block;
    for (const [from, to] of pairs) {
      assert.ok(changed.includes(from), name + ' 缺少变异点: ' + from);
      changed = changed.replace(from, () => to);
    }
    assert.notEqual(changed, block);
    const mutated = source.replace(block, () => changed);
    assert.notEqual(mutated, source);
    return mutated;
  };
  const mutants = [
    ['原始数据默认展示', source => source.replace(
      '@State private toolDetailRaw: boolean = false;', '@State private toolDetailRaw: boolean = true;')],
    ['打开时未隐藏原始数据', source => mutateMethod(source, 'openToolDetail',
      'this.toolDetailRaw = false;', 'this.toolDetailRaw = true;')],
    ['打开时未重置高度与提示', source => mutateMethod(source, 'openToolDetail',
      'this.toolDetailBodyHeight = 0;', '')],
    ['原始数据子页未校验子页态', source => mutateMethod(source, 'ToolDetailRawContent',
      '    if (this.toolDetailOpen(item) && this.toolDetailRaw) {\n      Scroll() {',
      '    if (this.toolDetailOpen(item)) {\n      Scroll() {')],
    ['原始数据子页未校验当前条目', source => mutateMethod(source, 'ToolDetailRawContent',
      '    if (this.toolDetailOpen(item) && this.toolDetailRaw) {\n      Scroll() {',
      '    if (this.toolDetailRaw) {\n      Scroll() {')],
    ['原始数据子页重复输出开关未校验', source => mutateMethod(source, 'ToolDetailRawContent',
      "if (this.toolDetailOpen(item) && this.toolDetailRaw) { this.toggleTool('stderr:' + item.id); }",
      "this.toggleTool('stderr:' + item.id);")],
    ['原始数据子页高度回传未校验', source => mutateMethod(source, 'ToolDetailRawContent',
      'if (this.toolDetailOpen(item) && this.toolDetailRaw && Number.isFinite(height) && height > 0 &&',
      'if (Number.isFinite(height) && height > 0 &&')],
    ['原始数据按钮未进入独立子页', source => mutateMethod(source, 'ToolDetailBody',
      'if (this.toolDetailOpen(item)) { this.openToolDetailRaw(); }',
      'if (this.toolDetailOpen(item)) { this.toggleToolDetailRaw(); }')],
    ['原始数据按钮未校验当前条目', source => mutateMethod(source, 'ToolDetailBody',
      'if (this.toolDetailOpen(item)) { this.openToolDetailRaw(); }', 'this.openToolDetailRaw();')],
    ['原始数据按钮未接线子页', source => mutateMethod(source, 'ToolDetailBody',
      'if (this.toolDetailOpen(item)) { this.openToolDetailRaw(); }', '')],
    ['详情默认页内联展开原始数据', source => mutateMethod(source, 'ToolDetailSheetContent',
      'if (this.toolDetailRaw) {', 'if (true) {')],
    ['技术详情展开时原页未隐藏', source => mutateMethod(source, 'ToolDetailSheetContent',
      '.opacity(this.toolDetailRaw ? 0 : 1)', '.opacity(1)')],
    ['技术详情展开时原页未阻止触摸', source => mutateMethod(source, 'ToolDetailSheetContent',
      '.hitTestBehavior(this.toolDetailRaw ? HitTestMode.BLOCK_DESCENDANTS : HitTestMode.Default)',
      '.hitTestBehavior(HitTestMode.Default)')],
    ['技术详情层隐藏时未隐藏', source => mutateMethod(source, 'ToolDetailSheetContent',
      '.opacity(this.toolDetailRaw ? 1 : 0)', '.opacity(1)')],
    ['技术详情层隐藏时未阻止触摸', source => mutateMethod(source, 'ToolDetailSheetContent',
      '.hitTestBehavior(this.toolDetailRaw ? HitTestMode.Default : HitTestMode.BLOCK_DESCENDANTS)',
      '.hitTestBehavior(HitTestMode.Default)')],
    ['技术详情层缺少弹簧滑动', source => mutateMethod(source, 'ToolDetailSheetContent',
      'curves.springMotion(0.34, 0.86)', 'Curve.Linear')],
    ['打开原始子页缺少当前性守卫', source => mutateMethod(source, 'openToolDetailRaw',
      '    if (!this.toolDetailCurrent(this.toolDetailTicket) || this.toolDetailRaw) { return; }\n', '')],
    ['原始子页重复打开未拦截', source => mutateMethod(source, 'openToolDetailRaw',
      ' || this.toolDetailRaw) { return; }', ') { return; }')],
    ['打开原始子页不置位', source => mutateMethod(source, 'openToolDetailRaw',
      'this.toolDetailRaw = true;', 'this.toolDetailRaw = false;')],
    ['打开原始子页未保存详情高度', source => mutateMethod(source, 'openToolDetailRaw',
      '    this.toolDetailSummaryHeight = this.toolDetailBodyHeight;\n', '')],
    ['打开原始子页未重置高度', source => mutateMethod(source, 'openToolDetailRaw',
      'this.toolDetailBodyHeight = 0;', '')],
    ['关闭原始子页缺少当前性守卫', source => mutateMethod(source, 'closeToolDetailRaw',
      '    if (!this.toolDetailCurrent(this.toolDetailTicket) || !this.toolDetailRaw) { return; }\n', '')],
    ['关闭原始子页缺少子页态守卫', source => mutateMethod(source, 'closeToolDetailRaw',
      '    if (!this.toolDetailCurrent(this.toolDetailTicket) || !this.toolDetailRaw) { return; }\n',
      '    if (!this.toolDetailCurrent(this.toolDetailTicket)) { return; }\n')],
    ['关闭原始子页不隐藏', source => mutateMethod(source, 'closeToolDetailRaw',
      'this.toolDetailRaw = false;', 'this.toolDetailRaw = true;')],
    ['关闭原始子页未恢复详情高度', source => mutateMethod(source, 'closeToolDetailRaw',
      'this.toolDetailBodyHeight = this.toolDetailSummaryHeight;', 'this.toolDetailBodyHeight = 0;')],
    ['顶栏返回未退出原始子页', source => mutateMethod(source, 'sheetGoBack',
      "    if (this.sheet === 'toolDetail' && this.toolDetailRaw) { this.closeToolDetailRaw(); return; }\n", '')],
    ['顶栏返回钮未识别原始子页', source => mutateMethod(source, 'sheetCanGoBack',
      "    if (this.sheet === 'toolDetail' && this.toolDetailRaw) { return true; }\n", '')],
    ['系统关闭未接管原始子页', source => mutateMethod(source, 'sheetDismissHandled',
      "    if (this.sheet === 'toolDetail' && this.toolDetailRaw) { return true; }\n", '')],
    ['系统返回键未退出原始子页', source => mutateMethod(source, 'onShellBackTick',
      "    if (this.sheet === 'toolDetail' && this.toolDetailRaw) {\n      this.closeToolDetailRaw();\n      return;\n    }\n", '')],
    ['系统返回手势未退出原始子页', source => source.replace(
      "if (action.reason === DismissReason.PRESS_BACK && this.sheet === 'toolDetail' && this.toolDetailRaw) {\n              this.closeToolDetailRaw();\n              return;\n            }", '')],
    ['主页直接展开原始信息', source => source.replace('this.RootTabsStack(dark)',
      "this.ToolDetailRawContent(item)\n              this.RootTabsStack(dark)")],
    ['清理未递增票据', source => mutateMethod(source, 'clearToolDetail',
      'this.toolDetailTicket++;', '')],
    ['清理未重置展开状态', source => mutateMethod(source, 'clearToolDetail',
      'this.toolDetailRaw = false;', '')],
    ['清理未解绑会话', source => mutateMethod(source, 'clearToolDetail',
      "this.toolDetailSession = '';", '')],
    ['打开未复制待办历史快照', source => mutateMethod(source, 'openToolDetail',
      'this.toolDetailTodo = todoHistory(item, this.snap.trajectory, this.snap.historyHasMore === true);',
      'this.toolDetailTodo = undefined;')],
    ['清理未复位待办历史', source => mutateMethod(source, 'clearToolDetail',
      '    this.toolDetailTodo = undefined;\n', '')],
    ['打开未拦截已有浮窗', source => mutateMethod(source, 'openToolDetail',
      'this.sheet.length > 0 || ', '')],
    ['打开未拦截待答浮层', source => mutateMethod(source, 'openToolDetail',
      'this.pendingSheetVisible ||', '')],
    ['打开未校验会话当前性', source => mutateMethod(source, 'openToolDetail',
      '      !this.messageSessionCurrent(this.composerKey, this.connectGeneration) ||\n', '')],
    ['打开未校验轨迹归属', source => mutateMethod(source, 'openToolDetail',
      '!this.snap.trajectory.includes(item) || !this.hub.snapshot().trajectory.includes(item)', 'false')],
    ['打开后失效未关闭', source => mutateMethod(source, 'openToolDetail',
      '    if (!this.toolDetailCurrent(ticket)) {\n      this.closeSheet();\n    }\n', '')],
    ['详情未校验浮窗类型', source => mutateMethod(source, 'toolDetailCurrent',
      "this.sheet === 'toolDetail' && ticket > 0", 'ticket > 0')],
    ['详情未校验正票据', source => mutateMethod(source, 'toolDetailCurrent',
      'ticket > 0 && ticket === this.toolDetailTicket', 'ticket === this.toolDetailTicket')],
    ['详情未校验票据匹配', source => mutateMethod(source, 'toolDetailCurrent',
      'ticket > 0 && ticket === this.toolDetailTicket && item !== undefined',
      'ticket > 0 && item !== undefined')],
    ['详情未校验会话代际', source => mutateMethod(source, 'toolDetailCurrent',
      '      && this.messageSessionCurrent(this.toolDetailOwner, this.toolDetailGeneration)\n', '')],
    ['详情未校验会话绑定', source => mutateMethodAll(source, 'toolDetailCurrent', [
      ['this.toolDetailSession === this.snap.selectedSessionId', 'true'],
      ['this.toolDetailSession === this.hub.snapshot().selectedSessionId', 'true']
    ])],
    ['详情未校验主机绑定', source => mutateMethod(source, 'toolDetailCurrent',
      'this.toolDetailHost === this.activeHostId && this.toolDetailHost === this.composerHost', 'true')],
    ['详情未校验主机版本', source => mutateMethod(source, 'toolDetailCurrent',
      'this.toolDetailHostRevision >= 0 && this.toolDetailHostRevision === this.snap.sessionActionHost\n' +
      '      && this.toolDetailHostRevision === this.hub.terminalHostRevision()', 'true')],
    ['详情未校验轨迹归属', source => mutateMethod(source, 'toolDetailCurrent',
      '&& this.snap.trajectory.includes(item) && this.hub.snapshot().trajectory.includes(item);', ';')],
    ['复制未校验当前条目', source => mutateMethod(source, 'copyToolDetailResult',
      '    if (!this.toolDetailOpen(item)) { return; }\n', '')],
    ['复制未拦截空文本', source => mutateMethod(source, 'copyToolDetailResult',
      '    if (text.length === 0) { return; }\n', '')],
    ['复制可用性未校验打开状态', source => mutateMethod(source, 'toolDetailCopyAvailable',
      'return this.toolDetailOpen(item) && this.toolDetailCopyText(item).length > 0;',
      'return this.toolDetailCopyText(item).length > 0;')],
    ['复制未优先文件结果', source => mutateMethod(source, 'toolDetailCopyText',
      'if (fileResult !== undefined && fileResult.copy.length > 0) { return fileResult.copy; }',
      'if (false) { return \'\'; }')],
    ['复制未回退命令输出', source => mutateMethod(source, 'toolDetailCopyText',
      'if (commandResult !== undefined && commandResult.output.length > 0) { return commandResult.output; }',
      'if (false) { return \'\'; }')],
    ['复制未脱敏输出', source => mutateMethod(source, 'toolDetailCopyText',
      'return maskedDisplay(item.toolOutput);', 'return item.toolOutput;')],
    ['切换浮窗未清理详情', source => mutateMethod(source, 'showSheet',
      '        this.clearToolDetail();\n', '')],
    ['关闭浮窗未清理详情', source => mutateMethod(source, 'resetSheetState',
      '    this.clearToolDetail();\n', '')],
    ['快照失效未关闭详情', source => source.replace(
      "    if (this.sheet === 'toolDetail' && !this.toolDetailCurrent(this.toolDetailTicket)) {\n" +
      "      this.closeSheet();\n    }\n", '')],
    ['已回答历史详情未嵌入问答卡片', source => mutateMethod(source, 'ToolDetailSheetContent',
      'detail: true', 'detail: false')],
    ['复制未优先格式化问答', source => mutateMethod(source, 'toolDetailCopyText',
      '    if (item.questionReply !== undefined && item.questionReply.length > 0) {\n' +
      '      return replyCopyText(item.questionReply, this.questionReplySkippedLabel());\n    }\n', '')],
    ['历史问答未通过 openToolDetail 打开', source => mutateMethod(source, 'AssistantTurnCard',
      'onOpen: (): void => { this.openToolDetail(part.item); }', 'onOpen: (): void => {}')],
    ['目标详情限定 PENDING', source => mutateMethod(source, 'ToolDetailBody',
      'if (item.kind === TrajectoryKind.GOAL) {',
      'if (item.kind === TrajectoryKind.GOAL && item.toolState === ToolState.PENDING) {')]
  ];
  for (const [label, mutate] of mutants) {
    const mutated = mutate(shell);
    assert.notEqual(mutated, shell, '变异未生效: ' + label);
    assert.throws(() => verify(mutated, resources), assert.AssertionError, '漏检回归: ' + label);
  }

  const goodGoal = 'class Shell {\n  ToolDetailBody(item: TrajectoryItem) {\n    if (this.toolDetailOpen(item)) {\n' +
    '      if (item.kind === TrajectoryKind.GOAL) {\n        Text(this.activityLabel(item, false))\n' +
    '      } else if (!this.launchTarget(item)) {\n        Text(this.toolOutcome(item))\n      }\n    }\n  }\n}\n';
  assert.throws(() => verifyGoalSource('class Shell {\n  ToolDetailBody(item: TrajectoryItem) {\n' +
    '    Text(this.toolOutcome(item))\n  }\n}\n'), assert.AssertionError, '无 GOAL 分支应被检出');
  assert.equal(verifyGoalSource(goodGoal), true, '合成 GOAL 分支应通过静态保护');
  assert.throws(() => verifyGoalSource(goodGoal.replace('Text(this.activityLabel(item, false))',
    'Text(this.toolOutcome(item))')), assert.AssertionError, 'GOAL 回退工具状态应被检出');
  assert.throws(() => verifyGoalSource(goodGoal.replace('if (item.kind === TrajectoryKind.GOAL)',
    'if (item.kind === TrajectoryKind.GOAL && item.toolState === ToolState.PENDING)')),
  assert.AssertionError, 'GOAL 使用 PENDING 应被检出');
  const lateGoal = goodGoal.replace(
    '      if (item.kind === TrajectoryKind.GOAL) {\n        Text(this.activityLabel(item, false))\n' +
    '      } else if (!this.launchTarget(item)) {\n        Text(this.toolOutcome(item))\n      }',
    '      if (!this.launchTarget(item)) {\n        Text(this.toolOutcome(item))\n' +
    '      } else if (item.kind === TrajectoryKind.GOAL) {\n        Text(this.activityLabel(item, false))\n      }');
  assert.notEqual(lateGoal, goodGoal);
  assert.throws(() => verifyGoalSource(lateGoal), assert.AssertionError, 'GOAL 分支位于回退之后应被检出');

  const goodReply = '@Component\nexport struct MobileQuestionReply {\n  @Prop detail: boolean = false;\n}\n' +
    'export function replyCopyText(questions: AnsweredQuestion[], skipped: string): string {\n  return skipped;\n}\n';
  const goodAnswered = 'class Shell {\n  ToolDetailSheetContent(item: TrajectoryItem) {\n' +
    '    if (this.toolDetailOpen(item)) {\n      if (item.questionReply && item.questionReply.length > 0) {\n' +
    '        MobileQuestionReply({\n          questions: item.questionReply,\n          at: item.at,\n          detail: true\n' +
    '        })\n      }\n    }\n  }\n  toolDetailCopyText(item: TrajectoryItem): string {\n' +
    '    if (item.questionReply && item.questionReply.length > 0) {\n      return replyCopyText(item.questionReply, \'已跳过\');\n    }\n    return \'\';\n  }\n' +
    '  AssistantTurnCard(entry: ConversationEntry) {\n    MobileQuestionReply({\n      questions: part.item.questionReply ?? [],\n' +
    '      at: part.item.at,\n      onDetail: (): void => { this.openToolDetail(part.item); }\n    })\n  }\n}\n';
  assert.equal(verifyAnsweredSource(goodAnswered, goodReply), true, '合成已回答历史应通过静态保护');
  assert.throws(() => verifyAnsweredSource(goodAnswered.replace('detail: true', 'detail: false'), goodReply),
    assert.AssertionError, '缺少 detail:true 应被检出');
  assert.throws(() => verifyAnsweredSource(goodAnswered.replace('this.openToolDetail(part.item);', ''), goodReply),
    assert.AssertionError, '未通过 openToolDetail 打开应被检出');
  assert.throws(() => verifyAnsweredSource(goodAnswered, goodReply.replace('@Prop detail', '@Prop extra')),
    assert.AssertionError, 'MobileQuestionReply 缺少 detail 属性应被检出');
  assert.throws(() => verifyAnsweredSource(goodAnswered.replace('  toolDetailCopyText(',
    '  replyCopyText(): string { return \'\'; }\n  toolDetailCopyText('), goodReply),
  assert.AssertionError, 'MobileShell 内置 replyCopyText stub 应被检出');
}
// Run the actual plan/goal translation against host-format text, independent of the shell's callback stubs.
const receipt = read('phone/src/main/ets/mobile/MobileCommandReceipt.ets');
function checkReceipt(text, page) {
  assert.match(page, /MobileCommandReceipt\(\{\s*dark: this\.nativeDark,[^}]+?item: entry\.item,\s*toggle: \(\): void => \{ this\.openToolDetail\(entry\.item\);/);
  assert.match(page, /MobileCommandReceipt\(\{ item: item, expanded: true \}\)/);
  const source = text.slice(text.indexOf('interface GoalCommandReceipt'), text.lastIndexOf('@Component'));
  const api = runInNewContext(stripTypeScriptTypes(source.replaceAll('export ','') +
    '\n({commandSummary,commandDetailLead,goalCommandReceipt,goalInputEcho,goalInputEchoParams})'), {
    maskedDisplay: s => s.replace('private-marker','***'),
    $r: (key, rounds) => resources.get(key.replace('app.string.',''))?.replace('%s',rounds)
  });
  const plan = {commandName:'plan',commandState:'success',commandResult:'Plan mode on. Use /plan off to leave.'};
  assert.equal(api.commandSummary(plan),'已开启计划模式');
  assert.ok(api.commandDetailLead(plan).includes('批准'));
  assert.equal(api.commandSummary({...plan,commandResult:'Plan mode off.'}),'已退出计划模式');
  assert.notEqual(api.commandSummary({...plan,commandState:'error'}),'已开启计划模式');
  const goal = {commandName:'goal',commandState:'success',
    commandResult:'Goal\nStatus: complete\nObjective: check\nRounds: 1/2\nActivation: disarmed\n\nCommands: /goal clear'};
  assert.equal(api.goalCommandReceipt(goal)?.objective,'check');
  assert.equal(api.goalInputEcho(goal),'');
  assert.equal(api.goalInputEcho({...goal,goalInput:'/goal'}),'/goal');
  assert.equal(api.goalInputEcho({...plan,goalInput:'/goal'}),'');
  assert.equal(api.goalInputEcho({...goal,goalInput:'/goals'}),'');
  assert.equal(api.goalInputEchoParams({...goal,goalInput:'/goal edit private-marker /goal'}),' edit *** /goal');
  assert.equal(api.goalInputEchoParams({...goal,goalInput:'/goal\n中文'}),'\n中文');
  const chip = text.split('  GoalInputEcho() {')[1].split('  @Builder')[0];
  assert.match(chip,/Span\(GOAL_INPUT_PREFIX\)/);
  assert.match(chip,/Span\(goalInputEchoParams\(this.item\)\)/);
  assert.doesNotMatch(chip,/onClick|onTouch|maxLines/);
  assert.match(text,/if \(this\.expanded\) \{[\s\S]*?\} else \{\s*if \(goalInputEcho\(this\.item\)\.length > 0\) \{\s*this\.GoalInputEcho\(\)/);
  assert.equal(api.commandSummary(goal),'目标已完成 · 已执行 1/2 轮');
  assert.equal(api.goalCommandReceipt({...goal,commandResult:goal.commandResult.replace('1/2','3/2')}),undefined);
}
checkReceipt(receipt,shell);
if (process.argv.includes('--self-test')) {
  assert.throws(()=>checkReceipt(receipt.replace('Plan mode off.', 'invalid'),shell), assert.AssertionError);
  assert.throws(()=>checkReceipt(receipt,shell.replace('this.openToolDetail(entry.item); }' + '\n      })',
    'this.toggleTool(entry.item.id); }\n      })')),assert.AssertionError);
}
console.log('PASS 手机工具详情：默认隐藏原始数据、浮窗开关、动作复制、跨主机/会话/票据失效与自检');