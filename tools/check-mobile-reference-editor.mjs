#!/usr/bin/env node
/**
 * 门禁：MobileReferenceEditor 纯类。
 * 覆盖 raw/display 双向映射、转义与 emoji、编辑边界、同名异 id、
 * 未知选区歧义保守解绑、异常拼写拒绝与 ArkTS 严格子集约束。
 * Usage: node tools/check-mobile-reference-editor.mjs [--self-test]
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const TARGET = 'phone/src/main/ets/mobile/MobileReferenceEditor.ets';
const UPSTREAM = 'dist/core/work/dsh-core-0.3.0-rc.5+dshm.52/node_modules/@deepseek-ai';
const read = path => readFileSync(ROOT + '/' + path, 'utf8').replace(/\r/g, '');

function compile(source) {
  const js = stripTypeScriptTypes(source).replace(/^export /gm, '');
  return runInNewContext(js + '\n;({ MobileReferenceEditor, mobileQuoteDisplay })', {});
}

const payload = id => Buffer.from(JSON.stringify(id)).toString('base64url');
const escapeLabel = label => label.replace(/[\\\]]/gu, ch => `\\${ch}`);
const mention = (label, id) => `@[${escapeLabel(label)}](dsh-session:${payload(id)})`;
const idsOf = wire => [...wire.matchAll(/@\[((?:\\.|[^\]\n])+)\]\(dsh-session:([A-Za-z0-9_-]+)\)/gu)]
  .map(match => JSON.parse(Buffer.from(match[2], 'base64url').toString('utf8')));

function checkMapping(editor, wire) {
  assert.equal(editor.toWire(0), 0, 'display 起点应映射到 wire 起点');
  assert.equal(editor.toDisplay(0), 0, 'wire 起点应映射到 display 起点');
  assert.equal(editor.toWire(editor.display.length), wire.length, 'display 终点应映射到 wire 终点');
  assert.equal(editor.toDisplay(wire.length), editor.display.length, 'wire 终点应映射到 display 终点');
  for (let i = 0; i <= editor.display.length; i++) {
    const w = editor.toWire(i);
    assert.ok(w >= 0 && w <= wire.length, 'display 映射越界');
    assert.equal(editor.toDisplay(w), i, 'display→wire→display 往返不一致：' + i);
  }
}

function verify(source = read(TARGET)) {
  // 1) 静态契约与纯类约束。
  assert.match(source, /export class MobileReferenceEditor\s*\{/);
  assert.match(source, /readonly display: string;/);
  assert.match(source, /constructor\(wire: string\)/);
  assert.match(source, /toWire\(offset: number\): number/);
  assert.match(source, /toDisplay\(offset: number\): number/);
  assert.match(source, /edit\(next: string, start: number, end: number\): string/);
  assert.equal(/\bany\b|\bunknown\b|\bas\s+[A-Za-z{\[]/.test(source), false, '必须遵守 ArkTS 严格子集');
  assert.equal(/\b(import|require|fetch|XMLHttpRequest|WebSocket|console|hilog|eval|Function)\b/.test(source), false,
    '纯类不得读日志、网络或 SDK');
  assert.equal(/@Component|@Entry|@State|aboutToAppear/.test(source), false, '必须是纯类而非 UI 组件');

  // 2) 与上游 mention 语法只读对齐。
  const grammar = read(UPSTREAM + '/dsh-session-reference/src/grammar.ts');
  assert.ok(grammar.includes("export const SESSION_REFERENCE_SCHEME = 'dsh-session:'"));
  assert.ok(grammar.includes('reference.label ?? reference.sessionId'));
  assert.ok(grammar.includes('.replace(/[\\\\\\]]/gu'));
  assert.ok(grammar.includes("const label = (reference.label ?? reference.sessionId).replace(/[\\\\\\]]/gu, match => `\\\\${match}`)"));
  const rule = read(UPSTREAM + '/dsh-client-ui-conversation/src/client/user-text/session-reference-rule.ts');
  assert.ok(rule.includes('const wire = /@\\[([^\\]\\n]+)\\]\\(dsh-session:[^)\\s]+\\)/uy'));

  const api = compile(source);
  const Editor = api.MobileReferenceEditor;

  // Only complete quote paragraphs are hidden, never ordinary ">" or an in-progress line.
  {
    const q1 = '> red\n> blue\n\n', q2 = '> red\r\n> blue\r\n\r\n';
    const A = mention('同名','session-a'), B = mention('同名','session-b');
    const compact = raw => new Editor(raw).compactQuotes();
    for (const literal of ['a > b', '    > code\n\n', '> writing\n', '>   \n\n']) {
      assert.equal(compact(literal).display,literal);
    }
    const office = '[文档引用] /data/工作 区/One.docx#docx:p:0\n> first\n> last\n\n';
    const quoted = compact(office);
    assert.deepEqual(Array.from(quoted.excerpts),['[文档引用] /data/工作 区/One.docx#docx:p:0\nfirst\nlast']);
    assert.equal(quoted.display,'');
    assert.equal(quoted.edit('next',0,0),office+'next');
    assert.equal(compact('draft\n\n'+office).withoutQuote(0),'draft');
    assert.equal(compact(office+'new').withoutQuote(0),'new');
    for (const ext of ['docx', 'XLSX', 'pptx', 'DOC', 'ppt']) {
      const header = '[文档引用] /data/' + A + '/One.' + ext + '#part:1';
      const wire = header + '\n> first\n> ' + B + '\n\n';
      const literal = compact(wire);
      assert.equal(api.mobileQuoteDisplay(literal.excerpts[0]), header + '\nfirst\n' + B);
      assert.equal(literal.edit('next',0,0),wire+'next');
      assert.equal(literal.withoutQuote(0),'');
    }
    assert.equal(api.mobileQuoteDisplay(compact('> ' + A + '\n\n').excerpts[0]), '@同名');
    assert.equal(api.mobileQuoteDisplay('[文档引用] 说明\n' + B), '[文档引用] 说明\n@同名');
    const editor = compact(q1 + q2 + A + '🚀' + B);
    assert.deepEqual(Array.from(editor.excerpts),['red\nblue','red\nblue']);
    assert.equal(editor.display,'@同名🚀@同名');
    assert.equal(editor.toWire(0), q1.length+q2.length);
    for(let i=0;i<=editor.display.length;i++) assert.equal(editor.toDisplay(editor.toWire(i)),i);
    assert.equal(editor.edit(editor.display+'!',editor.display.length,editor.display.length),q1+q2+A+'🚀'+B+'!');
    assert.equal(editor.edit('',0,editor.display.length),q1+q2);
    assert.equal(editor.withoutQuote(0),q2+A+'🚀'+B);
    assert.equal(editor.withoutQuote(1),q1+A+'🚀'+B);
    assert.equal(editor.withoutQuote(2),q1+q2+A+'🚀'+B);
    assert.equal(compact('draft\n\n'+q1).withoutQuote(0),'draft');
    assert.equal(compact(q1+q2).withoutQuote(1),q1);
    assert.equal(compact('draft\n\n'+q1+'end').withoutQuote(0),'draft\n\nend');
    const mid = compact('first\n\n'+q1+'tail');
    assert.equal(mid.edit('first\n\ntail!',11,11),'first\n\n'+q1+'tail!');
    assert.equal(mid.edit('first2\n\ntail',5,5),'first2\n\n'+q1+'tail');
    assert.equal(mid.edit('first\n\nnote',7,11),'first\n\n'+q1+'note');
    assert.equal(compact(q1).edit('after',0,0), q1+'after');
    assert.equal(compact(q1.repeat(35)).display,q1.repeat(3));
  }

  // 3) 普通无标记文本原样。
  {
    const editor = new Editor('hello 世界\n第二行');
    assert.equal(editor.display, 'hello 世界\n第二行');
    assert.equal(editor.toWire(6), 6);
    assert.equal(editor.toDisplay(8), 8);
    assert.equal(editor.edit('hello 世界\n第二行!', 11, 11), 'hello 世界\n第二行!');
    assert.equal(editor.edit('hi', -1, -1), 'hi');
  }

  // 4) 转义标签、连用与映射。
  {
    const one = mention('a]b\\c', 'S1');
    const two = mention('A', 'S2');
    const wire = one + '!' + two;
    const editor = new Editor(wire);
    assert.equal(editor.display, '@a]b\\c!@A');
    assert.deepEqual(idsOf(wire), ['S1', 'S2']);
    checkMapping(editor, wire);
    assert.equal(editor.toWire(1), 2, '未转义前缀应映射到 raw label 起点');
    assert.equal(editor.edit('x' + editor.display, 0, 0), 'x' + wire, '开头插入保持绑定');
    assert.equal(editor.edit(editor.display + 'x', editor.display.length, editor.display.length), wire + 'x');
    const brokenLabel = editor.edit('@ab\\c!@A', 2, 3);
    assert.equal(brokenLabel, '@ab\\c!' + two, '编辑转义标签内部应解除绑定并保留文字');
    assert.deepEqual(idsOf(brokenLabel), ['S2']);
    assert.equal(editor.edit('@a]b\\c@A', 6, 7), one + two, '删除相邻普通字符不应破坏两侧引用');
    assert.deepEqual(idsOf(editor.edit('@a]b\\c@A', 6, 7)), ['S1', 'S2']);
  }

  // 5) emoji 与 UTF-16 坐标。
  {
    const wire = mention('🚀班', 'emoji-id');
    const editor = new Editor(wire);
    assert.equal(editor.display, '@🚀班');
    assert.equal(editor.display.length, 4);
    checkMapping(editor, wire);
    assert.equal(editor.toWire(2), 3, 'emoji 代理对按 UTF-16 映射');
    const broken = editor.edit('@班', 1, 3);
    assert.equal(broken, '@班');
    assert.deepEqual(idsOf(broken), []);
    assert.equal(editor.edit('@🚀班!', 3, 3), wire + '!');
    assert.equal(editor.edit('!@🚀班', 0, 0), '!' + wire);
  }

  // 6) 多个同名不同 id：已知选区只影响被编辑者。
  {
    const first = mention('A', 'id-1');
    const second = mention('A', 'id-2');
    const both = first + second;
    const editor = new Editor(both);
    assert.equal(editor.display, '@A@A');
    checkMapping(editor, both);
    const dropFirst = editor.edit('@A', 0, 2);
    assert.equal(dropFirst, second, '删除第一个不应误留/误引用另一个');
    assert.deepEqual(idsOf(dropFirst), ['id-2']);
    const dropSecond = editor.edit('@A', 2, 4);
    assert.equal(dropSecond, first);
    assert.deepEqual(idsOf(dropSecond), ['id-1']);
    const editFirst = editor.edit('@@A', 1, 2);
    assert.equal(editFirst, '@' + second);
    assert.deepEqual(idsOf(editFirst), ['id-2']);
    const editSecond = editor.edit('@A@', 3, 4);
    assert.equal(editSecond, first + '@');
    assert.deepEqual(idsOf(editSecond), ['id-1']);
  }

  // 7) 选区不足且重复文本歧义：保守解除歧义绑定，禁止按标签逆查。
  {
    const editor = new Editor(mention('A', 'id-1') + mention('A', 'id-2'));
    const merged = editor.edit('@A', -1, -1);
    assert.equal(merged, '@A', '歧义删除应整体退化为普通文字');
    assert.deepEqual(idsOf(merged), []);
    const single = new Editor(mention('A', 'only'));
    const typed = single.edit('@AA', -1, -1);
    assert.equal(typed, '@AA', '@A→@AA 存在标签内/外歧义，应解除绑定');
    assert.deepEqual(idsOf(typed), []);
    const knownEnd = single.edit('@AA', 2, 2);
    assert.equal(knownEnd, mention('A', 'only') + 'A', '明确在标签外侧边界插入必须保留绑定');
    assert.deepEqual(idsOf(knownEnd), ['only']);
    const knownInside = single.edit('@AA', 1, 1);
    assert.equal(knownInside, '@AA', '明确在标签内部插入应解除绑定');
    assert.deepEqual(idsOf(knownInside), []);
    const knownStart = single.edit('x@A', 0, 0);
    assert.equal(knownStart, 'x' + mention('A', 'only'));
    assert.deepEqual(idsOf(knownStart), ['only']);
  }

  // 8) 部分编辑保留可见文字、整体删除彻底消除 ID。
  {
    const wire = 'a ' + mention('Alice', 'gone') + ' b';
    const editor = new Editor(wire);
    assert.equal(editor.display, 'a @Alice b');
    const deleted = editor.edit('a  b', 2, 8);
    assert.equal(deleted, 'a  b');
    assert.deepEqual(idsOf(deleted), []);
    const partial = editor.edit('a @Ae b', 4, 7);
    assert.equal(partial, 'a @Ae b', '标签内部修改保留可见文字且解除绑定');
    assert.deepEqual(idsOf(partial), []);
    assert.equal(new Editor(partial).display, 'a @Ae b');
    const retyped = editor.edit('a @Alice! b', 2, 8);
    assert.equal(retyped, 'a @Alice! b', '删除选区替换时不得复活旧 ID');
    assert.deepEqual(idsOf(retyped), []);
  }

  {
    const wire = mention('Bridge', 'abc');
    const editor = new Editor('x' + wire + '!');
    assert.equal(editor.edit('x@Bridg!', 8, 8), 'x!', '末端退格删除整条引用');
    assert.equal(editor.edit('x@Bridg!', 7, 8), 'x@Bridg!', '手动选区删除只解绑');
    assert.equal(new Editor('').edit(wire, 0, 0), '@Bridge', '不允许粘贴创建隐式引用');
    assert.equal(editor.edit('x@Bridge!' + wire, 9, 9), 'x' + wire + '!@Bridge', '粘贴不影响原绑定');
    assert.equal(new Editor('x' + mention('桥🚀', 'abc')).edit('x@桥', 5, 5), 'x');
  }

  // 9) 异常拼写严格拒绝但不破坏普通文本。
  {
    const bad = [
      '@[bad\u0007](dsh-session:AAAA)',
      '@[bad\nline](dsh-session:AAAA)',
      '@[bad\u007f](dsh-session:AAAA)',
      '@[x](dsh-session:ab+c)',
      '@[x](dsh-session:ab/c)',
      '@[x](dsh-session:ab=c)',
      '@[x](dsh-session:)',
      '@[x\\q](dsh-session:AAAA)',
      '@[x](https://evil.test)',
      '@[](dsh-session:AAAA)'
    ];
    for (const raw of bad) {
      const editor = new Editor(raw);
      assert.equal(editor.display, raw, '异常拼写必须按普通文本保留：' + raw);
      assert.equal(editor.edit(raw + '!', raw.length, raw.length), raw + '!');
      assert.equal(editor.edit(raw, -1, -1), raw);
    }
    const normal = new Editor('mail@example.test @[x] plain');
    assert.equal(normal.display, 'mail@example.test @[x] plain');
  }

  // 10) 多引用、已知选区替换与未知选区边界。
  {
    const a = mention('同名', 'one');
    const b = mention('同名', 'two');
    const editor = new Editor('前' + a + '中' + b + '后');
    assert.equal(editor.display, '前@同名中@同名后');
    checkMapping(editor, '前' + a + '中' + b + '后');
    const removedMiddle = editor.edit('前@同名@同名后', 4, 5);
    assert.equal(removedMiddle, '前' + a + b + '后');
    assert.deepEqual(idsOf(removedMiddle), ['one', 'two']);
    const unknownInsert = editor.edit('前@同名中@同名后!', -1, -1);
    assert.equal(unknownInsert, '前' + a + '中' + b + '后!');
    assert.deepEqual(idsOf(unknownInsert), ['one', 'two']);
  }

  // 11) 字面量 @[ 紧邻保留引用时不得被重新解析改变可见文字。
  {
    const editor = new Editor('x' + mention('A', 'adj'));
    assert.equal(editor.display, 'x@A');
    const merged = editor.edit('x@[@A', 1, 1);
    assert.equal(new Editor(merged).display, 'x@[@A');
    assert.equal(merged, 'x@[@A', '合并会导致重解析歧义时退化为字面文本');
    assert.deepEqual(idsOf(merged), []);
  }
}

verify();

if (process.argv.includes('--self-test')) {
  const MUTANTS = [
    ['文档摘录错误解析会话标记', '    return body;', '    return new MobileReferenceEditor(body).display;'],
    ['普通引用错误保留会话标记', 'return new MobileReferenceEditor(body).display;', 'return body;'],
    ['坏label控制字符未拒绝', 'if (isControlCode(code)) {\n          return undefined;\n        }',
      'if (false) {\n          return undefined;\n        }'],
    ['无效payload字符未拒绝', 'if (!isBase64UrlCode(code)) {\n        return undefined;\n      }',
      'if (false) {\n        return undefined;\n      }'],
    ['空payload未拒绝', 'if (cursor === payloadStart) {\n      return undefined;\n    }',
      'if (false) {\n      return undefined;\n    }'],
    ['非法转义未拒绝', "if (nextChar !== '\\\\' && nextChar !== ']') {\n          return undefined;\n        }",
      'if (false) {\n          return undefined;\n        }'],
    ['标签外侧边界插入丢失绑定', 'if (token.dispEnd <= aLo) {', 'if (token.dispEnd < aLo - 1) {'],
    ['未知选区歧义未保守解绑', 'else if (token.dispStart >= floor) {', 'else if (token.dispStart >= aLo) {'],
    ['后缀歧义被前缀吞并', 'const suffixWireStart: number = oldLength - suffix;',
      'const suffixWireStart: number = oldLength - Math.min(suffix, minLength - prefix);'],
    ['重解析歧义未兜底', 'if (probe.display === next) {\n      return candidate;\n    }',
      'if (true) {\n      return candidate;\n    }']
  ];
  for (const [name, from, to] of MUTANTS) {
    assert.ok(sourceHas(read(TARGET), from), '自测变异锚点缺失：' + name);
    const mutated = read(TARGET).replace(from, to);
    assert.notEqual(mutated, read(TARGET), '自测变异未生效：' + name);
    assert.throws(() => verify(mutated), '自测变异应被检查发现：' + name);
  }
}

function sourceHas(text, fragment) {
  return text.includes(fragment);
}

console.log(`PASS 手机引用编辑器：raw/display 映射、转义/emoji、边界绑定与歧义保守解绑、异常拼写拒绝${process.argv.includes('--self-test') ? '（含自测变异）' : ''}`);