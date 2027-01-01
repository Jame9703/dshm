#!/usr/bin/env node
/**
 * 门禁：离线工作区文件检索 tools/lib/workspace-search-local.mjs 的行为。
 *
 * 做法：在系统临时目录里搭一个独立目录，把 tools/lib 下的两个实现临时复制成
 * dshm-workspace-search-local.mjs / dshm-workspace-ignore.mjs，并从 .52 的
 * node_modules 复制 picomatch 依赖到临时 node_modules；不修改 .52 目录，结束后清理。
 * 用例全部基于脚本自己创建的合成文件，直接按 .52 search.ts 的 SearchSpec 契约调用
 * searchLocalWorkspace(spec, signal)。
 *
 * 用法：node tools/check-workspace-search-local.mjs [--self-test]
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = resolve(import.meta.dirname, '..');
const SRC_LIBS = ['workspace-search-local.mjs', 'workspace-ignore.mjs'];
const CORE = join(ROOT, 'dist/core/work/dsh-core-0.3.0-rc.5+dshm.52');
const PICOMATCH = join(CORE, 'node_modules', 'picomatch');
const SELF_TEST = process.argv.includes('--self-test');

function invariant(ok, message) {
  if (!ok) throw new Error(message);
}

function writeFile(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

function baseSpec(cwd, query, overrides = {}) {
  return {
    cwd,
    query,
    excludedPaths: [],
    includeHidden: false,
    respectGitignore: true,
    maxResults: 100,
    maxEntries: 1000,
    graceMs: 100,
    timeoutMs: 10000,
    stderrMaxBytes: 4096,
    ...overrides,
  };
}

async function settle(promise) {
  try {
    return { ok: true, value: await promise };
  } catch (error) {
    return { ok: false, error };
  }
}

function paths(result) {
  return result.matches.map((m) => m.path);
}

function assertShape(result, label) {
  invariant(result && Array.isArray(result.matches), label + ': 返回值必须包含 matches 数组');
  invariant(typeof result.truncated === 'boolean', label + ': truncated 必须是布尔值');
  invariant(typeof result.incomplete === 'boolean', label + ': incomplete 必须是布尔值');
  for (const match of result.matches) {
    invariant(typeof match.path === 'string' && match.path.length > 0, label + ': match.path 非法');
    invariant(!match.path.includes('\\') && !match.path.startsWith('/') && !match.path.startsWith('./'),
      label + ': 路径必须是 / 分隔的相对路径，实际为 ' + match.path);
    invariant(match.type === 'file' || match.type === 'directory', label + ': match.type 非法: ' + match.type);
  }
}

/** 构造一棵合成工作区，返回根目录与外部目录。 */
function buildWorkspace() {
  const base = mkdtempSync(join(tmpdir(), 'dshm-ws-check-'));
  const root = join(base, 'ws');
  const outside = join(base, 'outside');
  mkdirSync(root, { recursive: true });
  mkdirSync(outside, { recursive: true });

  // 中文同名文件 + 检索目录
  writeFile(join(root, 'docs', '说明.md'), '中文');
  writeFile(join(root, 'notes', '说明.md'), '中文');
  writeFile(join(root, 'src', 'Readme.MD'), 'case');
  writeFile(join(root, 'src', 'nested', 'alpha.txt'), 'a');
  writeFile(join(root, 'src', 'beta.txt'), 'b');
  writeFile(join(root, 'top.md'), 'top');
  mkdirSync(join(root, 'emptydir'), { recursive: true });

  // 隐藏
  writeFile(join(root, '.hidden.md'), 'h');
  writeFile(join(root, '.hiddendir', 'inside.md'), 'h');

  // 排除路径
  writeFile(join(root, 'secret.txt'), 's');
  writeFile(join(root, 'deep', 'secret.txt'), 's');
  writeFile(join(root, 'src', 'gen', 'generated.md'), 'g');

  // .gitignore / .ignore / 嵌套与取反
  writeFile(join(root, '.gitignore'), '*.log\n!keep.log\nignored-dir/\n');
  writeFile(join(root, 'a.log'), 'x');
  writeFile(join(root, 'keep.log'), 'x');
  writeFile(join(root, 'ignored-dir', 'in.md'), 'x');
  writeFile(join(root, '.ignore'), '*.tmp\n');
  writeFile(join(root, 'scratch.tmp'), 'x');
  writeFile(join(root, 'sub', '.gitignore'), '*.txt\n!keep.txt\n');
  writeFile(join(root, 'sub', 'drop.txt'), 'x');
  writeFile(join(root, 'sub', 'keep.txt'), 'x');
  writeFile(join(root, 'sub', 'plain.md'), 'x');

  // 忽略文件异常：过大的 .gitignore 与不可读的 .gitignore
  writeFile(join(root, 'huge', 'leak.txt'), 'secret');
  writeFile(join(root, 'huge', '.gitignore'), 'leak.txt\n' + 'x'.repeat(1024 * 1024 + 16) + '\n');
  writeFile(join(root, 'unreadable', 'leak.txt'), 'secret');
  writeFile(join(root, 'unreadable', '.gitignore'), 'leak.txt\n');
  try { chmodSync(join(root, 'unreadable', '.gitignore'), 0); } catch { /* Windows 可能忽略 */ }

  // 软链接越界
  writeFile(join(outside, 'outside-secret.md'), 'outside');
  try {
    symlinkSync(outside, join(root, 'escape'), process.platform === 'win32' ? 'junction' : 'dir');
  } catch { /* 无权限时跳过软链接断言 */ }

  // 批量文件用于上限/排序
  for (let i = 0; i < 6; i += 1) writeFile(join(root, 'many', 'item' + i + '.txt'), 'm');

  return { base, root, outside };
}

