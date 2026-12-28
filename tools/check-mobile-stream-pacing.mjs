#!/usr/bin/env node
/**
 * 手机端流式正文渐进节奏闸门：在假时钟下运行真实 MobileLiveAssistant 组件方法，
 * 校验首块立即、较大批次逐帧追上、长回填/非前缀/恢复历史即时对齐、单条有界逐帧链、
 * emoji 与未完成 markdown 不拆分，以及落盘/失败/换会话/取消/切后台立即收敛。
 *
 * 用法：
 *   node tools/check-mobile-stream-pacing.mjs              # 真实源码验收
 *   node tools/check-mobile-stream-pacing.mjs --self-test  # 真实用例 + 源码故障注入自检
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import {
  STREAM_PACE_FRAME_MS,
  STREAM_PACE_MAX_FRAMES,
  STREAM_PACE_IMMEDIATE_CHARS,
  STREAM_PACE_LONG_BACKFILL,
  isGraphemeBoundary,
  snapGraphemeBoundary,
  classifyStreamUpdate,
  planPacingStep
} from './mobile-stream-pacing.mjs';

const FILE = 'phone/src/main/ets/mobile/MobileLiveAssistant.ets';
const sourcePath = 'phone/src/main/ets/mobile/MobileLiveAssistant.ets';
const read = text => readFileSync(new URL('../' + text, import.meta.url), 'utf8');

function componentBody(text) {
  const start = text.indexOf('export struct MobileLiveAssistant');
  const end = text.indexOf('\n  build()', start);
  assert.ok(start >= 0 && end > start, '找不到 MobileLiveAssistant 组件');
  return text.slice(start, end);
}

function methodBlocks(text) {
  const lines = componentBody(text).split('\n');
  const blocks = [];
  for (let i = 0; i < lines.length; i++) {
    const head = lines[i].match(/^  (?:private\s+)?(?:async\s+)?(\w+)(?:<[^>]+>)?\([^\n]*\)[^{\n]*\{\s*$/);
    if (!head) continue;
    let j = i + 1;
    while (j < lines.length && !/^  \}\s*$/.test(lines[j])) j++;
    assert.ok(j < lines.length, '实时助手方法未闭合 ' + lines[i].trim());
    blocks.push({ name: head[1], text: lines.slice(i, j + 1).join('\n') });
    i = j;
  }
  for (const needed of ['onLiveView', 'applyStreamBody', 'advancePaceFrame', 'safeStreamCut', 'cancelPacing']) {
    assert.ok(blocks.some(block => block.name === needed), '缺少方法 ' + needed);
  }
  return blocks;
}

function numericConstants(text) {
  const constants = {};
  for (const match of text.matchAll(/^const\s+(\w+)\s*:\s*number\s*=\s*([^;]+);/gm)) {
    let expr = match[2].trim();
    for (const [name, value] of Object.entries(constants)) {
      expr = expr.replace(new RegExp('\\b' + name + '\\b', 'g'), '(' + value + ')');
    }
    assert.match(expr, /^[\d+\-*/().\sMathmaxin]+$/, '无法解析顶层数值常量 ' + match[1]);
    constants[match[1]] = Function('return (' + expr + ');')();
  }
  return constants;
}

function fieldDefaults(text) {
  const fieldsSource = componentBody(text).split('\n  aboutToAppear()')[0];
  const defaults = {};
  const re = /^  (?:(?:@\w+(?:\([^)]*\))?\s+)+)?(?:private\s+|public\s+)?(\w+)\s*:\s*(string|number|boolean|Scroller)\s*=\s*([^;]+);/gm;
  for (const match of fieldsSource.matchAll(re)) {
    const value = match[3].trim();
    if (value === 'true') defaults[match[1]] = true;
    else if (value === 'false') defaults[match[1]] = false;
    else if (value === "''" || value === '""') defaults[match[1]] = '';
    else if (/^-?\d+(?:\.\d+)?$/.test(value)) defaults[match[1]] = Number(value);
    else if (/^new\s+Scroller\s*\(\s*\)$/.test(value)) defaults[match[1]] = 'scroller';
  }
  return defaults;
}

