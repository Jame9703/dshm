#!/usr/bin/env node
/** 用合成工具帧验证结果投影和同一 callId 的合并，不访问文档服务或用户数据。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const hub = read('appstate/src/main/ets/store/SessionHub.ets');
const trajectory = read('appstate/src/main/ets/model/Trajectory.ets');
const replies = read('appstate/src/main/ets/model/QuestionReply.ets');
const shapes = read('dshcompat/src/main/ets/EventShape.ets');
const json = read('connection/src/main/ets/protocol/JsonValue.ets');
const labels = read('appstate/src/main/ets/model/Present.ets');

function method(source, name) {
  const match = source.match(new RegExp('function ' + name + '\\([\\s\\S]*?^\\}', 'm'));
  assert.ok(match, '缺少函数 ' + name);
  return match[0];
}
function enumOf(source, name) {
  const start = source.indexOf('export enum ' + name + ' {');
  const block = source.slice(start, source.indexOf('\n}', start));
  return Object.fromEntries([...block.matchAll(/(\w+)\s*=\s*'([^']+)'/g)].map(m => [m[1], m[2]]));
}
function verify(service, model) {
  const table = shapes.match(/export const SESSION_EVENT_SHAPES:[\s\S]*?^\];/m)?.[0];
  assert.ok(table);
  const source = [
    json, replies.replace(/^import .*$/gm, ''), table, method(shapes, 'slotBinding'), method(labels, 'toolStateLabel'),
    ...['makeItem', 'mergeTrajectoryItem'].map(name => method(model, name)),
    ...['projectWireRecord', 'resolveSlot', 'splitBlocks', 'isToolCallBlock', 'isReasoningBlock',
      'submittedPlanOf', 'boolSlot', 'applyToolSlots', 'textFromBlocks', 'asText'].map(name => method(service, name)),
    'const eventShapeOf = type => SESSION_EVENT_SHAPES.find(row => row.type === type);',
    '({ projectWireRecord, mergeTrajectoryItem, toolStateLabel })'
  ].join('\n').replaceAll('export ', '');
  const { projectWireRecord, mergeTrajectoryItem, toolStateLabel } = runInNewContext(stripTypeScriptTypes(source), {
    ContentSlot: enumOf(shapes, 'ContentSlot'), TrajectoryKind: enumOf(model, 'TrajectoryKind'),
    ToolState: enumOf(model, 'ToolState'), Speaker: enumOf(model, 'Speaker'),
    isAuditEventType: () => false, isUserAuthoredEvent: () => false, isSystemAuthoredEvent: () => false,
    isConversationVisibleEvent: () => true, classifyEventType: () => 'tool', familyKind: kind => kind
  });
  const callId = 'fixture-call';
  const frame = (type, data) => projectWireRecord({ type: 'event', event: { type, data } });
  const start = name => frame('tool/call', { name, callId, arguments: '{}' });
  const result = (content, flags = {}, extra = {}) => frame('tool/result', {
    message: { role: 'tool', source: { kind: 'tool', callId }, toolCallId: callId, content, ...flags },
    ...extra
  });
  const reveal = (type, data, seq) => projectWireRecord({ type:'event', event: { type, data, seq } });
  const opening = reveal('tool/call', { turn: 3, callId, name: 'doc_reveal', arguments: '{"path":"/test/demo.docx"}' }, 8);
  const receipt = { role: 'tool', source: { kind: 'tool', callId }, toolCallId: callId, isError: false,
    content: [{ type: 'text', text: '已请求文档查看器打开 /test/demo.docx（锚点 docx:p:2）。' }] };
  const close = (message, extra = {}, seq = 9) => reveal('tool/result', { turn: 3, message, ...extra }, seq);
  for (const pair of [[opening, close(receipt)], [close(receipt), opening]]) {
    const done = mergeTrajectoryItem(...pair);
    assert.equal(done.toolSuccessTurn, 3);
    assert.equal(done.toolCallTurn, 3);
    assert.equal(done.toolName, 'doc_reveal');
  }
  for (const invalid of [close(receipt, {}, 0), close(receipt, {parentCallId:'nested'}),
    close({...receipt, isError:true}), close({...receipt, isError:undefined}), close(receipt, {turn:0}),
    close(receipt, {error:{}}), close({...receipt,source:{kind:'other',callId}})]) {
    assert.equal(invalid.toolSuccessTurn,undefined);
  }
  const errorText = 'Error: 文档服务拒绝执行（403）：Document is outside the authorized workspace';
  const output = [{ type: 'text', text: errorText }];
  const call = start('doc_read');
  const failed = result(output, { isError: true });
  assert.equal(call.toolState, 'running');
  assert.equal(failed.id, call.id);
  assert.equal(failed.toolState, 'failed', '普通 Error 没有额外 error.name/code 也要判为失败');
  assert.equal(failed.expanded, true);
  const refusal = result(output, { isError:true }, {error: {code: 'SANDBOX_ESCALATION_REJECTED',name:'SandboxEscalationError'}});
  assert.equal(refusal.toolState, 'rejected');
  assert.equal(mergeTrajectoryItem(refusal, start('bash')).toolState, 'rejected');
  assert.equal(result(output,{isError:true},{error:{code:'SANDBOX_ESCALATION_UNAVAILABLE'}}).toolState,'failed');
  for (const merged of [mergeTrajectoryItem(call, failed), mergeTrajectoryItem(failed, call)]) {
    assert.equal(merged.toolName, 'doc_read');
    assert.equal(merged.toolOutput, errorText);
    assert.equal(merged.toolArgs, '{}');
    assert.equal(merged.toolState, 'failed');
    assert.equal(toolStateLabel(merged.toolState), '失败');
  }
  assert.equal(result([], { isError: true }).toolState, 'failed', '空输出也以结构化标志为准');
  assert.equal(result([{ type: 'text', text: '通知' }], { isError: true }).toolState, 'failed');
  const legacy = [{ type: 'tool-result', isError: true, content: output }];
  assert.equal(result(legacy).toolState, 'failed');
  assert.equal(result(legacy, { isError: false }).toolState, 'success', '明确的新协议标志优先');
  assert.equal(result(output, {}, { error: { code: 'TOOL_FAILED' } }).toolState, 'failed');
  for (const flags of [{ isError: false }, {}, { isError: 'true' }]) {
    const normal = mergeTrajectoryItem(start('shell'), result(output, flags));
    assert.equal(normal.toolState, 'success', '成功命令也可以输出 Error: 字样');
    assert.equal(normal.toolOutput, errorText);
    assert.equal(normal.expanded, false);
  }
  assert.equal(mergeTrajectoryItem(result(output, { isError: false }), call).toolState, 'success');
  assert.equal(mergeTrajectoryItem(failed, result(output, { isError: false })).toolState, 'success');
}

verify(hub, trajectory);
if (process.argv.includes('--self-test')) {
  for (const [from, to] of [
    ["item.toolSuccessTurn = resultTurn;", ""],
    ["getBoolean(getRecord(data, 'message'), 'isError')", 'undefined'],
    ['if (isError === true ||', "if (item.toolOutput.startsWith('Error:') ||"],
    ['boolSlot(data, shape, ContentSlot.TOOL_IS_ERROR) === true', 'false'],
    ["asText(errorCode.value) === 'SANDBOX_ESCALATION_REJECTED'", "false"],
    ['errorCode.found || errorName.found', 'false']
  ]) {
    const mutant = hub.replace(from, to);
    assert.notEqual(mutant, hub);
    assert.throws(() => verify(mutant, trajectory), assert.AssertionError, from);
  }
  assert.throws(() => verify(hub, trajectory.replace('|| lateCall ?', '?')), assert.AssertionError);
}
console.log('PASS 工具结果：文档 403、结构化失败、正常错误文本、兼容旧帧及乱序补齐');
