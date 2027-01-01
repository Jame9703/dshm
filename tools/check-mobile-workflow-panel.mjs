#!/usr/bin/env node
/** 离线状态回放：MobileWorkflowPanel 对齐 .52 advanceDisclosureState 的展开/收起语义；不访问网络、设备或构建产物。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const panelFile = new URL('../phone/src/main/ets/mobile/MobileWorkflowPanel.ets', import.meta.url);
const panel = readFileSync(panelFile, 'utf8');
const plain = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));

function compilePanel(source) {
  const cut = source.indexOf('@Component');
  assert.ok(cut > 0, '缺少 @Component 组件入口');
  const pure = source.slice(0, cut).replace(/^import[^\n]*\n/gm, '');
  const js = stripTypeScriptTypes(pure.replace('export class WorkflowPanelTransition', 'class WorkflowPanelTransition'));
  return runInNewContext(js + '\n({ WorkflowDisclosure, WorkflowPhaseView, initialDisclosure, ' +
    'advanceDisclosure, advanceWorkflowPanel, buildPhases, buildRunMode, toggleDisclosure, ' +
    'togglePhaseOpen, hasUserOpenPhase, collapsePendingDisclosure })', {});
}

function makeInfo(id, status, members) {
  return { id, name: id, status, members };
}

function member(seq, status, phase) {
  const out = { seq, label: 'm' + seq, childId: 'c' + seq, status };
  if (phase !== undefined) out.phase = phase;
  return out;
}

function start(api, info) {
  return api.advanceWorkflowPanel('', new api.WorkflowDisclosure(), [], info);
}

function step(api, previous, info, runOpen) {
  const run = new api.WorkflowDisclosure();
  run.mode = previous.run.mode;
  run.activityCount = previous.run.activityCount;
  run.open = previous.run.open;
  run.pendingCleanCollapse = previous.run.pendingCleanCollapse;
  run.userOpen = previous.run.userOpen;
  if (runOpen !== undefined && runOpen !== previous.run.open) {
    const toggled = api.toggleDisclosure(run);
    run.open = toggled.open;
    run.pendingCleanCollapse = toggled.pendingCleanCollapse;
    run.userOpen = toggled.userOpen;
  }
  return api.advanceWorkflowPanel(previous.id, run, previous.phases, info);
}

function withPhases(api, previous, phases) {
  const run = new api.WorkflowDisclosure();
  run.mode = previous.run.mode;
  run.activityCount = previous.run.activityCount;
  run.open = previous.run.open;
  run.pendingCleanCollapse = previous.run.pendingCleanCollapse;
  run.userOpen = previous.run.userOpen;
  if (!api.hasUserOpenPhase(phases)) {
    const settled = api.collapsePendingDisclosure(run);
    run.open = settled.open;
    run.pendingCleanCollapse = settled.pendingCleanCollapse;
    run.userOpen = settled.userOpen;
  }
  return { id: previous.id, run, phases };
}

function togglePhaseState(api, previous, key) {
  const phases = previous.phases.map(phase => phase.key === key ? api.togglePhaseOpen(phase) : phase);
  return withPhases(api, previous, phases);
}

function phaseByKey(result, key) {
  const found = result.phases.find(phase => phase.key === key);
  assert.ok(found, '缺少阶段 ' + key);
  return found;
}

// A new lazy-list key constructs a fresh panel even for the same workflow.
function verifyRemount(source) {
  const body = source.slice(0, source.indexOf('  private fallback('))
    .replace(/^import[^\n]*\n/gm, '').replace('export class', 'class')
    .replace('@Component', '').replace('export struct', 'class')
    .replace(/@(Prop|State|Watch\('[^']+'\))\s*/g, '');
  const Panel = runInNewContext(stripTypeScriptTypes(body + '}\nMobileWorkflowPanel'));
  let snapshot;
  const mount = (id, status) => {
    const panel = Object.assign(new Panel(), {
      info: makeInfo(id, status, [member(1, status, 'stage')]),
      previous: () => snapshot, remember: next => { snapshot = next; }
    });
    panel.aboutToAppear();
    return panel;
  };
  const running = mount('first', 'running');
  running.toggleRun();
  running.toggleRun();
  const key = running.phases[0].key;
  running.togglePhase(key);
  running.togglePhase(key);
  running.aboutToDisappear();
  const done = mount('first', 'completed');
  assert.equal(done.runOpen, true);
  assert.equal(done.phases[0].open, true);
  done.toggleRun();
  done.aboutToDisappear();
  assert.equal(mount('first','completed').runOpen, false);
  const other = mount('second', 'completed');
  assert.equal(other.runOpen, false);
  assert.equal(other.phases[0].open, false);
}

