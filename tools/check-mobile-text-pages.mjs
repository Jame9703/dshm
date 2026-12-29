#!/usr/bin/env node
/**
 * 手机端大型文本附件按行分页索引检查（离线、Node 隔离执行）。
 * 仅读取 phone/src/main/ets/mobile/MobileTextPages.ets，用 stripTypeScriptTypes +
 * runInNewContext 真实载入 @Concurrent export function indexTextPages(bytes: ArrayBuffer)。
 * ArkTS @kit.ArkTS 的 util.TextDecoder 与 taskpool.Task.isCanceled 使用确定性 mock。
 * 用法：node tools/check-mobile-text-pages.mjs [--self-test]
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const TARGET = 'phone/src/main/ets/mobile/MobileTextPages.ets';
const MAX_BYTES = 16 * 1024 * 1024;
const PAGE_BYTES = 128 * 1024;
const PAGE_LINES = 1000;

function prepareSource(source) {
  const text = source.replace(/\r\n?/g, '\n');
  assert.match(text, /@Concurrent\b/, '缺少 @Concurrent 装饰器');
  assert.match(text,
    /export\s+function\s+indexTextPages\s*\(\s*bytes\s*:\s*ArrayBuffer\s*\)\s*:\s*string\b/,
    '缺少契约签名 export function indexTextPages(bytes: ArrayBuffer): string');
  let prepared = text.replace(
    /import\s*\{([\s\S]*?)\}\s*from\s*['"]@kit\.ArkTS['"][ \t]*;?/g,
    (_all, names) => {
      const fields = names.split(',').map((name) => name.trim()).filter(Boolean).map((name) => {
        const match = name.match(/^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/);
        assert.ok(match, '无法解析的 @kit.ArkTS 导入项：' + name);
        return match[2] ? match[1] + ': ' + match[2] : match[1];
      });
      return 'const { ' + fields.join(', ') + ' } = __arkts;\n';
    });
  prepared = prepared.replace(
    /import\s*\*\s*as\s+([A-Za-z_$][\w$]*)\s+from\s*['"]@kit\.ArkTS['"][ \t]*;?/g,
    (_all, name) => 'const ' + name + ' = __arkts;\n');
  prepared = prepared.replace(/@Concurrent\b/g, '');
  prepared = prepared.replace(/^[ \t]*export\s+/gm, '');
  return prepared;
}

function loadImplementation(source) {
  const code = stripTypeScriptTypes(prepareSource(source));
  const state = { canceled: false, isCanceledCalls: 0, decoderCreates: 0, decodeCalls: 0 };

  class MockTextDecoder {
    static create(encoding = 'utf-8', options = {}) {
      state.decoderCreates++;
      const decoder = new TextDecoder(encoding, options);
      const decode = (input, decodeOptions) => {
        state.decodeCalls++;
        const optionsForDecode = decodeOptions && typeof decodeOptions.stream === 'boolean'
          ? { stream: decodeOptions.stream } : undefined;
        return decoder.decode(input, optionsForDecode);
      };
      return { decodeToString: decode, decodeWithStream: decode };
    }
  }

  const taskpool = {
    Task: {
      isCanceled() {
        state.isCanceledCalls++;
        return state.canceled;
      }
    }
  };
  const arkts = { util: { TextDecoder: MockTextDecoder }, taskpool };
  const sandbox = {
    __arkts: arkts,
    util: arkts.util,
    taskpool,
    ArrayBuffer,
    Uint8Array,
    DataView
  };
  const api = runInNewContext(code + '\n;({ indexTextPages })', sandbox, { timeout: 15000 });
  assert.equal(typeof api.indexTextPages, 'function', 'indexTextPages 未能载入为函数');
  return { call: (bytes) => api.indexTextPages(bytes), state };
}

function toArrayBuffer(input) {
  if (input instanceof ArrayBuffer) return input;
  const data = typeof input === 'string' ? Buffer.from(input, 'utf8') : Buffer.from(input);
  const buffer = new ArrayBuffer(data.length);
  new Uint8Array(buffer).set(data);
  return buffer;
}

let cachedFixtures;
function fixtures() {
  if (cachedFixtures) return cachedFixtures;
  const data = Buffer.allocUnsafe(MAX_BYTES);
  for (let offset = 0; offset < MAX_BYTES; offset += PAGE_BYTES) {
    data.fill(0x78, offset, offset + PAGE_BYTES - 1);
    data[offset + PAGE_BYTES - 1] = 0x0a;
  }
  const maxBuffer = toArrayBuffer(data);
  const maxPages = Array.from({ length: MAX_BYTES / PAGE_BYTES }, (_value, index) => ({
    start: index * PAGE_BYTES,
    end: (index + 1) * PAGE_BYTES,
    line: index + 1
  }));
  const overBuffer = new ArrayBuffer(MAX_BYTES + 1);
  new Uint8Array(overBuffer).fill(0x61);
  cachedFixtures = { maxBuffer, maxPages, overBuffer };
  return cachedFixtures;
}

function parsePages(result, label) {
  assert.equal(typeof result, 'string', label + '：返回类型必须是 string');
  let pages;
  try {
    pages = JSON.parse(result);
  } catch (_error) {
    assert.fail(label + '：正常结果必须是 JSON.stringify 生成的数组，实际为 ' + JSON.stringify(result.slice(0, 120)));
  }
  assert.ok(Array.isArray(pages), label + '：正常结果必须是 JSON 数组');
  for (let index = 0; index < pages.length; index++) {
    const page = pages[index];
    assert.ok(page !== null && typeof page === 'object' && !Array.isArray(page),
      label + '：页 ' + index + ' 必须是对象');
    assert.deepEqual(Object.keys(page).sort(), ['end', 'line', 'start'],
      label + '：页 ' + index + ' 只能包含 start/end/line');
    for (const key of ['start', 'end', 'line']) {
      assert.ok(Number.isSafeInteger(page[key]), label + '：页 ' + index + ' 的 ' + key + ' 必须是整数');
    }
  }
  return pages;
}

function assertCoverage(pages, byteLength, label) {
  assert.ok(pages.length > 0, label + '：应至少有一页');
  let cursor = 0;
  let previousLine = 0;
  for (let index = 0; index < pages.length; index++) {
    const page = pages[index];
    assert.equal(page.start, cursor, label + '：页起点必须连续覆盖原始字节');
    assert.ok(page.end > page.start && page.end <= byteLength, label + '：页 byte 区间必须非空且在文件内');
    assert.ok(page.line >= 1 && page.line > previousLine, label + '：line 必须从 1 起且递增');
    if (index === 0) assert.equal(page.line, 1, label + '：首页 line 必须为 1');
    cursor = page.end;
    previousLine = page.line;
  }
  assert.equal(cursor, byteLength, label + '：末页必须精确覆盖文件尾');
}

function verifyCall(call, state) {
  state.canceled = false;

  const expectPages = (input, expected, label, checkCoverageOnly = false) => {
    const buffer = input instanceof ArrayBuffer ? input : toArrayBuffer(input);
    const pages = parsePages(call(buffer), label);
    if (!checkCoverageOnly) assert.deepEqual(pages, expected, label);
    assertCoverage(pages, buffer.byteLength, label);
    return pages;
  };
  const expectEmpty = (input, label) => {
    const buffer = input instanceof ArrayBuffer ? input : toArrayBuffer(input);
    assert.equal(call(buffer), '', label);
  };
  const expectLong = (input, label) => {
    const buffer = input instanceof ArrayBuffer ? input : toArrayBuffer(input);
    assert.equal(call(buffer), 'long', label);
  };

  // 基本整行分页、原样保留换行、原始字节偏移、尾部换行无空页。
  expectPages('a\nb\nc\n', [{ start: 0, end: 6, line: 1 }], '折行与尾 LF 应为一页且无空页');
  expectPages('a\r\nb\nc', [{ start: 0, end: 6, line: 1 }], 'CRLF/LF 混合整行保留');
  expectPages('one\ntwo', [{ start: 0, end: 7, line: 1 }], '无尾换行整行页');
  expectPages('a\tb\n', [{ start: 0, end: 4, line: 1 }], 'tab 允许且保留');
  expectPages('\n', [{ start: 0, end: 1, line: 1 }], '单个空行是有效一行');
  expectPages('\n\n', [{ start: 0, end: 2, line: 1 }], '连续空行不产生尾部空页');
  expectPages('甲\r\n乙😀\n丙', [{ start: 0, end: 16, line: 1 }], 'UTF-8 原始字节长度');
  expectPages('a\rb\n', null, '单独 CR 属于允许控制字符', true);

  // 空文件、非法 UTF-8、禁止的 C0/C1 控制字符。
  expectEmpty(new ArrayBuffer(0), '空文件必须返回空字符串');
  for (const [name, bytes] of [
    ['孤立续字节', Buffer.from([0x80])],
    ['截断三字节序列', Buffer.from([0xe4, 0xb8])],
    ['过长编码', Buffer.from([0xc0, 0xaf])],
    ['UTF-16 代理区', Buffer.from([0xed, 0xa0, 0x80])],
    ['超出 Unicode 上界', Buffer.from([0xf4, 0x90, 0x80, 0x80])],
    ['正文后的非法字节', Buffer.concat([Buffer.from('ok\n', 'utf8'), Buffer.from([0xff])])]
  ]) {
    expectEmpty(bytes, '非法 UTF-8（' + name + '）必须返回空字符串');
  }
  for (const codePoint of [0x00, 0x01, 0x08, 0x0b, 0x0c, 0x0e, 0x1f, 0x80, 0x85, 0x9f]) {
    const label = 'U+' + codePoint.toString(16).toUpperCase().padStart(4, '0');
    expectEmpty('a' + String.fromCharCode(codePoint) + 'b\n', '禁止的 C0/C1 控制字符 ' + label + ' 必须返回空字符串');
  }

  // 每页最多 1000 行（含空行与 CRLF 只计一行），下一行从第 1001 行起。
  expectPages('x\n'.repeat(PAGE_LINES), [{ start: 0, end: 2000, line: 1 }], '恰好 1000 行单页');
  expectPages('x\n'.repeat(PAGE_LINES) + 'y\n',
    [{ start: 0, end: 2000, line: 1 }, { start: 2000, end: 2002, line: 1001 }], '第 1001 行另起页');
  expectPages('x\n'.repeat(PAGE_LINES * 2) + 'y',
    [{ start: 0, end: 2000, line: 1 }, { start: 2000, end: 4000, line: 1001 },
      { start: 4000, end: 4001, line: 2001 }], '连续多页 line 递增');
  expectPages('a\r\n'.repeat(PAGE_LINES) + 'b\r\n',
    [{ start: 0, end: 3000, line: 1 }, { start: 3000, end: 3003, line: 1001 }], 'CRLF 计一行且不可拆');
  expectPages('a\n'.repeat(PAGE_LINES - 1) + '\r\n' + 'b\n',
    [{ start: 0, end: 2000, line: 1 }, { start: 2000, end: 2002, line: 1001 }], 'CRLF 位于页尾仍计一行');
  expectPages('甲\n'.repeat(PAGE_LINES - 1) + '😀\n' + '乙\n',
    [{ start: 0, end: 4001, line: 1 }, { start: 4001, end: 4005, line: 1001 }], 'UTF-8 页界按字节计算');

  // 每页最多 128KiB 原始字节（包含换行），CRLF 不得在字节边界被拆开。
  expectPages('a'.repeat(100000) + '\n' + 'b'.repeat(31071) + '\n',
    [{ start: 0, end: 100001, line: 1 }, { start: 100001, end: 131073, line: 2 }],
    '相加超 128KiB 一字节时下一整行另起页');
  expectPages('a'.repeat(100000) + '\n' + 'b'.repeat(31070) + '\n' + 'c\n',
    [{ start: 0, end: 131072, line: 1 }, { start: 131072, end: 131074, line: 3 }],
    '恰好 128KiB 可同页，后续行从第 3 行起');
  expectPages('a'.repeat(131070) + '\n' + '\r\n' + 'z\n',
    [{ start: 0, end: 131071, line: 1 }, { start: 131071, end: 131075, line: 2 }],
    '剩余仅 1 字节时不能把 CRLF 拆到两页');
  expectPages('a'.repeat(131070) + '\r\n' + 'b\n',
    [{ start: 0, end: 131072, line: 1 }, { start: 131072, end: 131074, line: 2 }],
    '恰好 128KiB 的 CRLF 整行有效');
  expectPages('a'.repeat(PAGE_BYTES), [{ start: 0, end: PAGE_BYTES, line: 1 }],
    '无换行恰好 128KiB 单行有效');
  expectPages('a'.repeat(131071) + '\n', [{ start: 0, end: PAGE_BYTES, line: 1 }],
    '含换行恰好 128KiB 单行有效');
  expectPages('中'.repeat(43690) + '\r\n', [{ start: 0, end: PAGE_BYTES, line: 1 }],
    '多字节字符恰好 128KiB 单行有效');

  // 任何一行超过 128KiB 都返回 long，不拆行也不丢弃后续内容。
  expectLong('a'.repeat(PAGE_BYTES + 1), '无换行 128KiB+1 单行应返回 long');
  expectLong('a'.repeat(PAGE_BYTES) + '\n', '含 LF 超过 128KiB 的单行应返回 long');
  expectLong('a'.repeat(131071) + '\r\n', '含 CRLF 达 128KiB+1 的单行应返回 long');
  expectLong('a'.repeat(PAGE_BYTES) + '\r\n', '含 CRLF 超过 128KiB 的单行应返回 long');
  expectLong('a'.repeat(PAGE_BYTES + 1) + '\nb', '超长单行即使后面还有行也应返回 long');
  expectLong('中'.repeat(43691), '多字节单行按 UTF-8 字节数判超长并返回 long');
  expectLong('x\n' + 'a'.repeat(PAGE_BYTES + 1) + '\n', '中间超长单行应返回 long');

  // 16MiB 边界：恰好 16MiB 且每行恰好 128KiB 可成功，超出 1 字节返回空字符串。
  const { maxBuffer, maxPages, overBuffer } = fixtures();
  expectPages(maxBuffer, maxPages, '恰好 16MiB 边界应成功');
  expectEmpty(overBuffer, '超过 16MiB 即使为合法 UTF-8 也必须返回空字符串');

  // taskpool.Task.isCanceled 为真返回空字符串；恢复后可继续正常分页。
  const checksBefore = state.isCanceledCalls;
  state.canceled = true;
  try {
    expectEmpty('a\n', 'taskpool.Task.isCanceled 为真时必须返回空字符串');
    assert.ok(state.isCanceledCalls > checksBefore, '取消判断必须查询 taskpool.Task.isCanceled');
  } finally {
    state.canceled = false;
  }
  expectPages('a\n', [{ start: 0, end: 2, line: 1 }], '取消状态恢复后应可再次正常分页');
}

function verifySource(source) {
  const loaded = loadImplementation(source);
  verifyCall(loaded.call, loaded.state);
  return loaded;
}

function mapPages(result, transform) {
  if (typeof result !== 'string' || result[0] !== '[') return result;
  let pages;
  try {
    pages = JSON.parse(result);
  } catch (_error) {
    return result;
  }
  if (!Array.isArray(pages)) return result;
  return JSON.stringify(transform(pages));
}

const MUTANTS = [
  ['空文件误报空页', (actual, bytes) => bytes.byteLength === 0
    ? JSON.stringify([{ start: 0, end: 0, line: 1 }]) : actual],
  ['非法 UTF-8 未拒绝', (actual, bytes) => {
    const data = Buffer.from(bytes);
    return data.length === 1 && data[0] === 0x80
      ? JSON.stringify([{ start: 0, end: 1, line: 1 }]) : actual;
  }],
  ['C0/C1 控制字符漏检', (actual, bytes) => {
    const data = Buffer.from(bytes);
    return data.length > 0 && data.includes(0x00) && data.length < 16
      ? JSON.stringify([{ start: 0, end: data.length, line: 1 }]) : actual;
  }],
  ['超过 16MiB 未返回空字符串', (actual, bytes) => bytes.byteLength > MAX_BYTES ? 'long' : actual],
  ['恰好 16MiB 被误拒', (actual, bytes) => bytes.byteLength === MAX_BYTES ? '' : actual],
  ['取消状态被忽略', (actual, bytes, state) => state.canceled
    ? JSON.stringify([{ start: 0, end: bytes.byteLength, line: 1 }]) : actual],
  ['尾部换行多出空页', (actual, bytes) => {
    const data = Buffer.from(bytes);
    if (typeof actual !== 'string' || actual[0] !== '[' || data.length === 0 || data[data.length - 1] !== 0x0a) {
      return actual;
    }
    return mapPages(actual, (pages) => pages.concat([{
      start: data.length, end: data.length, line: (pages[pages.length - 1]?.line ?? 1) + 1
    }]));
  }],
  ['1000 行页上限失效', (actual, bytes) => {
    const data = Buffer.from(bytes);
    return data.length === 2002 && data[0] === 0x78 && data[1] === 0x0a && data[2001] === 0x0a
      ? JSON.stringify([{ start: 0, end: 2002, line: 1 }]) : actual;
  }],
  ['128KiB 字节页上限失效', (actual, bytes) => {
    const data = Buffer.from(bytes);
    return data.length === 131073 && data[0] === 0x61 && data[100000] === 0x0a && data[100001] === 0x62
      ? JSON.stringify([{ start: 0, end: 131073, line: 1 }]) : actual;
  }],
  ['CRLF 被拆到两页', (actual, bytes) => {
    const data = Buffer.from(bytes);
    return data.length === 3003 && data[0] === 0x61 && data[1] === 0x0d && data[2] === 0x0a
      ? JSON.stringify([{ start: 0, end: 3000, line: 1 }, { start: 3000, end: 3001, line: 1001 },
        { start: 3001, end: 3003, line: 1002 }]) : actual;
  }],
  ['CRLF 被按两行计数', (actual, bytes) => {
    const data = Buffer.from(bytes);
    if (data.length !== 3003 || data[0] !== 0x61 || data[1] !== 0x0d || data[2] !== 0x0a) return actual;
    return mapPages(actual, (pages) => pages.map((page, index) => index === 1
      ? { ...page, line: 2001 } : page));
  }],
  ['UTF-8 偏移按字符而非字节', (actual, bytes) => {
    const data = Buffer.from(bytes);
    if (typeof actual !== 'string' || actual[0] !== '[' || !data.some((value) => value >= 0x80)) return actual;
    const length = new TextDecoder().decode(data).length;
    if (length === data.length) return actual;
    return mapPages(actual, (pages) => pages.map((page, index) => index === pages.length - 1
      ? { ...page, end: length } : page));
  }],
  ['line 从 0 开始', (actual) => mapPages(actual, (pages) =>
    pages.map((page) => ({ ...page, line: page.line - 1 })))],
  ['超长单行未返回 long', (actual, bytes) => actual === 'long'
    ? JSON.stringify([{ start: 0, end: bytes.byteLength, line: 1 }]) : actual],
  ['恰好 128KiB 单行被误判 long', (actual, bytes) => {
    const data = Buffer.from(bytes);
    return data.length === PAGE_BYTES && data.every((value) => value === 0x61) ? 'long' : actual;
  }]
];

function selfTest(source) {
  const withoutDecorator = source.replace(/@Concurrent\b/g, '');
  assert.notEqual(withoutDecorator, source, '自测锚点缺失：@Concurrent');
  assert.throws(() => verifySource(withoutDecorator), assert.AssertionError, '缺少 @Concurrent 应被检出');

  const withoutExport = source.replace(/\bexport(\s+function\s+indexTextPages\b)/, '$1');
  assert.notEqual(withoutExport, source, '自测锚点缺失：export function indexTextPages');
  assert.throws(() => verifySource(withoutExport), assert.AssertionError, '缺少 export 应被检出');

  for (const [name, fault] of MUTANTS) {
    const loaded = loadImplementation(source);
    const mutated = (bytes) => fault(loaded.call(bytes), bytes, loaded.state);
    assert.throws(() => verifyCall(mutated, loaded.state), assert.AssertionError,
      '自测应检出故障：' + name);
  }
}

function main() {
  const source = readFileSync(ROOT + '/' + TARGET, 'utf8');
  verifySource(source);
  const self = process.argv.includes('--self-test');
  if (self) selfTest(source);
  console.log('PASS 手机大型文本分页：UTF-8/控制字符守卫、128KiB/1000行、CRLF、尾部换行、long/取消/16MiB 边界' +
    (self ? '（含自测检错）' : ''));
}

export { prepareSource, loadImplementation, verifyCall, verifySource, selfTest };

if (process.argv[1] && resolve(fileURLToPath(import.meta.url)).toLowerCase() === resolve(process.argv[1]).toLowerCase()) main();
