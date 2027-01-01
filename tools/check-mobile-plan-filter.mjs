#!/usr/bin/env node
/** Replay local history filtering and excerpts with the actual redaction functions. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = name => readFileSync(new URL('../phone/src/main/ets/mobile/'+name+'.ets',import.meta.url),'utf8').replaceAll('\r','');
const history = read('MobilePlanHistory');
const mask = read('MobileSecretDisplay').replace(/^export /gm,'');
function compile(source) {
  const helpers = ['planMatches','planExcerpt'].map(name=>{
    const fn = source.match(new RegExp('^function '+name+'\\([\\s\\S]*?^}', 'm'));
    assert.ok(fn, name);
    return fn[0];
  });
  return runInNewContext(stripTypeScriptTypes([mask,...helpers,'({planMatches,planExcerpt})'].join('\n')));
}
function verifyContracts(match) {
  assert.equal(typeof match, 'function', 'planMatches 必须是函数');
  let seq = 0;
  const plan = (fields) => Object.freeze({ callId: 'call-' + (++seq), title: '', markdown: '', seq: seq, time: 1700000000000, ...fields });
  const hit = (target, query, expected, label) => assert.equal(match(target, query), expected,
    label + '：planMatches(..., ' + JSON.stringify(query) + ') 应为 ' + expected);

  const empty = plan({});
  const words = plan({ title: 'Deploy 部署', markdown: '步骤一\nStep Two' });
  for (const query of ['', ' ', '\t\n', '   \t  ', '\u3000']) {
    hit(empty, query, true, '空串全命中（空字段）');
    hit(words, query, true, '空串全命中（trim 后为空）');
  }
  hit(words, '  Deploy 部署  ', true, '查询先 trim 再匹配');
  hit(words, '\t步骤一\n', true, 'trim 制表换行');
  hit(words, '  不存在  ', false, 'trim 后未命中返回 false');

  const a = plan({ title: '发布方案', markdown: 'alpha 内容' });
  const b = plan({ title: '发布方案', markdown: 'beta 内容' });
  hit(a, '发布方案', true, '同名标题命中 a');
  hit(b, '发布方案', true, '同名标题命中 b');
  hit(a, 'alpha', true, '同名不同正文 a 命中自身正文');
  hit(b, 'alpha', false, '同名不同正文 b 不得命中 a 的正文');
  hit(a, 'beta', false, '同名不同正文 a 不得命中 b 的正文');
  hit(b, 'beta', true, '同名不同正文 b 命中自身正文');
  hit(a, '  ALPHA  ', true, 'trim + 大小写不敏感正文 a');
  hit(b, '  ALPHA  ', false, '同名 b 不命中大小写正文');

  const zh = plan({ title: '重构计划', markdown: '优化数据库索引' });
  hit(zh, '重构', true, '中文标题命中');
  hit(zh, '数据库', true, '中文正文命中');
  hit(zh, '缺失词', false, '中文未命中');
  const emoji = plan({ title: '🚀 发布计划', markdown: '完成 🎉 庆祝 🎉' });
  hit(emoji, '🚀', true, 'emoji 标题命中');
  hit(emoji, '🎉 庆祝', true, 'emoji 正文组合命中');
  hit(emoji, '🚀 发布', true, 'emoji 与中文跨词命中');
  hit(emoji, '😀', false, '未出现 emoji 不命中');

  const c = plan({ title: 'Hello World', markdown: 'MixedCASE 计划' });
  hit(c, 'hello world', true, '小写查大写标题');
  hit(c, 'HELLO', true, '大写查混合标题');
  hit(c, 'mixedcase', true, '小写查混合正文');
  hit(c, 'MixedCase', true, '混合大小写正文');
  hit(c, 'hell0', false, '大小写不敏感不等于忽略字符');

  const literal = plan({ title: 'axb.com', markdown: 'x+y*z? [tag] (v1) a+b? $1 ^caret end$ {brace} \\slash' });
  hit(literal, 'a.b', false, '点号必须按字面量');
  hit(literal, '.*', false, '.* 不得当通配符');
  hit(literal, '.+', false, '.+ 不得当通配符');
  hit(literal, 'x.y', false, 'x.y 不得匹配 x+y');
  hit(literal, '[t]', false, '[t] 不得按字符类匹配');
  hit(literal, '(v)', false, '(v) 不得按分组匹配');
  hit(literal, 'x+y*z?', true, '含 + * ? 的字面量命中');
  hit(literal, '[tag]', true, '方括号字面量命中');
  hit(literal, '(v1)', true, '圆括号字面量命中');
  hit(literal, 'a+b?', true, 'a+b? 字面量命中');
  hit(literal, '$1', true, '美元符字面量命中');
  hit(literal, '^caret', true, '脱字符字面量命中');
  hit(literal, 'end$', true, '尾部美元符字面量命中');
  hit(literal, '{brace}', true, '花括号字面量命中');
  hit(literal, '\\slash', true, '反斜杠字面量命中');
  const plain = plan({ title: '普通标题', markdown: '普通正文' });
  for (const query of ['[', '(', '*', '?', '\\', '+', ')']) {
    hit(plain, query, false, '非法正则字符按字面量不命中且不抛错：' + query);
  }

  const sk = 'sk-' + 'Abcde1234567890xyzXYZ98765432';
  const skPlan = plan({ title: '密钥 ' + sk, markdown: '其余正文' });
  hit(skPlan, sk, false, '完整 sk 凭据不得命中');
  hit(skPlan, '98765432', false, 'sk 凭据隐藏后缀不得命中');
  hit(skPlan, 'xyzXYZ', false, 'sk 凭据隐藏字母不得命中');
  hit(skPlan, '  ' + sk + '  ', false, 'trim 后完整凭据仍不得命中');
  hit(skPlan, 'sk-Abcde', true, 'sk 可见前缀仍可命中');
  hit(skPlan, '密钥', true, '凭据所在标题普通文字仍可命中');
  hit(skPlan, '其余正文', true, '凭据计划正文仍可命中');

  const gh = 'ghp_' + 'A'.repeat(28) + 'SECRETZZ';
  const ghPlan = plan({ title: '部署', markdown: 'token ' + gh + ' 已验证' });
  hit(ghPlan, gh, false, '完整 ghp 凭据不得命中');
  hit(ghPlan, 'SECRETZZ', false, 'ghp 凭据隐藏后缀不得命中');
  hit(ghPlan, 'ghp_AAAA', true, 'ghp 可见前缀仍可命中');
  hit(ghPlan, '已验证', true, '凭据同字段普通文字仍可命中');

  const urlText = 'https://alice:hunter2@example.com/path';
  const urlPlan = plan({ title: urlText, markdown: '正文' });
  hit(urlPlan, 'hunter2', false, 'URL 密码不得命中');
  hit(urlPlan, 'alice', true, 'URL 用户名仍可命中');
  hit(urlPlan, 'https://alice', true, 'URL 前缀字面量命中');
  hit(urlPlan, 'example.com/path', true, 'URL 主机路径命中');

  const beginTitle = '-----BEGIN RSA PRIVATE KEY-----';
  const body = 'keepvisible 关键词\n-----END RSA PRIVATE KEY-----';
  const splitPlan = plan({ title: beginTitle, markdown: body });
  hit(splitPlan, 'keepvisible', true, '标题与正文必须分别脱敏，正文不被标题 BEGIN 吞没');
  hit(splitPlan, '关键词', true, '分别脱敏后正文中文仍命中');
  hit(splitPlan, 'BEGIN', false, '标题 BEGIN 标记应被脱敏不可命中');
}

function verify(source) {
  const {planMatches,planExcerpt} = compile(source);
  verifyContracts(planMatches);
  assert.equal(planExcerpt({title:'标题', markdown:'# 标题\n\n正文 fox'}, '标题'),'正文 fox');
  const marker = 'ghp_'+'Q'.repeat(28)+'SECRETZZ';
  const plan = {title:'title',markdown:'line\r\n'+marker+'\nReadable note 🚀'};
  const snippet = planExcerpt(plan,'readable');
  assert.ok(snippet.includes('Readable note 🚀'));
  assert.ok(!snippet.includes('SECRETZZ'));
  assert.ok(!/[\r\n]/.test(snippet));
  assert.ok(snippet.startsWith('…'));
  assert.equal(planExcerpt(plan,'   '),'');
  const wide = {title:'title',markdown:'x'.repeat(139)+'🚀'.repeat(90)+'end'};
  assert.ok(planExcerpt(wide,'x').isWellFormed());
  assert.ok(planExcerpt(wide,'end').isWellFormed());
}

verify(history);
if (process.argv.includes('--self-test')) {
  for (const [before,after] of [
    ['maskedDisplay(plan.title).toLowerCase()', 'plan.title.toLowerCase()'],
    ['maskedDisplay(plan.markdown).toLowerCase()', 'plan.markdown.toLowerCase()'],
    ['const body = maskedDisplay(plan.markdown);','const body = plan.markdown;'],
    ['query.trim().toLowerCase()', 'query.toLowerCase()'],
    ['query.trim().toLowerCase()', 'query.trim()'],
    ['.includes(needle)', '.includes("")'],
    ['end--;','end -= 0;']
  ]) {
    const bad = history.replace(before,after);
    assert.notEqual(bad,history);
    assert.throws(()=>verify(bad),assert.AssertionError,before);
  }
}
console.log('PASS 历史计划搜索、同名版本、脱敏、字面匹配与摘录边界');
