#!/usr/bin/env node
/** 验证 MobileQuestionReply 按 answerValues 实际结果统计标题，不构建、不联网。 */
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

function compile(source) {
  const fn = extract(source, /function answerValues\([\s\S]*?^}/m, 'answerValues');
  const answered = extract(source, /^  private answeredCount\(\)[\s\S]*?^  }/m, 'answeredCount');
  const skipped = extract(source, /^  private skippedCount\(\)[\s\S]*?^  }/m, 'skippedCount');
  const code = stripTypeScriptTypes([
    fn,
    'class Counter {', answered, skipped, '}',
    '({ answerValues, count(questions) { const c = new Counter(); c.questions = questions;'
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
  const q = (id, values) => ({ id, header: '', question: id, values });
  assert.deepEqual([...compile(source).answerValues(q('a', [' 生产 ', '   ', '灰度先发']))], [' 生产 ', '灰度先发']);
  const cases = [
    [[q('1', ['是']), q('2', ['日志', '缓存']), q('3', [])], '已答 2 题 · 跳过 1 题'],
    [[q('1', ['是']), q('2', ['否']), q('3', ['自定义'])], '已回答 3 题'],
    [[q('1', []), q('2', ['   ']), q('3', [''])], '已跳过 3 题'],
    [[q('1', [])], '已跳过'],
    [[q('1', ['方案 A'])], '已回答'],
    [[q('1', ['是']), q('2', [])], '已答 1 题 · 跳过 1 题'],
    [[q('1', ['a']), q('2', ['b']), q('3', ['c']), q('4', [])], '已答 3 题 · 跳过 1 题']
  ];
  const compiled = compile(source);
  for (const [questions, expected] of cases) {
    assert.deepEqual(
      { ...compiled.count(questions) },
      { answered: questions.filter(item => compiled.answerValues(item).length > 0).length,
        skipped: questions.filter(item => compiled.answerValues(item).length === 0).length });
    assert.equal(summary(questions, strings, compiled.count.bind(compiled)), expected);
  }
  assert.match(source, /this\.answeredCount\(\) === 0\) \{\s*Text\(\$r\('app\.string\.mobile_question_reply_skipped_count', this\.skippedCount\(\)\)\)/);
  assert.match(source, /this\.skippedCount\(\) > 0\) \{\s*Text\(\$r\('app\.string\.mobile_question_reply_mixed', this\.answeredCount\(\), this\.skippedCount\(\)\)\)/);
  assert.match(source, /Text\(\$r\('app\.string\.mobile_question_reply_count', this\.questions\.length\)\)/);
  assert.match(source, /this\.answeredCount\(\) === 0 \? \$r\('app\.string\.mobile_question_reply_skipped'\)\s*: \$r\('app\.string\.mobile_question_reply_answered'\)\)/);
}

const source = read(replyPath);
const resources = read(resPath);
verify(source, resources);

if (process.argv.includes('--self-test')) {
  const mutants = [
    [source, 'if (value.trim().length > 0) {', 'if (value.length > 0) {', '空白答案未跳过'],
    [source, 'count++;', 'count = count;', '真实计数丢失'],
    [source, 'this.skippedCount() > 0) {', 'this.skippedCount() > 99) {', '混合分支缺失'],
    [source, "this.answeredCount() === 0 ? $r('app.string.mobile_question_reply_skipped')", "this.answeredCount() === 0 ? $r('app.string.mobile_question_reply_answered')", '单题跳过误报已回答'],
    [resources, '"value": "已答 %d 题 · 跳过 %d 题"', '"value": "已回答 %d 题"', '混合文案回退']
  ];
  for (const [text, before, after, label] of mutants) {
    assert.ok(text.includes(before), '变异未命中：' + label);
    const next = text === source ? [text.replace(before, after), resources] : [source, text.replace(before, after)];
    assert.throws(() => verify(next[0], next[1]), assert.AssertionError, '未检出回归：' + label);
  }
}

console.log('PASS 已答/跳过计数与标题文案');