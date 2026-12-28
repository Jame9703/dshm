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
  const js = stripTypeScriptTypes(pure);
  return runInNewContext(js + '\n({ WorkflowDisclosure, WorkflowPhaseView, initialDisclosure, ' +
    'advanceDisclosure, advanceWorkflowPanel, buildPhases, buildRunMode })', {});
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
  run.open = runOpen === undefined ? previous.run.open : runOpen;
  run.pendingCleanCollapse = runOpen === undefined ? previous.run.pendingCleanCollapse : false;
  return api.advanceWorkflowPanel(previous.id, run, previous.phases, info);
}

function phaseByKey(result, key) {
  const found = result.phases.find(phase => phase.key === key);
  assert.ok(found, '缺少阶段 ' + key);
  return found;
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

  // 成功自动收起：用户手动展开过的运行与阶段，完成后都必须收起。
  {
    const runningInfo = makeInfo('collapse', 'running', [member(1, 'running', 'p')]);
    let state = start(api, runningInfo);
    assert.equal(state.run.open, true);
    const phase = phaseByKey(state, 'value:1:p');
    assert.equal(phase.open, true);
    state = step(api, state, runningInfo, false);
    state = step(api, state, runningInfo, true);
    assert.equal(state.run.open, true);
    phaseByKey(state, 'value:1:p').open = false;
    phaseByKey(state, 'value:1:p').pendingCleanCollapse = false;
    phaseByKey(state, 'value:1:p').open = true;
    const done = step(api, state, makeInfo('collapse', 'completed', [member(1, 'completed', 'p')]), true);
    assert.equal(phaseByKey(done, 'value:1:p').mode, 'clean');
    assert.equal(phaseByKey(done, 'value:1:p').open, false, '阶段转完成自动收起');
    assert.equal(done.run.mode, 'clean');
    assert.equal(done.run.open, false, '运行转完成自动收起');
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
    ['focus defer collapse removed', 'panel',
      'const deferCollapse: boolean = current.open && focusWithin;',
      'const deferCollapse: boolean = current.open;'],
    ['pending clean collapse never settles', 'panel',
      'if (!current.pendingCleanCollapse || focusWithin) {',
      'if (true) {'],
    ['abnormal transition no longer opens', 'panel',
      "if (current.mode === 'clean' || (mode === 'abnormal' && current.mode !== 'abnormal')) {",
      "if (current.mode === 'clean') {"],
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
    ['manual flag locks collapse', 'panel',
      'private toggleRun(): void {\n    this.runOpen = !this.runOpen;\n  }',
      'private toggleRun(): void {\n    this.runOpen = !this.runOpen;\n    this.runManual = true;\n  }']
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