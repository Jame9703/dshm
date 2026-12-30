#!/usr/bin/env node
/** 验证 MobileQuestionReply 摘要统计、详情结构与 replyCopyText 纯文本汇总，不构建、不联网。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const replyPath = 'phone/src/main/ets/mobile/MobileQuestionReply.ets';
const resPath = 'phone/src/main/resources/base/element/mobile_question_reply.json';
const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');

function extract(source, re, label) {
  const match = source.match(re);
  assert.ok(match, '缺少 ' + label);
  return match[0];
}

function block(source, name) {
  return extract(source, new RegExp('^  ' + name + '\\([^\\n]*\\)[^\\n]*\\{[\\s\\S]*?^  \\}', 'm'), name);
}

function compile(source) {
  const code = stripTypeScriptTypes([
    extract(source, /^const REPLY_COPY_ANSWER_LABEL:[\s\S]*?;$/m, 'REPLY_COPY_ANSWER_LABEL'),
    extract(source, /^function answerValues\([\s\S]*?^}/m, 'answerValues'),
    extract(source, /^function hasHeader\([\s\S]*?^}/m, 'hasHeader'),
    extract(source, /^function headingOf\([\s\S]*?^}/m, 'headingOf'),
    extract(source, /^function replyBlockText\([\s\S]*?^}/m, 'replyBlockText'),
    extract(source, /^export function replyCopyText\([\s\S]*?^}/m, 'replyCopyText').replace(/^export /, ''),
    'class Counter {',
    extract(source, /^  private answeredCount\(\)[\s\S]*?^  }/m, 'answeredCount'),
    extract(source, /^  private skippedCount\(\)[\s\S]*?^  }/m, 'skippedCount'),
    '}',
    '({ answerValues, replyCopyText, answerLabel: REPLY_COPY_ANSWER_LABEL,'
      + ' count(questions) { const c = new Counter(); c.questions = questions;'
      + ' return { answered: c.answeredCount(), skipped: c.skippedCount() }; } })'
  ].join('\n'));
  return runInNewContext(code, {});
}

function loadStrings(text) {
  const data = JSON.parse(text);
  const map = new Map();
  for (const entry of Array.isArray(data.string) ? data.string : []) {
    if (entry && typeof entry.name === 'string' && typeof entry.value === 'string') map.set(entry.name, entry.value);
  }
  return map;
}

function format(template, args) {
  let index = 0;
  return template.replace(/%d/g, () => String(args[index++]));
}

function summary(questions, strings, count) {
  const total = questions.length;
  const answered = count(questions).answered;
  const skipped = total - answered;
  if (total <= 1) {
    return answered > 0 ? strings.get('mobile_question_reply_answered') : strings.get('mobile_question_reply_skipped');
  }
  if (answered === 0) return format(strings.get('mobile_question_reply_skipped_count'), [skipped]);
  if (skipped > 0) return format(strings.get('mobile_question_reply_mixed'), [answered, skipped]);
  return format(strings.get('mobile_question_reply_count'), [total]);
}

function verify(source, resourcesText) {
  const strings = loadStrings(resourcesText);
  for (const key of ['mobile_question_reply_answered', 'mobile_question_reply_skipped',
    'mobile_question_reply_count', 'mobile_question_reply_skipped_count', 'mobile_question_reply_mixed']) {
    assert.ok(strings.has(key), '缺少文案 ' + key);
  }
  const referenced = [...new Set([...source.matchAll(/\$r\('app\.string\.(\w+)'\)/g)].map(match => match[1]))];
  for (const key of referenced) {
    assert.ok(strings.has(key), '缺少引用的文案 ' + key);
  }
  const compiled = compile(source);
  assert.equal(compiled.answerLabel, strings.get('mobile_question_reply_answer_label'), '回复格式前缀需与文案资源一致');
  const q = (id, values) => ({ id, header: '', question: id, values });
  assert.deepEqual([...compiled.answerValues(q('a', [' 生产 ', '   ', '灰度先发']))], [' 生产 ', '灰度先发']);

  // 纯函数汇总：保留题头、题干、空行分隔、回答前缀，空白答案输出跳过的入参文案。
  const item = (id, header, question, values) => ({ id, header, question, values });
  assert.equal(compiled.replyCopyText([], '已跳过'), '');
  assert.equal(compiled.replyCopyText([item('q1', '部署方式', '发布到哪个环境？', ['生产', '灰度'])], '已跳过'),
    '部署方式 — 发布到哪个环境？\n回答：生产, 灰度');
  assert.equal(compiled.replyCopyText([item('q1', '继续吗', '继续吗', ['继续'])], '已跳过'),
    '继续吗\n回答：继续');
  assert.equal(compiled.replyCopyText([item('q1', '', '带空格？', [' 生产 ', '   ', '灰度先发'])], '已跳过'),
    '带空格？\n回答： 生产 , 灰度先发');
  assert.equal(compiled.replyCopyText([item('q1', '方式', '怎么发？', []), item('q2', '范围', '哪些端？', ['  ', ''])], '已跳过'),
    '方式 — 怎么发？\n已跳过\n\n范围 — 哪些端？\n已跳过');
  assert.equal(compiled.replyCopyText([item('q1', '', '离线？', []), item('q2', '', '重试？', ['是'])], 'Skipped'),
    '离线？\nSkipped\n\n重试？\n回答：是');

  const cases = [
    [[q('1', ['是']), q('2', ['日志', '缓存']), q('3', [])], '已答 2 题 · 跳过 1 题'],
    [[q('1', ['是']), q('2', ['否']), q('3', ['自定义'])], '已回答 3 题'],
    [[q('1', []), q('2', ['   ']), q('3', [''])], '已跳过 3 题'],
    [[q('1', [])], '已跳过'],
    [[q('1', ['方案 A'])], '已回答'],
    [[q('1', ['是']), q('2', [])], '已答 1 题 · 跳过 1 题'],
    [[q('1', ['a']), q('2', ['b']), q('3', ['c']), q('4', [])], '已答 3 题 · 跳过 1 题']
  ];
  for (const [questions, expected] of cases) {
    assert.deepEqual(
      { ...compiled.count(questions) },
      { answered: questions.filter(row => compiled.answerValues(row).length > 0).length,
        skipped: questions.filter(row => compiled.answerValues(row).length === 0).length });
    assert.equal(summary(questions, strings, compiled.count.bind(compiled)), expected);
  }

  // 组件契约与历史单行摘要：保留 questions/at，新增 detail 与 onOpen；摘要无时间、无复制按钮、带右箭头。
  assert.match(source, /export function replyCopyText\(questions: AnsweredQuestion\[\], skipped: string\): string \{/);
  assert.match(source, /@Prop\s+questions\s*:\s*AnsweredQuestion\[\];/);
  assert.match(source, /@Prop\s+at\s*:\s*number\s*=\s*0;/);
  assert.match(source, /@Prop\s+detail\s*:\s*boolean\s*=\s*false;/);
  assert.match(source, /onOpen\s*:\s*\(\)\s*=>\s*void\s*=\s*\(\)\s*:\s*void\s*=>\s*\{\};/);
  assert.ok(!/clockLabel|getHours|getMinutes|CopyGroupButton|groupText/.test(source), '不应保留时间或整组复制按钮');
  assert.match(source, /if \(this\.detail\) \{\s*this\.DetailBody\(\)/);

  const row = block(source, 'SummaryRow');
  assert.match(row, /SymbolGlyph\(\$r\('sys\.symbol\.chevron_right'\)\)/);
  assert.ok(!row.includes('chevron_down') && !row.includes('COPY') && !row.includes('copyMobileText'), '摘要不得带回折叠或复制');
  assert.ok(!row.includes('this.at'), '摘要不得显示时间');
  assert.equal((row.match(/\.maxLines\(1\)/g) ?? []).length, 4, '摘要各分支必须单行');
  assert.match(row, /\.onClick\(\(\): void => \{ this\.onOpen\(\); \}\)/);
  assert.match(row, /if \(this\.answeredCount\(\) === 0\) \{\s*Text\(this\.multi\(\) \? \$r\('app\.string\.mobile_question_reply_skipped_count', this\.skippedCount\(\)\)\s*: \$r\('app\.string\.mobile_question_reply_skipped'\)\)/);
  assert.match(row, /this\.multi\(\) && this\.skippedCount\(\) > 0\) \{\s*Text\(\$r\('app\.string\.mobile_question_reply_mixed', this\.answeredCount\(\), this\.skippedCount\(\)\)\)/);
  assert.match(row, /this\.multi\(\)\) \{\s*Text\(\$r\('app\.string\.mobile_question_reply_count', this\.questions\.length\)\)/);
  assert.match(row, /\} else \{\s*Text\(\$r\('app\.string\.mobile_question_reply_answered'\)\)/);

  // 详情模式：无重复标题，逐题展示原题干、回答/跳过，并保留多题逐题复制。
  const detail = block(source, 'DetailBody');
  assert.ok(!/mobile_question_reply_(?:answered|count|skipped_count|mixed|skipped'\))/.test(detail), '详情内不得重复摘要标题');
  assert.ok(!detail.includes('SummaryRow') && !detail.includes('Header'));
  assert.match(detail, /ForEach\(this\.questions, \(item: AnsweredQuestion, index: number\)/);
  assert.match(detail, /this\.QuestionBlock\(item, this\.multi\(\)\)/);
  const itemCopy = block(source, 'CopyItemButton');
  assert.match(itemCopy, /copyMobileText\(this\.getUIContext\(\), replyCopyText\(\[item\], this\.skippedLabel\(\)\)\)/);
  assert.match(source, /if \(answerValues\(item\)\.length === 0\) \{\s*Text\(\$r\('app\.string\.mobile_question_reply_skipped'\)\)/);
  assert.match(source, /if \(showItemCopy\) \{\s*this\.CopyItemButton\(item\)/);
}

const source = read(replyPath);
const resources = read(resPath);
verify(source, resources);

if (process.argv.includes('--self-test')) {
  const mutants = [
    [source, 'if (value.trim().length > 0) {', 'if (value.length > 0) {', '空白答案未跳过'],
    [source, 'count++;', 'count = count;', '真实计数丢失'],
    [source, 'this.multi() && this.skippedCount() > 0', 'this.multi() && this.skippedCount() > 99', '混合分支缺失'],
    [source, ": $r('app.string.mobile_question_reply_skipped'))", ": $r('app.string.mobile_question_reply_answered'))", '全跳过误报已回答'],
    [source, '.maxLines(1)', '.maxLines(2)', '摘要未限制单行'],
    [source, 'return headingOf(item) + \'\\n\' + answer;', 'return headingOf(item) + \' \' + answer;', '复制丢失题干换行'],
    [source, 'blocks.join(\'\\n\\n\')', 'blocks.join(\'\\n\')', '多题复制缺少空行分隔'],
    [source, 'values.length === 0 ? skipped', 'values.length === 0 ? \'已跳过\'', '跳过文案参数被忽略'],
    [source, '.onClick((): void => { this.onOpen(); })', '.onClick((): void => {})', '摘要点击回调缺失'],
    [source, "SymbolGlyph($r('sys.symbol.chevron_right'))", "SymbolGlyph($r('sys.symbol.chevron_down'))", '摘要右箭头回退'],
    [source, '@Prop detail: boolean = false;', '', 'detail 入参缺失'],
    [source, 'this.QuestionBlock(item, this.multi())', 'this.QuestionBlock(item, false)', '详情逐题复制按钮丢失'],
    [source, 'replyCopyText([item], this.skippedLabel())', "''", '逐题复制内容为空'],
    [resources, '"value": "已答 %d 题 · 跳过 %d 题"', '"value": "已回答 %d 题"', '混合文案回退'],
    [resources, '"value": "回答："', '"value": "答案："', '回答格式前缀漂移']
  ];
  for (const [text, before, after, label] of mutants) {
    assert.ok(text.includes(before), '变异未命中：' + label);
    const nextSource = text === source ? text.replace(before, after) : source;
    const nextResources = text === resources ? text.replace(before, after) : resources;
    assert.throws(() => verify(nextSource, nextResources), assert.AssertionError, '未检出回归：' + label);
  }
}

console.log('PASS 摘要单行、详情展开与 replyCopyText 汇总');