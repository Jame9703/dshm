#!/usr/bin/env node
/**
 * 校验 MobileTex.ets 真实源码：纯 VM 回放白名单 TeX 子集解析。
 * --self-test 只在内存中变异源码，确认用例可检出回归。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const url = new URL('../phone/src/main/ets/mobile/MobileTex.ets', import.meta.url);
const source = readFileSync(url, 'utf8');
const load = text => runInNewContext(
  stripTypeScriptTypes(text).replaceAll('export ', '') + '\nparseTex');

function checkSource(text) {
  assert.match(text, /export interface TexNode \{\s*kind: string;\s*text: string;\s*children: TexNode\[\];\s*\}/);
  assert.match(text, /export function parseTex\(source: string\): TexNode \| undefined/);
  assert.ok(!/^import\s/m.test(text), '不得引入外部依赖');
  assert.ok(!/\b(any|unknown)\b/.test(text), '严格 ArkTS 禁用 any/unknown');
  assert.ok(!/\bas\s+[A-Za-z]/.test(text), '严格 ArkTS 禁用 as 断言');
  assert.ok(!/eval\s*\(|new Function|require\s*\(|import\s*\(/.test(text), '不得执行动态代码');
  assert.ok(!/ArkUI|@Component|@Prop/.test(text), '不得依赖 ArkUI');
}

function checkAll(p) {
  let n = 0;
  const eq = (input, expected) => {
    const value = p(input);
    assert.notEqual(value, undefined, input);
    assert.deepEqual(JSON.parse(JSON.stringify(value)), expected, input);
    n++;
  };
  const nul = input => {
    assert.equal(p(input), undefined, JSON.stringify(input));
    n++;
  };
  const row = children => ({ kind: 'row', text: '', children });
  const text = value => ({ kind: 'text', text: value, children: [] });
  const variable = value => ({ kind: 'var', text: value, children: [] });
  const node = (kind, value, children) => ({ kind, text: value, children });
  const empty = () => row([]);

  // 基础结构、空白与运算符
  eq('x', row([variable('x')]));
  eq(' abc ', row([variable('a'), variable('b'), variable('c')]));
  eq('123', row([text('123')]));
  eq('3.14', row([text('3.14')]));
  eq('2.', row([text('2'), text('.')]));
  eq('x+1-y', row([variable('x'), text('+'), text('1'), text('−'), variable('y')]));
  eq('a*b/c', row([variable('a'), text('∗'), variable('b'), text('/'), variable('c')]));
  eq('a=b, c<d; e>f!g?', row([
    variable('a'), text('='), variable('b'), text(','), variable('c'), text('<'),
    variable('d'), text(';'), variable('e'), text('>'), variable('f'), text('!'),
    variable('g'), text('?')
  ]));
  eq('f(x)|[y]', row([
    variable('f'), text('('), variable('x'), text(')'), text('|'),
    text('['), variable('y'), text(']')
  ]));
  eq('中文', row([text('中文')]));
  eq('αβ', row([variable('α'), variable('β')]));
  eq('x\ny\tz', row([variable('x'), variable('y'), variable('z')]));
  eq('~x', row([variable('x')]));
  nul('');
  nul('   \n\t ');
  nul('~');
  nul('\\quad');
  nul('\\,');
  nul('$x$');
  nul('a&b');
  nul('a%b');
  nul('a#b');
  nul('`x`');
  nul('"x"');
  nul('@');
  nul('x\u0001');
  nul('x\ud83d\ude00');

  // 希腊字母、运算符与函数
  eq('\\alpha', row([variable('α')]));
  eq('\\varepsilon', row([variable('ε')]));
  eq('\\phi', row([variable('φ')]));
  eq('\\Gamma', row([variable('Γ')]));
  eq('\\Omega', row([variable('Ω')]));
  nul('\\Alpha');
  nul('\\omicronx');
  eq('\\times \\div \\pm \\mp \\cdot', row([
    text('×'), text('÷'), text('±'), text('∓'), text('⋅')
  ]));
  eq('a\\le b\\ge c\\ne d', row([
    variable('a'), text('≤'), variable('b'), text('≥'), variable('c'), text('≠'), variable('d')
  ]));
  eq('\\infty \\partial \\nabla \\to \\Rightarrow \\in', row([
    text('∞'), text('∂'), text('∇'), text('→'), text('⇒'), text('∈')
  ]));
  eq('\\dots \\cdots \\vdots \\ddots', row([text('…'), text('⋯'), text('⋮'), text('⋱')]));
  eq('\\sin x', row([text('sin'), variable('x')]));
  eq('\\cos\\theta+\\tan\\phi', row([
    text('cos'), variable('θ'), text('+'), text('tan'), variable('φ')
  ]));
  eq('\\log x=\\ln x', row([
    text('log'), variable('x'), text('='), text('ln'), variable('x')
  ]));
  eq('\\lim_{x\\to0} f(x)', row([
    node('scripts', '', [
      text('lim'),
      empty(),
      row([variable('x'), text('→'), text('0')])
    ]),
    variable('f'), text('('), variable('x'), text(')')
  ]));
  eq('\\sin^2 x', row([
    node('scripts', '', [text('sin'), text('2'), empty()]),
    variable('x')
  ]));
  nul('\\notACommand');
  nul('\\def\\x{1}');
  nul('\\input{secret}');
  nul('\\write{18}{x}');
  nul('\\href{http://a}{b}');
  nul('\\csname x\\endcsname');

  // 大型运算符
  eq('\\sum', row([node('big', '∑', [])]));
  eq('\\prod', row([node('big', '∏', [])]));
  eq('\\int', row([node('big', '∫', [])]));
  eq('\\sum_{k=1}^{n} k', row([
    node('scripts', '', [
      node('big', '∑', []),
      variable('n'),
      row([variable('k'), text('='), text('1')])
    ]),
    variable('k')
  ]));
  eq('\\int_0^1 x', row([
    node('scripts', '', [
      node('big', '∫', []),
      text('1'),
      text('0')
    ]),
    variable('x')
  ]));
  eq('\\sum\\limits_{i=1}^n i', row([
    node('scripts', '', [
      node('big', '∑', []),
      variable('n'),
      row([variable('i'), text('='), text('1')])
    ]),
    variable('i')
  ]));
  nul('\\oint');
  nul('\\iint');
  nul('\\sum_');

  // 分数
  eq('\\frac{a}{b}', row([node('frac', '', [variable('a'), variable('b')])]));
  eq('\\frac{ab}{c+d}', row([
    node('frac', '', [
      row([variable('a'), variable('b')]),
      row([variable('c'), text('+'), variable('d')])
    ])
  ]));
  eq('\\dfrac{1}{2}', row([node('frac', '', [text('1'), text('2')])]));
  eq('\\tfrac12', row([node('frac', '', [text('1'), text('2')])]));
  nul('\\frac');
  nul('\\frac{a}');
  nul('\\frac{}{b}');
  nul('\\frac{a}{}');
  nul('\\frac{a}{b');

  // 根号
  eq('\\sqrt{x}', row([node('sqrt', '', [variable('x')])]));
  eq('\\sqrt{x^2}', row([
    node('sqrt', '', [node('scripts', '', [variable('x'), text('2'), empty()])])
  ]));
  eq('\\sqrt{x+y}', row([
    node('sqrt', '', [row([variable('x'), text('+'), variable('y')])])
  ]));
  nul('\\sqrt');
  nul('\\sqrt{}');
  nul('\\sqrt{x');
  nul('\\sqrt[3]{x}');

  // 上下标、撇号与分组
  eq('a_i^2', row([
    node('scripts', '', [variable('a'), text('2'), variable('i')])
  ]));
  eq('x^2_i', row([
    node('scripts', '', [variable('x'), text('2'), variable('i')])
  ]));
  eq('x^{n+1}_{k}', row([
    node('scripts', '', [
      variable('x'),
      row([variable('n'), text('+'), text('1')]),
      variable('k')
    ])
  ]));
  eq('x', row([variable('x')]));
  nul('x^');
  nul('x_');
  nul('x^2^3');
  nul('x_i_j');
  nul('x^{}');
  nul('x_{}');
  nul('x^_2');
  eq('x\'', row([
    node('scripts', '', [variable('x'), text('′'), empty()])
  ]));
  eq('f\'\'(x)', row([
    node('scripts', '', [variable('f'), text('′′'), empty()]),
    text('('), variable('x'), text(')')
  ]));
  nul('\'');
  nul('x^2\'');
  eq('^2', row([
    node('scripts', '', [empty(), text('2'), empty()])
  ]));
  eq('{ab}', row([row([variable('a'), variable('b')])]));
  eq('{{x}}', row([variable('x')]));
  eq('\\frac{a+b}{\\sqrt{c}}', row([
    node('frac', '', [
      row([variable('a'), text('+'), variable('b')]),
      node('sqrt', '', [variable('c')])
    ])
  ]));
  nul('{}');
  nul('{x');
  nul('x}');
  nul('{{x}');
  nul('{');

  // \text 与转义
  eq('\\text{hello 中文}', row([text('hello 中文')]));
  eq('\\text{a\\{b\\}c\\%d\\$e\\#f\\&g\\_h}', row([text('a{b}c%d$e#f&g_h')]));
  eq('\\text{a~b}', row([text('a b')]));
  eq('\\text{ a  b }', row([text(' a  b ')]));
  eq('\\operatorname{sin} x', row([text('sin'), variable('x')]));
  eq('\\{x\\}\\%\\$\\#\\&\\_', row([
    text('{'), variable('x'), text('}'), text('%'), text('$'),
    text('#'), text('&'), text('_')
  ]));
  eq('\\|', row([text('‖')]));
  nul('\\text');
  nul('\\text{}');
  nul('\\text{   }');
  nul('\\text{a{b}c}');
  nul('\\text{a\\foo}');
  nul('\\text{a$b}');
  nul('\\text{a%b}');
  nul('\\text{a&b}');
  nul('\\text{x');
  nul('\\text{x}\\text{');

  // 间距与样式命令
  eq('a\\,b\\;c\\:d\\!e\\quad f\\qquad g', row([
    variable('a'), variable('b'), variable('c'), variable('d'), variable('e'),
    variable('f'), variable('g')
  ]));
  eq('a\\ b', row([variable('a'), variable('b')]));
  eq('\\displaystyle x', row([variable('x')]));
  eq('\\sum\\nolimits_{i}x', row([
    node('scripts', '', [node('big', '∑', []), empty(), variable('i')]),
    variable('x')
  ]));
  nul('\\unknown{x}');

  // \left / \right 定界符
  eq('\\left(x\\right)', row([
    node('delim', '()', [variable('x')])
  ]));
  eq('\\left( x+y \\right)', row([
    node('delim', '()', [row([variable('x'), text('+'), variable('y')])])
  ]));
  eq('\\left[x\\right]', row([node('delim', '[]', [variable('x')])]));
  eq('\\left\\{x\\right\\}', row([node('delim', '{}', [variable('x')])]));
  eq('\\left|x\\right|', row([node('delim', '||', [variable('x')])]));
  eq('\\left( \\right)', row([node('delim', '()', [empty()])]));
  eq('\\left(\\left[x\\right]\\right)^2', row([
    node('scripts', '', [
      node('delim', '()', [node('delim', '[]', [variable('x')])]),
      text('2'),
      empty()
    ])
  ]));
  nul('\\left(x\\right]');
  nul('\\left[x\\right)');
  nul('\\left(x\\right');
  nul('\\left(x');
  nul('\\left x\\right)');
  nul('\\left');
  nul('\\right)');
  nul('x\\right)');
  nul('\\left. x\\right)');
  nul('\\left(x\\right\\}');

  // 严格上限
  eq('x'.repeat(511), row(Array.from({ length: 511 }, () => variable('x'))));
  nul('x'.repeat(512));
  nul('{'.repeat(33) + 'x' + '}'.repeat(33));
  eq('{'.repeat(32) + 'x' + '}'.repeat(32), row([variable('x')]));
  eq('\\text{' + 'a'.repeat(4089) + '}', row([text('a'.repeat(4089))]));
  nul('\\text{' + 'a'.repeat(4090) + '}');
  nul('\\frac{'.repeat(20) + 'x' + '}{1}'.repeat(20));
  nul('+'.repeat(600));
  return n;
}

function checkLayoutCompat(p) {
  // 与 MobileFormulaLayout 使用的字段约定保持兼容。
  const u = p(String.raw`x = \frac{-b \pm \sqrt{b^2 - 4ac}}{2a}`);
  assert.equal(u.kind, 'row');
  const frac = u.children[2];
  assert.equal(frac.kind, 'frac');
  assert.equal(frac.children.length, 2);
  const numerator = frac.children[0];
  assert.equal(numerator.kind, 'row');
  assert.equal(numerator.children[3].kind, 'sqrt');
  assert.equal(frac.children[1].kind, 'row');
  const sqrt = numerator.children[3];
  assert.equal(sqrt.kind, 'sqrt');
  assert.equal(sqrt.children.length, 1);
  const radicand = sqrt.children[0];
  assert.equal(radicand.kind, 'row');
  assert.equal(radicand.children[0].kind, 'scripts');
  assert.equal(radicand.children[0].children.length, 3);
  assert.equal(radicand.children[0].children[0].kind, 'var');
  assert.equal(radicand.children[0].children[1].kind, 'text');
  assert.equal(radicand.children[0].children[2].kind, 'row');
  const s = p(String.raw`\sum_{k=1}^{n} k = \frac{n(n+1)}{2}`);
  const scripts = s.children[0];
  assert.equal(scripts.kind, 'scripts');
  assert.equal(scripts.children[0].kind, 'big');
  assert.equal(scripts.children[0].text, '∑');
  assert.equal(scripts.children[1].kind, 'var');
  assert.equal(scripts.children[2].kind, 'row');
}

checkSource(source);
const parse = load(source);
const count = checkAll(parse);
checkLayoutCompat(parse);
console.log('基础用例通过: ' + count + ' 项');

if (process.argv.includes('--self-test')) {
  const mutations = [
    ['const MAX_SOURCE_CHARS: number = 4096;', 'const MAX_SOURCE_CHARS: number = 2048;'],
    ['const MAX_DEPTH: number = 32;', 'const MAX_DEPTH: number = 16;'],
    ['const MAX_NODES: number = 512;', 'const MAX_NODES: number = 500;'],
    ["case 'alpha': return 'α';", "case 'alpha': return 'a';"],
    ["case 'sum': return '∑';", "case 'sum': return 'Σ';"],
    ['const children: TexNode[] = [base, supNode, subNode];',
      'const children: TexNode[] = [base, subNode, supNode];'],
    ['return this.makeNode(\'delim\', pair, [content]);',
      'return this.makeNode(\'delim\', \'()\', [content]);'],
    ['return this.makeNode(\'row\', \'\', []);', 'return undefined;'],
    ['this.pos += 6;', 'this.pos += 5;'],
    ["return this.makeNode('text', '−', []);", "return this.makeNode('text', '-', []);"],
    ["if (isSurrogateCode(code)) {\n        return undefined;\n      }",
      "if (isSurrogateCode(code)) {\n        this.pos += 1;\n        return this.makeNode('text', 'x', []);\n      }"],
    ["if (sup !== undefined) {\n          return undefined;\n        }\n        this.pos += 1;",
      "this.pos += 1;"],
    ['if (nodes.length === 0) {\n      return undefined;\n    }\n    return this.collapse(nodes);',
      'return this.collapse(nodes);'],
    ["case 'le': case 'leq': return '≤';", "case 'le': case 'leq': return '<';"],
    ["if (c === '$' || c === '%' || c === '#' || c === '&') {\n        return undefined;\n      }",
      ''],
    ['if (this.pos < n && this.source.charAt(this.pos) === \'[\') {\n        return undefined;\n      }',
      '']
  ];
  for (const [from, to] of mutations) {
    assert.equal(source.split(from).length, 2, '变异锚点必须唯一: ' + from);
    const mutated = source.replace(from, to);
    assert.throws(() => checkAll(load(mutated)), assert.AssertionError, '未检出变异: ' + from);
  }
  console.log('self-test 通过: ' + mutations.length + ' 个真实源码变异均被检出');
}