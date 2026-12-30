#!/usr/bin/env node
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const file = 'MobileCodeSyntax';
const source = readFileSync(new URL('../phone/src/main/ets/mobile/' + file + '.ets', import.meta.url), 'utf8');
const api = runInNewContext(stripTypeScriptTypes(source.replaceAll('export ', '')) + '\n({ codeRuns, codeHint, longCodeRuns })');

const KINDS = new Set(['plain', 'keyword', 'type', 'string', 'number', 'comment', 'function', 'property', 'constant', 'added', 'removed']);

function normalize(runs) {
  assert.ok(Array.isArray(runs), 'codeRuns must return an array');
  return Array.from(runs, (run, index) => {
    assert.ok(run && typeof run === 'object', 'run ' + index + ' must be an object');
    assert.equal(typeof run.text, 'string', 'run ' + index + ' text must be a string');
    assert.equal(typeof run.kind, 'string', 'run ' + index + ' kind must be a string');
    return { text: run.text, kind: run.kind };
  });
}

function verify(api) {
  assert.equal(typeof api.codeRuns, 'function', 'codeRuns export');
  assert.equal(typeof api.codeHint, 'function', 'codeHint export');
  assert.equal(typeof api.longCodeRuns, 'function', 'longCodeRuns export');

  const expectEmpty = (text, info, label) => {
    const runs = normalize(api.codeRuns(text, info));
    assert.deepEqual(runs, [], label + ': expected []');
  };
  const expectRuns = (text, info, label) => {
    const runs = normalize(api.codeRuns(text, info));
    assert.ok(runs.length > 0, label + ': expected non-empty runs');
    assert.ok(runs.length <= 192, label + ': expected at most 192 runs');
    let joined = '';
    for (let i = 0; i < runs.length; i++) {
      const run = runs[i];
      assert.ok(run.text.length > 0, label + ': run text must not be empty');
      assert.ok(KINDS.has(run.kind), label + ': unexpected kind ' + JSON.stringify(run.kind));
      if (i > 0) assert.notEqual(run.kind, runs[i - 1].kind, label + ': adjacent runs must be merged');
      joined += run.text;
    }
    assert.equal(joined, text, label + ': runs must join to the exact input');
    return runs;
  };
  const hasKind = (runs, kind, needle) => runs.some(run => run.kind === kind && run.text.includes(needle));
  const expectKind = (runs, kind, needle, label) => {
    assert.ok(hasKind(runs, kind, needle),
      label + ': expected ' + kind + ' run containing ' + JSON.stringify(needle) + '; got ' + JSON.stringify(runs));
  };

  // codeHint: first language tag only, lowercase, unknown or empty -> ''.
  const hints = [
    ['ts', 'ts'], ['TS title=demo.ts', 'ts'], ['typescript', 'typescript'], ['tsx meta', 'tsx'],
    ['js', 'js'], ['JavaScript filename=a.js', 'javascript'], ['jsx', 'jsx'],
    ['arkts', 'arkts'], ['ArkTS meta', 'arkts'],
    ['py', 'py'], ['Python filename=a.py', 'python'],
    ['java', 'java'], ['c', 'c'], ['cpp', 'cpp'], ['C++ meta', 'c++'],
    ['c#', 'c#'], ['csharp', 'csharp'], ['cs', 'cs'],
    ['rust', 'rust'], ['rs', 'rs'], ['go', 'go'], ['Golang meta', 'golang'],
    ['json', 'json'], ['JSON', 'json'], ['sql', 'sql'], ['SQL meta', 'sql'],
    ['bash', 'bash'], ['sh', 'sh'], ['Shell meta', 'shell'], ['diff', 'diff'],
    ['  Python  filename=x.py', 'python'], ['\tTS\tmeta', 'ts'],
  ];
  for (const [info, expected] of hints) {
    const got = api.codeHint(info);
    assert.equal(typeof got, 'string', 'codeHint must return a string');
    assert.equal(got, expected, 'codeHint(' + JSON.stringify(info) + ')');
  }
  for (const info of ['', '   ', 'unknown', 'unknownlang meta', 'unknown ts', 'title=ts', '{}']) {
    assert.equal(api.codeHint(info), '', 'unknown codeHint(' + JSON.stringify(info) + ')');
  }

  // TypeScript / JavaScript / ArkTS.
  const ts = 'const answer: number = 42; // note\n' +
    'const s = "a\\"b";\n' +
    'const n = 7;\n' +
    'function greet(name: string): string {\n' +
    '  /* block\n' +
    '     comment */\n' +
    '  return s + name;\n' +
    '}\n' +
    'class User {}\n' +
    'interface Config {}';
  for (const info of ['ts', 'TypeScript title=demo']) {
    const r = expectRuns(ts, info, 'TS ' + info);
    expectKind(r, 'keyword', 'const', 'TS keyword');
    expectKind(r, 'keyword', 'function', 'TS keyword');
    expectKind(r, 'keyword', 'return', 'TS keyword');
    expectKind(r, 'keyword', 'class', 'TS keyword');
    expectKind(r, 'number', '42', 'TS number');
    expectKind(r, 'number', '7', 'TS number');
    expectKind(r, 'string', 'a\\"b', 'TS escaped string');
    expectKind(r, 'comment', '// note', 'TS line comment');
    expectKind(r, 'comment', '/* block', 'TS block comment');
    expectKind(r, 'function', 'greet', 'TS function');
    expectKind(r, 'type', 'User', 'TS type');
  }
  const js = 'let x = 42; /* multi\nline */\n' +
    'function run(v) { return v; } // end\n' +
    'const s = \'it\\\'s\';';
  for (const info of ['js', 'JavaScript meta']) {
    const r = expectRuns(js, info, 'JS ' + info);
    expectKind(r, 'keyword', 'let', 'JS keyword');
    expectKind(r, 'keyword', 'return', 'JS keyword');
    expectKind(r, 'number', '42', 'JS number');
    expectKind(r, 'comment', '/* multi', 'JS block comment');
    expectKind(r, 'comment', '// end', 'JS line comment');
    expectKind(r, 'function', 'run', 'JS function');
    expectKind(r, 'string', 'it\\\'s', 'JS escaped quote string');
  }
  const ark = 'const label: string = "hello";\n' +
    'function show(n: number): number { return n + 1; }';
  for (const info of ['arkts', 'ArkTS meta']) {
    const r = expectRuns(ark, info, 'ArkTS ' + info);
    expectKind(r, 'keyword', 'const', 'ArkTS keyword');
    expectKind(r, 'keyword', 'function', 'ArkTS keyword');
    expectKind(r, 'string', 'hello', 'ArkTS string');
    expectKind(r, 'function', 'show', 'ArkTS function');
    expectKind(r, 'number', '1', 'ArkTS number');
  }

  // Python.
  const py = 'def greet(name):\n' +
    '    text = "a\\"b"\n' +
    '    count = 42  # note\n' +
    "    other = 'x'\n" +
    '    return text\n' +
    'class Item:\n' +
    '    pass\n';
  for (const info of ['py', 'Python filename=a.py']) {
    const r = expectRuns(py, info, 'Python ' + info);
    expectKind(r, 'keyword', 'def', 'Python keyword');
    expectKind(r, 'keyword', 'return', 'Python keyword');
    expectKind(r, 'keyword', 'class', 'Python keyword');
    expectKind(r, 'function', 'greet', 'Python function');
    expectKind(r, 'type', 'Item', 'Python type');
    expectKind(r, 'string', 'a\\"b', 'Python escaped string');
    expectKind(r, 'string', 'x', 'Python single quote string');
    expectKind(r, 'number', '42', 'Python number');
    expectKind(r, 'comment', '# note', 'Python comment');
  }

  // Java and C family.
  const java = 'public class Demo {\n' +
    '  private String name = "Ada";\n' +
    '  int run(int n) { return n + 42; } // note\n' +
    '  /* block */\n' +
    '}\n';
  const jr = expectRuns(java, 'java title=Demo.java', 'Java');
  expectKind(jr, 'keyword', 'public', 'Java keyword');
  expectKind(jr, 'keyword', 'class', 'Java keyword');
  expectKind(jr, 'keyword', 'return', 'Java keyword');
  expectKind(jr, 'type', 'Demo', 'Java type');
  expectKind(jr, 'function', 'run', 'Java function');
  expectKind(jr, 'string', 'Ada', 'Java string');
  expectKind(jr, 'number', '42', 'Java number');
  expectKind(jr, 'comment', '// note', 'Java comment');
  expectKind(jr, 'comment', '/* block */', 'Java block comment');

  const c = '#include <stdio.h>\n' +
    'int add(int a, int b) {\n' +
    '  printf("sum: %d\\n", a + b);\n' +
    '  return a + b + 7; // note\n' +
    '}\n';
  for (const info of ['c', 'cpp meta', 'c++ meta']) {
    const r = expectRuns(c, info, 'C family ' + info);
    expectKind(r, 'keyword', 'return', 'C keyword');
    expectKind(r, 'function', 'add', 'C function');
    expectKind(r, 'string', 'sum: %d\\n', 'C escaped string');
    expectKind(r, 'number', '7', 'C number');
    expectKind(r, 'comment', '// note', 'C comment');
  }
  const cs = 'public class Demo {\n' +
    '  string Name = "Ada";\n' +
    '  int Run() { return 42; } // note\n' +
    '}\n';
  for (const info of ['csharp meta', 'cs meta', 'c# meta']) {
    const r = expectRuns(cs, info, 'C# ' + info);
    expectKind(r, 'keyword', 'class', 'C# keyword');
    expectKind(r, 'keyword', 'return', 'C# keyword');
    expectKind(r, 'string', 'Ada', 'C# string');
    expectKind(r, 'number', '42', 'C# number');
    expectKind(r, 'comment', '// note', 'C# comment');
  }

  // Rust and Go.
  const rust = 'fn add(a: i32, b: i32) -> i32 {\n' +
    '    let total = a + b + 42;\n' +
    '    let text = "a\\"b"; // note\n' +
    '    total\n' +
    '}\n';
  for (const info of ['rust', 'rs meta']) {
    const r = expectRuns(rust, info, 'Rust ' + info);
    expectKind(r, 'keyword', 'fn', 'Rust keyword');
    expectKind(r, 'keyword', 'let', 'Rust keyword');
    expectKind(r, 'function', 'add', 'Rust function');
    expectKind(r, 'number', '42', 'Rust number');
    expectKind(r, 'string', 'a\\"b', 'Rust escaped string');
    expectKind(r, 'comment', '// note', 'Rust comment');
  }
  const go = 'package main\n' +
    'func add(a int, b int) int {\n' +
    '    total := 42\n' +
    '    text := "a\\"b" // note\n' +
    '    return total\n' +
    '}\n';
  for (const info of ['go', 'golang meta']) {
    const r = expectRuns(go, info, 'Go ' + info);
    expectKind(r, 'keyword', 'func', 'Go keyword');
    expectKind(r, 'keyword', 'return', 'Go keyword');
    expectKind(r, 'function', 'add', 'Go function');
    expectKind(r, 'number', '42', 'Go number');
    expectKind(r, 'string', 'a\\"b', 'Go escaped string');
    expectKind(r, 'comment', '// note', 'Go comment');
  }

  // JSON.
  const json = '{\n' +
    '  "name": "Ada",\n' +
    '  "age": 42,\n' +
    '  "ok": true,\n' +
    '  "none": null,\n' +
    '  "esc": "a\\"b",\n' +
    '  "nested": { "items": [1, "x"] }\n' +
    '}\n';
  const jn = expectRuns(json, 'json meta', 'JSON');
  expectKind(jn, 'property', 'name', 'JSON key');
  expectKind(jn, 'string', 'Ada', 'JSON string');
  expectKind(jn, 'number', '42', 'JSON number');
  expectKind(jn, 'string', 'a\\"b', 'JSON escaped string');
  expectKind(jn, 'number', '1', 'JSON nested number');

  // SQL.
  const sql = "SELECT id, name FROM users WHERE id = 42 AND note = 'It''s ok'; -- note\n" +
    "INSERT INTO logs(message) VALUES ('x'); /* block */\n";
  const sr = expectRuns(sql, 'SQL meta', 'SQL');
  expectKind(sr, 'keyword', 'SELECT', 'SQL keyword');
  expectKind(sr, 'keyword', 'FROM', 'SQL keyword');
  expectKind(sr, 'keyword', 'WHERE', 'SQL keyword');
  expectKind(sr, 'string', "It''s ok", 'SQL escaped quote string');
  expectKind(sr, 'number', '42', 'SQL number');
  expectKind(sr, 'comment', '-- note', 'SQL comment');
  expectKind(sr, 'comment', '/* block */', 'SQL block comment');

  // Shell.
  const sh = '#!/bin/sh\n' +
    'if true; then\n' +
    '  echo "a\\"b" # note\n' +
    'fi\n';
  for (const info of ['bash meta', 'sh meta', 'shell meta']) {
    const r = expectRuns(sh, info, 'Shell ' + info);
    expectKind(r, 'keyword', 'if', 'Shell keyword');
    expectKind(r, 'keyword', 'fi', 'Shell keyword');
    expectKind(r, 'string', 'a\\"b', 'Shell escaped string');
    expectKind(r, 'comment', '# note', 'Shell comment');
  }

  // Diff: +/- are line based.
  const diff = '@@ -1,3 +1,3 @@\n' +
    ' keep - value\n' +
    '-old line\n' +
    '+new line\n' +
    ' context + more\n';
  const dr = expectRuns(diff, 'diff meta', 'diff');
  expectKind(dr, 'added', '+new line', 'diff added line');
  expectKind(dr, 'removed', '-old line', 'diff removed line');
  assert.ok(!dr.some(run => run.kind === 'removed' && run.text.includes('keep')), 'diff context line must not be removed');
  assert.ok(!dr.some(run => run.kind === 'added' && run.text.includes('context')), 'diff context line must not be added');

  // Exact fidelity: CRLF, blank lines, unicode, leading/trailing whitespace, metadata.
  const weird = 'const 名 = "中文😀";\r\n\r\n// tail\r\n';
  const wr = expectRuns(weird, 'TS title=demo', 'CRLF fidelity');
  expectKind(wr, 'keyword', 'const', 'unicode keyword');
  expectKind(wr, 'string', '中文😀', 'unicode string');
  expectKind(wr, 'comment', '// tail', 'CRLF comment');
  expectRuns('  \t\r\n  ', 'ts', 'whitespace-only text');
  expectRuns('\n', 'json', 'newline-only text');
  expectRuns('plain words only', 'diff meta', 'diff plain text');

  // Empty, unsupported and malformed fallback.
  for (const info of ['ts', 'python', 'json', 'diff']) expectEmpty('', info, 'empty text ' + info);
  for (const info of ['', 'brainfuck', 'unknownlang meta', 'title=ts']) {
    const before = api.codeHint(info);
    expectEmpty('const x = "value"; // note', info, 'unsupported ' + JSON.stringify(info));
    if (before === '') expectEmpty('const x = 1;', info, 'unsupported empty hint');
  }
  expectEmpty('const x = 1;', 'unknown ts', 'first token must be supported');
  const malformed = [
    ['ts', 'const s = "unterminated\nconst n = 1;'],
    ['ts', '/* unterminated comment\nconst x = 1;'],
    ['python', 'def f():\n    s = "unterminated\n    return 1'],
    ['sql', "select 'unterminated"],
    ['sh', 'echo "unterminated\n# tail'],
    ['json', '{"a": [1, 2,'],
    ['diff', '+added\n-removed\n\\ No newline at end of file'],
    ['rust', 'fn main() { let s = "x"; /* open'],
    ['go', 'func main() { s := "x" } // open'],
  ];
  for (const [info, text] of malformed) expectRuns(text, info, 'malformed ' + info);

  // Size limits in UTF-16 code units.
  expectRuns('a'.repeat(8192), 'ts', '8192 plain code units');
  expectRuns(' '.repeat(8192), 'ts', '8192 whitespace code units');
  expectRuns('😀'.repeat(4096), 'ts', '8192 UTF-16 code units with surrogate pairs');
  expectEmpty('a'.repeat(8193), 'ts', '8193 code units');
  expectEmpty('😀'.repeat(4097), 'ts', 'over 8192 UTF-16 code units');
  expectEmpty('const x = 1;'.repeat(700), 'ts', 'over 8192 in code');
  expectEmpty('a'.repeat(8193), 'unknownlang', 'unsupported over limit');

  // Segment limit: accepted just under, rejected over 192 output segments.
  const under = '"a"+'.repeat(90) + '"a"';
  const underRuns = expectRuns(under, 'ts', 'under segment limit');
  assert.ok(underRuns.length <= 192, 'under limit must fit within 192 runs');
  const over = '"a"+'.repeat(100) + '"a"';
  expectEmpty(over, 'ts', 'over segment limit');
  expectEmpty(over, 'typescript title=x', 'over segment limit with metadata');

  // Linear bounded smoke test near the 8192 limit (generous wall-clock bound).
  const heavy = 'const s = "a\\"b"; // note\n'.repeat(300);
  assert.ok(heavy.length <= 8192, 'heavy fixture must stay within limit');
  const started = Date.now();
  const heavyRuns = normalize(api.codeRuns(heavy, 'ts'));
  assert.ok(heavyRuns.length <= 192, 'heavy input must either fall back or stay within 192 runs');
  if (heavyRuns.length > 0) {
    let joined = '';
    for (let i = 0; i < heavyRuns.length; i++) {
      const run = heavyRuns[i];
      assert.ok(run.text.length > 0 && KINDS.has(run.kind), 'heavy run valid');
      if (i > 0) assert.notEqual(run.kind, heavyRuns[i - 1].kind, 'heavy runs merged');
      joined += run.text;
    }
    assert.equal(joined, heavy, 'heavy fallback fidelity');
  }
  assert.ok(Date.now() - started < 5000, '8192-unit input must finish in linear bounded time');

  // longCodeRuns: same lexer for larger blocks with its own limits.
  const expectLongEmpty = (text, info, label) => {
    const runs = normalize(api.longCodeRuns(text, info));
    assert.deepEqual(runs, [], 'long ' + label + ': expected []');
  };
  const expectLongRuns = (text, info, label) => {
    const runs = normalize(api.longCodeRuns(text, info));
    assert.ok(runs.length > 0, 'long ' + label + ': expected non-empty runs');
    assert.ok(runs.length <= 1536, 'long ' + label + ': expected at most 1536 runs');
    let joined = '';
    for (let i = 0; i < runs.length; i++) {
      const run = runs[i];
      assert.ok(run.text.length > 0, 'long ' + label + ': run text must not be empty');
      assert.ok(KINDS.has(run.kind), 'long ' + label + ': unexpected kind ' + JSON.stringify(run.kind));
      if (i > 0) assert.notEqual(run.kind, runs[i - 1].kind, 'long ' + label + ': adjacent runs must be merged');
      joined += run.text;
    }
    assert.equal(joined, text, 'long ' + label + ': runs must join to the exact input');
    return runs;
  };
  const expectLongKind = (runs, kind, needle, label) => {
    assert.ok(hasKind(runs, kind, needle),
      'long ' + label + ': expected ' + kind + ' run containing ' + JSON.stringify(needle));
  };

  // 64-line Python block over the old 8192-unit cap.
  const pyLongLines = [];
  for (let i = 0; i < 64; i++) {
    if (i % 8 === 0) {
      pyLongLines.push('def section_' + i + '(value):  # section ' + i);
    } else if (i % 8 === 7) {
      pyLongLines.push('    return value + ' + i);
    } else {
      pyLongLines.push('    text_' + i + ' = "detail-' + String(i).padStart(2, '0') + '-' +
        'x'.repeat(170) + '"  # note ' + i);
    }
  }
  const longPy = pyLongLines.join('\n') + '\n';
  assert.equal(longPy.split('\n').length - 1, 64, 'long Python fixture must have 64 lines');
  assert.ok(longPy.length > 8192 && longPy.length <= 32768, 'long Python fixture size');
  assert.deepEqual(normalize(api.codeRuns(longPy, 'python title=long.py')), [],
    '64-line Python must remain rejected by codeRuns');
  const longPyRuns = expectLongRuns(longPy, 'python title=long.py', '64-line Python');
  expectLongKind(longPyRuns, 'keyword', 'def', '64-line Python keyword');
  expectLongKind(longPyRuns, 'function', 'section_0', '64-line Python function');
  expectLongKind(longPyRuns, 'string', 'detail-01-', '64-line Python string');
  expectLongKind(longPyRuns, 'comment', '# note 1', '64-line Python comment');
  expectLongKind(longPyRuns, 'number', '63', '64-line Python number');

  // Over-8192 low-density string literal: mostly one huge string.
  const denseGap = 'abcdefghij'.repeat(900);
  const lowDensity = 'const message = "' + denseGap + '"; // tail\n';
  assert.ok(lowDensity.length > 8192 && lowDensity.length <= 32768, 'low-density fixture size');
  assert.deepEqual(normalize(api.codeRuns(lowDensity, 'ts')), [],
    'over-8192 low-density string rejected by codeRuns');
  const lowRuns = expectLongRuns(lowDensity, 'ts', 'low-density string');
  expectLongKind(lowRuns, 'keyword', 'const', 'low-density keyword');
  expectLongKind(lowRuns, 'string', denseGap, 'low-density full string');
  expectLongKind(lowRuns, 'comment', '// tail', 'low-density comment');
  assert.ok(lowRuns.length <= 8, 'low-density string should keep few runs; got ' + lowRuns.length);

  // Emoji and surrogate-pair fidelity in long code.
  const emojiCode = 'const emoji = "中文😀"; // 注释😀\nconst pad = "' + 'a'.repeat(8400) + '";\n';
  assert.ok(emojiCode.length > 8192 && emojiCode.length <= 32768, 'emoji fixture size');
  assert.deepEqual(normalize(api.codeRuns(emojiCode, 'ts')), [],
    'over-8192 emoji code rejected by codeRuns');
  const emojiRuns = expectLongRuns(emojiCode, 'ts', 'emoji long code');
  expectLongKind(emojiRuns, 'string', '中文😀', 'emoji string');
  expectLongKind(emojiRuns, 'comment', '注释😀', 'emoji comment');

  const emojiMax = '😀'.repeat(16384);
  assert.equal(emojiMax.length, 32768, 'emoji fixture must be exactly 32768 UTF-16 units');
  const emojiMaxRuns = expectLongRuns(emojiMax, 'ts', '32768 UTF-16 emoji');
  assert.equal(emojiMaxRuns.length, 1, '32768 emoji text should form one plain run');
  expectLongRuns('a'.repeat(32768), 'ts', '32768 plain code units');
  expectLongEmpty(emojiMax + 'x', 'ts', '32769 UTF-16 units');
  expectLongEmpty('a'.repeat(32769), 'ts', '32769 code units');
  expectLongEmpty('a'.repeat(32769), 'unknownlang', 'unsupported over limit');

  // Cross-line block comment stays one comment run.
  const commentLines = [];
  for (let i = 0; i < 160; i++) commentLines.push(' * line ' + i + ' ' + '-'.repeat(40));
  const longComment = 'const before = 1;\n/*\n' + commentLines.join('\n') + '\n */\nconst after = 2;\n';
  assert.ok(longComment.length > 8192 && longComment.length <= 32768, 'cross-line comment fixture size');
  assert.deepEqual(normalize(api.codeRuns(longComment, 'ts')), [],
    'over-8192 cross-line comment rejected by codeRuns');
  const commentRuns = expectLongRuns(longComment, 'ts', 'cross-line block comment');
  expectLongKind(commentRuns, 'keyword', 'const', 'cross-line comment surrounding code');
  const commentRun = commentRuns.find(run => run.kind === 'comment');
  assert.ok(commentRun, 'cross-line comment run must exist');
  assert.ok(commentRun.text.startsWith('/*') && commentRun.text.endsWith('*/'),
    'cross-line comment must cover the whole block');
  assert.ok(commentRun.text.includes('\n * line 0 ') && commentRun.text.includes('\n * line 159 '),
    'cross-line comment must include every line');
  assert.equal(commentRun.text.split('\n').length, 162, 'cross-line comment must keep all lines in one run');
  assert.ok(!commentRuns.some(run => run.kind === 'comment' && (run.text === '/*' || run.text === '*/')),
    'cross-line comment must not be split');

  // Multi-line Python triple-quoted string stays one string run.
  const tripleLines = [];
  for (let i = 0; i < 140; i++) tripleLines.push('embedded pattern ' + i + ' ' + 'z'.repeat(45));
  const longTriple = 'def render():\n    doc = """\n' + tripleLines.join('\n') + '\n"""\n    return doc\n';
  assert.ok(longTriple.length > 8192 && longTriple.length <= 32768, 'multi-line string fixture size');
  assert.deepEqual(normalize(api.codeRuns(longTriple, 'python')), [],
    'over-8192 multi-line string rejected by codeRuns');
  const tripleRuns = expectLongRuns(longTriple, 'python', 'cross-line triple-quoted string');
  expectLongKind(tripleRuns, 'keyword', 'return', 'cross-line string trailing keyword');
  const tripleRun = tripleRuns.find(run => run.kind === 'string' && run.text.startsWith('"""'));
  assert.ok(tripleRun, 'multi-line Python string run must exist');
  assert.ok(tripleRun.text.endsWith('"""') && tripleRun.text.includes('\nembedded pattern 0 ') &&
    tripleRun.text.includes('\nembedded pattern 139 '), 'multi-line string must not be split by lines');

  // CRLF / unicode / whitespace fidelity for long blocks.
  const longWeird = '// 头😀\r\n' + 'const 名 = "中文😀";\r\n\r\n' +
    'const pad = "' + 'b'.repeat(8300) + '";\r\n// tail\r\n';
  assert.ok(longWeird.length > 8192 && longWeird.length <= 32768, 'long fidelity fixture size');
  assert.deepEqual(normalize(api.codeRuns(longWeird, 'ts')), [],
    'over-8192 CRLF code rejected by codeRuns');
  const longWeirdRuns = expectLongRuns(longWeird, 'ts title=demo', 'long CRLF fidelity');
  expectLongKind(longWeirdRuns, 'keyword', 'const', 'long CRLF keyword');
  expectLongKind(longWeirdRuns, 'string', '中文😀', 'long CRLF emoji string');
  expectLongKind(longWeirdRuns, 'comment', '// 头😀', 'long CRLF comment');
  expectLongKind(longWeirdRuns, 'comment', '// tail', 'long CRLF tail comment');

  // longCodeRuns empty/unsupported fallback.
  for (const info of ['ts', 'python', 'json', 'diff']) expectLongEmpty('', info, 'empty text ' + info);
  for (const info of ['', 'brainfuck', 'unknownlang meta', 'title=ts', 'unknown ts']) {
    expectLongEmpty('const x = "value"; // note', info, 'unsupported ' + JSON.stringify(info));
  }

  // Long segment limit: accepted just under, rejected over 1536 output segments.
  const longUnder = '"a"+'.repeat(767) + '"a"';
  const longUnderRuns = expectLongRuns(longUnder, 'ts', 'under long segment limit');
  assert.ok(longUnderRuns.length > 192 && longUnderRuns.length <= 1536,
    'long segment fixture must exceed old cap and fit new cap');
  assert.deepEqual(normalize(api.codeRuns(longUnder, 'ts')), [],
    'over-192 runs must still be rejected by codeRuns');
  const longOver = '"a"+'.repeat(768) + '"a"';
  expectLongEmpty(longOver, 'ts', 'over long segment limit');
  expectLongEmpty(longOver, 'typescript title=x', 'over long segment limit with metadata');
}

