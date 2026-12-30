#!/usr/bin/env node
/**
 * 手机消息页边缘渐隐门禁。
 * 只允许 ConversationView 的消息 List 与独立附件横滑 ConversationAttachmentStrip 使用系统 fadingEdge：
 * 消息 List 长度必须随浮动输入区几何（收起/展开、目标条、键盘避让、底部安全区、展开时附件条动态高度）
 * 动态计算并从现有 28vp 提高，使渐隐范围贴合浮动输入区上沿；附件横滑保留既有 18vp 渐隐。
 * 顶部不再叠加手动渐变遮罩：消息 List 向上扩展一个顶部扩展量并等量负偏移，由外层 clip(true) 裁切，
 * 再用 contentStartOffset(68 + 顶部扩展量) 等量补偿，保持内容几何、长短会话、滚动、贴底与输入框展开不变。
 * 不改标题栏、输入浮层、滚动穿透、尾部占位、贴底与键盘避让，也不接受固定 28vp、用蒙层/手工渐变替代系统 API。
 * 支持 --self-test（内存变异体必须全部判红）与 --source=<path>（校验指定副本，默认当前源码）。
 */
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

function block(source, first, end) {
  const i = source.indexOf(first);
  const j = source.indexOf(end, i);
  return i >= 0 && j > i ? source.slice(i, j + end.length) : '';
}

function stripComments(source) {
  return source.replace(/^\s*\/\/[^\n]*|\/\*[\s\S]*?\*\//gm, '');
}

function compactCode(source) {
  return stripComments(source).replace(/\s+/g, '');
}

function callArgs(compactText, callName) {
  const results = [];
  const prefix = callName + '(';
  let cursor = 0;
  while (cursor < compactText.length) {
    const start = compactText.indexOf(prefix, cursor);
    if (start < 0) break;
    let depth = 0;
    let end = start + prefix.length - 1;
    for (; end < compactText.length; end++) {
      const ch = compactText[end];
      if (ch === '(') depth++;
      else if (ch === ')') {
        depth--;
        if (depth === 0) break;
      }
    }
    if (end >= compactText.length) break;
    results.push(compactText.slice(start + prefix.length, end));
    cursor = end + 1;
  }
  return results;
}

const EXPECTED_FADE = "        .fadingEdge(true, { fadingEdgeLength: LengthMetrics.vp(this.conversationFadeLength()) })";
const ATTACHMENT_FADE = ".fadingEdge(true, { fadingEdgeLength: LengthMetrics.vp(18) })";
const FORBIDDEN_TOKENS = [
  '.mask(', '.maskShape(', '.linearGradient(', '.linearGradientBlur(', '.radialGradient(', '.sweepGradient(',
  '.backdropBlur(', '.overlay(', '.foregroundFilter(', '.backgroundFilter(', '.blendMode(',
  '.opacity(', '.foregroundBlurStyle(', '.backgroundBlurStyle('
];
const FADE_METHODS = [
  ['private imeLayoutOpen(): boolean {', 'imeLayoutOpen'],
  ['private expandedComposer(): boolean {', 'expandedComposer'],
  ['private conversationBottomInset(): number {', 'conversationBottomInset'],
  ['private conversationAttachmentStripExtra(): number {', 'conversationAttachmentStripExtra'],
  ['private conversationCardHeight(): number {', 'conversationCardHeight'],
  ['private conversationBarHeight(): number {', 'conversationBarHeight'],
  ['private conversationFadeLength(): number {', 'conversationFadeLength'],
  ['private conversationTopExtension(): number {', 'conversationTopExtension']
];
const FADE_ROOM = 14;
const ATTACHMENT_STRIP_EXTRA = 92;

function extractMethodBody(source, signature) {
  const start = source.indexOf(signature);
  if (start < 0) return '';
  const open = source.indexOf('{', start + signature.length - 1);
  if (open < 0) return '';
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    const ch = source[i];
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return source.slice(open + 1, i);
    }
  }
  return '';
}

function numericConstants(source) {
  const constants = { COMPOSER_SHADOW_TOP_ROOM: FADE_ROOM };
  for (const match of source.matchAll(/^\s*(?:export\s+)?const\s+([A-Z][A-Z0-9_]*)\s*:\s*number\s*=\s*([^;\n]+);/gm)) {
    try {
      const names = Object.keys(constants);
      const value = new Function(...names, 'return (' + match[2] + ');')(...names.map(name => constants[name]));
      if (typeof value === 'number' && Number.isFinite(value)) constants[match[1]] = value;
    } catch (error) { /* 非常量表达式不注入 */ }
  }
  return constants;
}

function stripMethodTypes(body) {
  try {
    const wrapped = stripTypeScriptTypes('function __composerMethod() {' + body + '\n}');
    const open = wrapped.indexOf('{');
    const close = wrapped.lastIndexOf('}');
    return open >= 0 && close > open ? wrapped.slice(open + 1, close) : body;
  } catch (error) {
    return body;
  }
}

function compileMethod(source, signature, name, constants) {
  const body = extractMethodBody(source, signature);
  if (!body) return null;
  try {
    const consts = constants === undefined ? {} : constants;
    const names = Object.keys(consts);
    return new Function(...names,
      'return function ' + name + '() {' + stripMethodTypes(body) + '\n};')(...names.map(key => consts[key]));
  } catch (error) {
    return null;
  }
}

function numericMethodNames(source) {
  const names = [];
  for (const match of source.matchAll(/^  private ([A-Za-z0-9_]+)\(\): number \{/gm)) names.push(match[1]);
  return names;
}

function declaredFields(source) {
  const fields = {};
  for (const match of source.matchAll(/^\s*(?:@State\s+|@StorageLink\([^)]*\)\s+|@StorageProp\([^)]*\)\s+)?private ([A-Za-z0-9_]+): (number|string|boolean) = ([^;\n]+);/gm)) {
    try {
      const value = new Function('return (' + match[3] + ');')();
      if (match[2] === 'number' && typeof value === 'number' && Number.isFinite(value)) fields[match[1]] = value;
      else if (match[2] === 'string' && typeof value === 'string') fields[match[1]] = value;
      else if (match[2] === 'boolean' && typeof value === 'boolean') fields[match[1]] = value;
    } catch (error) { /* 忽略非字面量初值 */ }
  }
  return fields;
}

let cachedCompileSource = null;
let cachedCompileData = null;

function compiledFor(source) {
  if (cachedCompileSource === source && cachedCompileData !== null) return cachedCompileData;
  const constants = numericConstants(source);
  const fns = {};
  let complete = true;
  for (const [signature, name] of FADE_METHODS) {
    const fn = compileMethod(source, signature, name, constants);
    if (!fn) {
      complete = false;
      break;
    }
    fns[name] = fn;
  }
  const extras = [];
  if (complete) {
    for (const name of numericMethodNames(source)) {
      if (fns[name] !== undefined) continue;
      const fn = compileMethod(source, '  private ' + name + '(): number {', name, constants);
      if (fn) extras.push([name, fn]);
    }
  }
  cachedCompileSource = source;
  cachedCompileData = { complete, fns, extras, fields: declaredFields(source) };
  return cachedCompileData;
}

