#!/usr/bin/env node
/**
 * 手机端流式正文渐进节奏的独立纯函数参考实现（无 ArkUI、无定时器副作用）。
 * 与 phone/src/main/ets/mobile/MobileLiveAssistant.ets 的节奏策略保持一致：
 *  - 首块、恢复历史、长回填、非前缀替换立即对齐；
 *  - 仅较大的前缀增量进入有界逐帧链，首步立即显示，最多 4 帧（约 48ms）追平；
 *  - emoji 代理对、ZWJ 簇、肤色/变体选择符/旗帜等字素边界不可拆分。
 */

export const STREAM_PACE_FRAME_MS = 16;
export const STREAM_PACE_MAX_FRAMES = 4;
export const STREAM_PACE_IMMEDIATE_CHARS = 8;
export const STREAM_PACE_LONG_BACKFILL = 192;

export function isHighSurrogate(code) {
  return code >= 0xD800 && code <= 0xDBFF;
}

export function isLowSurrogate(code) {
  return code >= 0xDC00 && code <= 0xDFFF;
}

export function isEmojiExtend(code) {
  if (code >= 0xFE00 && code <= 0xFE0F) return true;
  if (code >= 0x1F3FB && code <= 0x1F3FF) return true;
  if (code >= 0xE0020 && code <= 0xE007F) return true;
  if (code === 0x20E3) return true;
  return code >= 0x0300 && code <= 0x036F;
}

function isRegionalHigh(code) {
  return code === 0xD83C;
}

function isRegionalLow(code) {
  return code >= 0xDDE6 && code <= 0xDDFF;
}

/** 判断 UTF-16 偏移 cut 是否落在字素簇边界（不拆代理对、ZWJ、肤色、键帽、旗帜）。 */
export function isGraphemeBoundary(text, cut) {
  if (cut <= 0 || cut >= text.length) return true;
  const before = text.charCodeAt(cut - 1);
  const after = text.charCodeAt(cut);
  if (before === 13 && after === 10) return false;
  if (isHighSurrogate(before) && isLowSurrogate(after)) return false;
  let afterFull = after;
  if (isHighSurrogate(after) && cut + 1 < text.length) {
    const low = text.charCodeAt(cut + 1);
    if (isLowSurrogate(low)) afterFull = (after - 0xD800) * 0x400 + (low - 0xDC00) + 0x10000;
  }
  if (isEmojiExtend(afterFull) || after === 0x200D) return false;
  if (before === 0x200D) return false;
  if (isRegionalLow(before) && isRegionalHigh(after)) {
    let count = 0;
    let i = cut - 2;
    while (i >= 0 && isRegionalHigh(text.charCodeAt(i)) && isRegionalLow(text.charCodeAt(i + 1))) {
      count += 1;
      i -= 2;
    }
    if ((count & 1) === 1) return false;
  }
  return true;
}

/** 从 desired 向后吸附到最近安全字素边界，不越过文本末尾。 */
export function snapGraphemeBoundary(text, desired) {
  if (desired <= 0) return 0;
  if (desired >= text.length) return text.length;
  let cut = desired;
  while (cut < text.length && !isGraphemeBoundary(text, cut)) cut += 1;
  return cut;
}

/** 返回本次正文更新应采取的策略：none / immediate / pace。 */
export function classifyStreamUpdate(live, priorTarget, nextTarget, attemptChanged, options = {}) {
  const immediateChars = options.immediateChars ?? STREAM_PACE_IMMEDIATE_CHARS;
  const longBackfill = options.longBackfill ?? STREAM_PACE_LONG_BACKFILL;
  if (live === nextTarget) return 'none';
  const appended = priorTarget.length > 0 && nextTarget.length >= priorTarget.length
    && nextTarget.startsWith(priorTarget);
  const added = appended ? nextTarget.length - priorTarget.length : 0;
  if (attemptChanged || live.length === 0 || !nextTarget.startsWith(live) || !appended || added > longBackfill) {
    return 'immediate';
  }
  if (nextTarget.length - live.length <= immediateChars) return 'immediate';
  return 'pace';
}

/** 纯数学单帧计划：总帧预算内按剩余长度均摊，最后一帧收齐。 */
export function planPacingStep(currentLength, targetLength, framesLeft, options = {}) {
  const immediateChars = options.immediateChars ?? STREAM_PACE_IMMEDIATE_CHARS;
  const remaining = targetLength - currentLength;
  if (remaining <= 0) return { nextLength: targetLength, complete: true };
  let frames = framesLeft < 1 ? 1 : framesLeft;
  if (remaining <= immediateChars || frames <= 1) {
    return { nextLength: targetLength, complete: true, usedFrames: 1 };
  }
  let step = Math.ceil(remaining / frames);
  if (step < 1) step = 1;
  const nextLength = Math.min(targetLength, currentLength + step);
  return { nextLength, complete: nextLength >= targetLength, usedFrames: 1 };
}