#!/usr/bin/env node
/** 校验 MobileMarkdownTable.ets 真实源码；--self-test 在内存中变异源码，确认用例可检出回归。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const url = new URL('../phone/src/main/ets/mobile/MobileMarkdownTable.ets', import.meta.url);
const source = readFileSync(url, 'utf8');
const load = text => runInNewContext(
  stripTypeScriptTypes(text).replaceAll('export ', '') + '\nparseMarkdownTable');

function checkAll(p) {
  let n = 0;
  const eq = (a, b) => { assert.deepEqual(JSON.parse(JSON.stringify(a)), b); n++; };
  const nul = input => { assert.equal(p(input), undefined, JSON.stringify(input)); n++; };

  const basic = p('| 名称 | 数量 | 备注 |\n| :--- | ---: | :---: |\n| **苹果** | 12 | 好吃 |\n| `代码` | 3 |');
  eq(basic.rows, [['名称', '数量', '备注'], ['**苹果**', '12', '好吃'], ['`代码`', '3', '']]);
  eq(basic.align, ['left', 'right', 'center']);
  eq(basic.widths, [76, 76, 76]);

  const marker = p('| A | B |\n| --- | --- |\n| **bold** | 中 |');
  eq(marker.widths, [76, 76]);
  eq(marker.align, ['left', 'left']);

  const loose = p('key | value\n- | :-\na \\| b | 你好');
  eq(loose.rows, [['key', 'value'], ['a | b', '你好']]);
  eq(loose.align, ['left', 'left']);
  eq(loose.widths, [76, 76]);
  const wide = p('中文 | Latin\n- | -\n中文说明文字 | sixsix');
  eq(wide.widths, [120, 76]);
  eq(p('a | b\n- | -\n' + '长'.repeat(320) + ' | fit').widths, [220,76]);
  nul('a | b\n- | -\n' + '长'.repeat(50000) + ' | fit');

  const wrap = p('\n| a | b |\n|---|---|\n| 1 | 2 |\n\n');
  eq(wrap.rows, [['a', 'b'], ['1', '2']]);

  const cols = c => ['| ' + Array.from({ length: c }, (_, i) => 'c' + i).join(' | ') + ' |',
    '| ' + Array.from({ length: c }, () => '---').join(' | ') + ' |',
    '| ' + Array.from({ length: c }, () => 'x').join(' | ') + ' |'].join('\n');
  eq(p(cols(1)).rows,[['c0'],['x']]);
  eq(p('| 树种 |\n| :---: |\n| 杉树 |').align, ['center']);
  nul('树种\n---\n杉树');
  eq(p(cols(24)).rows[0].length, 24);
  nul(cols(25));

  const many = r => 'a | b\n-- | --\n' + Array.from({ length: r }, (_, i) => 'r' + i + ' | v').join('\n');
  eq(p(many(1000)).rows.length, 1001);
  nul(many(1001));

  nul('not a table');
  nul('intro\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\noutro');
  nul('```\n| a | b |\n|---|---|\n| 1 | 2 |\n```');
  nul('a | b\n- | -\n1 | 2 | 3');
  nul('a | b\n--- | --- | ---\n1 | 2');
  nul('a | b\n--x | --\n1 | 2');
  nul('a | b\n- | -\nplain');
  return n;
}

function checkStreaming(text) {
  const stream = runInNewContext(stripTypeScriptTypes(text).replaceAll('export ', '')+'\nliveMarkdownTable');
  const head='A | B\n-- | --\n';
  const partial=stream(head+'one | rock\\|roll\ntwo');
  assert.equal(partial.table.rows[1][1],'rock|roll');
  assert.equal(partial.table.rows[2][0],'two');
  const grown=stream(head+'one | rock\\|roll\ntwo | 中文',partial);
  assert.equal(grown.table.rows[1],partial.table.rows[1]);
  assert.equal(grown.table.rows[2][1],'中文');
  assert.equal(grown.table.rows.length,3);
  assert.equal(stream(head+'new | 1',grown).table.rows[1][0],'new');
  assert.equal(stream(head+'one | 2 | 3',grown),undefined);
  assert.equal(stream('not a table\nordinary text'),undefined);
  const wideHead = '|ID|Name|Description|Score|\n|-|-|-|-|\n';
  const short = stream(wideHead + '|1|Cat|Tiny|8|');
  const long = wideHead + '|1|Cat|Tiny|8|\n|2|Turtle|Long text that should grow to the maximum width|9|';
  const wider = stream(long, short);
  assert.equal(wider.table.widths, short.table.widths);
  assert.deepEqual([...wider.table.widths], [...load(text)(long).widths]);
  assert.equal(wider.table.widths[2],220);
  assert.equal(stream(head+'a|b\n'.repeat(1001)),undefined);
}
function checkSplit(text) {
  const split = runInNewContext(stripTypeScriptTypes(text).replaceAll('export ', '') + '\nsplitTableParagraph');
  const table = '| A | B |\n| :--- | ---: |\n| x | 7 |';
  const next = 'Name | Qty\n--- | ---\nY | 8';
  for(const parts of [['before',table], [table,'after'], ['before',table,'after'], [table,next],
    ['before\nx | y',table,'tail \\| escaped'],[table,'notes',next,'end']]) {
    const value = parts.join('\n');
    assert.deepEqual([...split(value)],parts);
    assert.equal(split(value).join('\n'),value);
  }
  for(const plain of [table, next,'a | b\nc | d','plain\nA | B\n-- | ?\nx | y','intro\nA | B\n--- | --- | ---']) {
    assert.equal(split(plain).length,0);
  }
}
function checkHits(text) {
  const hitAt = runInNewContext(
    stripTypeScriptTypes(text).replaceAll('export ', '') + '\ntableHitAt');
  let n = 0;
  const eq = (actual, expected, label) => {
    assert.deepEqual(actual === undefined ? undefined : JSON.parse(JSON.stringify(actual)),
      expected, label);
    n++;
  };
  const hit = (source, offset, expected, label) =>
    eq(hitAt(source, offset), expected, label ?? (offset + ' @ ' + JSON.stringify(source)));
  const at = (source, needle, expected, from = 0) => {
    const offset = source.indexOf(needle, from);
    assert.ok(offset >= 0, '锚点不存在: ' + JSON.stringify(needle));
    hit(source, offset, expected, '锚点 ' + JSON.stringify(needle));
  };
  const miss = (source, offset) => hit(source, offset, undefined, '应拒绝偏移 ' + offset);
  const missRange = (source, start, end) => {
    assert.ok(start >= 0 && end <= source.length && start <= end, '偏移范围无效');
    for (let i = start; i < end; i++) miss(source, i);
  };

  const basic = '| 名称 | 数量 | 备注 |\r\n| :--- | ---: | :---: |\r\n| **苹果** | 12 | 好吃 |\r\n| `代码` | 3 |';
  at(basic, '名称', { row: 0, column: 0 });
  at(basic, '数量', { row: 0, column: 1 });
  at(basic, '备注', { row: 0, column: 2 });
  at(basic, '**苹果**', { row: 1, column: 0 });
  at(basic, '苹果', { row: 1, column: 0 });
  at(basic, '12', { row: 1, column: 1 });
  at(basic, '好吃', { row: 1, column: 2 });
  at(basic, '代码', { row: 2, column: 0 });
  hit(basic, basic.lastIndexOf('3'), { row: 2, column: 1 }, 'row2 col1');
  for (let i = 0; i < basic.length; i++) {
    const c = basic.charAt(i);
    if (c === '|' || c === '\r' || c === '\n') miss(basic, i);
  }
  const sepStart = basic.indexOf('| :---');
  missRange(basic, sepStart, basic.indexOf('\r\n', sepStart));

  miss(basic, -1);
  miss(basic, basic.length);
  miss(basic, basic.length + 5);
  hit(basic, 1.5, undefined, '非整数偏移');
  hit(basic, NaN, undefined, 'NaN 偏移');
  hit(basic, Infinity, undefined, '无穷偏移');
  hit('', 0, undefined, '空表');
  hit('', -1, undefined, '空表负偏移');

  const loose = 'key | value\n- | :-\na \\| b | 你好';
  at(loose, 'key', { row: 0, column: 0 });
  at(loose, 'value', { row: 0, column: 1 });
  at(loose, '你好', { row: 1, column: 1 });
  at(loose, 'a \\|', { row: 1, column: 0 });
  const loosePipes = [];
  for (let i = 0; i < loose.length; i++) {
    if (loose.charAt(i) === '|') loosePipes.push(i);
  }
  eq(loosePipes.length, 4, 'loose 竖线数量');
  miss(loose, loosePipes[0]);
  miss(loose, loosePipes[1]);
  hit(loose, loosePipes[2], { row: 1, column: 0 }, '转义竖线属于单元格');
  hit(loose, loosePipes[2] - 1, { row: 1, column: 0 }, '转义反斜线属于单元格');
  miss(loose, loosePipes[3]);

  const inner = 'a b | c d\n--- | ---\ne f | g h';
  hit(inner, 0, { row: 0, column: 0 });
  hit(inner, 1, { row: 0, column: 0 }, '单元格内部空白');
  hit(inner, 2, { row: 0, column: 0 });
  miss(inner, 3);
  miss(inner, 4);
  miss(inner, 5);
  hit(inner, 6, { row: 0, column: 1 });
  hit(inner, 7, { row: 0, column: 1 });
  hit(inner, 8, { row: 0, column: 1 });
  hit(inner, 21, { row: 1, column: 0 });
  miss(inner, 23);
  miss(inner, 24);
  miss(inner, 25);
  hit(inner, 26, { row: 1, column: 1 });
  hit(inner, 27, { row: 1, column: 1 });
  hit(inner, 28, { row: 1, column: 1 });

  const padded = '  a | b  \n-- | --\n x | y ';
  hit(padded, padded.indexOf('a'), { row: 0, column: 0 });
  miss(padded, 0);
  miss(padded, 1);
  const padTrail = padded.indexOf('  \n');
  miss(padded, padTrail);
  miss(padded, padTrail + 1);
  const row2Start = padded.lastIndexOf('\n') + 1;
  miss(padded, row2Start);
  hit(padded, row2Start + 1, { row: 1, column: 0 });
  miss(padded, row2Start + 2);
  miss(padded, row2Start + 3);
  miss(padded, row2Start + 4);
  hit(padded, row2Start + 5, { row: 1, column: 1 });
  miss(padded, row2Start + 6);

  const single = '| 树种 |\r\n| :---: |\r\n| 杉树 |';
  at(single, '树种', { row: 0, column: 0 });
  at(single, '杉树', { row: 1, column: 0 });
  for (let i = 0; i < single.length; i++) {
    if (single.charAt(i) === '|') miss(single, i);
  }
  const leadingPipe = '| 甲\n| -\n| 乙';
  at(leadingPipe, '甲', { row: 0, column: 0 });
  at(leadingPipe, '乙', { row: 1, column: 0 });
  const trailingPipe = '甲 |\n- |\n乙 |';
  at(trailingPipe, '甲', { row: 0, column: 0 });
  at(trailingPipe, '乙', { row: 1, column: 0 });

  const emoji = '| 😀😀 | 中文 |\r\n| --- | --- |\r\n| 𠀀a | 🚀 |';
  const face = emoji.indexOf('😀');
  hit(emoji, face, { row: 0, column: 0 }, 'emoji 高位代理');
  hit(emoji, face + 1, { row: 0, column: 0 }, 'emoji 低位代理');
  at(emoji, '中文', { row: 0, column: 1 });
  at(emoji, '𠀀a', { row: 1, column: 0 });
  hit(emoji, emoji.indexOf('a'), { row: 1, column: 0 });
  at(emoji, '🚀', { row: 1, column: 1 });

  const escaped = '| a \\| b |\n| --- |\n| x |';
  const escSlash = escaped.indexOf('\\');
  const escPipe = escaped.indexOf('|', escSlash);
  hit(escaped, 2, { row: 0, column: 0 });
  hit(escaped, 3, { row: 0, column: 0 }, '转义竖线前空白');
  hit(escaped, escSlash, { row: 0, column: 0 }, '转义反斜线');
  hit(escaped, escPipe, { row: 0, column: 0 }, '转义竖线');
  hit(escaped, 6, { row: 0, column: 0 }, '转义竖线后空白');
  hit(escaped, 7, { row: 0, column: 0 });
  miss(escaped, 1);
  miss(escaped, 8);
  for (let i = 0; i < escaped.length; i++) {
    if (escaped.charAt(i) === '|' && i !== escPipe) miss(escaped, i);
  }
  const escSepStart = escaped.indexOf('\n') + 1;
  missRange(escaped, escSepStart, escaped.indexOf('\n', escSepStart));
  at(escaped, 'x', { row: 1, column: 0 });

  const backslash = '\\';
  const twoSlashes = 'a ' + backslash + backslash + '| b\n--- | ---\nx | y';
  hit(twoSlashes, twoSlashes.indexOf('a'), { row: 0, column: 0 });
  const twoPipe = twoSlashes.indexOf('|');
  hit(twoSlashes, twoPipe - 1, { row: 0, column: 0 }, '双反斜线之一');
  hit(twoSlashes, twoPipe - 2, { row: 0, column: 0 }, '双反斜线之二');
  miss(twoSlashes, twoPipe);
  at(twoSlashes, 'b', { row: 0, column: 1 });
  at(twoSlashes, 'x', { row: 1, column: 0 });
  at(twoSlashes, 'y', { row: 1, column: 1 });

  const threeSlashes = 'a ' + backslash.repeat(3) + '| b | c\n--- | ---\nx | y';
  const threePipe = threeSlashes.indexOf('|');
  hit(threeSlashes, threePipe, { row: 0, column: 0 }, '三反斜线后竖线');
  for (let k = 1; k <= 3; k++) hit(threeSlashes, threePipe - k, { row: 0, column: 0 }, '三反斜线');
  at(threeSlashes, 'b', { row: 0, column: 0 });
  miss(threeSlashes, threeSlashes.indexOf('|', threePipe + 1));
  at(threeSlashes, 'c', { row: 0, column: 1 });
  at(threeSlashes, 'x', { row: 1, column: 0 });
  at(threeSlashes, 'y', { row: 1, column: 1 });

  const fourSlashes = 'a ' + backslash.repeat(4) + '| b\n--- | ---\nx | y';
  const fourPipe = fourSlashes.indexOf('|');
  miss(fourSlashes, fourPipe);
  for (let k = 1; k <= 4; k++) hit(fourSlashes, fourPipe - k, { row: 0, column: 0 }, '四反斜线');
  at(fourSlashes, 'b', { row: 0, column: 1 });
  at(fourSlashes, 'x', { row: 1, column: 0 });
  at(fourSlashes, 'y', { row: 1, column: 1 });

  const tailEscaped = '| a ' + backslash + '|\n| --- |\n| x |';
  const tailSlash = tailEscaped.indexOf(backslash);
  hit(tailEscaped, tailSlash, { row: 0, column: 0 }, '行尾转义反斜线');
  hit(tailEscaped, tailSlash + 1, { row: 0, column: 0 }, '行尾转义竖线');
  miss(tailEscaped, 0);
  at(tailEscaped, 'a', { row: 0, column: 0 });
  at(tailEscaped, 'x', { row: 1, column: 0 });

  const emptyCells = '| | b |\n|---|---|\n| x | |';
  at(emptyCells, 'b', { row: 0, column: 1 });
  at(emptyCells, 'x', { row: 1, column: 0 });
  const bPos = emptyCells.indexOf('b');
  miss(emptyCells, bPos - 1);
  miss(emptyCells, bPos + 1);
  miss(emptyCells, 1);
  for (let i = 0; i < emptyCells.length; i++) {
    if (emptyCells.charAt(i) === '|') miss(emptyCells, i);
  }
  const emptyDataStart = emptyCells.lastIndexOf('\n') + 1;
  eq(emptyCells.substring(emptyDataStart), '| x | |', '空单元格数据行');
  miss(emptyCells, emptyDataStart + 5);

  const pipeHeader = '|\n| - |\n| x |';
  miss(pipeHeader, 0);
  hit(pipeHeader, pipeHeader.indexOf('x'), { row: 1, column: 0 });
  const pipesOnly = '||\n|-|\n||';
  missRange(pipesOnly, 0, pipesOnly.length);

  const wrapped = '\n| a | b |\r\n|---|---|\r\n| 1 | 2 |\r\n\r\n';
  at(wrapped, 'a', { row: 0, column: 0 });
  at(wrapped, 'b', { row: 0, column: 1 });
  at(wrapped, '1', { row: 1, column: 0 });
  at(wrapped, '2', { row: 1, column: 1 });
  for (let i = 0; i < wrapped.length; i++) {
    const c = wrapped.charAt(i);
    if (c === '\r' || c === '\n') miss(wrapped, i);
  }
  const spacedBlank = '  \n| a |\n|---|\n| b |\n  ';
  at(spacedBlank, 'a', { row: 0, column: 0 });
  at(spacedBlank, 'b', { row: 1, column: 0 });
  missRange(spacedBlank, 0, 2);
  missRange(spacedBlank, spacedBlank.length - 2, spacedBlank.length);

  for (const invalid of [
    'not a table',
    'intro\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\noutro',
    '```\n| a | b |\n|---|---|\n| 1 | 2 |\n```',
    'a | b\n- | -\n1 | 2 | 3',
    'a | b\n--- | --- | ---\n1 | 2',
    'a | b\n--x | --\n1 | 2',
    'a | b\n- | -\nplain',
    'a | b\n- | -\n\n1 | 2',
    'a | b\n- | -\n> quote'
  ]) {
    for (let i = 0; i < invalid.length; i++) miss(invalid, i);
  }
  return n;
}
checkSplit(source);
checkStreaming(source);
const parse = load(source);
const count = checkAll(parse);
const hitCount = checkHits(source);
console.log('基础用例通过: ' + count + ' 项');
console.log('命中用例通过: ' + hitCount + ' 项');

if (process.argv.includes('--self-test')) {
  assert.throws(()=>checkSplit(source.replace('!tableOpener(lines, end)','true')),assert.AssertionError);
  assert.throws(()=>checkStreaming(source.replace('source.startsWith(previous.prefix)','true')),assert.AssertionError);
  const mutations = [
    ["return 'center';", "return 'left';"],
    ['MAX_COLUMNS: number = 24;', 'MAX_COLUMNS: number = 25;'],
    ['MAX_DATA_ROWS: number = 1000;', 'MAX_DATA_ROWS: number = 1001;'],
    ['/^:?-+:?$/', '/^:?-{3,}:?$/'],
    ["cell.substring(0, cell.length - 1) + '|'", "cell.substring(0, cell.length - 1)"],
    ['isWideCode(code) ? 2 : 1','1']
  ];
  for (const [from, to] of mutations) {
    assert.equal(source.split(from).length, 2, '变异锚点必须唯一: ' + from);
    const mutated = source.replace(from, to);
    assert.throws(() => checkAll(load(mutated)), '未检出变异: ' + from);
  }
  const hitMutations = [
    ['const odd: boolean = (slashes % 2) === 1;', 'const odd: boolean = (slashes % 2) === 0;'],
    ['if (lineIndex < first || lineIndex > last || lineIndex === first + 1) {',
      'if (lineIndex < first || lineIndex > last) {'],
    ['const text: string = raw.trim();', 'const text: string = raw;'],
    ['const row: number = lineIndex === first ? 0 : lineIndex - first - 1;',
      'const row: number = lineIndex - first;'],
    ['if (i + 1 < source.length && source.charCodeAt(i + 1) === 10) {', 'if (false) {'],
    ['column += 1;', 'column += 2;']
  ];
  for (const [from, to] of hitMutations) {
    assert.equal(source.split(from).length, 2, '命中变异锚点必须唯一: ' + from);
    const mutated = source.replace(from, to);
    assert.throws(() => checkHits(mutated), assert.AssertionError, '未检出命中变异: ' + from);
  }
  console.log('self-test 通过: ' + (mutations.length + hitMutations.length) + ' 个真实源码变异均被检出');
}