function makeFadeState(source, options) {
  const compiled = compiledFor(source);
  if (!compiled.complete) return null;
  const fns = compiled.fns;
  const opts = options === undefined ? {} : options;
  const attachments = opts.attachments === undefined ? 0 : opts.attachments;
  const attachmentList = [];
  for (let i = 0; i < attachments; i++) attachmentList.push(i);
  const inputText = opts.inputText === undefined ? (opts.hasText === true ? 'x' : '') : opts.inputText;
  const state = {
    keyboardOpen: opts.keyboardOpen === true,
    sessionHasText: opts.hasText === true || inputText.length > 0,
    bottomInset: opts.bottomInset === undefined ? 0 : opts.bottomInset,
    goal: opts.goal === true,
    snap: { attachments: attachmentList },
    sessionInput: { text: inputText },
    editorRevision: 0,
    editorText() { return this.sessionInput.text; },
    imeLayoutOpen: fns.imeLayoutOpen,
    imeUnderlayHeight: opts.held ? 520 : 0,
    expandedComposer: fns.expandedComposer,
    goalStripHeight() { return this.goal ? 44 : 0; },
    conversationBottomInset: fns.conversationBottomInset,
    conversationAttachmentStripExtra: fns.conversationAttachmentStripExtra,
    conversationCardHeight: fns.conversationCardHeight,
    conversationBarHeight: fns.conversationBarHeight,
    conversationFadeLength: fns.conversationFadeLength,
    conversationTopExtension: fns.conversationTopExtension
  };
  for (const [name, fn] of compiled.extras) {
    if (state[name] === undefined) state[name] = fn;
  }
  for (const name of Object.keys(compiled.fields)) {
    if (state[name] === undefined) state[name] = compiled.fields[name];
  }
  if (opts.overrides !== undefined) Object.assign(state, opts.overrides);
  return state;
}

