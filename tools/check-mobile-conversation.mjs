#!/usr/bin/env node
/** 在内存中执行手机详情页的快照、缓存、滚动和数据源逻辑，隔离设备及 Host。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';

const read = name => readFileSync(new URL('../phone/src/main/ets/mobile/' + name + '.ets', import.meta.url), 'utf8');
const shellArg = process.argv.find(arg => arg.startsWith('--shell='));
const page = shellArg ? readFileSync(resolve(shellArg.slice('--shell='.length)), 'utf8') : read('MobileShell');
const models = read('MobileModels');
const helpers = read('MobileHelpers');
const settings = read('MobileSettingsCopy');
const hubSource = readFileSync(new URL('../appstate/src/main/ets/store/SessionHub.ets', import.meta.url), 'utf8');

function block(source, start, end) {
  const lo = source.indexOf(start);
  const hi = source.indexOf(end, lo);
  assert(lo >= 0 && hi > lo, '找不到实际方法 ' + start);
  return source.slice(lo, hi + end.length);
}

function privateBlock(source, name) {
  const sync = '  private ' + name + '(';
  return block(source, source.includes(sync) ? sync : '  private async ' + name + '(', '\n  }');
}

function expandPrivate(source, seeds) {
  const names = [...seeds];
  for (let i = 0; i < names.length; i++) {
    const body = privateBlock(source, names[i]);
    for (const match of body.matchAll(/this\.(\w+)\(/g)) {
      const name = match[1];
      if (names.includes(name) || !/pending/i.test(name)) continue;
      if (source.includes('  private ' + name + '(') || source.includes('  private async ' + name + '(')) {
        names.push(name);
      }
    }
  }
  return names;
}

function fixture(shell, data, helperSource = helpers) {
  const logicSeeds = ['applySnapshot', 'selectedSession', 'conversationEntries', 'pendingForSelected',
    'hasQuestionReceipt', 'sameQuestionReceiptValues', 'questionReceiptKey', 'appendQuestionReceipt',
    'questionReceiptCarrier', 'sameQuestionParts',
    'usageSpeed', 'usageCacheRate', 'requestedPlanRevision', 'foldableTurn', 'activeWork', 'turnIsFolded', 'toggleTurnSteps', 'visibleReply', 'finalReply', 'jumpChatTurn',
    'rebuildConversationRows', 'pendingSheetItemKey', 'pendingSheetItemIdentity', 'pendingSheetAllowed', 'firstPendingSheetItem', 'pendingSheetItems', 'syncPendingSheet', 'onPendingGuardChanged', 'hidePendingSheet', 'findSettingItem', 'settingTextValue', 'syncChatTypography', 'onAppForeground',
    'imeLayoutOpen', 'syncRootKeyboardOpen', 'onComposerKeyboardChanged', 'scheduleConversationEditorMeasure', 'scrollConversationToBottomNow', 'scrollConversationToBottom'];
  const logic = expandPrivate(shell, logicSeeds).map(name => privateBlock(shell, name));
  const view = block(shell, '  ConversationView() {', '\n  }');
  assert.match(view, /LazyForEach\(this\.conversationRowSource,/);
  assert.match(view, /this\.detailHasNew[\s\S]*this\.scrollConversationToBottomNow\(\)/);
  for (const handler of ['onAreaChange', 'onScrollStart', 'onScrollStop', 'onScrollIndex']) {
    const callback = block(view, '.' + handler + '(', '\n        })');
    logic.push(handler + ' = ' + callback.slice(handler.length + 2, -1) + ';');
  }
  const util = ['newConversationEntry', 'joinConversationText', 'sameConversationItem', 'sameConversationEntry',
    'conversationEntryHasContent'].map(name => block(helperSource, 'function ' + name + '(', '\n}'));
  for (const name of ['conversationBodyFontSize', 'conversationCodeFontSize', 'terminalFontSize', 'nativeFontList', 'transcriptMode']) {
    util.push(block(settings, 'function ' + name + '(', '\n}'));
  }
  const source = [...util, block(shell, 'class ConversationFrame extends FrameCallback', '\n}'), block(data, 'class ConversationRowDataSource ', '\n}'),
    // 只对独立 VM 计数，确保新行不再逐字扫描正文生成摘要。
    'const codeAt = String.prototype.charCodeAt;',
    'String.prototype.charCodeAt = function(i) { counts.charReads++; return codeAt.call(this, i); };',
    'class Detail {', block(shell, '  private conversationRevision:', ';'), ...logic, '}',
    '({ state: new Detail(), rows: new ConversationRowDataSource() })'];
  const counts = { charReads: 0, setData: 0, resume: 0, taskUpdates: 0, focusClears: 0 };
  const timers = new Map();
  let serial = 0;
  const { state, rows } = runInNewContext(stripTypeScriptTypes(source.join('\n')), {
    DataOperationType: { ADD: 'add', DELETE: 'delete', CHANGE: 'change', RELOAD: 'reload' },
    FrameCallback: class {}, counts, TAB_ME: 'me', HubPhase: { LIVE: 'live' }, ScrollAlign: { END: 'end', START: 'start' }, ToolState: { PENDING: 'pending', RUNNING: 'running', FAILED: 'failed', REJECTED: 'rejected' },
    TrajectoryKind: { MESSAGE: 'message', TOOL: 'tool', REASONING: 'reasoning', ERROR: 'error' },
    Speaker: { USER: 'user' }, PendingKind: { APPROVAL: 'approval', QUESTION: 'question' },
    setTimeout() { throw Error('贴底不能用固定延时'); }
  });
  const events = [];
  const scrolls = [];
  const offsets = { y: 0 };
  const listener = {
    onDatasetChange(operations) {
      assert.equal(operations.length, 1);
      const { type, index, count } = operations[0];
      events.push(type === 'reload' ? type : [type, index, ...(count > 1 ? [count] : [])].join(':'));
    }
  };
  rows.registerDataChangeListener(listener);
  rows.registerDataChangeListener(listener);
  const publish = rows.setData.bind(rows);
  rows.setData = list => { counts.setData++; publish(list); };
  Object.assign(state, {
    detailOpen: true, detailAtBottom: true, detailHasNew: false, detailScrollFrame: undefined, detailScrollKey: '',
    detailStackFromEnd: false, detailHasOverflow: false,
    lastSelectedSession: '', pendingCreatedSessionPermissionId: '', snapshotVersion: 0,
    pendingSheetVisible: false, pendingSheetKey: '', pendingSheetIdentity: new WeakMap(), pendingSheetIdentitySeq: 0,
    pendingSheetTicket: 0, pendingSheetOpenTicket: 0, pendingSheetShowTicket: 0, pendingSheetFocusTicket: 0,
    pendingApprovalTicket: -1, connectGeneration: 0, composerKey: '',
    pendingReady: false, cachedPending: [], connectBusy: false, composerHost: '', composerSession: '', activeHostId: '',
    scanMode: '', sheet: '', sheetDismissing: false, featureSheetVisible: false, hostPickerOpen: false, aboutOpen: false,
    huaweiAccountOpen: false, cloudSyncOpen: false, systemPickerActive: false, dictationPermissionBusy: false,
    dictationPermissionDialogOpen: false, keyboardOpen: false, appForegroundActive: true,
    chatBodyFontSize: 15, chatCodeFontSize: 13, chatTerminalSize: 13,
    chatTextFamily: '', chatCodeFamily: 'monospace', chatTerminalFamily: 'monospace', permissionBootRefreshed: true,
    active: true, tab: 'sessions', launchUrl: 'fixture', conversationRowSource: rows, cancelComposerFocusRestore() {}, scheduleComposerFocusRestore() {},
    getUIContext: () => ({
      postFrameCallback(frame) { timers.set(++serial, () => frame.onFrame(0)); },
      getFocusController: () => ({ clearFocus() { counts.focusClears++; }, requestFocus() {} }),
      getPromptAction: () => ({ showToast() {} })
    }),
    detailScroller: {
      currentOffset() { return { yOffset: offsets.y }; },
      scrollToIndex(index, smooth, align) { scrolls.push([index, smooth, align]); }
    },
    hub: { async resumeAfterForeground() { counts.resume++; } },
    rebuildTaskRows() { counts.taskUpdates++; }
  });
  state.phoneGeneralGroups = groups => groups;
  for (const name of ['refreshVisiblePlugins', 'selectComposer', 'rebuildMeRows', 'rebuildSettingRows', 'publishActiveSession',
    'rebuildGroups', 'reconcileCachedPermission', 'cachePermissionCatalogFromSnapshot', 'syncPermissionChipLabel',
    'reconcileCachedWorkspace', 'reconcileThemeFromHostSnapshot', 'resolveNativeLaunch']) {
    state[name] = () => {};
  }
  const tick = () => {
    for (const [id, fn] of [...timers]) { timers.delete(id); fn(); }
  };
  return { state, rows, counts, tick, events, scrolls, listener, timers, offsets };
}

const message = i => ({
  id: String(i), at: i, kind: 'message', speaker: i % 2 ? 'assistant' : 'user',
  body: String(i).padEnd(1024, 'x'), reasoning: '', model: '', streaming: false, title: '', progress: '',
  toolName: '', toolArgs: '', toolOutput: '', toolState: 'pending', callId: ''
});

async function verifyPresetWrite(shell) {
  const methods = [block(shell, '  private canSetDefaultAgent(', '\n  }'),
    block(shell, '  private async setDefaultAgent(', '\n  }')];
  const state = runInNewContext(stripTypeScriptTypes('new class {\n' + methods.join('\n') + '\n}'), {
    localized: (_, key) => key, getContext: () => ({}), $r: key => key,
    SettingsWriteOutcome: { OK: 'ok', CONFLICT: 'conflict' }, presetIsBundled: p => p.trust === 'system'
  });
  const writes = [];
  Object.assign(state, {
    activeHostId: 'qa', settingsTab: 'presets', showCodeWork: false, settingBusy: false,
    findSettingItem(key) {
      assert.equal(key, 'agent-preset-registry.selectedDefault');
      return { hostWritable: true, readOnly: false };
    },
    hub: {
      async writeSetting(key, value) { writes.push([key, value]); return {outcome: 'ok', message: 'saved'}; },
      snapshot() { return {presets: [{id: 'minimal', isDefault: true}]}; },
      async refreshAgentPresets() { writes.push('refresh'); }
    }
  });
  const preset = { id: 'minimal', isDefault: false, trust: 'system' };
  await state.setDefaultAgent(preset);
  assert.deepEqual(writes, [], '代码工作视图关闭时不提供编程专用预设');
  state.showCodeWork = true;
  await state.setDefaultAgent({...preset, broken: true});
  assert.equal(writes.length, 0, '损坏的预设不允许设为默认');
  await state.setDefaultAgent({...preset, isDefault: true});
  assert.equal(writes.length, 0, '当前默认值不重复写入');
  await state.setDefaultAgent(preset);
  assert.deepEqual(writes, [['agent-preset-registry.selectedDefault', 'minimal'], 'refresh']);
  assert.equal(state.settingBusy, false);
  assert.equal(state.settingsNote, 'app.string.agent_default_ok');
  state.hub.snapshot = () => ({presets: []});
  await state.setDefaultAgent(preset);
  assert.equal(state.settingsNote, 'app.string.agent_default_check');
  state.hub.writeSetting = async () => ({outcome:'conflict', message:'conflict'});
  await state.setDefaultAgent(preset);
  assert.equal(state.settingsNote, 'conflict');
  assert.equal(writes.length, 5, '冲突也刷新名单');
  state.findSettingItem = () => ({hostWritable: false, readOnly: true});
  await state.setDefaultAgent(preset);
  assert.equal(writes.length, 5, 'Host 只读时不写入');
}

async function verifyRosterRefresh() {
  const calls = [];
  const methods = ['private namespaceState', 'private applySettingsDescribe', 'async refreshAgentPresets',
    'async refreshSettings'].map(name => block(hubSource, '  ' + name + '(', '\n  }'));
  const source = [block(hubSource, 'function presetsFromReply(', '\n}'),
    'new class {', ...methods, '}'].join('\n');
  const get = (value, key) => value[key];
  const hub = runInNewContext(stripTypeScriptTypes(source), {
    getArray: get, getString: get, getBoolean: get, projectSettingsEntries: value => value.entries,
    projectCredentialRefs: () => [], projectPermissionSettings: () => ({}), argsFor: () => ({}),
    AGENT_PRESETS_LIST_ENDPOINT: 'presets', SETTINGS_DESCRIBE_ENDPOINT: 'settings'
  });
  const ns = 'agent-preset-registry';
  const described = revision => ({entries: [{group: {title:ns}, state:{ns, revision}}]});
  const roster = id => ({ok:true, value:{presets:[
    {id:'standard', isDefault:id === 'standard'}, {id:'chat', isDefault:id === 'chat'},
    {id:'ptc', name:'Custom'}, {id:'minimal', trust:'user'}, {id:'other',broken:'missing tool'}
  ]}});
  Object.assign(hub, {
    unaryReady:true, hostRevision:1, presetReadId:0, settingsReadId:0, appliedSettingsReadId:0,
    namespaceStates:[{ns, revision:1}], presetRows:[], notify(){}, record(){}, applyPiAiDescribe(){},
    conn:{call:(endpoint)=>new Promise(resolve=>calls.push({endpoint, resolve}))}
  });
  const first = hub.refreshAgentPresets();
  calls.shift().resolve(roster('standard')); await first;
  assert.equal(hub.presetRows[0].trust,'system');
  assert.equal(hub.presetRows[1].trust,'system');
  assert.notEqual(hub.presetRows[2].trust,'system');
  assert.equal(hub.presetRows[3].trust,'user');
  assert.equal(hub.presetRows[4].broken,true);
  const late = hub.refreshSettings();
  const earlier = calls.shift();
  const fresh = hub.refreshSettings();
  calls.shift().resolve({ok:true,value:described(2)}); await fresh;
  assert.equal(calls[0].endpoint,'presets','WebUI 设置更新应同步已展示的预设名单');
  calls.shift().resolve(roster('chat')); await Promise.resolve();
  earlier.resolve({ok:true,value:described(1)}); await late;
  assert.equal(hub.presetRows[1].isDefault,true);
  assert.equal(hub.namespaceStates[0].revision,2);
  hub.applySettingsDescribe(described(2),3);
  assert.equal(calls.length,0,'无关设置不得刷新名单');
  const other = hub.refreshAgentPresets();
  hub.hostRevision++;
  calls.shift().resolve(roster('standard')); await other;
  assert.equal(hub.presetRows[1].isDefault,true,'不应用旧 Host 的预设');
}

await verifyPresetWrite(page);
await verifyRosterRefresh();

async function run(shell, data) {
  const { state, rows, counts, tick, events, scrolls, listener, timers, offsets } = fixture(shell, data);
  const metrics = Object.create(state);
  metrics.snap = { statsDecodeTokens:1096, statsDecodeMs:3186, tokensUncachedInput:16354, tokensCacheRead:94976, tokensCacheWrite:0 };
  assert.equal(metrics.usageSpeed(), '344 tok/s');
  assert.equal(metrics.usageCacheRate(), '85%');
  metrics.snap = { statsDecodeTokens:0,statsDecodeMs:0,tokensUncachedInput:0,tokensCacheRead:0,tokensCacheWrite:0 };
  assert.equal(metrics.usageSpeed(), '—');
  assert.equal(metrics.usageCacheRate(), '—');
  const apply = patch => state.applySnapshot({ ...state.snap, ...patch });
  const expectEvents = (...expected) => assert.deepEqual(events.splice(0), expected);
  assert.ok(shell.includes("source: att.previewUri ?? ''"), '附件预览与当前回执绑定');
  const trajectory = Array.from({ length: 200 }, (_, i) => message(i));
  apply({ phase: 'live', selectedSessionId: 'A', running: false, trajectory, pending: [], sessions: [],
    settings: [], plugins: [], models: [], archivedSessionIds: [] });
  tick();
  assert.equal(state.snap.attachments?.length ?? 0, 0, '切换后不显示其他会话附件');
  assert.equal(rows.totalCount(), 200);
  assert.equal(state.conversationRevision, 200, '首次展示为各行分配独立版本');
  assert.equal(counts.charReads, 0, '首次展示不逐字哈希正文');
  const firstRevision = state.conversationRevision;
  expectEvents('reload');
  assert.deepEqual(scrolls.splice(0), [[200, false, 'end']]);
  apply({ attachments: [{ receiptId: 'keep', previewUri: 'file://keep' }] });
  assert.equal(state.snap.attachments[0].previewUri, 'file://keep');
  expectEvents();

  const work = { id: 'test', tools: [{toolState: 'done'}], body: 'first\nlast', errors: '', streaming: false,
    parts: [{kind: 'text', text: 'first'}, {kind: 'tool'}, {kind: 'text', text: 'last'}] };
  state.latestAssistantId = 'test';
  state.chatFinalOnly = true;
  assert.equal(state.visibleReply(work), 'last');
  state.toggleTurnSteps('test');
  assert.equal(state.visibleReply(work), work.body);
  state.toggleTurnSteps('test');
  state.chatDeferFold = true;
  assert.equal(state.turnIsFolded(work), false);
  state.latestAssistantId = 'another';
  assert.equal(state.turnIsFolded(work), true);
  assert.equal(state.turnIsFolded({...work, errors: 'keep error'}), false);
  assert.equal(state.turnIsFolded({...work, tools: [{toolState: 'failed'}]}), false);
  const revision = {toolState: 'failed', toolName: 'exit_plan_mode',
    toolOutput: 'Error: The user chose to keep planning; revise the plan and present it again.'};
  assert.equal(state.turnIsFolded({...work, tools: [revision]}), true);
  assert.equal(state.turnIsFolded({...work, tools: [{...revision, toolOutput: 'PLAN_REVIEW_INTERRUPTED'}]}), false);
  assert.equal(state.turnIsFolded({...work, tools: [{...revision, toolName: 'bash'}]}), false);
  assert.equal(state.turnIsFolded({...work, tools: [{toolState: 'pending'}]}), false);
  assert.equal(state.turnIsFolded({...work, parts:work.parts.slice(0, 2)}), false, '工具前的进度不是最终回复');
  state.chatViewMode = 'verbose';
  assert.equal(state.turnIsFolded(work), false);
  state.chatViewMode = 'detailed';
  state.chatDeferFold = false;
  state.chatFinalOnly = false;
  state.detailAtBottom = true;
  state.detailFirstVisible = 193;
  state.detailHasOverflow = false;
  state.jumpChatTurn(-1);
  assert.equal(state.detailAtBottom, true, '全部可见的短会话不应解除贴底');
  assert.equal(scrolls.length, 0);
  state.jumpAnchorId = '';
  state.detailHasOverflow = true;
  state.jumpChatTurn(-1);
  assert.deepEqual(scrolls.splice(0), [[196, false, 'start']]);
  state.jumpAnchorId = '';
  state.detailAtBottom = false;
  state.detailFirstVisible = 5;
  state.jumpChatTurn(-1);
  state.detailFirstVisible = 3; // 标题下还露出上一行
  state.jumpChatTurn(1);
  assert.deepEqual(scrolls.splice(0), [[4, false, 'start'], [6, false, 'start']]);
  state.detailAtBottom = true;
  state.detailHasOverflow = false;
  const cached = state.conversationEntries();
  const before = { ...counts };
  for (let i = 0; i < 10; i++) {
    apply({ running: !state.snap.running });
    assert.equal(state.conversationEntries() === cached, true, '仅运行状态变化时复用对话缓存');
    tick();
  }
  assert.equal(counts.taskUpdates - before.taskUpdates, 10, '任务状态仍须更新');
  assert.equal(state.conversationRevision, firstRevision, '运行态不更新行键');
  assert.equal(counts.setData - before.setData, 0, '运行态不得反复提交相同列表');
  expectEvents();
  assert.equal(scrolls.length, 0);

  const oldFirst = rows.getData(0);
  const updatesBeforeHistory = counts.taskUpdates;
  apply({ trajectory: trajectory.map(item => ({ ...item })) });
  assert.equal(state.conversationRevision, firstRevision, '等价的新历史对象不应更新行键');
  assert.equal(rows.getData(0), oldFirst);
  assert.equal(counts.taskUpdates, updatesBeforeHistory, '已完成会话的历史更新不应重算任务');
  expectEvents();

  // 键盘缩放可以依靠原生末尾布局，正文更新仍要定位到输入框上方。
  state.onScrollIndex(190, 200, 196);
  assert.equal(state.detailStackFromEnd, true);
  const tail = { ...trajectory[199], body: 'new'.padEnd(1024, 'x'), streaming: true };
  apply({ trajectory: [...trajectory.slice(0, -1), tail] });
  assert.equal(rows.getData(199).entry.body, tail.body);
  assert.equal(state.conversationRevision - firstRevision, 1, '仅末行变化时只应分配一个新版本');
  expectEvents('change:199');
  tick();
  assert.deepEqual(scrolls.splice(0), [[200, false, 'end']]);
  apply({ trajectory: state.snap.trajectory.slice() });
  expectEvents();
  const historyRevision = state.conversationRevision;
  let key = rows.getData(0).key;
  const defaultKey = key;
  for (const font of ['fontSize', 'codeFontSize']) {
    const items = state.snap.settings.flatMap(group => group.items);
    items.push({ key: 'ui-theme.' + font, textValue: '17' });
    apply({ settings: [{ items }] });
    assert.notEqual(rows.getData(0).key, key, '字形设置变化必须更新可见行 ' + font);
    key = rows.getData(0).key;
    expectEvents('reload');
  }
  assert.equal(state.chatBodyFontSize, 18, '正文字号变化同步状态');
  assert.equal(state.chatCodeFontSize, 18, '代码字号变化同步状态');
  assert.equal(state.chatTerminalSize, 13, '未配置终端字号保持默认');
  assert.equal(state.chatTextFamily, '');
  assert.equal(state.chatCodeFamily, 'monospace');
  assert.equal(state.chatTerminalFamily, 'monospace');
  assert.equal(state.conversationRevision, historyRevision, '仅字号变化复用正文版本');
  assert.equal(timers.size, 0);

  const typography = items => apply({ settings: [{ items }] });
  typography([
    { key: 'ui-theme.fontSize', textValue: '16' },
    { key: 'ui-theme.codeFontSize', textValue: '12' },
    { key: 'ui-theme.terminalFontSize', textValue: '18' },
    { key: 'ui-theme.textFontFamily', textValue: '"HarmonyOS Sans", "Noto Sans"' },
    { key: 'ui-theme.codeFontFamily', textValue: '"JetBrains Mono", "Fira Code"' },
    { key: 'ui-theme.terminalFontFamily', textValue: '"Fira Code", "Cascadia Mono"' }
  ]);
  assert.equal(state.chatBodyFontSize, 17, '正文字号设置同步状态');
  assert.equal(state.chatCodeFontSize, 14, '代码字号设置同步状态');
  assert.equal(state.chatTerminalSize, 18, '终端字号设置同步状态');
  assert.equal(state.chatTextFamily, 'HarmonyOS Sans,Noto Sans', '正文字体设置同步状态');
  assert.equal(state.chatCodeFamily, 'JetBrains Mono,Fira Code,monospace', '代码字体设置同步状态');
  assert.equal(state.chatTerminalFamily, 'Fira Code,Cascadia Mono,monospace', '终端字体设置同步状态');
  assert.notEqual(rows.getData(0).key, key, '正文字号变化更新可见行');
  key = rows.getData(0).key;
  expectEvents('reload');
  assert.equal(state.conversationRevision, historyRevision, '字号与字体同步复用正文版本');

  typography(state.snap.settings[0].items.map(item =>
    item.key === 'ui-theme.terminalFontSize' ? { ...item, textValue: '11' }
      : item.key === 'ui-theme.terminalFontFamily' ? { ...item, textValue: '"Iosevka"' } : item));
  assert.equal(state.chatTerminalSize, 11, '仅终端字号变化同步状态');
  assert.equal(state.chatTerminalFamily, 'Iosevka,monospace', '仅终端字体变化同步状态');
  assert.equal(rows.getData(0).key, key, '仅终端字形变化不重建正文行');
  expectEvents();

  typography([]);
  assert.equal(state.chatBodyFontSize, 15, '正文字号还原默认');
  assert.equal(state.chatCodeFontSize, 13, '代码字号还原默认');
  assert.equal(state.chatTerminalSize, 13, '终端字号非法或缺失还原默认');
  assert.equal(state.chatTextFamily, '', '正文字体还原默认');
  assert.equal(state.chatCodeFamily, 'monospace', '代码字体还原等宽兜底');
  assert.equal(state.chatTerminalFamily, 'monospace', '终端字体还原等宽兜底');
  assert.equal(rows.getData(0).key, defaultKey, '字号字体还原后恢复默认行键');
  expectEvents('reload');
  assert.equal(state.conversationRevision, historyRevision, '字号与字体还原不分配新的正文版本');
  assert.equal(timers.size, 0);

  Object.assign(state, { activeHostId: 'H', composerHost: 'H', composerSession: 'A' });
  const approval = { id: 'approve', sessionId: 'A', kind: 'approval', title: 'check' };
  const other = { ...approval, id: 'foreign', sessionId: 'B' };
  apply({ pending: [other], connected: true });
  expectEvents();
  assert.equal(state.pendingSheetVisible, false, '其他会话的审批不触发待答浮窗');
  assert.equal(timers.size, 0, '其他会话的审批不应抢滚动');
  apply({ pending: [other, approval] });
  expectEvents();
  assert.equal(rows.totalCount(), 200, '未决问题只在独立弹层显示，不追加到消息列表');
  assert.equal(Array.from({ length: rows.totalCount() }, (_, i) => rows.getData(i).pending).filter(Boolean).length, 0,
    '消息行不承载待决卡片');
  assert.equal(rows.getData(199).pending, undefined);
  assert.equal(state.pendingSheetVisible, true, '当前会话未决问题由独立弹窗展示');
  assert.equal(counts.focusClears, 1, '首次弹出待答浮窗清输入焦点');
  assert.equal(state.pendingSheetItems().length, 1);
  assert.equal(state.pendingSheetItems()[0], approval);
  tick();
  scrolls.splice(0);
  const replacement = { ...approval, title: 'revised' };
  apply({ pending: [other, replacement] });
  expectEvents();
  assert.equal(rows.totalCount(), 200);
  assert.equal(state.pendingSheetVisible, true);
  assert.equal(state.pendingSheetItems().length, 1);
  assert.equal(state.pendingSheetItems()[0], replacement, '浮窗键跟随新待决项更新');
  apply({ pending: [other] });
  expectEvents();
  assert.equal(state.pendingSheetVisible, false, '待决项消失后独立弹窗收起');
  assert.equal(state.conversationRevision, historyRevision, '仅审批变化复用正文版本');
  assert.equal(timers.size, 0);

  // 长会话贴底稳定后使用栈底对齐：键盘 RESIZE 交给原生布局，不重复逐帧滚动。
  state.onScrollIndex(190, 200, 196);
  assert.equal(state.detailAtBottom, true);
  assert.equal(state.detailHasOverflow, true, '贴底长会话记录已溢出');
  assert.equal(state.detailStackFromEnd, true, '贴底长会话切换为栈底对齐');
  // 文本域测量已在独立帧中排队，只统计消息列表的滚动帧。
  state.conversationEditorMeasurePending = true;
  state.onAreaChange({ height: 800 }, { height: 460 });
  state.onComposerKeyboardChanged();
  assert.equal(timers.size, 0, '栈底对齐后键盘变化不安排第二次滚动');
  tick();
  assert.equal(scrolls.length, 0, '栈底对齐后键盘变化不滚第二次');
  state.scrollConversationToBottomNow();
  assert.equal(timers.size, 1, '显式跳底不受栈底跟随跳过');
  tick();
  assert.deepEqual(scrolls.splice(0), [[200, false, 'end']], '显式跳底可用');

  // 在待执行的贴底操作前开始手动滚动，迟到的回调不能把用户拉回底部。
  state.onScrollIndex(192, 198, 195);
  assert.equal(state.detailAtBottom, true, '布局缩短不能作为用户离底');
  assert.equal(state.detailStackFromEnd, true, '非贴底索引不改变栈底对齐');
  state.scrollConversationToBottomNow();
  assert.equal(timers.size, 1, '显式贴底安排定位帧');
  const firstFrame = state.detailScrollFrame;
  state.onComposerKeyboardChanged();
  state.scrollConversationToBottom();
  assert.equal(state.detailScrollFrame, firstFrame, '同帧多次请求不得推迟原回调');
  assert.equal(timers.size, 1, '已有定位帧时键盘改变不重复排队');
  state.onScrollStart();
  assert.equal(state.detailStackFromEnd, false, '手势开始即退出栈底对齐');
  state.onScrollIndex(10, 18, 14);
  state.onScrollStop();
  assert.equal(state.detailAtBottom, false, '手势离开底部后解除贴底');
  assert.equal(state.detailStackFromEnd, false, '阅读历史保持非栈底布局');
  state.detailAtBottom = true;
  tick();
  assert.equal(scrolls.length, 0, '过期帧即使回到底部也不得执行');
  state.detailAtBottom = false;
  state.onAreaChange({ height: 460 }, { height: 800 });
  tick();
  assert.equal(state.detailAtBottom, false);
  assert.equal(state.detailStackFromEnd, false, '浏览历史时保持非栈底布局');
  assert.equal(state.detailHasOverflow, true, '离开底部仍保留溢出记录');
  assert.equal(scrolls.length, 0);
  state.onComposerKeyboardChanged();
  assert.equal(timers.size, 0, '阅读历史时键盘不能抢滚动');
  const savedKey = state.detailScrollKey;
  state.onAppForeground();
  await Promise.resolve();
  tick();
  assert.equal(counts.resume, 1);
  assert.equal(state.detailScrollKey, savedKey);
  assert.equal(state.detailAtBottom, false);
  assert.equal(state.detailHasNew, false);
  assert.equal(scrolls.length, 0, '前台恢复保留阅读位置');
  apply({ trajectory: state.snap.trajectory.concat(message(200)) });
  expectEvents('add:200');
  tick();
  assert.equal(state.detailHasNew, true);
  assert.equal(state.detailStackFromEnd, false, '离底新增不切换栈底布局');
  assert.equal(scrolls.length, 0, '离底新增只显示提示');
  state.scrollConversationToBottomNow();
  tick();
  assert.equal(state.detailHasNew, false);
  assert.deepEqual(scrolls.splice(0), [[201, false, 'end']], '阅读历史时可显式跳底');
  state.onScrollStart();
  state.onScrollIndex(10, 18, 14);
  state.onScrollStop();
  apply({ pending: [other, approval] });
  assert.equal(state.detailHasNew, true, '离底时也提示新增审批');
  expectEvents();
  assert.equal(rows.totalCount(), 201, '离底审批不追加消息行');
  assert.equal(state.pendingSheetVisible, true, '离底时独立待答浮窗仍可见');
  assert.equal(state.detailStackFromEnd, false, '离底审批不切换栈底布局');
  state.onScrollIndex(194, 202, 198);
  assert.equal(state.detailHasNew, false);
  assert.equal(state.detailAtBottom, true, '回到列表底部恢复贴底');
  assert.equal(state.detailStackFromEnd, true, '回到贴底稳定后恢复栈底对齐');
  state.scrollConversationToBottomNow();
  assert.equal(timers.size, 1, '显式跳底在栈底对齐时仍安排定位');
  state.detailOpen = false;
  tick();
  assert.equal(scrolls.length, 0, '关闭后取消迟到的滚动');
  const prefixed = fixture(shell, data);
  const short = trajectory.slice(140);
  const snapshot = { ...state.snap, trajectory: short, pending: [], selectedSessionId: 'B' };
  prefixed.state.applySnapshot(snapshot);
  prefixed.tick();
  const firstLoaded = prefixed.rows.getData(0).entry;
  prefixed.state.onScrollStart();
  prefixed.state.onScrollIndex(2, 6, 4);
  prefixed.state.onScrollStop();
  prefixed.state.applySnapshot({ ...snapshot, trajectory });
  prefixed.tick();
  assert.equal(prefixed.rows.getData(140).entry, firstLoaded);
  assert.deepEqual(prefixed.events, ['reload', 'add:0:140'], '补历史只通知头部插入');
  assert.equal(prefixed.state.conversationRevision, 200);
  assert.equal(prefixed.counts.charReads, 0);
  assert.deepEqual(prefixed.scrolls, [[60, false, 'end']]);
  assert.equal(prefixed.state.detailHasNew, false, '前插历史不能显示有新回复');
  const shortEnv = fixture(shell, data);
  shortEnv.state.applySnapshot({ ...shortEnv.state.snap, phase: 'live', selectedSessionId: 'S', running: false,
    trajectory: trajectory.slice(0, 2), pending: [], sessions: [], settings: [], plugins: [], models: [], archivedSessionIds: [] });
  shortEnv.tick();
  shortEnv.scrolls.length = 0;
  shortEnv.state.onScrollIndex(0, 2, 1);
  assert.equal(shortEnv.state.detailAtBottom, true);
  assert.equal(shortEnv.state.detailStackFromEnd, false, '未溢出的短对话保持逐帧贴底');
  shortEnv.state.onAreaChange({ height: 800 }, { height: 460 });
  assert.equal(shortEnv.timers.size, 1, '短对话键盘变化仍逐帧贴合输入区');
  shortEnv.tick();
  assert.deepEqual(shortEnv.scrolls, [[2, false, 'end']]);
  shortEnv.offsets.y = 2;
  shortEnv.state.onScrollIndex(0, 2, 1);
  assert.equal(shortEnv.state.detailHasOverflow, true, '当前偏移可识别溢出');
  assert.equal(shortEnv.state.detailStackFromEnd, true, '偏移确认溢出后切换栈底对齐');
  rows.unregisterDataChangeListener(listener);
  rows.setData([]);
  expectEvents();
}

function verifyComplexRows(shell, helperSource) {
  const { state, rows, counts, events, tick } = fixture(shell, models, helperSource);
  const apply = (trajectory, selectedSessionId = 'A') => {
    state.applySnapshot({ phase: 'live', selectedSessionId, trajectory, pending: [], running: false,
      sessions: [], settings: [], plugins: [], models: [], archivedSessionIds: [] });
    tick();
    return events.splice(0);
  };
  const trajectory = [
    message(0), { ...message(1), body: '甲乙', at: 8, reasoning: '思考', model: 'M1' },
    { ...message(2), kind: 'tool', body: '', toolName: 'read', toolState: 'running',
      toolArgs: 'a', toolOutput: '1'.repeat(65536), callId: 'call' },
    { ...message(3), kind: 'goal', title: '目标', progress: '进度', percent: 12 },
    message(4), message(5)
  ];
  const clone = () => trajectory.map(item => ({ ...item }));
  assert.deepEqual(apply(trajectory), ['reload']);
  assert.equal(rows.totalCount(), 5);
  const initial = Array.from({ length: 5 }, (_, i) => rows.getData(i));
  assert.deepEqual(apply(clone()), [], '等价重投影的工具和独立事件也应复用');
  initial.forEach((row, i) => assert.equal(rows.getData(i), row));

  const inserted = clone();
  inserted.splice(3, 0, { ...message(77), kind: 'job', title: '中间插入' });
  assert.deepEqual(apply(inserted), ['add:2']);
  assert.equal(rows.getData(4).entry, initial[3].entry);
  assert.deepEqual(apply(clone()), ['delete:2']);
  assert.equal(state.conversationRevision, 6, '只为插入的记录分配版本');

  for (const [index, fields] of [
    [1, { body: '乙甲', at: 9, model: 'M2', reasoning: '完成', streaming: true }],
    [2, { toolName: 'list', toolState: 'success', toolArgs: 'b', toolOutput: '1'.repeat(65535) + '2' }],
    [3, { kind: 'job', title: '更新', progress: '结束', percent: 95, body: '新正文' }]
  ]) {
    const row = index === 3 ? 2 : 1;
    for (const [field, value] of Object.entries(fields)) {
      const next = clone();
      next[index][field] = value;
      const previous = rows.getData(row).key;
      assert.deepEqual(apply(next), ['change:' + row], '实际字段变更必须更新 ' + field);
      assert.notEqual(rows.getData(row).key, previous);
      const { entry } = rows.getData(row);
      const rendered = index === 3 ? entry.item : index === 2 ? entry.tools[0] : entry;
      assert.equal(rendered[field], value);
      assert.deepEqual(apply(clone()), ['change:' + row]);
    }
  }
  const oldKey = rows.getData(0).key;
  assert.deepEqual(apply(clone(), 'B'), ['reload']);
  assert.notEqual(rows.getData(0).key, oldKey, '不同会话即使记录 ID 相同也不能串用节点');
  assert.equal(counts.charReads, 0);
}

function verifyOrderedParts(shell, helperSource) {
  const { state, rows, events, tick } = fixture(shell, models, helperSource);
  const apply = trajectory => {
    state.applySnapshot({ phase: 'live', selectedSessionId: 'parts', running: false,
      trajectory, pending: [], sessions: [], settings: [], plugins: [], archivedSessionIds: [] });
    tick();
    return events.splice(0);
  };
  const user = message(0);
  const before = { ...message(1), body: '同一句', reasoning: '第一段' };
  const tool = { ...message(2), kind: 'tool', body: '', toolName: 'shell', toolArgs: 'pwd', toolOutput: '/test' };
  const after = { ...message(3), body: '同一句' };
  const reasoning = { ...message(4), kind: 'reasoning', body: '继续分析' };
  const retry = { ...message(5), kind: 'error', title: '重试 2', body: '' };
  const error = { ...message(6), kind: 'error', title: '请求失败', body: '连接超时' };
  const internal = { ...message(7), internal: true, body: '不可见' };
  const final = { ...message(9), body: '结论' };
  const trajectory = [user, before, tool, reasoning, after, retry, internal, error, final];
  assert.deepEqual(apply(trajectory), ['reload']);
  assert.equal(rows.totalCount(), 2);
  const row = rows.getData(1);
  assert.equal(row.entry.body, '同一句\n\n同一句\n\n结论', '分享和朗读保留重复正文，排除工具和错误');
  assert.equal(row.entry.reasoning, '第一段\n\n继续分析', '思考单独置顶');
  assert.deepEqual(Array.from(row.entry.parts, part => [part.id, part.kind, part.text]), [
    ['text:1', 'text', '同一句'], ['tool:2', 'tool', ''], ['text:3', 'text', '同一句'],
    ['error:5', 'error', '重试 2'], ['error:6', 'error', '请求失败\n\n连接超时'], ['text:9', 'text', '结论']
  ]);
  assert.equal(row.entry.parts[1].item, tool);
  assert.deepEqual(apply(trajectory.map(item => ({ ...item }))), [], '等价重投影不重建片段');
  assert.equal(rows.getData(1), row);

  // 分别移动工具和错误，原来的分桶完全相同，只有片段顺序发生变化。
  const moved = [user, before, reasoning, after, tool, retry, error, final];
  assert.deepEqual(apply(moved), ['change:1']);
  assert.equal(rows.getData(1).entry.parts[2].item, tool);
  assert.deepEqual(apply([user, before, reasoning, after, tool, retry, final, error]), ['change:1']);
  assert.equal(rows.getData(1).entry.parts.at(-1).text, '请求失败\n\n连接超时');
  assert.deepEqual(apply([user, reasoning]), ['change:1']);
  assert.equal(rows.getData(1).entry.parts.length, 0);
  assert.equal(rows.getData(1).entry.reasoning, '继续分析');
  assert.deepEqual(apply([user, tool]), ['change:1']);
  assert.equal(rows.getData(1).entry.parts[0].item, tool);
  assert.deepEqual(apply([user, retry]), ['change:1']);
  assert.equal(rows.getData(1).entry.parts[0].text, '重试 2');
}

function verifyQuestionReceipts(shell, helperSource) {
  assert.match(shell, /import \{ MobileQuestionReply \} from '\.\/MobileQuestionReply';/);
  const card = block(shell, '  AssistantTurnCard(entry: ConversationEntry) {', '\n  }');
  const receiptAt = card.indexOf('MobileQuestionReply({');
  const bodyAt = card.indexOf('if (this.turnIsFolded(entry))');
  assert.ok(receiptAt > card.indexOf('this.WorkSteps(entry)') && receiptAt < bodyAt,
    '回执应在工作步骤外、正文折叠分支上方显示');
  const steps = block(shell, '  WorkSteps(entry: ConversationEntry) {', '\n  }');
  assert.ok(!steps.includes('MobileQuestionReply'), '折叠工作步骤内不得重复渲染回执');
  const partView = block(shell, '  ConversationPartView(part: ConversationPart) {', '\n  }');
  assert.ok(!partView.includes('MobileQuestionReply') && partView.includes("part.kind === 'text'"),
    '展开片段不得重复回执，且普通文本仍需显示');

  const { state, rows, tick } = fixture(shell, models, helperSource);
  const apply = trajectory => {
    state.applySnapshot({ phase: 'live', selectedSessionId: 'q', running: false,
      trajectory, pending: [], sessions: [], settings: [], plugins: [], models: [], archivedSessionIds: [] });
    tick();
  };
  const reply = [{ id: 'q1', header: '方式', question: '继续吗', values: ['继续'] }];
  const user = message(0);
  const before = { ...message(1), body: '先说明', reasoning: '思考问题' };
  const ask = { ...message(2), kind: 'tool', body: '', toolName: 'ask_user_question',
    toolArgs: '{"questions":[{"id":"q1","question":"继续吗"}]}', toolState: 'success', callId: 'ask-1',
    toolOutput: '{"answers":[{"id":"q1","selected":["继续"]}]}', questionReply: reply };
  const after = { ...message(3), body: '完成' };
  apply([user, before, ask, after]);
  assert.equal(rows.totalCount(), 2);
  const row = rows.getData(1);
  let entry = row.entry;
  assert.deepEqual(Array.from(entry.parts, part => part.kind), ['question', 'text', 'text']);
  assert.equal(entry.parts[0].id, 'question:call:ask-1', '回执 key 按 callId 稳定生成');
  assert.equal(entry.parts[0].item, ask);
  assert.equal(entry.tools.length, 0, '已完成问答工具不得在工作步骤重复计数');
  assert.equal(entry.reasoning, '思考问题');
  assert.equal(entry.body, '先说明\n\n完成');
  apply([user, { ...before }, { ...ask }, { ...after }]);
  assert.equal(rows.getData(1), row, '等价回执重投影复用行缓存');
  apply([user, { ...before }, { ...ask, questionReply: [{ ...reply[0], values: ['停止'] }] }, { ...after }]);
  assert.notEqual(rows.getData(1).key, row.key, '回执内容变化必须更新行键');
  assert.equal(rows.getData(1).entry.parts[0].item.questionReply[0].values[0], '停止');

  const normal = { ...message(4), kind: 'tool', body: '', toolName: 'read', toolState: 'success',
    callId: 'read-1', toolOutput: 'ok' };
  const failed = { ...message(5), kind: 'tool', body: '', toolName: 'ask_user_question', toolState: 'failed',
    callId: 'ask-bad', toolOutput: '{"answers":[bad' };
  apply([user, normal, failed, after]);
  entry = rows.getData(1).entry;
  assert.equal(entry.tools.length, 2, '普通工具与失败 JSON 继续走原工具行');
  assert.deepEqual(Array.from(entry.parts, part => part.kind), ['tool', 'tool', 'text']);

  apply([user, ask]);
  assert.equal(rows.totalCount(), 2, '单独工具回合也保留回执卡');
  entry = rows.getData(1).entry;
  assert.deepEqual(Array.from(entry.parts, part => part.kind), ['question']);
  assert.equal(entry.tools.length, 0);

  const late = { ...message(2), speaker: 'user', body: '{"kind":"answer_to_pending_question"}',
    questionReply: reply };
  const pendingAsk = { ...ask, toolOutput: '{"pending":true}', questionReply: undefined };
  apply([user, pendingAsk, late, after]);
  assert.equal(rows.totalCount(), 3);
  assert.equal(rows.getData(1).entry.role, 'assistant');
  assert.equal(rows.getData(1).entry.tools.length, 1, '待答超时工具保留原步骤');
  entry = rows.getData(2).entry;
  assert.equal(entry.role, 'assistant');
  assert.deepEqual(Array.from(entry.parts, part => part.kind), ['question', 'text']);
  assert.equal(entry.parts[0].id, 'question:item:2');
  assert.equal(entry.parts[1].text, '完成');

  apply([user, ask, { ...late, callId: 'ask-1' }, after]);
  const receipts = Array.from({ length: rows.totalCount() }, (_, i) => rows.getData(i).entry)
    .flatMap(item => item.parts.filter(part => part.kind === 'question'));
  assert.equal(receipts.length, 1, '同一次问答的工具结果与迟到来源只显示一次');

  apply([user, { ...late, internal: true }]);
  assert.equal(rows.totalCount(), 2, '迟到来源无后续正文时仍能独立显示');
  entry = rows.getData(1).entry;
  assert.equal(entry.role, 'assistant');
  assert.deepEqual(Array.from(entry.parts, part => part.kind), ['question']);
}

async function verifyNavigation(shell) {
  const funcs = ['imeLayoutOpen', 'syncRootKeyboardOpen', 'releaseImeUnderlayHold', 'cancelImeUnderlayTimer', 'onChromeLayoutChanged', 'showSelectedConversation', 'beginDetailOpen',
    'openSession', 'openSubagentSession', 'closeDetail', 'clearLocatedMessage', 'flushSnapshotNow',
    'onShellBackTick'].map(n => block(shell, '  private ' + n + '(', '\n  }'));
  const log = [];
  const state = runInNewContext(stripTypeScriptTypes('new class {\n' + funcs.join('\n') + '\n}'), {
    TAB_SESSIONS: 'sessions', TAB_TASKS: 'tasks', clearTimeout() {},
    setTimeout() { throw new Error('系统转场不应依赖固定毫秒数'); }
  });
  let id = 'A', depth = 0;
  const snap = () => ({ selectedSessionId: id, selectedTitle: 'title-' + id });
  const select = async target => { id = target; };
  Object.assign(state, {
    readingEntryId: '', readTimer: -1, keyboardOpen: false, syncPendingSheet() {},
    snap: snap(), pendingSnapshot: snap(), snapshotFlushTimer: 77, active: true, scanMode: '',
    tab: 'sessions', detailOpen: false, sheet: '', hostPickerOpen: false, featureSheetVisible: false,
    cancelComposerFocusRestore() {}, cancelDictation() {}, dictationActive() {return false;}, cancelSessionPressPrefetch() {}, clearSessionPressTimers() {},
    cancelSessionSearchTimers() {}, syncHomeViewportCompact() {}, stopReadAloud() {}, resetSheetState() { this.sheet = ''; this.resets = (this.resets ?? 0) + 1; }, onNeedLightChrome() {},
    hub: {snapshot: snap, cancelPressPrefetch() {}, selectSession: select, selectSubagent: (parent, child) => select(child), async refreshGoal() {}},
    applySnapshot(snapshot) { this.snap = snapshot; if (this.detailOpen) this.rebuildConversationRows(); },
    rebuildConversationRows() { log.push('draw:' + this.snap.selectedSessionId); },
    conversationEntries() { return [{key: id}]; },
    scrollConversationToBottom() { log.push('follow:' + this.snap.selectedSessionId); },
    hdsStack: {size: () => depth, pushPathByName(route, sid, animated) {
      assert.equal(route, 'conversation');
      assert.equal(animated, true);
      log.push('push:' + sid);
      depth++;
    }, pop(animated) {
      assert.equal(animated, true);
      log.push('pop');
      depth--;
    }}
  });
  state.openSession({id:'B'});
  state.onChromeLayoutChanged();
  state.onChromeLayoutChanged();
  assert.deepEqual(log, ['draw:B','push:B'], '首帧不得绘制旧会话，也不能延迟跳底');
  assert.equal(state.pendingSnapshot, undefined);
  state.openSubagentSession({subagentId:'C',parentId:'B',subagentMode:'continuable'});
  state.onChromeLayoutChanged();
  assert.deepEqual(log.slice(2), ['draw:C','follow:C']);
  assert.equal(depth, 1, '切换通知目标不能重复压栈');
  state.onShellBackTick();
  state.onChromeLayoutChanged();
  assert.equal(depth, 0);
  assert.equal(state.resets, undefined, '无弹层时不重置页面');
  state.featureSheetVisible = true;
  state.sheet = 'group';
  state.openSession({id:'C'});
  assert.equal(state.resets, 1);
  assert.equal(state.featureSheetVisible, false);
  state.onChromeLayoutChanged();
  assert.deepEqual(log.slice(-3), ['pop','draw:C','push:C']);
  assert.equal(state.detailAtBottom, true);
  state.closeDetail();
  state.onChromeLayoutChanged();
  await Promise.resolve();
}

function verifyFirstHistory(shell) {
  const listener = block(shell, '  private listener: HubSubscriber', '\n  };');
  const flush = block(shell, '  private flushSnapshotNow(', '\n  }');
  const foreground = block(shell, '  private onForegroundActiveChanged(', '\n  }');
  const releaseImage = block(shell, '  private releaseHistoryImage(', '\n  }');
  const dismissImage = block(shell, '  private dismissHistoryImage(', '\n  }');
  const timers = new Map();
  let serial = 0;
  const hub = { snap: undefined };
  const state = runInNewContext(stripTypeScriptTypes('new class {\n' + listener + '\n' + flush + '\n' + foreground + '\n'
    + releaseImage + '\n' + dismissImage + '\n}'), {
    setTimeout(fn, delay) {
      const id = ++serial;
      timers.set(id, { delay, fn() { timers.delete(id); fn(); } });
      return id;
    },
    clearTimeout(id) { timers.delete(id); }
  });
  const loading = { selectedSessionId: 'A', historyLoading: true };
  const ready = { ...loading, historyLoading: false };
  hub.snap = loading;
  Object.assign(state, { active: true, detailOpen: true, appForegroundActive: true, syncPendingSheet() {},
    stopEffortStarTimer() { this.starsStopped = true; }, syncEffortStarTimer() {},
    releaseImeUnderlayHold() {}, cancelSessionPressPrefetch() {}, cancelComposerFocusRestore() {}, cancelDictation() {}, dictationActive() {return false;}, snapshotFlushTimer: -1, snap: loading,
    sheet: '', sheetCloses: 0, closeSheet() { this.sheet = ''; this.sheetCloses++; this.releaseHistoryImage(); },
    historyImageTicket: 0, historyImageFile: undefined, historyImageOwner: '', historyImageGeneration: -1,
    historyImageUri: '', historyImageLoading: false, historyImageFailed: false,
    hub: { snapshot() { return hub.snap; } },
    applySnapshot(snapshot) { this.snap = snapshot; } });
  state.listener(loading);
  assert.equal(timers.get(1).delay, 80);
  state.listener(ready);
  assert.equal(timers.size, 1);
  assert.equal(timers.get(2)?.delay, 0, '首批历史应提前消费');
  const latest = { ...ready, running: true };
  state.listener(latest);
  assert.equal(serial, 2, '重复通知不能推迟首批历史');
  timers.get(2).fn();
  assert.equal(state.snap, latest);
  assert.equal(state.historyFlushQueued, false, '首批历史消费后应清除排队标记');
  state.listener(ready);
  assert.equal(timers.get(3).delay, 80, '后续快照保留合并窗口');
  state.appForegroundActive = false;
  timers.get(3).fn();
  assert.equal(state.snap, latest);
  assert.equal(state.historyFlushQueued, false, '后台丢弃快照后应清除排队标记');

  // 第二批历史同样立即消费，不因上一轮标记残留继续排在 80ms 窗口后。
  const loadingB = { selectedSessionId: 'B', historyLoading: true };
  const readyB = { ...loadingB, historyLoading: false };
  state.appForegroundActive = true;
  state.snap = loadingB;
  state.listener(loadingB);
  assert.equal(timers.get(4).delay, 80);
  state.listener(readyB);
  assert.equal(timers.size, 1);
  assert.equal(timers.get(5)?.delay, 0, '第二批历史也应提前消费');
  timers.get(5).fn();
  assert.equal(state.snap, readyB);
  assert.equal(state.historyFlushQueued, false);

  // 立即刷新与退后台取消定时器后都应清除排队标记，后续首批历史仍走 0ms。
  const loadingC = { selectedSessionId: 'C', historyLoading: true };
  const readyC = { ...loadingC, historyLoading: false };
  state.snap = loadingC;
  hub.snap = loadingC;
  state.listener(readyC);
  assert.equal(timers.get(6)?.delay, 0);
  assert.equal(state.historyFlushQueued, true);
  state.flushSnapshotNow();
  assert.equal(timers.size, 0);
  assert.equal(state.snap, loadingC);
  assert.equal(state.historyFlushQueued, false, '立即刷新后应清除排队标记');

  state.listener(readyC);
  assert.equal(timers.get(7)?.delay, 0, '立即刷新后首批历史仍应提前消费');
  assert.equal(state.historyFlushQueued, true);
  state.appForegroundActive = false;
  state.onForegroundActiveChanged();
  assert.equal(state.starsStopped, true, '切入后台应停止思考强度星星绘制');
  assert.equal(timers.size, 0);
  assert.equal(state.pendingSnapshot, undefined);
  assert.equal(state.snapshotDirty, true);
  assert.equal(state.historyFlushQueued, false, '退后台取消后应清除排队标记');

  const image = { name: 'photo.png' };
  const fillImage = ticket => Object.assign(state, {
    historyImageTicket: ticket, historyImageFile: image, historyImageOwner: 'host:A',
    historyImageGeneration: 2, historyImageUri: 'data:image/png;base64,YQ==', historyImageLoading: true, historyImageFailed: true
  });
  state.sheet = 'settings';
  fillImage(4);
  state.onForegroundActiveChanged();
  assert.equal(state.sheet, 'settings', '退后台不得关闭其他弹层');
  assert.equal(state.sheetCloses, 0);
  assert.equal(state.historyImageTicket, 5);
  assert.equal(state.historyImageFile, undefined);
  assert.equal(state.historyImageUri, '');
  assert.equal(state.historyImageLoading, false);
  state.sheet = 'historyImage';
  fillImage(6);
  state.onForegroundActiveChanged();
  assert.equal(state.sheet, '', '退后台应关闭历史图片弹层');
  assert.equal(state.sheetCloses, 1);
  assert.equal(state.historyImageTicket, 7);
  assert.equal(state.historyImageFile, undefined);
  assert.equal(state.historyImageFailed, false);
}

function verifyComposerHeight(shell) {
  const view = block(shell, '  ConversationView() {', '\n  }');
  const arrow = block(view, '.onAreaChange((_oldArea: Area, newArea: Area) => {', '\n      })')
    .slice('.onAreaChange('.length, -1);
  const method = arrow.replace(') => {', ') {');
  assert.notEqual(method, arrow);
  const ROOM = 10;
  const state = runInNewContext(stripTypeScriptTypes('new class { onAreaChange' + method + ' }'), {
    COMPOSER_SHADOW_TOP_ROOM: ROOM
  });
  let fallback = 80;
  let scrolls = 0;
  Object.assign(state, {
    detailComposerHeight: 0, detailAtBottom: true, detailScrolling: false,
    detailComposerContentHeight() {
      return this.detailComposerHeight > 0 ? Math.max(0, this.detailComposerHeight - ROOM) : fallback;
    },
    scrollConversationToBottom() { scrolls++; }
  });
  state.onAreaChange({ height: 0 }, { height: fallback + ROOM });
  assert.equal(state.detailComposerHeight, 0, '占位高度未变时不应写状态');
  assert.equal(scrolls, 0);
  state.onAreaChange({ height: 0 }, { height: fallback + ROOM + 30 });
  assert.equal(state.detailComposerHeight, fallback + ROOM + 30);
  assert.equal(scrolls, 1, '状态条出现应同步占位并贴底');
  state.onAreaChange({ height: 0 }, { height: fallback + ROOM + 30 });
  assert.equal(scrolls, 1, '重复相同测量不应再次滚动');
  state.onAreaChange({ height: 0 }, { height: fallback + ROOM });
  assert.equal(state.detailComposerHeight, fallback + ROOM);
  assert.equal(scrolls, 2, '状态条消失应恢复占位并贴底');
  state.detailAtBottom = false;
  state.detailComposerHeight = 0;
  fallback = 120;
  state.onAreaChange({ height: 0 }, { height: fallback + ROOM });
  assert.equal(state.detailComposerHeight, 0, '动态栏高变化不应重复写实测高度');
  assert.equal(scrolls, 2);
  state.onAreaChange({ height: 90 }, { height: 130 });
  assert.equal(scrolls, 2, '读历史时添加附件不强行贴底');
  state.detailAtBottom = true;
  state.onAreaChange({ height: 90 }, { height: 130 });
  assert.equal(scrolls, 3, '动态占位已更新时，附件卡仍需将最后一行移至输入区上方');
  state.detailScrolling = true;
  state.onAreaChange({ height: 222 }, { height: 130 });
  assert.equal(scrolls, 3, '手动滚动期间不跟随附件卡变化');
}

function verifySheetKeyboard(source) {
  const methods = expandPrivate(source, ['imeLayoutOpen', 'syncRootKeyboardOpen', 'beginImeUnderlayHold',
    'cancelImeUnderlayTimer', 'releaseImeUnderlayHold', 'onImeUnderlaySheetClosed',
    'showSheet', 'closeSheet', 'armSheetTouchGuard', 'clearSheetTouchGuard', 'isSheetGuardTap',
    'pendingSheetItemKey', 'pendingSheetItemIdentity', 'pendingSheetAllowed', 'firstPendingSheetItem',
    'pendingSheetItems', 'syncPendingSheet', 'hidePendingSheet', 'pendingForSelected',
    'onComposerKeyboardChanged', 'scheduleConversationEditorMeasure', 'onFeatureSheetWillDisappear', 'onFeatureSheetDisappear',
    'composerFocusContextFor', 'armComposerFocusRestore', 'clearComposerFocusTimer',
    'clearComposerFocusArm', 'cancelComposerFocusRestore', 'composerFocusBlocked',
    'restoreComposerFocus', 'expandedComposer', 'homeLayoutVisible', 'compactHome', 'conversationBottomInset']);
  const code = stripTypeScriptTypes('new class {\n' + methods.map(name =>
    privateBlock(source, name)).join('\n') + '\n}');
  const make = (home, keyboardOpen = true) => {
    const timers = new Map(), requests = [];
    let serial = 0;
    const state = runInNewContext(code, {
      TAB_HOME: 'home', HubPhase: { LIVE: 'live' }, PendingKind: { APPROVAL: 'approval', QUESTION: 'question' }, COMPOSER_FOCUS_NONE: '', COMPOSER_FOCUS_HOME: 'home',
      COMPOSER_FOCUS_CONVERSATION: 'conversation', COMPOSER_INPUT_ID_HOME: 'homeEditor',
      COMPOSER_INPUT_ID_CONVERSATION: 'chatEditor', MOBILE_DICTATION_REQUESTING: 'requesting',
      IME_UNDERLAY_RESTORE_TIMEOUT_MS: 600,
      SHEET_GUARD_WINDOW_MS: 320, SHEET_GUARD_PRESS_MAX_MS: 600, SHEET_GUARD_RADIUS_VP: 48,
      setTimeout(fn, ms) { timers.set(++serial, {fn, ms}); return serial; },
      clearTimeout(id) { timers.delete(id); }
    });
    Object.assign(state, {
      active: true, appForegroundActive: true, composerHost: 'H', activeHostId: 'H',
      composerSession: 'A', snap: {selectedSessionId: 'A', attachments: [], pending: [], connected: true, phase: 'live'},
      pendingSheetVisible: false, pendingSheetKey: '', pendingSheetIdentity: new WeakMap(), pendingSheetIdentitySeq: 0,
      pendingSheetTicket: 0, pendingSheetOpenTicket: 0, pendingSheetShowTicket: 0, pendingSheetFocusTicket: 0,
      pendingApprovalTicket: -1, connectGeneration: 0, composerKey: '', focusClears: 0,
      pendingReady: false, cachedPending: [], connectBusy: false, scanMode: '', hostPickerOpen: false, aboutOpen: false,
      huaweiAccountOpen: false, cloudSyncOpen: false, systemPickerActive: false, dictationPermissionBusy: false,
      dictationPermissionDialogOpen: false,
      hub: {snapshot: () => state.snap}, tab: home ? 'home' : 'sessions', detailOpen: !home,
      conversationEditorMeasurePending: true, closingSheetCount: 0, sheet: 'model', featureSheetVisible: true, sheetDismissing: false,
      imeUnderlayHeight: 0, imeUnderlayTimer: -1, shellHeight: 512, keyboardOpen,
      composerFocusToken: 0, composerFocusTimer: -1, composerFocusTarget: '',
      sessionHasText: false, shortHomeViewport: false, bottomInset: 28,
      resetSheetState() { state.sheet = ''; },
      scrollConversationToBottom() { throw Error('浮层开关不能移动列表'); },
      getUIContext() { return {
        getFocusController: () => ({
          requestFocus: id => requests.push(id),
          clearFocus: () => { state.focusClears++; }
        }),
        getPromptAction: () => ({ showToast() {} })
      }; }
    });
    state.armComposerFocusRestore(home ? 'home' : 'conversation');
    state.beginImeUnderlayHold();
    state.keyboardOpen = false;
    state.shellHeight = 810;
    state.onComposerKeyboardChanged();
    return {state, requests, timers};
  };
  for (const home of [true, false]) {
    const {state, requests, timers} = make(home);
    assert.equal(state.imeUnderlayHeight, 512);
    assert.equal(home ? state.compactHome() : state.expandedComposer(), true);
    assert.equal(state.conversationBottomInset(), 0);
    state.onFeatureSheetWillDisappear();
    assert.deepEqual(requests, [home ? 'homeEditor' : 'chatEditor'], '应在退场开始时恢复原输入框');
    state.featureSheetVisible = false;
    state.homeComposerFocused = home;
    state.conversationComposerFocused = !home;
    state.keyboardOpen = true;
    state.onComposerKeyboardChanged();
    assert.equal(state.imeUnderlayHeight, 512, '先收到键盘事件时仍需等待布局');
    state.shellHeight = 512;
    state.onFeatureSheetDisappear();
    assert.equal(state.imeUnderlayHeight, 0);
    assert.equal(requests.length, 1);
    assert.equal(timers.size, 0);
  }
  // 新面板必须直接打开。旧面板的系统退场回调不能清空新面板或抢回焦点。
  for (const explicit of [true, false]) {
    const {state, requests, timers} = make(false);
    if (explicit) state.closeSheet();
    state.onFeatureSheetWillDisappear();
    assert.equal(state.featureSheetVisible, false);
    state.permissionTarget = 'session';
    state.showSheet('permission');
    assert.equal(state.featureSheetVisible, true, '无需等待旧浮层退场回调');
    assert.equal(state.sheet, 'permission');
    const seen = requests.length;
    state.onFeatureSheetDisappear();
    assert.equal(state.sheet, 'permission', '迟到的退出回调不能清空新面板');
    assert.equal(state.permissionTarget, 'session');
    assert.equal(requests.length, seen, '旧面板不能抢回输入焦点');
    assert.equal(timers.size, 0, '旧面板不能提前解除新面板的布局约束');
  }
  {
    const {state} = make(true);
    const arm = () => {
      Object.assign(state, {shellTouchX: 40, shellTouchY: 160, shellTouchDownAt: Date.now()});
      state.armSheetTouchGuard();
    };
    arm();
    assert.equal(state.isSheetGuardTap(320, 90, state.featureSheetShownAt + 30), false, '不同位置首击立即可操作');
    arm();
    assert.equal(state.isSheetGuardTap(42, 161, state.featureSheetShownAt + 80), true, '同处连击不可穿透');
    assert.equal(state.isSheetGuardTap(42, 161, state.featureSheetShownAt + 160), false, '只挡一次');
    arm();
    assert.equal(state.isSheetGuardTap(40, 160, state.featureSheetShownAt + 400), false);
  }
  for (const change of [{hostPickerOpen: true}, {activeHostId: 'B'},
      {composerSession: 'B'}, {appForegroundActive: false}, {systemPickerActive: true}]) {
    const {state, requests} = make(false);
    Object.assign(state, change);
    state.onFeatureSheetWillDisappear();
    state.featureSheetVisible = false;
    state.onFeatureSheetDisappear();
    assert.equal(requests.length, 0, '上下文改变或其他浮层接管时不抢焦点');
  }
  {
    // 连关两轮时，第一轮移除后只允许为同一编辑器补焦，新面板接管后旧任务必须失效。
    const {state, requests, timers} = make(false);
    state.closeSheet();
    state.onFeatureSheetWillDisappear();
    state.showSheet('permission');
    state.closeSheet();
    state.onFeatureSheetWillDisappear();
    assert.equal(state.closingSheetCount, 2);
    state.onFeatureSheetDisappear();
    assert.equal(state.sheetDismissing, true);
    assert.equal(state.imeUnderlayHeight, 512);
    const seen = requests.length;
    const retry = [...timers.values()][0];
    state.showSheet('model');
    retry.fn();
    state.onFeatureSheetDisappear();
    assert.equal(state.sheet, 'model');
    assert.equal(state.closingSheetCount, 0);
    assert.equal(requests.length, seen, '新的交互不能被旧面板抢焦');
  }
  const cold = make(true, false);
  cold.state.onFeatureSheetWillDisappear();
  cold.state.featureSheetVisible = false;
  cold.state.onFeatureSheetDisappear();
  assert.equal(cold.requests.length + cold.state.imeUnderlayHeight, 0);
  const {state, requests, timers} = make(false);
  state.onFeatureSheetWillDisappear();
  state.featureSheetVisible = false;
  state.onFeatureSheetDisappear();
  assert.equal(requests.length, 2, '首次请求未获焦时退场结束立即补一次');
  assert.equal(timers.size, 1);
  const timer = [...timers.values()][0];
  timer.fn();
  assert.equal(state.imeUnderlayHeight, 0, '输入法不返回时解除高度约束');
  const pendingKeyboard = make(false, true);
  Object.assign(pendingKeyboard.state, { featureSheetVisible: false, sheet: '', sheetDismissing: false, keyboardOpen: true });
  pendingKeyboard.state.snap.pending = [{ sessionId: 'A', kind: 'question', id: 'q', at: 1 }];
  pendingKeyboard.state.syncPendingSheet();
  assert.equal(pendingKeyboard.state.pendingSheetVisible, true, '键盘打开也必须立即弹出待答浮窗');
  assert.equal(pendingKeyboard.state.pendingSheetItems().length, 1);
  assert.equal(pendingKeyboard.state.focusClears, 1, '首次弹出待答浮窗清输入焦点');
}

verifySheetKeyboard(page);
verifyFirstHistory(page);
verifyComposerHeight(page);
await verifyNavigation(page);
await run(page, models);
verifyComplexRows(page, helpers);
verifyOrderedParts(page, helpers);
verifyQuestionReceipts(page, helpers);
if (process.argv.includes('--self-test')) {
  assert.throws(() => verifySheetKeyboard(page.replace('this.sheetGuardArmed = fresh;', 'this.sheetGuardArmed = false;')), /同处连击/);
  assert.throws(() => verifySheetKeyboard(page.replace('this.featureSheetVisible || !this.sheetDismissing', 'false')), /旧面板不能提前解除新面板的布局约束/);
  assert.throws(() => verifySheetKeyboard(page.replace('this.restoreComposerFocus(true);', '')), /退场开始/);
  assert.throws(() => verifySheetKeyboard(page.replace('this.imeUnderlayHeight = this.shellHeight;', '')), /512/);
  for (const [from, to] of [
    ['if (next.length === 0) {', 'if (next.length === 0 || previous === next) {'],
    ['i < a.parts.length', 'i < 0']
  ]) {
    const mutant = helpers.replace(from, to);
    assert.notEqual(mutant, helpers);
    assert.throws(() => verifyOrderedParts(page, mutant), assert.AssertionError, '未检出片段缺失或错序 ' + from);
  }
  for (const [from, to] of [
    ['a.toolName === b.toolName', 'true'],
    ['a.toolOutput === b.toolOutput', 'a.toolOutput.length === b.toolOutput.length'],
    ['a.percent === b.percent', 'true'],
    ['a.body === b.body', 'a.body.length === b.body.length'],
    ['return a === b || (a.id', 'return a === b && (a.id']
  ]) {
    const mutant = helpers.replace(from, to);
    assert.notEqual(mutant, helpers);
    assert.throws(() => verifyComplexRows(page, mutant), assert.AssertionError, '未检出错误比较 ' + from);
  }
  assert.throws(() => verifyQuestionReceipts(page.replace('&& this.sameQuestionParts(prior, next)', ''), helpers),
    assert.AssertionError, '未检出回执变化后的缓存失效');
  assert.throws(() => verifyComplexRows(page.replace('shifted.get(next.id)', 'undefined'), helpers),
    assert.AssertionError, '错位时不能丢弃未变记录');
  assert.throws(() => verifyComplexRows(page.replace('this.conversationRevision++;',
    'next.body.charCodeAt(0); this.conversationRevision++;'), helpers), assert.AssertionError, '未检出逐字扫描');
  assert.throws(() => verifyFirstHistory(page.replace('firstHistory ? 0 : 80', '80')), /首批历史/);
  assert.throws(() => verifyFirstHistory(page.replace(
    '      this.snapshotFlushTimer = -1;\n      this.historyFlushQueued = false;\n      const next: HubSnapshot',
    '      this.snapshotFlushTimer = -1;\n      const next: HubSnapshot')), /清除排队标记/);
  assert.throws(() => verifyComposerHeight(page.replace(
    'if (Math.abs(measured - current) > 0.5) {',
    'if (Math.abs(next - this.detailComposerHeight) > 0.5) {')), /不应写状态/);
  await assert.rejects(verifyNavigation(page.replace('    this.flushSnapshotNow();\n    if (this.snap.selectedSessionId === id)', '    if (this.snap.selectedSessionId === id)')), {code:'ERR_ASSERTION'});
  await assert.rejects(verifyNavigation(page.replace('this.hdsStack.size() === 0', 'true')), {code:'ERR_ASSERTION'});
  const mutations = [
    [page, 'statsDecodeTokens * 1000 / ms', 'statsDecodeTokens / ms'],
    [page, '100 * this.snap.tokensCacheRead / total', '100 * this.snap.tokensUncachedInput / total'],
    [page, "this.expandedTurns.indexOf(entry.id) < 0", 'true'],
    [page, 'entry.id === this.latestAssistantId && this.chatDeferFold', 'false'],
    [page, "this.chatViewMode === 'verbose' && this.showCodeWork", 'false'],
    [page, 'if (this.detailScrollFrame !== frame) {', 'if (false) {'],
    [page, 'this.scrollConversationToBottom(true);', 'this.scrollConversationToBottom();'],
    [page, 'if (!force && this.detailStackFromEnd === true) {', 'if (false) {'],
    [page, '    this.detailAtBottom = true;\n    this.detailHasNew = false;\n    this.scrollConversationToBottom(true);',
      '    this.detailAtBottom = true;\n    this.detailHasNew = false;\n    this.scrollConversationToBottom();'],
    [page, '          this.detailScrolling = true;\n          this.detailStackFromEnd = false;\n          this.detailScrollFrame = undefined;',
      '          this.detailScrolling = true;\n          this.detailScrollFrame = undefined;'],
    [page, 'const anchorEnd: boolean = this.detailAtBottom && this.detailHasOverflow === true;',
      'const anchorEnd: boolean = this.detailHasOverflow === true;'],
    [page, 'if (atBottom && !this.detailScrolling &&', 'if (false &&'],
    [page, 'if (historyChanged) {', 'if (tasksChanged) {'],
    [page, 'this.detailOpen && (historyChanged || pendingChanged', 'this.detailOpen && (tasksChanged || pendingChanged'],
    [models, 'type: DataOperationType.CHANGE', 'type: DataOperationType.RELOAD'],
    [models, 'count: added', 'count: 1'],
    [models, 'a.key === b.key && a.pending === b.pending', 'true'],
    [page, 'oldCode !== this.chatCodeFontSize', 'false'],
    [page, 'terminal !== this.chatTerminalSize', 'false'],
    [page, "this.chatTerminalFamily = nativeFontList(this.settingTextValue('ui-theme.terminalFontFamily'), true);",
      "this.chatTerminalFamily = 'monospace';"],
    [page, 'this.chatTextFamily = nativeFontList(this.settingTextValue(\'ui-theme.textFontFamily\'), false);',
      "this.chatTextFamily = '';"],
    [page, 'this.hub.resumeAfterForeground()', 'this.scrollConversationToBottomNow(); this.hub.resumeAfterForeground()'],
    [page, 'this.detailHasNew = true;', 'this.detailHasNew = false;'],
  ];
  for (const [source, oldText, replacement] of mutations) {
    const mutant = source.replace(oldText, replacement);
    assert.notEqual(mutant, source, '变异未生效 ' + oldText);
    await assert.rejects(run(source === page ? mutant : page, source === models ? mutant : models),
      { code: 'ERR_ASSERTION' }, '未检出回归 ' + oldText);
  }
}
console.log('通过手机会话检查，200 条 × 1024 字符，首屏行键逐字扫描 0 次，运行态切换 10 次，列表重载 0 次；覆盖隐藏首页不重排、栈底对齐键盘变化不滚第二次、手势阅读历史保留与显式跳底。');