function fixture(text, options = {}) {
  const blocks = methodBlocks(text);
  const constants = numericConstants(text);
  const defaults = fieldDefaults(text);
  const timers = new Map();
  let serial = 0;
  let now = 0;
  const watches = [];
  const scrollEdges = [];
  const scroller = {
    atEnd: true,
    scrollEdge(edge) { scrollEdges.push(edge); },
    scrollTo() {},
    scrollBy() {},
    isAtEnd() { return this.atEnd; }
  };
  for (const name of Object.keys(defaults)) {
    if (defaults[name] === 'scroller') defaults[name] = scroller;
  }
  const hub = {
    current: undefined,
    listener: undefined,
    watchLiveAssistant(listener) {
      const entry = { listener, unsubscribed: false };
      watches.push(entry);
      hub.listener = listener;
      listener(hub.current);
      return () => { entry.unsubscribed = true; };
    }
  };
  const inst = runInNewContext(stripTypeScriptTypes('new class {\n' + blocks.map(block => block.text).join('\n') + '\n}'), {
    ...constants,
    Edge: { Bottom: 'bottom', Top: 'top', Start: 'start', End: 'end' },
    setTimeout(fn, ms) {
      const id = ++serial;
      const delay = Number(ms) || 0;
      timers.set(id, { fn, ms: delay, at: now + delay });
      return id;
    },
    clearTimeout(id) { timers.delete(id); }
  });
  Object.assign(inst, defaults, {
    hub,
    sessionId: 'A', hostKey: 'H:1', visible: true, bodyFamily: '', codeFamily: 'monospace',
    bodySize: options.bodySize ?? 15, codeSize: 13, workspace: '', durableBody: '', durableReasoning: '',
    pendingAttempt: '', pendingBody: '', pendingReasoning: '', baselineDurableBody: '', baselineDurableReasoning: '',
    latestReasoning: '', disposeWatch: undefined, watching: false, boundSession: '', boundHost: '',
    watchToken: 0, graceTimer: -1, graceToken: 0, paceTimer: -1, paceToken: 0, paceFramesLeft: 0,
    growCount: 0,
    onGrow() { this.growCount += 1; }
  });
  const advance = ms => {
    const target = now + Math.max(0, Number(ms) || 0);
    for (let guard = 0; guard < 20000; guard++) {
      let nextId = 0;
      let next = null;
      for (const [id, timer] of timers) {
        if (timer.at <= target && (next === null || timer.at < next.at)) { next = timer; nextId = id; }
      }
      if (next === null) break;
      timers.delete(nextId);
      now = next.at;
      next.fn();
    }
    now = target;
  };
  const paceTimers = () => [...timers.values()].filter(timer => timer.ms === 16);
  const graceTimers = () => [...timers.values()].filter(timer => timer.ms === 400);
  return { inst, hub, watches, timers, advance, paceTimers, graceTimers, scrollEdges, scroller, blocks, now: () => now };
}

function activated(text, view, options) {
  const fx = fixture(text, options);
  fx.hub.current = view;
  fx.inst.aboutToAppear();
  assert.equal(fx.watches.length, 1, '应订阅一次实时助手');
  return fx;
}

function assertPrefixFrames(text, target, frames, label) {
  let last = '';
  for (const frame of frames) {
    assert.ok(target.startsWith(frame), label + '：每帧必须是目标前缀');
    assert.ok(frame.length >= last.length, label + '：可见长度不得回退');
    assert.equal(isGraphemeBoundary(target, frame.length), true, label + '：不得拆 emoji/字素簇，坏切点 ' + frame.length);
    assert.equal(frame.isWellFormed(), true, label + '：不得出现孤立代理项');
    last = frame;
  }
  assert.equal(last, target, label + '：最终必须收敛到完整正文');
}

