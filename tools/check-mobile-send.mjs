#!/usr/bin/env node
/** Offline replay of the phone composer and SessionHub. No HTTP, device or user files. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';
import { SessionActivity, getRecord } from './lib/mobile-session-activity.mjs';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const mobile = read('phone/src/main/ets/mobile/MobileShell.ets');
const referenceEditor = read('phone/src/main/ets/mobile/MobileReferenceEditor.ets');
const hub = read('appstate/src/main/ets/store/SessionHub.ets');
const helpers = read('phone/src/main/ets/mobile/MobileHelpers.ets');
const quotedMessage = read('phone/src/main/ets/mobile/MobileQuotedMessage.ets');
const wire = read('appstate/src/main/ets/model/Wire.ets');
class MenuItemId {
  constructor(key) { this.key = key; }
  static of(key) { return new MenuItemId(key); }
  equals(item) { return !!item && item.key === this.key; }
}
MenuItemId.COPY = MenuItemId.of('copy');
const addMenuStrings = JSON.parse(read('phone/src/main/resources/base/element/mobile_add_menu.json')).string;
const stringResource = name => {
  const value = addMenuStrings.find(item => item.name === name)?.value;
  assert.ok(value, 'missing string resource ' + name);
  return value;
};
const goalPrefix = stringResource('mobile_goal_prefix');
const suggestionQuery = read('phone/src/main/ets/mobile/MobileSuggestionQuery.ets').replace(/^export /gm, '');
const method = (source, name) => {
  const m = source.match(new RegExp('^  (?:private )?(?:async )?' + name + '\\([\\s\\S]*?^  \\}', 'm'));
  assert.ok(m, 'missing method ' + name);
  return m[0];
};

function compile(shellSource, hubSource, editorSource = referenceEditor) {
  const text = shellSource.match(/^class MobileTextDraft [\s\S]*?^\}/m)?.[0];
  const home = shellSource.match(/^class MobileHomeDraft [\s\S]*?^\}/m)?.[0];
  const actionError = helpers.match(/^export (function actionError\([\s\S]*?^\})/m)?.[1];
  const quoteCheck = quotedMessage.match(/^export (function hasMessageQuote\([\s\S]*?^\})/m)?.[1];
  assert.ok(text && home && actionError && quoteCheck, 'missing draft classes, actionError or hasMessageQuote');
  const shellMethodNames = ['bindComposerHost', 'resetHostDefaults', 'restoreMobileDefaultsCache', 'persistMobileDefaultsCache', 'homeModelLabel', 'selectComposer', 'syncEditor', 'scheduleConversationEditorMeasure', 'scheduleConversationEditorCaret',
    'measureConversationEditorHeight', 'onConversationEditorAppear', 'composerSelectionSink', 'applyComposerSelection',
    'conversationEditorVisibleLines', 'conversationEditorMaxExtraHeight', 'conversationEditorExtraHeight', 'conversationEditorHeight',
    'expandedComposer', 'imeLayoutOpen', 'editorText', 'editSessionInput', 'acknowledgeSessionInput',
    'editSessionFromEditor', 'composerEditSink', 'editorForRaw', 'composerRawText', 'composerDisplayCaret', 'displayRangeEditable',
    'pickHomeAgentPreset', 'clearHomeAgentPreset', 'agentPresetSheetSelected', 'openHomeAgentPresetSheet',
    'currentCommandTarget', 'localCommand', 'localCommandItems', 'openLocalCommand', 'sessionFeedbackCurrent', 'sendSessionFeedback',
    'openCommandsSheet', 'chooseCommand', 'commandToken', 'findCommandForText',
    'conversationSuggestionLift', 'composerCaretForEditor', 'composerCurrentCaret', 'onComposerSelection',
    'availableSkills', 'suggestionTargetAvailable', 'suggestionIdentityAt', 'invalidateSuggestionTimer', 'clearSuggestions',
    'onSuggestionClose', 'showSuggestionItems', 'slashSuggestionItems', 'referenceSuggestionItems',
    'suggestionContextCurrent', 'slashSuggestionContextCurrent', 'requestSlashSuggestions',
    'browseReference', 'requestReferenceSuggestions', 'refreshSuggestionsOnDraft',
    'findSuggestionCommand', 'pickSuggestion', 'isAvailableSkillToken',
    'safeWorkspaceDocument', 'documentPrompt', 'userSelectionMenu', 'userMessageActions', 'sendDraft', 'showSendFailure', 'homeCanSend',
    'stillSendingHome', 'quickSend', 'submitHome', 'submitHomeGoal', 'clearHomeGoal', 'goalDraftScopeFor', 'forgetGoalDraftsInScope', 'forgetGoalDraft', 'releaseHistoryImage', 'dismissHistoryImage'];
  const shellMap = new Map();
  const fixtureSkip = new Set(['flushSnapshotNow', 'beginDetailOpen', 'closeSheet', 'showSheet', 'openModelSheet',
    'openSessionExport', 'openPermissionSheet', 'prepareWorkspaceForNewSession', 'scrollConversationToBottomNow',
    'addAttachment', 'getUIContext', 'notice', 'showToast']);
  const includeShell = (name, explicit) => {
    if (shellMap.has(name)) return;
    const source = method(shellSource, name);
    shellMap.set(name, source);
    for (const match of source.matchAll(/this\.([A-Za-z_$][\w$]*)\s*\(/g)) {
      const called = match[1];
      if (shellMap.has(called) || fixtureSkip.has(called)) continue;
      try { includeShell(called, false); } catch (err) { /* fixture or field callback */ }
    }
  };
  for (const name of shellMethodNames) includeShell(name, true);
  const shellMethods = Array.from(shellMap.values());
  const hubMethods = ['bindMobileHost', 'createSession', 'refreshSessions', 'attachLocalFile',
    'refreshCommands', 'executeCommand', 'refreshGoal', 'createGoal', 'writeGoal', 'consumeSubmittedFiles', 'newPromptId',
    'sendPrompt', 'archiveBlocksSend', 'promptWasQueuedOffline', 'sendPreparedPrompt', 'sendPromptNow', 'sendSubagentPrompt',
    'captureRunStart', 'flushOutbox']
    .map(n => method(hubSource, n));
  const commandWire = ['projectCommands', 'readString', 'commandsExecutePayload'].map(name =>
    wire.match(new RegExp('function ' + name + '\\([\\s\\S]*?^\\}', 'm'))[0]);
  const documentPath = hubSource.match(/^function workspaceDocumentPath\([\s\S]*?^\}/m)?.[0];
  assert.ok(documentPath, 'missing workspaceDocumentPath');
  const suggestionConsts = [...shellSource.matchAll(/^const MOBILE_SUGGESTION_[A-Z_]+: (?:number|string) = .+;$/gm)].map(m => m[0]);
  const composerConsts = [...shellSource.matchAll(/^const COMPOSER_EDITOR_[A-Z_]+: (?:number|string) = .+;$/gm)].map(m => m[0]);
  assert.equal(composerConsts.length, 5, 'missing composer editor constants');
  const referenceEditorSource = editorSource.replace(/^export /gm, '');
  const masking = read('phone/src/main/ets/mobile/MobileSecretDisplay.ets').replaceAll('export ', '');
  const source = [masking, quoteCheck, suggestionConsts.join('\n'), composerConsts.join('\n'), referenceEditorSource, suggestionQuery, text, home, actionError, ...commandWire, documentPath,
    'class Shell {', ...shellMethods, '}', 'class Hub {', ...hubMethods, '}', '({ Shell, Hub, MobileTextDraft, MobileHomeDraft })'].join('\n');
  let sequence = 0;
  return runInNewContext(stripTypeScriptTypes(source), {
    copyMobileText:(ctx,text)=>ctx.recordCopy(text),
    util:{Base64Helper:class { async encodeToString(data){return Buffer.from(data).toString('base64');} }},
    setTimeout, clearTimeout, COMPOSER_INPUT_ID_CONVERSATION: 'conversation', TextMenuItemId: MenuItemId,
    ConversationFrame: class { constructor(callback) { this.callback = callback; } }, Light: { TEXT: '#fff' }, SessionActivity, getRecord, TAB_HOME: 'home', HubPhase: { LIVE: 'live' }, PromptMode: { QUEUE: 'queue', STEER: 'steer' },
    TrajectoryKind: { MESSAGE: 'message' }, Speaker: { SYSTEM: 'system', USER: 'user' },
    SESSION_CREATE_ENDPOINT: 'create', SESSION_LIST_ENDPOINT: 'list', SESSION_PROMPT_ENDPOINT: 'prompt',
    SUBAGENT_PROMPT_ENDPOINT: 'subagentPrompt',
    subagentPromptPayload: (key, child, mode, text) => ({ key, child, mode, text }),
    subagentPromptAccepted: value => typeof value?.messageId === 'string' && value.messageId.trim().length > 0,
    GOALS_GET_ENDPOINT: 'getGoal', GOALS_CREATE_ENDPOINT: 'goal', goalTextFromReply: x => x?.objective,
    commandsListEndpoint: () => 'catalog', commandsListPayload: agentId => ({ agentId }),
    commandsExecuteEndpoint: () => 'command', COMMANDS_EXECUTE_ENDPOINT: 'command',
    getField: (obj, key) => obj?.[key], getArray: (obj, key) => obj?.[key],
    notice: code => ({ code, params: {} }), noticeWith: (code, key, value) => ({ code, params: { [key]: value } }),
    getContext: () => ({ resourceManager: { getStringSync: (_, i, name) =>
      name === undefined ? 'attachment only ' + i : String(name).startsWith('"./') ? 'doc ' + i + ' ' + name : 'copy ' + i + ' ./' + name } }),
    cachedPermissionOptionsForDisk: options => options ?? [],
    localized: (_, id) => id === 'app.string.mobile_goal_prefix' ? goalPrefix : id, $r: id => id,
    argsFor: (_, args) => args, getString: (obj, key) => obj?.[key], getNumber: (obj, key) => obj?.[key],
    mintRequestId: () => 'r' + ++sequence,
    projectSessionList: x => x, projectFileUpload: x => x, projectSessionPrompt: x => x,
    fileUploadEndpoint: () => 'upload', fileUploadPayload: (sid, _, name) => ({ sid, name }),
    textPart: text => text, filePart: receipt => receipt,
    promptPayload: (key, sid, mode, parts) => ({ key, sid, mode, parts: Array.from(parts) }),
    friendlyFailure: code => code
  });
}

const failure = { ok: false, error: { code: 'simulated', message: '' } };
const file = name => ({ name, bytes: 1, mediaType: 'text/plain', base64: 'YQ==' });

function fixture(classes) {
  const frames = [];
  const controller = {
    lines: 1,
    caretCalls: [],
    getTextContentLineCount() { return this.lines; },
    caretPosition(value) { this.caretCalls.push(value); }
  };
  const api = new classes.Hub(), ui = new classes.Shell();
  const log = [], hooks = new Map();
  const events = name => log.filter(x => x.name === name).map(x => x.args);
  function perform(name, args, reply) {
    log.push({ name, args });
    const hook = hooks.get(name);
    return hook ? hook(reply) : reply;
  }
  function pause(name) {
    const { promise, resolve } = Promise.withResolvers();
    hooks.set(name, reply => {
      hooks.delete(name);
      return promise.then(value => value ?? reply);
    });
    return resolve;
  }
  function rpc(name, args) {
    let value;
    switch (name) {
      case 'create': {
        const preset = args?.agentPreset;
        value = { sessionId: 'new-' + (events(name).length + 1),
          ...(typeof preset === 'string' && preset.length > 0 ? { agentPreset: preset } : {}) };
        break;
      }
      case 'list': value = { items: [{ id: 'new-1' }] }; break;
      case 'upload': value = { file: file(args.name), receiptId: 'file-' + (events(name).length + 1) }; break;
      case 'catalog': value = [
        { name: 'command', description: args.agentId, input: { hint: '[value]', attachments: true } },
        { name: '/plan', definitionId: '@deepseek-ai/dsh-plan-mode', input: { hint: '[off|message]', attachments: true } },
        { name: 'compact', input: { hint: '[summary]' } },
        { name: 'status' }
      ]; break;
      case 'command': value = { commandId: 'cmd', result: { kind: 'success' } }; break;
      case 'getGoal': value = { id: 'g', revision: 1, phase: 'active', objective: 'goal of ' + args.agentId }; break;
      case 'goal': value = { ref: { id: 'g', revision: 1 } }; break;
      case 'prompt': value = { accepted: true }; break;
      case 'subagentPrompt': value = { messageId: 'msg-' + (events(name).length + 1) }; break;
      default: throw new Error('unexpected endpoint ' + name);
    }
    return perform(name, args, { ok: true, value });
  }
  function select(id) {
    if (id !== api.selectedSessionId) {
      api.activity = new SessionActivity();
      api.attachmentList = [];
      api.running = false;
      api.turnSettling = false;
      api.followLastSeq = -1;
      api.followEpoch = (api.followEpoch ?? 0) + 1;
      api.runGeneration = (api.runGeneration ?? 0) + 1;
      api.stopRunWatch();
    }
    api.selectedSessionId = ui.snap.selectedSessionId = id;
    ui.selectComposer(id);
  }
  function changeHost(id) {
    ui.connectGeneration++;
    ui.activeHostId = id;
    ui.bindComposerHost();
    api.bindMobileHost(id);
    select('');
  }
  Object.assign(api, {
    setDefaultWorkspace(path) { this.defaultWorkspace = path; },
    activity: new SessionActivity(),
    mobileHostId: '', hostRevision: 0, selectedSessionId: '', workspaceId: '', defaultWorkspace: '',
    unaryReady: true, controlReady: true, lastError: '', outboxList: [], attachmentList: [], parkedOutboxes: new Map(),
    followEpoch: 0, followLastSeq: -1, connectionEpoch: 0, runGeneration: 0, turnSettling: false,
    runAnchor: '', runBaselineId: '', runWatchTicks: 0, runWatchTimer: -1, runWatchStarts: 0, runWatchStops: 0,
    trajectoryList: [], conn: { call: rpc }, selectSession: select, snapshot: () => ({ ...api, attachments: api.attachmentList }),
    stopRunWatch() { if (this.runWatchTimer !== -1) { this.runWatchTimer = -1; this.runWatchStops++; } },
    startRunWatch() { if (this.runWatchTimer === -1) { this.runWatchTimer = 1; this.runWatchStarts++; } },
    scheduleSessionRefresh() {}, notify() {}, record() {},
    mobileReferences: async query => { perform('references', query); return []; },
    refreshAgentPresets: async () => { perform('refreshPresets', []); },
    mobileSkillRows: [],
    mobileSkills: async () => perform('skills', [], api.mobileSkillRows),
    selectSessionModel: () => perform('model', api.selectedSessionId, { code: 'model.selected' }),
    setSessionPermission: preset => perform('permission', preset, { code: 'permission.session.set' }),
    commandsFor: '', commands: [], goalNote: '', attachmentRevision: 0,
    presetHost: 0, presetRows: [
      { id: 'standard', name: '', description: '', isDefault: true, broken: false },
      { id: 'ptc', name: '', description: '', isDefault: false, broken: false },
      { id: 'chat', name: '', description: '', isDefault: false, broken: false }
    ]
  });
  Object.assign(ui, {
    hub: api, active: true, tab: 'home', sending: false, snap: { phase: 'live', attachments: [] }, connectGeneration: 1,
    activeHostId: '', composerHost: '', composerKey: '', notice: '', newPermissionPreset: '',
    agentPresetDraft: undefined, agentPresetHost: '', agentPresetGeneration: -1,
    expandedReasons: [], expandedTools: [], sessionDrafts: new Map(), homeDrafts: new Map(), selectedWorkspacePath: 'workspace',
    cancelComposerFocusRestore() {}, dictation: undefined, dictationTargetHome: false, dictationPermissionBusy: false,
    dictationPermissionHome: false, dictationActive() { return false; }, cancelDictation() { this.dictationTargetHome = false; },
    goalDraftScope: '', goalDraftCache: new Map(), goalDraftOrder: [],
    editorRevision: 0, sessionHasText: false, sessionInput: new classes.MobileTextDraft(), homeInput: new classes.MobileHomeDraft(),
    composerEditorCacheRaw: '', composerEditorCache: undefined, composerSelectionStart: -1, composerSelectionEnd: -1,
    keyboardOpen: false, imeUnderlayHeight: 0, detailComposerHeight: 0, conversationEditorExtra: 0,
    conversationEditorMeasurePending: false, conversationEditorController: controller,
    suggestionBridge: { shown: [], show(items) { this.shown = items; }, hide() { this.shown = []; } },
    suggestionTicket: 0, suggestionTimer: -1, suggestionTrigger: '', suggestionStart: -1, suggestionEnd: -1,
    suggestionQuery: '', suggestionRaw: '', suggestionOwnerKey: '', suggestionOwnerHost: '', suggestionOwnerGeneration: -1,
    suggestionDraft: undefined, suggestionDraftVersion: -1, suggestionSignature: '', suggestionDismissed: '',
    suggestionItems: [], suggestionItemSignature: '', composerCaret: -1,
    currentModelProvider: 'provider', currentModelId: 'model', currentModelEffort: '',
    feedbackTicket: 0, busySendSteers: () => false, chosenCommands: new WeakMap(), detailOpen: false,
    conversationComposerFocused: true, sheetCloses: 0,
    historyImageTicket: 0, historyImageFile: undefined, historyImageOwner: '', historyImageGeneration: -1,
    historyImageUri: '', historyImageLoading: false, historyImageFailed: false,
    sheet: '', showSheet(name) { this.sheet = name; }, closeSheet() { this.sheet = ''; this.sheetCloses++; this.releaseHistoryImage(); },
    openModelSheet(target) { this.sheet = 'model'; perform('modelSheet', target); },
    openSessionExport(zip, typed) { this.sheet = 'export'; this.exportTyped = typed; this.exportZip = zip; },
    openPermissionSheet(target) { this.sheet = 'permission'; perform('permissionSheet', target); },
    async addAttachment() {
      if (!this.attachBusy && !this.sending && !this.connectBusy) { perform('filePicker', this.composerSession); }
    },
    prepareWorkspaceForNewSession: () => true, flushSnapshotNow() {}, scrollConversationToBottomNow() {},
    beginDetailOpen: () => perform('open', api.selectedSessionId),
    getUIContext: () => ({ postFrameCallback: frame => frames.push(frame), getPromptAction: () => ({ showToast: ({ message }) => perform('toast', message) }),
      getFocusController: () => ({ requestFocus: () => {} }) })
  });
  select('A');
  return { ui, api, events, pause, hooks, select, changeHost, log, frames, controller };
}
const runFrames = frames => {
  const pending = frames.splice(0);
  for (const frame of pending) frame.callback();
  return pending.length;
};

