#!/usr/bin/env node
/** 手机行正则 MobileLinePattern 离线回放检查（仅 Node 内置模块；stripTypeScriptTypes + vm 执行真实 .ets；--self-test 变异检错）。 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { performance } from 'node:perf_hooks';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

const FILE = fileURLToPath(new URL('../phone/src/main/ets/mobile/MobileLinePattern.ets', import.meta.url));
const WORD_CLASS = '\\p{L}\\p{M}\\p{N}_';
const SLOW_MS = 2000;

function verifyContract(source) {
  const text = source.replace(/\r\n?/g, '\n');
  assert.doesNotMatch(text, /^[ \t]*import\s+(?!type\s)/m, 'MobileLinePattern 不应有运行时 import');
  assert.match(text, /\bexport\s+class\s+MobileLinePattern\b/, '缺少 export class MobileLinePattern');
  assert.match(text, /\bconstructor\s*\(\s*source\s*:\s*string\s*,\s*matchCase\s*:\s*boolean\s*,\s*whole\s*:\s*boolean\s*(?:,|\))/, '构造函数签名不符');
  assert.match(text, /\bfind\s*\(\s*lines\s*:\s*string\[\]\s*,\s*limit\s*:\s*number\s*\)\s*:\s*FileMatch\[\]/, 'find 签名不符');
}

function loadPattern(source) {
  verifyContract(source);
  const js = stripTypeScriptTypes(source.replace(/\r\n?/g, '\n'));
  assert.doesNotMatch(js, /^[ \t]*import\s/m, '剥离类型后仍存在运行时 import');
  const runnable = js.replace(/^[ \t]*export\s+/gm, '');
  const Pattern = runInNewContext(runnable + '\n;MobileLinePattern;', { Error, TypeError, RangeError, SyntaxError },
    { filename: 'MobileLinePattern.ets', timeout: 5000 });
  assert.equal(typeof Pattern, 'function', 'MobileLinePattern 未能导出为类');
  return Pattern;
}

const factory = (Pattern) => (source, matchCase, whole) => new Pattern(source, matchCase, whole);

// 仅对白名单中的安全模式调用受信 JS RegExp；危险回溯模式永不进入这里。
function reference(pattern, matchCase, whole, lines, limit) {
  const out = [];
  if (limit <= 0) return out;
  const flags = 'gu' + (matchCase ? '' : 'i');
  const body = whole ? '(?<![' + WORD_CLASS + '])(?:' + pattern + ')(?![' + WORD_CLASS + '])' : pattern;
  for (let row = 0; row < lines.length && out.length < limit; row++) {
    const line = lines[row];
    const re = new RegExp(body, flags);
    let match = re.exec(line);
    while (match !== null && out.length < limit) {
      if (match[0].length === 0) {
        if (re.lastIndex >= line.length) break;
        re.lastIndex += line.codePointAt(re.lastIndex) > 0xffff ? 2 : 1;
      } else {
        out.push({ row, start: match.index, end: match.index + match[0].length });
        re.lastIndex = match.index + match[0].length;
      }
      match = re.exec(line);
    }
  }
  return out;
}

function normalize(result, lines, limit, label) {
  assert.ok(Array.isArray(result), label + '：find 必须返回数组');
  assert.ok(result.length <= Math.max(0, limit), label + '：结果超过 limit');
  const out = [];
  for (let i = 0; i < result.length; i++) {
    const m = result[i];
    assert.ok(m !== null && typeof m === 'object' && !Array.isArray(m), label + '：匹配项必须是对象');
    assert.equal(Object.keys(m).sort().join(','), 'end,row,start', label + '：字段必须为 row/start/end');
    for (const key of ['row', 'start', 'end']) assert.ok(Number.isSafeInteger(m[key]), label + '：' + key + ' 必须是整数');
    assert.ok(m.row >= 0 && m.row < lines.length, label + '：行号越界');
    assert.ok(m.start >= 0 && m.end > m.start && m.end <= lines[m.row].length, label + '：UTF-16 范围无效');
    if (out.length > 0) {
      const prev = out[out.length - 1];
      assert.ok(m.row > prev.row || (m.row === prev.row && m.start >= prev.end), label + '：匹配必须按行递增且不重叠');
    }
    out.push({ row: m.row, start: m.start, end: m.end });
  }
  return out;
}

const CASES = [
  ['中文与UTF-16偏移', '中文', true, false, ['测试中文abc', '英文only'], 10, [{ row: 0, start: 2, end: 4 }]],
  ['emoji字面量', '😀a', true, false, ['x😀a😀'], 10, [{ row: 0, start: 1, end: 4 }]],
  ['点号按码点', '.', true, false, ['😀中a'], 10, [{ row: 0, start: 0, end: 2 }, { row: 0, start: 2, end: 3 }, { row: 0, start: 3, end: 4 }]],
  ['整行贪婪', '^.*$', true, false, ['ab😀', ''], 10, [{ row: 0, start: 0, end: 4 }]],
  ['行首锚点', '^ab', true, false, ['abc', 'xabc'], 10],
  ['行尾锚点', 'bc$', true, false, ['abc', 'bcx'], 10],
  ['整行精确锚点', '^a$', true, false, ['a', 'ba', 'ab'], 10],
  ['纯零宽跳过', '^$', true, false, ['', 'x'], 10, []],
  ['正向范围字符类', '[a-c0-2_]+', true, false, ['xxc0_2zab'], 10],
  ['否定字符类', '[^a-z ]+', true, false, ['ab中文 12'], 10],
  ['中文范围', '[一-龥]+', true, false, ['abc中文测试x'], 10],
  ['emoji字符类', '[😀🙏]+', true, false, ['a😀🙏b'], 10],
  ['\\d 数字', '\\d+', true, false, ['a12b3'], 10, [{ row: 0, start: 1, end: 3 }, { row: 0, start: 4, end: 5 }]],
  ['\\D 非数字', '\\D+', true, false, ['a12b3'], 10],
  ['\\w 字', '\\w+', true, false, ['中文 ab_1-x'], 10],
  ['\\W 非字', '\\W+', true, false, ['中文 ab_1-x'], 10],
  ['\\s 空白', '\\s+', true, false, ['a \t b'], 10],
  ['\\S 非空白', '\\S+', true, false, ['a \t b'], 10],
  ['转义字符类混合', '[\\d\\s]+', true, false, ['a1 2b'], 10],
  ['字面量转义', 'a\\+b\\.c\\[x\\]', true, false, ['a+b.c[x] a+bXc[x]'], 10, [{ row: 0, start: 0, end: 8 }]],
  ['反斜杠字面量', '\\\\d', true, false, ['x\\dy'], 10],
  ['单词边界', '\\bcat\\b', true, false, ['a cat!', 'scatter', '中文cat'], 10],
  ['非单词边界', '\\Bcat\\B', true, false, ['scatter', 'cat', '中文cat'], 10],
  ['捕获分组重复', '(ab)+', true, false, ['xabababy'], 10],
  ['非捕获分组分支', '(?:ab|cd)+', true, false, ['xabcdabz'], 10],
  ['嵌套回溯', '(a|bc)+d', true, false, ['xabcd'], 10],
  ['分支优先左', 'a|ab', true, false, ['ab'], 10, [{ row: 0, start: 0, end: 1 }]],
  ['分支优先长', 'ab|a', true, false, ['ab'], 10, [{ row: 0, start: 0, end: 2 }]],
  ['分支前缀', '(?:foo|foobar)', true, false, ['foobar'], 10, [{ row: 0, start: 0, end: 3 }]],
  ['可选零宽跳过', 'a?', true, false, ['ba'], 10, [{ row: 0, start: 1, end: 2 }]],
  ['加号贪婪', 'a+', true, false, ['baaa'], 10],
  ['星号零宽跳过', 'a*', true, false, ['baa'], 10, [{ row: 0, start: 1, end: 3 }]],
  ['精确量词', 'a{2}', true, false, ['aaa', 'aaaa'], 10, [{ row: 0, start: 0, end: 2 }, { row: 1, start: 0, end: 2 }, { row: 1, start: 2, end: 4 }]],
  ['范围量词', 'a{1,3}', true, false, ['aaaaa'], 10, [{ row: 0, start: 0, end: 3 }, { row: 0, start: 3, end: 5 }]],
  ['零下界量词', 'a{0,2}', true, false, ['baaa'], 10, [{ row: 0, start: 1, end: 3 }, { row: 0, start: 3, end: 4 }]],
  ['懒惰星号', '<.*?>', true, false, ['<a><b>'], 10, [{ row: 0, start: 0, end: 3 }, { row: 0, start: 3, end: 6 }]],
  ['贪婪星号', '<.*>', true, false, ['<a><b>'], 10, [{ row: 0, start: 0, end: 6 }]],
  ['懒惰加号', 'a+?', true, false, ['aaa'], 10, [{ row: 0, start: 0, end: 1 }, { row: 0, start: 1, end: 2 }, { row: 0, start: 2, end: 3 }]],
  ['懒惰加号回溯', 'a+?b', true, false, ['aaab'], 10, [{ row: 0, start: 0, end: 4 }]],
  ['懒惰范围', 'a{1,3}?', true, false, ['aaa'], 10],
  ['懒惰可选回溯', 'a??b', true, false, ['ab'], 10, [{ row: 0, start: 0, end: 2 }]],
  ['分支量词回溯', '(?:a|ab)*c', true, false, ['aabc'], 10, [{ row: 0, start: 0, end: 4 }]],
  ['零重复量词跳过', 'a{0}', true, false, ['aa'], 10, []],
  ['忽略大小写', 'abc', false, false, ['ABC abc AbC'], 10],
  ['区分大小写', 'abc', true, false, ['ABC abc AbC'], 10, [{ row: 0, start: 4, end: 7 }]],
  ['Unicode大小写', 'ä', false, false, ['Ä'], 10],
  ['忽略大小写字符类', '[a-c]+', false, false, ['xAbCy'], 10],
  ['忽略大小写否定类', '[^a-c]+', false, false, ['AbCd'], 10],
  ['整词Unicode边界', 'cat', true, true, ['cat cats scat _cat', '中文 cat!', '中文cat', '2cat', 'cat_2', '(cat)'], 10,
    [{ row: 0, start: 0, end: 3 }, { row: 1, start: 3, end: 6 }, { row: 5, start: 1, end: 4 }]],
  ['整词忽略大小写', 'cat', false, true, ['CAT cat'], 10],
  ['整词分支回退', 'a|ab', true, true, ['ab'], 10, [{ row: 0, start: 0, end: 2 }]],
  ['整词中文', '中文', true, true, ['，中文！', '中文abc', 'a中文 b'], 10, [{ row: 0, start: 1, end: 3 }]],
  ['非整词中文', '中文', true, false, ['中文abc'], 10, [{ row: 0, start: 0, end: 2 }]],
  ['整词emoji边界', 'cat', true, true, ['😀cat😀', 'xcat'], 10, [{ row: 0, start: 2, end: 5 }]],
  ['整词组合标记', 'cat', true, true, ['e\u0301cat'], 10, []],
  ['孤立边界零宽', '\\b', true, false, ['ab cd'], 10, []],
  ['空分组零宽', '(?:)', true, false, ['abc'], 10, []],
  ['星号全零宽', 'x*', true, false, ['abc'], 10, []],
  ['非重叠重复', 'aa', true, false, ['aaaaa'], 10, [{ row: 0, start: 0, end: 2 }, { row: 0, start: 2, end: 4 }]],
  ['多条行命中', '\\d+', true, false, ['a1b22', 'c333'], 10],
  ['跨行limit截断', '\\d+', true, false, ['a1b22', 'c333'], 2, [{ row: 0, start: 1, end: 2 }, { row: 0, start: 3, end: 5 }]],
  ['limit为零', 'a', true, false, ['a', 'ba'], 0, []],
  ['无命中', 'z+', true, false, ['abc', ''], 5, []],
  ['空行集', 'a+', true, false, [], 5, []]
];

const REJECT = [
  ['前瞻环视', '(?=a)'], ['负前瞻环视', '(?!a)'], ['后顾环视', '(?<=a)'], ['负后顾环视', '(?<!a)'],
  ['捕获反向引用', '(a)\\1'], ['独立反向引用', '\\1'], ['命名反向引用', '\\k<x>'],
  ['未闭合分组', '(ab'], ['多余右括号', 'ab)'], ['未闭合字符类', '[abc'], ['范围倒置', '[z-a]'],
  ['量词无目标星号', '*a'], ['量词无目标加号', '+a'], ['量词无目标问号', '?a'], ['连续量词', 'a**'],
  ['范围倒置花括号', 'a{3,2}'], ['悬空转义', '\\'], ['未知分组', '(?x:a)'], ['内联标志', '(?i)a'],
  ['无目标花括号', '{2}'], ['非法量词', 'a{1,2,3}'],
  ['超长模式', 'a'.repeat(20000)], ['巨量词上限', 'a{1000000}'], ['嵌套扩张上限', '(?:a{1000}){1000}']
];

function checkCase(create, entry) {
  const [label, pattern, matchCase, whole, lines, limit, expected] = entry;
  const target = create(pattern, matchCase, whole);
  assert.equal(typeof target.find, 'function', label + '：缺少 find 方法');
  const got = normalize(target.find(lines, limit), lines, limit, label);
  assert.deepEqual(got, reference(pattern, matchCase, whole, lines, limit), label + '：与受信 JS 正则不一致');
  if (expected !== undefined) assert.deepEqual(got, expected, label + '：预期结果不符');
  return got;
}

function verifyState(create) {
  const target = create('a+', true, false);
  const first = normalize(target.find(['aa', 'ba'], 10), ['aa', 'ba'], 10, '复用1');
  assert.deepEqual(first, [{ row: 0, start: 0, end: 2 }, { row: 1, start: 1, end: 2 }], '首次查找');
  assert.deepEqual(normalize(target.find(['xa', 'z'], 10), ['xa', 'z'], 10, '复用2'), [{ row: 0, start: 1, end: 2 }], '复用实例不得遗留位置');
  assert.deepEqual(normalize(target.find(['aa', 'ba'], 10), ['aa', 'ba'], 10, '复用3'), first, '复用结果必须稳定');
}

function verifyRejects(create) {
  for (const [label, pattern] of REJECT) {
    let caught = null;
    try { create(pattern, true, false).find(['abc'], 10); } catch (error) { caught = error; }
    assert.notEqual(caught, null, '应拒绝：' + label);
    assert.ok(caught instanceof Error || (typeof caught === 'object' && typeof caught.name === 'string' &&
      /Error$/.test(caught.name) && typeof caught.message === 'string'), '应抛出 Error：' + label);
  }
}

// 抗回溯与重复上限：这些模式不交给 JS 执行，只离线回放被测实现并限定耗时。
function verifyBacktracking(create) {
  const hard = [
    ['(a+)+b', 'a'.repeat(2000) + 'c', []],
    ['(a|aa)+b', 'a'.repeat(2000) + 'c', []],
    ['(a*)*b', 'a'.repeat(2000) + 'c', []],
    ['a*a*a*a*a*a*a*a*a*a*b', 'a'.repeat(2000) + 'c', []]
  ];
  for (const [pattern, line, expected] of hard) {
    const started = performance.now();
    const got = normalize(create(pattern, true, false).find([line], 100), [line], 100, '抗回溯 ' + pattern);
    const elapsed = performance.now() - started;
    assert.deepEqual(got, expected, '抗回溯结果：' + pattern);
    assert.ok(elapsed < SLOW_MS, '抗回溯耗时 ' + elapsed.toFixed(1) + 'ms 超限：' + pattern);
  }
  const started = performance.now();
  const line = 'a'.repeat(2000) + 'b';
  assert.deepEqual(normalize(create('(a+)+b', true, false).find([line], 10), [line], 10, '抗回溯正例'),
    [{ row: 0, start: 0, end: 2001 }], '抗回溯正例匹配');
  const repLine = 'a'.repeat(350);
  assert.deepEqual(normalize(create('a{100}', true, false).find([repLine], 10), [repLine], 10, '大重复'),
    [{ row: 0, start: 0, end: 100 }, { row: 0, start: 100, end: 200 }, { row: 0, start: 200, end: 300 }], '大重复三连');
  const nullLoop = normalize(create('(a*)*', true, false).find(['aa', ''], 10), ['aa', ''], 10, '可空循环短例');
  assert.deepEqual(nullLoop, [{ row: 0, start: 0, end: 2 }], '可空循环不得死循环且跳过空匹配');
  assert.deepEqual(nullLoop, reference('(a*)*', true, false, ['aa', ''], 10), '可空循环与受信正则一致');
  const elapsed = performance.now() - started;
  assert.ok(elapsed < SLOW_MS, '抗回溯正例耗时超限 ' + elapsed.toFixed(1) + 'ms');
}

function suite(create) {
  for (const entry of CASES) checkCase(create, entry);
  verifyState(create);
  verifyRejects(create);
  verifyBacktracking(create);
}

function selfTest(Pattern, source) {
  suite(factory(Pattern));
  const mutants = [
    ['find 入口返回空数组', (sourceText, mc, w) => { const real = new Pattern(sourceText, mc, w); return { find() { return []; } }; }],
    ['忽略 limit 上限', (sourceText, mc, w) => {
      const real = new Pattern(sourceText, mc, w);
      return { find(lines, limit) { return real.find(lines, Number.MAX_SAFE_INTEGER); } };
    }],
    ['UTF-16 偏移错位', (sourceText, mc, w) => {
      const real = new Pattern(sourceText, mc, w);
      return { find(lines, limit) {
        const raw = real.find(lines, limit);
        const out = [];
        for (let i = 0; i < raw.length; i++) out.push({ row: raw[i].row, start: raw[i].start + 1, end: raw[i].end + 1 });
        return out;
      } };
    }]
  ];
  for (const [label, create] of mutants) {
    assert.throws(() => suite(create), assert.AssertionError, '自检未检出行为变异：' + label);
  }
  const changed = source.replace(/\bexport(\s+class\s+MobileLinePattern\b)/, '$1');
  assert.notEqual(changed, source, '自测锚点缺失：export class MobileLinePattern');
  assert.throws(() => loadPattern(changed), assert.AssertionError, '自检未检出缺少导出');
}

function main() {
  if (!existsSync(FILE)) {
    console.error('FAIL 缺少真实源码 phone/src/main/ets/mobile/MobileLinePattern.ets，主线合入后运行');
    process.exit(1);
  }
  const source = readFileSync(FILE, 'utf8');
  const Pattern = loadPattern(source);
  suite(factory(Pattern));
  const self = process.argv.includes('--self-test');
  if (self) selfTest(Pattern, source);
  console.log('PASS 手机行模式查找：' + CASES.length + ' 组受信正则对照、非法/过大模式拒绝、抗回溯与上限' + (self ? '、自检变异全部检出' : ''));
}

export { verifyContract, loadPattern, factory, reference, normalize, CASES, REJECT, suite, selfTest };
if (process.argv[1] && fileURLToPath(import.meta.url).toLowerCase() === resolve(process.argv[1]).toLowerCase()) main();
