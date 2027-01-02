/**
 * 输入区实时性能读数（M07）的纯逻辑：生成速度、缓存命中率与精简/详细两种读数。
 * 与 Web StatsPills 同口径：速度 = 会话 decodeTokens / decodeMs；缓存命中不把部分命中四舍五入成 100%。
 * 不引入 UI、存储或宿主依赖，供门禁直接回放。
 */

/** 与 Web formatTokensPerSecond 一致：≥10 取整，否则保留一位小数。 */
export function formatStatsSpeed(tps: number): string {
  if (!Number.isFinite(tps) || tps <= 0) { return ''; }
  return tps >= 10 ? String(Math.round(tps)) : String(Math.round(tps * 10) / 10);
}

/** 会话级生成速度文本；缺计时或缺 token 时返回空串（不展示占位符）。 */
export function statsSpeedText(decodeTokens: number, decodeMs: number): string {
  if (!Number.isFinite(decodeTokens) || !Number.isFinite(decodeMs) || decodeMs <= 0 || decodeTokens <= 0) {
    return '';
  }
  const speed: string = formatStatsSpeed(decodeTokens * 1000 / decodeMs);
  return speed.length > 0 ? speed + ' tok/s' : '';
}

/** 正数平局向上取整的百分比单位，与 Web roundedPercentUnits 逐位一致。 */
function roundedPercentUnits(cacheReadTokens: number, denominator: number, decimalPlaces: number): number {
  const unitsPerPercent: number = decimalPlaces === 0 ? 1 : 10;
  const scale: number = unitsPerPercent * 100;
  const doubledScale: number = scale * 2;
  const denominatorQuotient: number = Math.floor(denominator / doubledScale);
  const denominatorRemainder: number = denominator % doubledScale;
  let lower: number = 0;
  let upper: number = scale;
  while (lower < upper) {
    const candidate: number = Math.floor((lower + upper + 1) / 2);
    const factor: number = candidate * 2 - 1;
    const threshold: number = factor * denominatorQuotient +
      Math.ceil(factor * denominatorRemainder / doubledScale);
    if (cacheReadTokens >= threshold) { lower = candidate; } else { upper = candidate - 1; }
  }
  return lower;
}

/** 缓存命中百分比文本；无计费输入时返回空串；部分命中不会被四舍五入为 100。 */
export function cacheHitPercentText(cacheReadTokens: number, promptTokens: number): string {
  if (!Number.isFinite(cacheReadTokens) || !Number.isFinite(promptTokens) || promptTokens <= 0 ||
    cacheReadTokens < 0 || cacheReadTokens > promptTokens) {
    return '';
  }
  const missedInputTokens: number = promptTokens - cacheReadTokens;
  if (missedInputTokens === 0) { return '100'; }
  const roundedUnits: number = roundedPercentUnits(cacheReadTokens, promptTokens, 0);
  if (roundedUnits < 100) { return String(roundedUnits); }
  let distinguishingPlaces: number = 1;
  let scaledDoubleGap: number = missedInputTokens * 200;
  const denominatorTens: number = Math.floor(promptTokens / 10);
  while (scaledDoubleGap <= denominatorTens && distinguishingPlaces < 18) {
    scaledDoubleGap *= 10;
    distinguishingPlaces += 1;
  }
  const denominatorOnes: number = promptTokens % 10;
  let roundedLoss: number = 5;
  for (let loss: number = 1; loss < 5; loss += 1) {
    const factor: number = loss * 2 + 1;
    const threshold: number = factor * denominatorTens + Math.floor(factor * denominatorOnes / 10);
    if (scaledDoubleGap <= threshold) {
      roundedLoss = loss;
      break;
    }
  }
  let nines: string = '';
  for (let i: number = 0; i < distinguishingPlaces - 1; i += 1) { nines += '9'; }
  return '99.' + nines + String(10 - roundedLoss);
}

/** 缓存命中读数，如「命中 62%」；无输入时返回空串。 */
export function statsCacheHitLabel(cacheReadTokens: number, promptTokens: number): string {
  const percent: string = cacheHitPercentText(cacheReadTokens, promptTokens);
  return percent.length > 0 ? '命中 ' + percent + '%' : '';
}

/** 计费输入 token = 未缓存输入 + 缓存读取 + 缓存写入。 */
export function statsBilledInput(uncachedInput: number, cacheRead: number, cacheWrite: number): number {
  const a: number = Number.isFinite(uncachedInput) && uncachedInput > 0 ? uncachedInput : 0;
  const b: number = Number.isFinite(cacheRead) && cacheRead > 0 ? cacheRead : 0;
  const c: number = Number.isFinite(cacheWrite) && cacheWrite > 0 ? cacheWrite : 0;
  return a + b + c;
}

/**
 * 输入区读数文本。
 * - 精简（compact）：只保留生成速度与缓存命中（如「42 tok/s · 命中 62%」）。
 * - 详细（detailed）：宽度允许时前置「N 轮 N 步」，再拼速度与缓存命中。
 * 没有可展示的读数时返回空串，输入区不显示快捷入口。
 */
export function composerStatsText(compact: boolean, wide: boolean, speed: string,
  cacheLabel: string, turns: number, steps: number): string {
  const parts: string[] = [];
  if (!compact && wide && Number.isFinite(turns) && Number.isFinite(steps) && turns > 0 && steps > 0) {
    parts.push(Math.floor(turns).toString() + ' 轮 ' + Math.floor(steps).toString() + ' 步');
  }
  if (speed.length > 0) { parts.push(speed); }
  if (cacheLabel.length > 0) { parts.push(cacheLabel); }
  return parts.join(' · ');
}

/** 窄屏让位：低于该宽度只保留精简读数，不挤占模型与发送按钮。 */
export function statsPillWide(shellWidth: number): boolean {
  return Number.isFinite(shellWidth) && shellWidth >= 430;
}
