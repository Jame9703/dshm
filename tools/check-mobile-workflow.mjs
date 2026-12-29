#!/usr/bin/env node
/** 离线协议 VM 回放：.52 tool-workflow 四事件历史/实时/补页去重、缺 start、锚点与中断语义；不访问 dist、网络或设备。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const hub = read('appstate/src/main/ets/store/SessionHub.ets');
const trajectory = read('appstate/src/main/ets/model/Trajectory.ets');
const entry = read('appstate/src/main/ets/Index.ets');
const workflow = read('appstate/src/main/ets/model/Workflow.ets');
const panel = read('phone/src/main/ets/mobile/MobileWorkflowPanel.ets');
const resJson = read('phone/src/main/resources/base/element/mobile_workflow.json');
const shapes = read('dshcompat/src/main/ets/EventShape.ets');
const json = read('connection/src/main/ets/protocol/JsonValue.ets');
const plain = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));

function extract(source, name) {
  const found = source.match(new RegExp('function ' + name + '\\([\\s\\S]*?^\\}', 'm'));
  assert.ok(found, '缺少函数 ' + name);
  return found[0];
}
function extractMethod(source, name) {
  const found = source.match(new RegExp('^  (?:private )?(?:async )?' + name + '\\([\\s\\S]*?^  \\}', 'm'));
  assert.ok(found, '缺少方法 ' + name);
  return found[0];
}
function extractConst(source, name) {
  const found = source.match(new RegExp('const ' + name + ': [^=]+ =[\\s\\S]*?;\\n'));
  assert.ok(found, '缺少常量 ' + name);
  return found[0];
}
function enumOf(source, name) {
  const block = source.match(new RegExp('export enum ' + name + ' \\{[\\s\\S]*?^\\}', 'm'));
  assert.ok(block, '缺少枚举 ' + name);
  return Object.fromEntries([...block[0].matchAll(/(\w+)\s*=\s*'([^']+)'/g)].map(m => [m[1], m[2]]));
}
function workflowRuntime(source) {
  const stripped = source.replace(/^import[^\n]*\n/gm, '').replaceAll('export ', '');
  return stripTypeScriptTypes(stripped);
}

const DELIVERABLE_CONSTS = ['DELIVERABLE_PATH_LIMIT', 'DELIVERABLE_DESC_LIMIT', 'DELIVERABLE_FILE_LIMIT',
  'DELIVERABLE_CALL_LIMIT', 'DELIVERABLE_UNSAFE_CHARS', 'DELIVERABLE_DESC_UNSAFE'];
const STUBS = {
  EVENT_SUBAGENT_CATALOG: 'subagent/catalog',
  mergeQuestionReply: () => undefined,
  applyQuestionEvent: () => {},
  lateQuestionReply: () => undefined,
  isAuditEventType: () => false,
  isUserAuthoredEvent: type => type === 'user/message',
  isSystemAuthoredEvent: type => type === 'system/message',
  isConversationVisibleEvent: type => type !== 'system/message' && type !== 'command/run',
  classifyEventType: type => type === 'tool/call' || type === 'tool/result' ? 'tool'
    : (type === 'deliverables/presented' ? 'deliverable'
      : (type === 'subagent/catalog' || type === 'subagent/descriptor' ? 'subagent' : 'message')),
  familyKind: family => family
};
const HISTORY_FUNCS = ['safeDeliverablePath', 'safeDeliverableDescription', 'applyDeliverableSlots',
  'validSubagentChildId', 'providerFailureKind', 'projectWireRecord', 'projectWireRecords', 'toolItemsOfRecord', 'firstStringOf', 'submittedPlanOf',
  'resolveSlot', 'splitBlocks', 'isToolCallBlock', 'isReasoningBlock', 'boolSlot', 'applyToolSlots',
  'projectToolDiffs', 'textFromBlocks', 'asText', 'attachmentLeaf', 'messageAttachment',
  'projectHistory', 'historyWithPrefix', 'maxSeqOfRecords', 'appendOrMerge'];

function commonPrelude(service, model, helper) {
  return [
    json,
    workflowRuntime(helper),
    shapes.match(/export const SESSION_EVENT_SHAPES:[\s\S]*?^\];/m)[0],
    extract(shapes, 'slotBinding'),
    'const eventShapeOf = type => SESSION_EVENT_SHAPES.find(row => row.type === type);',
    ...['makeItem', 'mergeTrajectoryItem', 'indexOfItem', 'itemsOfKind', 'deliverablesOf']
      .map(name => extract(model, name)),
    ...DELIVERABLE_CONSTS.map(name => extractConst(service, name))
  ];
}

function compileHistory(service, model, helper) {
  const code = [
    ...commonPrelude(service, model, helper),
    ...HISTORY_FUNCS.map(name => extract(service, name)),
    '({ makeItem, mergeTrajectoryItem, projectWireRecord, projectWireRecords, projectHistory, historyWithPrefix, appendOrMerge, workflowPhaseGroups, abandonWorkflow })'
  ].join('\n').replaceAll('export ', '');
  return runInNewContext(stripTypeScriptTypes(code), {
    ...STUBS,
    ContentSlot: enumOf(shapes, 'ContentSlot'), TrajectoryKind: enumOf(model, 'TrajectoryKind'),
    ToolState: enumOf(model, 'ToolState'), Speaker: enumOf(model, 'Speaker'),
    Map, Set, WeakMap
  });
}

function compileLive(service, model, helper) {
  assert.ok(compileHistory(service, model, helper));
  const code = [
    ...commonPrelude(service, model, helper),
    ...HISTORY_FUNCS.map(name => extract(service, name)),
    extract(service, 'historyWindowOf'),
    'class Hub {',
    extractMethod(service, 'noteWorkflowTurnEnd'),
    extractMethod(service, 'settleWorkflowItems'),
    extractMethod(service, 'acceptHistoryWindow'),
    extractMethod(service, 'handleFollowFrame'),
    '}',
    '({ Hub })'
  ].join('\n').replaceAll('export ', '');
  return runInNewContext(stripTypeScriptTypes(code), {
    ...STUBS,
    ContentSlot: enumOf(shapes, 'ContentSlot'), TrajectoryKind: enumOf(model, 'TrajectoryKind'),
    ToolState: enumOf(model, 'ToolState'), Speaker: enumOf(model, 'Speaker'),
    Map, Set, WeakMap,
    EVENT_TURN_END: 'turn/end',
    isKnownEventType: () => true,
    mayChangeTurnState: () => false,
    mayChangeSessionTitle: () => false,
    mayChangeSubagentRoster: () => false
  });
}

// ── .52 事件夹具 ──
const TIME_BASE = 1700000000000;
const ev = (seq, type, data, extra = {}) => ({
  type: 'event',
  event: { seq, time: TIME_BASE + seq * 10, type, data, ...extra }
});
const user = (seq, text = 'u' + seq) => ev(seq, 'user/message', {
  role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' }
});
const runStart = (seq, runId, name) => ev(seq, 'tool-workflow/run-start', { runId, name });
const agentStart = (seq, runId, memberSeq, label, childId, phase) => ev(seq, 'tool-workflow/agent-start',
  { runId, seq: memberSeq, label, childId, ...(phase === undefined ? {} : { phase }) });
const agentEnd = (seq, runId, memberSeq, outcome) => ev(seq, 'tool-workflow/agent-end',
  { runId, seq: memberSeq, outcome });
const runEnd = (seq, runId, stopReason) => ev(seq, 'tool-workflow/run-end', { runId, stopReason });
const turnEnd = (seq, turn, kind) => ev(seq, 'turn/end', { turn, reason: { kind } });

function assertStatic(index, model, helper, panelSource, resSource) {
  assert.match(entry, /export \{[\s\S]*?TrajectoryKind,[\s\S]*?\} from '\.\/model\/Trajectory';/);
  assert.match(index, /export type \{ WorkflowInfo, WorkflowMember/);
  assert.match(index, /from '\.\/model\/Workflow'/);
  assert.match(model, /WORKFLOW = 'workflow'/);
  assert.match(model, /workflow\?: WorkflowInfo;/);
  assert.match(helper, /export interface WorkflowInfo \{[\s\S]*?id: string;[\s\S]*?name: string;[\s\S]*?status: string;[\s\S]*?members: WorkflowMember\[\];[\s\S]*?\}/);
  assert.match(helper, /export interface WorkflowMember \{[\s\S]*?seq: number;[\s\S]*?label: string;[\s\S]*?phase\?: string;[\s\S]*?childId: string;[\s\S]*?status: string;[\s\S]*?\}/);
  assert.match(helper, /export function mergeWorkflowInfo\(/);
  assert.match(helper, /export function abandonWorkflow\(/);
  // 手机组件契约与状态驱动展开，资源键齐备。
  assert.match(panelSource, /export struct MobileWorkflowPanel\b/);
  assert.match(panelSource, /@Prop @Watch\('onInfoChanged'\) info: WorkflowInfo;/);
  assert.match(panelSource, /@Prop childIds: string\[\] = \[\];/);
  assert.match(panelSource, /onOpen: \(id: string\) => void/);
  assert.match(panelSource, /@State private runOpen: boolean = false;/);
  assert.match(panelSource, /@State private phases:/);
  assert.match(panelSource, /this\.onOpen\(member\.childId\)/);
  assert.match(panelSource, /this\.childIds\.indexOf\(childId\) >= 0/);
  const keys = new Set();
  const parsed = JSON.parse(resSource);
  for (const row of parsed.string) { keys.add(row.name); }
  for (const found of panelSource.matchAll(/\$r\('app\.string\.(mobile_workflow_[a-z0-9_]+)'/g)) {
    assert.ok(keys.has(found[1]), '组件资源键缺失: ' + found[1]);
  }
  assert.ok(keys.has('mobile_workflow_title') && keys.has('mobile_workflow_status_interrupted'));
}

function verify(service = hub, model = trajectory, helper = workflow, index = entry,
  panelSource = panel, resSource = resJson) {
  assertStatic(index, model, helper, panelSource, resSource);
  assert.doesNotMatch(extract(service, 'projectWireRecord'),
    /tool-workflow\/run-start[\s\S]{0,200}?return makeItem/);
  assert.match(extract(service, 'projectWireRecord'),
    /if \(eventType === 'tool-workflow\/run-start'[\s\S]*?return undefined;\s*\}/);

  const api = compileHistory(service, model, helper);
  const { projectHistory, historyWithPrefix, projectWireRecord, projectWireRecords, mergeTrajectoryItem, workflowPhaseGroups } = api;
  const itemId = runId => 'ev-workflow-' + runId.length + ':' + runId;

  // 四事件历史折叠：单条、start 锚点、v8 成员 seq 与事件序号分离、阶段保持缺省/空串区分。
  const rows = [
    user(1, 'before'),
    runStart(10, 'run-1', 'review-flow'),
    user(20, 'middle'),
    agentStart(21, 'run-1', 1, 'alpha', 'child-a', 'scan'),
    agentStart(22, 'run-1', 2, 'beta', 'child-b'),
    agentStart(23, 'run-1', 3, 'gamma', 'child-c', ''),
    agentStart(24, 'run-1', 4, 'delta', 'child-d', 'scan'),
    agentEnd(30, 'run-1', 1, 'completed'),
    agentEnd(31, 'run-1', 2, 'failed'),
    agentEnd(32, 'run-1', 4, 'cancelled'),
    user(40, 'after')
  ];
  const folded = projectHistory(rows);
  assert.equal(folded.length, 4, '工作流事件合并为一条，锚定在 run-start 位置');
  const wfItem = folded[1];
  assert.equal(wfItem.kind, 'workflow');
  assert.equal(wfItem.id, itemId('run-1'));
  assert.equal(wfItem.at, TIME_BASE + 100, 'at 使用 start 事件时间而非后续更新');
  assert.equal(wfItem.internal, false);
  assert.equal(wfItem.body, '');
  assert.deepEqual(plain(wfItem.workflow), {
    id: 'run-1', name: 'review-flow', status: 'running',
    members: [
      { seq: 1, label: 'alpha', phase: 'scan', childId: 'child-a', status: 'completed' },
      { seq: 2, label: 'beta', childId: 'child-b', status: 'failed' },
      { seq: 3, label: 'gamma', phase: '', childId: 'child-c', status: 'running' },
      { seq: 4, label: 'delta', phase: 'scan', childId: 'child-d', status: 'cancelled' }
    ]
  });
  assert.equal(folded[0].body, 'before');
  assert.equal(folded[2].body, 'middle', '普通消息位置不受工作流更新影响');
  assert.equal(folded[3].body, 'after');
  const groups = workflowPhaseGroups(wfItem.workflow);
  assert.deepEqual(plain(groups.map(g => [g.key, g.hasPhase, g.phase, g.members.map(m => m.seq)])), [
    ['value:4:scan', true, 'scan', [1, 4]],
    ['missing', false, '', [2]],
    ['value:0:', true, '', [3]]
  ], '缺省与空串阶段必须是不同分组');

  // 终止原因与成员 outcome 完整映射；run-end 不改写已结算成员。
  for (const [reason, expected] of [['completed', 'completed'], ['cancelled', 'cancelled'], ['error', 'failed']]) {
    const out = projectHistory([
      runStart(1, 'r-' + reason, 'wf'), agentStart(2, 'r-' + reason, 1, 'm', 'c'),
      runEnd(3, 'r-' + reason, reason)
    ]);
    assert.equal(out.length, 1);
    assert.equal(out[0].workflow.status, expected);
    assert.equal(out[0].workflow.members[0].status, 'running', 'run-end 只结算运行状态');
  }
  for (const [outcome, expected] of [['completed', 'completed'], ['failed', 'failed'], ['cancelled', 'cancelled']]) {
    const out = projectHistory([
      runStart(1, 'o-' + outcome, 'wf'), agentStart(2, 'o-' + outcome, 1, 'm', 'c'),
      agentEnd(3, 'o-' + outcome, 1, outcome)
    ]);
    assert.equal(out[0].workflow.members[0].status, expected);
  }

  // 重复事件与同 seq 成员去重；未知成员结算不造虚拟成员；保留首次出现顺序。
  const dup = projectHistory([
    runStart(1, 'dup', 'wf'), runStart(1, 'dup', 'wf'),
    agentStart(2, 'dup', 2, 'two', 'c2', 'p'), agentStart(2, 'dup', 2, 'two', 'c2', 'p'),
    agentStart(3, 'dup', 1, 'one', 'c1', 'p'),
    agentEnd(4, 'dup', 99, 'completed'),
    agentEnd(5, 'dup', 2, 'completed'), agentEnd(5, 'dup', 2, 'completed')
  ]);
  assert.equal(dup.length, 1);
  assert.deepEqual(plain(dup[0].workflow.members.map(m => [m.seq, m.label, m.status])), [
    [2, 'two', 'completed'], [1, 'one', 'running']
  ], '同 seq 去重且保留首次出现顺序');

  // 缺 start 不可显示：历史无 start 不给条目；带暂存表时先隐藏，start 到账后补全。
  const orphanRows = [
    agentStart(2, 'late', 1, 'm1', 'c1', 'p'),
    agentEnd(3, 'late', 1, 'completed'),
    runEnd(4, 'late', 'error')
  ];
  assert.deepEqual(plain(projectHistory(orphanRows)), [], '缺 start 不得出现工作流条目');
  assert.equal(projectWireRecord(orphanRows[0]), undefined, '工作流事件不得回退成未知 JSON 行');
  assert.equal(projectWireRecords(orphanRows[0]).length, 0);
  const pending = new Map();
  assert.deepEqual(plain(projectHistory(orphanRows, pending)), []);
  assert.equal(pending.size, 1);
  assert.equal(pending.get(itemId('late')).status, 'failed');
  const resumed = projectHistory([user(0, 'x'), runStart(1, 'late', 'late-wf'), user(5, 'y')], pending);
  assert.equal(pending.size, 0, 'start 合并后清除暂存');
  assert.equal(resumed.length, 3);
  assert.equal(resumed[1].id, itemId('late'));
  assert.equal(resumed[1].at, TIME_BASE + 10, '合并暂存后仍锚定 start 时间');
  assert.deepEqual(plain(resumed[1].workflow), {
    id: 'late', name: 'late-wf', status: 'failed',
    members: [{ seq: 1, label: 'm1', phase: 'p', childId: 'c1', status: 'completed' }]
  });

  // 非法载荷全部忽略且不显示。
  const badRows = [
    ev(101, 'tool-workflow/run-start', { runId: '', name: 'x' }),
    ev(102, 'tool-workflow/run-start', { runId: 'bad id', name: 'x' }),
    ev(103, 'tool-workflow/run-start', { runId: 7, name: 'x' }),
    ev(104, 'tool-workflow/run-start', { runId: 'ok1', name: 5 }),
    ev(105, 'tool-workflow/agent-start', { runId: 'ok2', seq: 0, label: 'a', childId: 'c' }),
    ev(106, 'tool-workflow/agent-start', { runId: 'ok2', seq: 1.5, label: 'a', childId: 'c' }),
    ev(107, 'tool-workflow/agent-start', { runId: 'ok2', seq: 1, label: 'a', childId: '' }),
    ev(108, 'tool-workflow/agent-start', { runId: 'ok3', seq: 1, label: 'a', childId: 'c', phase: 9 }),
    ev(109, 'tool-workflow/agent-end', { runId: 'ok4', seq: 1, outcome: 'weird' }),
    ev(110, 'tool-workflow/run-end', { runId: 'ok5', stopReason: 'weird' }),
    ev(111, 'tool-workflow/run-end', { runId: 'ok6' })
  ];
  assert.deepEqual(plain(projectHistory(badRows)), [], '畸形工作流事件不得回退成消息或条目');
  const partialBad = projectHistory([
    runStart(1, 'mix', 'wf'),
    ev(2, 'tool-workflow/agent-start', { runId: 'mix', seq: -1, label: 'bad', childId: 'c' }),
    ev(3, 'tool-workflow/agent-end', { runId: 'mix', seq: 1, outcome: 'nope' }),
    agentStart(4, 'mix', 1, 'ok', 'c1')
  ]);
  assert.equal(partialBad.length, 1);
  assert.deepEqual(plain(partialBad[0].workflow.members.map(m => m.label)), ['ok']);

  // 普通 turn/end 不打断后台工作流；仅 interrupted/forked 且属于当前轮次时中断。
  const background = projectHistory([
    runStart(2, 'bg', 'wf'), agentStart(3, 'bg', 1, 'm', 'c'),
    turnEnd(4, 1, 'completed'), agentEnd(5, 'bg', 1, 'completed'),
    turnEnd(6, 2, 'error')
  ]);
  assert.equal(background[0].workflow.status, 'running', '普通 turn/end 不得关闭后台工作流');
  assert.equal(background[0].workflow.members[0].status, 'completed');
  const abandoned = projectHistory([
    runStart(2, 'ab', 'wf'), agentStart(3, 'ab', 1, 'm', 'c'), agentStart(4, 'ab', 2, 'n', 'c2'),
    agentEnd(5, 'ab', 2, 'completed'), turnEnd(6, 1, 'interrupted'),
    turnEnd(7, 2, 'completed')
  ]);
  assert.equal(abandoned[0].workflow.status, 'interrupted');
  assert.equal(abandoned[0].workflow.members[0].status, 'interrupted');
  assert.equal(abandoned[0].workflow.members[1].status, 'completed');
  const forked = projectHistory([runStart(2, 'fk', 'wf'), turnEnd(3, 1, 'forked')]);
  assert.equal(forked[0].workflow.status, 'interrupted');
  const laterAbandon = projectHistory([
    runStart(2, 'late-ab', 'wf'), turnEnd(3, 1, 'completed'),
    turnEnd(4, 2, 'interrupted')
  ]);
  assert.equal(laterAbandon[0].workflow.status, 'running', '已转入后台的旧运行不受后续轮次中断影响');
  const terminalSafe = projectHistory([
    runStart(2, 'done', 'wf'), runEnd(3, 'done', 'completed'), turnEnd(4, 1, 'interrupted')
  ]);
  assert.equal(terminalSafe[0].workflow.status, 'completed', '终态不得被中断回退');
  const terminalSource = {
    id: 'done', name: 'wf', status: 'completed',
    members: [{ seq: 1, label: 'm', childId: 'c', status: 'running' }]
  };
  const terminalAbandoned = api.abandonWorkflow(terminalSource);
  assert.equal(terminalAbandoned.status, 'completed', 'abandon 不得改写已终态运行');
  assert.equal(terminalAbandoned.members[0].status, 'running', 'abandon 不得改写已终态成员');
  assert.notEqual(terminalAbandoned, terminalSource, 'abandon 返回新引用');

  // 合并：新对象引用、终态优先、成员 seq 去重排序、锚点保留。
  const olderPage = projectHistory([
    user(1, 'a'), runStart(2, 'pg', 'pg-wf'), agentStart(3, 'pg', 1, 'm1', 'c1', 'p')
  ]);
  const overlapPage = projectHistory([
    runStart(2, 'pg', 'pg-wf'), agentStart(2, 'pg', 1, 'm1', 'c1', 'p'),
    agentStart(3, 'pg', 1, 'm1', 'c1', 'p'), agentStart(4, 'pg', 2, 'm2', 'c2'),
    agentEnd(5, 'pg', 1, 'completed'), runEnd(6, 'pg', 'completed')
  ]);
  const olderRef = olderPage[1];
  const olderWorkflowRef = olderRef.workflow;
  const olderMembersRef = olderRef.workflow.members;
  const merged = historyWithPrefix(olderPage, overlapPage);
  assert.equal(merged.length, 2);
  assert.equal(merged[1].kind, 'workflow');
  assert.equal(merged[1].at, TIME_BASE + 20, '跨页合并保留旧页 start 锚点');
  assert.notEqual(merged[1], olderRef, '合并必须产生新条目引用');
  assert.notEqual(merged[1].workflow, olderWorkflowRef, '合并必须产生新工作流引用');
  assert.notEqual(merged[1].workflow.members, olderMembersRef, '合并必须产生新成员数组引用');
  assert.equal(olderRef.workflow.status, 'running', '不得原地改写旧引用');
  assert.equal(olderRef.workflow.members.length, 1, '不得原地改写旧成员数组');
  assert.deepEqual(plain(merged[1].workflow), {
    id: 'pg', name: 'pg-wf', status: 'completed',
    members: [
      { seq: 1, label: 'm1', phase: 'p', childId: 'c1', status: 'completed' },
      { seq: 2, label: 'm2', childId: 'c2', status: 'running' }
    ]
  });
  const lateIncoming = Object.assign({}, merged[1],
    { at: TIME_BASE + 9999, workflow: { id: 'pg', name: '', status: 'running', members: [] } });
  const lateMerged = mergeTrajectoryItem(merged[1], lateIncoming);
  assert.equal(lateMerged.at, merged[1].at, '后续更新时间不得移动 start 锚点');
  const olderOnly = projectHistory([
    runStart(2, 'pg-keep', 'pg-name'), agentStart(3, 'pg-keep', 1, 'kept', 'c1', 'p')
  ]);
  const livePartial = projectHistory([runStart(8, 'pg-keep', '')]);
  const keptMerge = historyWithPrefix(olderOnly, livePartial);
  assert.equal(keptMerge.length, 1);
  assert.equal(keptMerge[0].workflow.name, 'pg-name', '跨页重复 start 不得丢旧页名称');
  assert.deepEqual(plain(keptMerge[0].workflow.members.map(m => m.label)), ['kept'],
    '跨页合并必须保留旧页已见成员');
  const directMerge = mergeTrajectoryItem(
    merged[1],
    Object.assign({}, merged[1], {
      workflow: { id: 'pg', name: '', status: 'running',
        members: [{ seq: 2, label: '', childId: '', status: 'failed' }] }
    })
  );
  assert.equal(directMerge.workflow.name, 'pg-wf', '更新不得用空名称覆盖 start 名称');
  assert.equal(directMerge.workflow.status, 'completed', '终态不得回退为 running');
  assert.equal(directMerge.workflow.members[1].status, 'failed');
  assert.equal(directMerge.workflow.members[0].label, 'm1');
  assert.equal(directMerge.at, merged[1].at, '锚点保留');

  // 协议 VM live：四事件、缺 start 暂存、普通 turn/end 不打断、中断边界与补页合并。
  const { Hub } = compileLive(service, model, helper);
  function liveFixture() {
    return Object.assign(new Hub(), {
      selectedSessionId: 'S', followAwaitingSnapshot: true, followLastSeq: -1, followResyncs: 0,
      historyWindow: undefined, trajectoryList: [], visibleCompletedTurn: 0, running: false, turnSettling: false,
      pendingCompactionSummaries: new Map(), compactionTurnEndAt: -1,
      pendingWorkflows: new Map(), workflowTurnBoundaryAt: -1, workflowAbandonFrom: -1, workflowAbandonAt: -1,
      liveAssistant: { applySnapshot() {}, applyDurable() {}, reset() {} },
      activity: { history() {}, event() {} },
      record() {}, notify() {}, finishHistoryLoading() {}, applySessionProjections() {},
      requestFollowResync() {}, startRunWatch() {}, scheduleRunProbe() {}, publishTurnNotice() {},
      scheduleSessionRefresh() {}, noteUnknown() {}, captureRunStart() {}
    });
  }
  const snapshot = records => ({ type: 'snapshot', records, hasMore: false });
  const frame = event => ({ type: 'event', event });
  {
    const settleApi = liveFixture();
    const baseItem = api.makeItem('ev-workflow-7:settle', 'workflow', TIME_BASE + 70);
    baseItem.workflow = {
      id: 'settle', name: 'wf', status: 'running',
      members: [{ seq: 1, label: 'm', childId: 'c', status: 'running' }]
    };
    settleApi.trajectoryList = [baseItem];
    settleApi.pendingWorkflows.set('ev-workflow-7:settle', {
      id: 'settle', name: '', status: 'completed',
      members: [{ seq: 1, label: '', childId: '', status: 'completed' }]
    });
    settleApi.settleWorkflowItems(settleApi.trajectoryList);
    const settled = settleApi.trajectoryList[0];
    assert.notEqual(settled, baseItem, '暂存结算必须替换条目引用');
    assert.equal(settled.workflow.status, 'completed');
    assert.equal(settled.workflow.members[0].status, 'completed');
    assert.equal(settled.workflow.members[0].label, 'm');
    assert.equal(settleApi.pendingWorkflows.size, 0, '暂存结算后清除补丁');
    const windowApi = liveFixture();
    const windowItem = api.makeItem('ev-workflow-ab:win', 'workflow', TIME_BASE + 20);
    windowItem.workflow = {
      id: 'win', name: 'wf', status: 'running',
      members: [{ seq: 1, label: 'm', childId: 'c', status: 'running' }]
    };
    windowApi.trajectoryList = [windowItem];
    windowApi.workflowAbandonFrom = -1;
    windowApi.workflowAbandonAt = TIME_BASE + 30;
    windowApi.settleWorkflowItems(windowApi.trajectoryList);
    assert.equal(windowApi.trajectoryList[0].workflow.status, 'interrupted', '补载旧页应用中断窗口');
    assert.equal(windowApi.trajectoryList[0].workflow.members[0].status, 'interrupted');
  }
  {
    const api = liveFixture();
    api.handleFollowFrame(snapshot([user(1, 'first')]));
    api.handleFollowFrame(frame(runStart(2, 'live-1', 'wf-live').event));
    let item = api.trajectoryList.find(row => row.kind === 'workflow');
    assert.ok(item, 'live run-start 创建工作流条目');
    assert.equal(item.at, TIME_BASE + 20);
    const refStart = item;
    api.handleFollowFrame(frame(agentStart(3, 'live-1', 1, 'm1', 'c1', 'p').event));
    item = api.trajectoryList.find(row => row.kind === 'workflow');
    assert.notEqual(item, refStart, '成员更新必须换新条目引用');
    assert.equal(item.workflow.members.length, 1);
    const refMember = item.workflow;
    api.handleFollowFrame(frame(turnEnd(4, 1, 'completed').event));
    item = api.trajectoryList.find(row => row.kind === 'workflow');
    assert.equal(item.workflow.status, 'running', 'live 普通 turn/end 不得打断后台工作流');
    assert.equal(item.workflow, refMember, '无关 turn/end 不重建工作流引用');
    api.handleFollowFrame(frame(agentEnd(5, 'live-1', 1, 'failed').event));
    item = api.trajectoryList.find(row => row.kind === 'workflow');
    assert.notEqual(item.workflow, refMember, '成员结算必须换新工作流引用');
    assert.equal(item.workflow.members[0].status, 'failed');
    api.handleFollowFrame(frame(agentEnd(6, 'live-1', 7, 'completed').event));
    item = api.trajectoryList.find(row => row.kind === 'workflow');
    assert.equal(item.workflow.members.length, 1, '未知成员结算不得造成员');
    api.handleFollowFrame(frame(runEnd(7, 'live-1', 'error').event));
    item = api.trajectoryList.find(row => row.kind === 'workflow');
    assert.equal(item.workflow.status, 'failed');
    assert.equal(item.at, TIME_BASE + 20, 'live 全程锚定 start 时间');
  }
  {
    const api = liveFixture();
    api.handleFollowFrame(snapshot([user(1, 'first')]));
    api.handleFollowFrame(frame(agentStart(2, 'orphan-live', 1, 'm', 'c').event));
    assert.equal(api.trajectoryList.some(row => row.kind === 'workflow'), false, '缺 start 的 live 更新不可显示');
    assert.equal(api.pendingWorkflows.size, 1);
    api.handleFollowFrame(frame(runEnd(3, 'orphan-live', 'cancelled').event));
    assert.equal(api.trajectoryList.some(row => row.kind === 'workflow'), false);
    assert.equal(api.pendingWorkflows.size, 1);
    api.handleFollowFrame(frame(runStart(4, 'orphan-live', 'late-start').event));
    const item = api.trajectoryList.find(row => row.kind === 'workflow');
    assert.ok(item, 'start 到账后合并暂存并显示');
    assert.equal(item.workflow.status, 'cancelled');
    assert.equal(item.workflow.members[0].label, 'm');
    assert.equal(api.pendingWorkflows.size, 0);
  }
  {
    const api = liveFixture();
    api.handleFollowFrame(snapshot([user(1, 'first')]));
    api.handleFollowFrame(frame(runStart(2, 'interrupted-live', 'wf').event));
    api.handleFollowFrame(frame(agentStart(3, 'interrupted-live', 1, 'm', 'c').event));
    api.handleFollowFrame(frame(turnEnd(4, 1, 'interrupted').event));
    const item = api.trajectoryList.find(row => row.kind === 'workflow');
    assert.equal(item.workflow.status, 'interrupted');
    assert.equal(item.workflow.members[0].status, 'interrupted');
  }
  {
    const api = liveFixture();
    api.handleFollowFrame(snapshot([user(1, 'first')]));
    api.handleFollowFrame(frame(runStart(2, 'bg-live', 'wf').event));
    api.handleFollowFrame(frame(turnEnd(3, 1, 'completed').event));
    api.handleFollowFrame(frame(turnEnd(4, 2, 'interrupted').event));
    const item = api.trajectoryList.find(row => row.kind === 'workflow');
    assert.equal(item.workflow.status, 'running', '旧后台运行不受后续轮次中断影响');
  }
  {
    // 补页：live 先收缺 start 更新进暂存，旧页后到包含 start；acceptHistoryWindow 合并并结算。
    const api = liveFixture();
    assert.equal(api.acceptHistoryWindow([
      user(5, 'new'), agentEnd(6, 'page-wf', 1, 'completed'), runEnd(7, 'page-wf', 'completed')
    ], false, true, false), true);
    assert.equal(api.trajectoryList.some(row => row.kind === 'workflow'), false, '尾页缺 start 不可显示');
    assert.equal(api.pendingWorkflows.size, 1);
    assert.equal(api.acceptHistoryWindow([
      user(1, 'old'), runStart(2, 'page-wf', 'wf-page'),
      agentStart(3, 'page-wf', 1, 'm1', 'c1', 'p'), user(4, 'mid')
    ], false, false, false), true);
    const item = api.trajectoryList.find(row => row.kind === 'workflow');
    assert.ok(item, '旧页 start 到账后显示');
    assert.equal(item.at, TIME_BASE + 20);
    assert.equal(item.workflow.status, 'completed');
    assert.equal(item.workflow.members[0].status, 'completed');
    assert.equal(api.pendingWorkflows.size, 0);
    assert.deepEqual(plain(api.trajectoryList.map(row => row.kind)), ['message', 'workflow', 'message', 'message']);
  }
  {
    // 中断窗口：live 收到无 start 的 interrupted turn/end，旧页稍后补载时 start 应标记 interrupted。
    const api = liveFixture();
    api.handleFollowFrame(snapshot([user(5, 'tail')]));
    api.handleFollowFrame(frame(turnEnd(6, 1, 'interrupted').event));
    assert.equal(api.acceptHistoryWindow([
      user(1, 'old'), runStart(2, 'older-ab', 'wf'), agentStart(3, 'older-ab', 1, 'm', 'c'),
      user(4, 'mid'), user(5, 'tail')
    ], false, false, false), true);
    const item = api.trajectoryList.find(row => row.kind === 'workflow');
    assert.ok(item);
    assert.equal(item.workflow.status, 'interrupted');
    assert.equal(item.workflow.members[0].status, 'interrupted');
  }
  {
    // 先快照后实时中断：快照里的 normal turn/end 必须推进轮次边界，旧后台运行不得被新轮中断误伤。
    const api = liveFixture();
    const snapRows = [
      user(1, 'turn1'), runStart(2, 'snap-bg', 'wf-bg'), agentStart(3, 'snap-bg', 1, 'm', 'c'),
      turnEnd(4, 1, 'completed')
    ];
    api.handleFollowFrame(snapshot(snapRows));
    let bg = api.trajectoryList.find(row => row.id === itemId('snap-bg'));
    assert.ok(bg);
    assert.equal(bg.workflow.status, 'running', '快照已完成轮次不关闭后台工作流');
    assert.equal(api.workflowTurnBoundaryAt, TIME_BASE + 40, '快照 turn/end 必须更新轮次边界');
    api.handleFollowFrame(frame(turnEnd(5, 2, 'interrupted').event));
    bg = api.trajectoryList.find(row => row.id === itemId('snap-bg'));
    assert.equal(bg.workflow.status, 'running', '新轮中断不得误伤此前正常结束轮次的后台工作流');
    assert.equal(bg.workflow.members[0].status, 'running');
    assert.equal(api.workflowAbandonFrom, TIME_BASE + 40);
    assert.equal(api.workflowAbandonAt, TIME_BASE + 50);
    // 新一轮起始的工作流仍按 turn 起始轮次中断；重叠快照重播不得回退边界或改写旧后台运行。
    api.handleFollowFrame(frame(runStart(6, 'turn2-wf', 'wf2').event));
    api.handleFollowFrame(frame(agentStart(7, 'turn2-wf', 1, 'n', 'c2').event));
    api.handleFollowFrame(frame(turnEnd(8, 3, 'interrupted').event));
    bg = api.trajectoryList.find(row => row.id === itemId('snap-bg'));
    const turn2 = api.trajectoryList.find(row => row.id === itemId('turn2-wf'));
    assert.equal(bg.workflow.status, 'running');
    assert.equal(turn2.workflow.status, 'interrupted', '新轮启动的工作流应随本轮回中断');
    assert.equal(api.workflowAbandonFrom, TIME_BASE + 50);
    assert.equal(api.workflowAbandonAt, TIME_BASE + 80);
    const replayRows = snapRows.concat([
      runStart(6, 'turn2-wf', 'wf2'), agentStart(7, 'turn2-wf', 1, 'n', 'c2'),
      turnEnd(8, 3, 'interrupted'), user(9, 'after')
    ]);
    api.handleFollowFrame(snapshot(replayRows));
    bg = api.trajectoryList.find(row => row.id === itemId('snap-bg'));
    const replayed = api.trajectoryList.find(row => row.id === itemId('turn2-wf'));
    assert.equal(bg.workflow.status, 'running', '重叠快照重播不得误伤旧后台工作流');
    assert.equal(replayed.workflow.status, 'interrupted');
    assert.equal(api.workflowTurnBoundaryAt, TIME_BASE + 80);
    assert.equal(api.workflowAbandonFrom, TIME_BASE + 50);
    assert.equal(api.workflowAbandonAt, TIME_BASE + 80);
  }
  {
    // 补页交叠：尾快照先只看到中断轮次，随后旧页带来更早的 turn/end，须收紧下界避免误伤旧工作流。
    const api = liveFixture();
    api.handleFollowFrame(snapshot([
      user(5, 'tail'), runStart(6, 'late-turn', 'wf2'), agentStart(7, 'late-turn', 1, 'm', 'c'),
      turnEnd(8, 2, 'interrupted'), user(9, 'end')
    ]));
    let tailWf = api.trajectoryList.find(row => row.id === itemId('late-turn'));
    assert.ok(tailWf);
    assert.equal(tailWf.workflow.status, 'interrupted');
    assert.equal(api.workflowAbandonFrom, -1, '仅尾部快照时尚无更早轮次边界');
    assert.equal(api.workflowAbandonAt, TIME_BASE + 80);
    assert.equal(api.acceptHistoryWindow([
      user(1, 'old'), runStart(2, 'older-bg', 'wf-old'), agentStart(3, 'older-bg', 1, 'm', 'c'),
      turnEnd(4, 1, 'completed')
    ], true, false, false), true);
    const older = api.trajectoryList.find(row => row.id === itemId('older-bg'));
    assert.ok(older);
    assert.equal(older.workflow.status, 'running', '旧页更早的 turn/end 必须收紧中断窗口下界，不得误伤旧后台工作流');
    tailWf = api.trajectoryList.find(row => row.id === itemId('late-turn'));
    assert.equal(tailWf.workflow.status, 'interrupted');
    assert.equal(api.workflowAbandonFrom, TIME_BASE + 40);
    assert.equal(api.workflowAbandonAt, TIME_BASE + 80);
  }
  {
    // subagent/catalog：真机 QA 载荷完整字段，仅从严格校验后的 childId 赋值，绝不回退 label。
    const catalog = (seq, data) => ev(seq, 'subagent/catalog', data);
    const qaCatalog = catalog(201, {
      version: 3, childId: 'session-child-qa-1', childCreatedAt: TIME_BASE + 5,
      mode: 'continuable', label: '审查子代理', name: 'reviewer'
    });
    const history = projectHistory([user(1, 'before'), qaCatalog, user(3, 'after')]);
    assert.equal(history.length, 3);
    assert.equal(history[1].kind, 'subagent');
    assert.equal(history[1].subagentChildId, 'session-child-qa-1');
    assert.equal(history[1].subagentName, '审查子代理');
    assert.equal(history[1].title, '审查子代理');
    assert.equal(plain(projectWireRecord(qaCatalog)).subagentChildId, 'session-child-qa-1');

    // label 即使形似合法 ID 也绝不作为 childId。
    const labelOnly = projectWireRecord(catalog(202, {
      version: 3, childCreatedAt: TIME_BASE + 6, mode: 'continuable',
      label: 'session-child-from-label', name: 'imp'
    }));
    assert.ok(labelOnly);
    assert.equal(labelOnly.subagentChildId, undefined, '缺 childId 时不得信任或回退 label');
    const fakeIdLabel = projectWireRecord(catalog(203, {
      version: 3, childId: 'child-real-id', childCreatedAt: TIME_BASE + 7, mode: 'continuable',
      label: 'child-fake-label', name: 'real'
    }));
    assert.equal(fakeIdLabel.subagentChildId, 'child-real-id', 'childId 与 label 不同必须取 childId');
    assert.equal(fakeIdLabel.subagentName, 'child-fake-label');

    // 严格 ID 校验：空串、空白/控制/不可见方向字符、超长及非字符串一律不赋值。
    const invalidIds = ['', ' ', 'bad id', 'bad\tid', 'bad\nid', 'bad\u0000id', 'bad\u007fid',
      'bad\u009fid', '\u200bchild', '\u202echild', '../escape', 'bad/id', 'bad\\id', 'bad%2fid',
      '<script>', 'x'.repeat(513), 42, null, { id: 'x' }];
    for (let i = 0; i < invalidIds.length; i++) {
      const item = projectWireRecord(catalog(210 + i, {
        version: 3, childId: invalidIds[i], childCreatedAt: TIME_BASE + 8, mode: 'continuable',
        label: 'label-valid', name: 'bad'
      }));
      assert.ok(item, '畸形 catalog childId 不得使目录条目消失');
      assert.equal(item.subagentChildId, undefined, '畸形 childId 不得赋值: ' + i);
    }
    const maxLen = projectWireRecord(catalog(230, {
      version: 3, childId: 'x'.repeat(512), childCreatedAt: TIME_BASE + 9, mode: 'continuable',
      label: 'max', name: 'max'
    }));
    assert.equal(maxLen.subagentChildId, 'x'.repeat(512), '512 边界长度合法 ID 可赋值');

    // descriptor 不产生独立条目也不设置 subagentChildId。
    const descriptor = ev(231, 'subagent/descriptor', {
      label: '审查子代理', agentModel: 'm', childId: 'sneaky-descriptor-child'
    });
    assert.equal(projectWireRecord(descriptor), undefined, 'descriptor 不产生独立条目');
    assert.equal(projectHistory([descriptor]).length, 0, 'descriptor 不得进入轨迹或携带 childId');

    // 合并：双向合并都保留已有 subagentChildId，空字段不得覆盖；跨页合并同样保留。
    const bare = api.makeItem(history[1].id, history[1].kind, history[1].at);
    bare.speaker = history[1].speaker;
    const preserved = mergeTrajectoryItem(bare, history[1]);
    assert.equal(preserved.subagentChildId, 'session-child-qa-1', 'next 携带时合并保留');
    const retained = mergeTrajectoryItem(history[1], bare);
    assert.equal(retained.subagentChildId, 'session-child-qa-1', 'previous 携带时合并保留');
    const joined = historyWithPrefix([bare], [history[1]]);
    assert.equal(joined.length, 1);
    assert.equal(joined[0].subagentChildId, 'session-child-qa-1', '跨页合并必须补齐/保留 subagentChildId');
    const replaced = historyWithPrefix([history[1]], [bare]);
    assert.equal(replaced.length, 1);
    assert.equal(replaced[0].subagentChildId, 'session-child-qa-1', '跨页旧值不得被空字段覆盖');
  }
}

await verify();

if (process.argv.includes('--self-test')) {
  const mutations = [
    ['runId validation removed', 'helper',
      "if (!validRunId(runId) || runId === undefined) {\n    return undefined;\n  }",
      "if (runId === undefined) {\n    return undefined;\n  }"],
    ['stop reason error mapped completed', 'helper',
      "if (reason === 'error') { return WORKFLOW_STATUS_FAILED; }",
      "if (reason === 'error') { return WORKFLOW_STATUS_COMPLETED; }"],
    ['member outcome cancelled mapped failed', 'helper',
      "if (outcome === 'cancelled') { return WORKFLOW_STATUS_CANCELLED; }",
      "if (outcome === 'cancelled') { return WORKFLOW_STATUS_FAILED; }"],
    ['terminal status regression allowed', 'helper',
      'if (previousRank > nextRank) {\n    return previous;\n  }',
      'if (previousRank > nextRank) {\n    return next;\n  }'],
    ['abandon overrides terminal', 'helper',
      "const abandoned: boolean = info.status === WORKFLOW_STATUS_RUNNING;",
      'const abandoned: boolean = true;'],
    ['member outcome not deduped', 'helper',
      'if (merged[j].seq === incoming.seq) {\n        at = j;\n        break;\n      }',
      'if (false) {\n        at = j;\n        break;\n      }'],
    ['merge overwrites name with empty patch', 'helper',
      'const name: string = next.name.length > 0 ? next.name : previous.name;',
      'const name: string = next.name;'],
    ['workflow enum value wrong', 'trajectory', "WORKFLOW = 'workflow'", "WORKFLOW = 'workflow-run'"],
    ['merge drops workflow anchor', 'trajectory',
      'if (previous.workflow !== undefined) {\n      merged.at = previous.at;\n    }',
      'if (false) {\n      merged.at = previous.at;\n    }'],
    ['merge skips workflow merge', 'trajectory',
      'if (previous.workflow !== undefined || next.workflow !== undefined) {\n    const mergedWorkflow',
      'if (false) {\n    const mergedWorkflow'],
    ['missing start displayed', 'hub',
      "if (recType === 'tool-workflow/run-start' && at === undefined) {",
      'if (at === undefined) {'],
    ['workflow events fall back to unknown row', 'hub',
      "if (eventType === 'tool-workflow/run-start' || eventType === 'tool-workflow/agent-start' ||\n    eventType === 'tool-workflow/agent-end' || eventType === 'tool-workflow/run-end') {\n    return undefined;\n  }",
      'if (false) {\n    return undefined;\n  }'],
    ['ordinary turn/end interrupts history workflow', 'hub',
      "if (wReason === 'interrupted' || wReason === 'forked') {\n        for (let k = 0; k < items.length; k++) {",
      'if (true) {\n        for (let k = 0; k < items.length; k++) {'],
    ['history boundary ignores completed turn', 'hub',
      'if (wEndTime !== undefined && Number.isFinite(wEndTime) && wEndTime > workflowBoundary) {\n        workflowBoundary = wEndTime;\n      }',
      'if (false) {\n        workflowBoundary = wEndTime;\n      }'],
    ['snapshot completed turn boundary ignored', 'hub',
      'if (at > boundary) {\n      if (abandoned) {\n        this.workflowAbandonFrom = boundary;\n        this.workflowAbandonAt = at;\n      }\n      this.workflowTurnBoundaryAt = at;',
      'if (at > boundary) {\n      if (abandoned) {\n        this.workflowAbandonFrom = boundary;\n        this.workflowAbandonAt = at;\n      } else {\n        this.workflowTurnBoundaryAt = boundary;\n        return;\n      }\n      this.workflowTurnBoundaryAt = at;'],
    ['older turn boundary does not tighten abandon window', 'hub',
      'if (at < abandonAt && at > abandonFrom) {\n      // 更早的 turn/end 收紧中断轮次下界，避免补载旧页时误伤前一轮后台工作流。\n      this.workflowAbandonFrom = at;\n    }',
      'if (false) {\n      this.workflowAbandonFrom = at;\n    }'],
    ['live ordinary turn/end interrupts workflow', 'hub',
      "if (wfReason === 'interrupted' || wfReason === 'forked') {\n          for (let i = 0; i < nextTrajectory.length; i++) {",
      'if (true) {\n          for (let i = 0; i < nextTrajectory.length; i++) {'],
    ['live missing-start update appended', 'hub',
      'if (nextInfo !== undefined) {\n              this.pendingWorkflows.set(wId, nextInfo);\n            }',
      'if (nextInfo !== undefined) {\n              const ghost: TrajectoryItem = makeItem(wId, TrajectoryKind.WORKFLOW, wTime);\n              ghost.workflow = nextInfo;\n              nextTrajectory.push(ghost);\n            }'],
    ['historyWithPrefix drops workflow merge', 'hub',
      'item.workflow !== undefined || previous.workflow !== undefined ||',
      'false ||'],
    ['pending workflow settle disabled', 'hub',
      "const patch: WorkflowInfo | undefined = pending.get(items[i].id);",
      'const patch: WorkflowInfo | undefined = undefined;'],
    ['accept window skips project pending map', 'hub',
      'const items: TrajectoryItem[] = projectHistory(records, this.pendingWorkflows);',
      'const items: TrajectoryItem[] = projectHistory(records);'],
    ['index drops workflow type export', 'index',
      "export type { WorkflowInfo, WorkflowMember, WorkflowPhaseGroup } from './model/Workflow';",
      "export type { WorkflowInfo } from './model/Workflow';"],
    ['panel drops open callback', 'panel',
      'this.onOpen(member.childId);',
      ''],
    ['panel drops childIds guard', 'panel',
      'return childId.length > 0 && this.childIds.indexOf(childId) >= 0;',
      'return true;'],
    ['panel resource key missing', 'res',
      '"name": "mobile_workflow_status_interrupted"',
      '"name": "mobile_workflow_status_gone"'],
    ['merge drops subagentChildId', 'trajectory',
      'if (next.subagentChildId !== undefined) {\n    merged.subagentChildId = next.subagentChildId;\n  } else if (previous.subagentChildId !== undefined) {\n    merged.subagentChildId = previous.subagentChildId;\n  }',
      'if (false) {\n    merged.subagentChildId = next.subagentChildId;\n  } else if (false) {\n    merged.subagentChildId = previous.subagentChildId;\n  }'],
    ['catalog childId validation bypassed', 'hub',
      "if (childId !== undefined && validSubagentChildId(childId)) {\n        item.subagentChildId = childId;\n      }",
      "if (childId !== undefined) {\n        item.subagentChildId = childId;\n      }"],
    ['catalog childId falls back to label', 'hub',
      "if (eventType === EVENT_SUBAGENT_CATALOG) {\n      const childId: string | undefined = getString(data, 'childId');",
      "if (eventType === EVENT_SUBAGENT_CATALOG) {\n      const childId: string | undefined = getString(data, 'label');"]
  ];
  for (const [name, target, from, to] of mutations) {
    const source = target === 'hub' ? hub : target === 'trajectory' ? trajectory
      : target === 'helper' ? workflow : target === 'index' ? entry
        : target === 'panel' ? panel : resJson;
    assert.ok(source.includes(from), 'mutation anchor missing: ' + name);
    const mutated = source.replace(from, to);
    assert.notEqual(mutated, source, 'mutation no-op: ' + name);
    const args = target === 'hub' ? [mutated, trajectory, workflow, entry, panel, resJson]
      : target === 'trajectory' ? [hub, mutated, workflow, entry, panel, resJson]
        : target === 'helper' ? [hub, trajectory, mutated, entry, panel, resJson]
          : target === 'index' ? [hub, trajectory, workflow, mutated, panel, resJson]
            : target === 'panel' ? [hub, trajectory, workflow, entry, mutated, resJson]
              : [hub, trajectory, workflow, entry, panel, mutated];
    await assert.rejects(async () => { await verify(...args); }, { name: 'AssertionError' }, name);
  }
  console.log(`workflow self-test ok (${mutations.length} mutations)`);
}
console.log('mobile workflow replay ok');