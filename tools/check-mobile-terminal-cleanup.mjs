#!/usr/bin/env node
/**
 * 手机终端关闭重试门禁：用内存 preferences 回放真实 MobileTerminalCleanup（ArkTS 静态剥离），
 * 验证只保存 host/session/UUID 三项、失败保留、成功清理、重挂恢复、同会话语义隔离、
 * 空主机、重复并发去重、坏缓存安全降级与精简落盘字段。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { Script } from 'node:vm';

const SOURCE_PATH = 'phone/src/main/ets/mobile/MobileTerminalCleanup.ets';
const source = readFileSync(new URL('../' + SOURCE_PATH, import.meta.url), 'utf8').replace(/\r\n?/g, '\n');
const ID1 = '11111111-1111-4111-a111-111111111111';
const ID2 = '22222222-2222-4222-a222-222222222222';
const ID3 = '33333333-3333-4333-a333-333333333333';
const ID4 = '44444444-4444-4444-a444-444444444444';

function staticProblems(code) {
  const problems = [];
  if (!/export class MobileTerminalCleanup \{/.test(code)) problems.push('缺少 MobileTerminalCleanup 类');
  if (!/export const terminalCleanup: MobileTerminalCleanup = new MobileTerminalCleanup\(\);/.test(code)) {
    problems.push('缺少 terminalCleanup 单例');
  }
  for (const sig of [
    'open(context: common.Context): void {',
    'subscribe(fn: () => void): () => void {',
    'count(host: string, session: string): number {',
    'begin(host: string, session: string, id: string): void {',
    'finish(host: string, session: string, id: string, done: boolean): void {',
    'async retry(host: string, session: string, send: (id: string) => Promise<boolean>): Promise<void> {'
  ]) {
    if (!code.includes(sig)) problems.push('缺少约定签名：' + sig);
  }
  const imports = [...code.matchAll(/^import .*$/gm)].map(match => match[0]);
  if (!imports.includes("import { preferences } from '@kit.ArkData';") ||
    !imports.includes("import { common } from '@kit.AbilityKit';")) {
    problems.push('导入面偏离白名单');
  }
  const noComments = code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  if (/\b(?:any|unknown)\b/.test(noComments)) problems.push('ArkTS 禁止 any/unknown');
  if (/\bas\b/.test(noComments)) problems.push('ArkTS 禁止 as 类型断言');
  if (/\[\s*['"`]/.test(noComments)) problems.push('ArkTS 禁止动态字段访问');
  for (const bad of ['hilog', 'console.', 'fetch(', 'http://', 'https://', 'requestPermissions', 'pasteboard', 'XMLHttpRequest', 'WebSocket']) {
    if (noComments.includes(bad)) problems.push('禁止日志/网络/权限/额外存储：' + bad);
  }
  return problems;
}

function createDevice(raw) {
  const values = new Map();
  if (raw !== undefined) values.set('pending', raw);
  const ops = { opens: 0, reads: 0, puts: [], flushes: 0, failOpen: false, failRead: false, failWrite: false };
  let storeName = '';
  const preferences = {
    getPreferencesSync(context, options) {
      if (!context || context.receiver !== 'cleanup-context') throw new Error('missing context');
      if (!options || typeof options.name !== 'string' || options.name.length === 0) throw new Error('missing store');
      storeName = options.name;
      ops.opens++;
      if (ops.failOpen) throw new Error('synthetic-open');
      return {
        getSync(key, fallback) {
          ops.reads++;
          if (ops.failRead) throw new Error('synthetic-read');
          return values.has(key) ? values.get(key) : fallback;
        },
        putSync(key, value) {
          ops.puts.push({ key, value });
          if (ops.failWrite) throw new Error('synthetic-write');
          values.set(key, value);
        },
        deleteSync(key) { values.delete(key); },
        flush() { ops.flushes++; return Promise.resolve(); }
      };
    }
  };
  return {
    preferences, ops, context: { receiver: 'cleanup-context' },
    storeName: () => storeName,
    raw: () => values.get('pending'),
    entries() {
      const text = values.get('pending');
      if (typeof text !== 'string' || text.length === 0) return [];
      return JSON.parse(text);
    }
  };
}

function loadModule(code, preferences) {
  const stripped = code.replace(/^[ \t]*import\b.*$/gm, '').replace(/^export\s+/gm, '');
  const js = stripTypeScriptTypes(stripped) + '\n;({ MobileTerminalCleanup, terminalCleanup });';
  const module = new Script(js, { filename: SOURCE_PATH }).runInNewContext({ preferences });
  assert.ok(module.terminalCleanup instanceof module.MobileTerminalCleanup, '单例必须是类实例');
  return module;
}

const settle = () => new Promise(resolve => setImmediate(resolve));

async function testRegisterFailureSuccessRemount(code) {
  const device = createDevice();
  const module = loadModule(code, device.preferences);
  const first = new module.MobileTerminalCleanup();
  let notified = 0;
  const unsubscribe = first.subscribe(() => { notified++; });
  first.open(device.context);
  assert.equal(device.ops.opens, 1, 'open 打开沙箱 preferences');
  assert.ok(device.storeName().length > 0, 'preferences 存储名有效');
  assert.equal(first.count('host-a', 'S'), 0);
  first.begin('host-a', 'S', ID1);
  assert.equal(first.count('host-a', 'S'), 0, '在途不计入待重试');
  assert.ok(notified > 0, '登记通知订阅者');
  assert.deepEqual(device.entries(), [{ host: 'host-a', session: 'S', id: ID1 }], '登记落盘');
  first.begin('host-a', 'S', ID1);
  assert.equal(device.entries().length, 1, '重复登记不叠加');
  first.finish('host-a', 'S', ID1, false);
  assert.equal(first.count('host-a', 'S'), 1, '失败保留且解锁');
  assert.deepEqual(device.entries(), [{ host: 'host-a', session: 'S', id: ID1 }], '失败仍保留落盘');
  const second = new module.MobileTerminalCleanup();
  second.open(device.context);
  assert.equal(second.count('host-a', 'S'), 1, '重挂恢复待重试');
  assert.equal(second.count('host-b', 'S'), 0, '同会话隔离主机');
  assert.equal(second.count('host-a', 'S2'), 0, '同主机隔离会话');
  assert.equal(second.count('', 'S'), 0, '空主机隔离');
  second.finish('host-a', 'S', ID1, true);
  assert.equal(second.count('host-a', 'S'), 0, '成功清除条目');
  assert.deepEqual(device.entries(), [], '成功清理落盘');
  second.finish('host-a', 'S', ID1, true);
  assert.equal(second.count('host-a', 'S'), 0, '重复完成幂等');
  unsubscribe();
  const before = notified;
  first.begin('host-a', 'S', ID2);
  assert.equal(notified, before, '取消订阅后不再通知');
}

async function testEmptyHost(code) {
  const device = createDevice();
  const module = loadModule(code, device.preferences);
  const cleanup = new module.MobileTerminalCleanup();
  cleanup.open(device.context);
  cleanup.begin('', 'S', ID1);
  assert.equal(cleanup.count('', 'S'), 0, '空主机在途不计数');
  cleanup.finish('', 'S', ID1, false);
  assert.equal(cleanup.count('', 'S'), 1, '空主机待重试可登记');
  assert.equal(cleanup.count('host', 'S'), 0, '空主机与远程主机隔离');
  assert.deepEqual(device.entries(), [{ host: '', session: 'S', id: ID1 }], '空主机落盘');
  cleanup.begin('host', 'S', ID2);
  cleanup.finish('host', 'S', ID2, false);
  cleanup.begin('', 'S2', ID3);
  cleanup.finish('', 'S2', ID3, false);
  assert.equal(cleanup.count('', 'S'), 1);
  assert.equal(cleanup.count('host', 'S'), 1);
  assert.equal(cleanup.count('', 'S2'), 1);
  cleanup.finish('', 'S', ID1, true);
  assert.equal(cleanup.count('', 'S'), 0);
  assert.equal(cleanup.count('host', 'S'), 1, '清除空主机不影响同会话主机');
  assert.equal(cleanup.count('', 'S2'), 1, '清除不影响同主机其他会话');
  const again = new module.MobileTerminalCleanup();
  again.open(device.context);
  assert.equal(again.count('', 'S'), 0);
  assert.equal(again.count('host', 'S'), 1, '空主机重挂后隔离仍成立');
  assert.doesNotThrow(() => {
    cleanup.begin('', '', ID1);
    cleanup.begin('h', 'S', 'bad-id');
    cleanup.begin(undefined, 'S', ID1);
    cleanup.begin('h', 'S', undefined);
  }, '非法登记绝不抛');
  assert.equal(cleanup.count('', ''), 0, '空会话不登记');
}

async function testRetryIsolation(code) {
  const device = createDevice();
  const module = loadModule(code, device.preferences);
  const cleanup = new module.MobileTerminalCleanup();
  cleanup.open(device.context);
  for (const row of [
    ['host', 'S', ID1], ['host', 'S', ID2], ['host', 'S2', ID3], ['other', 'S', ID4]
  ]) {
    cleanup.begin(row[0], row[1], row[2]);
    cleanup.finish(row[0], row[1], row[2], false);
  }
  const seen = [];
  const during = [];
  await cleanup.retry('host', 'S', async (id) => {
    seen.push(id);
    during.push(cleanup.count('host', 'S'));
    if (id === ID1) throw new Error('offline');
    return id === ID2;
  });
  assert.deepEqual(seen, [ID1, ID2], '重试只发送本组待重试');
  assert.deepEqual(during, [1, 1], '重试在途条目从计数排除');
  assert.equal(cleanup.count('host', 'S'), 1, '失败保留并解锁');
  assert.equal(cleanup.count('host', 'S2'), 1, '其他会话不受影响');
  assert.equal(cleanup.count('other', 'S'), 1, '其他主机不受影响');
  assert.deepEqual(device.entries().map(entry => entry.id).sort(), [ID1, ID3, ID4].sort(), '失败保留成功清除落盘');
  const rejected = [];
  await cleanup.retry('host', 'S', async (id) => { rejected.push(id); return false; });
  assert.deepEqual(rejected, [ID1]);
  assert.equal(cleanup.count('host', 'S'), 1, '返回 false 也保留并解锁');
  const succeeded = [];
  await cleanup.retry('host', 'S', async (id) => { succeeded.push(id); return true; });
  assert.deepEqual(succeeded, [ID1]);
  assert.equal(cleanup.count('host', 'S'), 0, '成功清除条目');
  assert.equal(cleanup.count('host', 'S2'), 1);
  assert.equal(cleanup.count('other', 'S'), 1);
  const none = [];
  await cleanup.retry('host', 'S', async (id) => { none.push(id); return true; });
  assert.deepEqual(none, [], '无待重试不发送');
}

async function testDuplicateConcurrency(code) {
  const device = createDevice();
  const module = loadModule(code, device.preferences);
  const cleanup = new module.MobileTerminalCleanup();
  cleanup.open(device.context);
  cleanup.begin('', 'S', ID1);
  cleanup.finish('', 'S', ID1, false);
  let release;
  const wait = new Promise(resolve => { release = resolve; });
  let sends = 0;
  let during = -1;
  let secondSettled = false;
  const send = async () => {
    sends++;
    during = cleanup.count('', 'S');
    return await wait;
  };
  const first = cleanup.retry('', 'S', send);
  const second = cleanup.retry('', 'S', send).then(() => { secondSettled = true; });
  await settle();
  assert.equal(sends, 1, '重复并发只发送一次');
  assert.equal(during, 0, '重试在途不计入待重试');
  assert.equal(secondSettled, false, '重复并发共享在途 Promise');
  assert.equal(cleanup.count('', 'S'), 0, '重试期间计数为 0');
  release(false);
  await Promise.all([first, second]);
  assert.equal(secondSettled, true);
  assert.equal(cleanup.count('', 'S'), 1, '失败后解锁可再次重试');
  let retried = 0;
  await cleanup.retry('', 'S', async (id) => { retried++; return id === ID1; });
  assert.equal(retried, 1, '失败后再次重试仅一条');
  assert.equal(cleanup.count('', 'S'), 0);
  cleanup.begin('h', 'S', ID2);
  cleanup.begin('h', 'S', ID2);
  cleanup.finish('h', 'S', ID2, false);
  assert.equal(cleanup.count('h', 'S'), 1, '重复登记不重复计数');
  await cleanup.retry('h', 'S', async () => true);
  assert.equal(cleanup.count('h', 'S'), 0);
}

async function testBadCache(code) {
  for (const [label, raw] of [
    ['无效 JSON', '{bad-json'],
    ['非数组', JSON.stringify({ host: 'h', session: 'S', id: ID1 })],
    ['非字符串', 123],
    ['超长载荷', '[' + ' '.repeat(70000) + ']'],
    ['超量条目', JSON.stringify(Array.from({ length: 65 }, () => ({ host: 'h', session: 'S', id: ID1 })))]
  ]) {
    const device = createDevice(raw);
    const module = loadModule(code, device.preferences);
    const cleanup = new module.MobileTerminalCleanup();
    cleanup.open(device.context);
    assert.equal(cleanup.count('h', 'S'), 0, '坏缓存安全丢弃：' + label);
  }
  const mixed = JSON.stringify([
    null, 'text', [],
    { host: 'h', session: 'S' },
    { host: 'h', session: 'S', id: 'not-uuid' },
    { host: 'h', session: '', id: ID1 },
    { host: 'bad\nhost', session: 'S', id: ID1 },
    { host: 'h', session: 'S', id: '11111111-1111-4111-8111-111111111111' },
    { host: 'h'.repeat(257), session: 'S', id: ID1 },
    { host: 'h', session: 'S', id: ID1 },
    { host: 'h', session: 'S', id: ID1 }
  ]);
  const mixedDevice = createDevice(mixed);
  const mixedModule = loadModule(code, mixedDevice.preferences);
  const mixedCleanup = new mixedModule.MobileTerminalCleanup();
  mixedCleanup.open(mixedDevice.context);
  assert.equal(mixedCleanup.count('h', 'S'), 1, '坏缓存仅恢复合法条目');
  assert.equal(mixedCleanup.count('h', ''), 0, '坏缓存空会话被丢弃');

  const unreadable = createDevice();
  unreadable.ops.failRead = true;
  const readModule = loadModule(code, unreadable.preferences);
  const readCleanup = new readModule.MobileTerminalCleanup();
  readCleanup.open(unreadable.context);
  assert.equal(readCleanup.count('h', 'S'), 0, '读取失败安全降级');
  readCleanup.begin('h', 'S', ID1);
  readCleanup.finish('h', 'S', ID1, false);
  assert.equal(readCleanup.count('h', 'S'), 1, '读取失败仍可内存登记');

  const unavailable = createDevice();
  unavailable.ops.failOpen = true;
  const openModule = loadModule(code, unavailable.preferences);
  const openCleanup = new openModule.MobileTerminalCleanup();
  openCleanup.open(unavailable.context);
  openCleanup.begin('h', 'S', ID2);
  openCleanup.finish('h', 'S', ID2, false);
  assert.equal(openCleanup.count('h', 'S'), 1, '存储不可用仍可重试内存记录');
  await openCleanup.retry('h', 'S', async id => id === ID2);
  assert.equal(openCleanup.count('h', 'S'), 0);

  const readOnly = createDevice();
  readOnly.ops.failWrite = true;
  const writeModule = loadModule(code, readOnly.preferences);
  const writeCleanup = new writeModule.MobileTerminalCleanup();
  writeCleanup.open(readOnly.context);
  writeCleanup.begin('h', 'S', ID3);
  writeCleanup.finish('h', 'S', ID3, false);
  assert.equal(writeCleanup.count('h', 'S'), 1, '写入失败保留内存记录');
}

async function testPersistedFields(code) {
  const device = createDevice();
  const module = loadModule(code, device.preferences);
  const cleanup = new module.MobileTerminalCleanup();
  cleanup.open(device.context);
  cleanup.begin('host', 'S', ID1);
  cleanup.finish('host', 'S', ID1, false);
  cleanup.begin('', 'S', ID2);
  cleanup.finish('', 'S', ID2, false);
  const rows = device.entries();
  assert.equal(rows.length, 2);
  for (const row of rows) {
    assert.deepEqual(Object.keys(row).sort(), ['host', 'id', 'session'], '只保存三项字段');
  }
  const raw = device.raw();
  for (const forbidden of ['title', 'output', 'command', 'token', 'secret', 'credential', 'password']) {
    assert.ok(!raw.includes(forbidden), '不得保存多余字段：' + forbidden);
  }
  const dirty = createDevice(JSON.stringify([
    { host: 'host', session: 'S', id: ID1, title: 'secret-title', output: 'secret-output', command: 'secret-command', token: 'secret-token' }
  ]));
  const dirtyModule = loadModule(code, dirty.preferences);
  const restored = new dirtyModule.MobileTerminalCleanup();
  restored.open(dirty.context);
  assert.equal(restored.count('host', 'S'), 1, '合法缓存可恢复');
  restored.begin('host', 'S', ID2);
  restored.finish('host', 'S', ID2, false);
  const cleaned = dirty.entries();
  assert.equal(cleaned.length, 2);
  for (const row of cleaned) {
    assert.deepEqual(Object.keys(row).sort(), ['host', 'id', 'session'], '落盘剥离多余字段');
  }
  const cleanRaw = dirty.raw();
  for (const forbidden of ['title', 'output', 'command', 'token', 'secret', 'credential', 'password']) {
    assert.ok(!cleanRaw.includes(forbidden), '落盘不得包含：' + forbidden);
  }
}

async function verify(code) {
  const problems = staticProblems(code);
  assert.deepEqual(problems, [], '静态约束失败：' + problems.join('；'));
  await testRegisterFailureSuccessRemount(code);
  await testEmptyHost(code);
  await testRetryIsolation(code);
  await testDuplicateConcurrency(code);
  await testBadCache(code);
  await testPersistedFields(code);
}

await verify(source);
if (process.argv.includes('--self-test')) {
  const mutations = [
    ['登记不落盘', code => code.replace('if (!known) { this.persist(); }', 'if (false) { this.persist(); }'), /登记落盘|重挂恢复/],
    ['失败误删条目', code => code.replace('if (done) {', 'if (true) {'), /失败保留/],
    ['在途计入待重试', code => code.replace(
      'if (!this.inflight.has(entryKey(entry.host, entry.session, entry.id))) { total++; }', '{ total++; }'), /在途不计入待重试/],
    ['重复并发未共享', code => code.replace('if (active !== undefined) { return active; }', 'if (active !== undefined) { return; }'), /重复并发共享在途/],
    ['空主机被拒绝', code => code.replace('host.length <= MAX_FIELD', 'host.length > 0 && host.length <= MAX_FIELD'), /空主机/],
    ['坏缓存未校验', code => code.replace('if (!validEntry(host, session, id)) { continue; }', ''), /坏缓存仅恢复合法条目/],
    ['落盘多余字段', code => code.replace('list.push({ host: entry.host, session: entry.session, id: entry.id });',
      "list.push({ host: entry.host, session: entry.session, id: entry.id, title: 'leak' });"), /登记落盘|只保存三项字段|落盘剥离多余字段/]
  ];
  for (const [name, mutate, expected] of mutations) {
    const mutated = mutate(source);
    assert.notEqual(mutated, source, 'self-test 变异未生效：' + name);
    await assert.rejects(verify(mutated), expected, 'self-test 未检出变异：' + name);
  }
  console.log('OK：self-test 通过（' + mutations.length + ' 个变异均被检出）');
}
console.log('PASS mobile terminal cleanup: 登记/失败/成功/重挂、同会话隔离、空主机、重复并发、坏缓存、三项字段落盘');
