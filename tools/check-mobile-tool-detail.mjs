#!/usr/bin/env node
/** 手机工具详情浮窗门禁：静态接线守卫 + 隔离 VM 回放 MobileShell 工具详情状态机，不连接 Host、设备或网络。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8').replaceAll('\r', '');
const shell = read('phone/src/main/ets/mobile/MobileShell.ets');
const resourceData = JSON.parse(read('phone/src/main/resources/base/element/mobile_jobs.json'));
const resources = new Map((Array.isArray(resourceData.string) ? resourceData.string : [])
  .map(entry => [entry.name, entry.value]));

const itemA = { id: 'a', toolOutput: 'RAW OUTPUT A' };
const itemB = { id: 'b', toolOutput: 'RAW OUTPUT B' };

const methodBlock = (source, name) => {
  const match = source.match(new RegExp('^  (?:private )?(?:async )?' + name + '\\([\\s\\S]*?^  \\}', 'm'));
  assert.ok(match, '缺少 MobileShell.' + name);
  return match[0];
};

function toolDetailFields(source) {
  const names = ['toolDetailRaw', 'toolDetailBodyHeight', 'toolDetailTicket', 'toolDetailOwner',
    'toolDetailGeneration', 'toolDetailHost', 'toolDetailHostRevision', 'toolDetailSession'];
  return names.map(name => {
    const match = source.match(new RegExp(
      '^  (?:@\\w+(?:\\([^)]*\\))?\\s+)*(?:private\\s+)?' + name +
      '\\s*:\\s*(?:number|boolean|string)\\s*=\\s*([^;\\n]+);', 'm'));
    assert.ok(match, '缺少工具详情字段 ' + name);
    const value = match[1].trim();
    assert.ok(/^(?:-?\d+(?:\.\d+)?|true|false|'[^']*'|"[^"]*")$/.test(value), '字段初值必须为常量: ' + name);
    return name + ' = ' + value + ';';
  }).join('\n');
}

const METHODS = ['toolDetailCurrent', 'toolDetailOpen', 'clearToolDetail', 'openToolDetail',
  'toggleToolDetailRaw', 'toolDetailCopyText', 'toolDetailCopyAvailable', 'copyToolDetailResult',
  'messageSessionCurrent'];

function compile(source) {
  const code = 'class Shell {\n' + toolDetailFields(source) + '\n' +
    METHODS.map(name => methodBlock(source, name)).join('\n') + '\n}\nShell';
  const copied = [];
  const masked = [];
  const Shell = runInNewContext(stripTypeScriptTypes(code), {
    copyMobileText(context, text) { copied.push({ context, text }); },
    maskedDisplay(text) { masked.push(text); return 'MASKED[' + text + ']'; }
  });
  return { Shell, copied, masked };
}

function makeState(Shell) {
  const state = new Shell();
  const ui = { getFocusController: () => ({ clearFocus: () => { state.focusClears++; } }) };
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
  const rawAt = body.indexOf('if (this.toolDetailRaw) {');
  assert.ok(rawAt > 0, '工具详情原始数据必须受展开开关保护');
  const rawLabels = [...body.matchAll(/activityLabel\(item, true\)/g)];
  assert.equal(rawLabels.length, 1, '原始数据仅在展开区渲染一次');
  assert.ok(rawLabels[0].index > rawAt, '默认视图不得渲染原始数据');
  assert.ok(body.includes(
    "Button(this.toolDetailRaw ? $r('app.string.mobile_tool_hide_raw') : $r('app.string.mobile_tool_show_raw'))"),
  '原始数据按钮需按开关切换文案');
  assert.ok(body.includes('.onClick((): void => { this.toggleToolDetailRaw(); })'), '原始数据按钮需接线开关');
  const copyTab = methodBlock(source, 'ToolDetailCopyTabBar');
  assert.ok(copyTab.includes("app.string.mobile_tool_copy_result"), '复制按钮缺少文案');
  assert.ok(copyTab.includes('.enabled(this.toolDetailOpen(item))') && copyTab.includes('mobile_tool_done'), '无可复制内容时显示完成');
  assert.ok(copyTab.includes('if (this.toolDetailCopyAvailable(item)) { this.copyToolDetailResult(item); }') && copyTab.includes('else { this.closeSheet(); }'), '复制与完成动作');

  assert.ok(methodBlock(source, 'showSheet').includes(
    "if (this.sheet === 'toolDetail' && name !== 'toolDetail') { this.clearToolDetail(); }"),
  '切换到其它浮窗时必须清理工具详情');
  assert.ok(methodBlock(source, 'resetSheetState').includes('this.clearToolDetail();'),
    '关闭浮窗时必须清理工具详情');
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
  assert.equal(fresh.toolDetailTicket, 0);
  assert.equal(fresh.toolDetailItem, undefined);
  assert.equal(fresh.toolDetailOwner, '');
  assert.equal(fresh.toolDetailGeneration, -1);
  assert.equal(fresh.toolDetailHost, '');
  assert.equal(fresh.toolDetailHostRevision, -1);
  assert.equal(fresh.toolDetailSession, '');
  assert.equal(fresh.toolDetailOpen(itemA), false);
  assert.equal(fresh.toolDetailCurrent(0), false);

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
    state.toggleToolDetailRaw();
    assert.equal(state.toolDetailRaw, true, '开启原始数据');
    state.toggleToolDetailRaw();
    assert.equal(state.toolDetailRaw, false, '再次点击隐藏原始数据');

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
    state.toggleToolDetailRaw();
    assert.equal(state.toolDetailRaw, false, label + '失效后不得展开原始数据');
    undo(state);
    assert.equal(state.toolDetailCurrent(state.toolDetailTicket), true, label + '恢复后应重新有效');
    state.toggleToolDetailRaw();
    assert.equal(state.toolDetailRaw, true, label + '恢复后开关应正常');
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
    const oldTicket = state.toolDetailTicket;
    state.toggleToolDetailRaw();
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
    state.toolDetailRaw = true;
    state.toggleToolDetailRaw();
    assert.equal(state.toolDetailRaw, true, '清理后迟到开关不得翻转');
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

    const job = { id: 'job', toolName: 'job_list', toolOutput: 'bash-deadbeef [bash] completed' };
    assert.equal(state.toolDetailCopyText(job), '', '不把未展示的原始数据复制到剪贴板');
    state.toggleToolDetailRaw();
    assert.equal(state.toolDetailCopyText(job), 'MASKED[' + job.toolOutput + ']');
    state.toggleToolDetailRaw();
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
}

function verify(source, labels) {
  verifyView(source, labels);
  verifyState(source);
}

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
    ['原始数据缺少展开守卫', source => mutateMethod(source, 'ToolDetailBody',
      'if (this.toolDetailRaw) {', 'if (true) {')],
    ['原始数据按钮文案不切换', source => mutateMethod(source, 'ToolDetailBody',
      "this.toolDetailRaw ? $r('app.string.mobile_tool_hide_raw') : $r('app.string.mobile_tool_show_raw')",
      "$r('app.string.mobile_tool_show_raw')")],
    ['原始数据开关未接线', source => mutateMethod(source, 'ToolDetailBody',
      'this.toggleToolDetailRaw();', '')],
    ['开关缺少当前性守卫', source => mutateMethod(source, 'toggleToolDetailRaw',
      '    if (!this.toolDetailCurrent(this.toolDetailTicket)) { return; }\n', '')],
    ['开关不翻转', source => mutateMethod(source, 'toggleToolDetailRaw',
      'this.toolDetailRaw = !this.toolDetailRaw;', 'this.toolDetailRaw = false;')],
    ['清理未递增票据', source => mutateMethod(source, 'clearToolDetail',
      'this.toolDetailTicket++;', '')],
    ['清理未重置展开状态', source => mutateMethod(source, 'clearToolDetail',
      'this.toolDetailRaw = false;', '')],
    ['清理未解绑会话', source => mutateMethod(source, 'clearToolDetail',
      "this.toolDetailSession = '';", '')],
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
      "      if (this.sheet === 'toolDetail' && name !== 'toolDetail') { this.clearToolDetail(); }\n", '')],
    ['关闭浮窗未清理详情', source => mutateMethod(source, 'resetSheetState',
      '    this.clearToolDetail();\n', '')],
    ['快照失效未关闭详情', source => source.replace(
      "    if (this.sheet === 'toolDetail' && !this.toolDetailCurrent(this.toolDetailTicket)) {\n" +
      "      this.closeSheet();\n    }\n", '')]
  ];
  for (const [label, mutate] of mutants) {
    const mutated = mutate(shell);
    assert.notEqual(mutated, shell, '变异未生效: ' + label);
    assert.throws(() => verify(mutated, resources), assert.AssertionError, '漏检回归: ' + label);
  }
}
console.log('PASS 手机工具详情：默认隐藏原始数据、浮窗开关、动作复制、跨主机/会话/票据失效与自检');