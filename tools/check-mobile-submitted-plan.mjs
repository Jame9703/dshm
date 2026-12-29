#!/usr/bin/env node
/** Replay .52 submittedPlan projection through the real ArkTS trajectory projection and history merge. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const hub = read('appstate/src/main/ets/store/SessionHub.ets');
const model = read('appstate/src/main/ets/model/Trajectory.ets');
const replies = read('appstate/src/main/ets/model/QuestionReply.ets');
const shapes = read('dshcompat/src/main/ets/EventShape.ets');
const json = read('connection/src/main/ets/protocol/JsonValue.ets');
const plain = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));

function extract(source, name) {
  const found = source.match(new RegExp('function ' + name + '\\([\\s\\S]*?^\\}', 'm'));
  assert.ok(found, 'missing function ' + name);
  return found[0];
}
function enumOf(source, name) {
  const block = source.match(new RegExp('export enum ' + name + ' \\{[\\s\\S]*?^\\}', 'm'))[0];
  return Object.fromEntries([...block.matchAll(/(\w+)\s*=\s*'([^']+)'/g)].map(m => [m[1], m[2]]));
}

function compile(service, trajectory) {
  const code = [
    json, replies.replace(/^import .*$/gm, ''),
    shapes.match(/export const SESSION_EVENT_SHAPES:[\s\S]*?^\];/m)[0],
    extract(shapes, 'slotBinding'),
    'const eventShapeOf = type => SESSION_EVENT_SHAPES.find(row => row.type === type);',
    ...['makeItem', 'mergeTrajectoryItem', 'indexOfItem'].map(name => extract(trajectory, name)),
    ...['submittedPlanOf', 'projectWireRecord', 'projectWireRecords', 'toolItemsOfRecord', 'firstStringOf',
      'resolveSlot', 'splitBlocks', 'isToolCallBlock', 'isReasoningBlock', 'boolSlot', 'applyToolSlots',
      'projectToolDiffs', 'textFromBlocks', 'asText', 'attachmentLeaf', 'messageAttachment',
      'projectHistory', 'historyWithPrefix', 'maxSeqOfRecords', 'appendOrMerge'].map(name => extract(service, name)),
    '({ projectWireRecord, projectWireRecords, projectHistory, historyWithPrefix, appendOrMerge, mergeTrajectoryItem })'
  ].join('\n').replaceAll('export ', '');
  return runInNewContext(stripTypeScriptTypes(code), {
    ContentSlot: enumOf(shapes, 'ContentSlot'), TrajectoryKind: enumOf(trajectory, 'TrajectoryKind'),
    ToolState: enumOf(trajectory, 'ToolState'), Speaker: enumOf(trajectory, 'Speaker'), Map,
    isAuditEventType: () => false,
    isUserAuthoredEvent: type => type === 'user/message',
    isSystemAuthoredEvent: () => false,
    isConversationVisibleEvent: type => type === 'user/message' || type === 'assistant/message'
      || type === 'tool/call' || type === 'tool/result',
    classifyEventType: type => type === 'tool/call' || type === 'tool/result' ? 'tool' : 'message',
    familyKind: family => family
  });
}

async function verify(service, trajectory) {
  const { projectWireRecord, projectWireRecords, projectHistory, historyWithPrefix,
    appendOrMerge, mergeTrajectoryItem: merge } = compile(service, trajectory);
  const ev = (seq, type, data, extra = {}) => ({
    type: 'event', event: { seq, time: 1000 + seq, type, data, ...extra }
  });
  const frame = (type, data, seq = 1) => projectWireRecord(ev(seq, type, data));
  const planMd = '# 发布计划\n\n- 检查\n- 上线';
  const callId = 'call-plan-1';

  // Native tool/call: string JSON arguments, callId retained, parsed once into item fields.
  const callData = { name: 'exit_plan_mode', callId, arguments: JSON.stringify({ plan: planMd, note: 'x' }) };
  const call = frame('tool/call', callData);
  assert.equal(call.kind, 'tool');
  assert.equal(call.id, 'ev-call-' + callId);
  assert.equal(call.callId, callId);
  assert.equal(call.toolName, 'exit_plan_mode');
  assert.equal(call.toolState, 'running');
  assert.equal(call.submittedPlanTitle, '发布计划');
  assert.equal(call.submittedPlanMarkdown, planMd);
  assert.equal(call.toolOutput, '');
  assert.equal(frame('tool/call', {...callData, turn:7}).artifactTurn, 7);
  assert.equal(frame('tool/call', {...callData, turn:-1}).artifactTurn, undefined);
  assert.equal(frame('assistant/message', {turn:7,message:{role:'assistant',content:[{type:'text',text:'ok'}]}}).artifactTurn,7);

  // Leading/trailing whitespace trims only for finding the top-level heading; markdown stays verbatim.
  const spaced = frame('tool/call', { name: 'exit_plan_mode', callId: 'call-space',
    arguments: JSON.stringify({ plan: '\n  # 顶级标题\n正文' }), }, 2);
  assert.equal(spaced.submittedPlanTitle, '顶级标题');
  assert.equal(spaced.submittedPlanMarkdown, '\n  # 顶级标题\n正文');
  const newlineAfterHash = frame('tool/call', { name: 'exit_plan_mode', callId: 'call-newline',
    arguments: JSON.stringify({ plan: '#\n换行标题\n正文' }) }, 3);
  assert.equal(newlineAfterHash.submittedPlanTitle, '换行标题');
  const subheadingAndText = frame('tool/call', { name: 'exit_plan_mode', callId: 'call-subheading',
    arguments: JSON.stringify({ plan: '# 主标题\n\n## 子标题' }) }, 4);
  assert.equal(subheadingAndText.submittedPlanTitle, '主标题');
  assert.equal(subheadingAndText.submittedPlanMarkdown, '# 主标题\n\n## 子标题');

  // tool/result merges into the same card in either arrival order.
  const result = frame('tool/result', {
    message: { role: 'tool', source: { kind: 'tool', callId }, toolCallId: callId, isError: false,
      content: [{ type: 'text', text: 'approved' }] }
  }, 5);
  for (const merged of [merge(call, result), merge(result, call)]) {
    assert.equal(merged.id, call.id);
    assert.equal(merged.callId, callId);
    assert.equal(merged.toolName, 'exit_plan_mode');
    assert.equal(merged.toolState, 'success');
    assert.equal(merged.toolOutput, 'approved');
    assert.equal(merged.submittedPlanTitle, '发布计划');
    assert.equal(merged.submittedPlanMarkdown, planMd);
  }

  // History pagination: call on an older page, result in the live window.
  const older = projectHistory([ev(1, 'user/message', { content: [{ type: 'text', text: 'run plan' }] }),
    ev(2, 'tool/call', callData)]);
  const live = projectHistory([ev(3, 'tool/result', {
    message: { role: 'tool', source: { kind: 'tool', callId }, toolCallId: callId, isError: false,
      content: [{ type: 'text', text: 'approved' }] }
  })]);
  const paged = historyWithPrefix(older, live);
  const pagedPlans = paged.filter(item => item.submittedPlanTitle !== undefined);
  assert.equal(pagedPlans.length, 1);
  assert.equal(pagedPlans[0].id, 'ev-call-' + callId);
  assert.equal(pagedPlans[0].toolState, 'success');
  assert.equal(pagedPlans[0].submittedPlanTitle, '发布计划');
  assert.equal(pagedPlans[0].submittedPlanMarkdown, planMd);

  // PTC start/finish: object arguments + subCallId, same callId key, deduplicated to one card.
  const subCallId = 'parent-call:ptc:0';
  const ptcArgs = { plan: planMd, note: 'ptc' };
  const startData = { rootCallId: 'parent-call', parentCallId: 'parent-call', subCallId,
    name: 'exit_plan_mode', arguments: ptcArgs };
  const start = frame('tool/ptc-dispatch-start', startData, 10);
  assert.equal(start.kind, 'tool');
  assert.equal(start.id, 'ev-call-' + subCallId);
  assert.equal(start.callId, subCallId);
  assert.equal(start.toolName, 'exit_plan_mode');
  assert.equal(start.toolState, 'running');
  assert.equal(start.internal, false);
  assert.equal(start.submittedPlanTitle, '发布计划');
  assert.equal(start.submittedPlanMarkdown, planMd);
  assert.deepEqual(JSON.parse(start.toolArgs), ptcArgs);

  const finishData = { ...startData, isError: false, content: [{ type: 'text', text: 'accepted' }] };
  const finish = frame('tool/ptc-dispatch', finishData, 11);
  assert.equal(finish.id, start.id);
  assert.equal(finish.callId, subCallId);
  assert.equal(finish.toolName, 'exit_plan_mode');
  assert.equal(finish.toolState, 'success');
  assert.equal(finish.toolOutput, 'accepted');
  assert.equal(finish.submittedPlanTitle, '发布计划');
  assert.equal(finish.submittedPlanMarkdown, planMd);

  for (const rows of [
    [ev(10, 'tool/ptc-dispatch-start', startData), ev(11, 'tool/ptc-dispatch', finishData)],
    [ev(10, 'tool/ptc-dispatch', finishData), ev(11, 'tool/ptc-dispatch-start', startData)]
  ]) {
    const items = projectHistory(rows);
    const plans = items.filter(item => item.submittedPlanTitle !== undefined);
    assert.equal(plans.length, 1, 'PTC start and finish must collapse into one item');
    assert.equal(plans[0].id, 'ev-call-' + subCallId);
    assert.equal(plans[0].callId, subCallId);
    assert.equal(plans[0].toolState, 'success');
    assert.equal(plans[0].submittedPlanTitle, '发布计划');
    assert.equal(plans[0].submittedPlanMarkdown, planMd);
  }
  const appended = [];
  appendOrMerge(appended, start);
  appendOrMerge(appended, finish);
  assert.equal(appended.length, 1);
  assert.equal(appended[0].submittedPlanTitle, '发布计划');
  assert.equal(appended[0].toolState, 'success');

  const failedFinish = frame('tool/ptc-dispatch', { ...finishData, isError: true,
    content: [{ type: 'text', text: 'keep planning' }] }, 12);
  assert.equal(failedFinish.toolState, 'failed');
  assert.equal(failedFinish.expanded, true);
  assert.equal(failedFinish.submittedPlanTitle, '发布计划');
  const failedMerged = merge(start, failedFinish);
  assert.equal(failedMerged.toolState, 'failed');
  assert.equal(failedMerged.submittedPlanTitle, '发布计划');

  // PTC page split: start in older page, finish in live window still dedupes.
  const ptcOlder = projectHistory([ev(20, 'tool/ptc-dispatch-start', startData)]);
  const ptcLive = projectHistory([ev(21, 'tool/ptc-dispatch', finishData)]);
  const ptcJoined = historyWithPrefix(ptcOlder, ptcLive);
  assert.equal(ptcJoined.filter(item => item.submittedPlanTitle !== undefined).length, 1);
  assert.equal(ptcJoined.find(item => item.submittedPlanTitle !== undefined).toolState, 'success');

  // Existing non-plan tools are untouched, even if their arguments happen to contain a plan string.
  for (const name of ['bash', 'run_code', 'ask_user_question']) {
    const other = frame('tool/call', { name, callId: 'call-other',
      arguments: JSON.stringify({ plan: planMd }) }, 30);
    assert.equal(other.toolName, name);
    assert.equal(other.toolState, 'running');
    assert.equal(other.toolArgs, JSON.stringify({ plan: planMd }));
    assert.equal(other.submittedPlanTitle, undefined);
    assert.equal(other.submittedPlanMarkdown, undefined);
    assert.equal(other.id, 'ev-call-call-other');
  }
  const ptcOther = frame('tool/ptc-dispatch-start', { ...startData, name: 'ask_user_question' }, 31);
  assert.equal(ptcOther.submittedPlanTitle, undefined);
  assert.equal(ptcOther.submittedPlanMarkdown, undefined);
  assert.equal(ptcOther.questionReply, undefined);
  // .52 问答 PTC 已有独立工具卡投影，但仍绝不附带计划字段。
  assert.equal(ptcOther.toolName, 'ask_user_question');
  assert.equal(ptcOther.id, 'ev-call-' + subCallId);

  // Forged or malformed plan events are ignored and never throw.
  const badCalls = [
    { name: 'exit_plan_mode', arguments: JSON.stringify({ plan: planMd }) },
    { name: 'exit_plan_mode', callId: '', arguments: JSON.stringify({ plan: planMd }) },
    { name: 'exit_plan_mode', callId: 'bad-2', arguments: { plan: planMd } },
    { name: 'exit_plan_mode', callId: 'bad-3', arguments: '{"plan":' },
    { name: 'exit_plan_mode', callId: 'bad-4', arguments: 'null' },
    { name: 'exit_plan_mode', callId: 'bad-5', arguments: '["# x"]' },
    { name: 'exit_plan_mode', callId: 'bad-6', arguments: JSON.stringify({ plan: ['# x'] }) },
    { name: 'exit_plan_mode', callId: 'bad-7', arguments: JSON.stringify({ plan: '## 二级标题\n正文' }) },
    { name: 'exit_plan_mode', callId: 'bad-8', arguments: JSON.stringify({ plan: '没有标题' }) },
    { name: 'exit_plan_mode', callId: 'bad-9', arguments: JSON.stringify({ plan: '正文\n# 标题' }) },
    { name: 'exit_plan_mode', callId: 'bad-10', arguments: JSON.stringify({ plan: '#' }) },
    { name: 'exit_plan_mode', callId: 'bad-11', arguments: JSON.stringify({ plan: '' }) },
    { name: 'exit_plan_mode', callId: 'bad-12', arguments: '{}' }
  ];
  for (const data of badCalls) {
    const item = frame('tool/call', data, 40);
    assert.equal(item.submittedPlanTitle, undefined);
    assert.equal(item.submittedPlanMarkdown, undefined);
    assert.equal(item.kind, 'tool');
  }
  const badPtc = [
    { ...startData, subCallId: undefined },
    { ...startData, subCallId: '' },
    { ...startData, callId: 'parent-call:ptc:1', subCallId: undefined },
    { ...startData, arguments: JSON.stringify({ plan: planMd }) },
    { ...startData, arguments: ['# x'] },
    { ...startData, arguments: null },
    { ...startData, arguments: { plan: 42 } },
    { ...startData, arguments: { plan: '## 无顶级标题' } }
  ];
  for (const type of ['tool/ptc-dispatch-start', 'tool/ptc-dispatch']) {
    for (const data of badPtc) {
      const item = frame(type, data, 50);
      assert.equal(item.submittedPlanTitle, undefined);
      assert.equal(item.submittedPlanMarkdown, undefined);
      assert.notEqual(item.kind, 'tool');
    }
  }

  // An invalid forged finish must not overwrite or attach to the genuine start card.
  const forgedFinish = frame('tool/ptc-dispatch', {
    ...finishData, arguments: { plan: '## 篡改' }, isError: true, content: [{ type: 'text', text: 'forged' }]
  }, 60);
  assert.equal(forgedFinish.submittedPlanTitle, undefined);
  const mixed = projectHistory([ev(61, 'tool/ptc-dispatch-start', startData), ev(62, 'tool/ptc-dispatch', {
    ...finishData, arguments: { plan: '## 篡改' }, isError: true, content: [{ type: 'text', text: 'forged' }]
  })]);
  const genuine = mixed.filter(item => item.submittedPlanTitle !== undefined);
  assert.equal(genuine.length, 1);
  assert.equal(genuine[0].submittedPlanTitle, '发布计划');
  assert.equal(genuine[0].toolState, 'running');
  assert.equal(genuine[0].submittedPlanMarkdown, planMd);

  // Malformed native call merged with its result still has no plan and stays a normal tool.
  const badCall = frame('tool/call', { name: 'exit_plan_mode', callId: 'call-bad-result', arguments: '{"plan":' }, 70);
  const badResult = frame('tool/result', {
    message: { role: 'tool', source: { kind: 'tool', callId: 'call-bad-result' }, toolCallId: 'call-bad-result',
      isError: false, content: [{ type: 'text', text: 'done' }] }
  }, 71);
  const badMerged = merge(badCall, badResult);
  assert.equal(badMerged.toolName, 'exit_plan_mode');
  assert.equal(badMerged.toolState, 'success');
  assert.equal(badMerged.submittedPlanTitle, undefined);
  assert.equal(badMerged.submittedPlanMarkdown, undefined);

  // projectWireRecords still returns exactly one primary item for plan events.
  assert.equal(projectWireRecords(ev(80, 'tool/call', callData)).length, 1);
  assert.equal(projectWireRecords(ev(81, 'tool/ptc-dispatch-start', startData)).length, 1);
  assert.equal(projectWireRecords(ev(82, 'tool/ptc-dispatch', finishData)).length, 1);
  assert.equal(plain(call).callId, callId);
}

await verify(hub, model);
if (process.argv.includes('--self-test')) {
  for (const [code, before, after] of [
    [hub, 'args = parseJson(raw);', 'args = undefined;'],
    [hub, '? getString(data, \'callId\') : getString(data, \'subCallId\');',
      '? getString(data, \'callId\') : getString(data, \'callId\');'],
    [hub, 'const match: RegExpExecArray | null = /^#\\s+(\\S[^\\r\\n]*)/.exec(markdown.trim());',
      'const match: RegExpExecArray | null = /^#\\s*(.*)/.exec(markdown.trim());'],
    [hub, 'args = rawArgs;', 'args = undefined;'],
    [hub, 'ptc.callId = plan.callId;', 'ptc.callId = \'\';'],
    [hub, '`ev-call-${plan.callId}`', '`ev-ptc-${seq}`'],
    [hub, 'ptc.submittedPlanMarkdown = plan.markdown;', 'ptc.submittedPlanMarkdown = plan.title;'],
    [hub, 'item.submittedPlanMarkdown = plan.markdown;', 'item.submittedPlanMarkdown = plan.title;'],
    [hub, 'if (getBoolean(data, \'isError\') === true) {', 'if (false) {'],
    [model, 'merged.submittedPlanTitle = planTitle;', ''],
    [model, '? previous.submittedPlanMarkdown : next.submittedPlanMarkdown;',
      '? next.submittedPlanMarkdown : previous.submittedPlanMarkdown;']
  ]) {
    const mutant = code.replace(before, after);
    assert.notEqual(mutant, code, 'mutation not found: ' + before);
    await assert.rejects(() => verify(code === hub ? mutant : hub, code === model ? mutant : model),
      assert.AssertionError, before);
  }
}
console.log('PASS submittedPlan: native JSON, PTC start/finish dedupe, merge, history paging, forged events ignored');