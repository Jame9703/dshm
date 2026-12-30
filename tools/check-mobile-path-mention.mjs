#!/usr/bin/env node
/** MobilePathMention 纯函数 VM 合同检查（仅离线 vm，无 UI/设备/文件写入；--self-test 变异检错）。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const LINKS = 'phone/src/main/ets/mobile/MobileFileLink.ets';
const TARGET = 'phone/src/main/ets/mobile/MobilePathMention.ets';
const read = (file) => readFileSync(ROOT + file, 'utf8');
const strip = (src) => src.replace(/\r\n?/g, '\n')
  .replace(/import\s+type\s+[\s\S]*?from\s*['"][^'"]+['"]\s*;?/g, '')
  .replace(/import\s*\{[\s\S]*?\}\s*from\s*['"][^'"]+['"]\s*;?/g, '')
  .replace(/^\s*export\s+/gm, '');

function loadWorkspaceFile() {
  const code = strip(read(LINKS));
  const api = runInNewContext(stripTypeScriptTypes(code) + '\n;({ workspaceFile })', {}, { timeout: 15000 });
  assert.equal(typeof api.workspaceFile, 'function', 'workspaceFile 未能载入');
  return api.workspaceFile;
}

function loadMention(source, workspaceFile) {
  assert.match(source,/export function pathMentions\(/);
  const code = strip(read('phone/src/main/ets/mobile/MobileReferenceText.ets').split('@Component')[0])+'\n'+strip(source);
  const api = runInNewContext(stripTypeScriptTypes(code) + '\n;({ pathMentions })', { workspaceFile }, { timeout: 15000 });
  assert.equal(typeof api.pathMentions, 'function', 'pathMentions 未能导出为函数');
  return api.pathMentions;
}

const KEYS = ['end', 'folder', 'path', 'start'];
function checkShape(list, text, label) {
  assert.ok(Array.isArray(list), label + '：必须返回数组');
  assert.ok(list.length <= 12, label + '：最多 12 条');
  let prev = 0;
  for (const m of list) {
    assert.ok(m && typeof m === 'object' && !Array.isArray(m), label + '：条目必须是对象');
    assert.deepEqual(Object.keys(m).sort(), KEYS, label + '：字段必须为 start/end/path/folder');
    assert.ok(Number.isSafeInteger(m.start) && Number.isSafeInteger(m.end), label + '：start/end 必须为整数');
    assert.ok(m.start >= prev && m.end > m.start && m.end <= text.length, label + '：范围必须有序且有效');
    prev = m.end;
    assert.equal(typeof m.path, 'string', label + '：path 必须是字符串');
    assert.equal(typeof m.folder, 'boolean', label + '：folder 必须是布尔');
    assert.ok(m.path.length > 0 && !m.path.startsWith('/') && !m.path.endsWith('/'), label + '：path 必须是去尾斜杠的相对路径');
    assert.ok(!/(^|\/)\.\.?(\/|$)/.test(m.path) && !m.path.includes('\\') && !m.path.includes('//'), label + '：path 必须为安全相对路径');
    assert.ok(text.slice(m.start, m.end).includes(m.path), label + '：范围必须覆盖提到路径');
  }
  return list;
}

function runSuite(pathMentions) {
  const root = '/repo';
  const call = (text, labels = []) => Array.from(pathMentions(text, root, labels));
  const norm = (list, text, label) => checkShape(list, text, label).map((m) => ({ path: m.path, folder: m.folder }));

  {
    const text = '看 @src/a.ts 和 @docs/ 以及 @"my docs/a b.md" 谢谢';
    const got = norm(call(text), text, '基础');
    assert.deepEqual(got, [
      { path: 'src/a.ts', folder: false },
      { path: 'docs', folder: true },
      { path: 'my docs/a b.md', folder: false }
    ], '基础 @路径/目录/引号空格');
    const starts = checkShape(call(text), text, '基础').map((m) => m.start);
    assert.deepEqual(starts, [2, 14, 24], '范围起点应指向原文本中的提及');
  }
  {
    const text = '@src/a.ts, @src/b.ts. @src/c.ts。 @src/d.ts!';
    assert.deepEqual(norm(call(text), text, '标点'), [
      { path: 'src/a.ts', folder: false },
      { path: 'src/b.ts', folder: false },
      { path: 'src/c.ts', folder: false },
      { path: 'src/d.ts', folder: false }
    ], '应剥离常见中英文标点');
  }
  {
    const text = '@docs/sub/ @"my docs/"';
    assert.deepEqual(norm(call(text), text, '目录'), [
      { path: 'docs/sub', folder: true },
      { path: 'my docs', folder: true }
    ], '目录提及应去掉尾 / 并标记 folder');
  }
  {
    const text = '重复 @src/a.ts 与 @src/a.ts';
    const list = checkShape(call(text), text, '重复');
    assert.equal(list.length, 2, '重复提及应保留两条');
    assert.deepEqual(list.map((m) => m.path), ['src/a.ts', 'src/a.ts'], '重复提及路径一致');
    assert.ok(list[0].start !== list[1].start, '重复提及范围应不同');
  }
  {
    const text = '@../secret @a/../b @bad%20x @/etc/passwd @~/home @a//b @ spaced';
    assert.deepEqual(call(text), [], '无效路径必须忽略');
  }
  {
    const text = '@src/a.ts @src/b.ts @alice';
    assert.deepEqual(norm(call(text, ['src/a.ts', '@alice', 'alice']), text, '标签冲突'), [
      { path: 'src/b.ts', folder: false }
    ], '会话标签冲突的提及必须跳过');
  }
  {
    const many = Array.from({ length: 16 }, (_, i) => '@f' + i + '.ts').join(' ');
    const list = checkShape(call(many), many, '上限');
    assert.equal(list.length, 12, '超过 12 条只保留前 12 条');
    assert.equal(list[0].path, 'f0.ts', '保留顺序从头开始');
    assert.equal(list[11].path, 'f11.ts', '第 12 条应保留');
  }
  {
    const prefix = 'a'.repeat(32768 - 6);
    const atLimit = prefix + ' @x.ts';
    assert.equal(atLimit.length, 32768, '边界夹具长度');
    const ok = checkShape(call(atLimit), atLimit, '32k 边界');
    assert.equal(ok.length, 1, '恰好 32k 应处理');
    assert.equal(ok[0].path, 'x.ts', '32k 边界路径');
    const over = 'a' + atLimit;
    assert.equal(over.length, 32769, '超限夹具长度');
    assert.deepEqual(call(over), [], '超过 32k 不处理');
  }
  {
    assert.deepEqual(call('mail@example.org test(@file) @"no end'), []);
    assert.deepEqual(call('@https://example.org @file:///tmp/x @/other/x'), []);
    assert.equal(call('@/repo/reports/one.md')[0].path, 'reports/one.md');
    const text = 'no mention here';
    assert.deepEqual(call(text), [], '无提及时为空数组');
  }
}

function mutateAndExpectFail(source, workspaceFile, replacements, label) {
  let mutated = source;
  for (const [re, to] of replacements) {
    assert.match(mutated, re, 'self-test 未找到变异点：' + label);
    mutated = mutated.replace(re, to);
  }
  assert.throws(() => runSuite(loadMention(mutated, workspaceFile)), assert.AssertionError, label);
}

const workspaceFile = loadWorkspaceFile();
const source = read(TARGET);
const pathMentions = loadMention(source, workspaceFile);
runSuite(pathMentions);

if (process.argv.includes('--self-test')) {
  mutateAndExpectFail(source, workspaceFile, [[/MAX_MENTIONS: number = 12/, 'MAX_MENTIONS: number = 13']], '上限 12');
  mutateAndExpectFail(source, workspaceFile, [[/\b32768\b/, '32767']], '32k 限制');
  mutateAndExpectFail(source, workspaceFile, [[/export\s+/g, '']], '导出检查');
  console.log('check-mobile-path-mention self-test ok');
} else {
  console.log('check-mobile-path-mention ok');
}
