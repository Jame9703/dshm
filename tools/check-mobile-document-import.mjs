#!/usr/bin/env node
/** 只执行导入函数与内存文件系统，不访问用户工作区或写入真实文件。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const src = readFileSync(new URL('../phone/src/main/ets/mobile/MobileDocumentImport.ets', import.meta.url), 'utf8');
const id = '29a9911a-15be-4456-9590-bec65d25c622';
const root = '/storage/work/demo';
const resultName = 'DSHM-' + id + '.pdf';
const destination = root + '/' + resultName;
const sample = { name: '不带入工作区的文件名.PDF', bytes: 5, outcome: 'picked', base64: 'AQIDBAU=' };

function compile(source) {
  const code = source.replace(/^import .*;$/gm, '').replaceAll('export ', '');
  assert.doesNotMatch(code, /mkdir|chmod|fileAccess|persistPermission|rename|copyFile|TRUNC|\/proc\/|hilog|console\./);
  return stripTypeScriptTypes(code) + '\n({ importableDocument, importDocumentCopy })';
}

function create(code, fault = '') {
  const opened = [], deleted = [], closed = [];
  const actions = [];
  let current = true;
  let parent = 3n;
  const stat = (kind, ino, size = 0, dev = 1) => ({
    dev, ino, size, nlink: 1,
    isFile: () => kind === 'file', isDirectory: () => kind === 'dir', isSymbolicLink: () => kind === 'link'
  });
  let entry = fault === 'exists' ? stat('file', 7n, 11) : undefined;
  const original = entry;
  let targetPath = destination;
  let decoded;
  let passedThrough = false;
  let owned;
  const fake = {
    OpenMode: { WRITE_ONLY: 1, CREATE: 0o100, NOFOLLOW: 0o400000 },
    lstatSync(path) {
      if (path === '/storage') return stat('dir', 1n);
      if (path === '/storage/work') return stat(fault === 'ancestor-link' ? 'link' : 'dir', 2n);
      if (path === root) return stat(fault === 'leaf-link' ? 'link' : 'dir', parent);
      if (path === targetPath && entry) return entry;
      throw Error('cannot access');
    },
    openSync(path, flags, mode) {
      targetPath = path;
      opened.push({ path, flags, mode });
      if (fault === 'readonly') throw Error('access denied');
      if (entry && (flags & 0o200)) throw Error('exists');
      if (fault === 'not-empty') {
        entry = owned = stat('file', 4n, 8);
      } else {
        entry = owned = stat('file', 4n);
      }
      if (fault === 'parent-after-open') parent++;
      if (fault === 'hardlink') entry.nlink++;
      return 8;
    },
    statSync(fd) { assert.equal(fd, 8); return owned; },
    fstatSync(fd) { return fake.statSync(fd); },
    async write(fd, data) {
      assert.equal(fd, 8);
      passedThrough = data === decoded;
      actions.push(['write', ...new Uint8Array(data)]);
      if (fault === 'write-error' || fault === 'cannot-delete') throw Error('I/O');
      owned.size = fault === 'short' ? 3 : 5;
      if (fault === 'switched-write') current = false;
      return owned.size;
    },
    async fsync(fd) {
      assert.equal(fd, 8);
      actions.push(['sync']);
      if (fault === 'sync-error') throw Error('I/O');
      if (fault === 'switched-sync') current = false;
      if (fault === 'truncated') owned.size--;
      if (fault === 'replaced') entry = stat('file', 5n, 5);
      if (fault === 'device') entry = stat('file', 4n, 5, 2);
      if (fault === 'symlink') entry = stat('link', 4n, 5);
      if (fault === 'parent') parent++;
      if (fault === 'new-link') owned.nlink++;
      if (fault === 'cleanup-replaced') {
        current = false;
        entry = stat('file', 6n);
      }
    },
    unlinkSync(path) {
      deleted.push(path);
      if (fault === 'cannot-delete') throw Error('access denied');
      entry = undefined;
    },
    closeSync(fd) { closed.push(fd); }
  };
  const api = runInNewContext(code, {
    fs: fake, fileIO: fake, ArrayBuffer, Uint8Array, MAX_ATTACHMENT_BYTES: 16 * 1024 * 1024, PickOutcome: { PICKED: 'picked' },
    util: {
      generateRandomUUID: () => id,
      Base64Helper: class {
        async decode(source) {
          if (fault === 'switched-decode') current = false;
          if (fault === 'parent-decode') parent++;
          if (fault === 'decode-error') throw Error('bad input');
          if (fault === 'wrong-size') return new Uint8Array(2);
          const data = Buffer.from(source, 'base64');
          if (fault === 'exact-buffer') {
            const result = Uint8Array.from(data);
            decoded = result.buffer;
            return result;
          }
          // 验证只写入视图的确切内容，不把底层共享缓冲区的其它字节带到目标文件。
          return Uint8Array.from([0, ...data, 0]).subarray(1, 1 + data.length);
        }
      }
    }
  });
  return { ...api, opened, deleted, closed, actions, original, entry: () => entry, passedThrough: () => passedThrough,
    run: (path = root, input = sample) => api.importDocumentCopy(path, input, () => current) };
}

async function verify(source) {
  const code = compile(source);
  const ok = create(code);
  for (const ext of ['Pdf', 'xlsx', 'DOCX', 'pptX', 'CsV', 'TSV', 'doc', 'DOC', 'Doc', 'ppt', 'PPT', 'Ppt']) {
    assert.equal(ok.importableDocument('test.' + ext), true);
  }
  for (const name of ['.csv', '../x.tsv', 'abc.csv.exe', '.pdf', '', 'a.pdf.exe', 'a.xls', 'a.doc.exe', 'a.DOC.EXE',
    'a.docm', 'a.doc.', 'a.doc2', 'a.doc/x', 'a.do', 'a.document', 'a.ppt.exe', 'a.PPT.EXE', 'a.pptm', 'a.ppt.',
    'a.ppt2', 'a.pt', 'a.presentation', 'a.PDF ', '../a.pdf', 'a\\x.pdf', 'a\0x.pdf']) {
    assert.equal(ok.importableDocument(name), false, '文件名 ' + name);
    assert.equal(await ok.run(root, { ...sample, name }), '');
  }
  for (const path of ['', '/', 'relative', '../demo', '/storage/work/../demo', '/storage/./demo', '//storage',
    '/storage//work', '/storage/%2e%2e/work', '/storage\\..\\demo', 'file:///storage/work/demo', '/storage/\0/demo']) {
    assert.equal(await ok.run(path), '');
  }
  for (const invalid of [{ outcome: 'failed' }, { bytes: 0 }, { bytes: -1 }, { bytes: 16 * 1024 * 1024 + 1 },
    { base64: 'AQ==' }]) assert.equal(await ok.run(root, { ...sample, ...invalid }), '');
  assert.equal(await ok.importDocumentCopy(root, sample, () => false), '');
  assert.equal(ok.opened.length, 0);
  for (const [input, ext] of [['报告.DOC', '.doc'], ['幻灯片.Ppt', '.ppt'], ['混合.DoC', '.doc']]) {
    const c = create(code);
    assert.equal(c.importableDocument(input), true, input);
    assert.equal(await c.importDocumentCopy(root, { ...sample, name: input }, () => false), '', input);
    assert.equal(c.opened.length, 0, input);
    const copy = 'DSHM-' + id + ext;
    assert.equal(await c.run(root, { ...sample, name: input }), copy, input);
    assert.deepEqual(c.opened.map((o) => o.path), [root + '/' + copy], input);
  }
  assert.equal(await ok.run(), resultName);
  assert.deepEqual(ok.opened, [{ path: destination, flags: 1 | 0o100 | 0o200 | 0o400000, mode: 0o600 }]);
  assert.deepEqual(ok.actions, [['write', 1, 2, 3, 4, 5], ['sync']]);
  assert.deepEqual(ok.closed, [8]);
  assert.deepEqual(ok.deleted, []);
  const direct = create(code, 'exact-buffer');
  assert.equal(await direct.run(), resultName);
  assert.equal(direct.passedThrough(), true, '完整 ArrayBuffer 直接传递');
  const failedCleanup = create(code, 'cannot-delete');
  assert.equal(await failedCleanup.run(), '');
  assert.deepEqual(failedCleanup.deleted, [destination]);
  assert.deepEqual(failedCleanup.closed, [8]);
  for (const fault of ['ancestor-link', 'leaf-link', 'switched-decode', 'parent-decode', 'decode-error', 'wrong-size']) {
    const f = create(code, fault);
    assert.equal(await f.run(), '', fault);
    assert.equal(f.opened.length, 0, fault);
  }
  for (const fault of ['exists', 'readonly']) {
    const f = create(code, fault);
    assert.equal(await f.run(), '', fault);
    assert.equal(f.entry(), f.original, fault);
    assert.deepEqual(f.deleted, []);
    assert.deepEqual(f.closed, []);
  }
  for (const fault of ['short', 'write-error', 'switched-write', 'switched-sync', 'sync-error', 'truncated']) {
    const f = create(code, fault);
    assert.equal(await f.run(), '', fault);
    assert.deepEqual(f.deleted, [destination], fault);
    assert.equal(f.entry(), undefined, fault);
    assert.deepEqual(f.closed, [8]);
  }
  for (const fault of ['not-empty', 'hardlink', 'parent-after-open', 'parent', 'replaced', 'device', 'symlink',
    'new-link', 'cleanup-replaced']) {
    const f = create(code, fault);
    assert.equal(await f.run(), '', fault);
    assert.deepEqual(f.deleted, [], fault);
    if (['not-empty', 'hardlink', 'parent-after-open'].includes(fault)) assert.deepEqual(f.actions, [], fault);
    assert.deepEqual(f.closed, [8]);
  }
}

await verify(src);
if (process.argv.includes('--self-test')) {
  for (const [from, to] of [
    ['| 0o200 |', '| 0 |'], [' | fs.OpenMode.NOFOLLOW', ''], ['0o600', '0o666'],
    ['workspaceIdentity(path) !== workspace', 'false'], ['origin.dev === named.dev', 'true'],
    ['entry.isSymbolicLink() || !entry.isFile()', 'false'], ['origin.nlink === 1 && named.nlink === 1', 'true'],
    ['written !== bytes.byteLength', 'false'], ['if (!current() || !ownsImport', 'if (!ownsImport'],
    ['owned && !committed && ownsImport(path, workspace, target, fd)', 'owned && !committed'],
    ['new Uint8Array(buffer).set(bytes);', ''], ['backing instanceof ArrayBuffer', 'false']
  ]) {
    const mutated = src.replace(from, to);
    assert.notEqual(mutated, src, '无效变异 ' + from);
    await assert.rejects(verify(mutated), assert.AssertionError, '未检出回归 ' + from);
  }
}
console.log('PASS 文档工作区导入、排他创建、原始字节、切换取消与替换保护');