function verifyPureHelpers() {
  assert.equal(STREAM_PACE_FRAME_MS, 16);
  assert.equal(STREAM_PACE_MAX_FRAMES, 4);
  assert.ok((STREAM_PACE_MAX_FRAMES - 1) * STREAM_PACE_FRAME_MS <= 65, '逐帧追赶必须不超过 65ms');
  assert.equal(isGraphemeBoundary('A👨‍👩‍👧‍👦B', 1), true);
  for (let i = 2; i < 'A👨‍👩‍👧‍👦'.length; i++) {
    assert.equal(isGraphemeBoundary('A👨‍👩‍👧‍👦B', i), false, '家庭 ZWJ 簇内部不得切开 ' + i);
  }
  const flag = '🇨🇳🇺🇸';
  assert.equal(isGraphemeBoundary(flag, 2), false, '国旗内部两个区域指示符不可拆');
  assert.equal(isGraphemeBoundary(flag, 4), true, '两面国旗之间可切');
  assert.equal(isGraphemeBoundary('👍🏽!', 2), false, '肤色修饰符不可拆');
  assert.equal(isGraphemeBoundary('1️⃣!', 1), false, '键帽变体不可拆');
  assert.equal(isGraphemeBoundary('e\u0301!', 1), false, '组合音标不可拆');
  assert.equal(isGraphemeBoundary('a\r\nb', 2), false, 'CRLF 不可拆');
  assert.equal(snapGraphemeBoundary('ab👨‍👩‍👧‍👦cd', 4), 'ab👨‍👩‍👧‍👦'.length);
  assert.equal(classifyStreamUpdate('', '', '首块', true), 'immediate');
  assert.equal(classifyStreamUpdate('前文', '前文', '前文后', false), 'immediate');
  assert.equal(classifyStreamUpdate('前文', '前文', '前文' + 'x'.repeat(20), false), 'pace');
  assert.equal(classifyStreamUpdate('前文', '前文', '前文' + 'x'.repeat(STREAM_PACE_LONG_BACKFILL + 1), false), 'immediate');
  assert.equal(classifyStreamUpdate('前文', '前文', '另一段', false), 'immediate');
  let len = 0;
  let frames = 0;
  while (len < 20 && frames < STREAM_PACE_MAX_FRAMES) {
    const step = planPacingStep(len, 20, STREAM_PACE_MAX_FRAMES - frames);
    assert.ok(step.nextLength > len);
    len = step.nextLength;
    frames += 1;
  }
  assert.equal(len, 20);
  assert.ok(frames <= STREAM_PACE_MAX_FRAMES);
  assert.ok((frames - 1) * STREAM_PACE_FRAME_MS <= 65);
}

