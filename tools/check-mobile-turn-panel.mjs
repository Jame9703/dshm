#!/usr/bin/env node
/**
 * 离线回放手机轮次导航面板：只读取源码与文案资源，不连接主机、不读取会话历史或设备。
 * 覆盖按需读取、原始顺序 nextSeq、最新在前、数字/文本筛选、懒加载、跳转防重复与重试。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const panelPath = 'phone/src/main/ets/mobile/MobileTurnOutline.ets';
const resourcePath = 'phone/src/main/resources/base/element/mobile_turn_outline.json';
const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const panel = read(panelPath);
const resources = JSON.parse(read(resourcePath));
const flush = () => new Promise(resolve => setImmediate(resolve));
const plain = value => JSON.parse(JSON.stringify(value));
function same(actual, expected, message) {
  assert.deepEqual(plain(actual), expected, message);
}

function extract(source) {
  const start = source.indexOf('const TURN_PAGE_SIZE');
  const viewStart = source.indexOf('  @Builder');
  assert.ok(start >= 0 && viewStart > start, '无法定位面板逻辑区');
  let body = source.slice(start, viewStart);
  assert.ok(body.includes('@Component\nexport struct MobileTurnOutline {'), '缺少组件声明');
  body = body.replace('@Component\nexport struct MobileTurnOutline {', 'class MobileTurnOutline {');
  body = body.replaceAll('@State private ', '');
  return body + '\n}\n';
}

function buildApi(source) {
  const logs = [];
  const sandbox = {
    $r(key, ...args) { return { id: key, args }; },
    getContext() { return {}; },
    localizedOr(_ctx, id, fallback) {
      if (id && typeof id === 'object' && typeof id.id === 'string') return id.id;
      return typeof id === 'string' ? id : fallback;
    },
    immersiveMaterialSupported() { return true; },
    accentTint() { return '#accent'; },
    console: {
      log(...args) { logs.push(args); },
      warn(...args) { logs.push(args); },
      error(...args) { logs.push(args); }
    }
  };
  const compiled = stripTypeScriptTypes(read('phone/src/main/ets/mobile/MobileSecretDisplay.ets').replaceAll('export ', '') + '\n' + extract(source), { mode: 'strip' });
  const api = runInNewContext(compiled + '\n;({ MobileTurnOutline, cleanTurnPreview, normalizeTurnMarks, filterTurnMarks, '
    + 'displayTurnMarks, nextTurnSeq, turnMarkMatches })', sandbox);
  return { api, logs };
}

function defer() {
  let resolve = () => {};
  let reject = () => {};
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function makeUi(api, load, jump) {
  const ui = new api.MobileTurnOutline();
  if (load) ui.load = load;
  if (jump) ui.jump = jump;
  return ui;
}

async function verify(source, strings) {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  assert.match(code, /import type \{ MobileTurnMark \} from 'appstate';/);
  assert.match(code, /load: \(\) => Promise<MobileTurnMark\[\]>/);
  assert.match(code, /jump: \(turn: MobileTurnMark, nextSeq: number\) => Promise<boolean>/);
  assert.doesNotMatch(code, /\b(?:any|unknown)\b/, 'ArkTS 严格子集禁止 any/unknown');
  assert.doesNotMatch(code, /\bas\s+[A-Za-z_{[]/, 'ArkTS 严格子集禁止类型断言');
  assert.doesNotMatch(code, /\b(?:console|hilog)\s*\./, '面板不得输出日志');
  assert.doesNotMatch(code, /requestPermissions|abilityAccessCtrl|AppStorage|PersistentStorage|preferences/,
    '面板不得引入新权限或持久化');
  assert.doesNotMatch(code, /'[^'\n]*[\u4e00-\u9fff][^'\n]*'/, '界面文案必须放入资源文件');
  assert.doesNotMatch(code, /\$r\('app\.string\.mobile_turn_outline_title'/,
    '面板不重复浮窗大标题');
  assert.match(code, /\.maxLines\(2\)/, '问题节选必须为两行');
  assert.match(code, /\.maxLines\(1\)/, '回答节选必须为单行');
  assert.match(code, /\.systemMaterial\(actionButtonMaterial\(accentTint\(\)\)\)/, '底部按钮需系统光感材质');
  assert.match(code, /immersiveMaterialSupported\(\) \? Color\.Transparent : Light\.ACCENT/, '底部按钮需明暗适配');
  assert.match(code, /\.stateStyles\(\{ pressed: \{ \.backgroundColor\(Light\.PRESS_BG\) \} \}\)/,
    '轮次行需保留按压缩放/按压底色');
  assert.match(code, /\.onReachEnd\(\(\): void => \{ this\.loadMore\(\); \}\)/, '列表需滚动懒加载');
  assert.match(code, /Text\(this\.promptText\(mark\)\)/);
  assert.match(code, /Text\(this\.responseText\(mark\)\)/);

  assert.ok(Array.isArray(strings.string) && strings.string.length > 0, '文案资源为空');
  const keys = new Set();
  const values = new Map();
  for (const row of strings.string) {
    assert.equal(typeof row.name, 'string');
    assert.equal(typeof row.value, 'string');
    assert.ok(row.name.startsWith('mobile_turn_outline_'), '文案前缀不一致：' + row.name);
    assert.ok(row.value.length > 0, '文案为空：' + row.name);
    assert.equal(keys.has(row.name), false, '文案重名：' + row.name);
    keys.add(row.name);
    values.set(row.name, row.value);
  }
  const referenced = new Set();
  for (const match of source.matchAll(/\$r\('app\.string\.([a-z0-9_]+)'/g)) {
    assert.ok(keys.has(match[1]), '缺少文案资源：' + match[1]);
    referenced.add(match[1]);
  }
  for (const key of keys) {
    if (key === 'mobile_turn_outline_title' || key === 'mobile_turn_outline_subtitle') continue;
    assert.ok(referenced.has(key), '文案资源未被面板使用：' + key);
  }
  assert.ok(keys.has('mobile_turn_outline_title') && keys.has('mobile_turn_outline_local_scope'));
  assert.ok(values.get('mobile_turn_outline_turn').includes('%d'));
  assert.ok(values.get('mobile_turn_outline_row_aria').includes('%s'));

  const { api, logs } = buildApi(source);
  const marks = [
    { turn: 0, seq: 5, prompt: '本地问题', response: '' },
    { turn: 1, seq: 10, prompt: 'apple pie', response: 'Alpha' },
    { turn: 2, seq: 20, prompt: 'banana', response: 'Beta' },
    { turn: 3, seq: 30, prompt: 'cherry', response: 'Gamma' }
  ];

  // Numeric queries select the turn even when other previews also contain digits.
  const withDigits = marks.map(row => ({ ...row, prompt: 'QAN41' + row.turn, response: '1. Example' }));
  same(api.filterTurnMarks(withDigits, '1').map(row => row.turn), [1]);
  same(api.filterTurnMarks(withDigits, 'QAN41').map(row => row.turn), [0, 1, 2, 3]);
  const longList = Array.from({length: 5001}, (_, i) => ({turn:i+1,seq:i*2,prompt:'',response:''}));
  assert.equal(api.normalizeTurnMarks(longList).length, 5001, '不得截掉最新轮次');
  // 纯函数：校验、顺序、筛选与原始顺序下一条。
  const hidden = api.normalizeTurnMarks([{turn:1,seq:2,prompt:'https://guest:DEMO@example.invalid',response:'demo'}]);
  assert.equal(hidden[0].prompt, 'https://guest:****@example.invalid');
  const normalized = api.normalizeTurnMarks([
    { turn: 1, seq: 10, prompt: ' A\n B ', response: ' R   Text ' },
    { turn: -1, seq: 2, prompt: 'x', response: 'y' },
    { turn: 2.5, seq: 3, prompt: 'x', response: 'y' },
    { turn: 2, seq: -1, prompt: 'x', response: 'y' },
    { turn: 0, seq: 5, prompt: ' 本地 ', response: '' }
  ]);
  assert.equal(normalized.length, 2);
  same(normalized[0], { turn: 1, seq: 10, prompt: 'A B', response: 'R Text' });
  same(normalized[1], { turn: 0, seq: 5, prompt: '本地', response: '' });
  const longPreview = api.cleanTurnPreview('a'.repeat(400));
  assert.ok(longPreview.length <= 241 && longPreview.endsWith('…'), '长节选必须有界');
  assert.match(api.cleanTurnPreview('a'.repeat(239) + '😀'), /…$/, '裁剪不得拆开代理对');
  same(api.displayTurnMarks(marks).map(row => row.turn), [3, 2, 1, 0], '最新轮次必须在上');
  same(api.filterTurnMarks(marks, '').map(row => row.turn), [0, 1, 2, 3]);
  same(api.filterTurnMarks(marks, '   ').length, 4);
  same(api.filterTurnMarks(marks, '2').map(row => row.turn), [2], '按轮次数字筛选');
  same(api.filterTurnMarks(marks, '第3轮').map(row => row.turn), [3]);
  same(api.filterTurnMarks(marks, '0').map(row => row.turn), [0], '第0轮按本地无轮号筛选');
  same(api.filterTurnMarks(marks, 'APPLE').map(row => row.turn), [1], '文本筛选忽略大小写');
  same(api.filterTurnMarks(marks, 'gamma').map(row => row.turn), [3]);
  same(api.filterTurnMarks(marks, '本地').map(row => row.turn), [0]);
  same(api.filterTurnMarks(marks, 'missing').length, 0);
  assert.equal(api.nextTurnSeq(marks, marks[0]), 10);
  assert.equal(api.nextTurnSeq(marks, marks[1]), 20, 'nextSeq 取原始顺序下一条');
  assert.equal(api.nextTurnSeq(marks, marks[3]), -1, '最后一轮使用 -1');
  assert.equal(api.nextTurnSeq(marks, { turn: 9, seq: 99, prompt: '', response: '' }), -1);

  // 进入组件才读取；加载中重复刷新不重复读取；失败可重试；空态清晰。
  let loadCalls = 0;
  const first = makeUi(api, () => { loadCalls++; return Promise.resolve([]); });
  assert.equal(loadCalls, 0, '进入轮次导航前不得读取大纲');
  assert.equal(first.phase, 'idle');
  first.aboutToAppear();
  assert.equal(loadCalls, 1);
  assert.equal(first.phase, 'loading');
  assert.equal(first.bottomLabel().id, 'app.string.mobile_turn_outline_refreshing');
  await flush();
  assert.equal(first.phase, 'empty');
  assert.equal(first.bottomLabel().id, 'app.string.mobile_turn_outline_refresh');

  const failedLoad = defer();
  const second = makeUi(api, () => failedLoad.promise);
  second.aboutToAppear();
  second.reload();
  assert.equal(second.phase, 'loading', '加载中刷新应被忽略');
  failedLoad.reject(new Error('private-test'));
  await flush();
  assert.equal(second.phase, 'failed');
  assert.equal(second.marks.length, 0);
  assert.equal(second.bottomLabel().id, 'app.string.mobile_turn_outline_retry');
  const retryLoad = defer();
  let secondCalls = 1;
  second.load = () => { secondCalls++; return retryLoad.promise; };
  second.reload();
  assert.equal(secondCalls, 2);
  assert.equal(second.phase, 'loading');
  retryLoad.resolve(marks);
  await flush();
  assert.equal(second.phase, 'ready');
  assert.equal(second.marks.length, 4);

  const badShape = makeUi(api, () => Promise.resolve(null));
  badShape.aboutToAppear();
  await flush();
  assert.equal(badShape.phase, 'failed', '畸形返回必须进入失败态');

  // 关闭或重新进入后，迟到的旧读取不得覆盖新状态。
  const slow = defer();
  const fast = defer();
  const stale = makeUi(api, () => slow.promise);
  stale.aboutToAppear();
  stale.aboutToDisappear();
  assert.equal(stale.phase, 'idle');
  stale.load = () => fast.promise;
  stale.aboutToAppear();
  fast.resolve([marks[1]]);
  await flush();
  assert.equal(stale.phase, 'ready');
  assert.equal(stale.marks.length, 1);
  slow.resolve(marks);
  await flush();
  assert.equal(stale.marks.length, 1, '迟到的旧读取不得覆盖新列表');

  // 列表懒加载、筛选重置分页、清空筛选与空匹配。
  const many = [];
  for (let i = 1; i <= 45; i++) {
    many.push({ turn: i, seq: i * 10, prompt: 'question ' + i, response: i % 2 === 0 ? 'answer even' : 'answer odd' });
  }
  const list = makeUi(api, () => Promise.resolve(many));
  list.aboutToAppear();
  await flush();
  assert.equal(list.phase, 'ready');
  assert.equal(list.visibleMarks().length, 20, '首屏只渲染首批轮次');
  assert.equal(list.visibleMarks()[0].turn, 45, '最新一轮在最上');
  assert.equal(list.visibleMarks()[19].turn, 26);
  assert.equal(list.hasMore(), true);
  list.loadMore();
  assert.equal(list.visibleMarks().length, 40);
  list.loadMore();
  assert.equal(list.visibleMarks().length, 45);
  assert.equal(list.hasMore(), false);
  list.loadMore();
  assert.equal(list.visibleMarks().length, 45);
  list.changeQuery('question 1');
  assert.equal(list.visibleCount, 20);
  same(list.visibleMarks().map(row => row.turn), [19, 18, 17, 16, 15, 14, 13, 12, 11, 10, 1]);
  list.changeQuery('');
  assert.equal(list.visibleMarks().length, 20, '更改筛选后分页重置');
  assert.equal(list.hasMore(), true);
  list.changeQuery('42');
  same(list.visibleMarks().map(row => row.turn), [42], '数字筛选精确匹配轮次');
  list.changeQuery('第7轮');
  same(list.visibleMarks().map(row => row.turn), [7]);
  list.changeQuery('no-such-term');
  assert.equal(list.filteredMarks().length, 0);
  list.clearQuery();
  assert.equal(list.query, '');
  assert.equal(list.visibleMarks().length, 20);

  // 跳转：筛选后仍传原始顺序下一条；跳转期间防重复；失败可重试；最后一轮传 -1。
  const jumps = [];
  let jumpPending = defer();
  const nav = makeUi(api, () => Promise.resolve(marks),
    (mark, nextSeq) => { jumps.push([mark, nextSeq]); return jumpPending.promise; });
  nav.aboutToAppear();
  await flush();
  same(nav.visibleMarks().map(row => row.turn), [3, 2, 1, 0]);
  assert.equal(nav.markLabel(nav.visibleMarks()[3]).id, 'app.string.mobile_turn_outline_local');
  assert.equal(nav.markLabel(nav.visibleMarks()[2]).id, 'app.string.mobile_turn_outline_turn');
  same(nav.markLabel(nav.visibleMarks()[2]).args, [1]);
  const aria = nav.rowAria(nav.visibleMarks()[3]);
  assert.equal(aria.id, 'app.string.mobile_turn_outline_row_aria');
  assert.equal(aria.args[0], 'app.string.mobile_turn_outline_local');
  assert.equal(aria.args[2], 'app.string.mobile_turn_outline_response_empty');
  assert.equal(nav.hasLocal(), true);
  nav.changeQuery('apple');
  same(nav.visibleMarks().map(row => row.turn), [1]);
  nav.choose(nav.visibleMarks()[0]);
  assert.equal(jumps.length, 1);
  assert.equal(jumps[0][1], 20, '筛选态下 nextSeq 仍取原顺序下一条');
  assert.equal(nav.jumpingKey, '1:10');
  assert.equal(nav.pendingNextSeq, 20);
  nav.reload();
  assert.equal(nav.jumpingKey, '1:10', '跳转中不得重载并重置进行中操作');
  nav.choose(nav.visibleMarks()[0]);
  nav.retryJump();
  assert.equal(jumps.length, 1, '跳转期间必须防重复');
  jumpPending.resolve(false);
  await flush();
  assert.equal(nav.jumpingKey, '');
  assert.equal(nav.jumpFailedKey, '1:10');
  assert.equal(nav.pendingJump.turn, 1);
  assert.equal(nav.pendingJump.seq, 10);
  const retryJump = defer();
  let retryCalls = 0;
  nav.jump = (mark, nextSeq) => { retryCalls++; jumps.push([mark, nextSeq]); return retryJump.promise; };
  nav.retryJump();
  assert.equal(retryCalls, 1);
  assert.equal(jumps[jumps.length - 1][1], 20, '重试保持原 nextSeq');
  retryJump.resolve(true);
  await flush();
  assert.equal(nav.jumpingKey, '');
  assert.equal(nav.jumpFailedKey, '');
  assert.equal(nav.pendingJump, undefined);

  nav.clearQuery();
  same(nav.visibleMarks().map(row => row.turn), [3, 2, 1, 0]);
  const lastJump = defer();
  let lastArgs = [];
  nav.jump = (mark, nextSeq) => { lastArgs = [mark, nextSeq]; return lastJump.promise; };
  nav.choose(nav.visibleMarks()[0]);
  assert.equal(lastArgs[1], -1, '最后一轮必须传 nextSeq=-1');
  lastJump.resolve(true);
  await flush();
  assert.equal(nav.jumpFailedKey, '');

  nav.changeQuery('banana');
  nav.jump = () => Promise.reject(new Error('private-test'));
  nav.choose(nav.visibleMarks()[0]);
  await flush();
  await flush();
  assert.equal(nav.jumpingKey, '');
  assert.equal(nav.jumpFailedKey, '2:20', 'jump 异常按失败处理');
  nav.changeQuery('cherry');
  assert.equal(nav.jumpFailedKey, '', '更改筛选清除旧失败提示');
  const leaveJump = defer();
  nav.jump = () => leaveJump.promise;
  nav.choose(nav.visibleMarks()[0]);
  assert.equal(nav.jumpingKey, '3:30');
  nav.aboutToDisappear();
  assert.equal(nav.jumpingKey, '');
  leaveJump.resolve(false);
  await flush();
  assert.equal(nav.jumpingKey, '');
  assert.equal(nav.jumpFailedKey, '', '关闭后迟到的跳转结果不得复活状态');
  assert.equal(nav.phase, 'idle');
  assert.equal(logs.length, 0, '运行过程中不得输出日志');
}

await verify(panel, resources);

if (process.argv.includes('--self-test')) {
  const mutations = [
    ['不按需读取', s => s.replace('  aboutToAppear(): void {\n    this.active = true;\n    this.reload();\n  }',
      '  aboutToAppear(): void {\n    this.active = true;\n  }')],
    ['展示顺序改为最旧在前', s => s.replace(
      'for (let i: number = filtered.length - 1; i >= 0; i--) {',
      'for (let i: number = 0; i < filtered.length; i++) {')],
    ['nextSeq 未取原顺序下一条', s => s.replace('return original[i + 1].seq;', 'return -1;')],
    ['跳转未防重复', s => s.replaceAll(
      "if (!this.active || this.phase !== 'ready' || this.jumpingKey !== '') {",
      "if (!this.active || this.phase !== 'ready') {")],
    ['迟到读取覆盖新列表', s => s.replace('if (!this.active || token !== this.loadToken) {', 'if (!this.active) {')],
    ['丢失轮次数字筛选', s => s.replace('if (number >= 0) {', 'if (false) {')],
    ['丢失第0轮本地标记', s => s.replace('if (mark.turn === 0) {\n      return $r(\'app.string.mobile_turn_outline_local\');',
      'if (false) {\n      return $r(\'app.string.mobile_turn_outline_local\');')],
    ['问题节选改为单行', s => s.replace('.maxLines(2)', '.maxLines(1)')],
    ['底部按钮失去系统光感', s => s.replace('.systemMaterial(actionButtonMaterial(accentTint()))', '')],
    ['筛选未重置分页', s => s.replace(
      '    this.query = text;\n    this.visibleCount = TURN_PAGE_SIZE;',
      '    this.query = text;')],
    ['关闭后迟到跳转复活状态', s => s.replace(
      'if (!this.active || token !== this.jumpToken) {',
      'if (false) {')]
  ];
  for (const [name, mutate] of mutations) {
    const mutated = mutate(panel);
    assert.notEqual(mutated, panel, '变异未生效：' + name);
    await assert.rejects(verify(mutated, resources), '未检出变异：' + name);
  }
  const broken = JSON.parse(JSON.stringify(resources));
  broken.string = broken.string.filter(row => row.name !== 'mobile_turn_outline_retry');
  await assert.rejects(verify(panel, broken), '未检出资源缺失');
  console.log('OK：self-test 通过（变异全部检出）');
}
console.log('PASS 轮次导航：按需读取、最新在前、数字/文本筛选、原始顺序 nextSeq、懒加载、防重复与重试');