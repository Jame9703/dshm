#!/usr/bin/env node
/**
 * 离线门禁：已归档会话只读展示、手动取消归档恢复输入、禁发与异步回包隔离。
 * 仅读取仓库源码与资源，不连接设备、主机或网络。
 * Usage: node tools/check-mobile-archive-ui.mjs [--self-test]
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const shellFile = 'phone/src/main/ets/mobile/MobileShell.ets';
const resourceFile = 'phone/src/main/resources/base/element/mobile_archive_restore.json';

const method = (source, name) => {
  const found = source.match(new RegExp('^  (?:private )?(?:async )?' + name + '\\([\\s\\S]*?^  \\}', 'm'));
  assert.ok(found, '找不到方法 ' + name);
  return found[0];
};

function compile(source) {
  const names = ['archiveBlockStateFor', 'archiveSendBlocked', 'archiveRestoreKeyFor', 'archiveRestoreCurrentKey',
    'archiveRestoreBusyCurrent', 'archiveRestoreErrorText', 'archiveRestoreOwnerCurrent', 'restoreArchivedCurrent'];
  const code = ['class Shell {', ...names.map(name => method(source, name)), '}', '({ Shell })'].join('\n');
  return runInNewContext(stripTypeScriptTypes(code), {
    localized: (_context, id) => String(id).replace('app.string.', ''),
    getContext: () => ({}),
    $r: id => id
  });
}

function createSnapshot(selected, archived, parent = '', sessions = undefined) {
  return {
    selectedSessionId: selected,
    archivedSessionIds: archived,
    subagentParentId: parent,
    sessions: sessions ?? [
      { id: 'A', origin: '', parentSessionId: '' },
      { id: 'B', origin: '', parentSessionId: '' },
      { id: 'P', origin: '', parentSessionId: '' },
      { id: 'child', origin: 'subagent', parentSessionId: 'P' },
      { id: 'grand', origin: 'subagent', parentSessionId: 'child' },
      { id: 'fork', origin: 'side', parentSessionId: 'P' }
    ],
    attachments: [{ receiptId: 'att-keep', name: 'keep.txt' }]
  };
}

function fixture(classes, options = {}) {
  const snapshot = options.snapshot ?? createSnapshot('A', ['A']);
  const draft = { text: '保留草稿', version: 3, caret: 2 };
  let dismissed = 0;
  const hub = {
    snapshotValue: snapshot,
    unarchiveCalls: [],
    refreshCalls: 0,
    sendCalls: 0,
    reply: async () => {
      hub.snapshotValue = { ...hub.snapshotValue, archivedSessionIds: [] };
      return { code: 'session.unarchived', params: {} };
    },
    snapshot() { return hub.snapshotValue; },
    async unarchiveSession(sid) { hub.unarchiveCalls.push(sid); return await hub.reply(sid); },
    async refreshSessions() { hub.refreshCalls++; return true; },
    async sendPrompt() { hub.sendCalls++; return true; }
  };
  const ui = new classes.Shell();
  Object.assign(ui, {
    hub, active: true, detailOpen: true, connectBusy: false, sending: false, attachBusy: false,
    activeHostId: 'h1', composerHost: 'h1', composerSession: 'A', composerKey: '2:h1:A', connectGeneration: 7,
    snap: snapshot, pendingArchivedIds: ['A'], pendingUnarchivedIds: [],
    archiveSnackBar: { dismiss() { dismissed++; } },
    archiveRestoreTicket: 0, archiveRestoreBusyKey: '', archiveRestoreError: '', archiveRestoreErrorKey: '',
    notice: '', sessionInput: draft, selectComposerCalls: 0, flushes: 0,
    flushSnapshotNow() { ui.flushes++; ui.snap = hub.snapshotValue; },
    selectComposer() { ui.selectComposerCalls++; }
  });
  return { ui, hub, draft, snapshot, dismissed: () => dismissed };
}

async function verify(source) {
  const resources = JSON.parse(read(resourceFile)).string;
  const resourceMap = new Map(resources.map(row => [row.name, row.value]));
  for (const name of ['mobile_archive_readonly_title', 'mobile_archive_readonly_hint', 'mobile_archive_restore_action',
    'mobile_archive_restore_retry', 'mobile_archive_restoring', 'mobile_archive_restore_failed',
    'mobile_archive_restore_retry_hint', 'mobile_archive_send_blocked', 'mobile_archive_parent_title',
    'mobile_archive_parent_blocked']) {
    assert.equal(typeof resourceMap.get(name), 'string', '资源缺失 ' + name);
    assert.ok(resourceMap.get(name).trim().length > 0, '资源文案为空 ' + name);
  }

  const sendDraft = method(source, 'sendDraft');
  assert.ok(sendDraft.includes('if (this.archiveSendBlocked()) {'), '发送入口必须拦截已归档会话');
  assert.ok(sendDraft.includes('const sendGeneration: number = this.connectGeneration;'), '发送必须记录连接代际');
  assert.ok((sendDraft.match(/this\.archiveSendBlocked\(\)/g) || []).length >= 5,
    '发送入口、斜杠异步等待与命令/提示词提交前都必须复查归档态');
  assert.ok(sendDraft.includes('sendHost !== this.composerHost') &&
    sendDraft.includes('sendGeneration !== this.connectGeneration'), '异步发送前必须校验主机与代际');
  const suggest = method(source, 'suggestionTargetAvailable');
  assert.ok(suggest.includes('if (this.archiveSendBlocked()) {') && suggest.includes('return false;'),
    '已归档会话不得展示或接受发送建议');
  const sendBlocked = method(source, 'archiveSendBlocked');
  assert.ok(sendBlocked.includes('this.archiveBlockStateFor(this.snap) !== 0') &&
    sendBlocked.includes('this.archiveBlockStateFor(this.hub.snapshot()) !== 0'), '发送拦截必须同时看 UI 与 Hub 快照');

  const title = method(source, 'detailTitleBarContent');
  assert.ok(title.includes("if (this.archiveBlockStateFor(this.snap) === 0) {\n        items.push({") &&
    title.includes('this.archiveCurrentSession()'), '标题栏仅在未归档时提供归档操作，避免重复归档');

  assert.ok(source.includes("} else if (this.archiveBlockStateFor(this.snap) === 2) {\n          this.ArchiveNoticeHost(true)") &&
    source.includes("} else if (this.archiveBlockStateFor(this.snap) === 1) {\n          this.ArchiveNoticeHost(false)") &&
    /} else \{\n          this\.ConversationComposer\(\)\n        \}/.test(source),
    '会话页必须按归档状态替换输入并在恢复后原地回到正常输入');
  assert.ok(source.includes('LazyForEach(this.conversationRowSource,') && source.includes('this.ConversationView()'),
    '归档消息页仍保留只读消息列表');

  const host = method(source, 'ArchiveNoticeHost');
  assert.ok(host.includes('MobileSheetActions({ actionHeight: this.archiveNoticeHeight(forParent) })') &&
    host.includes('this.ArchivedSubagentNotice()') && host.includes('this.ArchivedComposerNotice()'));
  const notice = method(source, 'ArchivedComposerNotice');
  assert.ok(notice.includes("$r('app.string.mobile_archive_readonly_title')") &&
    notice.includes("$r('app.string.mobile_archive_readonly_hint')") &&
    notice.includes("$r('app.string.mobile_archive_restore_action')") &&
    notice.includes("$r('app.string.mobile_archive_restore_retry')") &&
    notice.includes("$r('app.string.mobile_archive_restoring')") &&
    notice.includes('this.archiveRestoreErrorText()') && notice.includes('this.archiveRestoreBusyCurrent()'),
    '归档输入区必须有只读说明、取消归档主按钮、失败重试和加载态');
  assert.ok(notice.includes('.backgroundColor(this.materialSupported ? Color.Transparent : Light.ACCENT)') &&
    notice.includes('.systemMaterial(actionButtonMaterial(this.systemAccentTint()))') &&
    notice.includes('this.restoreArchivedCurrent()') && notice.includes('.enabled(!this.archiveRestoreBusyCurrent() && !this.connectBusy)') &&
    notice.includes('.onClick((): void => { this.restoreArchivedCurrent().catch((_err: Object): void => {}); })'),
    '取消归档必须是沉浸光感主按钮、请求中禁用且保持原点击逻辑');
  assert.ok(!notice.includes('sendDraft') && !notice.includes('sendPrompt') && !notice.includes('ConversationComposer'),
    '归档占位区不得保留发送入口');
  const subagentNotice = method(source, 'ArchivedSubagentNotice');
  assert.ok(subagentNotice.includes("$r('app.string.mobile_archive_parent_blocked')") &&
    subagentNotice.includes('this.returnToParent()') && !subagentNotice.includes('restoreArchivedCurrent') &&
    subagentNotice.includes('.backgroundColor(this.materialSupported ? Color.Transparent : Light.ACCENT)') &&
    subagentNotice.includes('.systemMaterial(actionButtonMaterial(this.systemAccentTint()))') &&
    subagentNotice.includes('.onClick((): void => { this.returnToParent(); })'),
    '子代理父会话归档时只能提示并由沉浸光感主按钮返回主会话操作');

  const assertArchiveNoticeCard = (builder, label) => {
    assert.ok(/\.backgroundColor\(this\.archiveNoticeTint\(\)\)/.test(builder),
      label + '必须直接使用 archiveNoticeTint() 半透明底');
    assert.ok(/\.systemMaterial\(tintedMaterial\('thick',\s*false,/.test(builder),
      label + '必须直接使用 thick 沉浸光感蒙层（非着色蒙层）');
    assert.ok(!/\.backgroundColor\(this\.materialSupported \? Color\.Transparent : Light\.CARD_STRONG\)/.test(builder),
      label + '不得退回材质下透明/非材质纯色的旧底色分支');
    assert.equal((builder.match(/tintedMaterial\('thick',\s*false,/g) || []).length, 1,
      label + '只应有一处 thick 沉浸光感蒙层');
  };
  assertArchiveNoticeCard(notice, '归档只读提示父卡片');
  assertArchiveNoticeCard(subagentNotice, '子代理归档只读提示父卡片');

  const noticeTint = method(source, 'archiveNoticeTint');
  assert.ok(noticeTint.includes('materialSupported') &&
    (noticeTint.includes('Light.CARD_STRONG') ||
      (noticeTint.includes('#EB1A1C22') && noticeTint.includes('#F7FFFFFF'))),
    'archiveNoticeTint 必须在非材质环境回退 Light.CARD_STRONG');
  assert.ok(/nativeDark|isNativeDark/.test(noticeTint), 'archiveNoticeTint 必须区分深浅主题');
  const tintHexes = [...new Set([...noticeTint.matchAll(/'#([0-9A-Fa-f]{8})'/g)]
    .map(match => match[1].toUpperCase())
    .filter(hex => hex !== 'EB1A1C22' && hex !== 'F7FFFFFF'))];
  assert.ok(tintHexes.length >= 2, 'archiveNoticeTint 必须为深浅主题分别提供半透明底色');
  for (const hex of tintHexes) {
    const alpha = parseInt(hex.slice(0, 2), 16);
    assert.ok(alpha < 0xFF && alpha >= 0x4D && alpha <= 0xEB,
      'archiveNoticeTint 底色不透明度必须适当（既非全不透明也非过淡）：' + hex);
  }

  const restore = method(source, 'restoreArchivedCurrent');
  assert.ok(restore.includes('this.hub.unarchiveSession(sid)'), '取消归档必须走现有 hub.unarchiveSession');
  assert.ok(restore.includes('this.hub.refreshSessions()'), '取消归档成功必须刷新会话名单');
  assert.ok(restore.includes('this.flushSnapshotNow()') && restore.includes('this.detailOpen'),
    '恢复后原地刷新快照并保留详情页');
  assert.ok(restore.includes('if (this.archiveRestoreBusyKey === key) {'), '同一主机会话代际必须防重复取消归档');
  assert.ok(restore.includes('this.activeHostId === host && this.composerHost === host') &&
    restore.includes('this.connectGeneration === generation'), '取消归档回包必须校验主机与代际');
  assert.ok(restore.includes('this.archiveRestoreOwnerCurrent(host, sid, generation)'));
  const owner = method(source, 'archiveRestoreOwnerCurrent');
  assert.ok(owner.includes('this.archiveRestoreCurrentKey()') && owner.includes('sid === this.snap.selectedSessionId') &&
    owner.includes('sid === this.hub.snapshot().selectedSessionId'), '回包必须校验会话与视图归属');
  assert.ok(restore.includes('this.archiveRestoreErrorKey = key;') && restore.includes('finally {'),
    '失败必须记录当前请求错误并释放忙碌态以便重试');
  for (const forbidden of ['sendDraft', 'sendPrompt', 'executeCommand', 'acknowledgeSessionInput', 'selectComposer(',
    'detailOpen = false', 'sessionInput', '.attachments', 'pendingAttachments']) {
    assert.ok(!restore.includes(forbidden), '取消归档不得自动发送、导航或改动草稿附件：' + forbidden);
  }

  // 纯状态计算：主会话、子代理祖先链与独立 fork 例外。
  const { Shell } = compile(source);
  const pure = new Shell();
  const sessions = createSnapshot('A', []).sessions;
  assert.equal(pure.archiveBlockStateFor({ selectedSessionId: 'A' }), 0, '缺省归档字段必须安全回落');
  assert.equal(pure.archiveBlockStateFor(createSnapshot('A', [])), 0);
  assert.equal(pure.archiveBlockStateFor(createSnapshot('A', ['A'])), 1);
  assert.equal(pure.archiveBlockStateFor(createSnapshot('B', ['A'])), 0);
  const parentArchived = createSnapshot('child', ['P'], 'P', sessions);
  assert.equal(pure.archiveBlockStateFor(parentArchived), 2, '子代理父归档必须只读');
  assert.equal(pure.archiveBlockStateFor(createSnapshot('grand', ['P'], 'child', sessions)), 2,
    '子代理祖先链归档必须只读');
  assert.equal(pure.archiveBlockStateFor(createSnapshot('ghost', ['P'], 'P', sessions)), 2,
    '缺失行时仍按 selectedSubagentParentId 追溯');
  assert.equal(pure.archiveBlockStateFor(createSnapshot('child', ['child'], 'P', sessions)), 2,
    '子代理自身归档同样阻止发送');
  assert.equal(pure.archiveBlockStateFor(createSnapshot('fork', ['P'], '', sessions)), 0,
    '独立 fork 不继承父会话归档');
  assert.equal(pure.archiveBlockStateFor(createSnapshot('fork', ['P'], 'P', sessions)), 0,
    '非 subagent origin 不按子代理链处理');
  const cycle = [{ id: 'x', origin: 'subagent', parentSessionId: 'y' }, { id: 'y', origin: 'subagent', parentSessionId: 'x' }];
  assert.equal(pure.archiveBlockStateFor(createSnapshot('x', ['other'], 'y', cycle)), 0, '循环祖先链必须终止');

  // 取消归档成功：防重复、刷新名单、保留草稿附件、不自动发送。
  {
    const { ui, hub, draft } = fixture({ Shell });
    const pending = ui.restoreArchivedCurrent();
    const duplicate = ui.restoreArchivedCurrent();
    await duplicate;
    await pending;
    assert.equal(hub.unarchiveCalls.length, 1, '并发点击只能发出一次取消归档');
    assert.equal(hub.unarchiveCalls[0], 'A');
    assert.equal(ui.flushes, 1);
    assert.equal(hub.refreshCalls, 1, '成功必须刷新名单');
    assert.equal(hub.sendCalls, 0, '恢复后绝不自动补发');
    assert.equal(ui.sessionInput, draft);
    assert.equal(ui.sessionInput.text, '保留草稿');
    assert.equal(hub.snapshotValue.attachments.length, 1, '附件必须保留');
    assert.equal(ui.pendingArchivedIds.length, 0);
    assert.equal(ui.pendingUnarchivedIds.length, 0);
    assert.equal(ui.detailOpen, true);
    assert.equal(ui.selectComposerCalls, 0, '恢复后不得重建或跳转会话');
    assert.equal(ui.snap.selectedSessionId, 'A');
    assert.equal(ui.archiveBlockStateFor(ui.snap), 0, '恢复后原地回到正常输入');
    assert.equal(ui.archiveRestoreBusyKey, '');
  }

  // 失败可重试：失败保留草稿、显示错误、释放忙碌态；再次点击成功恢复。
  {
    const { ui, hub, draft } = fixture({ Shell });
    let fail = true;
    hub.reply = async () => {
      if (fail) {
        return { code: 'unarchive.failed', params: { reason: 'offline' } };
      }
      hub.snapshotValue = { ...hub.snapshotValue, archivedSessionIds: [] };
      return { code: 'session.unarchived', params: {} };
    };
    await ui.restoreArchivedCurrent();
    assert.equal(hub.unarchiveCalls.length, 1);
    assert.ok(ui.archiveRestoreErrorText().includes('offline'), '失败原因必须反馈给用户');
    assert.equal(ui.archiveRestoreBusyKey, '', '失败后必须可重试');
    assert.equal(ui.sessionInput, draft);
    assert.equal(ui.detailOpen, true);
    assert.equal(ui.flushes, 0);
    assert.equal(ui.archiveBlockStateFor(ui.snap), 1, '失败后仍保持归档只读');
    fail = false;
    await ui.restoreArchivedCurrent();
    assert.equal(hub.unarchiveCalls.length, 2, '重试应发起第二次取消归档');
    assert.equal(ui.archiveRestoreErrorText(), '');
    assert.equal(ui.flushes, 1);
    assert.equal(hub.refreshCalls, 1);
    assert.equal(hub.sendCalls, 0);
    assert.equal(ui.sessionInput, draft);
    assert.equal(ui.archiveBlockStateFor(ui.snap), 0);
  }

  // 异常失败也必须可重试且不丢草稿。
  {
    const { ui, hub, draft } = fixture({ Shell });
    hub.reply = async () => { throw new Error('network'); };
    await ui.restoreArchivedCurrent();
    assert.equal(hub.unarchiveCalls.length, 1);
    assert.ok(ui.archiveRestoreErrorText().length > 0, '异常失败必须提示');
    assert.equal(ui.archiveRestoreBusyKey, '');
    assert.equal(ui.sessionInput, draft);
    assert.equal(ui.flushes, 0);
  }

  // 跨主机 / 跨会话 / 跨代际回包不得影响当前页面。
  for (const boundary of ['host', 'session', 'generation']) {
    const { ui, hub, snapshot } = fixture({ Shell });
    const deferred = Promise.withResolvers();
    hub.reply = () => deferred.promise;
    const request = ui.restoreArchivedCurrent();
    if (boundary === 'host') {
      ui.activeHostId = 'h2';
    } else if (boundary === 'session') {
      const next = createSnapshot('B', ['A']);
      ui.snap = next;
      hub.snapshotValue = next;
      ui.composerSession = 'B';
      ui.composerKey = '2:h1:B';
    } else {
      ui.connectGeneration++;
    }
    deferred.resolve({ code: 'session.unarchived', params: {} });
    await request;
    assert.equal(ui.flushes, 0, '过期回包不得刷新当前页面 ' + boundary);
    assert.equal(hub.refreshCalls, 0, '过期回包不得刷新当前名单 ' + boundary);
    assert.equal(ui.archiveRestoreErrorText(), '', '过期回包不得写入当前错误 ' + boundary);
    assert.equal(ui.archiveRestoreBusyKey, '', '过期请求结束后应释放自身忙碌标记 ' + boundary);
    assert.equal(ui.detailOpen, true);
    assert.equal(ui.snap.selectedSessionId, boundary === 'session' ? 'B' : 'A');
    assert.equal(ui.sessionInput.text, '保留草稿');
    assert.equal(snapshot.attachments.length, 1);
  }

  // 过期失败回包同样不得在当前会话弹出错误。
  {
    const { ui, hub } = fixture({ Shell });
    const deferred = Promise.withResolvers();
    hub.reply = () => deferred.promise;
    const request = ui.restoreArchivedCurrent();
    ui.connectGeneration++;
    deferred.resolve({ code: 'unarchive.failed', params: { reason: 'stale' } });
    await request;
    assert.equal(ui.archiveRestoreErrorText(), '', '跨代际失败回包必须忽略');
    assert.equal(ui.archiveRestoreBusyKey, '');
  }

  // 主机/会话不一致、忙碌、子代理或未归档状态不得发起取消归档。
  {
    const { ui, hub } = fixture({ Shell });
    ui.activeHostId = 'other';
    await ui.restoreArchivedCurrent();
    assert.equal(hub.unarchiveCalls.length, 0, '主机不一致不得取消归档');
    ui.activeHostId = 'h1';
    ui.sending = true;
    await ui.restoreArchivedCurrent();
    assert.equal(hub.unarchiveCalls.length, 0, '发送中不得并发取消归档');
    ui.sending = false;
    ui.connectBusy = true;
    await ui.restoreArchivedCurrent();
    assert.equal(hub.unarchiveCalls.length, 0, '连接中不得取消归档');
    ui.connectBusy = false;
    const sub = fixture({ Shell }, { snapshot: createSnapshot('child', ['P'], 'P') });
    sub.ui.composerSession = 'child';
    await sub.ui.restoreArchivedCurrent();
    assert.equal(sub.hub.unarchiveCalls.length, 0, '子代理不得直接取消父会话归档');
    const normal = fixture({ Shell }, { snapshot: createSnapshot('A', []) });
    await normal.ui.restoreArchivedCurrent();
    assert.equal(normal.hub.unarchiveCalls.length, 0, '未归档会话不得触发取消归档');
  }
}

const source = read(shellFile);
await verify(source);

if (process.argv.includes('--self-test')) {
  const cases = [
    ['    if (archived.includes(cursor)) {\n        return 2;\n      }', '    if (false) {\n        return 2;\n      }',
      '子代理祖先归档判定失效'],
    ["    if (this.archiveSendBlocked()) {\n      this.notice = localized(getContext(this), $r('app.string.mobile_archive_send_blocked'));",
      "    if (false) {\n      this.notice = localized(getContext(this), $r('app.string.mobile_archive_send_blocked'));",
      '发送入口归档拦截缺失'],
    ['    if (this.archiveSendBlocked()) {\n      return false;\n    }\n    return true;\n  }\n\n  private suggestionIdentityAt',
      '    return true;\n  }\n\n  private suggestionIdentityAt', '建议入口归档拦截缺失'],
    ['    if (this.archiveRestoreBusyKey === key) {\n      return;\n    }', '    if (false) {\n      return;\n    }',
      '重复取消归档防抖缺失'],
    ['    return this.active && this.detailOpen && host === this.activeHostId && host === this.composerHost &&',
      '    return this.active && this.detailOpen &&', '回包主机归属校验缺失'],
    ['          this.flushSnapshotNow();\n          this.hub.refreshSessions().catch((_err: Object): void => {});',
      "          this.flushSnapshotNow();\n          this.hub.sendPrompt('auto', false, 'x');\n          this.hub.refreshSessions().catch((_err: Object): void => {});",
      '恢复后自动补发'],
    ["          this.archiveRestoreErrorKey = '';\n          this.flushSnapshotNow();\n          this.hub.refreshSessions().catch((_err: Object): void => {});",
      "          this.archiveRestoreErrorKey = '';\n          this.flushSnapshotNow();\n          Promise.resolve();",
      '恢复后未刷新名单'],
    ['    if (this.archiveBlockStateFor(this.snap) === 0) {\n        items.push({',
      '    if (true) {\n        items.push({', '标题栏重复归档'],
    ["        } else if (this.archiveBlockStateFor(this.snap) === 1) {\n          this.ArchiveNoticeHost(false)",
      "        } else if (false) {\n          this.ArchiveNoticeHost(false)", '归档输入区未替换']
  ];
  for (const [from, to, label] of cases) {
    const mutated = source.replace(from, to);
    assert.notEqual(mutated, source, '自测变异未生效 ' + label);
    await assert.rejects(async () => { await verify(mutated); }, assert.AssertionError, label);
  }
  const noticeCases = [
    ['ArchivedComposerNotice', /\.systemMaterial\(tintedMaterial\('thick',\s*false,/,
      ".systemMaterial(tintedMaterial('regular', false,", '归档只读提示父卡片失去厚材质蒙层'],
    ['ArchivedComposerNotice', /\.backgroundColor\(this\.archiveNoticeTint\(\)\)/,
      '.backgroundColor(this.materialSupported ? Color.Transparent : Light.CARD_STRONG)', '归档只读提示父卡片失去半透明底色'],
    ['ArchivedSubagentNotice', /\.systemMaterial\(tintedMaterial\('thick',\s*false,/,
      ".systemMaterial(tintedMaterial('regular', false,", '子代理归档父卡片失去厚材质蒙层'],
    ['ArchivedSubagentNotice', /\.backgroundColor\(this\.archiveNoticeTint\(\)\)/,
      '.backgroundColor(this.materialSupported ? Color.Transparent : Light.CARD_STRONG)', '子代理归档父卡片失去半透明底色'],
    ['archiveNoticeTint', /Light\.CARD_STRONG|'#(?:EB1A1C22|F7FFFFFF)'/i, 'Color.Transparent', '归档提示底色失去 CARD_STRONG 回退'],
    ['archiveNoticeTint', /#([0-9A-Fa-f]{2})([0-9A-Fa-f]{6})/g, '#FF$2', '归档提示底色变为全不透明'],
    ['archiveNoticeTint', /materialSupported/g, 'false', '归档提示底色失去非材质回退分支条件']
  ];
  for (const [builderName, from, to, label] of noticeCases) {
    const builder = method(source, builderName);
    const changed = builder.replace(from, to);
    assert.notEqual(changed, builder, '自测变异未生效 ' + label);
    const mutated = source.replace(builder, changed);
    assert.notEqual(mutated, source, '自测变异未生效 ' + label);
    await assert.rejects(async () => { await verify(mutated); }, assert.AssertionError, label);
  }
}

console.log('PASS 归档会话只读 UI 与手动取消归档：标题去重、子代理提示、父卡片沉浸光感蒙层与半透明底回退、禁发绕过、草稿附件保留、失败重试与过期回包隔离');