/** 行为校验渐隐长度：必须贴合浮动输入区上沿（会话栏高减阴影透明区），覆盖收起/展开、附件有无、键盘与安全区且不低于 28vp。 */
function verifyFadeGeometry(source) {
  const problems = [];
  const probe = makeFadeState(source);
  if (!probe) {
    problems.push('缺少可解析的 conversationBottomInset / conversationAttachmentStripExtra / conversationCardHeight / conversationBarHeight / conversationFadeLength / conversationTopExtension');
    return problems;
  }
  const expandedStates = [
    { keyboardOpen: false, hasText: false, attachments: 0 },
    { keyboardOpen: false, hasText: true, attachments: 0 },
    { keyboardOpen: false, hasText: false, attachments: 2 },
    { keyboardOpen: false, hasText: true, attachments: 1 },
    { keyboardOpen: true, hasText: false, attachments: 0 },
    { keyboardOpen: true, hasText: false, attachments: 1 },
    { keyboardOpen: false, held: true, hasText: false, attachments: 0 },
    { keyboardOpen: true, hasText: true, attachments: 1 }
  ];
  for (const expandedState of expandedStates) {
    for (const goal of [false, true]) {
      for (const bottomInset of [0, 18, 31, 48]) {
        const state = makeFadeState(source, {
          held: expandedState.held, keyboardOpen: expandedState.keyboardOpen,
          hasText: expandedState.hasText,
          attachments: expandedState.attachments,
          goal,
          bottomInset
        });
        const expanded = expandedState.held || expandedState.keyboardOpen || expandedState.hasText || expandedState.attachments > 0;
        const stripExtra = expanded && expandedState.attachments > 0 ? ATTACHMENT_STRIP_EXTRA : 0;
        const pillHeight = expanded ? 102 + stripExtra : 56;
        const goalHeight = goal ? 44 : 0;
        const safeInset = (expandedState.held || expandedState.keyboardOpen) ? 0 : bottomInset;
        const expectedFade = pillHeight + goalHeight + 8 + safeInset;
        const expectedBar = expectedFade + FADE_ROOM;
        const actualCard = state.conversationCardHeight();
        const actualBar = state.conversationBarHeight();
        const actualFade = state.conversationFadeLength();
        const actualTopExt = state.conversationTopExtension();
        const label = `键盘=${expandedState.keyboardOpen} 草稿=${expandedState.hasText} 附件=${expandedState.attachments} `
          + `目标=${goal} 安全区=${bottomInset}`;
        if (Math.abs(actualCard - pillHeight) > 0.001) {
          problems.push(`输入卡高度偏离既有几何（${label}）：期望 ${pillHeight}，实际 ${actualCard}`);
        }
        if (Math.abs(actualBar - expectedBar) > 0.001) {
          problems.push(`会话栏高度偏离既有几何（${label}）：期望 ${expectedBar}，实际 ${actualBar}`);
        }
        if (Math.abs(actualFade - expectedFade) > 0.001) {
          problems.push(`渐隐长度未贴合浮动输入区上沿（${label}）：期望 ${expectedFade}，实际 ${actualFade}`);
        }
        if (!(actualFade > 28)) {
          problems.push(`渐隐长度必须高于原 28vp（${label}）：实际 ${actualFade}`);
        }
        if (!(actualTopExt >= actualFade - 0.001)) {
          problems.push(`顶部扩展量必须不小于渐隐长度才能把顶部渐隐移出可视区（${label}）：扩展 ${actualTopExt}，渐隐 ${actualFade}`);
        }
      }
    }
  }
  for (const [barHeight, expectedFade] of [[10, 28], [42, 28], [43, 29], [120, 106], [216, 202]]) {
    const guard = makeFadeState(source, { overrides: { conversationBarHeight() { return barHeight; } } });
    if (!guard || Math.abs(guard.conversationFadeLength() - expectedFade) > 0.001) {
      problems.push(`渐隐长度缺少 28vp 下限保护：会话栏 ${barHeight} 时应为 ${expectedFade}`);
    }
  }
  // 顶部扩展量只随底部安全区变化，不随键盘/展开/目标/附件切换而改变，避免阅读历史时首行随输入框跳动。
  for (const bottomInset of [0, 18, 31, 48]) {
    let reference;
    for (const keyboardOpen of [false, true]) {
      for (const hasText of [false, true]) {
        for (const attachments of [0, 1, 2]) {
          for (const goal of [false, true]) {
            const state = makeFadeState(source, { keyboardOpen, hasText, attachments, goal, bottomInset });
            const ext = state.conversationTopExtension();
            if (reference === undefined) {
              reference = ext;
            } else if (Math.abs(ext - reference) > 0.001) {
              problems.push(`顶部扩展量必须在输入框展开/键盘/目标/附件切换时保持稳定（安全区=${bottomInset}）：期望恒为 ${reference}，实际 ${ext}`);
            }
            if (!(ext >= 28)) {
              problems.push(`顶部扩展量必须为正且不小于 28vp 下限（安全区=${bottomInset}）：实际 ${ext}`);
            }
          }
        }
      }
    }
  }
  // 多行输入增长：单行仍维持既有 102/56 几何，行数或高度状态增长后输入卡、会话栏与渐隐必须同步增加，且顶部扩展覆盖最大增长。
  const reserved = new Set(['keyboardOpen', 'sessionHasText', 'bottomInset', 'goal', 'snap', 'sessionInput', 'editorRevision',
    'editorText', 'imeLayoutOpen', 'imeUnderlayHeight', 'expandedComposer', 'goalStripHeight', 'conversationBottomInset',
    'conversationAttachmentStripExtra', 'conversationCardHeight', 'conversationBarHeight', 'conversationFadeLength',
    'conversationTopExtension']);
  const baseState = makeFadeState(source, { keyboardOpen: false, hasText: true, attachments: 0, goal: false, bottomInset: 0 });
  const baseCard = baseState ? baseState.conversationCardHeight() : NaN;
  const driverResults = [];
  for (const field of Object.keys(declaredFields(source))) {
    if (reserved.has(field)) continue;
    const samples = [];
    for (const value of [0, 1, 2, 3, 5, 8, 12, 20, 44, 100]) {
      const state = makeFadeState(source, { keyboardOpen: false, hasText: true, attachments: 0, goal: false, bottomInset: 0 });
      if (!state) break;
      state[field] = value;
      samples.push({ label: `${field}=${value}`, card: state.conversationCardHeight(), state, field, value });
    }
    if (samples.length > 0 && samples.some(sample => Math.abs(sample.card - baseCard) > 0.001)) {
      driverResults.push({ name: field, samples });
    }
  }
  const textSamples = [];
  for (const lines of [1, 2, 3, 5, 8, 12, 20, 40]) {
    const text = new Array(lines).fill('多行正文').join('\n');
    const state = makeFadeState(source, { keyboardOpen: false, hasText: true, attachments: 0, goal: false, bottomInset: 0, inputText: text });
    if (!state) break;
    textSamples.push({ label: `输入${lines}行`, card: state.conversationCardHeight(), state, text });
  }
  if (textSamples.length > 0 && textSamples.some(sample => Math.abs(sample.card - baseCard) > 0.001)) {
    driverResults.push({ name: '多行正文', samples: textSamples });
  }
  if (driverResults.length === 0) {
    problems.push('缺少多行输入高度增长：TextArea 行数或高度状态变化后输入卡高度必须随之增长');
  }
  for (const driver of driverResults) {
    let maxFade = 0;
    let grown = false;
    for (const sample of driver.samples) {
      const scenarios = [{ label: sample.label, state: sample.state, goal: false, bottomInset: 0 }];
      const crowded = makeFadeState(source, { keyboardOpen: false, hasText: true, attachments: 2, goal: true, bottomInset: 48 });
      if (crowded) {
        if (sample.field !== undefined) crowded[sample.field] = sample.value;
        if (sample.text !== undefined) crowded.sessionInput.text = sample.text;
        scenarios.push({ label: sample.label + ' 附件2目标安全区48', state: crowded, goal: true, bottomInset: 48 });
      }
      for (const scenario of scenarios) {
        const state = scenario.state;
        const card = state.conversationCardHeight();
        const bar = state.conversationBarHeight();
        const fade = state.conversationFadeLength();
        const topExt = state.conversationTopExtension();
        const goalHeight = scenario.goal ? 44 : 0;
        const expectedBar = card + goalHeight + FADE_ROOM + 8 + scenario.bottomInset;
        const expectedFade = Math.max(28, card + goalHeight + 8 + scenario.bottomInset);
        if (!Number.isFinite(card) || card < baseCard - 0.001) {
          problems.push(`多行增长不得低于单行输入卡基线（${driver.name} ${scenario.label}）：基线 ${baseCard}，实际 ${card}`);
        }
        if (Math.abs(card - baseCard) > 0.001) grown = true;
        if (Math.abs(bar - expectedBar) > 0.001) {
          problems.push(`多行增长时会话栏高度未同步（${driver.name} ${scenario.label}）：期望 ${expectedBar}，实际 ${bar}`);
        }
        if (Math.abs(fade - expectedFade) > 0.001) {
          problems.push(`多行增长时渐隐长度未贴合输入区上沿（${driver.name} ${scenario.label}）：期望 ${expectedFade}，实际 ${fade}`);
        }
        if (!(topExt >= fade - 0.001)) {
          problems.push(`多行增长时顶部扩展量未覆盖最大渐隐（${driver.name} ${scenario.label}）：扩展 ${topExt}，渐隐 ${fade}`);
        }
        if (fade > maxFade) maxFade = fade;
      }
    }
    if (!grown) problems.push(`多行增长未真正抬高输入卡高度：${driver.name}`);
  }
  return problems;
}
function verifyTopFadeLayout(view, attrs) {
  const problems = [];
  const compactView = compactCode(view);
  const compactAttrs = compactCode(attrs);
  const extensionValue = '${this.conversationTopExtension()}vp';

  const heights = [...compactAttrs.matchAll(/\.height\(`calc\(([^`]*)\)`\)/g)];
  const heightCalls = (compactAttrs.match(/\.height\(/g) || []).length;
  const heightExpr = heights.length === 1 ? heights[0][1] : '';
  const heightOk = heights.length === 1 && heightCalls === 1
    && (heightExpr === '100%+' + extensionValue || heightExpr === extensionValue + '+100%');
  if (!heightOk) {
    problems.push('消息 List 高度必须为 calc(100% + conversationTopExtension())，向上扩展恰好一个顶部扩展量');
  }

  const offsets = [...compactAttrs.matchAll(/\.offset\(\{([^}]*)\}\)/g)];
  let offsetOk = false;
  if (offsets.length === 1) {
    const parts = offsets[0][1].split(',').filter(part => part.length > 0);
    offsetOk = parts.length === 2 && parts.includes('x:0')
      && parts.includes('y:-this.conversationTopExtension()');
  }
  if (!offsetOk) {
    problems.push('消息 List 必须以 .offset({ x: 0, y: -conversationTopExtension() }) 等量负偏移，扩展量与偏移量必须一致');
  }

  const starts = callArgs(compactAttrs, '.contentStartOffset');
  const startExpr = starts.length === 1 ? starts[0] : '';
  const startOk = startExpr === '68+this.conversationTopExtension()'
    || startExpr === 'this.conversationTopExtension()+68';
  if (!startOk) {
    problems.push('消息 List 必须以 contentStartOffset(68 + conversationTopExtension()) 等量补偿顶部扩展，保持 68vp 标题避让与内容几何不变');
  }

  const clipCalls = compactView.match(/\.clip\([^)]*\)/g) || [];
  const clipTrueCalls = compactView.match(/\.clip\(true\)/g) || [];
  let clipOk = clipCalls.length === 1 && clipTrueCalls.length === 1 && !compactAttrs.includes('.clip(');
  if (clipOk) {
    const clipAt = compactView.indexOf('.clip(true)');
    const listEndAt = compactView.indexOf('.onScrollIndex(');
    const overlayAt = compactView.indexOf('.hitTestBehavior(HitTestMode.Transparent)');
    clipOk = listEndAt >= 0 && clipAt > listEndAt && clipAt < overlayAt;
    if (clipOk) {
      const closeAt = compactView.lastIndexOf('}', clipAt);
      const chain = closeAt >= 0 ? compactView.slice(closeAt + 1, clipAt) : '';
      clipOk = chain.includes(".width('100%')") && chain.includes(".height('100%')")
        && !chain.includes('{') && !chain.includes('}');
    }
  }
  if (!clipOk) {
    problems.push('ConversationView 外层内容容器必须以唯一 clip(true) 裁切列表向上扩展的渐隐区，不得挂在列表自身或移到输入浮层之后');
  }
  return problems;
}

export function judge(source) {
  const problems = [];
  const require = (condition, message) => {
    if (!condition) problems.push(message);
  };

  const view = block(source, '  ConversationView() {', '\n  }');
  const destination = block(source, '  ConversationDestination(_name: string, _params: Object) {', '\n  }');
  const composer = block(source, '  ConversationComposer() {', '\n  }');
  const surface = block(source, '  ConversationBarSurface() {', '\n  }');
  if (!view || !destination || !composer || !surface) {
    problems.push('缺少 ConversationView / ConversationDestination / ConversationComposer / ConversationBarSurface');
    return problems;
  }

  // 1. 消息 List 本体、LazyForEach 与尾部输入浮层占位保持原样。
  const listHeader = '        List({ space: 14, scroller: this.detailScroller, initialIndex: this.conversationRowSource.totalCount() }) {';
  const listStart = view.indexOf(listHeader);
  const listEnd = view.indexOf('\n      }\n', listStart);
  if (listStart < 0 || listEnd < listStart) {
    problems.push('ConversationView 消息 List 结构被改写（必须保留 space:14、detailScroller 与 initialIndex 尾部定位）');
    return problems;
  }
  const list = view.slice(listStart, listEnd);
  require(/LazyForEach\(this\.conversationRowSource, \(row: ConversationRow\) => \{/.test(list)
    && list.includes('this.ConversationRowItem(row)')
    && list.includes('}, (row: ConversationRow) => row.key)'),
    '消息列表必须继续用 LazyForEach 按 row.key 渲染');
  require(/ListItem\(\) \{\s*Column\(\) \{\s*MobileLiveAssistant\(\{[\s\S]*?\}\)\s*Column\(\)\s*\.width\('100%'\)\s*\.height\(this\.detailComposerContentHeight\(\) \+ 12\)\s*\}\s*\.width\('100%'\)\s*\}/.test(list)
    && list.includes('hub: this.hub,')
    && list.includes('sessionId: this.snap.selectedSessionId,')
    && list.includes('hostKey: `${this.activeHostId}:${this.connectGeneration}`,')
    && list.includes('visible: this.active && this.appForegroundActive && this.detailOpen,')
    && list.includes('durableBody: this.liveDurableTailBody(),')
    && list.includes('durableReasoning: this.liveDurableTailReasoning(),')
    && list.includes('onGrow: this.liveAssistantGrow')
    && list.includes('onOpenReasoning: this.liveReasoningOpen'),
    '尾部输入浮层留白占位必须保留 detailComposerContentHeight() + 12，并挂载绑定当前会话、可见态与增长/思考浮窗回调的 MobileLiveAssistant 实时占位');
  require(list.includes('onOpenReasoning: this.liveReasoningOpen')
    && source.includes('private liveReasoningOpen: (text: string, session: string, hostKey: string) => void =')
    && source.includes('(text: string, session: string, hostKey: string): void => { this.openReasoningPreview(text, session, hostKey); };')
    && source.includes('private openConversationReasoning(entry: ConversationEntry): void {')
    && source.includes("if (entry.role !== 'assistant' || !this.cachedEntries.includes(entry)) { return; }")
    && source.includes('this.openReasoningPreview(entry.reasoning, this.composerSession, this.liveHostKey());')
    && source.includes('.onClick(() => { this.openConversationReasoning(entry); })')
    && source.includes("} else if (this.sheet === 'reasoningPreview' && this.reasoningPreviewCurrent(this.reasoningPreviewTicket)) {\n        this.ReasoningPreviewContent()")
    && !source.includes('Text(entry.reasoning)') && !source.includes('expandedReasons') && !source.includes('isReasoningExpanded'),
    '尾部实时思考入口必须接到真实思考过程沉浸浮窗，历史思考按原条目校验原会话打开且不再原地展开');
  require(source.includes('private onLiveAssistantGrow(): void {')
    && source.includes('if (!this.detailTailAtViewportEnd()) {\n      return;\n    }\n    this.scrollConversationToBottom(true);')
    && source.includes('private detailTailAtViewportEnd(): boolean {')
    && source.includes('this.detailScroller.getItemRect(total);')
    && source.includes('return rect.y + rect.height <= this.detailListViewport + 2;'),
    '尾部实时占位增长必须复核列表尾端在视口内再贴底跟随，避免旧索引误判');

  const builderClose = list.indexOf('\n        }\n');
  const attrs = builderClose >= 0 ? list.slice(builderClose + '\n        }\n'.length) : '';
  const codeView = stripComments(view);
  const compactView = compactCode(view);
  const compactAttrs = compactCode(attrs);
  for (const [needle, label] of [
    [".width('100%')", '宽度 100%'],
    ['.padding({ left: 16, right: 16 })', '左右 16vp 内边距'],
    ['.cachedCount(4)', 'cachedCount(4)'],
    ['.maintainVisibleContentPosition(true)', 'maintainVisibleContentPosition(true)'],
    ['.scrollBar(BarState.Auto)', 'scrollBar(BarState.Auto)']
  ]) {
    require(compactAttrs.includes(compactCode(needle)), '消息 List 必须保留 ' + label);
  }
  for (const problem of verifyTopFadeLayout(view, attrs)) problems.push(problem);

  // 2. 仅消息 List 属性链使用一条系统 fadingEdge，长度由浮动输入框几何动态计算。
  const expectedFadeCompact = compactCode(EXPECTED_FADE.trim());
  const fadeCalls = compactAttrs.match(/\.fadingEdge\(/g) || [];
  require(fadeCalls.length === 1 && compactAttrs.includes(expectedFadeCompact),
    '消息 List 必须仅设置一条动态系统渐隐：' + EXPECTED_FADE.trim());
  const fadeAt = compactAttrs.indexOf(expectedFadeCompact);
  require(fadeAt > compactAttrs.indexOf(compactCode('.maintainVisibleContentPosition(true)'))
    && fadeAt < compactAttrs.indexOf(compactCode('.scrollBar(BarState.Auto)')),
    'fadingEdge 必须位于 List 属性链的 maintainVisibleContentPosition 与 scrollBar 之间');
  require(!compactAttrs.includes('LengthMetrics.vp(28)') && !compactAttrs.includes('LengthMetrics.vp(0)'),
    '消息 List 不得回退为固定 28vp 或 0vp 渐隐');

  const attachmentStrip = block(source, '  ConversationAttachmentStrip() {', '\n  }');
  const viewFades = compactView.match(/\.fadingEdge\(/g) || [];
  require(viewFades.length === 1 && compactView.includes(expectedFadeCompact),
    'ConversationView 只允许消息 List 使用一条动态 fadingEdge，不得在视图内追加其他渐隐');
  require(attachmentStrip.length > 0
    && attachmentStrip.includes(ATTACHMENT_FADE)
    && attachmentStrip.includes('.height(90)')
    && attachmentStrip.includes('.scrollable(ScrollDirection.Horizontal)')
    && attachmentStrip.includes('this.removeAttachment(att.receiptId)'),
    '附件横滑 ConversationAttachmentStrip 必须保留 90vp 高度、横向滚动与既有 18vp fadingEdge');
  require(!composer.includes('fadingEdge') && !surface.includes('fadingEdge') && !destination.includes('fadingEdge'),
    '输入浮层、输入栏表面与导航目标不得添加 fadingEdge');
  require(/if \(this\.snap\.attachments\.length > 0\) \{\s*this\.ConversationAttachmentStrip\(\)\s*\}/.test(surface),
    '附件条必须仅在存在待发附件时挂载到输入栏表面（有附件即展开，不随展开态切换节点）');

  // 新版常驻输入栏：收起态隐藏节点必须脱离命中，44vp 占位行不拦触摸，发送按钮随展开态禁用/隐藏。
  const sendButton = block(source, 'struct ConversationSendButton {', '\n}');
  require(!/if\s*\(\s*this\.expandedComposer\(\)\s*\)\s*\{/.test(surface),
    '输入栏控件必须常驻，不得按 expandedComposer 条件挂载重建');
  require(/Row\(\)\s*\.width\('100%'\)\s*\.height\(this\.conversationEditorHeight\(\)\)\s*\.hitTestBehavior\(HitTestMode\.None\)\s*\.visibility\(this\.expandedComposer\(\) \? Visibility\.Visible : Visibility\.None\)/.test(surface),
    '输入卡占位行必须常驻、随编辑区多行高度增长、HitTestMode.None 不拦触摸，并仅在展开时占位');
  const hiddenVisibility = surface.match(/\.visibility\(this\.expandedComposer\(\) \? Visibility\.Visible : Visibility\.None\)/g) || [];
  const hiddenHitTest = surface.match(/\.hitTestBehavior\(this\.expandedComposer\(\) \? HitTestMode\.Default : HitTestMode\.None\)/g) || [];
  require(hiddenVisibility.length === 3 && hiddenHitTest.length === 2
    && surface.includes('.enabled(this.expandedComposer())'),
    '占位行、权限与模型隐藏节点必须显式隐藏并脱离命中，权限按钮收起态还须禁用');
  require(/\.visibility\(this\.expandedComposer\(\) \? Visibility\.Visible : Visibility\.None\)\s*\.hitTestBehavior\(this\.expandedComposer\(\) \? HitTestMode\.Default : HitTestMode\.None\)\s*\.enabled\(this\.expandedComposer\(\)\)\s*\.onTouch\(\(event: TouchEvent\): void => \{ this\.onComposerControlTouch\(false, event\); \}\)\s*\.onClick\(\(\) => \{ this\.onComposerChip\('permission'\); \}\)/.test(surface),
    '权限按钮收起态必须隐藏、脱离命中并禁用，不能拦截触摸');
  require(/\.visibility\(this\.expandedComposer\(\) \? Visibility\.Visible : Visibility\.None\)\s*\.hitTestBehavior\(this\.expandedComposer\(\) \? HitTestMode\.Default : HitTestMode\.None\)\s*\.onTouch\(\(event: TouchEvent\): void => \{ this\.onComposerControlTouch\(false, event\); \}\)\s*\.onClick\(\(\) => \{ this\.onComposerChip\('model'\); \}\)/.test(surface),
    '模型按钮收起态必须隐藏并脱离命中，不能拦截触摸');
  require(surface.includes('ConversationSendButton({')
    && surface.includes('composerExpanded: this.expandedComposer(),')
    && sendButton.includes('.enabled(this.composerExpanded && this.ready)')
    && sendButton.includes('.visibility(this.composerExpanded ? Visibility.Visible : Visibility.None)')
    && sendButton.includes('.hitTestBehavior(this.composerExpanded ? HitTestMode.Default : HitTestMode.None)'),
    '发送按钮必须常驻并随展开态隐藏、禁用与脱离命中');

  // 3. 渐隐长度必须跟随会话栏几何：收起/展开、附件条动态高度、目标条、键盘避让与底部安全区。
  require(source.includes('private conversationFadeLength(): number {'),
    '必须提供 conversationFadeLength() 统一计算消息列表渐隐长度');
  require(source.includes('private conversationTopExtension(): number {'),
    '必须提供 conversationTopExtension() 统一计算列表顶部扩展与 contentStartOffset 补偿量');
  require(source.includes('return this.imeLayoutOpen() ? 0 : this.bottomInset;'),
    '键盘弹出时底部避让必须仍归零（保留 keyboardOpen 与安全区联动）');
  require(source.includes('private expandedComposer(): boolean {')
    && source.includes('return this.imeLayoutOpen() || this.sessionHasText || this.snap.attachments.length > 0;'),
    '保留输入栏展开判定（键盘、草稿与附件）');
  require(source.includes('private goalStripHeight(): number {')
    && source.includes("return (this.snap.goalText.length > 0 && this.snap.goalPhase !== 'complete') || this.planEnabled() ? 44 : 0;"),
    '保留目标条 44vp 高度判定');
  require(!surface.includes('.height(this.expandedComposer() ? 102 : 56)')
    && surface.includes('.height(this.conversationCardHeight())')
    && surface.includes('.padding({ left: 12, right: 12, top: COMPOSER_SHADOW_TOP_ROOM, bottom: 8 + this.conversationBottomInset() })'),
    '输入栏必须使用 conversationCardHeight() 动态高度与 8 + conversationBottomInset() 底部避让，渐隐长度才与输入框上沿精确相接');
  require(composer.includes('y: COMPOSER_SHADOW_TOP_ROOM + this.goalStripHeight() + 6 + this.conversationAttachmentStripExtra() })')
    && !composer.includes('(this.expandedComposer() ? this.conversationAttachmentStripExtra() : 0)'),
    '原生输入框位置必须常量避让附件条动态高度（有附件即展开，不再按展开态切换）');
  const geometryProblems = verifyFadeGeometry(source);
  for (const problem of geometryProblems) problems.push(problem);

  // 4. 禁止手工渐变/蒙层替代系统 API；顶部不再叠加手动遮罩，完全交给 HDS 沉浸标题材质。
  for (const token of FORBIDDEN_TOKENS) {
    require(!codeView.includes(token), 'ConversationView 禁止使用 ' + token + ' 手工渐隐或追加蒙层');
  }
  require(!/\.linearGradient\(|\.radialGradient\(|\.overlay\(/.test(codeView)
    && (codeView.match(/HitTestMode\.None/g) || []).length === 0,
    'ConversationView 必须移除顶部 80vp 手动渐变遮罩，不得残留手工蒙层或触摸拦截层');
  require(destination.includes('blurEffectiveEndOffset: LengthMetrics.vp(56)'),
    '沉浸模糊应使用完整的 56vp 过渡区间');

  // 5. 输入浮层滚动穿透、不透明底色与外层结构不变；不追加尾部蒙层。
  require((codeView.match(/\.hitTestBehavior\(HitTestMode\.Transparent\)/g) || []).length === 1
    && (codeView.match(/\.hitTestBehavior\(HitTestMode\.None\)/g) || []).length === 0,
    '仅保留输入浮层 HitTestMode.Transparent 的滚动穿透，顶部手动遮罩移除后不得残留 HitTestMode.None 拦截层');
  require(compactView.endsWith(".hitTestBehavior(HitTestMode.Transparent)}.width('100%').height('100%').backgroundColor(this.nativeDark?'#101010':'#FFFFFF')}"),
    '输入浮层外层结构、滚动穿透与不透明底色不得改动或追加蒙层');
  const editSinkBinding = '.onChange(this.composerEditSink(this.sessionInput, this.editorRevision))';
  const editSinkBody = extractMethodBody(source, 'private composerEditSink(');
  const editFromEditorBody = extractMethodBody(source, 'private editSessionFromEditor(');
  require(composer.includes('this.ConversationBarSurface()')
    && composer.includes("TextArea({ text: this.editorText(this.editorRevision), placeholder: '给 DSH 发消息…',\n        controller: this.conversationEditorController })")
    && !composer.includes('TextInput(')
    && composer.includes('.enterKeyType(EnterKeyType.NEW_LINE)')
    && composer.includes(editSinkBinding)
    && (composer.match(/\.onChange\(/g) || []).length === 1
    && !composer.includes('this.editSessionInput(')
    && editSinkBody.includes('this.editSessionFromEditor(draft, revision, text);')
    && editSinkBody.includes('(text: string): void => {')
    && !editSinkBody.includes('editSessionInput(')
    && editFromEditorBody.includes('draft.edit(nextRaw);')
    && !editFromEditorBody.includes('sendDraft')
    && !editFromEditorBody.includes('sendPrompt')
    && !composer.includes('.onSubmit(')
    && !composer.includes('this.sendDraft()'),
    '输入浮层与草稿编辑接线不得被渐隐改动：必须为多行 TextArea 且回车换行，onChange 须经 composerEditSink → editSessionFromEditor 真正回调链写入草稿，不得触发 onSubmit 发送');
  const compactComposer = compactCode(composer);
  require(/\.height\(this\.[A-Za-z0-9_]+(?:\([^)]*\))?\)/.test(compactComposer)
    && !/\.height\(44\)/.test(compactComposer),
    '多行输入框高度必须随内容动态增长，不得写死单行 44vp');
  require(surface.includes('ConversationSendButton({')
    && surface.includes('submit: (): void => { this.sendDraft().catch((_err: Object) => {}); }'),
    '发送按钮必须保持独立并显式触发 sendDraft');

  // 6. 贴底判定、键盘避让与顶部标题栏/系统转场保持既有实现。
  require(attrs.includes('.onAreaChange((oldArea: Area, newArea: Area) => {')
    && attrs.includes('if (this.detailAtBottom && !this.detailScrolling && Number(oldArea.height) > 0 && Number(oldArea.height) !== Number(newArea.height)) {')
    && attrs.includes('this.scrollConversationToBottom();'),
    '保留区域变化时仅手动滚动解除贴底的贴底跟随');
  require(attrs.includes('.onScrollStop(() => {')
    && attrs.includes('this.detailScrolling = false;')
    && attrs.includes('.onScrollStart(() => {')
    && attrs.includes('this.detailScrolling = true;')
    && attrs.includes('this.detailScrollFrame = undefined;')
    && attrs.includes('.onScrollIndex((_start: number, end: number, _center: number) => {')
    && attrs.includes('const atBottom: boolean = total <= 0 || end >= total;')
    && attrs.includes('this.detailHasNew = false;'),
    '保留滚动状态跟踪与末尾留白项贴底判定');
  require(attrs.includes('.stackFromEnd(this.detailStackFromEnd)')
    && attrs.includes('if (!this.imeLayoutOpen()) {')
    && attrs.includes('this.detailHasOverflow = overflow;')
    && attrs.includes('this.detailStackFromEnd = this.detailHasOverflow;'),
    '保留长短会话的溢出判定与 stackFromEnd 贴底切换（仅键盘收起态更新溢出标记）');
  require(source.includes('private conversationBottomInset(): number {')
    && source.includes('return this.imeLayoutOpen() ? 0 : this.bottomInset;')
    && source.includes('private onComposerKeyboardChanged(): void {')
    && source.includes('this.rootKeyboardOpen = !this.detailOpen && this.imeLayoutOpen();'),
    '保留键盘避让（bottomInset 与键盘高度联动贴底）');
  require(destination.includes('.bindToScrollable([this.detailScroller])')
    && destination.includes('.titleMode(HdsNavDestinationTitleMode.MINI)')
    && destination.includes('ScrollEffectType.IMMERSIVE_GRADIENT_BLUR')
    && destination.includes('MaterialType.IMMERSIVE')
    && destination.includes('thermoCtrl: true')
    && destination.includes('.systemTransition(NavigationSystemTransitionType.DEFAULT)')
    && !/\.custom(?:NavContent)?Transition\(/.test(destination + view)
    && !/\.translate\(\{ x:/.test(destination + view),
    '保留 HDS 沉浸标题栏绑定、沉浸渐变模糊与系统默认转场');

  return problems;
}

function replaceOnce(source, from, to) {
  if (!source.includes(from)) return source;
  return source.replace(from, to);
}

function selfTest(shell) {
  console.log('--self-test：变异体必须判红 --');
  let failures = 0;
  const replaceIn = (source, first, end, from, to) => {
    const i = source.indexOf(first);
    const j = source.indexOf(end, i);
    if (i < 0 || j < i) return source;
    const region = source.slice(i, j + end.length);
    if (!region.includes(from)) return source;
    return source.slice(0, i) + region.replace(from, to) + source.slice(j + end.length);
  };
  const inView = (source, from, to) => replaceIn(source, '  ConversationView() {', '\n  }', from, to);
  const inDest = (source, from, to) => replaceIn(source, '  ConversationDestination(_name: string, _params: Object) {', '\n  }', from, to);
  const inStrip = (source, from, to) => replaceIn(source, '  ConversationAttachmentStrip() {', '\n  }', from, to);
  const inSurface = (source, from, to) => replaceIn(source, '  ConversationBarSurface() {', '\n  }', from, to);
  const inComposer = (source, from, to) => replaceIn(source, '  ConversationComposer() {', '\n  }', from, to);
  const inHelper = (expression) => replaceOnce(shell,
    'return Math.max(28, this.conversationBarHeight() - COMPOSER_SHADOW_TOP_ROOM);', expression);
  const inNumberMethod = (name, from, to) => replaceIn(shell, '  private ' + name + '(): number {', '\n  }', from, to);
  const mutateTopExtension = (build) => {
    const start = shell.indexOf('  private conversationTopExtension(): number {');
    const end = start >= 0 ? shell.indexOf('\n  }', start) : -1;
    if (end < 0) return shell;
    const region = shell.slice(start, end);
    const match = region.match(/return [^;]+;/);
    if (!match) return shell;
    return shell.slice(0, start) + region.replace(match[0], 'return ' + build(match[0].replace(/^return\s+/, '').replace(/;$/, '')) + ';')
      + shell.slice(end);
  };
  const viewportAnchor = "      }\n      .width('100%')\n      .height('100%')\n      .clip(true)";
  const withInsertedNode = (node) => replaceOnce(shell, viewportAnchor, node + '\n' + viewportAnchor);
  const arms = [
    ['恢复顶部手动渐变遮罩', () => withInsertedNode(
      "      Column()\n        .width('100%')\n        .height(80)\n        .linearGradient({ angle: 180, colors: [[this.nativeDark ? '#2C090B11' : '#2CF6F8FF', 0], [this.nativeDark ? '#00090B11' : '#00F6F8FF', 1]] })\n        .hitTestBehavior(HitTestMode.None)")],
    ['残留顶部触摸拦截层', () => withInsertedNode(
      "      Column()\n        .width('100%')\n        .height(80)\n        .hitTestBehavior(HitTestMode.None)")],
    ['顶部改用 overlay 手工蒙层', () => inView(shell, '.contentStartOffset(68 + this.conversationTopExtension())',
      '.contentStartOffset(68 + this.conversationTopExtension())\n        .overlay(Column())')],
    ['过早结束标题模糊', () => inDest(shell, 'LengthMetrics.vp(56)', 'LengthMetrics.vp(24)')],
    ['缺少消息 List fadingEdge', () => inView(shell, EXPECTED_FADE + '\n', '')],
    ['fadingEdge 被关闭', () => inView(shell, EXPECTED_FADE, EXPECTED_FADE.replace('fadingEdge(true', 'fadingEdge(false'))],
    ['省略 fadingEdgeLength', () => inView(shell, EXPECTED_FADE, '        .fadingEdge(true)')],
    ['渐隐回退为固定 28vp', () => inView(shell, EXPECTED_FADE,
      '        .fadingEdge(true, { fadingEdgeLength: LengthMetrics.vp(28) })')],
    ['渐隐挪到输入浮层外层', () => inView(
      inView(shell, EXPECTED_FADE + '\n', ''),
      '    .hitTestBehavior(HitTestMode.Transparent)',
      '    .fadingEdge(true, { fadingEdgeLength: LengthMetrics.vp(this.conversationFadeLength()) })\n    .hitTestBehavior(HitTestMode.Transparent)')],
    ['手工底部渐变蒙层代替系统 API', () => inView(
      shell,
      '      Column() {\n        Column({ space: 8 }) {',
      '      Column().height(28).linearGradient({ angle: 180, colors: [[Color.Transparent, 0], [Color.White, 1]] })\n      Column() {\n        Column({ space: 8 }) {')],
    ['尾部占位高度改小', () => inView(shell, '.height(this.detailComposerContentHeight() + 12)', '.height(this.detailComposerContentHeight())')],
    ['尾部实时占位未挂载', () => inView(shell, 'MobileLiveAssistant({', 'Column({')],
    ['尾部实时占位会话绑定丢失', () => inView(shell,
      '                sessionId: this.snap.selectedSessionId,', "                sessionId: '',")],
    ['尾部实时占位脱离可见态', () => inView(shell,
      'visible: this.active && this.appForegroundActive && this.detailOpen,', 'visible: false,')],
    ['尾部实时占位失去增长跟随', () => inView(shell,
      'onGrow: this.liveAssistantGrow', 'onGrow: (): void => {}')],
    ['尾部实时占位未传正式落盘正文', () => inView(shell,
      'durableBody: this.liveDurableTailBody(),', "durableBody: '',")],
    ['尾部实时占位未传正式落盘思考', () => inView(shell,
      'durableReasoning: this.liveDurableTailReasoning(),', "durableReasoning: '',")],
    ['尾部实时占位丢失尾端贴底复核', () => replaceOnce(shell,
      'if (!this.detailTailAtViewportEnd()) {', 'if (false) {')],
    ['尾部实时占位未接思考浮窗回调', () => inView(shell,
      'onOpenReasoning: this.liveReasoningOpen', 'onOpenReasoning: (_text: string, _session: string, _hostKey: string): void => {}')],
    ['实时思考浮窗桥接丢失', () => replaceOnce(shell,
      '(text: string, session: string, hostKey: string): void => { this.openReasoningPreview(text, session, hostKey); };', '(): void => {};')],
    ['历史思考入口退回旧文本形参', () => replaceOnce(shell,
      '.onClick(() => { this.openConversationReasoning(entry); })', '.onClick(() => { this.openConversationReasoning(entry.reasoning); })')],
    ['历史思考入口未校验原条目会话', () => replaceOnce(shell,
      "if (entry.role !== 'assistant' || !this.cachedEntries.includes(entry)) { return; }", 'if (false) { return; }')],
    ['思考浮窗未挂真实内容层', () => replaceOnce(shell,
      "} else if (this.sheet === 'reasoningPreview' && this.reasoningPreviewCurrent(this.reasoningPreviewTicket)) {\n        this.ReasoningPreviewContent()",
      "} else if (false) {\n        this.ReasoningPreviewContent()")],
    ['思考浮窗退回原地展开旧状态', () => replaceOnce(shell,
      'private cachedEntries: ConversationEntry[] = [];', 'private cachedEntries: ConversationEntry[] = [];\n  private expandedReasons: string[] = [];')],
    ['列表顶部扩展缺失（退回满高）', () => inView(shell, '.height(`calc(100% + ${this.conversationTopExtension()}vp)`)', ".height('100%')")],
    ['列表顶部扩展量写死', () => inView(shell, '.height(`calc(100% + ${this.conversationTopExtension()}vp)`)', '.height(`calc(100% + 64vp)`)')],
    ['列表顶部扩展方向错误', () => inView(shell, '.height(`calc(100% + ${this.conversationTopExtension()}vp)`)', '.height(`calc(100% - ${this.conversationTopExtension()}vp)`)')],
    ['列表顶部扩展误用动态渐隐长度', () => inView(shell, '.height(`calc(100% + ${this.conversationTopExtension()}vp)`)', '.height(`calc(100% + ${this.conversationFadeLength()}vp)`)')],
    ['列表向上偏移缺失', () => inView(shell, '        .offset({ x: 0, y: -this.conversationTopExtension() })\n', '')],
    ['列表向上偏移方向错误', () => inView(shell, '.offset({ x: 0, y: -this.conversationTopExtension() })', '.offset({ x: 0, y: this.conversationTopExtension() })')],
    ['列表偏移量与扩展量不等', () => inView(shell, 'y: -this.conversationTopExtension()', 'y: -this.conversationTopExtension() * 2')],
    ['外层裁切被移除', () => inView(shell, viewportAnchor, "      }\n      .width('100%')\n      .height('100%')")],
    ['外层裁切被关闭', () => inView(shell, '      .clip(true)\n', '      .clip(false)\n')],
    ['裁切挪到列表自身', () => inView(
      inView(shell, viewportAnchor, "      }\n      .width('100%')\n      .height('100%')"),
      '        .scrollBar(BarState.Auto)\n',
      '        .scrollBar(BarState.Auto)\n        .clip(true)\n')],
    ['顶部内容偏移被清零', () => inView(shell, '.contentStartOffset(68 + this.conversationTopExtension())', '.contentStartOffset(0)')],
    ['顶部扩展补偿被丢弃', () => inView(shell, '.contentStartOffset(68 + this.conversationTopExtension())', '.contentStartOffset(68)')],
    ['顶部扩展补偿方向错误', () => inView(shell, '.contentStartOffset(68 + this.conversationTopExtension())', '.contentStartOffset(68 - this.conversationTopExtension())')],
    ['顶部扩展补偿少算（未用同一扩展量）', () => inView(shell, '.contentStartOffset(68 + this.conversationTopExtension())', '.contentStartOffset(68 + this.conversationFadeLength())')],
    ['关闭可见位置保持', () => inView(shell, '.maintainVisibleContentPosition(true)', '.maintainVisibleContentPosition(false)')],
    ['去掉输入浮层滚动穿透', () => inView(shell, '    .hitTestBehavior(HitTestMode.Transparent)', '    .hitTestBehavior(HitTestMode.None)')],
    ['去掉区域变化贴底跟随', () => inView(shell,
      'if (this.detailAtBottom && !this.detailScrolling && Number(oldArea.height) > 0 && Number(oldArea.height) !== Number(newArea.height)) {',
      'if (false) {')],
    ['短会话溢出判定被移除', () => inView(shell, 'if (!this.imeLayoutOpen()) {', 'if (false) {')],
    ['附图横滑 fadingEdge 被改动', () => inStrip(shell, ATTACHMENT_FADE, '.fadingEdge(true, { fadingEdgeLength: LengthMetrics.vp(16) })')],
    ['附图横滑 fadingEdge 被移除', () => inStrip(shell, '\n    ' + ATTACHMENT_FADE, '')],
    ['附图横滑高度被改动', () => inStrip(shell, '.height(90)', '.height(80)')],
    ['破坏标题栏沉浸渐变模糊', () => inDest(shell, 'ScrollEffectType.IMMERSIVE_GRADIENT_BLUR', 'ScrollEffectType.NONE')],
    ['破坏系统默认转场', () => inDest(shell, 'NavigationSystemTransitionType.DEFAULT', 'NavigationSystemTransitionType.NONE')],
    ['丢失首帧尾部 initialIndex', () => inView(shell, 'initialIndex: this.conversationRowSource.totalCount()', 'initialIndex: 0')],
    ['缺少 conversationFadeLength 方法', () => replaceOnce(shell,
      '  private conversationFadeLength(): number {', '  private conversationFadeLengthRemoved(): number {')],
    ['缺少 conversationTopExtension 方法', () => replaceOnce(shell,
      '  private conversationTopExtension(): number {', '  private conversationTopExtensionRemoved(): number {')],
    ['顶部扩展量写死 64vp', () => mutateTopExtension(() => '64')],
    ['顶部扩展量随键盘变化', () => mutateTopExtension(expr => expr.replace('this.bottomInset', 'this.conversationBottomInset()'))],
    ['顶部扩展量未覆盖底部安全区', () => mutateTopExtension(expr => expr.replace(/\s*\+\s*this\.bottomInset/, ''))],
    ['渐隐长度写死 64vp', () => inHelper('return 64;')],
    ['渐隐忽略展开高度', () => inHelper(
      'return Math.max(28, 56 + this.goalStripHeight() + 8 + this.conversationBottomInset());')],
    ['渐隐忽略目标条', () => inHelper(
      'return Math.max(28, (this.expandedComposer() ? 102 : 56) + 8 + this.conversationBottomInset());')],
    ['渐隐忽略键盘弹出', () => inHelper(
      'return Math.max(28, (this.expandedComposer() ? 102 : 56) + this.goalStripHeight() + 8 + this.bottomInset);')],
    ['渐隐忽略底部安全区', () => inHelper(
      'return Math.max(28, (this.expandedComposer() ? 102 : 56) + this.goalStripHeight() + 8);')],
    ['渐隐多扣阴影透明区', () => inHelper('return Math.max(28, this.conversationBarHeight());')],
    ['渐隐去掉 28vp 下限保护', () => inHelper(
      'return this.conversationBarHeight() - COMPOSER_SHADOW_TOP_ROOM;')],
    ['会话栏高度忽略安全区', () => replaceOnce(shell,
      'return this.conversationCardHeight() + this.goalStripHeight() + COMPOSER_SHADOW_TOP_ROOM + 8 + this.conversationBottomInset();',
      'return this.conversationCardHeight() + this.goalStripHeight() + COMPOSER_SHADOW_TOP_ROOM + 8;')],
    ['键盘避让未把底部安全区归零', () => replaceOnce(shell,
      'return this.imeLayoutOpen() ? 0 : this.bottomInset;', 'return this.bottomInset;')],
    ['输入栏底部安全区避让被移除', () => replaceOnce(shell,
      '.padding({ left: 12, right: 12, top: COMPOSER_SHADOW_TOP_ROOM, bottom: 8 + this.conversationBottomInset() })',
      '.padding({ left: 12, right: 12, top: COMPOSER_SHADOW_TOP_ROOM, bottom: 8 })')],
    ['输入卡展开高度偏离 102vp', () => inNumberMethod('conversationCardHeight', '102', '96')],
    ['有附件时未计入附件条高度', () => replaceOnce(shell,
      'return this.snap.attachments.length > 0 ? 92 : 0;', 'return 0;')],
    ['无附件时仍叠加附件条高度', () => replaceOnce(shell,
      'return this.snap.attachments.length > 0 ? 92 : 0;', 'return 92;')],
    ['附件条额外高度偏离 92vp', () => replaceOnce(shell,
      'return this.snap.attachments.length > 0 ? 92 : 0;', 'return this.snap.attachments.length > 0 ? 90 : 0;')],
    ['输入卡高度忽略附件条增量', () => inNumberMethod('conversationCardHeight',
      ' + this.conversationAttachmentStripExtra()', '')],
    ['输入框退回单行 TextInput', () => replaceOnce(shell,
      "TextArea({ text: this.editorText(this.editorRevision), placeholder: '给 DSH 发消息…',",
      "TextInput({ text: this.editorText(this.editorRevision), placeholder: '给 DSH 发消息…',")],
    ['回车仍触发 onSubmit 发送', () => replaceOnce(shell,
      '        .onChange(this.composerEditSink(this.sessionInput, this.editorRevision))',
      '        .onChange(this.composerEditSink(this.sessionInput, this.editorRevision))\n        .onSubmit(() => { this.sendDraft().catch((_err: Object) => {}); })')],
    ['onChange 绕过 composerEditSink', () => inComposer(shell,
      '.onChange(this.composerEditSink(this.sessionInput, this.editorRevision))',
      '.onChange((text: string): void => { this.editSessionInput(text); })')],
    ['composerEditSink 未转交 editSessionFromEditor', () => replaceOnce(shell,
      '      this.editSessionFromEditor(draft, revision, text);',
      '      this.editSessionInput(text);')],
    ['多行输入框高度写死 44vp', () => replaceOnce(shell,
      '        .position({ x: this.expandedComposer() ? 26 : 64,',
      '        .height(44)\n        .position({ x: this.expandedComposer() ? 26 : 64,')],
    ['发送按钮不再独立触发发送', () => replaceOnce(shell,
      'submit: (): void => { this.sendDraft().catch((_err: Object) => {}); }', 'submit: (): void => {}')],
    ['附件条无条件挂载（无附件也占位）', () => inSurface(shell,
      'if (this.snap.attachments.length > 0) {', 'if (true) {')],
    ['附件条条件退回随展开态切换', () => inSurface(shell,
      'if (this.snap.attachments.length > 0) {', 'if (this.expandedComposer() && this.snap.attachments.length > 0) {')],
    ['输入框未避让附件条高度', () => inComposer(shell,
      ' + this.conversationAttachmentStripExtra() })', ' })')],
    ['输入栏退回固定展开高度', () => replaceOnce(shell,
      '.height(this.conversationCardHeight())', '.height(this.expandedComposer() ? 102 : 56)')],
    ['占位行仍可拦触摸', () => inSurface(shell,
      '          .height(this.conversationEditorHeight())\n          .hitTestBehavior(HitTestMode.None)',
      '          .height(this.conversationEditorHeight())\n          .hitTestBehavior(HitTestMode.Default)')],
    ['占位行高度未随多行编辑区增长', () => inSurface(shell,
      '          .height(this.conversationEditorHeight())\n          .hitTestBehavior(HitTestMode.None)',
      '          .height(44)\n          .hitTestBehavior(HitTestMode.None)')],
    ['占位行收起仍占位', () => inSurface(shell,
      '          .visibility(this.expandedComposer() ? Visibility.Visible : Visibility.None)\n        Row({ space: 5 }) {',
      '          .visibility(Visibility.Visible)\n        Row({ space: 5 }) {')],
    ['隐藏权限按钮未脱离命中', () => inSurface(shell,
      '          .visibility(this.expandedComposer() ? Visibility.Visible : Visibility.None)\n          .hitTestBehavior(this.expandedComposer() ? HitTestMode.Default : HitTestMode.None)\n          .enabled(this.expandedComposer())',
      '          .visibility(this.expandedComposer() ? Visibility.Visible : Visibility.None)\n          .hitTestBehavior(HitTestMode.Default)\n          .enabled(this.expandedComposer())')],
    ['隐藏权限按钮仍启用', () => inSurface(shell,
      '          .enabled(this.expandedComposer())', '          .enabled(true)')],
    ['隐藏权限按钮未隐藏', () => inSurface(shell,
      '          .visibility(this.expandedComposer() ? Visibility.Visible : Visibility.None)\n          .hitTestBehavior(this.expandedComposer() ? HitTestMode.Default : HitTestMode.None)\n          .enabled(this.expandedComposer())',
      '          .visibility(Visibility.Visible)\n          .hitTestBehavior(this.expandedComposer() ? HitTestMode.Default : HitTestMode.None)\n          .enabled(this.expandedComposer())')],
    ['隐藏模型按钮未脱离命中', () => inSurface(shell,
      '          .hitTestBehavior(this.expandedComposer() ? HitTestMode.Default : HitTestMode.None)\n          .onTouch((event: TouchEvent): void => { this.onComposerControlTouch(false, event); })\n          .onClick(() => { this.onComposerChip(\'model\'); })',
      '          .hitTestBehavior(HitTestMode.Default)\n          .onTouch((event: TouchEvent): void => { this.onComposerControlTouch(false, event); })\n          .onClick(() => { this.onComposerChip(\'model\'); })')],
    ['隐藏模型按钮未隐藏', () => inSurface(shell,
      '          .visibility(this.expandedComposer() ? Visibility.Visible : Visibility.None)\n          .hitTestBehavior(this.expandedComposer() ? HitTestMode.Default : HitTestMode.None)\n          .onTouch((event: TouchEvent): void => { this.onComposerControlTouch(false, event); })\n          .onClick(() => { this.onComposerChip(\'model\'); })',
      '          .visibility(Visibility.Visible)\n          .hitTestBehavior(this.expandedComposer() ? HitTestMode.Default : HitTestMode.None)\n          .onTouch((event: TouchEvent): void => { this.onComposerControlTouch(false, event); })\n          .onClick(() => { this.onComposerChip(\'model\'); })')],
    ['发送按钮未接入展开态', () => replaceOnce(shell,
      'composerExpanded: this.expandedComposer(),', 'composerExpanded: true,')],
    ['发送按钮收起未脱离命中', () => replaceOnce(shell,
      '.hitTestBehavior(this.composerExpanded ? HitTestMode.Default : HitTestMode.None)',
      '.hitTestBehavior(HitTestMode.Default)')],
    ['发送按钮收起仍可点击', () => replaceOnce(shell,
      '.enabled(this.composerExpanded && this.ready)', '.enabled(this.ready)')],
    ['发送按钮收起未隐藏', () => replaceOnce(shell,
      '.visibility(this.composerExpanded ? Visibility.Visible : Visibility.None)',
      '.visibility(Visibility.Visible)')],
    ['输入栏退回按展开态条件挂载', () => inSurface(shell,
      '        Row({ space: 5 }) {', '        if (this.expandedComposer()) {\n        Row({ space: 5 }) {')]
  ];
  for (const [name, mutate] of arms) {
    const mutated = mutate();
    if (mutated === shell) {
      failures++;
      console.error(`  ✗ ${name}：变异未生效（锚点漂了）`);
      continue;
    }
    const found = judge(mutated);
    if (found.length === 0) {
      failures++;
      console.error(`  ✗ ${name}：判据没判红`);
    } else {
      console.log(`  ✓ ${name} ⇒ 判红（${found[0]}）`);
    }
  }
  console.log(failures === 0 ? '✅ 自检通过' : `❌ 自检失败（${failures}）`);
  return failures;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const sourceArg = process.argv.find(arg => arg.startsWith('--source='));
  const shell = sourceArg
    ? readFileSync(resolve(sourceArg.slice('--source='.length)), 'utf8')
    : read('phone/src/main/ets/mobile/MobileShell.ets');
  const problems = judge(shell);
  const selfTestFlag = process.argv.includes('--self-test');

  if (problems.length > 0) {
    console.error(`❌ 手机消息页边缘渐隐门禁未通过（${problems.length} 处）：`);
    for (const problem of problems) console.error('   - ' + problem);
    process.exit(1);
  }
  if (!selfTestFlag) {
    console.log('PASS 手机消息页渐隐：仅 ConversationView 消息 List 使用系统 fadingEdge，长度随浮动输入区几何动态计算（收起/展开、目标条、键盘、安全区，高于 28vp），已移除顶部手动遮罩并以顶部扩展/等量偏移/外层裁切/contentStartOffset 补偿保持几何与滚动不变，标题栏/输入浮层/滚动穿透/尾部占位/贴底/键盘避让保持不变');
    process.exit(0);
  }
  process.exit(selfTest(shell) === 0 ? 0 : 1);
}