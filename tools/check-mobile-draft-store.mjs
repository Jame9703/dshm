#!/usr/bin/env node
/** 手机会话草稿私有缓存门禁：ArkTS 子集、格式校验、原子替换、并发乱序与隔离自测（纯内存桩）。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { Script } from 'node:vm';

const SOURCE_PATH = 'phone/src/main/ets/mobile/MobileDraftStore.ets';
const CACHE_NAME = 'dshm-mobile-drafts-v1.cache';
const HEADER = 'DSHM-MOBILE-DRAFTS\t1';
const EXPIRE = 7 * 24 * 60 * 60 * 1000;
const source = readFileSync(new URL('../' + SOURCE_PATH, import.meta.url), 'utf8');

function staticProblems(code) {
  const problems = [];
  if (!/export interface SavedMobileDraft \{[\s\S]*?host: string;[\s\S]*?session: string;[\s\S]*?text: string;[\s\S]*?caret: number;[\s\S]*?needsAttachments: boolean;[\s\S]*?\}/.test(code)) {
    problems.push('缺少约定 SavedMobileDraft 字段');
  }
  if (!/export class MobileDraftStore \{/.test(code)) problems.push('缺少 MobileDraftStore');
  for (const sig of [
    'constructor() {}',
    'async open(cacheDir: string): Promise<void>',
    'read(host: string, session: string): SavedMobileDraft | undefined',
    'put(row: SavedMobileDraft): void',
    'async flush(): Promise<void>',
  ]) {
    if (!code.includes(sig)) problems.push('缺少约定签名：' + sig);
  }
  const noComments = code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  if (/\b(?:any|unknown)\b/.test(noComments)) problems.push('ArkTS 禁止 any/unknown');
  const body = noComments.replace(/^import .*$/gm, '');
  if (/\bas\s+[A-Za-z_$<>{}[\]().]/.test(body)) problems.push('ArkTS 禁止 as 断言');
  if (/\[\s*['"`]/.test(noComments)) problems.push('ArkTS 禁止动态属性访问');
  for (const bad of ['hilog', 'console.', 'fetch(', 'http://', 'https://', 'requestPermissions', 'preferences', 'pasteboard', 'XMLHttpRequest', 'WebSocket']) {
    if (noComments.includes(bad)) problems.push('禁止日志/网络/权限/额外存储：' + bad);
  }
  const imports = [...code.matchAll(/^import .*$/gm)].map((m) => m[0]);
  if (JSON.stringify(imports) !== JSON.stringify([
    "import { fileIo as fs } from '@kit.CoreFileKit';",
    "import { util } from '@kit.ArkTS';",
  ])) problems.push('导入面偏离白名单');
  for (const forbidden of ['requestId', 'attachments:', 'uri:', 'token:', 'permission', 'preset', 'dictation', 'goal', 'agentPreset', 'plan:']) {
    if (noComments.includes(forbidden)) problems.push('疑似持久化禁止字段：' + forbidden);
  }
  return problems;
}

assert.deepEqual(staticProblems(source), [], '静态约束失败：' + staticProblems(source).join('；'));

const realSetImmediate = setImmediate;
const tick = () => new Promise((resolve) => realSetImmediate(resolve));
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};
async function until(pred, message = '等待条件超时') {
  for (let i = 0; i < 400; i++) {
    if (pred()) return;
    await tick();
  }
  throw new Error(message);
}

const clock = { now: 1767000000000 };
const timers = new Map();
let timerSeq = 0;
function fakeSetTimeout(cb, ms) {
  const id = ++timerSeq;
  timers.set(id, { at: clock.now + Math.max(0, Number(ms) || 0), cb });
  return id;
}
function fakeClearTimeout(id) { timers.delete(id); }
async function drain() { await tick(); await tick(); }
async function advance(ms) {
  const target = clock.now + ms;
  for (let guard = 0; guard < 2000; guard++) {
    let bestId = -1;
    let best = null;
    timers.forEach((timer, id) => {
      if (timer.at <= target && (best === null || timer.at < best.at || (timer.at === best.at && id < bestId))) {
        best = timer; bestId = id;
      }
    });
    if (best === null) break;
    clock.now = Math.max(clock.now, best.at);
    timers.delete(bestId);
    best.cb();
    await drain();
  }
  clock.now = target;
  await drain();
}
class FakeDate extends Date {
  constructor(value) { super(value === undefined ? clock.now : value); }
  static now() { return clock.now; }
}

class FakeFs {
  constructor() {
    this.files = new Map();
    this.handles = new Map();
    this.nextFd = 20;
    this.ops = [];
    this.touchedPaths = new Set();
    this.renames = [];
    this.before = null;
    this.fail = new Set();
    this.maxRead = 0;
    this.OpenMode = { READ_ONLY: 0, WRITE_ONLY: 1, READ_WRITE: 2, CREATE: 64, TRUNC: 512 };
  }
  setFile(path, text) { this.files.set(path, new TextEncoder().encode(text)); }
  bytes(path) { return this.files.get(path); }
  text(path) { const b = this.files.get(path); return b === undefined ? undefined : new TextDecoder().decode(b); }
  notePath(path) { if (typeof path === 'string' && path.startsWith('/')) this.touchedPaths.add(path); }
  async step(name, detail) {
    this.ops.push(name + ':' + detail);
    if (this.before !== null) await this.before(name, detail);
    if (this.fail.has(name)) throw new Error('synthetic-' + name);
  }
  async open(path, mode = 0) {
    this.notePath(path);
    await this.step('open', path);
    const access = mode & 3;
    if (access === 0 && !this.files.has(path)) throw new Error('missing');
    if (!this.files.has(path) && (mode & this.OpenMode.CREATE) !== 0) this.files.set(path, new Uint8Array());
    if (this.files.has(path) && (mode & this.OpenMode.TRUNC) !== 0) this.files.set(path, new Uint8Array());
    const fd = this.nextFd++;
    this.handles.set(fd, { path, mode, open: true, pos: 0 });
    return { fd };
  }
  async stat(fd) {
    await this.step('stat', String(fd));
    const handle = this.handles.get(fd);
    if (!handle || !handle.open) throw new Error('bad-fd');
    const bytes = this.files.get(handle.path) || new Uint8Array();
    return { size: bytes.byteLength, isFile: () => true };
  }
  async read(fd, buffer) {
    await this.step('read', String(fd));
    const handle = this.handles.get(fd);
    if (!handle || !handle.open) throw new Error('bad-fd');
    const bytes = this.files.get(handle.path);
    if (!bytes) throw new Error('missing');
    const target = new Uint8Array(buffer);
    const start = handle.pos || 0;
    const cap = this.maxRead > 0 ? Math.min(target.byteLength, this.maxRead) : target.byteLength;
    const count = Math.max(0, Math.min(cap, bytes.byteLength - start));
    target.set(bytes.subarray(start, start + count));
    handle.pos = start + count;
    return count;
  }
  async write(fd, buffer) {
    await this.step('write', String(fd));
    const handle = this.handles.get(fd);
    if (!handle || !handle.open) throw new Error('bad-fd');
    const incoming = new Uint8Array(buffer);
    const copy = new Uint8Array(incoming.byteLength);
    copy.set(incoming);
    this.files.set(handle.path, copy);
    return copy.byteLength;
  }
  async fsync(fd) {
    await this.step('fsync', String(fd));
    const handle = this.handles.get(fd);
    if (!handle || !handle.open) throw new Error('bad-fd');
  }
  async close(arg) {
    const fd = typeof arg === 'number' ? arg : arg && arg.fd;
    await this.step('close', String(fd));
    const handle = this.handles.get(fd);
    if (!handle || !handle.open) throw new Error('bad-fd');
    handle.open = false;
  }
  async rename(oldPath, newPath) {
    this.notePath(oldPath);
    this.notePath(newPath);
    await this.step('rename', oldPath + '->' + newPath);
    if (!this.files.has(oldPath)) throw new Error('rename-missing');
    this.files.set(newPath, this.files.get(oldPath));
    this.files.delete(oldPath);
    this.renames.push([oldPath, newPath]);
  }
  async unlink(path) {
    this.notePath(path);
    await this.step('unlink', path);
    if (!this.files.has(path)) throw new Error('unlink-missing');
    this.files.delete(path);
  }
}

function makeApi(fs) {
  const env = {
    fs,
    util: {
      TextEncoder: class { encodeInto(input) { return new TextEncoder().encode(input); } },
      TextDecoder: {
        create() { return { decodeToString(bytes) { return new TextDecoder('utf-8').decode(bytes); } }; },
      },
    },
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
    Date: FakeDate,
  };
  let js = source.replace(/^import .*\n/gm, '').replace(/^export /gm, '');
  js = stripTypeScriptTypes(js);
  js += '\n;({ MobileDraftStore });';
  return new Script(js, { filename: SOURCE_PATH }).runInNewContext(env);
}

const fs = new FakeFs();
const api = makeApi(fs);
const row = (session, text, extra = {}) => ({
  host: '', session, text, caret: -1, needsAttachments: false, ...extra,
});
const plain = (value) => value === undefined ? undefined : ({
  host: value.host, session: value.session, text: value.text, caret: value.caret,
  needsAttachments: value.needsAttachments,
});
function tempPaths(path) {
  return [...fs.files.keys()].filter((p) => p.startsWith(path + '.tmp.'));
}
const resetFs = () => {
  fs.files.clear();
  fs.ops = [];
  fs.renames = [];
  fs.before = null;
  fs.fail.clear();
  fs.maxRead = 0;
  timers.clear();
};

const results = [];
async function test(name, fn) {
  fs.before = null;
  fs.fail.clear();
  timers.clear();
  await fn();
  results.push(name);
}

await test('回答进度与消息草稿分文件，重开互不覆盖', async () => {
  resetFs();
  const localFs = new FakeFs();
  const api = makeApi(localFs);
  const dir = '/sandbox/questions';
  const composer = new api.MobileDraftStore();
  const questions = api.MobileDraftStore.forQuestions();
  await Promise.all([composer.open(dir), questions.open(dir)]);
  composer.put(row('same', 'message'));
  questions.put(row('same', 'answer'));
  await Promise.all([composer.flush(), questions.flush()]);
  const reopened = api.MobileDraftStore.forQuestions();
  const restored = new api.MobileDraftStore();
  await Promise.all([reopened.open(dir), restored.open(dir)]);
  assert.equal(reopened.read('', 'same').text, 'answer');
  assert.equal(restored.read('', 'same').text, 'message');
  reopened.put(row('same', ''));
  await reopened.flush();
  for (const path of localFs.touchedPaths) {
    assert.match(path, /^\/sandbox\/questions\/dshm-(mobile-drafts|question-progress)-v1\.cache(\.tmp\.[a-z0-9-]+)?$/);
  }
  const clean = api.MobileDraftStore.forQuestions();
  await clean.open(dir);
  assert.equal(clean.read('', 'same'), undefined);
  assert.equal(restored.read('', 'same').text, 'message');
});

await test('基本持久化与字段白名单', async () => {
  resetFs();
  clock.now = 1767000000000;
  const dir = '/sandbox/cache-basic';
  const path = dir + '/' + CACHE_NAME;
  const tmp = path + '.tmp';
  const store = new api.MobileDraftStore();
  await store.open(dir);
  assert.equal(store.read('', 's1'), undefined);
  store.put(row('s1', '  hello 世界 🚀 ', {
    caret: 5, requestId: 'secret-request-id', attachments: ['/data/user/secret.png'],
    uri: 'content://secret', token: 'bearer-secret', preset: 'secret-preset', goal: 'secret-goal',
  }));
  const got = store.read('', 's1');
  assert.deepEqual(Object.keys(got).sort(), ['caret', 'host', 'needsAttachments', 'session', 'text']);
  assert.equal(got.text, '  hello 世界 🚀 ');
  assert.equal(got.caret, 5);
  assert.equal(got.needsAttachments, false);
  await advance(299);
  assert.equal(fs.renames.length, 0, '300ms 内不应写盘');
  await advance(1);
  const disk = fs.text(path);
  assert.ok(disk.startsWith(HEADER + '\n'));
  for (const secret of ['secret-request-id', 'secret.png', 'content://secret', 'bearer-secret', 'secret-preset', 'secret-goal']) {
    assert.ok(!disk.includes(secret), '不得持久化禁止字段：' + secret);
  }
  assert.equal(fs.bytes(path + '.tmp'), undefined, '成功后临时文件应消失');
  assert.deepEqual(tempPaths(path), [], '成功后不得残留唯一临时文件');
  const store2 = new api.MobileDraftStore();
  await store2.open(dir);
  assert.deepEqual(plain(store2.read('', 's1')), { host: '', session: 's1', text: '  hello 世界 🚀 ', caret: 5, needsAttachments: false });
  // 合并输入：300ms 内多次 put 只写一次且取最新
  fs.renames = [];
  store.put(row('s2', 'a', { caret: 1 }));
  await advance(100);
  store.put(row('s2', 'ab', { caret: 2 }));
  await advance(100);
  store.put(row('s2', 'abc', { caret: 3 }));
  await advance(299);
  assert.equal(fs.renames.length, 0);
  await advance(1);
  assert.equal(fs.renames.length, 1, '合并输入只落盘一次');
  const store3 = new api.MobileDraftStore();
  await store3.open(dir);
  assert.equal(store3.read('', 's2').text, 'abc');
  // 空白文本保留，空串且无需附件才删除
  store.put(row('ws', '   ', { caret: 2 }));
  await store.flush();
  const store4 = new api.MobileDraftStore();
  await store4.open(dir);
  assert.equal(store4.read('', 'ws').text, '   ');
  assert.equal(store4.read('', 'ws').caret, 2);
  store.put(row('ws', '', { needsAttachments: false, caret: -1 }));
  assert.equal(store.read('', 'ws'), undefined);
  fs.renames = [];
  await advance(0);
  assert.equal(fs.renames.length, 1, '清空应尽快持久化');
  const store5 = new api.MobileDraftStore();
  await store5.open(dir);
  assert.equal(store5.read('', 'ws'), undefined);
  store.put(row('need', '', { needsAttachments: true, caret: 0 }));
  await store.flush();
  store.put(row('multi','', { needsAttachments:true, attachmentCount:3 }));
  await store.flush();
  store.put(row('multi','', { needsAttachments:true, attachmentCount:2 }));
  await store.flush();
  const store6 = new api.MobileDraftStore();
  await store6.open(dir);
  assert.equal(store6.read('', 'multi').attachmentCount, 2);
  assert.deepEqual(plain(store6.read('', 'need')), { host: '', session: 'need', text: '', caret: 0, needsAttachments: true });
});

await test('加载前编辑覆盖同键与预打开删除', async () => {
  resetFs();
  clock.now = 1767000000000;
  const dir = '/sandbox/cache-preopen';
  const path = dir + '/' + CACHE_NAME;
  const seed = new api.MobileDraftStore();
  await seed.open(dir);
  seed.put(row('s-old', 'old-disk'));
  seed.put(row('s-del', 'delete-on-disk'));
  await seed.flush();
  assert.ok(fs.text(path).includes('old-disk'));

  const gate = deferred();
  fs.before = async (name) => { if (name === 'read') await gate.promise; };
  const store = new api.MobileDraftStore();
  const opening = store.open(dir);
  await until(() => fs.ops.some((op) => op.startsWith('read:')), '未进入异步加载');
  store.put(row('s-old', 'edited before load', { caret: 3 }));
  store.put(row('s-del', '', { caret: -1 }));
  store.put(row('s-new', 'brand new', { caret: 2, needsAttachments: true }));
  assert.equal(store.read('', 's-old').text, 'edited before load');
  assert.equal(store.read('', 's-del'), undefined);
  assert.equal(store.read('', 's-new').text, 'brand new');
  gate.resolve();
  await opening;
  fs.before = null;
  assert.equal(store.read('', 's-old').text, 'edited before load');
  assert.equal(store.read('', 's-old').caret, 3);
  assert.equal(store.read('', 's-del'), undefined);
  assert.equal(store.read('', 's-new').needsAttachments, true);
  await store.flush();
  const fresh = new api.MobileDraftStore();
  await fresh.open(dir);
  assert.equal(fresh.read('', 's-old').text, 'edited before load');
  assert.equal(fresh.read('', 's-del'), undefined);
  assert.equal(fresh.read('', 's-new').text, 'brand new');
  assert.ok(!fs.text(path).includes('old-disk'));
  assert.ok(!fs.text(path).includes('delete-on-disk'));
});

await test('写入乱序、迟到回写与失败降级', async () => {
  resetFs();
  clock.now = 1767000000000;
  const dir = '/sandbox/cache-race';
  const path = dir + '/' + CACHE_NAME;
  const tmp = path + '.tmp';
  const store = new api.MobileDraftStore();
  await store.open(dir);
  store.put(row('k', 'base'));
  await store.flush();
  const renameBase = fs.renames.length;

  const gate = deferred();
  let blockOnce = true;
  fs.before = async (name) => {
    if (name === 'fsync' && blockOnce) { blockOnce = false; await gate.promise; }
  };
  store.put(row('k', 'A'));
  const first = store.flush();
  await until(() => fs.ops.some((op) => op.startsWith('fsync:')) && fs.ops.filter((o) => o.startsWith('fsync:')).length === 2, '首写未卡在 fsync');
  const opensBefore = fs.ops.filter((o) => o.startsWith('open:')).length;
  store.put(row('k', 'B'));
  const second = store.flush();
  await drain();
  assert.equal(fs.ops.filter((o) => o.startsWith('open:')).length, opensBefore, '旧写未完成前不得并发第二写');
  assert.equal(fs.renames.length, renameBase, '旧写未完成前不应重命名');
  gate.resolve();
  await Promise.all([first, second]);
  fs.before = null;
  assert.equal(fs.renames.length, renameBase + 2, '旧快照与新快照顺序落盘');
  assert.equal(store.read('', 'k').text, 'B');
  assert.ok(fs.text(path).includes('\tB\n'));
  assert.ok(!fs.text(path).includes('\tA\n'));
  assert.deepEqual(tempPaths(path), []);

  // 新编辑期间旧写失败：不得脏回写，内存保留最新，显式 flush 可重试
  fs.fail.add('rename');
  store.put(row('k', 'C'));
  await store.flush();
  assert.equal(store.read('', 'k').text, 'C');
  assert.ok(fs.text(path).includes('\tB\n'), '失败写不得破坏旧缓存');
  assert.deepEqual(tempPaths(path), [], '失败后清理临时文件');
  fs.fail.delete('rename');
  await store.flush();
  assert.ok(fs.text(path).includes('\tC\n'));
  assert.deepEqual(tempPaths(path), []);
});

await test('过期 7 天与未来时间钳制', async () => {
  resetFs();
  clock.now = 1767000000000;
  const dir = '/sandbox/cache-expire';
  const path = dir + '/' + CACHE_NAME;
  const store = new api.MobileDraftStore();
  await store.open(dir);
  store.put(row('old', 'old-text'));
  await store.flush();
  clock.now += EXPIRE;
  assert.equal(store.read('', 'old').text, 'old-text', '恰好 7 天仍可用');
  clock.now += 1;
  assert.equal(store.read('', 'old'), undefined, '超过 7 天读不到');
  const after = new api.MobileDraftStore();
  await after.open(dir);
  assert.equal(after.read('', 'old'), undefined);
  store.put(row('fresh', 'fresh-text'));
  await store.flush();
  assert.ok(fs.text(path).includes('fresh-text'));
  assert.ok(!fs.text(path).includes('old-text'), '过期项不再写回');
  // 未来时间戳不得永久驻留：远超容差拒绝，小幅超前钳制后正常过期
  clock.now = 1767600000000;
  const futureStamp = clock.now + 100 * 24 * 60 * 60 * 1000;
  const nearStamp = clock.now + 1000;
  fs.setFile(path, HEADER + '\n' + '\tsf\t0\t0\t' + futureStamp + '\tfuture\n' +
    '\tsn\t0\t0\t' + nearStamp + '\tnear\n');
  const futureStore = new api.MobileDraftStore();
  await futureStore.open(dir);
  assert.equal(futureStore.read('', 'sf'), undefined, '远超容差的未来时间戳应拒绝');
  assert.equal(futureStore.read('', 'sn').text, 'near');
  clock.now += EXPIRE + 2000;
  const futureAfter = new api.MobileDraftStore();
  await futureAfter.open(dir);
  assert.equal(futureAfter.read('', 'sn'), undefined, '小幅超前时间戳应被钳制并正常过期');
});

await test('64 项与 2MiB 上限且不截断单份', async () => {
  resetFs();
  clock.now = 1767000000000;
  const dir = '/sandbox/cache-limit';
  const path = dir + '/' + CACHE_NAME;
  const store = new api.MobileDraftStore();
  await store.open(dir);
  for (let i = 0; i < 70; i++) {
    clock.now += 1;
    store.put(row('s' + i, 't' + i, { caret: i }));
  }
  await store.flush();
  const store2 = new api.MobileDraftStore();
  await store2.open(dir);
  assert.equal(store2.read('', 's0'), undefined);
  assert.equal(store2.read('', 's5'), undefined);
  assert.equal(store2.read('', 's6').text, 't6');
  assert.equal(store2.read('', 's69').text, 't69');
  const lines = fs.text(path).trimEnd().split('\n');
  assert.equal(lines.length, 65, '磁盘最多 64 条加格式头');

  const bigDir = '/sandbox/cache-big';
  const bigPath = bigDir + '/' + CACHE_NAME;
  const big = new api.MobileDraftStore();
  await big.open(bigDir);
  const textA = 'A'.repeat(1500000);
  const textB = 'B'.repeat(700000);
  const textC = 'C'.repeat(1000);
  clock.now += 10; big.put(row('small', textC, { caret: 1 }));
  clock.now += 10; big.put(row('big-b', textB, { caret: 1 }));
  clock.now += 10; big.put(row('big-a', textA, { caret: 1 }));
  assert.equal(big.read('', 'big-b'), undefined, '超内存预算的大草稿不得常驻内存');
  assert.equal(big.read('', 'small').text, textC);
  await big.flush();
  const bigBytes = fs.bytes(bigPath);
  assert.ok(bigBytes.byteLength <= 2 * 1024 * 1024, '总文件不得超过 2MiB');
  const bigStore = new api.MobileDraftStore();
  await bigStore.open(bigDir);
  assert.equal(bigStore.read('', 'big-a').text, textA, '放得下的单份必须完整保存');
  assert.equal(bigStore.read('', 'big-b'), undefined, '放不下的单份整条跳过，不截断');
  assert.equal(bigStore.read('', 'small').text, textC);
  const diskText = fs.text(bigPath);
  assert.ok(!diskText.includes('B'.repeat(200)), '跳过的记录不得留下截断前缀');
  // 单份超过 2MiB：内存不留超限大草稿，不落盘，不截断
  const huge = 'D'.repeat(2 * 1024 * 1024 + 100);
  clock.now += 10; big.put(row('huge', huge, { caret: 5 }));
  await big.flush();
  assert.equal(big.read('', 'huge'), undefined, '超过上限的大草稿不得保留在内存');
  assert.ok(fs.bytes(bigPath).byteLength <= 2 * 1024 * 1024);
  const bigStore2 = new api.MobileDraftStore();
  await bigStore2.open(bigDir);
  assert.equal(bigStore2.read('', 'huge'), undefined);
  assert.equal(bigStore2.read('', 'big-a').text, textA);
});

await test('短读、同值 put、超限清理与多实例共享', async () => {
  resetFs();
  clock.now = 1767000000000;
  const dir = '/sandbox/cache-short';
  const path = dir + '/' + CACHE_NAME;
  fs.setFile(path, HEADER + '\n' + '\ts1\t1\t0\t' + clock.now + '\tone\n' +
    '\ts2\t2\t0\t' + clock.now + '\ttwo\n');
  fs.maxRead = 7;
  const shortStore = new api.MobileDraftStore();
  await shortStore.open(dir);
  assert.equal(shortStore.read('', 's1').text, 'one', '短读循环不得丢前一条');
  assert.equal(shortStore.read('', 's2').text, 'two', '短读循环不得丢后一条');
  fs.maxRead = 0;
  const partialStore = new api.MobileDraftStore();
  fs.before = async (name) => {
    if (name === 'read') fs.setFile(path, HEADER + '\n' + '\ts1\t1\t0\t' + clock.now + '\tone\n');
  };
  await partialStore.open(dir);
  fs.before = null;
  assert.equal(partialStore.read('', 's1'), undefined, '半截文件不得接受部分数据');
  assert.equal(partialStore.read('', 's2'), undefined);

  resetFs();
  clock.now = 1767000000000;
  const sameDir = '/sandbox/cache-same';
  const samePath = sameDir + '/' + CACHE_NAME;
  const store = new api.MobileDraftStore();
  await store.open(sameDir);
  const t0 = clock.now;
  store.put(row('same', 'same-text', { caret: 999 }));
  await store.flush();
  const renames = fs.renames.length;
  clock.now += 1000;
  store.put(row('same', 'same-text', { caret: 999 }));
  store.put(row('same', 'same-text', { caret: 123 }));
  store.put(row('absent', '', { caret: -1 }));
  await advance(2000);
  assert.equal(fs.renames.length, renames, '同值 put 与删除不存在项不得重写');
  clock.now = t0 + EXPIRE + 1;
  assert.equal(store.read('', 'same'), undefined, '同值 put 不得刷新过期时间');
  store.put(row('caret', 'same-text', { caret: 2 }));
  await store.flush();
  const beforeCaret = fs.renames.length;
  store.put(row('caret', 'same-text', { caret: 1 }));
  await advance(300);
  assert.equal(fs.renames.length, beforeCaret + 1, '光标变化应重写');
  assert.ok(fs.text(samePath).includes('same-text'));

  const overDir = '/sandbox/cache-over';
  const overPath = overDir + '/' + CACHE_NAME;
  const over = new api.MobileDraftStore();
  await over.open(overDir);
  over.put(row('keep', 'small'));
  await over.flush();
  assert.ok(fs.text(overPath).includes('small'));
  over.put(row('keep', 'E'.repeat(2 * 1024 * 1024 + 1), { caret: 0 }));
  assert.equal(over.read('', 'keep'), undefined, '超限 put 不得保留草稿或旧值');
  await over.flush();
  assert.ok(!fs.text(overPath).includes('small'), '超限 put 应清除旧草稿');

  const sharedDir = '/sandbox/cache-shared';
  const sharedPath = sharedDir + '/' + CACHE_NAME;
  const a = new api.MobileDraftStore();
  const b = new api.MobileDraftStore();
  await a.open(sharedDir);
  await b.open(sharedDir);
  a.put(row('a', 'from-a'));
  b.put(row('b', 'from-b'));
  await Promise.all([a.flush(), b.flush()]);
  b.put(row('c', 'followup'));
  await b.flush();
  const shared = new api.MobileDraftStore();
  await shared.open(sharedDir);
  assert.equal(shared.read('', 'a').text, 'from-a', '共享 cacheDir 不得覆盖其他实例草稿');
  assert.equal(shared.read('', 'b').text, 'from-b');
  assert.deepEqual(tempPaths(sharedDir + '/' + CACHE_NAME), []);
  const tmpTouched = [...fs.touchedPaths].filter((p) => p.startsWith(sharedPath + '.tmp.'));
  assert.ok(tmpTouched.length >= 2, '每次写入必须使用独立临时文件');
  a.put(row('a', '', { caret: -1 }));
  await a.flush();
  b.put(row('b', 'from-b2'));
  await b.flush();
  const shared2 = new api.MobileDraftStore();
  await shared2.open(sharedDir);
  assert.equal(shared2.read('', 'a'), undefined);
  assert.equal(shared2.read('', 'b').text, 'from-b2');
});

await test('恶意内容往返与异常结构拒绝', async () => {
  resetFs();
  clock.now = 1767000000000;
  const dir = '/sandbox/cache-malicious';
  const path = dir + '/' + CACHE_NAME;
  const store = new api.MobileDraftStore();
  await store.open(dir);
  const tricky = 'a\nb\tc\rd\x00e%f%0A%25%uD800\uD800\uDC00</script>\u0001';
  const host = 'h%0A\t\n\x01';
  const session = 's\r\n\t%';
  store.put({ host, session, text: tricky, caret: 4, needsAttachments: true });
  await store.flush();
  const fresh = new api.MobileDraftStore();
  await fresh.open(dir);
  assert.deepEqual(plain(fresh.read(host, session)), { host, session, text: tricky, caret: 4, needsAttachments: true });
  assert.equal(fs.text(path).trimEnd().split('\n').length, 2, '转义后不得注入额外行');

  const now = clock.now;
  const valid = '\tgood\t2\t0\t' + now + '\thello';
  const cases = [
    'BAD-HEADER\n' + valid + '\n',
    valid + '\n',
    HEADER + '\n' + valid + '\n' +
      'too\tfew\tcols\n' +
      '\ttoo\tmany\tcols\t0\t' + now + '\tx\textra\n' +
      '\tbadcaret\t1e2\t0\t' + now + '\tx\n' +
      '\tbadcaret2\t05\t0\t' + now + '\tx\n' +
      '\tbadcaret3\t-0\t0\t' + now + '\tx\n' +
      '\tbadcaret4\t9\t0\t' + now + '\tx\n' +
      '\tbadneeds\t0\tyes\t' + now + '\tx\n' +
      '\tbadstamp\t0\t0\t0\tx\n' +
      '\tbadstamp2\t0\t0\t001\tx\n' +
      '\tbadstamp3\t0\t0\tabc\tx\n' +
      '\tbadpct\t0\t0\t' + now + '\t%ZZ\n' +
      '\tbadpct2\t0\t0\t' + now + '\t%41\n' +
      '\tbadpct3\t0\t0\t' + now + '\t%u0041\n' +
      '\tbadpct4\t0\t0\t' + now + '\t%u12\n' +
      '\tbadctl\t0\t0\t' + now + '\tx\x01y\n' +
      '\trawcr\t0\t0\t' + now + '\tx\ry\n' +
      '\texpired\t0\t0\t' + (now - EXPIRE - 1) + '\told\n' +
      '\tdup\t0\t0\t' + (now - 10) + '\tolder\n' +
      '\tdup\t1\t1\t' + (now - 5) + '\tnewer\n' +
      '\tempty\t0\t0\t' + now + '\t\n' +
      '\n',
  ];
  const expected = [
    [],
    [],
    [{ session: 'good', text: 'hello', caret: 2, needs: false },
      { session: 'dup', text: 'newer', caret: 1, needs: true },
      { session: 'empty', text: '', caret: 0, needs: false }],
  ];
  for (let i = 0; i < cases.length; i++) {
    fs.setFile(path, cases[i]);
    const s = new api.MobileDraftStore();
    await s.open(dir);
    const got = [];
    for (const sess of ['good', 'badcaret', 'badcaret2', 'badcaret3', 'badcaret4', 'badneeds', 'badstamp', 'badstamp2', 'badstamp3', 'badpct', 'badpct2', 'badpct3', 'badpct4', 'badctl', 'rawcr', 'expired', 'dup', 'empty']) {
      const item = s.read('', sess);
      if (item !== undefined) got.push({ session: item.session, text: item.text, caret: item.caret, needs: item.needsAttachments });
    }
    assert.deepEqual(got, expected[i], '异常结构用例 ' + i);
  }
  // 超过 2MiB 的文件整体拒绝且不崩溃
  fs.setFile(path, HEADER + '\n' + 'x'.repeat(2 * 1024 * 1024 + 1));
  const tooBig = new api.MobileDraftStore();
  await tooBig.open(dir);
  assert.equal(tooBig.read('', ''), undefined);
  // 超过 64 条有效行只取最新 64
  const many = [HEADER];
  for (let i = 0; i < 70; i++) many.push('\tm' + i + '\t0\t0\t' + (now - (70 - i)) + '\tv' + i);
  fs.setFile(path, many.join('\n') + '\n');
  const cap = new api.MobileDraftStore();
  await cap.open(dir);
  assert.equal(cap.read('', 'm0'), undefined);
  assert.equal(cap.read('', 'm6').text, 'v6');
  assert.equal(cap.read('', 'm69').text, 'v69');
});

await test('降级安全与路径隔离', async () => {
  resetFs();
  clock.now = 1767000000000;
  for (const bad of ['', '\u0000bad']) {
    fs.ops = [];
    const broken = new api.MobileDraftStore();
    await broken.open(bad);
    broken.put(row('a', 'memory-only'));
    assert.equal(broken.read('', 'a').text, 'memory-only');
    await broken.flush();
    assert.ok(fs.ops.every((op) => !op.startsWith('open:')));
  }
  const dir = '/sandbox/cache-degrade';
  const path = dir + '/' + CACHE_NAME;
  const tmp = path + '.tmp';
  const store = new api.MobileDraftStore();
  await store.open(dir);
  store.put(row('k', 'before'));
  await store.flush();
  fs.fail.add('rename');
  store.put(row('k', 'after'));
  await store.flush();
  assert.equal(store.read('', 'k').text, 'after');
  assert.ok(fs.text(path).includes('before'), '重命名失败保留旧文件');
  assert.deepEqual(tempPaths(path), []);
  fs.fail.delete('rename');
  await store.flush();
  assert.ok(fs.text(path).includes('after'));

  fs.fail.add('open');
  const missing = new api.MobileDraftStore();
  await missing.open(dir);
  assert.equal(missing.read('', 'k'), undefined);
  missing.put(row('k', 'recovered'));
  await missing.flush();
  assert.equal(missing.read('', 'k').text, 'recovered');
  fs.fail.delete('open');
  await missing.flush();
  const check = new api.MobileDraftStore();
  await check.open(dir);
  assert.equal(check.read('', 'k').text, 'recovered');
  assert.deepEqual(tempPaths(path), []);

  // 键空间隔离：host/session 拼接不得碰撞，且不进文件名
  const keys = new api.MobileDraftStore();
  await keys.open('/sandbox/cache-keys');
  keys.put({ host: 'a:b', session: 'c', text: 'one', caret: 0, needsAttachments: false });
  keys.put({ host: 'a', session: 'b:c', text: 'two', caret: 0, needsAttachments: false });
  keys.put({ host: '', session: '', text: 'home', caret: 0, needsAttachments: false });
  await keys.flush();
  assert.equal(keys.read('a:b', 'c').text, 'one');
  assert.equal(keys.read('a', 'b:c').text, 'two');
  assert.equal(keys.read('', '').text, 'home');
  for (const touched of fs.touchedPaths) {
    assert.match(touched, /^\/sandbox\/cache-[a-z]+\/(dshm-mobile-drafts-v1\.cache(\.tmp\.[a-z0-9-]+)?)$/, '缓存只能位于 cacheDir 固定单文件：' + touched);
  }
});

if (process.argv.includes('--self-test')) {
  const bad = [
    'export interface SavedMobileDraft { host: string; session: string; text: string; caret: number; needsAttachments: boolean; }\nexport class MobileDraftStore { constructor() {} async open(cacheDir: string): Promise<void> {} read(host: string, session: string): SavedMobileDraft | undefined { return undefined; } put(row: SavedMobileDraft): void { const x: any = row; } async flush(): Promise<void> {} }',
    source.replace('private entries:', 'private entries: unknown; //'),
    source + '\n// as Bar',
    source.replace('host: record.host,', "host: record.host, token: 'x',"),
  ];
  assert.ok(staticProblems(bad[0]).some((p) => p.includes('any')), 'self-test 未检出 any');
  assert.ok(staticProblems(bad[1]).some((p) => p.includes('unknown')), 'self-test 未检出 unknown');
  assert.ok(staticProblems(bad[3]).some((p) => p.includes('token')), 'self-test 未检出禁止字段');
  assert.ok(staticProblems(source.replace('async flush(): Promise<void>', 'async flush(delay: number): Promise<void>')).length > 0, 'self-test 未检出签名漂移');
  console.log('OK：self-test 通过（静态变异均被门禁检出）');
}

console.log('# 门禁：手机草稿私有缓存（' + SOURCE_PATH + '）');
console.log('PASS 草稿缓存验证：' + results.length + ' 组通过（' + results.join('、') + '）');