#!/usr/bin/env node
/** 仅使用模拟选择对象和上传回执，验证原顺序、作用域切换及临时快照的归属。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../phone/src/main/ets/mobile/MobileUploadRetry.ets', import.meta.url), 'utf8')
  .replaceAll('\r\n', '\n');
const shell = readFileSync(new URL('../phone/src/main/ets/mobile/MobileShell.ets', import.meta.url), 'utf8');
const methods = ['clearUploadReport', 'uploadPickedAttachment', 'retryUpload', 'uploadRetryAction'].map(name => {
  const body = shell.match(new RegExp('^  private (?:async )?' + name + '\\([\\s\\S]*?^  \\}', 'm'));
  assert.ok(body, name);
  return body[0];
}).join('\n');

function selection(index) {
  const picked = { name: 'same.txt', bytes: 3, base64: '', releases: 0,
    snapshot: { release() { picked.releases++; } } };
  if (index % 2 === 0) {
    delete picked.snapshot;
    picked.base64 = 'YWJj';
  }
  return picked;
}

const receipt = () => ({ name: 'same.txt', receiptId: 'same' });
const current = () => true;
const stale = () => false;
const temporary = { ok: false, retryable: true };

async function verify(code) {
  assert.doesNotMatch(code, /@ohos|@kit\.|fileIO|\.uri\b|\.read\(|\.base64\b|\.receiptId\b|\.name\b/);
  const Retry = runInNewContext(stripTypeScriptTypes(code.replace(/^import type .*;$/gm, '')
    .replace('export class', 'class')) + '\nMobileUploadRetry');
  const report = new Retry();
  const files = Array.from({ length: 8 }, (_, i) => selection(i));
  const items = Array.from({ length: 8 }, receipt);
  const draft = [items[3], items[6]];
  report.added(6, items[6]);
  report.added(3, items[3]);
  for (const i of [1, 2, 4, 5, 7]) report.remember(i, files[i]);
  for (const i of [7, 5, 2, 4, 1]) {
    assert.equal(report.has(i), true);
    assert.equal(await report.retry(i, current, async (file, before) => {
      assert.equal(file, files[i]);
      assert.equal(report.has(i), false);
      assert.equal(before, items[i + 1], '按选择位置选择最近的成功原件，包括后来重试成功的项');
      draft.splice(before === undefined ? draft.length : draft.indexOf(before), 0, items[i]);
      return { ok: true, pending: items[i] };
    }), true);
    assert.equal(report.has(i), false);
  }
  assert.equal(draft.length, 7);
  for (let i = 0; i < draft.length; i++) assert.equal(draft[i], items[i + 1]);
  report.dispose();
  assert.ok(files.every(file => file.releases === 0), '成功原件归中枢');
  const later = selection(1);
  report.remember(1, later);
  assert.equal(later.releases, 1);
  assert.equal(report.has(1), false);

  const replaced = new Retry();
  const oldFile = selection(1);
  const newFile = selection(3);
  replaced.remember(1, oldFile);
  replaced.remember(1, oldFile);
  assert.equal(oldFile.releases, 0);
  replaced.remember(1, newFile);
  assert.equal(oldFile.releases, 1);
  replaced.dispose();
  assert.equal(newFile.releases, 1);

  const pending = new Retry();
  const one = selection(1);
  const two = selection(3);
  pending.remember(1, one);
  pending.remember(2, two);
  const wait = Promise.withResolvers();
  let calls = 0;
  const run = () => { calls++; return wait.promise; };
  const task = pending.retry(1, current, run);
  assert.equal(await pending.retry(1, current, async () => { calls++; return temporary; }), false);
  assert.equal(await pending.retry(2, current, async () => { calls++; return temporary; }), false);
  assert.equal(calls, 1, '单份报告不并发上传或重复提交');
  wait.resolve(temporary);
  assert.equal(await task, false);
  assert.equal(pending.has(1), true);
  assert.equal(one.releases, 0);
  let retried;
  assert.equal(await pending.retry(1, current, async file => {
    retried = file;
    return { ok: true, pending: receipt() };
  }), true);
  assert.equal(retried, one);
  pending.dispose();
  pending.dispose();
  assert.equal(two.releases, 1);
  assert.equal(one.releases, 0);

  for (const failure of [{ ok: false }, { ok: false, retryable: false }, undefined]) {
    const failed = new Retry();
    const file = selection(1);
    failed.remember(1, file);
    const ok = await failed.retry(1, current, async () => {
      if (!failure) throw new Error('mock transport');
      return failure;
    });
    assert.equal(ok, false);
    assert.equal(failed.has(1), false);
    assert.equal(file.releases, 1);
    failed.dispose();
    assert.equal(file.releases, 1);
  }

  const expired = new Retry();
  const beforeStart = selection(1);
  expired.remember(1, beforeStart);
  let started = false;
  assert.equal(await expired.retry(1, stale, async () => { started = true; return temporary; }), false);
  assert.equal(started, false);
  assert.equal(beforeStart.releases, 1);

  for (const close of [true, false]) {
    for (const outcome of [temporary, { ok: false }, { ok: true, pending: receipt() }]) {
      const active = new Retry();
      const first = selection(1);
      const other = selection(3);
      active.remember(1, first);
      active.remember(3, other);
      let live = true;
      const gate = Promise.withResolvers();
      const operation = active.retry(1, () => live, () => gate.promise);
      if (close) active.dispose();
      else live = false;
      assert.equal(first.releases, 0, '上传中关闭不得抢先释放');
      assert.equal(other.releases, close ? 1 : 0);
      gate.resolve(outcome);
      assert.equal(await operation, false, '离开的页面不更新报告');
      assert.equal(active.has(1), false);
      assert.equal(active.has(3), false);
      assert.equal(other.releases, 1);
      active.dispose();
      assert.equal(first.releases, outcome.ok ? 0 : 1);
    }
  }
}

async function verifyShell(body) {
  const model = source.replace(/^import type .*;$/gm, '').replace('export class', 'class');
  const { Retry, UI } = runInNewContext(stripTypeScriptTypes(model + '\nclass UI {\n' + body +
    '\n}\n({ Retry: MobileUploadRetry, UI })'), {
    $r: id => id,
    util: { Base64Helper: class { async encodeToString(data) { return Buffer.from(data).toString('base64'); } } }
  });
  function setup() {
    const file = selection(1);
    const other = selection(2);
    const last = receipt();
    const calls = [], notes = [], toasts = [];
    const retry = new Retry();
    const gate = Promise.withResolvers();
    file.snapshot.read = async () => Uint8Array.of(97, 98, 99);
    retry.remember(1, file);
    retry.remember(2, other);
    retry.added(3, last);
    const ui = Object.assign(new UI(), {
      sheet: 'attachmentReport', featureSheetVisible: true, uploadRetry: retry,
      uploadOwner: () => ui.composerSession === 'A', composerHost: 'qa', composerSession: 'A',
      uploadRevision: 1, sessionInput: {}, attachmentAdded: 1, issueIndices: [1, 2],
      retryableIndices: [1, 2], attachmentIssues: ['one', 'two'], retryingUpload: 0,
      archiveSendBlocked: () => false, dictationActive: () => false, importRoot: () => '/current',
      hub: {
        revision: 1, mobileAttachmentDraftRevision() { return this.revision; },
        async attachLocalFile(...args) {
          calls.push(args);
          const outcome = await gate.promise;
          if (outcome.ok) this.revision++;
          return outcome;
        }
      },
      noteSessionDraftAttachmentAdded(...args) { notes.push(args); },
      getUIContext: () => ({ getPromptAction: () => ({ showToast: row => toasts.push(row.message) }) }),
      closeSheet() { this.sheet = ''; this.featureSheetVisible = false; this.clearUploadReport(); }
    });
    return { ui, gate, file, last, calls, notes, toasts };
  }

  const live = setup();
  const request = live.ui.retryUpload(1);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(live.ui.attachBusy, true);
  assert.equal(live.ui.retryingUpload, 1);
  await live.ui.retryUpload(1);
  await live.ui.retryUpload(2);
  assert.equal(live.calls.length, 1);
  assert.equal(live.calls[0][1], 'YWJj');
  assert.equal(live.calls[0][8], live.file);
  assert.equal(live.calls[0][9], live.last);
  live.gate.resolve({ ok: true, pending: receipt() });
  await request;
  assert.equal(live.ui.attachmentAdded, 2);
  assert.deepEqual([...live.ui.attachmentIssues], ['two']);
  assert.deepEqual([...live.ui.issueIndices], [2]);
  assert.deepEqual([...live.ui.retryableIndices], [2]);
  assert.equal(live.ui.uploadRevision, 2);
  assert.equal(live.ui.attachBusy, false);
  assert.equal(live.ui.retryingUpload, 0);
  assert.deepEqual(live.notes, [[live.ui.sessionInput, 'qa', 'A']]);
  await live.ui.retryUpload(2);
  assert.equal(live.ui.attachmentAdded, 3);
  assert.equal(live.ui.sheet, '');
  assert.equal(live.file.releases, 0);

  for (const close of [true, false]) {
    for (const result of [{ ok: true, pending: receipt() }, temporary]) {
      const f = setup();
      const operation = f.ui.retryUpload(1);
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(f.calls.length, 1);
      if (close) f.ui.closeSheet();
      else f.ui.composerSession = 'B';
      assert.equal(f.file.releases, 0);
      f.gate.resolve(result);
      await operation;
      assert.equal(f.file.releases, result.ok ? 0 : 1);
      assert.equal(f.ui.attachmentAdded, 1);
      assert.equal(f.ui.attachBusy, false);
      assert.equal(f.ui.retryingUpload, 0);
      assert.equal(f.notes.length, 0);
      assert.equal(f.toasts.length, 0, '迟到结果不得向新会话或已关闭报告提示失败');
    }
  }
  const expired = setup();
  expired.ui.hub.revision++;
  expired.gate.resolve(temporary);
  await expired.ui.retryUpload(1);
  assert.equal(expired.calls.length, 0);
  assert.deepEqual(expired.toasts, ['app.string.mobile_batch_expired']);
  const click = expired.ui.uploadRetryAction(1);
  expired.ui.clearUploadReport();
  assert.equal(expired.file.releases, 1);
  expired.ui.uploadRetry = new Retry();
  let resumed = false;
  expired.ui.retryUpload = async () => { resumed = true; };
  click();
  assert.equal(resumed, false, '旧按钮不能重试下一份报告的同序号文件');

  for (const transition of ['revision', 'owner', 'workspace', 'close']) {
    const f = setup();
    const reading = Promise.withResolvers();
    f.file.snapshot.read = () => reading.promise;
    f.file.workspaceCopy = 'a.txt';
    f.file.workspaceRoot = '/current';
    const operation = f.ui.retryUpload(1);
    if (transition === 'revision') f.ui.hub.revision++;
    if (transition === 'owner') f.ui.composerSession = 'B';
    if (transition === 'workspace') f.ui.importRoot = () => '/other';
    if (transition === 'close') f.ui.closeSheet();
    f.gate.resolve(temporary);
    reading.resolve(Uint8Array.of(97, 98, 99));
    await operation;
    assert.equal(f.calls.length, 0, '读取期间失效不得再上传 ' + transition);
    assert.equal(f.file.releases, 1);
  }
}

await verify(source);
await verifyShell(methods);
if (process.argv.includes('--self-test')) {
  const mutations = [
    ['if (previous === file) { return; }', ''],
    ['previous?.snapshot?.release();', ''],
    ['position > index && position < next', 'position > index'],
    ['this.added(index, outcome.pending)', 'this.added(100, outcome.pending)'],
    ['!file || this.uploading', '!file'],
    ['this.files.delete(index);', ''],
    ['if (!current())', 'if (false)'],
    ['!this.disposed && !current()', 'false'],
    ['return !this.disposed;', 'return true;'],
    ['outcome?.retryable === true', 'true'],
    ['!this.disposed && outcome?.retryable === true', 'false'],
    ['this.files.clear();', ''],
    ['this.files.forEach((file: PickedFile): void => { file.snapshot?.release(); });', ''],
    ['if (outcome?.ok) {', 'if (outcome?.ok) { file.snapshot?.release();']
  ];
  for (const [from, to] of mutations) {
    const mutated = source.replace(from, to);
    assert.notEqual(mutated, source, '变异失效 ' + from);
    await assert.rejects(verify(mutated), assert.AssertionError, '未检出回归 ' + from);
  }
  const shellMutations = [
    ['owner() && !this.archiveSendBlocked()', '!this.archiveSendBlocked()'],
    ['this.attachmentAdded++;', ''],
    ['this.uploadRevision = this.hub.mobileAttachmentDraftRevision();', ''],
    ['this.uploadRevision === this.hub.mobileAttachmentDraftRevision()', 'true'],
    ['file.workspaceRoot === this.importRoot(false)', 'true'],
    ['retry && retry === this.uploadRetry', 'retry'],
    ['this.uploadRetry?.dispose();', ''],
    ['undefined, file, before);', 'undefined, file);']
  ];
  for (const [from, to] of shellMutations) {
    const mutated = methods.replace(from, to);
    assert.notEqual(mutated, methods, '变异失效 ' + from);
    await assert.rejects(verifyShell(mutated), assert.AssertionError, '未检出回归 ' + from);
  }
  console.log('PASS 手机附件重试自检，全部 ' + (mutations.length + shellMutations.length) + ' 项变异均已检出');
} else {
  console.log('PASS 手机附件重试顺序、身份、并发和快照所有权');
}