function verify(source = panel) {
  assert.match(source, /export struct MobileWorkflowPanel\b/);
  assert.match(source, /@Prop @Watch\('onInfoChanged'\) info: WorkflowInfo;/);
  assert.match(source, /@Prop childIds: string\[\] = \[\];/);
  assert.match(source, /@State private runOpen: boolean = false;/);
  assert.match(source, /@State private phases:/);
  assert.match(source, /this\.onOpen\(member\.childId\)/);
  assert.match(source, /this\.childIds\.indexOf\(childId\) >= 0/);
  assert.doesNotMatch(source, /\brunManual\b|\.manual\b/, '展开状态不得由 manual 标记锁死');
  assert.match(source, /function advanceDisclosure\(/, '缺少 advanceDisclosure 对齐实现');
  assert.match(source, /private canOpenMember\(childId: string\): boolean \{\n    return childId\.length > 0 && this\.childIds\.indexOf\(childId\) >= 0;\n  \}/,
    '保持现有子会话跳转限制');
  assert.doesNotMatch(source, /\b(?:setTimeout|setInterval|requestAnimationFrame|setImmediate)\s*\(/,
    '不得使用轮询定时器');
  assert.match(source, /current\.userOpen = this\.runUserOpen;/, '同步必须保留手动展开状态');
  assert.match(source, /this\.runPendingCleanCollapse = next\.run\.pendingCleanCollapse;/, '同步必须保留待折叠状态');
  assert.match(source, /this\.runUserOpen = next\.run\.userOpen;/, '同步必须回写手动展开状态');
  assert.match(source, /this\.runOpen = settled\.open;/, '阶段收起后必须结算待折叠运行');

  verifyRemount(source);
  const api = compilePanel(source);

  // advanceDisclosure 本身：初始状态、clean 延迟收起、同事实保持、异常自动展开。
  {
    const clean = api.initialDisclosure('clean', 0);
    assert.equal(clean.open, false);
    assert.equal(api.initialDisclosure('abnormal', 2).open, true);
    const running = api.initialDisclosure('running', 2);
    assert.equal(running.open, true);
    const deferred = api.advanceDisclosure(running, 'clean', 2, true);
    assert.equal(deferred.mode, 'clean');
    assert.equal(deferred.open, true);
    assert.equal(deferred.pendingCleanCollapse, true);
    const pending = api.advanceDisclosure(deferred, 'clean', 2, true);
    assert.equal(pending.open, true);
    assert.equal(pending.pendingCleanCollapse, true);
    const settled = api.advanceDisclosure(deferred, 'clean', 2, false);
    assert.equal(settled.open, false);
    assert.equal(settled.pendingCleanCollapse, false);
    const immediate = api.advanceDisclosure(running, 'clean', 2, false);
    assert.equal(immediate.open, false);
    assert.equal(immediate.pendingCleanCollapse, false);
    const closedRunning = new api.WorkflowDisclosure();
    closedRunning.mode = 'running';
    closedRunning.activityCount = 2;
    closedRunning.open = false;
    assert.equal(api.advanceDisclosure(closedRunning, 'running', 3, false).open, false);
    assert.equal(api.advanceDisclosure(closedRunning, 'abnormal', 2, false).open, true);
    const closedAbnormal = new api.WorkflowDisclosure();
    closedAbnormal.mode = 'abnormal';
    closedAbnormal.activityCount = 2;
    closedAbnormal.open = false;
    assert.equal(api.advanceDisclosure(closedAbnormal, 'running', 2, false).open, false);
  }

  // 手动展开标记：切换辅助只在用户展开时置位，手动收起清除待折叠；延迟折叠可结算。
  {
    const auto = api.initialDisclosure('running', 1);
    assert.equal(auto.userOpen, false);
    const closedByUser = api.toggleDisclosure(auto);
    assert.equal(closedByUser.open, false);
    assert.equal(closedByUser.userOpen, false);
    assert.equal(closedByUser.pendingCleanCollapse, false);
    const reopenedByUser = api.toggleDisclosure(closedByUser);
    assert.equal(reopenedByUser.open, true);
    assert.equal(reopenedByUser.userOpen, true);
    assert.equal(reopenedByUser.pendingCleanCollapse, false);
    const pending = api.advanceDisclosure(auto, 'clean', 1, true);
    assert.equal(pending.pendingCleanCollapse, true);
    assert.equal(pending.userOpen, false);
    const collapsed = api.collapsePendingDisclosure(pending);
    assert.equal(collapsed.open, false);
    assert.equal(collapsed.pendingCleanCollapse, false);
    assert.equal(api.collapsePendingDisclosure(auto), auto);
    assert.equal(api.hasUserOpenPhase([]), false);
    const phase = new api.WorkflowPhaseView();
    phase.key = 'value:1:p';
    phase.mode = 'clean';
    phase.open = false;
    const openedPhase = api.togglePhaseOpen(phase);
    assert.equal(openedPhase.open, true);
    assert.equal(openedPhase.userOpen, true);
    const closedPhase = api.togglePhaseOpen(openedPhase);
    assert.equal(closedPhase.open, false);
    assert.equal(closedPhase.userOpen, false);
    assert.equal(closedPhase.pendingCleanCollapse, false);
    assert.equal(api.hasUserOpenPhase([closedPhase]), false);
    assert.equal(api.hasUserOpenPhase([openedPhase]), true);
    const manual = api.initialDisclosure('running', 2);
    manual.userOpen = true;
    const manualDone = api.advanceDisclosure(manual, 'clean', 2, false);
    assert.equal(manualDone.open, true);
    assert.equal(manualDone.userOpen, true);
    assert.equal(manualDone.pendingCleanCollapse, false);
    const manualNextCycle = api.advanceDisclosure(manualDone, 'running', 2, false);
    assert.equal(manualNextCycle.open, true);
    assert.equal(manualNextCycle.userOpen, false, '离开 clean 进入新周期重置手动标记');
  }

  // 空阶段：无成员运行的初始、收起自愈、异常展开与保持。
  {
    let empty = start(api, makeInfo('empty-clean', 'clean', []));
    assert.equal(empty.run.mode, 'clean');
    assert.equal(empty.run.activityCount, 0);
    assert.equal(empty.run.open, false);
    assert.equal(empty.phases.length, 0);
    empty = step(api, empty, makeInfo('empty-clean', 'clean', []), true);
    assert.equal(empty.run.open, true, '同事实保留用户展开');
    empty = step(api, empty, makeInfo('empty-clean', 'running', []));
    assert.equal(empty.run.mode, 'running');
    assert.equal(empty.run.open, true);
    const emptyDone = step(api, empty, makeInfo('empty-clean', 'completed', []));
    assert.equal(emptyDone.run.mode, 'clean');
    assert.equal(emptyDone.run.open, false, '空阶段运行转完成自动收起');
    const emptyAbnormal = start(api, makeInfo('empty-failed', 'failed', []));
    assert.equal(emptyAbnormal.run.mode, 'abnormal');
    assert.equal(emptyAbnormal.run.open, true, '空阶段异常默认展开');
    const closedAbnormal = step(api, emptyAbnormal, makeInfo('empty-failed', 'failed', []), false);
    assert.equal(closedAbnormal.run.open, false);
    const backRunning = step(api, closedAbnormal, makeInfo('empty-failed', 'running', []));
    assert.equal(backRunning.run.mode, 'running');
    assert.equal(backRunning.run.open, false, '异常回运行保持当前展开态');
    const abnormalAgain = step(api, backRunning, makeInfo('empty-failed', 'failed', []));
    assert.equal(abnormalAgain.run.open, true, '运行转异常自动展开');
    const abnormalDone = step(api, abnormalAgain, makeInfo('empty-failed', 'completed', []));
    assert.equal(abnormalDone.run.mode, 'clean');
    assert.equal(abnormalDone.run.open, false);
  }

  // 阶段分组：缺省/空串阶段独立成组，空阶段名 clean 默认收起。
  {
    const grouped = start(api, makeInfo('group', 'running', [
      member(1, 'running', 'scan'), member(2, 'running'),
      member(3, 'completed', ''), member(4, 'failed', 'scan')
    ]));
    assert.deepEqual(plain(grouped.phases.map(p => [p.key, p.hasPhase, p.phase, p.open, p.mode, p.members.length])), [
      ['value:4:scan', true, 'scan', true, 'abnormal', 2],
      ['missing', false, '', true, 'running', 1],
      ['value:0:', true, '', false, 'clean', 1]
    ]);
    assert.equal(grouped.run.mode, 'abnormal');
    assert.equal(grouped.run.open, true);
    assert.equal(grouped.run.activityCount, 4);
    const groupedDone = step(api, grouped, makeInfo('group', 'completed', [
      member(1, 'completed', 'scan'), member(2, 'completed'),
      member(3, 'completed', ''), member(4, 'completed', 'scan')
    ]));
    assert.deepEqual(plain(groupedDone.phases.map(p => [p.key, p.open, p.mode])), [
      ['value:4:scan', false, 'clean'],
      ['missing', false, 'clean'],
      ['value:0:', false, 'clean']
    ]);
    assert.equal(groupedDone.run.mode, 'clean');
    assert.equal(groupedDone.run.open, false);
  }

  // 自动展开仍自动收起；手动收起后完成也不得自动展开。
  {
    const runningInfo = makeInfo('auto-collapse', 'running', [member(1, 'running', 'p')]);
    const auto = start(api, runningInfo);
    assert.equal(auto.run.open, true);
    assert.equal(auto.run.userOpen, false);
    assert.equal(phaseByKey(auto, 'value:1:p').open, true);
    assert.equal(phaseByKey(auto, 'value:1:p').userOpen, false);
    const done = step(api, auto, makeInfo('auto-collapse', 'completed', [member(1, 'completed', 'p')]));
    assert.equal(phaseByKey(done, 'value:1:p').mode, 'clean');
    assert.equal(phaseByKey(done, 'value:1:p').open, false, '非手动阶段转完成自动收起');
    assert.equal(done.run.mode, 'clean');
    assert.equal(done.run.open, false, '非手动运行转完成自动收起');

    let state = start(api, runningInfo);
    state = step(api, state, runningInfo, false);
    assert.equal(state.run.open, false);
    assert.equal(state.run.userOpen, false);
    const closedDone = step(api, state, makeInfo('auto-collapse', 'completed', [member(1, 'completed', 'p')]));
    assert.equal(closedDone.run.open, false, '手动收起后完成保持收起');
    assert.equal(phaseByKey(closedDone, 'value:1:p').open, false);
  }

  // 手动展开保持：用户手动展开的运行与阶段，刚完成时不得自动收起；手动收起后保持收起。
  {
    const runningInfo = makeInfo('pin', 'running', [member(1, 'running', 'p')]);
    let state = start(api, runningInfo);
    state = step(api, state, runningInfo, false);
    state = step(api, state, runningInfo, true);
    assert.equal(state.run.open, true);
    assert.equal(state.run.userOpen, true);
    let phaseState = togglePhaseState(api, state, 'value:1:p');
    assert.equal(phaseByKey(phaseState, 'value:1:p').open, false);
    assert.equal(phaseByKey(phaseState, 'value:1:p').userOpen, false);
    phaseState = togglePhaseState(api, phaseState, 'value:1:p');
    assert.equal(phaseByKey(phaseState, 'value:1:p').open, true);
    assert.equal(phaseByKey(phaseState, 'value:1:p').userOpen, true);
    const doneInfo = makeInfo('pin', 'completed', [member(1, 'completed', 'p')]);
    const done = step(api, phaseState, doneInfo);
    assert.equal(phaseByKey(done, 'value:1:p').mode, 'clean');
    assert.equal(phaseByKey(done, 'value:1:p').open, true, '手动展开阶段完成后不得自动收起');
    assert.equal(phaseByKey(done, 'value:1:p').userOpen, true);
    assert.equal(done.run.mode, 'clean');
    assert.equal(done.run.open, true, '手动展开运行完成后不得自动收起');
    assert.equal(done.run.userOpen, true);
    assert.equal(done.run.pendingCleanCollapse, false);
    const closed = step(api, done, doneInfo, false);
    assert.equal(closed.run.open, false);
    assert.equal(closed.run.userOpen, false);
    assert.equal(closed.run.pendingCleanCollapse, false);
    const phaseClosed = togglePhaseState(api, closed, 'value:1:p');
    assert.equal(phaseByKey(phaseClosed, 'value:1:p').open, false);
    assert.equal(phaseByKey(phaseClosed, 'value:1:p').userOpen, false);
    const after = step(api, phaseClosed, doneInfo);
    assert.equal(phaseByKey(after, 'value:1:p').open, false, '手动收起阶段后同状态更新不得重新展开');
    assert.equal(after.run.open, false);
  }

  // 仅手动展开阶段：父工作流保持可见直到阶段手动收起，随后待折叠结算。
  {
    const runningInfo = makeInfo('phase-pin', 'running', [
      member(1, 'running', 'p'), member(2, 'completed', 'q')
    ]);
    let state = start(api, runningInfo);
    const qKey = 'value:1:q';
    assert.equal(phaseByKey(state, qKey).open, false);
    state = togglePhaseState(api, state, qKey);
    assert.equal(phaseByKey(state, qKey).open, true);
    assert.equal(phaseByKey(state, qKey).userOpen, true);
    const doneInfo = makeInfo('phase-pin', 'completed', [
      member(1, 'completed', 'p'), member(2, 'completed', 'q')
    ]);
    const done = step(api, state, doneInfo);
    assert.equal(phaseByKey(done, qKey).open, true);
    assert.equal(phaseByKey(done, qKey).userOpen, true);
    assert.equal(phaseByKey(done, 'value:1:p').open, false);
    assert.equal(done.run.mode, 'clean');
    assert.equal(done.run.open, true, '阶段手动展开时运行保持可见');
    assert.equal(done.run.pendingCleanCollapse, true);
    assert.equal(done.run.userOpen, false);
    const still = step(api, done, doneInfo);
    assert.equal(still.run.open, true);
    assert.equal(still.run.pendingCleanCollapse, true);
    const folded = togglePhaseState(api, still, qKey);
    assert.equal(phaseByKey(folded, qKey).open, false);
    assert.equal(folded.run.open, false, '手动收起最后手动阶段后结算延迟折叠');
    assert.equal(folded.run.pendingCleanCollapse, false);
    const after = step(api, folded, doneInfo);
    assert.equal(after.run.open, false);
  }

  // 切换工作流与阶段不串状态：新工作流重置手动标记，同工作流各阶段独立。
  {
    const aInfo = makeInfo('wf-a', 'running', [member(1, 'running', 'p')]);
    let a = start(api, aInfo);
    a = step(api, a, aInfo, false);
    a = step(api, a, aInfo, true);
    a = togglePhaseState(api, a, 'value:1:p');
    a = togglePhaseState(api, a, 'value:1:p');
    assert.equal(a.run.userOpen, true);
    assert.equal(phaseByKey(a, 'value:1:p').userOpen, true);
    const bDone = step(api, a, makeInfo('wf-b', 'completed', [member(1, 'completed', 'p')]));
    assert.equal(bDone.id, 'wf-b');
    assert.equal(bDone.run.mode, 'clean');
    assert.equal(bDone.run.open, false, '切换工作流不得继承手动展开');
    assert.equal(bDone.run.userOpen, false);
    assert.equal(phaseByKey(bDone, 'value:1:p').open, false);
    assert.equal(phaseByKey(bDone, 'value:1:p').userOpen, false);
    const bRunning = step(api, bDone, makeInfo('wf-b', 'running', [member(1, 'running', 'p')]));
    assert.equal(bRunning.run.open, true);
    assert.equal(bRunning.run.userOpen, false);
    assert.equal(phaseByKey(bRunning, 'value:1:p').userOpen, false);
    const bCompleted = step(api, bRunning, makeInfo('wf-b', 'completed', [member(1, 'completed', 'p')]));
    assert.equal(bCompleted.run.open, false, '新工作流按非手动自动折叠');
    assert.equal(phaseByKey(bCompleted, 'value:1:p').open, false);

    const cInfo = makeInfo('wf-c', 'running', [
      member(1, 'running', 'keep'), member(2, 'completed', 'other')
    ]);
    let c = start(api, cInfo);
    c = togglePhaseState(api, c, 'value:5:other');
    assert.equal(phaseByKey(c, 'value:5:other').userOpen, true);
    const cDone = step(api, c, makeInfo('wf-c', 'completed', [
      member(1, 'completed', 'keep'), member(2, 'completed', 'other')
    ]));
    assert.equal(phaseByKey(cDone, 'value:5:other').open, true, '手动阶段跨完成保持');
    assert.equal(phaseByKey(cDone, 'value:5:other').userOpen, true);
    assert.equal(phaseByKey(cDone, 'value:4:keep').open, false, '其他阶段不串手动状态');
    assert.equal(phaseByKey(cDone, 'value:4:keep').userOpen, false);
    assert.equal(cDone.run.open, true, '仍有手动阶段时运行保持可见');
    assert.equal(cDone.run.pendingCleanCollapse, true);
  }

  // 切换周期：已收起的运行在既有 clean 阶段重新进入运行时自动展开。
  {
    const donePhase = makeInfo('cycle', 'running', [member(1, 'completed', 'p')]);
    let state = start(api, donePhase);
    assert.equal(state.run.mode, 'running');
    assert.equal(state.run.open, true);
    assert.equal(phaseByKey(state, 'value:1:p').open, false);
    state = step(api, state, donePhase, false);
    assert.equal(state.run.open, false);
    const rerun = step(api, state, makeInfo('cycle', 'running', [member(1, 'running', 'p')]));
    assert.equal(phaseByKey(rerun, 'value:1:p').mode, 'running');
    assert.equal(phaseByKey(rerun, 'value:1:p').open, true);
    assert.equal(rerun.run.mode, 'running');
    assert.equal(rerun.run.open, true, 'clean 阶段开启新周期必须自动展开运行');
  }

  // clean 阶段成员数变化也算周期活动，运行收起时同样自动展开。
  {
    const baseInfo = makeInfo('clean-count', 'running', [
      member(1, 'running', 'keep'), member(2, 'completed', 'batch')
    ]);
    let state = start(api, baseInfo);
    assert.equal(phaseByKey(state, 'value:5:batch').open, false);
    state = step(api, state, baseInfo, false);
    assert.equal(state.run.open, false);
    const next = step(api, state, makeInfo('clean-count', 'running', [
      member(1, 'running', 'keep'), member(2, 'completed', 'batch'),
      member(3, 'completed', 'batch')
    ]));
    assert.equal(phaseByKey(next, 'value:5:batch').mode, 'clean');
    assert.equal(phaseByKey(next, 'value:5:batch').open, false);
    assert.equal(next.run.mode, 'running');
    assert.equal(next.run.open, true, 'clean 阶段活动数变化必须自动展开运行');
  }

  // 新增阶段不得误判 phaseStartedCycle：运行收起时新增运行阶段不强行展开头部。
  {
    const one = makeInfo('new-phase', 'running', [member(1, 'running', 'p1')]);
    let state = start(api, one);
    assert.equal(state.run.open, true);
    state = step(api, state, one, false);
    assert.equal(state.run.open, false);
    const added = step(api, state, makeInfo('new-phase', 'running', [
      member(1, 'running', 'p1'), member(2, 'running', 'p2')
    ]));
    assert.equal(phaseByKey(added, 'value:2:p1').open, true);
    assert.equal(phaseByKey(added, 'value:2:p2').mode, 'running');
    assert.equal(phaseByKey(added, 'value:2:p2').open, true);
    assert.equal(added.run.mode, 'running');
    assert.equal(added.run.open, false, '新增阶段不得误置 phaseStartedCycle');
    const clean = start(api, makeInfo('new-phase-clean', 'completed', [member(1, 'completed', 'p1')]));
    assert.equal(clean.run.open, false);
    const started = step(api, clean, makeInfo('new-phase-clean', 'running', [
      member(1, 'completed', 'p1'), member(2, 'running', 'p2')
    ]));
    assert.equal(started.run.mode, 'running');
    assert.equal(started.run.open, true, 'clean 运行新增运行阶段由状态切换展开');
    assert.equal(phaseByKey(started, 'value:2:p2').open, true);
  }

  // 异常：运行与阶段进入异常自动展开，异常回运行保持当前态，异常恢复完成自动收起。
  {
    const runningInfo = makeInfo('abnormal', 'running', [member(1, 'running', 'p')]);
    let state = start(api, runningInfo);
    state = step(api, state, runningInfo, false);
    const failedInfo = makeInfo('abnormal', 'running', [member(1, 'failed', 'p')]);
    const failed = step(api, state, failedInfo);
    assert.equal(phaseByKey(failed, 'value:1:p').mode, 'abnormal');
    assert.equal(phaseByKey(failed, 'value:1:p').open, true);
    assert.equal(failed.run.mode, 'abnormal');
    assert.equal(failed.run.open, true, '运行转异常自动展开');
    const failedClosed = step(api, failed, failedInfo, false);
    assert.equal(failedClosed.run.open, false);
    const back = step(api, failedClosed, runningInfo);
    assert.equal(phaseByKey(back, 'value:1:p').mode, 'running');
    assert.equal(phaseByKey(back, 'value:1:p').open, true);
    assert.equal(back.run.mode, 'running');
    assert.equal(back.run.open, false, '异常回运行保持收起');
    const again = step(api, back, failedInfo);
    assert.equal(again.run.mode, 'abnormal');
    assert.equal(again.run.open, true);
    const recovered = step(api, again, makeInfo('abnormal', 'completed', [member(1, 'completed', 'p')]));
    assert.equal(phaseByKey(recovered, 'value:1:p').open, false);
    assert.equal(recovered.run.mode, 'clean');
    assert.equal(recovered.run.open, false);
    const cleanPhase = makeInfo('phase-abnormal', 'running', [member(1, 'completed', 'p')]);
    let phaseState = start(api, cleanPhase);
    phaseState = step(api, phaseState, cleanPhase, false);
    const phaseFailed = step(api, phaseState, makeInfo('phase-abnormal', 'running', [member(1, 'failed', 'p')]));
    assert.equal(phaseByKey(phaseFailed, 'value:1:p').mode, 'abnormal');
    assert.equal(phaseByKey(phaseFailed, 'value:1:p').open, true);
    assert.equal(phaseFailed.run.open, true);
  }
}

await verify();

if (process.argv.includes('--self-test')) {
  const mutations = [
    ['manual open no longer preserved on clean', 'panel',
      "  if (mode === 'clean') {\n    if (keepOpen) {",
      "  if (mode === 'clean') {\n    if (false) {"],
    ['new active cycle keeps stale manual open', 'panel',
      "    started.userOpen = false;",
      "    started.userOpen = keepOpen;"],
    ['focus defer collapse removed', 'panel',
      'const deferCollapse: boolean = current.open && focusWithin;',
      'const deferCollapse: boolean = current.open;'],
    ['pending clean collapse never settles', 'panel',
      'if (keepOpen || !current.pendingCleanCollapse || focusWithin) {',
      'if (true) {'],
    ['abnormal transition no longer opens', 'panel',
      "  if (mode === 'abnormal' && current.mode !== 'abnormal') {",
      '  if (false) {'],
    ['empty or abnormal initial state stays closed', 'panel',
      "out.open = mode !== 'clean';",
      "out.open = mode === 'running';"],
    ['phase clean activity change omitted', 'panel',
      "if (previous.mode === 'clean' &&\n        (phase.mode !== 'clean' || phase.members.length !== previous.members.length)) {",
      "if (previous.mode === 'clean' && phase.mode !== 'clean') {"],
    ['new phase falsely starts cycle', 'panel',
      'let disclosure: WorkflowDisclosure = initialDisclosure(phase.mode, phase.members.length);\n    if (previous !== undefined) {',
      "let disclosure: WorkflowDisclosure = initialDisclosure(phase.mode, phase.members.length);\n    if (previous === undefined && phase.mode !== 'clean') { phaseStartedCycle = true; }\n    if (previous !== undefined) {"],
    ['cycle force reopen disabled', 'panel',
      "if (phaseStartedCycle && nextMode !== 'clean' && !runDisclosure.open) {",
      'if (false) {'],
    ['run toggle does not mark userOpen', 'panel',
      `function toggleDisclosure(current: WorkflowDisclosure): WorkflowDisclosure {
  const out: WorkflowDisclosure = new WorkflowDisclosure();
  out.mode = current.mode;
  out.activityCount = current.activityCount;
  out.open = !current.open;
  out.pendingCleanCollapse = false;
  out.userOpen = out.open;
  return out;
}`,
      `function toggleDisclosure(current: WorkflowDisclosure): WorkflowDisclosure {
  const out: WorkflowDisclosure = new WorkflowDisclosure();
  out.mode = current.mode;
  out.activityCount = current.activityCount;
  out.open = !current.open;
  out.pendingCleanCollapse = false;
  out.userOpen = false;
  return out;
}`],
    ['phase toggle does not mark userOpen', 'panel',
      "  out.open = !out.open;\n  out.pendingCleanCollapse = false;\n  out.userOpen = out.open;",
      "  out.open = !out.open;\n  out.pendingCleanCollapse = false;\n  out.userOpen = false;"],
    ['phase viewer not propagated to run', 'panel',
      'let runDisclosure: WorkflowDisclosure = advanceDisclosure(currentRun, nextMode, nextCount, phaseViewer);',
      'let runDisclosure: WorkflowDisclosure = advanceDisclosure(currentRun, nextMode, nextCount, false);'],
    ['workflow switch inherits pinned run state', 'panel',
      '    out.run = initialDisclosure(nextMode, nextCount);',
      '    out.run = advanceDisclosure(currentRun, nextMode, nextCount, false);'],
    ['component sync drops manual state', 'panel',
      '    this.runUserOpen = next.run.userOpen;',
      '    this.runUserOpen = false;']
  ];
  for (const [name, target, from, to] of mutations) {
    assert.equal(target, 'panel');
    assert.ok(panel.includes(from), 'mutation anchor missing: ' + name);
    const mutated = panel.replace(from, to);
    assert.notEqual(mutated, panel, 'mutation no-op: ' + name);
    await assert.rejects(async () => { verify(mutated); }, { name: 'AssertionError' }, name);
  }
  console.log(`mobile workflow panel self-test ok (${mutations.length} mutations)`);
}
console.log('mobile workflow panel replay ok');