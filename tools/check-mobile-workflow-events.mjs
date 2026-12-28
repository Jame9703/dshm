#!/usr/bin/env node
/**
 * 离线校验 .52 工作流相关的 4 个持久事件已登记为「已认识」，
 * 同时不干扰通用会话投影。只读取仓内源码，不访问 dist、网络、设备或用户数据。
 * 用法：node tools/check-mobile-workflow-events.mjs [--self-test]
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const events = read('dshcompat/src/main/ets/RemoteEvents.ets');
const shapes = read('dshcompat/src/main/ets/EventShape.ets');
const hub = read('appstate/src/main/ets/store/SessionHub.ets');

const WORKFLOW_TYPES = [
  'tool-workflow/run-start',
  'tool-workflow/agent-start',
  'tool-workflow/agent-end',
  'tool-workflow/run-end'
];

function compileEvents(source) {
  const stripped = source.replace(/^export /gm, '');
  const js = stripTypeScriptTypes(stripped, { mode: 'transform' });
  const ctx = {};
  runInNewContext(js + ';this.api = { isKnownEventType, classifyEventType, isConversationVisibleEvent, '
    + 'isUserAuthoredEvent, isSystemAuthoredEvent, isAuditEventType, isSessionListEvent, isForwardedEvent, '
    + 'mayChangeTurnState, mayChangeSessionTitle, mayChangeSubagentRoster, KNOWN_EVENT_TYPE_COUNT, EventFamily };', ctx);
  return ctx.api;
}

function measuredShapeCount(source) {
  const block = source.match(/export const SESSION_EVENT_SHAPES:[\s\S]*?^\];/m);
  assert.ok(block, '缺少 SESSION_EVENT_SHAPES 表');
  return (block[0].match(/\btype: '[^']+'/g) || []).length;
}

function verify(eventsSource = events, hubSource = hub, shapesSource = shapes) {
  const api = compileEvents(eventsSource);
  for (const type of WORKFLOW_TYPES) {
    assert.equal(api.isKnownEventType(type), true, '工作流事件必须已登记，避免 noteUnknown：' + type);
    assert.equal(api.classifyEventType(type), api.EventFamily.MESSAGE, '工作流事件应归入 MESSAGE 族：' + type);
    assert.equal(api.isConversationVisibleEvent(type), false, '工作流事件不得进入对话可见内容：' + type);
    assert.equal(api.isUserAuthoredEvent(type), false, '工作流事件不得当作用户消息：' + type);
    assert.equal(api.isSystemAuthoredEvent(type), false, '工作流事件不得当作系统消息：' + type);
    assert.equal(api.isAuditEventType(type), false, '工作流事件不是审计跳过项：' + type);
    assert.equal(api.isSessionListEvent(type), false);
    assert.equal(api.isForwardedEvent(type), false);
    assert.equal(api.mayChangeTurnState(type), false);
    assert.equal(api.mayChangeSessionTitle(type), false);
    assert.equal(api.mayChangeSubagentRoster(type), false);
  }
  // 未登记类型仍必须被判为未知，未知检测入口不能被放宽
  assert.equal(api.isKnownEventType('tool-workflow/unknown'), false);
  assert.equal(api.isKnownEventType('brand/new-event'), false);
  // 形状表与槽位已知类型计数保持同步（Trajectory.test.ets 的既有断言）
  const shapeCount = measuredShapeCount(shapesSource);
  assert.equal(shapeCount, 32, '既有槽位形状表条数应为 32');
  assert.equal(api.KNOWN_EVENT_TYPE_COUNT, shapeCount, '已知计数不得因专用投影事件漂移');
  // 用户消息与工具 Activity 相关分类保持不变
  assert.equal(api.classifyEventType('user/message'), api.EventFamily.MESSAGE);
  assert.equal(api.isConversationVisibleEvent('user/message'), true);
  assert.equal(api.isUserAuthoredEvent('user/message'), true);
  assert.equal(api.classifyEventType('tool/call'), api.EventFamily.TOOL);
  assert.equal(api.classifyEventType('tool/result'), api.EventFamily.TOOL);
  assert.equal(api.isConversationVisibleEvent('tool/call'), true);
  // SessionHub 必须保留专用折叠前的提前返回，这 4 个事件不得落入普通轨迹行
  const project = hubSource.match(/export function projectWireRecord\([\s\S]*?^}/m);
  assert.ok(project, '缺少 projectWireRecord');
  assert.match(project[0],
    /if \(eventType === 'tool-workflow\/run-start' \|\| eventType === 'tool-workflow\/agent-start' \|\|\s*eventType === 'tool-workflow\/agent-end' \|\| eventType === 'tool-workflow\/run-end'\) \{\s*return undefined;\s*\}/);
  return api;
}

verify();
console.log('mobile workflow events ok');

if (process.argv.includes('--self-test')) {
  const mutations = [
    ['drop workflow from known list', events,
      "  'tool-workflow/agent-end',\n  'tool-workflow/run-end'\n];",
      "  'tool-workflow/agent-end'\n];"],
    ['classify workflow as tool family', events,
      "'tool-workflow/run-start': EventFamily.MESSAGE",
      "'tool-workflow/run-start': EventFamily.TOOL"],
    ['count workflow in shape-backed list', events,
      "'permission/preset', 'sandbox/mode', 'approval/policy'",
      "'tool-workflow/run-start', 'permission/preset', 'sandbox/mode', 'approval/policy'"],
    ['weaken unknown detection', events,
      'return KNOWN_EVENT_TYPES.indexOf(name) >= 0 || WORKFLOW_EVENT_TYPES.indexOf(name) >= 0;',
      'return true;'],
    ['drop hub workflow early return', hub,
      "if (eventType === 'tool-workflow/run-start' || eventType === 'tool-workflow/agent-start' ||\n    eventType === 'tool-workflow/agent-end' || eventType === 'tool-workflow/run-end') {\n    return undefined;\n  }",
      'if (false) {\n    return undefined;\n  }']
  ];
  for (const [name, target, from, to] of mutations) {
    assert.ok(target.includes(from), 'mutation anchor missing: ' + name);
    const mutated = target.replace(from, to);
    assert.notEqual(mutated, target, 'mutation no-op: ' + name);
    const args = target === events ? [mutated, hub, shapes]
      : target === hub ? [events, mutated, shapes] : [events, hub, mutated];
    assert.throws(() => verify(...args), { name: 'AssertionError' }, name);
  }
  console.log('workflow events self-test ok (' + mutations.length + ' mutations)');
}