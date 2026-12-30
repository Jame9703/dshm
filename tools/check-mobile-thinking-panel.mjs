#!/usr/bin/env node
/** 验证 MobileLiveAssistant 思考面板：四行预览滚动、结束收起动画、过期 finish 失效、结束点击独立浮窗完整思考。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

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
  assert.ok(blocks.some(block => block.name === 'onLiveView'), '缺少 onLiveView');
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
  const watches = [];
  const scrollEdges = [];
  const animations = [];
  const opened = [];
  const curve = { EaseOut: 'easeOut' };
  const scroller = {
    atEnd: true,
    scrollEdge(edge) { scrollEdges.push(edge); },
    scrollTo() {},
    scrollBy() {},
    isAtEnd() { return this.atEnd; },
    currentOffset() { return { xOffset: 0, yOffset: 0 }; }
  };
  for (const name of Object.keys(defaults)) {
    if (defaults[name] === 'scroller') defaults[name] = scroller;
  }
  const hub = {
    current: undefined,
    watchLiveAssistant(listener) {
      const entry = { listener, unsubscribed: false };
      watches.push(entry);
      listener(hub.current);
      return () => { entry.unsubscribed = true; };
    }
  };
  const inst = runInNewContext(stripTypeScriptTypes('new class {\n' + blocks.map(block => block.text).join('\n') + '\n}'), {
    ...constants,
    Curve: curve,
    Edge: { Bottom: 'bottom', Top: 'top', Start: 'start', End: 'end' },
    setTimeout(fn, ms) { const id = ++serial; timers.set(id, { fn, ms }); return id; },
    clearTimeout(id) { timers.delete(id); }
  });
  Object.assign(inst, defaults, {
    hub,
    sessionId: 'A', hostKey: 'H:1', visible: true, bodyFamily: '', codeFamily: 'monospace',
    bodySize: options.bodySize ?? 15, codeSize: 13, workspace: '', durableBody: '', durableReasoning: '',
    pendingAttempt: '', pendingBody: '', pendingReasoning: '', baselineDurableBody: '', baselineDurableReasoning: '',
    latestReasoning: '', disposeWatch: undefined, watching: false, boundSession: '', boundHost: '',
    watchToken: 0, graceTimer: -1, graceToken: 0, growCount: 0,
    onGrow() { this.growCount++; },
    onOpenReasoning(text, session, hostKey) { opened.push({ text, session, hostKey }); },
    getUIContext: () => ({
      postFrameCallback(frame) {
        const id = ++serial;
        timers.set(id, { fn: () => frame.onFrame ? frame.onFrame(0) : frame(0), ms: 0 });
      },
      animateTo(options, action) {
        const entry = { options: options || {}, action };
        animations.push(entry);
        if (typeof action === 'function') action();
      },
      getFocusController: () => ({ clearFocus() {}, requestFocus() {} }),
      getPromptAction: () => ({ showToast() {} })
    })
  });
  const tick = () => {
    for (const [id, timer] of [...timers]) {
      timers.delete(id);
      timer.fn();
    }
  };
  return { inst, hub, watches, timers, tick, scrollEdges, scroller, blocks, animations, opened, curve, constants };
}

function heightInfo(text, inst) {
  const reasoningStart = text.indexOf('if (this.hasReasoning) {');
  const bodyStart = text.indexOf('if (this.liveBody.length > 0) {', reasoningStart);
  assert.ok(reasoningStart >= 0 && bodyStart > reasoningStart, '找不到思考面板渲染区');
  const view = text.slice(reasoningStart, bodyStart);
  const direct = view.match(/\.height\(\s*this\.(\w+)\(\)\s*\)/);
  const constraint = view.match(/\.constraintSize\(\{\s*maxHeight:\s*([^}]+?)\s*\}\)/);
  assert.ok(direct || constraint, '思考滚动区缺少按字号计算的动态高度约束');
  const expr = direct ? 'this.' + direct[1] + '()' : constraint[1].trim();
  assert.match(expr, /this\.\w+\(\)/, '思考高度必须按字号动态计算而非固定像素');
  const computed = expr.replace(/this\.(\w+)\(\)/g, (_whole, name) => {
    const value = inst[name]();
    assert.equal(typeof value, 'number', '思考高度表达式只能调用数值方法');
    return String(value);
  });
  assert.match(computed, /^[\d+\-*/().\s]+$/, '思考高度表达式不得引用运行时状态');
  return { height: Function('return (' + computed + ');')(), expr };
}

function scrollEntryMethods(blocks) {
  const entries = new Set(blocks.filter(block => /scrollEdge\(\s*Edge\.Bottom\s*\)/.test(block.text)).map(block => block.name));
  let changed = true;
  while (changed) {
    changed = false;
    for (const block of blocks) {
      if (entries.has(block.name)) continue;
      for (const name of entries) {
        if (new RegExp('this\\.' + name + '\\s*\\(').test(block.text)) {
          entries.add(block.name);
          changed = true;
          break;
        }
      }
    }
  }
  return entries;
}

