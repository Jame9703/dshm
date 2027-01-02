#!/usr/bin/env node
/**
 * 离线校验手机会话轮次导航的 MobileShell 状态逻辑：
 *   · 抽取 MobileShell.ets 中 conversationEntrySeq、turnNavigationCurrent、
 *     loadTurnNavigation、jumpToTurnMark，在 VM 中运行；
 *   · 覆盖按轮次 seq 区间匹配、局部回放、本地 fallback、空历史失效、
 *     旧回包/关闭重开同会话、失败不跳、跨页与无进展停止；
 *   · 仅读取仓内源码，不访问网络、设备、构建产物或用户数据。
 * 用法：node tools/check-mobile-turn-nav.mjs [--self-test]
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
import { verifyTrace } from './lib/mobile-execution-trace.mjs';
await verifyTrace(process.argv.includes('--self-test'));
const baseShell = read('phone/src/main/ets/mobile/MobileShell.ets');
const plain = value => JSON.parse(JSON.stringify(value));

const METHOD_NAMES = ['conversationEntrySeq', 'turnNavigationCurrent', 'loadTurnNavigation', 'jumpToTurnMark'];

function methodOf(source, name) {
  const found = source.match(new RegExp('^  (?:private )?(?:async )?' + name + '\\([\\s\\S]*?^  \\}', 'm'));
  assert.ok(found, '缺少方法 ' + name);
  return found[0];
}

function staticChecks(shell) {
  assert.match(shell, /private turnPanelOwner: string = '';/);
  assert.match(shell, /private turnPanelGeneration: number = -1;/);
  assert.match(shell, /private turnNavigationTicket: number = 0;/);
  assert.match(shell, /private turnNavigationCurrent\(ticket: number, key: string, generation: number\): boolean \{/);
  assert.match(shell, /private async loadTurnNavigation\(\): Promise<MobileTurnMark\[\]> \{/);
  assert.match(shell, /private async jumpToTurnMark\(mark: MobileTurnMark, nextSeq: number\): Promise<boolean> \{/);
  assert.match(shell, /private conversationEntrySeq\(entry: ConversationEntry\): number \{/);
  assert.match(shell,
    /this\.turnNavigationTicket\+\+;\s*\n\s*this\.turnPanelOwner = this\.composerKey;\s*\n\s*this\.turnPanelGeneration = this\.connectGeneration;/,
    '打开轮次面板必须递增票据并记录归属');
  assert.match(shell,
    /this\.turnNavigationTicket\+\+;\s*\n\s*this\.turnPanelOwner = '';\s*\n\s*this\.turnPanelGeneration = -1;/,
    '关闭浮层必须递增票据并清空归属');
  assert.match(shell, /load: \(\): Promise<MobileTurnMark\[\]> => this\.loadTurnNavigation\(\),/,
    '轮次面板必须接入 loadTurnNavigation');
  assert.match(shell, /jump: \(turn: MobileTurnMark, nextSeq: number\): Promise<boolean> => this\.jumpToTurnMark\(turn, nextSeq\)/,
    '轮次面板必须接入 jumpToTurnMark');

  const methods = METHOD_NAMES.map(name => methodOf(shell, name)).join('\n');
  const code = methods.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(code, /\b(?:any|unknown)\b/, 'ArkTS 严格子集禁止 any/unknown');
  assert.doesNotMatch(code, /\bas\s+[A-Za-z_{[]/, 'ArkTS 严格子集禁止类型断言');
  assert.doesNotMatch(code, /\b(?:console|hilog)\s*\./, '导航逻辑不得输出日志');
  assert.doesNotMatch(code, /requestPermissions|abilityAccessCtrl|AppStorage|PersistentStorage|preferences/,
    '导航逻辑不得引入权限或持久化');
  assert.doesNotMatch(code, /fetch\(|XMLHttpRequest|http:\/\/|https:\/\//, '导航逻辑不得直接联网');
  const load = methodOf(shell, 'loadTurnNavigation');
  assert.match(load, /await this\.hub\.readTurnOutline\(\)/, '进入面板必须先读取主机大纲');
  assert.match(load, /turn: 0, seq: seq/, '本地 fallback 不得伪造全局轮号');
  assert.match(load, /row\.role !== 'user' \|\| row\.item\.relayKind \|\| row\.item\.internal/,
    '本地 fallback 必须过滤转发与内部消息');
}

function buildApi(shell) {
  const methods = METHOD_NAMES.map(name => methodOf(shell, name)).join('\n');
  const timers = [];
  let timerSeq = 0;
  class ConversationFrame {
    constructor(run) {
      this.run = run;
    }
    onFrame() {
      this.run();
    }
  }
  const sandbox = {
    ConversationFrame,
    ScrollAlign: { START: 1, END: 2 },
    setTimeout(fn, ms) {
      timerSeq++;
      timers.push({ id: timerSeq, fn, ms });
      return timerSeq;
    }
  };
  const stripped = stripTypeScriptTypes('class Nav {\n' + methods + '\n}\n;({ Nav })', { mode: 'transform' });
  const api = runInNewContext(stripped, sandbox);
  api.timers = timers;
  return api;
}

const mkEntry = (seq, role, extra = {}) => ({
  id: extra.id ?? ('entry-' + seq + '-' + role),
  role,
  body: extra.body ?? (role === 'user' ? 'q' + seq : 'a' + seq),
  item: extra.noItem ? undefined : {
    id: extra.itemId ?? (seq >= 0 ? 'ev-' + seq : 'bad'),
    relayKind: extra.relay ?? false,
    internal: extra.internal ?? false
  }
});
const mark = (turn, seq, extra = {}) => ({ turn, seq, prompt: extra.prompt ?? '', response: extra.response ?? '' });
const defer = () => {
  let resolve = () => {};
  let reject = () => {};
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};

function makeNav(api, cfg = {}) {
  api.timers.length = 0;
  const calls = {
    readOutline: 0, loadOlder: 0, closeSheet: 0, clearFocus: 0, flush: 0,
    clearLocated: 0, cancelFocus: 0, scroll: [], frames: []
  };
  const nav = new api.Nav();
  nav.sheet = cfg.sheet ?? 'turnOutline';
  nav.turnPanelOwner = cfg.owner ?? 'key-A';
  nav.turnPanelGeneration = cfg.generation ?? 3;
  nav.turnNavigationTicket = cfg.ticket ?? 1;
  nav.composerKey = cfg.composerKey ?? 'key-A';
  nav.connectGeneration = cfg.connectGeneration ?? 3;
  nav.sessionValid = cfg.sessionValid ?? true;
  nav.historyMotion = cfg.historyMotion ?? 0;
  nav.olderRequestKey = cfg.olderRequestKey ?? '';
  nav.locateEpoch = cfg.locateEpoch ?? 11;
  nav.locatedEntryId = '';
  nav.jumpAnchorId = '';
  nav.detailAtBottom = true;
  nav.detailStackFromEnd = true;
  nav.detailScrollFrame = undefined;
  nav.entries = cfg.entries ?? [];
  nav.windowStart = cfg.start ?? 0;
  nav.historyHasMore = cfg.hasMore ?? false;
  nav.olderLoading = cfg.olderLoading ?? false;
  nav.historyLoading = cfg.historyLoading ?? false;
  nav.outline = cfg.outline ?? [];
  nav.detailScroller = {
    scrollToIndex(index, smooth, align) { calls.scroll.push({ index, smooth, align }); }
  };
  nav.messageSessionCurrent = (key, generation) =>
    nav.sessionValid && key === nav.composerKey && generation === nav.connectGeneration;
  nav.conversationEntries = () => nav.entries;
  nav.cancelComposerFocusRestore = () => { calls.cancelFocus++; };
  nav.clearLocatedMessage = () => { calls.clearLocated++; nav.locatedEntryId = ''; };
  nav.closeSheet = () => {
    calls.closeSheet++;
    nav.sheet = '';
    nav.turnNavigationTicket++;
    nav.turnPanelOwner = '';
    nav.turnPanelGeneration = -1;
  };
  nav.flushSnapshotNow = () => { calls.flush++; };
  nav.getUIContext = () => ({
    getFocusController: () => ({ clearFocus: () => { calls.clearFocus++; } }),
    postFrameCallback: frame => { calls.frames.push(frame); }
  });
  nav.hub = {
    turnWindowStart: () => nav.windowStart,
    snapshot: () => ({
      historyHasMore: nav.historyHasMore,
      olderLoading: nav.olderLoading,
      historyLoading: nav.historyLoading
    }),
    loadOlderHistory: async () => {
      calls.loadOlder++;
      if (calls.loadOlder > 50) { throw new Error('loadOlderHistory 无界循环'); }
      if (cfg.loadOlder) { return cfg.loadOlder(nav, calls); }
      return false;
    },
    readTurnOutline: async () => {
      calls.readOutline++;
      if (cfg.readOutline) { return cfg.readOutline(nav, calls); }
      return nav.outline;
    }
  };
  return { nav: nav, calls: calls };
}

async function verify(shell) {
  staticChecks(shell);
  const api = buildApi(shell);

  // ── conversationEntrySeq：仅接受 ev-<seq>，长度与安全整数受控 ──
  {
    const { nav } = makeNav(api);
    assert.equal(nav.conversationEntrySeq(mkEntry(42, 'user')), 42);
    assert.equal(nav.conversationEntrySeq(mkEntry(0, 'user')), 0);
    assert.equal(nav.conversationEntrySeq({ id: 'x', role: 'user', body: '', item: undefined }), -1);
    assert.equal(nav.conversationEntrySeq(mkEntry(1, 'user', { itemId: 'ev-' })), -1);
    assert.equal(nav.conversationEntrySeq(mkEntry(1, 'user', { itemId: 'ev-1x' })), -1);
    assert.equal(nav.conversationEntrySeq(mkEntry(1, 'user', { itemId: 'ev--1' })), -1);
    assert.equal(nav.conversationEntrySeq(mkEntry(1, 'user', { itemId: 'ev-01' })), 1);
    assert.equal(nav.conversationEntrySeq(mkEntry(1, 'user', { itemId: 'ev-' + '9'.repeat(18) })), -1);
  }

  // ── 按轮次 seq 区间匹配：范围内优先普通用户，取第一个用户或首条，越界截止 ──
  {
    const entries = [
      mkEntry(4, 'assistant'),
      mkEntry(10, 'assistant'),
      mkEntry(11, 'user', { relay: true }),
      mkEntry(15, 'user'),
      mkEntry(20, 'user'),
      mkEntry(25, 'assistant')
    ];
    const { nav, calls } = makeNav(api, { entries, start: 10, hasMore: false });
    const ok = await nav.jumpToTurnMark(mark(2, 10), 20);
    assert.equal(ok, true);
    assert.equal(calls.closeSheet, 1, '跳转成功才关闭面板');
    assert.equal(nav.jumpAnchorId, 'entry-15-user', '区间内优先选择普通用户而非转发消息');
    assert.equal(nav.locatedEntryId, 'entry-15-user');
    assert.equal(calls.clearFocus, 1);
    assert.equal(calls.frames.length, 1);
    assert.equal(calls.scroll.length, 0);
    calls.frames[0].run();
    assert.deepEqual(plain(calls.scroll), [{ index: 3, smooth: false, align: 1 }]);
    assert.equal(api.timers.length, 1);
    assert.equal(api.timers[0].ms, 2100);
    assert.equal(calls.clearLocated, 1);
    api.timers[0].fn();
    assert.equal(nav.locatedEntryId, '', '定位提示按时清除');
    assert.equal(calls.clearLocated, 2);
  }
  {
    // 区间仅助手/转发消息且上界处有普通用户：不得越过 nextSeq 选中边界用户。
    const entries = [mkEntry(10, 'assistant'), mkEntry(12, 'user', { relay: true }), mkEntry(20, 'user')];
    const { nav } = makeNav(api, { entries, start: 10, hasMore: false });
    assert.equal(await nav.jumpToTurnMark(mark(2, 10), 20), true);
    assert.equal(nav.jumpAnchorId, 'entry-10-assistant', '越界用户不得入选');
  }
  {
    // 区间内无用户时回退区间首条；nextSeq=-1 表示最后一轮，忽略上界。
    const first = makeNav(api, { entries: [mkEntry(10, 'assistant'), mkEntry(19, 'assistant')], start: 10 });
    assert.equal(await first.nav.jumpToTurnMark(mark(2, 10), 20), true);
    assert.equal(first.nav.jumpAnchorId, 'entry-10-assistant');
    const last = makeNav(api, {
      entries: [mkEntry(10, 'assistant'), mkEntry(15, 'user'), mkEntry(30, 'user')], start: 10
    });
    assert.equal(await last.nav.jumpToTurnMark(mark(2, 10), -1), true);
    assert.equal(last.nav.jumpAnchorId, 'entry-15-user');
  }
  {
    // 区间内没有任何条目：失败不跳。
    const { nav, calls } = makeNav(api, { entries: [mkEntry(1, 'user'), mkEntry(30, 'user')], start: 0 });
    assert.equal(await nav.jumpToTurnMark(mark(2, 10), 20), false);
    assert.equal(calls.closeSheet, 0);
    assert.equal(calls.frames.length, 0);
    assert.equal(nav.sheet, 'turnOutline');
  }
  {
    // 非法参数：seq/nextSeq 非安全整数、nextSeq <= seq（-1 除外）、面板不当前。
    const entries = [mkEntry(10, 'user'), mkEntry(15, 'user')];
    for (const [m, next] of [
      [mark(1, -1), 20], [mark(1, 1.5), 20], [mark(1, 10), 10], [mark(1, 10), 5],
      [mark(1, 10), 1.5], [mark(1, 10), Number.MAX_SAFE_INTEGER + 1]
    ]) {
      const { nav, calls } = makeNav(api, { entries, start: 0 });
      assert.equal(await nav.jumpToTurnMark(m, next), false, JSON.stringify([m, next]));
      assert.equal(calls.closeSheet, 0);
    }
    const wrongSheet = makeNav(api, { entries, start: 0, sheet: 'backgroundJobs' });
    assert.equal(await wrongSheet.nav.jumpToTurnMark(mark(1, 10), 20), false);
    const wrongOwner = makeNav(api, { entries, start: 0, composerKey: 'key-B' });
    assert.equal(await wrongOwner.nav.jumpToTurnMark(mark(1, 10), 20), false);
    const wrongGeneration = makeNav(api, { entries, start: 0, connectGeneration: 4 });
    assert.equal(await wrongGeneration.nav.jumpToTurnMark(mark(1, 10), 20), false);
    const sessionGone = makeNav(api, { entries, start: 0, sessionValid: false });
    assert.equal(await sessionGone.nav.jumpToTurnMark(mark(1, 10), 20), false);
  }

  // ── 局部回放：turn=0 仅按精确 seq 命中，不翻页、不伪造区间 ──
  {
    const entries = [mkEntry(5, 'user'), mkEntry(6, 'assistant')];
    const { nav, calls } = makeNav(api, {
      entries, start: 50, hasMore: true, loadOlder: () => { throw new Error('局部回放不得翻页'); }
    });
    assert.equal(await nav.jumpToTurnMark(mark(0, 5), 6), true);
    assert.equal(nav.jumpAnchorId, 'entry-5-user');
    assert.equal(calls.loadOlder, 0);
    assert.equal(calls.flush, 0);
  }
  {
    const entries = [mkEntry(4, 'user'), mkEntry(8, 'user')];
    const { nav, calls } = makeNav(api, { entries, start: -1, hasMore: false });
    assert.equal(await nav.jumpToTurnMark(mark(0, 5), -1), false, '局部标记必须精确命中 seq');
    assert.equal(calls.closeSheet, 0);
  }

  // ── loadTurnNavigation：主机大纲优先，空大纲才本地 fallback ──
  {
    const serverMarks = [mark(1, 5, { prompt: '服务端', response: '答' }), mark(2, 9)];
    const { nav, calls } = makeNav(api, {
      entries: [mkEntry(5, 'user')], start: 0, outline: serverMarks
    });
    const got = await nav.loadTurnNavigation();
    assert.deepEqual(plain(got), plain(serverMarks), '非空大纲直接返回');
    assert.equal(calls.readOutline, 1);
  }
  {
    const longPrompt = 'p'.repeat(300);
    const longResponse = 'r'.repeat(300);
    const entries = [
      mkEntry(1, 'user', { body: longPrompt }),
      mkEntry(2, 'assistant', { body: longResponse }),
      mkEntry(3, 'user', { relay: true, body: '转发' }),
      mkEntry(4, 'user', { internal: true, body: '内部' }),
      mkEntry(5, 'user', { body: 'q5' }),
      mkEntry(6, 'assistant', { body: 'a6' }),
      mkEntry(7, 'user', { itemId: 'not-seq', body: '坏序号' }),
      mkEntry(8, 'user', { body: 'q8' }),
      mkEntry(9, 'user', { body: 'q9' }),
      mkEntry(10, 'assistant', { body: 'a10' }),
      mkEntry(9, 'user', { body: '重复序号' }),
      mkEntry(1, 'user', { body: '倒退序号' }),
      mkEntry(11, 'assistant', { noItem: true }),
      mkEntry(12, 'user', { body: 'q12' })
    ];
    const { nav, calls } = makeNav(api, { entries, start: 0, outline: [] });
    const got = plain(await nav.loadTurnNavigation());
    assert.equal(calls.readOutline, 1);
    assert.deepEqual(got, [
      { turn: 0, seq: 1, prompt: longPrompt.slice(0, 240), response: longResponse.slice(0, 240) },
      { turn: 0, seq: 5, prompt: 'q5', response: 'a6' },
      { turn: 0, seq: 8, prompt: 'q8', response: '' },
      { turn: 0, seq: 9, prompt: 'q9', response: 'a10' },
      { turn: 0, seq: 12, prompt: 'q12', response: '' }
    ], '本地 fallback 过滤转发/内部/坏序号/倒退序号并限制预览长度');
    assert.ok(got.every(row => row.turn === 0), '本地 fallback 轮号必须为 0');
  }

  // ── 空历史失效：无历史窗口、空条目、无上界可读均不得跳转 ──
  {
    const noWindow = makeNav(api, { entries: [mkEntry(10, 'user')], start: -1, hasMore: false });
    assert.equal(await noWindow.nav.jumpToTurnMark(mark(2, 10), 20), false, '无历史窗口失效');
    assert.equal(noWindow.calls.closeSheet, 0);
    assert.equal(noWindow.calls.frames.length, 0);
    const empty = makeNav(api, { entries: [], start: 0, hasMore: false });
    assert.equal(await empty.nav.jumpToTurnMark(mark(2, 10), 20), false, '空历史失效');
    assert.equal(empty.calls.closeSheet, 0);
    const noMore = makeNav(api, { entries: [mkEntry(10, 'user')], start: 50, hasMore: false });
    assert.equal(await noMore.nav.jumpToTurnMark(mark(2, 10), 20), false);
    assert.equal(noMore.calls.loadOlder, 0);
    const lostWindow = makeNav(api, {
      entries: [mkEntry(10, 'user')], start: 50, hasMore: true,
      loadOlder: nav => { nav.windowStart = -1; return true; }
    });
    assert.equal(await lostWindow.nav.jumpToTurnMark(mark(2, 10), 20), false);
    assert.equal(lostWindow.calls.flush, 0, '窗口丢失不得刷新快照');
    assert.equal(lostWindow.calls.closeSheet, 0);
  }

  // ── 旧回包/关闭重开同会话：票据、归属、世代、当前会话任一变化都丢弃 ──
  {
    const pending = defer();
    const { nav, calls } = makeNav(api, {
      owner: 'key-A', generation: 3, ticket: 1, entries: [mkEntry(5, 'user')], start: 0,
      readOutline: () => pending.promise
    });
    const loading = nav.loadTurnNavigation();
    assert.equal(calls.readOutline, 1);
    nav.sheet = '';
    nav.turnNavigationTicket++;
    nav.turnPanelOwner = '';
    nav.turnPanelGeneration = -1;
    pending.resolve([mark(1, 5, { prompt: '旧回包' })]);
    assert.deepEqual(plain(await loading), [], '关闭后旧回包必须丢弃');
  }
  {
    const stale = defer();
    const fresh = [mark(4, 40, { prompt: '新回包' })];
    let readCount = 0;
    const { nav, calls } = makeNav(api, {
      owner: 'key-A', generation: 3, ticket: 1,
      entries: [mkEntry(5, 'user')], start: 0,
      readOutline: () => { readCount++; return readCount === 1 ? stale.promise : Promise.resolve(fresh); }
    });
    const loading = nav.loadTurnNavigation();
    // 模拟关闭后再次打开同一会话：owner/generation 保持不变，仅票据递增。
    nav.sheet = '';
    nav.turnNavigationTicket++;
    nav.turnPanelOwner = '';
    nav.turnPanelGeneration = -1;
    nav.sheet = 'turnOutline';
    nav.turnNavigationTicket++;
    nav.turnPanelOwner = 'key-A';
    nav.turnPanelGeneration = 3;
    stale.resolve([mark(2, 5, { prompt: '旧会话回包' })]);
    assert.deepEqual(plain(await loading), [], '关闭重开同会话后旧回包不得覆盖');
    assert.deepEqual(plain(await nav.loadTurnNavigation()), plain(fresh), '新票据读取正常回包');
    assert.equal(calls.readOutline, 2);
  }
  {
    // 回包前会话失效：不得回退本地 fallback 返回旧条目。
    const pending = defer();
    const { nav } = makeNav(api, {
      entries: [mkEntry(5, 'user')], start: 0, ticket: 4,
      readOutline: () => pending.promise
    });
    const loading = nav.loadTurnNavigation();
    nav.sessionValid = false;
    pending.resolve([]);
    assert.deepEqual(plain(await loading), [], '会话失效后空大纲不得走本地 fallback');
  }
  {
    // 未进入正确面板/归属不匹配：不发起读取。
    const notCurrent = makeNav(api, { sheet: 'backgroundJobs', readOutline: () => { throw new Error('不应读取'); } });
    assert.deepEqual(plain(await notCurrent.nav.loadTurnNavigation()), []);
    const wrongGen = makeNav(api, { connectGeneration: 8, readOutline: () => { throw new Error('不应读取'); } });
    assert.deepEqual(plain(await wrongGen.nav.loadTurnNavigation()), []);
    const wrongOwner = makeNav(api, { composerKey: 'key-B', readOutline: () => { throw new Error('不应读取'); } });
    assert.deepEqual(plain(await wrongOwner.nav.loadTurnNavigation()), []);
  }
  {
    // 跳转翻页在途时关闭重开同会话：旧翻页结果不得落地。
    const pending = defer();
    const { nav, calls } = makeNav(api, {
      entries: [mkEntry(5, 'user'), mkEntry(6, 'assistant')], start: 50, hasMore: true, ticket: 2,
      loadOlder: () => pending.promise
    });
    const jumping = nav.jumpToTurnMark(mark(2, 5), 20);
    assert.equal(calls.loadOlder, 1);
    nav.turnNavigationTicket++;
    nav.sheet = 'turnOutline';
    nav.turnPanelOwner = 'key-A';
    nav.turnPanelGeneration = 3;
    pending.resolve(true);
    assert.equal(await jumping, false, '旧翻页回包不得落地');
    assert.equal(calls.flush, 0);
    assert.equal(calls.closeSheet, 0);
    assert.equal(calls.frames.length, 0);
  }

  // ── 失败不跳：历史加载失败/受阻/快照无更多/无进展均返回 false 且无副作用 ──
  {
    const fail = makeNav(api, {
      entries: [mkEntry(10, 'user')], start: 100, hasMore: true, loadOlder: () => false
    });
    assert.equal(await fail.nav.jumpToTurnMark(mark(2, 10), 20), false, '历史失败不跳');
    assert.equal(fail.calls.loadOlder, 1);
    assert.equal(fail.calls.closeSheet, 0);
    assert.equal(fail.calls.clearFocus, 0);
    assert.equal(fail.calls.frames.length, 0);
    assert.equal(fail.calls.flush, 0);
    assert.equal(fail.nav.locatedEntryId, '');
    assert.equal(fail.nav.jumpAnchorId, '');
    assert.equal(fail.nav.sheet, 'turnOutline');

    const blocked = makeNav(api, {
      entries: [mkEntry(10, 'user')], start: 100, hasMore: true, olderLoading: true,
      loadOlder: () => { throw new Error('加载中不得并发翻页'); }
    });
    assert.equal(await blocked.nav.jumpToTurnMark(mark(2, 10), 20), false);
    assert.equal(blocked.calls.loadOlder, 0);
    const historyBusy = makeNav(api, {
      entries: [mkEntry(10, 'user')], start: 100, hasMore: true, historyLoading: true
    });
    assert.equal(await historyBusy.nav.jumpToTurnMark(mark(2, 10), 20), false);
    assert.equal(historyBusy.calls.loadOlder, 0);
    const olderBusy = makeNav(api, {
      entries: [mkEntry(10, 'user')], start: 100, hasMore: true, olderRequestKey: 'other'
    });
    assert.equal(await olderBusy.nav.jumpToTurnMark(mark(2, 10), 20), false);
    assert.equal(olderBusy.calls.loadOlder, 0);
  }
  {
    // 翻页途中会话切换或历史动作变化：旧结果不得落地。
    for (const mutate of [
      nav => { nav.sessionValid = false; },
      nav => { nav.historyMotion++; }
    ]) {
      const { nav, calls } = makeNav(api, {
        entries: [mkEntry(10, 'user')], start: 100, hasMore: true,
        loadOlder: current => { mutate(current); current.windowStart = 5; return true; }
      });
      assert.equal(await nav.jumpToTurnMark(mark(2, 10), 20), false);
      assert.equal(calls.flush, 0);
      assert.equal(calls.closeSheet, 0);
      assert.equal(calls.frames.length, 0);
    }
  }

  // ── 跨页：多页向前补载到目标区间，每页刷新快照，到界即停 ──
  {
    const entries = [mkEntry(5, 'user'), mkEntry(6, 'assistant'), mkEntry(19, 'user'), mkEntry(20, 'user')];
    const { nav, calls } = makeNav(api, {
      entries, start: 100, hasMore: true,
      loadOlder: (current) => {
        if (current.windowStart === 100) { current.windowStart = 60; return true; }
        if (current.windowStart === 60) { current.windowStart = 20; return true; }
        if (current.windowStart === 20) { current.windowStart = 5; return true; }
        return false;
      }
    });
    assert.equal(await nav.jumpToTurnMark(mark(3, 5), 20), true);
    assert.equal(calls.loadOlder, 3, '跨三页补载');
    assert.equal(calls.flush, 3, '每页补载后刷新快照');
    assert.equal(nav.jumpAnchorId, 'entry-5-user');
  }
  {
    // 窗口起点越过目标 seq 即停，不多读一页。
    const entries = [mkEntry(5, 'user'), mkEntry(6, 'assistant')];
    const { nav, calls } = makeNav(api, {
      entries, start: 100, hasMore: true,
      loadOlder: (current) => {
        if (current.windowStart === 100) { current.windowStart = 80; return true; }
        if (current.windowStart === 80) { current.windowStart = 4; return true; }
        return false;
      }
    });
    assert.equal(await nav.jumpToTurnMark(mark(3, 5), 20), true);
    assert.equal(calls.loadOlder, 2);
    assert.equal(calls.flush, 2);
    assert.equal(nav.jumpAnchorId, 'entry-5-user');
  }

  // ── 无进展停止：窗口起点不下降、回退为 -1 或反向增长时立即停止 ──
  {
    let secondCall = 0;
    const { nav, calls } = makeNav(api, {
      entries: [mkEntry(10, 'user')], start: 50, hasMore: true,
      loadOlder: (current) => {
        secondCall++;
        if (secondCall === 1) { return true; }
        current.windowStart = 40;
        return false;
      }
    });
    assert.equal(await nav.jumpToTurnMark(mark(2, 10), 20), false);
    assert.equal(calls.loadOlder, 1, '起点无进展必须立即停止，不得重复翻页');
    assert.equal(calls.flush, 0, '无进展不得刷新快照');
    assert.equal(calls.closeSheet, 0);
  }
  {
    const reversed = makeNav(api, {
      entries: [mkEntry(10, 'user')], start: 50, hasMore: true,
      loadOlder: current => { current.windowStart = 70; return true; }
    });
    assert.equal(await reversed.nav.jumpToTurnMark(mark(2, 10), 20), false);
    assert.equal(reversed.calls.loadOlder, 1);
    assert.equal(reversed.calls.flush, 0);
    const lost = makeNav(api, {
      entries: [mkEntry(10, 'user')], start: 50, hasMore: true,
      loadOlder: current => { current.windowStart = -1; return true; }
    });
    assert.equal(await lost.nav.jumpToTurnMark(mark(2, 10), 20), false);
    assert.equal(lost.calls.loadOlder, 1);
    assert.equal(lost.calls.flush, 0);
  }

  // ── 落地帧与定时器：epoch/会话/动作已变时不得滚动或清除新提示 ──
  {
    const { nav, calls } = makeNav(api, {
      entries: [mkEntry(10, 'user')], start: 10, hasMore: false
    });
    assert.equal(await nav.jumpToTurnMark(mark(2, 10), 20), true);
    const frame = calls.frames[0];
    const timer = api.timers[0];
    const cleared = calls.clearLocated;
    nav.locateEpoch++;
    frame.run();
    timer.fn();
    assert.equal(calls.scroll.length, 0, 'epoch 变化后旧落地帧不得滚动');
    assert.equal(calls.clearLocated, cleared, 'epoch 变化后旧定时器不得清除');
  }
}

await verify(baseShell);

if (process.argv.includes('--self-test')) {
  const mutations = [
    ['区间上界放宽', 'if (nextSeq >= 0 && seq >= nextSeq) {\n        break;\n      }',
      'if (nextSeq >= 0 && seq > nextSeq) {\n        break;\n      }'],
    ['局部回放丢失精确 seq 约束', 'if (mark.turn === 0 && seq !== mark.seq) { continue; }',
      'if (false) { continue; }'],
    ['局部回放误触发翻页', 'while (mark.turn !== 0 && start > mark.seq) {',
      'while (start > mark.seq) {'],
    ['本地 fallback 伪造轮号', 'turn: 0, seq: seq, prompt: row.body.substring(0, 240),',
      'turn: 1, seq: seq, prompt: row.body.substring(0, 240),'],
    ['本地 fallback 未过滤转发内部', 'if (row.role !== \'user\' || row.item.relayKind || row.item.internal) { continue; }',
      'if (row.role !== \'user\') { continue; }'],
    ['本地 fallback 丢失倒退序号保护',
      'if (seq < 0 || (local.length > 0 && seq <= local[local.length - 1].seq)) { continue; }',
      'if (seq < 0) { continue; }'],
    ['空历史不再失效', 'if ((mark.turn !== 0 && start < 0) || !this.turnNavigationCurrent(ticket, key, generation) ||',
      'if ((false) || !this.turnNavigationCurrent(ticket, key, generation) ||'],
    ['旧回包跳过 await 后校验',
      'const marks: MobileTurnMark[] = await this.hub.readTurnOutline();\n    if (!this.turnNavigationCurrent(ticket, key, generation)) { return []; }',
      'const marks: MobileTurnMark[] = await this.hub.readTurnOutline();'],
    ['重开同会话不校验票据',
      'return ticket === this.turnNavigationTicket && this.sheet === \'turnOutline\' &&',
      'return ticket >= 0 && this.sheet === \'turnOutline\' &&'],
    ['失败不跳改为继续落地',
      '        this.olderRequestKey.length > 0 || !await hub.loadOlderHistory()) {\n        return false;\n      }',
      '        this.olderRequestKey.length > 0 || !await hub.loadOlderHistory()) {\n        break;\n      }'],
    ['跨页只读一页', 'while (mark.turn !== 0 && start > mark.seq) {',
      'if (mark.turn !== 0 && start > mark.seq) {'],
    ['无进展不停止', 'if (start < 0 || start >= previous) { return false; }',
      'if (start < 0 || start > previous) { return false; }'],
    ['翻页后不校验当前会话或动作',
      'if (!this.turnNavigationCurrent(ticket, key, generation) || initialMotion !== this.historyMotion) {',
      'if (initialMotion !== this.historyMotion) {'],
    ['跳转前不校验参数上界', '!Number.isSafeInteger(mark.seq) || mark.seq < 0 || !Number.isSafeInteger(nextSeq) ||\n      (nextSeq !== -1 && nextSeq <= mark.seq)) {',
      'false) {'],
    ['落地面板丢失跳转入口',
      'load: (): Promise<MobileTurnMark[]> => this.loadTurnNavigation(),',
      'load: (): Promise<MobileTurnMark[]> => this.hub.readTurnOutline(),']
  ];
  for (const [name, from, to] of mutations) {
    assert.equal(baseShell.split(from).length - 1, 1, '变异锚点必须唯一：' + name);
    const mutated = baseShell.replace(from, to);
    assert.notEqual(mutated, baseShell, '变异未生效：' + name);
    await assert.rejects(verify(mutated), undefined, '未检出变异：' + name);
  }
  console.log('OK：self-test 通过（变异全部检出）');
}
console.log('PASS 轮次导航 VM：seq 区间匹配、局部回放、本地 fallback、空历史失效、旧回包/关闭重开同会话、失败不跳、跨页与无进展停止');