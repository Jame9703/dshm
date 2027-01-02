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
      const decoder = new TextDecoder(encoding, { fatal: options.fatal === true, ignoreBOM: true });
      const decode = (input, decodeOptions) => { const out = decoder.decode(input, decodeOptions && typeof decodeOptions.stream === 'boolean' ? { stream: decodeOptions.stream } : undefined); state.decodeCalls++; if (state.cancelAfterDecode && state.decodeCalls === 1) state.canceled = true; return out; };
      return { decodeToString: decode, decodeWithStream: decode };
    }
  }
  const util = { TextDecoder: MockTextDecoder }; const taskpool = { Task: { isCanceled() { state.isCanceledCalls++; return state.canceled; } } };
  return { __arkts: { util, taskpool }, util, taskpool, ArrayBuffer, Uint8Array, DataView, TextDecoder, ...extra };
}
function compile(source, names, extra = {}, state = { canceled: false, decodeCalls: 0, isCanceledCalls: 0, cancelAfterDecode: false }) {
  const pattern = readFileSync(resolve(ROOT,'phone/src/main/ets/mobile/MobileLinePattern.ets'),'utf8');
  const prepared = source.replace(/import\s*\{[^}]*\}\s*from\s*'\.\/MobileLinePattern'\s*;?/, () => pattern);
  const code = stripTypeScriptTypes(prepareSource(prepared)); const api = runInNewContext(code + '\n;({' + names.join(',') + '})', makeSandbox(state, extra), { timeout: 15000 });
  return { api, state };
}
function encode(text) { const data = Buffer.from(text, 'utf8'); const bytes = new ArrayBuffer(data.length); new Uint8Array(bytes).set(data); return bytes; }
function loadPages(source) { const { api } = compile(source, ['indexTextPages']); assert.equal(typeof api.indexTextPages, 'function', 'indexTextPages 未能载入'); return (bytes) => api.indexTextPages(bytes); }
function loadSearch(source, index) {
  const { api, state } = compile(source, ['searchPatternLines','searchPatternLinesResult','findTextPages', 'findFileMatches', 'matchingLines', 'matchingPageLines'], { __pages: { indexTextPages: index } });
  assert.equal(typeof api.findFileMatches, 'function', 'findFileMatches 未能导出为函数'); assert.equal(typeof api.findTextPages, 'function', 'findTextPages 未能导出为函数');
  assert.equal(typeof api.matchingLines, 'function', 'matchingLines 未能导出为函数'); assert.equal(typeof api.matchingPageLines, 'function', 'matchingPageLines 未能导出为函数');
  assert.equal(typeof api.searchPatternLinesResult, 'function', 'searchPatternLinesResult 未能导出为函数');
  return { pattern: api.searchPatternLines, detailed: api.searchPatternLinesResult, call: api.findTextPages, lines: api.matchingLines, pageLines: api.matchingPageLines, state };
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
  assert.match(text, /export\s+function\s+findTextPages\s*\(\s*bytes\s*:\s*ArrayBuffer\s*,\s*spansJson\s*:\s*string\s*,\s*term\s*:\s*string\s*,\s*matchCase\s*:\s*boolean\s*,\s*whole\s*:\s*boolean\s*,\s*pattern: boolean = false\s*\)\s*:\s*string\b/, '缺少 export function findTextPages 契约签名');
  const fm = text.match(/export\s+interface\s+FileMatch\s*\{([^}]*)\}/); assert.ok(fm, '缺少 export interface FileMatch');
  for (const key of ['row', 'start', 'end']) assert.match(fm[1], new RegExp('\\b' + key + '\\s*:\\s*number\\b'), 'FileMatch.' + key + ' 必须是 number');
  assert.match(text, /export\s+function\s+findFileMatches\s*\(\s*lines\s*:\s*string\[\]\s*,\s*term\s*:\s*string\s*,\s*matchCase\s*:\s*boolean\s*,\s*whole\s*:\s*boolean\s*\)\s*:\s*FileMatch\[\]/, '缺少 export function findFileMatches 契约签名');
  assert.match(text, /export\s+function\s+matchingLines\s*\(\s*lines\s*:\s*string\[\]\s*,\s*matches\s*:\s*FileMatch\[\]\s*\)\s*:\s*string\b/, '缺少 export function matchingLines 契约签名');
  assert.match(text, /export\s+function\s+matchingPageLines\s*\(\s*bytes\s*:\s*ArrayBuffer\s*,\s*spansJson\s*:\s*string\s*,\s*matchesJson\s*:\s*string\s*\)\s*:\s*string\b/, '缺少 export function matchingPageLines 契约签名');
  assert.match(text, /export\s+function\s+searchPatternLinesResult\s*\(\s*lines\s*:\s*string\[\]\s*,\s*term\s*:\s*string\s*,\s*matchCase\s*:\s*boolean\s*,\s*whole\s*:\s*boolean\s*\)\s*:\s*string\b/, '缺少 export function searchPatternLinesResult 契约签名');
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
  expectText(index, call, '\uFEFFfoo foo\r\nbar\n', 'foo', false, false, [{ row: 0, start: 0, end: 3 }, { row: 0, start: 4, end: 7 }], '分页开头 BOM 剥离保持偏移');
  expectText(index, call, '\uFEFF\uFEFFfoo\n', 'foo', false, false, [{ row: 0, start: 1, end: 4 }], '仅剥离开头一个 BOM');
  const bomPage = fixture(index, 'x\n'.repeat(999) + 'a\n' + '\uFEFFfoo\n');
  assert.equal(bomPage.spans.length, 2, '跨页 BOM 夹具应恰好两页');
  assert.deepEqual(parseMatches(call(bomPage.bytes, bomPage.spansJson, 'foo', false, false), '跨页 BOM 剥离'), [{ row: 1000, start: 0, end: 3 }]);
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
function verifyMatching(loaded, index) {
  const { call, lines, pageLines, state } = loaded;
  state.canceled = false; state.cancelAfterDecode = false; state.decodeCalls = 0;
  assert.equal(lines(['  alpha  ', '\tbeta', 'alpha'], [{ row: 2, start: 0, end: 5 }, { row: 0, start: 2, end: 7 }, { row: 2, start: 1, end: 2 }]), 'alpha\n  alpha  ', '纯函数按顺序去重并保留缩进');
  assert.equal(lines(['a'], []), '', '纯函数空匹配返回空');
  for (const [label, ls, ms] of [
    ['越界行', ['a'], [{ row: 1, start: 0, end: 1 }]], ['负行', ['a'], [{ row: -1, start: 0, end: 1 }]],
    ['负起点', ['a'], [{ row: 0, start: -1, end: 1 }]], ['空范围', ['a'], [{ row: 0, start: 1, end: 1 }]],
    ['范围越界', ['ab'], [{ row: 0, start: 0, end: 3 }]], ['非整数', ['ab'], [{ row: 0, start: 0.5, end: 1 }]],
    ['缺字段', ['ab'], [{ row: 0, start: 0 }]]
  ]) assert.equal(lines(ls, ms), '', '纯函数非法匹配返回空：' + label);
  const tooMany = Array.from({ length: MAX + 1 }, (_v, row) => 'r' + row);
  assert.equal(lines(tooMany, tooMany.map((_v, row) => ({ row, start: 0, end: 1 }))), '', '纯函数超 2000 命中整体返回空');
  assert.equal(lines(['x'.repeat(256 * 1024 + 1)], [{ row: 0, start: 0, end: 3 }]), '', '纯函数超字符上限整体返回空');
  assert.equal(lines(['x'.repeat(256 * 1024)], [{ row: 0, start: 0, end: 3 }]).length, 256 * 1024, '纯函数字符上限边界');
  const zh = fixture(index, '  甲😀foo  \r\n乙foo\r\n\r\n末𠮷foo');
  const zhMatches = parseMatches(call(zh.bytes, zh.spansJson, 'foo', false, false), '命中行夹具');
  assert.equal(pageLines(zh.bytes, zh.spansJson, JSON.stringify(zhMatches)), '  甲😀foo  \n乙foo\n末𠮷foo', '分页命中行保留缩进与原顺序');
  assert.equal(pageLines(zh.bytes, zh.spansJson, JSON.stringify([{ row: 3, start: 3, end: 6 }, { row: 0, start: 5, end: 8 }, { row: 3, start: 0, end: 1 }, { row: 0, start: 0, end: 1 }])), '末𠮷foo\n  甲😀foo  ', '分页命中行按匹配顺序同行去重');
  const cross = fixture(index, 'x\n'.repeat(999) + '甲foo\r\n' + 'y\n'.repeat(5) + '末bar');
  assert.equal(pageLines(cross.bytes, cross.spansJson, JSON.stringify(parseMatches(call(cross.bytes, cross.spansJson, 'foo', false, false), '跨页 foo').concat(parseMatches(call(cross.bytes, cross.spansJson, 'bar', false, false), '跨页 bar')))), '甲foo\n末bar', '跨页命中行行号与顺序');
  assert.equal(pageLines(cross.bytes, cross.spansJson, JSON.stringify([{ row: 1005, start: 1, end: 4 }, { row: 999, start: 1, end: 4 }, { row: 1005, start: 0, end: 1 }, { row: 999, start: 1, end: 4 }])), '末bar\n甲foo', '跨页命中行去重与顺序');
  const bom = fixture(index, '\uFEFF  foo\r\nbar');
  const bomMatches = parseMatches(call(bom.bytes, bom.spansJson, 'foo', false, false), '分页 BOM 匹配');
  assert.deepEqual(bomMatches, [{ row: 0, start: 2, end: 5 }], '分页 BOM 匹配偏移');
  assert.equal(pageLines(bom.bytes, bom.spansJson, JSON.stringify(bomMatches)), '  foo', '分页命中行剥离 BOM 后保留原文');
  const base = fixture(index, 'abc\ndef\n'); const validM = JSON.stringify([{ row: 0, start: 0, end: 1 }]);
  for (const [label, spansJson] of [
    ['非 JSON', '{bad'], ['非数组', '{}'], ['空索引', '[]'], ['越界', JSON.stringify([{ start: 0, end: 9, line: 1 }])],
    ['未覆盖文件尾', JSON.stringify([{ start: 0, end: 4, line: 1 }])], ['字节间隙', JSON.stringify([{ start: 0, end: 3, line: 1 }, { start: 4, end: 8, line: 2 }])],
    ['页尾无换行', JSON.stringify([{ start: 0, end: 3, line: 1 }, { start: 3, end: 8, line: 2 }])], ['行号伪造', JSON.stringify([{ start: 0, end: 4, line: 1 }, { start: 4, end: 8, line: 3 }])],
    ['零长页', JSON.stringify([{ start: 0, end: 0, line: 1 }, { start: 0, end: 8, line: 2 }])]
  ]) assert.equal(pageLines(base.bytes, spansJson, validM), '', '非法索引返回空：' + label);
  assert.equal(pageLines(new Uint8Array([0xff, 0x61, 0x62, 0x0a]).buffer, JSON.stringify([{ start: 0, end: 4, line: 1 }]), validM), '', '非法 UTF-8 返回空');
  assert.equal(pageLines(new Uint8Array([0x61, 0x00, 0x0a]).buffer, JSON.stringify([{ start: 0, end: 3, line: 1 }]), validM), '', '控制字符返回空');
  for (const [label, matchesJson] of [
    ['非 JSON', '{bad'], ['非数组', '{}'], ['行越界', JSON.stringify([{ row: 2, start: 0, end: 1 }])], ['负行', JSON.stringify([{ row: -1, start: 0, end: 1 }])],
    ['负起点', JSON.stringify([{ row: 0, start: -1, end: 1 }])], ['空范围', JSON.stringify([{ row: 0, start: 1, end: 1 }])],
    ['范围越界', JSON.stringify([{ row: 0, start: 0, end: 4 }])], ['非整数', JSON.stringify([{ row: 0, start: 0, end: 1.5 }])],
    ['缺字段', JSON.stringify([{ row: 0, start: 0 }])], ['超 2000 命中', JSON.stringify(Array.from({ length: MAX + 1 }, (_v, row) => ({ row, start: 0, end: 1 })))]
  ]) assert.equal(pageLines(base.bytes, base.spansJson, matchesJson), '', '非法匹配返回空：' + label);
  assert.equal(pageLines(null, base.spansJson, validM), '', '异常输入返回空');
  state.canceled = true; const before = state.isCanceledCalls;
  assert.equal(pageLines(base.bytes, base.spansJson, validM), '', '取消状态返回空');
  assert.ok(state.isCanceledCalls > before, '命中行提取必须查询取消'); state.canceled = false;
  const mid = fixture(index, 'x\n'.repeat(999) + 'alpha\n' + 'beta\n');
  state.decodeCalls = 0; state.cancelAfterDecode = true;
  assert.equal(pageLines(mid.bytes, mid.spansJson, JSON.stringify([{ row: 1000, start: 0, end: 4 }])), '', '解码后取消返回空');
  state.cancelAfterDecode = false; state.canceled = false; state.decodeCalls = 0;
  const many = fixture(index, 'a\n'.repeat(MAX + 1));
  assert.equal(pageLines(many.bytes, many.spansJson, JSON.stringify(Array.from({ length: MAX + 1 }, (_v, row) => ({ row, start: 0, end: 1 })))), '', '分页超 2000 命中整体返回空');
  const exact = fixture(index, 'a\n'.repeat(MAX));
  assert.equal(pageLines(exact.bytes, exact.spansJson, JSON.stringify(Array.from({ length: MAX }, (_v, row) => ({ row, start: 0, end: 1 })))), Array.from({ length: MAX }, () => 'a').join('\n'), '分页 2000 命中边界');
  const longFix = fixture(index, ('x'.repeat(90000) + '\n').repeat(3));
  assert.equal(pageLines(longFix.bytes, longFix.spansJson, JSON.stringify([0, 1, 2].map((row) => ({ row, start: 0, end: 1 })))), '', '分页超总字符上限整体返回空');
  const nearFix = fixture(index, ('x'.repeat(131000) + '\n').repeat(2));
  assert.equal(pageLines(nearFix.bytes, nearFix.spansJson, JSON.stringify([{ row: 0, start: 0, end: 1 }, { row: 1, start: 0, end: 1 }])).length, 2 * 131000 + 1, '分页总字符上限内正常返回');
}
const MATCH_MUTANTS = [
  ['命中行未保留缩进空格', (loaded) => ({ ...loaded, lines: (ls, ms) => { const raw = loaded.lines(ls, ms); return raw === '' ? raw : raw.split('\n').map((s) => s.trim()).join('\n'); } })],
  ['命中行同行未去重', (loaded) => ({ ...loaded, lines: (ls, ms) => { const raw = loaded.lines(ls, ms); return raw === '' ? raw : ms.map((m) => ls[m.row]).join('\n'); } })],
  ['命中行顺序未保持', (loaded) => ({ ...loaded, lines: (ls, ms) => { const raw = loaded.lines(ls, ms); return raw === '' ? raw : raw.split('\n').reverse().join('\n'); } })],
  ['命中行超限静默截断', (loaded) => ({ ...loaded,
    lines: (ls, ms) => { const raw = loaded.lines(ls, ms); if (raw !== '') return raw; if (Array.isArray(ms) && ms.length > MAX) return 'truncated'; if (Array.isArray(ls) && ls.some((l) => typeof l === 'string' && l.length > 256 * 1024)) return 'truncated'; return raw; },
    pageLines: (b, s, m) => { const raw = loaded.pageLines(b, s, m); if (raw !== '') return raw; try { const ms = JSON.parse(m); if (Array.isArray(ms) && (ms.length > MAX || ms.length === 3)) return 'truncated'; } catch (_e) { /* ignore */ } return raw; }
  })],
  ['非法匹配范围被接受', (loaded) => ({ ...loaded,
    lines: (ls, ms) => { const raw = loaded.lines(ls, ms); return raw === '' && Array.isArray(ms) && ms.some((m) => m && m.row === 0) ? ls[0] : raw; },
    pageLines: (b, s, m) => { const raw = loaded.pageLines(b, s, m); return raw === '' && typeof m === 'string' && m.includes('"end":4') ? 'forged' : raw; }
  })],
  ['伪造页被接受', (loaded) => ({ ...loaded, pageLines: (b, s, m) => { const raw = loaded.pageLines(b, s, m); return raw === '' && typeof s === 'string' && (s.includes('{bad') || s.includes('"line":3')) ? 'forged' : raw; } })],
  ['分页 BOM 未剥离', (loaded) => ({ ...loaded, pageLines: (b, s, m) => { const raw = loaded.pageLines(b, s, m); if (raw === '') return raw; const buf = Buffer.from(b); return buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf && !raw.startsWith('\uFEFF') ? '\uFEFF' + raw : raw; } })],
  ['分页取消被忽略', (loaded) => ({ ...loaded, pageLines: (b, s, m) => { const saved = loaded.state.canceled; loaded.state.canceled = false; try { return loaded.pageLines(b, s, m); } finally { loaded.state.canceled = saved; } } })]
];
function verifySource(source, pagesSource) {
  verifySourceOnly(source); const index = loadPages(pagesSource); const loaded = loadSearch(source, index);
  verifyCall(loaded.call, loaded.state, index); verifyMatching(loaded, index);
  const f = fixture(index,'\uFEFFtemp-183\n'+'skip\n'.repeat(1200)+'TEMP-591');
  const term = '^(?:temp|heat)-[0-9]{3}$';
  const result = loaded.call(f.bytes,f.spansJson,term,false,false,true);
  assert.deepEqual(JSON.parse(result),[{row:0,start:0,end:8},{row:1201,start:0,end:8}]);
  assert.equal(loaded.pageLines(f.bytes,f.spansJson,result),'temp-183\nTEMP-591');
  assert.equal(loaded.call(f.bytes,f.spansJson,term,false,false),'[]');
  assert.equal(loaded.call(f.bytes,f.spansJson,'[',false,false,true),'');
  assert.equal(loaded.pattern(['hello'],'[',false,false),'');
  assert.equal(loaded.pattern(['💡code 91'],'code \\d+',true,false),'[{"row":0,"start":2,"end":9}]');
  const outcome = (lines, term, mc, w) => JSON.parse(loaded.detailed(lines, term, mc, w));
  assert.deepEqual(outcome(['a1','b22'], '\\d+', true, false),
    { ok: true, reason: '', limited: false, matches: [{ row: 0, start: 1, end: 2 }, { row: 1, start: 1, end: 3 }] }, '结构化行正则命中');
  assert.deepEqual(outcome(['💡code 91'], 'code \\d+', true, false).matches, [{ row: 0, start: 2, end: 9 }], '结构化行正则 UTF-16 偏移');
  for (const [term, reason] of [['(?=a)', 'unsupported'], ['(?!a)', 'unsupported'], ['(?<=a)', 'unsupported'], ['(?<!a)', 'unsupported'],
    ['(a)\\1', 'unsupported'], ['\\1', 'unsupported'], ['\\k<x>', 'unsupported'], ['(?<name>a)', 'unsupported'], ['(?i)a', 'unsupported'],
    ['[', 'invalid'], ['(ab', 'invalid'], ['a{3,2}', 'invalid'], ['a{1000}', 'complex'], ['(?:a{1000}){1000}', 'complex'], ['a'.repeat(300), 'invalid']]) {
    const r = outcome(['abc'], term, true, false);
    assert.equal(r.ok, false, '失败模式应返回 ok=false：' + term);
    assert.deepEqual([r.limited, r.matches.length], [false, 0], '失败模式不带结果：' + term);
    assert.equal(r.reason, reason, '失败原因分类：' + term);
  }
  const many = outcome(Array.from({ length: 2500 }, () => 'x'), 'x', true, false);
  assert.equal(many.ok, true, '多行成功');
  assert.equal(many.limited, true, '达到 2000 处上限应标记 limited');
  assert.equal(many.matches.length, 2000, '达到 2000 处上限截断');
  assert.deepEqual([many.matches[0], many.matches[1999]], [{ row: 0, start: 0, end: 1 }, { row: 1999, start: 0, end: 1 }], '截断保留最前的命中原坐标');
  const longLine = outcome(['😀' + 'x'.repeat(6000) + 'y'], 'y$', true, false);
  assert.deepEqual(longLine.matches, [{ row: 0, start: 6002, end: 6003 }], '超长单行按 UTF-16 偏移匹配行尾');
  loaded.state.canceled=true;
  assert.deepEqual(outcome(['hello'], 'hello', false, false), { ok: false, reason: 'cancelled', limited: false, matches: [] }, '取消归为 cancelled');
  assert.equal(loaded.pattern(['hello'],'hello',false,false),'');
  loaded.state.canceled=false;
  return loaded;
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
  ['空命中未返回 []', ({ call }) => (b, s, t, mc, w) => { const raw = call(b, s, t, mc, w); return raw === '[]' ? '' : raw; }],
  ['忽略分页 BOM 剥离', ({ call }) => (b, s, t, mc, w) => { const raw = call(b, s, t, mc, w); if (raw === '' || raw[0] !== '[') return raw; const buf = Buffer.from(b); if (buf[0] !== 0xef || buf[1] !== 0xbb || buf[2] !== 0xbf) return raw; return JSON.stringify(JSON.parse(raw).map((m) => m.row === 0 ? { ...m, start: m.start + 1, end: m.end + 1 } : m)); }]
];
function selfTest(source, pagesSource) {
  for (const [name, changed] of [
    ['缺少 findTextPages export', source.replace(/\bexport(\s+function\s+findTextPages\b)/, '$1')],
    ['缺少 findFileMatches export', source.replace(/\bexport(\s+function\s+findFileMatches\b)/, '$1')], ['缺少 matchingLines export', source.replace(/\bexport(\s+function\s+matchingLines\b)/, '$1')], ['缺少 matchingPageLines export', source.replace(/\bexport(\s+function\s+matchingPageLines\b)/, '$1')], ['FileMatch.row 类型错误', source.replace(/(interface\s+FileMatch\s*\{[\s\S]*?\brow\s*:\s*)number/, '$1string')]
  ]) { assert.notEqual(changed, source, '自测锚点缺失：' + name); assert.throws(() => verifySourceOnly(changed), assert.AssertionError, '未检出源码变异：' + name); }
  const index = loadPages(pagesSource); const loaded = loadSearch(source, index);
  for (const [name, mutate] of MUTANTS) {
    const wrapped = mutate(loaded); loaded.state.canceled = false; loaded.state.cancelAfterDecode = false; loaded.state.decodeCalls = 0;
    assert.throws(() => verifyCall(wrapped, loaded.state, index), assert.AssertionError, '未检出行为变异：' + name);
  }
  for (const [name, mutate] of MATCH_MUTANTS) {
    const wrapped = mutate(loaded); loaded.state.canceled = false; loaded.state.cancelAfterDecode = false; loaded.state.decodeCalls = 0;
    assert.throws(() => verifyMatching(wrapped, index), assert.AssertionError, '未检出命中行变异：' + name);
  }
}
function main() {
  const searchSource = readFileSync(resolve(ROOT, SEARCH), 'utf8'), pagesSource = readFileSync(resolve(ROOT, PAGES), 'utf8');
  verifySource(searchSource, pagesSource); const self = process.argv.includes('--self-test'); if (self) selfTest(searchSource, pagesSource);
  console.log('PASS 手机跨页查找：中文/CRLF、UTF-16、大小写整词、跨页最后一行、2000 上限、空命中、非法索引与取消' + (self ? '（含自检变异）' : ''));
}
export { prepareSource, makeSandbox, loadPages, loadSearch, fixture, parseMatches, verifySourceOnly, verifyCall, verifySource, selfTest };
if (process.argv[1] && resolve(fileURLToPath(import.meta.url)).toLowerCase() === resolve(process.argv[1]).toLowerCase()) main();
