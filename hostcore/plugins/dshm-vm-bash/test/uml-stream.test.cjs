'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createUmlHandle } = require('../lib/uml-handle.cjs');
const { UmlSession } = require('../lib/uml-session.cjs');

const tick = () => new Promise((resolve) => setImmediate(resolve));

async function waitFor(predicate, message) {
  for (let i = 0; i < 50; i += 1) {
    if (predicate()) return;
    await tick();
  }
  throw new Error(message);
}

function capture(stream) {
  const chunks = [];
  stream.setEncoding('utf8');
  stream.on('data', (chunk) => chunks.push(String(chunk)));
  return {
    get text() { return chunks.join(''); },
  };
}

function deferredSession() {
  let execOptions;
  let release;
  const session = {
    exec(cmd, opts) {
      execOptions = opts;
      return new Promise((resolve) => { release = resolve; });
    },
  };
  return {
    session,
    get options() { return execOptions; },
    resolve(value) { release(value); },
  };
}

test('流式：真实 UmlSession 通道 BEGIN/END 跨包，多字节边界下 stdout 实时可观察且无重复', async () => {
  let onData = () => {};
  const writes = [];
  const session = new UmlSession({
    channel: {
      write: (wire) => { writes.push(wire); },
      onData: (cb) => { onData = cb; },
      close: () => {},
    },
    timeoutMs: 0,
  });
  const h = createUmlHandle(
    { argv: ['sh', '-c', 'printf stream'], stdio: { stdout: 'pipe', stderr: 'ignore' } },
    async () => session,
  );
  const out = capture(h.stdout);
  let settled = false;
  h.done.then(() => { settled = true; });
  await waitFor(() => writes.length > 0, '命令未写入 UmlSession 通道');
  const nonce = /GIN_([0-9a-f]{8})__/.exec(writes[0])?.[1];
  assert.ok(nonce, '从 wire 中解析 nonce');

  const begin = `__DSHM_BEGIN_${nonce}__\n`;
  onData(Buffer.from(begin.slice(0, 5)));
  onData(Buffer.from(begin.slice(5, 12)));
  onData(Buffer.from(begin.slice(12)));
  await tick();
  assert.equal(h.collected.stdout.readFrom(0).text, '', 'BEGIN 收齐前不产生输出');

  const firstLine = '第一行\n';
  onData(Buffer.from(firstLine, 'utf8'));
  await tick();
  assert.equal(settled, false, '命令尚未结束，done 不应结算');
  const liveFirst = h.collected.stdout.readFrom(0);
  assert.equal(liveFirst.text, firstLine);
  assert.equal(liveFirst.nextOffset, Buffer.byteLength(firstLine, 'utf8'));
  assert.equal(out.text, firstLine, 'stdout 在命令结束前可观察');

  const emoji = Buffer.from('😀', 'utf8');
  const restBuf = Buffer.from('中😀文\n', 'utf8');
  const splitAt = restBuf.indexOf(emoji) + 2;
  assert.ok(splitAt > 2 && splitAt < restBuf.length, '切点落在四字节字符中间');
  onData(restBuf.subarray(0, splitAt));
  await tick();
  const mid = h.collected.stdout.readFrom(0);
  assert.equal(mid.text, '第一行\n中', '半个多字节字符先挂起，不拆字也不出现替换符');
  assert.ok(!mid.text.includes('\uFFFD'));
  onData(restBuf.subarray(splitAt));
  await tick();
  const full = '第一行\n中😀文\n';
  assert.equal(h.collected.stdout.readFrom(0).text, full);
  assert.equal(h.collected.stdout.readFrom(0).nextOffset, Buffer.byteLength(full, 'utf8'));
  assert.equal(out.text, full);

  const end = `__DSHM_END_${nonce}__0\n`;
  const cut = end.length - 3;
  onData(Buffer.from(end.slice(0, 6)));
  onData(Buffer.from(end.slice(6, cut)));
  await tick();
  assert.equal(settled, false, 'END 未收齐不应结算');
  onData(Buffer.from(end.slice(cut)));
  assert.deepEqual(await h.done, { exitCode: 0, signal: null });
  await h.waitForExit();
  await tick();
  assert.equal(h.collected.stdout.readFrom().text, full);
  assert.equal(out.text, full, '完成结算不重复推送同一份输出');
  assert.equal(h.stdout.writableEnded, true);
});

