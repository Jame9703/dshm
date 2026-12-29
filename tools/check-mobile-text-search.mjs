#!/usr/bin/env node
/** 手机 ArkUI 大文本附件跨页查找合同检查（离线 Node，stripTypeScriptTypes + vm 执行真实源码；--self-test 变异检错）。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
const ROOT = fileURLToPath(new URL('..', import.meta.url)); const SEARCH = 'phone/src/main/ets/mobile/MobileTextSearch.ets';
const PAGES = 'phone/src/main/ets/mobile/MobileTextPages.ets'; const MAX = 2000;
function prepareSource(source) {
  const fields = (names) => names.split(',').map((n) => n.trim()).filter((n) => n && !/^type\s/.test(n)).map((n) => {
    const m = n.match(/^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/); assert.ok(m, '无法解析导入项：' + n); return m[2] ? m[1] + ': ' + m[2] : m[1];
  });
  return source.replace(/\r\n?/g, '\n')
    .replace(/import\s+type\s+[\s\S]*?from\s*['"][^'"]+['"]\s*;?/g, '')
    .replace(/import\s*\{([\s\S]*?)\}\s*from\s*['"]@kit\.ArkTS['"]\s*;?/g, (_a, n) => 'const { ' + fields(n).join(', ') + ' } = __arkts;\n')
    .replace(/import\s*\*\s*as\s+([A-Za-z_$][\w$]*)\s*from\s*['"]@kit\.ArkTS['"]\s*;?/g, (_a, n) => 'const ' + n + ' = __arkts;\n')
    .replace(/import\s*\{([\s\S]*?)\}\s*from\s*['"]\.\/MobileTextPages(?:\.ets)?['"]\s*;?/g, (_a, n) => 'const { ' + fields(n).join(', ') + ' } = __pages;\n')
    .replace(/@Concurrent\b/g, '').replace(/^[ \t]*export\s+/gm, '');
}
function makeSandbox(state, extra) {
  class MockTextDecoder {
    static create(encoding = 'utf-8', options = {}) {
      const decoder = new TextDecoder(encoding, options);
      const decode = (input, decodeOptions) => { const out = decoder.decode(input, decodeOptions && typeof decodeOptions.stream === 'boolean' ? { stream: decodeOptions.stream } : undefined); state.decodeCalls++; if (state.cancelAfterDecode && state.decodeCalls === 1) state.canceled = true; return out; };
      return { decodeToString: decode, decodeWithStream: decode };
    }
  }
  const util = { TextDecoder: MockTextDecoder }; const taskpool = { Task: { isCanceled() { state.isCanceledCalls++; return state.canceled; } } };
  return { __arkts: { util, taskpool }, util, taskpool, ArrayBuffer, Uint8Array, DataView, TextDecoder, ...extra };
}
function compile(source, names, extra = {}, state = { canceled: false, decodeCalls: 0, isCanceledCalls: 0, cancelAfterDecode: false }) {
  const code = stripTypeScriptTypes(prepareSource(source)); const api = runInNewContext(code + '\n;({' + names.join(',') + '})', makeSandbox(state, extra), { timeout: 15000 });
  return { api, state };
}
function encode(text) { const data = Buffer.from(text, 'utf8'); const bytes = new ArrayBuffer(data.length); new Uint8Array(bytes).set(data); return bytes; }
function loadPages(source) { const { api } = compile(source, ['indexTextPages']); assert.equal(typeof api.indexTextPages, 'function', 'indexTextPages 未能载入'); return (bytes) => api.indexTextPages(bytes); }
function loadSearch(source, index) {
  const { api, state } = compile(source, ['findTextPages', 'findFileMatches'], { __pages: { indexTextPages: index } });
  assert.equal(typeof api.findFileMatches, 'function', 'findFileMatches 未能导出为函数'); assert.equal(typeof api.findTextPages, 'function', 'findTextPages 未能导出为函数');
  return { call: api.findTextPages, state };
}
function fixture(index, text) { const bytes = encode(text); const spansJson = index(bytes); assert.ok(typeof spansJson === 'string' && spansJson.startsWith('['), '真实 indexTextPages 未生成索引：' + JSON.stringify(spansJson).slice(0, 80)); return { bytes, spansJson, spans: JSON.parse(spansJson) }; }
function parseMatches(result, label) {
  assert.equal(typeof result, 'string', label + '：返回必须是 string');
  let matches; try { matches = JSON.parse(result); } catch (_e) { assert.fail(label + '：非法匹配 JSON：' + JSON.stringify(result).slice(0, 80)); }
  assert.ok(Array.isArray(matches), label + '：结果必须是数组');
  for (const m of matches) { assert.ok(m && typeof m === 'object' && !Array.isArray(m), label + '：匹配项必须是对象'); assert.deepEqual(Object.keys(m).sort(), ['end', 'row', 'start'], label + '：字段必须为 row/start/end'); for (const k of ['row', 'start', 'end']) assert.ok(Number.isSafeInteger(m[k]), label + '：' + k + ' 必须是整数'); assert.ok(m.row >= 0 && m.start >= 0 && m.end > m.start, label + '：匹配范围必须有效'); }
  assert.equal(result, JSON.stringify(matches), label + '：结果必须为 JSON.stringify(FileMatch[])'); return matches;
}
function expectText(index, call, text, term, mc, whole, expected, label) { const f = fixture(index, text); assert.deepEqual(parseMatches(call(f.bytes, f.spansJson, term, mc, whole), label), expected, label); }
function verifySourceOnly(source) {
  const viewer = readFileSync(resolve(ROOT,'phone/src/main/ets/mobile/MobileSentDocument.ets'),'utf8');
  assert.match(viewer, /@Concurrent\s+function searchTextPages\([\s\S]*?return findTextPages\(/);
  assert.match(viewer, /new taskpool.Task\(searchTextPages, data\.slice\(\).buffer/);
  const text = source.replace(/\r\n?/g, '\n');
  assert.match(text, /export\s+function\s+findTextPages\s*\(\s*bytes\s*:\s*ArrayBuffer\s*,\s*spansJson\s*:\s*string\s*,\s*term\s*:\s*string\s*,\s*matchCase\s*:\s*boolean\s*,\s*whole\s*:\s*boolean\s*\)\s*:\s*string\b/, '缺少 export function findTextPages 契约签名');
  const fm = text.match(/export\s+interface\s+FileMatch\s*\{([^}]*)\}/); assert.ok(fm, '缺少 export interface FileMatch');
  for (const key of ['row', 'start', 'end']) assert.match(fm[1], new RegExp('\\b' + key + '\\s*:\\s*number\\b'), 'FileMatch.' + key + ' 必须是 number');
  assert.match(text, /export\s+function\s+findFileMatches\s*\(\s*lines\s*:\s*string\[\]\s*,\s*term\s*:\s*string\s*,\s*matchCase\s*:\s*boolean\s*,\s*whole\s*:\s*boolean\s*\)\s*:\s*FileMatch\[\]/, '缺少 export function findFileMatches 契约签名');
}
function verifyCall(call, state, index) {
  state.canceled = false; state.cancelAfterDecode = false; state.decodeCalls = 0;
  const zh = '甲😀foo\r\n乙foo\r\n\r\n末𠮷foo';
  expectText(index, call, zh, 'foo', false, false, [{ row: 0, start: 3, end: 6 }, { row: 1, start: 1, end: 4 }, { row: 3, start: 3, end: 6 }], '中文 CRLF 行与 UTF-16 偏移');
  expectText(index, call, zh, '😀foo', false, false, [{ row: 0, start: 1, end: 6 }], 'UTF-16 代理对起止偏移');
  const words = 'Foo foo FOO\nfoobar barfoo foo_bar foo-bar 中foo中 foo\n';
  expectText(index, call, words, 'foo', false, false, [{ row: 0, start: 0, end: 3 }, { row: 0, start: 4, end: 7 }, { row: 0, start: 8, end: 11 }, { row: 1, start: 0, end: 3 }, { row: 1, start: 10, end: 13 }, { row: 1, start: 14, end: 17 }, { row: 1, start: 22, end: 25 }, { row: 1, start: 31, end: 34 }, { row: 1, start: 36, end: 39 }], '大小写不敏感全部匹配');
  expectText(index, call, words, 'foo', true, false, [{ row: 0, start: 4, end: 7 }, { row: 1, start: 0, end: 3 }, { row: 1, start: 10, end: 13 }, { row: 1, start: 14, end: 17 }, { row: 1, start: 22, end: 25 }, { row: 1, start: 31, end: 34 }, { row: 1, start: 36, end: 39 }], '大小写敏感匹配');
  expectText(index, call, words, 'foo', false, true, [{ row: 0, start: 0, end: 3 }, { row: 0, start: 4, end: 7 }, { row: 0, start: 8, end: 11 }, { row: 1, start: 22, end: 25 }, { row: 1, start: 36, end: 39 }], '整词不敏感匹配');
  expectText(index, call, words, 'foo', true, true, [{ row: 0, start: 4, end: 7 }, { row: 1, start: 22, end: 25 }, { row: 1, start: 36, end: 39 }], '整词敏感匹配');
  expectText(index, call, 'a.b axb [x]\n', 'a.b', false, false, [{ row: 0, start: 0, end: 3 }], '字面量点号转义');
  expectText(index, call, 'a.b axb [x]\n', '[x]', false, false, [{ row: 0, start: 8, end: 11 }], '字面量方括号转义');
  expectText(index, call, 'abc\n', 'z', false, false, [], '空命中必须返回 []');
  expectText(index, call, 'abc\n', '', false, false, [], '空词必须返回 []');
  const cross = fixture(index, 'x\n'.repeat(999) + '甲foo\r\n' + 'y\n'.repeat(5) + '末bar');
  assert.equal(cross.spans.length, 2, '跨页夹具应恰好两页'); assert.equal(cross.spans[1].line, 1001, '第二页 line 应为 1001');
  assert.deepEqual(parseMatches(call(cross.bytes, cross.spansJson, 'foo', false, false), '跨页第一页最后一行'), [{ row: 999, start: 1, end: 4 }]);
  assert.deepEqual(parseMatches(call(cross.bytes, cross.spansJson, 'bar', false, false), '跨页全文件最后一行'), [{ row: 1005, start: 1, end: 4 }]);
  assert.deepEqual(parseMatches(call(cross.bytes, cross.spansJson, 'y', false, false), '跨页后续页行基'), [1000, 1001, 1002, 1003, 1004].map((row) => ({ row, start: 0, end: 1 })));
  const many = fixture(index, 'a\n'.repeat(2001)); const capped = parseMatches(call(many.bytes, many.spansJson, 'a', false, false), '2000 命中上限');
  assert.equal(capped.length, MAX, '命中数上限必须是 2000'); assert.deepEqual(capped[0], { row: 0, start: 0, end: 1 }, '上限首条必须为第 0 行');
  assert.deepEqual(capped[MAX - 1], { row: MAX - 1, start: 0, end: 1 }, '上限末条必须为全文件第 1999 行');
  const base = fixture(index, 'abc\ndef\n');
  const bad = [
    ['非 JSON', '{bad'], ['非数组', '{}'], ['空索引', '[]'], ['越界', JSON.stringify([{ start: 0, end: 9, line: 1 }])], ['未覆盖文件尾', JSON.stringify([{ start: 0, end: 4, line: 1 }])],
    ['字节间隙', JSON.stringify([{ start: 0, end: 3, line: 1 }, { start: 4, end: 8, line: 2 }])], ['字节重叠', JSON.stringify([{ start: 0, end: 5, line: 1 }, { start: 4, end: 8, line: 2 }])],
    ['行号 0', JSON.stringify([{ start: 0, end: 4, line: 0 }, { start: 4, end: 8, line: 1 }])], ['行号不递增', JSON.stringify([{ start: 0, end: 4, line: 2 }, { start: 4, end: 8, line: 1 }])],
    ['非整数偏移', JSON.stringify([{ start: 0, end: 8.5, line: 1 }])], ['零长页', JSON.stringify([{ start: 0, end: 0, line: 1 }, { start: 0, end: 8, line: 2 }])]
  ];
  for (const [label, spansJson] of bad) assert.equal(call(base.bytes, spansJson, 'a', false, false), '', '非法索引必须返回空字符串：' + label);
  state.canceled = true; const before = state.isCanceledCalls;
  assert.equal(call(base.bytes, base.spansJson, 'a', false, false), '', '取消状态必须返回空字符串'); assert.ok(state.isCanceledCalls > before, '取消判断必须查询 taskpool.Task.isCanceled');
  state.canceled = false; assert.deepEqual(parseMatches(call(base.bytes, base.spansJson, 'a', false, false), '取消恢复'), [{ row: 0, start: 0, end: 1 }]);
  const mid = fixture(index, 'x\n'.repeat(999) + 'alpha\n' + 'beta\n'); state.decodeCalls = 0; state.canceled = false; state.cancelAfterDecode = true;
  assert.equal(call(mid.bytes, mid.spansJson, 'beta', false, false), '', '处理下一页前取消必须返回空字符串'); state.cancelAfterDecode = false; state.canceled = false; state.decodeCalls = 0;
}
function verifySource(source, pagesSource) {
  verifySourceOnly(source); const index = loadPages(pagesSource); const loaded = loadSearch(source, index);
  verifyCall(loaded.call, loaded.state, index); return loaded;
}
const MUTANTS = [
  ['忽略 matchCase', ({ call }) => (b, s, t, _mc, w) => call(b, s, t, false, w)],
  ['忽略 whole', ({ call }) => (b, s, t, mc) => call(b, s, t, mc, false)],
  ['字面量未转义', ({ call }) => (b, s, t, mc, w) => call(b, s, t, t === 'a.b' ? 'a' : t, mc, w)],
  ['跨页行基丢失', ({ call }) => (b, s, t, mc, w) => { const raw = call(b, s, t, mc, w); if (raw === '' || raw[0] !== '[') return raw; const spans = JSON.parse(s); return JSON.stringify(JSON.parse(raw).map((m) => { const sp = spans.filter((x) => x.line - 1 <= m.row).pop(); return sp ? { ...m, row: m.row - (sp.line - 1) } : m; })); }],
  ['UTF-16 偏移按码点', ({ call }) => (b, s, t, mc, w) => { const raw = call(b, s, t, mc, w); const text = Buffer.from(b).toString('utf8'); if (raw === '' || !/[\u{10000}-\u{10FFFF}]/u.test(text)) return raw; const lines = text.split(/\r?\n/); return JSON.stringify(JSON.parse(raw).map((m) => { const line = lines[m.row] ?? ''; return { ...m, start: Array.from(line.slice(0, m.start)).length, end: Array.from(line.slice(0, m.end)).length }; })); }],
  ['偏移按 UTF-8 字节', ({ call }) => (b, s, t, mc, w) => { const raw = call(b, s, t, mc, w); const text = Buffer.from(b).toString('utf8'); if (raw === '' || !/[^\x00-\x7f]/.test(text)) return raw; const lines = text.split(/\r?\n/); return JSON.stringify(JSON.parse(raw).map((m) => { const line = lines[m.row] ?? ''; return { ...m, start: Buffer.byteLength(line.slice(0, m.start)), end: Buffer.byteLength(line.slice(0, m.end)) }; })); }],
  ['CRLF 行号错位', ({ call }) => (b, s, t, mc, w) => { const raw = call(b, s, t, mc, w); const text = Buffer.from(b).toString('utf8'); if (raw === '' || !text.includes('\r\n')) return raw; return JSON.stringify(JSON.parse(raw).map((m) => m.row > 0 ? { ...m, row: m.row + 1 } : m)); }],
  ['2000 上限失效', ({ call }) => (b, s, t, mc, w) => { const raw = call(b, s, t, mc, w); if (raw === '' || raw[0] !== '[') return raw; const ms = JSON.parse(raw); if (ms.length === MAX) ms.push({ row: MAX, start: 0, end: 1 }); return JSON.stringify(ms); }],
  ['非法 JSON 索引被接受', ({ call }) => (b, s, t, mc, w) => s === '{bad' ? '[]' : call(b, s, t, mc, w)],
  ['取消被忽略', ({ call, state }) => (b, s, t, mc, w) => { const saved = state.canceled; state.canceled = false; try { return call(b, s, t, mc, w); } finally { state.canceled = saved; } }],
  ['空命中未返回 []', ({ call }) => (b, s, t, mc, w) => { const raw = call(b, s, t, mc, w); return raw === '[]' ? '' : raw; }]
];
function selfTest(source, pagesSource) {
  for (const [name, changed] of [
    ['缺少 findTextPages export', source.replace(/\bexport(\s+function\s+findTextPages\b)/, '$1')],
    ['缺少 findFileMatches export', source.replace(/\bexport(\s+function\s+findFileMatches\b)/, '$1')], ['FileMatch.row 类型错误', source.replace(/(interface\s+FileMatch\s*\{[\s\S]*?\brow\s*:\s*)number/, '$1string')]
  ]) { assert.notEqual(changed, source, '自测锚点缺失：' + name); assert.throws(() => verifySourceOnly(changed), assert.AssertionError, '未检出源码变异：' + name); }
  const index = loadPages(pagesSource); const loaded = loadSearch(source, index);
  for (const [name, mutate] of MUTANTS) {
    const wrapped = mutate(loaded); loaded.state.canceled = false; loaded.state.cancelAfterDecode = false; loaded.state.decodeCalls = 0;
    assert.throws(() => verifyCall(wrapped, loaded.state, index), assert.AssertionError, '未检出行为变异：' + name);
  }
}
function main() {
  const searchSource = readFileSync(resolve(ROOT, SEARCH), 'utf8'), pagesSource = readFileSync(resolve(ROOT, PAGES), 'utf8');
  verifySource(searchSource, pagesSource); const self = process.argv.includes('--self-test'); if (self) selfTest(searchSource, pagesSource);
  console.log('PASS 手机跨页查找：中文/CRLF、UTF-16、大小写整词、跨页最后一行、2000 上限、空命中、非法索引与取消' + (self ? '（含自检变异）' : ''));
}
export { prepareSource, makeSandbox, loadPages, loadSearch, fixture, parseMatches, verifySourceOnly, verifyCall, verifySource, selfTest };
if (process.argv[1] && resolve(fileURLToPath(import.meta.url)).toLowerCase() === resolve(process.argv[1]).toLowerCase()) main();
