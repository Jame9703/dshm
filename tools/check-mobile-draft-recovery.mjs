#!/usr/bin/env node
/**
 * 手机端未发送草稿恢复门禁：静态核对 MobileShell 接入与 MobileDraftStore 约定，
 * 并用纯内存桩离线回放恢复/隔离/迟到确认/防覆盖逻辑（不触设备、网络、真实用户数据）。
 * 用法：node tools/check-mobile-draft-recovery.mjs [--self-test]
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHELL = 'phone/src/main/ets/mobile/MobileShell.ets';
const EDITOR = 'phone/src/main/ets/mobile/MobileReferenceEditor.ets';
const STORE = 'phone/src/main/ets/mobile/MobileDraftStore.ets';
const STRINGS = 'phone/src/main/resources/base/element/mobile_draft_recovery.json';
const UPSTREAM = 'dist/core/work/dsh-core-0.3.0-rc.5+dshm.52/node_modules/@deepseek-ai/dsh-client-ui-conversation/src/client/stores.ts';
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function extractMethod(source, name) {
  const re = new RegExp('^  (?:private )?(?:async )?' + name + '\\(', 'm');
  const m = re.exec(source);
  assert.ok(m, '缺少方法 ' + name);
  let start = m.index;
  let i = start + m[0].length - 1;
  let depth = 0;
  let seenBody = false;
  for (; i < source.length; i++) {
    const ch = source[i];
    if (ch === '{') { depth++; seenBody = true; }
    else if (ch === '}') {
      depth--;
      if (seenBody && depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error('方法未闭合 ' + name);
}

function extractIf(source, needle) {
  const at = source.indexOf(needle);
  assert.ok(at >= 0, '缺少片段 ' + needle);
  return source.slice(at, source.indexOf('}', at) + 1);
}

function stripParams(params) {
  if (!params.trim()) return '';
  return params.split(',').map((part) => {
    const trimmed = part.trim();
    const colon = trimmed.indexOf(':');
    return colon >= 0 ? trimmed.slice(0, colon).trim() : trimmed;
  }).join(', ');
}

/** 轻量 TS→JS 剥离，只处理本门禁提取的 MobileShell 方法。 */
function stripTs(source) {
  const out = [];
  for (let raw of source.split('\n')) {
    raw = raw.replace(/@(?:Observed|State)\s*/g, '');
    let line = raw;
    line = line.replace(/\(([^()]*)\)\s*:\s*[A-Za-z0-9_$.<>\[\]|\s]+\s*=>/g,
      (_m, params) => '(' + stripParams(params) + ') =>');
    const method = line.match(/^(\s*)((?:export\s+)?(?:private\s+|public\s+|protected\s+)?(?:async\s+)?(?:function\s+)?)([A-Za-z_$][\w$]*)\s*\((.*)\)\s*(?::\s*[A-Za-z0-9_$.<>\[\]|\s]+)?\s*\{\s*$/);
    if (method) {
      const keywords = new Set(['if', 'while', 'for', 'switch', 'catch', 'else', 'do']);
      if (!keywords.has(method[3])) {
        line = method[1] + method[2].replace(/\b(?:private|public|protected)\s+/g, '') +
          method[3] + '(' + stripParams(method[4]) + ') {';
      }
    }
    line = line.replace(
      /^(\s*)(?:(?:private|readonly|public|protected)\s+)*([A-Za-z_$][\w$]*)\s*:\s*[A-Za-z0-9_$.<>\[\]|\s]+?(=|;)/,
      '$1$2$3');
    line = line.replace(
      /^(\s*)(?:export\s+)?(const|let)\s+([A-Za-z_$][\w$]*)\s*:\s*[A-Za-z0-9_$.<>\[\]|\s]+?\s*(=|;)/,
      '$1$2 $3$4');
    line = line.replace(
      /\b(const|let)\s+([A-Za-z_$][\w$]*)\s*:\s*[A-Za-z0-9_$.<>\[\]|\s]+?\s*(=|;)/g,
      '$1 $2$3');
    out.push(line);
  }
  return out.join('\n');
}

function collapseMethodHeaders(source) {
  const lines = source.replace(/\r/g, '').split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];
    if (/^\s+(?:(?:private|public|protected)\s+)?(?:constructor|[A-Za-z_$][\w$]*)\s*\(/.test(line) &&
      !/\)\s*(?::\s*[A-Za-z0-9_$.<>\[\]|\s]+)?\s*\{\s*$/.test(line)) {
      let joined = line;
      while (i + 1 < lines.length && !/\)\s*(?::\s*[A-Za-z0-9_$.<>\[\]|\s]+)?\s*\{\s*$/.test(joined)) {
        i++;
        joined += ' ' + lines[i].trim();
      }
      line = joined;
    }
    out.push(line);
  }
  return out.join('\n');
}

/** 编译真实来源 MobileReferenceEditor，供草稿恢复自测走 raw/display 映射。 */
function loadReferenceEditor() {
  const js = stripTypeScriptTypes(read(EDITOR)).replace(/^export\s+/gm, '');
  return vm.runInNewContext(js + '\n;({ MobileReferenceEditor })', {}).MobileReferenceEditor;
}

