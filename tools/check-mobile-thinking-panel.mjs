#!/usr/bin/env node
/** 验证 MobileLiveAssistant 思考面板：默认展开四行、按字号限高、内部滚底、正文后自动收起并可手动重看。 */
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
    getUIContext: () => ({
      postFrameCallback(frame) {
        const id = ++serial;
        timers.set(id, { fn: () => frame.onFrame ? frame.onFrame(0) : frame(0), ms: 0 });
      },
      animateTo(_options, action) { if (typeof action === 'function') action(); },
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
  return { inst, hub, watches, timers, tick, scrollEdges, scroller, blocks };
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
  assert.match(text, /scrollEdge\(\s*Edge\.Bottom\s*\)/, '思考内部滚动必须滚到底部显示末尾');
  const maxFour = /^const\s+\w*(?:REASON|THINK)\w*\s*:\s*number\s*=\s*4\s*;/im.test(text)
    || /(?:reasoningLineHeight\(\)|lineHeight)[^;\n]*\*\s*4\b/.test(text);
  assert.ok(maxFour, '思考面板必须按最多 4 行限制高度');
  const scrollEntries = scrollEntryMethods(blocks);
  const entryPattern = scrollEntries.size > 0
    ? [...scrollEntries].map(name => 'this\\.' + name + '\\s*\\(').join('|') + '|scrollEdge\\(\\s*Edge\\.Bottom\\s*\\)'
    : 'scrollEdge\\(\\s*Edge\\.Bottom\\s*\\)';
  const areaWired = new RegExp('\\.(?:onAreaChange|onSizeChange)\\([\\s\\S]{0,1600}?(?:' + entryPattern + ')').test(text);

  // 思考默认展开：仅思考帧显示正文，增长期间保持展开且末尾滚动可触发。
  const live = fixture(text, { bodySize: 17 });
  live.hub.current = { sessionId: 'A', attemptId: 'att-1', body: '', reasoning: '第一段' };
  live.inst.aboutToAppear();
  assert.equal(live.watches.length, 1);
  assert.equal(live.inst.hasReasoning, true);
  assert.equal(live.inst.liveReasonOpen, true, '仅思考流式到达时默认展开');
  assert.equal(live.inst.liveReasoning, '第一段', '默认展开显示当前思考');
  assert.equal(live.inst.showsLive(), true);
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

  const foldedAfterBody = '第一段\n第二段\n第三段\n最终思考';
  listener({ sessionId: 'A', attemptId: 'att-1', body: '正文开始', reasoning: foldedAfterBody });
  assert.equal(live.inst.liveBody, '正文开始');
  assert.equal(live.inst.liveReasonOpen, false, '正文开始后思考自动收起');
  assert.equal(live.inst.hasReasoning, true, '收起思考后入口仍保留');
  listener({ sessionId: 'A', attemptId: 'att-1', body: '正文继续', reasoning: foldedAfterBody });
  assert.equal(live.inst.liveReasonOpen, false, '正文继续时保持收起');
  live.inst.toggleReasoning();
  assert.equal(live.inst.liveReasonOpen, true, '正文开始后可手动展开重看');
  assert.equal(live.inst.liveReasoning, foldedAfterBody, '手动展开恢复完整思考正文');
  listener({ sessionId: 'A', attemptId: 'att-1', body: '正文继续更多', reasoning: foldedAfterBody });
  assert.equal(live.inst.liveReasonOpen, true, '手动展开后正文增长不得再次收起');
  listener({ sessionId: 'A', attemptId: 'att-1', body: '正文继续更多', reasoning: foldedAfterBody + '\n结尾' });
  assert.equal(live.inst.liveReasonOpen, true);
  assert.equal(live.inst.liveReasoning, foldedAfterBody + '\n结尾', '手动展开时思考继续更新到末尾');
  live.inst.toggleReasoning();
  assert.equal(live.inst.liveReasonOpen, false, '可手动收起');
  listener({ sessionId: 'A', attemptId: 'att-1', body: '正文结束', reasoning: foldedAfterBody + '\n结尾' });
  assert.equal(live.inst.liveReasonOpen, false, '手动收起后正文增长不再自动展开');
  assert.equal(live.inst.liveBody, '正文结束');
  listener(undefined);
  assert.equal(live.timers.size, 1, '流式结束但官方未落盘时进入宽限清理');
  assert.equal([...live.timers.values()][0].ms, 400);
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

  // 思考结束（结束事件或 reasoningActive 转 false）自动收起；手动展开后保留完整内容。
  const ended = fixture(text);
  ended.hub.current = { sessionId: 'A', attemptId: 'att-end', body: '', reasoning: '思考A\n思考B', reasoningActive: true };
  ended.inst.aboutToAppear();
  assert.equal(ended.inst.liveReasonOpen, true);
  ended.watches[0].listener({ sessionId: 'A', attemptId: 'att-end', body: '', reasoning: '思考A\n思考B', reasoningActive: false });
  assert.equal(ended.inst.liveReasonOpen, false, '思考结束自动收起');
  assert.equal(ended.inst.hasReasoning, true);
  ended.inst.toggleReasoning();
  assert.equal(ended.inst.liveReasonOpen, true, '思考结束后可手动展开重看');
  assert.equal(ended.inst.liveReasoning, '思考A\n思考B', '思考结束后手动展开显示完整内容');
  ended.watches[0].listener({ sessionId: 'A', attemptId: 'att-end', body: '正文开始', reasoning: '思考A\n思考B', reasoningActive: false });
  assert.equal(ended.inst.liveReasonOpen, true, '思考结束手动展开后正文开始不再强制收起');
  ended.inst.toggleReasoning();
  assert.equal(ended.inst.liveReasonOpen, false);

  const stopped = fixture(text);
  stopped.hub.current = { sessionId: 'A', attemptId: 'att-stop', body: '', reasoning: '结束前思考' };
  stopped.inst.aboutToAppear();
  assert.equal(stopped.inst.liveReasonOpen, true);
  stopped.watches[0].listener(undefined);
  assert.equal(stopped.inst.liveReasonOpen, false, '结束事件在宽限期内先自动收起');
  assert.equal(stopped.inst.hasReasoning, true, '宽限期保留已完成思考入口');
  assert.equal(stopped.timers.size, 1);
  stopped.tick();
  assert.equal(stopped.inst.showsLive(), false);

  // 手动收起后思考增长不擅自重新展开；手动展开在宽限期保留。
  const think = fixture(text);
  think.hub.current = { sessionId: 'A', attemptId: 'att-think', body: '', reasoning: '只思考\n继续' };
  think.inst.aboutToAppear();
  assert.equal(think.inst.liveReasonOpen, true);
  think.inst.toggleReasoning();
  assert.equal(think.inst.liveReasonOpen, false, '思考中可手动收起');
  think.watches[0].listener({ sessionId: 'A', attemptId: 'att-think', body: '', reasoning: '只思考\n继续\n完成' });
  assert.equal(think.inst.liveReasonOpen, false, '手动收起后思考增长不得自动展开');
  think.inst.toggleReasoning();
  assert.equal(think.inst.liveReasonOpen, true);
  assert.equal(think.inst.liveReasoning, '只思考\n继续\n完成', '手动展开仍显示完整内容');
  think.watches[0].listener(undefined);
  assert.equal(think.inst.liveReasonOpen, true, '宽限期内手动展开状态不被结束事件覆盖');
  assert.equal(think.timers.size, 1);
  think.tick();
  assert.equal(think.inst.showsLive(), false);

  const durable = fixture(text);
  durable.hub.current = { sessionId: 'A', attemptId: 'att-done', body: '', reasoning: '完整思考' };
  durable.inst.aboutToAppear();
  assert.equal(durable.inst.liveReasonOpen, true);
  durable.inst.durableReasoning = '完整思考';
  durable.inst.onDurableChanged();
  assert.equal(durable.inst.showsLive(), false, '官方思考落盘后立即卸下流式面板');
  assert.equal(durable.inst.hasReasoning, false);
  assert.equal(durable.inst.liveReasonOpen, false);

  // 不串上下轮：新一轮重置展开/正文/手动状态，迟到旧订阅不得写入。
  const turn = fixture(text);
  turn.hub.current = { sessionId: 'A', attemptId: 'att-1', body: '第一轮正文', reasoning: '第一轮思考' };
  turn.inst.aboutToAppear();
  assert.equal(turn.inst.liveReasonOpen, false);
  turn.inst.toggleReasoning();
  assert.equal(turn.inst.liveReasonOpen, true);
  const turnListener = turn.watches[0].listener;
  turnListener({ sessionId: 'A', attemptId: 'att-2', body: '', reasoning: '第二轮思考' });
  assert.equal(turn.inst.liveAttempt, 'att-2');
  assert.equal(turn.inst.liveBody, '', '新一轮仅思考时不得残留上一轮正文');
  assert.equal(turn.inst.hasReasoning, true);
  assert.equal(turn.inst.liveReasonOpen, true, '新一轮思考恢复默认展开');
  assert.equal(turn.inst.liveReasoning, '第二轮思考', '新一轮不得显示上一轮思考');
  turnListener({ sessionId: 'A', attemptId: 'att-2', body: '第二轮正文', reasoning: '第二轮思考' });
  assert.equal(turn.inst.liveReasonOpen, false, '新一轮正文开始自动收起');
  turnListener({ sessionId: 'A', attemptId: 'att-3', body: '第三轮正文', reasoning: '' });
  assert.equal(turn.inst.liveAttempt, 'att-3');
  assert.equal(turn.inst.liveBody, '第三轮正文');
  assert.equal(turn.inst.hasReasoning, false, '新一轮无思考时不得沿用上一轮思考');
  assert.equal(turn.inst.liveReasoning, '');
  assert.equal(turn.inst.liveReasonOpen, false);
  turn.inst.sessionId = 'B';
  turn.hub.current = undefined;
  turn.inst.onContextChanged();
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
  const patterns = [
    /(body(?:Started|Began)[\s\S]{0,600}?liveReasonOpen\s*=\s*)false/,
    /([^{};]*liveBody[^{};]{0,160}\{[^{}]{0,300}?liveReasonOpen\s*=\s*)false/,
    /(this\.liveBody\s*!==\s*body[\s\S]{0,500}?liveReasonOpen\s*=\s*)false/
  ];
  for (const pattern of patterns) {
    if (pattern.test(text)) return text.replace(pattern, '$1true');
  }
  assert.fail('自测变异未命中：正文开始自动收起');
}

function mutateHeight(text) {
  if (/\.height\(\s*this\.\w+\(\)\s*\)/.test(text)) {
    return replaceOnce(text, /\.height\(\s*this\.\w+\(\)\s*\)/, '.height(120)', '动态限高');
  }
  return replaceOnce(text, /\.constraintSize\(\{\s*maxHeight:\s*[^}]+?\s*\}\)/, '.constraintSize({ maxHeight: 120 })', '动态限高');
}

const panelSource = read(sourcePath);
verify(panelSource);

if (process.argv.includes('--self-test')) {
  const mutants = [
    ['四行上限', mutateFourLines],
    ['默认展开', text => replaceOnce(text, /this\.liveReasonOpen\s*=\s*true;/, 'this.liveReasonOpen = false;', '默认展开')],
    ['正文自动收起', mutateAutoCollapse],
    ['手动展开恢复正文', text => replaceOnce(text,
      /(this\.liveReasoning\s*=\s*)next\s*\?\s*this\.latestReasoning\s*:\s*'';/,
      (_whole, prefix) => prefix + "'';", '手动展开')],
    ['滚底动作', text => replaceOnce(text, /scrollEdge\(\s*Edge\.Bottom\s*\)/g, 'scrollEdge(Edge.Top)', '滚底')],
    ['动态限高', mutateHeight],
    ['字号钳制', text => replaceOnce(text, /size\s*<\s*11\s*\?\s*11\s*:\s*size/, 'size < 1 ? 1 : size', '字号钳制')],
    ['换轮清空正文', text => replaceOnce(text,
      /if\s*\(this\.liveBody\.length\s*>\s*0\)\s*\{\s*this\.liveBody\s*=\s*'';\s*\}/,
      "if (false) { this.liveBody = ''; }", '换轮清空正文')]
  ];
  for (const [label, mutate] of mutants) {
    const mutant = mutate(panelSource);
    assert.notEqual(mutant, panelSource, '自测变异无效：' + label);
    assert.throws(() => verify(mutant), assert.AssertionError, '未检出回归：' + label);
  }
}

console.log('PASS 实时思考面板：默认展开四行、按字号限高、内部滚底、正文开始自动收起、思考结束及手动重看、不串上下轮');