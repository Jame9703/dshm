#!/usr/bin/env node
/** 只在内存中回放 Office 原文解析、编辑草稿、脱敏和提交前校验。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const mobile = file => read('phone/src/main/ets/mobile/' + file + '.ets');
const protocol = file => read('connection/src/main/ets/protocol/' + file + '.ets');
const validator = protocol('OfficeCopy').match(/^export function officeChangeValid\([\s\S]*?^\}/m)?.[0];
assert.ok(validator, '必须复用连接层的实际更改校验');
const source = [protocol('JsonValue'), mobile('MobileSecretDisplay'), mobile('MobileRevealModel'), validator,
  mobile('MobileOfficeDraft'), '({ MobileOfficeDraft, officePage })'].join('\n')
  .replace(/^import .*;$/gm, '').replace(/^export /gm, '');

function verify(code) {
  const { MobileOfficeDraft, officePage } = runInNewContext(stripTypeScriptTypes(code));
  const path = '/qa/报告 "12".docx';
  const draft = new MobileOfficeDraft(path);
  const row = (id = 'docx:p:0', value = '内容') => ({ id, value, label: '标签', readOnly: false });
  const page = (item, patch = {}) => officePage({ ok: true, pageSize: 20, items: [item], ...patch }, '').items[0];
  const first = page(row());
  assert.equal(draft.canEdit(first), true);
  assert.equal(draft.value(first), '内容');
  for (const readOnly of [true, null, undefined, 0, 'false']) {
    const denied = page({ ...row(), readOnly });
    assert.equal(draft.canEdit(denied), false);
    assert.equal(draft.set(denied, '改动'), 'invalid');
  }
  for (const truncated of [true, false, null, 0, 'false']) {
    assert.equal(draft.canEdit(page({ ...row(), truncated })), truncated === false);
    assert.equal(draft.canEdit(page(row(), { truncated })), truncated === false);
  }
  assert.equal(draft.canEdit(page(row('docx:p:1', '长'.repeat(4097)))), false);
  assert.equal(draft.canEdit(page(row('docx:p:1', '🌿'.repeat(4096)))), true);
  assert.equal(draft.canEdit(page(row('docx:p:1', '🌿'.repeat(4095) + '两字'))), false);
  assert.equal(draft.canEdit(page(row('pptx:p:1:2:3'))), false, '锚点与文档类型不匹配');
  assert.equal(draft.canEdit(page(row('docx:t:1:2:0'))), true);
  const slides = new MobileOfficeDraft('/qa/demo.pptx');
  assert.equal(slides.canEdit(page(row('pptx:p:2:1:0'))), true);
  assert.equal(slides.set(row('pptx:t:2:1:3:0'), '修改表格'), '');

  const secret = 'sk-' + '4'.repeat(24);
  const privateRow = row(first.id, secret);
  assert.equal(draft.canEdit(privateRow), false);
  assert.equal(draft.canEdit({ ...first, label: secret }), false);
  assert.equal(draft.value(privateRow).includes(secret), false, '脱敏原文不得回填为明文');
  assert.equal(draft.set(privateRow, '换掉原文'), 'invalid');
  assert.equal(draft.set(first, secret), 'invalid');
  assert.equal(draft.count(), 0);
  const sheet = new MobileOfficeDraft('/qa/共享.xlsx');
  const cell = row('xlsx:统计:B2', '25');
  assert.equal(sheet.canEdit(row('xlsx:' + secret + ':B2')), false);
  assert.equal(sheet.canEdit(row(cell.id, '=SUM(A1:A3)')), false);
  for (const formula of ['=1+1', '  =SUM(A1:A3)', '\t=1', '\n=1']) {
    assert.equal(sheet.set(cell, formula), 'formula');
  }
  for (const literal of ['-12', '+86', '@名字', 'A=B']) assert.equal(sheet.set(cell, literal), '');
  assert.equal(sheet.count(), 1);
  assert.equal(sheet.value(cell), 'A=B');
  assert.equal(sheet.set(cell, '=A1'), 'formula');
  assert.equal(sheet.value(cell), 'A=B');
  assert.equal(draft.set(first, '=普通文本\n\t保留缩进'), '');
  assert.equal(draft.value({ ...first }), '=普通文本\n\t保留缩进');
  assert.equal(draft.changed(first.id), true);
  assert.equal(draft.set(first, '字'.repeat(8192)), '');
  assert.equal(draft.set(first, '字'.repeat(8193)), 'limit');
  for (const invalid of ['', 'a\0', 'a\x0B', 'a\x1F', 'a\uFFFF', '\uD800', '\uDC00']) {
    assert.equal(draft.set(first, invalid), 'invalid');
  }
  assert.equal(draft.value(first), '字'.repeat(8192), '拒绝的输入不能覆盖已确认草稿');
  assert.equal(draft.set(first, first.value), '');
  assert.equal(draft.count(), 0);
  assert.equal(draft.changed(first.id), false);

  // 同一模型跨页重读时条目对象不同。按锚点替换，不修改页面对象或已交出的请求。
  const field = i => page(row('docx:p:' + i));
  for (let i = 0; i < 40; i++) assert.equal(draft.set(field(i), '改动' + i), '');
  assert.equal(draft.set(field(40), '第41处'), 'limit');
  assert.equal(draft.set(field(20), '第二页更新'), '');
  assert.equal(draft.count(), 40);
  assert.equal(draft.value(field(20)), '第二页更新');
  assert.equal(draft.value(field(0)), '改动0');
  const sent = draft.changes();
  assert.equal(sent.length, 40);
  assert.equal(new Set(sent.map(entry => entry.id)).size, 40);
  assert.deepEqual(Object.keys(sent[0]).sort(), ['id', 'value']);
  sent[0].value = '外部修改';
  assert.equal(draft.value(field(0)), '改动0');
  assert.equal(draft.set(field(1), field(1).value), '');
  assert.equal(draft.set(field(40), '补入'), '');
  assert.equal(sent[1].value, '改动1');
  draft.clear();
  assert.equal(draft.value(first), first.value);
  assert.equal(draft.count(), 0);
  assert.equal(draft.changes().length, 0);

  // 用 Node 独立计量实际 JSON 的 UTF-8 长度，包含路径、版本、转义和非 BMP 字符。
  const bytes = changes => Buffer.byteLength(JSON.stringify({ action: 'edit', path, version: 'a'.repeat(64), changes }));
  const limit = 128 * 1024;
  for (let i = 0; i < 5; i++) assert.equal(draft.set(field(i), '汉'.repeat(8192)), '');
  const suffix = 'é中🪴"\\\n\t';
  const room = limit - bytes([...draft.changes(), { id: field(5).id, value: suffix }]);
  assert.ok(room > 0 && suffix.length + room + 1 <= 8192);
  const exact = suffix + 'A'.repeat(room);
  assert.equal(draft.set(field(5), exact), '');
  assert.equal(bytes(draft.changes()), limit);
  assert.equal(draft.set(field(5), exact + 'B'), 'limit');
  assert.equal(draft.value(field(5)), exact);
  assert.equal(draft.set(field(6), 'A'), 'limit');
  assert.equal(draft.count(), 6);
  assert.equal(draft.set(field(5), suffix), '');
  assert.equal(draft.set(field(6), 'A'), '');
}

verify(source);
if (process.argv.includes('--self-test')) {
  const mutations = [
    ['item.readOnly !== false', 'item.readOnly === true'],
    ["getBoolean(raw, 'truncated') !== false", "getBoolean(raw, 'truncated') === true"],
    ["getBoolean(entry, 'truncated') !== false", "getBoolean(entry, 'truncated') === true"],
    ['.length > 4096) {', '.length > 4097) {'],
    ['needsMask(item.value)', 'false'], ['needsMask(item.label)', 'false'], ['needsMask(item.id)', 'false'],
    ['return maskedDisplay(item.value);', 'return item.value;'],
    ['needsMask(value) || !officeChangeValid(this.path, next)', '!officeChangeValid(this.path, next)'],
    ['!officeChangeValid(this.path, next)', 'false'],
    ["&& value.trimStart().startsWith('=')", "&& value.startsWith('=')"],
    ['this.edits.delete(item.id);', ''],
    ['this.edits.clear();', ''],
    ['this.edits.size >= OFFICE_CHANGE_COUNT', 'this.edits.size > OFFICE_CHANGE_COUNT'],
    ['value.length > OFFICE_CHANGE_LENGTH ||\n      (!this.edits', 'false ||\n      (!this.edits'],
    ['return bytes <= OFFICE_BODY_BYTES;', 'return bytes < OFFICE_BODY_BYTES;'],
    ["'path': path, 'version': '0'.repeat(64)", "'path': '', 'version': '0'.repeat(64)"],
    ['bytes += 2;', 'bytes++;'],
    ['code >= 0xd800 && code <= 0xdbff', 'false']
  ];
  for (const [before, after] of mutations) {
    const mutated = source.replace(before, after);
    assert.notEqual(mutated, source, '变异失效 ' + before);
    assert.throws(() => verify(mutated), assert.AssertionError, '未检出回归 ' + before);
  }
  console.log('PASS Office 草稿自检，全部 ' + mutations.length + ' 项变异均已检出');
} else {
  console.log('PASS Office 跨页修改、只读与脱敏、公式保护及 UTF-8 请求边界');
}