function verify(text) {
  const blocks = methodBlocks(text);
  const reasoningStart = text.indexOf('if (this.hasReasoning) {');
  const bodyStart = text.indexOf('if (this.liveBody.length > 0) {', reasoningStart);
  assert.ok(reasoningStart >= 0 && bodyStart > reasoningStart, '找不到思考面板渲染区');
  const reasoningView = text.slice(reasoningStart, bodyStart);
  assert.match(reasoningView, /Scroll\(/, '思考区必须使用 Scroll 内部滚动');
  assert.match(reasoningView, /Text\(this\.liveReasoning\)/, '思考区必须渲染当前思考正文');
  assert.match(reasoningView, /\.fontSize\(this\.reasoningFontSize\(\)\)/, '思考字号必须由字号配置推导');
  assert.match(reasoningView, /\.lineHeight\(this\.reasoningLineHeight\(\)\)/, '思考行高必须由字号推导');
  assert.doesNotMatch(reasoningView, /\.maxLines\(/, '思考最多四行应内部滚动，不得用 maxLines 截断');
  assert.match(reasoningView, /\.constraintSize\(\{\s*maxHeight:\s*[^}]+?\s*\}\)|\.height\(\s*this\.\w+\(\)\s*\)/, '思考滚动区必须按动态高度约束');
  assert.match(reasoningView, /if\s*\(\s*this\.liveReasonOpen\s*\|\|\s*this\.reasonCollapseActive\s*\)/, '思考预览在展开或收起动画期间必须保持挂载');
  assert.match(reasoningView, /\.height\(\s*this\.reasonPreviewHeight\(\)\s*\)/, '预览容器高度必须走收起动画比例');
  assert.match(reasoningView, /\.opacity\(\s*this\.reasonPreviewOpacity\(\)\s*\)/, '预览容器透明度必须走收起动画比例');
  assert.match(text, /scrollEdge\(\s*Edge\.Bottom\s*\)/, '思考内部滚动必须滚到底部显示末尾');
  const maxFour = /^const\s+\w*(?:REASON|THINK)\w*\s*:\s*number\s*=\s*4\s*;/im.test(text)
    || /(?:reasoningLineHeight\(\)|lineHeight)[^;\n]*\*\s*4\b/.test(text);
  assert.ok(maxFour, '思考面板必须按最多 4 行限制高度');
  const scrollEntries = scrollEntryMethods(blocks);
  const entryPattern = scrollEntries.size > 0
    ? [...scrollEntries].map(name => 'this\\.' + name + '\\s*\\(').join('|') + '|scrollEdge\\(\\s*Edge\\.Bottom\\s*\\)'
    : 'scrollEdge\\(\\s*Edge\\.Bottom\\s*\\)';
  const areaWired = new RegExp('\\.(?:onAreaChange|onSizeChange)\\([\\s\\S]{0,1600}?(?:' + entryPattern + ')').test(text);

  assert.match(text, /onOpenReasoning\s*:\s*\(\s*text:\s*string\s*,\s*session:\s*string\s*,\s*hostKey:\s*string\s*\)\s*=>\s*void\s*=\s*\(\s*_?text:\s*string\s*,\s*_?session:\s*string\s*,\s*_?hostKey:\s*string\s*\)\s*:\s*void\s*=>\s*\{\s*\}\s*;/, 'onOpenReasoning 需按约定接口提供默认空函数');
  const toggleBlock = blocks.find(block => block.name === 'toggleReasoning');
  assert.ok(toggleBlock, '缺少 toggleReasoning');
  assert.match(toggleBlock.text, /if\s*\(\s*!this\.reasoningActive\s*\)\s*\{[\s\S]*?this\.onOpenReasoning\(\s*full\s*,\s*this\.sessionId\s*,\s*this\.hostKey\s*\)\s*;[\s\S]*?return\s*;/, '思考结束后点击应通过 onOpenReasoning 打开浮窗并直接返回');
  const collapseBlock = blocks.find(block => block.name === 'collapseReasonPreview');
  assert.ok(collapseBlock, '缺少思考预览收起动画 collapseReasonPreview');
  assert.equal((collapseBlock.text.match(/animateTo\(/g) || []).length, 1, '收起预览只能调用一次 animateTo');
  assert.match(collapseBlock.text, /ui\.animateTo\(\s*\{/, '思考结束必须用 ui.animateTo 收起预览');
  assert.match(collapseBlock.text, /duration:\s*REASON_COLLAPSE_MS/, '收起动画时长必须来自收起常量');
  assert.match(collapseBlock.text, /curve:\s*Curve\.EaseOut/, '收起动画必须使用缓出曲线');
  assert.match(collapseBlock.text, /onFinish:\s*\(\)\s*:\s*void\s*=>\s*\{\s*this\.finishReasonCollapse\(token\)\s*;\s*\}/, '收起动画必须由 onFinish 收尾');
  assert.match(collapseBlock.text, /this\.reasonCollapseScale\s*=\s*0\s*;/, '收起动画动作必须把透明度与高度比例驱动到 0');
  const finishBlock = blocks.find(block => block.name === 'finishReasonCollapse');
  assert.ok(finishBlock, '缺少 finishReasonCollapse');
  assert.match(finishBlock.text, /token\s*!==\s*this\.reasonCollapseToken\s*\|\|\s*!this\.reasonCollapseActive/, '过期收起动画 finish 必须按令牌忽略');

  // 思考默认展开：仅思考帧显示正文，增长期间保持展开且末尾滚动可触发。
  const live = fixture(text, { bodySize: 17 });
  live.hub.current = { sessionId: 'A', attemptId: 'att-1', body: '', reasoning: '第一段' };
  live.inst.aboutToAppear();
  assert.equal(live.watches.length, 1);
  assert.equal(live.inst.hasReasoning, true);
  assert.equal(live.inst.liveReasonOpen, true, '仅思考流式到达时默认展开');
  assert.equal(live.inst.liveReasoning, '第一段', '默认展开显示当前思考');
  assert.equal(live.inst.showsLive(), true);
  assert.equal(live.inst.reasoningActive, true);
  assert.equal(live.animations.length, 0, '思考中不触发收起动画');
  assert.equal(live.inst.reasonCollapseActive, false);
  assert.equal(live.inst.reasonPreviewOpacity(), 1, '思考中预览保持完全不透明');
  assert.equal(live.inst.reasonPreviewHeight(), live.inst.reasoningViewportHeight(), '思考中预览高度为四行视口');
  assert.equal(live.opened.length, 0, '思考中不打开浮窗');
  const initialGrow = live.inst.growCount;
  assert.ok(initialGrow > 0, '首次思考显示触发增长');
  assert.ok(live.scrollEdges.length > 0 && live.scrollEdges.every(edge => edge === 'bottom'),
    '默认展开的思考流式增长必须滚到底部显示末尾');
  const listener = live.watches[0].listener;
  listener({ sessionId: 'A', attemptId: 'att-1', body: '', reasoning: '第一段\n第二段' });
  assert.equal(live.inst.liveReasonOpen, true, '思考增长时保持默认展开');
  assert.equal(live.inst.liveReasoning, '第一段\n第二段');
  assert.equal(live.scrollEdges.at(-1), 'bottom', '思考增长后内部滚到底部');

  // 用户把内部滚动移离底部时不得抢占阅读位置；滚回末尾后恢复跟随。
  live.scroller.atEnd = false;
  live.inst.onReasoningScroll();
  assert.equal(live.inst.liveReasonFollow, false, '思考内部滚离底部停止跟随');
  const awayScrollCount = live.scrollEdges.length;
  listener({ sessionId: 'A', attemptId: 'att-1', body: '', reasoning: '第一段\n第二段\n第三段' });
  assert.equal(live.inst.liveReasoning, '第一段\n第二段', '离底时思考预览不得跳走');
  assert.equal(live.scrollEdges.length, awayScrollCount, '离底时思考增长不得强制滚底');
  live.scroller.atEnd = true;
  live.inst.onReasoningScroll();
  assert.equal(live.inst.liveReasonFollow, true, '滚回末尾恢复思考跟随');
  assert.equal(live.inst.liveReasoning, '第一段\n第二段\n第三段', '恢复跟随后补齐最新思考末尾');
  assert.equal(live.scrollEdges.at(-1), 'bottom');
  assert.ok(live.scrollEdges.every(edge => edge === 'bottom'), '流式展开期间内部滚动只能跟随末尾底部');

  // 正文开始：当前四行预览仅一次缓出收起动画，高度与透明度收缩，完成后清理预览但保留入口。
  const foldedAfterBody = '第一段\n第二段\n第三段\n最终思考';
  listener({ sessionId: 'A', attemptId: 'att-1', body: '正文开始', reasoning: foldedAfterBody });
  assert.equal(live.inst.liveBody, '正文开始');
  assert.equal(live.inst.liveReasonOpen, false, '正文开始后思考预览收起');
  assert.equal(live.inst.hasReasoning, true, '收起思考后入口仍保留');
  assert.equal(live.inst.reasoningActive, false);
  assert.equal(live.animations.length, 1, '思考结束仅触发一次收起动画');
  assert.equal(live.animations[0].options.duration, live.constants.REASON_COLLAPSE_MS, '收起动画使用约 240ms 时长常量');
  assert.equal(live.animations[0].options.curve, live.curve.EaseOut, '收起动画使用 EaseOut 缓出');
  assert.equal(typeof live.animations[0].options.onFinish, 'function', '收起动画提供 onFinish 收尾');
  assert.equal(live.inst.reasonCollapseActive, true, '收起动画进行中保留预览容器');
  assert.equal(live.inst.reasonCollapseScale, 0, '收起动作把比例驱动到 0');
  assert.equal(live.inst.reasonPreviewOpacity(), 0, '收起终点透明度为 0');
  assert.equal(live.inst.reasonPreviewHeight(), 0, '收起终点高度为 0');
  assert.ok(live.inst.liveReasoning.length > 0, '动画完成前保留当前预览帧');
  assert.equal(live.opened.length, 0, '自动收起不打开浮窗');
  live.animations[0].options.onFinish();
  assert.equal(live.inst.reasonCollapseActive, false, 'onFinish 结束收起状态');
  assert.equal(live.inst.reasonCollapseScale, 1);
  assert.equal(live.inst.liveReasoning, '', '收起完成后清理预览文本');
  assert.equal(live.inst.hasReasoning, true, '收起完成后入口仍保留');
  assert.equal(live.inst.reasonPreviewOpacity(), 1);
  assert.equal(live.inst.reasonPreviewHeight(), live.inst.reasoningViewportHeight());

  listener({ sessionId: 'A', attemptId: 'att-1', body: '正文继续', reasoning: foldedAfterBody });
  assert.equal(live.inst.liveBody, '正文继续');
  assert.equal(live.inst.liveReasonOpen, false, '正文继续时保持收起');
  assert.equal(live.inst.liveReasoning, '');
  assert.equal(live.animations.length, 1, '正文增长不得再次触发收起动画');

  // 思考结束后点击：独立浮窗接收完整思考文本，不在原位置展开或触发行内增长。
  const growBeforeOpen = live.inst.growCount;
  live.inst.toggleReasoning();
  assert.equal(live.opened.length, 1, '思考结束后点击应走独立浮窗');
  assert.deepEqual(live.opened[0], { text: foldedAfterBody, session: 'A', hostKey: 'H:1' }, '浮窗接收完整思考文本与会话标识');
  assert.equal(live.inst.liveReasonOpen, false, '结束后点击不得原地展开预览');
  assert.equal(live.inst.liveReasonFull, false);
  assert.equal(live.inst.liveReasoning, '', '不原地写入完整思考');
  assert.equal(live.inst.growCount, growBeforeOpen, '打开浮窗不触发行内增长');
  assert.equal(live.animations.length, 1);
  listener({ sessionId: 'A', attemptId: 'att-1', body: '正文继续更多', reasoning: foldedAfterBody });
  assert.equal(live.inst.liveReasonOpen, false, '手动收起后正文增长不得再次展开');
  assert.equal(live.inst.liveBody, '正文继续更多');
  listener({ sessionId: 'A', attemptId: 'att-1', body: '正文结束', reasoning: foldedAfterBody });
  assert.equal(live.inst.liveReasonOpen, false, '正文结束时保持收起');
  assert.equal(live.inst.liveBody, '正文结束');
  assert.equal(live.inst.hasReasoning, true);
  listener(undefined);
  assert.equal(live.timers.size, 1, '流式结束但官方未落盘时进入宽限清理');
  assert.equal([...live.timers.values()][0].ms, 400);
  assert.equal(live.animations.length, 1, '宽限清理不重复触发收起动画');
  live.tick();
  assert.equal(live.inst.showsLive(), false, '宽限结束清掉流式占位');
  assert.equal(live.inst.liveReasonOpen, false);
  assert.equal(live.inst.liveReasoning, '');
  assert.equal(live.inst.hasReasoning, false);
  assert.ok(areaWired, '思考内容区变化必须触发内部滚到底部');

  // 长思考默认展开时只保留有界尾部预览，避免整段重排并保证末尾可见。
  const tail = fixture(text);
  const manyLines = Array.from({ length: 30 }, (_value, index) => '第' + (index + 1) + '行思考').join('\n');
  tail.hub.current = { sessionId: 'A', attemptId: 'att-tail', body: '', reasoning: manyLines };
  tail.inst.aboutToAppear();
  assert.equal(tail.inst.liveReasonOpen, true);
  assert.equal(tail.inst.liveReasoning.endsWith('第30行思考'), true, '默认展开显示思考末尾');
  assert.ok(tail.inst.liveReasoning.length < manyLines.length, '长思考默认展开使用有界尾部预览');
  assert.equal(tail.scrollEdges.at(-1), 'bottom');
  assert.equal(tail.inst.reasonPreviewOpacity(), 1);
  assert.equal(tail.inst.reasonPreviewHeight(), tail.inst.reasoningViewportHeight());
  assert.equal(tail.animations.length, 0);

  // 思考结束（reasoningActive 转 false）仅一次动画自动收起，结束点击浮窗完整文本且不原地展开。
  const ended = fixture(text);
  ended.hub.current = { sessionId: 'A', attemptId: 'att-end', body: '', reasoning: '思考A\n思考B', reasoningActive: true };
  ended.inst.aboutToAppear();
  assert.equal(ended.inst.liveReasonOpen, true);
  assert.equal(ended.inst.liveReasoning, '思考A\n思考B');
  assert.equal(ended.animations.length, 0);
  ended.watches[0].listener({ sessionId: 'A', attemptId: 'att-end', body: '', reasoning: '思考A\n思考B', reasoningActive: false });
  assert.equal(ended.inst.liveReasonOpen, false, '思考结束自动收起');
  assert.equal(ended.inst.hasReasoning, true);
  assert.equal(ended.inst.reasoningActive, false);
  assert.equal(ended.animations.length, 1, '思考结束仅一次 animateTo');
  assert.equal(ended.inst.reasonCollapseActive, true);
  const endedFinish = ended.animations[0].options.onFinish;
  ended.watches[0].listener({ sessionId: 'A', attemptId: 'att-end', body: '', reasoning: '思考A\n思考B', reasoningActive: false });
  assert.equal(ended.animations.length, 1, '重复结束帧不得追加动画');
  ended.watches[0].listener(undefined);
  assert.equal(ended.animations.length, 1, '结束事件不得重复收起');
  assert.equal(ended.timers.size, 1);
  assert.equal([...ended.timers.values()][0].ms, 400);
  ended.inst.toggleReasoning();
  assert.equal(ended.opened.length, 1, '思考结束后点击打开浮窗');
  assert.deepEqual(ended.opened[0], { text: '思考A\n思考B', session: 'A', hostKey: 'H:1' });
  assert.equal(ended.inst.liveReasonOpen, false, '思考结束后点击不得原地展开');
  assert.equal(ended.inst.liveReasonFull, false);
  assert.equal(ended.animations.length, 1);
  endedFinish();
  assert.equal(ended.inst.reasonCollapseActive, false);
  assert.equal(ended.inst.liveReasoning, '', '动画结束后清理预览');
  assert.equal(ended.inst.liveReasonOpen, false);
  const endedGrowBefore = ended.inst.growCount;
  ended.inst.toggleReasoning();
  assert.equal(ended.opened.length, 2, '动画完成后再次点击仍打开浮窗');
  assert.deepEqual(ended.opened[1], { text: '思考A\n思考B', session: 'A', hostKey: 'H:1' });
  assert.equal(ended.inst.liveReasonOpen, false, '动画完成后点击不得原地展开');
  assert.equal(ended.inst.liveReasoning, '');
  assert.equal(ended.inst.growCount, endedGrowBefore);
  assert.equal(ended.animations.length, 1);
  ended.watches[0].listener({ sessionId: 'A', attemptId: 'att-end', body: '正文开始', reasoning: '思考A\n思考B', reasoningActive: false });
  assert.equal(ended.inst.liveBody, '正文开始');
  assert.equal(ended.inst.liveReasonOpen, false, '思考结束点击浮窗后正文开始不原地展开');
  assert.equal(ended.inst.liveReasoning, '');
  assert.equal(ended.animations.length, 1, '正文开始不再重复收起');
  assert.equal(ended.opened.length, 2);
  ended.watches[0].listener(undefined);
  assert.equal(ended.timers.size, 1);
  assert.equal(ended.animations.length, 1);
  ended.tick();
  assert.equal(ended.inst.showsLive(), false);
  assert.equal(ended.inst.hasReasoning, false);

  // 回放/正输出正文时思考已结束：未显示预览不触发动画，点击仍走浮窗完整文本。
  const replay = fixture(text);
  replay.hub.current = { sessionId: 'A', attemptId: 'att-replay', body: '已有正文', reasoning: '完整思考记录', reasoningActive: false };
  replay.inst.aboutToAppear();
  assert.equal(replay.inst.hasReasoning, true);
  assert.equal(replay.inst.liveReasonOpen, false, '回放已结束思考不默认展开');
  assert.equal(replay.inst.liveReasoning, '');
  assert.equal(replay.inst.liveBody, '已有正文');
  assert.equal(replay.inst.showsLive(), true);
  assert.equal(replay.animations.length, 0, '未显示预览时结束不触发起始动画');
  const replayGrow = replay.inst.growCount;
  replay.inst.toggleReasoning();
  assert.equal(replay.opened.length, 1, '正输出正文时点击思考应打开浮窗');
  assert.deepEqual(replay.opened[0], { text: '完整思考记录', session: 'A', hostKey: 'H:1' });
  assert.equal(replay.inst.liveReasonOpen, false, '回放结束后点击不得原地展开');
  assert.equal(replay.inst.liveReasoning, '');
  assert.equal(replay.inst.growCount, replayGrow);
  assert.equal(replay.animations.length, 0);

  // 结束事件在宽限期先自动收起；清理后的过期 finish 不得恢复或改写状态。
  const stopped = fixture(text);
  stopped.hub.current = { sessionId: 'A', attemptId: 'att-stop', body: '', reasoning: '结束前思考' };
  stopped.inst.aboutToAppear();
  assert.equal(stopped.inst.liveReasonOpen, true);
  assert.equal(stopped.animations.length, 0);
  stopped.watches[0].listener(undefined);
  assert.equal(stopped.inst.liveReasonOpen, false, '结束事件在宽限期内先自动收起');
  assert.equal(stopped.inst.hasReasoning, true, '宽限期保留已完成思考入口');
  assert.equal(stopped.animations.length, 1, '结束事件触发一次收起动画');
  assert.equal(stopped.inst.reasonCollapseActive, true);
  assert.equal(stopped.timers.size, 1);
  const stoppedFinish = stopped.animations[0].options.onFinish;
  stopped.inst.toggleReasoning();
  assert.equal(stopped.opened.length, 1, '宽限期内点击打开完整思考浮窗');
  assert.deepEqual(stopped.opened[0], { text: '结束前思考', session: 'A', hostKey: 'H:1' });
  assert.equal(stopped.inst.liveReasonOpen, false);
  assert.equal(stopped.animations.length, 1);
  stopped.tick();
  assert.equal(stopped.inst.showsLive(), false);
  assert.equal(stopped.inst.hasReasoning, false);
  assert.equal(stopped.inst.liveReasoning, '');
  assert.equal(stopped.inst.reasonCollapseActive, false);
  stoppedFinish();
  assert.equal(stopped.inst.liveReasoning, '', '清理后的过期 finish 不得恢复或改写状态');
  assert.equal(stopped.inst.reasonCollapseActive, false);
  assert.equal(stopped.inst.liveReasonOpen, false);
  assert.equal(stopped.inst.hasReasoning, false);
  assert.equal(stopped.inst.showsLive(), false);

  // 思考中切换：原位收起/展开完整思考不打开浮窗；结束时正在显示的预览仍只收起一次。
  const think = fixture(text);
  think.hub.current = { sessionId: 'A', attemptId: 'att-think', body: '', reasoning: '只思考\n继续' };
  think.inst.aboutToAppear();
  assert.equal(think.inst.liveReasonOpen, true);
  assert.equal(think.inst.liveReasoning, '只思考\n继续');
  assert.equal(think.inst.reasoningActive, true);
  const thinkGrow = think.inst.growCount;
  think.inst.toggleReasoning();
  assert.equal(think.inst.liveReasonOpen, false, '思考中可手动收起');
  assert.equal(think.inst.liveReasonFull, false);
  assert.equal(think.inst.liveReasoning, '');
  assert.equal(think.opened.length, 0, '思考中收起不打开浮窗');
  assert.equal(think.animations.length, 0, '思考中手动收起不播放结束动画');
  assert.ok(think.inst.growCount > thinkGrow, '思考中切换手动收起触发行高变化');
  think.watches[0].listener({ sessionId: 'A', attemptId: 'att-think', body: '', reasoning: '只思考\n继续\n完成' });
  assert.equal(think.inst.liveReasonOpen, false, '手动收起后思考增长不得自动展开');
  assert.equal(think.inst.liveReasoning, '');
  think.inst.toggleReasoning();
  assert.equal(think.inst.liveReasonOpen, true, '思考中可重新原位展开');
  assert.equal(think.inst.liveReasonFull, true);
  assert.equal(think.inst.liveReasoning, '只思考\n继续\n完成', '思考中展开显示完整思考内容');
  assert.equal(think.opened.length, 0, '思考中展开不打开浮窗');
  assert.equal(think.animations.length, 0);
  assert.equal(think.scrollEdges.at(-1), 'bottom', '思考中展开回到底部');
  assert.equal(think.inst.liveReasonFollow, true);
  think.watches[0].listener({ sessionId: 'A', attemptId: 'att-think', body: '', reasoning: '只思考\n继续\n完成\n更多' });
  assert.equal(think.inst.liveReasonOpen, true);
  assert.equal(think.inst.liveReasoning, '只思考\n继续\n完成\n更多', '思考中展开时持续更新完整文本');
  assert.equal(think.scrollEdges.at(-1), 'bottom', '思考中展开持续跟随底部');
  think.watches[0].listener(undefined);
  assert.equal(think.inst.liveReasonOpen, false, '思考结束收起预览');
  assert.ok(think.inst.liveReasoning.length > 0, '收起动画期间保留当前预览');
  assert.equal(think.animations.length, 1, '思考结束仅一次收起动画');
  assert.equal(think.timers.size, 1);
  think.animations[0].options.onFinish();
  assert.equal(think.inst.liveReasoning, '', '思考结束收起完成后清理预览');
  assert.equal(think.inst.hasReasoning, true, '宽限期保留完整思考入口');
  think.inst.toggleReasoning();
  assert.equal(think.opened.length, 1, '思考结束点击使用浮窗完整文本');
  assert.deepEqual(think.opened[0], { text: '只思考\n继续\n完成\n更多', session: 'A', hostKey: 'H:1' });
  assert.equal(think.inst.liveReasonOpen, false);
  assert.equal(think.inst.liveReasoning, '');
  assert.equal(think.animations.length, 1);
  think.tick();
  assert.equal(think.inst.showsLive(), false);
  assert.equal(think.inst.hasReasoning, false);

  // 思考中已手动收起（未显示预览）时结束不播放收起动画。
  const hiddenEnd = fixture(text);
  hiddenEnd.hub.current = { sessionId: 'A', attemptId: 'att-hidden', body: '', reasoning: '隐藏后结束' };
  hiddenEnd.inst.aboutToAppear();
  hiddenEnd.inst.toggleReasoning();
  assert.equal(hiddenEnd.inst.liveReasonOpen, false);
  hiddenEnd.watches[0].listener({ sessionId: 'A', attemptId: 'att-hidden', body: '', reasoning: '隐藏后结束', reasoningActive: false });
  assert.equal(hiddenEnd.inst.liveReasonOpen, false);
  assert.equal(hiddenEnd.inst.reasonCollapseActive, false);
  assert.equal(hiddenEnd.animations.length, 0, '未显示的预览结束时不做收起动画');
  assert.equal(hiddenEnd.inst.hasReasoning, true);
  hiddenEnd.inst.toggleReasoning();
  assert.equal(hiddenEnd.opened.length, 1, '未显示预览的结束思考点击仍打开浮窗');
  assert.deepEqual(hiddenEnd.opened[0], { text: '隐藏后结束', session: 'A', hostKey: 'H:1' });
  assert.equal(hiddenEnd.inst.liveReasonOpen, false, '结束后点击不原地展开');
  assert.equal(hiddenEnd.inst.liveReasoning, '');
  assert.equal(hiddenEnd.animations.length, 0);

  // 收起动画比例同时驱动高度/透明度；过期 finish 在取消或新一轮思考后必须无效。
  const anim = fixture(text, { bodySize: 15 });
  anim.hub.current = { sessionId: 'A', attemptId: 'att-anim', body: '', reasoning: '第一行\n第二行\n第三行\n第四行\n第五行', reasoningActive: true };
  anim.inst.aboutToAppear();
  assert.equal(anim.inst.liveReasonOpen, true);
  assert.equal(anim.animations.length, 0);
  const baseHeight = anim.inst.reasoningViewportHeight();
  assert.equal(anim.inst.reasonPreviewOpacity(), 1);
  assert.equal(anim.inst.reasonPreviewHeight(), baseHeight);
  anim.watches[0].listener({ sessionId: 'A', attemptId: 'att-anim', body: '', reasoning: '第一行\n第二行\n第三行\n第四行\n第五行', reasoningActive: false });
  assert.equal(anim.animations.length, 1, '思考结束仅一次 animateTo');
  const firstAnim = anim.animations[0];
  assert.equal(firstAnim.options.duration, anim.constants.REASON_COLLAPSE_MS, '收起动画时长');
  assert.equal(firstAnim.options.curve, anim.curve.EaseOut, '收起动画缓出曲线');
  assert.equal(typeof firstAnim.options.onFinish, 'function');
  assert.equal(anim.inst.liveReasonOpen, false);
  assert.equal(anim.inst.reasonCollapseActive, true);
  assert.equal(anim.inst.reasonCollapseScale, 0);
  anim.inst.reasonCollapseScale = 0.5;
  assert.equal(anim.inst.reasonPreviewOpacity(), 0.5, '透明度随收起比例从 1 到 0');
  assert.equal(anim.inst.reasonPreviewHeight(), baseHeight * 0.5, '容器高度与透明度同步收缩');
  anim.inst.reasonCollapseScale = 1;
  assert.equal(anim.inst.reasonPreviewOpacity(), 1);
  assert.equal(anim.inst.reasonPreviewHeight(), baseHeight);
  anim.inst.reasonCollapseScale = 0.25;
  assert.equal(anim.inst.reasonPreviewOpacity(), 0.25);
  assert.equal(anim.inst.reasonPreviewHeight(), baseHeight * 0.25);
  firstAnim.options.onFinish();
  assert.equal(anim.inst.reasonCollapseActive, false);
  assert.equal(anim.inst.reasonCollapseScale, 1);
  assert.equal(anim.inst.liveReasoning, '');
  assert.equal(anim.inst.reasonPreviewOpacity(), 1);
  assert.equal(anim.inst.reasonPreviewHeight(), baseHeight);
  anim.watches[0].listener({ sessionId: 'A', attemptId: 'att-anim-2', body: '', reasoning: '新一轮完整思考', reasoningActive: true });
  assert.equal(anim.inst.liveReasonOpen, true);
  assert.equal(anim.inst.liveReasoning, '新一轮完整思考');
  assert.equal(anim.animations.length, 1);
  anim.watches[0].listener({ sessionId: 'A', attemptId: 'att-anim-2', body: '', reasoning: '新一轮完整思考', reasoningActive: false });
  assert.equal(anim.animations.length, 2, '第二次思考结束触发一次新动画');
  const staleFinish = anim.animations[1].options.onFinish;
  assert.equal(anim.inst.liveReasonOpen, false);
  assert.equal(anim.inst.reasonCollapseActive, true);
  anim.watches[0].listener({ sessionId: 'A', attemptId: 'att-anim-3', body: '', reasoning: '更新思考仍在', reasoningActive: true });
  assert.equal(anim.inst.liveReasonOpen, true, '新思考重新显示预览');
  assert.equal(anim.inst.liveReasoning, '更新思考仍在');
  assert.equal(anim.inst.reasonCollapseActive, false, '切换轮次取消旧收起动画');
  assert.equal(anim.inst.reasonCollapseScale, 1);
  assert.equal(anim.inst.reasonPreviewOpacity(), 1);
  assert.equal(anim.inst.reasonPreviewHeight(), baseHeight);
  assert.equal(anim.animations.length, 2, '新一轮思考不产生动画');
  staleFinish();
  assert.equal(anim.inst.liveReasoning, '更新思考仍在', '过期 finish 不得清空新一轮思考预览');
  assert.equal(anim.inst.liveReasonOpen, true, '过期 finish 不得收起新一轮预览');
  assert.equal(anim.inst.reasonCollapseActive, false);
  assert.equal(anim.inst.reasonCollapseScale, 1);
  assert.equal(anim.inst.reasonPreviewOpacity(), 1);
  assert.equal(anim.inst.reasonPreviewHeight(), baseHeight);
  assert.equal(anim.inst.hasReasoning, true);
  assert.equal(anim.animations.length, 2);

  const durable = fixture(text);
  durable.hub.current = { sessionId: 'A', attemptId: 'att-done', body: '', reasoning: '完整思考' };
  durable.inst.aboutToAppear();
  assert.equal(durable.inst.liveReasonOpen, true);
  durable.inst.durableReasoning = '完整思考';
  durable.inst.onDurableChanged();
  assert.equal(durable.inst.showsLive(), false, '官方思考落盘后立即卸下流式面板');
  assert.equal(durable.inst.hasReasoning, false);
  assert.equal(durable.inst.liveReasonOpen, false);
  assert.equal(durable.inst.liveReasoning, '');
  assert.equal(durable.inst.reasonCollapseActive, false);
  assert.equal(durable.animations.length, 0, '落盘让位不触发收起动画');

  // 不串上下轮：新一轮重置展开/正文/手动状态，迟到旧订阅不得写入。
  const turn = fixture(text);
  turn.hub.current = { sessionId: 'A', attemptId: 'att-1', body: '第一轮正文', reasoning: '第一轮思考' };
  turn.inst.aboutToAppear();
  assert.equal(turn.inst.liveReasonOpen, false, '已有正文的结束思考不默认展开');
  assert.equal(turn.inst.liveReasoning, '');
  assert.equal(turn.animations.length, 0);
  turn.inst.toggleReasoning();
  assert.equal(turn.opened.length, 1, '第一轮结束点击打开浮窗');
  assert.deepEqual(turn.opened[0], { text: '第一轮思考', session: 'A', hostKey: 'H:1' });
  assert.equal(turn.inst.liveReasonOpen, false);
  assert.equal(turn.inst.liveReasoning, '');
  const turnListener = turn.watches[0].listener;
  turnListener({ sessionId: 'A', attemptId: 'att-2', body: '', reasoning: '第二轮思考' });
  assert.equal(turn.inst.liveAttempt, 'att-2');
  assert.equal(turn.inst.liveBody, '', '新一轮仅思考时不得残留上一轮正文');
  assert.equal(turn.inst.hasReasoning, true);
  assert.equal(turn.inst.liveReasonOpen, true, '新一轮思考恢复默认展开');
  assert.equal(turn.inst.liveReasoning, '第二轮思考', '新一轮不得显示上一轮思考');
  assert.equal(turn.inst.reasoningActive, true);
  assert.equal(turn.animations.length, 0, '新一轮思考不触发收起动画');
  turnListener({ sessionId: 'A', attemptId: 'att-2', body: '第二轮正文', reasoning: '第二轮思考' });
  assert.equal(turn.inst.liveBody, '第二轮正文');
  assert.equal(turn.inst.liveReasonOpen, false, '新一轮正文开始自动收起');
  assert.equal(turn.animations.length, 1, '新一轮正文开始仅一次收起动画');
  turn.animations[0].options.onFinish();
  assert.equal(turn.inst.liveReasoning, '');
  turnListener({ sessionId: 'A', attemptId: 'att-3', body: '第三轮正文', reasoning: '' });
  assert.equal(turn.inst.liveAttempt, 'att-3');
  assert.equal(turn.inst.liveBody, '第三轮正文');
  assert.equal(turn.inst.hasReasoning, false, '新一轮无思考时不得沿用上一轮思考');
  assert.equal(turn.inst.liveReasoning, '');
  assert.equal(turn.inst.liveReasonOpen, false);
  assert.equal(turn.inst.reasoningActive, false);
  assert.equal(turn.animations.length, 1, '无思考轮次不触发收起动画');
  turn.inst.sessionId = 'B';
  turn.hub.current = undefined;
  turn.inst.onContextChanged();
  assert.equal(turn.watches[0].unsubscribed, true, '切换会话退订旧订阅');
  turnListener({ sessionId: 'A', attemptId: 'att-3', body: '旧轮迟到', reasoning: '旧轮迟到思考' });
  assert.equal(turn.inst.showsLive(), false, '切换会话后旧订阅迟到帧不得写入');
  assert.equal(turn.inst.liveBody, '');
  assert.equal(turn.inst.liveReasoning, '');
  assert.equal(turn.inst.liveAttempt, '');

  // 不同字号：最小字号钳制、行高与四行高度随字号变化且保持一致内边距。
  const paddings = [];
  let previousHeight = 0;
  let previousLine = 0;
  for (const bodySize of [12, 13, 14, 15, 18, 24]) {
    const sized = fixture(text, { bodySize });
    const font = sized.inst.reasoningFontSize();
    const line = sized.inst.reasoningLineHeight();
    assert.equal(font, Math.max(11, bodySize - 3), '思考字号应随正文配置并钳制下限');
    assert.equal(line, font + 6, '思考行高应由字号推导');
    const { height } = heightInfo(text, sized.inst);
    assert.ok(height >= line * 4 - 0.001 && height < line * 5, '最多显示四行高度 ' + bodySize);
    assert.equal(height, sized.inst.reasonPreviewHeight(), '未收起时预览高度等于四行视口');
    assert.equal(sized.inst.reasonPreviewOpacity(), 1, '未收起时预览透明度为 1');
    paddings.push(height - line * 4);
    if (line > previousLine) {
      assert.ok(height > previousHeight, '字号增大时思考高度必须增大');
    }
    if (line === previousLine) {
      assert.equal(height, previousHeight, '相同字号高度必须一致');
    }
    previousHeight = height;
    previousLine = line;
  }
  assert.ok(Math.max(...paddings) - Math.min(...paddings) < 0.01, '不同字号仅四行高度变化，内边距固定');
  assert.ok(paddings[0] >= 0 && paddings[0] <= 16, '四行高度只允许固定内边距');
}

function replaceOnce(text, pattern, replacement, label) {
  const next = text.replace(pattern, replacement);
  assert.notEqual(next, text, '自测变异未命中：' + label);
  return next;
}

function mutateFourLines(text) {
  const constant = /(const\s+\w*(?:REASON|THINK)\w*\s*:\s*number\s*=\s*)4\b/i;
  if (constant.test(text)) return replaceOnce(text, constant, (_whole, prefix) => prefix + '3', '4行常量');
  return replaceOnce(text, /(reasoningLineHeight\s*\(\s*\)[^;\n]*\*\s*)4\b/, (_whole, prefix) => prefix + '3', '4行高度');
}

function mutateAutoCollapse(text) {
  return replaceOnce(text, /(collapseAfterBody\s*=\s*)this\.liveReasonOpen\s*;/, '$1false;', '正文开始自动收起');
}

function mutateHeight(text) {
  let next = replaceOnce(text, /\.height\(\s*this\.reasonPreviewHeight\(\)\s*\)/, '.height(120)', '动态预览高度');
  next = replaceOnce(next, /\.constraintSize\(\{\s*maxHeight:\s*this\.reasoningViewportHeight\(\)\s*\}\)/, '.constraintSize({ maxHeight: 120 })', '动态限高');
  return next;
}

const panelSource = read(sourcePath);
verify(panelSource);

if (process.argv.includes('--self-test')) {
  const mutants = [
    ['四行上限', mutateFourLines],
    ['默认展开', text => replaceOnce(text, /this\.liveReasonOpen\s*=\s*true;/, 'this.liveReasonOpen = false;', '默认展开')],
    ['正文自动收起', mutateAutoCollapse],
    ['手动展开恢复正文', text => replaceOnce(text,
      /this\.liveReasoning\s*=\s*next\s*\?\s*this\.latestReasoning\s*:\s*'';/,
      "this.liveReasoning = '';", '手动展开')],
    ['滚底动作', text => replaceOnce(text, /scrollEdge\(\s*Edge\.Bottom\s*\)/g, 'scrollEdge(Edge.Top)', '滚底')],
    ['动态限高', mutateHeight],
    ['字号钳制', text => replaceOnce(text, /size\s*<\s*11\s*\?\s*11\s*:\s*size/, 'size < 1 ? 1 : size', '字号钳制')],
    ['换轮清空正文', text => replaceOnce(text,
      /if\s*\(this\.liveBody\.length\s*>\s*0\)\s*\{\s*this\.liveBody\s*=\s*'';\s*\}/,
      "if (false) { this.liveBody = ''; }", '换轮清空正文')],
    ['收起动画 onFinish', text => replaceOnce(text,
      /this\.finishReasonCollapse\(token\);/,
      '/* finish disabled */;', '收起动画收尾')],
    ['过期 finish 令牌', text => replaceOnce(text,
      /if\s*\(\s*token\s*!==\s*this\.reasonCollapseToken\s*\|\|\s*!this\.reasonCollapseActive\s*\)\s*\{/,
      'if (false) {', '过期 finish 校验')],
    ['结束点击完整思考', text => replaceOnce(text,
      /this\.onOpenReasoning\(\s*full\s*,\s*this\.sessionId\s*,\s*this\.hostKey\s*\)\s*;/,
      "this.onOpenReasoning('', this.sessionId, this.hostKey);", '结束点击完整思考')],
    ['预览透明度收起', text => replaceOnce(text,
      /\.opacity\(\s*this\.reasonPreviewOpacity\(\)\s*\)/,
      '.opacity(1)', '预览透明度收起')],
    ['预览高度收起', text => replaceOnce(text,
      /\.height\(\s*this\.reasonPreviewHeight\(\)\s*\)/,
      '.height(this.reasoningViewportHeight())', '预览高度收起')]
  ];
  for (const [label, mutate] of mutants) {
    const mutant = mutate(panelSource);
    assert.notEqual(mutant, panelSource, '自测变异无效：' + label);
    assert.throws(() => verify(mutant), assert.AssertionError, '未检出回归：' + label);
  }
}

console.log('PASS 实时思考面板：四行预览滚动、结束仅一次收起动画（高度/透明度）、过期 finish 失效、思考中切换、结束点击 onOpenReasoning 完整文本不原地展开、不串上下轮');
