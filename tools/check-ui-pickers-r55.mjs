#!/usr/bin/env node
/**
 * R55-4 门禁（R54-3B-08/09/13/14）：模型选择器 / 审批拒绝钮 / 工作区选择器 / 团队错误行对齐 WebUI。
 *
 * 受检文件（仅这 3 个）：
 *   model    entry/src/main/ets/desktop/DesktopModelPicker.ets
 *   approval entry/src/main/ets/desktop/DesktopApprovalCard.ets
 *   picker   entry/src/main/ets/desktop/DesktopWorkspacePicker.ets
 *
 * 标签：
 *   [B-08] ModelPicker DrillRow：值字色 font_tertiary（ModelSelect.module.css .cellValue），
 *          箭头 14→12 + colorFilter desktop_surface_label_tertiary（.cellChevron）；
 *          行高 34 / pad 0 8 / r12 / gap6 保留。
 *   [B-09] ApprovalCard 拒绝钮非 hover 描边由 workspace_border 换 desktop_hairline_l3
 *          （Button.module.css .outline → border-l3）；红 hover / 36 / r12 保留。
 *   [B-13] WorkspacePicker WorkspaceRow：标题 + 后缀收进内层 Row(space 4)
 *          （WorkspacePicker.module.css .disambiguated gap 4）；maxWidth / 点击 / 勾选保留。
 *   [B-14] ModelPicker TeamPane teamProblem：Row(space 6) + pad 6 7 + Radius.M +
 *          margin bottom 3 + lineHeight 16 + desktop_surface_hover_danger 底
 *          （ModelSelect.module.css .error，interactive-bg-hover-danger）。
 *   [REGRESS] 焦点 / a11y / hover / 键盘 / 回调 / 业务分支与尺寸不回退；
 *             ModelPicker.bindPopup 外框显式 radius: DESKTOP_RADIUS_LG（ModelSelect.tsx:552
 *             <MenuSurface> 不传 compact，ModelSelect.module.css .menu/.settingsMenu 未覆盖半径）。
 *   [FOCUS] ModelPicker.focusAfterRender / close 真实方法 stripTypeScriptTypes+vm 假定时器回放：
 *           requestFocus(150002) 异常不外冒；close(true) 回焦 trigger；旧轮/会话/菜单变化不聚焦。
 *
 * 用法：
 *   node tools/check-ui-pickers-r55.mjs
 *   node tools/check-ui-pickers-r55.mjs --self-test
 *
 * 退出码：0 通过；1 基线判定失败；2 前置缺失；3 自检臂失败。
 */
