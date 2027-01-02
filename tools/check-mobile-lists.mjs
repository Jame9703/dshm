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
const actions = read('MobileSessionActions');

function checkActionFit(page, component) {
  const fit = component.match(/\.onAreaChange\((\(_old: Area, area: Area\): void => \{[\s\S]*?\n    \})\)/);
  assert.ok(fit, '会话操作需测量自然内容高度');
  assert.match(component, /Scroll\(\) \{\s*this\.ActionContent\(\)\s*\}\s*\.width\('100%'\)\s*\.layoutWeight\(1\)/);
  assert.ok(/this\.sessionActionBodyHeight = 0;\s*this\.showSheet\('sessionActions'\)/.test(page), '打开面板前重置旧尺寸');
  const panel = block(page, '        MobileSessionActions({', '\n        })');
  const callback = panel.match(/fit:\s*(\(height: number\): void => \{[\s\S]*?\})\s*,?\s*(?:perform:|\}\))/);
  assert.ok(callback, '会话操作面板需接入高度回调');
  assert.ok(/height:\s*this\.featureSheetHeight\(\)/.test(page), '使用实测浮窗高度');
  const methods = ['sheetFrameHeight', 'featureSheetHeight'].map(name => block(page, '  private ' + name + '(', '\n  }'));
  const ctl = runInNewContext(stripTypeScriptTypes('class Shell {\n' + methods.join('\n') + '\n}\nnew Shell()'),
    { SheetSize: { LARGE: 'large' } });
  const state = Object.assign(ctl, { mounted: true, sheet: 'sessionActions', bottomInset: 16, notice: '', sessionActionBodyHeight: 0,
    accountWebVisible: () => false, sheetLines: () => 1 });
  state.fit = runInNewContext(stripTypeScriptTypes(callback[1]), state);
  const report = runInNewContext(stripTypeScriptTypes(fit[1]), state);
  const measure = () => state.featureSheetHeight();
  assert.equal(measure(), 438);
  for (const [body, total] of [[108,220],[262,374],[142.2,255],[Infinity,255],[0,255],[480,438]]) {
    report({}, { height: body });
    assert.equal(measure(), total, '会话操作正文高度 ' + body);
  }
  state.mounted = false;
  report({}, { height: 100 });
  assert.equal(measure(), 438);
  state.sessionActionBodyHeight = 142;
  state.notice = 'notice';
  assert.equal(measure(), 438, '提示出现时给可滚动内容保留空间');
  state.sheet = 'sessionExport';
  state.fit(320);
  assert.equal(state.sessionActionBodyHeight, 142, '已切换面板时忽略迟到的测量结果');
}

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
  assert.match(page, /import \{ MobileSessionIndicator \} from '\.\/MobileSessionIndicator';/);
  const compactRow = block(page, '  SessionCompactRow(item: SessionListItem, first: boolean, last: boolean) {', '\n  }');
  assert.match(compactRow, /MobileSessionIndicator\(\{/);
  assert.match(compactRow, /unread: this\.sessionRowUnread\(item\.id\)/);
  assert.match(compactRow, /failed: this\.sessionRowFailed\(item\.id\)/);
  assert.match(compactRow, /running: this\.sessionRowRunning\(item\)/);
  assert.match(compactRow, /pending: this\.sessionPendingKind\(item\.id\)/);
  assert.ok(compactRow.indexOf('MobileSessionIndicator({') < compactRow.indexOf('Text(timeLabel(item.updatedAt))'),
    '状态指示位于时间之前');
  assert.match(compactRow, /\.height\(52\)/, '状态指示不改变行高');
  assert.match(page, /unread: this\.sessionActionUnread\(\),\s*readingReady: this\.sessionActionReadingReady\(\),/);
  checkActionFit(page, actions);
  assert.match(page, /this\.hub\.markSessionReading\(item\.id, host, action === 'unread'\)/);
  assert.doesNotMatch(block(page, '  private rebuildGroups(', '\n  }'),
    /sessionReading|sessionRowUnread|sessionPendingKind/, '已读状态不得触发分组重建');
  assert.doesNotMatch(block(page, '  private sessionItemLazyKey(', '\n  }'),
    /sessionReading|sessionRow|sessionPending/, '状态变化不得重排行键');
  assert.doesNotMatch(block(page, '  private sameSessionGroupRow(', '\n  }'),
    /sessionReading|sessionRow|sessionPending/, '状态变化不得重建组内列表');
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
    '({ shell: new Shell(), groups: new SessionGroupDataSource(), homeComposerTopY, compactHomeViewport, pathKey })'];
  const timers = new Map();
  let serial = 0;
  const clock = {
    localized: (_ctx, id) => id, getContext: () => ({}), $r: id => id,
    getRecord: (obj, key) => obj?.[key], getBoolean: (obj, key) => obj?.[key],
    HOME_COMPOSER_INPUT_IME_HEIGHT: 80, TAB_SESSIONS: 'sessions', TAB_HOME: 'home', Curve: { FastOutSlowIn: 0 },
    setTimeout(fn) { timers.set(++serial, fn); return serial; },
    clearTimeout(id) { timers.delete(id); }
  };
  const { shell: state, groups, homeComposerTopY, compactHomeViewport, pathKey } =
    runInNewContext(stripTypeScriptTypes(source.join('\n')), clock);
  // F09: pathKey 与 Web workspaceKey 同口径——只去尾部多余分隔符，保留大小写、分隔符和文件系统根。
  assert.equal(pathKey('/A/'), '/A');
  assert.equal(pathKey('/A///'), '/A');
  assert.equal(pathKey('/'), '/');
  assert.equal(pathKey('///'), '/');
  assert.equal(pathKey(''), '');
  assert.equal(pathKey('C:\\'), 'C:\\');
  assert.equal(pathKey('C:/'), 'C:/');
  assert.equal(pathKey('C:\\work\\'), 'C:\\work');
  assert.equal(pathKey('C:/work/'), 'C:/work');
  assert.equal(pathKey('d:\\Work\\My App\\中文\\'), 'd:\\Work\\My App\\中文');
  assert.notEqual(pathKey('C:/Work'), pathKey('c:/work'), '不同拼写保持独立键，不按大小写或分隔符合并');
  assert.notEqual(pathKey('C:/Work'), pathKey('C:\\Work'), '分隔符拼写本身不改写');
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
  assert.equal(state.homeComposerBarHeight(), 274, '透明承载层不得遮挡重连或下一行操作');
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
  assert.equal(state.homeComposerBarHeight(), 422, '非紧凑输入卡也计入附件条');
  state.homeInput.plan = false;
  state.homeInput.files = [];
  state.homeInput.goal = '目标';
  assert.equal(state.homeComposerBlockHeight(), 290, '计划或目标条增加 46vp');
  assert.equal(state.homeComposerBarHeight(), 320);
  state.homeInput.goal = '';
  state.homeInput.agentPreset = 'standard';
  assert.equal(state.homeComposerBlockHeight(), 290, '单独会话预设条增加 46vp');
  assert.equal(state.homeComposerBarHeight(), 320);
  state.keyboardOpen = true;
  assert.equal(state.homeComposerBlockHeight(), 272, '紧凑布局下单独预设条增加 46vp');
  assert.equal(state.homeComposerBarHeight(), 302);
  state.keyboardOpen = false;
  state.homeInput.goal = '目标';
  assert.equal(state.homeComposerBlockHeight(), 290, '预设与目标共用一个条，不重复加高');
  assert.equal(state.homeComposerBarHeight(), 320);
  state.homeInput.goal = '';
  state.homeInput.plan = true;
  assert.equal(state.homeComposerBlockHeight(), 290, '预设与计划共用一个条，不重复加高');
  assert.equal(state.homeComposerBarHeight(), 320);
  state.homeInput.files = [{ name: 'a' }];
  assert.equal(state.homeComposerBlockHeight(), 392, '预设与附件条叠加');
  assert.equal(state.homeComposerBarHeight(), 422);
  state.keyboardOpen = true;
  assert.equal(state.homeComposerBlockHeight(), 374, '紧凑布局下预设与附件条叠加');
  assert.equal(state.homeComposerBarHeight(), 404);
  for (const top of [18, 193, 270]) assert.equal(homeComposerTopY(top) + 15, top);
}

