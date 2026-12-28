#!/usr/bin/env node
/** 离线协议 VM 回放：.52 压缩 start/summary/checkpoint/end、分页去重与摘要读取校验；不访问 dist、网络或设备。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const hub = read('appstate/src/main/ets/store/SessionHub.ets');
const trajectory = read('appstate/src/main/ets/model/Trajectory.ets');
const entry = read('appstate/src/main/ets/Index.ets');
const compactPreview = read('phone/src/main/ets/mobile/MobileCompactPreview.ets');
const webIcon = read('phone/src/main/ets/mobile/WebUiIcon.ets');
const compaction = read('appstate/src/main/ets/model/Compaction.ets');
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
function glyphBranch(source, glyph) {
  const found = source.match(new RegExp('this\\.glyph\\s*===\\s*WebUiGlyph\\.' + glyph + '\\s*\\)\\s*\\{'));
  if (found === null) {
    return undefined;
  }
  const open = found.index + found[0].length - 1;
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === '{') {
      depth++;
    } else if (source[i] === '}') {
      depth--;
      if (depth === 0) {
        return source.slice(open + 1, i);
      }
    }
  }
  return undefined;
}
// 静态常量取自 .52 dsh-client-ui-primitives artwork.ts 第 83 行 api-outline regular；校验不读取 dist。
const API_OUTLINE_PATH = 'M2 3L7 8L2 13 M9 13H14';
const DELIVERABLE_CONSTS = ['DELIVERABLE_PATH_LIMIT', 'DELIVERABLE_DESC_LIMIT', 'DELIVERABLE_FILE_LIMIT',
  'DELIVERABLE_CALL_LIMIT', 'DELIVERABLE_UNSAFE_CHARS', 'DELIVERABLE_DESC_UNSAFE'];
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

function compileHistory(service, model) {
  const code = [
    json,
    shapes.match(/export const SESSION_EVENT_SHAPES:[\s\S]*?^\];/m)[0],
    extract(shapes, 'slotBinding'),
    'const eventShapeOf = type => SESSION_EVENT_SHAPES.find(row => row.type === type);',
    ...['makeItem', 'mergeTrajectoryItem', 'indexOfItem', 'itemsOfKind', 'deliverablesOf']
      .map(name => extract(model, name)),
    ...DELIVERABLE_CONSTS.map(name => extractConst(service, name)),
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
    ContentSlot: enumOf(shapes, 'ContentSlot'), TrajectoryKind: enumOf(model, 'TrajectoryKind'),
    ToolState: enumOf(model, 'ToolState'), Speaker: enumOf(model, 'Speaker'),
    Map, Set, WeakMap
  });
}

function compileLive(service, model) {
  assert.ok(compileHistory(service, model));
  const code = [
    json,
    shapes.match(/export const SESSION_EVENT_SHAPES:[\s\S]*?^\];/m)[0],
    extract(shapes, 'slotBinding'),
    'const eventShapeOf = type => SESSION_EVENT_SHAPES.find(row => row.type === type);',
    ...['makeItem', 'mergeTrajectoryItem', 'indexOfItem', 'itemsOfKind', 'deliverablesOf']
      .map(name => extract(model, name)),
    ...DELIVERABLE_CONSTS.map(name => extractConst(service, name)),
    ...['safeDeliverablePath', 'safeDeliverableDescription', 'applyDeliverableSlots',
      'projectWireRecord', 'projectWireRecords', 'toolItemsOfRecord', 'firstStringOf', 'submittedPlanOf',
      'resolveSlot', 'splitBlocks', 'isToolCallBlock', 'isReasoningBlock', 'boolSlot', 'applyToolSlots',
      'projectToolDiffs', 'textFromBlocks', 'asText', 'attachmentLeaf', 'messageAttachment',
      'projectHistory', 'historyWindowOf', 'historyWithPrefix', 'maxSeqOfRecords', 'appendOrMerge']
      .map(name => extract(service, name)),
    'class Hub {',
    extractMethod(service, 'acceptHistoryWindow'),
    extractMethod(service, 'handleFollowFrame'),
    extractMethod(service, 'noteWorkflowTurnEnd'),
    extractMethod(service, 'settleWorkflowItems'),
    '}',
    '({ Hub })'
  ].join('\n').replaceAll('export ', '');
  const api = runInNewContext(stripTypeScriptTypes(code), {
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
  return api.Hub;
}

function compileSummary(service, model, helper) {
  const code = [
    json,
    extract(helper, 'compactionSummaryEndpoint'),
    extract(helper, 'compactionSummaryText'),
    'class Hub {',
    extractMethod(service, 'readCompactionSummary'),
    '}',
    '({ Hub })'
  ].join('\n').replaceAll('export ', '');
  return runInNewContext(stripTypeScriptTypes(code), {
    TrajectoryKind: enumOf(model, 'TrajectoryKind'),
    Map, Set,
    followSessionAddress: sessionId => ({ kind: 'session', sessionId }),
    followSubagentAddress: (parentSessionId, childSessionId, mode) =>
      ({ kind: 'subagent', parentSessionId, childSessionId, mode }),
    sessionPageEndpoint: () => 'session/page',
    argsFor: (endpoint, body) => ({ endpoint, request: body })
  });
}

const ev = (seq, type, data, extra = {}) => ({
  type: 'event',
  event: { seq, time: 1700000000000 + seq, type, data, ...extra }
});
const user = (seq, text = 'u' + seq, source = { kind: 'user' }) => ev(seq, 'user/message', {
  role: 'user', content: [{ type: 'text', text }], source
});
const startData = (id, command) => command === undefined ? { compactionId: id, turn: 1 }
  : { compactionId: id, sourceCommandId: command, turn: null };
const summaryData = (id, command) => ({
  compactionId: id,
  ...(command === undefined ? {} : { sourceCommandId: command }),
  summary: [{ type: 'text', text: 'PRIVATE-SUMMARY-SECRET' }],
  shadowedSeqs: [2, 3, 4],
  shadowedTokenCount: 321,
  shadowedRange: { start: 2, end: 4 },
  provider: 'synthetic', model: 'synthetic'
});
const checkpoint = (seq, id, command, extra = {}) => ev(seq, 'user/message', {
  role: 'user',
  content: [{ type: 'text', text: 'PRIVATE-CHECKPOINT-SECRET' }],
  source: { kind: 'compact-checkpoint', compactionId: id,
    ...(command === undefined ? {} : { sourceCommandId: command }) }
}, { surfaceOp: { op: 'replace', startSeq: 2, endSeq: 4 }, ...extra });

function assertNoCompactionLeak(items) {
  for (const item of items) {
    assert.equal(item.body.includes('PRIVATE-SUMMARY-SECRET'), false, '摘要不得进入正文');
    assert.equal(item.body.includes('PRIVATE-CHECKPOINT-SECRET'), false, 'checkpoint 正文不得展示');
    assert.equal(item.reasoning.includes('PRIVATE-SUMMARY-SECRET'), false);
  }
}

async function verify(service = hub, model = trajectory, helper = compaction, index = entry,
  preview = compactPreview, icon = webIcon) {
  assert.match(index, /export type \{ CompactionInfo \} from '\.\/model\/Trajectory';/);
  assert.match(model, /export interface CompactionInfo \{[\s\S]*?id: string;[\s\S]*?status: string;[\s\S]*?manual: boolean;[\s\S]*?itemCount: number;[\s\S]*?tokenCount: number;[\s\S]*?summarySeq: number;[\s\S]*?\}/);
  assert.match(model, /COMPACTION = 'compaction'/);
  assert.match(model, /compaction\?: CompactionInfo;/);
  assert.doesNotMatch(extractMethod(service, 'readCompactionSummary'), /record\(|lastError|notify\(|appendOrMerge|saveCompaction/);

  // 图标回归：压缩条目对齐 .52 CompactionItem 的 api-outline regular，回退 LAYERS 必须检出。
  assert.match(preview, /WebUiIcon\(\{\s*glyph:\s*WebUiGlyph\.API_OUTLINE\b/,
    '压缩条目必须使用 WebUiGlyph.API_OUTLINE');
  assert.doesNotMatch(preview, /WebUiGlyph\.LAYERS/, '压缩条目不得回退 WebUiGlyph.LAYERS');
  const glyphEnum = icon.match(/export enum WebUiGlyph \{([\s\S]*?)\}/);
  assert.ok(glyphEnum !== null && /\bAPI_OUTLINE = 'api-outline'/.test(glyphEnum[1]),
    "WebUiGlyph 缺少 API_OUTLINE = 'api-outline'");
  const apiBranch = glyphBranch(icon, 'API_OUTLINE');
  assert.ok(apiBranch !== undefined, 'WebUiIcon 缺少 API_OUTLINE 渲染分支');
  const iconStrings = new Map();
  for (const found of icon.matchAll(/const\s+(\w+)\s*(?::\s*string\s*)?=\s*((?:'(?:[^'\\]|\\.)*'\s*\+?\s*)+);/g)) {
    iconStrings.set(found[1], [...found[2].matchAll(/'((?:[^'\\]|\\.)*)'/g)].map(part => part[1]).join(''));
  }
  const resolveCommand = raw => {
    const literal = raw.trim().match(/^'((?:[^'\\]|\\.)*)'$/);
    return literal !== null ? literal[1] : iconStrings.get(raw.trim());
  };
  const normalizePath = value => value.replace(/([A-Za-z])/g, ' $1 ').replace(/\s+/g, ' ').trim();
  const apiPaths = [...apiBranch.matchAll(/Path\(\)\.commands\(([^)]+)\)[^\n]*/g)];
  assert.ok(apiPaths.length === 1 || apiPaths.length === 2, 'API_OUTLINE 必须仅渲染原始两段路径');
  assert.equal(normalizePath(apiPaths.map(call => resolveCommand(call[1]) || '').join(' ')),
    normalizePath(API_OUTLINE_PATH), 'API_OUTLINE 必须保持 artwork.ts 第83行原始路径');
  for (const call of apiPaths) {
    assert.match(call[0], /\.fillOpacity\(0\)/, 'API_OUTLINE 应按 outline 无填充渲染');
    assert.match(call[0], /\.stroke\(this\.color\)/, 'API_OUTLINE 应使用当前颜色描边');
    assert.doesNotMatch(call[0], /\.fill\(/, 'API_OUTLINE regular 不得填充');
  }

  const { projectWireRecords, projectHistory, historyWithPrefix } = compileHistory(service, model);

  // 自动压缩成功：start -> summary -> replacement checkpoint -> end；摘要不进正文，checkpoint 不是用户气泡。
  const autoRows = [
    user(1, 'before'),
    ev(10, 'compaction/start', startData('cmp-auto')),
    ev(12, 'compaction/summary', summaryData('cmp-auto')),
    checkpoint(13, 'cmp-auto'),
    ev(14, 'compaction/end', { compactionId: 'cmp-auto', turn: 1 }),
    user(15, 'after')
  ];
  const auto = projectHistory(autoRows);
  assert.equal(auto.length, 3, 'start/summary/checkpoint/end 合并为单个压缩条目，checkpoint 不生成用户气泡');
  assert.equal(auto[0].body, 'before');
  assert.equal(auto[1].kind, 'compaction');
  assert.deepEqual(plain(auto[1].compaction), {
    id: 'cmp-auto', status: 'complete', manual: false, itemCount: 3, tokenCount: 321, summarySeq: 12
  });
  assert.equal(auto[1].body, '');
  assert.equal(auto[1].internal, true);
  assert.equal(auto[2].body, 'after');
  assertNoCompactionLeak(auto);

  // 成功节点落在 replacement checkpoint 的事件位置，而非早期 start 位置。
  const positioned = projectHistory([
    user(1, 'm1'),
    ev(2, 'compaction/start', startData('cmp-pos')),
    ev(3, 'compaction/summary', summaryData('cmp-pos')),
    user(4, 'm2'),
    checkpoint(5, 'cmp-pos'),
    user(6, 'm3')
  ]);
  assert.deepEqual(plain(positioned.map(item => item.body)), ['m1', 'm2', '', 'm3']);
  assert.equal(positioned[2].kind, 'compaction');
  assert.equal(positioned[2].compaction.status, 'complete');
  assert.equal(positioned[2].at, 1700000000005);
  assertNoCompactionLeak(positioned);

  // 未匹配 summary 单独不产生行；只有 summary+checkpoint 也能按 id 关联计数。
  assert.deepEqual(plain(projectHistory([ev(12, 'compaction/summary', summaryData('cmp-solo'))])), []);
  const checkpointOnly = projectHistory([
    ev(12, 'compaction/summary', summaryData('cmp-alt')),
    checkpoint(13, 'cmp-alt')
  ]);
  assert.equal(checkpointOnly.length, 1);
  assert.deepEqual(plain(checkpointOnly[0].compaction), {
    id: 'cmp-alt', status: 'complete', manual: false, itemCount: 3, tokenCount: 321, summarySeq: 12
  });

  // 手动压缩（sourceCommandId）与自动来源隔离。
  const manual = projectHistory([
    ev(20, 'compaction/start', startData('cmp-manual', 'cmd-7')),
    ev(21, 'compaction/summary', summaryData('cmp-manual', 'cmd-7')),
    checkpoint(22, 'cmp-manual', 'cmd-7'),
    ev(23, 'compaction/end', { compactionId: 'cmp-manual', sourceCommandId: 'cmd-7', turn: null })
  ]);
  assert.equal(manual.length, 1);
  assert.deepEqual(plain(manual[0].compaction), {
    id: 'cmp-manual', status: 'complete', manual: true, itemCount: 3, tokenCount: 321, summarySeq: 21
  });
  const splitSource = projectHistory([
    ev(30, 'compaction/start', startData('cmp-same')),
    ev(31, 'compaction/summary', summaryData('cmp-same', 'cmd-x')),
    checkpoint(32, 'cmp-same', 'cmd-x')
  ]);
  assert.equal(splitSource.length, 2, '同 id 不同来源不得合并');
  assert.equal(splitSource[0].compaction.status, 'running');
  assert.equal(splitSource[0].compaction.manual, false);
  assert.equal(splitSource[0].compaction.itemCount, -1);
  assert.equal(splitSource[1].compaction.status, 'complete');
  assert.equal(splitSource[1].compaction.manual, true);

  // start 不可永远 running：失败 end、无 checkpoint 的 end、轮次结束、checkpoint 后 end 不回退。
  const failed = projectHistory([
    ev(40, 'compaction/start', startData('cmp-fail')),
    ev(41, 'compaction/end', { compactionId: 'cmp-fail', turn: 1, error: 'boom' })
  ]);
  assert.equal(failed.length, 1);
  assert.deepEqual(plain(failed[0].compaction), {
    id: 'cmp-fail', status: 'failed', manual: false, itemCount: -1, tokenCount: -1, summarySeq: -1
  });
  const endedNoCheckpoint = projectHistory([
    ev(42, 'compaction/start', startData('cmp-end')),
    ev(43, 'compaction/end', { compactionId: 'cmp-end', turn: 1 })
  ]);
  assert.equal(endedNoCheckpoint[0].compaction.status, 'failed');
  assert.notEqual(endedNoCheckpoint[0].compaction.status, 'complete');
  const interrupted = projectHistory([
    ev(44, 'compaction/start', startData('cmp-int')),
    ev(45, 'compaction/summary', summaryData('cmp-int')),
    ev(46, 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  ]);
  assert.deepEqual(plain(interrupted[0].compaction), {
    id: 'cmp-int', status: 'interrupted', manual: false, itemCount: 3, tokenCount: 321, summarySeq: 45
  });
  const completeAfterEnd = projectHistory([
    checkpoint(50, 'cmp-stay'),
    ev(51, 'compaction/end', { compactionId: 'cmp-stay', turn: 1 })
  ]);
  assert.equal(completeAfterEnd[0].compaction.status, 'complete', 'checkpoint 成功后不得被 end 回退');
  const reversed = projectHistory([
    checkpoint(52, 'cmp-rev'),
    ev(53, 'compaction/start', startData('cmp-rev'))
  ]);
  assert.equal(reversed[0].compaction.status, 'complete', '乱序到达时 checkpoint 仍为成功');

  // 去重与重复事件合并。
  const repeated = projectHistory([
    ev(60, 'compaction/start', startData('cmp-dup')),
    ev(60, 'compaction/start', startData('cmp-dup')),
    ev(61, 'compaction/summary', summaryData('cmp-dup')),
    checkpoint(62, 'cmp-dup'),
    checkpoint(62, 'cmp-dup'),
    ev(63, 'compaction/end', { compactionId: 'cmp-dup', turn: 1 })
  ]);
  assert.equal(repeated.length, 1);
  assert.equal(repeated[0].compaction.status, 'complete');
  assert.equal(repeated[0].compaction.itemCount, 3);

  // 历史分页：跨页保留计数/摘要 seq、去重、消息位置。
  const olderPage = projectHistory([
    user(1, 'first'),
    ev(10, 'compaction/start', startData('cmp-page')),
    ev(12, 'compaction/summary', summaryData('cmp-page'))
  ]);
  const livePage = projectHistory([
    checkpoint(13, 'cmp-page'),
    ev(14, 'compaction/end', { compactionId: 'cmp-page', turn: 1 }),
    user(15, 'last')
  ]);
  const forward = historyWithPrefix(olderPage, livePage);
  assert.deepEqual(plain(forward.map(item => item.body)), ['first', '', 'last']);
  assert.deepEqual(plain(forward[1].compaction), {
    id: 'cmp-page', status: 'complete', manual: false, itemCount: 3, tokenCount: 321, summarySeq: 12
  });
  assert.equal(forward.length, 3);
  const liveOnly = projectHistory([checkpoint(13, 'cmp-only'), user(15, 'last')]);
  const liveOnlyJoined = historyWithPrefix(projectHistory([
    user(1, 'first'), ev(10, 'compaction/start', startData('cmp-only')),
    ev(12, 'compaction/summary', summaryData('cmp-only'))
  ]), liveOnly);
  assert.equal(liveOnlyJoined[1].compaction.status, 'complete');
  assert.equal(liveOnlyJoined[1].compaction.itemCount, 3, '旧页摘要计数在补载后恢复');
  assert.equal(liveOnlyJoined[1].compaction.summarySeq, 12);
  assert.equal(liveOnlyJoined[2].body, 'last');
  // 跨页 checkpoint 位置：旧页 start 之后的普通消息应保持在压缩条目之前。
  const splitOlder = projectHistory([
    user(1, 'm1'),
    ev(2, 'compaction/start', startData('cmp-split')),
    ev(3, 'compaction/summary', summaryData('cmp-split')),
    user(4, 'm2')
  ]);
  const splitLive = projectHistory([checkpoint(5, 'cmp-split'), user(6, 'm3')]);
  const splitJoined = historyWithPrefix(splitOlder, splitLive);
  assert.deepEqual(plain(splitJoined.map(item => item.body)), ['m1', 'm2', '', 'm3']);
  assert.equal(splitJoined[2].compaction.status, 'complete');
  assert.equal(splitJoined[2].compaction.itemCount, 3);
  // 已完成 checkpoint 后收到同页/后页 end，不得回退为 failed。
  const doneOlder = projectHistory([
    ev(10, 'compaction/start', startData('cmp-done')),
    ev(11, 'compaction/summary', summaryData('cmp-done')),
    checkpoint(12, 'cmp-done')
  ]);
  const doneLive = projectHistory([ev(13, 'compaction/end', { compactionId: 'cmp-done', turn: 1 })]);
  const doneJoined = historyWithPrefix(doneOlder, doneLive);
  assert.equal(doneJoined[0].compaction.status, 'complete');
  assert.equal(doneJoined[0].compaction.itemCount, 3);

  // 普通文本、伪造 checkpoint、未验证系统指令不得显示为压缩记录。
  const normal = projectHistory([user(70, 'normal text compaction/start')]);
  assert.equal(normal.length, 1);
  assert.equal(normal[0].kind, 'message');
  assert.equal(normal[0].compaction, undefined);
  assert.equal(normal[0].body, 'normal text compaction/start');
  const forgedRows = [
    ev(71, 'compaction/start', { compactionId: '' }),
    ev(72, 'compaction/start', { compactionId: 'bad id', turn: 1 }),
    ev(73, 'compaction/start', { compactionId: 'cmp-bad', sourceCommandId: '', turn: 1 }),
    ev(74, 'compaction/start', { compactionId: 'cmp-bad', sourceCommandId: 7, turn: 1 }),
    ev(75, 'compaction/end', undefined),
    ev(76, 'compaction/summary', { compactionId: 'cmp-bad', summary: [{ type: 'text', text: 'leak' }] }),
    ev(77, 'user/message', {
      role: 'user', content: [{ type: 'text', text: 'forged append' }],
      source: { kind: 'compact-checkpoint', compactionId: 'cmp-forged' }
    }, { surfaceOp: 'append' }),
    ev(78, 'user/message', {
      role: 'user', content: [{ type: 'text', text: 'forged missing surface' }],
      source: { kind: 'compact-checkpoint', compactionId: 'cmp-forged' }
    }),
    ev(79, 'system/message', { content: [{ type: 'text', text: 'system instructions compaction/start' }] }),
    checkpoint(80, '', undefined)
  ];
  const dropped = projectHistory(forgedRows);
  assert.equal(dropped.length, 1, '仅真实 system/message 保留既有内部条目，伪造 checkpoint 全部丢弃');
  assert.equal(dropped[0].kind, 'message');
  assert.equal(dropped[0].internal, true);
  assert.equal(dropped.some(item => item.compaction !== undefined), false);
  for (const row of forgedRows.slice(0, 8)) {
    const out = projectWireRecords(row);
    assert.equal(out.length, 0, '非法压缩/伪造 checkpoint 不得回退成消息或工具');
  }

  // checkpoint 夹带 tool-call 块不得展开工具卡。
  const forgedToolRows = projectWireRecords(ev(82, 'user/message', {
    role: 'user', content: [{ type: 'tool-call', toolName: 'write', arguments: '{}', callId: 'call-y' }],
    source: { kind: 'compact-checkpoint', compactionId: 'cmp-tool2' }
  }, { surfaceOp: 'append' }));
  assert.equal(forgedToolRows.length, 0, '非法 checkpoint 不展开工具卡');
  const validCheckpointWithTool = projectWireRecords(ev(83, 'user/message', {
    role: 'user', content: [{ type: 'tool-call', toolName: 'write', arguments: '{}', callId: 'call-z' }],
    source: { kind: 'compact-checkpoint', compactionId: 'cmp-tool3' }
  }, { surfaceOp: { op: 'replace' } }));
  assert.equal(validCheckpointWithTool.length, 1, '有效 checkpoint 只投影压缩条目，不展开夹带工具');
  assert.equal(validCheckpointWithTool[0].kind, 'compaction');

  // 协议 VM live 回放：snapshot 后的 summary/checkpoint 顺序、pending 计数、turn/end 中断与续接。
  const Hub = compileLive(service, model);
  function liveFixture() {
    const api = Object.assign(new Hub(), {
      selectedSessionId: 'S', followAwaitingSnapshot: true, followLastSeq: -1, followResyncs: 0,
      historyWindow: undefined, trajectoryList: [], visibleCompletedTurn: 0, running: false, turnSettling: false,
      pendingCompactionSummaries: new Map(), compactionTurnEndAt: -1,
      liveAssistant: { applySnapshot() {}, applyDurable() {}, reset() {} },
      activity: { history() {}, event() {} },
      record() {}, notify() {}, finishHistoryLoading() {}, applySessionProjections() {},
      requestFollowResync() {}, startRunWatch() {}, scheduleRunProbe() {},
      publishTurnNotice() {}, scheduleSessionRefresh() {}, noteUnknown() {}, captureRunStart() {}
    });
    return { api };
  }
  const snapshot = records => ({ type: 'snapshot', records, hasMore: false });
  const frame = event => ({ type: 'event', event });
  {
    const { api } = liveFixture();
    api.handleFollowFrame(snapshot([user(1, 'first')]));
    assert.equal(api.followLastSeq, 1);
    // start 在旧窗口之外：live summary 先暂存计数，checkpoint 到达后关联。
    api.handleFollowFrame(frame(ev(2, 'compaction/summary', summaryData('cmp-live')).event));
    assert.equal(api.trajectoryList.length, 1);
    api.handleFollowFrame(frame(checkpoint(3, 'cmp-live').event));
    const liveCompaction = api.trajectoryList.find(item => item.compaction !== undefined);
    assert.ok(liveCompaction, 'live checkpoint 生成压缩条目');
    assert.deepEqual(plain(liveCompaction.compaction), {
      id: 'cmp-live', status: 'complete', manual: false, itemCount: 3, tokenCount: 321, summarySeq: 2
    });
    api.handleFollowFrame(frame(ev(4, 'compaction/end', { compactionId: 'cmp-live', turn: 1 }).event));
    assert.equal(liveCompaction.compaction.status, 'complete');
  }
  {
    const { api } = liveFixture();
    api.handleFollowFrame(snapshot([user(1, 'first')]));
    api.handleFollowFrame(frame(ev(2, 'compaction/start', startData('cmp-live2')).event));
    let item = api.trajectoryList.find(row => row.compaction !== undefined);
    assert.ok(item);
    assert.equal(item.compaction.status, 'running');
    api.handleFollowFrame(frame(ev(3, 'turn/end', { turn: 1, reason: { kind: 'completed' } }).event));
    item = api.trajectoryList.find(row => row.compaction !== undefined);
    assert.equal(item.compaction.status, 'interrupted', 'live turn/end 必须关闭 running 压缩');
  }
  {
    const { api } = liveFixture();
    api.handleFollowFrame(snapshot([
      user(1, 'first'),
      ev(2, 'compaction/start', startData('cmp-live3')),
      ev(3, 'compaction/summary', summaryData('cmp-live3'))
    ]));
    api.handleFollowFrame(frame(checkpoint(4, 'cmp-live3').event));
    const item = api.trajectoryList.find(row => row.compaction !== undefined);
    assert.ok(item);
    assert.deepEqual(plain(item.compaction), {
      id: 'cmp-live3', status: 'complete', manual: false, itemCount: 3, tokenCount: 321, summarySeq: 3
    });
  }

  {
    const { api } = liveFixture();
    api.handleFollowFrame(snapshot([
      user(1, 'm1'),
      ev(2, 'compaction/start', startData('cmp-live4')),
      ev(3, 'compaction/summary', summaryData('cmp-live4')),
      user(4, 'm2')
    ]));
    api.handleFollowFrame(frame(checkpoint(5, 'cmp-live4').event));
    api.handleFollowFrame(frame(user(6, 'm3').event));
    assert.deepEqual(plain(api.trajectoryList.map(item => item.body)), ['m1', 'm2', '', 'm3']);
    assert.equal(api.trajectoryList[2].compaction.status, 'complete');
    assert.equal(api.trajectoryList[2].compaction.itemCount, 3);
  }
  {
    // 回归：先收 70..100（含 95 turn/end 与 98 新 running），再收 40..90（含 50 老 running、不含 turn/end）。
    // keepTail 合并必须用已保存 compactionTurnEndAt 关闭老 running，同时保持新 running。
    const { api } = liveFixture();
    const firstRows = [];
    for (let seq = 70; seq <= 100; seq++) {
      if (seq === 95) {
        firstRows.push(ev(95, 'turn/end', { turn: 1, reason: { kind: 'completed' } }));
      } else if (seq === 98) {
        firstRows.push(ev(98, 'compaction/start', startData('cmp-new')));
      } else {
        firstRows.push(ev(seq, 'turn/start', { turn: 1 }));
      }
    }
    api.handleFollowFrame(snapshot(firstRows));
    assert.equal(api.compactionTurnEndAt, 1700000000095);
    let newItem = api.trajectoryList.find(item => item.compaction !== undefined && item.compaction.id === 'cmp-new');
    assert.ok(newItem, '首窗保留 turn/end 之后的新压缩条目');
    assert.equal(newItem.compaction.status, 'running', '新 running 压缩不受旧 turn/end 影响');
    const olderRows = [];
    for (let seq = 40; seq <= 90; seq++) {
      if (seq === 50) {
        olderRows.push(ev(50, 'compaction/start', startData('cmp-old')));
      } else {
        olderRows.push(ev(seq, 'turn/start', { turn: 1 }));
      }
    }
    assert.equal(api.acceptHistoryWindow(olderRows, true, false, false), true);
    const oldItem = api.trajectoryList.find(item => item.compaction !== undefined && item.compaction.id === 'cmp-old');
    assert.ok(oldItem, 'keepTail 合并保留旧页压缩记录');
    assert.equal(oldItem.compaction.status, 'interrupted', 'keepTail 合并必须用已保存 compactionTurnEndAt 关闭老 running');
    newItem = api.trajectoryList.find(item => item.compaction !== undefined && item.compaction.id === 'cmp-new');
    assert.ok(newItem, 'keepTail 合并保留新压缩记录');
    assert.equal(newItem.compaction.status, 'running', 'keepTail 合并不得关闭 turn/end 之后的新 running');
    assert.equal(api.historyWindow.first, 40);
    assert.equal(api.historyWindow.last, 100);
  }

  // SessionHub.readCompactionSummary：正式 session/events、地址/归属/seq/id/text 块校验、失败空串不落日志。
  const { Hub: SummaryHub } = compileSummary(service, model, helper);
  const makeSummaryFixture = () => {
    const calls = [];
    const api = new SummaryHub();
    const item = {
      id: 'ev-compaction-0::cmp-read', kind: 'compaction', at: 10, body: '', reasoning: '',
      speaker: 'assistant', model: '', elapsedMs: 0, toolName: '', callId: '', toolArgs: '',
      toolState: 'pending', toolOutput: '', subagentName: '', fileName: '', fileSize: 0,
      title: '', progress: '', percent: -1, streaming: false, expanded: false, internal: true,
      compaction: { id: 'cmp-read', status: 'complete', manual: false, itemCount: 2, tokenCount: 20, summarySeq: 42 }
    };
    Object.assign(api, {
      selectedSessionId: 'S', selectedSubagentParentId: '', selectedSubagentMode: '',
      unaryReady: true, hostRevision: 3, mobileHostId: 'H', activity: { tag: 'owner' },
      trajectoryList: [item],
      conn: {
        call(endpoint, args) {
          const deferred = Promise.withResolvers();
          calls.push({ endpoint, args, ...deferred });
          return deferred.promise;
        }
      },
      record() { throw new Error('摘要读取不得记录日志'); },
      notify() { throw new Error('摘要读取不得通知或写入快照'); }
    });
    return { api, calls, item };
  };
  const summaryEvent = (seq, id = 'cmp-read') => ({
    type: 'compaction/summary', seq, time: 1700000000000 + seq,
    data: {
      compactionId: id,
      summary: [
        { type: 'text', text: '# Title' },
        { type: 'image', attachment: { attachmentId: 'sha256:' + 'a'.repeat(64) } },
        { type: 'text', text: ' line2' }
      ]
    }
  });
  const okSummary = (seq = 42, id = 'cmp-read') => ({
    ok: true, value: { records: [{ type: 'event', event: { seq: 41, type: 'message' } },
      { type: 'event', event: summaryEvent(seq, id) }], hasMore: false }
  });
  {
    const { api, calls, item } = makeSummaryFixture();
    const before = JSON.stringify(api.trajectoryList);
    const pending = api.readCompactionSummary('cmp-read', 42);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].endpoint, 'session/events', '必须走 WebUI 正式 session/events');
    assert.equal(calls[0].args.request.throughSeq, 42);
    assert.equal(calls[0].args.request.maxMessages, 1);
    assert.deepEqual(plain(calls[0].args.request.address), { kind: 'session', sessionId: 'S' });
    calls[0].resolve(okSummary());
    assert.equal(await pending, '# Title line2');
    assert.equal(JSON.stringify(api.trajectoryList), before, '读取摘要不得修改轨迹或落盘状态');
    assert.equal(item.compaction.summarySeq, 42);
  }
  {
    const { api, calls } = makeSummaryFixture();
    Object.assign(api, { selectedSessionId: 'C', selectedSubagentParentId: 'P', selectedSubagentMode: 'continuable' });
    const pending = api.readCompactionSummary('cmp-read', 42);
    assert.equal(calls.length, 1);
    assert.deepEqual(plain(calls[0].args.request.address),
      { kind: 'subagent', parentSessionId: 'P', childSessionId: 'C', mode: 'continuable' });
    calls[0].resolve(okSummary());
    assert.equal(await pending, '# Title line2');
  }
  // 非法输入/归属不符不发请求。
  for (const [id, seq] of [['', 42], ['bad id', 42], ['cmp-read', -1], ['cmp-read', 1.5], ['other', 42],
    ['cmp-read', 41], ['cmp-read', 43]]) {
    const { api, calls } = makeSummaryFixture();
    assert.equal(await api.readCompactionSummary(id, seq), '');
    assert.equal(calls.length, 0);
  }
  {
    const { api, calls } = makeSummaryFixture();
    api.trajectoryList[0].kind = 'message';
    assert.equal(await api.readCompactionSummary('cmp-read', 42), '');
    assert.equal(calls.length, 0);
  }
  // 回包校验：错误 id/seq/类型/畸形块/空文本/失败均返回空串。
  for (const value of [
    undefined, {}, { records: [] }, okSummary(41), okSummary(42, 'other'),
    { ok: false, value: okSummary().value },
    { ok: true, value: { records: [{ type: 'event', event: { seq: 42, type: 'message', data: { compactionId: 'cmp-read', summary: [{ type: 'text', text: 'x' }] } } }] } },
    { ok: true, value: { records: [{ type: 'event', event: { seq: 42, type: 'compaction/summary', data: { compactionId: 'cmp-read', summary: 'text' } } }] } },
    { ok: true, value: { records: [{ type: 'event', event: { seq: 42, type: 'compaction/summary', data: { compactionId: 'cmp-read', summary: [{ text: 'x' }] } } }] } },
    { ok: true, value: { records: [{ type: 'event', event: { seq: 42, type: 'compaction/summary', data: { compactionId: 'cmp-read', summary: [{ type: 'text' }] } } }] } },
    { ok: true, value: { records: [{ type: 'event', event: { seq: 42, type: 'compaction/summary', data: { compactionId: 'cmp-read', summary: [{ type: 'text', text: '   ' }] } } }] } }
  ]) {
    const { api, calls } = makeSummaryFixture();
    const pending = api.readCompactionSummary('cmp-read', 42);
    assert.equal(calls.length, 1);
    calls[0].resolve(value);
    assert.equal(await pending, '');
  }
  // 回归：block.type 非字符串或空白块混在有效 text 中必须整段返回空串；合法 image 仍跳过。
  {
    const { api, calls } = makeSummaryFixture();
    const pending = api.readCompactionSummary('cmp-read', 42);
    calls[0].resolve(okSummary());
    assert.equal(await pending, '# Title line2', '合法 image 块仍跳过并保留有效 text');
  }
  for (const summary of [
    [{ type: 7, text: 'mixed' }, { type: 'text', text: 'valid' }],
    [{ type: true, text: 'mixed' }, { type: 'text', text: 'valid' }],
    [{ type: null, text: 'mixed' }, { type: 'text', text: 'valid' }],
    [{ type: { kind: 'text' }, text: 'mixed' }, { type: 'text', text: 'valid' }],
    [{ type: ['text'], text: 'mixed' }, { type: 'text', text: 'valid' }],
    [{ type: '', text: 'mixed' }, { type: 'text', text: 'valid' }],
    [{ type: '   ', text: 'mixed' }, { type: 'text', text: 'valid' }],
    [{ type: '\t\n', text: 'mixed' }, { type: 'text', text: 'valid' }]
  ]) {
    const { api, calls } = makeSummaryFixture();
    const pending = api.readCompactionSummary('cmp-read', 42);
    assert.equal(calls.length, 1);
    calls[0].resolve({
      ok: true,
      value: { records: [{ type: 'event', event: { seq: 42, type: 'compaction/summary',
        data: { compactionId: 'cmp-read', summary } } }], hasMore: false }
    });
    assert.equal(await pending, '', '非字符串或空白 type 混合有效 text 必须返回空串');
  }

  // 迟到回包在主机/会话/连接/子代理/轨迹归属变化后丢弃。
  for (const mutate of [
    api => { api.hostRevision++; },
    api => { api.selectedSessionId = 'T'; },
    api => { api.mobileHostId = 'H2'; },
    api => { api.activity = { tag: 'other' }; },
    api => { api.conn = { call() { return Promise.resolve(okSummary()); } }; },
    api => { api.selectedSubagentParentId = 'P2'; },
    api => { api.selectedSubagentMode = 'one-shot'; },
    api => { api.unaryReady = false; },
    api => { api.trajectoryList = []; },
    api => { api.trajectoryList[0].compaction.summarySeq = 41; },
    api => { api.trajectoryList[0].compaction.id = 'other'; }
  ]) {
    const { api, calls } = makeSummaryFixture();
    const pending = api.readCompactionSummary('cmp-read', 42);
    assert.equal(calls.length, 1);
    mutate(api);
    calls[0].resolve(okSummary());
    assert.equal(await pending, '');
  }
  {
    const { api } = makeSummaryFixture();
    api.unaryReady = false;
    assert.equal(await api.readCompactionSummary('cmp-read', 42), '');
  }
  {
    const { api, calls } = makeSummaryFixture();
    const pending = api.readCompactionSummary('cmp-read', 42);
    calls[0].reject(new Error('offline'));
    assert.equal(await pending, '');
  }
}

