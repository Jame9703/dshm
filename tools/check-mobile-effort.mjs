#!/usr/bin/env node
/**
 * 门禁：手机模型思考强度（星尘动效 / 滑杆手势 / 沉浸光感）。
 *
 * 用 MobileShell 中真实的 ArkTS 方法在可控时钟、VSync、画布与定时器下验证：
 * 星尘只在可见且处于最高档时运行，退出/切页/切后台/换档即停；所有模型共用同一套
 * 粒子数量与时间轨迹（切换不跳变、停顿不瞬移）；滑杆拖动/点选、自动保存、
 * 装饰层让出触摸以及系统沉浸材质均保持有效。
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
  'effortStarShouldRun', 'stopEffortStarTimer', 'releaseEffortStarSync', 'startEffortStarFallback',
  'syncEffortStarTimer', 'onEffortStarFrame', 'ensureEffortStarSync', 'ensureEffortStarCache',
  'ensureEffortStarLayout', 'drawEffortStars', 'effortHaptic', 'pulseEffortLabel', 'updateEffortSelection',
  'snapEffortSlider', 'onEffortSliderPanUpdate', 'onEffortTrackClick', 'scheduleEffortAutoSave',
  'cancelEffortAutoSave', 'enterModelPick', 'pickModel', 'openModelPickList',
  'closeModelPickList', 'clearModelPickSubpage', 'openModelSheet', 'findModelOption', 'closeSheet',
  'showSheet', 'resetSheetState', 'onFeatureSheetWillDisappear', 'onActiveChanged', 'onForegroundActiveChanged',
  'effortSliderMax', 'effortSliderRatio', 'effortFillWidth', 'effortThumbX', 'effortStopX',
  'isModelPickMaxEffort', 'isModelPickOffEffort', 'syncActiveModelFromPick'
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

function method(source, name) {
  const found = source.match(new RegExp('^  (?:private )?(?:async )?' + name + '\\([^\\n]*\\)[^{}\\n]*\\{[\\s\\S]*?^  \\}', 'm'));
  assert.ok(found, 'MobileShell 缺少方法 ' + name);
  return found[0];
}

function memberBlock(source, head) {
  const start = source.indexOf(head);
  assert.ok(start >= 0, 'MobileShell 缺少 ' + head);
  const end = source.indexOf('\n  }\n', start);
  assert.ok(end > start, 'MobileShell 成员未闭合 ' + head);
  return source.slice(start, end + 5);
}

const SPECS_CODE = modelsCode();
const SPEC_META = runInNewContext(stripTypeScriptTypes(SPECS_CODE
  + '\n;({ count: EFFORT_STAR_IDS.length, cycle: EFFORT_STAR_CYCLE_MS, thumb: EFFORT_THUMB_SIZE, track: EFFORT_TRACK_HEIGHT,'
  + ' specs: EFFORT_STAR_SPECS.map((s) => ({ size: s.size, yRatio: s.yRatio, offset: s.offset })) })'), {});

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
  const advance = (ms) => {
    const target = now + ms;
    for (;;) {
      let key = -1;
      let due;
      for (const [id, timer] of timers) {
        if (timer.due <= target && (due === undefined || timer.due < due.due)) {
          due = timer;
          key = id;
        }
      }
      if (due === undefined) break;
      timers.delete(key);
      if (due.repeat > 0) timers.set(key, { fn: due.fn, due: due.due + due.ms, ms: due.ms, repeat: due.repeat });
      now = due.due;
      due.fn();
    }
    now = target;
  };
  return {
    now: () => now,
    advance,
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
  const ctx = {
    fillStyle: '',
    globalAlpha: 1,
    clearRect() { arcs = []; consumed = 0; },
    beginPath() {},
    arc(x, y, r) { arcs.push({ x, y, r }); },
    fill() {}
  };
  return {
    ctx,
    take() {
      const out = arcs.slice(consumed);
      consumed = arcs.length;
      return out;
    }
  };
}

function createDisplaySync(run) {
  const syncs = [];
  return {
    syncs,
    current: () => syncs[syncs.length - 1],
    displaySync: {
      create() {
        const entry = {
          listeners: [], running: false, starts: 0, stops: 0, offs: 0,
          setExpectedFrameRateRange(range) { entry.rate = range; },
          on(type, fn) { entry.listeners.push({ type, fn }); },
          off(type, fn) { entry.offs++; entry.listeners = entry.listeners.filter((item) => item.fn !== fn); },
          start() { entry.starts++; if (run.failStart) throw new Error('vsync unavailable'); entry.running = true; },
          stop() { entry.stops++; entry.running = false; }
        };
        syncs.push(entry);
        return entry;
      }
    }
  };
}

let ACTIVE_RUNTIME = '';

function createFixture(options = {}) {
  const run = { failStart: false, haptics: [], animations: [], persists: [], previews: [], titleChanges: [] };
  const clock = createClock();
  const canvas = createCanvas();
  const syncKit = createDisplaySync(run);
  const FakeDate = class extends Date { static now() { return clock.now(); } };
  const sandbox = {
    setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
    setInterval: clock.setInterval, clearInterval: clock.clearInterval,
    displaySync: syncKit.displaySync,
    vibrator: { HapticFeedback: { EFFECT_HARD: 7 }, startVibration: () => { run.haptics.push('preset'); return Promise.resolve(); } },
    curves: { springMotion: (response, damping) => ({ spring: [response, damping] }) },
    effortTimeHaptic: () => { run.haptics.push('time'); },
    setAccountBrowserLogin: () => {},
    COMPOSER_FOCUS_RESTORE_DELAY_MS: 160,
    Date: FakeDate
  };
  const shell = runInNewContext(ACTIVE_RUNTIME, sandbox);
  const model = options.model ?? MAX_MODEL_A;
  const stubs = {
    getUIContext() {
      return { animateTo: (settings, action) => { run.animations.push(settings); action(); } };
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
  Object.assign(shell, {
    active: true, appForegroundActive: true, featureSheetVisible: false, sheet: '', sheetDismissing: false,
    closingSheetCount: 0, imeUnderlayHeight: 0, keyboardOpen: false, settingsTab: '', newSessionPage: '',
    modelsPage: '', modelFromSettings: false, generalPage: '', generalItemKey: '', generalItemDraft: '',
    generalItemSwitch: false, generalRefreshing: false, diagnosticsPage: '', goalRequest: 0, goalSession: '',
    sessionGoalBusy: false, accountWebPresent: false, floatingPollTimer: -1, composerRevealTimer: -1,
    composerRevealStep: 0, notice: '', modelTarget: options.target ?? 'session', modelDefaultGen: 0,
    modelDefaultCloseTimer: -1, modelDefaultBusy: false, modelDefaultDone: false, launchUrl: '',
    snapshotFlushTimer: -1, historyFlushQueued: false, pendingSnapshot: undefined, snapshotDirty: false,
    modelPickProvider: '', modelPickModel: '', modelPickName: '', modelPickEfforts: [], modelPickEffort: '',
    modelPickEffortPos: 0, modelPickShowList: false, effortSliderWidth: options.width ?? 300,
    effortDragging: false, effortLabelScale: 1, effortPanStartPos: 0,
    effortStarSettings: {}, effortStarCtx: canvas.ctx, effortStarCanvasWidth: options.width ?? 300,
    effortStarCanvasHeight: options.height ?? SPEC_META.track, effortStarCanvasReady: false,
    effortStarPhase: 0, effortStarLastTick: 0, effortStarRunning: false, effortStarFallbackTimer: -1,
    effortStarSync: undefined, effortStarFrameListener: undefined, effortStarRadii: [], effortStarYRatio: [],
    effortStarOffsets: [], effortStarTwinkleCos: [], effortStarTwinkleSin: [], effortStarCenterY: [],
    effortStarLayoutHeight: -1, effortAutoSaveTimer: -1,
    currentModelProvider: model.provider, currentModelId: model.modelId, currentModelName: model.modelName,
    currentModelEffort: model.defaultEffort,
    snap: { models: options.models ?? [model], defaultSelection: undefined },
    ...stubs
  });
  const frameSync = syncKit.current();
  const fixture = {
    shell, run, clock, canvas, syncs: syncKit.syncs, sync: () => syncKit.current(),
    take: () => canvas.take(),
    emitFrame(ms) {
      for (const entry of syncKit.syncs) {
        if (!entry.running) continue;
        for (const listener of entry.listeners) {
          if (listener.type === 'frame') listener.fn({ timestamp: ms * 1000000 });
        }
      }
    },
    ready() {
      shell.effortStarCanvasReady = true;
      shell.syncEffortStarTimer();
    }
  };
  if (frameSync) fixture.initialSync = frameSync;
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

function expectedArcs(phase, width, height) {
  return SPEC_META.specs.map((spec) => {
    const radius = spec.size / 2;
    let progress = phase + spec.offset;
    if (progress >= 1) progress -= 1;
    let centerX = progress * width;
    const maxCenterX = width - radius;
    if (centerX > maxCenterX) centerX = maxCenterX;
    if (centerX < radius) centerX = radius;
    let span = height - 2 * radius - 6;
    if (span < 1) span = 1;
    return { x: centerX, y: radius + 3 + spec.yRatio * span, r: radius };
  });
}

function assertArcs(actual, expected, label, tolerance = 1e-3) {
  assert.equal(actual.length, expected.length, label + '：粒子数量一致');
  for (let i = 0; i < expected.length; i++) {
    assert.ok(Math.abs(actual[i].x - expected[i].x) <= tolerance, label + '：第 ' + i + ' 颗粒子 X 轨迹一致');
    assert.ok(Math.abs(actual[i].y - expected[i].y) <= tolerance, label + '：第 ' + i + ' 颗粒子 Y 轨迹一致');
  }
}

function sameArcs(left, right, label) {
  assert.equal(left.length, right.length, label + '：粒子数量相同');
  for (let i = 0; i < left.length; i++) {
    assert.ok(Math.abs(left[i].x - right[i].x) <= 1e-6 && Math.abs(left[i].y - right[i].y) <= 1e-6,
      label + '：第 ' + i + ' 颗粒子轨迹相同');
  }
}

function simulate(fixture, stamps, startPhase = 0) {
  const frames = [];
  let phase = startPhase;
  let lastTick = 0;
  for (const stamp of stamps) {
    fixture.emitFrame(stamp);
    const elapsed = lastTick > 0 ? Math.max(1, Math.min(50, stamp - lastTick)) : 16.67;
    lastTick = stamp;
    phase = (phase + elapsed / SPEC_META.cycle) % 1;
    frames.push({ arcs: fixture.take(), phase });
  }
  return frames;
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
    runtime = stripTypeScriptTypes([SPECS_CODE, 'class Shell {', ...SHELL_METHODS.map((name) => method(shellText, name)), '}', 'new Shell()'].join('\n'));
  } catch (error) {
    return { passed: 0, problems: ['思考强度方法无法加载：' + (error instanceof Error ? error.message : String(error))] };
  }
  ACTIVE_RUNTIME = runtime;

  // 1. 可见 / 退出 / 切换 / 最高档才跑
  check('最高档可见时启动单路 VSync 并即时绘帧', () => {
    const fixture = createFixture({ model: MAX_MODEL_A });
    fixture.shell.openModelSheet('session');
    assert.equal(fixture.shell.effortStarShouldRun(), false, '画布未就绪前不启动');
    fixture.ready();
    const sync = fixture.sync();
    assert.equal(sync.starts, 1, '启动唯一 VSync');
    assert.equal(sync.running, true, 'VSync 运行中');
    assert.equal(fixture.take().length, SPEC_META.count, '启动即绘制全部粒子');
    fixture.shell.syncEffortStarTimer();
    fixture.shell.syncEffortStarTimer();
    assert.equal(sync.starts, 1, '重复同步不会叠启动');
    assert.equal(fixture.syncs.length, 1, '复用同一 VSync 实例');
    fixture.emitFrame(100);
    assert.equal(fixture.take().length, SPEC_META.count, '每帧粒子数量一致');
    fixture.shell.stopEffortStarTimer();
    assert.equal(sync.running, false, '停止即关闭 VSync');
    assert.equal(fixture.shell.effortStarRunning, false, '停止后不保留运行标记');
    fixture.emitFrame(116);
    assert.equal(fixture.take().length, 0, '停止后不再绘帧');
  });

  check('非最高档不运行且清空粒子', () => {
    const fixture = createFixture({ model: MAX_MODEL_A });
    fixture.shell.openModelSheet('session');
    fixture.shell.modelPickEffort = 'high';
    fixture.shell.modelPickShowList = false;
    fixture.ready();
    assert.equal(fixture.shell.effortStarShouldRun(), false, '非最高档不满足运行条件');
    assert.equal(fixture.syncs.length, 0, '非最高档不创建 VSync');
    assert.equal(fixture.take().length, 0, '非最高档不绘制粒子');
    fixture.shell.modelPickEffort = 'max';
    fixture.shell.effortStarCanvasReady = true;
    fixture.shell.drawEffortStars();
    assert.equal(fixture.take().length, SPEC_META.count, '切回最高档可绘制');
    fixture.shell.modelPickEffort = 'low';
    fixture.shell.drawEffortStars();
    assert.equal(fixture.take().length, 0, '切离最高档清空画布');
  });

  check('单档模型不误触发星尘', () => {
    const single = { ...MAX_MODEL_A, modelId: 'single', modelName: 'Single', efforts: ['max'], defaultEffort: 'max' };
    const { fixture } = openFixture({ model: single });
    assert.equal(fixture.shell.isModelPickMaxEffort(), false, '只有一档时没有最高档滑块');
    assert.equal(fixture.shell.effortStarRunning, false, '不启动星尘');
    assert.equal(fixture.syncs.length, 0, '不创建 VSync');
  });

  check('退出浮层 / 返回键关闭立即停帧', () => {
    const a = openFixture({ model: MAX_MODEL_A });
    a.fixture.shell.closeSheet();
    assert.equal(a.fixture.shell.featureSheetVisible, false, '浮层关闭');
    assert.equal(a.fixture.shell.sheet, '', '浮层状态清空');
    assert.equal(a.fixture.shell.effortStarRunning, false, '关闭即停止运行标记');
    assert.equal(a.fixture.sync().running, false, '关闭即停止 VSync');
    assert.equal(a.fixture.shell.modelPickModel, '', '关闭清理模型选择草稿');
    a.fixture.emitFrame(100);
    assert.equal(a.fixture.take().length, 0, '关闭后不再绘帧');

    const b = openFixture({ model: MAX_MODEL_A });
    b.fixture.shell.onFeatureSheetWillDisappear();
    assert.equal(b.fixture.shell.featureSheetVisible, false, '手势退场即不可见');
    assert.equal(b.fixture.shell.sheetDismissing, true, '标记退场中');
    assert.equal(b.fixture.shell.effortStarRunning, false, '退场立即停帧');
    assert.equal(b.fixture.sync().running, false, '退场立即停止 VSync');
  });

  check('切换浮层 / 到模型列表 / 回到非最高档立即停帧并可恢复', () => {
    const a = openFixture({ model: MAX_MODEL_A });
    a.fixture.shell.showSheet('permission');
    assert.equal(a.fixture.shell.sheet, 'permission', '切到权限浮层');
    assert.equal(a.fixture.shell.effortStarRunning, false, '切走立即停帧');
    assert.equal(a.fixture.sync().running, false, '切走立即停止 VSync');

    const b = openFixture({ model: MAX_MODEL_A });
    b.fixture.shell.openModelPickList();
    assert.equal(b.fixture.shell.modelPickShowList, true, '进入模型列表');
    assert.equal(b.fixture.sync().running, false, '列表页不跑星尘');
    b.fixture.shell.closeModelPickList();
    assert.equal(b.fixture.shell.modelPickShowList, false, '返回强度页');
    assert.equal(b.fixture.sync().running, true, '返回最高档恢复星尘');
    assert.equal(b.fixture.take().length, SPEC_META.count, '恢复立即绘帧');

    const c = openFixture({ model: MAX_MODEL_A });
    c.fixture.shell.updateEffortSelection(3, true);
    assert.equal(c.fixture.shell.modelPickEffort, 'high', '拖到 high');
    assert.equal(c.fixture.sync().running, false, '离开最高档停帧');
    assert.equal(c.fixture.shell.effortStarRunning, false, '停止标记同步');
    c.fixture.shell.updateEffortSelection(4, true);
    assert.equal(c.fixture.shell.modelPickEffort, 'max', '回到最高档');
    assert.equal(c.fixture.sync().running, true, '最高档重新运行');
  });

  check('切后台 / 失活停止，回前台 / 激活恢复', () => {
    const a = openFixture({ model: MAX_MODEL_A });
    a.fixture.shell.appForegroundActive = false;
    a.fixture.shell.onForegroundActiveChanged();
    assert.equal(a.fixture.shell.effortStarRunning, false, '后台停帧');
    assert.equal(a.fixture.sync().running, false, '后台停止 VSync');
    a.fixture.shell.appForegroundActive = true;
    a.fixture.shell.onForegroundActiveChanged();
    assert.equal(a.fixture.sync().running, true, '回前台恢复 VSync');

    const b = openFixture({ model: MAX_MODEL_A });
    b.fixture.shell.active = false;
    b.fixture.shell.onActiveChanged();
    assert.equal(b.fixture.shell.effortStarRunning, false, '失活停帧');
    assert.equal(b.fixture.sync().running, false, '失活停止 VSync');
    b.fixture.shell.active = true;
    b.fixture.shell.onActiveChanged();
    assert.equal(b.fixture.sync().running, true, '重新激活恢复 VSync');
  });

  check('浮层隐藏 / 丢焦点等逐项条件都阻止运行', () => {
    const cases = [
      ['active', (s) => { s.active = false; }],
      ['appForegroundActive', (s) => { s.appForegroundActive = false; }],
      ['featureSheetVisible', (s) => { s.featureSheetVisible = false; }],
      ['sheet', (s) => { s.sheet = 'permission'; }],
      ['modelPickShowList', (s) => { s.modelPickShowList = true; }],
      ['canvasReady', (s) => { s.effortStarCanvasReady = false; }],
      ['非最高档', (s) => { s.modelPickEffort = 'medium'; }]
    ];
    for (const [name, mutate] of cases) {
      const { fixture } = openFixture({ model: MAX_MODEL_A });
      mutate(fixture.shell);
      assert.equal(fixture.shell.effortStarShouldRun(), false, name + ' 不满足运行条件');
      fixture.shell.syncEffortStarTimer();
      assert.equal(fixture.shell.effortStarRunning, false, name + ' 同步后停止');
      assert.equal(fixture.sync().running, false, name + ' VSync 关闭');
      fixture.emitFrame(200);
      assert.equal(fixture.take().length, 0, name + ' 不绘帧');
    }
  });

  check('组件销毁解绑 VSync，可重建恢复', () => {
    const { fixture } = openFixture({ model: MAX_MODEL_A });
    const sync = fixture.sync();
    fixture.shell.releaseEffortStarSync();
    assert.equal(sync.running, false, '先停止运行');
    assert.equal(sync.offs, 1, '解绑 frame 监听');
    assert.equal(fixture.shell.effortStarSync, undefined, '释放 DisplaySync 引用');
    assert.equal(fixture.shell.effortStarFrameListener, undefined, '清空监听器引用');
    assert.equal(fixture.shell.effortStarCanvasReady, false, '画布就绪标记复位');
    fixture.ready();
    assert.equal(fixture.syncs.length, 2, '重新按需创建 VSync');
    assert.equal(fixture.sync().running, true, '重建后恢复运行');
  });

  check('VSync 不可用时退回定时器并在退出后停止', () => {
    const fixture = createFixture({ model: MAX_MODEL_A });
    fixture.run.failStart = true;
    fixture.shell.openModelSheet('session');
    fixture.ready();
    assert.equal(fixture.shell.effortStarRunning, false, 'VSync 启动失败不置运行');
    assert.ok(fixture.shell.effortStarFallbackTimer >= 0, '启用兜底定时器');
    fixture.take();
    fixture.clock.advance(48);
    assert.equal(fixture.take().length, SPEC_META.count, '兜底路径照常绘帧');
    fixture.shell.active = false;
    fixture.shell.onActiveChanged();
    assert.equal(fixture.shell.effortStarFallbackTimer, -1, '失活清除兜底定时器');
    fixture.clock.advance(64);
    assert.equal(fixture.take().length, 0, '清除后不再绘帧');
  });

  // 2. 相同粒子数量与时间轨迹
  check('粒子数量与轨迹由共享规格确定，长时间停顿不跳变', () => {
    const { fixture, initial } = openFixture({ model: MAX_MODEL_A });
    assertArcs(initial, expectedArcs(0, 300, SPEC_META.track), '首帧按共享规格绘制');
    const stamps = [100, 117, 140, 280];
    const frames = simulate(fixture, stamps);
    assert.equal(frames.length, 4);
    for (const frame of frames) {
      assert.equal(frame.arcs.length, SPEC_META.count, '每帧粒子数量相同');
      assertArcs(frame.arcs, expectedArcs(frame.phase, 300, SPEC_META.track), '按经过时间推进轨迹');
    }
    // 帧间隔异常拉长时按上限步进，避免星尘瞬移；画布宽度变化后仍保持相同粒子数量。
    let phase = frames[frames.length - 1].phase;
    fixture.emitFrame(5280);
    phase = (phase + 50 / SPEC_META.cycle) % 1;
    assertArcs(fixture.take(), expectedArcs(phase, 300, SPEC_META.track), '长停顿封顶步进');
    fixture.shell.effortStarCanvasWidth = 420;
    fixture.shell.effortStarCanvasHeight = SPEC_META.track;
    fixture.emitFrame(5297);
    phase = (phase + Math.max(1, Math.min(50, 5297 - 5280)) / SPEC_META.cycle) % 1;
    const resized = fixture.take();
    assert.equal(resized.length, SPEC_META.count, '改宽后粒子数量不变');
    assertArcs(resized, expectedArcs(phase, 420, SPEC_META.track), '改宽后轨迹按新宽度重排');
  });

  check('不同模型与会话/默认入口共用同一粒子数量与轨迹', () => {
    const models = [MAX_MODEL_A, MAX_MODEL_B];
    const a = openFixture({ model: MAX_MODEL_A, models, target: 'session' });
    const b = openFixture({ model: MAX_MODEL_B, models, target: 'default' });
    sameArcs(a.initial, b.initial, '首帧');
    assert.equal(a.initial.length, SPEC_META.count, '会话入口粒子数量');
    assert.equal(b.initial.length, SPEC_META.count, '默认入口粒子数量');
    const stamps = [100, 116, 133, 150, 200];
    const left = simulate(a.fixture, stamps);
    const right = simulate(b.fixture, stamps);
    for (let i = 0; i < left.length; i++) sameArcs(left[i].arcs, right[i].arcs, '第 ' + i + ' 帧');
  });

  check('运动轨迹按经过时间而非帧数推进', () => {
    const a = openFixture({ model: MAX_MODEL_A });
    const b = openFixture({ model: MAX_MODEL_A });
    const coarse = simulate(a.fixture, [100, 116, 132, 148]);
    const fine = simulate(b.fixture, [100, 108, 116, 124, 132, 140, 148]);
    assert.equal(coarse[coarse.length - 1].arcs.length, SPEC_META.count, '粗帧粒子数量');
    assert.equal(fine[fine.length - 1].arcs.length, SPEC_META.count, '细帧粒子数量');
    sameArcs(coarse[coarse.length - 1].arcs, fine[fine.length - 1].arcs, '相同累计时间轨迹一致');
  });

  check('最高档切换模型保持相同粒子数量并延续轨迹', () => {
    const models = [MAX_MODEL_A, MAX_MODEL_B];
    const reference = openFixture({ model: MAX_MODEL_A, models });
    const switched = openFixture({ model: MAX_MODEL_A, models });
    const prefix = [100, 116, 133];
    const refFrames = simulate(reference.fixture, prefix);
    const swFrames = simulate(switched.fixture, prefix);
    for (let i = 0; i < prefix.length; i++) sameArcs(swFrames[i].arcs, refFrames[i].arcs, '切换前');
    const phaseBefore = refFrames[refFrames.length - 1].phase;
    switched.fixture.run.persists = [];
    switched.fixture.shell.pickModel(MAX_MODEL_B);
    assert.equal(switched.fixture.shell.modelPickModel, MAX_MODEL_B.modelId, '切到另一最高档模型');
    assert.equal(switched.fixture.shell.modelPickEffort, 'max', '保持最高档');
    assert.equal(switched.fixture.sync().running, true, '切换后继续运行');
    assertArcs(switched.fixture.take(), expectedArcs(phaseBefore, 300, SPEC_META.track), '切换瞬间不回到起点');
    assert.equal(switched.fixture.run.persists.length, 1, '选模型立即保存一次');
    assert.equal(switched.fixture.run.persists[0].modelId, MAX_MODEL_B.modelId, '保存新模型');
    assert.equal(switched.fixture.run.persists[0].mode, 'session', '会话入口按会话保存');
    const nextRef = simulate(reference.fixture, [149.67]);
    const nextSw = simulate(switched.fixture, [149.67], phaseBefore);
    sameArcs(nextRef[0].arcs, nextSw[0].arcs, '切换后轨迹连续');
    sameArcs(nextSw[0].arcs, expectedArcs(nextSw[0].phase, 300, SPEC_META.track), '切换后轨迹符合时间推进');
  });

  check('列表页收起再回来不丢相位，停顿时长不参与推进', () => {
    const { fixture } = openFixture({ model: MAX_MODEL_A });
    const frames = simulate(fixture, [100, 116]);
    const phase = frames[frames.length - 1].phase;
    fixture.shell.openModelPickList();
    fixture.clock.advance(60000);
    fixture.shell.closeModelPickList();
    assert.equal(fixture.sync().running, true, '回到强度页恢复运行');
    assertArcs(fixture.take(), expectedArcs(phase, 300, SPEC_META.track), '恢复首帧不因停顿跳变');
    const resumed = simulate(fixture, [9000], phase);
    assertArcs(resumed[0].arcs, expectedArcs(resumed[0].phase, 300, SPEC_META.track), '恢复后按默认帧间隔继续');
    assertArcs(resumed[0].arcs, expectedArcs((phase + 16.67 / SPEC_META.cycle) % 1, 300, SPEC_META.track), '停顿 60 秒不推进相位');
  });

  // 3. 模型选择手势与沉浸光感
  check('拖动与点选滑杆更新档位、触感、预览与吸附', () => {
    const { fixture } = openFixture({ model: MAX_MODEL_A });
    fixture.run.previews = [];
    fixture.run.haptics = [];
    fixture.shell.enterModelPick(MAX_MODEL_A, 'medium');
    assert.equal(fixture.shell.modelPickEffort, 'medium', '进入指定档位');
    assert.equal(fixture.shell.modelPickEffortPos, 2, '位置对齐档位');
    fixture.shell.effortDragging = true;
    fixture.shell.effortPanStartPos = 2;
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
    assert.equal(fixture.sync().running, true, '拖到最高档启动星尘');
    fixture.shell.effortDragging = false;
    fixture.shell.snapEffortSlider();
    assert.equal(fixture.shell.modelPickEffortPos, 4, '松手吸附到整数档');
    assert.ok(fixture.run.animations.some((item) => item.curve?.spring?.[0] === 0.34), '松手使用弹簧吸附');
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

  check('模型列表点选回到强度页并恢复星尘，默认入口按默认模式保存', () => {
    const { fixture } = openFixture({ model: MAX_MODEL_A, models: [MAX_MODEL_A, MAX_MODEL_B] });
    fixture.shell.openModelPickList();
    assert.equal(fixture.sync().running, false, '列表页停帧');
    fixture.run.persists = [];
    fixture.shell.pickModel(MAX_MODEL_B);
    assert.equal(fixture.shell.modelPickShowList, false, '选模型后回到强度页');
    assert.equal(fixture.shell.modelPickModel, MAX_MODEL_B.modelId, '选中新模型');
    assert.equal(fixture.sync().running, true, '回到最高档继续星尘');
    assert.equal(fixture.run.persists.length, 1, '选模型立即保存');
    assert.equal(fixture.run.persists[0].mode, 'session', '会话入口保存会话模型');
    fixture.shell.showSheet('model');
    fixture.shell.modelTarget = 'default';
    fixture.run.persists = [];
    fixture.shell.pickModel(MAX_MODEL_B);
    assert.equal(fixture.run.persists[0].mode, 'default', '默认入口保存默认模型');
  });

  // 4. 手势可达与沉浸材质（基于构建块的关键行为/结构约束）
  check('滑杆装饰层全部让出触摸，拖动手势与点击绑定完整', () => {
    const track = memberBlock(shellText, '  EffortSliderTrack() {');
    const modes = [...track.matchAll(/\.hitTestBehavior\(([^)]*)\)/g)].map((item) => item[1].replace(/\s+/g, ''));
    assert.ok(modes.filter(mode => mode === 'HitTestMode.None').length >= 5, '画布、填充和滑块装饰不能拦截交互');
    assert.ok(track.includes('.hitTestBehavior(this.isModelPickMaxEffort() ? HitTestMode.Default : HitTestMode.None)'), '隐藏轨道退出命中测试');
    assert.match(track, /PanGesture\(\{ fingers: 1, direction: PanDirection\.Horizontal, distance: 1 \}\)/);
    for (const token of ['this.effortDragging = true', 'this.effortPanStartPos = this.modelPickEffortPos',
      'this.onEffortSliderPanUpdate(event.offsetX)', 'this.onEffortTrackClick(event)']) {
      assert.ok(track.includes(token), '轨道手势/点击接线：' + token);
    }
    assert.equal((track.match(/this\.snapEffortSlider\(\)/g) || []).length, 2, '手势结束与取消都弹簧吸附');
    assert.match(track, /\.onReady\(\(\)\s*=>\s*\{\s*this\.effortStarCanvasReady = true;\s*this\.syncEffortStarTimer\(\);\s*\}\)/);
  });

  check('强度滑杆与会话列表保留单层沉浸光感材质与兼容兜底', () => {
    const track = memberBlock(shellText, '  EffortSliderTrack() {');
    const host = memberBlock(shellText, '  EffortSliderHost() {');
    const card = memberBlock(shellText, '  EffortSliderCard() {');
    const surface = memberBlock(shellText, '  EffortTrackSurface() {');
    assert.ok(surface.includes('this.EffortSliderTrack()') && surface.includes('left: 22, right: 22'), '滑块端点需要为拖动放大留出空间');
    assert.ok(host.includes('HdsTabs()') && host.includes('.tabBar(this.EffortTrackSurface())'), '滑杆由透明 HdsTabs 底栏承载光感');
    for (const token of ['.scrollable(false)', '.barPosition(BarPosition.End)', '.barBackgroundColor(Color.Transparent)',
      '.barBackgroundBlurStyle(BlurStyle.NONE)', '.focusOnTouch(false)']) {
      assert.ok(host.includes(token), '滑杆底栏材质条件：' + token);
    }
    assert.equal((track.match(/\.systemMaterial\(tintedMaterial\(/g) || []).length, 3, '轨道/最高档星轨/滑块各一层材质');
    assert.ok(track.includes('.backgroundColor(this.materialSupported ? Color.Transparent :'), '材质不可用时保留轨道兜底色');
    assert.ok(track.includes('.opacity(this.materialSupported && this.isModelPickMaxEffort() ? 0 : 1)'), '最高档隐藏普通轨道材质，避免双层叠加');
    assert.equal((track.match(/\.opacity\(this\.isModelPickMaxEffort\(\) \? 1 : 0\)/g) || []).length, 3, '最高档保留星轨渐变与星尘');
    assert.ok(track.includes(".systemMaterial(tintedMaterial('thick'"), '滑块使用独立小材质');
    for (const block of [track, host, card]) assert.ok(!block.includes('.backdropBlur('), '不使用手写 backdropBlur 叠加');
    assert.ok(card.includes('.onAppear(() => {') && card.includes('this.syncEffortStarTimer()'), '卡片显示时同步星尘');
    assert.ok(card.includes('.onDisAppear(() => {') && card.includes('this.stopEffortStarTimer()'), '卡片消失时停止星尘');
  });

  check('模型列表行使用单层系统光感并保留点选手势与隐藏页阻断', () => {
    const sheet = memberBlock(shellText, '  ModelSheetContent() {');
    const row = memberBlock(shellText, '  ModelOptionRow(model: ModelOption, last: boolean) {');
    const rowTab = memberBlock(shellText, '  ModelOptionRowTabBar(model: ModelOption) {');
    const settingsRowTab = memberBlock(shellText, '  SettingsModelRowTabBar(model: ModelOption) {');
    for (const block of [rowTab, settingsRowTab]) {
      assert.ok(block.includes('.systemMaterial(tintedMaterial('), '列表行接入系统沉浸材质');
      assert.ok(block.includes('.clickEffect('), '列表行保留系统点按反馈');
    }
    assert.ok(rowTab.includes('.onClick(() => { this.pickModel(model); })'), '模型行点击选择模型');
    assert.ok(settingsRowTab.includes(".onClick(() => { this.openModelSheet('default'); })"), '设置模型行点击进入默认选择');
    assert.ok(row.includes('HdsTabs()') && row.includes('.tabBar(this.ModelOptionRowTabBar(model))')
      && row.includes('.barBackgroundBlurStyle(BlurStyle.NONE)') && row.includes('.barBackgroundColor(Color.Transparent)'),
      '模型行由透明 HdsTabs 承载单层光感');
    assert.ok(sheet.includes('.hitTestBehavior(this.modelPickShowList ? HitTestMode.BLOCK_DESCENDANTS : HitTestMode.Default)')
      && sheet.includes('.hitTestBehavior(this.modelPickShowList ? HitTestMode.Default : HitTestMode.BLOCK_DESCENDANTS)'),
      '列表/强度页切换时隐藏页脱离命中，避免误触错选');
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

const baseResult = verify(shellSource, modelsSource);

if (process.argv.includes('--self-test')) {
  assert.equal(baseResult.problems.length, 0, '基线未通过自测前置：\n' + baseResult.problems.join('\n'));
  const mutants = [
    ['退出后台仍运行', replaceOnce('this.active && this.appForegroundActive && this.featureSheetVisible',
      'this.active && this.featureSheetVisible')],
    ['非最高档也运行', replaceOnce('&& this.effortStarCanvasReady && this.isModelPickMaxEffort();',
      '&& this.effortStarCanvasReady;')],
    ['停止不清运行标记', replaceOnce('this.effortStarRunning = false;\n    if (this.effortStarFallbackTimer >= 0)',
      'if (this.effortStarFallbackTimer >= 0)')],
    ['停止不关 VSync', replaceOnce('      try {\n        this.effortStarSync.stop();',
      '      try {\n        void 0;')],
    ['浮层切走不停帧', replaceOnce("      if (name !== 'model') {\n        this.stopEffortStarTimer();\n      }\n", '')],
    ['关闭不清模型草稿', replaceOnce('    this.stopEffortStarTimer();\n    this.clearEffortTitleTimers();\n    this.effortHintOpacity = 0;',
      '    this.clearEffortTitleTimers();\n    this.effortHintOpacity = 0;')],
    ['换模型重置相位', replaceOnce('    this.effortLabelScale = 1;\n    this.resetEffortTitleState();\n    this.scheduleEffortHintMorph();',
      '    this.effortLabelScale = 1;\n    this.effortStarPhase = 0;\n    this.resetEffortTitleState();\n    this.scheduleEffortHintMorph();')],
    ['粒子数量少一颗', replaceOnce('    const count: number = radii.length;\n    const centerY: number[] = this.effortStarCenterY;',
      '    const count: number = Math.max(0, radii.length - 1);\n    const centerY: number[] = this.effortStarCenterY;')],
    ['轨迹速度翻倍', replaceOnce('    this.effortStarPhase = (this.effortStarPhase + elapsed / EFFORT_STAR_CYCLE_MS) % 1;\n    this.drawEffortStars();\n  }\n\n  /** 一次性构建星尘几何缓存',
      '    this.effortStarPhase = (this.effortStarPhase + elapsed / (EFFORT_STAR_CYCLE_MS * 2)) % 1;\n    this.drawEffortStars();\n  }\n\n  /** 一次性构建星尘几何缓存')],
    ['长停顿不封顶跳变', replaceOnce('Math.max(1, Math.min(50, nowMs - this.effortStarLastTick))',
      'Math.max(1, nowMs - this.effortStarLastTick)')],
    ['重复叠启动画帧', replaceOnce('    if (this.effortStarRunning || this.effortStarFallbackTimer >= 0) {\n      return;\n    }\n', '')],
    ['端点裁切', replaceOnce('.padding({ left: 22, right: 22 })', '.padding(0)')],
    ['隐藏轨道仍拦截', replaceOnce('.hitTestBehavior(this.isModelPickMaxEffort() ? HitTestMode.Default : HitTestMode.None)', '.hitTestBehavior(HitTestMode.Default)')],
    ['点选轨道失效', replaceOnce('const ratio: number = Math.max(0, Math.min(1, event.x / width));', 'const ratio: number = 0;')],
    ['拖动位移失效', replaceOnce('const nextPos: number = this.effortPanStartPos + offsetX / width * max;', 'const nextPos: number = this.effortPanStartPos;')],
    ['最高档双层材质', replaceOnce('.opacity(this.materialSupported && this.isModelPickMaxEffort() ? 0 : 1)', '.opacity(1)')],
    ['光感底栏叠模糊', replaceBlock('  EffortSliderHost() {', { old: '.barBackgroundBlurStyle(BlurStyle.NONE)', new: '.barBackgroundBlurStyle(BlurStyle.Thin)' })],
    ['隐藏页仍抢命中', replaceOnce('.hitTestBehavior(this.modelPickShowList ? HitTestMode.BLOCK_DESCENDANTS : HitTestMode.Default)',
      '.hitTestBehavior(HitTestMode.Default)')],
    ['画布就绪不同步', replaceOnce('          this.effortStarCanvasReady = true;\n          this.syncEffortStarTimer();',
      '          this.effortStarCanvasReady = true;')]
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