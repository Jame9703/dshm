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
{
  const body=read('MobileCommandReceipt').split('@Component')[0].replace(/^import .*$/gm,'');
  const json=readFileSync(new URL('../connection/src/main/ets/protocol/JsonValue.ets',import.meta.url),'utf8');
  const parse=runInNewContext(stripTypeScriptTypes((json+'\n'+body+'\ntoolGoalReading').replaceAll('export ','')),
    {TrajectoryKind:{TOOL:'tool'},ToolState:{SUCCESS:'success'}});
  const goal={id:'g',objective:'write',revision:2,phase:'active',roundsStarted:1,maxGoalRounds:8};
  const readGoal=(data,override={})=>parse({kind:'tool',toolName:'get_goal',toolState:'success',
    toolOutput:JSON.stringify(data),...override});
  assert.equal(readGoal({goal:null}).phase,'empty');
  assert.equal(readGoal({goal,activation:'armed'}).phase,'active');
  assert.equal(readGoal({goal,activation:'disarmed'}).phase,'ready');
  assert.equal(readGoal({goal:{...goal,phase:'complete'},activation:'disarmed'}, {toolName:'update_goal'}).phase,'complete');
  const blocked=readGoal({goal:{...goal,phase:'blocked',blockedReason:{code:'c',message:'wait'}},activation:'disarmed'});
  assert.equal(blocked.reason,'wait');
  assert.equal(blocked.rounds,'1/8');
  for(const bad of [{roundsStarted:9},{objective:''},{revision:0},{phase:'invalid'},{phase:'blocked'}]){
    assert.equal(readGoal({goal:{...goal,...bad},activation:'armed'}),undefined);
  }
  assert.equal(readGoal({goal,activation:'armed'},{toolName:'bash'}),undefined);
  assert.equal(readGoal({goal,activation:'armed'},{toolState:'failed'}),undefined);
}
const settings = read('MobileSettingsCopy');
const liveAssistant = read('MobileLiveAssistant');
const fileLink = read('MobileFileLink');
const deliverables = read('MobileDeliverables');
const referenceText = read('MobileReferenceText');
const hubSource = readFileSync(new URL('../appstate/src/main/ets/store/SessionHub.ets', import.meta.url), 'utf8');
const todoHistorySource = read('MobileTodoHistory');
const secretDisplay = read('MobileSecretDisplay');
const questionCard = read('MobileQuestionCard');
const jsonValue = readFileSync(new URL('../connection/src/main/ets/protocol/JsonValue.ets', import.meta.url), 'utf8');

function plainModule(text) {
  return text.replace(/^import .*$/gm, '').replace(/^export /gm, '');
}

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

