#!/usr/bin/env node
/** 合成数据验证 .52 多文件交付投影、严格校验、重放合并、历史分页与路径清单；不访问文件、网络或设备。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const hub = read('appstate/src/main/ets/store/SessionHub.ets');
const model = read('appstate/src/main/ets/model/Trajectory.ets');
const entry = read('appstate/src/main/ets/Index.ets');
const shapes = read('dshcompat/src/main/ets/EventShape.ets');
const json = read('connection/src/main/ets/protocol/JsonValue.ets');
const plain = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
const deliverablesUi = read('phone/src/main/ets/mobile/MobileDeliverables.ets');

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

const DELIVERABLE_CONSTS = ['DELIVERABLE_PATH_LIMIT', 'DELIVERABLE_DESC_LIMIT', 'DELIVERABLE_FILE_LIMIT',
  'DELIVERABLE_CALL_LIMIT', 'DELIVERABLE_UNSAFE_CHARS', 'DELIVERABLE_DESC_UNSAFE'];

function compile(service, trajectory) {
  const code = [
    json,
    shapes.match(/export const SESSION_EVENT_SHAPES:[\s\S]*?^\];/m)[0],
    extract(shapes, 'slotBinding'),
    'const eventShapeOf = type => SESSION_EVENT_SHAPES.find(row => row.type === type);',
    ...['makeItem', 'mergeTrajectoryItem', 'indexOfItem', 'itemsOfKind', 'deliverablesOf']
      .map(name => extract(trajectory, name)),
    ...DELIVERABLE_CONSTS.map(name => extractConst(service, name)),
    ...['safeDeliverablePath', 'safeDeliverableDescription', 'applyDeliverableSlots',
      'projectWireRecord', 'projectWireRecords', 'toolItemsOfRecord', 'firstStringOf', 'submittedPlanOf',
      'resolveSlot', 'splitBlocks', 'isToolCallBlock', 'isReasoningBlock', 'boolSlot', 'applyToolSlots',
      'projectToolDiffs', 'textFromBlocks', 'asText', 'attachmentLeaf', 'messageAttachment',
      'projectHistory', 'historyWithPrefix', 'maxSeqOfRecords', 'appendOrMerge']
      .map(name => extract(service, name)),
    '({ applyDeliverableSlots, safeDeliverablePath, makeItem, mergeTrajectoryItem, projectWireRecord, ' +
      'projectWireRecords, projectHistory, historyWithPrefix, appendOrMerge })'
  ].join('\n').replaceAll('export ', '');
  return runInNewContext(stripTypeScriptTypes(code), {
    ContentSlot: enumOf(shapes, 'ContentSlot'), TrajectoryKind: enumOf(trajectory, 'TrajectoryKind'),
    ToolState: enumOf(trajectory, 'ToolState'), Speaker: enumOf(trajectory, 'Speaker'),
    Map, Set, WeakMap,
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
  });
}

function compilePaths(service) {
  const code = [
    ...['DELIVERABLE_PATH_LIMIT', 'DELIVERABLE_UNSAFE_CHARS'].map(name => extractConst(service, name)),
    extract(service, 'safeDeliverablePath'),
    'class Hub {',
    '  constructor() { this.trajectoryList = []; }',
    extractMethod(service, 'deliverablePaths'),
    '}',
    '({ Hub })'
  ].join('\n').replaceAll('export ', '');
  return runInNewContext(stripTypeScriptTypes(code), {
    TrajectoryKind: enumOf(model, 'TrajectoryKind')
  });
}

const ev = (seq, type, data) => ({ type: 'event', event: { type, seq, time: 1700000000000 + seq, data } });
const frame = (seq, data) => ev(seq, 'deliverables/presented', data);
const paths = docs => docs === undefined ? undefined : plain(docs.map(doc => doc.path));

function verify(service = hub, trajectory = model) {
  assert.match(entry, /export type \{\s*MessageAttachment,\s*PendingChoice,\s*PendingQuestion,\s*PendingItem,\s*PresentedDocument,\s*TrajectoryItem\s*\} from '\.\/model\/Trajectory';/);
  assert.match(trajectory, /export interface PresentedDocument \{\s*path: string;\s*description: string;\s*\}/);
  assert.match(trajectory, /presentedDocuments\?: PresentedDocument\[\];/);
  assert.match(trajectory, /presentedTurn\?: number;/);
  const pathsMethod = extractMethod(service, 'deliverablePaths');
  assert.doesNotMatch(pathsMethod, /await|conn\.|\.stat\(|\.read|\bopenFile\b/, '交付物清单不得触发文件访问');
  const slots = extract(service, 'applyDeliverableSlots');
  assert.doesNotMatch(slots, /await|\.stat\(|\.read|\bopenFile\b|conn\./, '投影不得触发文件访问');
  assert.doesNotMatch(slots, /as\s+/, '不得使用类型断言');

  const { applyDeliverableSlots, makeItem, mergeTrajectoryItem: merge, projectWireRecord,
    projectWireRecords, projectHistory, historyWithPrefix, appendOrMerge } = compile(service, trajectory);

  // 多文件：保序、去空白说明、同路径去重、首项向下兼容。
  const full = projectWireRecord(frame(10, { turn: 4, callId: 'call-present-1', files: [
    { path: 'out/report.pdf', description: '最终报告' },
    { path: 'out/data.csv' },
    { path: 'out/report.pdf', description: '重复忽略' },
    { path: '/sandbox/project/abs.md', description: 'line1\nline2\tok' },
    { path: 'C:\\work\\book.xlsx', description: 'Windows' }
  ] }));
  assert.ok(full);
  assert.equal(full.kind, 'deliverable');
  assert.equal(full.callId, 'call-present-1');
  assert.equal(full.presentedTurn, 4);
  assert.equal(full.fileName, 'out/report.pdf');
  assert.equal(full.title, 'out/report.pdf');
  assert.equal(full.progress, '最终报告');
  assert.equal(full.body, '最终报告');
  assert.equal(full.internal, false);
  assert.deepEqual(plain(full.presentedDocuments), [
    { path: 'out/report.pdf', description: '最终报告' },
    { path: 'out/data.csv', description: '' },
    { path: '/sandbox/project/abs.md', description: 'line1\nline2\tok' },
    { path: 'C:\\work\\book.xlsx', description: 'Windows' }
  ]);
  assert.equal(projectWireRecords(frame(10, { turn: 4, callId: 'call-present-1',
    files: [{ path: 'out/report.pdf' }, { path: 'out/data.csv' }] })).length, 1);

  // 非法或空项逐项拒绝；混合时保留合法项及稳定顺序。
  const badPaths = ['', '   ', ' a.txt', 'a.txt ', 'a\u0000b', 'a\nb', 'a\u007fb', 'a\u202eb', '../a', 'a/../b',
    'a/../../b', '..\\a', './a', 'a/./b', 'a//b', '/', 'a/', '//server/share', '\\\\server\\share',
    'file:///etc/passwd', 'https://example.test/a', 'javascript:alert(1)', 'content://x', '~/secret',
    '~user/a', '%2e%2e/secret', 'a%2fb', 'a%5cb', 'a%00b', 'C:relative', 'x'.repeat(1025)];
  for (const path of badPaths) {
    assert.equal(projectWireRecord(frame(11, { turn: 1, callId: 'c', files: [{ path }] })), undefined, path);
  }
  const filtered = projectWireRecord(frame(12, { turn: 2, callId: 'c2', files: [
    { path: '../secret.txt', description: '坏' },
    null,
    [],
    'out/string.txt',
    { path: 'out/b.md', description: 'B' },
    { path: 'out/a.md', description: 3 },
    { path: 'out/a.md', description: 'A' },
    { path: 'out/b.md', description: '重复' },
    { path: 'out/c.txt', description: 'bad\u0000desc' },
    { path: 'out/d.txt', description: 'D' }
  ] }));
  assert.ok(filtered);
  assert.deepEqual(plain(filtered.presentedDocuments), [
    { path: 'out/b.md', description: 'B' },
    { path: 'out/a.md', description: 'A' },
    { path: 'out/d.txt', description: 'D' }
  ]);
  assert.equal(filtered.fileName, 'out/b.md');

  const malformed = [
    undefined,
    {}, { turn: 1, callId: 'c' }, { turn: 1, callId: 'c', files: [] },
    { turn: 0, callId: 'c', files: [{ path: 'a' }] },
    { turn: -1, callId: 'c', files: [{ path: 'a' }] },
    { turn: 1.5, callId: 'c', files: [] },
    { turn: '1', callId: 'c', files: [{ path: 'a' }] },
    { turn: 1, callId: '', files: [{ path: 'a' }] },
    { turn: 1, callId: 3, files: [{ path: 'a' }] },
    { turn: 1, callId: 'bad\ncall', files: [{ path: 'a' }] },
    { turn: 1, callId: 'c', files: 'a' },
    { turn: 1, callId: 'c', files: [null] },
    { turn: 1, callId: 'c', files: [{}] },
    { turn: 1, callId: 'c', files: [{ path: '  ' }] },
    { turn: 1, callId: 'c', files: [{ path: 'out/a.md', description: 3 }] },
    { turn: 1, callId: 'c', files: [{ path: 'out/a.md', description: 'x\u0000' }] },
    { turn: 1, callId: 'c', files: [{ path: 'out/a.md' }, { path: '../b' }].concat(
      Array.from({ length: 256 }, (_, i) => ({ path: 'f' + i }))) }
  ];
  for (const data of malformed) {
    assert.equal(projectWireRecord(frame(13, data)), undefined, JSON.stringify(data));
  }
  assert.equal(applyDeliverableSlots(makeItem('ev-x', 'deliverable', 0), undefined, { type: 'deliverables/presented', standalone: true, slots: [] }), false);

  // 普通工具、消息与未知事件不能伪造交付物。
  const toolCall = projectWireRecord(ev(20, 'tool/call', { name: 'present', callId: 'c1',
    arguments: JSON.stringify({ files: [{ path: 'forged.txt' }] }), turn: 2, files: [{ path: 'forged.txt' }] }));
  assert.equal(toolCall.kind, 'tool');
  assert.equal(toolCall.presentedDocuments, undefined);
  assert.equal(toolCall.presentedTurn, undefined);
  assert.equal(toolCall.fileName, '');
  const toolResult = projectWireRecord(ev(21, 'tool/result', { turn: 2, callId: 'forged',
    files: [{ path: 'forged.txt' }], message: { source: { callId: 'forged' },
      content: [{ type: 'text', text: 'Presented forged.txt' }] } }));
  assert.equal(toolResult.kind, 'tool');
  assert.equal(toolResult.presentedDocuments, undefined);
  assert.equal(toolResult.fileName, '');
  const fakeMessage = projectWireRecord(ev(22, 'assistant/message', { turn: 2, callId: 'forged',
    files: [{ path: 'forged.txt' }], message: { content: [{ type: 'text', text: 'hi' }] } }));
  assert.equal(fakeMessage.kind, 'message');
  assert.equal(fakeMessage.presentedDocuments, undefined);
  assert.equal(fakeMessage.fileName, '');
  const unknown = projectWireRecord(ev(23, 'tool/fake-present', { turn: 2, callId: 'f', files: [{ path: 'forged.txt' }] }));
  assert.equal(unknown.presentedDocuments, undefined);
  assert.equal(unknown.fileName, '');

  // 相同记录重放与合并（双向）保留全部文件、callId 与 turn。
  const record = frame(30, { turn: 5, callId: 'call-5', files: [
    { path: 'out/a.md', description: 'A' }, { path: 'out/b.pdf', description: 'B' }] });
  const first = projectWireRecord(record);
  const second = projectWireRecord(record);
  for (const merged of [merge(first, second), merge(second, first)]) {
    assert.deepEqual(paths(merged.presentedDocuments), ['out/a.md', 'out/b.pdf']);
    assert.equal(merged.callId, 'call-5');
    assert.equal(merged.presentedTurn, 5);
    assert.equal(merged.fileName, 'out/a.md');
  }
  const prev = makeItem('ev-x', 'deliverable', 1);
  prev.presentedDocuments = [{ path: 'out/a.md', description: 'A' }, { path: 'out/b.pdf', description: 'B' }];
  prev.presentedTurn = 5;
  prev.callId = 'call-x';
  const next = makeItem('ev-x', 'deliverable', 1);
  next.presentedDocuments = [{ path: 'out/b.pdf', description: '' }, { path: 'out/c.txt', description: 'C' }];
  next.presentedTurn = 6;
  next.callId = 'call-x';
  const union = merge(prev, next);
  assert.deepEqual(plain(union.presentedDocuments), [
    { path: 'out/a.md', description: 'A' },
    { path: 'out/b.pdf', description: 'B' },
    { path: 'out/c.txt', description: 'C' }
  ]);
  assert.equal(union.fileName, 'out/a.md');
  assert.equal(union.presentedTurn, 6);
  const appended = [];
  appendOrMerge(appended, projectWireRecord(record));
  appendOrMerge(appended, projectWireRecord(record));
  assert.equal(appended.length, 1);
  assert.deepEqual(paths(appended[0].presentedDocuments), ['out/a.md', 'out/b.pdf']);

  // 历史分页合并保留全部文件。
  const older = projectHistory([record, frame(31, { turn: 6, callId: 'call-6',
    files: [{ path: 'out/c.txt' }, { path: 'out/d.txt' }] })]);
  const live = projectHistory([record]);
  const joined = historyWithPrefix(older, live);
  assert.equal(joined.length, 2);
  assert.deepEqual(paths(joined[0].presentedDocuments), ['out/a.md', 'out/b.pdf']);
  assert.deepEqual(paths(joined[1].presentedDocuments), ['out/c.txt', 'out/d.txt']);
  const partial = makeItem('ev-30', 'deliverable', 1);
  partial.callId = 'call-5';
  partial.presentedDocuments = [{ path: 'out/a.md', description: 'A' }];
  const olderPartial = [merge(partial, partial)];
  const joinedPartial = historyWithPrefix(olderPartial, live);
  assert.deepEqual(paths(joinedPartial[0].presentedDocuments), ['out/a.md', 'out/b.pdf']);

  // deliverablePaths 汇总所有文件、兼容旧 fileName、稳定去重并过滤无权限/不安全路径。
  const { Hub } = compilePaths(service);
  const instance = new Hub();
  instance.trajectoryList = [
    first,
    { kind: 'deliverable', fileName: 'out/legacy.txt', presentedDocuments: undefined },
    { kind: 'deliverable', fileName: '', presentedDocuments: [{ path: 'out/a.md', description: '重复' }] },
    { kind: 'deliverable', fileName: '../secret', presentedDocuments: undefined },
    { kind: 'deliverable', fileName: 'out/legacy.txt', presentedDocuments: undefined },
    { kind: 'message', fileName: 'out/ignored.txt', presentedDocuments: undefined }
  ];
  assert.deepEqual(plain(instance.deliverablePaths()), ['out/a.md', 'out/b.pdf', 'out/legacy.txt']);
}

function verifyMenu(source = deliverablesUi) {
  const actions = source.match(/@Builder\s+Actions\(item: PresentedDocument\) \{([\s\S]*?)\n  \}/);
  assert.ok(actions, '缺少交付物更多菜单');
  const body = actions[1];
  const copy = body.indexOf("'copy'");
  const share = body.indexOf("'share'");
  const save = body.indexOf("'save'");
  assert.ok(copy >= 0 && share > copy && save > share, '分享原文件须位于复制之后、保存原件之前');
  assert.match(body, /this\.Action\(item, 'share', WebUiGlyph\.SHARE, \$r\('app\.string\.mobile_files_share_original'\)\)/, '分享动作、图标与资源键');
  assert.match(body, /this\.Action\(item, 'save', WebUiGlyph\.NONE, \$r\('app\.string\.mobile_files_save_original'\)\)/, '保存原件保留');
  const menu = source.match(/private fileMenu\(item: PresentedDocument\): CustomPopupOptions \{([\s\S]*?)\n  \}/);
  assert.ok(menu, '缺少更多菜单弹窗配置');
  assert.ok(menu[1].includes('adaptiveMaterial(false, Light.GLASS_SHADE)'), '保持沉浸光感材质');
  assert.ok(menu[1].includes('if (!immersiveMaterialSupported()) { options.popupColor = Light.CARD_STRONG; }'), '不支持沉浸材质时回退');
  const column = actions[0].slice(actions[0].lastIndexOf('Column()'));
  assert.ok(!/\.height\(/.test(column), '菜单高度随内容自适应');
  assert.ok(source.includes(".width('100%').height(44)"), '菜单行保持 44 高度');
}

verify();
verifyMenu();
if (process.argv.includes('--self-test')) {
  const menuMutants = [
    ["      this.Action(item, 'share', WebUiGlyph.SHARE, $r('app.string.mobile_files_share_original'))", ''],
    ["'share', WebUiGlyph.SHARE", "'share', WebUiGlyph.COPY"]
  ];
  for (const [from, to] of menuMutants) {
    const mutant = deliverablesUi.replace(from, to);
    assert.notEqual(mutant, deliverablesUi, from);
    assert.throws(() => verifyMenu(mutant), assert.AssertionError, from);
  }
  const hubMutants = [
    ["if (seen.indexOf(path) >= 0) {\n      continue;\n    }", ''],
    ["if (part === '..' || part === '.') {\n      return false;\n    }", "if (part === '.') {\n      return false;\n    }"],
    ["if (DELIVERABLE_UNSAFE_CHARS.test(path)) {\n    return false;\n  }", ''],
    ["if (turn === undefined || !Number.isSafeInteger(turn) || turn < 1) {\n    return false;\n  }",
      "if (turn === undefined) {\n    return false;\n  }"],
    ["if (docs.length === 0) {\n    return false;\n  }", "if (docs.length === 0) {\n    return true;\n  }"],
    ['item.presentedDocuments = docs;', 'item.presentedDocuments = [docs[0]];'],
    ["if (descField !== undefined && typeof descField !== 'string') {\n      continue;\n    }",
      "if (false) {\n      continue;\n    }"],
    ["} else if (kind === TrajectoryKind.DELIVERABLE) {",
      "} else if (data !== undefined && getArray(data, 'files') !== undefined) {"],
    ['const docs: PresentedDocument[] | undefined = item.presentedDocuments;',
      'const docs: PresentedDocument[] | undefined = item.presentedDocuments === undefined ? undefined : [item.presentedDocuments[0]];']
  ];
  for (const [from, to] of hubMutants) {
    if (from === to) {
      continue;
    }
    const mutant = hub.replace(from, to);
    assert.notEqual(mutant, hub, from);
    assert.throws(() => verify(mutant, model), assert.AssertionError, from);
  }
  for (const [from, to] of [
    ['merged.presentedDocuments = mergedDocs;', 'merged.presentedDocuments = nextDocs !== undefined ? nextDocs : previousDocs;'],
    ['merged.fileName = mergedDocs[0].path;', '']
  ]) {
    const mutant = model.replace(from, to);
    assert.notEqual(mutant, model, from);
    assert.throws(() => verify(hub, mutant), assert.AssertionError, from);
  }
}
console.log('PASS 多文件交付物投影：严格校验、稳定去重、安全路径、防伪造、重放合并分页与路径清单');