#!/usr/bin/env node
/**
 * Replay .52 question-reply projection (native ask_user_question, PTC dispatch and late
 * user-question-reply) through the real ArkTS projection and history merge.
 * Fixtures use the .52 shapes: tool/call JSON arguments, tool/result message.content/source,
 * PTC object arguments + subCallId + content/isError, and user-question-reply source/text.
 */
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
const same = (actual, expected) => assert.deepEqual(plain(actual), expected);

function extract(source, name) {
  const found = source.match(new RegExp('function ' + name + '\\([\\s\\S]*?^\\}', 'm'));
  assert.ok(found, 'missing function ' + name);
  return found[0];
}
function enumOf(source, name) {
  const block = source.match(new RegExp('export enum ' + name + ' \\{[\\s\\S]*?^\\}', 'm'))[0];
  return Object.fromEntries([...block.matchAll(/(\w+)\s*=\s*'([^']+)'/g)].map(m => [m[1], m[2]]));
}

function compile(service, trajectory, questionReply) {
  const code = [
    json,
    questionReply.replace(/^import .*$/gm, ''),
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
    ToolState: enumOf(trajectory, 'ToolState'), Speaker: enumOf(trajectory, 'Speaker'),
    Map, Set, WeakMap,
    isAuditEventType: () => false,
    isUserAuthoredEvent: type => type === 'user/message',
    isSystemAuthoredEvent: () => false,
    isConversationVisibleEvent: type => type === 'user/message' || type === 'assistant/message'
      || type === 'tool/call' || type === 'tool/result',
    classifyEventType: type => type === 'tool/call' || type === 'tool/result' ? 'tool' : 'message',
    familyKind: family => family
  });
}

