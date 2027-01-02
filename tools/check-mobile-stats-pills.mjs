#!/usr/bin/env node
/**
 * 手机输入区实时性能读数（M07）门禁：速度/缓存命中格式同 Web StatsPills 口径，
 * 精简与详细两种读数、窄屏让位，以及主壳接线与资源。
 * 用法：node tools/check-mobile-stats-pills.mjs [--self-test]
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = rel => readFileSync(new URL('../' + rel, import.meta.url), 'utf8');
const modelPath = 'phone/src/main/ets/mobile/MobileStatsPills.ets';
const shellPath = 'phone/src/main/ets/mobile/MobileShell.ets';
const resourcePath = 'phone/src/main/resources/base/element/mobile_stats_pills.json';

function load(source) {
  const stripped = stripTypeScriptTypes(source.replace(/^export /gm, ''));
  return runInNewContext(stripped + `
    ;({ formatStatsSpeed, statsSpeedText, cacheHitPercentText, statsCacheHitLabel, statsBilledInput,
        composerStatsText, statsPillWide });`, {});
}

function testPure(api) {
  const { formatStatsSpeed, statsSpeedText, cacheHitPercentText, statsCacheHitLabel, statsBilledInput,
    composerStatsText, statsPillWide } = api;

  // 速度：≥10 取整，否则一位小数；无计时/无 token 返回空串。
  assert.equal(formatStatsSpeed(42.4), '42');
  assert.equal(formatStatsSpeed(9.96), '10');
  assert.equal(formatStatsSpeed(0), '');
  assert.equal(formatStatsSpeed(Number.POSITIVE_INFINITY), '');
  assert.equal(statsSpeedText(1200, 30000), '40 tok/s');
  assert.equal(statsSpeedText(1200, 0), '');
  assert.equal(statsSpeedText(0, 1000), '');

  // 缓存命中：部分命中不四舍五入到 100，无输入不显示。
  assert.equal(cacheHitPercentText(0, 0), '');
  assert.equal(cacheHitPercentText(50, 100), '50');
  assert.equal(cacheHitPercentText(100, 100), '100');
  assert.equal(cacheHitPercentText(1, 3), '33');
  assert.equal(cacheHitPercentText(2, 3), '67');
  assert.equal(cacheHitPercentText(999, 1000), '99.9');
  assert.equal(cacheHitPercentText(9999, 10000), '99.99');
  assert.equal(cacheHitPercentText(101, 100), '', '非法输入不显示');
  assert.equal(statsCacheHitLabel(62, 100), '命中 62%');
  assert.equal(statsCacheHitLabel(0, 0), '');

  assert.equal(statsBilledInput(10, 20, 5), 35);
  assert.equal(statsBilledInput(Number.NaN, -3, 5), 5);

  // 精简：仅速度与命中；详细：宽屏带轮次步数，窄屏让位回落为精简。
  assert.equal(composerStatsText(true, true, '42 tok/s', '命中 62%', 3, 5), '42 tok/s · 命中 62%');
  assert.equal(composerStatsText(false, true, '42 tok/s', '命中 62%', 3, 5), '3 轮 5 步 · 42 tok/s · 命中 62%');
  assert.equal(composerStatsText(false, false, '42 tok/s', '命中 62%', 3, 5), '42 tok/s · 命中 62%');
  assert.equal(composerStatsText(false, true, '', '命中 62%', 0, 0), '命中 62%');
  assert.equal(composerStatsText(true, true, '', '', 3, 5), '', '没有读数时不显示入口');
  assert.equal(statsPillWide(430), true);
  assert.equal(statsPillWide(429), false);
}

function testWiring(shellOverride) {
  const shell = shellOverride ?? read(shellPath);
  for (const text of [
    "from './MobileStatsPills'",
    'if (this.composerStatsVisible()) { this.ConversationStatsPill() }',
    'private composerStatsText(): string',
    'private composerStatsVisible(): boolean',
    'this.shellWidth >= 360',
    'ConversationStatsPill()',
    ".id('mobile-composer-stats')",
    "@Builder\n  ConversationStatsPill()",
    "await this.hub.writeSetting('ui-chat.performanceUsage', next)",
    "this.setPerformanceUsage('compact')",
    "this.setPerformanceUsage('detailed')",
    'this.composerStatsVisible() ? (statsPillWide(this.shellWidth) ? 176 : 120) : 0',
  ]) assert.ok(shell.includes(text), 'MobileShell 缺少 ' + text);
  assert.ok(shell.indexOf('if (this.composerStatsVisible()) { this.ConversationStatsPill() }') <
    shell.indexOf('if (this.contextMeterVisible()) { this.ConversationContextMeter() }'), '读数位于上下文圆环之前');
  assert.match(shell, /composerStatsText\(!this\.chatCompactUsage, statsPillWide\(this\.shellWidth\),/,
    '读数遵循宿主 ui-chat.performanceUsage 偏好');

  const resource = JSON.parse(read(resourcePath));
  for (const name of ['mobile_stats_pill_desc', 'mobile_stats_mode_title', 'mobile_stats_mode_compact',
    'mobile_stats_mode_compact_desc', 'mobile_stats_mode_detailed', 'mobile_stats_mode_detailed_desc']) {
    assert.ok(resource.string.some(s => s.name === name && s.value.length > 0), '缺少资源 ' + name);
    assert.ok(shell.includes("$r('app.string." + name + "')"), '界面未使用资源 ' + name);
  }
}

const source = read(modelPath);
testPure(load(source));
testWiring();
console.log('PASS 输入区实时性能读数：速度/缓存命中口径、精简与详细偏好、窄屏让位与设置切换接线通过');

if (process.argv.includes('--self-test')) {
  for (const [mutated, label] of [
    [source.replace(/if \(roundedUnits < 100\) \{ return String\(roundedUnits\); \}/, "return String(roundedUnits);"),
      '部分命中被四舍五入成 100'],
    [source.replace("if (!compact && wide && Number.isFinite(turns)", "if (Number.isFinite(turns)"),
      '窄屏未让位'],
    [source.replace("if (speed.length > 0) { parts.push(speed); }", "parts.push('0 tok/s');"),
      '无速度时塞占位读数'],
    [source.replace('return Number.isFinite(shellWidth) && shellWidth >= 430;', 'return true;'),
      '窄屏判定失效'],
  ]) {
    assert.notEqual(mutated, source, '变异未生效：' + label);
    let failed = false;
    try { testPure(load(mutated)); } catch (_e) { failed = true; }
    assert.ok(failed, '模型变异应判红：' + label);
  }
  const shell = read(shellPath);
  for (const [mutated, label] of [
    [shell.replace('if (this.composerStatsVisible()) { this.ConversationStatsPill() }', ''),
      '读数入口未接入输入区'],
    [shell.replace("await this.hub.writeSetting('ui-chat.performanceUsage', next)", 'await this.hub.writeSetting(next, next)'),
      '偏好未写宿主设置'],
  ]) {
    assert.notEqual(mutated, shell, '界面变异未生效：' + label);
    assert.throws(() => testWiring(mutated), '界面变异应判红：' + label);
  }
  console.log('✅ 自测通过：缓存命中精度、窄屏让位与接线变异体全部判红');
}