function buildSuite(searchLocalWorkspace) {
  const failures = [];
  const pass = [];
  async function test(name, fn) {
    try {
      await fn();
      pass.push(name);
    } catch (error) {
      failures.push(name + ': ' + (error instanceof Error ? error.message : String(error)));
    }
  }
  async function run(cwd, query, overrides, signal) {
    const result = await searchLocalWorkspace(baseSpec(cwd, query, overrides), signal ?? new AbortController().signal);
    assertShape(result, 'query=' + JSON.stringify(query));
    return result;
  }

  return { test, failures, pass, run };
}

async function executeSuite(searchLocalWorkspace, ws) {
  const { test, failures, pass, run } = buildSuite(searchLocalWorkspace);
  const { root } = ws;

  await test('中文同名文件', async () => {
    const result = await run(root, '说明');
    const found = paths(result).filter((p) => p.endsWith('说明.md')).sort();
    invariant(found.length === 2, '应命中两个同名中文文件，实际 ' + JSON.stringify(paths(result)));
    invariant(found[0] === 'docs/说明.md' && found[1] === 'notes/说明.md', '中文路径不正确: ' + JSON.stringify(found));
  });

  await test('检索目录（由文件推导，空目录不出现）', async () => {
    const docs = await run(root, 'docs');
    const types = docs.matches.filter((m) => m.path === 'docs');
    invariant(types.some((m) => m.type === 'directory'), 'docs 目录应可作为目录命中');
    invariant(!docs.matches.some(m => m.path === 'docs/说明.md'), '无斜线时只匹配名称');
    const files = await run(root, 'docs/');
    invariant(files.matches.some(m => m.type === 'file' && m.path === 'docs/说明.md'), '路径检索应命中 docs/说明.md');
    const empty = await run(root, 'emptydir');
    invariant(paths(empty).length === 0, '空目录不应命中: ' + JSON.stringify(paths(empty)));
    const derived = await run(root, 'nested');
    invariant(derived.matches.some((m) => m.path === 'src/nested' && m.type === 'directory'),
      '应由文件推导出 src/nested 目录');
  });

  await test('路径查询（含 / 时按根相对路径匹配）', async () => {
    const result = await run(root, 'src/');
    const found = paths(result);
    invariant(found.includes('src/alpha.txt') || found.includes('src/beta.txt'), '路径查询应命中 src 下文件: ' + JSON.stringify(found));
    invariant(found.includes('src/nested'), '路径查询应命中 src/nested: ' + JSON.stringify(found));
    invariant(!found.includes('docs/说明.md'), '路径查询不应误命中无关文件: ' + JSON.stringify(found));
  });

  await test('空与非法查询', async () => {
    for (const query of ['', '   ', '\u0000', '..']) {
      const outcome = await settle(searchLocalWorkspace(baseSpec(root, query), new AbortController().signal));
      if (outcome.ok) {
        assertShape(outcome.value, 'query=' + JSON.stringify(query));
        invariant(outcome.value.matches.length === 0, '非法查询不应返回结果: ' + JSON.stringify(query));
      } else {
        invariant(outcome.error instanceof Error, '非法查询应抛出 Error: ' + JSON.stringify(query));
      }
    }
  });

  await test('大小写不敏感', async () => {
    const upper = await run(root, 'README');
    invariant(paths(upper).includes('src/Readme.MD'), '大写查询应命中混合大小写文件: ' + JSON.stringify(paths(upper)));
    const lower = await run(root, 'readme.md');
    invariant(paths(lower).includes('src/Readme.MD'), '小写查询应命中混合大小写文件');
    const pathCase = await run(root, 'SRC/NESTED');
    invariant(paths(pathCase).includes('src/nested'), '路径查询应大小写不敏感');
  });

  await test('隐藏文件与目录', async () => {
    const hiddenOff = await run(root, '.hidden');
    invariant(paths(hiddenOff).length === 0, '默认不应命中隐藏项: ' + JSON.stringify(paths(hiddenOff)));
    const insideOff = await run(root, 'inside');
    invariant(paths(insideOff).length === 0, '默认不应进入隐藏目录: ' + JSON.stringify(paths(insideOff)));
    const hiddenOn = await run(root, 'hidden', { includeHidden: true });
    invariant(paths(hiddenOn).includes('.hidden.md'), 'includeHidden 应命中隐藏文件');
    const insideOn = await run(root, 'inside', { includeHidden: true });
    invariant(paths(insideOn).includes('.hiddendir/inside.md'), 'includeHidden 应进入隐藏目录');
  });

  await test('排除路径', async () => {
    const result = await run(root, 'secret', { excludedPaths: ['secret.txt'] });
    const found = paths(result);
    invariant(!found.some((p) => p.endsWith('secret.txt')), '按名称排除应在任意深度生效: ' + JSON.stringify(found));
    const byPath = await run(root, 'generated', { excludedPaths: ['src/gen'] });
    invariant(paths(byPath).length === 0, '按根相对路径排除应生效: ' + JSON.stringify(paths(byPath)));
  });

  await test('.gitignore 与 .ignore 规则', async () => {
    const logs = await run(root, 'log', { respectGitignore: true });
    const logNames = paths(logs).filter((p) => p.endsWith('.log')).sort();
    invariant(JSON.stringify(logNames) === JSON.stringify(['keep.log']), '根 .gitignore 的忽略与取反不正确: ' + JSON.stringify(logNames));
    const ignoredDir = await run(root, 'ignored-dir');
    invariant(!paths(ignoredDir).some((p) => p === 'ignored-dir' || p.startsWith('ignored-dir/')),
      '.gitignore 忽略目录不应泄漏: ' + JSON.stringify(paths(ignoredDir)));
    const tmp = await run(root, 'scratch', { respectGitignore: true });
    invariant(paths(tmp).length === 0, '.ignore 应忽略 *.tmp: ' + JSON.stringify(paths(tmp)));
    const noIgnore = await run(root, 'log', { respectGitignore: false });
    invariant(paths(noIgnore).includes('a.log'), 'respectGitignore=false 时应列出被忽略文件');
  });

  await test('嵌套 .gitignore 与取反', async () => {
    const result = await run(root, 'sub/');
    const found = paths(result);
    invariant(found.includes('sub/keep.txt'), '嵌套 .gitignore 的取反应命中 keep.txt: ' + JSON.stringify(found));
    invariant(found.includes('sub/plain.md'), '嵌套目录未被忽略的文件应命中: ' + JSON.stringify(found));
    invariant(!found.includes('sub/drop.txt'), '嵌套 .gitignore 应忽略 drop.txt: ' + JSON.stringify(found));
  });

  await test('不可读或过大的忽略文件不泄漏', async () => {
    const huge = await run(root, 'leak', { respectGitignore: true });
    invariant(!paths(huge).some((p) => p.endsWith('leak.txt')), '超大 .gitignore 不应泄漏被忽略文件: ' + JSON.stringify(paths(huge)));
    const unreadable = await run(root, 'leak', { respectGitignore: true });
    invariant(!paths(unreadable).some((p) => p.endsWith('leak.txt')), '不可读 .gitignore 不应泄漏被忽略文件: ' + JSON.stringify(paths(unreadable)));
  });

  await test('软链接越界', async () => {
    if (!existsSync(join(root, 'escape'))) return;
    const result = await run(root, 'outside');
    invariant(paths(result).length === 0, '不应通过越界软链接列出外部文件: ' + JSON.stringify(paths(result)));
    const all = await run(root, 'escape');
    invariant(!paths(all).some((p) => p.startsWith('escape/')), '不应遍历越界软链接目录: ' + JSON.stringify(paths(all)));
  });

  await test('最大结果截断', async () => {
    const result = await run(root, 'many/', { maxResults: 2 });
    invariant(result.matches.length === 2, 'maxResults 应限制返回数量，实际 ' + result.matches.length);
    invariant(result.truncated === true, '超出 maxResults 时 truncated 应为 true');
    const exact = await run(root, 'item0', { maxResults: 10 });
    invariant(exact.truncated === false, '未超出 maxResults 时 truncated 应为 false');
  });

  await test('扫描上限与浅层优先排序', async () => {
    const result = await run(root, 'item', { maxEntries: 2, maxResults: 100 });
    const files = result.matches.filter((m) => m.type === 'file' && m.path.startsWith('many/'));
    invariant(files.length <= 2, 'maxEntries 应限制参与扫描的文件数，实际 ' + files.length);
    invariant(result.incomplete === true, '文件数超过 maxEntries 时 incomplete 应为 true');
    const sorted = await run(root, '.');
    const depth = (p) => p.split('/').length;
    for (let i = 1; i < sorted.matches.length; i += 1) {
      invariant(depth(sorted.matches[i - 1].path) <= depth(sorted.matches[i].path),
        '结果应按深度浅层优先排序: ' + JSON.stringify(paths(sorted)));
    }
  });

  await test('取消保留原始原因', async () => {
    const controller = new AbortController();
    const reason = new Error('check-cancel-reason');
    controller.abort(reason);
    const outcome = await settle(searchLocalWorkspace(baseSpec(root, 'item'), controller.signal));
    invariant(!outcome.ok, '已取消的信号必须拒绝');
    invariant(outcome.error === reason, '取消拒绝必须保留 signal.reason，实际 ' + String(outcome.error));
    const pre = new AbortController();
    pre.abort(reason);
    const late = await settle(searchLocalWorkspace(baseSpec(root, 'item'), pre.signal));
    invariant(!late.ok || late.value.matches.length === 0, '取消后不应返回匹配项');
  });

  return { failures, pass };
}

