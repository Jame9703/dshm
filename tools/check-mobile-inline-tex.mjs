#!/usr/bin/env node
/** 直接运行 MobileInlineTex.ets 真实源码；--self-test 在内存中变异源码，确认用例可检出回归。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../phone/src/main/ets/mobile/MobileInlineTex.ets', import.meta.url), 'utf8');
const load = text => runInNewContext(
  stripTypeScriptTypes(text).replaceAll('export ', '') + '\n({ inlineTexText })');

const cases = [
  // 整数上下标
  ['$x^2 + y^2$', 'x² + y²'],
  ['$x_1$', 'x₁'],
  ['$a_{12}^{3}$', 'a₁₂³'],
  ['$10^{-3}$', '10⁻³'],
  ['$x^{+2}$', 'x⁺²'],
  ['$x_{0}$', 'x₀'],
  ['$x_{12}$', 'x₁₂'],
  ['$a_1 + b_2$', 'a₁ + b₂'],
  ['$x^{a}$', '$x^{a}$'],
  ['$x^{2+1}$', '$x^{2+1}$'],
  ['$x_{i}$', '$x_{i}$'],
  ['$x^$', '$x^$'],
  ['$x^{2$', '$x^{2$'],

  // 希腊字母与常用运算符
  ['$\\alpha + \\beta = \\gamma$', 'α + β = γ'],
  ['$\\Delta \\Omega \\pi$', 'Δ Ω π'],
  ['$a \\times b \\div c$', 'a × b ÷ c'],
  ['$x \\leq y \\neq z$', 'x ≤ y ≠ z'],
  ['$\\pm \\infty \\cdot \\le \\ge \\approx$', '± ∞ ⋅ ≤ ≥ ≈'],
  ['$a-b$', 'a−b'],
  ['$2*3$', '2∗3'],

  // 根号与分数
  ['$\\sqrt{x}$', '√x'],
  ['$\\sqrt{2}$', '√2'],
  ['$\\sqrt{a^2 + b^2}$', '√(a² + b²)'],
  ['$\\sqrt[3]{x}$', '³√x'],
  ['$\\sqrt{x^2}$', '√(x²)'],
  ['$\\frac{1}{2}$', '½'],
  ['$\\frac{3}{4}$', '¾'],
  ['$\\frac{2}{3} + \\frac{1}{4}$', '⅔ + ¼'],
  ['$\\frac{a}{b}$', 'a/b'],
  ['$\\frac{a+b}{c}$', '(a+b)/c'],
  ['$\\frac{1}{x+1}$', '1/(x+1)'],
  ['$\\frac{1}{12}$', '1/12'],
  ['$\\frac{2}{4}$', '2/4'],
  ['$\\frac{\\sqrt{x}}{2}$', '(√x)/2'],
  ['$\\frac{x^2}{2}$', 'x²/2'],
  ['$\\frac12$', '½'],
  ['$\\frac 1 2$', '½'],

  // 反斜杠圆括号与混排
  ['\\(x^2 + 1\\)', 'x² + 1'],
  ['公式 \\(a \\times b\\) 完', '公式 a × b 完'],
  ['面积 $s = \\pi r^2$。', '面积 s = π r²。'],
  ['$a$ 和 $b$', 'a 和 b'],
  ['$x^2$ 与 $5', 'x² 与 $5'],
  ['$5 和 $x^2$', '$5 和 x²'],
  ['$f\'$', 'f′'],

  // 必须原样保留：金额、转义、行内代码、链接目标、双美元
  ['价格 $5 和 $10', '价格 $5 和 $10'],
  ['$9.99 元', '$9.99 元'],
  ['US$5', 'US$5'],
  ['$5-$10', '$5-$10'],
  ['$100', '$100'],
  ['$5。$10', '$5。$10'],
  ['\\$x^2\\$', '\\$x^2\\$'],
  ['\\$x$', '\\$x$'],
  ['\\\\(x\\\\)', '\\\\(x\\\\)'],
  ['`$x^2$`', '`$x^2$`'],
  ['``$x$``', '``$x$``'],
  ['`\\(x\\)`', '`\\(x\\)`'],
  ['值 `\\(x\\)` 和 $y^2$', '值 `\\(x\\)` 和 y²'],
  ['[面积 $x^2$](https://example.com/$a^2$/q)', '[面积 x²](https://example.com/$a^2$/q)'],
  ['[文档](https://e.com/\\(x\\)/$y$)', '[文档](https://e.com/\\(x\\)/$y$)'],
  ['![图 $a_1$](/img/$b$.png)', '![图 a₁](/img/$b$.png)'],
  ['$$x^2$$', '$$x^2$$'],
  ['$$\\frac{1}{2}$$', '$$\\frac{1}{2}$$'],
  ['$$ $y$ $$', '$$ $y$ $$'],
  ['前\n$$\n\\frac{1}{2}\n$$\n后 $x^2$', '前\n$$\n\\frac{1}{2}\n$$\n后 x²'],
  ['$$\n$y^2$\n$$', '$$\n$y^2$\n$$'],

  // 无法安全显示的复杂表达式与畸形输入原样降级
  ['$\\text{abc}$', '$\\text{abc}$'],
  ['$\\hat{x}$', '$\\hat{x}$'],
  ['$\\sum_{i=1}^{n} x_i$', '$\\sum_{i=1}^{n} x_i$'],
  ['$\\frac{\\text{a}}{2}$', '$\\frac{\\text{a}}{2}$'],
  ['$x^2', '$x^2'],
  ['$ x^2$', '$ x^2$'],
  ['$x^2 $', '$x^2 $'],
  ['$a\nb$', '$a\nb$'],
  ['\\(x^2', '\\(x^2'],
  ['\\(x \\text{abc}\\) 后 $y^2$', '\\(x \\text{abc}\\) 后 y²']
];

function verify(text) {
  const { inlineTexText } = load(text);
  for (const [input, expected] of cases) {
    assert.equal(inlineTexText(input), expected, JSON.stringify(input));
  }
  const huge = '$x^2$' + 'a'.repeat(70000);
  assert.equal(inlineTexText(huge), huge, '超长输入必须原样返回');
  const longMath = '$' + 'a'.repeat(250) + '$';
  assert.equal(inlineTexText(longMath), longMath, '超长公式必须原样保留');
  assert.equal(inlineTexText(''), '', '空串');
  assert.equal(inlineTexText('普通文本'), '普通文本', '无数学符');
  assert.equal(inlineTexText('$x^2$ 和 $\\alpha$'), 'x² 和 α', '多个片段');
  assert.equal(inlineTexText('$x^2$ 和 $5'), 'x² 和 $5', '公式后接金额');
  assert.equal(inlineTexText(inlineTexText('面积 $\\frac{1}{2}$')), '面积 ½', '幂等');
  assert.equal(inlineTexText(null), null, '异常输入不抛错');
  assert.equal(inlineTexText(undefined), undefined, '异常输入原样降级');
}

verify(source);

if (process.argv.includes('--self-test')) {
  const mutations = [
    ['if (isSpaceChar(prev) || isDigitChar(after) || after === \'$\') {', 'if (isSpaceChar(prev) || after === \'$\') {'],
    ['const close: number = findCodeClose(text, runEnd, run);', 'const close: number = -1;'],
    ['if (run === 2) {', 'if (false) {'],
    ['if (next === \'(\') {', 'if (false) {'],
    ['case \'1/2\': return \'½\';', 'case \'1/2\': return \'1/2\';'],
    ['return \'(\' + rendered + \')\';', 'return rendered;'],
    ['const body: string = inner.length === 1 ? inner : \'(\' + inner + \')\';', 'const body: string = inner;'],
    ['if (text.length === 0 || text.length > MAX_INPUT_LENGTH) {', 'if (text.length === 0) {'],
    ['case \'alpha\': return \'α\';', 'case \'alpha\': return \'a\';']
  ];
  for (const [from, to] of mutations) {
    assert.equal(source.split(from).length, 2, '变异锚点必须唯一: ' + from);
    const mutated = source.replace(from, to);
    assert.throws(() => verify(mutated), '未检出变异: ' + from);
  }
  console.log('self-test 通过: ' + mutations.length + ' 个真实源码变异均被检出');
}
console.log('PASS 手机行内 TeX 转 Unicode（' + cases.length + ' 组用例）');