async function verify(shellSource, hubSource) {
  assert.match(method(shellSource, 'startOrRefresh'), /hub\.bindMobileHost\(hostId\)/);
  assert.match(method(shellSource, 'applySnapshot'), /this\.selectComposer\(snapshot\.selectedSessionId\)/);
  assert.match(method(shellSource, 'onActiveHostStorageChanged'), /this\.bindComposerHost\(\)/);
  const submitHomeSource = method(shellSource, 'submitHome');
  assert.equal(goalPrefix, '目标：', 'goal prefix resource must keep the original Chinese label');
  assert.ok(!/%[sd]/.test(goalPrefix), 'goal prefix must not rely on placeholder formatting');
  assert.ok(!submitHomeSource.includes('目标：'), 'goal prefix must come from a string resource');
  assert.match(submitHomeSource, /localized\(getContext\(this\), \$r\('app\.string\.mobile_goal_prefix'\)\)/,
    'goal prefix must resolve the Chinese string resource');
  const classes = compile(shellSource, hubSource);
  const make = () => fixture(classes);
  {
    const { ui, changeHost, log, api } = make();
    const wait = Promise.withResolvers();
    const writes = [];
    ui.prefsReady = Promise.resolve();
    ui.prefs = { loadMobileDefaultsCache: () => wait.promise,
      saveMobileDefaultsCache: async (cache, host) => { writes.push([host,cache.modelId]); } };
    Object.assign(ui, { defaultsEpoch: 0, currentModelName:'Local', cachedModelId:'local', currentModelId:'local',
      newModelId:'local', lastGoodModelId:'local', desiredKey:'local', optimisticDefaultActive:true,
      selectedWorkspacePath:'local-path', cachedPermissionPreset:'local-only' });
    ui.homeInput.text = 'kept local';
    api.defaultWorkspace = 'local-path';
    ui.persistMobileDefaultsCache();
    const late = ui.restoreMobileDefaultsCache();
    changeHost('remote');
    wait.resolve({modelId:'stale',workspacePath:'old'});
    await late;
    assert.deepEqual(writes,[['','local']]);
    for (const key of ['currentModelName','currentModelId','currentModelProvider','newModelId','cachedModelId',
      'lastGoodModelId','desiredKey','selectedWorkspacePath','cachedPermissionPreset']) assert.equal(ui[key],'',key);
    assert.equal(ui.optimisticDefaultActive,false);
    assert.equal(api.defaultWorkspace,'');
    assert.equal(ui.homeInput.text,'');
    assert.equal(ui.mobileCacheHydrated,false);
    Object.assign(ui.snap, {mobileDefaultsHost:'remote',modelCatalogState:'ready',models:[],defaultSelection:{modelId:'unavailable',provider:'remote'}});
    assert.equal(ui.homeModelLabel(),'app.string.mobile_catalog_empty');
    ui.homeInput.text='remote only';
    const before = log.length;
    await ui.submitHome(ui.homeInput,ui.connectGeneration);
    assert.equal(log.length,before);
    assert.equal(ui.notice,'app.string.mobile_no_host_model');
    assert.equal(ui.homeInput.text,'remote only');
    changeHost('');
    assert.equal(ui.homeInput.text,'kept local');
    changeHost('remote');
    assert.equal(ui.homeInput.text,'remote only');
  }
  const dir = path => ({kind:'directory',label:path,insert:'@'+(/\s/.test(path)?'"':'')+path+'/',detail:'工作区文件'});
  const fileHit = path => ({kind:'file',label:path,insert:'@"'+path+'"',detail:'工作区文件'});
  const browseFixture = async () => {
    const f = make();
    const {ui,api}=f;
    ui.detailOpen = true;
    const queries=[];
    api.mobileReferences=async q=>{
      queries.push(q);
      if(q==='Bir')return [dir('Birch')];
      if(!q)return [dir('Birch'),dir('Other'),fileHit('Birch/not-root.md')];
      if(q==='Birch/')return [dir('Birch/Notes Folder'), dir('Birch/Empty'),
        fileHit('Birch/Notes Folder/map.md'),fileHit('Other/secret.md'),{kind:'session',label:'Birch/misleading',insert:'@other'}];
      if(q==='Birch/Notes Folder/')return [fileHit('Birch/Notes Folder/map.md')];
      return [];
    };
    ui.editSessionInput('read @Bir');
    assert.equal(ui.suggestionTrigger,'@');
    clearTimeout(ui.suggestionTimer);
    ui.suggestionTimer=-1;
    await ui.requestReferenceSuggestions(ui.suggestionTicket,'Bir',ui.sessionInput,ui.sessionInput.version,
      ui.suggestionStart,ui.suggestionEnd,ui.composerKey,ui.composerHost,ui.connectGeneration);
    return {...f,queries};
  };
  {
    const {ui,queries,events}=await browseFixture();
    const draft=ui.sessionInput;
    const first=ui.suggestionItems[0];
    assert.equal(first.kind,'directory');
    await ui.browseReference(first,'');
    assert.deepEqual(Array.from(ui.suggestionItems,x=>x.title),['Birch','Notes Folder','Empty']);
    assert.equal(ui.suggestionItems[0].kind,'parent');
    assert.equal(ui.sessionInput.text,'read @Bir');
    const prev=ui.suggestionItems[1];
    await ui.browseReference(ui.suggestionItems[2],'');
    assert.equal(ui.suggestionItems[0].detail,'empty');
    ui.pickSuggestion(prev);
    assert.equal(draft.text,'read @Bir','上一级的旧行不能写入');
    await ui.browseReference(ui.suggestionItems[0],'Other');
    assert.equal(queries.length,3);
    await ui.browseReference(ui.suggestionItems[0],'Birch');
    await ui.browseReference(ui.suggestionItems[1],'');
    assert.equal(ui.suggestionItems[1].title,'map.md');
    ui.pickSuggestion(ui.suggestionItems[1]);
    assert.equal(draft.text,'read @"Birch/Notes Folder/map.md" ');
    assert.equal(draft.caret,draft.text.length);
    assert.equal(events('prompt').length,0);
    assert.equal(ui.suggestionBridge.shown.length,0);
  }
  {
    const {ui}=await browseFixture();
    await ui.browseReference(ui.suggestionItems[0],'');
    ui.pickSuggestion(ui.suggestionItems[1]);
    assert.equal(ui.sessionInput.text,'read @"Birch/Notes Folder/" ','引用目录要闭合引号');
  }
  for (const boundary of ['edit','host','session','close','focus','generation','back']) {
    const {ui,api,select,changeHost}=await browseFixture();
    const reply=Promise.withResolvers();
    const normal=api.mobileReferences;
    api.mobileReferences=q=>q==='Birch/'?reply.promise:normal(q);
    const pending=ui.browseReference(ui.suggestionItems[0],'');
    assert.equal(ui.suggestionItems[0].detail,'loading');
    if(boundary==='edit')ui.editSessionInput('replacement');
    if(boundary==='host'){changeHost('remote');select('A');}
    if(boundary==='session')select('B');
    if(boundary==='close')ui.onSuggestionClose();
    if(boundary==='focus')ui.conversationComposerFocused=false;
    if(boundary==='generation')ui.connectGeneration++;
    if(boundary==='back')await ui.browseReference(ui.suggestionItems[0],'');
    reply.resolve([fileHit('Birch/late.md')]);
    await pending;
    assert.ok(!ui.suggestionItems.some(x=>x.title==='late.md'),boundary);
    if(boundary==='back'){
      assert.deepEqual(Array.from(ui.suggestionItems,x=>x.title),['','Birch','Other']);
      await ui.browseReference(ui.suggestionItems[0],'');
      assert.equal(ui.suggestionItems[0].kind,'directory');
      assert.equal(ui.sessionInput.text,'read @Bir');
    }
  }

  for (const scenario of ['sent','failed','gesture','session','editing','scroll','bottom','closed','reconnect']) {
    const { ui, api, select } = make();
    let landed = 0;
    ui.detailOpen = scenario !== 'closed';
    ui.detailAtBottom = scenario === 'bottom';
    ui.historyMotion = 1;
    ui.scrollConversationToBottomNow = () => { landed++; };
    ui.sessionInput.edit('Reply from history');
    api.sendPrompt = async () => {
      if (scenario === 'gesture') ui.historyMotion++;
      if (scenario === 'scroll') ui.detailScrolling = true;
      if (scenario === 'session') select('B');
      if (scenario === 'reconnect') ui.connectGeneration++;
      if (scenario === 'editing') ui.sessionInput.edit('new draft');
      return scenario !== 'failed';
    };
    await ui.sendDraft();
    assert.equal(landed, scenario === 'sent' ? 1 : 0, 'own-input landing: ' + scenario);
  }

  {
    const { ui } = make();
    const image = file('photo.png');
    const fill = (ticket) => Object.assign(ui, {
      historyImageTicket: ticket, historyImageFile: image, historyImageOwner: 'host:A',
      historyImageGeneration: 3, historyImageUri: 'data:image/png;base64,YQ==', historyImageLoading: true, historyImageFailed: true
    });
    const cleared = (ticket, label) => {
      assert.equal(ui.historyImageTicket, ticket, label + ' ticket');
      assert.equal(ui.historyImageFile, undefined, label + ' file');
      assert.equal(ui.historyImageOwner, '', label + ' owner');
      assert.equal(ui.historyImageGeneration, -1, label + ' generation');
      assert.equal(ui.historyImageUri, '', label + ' uri');
      assert.equal(ui.historyImageLoading, false, label + ' loading');
      assert.equal(ui.historyImageFailed, false, label + ' failed');
    };
    ui.sheet = 'settings';
    fill(7);
    ui.dismissHistoryImage();
    assert.equal(ui.sheet, 'settings', 'closing a history image must not close another sheet');
    assert.equal(ui.sheetCloses, 0);
    cleared(8, 'dismiss keeps other sheet');
    ui.sheet = 'historyImage';
    fill(9);
    ui.dismissHistoryImage();
    assert.equal(ui.sheet, '', 'dismissing a visible history image closes its own sheet');
    assert.equal(ui.sheetCloses, 1);
    cleared(10, 'dismiss closes history sheet');

    ui.sheet = 'settings';
    fill(11);
    ui.activeHostId = 'remote';
    ui.bindComposerHost();
    assert.equal(ui.sheet, 'settings', 'switching host must not close an unrelated sheet');
    assert.equal(ui.sheetCloses, 1);
    cleared(12, 'host switch keeps other sheet');
    ui.sheet = 'historyImage';
    fill(13);
    ui.activeHostId = 'third';
    ui.bindComposerHost();
    assert.equal(ui.sheet, '', 'switching host must dismiss the old host history image');
    assert.equal(ui.sheetCloses, 2);
    cleared(14, 'host switch closes history sheet');
  }

  assert.match(shellSource, /CommandSheetContent\(\)\s*\{\s*Scroll\(\)\s*\{\s*Column\(.*\)\s*\{\s*ForEach\(this\.localCommandItems\(\),/);
  {
    const {ui,api,events}=make();
    ui.detailOpen=true;
    ui.snap.commandsFor='A';
    ui.snap.commands=[{name:'/hostcmd',args:'[arg]',acceptsInput:true}];
    api.mobileSkillRows=[{name:'orchard',description:'tree',whenToUse:'',provider:'p'}];
    ui.editSessionInput('正文：/');
    await nextTurn();
    const list=ui.suggestionBridge.shown;
    assert.ok(!list.some(x=>x.title==='/hostcmd'));
    assert.ok(list.some(x=>x.title==='/orchard'));
    const model=list.find(x=>x.title==='/model');
    assert.ok(model);
    ui.pickSuggestion(model);
    assert.equal(ui.sessionInput.text,'正文：');
    assert.equal(events('modelSheet').length,1);
    assert.equal(events('prompt').length+events('command').length,0);
    ui.sheet='';
    ui.editSessionInput('正文 /orc');
    await nextTurn();
    ui.pickSuggestion(ui.suggestionBridge.shown.find(x=>x.title==='/orchard'));
    assert.equal(ui.sessionInput.text,'正文 /orchard ');
    ui.editSessionInput('/hostcmd /m');
    await nextTurn();
    assert.equal(ui.suggestionBridge.shown.length,0);
  }
  {
    const {ui,events}=make();
    ui.detailOpen=true;
    ui.editSessionInput('https://example.org/path?/model');
    assert.equal(events('skills').length,0);
    ui.sessionInput.edit('正文 /per 后文');
    ui.sessionInput.caret=7;
    ui.refreshSuggestionsOnDraft();
    await nextTurn();
    const permission=ui.suggestionBridge.shown.find(x=>x.title==='/permission');
    assert.ok(permission);
    ui.pickSuggestion(permission);
    assert.equal(ui.sessionInput.text,'正文  后文');
    assert.equal(ui.sessionInput.caret,3);
    assert.equal(events('permissionSheet').length,1);
    assert.equal(events('prompt').length+events('command').length,0);
  }
  {
    const { ui, api, events } = make();
    ui.detailOpen = true;
    const compact = { name: '/compact', definitionId: '@deepseek-ai/dsh-command-compact',
      args: '', acceptsInput: false, acceptsAttachments: false };
    const parameter = { name: '/command', definitionId: '@deepseek-ai/dsh-command-other',
      args: '[value]', acceptsInput: true, acceptsAttachments: true };
    api.commandsFor = 'A';
    api.commands = [compact, parameter];
    ui.snap.commandsFor = 'A';
    ui.snap.commands = api.commands;
    const receipt = { receiptId: 'keep-inline' };
    api.attachmentList = [receipt];
    ui.sessionInput.edit('正文 /c 后文');
    ui.sessionInput.caret = 5;
    ui.refreshSuggestionsOnDraft();
    await nextTurn();
    const shown = Array.from(ui.suggestionBridge.shown);
    const candidate = shown.find(x => x.kind === 'command' && x.title === '/compact');
    assert.ok(candidate, '正文中的无参主机命令必须出现在行内候选');
    assert.ok(!shown.some(x => x.title === '/command'), '正文中的参数主机命令不显示');
    assert.equal(events('command').length + events('prompt').length, 0, '行内候选只展示，显式点选前不得执行');
    assert.equal(ui.sessionInput.text, '正文 /c 后文');
    ui.pickSuggestion(candidate);
    await nextTurn();
    await nextTurn();
    ui.pickSuggestion(candidate);
    await nextTurn();
    assert.equal(ui.sessionInput.text, '正文  后文');
    assert.equal(ui.sessionInput.caret, 3);
    assert.equal(events('prompt').length, 0, '点选行内命令不得把正文发给模型');
    assert.equal(events('command').length, 1, '显式点选只执行一次无参主机命令');
    assert.equal(events('command')[0].agentId, 'A');
    assert.equal(events('command')[0].line, '/compact', '只执行命令本身，正文前后不作为参数');
    assert.equal(events('command')[0].submittedAttachments.length, 0, '附件不作为命令参数提交');
    assert.equal(api.attachmentList[0], receipt, '点选行内命令必须保留附件');
    assert.ok(ui.sessionInput.text.includes('正文') && ui.sessionInput.text.includes('后文'),
      '点选行内命令必须保留正文前后');
    assert.ok(!ui.sessionInput.text.includes('/c') && !ui.sessionInput.text.includes('/compact'),
      '只消费被点选的候选片段');
  }
  for (const boundary of ['edit', 'session', 'return', 'host', 'generation', 'catalog', 'definition', 'parameter']) {
    const { ui, api, events, select, changeHost } = make();
    ui.detailOpen = true;
    const compact = { name: '/compact', definitionId: '@deepseek-ai/dsh-command-compact',
      args: '', acceptsInput: false, acceptsAttachments: false };
    api.commandsFor = 'A';
    api.commands = [compact];
    ui.snap.commandsFor = 'A';
    ui.snap.commands = api.commands;
    ui.sessionInput.edit('正文 /c 后文');
    ui.sessionInput.caret = 5;
    ui.refreshSuggestionsOnDraft();
    await nextTurn();
    const candidate = ui.suggestionBridge.shown.find(x => x.kind === 'command' && x.title === '/compact');
    assert.ok(candidate, '行内无参主机命令候选 ' + boundary);
    if (boundary === 'edit') ui.sessionInput.edit('正文 已修改');
    if (boundary === 'session') select('B');
    if (boundary === 'return') { select('B'); select('A'); }
    if (boundary === 'host') { changeHost('remote'); select('A'); }
    if (boundary === 'generation') ui.connectGeneration++;
    if (boundary === 'catalog') { api.commands = []; ui.snap.commands = []; }
    if (boundary === 'definition') api.commands = [{...compact, definitionId:'replacement'}];
    if (boundary === 'parameter') api.commands = [{...compact, acceptsInput:true}];
    const before = ui.sessionInput.text;
    ui.pickSuggestion(candidate);
    await nextTurn();
    await nextTurn();
    assert.equal(events('command').length + events('prompt').length, 0, '过期或跨会话的行内候选不得执行 ' + boundary);
    if (boundary === 'edit') assert.equal(ui.sessionInput.text, '正文 已修改', '过期候选不得改写草稿');
    assert.equal(ui.sessionInput.text, before, '已失效命令不得改写草稿');
  }
  const localNames = ['/file', '/model', '/permission', '/feedback', '/export'];
  const rpcFree = ({ log }) => assert.deepEqual(log.filter(call => ![
    'catalog', 'modelSheet', 'permissionSheet', 'filePicker'
  ].includes(call.name)), [], 'a local action cannot execute a command, write settings or submit a prompt');
  for (const [token, action] of [
    ['/model', 'modelSheet'], ['/模型', 'modelSheet'], ['/file', 'filePicker'], ['/文件', 'filePicker'],
    ['/permission', 'permissionSheet'], ['/权限', 'permissionSheet'], ['/feedback', ''], ['/反馈', '']
  ]) {
    const local = make();
    const { ui, api, events } = local;
    ui.detailOpen = true;
    ui.homeInput.edit('keep home');
    ui.sessionInput.edit('  ' + token + ' \t');
    await ui.sendDraft();
    assert.equal(events('catalog').length, 0, 'client commands must work without a Host catalog');
    assert.equal(ui.homeInput.text, 'keep home');
    if (action) {
      assert.deepEqual(events(action), [action === 'filePicker' ? 'A' : 'session'], token);
      assert.equal(ui.sessionInput.text, '', 'only consume a complete typed command');
    } else {
      assert.equal(ui.selectedFeedback?.note, '');
      assert.equal(ui.sessionInput.text, '  ' + token + ' \t');
      assert.equal(ui.sheet, 'sessionFeedback');
      assert.equal(local.log.length, 0, 'session feedback cannot become app feedback or a reply rating');
    }
    ui.sheet = '';
    ui.sessionInput.edit(token + '\n  sensitive argument ');
    const count = local.log.length;
    await ui.sendDraft();
    assert.equal(local.log.length, count, 'local arguments must not be applied');
    assert.equal(ui.sessionInput.text, token + '\n  sensitive argument ');
    if (!action) {
      assert.equal(ui.sheet, 'sessionFeedback');
      assert.equal(ui.selectedFeedback.note, 'sensitive argument');
      ui.sheet = '';
    } else {
      assert.equal(ui.notice, 'app.string.' + (action === 'permissionSheet'
        ? 'mobile_local_permission_args' : 'mobile_command_no_args'));
    }
    ui.sessionInput.edit(token);
    const file = { receiptId: 'keep' };
    api.attachmentList = [file];
    await ui.sendDraft();
    assert.equal(api.attachmentList[0], file, 'existing attachments must survive a client action');
    assert.equal(ui.sessionInput.text, action === 'filePicker' ? '' : token);
    if (!action) {
      assert.equal(ui.sheet, '');
      assert.equal(ui.notice, 'app.string.mobile_command_no_files');
    }
    if (action === 'filePicker') assert.equal(events(action).length, 2);
    else assert.equal(local.log.length, count);
    rpcFree(local);
  }
  for (const change of ['none', 'draft', 'host', 'session', 'generation', 'older', 'failure', 'closed']) {
    const { ui, api, select, events } = make();
    ui.detailOpen = true;
    ui.snap.sessionActionHost = 7;
    api.terminalHostRevision = () => 7;
    const line = '/feedback initial';
    ui.sessionInput.edit(line);
    const original = ui.sessionInput;
    await ui.sendDraft();
    const calls = [];
    const deferred = Promise.withResolvers();
    api.recordSessionFeedback = (...args) => { calls.push(args); return deferred.promise; };
    const row = { ...ui.selectedFeedback, category: 'other', note: 'updated' };
    await ui.sendSessionFeedback(row, true);
    await ui.sendSessionFeedback({ ...row, messageId: 'reply' }, false);
    assert.deepEqual(calls, []);
    if (change === 'host') api.terminalHostRevision = () => 8;
    if (change === 'closed') ui.closeSheet();
    if (change === 'session') select('B');
    if (change === 'generation') ui.connectGeneration++;
    const done = ui.sendSessionFeedback(row, false);
    if (['host', 'session', 'generation', 'closed'].includes(change)) {
      assert.deepEqual(calls, [], change);
      assert.equal(await done, 'feedback.conflict');
      continue;
    }
    assert.deepEqual(calls, [['A', 7, 'other', 'updated', true]]);
    if (change === 'draft') {
      ui.sessionInput.edit('new text');
      ui.chosenCommands.set(ui.sessionInput, { name: '/new' });
    }
    if (change === 'older') ui.feedbackTicket++;
    deferred.resolve({ code: change === 'failure' ? 'feedback.failed' : 'feedback.saved' });
    await done;
    if (change === 'draft') assert.equal(ui.chosenCommands.get(original)?.name, '/new');
    assert.equal(original.text, change === 'none' ? '' : change === 'draft' ? 'new text' : line);
    assert.equal(events('toast').length, ['none', 'draft'].includes(change) ? 1 : 0);
  }
  for (const token of ['/export', '/导出']) {
    const f = make();
    f.ui.detailOpen = true;
    f.ui.sessionInput.edit(token);
    await f.ui.sendDraft();
    assert.equal(f.ui.sheet, 'export');
    assert.equal(f.ui.exportTyped, true);
    assert.equal(f.ui.exportZip, true);
    assert.equal(f.ui.sessionInput.text, token, '导出操作尚未保存时不得清空输入');
    f.ui.sheet = '';
    f.ui.sessionInput.edit(token + ' unwanted.txt');
    await f.ui.sendDraft();
    assert.equal(f.ui.sheet, '');
    assert.equal(f.ui.sessionInput.text, token + ' unwanted.txt');
    rpcFree(f);
  }
  for (const name of localNames) {
    const local = make();
    const { ui, api, hooks, events } = local;
    ui.detailOpen = true;
    ui.sessionInput.edit('keep menu draft');
    const version = ui.sessionInput.version;
    hooks.set('catalog', () => failure);
    ui.openCommandsSheet();
    await nextTurn();
    Object.assign(ui.snap, api.snapshot());
    const items = ui.localCommandItems();
    assert.deepEqual(Array.from(items, c => c.name), localNames);
    ui.chooseCommand(items.find(c => c.name === name));
    if (name === '/feedback') {
      assert.equal(ui.sheet, 'sessionFeedback');
      assert.equal(ui.selectedFeedback.note, '');
      assert.equal(ui.feedbackDraft, undefined);
    }
    else if (name === '/file') {
      assert.equal(ui.sheet, '');
      assert.deepEqual(events('filePicker'), ['A']);
    } else {
      assert.equal(ui.sheet, name.substring(1));
    }
    assert.equal(ui.sessionInput.version, version);
    assert.equal(ui.sessionInput.text, 'keep menu draft');
    rpcFree(local);
  }
  {
    const local = make();
    const { ui, api, hooks, events } = local;
    ui.detailOpen = true;
    hooks.set('catalog', () => ({ ok: true, value: [
      { name: 'remark', definitionId: '@deepseek-ai/dsh-command-feedback', input: { hint: '<text>' } },
      { name: 'policy', definitionId: '@deepseek-ai/dsh-permission-presets', input: { hint: '<preset>' } },
      ...localNames.map(name => ({ name, definitionId: 'other', input: { hint: '<text>' } })),
      { name: 'ordinary' }
    ] }));
    await api.refreshCommands();
    Object.assign(ui.snap, api.snapshot());
    assert.deepEqual(Array.from(ui.localCommandItems(), c => c.name), [...localNames, '/ordinary']);
    ui.sessionInput.edit('/policy');
    await ui.sendDraft();
    assert.deepEqual(events('permissionSheet'), ['session']);
    ui.sheet = '';
    for (const line of ['/remark', '/policy changed', '/remark note', '/feedback note', '/permission changed']) {
      ui.sessionInput.edit(line);
      await ui.sendDraft();
      assert.equal(ui.sessionInput.text, line);
      if (line.startsWith('/remark') || line.startsWith('/feedback')) {
        assert.equal(ui.sheet, 'sessionFeedback');
        assert.equal(ui.selectedFeedback.note, line.endsWith('note') ? 'note' : '');
        ui.sheet = '';
      } else {
        assert.ok(ui.notice);
      }
    }
    assert.equal(events('permissionSheet').length, 1);
    rpcFree(local);
  }
  for (const boundary of ['session', 'host', 'generation', 'dictation', 'subagent', 'closed']) {
    const local = make();
    const { ui, select, changeHost, api, log } = local;
    ui.detailOpen = true;
    ui.openCommandsSheet();
    await nextTurn();
    const item = ui.localCommandItems().find(c => c.name === '/file');
    if (boundary === 'session') select('B');
    if (boundary === 'host') { changeHost('remote'); select('A'); }
    if (boundary === 'generation') ui.connectGeneration++;
    if (boundary === 'dictation') ui.dictationActive = () => true;
    if (boundary === 'subagent') api.subagentParentId = 'parent';
    if (boundary === 'closed') ui.detailOpen = false;
    ui.sessionInput.edit('keep');
    const count = log.length;
    ui.chooseCommand(item);
    assert.equal(log.length, count, 'stale menu target at ' + boundary);
    assert.equal(ui.sessionInput.text, 'keep');
    rpcFree(local);
  }
  for (const blocker of ['subagent', 'readOnly', 'modelUnavailable', 'host', 'dictation', 'sheet']) {
    const { ui, api, log } = make();
    ui.detailOpen = true;
    if (blocker === 'subagent') api.subagentParentId = 'parent';
    if (blocker === 'readOnly') ui.snap.subagentReadOnly = true;
    if (blocker === 'modelUnavailable') api.sessionModelSelectable = false;
    if (blocker === 'host') ui.activeHostId = 'other';
    if (blocker === 'dictation') ui.dictationActive = () => true;
    if (blocker === 'sheet') ui.sheet = 'settings';
    ui.sessionInput.edit('/model');
    await ui.sendDraft();
    assert.equal(log.length, 0, blocker);
    assert.equal(ui.sessionInput.text, '/model');
  }

  {
    const { ui, api, events } = make();
    ui.detailOpen = true;
    ui.snap.commandsFor = 'A';
    ui.snap.commands = [{ name: '/command', args: '[value]', detail: 'host command' }];
    ui.snap.skills = [{ name: 'stale', description: 'settings leftover', whenToUse: '', provider: 'p' }];
    api.mobileSkillRows = [
      { name: '/oh', description: 'oh skill', whenToUse: '', provider: 'p' },
      { name: 'off', description: '', whenToUse: 'off skill', provider: 'p' }
    ];
    ui.editSessionInput('/');
    assert.ok(events('skills').length === 1, 'slash trigger must start skill load');
    const early = Array.from(ui.suggestionBridge.shown, x => x.title);
    assert.ok(early.includes('/command') && early.includes('/file'), 'existing commands must show before skills resolve');
    assert.ok(!early.includes('/oh') && !early.includes('/off') && !early.includes('/stale'),
      'commands first without settings cache or async skills');
    await nextTurn();
    const titles = Array.from(ui.suggestionBridge.shown, x => x.title);
    assert.ok(titles.includes('/command') && titles.includes('/file') && titles.includes('/oh') && titles.includes('/off'),
      'actual skills refresh into existing commands');
    assert.ok(!titles.includes('/stale'), 'settings page skills cache must never be used');
    assert.ok(titles.indexOf('/command') < titles.indexOf('/oh'), 'commands stay ahead of skills');
    const oh = ui.suggestionBridge.shown.find(x => x.kind === 'skill' && x.title === '/oh');
    assert.ok(oh && oh.detail === 'oh skill' && oh.insert === '/oh');
    const off = ui.suggestionBridge.shown.find(x => x.kind === 'skill' && x.title === '/off');
    assert.ok(off && off.detail === 'off skill');
    ui.chosenCommands.set(ui.sessionInput, { name: '/oh', args: '', detail: '', definitionId: 'old' });
    ui.pickSuggestion(oh);
    assert.equal(ui.sessionInput.text, '/oh ', 'picking a skill inserts it with a separator');
    assert.equal(ui.chosenCommands.get(ui.sessionInput), undefined, 'picking a skill clears an old command choice');
    assert.equal(events('prompt').length + events('command').length, 0, 'picking a skill must not send');
    assert.deepEqual(ui.suggestionBridge.shown, []);
  }
  for (const boundary of ['edit', 'session', 'host', 'generation', 'focus', 'close']) {
    const { ui, api, select, changeHost, pause, events } = make();
    ui.detailOpen = true;
    api.mobileSkillRows = [{ name: 'oh', description: 'oh skill', whenToUse: '', provider: 'p' }];
    const release = pause('skills');
    ui.editSessionInput('/');
    assert.ok(!ui.suggestionBridge.shown.some(x => x.title === '/oh'), 'skills load asynchronously at ' + boundary);
    if (boundary === 'edit') ui.editSessionInput('/x');
    if (boundary === 'session') select('B');
    if (boundary === 'host') { changeHost('remote'); select('A'); }
    if (boundary === 'generation') ui.connectGeneration++;
    if (boundary === 'focus') ui.conversationComposerFocused = false;
    if (boundary === 'close') ui.onSuggestionClose();
    release();
    await nextTurn();
    assert.ok(!ui.suggestionBridge.shown.some(x => x.title === '/oh'), 'stale skill result at ' + boundary);
    assert.ok(events('skills').length >= 1);
  }
  {
    const { ui, api, events } = make();
    ui.detailOpen = true;
    ui.editSessionInput('hello');
    await nextTurn();
    assert.equal(events('skills').length, 0, 'ordinary input must not query skills');
    ui.editSessionInput('');
    const at = make();
    at.ui.detailOpen = true;
    at.api.mobileSkillRows = [{ name: 'oh', description: '', whenToUse: '', provider: 'p' }];
    at.ui.editSessionInput('@');
    await nextTurn();
    assert.equal(at.events('skills').length, 0, '@ reference must not query skills');
    assert.equal(at.events('references').length, 0, '@ query remains debounced');
    at.ui.editSessionInput('');
  }
  {
    const { ui, api, events, hooks } = make();
    ui.detailOpen = true;
    api.mobileSkillRows = [{ name: '/off', description: 'off skill', whenToUse: '', provider: 'p' }];
    ui.snap.skills = [{ name: 'stale', description: '', whenToUse: '', provider: 'p' }];
    hooks.set('catalog', () => failure);
    ui.sessionInput.edit('/off now');
    await ui.sendDraft();
    assert.equal(events('skills').length, 1, 'failed command catalog checks actual session skills');
    assert.equal(events('prompt').length, 1, 'available skill must be sent as a normal prompt');
    assert.deepEqual(events('prompt')[0].parts, ['/off now']);
    assert.equal(events('command').length, 0);
    assert.equal(ui.sessionInput.text, '');
  }
  {
    const { ui, api, events, hooks } = make();
    ui.detailOpen = true;
    api.mobileSkillRows = [];
    ui.snap.skills = [{ name: 'oh', description: '', whenToUse: '', provider: 'p' }];
    hooks.set('catalog', () => failure);
    ui.sessionInput.edit('/oh');
    await ui.sendDraft();
    assert.equal(events('skills').length, 1);
    assert.equal(events('prompt').length + events('command').length, 0, 'stale settings skill must not bypass catalog failure');
    assert.equal(ui.notice, 'app.string.mobile_command_unavailable');
    assert.equal(ui.sessionInput.text, '/oh');
  }
  {
    const { ui, api, hooks, events } = make();
    ui.detailOpen = true;
    api.mobileSkillRows = [{ name: 'oh', description: '', whenToUse: '', provider: 'p' }];
    hooks.set('catalog', () => ({ ok: true, value: [
      { name: 'oh', definitionId: 'host-command', input: { hint: '[arg]' } }
    ] }));
    ui.sessionInput.edit('/oh arg');
    await ui.sendDraft();
    assert.equal(events('command').length, 1, 'host command keeps priority over same-name skill');
    assert.equal(events('command')[0].line, '/oh arg');
    assert.equal(events('prompt').length, 0);
    assert.equal(events('skills').length, 0, 'loaded command catalog needs no skill query');
  }
  {
    const { ui, api, hooks, events } = make();
    ui.detailOpen = true;
    api.mobileSkillRows = [{ name: 'oh', description: '', whenToUse: '', provider: 'p' }];
    hooks.set('catalog', () => failure);
    ui.sessionInput.edit('/oh');
    ui.chosenCommands.set(ui.sessionInput, { name: '/oh', args: '', detail: '', definitionId: 'old' });
    await ui.sendDraft();
    assert.equal(events('prompt').length + events('command').length, 0,
      'old chosen command validation must still block even when a skill has the same name');
    assert.equal(ui.notice, 'app.string.mobile_command_unavailable');
    assert.equal(ui.sessionInput.text, '/oh');
  }
  {
    const { ui, events, hooks } = make();
    ui.detailOpen = true;
    hooks.set('skills', () => Promise.reject(new Error('offline')));
    ui.editSessionInput('/');
    await nextTurn();
    assert.equal(events('skills').length, 1);
    const titles = Array.from(ui.suggestionBridge.shown, x => x.title);
    assert.ok(titles.includes('/file') && !titles.includes('/oh'), 'skill failure keeps existing commands visible');
  }

  {
    const { ui } = make();
    assert.equal(ui.documentPrompt('read', ['', 'DSHM-12345678-abcd.xlsx']), 'read\ncopy 2 ./DSHM-12345678-abcd.xlsx');
    assert.equal(ui.documentPrompt('read', ['../private.pdf', '/root/DSHM-12345678.pdf', 'DSHM-12345678.txt']), 'read');
    assert.equal(ui.documentPrompt('read', [], ['报告/季度 汇总.docx', 'tables/data.xlsx', 'slides/deck.pptx', 'pdf/guide.PDF']),
      'read\ndoc 1 "./报告/季度 汇总.docx"\ndoc 2 "./tables/data.xlsx"\ndoc 3 "./slides/deck.pptx"\ndoc 4 "./pdf/guide.PDF"');
    assert.equal(ui.documentPrompt('read', ['', 'DSHM-12345678-abcd.xlsx'],
      ['docs/a.docx', '', 'tables/b.xlsx', '../x.pdf']),
      'read\ndoc 1 "./docs/a.docx"\ncopy 2 ./DSHM-12345678-abcd.xlsx\ndoc 3 "./tables/b.xlsx"');
    assert.equal(ui.documentPrompt('read', ['DSHM-12345678-abcd.docx'], ['docs/report.docx']),
      'read\ncopy 1 ./DSHM-12345678-abcd.docx\ndoc 1 "./docs/report.docx"');
    assert.equal(ui.documentPrompt('check', ['DSHM-12345678.csv', '', ''], ['', '表格/A.TSV'], ['a.csv','A.TSV','B.csv']),
      'attachment only 3\n\ncheck\ncopy 1 ./DSHM-12345678.csv\ndoc 2 "./表格/A.TSV"');
    const unsafeDocuments = [
      '../secret.tsv', 'docs/.hidden.csv', 'data.csv.exe', 'untrusted\ninsert.csv',
      '../private.pdf', '/sandbox/project/docs/a.docx', 'C:/docs/a.docx', 'docs/../a.docx', 'docs/./a.docx',
      'docs//a.docx', 'docs\\a.docx', 'docs/a\r\n附件 9 注入.docx', 'docs/a\nb.docx', 'docs/a\rb.docx',
      'docs/a\u0000b.docx', 'docs/a\u007fb.docx', 'docs/a\u202eb.docx', 'docs/a\u2066b.docx', 'docs/a\u2028b.docx',
      'docs/a\u061cb.docx', 'docs/a\u200eb.docx', 'docs/a.docx ', ' docs/a.docx', '~/a.docx', 'docs/a.txt',
      'docs/a', 'docs/.docx', 'docs/a.docx.', 'docs/a:stream.docx', 'docs/a?.docx', 'docs/a*.docx',
      '../private.doc', '../private.ppt', '/sandbox/project/docs/a.doc', 'C:/docs/a.ppt', '~/a.doc',
      'docs/../a.doc', 'docs/./a.ppt', 'docs//a.ppt', 'docs\\a.doc', 'docs/a\r\n附件 9 注入.doc',
      'docs/a\u0000b.ppt', 'docs/a\u007fb.doc', 'docs/a\u202eb.ppt', 'docs/a\u2066b.doc',
      'docs/a.doc ', ' docs/a.ppt', 'docs/a.doc.', 'docs/a.ppt:stream', 'docs/a?.doc', 'docs/a*.ppt',
      'docs/.doc', 'docs/.ppt', 'docs/a.doc.exe', 'docs/a.ppt.exe', 'docs/a.docm', 'docs/a.pptm'
    ];
    assert.equal(ui.documentPrompt('read', [], unsafeDocuments), 'read');
    assert.equal(ui.documentPrompt('read', ['', '', ''], [], ['a.docx','b.PNG','c.PDF']),
      'attachment only 1、3\n\nread');
    assert.equal(ui.documentPrompt('read', ['DSHM-12345678-abcd.xlsx'], [], ['a.xlsx']),
      'read\ncopy 1 ./DSHM-12345678-abcd.xlsx');
    assert.equal(ui.documentPrompt('read', ['DSHM-12345678-ok\r\n注入.docx', 'DSHM-12345678-abcd.docx'], unsafeDocuments),
      'read\ncopy 2 ./DSHM-12345678-abcd.docx', '旧副本名校验必须保留');
    assert.equal(ui.documentPrompt('read', ['DSHM-12345678-abcd.doc', 'DSHM-12345678-abcd.ppt']),
      'read\ncopy 1 ./DSHM-12345678-abcd.doc\ncopy 2 ./DSHM-12345678-abcd.ppt', 'doc ppt 导入副本名');
    assert.equal(ui.documentPrompt('read', ['DSHM-12345678-abcd.DOC', 'DSHM-12345678-abcd.PPT']), 'read',
      '大小写伪造副本名不得当作导入副本');
    assert.equal(ui.documentPrompt('read', ['DSHM-12345678-abcd.doc.exe', '../DSHM-12345678-abcd.doc',
      'DSHM-12345678-abcd.doc/x', 'DSHM-12345678-abcd.do', 'DSHM-12345678-abcd.ppt.exe', 'DSHM-12345678-abcd.pp']), 'read');
    assert.equal(ui.documentPrompt('read', [], ['docs/合同.doc', 'slides/汇报.PPT', 'legacy/old.Doc', 'notes/a.Ppt']),
      'read\ndoc 1 "./docs/合同.doc"\ndoc 2 "./slides/汇报.PPT"\ndoc 3 "./legacy/old.Doc"\ndoc 4 "./notes/a.Ppt"',
      'doc ppt 工作区引用及大小写');
    assert.equal(ui.documentPrompt('read', [], unsafeDocuments), 'read');
    assert.equal(ui.documentPrompt('read', ['', '', '', '', ''], [], ['a.DOC', 'b.PNG', 'c.Ppt', 'd.doc', 'e.ppt']),
      'attachment only 1、3、4、5\n\nread', 'doc ppt 未导入提醒及大小写');
    assert.equal(ui.documentPrompt('read', ['DSHM-12345678-abcd.doc', ''], ['', ''], ['a.doc', 'b.ppt']),
      'attachment only 2\n\nread\ncopy 1 ./DSHM-12345678-abcd.doc', '已导入 doc 副本不得重复提醒');
    assert.equal(ui.documentPrompt('read', [], ['docs/legacy.DOC'], ['legacy.DOC']),
      'read\ndoc 1 "./docs/legacy.DOC"', '有工作区引用时不得提示未导入');
  }

  {
    const { ui, api, events } = make();
    ui.detailOpen = true;
    ui.sessionInput.edit('read');
    api.attachmentList = [
      { receiptId: 'r1', name: 'plain.bin', bytes: 1, mediaType: 'application/octet-stream' },
      { receiptId: 'r2', name: 'report.docx', bytes: 1, mediaType: '', workspaceDocument: 'docs/report.docx' },
      { receiptId: 'r3', name: 'copy.pdf', bytes: 1, mediaType: '', workspaceCopy: 'DSHM-12345678-abcd.pdf' },
      { receiptId: 'r4', name: 'bad.docx', bytes: 1, mediaType: '', workspaceDocument: '../secret.docx' },
      { receiptId: 'r5', name: 'sheet.xlsx', bytes: 1, mediaType: '', workspaceDocument: 'tables/q1.xlsx' }
    ];
    await ui.sendDraft();
    const sent = events('prompt')[0].parts;
    assert.equal(sent[0],
      'attachment only 4\n\nread\ndoc 2 "./docs/report.docx"\ncopy 3 ./DSHM-12345678-abcd.pdf\ndoc 5 "./tables/q1.xlsx"');
    assert.deepEqual(Array.from(sent.slice(1)), ['r1', 'r2', 'r3', 'r4', 'r5']);
    assert.ok(!sent[0].includes('/sandbox/project'));
    for (const host of [{ activeHostId: 'remote' }, { composerHost: 'remote' }]) {
      const remote = make();
      Object.assign(remote.ui, host);
      remote.ui.detailOpen = true;
      remote.ui.sessionInput.edit('read');
      remote.api.attachmentList = [{ receiptId: 'r1', name: 'report.docx', bytes: 1, mediaType: '',
        workspaceDocument: 'docs/report.docx' }];
      await remote.ui.sendDraft();
      assert.equal(remote.events('prompt')[0].parts[0], 'read', '非本机主机会话不得附带 workspaceDocument 提示');
    }
  }

  {
    const { api } = make();
    api.mobileAttachmentScoped = true;
    api.mobileHostId = '';
    api.selectedSessionId = 'A';
    let outcome = await api.attachLocalFile('report.docx', 'YQ==', 1, '', undefined, undefined, undefined, 'docs/报告.docx');
    assert.equal(outcome.ok, true);
    assert.equal(api.attachmentList.at(-1).workspaceDocument, 'docs/报告.docx');
    assert.equal(api.attachmentList.at(-1).workspaceCopy, undefined);
    for (const value of ['docs/合同.doc', 'slides/汇报.PPT', 'legacy/old.Doc', 'notes/a.Ppt']) {
      outcome = await api.attachLocalFile('report.doc', 'YQ==', 1, '', undefined, undefined, undefined, value);
      assert.equal(outcome.ok, true, value);
      assert.equal(api.attachmentList.at(-1).workspaceDocument, value, 'doc ppt 工作区引用大小写 ' + value);
    }
    for (const [value, label] of [['/sandbox/project/docs/report.docx', '绝对路径'], ['../secret.docx', '穿越'],
      ['docs/../secret.docx', '穿越段'], ['docs/a\r\n附件.docx', '回车注入'], ['docs/a.txt', '非支持格式'],
      ['/sandbox/project/docs/report.doc', 'doc 绝对路径'], ['../secret.ppt', 'ppt 穿越'],
      ['docs/../secret.doc', 'doc 穿越段'], ['docs/a\r\n附件.ppt', 'ppt 回车注入'],
      ['docs/a.doc.exe', 'doc 伪装扩展名'], ['docs/a.ppt.exe', 'ppt 伪装扩展名'],
      ['docs\\secret.doc', 'doc 反斜线'], ['docs/.ppt', 'ppt 无主名'],
      ['docs/report.doc ', 'doc 尾空格'], ['docs/report.ppt.', 'ppt 尾点'],
      ['~/report.doc', 'doc 主目录'], ['docs/report.ppt:stream', 'ppt 数据流']]) {
      outcome = await api.attachLocalFile('report.docx', 'YQ==', 1, '', undefined, undefined, undefined, value);
      assert.equal(outcome.ok, true, label);
      assert.equal(api.attachmentList.at(-1).workspaceDocument, undefined, '不得保留' + label);
    }
    outcome = await api.attachLocalFile('report.docx', 'YQ==', 1, '', undefined, undefined, 'DSHM-12345678-abcd.docx');
    assert.equal(outcome.ok, true);
    assert.equal(api.attachmentList.at(-1).workspaceCopy, 'DSHM-12345678-abcd.docx');
    assert.equal(api.attachmentList.at(-1).workspaceDocument, undefined, '普通导入不得带工作区文档相对路径');
    outcome = await api.attachLocalFile('report.docx', 'YQ==', 1, '', undefined, undefined,
      'DSHM-12345678-abcd.docx', '/sandbox/project/docs/report.docx');
    assert.equal(outcome.ok, true);
    assert.equal(api.attachmentList.at(-1).workspaceCopy, 'DSHM-12345678-abcd.docx');
    assert.equal(api.attachmentList.at(-1).workspaceDocument, undefined, '禁止普通导入泄露绝对路径');
  }
  {
    const remote = make();
    remote.api.mobileAttachmentScoped = true;
    remote.api.mobileHostId = 'remote';
    remote.api.selectedSessionId = 'A';
    const outcome = await remote.api.attachLocalFile('report.docx', 'YQ==', 1, '', undefined, undefined, undefined,
      'docs/report.docx');
    assert.equal(outcome.ok, true);
    assert.equal(remote.api.attachmentList.at(-1).workspaceDocument, undefined, '远端主机不保留工作区文档相对路径');
  }

  {
    const { ui, api, select, events } = make();
    ui.detailOpen = true;
    ui.sessionInput.edit('draft');
    let respond;
    const frames = [];
    let menu;
    const copied=[];
    ui.getUIContext = () => ({ recordCopy:value=>copied.push(value), postFrameCallback: frame => frames.push(frame),
      getFocusController: () => ({requestFocus() {}}), getPromptAction: () => ({
        showActionMenu: options => new Promise(resolve => { respond = resolve; menu = options.buttons; })
    }) });
    const message = {body:'message'};
    const multi = {body:'red\r\nblue'};
    ui.entriesReady=true;
    ui.cachedEntries=[message,multi];
    const demo = {body:'https://name:FAKE@example.invalid'};
    ui.cachedEntries.push(demo);
    const safeCopy=ui.userMessageActions(demo);
    assert.equal(menu.length,4);
    respond({index:0});
    await safeCopy;
    const originalCopy=ui.userMessageActions(demo);
    respond({index:3});
    await originalCopy;
    assert.deepEqual(copied,['https://name:****@example.invalid',demo.body]);
    api.subagentReadOnly=true;
    const readOnlyCopy=ui.userMessageActions(demo);
    assert.equal(menu.length,2);
    respond({index:1});
    await readOnlyCopy;
    api.subagentReadOnly=false;
    assert.equal(copied.at(-1),demo.body);
    assert.equal(ui.sessionInput.text,'draft');
    const reuse = ui.userMessageActions(message);
    respond({ index: 1 });
    await reuse;
    assert.equal(ui.sessionInput.text, 'draft\nmessage');
    const quote = ui.userMessageActions(multi);
    assert.equal(menu.length,3);
    respond({index:2});
    await quote;
    const expected = 'draft\nmessage\n\n> red\n> blue\n\n';
    assert.equal(ui.sessionInput.text,expected);
    assert.equal(ui.sessionInput.caret,expected.length);
    assert.deepEqual(Array.from(ui.composerQuotes),['red\nblue']);
    assert.equal(ui.editorForRaw(expected).display, 'draft\nmessage\n\n');
    const archived=ui.userMessageActions(message);
    api.archivedSessionIds=['A'];
    respond({index:1});
    await archived;
    assert.equal(ui.sessionInput.text,expected);
    api.archivedSessionIds=[];
    api.subagentReadOnly=true;
    const readonly=ui.userMessageActions(message);
    assert.equal(menu.length,1);
    respond({index:2});
    await readonly;
    api.subagentReadOnly=false;
    const removed=ui.userMessageActions(message);
    ui.cachedEntries=[];
    respond({index:2});
    await removed;
    assert.equal(ui.sessionInput.text,expected);
    ui.cachedEntries=[message];
    const changed=ui.userMessageActions(message);
    ui.sessionInput.edit('new input');
    respond({index:1});
    await changed;
    assert.equal(ui.sessionInput.text,'new input');
    const late = ui.userMessageActions(message);
    select('B');
    respond({ index: 1 });
    await late;
    assert.equal(ui.sessionInput.text, '', 'late reuse must never fill B');
    assert.equal(events('prompt').length, 0, 'message reuse never auto sends');
  }

  {
    const menuFixture = () => {
      const f = make();
      const copied = [];
      const frames = [];
      f.ui.detailOpen = true;
      f.ui.entriesReady = true;
      f.ui.getUIContext = () => ({
        recordCopy: value => copied.push(value),
        postFrameCallback: frame => frames.push(frame),
        getFocusController: () => ({ requestFocus() {} }),
        getPromptAction: () => ({ showToast() {} })
      });
      return { ...f, copied, frames };
    };
    const items = () => [
      { id: MenuItemId.of('selectAll'), content: '全选' },
      { id: MenuItemId.of('copy'), content: '复制' },
      { id: MenuItemId.of('translate'), content: '翻译' }
    ];
    const keys = list => Array.from(list, item => item.id.key);
    const find = (menu, key) => menu.find(item => item.id.key === key);
    const range = (start, end) => ({ start, end });
    const message = (body, id = 'm1', extra = {}) => ({ role: 'user', body, item: { id, humanPrompt: true }, ...extra });

    {
      const { ui, copied, events } = menuFixture();
      const entry = message('第一行😀\n第二行🌿尾', 'multi');
      ui.cachedEntries = [entry];
      ui.editSessionInput('draft');
      const options = ui.userSelectionMenu(entry);
      const menu = options.onCreateMenu(items());
      assert.deepEqual(keys(menu),
        ['selectAll', 'copy', 'chat.reply.quote', 'chat.reply.reuse', 'chat.reply.copy', 'translate']);
      assert.ok(menu.every(item => typeof item.content === 'string' && item.content.length > 0));
      assert.equal(find(menu, 'copy').content, '复制', 'system selection COPY preserved');
      assert.equal(options.onMenuItemClick(find(menu, 'chat.reply.quote'), range(0, 11)), true);
      const quoted = 'draft\n\n> 第一行😀\n> 第二行🌿\n\n';
      assert.equal(ui.sessionInput.text, quoted, 'quote multiline emoji selection');
      assert.equal(ui.sessionInput.caret, quoted.length);
      copied.length = 0;
      assert.equal(options.onMenuItemClick(find(menu, 'chat.reply.copy'), range(0, 3)), true);
      assert.deepEqual(copied, [entry.body], 'chat.reply.copy copies the whole original message');
      ui.editSessionInput('原草稿');
      const reuseMenu = options.onCreateMenu(items());
      assert.equal(options.onMenuItemClick(find(reuseMenu, 'chat.reply.reuse'), range(0, 11)), true);
      assert.equal(ui.sessionInput.text, '原草稿\n第一行😀\n第二行🌿', 'reuse multiline emoji selection');
      ui.editSessionInput('');
      const emptyQuote = options.onCreateMenu(items());
      options.onMenuItemClick(find(emptyQuote, 'chat.reply.quote'), range(0, 2));
      assert.equal(ui.sessionInput.text, '> 第一\n\n', 'quote into empty draft');
      ui.editSessionInput('');
      const emptyReuse = options.onCreateMenu(items());
      options.onMenuItemClick(find(emptyReuse, 'chat.reply.reuse'), range(0, 2));
      assert.equal(ui.sessionInput.text, '第一', 'reuse into empty draft');
      assert.equal(events('prompt').length, 0, 'selection menu actions never auto send');
    }

    {
      const { ui, copied } = menuFixture();
      const entry = message('hello world', 'snap');
      ui.cachedEntries = [entry];
      ui.editSessionInput('before');
      const options = ui.userSelectionMenu(entry);
      ui.editSessionInput('after');
      const menu = options.onCreateMenu(items());
      assert.ok(find(menu, 'chat.reply.quote'), 'onCreateMenu snapshots current draft for quote');
      assert.ok(find(menu, 'chat.reply.reuse'), 'onCreateMenu snapshots current draft for reuse');
      ui.editSessionInput('changed');
      assert.equal(options.onMenuItemClick(find(menu, 'chat.reply.quote'), range(0, 5)), true);
      assert.equal(ui.sessionInput.text, 'changed', 'stale menu draft blocks quote');
      assert.equal(options.onMenuItemClick(find(menu, 'chat.reply.reuse'), range(0, 5)), true);
      assert.equal(ui.sessionInput.text, 'changed', 'stale menu draft blocks reuse');
      assert.equal(options.onMenuItemClick(find(menu, 'chat.reply.copy'), range(0, 5)), true);
      assert.deepEqual(copied, [entry.body], 'stale menu draft still allows whole message copy');
      const reopened = options.onCreateMenu(items());
      assert.ok(find(reopened, 'chat.reply.quote'), 'edited draft can quote when menu reopens');
      assert.equal(options.onMenuItemClick(find(reopened, 'chat.reply.quote'), range(0, 5)), true);
      assert.equal(ui.sessionInput.text, 'changed\n\n> hello\n\n', 'reopened menu uses fresh draft snapshot');
    }

    {
      const { ui, copied } = menuFixture();
      const entry = message('a😀 \nb', 'bad');
      ui.cachedEntries = [entry];
      ui.editSessionInput('keep');
      const options = ui.userSelectionMenu(entry);
      const menu = options.onCreateMenu(items());
      assert.ok(find(menu, 'chat.reply.quote'));
      for (const [start, end, label] of [
        [1, 2, 'split high surrogate'], [2, 3, 'split low surrogate'], [-1, 1, 'negative'],
        [0, entry.body.length + 1, 'past end'], [2, 2, 'empty'], [3, 4, 'whitespace'],
        [undefined, undefined, 'missing range']
      ]) {
        assert.equal(options.onMenuItemClick(find(menu, 'chat.reply.quote'), { start, end }), true, label);
        assert.equal(ui.sessionInput.text, 'keep', 'invalid selection quote noop ' + label);
        assert.equal(options.onMenuItemClick(find(menu, 'chat.reply.reuse'), { start, end }), true, label);
        assert.equal(ui.sessionInput.text, 'keep', 'invalid selection reuse noop ' + label);
      }
      assert.equal(copied.length, 0, 'invalid selection never copies');
      assert.equal(options.onMenuItemClick(find(menu, 'chat.reply.copy'), { start: 1, end: 2 }), true);
      assert.deepEqual(copied, [entry.body], 'whole message copy ignores invalid selection');
    }

    {
      const { ui, api, copied } = menuFixture();
      const entry = message('hello world', 'plain');
      ui.cachedEntries = [entry];
      ui.editSessionInput('draft');
      const options = ui.userSelectionMenu(entry);
      const menu = options.onCreateMenu(items());
      api.subagentReadOnly = true;
      options.onMenuItemClick(find(menu, 'chat.reply.quote'), range(0, 5));
      options.onMenuItemClick(find(menu, 'chat.reply.reuse'), range(0, 5));
      assert.equal(ui.sessionInput.text, 'draft', 'read-only blocks open menu quote and reuse');
      options.onMenuItemClick(find(menu, 'chat.reply.copy'), range(0, 5));
      assert.deepEqual(copied, [entry.body], 'read-only open menu still copies whole message');
      const readOnlyMenu = options.onCreateMenu(items());
      assert.equal(find(readOnlyMenu, 'chat.reply.quote'), undefined, 'read-only hides quote');
      assert.equal(find(readOnlyMenu, 'chat.reply.reuse'), undefined, 'read-only hides reuse');
      assert.ok(find(readOnlyMenu, 'chat.reply.copy'), 'read-only keeps whole message copy');
      api.subagentReadOnly = false;
      const writableAgain = options.onCreateMenu(items());
      assert.ok(find(writableAgain, 'chat.reply.quote'), 'writable draft exposes quote again');
      api.archivedSessionIds = ['A'];
      options.onMenuItemClick(find(menu, 'chat.reply.quote'), range(0, 5));
      options.onMenuItemClick(find(menu, 'chat.reply.reuse'), range(0, 5));
      assert.equal(ui.sessionInput.text, 'draft', 'archived blocks open menu quote and reuse');
      const archivedMenu = options.onCreateMenu(items());
      assert.equal(find(archivedMenu, 'chat.reply.quote'), undefined, 'archived hides quote');
      assert.equal(find(archivedMenu, 'chat.reply.reuse'), undefined, 'archived hides reuse');
      assert.ok(find(archivedMenu, 'chat.reply.copy'), 'archived keeps whole message copy');
      api.archivedSessionIds = [];
      const restoredMenu = options.onCreateMenu(items());
      assert.ok(find(restoredMenu, 'chat.reply.quote'), 'restored session exposes quote');
    }

    {
      const { ui, copied } = menuFixture();
      const entry = message('https://name:FAKE@example.invalid', 'masked');
      ui.cachedEntries = [entry];
      ui.editSessionInput('draft');
      const options = ui.userSelectionMenu(entry);
      const menu = options.onCreateMenu(items());
      assert.deepEqual(keys(menu), ['selectAll', 'copy', 'translate'], 'masked message has no custom selection actions');
      for (const key of ['chat.reply.quote', 'chat.reply.reuse', 'chat.reply.copy']) {
        options.onMenuItemClick({ id: MenuItemId.of(key), content: key }, range(0, 5));
      }
      assert.equal(ui.sessionInput.text, 'draft', 'masked selection never edits draft');
      assert.equal(copied.length, 0, 'masked selection never exposes raw body');
    }

    {
      const { ui } = menuFixture();
      const entry = message('hello', 'sys');
      ui.cachedEntries = [entry];
      ui.editSessionInput('draft');
      const options = ui.userSelectionMenu(entry);
      const menu = options.onCreateMenu(items());
      const again = options.onCreateMenu([
        ...items(),
        { id: MenuItemId.of('chat.reply.quote'), content: '旧引用' },
        { id: MenuItemId.of('chat.reply.reuse'), content: '旧添加' },
        { id: MenuItemId.of('chat.reply.copy'), content: '旧复制' }
      ]);
      assert.deepEqual(keys(again), keys(menu), 'existing custom items are replaced, not duplicated');
      const noCopy = options.onCreateMenu([{ id: MenuItemId.of('selectAll'), content: '全选' }]);
      assert.deepEqual(keys(noCopy), ['selectAll'], 'no system COPY means no custom selection actions');
    }

    for (const [label, expire] of [
      ['session switch', ({ ui, select }) => { select('B'); ui.editSessionInput('B draft'); }],
      ['host switch', ({ ui, select, changeHost }) => { changeHost('remote'); select('A'); ui.editSessionInput('remote draft'); }]
    ]) {
      const f = menuFixture();
      const { ui, copied } = f;
      const entry = message('live body', 'live');
      ui.cachedEntries = [entry];
      ui.editSessionInput('A draft');
      const options = ui.userSelectionMenu(entry);
      const menu = options.onCreateMenu(items());
      expire(f);
      const current = ui.sessionInput.text;
      options.onMenuItemClick(find(menu, 'chat.reply.quote'), range(0, 4));
      options.onMenuItemClick(find(menu, 'chat.reply.reuse'), range(0, 4));
      options.onMenuItemClick(find(menu, 'chat.reply.copy'), range(0, 4));
      assert.equal(ui.sessionInput.text, current, label + ' never edits new draft');
      assert.equal(copied.length, 0, label + ' blocks expired actions');
      const expiredMenu = options.onCreateMenu(items());
      assert.deepEqual(keys(expiredMenu), ['selectAll', 'copy', 'translate'], label + ' hides expired actions');
    }
  }

  {
    const { ui, api, events, select } = make();
    ui.homeInput.edit('home');
    ui.sessionInput.edit('preserve A');
    ui.openCommandsSheet();
    assert.equal(events('catalog').length, 0, 'home must never borrow selected session commands');
    assert.equal(ui.sheet, '');
    ui.detailOpen = true;
    ui.openCommandsSheet();
    await nextTurn();
    const command = api.commands[0];
    assert.equal(command.name, '/command');
    assert.equal(command.args, '[value]');
    assert.equal(command.acceptsInput, true);
    assert.equal(command.acceptsAttachments, true);
    ui.chooseCommand(command);
    assert.equal(ui.sessionInput.text, '/command preserve A', 'selection must preserve text as arguments');
    assert.equal(ui.homeInput.text, 'home');
    assert.equal(events('command').length + events('prompt').length, 0, 'selection must not auto-submit');
    ui.openCommandsSheet();
    await nextTurn();
    ui.chooseCommand(command);
    assert.equal(ui.sessionInput.text, '/command preserve A', 'selecting twice must not duplicate token');
    ui.openCommandsSheet();
    await nextTurn();
    select('B');
    ui.sessionInput.edit('keep B');
    await api.refreshCommands();
    ui.chooseCommand(command);
    assert.equal(ui.sessionInput.text, 'keep B', 'stale sheet must not edit a new session');
    select('A');
    assert.equal(ui.sessionInput.text, '/command preserve A');
    assert.equal(ui.homeInput.text, 'home');
  }
  {
    const { ui, api, events } = make();
    ui.detailOpen = true;
    ui.sessionInput.edit('existing');
    ui.openCommandsSheet();
    await nextTurn();
    ui.chooseCommand(api.commands.find(c => c.name === '/status'));
    assert.equal(ui.sessionInput.text, 'existing');
    assert.equal(ui.notice, 'app.string.mobile_command_no_args');
    ui.sessionInput.edit('/status unexpected');
    await ui.sendDraft();
    assert.equal(ui.sessionInput.text, '/status unexpected');
    assert.equal(ui.notice, 'app.string.mobile_command_no_args');
    api.attachmentList = [{ receiptId: 'keep' }];
    ui.sessionInput.edit('/compact summary');
    await ui.sendDraft();
    assert.equal(events('command').length + events('prompt').length, 0, 'unsupported attachments must not submit');
    assert.equal(ui.notice, 'app.string.mobile_command_no_files');
    assert.equal(api.attachmentList[0].receiptId, 'keep');
    assert.equal(ui.sessionInput.text, '/compact summary');
  }
  for (const [draft, line] of [
    ['/plan off', '/plan off'], ['/plan\toff', '/plan off'], ['/plan\none\n  two  ', '/plan one\n  two  '],
    ['/计划  off', '/plan  off'], ['/status', '/status']
  ]) {
    const { ui, events } = make();
    ui.detailOpen = true;
    ui.sessionInput.edit(draft);
    await ui.sendDraft();
    assert.equal(events('prompt').length, 0, 'a known command must never reach the model');
    assert.equal(events('catalog').length, 1, 'cold catalog must be loaded on demand');
    assert.equal(events('command')[0].line, line);
    assert.equal(events('command')[0].agentId, 'A');
    assert.equal(ui.sessionInput.text, '');
  }
  {
    const { ui, api, hooks, events } = make();
    ui.detailOpen = true;
    hooks.set('catalog', () => ({ ok: true, value: { items: [
      { name: 'plan', definitionId: 'other', input: { hint: 'description' } }
    ] } }));
    await api.refreshCommands();
    for (const draft of ['/planning', '/plan/path', '/计划', '/tmp/source']) {
      ui.sessionInput.edit(draft);
      await ui.sendDraft();
    }
    assert.equal(events('command').length, 0, 'prefix or third-party alias collision');
    assert.deepEqual(events('prompt').map(x => x.parts[0]), ['/planning', '/plan/path', '/计划', '/tmp/source']);
    hooks.set('catalog', () => failure);
    await api.refreshCommands();
    ui.sessionInput.edit('/command secret');
    await ui.sendDraft();
    assert.equal(events('prompt').length, 4, 'failed catalog must not forward command arguments');
    assert.equal(ui.sessionInput.text, '/command secret');
    assert.equal(ui.notice, 'app.string.mobile_command_unavailable');
  }
  {
    const { ui, api, hooks, events } = make();
    ui.detailOpen = true;
    ui.openCommandsSheet();
    await nextTurn();
    ui.chooseCommand(api.commands[0]);
    ui.sessionInput.edit('/command private');
    hooks.set('catalog', () => ({ ok: true, value: [] }));
    await api.refreshCommands();
    await ui.sendDraft();
    assert.equal(events('command').length + events('prompt').length, 0, 'removed command must not become a prompt');
    assert.equal(ui.sessionInput.text, '/command private');
  }
  for (const boundary of ['edit', 'session', 'host', 'files', 'close']) {
    const { ui, api, pause, events, select, changeHost } = make();
    ui.detailOpen = true;
    ui.sessionInput.edit('/command private');
    const resolve = pause('catalog');
    const sending = ui.sendDraft();
    assert.equal(events('catalog').length, 1);
    if (boundary === 'edit') ui.sessionInput.edit('more');
    if (boundary === 'session') select('B');
    if (boundary === 'host') { changeHost('remote'); select('A'); }
    if (boundary === 'files') api.attachmentList.push({ receiptId: 'later' });
    if (boundary === 'close') ui.detailOpen = false;
    resolve();
    await sending;
    assert.equal(events('prompt').length + events('command').length, 0, 'catalog race at ' + boundary);
    assert.equal(ui.sending, false);
  }

  {
    const { ui, select, pause } = make();
    const revision = ui.editorRevision;
    ui.editSessionInput(' ');
    assert.equal(ui.sessionHasText, false);
    for (const text of ['a', 'ab', 'abc', 'ab', 'a', 'abc']) ui.editSessionInput(text);
    assert.equal(ui.sessionHasText, true);
    assert.equal(ui.editorRevision, revision, 'IME input must not be rebound on each key');
    select('B');
    assert.equal(ui.sessionInput.text, '');
    assert.equal(ui.sessionHasText, false);
    select('A');
    assert.equal(ui.sessionInput.text, 'abc');
    assert.equal(ui.sessionHasText, true);
    const confirm = pause('prompt');
    const sending = ui.sendDraft();
    await nextTurn();
    ui.editSessionInput('abcd');
    confirm();
    await sending;
    assert.equal(ui.editorRevision, revision + 2, 'draft version changed: stale acknowledgement must not reset IME');
    assert.equal(ui.sessionInput.text, 'abcd');
    await ui.sendDraft();
    assert.equal(ui.editorRevision, revision + 3, 'current acknowledgement must clear IME');
    assert.equal(ui.sessionHasText, false);
  }

  {
    const { ui, frames, controller } = make();
    ui.detailOpen = true;
    ui.snap.attachments = [];
    ui.keyboardOpen = false;
    ui.editSessionInput('1\n2\n3');
    controller.lines = 99;
    runFrames(frames);
    assert.equal(ui.sessionInput.editorExtra, (7 - 1) * 22, 'native line count must clamp to rest lines');
    assert.equal(ui.conversationEditorExtra, 132);
    assert.equal(ui.conversationEditorHeight(), 44 + 132);
    ui.keyboardOpen = true;
    ui.editSessionInput('1\n2\n3\n4');
    controller.lines = 99;
    runFrames(frames);
    assert.equal(ui.sessionInput.editorExtra, (5 - 1) * 22, 'IME visible lines must clamp to five');
    assert.equal(ui.conversationEditorExtra, 88);
    controller.lines = 1;
    ui.editSessionInput('single line');
    runFrames(frames);
    assert.equal(ui.sessionInput.editorExtra, 0, 'single line has no extra height');
    assert.equal(ui.conversationEditorExtra, 0);
    controller.lines = 3.9;
    ui.editSessionInput('fractional\nlines\nreported');
    runFrames(frames);
    assert.equal(ui.sessionInput.editorExtra, 2 * 22, 'fractional native line counts floor to whole lines');
    ui.editSessionInput('');
    assert.equal(ui.sessionInput.editorExtra, 0);
    assert.equal(ui.conversationEditorExtra, 0, 'empty draft clears measured extra height');
  }

  {
    const { ui, select, frames, controller } = make();
    ui.detailOpen = true;
    ui.snap.attachments = [];
    ui.keyboardOpen = true;
    ui.editSessionInput('one\ntwo\nthree\nfour');
    controller.lines = 6;
    runFrames(frames);
    assert.equal(ui.sessionInput.editorExtra, 88);
    ui.onComposerSelection(4, 4);
    assert.equal(ui.sessionInput.caret, 4);
    const draftA = ui.sessionInput;
    ui.syncEditor();
    controller.caretCalls.length = 0;
    select('B');
    controller.lines = 1;
    runFrames(frames);
    assert.deepEqual(controller.caretCalls, [], 'stale caret frame from A must not touch B');
    assert.equal(ui.sessionInput.text, '');
    assert.equal(ui.sessionInput.editorExtra, 0);
    assert.equal(ui.conversationEditorExtra, 0);
    select('A');
    assert.equal(ui.sessionInput, draftA);
    assert.equal(draftA.text, 'one\ntwo\nthree\nfour');
    assert.equal(draftA.caret, 4);
    assert.equal(ui.conversationEditorExtra, 88, 'remembered multiline height restored on switch');
    controller.lines = 4;
    controller.caretCalls.length = 0;
    runFrames(frames);
    assert.equal(draftA.editorExtra, 66, 'frame remeasures restored draft');
    assert.equal(ui.conversationEditorExtra, 66);
    assert.deepEqual(controller.caretCalls, [4], 'frame restores remembered caret');
    assert.equal(draftA.caretPending, false);
  }

  {
    const { ui, frames, controller } = make();
    ui.detailOpen = true;
    ui.snap.attachments = [];
    ui.keyboardOpen = true;
    ui.editSessionInput('row1\nrow2\nrow3');
    controller.lines = 3;
    runFrames(frames);
    assert.equal(ui.conversationEditorExtra, 44);
    ui.onComposerSelection(5, 5);
    const draft = ui.sessionInput;
    const revision = ui.editorRevision;
    controller.caretCalls.length = 0;
    ui.selectComposer('A');
    assert.equal(ui.sessionInput, draft, 'same key keeps draft');
    assert.equal(draft.text, 'row1\nrow2\nrow3');
    assert.equal(draft.caret, 5);
    assert.equal(ui.conversationEditorExtra, 44);
    assert.equal(ui.editorRevision, revision, 'same key remount must not rebind editor');
    ui.conversationComposerFocused = false;
    ui.onConversationEditorAppear();
    assert.equal(ui.editorRevision, revision, 'editor appear keeps revision');
    assert.equal(draft.caretPending, true);
    assert.equal(draft.caretPendingFocused, false, 'blurred remount records unfocused pending');
    assert.equal(frames.length, 2, 'remount schedules measure and caret frames');
    controller.lines = 4;
    runFrames(frames);
    assert.equal(draft.editorExtra, 66, 'same key remount restores measured height');
    assert.equal(ui.conversationEditorExtra, 66);
    assert.deepEqual(controller.caretCalls, [5], 'same key remount restores caret');
    assert.equal(draft.caretPending, false);
  }

  {
    const { ui, select, frames, controller } = make();
    ui.detailOpen = true;
    ui.snap.attachments = [];
    controller.lines = 2;
    ui.editSessionInput('alpha\nbeta');
    runFrames(frames);
    const draftA = ui.sessionInput;
    const mounted = ui.composerSelectionSink(draftA, ui.editorRevision);
    mounted(6, 6);
    assert.equal(draftA.caret, 6);
    ui.composerSelectionSink(new classes.MobileTextDraft(), ui.editorRevision)(1, 1);
    assert.equal(draftA.caret, 6, 'selection from another draft rejected');
    select('B');
    mounted(0, 0);
    assert.equal(ui.sessionInput.caret, -1, 'old draft selection must not touch B');
    assert.equal(draftA.caret, 6);
    select('A');
    runFrames(frames);
    controller.caretCalls.length = 0;
    ui.syncEditor();
    mounted(0, 0);
    assert.equal(draftA.caret, 6, 'selection from old revision rejected');
    assert.equal(draftA.caretPending, true);
    assert.equal(draftA.caretPendingFocused, true);
    ui.onComposerSelection(0, 0);
    assert.equal(draftA.caret, 6, 'pending focused edge reset ignored');
    ui.onComposerSelection(draftA.text.length, draftA.text.length);
    assert.equal(draftA.caret, 6, 'pending focused end edge reset ignored');
    ui.onComposerSelection(2, 2);
    assert.equal(draftA.caret, 2, 'pending non-edge selection accepted');
    controller.caretCalls.length = 0;
    runFrames(frames);
    assert.deepEqual(controller.caretCalls, [2], 'frame restores accepted selection');
    assert.equal(draftA.caretPending, false);
  }

  {
    const { ui, frames, controller } = make();
    ui.detailOpen = true;
    ui.snap.attachments = [];
    ui.keyboardOpen = true;
    controller.lines = 2;
    ui.editSessionInput('first\nsecond');
    runFrames(frames);
    ui.onComposerSelection(8, 8);
    const draft = ui.sessionInput;
    for (const edge of [0, draft.text.length]) {
      controller.caretCalls.length = 0;
      ui.conversationComposerFocused = false;
      ui.onConversationEditorAppear();
      assert.equal(draft.caretPending, true);
      assert.equal(draft.caretPendingFocused, false);
      ui.onComposerSelection(edge, edge);
      assert.equal(draft.caret, 8, 'unfocused pending edge selection ignored');
      ui.conversationComposerFocused = true;
      ui.onComposerSelection(edge, edge);
      assert.equal(draft.caret, edge, 'user tap at edge after blur wins');
      runFrames(frames);
      assert.deepEqual(controller.caretCalls, [edge], 'frame uses user clicked caret');
      assert.equal(draft.caret, edge);
      assert.equal(draft.caretPending, false);
      if (edge === 0) ui.onComposerSelection(8, 8);
    }
  }

  {
    const {ui,frames,controller,select} = make();
    ui.detailOpen=true;
    ui.keyboardOpen=false;
    ui.snap.attachments=[];
    ui.editSessionInput('first');
    runFrames(frames);
    assert.equal(frames.length,0,'ordinary typing needs no extra frame');
    ui.editSessionInput('first @one @two @three @four');
    ui.syncEditor();
    controller.lines=1;
    runFrames(frames);
    controller.lines=3;
    runFrames(frames);
    assert.equal(ui.conversationEditorExtra,44,'programmatic insertion reflows after native layout');
    assert.equal(ui.sessionInput.editorExtra,44);
    assert.equal(frames.length,0,'no measurement loop');
    ui.syncEditor();
    runFrames(frames);
    const late=frames.splice(0);
    select('B');
    controller.lines=7;
    runFrames(late);
    assert.equal(ui.conversationEditorExtra,0,'old reflow must not resize the next conversation');
    ui.editSessionInput('second');
    runFrames(frames);
    ui.syncEditor();
    runFrames(frames);
    const obsolete=frames.splice(0);
    ui.editSessionInput('changed before callback');
    controller.lines=1;
    runFrames(obsolete);
    assert.equal(ui.sessionInput.editorExtra,132,'an older frame cannot overwrite a new edit');
    runFrames(frames);
    assert.equal(ui.sessionInput.editorExtra,0);
  }

  {
    // The previous command catalog remains cached until B's commands/list resolves.
    const { api, select, pause, events } = make();
    await api.refreshCommands();
    assert.equal(api.commandsFor, 'A');
    select('B');
    const release = pause('catalog');
    const pending = api.refreshCommands();
    await api.executeCommand('/plan');
    await api.createGoal('goal B');
    await api.refreshGoal();
    assert.deepEqual(events('catalog').map(x => x.agentId), ['A', 'B']);
    for (const call of ['command', 'goal', 'getGoal']) {
      assert.deepEqual(events(call).map(x => x.agentId), ['B'], call + ' used stale command catalog');
    }
    assert.equal(api.activity.goalText, 'goal of B');
    release();
    await pending;
    assert.equal(api.commandsFor, 'B');
  }
  for (const otherHost of [false, true]) {
    const { api, pause, changeHost, select } = make();
    const releaseList = pause('catalog'), releaseGet = pause('getGoal'), releaseCreate = pause('goal');
    const list = api.refreshCommands(), get = api.refreshGoal(), create = api.createGoal('stale');
    if (otherHost) changeHost('remote');
    select(otherHost ? 'A' : 'B');
    await api.refreshCommands();
    await api.createGoal('current');
    releaseList({ ok: true, value: [{ name: 'stale' }] });
    releaseGet();
    await Promise.all([list, get]);
    assert.equal(api.commands[0].detail, api.selectedSessionId, 'late catalog replaced current commands');
    assert.equal(api.activity.goalText, 'current', 'late goals/get overwrote current session');
    releaseCreate();
    await create;
    assert.equal(api.activity.goalText, 'current', 'late goals/create overwrote current session');
  }
  for (const text of ['send', '/command']) {
    const { ui, api, pause, events } = make();
    ui.detailOpen = true;
    await api.refreshCommands();
    ui.sessionInput.edit(text);
    const kind = text.startsWith('/') ? 'command' : 'prompt';
    const accept = pause(kind);
    const pending = ui.sendDraft();
    await ui.sendDraft();
    ui.sessionInput.edit('next');
    ui.sessionInput.edit(text);
    accept();
    await pending;
    assert.equal(events(kind).length, 1, 'double tap');
    assert.equal(ui.sessionInput.text, text, 'draft version changed despite identical text');
    assert.equal(ui.sending, false);
  }
  {
    const { ui, api, events, pause } = make();
    ui.detailOpen = true;
    await api.refreshCommands();
    ui.sessionInput.edit('/command');
    const receipt = { receiptId: 'submitted' };
    api.attachmentList = [receipt];
    const reject = pause('command');
    const denied = ui.sendDraft();
    reject({ ok: true, value: { commandId: 'cmd', result: { kind: 'error', text: 'denied' } } });
    await denied;
    assert.equal(ui.sessionInput.text, '/command', 'command refusal must preserve text');
    assert.equal(api.attachmentList[0], receipt, 'command refusal must preserve receipt');
    assert.match(ui.notice, /denied/);
    const finish = pause('command');
    const accepted = ui.sendDraft();
    const later = { receiptId: 'new' };
    api.attachmentList.push(later);
    finish();
    await accepted;
    assert.deepEqual(events('command').map(x => Array.from(x.submittedAttachments)), [['submitted'], ['submitted']]);
    assert.equal(ui.sessionInput.text, '');
    assert.deepEqual(api.attachmentList, [later], 'command success consumes only submitted receipts');
    assert.equal(events('prompt').length, 0);
  }
  {
    const { ui, api, events, hooks } = make();
    ui.sessionInput.edit('message');
    hooks.set('prompt', () => failure);
    await ui.sendDraft();
    await ui.sendDraft();
    assert.equal(events('prompt')[0].key, events('prompt')[1].key, 'detail retry changed request id');
    api.attachmentList = [{ receiptId: 'added', previewUri: 'file://added' }];
    hooks.clear();
    await ui.sendDraft();
    assert.notEqual(events('prompt')[1].key, events('prompt')[2].key, 'different receipt needs a new request id');
    assert.deepEqual(events('prompt')[2].parts, ['message', 'added']);
    assert.equal(api.attachmentList.length, 0);
  }
  {
    const { ui, events } = make();
    ui.homeInput.edit('dictated home');
    ui.sessionInput.edit('dictated session');
    ui.dictation = {};
    ui.dictationActive = () => true;
    await ui.quickSend();
    await ui.sendDraft();
    assert.equal(events('create').length + events('prompt').length, 0, 'dictation must block both senders');
    assert.equal(ui.homeInput.text, 'dictated home');
    assert.equal(ui.sessionInput.text, 'dictated session');
    assert.equal(ui.sending, false);
  }
  for (const successful of [true, false]) {
    const { ui, api, pause, select } = make();
    ui.homeInput.edit('home');
    ui.sessionInput.edit('A text');
    const finish = pause('prompt');
    const sent = ui.sendDraft();
    select('B');
    ui.sessionInput.edit('B text');
    api.attachmentList = [{ receiptId: 'B attachment' }];
    finish(successful ? undefined : failure);
    await sent;
    assert.equal(ui.sessionInput.text, 'B text');
    assert.equal(ui.homeInput.text, 'home');
    assert.equal(api.running, false, 'late prompt changed B running state');
    assert.equal(ui.notice + api.lastError, '', 'late error leaked into B');
    assert.equal(api.attachmentList[0].receiptId, 'B attachment');
    select('A');
    assert.equal(ui.sessionInput.text, successful ? '' : 'A text');
  }
  {
    const { ui, api, pause, events, changeHost, select } = make();
    ui.homeInput.edit('local home');
    ui.sessionInput.edit('local A');
    const finish = pause('prompt');
    const pending = ui.sendDraft();
    changeHost('remote');
    select('A');
    assert.equal(ui.sessionInput.text + ui.homeInput.text, '', 'same id on a different host');
    ui.sessionInput.edit('remote A');
    finish();
    await pending;
    assert.equal(api.running, false, 'late same-id response across hosts');
    assert.equal(ui.sessionInput.text, 'remote A');
    changeHost('');
    select('A');
    assert.equal(ui.homeInput.text, 'local home');
    assert.equal(ui.sessionInput.text, '');
    ui.sessionInput.edit('try');
    ui.snap.selectedSessionId = 'B';
    await ui.sendDraft();
    assert.equal(events('prompt').length, 1, 'stale selection sent');
  }
  for (const stage of ['create', 'list', 'model', 'upload']) {
    const { ui, api, pause, events, select } = make();
    ui.homeInput.edit('private A');
    ui.homeInput.files = [file('one')];
    const release = pause(stage);
    const pending = ui.quickSend();
    await nextTurn();
    assert.equal(events(stage).length, 1, 'must reach ' + stage);
    select('B');
    release();
    await pending;
    assert.equal(api.selectedSessionId, 'B', 'late selection at ' + stage);
    assert.equal(events('prompt').length, 0, 'wrong-session send at ' + stage);
    assert.equal(events('open').length, 0);
    assert.equal(ui.homeInput.text, 'private A');
    assert.equal(ui.homeInput.files.length, 1);
    assert.equal(ui.sending, false);
  }
  {
    const { ui, api, changeHost, pause, events } = make();
    const release = pause('list');
    ui.homeInput.edit('local');
    const pending = ui.quickSend();
    await nextTurn();
    changeHost('remote');
    ui.homeInput.edit('remote');
    release();
    await pending;
    assert.equal(api.sessions.length, 0, 'late list from old host');
    assert.equal(events('prompt').length, 0);
    assert.equal(ui.homeInput.text, 'remote');
    changeHost('');
    assert.equal(ui.homeInput.text, 'local');
  }
  {
    const { ui, api, hooks, pause, events, log } = make();
    ui.homeInput.edit('text');
    ui.newPermissionPreset = 'preset';
    let snapshotReads=0, snapshotReleases=0;
    const staged={...file('a'),base64:'',snapshot:{
      read:async()=>{snapshotReads++;return Uint8Array.of(97);},release:()=>{snapshotReleases++;}
    }};
    Object.assign(ui.homeInput, { files: [staged, file('b')], goal: 'goal', goalRounds: 4, plan: true });
    hooks.set('upload', reply => events('upload').length === 2 ? failure : reply);
    await ui.quickSend();
    assert.match(ui.notice, /b/);
    assert.equal(events('prompt').length, 0);
    assert.equal(events('command').length, 0, 'plan must wait for every upload');
    assert.equal(events('goal').length, 0, 'goal must wait for prompt acceptance');
    assert.equal(ui.homeInput.text, 'text', 'failed upload must preserve home text');
    assert.equal(ui.homeInput.goal, 'goal');
    assert.equal(ui.homeInput.plan, true);
    assert.equal(api.attachmentList.length, 0, 'staging polluted detail');
    assert.equal(ui.homeInput.files.length, 2, 'second upload must preserve both files');
    assert.equal(snapshotReleases,0);
    hooks.set('prompt', () => ({ ok: true, value: { accepted: false } }));
    await ui.quickSend();
    assert.equal(ui.homeInput.text, 'text');
    assert.equal(ui.homeInput.files.length, 2, 'unaccepted send must preserve both files');
    assert.equal(ui.homeInput.goal, 'goal');
    assert.equal(ui.homeInput.plan, true);
    assert.equal(events('goal').length, 0, 'a rejected prompt must never activate a goal');
    assert.equal(events('command').length, 1);
    assert.equal(events('open').length, 0);
    assert.equal(api.outboxList.length, 0);
    const finish = pause('prompt');
    const pending = ui.quickSend();
    await nextTurn();
    assert.equal(events('goal').length, 0, 'goal must wait for prompt acceptance');
    ui.homeInput.edit('next');
    ui.homeInput.files.push(file('c'));
    finish();
    await pending;
    assert.equal(events('create').length, 1, 'retry reuses session');
    assert.deepEqual(events('permission'), ['preset']);
    assert.deepEqual(events('goal').map(x => x.request.objective), ['goal'], 'accepted prompt must create the submitted goal');
    assert.equal(events('goal')[0].request.maxGoalRounds, 4);
    assert.equal(api.activity.goalText, 'goal');
    assert.equal(api.activity.goalMaxRounds, 4);
    assert.equal(ui.homeInput.goal, '');
    assert.equal(ui.homeInput.goalRounds, 0);
    assert.equal(ui.homeInput.plan, false);
    assert.deepEqual(events('command').map(x => x.line), ['/plan']);
    assert.deepEqual(log.map(x => x.name).filter(x => ['upload', 'command', 'prompt', 'goal', 'open'].includes(x)),
      ['upload', 'upload', 'upload', 'upload', 'command', 'prompt', 'upload', 'upload', 'prompt', 'goal', 'open'],
      'home must upload, enable plan once, send, then create goal');
    assert.equal(snapshotReads,3);
    assert.equal(snapshotReleases,1,'release only after prompt acceptance');
    assert.deepEqual(events('upload').map(x => x.name), ['a', 'b', 'a', 'b', 'a', 'b']);
    const promptCalls = events('prompt');
    assert.equal(promptCalls.length, 2);
    promptCalls.forEach((call, i) => {
      assert.equal(call.parts[0], 'text\n\n目标：goal', 'first home prompt must keep text and goal prefix once');
      assert.deepEqual(call.parts.slice(1), i === 0 ? ['file-3', 'file-4'] : ['file-5', 'file-6'],
        'retry requires fresh receipts');
    });
    assert.equal(promptCalls[1].key, promptCalls[0].key, 'retry with fresh receipts reused request id');
    assert.deepEqual(events('open'), ['new-1']);
    assert.equal(ui.homeInput.text, 'next');
    assert.deepEqual(Array.from(ui.homeInput.files, x => x.name), ['c']);
  }
  {
    const { ui, api, hooks, events } = make();
    const attachment = file('one');
    ui.homeInput.edit('plan and goal');
    Object.assign(ui.homeInput, { files: [attachment], goal: 'finish', plan: true });
    hooks.set('command', () => ({ ok: true, value: { commandId: 'cmd', result: { kind: 'error', text: 'blocked' } } }));
    await ui.quickSend();
    assert.equal(events('upload').length, 1);
    assert.equal(events('prompt').length, 0, 'rejected plan must block prompt');
    assert.equal(events('goal').length, 0);
    assert.equal(ui.homeInput.text, 'plan and goal');
    assert.equal(ui.homeInput.files[0], attachment);
    assert.equal(ui.homeInput.plan, true);
    assert.equal(ui.homeInput.appliedPlan, false);
    assert.equal(ui.homeInput.goal, 'finish');
    assert.equal(ui.sending, false);
    hooks.clear();
    hooks.set('getGoal', () => ({ ok: true, value: {
      id: 'g', revision: 1, phase: 'active', objective: 'finish', maxGoalRounds: 37
    } }));
    await ui.quickSend();
    assert.equal(events('create').length, 1);
    assert.equal(events('command').length, 2);
    assert.deepEqual(events('prompt')[0].parts.slice(1), ['file-2']);
    assert.equal(events('prompt')[0].parts[0], 'plan and goal\n\n目标：finish');
    assert.equal(api.activity.goalText, 'finish');
    assert.equal(api.activity.goalMaxRounds, 37, 'default goal budget must come from the host');
  }
  for (const offline of [false, true]) {
    const { ui, hooks, events, log } = make();
    ui.homeInput.edit('accepted first');
    Object.assign(ui.homeInput, { files: [file('one')], goal: 'keep for later', goalRounds: 3, plan: true });
    hooks.set('getGoal', () => ({ ok: true, value: undefined }));
    hooks.set('goal', () => {
      if (offline) throw Error('goal unavailable');
      return failure;
    });
    await ui.quickSend();
    assert.deepEqual(log.map(x => x.name).filter(x => ['upload', 'command', 'prompt', 'goal', 'open'].includes(x)),
      ['upload', 'command', 'prompt', 'goal', 'open'], 'goal failure must not suppress already accepted message');
    assert.equal(ui.homeInput.text, '', 'accepted prompt must be acknowledged even if goal creation fails');
    assert.equal(ui.homeInput.files.length, 0);
    assert.equal(ui.homeInput.plan, false);
    assert.equal(ui.homeInput.retrySession, '');
    assert.equal(ui.homeInput.goal, 'keep for later', 'failed goal remains editable');
    assert.equal(ui.homeInput.goalRounds, 3);
    assert.equal(ui.sending, false);
    assert.deepEqual(events('toast'), ['app.string.mobile_goal_unapplied']);
    assert.equal(events('prompt').length, 1, 'failed goal must not replay accepted prompt');
    assert.equal(events('prompt')[0].parts[0], 'accepted first\n\n目标：keep for later');
    assert.deepEqual(events('prompt')[0].parts.slice(1), ['file-1']);
    await nextTurn(); await nextTurn();
    assert.equal(events('prompt').length, 1, 'failed goal must not be auto resent');
    await ui.quickSend();
    assert.equal(events('create').length, 2, 'explicit send of retained goal-only draft creates a new session');
    assert.equal(events('prompt').length, 2);
    assert.equal(events('prompt')[1].parts[0], 'keep for later',
      'goal-only resend must show the retained goal once');
    assert.ok(!events('prompt')[1].parts[0].includes('accepted first'), 'accepted prompt must not replay');
    assert.deepEqual(events('prompt')[1].parts.slice(1), [], 'accepted attachments must not replay');
    assert.equal(events('goal').length, 2);
    assert.equal(events('goal')[1].request.objective, 'keep for later');
  }
  {
    const { ui, pause, events } = make();
    ui.homeInput.edit('initial');
    ui.homeInput.goal = 'initial objective';
    const release = pause('goal');
    const pending = ui.quickSend();
    await nextTurn();
    assert.equal(events('goal').length, 1);
    assert.equal(ui.homeInput.text, '', 'acknowledge before waiting for goal');
    ui.homeInput.edit('follow-up');
    ui.homeInput.goal = 'new objective';
    release();
    await pending;
    assert.equal(ui.homeInput.text, 'follow-up');
    assert.equal(ui.homeInput.goal, 'new objective', 'late success must not erase edited goal');
  }
  {
    const occurrences = (text, part) => text.split(part).length - 1;
    const order = (log, names) => log.map(call => call.name).filter(name => names.includes(name));
    {
      const { ui, api, events, log, hooks } = make();
      hooks.set('getGoal', () => ({ ok: true, value: {
        id: 'g', revision: 1, phase: 'active', objective: '整理季度数据', maxGoalRounds: 256
      } }));
      ui.homeInput.goal = '   ';
      assert.equal(ui.homeCanSend(), false, 'blank goal alone cannot send');
      ui.homeInput.goal = '';
      assert.equal(ui.homeCanSend(), false, 'empty home draft cannot send');
      ui.homeInput.goal = '整理季度数据';
      assert.equal(ui.homeCanSend(), true, 'home with only a goal can send');
      await ui.quickSend();
      const prompts = events('prompt');
      assert.equal(prompts.length, 1, 'goal-only home send sends one prompt');
      assert.equal(prompts[0].parts.length, 1, 'goal-only prompt carries no fake attachment');
      assert.equal(prompts[0].parts[0], '整理季度数据', 'goal-only prompt must show the goal once');
      assert.deepEqual(order(log, ['create', 'prompt', 'goal', 'open']), ['create', 'prompt', 'goal', 'open'],
        'goal-only home send must create, prompt, then create goal');
      assert.equal(events('goal')[0].request.objective, '整理季度数据');
      assert.equal(api.activity.goalText, '整理季度数据');
      assert.equal(api.activity.goalMaxRounds, 256);
      assert.equal(ui.homeInput.goal, '');
      assert.equal(ui.homeInput.text, '');
      assert.equal(ui.sending, false);
    }
    {
      const { ui, api, events, log } = make();
      const attachment = file('report.txt');
      ui.homeInput.edit('先检查附件内容');
      ui.homeInput.files = [attachment];
      ui.homeInput.goal = '整理季度数据';
      ui.homeInput.goalRounds = 2;
      await ui.quickSend();
      const prompts = events('prompt');
      assert.equal(prompts.length, 1);
      const text = prompts[0].parts[0];
      assert.equal(text, '先检查附件内容\n\n目标：整理季度数据');
      assert.deepEqual(prompts[0].parts.slice(1), ['file-1'], 'goal and instruction must keep the attachment receipt');
      assert.deepEqual(order(log, ['upload', 'prompt', 'goal', 'open']), ['upload', 'prompt', 'goal', 'open']);
      assert.equal(events('goal')[0].request.objective, '整理季度数据');
      assert.equal(events('goal')[0].request.maxGoalRounds, 2);
      assert.equal(ui.homeInput.text, '');
      assert.equal(ui.homeInput.goal, '');
      assert.equal(ui.homeInput.files.length, 0);
    }
    {
      const { ui, api, events, hooks } = make();
      hooks.set('getGoal', () => ({ ok: true, value: {
        id: 'g', revision: 1, phase: 'active', objective: '整理季度数据', maxGoalRounds: 256
      } }));
      ui.homeInput.edit('  整理季度数据  ');
      ui.homeInput.goal = '整理季度数据';
      await ui.quickSend();
      const prompts = events('prompt');
      assert.equal(prompts.length, 1);
      assert.equal(prompts[0].parts[0], '整理季度数据',
        'user input equal to goal must appear once');
      assert.equal(events('goal').length, 1);
      assert.equal(events('goal')[0].request.objective, '整理季度数据');
      assert.equal(api.activity.goalText, '整理季度数据');
    }
    {
      const { ui, api, hooks, pause, events, log } = make();
      const kept = file('only.txt');
      ui.homeInput.goal = '整理季度数据';
      ui.homeInput.files = [kept];
      assert.equal(ui.homeCanSend(), true, 'goal with attachment can send');
      hooks.set('upload', () => failure);
      await ui.quickSend();
      assert.equal(events('prompt').length, 0);
      assert.equal(events('goal').length, 0);
      assert.equal(ui.homeInput.goal, '整理季度数据', 'upload failure preserves goal');
      assert.equal(ui.homeInput.files[0], kept, 'upload failure preserves attachment');
      assert.equal(api.outboxList.length, 0);
      hooks.clear();
      const release = pause('prompt');
      const pending = ui.quickSend();
      await nextTurn();
      assert.equal(events('prompt').length, 1);
      assert.equal(events('goal').length, 0, 'goal must wait for prompt acceptance');
      const parts = events('prompt')[0].parts;
      assert.equal(parts[0], '整理季度数据', 'attachment-only prompt must show the goal once');
      assert.deepEqual(parts.slice(1), ['file-2'], 'attachment receipt survives goal-only send');
      release();
      await pending;
      assert.equal(events('goal').length, 1);
      assert.deepEqual(events('goal').map(x => x.request.objective), ['整理季度数据']);
      assert.deepEqual(order(log, ['upload', 'prompt', 'goal', 'open']),
        ['upload', 'upload', 'prompt', 'goal', 'open']);
      assert.equal(ui.homeInput.files.length, 0);
      assert.equal(ui.homeInput.goal, '');
    }
    {
      const { ui, events } = make();
      ui.homeInput.edit('普通消息');
      ui.homeInput.files = [file('a.txt')];
      await ui.quickSend();
      assert.deepEqual(events('prompt')[0].parts, ['普通消息', 'file-1'], 'plain home prompt must stay unchanged');
      assert.equal(events('goal').length, 0, 'plain home send must not create a goal');
    }
    {
      const { ui, api, hooks, events, log } = make();
      const kept = file('keep.txt');
      ui.homeInput.edit('先检查附件');
      ui.homeInput.files = [kept];
      ui.homeInput.goal = '整理季度数据';
      ui.homeInput.goalRounds = 5;
      hooks.set('prompt', () => { throw new Error('offline'); });
      await ui.quickSend();
      assert.equal(events('prompt').length, 1);
      assert.equal(events('goal').length, 0, 'failed prompt must not activate goal');
      assert.equal(events('open').length, 0);
      assert.equal(api.outboxList.length, 0, 'goal prompt must not auto enqueue');
      assert.equal(ui.sending, false);
      assert.equal(ui.homeInput.text, '先检查附件');
      assert.equal(ui.homeInput.files[0], kept);
      assert.equal(ui.homeInput.goal, '整理季度数据');
      assert.equal(ui.homeInput.goalRounds, 5);
      await nextTurn(); await nextTurn();
      assert.equal(events('prompt').length, 1, 'failed prompt must not be auto resent');
      hooks.clear();
      await ui.quickSend();
      assert.equal(events('prompt').length, 2);
      assert.equal(events('prompt')[1].key, events('prompt')[0].key, 'retry reuses idempotency key');
      assert.equal(events('create').length, 1, 'retry reuses the created session');
      assert.equal(events('prompt')[1].parts[0], '先检查附件\n\n目标：整理季度数据');
      assert.deepEqual(events('prompt')[1].parts.slice(1), ['file-2'], 'retry uploads fresh receipt');
      assert.equal(events('goal').length, 1);
      assert.equal(events('goal')[0].request.objective, '整理季度数据');
      assert.equal(events('goal')[0].request.maxGoalRounds, 5);
      assert.deepEqual(order(log, ['upload', 'prompt', 'goal', 'open']),
        ['upload', 'prompt', 'upload', 'prompt', 'goal', 'open']);
      assert.equal(ui.homeInput.text, '');
      assert.equal(ui.homeInput.files.length, 0);
      assert.equal(ui.homeInput.goal, '');
      assert.equal(ui.homeInput.goalRounds, 0);
    }
    {
      const { ui, hooks, events } = make();
      ui.homeInput.edit('先检查附件');
      ui.homeInput.goal = '整理季度数据';
      hooks.set('prompt', () => { throw new Error('offline'); });
      await ui.quickSend();
      const first = events('prompt')[0].key;
      ui.homeInput.edit('改看目录');
      hooks.clear();
      await ui.quickSend();
      assert.equal(events('prompt').length, 2);
      assert.notEqual(events('prompt')[1].key, first, 'edited instruction must change idempotency key');
      assert.equal(events('prompt')[1].parts[0], '改看目录\n\n目标：整理季度数据');
      assert.equal(events('goal').length, 1);
      ui.homeInput.edit('第二条消息');
      hooks.set('prompt', () => { throw new Error('offline'); });
      await ui.quickSend();
      const goalKey = events('prompt')[2].key;
      ui.homeGoalDraft = '新的目标';
      ui.goalRoundsDraft = '0';
      ui.submitHomeGoal();
      assert.equal(ui.homeInput.goal, '新的目标');
      hooks.clear();
      await ui.quickSend();
      assert.equal(events('prompt').length, 4);
      assert.notEqual(events('prompt')[3].key, goalKey, 'edited goal must change idempotency key');
      const last = events('prompt')[3];
      assert.equal(last.parts[0], '第二条消息\n\n目标：新的目标');
      assert.ok(!last.parts[0].includes('整理季度数据'), 'new goal prompt must not contain the old goal');
      assert.equal(events('goal').length, 2);
      assert.equal(events('goal')[1].request.objective, '新的目标');
    }
    {
      const { ui, api, events, changeHost } = make();
      const kept = file('offline.txt');
      ui.homeInput.edit('离线指令');
      ui.homeInput.files = [kept];
      ui.homeInput.goal = '离线目标';
      api.unaryReady = false;
      await ui.quickSend();
      assert.equal(events('prompt').length, 0, 'offline home send must not reach prompt');
      assert.equal(events('goal').length, 0);
      assert.equal(api.outboxList.length, 0, 'offline home goal draft must not auto queue');
      assert.equal(ui.homeInput.text, '离线指令');
      assert.equal(ui.homeInput.files[0], kept);
      assert.equal(ui.homeInput.goal, '离线目标');
      api.unaryReady = true;
      await nextTurn(); await nextTurn();
      assert.equal(events('prompt').length, 0, 'reconnect must not auto resend home goal draft');
      changeHost('remote');
      assert.equal(ui.homeInput.text, '', 'remote host starts with empty draft');
      changeHost('');
      assert.equal(ui.homeInput.text, '离线指令', 'offline draft must stay on original host');
      assert.equal(ui.homeInput.goal, '离线目标');
      await nextTurn();
      assert.equal(events('prompt').length, 0, 'switching hosts must not auto resend');
      await ui.quickSend();
      assert.equal(events('prompt').length, 1, 'quick send after host switch must reach prompt without preset rejection');
      assert.equal(events('prompt')[0].parts[0], '离线指令\n\n目标：离线目标');
      assert.equal(events('goal').length, 1);
      assert.equal(events('goal')[0].request.objective, '离线目标');
    }
    {
      const { ui, api, pause, events, changeHost } = make();
      ui.homeInput.edit('本地指令');
      ui.homeInput.goal = '本地目标';
      const release = pause('prompt');
      const pending = ui.quickSend();
      await nextTurn();
      assert.equal(events('prompt').length, 1);
      changeHost('remote');
      ui.homeInput.edit('远端指令');
      ui.homeInput.goal = '远端目标';
      release();
      await pending;
      assert.equal(events('prompt').length, 1, 'late prompt reply must not auto resend');
      assert.equal(events('goal').length, 0, 'late prompt reply must not create goal on another host');
      assert.equal(events('open').length, 0, 'late reply must not open session on another host');
      assert.equal(ui.homeInput.text, '远端指令', 'late reply must not clear another host draft');
      assert.equal(ui.homeInput.goal, '远端目标', 'late reply must not clear another host goal');
      assert.equal(ui.sending, false);
      await nextTurn();
      assert.equal(events('prompt').length, 1, 'late accepted reply must not trigger retry');
      assert.equal(api.selectedSessionId, '', 'remote selection must stay untouched');
    }
    {
      const { ui, pause, events } = make();
      ui.homeInput.edit('迟到指令');
      ui.homeInput.goal = '迟到目标';
      const release = pause('prompt');
      const pending = ui.quickSend();
      await nextTurn();
      ui.homeInput.edit('新指令');
      release();
      await pending;
      assert.equal(events('prompt').length, 1, 'late reply after edit must not auto resend');
      assert.equal(ui.homeInput.text, '新指令', 'late reply after edit must preserve edited text');
      assert.equal(events('goal').length, 1, 'late reply still activates the original goal once');
      assert.equal(events('goal')[0].request.objective, '迟到目标');
    }
  }
  {
    const { ui, hooks, events } = make();
    ui.homeInput.edit('retry');
    hooks.set('prompt', () => { throw new Error('offline'); });
    await ui.quickSend();
    assert.equal(ui.sending, false);
    assert.equal(ui.homeInput.text, 'retry');
    await ui.quickSend();
    const first = events('prompt')[0].key;
    assert.ok(first, 'new prompt needs an id');
    assert.equal(events('prompt')[1].key, first, 'ambiguous failure needs the same request id');
    ui.homeInput.edit('different');
    hooks.clear();
    await ui.quickSend();
    assert.notEqual(events('prompt')[2].key, first, 'edited draft must not reuse request id');
    assert.equal(ui.homeInput.text, '');
    assert.equal(events('create').length, 1);
  }
  for (const acrossHost of [true, false]) {
    const { api, pause, changeHost, select } = make();
    const finish = pause('upload');
    const pending = api.attachLocalFile('a', 'YQ==', 1, 'text/plain');
    if (acrossHost) changeHost('remote');
    select(acrossHost ? 'A' : 'B');
    finish();
    assert.equal((await pending).ok, false, 'late attachment accepted');
    assert.equal(api.attachmentList.length, 0);
  }
  {
    const { api, ui, select, events, changeHost } = make();
    api.unaryReady = false;
    ui.sessionInput.edit('offline A');
    await ui.sendDraft();
    assert.equal(ui.sessionInput.text, '');
    assert.equal(api.outboxList.length, 1);
    assert.equal(await api.sendPreparedPrompt('A', 'home', [], api.newPromptId()), false);
    assert.equal(api.outboxList.length, 1, 'home must not enqueue in addition to retry');
    changeHost('remote');
    api.unaryReady = true;
    await api.flushOutbox();
    assert.equal(events('prompt').length, 0, 'outbox crossed hosts');
    changeHost('');
    select('B');
    api.attachmentList = [{ receiptId: 'B only' }];
    await api.flushOutbox();
    assert.equal(api.outboxList.length, 0);
    assert.equal(events('prompt')[0].sid, 'A');
    assert.deepEqual(events('prompt')[0].parts, ['offline A'], 'offline text leaked receipts');
    assert.equal(api.attachmentList[0].receiptId, 'B only');
    assert.equal(api.running, false);
  }
  {
    // A reconnect can start a second flush before the first host's reply arrives.
    const { api, changeHost, select, pause, events } = make();
    api.unaryReady = false;
    await api.sendPrompt('first');
    await api.sendPrompt('second');
    api.unaryReady = true;
    const oldAck = pause('prompt');
    const oldFlush = api.flushOutbox();
    changeHost('other');
    changeHost('');
    select('A');
    const newAck = pause('prompt');
    const newFlush = api.flushOutbox();
    oldAck();
    newAck();
    await Promise.all([oldFlush, newFlush]);
    const requests = events('prompt');
    assert.ok(requests.some(x => x.parts[0] === 'second'), 'late outbox ack discarded the next message');
    assert.equal(new Set(requests.map(x => x.key)).size, 2, 'retries must reuse request ids');
    assert.equal(api.outboxList.length, 0);
  }
  {
    const { api, events, pause } = make();
    assert.equal(api.running, false);
    const release = pause('prompt');
    const pending = api.sendPrompt('normal first');
    await nextTurn();
    assert.equal(events('prompt').length, 1);
    release();
    assert.equal(await pending, true);
    assert.equal(api.running, true);
    assert.equal(api.runWatchTimer, 1);
    assert.equal(api.runWatchStarts, 1);
    assert.equal(api.runAnchor, 'normal first');
    assert.equal(api.turnSettling, false);
  }
  for (const steer of [false, true]) {
    const { api, events, pause } = make();
    api.running = true;
    api.runGeneration = 4;
    api.runAnchor = 'current turn';
    api.runBaselineId = 'base-id';
    api.runWatchTicks = 7;
    api.startRunWatch();
    const starts = api.runWatchStarts;
    const release = pause('prompt');
    const pending = api.sendPrompt(steer ? 'steer later' : 'queue later', steer);
    await nextTurn();
    assert.equal(events('prompt').at(-1).mode, steer ? 'steer' : 'queue');
    api.running = false;
    api.turnSettling = true;
    api.stopRunWatch();
    release();
    assert.equal(await pending, true);
    assert.equal(api.running, false);
    assert.equal(api.turnSettling, true);
    assert.equal(api.runAnchor, 'current turn');
    assert.equal(api.runBaselineId, 'base-id');
    assert.equal(api.runWatchTicks, 7);
    assert.equal(api.runWatchStarts, starts);
    assert.equal(api.runWatchTimer, -1);
  }
  {
    const { api, pause } = make();
    api.running = true;
    api.runAnchor = 'first turn';
    const release = pause('prompt');
    const pending = api.sendPrompt('queued before next');
    await nextTurn();
    api.running = false;
    api.turnSettling = false;
    api.captureRunStart('next turn');
    api.running = true;
    api.runAnchor = 'next turn';
    api.runBaselineId = 'next-base';
    api.runWatchTicks = 3;
    api.startRunWatch();
    const starts = api.runWatchStarts;
    release();
    assert.equal(await pending, true);
    assert.equal(api.running, true);
    assert.equal(api.runAnchor, 'next turn');
    assert.equal(api.runBaselineId, 'next-base');
    assert.equal(api.runWatchTicks, 3);
    assert.equal(api.runWatchStarts, starts);
  }
  for (const stillRunning of [true, false]) {
    const { api, pause } = make();
    const release = pause('prompt');
    const pending = api.sendPrompt('stale first');
    await nextTurn();
    api.captureRunStart('');
    api.running = true;
    api.runAnchor = 'event turn';
    api.runBaselineId = 'event-base';
    api.runWatchTicks = 2;
    const starts = api.runWatchStarts;
    if (!stillRunning) {
      api.running = false;
      api.turnSettling = true;
      api.stopRunWatch();
    }
    release();
    assert.equal(await pending, true);
    assert.equal(api.running, stillRunning);
    assert.equal(api.runAnchor, 'event turn');
    assert.equal(api.runBaselineId, 'event-base');
    assert.equal(api.runWatchTicks, 2);
    assert.equal(api.runWatchStarts, starts);
  }
  for (const boundary of ['session', 'roundtrip', 'connection']) {
    const { api, pause, select } = make();
    const release = pause('prompt');
    const pending = api.sendPrompt('old state');
    await nextTurn();
    if (boundary === 'session') select('B');
    if (boundary === 'roundtrip') { select('B'); select('A'); }
    if (boundary === 'connection') api.connectionEpoch++;
    api.running = false;
    api.turnSettling = true;
    api.runAnchor = 'new state';
    api.runBaselineId = 'new-base';
    api.runWatchTicks = 5;
    const starts = api.runWatchStarts;
    const run = api.runGeneration;
    release();
    assert.equal(await pending, true);
    assert.equal(api.running, false);
    assert.equal(api.turnSettling, true);
    assert.equal(api.runAnchor, 'new state');
    assert.equal(api.runBaselineId, 'new-base');
    assert.equal(api.runWatchTicks, 5);
    assert.equal(api.runWatchStarts, starts);
    assert.equal(api.runGeneration, run);
  }
  {
    const { api, events, pause } = make();
    api.mobileAttachmentScoped = true;
    const submitted = { receiptId: 'receipt-old', name: 'a.txt', bytes: 1, mediaType: 'text/plain' };
    const later = { receiptId: 'receipt-new', name: 'b.txt', bytes: 1, mediaType: 'text/plain' };
    api.attachmentList = [submitted];
    api.running = true;
    api.runAnchor = 'running turn';
    api.runWatchTicks = 4;
    api.startRunWatch();
    const starts = api.runWatchStarts;
    const release = pause('prompt');
    const pending = api.sendPrompt('with delayed receipt');
    await nextTurn();
    assert.deepEqual(events('prompt').at(-1).parts, ['with delayed receipt', 'receipt-old']);
    api.attachmentList = [submitted, later];
    api.running = false;
    api.turnSettling = true;
    api.stopRunWatch();
    release();
    assert.equal(await pending, true);
    assert.deepEqual(api.attachmentList, [later], 'delayed attachment receipt consumes only submitted files');
    assert.equal(api.running, false);
    assert.equal(api.turnSettling, true);
    assert.equal(api.runAnchor, 'running turn');
    assert.equal(api.runWatchTicks, 4);
    assert.equal(api.runWatchStarts, starts);
  }
  {
    const { api, events, pause } = make();
    api.selectedSubagentParentId = 'parent';
    api.selectedSubagentMode = 'continuable';
    const release = pause('subagentPrompt');
    const pending = api.sendPrompt('child first');
    await nextTurn();
    assert.equal(events('subagentPrompt')[0].mode, 'queue');
    release();
    assert.equal(await pending, true);
    assert.equal(api.running, true);
    assert.equal(api.runWatchStarts, 1);
    assert.equal(api.runAnchor, 'child first');
  }
  for (const steer of [false, true]) {
    const { api, events, pause } = make();
    api.selectedSubagentParentId = 'parent';
    api.selectedSubagentMode = 'continuable';
    api.running = true;
    api.runAnchor = 'child current';
    api.runBaselineId = 'child-base';
    api.runWatchTicks = 6;
    api.followLastSeq = 9;
    api.startRunWatch();
    const starts = api.runWatchStarts;
    const release = pause('subagentPrompt');
    const pending = api.sendPrompt(steer ? 'child steer' : 'child queue', steer);
    await nextTurn();
    assert.equal(events('subagentPrompt').at(-1).mode, steer ? 'steer' : 'queue');
    api.running = false;
    api.turnSettling = true;
    api.stopRunWatch();
    release();
    assert.equal(await pending, true);
    assert.equal(api.running, false);
    assert.equal(api.turnSettling, true);
    assert.equal(api.runAnchor, 'child current');
    assert.equal(api.runBaselineId, 'child-base');
    assert.equal(api.runWatchTicks, 6);
    assert.equal(api.runWatchStarts, starts);
  }
  {
    const { api, pause } = make();
    api.selectedSubagentParentId = 'parent';
    api.selectedSubagentMode = 'continuable';
    const release = pause('subagentPrompt');
    const pending = api.sendPrompt('child old');
    await nextTurn();
    api.connectionEpoch++;
    api.running = false;
    api.turnSettling = true;
    api.runAnchor = 'child new';
    api.runBaselineId = 'new-base';
    api.runWatchTicks = 2;
    const starts = api.runWatchStarts;
    release();
    assert.equal(await pending, true);
    assert.equal(api.running, false);
    assert.equal(api.turnSettling, true);
    assert.equal(api.runAnchor, 'child new');
    assert.equal(api.runBaselineId, 'new-base');
    assert.equal(api.runWatchTicks, 2);
    assert.equal(api.runWatchStarts, starts);
  }

  {
    const { ui, events } = make();
    assert.equal(ui.agentPresetSheetSelected(), '', 'home preset sheet must default to host default');
    ui.openHomeAgentPresetSheet();
    assert.equal(ui.agentPresetDraft, ui.homeInput, 'home preset sheet must bind the home draft');
    assert.equal(ui.sheet, 'agentPreset', 'home preset sheet must open locally');
    assert.equal(events('refreshPresets').length, 1, 'home preset sheet may refresh roster without default write');
    ui.pickHomeAgentPreset('ptc');
    assert.equal(ui.homeInput.agentPreset, 'ptc', 'home preset pick must update this draft selection');
    assert.equal(ui.sheet, '', 'home preset pick must close its sheet');
    assert.equal(new classes.MobileHomeDraft().agentPreset, '', 'home preset pick must not pollute new drafts');
    assert.equal(events('create').length + events('prompt').length, 0, 'home preset pick must not send');

    ui.openHomeAgentPresetSheet();
    ui.connectGeneration++;
    ui.pickHomeAgentPreset('chat');
    assert.equal(ui.homeInput.agentPreset, 'ptc', 'stale generation preset pick must not change draft');
    ui.closeSheet();
    const staleDraft = ui.homeInput;
    ui.openHomeAgentPresetSheet();
    ui.homeInput = new classes.MobileHomeDraft();
    ui.pickHomeAgentPreset('chat');
    assert.equal(ui.homeInput.agentPreset, '', 'replaced home draft preset pick must not leak');
    assert.equal(staleDraft.agentPreset, 'ptc', 'replaced home draft preset pick must keep old draft');
    ui.homeInput = staleDraft;
    ui.closeSheet();

    ui.openHomeAgentPresetSheet();
    ui.sending = true;
    ui.pickHomeAgentPreset('chat');
    assert.equal(ui.homeInput.agentPreset, 'ptc', 'preset pick must be ignored while sending');
    ui.clearHomeAgentPreset();
    assert.equal(ui.homeInput.agentPreset, 'ptc', 'preset clear must be ignored while sending');
    ui.sending = false;
    ui.clearHomeAgentPreset();
    assert.equal(ui.homeInput.agentPreset, '', 'preset clear must restore default selection');
  }
  {
    const { api, events, hooks } = make();
    assert.equal(new classes.MobileHomeDraft().agentPreset, '', 'home agent preset must default to empty');
    assert.equal(api.selectedSessionId, 'A');
    const hostDefault = await api.createSession();
    assert.equal(hostDefault, 'new-1', 'default preset create must keep old behavior');
    const blank = await api.createSession('');
    assert.equal(blank, 'new-2', 'empty preset create must keep old behavior');
    const custom = await api.createSession('ptc');
    assert.equal(custom, 'new-3', 'custom preset create must accept matching reply');
    const creates = events('create');
    assert.equal(creates.length, 3, 'preset creates must reach the create endpoint');
    assert.ok(!Object.hasOwn(creates[0], 'agentPreset'), 'unselected preset must not send agentPreset');
    assert.ok(!Object.hasOwn(creates[1], 'agentPreset'), 'empty preset must not send agentPreset');
    assert.equal(creates[2].agentPreset, 'ptc', 'custom preset create must carry agentPreset');
    assert.equal(creates[2].workspaceId, undefined, 'custom preset create must not invent workspaceId');
    assert.equal(creates[2].cwd, undefined, 'custom preset create must not invent cwd');

    hooks.set('create', () => ({ ok: true, value: { sessionId: 'host-default-1', agentPreset: 'standard' } }));
    const echoedDefault = await api.createSession();
    assert.equal(echoedDefault, 'host-default-1', 'host default preset reply must not break default create');
    hooks.delete('create');
  }
  for (const [label, prepare] of [
    ['unloaded', api => { api.presetRows = []; }],
    ['broken', api => { api.presetRows = [{ id: 'ptc', name: '', description: '', isDefault: false, broken: true }]; }],
    ['stale-host', api => { api.presetHost = -1; }]
  ]) {
    const { api, events } = make();
    prepare(api);
    const created = await api.createSession('ptc');
    assert.equal(created, undefined, label + ' preset must be rejected before create');
    assert.equal(events('create').length, 0, label + ' preset must not call create endpoint');
    assert.ok(api.lastError.length > 0, label + ' preset rejection must report an error');
  }
  for (const [label, reply] of [
    ['mismatch', { ok: true, value: { sessionId: 'wrong-preset', agentPreset: 'chat' } }],
    ['missing', { ok: true, value: { sessionId: 'missing-preset' } }],
    ['empty', { ok: true, value: { sessionId: 'empty-preset', agentPreset: '' } }]
  ]) {
    const { api, events, hooks } = make();
    hooks.set('create', () => reply);
    const before = api.selectedSessionId;
    const created = await api.createSession('ptc');
    assert.equal(created, undefined, 'custom preset reply ' + label + ' must be rejected');
    assert.equal(api.selectedSessionId, before, label + ' preset reply must not switch session');
    assert.ok(api.lastError.length > 0, label + ' preset reply must report an error');
    assert.equal(events('prompt').length + events('open').length, 0,
      label + ' preset reply must not send or open');
  }
  {
    const { ui, api, events } = make();
    assert.equal(ui.homeInput.agentPreset, '', 'home draft preset must default to empty');
    ui.homeInput.agentPreset = 'ptc';
    assert.equal(ui.homeInput.agentPreset, 'ptc', 'home draft preset must follow this selection');
    assert.equal(new classes.MobileHomeDraft().agentPreset, '', 'preset selection must not pollute new drafts');
    ui.homeInput.edit('custom preset message');
    ui.homeInput.files = [file('one')];
    await ui.quickSend();
    const creates = events('create');
    assert.equal(creates.length, 1, 'custom preset home send must create one session');
    assert.equal(creates[0].agentPreset, 'ptc', 'home custom preset must be sent at creation');
    assert.equal(events('prompt').length, 1, 'custom preset home send must reach prompt');
    assert.equal(events('open')[0], 'new-1', 'custom preset send must open the created session');
    assert.equal(ui.homeInput.text, '', 'accepted preset send must clear text');
    assert.equal(ui.homeInput.agentPreset, '', 'successful preset send must reset custom preset for next session');
    assert.equal(ui.homeInput.files.length, 0, 'accepted preset send must consume files');
    assert.equal(api.selectedSessionId, 'new-1', 'preset send must stay on the created session');

    ui.homeInput.edit('next default message');
    await ui.quickSend();
    const nextCreates = events('create');
    assert.equal(nextCreates.length, 2, 'next home send must create its own session');
    assert.ok(!Object.hasOwn(nextCreates[1], 'agentPreset'),
      'next new session after preset success must use default behavior without agentPreset');
    assert.equal(events('prompt').length, 2, 'next default send must still reach prompt');
    assert.equal(events('prompt')[1].parts[0], 'next default message', 'next default message must stay intact');
  }
  for (const [label, reply] of [
    ['rpc', failure],
    ['mismatch', { ok: true, value: { sessionId: 'wrong-home-preset', agentPreset: 'chat' } }],
    ['missing', { ok: true, value: { sessionId: 'missing-home-preset' } }]
  ]) {
    const { ui, api, hooks, events } = make();
    const kept = file('keep');
    ui.homeInput.edit('keep custom draft');
    ui.homeInput.files = [kept];
    ui.homeInput.agentPreset = 'ptc';
    hooks.set('create', () => reply);
    await ui.quickSend();
    assert.equal(ui.homeInput.text, 'keep custom draft', label + ' preset failure must keep draft text');
    assert.equal(ui.homeInput.agentPreset, 'ptc', label + ' preset failure must keep preset selection');
    assert.equal(ui.homeInput.files.length, 1, label + ' preset failure must keep files');
    assert.equal(ui.homeInput.files[0], kept, label + ' preset failure must keep the same file');
    assert.equal(events('prompt').length + events('open').length, 0, label + ' preset failure must not send');
    assert.equal(api.selectedSessionId, 'A', label + ' preset failure must not switch session');
    assert.equal(api.outboxList.length, 0, label + ' preset failure must not enqueue');
    assert.equal(ui.sending, false, label + ' preset failure must settle sending');
    assert.ok(ui.notice.length > 0, label + ' preset failure must show a notice');
    hooks.clear();
    await ui.quickSend();
    assert.equal(events('create').length, 2, label + ' preset retry must create again');
    assert.equal(events('create')[1].agentPreset, 'ptc', label + ' preset retry must keep requested preset');
    assert.equal(events('prompt').length, 1, label + ' preset retry must send accepted prompt');
    assert.equal(ui.homeInput.text, '', label + ' preset retry success must clear text');
    assert.equal(ui.homeInput.agentPreset, '', label + ' preset retry success must reset custom preset');
  }
  {
    const { ui, hooks, events } = make();
    ui.homeInput.edit('retry same preset');
    ui.homeInput.agentPreset = 'ptc';
    hooks.set('prompt', () => failure);
    await ui.quickSend();
    assert.equal(events('create').length, 1, 'preset retry setup must create once');
    assert.equal(ui.homeInput.agentPreset, 'ptc', 'prompt failure must keep preset selection');
    hooks.clear();
    await ui.quickSend();
    assert.equal(events('create').length, 1, 'same preset retry must reuse created session');
    assert.equal(events('prompt').length, 2, 'same preset retry must resend prompt');
    assert.equal(events('prompt')[1].sid, events('prompt')[0].sid, 'same preset retry must keep session id');
    assert.equal(ui.homeInput.agentPreset, '', 'same preset retry success must reset preset selection');
  }
  for (const next of ['chat', '']) {
    const { ui, hooks, events } = make();
    ui.homeInput.edit('change preset retry');
    ui.homeInput.agentPreset = 'ptc';
    hooks.set('prompt', () => failure);
    await ui.quickSend();
    ui.homeInput.agentPreset = next;
    hooks.clear();
    await ui.quickSend();
    assert.equal(events('create').length, 2, next + ' preset change retry must create a new session');
    if (next.length > 0) {
      assert.equal(events('create')[1].agentPreset, next, next + ' preset change retry must send new preset');
    } else {
      assert.ok(!Object.hasOwn(events('create')[1], 'agentPreset'),
        'preset cleared retry must use default behavior without agentPreset');
    }
    assert.equal(events('prompt').length, 2, next + ' preset change retry must send prompt');
    assert.notEqual(events('prompt')[1].sid, events('prompt')[0].sid,
      next + ' preset change retry must use the new session');
    assert.equal(ui.homeInput.agentPreset, '', next + ' preset change retry success must reset preset');
  }
  {
    const { ui, api, pause, events, select } = make();
    ui.homeInput.edit('switch during preset create');
    ui.homeInput.agentPreset = 'ptc';
    const release = pause('create');
    const pending = ui.quickSend();
    await nextTurn();
    assert.equal(events('create').length, 1, 'preset create must start before session switch');
    assert.equal(events('create')[0].agentPreset, 'ptc', 'preset must be sent before session switch');
    select('B');
    release();
    await pending;
    assert.equal(api.selectedSessionId, 'B', 'switching session during preset create must keep B');
    assert.equal(events('prompt').length, 0, 'switching session during preset create must not mis-send');
    assert.equal(events('open').length, 0, 'switching session during preset create must not open');
    assert.equal(ui.homeInput.text, 'switch during preset create', 'session switch must keep preset draft text');
    assert.equal(ui.homeInput.agentPreset, 'ptc', 'session switch must keep preset draft selection');
    assert.equal(ui.sending, false, 'session switch preset create must settle sending');
  }
  {
    const { ui, api, pause, events, changeHost } = make();
    ui.homeInput.edit('host preset draft');
    ui.homeInput.agentPreset = 'ptc';
    const release = pause('create');
    const pending = ui.quickSend();
    await nextTurn();
    changeHost('remote');
    assert.equal(ui.homeInput.agentPreset, '', 'new host home draft must default to no preset');
    assert.equal(ui.homeInput.text, '', 'new host home draft must not inherit preset draft text');
    release();
    await pending;
    assert.equal(events('prompt').length, 0, 'host switch during preset create must not mis-send');
    assert.equal(events('model').length, 0, 'host switch during preset create must stop before model');
    assert.equal(ui.homeInput.text, '', 'host switch must not pollute remote home draft text');
    assert.equal(ui.homeInput.agentPreset, '', 'host switch must not leak preset to remote home draft');
    assert.equal(api.sessions?.length ?? 0, 0, 'late preset create from old host must not update sessions');
    changeHost('');
    assert.equal(ui.homeInput.text, 'host preset draft', 'original host preset draft text must survive');
    assert.equal(ui.homeInput.agentPreset, 'ptc', 'original host preset draft selection must survive');
  }
  {
    const liveBusy = defaultSteer => {
      const f = make();
      const { ui, api } = f;
      ui.detailOpen = true;
      ui.busySendSteers = () => defaultSteer;
      api.running = true;
      api.unaryReady = true;
      api.runAnchor = 'live busy turn';
      api.runBaselineId = 'live-base';
      api.runWatchTicks = 3;
      api.mobileAttachmentScoped = true;
      Object.assign(ui.snap, { phase: 'live', running: true, connected: true });
      return f;
    };
    const receipt = id => ({ receiptId: id, name: id + '.txt', bytes: 1, mediaType: 'text/plain' });
    const send = async (ui, text, ...args) => {
      ui.sessionInput.edit(text);
      await ui.sendDraft(...args);
    };
    for (const [label, defaultSteer, args, expected] of [
      ['default queue', false, [], 'queue'],
      ['default steer', true, [], 'steer'],
      ['forced queue against default steer', true, [false], 'queue'],
      ['forced steer against default queue', false, [true], 'steer']
    ]) {
      const { ui, api, events } = liveBusy(defaultSteer);
      const attached = receipt('attach-' + expected + (args.length > 0 ? '-forced' : '-default'));
      api.attachmentList = [attached];
      await send(ui, 'busy ' + label, ...args);
      assert.equal(events('prompt').length, 1, label + ' must send one prompt');
      const request = events('prompt')[0];
      assert.equal(request.mode, expected, label + ' must use ' + expected);
      assert.ok(request.parts[0].includes('busy ' + label), label + ' must keep prompt text');
      assert.ok(request.parts.includes(attached.receiptId), label + ' must carry attachment receipt');
      assert.equal(api.running, true, label + ' must keep live running turn');
      assert.equal(ui.sending, false, label + ' must release send lock');
      assert.equal(ui.sessionInput.text, '', label + ' accepted send must clear draft');
    }
    for (const [label, defaultSteer, forced, expected] of [
      ['forced queue then normal send', true, false, 'steer'],
      ['forced steer then normal send', false, true, 'queue']
    ]) {
      const { ui, api, events } = liveBusy(defaultSteer);
      await send(ui, 'first ' + label, forced);
      assert.equal(events('prompt').length, 1, label + ' override must send once');
      assert.equal(events('prompt')[0].mode, forced ? 'steer' : 'queue', label + ' override must use forced mode');
      await send(ui, 'second ' + label);
      assert.equal(events('prompt').length, 2, label + ' normal follow-up must send once');
      assert.equal(events('prompt')[1].mode, expected, label + ' must return to default mode');
      assert.ok(events('prompt')[1].parts[0].includes('second ' + label), label + ' follow-up must keep prompt text');
      assert.equal(api.running, true, label + ' must stay running');
      assert.equal(ui.sending, false, label + ' must release lock between sends');
      assert.equal(ui.sessionInput.text, '', label + ' follow-up success must clear draft');
    }
    for (const [label, defaultSteer, forced, expected] of [
      ['forced queue failure', true, false, 'queue'],
      ['forced steer failure', false, true, 'steer']
    ]) {
      const { ui, api, events, hooks } = liveBusy(defaultSteer);
      const attached = receipt('retain-' + expected);
      api.attachmentList = [attached];
      hooks.set('prompt', () => failure);
      await send(ui, 'keep ' + label, forced);
      assert.equal(events('prompt').length, 1, label + ' must attempt once');
      assert.equal(events('prompt')[0].mode, expected, label + ' must keep override mode');
      assert.deepEqual(Array.from(events('prompt')[0].parts.slice(1)), [attached.receiptId],
        label + ' must include attachment receipt');
      assert.equal(ui.sessionInput.text, 'keep ' + label, label + ' must preserve draft text');
      assert.equal(api.attachmentList.length, 1, label + ' must retain attachment');
      assert.equal(api.attachmentList[0], attached, label + ' must retain same attachment');
      assert.equal(ui.sending, false, label + ' must release send lock');
      assert.equal(api.running, true, label + ' must keep running turn');
      assert.ok(ui.notice.length > 0, label + ' must report send failure');
      hooks.clear();
      await ui.sendDraft();
      assert.equal(events('prompt').length, 2, label + ' retry must send once');
      assert.equal(events('prompt')[1].mode, defaultSteer ? 'steer' : 'queue',
        label + ' retry normal send must follow default');
      assert.deepEqual(Array.from(events('prompt')[1].parts.slice(1)), [attached.receiptId],
        label + ' retry must keep attachment receipt');
      assert.equal(ui.sessionInput.text, '', label + ' retry success must clear draft');
    }
  }
}

await verify(mobile, hub);
if (process.argv.includes('--self-test')) {
  const mutateMethod = (source, name, pattern, replacement, label) => {
    const original = method(source, name);
    const changed = original.replace(pattern, replacement);
    assert.notEqual(changed, original, 'missing preset mutant ' + label);
    return source.replace(original, () => changed);
  };
  const presetDefault = mobile.replace(/agentPreset:\s*string\s*=\s*'';/, "agentPreset: string = 'standard';");
  assert.notEqual(presetDefault, mobile, 'missing preset default mutant');
  await assert.rejects(verify(presetDefault, hub), /preset/);
  await assert.rejects(verify(mutateMethod(mobile, 'submitHome', /this\.hub\.createSession\([^)\n]*\)/, 'this.hub.createSession()', 'create argument'), hub), /preset/);
  await assert.rejects(verify(mutateMethod(mobile, 'submitHome', /(input|this\.homeInput)\.agentPreset = '';/, '$1.agentPreset = $1.agentPreset;', 'success reset'), hub), /preset/);
  await assert.rejects(verify(mutateMethod(mobile, 'submitHome', /(this\.hub\.createSession\([^\n]*\);)/, "$1\n      input.agentPreset = '';", 'failure preserve'), hub), /preset/);
  await assert.rejects(verify(mobile, mutateMethod(hub, 'createSession', /inner\['agentPreset'\]\s*=\s*[^;]+;/, '', 'request payload')), /preset/);
  await assert.rejects(verify(mobile, mutateMethod(hub, 'createSession', /get(?:String|Field)\([^,\n]+,\s*'agentPreset'\)/g, 'agentPreset', 'reply validation')), /preset/);
  await assert.rejects(verify(mobile, mutateMethod(hub, 'createSession', /const inner: Record<string, Object> = \{\};/, "const inner: Record<string, Object> = {};\n    inner['agentPreset'] = agentPreset;", 'default isolation')), /preset/);
  await assert.rejects(verify(mobile, mutateMethod(hub, 'createSession', /if \(requested\.length > 0\) \{\n      let available/, 'if (false) {\n      let available', 'preset availability')), /preset/);
  await assert.rejects(verify(mutateMethod(mobile, 'submitHome', /input\.createdAgentPreset !== agentPreset/, 'false', 'changed preset retry'), hub), /preset/);
  const ignoreCreateSelection = hub.replace('selection !== this.selectedSessionId', 'false');
  assert.notEqual(ignoreCreateSelection, hub, 'missing create selection mutant');
  await assert.rejects(verify(mobile, ignoreCreateSelection), /late selection|preset/);
  for (const [from, to] of [
    ['this.active && this.detailOpen && !this.connectBusy && !this.dictationActive()', 'this.active'],
    ['this.composerKey !== this.commandSheetKey', 'false'],
    ["this.sessionInput.edit(`${cmd.name} ${draft}`);", "this.sessionInput.edit(`${cmd.name} `);"],
    ['const end: number = trimmed.search(/\\s/);', "const end: number = trimmed.indexOf(' ');"],
    ['hasAttachments && !command.acceptsAttachments', 'false'],
    ['latest.commandsFor !== sid', 'false'],
    ['input !== this.sessionInput || input.version !== version', 'input !== this.sessionInput'],
    ['chosen !== undefined && chosen.name === this.commandToken(text)', 'false'],
    ["token === '/model'", 'false'],
    ["token === '/反馈'", 'false'],
    ["cmd?.definitionId === '@deepseek-ai/dsh-permission-presets'", 'false'],
    ['typed.length > this.commandToken(typed).length', 'false'],
    ["if (local === 'feedback')", 'if (false)'],
    ['this.feedbackDraftVersion === this.sessionInput.version', 'true'],
    ['this.hub.terminalHostRevision() === this.actionHost && this.selectedFeedback', 'this.selectedFeedback'],
    ["if (typed && local !== 'file' && snapshot.attachments.length > 0)", 'if (false)'],
    ["private dismissHistoryImage(): void {\n    if (this.sheet === 'historyImage') {", "private dismissHistoryImage(): void {\n    if (true) {"],
    ["this.historyImageTicket++;\n    this.historyImageFile = undefined;", "this.historyImageTicket += 0;\n    this.historyImageFile = undefined;"],
    ['const docs: string[] = documents ?? [];', 'const docs: string[] = [];'],
    ['const count: number = Math.max(copies.length, docs.length);', 'const count: number = copies.length;'],
    ['this.safeWorkspaceDocument(docs[i])', "docs[i] ?? ''"],
    ["if (part.length === 0 || part.startsWith('.') || part.trim() !== part || part.endsWith('.')) {",
      'if (part.length === 0) {'],
    ['\\u0000-\\u001f', ''],
    ["if (ext !== 'doc' && ext !== 'ppt' && ext !== 'docx' && ext !== 'xlsx' && ext !== 'pptx' && ext !== 'pdf' && ext !== 'csv' && ext !== 'tsv') {", 'if (false) {'],
    ["$r('app.string.mobile_workspace_document_ref').id, i + 1,",
      "$r('app.string.mobile_workspace_document_ref').id, i,"],
    ["this.composerHost.length === 0 && this.activeHostId.length === 0 ? file.workspaceDocument ?? '' : ''",
      "file.workspaceDocument ?? ''"],
    ["this.documentPrompt(text.length > 0 ? text : '请查看附件', copies, documents, localNames)",
      "this.documentPrompt(text.length > 0 ? text : '请查看附件', copies)"],
    ['if (/^DSHM-[A-Za-z0-9-]{8,64}\\.(pdf|docx?|xlsx|pptx?|csv|tsv)$/.test(name)) {', 'if (name.length > 0) {'],
    ['const rows: SkillRow[] = await this.hub.mobileSkills();', 'const rows: SkillRow[] = this.snap.skills ?? [];'],
    ['const skills: SkillRow[] = await this.availableSkills();', 'const skills: SkillRow[] = [];'],
    ['if (ticket !== this.suggestionTicket || !this.conversationComposerFocused) {', 'if (ticket !== this.suggestionTicket) {'],
    ['if (!this.slashSuggestionContextCurrent(ticket, draft, version, start, end, query, ownerKey, ownerHost, generation)) {', 'if (false) {'],
    ['if (latest.commandsFor !== sid) {', 'if (false) {']
  ]) {
    const mutant = mobile.replace(from, to);
    assert.notEqual(mutant, mobile, 'missing slash mutant ' + from);
    await assert.rejects(verify(mutant, hub), assert.AssertionError, 'undetected slash regression ' + from);
  }
  for (const [from, to, label] of [
    ['if (/^DSHM-[A-Za-z0-9-]{8,64}\\.(pdf|docx?|xlsx|pptx?|csv|tsv)$/.test(name)) {',
      'if (/^DSHM-[A-Za-z0-9-]{8,64}\\.(pdf|docx|xlsx|pptx|csv|tsv)$/.test(name)) {', 'doc ppt copy'],
    ["else if (!imported && /\\.(docx?|xlsx|pptx?|pdf|csv|tsv)$/i.test(localNames[i] ?? '')) {",
      "else if (!imported && /\\.(docx|xlsx|pptx|pdf|csv|tsv)$/i.test(localNames[i] ?? '')) {", 'doc ppt unimported'],
    ["if (ext !== 'doc' && ext !== 'ppt' && ext !== 'docx' && ext !== 'xlsx' && ext !== 'pptx' && ext !== 'pdf' && ext !== 'csv' && ext !== 'tsv') {",
      "if (ext !== 'docx' && ext !== 'xlsx' && ext !== 'pptx' && ext !== 'pdf' && ext !== 'csv' && ext !== 'tsv') {", 'doc ppt workspace ref'],
    ['const ext: string = leaf.substring(dot + 1).toLowerCase();',
      'const ext: string = leaf.substring(dot + 1);', 'doc ppt case']
  ]) {
    const mutant = mobile.replace(from, to);
    assert.notEqual(mutant, mobile, 'missing doc ppt mutant ' + label);
    await assert.rejects(verify(mutant, hub), assert.AssertionError, 'undetected doc ppt regression ' + label);
  }
  await assert.rejects(verify(mobile, hub.replace(
    "if (ext !== 'doc' && ext !== 'ppt' && ext !== 'docx' && ext !== 'xlsx' && ext !== 'pptx' && ext !== 'pdf' && ext !== 'csv' && ext !== 'tsv') { return ''; }",
    "if (ext !== 'docx' && ext !== 'xlsx' && ext !== 'pptx' && ext !== 'pdf' && ext !== 'csv' && ext !== 'tsv') { return ''; }")),
    assert.AssertionError, 'undetected hub doc ppt workspace ref');
  await assert.rejects(verify(mobile, hub.replace(
    'const ext: string = leaf.substring(dot + 1).toLowerCase();',
    'const ext: string = leaf.substring(dot + 1);')), assert.AssertionError, 'undetected hub doc ppt case');
  const home = method(mobile, 'submitHome');
  for (const [from, to, expected] of [
    ['const receipts: PendingAttachment[] = [];',
      "if (plan) { await this.hub.executeCommand('/plan'); }\n    const receipts: PendingAttachment[] = [];",
      /plan must wait for every upload/],
    ['if (!outcome.ok) {', 'if (!outcome.ok) { input.acknowledge(version);', /failed upload must preserve/],
    ['if (planErr.length > 0) {', 'if (false) {', /rejected plan must block/],
    ['const ok: boolean = await this.hub.sendPreparedPrompt',
      'await this.hub.createGoal(goal, goalRounds);\n    const ok: boolean = await this.hub.sendPreparedPrompt',
      /rejected prompt must never activate/],
    ['goalFailed = actionError(note,', 'await this.hub.sendPreparedPrompt(id, promptText, receipts, requestId);\n        goalFailed = actionError(note,',
      /home must upload, enable plan once/],
    ['if (!goalFailed && input.goal.trim() === goal', 'if (input.goal.trim() === goal', /failed goal remains editable/],
    ['input.goal.trim() === goal && input.goalRounds === goalRounds', 'true', /late success must not erase/]
  ]) {
    const changed = home.replace(from, to);
    assert.notEqual(changed, home, 'missing home mutant anchor ' + from);
    await assert.rejects(verify(mobile.replace(home, () => changed), hub), expected);
  }
  const oldHomeCanSend = "  private homeCanSend(): boolean {\n    return (this.homeInput.text.trim().length > 0 || this.homeInput.files.length > 0)\n      && !(this.dictation !== undefined && this.dictationActive())\n      && !this.homeAttachBusy && !this.connectBusy && this.composerHost === this.activeHostId\n      && !this.sending && this.snap.phase === HubPhase.LIVE;\n  }";
  const currentHomeCanSend = method(mobile, 'homeCanSend');
  if (currentHomeCanSend !== oldHomeCanSend) {
    await assert.rejects(verify(mobile.replace(currentHomeCanSend, () => oldHomeCanSend), hub),
      /home with only a goal can send|explicit send of retained goal-only draft creates a new session/);
  }
  for (const [pattern, replacement, expected, label] of [
    [/const goal: string = input\.goal\.trim\(\);/, "const goal: string = '';",
      /goal-only prompt must show the goal|first home prompt must keep text and goal prefix once|accepted prompt must create the submitted goal/, 'goal binding'],
    [/const text: string = input\.text\.trim\(\);/, "const text: string = '';",
      /first home prompt must keep text and goal prefix once|plan and goal|prompt must keep/, 'instruction binding'],
    [/const text: string = input\.text\.trim\(\);/,
      "const text: string = input.text.trim() === input.goal.trim() && input.text.trim().length > 0 ? input.text.trim() + '\\n' + input.goal.trim() : input.text.trim();",
      /user input equal to goal must appear once/, 'goal dedup']
  ]) {
    if (!pattern.test(home)) continue;
    const changed = home.replace(pattern, () => replacement);
    assert.notEqual(changed, home, 'missing goal mutant anchor ' + label);
    await assert.rejects(verify(mobile.replace(home, () => changed), hub), expected,
      'undetected goal regression ' + label);
  }
  const hardcodedGoalPrefix = mobile.replace("localized(getContext(this), $r('app.string.mobile_goal_prefix'))",
    "'目标：'");
  assert.notEqual(hardcodedGoalPrefix, mobile, 'missing hardcoded goal prefix anchor');
  await assert.rejects(verify(hardcodedGoalPrefix, hub), /goal prefix must come from a string resource/);
  const droppedGoalPrefix = mobile.replace('${text}\\n\\n${prefix}${goal}', '${text}\\n\\n${goal}');
  assert.notEqual(droppedGoalPrefix, mobile, 'missing goal prefix anchor');
  await assert.rejects(verify(droppedGoalPrefix, hub), /first home prompt must keep text and goal prefix once/);
  await assert.rejects(verify(mobile, hub.replace("if (getString(settled, 'kind') !== 'success')", 'if (false)')),
    /command refusal must preserve text/);
  await assert.rejects(verify(mobile.replace('input.promptId(this.hub);', 'this.hub.newPromptId();'), hub),
    /fresh receipts/);
  await assert.rejects(verify(mobile, hub.replace('const agent: string = this.selectedSessionId;',
    'const agent: string = this.commandsFor;')), /stale command catalog/);
  await assert.rejects(verify(mobile, hub.replace('queue[cursor] === entry', 'true')), /late outbox ack/);
  await assert.rejects(verify(mobile.replace('this.version === version', 'true'), hub), /draft version/);
  await assert.rejects(verify(mobile, hub.replace('agentId !== this.selectedSessionId) {\n      return { ok: false, name',
    'false) {\n      return { ok: false, name')), /late attachment/);
  await assert.rejects(verify(mobile, hub.replace('entry.text, PromptMode.QUEUE, []', 'entry.text, PromptMode.QUEUE')),
    /offline text leaked receipts/);
  await assert.rejects(verify(mobile, hub.replace('const documentPath: string = workspaceDocumentPath(workspaceDocument);',
    'const documentPath: string = workspaceDocument;')), /不得保留绝对路径/);
  await assert.rejects(verify(mobile, hub.replace('if (!scopeHost && workspaceDocument !== undefined) {',
    'if (workspaceDocument !== undefined) {')), /远端主机不保留工作区文档相对路径/);
  for (const [from, to, label] of [
    ['const restoredExtra: number = this.sessionInput.text.length > 0 ? this.sessionInput.editorExtra : 0;',
      'const restoredExtra: number = 0;', 'restored editor height'],
    ['this.sessionInput.editorExtra = extra;', 'this.sessionInput.editorExtra = 0;', 'editor height memory'],
    ['if (Math.abs(extra - this.conversationEditorExtra) > 0.5) {', 'if (false) {', 'editor measured state'],
    ['if (!this.detailOpen || !this.active || revision !== this.editorRevision) {',
      'if (!this.detailOpen || !this.active) {', 'stale caret frame'],
    ['if (draft !== this.sessionInput || revision !== this.editorRevision) {\n      return;\n    }\n    const editor: MobileReferenceEditor = this.editorForRaw(this.composerRawText());',
      'if (false) {\n      return;\n    }\n    const editor: MobileReferenceEditor = this.editorForRaw(this.composerRawText());', 'stale selection source'],
    ['if (caret !== cached && edgeReset && (draft.caretPendingFocused || !this.conversationComposerFocused)) {',
      'if (false) {', 'pending edge selection'],
    ['this.conversationEditorController.caretPosition(this.composerCaretForEditor(revision));',
      'this.conversationEditorController.caretPosition(this.sessionInput.text.length);', 'caret restore target']
  ]) {
    const mutant = mobile.replace(from, to);
    assert.notEqual(mutant, mobile, 'missing composer mutant ' + label);
    await assert.rejects(verify(mutant, hub), assert.AssertionError, 'undetected composer regression ' + label);
  }
  const promptGuard = 'if (firstRun && !this.running && run === this.runGeneration) {';
  const subagentGuard = 'if (firstRun && !this.running && this.followLastSeq === seq && run === this.runGeneration) {';
  for (const [guard, label] of [[promptGuard, 'prompt'], [subagentGuard, 'subagent']]) {
    assert.ok(hub.includes(guard), 'missing optimistic first-run guard for ' + label);
    await assert.rejects(verify(mobile, hub.replace(guard, 'if (!this.running) {')),
      assert.AssertionError, 'undetected late accepted restart for ' + label);
  }
  const promptIdentity = 'follow !== this.followEpoch || connection !== this.connectionEpoch';
  assert.ok(hub.includes(promptIdentity), 'missing send identity guard');
  await assert.rejects(verify(mobile, hub.replace(promptIdentity, 'false')),
    assert.AssertionError, 'undetected late accepted identity overwrite');
  const subagentConnection = 'epoch !== this.followEpoch || connection !== this.connectionEpoch ||';
  assert.ok(hub.includes(subagentConnection), 'missing subagent connection guard');
  await assert.rejects(verify(mobile, hub.replace(subagentConnection, 'epoch !== this.followEpoch ||')),
    assert.AssertionError, 'undetected late subagent connection overwrite');
  const steerExpr = 'steerOnce ?? this.busySendSteers()';
  assert.ok(method(mobile, 'sendDraft').includes(steerExpr), 'missing single-shot steer expression');
  for (const [replacement, label] of [
    ['this.busySendSteers()', 'ignored override'],
    ['steerOnce || this.busySendSteers()', 'forced queue fell back to default'],
    ['steerOnce ?? false', 'lost default steer'],
    ['((steerOnce !== undefined) && (this.busySendSteers = () => !!steerOnce), steerOnce ?? this.busySendSteers())',
      'override persisted into later sends']
  ]) {
    const mutant = mobile.replace(steerExpr, replacement);
    assert.notEqual(mutant, mobile, 'missing steer mutant anchor ' + label);
    await assert.rejects(verify(mutant, hub), assert.AssertionError, 'undetected steer regression ' + label);
  }
}
console.log('PASS phone drafts, command receipts, upload/plan/prompt/goal order, delayed replies and offline retries');