async function loadSearchFunction(tmpDir) {
  for (const name of SRC_LIBS) {
    const source = join(ROOT, 'tools', 'lib', name);
    invariant(existsSync(source), '缺少实现文件: tools/lib/' + name);
    writeFileSync(join(tmpDir, 'dshm-' + name), readFileSync(source));
  }
  invariant(existsSync(PICOMATCH), '缺少 .52 picomatch 依赖: ' + PICOMATCH);
  const dest = join(tmpDir, 'node_modules', 'picomatch');
  cpSync(PICOMATCH, dest, {recursive:true});
  const entry = join(tmpDir, 'dshm-workspace-search-local.mjs');
  const mod = await import(pathToFileURL(entry).href + '?t=' + Date.now());
  invariant(typeof mod.searchLocalWorkspace === 'function', 'workspace-search-local.mjs 必须导出 searchLocalWorkspace');
  return mod.searchLocalWorkspace;
}

function mutant(fn, kind) {
  return async function mutated(spec, signal) {
    if (kind === 'ignore-cancel') {
      signal?.throwIfAborted;
      if (signal?.aborted) return { matches: [], truncated: false, incomplete: false };
      return fn(spec, signal);
    }
    const result = await fn(spec, signal);
    if (kind === 'drop-truncated') return { ...result, truncated: false };
    if (kind === 'leak-hidden') {
      if (spec.query.toLowerCase().includes('hidden') && !spec.includeHidden) {
        return { ...result, matches: [...result.matches, { path: '.hidden.md', type: 'file' }] };
      }
      return result;
    }
    if (kind === 'break-sort') {
      return { ...result, matches: [...result.matches].sort((a, b) => b.path.localeCompare(a.path)) };
    }
    return result;
  };
}