function verifySourceStatic(text) {
  assert.match(text, /\.id\('reply-content-live-preview'\)/, '阅读定位 id 不得修改');
  assert.doesNotMatch(text, /setInterval\s*\(/, '不得使用逐字 setInterval');
  assert.match(text, /STREAM_PACE_FRAME_MS\s*:\s*number\s*=\s*16\s*;/, '逐帧间隔应为 16ms');
  assert.match(text, /if\s*\(\s*this\.paceTimer\s*>=\s*0\s*\)\s*\{\s*return\s*;\s*\}\s*const token/, '回调链必须单例');
  const bodyRender = text.slice(text.indexOf('if (this.liveBody.length > 0) {'));
  assert.match(bodyRender, /MarkdownView\(\{[\s\S]*?text:\s*this\.liveBody[\s\S]*?streaming:\s*true/, '仍向 MarkdownView 提供 liveBody 流式前缀');
  assert.match(text, /convergePacedBody\(\)/, '结束路径应立即收敛');
}

function verifyFirstAndSmallPatch(text) {
  const fx = activated(text, { sessionId: 'A', attemptId: 'att-1', body: '你好', reasoning: '' });
  assert.equal(fx.inst.liveBody, '你好', '首块首个字符应立即可见');
  assert.equal(fx.paceTimers().length, 0, '首块不排队逐帧链');
  assert.equal(fx.inst.pendingBody, '你好');
  fx.hub.listener({ sessionId: 'A', attemptId: 'att-1', body: '你好呀', reasoning: '' });
  assert.equal(fx.inst.liveBody, '你好呀', '小增量直接对齐');
  assert.equal(fx.paceTimers().length, 0);
  assert.equal(fx.inst.liveBody.isWellFormed(), true);
  assert.ok(fx.inst.growCount >= 2, '首块与小增量应触发列表增长跟随');
}

function verifyLargeBatchPacing(text) {
  const fx = activated(text, { sessionId: 'A', attemptId: 'att-1', body: 'START', reasoning: '' });
  const target = 'START' + 'abcdefghijklmnopqrst';
  const beforeGrow = fx.inst.growCount;
  fx.hub.listener({ sessionId: 'A', attemptId: 'att-1', body: target, reasoning: '' });
  assert.ok(fx.inst.liveBody.length > 'START'.length, '较大批次首步也应立即可见');
  assert.ok(fx.inst.liveBody.length < target.length, '较大批次不得一坨硬拼');
  assert.equal(target.startsWith(fx.inst.liveBody), true);
  assert.equal(fx.paceTimers().length, 1, '只允许一条逐帧回调链');
  assert.equal(fx.timers.size, 1, '不得同时残留其他定时器');
  const frames = [fx.inst.liveBody];
  const times = [0];
  const increments = [];
  let elapsed = 0;
  for (let guard = 0; guard < 8 && fx.inst.liveBody !== target; guard++) {
    const before = fx.inst.liveBody;
    fx.advance(16);
    elapsed += 16;
    if (fx.inst.liveBody !== before) {
      increments.push(fx.inst.liveBody.length - before.length);
      frames.push(fx.inst.liveBody);
      times.push(elapsed);
    }
    assert.ok(fx.paceTimers().length <= 1, '逐帧链任何时刻最多一条');
  }
  assert.equal(fx.inst.liveBody, target, '较大批次最终应追平');
  assert.ok(elapsed <= 65, '追平耗时应在一帧到 65ms 内，实际 ' + elapsed + 'ms');
  assert.ok(frames.length >= 2 && frames.length <= STREAM_PACE_MAX_FRAMES, '每批最多 4 个可见帧');
  assert.ok(Math.max(...increments) > 1 || increments.length > 0, '不得退化为逐字更新');
  assert.equal(fx.timers.size, 0, '追平后不得残留定时器');
  assertPrefixFrames(text, target, frames, '20 字符批次');
  assert.ok(fx.inst.growCount > beforeGrow, '逐帧增长应驱动列表跟随');
  assert.ok(fx.inst.liveBody.length === target.length);
  fx.advance(64);
  assert.equal(fx.inst.liveBody, target, '完成后不得重复撤换');
  assert.equal(fx.timers.size, 0);
}

function verifyContinuousStream(text) {
  const fx = activated(text, { sessionId: 'A', attemptId: 'att-1', body: 'P', reasoning: '' });
  let target = 'P';
  let maxLag = 0;
  const frames = [];
  for (let batch = 0; batch < 12; batch++) {
    target += '0123456789abcdefghij';
    fx.hub.listener({ sessionId: 'A', attemptId: 'att-1', body: target, reasoning: '' });
    assert.equal(fx.paceTimers().length, 1, '连续流只保留一条链');
    assert.ok(target.startsWith(fx.inst.liveBody));
    frames.push(fx.inst.liveBody);
    maxLag = Math.max(maxLag, target.length - fx.inst.liveBody.length);
    assert.ok(target.length - fx.inst.liveBody.length <= STREAM_PACE_LONG_BACKFILL, '拖尾必须有界');
    fx.advance(16);
    assert.ok(fx.paceTimers().length <= 1);
    frames.push(fx.inst.liveBody);
    fx.advance(48);
    assert.equal(fx.inst.liveBody, target, '每批应在 65ms 内追平');
    assert.equal(fx.paceTimers().length, 0);
    // 模拟真实 80ms 到达间隔
    fx.advance(16);
    frames.push(fx.inst.liveBody);
  }
  assert.ok(maxLag > 0, '批次应有渐进过程');
  assertPrefixFrames(text, target, frames, '连续流');
  // 高速更新期间同时只存在一条 16ms 链，不叠加定时器。
  target += 'x'.repeat(20);
  fx.hub.listener({ sessionId: 'A', attemptId: 'att-1', body: target, reasoning: '' });
  for (let i = 0; i < 5; i++) {
    target += 'y'.repeat(20);
    fx.hub.listener({ sessionId: 'A', attemptId: 'att-1', body: target, reasoning: '' });
    assert.equal(fx.paceTimers().length, 1, '快速追加期间不得叠加回调链');
    fx.advance(4);
  }
  fx.advance(65);
  assert.equal(fx.inst.liveBody, target, '流停止后应在 65ms 内完全收敛');
  assert.equal(fx.timers.size, 0);
}

function verifyImmediateAlignments(text) {
  // 长回填立即对齐
  const backfill = activated(text, { sessionId: 'A', attemptId: 'att-1', body: '头', reasoning: '' });
  const longTarget = '头' + '长'.repeat(STREAM_PACE_LONG_BACKFILL + 80);
  backfill.hub.listener({ sessionId: 'A', attemptId: 'att-1', body: longTarget, reasoning: '' });
  assert.equal(backfill.inst.liveBody, longTarget, '长回填立即对齐');
  assert.equal(backfill.timers.size, 0, '长回填不得排队');

  // 恢复历史/快照立即对齐
  const restored = activated(text, { sessionId: 'A', attemptId: 'att-snap', body: '历史'.repeat(200), reasoning: '' });
  assert.equal(restored.inst.liveBody, '历史'.repeat(200), '恢复历史立即对齐');
  assert.equal(restored.timers.size, 0);

  // 非前缀替换立即对齐并取消未完成链
  const replace = activated(text, { sessionId: 'A', attemptId: 'att-1', body: '旧', reasoning: '' });
  const firstTarget = '旧' + 'a'.repeat(20);
  replace.hub.listener({ sessionId: 'A', attemptId: 'att-1', body: firstTarget, reasoning: '' });
  assert.equal(replace.paceTimers().length, 1);
  const replaced = '完全不同的替换正文';
  replace.hub.listener({ sessionId: 'A', attemptId: 'att-1', body: replaced, reasoning: '' });
  assert.equal(replace.inst.liveBody, replaced, '非前缀替换立即对齐');
  assert.equal(replace.timers.size, 0, '非前缀替换必须取消旧逐帧链');
  replace.advance(80);
  assert.equal(replace.inst.liveBody, replaced, '旧链不得回写替换内容');
  assert.equal(replace.timers.size, 0);

  // 换新 attempt 立即对齐并取消旧链
  const attempt = activated(text, { sessionId: 'A', attemptId: 'att-1', body: '一', reasoning: '' });
  attempt.hub.listener({ sessionId: 'A', attemptId: 'att-1', body: '一' + 'b'.repeat(24), reasoning: '' });
  assert.equal(attempt.paceTimers().length, 1);
  attempt.hub.listener({ sessionId: 'A', attemptId: 'att-2', body: '二轮正文', reasoning: '' });
  assert.equal(attempt.inst.liveBody, '二轮正文', '换 attempt 立即对齐');
  assert.equal(attempt.timers.size, 0);
  attempt.advance(80);
  assert.equal(attempt.inst.liveBody, '二轮正文', '旧 attempt 链不得污染新轮');
}

function verifyTerminalConvergence(text) {
  const makePacing = attemptId => {
    const fx = activated(text, { sessionId: 'A', attemptId, body: '起', reasoning: '' });
    fx.hub.listener({ sessionId: 'A', attemptId, body: '起' + 'z'.repeat(20), reasoning: '' });
    assert.equal(fx.paceTimers().length, 1, '前置条件应处于逐帧中');
    return fx;
  };

  // 结束事件/失败/取消：立即收敛并取消逐帧链，只保留 400ms 宽限清理
  const ended = makePacing('att-end');
  const full = ended.inst.pendingBody;
  ended.hub.listener(undefined);
  assert.equal(ended.inst.liveBody, full, '结束事件必须立即收敛，不得延迟完成');
  assert.equal(ended.paceTimers().length, 0, '结束事件必须取消逐帧链');
  assert.equal(ended.graceTimers().length, 1, '仅保留宽限清理');
  assert.equal(ended.inst.showsLive(), true, '宽限期内显示完整尾部');
  ended.advance(400);
  assert.equal(ended.inst.showsLive(), false);
  assert.equal(ended.timers.size, 0);

  // 落盘：立即收敛并清空，不留定时器
  const durable = makePacing('att-durable');
  const durableTarget = durable.inst.pendingBody;
  durable.inst.durableBody = durableTarget;
  durable.inst.onDurableChanged();
  assert.equal(durable.inst.showsLive(), false, '落盘后立即让位');
  assert.equal(durable.inst.liveBody, '');
  assert.equal(durable.timers.size, 0, '落盘后不得残留逐帧链');

  // 切后台（visible=false）与换会话立即清空停止
  const hidden = makePacing('att-hide');
  hidden.inst.visible = false;
  hidden.inst.onContextChanged();
  assert.equal(hidden.inst.liveBody, '', '切后台立即清空');
  assert.equal(hidden.timers.size, 0, '切后台立即取消逐帧链');
  hidden.advance(80);
  assert.equal(hidden.inst.liveBody, '');

  const session = makePacing('att-session');
  session.inst.sessionId = 'B';
  session.inst.onContextChanged();
  assert.equal(session.inst.liveBody, '', '换会话立即清空');
  assert.equal(session.timers.size, 0, '换会话立即取消逐帧链');
  session.hub.listener({ sessionId: 'A', attemptId: 'att-session', body: '旧会话迟到', reasoning: '' });
  assert.equal(session.inst.liveBody, '', '旧订阅迟到帧不得复活');
}

function verifyEmojiAndMarkdown(text) {
  const fx = activated(text, { sessionId: 'A', attemptId: 'att-1', body: 'A', reasoning: '' });
  const target = 'A' + '👨‍👩‍👧‍👦🇨🇳👍🏽1️⃣e\u0301é中'.repeat(4) + ' tail';
  fx.hub.listener({ sessionId: 'A', attemptId: 'att-1', body: target, reasoning: '' });
  assert.ok(fx.inst.liveBody.length < target.length);
  const frames = [fx.inst.liveBody];
  for (let i = 0; i < 8 && fx.inst.liveBody !== target; i++) {
    fx.advance(16);
    frames.push(fx.inst.liveBody);
  }
  assertPrefixFrames(text, target, frames, 'emoji 批次');

  const md = activated(text, { sessionId: 'A', attemptId: 'att-md', body: '看', reasoning: '' });
  const mdTarget = '看`行内代码`和**加粗**以及[链接](https://example.com/a_(b))继续' + 'ABC'.repeat(10);
  md.hub.listener({ sessionId: 'A', attemptId: 'att-md', body: mdTarget, reasoning: '' });
  const mdFrames = [md.inst.liveBody];
  for (let i = 0; i < 8 && md.inst.liveBody !== mdTarget; i++) {
    md.advance(16);
    mdFrames.push(md.inst.liveBody);
  }
  assertPrefixFrames(text, mdTarget, mdFrames, 'markdown 批次');
  for (const frame of mdFrames.slice(0, -1)) {
    const ticks = (frame.match(/`/g) || []).length;
    assert.equal(ticks % 2, 0, '逐帧前缀不得残留未闭合行内代码：' + JSON.stringify(frame));
    if (frame.includes('**')) {
      const rest = frame.slice(frame.indexOf('**') + 2);
      if (frame.includes('**', frame.indexOf('**') + 2) || !frame.includes('和')) {
        // 粗体要么完整出现，要么尚未出现；出现后不得只开不闭
        assert.ok(rest.includes('**'), '逐帧前缀不得残留半截加粗：' + JSON.stringify(frame));
      }
    }
    if (frame.includes('](')) {
      assert.ok(frame.includes(')'), '逐帧前缀不得截断链接目标：' + JSON.stringify(frame));
    }
  }

  // 直接验证安全切点函数
  const cutFx = fx;
  const codes = 'abc `code` def';
  const cutInline = cutFx.inst.safeStreamCut(codes, 0, 6);
  assert.equal(cutInline, codes.indexOf('`code`') + '`code`'.length, '行内代码切点应包含完整闭合');
  const bold = 'abc **bold** def';
  const cutBold = cutFx.inst.safeStreamCut(bold, 0, 7);
  assert.equal(cutBold, bold.indexOf('**bold**') + '**bold**'.length, '加粗切点应整段完整');
  const openBold = '开头 **未闭合';
  assert.equal(cutFx.inst.safeStreamCut(openBold, 3, 6), 3, '未闭合加粗应等待而非露出半截');
  const fence = '前\n```js\nconst x=1\n```\n后';
  const cutFence = cutFx.inst.safeStreamCut(fence, 2, 5);
  assert.equal(cutFence, fence.indexOf('```js') + '```js\n'.length, '围栏起始行应整行出现');
  const link = '看[链接](https://x.y/z)后续';
  const cutLink = cutFx.inst.safeStreamCut(link, 1, 8);
  assert.equal(cutLink, link.indexOf(')') + 1, '完整链接应整体出现');
  const openLink = '看[链接](https://x';
  assert.equal(cutFx.inst.safeStreamCut(openLink, 1, 8), 1, '未闭合链接应等待完整');
}

function verify(text) {
  verifyPureHelpers();
  verifySourceStatic(text);
  verifyFirstAndSmallPatch(text);
  verifyLargeBatchPacing(text);
  verifyContinuousStream(text);
  verifyImmediateAlignments(text);
  verifyTerminalConvergence(text);
  verifyEmojiAndMarkdown(text);
}

function replaceOnce(text, pattern, replacement, label) {
  const next = text.replace(pattern, replacement);
  assert.notEqual(next, text, '自测变异未命中：' + label);
  return next;
}

const source = read(sourcePath);
verify(source);

if (process.argv.includes('--self-test')) {
  const mutants = [
    ['大批次不渐进', src => replaceOnce(src,
      /if \(attemptChanged \|\| this\.liveBody\.length === 0 \|\| !visiblePrefix \|\| !appended\r?\n      \|\| addedChars > STREAM_PACE_LONG_BACKFILL\) \{/,
      'if (true) {', '大批次不渐进')],
    ['取消不清理定时器', src => replaceOnce(src,
      /if \(this\.paceTimer >= 0\) \{\r?\n      clearTimeout\(this\.paceTimer\);\r?\n      this\.paceTimer = -1;\r?\n    \}/,
      'if (this.paceTimer >= 0) {\n      this.paceTimer = -1;\n    }', '取消不清理定时器')],
    ['emoji 不吸附字素边界', src => replaceOnce(src,
      /while \(cut < total && !this\.isGraphemeCut\(text, cut\)\) \{\r?\n        cut\+\+;\r?\n      \}/,
      'while (false) {\n        cut++;\n      }', 'emoji 不吸附字素边界')],
    ['行内 markdown 不保护', src => replaceOnce(src,
      'const inlineCut: number = this.inlineConstructCut(text, cut, floor);',
      'const inlineCut: number = cut;', '行内 markdown 不保护')],
    ['围栏行不保护', src => replaceOnce(src,
      'const fenceCut: number = this.fenceLineCut(text, cut, floor);',
      'const fenceCut: number = cut;', '围栏行不保护')],
    ['长回填不立即', src => replaceOnce(src,
      '|| addedChars > STREAM_PACE_LONG_BACKFILL) {',
      '|| false) {', '长回填不立即')],
    ['结束不立即收敛', src => replaceOnce(src,
      /if \(this\.convergePacedBody\(\)\) \{\r?\n        this\.onGrow\(\);\r?\n      \}/,
      'if (false) {\n        this.onGrow();\n      }', '结束不立即收敛')]
  ];
  let caught = 0;
  for (const [label, mutate] of mutants) {
    const mutant = mutate(source);
    assert.throws(() => verify(mutant), assert.AssertionError, '未检出回归：' + label);
    caught += 1;
  }
  console.log('[self-test] 通过：真实源码验收 + ' + caught + ' 个源码故障注入均被检出');
} else {
  console.log('PASS 手机流式正文渐进：首块立即、较大批次 65ms 内逐帧追上、长回填/替换/恢复历史即时对齐、单条有界链、emoji 与 markdown 安全、终点/落盘/切后台立即收敛');
}