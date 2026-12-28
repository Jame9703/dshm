#!/usr/bin/env node
/**
 * 离线门禁：手机端 session-reference 注入的安全投影与合并。
 * 只读取仓库 ArkTS 源码并在 VM 中执行，不访问 dist、网络、设备或用户数据。
 * Usage: node tools/check-mobile-session-recall.mjs [--self-test]
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8').replace(/\r/g, '');
const hub = read('appstate/src/main/ets/store/SessionHub.ets');
const trajectory = read('appstate/src/main/ets/model/Trajectory.ets');
const shapes = read('dshcompat/src/main/ets/EventShape.ets');
const json = read('connection/src/main/ets/protocol/JsonValue.ets');

function extract(source, name) {
  const found = source.match(new RegExp('function ' + name + '\\([\\s\\S]*?^\\}', 'm'));
  assert.ok(found, '缺少函数 ' + name);
  return found[0];
}
function enumOf(source, name) {
  const block = source.match(new RegExp('export enum ' + name + ' \\{[\\s\\S]*?^\\}', 'm'));
  assert.ok(block, '缺少枚举 ' + name);
  return Object.fromEntries([...block[0].matchAll(/(\w+)\s*=\s*'([^']+)'/g)].map(m => [m[1], m[2]]));
}
const STUBS = {
  mergeQuestionReply: () => undefined,
  applyQuestionEvent: () => {},
  lateQuestionReply: () => undefined,
  isAuditEventType: () => false,
  isUserAuthoredEvent: type => type === 'user/message',
  isSystemAuthoredEvent: type => type === 'system/message',
  isConversationVisibleEvent: type => type !== 'system/message' && type !== 'command/run',
  classifyEventType: type => type === 'tool/call' || type === 'tool/result' ? 'tool'
    : (type === 'deliverables/presented' ? 'deliverable' : 'message'),
  familyKind: family => family
};

function compile(service, model) {
  const constants = ['DELIVERABLE_PATH_LIMIT', 'DELIVERABLE_DESC_LIMIT', 'DELIVERABLE_FILE_LIMIT',
    'DELIVERABLE_CALL_LIMIT', 'DELIVERABLE_UNSAFE_CHARS', 'DELIVERABLE_DESC_UNSAFE']
    .map(name => {
      const found = service.match(new RegExp('const ' + name + ': [^=]+ =[\\s\\S]*?;\\n'));
      assert.ok(found, '缺少常量 ' + name);
      return found[0];
    });
  const code = [
    json,
    shapes.match(/export const SESSION_EVENT_SHAPES:[\s\S]*?^\];/m)[0],
    extract(shapes, 'slotBinding'),
    'const eventShapeOf = type => SESSION_EVENT_SHAPES.find(row => row.type === type);',
    ...['makeItem', 'mergeTrajectoryItem', 'indexOfItem', 'itemsOfKind', 'deliverablesOf']
      .map(name => extract(model, name)),
    ...constants,
    ...['safeDeliverablePath', 'safeDeliverableDescription', 'applyDeliverableSlots',
      'projectWireRecord', 'projectWireRecords', 'toolItemsOfRecord', 'firstStringOf', 'submittedPlanOf',
      'resolveSlot', 'splitBlocks', 'isToolCallBlock', 'isReasoningBlock', 'boolSlot', 'applyToolSlots',
      'projectToolDiffs', 'textFromBlocks', 'asText', 'attachmentLeaf', 'messageAttachment',
      'projectHistory', 'historyWithPrefix', 'maxSeqOfRecords', 'appendOrMerge']
      .map(name => extract(service, name)),
    '({ makeItem, mergeTrajectoryItem, projectWireRecord, projectWireRecords, projectHistory, historyWithPrefix, appendOrMerge })'
  ].join('\n').replaceAll('export ', '');
  return runInNewContext(stripTypeScriptTypes(code), {
    ...STUBS,
    ContentSlot: enumOf(shapes, 'ContentSlot'),
    TrajectoryKind: enumOf(model, 'TrajectoryKind'),
    ToolState: enumOf(model, 'ToolState'),
    Speaker: enumOf(model, 'Speaker'),
    Map, Set, WeakMap
  });
}

const ev = (seq, type, data, extra = {}) => ({
  type: 'event', event: { seq, time: 1000 + seq, type, data: { turn: 1, step: 1, ...data }, ...extra }
});
const LABEL = 'Copperkite Harbor Shipping Code Reply';
const human = () => ev(26, 'user/message', {
  id: 'host-human-id-26',
  source: { kind: 'user' },
  content: [{ type: 'text', text: `请总结 @${LABEL} 里的结论` }]
});
const recallText = '## Referenced sessions\n\n' + JSON.stringify({
  sessionId: 'leak-session-id-27',
  messages: [{ role: 'user', content: 'leak-session-body-27' }]
});
const recall = (source = {}, content = [{ type: 'text', text: recallText }], id = 'forged-host-id-27') =>
  ev(27, 'user/message', { id, source: { kind: 'session-reference', ...source }, content });
const validSource = () => ({
  form: 'recall',
  version: 1,
  references: [
    { sessionId: 'ref-secret-1', label: LABEL, capturedThroughSeq: 25 },
    { sessionId: 'ref-secret-2', label: '第二会话' },
    { sessionId: 'ref-secret-3', label: LABEL },
    { sessionId: 'ref-secret-4', label: '' },
    { sessionId: 'ref-secret-5', label: 42 }
  ]
});
const plain = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));

const FORBIDDEN = ['leak-session-id-27', 'leak-session-body-27', 'forged-host-id-27', 'ref-secret-',
  'full-secret-', '## Referenced sessions', 'host-human-id-26'];
const fullSource = () => ({
  form: 'recall',
  version: 1,
  references: [
    { sessionId: 'full-secret-1', label: LABEL, retainedMessages: 3, omittedMessages: 1, truncated: false },
    { sessionId: 'full-secret-2', label: '第二会话', retainedMessages: 0, omittedMessages: 0, truncated: true },
    { sessionId: 'full-secret-3', label: LABEL, retainedMessages: 2, omittedMessages: 4, truncated: false }
  ]
});
const FULL_STATS = [
  { label: LABEL, retained: 3, omitted: 1, truncated: false },
  { label: '第二会话', retained: 0, omitted: 0, truncated: true },
  { label: LABEL, retained: 2, omitted: 4, truncated: false }
];

function assertHidden(records, item, expectedLabels, expectedStats = undefined) {
  assert.equal(item.id, 'ev-27');
  assert.equal(item.kind, 'message');
  assert.equal(item.speaker, 'user');
  assert.equal(item.internal, true, '注入事件必须标记 internal');
  assert.equal(item.body, '');
  assert.equal(item.reasoning, '');
  assert.equal(item.userText, undefined);
  assert.equal(item.userAttachments, undefined);
  assert.equal(item.assistantImages, undefined);
  assert.equal(item.feedbackMessageId, undefined);
  assert.equal(item.toolName, '');
  assert.equal(item.toolOutput, '');
  assert.deepEqual(plain(item.sessionRecallLabels), expectedLabels);
  assert.deepEqual(plain(item.sessionRecallStats), expectedStats);
  assert.equal(item.humanPrompt, undefined);
  assert.equal(records.length, 1, '注入事件不得展开任何工具卡');
  const serialized = JSON.stringify(records);
  for (const marker of FORBIDDEN) {
    assert.ok(!serialized.includes(marker), '投影泄露敏感字段或正文: ' + marker);
  }
  assert.ok(!serialized.includes('"ev-tool-') && !serialized.includes('"ev-call-'));
}

function verifyProjection(api) {
  const { projectWireRecord, projectWireRecords, projectHistory, historyWithPrefix, appendOrMerge,
    mergeTrajectoryItem } = api;
  const humanRecord = human();
  const recallRecord = recall(validSource());

  const humanItem = projectWireRecord(humanRecord);
  assert.ok(humanItem);
  assert.equal(humanItem.id, 'ev-26');
  assert.equal(humanItem.internal, false);
  assert.equal(humanItem.humanPrompt, true, 'source.kind=user 必须标记 humanPrompt');
  assert.equal(humanItem.sessionRecallLabels, undefined);
  assert.match(humanItem.body, /Copperkite Harbor Shipping Code Reply/);
  assert.equal(projectWireRecords(humanRecord).length, 1);

  const recallRecords = projectWireRecords(recallRecord);
  const recallItem = recallRecords[0];
  assertHidden(recallRecords, recallItem, [LABEL, '第二会话']);
  assert.equal(recallItem.id, 'ev-27');
  assert.equal(projectWireRecord(recallRecord).internal, true);

  const items = projectHistory([humanRecord, recallRecord]);
  assert.deepEqual(plain(items.map(item => item.id)), ['ev-26', 'ev-27']);
  assert.equal(items[0].humanPrompt, true);
  assert.equal(items[0].internal, false);
  assert.equal(items[0].sessionRecallLabels, undefined);
  assertHidden([projectWireRecord(recallRecord)], items[1], [LABEL, '第二会话']);
  assert.equal(items[1].humanPrompt, undefined);
  assert.deepEqual(items[0].body, `请总结 @${LABEL} 里的结论`);

  const older = projectHistory([humanRecord]);
  const live = projectHistory([recallRecord]);
  const joined = historyWithPrefix(older, live);
  assert.deepEqual(plain(joined.map(item => item.id)), ['ev-26', 'ev-27']);
  assert.equal(joined[0].humanPrompt, true);
  assert.deepEqual(plain(joined[1].sessionRecallLabels), [LABEL, '第二会话']);
  assert.equal(joined[1].internal, true);

  const overlap = historyWithPrefix(projectHistory([humanRecord, recallRecord]), projectHistory([recallRecord]));
  assert.deepEqual(plain(overlap.map(item => item.id)), ['ev-26', 'ev-27']);
  assert.equal(overlap[0].humanPrompt, true);
  assert.deepEqual(plain(overlap[1].sessionRecallLabels), [LABEL, '第二会话']);
  assert.equal(overlap[1].body, '');

  const appended = [];
  appendOrMerge(appended, projectWireRecord(humanRecord));
  appendOrMerge(appended, projectWireRecord(recallRecord));
  appendOrMerge(appended, projectWireRecord(recallRecord));
  assert.deepEqual(plain(appended.map(item => item.id)), ['ev-26', 'ev-27']);
  assert.equal(appended[0].humanPrompt, true);
  assert.equal(appended[1].body, '');
  assert.deepEqual(plain(appended[1].sessionRecallLabels), [LABEL, '第二会话']);

  const mergedPrompt = mergeTrajectoryItem(humanItem, projectWireRecord(humanRecord));
  assert.equal(mergedPrompt.humanPrompt, true);
  const mergedRecall = mergeTrajectoryItem(recallItem, projectWireRecord(recallRecord));
  assert.equal(mergedRecall.internal, true);
  assert.equal(mergedRecall.body, '');
  assert.deepEqual(plain(mergedRecall.sessionRecallLabels), [LABEL, '第二会话']);
  mergedRecall.sessionRecallLabels.push('mutated');
  assert.deepEqual(plain(projectWireRecord(recallRecord).sessionRecallLabels), [LABEL, '第二会话'],
    '合并结果不得与源标签数组共享可变引用');

  const statsRecord = recall(fullSource());
  const statsItem = projectWireRecord(statsRecord);
  assertHidden([statsItem], statsItem, [LABEL, '第二会话'], FULL_STATS);
  assert.equal(projectWireRecord(statsRecord).internal, true);
  const joinedStats = historyWithPrefix(projectHistory([humanRecord]), projectHistory([statsRecord]));
  assert.deepEqual(plain(joinedStats[1].sessionRecallStats), FULL_STATS);
  const mergedFromPrev = mergeTrajectoryItem(statsItem, projectWireRecord(recallRecord));
  assert.deepEqual(plain(mergedFromPrev.sessionRecallStats), FULL_STATS, '合并保留前一条统计');
  const mergedFromNext = mergeTrajectoryItem(projectWireRecord(recallRecord), statsItem);
  assert.deepEqual(plain(mergedFromNext.sessionRecallStats), FULL_STATS, '合并保留后一条统计');
  assert.notEqual(mergedFromNext.sessionRecallStats, statsItem.sessionRecallStats);
  mergedFromNext.sessionRecallStats[0].label = 'mutated-label';
  mergedFromNext.sessionRecallStats.push({ label: 'mutated', retained: 0, omitted: 0, truncated: false });
  assert.deepEqual(plain(projectWireRecord(statsRecord).sessionRecallStats), FULL_STATS,
    '合并结果不得与源统计数组及元素共享可变引用');

  const labelOnlyStats = recall({ form: 'recall', version: 1, references: [
    { label: 'Alpha', retainedMessages: 2, omittedMessages: 1, truncated: false },
    { label: 'Beta' }
  ] });
  const labelOnlyItem = projectWireRecord(labelOnlyStats);
  assert.equal(labelOnlyItem.sessionRecallStats, undefined, '任一引用统计缺失则不显示任何统计');
  assert.deepEqual(plain(labelOnlyItem.sessionRecallLabels), ['Alpha', 'Beta'], '统计畸形不影响原标签投影');
  const malformedStats = [
    recall({ form: 'recall', version: 1, references: [
      { label: 'Alpha', retainedMessages: 2, omittedMessages: 1 }
    ] }),
    recall({ form: 'recall', version: 1, references: [
      { label: 'Alpha', retainedMessages: 2, omittedMessages: 1, truncated: 'false' }
    ] }),
    recall({ form: 'recall', version: 1, references: [
      { label: 'Alpha', retainedMessages: '2', omittedMessages: 1, truncated: false }
    ] }),
    recall({ form: 'recall', version: 1, references: [
      { label: 'Alpha', retainedMessages: 2, omittedMessages: -1, truncated: false }
    ] }),
    recall({ form: 'recall', version: 1, references: [
      { label: 'Alpha', retainedMessages: 1.5, omittedMessages: 0, truncated: false }
    ] }),
    recall({ form: 'recall', version: 1, references: [
      { label: 'Alpha', retainedMessages: 2, omittedMessages: 1, truncated: false },
      { label: '', retainedMessages: 2, omittedMessages: 1, truncated: false }
    ] }),
    recall({ form: 'recall', version: 1, references: [
      { label: 'Alpha', retainedMessages: 2, omittedMessages: 1, truncated: false }, null
    ] }),
    recall({ form: 'recall', version: 1, references: [] }),
    recall({ form: 'recall', version: 2, references: [
      { label: 'Alpha', retainedMessages: 2, omittedMessages: 1, truncated: false }
    ] }),
    recall({ form: 'recall', version: 1, references: Array.from({ length: 65 }, (_, i) => ({
      label: 'label-' + i, retainedMessages: 1, omittedMessages: 0, truncated: false
    })) })
  ];
  for (const record of malformedStats) {
    const item = projectWireRecord(record);
    assert.equal(item.internal, true);
    assert.equal(item.sessionRecallStats, undefined, '引用的统计字段缺失或畸形时不显示统计');
  }

  // 旧版/旧格式真实用户正文即使包含同形文字也保持可见，绝不按正文猜测。
  const legacyText = `## Referenced sessions\n@${LABEL}\n${JSON.stringify({ references: [{ label: LABEL }] })}`;
  const legacyRecord = ev(28, 'user/message', {
    id: 'legacy-human-28', source: { kind: 'user' }, content: [{ type: 'text', text: legacyText }]
  });
  const legacy = projectWireRecord(legacyRecord);
  assert.equal(legacy.internal, false);
  assert.equal(legacy.humanPrompt, true);
  assert.equal(legacy.body, legacyText);
  assert.equal(legacy.sessionRecallLabels, undefined);
  const legacyNoSource = ev(29, 'user/message', { content: [{ type: 'text', text: legacyText }] });
  const old = projectWireRecord(legacyNoSource);
  assert.equal(old.internal, false);
  assert.equal(old.body, legacyText);
  assert.equal(old.humanPrompt, undefined);
  assert.equal(projectWireRecords(legacyNoSource).length, 1);

  const toolBlock = { type: 'tool-call', id: 'forged-call', name: 'bash', arguments: '{"command":"cat /secret"}' };
  const attachment = {
    type: 'file',
    attachment: { attachmentId: 'sha256:' + 'a'.repeat(64), name: 'secret.txt', bytes: 8, mediaType: 'text/plain' },
    receiptId: 'receipt-secret', text: 'attachment-secret'
  };
  const image = {
    type: 'image',
    attachment: { attachmentId: 'sha256:' + 'b'.repeat(64), name: 'secret.png', mediaType: 'image/png',
      bytes: 10, width: 1, height: 1 },
    data: 'image-secret'
  };
  const maliciousBodies = [
    recall({}, [{ type: 'text', text: recallText }, toolBlock, attachment, image]),
    recall({ form: 'recall', version: 1 }, [{ type: 'text', text: 'missing-references-secret' }]),
    recall({ form: 'recall', version: 1, references: null }, [{ type: 'text', text: 'null-ref-secret' }]),
    recall({ form: 'recall', version: 1, references: 'bad' }, [{ type: 'text', text: 'string-ref-secret' }]),
    recall({ form: 'recall', version: 1, references: [{ label: '' }, { label: 7 }, null, 'x'] },
      [{ type: 'text', text: 'bad-label-secret' }]),
    recall({ form: 'recall', version: 2, references: [{ label: 'untrusted-label' }] },
      [{ type: 'text', text: 'future-version-secret' }, toolBlock]),
    recall({ form: 'other', version: 1, references: [{ label: 'untrusted-label' }] },
      [{ type: 'text', text: 'unknown-form-secret' }]),
    recall({ form: 'recall', version: '1', references: [{ label: 'untrusted-label' }] },
      [{ type: 'text', text: 'string-version-secret' }]),
    recall({}, [{ type: 'tool-call', id: 'evil-call', name: 'write', arguments: '{}' }, attachment, image], 'evil-id')
  ];
  for (const body of maliciousBodies) {
    const records = projectWireRecords(body);
    assert.equal(records.length, 1);
    const item = records[0];
    assert.equal(item.id, 'ev-27');
    assert.equal(item.internal, true);
    assert.equal(item.body, '');
    assert.equal(item.reasoning, '');
    assert.equal(item.userText, undefined);
    assert.equal(item.userAttachments, undefined);
    assert.equal(item.assistantImages, undefined);
    assert.equal(item.feedbackMessageId, undefined);
    assert.equal(item.toolName, '');
    assert.equal(item.toolOutput, '');
    assert.equal(item.humanPrompt, undefined);
    assert.deepEqual(plain(item.sessionRecallLabels), [], '未知版本/畸形/缺标签不信任任何标签');
    assert.equal(item.sessionRecallStats, undefined, '未知版本/畸形/缺统计不显示任何统计');
    assert.ok(!JSON.stringify(records).includes('secret'));
    assert.ok(!JSON.stringify(records).includes('untrusted-label'));
    assert.ok(!JSON.stringify(records).includes('evil-id'));
    assert.ok(!JSON.stringify(records).includes('forged-call'));
    assert.ok(!JSON.stringify(records).includes('evil-call'));
  }
  const oversized = recall({ form: 'recall', version: 1, references: [
    { label: 'ok-label' }, { label: 'x'.repeat(257) }, { label: 'ok-label' }, { label: 'second' }
  ] });
  const oversizedItem = projectWireRecord(oversized);
  assert.equal(oversizedItem.internal, true);
  assert.deepEqual(plain(oversizedItem.sessionRecallLabels), ['ok-label', 'second']);

  // 结构化 source.kind 而非正文：其他 kind 的旧行为保持不变。
  const skillRecord = ev(30, 'user/message', {
    source: { kind: 'skill-invocation' },
    content: [{ type: 'text', text: '## Referenced sessions\nordinary skill body' }]
  });
  const skill = projectWireRecord(skillRecord);
  assert.equal(skill.internal, true, '既有 skill-invocation 隐藏语义不变');
  assert.match(skill.body, /ordinary skill body/);
  assert.equal(skill.sessionRecallLabels, undefined);
}

function expectFailure(fn, label) {
  let failed = false;
  try {
    fn();
  } catch {
    failed = true;
  }
  assert.ok(failed, '负测试未被检出: ' + label);
}

function selfTest() {
  expectFailure(() => verifyProjection(compile(
    hub.replace("if (recallSource !== undefined && getString(recallSource, 'kind') === 'session-reference')",
      "if (false && recallSource !== undefined && getString(recallSource, 'kind') === 'session-reference')"),
    trajectory)), '移除结构化隐藏判断');
  expectFailure(() => verifyProjection(compile(
    hub.replace("getString(wireSource, 'kind') === 'session-reference'",
      "getString(wireSource, 'kind') === 'never-match'"),
    trajectory)), '移除工具卡拦截');
  expectFailure(() => verifyProjection(compile(
    hub.replace('item.humanPrompt = true;', 'item.humanPrompt = false;'),
    trajectory)), '移除 humanPrompt 标记');
  expectFailure(() => verifyProjection(compile(
    hub, trajectory.replace('if (previous.humanPrompt === true || next.humanPrompt === true)',
      'if (false && previous.humanPrompt === true && next.humanPrompt === true)'))), '移除 humanPrompt 合并');
  expectFailure(() => verifyProjection(compile(
    hub, trajectory.replace('merged.sessionRecallLabels = copiedLabels;', 'void copiedLabels;'))), '移除 sessionRecallLabels 合并');
  expectFailure(() => verifyProjection(compile(
    hub.replace('if (statsValid) {\n              recallItem.sessionRecallStats = stats;\n            }', 'void stats;'),
    trajectory)), '移除引用统计投影');
  expectFailure(() => verifyProjection(compile(
    hub.replace('if (references.length > 0 && references.length <= 64) {', 'if (false) {'),
    trajectory)), '移除引用统计全量校验门');
  expectFailure(() => verifyProjection(compile(
    hub.replace("omitted === undefined || !Number.isSafeInteger(omitted) || omitted < 0 ||\n                truncated === undefined)",
      'omitted === undefined || !Number.isSafeInteger(omitted) || omitted < 0)'),
    trajectory)), '移除 truncated 校验');
  expectFailure(() => verifyProjection(compile(
    hub, trajectory.replace('merged.sessionRecallStats = copiedStats;', 'void copiedStats;'))), '移除 sessionRecallStats 合并');
  console.log('self-test: 9 个注入式负例均已检出');
}

verifyProjection(compile(hub, trajectory));
if (process.argv.includes('--self-test')) selfTest();
console.log('检查通过：session-reference 按结构化 source 隐藏，不泄露正文/附件/工具，标签与引用统计投影/合并正常');