import { existsSync, readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FILES = {
  model: 'entry/src/main/ets/desktop/DesktopModelPicker.ets',
  approval: 'entry/src/main/ets/desktop/DesktopApprovalCard.ets',
  picker: 'entry/src/main/ets/desktop/DesktopWorkspacePicker.ets',
  pane: 'entry/src/main/ets/desktop/DesktopConversationPane.ets',
  baseColor: 'entry/src/main/resources/base/element/color.json',
  darkColor: 'entry/src/main/resources/dark/element/color.json',
  copyZh: 'entry/src/main/resources/base/element/desktop_model_picker.json',
  copyEn: 'entry/src/main/resources/en_US/element/desktop_model_picker.json',
};

function load() {
  const out = {};
  for (const [key, rel] of Object.entries(FILES)) {
    const abs = join(ROOT, rel);
    if (!existsSync(abs)) throw new Error(`缺少受检文件：${rel}`);
    out[key] = readFileSync(abs, 'utf8').replace(/\r\n/g, '\n');
  }
  return out;
}

function sliceBetween(text, start, ends) {
  const at = text.indexOf(start);
  if (at < 0) return '';
  let to = text.length;
  for (const end of ends) {
    const next = text.indexOf(end, at + start.length);
    if (next >= 0 && next < to) to = next;
  }
  return text.slice(at, to);
}

function replaceOnce(text, needle, replacement, label) {
  const at = text.indexOf(needle);
  if (at < 0) throw new Error(`self-test 锚点未命中（${label}）：${needle.slice(0, 90)}`);
  if (text.indexOf(needle, at + needle.length) >= 0) {
    throw new Error(`self-test 锚点不唯一（${label}）：${needle.slice(0, 90)}`);
  }
  return text.slice(0, at) + replacement + text.slice(at + needle.length);
}

function replaceAllInDrill(text, needle, replacement, label) {
  const at = text.indexOf(DRILL_START);
  if (at < 0) throw new Error(`self-test 区块未命中（${label}）：DrillRow`);
  let to = text.length;
  for (const end of ['\n  @Builder']) {
    const next = text.indexOf(end, at + DRILL_START.length);
    if (next >= 0 && next < to) to = next;
  }
  const block = text.slice(at, to);
  if (!block.includes(needle)) throw new Error(`self-test 锚点未命中（${label}）：${needle.slice(0, 90)}`);
  return text.slice(0, at) + block.split(needle).join(replacement) + text.slice(to);
}

const DRILL_START = 'private DrillRow(id: string, label: ResourceStr, value: ResourceStr) {';
const TEAM_START = 'private TeamPane() {';
const REJECT_START = "Button($r('app.string.desktop_approval_reject'), { type: ButtonType.Normal, buttonStyle: ButtonStyleMode.TEXTUAL })";
const ALLOW_START = 'Button(this.applicationAllowLabel || $r(\'app.string.desktop_approval_allow\'), {';
const ROW_START = 'private WorkspaceRow(entry: DesktopWorkspacePickerEntry, menu: number) {';

function grabMethod(src, name) {
  let at = src.indexOf('\n  private ' + name + '(');
  if (at < 0) at = src.indexOf('\n  private async ' + name + '(');
  if (at < 0) at = src.indexOf('\n  ' + name + '(');
  if (at < 0) throw new Error('找不到真实方法：' + name);
  const from = at + 3, lineEnd = src.indexOf('\n', from);
  if (src.slice(from, lineEnd).trimEnd().endsWith('}')) return src.slice(from, lineEnd);
  return src.slice(from, src.indexOf('\n  }', from) + 4);
}
function grabField(src, name) {
  const at = src.indexOf('\n  private readonly ' + name + ' = ');
  if (at < 0) throw new Error('找不到真实字段：' + name);
  const from = at + 3, lineEnd = src.indexOf('\n', from);
  return src.slice(from, lineEnd).trimEnd();
}
// 执行真实选择与退场回调，用同一 VM 的微任务队列同步核对 Promise 结算。
function checkSelectionReturn(model) {
  const methods = ['pickerKey', 'chooseModel', 'chooseEffort', 'effortChoices', 'selectedModel', 'submit', 'sessionChanged',
    'close', 'popupState', 'dismissPopup', 'cancelFocusPending', 'clearRowFeedback', 'refocusTrigger']
    .map(name => grabMethod(model, name)).join('\n');
  const errors = [];
  let settled = false;
  try {
    const ctx = {
      DismissReason: { PRESS_BACK: 0, TOUCH_OUTSIDE: 1 },
      StartupFrameCallback: class { constructor(run) { this.run = run; } },
      desktopModelMatches: (row, selection) => row.provider === selection?.provider && row.modelId === selection?.modelId,
      complete(message) { settled = true; if (message) errors.push(message); },
    };
    const source = stripTypeScriptTypes('class Picker {\n' + methods + '\nsyncAnnouncement() {}\nreleasePopupViewport() {}\n}');
    runInNewContext(source + '\n(' + replaySelection.toString() + ')(Picker).then(() => complete(), e => complete(e.message));',
      ctx, { microtaskMode: 'afterEvaluate', timeout: 1000 });
    if (!settled) errors.push('模型选择回放未结算');
  } catch (err) { errors.push('模型选择回放异常 ' + err.message); }
  return errors;
}

async function replaySelection(Picker) {
  const frames = [], focused = [], calls = [], toasts = [];
  function make(id, keyboard = false) {
    const model = { provider: 'qa', modelId: 'current', supportsReasoning: true, efforts: ['low', 'high'], defaultEffort: 'high' };
    const p = Object.assign(new Picker(), {
      model, sessionId: id, keyboard, popupSerial: 1, opened: true, pane: 'models', busy: false, saving: false,
      focusTimer: -1, focusToken: 0, chooseVersion: 0, selection: { provider: 'qa', modelId: 'current', effort: '' },
      catalog: { byProvider: new Map([['qa', new Map([[model.modelId, model]])]]) },
      getUIContext: () => ({ postFrameCallback: frame => frames.push(frame.run),
        getFocusController: () => ({ requestFocus: key => focused.push(key) }),
        getPromptAction: () => ({ showToast: ({ message }) => toasts.push(message) }) }),
      onSelect: selection => new Promise(resolve => { calls.push([id, selection.modelId, selection.effort]); p.result = resolve; }),
    });
    return p;
  }
  const frame = () => { for (const run of frames.splice(0)) run(); };
  const hidden = p => p.popupState(p.popupSerial)({ isVisible: false });
  const finish = (p, label) => {
    if (p.opened || !p.restoreAfterHide || frames.length > 0) throw Error(label + ' did not request restore on close');
    hidden(p); frame();
    if (focused.length !== 1 || focused[0] !== 'desktopModelPicker-trigger-' + p.sessionId) {
      throw Error(label + ' wrong owner or repeated focus');
    }
    focused.length = 0;
  };
  const trigger = (p, action, same) => {
    if (action === 'model') p.chooseModel(same ? p.model : { provider: 'qa', modelId: 'next' });
    else { p.pane = 'effort'; p.chooseEffort(same ? 'high' : 'low'); }
  };
  // 先以键盘访问主栏，再触摸右栏。两个实例的菜单轮次与模型相同，焦点锚点必须带会话。
  for (const keyboard of [true, false]) {
    for (const action of ['model', 'effort']) {
      for (const same of [true, false]) {
        const p = make(keyboard ? 'main' : 'dock', keyboard);
        const label = [keyboard ? 'keyboard' : 'pointer', action, same ? 'same' : 'different'].join(' ');
        const before = calls.length;
        trigger(p, action, same);
        if (calls.length !== before + (same ? 0 : 1)) throw Error(label + ' unexpected submission count');
        if (!same) {
          if (!p.saving || !p.opened || frames.length) throw Error(label + ' closed before the reply');
          p.result(''); await Promise.resolve();
        }
        finish(p, label);
      }
    }
  }
  for (const action of ['model', 'effort']) {
    const busy = make('dock');
    busy.busy = true;
    trigger(busy, action, true);
    if (!busy.opened || busy.restoreAfterHide) throw Error('busy ' + action + ' changed focus');
    const failed = make('dock');
    trigger(failed, action, false);
    failed.result('failed'); await Promise.resolve();
    if (!failed.opened || failed.saving || failed.restoreAfterHide || toasts.pop() !== 'failed') throw Error('selection failure');
    for (const reason of ['outside', 'closed', 'reopen', 'session']) {
      const p = make('dock');
      trigger(p, action, false);
      if (reason === 'outside') p.dismissPopup(1)({ reason: 1, dismiss() {} });
      if (reason === 'closed') p.close(false);
      if (reason === 'reopen') { p.close(false); p.popupSerial++; p.opened = true; }
      if (reason === 'session') { p.sessionId = 'third'; p.sessionChanged(); }
      p.result(''); await Promise.resolve();
      if (p.restoreAfterHide || (reason === 'reopen' && !p.opened)) throw Error('stale ' + reason + ' reclaims focus');
      hidden(p); frame();
      if (focused.length) throw Error('stale ' + reason + ' focused a trigger');
    }
  }
}

function checkFocusReplay(model) {
  const errors = [];
  try {
    const src = ['pickerKey', 'focusAfterRender', 'refocusTrigger', 'close', 'cancelFocusPending', 'clearRowFeedback', 'popupState', 'dismissPopup',
      'canReturnToRoot', 'back', 'selectedModel'].map((n) => grabMethod(model, n)).join('\n');
    let now = 0, seq = 0, calls = [], throwFocus = false;
    const frames = [];
    const frame = () => { for (const run of frames.splice(0)) run(); };
    const timers = new Map();
    const advance = (ms) => {
      for (const target = now + ms; ;) {
        let best = null;
        for (const [id, t] of timers) if (t.at <= target && (!best || t.at < best[1].at)) best = [id, t];
        if (!best) { now = target; return; }
        timers.delete(best[0]); now = best[1].at; best[1].fn();
      }
    };
    const ctx = {
      setTimeout: (fn, ms = 0) => { const id = ++seq; timers.set(id, { fn, at: now + Math.max(0, Number(ms) || 0) }); return id; },
      clearTimeout: (id) => { timers.delete(id); },
      StartupFrameCallback: class { constructor(run) { this.run = run; } },
      $r: (n) => 'r:' + n, DismissReason: { PRESS_BACK: 0, TOUCH_OUTSIDE: 1 },
    };
    const Probe = runInNewContext(stripTypeScriptTypes('class P {\n' + src + '\nsyncAnnouncement() {}\nreleasePopupViewport() {}\ncancelPopupMeasurement() {}\n}\nP'), ctx);
    const reset = (patch) => {
      calls = []; throwFocus = false; timers.clear(); frames.length = 0; now = 0;
      const p = Object.assign(new Probe(), { sessionId: 's', opened: true, pane: 'models', hoverKey: '', focusKey: '', focusTimer: -1, focusToken: 0, popupSerial: 1 }, patch);
      p.getUIContext = () => ({ postFrameCallback: cb => frames.push(cb.run), getFocusController: () => ({ requestFocus: (id) => {
        calls.push(id);
        if (throwFocus) { const e = new Error('unfocusable ancestor'); e.code = 150002; throw e; }
      } }) });
      return p;
    };
    const run = (label, body) => { try { body(); } catch (e) { errors.push(label + '：' + (e && e.message ? e.message : String(e))); } };
    const eq = (label, want) => { if (JSON.stringify(calls) !== JSON.stringify(want)) errors.push(label + '（实际：' + JSON.stringify(calls) + '）'); };
    run('requestFocus 抛 150002 异常外冒', () => {
      const p = reset({ sessionId: 'a' }); throwFocus = true; p.focusAfterRender('search'); advance(500);
      eq('抛错前未按预期尝试聚焦 search', ['desktopModelPicker-search-a']);
    });
    run('close(true) 回焦流程异常', () => {
      const p = reset({ sessionId: 'b', pane: 'root' }); p.close(true);
      if (p.opened !== false) errors.push('close(true) 未关闭菜单');
      frame(); advance(500); eq('未收起前不能抢焦', []);
      p.popupState(1)({ isVisible: false });
      eq('隐藏回调内不直接还焦', []);
      frame(); eq('下一帧未回焦 trigger', ['desktopModelPicker-trigger-b']);
      p.popupState(1)({ isVisible: false });
      advance(500); frame(); eq('重复隐藏不重复还焦', ['desktopModelPicker-trigger-b']);
    });
    run('祖先不可聚焦时不能重复请求', () => {
      const p = reset({});
      throwFocus = true;
      p.close(true); p.popupState(1)({ isVisible: false });
      frame(); advance(500); frame();
      eq('祖先拒绝只尝试一次', ['desktopModelPicker-trigger-s']);
      if (frames.length || timers.size) errors.push('祖先拒绝后不再排队');
    });
    run('系统 Esc 和外部关闭', () => {
      for (const reason of [0, 1]) {
        const p = reset({ sessionId: 'keyboard', hasTeam: true });
        let dismissed = 0;
        p.dismissPopup(1)({ reason, dismiss() { dismissed++; } });
        if (dismissed !== 1) errors.push('空目录系统返回未关闭弹层');
        p.popupState(1)({ isVisible: false });
        frame(); advance(500);
        eq('只有系统返回回焦，外部点击不得回焦', reason ? [] : ['desktopModelPicker-trigger-keyboard']);
      }
      const outside = reset({});
      outside.close(false);
      outside.popupState(1)({ isVisible: false });
      frame(); advance(500); eq('只有系统返回回焦，外部关闭不抢焦点', []);
      const p = reset({});
      p.close(true);
      p.dismissPopup(1)({ reason: 1, dismiss() {} });
      p.popupState(1)({ isVisible: false });
      frame(); advance(500); eq('外部点按撤销已预约的回焦', []);
    });
    run('过期隐藏回调不能关新菜单', () => {
      const p = reset({});
      p.close(true); p.popupState(1)({ isVisible: false });
      p.cancelFocusPending(); p.popupSerial++; p.opened = true;
      p.popupState(1)({ isVisible: false });
      if (!p.opened) errors.push('旧弹层退场关闭了新弹层');
      frame(); eq('重开后旧弹层不得还焦', []);
    });
    for (const [reason, mutate] of [
      ['外点', p => p.dismissPopup(1)({ reason: 1, dismiss() {} })],
      ['轮次', p => p.popupSerial++], ['已重开', p => { p.opened = true; }],
      ['会话', p => { p.sessionId = 'other'; }], ['忙碌', p => { p.busy = true; }],
    ]) {
      run('下一帧取消：' + reason, () => {
        const p = reset({});
        p.close(true); p.popupState(1)({ isVisible: false });
        mutate(p);
        frame(); advance(500); eq('过期回焦：' + reason, []);
      });
    }
    for (const [label, mutate, want] of [
      ['会话变化后旧轮计时器', (p) => { p.sessionId = 'new'; }, []],
      ['菜单面板变化后旧轮计时器', (p) => { p.pane = 'team'; }, []],
      ['菜单关闭后旧轮计时器', (p) => { p.opened = false; }, []],
      ['旧轮 focusToken 失效计时器', (p) => { const stale = [...timers.values()].map((t) => t.fn); p.focusAfterRender('search'); for (const f of stale) f(); }, ['desktopModelPicker-search-s']],
    ]) {
      run(label + '仍聚焦异常', () => {
        const p = reset({ sessionId: 's' }); p.focusAfterRender('search'); mutate(p); advance(500); eq(label + '仍聚焦', want);
      });
    }
    if (errors.length === 0 && calls.length === 0) errors.push('焦点回放未观测到任何聚焦调用');
  } catch (err) {
    errors.push('焦点动态回放无法执行：' + (err && err.message ? err.message : String(err)));
  }
  return errors;
}

/**
 * R534/R545 边界回放：用真实 DesktopConversationPane 的常量与工具行宽度方法，
 * 在 32–47vp 等边界上验证 composerControlWrap 按模型 46vp 最小宽度判折行；
 * .row 固定 gap 12；内容盒 innerWidth <= 560 时子组 .modes/.trailing 内部 gap 12→8，
 * .standardControls 内右槽控件到模型固定 12（不随紧凑降 8）。
 */
function checkPaneWrapReplay(pane) {
  const errors = [];
  try {
    const names = ['composerToolbarGap', 'composerToolbarInnerWidth', 'composerPermissionCompact',
      'composerHasPermission', 'composerPlanActive', 'composerLeadingFixedWidth', 'composerActionsWidth',
      'composerTrailingFixedWidth', 'composerTrailingSlotWidth', 'composerInlineModelWidth', 'composerControlWrap'];
    const paneMethods = new Set(Array.from(pane.matchAll(/^  private ([A-Za-z0-9_]+)\(/gm), (m) => m[1]));
    const grabbed = new Set();
    const srcParts = [];
    const queue = [...names];
    while (queue.length > 0) {
      const name = queue.shift();
      if (grabbed.has(name)) continue;
      const method = grabMethod(pane, name);
      grabbed.add(name);
      srcParts.push(method);
      for (const m of method.matchAll(/this\.([A-Za-z0-9_]+)\(/g)) {
        const dep = m[1];
        if (dep !== 'composerShowsStop' && dep !== 'composerShowsPrimary' && paneMethods.has(dep) && !grabbed.has(dep)) {
          queue.push(dep);
        }
      }
    }
    const consts = [];
    for (const m of pane.matchAll(/^const ([A-Z][A-Z0-9_]*): number = ([^;]+);$/gm)) {
      consts.push(`const ${m[1]} = ${m[2]};`);
    }
    for (const required of ['COMPOSER_DOCK_INSET', 'COMPOSER_TOOLBAR_GAP', 'COMPOSER_TOOLBAR_GAP_COMPACT',
      'COMPOSER_TOOLBAR_COMPACT_WIDTH', 'COMPOSER_TOOLBAR_BUTTON', 'COMPOSER_MODEL_PICKER_MIN_WIDTH',
      'COMPOSER_PERMISSION_COMPACT_WIDTH', 'COMPOSER_VOICE_TRIGGER_WIDTH']) {
      if (!consts.some((line) => line.startsWith('const ' + required + ' ='))) {
        throw new Error('缺少常量：' + required);
      }
    }
    const ctx = { FlexWrap: { Wrap: 'Wrap', NoWrap: 'NoWrap' } };
    const Probe = runInNewContext(stripTypeScriptTypes(
      consts.join('\n') + '\nclass P {\n' + srcParts.join('\n') + '\ncomposerShowsStop() { return false; }\n' +
      'composerShowsPrimary() { return false; }\n}\nP'), ctx);
    const probe = (patch) => Object.assign(new Probe(), {
      composerToolbarWidth: 0, embedded: false, composerVoiceExpanded: false, sessionId: 's',
      snapshot: { sessionId: 's', loading: false, permissions: [], planMode: false },
      inputLeftWidth: 0, inputRightWidth: 0, composerPermissionWidth: 0, composerPlanWidth: 0,
    }, patch);
    const widthFor = (p, target) => {
      for (let w = 1; w <= 900; w++) {
        p.composerToolbarWidth = w;
        if (p.composerInlineModelWidth() === target) return w;
      }
      return -1;
    };
    const eq = (label, got, want) => {
      if (got !== want) errors.push(`${label}（实际 ${got}，应为 ${want}）`);
    };
    const roomAt = (width, patch, left, right) => probe({
      ...patch, composerToolbarWidth: width, inputLeftWidth: left, inputRightWidth: right,
    }).composerInlineModelWidth();
    const gapAt = (width) => probe({ composerToolbarWidth: width }).composerToolbarGap();

    // R545：@container(max-width:560px) 量 .row 内容盒（量宽减左右 16 内边距）且含 560。
    for (const [width, gap] of [[0, 12], [575, 8], [576, 8], [577, 12], [760, 12]]) {
      eq(`工具行 ${width}vp 的 gap`, gapAt(width), gap);
    }
    const stopAndSend = { composerShowsStop: () => true, composerShowsPrimary: () => true };
    for (const [label, width, gap, inner] of [['紧凑', 500, 8, 484], ['常规', 760, 12, 744]]) {
      const base = inner - 32 - 12 - (28 + gap);
      eq(`${label}基准模型槽预算`, roomAt(width, {}, 0, 0), base);
      eq(`${label}左槽 .modes 成本`, roomAt(width, {}, 60, 0), base - (60 + gap));
      eq(`${label}右槽 .standardControls 到模型固定 12`, roomAt(width, {}, 0, 40), base - (40 + 12));
      eq(`${label}左右槽成本`, roomAt(width, {}, 60, 40), base - (60 + gap) - (40 + 12));
      eq(`${label}停止+发送成本`, roomAt(width, stopAndSend, 0, 0), base - (64 + 2 * gap));
    }

    const cases = [
      ['基准', {}], ['嵌入聊天', { embedded: true }],
      ['有权限药丸', { snapshot: { sessionId: 's', loading: false, permissions: [{ value: 'ask' }], planMode: false },
        composerPermissionWidth: 96 }],
      ['有停止+发送', { composerShowsStop: () => true, composerShowsPrimary: () => true }],
      ['有左右第三方槽', { inputLeftWidth: 60, inputRightWidth: 40 }],
    ];
    for (const [label, patch] of cases) {
      for (const target of [0, 31, 32, 33, 40, 43, 44, 45, 46, 47, 80, 455, 456, 500]) {
        const p = probe(patch);
        const w = widthFor(p, target);
        if (w < 0) { errors.push(`${label}：找不到分给模型 ${target}vp 的工具行宽度`); continue; }
        const want = target >= 46 ? 'NoWrap' : 'Wrap';
        let got;
        try { got = p.composerControlWrap(); } catch (e) { got = 'throw:' + e.message; }
        if (got !== want) {
          errors.push(`${label}：模型槽 ${target}vp（工具行 ${w}vp）应为 ${want}，实际 ${got}`);
        }
      }
    }
  } catch (err) {
    errors.push('工具行折行边界回放无法执行：' + (err && err.message ? err.message : String(err)));
  }
  return errors;
}

/**
 * R597 弹层宽度回放：打开时读一次窗口宽度并订阅 windowSizeChange，关闭/卸载释放；
 * 渲染期 popupWidth 只读 @State viewportWidth，不再同步查窗口。覆盖 root/team 240、
 * models/effort 内容宽、上限 420 与 24 边距、重复渲染不查窗口或量字、缩放实时重排、无宿主/异常回退。
 */
function checkPopupWidthReplay(model) {
  const errors = [];
  try {
    const consts = [];
    for (const m of model.matchAll(/^const (MODEL_PICKER_[A-Z0-9_]+): number = ([^;]+);$/gm)) {
      consts.push(`const ${m[1]} = ${m[2]};`);
    }
    for (const required of ['MODEL_PICKER_ROOT_WIDTH', 'MODEL_PICKER_PANE_WIDTH', 'MODEL_PICKER_VIEWPORT_INSET']) {
      if (!consts.some((line) => line.startsWith('const ' + required + ' ='))) {
        throw new Error('缺少常量：' + required);
      }
    }
    const listener = grabField(model, 'viewportChanged');
    const fontListener = sliceBetween(model, 'class DesktopModelFontListener extends EnvironmentCallback {', ['\n@Component']);
    const methods = ['popupWidth', 'readPopupViewport', 'watchPopupViewport', 'releasePopupViewport',
      'measurePopupBatch', 'cancelPopupMeasurement', 'watchPopupFont', 'back',
      'popupLabelWidth', 'captionText', 'providerName', 'issueWidth', 'modelListWidth', 'effortListWidth',
      'refreshPopupWidth', 'updateResults', 'canSearch', 'selectedModel', 'effortName', 'catalogChanged',
      'issueText', 'retryLabel', 'effortChoices', 'effortLabel', 'effortKey', 'focusEffortPart', 'chooseEffort', 'pendingEffort',
      'syncHighlight', 'highlightModel', 'badgeTone', 'badgeInk', 'badgeFill', 'badgeStroke', 'badgeInset',
      'triggerTextWidth', 'expandedTriggerWidth', 'compactTrigger', 'triggerContentSize', 'triggerSize',
      'notePickerPointer', 'focusEnteredPane', 'moveModel', 'revealModel', 'popupKey', 'triggerKey', 'canReturnToRoot',
      'popupMaxHeight', 'contentHeight', 'hasNotices', 'noticeLimit', 'listLimit', 'syncStuckProvider', 'isHighlighted',
      'effortNavigation', 'revealEffort', 'searchPosition', 'triggerAccessibilityText', 'triggerEffortCaption',
      'supportsEffort', 'effortCaption', 'modelCaption',
      'hasAlternateRoot', 'openAlternateRoot', 'clickTrigger',
      'effortWidthChanged', 'syncAnnouncement', 'drill', 'focusCurrentPane', 'rowPart',
      'show', 'close', 'aboutToDisappear'].map((n) => grabMethod(model, n)).join('\n');
    let windowPx = 2400, heightPx = 1600;
    let mode = 'ok';
    let findCalls = 0, rectCalls = 0, onCalls = 0, offCalls = 0;
    const listenerSet = new Set();
    const owner = {
      getWindowProperties: () => {
        rectCalls += 1;
        if (mode === 'throwRect') throw new Error('no window rect');
        return { windowRect: { width: windowPx, height: heightPx } };
      },
      on: (event, fn) => {
        if (event !== 'windowSizeChange') throw new Error('监听事件名应为 windowSizeChange：' + event);
        onCalls += 1;
        if (mode === 'throwOn') throw new Error('subscribe failed');
        listenerSet.add(fn);
      },
      off: (event, fn) => {
        if (event !== 'windowSizeChange') throw new Error('解绑事件名应为 windowSizeChange：' + event);
        offCalls += 1;
        listenerSet.delete(fn);
      },
    };
    const measured = [];
    const focus = [];
    const timers = new Map(), fonts = new Map();
    const frames = [], revealed = [], chosen = [];
    let nextID = 0, scale = 1, weight = 1;
    const app = {
      on(event, cb) { if (event !== 'environment') throw Error(event); fonts.set(++nextID, cb); return nextID; },
      async off(event, id) { if (event === 'environment') fonts.delete(id); },
    };
    const ctx = {
      SourceType: { Mouse: 'mouse' }, SourceTool: { Finger: 'finger', Pen: 'pen', MOUSE: 'mouse', TOUCHPAD: 'pad' },
      EnvironmentCallback: class {},
      StartupFrameCallback: class { constructor(run) { this.run = run; } },
      ScrollAlign: { AUTO: 'nearest' }, KeyType: { Down: 'down' },
      KeyCode: { KEYCODE_ENTER: 'enter', KEYCODE_TAB: 'tab', KEYCODE_ESCAPE: 'escape', KEYCODE_F10: 'f10', KEYCODE_MENU: 'menu', KEYCODE_DPAD_DOWN: 'down', KEYCODE_DPAD_UP: 'up' },
      setTimeout(fn) { timers.set(++nextID, fn); return nextID; },
      clearTimeout(id) { timers.delete(id); },
      Fs: { MICRO: 11, CAPTION: 12, COMPACT: 13 },
      $r: (id) => id.includes('desktop_model_picker_') ? { id } : id,
      Color: { Transparent: 'transparent' }, getString: (o, k) => o?.[k],
      desktopLocalizedText: (badge) => badge?.text ?? '',
      desktopModelEffort: (row, id) => row.effortLabels[row.efforts.indexOf(id)] ?? id,
      desktopModelMatches: (row, selection) => row.provider === selection?.provider && row.modelId === selection?.modelId,
      desktopFilterModelGroups: (groups, query) => groups.map(group => ({
        ...group, models: group.models.filter(row => row.modelName.includes(query))
      })).filter(group => group.models.length > 0),
      window: {
        findWindow: () => {
          findCalls += 1;
          if (mode === 'throwWindow') throw new Error('no owner window');
          return owner;
        },
      },
    };
    const Probe = runInNewContext(stripTypeScriptTypes(
      consts.join('\n') + '\n' + fontListener + '\nclass P {\n' + listener + '\n' + methods +
      '\nclearRowFeedback() {}\ncancelFocusPending() {}\n' +
      'focusAfterRender(part) { focus.push(part); }\n}\nP'), { ...ctx, focus });
    const catalog = (models, name = 'QA 合成供应商 A') => ({
      models, groups: [{ id: 'qa', name, models }], failures: [],
      byProvider: new Map([['qa', new Map(models.map(row => [row.modelId, row]))]])
    });
    const long = { provider: 'qa', modelId: 'long', modelName: 'Long' };
    const make = (patch) => {
      const p = Object.assign(new Probe(), {
        pane: 'models', query: '', opened: false, keyboard: false, chooseVersion: 0, popupSerial: 0,
        popupLabelWidths: new Map(), catalog: catalog([long]), problem: '', teamProblem: '',
        popupMeasureTimer: -1, popupFontPixels: 0, popupFontListener: -1,
        viewportWidth: 0, viewportHeight: 0, noticeHeight: 0, viewportWindow: undefined, onLoad: () => {},
        scroller: { scrollToItemInGroup(...args) { revealed.push(args); } },
        chooseModel: row => chosen.push(row.modelId), submit: target => chosen.push(target.effort),
      }, patch);
      p.getUIContext = () => ({
        getWindowName: () => (mode === 'noname' ? '' : 'qa-window'),
        postFrameCallback: frame => frames.push(frame.run),
        getHostContext: () => ({ getApplicationContext: () => app, resourceManager: {
          getStringSync(id, a, b, c, d) {
            if (id.endsWith('_search_position')) return [a, b, c, d].join('/');
            if (id.endsWith('_current_effort')) return a + ':' + b;
            if (id.endsWith('_current')) return a;
            if (id.endsWith('_action_error')) return 'Error ' + a;
            if (id.endsWith('_provider_warning')) return a + ' failed ' + b;
            return id;
          }
        } }),
        px2vp: (value) => value / 2,
        fp2px: value => value * 2 * scale,
        getMeasureUtils: () => ({ measureText: ({ textContent, fontSize, fontWeight }) => {
          measured.push([textContent, fontSize, fontWeight]);
          if (textContent === 'throws') throw Error('unavailable');
          if (textContent === 'invalid') return NaN;
          // 2 px/vp。使用分数宽度暴露错误换算或向下取整。
          return 2 * scale * weight * ({ Long: 600, Medium: 218.25, Mid: 210, Badge: 36, Heading: 250, 'Error Warning': 260, 'Company failed Warning': 245, 'Error Narrow': 187, Low: 29, High: 34, 'app.string.desktop_common_retry': 29, 'app.string.desktop_chat_model_reload': 48 }[textContent] ?? 80);
        } }),
      });
      return p;
    };
    const eq = (label, got, want) => {
      if (got !== want) errors.push(`${label}（实际 ${got}，应为 ${want}）`);
    };
    const resize = (px) => {
      windowPx = px;
      for (const fn of listenerSet) fn({ width: px });
    };
    // 1) 打开：只查一次窗口并订阅，初始宽度按视口收窄。
    windowPx = 760; mode = 'ok';
    const p = make({});
    p.show(false);
    eq('打开后 opened', p.opened, true);
    eq('打开时 findWindow 次数', findCalls, 1);
    eq('打开时读取窗口属性次数', rectCalls, 1);
    eq('打开时订阅 windowSizeChange 次数', onCalls, 1);
    eq('打开后订阅数', listenerSet.size, 1);
    eq('打开后模型面板宽度（380vp）', p.popupWidth(), 356);
    eq('渲染 root 宽度（380vp）', (p.pane = 'root', p.popupWidth()), 240);
    eq('渲染 team 宽度（380vp）', (p.pane = 'team', p.popupWidth()), 240);
    eq('渲染 effort 宽度（380vp）', (p.pane = 'effort', p.popupWidth()), 356);
    // 2) 渲染期重复取值（搜索逐字符重绘）：不得再同步查窗口。
    for (let i = 0; i < 64; i++) { p.pane = i % 2 === 0 ? 'models' : 'effort'; p.popupWidth(); }
    eq('重复渲染不增加 findWindow 次数', findCalls, 1);
    eq('重复渲染不增加窗口属性读取次数', rectCalls, 1);
    // 3) 宽度边界：444/443、264、240、极小视口下限 1；缩放后实时重排。
    p.pane = 'models';
    resize(2400); eq('常规视口 models 宽度', p.popupWidth(), 420);
    resize(888); eq('444vp models 宽度', p.popupWidth(), 420);
    resize(886); eq('443vp models 宽度', p.popupWidth(), 419);
    resize(528); eq('264vp models 宽度', p.popupWidth(), 240);
    resize(480); eq('240vp root 宽度', (p.pane = 'root', p.popupWidth()), 216);
    eq('240vp models 宽度', (p.pane = 'models', p.popupWidth()), 216);
    resize(40); eq('20vp 极小视口宽度下限', p.popupWidth(), 1);
    eq('缩放事件未重新 findWindow', findCalls, 1);
    if (rectCalls < 2) errors.push('窗口缩放事件未重新读取窗口宽度');
    // 4) 读取抛错：保留上次值且不外抛。
    const beforeThrow = p.popupWidth();
    mode = 'throwRect';
    let threw = false;
    try { resize(760); } catch (_) { threw = true; }
    eq('窗口属性读取抛错不外抛', threw, false);
    eq('窗口属性读取抛错时保留上次宽度', p.popupWidth(), beforeThrow);
    mode = 'ok';
    // 5) 关闭释放订阅并清缓存；重新打开恢复最新尺寸；aboutToDisappear 同样释放。
    resize(760);
    p.close(false);
    eq('close 后 opened', p.opened, false);
    eq('close 后取消订阅', listenerSet.size, 0);
    eq('close 后 off 次数', offCalls, 1);
    eq('close 后视口缓存归零（回退目标宽）', p.popupWidth(), 420);
    resize(1200);
    eq('关闭后视口变化不影响缓存', p.viewportWidth, 0);
    windowPx = 760;
    p.show(false);
    eq('重新打开后宽度使用最新视口', p.popupWidth(), 356);
    eq('重新打开不叠加订阅', listenerSet.size, 1);
    eq('两次打开合计 findWindow 次数', findCalls, 2);
    p.show(false);
    eq('再次 show 切换关闭后取消订阅', listenerSet.size, 0);
    p.show(false);
    p.aboutToDisappear();
    eq('aboutToDisappear 后取消订阅', listenerSet.size, 0);
    eq('aboutToDisappear 后视口缓存归零', p.viewportWidth, 0);
    // 6) 无宿主窗口名 / findWindow 抛错 / 订阅抛错：不残留订阅，回退固定目标宽。
    for (const failMode of ['noname', 'throwWindow', 'throwOn']) {
      mode = failMode;
      const fallback = make({});
      const findBefore = findCalls;
      let showThrew = false;
      try { fallback.show(false); } catch (_) { showThrew = true; }
      eq(`${failMode} 打开不外抛`, showThrew, false);
      eq(`${failMode} 不残留订阅`, listenerSet.size, 0);
      if (failMode === 'noname') eq('noname 不查 findWindow', findCalls, findBefore);
      eq(`${failMode} 回退 root 宽度`, (fallback.pane = 'root', fallback.popupWidth()), 240);
      eq(`${failMode} 回退 models 宽度`, (fallback.pane = 'models', fallback.popupWidth()), 420);
      fallback.close();
    }
    mode = 'ok';
    // 7) R706 五个短模型、徽章、分组头、异常行、筛选和推理强度。聚焦只随 drill，调宽不重置。
    windowPx = 2400;
    const short = ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon'].map(name => ({
      provider: 'qa', modelId: name, modelName: 'QA 模型 ' + name
    }));
    const q = make({ catalog: catalog(short) });
    q.show(true);
    eq('短模型收窄到下限', q.popupWidth(), 240);
    const medium = { provider: 'qa', modelId: 'mid', modelName: 'Medium', badge: { text: 'Badge' },
      supportsReasoning: true, efforts: ['low', 'high'], effortLabels: ['Low', 'High'], defaultEffort: 'low' };
    q.catalog = catalog([...short, medium, long]);
    q.catalogChanged();
    eq('长模型上限', q.popupWidth(), 420);
    q.updateResults('Medium');
    eq('含徽章和勾选槽的中间宽度', q.popupWidth(), 319);
    eq('名称 13/400', measured.some(([s, f, w]) => s === 'Medium' && f === 13 && w === 400), true);
    eq('徽章 11/500', measured.some(([s, f, w]) => s === 'Badge' && f === 11 && w === 500), true);
    for (const [tone, ink, fill] of [
      [undefined, 'desktop_surface_label_tertiary', 'transparent'],
      ['neutral', 'desktop_surface_label_secondary', 'composer_selector_fill'],
      ['info', 'desktop_state_business_primary', 'desktop_state_business_background'],
      ['warning', 'desktop_state_warn_primary', 'desktop_surface_warn_tint'],
      ['success', 'desktop_state_success_primary', 'desktop_state_success_background'],
    ]) {
      const choice = { ...medium, badge: { text: 'Badge', tone } };
      const resolved = q.badgeTone(choice);
      eq('标签未指定 tone 时使用 outline', resolved, tone ?? 'outline');
      eq('标签描边 ' + tone, q.badgeStroke(choice), tone === undefined ? 1 : 0);
      eq('标签字色 ' + tone, q.badgeInk(resolved), 'app.color.' + ink);
      eq('标签底色 ' + tone, q.badgeFill(resolved), fill === 'transparent' ? fill : 'app.color.' + fill);
      eq('测宽包含外轮廓 ' + tone, q.badgeInset(choice), tone === undefined ? 22 : 20);
    }
    const sizing = make({ availableTriggerWidth: 339, catalog: catalog([medium]), selection: { provider: 'qa', modelId: 'mid' } });
    eq('触发器包含轮廓与真实字号', sizing.compactTrigger(), true);
    sizing.availableTriggerWidth = 339.25;
    eq('刚好容纳徽章显示正常触发器', sizing.compactTrigger(), false);
    eq('含徽章及推理等级真实触发器宽度', sizing.expandedTriggerWidth(), 339.25);
    const huge = { ...medium, modelName: 'Long' };
    sizing.catalog = catalog([huge]);
    for (const room of [0, 28, 44, 45, 46, 359.5, 360, 500]) {
      sizing.availableTriggerWidth = room;
      eq('超长模型整颗触发器上限', sizing.expandedTriggerWidth(), 360);
      eq('按整钮 360 判断折叠 ' + room, sizing.compactTrigger(), room < 360);
      eq('窄态占用 46 ' + room, sizing.triggerSize().width, room < 360 ? 46 : undefined);
      eq('超长名称内盒 ' + room, sizing.triggerContentSize().width, room < 360 ? undefined : 348);
    }
    sizing.availableTriggerWidth = -1;
    eq('未取到可用宽时仍限长名内盒', sizing.triggerContentSize().width, 348);
    sizing.catalog = catalog([medium]);
    eq('短名宽度不人为校准', sizing.triggerContentSize().width, undefined);
    const beforeMeasure = measured.length;
    for (let i = 0; i < 64; i++) {
      q.updateResults(i % 2 ? 'Med' : 'QA');
      eq('反复筛选沿用宽度', q.popupWidth(), i % 2 ? 319 : 240);
    }
    resize(600); eq('中间宽度受视口限制', q.popupWidth(), 276);
    resize(2400); eq('恢复视口后恢复内容宽', q.popupWidth(), 319);
    eq('重复搜索/重绘/调整窗口不重复测字', measured.length, beforeMeasure);
    q.updateResults('absent'); eq('空态宽度', q.popupWidth(), 240);
    q.catalog = catalog(short, 'Heading');
    q.updateResults(''); eq('标题也参与宽度', q.popupWidth(), 272);
    q.problem = 'Warning'; q.syncAnnouncement(); eq('错误行留重试位', q.popupWidth(), 317);
    eq('模型页文案使用重试', q.retryLabel(), 'app.string.desktop_common_retry');
    q.problem = ''; q.syncAnnouncement(); eq('错误恢复', q.popupWidth(), 272);
    q.catalog = catalog([medium, ...short]); q.selection = { provider: 'qa', modelId: 'mid' };
    q.drill('effort');
    eq('推理强度短列表', q.popupWidth(), 240);
    eq('推理强度聚焦默认选项', focus.at(-1), 'effort-low');
    medium.effortLabels[1] = 'Medium'; q.catalogChanged();
    eq('推理强度更新', q.popupWidth(), 261);
    medium.effortLabels[1] = 'Long'; q.effortWidthChanged();
    eq('推理强度长标签上限', q.popupWidth(), 420);
    q.drill('models'); eq('回模型页恢复内容宽', q.popupWidth(), 319);
    eq('聚焦搜索框', focus.at(-1), 'search');
    resize(480); eq('窗口缩小时保留搜索焦点', focus.length, 2);
    resize(2400);
    for (const modelName of ['throws', 'invalid']) {
      q.catalog = catalog([{ ...long, modelName }]); q.catalogChanged();
      eq('测量异常保留安全上限 ' + modelName, q.popupWidth(), 420);
    }
    q.close(); eq('关闭释放文字缓存', q.popupLabelWidths.size, 0);
    q.catalog = catalog(short); q.show(false);
    eq('重开忽略上次异常宽度', q.popupWidth(), 240);
    q.aboutToDisappear(); eq('卸载释放文字缓存', q.popupLabelWidths.size, 0);
    eq('卸载注销字体监听', fonts.size, 0);

    // R804：搜索重置显式索引，重载保留并限幅。后帧只滚动最新一组结果。
    frames.length = 0;
    const chosenModel = { provider: 'qa', modelId: 'Gamma', effort: '' };
    const search = make({ catalog: catalog(short), selection: chosenModel });
    search.show(true);
    search.drill('models');
    eq('首次进入落到当前项', search.highlighted, 2);
    search.updateResults('Delta', 0);
    search.updateResults('', 0);
    eq('清空查询停在首项', search.highlighted, 0);
    search.searchFocused = true;
    search.popupKey({ type: 'down', keyCode: 'enter' });
    eq('清空后提交第一项', chosen.pop(), 'Alpha');
    search.popupKey({ type: 'down', keyCode: 'down' });
    search.catalogChanged();
    eq('重载保持键盘高亮', search.highlighted, 1);
    search.catalog.groups = [{ id: 'first', name: 'First', models: short.slice(0, 1) },
      { id: 'second', name: 'Second', models: short.slice(1) }];
    search.catalogChanged();
    for (const run of frames.splice(0)) run();
    eq('过期帧不能重复滚动', revealed.length, 2);
    eq('重载后跨组定位', JSON.stringify(revealed.at(-1)), '[1,0,false,"nearest"]');
    search.updateResults('absent', 0);
    eq('空搜索无高亮', search.highlighted, -1);
    search.updateResults('', 0);
    search.moveModel(-1);
    search.catalog.groups = [{id: 'qa', name: 'QA', models: short.slice(0, 2)}];
    search.catalogChanged();
    eq('重载后高亮限幅', search.highlighted, 1);
    search.searchFocused = false;
    eq('重试键盘不提交模型', search.popupKey({ type: 'down', keyCode: 'tab' }), false);
    search.focusedModel = search.rowPart(short[0]);
    search.popupKey({ type: 'down', keyCode: 'enter' });
    eq('行焦点优先于鼠标高亮', chosen.pop(), 'Alpha');
    search.catalog = catalog(short.slice(0, 3));
    search.catalogChanged();
    eq('搜索关闭恢复已选', search.highlighted, 2);
    eq('搜索关闭重新聚焦', focus.at(-1), search.rowPart(short[2]));
    search.catalog.failures = [{id: 'third', name: 'Company', message: 'Warning'}];
    search.catalogChanged();
    eq('警告测量完整译文含重试', search.popupWidth(), 302);
    search.close();
    const beforeScroll = revealed.length;
    for (const run of frames.splice(0)) run();
    eq('关闭后旧回调不滚动', revealed.length, beforeScroll);

    for (const provider of ['deepseek-account', 'deepseek-official', 'third']) {
      const option = { ...medium, provider, efforts: ['off', 'high'], effortLabels: ['Long', 'High'], defaultEffort: 'high' };
      const current = { provider, modelId: 'mid', effort: 'off' };
      const modelCatalog = { ...catalog([option]), byProvider: new Map([[provider, new Map([['mid', option]])]]) };
      const e = make({ catalog: modelCatalog, selection: current });
      e.show(true);
      e.drill('effort');
      const hide = provider !== 'third';
      eq('官方隐藏非默认 Off ' + provider, e.effortChoices().join(','), hide ? 'high' : 'off,high');
      eq('隐藏项不参与测宽 ' + provider, e.popupWidth(), hide ? 240 : 420);
      eq('隐藏项不抢焦点 ' + provider, focus.at(-1), hide ? 'effort-high' : 'effort-off');
      eq('保留 effort 原数组与名称', e.effortName('high'), 'High');
      eq('不改原始目录', option.efforts.join(','), 'off,high');
      current.effort = 'high';
      e.chooseEffort('off');
      eq('提交前复核隐藏项', chosen.pop(), hide ? undefined : 'off');
      option.defaultEffort = 'off';
      e.catalogChanged();
      eq('默认 Off 必须保留', e.effortChoices().join(','), 'off,high');
      option.defaultEffort = '';
      e.catalogChanged();
      eq('缺省等级保留提供方默认项', e.effortChoices()[0], '');
      option.defaultEffort = 'high';
      option.efforts = ['high']; option.effortLabels = ['High'];
      e.problem = 'Narrow'; e.syncAnnouncement();
      eq('推理页加载失败重算宽度', e.popupWidth(), 263);
      eq('推理页文案使用重新加载', e.retryLabel(), 'app.string.desktop_chat_model_reload');
      e.problem = ''; e.syncAnnouncement();
      eq('推理重载恢复短宽度', e.popupWidth(), 240);
      e.pendingSelection = { provider, modelId: 'mid', effort: 'low' };
      eq('等待态匹配精确等级', e.pendingEffort('low'), true);
      eq('不误标旧等级', e.pendingEffort('high'), false);
      e.pendingSelection.provider = 'stale';
      eq('不误标跨提供方', e.pendingEffort('low'), false);
      e.pendingSelection = { provider, modelId: 'other', effort: 'low' };
      eq('不误标同提供方其他模型', e.pendingEffort('low'), false);
      e.catalog = catalog([]);
      e.catalogChanged();
      eq('无推理模型保持空页', e.effortChoices().length, 0);
      e.close();
    }

    // R806：空目录常规入口与无鼠标备用入口，均回放真实打开/返回逻辑。
    const empty = make({ catalog: catalog([]), hasTeam: true });
    const key = (keyCode, shift = false) => ({ type: 'down', keyCode, getModifierKeyState: () => shift });
    empty.clickTrigger();
    eq('无选择常规点击显示模型页', empty.pane, 'models');
    eq('空态宽度保持 240', empty.popupWidth(), 240);
    empty.triggerKey(key('escape'));
    eq('空态按一次 Esc 直接关闭', empty.opened, false);
    eq('Esc 请求退场还焦', empty.restoreAfterHide, true);
    empty.triggerKey(key('enter')); empty.focusCurrentPane();
    eq('无选择回车打开模型页', empty.pane, 'models');
    eq('空态不可尝试聚焦不存在的返回钮', focus.at(-1), 'popup');
    empty.popupKey(key('tab', true));
    eq('空态 Shift+Tab 直接关闭', empty.opened, false);
    for (const event of [key('menu'), key('f10', true)]) {
      eq('备用入口处理键盘', empty.triggerKey(event), true);
      eq('菜单键或 Shift+F10 进入备用根', empty.pane, 'root');
      empty.drill('team');
      eq('团队路径聚焦开关', focus.at(-1), 'team-switch');
      empty.popupKey(key('escape'));
      eq('团队页返回根菜单', empty.pane, 'root');
      eq('团队页还焦原入口', focus.at(-1), 'team-entry');
      empty.popupKey(key('escape'));
    }
    empty.openAlternateRoot(false, true);
    empty.clickTrigger();
    eq('长按释放不收起菜单', empty.opened, true);
    eq('长按保留根菜单', empty.pane, 'root');
    empty.close();
    const regular = make({ catalog: catalog(short), selection: chosenModel, hasTeam: true });
    eq('已有选中项不占用辅助快捷键', regular.triggerKey(key('menu')), false);
    regular.triggerKey(key('enter'));
    eq('已选模型正常访问根菜单', regular.pane, 'root');
    regular.drill('models'); regular.popupKey(key('escape'));
    eq('已选模型 Esc 只退一级', regular.pane, 'root');
    eq('已选退回根菜单仍打开', regular.opened, true);
    regular.close();

    // R811：根菜单键盘入口轮转与首尾回绕。
    const rootItems = [{ ...long, supportsReasoning: true, efforts: ['low', 'high'],
      effortLabels: ['Low', 'High'], defaultEffort: 'high' }];
    const rootNav = make({ catalog: catalog(rootItems), hasTeam: true, opened: true, pane: 'root',
      focusKey: 'drill-models', selection: { provider: 'qa', modelId: 'long', effort: 'high' } });
    eq('根菜单下移聚焦推理入口', rootNav.popupKey(key('down')), true);
    eq('根菜单下移落点', focus.at(-1), 'effort-entry');
    rootNav.focusKey = 'drill-effort';
    rootNav.popupKey(key('tab'));
    eq('根菜单 Tab 继续前进', focus.at(-1), 'team-entry');
    rootNav.focusKey = 'drill-team';
    rootNav.popupKey(key('down'));
    eq('根菜单末项下移回绕首项', focus.at(-1), 'models-entry');
    rootNav.focusKey = 'drill-models';
    rootNav.popupKey(key('up'));
    eq('根菜单首项上移回绕末项', focus.at(-1), 'team-entry');
    rootNav.close();

    // R808：整卡高度受视口约束。变化来自已订阅的窗口读数，不重新查询尺寸。
    const items = short.map(row => ({ ...row, providerName: 'QA', supportsReasoning: true,
      efforts: ['low', 'high'], effortLabels: ['Low', 'High'], defaultEffort: 'high' }));
    const nav = [];
    const fit = make({ catalog: catalog(items), selection: { ...chosenModel, effort: 'high' },
      effortScroller: { scrollToIndex(...args) { nav.push(args); } } });
    fit.show(true);
    eq('触发器读出当前模型与推理等级', fit.triggerAccessibilityText(), 'QA 模型 Gamma:High');
    eq('常规整卡限高', fit.popupMaxHeight(), 360);
    fit.drill('models');
    eq('扣除内距和搜索框', fit.listLimit(), 321);
    eq('搜索框读出高亮位置', fit.searchPosition(), 'QA 模型 Gamma/QA/3/5');
    fit.highlightModel(0);
    const oldPart = fit.highlightedPart;
    fit.updateResults('Delta', 0);
    eq('同一索引过滤后切换活动身份', fit.highlightedPart !== oldPart && fit.isHighlighted(items[3]), true);
    eq('旧项不再高亮', fit.isHighlighted(items[0]), false);
    fit.updateResults('', 0);
    eq('清除过滤后原首行重新高亮', fit.isHighlighted(items[0]), true);
    fit.updateResults('');
    fit.moveModel(1);
    eq('方向键更新搜索定位', fit.searchPosition(), 'QA 模型 Delta/QA/4/5');
    eq('勾选与高亮区分', fit.isHighlighted(items[2]), false);
    eq('聚焦未选项应铺底', fit.isHighlighted(items[3]), true);
    fit.updateResults('missing', 0);
    eq('空结果清除高亮定位', fit.searchPosition(), '');
    fit.updateResults('', 0);
    heightPx = 600; resize(1600);
    eq('300vp 短窗整卡高度', fit.popupMaxHeight(), 204);
    eq('300vp 短窗搜索列表', fit.listLimit(), 165);
    fit.loading = true; fit.noticeHeight = 34;
    eq('扣除加载行实高', fit.listLimit(), 131);
    fit.loading = false; fit.catalog.failures = [{ id: 'x' }]; fit.noticeHeight = 250;
    eq('告警最多保留一项及分组头', fit.listLimit(), 56);
    fit.catalog.failures = [];
    eq('告警消失收回预留', fit.listLimit(), 165);
    fit.scroller.getItemRect = () => ({ y: 0, height: 80 });
    fit.syncStuckProvider(0); eq('分组原位透明', fit.stuckProvider, '');
    fit.scroller.getItemRect = () => ({ y: -1, height: 80 });
    fit.syncStuckProvider(0); eq('分组吸顶铺底', fit.stuckProvider, 'qa');
    fit.scroller.getItemRect = () => ({ y: -80, height: 80 });
    fit.syncStuckProvider(0); eq('旧组离开撤销铺底', fit.stuckProvider, '');
    fit.drill('effort');
    eq('推理列表扣除整卡内距', fit.listLimit(), 196);
    fit.revealEffort();
    for (const run of frames.splice(0)) run();
    eq('定位真实选中推理等级', JSON.stringify(nav.pop()), '[1,false,"nearest"]');
    fit.focusKey = 'effort-high';
    eq('推理方向键消费', fit.popupKey(key('down')), true);
    eq('推理末项滚动回首项', JSON.stringify(nav.pop()), '[0,false,"nearest"]');
    eq('推理末项焦点回首项', focus.at(-1), 'effort-low');
    fit.focusKey = 'effort-low';
    fit.popupKey(key('tab')); eq('推理 Tab 提交焦点项', chosen.pop(), 'low');
    fit.focusKey = '';
    eq('推理重试焦点不抢 Tab', fit.popupKey(key('tab')), false);
    fit.revealEffort(); fit.back();
    for (const run of frames.splice(0)) run();
    eq('返回后旧帧不再滚动推理页', nav.length, 0);
    const previousRect = rectCalls;
    for (let i = 0; i < 64; i++) { fit.popupMaxHeight(); fit.contentHeight(); fit.listLimit(); }
    eq('限高不触发窗口查询', rectCalls, previousRect);
    heightPx = 180; resize(900);
    eq('极窄高度下限', fit.listLimit(), 1);
    fit.close(); heightPx = 1600;

    // 同个弹层可从键盘切换到触控，也可从触屏切换为鼠标，不按窗口宽度推断输入源。
    for (const [source, tool, searchExpected] of [
      ['mouse', 'mouse', true], ['touch', 'pad', true], ['touch', 'finger', false],
      ['mouse', 'pen', false], ['touch', 'unknown', false],
    ]) {
      const p = make({ catalog: catalog(short), selection: chosenModel });
      p.show(true);
      p.notePickerPointer(source, tool);
      p.drill('models');
      eq('按入口输入源聚焦 ' + tool, focus.at(-1), searchExpected ? 'search' : p.rowPart(short[2]));
      eq('指针入口不冒充键盘操作', p.keyboard, false);
      p.close();
      p.notePickerPointer(source, tool);
      p.selection = undefined;
      p.show(false); p.focusEnteredPane();
      eq('未选直开按输入源聚焦 ' + tool, focus.at(-1), searchExpected ? 'search' : p.rowPart(short[0]));
      p.close();
    }
    const delayedCatalog = make({ catalog: catalog(short.slice(0, 2)) });
    delayedCatalog.notePickerPointer('mouse', 'mouse');
    delayedCatalog.show(false); delayedCatalog.focusEnteredPane();
    eq('短列表不寻找搜索框', focus.at(-1), delayedCatalog.rowPart(short[0]));
    delayedCatalog.catalog = catalog(short); delayedCatalog.catalogChanged();
    eq('鼠标打开目录异步扩容后聚焦搜索', focus.at(-1), 'search');
    delayedCatalog.close();
    // 同一弹层字号、字重变化；过期的旧监听不能清除新一轮缓存。
    const f = make({ catalog: catalog([{ ...long, modelName: 'Mid' }]) });
    f.show(false);
    eq('小目录同步完成', f.popupWidth(), 252);
    eq('小目录不挂定时器', timers.size, 0);
    const font = fonts.values().next().value;
    scale = 1.5;
    f.catalogChanged();
    eq('1.5 倍字号清理旧测宽', f.popupWidth(), 357);
    weight = 1.1;
    font.onConfigurationUpdated({ fontSizeScale: scale, fontWeightScale: weight });
    eq('系统字重实时更新', f.popupWidth(), 389);
    f.close(); f.show(false);
    const beforeStaleFont = measured.length;
    font.onConfigurationUpdated({ fontId: 'stale' });
    eq('旧字体监听失效', measured.length, beforeStaleFont);
    f.close(); scale = 1; weight = 1;

    const many = Array.from({length: 2048}, (_, id) => ({
      provider: 'qa', modelId: String(id), modelName: 'QA' + id
    }));
    const step = () => {
      const [id, fn] = timers.entries().next().value;
      timers.delete(id);
      const start = measured.length;
      fn();
      eq('每批测量不超过 32 次', measured.length - start <= 32, true);
    };
    for (const capFirst of [false, true]) {
      const big = make({ catalog: catalog(capFirst ? [long, ...many] : many) });
      let start = measured.length;
      big.show(false);
      eq('长目录首批预算', measured.length - start, capFirst ? 1 : 32);
      eq('未测完或已封顶使用安全上限', big.popupWidth(), 420);
      if (capFirst) {
        eq('首行封顶不再预约', timers.size, 0);
        start = measured.length;
        big.updateResults('QA');
        eq('搜索解锁新行仍限制同步量', measured.length - start, 32);
      }
      const first = timers.keys().next().value;
      start = measured.length;
      for (let i = 0; i < 8; i++) { big.updateResults('QA'); big.catalogChanged(); }
      eq('连续更新不重复领取预算', measured.length, start);
      eq('刷新不延期', timers.keys().next().value, first);
      resize(600); eq('测量中仍受视口限制', big.popupWidth(), 276);
      resize(2400);
      let count = 0;
      while (timers.size > 0 && count++ < 70) {
        eq('同时只有一轮排队', timers.size, 1);
        step();
      }
      eq('长目录测量会收尾', timers.size, 0);
      eq('2048 项合成目录测完收窄', big.popupWidth(), 240);
      const beforeFilter = measured.length;
      big.updateResults('QA1'); big.updateResults('QA');
      eq('长目录搜索复用缓存', measured.length, beforeFilter);
      big.close();
    }
    for (const action of ['close', 'aboutToDisappear', 'back']) {
      const big = make({ catalog: catalog(many), hasTeam: true });
      big.show(false);
      const stale = timers.values().next().value;
      big[action]();
      eq(action + ' 撤销测量定时器', timers.size, 0);
      const start = measured.length;
      stale();
      eq(action + ' 过期批次无效', measured.length, start);
      if (action === 'back') big.close();
    }
    eq('所有字体监听均注销', fonts.size, 0);
  } catch (err) {
    errors.push('弹层宽度回放无法执行：' + (err && err.message ? err.message : String(err)));
  }
  return errors;
}