test('流式：mock exec 多块增量，readFrom(fromByte) 返回 UTF8 绝对 nextOffset 且无新增不重复', async () => {
  const mock = deferredSession();
  const h = createUmlHandle(
    { argv: ['sh', '-c', 'stream'], stdio: { stdout: 'pipe', stderr: 'ignore' } },
    async () => mock.session,
  );
  const out = capture(h.stdout);
  await tick();
  const opts = mock.options;
  assert.equal(typeof opts?.onOutput, 'function', 'createUmlHandle 应向会话传入 onOutput');
  const emit = opts.onOutput;

  const firstText = '第一段\n';
  emit(firstText);
  await tick();
  const first = h.collected.stdout.readFrom(0);
  assert.equal(first.text, firstText);
  assert.equal(first.nextOffset, Buffer.byteLength(firstText, 'utf8'), 'nextOffset 是 UTF8 绝对字节偏移');
  assert.equal(first.lossy, false);
  assert.equal(out.text, firstText);
  const noNew = h.collected.stdout.readFrom(first.nextOffset);
  assert.equal(noNew.text, '', '无新增时返回空增量');
  assert.equal(noNew.nextOffset, first.nextOffset, '无新增时 nextOffset 不前移');

  const secondText = '第二段😀\n';
  emit(secondText);
  await tick();
  const delta = h.collected.stdout.readFrom(first.nextOffset);
  assert.equal(delta.text, secondText, '从上次 nextOffset 继续只取新增');
  const full = firstText + secondText;
  assert.equal(delta.nextOffset, Buffer.byteLength(full, 'utf8'));
  const emojiStart = Buffer.byteLength(firstText + '第二段', 'utf8');
  const fromMiddle = h.collected.stdout.readFrom(emojiStart + 2);
  assert.equal(fromMiddle.text, '\n', '从多字节字符中间读取时对齐到下一 UTF8 边界');
  assert.equal(fromMiddle.nextOffset, Buffer.byteLength(full, 'utf8'));
  const stillEmpty = h.collected.stdout.readFrom(delta.nextOffset);
  assert.equal(stillEmpty.text, '');
  assert.equal(stillEmpty.nextOffset, delta.nextOffset);
  assert.equal(out.text, full);

  mock.resolve({ stdout: full, code: 0 });
  assert.deepEqual(await h.done, { exitCode: 0, signal: null });
  await h.waitForExit();
  await tick();
  assert.equal(h.collected.stdout.readFrom().text, full);
  const final = h.collected.stdout.readFrom(0);
  assert.equal(final.text, full);
  assert.equal(final.nextOffset, Buffer.byteLength(full, 'utf8'));
  assert.equal(out.text, full, '完成结算不重复推送已流式输出');
});

test('流式：旧 readFrom() 无参保留原返回形状', async () => {
  const h = createUmlHandle(
    { argv: ['bash', '-c', 'echo hi'], stdio: { stdout: 'pipe', stderr: 'pipe' } },
    async () => ({ exec: async () => ({ stdout: 'hi\n', code: 0 }) }),
  );
  await h.done;
  await h.waitForExit();
  const legacy = h.collected.stdout.readFrom();
  assert.deepEqual(legacy, { text: 'hi\n', lossy: false });
  assert.equal('nextOffset' in legacy, false, '无参旧调用不新增 nextOffset 字段');
  const streamedView = h.collected.stdout.readFrom(0);
  assert.equal(streamedView.text, 'hi\n');
  assert.equal(streamedView.nextOffset, Buffer.byteLength('hi\n', 'utf8'));

  const limited = createUmlHandle(
    { argv: ['bash', '-c', 'echo big'], stdio: { stdout: { maxBytes: 4 }, stderr: 'ignore' } },
    async () => ({ exec: async () => ({ stdout: '中😀文', code: 0 }) }),
  );
  await limited.done;
  await limited.waitForExit();
  const legacyLossy = limited.collected.stdout.readFrom();
  assert.equal(legacyLossy.lossy, true);
  assert.equal('nextOffset' in legacyLossy, false, '超限旧调用也不新增 nextOffset 字段');
  assert.equal(typeof legacyLossy.totalLines, 'number');
});