function withdrawalMethodNames(source) {
  const names = [];
  const stop = new Set(['editSessionInput', 'syncEditor', 'userTextWritable', 'dictationActive']);
  const queue = ['recoverWithdrawnAnswers'];
  while (queue.length > 0) {
    const name = queue.shift();
    if (names.includes(name) || stop.has(name)) continue;
    if (!source.includes('  private ' + name + '(') && !source.includes('  private async ' + name + '(')) continue;
    names.push(name);
    const body = privateBlock(source, name);
    for (const match of body.matchAll(/this\.(\w+)\(/g)) {
      const next = match[1];
      if (!names.includes(next) && !stop.has(next)) queue.push(next);
    }
  }
  return names;
}

function fixture(shell, data, helperSource = helpers, todoSource = todoHistorySource) {
  const logicSeeds = ['turnPlans', 'isSubmittedPlan', 'planItemKey', 'applySnapshot', 'offerModelHelp', 'readingPageVisible', 'selectedSession', 'pairedTodoRow', 'conversationEntries', 'pendingForSelected',
    'hasQuestionReceipt', 'sameQuestionReceiptValues', 'questionReceiptKey', 'appendQuestionReceipt',
    'questionReceiptCarrier', 'sameQuestionParts', 'messageSessionCurrent',
    'appendDeliverables', 'deliverableSessionCurrent', 'deliverablePathAllowed',
    'deliverableCanLocateAction', 'deliverableLocateAction', 'deliverableFollowAllowed', 'deliverableToggleAction',
    'appendChangeAnchor', 'changeReviewSubtitle', 'changeSummaryValid',
    'changeContextCurrent', 'changeReviewCurrent', 'changeEntryAllows', 'changeSummaryLoader', 'changeOpenAction',
    'changeDiffAction', 'changeFileAllowed', 'changeFileCurrent', 'changeFilePreviewAction', 'backToChangeReview', 'clearDocumentNavigation',
    'compactContextCurrent', 'compactMarkerAllowed', 'compactPreviewCurrent', 'openCompactPreview',
    'compactPreviewLoader',
    'usageSpeed', 'usageCacheRate', 'requestedPlanRevision', 'foldableTurn', 'activeWork', 'turnIsFolded', 'toggleTurnSteps', 'workEnd', 'expandedWorkRows', 'setLoadedWork', 'updateWorkDisplay', 'chooseWorkDisplay', 'visibleReply', 'finalReply', 'jumpChatTurn',
    'rebuildConversationRows', 'pendingSheetItemKey', 'pendingSheetItemIdentity', 'pendingSheetAllowed', 'firstPendingSheetItem', 'pendingSheetItems', 'syncPendingSheet', 'onPendingGuardChanged', 'hidePendingSheet', 'findSettingItem', 'settingTextValue', 'syncChatTypography', 'onAppForeground',
    'imeLayoutOpen', 'syncRootKeyboardOpen', 'onComposerKeyboardChanged', 'scheduleConversationEditorMeasure', 'scrollConversationToBottomNow', 'scrollConversationToBottom',
    'visibleBodyY', 'preserveLiveReadingPosition', 'waitingForFirstResponse', 'liveDurableTailBody', 'liveDurableTailReasoning', 'detailTailAtViewportEnd', 'onLiveAssistantGrow'];
  const logicNames = expandPrivate(shell, logicSeeds);
  for (const name of withdrawalMethodNames(shell)) {
    if (!logicNames.includes(name)) logicNames.push(name);
  }
  const logic = logicNames.map(name => privateBlock(shell, name));
  const view = block(shell, '  ConversationView() {', '\n  }');
  assert.match(view, /LazyForEach\(this\.conversationRowSource,/);
  const tail = block(shell, '  ConversationTailButton() {', '\n  }');
  assert.match(tail, /if \(!this\.detailAtBottom\)[\s\S]*this\.detailHasNew[\s\S]*this\.scrollConversationToBottomNow\(\)/);
  assert.match(tail, /\.focusOnTouch\(false\)/);
  assert.match(tail, /mobile_return_unread[\s\S]*mobile_return_latest/);
  assert.doesNotMatch(view, /Text\('有新内容，回到底部'\)|if \(this\.detailHasNew\) \{\s*Row/);
  for (const control of ['ConversationBarSurface','ArchivedComposerNotice','ArchivedSubagentNotice']) {
    assert.ok(block(shell, '  '+control+'() {', '\n  }').includes('this.ConversationTailButton()'),control);
  }
  assert.ok(block(shell, '  ConversationComposer() {', '\n  }').includes("this.detailAtBottom ? 'calc(100% - 128vp)' : 'calc(100% - 171vp)'"));
  assert.match(view, /if \(this\.snap\.subagentReadOnly\)[\s\S]*?this\.ConversationTailButton\(\)/);
  for (const handler of ['onAreaChange', 'onScrollStart', 'onScrollStop', 'onScrollIndex']) {
    const callback = block(view, '.' + handler + '(', '\n        })');
    logic.push(handler + ' = ' + callback.slice(handler.length + 2, -1) + ';');
  }
  const util = ['newConversationEntry', 'trajectoryEventSeq', 'projectSessionRecallLabels', 'sameSessionLabels',
    'projectSessionRecallStats', 'sameSessionRecallStats',
    'joinConversationText', 'samePresentedDocuments', 'compactionInfoValid', 'compactionHasSummary',
    'sameCompactionInfo', 'workflowStatusValid', 'workflowInfoValid', 'sameWorkflowInfo', 'sameChangeAnchors', 'sameAttachmentList', 'sameConversationItem', 'sameConversationEntry',
    'conversationEntryHasContent', 'isChangeRecordItem', 'isChangeAnchorItem', 'isToolChangeAnchorItem'].map(name => block(helperSource, 'function ' + name + '(', '\n}'));
  const fileUtil = ['safeSegments', 'workspaceFile', 'resolveMobileFileLink'].map(name =>
    block(fileLink, 'function ' + name + '(', '\n}'));
  for (const name of ['conversationBodyFontSize', 'conversationCodeFontSize', 'terminalFontSize', 'nativeFontList', 'transcriptMode']) {
    util.push(block(settings, 'function ' + name + '(', '\n}'));
  }
  const todoRuntime = [jsonValue, secretDisplay, todoSource].map(plainModule).join('\n');
  const source = [todoRuntime, ...util, ...fileUtil, block(shell, 'class ConversationFrame extends FrameCallback', '\n}'), block(data, 'class RowListDataSource<', '\n}'), block(data, 'class ConversationRowDataSource ', '\n}'),
    // 只对独立 VM 计数，确保新行不再逐字扫描正文生成摘要。
    'const codeAt = String.prototype.charCodeAt;',
    'String.prototype.charCodeAt = function(i) { counts.charReads++; return codeAt.call(this, i); };',
    'class Detail {', block(shell, '  private conversationRevision:', ';'), ...logic, '}',
    '({ state: new Detail(), rows: new ConversationRowDataSource(), anchorGuards: { isChangeAnchorItem, isToolChangeAnchorItem } })'];
  const counts = { charReads: 0, setData: 0, resume: 0, taskUpdates: 0, focusClears: 0 };
  const timers = new Map();
  let serial = 0;
  const { state, rows, anchorGuards } = runInNewContext(stripTypeScriptTypes(source.join('\n')), {
    DataOperationType: { ADD: 'add', DELETE: 'delete', CHANGE: 'change', RELOAD: 'reload' },
    FrameCallback: class {}, counts, TAB_ME: 'me', HubPhase: { LIVE: 'live' }, ScrollAlign: { END: 'end', START: 'start' }, ToolState: { PENDING: 'pending', RUNNING: 'running', SUCCESS: 'success', FAILED: 'failed', REJECTED: 'rejected' },
    TrajectoryKind: { MESSAGE: 'message', TOOL: 'tool', REASONING: 'reasoning', ERROR: 'error', DELIVERABLE: 'deliverable', COMPACTION: 'compaction', WORKFLOW: 'workflow', JOB: 'job', GOAL: 'goal' },
    Speaker: { USER: 'user' }, PendingKind: { APPROVAL: 'approval', QUESTION: 'question' },
    px2vp: value => value, LengthMetrics: { vp: value => value },
    setTimeout() { throw Error('贴底不能用固定延时'); }
  });
  const events = [];
  const scrolls = [];
  const offsets = { y: 0 };
  const rects = new Map();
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
    detailStackFromEnd: false, detailHasOverflow: false, detailListViewport: 0, detailScrolling: false,
    historyTouch: false, historyMotion: 0, historyGesture: false, historyReachedStart: false,
    lastSelectedSession: '', pendingCreatedSessionPermissionId: '', snapshotVersion: 0,
    pendingSheetVisible: false, pendingSheetKey: '', pendingSheetIdentity: new WeakMap(), pendingSheetIdentitySeq: 0,
    pendingSheetTicket: 0, pendingSheetOpenTicket: 0, pendingSheetShowTicket: 0, pendingSheetFocusTicket: 0,
    pendingApprovalTicket: -1, connectGeneration: 0, composerKey: '',
    pendingReady: false, cachedPending: [], connectBusy: false, composerHost: '', composerSession: '', activeHostId: '',
    sessionInput: { text: '', version: 0, caret: -1, editorExtra: 0, caretPending: false, caretPendingFocused: false,
      draftHost: '', draftSession: '', restoredNeedsAttachments: false, draftHasAttachments: false, draftAttachmentKnown: false },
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
      getItemRect(index) {
        const rect = rects.get(index);
        if (rect === undefined) throw new Error('未测量行 ' + index);
        return rect;
      },
      scrollToIndex(index, smooth, align) { scrolls.push([index, smooth, align]); },
      scrollBy(x, y) { scrolls.push(['by', x, y]); }
    },
    hub: { async resumeAfterForeground() { counts.resume++; } },
    rebuildTaskRows() { counts.taskUpdates++; },
    // 不绑定 Map/WeakMap 具体实现：缓存始终未命中，由真实逻辑每次判定。
    pairedTodoCache: { size: 0, get() { return undefined; }, set() {}, delete() { return false; }, has() { return false; }, clear() {} }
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
  return { state, rows, counts, tick, events, scrolls, listener, timers, offsets, rects, anchorGuards };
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
  assert.equal(state.settingsNote, '', '默认预设成功后保持静默');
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
    getArray: get, getString: get, getBoolean: get, projectSettingsEntries: value => value.entries, projectRetryTargets: () => [],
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
    namespaceStates:[{ns, revision:1}], presetRows:[], notify(){}, record(){}, applyPiAiDescribe(){}, applySubagentPolicyDescribe(){}, applyWebSettingsDescribe(){},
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
  assert.equal(metrics.usageCacheRate(), '85.3%');
  Object.assign(metrics.snap, { statsDecodeTokens: 23, statsDecodeMs: 5000, tokensUncachedInput: 3, tokensCacheRead: 48267 });
  assert.equal(metrics.usageSpeed(), '4.6 tok/s');
  assert.equal(metrics.usageCacheRate(), '>99.9%');
  Object.assign(metrics.snap, { tokensUncachedInput: 0, tokensCacheWrite: 0 });
  assert.equal(metrics.usageCacheRate(), '100%');
  Object.assign(metrics.snap, { tokensCacheRead: 1, tokensCacheWrite: 2000 });
  assert.equal(metrics.usageCacheRate(), '<0.1%');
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
  {
    const previous=state.cachedEntries;
    const one={...work,role:'assistant',id:'first'};
    const two={...work,role:'assistant',id:'second',parts:[{kind:'tool'},{kind:'question'},{kind:'text'},{kind:'tool'},{kind:'text'},{kind:'image'}]};
    const rejected={...work,role:'assistant',id:'failed',tools:[{toolState:'failed'}]};
    state.cachedEntries=[one,two,rejected,{role:'user'}];
    state.expandedTurns=['first','failed'];
    state.setLoadedWork(true);
    assert.deepEqual([...state.expandedTurns],['first','failed','second']);
    state.toggleTurnSteps(one.id);
    assert.equal(state.turnIsFolded(one),true);
    assert.equal(state.turnIsFolded(two),false);
    state.setLoadedWork(false);
    assert.deepEqual([...state.expandedTurns],['failed']);
    state.workRows=new WeakMap();
    const steps=state.expandedWorkRows(two);
    assert.equal(state.expandedWorkRows(two),steps);
    assert.equal(steps.totalCount(),3);
    assert.deepEqual([0,1,2].map(i=>steps.getData(i).ordinal),[1,0,2]);
    assert.deepEqual(two.parts.slice(state.workEnd(two)).map(p=>p.kind),['text','image']);
    const events = [];
    let frame;
    let y=156;
    const reading=Object.assign(Object.create(Object.getPrototypeOf(state)),{
      showCodeWork:true,chatViewMode:'compact',expandedTurns:[],historyMotion:4,detailAtBottom:true,
      cachedEntries:[one,two],latestAssistantId:two.id,snap:{running:false},
      messageSessionCurrent:()=>true,conversationTopExtension:()=>48,conversationRowSource:{totalCount:()=>2},
      detailScroller:{getItemRect:()=>({height:100,y}),scrollBy:(x,dy)=>events.push(dy),
        scrollToIndex:(idx,animate,align)=>events.push([idx,animate,align])},
      getUIContext:()=>({postFrameCallback:f=>{frame=f;}})
    });
    reading.updateWorkDisplay(two);
    frame.onFrame(0);
    assert.deepEqual(events,[[2,false,'end']]);
    reading.updateWorkDisplay(two,false);
    reading.historyMotion++;
    frame.onFrame(0);
    assert.equal(events.length,1,'a new drag cancels the pending adjustment');
    reading.detailAtBottom=false;
    reading.updateWorkDisplay(one,true);
    frame.onFrame(0);
    assert.deepEqual(events.at(-1),[0,false,'start']);
    y=195;
    frame.onFrame(0);
    assert.equal(events.at(-1),39,'keep historical header fixed');
    reading.snap.running=true;
    reading.updateWorkDisplay(two,false);
    assert.equal(reading.turnIsFolded(two),true);
    reading.toggleTurnSteps(two.id);
    reading.snap.running=false;
    assert.equal(reading.turnIsFolded(two),false,'manual expansion survives completion');
    state.cachedEntries=previous;
    state.expandedTurns=[];
  }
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
  const wasCurrent = state.messageSessionCurrent;
  state.messageSessionCurrent = () => true;
  for (const interrupt of [false, true]) {
    state.jumpAnchorId = '';
    state.detailAtBottom = true;
    state.detailStackFromEnd = true;
    state.jumpChatTurn(-1);
    assert.equal(state.detailStackFromEnd, false, '上一轮须解除底部对齐');
    assert.equal(scrolls.length, 0, '等待解除底部对齐的布局帧');
    if (interrupt) state.historyMotion++;
    tick();
    assert.deepEqual(scrolls.splice(0), interrupt ? [] : [[196, false, 'start']], '阅读手势应取消延迟定位');
  }
  state.messageSessionCurrent = wasCurrent;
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
  const draft = state.sessionInput;
  Object.assign(draft, { draftHost: 'H', draftSession: 'A', draftAttachmentKnown: false,
    draftHasAttachments: true, restoredNeedsAttachments: true });
  for (const mismatch of [{ draftHost: 'OTHER' }, { draftSession: 'B' }]) {
    Object.assign(draft, mismatch);
    apply({ attachments: [] });
    assert.equal(draft.draftAttachmentKnown, false, '非当前草稿快照不得写附件状态');
    assert.equal(draft.draftHasAttachments, true);
    assert.equal(draft.restoredNeedsAttachments, true);
    Object.assign(draft, { draftHost: 'H', draftSession: 'A' });
  }
  apply({ attachments: [] });
  assert.equal(draft.draftAttachmentKnown, true, '匹配快照确认草稿附件状态');
  assert.equal(draft.draftHasAttachments, false);
  assert.equal(draft.restoredNeedsAttachments, true, '空附件快照不清理待重加提示');
  apply({ attachments: [{ receiptId: 'draft', previewUri: 'file://draft' }] });
  assert.equal(draft.draftHasAttachments, true);
  assert.equal(draft.restoredNeedsAttachments, false, '新附件落地清除待重加提示');
  Object.assign(draft, { draftHost: '', draftSession: '', draftAttachmentKnown: false,
    draftHasAttachments: false, restoredNeedsAttachments: false });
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
  const planEnv = fixture(shell,data).state;
  const goalTool = (n,toolName) => ({...message(n),body:'',kind:'tool',toolState:'success',toolName,callId:'call'+n});
  const firstPlan = {...goalTool(2,'exit_plan_mode'),submittedPlanTitle:'Plan',submittedPlanMarkdown:'# Plan'};
  const goalOrder = [message(0),goalTool(1,'get_goal'),firstPlan,goalTool(3,'update_goal'),message(5)];
  const replayPlan = trajectory => {
    planEnv.applySnapshot({...planEnv.snap,phase:'live',selectedSessionId:'G',running:false,
      trajectory,pending:[],sessions:[],settings:[],plugins:[],models:[],archivedSessionIds:[]});
    return planEnv.conversationEntries()[1];
  };
  const tagged = { ...message(0), humanPrompt: true, body: '<system-reminder>literal text' };
  replayPlan([tagged,goalTool(1,'read'),{...message(2),internal:true,hostContext:true},message(3)]);
  assert.deepEqual(Array.from(planEnv.conversationEntries(),e=>e.role),['user','assistant']);
  assert.equal(planEnv.conversationEntries()[0].body,tagged.body);
  assert.equal(planEnv.conversationEntries()[1].parts.length,2);
  const forkEnv = fixture(shell,data).state;
  const history = [message(0),message(1),message(2),message(3)].map((row,i)=>({...row,wireSeq:i*10+1}));
  const renderFork = (items,inheritedSeq) => {
    forkEnv.applySnapshot({...forkEnv.snap,phase:'live',selectedSessionId:'fork',running:false,
      trajectory:items,inheritedSeq,pending:[],sessions:[],settings:[],plugins:[],models:[],archivedSessionIds:[]});
    return Array.from(forkEnv.conversationEntries(),e=>e.inheritedEnd ? e.role+'*' : e.role);
  };
  assert.deepEqual(renderFork(history,undefined), ['user','assistant','user','assistant']);
  assert.deepEqual(renderFork(history,20), ['user','assistant*','user','assistant']);
  assert.deepEqual(renderFork(history,33), ['user','assistant','user','assistant*']);
  assert.deepEqual(renderFork(history,undefined), ['user','assistant','user','assistant']);
  assert.deepEqual(renderFork(history.slice(2),20), ['user','assistant']);
  assert.deepEqual(renderFork(history,20), ['user','assistant*','user','assistant']);
  assert.deepEqual(renderFork([history[0],history[1],history[3]],20), ['user','assistant*','assistant']);
  const trigger = { ...message(6), wireSeq: 26, internal: true, body: '<goal_round>private instructions' };
  const goalRows = [message(0),message(1),trigger,message(7)];
  function triggerRows(goalTriggers) {
    forkEnv.applySnapshot({...forkEnv.snap,trajectory:goalRows,goalTriggers,inheritedSeq:undefined});
    return Array.from(forkEnv.conversationEntries(),e=>e.role==='goalTrigger'?e.role+e.body:e.role);
  }
  assert.deepEqual(triggerRows(undefined),['user','assistant']);
  assert.deepEqual(triggerRows(new Map([[26,1]])),['user','assistant','goalTrigger1','assistant']);
  assert.deepEqual(triggerRows(new Map([[26,2]])),['user','assistant','goalTrigger2','assistant']);
  const priorRound = forkEnv.conversationEntries().find(e=>e.role==='goalTrigger');
  goalRows[2] = {...trigger};
  forkEnv.applySnapshot({...forkEnv.snap,trajectory:goalRows.slice(),goalTriggers:new Map([[26,2]])});
  const rebound = forkEnv.conversationEntries().find(e=>e.role==='goalTrigger');
  assert.notEqual(rebound, priorRound,'a refreshed trigger must not retain the previous item callback');
  assert.equal(rebound.item,goalRows[2]);
  assert.deepEqual(triggerRows(new Map([[27,2]])),['user','assistant']);
  const turn = replayPlan(goalOrder);
  assert.deepEqual(Array.from(turn.parts,p=>p.item.toolName || p.kind),
    ['get_goal','exit_plan_mode','update_goal','text']);
  assert.deepEqual(Array.from(planEnv.turnPlans(turn),p=>p.callId),['call2']);
  planEnv.showCodeWork = true;
  planEnv.chatViewMode = 'compact';
  planEnv.chatDeferFold = false;
  assert.equal(planEnv.turnIsFolded(turn),true);
  planEnv.toggleTurnSteps(turn.id);
  assert.equal(planEnv.turnIsFolded(turn),false);
  planEnv.showCodeWork=false;
  assert.equal(planEnv.turnIsFolded(turn),true);
  const changedPlan = replayPlan(goalOrder.map(p=>p===firstPlan?{...p,submittedPlanMarkdown:'# Plan\nRevised'}:p));
  assert.notEqual(changedPlan.key,turn.key,'late plan markdown must invalidate only its own row');
  const another = {...firstPlan,id:'6',callId:'call6'};
  assert.deepEqual(Array.from(planEnv.turnPlans({...turn,plans:[firstPlan,another,firstPlan]}),p=>p.callId),
    ['call2','call6'],'one document per call, ordered by first appearance');
  const anchored = {...firstPlan,artifactTurn:1};
  const marker = {...message(4),kind:'goal',title:'Done',body:''};
  const final = {...message(5),artifactTurn:1};
  replayPlan([message(0),anchored,marker,final]);
  const split = planEnv.conversationEntries();
  assert.equal(split[1].tools[0].id,anchored.id);
  assert.equal(planEnv.turnPlans(split[1]).length,0);
  assert.equal(planEnv.turnPlans(split.at(-1))[0].callId,'call2');
  replayPlan([message(0),anchored,marker,{...final,artifactTurn:2}]);
  const otherTurn = planEnv.conversationEntries();
  assert.equal(planEnv.turnPlans(otherTurn[1]).length,1);
  assert.equal(planEnv.turnPlans(otherTurn.at(-1)).length,0);
  replayPlan([message(0),anchored,marker,{...another,artifactTurn:1},final]);
  assert.deepEqual(Array.from(planEnv.turnPlans(planEnv.conversationEntries().at(-1)),p=>p.callId),
    ['call2','call6'],'document versions follow first appearance across a goal marker');
  const retried = fixture(shell,data);
  const retry = {...message(2),id:'ev-2',internal:true,speaker:'system',body:'',
    modelRetry:{chain:'chainA',step:1,turn:1,attempt:1,maximum:2,seq:2,cause:'rate',delay:1400}};
  const started = {...retry,id:'ev-3',modelRetry:{...retry.modelRetry,seq:3,started:true}};
  const first = message(0);
  const projectRetry = (patch) => {
    retried.state.applySnapshot({...retried.state.snap,phase:'live',connected:true,selectedSessionId:'S',
      running:true,pending:[],sessions:[],settings:[],plugins:[],models:[],archivedSessionIds:[],...patch});
    return retried.state.conversationEntries();
  };
  const scheduled = projectRetry({trajectory:[first,retry],activeRetrySeq:2,retryDeadline:7800});
  assert.equal(scheduled[1].retryStage,'waiting');
  assert.equal(scheduled[1].retryDue,7800);
  const mismatch = {...started,modelRetry:{...started.modelRetry,step:2}};
  const untouched = projectRetry({trajectory:[first,retry,mismatch]});
  assert.equal(untouched[1],scheduled[1]);
  const running = projectRetry({trajectory:[first,retry,started]});
  assert.equal(running[0],scheduled[0]);
  assert.notEqual(running[1].key,scheduled[1].key);
  assert.equal(running[1].retryStage,'running');
  assert.equal(running[1].retryDue,0);
  const completed = projectRetry({activeRetrySeq:0});
  assert.equal(completed[1].retryStage,'started');
  const again = {...retry,id:'ev-4',modelRetry:{...retry.modelRetry,seq:4,attempt:2}};
  const twice = projectRetry({trajectory:[first,retry,started,again],activeRetrySeq:4,retryDeadline:8800});
  assert.equal(twice.length,2,'same producer retry id stays on one row');
  assert.equal(twice[1].item.modelRetry.attempt,2);
  assert.equal(twice[1].retryDue,8800);
  assert.equal(projectRetry({activeRetrySeq:0,running:false})[1].retryStage,'cancelled');
  const interrupted = fixture(shell, data);
  const stopped = {...message(2),internal:true,stoppedByUser:true,speaker:'system',body:''};
  interrupted.state.applySnapshot({ ...interrupted.state.snap, phase:'live',selectedSessionId:'S',running:false,
    trajectory:[message(0),message(1),stopped,message(4)],pending:[],sessions:[],settings:[],plugins:[],models:[],archivedSessionIds:[] });
  assert.deepEqual(Array.from(interrupted.state.conversationEntries(), r=>r.role), ['user','assistant','stopped','user']);
  assert.equal(interrupted.state.conversationEntries()[1].body, message(1).body, '主动中断保留已落盘的部分正文');
  interrupted.state.applySnapshot({ ...interrupted.state.snap, trajectory:[message(0),{...stopped,stoppedByUser:false,turnFailure:'quota'}] });
  assert.deepEqual(Array.from(interrupted.state.conversationEntries(), r=>r.role), ['user','failure']);
  const run = { ...stopped, id:'ev-command-a', stoppedByUser:false, commandName:'goal', goalInput:'/goal' };
  const showCommand = row => {
    interrupted.state.applySnapshot({...interrupted.state.snap,trajectory:[message(0),message(1),row,message(4)]});
    return interrupted.state.conversationEntries();
  };
  const clear = {...run,wireSeq:59,goalInput:'/goal clear',commandState:'success',commandResult:'Goal cleared.'};
  const changed = {...message(3),id:'ev-60',wireSeq:60,kind:'goal',goalOperation:'clear',internal:false};
  const clearGoalRows = (command, event, inheritedSeq=-1) => {
    interrupted.state.applySnapshot({...interrupted.state.snap,inheritedSeq,trajectory:[message(0),command,event]});
    return Array.from(interrupted.state.conversationEntries(),row=>row.role);
  };
  assert.deepEqual(clearGoalRows(clear,changed),['user','command'],'同一清除操作只显示一次');
  for (const row of [{...clear,commandState:'error'},{...clear,commandResult:'No goal to clear.'},
    {...clear,wireSeq:57},{...clear,goalInput:'/goal'},{...clear,wireSeq:undefined}]) {
    assert.deepEqual(clearGoalRows(row,changed),['user','command','item']);
  }
  assert.deepEqual(clearGoalRows(clear,{...changed,goalOperation:'pause'}),['user','command','item']);
  assert.deepEqual(clearGoalRows(clear,changed,59),['user','command','item']);
  interrupted.state.applySnapshot({...interrupted.state.snap,inheritedSeq:-1,trajectory:[message(0),changed]});
  assert.deepEqual(Array.from(interrupted.state.conversationEntries(),row=>row.role),['user','item']);
  const startedCommand = showCommand(run);
  assert.deepEqual(Array.from(startedCommand,r=>r.role),['user','assistant','command','user']);
  const doneCommand = showCommand({...run,commandState:'success',commandResult:'Goal\nStatus: paused'});
  assert.notEqual(doneCommand[2],startedCommand[2]);
  assert.equal(doneCommand[2].item.commandResult,'Goal\nStatus: paused');
  assert.equal(doneCommand[1].body,message(1).body);
  assert.equal(showCommand({...run,commandName:'compact',commandState:'success'}).length,3);
  assert.equal(showCommand({...run,commandName:'compact',commandState:'error'})[2].item.commandState,'error');
  assert.equal(showCommand({...run,commandName:undefined,commandResult:'orphan'}).length,3);
  const limited = { ...stopped, id: 'ev-31', stoppedByUser: false, outputLimited: true };
  for (const partial of [[],[message(1)]]) {
    interrupted.state.applySnapshot({...interrupted.state.snap,trajectory:[message(0),...partial,limited,message(4)]});
    const rows = interrupted.state.conversationEntries();
    assert.deepEqual(Array.from(rows,r=>r.role),partial.length ? ['user','assistant','limit','user'] : ['user','limit','user']);
    if (partial.length) assert.equal(rows[1].body,message(1).body);
  }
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

function verifySessionImageAttachments(shell, helperSource) {
  const { state, rows, tick, events } = fixture(shell, models, helperSource);
  const apply = trajectory => {
    state.applySnapshot({ phase: 'live', selectedSessionId: 'img', running: false,
      trajectory, pending: [], sessions: [], settings: [], plugins: [], models: [], archivedSessionIds: [] });
    tick();
    return events.splice(0);
  };
  const imgA = { kind: 'image', name: 'a.png', bytes: 12, mediaType: 'image/png', previewable: true };
  const localDocs = new WeakSet();
  state.hub = { hasLocalDocument: file => localDocs.has(file) };
  const txtA = { kind: 'file', name: 'a.txt', bytes: 5, mediaType: 'text/plain' };
  const toolImgA = { kind: 'image', name: 'b.png', bytes: 8, mediaType: 'image/png', previewable: true };
  const user = { ...message(0), body: '', userText: '', userAttachments: [imgA, txtA] };
  const tool = { ...message(1), kind: 'tool', body: '', toolName: 'read_image', toolState: 'success',
    toolArgs: 'b.png', toolOutput: '[image]', callId: 'c1', toolImages: [toolImgA] };
  assert.deepEqual(apply([user, tool]), ['reload']);
  assert.equal(rows.totalCount(), 2);
  const userRow = rows.getData(0);
  const toolRow = rows.getData(1);
  assert.equal(userRow.entry.item.userAttachments[0], imgA);
  assert.equal(toolRow.entry.parts[0].item.toolImages[0], toolImgA);

  // 纯文本与不可预览附件即使重建对象、同名同尺寸也继续复用旧行。
  const plainClone = [
    { ...user, userAttachments: [imgA, { ...txtA }] },
    { ...tool, toolImages: [toolImgA] }
  ];
  assert.deepEqual(apply(plainClone), [], '文本附件重投影复用行');
  assert.equal(rows.getData(0), userRow);
  assert.equal(rows.getData(1), toolRow);
  const held = toolRow.entry.parts[0].item;
  assert.equal(state.reusedToolItems?.get(held) ?? held, plainClone[1],
    '工具行复用时，旧点击闭包必须能取得本轮快照的实际对象');
  const third = { ...plainClone[1] };
  assert.deepEqual(apply([user, third]), []);
  assert.equal(state.reusedToolItems?.get(held), third, '连续重投影不能停在中间一版');

  // 可预览用户图片换新对象（同名同尺寸）必须重建行，避免 loadSessionImage 持有过期引用。
  const imgB = { ...imgA };
  const freshUser = { ...user, userAttachments: [imgB, { ...txtA }] };
  assert.deepEqual(apply([freshUser, { ...tool, toolImages: [toolImgA] }]), ['change:0'], '用户图片引用更换必须重建行');
  const freshUserRow = rows.getData(0);
  assert.equal(freshUserRow.entry.item.userAttachments[0], imgB);
  assert.notEqual(freshUserRow.key, userRow.key);
  assert.equal(rows.getData(1), toolRow);
  assert.deepEqual(apply([freshUser, { ...tool, toolImages: [toolImgA] }]), [], '同一用户图片引用继续复用');

  // 可预览工具图片换新对象同样必须重建行。
  const toolImgB = { ...toolImgA };
  assert.deepEqual(apply([freshUser, { ...tool, toolImages: [toolImgB] }]), ['change:1'], '工具图片引用更换必须重建行');
  const freshToolRow = rows.getData(1);
  assert.equal(freshToolRow.entry.parts[0].item.toolImages[0], toolImgB);
  assert.notEqual(freshToolRow.key, toolRow.key);
  assert.equal(rows.getData(0), freshUserRow);
  assert.deepEqual(apply([freshUser, { ...tool, toolImages: [toolImgB] }]), [], '同一工具图片引用继续复用');

  // 旧无预览新有预览与反向都必须重建，不能因字段相同误复用。
  const plainImg = { kind: 'image', name: 'a.png', bytes: 12, mediaType: 'image/png' };
  const plainToolImg = { kind: 'image', name: 'b.png', bytes: 8, mediaType: 'image/png' };
  const plainUser = { ...user, userAttachments: [plainImg, { ...txtA }] };
  assert.deepEqual(apply([plainUser, { ...tool, toolImages: [toolImgB] }]), ['change:0'], '旧有预览新无预览必须重建行');
  const plainUserRow = rows.getData(0);
  assert.equal(plainUserRow.entry.item.userAttachments[0], plainImg);
  assert.deepEqual(apply([freshUser, { ...tool, toolImages: [toolImgB] }]), ['change:0'], '旧无预览新有预览必须重建行');
  assert.equal(rows.getData(0).entry.item.userAttachments[0], imgB);
  assert.deepEqual(apply([plainUser, { ...tool, toolImages: [plainToolImg] }]), ['reload'], '用户与工具反向切换均重建行');
  assert.equal(rows.getData(1).entry.parts[0].item.toolImages[0], plainToolImg);
  assert.equal(state.reusedToolItems?.get(held), undefined, '换图重建行不能继续重定向旧点击');
  assert.deepEqual(apply([plainUser, { ...tool, toolImages: [toolImgB] }]), ['change:1'], '工具旧无预览新有预览必须重建行');
  assert.equal(rows.getData(1).entry.parts[0].item.toolImages[0], toolImgB);
  const finalToolRow = rows.getData(1);
  assert.deepEqual(apply([plainUser, { ...tool, toolImages: [toolImgB] }]), [], '不可预览用户附件与相同工具图片继续复用');
  assert.equal(rows.getData(1), finalToolRow);
  const plainRenamed = { ...plainUser, userAttachments: [{ ...plainImg }, { ...txtA, name: 'c.txt' }] };
  const plainRow = rows.getData(0);
  assert.deepEqual(apply([plainRenamed, { ...tool, toolImages: [toolImgB] }]), ['change:0'], '不可预览附件字段变化仍更新行');
  assert.notEqual(rows.getData(0).key, plainRow.key);
  assert.equal(rows.getData(1), finalToolRow);

  // Host replay after stop replaces attachment objects, even when all visible fields match.
  const docA = { ...txtA };
  const docB = { ...txtA };
  localDocs.add(docA);
  localDocs.add(docB);
  const withDoc = file => [{ ...plainRenamed, userAttachments: [plainImg, file] }, finalToolRow.entry.parts[0].item];
  apply(withDoc(txtA));
  assert.deepEqual(apply(withDoc(docA)), ['change:0'], 'newly previewable document must rebind');
  assert.deepEqual(apply(withDoc(docA)), [], 'same document still reuses the row');
  assert.deepEqual(apply(withDoc(docB)), ['change:0'], 'document replay must refresh the tap target');
  assert.equal(rows.getData(0).entry.item.userAttachments[1], docB);
  assert.deepEqual(apply(withDoc(txtA)), ['change:0'], 'removed preview must lose its tap target');

  // 纯图助手回复：正文为空时仍须保留成卡，并按 assistantImages 引用身份复用/重建行。
  const assistantImgA = { kind: 'image', name: 'reply-a.png', bytes: 20, mediaType: 'image/png', previewable: true };
  const pureImage = { ...message(11), speaker: 'assistant', body: '', reasoning: '', assistantImages: [assistantImgA] };
  assert.deepEqual(apply([pureImage]), ['reload'], '纯图助手回复不得被内容过滤丢弃');
  assert.equal(rows.totalCount(), 1);
  const pureImageRow = rows.getData(0);
  assert.equal(pureImageRow.entry.role, 'assistant');
  assert.equal(pureImageRow.entry.item.assistantImages[0], assistantImgA);
  assert.deepEqual(apply([{ ...pureImage }]), [], '纯图回复相同图片引用复用行');
  assert.equal(rows.getData(0), pureImageRow);
  const assistantImgB = { ...assistantImgA };
  const freshPureImage = { ...pureImage, assistantImages: [assistantImgB] };
  assert.deepEqual(apply([freshPureImage]), ['change:0'], '纯图回复图片引用更换必须重建行');
  assert.equal(rows.getData(0).entry.item.assistantImages[0], assistantImgB);
  assert.notEqual(rows.getData(0).key, pureImageRow.key);

  // 同一助手回合的后续正文消息携带 assistantImages：片段比较也必须按引用失效旧行。
  const turnTool = { ...message(21), kind: 'tool', body: '', toolName: 'read_image', toolState: 'success',
    toolArgs: 'c', toolOutput: '[image]', callId: 'c3' };
  const replyImgA = { kind: 'image', name: 'reply-b.png', bytes: 24, mediaType: 'image/png', previewable: true };
  const reply = { ...message(23), speaker: 'assistant', body: '看图', reasoning: '', assistantImages: [replyImgA] };
  assert.deepEqual(apply([turnTool, reply]), ['change:0'], '工具与带图正文合并为同一助手卡');
  assert.equal(rows.totalCount(), 1);
  assert.equal(rows.getData(0).entry.parts[1].item.assistantImages[0], replyImgA);
  assert.deepEqual(apply([{ ...turnTool }, { ...reply }]), [], '带图正文相同引用继续复用');
  const replyImgB = { ...replyImgA };
  assert.deepEqual(apply([{ ...turnTool }, { ...reply, assistantImages: [replyImgB] }]), ['change:0'],
    '回合内助手图片引用更换必须重建行');
  assert.equal(rows.getData(0).entry.parts[1].item.assistantImages[0], replyImgB);

  // 仅有不可预览助手图片时不会生成片段，条目级比较仍须按字段失效旧行。
  const bareImgA = { kind: 'image', name: 'bare-a.png', bytes: 16, mediaType: 'image/png' };
  const bare = { ...message(25), speaker: 'assistant', body: '', reasoning: '', assistantImages: [bareImgA] };
  assert.deepEqual(apply([bare]), ['change:0'], '不可预览助手图片仍须成卡');
  assert.equal(rows.getData(0).entry.parts.length, 0);
  assert.equal(rows.getData(0).entry.item.assistantImages[0], bareImgA);
  const bareRow = rows.getData(0);
  assert.deepEqual(apply([{ ...bare, assistantImages: [{ ...bareImgA }] }]), [], '不可预览助手图片字段相同复用行');
  assert.equal(rows.getData(0), bareRow);
  assert.deepEqual(apply([{ ...bare, assistantImages: [{ ...bareImgA, name: 'bare-b.png' }] }]), ['change:0'],
    '不可预览助手图片字段变化必须重建行');
  assert.notEqual(rows.getData(0).key, bareRow.key);
  assert.equal(rows.getData(0).entry.item.assistantImages[0].name, 'bare-b.png');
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

function verifyTodoPairing(shell, todoSource = todoHistorySource) {
  assert.match(shell, /import \{ pairedTodoCall, todoHistory \} from '\.\/MobileTodoHistory';/);
  assert.match(shell, /import \{ MobileTodoHistoryCard \} from '\.\/MobileTodoHistoryCard';/);
  const { state, tick } = fixture(shell, models, helpers, todoSource);
  const todos = [{ content: '甲', status: 'completed' }, { content: '乙', status: 'pending' }];
  const toolItem = (value, extra = {}) => ({ ...message(2), kind: 'tool', body: '',
    toolName: 'todo_write', toolState: 'success', callId: 'todo-1',
    toolArgs: typeof value === 'string' ? value : JSON.stringify({ todos: value }),
    toolCallTurn: 2, toolSuccessTurn: 2, ...extra });
  const jobItem = (snapshot, id = 3) => ({ ...message(id), kind: 'job', body: '', todoSnapshot: snapshot });
  const apply = trajectory => {
    state.applySnapshot({ phase: 'live', selectedSessionId: 'T', running: false,
      trajectory, pending: [], sessions: [], settings: [], plugins: [], models: [], archivedSessionIds: [] });
    tick();
    return state.conversationEntries();
  };
  const todoTools = entries => entries.flatMap(entry => (entry.tools ?? []).filter(tool => tool.toolName === 'todo_write'));
  const user = message(0);
  const reply = { ...message(4), body: '完成' };

  // 全文逐条一致（含顺序）才视为同一次更新的重复投影，只保留持久 JOB 行。
  const paired = apply([user, toolItem(todos), jobItem(todos), reply]);
  assert.equal(todoTools(paired).length, 0, '严格配对的成功 todo_write 工具行应去除');
  assert.equal(paired.some(entry => entry.role === 'item' && entry.item.kind === 'job'), true, '保留持久待办 JOB 行');
  const onlyJob = apply([user, toolItem(todos), jobItem(todos)]);
  assert.deepEqual(Array.from(onlyJob, entry => entry.role), ['user', 'item'], '配对后不得留下空助手卡');

  // 任何不严格等价都保留原工具行；同长度不同内容用于防止按长度缓存误判。
  const sameLength = [{ content: '甲', status: 'completed' }, { content: '丙', status: 'pending' }];
  const extra = [...todos, { content: '丁', status: 'pending' }];
  for (const [name, trajectory] of [
    ['内容不同但参数等长', [user, toolItem(sameLength), jobItem(todos), reply]],
    ['状态不同', [user, toolItem(todos),
      jobItem([{ content: '甲', status: 'completed' }, { content: '乙', status: 'completed' }]), reply]],
    ['顺序不同', [user, toolItem([...todos].reverse()), jobItem(todos), reply]],
    ['条目数量不同', [user, toolItem(todos), jobItem(extra), reply]],
    ['非法 JSON 参数', [user, toolItem('{"todos":[{"content":"甲","status":"completed"}'), jobItem(todos), reply]],
    ['重复条目参数', [user, toolItem([todos[0], todos[0]]), jobItem(todos), reply]],
    ['工具失败', [user, toolItem(todos, { toolState: 'failed' }), jobItem(todos), reply]],
    ['嵌套差异工具', [user, toolItem(todos, { toolDiffStatus: 'nested' }), jobItem(todos), reply]],
    ['轮次不一致', [user, toolItem(todos, { toolCallTurn: 1, toolSuccessTurn: 2 }), jobItem(todos), reply]],
    ['缺少轮次', [user, toolItem(todos, { toolCallTurn: undefined, toolSuccessTurn: undefined }), jobItem(todos), reply]],
    ['缺少调用号', [user, toolItem(todos, { callId: '' }), jobItem(todos), reply]],
    ['后项缺少快照', [user, toolItem(todos), jobItem(undefined), reply]],
    ['中间夹入助手消息', [user, toolItem(todos), { ...message(3), body: '夹层' }, jobItem(todos, 5), reply]],
    ['后项不是持久清单', [user, toolItem(todos), toolItem(todos, { id: 'todo-2', callId: 'todo-2' }), reply]]
  ]) {
    const entries = apply(trajectory);
    const expected = name === '后项不是持久清单' ? 2 : 1;
    assert.equal(todoTools(entries).length, expected, '非严格配对必须保留待办工具行：' + name);
  }
  const other = apply([user, { ...toolItem(todos), id: 'read-1', callId: 'read-1', toolName: 'read' }, jobItem(todos), reply]);
  assert.equal(other.flatMap(entry => entry.tools ?? []).filter(tool => tool.toolName === 'read').length, 1,
    '其他工具行不得被待办配对逻辑去除');
}

function verifyDeliverables(shell, helperSource, component = deliverables) {
  assert.match(shell, /import \{ MobileDeliverables \} from '\.\/MobileDeliverables';/);
  assert.match(component, /onToggle: \(expanding: boolean\) => void = \(_expanding: boolean\): void => \{\};/,
    '交付物卡片提供切换前通知回调');
  const toggleMethod = block(component, '  private toggleExpanded(): void {', '\n  }');
  assert.match(toggleMethod, /this\.onToggle\(next\);\s*this\.expanded = next;/,
    '点按切换前先通知父组件再切换展开状态');
  const toggleVm = runInNewContext(stripTypeScriptTypes('new class {\n' + toggleMethod + '\n}'), { COLLAPSED_LIMIT: 3 });
  const toggleCalls = [];
  Object.assign(toggleVm, {
    files: [{}, {}, {}, {}], expanded: false,
    onToggle(expanding) { toggleCalls.push([expanding, this.expanded]); }
  });
  toggleVm.toggleExpanded();
  assert.deepEqual(toggleCalls, [[true, false]], '展开前回调收到目标状态且尚未写状态');
  assert.equal(toggleVm.expanded, true);
  toggleVm.toggleExpanded();
  assert.deepEqual(toggleCalls[1], [false, true], '收起前回调收到目标状态且尚未写状态');
  assert.equal(toggleVm.expanded, false);
  toggleVm.files = [{}, {}, {}];
  toggleVm.toggleExpanded();
  assert.equal(toggleCalls.length, 2, '不超过三件时不触发切换回调');
  const card = block(shell, '  AssistantTurnCard(entry: ConversationEntry) {', '\n  }');
  assert.ok(card.includes('this.ConversationDeliverables(entry)'), '助手回合尾部显示交付物');
  const bodyAt = card.indexOf('if (this.turnIsFolded(entry))');
  assert.ok(bodyAt >= 0 && card.indexOf('this.ConversationDeliverables(entry)') > bodyAt,
    '交付物位于正文之后且保留交付物后的助手文字');
  const steps = block(shell, '  WorkSteps(entry: ConversationEntry) {', '\n  }');
  assert.ok(!steps.includes('MobileDeliverables') && !steps.includes('ConversationDeliverables'),
    '折叠工作步骤内不得重复渲染交付物摘要');
  const builder = block(shell, '  ConversationDeliverables(entry: ConversationEntry) {', '\n  }');
  assert.match(builder, /MobileDeliverables\(\{[\s\S]*?files: entry\.deliverables[\s\S]*?canLocate: this\.deliverableCanLocateAction\(\)[\s\S]*?onLocate: this\.deliverableLocateAction\(entry\)[\s\S]*?onToggle: this\.deliverableToggleAction\(entry\)/);
  assert.ok(!/status|exists|missing|saved/.test(builder), '不伪造文件状态');
  const row = block(shell, '  ConversationEntryRow(entry: ConversationEntry) {', '\n  }');
  assert.match(row, /entry\.role === 'item'\) \{[\s\S]*?entry\.deliverables\.length > 0[\s\S]*?this\.ConversationDeliverables\(entry\)[\s\S]*?this\.InlineToolRow\(entry\.item\)/,
    '独立交付事件显示原生卡片，旧单文件记录保留原工具行');
  const locate = block(shell, '  private deliverableLocateAction(', '\n  }');
  assert.ok(locate.includes('workspaceFile(path, workspace, 0)') && locate.includes('this.openFilesSheet(link)'),
    '交付路径按字面校验后定位');
  assert.ok(!/openFile\(|workspaceOriginal|filePreview|hub\./.test(locate), '点击定位不自动读取文件');

  const { state, rows, events, tick } = fixture(shell, models, helperSource);
  const sessions = [{ id: 'A', cwd: '/ws' }, { id: 'B', cwd: '/ws2' }];
  const apply = (trajectory, selectedSessionId = 'A') => {
    state.applySnapshot({ phase: 'live', selectedSessionId, trajectory, pending: [], running: false,
      sessions, settings: [], plugins: [], models: [], archivedSessionIds: [] });
    tick();
    return events.splice(0);
  };
  const user = message(0);
  const before = { ...message(1), body: '前文', reasoning: '思考', at: 8, model: 'M1' };
  const present = { ...message(2), kind: 'tool', body: '', toolName: 'present', toolState: 'success',
    callId: 'pres-1', toolArgs: '{"files":["/ws/report.md"]}', toolOutput: 'presented' };
  const failedPresent = { ...message(3), kind: 'tool', body: '', toolName: 'present', toolState: 'failed',
    callId: 'pres-2', toolArgs: '{"files":["/ws/bad.md"]}', toolOutput: 'cannot present' };
  const deliver1 = { ...message(4), kind: 'deliverable', body: '', presentedTurn: 3, presentedDocuments: [
    { path: '/ws/report.md', description: '报告' },
    { path: '/ws/data.csv', description: '表格' }
  ] };
  const after = { ...message(5), body: '交付后说明', at: 9 };
  const deliver2 = { ...message(60), kind: 'deliverable', body: '', presentedTurn: 3, presentedDocuments: [
    { path: '/ws/report.md', description: '报告 v2' },
    { path: '', description: '忽略空路径' }
  ] };
  const trajectory = [user, before, present, failedPresent, deliver1, after, deliver2];
  assert.deepEqual(apply(trajectory), ['reload']);
  assert.equal(rows.totalCount(), 2, '同轮交付事件收拢进助手回合，不拆出独立行');
  let entry = rows.getData(1).entry;
  assert.equal(entry.role, 'assistant');
  assert.equal(entry.body, '前文\n\n交付后说明', '保留交付物后的助手正文');
  assert.equal(entry.reasoning, '思考');
  assert.equal(state.finalReply(entry), '交付后说明', '折叠最终回复不得丢掉交付物后的文字');
  assert.deepEqual(Array.from(entry.parts, part => part.kind), ['text', 'tool', 'tool', 'text']);
  assert.equal(entry.tools.length, 2, '普通工具行与已完成的 present 工具只保留原始工具记录');
  assert.equal(entry.tools[0], present);
  assert.equal(entry.tools[1], failedPresent);
  assert.equal(entry.tools[1].toolState, 'failed', '失败 present 工具与原始输出保留');
  assert.equal(entry.tools[1].toolOutput, 'cannot present');
  assert.equal(entry.tools[0].toolArgs, '{"files":["/ws/report.md"]}');
  assert.equal(entry.presentedTurn, 3);
  assert.deepEqual(Array.from(entry.deliverables, doc => ({ path: doc.path, description: doc.description })), [
    { path: '/ws/report.md', description: '报告 v2' },
    { path: '/ws/data.csv', description: '表格' }
  ], '同轮按路径去重并保留最后声明及首次顺序');
  assert.ok(!entry.body.includes('report.md') && !entry.body.includes('cannot present'),
    '工具摘要不得混入正文或重复生成交付物摘要');
  assert.equal(entry.deliverables.some(doc => doc.path === '/ws/bad.md'), false, '失败 present 不伪造交付物');

  const cloned = trajectory.map(item => ({ ...item,
    presentedDocuments: item.presentedDocuments?.map(doc => ({ ...doc })) }));
  assert.deepEqual(apply(cloned), [], '等价交付物重投影复用行缓存');
  assert.equal(rows.getData(1), rows.getData(1));
  const cachedRow = rows.getData(1);
  const changed = trajectory.map(item => item === deliver2
    ? { ...item, presentedDocuments: [{ path: '/ws/report.md', description: '报告 v3' }] } : item);
  assert.deepEqual(apply(changed), ['change:1']);
  assert.notEqual(rows.getData(1).key, cachedRow.key, '交付物描述变化必须更新行键');
  assert.equal(rows.getData(1).entry.deliverables[0].description, '报告 v3');
  const retitled = trajectory.map(item => item === deliver2 ? { ...item, presentedTurn: 4 } : item);
  assert.deepEqual(apply(retitled), ['change:1']);
  assert.equal(rows.getData(1).entry.presentedTurn, 4);
  assert.deepEqual(apply([user, before, present, failedPresent, after]), ['change:1']);
  assert.equal(rows.getData(1).entry.deliverables.length, 0, '移除交付事件后清空交付物');
  assert.equal(rows.getData(1).entry.presentedTurn, -1);

  // 独立交付事件（无助手正文）也显示，旧单文件记录仍走原工具行。
  assert.deepEqual(apply([user, deliver1]), ['change:1']);
  assert.equal(rows.totalCount(), 2);
  entry = rows.getData(1).entry;
  assert.equal(entry.deliverables.length, 2, '独立交付事件保留全部文件');
  const legacy = { ...message(7), kind: 'deliverable', body: '', fileName: '/ws/old.txt', title: '旧交付' };
  assert.deepEqual(apply([user, legacy]), ['change:1']);
  assert.equal(rows.getData(1).entry.role, 'item');
  assert.equal(rows.getData(1).entry.item, legacy);
  assert.equal(rows.getData(1).entry.deliverables.length, 0);

  // 同轮问答回执与交付物之后的助手文字都保留在同一回合。
  const reply = [{ id: 'q1', header: '方式', question: '继续吗', values: ['继续'] }];
  const ask = { ...message(6), kind: 'tool', body: '', toolName: 'ask_user_question',
    toolArgs: '{"questions":[{"id":"q1","question":"继续吗"}]}', toolState: 'success', callId: 'ask-1',
    toolOutput: '{"answers":[{"id":"q1","selected":["继续"]}]}', questionReply: reply };
  assert.deepEqual(apply([user, before, ask, deliver1, after]), ['change:1']);
  entry = rows.getData(1).entry;
  assert.deepEqual(Array.from(entry.parts, part => part.kind), ['question', 'text', 'text'],
    '同轮计划问答回执、交付物与后续正文顺序保留');
  assert.equal(entry.deliverables.length, 2);
  assert.equal(entry.body, '前文\n\n交付后说明');

  // 切换会话/主机或工作区后，旧交付物回调不得定位到新上下文。
  assert.deepEqual(apply(trajectory), ['change:1']);
  entry = rows.getData(1).entry;
  const rowKeyA = rows.getData(1).key;
  assert.deepEqual(apply(trajectory, 'B'), ['reload']);
  assert.notEqual(rows.getData(1).key, rowKeyA, '切换会话重放不串用旧行');
  assert.deepEqual(apply(trajectory), ['reload']);
  entry = rows.getData(1).entry;
  assert.equal(entry.deliverables.length, 2);
  const opened = [];
  Object.assign(state, { active: true, detailOpen: true, connectBusy: false, composerKey: 'H:A',
    connectGeneration: 2, activeHostId: 'H', composerHost: 'H', composerSession: 'A', sheet: '',
    messageWorkspace: '/ws', openFilesSheet(link) { opened.push(link); } });
  state.hub.snapshot = () => state.snap;
  const canLocate = state.deliverableCanLocateAction();
  assert.equal(canLocate('/ws/report.md'), true, '本工作区交付物可定位');
  assert.equal(canLocate('https://evil.example/report.md'), false, 'URL 不可定位');
  assert.equal(canLocate('file:///ws/report.md'), false, 'file URI 不可定位');
  assert.equal(canLocate('/other/report.md'), false, '工作区外绝对路径不可定位');
  assert.equal(canLocate('/ws/../etc/passwd'), false, '上跳路径不可定位');
  assert.equal(canLocate('//host/share/report.md'), false, 'UNC 不可定位');
  const onLocate = state.deliverableLocateAction(entry);
  onLocate('/ws/report.md');
  assert.equal(opened.length, 1, '点击仅定位到既有文件浮层');
  assert.equal(opened[0].path, 'report.md');
  assert.equal(opened[0].line, 0);
  opened.length = 0;
  onLocate('https://evil.example/report.md');
  onLocate('/other/report.md');
  onLocate('/ws/other.md');
  onLocate('report.md');
  assert.deepEqual(opened, [], 'URL、工作区外及未声明文件不得打开');
  state.composerKey = 'H:B';
  state.composerSession = 'B';
  state.snap = { ...state.snap, selectedSessionId: 'B' };
  assert.equal(canLocate('/ws/report.md'), false, '旧会话回调失效');
  onLocate('/ws/report.md');
  Object.assign(state, { composerKey: 'H:A', composerSession: 'A', snap: { ...state.snap, selectedSessionId: 'A' },
    connectGeneration: 3 });
  assert.equal(canLocate('/ws/report.md'), false, '旧连接代回调失效');
  onLocate('/ws/report.md');
  Object.assign(state, { connectGeneration: 2, activeHostId: 'H2' });
  assert.equal(canLocate('/ws/report.md'), false, '旧主机回调失效');
  onLocate('/ws/report.md');
  Object.assign(state, { activeHostId: 'H', messageWorkspace: '/ws2' });
  assert.equal(canLocate('/ws/report.md'), false, '工作区变化后旧回调失效');
  onLocate('/ws/report.md');
  assert.deepEqual(opened, [], '旧会话、旧主机、旧连接与旧工作区回调不得定位');
  state.messageWorkspace = '/ws';
  state.active = false;
  onLocate('/ws/report.md');
  assert.deepEqual(opened, [], '失活页面回调不得定位');

  // 原始记录中的 URL/越界路径仍保留展示记录，但不可定位。
  const unsafe = { ...deliver1, id: 'unsafe', presentedDocuments: [
    { path: 'https://evil.example/x', description: '外链' },
    { path: '/etc/passwd', description: '越界' }
  ] };
  assert.deepEqual(apply([user, unsafe]), ['change:1']);
  entry = rows.getData(1).entry;
  assert.equal(entry.deliverables.length, 2, '保留原始交付记录');
  const unsafeCanLocate = state.deliverableCanLocateAction();
  state.active = true;
  assert.equal(unsafeCanLocate('https://evil.example/x'), false);
  assert.equal(unsafeCanLocate('/etc/passwd'), false);
  const unsafeLocate = state.deliverableLocateAction(entry);
  unsafeLocate('https://evil.example/x');
  unsafeLocate('/etc/passwd');
  assert.deepEqual(opened, [], '原始外链/越界记录不可定位');
  assert.equal(opened.length, 0, '定位不触发任何自动读取');

  // 交付物展开回放：仅当前会话最新回合贴底且未手动阅读时，按帧强制贴底。
  const replay = fixture(shell, models, helperSource);
  const replayTrajectory = [
    message(0),
    { ...message(1), body: '旧回复', at: 8 },
    { ...message(2), id: 'old-deliverable', kind: 'deliverable', body: '', presentedTurn: 1,
      presentedDocuments: [{ path: '/ws/old.md', description: '旧文件' }] },
    message(3),
    { ...message(4), body: '最新回复', at: 9 },
    { ...message(5), id: 'new-deliverable', kind: 'deliverable', body: '', presentedTurn: 2,
      presentedDocuments: [
        { path: '/ws/a.md', description: 'A' },
        { path: '/ws/b.md', description: 'B' },
        { path: '/ws/c.md', description: 'C' },
        { path: '/ws/d.md', description: 'D' }
      ] }
  ];
  replay.state.applySnapshot({ phase: 'live', selectedSessionId: 'A', running: false,
    trajectory: replayTrajectory, pending: [], sessions: [], settings: [], plugins: [], models: [],
    archivedSessionIds: [] });
  replay.tick();
  replay.scrolls.splice(0);
  const replaySnap = replay.state.snap;
  const base = {
    active: true, detailOpen: true, appForegroundActive: true, connectBusy: false,
    composerKey: 'H:A', composerHost: 'H', composerSession: 'A', activeHostId: 'H', connectGeneration: 2,
    detailAtBottom: true, detailScrolling: false, historyTouch: false, historyGesture: false,
    jumpAnchorId: '', detailStackFromEnd: true, detailScrollFrame: undefined, snap: replaySnap
  };
  Object.assign(replay.state, base);
  replay.state.hub.snapshot = () => replay.state.snap;
  const oldTurn = replay.rows.getData(1).entry;
  const latestTurn = replay.rows.getData(3).entry;
  const totalRows = replay.rows.totalCount();
  assert.equal(oldTurn.deliverables.length, 1);
  assert.equal(latestTurn.deliverables.length, 4, '最新助手回合保留四个交付文件');
  assert.equal(replay.state.latestAssistantId, latestTurn.id);
  const latestToggle = replay.state.deliverableToggleAction(latestTurn);
  const oldToggle = replay.state.deliverableToggleAction(oldTurn);

  latestToggle(false);
  assert.equal(replay.timers.size, 0, '收起交付物不调度滚动');
  latestToggle(true);
  assert.equal(replay.timers.size, 1, '最新回合贴底展开安排贴底帧');
  replay.tick();
  assert.deepEqual(replay.scrolls.splice(0), [[totalRows, false, 'end']],
    '展开后通过强制尾随贴底避开输入区，不受栈底对齐跳过');

  oldToggle(true);
  assert.equal(replay.timers.size, 0, '旧轮展开不得抢滚动位置');

  for (const [label, patch] of [
    ['离底', { detailAtBottom: false }],
    ['手动滚动', { detailScrolling: true }],
    ['触摸阅读', { historyTouch: true }],
    ['手势阅读', { historyGesture: true }],
    ['定位阅读', { jumpAnchorId: 'user:0' }]
  ]) {
    Object.assign(replay.state, base, patch);
    latestToggle(true);
    assert.equal(replay.timers.size, 0, label + '时展开交付物不得抢滚动位置');
  }

  for (const [label, patch] of [
    ['失活', { active: false }],
    ['关闭详情', { detailOpen: false }],
    ['退后台', { appForegroundActive: false }],
    ['连接忙', { connectBusy: true }],
    ['主机切换', { activeHostId: 'H2' }],
    ['输入主机切换', { composerHost: 'H2' }],
    ['会话切换', { snap: { ...replaySnap, selectedSessionId: 'B' } }],
    ['输入会话切换', { composerSession: 'B' }],
    ['输入键切换', { composerKey: 'H:B' }],
    ['连接代切换', { connectGeneration: 3 }]
  ]) {
    Object.assign(replay.state, base, patch);
    latestToggle(true);
    assert.equal(replay.timers.size, 0, label + '后旧展开回调不得滚动');
  }

  for (const [label, patch] of [
    ['主机切换', { activeHostId: 'H2' }],
    ['连接代切换', { connectGeneration: 3 }],
    ['输入键切换', { composerKey: 'H:B' }],
    ['会话切换', { snap: { ...replaySnap, selectedSessionId: 'B' } }]
  ]) {
    Object.assign(replay.state, base);
    replay.scrolls.splice(0);
    latestToggle(true);
    assert.equal(replay.timers.size, 1, label + '前展开先安排帧');
    Object.assign(replay.state, patch);
    replay.tick();
    assert.deepEqual(replay.scrolls.splice(0), [], label + '发生在帧前时过期贴底帧不得滚动');
  }
}

async function verifyTurnChanges(shell, helperSource) {
  assert.match(shell, /import \{ MobileChangeReview, MobileChangeSummary \} from '\.\/MobileChangeReview';/,
    '改动审阅组件从独立文件导入');
  assert.match(shell, /TurnChangeDiff,\n  TurnChangeSummary,/, '从 appstate 导入改动摘要与对照类型');
  const card = block(shell, '  AssistantTurnCard(entry: ConversationEntry) {', '\n  }');
  const stepsCheck = block(shell, '  WorkSteps(entry: ConversationEntry) {', '\n  }');
  const bodyAt = card.indexOf('if (this.turnIsFolded(entry))');
  const deliverAt = card.indexOf('this.ConversationDeliverables(entry)');
  const changeAt = card.indexOf('this.ConversationChanges(entry)');
  assert.ok(bodyAt >= 0 && deliverAt > bodyAt && changeAt > bodyAt, '改动摘要收拢到助手回合结尾，与交付物共存');
  assert.ok(!stepsCheck.includes('MobileChangeSummary') && !stepsCheck.includes('ConversationChanges'),
    '折叠工作步骤内不得重复渲染改动摘要');
  const builder = block(shell, '  ConversationChanges(entry: ConversationEntry) {', '\n  }');
  assert.match(builder, /ForEach\(entry\.changes, \(anchor: TurnChangeAnchor\) => \{[\s\S]*?MobileChangeSummary\(\{[\s\S]*?seq: anchor\.seq,[\s\S]*?turn: anchor\.turn,[\s\S]*?load: this\.changeSummaryLoader\(\),[\s\S]*?onOpen: this\.changeOpenAction\(anchor, entry\.id\)/,
    '改动卡片按锚点 seq/turn 渲染并由子组件按需读取');
  assert.ok(!/status|exists|missing|saved|openFile/.test(builder), '摘要卡片不伪造文件状态或触发写入');
  const row = block(shell, '  ConversationEntryRow(entry: ConversationEntry) {', '\n  }');
  assert.ok(!row.includes('MobileChangeSummary') && !row.includes('MobileChangeReview'), '改动记录不成为普通工具或独立行');
  const layer = block(shell, '  FeatureSheetLayer() {', '\n  }');
  assert.match(layer, /this\.sheet === 'changeReview'[^\n]*\n\s*&& this\.changeReviewSummary !== undefined[\s\S]*?MobileChangeReview\(\{[\s\S]*?summary: this\.changeReviewSummary,[\s\S]*?index: this\.changeReviewIndex,[\s\S]*?loadDiff: this\.changeDiffAction\(\),[\s\S]*?codeFamily: this\.chatCodeFamily,[\s\S]*?codeSize: this\.chatCodeFontSize/,
    '系统沉浸浮窗承载只读改动对照');
  assert.ok(!/write|openFile|workspaceOriginal|delete|rename/.test(layer.slice(layer.indexOf("this.sheet === 'changeReview'"), layer.indexOf("this.sheet === 'historyImage'"))),
    '改动审阅浮窗不得包含写入或文件打开调用');
  const sheetBinding = block(shell, '.bindSheet(this.featureSheetVisible, this.FeatureSheetLayer(), {', '\n        })');
  assert.match(sheetBinding, /height: this\.featureSheetHeight\(\),/, '系统功能浮窗使用活动页面的高度');
  assert.match(privateBlock(shell, 'featureSheetHeight'), /this\.sheet === 'planPreview' \? this\.planPreviewSheetHeight\(notice\)\s*: this\.sheet === 'sentDocument' \? SheetSize\.LARGE\s*: this\.sheet === 'sessionSchedule' \? SheetSize\.LARGE\s*: this\.sheet === 'changeReview' \? SheetSize\.LARGE/,
    '计划预览按内容收敛高度，已发送文档、会话定时与改动审阅仍使用大浮窗尺寸');
  const planPreviewHeight = privateBlock(shell, 'planPreviewSheetHeight');
  assert.match(planPreviewHeight, /if \(this\.keyboardOpen \|\| this\.planPreviewFinding\) \{ return SheetSize\.LARGE; \}/,
    '计划预览搜索中或键盘展开保持大浮窗');
  assert.match(planPreviewHeight, /return total > PLAN_PREVIEW_FIT_MAX_VP \? SheetSize\.LARGE : total;/,
    '短计划按内容高度收敛，超长计划回落大浮窗');
  const title = block(shell, '  private sheetTitle(): string {', '\n  }');
  const subtitle = block(shell, '  private sheetSubtitle(): string {', '\n  }');
  assert.match(title, /this\.sheet === 'changeReview'\) \{\s*return this\.changeReviewSummary !== undefined && this\.changeReviewSummary\.toolOnly === true\s*\? '工具改动记录' : '本轮改动';/,
    '工具记录与全量净变更的浮窗标题按摘要 toolOnly 区分');
  assert.match(subtitle, /this\.sheet === 'changeReview'\) \{\s*return this\.changeReviewSubtitle\(\);/);
  const reset = block(shell, '  private resetSheetState(): void {', '\n  }');
  const resetCleanup = reset.match(/this\.changeReviewTicket\+\+;[\s\S]*?this\.changeReviewSession = '';/);
  assert.ok(resetCleanup, '浮窗关闭统一作废改动审阅票据并清空上下文');
  assert.match(resetCleanup[0], /this\.changeReviewSummary = undefined;/);
  assert.ok(!/planPreview|usageDetail|selectedFeedback|actionItem|feedback|messageSearch|historyImage|sheet\s*=/.test(resetCleanup[0]),
    '清理改动审阅不得触碰其它浮层状态');
  const openMethod = block(shell, '  private changeOpenAction(', '\n  }');
  assert.match(openMethod, /if \(this\.sheet\.length > 0\) \{\s*return;\s*\}/, '已有浮窗时不得覆盖');
  assert.match(openMethod, /this\.showSheet\('changeReview'\);/);
  const summaryMethod = block(shell, '  private changeSummaryLoader()', '\n  }');
  const diffMethod = block(shell, '  private changeDiffAction()', '\n  }');
  assert.ok(summaryMethod.includes('this.hub.changeSummary(seq, turn)'), '摘要只走 hub.changeSummary 只读通道');
  assert.ok(diffMethod.includes('this.hub.changeDiff(seq, turn, index, path)'), '对照只走 hub.changeDiff 只读通道');
  assert.ok(!/write|openFile|workspaceOriginal|delete|rename/.test(summaryMethod + diffMethod), '读取路径不得触发写入');

  const { state, rows, events, tick, anchorGuards } = fixture(shell, models, helperSource);
  const changeAnchor = (seq, turn) => ({ ...message(0), kind: 'deliverable', body: '', changeSeq: seq, changeTurn: turn });
  const toolAnchor = (seq, turn, toolState = 'success') => ({
    ...message(0), kind: 'tool', body: '', toolState, toolChangeSeq: seq, toolChangeTurn: turn
  });
  assert.equal(anchorGuards.isChangeAnchorItem(changeAnchor(0, 1)), true, '改动记录 seq=0 与 turn=1 是合法边界');
  assert.equal(anchorGuards.isToolChangeAnchorItem(toolAnchor(1, 1)), true, '工具回执 seq=1 与 turn=1 是合法边界');
  for (const turn of [undefined, 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '1']) {
    assert.equal(anchorGuards.isChangeAnchorItem(changeAnchor(5, turn)), false, '改动记录非法 turn 必须拒绝：' + String(turn));
  }
  for (const seq of [undefined, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '5']) {
    assert.equal(anchorGuards.isChangeAnchorItem(changeAnchor(seq, 1)), false, '改动记录非法 seq 必须拒绝：' + String(seq));
  }
  assert.equal(anchorGuards.isChangeAnchorItem({ ...message(0), kind: 'deliverable', body: '' }), false,
    '缺少坐标的交付物不是改动记录');
  for (const turn of [undefined, 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '1']) {
    assert.equal(anchorGuards.isToolChangeAnchorItem(toolAnchor(80, turn)), false, '工具回执非法 turn 必须拒绝：' + String(turn));
  }
  for (const seq of [undefined, 0, -1, 2.5, Number.MAX_SAFE_INTEGER + 1, '80']) {
    assert.equal(anchorGuards.isToolChangeAnchorItem(toolAnchor(seq, 1)), false, '工具回执非法 seq 必须拒绝：' + String(seq));
  }
  for (const toolState of ['pending', 'running', 'failed', 'rejected']) {
    assert.equal(anchorGuards.isToolChangeAnchorItem(toolAnchor(80, 1, toolState)), false,
      '非成功工具回执必须拒绝：' + toolState);
  }
  assert.equal(anchorGuards.isToolChangeAnchorItem({ ...toolAnchor(80, 1), kind: 'message' }), false,
    '非工具条目不是工具改动锚点');
  const sessions = [{ id: 'A', cwd: '/ws' }, { id: 'B', cwd: '/ws2' }];
  let hostRevision = 5;
  const hubCalls = [];
  state.hub = {
    snapshot: () => state.snap,
    terminalHostRevision: () => hostRevision,
    changeSummary(seq, turn) { hubCalls.push(['summary', seq, turn]); return Promise.resolve(undefined); },
    changeDiff(seq, turn, index, path) { hubCalls.push(['diff', seq, turn, index, path]); return Promise.resolve(undefined); }
  };
  const cleanupVm = runInNewContext(stripTypeScriptTypes('new class { clear() { ' + resetCleanup[0] + ' } }'), {});
  state.invalidateChangeReview = cleanupVm.clear;
  const apply = (trajectory, selectedSessionId = 'A') => {
    state.applySnapshot({ phase: 'live', selectedSessionId, connected: true, sessionActionHost: 5, trajectory,
      pending: [], running: false, sessions, settings: [], plugins: [], models: [], archivedSessionIds: [] });
    tick();
    return events.splice(0);
  };
  const user = message(0);
  const text1 = { ...message(1), body: '完成', at: 10 };
  const text2 = { ...message(31), body: '第二轮', at: 31 };
  const user2 = { ...message(30), speaker: 'user', at: 30 };
  const deliver = { ...message(20), kind: 'deliverable', body: '', at: 11, presentedTurn: 1,
    presentedDocuments: [{ path: '/ws/a.md', description: 'A' }] };
  const change = (id, seq, turn, at = 5) => ({ ...message(id), id, kind: 'deliverable', body: '', at, changeSeq: seq, changeTurn: turn });
  const chOld = change('chg-old', 40, 1);
  const chLow = change('chg-low', 42, 1);
  const chNew = change('chg-new', 55, 1);
  const chTurn2 = change('chg-turn2', 60, 2, 35);
  const chLate1 = change('chg-late1', 57, 1, 50);

  // 独立 DELIVERABLE 改动记录收拢到助手回合：不成为普通文件/工具/空白气泡。
  assert.deepEqual(apply([user, text1, chOld, deliver]), ['reload']);
  assert.equal(rows.totalCount(), 2, '改动记录不拆出独立行');
  let entry = rows.getData(1).entry;
  assert.equal(entry.role, 'assistant');
  assert.equal(entry.body, '完成');
  assert.deepEqual(Array.from(entry.parts, part => part.kind), ['text'], '改动记录不混入正文片段或工具行');
  assert.equal(entry.tools.length, 0);
  assert.equal(entry.errors, '');
  assert.equal(entry.deliverables.length, 1, '与既有交付物共存');
  assert.deepEqual(Array.from(entry.changes, a => ({ seq: a.seq, turn: a.turn })), [{ seq: 40, turn: 1 }]);
  assert.ok(!entry.body.includes('chg-'), '改动事件不泄漏为正文');
  const oldRow = rows.getData(1);
  const oldKey = oldRow.key;

  // 同真实轮次保留最新 seq：随后到达的低 seq 不覆盖高 seq，高 seq 更新且行键变化。
  assert.deepEqual(apply([user, text1, chOld, deliver, chLow]), ['change:1']);
  assert.deepEqual(Array.from(rows.getData(1).entry.changes, a => a.seq), [42], '同轮保留最新 seq');
  const lowKey = rows.getData(1).key;
  assert.notEqual(lowKey, oldKey, '同轮 seq 变更必须刷新行键');
  assert.deepEqual(apply([user, text1, chOld, deliver, chLow, chNew]), ['change:1']);
  assert.deepEqual(Array.from(rows.getData(1).entry.changes, a => a.seq), [55], '只保留同轮最新 seq');
  assert.equal(rows.getData(1).entry.deliverables.length, 1, '改动更新不影响交付物');
  assert.deepEqual(apply([user, text1, deliver, chNew, chLow]), [], '过期低 seq 迟到不覆盖最新 seq');
  assert.deepEqual(Array.from(rows.getData(1).entry.changes, a => a.seq), [55]);
  const cloned = [user, text1, deliver, chNew, chLow].map(item => ({ ...item }));
  assert.deepEqual(apply(cloned), [], '等价改动重投影复用行缓存');

  // 仅有改动事件的助手回合保留事件锚点，用于历史分页定位且不产生空白气泡。
  apply([user, chNew]);
  assert.equal(rows.totalCount(), 2);
  entry = rows.getData(1).entry;
  assert.equal(entry.id, 'assistant:chg-new', '事件锚点保留为条目身份');
  assert.equal(entry.at, chNew.at);
  assert.equal(entry.parts.length, 0);
  assert.equal(entry.deliverables.length, 0);
  assert.equal(rows.getData(1).entry.role, 'assistant', '仅改动事件的助手卡保留但不落为空白气泡或独立工具行');
  assert.deepEqual(Array.from(entry.changes, a => ({ seq: a.seq, turn: a.turn })), [{ seq: 55, turn: 1 }]);

  // 不串轮：不同真实 turn 各归各回合；上一轮迟到事件回到上一轮条目，不落到当前回合。
  apply([user, text1, change('c1', 10, 1, 12), user2, text2, chTurn2, chLate1]);
  assert.equal(rows.totalCount(), 4);
  assert.deepEqual(Array.from(rows.getData(1).entry.changes, a => ({ seq: a.seq, turn: a.turn })), [{ seq: 57, turn: 1 }],
    '上一轮迟到的高 seq 回写原轮次');
  assert.deepEqual(Array.from(rows.getData(3).entry.changes, a => ({ seq: a.seq, turn: a.turn })), [{ seq: 60, turn: 2 }],
    '当前轮次不被上一轮事件污染');
  assert.equal(rows.getData(1).entry.role, 'assistant');
  assert.equal(rows.getData(2).entry.role, 'user');

  // 非法坐标不作为改动记录、不落为独立工具行或空白气泡，也不打断当前助手回合。
  const invalid = [
    { ...chNew, changeTurn: undefined }, { ...chNew, changeSeq: undefined },
    change('bad-neg-seq', -1, 1), change('bad-zero-turn', 5, 0), change('bad-float', 5.5, 1),
    change('bad-float-turn', 5, 1.5), change('bad-str', '5', 1)
  ];
  apply([user, text1, ...invalid, { ...message(3), body: '后续', at: 12 }]);
  assert.equal(rows.totalCount(), 2, '非法改动记录不生成额外条目');
  entry = rows.getData(1).entry;
  assert.equal(entry.body, '完成\n\n后续', '非法记录不打断当前回合正文');
  assert.equal(entry.changes.length, 0);
  assert.equal(entry.tools.length, 0);
  assert.ok(!entry.body.includes('bad-'), '非法记录不进入正文');

  // 成功工具回执：保留原工具条与折叠片段，同时按同轮正数坐标收拢工具记录锚点。
  const tool = (id, at, turn, seq, state = 'success') => ({
    ...message(id), id: String(id), at, kind: 'tool', body: '', toolName: 'write_file',
    callId: `call-${id}`, toolState: state, toolChangeSeq: seq, toolChangeTurn: turn
  });
  const t1 = tool('t1', 12, 1, 70);
  const t2 = tool('t2', 13, 1, 75);
  apply([user, text1, t1]);
  assert.equal(rows.totalCount(), 2);
  entry = rows.getData(1).entry;
  assert.equal(entry.tools.length, 1, '成功工具仍进入原工具条');
  assert.equal(entry.tools[0], t1);
  assert.deepEqual(Array.from(entry.parts, part => part.kind), ['text', 'tool'], '保留工具折叠片段');
  assert.equal(entry.parts[1].item, t1);
  assert.deepEqual(Array.from(entry.changes, a => ({ seq: a.seq, turn: a.turn, toolOnly: a.toolOnly })),
    [{ seq: 70, turn: 1, toolOnly: true }]);
  const toolKey = rows.getData(1).key;
  assert.deepEqual(apply([user, text1, t1, t2]), ['change:1'], '同轮最新 toolChangeSeq 更新行键');
  entry = rows.getData(1).entry;
  assert.deepEqual(Array.from(entry.changes, a => ({ seq: a.seq, turn: a.turn, toolOnly: a.toolOnly })),
    [{ seq: 75, turn: 1, toolOnly: true }]);
  assert.deepEqual(Array.from(entry.tools, item => item.id), ['t1', 't2'], '多个工具条按序完整保留');
  assert.notEqual(rows.getData(1).key, toolKey);
  assert.deepEqual(apply([user, text1, t1, t2, tool('t-old', 14, 1, 72)]), ['change:1'],
    '过期低 toolChangeSeq 迟到不覆盖最新锚点但保留新工具条');
  assert.equal(rows.getData(1).entry.changes[0].seq, 75);
  assert.equal(rows.getData(1).entry.tools.length, 3, '过期工具回执仍保留原工具条');

  // 非成功状态或非法坐标不产生工具锚点，但 TOOL 原条目不得丢失。
  const notSuccess = ['pending', 'running', 'failed', 'rejected'].map((state, i) =>
    tool(`t-${state}`, 15 + i, 1, 80 + i, state));
  apply([user, text1, ...notSuccess]);
  entry = rows.getData(1).entry;
  assert.equal(entry.changes.length, 0, '非成功工具回执不收拢锚点');
  assert.equal(entry.tools.length, notSuccess.length, '非成功工具保留原工具条');
  assert.equal(entry.parts.filter(part => part.kind === 'tool').length, notSuccess.length);
  const badTools = [
    tool('tb-seq0', 20, 1, 0), tool('tb-turn0', 21, 0, 80), tool('tb-neg', 22, 1, -2),
    tool('tb-float', 23, 1, 2.5), tool('tb-float-turn', 24, 1.5, 80), tool('tb-str', 25, 1, '80'),
    { ...tool('tb-no-turn', 26, 1, 80), toolChangeTurn: undefined },
    { ...tool('tb-no-seq', 27, 1, 80), toolChangeSeq: undefined }
  ];
  apply([user, text1, ...badTools]);
  entry = rows.getData(1).entry;
  assert.equal(entry.changes.length, 0, '非正数/非安全整数/缺失工具坐标不产生锚点');
  assert.equal(entry.tools.length, badTools.length, '非法坐标工具仍保留原工具条');

  // 真正 workspace/changes 优先：即使 seq 低于工具坐标，也替换工具锚点且不被后续工具覆盖。
  apply([user, text1, t1, change('cw-low', 52, 1, 14)]);
  entry = rows.getData(1).entry;
  assert.deepEqual(Array.from(entry.changes, a => ({ seq: a.seq, turn: a.turn, toolOnly: a.toolOnly })),
    [{ seq: 52, turn: 1, toolOnly: false }], '真正宣告优先于更高 seq 的工具锚点');
  assert.deepEqual(Array.from(entry.tools, item => item.id), ['t1']);
  apply([user, text1, t1, change('cw-low', 52, 1, 14), tool('t-high', 15, 1, 99), change('cw-new', 53, 1, 16)]);
  entry = rows.getData(1).entry;
  assert.deepEqual(Array.from(entry.changes, a => ({ seq: a.seq, turn: a.turn, toolOnly: a.toolOnly })),
    [{ seq: 53, turn: 1, toolOnly: false }], '工具回执不得覆盖真正宣告，宣告继续按最新 seq 更新');
  assert.deepEqual(Array.from(entry.tools, item => item.id), ['t1', 't-high']);
  apply([user, text1, change('cw-low', 52, 1, 14), tool('t-later', 15, 1, 120)]);
  assert.deepEqual(Array.from(rows.getData(1).entry.changes,
    a => ({ seq: a.seq, turn: a.turn, toolOnly: a.toolOnly })),
    [{ seq: 52, turn: 1, toolOnly: false }], '先宣告后工具仍保持真正宣告优先');
  apply([user, text1, tool('t-same', 12, 1, 52)]);
  const sameSeqKey = rows.getData(1).key;
  apply([user, text1, tool('t-same', 12, 1, 52), change('c-same', 52, 1, 13)]);
  assert.notEqual(rows.getData(1).key, sameSeqKey, '同 seq/turn 由工具锚点升级真正宣告也刷新行键');
  assert.equal(rows.getData(1).entry.changes[0].toolOnly, false);

  // 每个真实 turn 各显示一个锚点；迟到事件不得串轮，迟到的旧工具回执回到原轮工具条。
  apply([user, text1, t1, user2, text2, tool('t-turn2', 36, 2, 85)]);
  assert.equal(rows.totalCount(), 4);
  const turn2Key = rows.getData(3).key;
  assert.deepEqual(Array.from(rows.getData(1).entry.changes,
    a => ({ seq: a.seq, turn: a.turn, toolOnly: a.toolOnly })), [{ seq: 70, turn: 1, toolOnly: true }]);
  assert.deepEqual(Array.from(rows.getData(3).entry.changes,
    a => ({ seq: a.seq, turn: a.turn, toolOnly: a.toolOnly })), [{ seq: 85, turn: 2, toolOnly: true }]);
  assert.equal(rows.getData(1).entry.changes.length, 1);
  assert.equal(rows.getData(3).entry.changes.length, 1);
  apply([user, text1, t1, user2, text2, tool('t-turn2', 36, 2, 85), change('late-turn1', 95, 1, 50)]);
  assert.equal(rows.getData(3).key, turn2Key, '两轮均已显示时，迟到 turn1 宣告不触碰 turn2 行');
  assert.deepEqual(Array.from(rows.getData(1).entry.changes,
    a => ({ seq: a.seq, turn: a.turn, toolOnly: a.toolOnly })), [{ seq: 95, turn: 1, toolOnly: false }],
    '迟到 turn1 宣告回到 turn1 条目');
  assert.deepEqual(Array.from(rows.getData(3).entry.changes,
    a => ({ seq: a.seq, turn: a.turn, toolOnly: a.toolOnly })),
    [{ seq: 85, turn: 2, toolOnly: true }], 'turn2 锚点不被迟到 turn1 串改');
  const lateTool1 = tool('t-late-turn1', 60, 1, 88);
  apply([user, text1, t1, user2, text2, tool('t-turn2', 36, 2, 85), lateTool1]);
  assert.equal(rows.getData(3).entry.changes.length, 1);
  assert.equal(rows.getData(3).entry.changes[0].turn, 2, '迟到旧工具回执不串入 turn2 锚点');
  assert.equal(rows.getData(3).entry.tools.length, 1, '迟到旧工具回执不串入 turn2 工具条');
  assert.deepEqual(Array.from(rows.getData(1).entry.changes,
    a => ({ seq: a.seq, turn: a.turn, toolOnly: a.toolOnly })), [{ seq: 88, turn: 1, toolOnly: true }],
    '迟到旧工具回执按最新同轮 toolChangeSeq 更新原轮锚点');
  assert.deepEqual(Array.from(rows.getData(1).entry.tools, item => item.id), ['t1', 't-late-turn1'],
    '迟到旧工具回执保留在原轮工具条与折叠内容');
  apply([user, text1, change('c-turn2-only', 85, 2, 12), user2, text2, change('late-unseen-turn1', 96, 1, 70)]);
  assert.equal(rows.totalCount(), 4, '迟到旧轮次事件不新增杂行');
  assert.deepEqual(Array.from(rows.getData(1).entry.changes, a => ({ seq: a.seq, turn: a.turn })),
    [{ seq: 85, turn: 2 }], '已登记 turn2 不被迟到且未登记的 turn1 串改');
  assert.equal(rows.getData(3).entry.changes.length, 0, '迟到未登记旧轮次不会落到当前 turn2 之外的回合');

  // 历史分页前插旧事件时，原有行键与顺序保持稳定，改动锚点独立定位。
  apply([user2, text2]);
  const tailKey = rows.getData(1).key;
  apply([user, chNew, user2, text2]);
  assert.equal(rows.totalCount(), 4);
  assert.equal(rows.getData(1).entry.id, 'assistant:chg-new', '前插历史保留改动事件锚点');
  assert.equal(rows.getData(3).key, tailKey, '历史分页前插不得重排或扫描既有尾行');

  // 打开浮窗、按需读取摘要与对照，并绑定会话/主机/连接代际。
  apply([user, text1, chNew]);
  entry = state.conversationEntries()[1];
  Object.assign(state, {
    active: true, detailOpen: true, connectBusy: false, composerKey: 'H:A', composerHost: 'H',
    composerSession: 'A', activeHostId: 'H', connectGeneration: 7, messageWorkspace: '/ws',
    sheet: '', sheetDismissing: false, featureSheetVisible: false, notice: '旧提示',
    changeReviewSummary: undefined, changeReviewIndex: 0, changeReviewSeq: 0, changeReviewTurn: 0,
    changeReviewTicket: 0, changeReviewOwner: '', changeReviewGeneration: -1, changeReviewHost: '',
    changeReviewHostRevision: -1, changeReviewSession: ''
  });
  const summary2 = { turn: 1, cwd: '/ws', total: 2, added: 5, deleted: 2, files: [
    { path: 'src/a.ts', display: 'src/a.ts', added: 3, deleted: 1, binary: false, oversized: false },
    { path: 'src/b.ts', display: 'src/b.ts', added: 2, deleted: 1, binary: false, oversized: false }
  ] };
  const diffFor = path => ({ kind: 'text', path, display: path, before: true, after: true, coarse: false,
    hunks: [{ oldStart: 1, oldStartLines: 1, newStart: 1, newStartLines: 1, lines: ['-a', '+b'] }] });
  const loadedSummaries = [];
  const loadedDiffs = [];
  let summaryImpl = (seq, turn) => Promise.resolve({ ...summary2, turn });
  let diffImpl = (seq, turn, index, path) => Promise.resolve(diffFor(path));
  state.hub.changeSummary = (seq, turn) => { hubCalls.push(['summary', seq, turn]); return summaryImpl(seq, turn); };
  state.hub.changeDiff = (seq, turn, index, path) => { hubCalls.push(['diff', seq, turn, index, path]); return diffImpl(seq, turn, index, path); };
  const opened = [];
  state.closeCalls = 0;
  state.closeSheet = () => { state.closeCalls++; state.sheet = ''; };
  state.showSheet = name => { opened.push(name); state.sheet = name; state.featureSheetVisible = true; state.sheetDismissing = false; };
  const anchor = entry.changes[0];
  Object.assign(state, { composerKey: '0::A', composerHost: '', activeHostId: '' });
  const local = state.changeSummaryLoader();
  assert.equal((await local(55, 1))?.turn, 1, '空主机 ID 代表本机，也要能查看改动');
  Object.assign(state, { composerKey: 'H:A', composerHost: 'H', activeHostId: 'H' });
  assert.equal(await local(55, 1), undefined, '切换主机不能沿用本机加载器');
  hubCalls.length = 0;
  const load = state.changeSummaryLoader();
  assert.deepEqual(await load(anchor.seq, anchor.turn), summary2);
  assert.deepEqual(hubCalls.splice(0), [['summary', 55, 1]], '摘要按 seq/turn 读取');
  assert.equal(await load(-1, 1), undefined, '非法 seq 不发起读取');
  assert.equal(await load(55, 0), undefined, '非法 turn 不发起读取');
  assert.deepEqual(hubCalls.splice(0), []);
  summaryImpl = () => Promise.resolve({ ...summary2, turn: 2 });
  assert.equal(await load(55, 1), undefined, '摘要 turn 与锚点失配时丢弃');
  summaryImpl = () => Promise.resolve({ ...summary2, files: [] });
  assert.equal(await load(55, 1), undefined, '无文件摘要不渲染');
  summaryImpl = () => Promise.resolve({ ...summary2, files: [{ ...summary2.files[0], path: '' }] });
  assert.equal(await load(55, 1), undefined, '非法文件路径摘要不渲染');
  summaryImpl = () => Promise.reject(new Error('offline'));
  assert.equal(await load(55, 1), undefined, '读取失败静默丢弃');
  summaryImpl = (seq, turn) => Promise.resolve({ ...summary2, turn });

  // 打开前：已有其它浮窗不覆盖；过期上下文与失配摘要不打开。
  state.sheet = 'usageDetail';
  let open = state.changeOpenAction(anchor, entry.id);
  open(summary2, 0);
  assert.equal(state.sheet, 'usageDetail');
  assert.deepEqual(opened, []);
  state.sheet = '';
  for (const bad of [
    { ...summary2, turn: 2 }, { ...summary2, cwd: '' }, { ...summary2, files: [] }, { ...summary2, total: 1 },
    { ...summary2, added: -1 }, { ...summary2, files: [{ ...summary2.files[0], path: '' }] },
    { ...summary2, files: [{ ...summary2.files[0], added: -1 }] }, { ...summary2, toolOnly: 'yes' }
  ]) {
    open(bad, 0);
    assert.equal(state.sheet, '', '失配或非法摘要不得打开浮窗');
    assert.deepEqual(opened, []);
  }
  open(summary2, 0);
  assert.deepEqual(opened, ['changeReview'], '点按通过 showSheet changeReview 打开大浮窗');
  assert.equal(state.closeCalls, 0, '有效上下文中打开后不得立即关闭');
  assert.equal(state.changeReviewSummary, summary2);
  assert.equal(state.changeReviewIndex, 0);
  assert.equal(state.changeReviewSeq, 55);
  assert.equal(state.changeReviewTurn, 1);
  assert.equal(state.changeReviewOwner, 'H:A');
  assert.equal(state.changeReviewGeneration, 7);
  assert.equal(state.changeReviewHost, 'H');
  assert.equal(state.changeReviewHostRevision, 5);
  assert.equal(state.changeReviewSession, 'A');
  assert.equal(state.notice, '');
  assert.equal(state.changeReviewCurrent(state.changeReviewTicket), true);
  assert.equal(state.changeReviewSubtitle(), '第 1 轮 · 全量净变更 · 2 个文件 · +5 -2');
  assert.equal(state.changeReviewSubtitle.call({ changeReviewSummary: { ...summary2, toolOnly: true } }),
    '第 1 轮 · 工具记录 · 2 个文件 · +5 -2', '工具回执锚点浮窗副标题标明工具记录');
  assert.equal(state.changeReviewSubtitle.call({ changeReviewSummary: { ...summary2, toolOnly: false } }),
    '第 1 轮 · 全量净变更 · 2 个文件 · +5 -2', '真正改动记录浮窗副标题标明全量净变更');
  // 重复打开被拒绝，不串改当前审阅。
  open(summary2, 1);
  assert.equal(opened.length, 1);
  assert.equal(state.changeReviewIndex, 0);

  // A click opens only that exact live workspace file. A tool fragment has no absolute line.
  {
    const files = [];
    const before = opened.length;
    const saved = state.openFilesSheet;
    state.appForegroundActive = true;
    state.openFilesSheet = (link,valid) => { state.sheet = 'files'; files.push({link,valid}); };
    state.hub.closeFilePreview = () => {};
    const preview = state.changeFilePreviewAction();
    preview(0,'src/b.ts',7);
    preview(2,'src/a.ts',7);
    state.messageWorkspace='/another';
    preview(0,'src/a.ts',7);
    state.messageWorkspace='/ws';
    assert.equal(files.length,0);
    preview(1,'src/b.ts',7,{split:true,wrap:false,first:63});
    assert.equal(files[0].link.line,7);
    assert.equal(files[0].valid(),true);
    assert.equal(state.backToChangeReview(),true);
    assert.equal(state.changeReviewIndex,1);
    assert.equal(files[0].valid(),false);
    assert.deepEqual(state.changeReading,{split:true,wrap:false,first:63});
    preview(0,'src/a.ts',7);
    assert.equal(files.length,1);
    state.changeReviewSummary={...summary2,toolOnly:true};
    state.changeFilePreviewAction()(0,'src/a.ts',52);
    assert.equal(files[1].link.line,1);
    assert.equal(state.backToChangeReview(),true);
    state.openFilesSheet=saved;
    state.changeReviewSummary=summary2;
    opened.length=before;
  }

  // 关闭清理：作废票据、清空摘要与上下文，不影响其它浮层字段。
  hubCalls.splice(0);
  state.planPreviewTitle = '保留计划';
  state.usageDetail = '保留用量';
  state.sheet = 'changeReview';
  const oldDiff = state.changeDiffAction();
  const ticketBefore = state.changeReviewTicket;
  state.invalidateChangeReview();
  assert.equal(state.changeReviewTicket, ticketBefore + 1);
  assert.equal(state.changeReviewSummary, undefined);
  assert.equal(state.changeReviewIndex, 0);
  assert.equal(state.changeReviewOwner, '');
  assert.equal(state.changeReviewGeneration, -1);
  assert.equal(state.changeReviewHost, '');
  assert.equal(state.changeReviewHostRevision, -1);
  assert.equal(state.changeReviewSession, '');
  assert.equal(state.planPreviewTitle, '保留计划', '清理改动审阅不触碰计划预览');
  assert.equal(state.usageDetail, '保留用量', '清理改动审阅不触碰其它浮层数据');
  assert.equal(state.changeReviewCurrent(ticketBefore), false);
  assert.equal(await oldDiff(0, 'src/a.ts'), undefined, '清理后的旧对照回调不读取');
  assert.deepEqual(hubCalls.splice(0), []);

  // 重新打开后验证对照读取与各类过期保护。
  state.sheet = '';
  open = state.changeOpenAction(anchor, entry.id);
  open(summary2, 1);
  assert.equal(state.changeReviewIndex, 1, '合法文件索引保留');
  const diffLoader = state.changeDiffAction();
  diffImpl = (seq, turn, index, path) => Promise.resolve(diffFor(path));
  const diff0 = await diffLoader(0, 'src/a.ts');
  assert.equal(diff0.path, 'src/a.ts');
  assert.deepEqual(hubCalls.splice(0), [['diff', 55, 1, 0, 'src/a.ts']], '对照按 seq/turn/index/path 读取');
  state.sheet = 'usageDetail';
  assert.equal(await diffLoader(0, 'src/a.ts'), undefined, '浮窗已切换时旧对照不读取');
  assert.deepEqual(hubCalls.splice(0), [], '浮窗已切换时不发起对照读取');
  state.sheet = 'changeReview';
  for (const bad of [[-1, 'src/a.ts'], [2, 'src/a.ts'], [0, 'src/b.ts'], [0, ''], [0.5, 'src/a.ts']]) {
    assert.equal(await diffLoader(bad[0], bad[1]), undefined, '越界或失配对照请求被拒绝');
  }
  assert.deepEqual(hubCalls.splice(0), []);
  diffImpl = () => Promise.resolve(undefined);
  assert.equal(await diffLoader(0, 'src/a.ts'), undefined, '空对照不渲染');
  diffImpl = (seq, turn, index, path) => Promise.resolve({ ...diffFor('other.ts'), path: 'other.ts' });
  assert.equal(await diffLoader(0, 'src/a.ts'), undefined, '路径失配的对照丢弃');
  diffImpl = () => Promise.reject(new Error('offline'));
  assert.equal(await diffLoader(0, 'src/a.ts'), undefined, '对照失败静默丢弃');

  // 打开动作绑定渲染时的会话/主机/连接代际：变更后过期回调不得误开或误读。
  state.sheet = '';
  const staleOpen = state.changeOpenAction(anchor, entry.id);
  const staleDiff = state.changeDiffAction();
  state.connectGeneration = 8;
  hubCalls.splice(0);
  assert.equal(await load(55, 1), undefined, '连接代际变化后旧摘要回调失效');
  assert.deepEqual(hubCalls.splice(0), [], '过期摘要回调不发起读取');
  staleOpen(summary2, 0);
  assert.equal(state.sheet, '', '连接代际变化后旧打开回调失效');
  open = state.changeOpenAction(anchor, entry.id);
  state.activeHostId = 'H2';
  open(summary2, 0);
  assert.equal(state.sheet, '', '主机变化后旧打开回调失效');
  state.activeHostId = 'H';
  state.composerKey = 'H:A';
  state.composerHost = 'H';
  state.activeHostId = 'H';
  state.snap = { ...state.snap, selectedSessionId: 'B' };
  state.hub.snapshot = () => state.snap;
  open(summary2, 0);
  assert.equal(state.sheet, '', '会话变化后旧打开回调失效');
  state.snap = { ...state.snap, selectedSessionId: 'A' };
  state.connectGeneration = 7;

  // 在途回调：读取完成后上下文失效则不得渲染结果。
  let resolveSummary;
  let resolveDiff;
  summaryImpl = () => new Promise(resolve => { resolveSummary = resolve; });
  const pendingLoad = state.changeSummaryLoader();
  const pendingResult = pendingLoad(55, 1);
  state.snap = { ...state.snap, connected: false };
  resolveSummary(summary2);
  assert.equal(await pendingResult, undefined, '在途摘要返回后连接状态失效则丢弃');
  state.snap = { ...state.snap, connected: true };

  state.sheet = '';
  open = state.changeOpenAction(anchor, entry.id);
  open(summary2, 0);
  assert.equal(state.changeReviewCurrent(state.changeReviewTicket), true);
  diffImpl = () => new Promise(resolve => { resolveDiff = resolve; });
  const pendingDiff = state.changeDiffAction();
  const pendingDiffResult = pendingDiff(0, 'src/a.ts');
  hostRevision = 6;
  assert.equal(state.changeReviewCurrent(state.changeReviewTicket), false, '主机代际变化后审阅立即过期');
  resolveDiff(diffFor('src/a.ts'));
  assert.equal(await pendingDiffResult, undefined, '在途对照返回后主机代际失效则丢弃');
  hostRevision = 5;
  state.sheet = '';
  state.invalidateChangeReview();
  // 旧 seq 的卡片回调在事件更新到新 seq 后不能再打开审阅。
  apply([user, text1, { ...chNew, changeSeq: 66 }]);
  assert.deepEqual(Array.from(state.conversationEntries()[1].changes, a => a.seq), [66]);
  const oldAnchorOpen = state.changeOpenAction({ seq: 55, turn: 1 }, entry.id);
  oldAnchorOpen(summary2, 0);
  assert.equal(state.sheet, '', '事件更新后旧锚点回调失效');
}

async function verifyCompaction(shell, helperSource) {
  assert.ok(shell.includes("import { MobileCompactMarker, MobileCompactPreview } from './MobileCompactPreview';"),
    '压缩标记与摘要预览从独立文件导入');
  const row = block(shell, '  ConversationEntryRow(entry: ConversationEntry) {', '\n  }');
  assert.match(row, /if \(entry\.role === 'workflow'\) \{\s*this\.ConversationWorkflowCard\(entry\)\s*\} else if \(entry\.role === 'compaction'\) \{\s*this\.ConversationCompactMarker\(entry\)\s*\} else if \(entry\.role === 'command'\) \{\s*MobileCommandReceipt\([\s\S]*?\} else if \(entry\.role === 'stopped'\)[\s\S]*?\} else if \(entry\.item\.relayKind\)/,
    '工作流与压缩条目独立成行，不进用户/助手/工具分支');
  const card = block(shell, '  AssistantTurnCard(entry: ConversationEntry) {', '\n  }');
  assert.ok(!card.includes('MobileCompactMarker') && !card.includes('ConversationCompactMarker'),
    '压缩标记不进入助手气泡、思考或工作步骤');
  const marker = block(shell, '  ConversationCompactMarker(entry: ConversationEntry) {', '\n  }');
  assert.match(marker, /MobileCompactMarker\(\{[\s\S]*?info: entry\.item\.compaction,[\s\S]*?onOpen: \(\): void => \{ this\.openCompactPreview\(entry\.item\); \}/,
    '标记只传结构信息与点击回调');
  assert.ok(!/showSheet|readCompactionSummary|send|write/.test(marker), '标记渲染不自动打开浮窗、不主动读取摘要');
  const layer = block(shell, '  FeatureSheetLayer() {', '\n  }');
  const compactBranch = layer.slice(layer.indexOf("this.sheet === 'compactPreview'"),
    layer.indexOf("this.sheet === 'files'"));
  assert.match(compactBranch, /this\.sheet === 'compactPreview' && this\.compactPreviewCurrent\(this\.compactPreviewTicket\)[\s\S]*?MobileCompactPreview\(\{[\s\S]*?load: this\.compactPreviewLoader\(this\.compactPreviewTicket\),[\s\S]*?bodyFamily: this\.chatTextFamily,[\s\S]*?codeFamily: this\.chatCodeFamily,[\s\S]*?bodySize: this\.chatBodyFontSize,[\s\S]*?codeSize: this\.chatCodeFontSize/,
    '现有沉浸式大浮窗承载只读压缩摘要');
  assert.ok(!/write|openFile|delete|rename|sendMessage|submitPrompt/.test(compactBranch), '摘要浮窗只读且不触发新任务');
  const title = block(shell, '  private sheetTitle(): string {', '\n  }');
  const subtitle = block(shell, '  private sheetSubtitle(): string {', '\n  }');
  assert.match(title, /this\.sheet === 'compactPreview'\) \{\s*return localized\(getContext\(this\), \$r\('app\.string\.mobile_compact_entry_title'\)\);/);
  assert.match(subtitle, /this\.sheet === 'compactPreview'\) \{\s*return localized\(getContext\(this\), \$r\('app\.string\.mobile_compact_entry_subtitle'\)\);/);
  const reset = block(shell, '  private resetSheetState(): void {', '\n  }');
  const resetCleanup = reset.match(/\/\/ 压缩摘要只清理自身票据与上下文[\s\S]*?this\.compactPreviewSession = '';/);
  assert.ok(resetCleanup, '浮窗关闭统一作废压缩摘要票据并清空上下文');
  assert.ok(!/planPreview|changeReview|usageDetail|selectedFeedback|sheet\s*=/.test(resetCleanup[0]),
    '清理压缩摘要不得触碰其它浮层状态');
  const openMethod = block(shell, '  private openCompactPreview(', '\n  }');
  assert.match(openMethod, /if \(this\.sheet\.length > 0 \|\| this\.connectBusy\) \{\s*return;\s*\}/, '已有浮窗或连接中不得覆盖');
  assert.match(openMethod, /this\.showSheet\('compactPreview'\);/);
  const loaderMethod = block(shell, '  private compactPreviewLoader(', '\n  }');
  assert.ok(loaderMethod.includes('this.hub.readCompactionSummary(id, seq)'), '摘要只走 hub.readCompactionSummary 只读通道');
  assert.ok(!/write|send|dsh-command-compact|submitPrompt/.test(loaderMethod), '读取路径不得触发写入或压缩命令');
  assert.equal((shell.match(/readCompactionSummary/g) ?? []).length, 1,
    '摘要仅在点击打开浮窗后按需读取，不展示系统提示也不主动加载');
  assert.ok(shell.includes("if (token === '/压缩' || token === '/compact') { definition = '@deepseek-ai/dsh-command-compact'; }"),
    '保留 /compact 与 /压缩 现有发送');

  const guards = runInNewContext(stripTypeScriptTypes([
    block(helperSource, 'function compactionInfoValid(', '\n}'),
    block(helperSource, 'function compactionHasSummary(', '\n}'),
    '({ compactionInfoValid, compactionHasSummary })'
  ].join('\n')), {});
  const info = { id: 'cmp-1', status: 'complete', manual: false, itemCount: 12, tokenCount: 345, summarySeq: 9 };
  const zeroInfo = { id: 'c0', status: 'complete', manual: true, itemCount: 0, tokenCount: 0, summarySeq: 0 };
  assert.equal(guards.compactionInfoValid(zeroInfo), true, '计数与摘要位置 0 是合法边界');
  assert.equal(guards.compactionHasSummary(zeroInfo), true);
  assert.equal(guards.compactionInfoValid({ ...info, itemCount: -1, tokenCount: -1, summarySeq: -1 }),
    true, '-1 表示未知但结构合法');
  assert.equal(guards.compactionHasSummary({ ...info, summarySeq: -1 }), false, '摘要未知不可打开');
  assert.equal(guards.compactionHasSummary({ ...info, status: 'running', summarySeq: 9 }), false,
    '未完成压缩不可打开摘要');
  for (const bad of [undefined, { ...info, id: '' }, { ...info, status: 'unknown' }, { ...info, manual: 'yes' },
    { ...info, itemCount: -2 }, { ...info, tokenCount: -2 }, { ...info, summarySeq: -2 },
    { ...info, summarySeq: 1.5 }, { ...info, itemCount: Number.MAX_SAFE_INTEGER + 1 }]) {
    assert.equal(guards.compactionInfoValid(bad), false, '非法压缩信息必须拒绝：' + JSON.stringify(bad));
    assert.equal(guards.compactionHasSummary(bad), false);
  }

  const { state, rows, events, tick } = fixture(shell, models, helperSource);
  const sessions = [{ id: 'A', cwd: '/ws' }, { id: 'B', cwd: '/ws2' }];
  let hostRevision = 5;
  const hubCalls = [];
  let readImpl = (id, seq) => Promise.resolve('# 摘要\n' + id + ':' + seq);
  state.hub = {
    snapshot: () => state.snap,
    terminalHostRevision: () => hostRevision,
    readCompactionSummary(id, seq) { hubCalls.push(['compaction', id, seq]); return readImpl(id, seq); }
  };
  const apply = (trajectory, selectedSessionId = 'A') => {
    state.applySnapshot({ phase: 'live', selectedSessionId, connected: true, sessionActionHost: 5, trajectory,
      pending: [], running: false, sessions, settings: [], plugins: [], models: [], archivedSessionIds: [] });
    tick();
    return events.splice(0);
  };
  const user = { ...message(0), speaker: 'user', at: 1, body: '你好' };
  const front = { ...message(1), speaker: 'assistant', at: 2, body: '前文' };
  const back = { ...message(3), speaker: 'assistant', at: 4, body: '后文' };
  const compact = { ...message(2), kind: 'compaction', internal: true, speaker: 'assistant', at: 3,
    body: '', reasoning: '', compaction: info };
  apply([user, front, compact, back]);
  let entries = state.conversationEntries();
  assert.equal(entries.length, 4, '压缩标记在历史位置独立成行');
  assert.equal(entries[1].role, 'assistant');
  assert.equal(entries[1].body, '前文');
  assert.deepEqual(Array.from(entries[1].parts, part => part.kind), ['text']);
  assert.equal(entries[2].role, 'compaction');
  assert.equal(entries[2].body, '');
  assert.equal(entries[2].reasoning, '');
  assert.equal(entries[2].parts.length, 0);
  assert.equal(entries[2].item.kind, 'compaction');
  assert.equal(entries[2].item.compaction, info);
  assert.equal(entries[3].role, 'assistant');
  assert.equal(entries[3].body, '后文', '压缩后的助手内容另起气泡，不并入压缩标记');
  assert.deepEqual(Array.from(entries[3].parts, part => part.text), ['后文']);
  assert.ok(!entries[1].body.includes('compaction') && !entries[3].body.includes('compaction'),
    '压缩信息不写入正文或思考');
  assert.equal(rows.getData(2).entry.role, 'compaction');
  hubCalls.length = 0;
  assert.deepEqual(hubCalls, [], '展示历史标记不得主动加载摘要');

  for (const bad of [undefined, { ...info, id: '' }, { ...info, status: 'bogus' }, { ...info, manual: 'x' },
    { ...info, itemCount: -2 }, { ...info, summarySeq: -2 }]) {
    apply([user, front, { ...compact, compaction: bad }, back]);
    const badEntries = state.conversationEntries();
    assert.equal(badEntries.length, 2, '结构非法压缩标记不得成为行');
    assert.ok(badEntries.every(entry => entry.role !== 'compaction'));
  }
  const running = { id: 'cmp-run', status: 'running', manual: true, itemCount: -1, tokenCount: -1, summarySeq: -1 };
  apply([user, { ...compact, id: 'run', compaction: running }, back]);
  entries = state.conversationEntries();
  assert.equal(entries.length, 3);
  assert.equal(entries[1].role, 'compaction', '进行中压缩以紧凑标记展示');
  assert.equal(entries[1].item.compaction, running);
  apply([user, front, compact, back]);
  entries = state.conversationEntries();
  const markerRow = rows.getData(2);
  const markerKey = markerRow.key;
  const markerRevision = state.conversationRevision;
  const sameEvents = apply([user, { ...front }, { ...compact, compaction: { ...info } }, { ...back }]);
  assert.deepEqual(sameEvents, [], '等价压缩投影不刷新列表');
  assert.equal(rows.getData(2), markerRow, '等价压缩投影复用原行对象');
  assert.equal(state.conversationRevision, markerRevision, '等价压缩投影不分配新版本');
  apply([user, front, { ...compact, compaction: { ...info, tokenCount: 346 } }, back]);
  assert.notEqual(rows.getData(2).key, markerKey, '压缩计数变化必须更新行键');
  assert.equal(rows.getData(2).entry.item.compaction.tokenCount, 346);
  apply([user, front, { ...compact, compaction: running }, back]);
  const runningKey = rows.getData(2).key;
  apply([user, front, compact, back]);
  assert.notEqual(rows.getData(2).key, runningKey, '压缩完成且摘要可用后行键更新');

  Object.assign(state, {
    active: true, detailOpen: true, connectBusy: false, composerKey: 'H:A', composerHost: 'H',
    composerSession: 'A', activeHostId: 'H', connectGeneration: 7, messageWorkspace: '/ws',
    sheet: '', sheetDismissing: false, featureSheetVisible: false, notice: '旧提示',
    compactPreviewId: '', compactPreviewSeq: -1, compactPreviewTicket: 0, compactPreviewOwner: '',
    compactPreviewGeneration: -1, compactPreviewHost: '', compactPreviewHostRevision: -1, compactPreviewSession: ''
  });
  const opened = [];
  state.closeCalls = 0;
  state.closeSheet = () => { state.closeCalls++; state.sheet = ''; };
  state.showSheet = name => { opened.push(name); state.sheet = name; state.featureSheetVisible = true; state.sheetDismissing = false; };
  hubCalls.length = 0;
  state.sheet = 'usageDetail';
  state.openCompactPreview(compact);
  assert.equal(state.sheet, 'usageDetail', '已有浮窗时不得覆盖');
  assert.deepEqual(opened, []);
  state.sheet = '';
  for (const badItem of [
    { ...compact, compaction: { ...info, summarySeq: -1 } },
    { ...compact, compaction: { ...info, status: 'running', summarySeq: 9 } },
    { ...compact, compaction: { ...info, status: 'failed', summarySeq: 9 } },
    { ...compact, compaction: { ...info, status: 'interrupted' } },
    { ...compact, compaction: { ...info, id: '' } },
    { ...compact, compaction: { ...info, summarySeq: 1.5 } },
    { ...compact, kind: 'message' },
    { ...compact, compaction: undefined }
  ]) {
    state.openCompactPreview(badItem);
    assert.equal(state.sheet, '', '无摘要或非法压缩项不得打开浮窗');
    assert.deepEqual(opened, []);
  }
  for (const staleItem of [{ ...compact, compaction: { ...info, id: 'other' } },
    { ...compact, compaction: { ...info, summarySeq: 10 } }]) {
    state.openCompactPreview(staleItem);
    assert.equal(state.sheet, '', '当前轨迹不存在对应压缩标记时不得打开');
  }
  Object.assign(state, { composerSession: 'B' });
  state.openCompactPreview(compact);
  assert.equal(state.sheet, '', '会话上下文不一致时不得打开');
  Object.assign(state, { composerSession: 'A' });
  state.openCompactPreview(compact);
  assert.deepEqual(opened, ['compactPreview'], '点按通过 showSheet compactPreview 打开现有大浮窗');
  assert.equal(state.closeCalls, 0);
  assert.equal(state.compactPreviewId, 'cmp-1');
  assert.equal(state.compactPreviewSeq, 9);
  assert.equal(state.compactPreviewOwner, 'H:A');
  assert.equal(state.compactPreviewGeneration, 7);
  assert.equal(state.compactPreviewHost, 'H');
  assert.equal(state.compactPreviewHostRevision, 5);
  assert.equal(state.compactPreviewSession, 'A');
  assert.equal(state.notice, '');
  assert.equal(state.compactPreviewCurrent(state.compactPreviewTicket), true);
  assert.deepEqual(hubCalls, [], '打开浮窗本身不读取摘要');
  state.openCompactPreview(compact);
  assert.equal(opened.length, 1, '重复点击不叠加浮窗');

  const ticket = state.compactPreviewTicket;
  const load = state.compactPreviewLoader(ticket);
  assert.equal(await load(), '# 摘要\ncmp-1:9');
  assert.deepEqual(hubCalls.splice(0), [['compaction', 'cmp-1', 9]], '按压缩 id 与摘要序号只读读取');
  readImpl = () => Promise.resolve('');
  assert.equal(await load(), '');
  readImpl = () => Promise.resolve(42);
  assert.equal(await load(), '', '非字符串回包丢弃');
  readImpl = () => Promise.resolve('   ');
  hubCalls.length = 0;
  state.sheet = 'usageDetail';
  assert.equal(await load(), '', '浮窗切换后旧加载器丢弃回包');
  assert.deepEqual(hubCalls, [], '浮窗切换后旧加载器不发起读取');
  state.sheet = 'compactPreview';
  readImpl = () => Promise.resolve('# 摘要\ncmp-1:9');
  hubCalls.length = 0;
  state.snap = { ...state.snap, connected: false };
  assert.equal(await load(), '', '快照断连后旧加载器失效');
  state.snap = { ...state.snap, connected: true };
  state.connectGeneration = 8;
  assert.equal(await load(), '', '连接代际变化后旧加载器失效');
  state.connectGeneration = 7;
  hostRevision = 6;
  assert.equal(await load(), '', '主机代际变化后旧加载器失效');
  hostRevision = 5;
  state.activeHostId = 'H2';
  assert.equal(await load(), '', '主机变化后旧加载器失效');
  state.activeHostId = 'H';
  state.hub.snapshot = () => ({ ...state.snap, selectedSessionId: 'B' });
  assert.equal(await load(), '', '会话变化后旧加载器失效');
  state.hub.snapshot = () => state.snap;
  assert.deepEqual(hubCalls, [], '所有过期加载器均不得发起读取');
  readImpl = () => Promise.reject(new Error('offline'));
  await assert.rejects(() => load(), /offline/, '当前上下文的读取失败交由浮窗展示重试');
  readImpl = (id, seq) => Promise.resolve('# 摘要\n' + id + ':' + seq);

  state.closeCalls = 0;
  apply([user, back]);
  assert.equal(state.closeCalls, 1, '标记从当前轨迹消失后自动关闭摘要浮窗');
  assert.equal(state.sheet, '');
  apply([user, front, compact, back]);
  state.sheet = '';
  state.openCompactPreview(compact);
  assert.equal(state.sheet, 'compactPreview');
  const oldTicket = state.compactPreviewTicket;
  const oldLoad = state.compactPreviewLoader(oldTicket);
  state.planPreviewTitle = '保留计划';
  state.planPreviewMarkdown = '保留正文';
  state.changeReviewSummary = { keep: true };
  state.usageDetail = '保留用量';
  const cleanupVm = runInNewContext(stripTypeScriptTypes('new class { clear() { ' + resetCleanup[0] + ' } }'), {});
  cleanupVm.clear.call(state);
  assert.equal(state.compactPreviewTicket, oldTicket + 1);
  assert.equal(state.compactPreviewId, '');
  assert.equal(state.compactPreviewSeq, -1);
  assert.equal(state.compactPreviewOwner, '');
  assert.equal(state.compactPreviewGeneration, -1);
  assert.equal(state.compactPreviewHost, '');
  assert.equal(state.compactPreviewHostRevision, -1);
  assert.equal(state.compactPreviewSession, '');
  assert.equal(state.planPreviewTitle, '保留计划', '清理压缩摘要不触碰计划预览');
  assert.equal(state.planPreviewMarkdown, '保留正文');
  assert.equal(state.changeReviewSummary.keep, true, '清理压缩摘要不触碰改动审阅');
  assert.equal(state.usageDetail, '保留用量', '清理压缩摘要不触碰其它浮层数据');
  assert.equal(state.compactPreviewCurrent(oldTicket), false);
  hubCalls.length = 0;
  assert.equal(await oldLoad(), '', '关闭后的旧加载器不返回内容');
  assert.deepEqual(hubCalls, [], '关闭后的旧加载器不发起读取');

  let resolveRead;
  readImpl = () => new Promise(resolve => { resolveRead = resolve; });
  state.sheet = '';
  state.openCompactPreview(compact);
  const pendingTicket = state.compactPreviewTicket;
  const pendingLoad = state.compactPreviewLoader(pendingTicket);
  const pendingResult = pendingLoad();
  assert.deepEqual(hubCalls.splice(0), [['compaction', 'cmp-1', 9]]);
  cleanupVm.clear.call(state);
  state.sheet = '';
  resolveRead('# 旧摘要');
  assert.equal(await pendingResult, '', '关闭后在途旧回包必须丢弃');
  readImpl = () => Promise.resolve('# 新摘要');
  state.openCompactPreview(compact);
  const newTicket = state.compactPreviewTicket;
  assert.notEqual(newTicket, pendingTicket);
  assert.equal(await pendingLoad(), '', '重开后旧票据加载器失效');
  assert.equal(await state.compactPreviewLoader(newTicket)(), '# 新摘要');

  readImpl = () => new Promise(resolve => { resolveRead = resolve; });
  state.sheet = '';
  state.openCompactPreview(compact);
  const switchingLoad = state.compactPreviewLoader(state.compactPreviewTicket);
  const switchingResult = switchingLoad();
  hubCalls.splice(0);
  apply([user, back], 'B');
  assert.equal(state.sheet, '', '会话切换关闭摘要浮窗');
  resolveRead('# 旧会话摘要');
  assert.equal(await switchingResult, '', '会话切换后在途旧回包必须丢弃');
  apply([user, front, compact, back], 'A');
}

async function verifyWorkflow(shell, helperSource) {
  assert.ok(shell.includes("import { MobileWorkflowPanel } from './MobileWorkflowPanel';"),
    '工作流卡片从独立文件导入');
  const row = block(shell, '  ConversationEntryRow(entry: ConversationEntry) {', '\n  }');
  assert.match(row, /if \(entry\.role === 'workflow'\) \{\s*this\.ConversationWorkflowCard\(entry\)\s*\} else if \(entry\.role === 'compaction'\)/,
    '工作流条目独立成行，先于压缩与其他气泡分支');
  const card = block(shell, '  AssistantTurnCard(entry: ConversationEntry) {', '\n  }');
  assert.ok(!card.includes('MobileWorkflowPanel') && !card.includes('ConversationWorkflowCard'),
    '工作流卡片不进入助手气泡、思考或工作步骤');
  const builder = block(shell, '  ConversationWorkflowCard(entry: ConversationEntry) {', '\n  }');
  assert.match(builder, /MobileWorkflowPanel\(\{[\s\S]*?info: entry\.item\.workflow,[\s\S]*?childIds: this\.workflowChildIds\(entry\.item\.workflow\),[\s\S]*?onOpen: \(id: string\): void => \{ this\.openWorkflowChild\(entry\.item, id\); \}/,
    '工作流卡片只传结构信息、可导航子会话与点击回调');
  assert.ok(!/showSheet|readCompactionSummary|send|write/.test(builder), '工作流卡片渲染不打开浮窗、不发送或写入');
  assert.match(shell, /if \(item\.kind === TrajectoryKind\.WORKFLOW\) \{\s*const workflow: WorkflowInfo \| undefined = item\.workflow;\s*if \(!workflowInfoValid\(workflow\)\) \{\s*continue;\s*\}/,
    '工作流轨迹在历史位置独立成行且必须结构有效');
  const childRows = block(shell, '  private workflowChildRows(', '\n  }');
  assert.match(childRows, /this\.currentChildren\(\)/, '可导航子会话来自当前父会话子名单');
  assert.match(childRows, /member\.status !== 'running'/, '仅运行中成员可导航');
  assert.match(childRows, /child\.parentId === parent\.id && child\.parentId === this\.composerSession[\s\S]*?child\.mode !== 'external' && child\.state === SubagentRowState\.RUNNING/,
    '导航校验父会话、子会话归属、外部模式与运行态');
  const openWorkflow = block(shell, '  private openWorkflowChild(', '\n  }');
  assert.match(openWorkflow, /this\.workflowContextCurrent\(\)[\s\S]*?this\.workflowMarkerAllowed\(info\)/,
    '工作流回调校验当前上下文与轨迹等价投影');
  assert.match(openWorkflow, /this\.openChild\(rows\[i\], true\);/, '工作流成员导航复用 openChild');
  const context = block(shell, '  private workflowContextCurrent(', '\n  }');
  assert.match(context, /this\.activeHostId === this\.composerHost[\s\S]*?this\.messageSessionCurrent\(this\.composerKey, this\.connectGeneration\)/,
    '导航上下文校验主机与会话归属');
  assert.match(context, /origin === 'subagent'[\s\S]*?parentSessionId === this\.snap\.subagentParentId/,
    '嵌套上下文要求当前选中行是父链一致的子会话');
  assert.match(context, /subagentParentId\.length === 0/,
    '根会话上下文保持可用');
  const childrenMethod = block(shell, '  private currentChildren(', '\n  }');
  assert.match(childrenMethod, /parent\.id !== this\.snap\.selectedSessionId \|\| parent\.id !== this\.composerSession/,
    '子名单仅来自当前真实选中会话');
  assert.match(childrenMethod, /parent\.origin !== 'subagent'[\s\S]*?parent\.parentSessionId !== this\.snap\.subagentParentId/,
    '嵌套子名单校验真实父链');
  assert.match(childrenMethod, /row\.id === this\.snap\.subagentParentId/,
    '子名单排除父级回跳');
  const openChild = block(shell, '  private openChild(', '\n  }');
  assert.match(openChild, /const sheetReady: boolean = fromWorkflow \? this\.sheet\.length === 0 : this\.sheet === 'agentRoster';/,
    '仅时间线无浮层或原子代理浮层允许进入子会话');
  assert.doesNotMatch(openChild, /row\.parentId !== \(this\.snap\.subagentParentId \|\| this\.composerSession\)/,
    '嵌套导航不得沿用父级回退目标');
  assert.match(openChild, /row\.parentId !== this\.composerSession/,
    '导航目标必须归属当前会话，防止嵌套上跳');
  assert.match(openChild, /row\.id === this\.snap\.subagentParentId/,
    '导航目标不得回跳到父级');
  assert.match(openChild, /fromWorkflow && \(this\.activeHostId !== this\.composerHost \|\| !this\.workflowContextCurrent\(\)/,
    '工作流导航校验主机与真实嵌套上下文');
  assert.match(openChild, /child\.parentSessionId !== row\.parentId/,
    '目标子会话须匹配真实父链');
  assert.match(openChild, /this\.readingEnteredSessionId = '';/);

  const guards = runInNewContext(stripTypeScriptTypes([
    block(helperSource, 'function workflowStatusValid(', '\n}'),
    block(helperSource, 'function workflowInfoValid(', '\n}'),
    block(helperSource, 'function sameWorkflowInfo(', '\n}'),
    '({ workflowInfoValid, sameWorkflowInfo })'
  ].join('\n')), {});
  const member = (seq, childId, status, phase) => {
    const rowValue = { seq, label: '成员' + seq, childId, status };
    if (phase !== undefined) rowValue.phase = phase;
    return rowValue;
  };
  const info = { id: 'wf-1', name: '发布流程', status: 'running', members: [
    member(0, 'C1', 'running', '构建'), member(1, 'C2', 'completed', '')
  ]};
  assert.equal(guards.workflowInfoValid(info), true);
  assert.equal(guards.workflowInfoValid({ ...info, status: 'completed', members: [] }), true, '空成员与终态合法');
  for (const bad of [undefined, { ...info, id: '' }, { ...info, id: 'x'.repeat(513) },
    { ...info, name: 'x'.repeat(513) }, { ...info, status: 'paused' },
    { ...info, members: [member(-1, 'C1', 'running')] },
    { ...info, members: [member(0.5, 'C1', 'running')] },
    { ...info, members: [member(0, 'C1', 'running'), member(0, 'C2', 'running')] },
    { ...info, members: [member(0, '', 'running')] },
    { ...info, members: [member(0, 'C1', 'bogus')] },
    { ...info, members: [{ ...member(0, 'C1', 'running'), label: 'x'.repeat(513) }] },
    { ...info, members: [{ ...member(0, 'C1', 'running'), phase: 'x'.repeat(513) }] },
    { ...info, members: Array.from({ length: 1025 }, (_, i) => member(i, 'C' + i, 'completed')) }]) {
    assert.equal(guards.workflowInfoValid(bad), false, '非法工作流信息必须拒绝：' + JSON.stringify(bad && bad.id));
  }
  assert.equal(guards.sameWorkflowInfo(info, { ...info, members: info.members.map(item => ({ ...item })) }), true);
  for (const changed of [
    { ...info, id: 'wf-2' }, { ...info, name: '别的' }, { ...info, status: 'failed' },
    { ...info, members: [{ ...info.members[0], seq: 9 }, info.members[1]] },
    { ...info, members: [{ ...info.members[0], label: '改' }, info.members[1]] },
    { ...info, members: [{ ...info.members[0], phase: '部署' }, info.members[1]] },
    { ...info, members: [{ ...info.members[0], childId: 'C9' }, info.members[1]] },
    { ...info, members: [{ ...info.members[0], status: 'failed' }, info.members[1]] },
    { ...info, members: info.members.slice(0, 1) }
  ]) {
    assert.equal(guards.sameWorkflowInfo(info, changed), false);
  }

  const { state, rows, events, tick } = fixture(shell, models, helperSource);
  const sessions = [{ id: 'A', cwd: '/ws' }, { id: 'B', cwd: '/ws2' }];
  state.hub = { snapshot: () => state.snap };
  const apply = (trajectory, selectedSessionId = 'A') => {
    state.applySnapshot({ phase: 'live', selectedSessionId, connected: true, sessionActionHost: 5, trajectory,
      pending: [], running: false, sessions, settings: [], plugins: [], models: [], archivedSessionIds: [] });
    tick();
    return events.splice(0);
  };
  const user = { ...message(0), speaker: 'user', at: 1, body: '你好' };
  const front = { ...message(1), speaker: 'assistant', at: 2, body: '前文' };
  const back = { ...message(3), speaker: 'assistant', at: 4, body: '后文' };
  const workflow = { ...message(2), kind: 'workflow', internal: true, speaker: 'assistant', at: 3,
    body: '', reasoning: '', workflow: info };
  apply([user, front, workflow, back]);
  let entries = state.conversationEntries();
  assert.equal(entries.length, 4, '工作流卡片在历史位置独立成行');
  assert.equal(entries[1].role, 'assistant');
  assert.equal(entries[1].body, '前文');
  assert.deepEqual(Array.from(entries[1].parts, part => part.kind), ['text']);
  assert.equal(entries[2].role, 'workflow');
  assert.equal(entries[2].body, '');
  assert.equal(entries[2].reasoning, '');
  assert.equal(entries[2].parts.length, 0);
  assert.equal(entries[2].item.kind, 'workflow');
  assert.equal(entries[2].item.workflow, info);
  assert.equal(entries[3].role, 'assistant');
  assert.equal(entries[3].body, '后文', '工作流卡片后的助手内容另起气泡，不并入卡片');
  assert.deepEqual(Array.from(entries[3].parts, part => part.text), ['后文']);
  assert.equal(rows.getData(2).entry.role, 'workflow');

  for (const bad of [undefined, { ...info, id: '' }, { ...info, status: 'bogus' },
    { ...info, members: [member(0, 'C1', 'bogus')] }, { ...info, members: [member(-1, 'C1', 'running')] },
    { ...info, members: [member(0, '', 'running')] }]) {
    apply([user, front, { ...workflow, workflow: bad }, back]);
    const badEntries = state.conversationEntries();
    assert.equal(badEntries.length, 2, '结构非法工作流不得成为行');
    assert.ok(badEntries.every(entry => entry.role !== 'workflow'));
  }
  const runningWorkflow = { ...workflow, id: 'wfr', workflow: { ...info, status: 'running', members: [member(0, 'C1', 'running')] } };
  apply([user, runningWorkflow, back]);
  entries = state.conversationEntries();
  assert.equal(entries.length, 3);
  assert.equal(entries[1].role, 'workflow', '运行中工作流以独立卡片展示');
  const activeEntry = entries[1];
  const memory = { id: runningWorkflow.workflow.id, run: { userOpen: true } };
  state.workflowViews = new WeakMap([[activeEntry, memory]]);
  const complete = { ...runningWorkflow, workflow: { ...runningWorkflow.workflow, status: 'completed', members: [member(0, 'C1', 'completed')] } };
  apply([user, complete, back]);
  const finished = state.conversationEntries()[1];
  assert.notEqual(finished.key, activeEntry.key);
  assert.equal(state.workflowViews.get(finished), memory, '工作流换行键时保留手动展开状态');
  state.workflowViews.set(activeEntry, { id: 'obsolete' });
  assert.equal(state.workflowViews.get(finished), memory, '旧行操作不应覆盖新行状态');
  apply([user, { ...complete, workflow: { ...complete.workflow, id: 'new-run' } }, back]);
  assert.equal(state.workflowViews.get(state.conversationEntries()[1]), undefined, '工作流 id 不同不得复用');
  assert.match(builder, /this\.workflowViews\.get\(entry\)/);
  assert.match(builder, /this\.workflowViews\.set\(entry, view\)/);
  assert.match(shell, /if \(selectionChanged\) \{[\s\S]*?this\.cachedEntries = \[\];/);
  apply([user, front, workflow, back]);
  entries = state.conversationEntries();
  const cardRow = rows.getData(2);
  const cardKey = cardRow.key;
  const cardRevision = state.conversationRevision;
  const sameEvents = apply([user, { ...front }, { ...workflow, workflow: { ...info, members: info.members.map(item => ({ ...item })) } }, { ...back }]);
  assert.deepEqual(sameEvents, [], '等价工作流投影不刷新列表');
  assert.equal(rows.getData(2), cardRow, '等价工作流投影复用原行对象');
  assert.equal(state.conversationRevision, cardRevision, '等价工作流投影不分配新版本');
  let priorKey = cardKey;
  for (const changed of [
    { ...info, name: '新流程' }, { ...info, status: 'completed' },
    { ...info, members: [{ ...info.members[0], status: 'completed' }, info.members[1]] },
    { ...info, members: [{ ...info.members[0], label: '新标签' }, info.members[1]] },
    { ...info, members: [{ ...info.members[0], phase: '部署' }, info.members[1]] },
    { ...info, members: [{ ...info.members[0], childId: 'C9' }, info.members[1]] },
    { ...info, members: [{ ...info.members[0], seq: 9 }, info.members[1]] },
    { ...info, members: info.members.slice(0, 1) }
  ]) {
    const beforeRevision = state.conversationRevision;
    apply([user, front, { ...workflow, workflow: changed }, back]);
    const changedRow = rows.getData(2);
    assert.equal(changedRow.entry.role, 'workflow');
    assert.notEqual(changedRow.key, priorKey, '工作流投影字段变化必须更新行键');
    assert.ok(state.conversationRevision > beforeRevision);
    assert.equal(changedRow.entry.item.workflow, changed);
    priorKey = changedRow.key;
  }

  const navMethods = ['selectedSession', 'messageSessionCurrent', 'workflowContextCurrent', 'workflowChildRows',
    'workflowChildIds', 'workflowMarkerAllowed', 'openWorkflowChild', 'currentChildren', 'openChild']
    .map(name => privateBlock(shell, name));
  const child = (id, parentId, mode, childState, title = '') => ({ id, title, name: '', mode, parentId,
    parentTitle: 'A', depth: 0, state: childState, durationMs: 0, tokensTotal: 0, createdAt: 0 });
  let rosterRows = [];
  const nav = runInNewContext(stripTypeScriptTypes('new class {\n' + navMethods.join('\n') + '\n}'), {
    buildSubagentRoster: () => ({ rows: rosterRows, runningCount: 0, historyCount: 0 }),
    SubagentRowState: { RUNNING: 'running', DONE: 'done', IDLE: 'idle' },
    TrajectoryKind: { WORKFLOW: 'workflow' },
    workflowInfoValid: guards.workflowInfoValid,
    sameWorkflowInfo: guards.sameWorkflowInfo,
    TAB_TASKS: 'tasks'
  });
  rosterRows = [child('C1', 'A', 'continuable', 'running', '子一'), child('C2', 'A', 'continuable', 'running'),
    child('C3', 'A', 'external', 'running'), child('C4', 'A', 'continuable', 'idle'),
    child('X1', 'B', 'continuable', 'running')];
  const navWorkflow = { id: 'wf-nav', name: '导航流程', status: 'running', members: [
    { seq: 0, label: '一', phase: '构建', childId: 'C1', status: 'running' },
    { seq: 1, label: '二', phase: '构建', childId: 'C2', status: 'completed' },
    { seq: 2, label: '外', childId: 'C3', status: 'running' },
    { seq: 3, label: '闲', childId: 'C4', status: 'running' },
    { seq: 4, label: '重复', childId: 'C1', status: 'running' }
  ]};
  const navItem = { ...message(2), kind: 'workflow', internal: true, body: '', reasoning: '', workflow: navWorkflow };
  const calls = [];
  const shown = [];
  Object.assign(nav, {
    active: true, detailOpen: true, connectBusy: false, composerKey: 'H:A', composerHost: 'H', composerSession: 'A',
    activeHostId: 'H', connectGeneration: 3, tab: 'sessions', sheet: '', attachBusy: false, sending: false,
    inlineParent: '', inlineHost: '', activeChildTitle: '', readingEnteredSessionId: 'old', readingAckAttempt: 'old',
    turnPanelOwner: 'H:A', turnPanelGeneration: 3, closeCalls: 0, closedSheets: [],
    snap: { selectedSessionId: 'A', subagentParentId: '', trajectory: [navItem],
      sessions: [{ id: 'A', running: false }, { id: 'B', running: false }] },
    hub: { snapshot: () => ({ selectedSessionId: nav.snap.selectedSessionId }),
      selectSubagent(parentId, childId, mode) {
        calls.push([parentId, childId, mode]);
        return Promise.resolve();
      } },
    closeSheet() { nav.closeCalls++; nav.closedSheets.push(nav.sheet); nav.sheet = ''; },
    showSelectedConversation(id, fromTasks) { shown.push([id, fromTasks]); }
  });
  assert.deepEqual(Array.from(nav.workflowChildIds(navWorkflow)), ['C1'], '仅当前父会话运行中的非外部子会话可导航');
  assert.deepEqual(Array.from(nav.workflowChildIds({ ...navWorkflow, status: 'bogus' })), []);
  nav.sheet = 'files';
  assert.deepEqual(Array.from(nav.workflowChildIds(navWorkflow)), [], '浮层打开时不计算导航子会话');
  nav.openWorkflowChild(navItem, 'C1');
  assert.deepEqual(calls, [], '浮层打开时不得导航');
  nav.sheet = '';
  nav.activeHostId = 'H2';
  assert.deepEqual(Array.from(nav.workflowChildIds(navWorkflow)), [], '主机归属不一致不得导航');
  nav.openWorkflowChild(navItem, 'C1');
  assert.deepEqual(calls, [], '主机归属不一致点击无效');
  nav.activeHostId = 'H';
  nav.snap.subagentParentId = 'P';
  assert.deepEqual(Array.from(nav.workflowChildIds(navWorkflow)), [], '模拟父级 P 未匹配真实父链不得进入下级');
  assert.deepEqual(Array.from(nav.currentChildren()), [], '模拟父级 P 子名单为空');
  nav.openWorkflowChild(navItem, 'C1');
  nav.openChild(rosterRows[0], true);
  assert.deepEqual(calls, [], '模拟父级 P 拒绝工作流与直接打开');
  nav.snap.subagentParentId = '';
  nav.composerSession = 'B';
  assert.deepEqual(Array.from(nav.workflowChildIds(navWorkflow)), [], '父会话不一致不得导航');
  nav.openWorkflowChild(navItem, 'C1');
  assert.deepEqual(calls, []);
  nav.composerSession = 'A';
  nav.hub.snapshot = () => ({ selectedSessionId: 'B' });
  assert.deepEqual(Array.from(nav.workflowChildIds(navWorkflow)), [], 'hub 当前会话不一致不得导航');
  nav.openWorkflowChild(navItem, 'C1');
  assert.deepEqual(calls, []);
  nav.hub.snapshot = () => ({ selectedSessionId: nav.snap.selectedSessionId });
  const keepTrajectory = nav.snap.trajectory;
  nav.snap.trajectory = [];
  nav.openWorkflowChild(navItem, 'C1');
  assert.deepEqual(calls, [], '轨迹已无等价工作流时旧回调不得导航');
  nav.snap.trajectory = keepTrajectory;
  for (const badChild of ['', 'C2', 'C3', 'C4', 'X1', 'missing']) {
    nav.openWorkflowChild(navItem, badChild);
  }
  assert.deepEqual(calls, [], '非运行中、外部、空闲、跨父会话或缺失子会话不得导航');
  nav.openWorkflowChild(navItem, 'C1');
  assert.deepEqual(Array.from(calls), [['A', 'C1', 'continuable']], '校验通过后经 openChild 选择子会话');
  assert.deepEqual(Array.from(shown), [['C1', false]]);
  assert.equal(nav.inlineParent, 'A');
  assert.equal(nav.inlineHost, 'H');
  assert.equal(nav.activeChildTitle, '子一');
  assert.equal(nav.readingEnteredSessionId, '');
  assert.equal(nav.readingAckAttempt, '');
  assert.equal(nav.closeCalls, 0, '时间线导航无需关闭浮层');

  calls.length = 0; shown.length = 0;
  nav.sheet = 'agentRoster';
  nav.turnPanelOwner = 'H:A';
  nav.turnPanelGeneration = 3;
  nav.openChild(rosterRows[0], true);
  assert.deepEqual(calls, [], '工作流入口不得绕过无浮层要求');
  nav.sheet = '';
  nav.openChild(rosterRows[0]);
  assert.deepEqual(calls, [], '原 openChild 仍要求 agentRoster 浮层');
  nav.sheet = 'agentRoster';
  nav.openChild(rosterRows[0]);
  assert.deepEqual(Array.from(calls), [['A', 'C1', 'continuable']], '原子代理浮层导航行为保持');
  assert.deepEqual(Array.from(nav.closedSheets), ['agentRoster']);
  calls.length = 0;
  nav.sheet = '';
  nav.activeHostId = 'H2';
  nav.openChild(rosterRows[0], true);
  assert.deepEqual(calls, [], '工作流入口直接调用 openChild 也校验主机归属');

  calls.length = 0; shown.length = 0;
  nav.sheet = '';
  nav.activeHostId = 'H';
  nav.active = true; nav.detailOpen = true; nav.connectBusy = false; nav.attachBusy = false; nav.sending = false;
  nav.composerHost = 'H'; nav.composerKey = 'H:C1'; nav.composerSession = 'C1';
  nav.turnPanelOwner = 'H:C1'; nav.turnPanelGeneration = 3;
  nav.snap.selectedSessionId = 'C1';
  nav.snap.subagentParentId = 'A';
  nav.snap.sessions = [
    { id: 'A', title: 'A', origin: '', parentSessionId: '', running: false },
    { id: 'C1', title: 'C1', origin: 'subagent', parentSessionId: 'A', running: true },
    { id: 'C2', title: 'C2', origin: 'subagent', parentSessionId: 'A', running: true },
    { id: 'G1', title: 'G1', origin: 'subagent', parentSessionId: 'C1', running: true },
    { id: 'G2', title: 'G2', origin: 'subagent', parentSessionId: 'C1', running: false }
  ];
  rosterRows = [
    child('G1', 'C1', 'continuable', 'running', '孙一'),
    child('G2', 'C1', 'continuable', 'done', '孙二'),
    child('GE', 'C1', 'external', 'running', '外部孙'),
    child('UP', 'A', 'continuable', 'running', '父级'),
    child('SB', 'A', 'continuable', 'running', '兄弟'),
    child('C1', 'C1', 'continuable', 'running', '自身'),
    child('A', 'C1', 'continuable', 'running', '祖级')
  ];
  const nestedWorkflow = { id: 'wf-nested', name: '嵌套流程', status: 'running', members: [
    { seq: 0, label: '孙一', phase: '构建', childId: 'G1', status: 'running' },
    { seq: 1, label: '孙二', childId: 'G2', status: 'running' },
    { seq: 2, label: '外部', childId: 'GE', status: 'running' },
    { seq: 3, label: '父级', childId: 'UP', status: 'running' },
    { seq: 4, label: '兄弟', childId: 'SB', status: 'running' },
    { seq: 5, label: '自身', childId: 'C1', status: 'running' },
    { seq: 6, label: '祖级', childId: 'A', status: 'running' }
  ]};
  const nestedItem = { ...navItem, id: 'ev-nested', workflow: nestedWorkflow };
  nav.snap.trajectory = [nestedItem];
  assert.deepEqual(Array.from(nav.currentChildren()).map(row => row.id), ['G1', 'G2'],
    '嵌套子名单仅保留当前会话直接子会话');
  assert.deepEqual(Array.from(nav.workflowChildIds(nestedWorkflow)), ['G1'],
    '嵌套工作流仅可打开运行中的直接子会话');
  nav.openWorkflowChild(nestedItem, 'G1');
  assert.deepEqual(Array.from(calls), [['C1', 'G1', 'continuable']], '真实嵌套工作流可打开下一级');
  assert.deepEqual(Array.from(shown), [['G1', false]]);
  assert.equal(nav.inlineParent, 'C1');
  assert.equal(nav.inlineHost, 'H');
  assert.equal(nav.activeChildTitle, '孙一');
  assert.equal(nav.readingEnteredSessionId, '');

  calls.length = 0; shown.length = 0;
  for (const badChild of ['G2', 'GE', 'UP', 'SB', 'C1', 'A']) {
    nav.openWorkflowChild(nestedItem, badChild);
  }
  assert.deepEqual(calls, [], '嵌套工作流拒绝非运行中、外部、父级、兄弟与自身成员');
  nav.openChild(rosterRows[3], true);
  nav.openChild(rosterRows[4], true);
  nav.openChild(rosterRows[5], true);
  nav.openChild(rosterRows[6], true);
  assert.deepEqual(calls, [], '嵌套工作流入口拒绝上跳父级、兄弟或自身');
  nav.sheet = 'agentRoster';
  nav.openChild(rosterRows[3]);
  nav.openChild(rosterRows[6]);
  assert.deepEqual(calls, [], '代理浮层入口同样拒绝嵌套上跳');
  assert.equal(nav.sheet, 'agentRoster', '拒绝上跳时不关闭浮层');
  nav.sheet = '';
  nav.openChild(rosterRows[0], true);
  assert.deepEqual(Array.from(calls), [['C1', 'G1', 'continuable']], '嵌套 openChild 可打开直接子会话');

  calls.length = 0; shown.length = 0;
  nav.snap.subagentParentId = 'P';
  assert.deepEqual(Array.from(nav.currentChildren()), [], '模拟父级 P 未匹配真实父链时嵌套子名单为空');
  assert.deepEqual(Array.from(nav.workflowChildIds(nestedWorkflow)), [], '模拟父级 P 不可打开嵌套工作流');
  nav.openWorkflowChild(nestedItem, 'G1');
  nav.openChild(rosterRows[0], true);
  assert.deepEqual(calls, [], '模拟父级 P 拒绝嵌套工作流与直接打开');
  for (const [patch, label] of [
    [{ origin: '', parentSessionId: 'A' }, '根会话 origin'],
    [{ origin: 'side', parentSessionId: 'A' }, '分支会话 origin'],
    [{ origin: 'subagent', parentSessionId: 'B' }, '父级不一致'],
    [{ origin: 'subagent', parentSessionId: '' }, '缺失父级']
  ]) {
    nav.snap.selectedSessionId = 'C1';
    nav.composerSession = 'C1';
    nav.composerKey = 'H:C1';
    nav.snap.subagentParentId = 'A';
    nav.snap.sessions = [
      { id: 'A', title: 'A', origin: '', parentSessionId: '', running: false },
      { id: 'C1', title: 'C1', origin: 'subagent', parentSessionId: 'A', running: true, ...patch }
    ];
    assert.deepEqual(Array.from(nav.currentChildren()), [], label + '不得产生嵌套子名单');
    assert.deepEqual(Array.from(nav.workflowChildIds(nestedWorkflow)), [], label + '不得打开嵌套工作流');
    calls.length = 0;
    nav.openWorkflowChild(nestedItem, 'G1');
    nav.openChild(rosterRows[0], true);
    assert.deepEqual(calls, [], label + '不得打开嵌套子会话');
  }
}

function verifySessionReferences(shell, helperSource) {
  const row = block(shell, '  ConversationEntryRow(entry: ConversationEntry) {', '\n  }');
  const userAt = row.indexOf("} else if (entry.role === 'user') {");
  assert.ok(userAt > 0, '缺少用户气泡分支');
  const userBranch = row.slice(userAt);
  assert.match(shell, /import \{ MobileReferenceText \} from '\.\/MobileReferenceText';/);
  assert.match(referenceText, /@Component\s+export struct MobileReferenceText\s*\{/);
  assert.match(referenceText, /@Prop text: string = '';/);
  assert.match(referenceText, /@Prop labels: string\[\] = \[\];/);
  assert.match(userBranch,
    /if \(entry\.sessionLabels !== undefined && entry\.sessionLabels\.length > 0\) \{\s*MobileReferenceText\(\{\s*text: entry\.body,\s*labels: entry\.sessionLabels,\s*family: this\.chatTextFamily,\s*bodySize: this\.chatBodyFontSize,\s*dark: this\.nativeDark\s*\}\)\s*\} else if \(entry\.item\.userAttachments\?\.length && entry\.body\.includes\('DSHM-'\)\) \{\s*MobileImportedMessage\(\{\s*text: entry\.body, split: this\.importReceiptOffset\(entry\.body, entry\.item\.userAttachments\),\s*family: this\.chatTextFamily, bodySize: this\.chatBodyFontSize, dark: this\.nativeDark\s*\}\)\s*\} else \{\s*Text\(entry\.body\)/,
    '仅带结构化引用标签的用户气泡使用 MobileReferenceText');
  assert.match(shell, /import \{ MobileRecallDetails \} from '\.\/MobileRecallDetails';/);
  assert.match(userBranch,
    /\.justifyContent\(FlexAlign\.End\)\s*if \(entry\.sessionRecallStats !== undefined && entry\.sessionRecallStats\.length > 0\) \{\s*MobileRecallDetails\(\{ stats: entry\.sessionRecallStats \}\)\s*\}\s*\}\s*\.width\('100%'\)\s*\.alignItems\(HorizontalAlign\.End\)/,
    '仅带合法引用统计的用户气泡在气泡下方按需展示 MobileRecallDetails');
  assert.ok(!/JSON\.stringify|sessionId/.test(userBranch), '用户气泡不展示 JSON 或会话 id');
  assert.match(userBranch, /this\.userMessageActions\(entry\)\.catch/);
  assert.match(block(shell, '  private async userMessageActions(', '\n  }'),
    /copyMobileText\(this\.getUIContext\(\), entry\.body\)/, '长按复制保持原文 body');

  const { state, events, tick } = fixture(shell, models, helperSource);
  const labelsOf = entry => {
    assert.ok(entry !== undefined, '缺少对话条目');
    assert.ok(Array.isArray(entry.sessionLabels), '缺少结构化会话引用标签');
    return Array.from(entry.sessionLabels);
  };
  const apply = trajectory => {
    state.applySnapshot({ phase: 'live', selectedSessionId: 'A', connected: true, sessionActionHost: 5, trajectory,
      pending: [], running: false, sessions: [], settings: [], plugins: [], models: [], archivedSessionIds: [] });
    tick();
    events.splice(0);
    return state.conversationEntries();
  };
  const text = '@Copperkite Harbor Shipping Code Reply';
  const human = (id, extra = {}) => ({
    ...message(0), id, at: 26, kind: 'message', speaker: 'user', body: text, userText: text,
    internal: false, humanPrompt: true, relayKind: undefined, relaySender: undefined, relayReason: undefined, ...extra
  });
  const injectBody = '## Referenced sessions\n{"messages":[{"role":"user","content":"raw private transcript"}]}';
  const inject = (id, labels, extra = {}) => ({
    ...message(0), id, at: 27, kind: 'message', speaker: 'user', body: injectBody,
    internal: true, sessionRecallLabels: labels, ...extra
  });

  let entries = apply([human('ev-26'), inject('ev-27', ['Copperkite Harbor Shipping Code Reply'])]);
  assert.equal(entries.length, 1, '注入事件 internal 不成为气泡');
  assert.equal(entries[0].id, 'user:ev-26');
  assert.equal(entries[0].role, 'user');
  assert.equal(entries[0].body, text, '用户原文不被注入正文污染');
  assert.deepEqual(labelsOf(entries[0]), ['Copperkite Harbor Shipping Code Reply']);
  assert.ok(!entries.some(entry => entry.body.includes('Referenced sessions')));

  entries = apply([human('ev-26'), inject('ev-27', ['A', 'B', 'A', '', 'C'])]);
  assert.deepEqual(labelsOf(entries[0]), ['A', 'B', 'C'], '标签去重保序并过滤空值');
  entries = apply([human('ev-26'), inject('ev-27', ['A', 7, null, 'B'])]);
  assert.deepEqual(labelsOf(entries[0]), ['A', 'B'], '非法标签元素不进入投影');

  apply([human('ev-26'), inject('ev-27', ['Alpha'])]);
  const beforeKey = state.cachedEntries[0].key;
  const beforeRevision = state.conversationRevision;
  entries = apply([human('ev-26'), inject('ev-27', ['Alpha'])]);
  assert.equal(entries[0].key, beforeKey, '等价标签重投影复用行键');
  assert.equal(state.conversationRevision, beforeRevision);
  entries = apply([human('ev-26'), inject('ev-27', ['Beta'])]);
  assert.notEqual(entries[0].key, beforeKey, '标签变化刷新等价键');
  assert.deepEqual(labelsOf(entries[0]), ['Beta']);

  // 多轮各自配对，注入消息本身均隐藏。
  entries = apply([
    human('ev-26'), inject('ev-27', ['Alpha']),
    human('ev-28', { body: '@Beta 第二条', userText: '@Beta 第二条' }), inject('ev-29', ['Beta'])
  ]);
  assert.deepEqual(Array.from(entries.map(entry => entry.role)), ['user', 'user']);
  assert.deepEqual(labelsOf(entries[0]), ['Alpha']);
  assert.deepEqual(labelsOf(entries[1]), ['Beta']);

  // 缺邻接、序号不连续、非人类/非注入、伪造或仅正文相同均不得误匹配。
  assert.equal(apply([human('ev-26')])[0].sessionLabels, undefined, '缺下一条不匹配');
  assert.equal(apply([human('ev-26')])[0].sessionRecallStats, undefined, '普通用户气泡无引用统计');
  assert.equal(apply([inject('ev-27', ['Alpha'])]).length, 0, '无前一条人类消息的注入不成为气泡');
  assert.equal(apply([human('ev-26'), human('ev-27')])[0].sessionLabels, undefined, '相邻普通消息不匹配');
  assert.equal(apply([human('ev-26'), inject('ev-28', ['Alpha'])])[0].sessionLabels, undefined, '序号断档不匹配');
  assert.equal(apply([human('ev-26'), inject('ev-026', ['Alpha'])])[0].sessionLabels, undefined, '非规范序号不匹配');
  assert.equal(apply([human('ev-26'), inject('ev-27', ['Alpha'], { internal: false })])[0].sessionLabels,
    undefined, '未标 internal 的注入事件不匹配且不泄露引用正文到前一条');
  assert.equal(apply([human('ev-26', { humanPrompt: false }), inject('ev-27', ['Alpha'])])[0].sessionLabels,
    undefined, '非 humanPrompt 原始消息不匹配');
  assert.equal(apply([human('ev-26', { humanPrompt: undefined }), inject('ev-27', ['Alpha'])])[0].sessionLabels,
    undefined, '缺失 humanPrompt 不按正文猜测');
  assert.equal(apply([human('ev-26', { speaker: 'assistant' }), inject('ev-27', ['Alpha'])])[0].sessionLabels,
    undefined, '非 user speaker 不匹配');
  assert.equal(apply([human('ev-26'), inject('ev-27', ['Alpha'], { speaker: 'assistant' })])[0].sessionLabels,
    undefined, '非 user 注入不匹配');
  assert.equal(apply([human('ev-26'), inject('ev-27', ['Alpha'], { kind: 'tool' })])[0].sessionLabels,
    undefined, '非消息注入不匹配');
  assert.equal(apply([human('ev-26'), inject('ev-27', ['Alpha'], { humanPrompt: true })])[0].sessionLabels,
    undefined, '注入事件不得同时冒充人类输入');
  assert.equal(apply([human('ev-26', { relayKind: 'agent-message' }), inject('ev-27', ['Alpha'])])[0].sessionLabels,
    undefined, '委派传话不匹配');
  assert.equal(apply([inject('ev-26', ['Other'], { humanPrompt: true, internal: true }), inject('ev-27', ['Alpha'])]).length,
    0, 'internal 事件即使伪造 humanPrompt 也不匹配');
  assert.equal(apply([human('ev-26', { body: '@Alpha', userText: '@Alpha' }), human('ev-27', { body: '@Alpha' })])[0].sessionLabels,
    undefined, '仅正文同名标签不匹配');
  assert.equal(apply([human('ev-26'), inject('ev-27', [])])[0].sessionLabels, undefined, '空标签列表不匹配');
  assert.equal(apply([human('ev-26'), inject('ev-27', ['', ' '.repeat(300)])])[0].sessionLabels,
    undefined, '空或超长标签不匹配');
  entries = apply([inject('ev-27', ['Alpha'], { body: injectBody })]);
  assert.equal(entries.some(entry => entry.body.includes('Referenced sessions')), false,
    '缺少邻接人类消息的注入事件仍不得展示原文');
  entries = apply([human('ev-26', { body: '@Alpha', userText: '@Alpha' })]);
  assert.equal(entries[0].sessionLabels, undefined);
  entries = apply([human('ev-26'), inject('ev-27', ['Alpha'], { userAttachments: [{ kind: 'file', name: 'x' }] })]);
  assert.equal(entries.length, 1, '注入附件不投影到用户条目');
  assert.equal(entries[0].item.userAttachments, undefined);

  const stats = [
    { label: 'Alpha', retained: 3, omitted: 1, truncated: false },
    { label: 'Alpha', retained: 0, omitted: 0, truncated: true }
  ];
  const statsOf = entry => entry.sessionRecallStats === undefined
    ? undefined : JSON.parse(JSON.stringify(entry.sessionRecallStats));
  entries = apply([human('ev-26'), inject('ev-27', ['Alpha'], { sessionRecallStats: stats })]);
  assert.deepEqual(statsOf(entries[0]), stats, '引用统计随同一紧邻用户消息投影');
  assert.ok(!entries.some(entry => entry.body.includes('Referenced sessions')));
  entries[0].sessionRecallStats[0].label = 'mutated';
  assert.equal(stats[0].label, 'Alpha', '条目统计不得共享源数组和元素引用');
  entries = apply([human('ev-26'), inject('ev-27', ['Alpha'], { sessionRecallStats: stats })]);
  assert.deepEqual(statsOf(entries[0]), stats);
  entries = apply([human('ev-26'), inject('ev-27', ['Alpha'], { sessionRecallStats: [stats[0]] })]);
  assert.equal(entries[0].sessionRecallStats.length, 1, '统计变化刷新条目');
  entries = apply([human('ev-26'), inject('ev-27', ['Alpha'], { sessionRecallStats: stats })]);
  assert.equal(entries[0].sessionRecallStats.length, 2);
  for (const bad of [[], undefined, [{ label: 'Alpha', retained: 3, omitted: 1 }],
    [{ label: 'Alpha', retained: -1, omitted: 1, truncated: false }],
    [{ label: 'Alpha', retained: 1.5, omitted: 0, truncated: false }],
    [{ label: 'Alpha', retained: 3, omitted: 1, truncated: 'false' }],
    [{ label: '', retained: 3, omitted: 1, truncated: false }]]) {
    entries = apply([human('ev-26'), inject('ev-27', ['Alpha'], { sessionRecallStats: bad })]);
    assert.equal(entries[0].sessionRecallStats, undefined, '缺失或畸形统计不显示部分统计');
    assert.deepEqual(labelsOf(entries[0]), ['Alpha'], '统计畸形不影响原标签投影');
  }
  assert.equal(apply([human('ev-26'), inject('ev-28', ['Alpha'], { sessionRecallStats: stats })])[0].sessionRecallStats,
    undefined, '序号断档不附加统计');
  const beforeStatsKey = apply([human('ev-26'), inject('ev-27', ['Alpha'], { sessionRecallStats: stats })])[0].key;
  entries = apply([human('ev-26'), inject('ev-27', ['Alpha'], { sessionRecallStats: stats })]);
  assert.equal(entries[0].key, beforeStatsKey, '等价统计重投影复用行键');
  entries = apply([human('ev-26'), inject('ev-27', ['Alpha'], { sessionRecallStats: [stats[0]] })]);
  assert.notEqual(entries[0].key, beforeStatsKey, '统计变化刷新等价键');
}

function verifyAgentLink(shell, helperSource) {
  const resource = JSON.parse(readFileSync(new URL('../phone/src/main/resources/base/element/mobile_agent_link.json', import.meta.url), 'utf8'));
  assert.ok(Array.isArray(resource.string) && resource.string.some(entry => entry.name === 'mobile_agent_link_open'
    && typeof entry.value === 'string' && entry.value.includes('%s')), '新增子智能体跳转无障碍文案');
  assert.ok(shell.includes("$r('app.string.mobile_agent_link_open'"), '可导航子智能体行使用独立打开文案');

  const row = block(shell, '  InlineToolRow(item: TrajectoryItem) {', '\n  }');
  assert.match(row, /\.accessibilityDescription\(this\.toolRowDescription\(item\)\)/,
    '工具行无障碍说明区分可跳转子智能体与普通展开');
  assert.match(row, /if \(!this\.openSubagentChild\(item\)\) \{\s*this\.openToolDetail\(item\);\s*\}/,
    '可导航子智能体点击跳转，其余工具行打开详情浮窗');
  assert.ok(!row.includes('this.toggleTool(item.id)') && row.includes('this.openToolDetail(item)'), '普通工具详情不再原地展开');

  const linkId = block(shell, '  private subagentLinkId(', '\n  }');
  assert.match(linkId, /if \(item\.kind !== TrajectoryKind\.SUBAGENT\) \{\s*return '';\s*\}/,
    '其他工具行在读取链接字段前短路');
  assert.match(linkId, /item\.subagentChildId/, '仅使用 TrajectoryItem 的 subagentChildId');
  assert.match(linkId, /childId\.length > 512/, '超长 childId 不参与导航');
  const marker = block(shell, '  private subagentMarkerAllowed(', '\n  }');
  assert.match(marker, /const trajectory: TrajectoryItem\[\] = this\.snap\.trajectory;[\s\S]*?current\.id === item\.id && this\.subagentLinkId\(current\) === childId/,
    '卡片归属要求当前轨迹存在同 id 同 childId 条目');
  const relayFns = ['agentRelayTitle','agentRelayBody'].map(name => block(shell, '  private ' + name + '(', '\n  }')).join('\n');
  const relay = runInNewContext(stripTypeScriptTypes('class Relay {\n' + relayFns + '\n} new Relay()'), {
    $r: id => id, maskedDisplay: s => s.replace('private','***')
  });
  relay.snap = {subagentParentId:''};
  assert.equal(relay.agentRelayTitle({relaySender:'C'}),'app.string.mobile_agent_child_message');
  relay.snap.subagentParentId='P';
  assert.equal(relay.agentRelayTitle({relaySender:'P'}),'app.string.mobile_agent_task');
  assert.equal(relay.agentRelayTitle({relaySender:'C'}),'app.string.mobile_agent_peer_message');
  const omitted = 'It sent you a message just before finishing, so its closing message is omitted.';
  assert.equal(relay.agentRelayBody({item:{relayKind:'agent-message'},body:omitted}),omitted);
  assert.equal(relay.agentRelayBody({item:{relayKind:'subagent-settled'},body:omitted}),'app.string.mobile_agent_already_sent');
  assert.equal(relay.agentRelayBody({item:{relayKind:'agent-message'},body:'private'}),'***');
  const taskRow = block(shell, '  TaskSessionRow(row: TaskRow, variant: string) {', '\n  }');
  assert.ok(taskRow.includes(".enabled(row.subagentMode !== 'external')"));
  assert.ok(taskRow.includes('mobile_agent_task_parent') && taskRow.includes('Text(row.meta)'));
  const task = block(shell, '  private agentTaskRow(', '\n  }');
  const taskFactory = runInNewContext(stripTypeScriptTypes('class Tasks {\n'+task+'\n} new Tasks()'), {
    maskedDisplay: s=>s.replace('private','***'), subagentModeLabel: s=>s, subagentMetaLabel: ()=>'3s',
    SubagentRowState: {RUNNING:'running',DONE:'done'}
  });
  const sourceTask = {id:'id',mode:'one-shot',parentId:'A',parentTitle:'private',title:'Task',state:'running',depth:1};
  const builtTask = taskFactory.agentTaskRow(sourceTask);
  assert.equal(builtTask.hint,'***');
  assert.equal(builtTask.meta,'one-shot · 3s');
  assert.notEqual(builtTask.key,taskFactory.agentTaskRow({...sourceTask,parentId:'B'}).key);
  assert.notEqual(builtTask.key,taskFactory.agentTaskRow({...sourceTask,mode:'external'}).key);
  const linkRow = block(shell, '  private subagentLinkRow(', '\n  }');
  assert.match(linkRow, /this\.attachBusy \|\| this\.sending \|\| !this\.workflowContextCurrent\(\)/,
    '复用工作流主机、代际与无浮层上下文校验');
  assert.match(linkRow, /const parent: SessionListItem \| undefined = this\.selectedSession\(\);[\s\S]*?parent\.id !== this\.composerSession/,
    '校验当前父会话与输入会话一致');
  assert.match(linkRow, /const children: SubagentRosterRow\[\] = this\.currentChildren\(\);/,
    '在当前父子名单中匹配真实子会话');
  assert.match(linkRow, /child\.id === childId/, '真实子会话 id 须与卡片 childId 一致');
  assert.match(linkRow, /child\.parentId === parent\.id/, '子会话须归属当前父会话');
  assert.match(linkRow, /child\.parentId === this\.composerSession/, '子会话须归属当前输入会话');
  assert.match(linkRow, /return child;/, '匹配后返回真实子名单行');
  assert.doesNotMatch(linkRow, /child\.mode\s*===\s*['"]continuable['"]\s*\)/,
    '普通子智能体链接不得仅限 continuable，应允许 one-shot 与 unknown');
  assert.ok(!linkRow.includes('SubagentRowState.RUNNING') && !linkRow.includes("member.status !== 'running'"),
    '子智能体链接不复制工作流仅运行中限制');
  const openLink = block(shell, '  private openSubagentChild(', '\n  }');
  assert.match(openLink, /this\.subagentMarkerAllowed\(item\)[\s\S]*?this\.subagentLinkRow\(item\)[\s\S]*?this\.openChild\(row, true\);/,
    '点击子智能体复用卡片归属校验与 openChild(row, true)');
  const description = block(shell, '  private toolRowDescription(', '\n  }');
  assert.match(description, /this\.subagentLinkRow\(item\) !== undefined[\s\S]*?mobile_agent_link_open[\s\S]*?return \$r\('app\.string\.chat_expand'\)/,
    '不可导航时播报展开详情');
  assert.match(block(helperSource, 'function sameConversationItem(', '\n}'),
    /a\.subagentChildId === b\.subagentChildId/, '轨迹等价比较包含 subagentChildId');

  const navNames = ['selectedSession', 'messageSessionCurrent', 'workflowContextCurrent', 'subagentLinkId',
    'subagentMarkerAllowed', 'subagentLinkRow', 'openSubagentChild', 'currentChildren', 'openChild',
    'toolRowDescription', 'toggleTool'];
  const navMethods = [];
  const navSeeds = new Set(navNames);
  const navExpanded = new Set(['subagentLinkId', 'subagentMarkerAllowed', 'subagentLinkRow', 'openSubagentChild']);
  for (let i = 0; i < navNames.length; i++) {
    const name = navNames[i];
    const body = privateBlock(shell, name);
    navMethods.push(body);
    if (!navSeeds.has(name) || navExpanded.has(name)) {
      for (const match of body.matchAll(/this\.(\w+)\(/g)) {
        const next = match[1];
        if (navNames.includes(next)) continue;
        if (shell.includes('  private ' + next + '(') || shell.includes('  private async ' + next + '(')) {
          navNames.push(next);
        }
      }
    }
  }
  const child = (id, parentId, mode, childState, title = '') => ({ id, title, name: '', mode, parentId,
    parentTitle: 'A', depth: 0, state: childState, durationMs: 0, tokensTotal: 0, createdAt: 0 });
  let rosterRows = [];
  const nav = runInNewContext(stripTypeScriptTypes('new class {\n' + navMethods.join('\n') + '\n}'), {
    buildSubagentRoster: () => ({ rows: rosterRows, runningCount: 0, historyCount: 0 }),
    SubagentRowState: { RUNNING: 'running', DONE: 'done', IDLE: 'idle' },
    TrajectoryKind: { SUBAGENT: 'subagent', WORKFLOW: 'workflow', TOOL: 'tool' },
    TAB_TASKS: 'tasks', $r: key => key,
    subagentItemTitle: item => item.subagentName || item.title || ''
  });
  const agent = (id, childId, extra = {}) => {
    const item = { ...message(2), id, kind: 'subagent', internal: false, speaker: 'assistant', at: 3,
      body: '', reasoning: '', title: '普通智能体', subagentName: '普通智能体' };
    if (childId !== undefined) item.subagentChildId = childId;
    return Object.assign(item, extra);
  };
  const itemC1 = agent('ev-2', 'C1');
  const itemC2 = agent('ev-3', 'C2', { title: '已完成成员', subagentName: '已完成成员' });
  const itemC3 = agent('ev-4', 'C3');
  const itemExternal = agent('ev-5', 'E1');
  const itemOneShot = agent('ev-6', 'S1');
  const itemUnknown = agent('ev-11', 'U1');
  const itemForgedMode = agent('ev-12', 'F1');
  const itemEmptyMode = agent('ev-13', 'M1');
  const itemOtherParent = agent('ev-7', 'X1');
  const itemNoChild = agent('ev-8', undefined);
  const itemMissing = agent('ev-9', 'missing');
  const itemForged = agent('ev-10', 'bad child');
  const toolItem = { ...message(1), id: 'ev-tool', kind: 'tool', internal: false, toolName: 'bash',
    title: '', subagentName: '', subagentChildId: 'C1' };
  const calls = [];
  const shown = [];
  Object.assign(nav, {
    active: true, detailOpen: true, connectBusy: false, composerKey: 'H:A', composerHost: 'H', composerSession: 'A',
    activeHostId: 'H', connectGeneration: 3, tab: 'sessions', sheet: '', attachBusy: false, sending: false,
    expandedTools: [],
    inlineParent: '', inlineHost: '', activeChildTitle: '', readingEnteredSessionId: 'old', readingAckAttempt: 'old',
    turnPanelOwner: 'H:A', turnPanelGeneration: 3, closeCalls: 0,
    snap: { selectedSessionId: 'A', subagentParentId: '', sessions: [{ id: 'A', running: false }, { id: 'B', running: false }],
      trajectory: [itemC1, itemC2, itemC3, itemExternal, itemOneShot, itemUnknown, itemForgedMode,
        itemEmptyMode, itemOtherParent, itemNoChild, itemMissing, itemForged, toolItem] },
    hub: { snapshot: () => ({ selectedSessionId: nav.snap.selectedSessionId }),
      selectSubagent(parentId, childId, mode) {
        calls.push([parentId, childId, mode]);
        return Promise.resolve();
      } },
    closeSheet() { nav.closeCalls++; nav.sheet = ''; },
    showSelectedConversation(id, fromTasks) { shown.push([id, fromTasks]); }
  });
  rosterRows = [
    child('C1', 'A', 'continuable', 'running', '子一'),
    child('C2', 'A', 'continuable', 'done', '子二'),
    child('C3', 'A', 'continuable', 'idle', '子三'),
    child('E1', 'A', 'external', 'running', '外部'),
    child('S1', 'A', 'one-shot', 'done', '一次'),
    child('U1', 'A', 'unknown', 'running', '未知'),
    child('F1', 'A', 'forged', 'running', '伪造'),
    child('M1', 'A', '', 'running', '空模式'),
    child('X1', 'B', 'continuable', 'running', '他父')
  ];
  let contextCalls = 0;
  let rosterCalls = 0;
  const originalContext = nav.workflowContextCurrent.bind(nav);
  nav.workflowContextCurrent = () => { contextCalls++; return originalContext(); };
  const originalChildren = nav.currentChildren.bind(nav);
  nav.currentChildren = () => { rosterCalls++; return originalChildren(); };
  const reset = () => { calls.length = 0; shown.length = 0; contextCalls = 0; rosterCalls = 0; };

  reset();
  assert.equal(nav.openSubagentChild(toolItem), false, '非 SUBAGENT 工具行即使带字段也不导航');
  assert.equal(nav.openSubagentChild(itemNoChild), false, '缺 subagentChildId 不导航');
  assert.equal(nav.openSubagentChild(itemForged), false, '非法 childId 不导航');
  assert.deepEqual(calls, [], '其他工具行点击不触发子会话选择');
  assert.equal(contextCalls, 0, '其他工具行点击在上下文校验前短路');
  assert.equal(rosterCalls, 0, '其他工具行点击不重建子名单');
  reset();
  assert.equal(nav.subagentLinkRow(toolItem), undefined, '普通工具行描述查询不进入子名单');
  assert.equal(nav.subagentLinkRow(itemNoChild), undefined, '缺 childId 描述查询不进入子名单');
  assert.equal(contextCalls, 0, '普通工具行描述查询不触发上下文校验');
  assert.equal(rosterCalls, 0, '普通工具行描述查询不重建子名单');

  reset();
  assert.equal(nav.openSubagentChild(itemC1), true, '运行中 continuable 子会话可导航');
  assert.deepEqual(Array.from(calls), [['A', 'C1', 'continuable']], '跳转使用真实父子会话与模式');
  assert.deepEqual(Array.from(shown), [['C1', false]]);
  assert.equal(nav.inlineParent, 'A');
  assert.equal(nav.inlineHost, 'H');
  assert.equal(nav.activeChildTitle, '子一');
  assert.equal(nav.readingEnteredSessionId, '');
  assert.equal(nav.readingAckAttempt, '');
  assert.equal(nav.closeCalls, 0, '时间线子智能体链接无需关闭浮层');

  reset();
  assert.equal(nav.openSubagentChild(itemC2), true, '已完成非运行 continuable 子会话可导航');
  assert.deepEqual(Array.from(calls), [['A', 'C2', 'continuable']]);
  assert.equal(nav.activeChildTitle, '子二');
  reset();
  assert.equal(nav.openSubagentChild(itemC3), true, '空闲 continuable 子会话可导航');
  assert.deepEqual(Array.from(calls), [['A', 'C3', 'continuable']]);

  reset();
  const oneShotLink = nav.subagentLinkRow(itemOneShot);
  assert.ok(oneShotLink, 'one-shot 真实子会话返回链接行');
  assert.equal(oneShotLink.mode, 'one-shot', 'one-shot 链接保留原 mode');
  assert.equal(nav.openSubagentChild(itemOneShot), true, '真实匹配 one-shot 子会话可只读导航');
  assert.deepEqual(Array.from(calls), [['A', 'S1', 'one-shot']], 'one-shot 使用原 mode 只读跳转');
  assert.deepEqual(Array.from(shown), [['S1', false]]);
  assert.equal(nav.inlineParent, 'A');
  assert.equal(nav.inlineHost, 'H');
  assert.equal(nav.activeChildTitle, '一次');
  assert.equal(nav.readingEnteredSessionId, '');
  assert.equal(nav.readingAckAttempt, '');
  assert.equal(nav.toolRowDescription(itemOneShot), 'app.string.mobile_agent_link_open', 'one-shot 行播报打开子会话');

  reset();
  const unknownLink = nav.subagentLinkRow(itemUnknown);
  assert.ok(unknownLink, 'unknown 真实子会话返回链接行');
  assert.equal(unknownLink.mode, 'unknown', 'unknown 链接保留原 mode');
  assert.equal(nav.openSubagentChild(itemUnknown), true, '真实匹配 unknown 子会话可只读导航');
  assert.deepEqual(Array.from(calls), [['A', 'U1', 'unknown']], 'unknown 使用原 mode 只读跳转');
  assert.deepEqual(Array.from(shown), [['U1', false]]);
  assert.equal(nav.inlineParent, 'A');
  assert.equal(nav.inlineHost, 'H');
  assert.equal(nav.activeChildTitle, '未知');
  assert.equal(nav.readingEnteredSessionId, '');
  assert.equal(nav.readingAckAttempt, '');
  assert.equal(nav.toolRowDescription(itemUnknown), 'app.string.mobile_agent_link_open', 'unknown 行播报打开子会话');

  for (const [item, label] of [[itemExternal, '外部'], [itemForgedMode, '伪造模式'], [itemEmptyMode, '空模式'],
    [itemOtherParent, '跨父会话'], [itemMissing, '名单缺失'], [itemForged, '非法 childId']]) {
    reset();
    assert.equal(nav.subagentLinkRow(item), undefined, label + '描述查询不返回链接');
    assert.equal(nav.openSubagentChild(item), false, label + '子会话不得导航');
    assert.equal(nav.toolRowDescription(item), 'app.string.chat_expand', label + '仍播报展开详情');
    assert.deepEqual(calls, [], label + '子会话不得选择');
  }

  const childGuard = nav.currentChildren;
  nav.currentChildren = () => rosterRows;
  reset();
  for (const [item, label] of [[itemExternal, '外部'], [itemForgedMode, '伪造模式'], [itemEmptyMode, '空模式'],
    [itemOtherParent, '跨父会话'], [itemMissing, '名单缺失']]) {
    assert.equal(nav.subagentLinkRow(item), undefined, '名单夹带' + label + '时仍拒绝链接');
    assert.equal(nav.openSubagentChild(item), false, '名单夹带' + label + '时仍拒绝导航');
  }
  assert.deepEqual(calls, [], '名单夹带不合规行不得触发子会话选择');
  nav.currentChildren = childGuard;
  reset();
  nav.expandedTools = [];
  assert.equal(nav.openSubagentChild(itemExternal), false);
  nav.toggleTool(itemExternal.id);
  assert.deepEqual(Array.from(nav.expandedTools), ['ev-5'], '不可导航时仍执行原展开行为');
  nav.toggleTool(itemExternal.id);
  assert.deepEqual(Array.from(nav.expandedTools), [], '原展开行为可再次收起');

  for (const [item, label] of [[itemC1, 'continuable'], [itemOneShot, 'one-shot'], [itemUnknown, 'unknown']]) {
    reset();
    Object.assign(nav, { sheet: '', attachBusy: false, sending: false, connectBusy: false, active: true,
      detailOpen: true, activeHostId: 'H', composerSession: 'A' });
    nav.snap.subagentParentId = '';
    nav.hub.snapshot = () => ({ selectedSessionId: nav.snap.selectedSessionId });
    nav.sheet = 'files';
    assert.equal(nav.subagentLinkRow(item), undefined, label + '浮层打开时不得返回链接');
    assert.equal(nav.openSubagentChild(item), false, label + '浮层打开时不得导航');
    nav.sheet = '';
    nav.attachBusy = true;
    assert.equal(nav.openSubagentChild(item), false, label + '附件忙碌时不得导航');
    nav.attachBusy = false;
    nav.sending = true;
    assert.equal(nav.openSubagentChild(item), false, label + '发送中不得导航');
    nav.sending = false;
    nav.connectBusy = true;
    assert.equal(nav.openSubagentChild(item), false, label + '连接中不得导航');
    nav.connectBusy = false;
    nav.active = false;
    assert.equal(nav.openSubagentChild(item), false, label + '非活跃页面不得导航');
    nav.active = true;
    nav.detailOpen = false;
    assert.equal(nav.openSubagentChild(item), false, label + '详情关闭后不得导航');
    nav.detailOpen = true;
    nav.activeHostId = 'H2';
    assert.equal(nav.openSubagentChild(item), false, label + '主机不一致不得导航');
    nav.activeHostId = 'H';
    nav.snap.subagentParentId = 'P';
    assert.equal(nav.openSubagentChild(item), false, label + '子会话页面不得再进入下级');
    nav.snap.subagentParentId = '';
    nav.composerSession = 'B';
    assert.equal(nav.openSubagentChild(item), false, label + '输入会话不一致不得导航');
    nav.composerSession = 'A';
    nav.hub.snapshot = () => ({ selectedSessionId: 'B' });
    assert.equal(nav.openSubagentChild(item), false, label + 'hub 当前会话不一致不得导航');
    nav.hub.snapshot = () => ({ selectedSessionId: nav.snap.selectedSessionId });
    assert.deepEqual(calls, [], label + '上下文不满足时不得触发子会话选择');
  }

  const keepTrajectory = nav.snap.trajectory;
  for (const [item, label] of [[itemC1, 'continuable'], [itemOneShot, 'one-shot'], [itemUnknown, 'unknown']]) {
    reset();
    nav.snap.trajectory = [];
    assert.equal(nav.openSubagentChild(item), false, label + '轨迹无等价条目时旧卡片不得导航');
    nav.snap.trajectory = [agent(item.id, 'C2')];
    assert.equal(nav.openSubagentChild(item), false, label + '同 id 但 childId 变化后旧卡片不得导航');
    nav.snap.trajectory = [agent('ev-other', item.subagentChildId)];
    assert.equal(nav.openSubagentChild(item), false, label + '同 childId 但卡片 id 变化后旧回调不得导航');
    assert.deepEqual(calls, [], label + '卡片归属失效时不得导航');
  }
  nav.snap.trajectory = keepTrajectory;
  reset();
  assert.equal(nav.openSubagentChild(itemC1), true, '恢复当前轨迹后可导航');
  assert.deepEqual(Array.from(calls), [['A', 'C1', 'continuable']]);

  calls.length = 0; shown.length = 0;
  nav.sheet = '';
  nav.activeHostId = 'H';
  nav.composerHost = 'H'; nav.composerKey = 'H:C1'; nav.composerSession = 'C1';
  nav.turnPanelOwner = 'H:C1'; nav.turnPanelGeneration = 3;
  nav.snap.selectedSessionId = 'C1';
  nav.snap.subagentParentId = 'A';
  rosterRows = [
    child('G1', 'C1', 'continuable', 'running', '孙一'),
    child('G2', 'C1', 'continuable', 'done', '孙二'),
    child('G3', 'C1', 'unknown', 'running', '孙未知'),
    child('G4', 'C1', 'one-shot', 'done', '孙一次'),
    child('UP', 'A', 'continuable', 'running', '父级'),
    child('A', 'C1', 'continuable', 'running', '祖级'),
    child('C1', 'C1', 'continuable', 'running', '自身')
  ];
  const nestedLink = agent('ev-nested-link', 'G1', { title: '嵌套链接', subagentName: '嵌套链接' });
  const nestedUnknown = agent('ev-nested-unknown', 'G3', { title: '嵌套未知', subagentName: '嵌套未知' });
  const nestedOneShot = agent('ev-nested-one-shot', 'G4', { title: '嵌套一次', subagentName: '嵌套一次' });
  const upLink = agent('ev-up-link', 'UP');
  const ancestorLink = agent('ev-ancestor-link', 'A');
  const selfLink = agent('ev-self-link', 'C1');
  nav.snap.sessions = [
    { id: 'A', title: 'A', origin: '', parentSessionId: '', running: false },
    { id: 'C1', title: 'C1', origin: 'subagent', parentSessionId: 'A', running: true },
    { id: 'G1', title: 'G1', origin: 'subagent', parentSessionId: 'C1', running: true },
    { id: 'G2', title: 'G2', origin: 'subagent', parentSessionId: 'C1', running: false },
    { id: 'G3', title: 'G3', origin: 'subagent', parentSessionId: 'C1', running: true },
    { id: 'G4', title: 'G4', origin: 'subagent', parentSessionId: 'C1', running: false }
  ];
  nav.snap.trajectory = [nestedLink, nestedUnknown, nestedOneShot, upLink, ancestorLink, selfLink];
  assert.equal(nav.openSubagentChild(nestedLink), true, '真实嵌套会话可打开下一级消息子智能体');
  assert.deepEqual(Array.from(calls), [['C1', 'G1', 'continuable']]);
  assert.deepEqual(Array.from(shown), [['G1', false]]);
  assert.equal(nav.inlineParent, 'C1');
  assert.equal(nav.inlineHost, 'H');
  assert.equal(nav.activeChildTitle, '孙一');
  reset();
  assert.equal(nav.openSubagentChild(nestedUnknown), true, '真实嵌套 unknown 会话可打开下一级');
  assert.deepEqual(Array.from(calls), [['C1', 'G3', 'unknown']], '嵌套 unknown 保留原 mode');
  reset();
  assert.equal(nav.openSubagentChild(nestedOneShot), true, '真实嵌套 one-shot 会话可打开下一级');
  assert.deepEqual(Array.from(calls), [['C1', 'G4', 'one-shot']], '嵌套 one-shot 保留原 mode');
  reset();
  for (const [item, label] of [[upLink, '父级归属'], [ancestorLink, '父级 id'], [selfLink, '自身 id']]) {
    assert.equal(nav.openSubagentChild(item), false, '嵌套消息子智能体拒绝上跳：' + label);
  }
  assert.deepEqual(calls, [], '上跳消息子智能体不得选择会话');
  assert.deepEqual(shown, []);
  nav.snap.subagentParentId = 'P';
  assert.equal(nav.subagentLinkRow(nestedLink), undefined, '模拟父级 P 未匹配真实父链不返回嵌套链接');
  assert.equal(nav.openSubagentChild(nestedLink), false, '模拟父级 P 未匹配真实父链仍拒绝消息子智能体');
  assert.deepEqual(calls, [], '模拟父级 P 不得打开嵌套消息子智能体');

  const { state, rows, events, tick } = fixture(shell, models, helperSource);
  state.hub = { snapshot: () => state.snap };
  const apply = (trajectory) => {
    state.applySnapshot({ phase: 'live', selectedSessionId: 'A', connected: true, sessionActionHost: 5, trajectory,
      pending: [], running: false, sessions: [{ id: 'A', cwd: '/ws' }], settings: [], plugins: [], models: [], archivedSessionIds: [] });
    tick();
    events.splice(0);
  };
  const user = { ...message(0), speaker: 'user', at: 1, body: '你好' };
  const front = { ...message(1), speaker: 'assistant', at: 2, body: '前文' };
  const back = { ...message(3), speaker: 'assistant', at: 4, body: '后文' };
  const catalog = { ...agent('ev-2', 'C1'), at: 3 };
  apply([user, front, catalog, back]);
  let entries = state.conversationEntries();
  assert.equal(entries.length, 4, '普通智能体条目保持独立行');
  assert.equal(entries[2].role, 'item', '普通智能体条目仍走独立条目行');
  assert.equal(entries[2].item.subagentChildId, 'C1');
  assert.equal(rows.getData(2).entry.role, 'item');
  const priorKey = rows.getData(2).key;
  apply([user, { ...front }, { ...catalog, subagentChildId: 'C2' }, { ...back }]);
  assert.notEqual(rows.getData(2).key, priorKey, 'subagentChildId 变化必须更新行键');
}

/** 用规范允许列表模拟普通子智能体直达实现，避免绑定同时演进中的 MobileShell 写法。 */
function simulatedSubagentModeShell(shell) {
  const linkRow = block(shell, '  private subagentLinkRow(', '\n  }');
  const start = linkRow.indexOf('if (child.id === childId');
  assert(start >= 0, '找不到普通子智能体链接归属条件');
  const end = linkRow.indexOf(') {', start);
  assert(end > start, '找不到普通子智能体链接归属条件结尾');
  const condition = "if (child.id === childId && child.parentId === parent.id && child.parentId === this.composerSession\n"
    + "        && (child.mode === 'continuable' || child.mode === 'one-shot' || child.mode === 'unknown')";
  const row = linkRow.slice(0, start) + condition + linkRow.slice(end);
  return shell.replace(linkRow, row);
}

function verifyLiveTail(shell, data) {
  const { state, tick, scrolls, timers, rects } = fixture(shell, data);
  const snapshot = { phase: 'live', selectedSessionId: 'A', running: true, trajectory: [message(0), message(1)],
    pending: [], sessions: [], settings: [], plugins: [], models: [], archivedSessionIds: [] };
  state.applySnapshot(snapshot);
  tick();
  scrolls.splice(0);
  assert.match(shell, /import \{ MobileLiveAssistant \} from '\.\/MobileLiveAssistant';/);
  const view = block(shell, '  ConversationView() {', '\n  }');
  assert.match(view, /MobileLiveAssistant\(\{[\s\S]*?sessionId: this\.snap\.selectedSessionId/);
  assert.match(view, /hostKey: `\$\{this\.activeHostId\}:\$\{this\.connectGeneration\}`/);
  assert.match(view, /visible: this\.active && this\.appForegroundActive && this\.detailOpen/);
  assert.match(view, /durableBody: this\.liveDurableTailBody\(\)/);
  assert.match(view, /durableReasoning: this\.liveDurableTailReasoning\(\)/);
  assert.match(view, /onGrow: this\.liveAssistantGrow/);
  assert.match(shell, /private liveAssistantGrow: \(\) => void = \(\): void => \{ this\.onLiveAssistantGrow\(\); \};/);

  state.applySnapshot({ ...snapshot, trajectory: [message(0), { ...message(1), body: '回答正文', reasoning: '回答思考' }] });
  tick();
  assert.match(view, /waiting: this\.waitingForFirstResponse\(\)/);
  assert.match(liveAssistant, /if \(this\.showsLive\(\)\) \{[\s\S]*?else if \(this\.visible && this\.waiting\) \{[\s\S]*?mobile-chat-waiting-response/);
  assert.equal(state.liveDurableTailBody(), '回答正文');
  assert.equal(state.liveDurableTailReasoning(), '回答思考');
  state.applySnapshot({ ...snapshot, trajectory: [message(0), { ...message(1), body: '回答正文', reasoning: '回答思考' },
    { ...message(2), speaker: 'user' }] });
  tick();
  assert.equal(state.liveDurableTailBody(), '', '最后一条是用户消息时不回退到上一轮助手正文');
  assert.equal(state.liveDurableTailReasoning(), '', '最后一条是用户消息时不回退到上一轮助手思考');
  const waiting = { ...state.snap, connected: true, pending: [{ sessionId: 'B' }] };
  const checkWait = (extra, expected) => {
    state.applySnapshot({ ...waiting, ...extra });
    tick();
    assert.equal(state.waitingForFirstResponse(), expected, JSON.stringify(extra));
  };
  checkWait({
    goalTriggers: new Map([[35,2]]),
    trajectory: [message(0),{...message(1),reasoning:'前一轮思考'},
      {...message(2),internal:true,wireSeq:35,body:'<goal_round>private'}]
  }, true);
  assert.equal(state.liveDurableTailBody(), '');
  assert.equal(state.liveDurableTailReasoning(), '');
  assert.equal(state.latestAssistantId, '');
  checkWait({}, true);
  state.stopPending = true;
  assert.equal(state.waitingForFirstResponse(), false);
  state.stopPending = false;
  for (const change of [{ connected: false }, { running: false }, { historyLoading: true },
    { activeRetrySeq: 7 }, { subagentReadOnly: true }, { pending: [{ sessionId: 'A' }] },
    { trajectory: [] }, { trajectory: snapshot.trajectory }]) {
    checkWait(change, false);
  }
  state.applySnapshot(snapshot);
  tick();
  scrolls.splice(0);
  state.applySnapshot({ ...snapshot, trajectory: Array.from({ length: 40 }, (_, i) => message(i)) });
  tick();
  scrolls.splice(0);
  const total = state.conversationRowSource.totalCount();
  assert.equal(total, 40);

  const setVisible = (overrides = {}) => Object.assign(state, {
    detailOpen: true, active: true, appForegroundActive: true, detailAtBottom: true, detailScrolling: false,
    historyTouch: false, historyGesture: false, historyReachedStart: false, detailHasNew: false,
    detailHasOverflow: true, detailStackFromEnd: false, detailScrollFrame: undefined, detailListViewport: 0, ...overrides
  });

  setVisible({ detailAtBottom: false, detailListViewport: 500 });
  state.onLiveAssistantGrow();
  assert.equal(state.detailHasNew, true, '离底的流式回复标记新内容');
  assert.equal(timers.size, 0, '阅读期间不抢位置');
  rects.set(total, { y: 415, height: 85 });
  state.onScrollStop();
  assert.equal(state.detailAtBottom, true);
  assert.equal(state.detailHasNew, false, '末项索引不变时，停止滚动的实测结果也能清除提示');
  rects.clear();
  // 贴底流式增长强制尾随末尾占位，即使长会话已切换为栈底对齐。
  setVisible({ detailStackFromEnd: true });
  rects.clear();
  state.onLiveAssistantGrow();
  assert.equal(timers.size, 1, '贴底流式增长安排尾随滚动帧');
  state.onLiveAssistantGrow();
  assert.equal(timers.size, 1, '同帧多次增长合并为一次跟随');
  tick();
  assert.deepEqual(scrolls.splice(0), [[total, false, 'end']], '栈底对齐时流式增长仍强制尾随尾项');

  // 列表视口高度与尾项实测底边。
  setVisible({ detailAtBottom: false });
  state.onAreaChange({ height: 800 }, { height: 640 });
  assert.equal(state.detailListViewport, 640, '列表 onAreaChange 记录实时视口高度');
  setVisible({ detailListViewport: 500 });
  rects.set(total, { y: 420, height: 80 });
  assert.equal(state.detailTailAtViewportEnd(), true, '尾项底边等于视口底边视为贴底');
  rects.set(total, { y: 420, height: 82 });
  assert.equal(state.detailTailAtViewportEnd(), true, '尾项底边在 2vp 容差内视为贴底');
  rects.set(total, { y: 420, height: 83 });
  assert.equal(state.detailTailAtViewportEnd(), false, '尾项底边超出视口容差不算贴底');
  rects.set(total, { y: 600, height: 0 });
  assert.equal(state.detailTailAtViewportEnd(), true, '行尚未测量时保留可跟随兜底');
  rects.delete(total);
  assert.equal(state.detailTailAtViewportEnd(), true, '读取行矩形失败时保留可跟随兜底');

  setVisible({ detailListViewport: 500, detailAtBottom: true, detailStackFromEnd: true });
  rects.set(total, { y: 420, height: 83 });
  state.onLiveAssistantGrow();
  assert.equal(timers.size, 0, '索引贴底但尾部占位被视口裁切时不跟随');
  rects.set(total, { y: 420, height: 82 });
  state.onLiveAssistantGrow();
  assert.equal(timers.size, 1, '实测尾部回到视口内恢复跟随');
  tick();
  assert.deepEqual(scrolls.splice(0), [[total, false, 'end']]);

  setVisible({ detailListViewport: 500, detailAtBottom: true, detailScrolling: true, detailStackFromEnd: false,
    detailHasOverflow: true, detailHasNew: true });
  rects.set(total, { y: 420, height: 83 });
  state.onScrollIndex(total - 4, total + 1, total);
  assert.equal(state.detailAtBottom, false, '滚动中索引到末行但实测尾项仍在视口外应解除贴底');
  assert.equal(state.detailHasNew, true, '尾项未进视口不清除新回复提示');
  assert.equal(state.detailStackFromEnd, false);
  rects.set(total, { y: 420, height: 82 });
  state.onScrollIndex(total - 4, total + 1, total);
  assert.equal(state.detailAtBottom, true, '滚动回底且实测尾项进入视口恢复贴底');
  assert.equal(state.detailHasNew, false, '实测回底清除新回复提示');
  assert.equal(state.detailStackFromEnd, false, '滚动过程中不切换栈底对齐');
  state.onScrollStop();
  assert.equal(state.detailScrolling, false);
  assert.equal(state.detailAtBottom, true, '停止滚动后按实测尾项确认贴底');
  assert.equal(state.detailStackFromEnd, true, '停止滚动后溢出会话恢复栈底对齐');

  setVisible({ detailListViewport: 500, detailAtBottom: true, detailScrolling: false, detailStackFromEnd: true,
    detailHasOverflow: true, detailHasNew: true });
  rects.set(total, { y: 420, height: 83 });
  state.onScrollIndex(total - 4, total + 1, total);
  assert.equal(state.detailAtBottom, true, '非手势布局变化不能把贴底误判为离底');
  assert.equal(state.detailStackFromEnd, true);
  assert.equal(state.detailHasNew, true);
  state.detailScrolling = true;
  state.onScrollStop();
  assert.equal(state.detailAtBottom, false, '停止滚动按实测底边解除贴底');
  assert.equal(state.detailStackFromEnd, false, '离底停止滚动退出栈底对齐');

  setVisible({ detailListViewport: 500, detailAtBottom: true, detailScrolling: true, detailStackFromEnd: true,
    detailHasOverflow: true });
  rects.set(total, { y: 600, height: 0 });
  state.onScrollStop();
  assert.equal(state.detailAtBottom, true, '矩形未测量时保留索引贴底判定');
  assert.equal(state.detailStackFromEnd, true);

  // 手指按住、滚动中自主上滑都停止尾随；滚回底部恢复。
  setVisible({ detailListViewport: 500, detailAtBottom: true, detailStackFromEnd: true, detailHasOverflow: true });
  rects.set(total, { y: 420, height: 80 });
  state.historyTouch = true;
  state.onLiveAssistantGrow();
  assert.equal(timers.size, 0, '手指按住列表期间流式增长不抢滚动');
  state.historyTouch = false;
  state.detailScrolling = true;
  state.onLiveAssistantGrow();
  assert.equal(timers.size, 0, '列表滚动期间流式增长不抢滚动');

  setVisible({ detailListViewport: 500, detailAtBottom: true, detailStackFromEnd: true, detailHasOverflow: true });
  state.historyTouch = true;
  state.onScrollStart();
  assert.equal(state.detailScrolling, true);
  assert.equal(state.historyGesture, true, '真实触摸开始手势被标记为历史阅读手势');
  assert.equal(state.detailStackFromEnd, false);
  state.historyTouch = false;
  rects.set(total, { y: 460, height: 120 });
  state.onScrollIndex(total - 5, total + 1, total);
  state.onScrollStop();
  assert.equal(state.detailScrolling, false);
  assert.equal(state.detailAtBottom, false, '上滑离开底部解除贴底');
  assert.equal(state.historyGesture, false, '手势结束清理历史手势标记');
  assert.deepEqual(scrolls.splice(0), [], '上滑不触发强制滚底');
  state.onLiveAssistantGrow();
  assert.equal(timers.size, 0, '离底后流式增长停止尾随');

  rects.set(total, { y: 400, height: 100 });
  state.historyTouch = true;
  state.onScrollStart();
  state.historyTouch = false;
  state.onScrollIndex(total - 3, total + 1, total);
  assert.equal(state.detailAtBottom, true, '滚回底部且实测进入视口恢复贴底');
  state.onScrollStop();
  assert.equal(state.detailStackFromEnd, true, '滚回底部后溢出会话恢复栈底对齐');
  state.onLiveAssistantGrow();
  assert.equal(timers.size, 1, '滚回底部后流式增长恢复尾随');
  tick();
  assert.deepEqual(scrolls.splice(0), [[total, false, 'end']], '滚回底部后强制尾随尾项');

  // 退出详情、失活、退后台、切会话都隔离已排队或后续的流式滚动。
  for (const [field, label] of [['detailOpen', '详情关闭'], ['active', '页面失活'], ['appForegroundActive', '应用后台']]) {
    setVisible({ detailListViewport: 500, detailStackFromEnd: true, detailHasOverflow: true });
    rects.set(total, { y: 420, height: 80 });
    state[field] = false;
    state.onLiveAssistantGrow();
    assert.equal(timers.size, 0, label + '时流式增长不得安排滚动');
    tick();
    assert.deepEqual(scrolls.splice(0), [], label + '时流式增长不得滚动列表');
  }
  setVisible({ detailListViewport: 500, detailStackFromEnd: true, detailHasOverflow: true });
  rects.set(total, { y: 420, height: 80 });
  state.onLiveAssistantGrow();
  assert.equal(timers.size, 1);
  state.detailOpen = false;
  tick();
  assert.deepEqual(scrolls.splice(0), [], '详情关闭后取消已排队的尾随滚动');
  setVisible({ detailListViewport: 500, detailStackFromEnd: true, detailHasOverflow: true });
  state.onLiveAssistantGrow();
  assert.equal(timers.size, 1);
  state.snap = { ...state.snap, selectedSessionId: 'B' };
  tick();
  assert.deepEqual(scrolls.splice(0), [], '切换会话后旧会话的尾随滚动帧不得执行');
}

function liveAssistantMethods(source) {
  const start = source.indexOf('export struct MobileLiveAssistant');
  const end = source.indexOf('\n  build()', start);
  assert.ok(start >= 0 && end > start, '找不到 MobileLiveAssistant 组件');
  const lines = source.slice(start, end).split('\n');
  const methods = [];
  for (let i = 0; i < lines.length; i++) {
    if (!/^  (?:private\s+)?(?:async\s+)?\w+\([^\n]*\)[^{\n]*\{\s*$/.test(lines[i])) continue;
    let j = i + 1;
    while (j < lines.length && !/^  \}\s*$/.test(lines[j])) j++;
    assert.ok(j < lines.length, '实时助手方法未闭合 ' + lines[i].trim());
    methods.push(lines.slice(i, j + 1).join('\n'));
    i = j;
  }
  assert.ok(methods.some(text => text.startsWith('  private onLiveView(')), '缺少 onLiveView');
  return methods;
}

function liveAssistantDefaults(source) {
  const start = source.indexOf('export struct MobileLiveAssistant');
  const end = source.indexOf('\n  aboutToAppear()', start);
  const fields = source.slice(start, end);
  const defaults = {};
  const re = /^  (?:(?:@\w+(?:\([^)]*\))?\s+)+)?(?:private\s+|public\s+)?(\w+)\s*:\s*(string|number|boolean|Scroller)\s*=\s*([^;]+);/gm;
  for (const match of fields.matchAll(re)) {
    const value = match[3].trim();
    if (value === 'true') defaults[match[1]] = true;
    else if (value === 'false') defaults[match[1]] = false;
    else if (value === "''" || value === '""') defaults[match[1]] = '';
    else if (/^-?\d+(?:\.\d+)?$/.test(value)) defaults[match[1]] = Number(value);
    else if (/^new\s+Scroller\s*\(\s*\)$/.test(value)) defaults[match[1]] = 'scroller';
  }
  return defaults;
}

function liveAssistantConstants(source) {
  const constants = {};
  for (const match of source.matchAll(/^const\s+(\w+)\s*:\s*number\s*=\s*([^;]+);/gm)) {
    assert.match(match[2].trim(), /^\d+(?:\.\d+)?$/);
    constants[match[1]] = Number(match[2]);
  }
  return constants;
}

function liveAssistantFixture(source) {
  const methods = liveAssistantMethods(source);
  const timers = new Map();
  let serial = 0;
  const watches = [];
  const scrolls = [];
  const animations = [];
  const scroller = {
    scrollEdge(edge) { scrolls.push(edge); },
    scrollTo() {},
    scrollBy() {},
    isAtEnd() { return true; },
    currentOffset() { return { xOffset: 0, yOffset: 0 }; }
  };
  const hub = {
    current: undefined,
    watchLiveAssistant(listener) {
      const entry = { listener, unsubscribed: false };
      watches.push(entry);
      listener(hub.current);
      return () => { entry.unsubscribed = true; };
    }
  };
  const inst = runInNewContext(stripTypeScriptTypes('new class {\n' + methods.join('\n') + '\n}'), {
    ...liveAssistantConstants(source),
    Curve: { EaseOut: 'easeOut' },
    Edge: { Bottom: 'bottom', Top: 'top', Start: 'start', End: 'end' },
    setTimeout(fn, ms) { const id = ++serial; timers.set(id, { fn, ms }); return id; },
    clearTimeout(id) { timers.delete(id); }
  });
  const defaults = liveAssistantDefaults(source);
  for (const name of Object.keys(defaults)) {
    if (defaults[name] === 'scroller') defaults[name] = scroller;
  }
  Object.assign(inst, defaults, {
    hub,
    sessionId: 'A', hostKey: 'H:1', visible: true, bodyFamily: '', codeFamily: 'monospace', bodySize: 15, codeSize: 13,
    workspace: '', durableBody: '', durableReasoning: '',
    pendingAttempt: '', pendingBody: '', pendingReasoning: '', baselineDurableBody: '', baselineDurableReasoning: '', latestReasoning: '',
    disposeWatch: undefined, watching: false, boundSession: '', boundHost: '', watchToken: 0, graceTimer: -1, graceToken: 0,
    growCount: 0,
    openedReasoning: [],
    onGrow() { this.growCount++; },
    onOpenReasoning(text, session, hostKey) { this.openedReasoning.push([text, session, hostKey]); },
    getUIContext: () => ({
      postFrameCallback(frame) { const id = ++serial; timers.set(id, { fn: () => frame.onFrame ? frame.onFrame(0) : frame(0), ms: 0 }); },
      // 与 ArkUI 一致：动作闭包同步写入终态，动画收尾由测试显式触发 onFinish。
      animateTo(options, action) {
        if (typeof action === 'function') action();
        const entry = { options, done: false };
        entry.finish = () => {
          if (entry.done) return;
          entry.done = true;
          if (typeof options.onFinish === 'function') options.onFinish();
        };
        animations.push(entry);
      },
      getFocusController: () => ({ clearFocus() {}, requestFocus() {} }),
      getPromptAction: () => ({ showToast() {} })
    })
  });
  const tick = () => {
    for (const [id, timer] of [...timers]) {
      timers.delete(id);
      timer.fn();
    }
  };
  return { inst, hub, watches, timers, tick, scroller, scrolls, animations };
}

function verifyLiveAssistant(source) {
  assert.match(source, /LIVE_HANDOFF_GRACE_MS: number = 400/);
  assert.doesNotMatch(source, /replace\(\/\\s\+\/g/, '不得对每个 chunk 正则全量比对正文');
  assert.doesNotMatch(source, /pending(?:Body|Reasoning)\.trim\(\)/, '不得对每个 chunk 拷贝整段长文');
  const tails = liveAssistantFixture(source).inst;
  assert.equal(tails.durableEndsWith('甲\n\n乙内容足够长', '甲 乙内容足够长'), true, '空白差异由有界尾部特征兜底');
  assert.equal(tails.durableEndsWith('旧回复内容', '新回复内容'), false);
  assert.equal(tails.durableEndsWith('', '正文'), false);
  assert.equal(tails.durableEndsWith('甲'.repeat(300) + '乙'.repeat(92) + '尾段特征', '乙'.repeat(92) + '尾段特征'), true, '长文按有界尾部确认');
  assert.equal(tails.durableEndsWith('甲'.repeat(300) + '旧尾段', '乙'.repeat(200) + '新尾段'), false);
  const first = liveAssistantFixture(source);
  const { inst, hub, watches, scrolls, animations } = first;
  hub.current = { sessionId: 'A', attemptId: 'att-1', body: '', reasoning: '先想' };
  inst.aboutToAppear();
  assert.equal(watches.length, 1, '尾部组件进入后订阅实时助手');
  assert.equal(inst.watching, true);
  assert.equal(inst.disposeWatch !== undefined, true);
  assert.equal(inst.liveAttempt, 'att-1');
  assert.equal(inst.liveBody, '');
  assert.equal(inst.hasReasoning, true);
  assert.equal(inst.liveReasonOpen, true, '仅思考流式到达时默认展开');
  assert.equal(inst.liveReasoning, '先想', '默认展开直接显示思考内容');
  assert.equal(inst.growCount, 1, '首次流式内容触发布局增长');
  assert.equal(inst.showsLive(), true);
  watches[0].listener({ sessionId: 'A', attemptId: 'att-1', body: '', reasoning: '先想' });
  assert.equal(inst.growCount, 1, '相同思考帧不重复增长');
  watches[0].listener({ sessionId: 'A', attemptId: 'att-1', body: '', reasoning: '先想更多' });
  assert.equal(inst.liveReasonOpen, true, '思考增长期间保持默认展开');
  assert.equal(inst.liveReasoning, '先想更多');
  assert.equal(scrolls.at(-1), 'bottom', '思考预览增长时内部滚到底部');
  watches[0].listener({ sessionId: 'B', attemptId: 'att-x', body: '串台', reasoning: '' });
  assert.equal(inst.liveReasoning, '先想更多', '其他会话视图不得写入当前组件');
  const beforeBody = inst.growCount;
  watches[0].listener({ sessionId: 'A', attemptId: 'att-1', body: '你好', reasoning: '先想更多' });
  assert.equal(inst.liveBody, '你好');
  assert.equal(inst.liveReasonOpen, false, '正文开始后思考自动收起');
  assert.ok(inst.growCount > beforeBody, '正文开始触发布局增长');
  assert.equal(inst.reasonCollapseActive, true, '思考结束的预览以动画收起');
  assert.equal(animations.length, 1, '收起动画调用一次原生 animateTo');
  assert.equal(animations[0].options.duration, 240, '收起动画约 240ms');
  assert.equal(animations[0].options.curve, 'easeOut', '收起动画缓出');
  assert.equal(inst.reasonPreviewOpacity(), 0, '预览透明度随动画收到 0');
  assert.equal(inst.reasonPreviewHeight(), 0, '预览高度随动画收到 0');
  assert.equal(inst.liveReasoning, '先想更多', '动画未结束前保留预览文本');
  const bodyGrow = inst.growCount;
  watches[0].listener({ sessionId: 'A', attemptId: 'att-1', body: '你好世界', reasoning: '先想更多' });
  assert.equal(inst.liveBody, '你好世界');
  assert.equal(inst.liveReasonOpen, false, '正文增长期间保持自动收起');
  assert.ok(inst.growCount > bodyGrow, '流式正文增长触发布局增长');
  assert.equal(animations.length, 1, '正文增长不重复启动收起动画');
  animations[0].finish();
  assert.equal(inst.reasonCollapseActive, false, '动画收尾结束收起');
  assert.equal(inst.reasonPreviewOpacity(), 1, '收起结束复位透明度');
  assert.equal(inst.liveReasoning, '', '收起完成清理原地预览文本');
  const afterBodyGrow = inst.growCount;
  watches[0].listener({ sessionId: 'A', attemptId: 'att-1', body: '你好世界', reasoning: '先想更多' });
  assert.equal(inst.growCount, afterBodyGrow, '相同内容不重复增长');
  inst.toggleReasoning();
  assert.equal(inst.liveReasonOpen, false, '思考结束后点击不再原地展开');
  assert.equal(inst.liveReasonFull, false, '思考结束后不进入原地全文');
  assert.equal(inst.liveReasoning, '', '思考结束后点击不改原地预览文本');
  assert.equal(inst.growCount, afterBodyGrow, '独立浮窗不触发尾部布局增长');
  assert.deepEqual(inst.openedReasoning, [['先想更多', 'A', 'H:1']], '思考结束后交由外层浮窗展示完整思考');
  watches[0].listener({ sessionId: 'A', attemptId: 'att-1', body: '你好世界', reasoning: '先想更多结尾' });
  assert.equal(inst.growCount, afterBodyGrow, '正文阶段的思考变化不触发布局增长');
  assert.equal(inst.liveReasoning, '', '正文阶段不在原地保留思考文本');
  inst.toggleReasoning();
  assert.deepEqual(inst.openedReasoning.at(-1), ['先想更多结尾', 'A', 'H:1'], '浮窗取模型实际完整思考而非四行预览');
  assert.equal(inst.liveReasonOpen, false);

  inst.aboutToDisappear();
  assert.equal(watches[0].unsubscribed, true, '组件退场必须取消实时订阅');
  assert.equal(inst.watching, false);
  assert.equal(inst.disposeWatch, undefined);
  assert.equal(inst.boundSession, '');
  assert.equal(inst.boundHost, '');
  const bodyAfterExit = inst.liveBody;
  assert.equal(bodyAfterExit, '', '组件退场必须清空旧流式正文');
  assert.equal(inst.liveAttempt, '', '组件退场必须清空旧尝试标识');
  assert.equal(inst.hasReasoning, false);
  const growAfterExit = inst.growCount;
  watches[0].listener({ sessionId: 'A', attemptId: 'att-1', body: '退出后迟到', reasoning: '迟到' });
  assert.equal(inst.liveBody, bodyAfterExit, '退出后旧订阅迟到帧不得改正文');
  assert.equal(inst.growCount, growAfterExit, '退出后旧订阅迟到帧不得触发布局增长');
  hub.current = { sessionId: 'A', attemptId: 'att-2', body: '重新进入', reasoning: '' };
  inst.aboutToAppear();
  assert.equal(watches.length, 2, '重新进入建立新订阅');
  assert.equal(watches[1].unsubscribed, false);
  assert.equal(inst.liveAttempt, 'att-2');
  assert.equal(inst.liveBody, '重新进入');
  const growReentered = inst.growCount;
  watches[0].listener({ sessionId: 'A', attemptId: 'att-old', body: '旧订阅串台', reasoning: '' });
  assert.equal(inst.liveBody, '重新进入', '重新进入后旧订阅仍不得写入');
  assert.equal(inst.liveAttempt, 'att-2');
  assert.equal(inst.growCount, growReentered);

  // 思考流仍在输出：原地折叠/展开四行预览的手势保持不变，不打开独立浮窗。
  const thinking = liveAssistantFixture(source);
  thinking.hub.current = { sessionId: 'A', attemptId: 'att-1', body: '', reasoning: '第一段思考' };
  thinking.inst.aboutToAppear();
  assert.equal(thinking.inst.reasoningActive, true);
  assert.equal(thinking.inst.liveReasonOpen, true);
  const thinkingGrow = thinking.inst.growCount;
  thinking.inst.toggleReasoning();
  assert.equal(thinking.inst.liveReasonOpen, false, '思考中点击仍在原地折叠预览');
  assert.equal(thinking.inst.liveReasoning, '', '思考中折叠后不保留不可见文本');
  assert.equal(thinking.inst.openedReasoning.length, 0, '思考中点击不打开浮窗');
  assert.ok(thinking.inst.growCount > thinkingGrow, '思考中折叠触发布局增长');
  thinking.inst.toggleReasoning();
  assert.equal(thinking.inst.liveReasonOpen, true, '思考中再次点击原地展开');
  assert.equal(thinking.inst.liveReasonFull, true, '思考中原地展开为完整思考');
  assert.equal(thinking.inst.liveReasoning, '第一段思考');
  assert.equal(thinking.inst.openedReasoning.length, 0, '思考中原地展开不打开浮窗');
  assert.equal(thinking.animations.length, 0, '思考中手势不触发收起动画');

  // 思考流结束：正在显示的四行预览自然收起，宽限期内点击用独立浮窗展示完整思考。
  const ended = liveAssistantFixture(source);
  ended.hub.current = { sessionId: 'A', attemptId: 'att-1', body: '', reasoning: '想完了' };
  ended.inst.aboutToAppear();
  assert.equal(ended.inst.liveReasonOpen, true);
  assert.equal(ended.inst.liveReasoning, '想完了');
  ended.watches[0].listener(undefined);
  assert.equal(ended.inst.reasoningActive, false);
  assert.equal(ended.inst.liveReasonOpen, false, '思考流结束开始自然收起');
  assert.equal(ended.inst.reasonCollapseActive, true, '思考流结束走收起动画');
  assert.equal(ended.animations.length, 1);
  assert.equal(ended.animations[0].options.duration, 240);
  assert.equal(ended.animations[0].options.curve, 'easeOut');
  assert.equal(ended.inst.reasonPreviewOpacity(), 0);
  assert.equal(ended.inst.reasonPreviewHeight(), 0);
  assert.equal(ended.inst.liveReasoning, '想完了', '动画未结束前保留预览文本');
  assert.equal(ended.timers.size, 1, '收起动画不替代宽限清理计时');
  ended.inst.toggleReasoning();
  assert.equal(ended.inst.liveReasonOpen, false, '宽限期点击不在原地展开');
  assert.deepEqual(ended.inst.openedReasoning, [['想完了', 'A', 'H:1']], '宽限期点击用浮窗展示完整思考');
  ended.animations[0].finish();
  assert.equal(ended.inst.reasonCollapseActive, false, '收起动画结束清理收起状态');
  assert.equal(ended.inst.liveReasoning, '', '收起动画结束才清理原地预览文本');
  ended.tick();
  assert.equal(ended.inst.liveBody, '', '宽限清理照常进行');
  ended.inst.toggleReasoning();
  assert.equal(ended.inst.openedReasoning.length, 1, '清理后没有思考文本不打开浮窗');

  // 思考结束收起动画被新事件打断：旧动画收尾不得清理新状态。
  const interrupted = liveAssistantFixture(source);
  interrupted.hub.current = { sessionId: 'A', attemptId: 'att-1', body: '', reasoning: '旧思考' };
  interrupted.inst.aboutToAppear();
  interrupted.watches[0].listener({ sessionId: 'A', attemptId: 'att-1', body: '正文', reasoning: '旧思考' });
  assert.equal(interrupted.animations.length, 1);
  interrupted.watches[0].listener({ sessionId: 'A', attemptId: 'att-1', body: '正文', reasoning: '' });
  assert.equal(interrupted.inst.reasonCollapseActive, false, '思考文本消失立即取消收起动画');
  assert.equal(interrupted.inst.reasonPreviewOpacity(), 1, '取消收起后透明度复位');
  assert.equal(interrupted.inst.liveReasoning, '');
  interrupted.animations[0].finish();
  assert.equal(interrupted.inst.reasonCollapseActive, false, '旧动画收尾不影响已取消状态');

  const hidden = liveAssistantFixture(source);
  hidden.hub.current = { sessionId: 'A', attemptId: 'att-1', body: '可见', reasoning: '' };
  hidden.inst.aboutToAppear();
  const hiddenListener = hidden.watches[0].listener;
  const hiddenGrow = hidden.inst.growCount;
  hidden.inst.visible = false;
  hidden.inst.onContextChanged();
  assert.equal(hidden.watches[0].unsubscribed, true, '隐藏尾部组件立即退订');
  assert.equal(hidden.inst.watching, false);
  assert.equal(hidden.inst.liveBody, '', '隐藏后清空流式正文');
  assert.equal(hidden.inst.liveAttempt, '');
  assert.equal(hidden.inst.showsLive(), false);
  hiddenListener({ sessionId: 'A', attemptId: 'att-1', body: '隐藏后迟到', reasoning: '' });
  assert.equal(hidden.inst.liveBody, '', '隐藏后旧订阅迟到帧不得复活正文');
  assert.equal(hidden.inst.growCount, hiddenGrow);
  hidden.inst.onLiveView({ sessionId: 'A', attemptId: 'att-2', body: '隐藏直写', reasoning: '' });
  assert.equal(hidden.inst.liveBody, '', '隐藏状态直接回调也被忽略');
  hidden.inst.visible = true;
  hidden.hub.current = { sessionId: 'A', attemptId: 'att-2', body: 'A2', reasoning: '' };
  hidden.inst.onContextChanged();
  assert.equal(hidden.watches.length, 2);
  const switchListener = hidden.watches[1].listener;
  switchListener({ sessionId: 'A', attemptId: 'att-2', body: 'A2+', reasoning: '' });
  assert.equal(hidden.inst.liveBody, 'A2+');
  hidden.inst.sessionId = 'B';
  hidden.hub.current = undefined;
  hidden.inst.onContextChanged();
  assert.equal(hidden.watches[1].unsubscribed, true, '切换会话退订旧会话实时通道');
  assert.equal(hidden.watches.length, 3);
  assert.equal(hidden.inst.boundSession, 'B');
  assert.equal(hidden.inst.liveBody, '');
  switchListener({ sessionId: 'A', attemptId: 'att-2', body: 'A迟到', reasoning: '' });
  assert.equal(hidden.inst.liveBody, '', '切换会话后旧会话帧不得写入');
  hidden.inst.hostKey = 'H:2';
  hidden.inst.onContextChanged();
  assert.equal(hidden.watches.length, 4, '切换 Host 重新订阅实时通道');
  assert.equal(hidden.watches[2].unsubscribed, true, '切换 Host 退订旧通道');

  const grace = liveAssistantFixture(source);
  grace.inst.aboutToAppear();
  const graceListener = grace.watches[0].listener;
  graceListener({ sessionId: 'A', attemptId: 'att-1', body: '半边', reasoning: '' });
  assert.equal(grace.inst.liveBody, '半边');
  graceListener(undefined);
  assert.equal(grace.timers.size, 1, '流式结束但官方尚未落盘时启动宽限清理');
  assert.equal([...grace.timers.values()][0].ms, 400);
  grace.tick();
  assert.equal(grace.inst.liveBody, '', '宽限结束清掉流式占位');
  assert.equal(grace.inst.showsLive(), false);
  graceListener({ sessionId: 'A', attemptId: 'att-1', body: '落盘', reasoning: '' });
  assert.equal(grace.inst.liveBody, '落盘');
  grace.inst.durableBody = '前言\n\n落盘';
  grace.inst.onDurableChanged();
  assert.equal(grace.inst.liveBody, '', '正式行覆盖流式内容后立即让位');
  assert.equal(grace.inst.showsLive(), false);

  const cancelGrace = liveAssistantFixture(source);
  cancelGrace.inst.aboutToAppear();
  cancelGrace.watches[0].listener({ sessionId: 'A', attemptId: 'att-1', body: '待落盘', reasoning: '' });
  cancelGrace.watches[0].listener(undefined);
  assert.equal(cancelGrace.timers.size, 1);
  cancelGrace.inst.visible = false;
  cancelGrace.inst.onContextChanged();
  assert.equal(cancelGrace.timers.size, 0, '隐藏时取消宽限计时器');
  assert.equal(cancelGrace.inst.liveBody, '');
  cancelGrace.tick();
  assert.equal(cancelGrace.inst.liveBody, '');

  // 退场后回到页面立即回放 undefined 且无 pending 时不得残留旧正文。
  const replay = liveAssistantFixture(source);
  replay.hub.current = { sessionId: 'A', attemptId: 'att-1', body: '旧正文', reasoning: '旧思考' };
  replay.inst.aboutToAppear();
  assert.equal(replay.inst.liveBody, '旧正文');
  replay.inst.aboutToDisappear();
  assert.equal(replay.inst.liveBody, '');
  assert.equal(replay.inst.liveAttempt, '');
  assert.equal(replay.inst.showsLive(), false);
  replay.hub.current = undefined;
  replay.inst.aboutToAppear();
  assert.equal(replay.watches.length, 2);
  assert.equal(replay.watches[1].unsubscribed, false);
  assert.equal(replay.inst.liveBody, '', '回放 undefined 且无 pending 不得显示旧正文');
  assert.equal(replay.inst.liveAttempt, '');
  assert.equal(replay.inst.hasReasoning, false);
  assert.equal(replay.inst.showsLive(), false);
  assert.equal(replay.timers.size, 0);
  const stale = liveAssistantFixture(source);
  Object.assign(stale.inst, { liveBody: '残留正文', liveAttempt: 'att-old', liveReasoning: '残留思考', hasReasoning: true, liveReasonOpen: true });
  stale.inst.onLiveView(undefined);
  assert.equal(stale.inst.liveBody, '', '无 pending 的回放 undefined 直接清掉残留正文');
  assert.equal(stale.inst.liveReasoning, '');
  assert.equal(stale.inst.liveAttempt, '');
  assert.equal(stale.inst.hasReasoning, false);
  assert.equal(stale.inst.liveReasonOpen, false);
  assert.equal(stale.inst.showsLive(), false);
  assert.equal(stale.timers.size, 0, '残留清理不启动宽限计时');

  // 与上一轮完全相同的 repeated identical reply：旧 durable 不得吞掉当前 attempt 流式内容。
  const repeated = liveAssistantFixture(source);
  repeated.inst.durableBody = '好的';
  repeated.inst.durableReasoning = '同样的思考';
  repeated.hub.current = { sessionId: 'A', attemptId: 'att-same', body: '好的', reasoning: '同样的思考' };
  repeated.inst.aboutToAppear();
  assert.equal(repeated.inst.liveAttempt, 'att-same');
  assert.equal(repeated.inst.liveBody, '好的', '重相同回复仍显示当前 attempt 流式正文');
  assert.equal(repeated.inst.hasReasoning, true);
  assert.equal(repeated.inst.liveReasonOpen, false, '首帧已带正文时思考自动收起');
  assert.equal(repeated.inst.showsLive(), true, '旧正式正文与当前流式相同也不能提前让位');
  const repeatedGrow = repeated.inst.growCount;
  repeated.watches[0].listener({ sessionId: 'A', attemptId: 'att-same', body: '好的', reasoning: '同样的思考' });
  assert.equal(repeated.inst.growCount, repeatedGrow, '相同重复帧不重复增长');
  assert.equal(repeated.inst.liveReasoning, '', '首帧已带正文时不在原地保留思考文本');
  repeated.inst.toggleReasoning();
  assert.equal(repeated.inst.liveReasonOpen, false, '首帧已带正文时点击不在原地展开');
  assert.equal(repeated.inst.liveReasoning, '');
  assert.equal(repeated.inst.growCount, repeatedGrow, '独立浮窗不改尾部布局');
  assert.deepEqual(repeated.inst.openedReasoning, [['同样的思考', 'A', 'H:1']], '重复思考也交由浮窗展示完整文本');
  repeated.watches[0].listener({ sessionId: 'A', attemptId: 'att-same', body: '好的，继续', reasoning: '同样的思考' });
  assert.equal(repeated.inst.liveBody, '好的，继续', '旧 durable 前缀不吞当前更长流式正文');
  assert.equal(repeated.inst.liveReasonOpen, false, '正文继续时思考保持收起');
  assert.equal(repeated.inst.growCount, repeatedGrow + 1, '正文继续照常触发布局增长');
  assert.equal(repeated.inst.showsLive(), true);
  repeated.inst.durableBody = '好的，继续';
  repeated.inst.onDurableChanged();
  assert.equal(repeated.inst.liveBody, '', '新正式回包确认覆盖后立即卸下');
  assert.equal(repeated.inst.hasReasoning, false);
  assert.equal(repeated.inst.liveReasonOpen, false);
  assert.equal(repeated.inst.showsLive(), false);

  const exactRepeated = liveAssistantFixture(source);
  exactRepeated.inst.durableBody = '好的';
  exactRepeated.inst.durableReasoning = '';
  exactRepeated.hub.current = { sessionId: 'A', attemptId: 'att-same2', body: '好的', reasoning: '' };
  exactRepeated.inst.aboutToAppear();
  assert.equal(exactRepeated.inst.liveBody, '好的');
  assert.equal(exactRepeated.inst.showsLive(), true);
  exactRepeated.watches[0].listener(undefined);
  assert.equal(exactRepeated.inst.liveBody, '', '官方回包可确认时立即卸下相同重复回复');
  assert.equal(exactRepeated.inst.showsLive(), false);
  assert.equal(exactRepeated.timers.size, 0, '相同重复回复不得再保留 400ms 造成重复显示');

  const reasoningRepeat = liveAssistantFixture(source);
  reasoningRepeat.inst.durableBody = '';
  reasoningRepeat.inst.durableReasoning = '旧思考';
  reasoningRepeat.hub.current = { sessionId: 'A', attemptId: 'att-think', body: '', reasoning: '旧思考' };
  reasoningRepeat.inst.aboutToAppear();
  assert.equal(reasoningRepeat.inst.hasReasoning, true);
  assert.equal(reasoningRepeat.inst.liveReasonOpen, true, '重复旧思考也不得被旧 durable 吞掉默认展开');
  assert.equal(reasoningRepeat.inst.liveReasoning, '旧思考');
  assert.equal(reasoningRepeat.inst.showsLive(), true, '相同旧思考不得吞掉当前思考占位');
  assert.equal(reasoningRepeat.inst.growCount, 1, '仅思考可见时也触发布局增长');
}

function verifyPanelPages(shell) {
  const layer = block(shell, '  FeatureSheetLayer() {', '\n  }');
  assert.match(layer, /this\.sheet === 'sessionSchedule'\) \{[\s\S]*?MobileSchedulePanel\(\{\s*page: \$panelPage,/,
    '调度浮窗需把新 schedule 子页绑定到统一返回');
  assert.match(layer, /this\.sheet === 'terminal' && this\.detailOpen[\s\S]*?MobileTerminalPanel\(\{\s*page: \$panelPage,/,
    '终端浮窗需把更多子页绑定到统一返回');
  const browser = block(shell, '  WorkspaceBrowserBody() {', '\n  }');
  assert.ok(browser.includes("toolsOpen: this.panelPage === 'fileTools',") &&
    browser.includes("onTools: (open: boolean): void => { this.panelPage = open ? 'fileTools' : ''; },"),
    '文件阅读器需双向同步更多子页');
  const title = block(shell, '  private sheetTitle(): string {', '\n  }');
  for (const [sheet, page, key] of [
    ['terminal', 'terminalOptions', 'mobile_sheet_page_terminal_options'],
    ['sessionSchedule', 'scheduleDetail', 'mobile_sheet_page_schedule_detail'],
    ['sessionSchedule', 'scheduleEdit', 'mobile_sheet_page_schedule_edit'],
    ['sessionSchedule', 'scheduleNew', 'mobile_sheet_page_schedule_new'],
    ['sessionSchedule', 'scheduleHistory', 'mobile_sheet_page_schedule_history'],
    ['files', 'fileTools', 'mobile_sheet_page_file_tools']
  ]) {
    assert.ok(title.includes("if (this.panelPage === '" + page + "') {") && title.includes(key),
      '浮窗子页标题缺失: ' + sheet + '/' + page);
  }
  assert.match(title, /this\.sheet === 'toolDetail'\) \{\s*if \(this\.toolDetailRaw\) \{\s*return localized\(getContext\(this\), \$r\('app\.string\.mobile_sheet_page_tool_raw'\)\);\s*\}/,
    '工具原始数据技术子页需独立标题');
  const back = block(shell, '  private panelBackStep(): boolean {', '\n  }');
  const Panel = runInNewContext(stripTypeScriptTypes('class Panel {\n' + back + '\n}\nPanel'), {});
  const state = new Panel();
  const step = (sheet, page) => {
    state.sheet = sheet;
    state.panelPage = page;
    return state.panelBackStep();
  };
  assert.equal(step('sessionSchedule', 'scheduleEdit'), true);
  assert.equal(state.panelPage, 'scheduleDetail', '编辑任务返回任务详情');
  assert.equal(step('sessionSchedule', 'scheduleHistory'), true);
  assert.equal(state.panelPage, 'scheduleDetail', '投递记录返回任务详情');
  assert.equal(step('sessionSchedule', 'scheduleDetail'), true);
  assert.equal(state.panelPage, '', '任务详情返回列表');
  assert.equal(step('sessionSchedule', 'scheduleNew'), true);
  assert.equal(state.panelPage, '', '新建任务返回列表');
  assert.equal(step('sessionSchedule', ''), false, '调度主列表交回原返回流程');
  assert.equal(step('terminal', 'terminalOptions'), true);
  assert.equal(state.panelPage, '', '终端更多返回主页面');
  assert.equal(step('files', 'fileTools'), true);
  assert.equal(state.panelPage, '', '文件更多返回主页面');
  assert.equal(step('toolDetail', 'fileTools'), false, '非面板浮窗不消费面板返回');
}

async function verifyNavigation(shell) {
  const funcs = ['imeLayoutOpen', 'syncRootKeyboardOpen', 'releaseImeUnderlayHold', 'cancelImeUnderlayTimer', 'onChromeLayoutChanged', 'showSelectedConversation', 'beginDetailOpen',
    'openSession', 'openSubagentSession', 'closeDetail', 'clearLocatedMessage', 'flushSnapshotNow',
    'panelBackStep', 'onShellBackTick'].map(n => block(shell, '  private ' + n + '(', '\n  }'));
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
    tab: 'sessions', detailOpen: false, sheet: '', panelPage: '', toolDetailRaw: false, changeFileTicket: 0,
    hostPickerOpen: false, featureSheetVisible: false,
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

async function verifyReadingAck(shell) {
  assert.match(shell, /import \{ MobileSessionIndicator \} from '\.\/MobileSessionIndicator';/);
  const openMethod = privateBlock(shell, 'openSession');
  assert.match(openMethod, /this\.readingEnteredSessionId = item\.id;/);
  assert.match(privateBlock(shell, 'openSubagentSession'), /this\.readingEnteredSessionId = '';/);
  assert.match(privateBlock(shell, 'openChild'), /this\.readingEnteredSessionId = '';/);
  const sync = privateBlock(shell, 'syncReadingAck');
  assert.match(sync, /this\.hub\.acknowledgeReading\(id, host, visible, clearing\)/);
  assert.match(sync, /snapshot\.sessionActionHost/);
  assert.match(sync, /this\.readingEnteredSessionId === id && row\.manualUnread === true/);
  assert.doesNotMatch(sync, /\.sessions|markSessionReading|prefetch/, '自动已读不得遍历列表、手动标记或预取');
  const pendingSync = privateBlock(shell, 'syncPendingSheet');
  assert.match(pendingSync, /this\.syncReadingAck\(\);/, '可见性/浮层收敛后需同步自动已读');
  assert.match(privateBlock(shell, 'hidePendingSheet'), /this\.readingAckAttempt = '';/);
  assert.match(privateBlock(shell, 'performSessionAction'),
    /await this\.hub\.markSessionReading\(item\.id, host, action === 'unread'\)/);

  const OpenCtor = runInNewContext(stripTypeScriptTypes('class Open {\n' + openMethod + '\n}\nOpen'), {});
  const openState = new OpenCtor();
  const opened = [];
  Object.assign(openState, {
    readingEnteredSessionId: '', readingAckAttempt: 'old', pressPrefetchTarget: 'old', pressPrefetchCancelled: true,
    cleared: 0, prefetchCancels: 0, shown: null,
    clearSessionPressTimers() { openState.cleared++; },
    hub: {
      selectSession(id) { opened.push(id); return Promise.resolve(); },
      cancelPressPrefetch() { openState.prefetchCancels++; }
    },
    showSelectedConversation(id, fromTasks) { openState.shown = [id, fromTasks]; }
  });
  openState.openSession({ id: 'S1' }, true);
  assert.equal(opened[0], 'S1');
  assert.deepEqual(openState.shown, ['S1', true]);
  assert.equal(openState.readingEnteredSessionId, 'S1', '打开会话记录新进入标记');
  assert.equal(openState.readingAckAttempt, '');
  assert.equal(openState.cleared, 1);
  openState.openSession({ id: 'S2' });
  assert.equal(openState.readingEnteredSessionId, 'S2', '新进入会话以最新目标为准');

  const ackRow = fields => ({ sessionId: 'A', completedTurn: 0, readTurn: 0, manualUnread: false,
    failed: false, unread: false, ...fields });
  const ackMap = rows => new Map(rows.map(item => [item.sessionId, item]));
  const ReadingAck = runInNewContext(stripTypeScriptTypes('class ReadingAck {\n'
    + ['syncReadingAck', 'readingPageVisible'].map(name => privateBlock(shell, name)).join('\n')
    + '\n}\nReadingAck'), { HubPhase: { LIVE: 'live' } });
  const baseSnap = (extra = {}) => ({
    selectedSessionId: 'A', connected: true, phase: 'live', running: false,
    sessionReadingReady: true, sessionActionHost: 7, visibleCompletedTurn: 3,
    sessionReading: ackMap([ackRow({ sessionId: 'A', completedTurn: 3, readTurn: 1 })]), ...extra
  });
  const make = () => {
    const calls = [];
    const control = { revision: 7, result: true };
    const state = new ReadingAck();
    Object.assign(state, {
      active: true, appForegroundActive: true, detailOpen: true, connectBusy: false,
      composerHost: 'H', activeHostId: 'H', composerSession: 'A',
      pendingSheetVisible: false, featureSheetVisible: false, sheetDismissing: false, sheet: '',
      hostPickerOpen: false, aboutOpen: false, scanMode: '', huaweiAccountOpen: false, cloudSyncOpen: false,
      systemPickerActive: false, dictationPermissionBusy: false, dictationPermissionDialogOpen: false,
      readingEnteredSessionId: '', readingAckSelected: '', readingAckAttempt: '', readingAckBusy: false,
      snap: baseSnap(),
      hub: {
        terminalHostRevision: () => control.revision,
        acknowledgeReading(id, host, throughTurn, entered) {
          calls.push({ id, host, throughTurn, entered });
          return Promise.resolve(control.result);
        }
      }
    });
    const setSnap = patch => { state.snap = { ...state.snap, ...patch }; };
    const flush = async () => { for (let i = 0; i < 4; i++) await Promise.resolve(); };
    return { state, calls, control, setSnap, flush };
  };

  const blockedCases = [
    ['列表页', s => { s.detailOpen = false; }],
    ['后台', s => { s.active = false; }],
    ['非前台', s => { s.appForegroundActive = false; }],
    ['主机不一致', s => { s.composerHost = 'OTHER'; }],
    ['活动主机不一致', s => { s.activeHostId = 'OTHER'; }],
    ['会话为空', s => { s.composerSession = ''; }],
    ['会话不一致', s => { s.composerSession = 'B'; }],
    ['选中会话不一致', s => { s.snap.selectedSessionId = 'B'; }],
    ['连接断开', s => { s.snap.connected = false; }],
    ['未就绪阶段', s => { s.snap.phase = 'connecting'; }],
    ['连接忙碌', s => { s.connectBusy = true; }],
    ['已读基线未就绪', s => { s.snap.sessionReadingReady = false; }],
    ['主机修订不一致', s => { s.control.revision = 8; }],
    ['正文未收到完成轮次', s => { s.setSnap({ visibleCompletedTurn: 2 }); }],
    ['已读完成', s => { s.setSnap({ sessionReading: ackMap([ackRow({ sessionId: 'A', completedTurn: 3, readTurn: 3 })]) }); }],
    ['会话无已读记录', s => { s.setSnap({ sessionReading: ackMap([]) }); }],
    ['模型浮层覆盖', s => { s.sheet = 'model'; }],
    ['功能浮层覆盖', s => { s.featureSheetVisible = true; }],
    ['浮层退场中', s => { s.sheetDismissing = true; }],
    ['待答浮窗覆盖', s => { s.pendingSheetVisible = true; }],
    ['主机选择覆盖', s => { s.hostPickerOpen = true; }],
    ['关于浮层覆盖', s => { s.aboutOpen = true; }],
    ['扫码覆盖', s => { s.scanMode = 'qr'; }],
    ['华为账号覆盖', s => { s.huaweiAccountOpen = true; }],
    ['云同步覆盖', s => { s.cloudSyncOpen = true; }],
    ['系统选择器覆盖', s => { s.systemPickerActive = true; }],
    ['语音权限忙碌', s => { s.dictationPermissionBusy = true; }],
    ['语音权限弹窗', s => { s.dictationPermissionDialogOpen = true; }]
  ];
  for (const [label, mutate] of blockedCases) {
    const f = make();
    f.state.control = f.control;
    f.state.setSnap = f.setSnap;
    mutate(f.state);
    f.state.syncReadingAck();
    await f.flush();
    assert.equal(f.calls.length, 0, label + '时不得自动确认已读');
  }

  const natural = make();
  natural.setSnap({ visibleCompletedTurn: 2 });
  natural.state.syncReadingAck();
  await natural.flush();
  assert.equal(natural.calls.length, 0, '正文未收到最新完成轮次不确认');
  natural.setSnap({ visibleCompletedTurn: 3 });
  natural.state.syncReadingAck();
  await natural.flush();
  assert.deepEqual(natural.calls, [{ id: 'A', host: 7, throughTurn: 3, entered: false }],
    '正文收到后确认最新完成轮次');
  assert.equal(natural.state.readingAckBusy, false);
  natural.state.syncReadingAck();
  await natural.flush();
  assert.equal(natural.calls.length, 1, '同轮次不重复发送');
  natural.setSnap({ visibleCompletedTurn: 5,
    sessionReading: ackMap([ackRow({ sessionId: 'A', completedTurn: 4, readTurn: 3 })]) });
  natural.state.syncReadingAck();
  await natural.flush();
  assert.equal(natural.calls.length, 2);
  assert.deepEqual(natural.calls[1], { id: 'A', host: 7, throughTurn: 5, entered: false },
    '后续可见只确认正文最新完成轮次');
  natural.setSnap({ sessionReading: ackMap([ackRow({ sessionId: 'A', completedTurn: 4, readTurn: 5 })]) });
  natural.state.syncReadingAck();
  await natural.flush();
  assert.equal(natural.calls.length, 2, '已读完成后不再发送');

  const manual = make();
  manual.setSnap({ visibleCompletedTurn: 2,
    sessionReading: ackMap([ackRow({ sessionId: 'A', completedTurn: 2, readTurn: 2, manualUnread: true })]) });
  manual.state.readingEnteredSessionId = 'A';
  manual.state.syncReadingAck();
  await manual.flush();
  assert.deepEqual(manual.calls, [{ id: 'A', host: 7, throughTurn: 2, entered: true }],
    '新进入首次确认清除手动提醒');
  assert.equal(manual.state.readingEnteredSessionId, '');
  manual.setSnap({ visibleCompletedTurn: 4,
    sessionReading: ackMap([ackRow({ sessionId: 'A', completedTurn: 4, readTurn: 2 })]) });
  manual.state.syncReadingAck();
  await manual.flush();
  assert.equal(manual.calls.length, 2);
  assert.deepEqual(manual.calls[1], { id: 'A', host: 7, throughTurn: 4, entered: false },
    '后续可见确认不得再以 entered 清除');

  const noManual = make();
  noManual.setSnap({ visibleCompletedTurn: 2,
    sessionReading: ackMap([ackRow({ sessionId: 'A', completedTurn: 2, readTurn: 1, manualUnread: false })]) });
  noManual.state.readingEnteredSessionId = 'A';
  noManual.state.syncReadingAck();
  await noManual.flush();
  assert.deepEqual(noManual.calls, [{ id: 'A', host: 7, throughTurn: 2, entered: false }],
    '无手动提醒时新进入不传 entered=true');
  assert.equal(noManual.state.readingEnteredSessionId, '');

  const settled = make();
  settled.setSnap({ visibleCompletedTurn: 3,
    sessionReading: ackMap([ackRow({ sessionId: 'A', completedTurn: 3, readTurn: 3, manualUnread: false })]) });
  settled.state.readingEnteredSessionId = 'A';
  settled.state.syncReadingAck();
  await settled.flush();
  assert.equal(settled.calls.length, 0);
  assert.equal(settled.state.readingEnteredSessionId, '');

  const stale = make();
  stale.setSnap({ visibleCompletedTurn: 3,
    sessionReading: ackMap([ackRow({ sessionId: 'A', completedTurn: 3, readTurn: 2 })]) });
  stale.state.readingEnteredSessionId = 'B';
  stale.state.syncReadingAck();
  await stale.flush();
  assert.equal(stale.state.readingEnteredSessionId, '');
  assert.deepEqual(stale.calls, [{ id: 'A', host: 7, throughTurn: 3, entered: false }],
    '旧进入标记不得作用于其它会话');

  const missing = make();
  missing.setSnap({ sessionReading: ackMap([]) });
  missing.state.readingEnteredSessionId = 'A';
  missing.state.syncReadingAck();
  await missing.flush();
  assert.equal(missing.calls.length, 0);
  assert.equal(missing.state.readingEnteredSessionId, '');

  const waiting = make();
  waiting.setSnap({ visibleCompletedTurn: 1,
    sessionReading: ackMap([ackRow({ sessionId: 'A', completedTurn: 3, readTurn: 1, manualUnread: true })]) });
  waiting.state.readingEnteredSessionId = 'A';
  waiting.state.syncReadingAck();
  await waiting.flush();
  assert.equal(waiting.calls.length, 0, '进入后正文未收到也不提前确认');
  assert.equal(waiting.state.readingEnteredSessionId, 'A', '等待正文期间保留进入标记');
  waiting.setSnap({ visibleCompletedTurn: 3 });
  waiting.state.syncReadingAck();
  await waiting.flush();
  assert.deepEqual(waiting.calls, [{ id: 'A', host: 7, throughTurn: 3, entered: true }]);

  const failed = make();
  failed.control.result = false;
  failed.state.syncReadingAck();
  await failed.flush();
  assert.equal(failed.calls.length, 1);
  failed.state.syncReadingAck();
  await failed.flush();
  assert.equal(failed.calls.length, 1, '失败后同一可见态不循环重试');
  failed.state.detailOpen = false;
  failed.state.syncReadingAck();
  failed.state.detailOpen = true;
  failed.state.syncReadingAck();
  await failed.flush();
  assert.equal(failed.calls.length, 2, '重新可见后允许重新尝试一次');
  failed.state.syncReadingAck();
  await failed.flush();
  assert.equal(failed.calls.length, 2);

  const Perform = runInNewContext(stripTypeScriptTypes('class Perform {\n'
    + privateBlock(shell, 'performSessionAction') + '\n}\nPerform'), { $r: key => key });
  const marks = [];
  const perf = new Perform();
  Object.assign(perf, {
    actionItem: { id: 'S1' }, actionTicket: 1, actionHost: 7, sheet: 'sessionActions', active: true,
    composerHost: 'H', activeHostId: 'H', closed: 0, flushed: 0,
    snap: { sessionReadingReady: true, connected: true, sessionActionHost: 7 },
    hub: {
      terminalHostRevision: () => 7,
      markSessionReading(id, host, unread) { marks.push({ id, host, unread }); return Promise.resolve(true); }
    },
    flushSnapshotNow() { perf.flushed++; },
    closeSheet() { perf.sheet = ''; perf.closed++; },
    getUIContext() { return { getPromptAction: () => ({ showToast() {} }) }; }
  });
  assert.equal(await perf.performSessionAction('read', ''), true, '显式标为已读');
  assert.deepEqual(marks, [{ id: 'S1', host: 7, unread: false }], '标为已读传 unread=false');
  assert.equal(perf.sheet, '');
  assert.equal(perf.flushed, 1);
  assert.equal(perf.closed, 1);
  perf.actionItem = { id: 'S2' };
  perf.actionTicket++;
  perf.sheet = 'sessionActions';
  assert.equal(await perf.performSessionAction('unread', ''), true, '显式标为未读');
  assert.deepEqual(marks[1], { id: 'S2', host: 7, unread: true }, '标为未读传 unread=true');
  assert.equal(perf.closed, 2);
  perf.actionItem = { id: 'S3' };
  perf.actionTicket++;
  perf.sheet = 'sessionActions';
  perf.hub.markSessionReading = (id, host, unread) => {
    marks.push({ id, host, unread });
    return Promise.resolve(false);
  };
  assert.equal(await perf.performSessionAction('read', ''), false, '标记失败保持菜单');
  assert.equal(perf.sheet, 'sessionActions');
  assert.equal(perf.closed, 2);

  const guardCases = [
    s => { s.actionItem = undefined; },
    s => { s.sheet = 'model'; },
    s => { s.active = false; },
    s => { s.composerHost = 'OTHER'; },
    s => { s.snap.sessionReadingReady = false; },
    s => { s.snap.connected = false; },
    s => { s.snap.sessionActionHost = 8; },
    s => { s.hub.terminalHostRevision = () => 8; }
  ];
  for (const mutate of guardCases) {
    const g = new Perform();
    Object.assign(g, {
      actionItem: { id: 'G' }, actionTicket: 3, actionHost: 7, sheet: 'sessionActions', active: true,
      composerHost: 'H', activeHostId: 'H', closed: 0, flushed: 0,
      snap: { sessionReadingReady: true, connected: true, sessionActionHost: 7 },
      hub: { terminalHostRevision: () => 7,
        markSessionReading() { throw Error('守卫失效仍调用 Host'); } },
      flushSnapshotNow() { g.flushed++; },
      closeSheet() { g.closed++; },
      getUIContext() { return { getPromptAction: () => ({ showToast() {} }) }; }
    });
    mutate(g);
    assert.equal(await g.performSessionAction('read', ''), false, '未就绪不发送显式标记');
    assert.equal(g.flushed + g.closed, 0);
  }
  const staleTicket = new Perform();
  let staleMarks = 0;
  Object.assign(staleTicket, {
    actionItem: { id: 'T' }, actionTicket: 5, actionHost: 7, sheet: 'sessionActions', active: true,
    composerHost: 'H', activeHostId: 'H', closed: 0, flushed: 0,
    snap: { sessionReadingReady: true, connected: true, sessionActionHost: 7 },
    hub: { terminalHostRevision: () => 7,
      markSessionReading() { staleMarks++; staleTicket.actionTicket++; return Promise.resolve(true); } },
    flushSnapshotNow() { staleTicket.flushed++; },
    closeSheet() { staleTicket.closed++; },
    getUIContext() { return { getPromptAction: () => ({ showToast() {} }) }; }
  });
  assert.equal(await staleTicket.performSessionAction('unread', ''), false, '过期票据不关闭菜单');
  assert.equal(staleMarks, 1);
  assert.equal(staleTicket.closed + staleTicket.flushed, 0);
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
  state.historyImageSaving = true;
  state.onForegroundActiveChanged();
  assert.equal(state.sheet, 'historyImage', '系统选择保存位置时保留请求所属图片');
  assert.equal(state.historyImageTicket, 6);
  assert.equal(state.sheetCloses, 0);
  state.historyImageSaving = false;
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

async function verifyWithdrawnAnswers(shell, cardSource = questionCard, secretSource = secretDisplay) {
  const methods = withdrawalMethodNames(shell);
  assert.ok(methods.includes('recoverWithdrawnAnswers'), '找不到真实撤回恢复方法');
  const cardPrefix = (secretSource + '\n' + cardSource.split('@Component')[0])
    .replace(/^import .*$/gm, '').replaceAll('@Observed', '').replaceAll('export ', '');
  const stubs = [
    '  private userTextWritable(): boolean { return this.writable !== false; }',
    '  private dictationActive(): boolean { return this.dictation !== undefined; }',
    '  private editSessionInput(text: string): void {',
    '    const draft = this.sessionInput;',
    '    const prior = draft.text;',
    '    draft.edit(text);',
    '    this.editCalls++;',
    '    if (draft.text === prior && text !== prior) { throw new Error("editor sync failed"); }',
    '  }',
    '  private syncEditor(): void { this.syncCalls++; }'
  ].join('\n');
  const program = [
    cardPrefix,
    'class WithdrawalShell {',
    ...methods.map(name => privateBlock(shell, name)),
    stubs,
    '}',
    '({ create: () => new WithdrawalShell(), questionDraftFor, withdrawnDraftFor })'
  ].join('\n');
  const limitMatch = shell.match(/const WITHDRAWN_ANSWER_LIMIT(?:\s*:\s*number)?\s*=\s*(\d+)\s*;/);
  const api = runInNewContext(stripTypeScriptTypes(program), {
    ToolState: { PENDING: 'pending', RUNNING: 'running', SUCCESS: 'success', FAILED: 'failed', REJECTED: 'rejected' },
    PendingKind: { APPROVAL: 'approval', QUESTION: 'question' },
    COMPOSER_FOCUS_NONE: '',
    WITHDRAWN_ANSWER_LIMIT: limitMatch ? Number(limitMatch[1]) : 8
  });
  const colorQuestion = (patch = {}) => ({
    id: 'color', title: 'Pick a color', header: '', detail: '',
    choices: [{ id: 'Red', label: 'Red', detail: '' }, { id: 'Blue', label: 'Blue', detail: '' }],
    multiSelect: false, allowFreeText: true, planReview: false, approveLabel: 'Approve', canSkip: true, ...patch
  });
  const itemOf = ({ question: questionPatch = {}, item: itemPatch = {} } = {}) => {
    const question = colorQuestion(questionPatch);
    return {
      id: 'question:1#color', kind: 'question', sessionId: 'S', sessionTitle: 'S', title: 'Pick a color',
      detail: '', raw: '{}', choices: question.choices, multiSelect: question.multiSelect,
      allowFreeText: question.allowFreeText, questions: [question], questionCallId: 'call-1', at: 1, ...itemPatch
    };
  };
  const memoryStore = () => {
    const rows = new Map();
    const puts = [];
    return {
      rows, puts,
      read(host, key) { return rows.get(JSON.stringify([host, key])); },
      put(row) {
        const key = JSON.stringify([row.host, row.session]);
        puts.push(row.text);
        if (row.text) rows.set(key, { ...row });
        else rows.delete(key);
      }
    };
  };
  const baseSnapshot = (patch = {}) => ({
    connected: true, selectedSessionId: 'S', sessionActionHost: 7, pending: [], trajectory: [],
    attachments: [], ...patch
  });
  const terminalRow = (patch = {}) => ({
    kind: 'tool', callId: 'call-1', toolName: 'ask_user_question', toolState: 'failed',
    questionAborted: true, internal: false, ...patch
  });
  const makeShell = (options = {}) => {
    const state = api.create();
    const store = memoryStore();
    const draft = {
      text: options.text ?? '', version: 0, caret: -1,
      draftHost: 'H', draftSession: 'S',
      draftHasAttachments: options.attachments === true,
      attachedCount: options.attachments === true ? 2 : 0,
      draftAttachmentKnown: options.attachments === true,
      restoredNeedsAttachments: options.attachments === true,
      edit(next) {
        if (next !== this.text) { this.text = next; this.version++; }
      }
    };
    Object.assign(state, {
      active: true, appForegroundActive: true, activeHostId: 'H', composerHost: 'H', composerSession: 'S',
      connectGeneration: 1, connectBusy: false, attachBusy: false, sending: false, systemPickerActive: false,
      hostPickerOpen: false, aboutOpen: false, pendingSheetVisible: false, dictation: undefined,
      dictationPermissionBusy: false, dictationPermissionDialogOpen: false, dictationPermissionHome: false,
      keyboardOpen: false, conversationComposerFocused: false, homeComposerFocused: false,
      composerFocusTarget: '', writable: true,
      sessionInput: draft, chosenCommands: new WeakMap(),
      withdrawnAnswers: [], withdrawnContext: '', detailOpen:true,
      hostTerminalRevision: 7, editCalls: 0, syncCalls: 0,
      snap: baseSnapshot({ attachments: options.attachments === true ? [{ receiptId: 'keep' }] : [] })
    });
    state.hub = {
      sends: 0,
      sendMessage() { this.sends++; throw new Error('禁止自动发送'); },
      snapshot: () => state.snap,
      terminalHostRevision: () => state.hostTerminalRevision
    };
    const mount = (item) => {
      const answer = api.questionDraftFor(item);
      answer.attach(item, 'H', store);
      return answer;
    };
    return { state, store, draft, mount };
  };
  const step = (state, previous, snapshot) => {
    state.snap = snapshot;
    state.recoverWithdrawnAnswers(previous, snapshot);
  };
  const queueWithdrawal = (options = {}) => {
    const fixture = makeShell(options);
    const item = itemOf({ item: options.item ?? {} });
    const answer = fixture.mount(item);
    answer.edit(options.answer ?? 'queued answer');
    const s0 = baseSnapshot({ pending: [item] });
    const s1 = baseSnapshot({ pending: [] });
    step(fixture.state, s0, s0);
    step(fixture.state, s0, s1);
    return { ...fixture, item, answer, s0, s1 };
  };

  for (const scenario of ['ok','late','ambiguous','mismatch','unmounted','continued']) {
    const {state,draft,store}=makeShell();
    state.activeHostId=state.composerHost=draft.draftHost='';
    const item=itemOf({item:{questionCallId:undefined}});
    const raw={id:'color',question:'Pick a color',multi_select:false,options:[{label:'Red'},{label:'Blue'}]};
    if(scenario==='mismatch') raw.options[0].label='yellow';
    const running=terminalRow({toolState:'running',questionAborted:false,toolArgs:JSON.stringify({questions:[raw]})});
    if(scenario!=='unmounted') api.questionDraftFor(item).attach(item,'',store).edit('legacy');
    const trajectory=scenario==='ambiguous'?[running,{...running,callId:'other'}]:[running];
    const start=baseSnapshot({pending:[item],trajectory});
    const end=baseSnapshot({trajectory:[terminalRow()]});
    step(state,start,start);
    const mid=scenario==='late'?baseSnapshot({pending:[item],trajectory:end.trajectory}):start;
    step(state,start,mid);
    if(scenario==='continued')end.pending=[itemOf({item:{id:'late',questionContinued:true}})];
    step(state,mid,end);
    assert.equal(draft.text,['ok','late'].includes(scenario)?'- Pick a color\n  legacy':'',scenario);
    assert.equal(store.rows.size,0);
  }

  // Empty host ID is the phone's actual local environment. The tool result
  // can replace a row without changing the array length or the last item.
  {
    const {state,draft,store} = makeShell();
    state.activeHostId = state.composerHost = draft.draftHost = '';
    const item = itemOf();
    const answer = api.questionDraftFor(item).attach(item,'',store);
    answer.edit('local answer');
    const tail = {id:'tail',kind:'message',streaming:true};
    const s0 = baseSnapshot({pending:[item]});
    const s1 = baseSnapshot({trajectory:[terminalRow({toolState:'running',questionAborted:false}),tail]});
    const s2 = baseSnapshot({trajectory:[terminalRow(),tail]});
    step(state,s0,s0);
    step(state,s0,s1);
    assert.equal(draft.text,'');
    step(state,s1,s2);
    assert.equal(draft.text,'- Pick a color\n  local answer');
    assert.equal(state.hub.sends,0);
  }

  // 先丢 pending 后收终态；已有文本与附件保留，重放不重复，绝不发送。
  {
    const { state, store, draft, mount } = makeShell({ text: 'existing line', attachments: true });
    const item = itemOf({ item: { id: 'question:10#color' } });
    const answer = mount(item);
    answer.edit('first line\nsecond line');
    assert.equal(api.withdrawnDraftFor(item)?.withdrawnText(), '- Pick a color\n  first line\nsecond line');
    const s0 = baseSnapshot({ pending: [item] });
    step(state, s0, s0);
    const removed = baseSnapshot({ pending: [] });
    step(state, s0, removed);
    assert.equal(draft.text, 'existing line', '仅移除 pending 不能恢复');
    assert.equal(store.rows.size, 1, '未确认前保留原问答草稿');
    const offline = baseSnapshot({ pending: [], connected: false });
    step(state, removed, offline);
    assert.equal(draft.text, 'existing line', '断线不能凭 pending 消失恢复');
    step(state, offline, removed);
    assert.equal(draft.text, 'existing line', '重连但无终态不能恢复');
    const done = baseSnapshot({ pending: [], trajectory: [terminalRow()] });
    step(state, removed, done);
    const expected = 'existing line\n- Pick a color\n  first line\nsecond line';
    assert.equal(draft.text, expected, '先丢 pending 后收终态应恢复一次');
    assert.equal(state.editCalls, 1, '只写入会话草稿一次');
    assert.equal(state.syncCalls, 1, '复用现有编辑器同步');
    assert.equal(store.rows.size, 0, '恢复后清除原问答草稿');
    assert.equal(draft.draftHasAttachments, true, '保留编辑器已有附件状态');
    assert.equal(draft.attachedCount, 2, '保留编辑器已有附件计数');
    assert.equal(draft.draftAttachmentKnown, true);
    assert.equal(draft.restoredNeedsAttachments, true);
    assert.equal(state.hub.sends, 0, '禁止自动发送');
    assert.equal(state.sending, false);
    step(state, done, done);
    step(state, s0, done);
    step(state, done, baseSnapshot({ pending: [], trajectory: [terminalRow()] }));
    assert.equal(draft.text, expected, '重复回放不重复追加');
    assert.equal(state.editCalls, 1);
  }

  // 先有终态后丢 pending；pending 仍在时不能提前恢复。
  {
    const { state, draft, mount } = makeShell();
    const item = itemOf({ item: { id: 'question:20#color' } });
    const answer = mount(item);
    answer.edit('reverse order');
    const s0 = baseSnapshot({ pending: [item] });
    step(state, s0, s0);
    const pendingTerminal = baseSnapshot({ pending: [item], trajectory: [terminalRow()] });
    step(state, s0, pendingTerminal);
    assert.equal(draft.text, '', '仍有 pending 时不得恢复');
    step(state, pendingTerminal, baseSnapshot({ pending: [item], trajectory: [terminalRow()] }));
    assert.equal(draft.text, '');
    const removed = baseSnapshot({ pending: [], trajectory: pendingTerminal.trajectory });
    step(state, pendingTerminal, removed);
    const expected = '- Pick a color\n  reverse order';
    assert.equal(draft.text, expected, '先有终态后丢 pending 应恢复一次');
    assert.equal(state.editCalls, 1);
    step(state, pendingTerminal, removed);
    step(state, removed, baseSnapshot({ pending: [], trajectory: [terminalRow()] }));
    assert.equal(draft.text, expected, '反序恢复后重复回放不重复追加');
    assert.equal(state.editCalls, 1);
  }

  // 交错重投 continued 卡片：待答期间不确认；补答卡片挂载后消失才恢复一次。
  {
    const { state, store, draft, mount } = makeShell();
    const original = itemOf({ item: { id: 'question:30#color' } });
    const originalDraft = mount(original);
    originalDraft.edit('continued answer');
    const s0 = baseSnapshot({ pending: [original] });
    step(state, s0, s0);
    const removed = baseSnapshot({ pending: [] });
    step(state, s0, removed);
    const continued = itemOf({ item: { id: 'question:31#color', questionContinued: true } });
    const withContinued = baseSnapshot({ pending: [continued] });
    step(state, removed, withContinued);
    assert.equal(draft.text, '', '重投 continued 仍待答时不得恢复');
    const continuedDraft = mount(continued);
    assert.equal(continuedDraft.custom, 'continued answer', '补答卡片加载原已填草稿');
    assert.ok(api.withdrawnDraftFor(continued), '补答卡片挂载后可参与后续恢复');
    const continuedTerminal = baseSnapshot({ pending: [continued], trajectory: [terminalRow()] });
    step(state, withContinued, continuedTerminal);
    assert.equal(draft.text, '', 'continued 仍在 pending 时不得确认');
    const done = baseSnapshot({ pending: [], trajectory: [terminalRow()] });
    step(state, continuedTerminal, done);
    const expected = '- Pick a color\n  continued answer';
    assert.equal(draft.text, expected, 'continued 消失且终态明确后只恢复一次');
    assert.equal(state.editCalls, 1, '交错重投不产生重复追加');
    assert.equal(store.rows.size, 0, '恢复后清除 continued 草稿');
    step(state, done, baseSnapshot({ pending: [], trajectory: [terminalRow()] }));
    assert.equal(draft.text, expected);
    assert.equal(state.editCalls, 1);
  }

  // 宿主切换、会话切换与宿主修订变化都不应恢复。
  {
    const { state, draft, s1 } = queueWithdrawal();
    state.activeHostId = 'H2';
    state.composerHost = 'H2';
    state.connectGeneration = 2;
    step(state, s1, baseSnapshot({ pending: [], trajectory: [terminalRow()] }));
    assert.equal(draft.text, '', '切换宿主后不得恢复旧问答');
    assert.equal(state.editCalls, 0);
  }
  {
    const { state, draft, s1 } = queueWithdrawal();
    state.composerSession = 'S2';
    state.sessionInput.draftSession = 'S2';
    step(state, s1, baseSnapshot({ pending: [], selectedSessionId: 'S2', trajectory: [terminalRow()] }));
    assert.equal(draft.text, '', '切换已选会话后不得恢复旧问答');
    assert.equal(state.editCalls, 0);
  }
  {
    const { state, draft, s1 } = queueWithdrawal();
    step(state, s1, baseSnapshot({ pending: [], sessionActionHost: 8, trajectory: [terminalRow()] }));
    assert.equal(draft.text, '', '宿主修订变化后不得恢复旧问答');
    assert.equal(state.editCalls, 0);
  }

  // internal、错误工具名不确认；明确撤回才恢复。失败但非撤回永久不恢复。
  {
    const { state, draft, s1 } = queueWithdrawal();
    const internal = baseSnapshot({ pending: [], trajectory: [terminalRow({ internal: true })] });
    step(state, s1, internal);
    assert.equal(draft.text, '', 'internal 终态不能确认撤回');
    const wrongTool = baseSnapshot({ pending: [], trajectory: [terminalRow({ toolName: 'bash' })] });
    step(state, internal, wrongTool);
    assert.equal(draft.text, '');
    const real = baseSnapshot({ pending: [], trajectory: [terminalRow()] });
    step(state, wrongTool, real);
    assert.equal(draft.text, '- Pick a color\n  queued answer', '非内部明确撤回终态到达后恢复');
    assert.equal(state.editCalls, 1);
  }
  {
    const { state, draft, s1 } = queueWithdrawal();
    const failed = baseSnapshot({ pending: [], trajectory: [terminalRow({ questionAborted: false })] });
    step(state, s1, failed);
    assert.equal(draft.text, '', '失败但非撤回不能恢复');
    step(state, failed, baseSnapshot({ pending: [], trajectory: [terminalRow()] }));
    assert.equal(draft.text, '', '已结算失败不再改判为撤回');
  }

  // 审批、计划、未挂载与已提交问题全部排除。
  {
    const { state, draft, mount } = makeShell();
    const approvalQuestion = colorQuestion({
      id: 'cua-app-access', title: 'Allow?', canSkip: false, allowFreeText: false,
      approvalKind: 'cua-app-access', approveLabel: 'Allow', rejectLabel: 'Deny',
      choices: [{ id: 'Allow', label: 'Allow', detail: '' }, { id: 'Deny', label: 'Deny', detail: '' }]
    });
    const approval = {
      id: 'approval-1', kind: 'approval', sessionId: 'S', sessionTitle: 'S', title: 'Allow?', detail: '',
      raw: '{}', choices: approvalQuestion.choices, multiSelect: false, allowFreeText: false,
      questions: [approvalQuestion], questionCallId: 'call-appr', at: 1
    };
    mount(approval);
    const p0 = baseSnapshot({ pending: [approval] });
    step(state, p0, p0);
    step(state, p0, baseSnapshot({ pending: [], trajectory: [terminalRow({ callId: 'call-appr' })] }));
    assert.equal(draft.text, '', '审批不处理');
    const planQuestion = colorQuestion({
      id: 'plan-review', title: 'Plan', detail: 'Plan text', planReview: true, canSkip: false, approveLabel: 'Red'
    });
    const plan = {
      id: 'plan-1', kind: 'question', sessionId: 'S', sessionTitle: 'S', title: 'Plan', detail: 'Plan text',
      raw: '{}', choices: planQuestion.choices, multiSelect: false, allowFreeText: true,
      questions: [planQuestion], questionCallId: 'call-plan', at: 1
    };
    const planDraft = mount(plan);
    planDraft.edit('revision');
    assert.equal(api.withdrawnDraftFor(plan), undefined, '计划审核不保留撤回答复');
    const q0 = baseSnapshot({ pending: [plan] });
    step(state, q0, q0);
    step(state, q0, baseSnapshot({ pending: [], trajectory: [terminalRow({ callId: 'call-plan' })] }));
    assert.equal(draft.text, '', '计划审核不处理');
    const neverMounted = itemOf({ item: { id: 'question:40#color' } });
    const n0 = baseSnapshot({ pending: [neverMounted] });
    step(state, n0, n0);
    step(state, n0, baseSnapshot({ pending: [], trajectory: [terminalRow()] }));
    assert.equal(draft.text, '', '未真实挂载的问题不恢复');
    const submitted = itemOf({ item: { id: 'question:41#color' } });
    const submittedDraft = mount(submitted);
    submittedDraft.edit('submitted answer');
    await submittedDraft.submit(async () => true);
    assert.equal(api.withdrawnDraftFor(submitted), undefined, '已提交问答不保留撤回答复');
    const u0 = baseSnapshot({ pending: [submitted] });
    step(state, u0, u0);
    step(state, u0, baseSnapshot({ pending: [], trajectory: [terminalRow()] }));
    assert.equal(draft.text, '', '已提交问答不恢复');
  }
}

verifySheetKeyboard(page);
await verifyReadingAck(page);
verifyFirstHistory(page);
verifyComposerHeight(page);
verifyPanelPages(page);
await verifyNavigation(page);
await run(page, models);
await verifyWithdrawnAnswers(page);
verifyComplexRows(page, helpers);
verifySessionImageAttachments(page, helpers);
verifyOrderedParts(page, helpers);
verifyQuestionReceipts(page, helpers);
verifyTodoPairing(page);
verifyDeliverables(page, helpers);
await verifyTurnChanges(page, helpers);
await verifyCompaction(page, helpers);
await verifyWorkflow(page, helpers);
verifySessionReferences(page, helpers);
verifyAgentLink(page, helpers);
verifyLiveTail(page, models);
verifyLiveAssistant(liveAssistant);
if (process.argv.includes('--self-test')) {
  for (const [from, to, label] of [
    ['if (item.kind === TrajectoryKind.TOOL && item.toolName === \'todo_write\' && this.pairedTodoRow(item, trajectory, i)) {',
      'if (item.kind === TrajectoryKind.TOOL && item.toolName === \'todo_write\') {', '未配对也去除待办工具行'],
    ['const paired: boolean = pairedTodoCall(call, next);', 'const paired: boolean = true;', '宽松配对']
  ]) {
    const mutant = page.replace(from, to);
    assert.notEqual(mutant, page, '待办配对变异未生效 ' + label);
    assert.throws(() => verifyTodoPairing(mutant), assert.AssertionError, '未检出待办配对回归 ' + label);
  }
  for (const [from, to, label] of [
    ['current.length !== persisted.length', 'false', '忽略待办条数'],
    ['current[i].content !== persisted[i].content || current[i].status !== persisted[i].status', 'false', '忽略待办内容状态']
  ]) {
    const mutant = todoHistorySource.replace(from, to);
    assert.notEqual(mutant, todoHistorySource, '待办严格比较变异未生效 ' + label);
    assert.throws(() => verifyTodoPairing(page, mutant), assert.AssertionError, '未检出待办严格比较回归 ' + label);
  }
  assert.throws(() => verifySheetKeyboard(page.replace('this.sheetGuardArmed = fresh;', 'this.sheetGuardArmed = false;')), /同处连击/);
  assert.throws(() => verifyPanelPages(page.replace("this.panelPage = 'scheduleDetail';", "this.panelPage = '';")), assert.AssertionError,
    '未检出编辑/投递记录返回跳级');
  assert.throws(() => verifyPanelPages(page.replace("page: $panelPage,", '')), assert.AssertionError,
    '未检出调度面板子页绑定丢失');
  assert.throws(() => verifySheetKeyboard(page.replace('this.featureSheetVisible || !this.sheetDismissing', 'false')), /旧面板不能提前解除新面板的布局约束/);
  assert.throws(() => verifySheetKeyboard(page.replace('this.restoreComposerFocus(true);', '')), /退场开始/);
  assert.throws(() => verifySheetKeyboard(page.replace('this.imeUnderlayHeight = this.shellHeight;', '')), /512/);
  for (const [from, to] of [
    ['const clearing: boolean = this.readingEnteredSessionId === id && row.manualUnread === true;',
      'const clearing: boolean = false;'],
    ['const key: string = `${host}:${id}:${row.completedTurn}:${visible}`;', "const key: string = 'fixed';"],
    ['if (!this.readingPageVisible()) {\n      this.readingAckAttempt = \'\';\n      return;\n    }',
      'if (false) {\n      return;\n    }'],
    ['if (row.completedTurn !== 0 && row.completedTurn > visible) {\n      return;\n    }', ''],
    ['const host: number = snapshot.sessionActionHost;', 'const host: number = 0;'],
    ['await this.hub.markSessionReading(item.id, host, action === \'unread\')',
      'await this.hub.markSessionReading(item.id, host, action === \'read\')'],
    ['this.hub.acknowledgeReading(id, host, visible, clearing)', 'this.hub.acknowledgeReading(id, host, visible, false)'],
    ['this.readingEnteredSessionId = item.id;', ''],
    ['    if (typeof this.syncReadingAck === \'function\') {\n      this.syncReadingAck();\n    }', ''],
    ['      this.pendingSheetVisible = false;\n      this.readingAckAttempt = \'\';', '      this.pendingSheetVisible = false;']
  ]) {
    const mutant = page.replace(from, to);
    assert.notEqual(mutant, page, '变异未生效 ' + from);
    await assert.rejects(() => verifyReadingAck(mutant), assert.AssertionError, '未检出已读确认回归 ' + from);
  }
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
  for (const [from, to] of [
    ['hub.hasLocalDocument(l) || hub.hasLocalDocument(r)', 'false'],
    ['if (l.previewable === true || r.previewable === true) {', 'if (false) {'],
    ['if (l !== r) {', 'if (false) {'],
    ['&& sameAttachmentList(a.toolImages, b.toolImages)', ''],
    ['&& sameAttachmentList(a.assistantImages, b.assistantImages)', ''],
    ['if (!sameAttachmentList(a.item.assistantImages, b.item.assistantImages)) {\n    return false;\n  }\n  ', ''],
    ['|| (entry.item.assistantImages !== undefined && entry.item.assistantImages.length > 0)', ''],
    ['if (l.name !== r.name || l.kind !== r.kind || l.mediaType !== r.mediaType || l.bytes !== r.bytes) {', 'if (false) {']
  ]) {
    const mutant = helpers.replace(from, to);
    assert.notEqual(mutant, helpers, '附件复用变异未生效 ' + from);
    assert.throws(() => verifySessionImageAttachments(page, mutant), assert.AssertionError, '未检出图片引用复用回归 ' + from);
  }
  assert.throws(() => verifyQuestionReceipts(page.replace('&& this.sameQuestionParts(prior, next)', ''), helpers),
    assert.AssertionError, '未检出回执变化后的缓存失效');
  for (const [from, to] of [
    ['if (found >= 0) {', 'if (false) {'],
    ['if (doc.path.trim().length === 0) {', 'if (false) {'],
    ['workspace.length > 0 && workspace === this.messageWorkspace', 'workspace.length > 0'],
    ['if (!this.deliverablePathAllowed(entryId, path)) {\n        return;\n      }', ''],
    ['      if (!this.deliverableSessionCurrent(key, generation, workspace)) {\n        return;\n      }\n      if (!this.deliverablePathAllowed(entryId, path)) {',
      '      if (!this.deliverablePathAllowed(entryId, path)) {']
  ]) {
    const mutant = page.replace(from, to);
    assert.notEqual(mutant, page, '交付物变异未生效 ' + from);
    assert.throws(() => verifyDeliverables(mutant, helpers), assert.AssertionError, '未检出交付物回归 ' + from);
  }
  for (const [from, to] of [
    ['!samePresentedDocuments(a.deliverables, b.deliverables)', 'false'],
    ['a[i].path !== b[i].path || a[i].description !== b[i].description', 'false'],
    ['|| entry.deliverables.length > 0', '']
  ]) {
    const mutant = helpers.replace(from, to);
    assert.notEqual(mutant, helpers, '交付物缓存变异未生效 ' + from);
    assert.throws(() => verifyDeliverables(page, mutant), assert.AssertionError, '未检出交付物缓存比较 ' + from);
  }
  for (const [from, to] of [
    ['this.onToggle(next);\n      this.expanded = next;', 'this.expanded = next;\n      this.onToggle(next);'],
    ['this.onToggle(next);\n      this.expanded = next;', 'this.expanded = next;']
  ]) {
    const mutant = deliverables.replace(from, to);
    assert.notEqual(mutant, deliverables, '交付物切换变异未生效 ' + from);
    assert.throws(() => verifyDeliverables(page, helpers, mutant), assert.AssertionError,
      '未检出交付物切换前通知父组件 ' + from);
  }
  for (const [from, to] of [
    ['      onLocate: this.deliverableLocateAction(entry),\n      onToggle: this.deliverableToggleAction(entry)',
      '      onLocate: this.deliverableLocateAction(entry)'],
    ['if (!expanding || !this.deliverableFollowAllowed(key, generation, entryId)) {', 'if (!expanding) {'],
    ['!this.detailAtBottom || this.detailScrolling ||\n      this.historyTouch || this.historyGesture || this.jumpAnchorId.length > 0',
      '!this.detailAtBottom ||\n      this.historyTouch || this.historyGesture || this.jumpAnchorId.length > 0'],
    ['entryId.length > 0 && entryId === this.latestAssistantId', 'entryId.length > 0'],
    ['ownerKey !== this.composerKey || hostKey !== `${this.activeHostId}:${this.connectGeneration}`', 'false']
  ]) {
    const mutant = page.replace(from, to);
    assert.notEqual(mutant, page, '交付物展开变异未生效 ' + from);
    assert.throws(() => verifyDeliverables(mutant, helpers, deliverables), assert.AssertionError,
      '未检出交付物展开贴底回归 ' + from);
  }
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
  for (const [from, to] of [
    ['!sameChangeAnchors(a.changes, b.changes)', 'false'],
    ['a[i].seq !== b[i].seq || a[i].turn !== b[i].turn', 'false'],
    ['|| a[i].toolOnly !== b[i].toolOnly', ''],
    ['&& Number.isSafeInteger(turn) && turn >= 1', ''],
    ['&& Number.isSafeInteger(seq) && seq >= 1 && Number.isSafeInteger(turn) && turn >= 1', ''],
    ['|| entry.changes.length > 0', '']
  ]) {
    const mutant = helpers.replace(from, to);
    assert.notEqual(mutant, helpers, '改动聚合变异未生效 ' + from);
    await assert.rejects(verifyTurnChanges(page, mutant), { code: 'ERR_ASSERTION' }, '未检出改动聚合回归 ' + from);
  }
  for (const [from, to] of [
    ['if (prior.toolOnly) {', 'if (false) {'],
    ['        if (seq > prior.seq) {\n          entry.changes[i] = { seq: seq, turn: turn, toolOnly: true };',
      '        if (seq !== prior.seq) {\n          entry.changes[i] = { seq: seq, turn: turn, toolOnly: true };'],
    ['          if (changeOwner !== undefined) {\n            this.appendChangeAnchor(changeOwner, changeSeq, changeTurn, false);\n            continue;\n          }\n', ''],
    ['if (changeTurn < highestChangeTurn) {', 'if (false) {'],
    ['if (toolOwner !== undefined && toolOwner !== current && toolTurn < highestChangeTurn) {', 'if (false) {'],
    ['            if (toolOwner !== undefined) {\n              this.appendChangeAnchor(toolOwner, toolSeq, toolTurn, true);',
      '            if (false) {\n              this.appendChangeAnchor(toolOwner, toolSeq, toolTurn, true);'],
    ['if (summary.toolOnly !== undefined && summary.toolOnly !== true && summary.toolOnly !== false) {', 'if (false) {'],
    ['const scope: string = summary.toolOnly === true ? \'工具记录\' : \'全量净变更\';', 'const scope: string = \'全量净变更\';'],
    ['this.changeReviewSummary !== undefined && this.changeReviewSummary.toolOnly === true\n        ? \'工具改动记录\' : \'本轮改动\';', '\'本轮改动\';'],
    ['if (this.keyboardOpen || this.planPreviewFinding) { return SheetSize.LARGE; }', 'if (false) { return SheetSize.LARGE; }'],
    ['      + (notice > 0 ? 10 : 0);\n    return total > PLAN_PREVIEW_FIT_MAX_VP ? SheetSize.LARGE : total;', '      + (notice > 0 ? 10 : 0);\n    return total;'],
    ['      if (changeRecord && !changeItem) {\n        continue;\n      }\n', ''],
    ['if (summary === undefined || !this.changeContextCurrent(key, generation, host, hostRevision, session)) {', 'if (summary === undefined) {'],
    ['if (diff === undefined || !this.changeReviewCurrent(ticket) || diff.path !== path) {', 'if (diff === undefined || !this.changeReviewCurrent(ticket)) {'],
    ['    return (summary: TurnChangeSummary, index: number): void => {\n      if (this.sheet.length > 0) {\n        return;\n      }\n', '    return (summary: TurnChangeSummary, index: number): void => {\n'],
    ['if (!this.changeSummaryValid(summary, seq, turn)) {\n        return;\n      }', ''],
    ['    this.changeReviewTicket++;\n    this.changeReviewSummary = undefined;', '    this.changeReviewSummary = undefined;'],
    ['      if (!this.changeReviewCurrent(ticket)) {\n        return Promise.resolve(undefined);\n      }\n      const summary: TurnChangeSummary | undefined = this.changeReviewSummary;\n      if (summary === undefined || path.length === 0) {',
      '      const summary: TurnChangeSummary | undefined = this.changeReviewSummary;\n      if (summary === undefined || path.length === 0) {']
  ]) {
    const mutant = page.replace(from, to);
    assert.notEqual(mutant, page, '改动审阅变异未生效 ' + from);
    await assert.rejects(verifyTurnChanges(mutant, helpers), { code: 'ERR_ASSERTION' }, '未检出改动审阅回归 ' + from);
  }
  for (const [from, to] of [
    ['if (item.kind === TrajectoryKind.COMPACTION) {\n        const info', 'if (false) {\n        const info'],
    ['else if (entry.role === \'compaction\') {\n      this.ConversationCompactMarker(entry)\n    } else if (entry.role === \'command\') {',
      'else if (entry.role === \'command\') {'],
    ['if (this.sheet === \'compactPreview\' && !this.compactPreviewCurrent(this.compactPreviewTicket)) {\n      this.closeSheet();\n    }', ''],
    ['        if (!allowed()) {\n          return \'\';\n        }\n        return typeof text', '        return typeof text'],
    ['    return this.compactPreviewSession === this.snap.selectedSessionId\n      && this.compactMarkerAllowed(this.compactPreviewId, this.compactPreviewSeq);', '    return true;'],
    ['if (this.sheet.length > 0 || this.connectBusy) {\n      return;\n    }', ''],
    ['    this.compactPreviewTicket++;\n    this.compactPreviewId = \'\';', '    this.compactPreviewId = \'\';']
  ]) {
    const mutant = page.replace(from, to);
    assert.notEqual(mutant, page, '压缩摘要变异未生效 ' + from);
    await assert.rejects(verifyCompaction(mutant, helpers), { code: 'ERR_ASSERTION' }, '未检出压缩摘要回归 ' + from);
  }
  for (const [from, to] of [
    ['return a.id === b.id && a.status === b.status && a.manual === b.manual\n    && a.itemCount === b.itemCount && a.tokenCount === b.tokenCount && a.summarySeq === b.summarySeq;',
      'return a.id === b.id && a.status === b.status && a.manual === b.manual;'],
    ['&& sameCompactionInfo(a.compaction, b.compaction)', ''],
    ['if (info.id.length === 0 || info.id.length > 512) {', 'if (false) {'],
    ['return info.status === \'complete\' && info.summarySeq >= 0;', 'return true;'],
    ['if (info.status !== \'running\' && info.status !== \'complete\' && info.status !== \'failed\'\n    && info.status !== \'interrupted\') {', 'if (false) {']
  ]) {
    const mutant = helpers.replace(from, to);
    assert.notEqual(mutant, helpers, '压缩标记变异未生效 ' + from);
    await assert.rejects(verifyCompaction(page, mutant), { code: 'ERR_ASSERTION' }, '未检出压缩标记回归 ' + from);
  }
  for (const [from, to] of [
    ['if (entry.role === \'workflow\') {\n      this.ConversationWorkflowCard(entry)\n    } else if (entry.role === \'compaction\') {',
      'if (entry.role === \'compaction\') {'],
    ['if (item.kind === TrajectoryKind.WORKFLOW) {\n        const workflow', 'if (false) {\n        const workflow'],
    ['childIds: this.workflowChildIds(entry.item.workflow),', 'childIds: [],'],
    ['if (member.status !== \'running\') {\n        continue;\n      }\n', ''],
    ['&& child.mode !== \'external\' && child.state === SubagentRowState.RUNNING', '&& child.state === SubagentRowState.RUNNING'],
    ['&& child.mode !== \'external\' && child.state === SubagentRowState.RUNNING', '&& child.mode !== \'external\''],
    ['|| !this.workflowMarkerAllowed(info)', ''],
    ['const sheetReady: boolean = fromWorkflow ? this.sheet.length === 0 : this.sheet === \'agentRoster\';',
      'const sheetReady: boolean = true;'],
    ['if (fromWorkflow && (this.activeHostId !== this.composerHost',
      'if (fromWorkflow && (false'],
    ['return selected !== undefined && selected.id === this.composerSession && selected.origin === \'subagent\'\n      && selected.parentSessionId === this.snap.subagentParentId;',
      'return true;'],
    ["selected.id === this.composerSession && selected.origin === 'subagent'",
      "selected.id === this.composerSession && selected.origin === 'side'"],
    ['&& selected.parentSessionId === this.snap.subagentParentId;',
      '&& selected.parentSessionId !== this.snap.subagentParentId;'],
    ["if (this.snap.subagentParentId.length > 0 && (parent.origin !== 'subagent'",
      "if (false && (parent.origin !== 'subagent'"],
    ['|| (!fromRoster && (row.parentId !== this.composerSession || row.id === this.composerSession',
      '|| (!fromRoster && (row.parentId !== (this.snap.subagentParentId || this.composerSession) || row.id === this.composerSession']
  ]) {
    const mutant = page.replace(from, to);
    assert.notEqual(mutant, page, '工作流卡片变异未生效 ' + from);
    await assert.rejects(verifyWorkflow(mutant, helpers), { code: 'ERR_ASSERTION' }, '未检出工作流卡片回归 ' + from);
  }
  for (const [from, to] of [
    ['|| human.humanPrompt !== true', '|| false'],
    ['|| next.internal !== true || next.humanPrompt === true', '|| next.humanPrompt === true'],
    ['nextSeq !== humanSeq + 1', 'nextSeq <= humanSeq'],
    ['|| next.speaker !== Speaker.USER', ''],
    ['|| !sameSessionLabels(a.sessionLabels, b.sessionLabels)', ''],
    ['!sameSessionRecallStats(a.sessionRecallStats, b.sessionRecallStats) ||', ''],
    ['if (!Array.isArray(rawStats) || rawStats.length === 0 || rawStats.length > 64) {',
      'if (!Array.isArray(rawStats)) {'],
    ['out.push({ label: label, retained: retained, omitted: omitted, truncated: truncated });',
      'out.push(raw);'],
    ['!Number.isSafeInteger(retained) ||', '']
  ]) {
    const mutant = helpers.replace(from, to);
    assert.notEqual(mutant, helpers, '会话引用投影变异未生效 ' + from);
    assert.throws(() => verifySessionReferences(page, mutant), assert.AssertionError,
      '未检出会话引用投影回归 ' + from);
  }
  for (const [from, to] of [
    ["entry.item.userAttachments?.length && entry.body.includes('DSHM-')", 'true'],
    ['if (entry.sessionLabels !== undefined && entry.sessionLabels.length > 0) {', 'if (false) {'],
    ['text: entry.body,\n                  labels: entry.sessionLabels,',
      'text: entry.body,\n                  labels: [],'],
    ['entry.sessionLabels = sessionLabels;', ''],
    ['entry.sessionRecallStats = sessionStats;', ''],
    ['if (entry.sessionRecallStats !== undefined && entry.sessionRecallStats.length > 0) {',
      'if (false) {'],
    ['MobileRecallDetails({ stats: entry.sessionRecallStats })', 'MobileRecallDetails({ stats: [] })'],
    ["import { MobileRecallDetails } from './MobileRecallDetails';\n", '']
  ]) {
    const mutant = page.replace(from, to);
    assert.notEqual(mutant, page, '会话引用展示变异未生效 ' + from);
    assert.throws(() => verifySessionReferences(mutant, helpers), assert.AssertionError,
      '未检出会话引用展示回归 ' + from);
  }
  for (const [from, to] of [
    ['if (a.role === \'workflow\') {\n    return sameConversationItem(a.item, b.item);\n  }\n', ''],
    ['&& sameCompactionInfo(a.compaction, b.compaction)\n    && sameWorkflowInfo(a.workflow, b.workflow)',
      '&& sameCompactionInfo(a.compaction, b.compaction)'],
    ['|| left.childId !== right.childId || left.status !== right.status', '|| left.status !== right.status'],
    ['if (!workflowStatusValid(info.status)) {', 'if (false) {'],
    ['if (!workflowStatusValid(member.status)) {', 'if (false) {']
  ]) {
    const mutant = helpers.replace(from, to);
    assert.notEqual(mutant, helpers, '工作流模型变异未生效 ' + from);
    await assert.rejects(verifyWorkflow(page, mutant), { code: 'ERR_ASSERTION' }, '未检出工作流模型回归 ' + from);
  }
  const simulatedAgent = simulatedSubagentModeShell(page);
  const simulatedMode = "(child.mode === 'continuable' || child.mode === 'one-shot' || child.mode === 'unknown')";
  assert.ok(simulatedAgent.includes(simulatedMode), '模拟壳包含普通子智能体模式允许列表');
  verifyAgentLink(simulatedAgent, helpers);
  for (const [from, to, label] of [
    [simulatedMode, "child.mode === 'continuable'", '仅 continuable'],
    [simulatedMode, "(child.mode === 'continuable' || child.mode === 'one-shot')", '拒绝 unknown'],
    [simulatedMode, "(child.mode === 'continuable' || child.mode === 'unknown')", '拒绝 one-shot'],
    [simulatedMode, "(child.mode === 'continuable' || child.mode === 'one-shot' || child.mode === 'unknown' || child.mode === 'external')", '允许 external'],
    [simulatedMode, "child.mode !== 'external'", '放行伪造模式'],
    [simulatedMode, "child.mode.length >= 0", '放行任意模式']
  ]) {
    const mutant = simulatedAgent.replace(from, to);
    assert.notEqual(mutant, simulatedAgent, '子智能体模式变异未生效 ' + label);
    assert.throws(() => verifyAgentLink(mutant, helpers), /ERR_ASSERTION|AssertionError/,
      '未检出子智能体模式回归 ' + label);
  }
  for (const [from, to] of [
    ['if (!this.openSubagentChild(item)) {\n          this.openToolDetail(item);\n        }',
      'this.openToolDetail(item);'],
    ['if (!this.subagentMarkerAllowed(item)) {\n      return false;\n    }\n', ''],
    ['this.openChild(row, true);', 'this.openChild(row, false);'],
    ['this.hub.selectSubagent(row.parentId, row.id, row.mode);',
      "this.hub.selectSubagent(row.parentId, row.id, 'continuable');"],
    ['if (childId.length === 0 || this.attachBusy || this.sending || !this.workflowContextCurrent()) {',
      'if (childId.length === 0 || this.attachBusy || this.sending) {'],
    ['if (item.kind !== TrajectoryKind.SUBAGENT) {\n      return \'\';\n    }\n', ''],
    ['current.id === item.id && this.subagentLinkId(current) === childId', 'this.subagentLinkId(current) === childId']
  ]) {
    const mutant = simulatedAgent.replace(from, to);
    assert.notEqual(mutant, simulatedAgent, '子智能体链接变异未生效 ' + from);
    assert.throws(() => verifyAgentLink(mutant, helpers), /ERR_ASSERTION|AssertionError/,
      '未检出子智能体链接回归 ' + from);
  }
  {
    const mutant = helpers.replace('&& a.subagentChildId === b.subagentChildId', '');
    assert.notEqual(mutant, helpers, '子智能体字段比较变异未生效');
    assert.throws(() => verifyAgentLink(simulatedAgent, mutant), /ERR_ASSERTION|AssertionError/,
      '未检出子智能体字段比较回归');
  }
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
    [page, 'if (tailAtBottom && !this.detailScrolling &&', 'if (false &&'],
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
    [page, "mobile_return_unread", "mobile_return_latest"],
    [page, "this.detailAtBottom ? 'calc(100% - 128vp)' : 'calc(100% - 171vp)'", "'calc(100% - 128vp)'"],
    [page, 'this.detailHasNew = true;', 'this.detailHasNew = false;'],
    [page, 'this.sessionInput.draftAttachmentKnown = true;', 'this.sessionInput.draftAttachmentKnown = false;'],
    [page, 'this.sessionInput.draftHasAttachments = snapshot.attachments.length > 0;',
      'this.sessionInput.draftHasAttachments = true;'],
    [page, 'if (snapshot.attachments.length >= (this.sessionInput.requiredFiles || 1)) {\n        this.sessionInput.requiredFiles = 0;\n        this.sessionInput.restoredNeedsAttachments = false;\n        this.sessionMissingAttachments = false;\n      }',
      'this.sessionInput.restoredNeedsAttachments = false;'],
    [page, 'this.sessionInput.draftHost === this.composerHost && this.sessionInput.draftSession === this.composerSession',
      'true'],
  ];
  for (const [source, oldText, replacement] of mutations) {
    const mutant = source.replace(oldText, replacement);
    assert.notEqual(mutant, source, '变异未生效 ' + oldText);
    await assert.rejects(run(source === page ? mutant : page, source === models ? mutant : models),
      { code: 'ERR_ASSERTION' }, '未检出回归 ' + oldText);
  }
  for (const guard of ['if (!this.detailAtBottom && !this.detailHasNew && !this.historyTouch)',
    'if (this.detailAtBottom && this.detailHasNew)']) {
    assert.throws(() => verifyLiveTail(page.replace(guard, 'if (false)'), models), assert.AssertionError);
  }
  assert.throws(() => verifyLiveTail(page.replace("(tail?.role === 'user' || tail?.role === 'goalTrigger') && this.pendingForSelected().length === 0",
    "tail?.role === 'user'"), models), assert.AssertionError);
  assert.throws(() => verifyLiveTail(page.replace(
    'if (!this.detailOpen || !this.active || !this.appForegroundActive) {',
    'if (false) {'), models), assert.AssertionError, '未检出实时尾随退出后隔离');
  assert.throws(() => verifyLiveTail(page.replace(
    'if (!this.detailAtBottom || this.detailScrolling || this.historyTouch) {',
    'if (false) {'), models), assert.AssertionError, '未检出上滑或手势停止尾随');
  assert.throws(() => verifyLiveTail(page.replace(
    'if (!this.detailTailAtViewportEnd()) {',
    'if (false) {'), models), assert.AssertionError, '未检出视口实测裁切阻止尾随');
  assert.throws(() => verifyLiveTail(page.replace(
    'this.detailListViewport = Number(newArea.height);',
    'this.detailListViewport = 0;'), models), assert.AssertionError, '未检出视口高度测量');
  assert.throws(() => verifyLiveTail(page.replace(
    'tailAtBottom = rect.y + rect.height <= this.detailListViewport + 2;',
    'tailAtBottom = atBottom;'), models), assert.AssertionError, '未检出滚动索引视口实测');
  assert.throws(() => verifyLiveTail(page.replace(
    'this.detailAtBottom = rect.y + rect.height <= this.detailListViewport + 2;',
    'this.detailAtBottom = true;'), models), assert.AssertionError, '未检出停止滚动视口实测');
  assert.throws(() => verifyLiveTail(page.replace(
    '    if (!this.detailTailAtViewportEnd()) {\n      return;\n    }\n    this.scrollConversationToBottom(true);',
    '    if (!this.detailTailAtViewportEnd()) {\n      return;\n    }\n    this.scrollConversationToBottom();'), models),
    assert.AssertionError, '未检出流式尾随强制跳底');
  assert.throws(() => verifyLiveAssistant(liveAssistant.replace(
    '  aboutToDisappear(): void {\n    this.stopWatch(true);',
    '  aboutToDisappear(): void {\n    // noop')), assert.AssertionError, '未检出退出退订');
  assert.throws(() => verifyLiveAssistant(liveAssistant.replace(
    '  aboutToDisappear(): void {\n    this.stopWatch(true);\n  }',
    '  aboutToDisappear(): void {\n    this.stopWatch(false);\n  }')), assert.AssertionError, '未检出退场清理流式状态');
  assert.throws(() => verifyLiveAssistant(liveAssistant.replace(
    'if (this.pendingAttempt.length === 0 || (this.pendingBody.length === 0 && this.pendingReasoning.length === 0)) {',
    'if (false) {')), assert.AssertionError, '未检出无 pending 回放清掉旧正文');
  assert.throws(() => verifyLiveAssistant(liveAssistant.replace(
    '      this.pendingAttempt = view.attemptId;\n      this.baselineDurableBody = this.durableBody;',
    "      this.pendingAttempt = view.attemptId;\n      this.baselineDurableBody = '';")), assert.AssertionError, '未检出 repeated identical reply 不吞流式内容');
  assert.throws(() => verifyLiveAssistant(liveAssistant.replace(
    '      if (this.officialCoversLive(false)) {\n        this.clearLiveNow();\n        return;\n      }',
    '      if (false) {\n        this.clearLiveNow();\n        return;\n      }')), assert.AssertionError, '未检出可确认官方回包立即卸下');
  assert.throws(() => verifyLiveAssistant(liveAssistant.replace(
    'if (token !== this.watchToken || !this.visible || this.boundSession !== this.sessionId) {',
    'if (false) {')), assert.AssertionError, '未检出退出后旧订阅隔离');
  assert.throws(() => verifyLiveAssistant(liveAssistant.replace(
    '    if (clearState) {\n      this.resetLiveState();\n    }',
    '    if (false) {\n      this.resetLiveState();\n    }')), assert.AssertionError, '未检出隐藏后清空流式状态');
  assert.throws(() => verifyLiveAssistant(liveAssistant.replace(
    '    if (this.visible && this.officialCoversLive()) {\n      this.clearLiveNow();\n    }',
    '    if (false) {\n      this.clearLiveNow();\n    }')), assert.AssertionError, '未检出正式行覆盖后让位');
  assert.throws(() => verifyLiveAssistant(liveAssistant.replace(
    '      this.scheduleGraceClear();\n      return;',
    '      return;')), assert.AssertionError, '未检出宽限清理');
  assert.throws(() => verifyLiveAssistant(liveAssistant.replace(
    '    this.stopWatch(true);\n    this.startWatch();',
    '    this.startWatch();')), assert.AssertionError, '未检出切换会话重置订阅');
  assert.throws(() => verifyLiveAssistant(liveAssistant.replace(
    '    if (grew) {\n      this.onGrow();\n    }',
    '    if (false) {\n      this.onGrow();\n    }')), assert.AssertionError, '未检出流式增长回调');
  assert.throws(() => verifyLiveAssistant(liveAssistant.replace(
    '  private onLiveView(view: LiveAssistantView | undefined): void {\n    if (!this.visible) {',
    '  private onLiveView(view: LiveAssistantView | undefined): void {\n    if (false) {')), assert.AssertionError, '未检出隐藏状态回调拦截');
  for (const [from, to, label] of [
    ["const next: string = draft.text.length === 0 ? text : draft.text + '\\n' + text;",
      'const next: string = text;', '覆盖已有草稿'],
    ["return row.questionAborted === true ? 'aborted' : 'settled';",
      "return 'aborted';", '放宽撤回终态筛选'],
    ['if (!this.appendWithdrawnAnswers(record, text)) {',
      'if (!this.appendWithdrawnAnswers(record, text) || true) {', '恢复后不释放草稿']
  ]) {
    const mutant = page.replace(from, to);
    assert.notEqual(mutant, page, '撤回恢复变异未生效 ' + label);
    await assert.rejects(() => verifyWithdrawnAnswers(mutant), assert.AssertionError, '未检出撤回恢复回归 ' + label);
  }
}
console.log('通过手机会话检查，200 条 × 1024 字符，首屏行键逐字扫描 0 次，运行态切换 10 次，列表重载 0 次；覆盖隐藏首页不重排、栈底对齐键盘变化不滚第二次、手势阅读历史保留与显式跳底。');