export function judge(data) {
  const model = String(data?.model ?? '');
  const approval = String(data?.approval ?? '');
  const picker = String(data?.picker ?? '');
  const pane = String(data?.pane ?? '');
  const fails = [];
  const need = (area, ok, msg) => { if (!ok) fails.push(`[${area}] ${msg}`); };

  // ── B-08：ModelPicker DrillRow 值色 / 箭头尺寸 + token 着色 ────────────────────────────────
  const drill = sliceBetween(model, DRILL_START, ['\n  @Builder']);
  need('B-08', drill.length > 0, '找不到 DrillRow Builder');
  need('B-08', drill.includes(
    "Text(value).fontSize(Fs.COMPACT).layoutWeight(1).maxLines(1).textAlign(TextAlign.End)\n" +
    "            .textOverflow({ overflow: TextOverflow.Ellipsis }).fontColor($r('app.color.desktop_surface_label_tertiary'))"),
    'DrillRow 值字色不是 desktop_surface_label_tertiary（.cellValue label-tertiary）');
  need('B-08', !drill.includes('sys.color.font_'),
    'DrillRow 仍残留系统字色（应为 desktop_surface_label_* token）');
  need('B-08', drill.includes(
    "Image($r('app.media.dsh_browser_chevron_right_outline')).width(12).height(12).supportSvg2(true).colorFilter($r('app.color.desktop_surface_label_tertiary')).accessibilityLevel('no')"),
    'DrillRow 箭头未改为 12×12 + colorFilter(desktop_surface_label_tertiary)');
  need('B-08', !drill.includes('width(14).height(14)'), 'DrillRow 仍残留 14×14 箭头');
  need('REGRESS', drill.includes('Row({ space: 6 }) {') &&
    drill.includes('Text(label).fontSize(Fs.COMPACT).lineHeight(DESKTOP_TYPE_SMALL_LINE).fontColor($r(\'app.color.desktop_surface_label_primary\'))') &&
    drill.includes(".key(this.pickerKey(id + '-entry')).id(this.pickerKey(id + '-entry')).width('100%').height(34).padding({ left: 8, right: 8 }).borderRadius(Radius.M)") &&
    drill.includes(".defaultFocus(id === 'models').enabled(!this.saving && !this.busy).focusOnTouch(false).focusBox(desktopFocusBox())") &&
    drill.includes(".onClick((): void => { this.drill(id); })") &&
    drill.includes('.hoverEffect(HoverEffect.None)') &&
    !drill.includes('HoverEffect.Auto') &&
    drill.includes('.fontSize(Fs.SECONDARY)') &&
    drill.includes('.onHover(') &&
    drill.includes('.onFocus(') &&
    drill.includes('.onBlur(') &&
    drill.includes('desktop_surface_hover'),
    'DrillRow 行高 34 / pad 0 8 / r12 / gap6 / 焦点 / drill 回调 / hover 与 focus-visible 底色回退');

  // ── B-09：ApprovalCard 拒绝钮描边 desktop_hairline_l3 ──────────────────────────────────────
  const reject = sliceBetween(approval, REJECT_START, [ALLOW_START]);
  need('B-09', reject.length > 0, '找不到审批拒绝钮 Button');
  need('B-09', reject.includes(
    ".border({ width: 0.5, radius: 12, color: this.rejectHoverActive() ? Color.Transparent : $r('app.color.desktop_hairline_l3') })"),
    '拒绝钮非 hover 描边不是 desktop_hairline_l3');
  need('B-09', !reject.includes('workspace_border'), '拒绝钮仍引用旧 workspace_border');
  need('REGRESS', reject.includes(".key(this.application === undefined ? 'desktopApprovalReject' : 'desktopCuaApprovalReject')") &&
    reject.includes(".height(36).padding({ left: 14, right: 14 }).fontSize(Fs.SECONDARY).borderRadius(Radius.M).constraintSize({ maxWidth: '100%' })") &&
    reject.includes(".fontColor(this.rejectHoverActive() ? $r('app.color.desktop_approval_reject_hover_ink') : $r('sys.color.font_primary'))") &&
    reject.includes(".backgroundColor(this.rejectHoverActive() ? $r('app.color.desktop_approval_reject_hover_background') : Color.Transparent)") &&
    reject.includes(".enabled(this.canAnswer()).focusBox(desktopFocusBox()).focusOnTouch(false)") &&
    reject.includes('.hoverEffect(HoverEffect.None)') &&
    reject.includes("this.hoverTransition((): void => { this.rejectHovered = hovered; });") &&
    reject.includes("this.handleApprovalKey(event, 'reject')") &&
    reject.includes("this.handleApprovalClick(event, 'reject')"),
    '拒绝钮红 hover / 36 / r12 / 焦点 / 键盘 / 点击行为回退');
  need('REGRESS', approval.includes(
    ".border({ width: this.allowPrimary() ? 0 : 0.5, radius: 12, color: $r('app.color.desktop_approval_outline_border') })") &&
    approval.includes(".backgroundColor($r('app.color.desktop_surface_layer2'))") &&
    approval.includes('OUTER_DEFAULT_MD') &&
    !approval.includes('HoverEffect.Auto'),
    '审批卡允许钮 outline / 卡壳 / 阴影 / hover 策略回退');

  // ── B-13：WorkspacePicker 重名行标题 + 后缀内层 Row(space 4) ────────────────────────────────
  const row = sliceBetween(picker, ROW_START, ['\n  @Builder']);
  need('B-13', row.length > 0, '找不到 WorkspaceRow Builder');
  need('B-13', row.includes('Row({ space: 6 }) {') && row.includes('Row({ space: 4 }) {'),
    'WorkspaceRow 缺少内层 Row({ space: 4 })（.disambiguated gap 4）');
  const innerAt = row.indexOf('Row({ space: 4 }) {');
  const innerEnd = row.indexOf('}.layoutWeight(1).alignItems(VerticalAlign.Center)', innerAt);
  const inner = innerAt >= 0 && innerEnd > innerAt ? row.slice(innerAt, innerEnd) : '';
  need('B-13', inner.length > 0 &&
    inner.includes('Text(entry.row.title).fontSize(Fs.COMPACT).lineHeight(WORKSPACE_PICKER_LINE_HEIGHT)') &&
    inner.includes("if (entry.suffix) {") &&
    inner.includes('Text(entry.suffix).fontSize(Fs.COMPACT).lineHeight(WORKSPACE_PICKER_LINE_HEIGHT).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })') &&
    inner.includes(".fontColor($r('app.color.desktop_surface_label_secondary')).constraintSize({ maxWidth: '75%' })"),
    'WorkspaceRow 标题 + 后缀未收进内层 Row(space 4) 或 maxWidth 75% 丢失');
  need('B-13', innerAt >= 0 && row.indexOf('Text(entry.row.title)') > innerAt &&
    row.indexOf('Image($r(\'app.media.dsh_dock_check\'))') > innerEnd,
    'WorkspaceRow 勾选图标/标题顺序异常（勾应在外层 Row 内、内层标题组之后）');
  need('REGRESS', row.includes(".key('desktopWorkspacePickerRow-' + entry.row.id).id('desktopWorkspacePickerRow-' + entry.row.id)") &&
    row.includes(".width('100%').height(ROW_HEIGHT).borderRadius(Radius.M)") &&
    row.includes(".padding({ left: 8, right: 8 }).focusOnTouch(false).focusBox(desktopFocusBox()).enabled(!this.snapshot.disabled)") &&
    row.includes(".accessibilityDescription(entry.row.path).accessibilitySelected(entry.row.id === this.snapshot.selectedId)") &&
    row.includes(".onClick((): void => { this.choose(entry.row.id, entry, menu); })") &&
    row.includes(".onHover((hovered: boolean): void => { this.hoverRow('row-' + entry.row.id, hovered, menu); })") &&
    row.includes('.hoverEffect(HoverEffect.None)'),
    'WorkspaceRow 点击 / 勾选 / hover / 焦点 / a11y 回退');

  // ── B-14：ModelPicker teamProblem 错误行胶囊 ───────────────────────────────────────────────
  const team = sliceBetween(model, TEAM_START, ['\n  @Builder']);
  const teamError = sliceBetween(model, 'private TeamProblemRow() {', ['\n  }\n}']);
  need('B-14', team.length > 0 && team.includes('if (this.teamProblem) { this.TeamProblemRow() }'),
    'TeamPane teamProblem 未渲染 TeamProblemRow');
  need('B-14', teamError.length > 0 &&
    teamError.includes('Row({ space: 6 }) {') &&
    teamError.includes('Text(this.teamProblem).fontSize(Fs.MICRO).lineHeight(MODEL_PICKER_META_LINE).layoutWeight(1).fontColor($r(\'app.color.desktop_state_error_primary\'))') &&
    teamError.includes(".width('100%').alignItems(VerticalAlign.Top).padding({ left: 7, right: 7, top: 6, bottom: 6 })") &&
    teamError.includes(".borderRadius(Radius.M).margin({ bottom: 3 }).backgroundColor($r('app.color.desktop_surface_hover_danger'))"),
    'teamProblem 错误行不是 Row(space6)+pad6/7+Radius.M+margin bottom3+lineHeight16+hover-danger 底');
  need('B-14', !model.includes('Text(this.teamProblem).fontSize(Fs.CAPTION).padding(6)'),
    'teamProblem 仍为旧裸红字写法');
  need('REGRESS', team.includes("this.PaneTitle($r('app.string.desktop_model_team'))") &&
    team.includes('Toggle({ type: ToggleType.Switch, isOn: this.teamEnabled }).systemMaterial(controlMaterial())') &&
    team.includes('.enabled(this.teamReady && !this.busy && !this.teamSaving)') &&
    team.includes('.focusOnTouch(false).focusBox(desktopFocusBox())') &&
    team.includes('if (!enabled && this.teamUsed) { this.close(); }') &&
    team.includes('this.onTeamMode(enabled);') &&
    team.includes("Text($r('app.string.desktop_model_team_hint'))"),
    'TeamPane 开关 / 禁用 / 焦点 / 回调 / 提示回退');
  need('REGRESS', model.includes("@Prop @Watch('syncAnnouncement') teamProblem: ResourceStr = '';") &&
    model.includes("this.pane === 'team' && this.teamProblem !== ''") &&
    model.includes('.bindPopup(this.opened, { builder: this.Popup(), placement: this.placement, focusable: true, mask: false,') &&
    model.includes('systemMaterial: desktopMenuOptions(this.placement).systemMaterial') &&
    model.includes('focusBox(desktopFocusBox())'),
    'ModelPicker 团队失败播报 / 弹层材质 / 焦点环回退');
  need('REGRESS', model.includes('enableArrow: false, radius: DESKTOP_RADIUS_LG,') &&
    model.includes("import { DESKTOP_RADIUS_LG, DESKTOP_TYPE_BADGE_LINE, DESKTOP_TYPE_SMALL_LINE } from './DesktopSurfaceTokens';"),
    'ModelPicker bindPopup 外框半径未显式取 DESKTOP_RADIUS_LG（MenuSurface 非 compact 默认 16）');

  // ── R534：模型触发器窄态保留 16 图标 + 14 尾部槽（ModelSelect.module.css:69-85）──────────────
  const triggerAt = model.indexOf('  build() {');
  const triggerBlock = triggerAt >= 0 ? model.slice(triggerAt) : '';
  const compactAt = triggerBlock.indexOf('if (this.compactTrigger()) {');
  const compactElse = compactAt >= 0 ? triggerBlock.indexOf('} else {', compactAt) : -1;
  const compactBranch = compactElse > compactAt ? triggerBlock.slice(compactAt, compactElse) : '';
  need('R534', model.includes('return this.compactTrigger() ? { width: 46, height: 28 } : { height: 28 };'),
    '窄态模型触发器宽度不是 46（8 内距 + 16 图标 + 4 间距 + 14 尾部槽 + 4 内距，Web 窄态只隐藏文字）');
  // 46vp 预算：saving 进度和箭头共用 14vp 槽；静态 UI 不得在窄态分支新增动画。
  need('R534', compactBranch.includes("Image($r('app.media.dsh_model_data_outline')).width(16).height(16)") &&
    compactBranch.includes(".colorFilter($r('app.color.desktop_surface_label_tertiary'))") &&
    compactBranch.includes('if (this.saving) { LoadingProgress().width(14).height(14)') &&
    !compactBranch.includes('LoadingProgress().width(13)') &&
    compactBranch.includes("Image($r('app.media.dsh_queue_chevron_down_outline')).width(14).height(14)") &&
    compactBranch.includes(".colorFilter($r('app.color.desktop_surface_label_caption'))") &&
    !compactBranch.includes('.animation('),
    '窄态触发器须保留 16 数据图标 + 14 尾部槽（saving 为 14 进度），图标/箭头取主题 token 且无动画');
  need('REGRESS', triggerBlock.includes(".key(this.pickerKey('trigger')).id(this.pickerKey('trigger')).size(this.triggerSize())") &&
    triggerBlock.includes(".padding({ left: 8, right: 4 }).borderRadius(Radius.S).focusOnTouch(false).focusBox(desktopFocusBox())") &&
    triggerBlock.includes("this.triggerHovered && (!this.busy || this.opened) ? $r('app.color.desktop_surface_hover') : Color.Transparent") &&
    triggerBlock.includes('.hoverEffect(HoverEffect.None)'),
    '模型触发器 28 高 / padding 8,4 / hover / 焦点回退');

  // ── R534：工具行单行判定按模型触发器 46vp 最小宽度（DesktopConversationPane）──────────────
  need('R534', pane.includes('const COMPOSER_TOOLBAR_BUTTON: number = 32;') &&
    pane.includes('// DesktopModelPicker 窄态触发器固定占 46vp（8 左内距 + 16 图标 + 4 间距 + 14 尾部槽 + 4 右内距，\n' +
      '// ModelSelect.module.css:69-85）。工具行单行判定必须按模型实际最小宽度预留，不能沿用 32vp 按钮口径，\n' +
      '// 否则分给模型 32–45vp 时仍判 NoWrap，46vp 触发器会越出 trailing 槽。') &&
    pane.includes('const COMPOSER_MODEL_PICKER_MIN_WIDTH: number = 46;'),
    '工具行缺少模型触发器 46vp 最小宽度常量或仍与 32vp 按钮共用口径');
  const wrapMethod = grabMethod(pane, 'composerControlWrap');
  need('R534', wrapMethod.includes(
    'return this.composerInlineModelWidth() >= COMPOSER_MODEL_PICKER_MIN_WIDTH ? FlexWrap.NoWrap : FlexWrap.Wrap;'),
    'composerControlWrap 未按 COMPOSER_MODEL_PICKER_MIN_WIDTH 判定模型槽折行');
  need('R534', !wrapMethod.includes('COMPOSER_TOOLBAR_BUTTON'),
    'composerControlWrap 仍用 COMPOSER_TOOLBAR_BUTTON（32vp）判定模型槽');
  need('R534', pane.includes(
    'availableTriggerWidth: this.composerToolbarWidth === 0 ? -1 : Math.max(0, this.composerInlineModelWidth()),'),
    '模型选择器 availableTriggerWidth 不再取自真实剩余槽宽（会导致宽态/窄态判定失真）');
  // 其他 32vp 按钮与宽态不随模型 46vp 门槛漂移。
  need('REGRESS', pane.includes(
    'const besideAdd = width - COMPOSER_TOOLBAR_BUTTON - this.composerToolbarGap();\n' +
    '    const available = this.composerPermissionCompact(width) && besideAdd >= COMPOSER_TOOLBAR_BUTTON ? besideAdd : width;'),
    '权限药丸的 32vp 按钮并排判定被改动');
  need('REGRESS', pane.includes(
    'private composerTrailingSlotWidth(): number {\n' +
    '    // Room left for the trailing group once the leading group and the gap\n' +
    '    // between the two groups are reserved.\n' +
    '    return Math.max(0, this.composerToolbarInnerWidth() - this.composerLeadingFixedWidth() - COMPOSER_TOOLBAR_GAP);'),
    'trailing 槽宽计算（left/right 第三方槽与 leading 预留）被改动');

  for (const msg of checkPaneWrapReplay(pane)) fails.push(`[R534] ${msg}`);

  // ── R574：ModelPicker 行高 / 边距 / 状态色 / 图标槽 / 圆角对齐 ModelSelect/Tag/MenuGroup ──────────
  const badge = sliceBetween(model, 'private Badge(model?: ModelOption) {', ['\n  @Builder']);
  need('R574', badge.length > 0 &&
    badge.includes('.fontSize(Fs.MICRO).lineHeight(MODEL_PICKER_BADGE_LINE).fontWeight(FontWeight.Medium)') &&
    badge.includes('.padding({ left: 8, right: 8, top: 1, bottom: 1 }).maxLines(1).flexShrink(0)') &&
    badge.includes('.constraintSize({ minHeight: MODEL_PICKER_BADGE_LINE + 2 + 2 * this.badgeStroke(model) })') &&
    badge.includes(".border({ width: this.badgeStroke(model), color: $r('app.color.desktop_hairline_l4') }).borderRadius(Radius.PILL)") &&
    badge.includes('.backgroundColor(this.badgeFill(this.badgeTone(model))).fontColor(this.badgeInk(this.badgeTone(model)))'),
    'Badge 未对齐 Tag 胶囊（11/17/500、pad 1 8、radius 999、outline 和四种数据 tone）');
  need('R809', drill.includes("if (id === 'models') { this.Badge(this.selectedModel()) }") &&
    drill.includes('Row({ space: 4 }) {') && triggerBlock.includes('this.Badge(this.selectedModel())') &&
    triggerBlock.slice(compactElse).includes("Image($r('app.media.dsh_queue_chevron_down_outline')).width(14).height(14)"),
    '根菜单模型值徽章、触发器徽章或宽态箭头丢失');
  need('R809', model.includes("@State private highlightedPart: string = '';") &&
    grabMethod(model, 'isHighlighted').includes('this.highlightedPart === this.rowPart(row)') &&
    model.includes("desktopLocalizedText(row.badge, 'text'), this.badgeTone(row)])"),
    '复用行应订阅高亮身份，标签 tone 切换更新行');
  need('R809', model.includes('.padding({ left: 7, right: 7, top: 4, bottom: 2 }).fontWeight(500)\n      .constraintSize({ minHeight: MODEL_PICKER_HEADING_HEIGHT })'),
    '分组标题应有 500 字重和 22vp 最小行盒');
  const issue = sliceBetween(model, 'private CatalogIssue(message: string, warning: boolean) {', ['\n  @Builder']);
  need('R574', issue.length > 0 && issue.includes('Row({ space: 6 }) {') &&
    issue.includes('.textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)') &&
    issue.includes('Text(message).fontSize(Fs.MICRO).lineHeight(MODEL_PICKER_META_LINE).maxLines(2)') &&
    issue.includes(".height(16).padding(0).enabled(!this.loading && !this.saving)") &&
    issue.includes('.fontSize(Fs.MICRO).fontWeight(600)') &&
    issue.includes("warning ? $r('app.color.desktop_state_warn_label') : $r('app.color.desktop_state_error_primary')") &&
    issue.includes("warning ? $r('app.color.composer_selector_fill') : $r('app.color.desktop_surface_hover_danger')") &&
    issue.includes('.margin({ bottom: 3 })'),
    'CatalogIssue 未对齐 .error/.warning（gap6、11/16、warn/error 状态色、预算内高重试、margin-bottom 3）');
  need('R574', model.includes('this.CatalogIssue(this.issueText(), false)') &&
    model.includes('this.CatalogIssue(this.issueText(entry), true)'),
    'CatalogIssue 调用未区分目录 error 与 provider warning');
  const modelRow = sliceBetween(model, 'private ModelRow(row: ModelOption) {', ['\n  @Builder']);
  const effortRow = sliceBetween(model, 'private EffortRow(id: string, label: ResourceStr) {', ['\n  @Builder']);
  need('R574', modelRow.includes('Row({ space: 4 }) {') &&
    modelRow.includes(".padding({ left: 7, right: 7, top: 5, bottom: 5 })") &&
    modelRow.includes('Stack() {') && modelRow.includes('}.width(14).height(14)') &&
    effortRow.includes('Stack() {') && effortRow.includes('}.width(14).height(14)') &&
    model.replace(/\s+/g, ' ').includes(".margin({ top: index > 0 ? 3 : 0 })"),
    'ModelRow/EffortRow 未保留 14vp 勾选槽 / 5 7 内距 / 名称与徽章 gap4 / 组间 3vp');
  need('R574', model.includes('private Popup() {\n    Column() {') &&
    model.includes("}.key(this.pickerKey('popup')).width(this.popupWidth()).padding(4).alignItems(HorizontalAlign.Start)"),
    'Popup 仍给子项加 4vp 间距，或 root/team 未按 .settingsMenu 固定 240');
  // ── R597：弹层根容器显式数值宽度（constraintSize 只设上限不是确定宽度，子项 100% 会越界）──
  const popupAt = model.indexOf('  private Popup() {');
  const popupBlock = popupAt >= 0 ? model.slice(popupAt) : '';
  need('R597', model.includes('private popupWidth(): number {') &&
    popupBlock.includes("}.key(this.pickerKey('popup')).width(this.popupWidth()).padding(4).alignItems(HorizontalAlign.Start)") &&
    !popupBlock.includes('.key(this.pickerKey(\'popup\')).constraintSize(') &&
    !popupBlock.includes("}.key(this.pickerKey('popup')).width('100%')"),
    'Popup 根容器未设显式数值 width（仍仅 constraintSize 上限或使用百分比宽度，子项 100% 会撑出弹层）');
  need('R597', !/findWindow|getWindowProperties|measureText|LabelWidth|ListWidth|refreshPopupWidth/.test(grabMethod(model, 'popupWidth')) &&
    !/findWindow|getWindowProperties/.test(popupBlock),
    'Popup 渲染路径同步查 window.findWindow / getWindowProperties（应改为打开时读取并订阅 windowSizeChange）');
  for (const msg of checkPopupWidthReplay(model)) fails.push(`[R597] ${msg}`);
  need('R597', modelRow.includes('this.Badge(row)\n        }.layoutWeight(1)') && !modelRow.includes('Blank()') &&
    modelRow.includes('.textOverflow({ overflow: TextOverflow.Ellipsis }).flexShrink(1)') &&
    effortRow.includes('.maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })'),
    '模型/推理行须保留勾选槽，过长名称在可用宽度内省略');
  need('R574', model.includes("TextInput({ text: this.query, placeholder: $r('app.string.desktop_chat_model_search') })\n" +
      "          .key(this.pickerKey('search')).id(this.pickerKey('search')).height(26).width('100%')\n" +
      '          .fontSize(Fs.CAPTION).fontWeight(FontWeight.Normal).lineHeight(MODEL_PICKER_META_LINE).enabled(!this.saving)\n' +
      '          .placeholderFont({ size: Fs.CAPTION, weight: FontWeight.Normal })\n' +
      '          .padding({ left: 7, right: this.query ? 34 : 7, top: 0, bottom: 0 }).borderRadius(Radius.M).backgroundColor(Color.Transparent)\n' +
      "          .fontColor($r('app.color.desktop_surface_label_primary'))\n" +
      "          .placeholderColor($r('app.color.desktop_surface_label_caption'))") &&
    model.includes("}.width('100%').margin({ top: 2, bottom: 3 })"),
    '搜索框未对齐 .search/.searchRow（12/16、pad 7、r12、透明、placeholder caption、margin 2/3）');
  need('R574', model.includes("Text($r('app.string.desktop_model_picker_refreshing')).fontSize(Fs.CAPTION).lineHeight(DESKTOP_TYPE_BADGE_LINE).padding(8)\n" +
      "            .fontColor($r('app.color.desktop_surface_label_tertiary'))"),
    '加载状态未按 .status 取 12/18 + label-tertiary');

  const list = sliceBetween(model, 'private ModelList() {', ['\n  @Builder']);
  // .51 真实菜单量值：横向上限属于整颗按钮，箭头与等待态两种布局均为 14。
  const wide = triggerBlock.slice(compactElse);
  need('R811', triggerBlock.includes('}.size(this.triggerContentSize())') &&
    triggerBlock.includes('.constraintSize({ maxWidth: MODEL_PICKER_TRIGGER_MAX_WIDTH })') &&
    wide.includes('Text(this.modelCaption()).fontSize(Fs.COMPACT).lineHeight(DESKTOP_TYPE_SMALL_LINE)') &&
    wide.includes('Text(this.triggerEffortCaption()).fontSize(Fs.COMPACT).lineHeight(DESKTOP_TYPE_SMALL_LINE)') &&
    wide.includes('.fontWeight(FontWeight.Normal).flexShrink(1)') &&
    wide.includes('.fontWeight(FontWeight.Normal).flexShrink(1000)') &&
    wide.includes("if (this.saving) { LoadingProgress().width(14).height(14)") &&
    wide.includes(".colorFilter($r('app.color.desktop_surface_label_caption'))") &&
    triggerBlock.split('.rotate({ angle: this.opened ? 180 : 0 })').length === 3, '完整标签、推理等级、箭头与最大宽度');
  need('R811', triggerBlock.includes('this.notePickerPointer(event.source, event.sourceTool);') &&
    drill.includes('if (event.type === TouchType.Down) { this.notePickerPointer(event.source, event.sourceTool); }') &&
    drill.includes('if (event.action === MouseAction.Press) { this.notePickerPointer(event.source, event.sourceTool); }') &&
    drill.includes('if (event.type === KeyType.Down) { this.keyboard = true; }') &&
    popupBlock.includes('.onAppear((): void => { this.focusEnteredPane(); })') &&
    list.includes('.enableKeyboardOnFocus(false)') && !list.includes('.focusOnTouch(false).enableKeyboardOnFocus') &&
    !list.slice(list.indexOf('TextInput('), list.indexOf('if (this.query)')).includes('.focusOnTouch(false)'),
    '真实指针和键盘入口、非点击聚焦不拉起软键盘、用户点击仍可编辑');

  // R808：.51 ModelSelect / MenuGroup / MenuSurface。选中项只用勾，当前活动项和键盘焦点才铺底。
  need('R808', popupBlock.includes('.constraintSize({ maxHeight: this.popupMaxHeight() })') &&
    popupBlock.includes('List({ scroller: this.effortScroller })') && popupBlock.includes('.onAppear((): void => { this.revealEffort(); })') &&
    model.split('.constraintSize({ maxHeight: this.listLimit() })').length === 3 &&
    model.includes('.constraintSize({ maxHeight: this.noticeLimit() })'), '模型、推理与告警滚动限高');
  need('R808', modelRow.includes('event.action !== MouseAction.Move') &&
    modelRow.includes('!this.saving && !this.busy && this.isHighlighted(row) ?') &&
    modelRow.includes('.accessibilitySelected(desktopModelMatches(row, this.selection))') &&
    modelRow.includes('.height(34).borderRadius(Radius.M)') &&
    effortRow.includes('.backgroundColor(this.rowActive(this.effortKey(id)) ?') &&
    effortRow.includes('.height(34).borderRadius(Radius.M)'), '模型和推理行焦点、勾选、禁用及圆角');
  need('R808', model.includes("Image($r('app.media.dsh_dock_close_fill')).width(14).height(14)") &&
    model.includes(".key(this.pickerKey('clear')).width(24).height(24).padding(0).borderRadius(Radius.PILL)\n            .margin({ right: 4 })") &&
    model.includes('Stack({ alignContent: Alignment.End })') &&
    model.includes('.accessibilityDescription(this.searchPosition())'), '搜索定位、原版清除图标及右边距');
  need('R808', model.includes("this.stuckProvider === group.id ? $r('app.color.desktop_model_group_stuck') : Color.Transparent") &&
    model.includes('.onScrollIndex((first: number): void => { this.syncStuckProvider(first); })') &&
    model.includes('.onDidScroll((): void => { this.syncStuckProvider(this.firstGroup); })'), '分组吸顶滚动接线');
  for (const [key, color] of [['baseColor', '#F0F8F9FA'], ['darkColor', '#F0303136']]) {
    need('R808', JSON.parse(data[key]).color.find(row => row.name === 'desktop_model_group_stuck')?.value === color,
      '吸顶分组背景令牌 ' + key);
  }

  // R804：实际交互路径和上游文案，与上面的真实方法回放互补。
  need('R806', model.includes('@Prop placement: Placement = Placement.TopRight;') &&
    triggerBlock.includes('placement: this.placement') && triggerBlock.includes('systemMaterial: desktopMenuOptions(this.placement).systemMaterial'),
    '弹层默认锚点应为触发器右上角且保留系统材质');
  need('R806', !list.includes('this.PaneTitle(') && !popupBlock.includes('this.PaneTitle(') &&
    !list.includes('desktop_chat_model_settings') && list.includes('desktop_chat_model_empty') &&
    list.includes('.fontSize(Fs.CAPTION).lineHeight(DESKTOP_TYPE_BADGE_LINE).padding(8)'),
    '空目录应只显示状态文案，不放返回或设置按钮');
  const fallback = sliceBetween(popupBlock, "if (this.pane === 'root') {", ["} else if (this.pane === 'models')"]);
  need('R806', fallback.includes("this.DrillRow('team',") && fallback.includes('if (!this.catalog?.models.length)') &&
    fallback.includes('this.close(); this.onSettings();') && triggerBlock.includes('desktop_model_picker_more_hint') &&
    triggerBlock.includes('MouseButton.Right') && triggerBlock.includes('MouseAction.Release') &&
    triggerBlock.includes('this.openAlternateRoot(false);') && triggerBlock.includes('this.openAlternateRoot(false, true);') &&
    triggerBlock.includes('this.clickTrigger();') && triggerBlock.includes('this.triggerKey(event)'),
    '团队及设置备用入口缺少鼠标、触控、键盘或读屏接线');
  need('R806', triggerBlock.includes('onWillDismiss: this.dismissPopup(this.popupSerial)') &&
    triggerBlock.includes('onStateChange: this.popupState(this.popupSerial)') &&
    popupBlock.includes(".id(this.pickerKey('popup')).focusable(true)") &&
    model.includes('this.popupSerial++;') && grabMethod(model,'sessionChanged').includes('this.popupSerial++;') &&
    grabMethod(model,'aboutToDisappear').includes('this.popupSerial++;'),
    '还焦必须持有当前轮次，监听实际退场');
  const notices = sliceBetween(model, 'private CatalogNotices() {', ['\n  @Builder']);
  const noticeCall = 'if (this.hasNotices()) { this.CatalogNotices() }';
  const modelError = 'if (this.problem) { this.CatalogIssue(this.issueText(), false) }';
  const providerError = 'this.CatalogIssue(this.issueText(entry), true)';
  need('R804', issue.includes('Button(this.retryLabel(),') &&
    grabMethod(model, 'issueWidth').includes('this.popupLabelWidth(this.retryLabel(), Fs.MICRO, 600)'),
    '错误行按钮与测量必须共用对应面板文案');
  need('R804', notices.indexOf(modelError) >= 0 && notices.indexOf(providerError) > notices.indexOf(modelError) &&
    list.includes(noticeCall) && list.indexOf('List({ scroller: this.scroller })') > list.indexOf(noticeCall) &&
    list.includes('else if (!this.loading && !this.problem)') && issue.includes('this.onLoad(true);'),
    '列表重试提示应在模型组之前，加载失败不冒充空目录');
  need('R804', popupBlock.includes(noticeCall) && popupBlock.includes('ForEach(this.effortChoices()') &&
    popupBlock.includes('this.EffortRow(id, this.effortLabel(id))') && popupBlock.includes('desktop_model_picker_efforts_empty'),
    '推理页缺少重试、空态或未共享可见等级');
  need('R804', list.includes('this.updateResults(query, 0);') && list.includes("this.updateResults('', 0); this.focusAfterRender('search');") &&
    list.includes('this.searchFocused = true;') && list.includes('this.searchFocused = false;'),
    '输入或清空查询未优先首项，或未区分搜索焦点');
  need('R804', modelRow.includes('if (desktopModelMatches(row, this.pendingSelection)) { this.PendingMark() }') &&
    effortRow.includes('if (this.pendingEffort(id)) { this.PendingMark() }') &&
    model.includes("Image($r('app.media.dsh_account_loading_outline')).width(14).height(14)") &&
    model.includes('this.pendingSelection = selection;\n    this.saving = true;') &&
    model.includes('if (version !== this.chooseVersion) { return; }\n    this.pendingSelection = undefined;') &&
    grabMethod(model, 'sessionChanged').includes('this.pendingSelection = undefined;'),
    '提交目标或完成/换会话清理缺失');
  for (const [key, expected] of [['copyZh', ['模型操作失败：%s', '%1$s 加载失败：%2$s', '当前模型未提供推理等级。']],
    ['copyEn', ['Model operation failed: %s', '%1$s failed to load: %2$s', 'This model provides no reasoning effort levels.']]]) {
    const entries = JSON.parse(data[key]).string;
    for (const [i, suffix] of ['action_error', 'provider_warning', 'efforts_empty'].entries()) {
      need('R804', entries.find(row => row.name === 'desktop_model_picker_' + suffix)?.value === expected[i],
        '模型选择器资源缺失或错误 ' + key + '/' + suffix);
    }
  }
  // ── R588：禁用态取 label-dimmed（.option:disabled/.trigger:disabled），字色全走表面令牌 ──
  const dimmed = "this.saving || this.busy ? $r('app.color.desktop_surface_label_dimmed') : $r('app.color.desktop_surface_label_primary')";
  need('R588', modelRow.includes(dimmed) && effortRow.includes(dimmed),
    'ModelRow/EffortRow 禁用态文字未切 desktop_surface_label_dimmed（.option:disabled label-dimmed）');
  need('R588', triggerBlock.includes("!this.busy || this.opened ? $r('app.color.desktop_surface_label_secondary') : $r('app.color.desktop_surface_label_dimmed')"),
    '模型触发器禁用态文字未切 desktop_surface_label_dimmed（.trigger:disabled label-dimmed）');
  need('R588', !model.includes('sys.color.font_'),
    '模型选择器仍混用 sys.color.font_* 系统字色，暗色与 --dsw-alias-label-* 不一致');

  // ── 全局回归：三文件 hover 策略 / 键盘可达性 ───────────────────────────────────────────────
  // R687：添加入口分隔线是 Menu `.footer` 的整宽 border-top（Menu.module.css:164-170），
  // 面板自身 padding(4) 已给左右各 4vp；不得再按行间 `.separator`（3px 8px）内缩 8vp。
  const footerBlock = sliceBetween(picker, 'if (this.addVisible()) {', ['\n        Button(']);
  const footerReadyAt = footerBlock.indexOf('if (this.snapshot.ready) {');
  const footerDivider = footerReadyAt >= 0 ? footerBlock.slice(footerReadyAt) : '';
  need('REGRESS', footerDivider.includes(
    "Divider().strokeWidth(0.5).color($r('app.color.desktop_hairline_l2'))\n" +
    "            .margin({ top: 3, bottom: 3 })") &&
    !/\.margin\(\{[^}]*\b(?:left|right)\b/.test(footerDivider),
    'WorkspacePicker 添加入口 footer 顶线不是 0.5 desktop_hairline_l2 仅上下 3vp（面板内左右 4vp 由 padding 提供，不得按行间 .separator 内缩 8vp）');
  // 搜索头部沿用 SearchField 的原有间距：高 ROW_HEIGHT+3.5、padding 8/8/3、margin-bottom 3、0.5 底线。
  need('REGRESS', picker.includes(
    "}.width('100%').height(ROW_HEIGHT + 3.5).alignItems(VerticalAlign.Center)\n" +
    "          .padding({ left: 8, right: 8, bottom: 3 }).margin({ bottom: 3 })\n" +
    "          .border({ width: { bottom: 0.5 }, color: $r('app.color.desktop_hairline_l2') })"),
    'WorkspacePicker 搜索头部间距（高 ROW_HEIGHT+3.5、padding 8/8/3、margin-bottom 3、0.5 底线）被改动');
  need('REGRESS', !model.includes('workspace_border') && !picker.includes('workspace_border') &&
    !picker.includes('HoverEffect.Auto'),
    'ModelPicker / WorkspacePicker 残留旧描边或 hover 策略漂移');
  need('REGRESS', model.includes("import { desktopFocusBox } from './DesktopFocus';") &&
    picker.includes("import { desktopFocusBox } from './DesktopFocus';") &&
    approval.includes("import { desktopFocusBox } from './DesktopFocus';"),
    'desktopFocusBox 导入回退');

  for (const msg of checkFocusReplay(model)) fails.push(`[FOCUS] ${msg}`);
  for (const msg of checkSelectionReturn(model)) fails.push(`[R810] ${msg}`);

  return fails;
}

export function selfTest(data) {
  const arms = [
    {
      name: 'R811 非点击自动拉起软键盘',
      expect: /非点击聚焦不拉起软键盘/,
      mutate: d => ({ model: replaceOnce(d.model, ".enableKeyboardOnFocus(false)", ".enableKeyboardOnFocus(true)", 'R811 非点击自动拉起软键盘') }),
    },
    {
      name: 'R811 直接点击无法编辑',
      expect: /用户点击仍可编辑/,
      mutate: d => ({ model: replaceOnce(d.model, ".enableKeyboardOnFocus(false)", ".focusOnTouch(false).enableKeyboardOnFocus(false)", 'R811 直接点击无法编辑') }),
    },
    {
      name: 'R811 鼠标点击未聚焦搜索框',
      expect: /按入口输入源聚焦 mouse/,
      mutate: d => ({ model: replaceOnce(d.model, "this.mouseActivation && this.canSearch()", "false && this.canSearch()", 'R811 鼠标点击未聚焦搜索框') }),
    },
    {
      name: 'R811 触摸误判为鼠标',
      expect: /按入口输入源聚焦 finger/,
      mutate: d => ({ model: replaceOnce(d.model, "this.mouseActivation && this.canSearch()", "this.canSearch()", 'R811 触摸误判为鼠标') }),
    },
    {
      name: 'R811 笔触误判为鼠标',
      expect: /按入口输入源聚焦 pen/,
      mutate: d => ({ model: replaceOnce(d.model, "tool !== SourceTool.Pen &&", "true &&", 'R811 笔触误判为鼠标') }),
    },
    {
      name: 'R811 触控板无法聚焦搜索框',
      expect: /按入口输入源聚焦 pad/,
      mutate: d => ({ model: replaceOnce(d.model, " || tool === SourceTool.TOUCHPAD", "", 'R811 触控板无法聚焦搜索框') }),
    },
    {
      name: 'R811 目录慢加载忽略鼠标入口',
      expect: /鼠标打开目录异步扩容后聚焦搜索/,
      mutate: d => ({ model: replaceOnce(d.model, "if (changed) { this.focusEnteredPane(); }", "if (changed && this.keyboard) { this.focusEnteredPane(); }", 'R811 目录慢加载忽略鼠标入口') }),
    },
    {
      name: 'R811 超长触发器失去上限',
      expect: /超长模型整颗触发器上限/,
      mutate: d => ({ model: replaceOnce(d.model, "return Math.min(width, MODEL_PICKER_TRIGGER_MAX_WIDTH);", "return width;", 'R811 超长触发器失去上限') }),
    },
    {
      name: 'R811 整钮上限未扣内距',
      expect: /超长名称内盒/,
      mutate: d => ({ model: replaceOnce(d.model, "return { width: MODEL_PICKER_TRIGGER_MAX_WIDTH - 8 - 4 };", "return { width: MODEL_PICKER_TRIGGER_MAX_WIDTH };", 'R811 整钮上限未扣内距') }),
    },
    {
      name: 'R811 宽态推理标签不先退让',
      expect: /完整标签、推理等级、箭头与最大宽度/,
      mutate: d => ({ model: replaceOnce(d.model, ".fontWeight(FontWeight.Normal).flexShrink(1000)", ".fontWeight(FontWeight.Normal).flexShrink(1)", 'R811 宽态推理标签不先退让') }),
    },
    {
      name: 'R811 折行前误用整数比较',
      expect: /刚好容纳徽章显示正常触发器/,
      mutate: d => ({ model: replaceOnce(d.model, "this.expandedTriggerWidth() > this.availableTriggerWidth", "Math.ceil(this.expandedTriggerWidth()) > this.availableTriggerWidth", 'R811 折行前误用整数比较') }),
    },
    {
      name: 'R810 触摸同模型未回焦',
      expect: /pointer model same/,
      mutate: d => ({ model: replaceOnce(d.model, "if (desktopModelMatches(model, this.selection)) { this.close(true); return; }", "if (desktopModelMatches(model, this.selection)) { this.close(this.keyboard); return; }", 'R810 触摸同模型未回焦') }),
    },
    {
      name: 'R810 触摸同等级未回焦',
      expect: /pointer effort same/,
      mutate: d => ({ model: replaceOnce(d.model, "|| '') === id) { this.close(true); return; }", "|| '') === id) { this.close(this.keyboard); return; }", 'R810 触摸同等级未回焦') }),
    },
    {
      name: 'R810 触摸异项完成未回焦',
      expect: /pointer model different/,
      mutate: d => ({ model: replaceOnce(d.model, "token === this.focusToken) { this.close(true); }", "token === this.focusToken) { this.close(this.keyboard); }", 'R810 触摸异项完成未回焦') }),
    },
    {
      name: 'R810 外点取消后仍抢焦',
      expect: /stale outside/,
      mutate: d => ({ model: replaceOnce(d.model, "menu === this.popupSerial && token === this.focusToken) { this.close(true); }", "menu === this.popupSerial) { this.close(true); }", 'R810 外点取消后仍抢焦') }),
    },
    {
      name: 'R810 忙碌同模型仍关闭',
      expect: /busy model/,
      mutate: d => ({ model: replaceOnce(d.model, "!this.opened || this.busy || this.saving || model === undefined", "!this.opened || this.saving || model === undefined", 'R810 忙碌同模型仍关闭') }),
    },
    {
      name: 'R810 忙碌同级仍关闭',
      expect: /busy effort/,
      mutate: d => ({ model: replaceOnce(d.model, "!this.opened || this.busy || this.saving || selection === undefined", "!this.opened || this.saving || selection === undefined", 'R810 忙碌同级仍关闭') }),
    },
    {
      name: 'R810 提交失败被当作成功',
      expect: /selection failure/,
      mutate: d => ({ model: replaceOnce(d.model, "if (!problem) {\n      if (this.opened && menu === this.popupSerial", "if (true) {\n      if (this.opened && menu === this.popupSerial", 'R810 提交失败被当作成功') }),
    },
    {
      name: 'R809 首行索引相同时复用旧高亮',
      expect: /同一索引过滤后切换活动身份/,
      mutate: d => ({ model: replaceOnce(d.model, "this.highlightedPart = row === undefined ? '' : this.rowPart(row);", "if (!this.highlightedPart) { this.highlightedPart = row === undefined ? '' : this.rowPart(row); }", 'R809 首行索引相同时复用旧高亮') }),
    },
    {
      name: 'R809 高亮身份回退非响应字段',
      expect: /复用行应订阅高亮身份/,
      mutate: d => ({ model: replaceOnce(d.model, "@State private highlightedPart: string = '';", "private highlightedPart: string = '';", 'R809 高亮身份回退非响应字段') }),
    },
    {
      name: 'R809 同名标签忽略色调变化',
      expect: /复用行应订阅高亮身份/,
      mutate: d => ({ model: replaceOnce(d.model, "desktopLocalizedText(row.badge, 'text'), this.badgeTone(row)])", "desktopLocalizedText(row.badge, 'text')])", 'R809 同名标签忽略色调变化') }),
    },
    {
      name: 'R809 根菜单丢失当前徽章',
      expect: /根菜单模型值徽章/,
      mutate: d => ({ model: replaceOnce(d.model, "if (id === 'models') { this.Badge(this.selectedModel()) }", "", 'R809 根菜单丢失当前徽章') }),
    },
    {
      name: 'R809 未知色调回退中性底',
      expect: /标签未指定 tone 时使用 outline/,
      mutate: d => ({ model: replaceOnce(d.model, "getString(model?.badge, 'tone') ?? 'outline'", "getString(model?.badge, 'tone') ?? 'neutral'", 'R809 未知色调回退中性底') }),
    },
    {
      name: 'R809 徽章无描边',
      expect: /标签描边/,
      mutate: d => ({ model: replaceOnce(d.model, "MODEL_PICKER_BADGE_BORDER: number = 1;", "MODEL_PICKER_BADGE_BORDER: number = 0;", 'R809 徽章无描边') }),
    },
    {
      name: 'R809 徽章描边过浅',
      expect: /Badge 未对齐 Tag/,
      mutate: d => ({ model: replaceOnce(d.model, "color: $r('app.color.desktop_hairline_l4') }).borderRadius(Radius.PILL)", "color: $r('app.color.desktop_hairline_l1') }).borderRadius(Radius.PILL)", 'R809 徽章描边过浅') }),
    },
    {
      name: 'R809 徽章不含两侧描边',
      expect: /测宽包含外轮廓/,
      mutate: d => ({ model: replaceOnce(d.model, "4 + 16 + 2 * this.badgeStroke(model)", "4 + 16", 'R809 徽章不含两侧描边') }),
    },
    {
      name: 'R809 标签错误复用默认颜色',
      expect: /标签字色 info/,
      mutate: d => ({ model: replaceOnce(d.model, "tone === 'info') { return $r('app.color.desktop_state_business_primary')", "tone === 'info') { return $r('app.color.desktop_surface_label_tertiary')", 'R809 标签错误复用默认颜色') }),
    },
    {
      name: 'R809 触发器漏算徽章',
      expect: /触发器包含轮廓/,
      mutate: d => ({ model: replaceOnce(d.model, "this.badgeInset(this.selectedModel()) + this.triggerTextWidth", "this.triggerTextWidth", 'R809 触发器漏算徽章') }),
    },
    {
      name: 'R809 输入文字仍裁切',
      expect: /搜索框未对齐/,
      mutate: d => ({ model: replaceOnce(d.model, "right: this.query ? 34 : 7, top: 0, bottom: 0", "right: this.query ? 34 : 7", 'R809 输入文字仍裁切') }),
    },
    {
      name: 'R809 输入占位字级过大',
      expect: /搜索框未对齐/,
      mutate: d => ({ model: replaceOnce(d.model, ".placeholderFont({ size: Fs.CAPTION, weight: FontWeight.Normal })", ".placeholderFont({ size: Fs.BODY, weight: FontWeight.Medium })", 'R809 输入占位字级过大') }),
    },
    {
      name: 'R809 小标题高度漂移',
      expect: /分组标题应有 500 字重/,
      mutate: d => ({ model: replaceOnce(d.model, ".constraintSize({ minHeight: MODEL_PICKER_HEADING_HEIGHT })", "", 'R809 小标题高度漂移') }),
    },
    {
      name: 'R809 触发器宽态箭头旧尺寸',
      expect: /宽态箭头丢失/,
      mutate: d => ({ model: d.model.slice(0, d.model.lastIndexOf("Image($r('app.media.dsh_queue_chevron_down_outline')).width(14).height(14)")) +
        d.model.slice(d.model.lastIndexOf("Image($r('app.media.dsh_queue_chevron_down_outline')).width(14).height(14)")).replace("Image($r('app.media.dsh_queue_chevron_down_outline')).width(14).height(14)", "Image($r('app.media.dsh_queue_chevron_down_outline')).width(12).height(12)") }),
    },
    {
      name: 'R808 整卡高度不扣短窗留白',
      expect: /300vp 短窗整卡高度/,
      mutate: d => ({ model: replaceOnce(d.model, "Math.floor(this.viewportHeight - MODEL_PICKER_VERTICAL_INSET)", "Math.floor(this.viewportHeight)", 'R808 整卡高度不扣短窗留白') }),
    },
    {
      name: 'R808 列表高度忘扣搜索框',
      expect: /扣除内距和搜索框/,
      mutate: d => ({ model: replaceOnce(d.model, "this.popupMaxHeight() - 8 - search", "this.popupMaxHeight() - 8", 'R808 列表高度忘扣搜索框') }),
    },
    {
      name: 'R808 忘扣告警实高',
      expect: /扣除加载行实高/,
      mutate: d => ({ model: replaceOnce(d.model, "return Math.max(1, this.contentHeight() - notices);", "return this.contentHeight();", 'R808 忘扣告警实高') }),
    },
    {
      name: 'R808 推理列表失去滚动',
      expect: /模型、推理与告警滚动限高/,
      mutate: d => ({ model: replaceOnce(d.model, "List({ scroller: this.effortScroller })", "Column()", 'R808 推理列表失去滚动') }),
    },
    {
      name: 'R808 推理页又加额外蓝色标题',
      expect: /空目录应只显示状态文案/,
      mutate: d => ({ model: replaceOnce(d.model, "if (this.effortChoices().length === 0) {", "this.PaneTitle($r('app.string.desktop_chat_effort'))\\n        if (this.effortChoices().length === 0) {", 'R808 推理页又加额外蓝色标题') }),
    },
    {
      name: 'R808 未取消旧页推理定位',
      expect: /返回后旧帧不再滚动推理页/,
      mutate: d => ({ model: replaceOnce(d.model, "this.pane !== 'effort' || this.popupSerial !== menu", "this.popupSerial !== menu", 'R808 未取消旧页推理定位') }),
    },
    {
      name: 'R808 推理焦点错位',
      expect: /推理末项焦点回首项/,
      mutate: d => ({ model: replaceOnce(d.model, "this.focusAfterRender(this.effortKey(choices[index]));", "this.focusAfterRender(this.effortKey(choices[at]));", 'R808 推理焦点错位') }),
    },
    {
      name: 'R808 清除按钮覆盖输入',
      expect: /搜索框未对齐/,
      mutate: d => ({ model: replaceOnce(d.model, "right: this.query ? 34 : 7", "right: 7", 'R808 清除按钮覆盖输入') }),
    },
    {
      name: 'R808 搜索图标退回描边',
      expect: /搜索定位、原版清除图标/,
      mutate: d => ({ model: replaceOnce(d.model, "app.media.dsh_dock_close_fill", "app.media.dsh_dock_close", 'R808 搜索图标退回描边') }),
    },
    {
      name: 'R808 搜索位置从零计数',
      expect: /搜索框读出高亮位置/,
      mutate: d => ({ model: replaceOnce(d.model, "this.highlighted + 1, this.rows.length", "this.highlighted, this.rows.length", 'R808 搜索位置从零计数') }),
    },
    {
      name: 'R808 触发器遗漏推理等级',
      expect: /触发器读出当前模型与推理等级/,
      mutate: d => ({ model: replaceOnce(d.model, "current.modelName, effort)", "current.modelName, '')", 'R808 触发器遗漏推理等级') }),
    },
    {
      name: 'R808 选中常亮',
      expect: /模型和推理行焦点/,
      mutate: d => ({ model: replaceOnce(d.model, "!this.saving && !this.busy && this.isHighlighted(row) ?", "desktopModelMatches(row, this.selection) ?", 'R808 选中常亮') }),
    },
    {
      name: 'R808 分组首行固定不透明',
      expect: /分组原位透明/,
      mutate: d => ({ model: replaceOnce(d.model, "rect.y < 0 && rect.y + rect.height > 0", "rect.y <= 0 && rect.y + rect.height > 0", 'R808 分组首行固定不透明') }),
    },
    {
      name: 'R808 吸顶时未更新',
      expect: /分组吸顶滚动接线/,
      mutate: d => ({ model: replaceOnce(d.model, "this.syncStuckProvider(this.firstGroup);", "", 'R808 吸顶时未更新') }),
    },
    {
      name: 'R808 浅色吸顶背景漂移',
      expect: /吸顶分组背景令牌/,
      mutate: d => ({ baseColor: replaceOnce(d.baseColor, "#F0F8F9FA", "#FFF8F9FA", 'R808 浅色吸顶背景漂移') }),
    },
    {
      name: 'R808 深色吸顶背景漂移',
      expect: /吸顶分组背景令牌/,
      mutate: d => ({ darkColor: replaceOnce(d.darkColor, "#F0303136", "#FF303136", 'R808 深色吸顶背景漂移') }),
    },
    {
      name: 'R808 语音触发器回退 32',
      expect: /基准模型槽预算/,
      mutate: d => ({ pane: replaceOnce(d.pane, "COMPOSER_VOICE_TRIGGER_WIDTH: number = 28;", "COMPOSER_VOICE_TRIGGER_WIDTH: number = 32;", 'R808 语音触发器回退 32') }),
    },
    {
      name: 'R808 外层间距跟随紧凑档',
      expect: /基准模型槽预算/,
      mutate: d => ({ pane: replaceOnce(d.pane, "this.composerLeadingFixedWidth() - COMPOSER_TOOLBAR_GAP);", "this.composerLeadingFixedWidth() - this.composerToolbarGap());", 'R808 外层间距跟随紧凑档') }),
    },
    {
      name: 'R808 嵌入聊天强制折行',
      expect: /嵌入聊天/,
      mutate: d => ({ pane: replaceOnce(d.pane, "if (this.composerVoiceExpanded || !this.sessionId || snapshot === undefined ||", "if (this.embedded || this.composerVoiceExpanded || !this.sessionId || snapshot === undefined ||", 'R808 嵌入聊天强制折行') }),
    },
    {
      name: 'R806 弹层默认左对齐',
      expect: /弹层默认锚点/,
      mutate: (d) => ({ model: replaceOnce(d.model, "@Prop placement: Placement = Placement.TopRight;", "@Prop placement: Placement = Placement.TopLeft;", 'R806 弹层默认左对齐') }),
    },
    {
      name: 'R806 空态强制返回标题',
      expect: /空目录应只显示状态文案/,
      mutate: (d) => ({ model: replaceOnce(d.model, "private ModelList() {", "private ModelList() {\n    this.PaneTitle($r('app.string.desktop_chat_model'))", 'R806 空态强制返回标题') }),
    },
    {
      name: 'R806 有团队时仍需二次 Esc',
      expect: /空态按一次 Esc/,
      mutate: (d) => ({ model: replaceOnce(d.model, "(this.pane !== 'root' && this.selectedModel() !== undefined)", "(this.pane !== 'root' && (this.selectedModel() !== undefined || this.hasTeam))", 'R806 有团队时仍需二次 Esc') }),
    },
    {
      name: 'R806 长按释放菜单误关',
      expect: /长按释放不收起菜单/,
      mutate: (d) => ({ model: replaceOnce(d.model, "this.suppressRelease = longPress;", "this.suppressRelease = false;", 'R806 长按释放菜单误关') }),
    },
    {
      name: 'R806 丢失键盘辅助入口',
      expect: /备用入口处理键盘/,
      mutate: (d) => ({ model: replaceOnce(d.model, "event.keyCode === KeyCode.KEYCODE_F10", "false", 'R806 丢失键盘辅助入口') }),
    },
    {
      name: 'R806 丢失右键入口',
      expect: /团队及设置备用入口/,
      mutate: (d) => ({ model: replaceOnce(d.model, "this.openAlternateRoot(false);", "", 'R806 丢失右键入口') }),
    },
    {
      name: 'R806 旧轮退场误关新菜单',
      expect: /旧弹层退场关闭了新弹层/,
      mutate: (d) => ({ model: replaceOnce(d.model, "menu !== this.popupSerial || event.isVisible", "event.isVisible", 'R806 旧轮退场误关新菜单') }),
    },
    {
      name: 'R806 抢外部点击焦点',
      expect: /只有系统返回回焦/,
      mutate: (d) => ({ model: replaceOnce(d.model, "this.restoreAfterHide = wasOpened && restoreFocus;", "this.restoreAfterHide = wasOpened;", 'R806 抢外部点击焦点') }),
    },
    {
      name: 'R807 触发器回焦延迟到旧定时器',
      expect: /下一帧未回焦/,
      mutate: d => ({ model: replaceOnce(d.model, "this.refocusTrigger(menu);", "this.focusAfterRender('trigger');", 'R807 触发器回焦延迟到旧定时器') }),
    },
    {
      name: 'R807 重复请求失效焦点',
      expect: /祖先拒绝只尝试一次/,
      mutate: d => ({ model: replaceOnce(d.model, "this.getUIContext().getFocusController().requestFocus(this.pickerKey('trigger'));\n      } catch (_) {}", "this.getUIContext().getFocusController().requestFocus(this.pickerKey('trigger'));\n      } catch (_) { this.refocusTrigger(menu); }", 'R807 重复请求失效焦点') }),
    },
    {
      name: 'R807 忽略外部点按',
      expect: /过期回焦：外点/,
      mutate: d => ({ model: replaceOnce(d.model, "token !== this.focusToken || menu !== this.popupSerial", "menu !== this.popupSerial", 'R807 忽略外部点按') }),
    },
    {
      name: 'R807 忽略旧轮次',
      expect: /过期回焦：轮次/,
      mutate: d => ({ model: replaceOnce(d.model, "menu !== this.popupSerial || session !== this.sessionId", "session !== this.sessionId", 'R807 忽略旧轮次') }),
    },
    {
      name: 'R807 忽略会话切换',
      expect: /过期回焦：会话/,
      mutate: d => ({ model: replaceOnce(d.model, "menu !== this.popupSerial || session !== this.sessionId", "menu !== this.popupSerial", 'R807 忽略会话切换') }),
    },
    {
      name: 'R807 忽略重开',
      expect: /过期回焦：已重开/,
      mutate: d => ({ model: replaceOnce(d.model, "this.opened || this.busy) { return; }\n      try {", "this.busy) { return; }\n      try {", 'R807 忽略重开') }),
    },
    {
      name: 'R807 忽略忙碌',
      expect: /过期回焦：忙碌/,
      mutate: d => ({ model: replaceOnce(d.model, "this.opened || this.busy) { return; }\n      try {", "this.opened) { return; }\n      try {", 'R807 忽略忙碌') }),
    },
    {
      name: 'R806 系统 Esc 丢失回焦',
      expect: /只有系统返回回焦/,
      mutate: (d) => ({ model: replaceOnce(d.model, "this.restoreAfterHide = true;", "this.restoreAfterHide = false;", 'R806 系统 Esc 丢失回焦') }),
    },
    {
      name: 'R804 模型与推理文案互换',
      expect: /模型页文案使用重试/,
      mutate: (d) => ({ model: replaceOnce(d.model, "this.pane === 'effort' ? $r('app.string.desktop_chat_model_reload')",
        "this.pane === 'models' ? $r('app.string.desktop_chat_model_reload')", 'retry text') }),
    },
    {
      name: 'R804 测量仍用统一重载宽度',
      expect: /错误行留重试位/,
      mutate: (d) => ({ model: replaceOnce(d.model, 'this.popupLabelWidth(this.retryLabel(), Fs.MICRO, 600)',
        "this.popupLabelWidth($r('app.string.desktop_chat_model_reload'), Fs.MICRO, 600)", 'retry measurement') }),
    },
    {
      name: 'R804 按钮仍用统一重试文案',
      expect: /错误行按钮与测量/,
      mutate: (d) => ({ model: replaceOnce(d.model, 'Button(this.retryLabel(),',
        "Button($r('app.string.desktop_common_retry'),", 'retry button') }),
    },
    {
      name: 'R804 官方 Off 未隐藏',
      expect: /官方隐藏非默认 Off/,
      mutate: (d) => ({ model: replaceOnce(d.model,
        "const hideOff = (model.provider === 'deepseek-account'",
        "const hideOff = false && (model.provider === 'deepseek-account'", '官方 Off 未隐藏') }),
    },
    {
      name: 'R804 默认 Off 错误隐藏',
      expect: /默认 Off 必须保留/,
      mutate: (d) => ({ model: replaceOnce(d.model,
        "model.defaultEffort !== 'off';",
        "true;", '默认 Off 错误隐藏') }),
    },
    {
      name: 'R804 隐藏项参与测量',
      expect: /隐藏项不参与测宽/,
      mutate: (d) => ({ model: replaceOnce(d.model,
        "const choices = this.effortChoices();\n    let width =",
        "const choices = this.selectedModel()?.efforts ?? [];\n    let width =", '隐藏项参与测量') }),
    },
    {
      name: 'R804 遗漏重载恢复',
      expect: /重载保持键盘高亮/,
      mutate: (d) => ({ model: replaceOnce(d.model,
        "this.updateResults(this.query, changed ? -1 : this.explicitIndex);",
        "this.updateResults(this.query);", '遗漏重载恢复') }),
    },
    {
      name: 'R804 搜索复位落回勾选行',
      expect: /输入或清空查询/,
      mutate: (d) => ({ model: replaceOnce(d.model,
        "this.updateResults('', 0); this.focusAfterRender('search');",
        "this.updateResults(''); this.focusAfterRender('search');", '搜索复位落回勾选行') }),
    },
    {
      name: 'R804 旧回调越过查询版本',
      expect: /过期帧不能重复滚动/,
      mutate: (d) => ({ model: replaceOnce(d.model,
        "rows === this.rows && version === this.chooseVersion",
        "version === this.chooseVersion", '旧回调越过查询版本') }),
    },
    {
      name: 'R804 重试键误提交高亮模型',
      expect: /重试键盘不提交模型/,
      mutate: (d) => ({ model: replaceOnce(d.model,
        "this.searchFocused && this.canSearch() ? this.rows[this.highlighted]",
        "this.canSearch() ? this.rows[this.highlighted]", '重试键误提交高亮模型') }),
    },
    {
      name: 'R804 聚焦被隐藏的等级',
      expect: /隐藏项不抢焦点/,
      mutate: (d) => ({ model: replaceOnce(d.model,
        "this.effortKey(choices.includes(selected) ? selected : choices[0])",
        "this.effortKey(selected)", '聚焦被隐藏的等级') }),
    },
    {
      name: 'R804 推理加载失败测量遗漏',
      expect: /推理页加载失败重算宽度/,
      mutate: (d) => ({ model: replaceOnce(d.model,
        "let width = this.problem ? this.issueWidth() : 0;",
        "let width = 0;", '推理加载失败测量遗漏') }),
    },
    {
      name: 'R804 完整警告测量被丢弃',
      expect: /警告测量完整译文含重试/,
      mutate: (d) => ({ model: replaceOnce(d.model,
        "this.popupLabelWidth(this.issueText(failure), Fs.MICRO)",
        "this.popupLabelWidth(failure?.message ?? this.problem, Fs.MICRO)", '完整警告测量被丢弃') }),
    },
    {
      name: 'R804 推理页未显示重试',
      expect: /推理页缺少重试/,
      mutate: (d) => ({ model: replaceOnce(d.model,
        "        if (this.hasNotices()) { this.CatalogNotices() }\n        if (this.effortChoices()",
        "        if (this.effortChoices()", '推理页未显示重试') }),
    },
    {
      name: 'R804 提交后清理丢失',
      expect: /提交目标或完成/,
      mutate: (d) => ({ model: replaceOnce(d.model,
        "if (version !== this.chooseVersion) { return; }\n    this.pendingSelection = undefined;",
        "if (version !== this.chooseVersion) { return; }", '提交后清理丢失') }),
    },
    {
      name: 'R804 跨模型出现等待态',
      expect: /不误标同提供方其他模型/,
      mutate: (d) => ({ model: replaceOnce(d.model,
        "pending.modelId === this.selection?.modelId && pending.effort === id",
        "pending.effort === id", '跨模型出现等待态') }),
    },
    {
      name: 'R804 推理等级等待错位',
      expect: /不误标旧等级/,
      mutate: (d) => ({ model: replaceOnce(d.model,
        "pending.effort === id;",
        "true;", '推理等级等待错位') }),
    },
    {
      name: 'R804 提交行丢失等待态',
      expect: /提交目标或完成/,
      mutate: (d) => ({ model: replaceOnce(d.model,
        "if (desktopModelMatches(row, this.pendingSelection)) { this.PendingMark() }",
        "if (false) { this.PendingMark() }", '提交行丢失等待态') }),
    },
    {
      name: 'B-08 DrillRow 值色回退 font_secondary',
      expect: /\[B-08\]/,
      mutate: (d) => ({ model: replaceOnce(d.model,
        ".textOverflow({ overflow: TextOverflow.Ellipsis }).fontColor($r('app.color.desktop_surface_label_tertiary'))",
        ".textOverflow({ overflow: TextOverflow.Ellipsis }).fontColor($r('sys.color.font_secondary'))", 'drill value color') }),
    },
    {
      name: 'B-08 DrillRow 箭头回退 14',
      expect: /\[B-08\]/,
      mutate: (d) => ({ model: replaceOnce(d.model,
        "Image($r('app.media.dsh_browser_chevron_right_outline')).width(12).height(12).supportSvg2(true)",
        "Image($r('app.media.dsh_browser_chevron_right_outline')).width(14).height(14).supportSvg2(true)", 'drill chevron size') }),
    },
    {
      name: 'B-08 DrillRow 箭头丢 colorFilter',
      expect: /\[B-08\]/,
      mutate: (d) => ({ model: replaceOnce(d.model,
        "Image($r('app.media.dsh_browser_chevron_right_outline')).width(12).height(12).supportSvg2(true).colorFilter($r('app.color.desktop_surface_label_tertiary')).accessibilityLevel('no')",
        "Image($r('app.media.dsh_browser_chevron_right_outline')).width(12).height(12).supportSvg2(true).accessibilityLevel('no')", 'drill chevron filter') }),
    },
    {
      name: 'REGRESS DrillRow 行高被改 36',
      expect: /\[REGRESS\]/,
      mutate: (d) => ({ model: replaceOnce(d.model,
        ".key(this.pickerKey(id + '-entry')).id(this.pickerKey(id + '-entry')).width('100%').height(34).padding({ left: 8, right: 8 }).borderRadius(Radius.M)",
        ".key(this.pickerKey(id + '-entry')).id(this.pickerKey(id + '-entry')).width('100%').height(36).padding({ left: 8, right: 8 }).borderRadius(Radius.M)", 'drill height') }),
    },
    {
      name: 'REGRESS DrillRow hoverEffect 退回 Auto',
      expect: /\[REGRESS\]/,
      mutate: (d) => ({ model: replaceAllInDrill(d.model,
        '.hoverEffect(HoverEffect.None)', '.hoverEffect(HoverEffect.Auto)', 'drill hoverEffect') }),
    },
    {
      name: 'REGRESS DrillRow 去掉 hover/focus-visible 底色',
      expect: /\[REGRESS\]/,
      mutate: (d) => ({ model: replaceAllInDrill(d.model,
        "$r('app.color.desktop_surface_hover')", 'Color.Transparent', 'drill hover bg') }),
    },
    {
      name: 'B-09 拒绝钮描边回退 workspace_border',
      expect: /\[B-09\]/,
      mutate: (d) => ({ approval: replaceOnce(d.approval,
        "$r('app.color.desktop_hairline_l3') })",
        "$r('app.color.workspace_border') })", 'reject border') }),
    },
    {
      name: 'REGRESS 拒绝钮丢红 hover 底',
      expect: /\[REGRESS\]/,
      mutate: (d) => ({ approval: replaceOnce(d.approval,
        ".backgroundColor(this.rejectHoverActive() ? $r('app.color.desktop_approval_reject_hover_background') : Color.Transparent)",
        ".backgroundColor(Color.Transparent)", 'reject hover bg') }),
    },
    {
      name: 'REGRESS ModelPicker 弹层外框半径退回默认 12',
      expect: /\[REGRESS\]/,
      mutate: (d) => ({ model: replaceOnce(d.model,
        'enableArrow: false, radius: DESKTOP_RADIUS_LG,',
        'enableArrow: false, radius: 12,', 'model popup radius') }),
    },
    {
      name: 'REGRESS ModelPicker 弹层外框漏引 DESKTOP_RADIUS_LG',
      expect: /\[REGRESS\]/,
      mutate: (d) => ({ model: replaceOnce(d.model,
        "import { DESKTOP_RADIUS_LG, DESKTOP_TYPE_BADGE_LINE, DESKTOP_TYPE_SMALL_LINE } from './DesktopSurfaceTokens';",
        "import { DESKTOP_TYPE_BADGE_LINE, DESKTOP_TYPE_SMALL_LINE } from './DesktopSurfaceTokens';", 'model radius import') }),
    },
    {
      name: 'B-13 重名行内层 gap 回退 6',
      expect: /\[B-13\]/,
      mutate: (d) => ({ picker: replaceOnce(d.picker, 'Row({ space: 4 }) {', 'Row({ space: 6 }) {', 'row inner gap') }),
    },
    {
      name: 'B-13 后缀 maxWidth 丢失',
      expect: /\[B-13\]/,
      mutate: (d) => ({ picker: replaceOnce(d.picker, ".constraintSize({ maxWidth: '75%' })", '', 'row suffix maxWidth') }),
    },
    {
      name: 'REGRESS WorkspaceRow a11y 描述被删',
      expect: /\[REGRESS\]/,
      mutate: (d) => ({ picker: replaceOnce(d.picker,
        '.accessibilityDescription(entry.row.path).accessibilitySelected(entry.row.id === this.snapshot.selectedId)',
        '.accessibilitySelected(entry.row.id === this.snapshot.selectedId)', 'row a11y') }),
    },
    {
      name: 'B-14 错误行底回退透明',
      expect: /\[B-14\]/,
      mutate: (d) => ({ model: replaceOnce(d.model,
        ".backgroundColor($r('app.color.desktop_surface_hover_danger'))",
        ".backgroundColor(Color.Transparent)", 'team error bg') }),
    },
    {
      name: 'B-14 错误行下距丢失',
      expect: /\[B-14\]/,
      mutate: (d) => ({ model: replaceOnce(d.model, '.borderRadius(Radius.M).margin({ bottom: 3 }).backgroundColor($r(\'app.color.desktop_surface_hover_danger\'))', '.borderRadius(Radius.M).backgroundColor($r(\'app.color.desktop_surface_hover_danger\'))', 'team error margin') }),
    },
    {
      name: 'B-14 错误行字级回退 CAPTION',
      expect: /\[B-14\]/,
      mutate: (d) => ({ model: replaceOnce(d.model,
        "Text(this.teamProblem).fontSize(Fs.MICRO).lineHeight(MODEL_PICKER_META_LINE).layoutWeight(1).fontColor($r('app.color.desktop_state_error_primary'))",
        "Text(this.teamProblem).fontSize(Fs.CAPTION).lineHeight(MODEL_PICKER_META_LINE).layoutWeight(1).fontColor($r('app.color.desktop_state_error_primary'))", 'team error font') }),
    },
    {
      name: 'B-14 TeamPane 未渲染 TeamProblemRow',
      expect: /\[B-14\]/,
      mutate: (d) => ({ model: replaceOnce(d.model, 'if (this.teamProblem) { this.TeamProblemRow() }', '', 'team error render') }),
    },
    {
      name: 'REGRESS TeamPane onTeamMode 回调被删',
      expect: /\[REGRESS\]/,
      mutate: (d) => ({ model: replaceOnce(d.model, 'this.onTeamMode(enabled);', '', 'team callback') }),
    },
    {
      name: 'REGRESS WorkspacePicker 分隔线回退 workspace_border',
      expect: /\[REGRESS\]/,
      mutate: (d) => ({ picker: replaceOnce(d.picker,
        "Divider().strokeWidth(0.5).color($r('app.color.desktop_hairline_l2'))",
        "Divider().color($r('app.color.workspace_border'))", 'picker divider') }),
    },
    {
      name: 'REGRESS WorkspacePicker footer 顶线回行间 8vp 内缩',
      expect: /\[REGRESS\]/,
      mutate: (d) => ({ picker: replaceOnce(d.picker,
        '.margin({ top: 3, bottom: 3 })',
        '.margin({ top: 3, bottom: 3, left: 8, right: 8 })', 'footer indent 8') }),
    },
    {
      name: 'REGRESS WorkspacePicker footer 顶线在面板内再叠左右 4vp',
      expect: /\[REGRESS\]/,
      mutate: (d) => ({ picker: replaceOnce(d.picker,
        '.margin({ top: 3, bottom: 3 })',
        '.margin({ top: 3, bottom: 3, left: 4, right: 4 })', 'footer indent 4') }),
    },
    {
      name: 'REGRESS WorkspacePicker 搜索头部间距被改',
      expect: /\[REGRESS\]/,
      mutate: (d) => ({ picker: replaceOnce(d.picker,
        '.padding({ left: 8, right: 8, bottom: 3 }).margin({ bottom: 3 })',
        '.padding({ left: 4, right: 4, bottom: 3 }).margin({ bottom: 3 })', 'picker header spacing') }),
    },
    {
      name: 'FOCUS requestFocus 异常未吞掉',
      expect: /\[FOCUS\]/,
      mutate: (d) => ({ model: replaceOnce(d.model,
        "        this.getUIContext().getFocusController().requestFocus(id);\n      } catch (_) {",
        "        this.getUIContext().getFocusController().requestFocus(id);\n      } catch (_) { throw _;", 'focus catch') }),
    },
    {
      name: 'FOCUS close(true) 丢了回焦 trigger',
      expect: /\[FOCUS\]/,
      mutate: (d) => ({ model: replaceOnce(d.model,
        "if (restore) { this.refocusTrigger(menu); }",
        'if (restore) { }', 'close restore focus') }),
    },
    {
      name: 'FOCUS 会话变化后旧计时器仍执行',
      expect: /\[FOCUS\]/,
      mutate: (d) => ({ model: replaceOnce(d.model,
        'if (this.sessionId !== session) { return; }', '', 'focus session guard') }),
    },
    {
      name: 'FOCUS 菜单面板变化后旧计时器仍执行',
      expect: /\[FOCUS\]/,
      mutate: (d) => ({ model: replaceOnce(d.model,
        'if (this.pane !== pane) { return; }',
        '', 'focus pane guard') }),
    },
    {
      name: 'R534 窄态模型触发器宽度回退 28',
      expect: /\[R534\]/,
      mutate: (d) => ({ model: replaceOnce(d.model,
        'return this.compactTrigger() ? { width: 46, height: 28 } : { height: 28 };',
        'return this.compactTrigger() ? { width: 28, height: 28 } : { height: 28 };', 'compact width') }),
    },
    {
      name: 'R534 窄态模型触发器丢尾部箭头',
      expect: /\[R534\]/,
      mutate: (d) => ({ model: replaceOnce(d.model,
        "Image($r('app.media.dsh_queue_chevron_down_outline')).width(14).height(14).supportSvg2(true).flexShrink(0)\n              .colorFilter($r('app.color.desktop_surface_label_caption'))\n              .rotate({ angle: this.opened ? 180 : 0 }).accessibilityLevel('no')\n          }\n        } else {",
        "}\n        } else {", 'compact chevron') }),
    },
    {
      name: 'R534 窄态 saving 进度少 1px',
      expect: /\[R534\]/,
      mutate: (d) => ({ model: replaceOnce(d.model,
        "Image($r('app.media.dsh_model_data_outline')).width(16).height(16).supportSvg2(true)\n            .colorFilter($r('app.color.desktop_surface_label_tertiary')).accessibilityLevel('no')\n          if (this.saving) { LoadingProgress().width(14).height(14)",
        "Image($r('app.media.dsh_model_data_outline')).width(16).height(16).supportSvg2(true)\n            .colorFilter($r('app.color.desktop_surface_label_tertiary')).accessibilityLevel('no')\n          if (this.saving) { LoadingProgress().width(13).height(13)", 'compact saving size') }),
    },
    {
      name: 'R534 窄态分支重新加回动画',
      expect: /\[R534\]/,
      mutate: (d) => ({ model: replaceOnce(d.model,
        ".rotate({ angle: this.opened ? 180 : 0 }).accessibilityLevel('no')\n          }\n        } else {",
        ".rotate({ angle: this.opened ? 180 : 0 }).accessibilityLevel('no')\n              .animation({ duration: 0, curve: Curve.Ease })\n          }\n        } else {", 'compact animation') }),
    },
    {
      name: 'R534 窄态模型图标丢主题 token',
      expect: /\[R534\]/,
      mutate: (d) => ({ model: replaceOnce(d.model,
        "Image($r('app.media.dsh_model_data_outline')).width(16).height(16).supportSvg2(true)\n            .colorFilter($r('app.color.desktop_surface_label_tertiary')).accessibilityLevel('no')",
        "Image($r('app.media.dsh_model_data_outline')).width(16).height(16).supportSvg2(true).accessibilityLevel('no')", 'compact icon token') }),
    },
    {
      name: 'R534 模型槽折行门槛回退 32vp',
      expect: /\[R534\]/,
      mutate: (d) => ({ pane: replaceOnce(d.pane,
        'return this.composerInlineModelWidth() >= COMPOSER_MODEL_PICKER_MIN_WIDTH ? FlexWrap.NoWrap : FlexWrap.Wrap;',
        'return this.composerInlineModelWidth() >= COMPOSER_TOOLBAR_BUTTON ? FlexWrap.NoWrap : FlexWrap.Wrap;', 'wrap threshold') }),
    },
    {
      name: 'R534 模型最小宽度常量被改回 32',
      expect: /\[R534\]/,
      mutate: (d) => ({ pane: replaceOnce(d.pane,
        'const COMPOSER_MODEL_PICKER_MIN_WIDTH: number = 46;',
        'const COMPOSER_MODEL_PICKER_MIN_WIDTH: number = 32;', 'model min width') }),
    },
    {
      name: 'R534 模型最小宽度常量退回 45',
      expect: /\[R534\]/,
      mutate: (d) => ({ pane: replaceOnce(d.pane,
        'const COMPOSER_MODEL_PICKER_MIN_WIDTH: number = 46;',
        'const COMPOSER_MODEL_PICKER_MIN_WIDTH: number = 45;', 'model min width 45') }),
    },
    {
      name: 'REGRESS 权限药丸 32vp 并排门槛被误改 46',
      expect: /\[REGRESS\]/,
      mutate: (d) => ({ pane: replaceOnce(d.pane,
        'besideAdd >= COMPOSER_TOOLBAR_BUTTON ? besideAdd : width;',
        'besideAdd >= COMPOSER_MODEL_PICKER_MIN_WIDTH ? besideAdd : width;', 'permission threshold') }),
    },
    {
      name: 'R534 调用方 availableTriggerWidth 不再传真实槽宽',
      expect: /\[R534\]/,
      mutate: (d) => ({ pane: replaceOnce(d.pane,
        'availableTriggerWidth: this.composerToolbarWidth === 0 ? -1 : Math.max(0, this.composerInlineModelWidth()),',
        'availableTriggerWidth: this.composerToolbarWidth === 0 ? -1 : Math.max(46, this.composerInlineModelWidth()),', 'available trigger width') }),
    },
    {
      name: 'R534 紧凑 gap 阈值把 innerWidth<=560 改成 <',
      expect: /\[R534\]/,
      mutate: (d) => ({ pane: replaceOnce(d.pane,
        'return width > 0 && width <= COMPOSER_TOOLBAR_COMPACT_WIDTH ? COMPOSER_TOOLBAR_GAP_COMPACT : COMPOSER_TOOLBAR_GAP;',
        'return width > 0 && width < COMPOSER_TOOLBAR_COMPACT_WIDTH ? COMPOSER_TOOLBAR_GAP_COMPACT : COMPOSER_TOOLBAR_GAP;', 'compact gap boundary') }),
    },
    {
      name: 'R534 右槽到模型紧凑时偷回 4vp（固定 12 退回 8）',
      expect: /\[R534\]/,
      mutate: (d) => ({ pane: replaceOnce(d.pane,
        'return this.composerTrailingSlotWidth() - this.composerTrailingFixedWidth();',
        'return this.composerTrailingSlotWidth() - this.composerTrailingFixedWidth() + (this.inputRightWidth > 0 && this.composerToolbarGap() === 8 ? 4 : 0);', 'right fixed gap budget') }),
    },
    {
      name: 'R574 Badge 圆角退回 4',
      expect: /\[R574\]/,
      mutate: (d) => ({ model: replaceOnce(d.model, "color: $r('app.color.desktop_hairline_l4') }).borderRadius(Radius.PILL)", "color: $r('app.color.desktop_hairline_l4') }).borderRadius(DESKTOP_RADIUS_XS)", 'badge radius') }),
    },
    {
      name: 'R574 Badge 行高退回裸 17',
      expect: /\[R574\]/,
      mutate: (d) => ({ model: replaceOnce(d.model,
        '.fontSize(Fs.MICRO).lineHeight(MODEL_PICKER_BADGE_LINE)',
        '.fontSize(Fs.MICRO).lineHeight(17)', 'badge line') }),
    },
    {
      name: 'R574 CatalogIssue 行高退回裸 16',
      expect: /\[R574\]/,
      mutate: (d) => ({ model: replaceOnce(d.model,
        'Text(message).fontSize(Fs.MICRO).lineHeight(MODEL_PICKER_META_LINE)',
        'Text(message).fontSize(Fs.MICRO).lineHeight(16)', 'issue line') }),
    },
    {
      name: 'R574 加载状态行高退回裸 18',
      expect: /\[R574\]/,
      mutate: (d) => ({ model: replaceOnce(d.model,
        "Text($r('app.string.desktop_model_picker_refreshing')).fontSize(Fs.CAPTION).lineHeight(DESKTOP_TYPE_BADGE_LINE)",
        "Text($r('app.string.desktop_model_picker_refreshing')).fontSize(Fs.CAPTION).lineHeight(18)", 'loading line') }),
    },
    {
      name: 'R574 CatalogIssue warning 底色退回 workspace_selection',
      expect: /\[R574\]/,
      mutate: (d) => ({ model: replaceOnce(d.model,
        "warning ? $r('app.color.composer_selector_fill') : $r('app.color.desktop_surface_hover_danger')",
        "$r('app.color.workspace_selection')", 'issue bg') }),
    },
    {
      name: 'R574 Popup 重新加回子项 gap4',
      expect: /\[R574\]/,
      mutate: (d) => ({ model: replaceOnce(d.model, 'private Popup() {\n    Column() {', 'private Popup() {\n    Column({ space: 4 }) {', 'popup gap') }),
    },
    {
      name: 'R574 搜索框高度退回 32',
      expect: /\[R574\]/,
      mutate: (d) => ({ model: replaceOnce(d.model, ".key(this.pickerKey('search')).id(this.pickerKey('search')).height(26)", ".key(this.pickerKey('search')).id(this.pickerKey('search')).height(32)", 'search height') }),
    },
    {
      name: 'R574 ModelRow 勾选槽丢失',
      expect: /\[R574\]/,
      mutate: (d) => ({ model: replaceOnce(d.model,
        'Stack() {\n          if (desktopModelMatches(row, this.pendingSelection)) {',
        'if (desktopModelMatches(row, this.pendingSelection)) {', 'model check slot') }),
    },
    {
      name: 'R574 分组间距丢失',
      expect: /\[R574\]/,
      mutate: (d) => ({ model: replaceOnce(d.model, '.margin({ top: index > 0 ? 3 : 0 })', '', 'group gap') }),
    },
    {
      name: 'R588 ModelRow 禁用态退回 primary 字色',
      expect: /\[R588\]/,
      mutate: (d) => ({ model: replaceOnce(d.model,
        "Text(row.modelName).fontSize(Fs.COMPACT).lineHeight(DESKTOP_TYPE_BADGE_LINE)\n            .fontColor(this.saving || this.busy ? $r('app.color.desktop_surface_label_dimmed') : $r('app.color.desktop_surface_label_primary')).maxLines(1)",
        "Text(row.modelName).fontSize(Fs.COMPACT).lineHeight(DESKTOP_TYPE_BADGE_LINE).fontColor($r('app.color.desktop_surface_label_primary')).maxLines(1)", 'model row dimmed') }),
    },
    {
      name: 'R588 EffortRow 禁用态退回 primary 字色',
      expect: /\[R588\]/,
      mutate: (d) => ({ model: replaceOnce(d.model,
        "Text(label).fontSize(Fs.COMPACT).lineHeight(DESKTOP_TYPE_BADGE_LINE).layoutWeight(1)\n          .fontColor(this.saving || this.busy ? $r('app.color.desktop_surface_label_dimmed') : $r('app.color.desktop_surface_label_primary'))",
        "Text(label).fontSize(Fs.COMPACT).lineHeight(DESKTOP_TYPE_BADGE_LINE).layoutWeight(1).fontColor($r('app.color.desktop_surface_label_primary'))", 'effort row dimmed') }),
    },
    {
      name: 'R588 触发器禁用态退回 secondary 字色',
      expect: /\[R588\]/,
      mutate: (d) => ({ model: replaceOnce(d.model,
        "!this.busy || this.opened ? $r('app.color.desktop_surface_label_secondary') : $r('app.color.desktop_surface_label_dimmed')",
        "$r('app.color.desktop_surface_label_secondary')", 'trigger dimmed') }),
    },
    {
      name: 'R588 暗色字色回退 sys.color.font_tertiary',
      expect: /\[R588\]/,
      mutate: (d) => ({ model: replaceOnce(d.model,
        "            .fontColor($r('app.color.desktop_surface_label_tertiary'))\n        }\n        if (this.problem)",
        "            .fontColor($r('sys.color.font_tertiary'))\n        }\n        if (this.problem)", 'loading sys color') }),
    },
    {
      name: 'R597 Popup 退回仅 constraintSize 无显式 width',
      expect: /\[R597\]/,
      mutate: (d) => ({ model: replaceOnce(d.model,
        "}.key(this.pickerKey('popup')).width(this.popupWidth()).padding(4)",
        "}.key(this.pickerKey('popup')).constraintSize({ minWidth: 240, maxWidth: this.pane === 'root' || this.pane === 'team' ? 240 : 420 }).padding(4)", 'popup explicit width') }),
    },
    {
      name: 'R597 popupWidth 不按视口收窄',
      expect: /\[R597\]/,
      mutate: (d) => ({ model: replaceOnce(d.model,
        'return Math.max(1, Math.min(target, Math.floor(viewport - MODEL_PICKER_VIEWPORT_INSET)));',
        'return target;', 'popup narrow cap') }),
    },
    {
      name: 'R597 popupWidth 窄窗未留边',
      expect: /\[R597\]/,
      mutate: (d) => ({ model: replaceOnce(d.model,
        'Math.floor(viewport - MODEL_PICKER_VIEWPORT_INSET)',
        'Math.floor(viewport)', 'popup viewport inset') }),
    },
    {
      name: 'R597 popupWidth 不区分 root 240 与面板 420',
      expect: /\[R597\]/,
      mutate: (d) => ({ model: replaceOnce(d.model,
        "const target = this.pane === 'root' || this.pane === 'team' ? MODEL_PICKER_ROOT_WIDTH : this.popupNaturalWidth;",
        'const target = MODEL_PICKER_PANE_WIDTH;', 'popup root width') }),
    },
    {
      name: 'R597 恢复固定 420 宽',
      expect: /短模型收窄到下限/,
      mutate: (d) => ({ model: replaceOnce(d.model, 'MODEL_PICKER_ROOT_WIDTH : this.popupNaturalWidth;',
        'MODEL_PICKER_ROOT_WIDTH : MODEL_PICKER_PANE_WIDTH;', 'fixed width') }),
    },
    {
      name: 'R597 忽略徽章间距',
      expect: /含徽章和勾选槽/,
      mutate: (d) => ({ model: replaceOnce(d.model, 'badge ? this.badgeInset(row) + this.popupLabelWidth',
        'badge ? this.badgeInset(row) - 4 + this.popupLabelWidth', 'badge gap') }),
    },
    {
      name: 'R597 搜索时重复测字',
      expect: /重复搜索/,
      mutate: (d) => ({ model: replaceOnce(d.model, 'this.popupLabelWidths.set(key, width);',
        '', 'cache width') }),
    },
    {
      name: 'R597 推理强度丢失勾选槽',
      expect: /推理强度更新/,
      mutate: (d) => ({ model: replaceOnce(d.model, 'MODEL_PICKER_OPTION_INSET + this.popupLabelWidth(this.effortLabel(id),',
        'this.popupLabelWidth(this.effortLabel(id),', 'effort width') }),
    },
    {
      name: 'R597 关闭后保留文字缓存',
      expect: /关闭释放文字缓存/,
      mutate: (d) => ({ model: replaceOnce(d.model, 'this.popupFontListener = -1;\n    this.popupLabelWidths.clear();',
        'this.popupFontListener = -1;', 'cache clear') }),
    },
    {
      name: 'R597 长目录首批失去预算上限',
      expect: /长目录首批预算/,
      mutate: (d) => ({ model: replaceOnce(d.model, 'MODEL_PICKER_MEASURE_BATCH: number = 32;',
        'MODEL_PICKER_MEASURE_BATCH: number = 4096;', 'batch bound') }),
    },
    {
      name: 'R597 字号改变后仍用旧缓存',
      expect: /1.5 倍字号/,
      mutate: (d) => ({ model: replaceOnce(d.model, 'if (pixels !== this.popupFontPixels)', 'if (false)', 'font scale') }),
    },
    {
      name: 'R597 未取消排队测量',
      expect: /撤销测量定时器/,
      mutate: (d) => ({ model: replaceOnce(d.model, 'clearTimeout(this.popupMeasureTimer);', '', 'cancel width timer') }),
    },
    {
      name: 'R597 渲染期 popupWidth 退回同步查窗口',
      expect: /\[R597\]/,
      mutate: (d) => ({ model: replaceOnce(d.model,
        'const viewport = this.viewportWidth;',
        'const viewport = this.getUIContext().px2vp(window.findWindow(this.getUIContext().getWindowName()).getWindowProperties().windowRect.width);', 'popup sync window query') }),
    },
    {
      name: 'R597 show 打开时未开启监听',
      expect: /\[R597\]/,
      mutate: (d) => ({ model: replaceOnce(d.model,
        '    this.watchPopupViewport();\n    this.opened = true;',
        '    this.opened = true;', 'show watch viewport') }),
    },
    {
      name: 'R597 未订阅 windowSizeChange',
      expect: /\[R597\]/,
      mutate: (d) => ({ model: replaceOnce(d.model,
        "owner.on('windowSizeChange', this.viewportChanged);", '', 'popup size listener') }),
    },
    {
      name: 'R597 打开时未读初始视口',
      expect: /\[R597\]/,
      mutate: (d) => ({ model: replaceOnce(d.model,
        '      this.viewportWindow = owner;\n      this.readPopupViewport();\n      owner.on(\'windowSizeChange\', this.viewportChanged);',
        "      this.viewportWindow = owner;\n      owner.on('windowSizeChange', this.viewportChanged);", 'popup initial viewport read') }),
    },
    {
      name: 'R597 尺寸变化回调未重读视口',
      expect: /\[R597\]/,
      mutate: (d) => ({ model: replaceOnce(d.model,
        'private readonly viewportChanged = (): void => { this.readPopupViewport(); };',
        'private readonly viewportChanged = (): void => {};', 'popup size callback') }),
    },
    {
      name: 'R597 关闭未取消订阅',
      expect: /\[R597\]/,
      mutate: (d) => ({ model: replaceOnce(d.model,
        "    try { owner.off('windowSizeChange', this.viewportChanged); } catch (_) {}", '',
        'popup release listener') }),
    },
    {
      name: 'R597 关闭未清缓存',
      expect: /\[R597\]/,
      mutate: (d) => ({ model: replaceOnce(d.model,
        '    this.viewportWindow = undefined;\n    this.viewportWidth = 0;\n',
        '    this.viewportWindow = undefined;\n', 'popup release cache') }),
    },
    {
      name: 'R597 极小视口缺下限保护',
      expect: /\[R597\]/,
      mutate: (d) => ({ model: replaceOnce(d.model,
        'return Math.max(1, Math.min(target, Math.floor(viewport - MODEL_PICKER_VIEWPORT_INSET)));',
        'return Math.min(target, Math.floor(viewport - MODEL_PICKER_VIEWPORT_INSET));', 'popup tiny viewport floor') }),
    },
    {
      name: 'R597 无窗口时不回退目标宽度',
      expect: /\[R597\]/,
      mutate: (d) => ({ model: replaceOnce(d.model,
        'if (!Number.isFinite(viewport) || viewport <= 0) { return target; }',
        'if (!Number.isFinite(viewport) || viewport <= 0) { return 0; }', 'popup fallback target') }),
    },
    {
      name: 'R597 aboutToDisappear 未释放视口监听',
      expect: /\[R597\]/,
      mutate: (d) => ({ model: replaceOnce(d.model,
        'aboutToDisappear(): void {\n    this.popupSerial++;\n    this.restoreAfterHide = false;\n    this.chooseVersion++;\n    this.pendingSelection = undefined;\n    this.saving = false;\n    this.cancelFocusPending();\n    this.releasePopupViewport();\n  }',
        'aboutToDisappear(): void {\n    this.popupSerial++;\n    this.restoreAfterHide = false;\n    this.chooseVersion++;\n    this.pendingSelection = undefined;\n    this.saving = false;\n    this.cancelFocusPending();\n  }', 'popup disappear release') }),
    },
    {
      name: 'FOCUS 旧轮 focusToken 未失效',
      expect: /\[FOCUS\]/,
      mutate: (d) => ({ model: replaceOnce(d.model,
        'if (token !== this.focusToken) { return; }', '', 'focus token guard') }),
    },
  ];

  let bad = 0;
  for (const arm of arms) {
    let mutated;
    try {
      mutated = { ...data, ...arm.mutate(data) };
    } catch (e) {
      console.log(`  FAIL 自检：${arm.name}（${e.message}）`);
      bad += 1;
      continue;
    }
    const changed = Object.keys(mutated).some((k) => mutated[k] !== data[k]);
    const fails = judge(mutated);
    const red = changed && fails.length > 0 && fails.some((f) => arm.expect.test(f));
    console.log(`  ${red ? 'PASS' : 'FAIL'} 自检：${arm.name}`);
    if (!red) {
      bad += 1;
      if (!changed) console.log('    变异臂未命中源码锚点（anchor drift）');
      else if (fails.length === 0) console.log('    变异体竟然全绿');
      else console.log('    标签不符预期：' + fails.join(' | '));
    }
  }
  console.log(`自检：${arms.length - bad}/${arms.length} 条变异臂判红`);
  return bad > 0 ? 3 : 0;
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  let data;
  try {
    data = load();
  } catch (e) {
    console.error(`✗ ${e.message}`);
    process.exit(2);
  }
  const fails = judge(data);
  if (fails.length > 0) {
    for (const fail of fails) console.error('FAIL ' + fail);
    console.error(`FAIL R55-4 UI P 选择器/审批（B-08/09/13/14）：${fails.length} 条违规`);
    process.exit(1);
  }
  if (process.argv.includes('--self-test')) {
    process.exit(selfTest(data));
  }
  console.log('PASS R55-4 UI P：DrillRow 值/箭头 token + 拒绝钮 l3 描边 + 重名行 gap4 + 团队错误胶囊对齐 + 旧回归保留');
}