verify(api);

if (process.argv.includes('--self-test')) {
  const clone = (text, info) => Array.from(api.codeRuns(text, info), run => ({ text: run.text, kind: run.kind }));
  const merge = list => {
    const out = [];
    for (const run of list) {
      const last = out[out.length - 1];
      if (last && last.kind === run.kind) last.text += run.text;
      else out.push({ text: run.text, kind: run.kind });
    }
    return out;
  };
  const plain = text => [{ text, kind: 'plain' }];
  const controls = [
    ['empty text returns a segment', {
      codeHint: api.codeHint,
      codeRuns: (text, info) => text.length === 0 ? [{ text: '', kind: 'plain' }] : clone(text, info),
      longCodeRuns: api.longCodeRuns,
    }],
    ['unsupported language falls back to plain run', {
      codeHint: api.codeHint,
      codeRuns: (text, info) => text && api.codeHint(info) === '' ? plain(text) : clone(text, info),
      longCodeRuns: api.longCodeRuns,
    }],
    ['corrupted fidelity', {
      codeHint: api.codeHint,
      codeRuns: (text, info) => {
        const runs = clone(text, info);
        if (runs.length > 0) runs[0].text = runs[0].text.slice(1) || '!';
        return runs;
      },
      longCodeRuns: api.longCodeRuns,
    }],
    ['invalid kind', {
      codeHint: api.codeHint,
      codeRuns: (text, info) => {
        const runs = clone(text, info);
        if (runs.length > 0) runs[0].kind = 'unknown-kind';
        return runs;
      },
      longCodeRuns: api.longCodeRuns,
    }],
    ['unmerged adjacent same kind', {
      codeHint: api.codeHint,
      codeRuns: (text, info) => {
        const runs = clone(text, info);
        const index = runs.findIndex(run => run.text.length >= 2);
        if (index >= 0) {
          const run = runs[index];
          runs.splice(index, 1, { text: run.text.slice(0, 1), kind: run.kind }, { text: run.text.slice(1), kind: run.kind });
        }
        return runs;
      },
      longCodeRuns: api.longCodeRuns,
    }],
    ['over 8192 accepted', {
      codeHint: api.codeHint,
      codeRuns: (text, info) => text.length > 8192 ? plain(text) : clone(text, info),
      longCodeRuns: api.longCodeRuns,
    }],
    ['exact 8192 rejected', {
      codeHint: api.codeHint,
      codeRuns: (text, info) => text.length === 8192 ? [] : clone(text, info),
      longCodeRuns: api.longCodeRuns,
    }],
    ['over 192 segments accepted', {
      codeHint: api.codeHint,
      codeRuns: (text, info) => {
        const runs = clone(text, info);
        if (runs.length === 0 && text.includes('"a"+') && text.length > 390 && text.length <= 8192) return plain(text);
        return runs;
      },
      longCodeRuns: api.longCodeRuns,
    }],
    ['all highlighting demoted to plain', {
      codeHint: api.codeHint,
      codeRuns: (text, info) => merge(clone(text, info).map(run => ({ text: run.text, kind: 'plain' }))),
      longCodeRuns: api.longCodeRuns,
    }],
    ['diff added/removed swapped', {
      codeHint: api.codeHint,
      codeRuns: (text, info) => merge(clone(text, info).map(run => ({
        text: run.text,
        kind: run.kind === 'added' ? 'removed' : run.kind === 'removed' ? 'added' : run.kind,
      }))),
      longCodeRuns: api.longCodeRuns,
    }],
    ['codeHint not lowercase', {
      codeHint: info => api.codeHint(info).toUpperCase(),
      codeRuns: api.codeRuns,
      longCodeRuns: api.longCodeRuns,
    }],
    ['codeHint unknown not empty', {
      codeHint: info => api.codeHint(info) || (info.trim() ? 'plain' : ''),
      codeRuns: api.codeRuns,
      longCodeRuns: api.longCodeRuns,
    }],
    ['codeHint skips unsupported first token', {
      codeHint: info => api.codeHint(info) || (/\bts\b/i.test(info) ? 'ts' : ''),
      codeRuns: api.codeRuns,
      longCodeRuns: api.longCodeRuns,
    }],
    ['long rejects over 8192', {
      codeHint: api.codeHint,
      codeRuns: api.codeRuns,
      longCodeRuns: (text, info) => text.length > 8192 ? [] : api.longCodeRuns(text, info),
    }],
    ['long accepts over 32768', {
      codeHint: api.codeHint,
      codeRuns: api.codeRuns,
      longCodeRuns: (text, info) => text.length > 32768 ? [{ text, kind: 'plain' }] : api.longCodeRuns(text, info),
    }],
    ['long rejects exact 32768', {
      codeHint: api.codeHint,
      codeRuns: api.codeRuns,
      longCodeRuns: (text, info) => text.length === 32768 ? [] : api.longCodeRuns(text, info),
    }],
    ['long accepts over 1536 segments', {
      codeHint: api.codeHint,
      codeRuns: api.codeRuns,
      longCodeRuns: (text, info) => {
        const runs = api.longCodeRuns(text, info);
        if (runs.length === 0 && text === '"a"+'.repeat(768) + '"a"') return plain(text);
        return runs;
      },
    }],
    ['long splits multi-line comment across lines', {
      codeHint: api.codeHint,
      codeRuns: api.codeRuns,
      longCodeRuns: (text, info) => {
        const runs = api.longCodeRuns(text, info);
        const out = [];
        for (const run of runs) {
          if (run.kind === 'comment' && run.text.includes('\n')) {
            const lines = run.text.split('\n');
            for (let i = 0; i < lines.length; i++) {
              if (i > 0) out.push({ text: '\n', kind: 'plain' });
              if (lines[i].length > 0) out.push({ text: lines[i], kind: 'comment' });
            }
          } else {
            out.push({ text: run.text, kind: run.kind });
          }
        }
        return out;
      },
    }],
    ['long demotes highlighting to plain', {
      codeHint: api.codeHint,
      codeRuns: api.codeRuns,
      longCodeRuns: (text, info) => merge(Array.from(api.longCodeRuns(text, info), run => ({ text: run.text, kind: 'plain' }))),
    }],
    ['long corrupted fidelity', {
      codeHint: api.codeHint,
      codeRuns: api.codeRuns,
      longCodeRuns: (text, info) => {
        const runs = Array.from(api.longCodeRuns(text, info), run => ({ text: run.text, kind: run.kind }));
        if (runs.length > 0) runs[0].text = runs[0].text.slice(1) || '!';
        return runs;
      },
    }],
    ['long unsupported language falls back to plain run', {
      codeHint: api.codeHint,
      codeRuns: api.codeRuns,
      longCodeRuns: (text, info) => text && api.codeHint(info) === '' ? plain(text) : api.longCodeRuns(text, info),
    }],
  ];
  for (const [label, broken] of controls) {
    assert.throws(() => verify(broken), assert.AssertionError, 'self-test negative control: ' + label);
  }
}

console.log('PASS Mobile code syntax: hints, languages, fidelity, limits, fallback and self-test');
