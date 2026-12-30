#!/usr/bin/env node
/** 在隔离 VM 中回放 todo/write 的真实事件形状、快照投影、合并与分页，不连接 Host。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const hub = read('appstate/src/main/ets/store/SessionHub.ets');
const model = read('appstate/src/main/ets/model/Trajectory.ets');
const shapes = read('dshcompat/src/main/ets/EventShape.ets');
const replies = read('appstate/src/main/ets/model/QuestionReply.ets');
const json = read('connection/src/main/ets/protocol/JsonValue.ets');
// 仅 VM 内的同形状别名校验：模拟非 todo/write 的 JOB 家族事件不得获得持久快照。
const LEGACY_JOB_TYPE = 'legacy/todo';
const plain = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));

function fn(source, name) {
  const body = source.match(new RegExp('function ' + name + '\\([\\s\\S]*?^\\}', 'm'));
  assert.ok(body, name);
  return body[0];
}
function enumeration(source, name) {
  const body = source.match(new RegExp('export enum ' + name + ' \\{[\\s\\S]*?^\\}', 'm'))[0];
  return Object.fromEntries([...body.matchAll(/(\w+)\s*=\s*'([^']+)'/g)].map(m => [m[1], m[2]]));
}

function compile(service, trajectory) {
  const code = [
    json, replies.replace(/^import .*$/gm, ''),
    shapes.match(/export const SESSION_EVENT_SHAPES:[\s\S]*?^\];/m)[0], fn(shapes, 'slotBinding'),
    `const eventShapeOf = type => SESSION_EVENT_SHAPES.find(row => row.type === (type === '${LEGACY_JOB_TYPE}' ? 'todo/write' : type));`,
    ...['TODO_ITEM_LIMIT', 'TODO_CONTENT_LIMIT', 'TODO_TOTAL_CHAR_LIMIT'].map(name => {
      const row = service.match(new RegExp('const ' + name + ': number = \\d+;'));
      assert.ok(row, name);
      return row[0];
    }),
    ...['makeItem', 'indexOfItem', 'mergeTrajectoryItem'].map(name => fn(trajectory, name)),
    ...['cardPathValid', 'fileCardMeta', 'projectWireRecord', 'projectWireRecords', 'toolItemsOfRecord',
      'firstStringOf', 'submittedPlanOf', 'resolveSlot', 'splitBlocks', 'isToolCallBlock', 'isReasoningBlock',
      'boolSlot', 'applyToolSlots', 'projectToolDiffs', 'textFromBlocks', 'asText', 'attachmentLeaf',
      'messageAttachment', 'projectHistory', 'historyWithPrefix', 'appendOrMerge',
      'todoSnapshotOf', 'applyTodoSlots'].map(name => fn(service, name)),
    '({projectWireRecord, mergeTrajectoryItem, projectHistory, historyWithPrefix, appendOrMerge})'
  ].join('\n').replaceAll('export ', '');
  return runInNewContext(stripTypeScriptTypes(code), {
    ContentSlot: enumeration(shapes, 'ContentSlot'), TrajectoryKind: enumeration(trajectory, 'TrajectoryKind'),
    ToolState: enumeration(trajectory, 'ToolState'), Speaker: enumeration(trajectory, 'Speaker'),
    isAuditEventType: () => false, isUserAuthoredEvent: () => false, isSystemAuthoredEvent: () => false,
    isConversationVisibleEvent: () => true,
    classifyEventType: type => type === 'todo/write' || type === LEGACY_JOB_TYPE ? 'job' : 'tool',
    familyKind: family => family
  });
}

function verify(service, trajectory) {
  const { projectWireRecord: project, mergeTrajectoryItem: merge, projectHistory: history,
    historyWithPrefix: prefix, appendOrMerge } = compile(service, trajectory);
  const ev = (seq, type, data) => ({ type: 'event', event: { seq, type, time: seq, surfaceOp: 'append', data } });
  const write = (seq, todos, extra = {}) => ev(seq, 'todo/write', { todos, ...extra });
  const legacy = (seq, todos) => ev(seq, LEGACY_JOB_TYPE, { todos });
  const snap = item => plain(item.todoSnapshot);
  const noSnapshot = (item, message = '') => {
    assert.equal(item.todoSnapshot, undefined, message);
    assert.equal('todoSnapshot' in item, false, message);
  };

  // 1. 真实 todo/write 投影：按条目只保留 content/status，旧字段与清单文案同步生成。
  const listA = [
    { content: '甲', status: 'completed', id: 'drop-id', priority: 1 },
    { content: '乙', status: 'in_progress', owner: { name: 'drop-owner' }, extra: [1, 2] },
    { content: '丙', status: 'pending' }
  ];
  const itemA = project(write(101, listA));
  assert.equal(itemA.kind, 'job');
  assert.equal(itemA.id, 'ev-101');
  assert.equal(itemA.internal, false);
  assert.equal(itemA.title, '任务清单（1/3）');
  assert.equal(itemA.progress, '任务清单（1/3）');
  assert.equal(itemA.percent, 33);
  assert.equal(itemA.body, '✓ 甲\n▸ 乙\n· 丙');
  assert.deepEqual(snap(itemA), [
    { content: '甲', status: 'completed' },
    { content: '乙', status: 'in_progress' },
    { content: '丙', status: 'pending' }
  ]);
  for (const row of itemA.todoSnapshot) {
    assert.deepEqual(Object.keys(row), ['content', 'status']);
  }
  for (let i = 0; i < listA.length; i++) {
    assert.notEqual(itemA.todoSnapshot[i], listA[i], '快照条目必须是独立对象');
  }
  assert.equal(listA[0].content, '甲');
  assert.equal('todoSnapshot' in listA[0], false);
  const itemTwo = project(write(102, [
    { content: '甲', status: 'completed' }, { content: '乙', status: 'completed' }, { content: '丙', status: 'pending' }
  ]));
  assert.equal(itemTwo.percent, 67);
  assert.equal(itemTwo.title, '任务清单（2/3）');

  // 2. 内容清理：仅 trim 后存储；清理后重复或清零即整体拒绝，旧字段仍按原表计算。
  const rawList = [
    { content: '  第一项  ', status: 'pending' },
    { content: '\t第二项\n', status: 'in_progress' },
    { content: '第三项', status: 'completed' }
  ];
  const cleaned = project(write(103, rawList));
  assert.deepEqual(snap(cleaned), [
    { content: '第一项', status: 'pending' },
    { content: '第二项', status: 'in_progress' },
    { content: '第三项', status: 'completed' }
  ]);
  assert.equal(cleaned.percent, 33);
  assert.equal(rawList[0].content, '  第一项  ', '清理不能回写源条目');
  assert.equal(rawList[1].content, '\t第二项\n');
  assert.deepEqual(snap(project(write(104, [
    { content: 'A', status: 'pending' }, { content: 'a', status: 'pending' }
  ]))), [{ content: 'A', status: 'pending' }, { content: 'a', status: 'pending' }], '大小写不同不是重复');
  const dupCases = [
    [{ content: '同名', status: 'pending' }, { content: '同名', status: 'completed' }],
    [{ content: '同名', status: 'pending' }, { content: ' 同名\t', status: 'completed' }],
    [{ content: 'a', status: 'pending' }, { content: 'b', status: 'pending' }, { content: ' a ', status: 'pending' }]
  ];
  for (const todos of dupCases) {
    const row = project(write(105, todos));
    noSnapshot(row, '重复条目必须整体拒绝');
    const done = todos.filter(todo => todo.status === 'completed').length;
    assert.equal(row.title, `任务清单（${done}/${todos.length}）`);
    assert.equal(row.percent, Math.round(done * 100 / todos.length));
  }
  const mixed = project(write(106, [
    { content: '有效', status: 'pending' }, { content: 3, status: 'completed' }, { content: '后', status: 'blocked' }
  ]));
  noSnapshot(mixed);
  assert.equal(mixed.title, '任务清单（1/3）');
  assert.equal(mixed.body, '· 有效\n✓ \n· 后');
  assert.equal(mixed.percent, 33);

  // 3. 空数组：合法快照保留空清单；合并时后到的空清单覆盖旧清单，旧页不被改写。
  const emptyItem = project(write(110, []));
  assert.deepEqual(snap(emptyItem), []);
  assert.equal(Array.isArray(emptyItem.todoSnapshot), true);
  assert.equal(emptyItem.title, '任务清单（0/0）');
  assert.equal(emptyItem.progress, '任务清单（0/0）');
  assert.equal(emptyItem.body, '');
  assert.equal(emptyItem.percent, -1);
  const emptyPage = history([write(110, [])]);
  assert.equal(emptyPage.length, 1);
  assert.deepEqual(snap(emptyPage[0]), []);
  assert.deepEqual(snap(merge(emptyItem, emptyItem)), []);
  const olderFull = history([write(111, [{ content: '甲', status: 'completed' }])]);
  const cleared = prefix(olderFull, [project(write(111, []))]);
  assert.equal(cleared.length, 1);
  assert.deepEqual(snap(cleared[0]), [], '后到空数组应覆盖旧清单');
  assert.equal(cleared[0].title, '任务清单（0/0）');
  assert.equal(olderFull[0].todoSnapshot.length, 1);
  const keptEmpty = prefix(emptyPage, [project(ev(110, 'todo/write', {}))]);
  assert.deepEqual(snap(keptEmpty[0]), [], '旧空数组不得因后到缺槽帧丢失');

  // 4. 边界：条目数、单条原始长度、trim 后总字符预算。
  const many = n => Array.from({ length: n }, (_, i) => ({
    content: '项' + String(i),
    status: i % 3 === 0 ? 'completed' : (i % 3 === 1 ? 'in_progress' : 'pending')
  }));
  const maxItems = project(write(120, many(256)));
  assert.equal(maxItems.todoSnapshot?.length, 256);
  assert.deepEqual(plain(maxItems.todoSnapshot[255]), { content: '项255', status: 'completed' });
  assert.equal(maxItems.title, '任务清单（86/256）');
  noSnapshot(project(write(121, many(257))), '257 条必须整体拒绝');
  noSnapshot(project(ev(121, 'todo/write', { todos: [...many(256), null] })), '超限优先整体拒绝');
  const maxContent = project(write(122, [{ content: 'x'.repeat(1024), status: 'pending' }]));
  assert.equal(maxContent.todoSnapshot?.length, 1);
  assert.equal(maxContent.todoSnapshot[0].content.length, 1024);
  const paddedRaw = project(write(123, [{ content: ' '.repeat(12) + 'y'.repeat(1012), status: 'pending' }]));
  assert.equal(paddedRaw.todoSnapshot?.length, 1);
  assert.equal(paddedRaw.todoSnapshot[0].content, 'y'.repeat(1012));
  noSnapshot(project(write(124, [{ content: 'z'.repeat(1024) + ' ', status: 'pending' }])), '长度按 trim 前计算');
  noSnapshot(project(write(125, [{ content: 'z'.repeat(1025), status: 'pending' }])));
  const unique1024 = i => String(i).padStart(4, '0') + 'x'.repeat(1020);
  const full64 = project(write(126, Array.from({ length: 64 }, (_, i) => ({
    content: unique1024(i), status: 'pending'
  }))));
  assert.equal(full64.todoSnapshot?.length, 64);
  assert.equal(full64.todoSnapshot[63].content.length, 1024);
  noSnapshot(project(write(127, Array.from({ length: 65 }, (_, i) => ({
    content: i < 64 ? unique1024(i) : 'z', status: 'pending'
  })))), '总长 65537 必须整体拒绝');
  const padded65 = Array.from({ length: 65 }, (_, i) => ({
    content: ' '.repeat(16) + String(i).padStart(4, '0') + 'b'.repeat(1004), status: 'pending'
  }));
  const trimmedBudget = project(write(128, padded65));
  assert.equal(trimmedBudget.todoSnapshot?.length, 65, '总长预算按 trim 后字符累计');
  assert.equal(trimmedBudget.todoSnapshot[0].content, '0000' + 'b'.repeat(1004));
  assert.equal(trimmedBudget.todoSnapshot[64].content, '0064' + 'b'.repeat(1004));

  // 5. 异常与缺槽：畸形条目、非数组、缺失数据一律不赋值快照且不抛异常。
  const valid = { content: '有效', status: 'pending' };
  const invalids = [
    { content: 'a' }, { status: 'pending' }, { content: 1, status: 'pending' }, { content: null, status: 'pending' },
    { content: ['a'], status: 'pending' }, { content: 'a', status: 1 }, { content: 'a', status: null },
    { content: 'a', status: {} }, { content: 'a', status: '' }, { content: 'a', status: 'done' },
    { content: 'a', status: 'BLOCKED' }, { content: 'a', status: ' pending' }, { content: 'a', status: 'pending ' },
    { content: 'a', status: 'completed\u0000' }, { content: '', status: 'pending' }, { content: '   ', status: 'pending' },
    { content: '\t\r\n', status: 'pending' }, { content: '\u00a0\u3000', status: 'pending' },
    null, 'text', 7, true, [], ['a', 'pending']
  ];
  for (const bad of invalids) {
    noSnapshot(project(write(130, [valid, bad])), '含畸形条目的清单必须整体拒绝');
    noSnapshot(project(write(130, [bad, valid])), '畸形条目在首位也必须整体拒绝');
  }
  const guarded = { content: '只读投影', status: 'pending' };
  Object.defineProperty(guarded, 'unrelated', {
    enumerable: true,
    get() { throw new Error('不得读取 content/status 之外的字段'); }
  });
  const guardedItem = project(write(131, [guarded]));
  assert.deepEqual(snap(guardedItem), [{ content: '只读投影', status: 'pending' }]);
  assert.equal(guardedItem.todoSnapshot[0].content, '只读投影');
  const defaults = item => {
    assert.equal(item.kind, 'job');
    assert.equal(item.title, '');
    assert.equal(item.progress, '');
    assert.equal(item.body, '');
    assert.equal(item.percent, -1);
    noSnapshot(item);
  };
  for (const data of [{}, { todos: null }, { todos: 'x' }, { todos: {} }, { todos: 42 }, { todos: true }]) {
    defaults(project(ev(140, 'todo/write', data)));
  }
  defaults(project(ev(141, 'todo/write', undefined)));
  const legacyItem = project(legacy(143, [{ content: '旧', status: 'completed' }]));
  assert.equal(legacyItem.title, '任务清单（1/1）');
  assert.equal(legacyItem.body, '✓ 旧');
  assert.equal(legacyItem.percent, 100);
  noSnapshot(legacyItem, '仅持久化 todo/write 事件获得快照');

  // 6. 同一快照隔离：重复投影、合并复制、分页拼接均不与源条目或其他条目共享引用。
  const source = [{ content: '原始', status: 'pending' }];
  const sourceEvent = write(150, source);
  const first = project(sourceEvent);
  const second = project(sourceEvent);
  assert.notEqual(first.todoSnapshot, second.todoSnapshot);
  assert.notEqual(first.todoSnapshot[0], second.todoSnapshot[0]);
  assert.notEqual(first.todoSnapshot[0], source[0]);
  first.todoSnapshot[0].content = '篡改';
  first.todoSnapshot.push({ content: '附加', status: 'completed' });
  assert.equal(source.length, 1);
  assert.equal(source[0].content, '原始');
  assert.deepEqual(snap(second), [{ content: '原始', status: 'pending' }]);
  const baseTodos = [{ content: '甲', status: 'pending' }, { content: '乙', status: 'in_progress' }];
  const ma = project(write(151, baseTodos));
  const mb = project(write(151, baseTodos));
  const merged = merge(ma, mb);
  assert.notEqual(merged.todoSnapshot, ma.todoSnapshot);
  assert.notEqual(merged.todoSnapshot, mb.todoSnapshot);
  assert.notEqual(merged.todoSnapshot[0], ma.todoSnapshot[0]);
  assert.notEqual(merged.todoSnapshot[0], mb.todoSnapshot[0]);
  merged.todoSnapshot[0].status = 'completed';
  assert.equal(ma.todoSnapshot[0].status, 'pending');
  assert.equal(mb.todoSnapshot[0].status, 'pending');
  const mergedBefore = merge(ma, mb);
  ma.todoSnapshot[0].content = '改甲';
  mb.todoSnapshot.push({ content: '尾', status: 'pending' });
  assert.deepEqual(snap(mergedBefore), baseTodos, '合并后修改来源不得影响已合并快照');
  assert.deepEqual(snap(merge(ma, mb)), [
    { content: '甲', status: 'pending' }, { content: '乙', status: 'in_progress' }, { content: '尾', status: 'pending' }
  ], '后到快照整组优先且与来源隔离');

  // 7. 真实配对：历史页先到 + live 后到、同事件 live/历史重放、连续清单历史。
  const older = history([write(160, [{ content: '旧一', status: 'pending' }, { content: '旧二', status: 'in_progress' }])]);
  const newerLive = [project(write(160, [{ content: '新一', status: 'completed' }]))];
  const paired = prefix(older, newerLive);
  assert.equal(paired.length, 1);
  assert.deepEqual(snap(paired[0]), [{ content: '新一', status: 'completed' }], '后到合法快照优先');
  assert.equal(paired[0].title, '任务清单（1/1）');
  assert.notEqual(paired[0].todoSnapshot, older[0].todoSnapshot);
  assert.notEqual(paired[0].todoSnapshot, newerLive[0].todoSnapshot);
  const olderSnapshot = snap(older[0]);
  const kept = prefix(older, [project(ev(160, 'todo/write', {}))]);
  assert.deepEqual(snap(kept[0]), olderSnapshot, 'live 缺快照时历史页快照必须保留');
  assert.notEqual(kept[0].todoSnapshot, older[0].todoSnapshot);
  older[0].todoSnapshot[0].content = '历史页被改';
  assert.deepEqual(snap(kept[0]), olderSnapshot, '合并结果不得引用历史页数组');
  const olderMissing = history([ev(161, 'todo/write', { todos: null })]);
  assert.equal(olderMissing.length, 1);
  const liveValid = [project(write(161, [{ content: '新', status: 'completed' }]))];
  assert.deepEqual(snap(prefix(olderMissing, liveValid)[0]), [{ content: '新', status: 'completed' }]);
  const oldValid = history([write(162, [{ content: '保留', status: 'pending' }])]);
  const liveInvalid = [project(write(162, [{ content: '', status: 'pending' }]))];
  assert.deepEqual(snap(prefix(oldValid, liveInvalid)[0]), [{ content: '保留', status: 'pending' }],
    '后到非法清单不得覆盖旧快照');
  assert.deepEqual(snap(prefix(olderFull, [project(write(111, [{ content: '后续', status: 'pending' }]))])[0]),
    [{ content: '后续', status: 'pending' }], '后到非空快照覆盖旧快照');
  const evListA = write(170, [
    { content: '规划', status: 'completed' }, { content: '实现', status: 'in_progress' }, { content: '验收', status: 'pending' }
  ]);
  const evListB = write(171, [
    { content: '规划', status: 'completed' }, { content: '实现', status: 'completed' },
    { content: '验收', status: 'in_progress' }, { content: '发布', status: 'pending' }
  ]);
  const snapA = [
    { content: '规划', status: 'completed' }, { content: '实现', status: 'in_progress' }, { content: '验收', status: 'pending' }
  ];
  const snapB = [
    { content: '规划', status: 'completed' }, { content: '实现', status: 'completed' },
    { content: '验收', status: 'in_progress' }, { content: '发布', status: 'pending' }
  ];
  const page = history([evListA, evListB]);
  assert.equal(page.length, 2);
  assert.deepEqual(snap(page[0]), snapA);
  assert.deepEqual(snap(page[1]), snapB);
  assert.notEqual(page[0].todoSnapshot, page[1].todoSnapshot);
  assert.notEqual(page[0].todoSnapshot[0], page[1].todoSnapshot[0]);
  assert.equal(page[0].title, '任务清单（1/3）');
  assert.equal(page[1].title, '任务清单（2/4）');
  page[0].todoSnapshot[0].status = 'pending';
  assert.equal(page[1].todoSnapshot[0].status, 'completed');
  assert.deepEqual(snap(history([evListA, evListB])[0]), snapA, '历史投影不受调用方篡改影响');
  const live = [];
  appendOrMerge(live, project(evListA));
  appendOrMerge(live, project(evListB));
  appendOrMerge(live, project(evListB));
  assert.equal(live.length, 2);
  assert.deepEqual(snap(live[0]), snapA);
  assert.deepEqual(snap(live[1]), snapB);
  appendOrMerge(live, project(ev(171, 'todo/write', {})));
  assert.equal(live.length, 2);
  assert.deepEqual(snap(live[1]), snapB, 'live 缺槽重复帧不得清空已有快照');
  const combined = prefix(history([evListA]), [project(evListB)]);
  assert.equal(combined.length, 2);
  assert.deepEqual(snap(combined[0]), snapA);
  assert.deepEqual(snap(combined[1]), snapB);
  assert.notEqual(combined[0].todoSnapshot, combined[1].todoSnapshot);
  const replayLive = [];
  appendOrMerge(replayLive, project(evListB));
  appendOrMerge(replayLive, history([evListB])[0]);
  assert.equal(replayLive.length, 1);
  assert.deepEqual(snap(replayLive[0]), snapB);
  const dupPage = history([evListB, evListB]);
  assert.equal(dupPage.length, 1);
  assert.deepEqual(snap(dupPage[0]), snapB);
}

verify(hub, model);
if (process.argv.includes('--self-test')) {
  // 重复检测循环可能被主线改为 Set，因此不对该循环写变异，只保留稳定行为断言。
  const mutations = [
    [hub, 'todos.length > TODO_ITEM_LIMIT', 'false'],
    [hub, "status !== 'pending' && status !== 'in_progress' && status !== 'completed'",
      "status !== 'pending' && status !== 'completed'"],
    [hub, 'rawContent.length > TODO_CONTENT_LIMIT', 'false'],
    [hub, 'const content: string = rawContent.trim();', 'const content: string = rawContent;'],
    [hub, 'if (content.length === 0) {', 'if (false) {'],
    [hub, 'total += content.length;', 'total += rawContent.length;'],
    [hub, 'total > TODO_TOTAL_CHAR_LIMIT', 'false'],
    [hub, 'snapshot.push({ content: content, status: status });', "snapshot.push({ content: content, status: 'pending' });"],
    [hub, "if (eventType === 'todo/write') {", 'if (true) {'],
    [hub, 'if (snapshot !== undefined) {', 'if (false) {'],
    [hub, 'item.todoSnapshot = snapshot;', 'item.todoSnapshot = [];'],
    [hub, 'item.percent = todos.length === 0 ? -1 : Math.round(done * 100 / todos.length);',
      'item.percent = Math.round(done * 100 / todos.length);'],
    [hub, 'item.todoSnapshot !== undefined || previous.todoSnapshot !== undefined ||', ''],
    [model, 'const todoSnapshot: TurnTodo[] | undefined = next.todoSnapshot !== undefined\n    ? next.todoSnapshot : previous.todoSnapshot;',
      'const todoSnapshot: TurnTodo[] | undefined = previous.todoSnapshot !== undefined\n    ? previous.todoSnapshot : next.todoSnapshot;'],
    [model, 'copiedTodos.push({ content: todoSnapshot[i].content, status: todoSnapshot[i].status });',
      'copiedTodos.push(todoSnapshot[i]);'],
    [model, 'if (todoSnapshot !== undefined) {', 'if (false) {'],
    [model, 'merged.todoSnapshot = copiedTodos;', 'merged.todoSnapshot = next.todoSnapshot;']
  ];
  for (const [source, before, after] of mutations) {
    const changed = source.replace(before, after);
    assert.notEqual(changed, source, '无效变异 ' + before);
    assert.throws(() => verify(source === hub ? changed : hub, source === model ? changed : model),
      assert.AssertionError, '未能检出回归 ' + before);
  }
  console.log('PASS 待办快照投影自检，全部 ' + mutations.length + ' 项变异均已检出');
} else {
  console.log('PASS todo/write 快照投影、内容清理、空数组、边界、异常、真实配对与快照隔离');
}
