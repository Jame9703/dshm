#!/usr/bin/env node
/**
 * 门禁：两处"续读/限额"接线必须同时成立（本轮落地，防回退）。
 *
 * ① 自动化任务的「新会话准入间隔」提示
 *    WebUI 在 `target === 'new'` 时显示宿主配置的间隔（TaskDetail.tsx:394 + NewSessionLimit.tsx）。
 *    原生补这一行的三个落点必须同时在：读 `schedule/deliveryLimits`、三态渲染、6 条中英文案。
 *    任一处被删掉，用户在原生里就看不到限流原因，而且**不会报错**——只能靠门禁发现。
 *
 * ② 文件文本预览的"滚到底续读"
 *    WebUI 滚到底自动加载下一页（TextPreview.tsx:384-385）。原生此前只有「下一页」按钮。
 *    这里钉两件事：视图侧 `onReachEnd` 回调存在并挂在列表上；面板侧有"到底"保护
 *    （否则末尾正好整页时，续读会取回空页并把正文清空）。
 *
 * 退出码：0 通过；1 有缺失；3 环境受阻。
 *
 * 用法：
 *   node tools/check-desktop-continuation.mjs
 *   node tools/check-desktop-continuation.mjs --self-test
 */
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const PANE = 'entry/src/main/ets/desktop/DesktopSchedulePane.ets';
const CODE = 'entry/src/main/ets/desktop/DesktopFileCodePreview.ets';
const FILES = 'entry/src/main/ets/desktop/DesktopFilesPane.ets';
const STRINGS = 'entry/src/main/resources/base/element/string.json';
const STRINGS_EN = 'entry/src/main/resources/en_US/element/string.json';

const LIMIT_KEYS = [
  'desktop_schedule_limit_minutes',
  'desktop_schedule_limit_hours',
  'desktop_schedule_limit_seconds',
  'desktop_schedule_limit_loading',
  'desktop_schedule_limit_error',
  'desktop_schedule_limit_retry',
];

/** 纯判据：入参是各文件的文本，返回缺失项。自检靠变异这些文本。 */
export function analyze(input) {
  const problems = [];

  // ① 准入间隔
  if (!input.pane.includes('schedule/deliveryLimits')) {
    problems.push(`${PANE}: 没有读 schedule/deliveryLimits`);
  }
  if (!input.pane.includes('private loadDeliveryLimits(')) {
    problems.push(`${PANE}: 缺 loadDeliveryLimits()`);
  }
  if (!input.pane.includes("this.targetKind === 'new'")) {
    problems.push(`${PANE}: 准入间隔没有限定在「每次运行都新建会话」`);
  }
  for (const state of ['desktopScheduleLimitLoading', 'desktopScheduleLimitError', 'desktopScheduleLimitRetry']) {
    if (!input.pane.includes(state)) { problems.push(`${PANE}: 缺三态之一 ${state}`); }
  }
  for (const key of LIMIT_KEYS) {
    if (!input.base.includes(`"${key}"`)) { problems.push(`${STRINGS}: 缺资源键 ${key}`); }
    if (!input.en.includes(`"${key}"`)) { problems.push(`${STRINGS_EN}: 缺资源键 ${key}`); }
  }

  // ② 预览续读
  if (!input.code.includes('onReachEnd')) {
    problems.push(`${CODE}: 缺 onReachEnd 回调`);
  }
  if (!/\.onReachEnd\(\(\): void => \{ this\.onReachEnd\(\); \}\)/.test(input.code)) {
    problems.push(`${CODE}: onReachEnd 没有挂到列表上`);
  }
  if (!input.files.includes('private loadMorePreview(')) {
    problems.push(`${FILES}: 缺 loadMorePreview()`);
  }
  // 用词边界：`previewEndedRemoved` 这类改名也要能判红，不能被子串匹配放过。
  if (!/\bpreviewEnded\b/.test(input.files)) {
    problems.push(`${FILES}: 缺"已经到底"保护（末尾整页时会被空页覆盖）`);
  }
  if (!input.files.includes("onReachEnd: (): void => { this.loadMorePreview(); }")) {
    problems.push(`${FILES}: 面板没有把 onReachEnd 接到续读`);
  }
  // 累计追加：正文累加、首行不变、视图侧增量插入缺一不可，否则会退化成"整页替换/回顶"。
  if (!/\bpreviewText\b/.test(input.files)) { problems.push(`${FILES}: 缺正文累加（previewText）`); }
  if (!/\bpreviewFirst\b/.test(input.files)) { problems.push(`${FILES}: 缺首行保持（previewFirst）`); }
  if (!input.code.includes('append(rows')) { problems.push(`${CODE}: 缺增量追加（append）`); }
  if (!/\blastSource\b/.test(input.code)) { problems.push(`${CODE}: 缺续读识别（lastSource）`); }

  return problems;
}

function collect() {
  const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
  return {
    pane: read(PANE),
    code: read(CODE),
    files: read(FILES),
    base: read(STRINGS),
    en: read(STRINGS_EN),
  };
}

function selfTest(base) {
  const cases = [
    ['删掉准入间隔的端点读取', (s) => { s.pane = s.pane.split('schedule/deliveryLimits').join('schedule/catalog'); }, 'schedule/deliveryLimits'],
    ['删掉失败态的重试按钮', (s) => { s.pane = s.pane.replace(/desktopScheduleLimitRetry/g, ''); }, 'desktopScheduleLimitRetry'],
    ['删掉英文资源键', (s) => { s.en = s.en.replace(/"desktop_schedule_limit_hours"/, '"desktop_schedule_limit_hours_renamed"'); }, 'desktop_schedule_limit_hours'],
    ['预览列表不挂 onReachEnd', (s) => { s.code = s.code.replace('.onReachEnd((): void => { this.onReachEnd(); })', ''); }, 'onReachEnd'],
    ['去掉"已经到底"保护', (s) => { s.files = s.files.replace(/previewEnded/g, 'previewEndedRemoved'); }, '已经到底'],
    ['正文不再累加（回到整页替换）', (s) => { s.files = s.files.replace(/previewText/g, 'previewTextGone'); }, 'previewText'],
    ['视图侧改成全量重载（不再增量追加）', (s) => { s.code = s.code.replace(/append\(rows/g, 'reset(rows'); }, '增量追加'],
  ];
  let passed = 0;
  for (const [label, mutate, expect] of cases) {
    const copy = { ...base };
    mutate(copy);
    const problems = analyze(copy);
    if (!problems.some((problem) => problem.includes(expect))) {
      console.error(`自检失败：${label} 没有判红（期望命中「${expect}」）`);
      return 1;
    }
    passed += 1;
  }
  if (analyze(base).length > 0) {
    console.error('自检失败：未变异基线就没过：' + analyze(base).join('；'));
    return 1;
  }
  console.log(`✅ 自检通过：${passed}/${cases.length} 个变异体全部判红，未变异基线通过。`);
  return 0;
}

const argv = process.argv.slice(2);
for (const rel of [PANE, CODE, FILES, STRINGS, STRINGS_EN]) {
  if (!existsSync(join(ROOT, rel))) {
    console.error(`环境受阻：找不到 ${rel}`);
    process.exit(3);
  }
}
const input = collect();
if (argv.includes('--self-test')) { process.exit(selfTest(input)); }
const problems = analyze(input);
if (problems.length === 0) {
  console.log('✅ 通过：新会话准入间隔（三态 + 中英文案）与文件预览续读（含到底保护）接线完整。');
  process.exit(0);
}
console.error('❌ 接线缺失：');
for (const problem of problems) { console.error('  · ' + problem); }
process.exit(1);
