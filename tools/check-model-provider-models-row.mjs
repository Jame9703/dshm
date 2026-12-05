/**
 * 模型页全局模型行门禁。
 *
 * 为什么存在：该行在真机上必须同时支持鼠标点击与键盘 Tab/Enter/Space；
 * 2026-12-05 的 Row Native 组件夹具证明「Row + onClick」在 164812 真机中
 * Enter/Space/click 各产生一次 onSelectModel。原先的 Button 自定义内容方案
 * 不进入 Tab；因此本门禁按实际通过的 Row 语义断言，而不是要求 Button。
 *
 * 覆盖：
 *   · 行是 Row，不是 Button；
 *   · 不显式设置 focusable、tabIndex、onKeyEvent；它们不是事件入口，
 *     focusable/tabIndex 不产生 click；只有 onClick 与 onKeyEvent 并存时才有
 *     双触发风险；onClick 是唯一激活入口；
 *   · 行声明 accessibilityRole(BUTTON)，保住原 Button 的读屏按钮角色；
 *   · 行声明 focusOnTouch(true)，让点击后的键盘焦点跟随被点击行；
 *   · 行内只有一个 onClick、只有一个 onSelectModel 调用，且参数仍是
 *     (provider, modelId, effortFor(model))；
 *   · accessibilityText、accessibilitySelected 都在；
 *   · 标题/数量/当前/推理档数全部走资源键，块内没有中文字符串字面量；
 *   · base 与 en_US 资源键齐全、占位符一致、英文不含中文（不伪造翻译）；
 *   · 视觉/溢出/选中态仍在：padding、圆角、背景、maxLines(3)、ellipsis。
 *
 * `--self-test` 会在内存中注入退化：Button 化、第二次 onClick、显式 focusable、
 * 显式 tabIndex、显式 onKeyEvent、删 accessibilityRole、删 focusOnTouch、标题写死中文、
 * 删 accessibilitySelected；每一针都必须让门禁失败，证明断言不空转。
 *
 * 退出码：0 通过；1 断言失败；2 源/资源缺失或无法解析。
 * 用法：node tools/check-model-provider-models-row.mjs [--self-test]
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const VIEW = join(ROOT, 'entry/src/main/ets/view/SettingsModels.ets');
const BASE = join(ROOT, 'entry/src/main/resources/base/element/desktop_model_provider_models.json');
const EN = join(ROOT, 'entry/src/main/resources/en_US/element/desktop_model_provider_models.json');
const KEYS = [
  'desktop_model_provider_models_title',
  'desktop_model_provider_models_count',
  'desktop_model_provider_models_current',
  'desktop_model_provider_models_efforts',
  'desktop_model_provider_models_row'
];

let failures = 0;
let quiet = false;
function check(name, ok, detail = '') {
  if (ok) {
    if (!quiet) { console.log(`  ok   ${name}`); }
    return;
  }
  failures += 1;
  if (!quiet) { console.error(`  FAIL ${name}${detail.length > 0 ? ` — ${detail}` : ''}`); }
}

function extractBlock(source) {
  const start = source.indexOf("Text($r('app.string.desktop_model_provider_models_title')");
  const end = source.indexOf('}, (g: ModelProviderGroup) => g.provider)', start);
  if (start < 0 || end < 0 || end <= start) {
    throw new Error('cannot locate the providerGroups model block');
  }
  return source.slice(start, end);
}

function stripComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}

function extractModelRow(code) {
  const start = code.indexOf('ForEach(g.models, (m: ModelOption) => {');
  const end = code.indexOf('}, (m: ModelOption) =>', start);
  if (start < 0 || end < 0 || end <= start) {
    throw new Error('cannot locate the model row block');
  }
  return code.slice(start, end);
}

function assertBlock(block, label) {
  const code = stripComments(block);
  const row = extractModelRow(code);
  check(`${label}: 行组件是 Row`, row.includes('Row() {'));
  check(`${label}: 行组件不是 Button`, !row.includes('Button('));
  check(`${label}: 没有并行的触摸/手势入口`, !row.includes('.onTouch(') && !row.includes('.gesture('));
  check(`${label}: 只有 1 个 onClick`, (row.match(/\.onClick\(/g) ?? []).length === 1,
    `found ${(row.match(/\.onClick\(/g) ?? []).length}`);
  check(`${label}: 只有 1 个 onSelectModel 调用`, (row.match(/\bonSelectModel\(/g) ?? []).length === 1);
  check(`${label}: 调用参数保持 provider/model/effort`, row.includes(
    'this.onSelectModel(m.provider, m.modelId, this.effortFor(m));'
  ));
  check(`${label}: 没有显式 focusable`, !row.includes('.focusable('));
  check(`${label}: 没有显式 tabIndex`, !row.includes('.tabIndex('));
  check(`${label}: 没有第二条键盘处理`, !row.includes('.onKeyEvent('));
  check(`${label}: 有按钮无障碍角色`, row.includes(
    '.accessibilityRole(AccessibilityRoleType.BUTTON)'
  ));
  check(`${label}: 点击后焦点跟随`, row.includes('.focusOnTouch(true)'));
  check(`${label}: 有 accessibilitySelected`, row.includes('.accessibilitySelected('));
  check(`${label}: 有模型/提供方无障碍标签`, row.includes(
    "$r('app.string.desktop_model_provider_models_row',"
  ));
  check(`${label}: 标题走资源`, code.includes(
    "Text($r('app.string.desktop_model_provider_models_title'))"
  ));
  check(`${label}: 数量走资源`, code.includes(
    "$r('app.string.desktop_model_provider_models_count', g.models.length)"
  ));
  check(`${label}: “当前”走资源`, code.includes(
    "Text($r('app.string.desktop_model_provider_models_current'))"
  ));
  check(`${label}: 推理档数走资源`, code.includes(
    "$r('app.string.desktop_model_provider_models_efforts', m.efforts.length)"
  ));
  check(`${label}: 保留圆角/内边距/背景`, row.includes('.padding(Sp.M)') &&
    row.includes('.borderRadius(Radius.M)') &&
    row.includes(".backgroundColor($r('sys.color.background_secondary'))"));
  check(`${label}: 保留三行截断`, row.includes('.maxLines(3)') &&
    row.includes(".textOverflow({ overflow: TextOverflow.Ellipsis })"));

  const literals = code.match(/(['"`])(?:(?!\1)[\s\S])*?\1/g) ?? [];
  const chinese = literals.filter((literal) => /\p{Script=Han}/u.test(literal));
  check(`${label}: 块内没有中文硬编码字面量`, chinese.length === 0, chinese.join(', '));
}

function parseStrings(path) {
  const document = JSON.parse(readFileSync(path, 'utf8'));
  if (!Array.isArray(document.string)) { throw new Error(`${path}: missing string[]`); }
  const values = new Map();
  for (const entry of document.string) {
    if (typeof entry.name === 'string' && typeof entry.value === 'string') {
      values.set(entry.name, entry.value);
    }
  }
  return values;
}

function placeholders(value) {
  return Array.from(value.matchAll(/%(\d+\$)?[sd]/g), (match) => match[0]).sort().join('|');
}

function assertResources(base, english) {
  for (const key of KEYS) {
    check(`base 有 ${key}`, base.has(key));
    check(`en_US 有 ${key}`, english.has(key));
    if (base.has(key) && english.has(key)) {
      check(`${key}: base/en 占位符一致`,
        placeholders(base.get(key)) === placeholders(english.get(key)),
        `${placeholders(base.get(key))} vs ${placeholders(english.get(key))}`);
      check(`${key}: en_US 不含中文`, !/\p{Script=Han}/u.test(english.get(key)),
        english.get(key));
    }
  }
  check('base 标题仍是中文原文',
    base.get('desktop_model_provider_models_title') === '各提供方的模型（点选设为新会话默认）');
}

function sourceArgCount(block, key) {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const call = new RegExp(`\\$r\\('app\\.string\\.${escaped}'([^)]*)\\)`).exec(block);
  if (call === null) { return -1; }
  const rest = call[1].replace(/^\s*,\s*/, '').trim();
  return rest.length === 0 ? 0 : rest.split(',').length;
}

