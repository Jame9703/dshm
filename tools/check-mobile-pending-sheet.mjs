#!/usr/bin/env node
/** 手机待答/授权浮窗门禁：静态接线守卫 + 隔离 VM 回放 MobileShell 真实浮窗状态机，不连接 Host、设备或网络。 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const shell = read('phone/src/main/ets/mobile/MobileShell.ets');
const elementDir = new URL('../phone/src/main/resources/base/element/', import.meta.url);
const strings = new Map();
for (const name of readdirSync(elementDir)) {
  if (!name.endsWith('.json')) continue;
  const data = JSON.parse(readFileSync(new URL(name, elementDir), 'utf8'));
  for (const entry of Array.isArray(data.string) ? data.string : []) {
    if (entry && typeof entry.name === 'string' && typeof entry.value === 'string') {
      strings.set(entry.name, entry.value);
    }
  }
}

const stripComments = code => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
const plain = value => JSON.parse(JSON.stringify(value));
const methodBlock = (source, name) => {
  const match = source.match(new RegExp('^  (?:private )?(?:async )?' + name + '\\([\\s\\S]*?^  \\}', 'm'));
  assert.ok(match, '缺少 MobileShell.' + name);
  return match[0];
};

function sheetMount(source) {
  const match = source.match(/\.bindSheet\(\s*\$\$this\.pendingSheetVisible\s*,\s*this\.PendingSheetLayer\(\)\s*,\s*\{/);
  assert.ok(match, '缺少待答浮窗 bindSheet 绑定');
  const start = match.index;
  const end = source.indexOf('\n        })', start);
  assert.ok(end > start, '待答浮窗 bindSheet 未闭合');
  return source.slice(start, end + '\n        })'.length);
}

function verifyView(source, resources) {
  const mount = sheetMount(source);
  assert.match(mount, /preferType: SheetType\.BOTTOM/);
  assert.match(mount, /height: this\.pendingSheetHeight\(\)/, '浮窗根据提问内容选择高度');
  const size = methodBlock(source, 'pendingSheetHeight');
  assert.ok(size.includes('question.planReview') && size.includes('return SheetSize.LARGE') &&
    size.includes('question.choices.length') && size.includes('Math.max(height'), '短题按组适配，长计划可滚动');
  assert.match(mount, /dragBar: false/);
  assert.match(mount, /showClose: false/, '浮窗不得提供关闭入口');
  assert.match(mount, /enableOutsideInteractive: false/, '浮窗关闭外侧交互透传');
  assert.match(mount, /systemMaterial: this\.sheetSystemMaterial\(\)/, '浮窗使用系统沉浸材质');
  assert.match(mount, /keyboardAvoidMode: this\.pendingReviewText\(\)\.length > 0 \? SheetKeyboardAvoidMode\.RESIZE_ONLY : SheetKeyboardAvoidMode\.TRANSLATE_AND_RESIZE/, '浮窗必须避让键盘');
  const disappear = mount.match(/onDisappear:\s*\(\): void => \{\s*this\.onPendingSheetDisappear\([^;]*\);\s*\}/);
  assert.ok(disappear, '待答浮窗退场必须交由重入安全的 onPendingSheetDisappear 归一');
  assert.doesNotMatch(stripComments(disappear[0]), /hidePendingSheet|pendingSheetVisible\s*=(?!=)/, '退场回调不得直接收起或清掉浮窗状态');
  const dismiss = mount.match(/onWillDismiss:[^\n]*\{([\s\S]*?)\n\s*\},/);
  assert.ok(dismiss, '缺少 onWillDismiss 关闭守卫');
  const dismissBody = stripComments(dismiss[1]);
  assert.doesNotMatch(dismissBody, /\.dismiss\s*\(/, '关闭守卫不得调用 dismiss 放行关闭');
  assert.doesNotMatch(dismissBody, /hidePendingSheet|onPendingSheetDisappear/, '关闭守卫不得自行收起浮窗');

  const layer = source.match(/^  PendingSheetLayer\(\) \{[\s\S]*?^  \}/m)?.[0] ?? '';
  assert.match(layer, /ForEach\(this\.pendingSheetItems\(\), \(item: PendingItem\) => \{\s+this\.PendingCard\(item\);/, '待答卡只由浮窗按当前条目挂载');
  assert.match(layer, /\(item: PendingItem\): string => this\.pendingSheetItemKey\(item\)/, '浮窗按唯一键重建待答卡');
  assert.doesNotMatch(layer, /Scroll\(/, '避免操作栏跟随整张卡片滚出浮窗');
  assert.match(layer, /mobile_pending_sheet_title/);
  assert.match(layer, /mobile_pending_sheet_hint/);

  const pending = source.match(/^  PendingCard\(item: PendingItem\) \{[\s\S]*?^  \}/m)?.[0] ?? '';
  assert.match(pending, /reviewScroller: this\.pendingReviewScroller,/);
  assert.match(pending, /Scroll\(\) \{[\s\S]*?approvalCommand[\s\S]*?\.layoutWeight\(1\)[\s\S]*?MobileSheetActions\(\{ actionHeight: 44 \}\)/, '审批正文滚动，底栏固定');
  assert.match(pending, /canCancel: false,/, '浮窗内问题卡必须禁用放弃入口');
  assert.doesNotMatch(pending, /questionCanCancel/, '浮窗不得沿用可放弃标记');
  assert.match(pending, /waitVisible: this\.detailOpen && this\.appForegroundActive && this\.pendingSheetVisible,/, '等待提示仅在浮窗可见时生效');
  assert.match(pending, /this\.decidePending\(item, false\)/);
  assert.match(pending, /this\.decidePending\(item, true\)/);
  assert.match(pending, /return this\.hub\.answerQuestionGroup\(item, answers\)/);
  assert.match(pending, /cancelGroup:[^\n]+this\.hub\.cancelQuestionGroup\(item\)/);

  const rows = methodBlock(source, 'rebuildConversationRows');
  assert.doesNotMatch(rows, /pendingForSelected|this\.PendingCard\(/, '普通会话行不得重复挂载待答卡');
  assert.deepEqual([...rows.matchAll(/\bpending\s*:\s*([^\s,}\n]+)/g)].map(match => match[1]), ['undefined'],
    '普通会话行数据仅保留未挂载状态');
  const rowItem = source.match(/^  ConversationRowItem\(row: ConversationRow\) \{[\s\S]*?^  \}/m)?.[0] ?? '';
  assert.ok(rowItem.length > 0, '缺少会话行构建器');
  assert.doesNotMatch(rowItem, /PendingCard|row\.pending/, '消息列表不再挂载待答卡');

  const syncCode = stripComments(methodBlock(source, 'syncPendingSheet'));
  assert.doesNotMatch(syncCode, /keyboardOpen/, '键盘打开不得延迟待答浮窗');
  const reachable = collectMethods(source, SHEET_METHODS).map(name => stripComments(methodBlock(source, name))).join('\n');
  assert.match(reachable, /\.clearFocus\(\)/, '首次弹出待答浮窗需清输入焦点');
  for (const name of ['pickHomeStaged', 'addAttachment', 'addPhoto', 'cancelMobileScan', 'finishScan']) {
    const block = methodBlock(source, name);
    const returned = block.lastIndexOf('this.systemPickerActive = false;');
    assert.ok(returned >= 0, name + ' 缺少系统选择器状态');
    assert.match(block.slice(returned), /this\.syncPendingSheet\(\);/, name + ' 系统选择器返回后必须重新同步待答浮窗');
  }

  const back = stripComments(methodBlock(source, 'onShellBackTick'));
  const guardAt = back.indexOf('if (this.pendingSheetVisible)');
  assert.ok(guardAt >= 0, '返回键缺少待答浮窗守卫');
  assert.match(back, /if \(this\.pendingSheetVisible\) \{\s*return;\s*\}/, '待答浮窗显示时返回键不得关闭浮窗或离开详情');
  for (const later of ['this.onCloseCloudSync()', 'this.onCloseHuaweiAccount()', 'this.cancelDictation()', 'this.closeSheet()', 'this.returnToParent()', 'this.closeDetail()']) {
    const at = back.indexOf(later);
    assert.ok(at < 0 || guardAt < at, '待答浮窗关闭守卫必须先于 ' + later);
  }

  assert.match(source, /@Prop @Watch\('onPendingGuardChanged'\) huaweiAccountOpen/, '华为账号浮层需触发待答浮窗收敛');
  assert.match(source, /@Prop @Watch\('onPendingGuardChanged'\) cloudSyncOpen/, '云同步浮层需触发待答浮窗收敛');
  assert.match(methodBlock(source, 'onPendingGuardChanged'), /this\.syncPendingSheet\(\);/);
  for (const hook of ['applySnapshot', 'onActiveChanged', 'onForegroundActiveChanged', 'onComposerKeyboardChanged']) {
    assert.match(methodBlock(source, hook), /this\.syncPendingSheet\(\);/, hook + ' 必须同步待答浮窗');
  }

  const referenced = new Set([layer, pending].flatMap(block =>
    [...block.matchAll(/\$r\('app\.string\.(\w+)'\)/g)].map(match => match[1])));
  for (const name of referenced) {
    assert.ok((resources.get(name) ?? '').trim().length > 0, '缺少待答浮窗文案 ' + name);
  }
}

const SHEET_METHODS = [
  'pendingForSelected', 'pendingSheetItemKey', 'pendingSheetItemIdentity', 'pendingSheetAllowed',
  'firstPendingSheetItem', 'pendingSheetItems', 'syncPendingSheet', 'onPendingGuardChanged',
  'hidePendingSheet', 'onPendingSheetDisappear', 'decidePending'
];

function collectMethods(source, seeds) {
  const names = [...seeds];
  for (let i = 0; i < names.length; i++) {
    let block;
    try { block = methodBlock(source, names[i]); } catch (error) { continue; }
    for (const match of block.matchAll(/this\.(\w+)\(/g)) {
      const name = match[1];
      if (names.includes(name) || !/pending/i.test(name)) continue;
      if (new RegExp('^  (?:private )?(?:async )?' + name + '\\([^\\n]*\\)[^{\\n]*\\{', 'm').test(source)) {
        names.push(name);
      }
    }
  }
  return names;
}

function scalarFields(source) {
  const out = new Map();
  const pattern = /^  (?:@\w+(?:\([^)]*\))?\s+)*(?:private\s+|public\s+)?([A-Za-z_]\w*)\s*:\s*(?:number|boolean|string)\s*=\s*([^;\n]+);/gm;
  for (const match of source.matchAll(pattern)) {
    const value = match[2].trim();
    if (/^(?:-?\d+(?:\.\d+)?|true|false|'[^']*'|"[^"]*")$/.test(value) && !out.has(match[1])) {
      out.set(match[1], match[1] + ' = ' + value + ';');
    }
  }
  return [...out.values()];
}

function compileSheet(source) {
  const names = collectMethods(source, SHEET_METHODS);
  const callId = read('phone/src/main/ets/mobile/MobileQuestionCard.ets')
    .match(/export function reviewCallId\([\s\S]*?^}/m)[0].replace('export ', '');
  const code = callId + '\nclass Shell {\n' + scalarFields(source).join('\n') + '\n' +
    names.map(name => methodBlock(source, name)).join('\n') + '\n}\nShell';
  return runInNewContext(stripTypeScriptTypes(code), {
    PendingKind: { APPROVAL: 'approval', QUESTION: 'question' },
    HubPhase: { LIVE: 'live' }
  });
}

const question = (id = 'q1', patch = {}) => ({ sessionId: 'sessA', kind: 'question', id, at: 1, ...patch });
const approval = (id = 'a1', patch = {}) => ({ sessionId: 'sessA', kind: 'approval', id, at: 2, approvalTicket: 7, ...patch });
const setPending = (state, items) => { state.snap.pending = items; state.pendingReady = false; };

function makeState(Shell, overrides = {}) {
  const state = Object.assign(new Shell(), {
    active: true, appForegroundActive: true, detailOpen: true, connectBusy: false,
    activeHostId: 'hostA', composerHost: 'hostA', composerSession: 'sessA',
    snap: { selectedSessionId: 'sessA', connected: true, phase: 'live', pending: [],
      jobOutput: undefined, filePreview: undefined, subagentParentId: '' },
    featureSheetVisible: false, sheetDismissing: false, sheet: '', hostPickerOpen: false, aboutOpen: false,
    scanMode: '', huaweiAccountOpen: false, cloudSyncOpen: false, systemPickerActive: false,
    dictationPermissionBusy: false, dictationPermissionDialogOpen: false,
    keyboardOpen: false, pendingApprovalTicket: -1, connectGeneration: 0, composerKey: 'hostA|hostA|sessA',
    pendingSheetVisible: false, pendingSheetKey: '',
    openedPlanReviews: [], pendingSheetIdentity: new WeakMap(), pendingSheetIdentitySeq: 0,
    pendingSheetTicket: 0, pendingSheetOpenTicket: 0, pendingSheetShowTicket: 0, pendingSheetFocusTicket: 0,
    pendingReady: false, cachedPending: [],
    focusClears: 0, focusCancels: 0,
    cancelComposerFocusRestore() { this.focusCancels++; },
    scheduleComposerFocusRestore() {}
  });
  state.getUIContext = () => ({
    getFocusController: () => ({
      clearFocus: () => { state.focusClears++; },
      requestFocus: () => {}
    }),
    getPromptAction: () => ({ showToast: () => {} })
  });
  state.hub = {
    decideApproval: async () => true,
    snapshot: () => state.snap
  };
  for (const [key, value] of Object.entries(overrides)) {
    if (key === 'snap') Object.assign(state.snap, value);
    else state[key] = value;
  }
  return state;
}

function verifySheetState(Shell) {
  const detail = 'long plan '.repeat(25);
  const redelivered = (id,callId)=>question(id,{
    raw:JSON.stringify({questions:[{id:'plan-review',detail,intent:{kind:'plan-review',approve:'Approve',callId}}]}),
    questions:[{id:'plan-review',detail,planReview:true,allowFreeText:true,approveLabel:'Approve'}]
  });
  const flow = makeState(Shell,{snap:{pending:[redelivered('first','call1')]}});
  flow.syncPendingSheet();
  assert.ok(flow.pendingReviewKey);
  flow.pendingReviewKey='';
  setPending(flow,[redelivered('replacement','call1')]);
  flow.syncPendingSheet();
  assert.equal(flow.pendingReviewKey,'','same plan call must not reopen the full text');
  setPending(flow,[redelivered('revised','call2')]);
  flow.syncPendingSheet();
  assert.ok(flow.pendingReviewKey);
  const pendingPlan = question('p1', {questionCallId:'c1', questions:[{planReview:true,detail:'long plan '.repeat(25)}]});
  const plan = makeState(Shell, {snap:{pending:[pendingPlan]}});
  plan.syncPendingSheet();
  assert.ok(plan.pendingSheetVisible && plan.pendingSheetKey);
  assert.equal(plan.pendingReviewKey, plan.pendingSheetKey);
  plan.pendingReviewKey = '';
  plan.syncPendingSheet();
  assert.equal(plan.pendingReviewKey,'','return to review sticks');
  plan.hidePendingSheet();
  setPending(plan,[{...pendingPlan, id:'new-delivery'}]);
  plan.syncPendingSheet();
  assert.equal(plan.pendingReviewKey,'','same call is not reopened after redelivery');
  setPending(plan,[{...pendingPlan, questionCallId:'c2'}]);
  plan.syncPendingSheet();
  assert.equal(plan.pendingReviewKey, plan.pendingSheetKey);
  setPending(plan,[question('p3',{questions:[{planReview:true,detail:'short plan'}]})]);
  plan.syncPendingSheet();
  assert.equal(plan.pendingReviewKey,'','short plan already visible');
  plan.hidePendingSheet();
  plan.activeHostId = plan.composerHost = 'hostB';
  setPending(plan,[pendingPlan]);
  plan.syncPendingSheet();
  assert.ok(plan.pendingReviewKey && plan.pendingReviewKey === plan.pendingSheetKey,'different host is independent');
  const q1 = question('q1', { at: 10 });
  const state = makeState(Shell, { snap: { pending: [q1] } });
  state.syncPendingSheet();
  assert.equal(state.pendingSheetVisible, true, '当前会话有提问时应自动弹出浮窗');
  assert.equal(state.focusClears, 1, '首次弹出浮窗立即清输入焦点');
  const firstKey = state.pendingSheetKey;
  assert.ok(firstKey.includes('hostA|hostA|sessA|sessA|question|q1|10|'), '浮窗键需包含主机、会话与条目身份');
  assert.deepEqual(plain(state.pendingSheetItems()), [q1], '浮窗仅渲染当前键匹配的条目');
  state.syncPendingSheet();
  assert.equal(state.pendingSheetKey, firstKey, '同一待答对象重复同步不得重建键');
  assert.equal(state.pendingSheetItems()[0], q1);
  assert.equal(state.focusClears, 1, '同一浮窗重复同步不得再次清焦点');

  const nonCard = { sessionId: 'sessA', kind: 'other', id: 'o1', at: 1 };
  const q2 = question('q2', { at: 20 });
  const a1 = approval('a1', { at: 30 });
  setPending(state, [nonCard, q2, a1]);
  state.syncPendingSheet();
  assert.equal(state.firstPendingSheetItem(), q2, '跳过非审批提问条目，按顺序取首个可答项');
  assert.equal(state.pendingSheetVisible, true);
  assert.notEqual(state.pendingSheetKey, firstKey, '条目变化时重建唯一键');
  assert.deepEqual(plain(state.pendingSheetItems()), [q2]);
  setPending(state, [nonCard, a1]);
  state.syncPendingSheet();
  assert.equal(state.firstPendingSheetItem(), a1, '前一项解决后展示下一待答项');
  assert.deepEqual(plain(state.pendingSheetItems()), [a1]);
  assert.ok(state.pendingSheetKey.includes('|approval|a1|30|7|'), '审批键需包含票据');
  setPending(state, []);
  state.syncPendingSheet();
  assert.equal(state.pendingSheetVisible, false, '待答项消失后隐藏浮窗');
  assert.deepEqual(plain(state.pendingSheetItems()), []);

  const filtered = makeState(Shell, { snap: { pending: [
    question('qA', { sessionId: 'sessA' }), question('qB', { sessionId: 'sessB' }), question('qGlobal', { sessionId: '' })
  ] } });
  assert.deepEqual(plain(filtered.pendingForSelected().map(item => item.id)), ['qA', 'qGlobal'], '仅投影当前会话与全局待答项');

  const original = question('same', { at: 5 });
  const identity = makeState(Shell, { snap: { pending: [original] } });
  identity.syncPendingSheet();
  const identityKey = identity.pendingSheetKey;
  identity.syncPendingSheet();
  assert.equal(identity.pendingSheetKey, identityKey);
  const clone = { ...original };
  setPending(identity, [clone]);
  identity.syncPendingSheet();
  assert.notEqual(identity.pendingSheetKey, identityKey, '同字段新对象必须重建浮窗键');
  assert.deepEqual(plain(identity.pendingSheetItems()), [clone]);

  const keyFor = (statePatch, itemPatch) => {
    const probe = makeState(Shell, statePatch);
    return probe.pendingSheetItemKey({ ...question('k', { at: 3 }), ...itemPatch });
  };
  const keyBase = keyFor({}, {});
  for (const [label, statePatch, itemPatch] of [
    ['activeHostId', { activeHostId: 'hostB' }, {}],
    ['composerHost', { composerHost: 'hostB' }, {}],
    ['composerSession', { composerSession: 'sessB' }, {}],
    ['sessionId', {}, { sessionId: 'sessB' }],
    ['kind', {}, { kind: 'approval' }],
    ['id', {}, { id: 'other' }],
    ['at', {}, { at: 4 }],
    ['ticket', {}, { approvalTicket: 9 }]
  ]) {
    assert.notEqual(keyFor(statePatch, itemPatch), keyBase, '浮窗键必须包含 ' + label);
  }

  const guardCases = [
    ['active', { active: false }],
    ['appForegroundActive', { appForegroundActive: false }],
    ['detailOpen', { detailOpen: false }],
    ['connectBusy', { connectBusy: true }],
    ['composerHost 不一致', { composerHost: 'hostB' }],
    ['activeHostId 不一致', { activeHostId: 'hostB' }],
    ['composerSession 为空', { composerSession: '' }],
    ['composerSession 不一致', { composerSession: 'sessB' }],
    ['selectedSessionId 不一致', { snap: { selectedSessionId: 'sessB' } }],
    ['snap 未连接', { snap: { connected: false } }],
    ['phase connecting', { snap: { phase: 'connecting' } }],
    ['phase degraded', { snap: { phase: 'degraded' } }],
    ['phase idle', { snap: { phase: 'idle' } }],
    ['featureSheetVisible', { featureSheetVisible: true }],
    ['sheetDismissing', { sheetDismissing: true }],
    ['sheet 非空', { sheet: 'settings' }],
    ['hostPickerOpen', { hostPickerOpen: true }],
    ['aboutOpen', { aboutOpen: true }],
    ['scanMode', { scanMode: 'qr' }],
    ['huaweiAccountOpen', { huaweiAccountOpen: true }],
    ['cloudSyncOpen', { cloudSyncOpen: true }],
    ['systemPickerActive', { systemPickerActive: true }],
    ['dictationPermissionBusy', { dictationPermissionBusy: true }],
    ['dictationPermissionDialogOpen', { dictationPermissionDialogOpen: true }]
  ];
  for (const [label, patch] of guardCases) {
    const guarded = makeState(Shell, { snap: { pending: [question('guard', { sessionId: '' })] } });
    guarded.syncPendingSheet();
    assert.equal(guarded.pendingSheetVisible, true, '守卫基线应显示: ' + label);
    if (Object.prototype.hasOwnProperty.call(patch, 'snap')) Object.assign(guarded.snap, patch.snap);
    for (const [key, value] of Object.entries(patch)) {
      if (key !== 'snap') guarded[key] = value;
    }
    guarded.syncPendingSheet();
    assert.equal(guarded.pendingSheetVisible, false, '条件不满足时必须隐藏浮窗: ' + label);
    assert.deepEqual(plain(guarded.pendingSheetItems()), [], '隐藏后不得继续渲染旧条目: ' + label);
  }

  const keyboard = makeState(Shell, { keyboardOpen: true, snap: { pending: [question('kb', { sessionId: '' })] } });
  keyboard.syncPendingSheet();
  assert.equal(keyboard.pendingSheetVisible, true, '键盘打开时也必须立即弹出浮窗');
  assert.equal(keyboard.pendingSheetItems().length, 1);
  assert.equal(keyboard.focusClears, 1, '键盘打开时首次弹窗也清输入焦点');
  keyboard.syncPendingSheet();
  assert.equal(keyboard.focusClears, 1, '键盘打开重复同步不重复清焦点');
  keyboard.keyboardOpen = false;
  keyboard.syncPendingSheet();
  assert.equal(keyboard.pendingSheetVisible, true, '键盘收起后保持浮窗');
  keyboard.keyboardOpen = true;
  keyboard.syncPendingSheet();
  assert.equal(keyboard.pendingSheetVisible, true, '浮窗内唤起键盘时保持浮窗');
  assert.equal(keyboard.pendingSheetItems().length, 1);
  assert.equal(keyboard.focusClears, 1);
  keyboard.featureSheetVisible = true;
  keyboard.syncPendingSheet();
  assert.equal(keyboard.pendingSheetVisible, false, '其它浮层抢占时隐藏浮窗');
  keyboard.featureSheetVisible = false;
  keyboard.systemPickerActive = true;
  keyboard.syncPendingSheet();
  assert.equal(keyboard.pendingSheetVisible, false, '系统选择器期间隐藏浮窗');
  keyboard.systemPickerActive = false;
  keyboard.onPendingGuardChanged();
  assert.equal(keyboard.pendingSheetVisible, true, '系统选择器返回后重新显示浮窗');
  assert.equal(keyboard.pendingSheetItems().length, 1);
  assert.equal(keyboard.focusClears, 2, '重新弹出再次清输入焦点');

  const stale = makeState(Shell, { snap: { pending: [question('old', { at: 1 })] } });
  stale.syncPendingSheet();
  const staleKey = stale.pendingSheetKey;
  const nextQuestion = question('next', { at: 2 });
  setPending(stale, [nextQuestion]);
  stale.pendingSheetVisible = true;
  stale.pendingSheetKey = staleKey;
  assert.deepEqual(plain(stale.pendingSheetItems()), [], '旧票据不得匹配下一题');
  stale.syncPendingSheet();
  assert.equal(stale.pendingSheetVisible, true, '下一题到达后仍正常显示');
  assert.notEqual(stale.pendingSheetKey, staleKey);
  assert.deepEqual(plain(stale.pendingSheetItems()), [nextQuestion]);

  const switching = makeState(Shell, { snap: { pending: [question('qA', { sessionId: 'sessA' })] } });
  switching.syncPendingSheet();
  assert.equal(switching.pendingSheetVisible, true);
  const oldKey = switching.pendingSheetKey;
  switching.composerSession = 'sessB';
  switching.snap.selectedSessionId = 'sessB';
  switching.pendingReady = false;
  switching.syncPendingSheet();
  assert.equal(switching.pendingSheetVisible, false, '切会话后旧会话待答不得继续显示');
  assert.deepEqual(plain(switching.pendingSheetItems()), []);
  const qB = question('qB', { sessionId: 'sessB' });
  setPending(switching, [qB]);
  switching.pendingSheetVisible = true;
  switching.pendingSheetKey = oldKey;
  assert.deepEqual(plain(switching.pendingSheetItems()), [], '旧会话键不得匹配新会话条目');
  switching.syncPendingSheet();
  assert.equal(switching.pendingSheetVisible, true, '新会话待答自动显示');
  assert.notEqual(switching.pendingSheetKey, oldKey);
  assert.deepEqual(plain(switching.pendingSheetItems()), [qB]);
  const sessionKey = switching.pendingSheetKey;
  switching.activeHostId = 'hostB';
  switching.composerHost = 'hostB';
  switching.syncPendingSheet();
  assert.notEqual(switching.pendingSheetKey, sessionKey, '切主机后旧键失效');
  assert.deepEqual(plain(switching.pendingSheetItems()), [qB]);
  const hostKey = switching.pendingSheetKey;
  switching.activeHostId = 'hostC';
  switching.syncPendingSheet();
  assert.equal(switching.pendingSheetVisible, false, '主机归属不一致时隐藏浮窗');
  switching.activeHostId = 'hostB';
  switching.pendingSheetVisible = true;
  switching.pendingSheetKey = hostKey;
  assert.deepEqual(plain(switching.pendingSheetItems()), [qB]);

  const disappearing = makeState(Shell, { snap: { pending: [question('q', { sessionId: '' })] } });
  disappearing.syncPendingSheet();
  const reopenKey = disappearing.pendingSheetKey;
  disappearing.onPendingSheetDisappear();
  assert.equal(disappearing.pendingSheetVisible, true, '系统收回后仍有待答时重新归一弹出');
  assert.equal(disappearing.pendingSheetKey, reopenKey);
  assert.equal(disappearing.pendingSheetItems().length, 1);
  const blockedDisappear = makeState(Shell, { snap: { pending: [question('q', { sessionId: '' })] } });
  blockedDisappear.syncPendingSheet();
  blockedDisappear.cloudSyncOpen = true;
  blockedDisappear.onPendingSheetDisappear();
  assert.equal(blockedDisappear.pendingSheetVisible, false);
  assert.equal(blockedDisappear.pendingSheetKey, '', '系统收回且条件不满足时清空键');
  assert.deepEqual(plain(blockedDisappear.pendingSheetItems()), []);
  const emptyDisappear = makeState(Shell);
  emptyDisappear.onPendingSheetDisappear();
  assert.equal(emptyDisappear.pendingSheetVisible, false);
  assert.equal(emptyDisappear.pendingSheetKey, '');
  const guardedHook = makeState(Shell, { snap: { pending: [question('q', { sessionId: '' })] } });
  guardedHook.onPendingGuardChanged();
  assert.equal(guardedHook.pendingSheetVisible, true, '其它浮层关闭回调触发同步');
  guardedHook.systemPickerActive = true;
  guardedHook.onPendingGuardChanged();
  assert.equal(guardedHook.pendingSheetVisible, false);
}

async function verifyStaleTicket(Shell) {
  const calls = [];
  let releaseOld;
  const oldDone = new Promise(resolve => { releaseOld = resolve; });
  const old = approval('old', { approvalTicket: 7, at: 11 });
  const next = approval('next', { approvalTicket: 9, at: 12 });
  const state = makeState(Shell, { snap: { pending: [old] } });
  state.hub.decideApproval = (id, allow, once, ticket) => {
    calls.push([id, ticket]);
    return id === 'old' ? oldDone : Promise.resolve(true);
  };
  state.syncPendingSheet();
  const oldDecision = state.decidePending(old, true);
  assert.equal(state.pendingApprovalTicket, 7);
  setPending(state, [next]);
  state.syncPendingSheet();
  assert.equal(state.pendingApprovalTicket, -1, '旧票据不得阻塞下一题');
  assert.deepEqual(plain(state.pendingSheetItems().map(item => item.id)), ['next']);
  await state.decidePending(next, true);
  assert.deepEqual(calls, [['old', 7], ['next', 9]], '下一题必须可以立即提交');
  assert.equal(state.pendingApprovalTicket, -1);

  let releaseNext;
  const nextDone = new Promise(resolve => { releaseNext = resolve; });
  state.hub.decideApproval = (id, allow, once, ticket) => {
    calls.push([id, ticket, 'second']);
    return nextDone;
  };
  const pendingNext = state.decidePending(next, true);
  assert.equal(state.pendingApprovalTicket, 9);
  releaseOld(true);
  await oldDecision;
  assert.equal(state.pendingApprovalTicket, 9, '旧票据完成不得清除新票据');
  releaseNext(true);
  await pendingNext;
  assert.equal(state.pendingApprovalTicket, -1);
  assert.equal(calls.length, 3);
}

function traceSheet(state) {
  const events = [];
  let visible = state.pendingSheetVisible;
  let key = state.pendingSheetKey;
  Object.defineProperty(state, 'pendingSheetVisible', {
    configurable: true, enumerable: true,
    get: () => visible,
    set: value => { if (value !== visible) { events.push('visible:' + String(value)); visible = value; } }
  });
  Object.defineProperty(state, 'pendingSheetKey', {
    configurable: true, enumerable: true,
    get: () => key,
    set: value => { if (value !== key) { events.push('key:' + String(value)); key = value; } }
  });
  return { events, reset() { events.length = 0; } };
}

function verifyReentry(Shell) {
  {
    const q1 = question('seq1', { at: 11 });
    const state = makeState(Shell, { snap: { pending: [q1] } });
    state.syncPendingSheet();
    assert.equal(state.pendingSheetVisible, true);
    assert.equal(state.focusClears, 1);
    const trace = traceSheet(state);
    const q2 = question('seq2', { at: 12 });
    setPending(state, [q2]);
    state.syncPendingSheet();
    assert.equal(state.pendingSheetVisible, true, '连续提问切换时浮窗保持显示');
    assert.deepEqual(plain(state.pendingSheetItems()), [q2]);
    assert.equal(state.focusClears, 1, '同一浮窗内换题不得重复清焦点');
    const key2 = state.pendingSheetKey;
    trace.reset();
    state.onPendingSheetDisappear();
    assert.equal(state.pendingSheetVisible, true, '旧退场回调不得隐藏新问题');
    assert.equal(state.pendingSheetKey, key2, '旧退场回调不得改写新问题键');
    assert.deepEqual(plain(state.pendingSheetItems()), [q2]);
    assert.deepEqual(trace.events, [], '旧退场回调不得清键或造成隐藏再显示闪断');
    state.onPendingSheetDisappear();
    assert.equal(state.pendingSheetVisible, true, '重复旧退场回调不得隐藏新问题');
    assert.equal(state.pendingSheetKey, key2);
    assert.deepEqual(trace.events, [], '重复旧退场回调必须幂等无闪断');

    setPending(state, []);
    state.syncPendingSheet();
    assert.equal(state.pendingSheetVisible, false);
    const q3 = question('seq3', { at: 13 });
    setPending(state, [q3]);
    state.syncPendingSheet();
    assert.equal(state.pendingSheetVisible, true);
    const key3 = state.pendingSheetKey;
    const focus3 = state.focusClears;
    trace.reset();
    state.onPendingSheetDisappear();
    state.onPendingSheetDisappear();
    assert.equal(state.pendingSheetVisible, true, '旧浮窗退场回调迟到不得清掉随后到达的新问题');
    assert.equal(state.pendingSheetKey, key3);
    assert.deepEqual(plain(state.pendingSheetItems()), [q3]);
    assert.equal(state.focusClears, focus3, '迟到退场回调不得重开浮窗或重复清焦点');
    assert.deepEqual(trace.events, [], '迟到退场回调不得造成短暂闪断');
  }
  {
    const q1 = question('fg1', { at: 21 });
    const state = makeState(Shell, { snap: { pending: [q1] } });
    state.syncPendingSheet();
    const trace = traceSheet(state);
    state.appForegroundActive = false;
    state.syncPendingSheet();
    assert.equal(state.pendingSheetVisible, false, '退到后台隐藏待答浮窗');
    assert.deepEqual(plain(state.pendingSheetItems()), []);
    state.onPendingSheetDisappear();
    assert.equal(state.pendingSheetVisible, false, '后台旧退场回调不得弹出浮窗');
    const q2 = question('fg2', { at: 22 });
    setPending(state, [q2]);
    state.syncPendingSheet();
    assert.equal(state.pendingSheetVisible, false, '后台新到问题不得弹出浮窗');
    state.onPendingSheetDisappear();
    assert.equal(state.pendingSheetVisible, false, '后台重复退场回调不得弹出浮窗');
    state.appForegroundActive = true;
    state.syncPendingSheet();
    assert.equal(state.pendingSheetVisible, true, '回到前台展示最新待答');
    assert.deepEqual(plain(state.pendingSheetItems()), [q2]);
    const key2 = state.pendingSheetKey;
    const focus2 = state.focusClears;
    trace.reset();
    state.planReviewTicket = 27;
    state.planReviewBodyHeight = 115;
    state.planReviewFinding = true;
    state.onPendingSheetDisappear();
    state.onPendingSheetDisappear();
    assert.equal(state.planReviewTicket, 27, '迟到回调不能作废新计划的尺寸回调');
    assert.equal(state.planReviewBodyHeight, 115);
    assert.equal(state.planReviewFinding, true);
    assert.equal(state.pendingSheetVisible, true, '后台旧浮窗迟到回调不得清掉前台新问题');
    assert.equal(state.pendingSheetKey, key2);
    assert.deepEqual(plain(state.pendingSheetItems()), [q2]);
    assert.equal(state.focusClears, focus2);
    assert.deepEqual(trace.events, [], '前后台切换后的迟到退场回调不得造成闪断');
  }
  {
    const item = question('fg-same', { at: 23 });
    const state = makeState(Shell, { snap: { pending: [item] } });
    state.syncPendingSheet();
    const key = state.pendingSheetKey;
    traceSheet(state);
    state.appForegroundActive = false;
    state.syncPendingSheet();
    state.onPendingSheetDisappear();
    assert.equal(state.pendingSheetVisible, false);
    state.appForegroundActive = true;
    state.syncPendingSheet();
    assert.equal(state.pendingSheetVisible, true, '前后台往返后同一待答不得丢失');
    assert.equal(state.pendingSheetKey, key);
    assert.deepEqual(plain(state.pendingSheetItems()), [item]);
    const focus = state.focusClears;
    const trace = traceSheet(state);
    state.onPendingSheetDisappear();
    state.onPendingSheetDisappear();
    assert.equal(state.pendingSheetVisible, true, '后台残留退场回调不得清掉同一待答');
    assert.equal(state.pendingSheetKey, key);
    assert.deepEqual(plain(state.pendingSheetItems()), [item]);
    assert.equal(state.focusClears, focus);
    assert.deepEqual(trace.events, [], '后台残留退场回调不得造成重新打开闪断');
  }
  {
    const item = question('recycle', { at: 31 });
    const state = makeState(Shell, { snap: { pending: [item] } });
    state.syncPendingSheet();
    const key = state.pendingSheetKey;
    traceSheet(state);
    state.onPendingSheetDisappear();
    assert.equal(state.pendingSheetVisible, true, '系统正常回收后仍有待答时重新展示');
    assert.equal(state.pendingSheetKey, key, '同一待答正常回收后保持唯一键');
    assert.deepEqual(plain(state.pendingSheetItems()), [item]);
    state.pendingSheetVisible = false;
    state.onPendingSheetDisappear();
    assert.equal(state.pendingSheetVisible, true, '绑定回写隐藏后正常回收不得丢掉同一待答');
    assert.equal(state.pendingSheetKey, key);
    assert.deepEqual(plain(state.pendingSheetItems()), [item]);
    state.onPendingSheetDisappear();
    assert.equal(state.pendingSheetVisible, true);
    assert.deepEqual(plain(state.pendingSheetItems()), [item]);
  }
  {
    const qa = question('qa', { sessionId: 'sessA', at: 41 });
    const state = makeState(Shell, { snap: { pending: [qa] } });
    state.syncPendingSheet();
    state.composerSession = 'sessB';
    state.snap.selectedSessionId = 'sessB';
    setPending(state, []);
    state.pendingReady = false;
    state.syncPendingSheet();
    assert.equal(state.pendingSheetVisible, false);
    const qb = question('qb', { sessionId: 'sessB', at: 42 });
    setPending(state, [qb]);
    state.syncPendingSheet();
    assert.equal(state.pendingSheetVisible, true);
    const keyB = state.pendingSheetKey;
    const focusB = state.focusClears;
    const trace = traceSheet(state);
    state.onPendingSheetDisappear();
    state.onPendingSheetDisappear();
    assert.equal(state.pendingSheetVisible, true, '切会话后旧会话浮窗迟到回调不得清掉新会话待答');
    assert.equal(state.pendingSheetKey, keyB);
    assert.deepEqual(plain(state.pendingSheetItems()), [qb]);
    assert.equal(state.focusClears, focusB);
    assert.deepEqual(trace.events, []);
  }
  {
    const oldItem = question('same', { at: 50 });
    const state = makeState(Shell, { snap: { pending: [oldItem] } });
    state.syncPendingSheet();
    const oldKey = state.pendingSheetKey;
    const newItem = question('same', { at: 51 });
    setPending(state, [newItem]);
    state.syncPendingSheet();
    const newKey = state.pendingSheetKey;
    assert.notEqual(newKey, oldKey, '同 id 新条目必须刷新浮窗键');
    const trace = traceSheet(state);
    state.onPendingSheetDisappear();
    state.onPendingSheetDisappear();
    assert.equal(state.pendingSheetVisible, true);
    assert.equal(state.pendingSheetKey, newKey, '旧条目退场回调不得清掉新条目键');
    assert.deepEqual(plain(state.pendingSheetItems()), [newItem], '不得复活旧条目');
    assert.deepEqual(trace.events, []);
    setPending(state, []);
    state.syncPendingSheet();
    const traceEmpty = traceSheet(state);
    state.onPendingSheetDisappear();
    assert.equal(state.pendingSheetVisible, false, '无待答时旧退场回调不得重新弹出');
    assert.deepEqual(plain(state.pendingSheetItems()), []);
    assert.equal(traceEmpty.events.includes('visible:true'), false);
  }
}

function compileBack(source) {
  const code = 'class Shell {\n' + methodBlock(source, 'onShellBackTick') + '\n' + methodBlock(source, 'panelBackStep') + '\n}\nShell';
  return runInNewContext(stripTypeScriptTypes(code), {
    getContext: () => ({ moveAbilityToBackground: () => Promise.resolve() })
  });
}

function verifyBackGuard(source) {
  const Shell = compileBack(source);
  const make = (overrides = {}) => {
    const calls = [];
    const state = Object.assign(new Shell(), {
      scanMode: '', active: true, pendingSheetVisible: true, cloudSyncOpen: false, huaweiAccountOpen: false,
      dictation: undefined, dictationPermissionBusy: false, dictationPermissionHome: false,
      sheet: 'settings', snap: { jobOutput: undefined, filePreview: undefined, subagentParentId: '' },
      featureSheetVisible: true, hostPickerOpen: true, detailOpen: true, inlineParent: '', activeHostId: 'hostA',
      dictationActive: () => false,
      syncPendingSheet: () => {},
      cancelMobileScan: () => calls.push('scan'),
      onCloseCloudSync: () => calls.push('cloud'),
      onCloseHuaweiAccount: () => calls.push('huawei'),
      cancelDictation: () => calls.push('dictation'),
      closeSheet: () => calls.push('closeSheet'),
      returnToParent: () => calls.push('returnToParent'),
      closeDetail: () => calls.push('closeDetail')
    });
    for (const [key, value] of Object.entries(overrides)) {
      if (key === 'snap') Object.assign(state.snap, value);
      else state[key] = value;
    }
    return { state, calls };
  };
  {
    const { state, calls } = make({ cloudSyncOpen: true, huaweiAccountOpen: true });
    state.onShellBackTick();
    assert.deepEqual(calls, [], '浮窗显示时返回键不得关闭其它浮层或离开详情');
    assert.equal(state.pendingSheetVisible, true);
    assert.equal(state.detailOpen, true);
  }
  {
    const { state, calls } = make({ pendingSheetVisible: false, cloudSyncOpen: true });
    state.onShellBackTick();
    assert.deepEqual(calls, ['cloud'], '无待答浮窗时保留原有返回关闭顺序');
  }
  {
    const { state, calls } = make({ pendingSheetVisible: false, detailOpen: true, sheet: '', featureSheetVisible: false, hostPickerOpen: false });
    state.onShellBackTick();
    assert.deepEqual(calls, ['closeDetail'], '无待答浮窗时返回正常离开详情');
  }
}

function verify(source, resources) {
  verifyView(source, resources);
  const Shell = compileSheet(source);
  verifySheetState(Shell);
  verifyReentry(Shell);
  verifyBackGuard(source);
}

function mutate(source, from, to) {
  assert.ok(source.includes(from), '变异点不存在: ' + from);
  const mutated = source.replace(from, () => to);
  assert.notEqual(mutated, source);
  return mutated;
}

function mutateInMethod(source, name, from, to) {
  const block = methodBlock(source, name);
  assert.ok(block.includes(from), name + ' 缺少变异点: ' + from);
  const changed = block.replace(from, () => to);
  assert.notEqual(changed, block);
  return mutate(source, block, changed);
}

verify(shell, strings);
await verifyStaleTicket(compileSheet(shell));
if (process.argv.includes('--self-test')) {
  const mutateRowMount = source => {
    const item = source.match(/^  ConversationRowItem\(row: ConversationRow\) \{[\s\S]*?^  \}/m)?.[0] ?? '';
    assert.ok(item.length > 0, '缺少 ConversationRowItem');
    return mutate(source, item, item.replace(/^  \}$/m, '    if (row.pending !== undefined) {\n      this.PendingCard(row.pending);\n    }\n  }'));
  };
  const mutateFocusClear = source => {
    for (const name of collectMethods(source, SHEET_METHODS)) {
      if (methodBlock(source, name).includes('clearFocus()')) {
        return mutateInMethod(source, name, 'clearFocus()', 'noFocusClear()');
      }
    }
    throw Error('缺少清输入焦点调用');
  };
  const mutateKeyboardImmediate = source => {
    const block = methodBlock(source, 'syncPendingSheet');
    assert.ok(block.includes('this.pendingSheetVisible = true;'), '缺少浮窗显示赋值');
    return mutateInMethod(source, 'syncPendingSheet',
      'this.pendingSheetVisible = true;', 'this.pendingSheetVisible = !this.keyboardOpen;');
  };
  const mutatePickerResync = source => {
    const block = methodBlock(source, 'addAttachment');
    assert.ok(block.includes('this.syncPendingSheet();'), 'addAttachment 缺少同步点');
    return mutate(source, block, block.replaceAll('this.syncPendingSheet();', ''));
  };
  const mutateStaleTicket = source => {
    for (const name of collectMethods(source, SHEET_METHODS)) {
      if (name === 'decidePending' || name === 'onPendingSheetDisappear' || name === 'hidePendingSheet') continue;
      if (methodBlock(source, name).includes('this.pendingApprovalTicket = -1;')) {
        return mutateInMethod(source, name, 'this.pendingApprovalTicket = -1;', '');
      }
    }
    return mutateInMethod(source, 'decidePending', '        this.pendingApprovalTicket = -1;', '');
  };
  const mutateDisappearRoute = source => {
    const route = source.match(/onDisappear:\s*\(\): void => \{\s*this\.onPendingSheetDisappear\([^;]*\);\s*\}/)?.[0];
    assert.ok(route, '缺少待答浮窗退场回调变异点');
    return mutate(source, route, 'onDisappear: (): void => { this.hidePendingSheet(); }');
  };
  const mutateDisappearBody = source => mutate(source, methodBlock(source, 'onPendingSheetDisappear'),
    '  private onPendingSheetDisappear(): void {\n' +
    '    this.pendingSheetVisible = false;\n' +
    '    this.pendingSheetKey = \'\';\n' +
    '    this.syncPendingSheet();\n' +
    '  }');
  const mutateDropRecycle = source => mutate(source, methodBlock(source, 'onPendingSheetDisappear'),
    '  private onPendingSheetDisappear(): void {\n' +
    '    this.pendingSheetVisible = false;\n' +
    '    this.pendingSheetKey = \'\';\n' +
    '  }');
  const mutateStaleKey = source => mutate(source, methodBlock(source, 'onPendingSheetDisappear'),
    '  private onPendingSheetDisappear(): void {\n' +
    '    this.pendingSheetKey = \'\';\n' +
    '    this.syncPendingSheet();\n' +
    '  }');
  const cases = [
    ['检出浮窗外侧交互透传回归', source => mutate(source, '          enableOutsideInteractive: false,\n', '          enableOutsideInteractive: true,\n')],
    ['检出浮窗下拉关闭回归', source => mutate(source,
      '          dragBar: false,\n          showClose: false,\n          enableOutsideInteractive: false,',
      '          dragBar: true,\n          showClose: false,\n          enableOutsideInteractive: false,')],
    ['检出浮窗关闭按钮回归', source => mutate(source,
      '          dragBar: false,\n          showClose: false,\n          enableOutsideInteractive: false,',
      '          dragBar: false,\n          showClose: true,\n          enableOutsideInteractive: false,')],
    ['检出关闭守卫放行 dismiss', source => mutate(source,
      '// 不调用 action.dismiss()：阻止点外侧、下拉与返回键误关，避免待答请求被无声撤回。', '_action.dismiss();')],
    ['检出 onDisappear 归一缺失', mutateDisappearRoute],
    ['检出迟到退场回调清掉新问题', mutateDisappearBody],
    ['检出迟到退场回调造成闪断', mutateStaleKey],
    ['检出正常回收丢失同一待答', mutateDropRecycle],
    ['检出待答问题卡可放弃回归', source => mutate(source, '          canCancel: false,', '          canCancel: true,')],
    ['检出等待提示脱离浮窗可见性', source => mutate(source,
      'waitVisible: this.detailOpen && this.appForegroundActive && this.pendingSheetVisible,',
      'waitVisible: this.detailOpen && this.appForegroundActive,')],
    ['检出浮窗未挂载待答卡', source => mutate(source, '            this.PendingCard(item);\n', '')],
    ['检出普通行重复挂载待答卡', source => mutateInMethod(source, 'rebuildConversationRows',
      'pending: undefined', 'pending: this.pendingForSelected()[0]')],
    ['检出消息列表重复挂载待答卡', mutateRowMount],
    ['检出首次弹窗未清输入焦点', mutateFocusClear],
    ['检出键盘打开延迟弹窗', mutateKeyboardImmediate],
    ['检出系统选择器返回未重新同步', mutatePickerResync],
    ['检出返回键关闭守卫缺失', source => mutateInMethod(source, 'onShellBackTick',
      '    if (this.pendingSheetVisible) {\n      return;\n    }\n', '')],
    ['检出主机归属守卫缺失', source => mutateInMethod(source, 'pendingSheetAllowed',
      'this.composerHost !== this.activeHostId', 'false')],
    ['检出会话归属守卫缺失', source => mutateInMethod(source, 'pendingSheetAllowed',
      'this.composerSession !== this.snap.selectedSessionId', 'false')],
    ['检出连接就绪守卫缺失', source => mutateInMethod(source, 'pendingSheetAllowed',
      'if (!this.snap.connected || this.snap.phase !== HubPhase.LIVE) {\n      return false;\n    }', '')],
    ['检出前台详情守卫缺失', source => mutateInMethod(source, 'pendingSheetAllowed',
      'if (!this.active || !this.appForegroundActive || !this.detailOpen || this.connectBusy) {\n      return false;\n    }',
      'if (!this.active) {\n      return false;\n    }')],
    ['检出条目切换不重建浮窗键', source => mutateInMethod(source, 'syncPendingSheet',
      'if (changed) {\n          this.pendingSheetKey = key;\n        }', '')],
    ['检出浮窗键未写入', source => mutateInMethod(source, 'syncPendingSheet',
      'this.pendingSheetKey = key;', "this.pendingSheetKey = '';")],
    ['检出会话过滤缺失', source => mutateInMethod(source, 'pendingForSelected',
      'if (item.sessionId.length === 0 || item.sessionId === sid)', 'if (true)')],
    ['检出待答类型过滤缺失', source => mutateInMethod(source, 'firstPendingSheetItem',
      'if (item.kind === PendingKind.APPROVAL || item.kind === PendingKind.QUESTION)', 'if (true)')],
    ['检出隐藏浮窗状态缺失', source => mutateInMethod(source, 'hidePendingSheet',
      'this.pendingSheetVisible = false;', '')],
    ['检出系统收回未清键', source => mutateInMethod(source, 'onPendingSheetDisappear',
      "this.pendingSheetKey = '';", '')],
    ['检出系统收回未重同步', source => mutateInMethod(source, 'onPendingSheetDisappear',
      'this.syncPendingSheet();', '')],
    ['检出其它浮层守卫监听缺失', source => mutate(source,
      "@Prop @Watch('onPendingGuardChanged') huaweiAccountOpen: boolean = false;", '@Prop huaweiAccountOpen: boolean = false;')],
    ['检出键盘变化未同步浮窗', source => mutateInMethod(source, 'onComposerKeyboardChanged',
      '    this.syncPendingSheet();\n', '')]
  ];
  for (const [label, mutateSource] of cases) {
    const mutated = mutateSource(shell);
    assert.throws(() => verify(mutated, strings), assert.AssertionError, label);
  }
  assert.throws(() => verify(mutateInMethod(shell, 'syncPendingSheet',
    'this.pendingSheetKey = key;', "this.pendingSheetKey = '';"), strings), assert.AssertionError);
  await assert.rejects(() => verifyStaleTicket(compileSheet(mutateStaleTicket(shell))),
    assert.AssertionError, '检出旧票据影响下一题');
}
console.log('PASS 待答浮窗：自动弹出与条目优先级、关闭守卫、外侧无透传、键盘避让、切会话切主机拒绝旧状态');