async function main() {
  const tmpDir = mkdtempSync(join(tmpdir(), 'dshm-ws-test-'));
  const ws = { base: undefined, root: undefined };
  try {
    const searchLocalWorkspace = await loadSearchFunction(tmpDir);
    const built = buildWorkspace();
    ws.base = built.base;
    ws.root = built.root;

    const { failures, pass } = await executeSuite(searchLocalWorkspace, built);
    for (const name of pass) console.log('ok   ' + name);
    for (const message of failures) console.log('FAIL ' + message);
    if (failures.length > 0) {
      throw new Error('工作区本地检索用例失败 ' + failures.length + ' 项');
    }
    console.log('OK 工作区本地检索：' + pass.length + ' 项行为用例全部通过');

    if (SELF_TEST) {
      const mutants = ['ignore-cancel', 'drop-truncated', 'leak-hidden', 'break-sort'];
      for (const kind of mutants) {
        const outcome = await executeSuite(mutant(searchLocalWorkspace, kind), built);
        invariant(outcome.failures.length > 0, '自测变异未被用例杀死: ' + kind);
        console.log('ok   变异被杀死: ' + kind + '（失败 ' + outcome.failures.length + ' 项）');
      }
      console.log('OK 自测：' + mutants.length + ' 个有效变异均被用例捕获');
    }
  } finally {
    if (ws.base) rmSync(ws.base, { recursive: true, force: true });
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