function staticChecks() {
  const shell = read(SHELL);
  const body = shell.slice(shell.indexOf('export struct MobileShell'));
  const store = read(STORE);
  const upstream = read(UPSTREAM);
  assert.match(shell, /import \{ MobileDraftStore \} from '\.\/MobileDraftStore';/);
  assert.match(shell, /import type \{ SavedMobileDraft \} from '\.\/MobileDraftStore';/);
  assert.match(upstream, /readConversationDraft\(sessionId/);

  // MobileDraftStore 约定（由并行小组维护，此处只只读校验）。
  assert.match(store, /export interface SavedMobileDraft \{[\s\S]*?host: string;[\s\S]*?session: string;[\s\S]*?text: string;[\s\S]*?caret: number;[\s\S]*?needsAttachments: boolean;[\s\S]*?\}/);
  assert.match(store, /export class MobileDraftStore \{/);
  assert.match(store, /constructor\(\) \{\}/);
  assert.match(store, /async open\(cacheDir: string\): Promise<void>/);
  assert.match(store, /read\(host: string, session: string\): SavedMobileDraft \| undefined/);
  assert.match(store, /put\(row: SavedMobileDraft\): void/);
  assert.match(store, /async flush\(\): Promise<void>/);
  const storePut = extractMethod(store, 'put');
  assert.match(storePut, /text\.length === 0 && !needs/);
  assert.ok(!/trim\(/.test(storePut), 'put 不得裁剪空白，含空白草稿必须保留');
  assert.match(storePut, /this\.entries\.delete\(key\)/);
  assert.match(storePut, /needsAttachments: needs/);

  // 文案资源独立。
  const strings = JSON.parse(read(STRINGS)).string;
  const byName = new Map(strings.map((item) => [item.name, item.value]));
  for (const name of ['mobile_draft_restored_attachments']) {
    assert.ok(byName.get(name), '缺少文案 ' + name);
    assert.ok(shell.includes('app.string.' + name), 'MobileShell 未使用文案 ' + name);
  }
  for (const m of shell.matchAll(/app\.string\.(mobile_draft_[a-z_]+)/g)) {
    assert.ok(byName.has(m[1]), 'MobileShell 引用了缺失文案 ' + m[1]);
  }

  // 挂载异步打开 cacheDir，且仅在异步完成后恢复。
  const appear = extractMethod(body, 'aboutToAppear');
  assert.ok(appear.includes('this.openMobileDraftStore();'));
  const open = extractMethod(body, 'openMobileDraftStore');
  assert.match(open, /const context: common\.Context = getContext\(this\);/);
  assert.match(open, /const cacheDir: string = context\.cacheDir;/);
  assert.match(open, /store\.open\(cacheDir\)\.then\(/);
  assert.ok(open.indexOf('this.restoreCurrentMobileDrafts()') > open.indexOf('.then('),
    '恢复必须发生在 open 异步完成之后');
  assert.ok(!/new MobileDraftStore\([^)]/.test(open), '构造必须无参');

  // 约定存储接线与恢复守卫。
  const helpers = ['persistMobileDraft', 'persistActiveMobileDrafts', 'clearMobileDraftRow',
    'restoreMobileDraft', 'restoreCurrentMobileDrafts', 'activeDraftNeedsAttachments',
    'noteMobileDraftAttachments', 'noteSessionDraftAttachmentAdded',
    'flushMobileDraftsNow', 'openMobileDraftStore']
    .map((name) => extractMethod(body, name)).join('\n');
  for (const forbidden of ['fetch(', 'http', 'requestPermissions', 'pasteboard', 'setClipboard',
    'sendPrompt', 'sendDraft', 'copyMobileText', 'hilog', 'console.', 'preferences', 'requestId',
    'requestFiles', 'agentPreset', 'goalRounds', 'workspace', 'receiptId', 'base64', 'uri']) {
    if (forbidden === 'uri' && /draftHost|draftSession/.test(helpers)) continue;
    assert.ok(!helpers.includes(forbidden), '草稿恢复辅助方法不得包含 ' + forbidden);
  }
  assert.ok(shell.includes('this.missingAttachmentLabel(this.homeInput.requiredFiles, this.homeInput.files.length)'));
  assert.ok(shell.includes('this.missingAttachmentLabel(this.sessionInput.requiredFiles, this.snap.attachments.length)'));
  const persist = extractMethod(body, 'persistMobileDraft');
  const rowLiteral = persist.match(/const row: SavedMobileDraft = \{([\s\S]*?)\};/)?.[1] ?? '';
  const keys = [...rowLiteral.matchAll(/^\s*(\w+):/gm)].map((m) => m[1]);
  assert.deepEqual(keys, ['host', 'session', 'text', 'caret', 'needsAttachments'],
    '入库行只允许 host/session/text/caret/needsAttachments');
  assert.ok(!persist.includes('JSON.stringify'), '不得逐键全量序列化');
  // 消除 Shell 层重复 320ms 定时与冗余 flush 状态，由 MobileDraftStore.put 防抖。
  assert.ok(!shell.includes('MOBILE_DRAFT_FLUSH_DELAY_MS'), '不得保留 Shell 层 320ms 定时常量');
  for (const removed of ['mobileDraftFlushTimer', 'mobileDraftFlushing', 'mobileDraftFlushAgain',
    'scheduleMobileDraftFlush', 'flushMobileDraftStore']) {
    assert.ok(!shell.includes(removed), '不得保留冗余 flush 状态或方法 ' + removed);
  }
  assert.ok(!persist.includes('setTimeout(') && !persist.includes('setInterval(') &&
    !persist.includes('.flush('), '逐键 put 不得重复定时或同步 flush');
  assert.ok(!/setTimeout\(/.test(helpers), '草稿辅助方法不得自行创建定时器');
  const flushNow = extractMethod(body, 'flushMobileDraftsNow');
  assert.ok(flushNow.includes('store.flush()') && !flushNow.includes('Timer'),
    '显式 flush 仅直接调用存储层 flush');
  assert.ok(!/hub\.snapshot\(\)/.test(extractMethod(body, 'activeDraftNeedsAttachments')),
    '选区/输入热路径不得每次调用 hub.snapshot()');
  const needsSource = extractMethod(body, 'activeDraftNeedsAttachments');
  assert.ok(needsSource.includes('this.snap') && needsSource.includes('snap.selectedSessionId === this.composerSession'),
    '附件判定必须使用当前匹配快照');
  assert.ok(needsSource.includes('this.composerHost !== this.activeHostId'),
    '主机不匹配时不得读取快照附件');
  assert.ok(needsSource.includes('draft.restoredNeedsAttachments'), '恢复的附件提示位必须参与判定');
  assert.ok(needsSource.includes('draft.draftAttachmentKnown'), '附件事件维护状态优先于热路径快照');

  for (const part of ['this.MissingDraftAttachments(this.homeInput, true)', 'this.MissingDraftAttachments(this.sessionInput, false)',
    'if (this.sessionInput.restoredNeedsAttachments) { return; }',
    'if (this.homeInput.restoredNeedsAttachments) { return false; }', '&& !this.sessionMissingAttachments && !this.planSwitchBusy,']) {
    assert.ok(body.includes(part), '缺失附件保护 ' + part);
  }
  const restore = extractMethod(body, 'restoreMobileDraft');
  for (const part of ['draft.draftHost !== host || draft.draftSession !== session',
    'draft.version !== 0 || draft.text.length > 0 || draft.caretPending',
    'draft !== this.homeInput || this.composerHost !== host',
    'session.length === 0 || draft !== this.sessionInput || this.composerHost !== host',
    'saved.host !== host || saved.session !== session', 'saved.text.length === 0 && !saved.needsAttachments',
    'draft.markEdited();', 'draft.edit(saved.text);', 'this.sessionMissingAttachments = draft.restoredNeedsAttachments',
    'draft.restoredNeedsAttachments = saved.needsAttachments === true;']) {
    assert.ok(restore.includes(part), '恢复守卫缺少 ' + part);
  }
  assert.ok(!/sendDraft\(|sendPrompt\(/.test(restore), '恢复不得自动发送');

  // 覆盖点接线且以可选 store 属性保护未挂载 VM。
  const guarded = (method, needle = 'this.persistMobileDraft(') => {
    const source = extractMethod(body, method);
    assert.ok(source.includes('this.mobileDraftStore !== undefined'), method + ' 缺少 store 可选保护');
    assert.ok(source.includes(needle) || source.includes('this.persistActiveMobileDrafts()'), method + ' 未接入草稿持久化');
  };
  for (const name of ['editSessionInput', 'editHomeInput', 'applyComposerSelection', 'pickSuggestion',
    'chooseCommand', 'finishScan', 'insertHistoryImageText', 'onDictationFinished', 'acknowledgeSessionInput',
    'submitHome', 'selectComposer', 'bindComposerHost', 'onActiveChanged', 'onForegroundActiveChanged',
    'aboutToDisappear', 'addHomeStaged', 'removeHomeStaged']) {
    guarded(name);
  }
  for (const name of ['addAttachment', 'addPhoto', 'attachPreviewFile']) {
    const source = extractMethod(body, name);
    assert.ok(source.includes('noteSessionDraftAttachmentAdded('), name + ' 异步回执未同步附件草稿态');
  }
  assert.ok(extractMethod(body, 'finishScan').includes('noteSessionDraftAttachmentAdded('),
    '扫描附件回执未同步草稿');
  assert.ok(extractMethod(body, 'removeAttachment').includes('noteMobileDraftAttachments('),
    '移除附件未同步草稿');
  assert.ok(extractMethod(body, 'noteMobileDraftAttachments').includes('draft.markEdited()'),
    '附件态变化需推进版本以便空文本附件草稿删除/保留');
  assert.ok(extractMethod(body, 'noteSessionDraftAttachmentAdded').includes('this.sessionDrafts.get('),
    '异步回执需定位发起时归属的最新草稿');
  assert.ok(extractMethod(body, 'persistMobileDraft').includes('this.dictationTargetHome && this.dictationActive()'),
    '临时听写预览不得持久化');
  const plainClear = extractMethod(body, 'clearMobileDraftRow');
  for (const part of ['existing.text !== expected', 'existing.needsAttachments !== needs',
    'session === this.composerSession && draft !== this.sessionInput', 'this.sessionDrafts.get(mapKey)']) {
    assert.ok(plainClear.includes(part), '迟到确认防误删缺少 ' + part);
  }
  const select = extractMethod(body, 'selectComposer');
  for (const part of ['this.persistMobileDraft(this.sessionInput)',
    'this.sessionInput.draftHost = this.composerHost;', 'this.sessionInput.draftSession = id;',
    'this.restoreMobileDraft(this.sessionInput, this.composerHost, id, false)',
    "this.restoreMobileDraft(this.homeInput, this.composerHost, '', true)"]) {
    assert.ok(select.includes(part), 'selectComposer 缺少 ' + part);
  }
  const bind = extractMethod(body, 'bindComposerHost');
  assert.ok(bind.includes('this.persistMobileDraft(this.homeInput)') &&
    bind.includes('this.persistMobileDraft(this.sessionInput)') &&
    bind.includes("this.homeInput.draftHost = this.composerHost;"), 'bindComposerHost 未按主机隔离草稿');
  assert.ok(bind.indexOf('this.cancelDictation()') >= 0 &&
    bind.indexOf('this.cancelDictation()') < bind.indexOf('this.persistMobileDraft(this.homeInput)'),
    '切主机前先取消听写，避免把预览写入旧主机草稿');
  const ack = extractMethod(body, 'acknowledgeSessionInput');
  assert.ok(ack.includes('this.clearMobileDraftRow(input') || ack.includes('this.clearMobileDraftRow(input,'),
    '迟到/确认发送需要按草稿归属清除');
  const submit = extractMethod(body, 'submitHome');
  assert.ok(submit.includes('this.clearMobileDraftRow(input, sentHomeText, sentHomeNeeds)'),
    '首页发送确认未按发送内容清除草稿');
  const dict = extractMethod(body, 'onDictationFinished');
  assert.ok((dict.match(/this\.persistMobileDraft\(/g) || []).length >= 2, '听写最终结果首页与会话均需持久化');
  assert.ok(!extractMethod(body, 'writeHomeDictationPreview').includes('persistMobileDraft'),
    '临时听写预览不得持久化');
  assert.ok(!extractMethod(body, 'restoreHomeDictationPreview').includes('persistMobileDraft'),
    '临时听写回滚不得持久化');
  const bg = extractMethod(body, 'onActiveChanged');
  assert.ok(bg.includes('this.flushMobileDraftsNow()'));
  assert.ok(bg.indexOf('this.cancelDictation()') < bg.indexOf('this.persistActiveMobileDrafts()'),
    '退后台需先取消听写再持久化');
  const fg = extractMethod(body, 'onForegroundActiveChanged');
  assert.ok(fg.includes('this.flushMobileDraftsNow()'));
  assert.ok(fg.indexOf('this.cancelDictation()') < fg.indexOf('this.persistActiveMobileDrafts()'),
    '前后台切换需先取消听写再持久化');
  const disappear = extractMethod(body, 'aboutToDisappear');
  assert.ok(disappear.indexOf('this.cancelDictation()') < disappear.indexOf('this.persistActiveMobileDrafts()'),
    '页面销毁需先取消听写再持久化');
  assert.match(shell, /const context: common\.Context = getContext\(this\);/);
  assert.ok(!/typeof\s+/.test(helpers), '不得加入 typeof 测试特判');
  const snapshot = extractMethod(body, 'applySnapshot');
  assert.ok(snapshot.includes('snapshot.selectedSessionId === this.composerSession') &&
    snapshot.includes('this.sessionInput.draftHasAttachments = snapshot.attachments.length > 0'),
    '快照仅在主机/会话匹配时同步当前草稿附件态');
}

class FakeDraft {
  constructor() {
    this.text = '';
    this.version = 0;
    this.caret = -1;
    this.editorExtra = 0;
    this.caretPending = false;
    this.caretPendingFocused = false;
    this.requestId = '';
    this.requestFiles = '';
    this.draftHost = '';
    this.draftSession = '';
    this.restoredNeedsAttachments = false;
    this.draftHasAttachments = false;
    this.draftAttachmentKnown = false;
    this.files = [];
    this.goal = '';
    this.plan = false;
    this.agentPreset = '';
  }
  markEdited() { this.version++; this.requestId = ''; }
  edit(next) { if (next !== this.text) { this.markEdited(); this.text = next; } }
  acknowledge(version) {
    if (this.version === version) {
      this.edit(''); this.caret = -1; this.editorExtra = 0; this.caretPending = false; return true;
    }
    return false;
  }
}

class FakeStore {
  constructor() {
    this.rows = new Map();
    this.puts = [];
    this.openCalls = [];
    this.flushCount = 0;
    this.lastPutKeys = null;
  }
  key(host, session) { return host.length + ':' + host + ':' + session; }
  async open(cacheDir) { this.openCalls.push(cacheDir); }
  read(host, session) {
    const row = this.rows.get(this.key(host, session));
    return row === undefined ? undefined : { ...row };
  }
  put(row) {
    this.puts.push(row);
    this.lastPutKeys = Object.keys(row).sort();
    const key = this.key(row.host, row.session);
    if (row.text.length === 0 && !row.needsAttachments) { this.rows.delete(key); return; }
    this.rows.set(key, { host: row.host, session: row.session, text: row.text,
      caret: Math.max(0, Math.min(row.caret < 0 ? row.text.length : row.caret, row.text.length)),
      needsAttachments: row.needsAttachments === true,
      ...(row.attachmentCount ? { attachmentCount: row.attachmentCount } : {}) });
  }
  async flush() { this.flushCount++; }
  seed(host, session, text, caret, needsAttachments) {
    this.rows.set(this.key(host, session), { host, session, text, caret, needsAttachments });
  }
}

function buildHarness() {
  const shell = read(SHELL);
  const body = shell.slice(shell.indexOf('export struct MobileShell'));
  const names = ['restoreCurrentMobileDrafts', 'activeDraftNeedsAttachments', 'noteMobileDraftAttachments',
    'noteSessionDraftAttachmentAdded', 'persistMobileDraft', 'persistActiveMobileDrafts',
    'clearMobileDraftRow', 'restoreMobileDraft', 'flushMobileDraftsNow', 'selectComposer', 'clearReasoningPreview',
    'editSessionInput', 'editHomeInput', 'acknowledgeSessionInput', 'removeAttachment',
    'writeHomeDictationPreview', 'restoreHomeDictationPreview', 'editorForRaw', 'composerRawText',
    'composerDisplayCaret', 'displayRangeEditable', 'applyComposerSelection'];
  const methods = names.map((name) => extractMethod(body, name)).join('\n\n');
  const code = [
    'function adjustMobileCaretAfterEdit(prev, next, caret) { return next.length; }',
    'class Harness {', methods, '}',
    'Harness'
  ].join('\n');
  return vm.runInNewContext(stripTs(code), {
    setTimeout, clearTimeout,
    MobileDraftStore: FakeStore,
    MobileTextDraft: FakeDraft,
    MobileHomeDraft: FakeDraft,
    MobileReferenceEditor: loadReferenceEditor(),
    getContext: () => ({}),
    localized: (_ctx, res) => res,
    $r: (name) => name,
  });
}

function makeShell(store) {
  const Harness = buildHarness();
  const ui = new Harness();
  Object.assign(ui, {
    mobileDraftStore: store,
    mobileDraftOpenToken: 1,
    composerHost: '', composerSession: '', composerKey: '0::', activeHostId: '',
    sessionInput: new FakeDraft(), homeInput: new FakeDraft(),
    sessionDrafts: new Map(), homeDrafts: new Map(),
    notice: '', dictation: undefined, dictationPreview: '', dictationBaseText: '',
    dictationTargetDraft: undefined, dictationTargetHome: false,
    homeDraftEchoPending: false, homeDraftEchoText: '',
    expandedReasons: [], expandedTools: [], expandedTurns: [],
    latestAssistantId: '', detailFirstVisible: 0, jumpAnchorId: '', historyGesture: false,
    historyReachedStart: false, historyTouch: false, olderRequestKey: '', olderTicket: 0,
    conversationEditorExtra: 0, sessionHasText: false, editorRevision: 0,
    composerEditorCacheRaw: '', composerEditorCache: undefined,
    composerSelectionStart: -1, composerSelectionEnd: -1,
    editCalls: 0, flushNow: 0, sent: 0,
    snap: { selectedSessionId: '', attachments: [] },
    hub: {
      snapshot: () => ({ selectedSessionId: ui.snap.selectedSessionId, attachments: ui.hubAttachments || [] }),
      removeAttachment: (receiptId) => {
        ui.hubAttachments = (ui.hubAttachments || []).filter((item) => item.receiptId !== receiptId);
      },
    },
    hubAttachments: [],
  });
  ui.homeInput.draftHost = ''; ui.homeInput.draftSession = '';
  ui.sessionInput.draftHost = ''; ui.sessionInput.draftSession = '';
  ui.conversationComposerFocused = false;
  ui.dictationActive = () => false;
  ui.homeDictationActive = () => false;
  ui.cancelDictation = () => {};
  ui.clearSuggestions = () => {};
  ui.cancelComposerFocusRestore = () => {};
  ui.refreshSuggestionsOnDraft = () => {};
  ui.scheduleConversationEditorMeasure = () => {};
  ui.scheduleConversationEditorCaret = () => {};
  ui.syncEditor = () => { ui.editCalls++; ui.sessionHasText = ui.sessionInput.text.length > 0; };
  ui.setHostSession = (host, session) => {
    ui.composerHost = host; ui.composerSession = session; ui.activeHostId = host;
    ui.composerKey = host.length + ':' + host + ':' + session;
  };
  return ui;
}

function selfTest() {
  // 1. 仅写约定字段，主机/会话隔离，首页仅正文。
  {
    const store = new FakeStore();
    const ui = makeShell(store);
    ui.homeInput.text = '首页正文';
    ui.homeInput.caret = 2;
    ui.homeInput.goal = '秘密目标';
    ui.homeInput.plan = true;
    ui.homeInput.agentPreset = 'preset-x';
    ui.homeInput.files = [{ name: 'a.png', uri: 'file:///secret' }];
    ui.homeInput.requestId = 'req';
    ui.persistMobileDraft(ui.homeInput);
    assert.deepEqual(store.lastPutKeys, ['caret', 'host', 'needsAttachments', 'session', 'text']);
    const homeRow = store.rows.get('0::');
    assert.equal(homeRow.host, ''); assert.equal(homeRow.session, '');
    assert.equal(homeRow.text, '首页正文'); assert.equal(homeRow.caret, 2);
    assert.equal(homeRow.needsAttachments, true, '首页有附件时恢复需提示重新添加');
    assert.ok(!JSON.stringify(homeRow).includes('秘密目标') && !JSON.stringify(homeRow).includes('file:///'));

    ui.setHostSession('hostA', 's1');
    ui.sessionInput.draftHost = 'hostA'; ui.sessionInput.draftSession = 's1';
    ui.sessionInput.text = '会话 A'; ui.sessionInput.caret = 1;
    ui.snap = { selectedSessionId: 's1', attachments: [{ receiptId: 'r' }] };
    ui.persistMobileDraft(ui.sessionInput);
    assert.deepEqual(store.lastPutKeys, ['caret', 'host', 'needsAttachments', 'session', 'text']);
    const aRow = store.read('hostA', 's1');
    assert.equal(aRow.host, 'hostA'); assert.equal(aRow.session, 's1');
    assert.equal(aRow.text, '会话 A'); assert.equal(aRow.caret, 1); assert.equal(aRow.needsAttachments, true);
    assert.equal(store.read('', 's1'), undefined, '不同主机同会话 ID 必须隔离');

    ui.setHostSession('hostB', 's1');
    ui.sessionInput.draftHost = 'hostB'; ui.sessionInput.draftSession = 's1';
    ui.sessionInput.text = '会话 B'; ui.sessionInput.caret = 0;
    ui.snap = { selectedSessionId: 's1', attachments: [] };
    ui.hubAttachments = [];
    ui.persistMobileDraft(ui.sessionInput);
    assert.equal(store.read('hostB', 's1').text, '会话 B');
    assert.equal(store.read('hostA', 's1').text, '会话 A', '其他主机草稿不被覆盖');
  }

  // 2. 空文本删除、纯空白保留、无同步 IO（仅节流 flush）。
  {
    const store = new FakeStore();
    const ui = makeShell(store);
    ui.setHostSession('h', 's');
    ui.sessionInput.draftHost = 'h'; ui.sessionInput.draftSession = 's';
    assert.equal(ui.mobileDraftFlushTimer, undefined, '不存在 Shell 层重复定时器状态');
    ui.sessionInput.text = '   ';
    ui.persistMobileDraft(ui.sessionInput);
    assert.equal(store.flushCount, 0, '逐键 put 不得同步 flush');
    assert.ok(store.read('h', 's') && store.read('h', 's').text === '   ', '含空白必须保留');
    ui.sessionInput.text = '';
    ui.sessionInput.version = 1;
    ui.hubAttachments = [];
    ui.persistMobileDraft(ui.sessionInput);
    assert.equal(store.read('h', 's'), undefined, '空且无附件需删除');
  }

  // 3. 仅恢复到从未编辑的当前草稿，防止覆盖新输入/清空/跨主机迟到。
  {
    const store = new FakeStore();
    {
      const ui = makeShell(store);
      store.seed('h', 's', '恢复正文', 2, false);
      ui.setHostSession('h', 's');
      ui.sessionInput.draftHost = 'h'; ui.sessionInput.draftSession = 's';
      assert.equal(ui.restoreMobileDraft(ui.sessionInput, 'h', 's', false), true);
      assert.equal(ui.sessionInput.text, '恢复正文');
      assert.equal(ui.sessionInput.caret, 2);
      assert.ok(ui.sessionInput.version > 0);
      ui.sessionInput.text = '用户新输入';
      assert.equal(ui.restoreMobileDraft(ui.sessionInput, 'h', 's', false), false, '已恢复/已编辑不得再次覆盖');
      const fresh = makeShell(store);
      fresh.setHostSession('h', 's');
      fresh.sessionInput.draftHost = 'h'; fresh.sessionInput.draftSession = 's';
      fresh.sessionInput.text = '打开期间新输入'; fresh.sessionInput.version = 1;
      assert.equal(fresh.restoreMobileDraft(fresh.sessionInput, 'h', 's', false), false);
      assert.equal(fresh.sessionInput.text, '打开期间新输入');
      fresh.sessionInput.text = ''; fresh.sessionInput.version = 3;
      assert.equal(fresh.restoreMobileDraft(fresh.sessionInput, 'h', 's', false), false, '已清空不得复活旧草稿');
      const otherHost = makeShell(store);
      otherHost.setHostSession('h2', 's');
      otherHost.sessionInput.draftHost = 'h2'; otherHost.sessionInput.draftSession = 's';
      assert.equal(otherHost.restoreMobileDraft(otherHost.sessionInput, 'h', 's', false), false, '跨主机迟到必须拒绝');
      assert.equal(otherHost.sessionInput.text, '');
      const home = makeShell(store);
      store.seed('', '', '首页旧稿', -1, false);
      home.setHostSession('', '');
      home.homeInput.draftHost = ''; home.homeInput.draftSession = '';
      assert.equal(home.restoreMobileDraft(home.homeInput, '', '', true), true);
      assert.equal(home.homeInput.text, '首页旧稿');
      assert.equal(home.homeInput.caret, 4, '负光标回到末尾');
      assert.ok(home.homeDraftEchoPending, '首页恢复需声明程序回流，避免误判用户编辑');
    }
  }

  // 4. 附件恢复提示，不自动发送；光标越界收敛。
  {
    const store = new FakeStore();
    const ui = makeShell(store);
    store.seed('h', 's', '带附件', 999, true);
    ui.setHostSession('h', 's');
    ui.sessionInput.draftHost = 'h'; ui.sessionInput.draftSession = 's';
    ui.notice = '';
    assert.equal(ui.restoreMobileDraft(ui.sessionInput, 'h', 's', false), true);
    assert.equal(ui.sessionInput.caret, 3);
    assert.equal(ui.sessionMissingAttachments, true, '持久显示缺失附件提示');
    assert.equal(ui.sent, 0);
  }

  // 5. selectComposer 切换保存旧草稿并按主机/会话恢复新草稿。
  {
    const store = new FakeStore();
    store.seed('h1', 's1', '旧会话一', 1, false);
    store.seed('h1', '', '首页草稿', 0, false);
    const ui = makeShell(store);
    ui.setHostSession('h1', 's0');
    ui.sessionInput.draftHost = 'h1'; ui.sessionInput.draftSession = 's0';
    ui.sessionInput.text = '切走前正文'; ui.sessionInput.caret = 4; ui.sessionInput.version = 2;
    ui.homeInput.draftHost = 'h1'; ui.homeInput.draftSession = '';
    ui.selectComposer('s1');
    assert.equal(store.read('h1', 's0').text, '切走前正文');
    assert.equal(ui.sessionInput.draftHost, 'h1');
    assert.equal(ui.sessionInput.draftSession, 's1');
    assert.equal(ui.sessionInput.text, '旧会话一');
    assert.equal(ui.sessionInput.caret, 1);
    ui.composerSession = ''; // 模拟回到首页路径
    ui.selectComposer('');
    assert.equal(ui.homeInput.text, '首页草稿');
  }

  // 6. 发送确认：异地迟到只清自身归属，不误删当前新草稿与清空。
  {
    const store = new FakeStore();
    store.seed('h1', 's1', '已发送旧稿', 0, false);
    store.seed('h2', 's2', '当前新稿', 0, false);
    const ui = makeShell(store);
    ui.setHostSession('h2', 's2');
    ui.sessionInput.draftHost = 'h2'; ui.sessionInput.draftSession = 's2';
    ui.sessionInput.text = '当前新稿'; ui.sessionInput.version = 1;
    const old = new FakeDraft();
    old.draftHost = 'h1'; old.draftSession = 's1'; old.text = '已发送旧稿'; old.version = 5;
    ui.acknowledgeSessionInput(old, 5);
    assert.equal(store.read('h1', 's1'), undefined, '迟到确认应清除旧会话记录');
    assert.equal(store.read('h2', 's2').text, '当前新稿', '当前会话草稿不受影响');
    assert.equal(ui.sessionInput.text, '当前新稿');
    const current = ui.sessionInput;
    ui.acknowledgeSessionInput(current, current.version);
    assert.equal(store.read('h2', 's2'), undefined);
    assert.equal(ui.sessionInput.text, '');
    assert.equal(ui.sessionInput.version > 1, true);
  }

  // 已消费附件时，回执可能晚于清除附件的 Hub 快照。
  {
    const store = new FakeStore();
    const ui = makeShell(store);
    ui.setHostSession('h', 'a');
    Object.assign(ui.sessionInput, { draftHost: 'h', draftSession: 'a', text: 'sent', version: 1,
      draftAttachmentKnown: true, draftHasAttachments: false });
    store.seed('h', 'a', 'sent', 4, true);
    ui.acknowledgeSessionInput(ui.sessionInput, 1, true);
    assert.equal(store.read('h', 'a'), undefined, '附件已消费后不复活草稿');
  }

  // 7. 用户编辑覆盖：会话与首页；首页仅正文入库。
  {
    const store = new FakeStore();
    const ui = makeShell(store);
    ui.setHostSession('h', 's');
    ui.sessionInput.draftHost = 'h'; ui.sessionInput.draftSession = 's';
    ui.editSessionInput('输入中');
    assert.equal(store.read('h', 's').text, '输入中');
    ui.homeInput.draftHost = ''; ui.homeInput.draftSession = '';
    ui.editHomeInput('首页编辑');
    const home = store.read('', '');
    assert.equal(home.text, '首页编辑');
    assert.deepEqual(Object.keys(home).sort(), ['caret', 'host', 'needsAttachments', 'session', 'text']);
  }

  // 8. 普通附件增删与仅有附件：文本为空也要保留 needsAttachments，删空后清行。
  {
    const store = new FakeStore();
    const ui = makeShell(store);
    ui.setHostSession('h', 's');
    ui.sessionInput.draftHost = 'h'; ui.sessionInput.draftSession = 's';
    ui.snap = { selectedSessionId: 's', attachments: [] };
    ui.hubAttachments = [{ receiptId: 'r1' }];
    ui.noteSessionDraftAttachmentAdded(ui.sessionInput, 'h', 's');
    assert.equal(ui.sessionInput.draftHasAttachments, true);
    assert.ok(ui.sessionInput.version > 0, '附件变化需推进草稿版本');
    const only = store.read('h', 's');
    assert.equal(only.text, ''); assert.equal(only.needsAttachments, true, '仅有附件也要入库');
    ui.hubAttachments = [{ receiptId: 'r1' }, { receiptId: 'r2' }];
    ui.noteSessionDraftAttachmentAdded(ui.sessionInput, 'h', 's');
    ui.removeAttachment('r1');
    assert.equal(store.read('h', 's').needsAttachments, true, '仍有附件需保留');
    ui.removeAttachment('r2');
    assert.equal(store.read('h', 's'), undefined, '仅有附件删除后需清行');

    ui.editSessionInput('正文');
    ui.hubAttachments = [{ receiptId: 'r3' }];
    ui.noteSessionDraftAttachmentAdded(ui.sessionInput, 'h', 's');
    assert.equal(store.read('h', 's').text, '正文');
    assert.equal(store.read('h', 's').needsAttachments, true);
    ui.removeAttachment('r3');
    assert.equal(store.read('h', 's').text, '正文');
    assert.equal(store.read('h', 's').needsAttachments, false, '删除最后一个附件后保留纯文本草稿');
  }

  // Recover the count without filenames. Replacing just one attachment must not enable a partial send.
  {
    const store = new FakeStore();
    const ui = makeShell(store);
    ui.setHostSession('h', 's');
    ui.snap = { selectedSessionId: 's', attachments: [] };
    ui.sessionInput.draftHost = 'h'; ui.sessionInput.draftSession = 's';
    ui.homeInput.draftHost = 'h';
    ui.homeInput.files = [{name:'private.txt'}, {name:'another.txt'}];
    ui.persistMobileDraft(ui.homeInput);
    assert.equal(store.read('h','').attachmentCount, 2);
    assert.deepEqual(store.lastPutKeys, ['attachmentCount','caret','host','needsAttachments','session','text']);
    ui.hubAttachments = [{receiptId:'one'}, {receiptId:'two'}];
    ui.sessionInput.draftAttachmentKnown = true;
    ui.sessionInput.draftHasAttachments = true;
    ui.sessionInput.attachedCount = 2;
    ui.noteSessionDraftAttachmentAdded(ui.sessionInput, 'h','s');
    assert.ok(ui.sessionInput.version > 0);
    assert.equal(store.read('h','s').attachmentCount, 2);
    const cold = makeShell(store);
    cold.setHostSession('h','s');
    cold.sessionInput.draftHost = 'h'; cold.sessionInput.draftSession = 's';
    cold.snap = {selectedSessionId:'s', attachments:[]};
    assert.ok(cold.restoreMobileDraft(cold.sessionInput, 'h','s', false));
    cold.hubAttachments = [{receiptId:'one'}];
    cold.noteSessionDraftAttachmentAdded(cold.sessionInput,'h','s');
    assert.ok(cold.sessionMissingAttachments && cold.sessionInput.restoredNeedsAttachments);
    cold.removeAttachment('one');
    assert.equal(store.read('h','s').attachmentCount, 2);
    cold.hubAttachments = [{receiptId:'one'}, {receiptId:'two'}];
    cold.noteSessionDraftAttachmentAdded(cold.sessionInput,'h','s');
    assert.equal(cold.sessionMissingAttachments, false);
    cold.removeAttachment('one');
    assert.equal(store.read('h','s').attachmentCount, undefined);
    cold.removeAttachment('two');
    assert.equal(store.read('h','s'), undefined);
    assert.equal(store.read('h','').attachmentCount, 2);
  }

  // 9. 恢复带附件：未重加附件前补齐光标/补帧/编辑不得抹掉 needsAttachments。
  {
    const store = new FakeStore();
    store.seed('h', 's', '带附件正文', 2, true);
    store.seed('h', 's0', '', 0, true);
    const ui = makeShell(store);
    ui.setHostSession('h', 's');
    ui.snap = { selectedSessionId: 's', attachments: [] };
    ui.sessionInput.draftHost = 'h'; ui.sessionInput.draftSession = 's';
    assert.equal(ui.restoreMobileDraft(ui.sessionInput, 'h', 's', false), true);
    assert.equal(ui.sessionInput.restoredNeedsAttachments, true);
    assert.equal(ui.sessionMissingAttachments, true, '持久显示缺失附件提示');
    ui.applyComposerSelection(3, 3, ui.sessionInput, ui.editorRevision);
    assert.equal(store.read('h', 's').needsAttachments, true, '选区/补帧刷新不得抹掉恢复的附件提示');
    ui.editSessionInput('带附件正文！');
    assert.equal(store.read('h', 's').text, '带附件正文！');
    assert.equal(store.read('h', 's').needsAttachments, true, '未重加附件时编辑仍须保留提示');
    ui.hubAttachments = [{ receiptId: 'new' }];
    ui.noteSessionDraftAttachmentAdded(ui.sessionInput, 'h', 's');
    assert.equal(ui.sessionInput.restoredNeedsAttachments, false, '重加附件后提示位清除');
    ui.removeAttachment('new');
    assert.equal(store.read('h', 's').text, '带附件正文！');
    assert.equal(store.read('h', 's').needsAttachments, false, '重加并删除后不再提示附件');

    const empty = makeShell(store);
    empty.setHostSession('h', 's0');
    empty.snap = { selectedSessionId: 's0', attachments: [] };
    empty.sessionInput.draftHost = 'h'; empty.sessionInput.draftSession = 's0';
    assert.equal(empty.restoreMobileDraft(empty.sessionInput, 'h', 's0', false), true);
    assert.ok(empty.sessionInput.version > 0, '仅有附件恢复也需推进版本');
    empty.persistMobileDraft(empty.sessionInput);
    assert.equal(store.read('h', 's0').needsAttachments, true, '仅有附件恢复后刷新不得丢失');
  }

  // 10. 异步回执按归属落盘；迟到发送确认不得误删同归属新草稿。
  {
    const store = new FakeStore();
    const ui = makeShell(store);
    ui.setHostSession('h2', 's2');
    ui.snap = { selectedSessionId: 's2', attachments: [] };
    ui.sessionInput.draftHost = 'h2'; ui.sessionInput.draftSession = 's2';
    ui.sessionInput.text = '当前新稿'; ui.sessionInput.version = 1;
    const old = new FakeDraft();
    old.draftHost = 'h1'; old.draftSession = 's1'; old.text = '旧稿'; old.version = 3;
    ui.noteSessionDraftAttachmentAdded(old, 'h1', 's1');
    assert.equal(store.read('h1', 's1').text, '旧稿');
    assert.equal(store.read('h1', 's1').needsAttachments, true, '迟到回执落到发起时归属');
    assert.equal(store.read('h2', 's2'), undefined, '迟到回执不得污染当前会话');
    ui.hubAttachments = [{receiptId:'active'}];
    ui.noteSessionDraftAttachmentAdded(ui.sessionInput, 'h2', 's2');
    assert.equal(store.read('h2', 's2').text, '当前新稿');
    assert.equal(store.read('h2', 's2').needsAttachments, true);

    const lateStore = new FakeStore();
    const late = makeShell(lateStore);
    late.setHostSession('h', 's');
    late.snap = { selectedSessionId: 's', attachments: [] };
    late.sessionInput.draftHost = 'h'; late.sessionInput.draftSession = 's';
    late.sessionInput.text = '新草稿'; late.sessionInput.version = 1;
    lateStore.seed('h', 's', '新草稿', 0, false);
    const sent = new FakeDraft();
    sent.draftHost = 'h'; sent.draftSession = 's'; sent.text = '旧稿'; sent.version = 5;
    late.acknowledgeSessionInput(sent, 5);
    assert.equal(lateStore.read('h', 's').text, '新草稿', '迟到确认不得删除同归属新草稿');
    const sentOnly = new FakeDraft();
    sentOnly.draftHost = 'h'; sentOnly.draftSession = 's'; sentOnly.text = ''; sentOnly.version = 0;
    late.acknowledgeSessionInput(sentOnly, 0);
    assert.equal(lateStore.read('h', 's').text, '新草稿', '仅附件迟到确认也不得误删新草稿');
    assert.equal(late.sessionInput.text, '新草稿', '当前输入不受迟到确认影响');
  }

  // 11. 临时听写预览（含生命周期阻塞持久化入口）不得写盘。
  {
    const store = new FakeStore();
    store.seed('h', '', '基线', 0, false);
    const ui = makeShell(store);
    ui.setHostSession('h', '');
    ui.homeInput.draftHost = 'h'; ui.homeInput.draftSession = '';
    ui.homeInput.text = '基线'; ui.homeInput.version = 1;
    ui.dictation = {};
    ui.dictationTargetHome = true;
    ui.dictationTargetDraft = ui.homeInput;
    ui.dictationPreview = '基线';
    ui.dictationBaseText = '基线';
    ui.dictationActive = () => true;
    const putsBefore = store.puts.length;
    ui.writeHomeDictationPreview('临时听写预览');
    assert.equal(ui.homeInput.text, '临时听写预览');
    assert.equal(store.puts.length, putsBefore, '听写预览回流不得触发入库');
    ui.persistMobileDraft(ui.homeInput);
    ui.persistActiveMobileDrafts();
    assert.equal(store.read('h', '').text, '基线', '听写预览不得覆盖草稿（含前后台/切主机持久化入口）');
    ui.restoreHomeDictationPreview(ui.homeInput, '临时听写预览', '基线');
    assert.equal(ui.homeInput.text, '基线');
    assert.equal(store.puts.length, putsBefore, '听写回滚不得触发入库');
  }

  // 12. 真实 MobileReferenceEditor 接线：草稿保持 raw 引用，选区刷新不得写成 display。
  {
    const store = new FakeStore();
    const mention = '@[同名](dsh-session:' + Buffer.from(JSON.stringify('id-a')).toString('base64url') + ')';
    const raw = '前' + mention + '后';
    const display = '前@同名后';
    store.seed('h', 's', raw, 1, false);
    const ui = makeShell(store);
    ui.setHostSession('h', 's');
    ui.sessionInput.draftHost = 'h'; ui.sessionInput.draftSession = 's';
    assert.equal(ui.restoreMobileDraft(ui.sessionInput, 'h', 's', false), true);
    assert.equal(ui.editorForRaw(raw).display, display, '应使用真实来源 MobileReferenceEditor');
    assert.equal(ui.composerRawText(), raw);
    ui.applyComposerSelection(display.length, display.length, ui.sessionInput, ui.editorRevision);
    assert.equal(store.read('h', 's').text, raw, '选区刷新必须保留 raw 引用原文');
    assert.equal(store.read('h', 's').caret, raw.length, '选区终点按显示坐标映射回 raw 光标');
  }
}

staticChecks();
if (process.argv.includes('--self-test')) selfTest();
console.log('check-mobile-draft-recovery: ok' + (process.argv.includes('--self-test') ? ' (self-test)' : ''));