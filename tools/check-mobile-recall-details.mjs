#!/usr/bin/env node
/**
 * 门禁：手机端跨会话召回引用统计组件（MobileRecallDetails）。
 * 覆盖：
 *   ① 纯函数有界校验、总计、计数格式化与行键区分；
 *   ② 静态核对默认单行收起、折叠态省略提醒、截断提示、明暗色、WebUiIcon 与无障碍；
 *   ③ 无浮窗/玻璃材质、无内部标识/正文、严格 ArkTS 子集；
 *   ④ 资源 json 与源码引用一致，文案与 .52 RecallBody / locale 对齐；
 *   ⑤ 与 SessionRecallStat / ConversationEntry 归属契约一致；
 *   ⑥ --self-test 变异确保检查能发现回退。
 * 用法：node tools/check-mobile-recall-details.mjs [--self-test]
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const TARGET = 'phone/src/main/ets/mobile/MobileRecallDetails.ets';
const RESOURCE = 'phone/src/main/resources/base/element/mobile_recall_details.json';
const UPSTREAM = 'dist/core/work/dsh-core-0.3.0-rc.5+dshm.52/node_modules/@deepseek-ai';
const read = path => readFileSync(ROOT + '/' + path, 'utf8').replace(/\r/g, '');
const plain = value => JSON.parse(JSON.stringify(value));

function compile(source) {
  const at = source.indexOf('@Component');
  assert.ok(at > 0, '缺少 @Component 组件段');
  const prefix = source.slice(0, at).replace(/^export /gm, '').replace(/^import .*$/gm, '');
  const js = stripTypeScriptTypes(prefix);
  return runInNewContext(
    js + '\n;({ sanitizeRecallStats, mobileRecallTotals, formatRecallCount, mobileRecallRowKey })', {});
}

function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function verifyResources(source, resourceText = read(RESOURCE)) {
  let parsed;
  assert.doesNotThrow(() => { parsed = JSON.parse(resourceText); }, '资源 json 必须可解析');
  const entries = parsed.string;
  assert.ok(Array.isArray(entries) && entries.length > 0, '资源 json 缺少 string 数组');
  const map = new Map();
  for (const entry of entries) {
    assert.equal(typeof entry.name, 'string', '资源 name 必须为字符串');
    assert.equal(typeof entry.value, 'string', '资源 value 必须为字符串');
    assert.ok(entry.name.startsWith('mobile_recall_details_'), '资源名必须使用独立前缀：' + entry.name);
    assert.ok(!map.has(entry.name), '资源名重复：' + entry.name);
    assert.ok(entry.value.length > 0, '资源文案不得为空：' + entry.name);
    map.set(entry.name, entry.value);
  }
  const used = new Set(Array.from(source.matchAll(/\$r\('app\.string\.([a-z0-9_]+)'/g), m => m[1]));
  assert.ok(used.size > 0, '组件未引用任何文案资源');
  for (const name of used) {
    assert.ok(map.has(name), '组件引用了不存在的资源：' + name);
  }
  for (const name of map.keys()) {
    assert.ok(used.has(name), '资源未被组件使用：' + name);
  }
  const placeholders = value => (value.match(/%s/g) || []).length;
  assert.equal(map.get('mobile_recall_details_counts'), '保留 %s 条 · 省略 %s 条');
  assert.equal(placeholders(map.get('mobile_recall_details_counts')), 2);
  assert.equal(map.get('mobile_recall_details_truncated'), '已截断');
  assert.equal(map.get('mobile_recall_details_omitted'), '省略 %s 条');
  assert.equal(map.get('mobile_recall_details_kept'), '保留 %s 条');
  assert.equal(placeholders(map.get('mobile_recall_details_omitted')), 1);
  assert.equal(placeholders(map.get('mobile_recall_details_kept')), 1);
  for (const name of ['mobile_recall_details_collapsed_aria', 'mobile_recall_details_collapsed_truncated_aria',
    'mobile_recall_details_expanded_aria', 'mobile_recall_details_expanded_truncated_aria']) {
    assert.equal(placeholders(map.get(name)), 3, name + ' 需要 2 个总数与 1 个总数参数');
  }
  assert.ok(map.get('mobile_recall_details_collapsed_aria').includes('点按展开'));
  assert.ok(map.get('mobile_recall_details_collapsed_truncated_aria').includes('已截断'));
  assert.ok(map.get('mobile_recall_details_expanded_aria').includes('点按收起'));
  assert.ok(map.get('mobile_recall_details_expanded_truncated_aria').includes('已截断'));
  assert.ok(map.get('mobile_recall_details_row_truncated_aria').includes('已截断'));
  assert.equal(placeholders(map.get('mobile_recall_details_row_aria')), 3);
  assert.equal(placeholders(map.get('mobile_recall_details_row_truncated_aria')), 3);
}

function verifyPure(api) {
  const s = (label, retained, omitted, truncated) => ({ label, retained, omitted, truncated });
  const input = [s('甲', 5, 2, false), s('乙', 0, 0, true)];
  const safe = plain(api.sanitizeRecallStats(input));
  assert.deepEqual(safe, input);
  assert.notEqual(api.sanitizeRecallStats(input)[0], input[0], '必须复制统计对象');
  assert.deepEqual(plain(api.sanitizeRecallStats([])), []);
  assert.deepEqual(plain(api.sanitizeRecallStats(null)), []);
  assert.deepEqual(plain(api.sanitizeRecallStats(undefined)), []);

  const dirty = [null, undefined, s('', 1, 0, false), s(7, 1, 0, false), s('x'.repeat(257), 1, 0, false),
    s('neg', -1, 0, false), s('frac', 1.5, 0, false), s('nan', NaN, 0, false), s('str', '1', 0, false),
    s('omit-neg', 1, -2, false), s('omit-frac', 1, 0.5, false), s('trunc', 1, 0, 'yes'), s('ok', 9, 3, true)];
  assert.deepEqual(plain(api.sanitizeRecallStats(dirty)), [s('ok', 9, 3, true)], '畸形统计必须过滤');

  const many = Array.from({ length: 80 }, (_, i) => s('L' + i, 1, 0, false));
  assert.equal(api.sanitizeRecallStats(many).length, 64, '统计行数必须有界');
  const heavy = Array.from({ length: 64 }, (_, i) => s(String(i).padStart(2, '0') + 'x'.repeat(254), 1, 0, false));
  const heavySafe = plain(api.sanitizeRecallStats(heavy));
  assert.ok(heavySafe.length <= Math.floor(4096 / 256));
  assert.ok(heavySafe.reduce((sum, row) => sum + row.label.length, 0) <= 4096, '标签总长度必须有界');

  const totals = api.mobileRecallTotals(input);
  assert.equal(totals.sessions, 2);
  assert.equal(totals.retained, 5);
  assert.equal(totals.omitted, 2);
  assert.equal(totals.truncated, true);
  const empty = api.mobileRecallTotals([]);
  assert.deepEqual(plain(empty), { sessions: 0, retained: 0, omitted: 0, truncated: false });
  const noTrunc = api.mobileRecallTotals([s('A', 3, 0, false), s('B', 4, 1, false)]);
  assert.deepEqual(plain(noTrunc), { sessions: 2, retained: 7, omitted: 1, truncated: false });
  const clamped = api.mobileRecallTotals([s('A', Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER, false),
    s('B', 10, 10, false)]);
  assert.equal(clamped.retained, Number.MAX_SAFE_INTEGER);
  assert.equal(clamped.omitted, Number.MAX_SAFE_INTEGER);

  assert.equal(api.formatRecallCount(0), '0');
  assert.equal(api.formatRecallCount(7), '7');
  assert.equal(api.formatRecallCount(1234567), '1,234,567');
  assert.equal(api.formatRecallCount(Number.MAX_SAFE_INTEGER), '9,007,199,254,740,991');

  const a = s('abc', 1, 0, false);
  const b = s('abd', 1, 0, false);
  assert.notEqual(api.mobileRecallRowKey(a, 0), api.mobileRecallRowKey(b, 0), '同长度不同标签键必须区分');
  assert.notEqual(api.mobileRecallRowKey(a, 0), api.mobileRecallRowKey(a, 1), '索引参与键');
  assert.notEqual(api.mobileRecallRowKey(a, 0), api.mobileRecallRowKey(s('abc', 1, 1, false), 0));
  assert.notEqual(api.mobileRecallRowKey(a, 0), api.mobileRecallRowKey(s('abc', 1, 0, true), 0));
}

function verify(source = read(TARGET), resourceText) {
  verifyResources(source, resourceText);
  assert.match(source, /@Component\s+export struct MobileRecallDetails\s*\{/);
  assert.match(source, /@Prop stats: SessionRecallStat\[\] = \[\];/);
  assert.match(source, /@State private expanded: boolean = false;/, '默认必须单行收起且可展开');
  assert.match(source, /import type \{ SessionRecallStat \} from 'appstate';/);
  assert.match(source, /import \{ Light \} from '\.\/MobileTheme';/);
  assert.match(source, /import \{ WebUiGlyph, WebUiIcon \} from '\.\/WebUiIcon';/);

  // 单行折叠态：标题、会话数、省略/保留与截断提示都在头部行内，且全部单行省略。
  const headerAt = source.indexOf('Row({ space: 6 })');
  const headerEnd = source.indexOf('if (this.expanded) {', headerAt);
  assert.ok(headerAt > 0 && headerEnd > headerAt, '缺少折叠头部与展开分支');
  const header = source.slice(headerAt, headerEnd);
  assert.match(header, /WebUiIcon\(\{[\s\S]*glyph: WebUiGlyph\.LAYERS/);
  assert.match(header, /if \(this\.totals\(\)\.omitted > 0\) \{\s*Text\(\$r\('app\.string\.mobile_recall_details_omitted'/,
    '有省略时折叠态头部必须提醒');
  assert.match(header, /if \(this\.totals\(\)\.truncated\) \{\s*Text\(\$r\('app\.string\.mobile_recall_details_truncated'/,
    '截断时折叠态头部必须提示');
  assert.match(header, /SymbolGlyph\(this\.expanded \? \$r\('sys\.symbol\.chevron_up'\) : \$r\('sys\.symbol\.chevron_down'\)\)/);
  const headerTexts = header.match(/Text\([\s\S]*?\)\s*(?=\.fontSize)/g) || [];
  assert.ok(headerTexts.length >= 5, '折叠头部文案不完整');
  assert.equal((header.match(/\.maxLines\(1\)/g) || []).length, headerTexts.length, '折叠态所有文本必须单行');
  assert.match(header, /\.textOverflow\(\{ overflow: TextOverflow\.Ellipsis \}\)/);

  // 展开明细：每会话 label、保留/省略条数、截断提示、链接图标与无障碍文本。
  const rowAt = source.indexOf('StatRow(stat: SessionRecallStat, index: number)');
  const rowEnd = source.indexOf('build() {', rowAt);
  assert.ok(rowAt > 0 && rowEnd > rowAt, '缺少会话统计行');
  const row = source.slice(rowAt, rowEnd);
  assert.match(row, /WebUiIcon\(\{[\s\S]*glyph: WebUiGlyph\.LINK/);
  assert.match(row, /Text\(stat\.label\)[\s\S]*?\.maxLines\(1\)[\s\S]*?\.textOverflow\(\{ overflow: TextOverflow\.Ellipsis \}\)/);
  assert.match(row, /Text\(this\.countsText\(stat\)\)/, '每会话必须展示保留/省略条数');
  assert.match(row, /if \(stat\.truncated\) \{\s*Text\(\$r\('app\.string\.mobile_recall_details_truncated'\)\)/,
    '每条会话截断时需提示');
  assert.match(row, /\.accessibilityGroup\(true\)\s*\.accessibilityText\(this\.rowAria\(stat\)\)/);
  assert.match(source, /mobile_recall_details_counts', formatRecallCount\(stat\.retained\),\s*formatRecallCount\(stat\.omitted\)/);
  assert.match(source, /ForEach\(this\.rows\(\), \(stat: SessionRecallStat, index: number\) => \{\s*this\.StatRow\(stat, index\)/);
  assert.match(source, /mobileRecallRowKey\(stat, index\)/);

  // 交互与无障碍：仅头部点按切换，含展开/收起状态无障碍文案。
  assert.match(header, /\.accessibilityGroup\(true\)\s*\.accessibilityText\(this\.headerAria\(this\.totals\(\)\)\)/);
  assert.ok((source.match(/\.accessibilityGroup\(true\)/g) || []).length >= 2, '头部与会话行均需无障碍分组');
  assert.match(source, /\.onClick\(\(\): void => \{\s*this\.toggleExpanded\(\);\s*\}\)/);
  assert.equal((source.match(/\.onClick\(/g) || []).length, 1, '仅头部允许点按展开/收起');
  assert.match(source, /private toggleExpanded\(\): void \{\s*if \(this\.rows\(\)\.length > 0\) \{\s*this\.expanded = !this\.expanded;/);
  assert.match(source, /if \(this\.expanded\) \{/);
  assert.match(source, /mobile_recall_details_expanded_truncated_aria/);
  assert.match(source, /mobile_recall_details_collapsed_truncated_aria/);

  // 明暗色：全部使用主题 token，无写死单色；轻量层次无玻璃/浮窗。
  for (const token of ['Light.TEXT', 'Light.TEXT_SECONDARY', 'Light.TEXT_TERTIARY', 'Light.WARNING',
    'Light.WARNING_SOFT', 'Light.ACCENT', 'Light.SURFACE_ALT', 'Light.TILE_BORDER', 'Light.DIVIDER',
    'Light.PRESS_BG']) {
    assert.ok(source.includes(token), '缺少主题色 token ' + token);
  }
  const code = stripComments(source);
  assert.equal(/#[0-9A-Fa-f]{3,8}\b/.test(code), false, '不得写死颜色，需走深浅色 token');
  assert.equal(/immersive|systemMaterial|tintedMaterial|adaptiveMaterial|bindSheet|bindPopup|bindContentCover|CustomDialog|promptAction|backdropBlur|\.blur\(/.test(code), false,
    '不得引入浮窗或额外玻璃材质');
  assert.equal(/sessionId|JSON\.|Referenced sessions|\.body\b|sessionRecallLabels|https?:\/\/|openLink|router\.|fetch\(/.test(code), false,
    '不得展示正文、内部标识或外部链接');
  assert.equal(/\bany\b|\bunknown\b|\bas\s+[A-Za-z{\[]/.test(code), false, '必须遵守 ArkTS 严格子集');
  // 组件额外展示文本只允许来自 label 或资源字符串，不得拼接内部字段。
  assert.equal(/Text\([^)]*sessionId/.test(code), false);

  verifyPure(compile(source));
}

function verifyIntegration() {
  const trajectory = read('appstate/src/main/ets/model/Trajectory.ets');
  const index = read('appstate/src/main/ets/Index.ets');
  const models = read('phone/src/main/ets/mobile/MobileModels.ets');
  const shell = read('phone/src/main/ets/mobile/MobileShell.ets');
  const helpers = read('phone/src/main/ets/mobile/MobileHelpers.ets');
  assert.match(trajectory, /export interface SessionRecallStat \{\s*label: string;\s*retained: number;\s*omitted: number;\s*truncated: boolean;\s*\}/);
  assert.match(trajectory, /sessionRecallStats\?: SessionRecallStat\[\];/);
  assert.match(index, /export type \{ SessionRecallStat \} from '\.\/model\/Trajectory';/);
  assert.match(models, /sessionRecallStats\?: SessionRecallStat\[\];/);
  assert.match(helpers, /export function projectSessionRecallStats\(human: TrajectoryItem, next: TrajectoryItem \| undefined\): SessionRecallStat\[\] \| undefined/);
  assert.match(shell, /const sessionStats: SessionRecallStat\[\] \| undefined = projectSessionRecallStats\(item, following\);/);
  assert.match(shell, /entry\.sessionRecallStats = sessionStats;/);

  const ctxBody = read(UPSTREAM + '/dsh-client-ui-chat/src/client/chat/ContextBody.tsx');
  assert.ok(ctxBody.includes('export function RecallBody('));
  assert.ok(ctxBody.includes("const retained = reference['retainedMessages']"));
  assert.ok(ctxBody.includes("const omitted = reference['omittedMessages']"));
  assert.ok(ctxBody.includes("const truncated = reference['truncated']"));
  assert.ok(ctxBody.includes("t('message.context.recall.counts'"));
  assert.ok(ctxBody.includes("t('message.context.recall.truncated'"));
  const locale = read(UPSTREAM + '/dsh-client-ui-chat/src/client/locale.ts');
  assert.ok(locale.includes("'message.context.recall.counts': '保留 {retained} 条 · 省略 {omitted} 条'"));
  assert.ok(locale.includes("'message.context.recall.truncated': '已截断'"));
}

verify();
verifyIntegration();

if (process.argv.includes('--self-test')) {
  const base = read(TARGET);
  const baseRes = read(RESOURCE);
  const MUTANTS = [
    ['默认未收起', '@State private expanded: boolean = false;', '@State private expanded: boolean = true;'],
    ['折叠态省略提醒丢失', 'if (this.totals().omitted > 0) {', 'if (false) {'],
    ['折叠态截断提示丢失', 'if (this.totals().truncated) {', 'if (false) {'],
    ['展开态截断提示丢失', 'if (stat.truncated) {', 'if (stat.truncated && false) {'],
    ['会话标签缺失', 'Text(stat.label)', 'Text(\'\')'],
    ['条数展示缺失', 'Text(this.countsText(stat))', 'Text(\'\')'],
    ['头部无障碍缺失', '.accessibilityText(this.headerAria(this.totals()))', ''],
    ['行无障碍缺失', '.accessibilityText(this.rowAria(stat))', ''],
    ['加入玻璃材质', '.borderRadius(12)\n    .backgroundColor', '.borderRadius(12)\n    .systemMaterial(null)\n    .backgroundColor'],
    ['泄露内部标识', 'private rowAria(stat: SessionRecallStat): Resource {', 'private rowAria(stat: SessionRecallStat): Resource {\n    const leak: string = stat.label + "sessionId";'],
    ['展开交互丢失', 'this.expanded = !this.expanded;', 'this.expanded = false;'],
    ['标签未单行', '.maxLines(1)\n        .textOverflow({ overflow: TextOverflow.Ellipsis })\n        .layoutWeight(1)', '.layoutWeight(1)'],
    ['负计数未过滤', 'raw.retained < 0 ||', 'false ||'],
    ['截断总计丢失', 'if (stat.truncated) {\n      truncated = true;', 'if (false) {\n      truncated = true;'],
    ['行数上限失效', 'i < stats.length && i < MAX_RECALL_ROWS && out.length < MAX_RECALL_ROWS', 'i < stats.length'],
    ['标签总长预算失效', 'total + raw.label.length > MAX_RECALL_LABEL_TOTAL', 'false'],
    ['计数千分位漂移', "value.toString().replace(/\\B(?=(\\d{3})+(?!\\d))/g, ',')", 'value.toString()'],
    ['行键丢失截断区分', '${stat.truncated ? 1 : 0}', '0']
  ];
  for (const [name, from, to] of MUTANTS) {
    assert.ok(base.includes(from), '自测变异锚点缺失：' + name);
    const mutated = base.replace(from, to);
    assert.notEqual(mutated, base, '自测变异未生效：' + name);
    assert.throws(() => verify(mutated), '自测变异应被检查发现：' + name);
  }
  const RES_MUTANTS = [
    ['截断文案漂移', ['"value": "已截断"', '"value": "已截断！"']],
    ['条数文案漂移', ['保留 %s 条 · 省略 %s 条', '省略 %s 条、保留 %s 条']],
    ['缺失会话行无障碍', ['"name": "mobile_recall_details_row_aria"', '"name": "mobile_recall_details_row_unused"']]
  ];
  for (const [name, [from, to]] of RES_MUTANTS) {
    assert.ok(baseRes.includes(from), '资源变异锚点缺失：' + name);
    const mutated = baseRes.replace(from, to);
    assert.notEqual(mutated, baseRes, '资源变异未生效：' + name);
    assert.throws(() => verify(base, mutated), '资源变异应被检查发现：' + name);
  }
  console.log(`self-test: ${MUTANTS.length + RES_MUTANTS.length} 个变异均已检出`);
}

console.log(`PASS 手机跨会话召回统计：折叠单行省略提醒、逐会话条数与截断、明暗/无障碍/严格子集、资源与 .52 RecallBody 对齐${process.argv.includes('--self-test') ? '（含自测变异）' : ''}`);