function checkReadingState(page) {
  const names = ['sessionRowUnread', 'sessionRowFailed', 'sessionRowRunning', 'sessionPendingKind',
    'pendingItemIsPlanReview', 'readingPageVisible', 'sessionActionUnread', 'sessionActionReadingReady'];
  const methods = names.map(name => block(page, '  private ' + name + '(', '\n  }'));
  const source = ['class Shell {', ...methods, '}',
    '({ shell: new Shell() })'].join('\n');
  const { shell: state } = runInNewContext(stripTypeScriptTypes(source), {
    PendingKind: { APPROVAL: 'approval', QUESTION: 'question' }, HubPhase: { LIVE: 'live' }
  });
  const row = (id, fields) => ({ sessionId: id, completedTurn: 0, readTurn: 0, manualUnread: false,
    failed: false, unread: false, ...fields });
  const reading = new Map();
  reading.set('A', row('A', { completedTurn: 2, readTurn: 1, manualUnread: true, failed: true, unread: true }));
  reading.set('B', row('B', { completedTurn: 3, readTurn: 2, manualUnread: false, failed: true, unread: true }));
  reading.set('C', row('C', { completedTurn: 2, readTurn: 2, manualUnread: false, failed: false, unread: false }));
  reading.set('D', row('D', { completedTurn: 0, readTurn: 0, manualUnread: true, failed: false, unread: true }));
  reading.set('E', row('E', { completedTurn: 1, readTurn: 1, manualUnread: false, failed: true, unread: false }));
  Object.assign(state, {
    active: true, appForegroundActive: true, detailOpen: true, connectBusy: false,
    composerHost: 'H', activeHostId: 'H', composerSession: 'A',
    pendingSheetVisible: false, featureSheetVisible: false, sheetDismissing: false, sheet: '',
    hostPickerOpen: false, aboutOpen: false, scanMode: '', huaweiAccountOpen: false, cloudSyncOpen: false,
    systemPickerActive: false, dictationPermissionBusy: false, dictationPermissionDialogOpen: false,
    actionItem: { id: 'A' }, actionHost: 7,
    hub: { terminalHostRevision: () => 7 },
    snap: { selectedSessionId: 'A', connected: true, phase: 'live', running: false,
      sessionReading: reading, sessionReadingReady: true, sessionActionHost: 7, pending: [] }
  });
  const item = (id, fields = {}) => ({ id, running: false, ...fields });
  assert.equal(state.sessionRowRunning(item('X')), false);
  assert.equal(state.sessionRowRunning(item('X', { running: true })), true, '列表运行标记');
  assert.equal(state.sessionRowRunning(item('A')), false, '未运行会话不借用运行态');
  state.snap.running = true;
  assert.equal(state.sessionRowRunning(item('A')), true, '当前选中会话以 Hub 实际运行态补充');
  assert.equal(state.sessionRowRunning(item('B')), false, '运行态只归属对应会话');
  assert.equal(state.sessionRowRunning(item('')), false);
  state.snap.running = false;

  assert.equal(state.sessionRowUnread('A'), true, '手动未读');
  assert.equal(state.sessionRowFailed('A'), true, '未读失败点');
  assert.equal(state.sessionRowUnread('B'), true, '自然完成未读');
  assert.equal(state.sessionRowFailed('B'), true, '完成失败点');
  assert.equal(state.sessionRowUnread('C'), false);
  assert.equal(state.sessionRowFailed('C'), false);
  assert.equal(state.sessionRowUnread('D'), true, '手动提醒不依赖完成轮次');
  assert.equal(state.sessionRowUnread('E'), false);
  assert.equal(state.sessionRowFailed('E'), false, '非未读不显示失败');
  assert.equal(state.sessionRowUnread('missing'), false);
  assert.equal(state.sessionRowUnread(''), false);
  state.composerSession = 'B';
  state.snap.selectedSessionId = 'B';
  assert.equal(state.sessionRowUnread('B'), false, '正查看会话隐藏自然完成未读');
  assert.equal(state.sessionRowFailed('B'), false, '正查看隐藏失败点');
  assert.equal(state.sessionRowUnread('A'), true, '手动提醒在查看其它会话时仍显示');
  state.detailOpen = false;
  assert.equal(state.sessionRowUnread('B'), true, '列表显示未读');
  state.detailOpen = true;
  state.active = false;
  assert.equal(state.readingPageVisible(), false, '后台不视为可见');
  assert.equal(state.sessionRowUnread('B'), true, '后台显示未读');
  state.active = true;
  state.appForegroundActive = false;
  assert.equal(state.readingPageVisible(), false, '非前台不视为可见');
  state.appForegroundActive = true;
  for (const [key, value] of [['sheet', 'model'], ['featureSheetVisible', true], ['sheetDismissing', true],
    ['pendingSheetVisible', true], ['hostPickerOpen', true], ['aboutOpen', true], ['scanMode', 'qr'],
    ['huaweiAccountOpen', true], ['cloudSyncOpen', true], ['systemPickerActive', true],
    ['dictationPermissionBusy', true], ['dictationPermissionDialogOpen', true], ['connectBusy', true],
    ['detailOpen', false]]) {
    const before = state[key];
    state[key] = value;
    assert.equal(state.readingPageVisible(), false, '覆盖或隐藏时不可确认已读 ' + key);
    state[key] = before;
  }
  assert.equal(state.readingPageVisible(), true);
  state.composerHost = 'OTHER';
  assert.equal(state.readingPageVisible(), false, '主机不一致');
  state.composerHost = 'H';
  state.composerSession = '';
  assert.equal(state.readingPageVisible(), false, '会话为空');
  state.composerSession = 'A';
  state.snap.selectedSessionId = 'B';
  assert.equal(state.readingPageVisible(), false, '选中会话不一致');
  state.snap.selectedSessionId = 'A';
  state.snap.connected = false;
  assert.equal(state.readingPageVisible(), false);
  state.snap.connected = true;
  state.snap.phase = 'connecting';
  assert.equal(state.readingPageVisible(), false);
  state.snap.phase = 'live';
  assert.equal(state.readingPageVisible(), true);

  state.actionItem = { id: 'A' };
  assert.equal(state.sessionActionUnread(), true);
  state.actionItem = { id: 'C' };
  assert.equal(state.sessionActionUnread(), false);
  state.actionItem = undefined;
  assert.equal(state.sessionActionUnread(), false);
  assert.equal(state.sessionActionReadingReady(), false, '未选操作项不可标记已读');
  state.actionItem = { id: 'A' };
  assert.equal(state.sessionActionReadingReady(), true);
  state.snap.sessionReadingReady = false;
  assert.equal(state.sessionActionReadingReady(), false, '已读基线未就绪');
  state.snap.sessionReadingReady = true;
  state.snap.connected = false;
  assert.equal(state.sessionActionReadingReady(), false, '断连不可标记');
  state.snap.connected = true;
  state.snap.sessionActionHost = 8;
  assert.equal(state.sessionActionReadingReady(), false, '主机修订不一致');
  state.snap.sessionActionHost = 7;
  state.actionHost = -1;
  assert.equal(state.sessionActionReadingReady(), false, '无主机票据');
  state.actionHost = 7;

  state.snap.pending = [
    { sessionId: 'A', kind: 'question', id: 'q-a', questions: [{ planReview: false }] },
    { sessionId: 'B', kind: 'question', id: 'p#plan-review' },
    { sessionId: 'C', kind: 'approval', id: 'approval-c' },
    { sessionId: '', kind: 'approval', id: 'global' },
    { sessionId: 'D', kind: 'question', id: 'q-d', questions: [{ planReview: false }, { planReview: true }] }
  ];
  assert.equal(state.sessionPendingKind('A'), 'question');
  assert.equal(state.sessionPendingKind('B'), 'plan');
  assert.equal(state.sessionPendingKind('C'), 'approval');
  assert.equal(state.sessionPendingKind('D'), 'plan');
  assert.equal(state.sessionPendingKind('E'), '', '未知 sessionId 不匹配');
  assert.equal(state.sessionPendingKind(''), '', '空 sessionId 不匹配');
  assert.equal(state.sessionPendingKind('global'), '', '全局待答不映射到会话行');
  state.snap.pending.push({ sessionId: 'A', kind: 'question', id: 'p-a2', questions: [{ planReview: true }] });
  assert.equal(state.sessionPendingKind('A'), 'plan', '方案复核优先于普通问题');
  state.snap.pending.push({ sessionId: 'A', kind: 'approval', id: 'approval-a' });
  assert.equal(state.sessionPendingKind('A'), 'approval', '审批优先于方案与问题');
  state.snap.pending = [
    { sessionId: 'B', kind: 'question', id: 'q-b', questions: [{ planReview: false }] },
    { sessionId: 'B', kind: 'question', id: 'plan-b', questions: [{ planReview: true }] }
  ];
  assert.equal(state.sessionPendingKind('B'), 'plan');
  state.snap.pending = [];
  assert.equal(state.sessionPendingKind('A'), '');
}