function assertSourceArity(block) {
  const expected = new Map([
    ['desktop_model_provider_models_title', 0],
    ['desktop_model_provider_models_count', 1],
    ['desktop_model_provider_models_current', 0],
    ['desktop_model_provider_models_efforts', 1],
    ['desktop_model_provider_models_row', 2]
  ]);
  for (const [key, count] of expected) {
    check(`${key}: 源码实参数与资源一致`, sourceArgCount(block, key) === count,
      `expected ${count}, got ${sourceArgCount(block, key)}`);
  }
}

function selfTest(block) {
  console.log('# self-test：每个退化都必须被拦下');
  const mutations = [
    ['Button 化', block.replace('Row() {',
      'Button({ type: ButtonType.Normal, buttonStyle: ButtonStyleMode.TEXTUAL }) {')],
    ['第二次 onClick', block.replace('.onClick((): void => {',
      ".onClick((): void => { this.onSelectModel('', '', ''); })\n                  .onClick((): void => {")],
    ['显式 focusable', block.replace('.onClick((): void => {',
      ".focusable(true)\n                  .onClick((): void => {")],
    ['显式 tabIndex', block.replace('.onClick((): void => {',
      ".tabIndex(0)\n                  .onClick((): void => {")],
    ['显式 onKeyEvent', block.replace('.onClick((): void => {',
      ".onKeyEvent((): boolean => true)\n                  .onClick((): void => {")],
    ['删 accessibilityRole', block.replace(/\.accessibilityRole\(AccessibilityRoleType\.BUTTON\)\s*\n/, '')],
    ['删 focusOnTouch', block.replace(/\.focusOnTouch\(true\)\s*\n/, '')],
    ['标题写死中文', block.replace("Text($r('app.string.desktop_model_provider_models_title'))",
      "Text('各提供方的模型')")],
    ['删 accessibilitySelected', block.replace(/\.accessibilitySelected\([\s\S]*?\)\n/, '')]
  ];
  const before = failures;
  for (const [label, mutated] of mutations) {
    const start = failures;
    let detected = false;
    quiet = true;
    try {
      assertBlock(mutated, `突变-${label}`);
      detected = failures > start;
    } catch (error) {
      detected = true;
      console.error(`  突变-${label} 抛出定位错误：${String(error && error.message ? error.message : error)}`);
    }
    quiet = false;
    failures = before;
    if (detected) {
      console.log(`  ok   突变-${label}: 已被拦下`);
    } else {
      failures += 1;
      console.error(`  FAIL 突变-${label}: 没有被拦下`);
    }
  }
}

function main() {
  let source;
  let base;
  let english;
  try {
    source = readFileSync(VIEW, 'utf8');
    base = parseStrings(BASE);
    english = parseStrings(EN);
  } catch (error) {
    console.error(`FAIL: cannot read source/resource — ${String(error && error.message ? error.message : error)}`);
    process.exit(2);
  }

  const block = extractBlock(source);
  console.log('# 生产行语义/键盘/视觉');
  assertBlock(block, '生产');
  assertSourceArity(block);
  console.log('# 资源');
  assertResources(base, english);

  if (process.argv.includes('--self-test')) { selfTest(block); }

  console.log(failures === 0 ? '\n✅ model provider models row arms pass' : `\n❌ ${failures} arm(s) failed`);
  process.exit(failures === 0 ? 0 : 1);
}

main();
