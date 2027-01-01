#!/usr/bin/env node
/**
 * 离线门禁：手机输入框上方目标条的快捷暂停/恢复、状态与轮次进度。
 * 只读仓库源码与资源，不连接设备、主机或网络。
 * Usage: node tools/check-mobile-goal-toggle.mjs [--self-test]
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const shellFile = 'phone/src/main/ets/mobile/MobileShell.ets';
const resourceFile = 'phone/src/main/resources/base/element/mobile_goal_toggle.json';

const method = (source, name) => {
  const found = source.match(new RegExp('^  (?:private )?(?:async )?' + name + '\\([\\s\\S]*?^  \\}', 'm'));
  assert.ok(found, '找不到方法 ' + name);
  return found[0];
};
const compact = text => text.replace(/^\s*\/\/[^\n]*|\/\*[\s\S]*?\*\//gm, '').replace(/\s+/g, '');

const methodNames = [
  'archiveBlockStateFor', 'goalEditorLocked', 'goalToggleVisible', 'goalHasRoundLimit', 'goalProgressText', 'goalExhausted', 'canResumeGoal',
  'goalCanPause', 'goalStateLabel', 'goalEditorStale', 'goalBarStateLabel', 'goalBarDetail', 'goalToggleLabel',
  'goalToggleHint', 'goalWriteBlockedLocal', 'goalWriteBlocked', 'goalWriteBlockedIn', 'goalActionKeyFor',
  'goalTogglePending', 'goalToggleEnabled', 'goalContextCurrent', 'goalContextCurrentIn', 'goalRevisionNear',
  'goalTargetCurrent', 'goalTargetCurrentIn', 'goalActionStillOwned',
  'goalClearedStillOwned', 'toggleGoalFromBar', 'goalDraftChanged', 'goalRoundsValid', 'currentGoalEditor', 'submitSessionGoal',
  'canExtendGoalDraft', 'extendGoalDraft', 'goalEditorBusy'
];

function compile(source) {
  const code = ['class Shell {', ...methodNames.map(name => method(source, name)), '}', '({ Shell })'].join('\n');
  return runInNewContext(stripTypeScriptTypes(code), {
    maskedDisplay: value => value.replace('secret', '***'),
    $r: id => String(id).replace('app.string.', ''),
    actionError: (note, allowed) => allowed.includes(note.code) ? '' : (note.message || note.code || 'error')
  });
}

function makeSnapshot(overrides = {}) {
  return {
    selectedSessionId: 'A',
    archivedSessionIds: [],
    subagentParentId: '',
    subagentReadOnly: false,
    goalText: '持续推进测试目标',
    goalId: 'g1',
    goalRevision: 2,
    goalPhase: 'active',
    goalActivation: 'armed',
    goalBlockedReason: '',
    goalRoundsStarted: 1,
    goalMaxRounds: 5,
    attachments: [{ receiptId: 'att-1', name: 'keep.txt' }],
    sessions: [{ id: 'A', origin: '', parentSessionId: '' }],
    planActive: false,
    planPending: false,
    ...overrides
  };
}

function fixture(Shell, options = {}) {
  const snap = makeSnapshot(options.snap);
  const hubSnap = makeSnapshot(options.hubSnap ?? options.snap);
  const calls = [];
  const toasts = [];
  let refreshes = 0;
  let closeCalls = 0;
  let snapshotCalls = 0;
  const hub = {
    snapshot() { snapshotCalls++; return hubSnap; },
    async pauseGoal(id, revision) {
      calls.push(['pause', id, revision]);
      if (options.onPause) return await options.onPause(id, revision, hubSnap);
      hubSnap.goalPhase = 'paused';
      hubSnap.goalActivation = '';
      hubSnap.goalRevision = revision + 1;
      return { code: 'goal.paused' };
    },
    async resumeGoal(id, revision) {
      calls.push(['resume', id, revision]);
      if (options.onResume) return await options.onResume(id, revision, hubSnap);
      hubSnap.goalPhase = 'active';
      hubSnap.goalActivation = 'armed';
      hubSnap.goalRevision = revision + 1;
      return { code: 'goal.resumed' };
    },
    async createGoal(objective, rounds) {
      calls.push(['create', objective, rounds]);
      hubSnap.goalId = 'g-new';
      hubSnap.goalRevision = 1;
      hubSnap.goalPhase = 'active';
      hubSnap.goalActivation = 'armed';
      return { code: 'goal.created' };
    },
    async editGoal(objective, id, revision, rounds) {
      calls.push(['edit', objective, id, revision, rounds]);
      hubSnap.goalRevision = revision + 1;
      return { code: 'goal.edited' };
    },
    async clearGoal(id, revision) {
      calls.push(['clear', id, revision]);
      hubSnap.goalId = '';
      hubSnap.goalRevision = 0;
      hubSnap.goalPhase = '';
      return { code: 'goal.cleared' };
    },
    async refreshGoal() { refreshes++; }
  };
  const ui = new Shell();
  Object.assign(ui, {
    hub,
    active: true,
    detailOpen: true,
    activeHostId: 'h1',
    composerHost: 'h1',
    connectGeneration: 3,
    snap,
    sheet: '',
    goalSession: '',
    goalHost: '',
    goalGeneration: -1,
    goalRequest: 0,
    sessionGoalBusy: false,
    goalActionPendingKeys: [],
    editingGoalId: '',
    editingGoalRevision: 0,
    goalRoundsDraft: '5',
    homeGoalDraft: '目标编辑草稿',
    sessionInput: { text: '输入草稿', files: ['f-1'] },
    getUIContext() {
      return { getPromptAction() { return { showToast(opts) { toasts.push(opts.message); } }; } };
    },
    closeSheet() {
      closeCalls++;
      ui.sheet = '';
      ui.goalRequest++;
    }
  });
  return {
    ui, hub, snap, hubSnap, calls, toasts,
    refreshes: () => refreshes,
    closeCalls: () => closeCalls,
    snapshotCalls: () => snapshotCalls
  };
}

function openEditor(ui, operation = 'pause') {
  ui.sheet = 'sessionGoal';
  ui.goalRequest = 1;
  ui.goalSession = 'A';
  ui.goalHost = 'h1';
  ui.goalGeneration = 3;
  ui.editingGoalId = 'g1';
  ui.editingGoalRevision = 2;
  ui.goalRoundsDraft = '5';
  ui.homeGoalDraft = ui.snap.goalText;
  ui.goalRoundsDraft = String(ui.snap.goalMaxRounds);
  return operation;
}

async function verify(source, resourceText) {
  const resources = JSON.parse(resourceText).string;
  const resourceMap = new Map(resources.map(row => [row.name, row.value]));
  for (const name of ['mobile_goal_progress_aria', 'mobile_goal_limit_reached', 'mobile_goal_pause_pending']) {
    assert.equal(typeof resourceMap.get(name), 'string', '资源缺失 ' + name);
    assert.ok(resourceMap.get(name).trim().length > 0, '资源文案为空 ' + name);
  }

  const banner = compact(method(source, 'ConversationGoalBanner'));
  const sheet = compact(method(source, 'HomeGoalSheetContent'));
  assert.ok(sheet.includes("!this.goalDraftChanged()") && sheet.includes('.layoutWeight(1)'), '编辑后仅允许保存，输入区域弹性布局');
  const confirmClear = compact(method(source, 'confirmClearGoal'));
  const toggle = compact(method(source, 'toggleGoalFromBar'));
  const submit = compact(method(source, 'submitSessionGoal'));
  const strip = compact(method(source, 'goalStripHeight'));

  assert.ok(banner.includes('if(this.planEnabled())') && banner.includes('this.planAction(false)')
    && banner.includes('Text(this.goalBarDetail())'), '计划胶囊与目标主体需并存');
  assert.ok(banner.includes('if(this.goalHasRoundLimit())') && banner.includes('this.goalProgressText()'),
    '仅在存在轮次上限时显示紧凑进度');
  assert.ok(banner.includes('Text(this.goalBarStateLabel())'), '目标条需显示状态');
  assert.ok(banner.includes('WebUiGlyph.PLAY') && banner.includes('WebUiGlyph.PAUSE'), '暂停/恢复图标缺失');
  assert.ok(banner.includes('this.goalToggleLabel()') && banner.includes('this.goalToggleHint()')
    && banner.includes('.enabled(this.goalToggleEnabled())'), '快捷按钮需带禁用逻辑与无障碍文案');
  assert.ok(banner.includes('this.toggleGoalFromBar()'), '快捷按钮需走独立动作');
  assert.ok(banner.includes('this.openSessionGoalEditor()'), '点目标主体仍进入编辑');
  const editAt = banner.indexOf('this.openSessionGoalEditor()');
  const buttonAt = banner.indexOf('Button({type:ButtonType.Circle})');
  const toggleAt = banner.indexOf('this.toggleGoalFromBar()');
  assert.ok(editAt >= 0 && buttonAt > editAt && toggleAt > buttonAt, '暂停/恢复按钮需独立于主体编辑点击区');
  assert.ok(banner.includes('onComposerControlTouch(false,event)'), '快捷按钮需保留键盘状态');
  assert.ok(banner.includes('tintedMaterial(') && (banner.match(/layoutWeight\(1\)/g) || []).length >= 2,
    '目标条需保留沉浸材质并在计划同开时自适应宽度');
  assert.ok(strip.includes("return(this.snap.goalText.length>0&&this.snap.goalPhase!=='complete')||this.planEnabled()?44:0;"),
    '目标条预留高度保持 44vp 且 complete 目标不再占位');

  assert.ok(sheet.includes("Button(this.goalExhausted()?$r('app.string.mobile_goal_add_round'):this.goalToggleLabel())")
    && sheet.includes('.enabled(this.goalExhausted()?this.canExtendGoalDraft():this.goalToggleEnabled())')
    && sheet.includes('.accessibilityDescription(this.goalToggleHint())'), '编辑器需复用相同禁用逻辑与无障碍文案，耗尽时切为加轮');
  assert.ok(sheet.includes('this.extendGoalDraft()'), '上限快捷按钮需仅走加轮草稿动作');
  const extendDraft = compact(method(source, 'extendGoalDraft'));
  assert.ok(extendDraft.includes('canExtendGoalDraft()') && extendDraft.includes('this.goalRoundsDraft')
    && !extendDraft.includes('submitSessionGoal') && !extendDraft.includes('closeSheet')
    && !extendDraft.includes('showToast') && !/this\.hub\.(pauseGoal|resumeGoal|editGoal|createGoal|clearGoal|refreshGoal)/.test(extendDraft),
    '加轮仅改草稿，绝不自动发送、关闭或提示');
  assert.ok(sheet.includes("this.snap.goalPhase!=='complete'"), 'complete 状态需隐藏操作区');
  assert.equal((sheet.match(/systemMaterial\(actionButtonMaterial\(/g) || []).length, 3, '编辑器操作按钮需补齐系统光感');
  assert.equal((sheet.match(/MobileSheetActions\(/g) || []).length, 2, '目标控制和保存按钮均需底栏承载');
  assert.ok(confirmClear.includes('showAlertDialog') && confirmClear.includes("this.submitSessionGoal('clear')"),
    '清除目标仍需确认');
  assert.ok(submit.includes('this.hub.pauseGoal(id,revision)') && submit.includes('this.hub.resumeGoal(id,revision)')
    && submit.includes('goalWriteBlocked') && submit.includes('goalTargetCurrent')
    && submit.includes('goalActionStillOwned'), '编辑器需复用 hub 且拦截过期与只读');
  assert.ok(toggle.includes('this.hub.resumeGoal(id,revision)') && toggle.includes('this.hub.pauseGoal(id,revision)')
    && toggle.includes('goalTargetCurrent') && toggle.includes('goalActionStillOwned')
    && toggle.includes('goalActionKeyFor'), '快捷动作需严格校验目标归属与重复请求');
  assert.ok(!toggle.includes('closeSheet') && !toggle.includes('setTimeout') && !toggle.includes('while(')
    && !toggle.includes('for('), '快捷动作不得关闭浮窗或自动重试');

  const toggleEnabled = compact(method(source, 'goalToggleEnabled'));
  assert.ok(!toggleEnabled.includes('hub.snapshot') && !toggleEnabled.includes('goalWriteBlocked()')
    && !toggleEnabled.includes('goalTargetCurrent') && !toggleEnabled.includes('goalContextCurrent'),
    '渲染禁用逻辑只能读取响应式 this.snap');
  assert.equal((sheet.match(/!this\.goalEditorLocked\(\)/g) || []).length,4);
  assert.ok(method(source,'goalEditorLocked').includes('goalWriteBlockedLocal()') && !sheet.includes('goalWriteBlocked()'),
    '编辑器渲染不得读取 hub 快照');
  assert.ok(toggle.includes('this.hub.snapshot()') && toggle.includes('goalWriteBlockedIn(hubSnap)')
    && toggle.includes('goalTargetCurrentIn(hubSnap'), '快捷动作需以新鲜 hub 快照校验归属');
  assert.ok(submit.includes('this.goalWriteBlocked()') && submit.includes('goalTargetCurrent('),
    '编辑器动作需校验新鲜 hub 快照与目标版本');
  const inline = compact(method(source, 'InlineToolRow'));
  assert.ok(inline.includes("if(item.kind===TrajectoryKind.GOAL||item.toolName==='create_goal'||item.toolName==='get_goal'||item.toolName==='update_goal'){")
    && inline.includes('WebUiIcon({glyph:WebUiGlyph.GOAL,iconSize:15,color:this.activityColor(item),strokeWidth:1.15})')
    && inline.includes('SymbolGlyph(this.activitySymbol(item))')
    && inline.includes('fontSize(15).fontColor([this.activityColor(item)])'), '目标历史行改用 WebUI 目标图标，其他行保持原图标');
  assert.ok(compact(method(source, 'activitySymbol')).includes("return$r('sys.symbol.list_bullet');"),
    '非目标历史行默认符号保持不变');
  assert.ok(!source.includes('goalActionPendingKey:') && !source.includes('goalActionPendingKey ='),
    '待处理键仅保留 pendingKeys');

  const { Shell } = compile(source);

  // 冷渲染只读 this.snap：hub 一旦被读取即抛错，状态矩阵仍须完整工作。
  {
    const cold = fixture(Shell);
    cold.hub.snapshot = () => { throw new Error('cold render read hub snapshot'); };
    assert.equal(cold.ui.goalToggleEnabled(), true, '冷渲染启用态只依赖 this.snap');
    assert.equal(cold.ui.goalToggleLabel(), 'mobile_goal_pause');
    assert.equal(cold.ui.goalToggleHint(), 'mobile_goal_pause');
    assert.equal(cold.ui.goalBarStateLabel(), 'mobile_goal_running');
    assert.equal(cold.ui.goalProgressText(), '1/5');
    cold.ui.snap.goalBlockedReason = '  retry\n  secret ';
    assert.equal(cold.ui.goalBarDetail(), cold.ui.snap.goalText);
    cold.ui.snap.goalPhase = 'blocked';
    assert.equal(cold.ui.goalBarDetail(), 'retry ***');
    cold.ui.snap.goalBlockedReason = '  ';
    assert.equal(cold.ui.goalBarDetail(), cold.ui.snap.goalText);
    cold.ui.snap.goalPhase = 'active';
    assert.equal(cold.ui.goalWriteBlockedLocal(), false, '编辑器渲染态只依赖 this.snap');
    cold.ui.snap.archivedSessionIds = ['A'];
    assert.equal(cold.ui.goalToggleEnabled(), false, '冷渲染仍拦截归档目标');
  }

  // 状态矩阵：active 未知激活禁用暂停，active+disarmed/paused/blocked 可恢复，达上限禁恢复提示调高，complete 隐藏。
  {
    const armed = fixture(Shell);
    assert.equal(armed.ui.goalToggleVisible(), true);
    assert.equal(armed.ui.goalCanPause(), true);
    assert.equal(armed.ui.canResumeGoal(), false);
    assert.equal(armed.ui.goalToggleEnabled(), true, 'active+armed 可暂停');
    assert.equal(armed.ui.goalToggleLabel(), 'mobile_goal_pause');
    assert.equal(armed.ui.goalToggleHint(), 'mobile_goal_pause');
    assert.equal(armed.ui.goalBarStateLabel(), 'mobile_goal_running');
    assert.equal(armed.ui.goalProgressText(), '1/5');

    const unknown = fixture(Shell, { snap: { goalActivation: '' } });
    assert.equal(unknown.ui.goalCanPause(), false);
    assert.equal(unknown.ui.goalBarStateLabel(), 'mobile_goal_unconfirmed');
    assert.equal(unknown.ui.goalToggleEnabled(), false, 'active 且激活未知时暂停禁用');
    assert.equal(unknown.ui.goalToggleHint(), 'mobile_goal_pause_pending');

    for (const [phase, activation, label] of [['active', 'disarmed', 'mobile_goal_ready'],
      ['paused', '', 'mobile_goal_paused'], ['blocked', '', 'mobile_goal_blocked']]) {
      const fx = fixture(Shell, { snap: { goalPhase: phase, goalActivation: activation } });
      assert.equal(fx.ui.canResumeGoal(), true, phase + ' 可恢复');
      assert.equal(fx.ui.goalToggleEnabled(), true, phase + ' 恢复可用');
      assert.equal(fx.ui.goalToggleLabel(), 'mobile_goal_resume');
      assert.equal(fx.ui.goalBarStateLabel(), label);
    }

    const exhausted = fixture(Shell, { snap: { goalPhase: 'paused', goalActivation: '', goalRoundsStarted: 5 } });
    assert.equal(exhausted.ui.goalExhausted(), true);
    assert.equal(exhausted.ui.goalToggleEnabled(), false, '达上限禁恢复');
    assert.equal(exhausted.ui.goalToggleHint(), 'mobile_goal_exhausted');
    assert.equal(exhausted.ui.goalBarStateLabel(), 'mobile_goal_limit_reached');
    assert.equal(exhausted.ui.goalProgressText(), '5/5');

    const complete = fixture(Shell, { snap: { goalPhase: 'complete', goalText: '持续推进测试目标' } });
    assert.equal(complete.ui.goalToggleVisible(), false, 'complete 隐藏');
    assert.equal(complete.ui.goalToggleEnabled(), false);

    const unlimited = fixture(Shell, { snap: { goalMaxRounds: 0 } });
    assert.equal(unlimited.ui.goalHasRoundLimit(), false);
    assert.equal(unlimited.ui.goalProgressText(), '');

    const noPhase = fixture(Shell, { snap: { goalPhase: '', goalActivation: '' } });
    assert.equal(noPhase.ui.goalToggleEnabled(), false, '未知阶段禁用');
  }

  // 自身快照拦截立即禁用；仅新鲜 hub 快照已归档/只读/会话/目标失配时渲染依局部快照，但动作必须拒绝。
  {
    for (const [label, options, renderEnabled] of [
      ['断开', {snap:{connected:false}}, false],
      ['当前已断开', {hubSnap:{connected:false}},true],
      ['子会话祖先归档', {snap:{archivedSessionIds:['P'],sessions:[{id:'A',origin:'subagent',parentSessionId:'P'}]}},false],
      ['新快照祖先归档', {hubSnap:{archivedSessionIds:['P'],sessions:[{id:'A',origin:'subagent',parentSessionId:'P'}]}},true],
      ['已归档', { snap: { archivedSessionIds: ['A'] } }, false],
      ['只读子代理', { snap: { subagentReadOnly: true } }, false],
      ['子代理会话', { snap: { subagentParentId: 'P' } }, false],
      ['新鲜快照已归档', { hubSnap: { archivedSessionIds: ['A'] } }, true],
      ['新鲜快照只读', { hubSnap: { subagentReadOnly: true } }, true],
      ['目标版本失配', { hubSnap: { goalRevision: 3 } }, true],
      ['目标标识失配', { hubSnap: { goalId: 'g-other' } }, true],
      ['会话失配', { hubSnap: { selectedSessionId: 'B' } }, true]
    ]) {
      const editor=fixture(Shell,options);
      openEditor(editor.ui);
      assert.equal(editor.ui.goalEditorLocked(),!renderEnabled,label+' editor');
      assert.equal(editor.snapshotCalls(),0);
      editor.ui.sheet='goal';
      assert.equal(editor.ui.goalEditorLocked(),false,'首页独立目标草稿不继承历史会话限制');
      const fx = fixture(Shell, options);
      assert.equal(fx.ui.goalToggleEnabled(), renderEnabled, label + ' 渲染仅依 this.snap');
      await fx.ui.toggleGoalFromBar();
      assert.equal(fx.calls.length, 0, label + ' 不得发起请求');
      assert.equal(fx.refreshes(), 0);
      assert.equal(fx.snapshotCalls(), 1, label + ' 动作校验只读一次新鲜 hub 快照');
    }
    const host = fixture(Shell);
    host.ui.composerHost = 'h2';
    assert.equal(host.ui.goalToggleEnabled(), false, '主机不一致禁用');
    await host.ui.toggleGoalFromBar();
    assert.equal(host.calls.length, 0);
  }

  // 快捷暂停/恢复：调用既有 hub、不重试、不消费草稿附件、不关闭浮窗。
  {
    const pause = fixture(Shell);
    await pause.ui.toggleGoalFromBar();
    assert.deepEqual(pause.calls, [['pause', 'g1', 2]]);
    assert.equal(pause.refreshes(), 1);
    assert.equal(pause.snapshotCalls(), 2, '快捷动作发起与回包各只读一次 hub 快照');
    assert.equal(pause.toasts.length, 0);
    assert.equal(pause.ui.sessionInput.text, '输入草稿');
    assert.equal(pause.snap.attachments.length, 1);
    assert.equal(pause.ui.homeGoalDraft, '目标编辑草稿');
    assert.equal(pause.ui.goalRoundsDraft, '5');
    assert.equal(pause.closeCalls(), 0);

    const resume = fixture(Shell, { snap: { goalPhase: 'paused', goalActivation: '' } });
    await resume.ui.toggleGoalFromBar();
    assert.deepEqual(resume.calls, [['resume', 'g1', 2]]);
    assert.equal(resume.refreshes(), 1);

    const exhausted = fixture(Shell, { snap: { goalPhase: 'paused', goalActivation: '', goalRoundsStarted: 5 } });
    await exhausted.ui.toggleGoalFromBar();
    assert.equal(exhausted.calls.length, 0, '达上限不得恢复');
    assert.deepEqual(exhausted.toasts, ['mobile_goal_exhausted'], '达上限需提示调高上限');

    const stalePre = fixture(Shell, { hubSnap: { goalRevision: 4 } });
    assert.equal(stalePre.ui.goalToggleEnabled(), true, '局部快照仍可渲染');
    await stalePre.ui.toggleGoalFromBar();
    assert.equal(stalePre.calls.length, 0, '过期 revision 不得发起');
    assert.equal(stalePre.snapshotCalls(), 1, '过期校验只读一次 hub 快照');
  }

  // 重复请求防抖：同一目标在途时第二次点击必须被拦截。
  {
    let release;
    const pending = new Promise(resolve => { release = resolve; });
    const fx = fixture(Shell, { onPause: () => pending });
    const first = fx.ui.toggleGoalFromBar();
    await fx.ui.toggleGoalFromBar();
    assert.equal(fx.calls.length, 1, '重复点击不得重发');
    assert.equal(fx.ui.goalToggleEnabled(), false, '在途时按钮禁用');
    release({ code: 'goal.paused' });
    await first;
    assert.equal(fx.refreshes(), 1);
    assert.deepEqual(fx.ui.goalActionPendingKeys, [], '结束后清空待处理键');
  }

  // 过期回包：切换会话/目标后不得刷新、提示或关闭新浮窗；草稿与附件保持不变。
  {
    let release;
    const pending = new Promise(resolve => { release = resolve; });
    const fx = fixture(Shell, { onPause: () => pending });
    const first = fx.ui.toggleGoalFromBar();
    fx.snap.selectedSessionId = 'B';
    fx.hubSnap.selectedSessionId = 'B';
    fx.ui.sheet = 'sessionGoal';
    release({ code: 'goal.paused' });
    await first;
    assert.equal(fx.refreshes(), 0, '过期成功回包不得刷新当前会话');
    assert.equal(fx.toasts.length, 0);
    assert.equal(fx.ui.sheet, 'sessionGoal', '回包不得关闭新浮窗');
    assert.equal(fx.ui.sessionInput.text, '输入草稿');
    assert.equal(fx.snap.attachments.length, 1);
  }

  // 动作失败与异常：展示一次错误，不自动重试，不关闭新浮窗。
  {
    const failed = fixture(Shell, { onPause: async () => ({ code: 'goal.failed', message: '版本冲突' }) });
    await failed.ui.toggleGoalFromBar();
    assert.equal(failed.calls.length, 1, '失败不自动重试');
    assert.equal(failed.refreshes(), 0);
    assert.deepEqual(failed.toasts, ['版本冲突']);

    const thrown = fixture(Shell, { onPause: async () => { throw new Error('boom'); } });
    await thrown.ui.toggleGoalFromBar();
    assert.equal(thrown.calls.length, 1);
    assert.deepEqual(thrown.toasts, ['mobile_add_goal_failed']);

    let release;
    const pending = new Promise(resolve => { release = resolve; });
    const popup = fixture(Shell, { onPause: () => pending });
    popup.ui.sheet = '';
    const first = popup.ui.toggleGoalFromBar();
    popup.ui.sheet = 'sessionGoal';
    popup.ui.goalRequest = 9;
    release({ code: 'goal.failed', message: '版本冲突' });
    await first;
    assert.equal(popup.ui.sheet, 'sessionGoal', '失败回包不得关闭新浮窗');
    assert.equal(popup.toasts.length, 0, '新浮窗已打开时旧错误不打断');
    assert.equal(popup.ui.sessionInput.text, '输入草稿');
    assert.equal(popup.snap.attachments.length, 1);
  }

  // 上限快捷加轮：耗尽时仅将草稿改为已开始轮数+1，不自动发送，显式保存才 edit；其余门禁不改草稿。
  {
    const extend = fixture(Shell, { snap: { goalPhase: 'paused', goalActivation: '', goalRoundsStarted: 5 } });
    openEditor(extend.ui);
    assert.equal(extend.ui.goalEditorBusy(), false, '无在途动作时编辑器不忙');
    assert.equal(extend.ui.canExtendGoalDraft(), true, '耗尽且可写时允许加轮草稿');
    extend.ui.extendGoalDraft();
    assert.equal(extend.ui.goalRoundsDraft, '6', '仅草稿变为已开始轮数+1');
    assert.equal(extend.ui.homeGoalDraft, '持续推进测试目标');
    assert.equal(extend.ui.sessionInput.text, '输入草稿');
    assert.equal(extend.snap.attachments.length, 1);
    assert.equal(extend.ui.sheet, 'sessionGoal');
    assert.equal(extend.calls.length, 0, '加轮绝不自动发送');
    assert.equal(extend.refreshes(), 0);
    assert.equal(extend.closeCalls(), 0);
    assert.equal(extend.toasts.length, 0);
    assert.equal(extend.ui.goalDraftChanged(), true);
    assert.equal(extend.ui.goalRoundsValid(), true);
    assert.equal(extend.ui.canExtendGoalDraft(), false, '已编辑后不重复加轮');
    extend.ui.extendGoalDraft();
    assert.equal(extend.ui.goalRoundsDraft, '6', '重复点击不继续累加');
    assert.equal(extend.calls.length, 0);
    await extend.ui.submitSessionGoal();
    assert.deepEqual(extend.calls, [['edit', '持续推进测试目标', 'g1', 2, 6]], '显式保存才 edit');
    assert.equal(extend.closeCalls(), 1);

    const overrun = fixture(Shell, { snap: { goalPhase: 'paused', goalActivation: '', goalRoundsStarted: 7, goalMaxRounds: 5 } });
    openEditor(overrun.ui);
    assert.equal(overrun.ui.canExtendGoalDraft(), true, '已开始超过上限时仍可加轮');
    overrun.ui.extendGoalDraft();
    assert.equal(overrun.ui.goalRoundsDraft, '8', '按已开始轮数+1而非上限+1');
    assert.equal(overrun.calls.length, 0);

    const coldExtend = fixture(Shell, { snap: { goalPhase: 'paused', goalActivation: '', goalRoundsStarted: 5 } });
    openEditor(coldExtend.ui);
    coldExtend.hub.snapshot = () => { throw new Error('cold render read hub snapshot'); };
    assert.equal(coldExtend.ui.canExtendGoalDraft(), true, '加轮启用态渲染只依赖 this.snap');
  }

  // 上限快捷加轮门禁：非耗尽、只读归档、过期、已编辑、会话切换、重复、待定、超过安全整数与首页均不改草稿。
  {
    const notExhausted = fixture(Shell, { snap: { goalPhase: 'paused', goalActivation: '', goalRoundsStarted: 2 } });
    openEditor(notExhausted.ui);
    assert.equal(notExhausted.ui.goalExhausted(), false);
    assert.equal(notExhausted.ui.canExtendGoalDraft(), false, '未耗尽不可加轮');
    notExhausted.ui.extendGoalDraft();
    assert.equal(notExhausted.ui.goalRoundsDraft, '5', '未耗尽不改轮次草稿');
    assert.equal(notExhausted.calls.length, 0);

    for (const [label, snap] of [
      ['只读', { subagentReadOnly: true }],
      ['归档', { archivedSessionIds: ['A'] }]
    ]) {
      const blocked = fixture(Shell, { snap: { goalPhase: 'paused', goalActivation: '', goalRoundsStarted: 5, ...snap } });
      openEditor(blocked.ui);
      assert.equal(blocked.ui.canExtendGoalDraft(), false, label + '不可加轮');
      blocked.ui.extendGoalDraft();
      assert.equal(blocked.ui.goalRoundsDraft, '5', label + '不改轮次草稿');
      assert.equal(blocked.calls.length, 0);
    }

    const stale = fixture(Shell, { snap: { goalPhase: 'paused', goalActivation: '', goalRoundsStarted: 5 } });
    openEditor(stale.ui);
    stale.ui.snap.goalRevision = 3;
    assert.equal(stale.ui.goalEditorStale(), true);
    assert.equal(stale.ui.canExtendGoalDraft(), false, '过期不可加轮');
    stale.ui.extendGoalDraft();
    assert.equal(stale.ui.goalRoundsDraft, '5', '过期不改轮次草稿');
    assert.equal(stale.calls.length, 0);

    const edited = fixture(Shell, { snap: { goalPhase: 'paused', goalActivation: '', goalRoundsStarted: 5 } });
    openEditor(edited.ui);
    edited.ui.homeGoalDraft = '改过的目标';
    assert.equal(edited.ui.goalDraftChanged(), true);
    assert.equal(edited.ui.canExtendGoalDraft(), false, '已编辑不可覆盖草稿');
    edited.ui.extendGoalDraft();
    assert.equal(edited.ui.goalRoundsDraft, '5', '已编辑不改轮次草稿');
    assert.equal(edited.ui.homeGoalDraft, '改过的目标');
    edited.ui.homeGoalDraft = edited.ui.snap.goalText;
    edited.ui.goalRoundsDraft = '9';
    assert.equal(edited.ui.canExtendGoalDraft(), false, '改过轮次不可覆盖草稿');
    edited.ui.extendGoalDraft();
    assert.equal(edited.ui.goalRoundsDraft, '9', '改过轮次保持原值');
    assert.equal(edited.calls.length, 0);

    const switched = fixture(Shell, { snap: { goalPhase: 'paused', goalActivation: '', goalRoundsStarted: 5 } });
    openEditor(switched.ui);
    switched.ui.snap.selectedSessionId = 'B';
    switched.hubSnap.selectedSessionId = 'B';
    assert.equal(switched.ui.canExtendGoalDraft(), false, '会话切换不可加轮');
    switched.ui.extendGoalDraft();
    assert.equal(switched.ui.goalRoundsDraft, '5', '会话切换不改旧草稿');
    assert.equal(switched.calls.length, 0);

    const repeating = fixture(Shell, { snap: { goalPhase: 'paused', goalActivation: '', goalRoundsStarted: 5 } });
    openEditor(repeating.ui);
    repeating.ui.sessionGoalBusy = true;
    assert.equal(repeating.ui.goalEditorBusy(), true, '重复提交时编辑器忙碌');
    assert.equal(repeating.ui.canExtendGoalDraft(), false, '重复请求不可加轮');
    repeating.ui.extendGoalDraft();
    assert.equal(repeating.ui.goalRoundsDraft, '5', '重复请求不改轮次草稿');
    repeating.ui.sessionGoalBusy = false;

    const pending = fixture(Shell, { snap: { goalPhase: 'paused', goalActivation: '', goalRoundsStarted: 5 } });
    openEditor(pending.ui);
    pending.ui.goalActionPendingKeys = [pending.ui.goalActionKeyFor('A', 'h1', 3, 'g1', 2)];
    assert.equal(pending.ui.goalTogglePending(), true);
    assert.equal(pending.ui.goalEditorBusy(), true, '待定动作时编辑器忙碌');
    assert.equal(pending.ui.canExtendGoalDraft(), false, '待定不可加轮');
    pending.ui.extendGoalDraft();
    assert.equal(pending.ui.goalRoundsDraft, '5', '待定不改轮次草稿');
    assert.equal(pending.calls.length, 0);

    const huge = fixture(Shell, { snap: { goalPhase: 'paused', goalActivation: '', goalRoundsStarted: Number.MAX_SAFE_INTEGER, goalMaxRounds: Number.MAX_SAFE_INTEGER } });
    openEditor(huge.ui);
    assert.equal(huge.ui.goalExhausted(), true);
    assert.equal(huge.ui.canExtendGoalDraft(), false, '超过安全整数不可加轮');
    huge.ui.extendGoalDraft();
    assert.equal(huge.ui.goalRoundsDraft, String(Number.MAX_SAFE_INTEGER), '超过安全整数不改草稿');
    assert.equal(huge.calls.length, 0);

    const home = fixture(Shell, { snap: { goalPhase: 'paused', goalActivation: '', goalRoundsStarted: 5 } });
    home.ui.sheet = 'goal';
    home.ui.editingGoalId = '';
    home.ui.goalRoundsDraft = '5';
    home.ui.homeGoalDraft = '首页目标草稿';
    assert.equal(home.ui.canExtendGoalDraft(), false, '首页不可加轮');
    home.ui.extendGoalDraft();
    assert.equal(home.ui.goalRoundsDraft, '5', '首页轮次草稿保持不变');
    assert.equal(home.ui.homeGoalDraft, '首页目标草稿');
    assert.equal(home.calls.length, 0);

    const composer = fixture(Shell, { snap: { goalPhase: 'paused', goalActivation: '', goalRoundsStarted: 5 } });
    composer.ui.extendGoalDraft();
    assert.equal(composer.ui.goalRoundsDraft, '5', '非目标浮窗不改草稿');
    assert.equal(composer.ui.homeGoalDraft, '目标编辑草稿');
  }

  // 编辑器：同一禁用逻辑、只读/归档拦截、并发防抖、过期目标拦截与新浮窗保护。
  {
    const ok = fixture(Shell, { snap: { goalPhase: 'paused', goalActivation: '' } });
    openEditor(ok.ui);
    await ok.ui.submitSessionGoal('resume');
    assert.deepEqual(ok.calls, [['resume', 'g1', 2]]);
    assert.equal(ok.closeCalls(), 1);
    assert.equal(ok.ui.sessionInput.text, '输入草稿');
    assert.equal(ok.snap.attachments.length, 1);

    const clear = fixture(Shell, { snap: { goalPhase: 'paused', goalActivation: '' } });
    openEditor(clear.ui);
    await clear.ui.submitSessionGoal('clear');
    assert.deepEqual(clear.calls, [['clear', 'g1', 2]]);
    assert.equal(clear.closeCalls(), 1);

    const archived = fixture(Shell, { snap: { archivedSessionIds: ['A'] } });
    openEditor(archived.ui);
    await archived.ui.submitSessionGoal('pause');
    assert.equal(archived.calls.length, 0, '归档编辑器不得发起目标动作');

    const readOnly = fixture(Shell, { snap: { subagentReadOnly: true } });
    openEditor(readOnly.ui);
    await readOnly.ui.submitSessionGoal('pause');
    assert.equal(readOnly.calls.length, 0, '只读编辑器不得发起目标动作');

    const changed = fixture(Shell);
    openEditor(changed.ui);
    changed.ui.homeGoalDraft = 'new objective';
    for (const operation of ['pause','resume','clear']) await changed.ui.submitSessionGoal(operation);
    assert.equal(changed.calls.length,0);
    assert.equal(changed.closeCalls(),0);
    assert.equal(changed.ui.homeGoalDraft,'new objective');
    changed.ui.goalRoundsDraft = '';
    assert.equal(changed.ui.goalRoundsValid(),false);
    changed.ui.goalRoundsDraft = '6';
    await changed.ui.submitSessionGoal();
    assert.equal(changed.calls.length,1);
    assert.equal(changed.calls[0][0],'edit');
    const staleTarget = fixture(Shell, { hubSnap: { goalRevision: 3 } });
    openEditor(staleTarget.ui);
    await staleTarget.ui.submitSessionGoal('pause');
    assert.equal(staleTarget.calls.length, 0, '过期目标编辑器不得发起');
    assert.deepEqual(staleTarget.toasts, ['mobile_goal_stale']);
  }

  {
    let release;
    const pending = new Promise(resolve => { release = resolve; });
    const dup = fixture(Shell, { onPause: () => pending });
    openEditor(dup.ui);
    const first = dup.ui.submitSessionGoal('pause');
    await dup.ui.submitSessionGoal('pause');
    assert.equal(dup.calls.length, 1, '编辑器重复提交需防抖');
    release({ code: 'goal.paused' });
    await first;
    assert.equal(dup.closeCalls(), 1);

    let releasePopup;
    const popupPending = new Promise(resolve => { releasePopup = resolve; });
    const popup = fixture(Shell, { onPause: () => popupPending });
    openEditor(popup.ui);
    const pendingSubmit = popup.ui.submitSessionGoal('pause');
    popup.ui.goalRequest = 2;
    // The previous sheet was closed and a new submit is already in flight.
    popup.ui.sessionGoalBusy = true;
    popup.ui.sheet = 'sessionGoal';
    popup.ui.homeGoalDraft = '新浮窗草稿';
    releasePopup({ code: 'goal.paused' });
    await pendingSubmit;
    assert.equal(popup.closeCalls(), 0, '编辑器过期回包不得关闭新浮窗');
    assert.equal(popup.ui.sheet, 'sessionGoal');
    assert.equal(popup.ui.sessionGoalBusy, true, '旧请求不得清除新编辑器的忙碌状态');
    assert.equal(popup.ui.homeGoalDraft, '新浮窗草稿');
    assert.equal(popup.snap.attachments.length, 1);
  }
}

const source = read(shellFile);
const resourceText = read(resourceFile);
await verify(source, resourceText);

if (process.argv.includes('--self-test')) {
  const cases = [
    ['glyph: this.canResumeGoal() ? WebUiGlyph.PLAY : WebUiGlyph.PAUSE,', 'glyph: WebUiGlyph.PLAY,',
      '快捷按钮缺少暂停/恢复图标'],
    ['if (resume && this.goalExhausted()) {', 'if (resume && false) {', '达上限恢复提示缺失'],
    ['this.archiveBlockStateFor(hubSnap) !== 0', 'false', '归档拦截失效'],
    ['archived.length > 0 && this.archiveBlockStateFor(this.snap) !== 0', 'false', '本地归档拦截失效'],
    ['|| this.sessionGoalBusy || this.goalTogglePending()) {', '|| this.sessionGoalBusy) {',
      '快捷动作重复请求防抖缺失'],
    ['      if (!this.goalActionStillOwned(session, host, generation, id, revision)) {\n        return;\n      }',
      '      if (false) {\n        return;\n      }', '快捷动作过期回包校验缺失'],
    ['      if (!this.currentGoalEditor(request)) {\n        return;\n      }\n      if (id.length > 0) {',
      '      if (false) {\n        return;\n      }\n      if (id.length > 0) {', '编辑器过期回包仍可关闭新浮窗'],
    ['if (this.goalRequest === request) { this.sessionGoalBusy = false; }', 'this.sessionGoalBusy = false;', '旧操作解锁新编辑器'],
    ['.enabled(this.goalToggleEnabled())', '.enabled(true)', '快捷按钮禁用逻辑缺失'],
    ["Button(this.goalExhausted() ? $r('app.string.mobile_goal_add_round') : this.goalToggleLabel())",
      "Button(this.goalToggleLabel())",
      '编辑器上限按钮未切换为加轮快捷操作'],
    ['this.goalExhausted() ? this.canExtendGoalDraft() : this.goalToggleEnabled()', 'true',
      '上限按钮禁用门禁缺失'],
    ['return (this.snap.goalText.length > 0 && this.snap.goalPhase !== \'complete\') || this.planEnabled() ? 44 : 0;',
      'return this.snap.goalText.length > 0 || this.planEnabled() ? 44 : 0;', '目标条预留高度未随 complete 收起'],
    ['this.goalWriteBlockedLocal()\n      || this.sessionGoalBusy',
      'this.goalWriteBlocked()\n      || this.sessionGoalBusy', '渲染路径读取 hub 快照'],
    ['    if (!this.goalTargetCurrentIn(hubSnap, session, host, generation, id, revision)) {\n      return;\n    }',
      '    if (false) {\n      return;\n    }', '快捷动作未校验新鲜目标归属'],
    ['WebUiIcon({ glyph: WebUiGlyph.GOAL, iconSize: 15, color: this.activityColor(item), strokeWidth: 1.15 })',
      'SymbolGlyph(this.activitySymbol(item))', '目标历史行未使用 WebUI 目标图标']
  ];
  for (const [from, to, label] of cases) {
    const mutated = source.replace(from, to);
    assert.notEqual(mutated, source, '自测变异未生效 ' + label);
    await assert.rejects(async () => { await verify(mutated, resourceText); }, assert.AssertionError, label);
  }
}

console.log('PASS 手机目标条快捷暂停/恢复与上限加轮草稿：冷渲染不读 hub、状态禁用、轮次进度、只读归档拦截、防抖、过期回包、浮窗保护与目标历史图标');