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
checkSplit(source);
checkStreaming(source);
const parse = load(source);
const count = checkAll(parse);
console.log('基础用例通过: ' + count + ' 项');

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
  console.log('self-test 通过: ' + mutations.length + ' 个真实源码变异均被检出');
}
