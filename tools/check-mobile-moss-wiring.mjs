#!/usr/bin/env node
/** 真实手机壳、MOSS 循环和轮次判定，外设、权限、播报及会话传输全部在内存中模拟。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { setImmediate as tick } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';

const read = name => readFileSync(new URL('../phone/src/main/ets/mobile/Mobile' + name + '.ets', import.meta.url), 'utf8').replaceAll('\r', '');
const shell = read('Shell');
const method = name => {
  const found = shell.match(new RegExp('^  private (?:async )?' + name + '\\([\\s\\S]*?^  \\}', 'm'));
  assert.ok(found, name);
  return found[0];
};
const panel = shell.match(/MobileMossPanel\((\{[\s\S]*?\n        \})\)/)?.[1];
assert.ok(panel, 'MOSS 面板未接入');
const watch = method('applySnapshot').match(/    if \(this\.sheet === 'moss'\) \{[\s\S]*?\n    \}/)?.[0];
assert.ok(watch, 'MOSS 未订阅轮次变化');
const buttons = ['Home', 'Conversation'].map(target => {
  const builder = shell.match(new RegExp('^  ' + target + 'DictationButton\\(\\) \\{[\\s\\S]*?^  \\}', 'm'))?.[0];
  const handlers = builder?.match(/LongPressGesture\([^\n]*\.onAction\((\(\): void => \{[\s\S]*?\n    \})\)\)\s*\.onClick\((\(\) => \{[^\n]*?\})\)/);
  assert.ok(handlers, target + ' 麦克风短按与长按入口');
  return 'button' + target + '() { return { hold: ' + handlers[1] + ', tap: ' + handlers[2] + ' }; }';
});
const methods = ['mossCanRealtime', 'showRealtimeStart', 'toggleDictation', 'toggleHomeDictation', 'openMoss', 'startMoss', 'stopMoss', 'mossPermission',
  'mossAvailable', 'mossCreateSession', 'showSheet', 'closeSheet', 'beginDetailOpen', 'onForegroundActiveChanged',
  'archiveBlockStateFor', 'archiveSendBlocked'].map(method);
const code = [read('MossLoop'), read('MossTurn'), read('SecretDisplay'), 'class Shell {', ...methods, ...buttons,
  'panel() { return ' + panel + '; }',
  'receive(snapshot, selectionChanged) { this.snap = snapshot;\n' + watch + '\n}',
  '}', 'Shell'].join('\n').replace(/^import .*$/gm, '').replace(/^export /gm, '');

function fixture(js, home = false) {
  const log = { mic: [], read: [], sent: [], created: [], dictated: [], released: 0, stopped: 0, requested: 0 };
  class Voice {
    async start(_ctx, final, fail, partial) {
      log.mic.push({ final, fail, partial });
      return true;
    }
    async stop() { log.released++; }
  }
  class Permission {
    checkMicPermission() { return log.permission ? 'ask' : 'granted'; }
    requestMicPermission() { log.requested++; return log.permission; }
  }
  const Shell = runInNewContext(js, {
    MobileMossVoice: Voice, MobileDictationSystemEnv: Permission, MOBILE_DICTATION_PERMISSION_GRANTED: 'granted',
    MOBILE_DICTATION_PERMISSION_DENIED: 'denied', TAB_HOME: 'home', TAB_SESSIONS: 'sessions', TAB_TASKS: 'tasks',
    Speaker: { USER: 'user', ASSISTANT: 'assistant' }, TrajectoryKind: { MESSAGE: 'message' },
    COMPOSER_FOCUS_RESTORE_DELAY_MS: 1, getContext: () => ({}), speechText: text => text,
    setTimeout: () => 1, clearTimeout() {}
  });
  const snap = { connected: true, selectedSessionId: home ? '' : 'session', sessionActionHost: 7,
    pending: [], queued: [], archivedSessionIds: [], visibleCompletedTurn: 0, activeRetrySeq: 0,
    attachments: [{ receiptId: 'private' }], trajectory: [], replyForkSeq: new Map() };
  const hub = {
    snapshot: () => snap, terminalHostRevision: () => 7, newPromptId: () => 'voice-' + (log.sent.length + 1),
    async createSession(preset, current) {
      log.created.push(preset);
      if (log.creating) await log.creating;
      if (!current()) return undefined;
      snap.selectedSessionId = 'created';
      ui.receive(snap, true);
      return 'created';
    },
    async sendPreparedPrompt(id, text, files, request) {
      log.sent.push({ id, text, files: Array.from(files), request });
      return true;
    }
  };
  const ui = Object.assign(new Shell(), {
    launchUrl: 'http://127.0.0.1:3333/', snap, hub, active: true, appForegroundActive: true, tab: home ? 'home' : 'sessions', detailOpen: !home,
    sheet: '', activeHostId: '', composerHost: '', composerSession: snap.selectedSessionId, connectGeneration: 1,
    mossToken: 0, mossPhase: 'idle', readingEntryId: '', homeInput: { text: 'home draft', files: ['local'], agentPreset: 'base' },
    sessionInput: { text: 'session draft' }, pendingForSelected: () => snap.pending,
    readAloud: { busy: () => !!log.busy, start(_ctx, text, _auto, done) {
      log.read.push({ text, done }); return 'started';
    }, stop(callback) { if (callback === log.read.at(-1)?.done) log.stopped++; } },
    dictationActive: () => false, homeDictationActive: () => false, cancelComposerFocusRestore() {},
    getUIContext: () => ({ getFocusController: () => ({ clearFocus() {} }) }),
    armSheetTouchGuard() {}, syncPendingSheet() {}, resetSheetState() {
      if (this.mossLoop) this.stopMoss();
      this.sheet = '';
    },
    startDictation(target) { log.dictated.push(target); },
    prepareWorkspaceForNewSession: async () => true,
    flushSnapshotNow() { this.composerSession = snap.selectedSessionId; },
    conversationEntries: () => [], rebuildConversationRows() {}, dismissHistoryImage() {}, releaseImeUnderlayHold() {},
    cancelSessionPressPrefetch() {}, cancelDictation() {}, stopEffortStarTimer() {}, syncEffortStarTimer() {},
    scheduleComposerFocusRestore() {}
  });
  function open() { (home ? ui.buttonHome() : ui.buttonConversation()).tap(); }
  function answer(text, id = log.sent.at(-1).request) {
    const turn = ++snap.visibleCompletedTurn;
    const seq = turn * 10;
    snap.trajectory.push(
      { id: 'ev-' + seq, speaker: 'user', kind: 'message', humanPrompt: true, body: log.sent.at(-1).text, promptRequestId: id },
      { id: 'ev-' + (seq + 1), speaker: 'assistant', kind: 'message', body: text, artifactTurn: turn });
    snap.replyForkSeq.set('ev-' + (seq + 1), seq + 2);
    ui.receive(snap, false);
  }
  open();
  return { ui, snap, log, open, answer };
}

async function verify(source) {
  const js = stripTypeScriptTypes(source);
  for (const home of [false, true]) {
    const { ui, log } = fixture(js, home);
    await tick();
    assert.equal(ui.sheet, 'moss');
    assert.equal(ui.mossPhase, 'idle', '首次打开只展示选择');
    assert.equal(log.mic.length, 0);
    assert.equal(log.requested, 0);
    assert.equal(ui.panel().canRealtime, !home);
    ui.panel().onDictate();
    assert.equal(ui.sheet, '');
    assert.deepEqual(log.dictated, [home]);
    assert.equal(log.mic.length, 0);
    assert.equal(log.sent.length, 0);
    (home ? ui.buttonHome() : ui.buttonConversation()).hold();
    assert.deepEqual(log.dictated, [home, home], '长按只听写，不启动伴随');
    assert.equal(ui.sheet, '');
  }
  {
    const { ui, log, open } = fixture(js);
    const pending = Promise.withResolvers();
    log.permission = pending.promise;
    ui.panel().onStart();
    ui.panel().onStop();
    open();
    pending.resolve('granted');
    await tick();
    assert.equal(ui.mossPhase, 'idle');
    assert.equal(log.mic.length, 0, '关闭再打开后，上一弹窗的授权回调不能启动新录音');
    log.permission = Promise.resolve('denied');
    ui.panel().onStart();
    await tick();
    assert.equal(log.mic.length, 0);
    assert.equal(ui.mossConfirmedHost, undefined);
  }
  {
    const { ui, log, snap, answer } = fixture(js, true);
    ui.panel().onStart(); ui.panel().onStart(); await tick();
    assert.equal(ui.mossPhase, 'listening');
    assert.equal(log.mic.length, 1, '必须通过受控语音入口收音一次');
    for (let i = 0; i < 2; i++) {
      const mic = log.mic[i];
      mic.partial('草');
      assert.equal(ui.mossCaption, '草');
      assert.equal(log.sent.length, i);
      mic.final('第' + i + '句'); mic.final('重复终稿');
      await tick();
      assert.equal(ui.sheet, 'moss');
      assert.equal(ui.detailOpen, true);
      assert.equal(ui.mossPhase, 'waiting');
      assert.deepEqual(log.created, ['base']);
      assert.equal(log.released, i + 1);
      assert.equal(log.sent.length, i + 1);
      assert.deepEqual(log.sent[i], { id: 'created', text: '第' + i + '句', files: [], request: 'voice-' + (i + 1) });
      answer('回复' + i);
      assert.equal(ui.mossPhase, 'speaking');
      assert.equal(log.read[i].text, '回复' + i);
      log.read[i].done('playing'); log.read[i].done('paused');
      assert.equal(log.mic.length, i + 1);
      log.read[i].done('completed'); log.read[i].done('completed');
      await tick();
      assert.equal(log.mic.length, i + 2);
      assert.equal(ui.mossPhase, 'listening');
    }
    assert.equal(ui.homeInput.text, 'home draft');
    assert.deepEqual(ui.homeInput.files, ['local']);
    assert.equal(ui.sessionInput.text, 'session draft');
    assert.equal(snap.attachments[0].receiptId, 'private');
    ui.panel().onStop();
    log.mic.at(-1).final('结束后');
    await tick();
    assert.equal(log.sent.length, 2);
  }
  {
    const { ui, log, open } = fixture(js);
    ui.panel().onStart(); await tick();
    ui.panel().onStop(); open(); await tick();
    assert.equal(log.mic.length, 2, '明确开启后再次点击同一主机可直接开始');
    log.mic[0].partial('过期'); log.mic[0].final('过期');
    assert.equal(ui.mossCaption, '');
    assert.equal(log.sent.length, 0);
    ui.appForegroundActive = false; ui.onForegroundActiveChanged();
    assert.equal(ui.mossPhase, 'idle');
    assert.equal(log.released, 2);
    ui.appForegroundActive = true; ui.onForegroundActiveChanged();
    await tick();
    assert.equal(log.mic.length, 2, '回到前台不自动重开');
    ui.closeSheet(); ui.composerHost = ui.activeHostId = 'remote'; open();
    await tick();
    assert.equal(log.mic.length, 2, '新主机需重新确认');
  }
  {
    const { ui, log, answer } = fixture(js);
    ui.panel().onStart(); await tick();
    log.mic[0].final('提问'); await tick();
    answer('不应朗读', 'old-request');
    assert.equal(log.read.length, 0);
    assert.equal(ui.mossPhase, 'idle');
  }
  {
    const { ui, log, answer } = fixture(js);
    ui.panel().onStart(); await tick();
    log.mic[0].final('提问'); await tick(); answer('回答 sk-' + '0123456789'.repeat(3));
    assert.match(log.read[0].text, /^回答 sk-01234\*+$/, '敏感值在朗读前已遮蔽');
    ui.panel().onStop();
    assert.equal(log.stopped, 1);
    log.read[0].done('completed'); await tick();
    assert.equal(log.mic.length, 1);
  }
  for (const reason of ['stop', 'tab']) {
    const { ui, log } = fixture(js, true);
    const create = Promise.withResolvers();
    log.creating = create.promise;
    ui.panel().onStart(); await tick(); log.mic[0].final('创建'); await tick();
    assert.equal(ui.mossCreating, true);
    if (reason === 'stop') ui.panel().onStop();
    else ui.tab = 'tasks';
    create.resolve(); await tick();
    assert.equal(log.sent.length, 0, '创建会话途中离开首页不得发送：' + reason);
  }
  for (const reason of ['stop', 'background', 'generation', 'session', 'host', 'running', 'reader']) {
    const { ui, log, snap } = fixture(js);
    const auth = Promise.withResolvers();
    log.permission = auth.promise;
    ui.panel().onStart();
    assert.equal(log.requested, 1);
    if (reason === 'stop') ui.panel().onStop();
    if (reason === 'background') { ui.appForegroundActive = false; ui.onForegroundActiveChanged(); }
    if (reason === 'generation') ui.connectGeneration++;
    if (reason === 'session') snap.selectedSessionId = 'other';
    if (reason === 'host') ui.activeHostId = 'remote';
    if (reason === 'running') snap.running = true;
    if (reason === 'reader') log.busy = true;
    auth.resolve('granted'); await tick();
    assert.equal(log.mic.length, 0, '迟到的授权不得收音：' + reason);
    assert.equal(log.sent.length, 0);
  }
}

assert.match(method('resetSheetState'), /if \(this\.mossLoop\) \{ this\.stopMoss\(\); \}/);
await verify(code);
if (process.argv.includes('--self-test')) {
  const changes = [
    ['this.mossConfirmedHost === this.activeHostId', 'true'],
    ['this.startDictation(home);', 'this.startDictation(!home);'],
    ['this.startDictation(false);', 'this.startDictation(true);'],
    ['ticket === this.mossToken && this.active', 'this.active'],
    ['this.connectGeneration === generation &&', ''],
    ['if (!this.appForegroundActive && this.mossLoop)', 'if (false)'],
    ['this.hub.sendPreparedPrompt(session, text, [], requestId)', 'this.hub.sendPreparedPrompt(session, text, this.snap.attachments, requestId)'],
    ['this.hub.sendPreparedPrompt(session, text, [], requestId)', 'this.hub.sendPreparedPrompt(session, this.homeInput.text, [], requestId)'],
    ['if (callback) { this.readAloud.stop(callback); }', ''],
    ['speechText(maskedDisplay(text))', 'speechText(text)'],
    ['!await this.mossPermission(context) || !current() || this.readAloud.busy() ||', '!await this.mossPermission(context) || !current() ||'],
    ['(session && !mossTurnAvailable(this.hub.snapshot()))) { return false; }\n        this.mossCaption', 'false) { return false; }\n        this.mossCaption'],
    ["!(this.sheet === 'moss' && this.mossCreating)", 'true'],
    ['this.mossLoop?.refresh();', '']
  ];
  for (const [from, to] of changes) {
    const mutant = code.replace(from, to);
    assert.notEqual(mutant, code, from);
    await assert.rejects(verify(mutant), assert.AssertionError, from);
  }
  console.log('自测检出 ' + changes.length + ' 项变异');
}
console.log('PASS MOSS 手机接线：选择、听写、权限、前后台、首页新会话、两轮对话、草稿隔离与过期请求');