async function verify(service, trajectory, questionReply) {
  const { projectWireRecord, projectHistory, historyWithPrefix,
    appendOrMerge, mergeTrajectoryItem: merge } = compile(service, trajectory, questionReply);
  const ev = (seq, type, data, extra = {}) => ({
    type: 'event', event: { seq, time: 1000 + seq, type, data, ...extra }
  });
  const frame = (type, data, seq = 1, extra = {}) => projectWireRecord(ev(seq, type, data, extra));
  const resultText = answers => JSON.stringify({ answers });
  const resultMessage = (callId, text, isError = false) => ({
    role: 'tool', source: { kind: 'tool', callId }, toolCallId: callId, isError,
    content: [{ type: 'text', text }]
  });

  // Real .52 ask_user_question arguments / answers (dsh-tool-ask-user schema).
  const questions = [
    { id: 'q1', header: '部署', question: '选择环境', options: [{ label: '预发' }, { label: '生产' }], multi_select: false },
    { id: 'q2', question: '补充说明' },
    { id: 'q3', header: '清理', question: '保留哪些数据？', options: [{ label: '日志' }, { label: '缓存' }], multi_select: true }
  ];
  const answers = [
    { id: 'q3', selected: ['日志', '缓存'] },
    { id: 'q1', selected: ['生产'], custom: '  灰度先发  ' },
    { id: 'q2', selected: [], custom: '   ' }
  ];
  const expected = [
    { id: 'q1', header: '部署', question: '选择环境', values: ['生产', '灰度先发'] },
    { id: 'q2', header: '', question: '补充说明', values: [] },
    { id: 'q3', header: '清理', question: '保留哪些数据？', values: ['日志', '缓存'] }
  ];
  const callId = 'call-ask-1';
  const callData = { name: 'ask_user_question', callId, arguments: JSON.stringify({ questions }) };
  const resultData = { message: resultMessage(callId, resultText(answers)) };
  const append = { surfaceOp: 'append' };

  // Native call has no reply until the append-surface result merges; both orders agree.
  const call = frame('tool/call', callData, 1);
  assert.equal(call.kind, 'tool');
  assert.equal(call.id, 'ev-call-' + callId);
  assert.equal(call.callId, callId);
  assert.equal(call.toolName, 'ask_user_question');
  assert.equal(call.toolState, 'running');
  assert.equal(call.questionReply, undefined);
  const result = frame('tool/result', resultData, 2, append);
  assert.equal(result.questionReply, undefined);
  for (const merged of [merge(call, result), merge(result, call)]) {
    assert.equal(merged.id, call.id);
    assert.equal(merged.toolName, 'ask_user_question');
    assert.equal(merged.toolState, 'success');
    assert.equal(merged.toolOutput, resultText(answers));
    same(merged.questionReply, expected);
  }
  const inOrder = projectHistory([ev(1, 'tool/call', callData), ev(2, 'tool/result', resultData, append)]);
  assert.equal(inOrder.length, 1);
  same(inOrder[0].questionReply, expected);
  const reversed = projectHistory([ev(2, 'tool/result', resultData, append), ev(1, 'tool/call', callData)]);
  assert.equal(reversed.length, 1);
  same(reversed[0].questionReply, expected);
  const duplicated = projectHistory([ev(1, 'tool/call', callData), ev(2, 'tool/result', resultData, append),
    ev(2, 'tool/result', resultData, append)]);
  assert.equal(duplicated.length, 1);
  assert.equal(duplicated[0].questionReply.length, 3);
  same(duplicated[0].questionReply, expected);

  // Pagination: call on older page, result in live window (and live call completed by older result).
  const paged = historyWithPrefix(projectHistory([ev(1, 'tool/call', callData)]),
    projectHistory([ev(2, 'tool/result', resultData, append)]));
  assert.equal(paged.length, 1);
  same(paged[0].questionReply, expected);
  const latePage = historyWithPrefix(projectHistory([ev(2, 'tool/result', resultData, append)]),
    projectHistory([ev(1, 'tool/call', callData)]));
  assert.equal(latePage.length, 1);
  same(latePage[0].questionReply, expected);
  const appended = [];
  appendOrMerge(appended, call);
  appendOrMerge(appended, result);
  assert.equal(appended.length, 1);
  same(appended[0].questionReply, expected);

  // Generic tool fallback: non-question tool JSON never becomes a reply.
  const bashCall = frame('tool/call', { name: 'bash', callId: 'call-bash', arguments: '{"command":"echo ok"}' }, 3);
  const bashResult = frame('tool/result', { message: resultMessage('call-bash', resultText(answers)) }, 4, append);
  const bashMerged = merge(bashCall, bashResult);
  assert.equal(bashMerged.toolName, 'bash');
  assert.equal(bashMerged.questionReply, undefined);

  // Plan-review questions are excluded and remain generic tools.
  const reviewQuestions = [{ id: 'approve', header: '计划待审', question: '是否执行计划？',
    intent: { kind: 'plan-review', approve: '同意执行' }, options: [{ label: '同意执行' }, { label: '拒绝' }] }];
  const reviewCall = frame('tool/call', { name: 'ask_user_question', callId: 'call-review',
    arguments: JSON.stringify({ questions: reviewQuestions }) }, 5);
  const reviewResult = frame('tool/result', { message: resultMessage('call-review',
    resultText([{ id: 'approve', selected: ['同意执行'] }])) }, 6, append);
  assert.equal(reviewCall.questionReply, undefined);
  assert.equal(merge(reviewCall, reviewResult).questionReply, undefined);

  // Error, pending, malformed, mismatched and non-append frames stay generic tools.
  const badResults = [
    { label: 'isError', data: { message: resultMessage(callId, resultText(answers), true) }, extra: append },
    { label: 'pending', data: { message: resultMessage(callId, JSON.stringify({ pending: true, callId })) }, extra: append },
    { label: 'malformed-json', data: { message: resultMessage(callId, '{"answers":') }, extra: append },
    { label: 'json-array', data: { message: resultMessage(callId, '[]') }, extra: append },
    { label: 'two-blocks', data: { message: { ...resultMessage(callId, resultText(answers)),
      content: [{ type: 'text', text: resultText(answers) }, { type: 'text', text: 'extra' }] } }, extra: append },
    { label: 'non-text-block', data: { message: { ...resultMessage(callId, resultText(answers)),
      content: [{ type: 'image', attachment: {} }] } }, extra: append },
    { label: 'fewer-answers', data: { message: resultMessage(callId, resultText(answers.slice(0, 2))) }, extra: append },
    { label: 'wrong-answer-id', data: { message: resultMessage(callId,
      resultText([{ id: 'q1', selected: ['生产'] }, { id: 'q2', selected: [] }, { id: 'q-other', selected: [] }])) }, extra: append },
    { label: 'duplicate-answer-id', data: { message: resultMessage(callId,
      resultText([{ id: 'q1', selected: ['生产'] }, { id: 'q1', selected: [] }, { id: 'q2', selected: [] }])) }, extra: append },
    { label: 'non-string-selected', data: { message: resultMessage(callId,
      resultText([{ id: 'q1', selected: [1] }, { id: 'q2', selected: [] }, { id: 'q3', selected: [] }])) }, extra: append },
    { label: 'non-string-custom', data: { message: resultMessage(callId,
      resultText([{ id: 'q1', selected: ['生产'], custom: 7 }, { id: 'q2', selected: [] }, { id: 'q3', selected: [] }])) }, extra: append },
    { label: 'missing-surface-op', data: { message: resultMessage(callId, resultText(answers)) }, extra: {} },
    { label: 'replace-surface-op', data: { message: resultMessage(callId, resultText(answers)) }, extra: { surfaceOp: 'replace' } }
  ];
  for (let i = 0; i < badResults.length; i++) {
    const row = badResults[i];
    const badResult = frame('tool/result', row.data, 20 + i, row.extra);
    assert.equal(badResult.questionReply, undefined, 'result frame ' + row.label);
    const merged = merge(call, badResult);
    assert.equal(merged.questionReply, undefined, 'merged ' + row.label);
    assert.equal(merged.toolName, 'ask_user_question', 'generic tool ' + row.label);
  }
  const badCalls = [
    { name: 'ask_user_question', callId: 'bad-missing', arguments: JSON.stringify({ questions: [{ id: 'a' }] }) },
    { name: 'ask_user_question', callId: 'bad-dup', arguments: JSON.stringify({ questions: [
      { id: 'a', question: 'A' }, { id: 'a', question: 'B' }] }) },
    { name: 'ask_user_question', callId: 'bad-empty', arguments: JSON.stringify({ questions: [] }) },
    { name: 'ask_user_question', callId: 'bad-json', arguments: '{"questions":' },
    { name: 'ask_user_question', callId: 'bad-array', arguments: '[]' },
    { name: 'ask_user_question', arguments: JSON.stringify({ questions }) }
  ];
  for (let i = 0; i < badCalls.length; i++) {
    const badCall = frame('tool/call', badCalls[i], 40 + i);
    const matching = frame('tool/result', { message: resultMessage(badCalls[i].callId ?? '',
      resultText(answers)) }, 50 + i, append);
    assert.equal(merge(badCall, matching).questionReply, undefined, 'bad call ' + i);
  }
  const wrongIdCall = frame('tool/call', { name: 'ask_user_question', callId: 'call-A',
    arguments: JSON.stringify({ questions }) }, 60);
  const wrongIdResult = frame('tool/result', { message: resultMessage('call-B', resultText(answers)) }, 61, append);
  assert.notEqual(wrongIdCall.id, wrongIdResult.id);
  assert.equal(merge(wrongIdCall, wrongIdResult).questionReply, undefined);

  // PTC ask_user_question: object arguments + subCallId; finish may arrive before start.
  const subCallId = 'parent-call:ptc:0';
  const ptcArgs = { questions };
  const startData = { rootCallId: 'parent-call', parentCallId: 'parent-call', subCallId,
    name: 'ask_user_question', arguments: ptcArgs };
  const finishData = { ...startData, isError: false, content: [{ type: 'text', text: resultText(answers) }] };
  const start = frame('tool/ptc-dispatch-start', startData, 70);
  assert.equal(start.kind, 'tool');
  assert.equal(start.id, 'ev-call-' + subCallId);
  assert.equal(start.callId, subCallId);
  assert.equal(start.toolName, 'ask_user_question');
  assert.equal(start.toolState, 'running');
  assert.equal(start.internal, false);
  assert.equal(start.questionReply, undefined);
  const finish = frame('tool/ptc-dispatch', finishData, 71);
  assert.equal(finish.id, start.id);
  assert.equal(finish.toolState, 'success');
  same(finish.questionReply, expected);
  same(merge(start, finish).questionReply, expected);
  same(merge(finish, start).questionReply, expected);
  for (const rows of [
    [ev(70, 'tool/ptc-dispatch-start', startData), ev(71, 'tool/ptc-dispatch', finishData)],
    [ev(70, 'tool/ptc-dispatch', finishData), ev(71, 'tool/ptc-dispatch-start', startData)]
  ]) {
    const items = projectHistory(rows);
    assert.equal(items.length, 1);
    assert.equal(items[0].id, start.id);
    assert.equal(items[0].toolState, 'success');
    same(items[0].questionReply, expected);
  }
  const ptcPaged = historyWithPrefix(projectHistory([ev(70, 'tool/ptc-dispatch-start', startData)]),
    projectHistory([ev(71, 'tool/ptc-dispatch', finishData)]));
  assert.equal(ptcPaged.length, 1);
  same(ptcPaged[0].questionReply, expected);

  // PTC strictness: error frame, wrong subCallId, other tool name, plan review, and start-wins prompt.
  const ptcFailed = frame('tool/ptc-dispatch', { ...finishData, isError: true }, 72);
  assert.equal(ptcFailed.toolState, 'failed');
  assert.equal(ptcFailed.expanded, true);
  assert.equal(ptcFailed.questionReply, undefined);
  assert.equal(merge(start, ptcFailed).questionReply, undefined);
  const otherSub = frame('tool/ptc-dispatch', { ...finishData, subCallId: 'parent-call:ptc:1' }, 73);
  assert.notEqual(otherSub.id, start.id);
  assert.equal(merge(start, otherSub).questionReply, undefined);
  const otherPtc = frame('tool/ptc-dispatch', { ...finishData, name: 'bash' }, 74);
  assert.equal(otherPtc.kind, 'message');
  assert.equal(otherPtc.questionReply, undefined);
  const reviewStart = frame('tool/ptc-dispatch-start', { ...startData, subCallId: 'ptc-review',
    arguments: { questions: reviewQuestions } }, 75);
  const reviewFinish = frame('tool/ptc-dispatch', { ...finishData, subCallId: 'ptc-review',
    arguments: { questions: reviewQuestions } }, 76);
  assert.equal(merge(reviewStart, reviewFinish).questionReply, undefined);
  const badStart = frame('tool/ptc-dispatch-start', { ...startData, subCallId: 'ptc-start-invalid',
    arguments: { questions: [{ id: 'q1' }] } }, 77);
  const goodFinish = frame('tool/ptc-dispatch', { ...finishData, subCallId: 'ptc-start-invalid' }, 78);
  assert.equal(merge(badStart, goodFinish).questionReply, undefined,
    'start questions (even invalid) are authoritative over finish arguments');

  // Late user-question-reply: structured source + append surface only.
  const latePayload = { kind: 'answer_to_pending_question', tool: 'ask_user_question', callId,
    questions, answers };
  const lateText = JSON.stringify(latePayload);
  const lateMessage = (seq, overrides = {}, extra = append) => frame('user/message', {
    id: 'message-late-' + seq, source: { kind: 'user-question-reply', callId, outcome: 'answered' },
    content: [{ type: 'text', text: lateText }], ...overrides
  }, seq, extra);
  const late = lateMessage(80);
  assert.equal(late.kind, 'message');
  assert.equal(late.speaker, 'user');
  assert.equal(late.internal, false);
  assert.equal(late.body, lateText);
  same(late.questionReply, expected);
  const lateUnreadable = lateMessage(81, { content: [{ type: 'text', text: 'not json' }] });
  assert.equal(lateUnreadable.internal, false);
  same(lateUnreadable.questionReply, []);
  const lateEmptyQuestions = lateMessage(82, { content: [{ type: 'text', text: JSON.stringify({
    questions: 'bad', answers }) }] });
  same(lateEmptyQuestions.questionReply, []);
  const lateLatePairs = lateMessage(83, { content: [{ type: 'text', text: JSON.stringify({
    questions: [{ id: 'x', question: 'X' }, { id: 'y', question: 'Y' }, { id: 'z', header: 'Z', question: 'ZQ' }],
    answers: [{ id: 'z', selected: ['S'], custom: '  C  ' }, { id: 'x', selected: ['A', 1], custom: 9 },
      { id: 'x', selected: ['second'] }] }) }] });
  same(lateLatePairs.questionReply, [
    { id: 'x', header: '', question: 'X', values: ['A'] },
    { id: 'y', header: '', question: 'Y', values: [] },
    { id: 'z', header: 'Z', question: 'ZQ', values: ['S', 'C'] }
  ]);

  // Ordinary user JSON or non-answered/ non-append reply sources must not be claimed.
  const plainUser = frame('user/message', { id: 'plain-user',
    source: { kind: 'user', callId, outcome: 'answered' },
    content: [{ type: 'text', text: lateText }] }, 84, append);
  assert.equal(plainUser.questionReply, undefined);
  const noSource = frame('user/message', { id: 'no-source',
    content: [{ type: 'text', text: lateText }] }, 85, append);
  assert.equal(noSource.questionReply, undefined);
  const wrongOutcome = lateMessage(86, { source: { kind: 'user-question-reply', callId, outcome: 'cancelled' } });
  assert.equal(wrongOutcome.questionReply, undefined);
  const numericCallId = lateMessage(87, { source: { kind: 'user-question-reply', callId: 7, outcome: 'answered' } });
  assert.equal(numericCallId.questionReply, undefined);
  const noSurface = lateMessage(88, {}, {});
  assert.equal(noSurface.questionReply, undefined);
  const replaceSurface = lateMessage(89, {}, { surfaceOp: 'replace' });
  assert.equal(replaceSurface.questionReply, undefined);

  // Projection returns one primary item for every question event.
  const records = (seq, type, data, extra) => frame(type, data, seq, extra);
  for (const item of [
    records(90, 'tool/call', callData, {}),
    records(91, 'tool/ptc-dispatch-start', startData, {}),
    records(92, 'tool/ptc-dispatch', finishData, {})
  ]) {
    assert.equal(item.kind, 'tool');
    assert.equal(item.id.startsWith('ev-call-'), true);
  }
}