await verify();

if (process.argv.includes('--self-test')) {
  const mutations = [
    ['end without checkpoint stays running', 'hub',
      "status: eventType === 'compaction/start' ? 'running' : 'failed',",
      "status: eventType === 'compaction/start' ? 'running' : 'running',"],
    ['checkpoint no longer complete', 'hub',
      "        id: rawId,\n        status: 'complete',\n        manual: sourceCommandId.length > 0,",
      "        id: rawId,\n        status: 'running',\n        manual: sourceCommandId.length > 0,"],
    ['forged checkpoint without surface op accepted', 'hub',
      'if (!replacement || !Number.isSafeInteger(seq) || seq < 0) {\n        return undefined;\n      }',
      'if (!Number.isSafeInteger(seq) || seq < 0) {\n        return undefined;\n      }'],
    ['compaction summary projected as row', 'hub',
      "if (eventType === 'compaction/summary' || data === undefined || !Number.isSafeInteger(seq) || seq < 0) {\n      return undefined;\n    }",
      "if (data === undefined || !Number.isSafeInteger(seq) || seq < 0) {\n      return undefined;\n    }"],
    ['checkpoint tools not suppressed', 'hub',
      "(wireType === 'user/message' && wireSource !== undefined &&\n      getString(wireSource, 'kind') === 'compact-checkpoint')) {",
      'false) {'],
    ['turn/end leaves compaction running', 'hub',
      "if (recType === 'turn/end') {\n      for (let k = 0; k < items.length; k++) {\n        const info: CompactionInfo | undefined = items[k].compaction;\n        if (info !== undefined && info.status === 'running') {\n          info.status = 'interrupted';\n        }",
      "if (recType === 'turn/end') {\n      for (let k = 0; k < items.length; k++) {\n        const info: CompactionInfo | undefined = items[k].compaction;\n        if (info !== undefined && info.status === 'running') {\n          info.status = 'running';\n        }"],
    ['projectHistory checkpoint anchor not moved', 'hub',
      'if (previousInfo !== undefined && freshInfo !== undefined &&\n          previousInfo.status !== \'complete\' && freshInfo.status === \'complete\') {',
      'if (false) {'],
    ['historyWithPrefix checkpoint anchor not moved', 'hub',
      'if (previousInfo !== undefined && incomingInfo !== undefined &&\n        previousInfo.status !== \'complete\' && incomingInfo.status === \'complete\') {',
      'if (false) {'],
    ['live checkpoint anchor not moved', 'hub',
      "if (priorAt >= 0 && incomingInfo.status === 'complete') {",
      'if (false) {'],
    ['pagination drops compaction merge', 'hub',
      'const mergeNeeded: boolean = item.callId !== undefined && item.callId.length > 0 ||\n          item.compaction !== undefined || previous.compaction !== undefined ||\n          item.subagentChildId !== undefined || previous.subagentChildId !== undefined ||\n          item.workflow !== undefined || previous.workflow !== undefined;',
      'const mergeNeeded: boolean = item.callId !== undefined && item.callId.length > 0 ||\n          item.subagentChildId !== undefined || previous.subagentChildId !== undefined ||\n          item.workflow !== undefined || previous.workflow !== undefined;'],
    ['read summary ownership guard removed', 'hub',
      'if (items[i].kind === TrajectoryKind.COMPACTION && info !== undefined &&\n          info.id === id && info.summarySeq === seq) {\n          owned = true;\n          break;\n        }',
      'if (false) {\n          owned = true;\n          break;\n        }'],
    ['read summary drops subagent address', 'hub',
      'const address: Object = parentId.length > 0\n        ? followSubagentAddress(parentId, sessionId, mode) : followSessionAddress(sessionId);',
      'const address: Object = followSessionAddress(sessionId);'],
    ['read summary accepts stale host reply', 'hub',
      'if (this.selectedSessionId !== sessionId || this.hostRevision !== host || this.mobileHostId !== hostId ||',
      'if (false ||'],
    ['merge complete precedence removed', 'trajectory',
      "if (previousCompaction.status === 'complete' || nextCompaction.status === 'complete') {",
      'if (false) {'],
    ['merge loses known counts', 'trajectory',
      'itemCount: nextCompaction.itemCount >= 0 ? nextCompaction.itemCount : previousCompaction.itemCount,',
      'itemCount: nextCompaction.itemCount,'],
    ['summary endpoint stays page', 'compaction',
      "return pageEndpoint.substring(0, cut) + '/events';",
      'return pageEndpoint;'],
    ['summary id not verified', 'compaction',
      "if (getString(data, 'compactionId') !== id) {\n      return '';\n    }",
      "if (false) {\n      return '';\n    }"],
    ['summary seq not verified', 'compaction',
      'if (eventSeq !== seq) {\n      continue;\n    }',
      'if (false) {\n      continue;\n    }'],
    ['summary accepts non-text block', 'compaction',
      "if (kind !== 'text') {\n        continue;\n      }",
      'if (false) {\n        continue;\n      }'],
    ['compaction preview icon falls back to LAYERS', 'preview',
      'WebUiGlyph.API_OUTLINE', 'WebUiGlyph.LAYERS'],
    ['api-outline enum value wrong', 'icon',
      "API_OUTLINE = 'api-outline'", "API_OUTLINE = 'api-layers'"],
    ['api-outline branch falls back to LAYERS', 'icon',
      'this.glyph === WebUiGlyph.API_OUTLINE', 'this.glyph === WebUiGlyph.LAYERS'],
    ['api-outline first path altered', 'icon',
      'M2 3L7 8L2 13', 'M2 3L7 8L2 12'],
    ['api-outline second path altered', 'icon',
      'M9 13H14', 'M9 13H15']
  ];
  for (const [name, target, from, to] of mutations) {
    const source = target === 'hub' ? hub : target === 'trajectory' ? trajectory
      : target === 'compaction' ? compaction : target === 'preview' ? compactPreview : webIcon;
    assert.ok(source.includes(from), 'mutation anchor missing: ' + name);
    const mutated = source.replace(from, to);
    assert.notEqual(mutated, source, 'mutation no-op: ' + name);
    const args = target === 'hub' ? [mutated, trajectory, compaction, entry]
      : target === 'trajectory' ? [hub, mutated, compaction, entry]
        : target === 'compaction' ? [hub, trajectory, mutated, entry]
          : target === 'preview' ? [hub, trajectory, compaction, entry, mutated, webIcon]
            : [hub, trajectory, compaction, entry, compactPreview, mutated];
    await assert.rejects(verify(...args), { name: 'AssertionError' }, name);
  }
  console.log(`compaction self-test ok (${mutations.length} mutations)`);
}
console.log('mobile compaction replay ok');