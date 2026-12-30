#!/usr/bin/env node
/**
 * 门禁：手机模型思考强度（星尘动效 / 滑杆手势 / 沉浸光感）。
 *
 * 用 MobileShell 中真实的 ArkTS 方法在可控时钟、画布与定时器下验证：
 * 星尘由外层原生无限平移（双倍宽循环纹理，请求 120Hz）驱动，画布只按 100ms 低频刷新亮度；
 * 仅在可见且超过中点时运行，退出/切页/切后台/换档即停；所有模型共用同一套
 * 粒子数量与时间轨迹（切换不跳变、停顿不瞬移）；滑杆整宽裁剪、透明非交互旋钮、
 * 拖动/点选/吸附（含取消）、自动保存、装饰层让出触摸以及系统沉浸材质均保持有效。
 * 用法：node tools/check-mobile-effort.mjs [--source=<MobileShell.ets>] [--models=<MobileModels.ets>] [--self-test]
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

const arg = (name) => {
  const hit = process.argv.find((item) => item.startsWith('--' + name + '='));
  return hit ? resolve(hit.slice(name.length + 3)) : undefined;
};
const readDefault = (rel) => fileURLToPath(new URL('../' + rel, import.meta.url));
const shellSource = readFileSync(arg('source') ?? arg('shell') ?? readDefault('phone/src/main/ets/mobile/MobileShell.ets'), 'utf8');
const modelsSource = readFileSync(arg('models') ?? readDefault('phone/src/main/ets/mobile/MobileModels.ets'), 'utf8');

const SHELL_METHODS = [
  'effortStarShouldRun', 'stopEffortStarTimer', 'releaseEffortStarSync', 'startEffortStarTwinkle',
  'pendingSheetItemKey', 'pendingSheetItemIdentity', 'pendingSheetAllowed', 'firstPendingSheetItem',
  'pendingSheetItems', 'syncPendingSheet', 'hidePendingSheet', 'pendingForSelected',
  'syncEffortStarTimer', 'ensureEffortStarCache', 'ensureEffortStarLayout', 'drawEffortStars',
  'playEffortHintMorph', 'effortTapPosition', 'effortHaptic', 'pulseEffortLabel', 'updateEffortSelection',
  'snapEffortSlider', 'onEffortSliderPanUpdate', 'onEffortTrackClick', 'scheduleEffortAutoSave',
  'beginEffortDrag', 'pauseEffortAutoSave', 'flushEffortAutoSave', 'cancelEffortAutoSave', 'enterModelPick', 'pickModel', 'openModelPickList',
  'closeModelPickList', 'clearModelPickSubpage', 'openModelSheet', 'findModelOption', 'closeSheet',
  'showSheet', 'resetSheetState', 'clearUploadReport', 'clearToolDetail', 'clearToolDetailReturn', 'clearReasoningPreview', 'invalidateNewSessionConfirm', 'newSessionCurrent', 'releaseHistoryImage', 'dismissHistoryImage',
  'onFeatureSheetWillDisappear', 'onActiveChanged', 'onForegroundActiveChanged',
  'effortSliderMax', 'effortSliderRatio', 'effortFillTranslateX',
  'effortHasStars', 'isModelPickMaxEffort', 'isModelPickMinEffort', 'effortTitleBadgeBaseColor', 'effortTitleBadgeTextColor', 'syncActiveModelFromPick'
];
const OPTIONAL_SHELL_METHODS = [
  'effortFillWidth', 'effortThumbX', 'effortStopX', 'effortThumbTranslateX', 'effortSelectedIndex',
  'syncEffortMotionDirect', 'stopEffortSnapMotion', 'startEffortSnapMotion'
];

function topBlock(source, head, tail) {
  const start = source.indexOf(head);
  const end = start >= 0 ? source.indexOf(tail, start) : -1;
  assert.ok(start >= 0 && end > start, 'MobileModels 缺少 ' + head);
  return source.slice(start, end + tail.length).replace(/^export /gm, '');
}

function modelsCode() {
  return [
    topBlock(modelsSource, 'export const EFFORT_STAR_IDS', '];'),
    topBlock(modelsSource, 'export const EFFORT_TRACK_HEIGHT', ';'),
    topBlock(modelsSource, 'export const EFFORT_THUMB_SIZE', ';'),
    topBlock(modelsSource, 'export const EFFORT_STAR_CYCLE_MS', ';'),
    topBlock(modelsSource, 'export class EffortStarSpec', '\n}'),
    topBlock(modelsSource, 'function effortStarHash', '\n}'),
    topBlock(modelsSource, 'function buildEffortStarSpecs', '\n}'),
    topBlock(modelsSource, 'export const EFFORT_STAR_SPECS', ';')
  ].join('\n');
}

function findMethod(source, name) {
  return source.match(new RegExp('^  (?:(?:private|public|protected|static|async)\\s+)*' + name
    + '\\([^\\n]*\\)[^{}\\n]*\\{[\\s\\S]*?^  \\}', 'm'));
}

function method(source, name) {
  const found = findMethod(source, name);
  assert.ok(found, 'MobileShell 缺少方法 ' + name);
  return found[0];
}

function expandMethods(source, seeds) {
  const names = [];
  const seen = new Set(seeds);
  const queue = [...seeds];
  for (let i = 0; i < queue.length; i++) {
    const found = findMethod(source, queue[i]);
    if (!found) continue;
    for (const match of found[0].matchAll(/this\.(\w+)\(/g)) {
      const name = match[1];
      if (seen.has(name) || !/pending/i.test(name)) continue;
      if (!findMethod(source, name)) continue;
      seen.add(name);
      names.push(name);
      queue.push(name);
    }
  }
  return names;
}

function memberBlock(source, head) {
  let start = source.indexOf(head);
  if (start < 0) {
    const name = head.match(/^  ([A-Za-z_][A-Za-z0-9_]*)\(/);
    if (name) {
      const found = source.match(new RegExp('^  ' + name[1] + '\\([^\\n]*\\)[^{}\\n]*\\{', 'm'));
      if (found) start = found.index;
    }
  }
  assert.ok(start >= 0, 'MobileShell 缺少 ' + head);
  const end = source.indexOf('\n  }\n', start);
  assert.ok(end > start, 'MobileShell 成员未闭合 ' + head);
  return source.slice(start, end + 5);
}

function parseSystemMaterialCalls(block) {
  const calls = [];
  const needle = '.systemMaterial(';
  let from = 0;
  for (;;) {
    const at = block.indexOf(needle, from);
    if (at < 0) break;
    let depth = 1;
    let quote = '';
    let i = at + needle.length;
    for (; i < block.length && depth > 0; i++) {
      const ch = block[i];
      if (quote.length > 0) {
        if (ch === '\\') { i++; continue; }
        if (ch === quote) quote = '';
        continue;
      }
      if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue; }
      if (ch === '(') depth++;
      else if (ch === ')') depth--;
    }
    const call = block.slice(at, i);
    const tinted = call.indexOf('tintedMaterial(');
    assert.ok(tinted >= 0, 'systemMaterial 缺少 tintedMaterial 参数');
    const args = [];
    let arg = '';
    let argDepth = 0;
    let argQuote = '';
    for (let k = tinted + 'tintedMaterial('.length; k < call.length; k++) {
      const ch = call[k];
      if (argQuote.length > 0) {
        arg += ch;
        if (ch === '\\') { k++; if (k < call.length) arg += call[k]; continue; }
        if (ch === argQuote) argQuote = '';
        continue;
      }
      if (ch === "'" || ch === '"' || ch === '`') { arg += ch; argQuote = ch; continue; }
      if (ch === '(') { argDepth++; arg += ch; continue; }
      if (ch === ')') {
        if (argDepth === 0 && args.length > 0 && call.slice(k).trim() === '))') {
          args.push(arg.trim());
          break;
        }
        argDepth--;
        arg += ch;
        continue;
      }
      if (ch === ',' && argDepth === 0) {
        args.push(arg.trim());
        arg = '';
        continue;
      }
      arg += ch;
    }
    calls.push({
      raw: call,
      style: args[0] ? args[0].replace(/^['"`]|['"`]$/g, '') : '',
      interactive: args[1] === 'true' ? true : (args[1] === 'false' ? false : undefined),
      args,
      lightEffect: call.includes('topControlLightColor(')
    });
    from = i;
  }
  return calls;
}

const SPECS_CODE = modelsCode();
const SPEC_META = runInNewContext(stripTypeScriptTypes(SPECS_CODE
  + '\n;({ count: EFFORT_STAR_IDS.length, cycle: EFFORT_STAR_CYCLE_MS, thumb: EFFORT_THUMB_SIZE, track: EFFORT_TRACK_HEIGHT,'
  + ' specs: EFFORT_STAR_SPECS.map((s) => ({ size: s.size, yRatio: s.yRatio, offset: s.offset, twinkle: s.twinkle })) })'), {});

const MAX_MODEL_A = {
  provider: 'qa', providerName: 'QA', modelId: 'qa-max-a', modelName: 'QA Max A', description: '',
  efforts: ['off', 'low', 'medium', 'high', 'max'], defaultEffort: 'max'
};
const MAX_MODEL_B = {
  provider: 'qa', providerName: 'QA', modelId: 'qa-max-b', modelName: 'QA Max B', description: '',
  efforts: ['off', 'low', 'medium', 'high', 'max'], defaultEffort: 'max'
};

function createClock() {
  let now = 1000;
  let serial = 0;
  const timers = new Map();
  const runDue = (limit, maxCount = Infinity) => {
    let count = 0;
    while (count < maxCount) {
      let key = -1;
      let due;
      for (const [id, timer] of timers) {
        if (timer.due <= limit && (due === undefined || timer.due < due.due)) {
          due = timer;
          key = id;
        }
      }
      if (due === undefined) break;
      timers.delete(key);
      if (due.repeat > 0) timers.set(key, { fn: due.fn, due: due.due + due.ms, ms: due.ms, repeat: due.repeat });
      if (due.due > now) now = due.due;
      count++;
      due.fn();
    }
    return count;
  };
  const advance = (ms) => {
    const target = now + ms;
    runDue(target);
    if (now < target) now = target;
  };
  return {
    now: () => now,
    advance,
    jump(ms) { now += ms; },
    fireDue() { return runDue(now, 1); },
    timerCount() { return timers.size; },
    setTimeout(fn, ms) {
      const id = ++serial;
      timers.set(id, { fn, due: now + ms, ms, repeat: 0 });
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
    setInterval(fn, ms) {
      const id = ++serial;
      timers.set(id, { fn, due: now + ms, ms, repeat: ms });
      return id;
    },
    clearInterval(id) { timers.delete(id); }
  };
}

function createCanvas() {
  let arcs = [];
  let consumed = 0;
  let drawCount = 0;
  const ctx = {
    fillStyle: '',
    globalAlpha: 1,
    clearRect() { arcs = []; consumed = 0; drawCount++; },
    beginPath() {},
    arc(x, y, r) { arcs.push({ x, y, r, alpha: ctx.globalAlpha }); },
    fill() {}
  };
  return {
    ctx,
    take() {
      const out = arcs.slice(consumed);
      consumed = arcs.length;
      return out;
    },
    drawCount: () => drawCount
  };
}

let ACTIVE_RUNTIME = '';

function createFixture(options = {}) {
  const run = {
    manualAnimators: options.manualAnimators === true, haptics: [], animations: [], persists: [],
    previews: [], titleChanges: [], animators: [], focusClears: 0, motion: { thumbX: [], fillBlue: [], fillMax: [] }
  };
  const clock = createClock();
  const canvas = createCanvas();
  const FakeDate = class extends Date { static now() { return clock.now(); } };
  const sandbox = {
    setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
    setInterval: clock.setInterval, clearInterval: clock.clearInterval,
    vibrator: { HapticFeedback: { EFFECT_HARD: 7 }, startVibration: () => { run.haptics.push('preset'); return Promise.resolve(); } },
    isNativeDark: () => options.dark === true, Light: { ACCENT: '#007AFF' },
    Curve: { Linear: 'linear', EaseIn: 'ease-in', EaseOut: 'ease-out' },
    curves: { cubicBezierCurve: (...points) => points, springMotion: (response, damping) => ({ spring: [response, damping] }) },
    effortTimeHaptic: () => { run.haptics.push('time'); },
    setAccountBrowserLogin: () => {},
    COMPOSER_FOCUS_RESTORE_DELAY_MS: 160,
    HubPhase: { LIVE: 'live' }, PendingKind: { APPROVAL: 'approval', QUESTION: 'question' },
    Date: FakeDate
  };
  const shell = runInNewContext(ACTIVE_RUNTIME, sandbox);
  const model = options.model ?? MAX_MODEL_A;
  const stubs = {
    getUIContext() {
      return {
        animateTo: (settings, action) => { run.animations.push(settings); action(); },
        getFocusController: () => ({ clearFocus: () => { run.focusClears++; }, requestFocus: () => {} }),
        getPromptAction: () => ({ showToast: () => {} }),
        keyframeAnimateTo(settings, frames) {
          run.reveal = frames.map(frame => {
            frame.event();
            return [shell.effortHintOpacity, shell.effortModelOpacity, shell.effortBeamOpacity, shell.effortBeamSpread];
          });
        },
        createAnimator(options) {
          const animator = {
            setExpectedFrameRateRange(range) { this.rate = range.expected; },
            options, onFrame: undefined, onFinish: undefined, onCancel: undefined, cancelled: false, finished: false,
            play() {
              run.animators.push(animator);
              if (run.manualAnimators) return;
              if (typeof animator.onFrame === 'function') animator.onFrame(1);
              if (typeof animator.onFinish === 'function') animator.onFinish();
              animator.finished = true;
            },
            cancel() {
              animator.cancelled = true;
              if (typeof animator.onCancel === 'function') animator.onCancel();
            }
          };
          return animator;
        }
      };
    },
    previewModelSelection(provider, modelId, name, effort, mode) {
      run.previews.push({ provider, modelId, name, effort, mode });
    },
    enqueueModelPersist(provider, modelId, name, effort, mode) {
      run.persists.push({ provider, modelId, name, effort, mode });
      return Promise.resolve();
    },
    applyModelSelection() { return Promise.resolve(true); },
    resetEffortTitleState() {}, scheduleEffortHintMorph() {}, clearEffortTitleTimers() {},
    showEffortModelTitleDirect() {}, onEffortTitleChanged(wasMax) { run.titleChanges.push(wasMax); },
    beginImeUnderlayHold() {}, armSheetTouchGuard() {}, clearSheetTouchGuard() {}, closeAccountWeb() {},
    setAccountBrowserLogin() {}, stopOssPairPoll() {}, resetNewSessionBottomFlip() {}, resetModelFlowBottomFlip() {},
    clearPermissionSheetState() {}, clearComposerFocusTimer() {}, restoreComposerFocus() {},
    releaseImeUnderlayHold() {}, cancelSessionPressPrefetch() {}, cancelDictation() {},
    cancelComposerFocusRestore() {}, stopReadAloud() {}, flushSnapshotNow() {}, startOrRefresh() {},
    consumeNativeLaunchAction() {}, syncHomeViewportCompact() {}, scheduleComposerFocusRestore() {}
  };
  const sliderWidth = options.width ?? 300;
  Object.assign(shell, {
    active: true, appForegroundActive: true, featureSheetVisible: false, sheet: '', sheetDismissing: false,
    newSessionTicket: 0, creatingSessionTicket: -1, creatingSession: false,
    closingSheetCount: 0, imeUnderlayHeight: 0, keyboardOpen: false, settingsTab: '', newSessionPage: '',
    activeHostId: 'H', composerHost: 'H', composerSession: '', connectBusy: false, scanMode: '',
    pendingSheetVisible: false, pendingSheetKey: '', pendingSheetIdentity: new WeakMap(), pendingSheetIdentitySeq: 0,
    pendingSheetTicket: 0, pendingSheetOpenTicket: 0, pendingSheetShowTicket: 0, pendingSheetFocusTicket: 0,
    pendingApprovalTicket: -1, connectGeneration: 0, composerKey: '',
    pendingReady: false, cachedPending: [], hostPickerOpen: false, aboutOpen: false, huaweiAccountOpen: false,
    cloudSyncOpen: false, systemPickerActive: false, dictationPermissionBusy: false, dictationPermissionDialogOpen: false,
    modelsPage: '', modelFromSettings: false, generalPage: '', generalItemKey: '', generalItemDraft: '',
    generalItemSwitch: false, generalRefreshing: false, diagnosticsPage: '', goalRequest: 0, goalSession: '',
    sessionGoalBusy: false, accountWebPresent: false, floatingPollTimer: -1, composerRevealTimer: -1,
    composerRevealStep: 0, notice: '', modelTarget: options.target ?? 'session', modelDefaultGen: 0,
    modelDefaultCloseTimer: -1, modelDefaultBusy: false, modelDefaultDone: false, launchUrl: '',
    snapshotFlushTimer: -1, historyFlushQueued: false, pendingSnapshot: undefined, snapshotDirty: false,
    modelPickProvider: '', modelPickModel: '', modelPickName: '', modelPickEfforts: [], modelPickEffort: '',
    modelPickEffortPos: 0, modelPickShowList: false, effortSliderWidth: sliderWidth,
    effortDragging: false, effortLabelScale: 1, effortPanStartPos: 0, effortPanInitial: 0,
    effortBeamOpacity: 0, effortBeamSpread: 0, effortHintOpacity: 0, effortHintScale: 1,
    effortModelOpacity: 1, effortModelScale: 1, effortModelShift: 0, pendingEffortSave: undefined,
    effortStarSettings: {}, effortStarCtx: canvas.ctx, effortStarCanvasWidth: sliderWidth * 2,
    effortStarCanvasHeight: options.height ?? SPEC_META.track, effortStarCanvasReady: false,
    effortStarFlowOn: false, effortStarPhase: 0, effortStarLastTick: 0, effortStarTwinkleTimer: -1,
    effortStarRadii: [], effortStarYRatio: [], effortStarOffsets: [], effortStarTwinkleCos: [],
    effortStarTwinkleSin: [], effortStarCenterY: [], effortStarLayoutHeight: -1,
    effortAutoSaveTimer: -1, effortSnapAnimator: undefined, lastSavedKey: '',
    effortLastHapticAt: undefined, effortBadgeSweep: 1,
    effortThumbUpdater: { applyX: (x) => { run.motion.thumbX.push(x); } },
    effortFillBlueUpdater: { applyX: (x) => { run.motion.fillBlue.push(x); } },
    effortStarClipUpdater: { applyX: (x) => { assert.equal(x, run.motion.fillMax.at(-1)); } },
    effortFillMaxUpdater: { applyX: (x) => { run.motion.fillMax.push(x); } },
    currentModelProvider: model.provider, currentModelId: model.modelId, currentModelName: model.modelName,
    currentModelEffort: model.defaultEffort,
    snap: { models: options.models ?? [model], defaultSelection: undefined, selectedSessionId: '', pending: [] },
    ...stubs
  });
  const fixture = {
    shell, run, clock, canvas,
    take: () => canvas.take(),
    drawCount: () => canvas.drawCount(),
    currentAnimator: () => run.animators[run.animators.length - 1],
    stepAnimator(progress) {
      const animator = run.animators[run.animators.length - 1];
      assert.ok(animator, '没有可推进的吸附动画');
      assert.equal(animator.cancelled, false, '吸附动画未取消');
      animator.onFrame(progress);
    },
    finishAnimator() {
      const animator = run.animators[run.animators.length - 1];
      assert.ok(animator, '没有可结束的吸附动画');
      animator.finished = true;
      if (typeof animator.onFinish === 'function') animator.onFinish();
    },
    ready() {
      shell.effortStarCanvasReady = true;
      shell.syncEffortStarTimer();
    }
  };
  return fixture;
}

function openFixture(options = {}) {
  const fixture = createFixture(options);
  fixture.shell.openModelSheet(options.target ?? 'session');
  fixture.shell.effortSliderWidth = options.width ?? 300;
  fixture.ready();
  const initial = fixture.take();
  return { fixture, initial };
}

function expectedArcs(phase, textureWidth, height) {
  const period = textureWidth / 2;
  const out = [];
  for (const spec of SPEC_META.specs) {
    const radius = spec.size / 2;
    let span = height - 2 * radius - 6;
    if (span < 1) span = 1;
    const centerY = radius + 3 + spec.yRatio * span;
    const wave = Math.sin(Math.PI * 2 * (2 * phase + spec.twinkle));
    let alpha = 0.45 + 0.55 * (0.5 + 0.5 * wave);
    if (alpha < 0) alpha = 0;
    else if (alpha > 1) alpha = 1;
    const baseX = spec.offset * period;
    for (let segment = 0; segment <= 2; segment++) {
      const centerX = baseX + segment * period;
      if (centerX - radius > textureWidth) continue;
      out.push({ x: centerX, y: centerY, r: radius, alpha });
    }
  }
  return out;
}

function assertArcs(actual, expected, label, tolerance = 1e-3) {
  assert.equal(actual.length, expected.length, label + '：粒子数量一致');
  for (let i = 0; i < expected.length; i++) {
    assert.ok(Math.abs(actual[i].x - expected[i].x) <= tolerance, label + '：第 ' + i + ' 颗粒子 X 轨迹一致');
    assert.ok(Math.abs(actual[i].y - expected[i].y) <= tolerance, label + '：第 ' + i + ' 颗粒子 Y 轨迹一致');
    if (expected[i].alpha !== undefined && actual[i].alpha !== undefined) {
      assert.ok(Math.abs(actual[i].alpha - expected[i].alpha) <= tolerance, label + '：第 ' + i + ' 颗粒子亮度一致');
    }
  }
}

function sameArcs(left, right, label) {
  assert.equal(left.length, right.length, label + '：粒子数量相同');
  for (let i = 0; i < left.length; i++) {
    assert.ok(Math.abs(left[i].x - right[i].x) <= 1e-6 && Math.abs(left[i].y - right[i].y) <= 1e-6,
      label + '：第 ' + i + ' 颗粒子轨迹相同');
    if (left[i].alpha !== undefined && right[i].alpha !== undefined) {
      assert.ok(Math.abs(left[i].alpha - right[i].alpha) <= 1e-6, label + '：第 ' + i + ' 颗粒子亮度相同');
    }
  }
}

function assertGeometry(actual, baseline, label) {
  assert.equal(actual.length, baseline.length, label + '：副本数量相同');
  for (let i = 0; i < baseline.length; i++) {
    assert.ok(Math.abs(actual[i].x - baseline[i].x) <= 1e-6 && Math.abs(actual[i].y - baseline[i].y) <= 1e-6
      && Math.abs(actual[i].r - baseline[i].r) <= 1e-6, label + '：第 ' + i + ' 颗横向/纵向位置保持静止');
  }
}

function simulate(fixture, intervals, startPhase = 0) {
  const frames = [];
  let phase = startPhase;
  for (const ms of intervals) {
    fixture.clock.advance(ms);
    phase = (phase + ms / SPEC_META.cycle) % 1;
    frames.push({ arcs: fixture.take(), phase });
  }
  return frames;
}

function shellConstDecl(shellText, name) {
  const match = shellText.match(new RegExp('const\\s+' + name + '\\s*(?::[^=]+)?=\\s*[^;]+;'));
  assert.ok(match, 'MobileShell 缺少常量 ' + name);
  return match[0];
}

function shellConstExpr(shellText, name) {
  const match = shellText.match(new RegExp('const\\s+' + name + '\\s*(?::[^=]+)?=\\s*([^;]+);'));
  assert.ok(match, 'MobileShell 缺少常量 ' + name);
  return match[1].trim();
}

function shellConstValue(shellText, name) {
  return runInNewContext(stripTypeScriptTypes('(' + shellConstExpr(shellText, name) + ')'), {});
}

function assertStarRunning(shell, label) {
  assert.equal(shell.effortStarFlowOn, true, label + '：流动状态开启');
  assert.ok(shell.effortStarTwinkleTimer >= 0, label + '：低频闪烁定时器运行');
}

function assertStarStopped(shell, label) {
  assert.equal(shell.effortStarFlowOn, false, label + '：流动状态关闭');
  assert.equal(shell.effortStarTwinkleTimer, -1, label + '：低频闪烁定时器清除');
}

function verify(shellText, modelsText) {
  const problems = [];
  let passed = 0;
  const check = (label, action) => {
    try {
      action();
      passed++;
    } catch (error) {
      problems.push(label + '：' + (error instanceof Error ? error.message : String(error)));
    }
  };

  let runtime;
  try {
    const methods = SHELL_METHODS.map((name) => method(shellText, name));
    const extraSeeds = ['pendingSheetItemKey', 'pendingSheetItemIdentity', 'pendingSheetAllowed', 'firstPendingSheetItem',
      'pendingSheetItems', 'syncPendingSheet', 'hidePendingSheet', 'pendingForSelected'];
    for (const name of expandMethods(shellText, extraSeeds)) methods.push(method(shellText, name));
    for (const name of OPTIONAL_SHELL_METHODS) {
      const found = findMethod(shellText, name);
      if (found) methods.push(found[0]);
    }
    runtime = stripTypeScriptTypes([SPECS_CODE,
      shellConstDecl(shellText, 'EFFORT_STAR_FRAME_RATE_RANGE'),
      shellConstDecl(shellText, 'EFFORT_STAR_TWINKLE_INTERVAL_MS'),
      'class Shell {', ...methods, '}', 'new Shell()'].join('\n'));
  } catch (error) {
    return { passed: 0, problems: ['思考强度方法无法加载：' + (error instanceof Error ? error.message : String(error))] };
  }
  ACTIVE_RUNTIME = runtime;

  // 1. 可见 / 退出 / 切换 / 上半区才跑
  check('灰色最低档和流星最高档按模型顺序判定，允许省略 Off 和 Max', () => {
    for (const efforts of [['low', 'medium', 'high'], ['minimal', 'high'], ['off', 'high', 'xhigh', 'ultra']]) {
      const model = { ...MAX_MODEL_A, efforts, defaultEffort: efforts[0] };
      const { fixture } = openFixture({ model });
      const shell = fixture.shell;
      for (const i of [...efforts.keys(), 0]) {
        shell.updateEffortSelection(i, false);
        assert.equal(shell.modelPickEffort, efforts[i]);
        assert.equal(shell.isModelPickMinEffort(), i === 0);
        assert.equal(shell.isModelPickMaxEffort(), i === efforts.length - 1);
        assert.equal(shell.effortStarShouldRun(), i * 2 > efforts.length - 1);
      }
    }
  });

  check('首档中性灰，末档独立弹动和双光带，连续切换后复位', () => {
    const card = memberBlock(shellText, '  EffortSliderCard() {');
    assert.ok(card.includes('.overlay(this.EffortTitleBadgeSweep())'));
    assert.equal((card.match(/this\.EffortBadgeFlare\(/g) ?? []).length, 2);
    assert.ok(card.includes('.backgroundColor(this.effortTitleBadgeBaseColor())'));
    const model = { ...MAX_MODEL_A, efforts: ['low', 'medium', 'high'], defaultEffort: 'high' };
    for (const dark of [true, false]) {
      const { fixture } = openFixture({ model, dark });
      const { shell, run } = fixture;
      shell.updateEffortSelection(0, false);
      const gray = shell.effortTitleBadgeBaseColor();
      assert.equal(gray, dark ? '#343438' : '#E6E6E8');
      shell.updateEffortSelection(1, false);
      const mid = shell.effortTitleBadgeBaseColor();
      assert.notEqual(mid, gray);
      const normal = run.animations.at(-1).duration;
      shell.updateEffortSelection(2, false);
      assert.ok(![gray, mid].includes(shell.effortTitleBadgeBaseColor()));
      assert.equal(shell.effortTitleBadgeTextColor(), '#FFFFFF');
      const peak = run.animations.at(-1);
      assert.ok(peak.duration > normal && normal >= 700 && peak.duration >= 1100);
      assert.equal(peak.curve, 'linear');
      assert.equal(peak.expectedFrameRateRange.expected, 120);
      assert.equal(shell.effortBadgeSweep, 1);
      assert.equal(shell.effortLabelScale, 1);
    }
  });

  check('徽章掠光只有一个亮度峰值，光带两侧透明', () => {
    const sweep = memberBlock(shellText, '  EffortTitleBadgeSweep() {');
    const palettes = [...sweep.matchAll(/\[\[.*?\]\]/gs)].map(match => match[0]);
    assert.equal(palettes.length, 2, '浅色普通档有单独的蓝紫掠光');
    assert.match(sweep, /colors: isNativeDark\(\) \|\| this.isModelPickMaxEffort\(\)/);
    for (const palette of palettes) {
      const alpha = Array.from(palette.matchAll(/\['#([0-9a-f]{2})[0-9a-f]{6}',/ig), hit => parseInt(hit[1], 16));
      assert.equal(alpha[0], 0);
      assert.equal(alpha.at(-1), 0);
      const peak = alpha.indexOf(Math.max(...alpha));
      assert.ok(peak > 0 && peak < alpha.length - 1);
      for (let i = 1; i < alpha.length; i++) {
        assert.ok(i <= peak ? alpha[i] >= alpha[i - 1] : alpha[i] <= alpha[i - 1]);
      }
    }
  });

  check('额度提示收束后展开模型名，结束时不残留光带', () => {
    const { fixture } = openFixture();
    const { shell, run } = fixture;
    shell.effortHintOpacity = 1;
    shell.effortModelOpacity = 0;
    shell.playEffortHintMorph();
    assert.deepEqual(Array.from(run.reveal, item => Array.from(item)), [
      [0, 0, 1, 0.32], [0, 1, 0.6, 0.82], [0, 1, 0, 1]
    ]);
    assert.equal(shell.effortModelShift, 0);
    assert.equal(shell.effortModelScale, 1);
    shell.onEffortTrackClick({ x: 0 });
    assert.equal(fixture.currentAnimator().rate, 120);
    assert.equal(shell.effortTapReady, true);
    shell.onEffortTrackClick({ x: 150 });
    assert.equal(run.animations.at(-1).expectedFrameRateRange.expected, 120);
  });

  check('最高档可见时启动低频闪烁与原生流动，重复同步不叠启动，隐藏即停', () => {
    const fixture = createFixture({ model: MAX_MODEL_A });
    fixture.shell.openModelSheet('session');
    assert.equal(fixture.shell.effortStarShouldRun(), false, '画布未就绪前不启动');
    fixture.ready();
    assertStarRunning(fixture.shell, '启动');
    assert.equal(fixture.drawCount(), 1, '启动即绘制一次双倍宽纹理');
    assertArcs(fixture.take(), expectedArcs(0, 600, SPEC_META.track), '启动首帧绘制全部循环副本');
    const timerId = fixture.shell.effortStarTwinkleTimer;
    fixture.shell.syncEffortStarTimer();
    fixture.shell.syncEffortStarTimer();
    assert.equal(fixture.shell.effortStarTwinkleTimer, timerId, '重复同步复用同一低频定时器');
    assert.equal(fixture.drawCount(), 1, '重复同步不重复重绘');
    assert.equal(fixture.clock.timerCount(), 1, '只保留一路低频闪烁定时器');
    fixture.clock.advance(100);
    assert.equal(fixture.drawCount(), 2, '100ms 到点重绘一次亮度纹理');
    assertArcs(fixture.take(), expectedArcs(100 / SPEC_META.cycle, 600, SPEC_META.track), '每帧粒子数量与循环副本一致');
    fixture.shell.stopEffortStarTimer();
    assertStarStopped(fixture.shell, '停止');
    assert.equal(fixture.shell.effortStarLastTick, 0, '停止后重置计时起点');
    assert.equal(fixture.clock.timerCount(), 0, '停止清除低频定时器');
    fixture.clock.advance(200);
    assert.equal(fixture.drawCount(), 2, '停止后不再重绘');
    assert.equal(fixture.take().length, 0, '停止后不再绘帧');
  });

  check('星尘由原生无限平移驱动并请求 120Hz，双倍循环纹理 + 100ms 低频闪烁', () => {
    const range = shellConstValue(shellText, 'EFFORT_STAR_FRAME_RATE_RANGE');
    assert.equal(range.expected, 120, '原生动画目标 120Hz');
    assert.equal(range.min, 120, '原生动画下限 120Hz');
    assert.equal(range.max, 120, '原生动画上限 120Hz');
    assert.equal(shellConstValue(shellText, 'EFFORT_STAR_TWINKLE_INTERVAL_MS'), 100, '低频闪烁间隔 100ms');
    const track = memberBlock(shellText, '  EffortSliderTrack() {');
    assert.match(track, /Canvas\(this\.effortStarCtx\)\s*\n\s*\.width\('200%'\)\s*\n\s*\.height\(EFFORT_TRACK_HEIGHT\)\s*\n\s*\.translate\(\{\s*x:\s*this\.effortStarFlowOn \? '0%' : '-50%'\s*\}\)/,
      '星尘画布为双倍宽并由 -50% 到 0% 循环平移');
    assert.match(track, /\.animation\(\{\s*duration:\s*this\.effortStarFlowOn \? EFFORT_STAR_CYCLE_MS : 0,\s*curve:\s*Curve\.Linear,\s*iterations:\s*this\.effortStarFlowOn \? -1 : 1,\s*expectedFrameRateRange:\s*EFFORT_STAR_FRAME_RATE_RANGE\s*\}\)/,
      '原生平移动画匀速无限循环并请求 120Hz，停止时回到静止位');

    const { fixture } = openFixture({ model: MAX_MODEL_A });
    assert.equal(fixture.shell.effortStarCanvasWidth, 600, '默认 300 宽轨道对应 600 宽双周期纹理');
    assert.equal(fixture.drawCount(), 1, '启动即时绘制纹理');
    fixture.clock.advance(99);
    assert.equal(fixture.drawCount(), 1, '不足 100ms 不重绘');
    assert.equal(fixture.take().length, 0, '不足 100ms 无新帧');
    fixture.clock.advance(1);
    assert.equal(fixture.drawCount(), 2, '满 100ms 重绘一次');
    const arcs = fixture.take();
    assertArcs(arcs, expectedArcs(100 / SPEC_META.cycle, 600, SPEC_META.track), '100ms 帧按双倍纹理绘制');
    const period = 300;
    const star0 = arcs.filter((arc) => Math.abs(arc.x) <= 1e-6 || Math.abs(arc.x - period) <= 1e-6
      || Math.abs(arc.x - period * 2) <= 1e-6);
    assert.equal(star0.length, 3, '首颗星按半纹理周期复制三份，首尾无缝衔接');
    assert.ok(star0.every((arc) => Math.abs(arc.y - star0[0].y) <= 1e-6 && Math.abs(arc.alpha - star0[0].alpha) <= 1e-6),
      '相邻周期副本位置与亮度一致');
  });

  check('中低档不运行且清空粒子', () => {
    const fixture = createFixture({ model: MAX_MODEL_A });
    fixture.shell.openModelSheet('session');
    fixture.shell.modelPickEffort = 'medium';
    fixture.shell.modelPickShowList = false;
    fixture.ready();
    assert.equal(fixture.shell.effortStarShouldRun(), false, '中低档不满足运行条件');
    assertStarStopped(fixture.shell, '中低档');
    assert.equal(fixture.drawCount(), 0, '中低档不重绘纹理');
    assert.equal(fixture.take().length, 0, '中低档不绘制粒子');
    fixture.shell.modelPickEffort = 'max';
    fixture.shell.effortStarCanvasReady = true;
    fixture.shell.drawEffortStars();
    assertArcs(fixture.take(), expectedArcs(0, 600, SPEC_META.track), '切回最高档可绘制全部循环副本');
    fixture.shell.modelPickEffort = 'low';
    fixture.shell.drawEffortStars();
    assert.equal(fixture.take().length, 0, '切到低档清空画布');
  });

  check('单档模型不误触发星尘', () => {
    const single = { ...MAX_MODEL_A, modelId: 'single', modelName: 'Single', efforts: ['max'], defaultEffort: 'max' };
    const { fixture, initial } = openFixture({ model: single });
    assert.equal(fixture.shell.isModelPickMaxEffort(), false, '只有一档时没有最高档滑块');
    assertStarStopped(fixture.shell, '单档模型');
    assert.equal(fixture.drawCount(), 0, '不绘制星尘');
    assert.equal(initial.length, 0, '画布为空');
  });

  check('退出浮层 / 返回键关闭立即停帧', () => {
    const a = openFixture({ model: MAX_MODEL_A });
    a.fixture.shell.closeSheet();
    assert.equal(a.fixture.shell.featureSheetVisible, false, '浮层关闭');
    assert.equal(a.fixture.shell.sheet, '', '浮层状态清空');
    assertStarStopped(a.fixture.shell, '关闭即停止');
    assert.equal(a.fixture.shell.modelPickModel, '', '关闭清理模型选择草稿');
    const draws = a.fixture.drawCount();
    a.fixture.clock.advance(200);
    assert.equal(a.fixture.drawCount(), draws, '关闭后不再重绘');
    assert.equal(a.fixture.take().length, 0, '关闭后不再绘帧');

    const b = openFixture({ model: MAX_MODEL_A });
    b.fixture.shell.onFeatureSheetWillDisappear();
    assert.equal(b.fixture.shell.featureSheetVisible, false, '手势退场即不可见');
    assert.equal(b.fixture.shell.sheetDismissing, true, '标记退场中');
    assertStarStopped(b.fixture.shell, '退场立即停帧');
    const bDraws = b.fixture.drawCount();
    b.fixture.clock.advance(200);
    assert.equal(b.fixture.drawCount(), bDraws, '退场后不再重绘');
  });

  check('新建会话退出守卫作废旧票号并保留预设与默认权限', () => {
    const a = openFixture({ model: MAX_MODEL_A });
    const shellA = a.fixture.shell;
    shellA.sheet = 'new';
    shellA.featureSheetVisible = true;
    shellA.activeHostId = 'host-a';
    shellA.composerHost = 'host-a';
    shellA.connectGeneration = 4;
    shellA.newSessionTicket = 10;
    shellA.creatingSessionTicket = 10;
    shellA.creatingSession = true;
    shellA.newAgentPreset = 'agent-a';
    shellA.newPermissionPreset = 'perm-a';
    assert.equal(shellA.newSessionCurrent(10, 'host-a', 4), true, '关闭前当前票号有效');
    shellA.closeSheet();
    assert.equal(shellA.newSessionTicket, 11, '关闭浮层作废旧票号');
    assert.equal(shellA.creatingSessionTicket, -1, '关闭清理在途确认票号');
    assert.equal(shellA.creatingSession, false, '关闭清理在途忙态');
    assert.equal(shellA.newSessionCurrent(10, 'host-a', 4), false, '旧确认立即失效');
    assert.equal(shellA.newAgentPreset, 'agent-a', '关闭不提前清空下一次预设');
    assert.equal(shellA.newPermissionPreset, 'perm-a', '关闭不提前清空默认权限');

    const b = openFixture({ model: MAX_MODEL_A });
    const shellB = b.fixture.shell;
    shellB.sheet = 'new';
    shellB.featureSheetVisible = true;
    shellB.activeHostId = 'host-a';
    shellB.composerHost = 'host-a';
    shellB.connectGeneration = 4;
    shellB.newSessionTicket = 20;
    shellB.creatingSessionTicket = 20;
    shellB.creatingSession = true;
    shellB.newAgentPreset = 'agent-b';
    shellB.newPermissionPreset = 'perm-b';
    assert.equal(shellB.newSessionCurrent(20, 'host-a', 4), true, '退场前当前票号有效');
    shellB.onFeatureSheetWillDisappear();
    assert.equal(shellB.newSessionTicket, 21, '返回键/手势退场作废旧票号');
    assert.equal(shellB.creatingSessionTicket, -1, '退场清理在途确认票号');
    assert.equal(shellB.creatingSession, false, '退场清理在途忙态');
    assert.equal(shellB.newSessionCurrent(20, 'host-a', 4), false, '退场后旧确认立即失效');
    assert.equal(shellB.newAgentPreset, 'agent-b', '退场不清下一次预设');
    assert.equal(shellB.newPermissionPreset, 'perm-b', '退场不清默认权限');
  });

  check('切换浮层 / 到模型列表 / 回到中低档立即停帧并可恢复', () => {
    const a = openFixture({ model: MAX_MODEL_A });
    a.fixture.shell.showSheet('permission');
    assert.equal(a.fixture.shell.sheet, 'permission', '切到权限浮层');
    assertStarStopped(a.fixture.shell, '切走立即停帧');

    const b = openFixture({ model: MAX_MODEL_A });
    b.fixture.shell.openModelPickList();
    assert.equal(b.fixture.shell.modelPickShowList, true, '进入模型列表');
    assertStarStopped(b.fixture.shell, '列表页不跑星尘');
    b.fixture.shell.closeModelPickList();
    assert.equal(b.fixture.shell.modelPickShowList, false, '返回强度页');
    assertStarRunning(b.fixture.shell, '返回最高档恢复星尘');
    assertArcs(b.fixture.take(), expectedArcs(0, 600, SPEC_META.track), '恢复立即绘帧');

    const c = openFixture({ model: MAX_MODEL_A });
    c.fixture.shell.updateEffortSelection(3, true);
    assert.equal(c.fixture.shell.modelPickEffort, 'high', '拖到 high');
    assertStarRunning(c.fixture.shell, '高档保留流动星星');
    assert.equal(c.fixture.shell.isModelPickMaxEffort(), false);
    c.fixture.shell.updateEffortSelection(2, true);
    assertStarStopped(c.fixture.shell, '回到中点停帧');
    c.fixture.shell.updateEffortSelection(4, true);
    assert.equal(c.fixture.shell.modelPickEffort, 'max', '回到最高档');
    assertStarRunning(c.fixture.shell, '最高档重新运行');
    assertArcs(c.fixture.take(), expectedArcs(0, 600, SPEC_META.track), '回到最高档立即绘帧');
  });

  check('切后台 / 失活停止，回前台 / 激活恢复', () => {
    const a = openFixture({ model: MAX_MODEL_A });
    a.fixture.shell.appForegroundActive = false;
    a.fixture.shell.onForegroundActiveChanged();
    assertStarStopped(a.fixture.shell, '后台停帧');
    a.fixture.shell.appForegroundActive = true;
    a.fixture.shell.onForegroundActiveChanged();
    assertStarRunning(a.fixture.shell, '回前台恢复');

    const b = openFixture({ model: MAX_MODEL_A });
    b.fixture.shell.active = false;
    b.fixture.shell.onActiveChanged();
    assertStarStopped(b.fixture.shell, '失活停帧');
    b.fixture.shell.active = true;
    b.fixture.shell.onActiveChanged();
    assertStarRunning(b.fixture.shell, '重新激活恢复');
  });

  check('浮层隐藏 / 丢焦点等逐项条件都阻止运行', () => {
    const cases = [
      ['active', (s) => { s.active = false; }],
      ['appForegroundActive', (s) => { s.appForegroundActive = false; }],
      ['featureSheetVisible', (s) => { s.featureSheetVisible = false; }],
      ['sheet', (s) => { s.sheet = 'permission'; }],
      ['modelPickShowList', (s) => { s.modelPickShowList = true; }],
      ['canvasReady', (s) => { s.effortStarCanvasReady = false; }],
      ['中低档', (s) => { s.modelPickEffort = 'medium'; }]
    ];
    for (const [name, mutate] of cases) {
      const { fixture } = openFixture({ model: MAX_MODEL_A });
      mutate(fixture.shell);
      assert.equal(fixture.shell.effortStarShouldRun(), false, name + ' 不满足运行条件');
      const draws = fixture.drawCount();
      fixture.shell.syncEffortStarTimer();
      assertStarStopped(fixture.shell, name + ' 同步后停止');
      assert.equal(fixture.drawCount(), draws, name + ' 停止后不重绘');
      fixture.clock.advance(200);
      assert.equal(fixture.drawCount(), draws, name + ' 不重绘');
      assert.equal(fixture.take().length, 0, name + ' 不绘帧');
    }
  });

  check('组件销毁回收低频定时器与流动标记，可重建恢复', () => {
    const { fixture } = openFixture({ model: MAX_MODEL_A });
    assertStarRunning(fixture.shell, '销毁前运行');
    fixture.shell.releaseEffortStarSync();
    assertStarStopped(fixture.shell, '销毁回收');
    assert.equal(fixture.shell.effortStarLastTick, 0, '销毁重置计时起点');
    assert.equal(fixture.shell.effortStarCanvasReady, false, '画布就绪标记复位');
    assert.equal(fixture.clock.timerCount(), 0, '销毁清除定时器');
    const draws = fixture.drawCount();
    fixture.clock.advance(200);
    assert.equal(fixture.drawCount(), draws, '销毁后不再重绘');
    assert.equal(fixture.take().length, 0, '销毁后不再绘帧');
    fixture.ready();
    assertStarRunning(fixture.shell, '重建后恢复运行');
    assert.equal(fixture.drawCount(), draws + 1, '重建后立即重绘纹理');
    assertArcs(fixture.take(), expectedArcs(0, 600, SPEC_META.track), '重建首帧按共享规格绘制');
    fixture.clock.advance(100);
    assertArcs(fixture.take(), expectedArcs(100 / SPEC_META.cycle, 600, SPEC_META.track), '重建后低频闪烁继续推进');
  });

  check('低频定时器失活清除后台不推进，恢复后重新计时', () => {
    const { fixture } = openFixture({ model: MAX_MODEL_A });
    fixture.clock.advance(100);
    assertArcs(fixture.take(), expectedArcs(100 / SPEC_META.cycle, 600, SPEC_META.track), '运行中按 100ms 推进');
    fixture.shell.active = false;
    fixture.shell.onActiveChanged();
    assertStarStopped(fixture.shell, '失活清除兜底定时器');
    assert.equal(fixture.clock.timerCount(), 0, '失活后定时器清空');
    const draws = fixture.drawCount();
    fixture.clock.advance(500);
    assert.equal(fixture.drawCount(), draws, '后台期间不重绘');
    assert.equal(fixture.take().length, 0, '后台期间无帧');
    fixture.shell.active = true;
    fixture.shell.onActiveChanged();
    assertStarRunning(fixture.shell, '激活恢复');
    assertArcs(fixture.take(), expectedArcs(100 / SPEC_META.cycle, 600, SPEC_META.track), '恢复首帧保持原相位');
    fixture.clock.advance(100);
    assertArcs(fixture.take(), expectedArcs(200 / SPEC_META.cycle, 600, SPEC_META.track), '重新计时后继续推进');
  });

  // 2. 相同粒子数量与时间轨迹
  check('粒子数量与轨迹由共享规格确定，长时间停顿不跳变', () => {
    const { fixture, initial } = openFixture({ model: MAX_MODEL_A });
    assertArcs(initial, expectedArcs(0, 600, SPEC_META.track), '首帧按共享规格绘制双倍宽循环纹理');
    const frames = simulate(fixture, [100, 100, 100]);
    assert.equal(frames.length, 3);
    for (const frame of frames) {
      assert.equal(frame.arcs.length, expectedArcs(frame.phase, 600, SPEC_META.track).length, '每帧副本数量相同');
      assertArcs(frame.arcs, expectedArcs(frame.phase, 600, SPEC_META.track), '按经过时间推进亮度相位');
    }
    // 延迟回调按 300ms 上限步进，避免星尘亮度瞬移；纹理宽度变化后按新双倍宽重排。
    let phase = frames[frames.length - 1].phase;
    fixture.clock.jump(5000);
    assert.equal(fixture.clock.fireDue(), 1, '触发一次延迟的低频刷新');
    phase = (phase + 300 / SPEC_META.cycle) % 1;
    assertArcs(fixture.take(), expectedArcs(phase, 600, SPEC_META.track), '延迟回调封顶 300ms 步进');
    fixture.shell.effortStarCanvasWidth = 840;
    fixture.shell.effortStarCanvasHeight = SPEC_META.track;
    fixture.shell.effortStarLayoutHeight = -1;
    fixture.shell.drawEffortStars();
    const resized = fixture.take();
    assertArcs(resized, expectedArcs(phase, 840, SPEC_META.track), '改宽后纹理按新宽度重排');
    assert.ok(resized.some((arc) => Math.abs(arc.x - 840) <= 1e-3), '双倍宽纹理尾端周期副本落在新宽度边界');
  });

  check('低频闪烁按真实经过时间推进并封顶 300ms，画布横向位置保持静止', () => {
    const { fixture, initial } = openFixture({ model: MAX_MODEL_A });
    fixture.clock.jump(110);
    assert.equal(fixture.clock.fireDue(), 1, '触发一次延迟回调');
    let arcs = fixture.take();
    assertArcs(arcs, expectedArcs(110 / SPEC_META.cycle, 600, SPEC_META.track), '首次回调按真实经过 110ms 推进');
    assertGeometry(arcs, initial, '首帧延迟后');
    fixture.clock.advance(90);
    arcs = fixture.take();
    assertArcs(arcs, expectedArcs(200 / SPEC_META.cycle, 600, SPEC_META.track), '后续回调按真实时间差 90ms 推进');
    assertGeometry(arcs, initial, '时间差帧');
    fixture.clock.jump(10000);
    assert.equal(fixture.clock.fireDue(), 1, '触发一次超长间隔回调');
    arcs = fixture.take();
    assertArcs(arcs, expectedArcs(500 / SPEC_META.cycle, 600, SPEC_META.track), '超长间隔封顶 300ms');
    assertGeometry(arcs, initial, '封顶帧');
  });

  check('星尘亮度随相位闪烁，横向纹理保持静止且速度由共享周期决定', () => {
    const { fixture, initial } = openFixture({ model: MAX_MODEL_A });
    assertArcs(initial, expectedArcs(0, 600, SPEC_META.track), '首帧亮度');
    const frames = simulate(fixture, [100, 100, 100, 100]);
    for (const frame of frames) {
      assertArcs(frame.arcs, expectedArcs(frame.phase, 600, SPEC_META.track), '帧亮度随相位变化');
      assertGeometry(frame.arcs, initial, '亮度变化时横向纹理位置不变');
    }
    assert.ok(frames.some((frame) => frame.arcs.some((arc, index) =>
      Math.abs(arc.alpha - initial[index].alpha) > 0.05)), '亮度不应冻结为常量');
    for (const frame of frames) {
      for (const arc of frame.arcs) {
        assert.ok(arc.alpha >= 0 && arc.alpha <= 1, '透明度保持在 0..1');
      }
    }
  });

  check('不同模型与会话/默认入口共用同一粒子数量与轨迹', () => {
    const models = [MAX_MODEL_A, MAX_MODEL_B];
    const a = openFixture({ model: MAX_MODEL_A, models, target: 'session' });
    const b = openFixture({ model: MAX_MODEL_B, models, target: 'default' });
    sameArcs(a.initial, b.initial, '首帧');
    assert.equal(a.initial.length, expectedArcs(0, 600, SPEC_META.track).length, '会话入口粒子数量');
    assert.equal(b.initial.length, expectedArcs(0, 600, SPEC_META.track).length, '默认入口粒子数量');
    const intervals = [100, 100, 100];
    const left = simulate(a.fixture, intervals);
    const right = simulate(b.fixture, intervals);
    for (let i = 0; i < left.length; i++) sameArcs(left[i].arcs, right[i].arcs, '第 ' + i + ' 帧');
  });

  check('时间轨迹按经过时间而非回调次数推进', () => {
    const a = openFixture({ model: MAX_MODEL_A });
    const b = openFixture({ model: MAX_MODEL_A });
    const many = simulate(a.fixture, [100, 100, 100]);
    b.fixture.clock.jump(300);
    assert.equal(b.fixture.clock.fireDue(), 1, '长间隔只触发一次回调');
    const once = b.fixture.take();
    assert.equal(a.fixture.drawCount(), 4, '细步进三次回调');
    assert.equal(b.fixture.drawCount(), 2, '一次长间隔回调');
    sameArcs(many[many.length - 1].arcs, once, '相同累计经过时间轨迹一致');
    assertArcs(once, expectedArcs(300 / SPEC_META.cycle, 600, SPEC_META.track), '累计 300ms 相位一致');
  });

  check('最高档切换模型保持相同粒子数量并延续轨迹', () => {
    const models = [MAX_MODEL_A, MAX_MODEL_B];
    const reference = openFixture({ model: MAX_MODEL_A, models });
    const switched = openFixture({ model: MAX_MODEL_A, models });
    const intervals = [100, 100, 100];
    const refFrames = simulate(reference.fixture, intervals);
    const swFrames = simulate(switched.fixture, intervals);
    for (let i = 0; i < intervals.length; i++) sameArcs(swFrames[i].arcs, refFrames[i].arcs, '切换前');
    const phaseBefore = refFrames[refFrames.length - 1].phase;
    switched.fixture.run.persists = [];
    switched.fixture.shell.pickModel(MAX_MODEL_B);
    assert.equal(switched.fixture.shell.modelPickModel, MAX_MODEL_B.modelId, '切到另一最高档模型');
    assert.equal(switched.fixture.shell.modelPickEffort, 'max', '保持最高档');
    assertStarRunning(switched.fixture.shell, '切换后继续运行');
    assertArcs(switched.fixture.take(), expectedArcs(phaseBefore, 600, SPEC_META.track), '切换瞬间不回到起点');
    assert.equal(switched.fixture.run.persists.length, 1, '选模型立即保存一次');
    assert.equal(switched.fixture.run.persists[0].modelId, MAX_MODEL_B.modelId, '保存新模型');
    assert.equal(switched.fixture.run.persists[0].mode, 'session', '会话入口按会话保存');
    const nextRef = simulate(reference.fixture, [100]);
    const nextSw = simulate(switched.fixture, [100], phaseBefore);
    sameArcs(nextRef[0].arcs, nextSw[0].arcs, '切换后轨迹连续');
    sameArcs(nextSw[0].arcs, expectedArcs(nextSw[0].phase, 600, SPEC_META.track), '切换后轨迹符合时间推进');
  });

  check('列表页收起再回来不丢相位，停顿时长不参与推进', () => {
    const { fixture } = openFixture({ model: MAX_MODEL_A });
    const frames = simulate(fixture, [100, 100]);
    const phase = frames[frames.length - 1].phase;
    fixture.shell.openModelPickList();
    assertStarStopped(fixture.shell, '列表页停帧');
    fixture.clock.advance(60000);
    fixture.shell.closeModelPickList();
    assertStarRunning(fixture.shell, '回到强度页恢复运行');
    assertArcs(fixture.take(), expectedArcs(phase, 600, SPEC_META.track), '恢复首帧不因停顿跳变');
    const resumed = simulate(fixture, [100], phase);
    assertArcs(resumed[0].arcs, expectedArcs(resumed[0].phase, 600, SPEC_META.track), '恢复后按低频间隔继续');
    assertArcs(resumed[0].arcs, expectedArcs((phase + 100 / SPEC_META.cycle) % 1, 600, SPEC_META.track), '停顿 60 秒不推进相位');
  });

  // 3. 模型选择手势与沉浸光感
  check('拖动与点选滑杆更新档位、触感、预览与吸附', () => {
    const { fixture } = openFixture({ model: MAX_MODEL_A });
    fixture.run.previews = [];
    fixture.run.haptics = [];
    fixture.shell.enterModelPick(MAX_MODEL_A, 'medium');
    assert.equal(fixture.shell.modelPickEffort, 'medium', '进入指定档位');
    assert.equal(fixture.shell.modelPickEffortPos, 2, '位置对齐档位');
    fixture.shell.beginEffortDrag();
    fixture.shell.onEffortSliderPanUpdate(80);
    assert.equal(fixture.shell.modelPickEffort, 'high', '拖动跨档到 high');
    assert.ok(Math.abs(fixture.shell.modelPickEffortPos - (2 + 80 / 300 * 4)) < 1e-6, '拖动中位置连续');
    assert.equal(fixture.run.previews[fixture.run.previews.length - 1].effort, 'high', '拖动实时预览');
    assert.equal(fixture.run.previews[fixture.run.previews.length - 1].mode, 'session', '会话入口预览模式');
    assert.equal(fixture.run.haptics.length, 1, '跨档反馈触感');
    fixture.shell.onEffortSliderPanUpdate(200);
    assert.equal(fixture.shell.modelPickEffort, 'max', '拖过头夹到最高档');
    assert.equal(fixture.shell.modelPickEffortPos, 4, '位置夹在最高档');
    assert.equal(fixture.run.haptics.length, 2, '再次跨档触感');
    assertStarRunning(fixture.shell, '拖到最高档启动星尘');
    fixture.shell.snapEffortSlider();
    assert.equal(fixture.shell.modelPickEffortPos, 4, '松手吸附到整数档');
    assert.equal(fixture.run.haptics.length, 2, '吸附未跨档不重复触感');
    fixture.shell.onEffortTrackClick({ x: 0 });
    assert.equal(fixture.shell.modelPickEffort, 'off', '点轨道最左到 off');
    fixture.shell.onEffortTrackClick({ x: 180 });
    assert.equal(fixture.shell.modelPickEffort, 'medium', '点轨道 60% 吸到 medium');
    fixture.shell.onEffortTrackClick({ x: 999 });
    assert.equal(fixture.shell.modelPickEffort, 'max', '点轨道右侧越界夹到最高档');
    fixture.shell.enterModelPick(MAX_MODEL_A, 'medium');
    const before = fixture.run.previews.length;
    fixture.shell.effortPanStartPos = 2;
    fixture.shell.onEffortSliderPanUpdate(10);
    assert.equal(fixture.shell.modelPickEffort, 'medium', '小位移不换档');
    assert.equal(fixture.run.previews.length, before, '未换档不重复预览');
  });

  check('强度滑动时只保存最后选择的档位', () => {
    const delayed = openFixture({ model: MAX_MODEL_A, target: 'default' });
    delayed.fixture.run.persists = [];
    delayed.fixture.shell.onEffortTrackClick({ x: 0 });
    delayed.fixture.shell.onEffortTrackClick({ x: 150 });
    delayed.fixture.shell.onEffortTrackClick({ x: 225 });
    assert.equal(delayed.fixture.run.persists.length, 0, '连续跨档先等待防抖');
    delayed.fixture.clock.advance(219);
    assert.equal(delayed.fixture.run.persists.length, 0, '防抖未到不落盘');
    delayed.fixture.clock.advance(1);
    assert.equal(delayed.fixture.run.persists.length, 1, '防抖到点只落盘一次');
    assert.equal(delayed.fixture.run.persists[0].effort, 'high', '落盘最后一次档位');
    assert.equal(delayed.fixture.run.persists[0].mode, 'default', '默认入口按默认模型落盘');
    delayed.fixture.clock.advance(1000);
    assert.equal(delayed.fixture.run.persists.length, 1, '落盘后不重复写');

  });

  check('同一档多次拖动持续更新位置且不重复保存', () => {
    const { fixture } = openFixture({ model: MAX_MODEL_A, target: 'default' });
    fixture.run.persists = [];
    const beginDrag = (startPos) => {
      fixture.shell.modelPickEffortPos = startPos;
      fixture.shell.beginEffortDrag();
    };
    const endDrag = () => {
      fixture.shell.snapEffortSlider();
    };
    // 最高档内反复小幅拖动：位置每次都更新，但不触发保存。
    beginDrag(4);
    fixture.shell.onEffortSliderPanUpdate(-10);
    const firstPos = 4 - 10 / 300 * 4;
    assert.ok(Math.abs(fixture.shell.modelPickEffortPos - firstPos) < 1e-6, '最高档第一次拖动位置更新');
    assert.equal(fixture.shell.modelPickEffort, 'max', '最高档第一次拖动不换档');
    fixture.shell.syncEffortMotionDirect();
    assert.ok(Math.abs(fixture.run.motion.thumbX[fixture.run.motion.thumbX.length - 1] - firstPos / 4 * 300) < 1e-6,
      '最高档第一次拖动同步滑块位移');
    assert.ok(Math.abs(fixture.run.motion.fillMax[fixture.run.motion.fillMax.length - 1] - (firstPos / 4 * 300 - 300)) < 1e-6,
      '最高档第一次拖动以整宽填充负向位移裁剪');
    endDrag();
    assert.equal(fixture.shell.modelPickEffortPos, 4, '最高档第一次松手吸附');
    beginDrag(4);
    fixture.shell.onEffortSliderPanUpdate(-25);
    const secondPos = 4 - 25 / 300 * 4;
    assert.ok(Math.abs(fixture.shell.modelPickEffortPos - secondPos) < 1e-6, '最高档第二次拖动位置再次更新');
    assert.equal(fixture.shell.modelPickEffort, 'max', '最高档内拖动不换档');
    fixture.shell.syncEffortMotionDirect();
    assert.ok(Math.abs(fixture.run.motion.thumbX[fixture.run.motion.thumbX.length - 1] - secondPos / 4 * 300) < 1e-6,
      '最高档第二次拖动同步新的滑块位移');
    assert.ok(Math.abs(fixture.run.motion.fillMax[fixture.run.motion.fillMax.length - 1] - (secondPos / 4 * 300 - 300)) < 1e-6,
      '最高档拖动同步新的整宽填充位移');
    assert.ok(Math.abs(fixture.run.motion.fillBlue[fixture.run.motion.fillBlue.length - 1] - (secondPos / 4 * 300 - 300)) < 1e-6,
      '蓝色填充与最高档填充共用整宽位移');
    endDrag();
    fixture.clock.advance(300);
    assert.equal(fixture.run.persists.length, 0, '最高档内重复拖动不保存');

    // 跨到 high 档保存一次；之后在 high 档内多次拖动只更新位置，不再保存。
    beginDrag(4);
    fixture.shell.onEffortSliderPanUpdate(-80);
    endDrag();
    assert.equal(fixture.shell.modelPickEffort, 'high', '拖到 high 档');
    fixture.clock.advance(220);
    assert.equal(fixture.run.persists.length, 1, '首次换档只保存一次');
    assert.equal(fixture.run.persists[0].effort, 'high', '保存 high 档');
    assert.equal(fixture.run.persists[0].mode, 'default', '默认入口按默认模式保存');

    beginDrag(3);
    fixture.shell.onEffortSliderPanUpdate(-30);
    const thirdPos = 3 - 30 / 300 * 4;
    assert.ok(Math.abs(fixture.shell.modelPickEffortPos - thirdPos) < 1e-6, 'high 档内拖动位置更新');
    assert.equal(fixture.shell.modelPickEffort, 'high', 'high 档内拖动不换档');
    fixture.shell.syncEffortMotionDirect();
    assert.ok(Math.abs(fixture.run.motion.thumbX[fixture.run.motion.thumbX.length - 1] - thirdPos / 4 * 300) < 1e-6,
      'high 档同一档拖动同步新的滑块位移');
    assert.ok(Math.abs(fixture.run.motion.fillMax[fixture.run.motion.fillMax.length - 1] - (thirdPos / 4 * 300 - 300)) < 1e-6,
      'high 档拖动保持整宽剪裁位移');
    endDrag();
    assert.equal(fixture.shell.modelPickEffortPos, 3, 'high 档松手吸附');
    fixture.clock.advance(300);
    assert.equal(fixture.run.persists.length, 1, '同一档第二次拖动不重复保存');

    beginDrag(3);
    fixture.shell.onEffortSliderPanUpdate(20);
    assert.ok(Math.abs(fixture.shell.modelPickEffortPos - (3 + 20 / 300 * 4)) < 1e-6, 'high 档反向拖动位置更新');
    assert.equal(fixture.shell.modelPickEffort, 'high', 'high 档反向拖动不换档');
    endDrag();
    assert.equal(fixture.shell.modelPickEffortPos, 3, 'high 档再次吸附');
    fixture.clock.advance(300);
    assert.equal(fixture.run.persists.length, 1, '同一档多次拖动不重复保存');
  });

  check('松手/点选吸附从当前位置连续缓动无跳变，取消恢复原档不保存', () => {
    const { fixture } = openFixture({ model: MAX_MODEL_A, manualAnimators: true });
    const shell = fixture.shell;
    const assertMotion = (pos, label, targetShell = shell, targetFixture = fixture) => {
      const width = 300;
      const ratio = pos / targetShell.effortSliderMax();
      const last = (list) => list[list.length - 1];
      assert.ok(Math.abs(last(targetFixture.run.motion.thumbX) - width * ratio) <= 1e-6, label + '：旋钮位移与位置一致');
      assert.ok(Math.abs(last(targetFixture.run.motion.fillMax) - (width * ratio - width)) <= 1e-6,
        label + '：最高档整宽填充按负向位移裁剪');
      assert.ok(Math.abs(last(targetFixture.run.motion.fillBlue) - (width * ratio - width)) <= 1e-6,
        label + '：普通整宽填充按负向位移裁剪');
    };
    shell.enterModelPick(MAX_MODEL_A, 'high');
    shell.modelPickEffortPos = 3;
    shell.syncEffortMotionDirect();
    shell.beginEffortDrag();
    assert.equal(shell.effortPanInitial, 3, '记录拖动起点档位');
    const offsetX = 45;
    shell.onEffortSliderPanUpdate(offsetX);
    const beforeSnap = 3 + offsetX / 300 * 4;
    assert.ok(Math.abs(shell.modelPickEffortPos - beforeSnap) < 1e-6, '拖动终点位置连续');
    assert.equal(shell.modelPickEffort, 'max', '拖到最高档');
    assertStarRunning(shell, '拖到最高档启动星尘');
    const beforeAnimators = fixture.run.animators.length;
    shell.snapEffortSlider();
    assert.equal(fixture.currentAnimator().rate, 120);
    assert.equal(fixture.run.animators.length, beforeAnimators + 1, '松手启动吸附动画');
    const releaseAnimator = fixture.currentAnimator();
    assert.ok(Math.abs(shell.modelPickEffortPos - beforeSnap) < 1e-6, '松手首帧停在当前位置不跳到终点');
    assertMotion(beforeSnap, '松手首帧');
    fixture.stepAnimator(0.25);
    const quarter = beforeSnap + (4 - beforeSnap) * (1 - Math.pow(0.75, 3));
    assert.ok(Math.abs(shell.modelPickEffortPos - quarter) < 1e-6, '松手吸附四分之一帧按缓出曲线连续推进');
    assertMotion(quarter, '松手吸附中段');
    fixture.stepAnimator(0.5);
    const half = beforeSnap + (4 - beforeSnap) * (1 - Math.pow(0.5, 3));
    assert.ok(Math.abs(shell.modelPickEffortPos - half) < 1e-6, '松手吸附半程位置连续');
    assert.ok(shell.modelPickEffortPos > quarter && shell.modelPickEffortPos < 4, '吸附过程不越过终点');
    fixture.finishAnimator();
    assert.equal(shell.modelPickEffortPos, 4, '吸附结束落在整数档');
    assert.equal(shell.effortSnapAnimator, undefined, '吸附结束释放动画引用');
    assert.equal(releaseAnimator.cancelled, false, '正常吸附未取消');
    fixture.clock.advance(220);
    assert.equal(fixture.run.persists.length, 1, '松手吸附到新档只保存一次');
    assert.equal(fixture.run.persists[0].effort, 'max', '保存吸附后的最高档');

    const clicked = openFixture({ model: MAX_MODEL_A, manualAnimators: true });
    clicked.fixture.shell.onEffortTrackClick({ x: 0 });
    clicked.fixture.stepAnimator(0.25);
    const first = 4 * 0.75 ** 3;
    assertMotion(first, '首次从满格点到最低档时填充与旋钮同步', clicked.fixture.shell, clicked.fixture);
    clicked.fixture.finishAnimator();
    clicked.fixture.shell.onEffortTrackClick({ x: 300 });
    clicked.fixture.clock.advance(500);
    clicked.fixture.shell.onEffortTrackClick({ x: 150 });
    assert.equal(clicked.fixture.shell.modelPickEffort, 'medium', '点选 60% 落到 medium');
    assert.equal(clicked.fixture.shell.effortTapPosition(), 4, '点选首帧仍停在原位置');
    const native = clicked.fixture.run.animations.at(-1);
    assert.deepEqual(native.curve, [1 / 3, 1, 2 / 3, 1]);
    assert.equal(clicked.fixture.run.animators.length, 1, '仅首次点按使用逐帧回调');
    clicked.fixture.clock.advance(native.duration / 4);
    const clickQuarter = 4 + (2 - 4) * (1 - Math.pow(0.75, 3));
    assert.ok(Math.abs(clicked.fixture.shell.effortTapPosition() - clickQuarter) < 1e-6, '点选吸附连续缓动');
    clicked.fixture.shell.beginEffortDrag();
    assert.equal(clicked.fixture.shell.effortPanStartPos, clickQuarter, '拖动从在途点按的视觉位置接管');
    clicked.fixture.shell.snapEffortSlider(true);
    clicked.fixture.finishAnimator();
    assert.equal(clicked.fixture.shell.modelPickEffortPos, 2, '取消拖动恢复点选目标');

    const cancelled = openFixture({ model: MAX_MODEL_A, manualAnimators: true });
    const cancelShell = cancelled.fixture.shell;
    cancelShell.enterModelPick(MAX_MODEL_A, 'max');
    cancelShell.modelPickEffortPos = 4;
    cancelShell.syncEffortMotionDirect();
    cancelShell.beginEffortDrag();
    cancelShell.onEffortSliderPanUpdate(-45);
    const beforeCancel = 4 - 45 / 300 * 4;
    assert.equal(cancelShell.modelPickEffort, 'high', '拖离最高档');
    assert.ok(Math.abs(cancelShell.modelPickEffortPos - beforeCancel) < 1e-6, '取消前位置连续');
    assertStarRunning(cancelShell, '从最高档拖到高档保留星尘');
    cancelled.fixture.run.persists = [];
    const cancelAnimators = cancelled.fixture.run.animators.length;
    cancelShell.snapEffortSlider(true);
    assert.equal(cancelShell.modelPickEffort, 'max', '取消吸附恢复原档位');
    assertStarRunning(cancelShell, '取消回到最高档恢复星尘');
    assert.ok(Math.abs(cancelShell.modelPickEffortPos - beforeCancel) < 1e-6, '取消首帧仍在当前位置不跳变');
    assert.equal(cancelled.fixture.run.animators.length, cancelAnimators + 1, '取消同样以连续吸附动画回弹');
    const cancelAnimator = cancelled.fixture.currentAnimator();
    cancelled.fixture.stepAnimator(0.5);
    const cancelHalf = beforeCancel + (4 - beforeCancel) * (1 - Math.pow(0.5, 3));
    assert.ok(Math.abs(cancelShell.modelPickEffortPos - cancelHalf) < 1e-6, '取消回弹半程位置连续');
    assertMotion(cancelHalf, '取消回弹中段', cancelShell, cancelled.fixture);
    cancelled.fixture.finishAnimator();
    assert.equal(cancelShell.modelPickEffortPos, 4, '取消回弹结束回到原档位');
    assert.equal(cancelAnimator.cancelled, false, '手势取消由回弹动画收束');
    cancelled.fixture.clock.advance(300);
    assert.equal(cancelled.fixture.run.persists.length, 0, '取消不保存新档位');
  });

  check('模型列表点选回到强度页并恢复星尘，默认入口按默认模式保存', () => {
    const { fixture } = openFixture({ model: MAX_MODEL_A, models: [MAX_MODEL_A, MAX_MODEL_B] });
    fixture.shell.openModelPickList();
    assertStarStopped(fixture.shell, '列表页停帧');
    fixture.run.persists = [];
    fixture.shell.pickModel(MAX_MODEL_B);
    assert.equal(fixture.shell.modelPickShowList, false, '选模型后回到强度页');
    assert.equal(fixture.shell.modelPickModel, MAX_MODEL_B.modelId, '选中新模型');
    assertStarRunning(fixture.shell, '回到最高档继续星尘');
    assert.equal(fixture.run.persists.length, 1, '选模型立即保存');
    assert.equal(fixture.run.persists[0].mode, 'session', '会话入口保存会话模型');
    fixture.shell.showSheet('model');
    fixture.shell.modelTarget = 'default';
    fixture.run.persists = [];
    fixture.shell.pickModel(MAX_MODEL_B);
    assert.equal(fixture.run.persists[0].mode, 'default', '默认入口保存默认模型');
  });

  // 4. 手势可达与沉浸材质（基于构建块的关键行为/结构约束）
  check('滑杆槽固定且仅旋钮参与命中，整宽填充裁剪与手势点击绑定完整', () => {
    const track = memberBlock(shellText, '  EffortSliderTrack() {');
    const modes = [...track.matchAll(/\.hitTestBehavior\(([^)]*)\)/g)].map((item) => item[1].replace(/\s+/g, ''));
    assert.ok(modes.filter(mode => mode === 'HitTestMode.None').length >= 8, '槽底轨、填充、星尘、画布和刻度不能拦截交互');
    assert.equal(modes.filter(mode => mode === 'HitTestMode.Transparent').length, 1, '仅透明旋钮参与命中以承接拖动手势且不阻塞轨道');
    assert.equal(modes.filter(mode => mode === 'HitTestMode.Default').length, 0, '槽与旋钮均不得占用默认命中抢占滑动/点击');
    assert.match(track, /PanGesture\(\{ fingers: 1, direction: PanDirection\.Horizontal, distance: 1 \}\)/);
    for (const token of ['this.beginEffortDrag()',
      'this.onEffortSliderPanUpdate(event.offsetX)', 'this.onEffortTrackClick(event)']) {
      assert.ok(track.includes(token), '轨道手势/点击接线：' + token);
    }
    assert.ok(track.includes('this.snapEffortSlider();') && track.includes('this.snapEffortSlider(true);'), '松手与取消分开处理');
    assert.match(track, /\.onReady\(\(\)\s*=>\s*\{\s*this\.effortStarCanvasReady = true;\s*this\.drawEffortStars\(\);\s*this\.syncEffortStarTimer\(\);\s*\}\)/);
    assert.match(track, /Canvas\(this\.effortStarCtx\)[\s\S]*?\.width\('200%'\)[\s\S]*?\.translate\(\{\s*x:\s*this\.effortStarFlowOn \? '0%' : '-50%'\s*\}\)[\s\S]*?\.clip\(true\)/,
      '星尘画布双倍宽并在固定圆角容器内循环平移裁剪');
    assert.ok(track.includes('.attributeModifier(this.effortFillBlueUpdater)')
      && track.includes('.attributeModifier(this.effortFillMaxUpdater)'), '两档填充通过整宽层位移动画驱动');
    for (const [label, updater] of [['普通填充', 'effortFillBlueUpdater'], ['最高档填充', 'effortFillMaxUpdater']]) {
      const clip = track.match(new RegExp('\\.attributeModifier\\(this\\.' + updater + '\\)[\\s\\S]*?\\.clip\\((true|false)\\)'));
      assert.ok(clip, label + '保持整宽并在固定胶囊内裁剪：缺少裁剪声明');
      assert.equal(clip[1], 'true', label + '保持整宽并在固定胶囊内裁剪');
    }
    assert.ok(!track.includes('applyScale'), '填充不用缩放压缩圆角，改为整宽裁剪');
  });

  check('主题切换后重建滑槽并按当前档位重新测量', () => {
    const card = memberBlock(shellText, '  EffortSliderCard() {');
    const theme = memberBlock(shellText, '  private onNativeDarkChanged(): void {');
    assert.match(card, /ForEach\(this\.rootTabsThemes\(\)[\s\S]*?this\.EffortSliderHost\(\)/);
    assert.ok(theme.includes('this.effortSliderWidth = 0;'));
    assert.ok(theme.includes('this.modelPickEffortPos = this.effortSelectedIndex();'));
  });

  check('浅色旋钮无描边，最高档保留深色原渐变，浅色略加深', () => {
    const track = memberBlock(shellText, '  EffortSliderTrack() {');
    const materials = parseSystemMaterialCalls(track);
    for (const layer of materials) {
      assert.doesNotMatch(layer.args[2], /#[0-9A-F]{2}FFFFFF/i, '浅色玻璃白底上不能只叠白色');
    }
    const thumb = track.slice(track.indexOf('.width(EFFORT_THUMB_SIZE)'));
    assert.match(thumb, /\.border\(\{ width: isNativeDark\(\) \? 0\.8 : 0,/);
    const trackBase = track.slice(0, track.indexOf('.linearGradient('));
    assert.ok(trackBase.includes('.border('), '空槽需独立描边');
    const peak = track.slice(track.indexOf('.attributeModifier(this.effortFillBlueUpdater)'),
      track.indexOf('.attributeModifier(this.effortFillMaxUpdater)'));
    assert.match(peak, /colors: isNativeDark\(\)/);
    const stops = [...peak.matchAll(/#([0-9a-f]{6})'/ig)].map(match => match[1].toLowerCase());
    assert.deepEqual(stops.slice(0, 3), ['2b4cc2', 'ac72ff', '9273f8']);
    assert.equal(stops.length, 6);
    for (let i = 0; i < 3; i++) {
      for (const offset of [0, 2, 4]) {
        const channel = hex => parseInt(hex.slice(offset, offset + 2), 16);
        const reduction = channel(stops[i]) - channel(stops[i + 3]);
        assert.ok(reduction > 0 && reduction <= 16, '浅色仅小幅降低色标亮度');
      }
    }
  });

  check('滑杆槽材质固定非交互，旋钮为透明非交互悬浮材质且保留兼容兜底', () => {
    const track = memberBlock(shellText, '  EffortSliderTrack() {');
    const host = memberBlock(shellText, '  EffortSliderHost() {');
    const card = memberBlock(shellText, '  EffortSliderCard() {');
    const surface = memberBlock(shellText, '  EffortTrackSurface() {');
    assert.ok(surface.includes('this.EffortSliderTrack()') && /\.padding\(\{\s*left:\s*22,\s*right:\s*22\s*\}\)/.test(surface),
      '滑块端点需要为拖动放大留出空间');
    assert.ok(host.includes('HdsTabs()') && host.includes('.tabBar(this.EffortTrackSurface())'), '滑杆由透明 HdsTabs 底栏承载光感');
    for (const pattern of [/\.scrollable\(\s*false\s*\)/, /\.barPosition\(\s*BarPosition\.End\s*\)/,
      /\.barBackgroundColor\(\s*Color\.Transparent\s*\)/, /\.barBackgroundBlurStyle\(\s*BlurStyle\.NONE\s*\)/,
      /\.focusOnTouch\(\s*false\s*\)/, /\.hitTestBehavior\(\s*HitTestMode\.Transparent\s*\)/]) {
      assert.match(host, pattern, '滑杆底栏材质条件：' + pattern);
    }
    const materials = parseSystemMaterialCalls(track);
    assert.equal(materials.length, 3, '轨道/最高档星轨/旋钮各一层系统材质');
    const thin = materials.filter((item) => item.style === 'thin');
    assert.equal(thin.length, 3, '两条轨道和旋钮使用薄材质');
    for (const call of thin) {
      assert.equal(call.interactive, false, '槽内材质必须 interactive=false，避免跟手形变与误触光斑');
      assert.equal(call.lightEffect, false, '槽内材质不得挂触点光感');
    }
    const knob = thin[2];
    assert.equal(knob.interactive, false, '旋钮材质同样 non-interactive，保持透明稳定悬浮');
    assert.ok(knob.args.length >= 4 && knob.args[3] === 'false' && !track.includes('.shadow('), '旋钮避免暗影叠加');
    assert.equal(knob.lightEffect, false, '旋钮不再挂 topControlLightColor 触点光感');
    assert.equal(materials.filter((item) => item.lightEffect).length, 0, '滑杆与旋钮均不挂触点光感');
    assert.ok(!track.includes('topControlLightColor'), '轨道构建块不保留触点光感绑定');
    assert.ok((track.match(/\.backgroundColor\(this\.materialSupported\s*\?\s*Color\.Transparent\s*:/g) || []).length >= 2,
      '轨道与旋钮在材质可用时透明、不可用时保留兜底底色');
    assert.ok(track.includes('.opacity(this.materialSupported && this.isModelPickMaxEffort() ? 0 : 1)'), '最高档隐藏普通轨道材质，避免双层叠加');
    assert.equal((track.match(/\.opacity\(this\.isModelPickMaxEffort\(\) \? 1 : 0\)/g) || []).length, 2, '仅最高档开启渐变与星轨材质');
    assert.ok(track.includes('.opacity(this.effortHasStars() ? 1 : 0)'));
    assert.ok(track.includes('.attributeModifier(this.effortStarClipUpdater)'));
    assert.ok(track.includes('.opacity(this.effortPressed ? 1 : 0)'));
    assert.match(track, /TouchType.Down[\s\S]*?effortPressed = true[\s\S]*?TouchType.Up.*?TouchType.Cancel[\s\S]*?effortPressed = false/);
    assert.ok(track.includes('.hitTestBehavior(HitTestMode.Transparent)'), '旋钮仍参与命中以承接滑动且不阻塞轨道');
    for (const block of [track, host, card]) assert.ok(!block.includes('.backdropBlur('), '不使用手写 backdropBlur 叠加');
    assert.match(card, /\.onAppear\([\s\S]*?this\.syncEffortStarTimer\(\)/, '卡片显示时同步星尘');
    assert.match(card, /\.onDisAppear\([\s\S]*?this\.stopEffortStarTimer\(\)/, '卡片消失时停止星尘');
  });

  check('真实模型列表行不使用 HdsTabs 与系统光感，保留点选与隐藏页阻断', () => {
    const sheet = memberBlock(shellText, '  ModelSheetContent() {');
    const modelRow = memberBlock(shellText, '  ModelOptionRow(model: ModelOption, last: boolean) {');
    const modelTab = memberBlock(shellText, '  ModelOptionRowTabBar(model: ModelOption) {');
    const settingsRow = memberBlock(shellText, '  SettingsModelRow(model: ModelOption, last: boolean) {');
    const settingsTab = memberBlock(shellText, '  SettingsModelRowTabBar(model: ModelOption) {');
    const modelList = memberBlock(shellText, '  ModelListPage() {');
    const settingsList = memberBlock(shellText, '  ModelsListPage() {');
    assert.ok(modelList.includes('this.ModelOptionRow(model') && settingsList.includes('this.SettingsModelRow(model'),
      '列表页使用真实列表行组件');
    for (const [name, block] of [['ModelOptionRow', modelRow], ['ModelOptionRowTabBar', modelTab],
      ['SettingsModelRow', settingsRow], ['SettingsModelRowTabBar', settingsTab]]) {
      assert.ok(!block.includes('HdsTabs('), name + ' 不再套 HdsTabs');
      assert.ok(!block.includes('.systemMaterial('), name + ' 不挂系统光感材质');
      assert.ok(!block.includes('tintedMaterial('), name + ' 不使用 tintedMaterial 光感');
    }
    assert.ok(modelRow.includes('this.ModelOptionRowTabBar(model)'), '模型行直接渲染行内容');
    assert.ok(settingsRow.includes('this.SettingsModelRowTabBar(model)'), '设置模型行直接渲染行内容');
    for (const [name, block] of [['ModelOptionRowTabBar', modelTab], ['SettingsModelRowTabBar', settingsTab]]) {
      assert.ok(block.includes('.linearGradient('), name + ' 保留普通行底色');
      assert.ok(block.includes('.stateStyles(') && !block.includes('.clickEffect('), name + ' 保留原位点按反馈');
    }
    assert.match(modelTab, /\.onClick\([\s\S]*?this\.pickModel\(model\)/, '模型行点击选择模型');
    assert.match(settingsTab, /\.onClick\([\s\S]*?this\.openModelSheet\('default'\)/, '设置模型行点击进入默认选择');
    assert.ok(sheet.includes('.hitTestBehavior(this.modelPickShowList ? HitTestMode.BLOCK_DESCENDANTS : HitTestMode.Default)')
      && sheet.includes('.hitTestBehavior(this.modelPickShowList ? HitTestMode.Default : HitTestMode.BLOCK_DESCENDANTS)'),
      '列表/强度页切换时隐藏页脱离命中，避免误触错选');
  });

  check('ModelsHomeRow 等模型设置入口保持系统光感与点按反馈', () => {
    const settingsContent = memberBlock(shellText, '  SettingsModelsContent() {');
    const addPicker = memberBlock(shellText, '  ModelsAddPickerPage() {');
    const homeRow = memberBlock(shellText, '  ModelsHomeRow(title: string, subtitle: string, action: string, last: boolean) {');
    const homeTab = memberBlock(shellText, '  ModelsHomeRowTabBar(title: string, subtitle: string, action: string) {');
    const providerTab = memberBlock(shellText, '  ModelsProviderAddTabBar() {');
    const providersPage = memberBlock(shellText, '  ModelsProvidersPage() {');
    assert.ok(settingsContent.includes('this.ModelsHomeRow(') && addPicker.includes('this.ModelsHomeRow('),
      '设置入口页面使用模型首页行');
    assert.ok(homeRow.includes('HdsTabs()') && homeRow.includes('.tabBar(this.ModelsHomeRowTabBar(title, subtitle, action))'),
      'ModelsHomeRow 由透明 HdsTabs 底栏承载光感');
    assert.match(homeRow, /\.barBackgroundBlurStyle\(\s*BlurStyle\.NONE\s*\)/);
    assert.match(homeRow, /\.barBackgroundColor\(\s*Color\.Transparent\s*\)/);
    assert.match(homeRow, /\.focusOnTouch\(\s*false\s*\)/);
    for (const entry of [homeTab, providerTab]) {
      assert.match(entry, /Stack\(\)\s*\{\s*Row\(\)[\s\S]*?\.systemMaterial\([\s\S]*?Row\(\{ space:[\s\S]*?\.onClick\(/,
        '沉浸触点仅驱动底层，文字与箭头独立绘制');
      assert.ok(entry.includes('.accessibilityText(') && (entry.match(/HitTestMode\.Transparent/g) ?? []).length === 2,
        '前景不截获点击，底层保留无障碍说明');
    }
    const homeCalls = parseSystemMaterialCalls(homeTab);
    assert.equal(homeCalls.length, 1, 'ModelsHomeRow 入口保留系统光感材质');
    assert.equal(homeCalls[0].style, 'thin', 'ModelsHomeRow 使用 thin 系统材质');
    assert.equal(homeCalls[0].interactive, true, 'ModelsHomeRow 保持可交互光感');
    assert.equal(homeCalls[0].lightEffect, true, 'ModelsHomeRow 保留触点光感');
    assert.ok(homeTab.includes('.stateStyles(') && !homeTab.includes('.clickEffect('), 'ModelsHomeRow 保留点按反馈');
    assert.ok(providersPage.includes('HdsTabs()') && providersPage.includes('.tabBar(this.ModelsProviderAddTabBar())'),
      '模型提供方添加入口继续由 HdsTabs 承载光感');
    const providerCalls = parseSystemMaterialCalls(providerTab);
    assert.equal(providerCalls.length, 1, '模型提供方添加入口保留系统光感材质');
    assert.equal(providerCalls[0].style, 'thin', '模型提供方添加入口使用 thin 系统材质');
    assert.equal(providerCalls[0].interactive, true, '模型提供方添加入口保持可交互光感');
    assert.equal(providerCalls[0].lightEffect, true, '模型提供方添加入口保留触点光感');
    assert.ok(providerTab.includes('.stateStyles(') && !providerTab.includes('.clickEffect('), '模型提供方添加入口保留点按反馈');
  });

  return { passed, problems };
}

function detectMutants(mutants, baseShell) {
  const missed = [];
  for (const [label, mutate] of mutants) {
    const mutated = mutate(baseShell);
    assert.notEqual(mutated, baseShell, '自测变异未生效：' + label);
    const result = verify(mutated, modelsSource);
    if (result.problems.length === 0) missed.push(label);
  }
  return missed;
}

function replaceOnce(from, to) {
  return (source) => {
    const at = source.indexOf(from);
    assert.ok(at >= 0, '自测变异锚点缺失：' + from.slice(0, 60));
    return source.slice(0, at) + to + source.slice(at + from.length);
  };
}

function replacePattern(pattern, replacement) {
  return (source) => {
    const re = new RegExp(pattern.source, pattern.flags.replace('g', ''));
    const match = source.match(re);
    assert.ok(match && typeof match.index === 'number', '自测变异锚点缺失：' + pattern);
    const mutated = match[0].replace(re, replacement);
    return source.slice(0, match.index) + mutated + source.slice(match.index + match[0].length);
  };
}

function replaceBlock(from, to) {
  return (source) => {
    const at = source.indexOf(from);
    assert.ok(at >= 0, '自测变异锚点缺失：' + from.slice(0, 60));
    const end = source.indexOf('\n  }\n', at);
    assert.ok(end > at, '自测变异块未闭合');
    const block = source.slice(at, end + 5);
    assert.ok(block.includes(to.old), '自测变异块内锚点缺失：' + to.old);
    return source.slice(0, at) + block.replace(to.old, to.new) + source.slice(end + 5);
  };
}

function replaceBlockOccurrence(from, oldText, newText, nth = 0) {
  return (source) => {
    const at = source.indexOf(from);
    assert.ok(at >= 0, '自测变异锚点缺失：' + from.slice(0, 60));
    const end = source.indexOf('\n  }\n', at);
    assert.ok(end > at, '自测变异块未闭合');
    const block = source.slice(at, end + 5);
    let hit = -1;
    let index = 0;
    for (let count = 0; count <= nth; count++) {
      hit = block.indexOf(oldText, index);
      assert.ok(hit >= 0, '自测变异块内锚点缺失：' + oldText);
      index = hit + oldText.length;
    }
    const mutated = block.slice(0, hit) + newText + block.slice(hit + oldText.length);
    return source.slice(0, at) + mutated + source.slice(end + 5);
  };
}

function replaceBlockMatch(from, pattern, replacement) {
  return (source) => {
    const at = source.indexOf(from);
    assert.ok(at >= 0, '自测变异锚点缺失：' + from.slice(0, 60));
    const end = source.indexOf('\n  }\n', at);
    assert.ok(end > at, '自测变异块未闭合');
    const block = source.slice(at, end + 5);
    assert.ok(pattern.test(block), '自测变异块内锚点缺失：' + pattern);
    return source.slice(0, at) + block.replace(pattern, replacement) + source.slice(end + 5);
  };
}

const baseResult = verify(shellSource, modelsSource);

if (process.argv.includes('--self-test')) {
  assert.equal(baseResult.problems.length, 0, '基线未通过自测前置：\n' + baseResult.problems.join('\n'));
  const mutants = [
    ['主题切换沿用旧滑槽宽度', replaceBlockOccurrence('  private onNativeDarkChanged(): void {',
      'this.effortSliderWidth = 0;', '', 0)],
    ['浅色槽退回白色', replaceOnce("'#7D9BACCA'", "'#99FFFFFF'")],
    ['浅色旋钮重新描边', replaceOnce("width: isNativeDark() ? 0.8 : 0, color: '#B3FFFFFF'", "width: 1.2, color: '#B3FFFFFF'")],
    ['最高档深色被替换', replaceOnce("'#ac72ff'", "'#6434DA'")],
    ['浅色渐变过暗', replaceOnce("'#A367F7'", "'#6434DA'")],
    ['浅色掠光双闪', replaceOnce("['#B967ACFF', 0.46]", "['#0067ACFF', 0.46]")],
    ['光带双闪', replaceOnce("['#ADFFF7DF', 0.46]", "['#00FFF7DF', 0.46]")],
    ['首次点按未走连续吸附', replaceOnce('if (!this.effortTapReady) {', 'if (false) {')],
    ['点按打断瞬移', replaceOnce('const position: number = this.effortTapPosition();', 'const position: number = this.modelPickEffortPos;')],
    ['光带未消失', replaceOnce('this.effortBeamOpacity = 0;\n        this.effortBeamSpread = 1;', 'this.effortBeamOpacity = 1;\n        this.effortBeamSpread = 1;')],
    ['吸附缺少帧率请求', replaceOnce('animator.setExpectedFrameRateRange(EFFORT_STAR_FRAME_RATE_RANGE);', '')],
    ['首档只认 off', replaceOnce('this.modelPickEffort === this.modelPickEfforts[0]', "this.modelPickEffort === 'off'")],
    ['色块漏掉扫光', replaceOnce('.overlay(this.EffortTitleBadgeSweep())', '')],
    ['末档与普通档同节奏', replaceOnce('duration: peak ? 1380 : 840', 'duration: 330')],
    ['退出后台仍运行', replaceOnce('this.active && this.appForegroundActive && this.featureSheetVisible',
      'this.active && this.featureSheetVisible')],
    ['中低档也运行', replaceOnce('&& this.effortStarCanvasReady && this.effortStarCanvasWidth > 0.5 && this.effortHasStars();',
      '&& this.effortStarCanvasReady && this.effortStarCanvasWidth > 0.5;')],
    ['停止不清流动标记', replaceOnce('    if (this.effortStarFlowOn) {\n      this.effortStarFlowOn = false;\n    }',
      '    if (this.effortStarFlowOn) {\n      void 0;\n    }')],
    ['停止不清低频定时器', replaceOnce('    if (this.effortStarTwinkleTimer >= 0) {\n      clearInterval(this.effortStarTwinkleTimer);\n      this.effortStarTwinkleTimer = -1;\n    }',
      '    if (this.effortStarTwinkleTimer >= 0) {\n      this.effortStarTwinkleTimer = -1;\n    }')],
    ['浮层切走不停帧', replaceOnce("      if (name !== 'model') {\n        this.stopEffortStarTimer();\n      }\n", '')],
    ['关闭不清模型草稿', replaceOnce('    this.stopEffortStarTimer();\n    this.clearEffortTitleTimers();\n    this.effortHintOpacity = 0;',
      '    this.clearEffortTitleTimers();\n    this.effortHintOpacity = 0;')],
    ['换模型重置相位', replaceOnce('    this.effortLabelScale = 1;\n    this.effortBadgeSweep = 1;\n    this.resetEffortTitleState();\n    this.scheduleEffortHintMorph();',
      '    this.effortLabelScale = 1;\n    this.effortBadgeSweep = 1;\n    this.effortStarPhase = 0;\n    this.resetEffortTitleState();\n    this.scheduleEffortHintMorph();')],
    ['粒子数量少一颗', replaceOnce('    const count: number = radii.length;\n    const centerY: number[] = this.effortStarCenterY;',
      '    const count: number = Math.max(0, radii.length - 1);\n    const centerY: number[] = this.effortStarCenterY;')],
    ['轨迹速度翻倍', replaceOnce('this.effortStarPhase = (this.effortStarPhase + elapsed / EFFORT_STAR_CYCLE_MS) % 1;',
      'this.effortStarPhase = (this.effortStarPhase + elapsed / (EFFORT_STAR_CYCLE_MS * 2)) % 1;')],
    ['长停顿不封顶跳变', replaceOnce('Math.max(1, Math.min(300, now - this.effortStarLastTick))',
      'Math.max(1, now - this.effortStarLastTick)')],
    ['重复同步重复重绘', replaceOnce('    if (this.effortStarFlowOn) {\n      if (this.effortStarTwinkleTimer < 0) {\n        this.startEffortStarTwinkle();\n      }\n      return;\n    }\n', '')],
    ['原生动画未请求 120Hz', replaceOnce('{ expected: 120, min: 120, max: 120 }',
      '{ expected: 60, min: 60, max: 60 }')],
    ['低频闪烁不是 100ms', replaceOnce('const EFFORT_STAR_TWINKLE_INTERVAL_MS: number = 100;',
      'const EFFORT_STAR_TWINKLE_INTERVAL_MS: number = 16;')],
    ['原生平移未无限循环', replaceOnce('iterations: this.effortStarFlowOn ? -1 : 1,', 'iterations: 1,')],
    ['原生平移周期错误', replaceOnce('duration: this.effortStarFlowOn ? EFFORT_STAR_CYCLE_MS : 0,',
      'duration: this.effortStarFlowOn ? EFFORT_STAR_CYCLE_MS * 2 : 0,')],
    ['循环纹理不是双倍宽', replaceBlockOccurrence('  EffortSliderTrack() {', ".width('200%')", ".width('100%')", 0)],
    ['循环纹理只画一个周期', replaceOnce('for (let segment: number = 0; segment <= 2; segment++) {',
      'for (let segment: number = 0; segment <= 1; segment++) {')],
    ['中低档不清画布', replaceOnce('if (textureWidth <= 0 || !this.effortHasStars()) {',
      'if (textureWidth <= 0) {')],
    ['闪烁忽略真实经过时间', replaceOnce('const elapsed: number = Math.max(1, Math.min(300, now - this.effortStarLastTick));',
      'const elapsed: number = EFFORT_STAR_TWINKLE_INTERVAL_MS;')],
    ['星尘亮度冻结', replaceOnce('let alpha: number = 0.45 + 0.55 * (0.5 + 0.5 * twinkleWave);',
      'let alpha: number = 0.5;')],
    ['整宽填充丢失裁剪', replaceBlockMatch('  EffortSliderTrack() {',
      /\.attributeModifier\(this\.effortFillBlueUpdater\)[\s\S]*?\.clip\(true\)/,
      (match) => match.replace('.clip(true)', '.clip(false)'))],
    ['整宽填充位移失效', replaceOnce('return this.effortFillWidth() - width;', 'return -width;')],
    ['吸附首帧跳到终点', replaceOnce('    this.stopEffortSnapMotion();\n    this.modelPickEffortPos = fromPos;',
      '    this.stopEffortSnapMotion();\n    this.modelPickEffortPos = toPos;')],
    ['吸附取消不恢复原档', replaceOnce('const target: number = cancelled ? restoreTarget : releaseTarget;',
      'const target: number = releaseTarget;')],
    ['吸附取消仍切到松手档', replaceOnce('this.updateEffortSelection(cancelled ? this.effortPanInitial : from, true);',
      'this.updateEffortSelection(from, true);')],
    ['吸附缓动首帧跳到终点', replaceOnce('const eased: number = 1 - remain * remain * remain;', 'const eased: number = 1;')],
    ['同一档重复保存', replaceOnce('if (!cancelled && target !== this.effortPanInitial) {',
      'if (!cancelled) {')],
    ['端点裁切', replaceOnce('.padding({ left: 22, right: 22 })', '.padding(0)')],
    ['槽内普通轨道 interactive=true', replaceBlockOccurrence('  EffortSliderTrack() {',
      "tintedMaterial('thin', false,", "tintedMaterial('thin', true,", 0)],
    ['槽内普通轨道挂触点光感', replaceBlockMatch('  EffortSliderTrack() {',
      /(tintedMaterial\('thin', false,[\s\S]*?false)\)\)/,
      (match, head) => head + ',\n          topControlLightColor(this.nativeDark)))')],
    ['槽内星轨 interactive=true', replaceBlockOccurrence('  EffortSliderTrack() {',
      "tintedMaterial('thin', false,", "tintedMaterial('thin', true,", 1)],
    ['隐藏轨道仍拦截', replaceOnce("          .animation({ duration: 340, curve: Curve.EaseOut })\n          .position({ x: 0, y: 14 })\n          .hitTestBehavior(HitTestMode.None)\n      }\n      Row() {",
      "          .animation({ duration: 340, curve: Curve.EaseOut })\n          .position({ x: 0, y: 14 })\n          .hitTestBehavior(HitTestMode.Default)\n      }\n      Row() {")],
    ['旋钮退回不参与命中', replaceOnce('        .hitTestBehavior(HitTestMode.Transparent)', '        .hitTestBehavior(HitTestMode.None)')],
    ['旋钮材质改为交互', replaceBlockOccurrence('  EffortSliderTrack() {',
      "tintedMaterial('thin', false,", "tintedMaterial('thin', true,", 2)],
    ['旋钮带暗影', replaceOnce("'#8CC5D6F1', false))", "'#8CC5D6F1', true))")],
    ['旋钮重新挂触点光感', replaceOnce("'#8CC5D6F1', false))", "'#8CC5D6F1', false, topControlLightColor(this.nativeDark)))")],
    ['档位点常驻', replaceOnce('.opacity(this.effortPressed ? 1 : 0)', '.opacity(1)')],
    ['取消手势不隐藏点', replaceBlockOccurrence('  EffortSliderTrack() {', 'TouchType.Cancel', 'TouchType.Move', 0)],
    ['星星未裁剪', replaceOnce('.attributeModifier(this.effortStarClipUpdater)', '')],
    ['高档没有星星', replaceOnce('this.effortSelectedIndex() * 2 > this.effortSliderMax()', 'this.isModelPickMaxEffort()')],
    ['模型行重新套 HdsTabs', replaceBlock('  ModelOptionRow(model: ModelOption, last: boolean) {',
      { old: '      this.ModelOptionRowTabBar(model)',
        new: '      HdsTabs() {\n        TabContent() {\n        }\n        .tabBar(this.ModelOptionRowTabBar(model))\n      }' })],
    ['模型行重新挂光感', replaceBlock('  ModelOptionRowTabBar(model: ModelOption) {',
      { old: '    .stateStyles(', new: "    .systemMaterial(tintedMaterial('thin', true, '#CCFFFFFF', false))\n    .stateStyles(" })],
    ['设置模型行重新套 HdsTabs', replaceBlock('  SettingsModelRow(model: ModelOption, last: boolean) {',
      { old: '      this.SettingsModelRowTabBar(model)',
        new: '      HdsTabs() {\n        TabContent() {\n        }\n        .tabBar(this.SettingsModelRowTabBar(model))\n      }' })],
    ['设置模型行重新挂光感', replaceBlock('  SettingsModelRowTabBar(model: ModelOption) {',
      { old: '    .stateStyles(', new: "    .systemMaterial(tintedMaterial('thin', true, '#CCFFFFFF', false))\n    .stateStyles(" })],
    ['模型设置前景拦截点击', replaceBlock('  ModelsHomeRowTabBar(title: string, subtitle: string, action: string) {',
      { old: 'HitTestMode.Transparent', new: 'HitTestMode.Default' })],
    ['设置入口行丢 HdsTabs 光感', replaceBlock('  ModelsHomeRow(title: string, subtitle: string, action: string, last: boolean) {',
      { old: '      HdsTabs() {', new: '      Column() {' })],
    ['设置入口行丢触点光感', replaceBlock('  ModelsHomeRowTabBar(title: string, subtitle: string, action: string) {',
      { old: '      topControlLightColor(this.nativeDark)))', new: '      ))' })],
    ['提供方入口丢系统材质', replaceBlock('  ModelsProviderAddTabBar() {',
      { old: '.systemMaterial(tintedMaterial(', new: '.observeMaterial(tintedMaterial(' })],
    ['点选轨道失效', replaceOnce('const ratio: number = Math.max(0, Math.min(1, event.x / width));', 'const ratio: number = 0;')],
    ['拖动位移失效', replaceOnce('const nextPos: number = this.effortPanStartPos + offsetX / width * max;', 'const nextPos: number = this.effortPanStartPos;')],
    ['最高档双层材质', replaceOnce('.opacity(this.materialSupported && this.isModelPickMaxEffort() ? 0 : 1)', '.opacity(1)')],
    ['光感底栏叠模糊', replaceBlock('  EffortSliderHost() {', { old: '.barBackgroundBlurStyle(BlurStyle.NONE)', new: '.barBackgroundBlurStyle(BlurStyle.Thin)' })],
    ['隐藏页仍抢命中', replaceOnce('.hitTestBehavior(this.modelPickShowList ? HitTestMode.BLOCK_DESCENDANTS : HitTestMode.Default)',
      '.hitTestBehavior(HitTestMode.Default)')],
    ['画布就绪不同步', replaceOnce('              this.effortStarCanvasReady = true;\n              this.drawEffortStars();\n              this.syncEffortStarTimer();',
      '            this.effortStarCanvasReady = true;\n            this.drawEffortStars();')],
    ['退出未作废新建确认', replaceBlock('  private resetSheetState(): void {',
      { old: '    this.invalidateNewSessionConfirm();\n', new: '' })],
    ['作废未清在途忙态', replaceOnce('    if (this.creatingSessionTicket >= 0) {\n      this.creatingSessionTicket = -1;\n      this.creatingSession = false;\n    }',
      '    if (this.creatingSessionTicket >= 0) {\n      this.creatingSessionTicket = -1;\n    }')]
  ];
  const missed = detectMutants(mutants, shellSource);
  if (missed.length > 0) {
    console.error('❌ 自测漏检：\n' + missed.map((item) => '   - ' + item).join('\n'));
    process.exit(1);
  }
  console.log(`# 门禁：手机思考强度星尘 / 手势 / 光感\nPASS ${baseResult.passed} 项；自测检出 ${mutants.length} 个回归。`);
  process.exit(0);
}

if (baseResult.problems.length === 0) {
  console.log(`# 门禁：手机思考强度星尘 / 手势 / 光感\nPASS ${baseResult.passed} 项：可见性、退出切换、粒子数量与轨迹、滑杆手势、自动保存、沉浸光感。`);
  process.exit(0);
}
console.error(`# 门禁：手机思考强度星尘 / 手势 / 光感\n❌ ${baseResult.problems.length} 项缺失：`);
for (const problem of baseResult.problems) console.error('   - ' + problem);
process.exit(1);