checkView(shell);
checkLogic(shell);
checkReadingState(shell);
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
    [checkLogic, 'attachHub.mobileAttachmentDraftRevision()', '0'],
    [checkView, 'height: this.featureSheetHeight()', 'height: 438']
  ];
  for (const [check, before, after] of mutations) {
    const mutant = shell.replace(before, after);
    assert.notEqual(mutant, shell, '变异未生效 ' + before);
    assert.throws(() => check(mutant), '未检出回归 ' + before);
  }
  for (const anchor of ['this.fit(height);', 'this.mounted && ', 'Number.isFinite(height) && ', 'this.ActionContent()']) {
    const mutant = actions.replace(anchor, '');
    assert.notEqual(mutant, actions);
    assert.throws(() => checkActionFit(shell, mutant), assert.AssertionError, anchor);
  }
  for (const [before, after] of [
    ['if (row.manualUnread === true) { return true; }', ''],
    ['return viewing !== id && row.completedTurn > row.readTurn;', 'return row.completedTurn > row.readTurn;'],
    ['if (item.sessionId !== id) { continue; }', 'if (item.sessionId.length === 0) { continue; }'],
    ["if (item.id.endsWith('#plan-review')) { return true; }", ''],
    ["if (item.kind === PendingKind.APPROVAL) { return 'approval'; }", ''],
    ['if (!this.sessionRowUnread(id)) { return false; }', ''],
    ['return this.actionHost >= 0 && this.snap.sessionReadingReady && this.snap.connected &&',
      'return this.actionHost >= 0 && this.snap.connected &&'],
    ['if (this.pendingSheetVisible || this.featureSheetVisible || this.sheetDismissing || this.sheet.length > 0 ||',
      'if (this.featureSheetVisible || this.sheetDismissing || this.sheet.length > 0 ||']
  ]) {
    const mutant = shell.replace(before, after);
    assert.notEqual(mutant, shell, '变异未生效 ' + before);
    assert.throws(() => checkReadingState(mutant), '未检出状态回归 ' + before);
  }
}
console.log('通过手机会话搜索、归档与折叠、组内懒加载、紧凑输入卡、隐藏首页不重排及会话已读状态指示检查');