test('流式：取消后拒绝迟到 onOutput 块且不结算迟到结果', async () => {
  const mock = deferredSession();
  const h = createUmlHandle(
    { argv: ['sh', '-c', 'long'], stdio: { stdout: 'pipe', stderr: 'pipe' } },
    async () => mock.session,
  );
  const out = capture(h.stdout);
  const err = capture(h.stderr);
  await tick();
  assert.equal(typeof mock.options?.onOutput, 'function');
  h.terminate();
  assert.deepEqual(await h.done, { exitCode: null, signal: 'SIGTERM' });
  await h.waitForExit();
  mock.options.onOutput('迟到块\n');
  await tick();
  mock.resolve({ stdout: '迟到块\n', code: 0 });
  await tick();
  assert.equal(h.collected.stdout.readFrom().text, '');
  assert.equal(h.collected.stderr.readFrom().text, '');
  assert.equal(out.text, '');
  assert.equal(err.text, '');
  assert.equal(h.stdout.writableEnded, true);
  assert.equal(h.stderr.writableEnded, true);
});

test('流式：仅 stderr 收集时增量实时可见且完成不重复', async () => {
  const mock = deferredSession();
  const h = createUmlHandle(
    { argv: ['sh', '-c', 'stderr-live'], stdio: { stdout: 'ignore', stderr: 'pipe' } },
    async () => mock.session,
  );
  const err = capture(h.stderr);
  await tick();
  const emit = mock.options?.onOutput;
  assert.equal(typeof emit, 'function');
  const firstText = '错误一\n';
  const secondText = '错误二\n';
  emit(firstText);
  await tick();
  assert.equal(h.collected.stderr.readFrom(0).text, firstText);
  assert.equal(err.text, firstText, '仅 stderr 时首块实时可见');
  emit(secondText);
  await tick();
  const full = firstText + secondText;
  const live = h.collected.stderr.readFrom(0);
  assert.equal(live.text, full);
  assert.equal(live.nextOffset, Buffer.byteLength(full, 'utf8'));
  assert.equal(err.text, full, '仅 stderr 时增量实时推到流');
  assert.equal(h.stdout, undefined);
  assert.equal(h.collected.stdout, undefined);
  mock.resolve({ stdout: full, code: 0 });
  assert.deepEqual(await h.done, { exitCode: 0, signal: null });
  await h.waitForExit();
  await tick();
  assert.equal(h.collected.stderr.readFrom().text, full);
  assert.equal(err.text, full, '完成结算不重复推送缓存输出');
});

test('流式：stdout 与 stderr 收集器并存时 stdout 实时而 stderr 完成才镜像整份', async () => {
  const mock = deferredSession();
  const h = createUmlHandle(
    { argv: ['sh', '-c', 'both'], stdio: { stdout: 'pipe', stderr: 'pipe' } },
    async () => mock.session,
  );
  const out = capture(h.stdout);
  const err = capture(h.stderr);
  await tick();
  const emit = mock.options?.onOutput;
  assert.equal(typeof emit, 'function');
  emit('A\n');
  emit('B\n');
  await tick();
  const full = 'A\nB\n';
  assert.equal(h.collected.stdout.readFrom(0).text, full, 'stdout 实时收集');
  assert.equal(out.text, full, 'stdout 流实时可观察');
  assert.equal(h.collected.stderr.readFrom(0).text, '', 'stderr 完成前不镜像');
  assert.equal(err.text, '', 'stderr 流完成前不推送');
  mock.resolve({ stdout: full, code: 0 });
  assert.deepEqual(await h.done, { exitCode: 0, signal: null });
  await h.waitForExit();
  await tick();
  assert.equal(h.collected.stdout.readFrom().text, full, 'stdout 不重复');
  assert.equal(h.collected.stdout.readFrom(0).nextOffset, Buffer.byteLength(full, 'utf8'));
  assert.equal(out.text, full, 'stdout 流不重复');
  assert.equal(h.collected.stderr.readFrom().text, full, 'stderr 完成时镜像整份');
  assert.equal(h.collected.stderr.readFrom(0).text, full);
  assert.equal(err.text, full, 'stderr 流只在完成时整份写入一次');
});
