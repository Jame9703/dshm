#!/usr/bin/env node
/** 验证 Markdown 文档预览的 frontmatter 拆分与元数据字段解析。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../phone/src/main/ets/mobile/MobileFrontmatter.ets', import.meta.url), 'utf8');

function compile(code) {
  const raw = runInNewContext(stripTypeScriptTypes(code.replaceAll('export ', '')) +
    '\n({ splitFrontmatter, parseFrontmatterFields })');
  return {
    splitFrontmatter(text) {
      const value = raw.splitFrontmatter(text);
      return value === undefined ? undefined : { source: value.source, body: value.body };
    },
    parseFrontmatterFields(source) {
      const value = raw.parseFrontmatterFields(source);
      return value === undefined ? undefined : Array.from(value, field => ({ key: field.key, value: field.value, block: field.block }));
    }
  };
}

function verify(frontmatter) {
  const { splitFrontmatter, parseFrontmatterFields } = frontmatter;
  assert.equal(splitFrontmatter('# 标题\n\n正文'), undefined);
  assert.equal(splitFrontmatter(' ---\na: 1\n---\n正文'), undefined);
  assert.equal(splitFrontmatter('正文\n---\na: 1\n---\n'), undefined);
  assert.equal(splitFrontmatter('---\na: 1\n'), undefined, '未闭合不算 frontmatter');
  assert.deepEqual(splitFrontmatter('---\ntitle: 文档\n---\n正文\n第二段'), {
    source: 'title: 文档', body: '正文\n第二段'
  });
  assert.deepEqual(splitFrontmatter('\uFEFF--- \r\na: 1\r\n...\r\n正文'), {
    source: 'a: 1', body: '正文'
  });
  assert.deepEqual(splitFrontmatter('---\n---\n正文'), { source: '', body: '正文' }, '空块闭合在下一行');
  assert.deepEqual(splitFrontmatter('---\n# 只注释\n---\n'), { source: '# 只注释', body: '' });
  assert.equal(splitFrontmatter('---\n' + 'a: ' + 'x'.repeat(20000) + '\n---\n'), undefined, '超长不解析');

  assert.deepEqual(parseFrontmatterFields(''), []);
  assert.deepEqual(parseFrontmatterFields('   \n# 注释\n'), []);
  const basic = parseFrontmatterFields([
    '# 文档元数据', 'title: Hello world # 行尾注释', 'quoted: "a # b"', "single: 'it''s'",
    'draft: true', 'num: 1.0', 'nothing: null', 'empty:'
  ].join('\n'));
  assert.deepEqual(basic, [
    { key: 'title', value: 'Hello world', block: false },
    { key: 'quoted', value: 'a # b', block: false },
    { key: 'single', value: "it's", block: false },
    { key: 'draft', value: 'true', block: false },
    { key: 'num', value: '1.0', block: false },
    { key: 'nothing', value: 'null', block: false },
    { key: 'empty', value: '', block: false }
  ]);
  assert.deepEqual(parseFrontmatterFields('"a: b": c'), [{ key: 'a: b', value: 'c', block: false }]);
  assert.deepEqual(parseFrontmatterFields("'k': v"), [{ key: 'k', value: 'v', block: false }]);
  assert.deepEqual(parseFrontmatterFields('escaped: "line\\nnext \\u4e2d"'), [
    { key: 'escaped', value: 'line\nnext 中', block: false }
  ]);
  assert.equal(parseFrontmatterFields('bad: "\\q"'), undefined, '未知转义是无效 YAML');
  assert.equal(parseFrontmatterFields('bad: "unclosed'), undefined);
  assert.equal(parseFrontmatterFields("bad: 'unclosed"), undefined);

  assert.deepEqual(parseFrontmatterFields('desc: |\n  line one\n  line two\nnext: 1'), [
    { key: 'desc', value: 'line one\nline two', block: false },
    { key: 'next', value: '1', block: false }
  ]);
  assert.deepEqual(parseFrontmatterFields('desc: >-\n  line one\n  line two\n\n  para'), [
    { key: 'desc', value: 'line one line two\npara', block: false }
  ]);

  assert.deepEqual(parseFrontmatterFields('tags:\n  - one\n  - two\nnext: x'), [
    { key: 'tags', value: '- one\n- two', block: true },
    { key: 'next', value: 'x', block: false }
  ], '块列表保留作者原文并去掉公共缩进');
  assert.deepEqual(parseFrontmatterFields('tags:\n- one\n- two\nnext: x'), [
    { key: 'tags', value: '- one\n- two', block: true },
    { key: 'next', value: 'x', block: false }
  ], '与键同缩进的块列表');
  assert.deepEqual(parseFrontmatterFields('meta:\n  author: A\n  year: 2020\nnext: v'), [
    { key: 'meta', value: 'author: A\nyear: 2020', block: true },
    { key: 'next', value: 'v', block: false }
  ], '嵌套对象保持块原文');
  assert.deepEqual(parseFrontmatterFields('tags: [a, b]\nmeta: {a: 1}'), [
    { key: 'tags', value: '[a, b]', block: true },
    { key: 'meta', value: '{a: 1}', block: true }
  ]);
  assert.deepEqual(parseFrontmatterFields('tags: [a,\n  b]'), [
    { key: 'tags', value: '[a,\nb]', block: true }
  ]);
  assert.equal(parseFrontmatterFields('tags: [a, b'), undefined, '未闭合流式集合');
  assert.equal(parseFrontmatterFields('tags: ]'), undefined);
  assert.equal(parseFrontmatterFields('meta: {a: 1]'), undefined);
  assert.deepEqual(parseFrontmatterFields('ref: *other'), [{ key: 'ref', value: '*other', block: true }]);
  assert.deepEqual(parseFrontmatterFields('summary: first line\n  second line'), [
    { key: 'summary', value: 'first line second line', block: false }
  ]);
  assert.deepEqual(parseFrontmatterFields('summary:\n  first\n  second'), [
    { key: 'summary', value: 'first second', block: false }
  ]);
  assert.deepEqual(parseFrontmatterFields('a: &anchor\n  x: 1'), [
    { key: 'a', value: 'x: 1', block: true }
  ]);

  for (const invalid of [
    '- one\n- two', 'hello', '  a: 1', ': value', 'a: [unclosed', 'a: "unclosed',
    'a: b: c', 'a: 1\na: 2', 'a:\n\t- one', 'a: 1\n- bad', 'a: - one', 'a: ? bad'
  ]) {
    assert.equal(parseFrontmatterFields(invalid), undefined, JSON.stringify(invalid));
  }
}

verify(compile(source));
const workspace = readFileSync(new URL('../phone/src/main/ets/mobile/MobileWorkspace.ets', import.meta.url), 'utf8');
assert.match(workspace, /MarkdownView\(\{[\s\S]{0,260}?previewDocument: true/, '文档预览向 MarkdownView 开启 frontmatter 元数据');
assert.ok(workspace.includes('staticHtmlDocument(this.page.text)') && workspace.includes("this.ReaderAction($r('app.string.mobile_files_raw')"),
  'HTML 静态展示与源码切换保持可用');
assert.ok(workspace.includes('StaticFileView({'), '静态 HTML 使用隔离的 StaticFileView');
if (process.argv.includes('--self-test')) {
  assert.throws(() => verify(compile(source.replace('source: match[1] ?? \'\'', 'source: \'\''))), assert.AssertionError);
  assert.throws(() => verify(compile(source.replace('return trimmed.length === 0 || trimmed.startsWith(\'#\');', 'return true;'))), assert.AssertionError);
  assert.throws(() => verify(compile(source.replace('block = true;\n        i = flow.next;', 'block = false;\n        i = flow.next;'))), assert.AssertionError);
}
console.log('PASS Markdown frontmatter 拆分、字段解析、块集合、无效回退与自检');
