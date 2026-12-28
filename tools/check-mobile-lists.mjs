#!/usr/bin/env node
/** 手机会话分组、搜索与首页紧凑布局。用实际 ArkTS 方法和可控时钟验证，不访问 Host。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';

const read = file => readFileSync(new URL('../phone/src/main/ets/mobile/' + file + '.ets', import.meta.url), 'utf8');
const shellArg = process.argv.find(arg => arg.startsWith('--shell='));
const shell = shellArg ? readFileSync(resolve(shellArg.slice('--shell='.length)), 'utf8') : read('MobileShell');
const helpers = read('MobileHelpers');
const models = read('MobileModels');

function block(source, first, end) {
  const i = source.indexOf(first);
  const j = source.indexOf(end, i);
  assert(i >= 0 && j > i, '找不到 ' + first);
  return source.slice(i, j + end.length);
}

function checkView(page) {
  const list = block(page, '  SessionsTab() {', '\n  }');
  assert.match(list, /LazyForEach\(this\.sessionGroupSource,/);
  assert.match(list, /ListItemGroup\(\{ header: this\.SessionGroupHeader\(group\) \}\)/);
  assert.match(list, /if \(!this\.isGroupCollapsed\(group\)\)\s*\{\s*LazyForEach\(group\.rows,/);
  assert.match(list, /\.swipeAction\(this\.sessionSwipeAction\(item\)\)/);
  assert.match(list, /\.sticky\(StickyStyle\.Header\)/);
  assert.match(list, /this\.sessionItemLazyKey\(item, index, group\.sessions\.length\)/);
  assert.match(block(page, '  aboutToDisappear(): void {', '\n  }'), /this\.cancelSessionSearchTimers\(\)/);
  assert.match(block(page, '  private onChromeLayoutChanged(', '\n  }'), /this\.cancelSessionSearchTimers\(\)/);
  assert.match(page, /this\.sessionSearchOpen = false;\s*this\.cancelSessionSearchTimers\(\)/);
  assert.match(page, /\.onSubmit\(\(\): void => \{ this\.onSessionQueryChanged\(true\); \}\)/);
  assert.match(page, /if \(!this\.compactHome\(\)\) \{[\s\S]*?greetingForHour/);
  assert.match(page, /homeComposerTopY\(Number\(newArea\.position\.y\)\)/);
  assert.match(page, /\.barHeight\(this\.homeComposerBarHeight\(\)\)/);
  assert.match(page, /\.height\(this\.homeComposerInputHeight\(\)\)/);
  assert.match(page, /const HOME_COMPOSER_INPUT_IME_HEIGHT: number = 80;/);
  assert.match(page, /this\.syncHomeViewportCompact\(\);\s*this\.scheduleComposerFocusRestore\(/);
  assert.match(page, /this\.syncRootKeyboardOpen\(\);\s*this\.syncHomeViewportCompact\(\);/);
  assert.match(page, /if \(this\.homeComposerY >= 0 && !this\.homeLayoutVisible\(\)\) \{/);
}

function checkLogic(page) {
  const functions = ['sessionListBlankFlag', 'sessionHasStartedEvidence', 'sessionIsBlankNotStarted', 'sessionVisibleInMobileList', 'pathKey', 'workspaceTail', 'isSubagentSession', 'sessionTitle', 'compactHomeViewport',
    'homeComposerTopY'].map(name => block(helpers, 'function ' + name + '(', '\n}'));
  const methods = ['sessionLocallyStarted', 'sessionLocalDraftExists', 'workspaceTitleFor', 'findOrCreateGroup', 'rebuildGroups', 'sameSessionGroupRow',
    'syncSessionGroupRows', 'sessionGroupLazyKey', 'sessionItemLazyKey', 'sessionGroupKey',
    'isGroupCollapsed', 'toggleGroupCollapsed', 'setShowArchived', 'cancelSessionSearchTimers',
    'applySessionQuery', 'onSessionQueryChanged', 'imeLayoutOpen', 'homeLayoutVisible', 'compactHome',
    'syncHomeViewportCompact', 'homeComposerAttachmentExtra', 'homeComposerChipExtra',
    'homeComposerInputHeight', 'homeComposerInputExtra', 'homeComposerBlockHeight', 'homeComposerBarHeight'].map(name => block(page, '  private ' + name + '(', '\n  }'));
  const homeRootArea = block(page,
    '    .onAreaChange((_oldArea: Area, newArea: Area) => {\n      const nextHeight: number = Number(newArea.height);', '\n    })');
  const homeRootMethod = '  homeRootAreaChanged(_oldArea: Area, newArea: Area): void {\n'
    + homeRootArea.slice(homeRootArea.indexOf('\n') + 1, -'\n    })'.length) + '\n  }';
  const homeComposerArea = block(page,
    '          .onAreaChange((_oldArea: Area, newArea: Area): void => {', '\n          })');
  const homeComposerMethod = '  homeComposerAreaChanged(_oldArea: Area, newArea: Area): void {\n'
    + homeComposerArea.slice(homeComposerArea.indexOf('\n') + 1, -'\n          })'.length) + '\n  }';
  const source = [...functions, block(models, 'class SessionGroupDataSource ', '\n}'),
    block(models, 'class RowListDataSource<', '\n}'), 'class Shell {', ...methods,
    homeRootMethod, homeComposerMethod, '}',
    '({ shell: new Shell(), groups: new SessionGroupDataSource(), homeComposerTopY, compactHomeViewport })'];
  const timers = new Map();
  let serial = 0;
  const clock = {
    localized: (_ctx, id) => id, getContext: () => ({}), $r: id => id,
    getRecord: (obj, key) => obj?.[key], getBoolean: (obj, key) => obj?.[key],
    HOME_COMPOSER_INPUT_IME_HEIGHT: 80, TAB_SESSIONS: 'sessions', TAB_HOME: 'home', Curve: { FastOutSlowIn: 0 },
    setTimeout(fn) { timers.set(++serial, fn); return serial; },
    clearTimeout(id) { timers.delete(id); }
  };
  const { shell: state, groups, homeComposerTopY, compactHomeViewport } =
    runInNewContext(stripTypeScriptTypes(source.join('\n')), clock);
  const row = (id, cwd, title) => ({ id, cwd, title, origin: '', parentSessionId: '', updatedAt: 1 });
  const sessions = [row('a', '/A', 'Alpha'), row('b', '/A/', 'Beta'), row('c', '/C', 'Gamma'),
    { ...row('child', '/A', 'Gamma'), parentSessionId: 'b' }];
  const workspaceRows = [{ path: '/A/', title: 'first' }, { path: '/A', title: 'duplicate' },
    { path: '/empty', title: 'empty' }];
  const archived = ['a', 'b'];
  const hubCalls = { revision: 0, attachment: 0 };
  Object.assign(state, {
    composerHost: '', sessionDrafts: new Map(), locallyStartedSessions: [],
    tab: 'sessions', detailOpen: false, sessionSearchOpen: true, sessionQueryTimer: -1, sessionFocusTimer: -1,
    sessionQuery: '', appliedSessionQuery: '', groupsVersion: 0, sessionGroups: [], archivedGroups: [],
    showArchived: false, collapsedGroupKeys: [], pendingArchivedIds: ['b'], pendingUnarchivedIds: ['a', 'b'],
    sessionGroupSource: groups, snap: { workspaceRows, sessions, archivedSessionIds: archived },
    active: true, tab: 'sessions', detailOpen: false, shortHomeViewport: false, homeViewportHeight: 0,
    imeUnderlayHeight: 0, homeComposerY: -1, keyboardOpen: false, homeInput: { files: [], plan: false, goal: '', agentPreset: '' },
    hub: {
      hasMobileAttachmentDraft: () => { hubCalls.attachment++; return false; },
      mobileAttachmentDraftRevision: () => { hubCalls.revision++; return 0; }
    }
  });
  const rebuildBody = block(page, '  private rebuildGroups(', '\n  }');
  assert.match(rebuildBody, /mobileAttachmentDraftRevision\(\)/, '分组重建缓存键使用 Hub 附件草稿世代');
  assert.equal(rebuildBody.includes('hasMobileAttachmentDraft('), false, '分组重建不得逐会话查询附件草稿');
  const refresh = () => state.rebuildGroups(state.snap.sessions, archived);
  refresh();
  assert.ok(hubCalls.revision > 0, '重建缓存键读取 Hub 附件草稿世代');
  assert.equal(groups.totalCount(), 3, '保留空工作区并合并重复路径');
  assert.equal(groups.getData(0).label, 'first');
  assert.equal(groups.getData(1).rows.totalCount(), 0);
  assert.equal(groups.getData(2).rows.getData(0).id, 'c');
  assert.equal(state.activeSessionCountValue, 2);
  assert.equal(state.archivedSessionCountValue, 1);
  state.snap.pinnedSessionIds = ['c', 'a'];
  refresh();
  assert.equal(groups.getData(0).label, 'app.string.mobile_session_pinned');
  assert.deepEqual(Array.from(groups.getData(0).sessions, x => x.id), ['c','a'], '按主机顺序合并不同工作区的置顶项');
  assert.equal(state.activeSessionCountValue, 2);
  assert.equal(state.archivedSessionCountValue, 1);
  state.snap.pinnedSessionIds = [];
  refresh();
  const first = groups.getData(0);
  const key = state.sessionGroupLazyKey(first);
  const itemKey = state.sessionItemLazyKey(first.rows.getData(0), 0, 1);
  let reloads = 0;
  first.rows.registerDataChangeListener({ onDataReloaded() { reloads++; } });
  state.snap.sessions = sessions.map(s => ({ ...s }));
  refresh();
  assert.equal(reloads, 0, '无关快照不能重建组内列表');
  state.snap.sessions = [{ ...sessions[0], title: 'Alpha-2' }, ...sessions.slice(1)];
  refresh();
  assert.equal(groups.getData(0).rows, first.rows);
  assert.equal(reloads, 1);
  assert.equal(state.sessionGroupLazyKey(groups.getData(0)), key);
  assert.notEqual(state.sessionItemLazyKey(first.rows.getData(0), 0, 1), itemKey);
  state.toggleGroupCollapsed(first);
  assert.notEqual(state.sessionGroupLazyKey(first), key);
  state.setShowArchived(true);
  assert.equal(groups.getData(0).rows.getData(0).id, 'b');
  assert.equal(state.isGroupCollapsed(groups.getData(0)), false);
  state.setShowArchived(false);
  assert.equal(state.isGroupCollapsed(groups.getData(0)), true);

  const type = query => { state.sessionQuery = query; state.onSessionQueryChanged(); };
  type('G');
  type('Ga');
  type('  GAMMA ');
  assert.equal(timers.size, 1, '连续输入仅保留最后一次筛选');
  state.snap.sessions = state.snap.sessions.slice();
  refresh();
  assert.equal(groups.totalCount(), 3, '等待期间快照不得提前套用输入框的查询');
  for (const [id, fn] of timers) { timers.delete(id); fn(); }
  assert.equal(groups.totalCount(), 1);
  assert.equal(groups.getData(0).rows.getData(0).id, 'c');
  type('b');
  type('');
  assert.equal(timers.size, 0);
  assert.equal(groups.totalCount(), 3, '清空即时恢复');
  type('/A');
  state.onSessionQueryChanged(true);
  assert.equal(timers.size, 0);
  assert.equal(groups.totalCount(), 1, '提交搜索立即生效');
  type('c');
  state.sessionFocusTimer = clock.setTimeout(() => assert.fail('退出后抢焦点'));
  state.cancelSessionSearchTimers();
  assert.equal(timers.size, 0);

  type('');
  state.snap.sessions = Array.from({ length: 5000 }, (_, i) => row(String(i), '/large', 'row ' + i));
  refresh();
  const large = groups.getData(2);
  assert.equal(large.rows.totalCount(), 5000);
  assert.equal(large.rows.getData(4999).id, '4999');
  assert(state.sessionGroupLazyKey(large).length < 100, '外层键不得串接全部标题');
  assert.equal(compactHomeViewport(360, false), true);
  assert.equal(compactHomeViewport(805, false), false);
  state.active = true;
  state.tab = 'home';
  state.detailOpen = false;
  state.keyboardOpen = false;
  state.shortHomeViewport = false;
  state.imeUnderlayHeight = 0;
  state.homeViewportHeight = 0;
  assert.equal(state.homeLayoutVisible(), true);
  assert.equal(state.homeComposerBlockHeight(), 244);
  state.keyboardOpen = true;
  assert.equal(state.compactHome(), true, '可见首页响应键盘进入紧凑布局');
  assert.equal(state.homeComposerBlockHeight(), 226);
  state.detailOpen = true;
  assert.equal(state.homeLayoutVisible(), false);
  assert.equal(state.compactHome(), false, '详情页覆盖时隐藏首页不因键盘重排');
  assert.equal(state.homeComposerBlockHeight(), 244);
  state.detailOpen = false;
  state.tab = 'sessions';
  assert.equal(state.compactHome(), false, '其他根页签的隐藏首页不因键盘重排');
  state.tab = 'home';
  state.active = false;
  assert.equal(state.compactHome(), false, '后台首页不因键盘重排');
  state.active = true;
  state.detailOpen = true;
  state.shortHomeViewport = true;
  assert.equal(state.compactHome(), true, '短视口紧凑标记不依赖键盘或可见性');
  state.shortHomeViewport = false;
  // 隐藏期间只记录实测高度，回到可见首页后补偿一次。
  state.homeRootAreaChanged({ position: { y: 0 } }, { height: 360 });
  assert.equal(state.homeViewportHeight, 360);
  assert.equal(state.shortHomeViewport, false, '隐藏首页实测高度不写短视口状态');
  assert.equal(state.compactHome(), false);
  state.detailOpen = false;
  state.tab = 'home';
  state.active = true;
  state.syncHomeViewportCompact();
  assert.equal(state.shortHomeViewport, true, '回到可见首页后按记录高度补偿紧凑布局');
  assert.equal(state.compactHome(), true);
  state.homeRootAreaChanged({ position: { y: 0 } }, { height: 805 });
  assert.equal(state.homeViewportHeight, 805);
  assert.equal(state.shortHomeViewport, false, '可见首页按实测高度恢复非紧凑布局');
  // 隐藏首页不更新输入卡位置；首次定位仍需完成。
  let animates = 0;
  state.getUIContext = () => ({ animateTo(_options, action) { animates++; action(); } });
  state.homeComposerY = 193;
  state.detailOpen = true;
  state.homeComposerAreaChanged({}, { position: { y: 300 } });
  assert.equal(state.homeComposerY, 193, '隐藏首页不重排输入卡位置');
  assert.equal(animates, 0);
  state.detailOpen = false;
  state.homeComposerAreaChanged({}, { position: { y: 300 } });
  assert.equal(state.homeComposerY, homeComposerTopY(300), '可见首页跟随输入卡位置变化');
  assert.equal(animates, 1);
  state.homeComposerY = -1;
  state.detailOpen = true;
  state.homeComposerAreaChanged({}, { position: { y: 270 } });
  assert.equal(state.homeComposerY, homeComposerTopY(270), '隐藏期间首次定位仍完成');
  state.detailOpen = false;
  state.tab = 'home';
  state.active = true;
  state.shortHomeViewport = false;
  state.keyboardOpen = true;
  state.homeInput.plan = false;
  state.homeInput.files = [];
  state.homeInput.goal = '';
  state.homeInput.plan = true;
  assert.equal(state.homeComposerBlockHeight(), 272);
  assert.equal(state.homeComposerBarHeight(), 302);
  state.homeInput.files = [{ name: 'a' }];
  assert.equal(state.homeComposerBlockHeight(), 374, '附件预览条增加 102vp');
  assert.equal(state.homeComposerBarHeight(), 404);
  state.keyboardOpen = false;
  assert.equal(state.homeComposerBlockHeight(), 392);
  assert.equal(state.homeComposerBarHeight(), 442, '非紧凑输入卡也计入附件条');
  state.homeInput.plan = false;
  state.homeInput.files = [];
  state.homeInput.goal = '目标';
  assert.equal(state.homeComposerBlockHeight(), 290, '计划或目标条增加 46vp');
  assert.equal(state.homeComposerBarHeight(), 340);
  state.homeInput.goal = '';
  state.homeInput.agentPreset = 'standard';
  assert.equal(state.homeComposerBlockHeight(), 290, '单独会话预设条增加 46vp');
  assert.equal(state.homeComposerBarHeight(), 340);
  state.keyboardOpen = true;
  assert.equal(state.homeComposerBlockHeight(), 272, '紧凑布局下单独预设条增加 46vp');
  assert.equal(state.homeComposerBarHeight(), 302);
  state.keyboardOpen = false;
  state.homeInput.goal = '目标';
  assert.equal(state.homeComposerBlockHeight(), 290, '预设与目标共用一个条，不重复加高');
  assert.equal(state.homeComposerBarHeight(), 340);
  state.homeInput.goal = '';
  state.homeInput.plan = true;
  assert.equal(state.homeComposerBlockHeight(), 290, '预设与计划共用一个条，不重复加高');
  assert.equal(state.homeComposerBarHeight(), 340);
  state.homeInput.files = [{ name: 'a' }];
  assert.equal(state.homeComposerBlockHeight(), 392, '预设与附件条叠加');
  assert.equal(state.homeComposerBarHeight(), 442);
  state.keyboardOpen = true;
  assert.equal(state.homeComposerBlockHeight(), 374, '紧凑布局下预设与附件条叠加');
  assert.equal(state.homeComposerBarHeight(), 404);
  for (const top of [18, 193, 270]) assert.equal(homeComposerTopY(top) + 15, top);
}

checkView(shell);
checkLogic(shell);
if (process.argv.includes('--self-test')) {
  const mutations = [
    [checkView, 'LazyForEach(group.rows,', 'ForEach(group.sessions,'],
    [checkView, '.sticky(StickyStyle.Header)', ''],
    [checkView, 'Number(newArea.position.y)', '491'],
    [checkLogic, 'archived.delete(this.pendingUnarchivedIds[i])', 'archived.add(this.pendingUnarchivedIds[i])'],
    [checkLogic, 'query: string = this.appliedSessionQuery;', 'query: string = this.sessionQuery;'],
    [checkLogic, 'this.shortHomeViewport || (this.homeLayoutVisible() && this.imeLayoutOpen())', 'this.shortHomeViewport'],
    [checkLogic, 'this.homeLayoutVisible() && this.imeLayoutOpen()', 'this.imeLayoutOpen()'],
    [checkLogic, 'if (!this.homeLayoutVisible() || this.homeViewportHeight <= 0) {', 'if (this.homeViewportHeight <= 0) {'],
    [checkLogic, 'this.syncHomeViewportCompact(nextHeight);', ''],
    [checkLogic, 'if (this.homeComposerY >= 0 && !this.homeLayoutVisible()) {', 'if (false) {'],
    [checkLogic, 'if (this.homeComposerY >= 0 && !this.homeLayoutVisible()) {', 'if (this.homeComposerY >= 0) {'],
    [checkLogic, 'this.homeInput.files.length > 0 ? 102 : 0', 'this.homeInput.files.length > 0 ? 46 : 0'],
    [checkLogic, 'this.homeInput.plan || this.homeInput.goal.length > 0 ||', 'this.homeInput.plan ||'],
    [checkLogic, '|| this.homeInput.agentPreset.length > 0 ? 46 : 0', '? 46 : 0'],
    [checkLogic, 'return this.homeInput.plan || this.homeInput.goal.length > 0 || this.homeInput.agentPreset.length > 0 ? 46 : 0;',
      'return (this.homeInput.plan || this.homeInput.goal.length > 0 ? 46 : 0) + (this.homeInput.agentPreset.length > 0 ? 46 : 0);'],
    [checkLogic, 'attachHub.mobileAttachmentDraftRevision()', '0']
  ];
  for (const [check, before, after] of mutations) {
    const mutant = shell.replace(before, after);
    assert.notEqual(mutant, shell, '变异未生效 ' + before);
    assert.throws(() => check(mutant), '未检出回归 ' + before);
  }
}
console.log('通过手机会话搜索、归档与折叠、组内懒加载、紧凑输入卡及隐藏首页不重排检查');