await verify(hub, model, replies);
if (process.argv.includes('--self-test')) {
  for (const [kind, code, before, after] of [
    ['replies', replies, 'getString(intent, \'kind\') === \'plan-review\'', 'false'],
    ['replies', replies, 'const custom: string = answer.custom.trim();', 'const custom: string = answer.custom;'],
    ['replies', replies, 'state.questions = raw === undefined ? null : qrQuestions(parseJson(raw));',
      'state.questions = null;'],
    ['replies', replies, 'getString(source, \'kind\') !== \'user-question-reply\'', 'getString(source, \'kind\') === \'never\'' ],
    ['replies', replies, 'getString(event, \'surfaceOp\') !== \'append\' || data === undefined',
      'getString(event, \'surfaceOp\') !== \'replace\' || data === undefined'],
    ['replies', replies, 'prompt = b.promptSeq < a.promptSeq ? b : a;', 'prompt = b;'],
    ['replies', replies, 'return qrLatePairs(text);', 'return [];'],
    ['model', model, 'merged.questionReply = questionReply;', 'merged.questionReply = undefined;'],
    ['hub', hub, 'item.questionReply = lateReply;', 'item.questionReply = undefined;'],
    ['hub', hub, 'ptc.callId = subCallId;', 'ptc.callId = \'\';'],
    ['hub', hub, 'applyQuestionEvent(ptc, eventType, event, data, seq);', '']
  ]) {
    const mutant = code.replace(before, after);
    assert.notEqual(mutant, code, 'mutation not found: ' + before);
    await assert.rejects(
      () => verify(kind === 'hub' ? mutant : hub, kind === 'model' ? mutant : model,
        kind === 'replies' ? mutant : replies),
      assert.AssertionError, before);
  }
}
console.log('PASS questionReply: .52 native/PTC/late fixtures, paging/merge dedupe, negative frames, self-test');