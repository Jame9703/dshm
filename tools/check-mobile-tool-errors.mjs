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
  const planCall = start('exit_plan_mode');
  const aborted = result([{type:'text',text:'aborted'}],{isError:true},
    {error:{name:'UserQuestionError',code:'ASK_ABORTED'}});
  for(const pair of [[planCall,aborted],[aborted,planCall]]) {
    const merged = mergeTrajectoryItem(...pair);
    assert.equal(merged.questionAborted,true);
    assert.equal(merged.toolState,'failed');
  }
  assert.equal(result([{type:'text',text:'ASK_ABORTED'}],{isError:true}).questionAborted,undefined);
  assert.equal(result([],{isError:false},{error:{name:'UserQuestionError',code:'ASK_ABORTED'}}).questionAborted,undefined);
  assert.equal(result([],{isError:true},{error:{name:'Other',code:'ASK_ABORTED'}}).questionAborted,undefined);
  const errorText = 'Error: 文档服务拒绝执行（403）：Document is outside the authorized workspace';
  const output = [{ type: 'text', text: errorText }];
  const terminal = start('terminal_read');
  const meta = { error:{name:'TerminalError',code:'NO_SESSION'} };
  const missing = result(output,{isError:true},meta);
  assert.equal(missing.terminalErrorCode, 'NO_SESSION');
  for (const pair of [[terminal,missing],[missing,terminal]]) {
    assert.equal(mergeTrajectoryItem(...pair).terminalErrorCode,'NO_SESSION');
  }
  assert.equal(result(output,{isError:false},meta).terminalErrorCode, undefined);
  assert.equal(result(output,{isError:true},{error:{name:'Other',code:'NO_SESSION'}}).terminalErrorCode,undefined);
  assert.equal(result([{type:'text',text:'Error: unknown PTY session pty-1'}],{isError:true}).terminalErrorCode,undefined);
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

  // 斜杠命令：command/run 与 command/done 靠 commandId 关联，不进入工具/轮次记账，也不产生消息正文。
  const wire = (type, data, seq, time) => projectWireRecord({ type: 'event', event: { type, data, seq, time } });
  const cmdId = 'cmd-1';
  const runFrame = wire('command/run', { commandId: cmdId, name: 'goal', args: ' 完成 X  ', source: { kind: 'user' } }, 11, 100);
  assert.ok(runFrame, 'source.kind=user 的 command/run 必须投影');
  assert.equal(runFrame.id, 'ev-command-' + cmdId, '按 commandId 稳定配对，不依赖相邻序号');
  assert.equal(runFrame.kind, 'message');
  assert.equal(runFrame.speaker, 'system');
  assert.equal(runFrame.internal, true);
  assert.equal(runFrame.body, '');
  assert.equal(runFrame.commandName, 'goal');
  assert.equal(runFrame.goalInput, '/goal 完成 X', '只对 goal 保留去尾空白的原始输入');
  assert.equal(runFrame.commandState, undefined);
  assert.equal(runFrame.commandResult, undefined);
  assert.equal(runFrame.toolArgs, '');
  const doneFrame = wire('command/done', { commandId: cmdId, kind: 'error', text: '错误：命令执行失败' }, 12, 200);
  assert.ok(doneFrame, 'command/done 错误回执必须投影');
  assert.equal(doneFrame.id, runFrame.id);
  assert.equal(doneFrame.kind, 'message');
  assert.equal(doneFrame.speaker, 'system');
  assert.equal(doneFrame.internal, true);
  assert.equal(doneFrame.body, '', '错误提示只留在 commandResult，不生成消息正文');
  assert.equal(doneFrame.reasoning, '');
  assert.equal(doneFrame.toolOutput, '');
  assert.equal(doneFrame.commandName, undefined);
  assert.equal(doneFrame.goalInput, undefined);
  assert.equal(doneFrame.commandState, 'error');
  assert.equal(doneFrame.commandResult, '错误：命令执行失败');
  for (const merged of [mergeTrajectoryItem(runFrame, doneFrame), mergeTrajectoryItem(doneFrame, runFrame)]) {
    assert.equal(merged.id, runFrame.id);
    assert.equal(merged.kind, 'message');
    assert.equal(merged.speaker, 'system');
    assert.equal(merged.internal, true);
    assert.equal(merged.body, '');
    assert.equal(merged.commandName, 'goal');
    assert.equal(merged.goalInput, '/goal 完成 X');
    assert.equal(merged.commandState, 'error');
    assert.equal(merged.commandResult, '错误：命令执行失败');
    assert.equal(merged.at, 100, '合并锚点应回到 command/run 的时间');
  }
  const successDone = wire('command/done', { commandId: cmdId, kind: 'success', text: '' }, 13, 180);
  assert.equal(successDone.commandState, 'success');
  assert.equal(successDone.commandResult, '');
  assert.equal(mergeTrajectoryItem(successDone, runFrame).commandState, 'success', '乱序时成功状态不丢失');
  const emptyError = wire('command/done', { commandId: 'cmd-empty-error', kind: 'error' }, 14, 210);
  assert.equal(emptyError.commandState, 'error');
  assert.equal(emptyError.commandResult, '', '缺失 text 的错误回执也只留空结果，不落回正文');
  const malformedText = wire('command/done', { commandId: 'cmd-bad-text', kind: 'success', text: { secret: 'x' } }, 15, 220);
  assert.equal(malformedText.commandResult, '');
  assert.equal(malformedText.body, '');
  const otherRun = wire('command/run', { commandId: 'cmd-compact', name: 'compact', args: ' --secret-arg ', source: { kind: 'user' } }, 16, 300);
  assert.ok(otherRun);
  assert.equal(otherRun.commandName, 'compact');
  assert.equal(otherRun.goalInput, undefined, '非 goal 命令不保留参数');
  assert.equal(otherRun.body, '');
  assert.ok(!JSON.stringify(otherRun).includes('--secret-arg'), '非目标命令参数不得藏在其他字段');
  const altDone = wire('command/done', { commandId: 'cmd-compact', kind: 'success', text: '' }, 17, 310);
  assert.equal(altDone.id, otherRun.id);
  assert.notEqual(otherRun.id, runFrame.id, '不同 commandId 不共用条目');
  assert.notEqual(wire('command/run', { commandId: cmdId, name: 'status', source: { kind: 'user' } }, 18, 320).id,
    altDone.id);
  const goalNoArgs = wire('command/run', { commandId: 'cmd-goal-empty', name: 'goal', args: '  ', source: { kind: 'user' } }, 19, 330);
  assert.equal(goalNoArgs.goalInput, '/goal', '空参数不保留尾随空白');
  assert.ok(wire('command/run', { commandId: 'x'.repeat(256), name: 'status', source: { kind: 'user' } }, 20, 340));
  const badFrames = [
    wire('command/run', { name: 'goal', source: { kind: 'user' } }, 21, 0),
    wire('command/run', { commandId: '', name: 'goal', source: { kind: 'user' } }, 21, 0),
    wire('command/run', { commandId: 'bad id', name: 'goal', source: { kind: 'user' } }, 21, 0),
    wire('command/run', { commandId: 'bad\nid', name: 'goal', source: { kind: 'user' } }, 21, 0),
    wire('command/run', { commandId: 'bad\tid', name: 'goal', source: { kind: 'user' } }, 21, 0),
    wire('command/run', { commandId: 'x'.repeat(257), name: 'goal', source: { kind: 'user' } }, 21, 0),
    wire('command/run', { commandId: 'bad\u0000id', name: 'goal', source: { kind: 'user' } }, 21, 0),
    wire('command/run', { commandId: cmdId, name: 'goal', source: { kind: 'user' } }, 0, 0),
    wire('command/run', { commandId: cmdId, name: 'goal', source: { kind: 'user' } }, undefined, 0),
    wire('command/run', { commandId: cmdId, name: 'goal' }, 21, 0),
    wire('command/run', { commandId: cmdId, name: 'goal', source: 'user' }, 21, 0),
    wire('command/run', { commandId: cmdId, name: 'goal', source: [] }, 21, 0),
    wire('command/run', { commandId: cmdId, name: 'goal', source: { kind: 'assistant' } }, 21, 0),
    wire('command/run', { commandId: cmdId, name: 'goal', source: { kind: 'tool' } }, 21, 0),
    wire('command/run', { commandId: cmdId, name: '', source: { kind: 'user' } }, 21, 0),
    wire('command/run', { commandId: cmdId, source: { kind: 'user' } }, 21, 0),
    wire('command/run', { commandId: cmdId, name: 'a b', source: { kind: 'user' } }, 21, 0),
    wire('command/run', { commandId: cmdId, name: 'a/b', source: { kind: 'user' } }, 21, 0),
    wire('command/run', { commandId: cmdId, name: 'a\nb', source: { kind: 'user' } }, 21, 0),
    wire('command/run', { commandId: cmdId, name: 'a\u0000b', source: { kind: 'user' } }, 21, 0),
    wire('command/run', { commandId: cmdId, name: 'x'.repeat(129), source: { kind: 'user' } }, 21, 0),
    wire('command/run', { commandId: cmdId, name: 12, source: { kind: 'user' } }, 21, 0),
    wire('command/done', { commandId: cmdId, kind: 'failure', text: 'x' }, 22, 0),
    wire('command/done', { commandId: cmdId, text: 'x' }, 22, 0),
    wire('command/done', { commandId: cmdId, kind: 1, text: 'x' }, 22, 0),
    wire('command/done', { commandId: cmdId, kind: 'running', text: 'x' }, 22, 0),
    wire('command/done', { kind: 'success', text: 'x' }, 22, 0),
    wire('command/done', { commandId: 'bad id', kind: 'success', text: 'x' }, 22, 0),
    wire('command/done', { commandId: cmdId, kind: 'success', text: 'x' }, 0, 0),
    projectWireRecord({ type: 'event', event: { type: 'command/run', seq: 23, time: 0 } }),
    projectWireRecord({ type: 'event', event: { type: 'command/done', seq: 23, time: 0 } })
  ];
  for (const invalid of badFrames) {
    assert.equal(invalid, undefined, '坏输入不得产生命令条目');
  }
}

verify(hub, trajectory);
if (process.argv.includes('--self-test')) {
  for (const [from, to] of [
    ["item.toolSuccessTurn = resultTurn;", ""],
    ["getBoolean(getRecord(data, 'message'), 'isError')", 'undefined'],
    ['if (isError === true ||', "if (item.toolOutput.startsWith('Error:') ||"],
    ['boolSlot(data, shape, ContentSlot.TOOL_IS_ERROR) === true', 'false'],
    ["asText(errorCode.value) === 'SANDBOX_ESCALATION_REJECTED'", "false"],
    ['errorCode.found || errorName.found', 'false'],
    ["if (getString(getRecord(data, 'source'), 'kind') !== 'user' || !name || name.length > 128 ||", 'if (!name || name.length > 128 ||'],
    ['|| !name || name.length > 128 ||', '|| !name ||'],
    ["if (name === 'goal') { row.goalInput = '/goal' + (getString(data, 'args') ?? '').trimEnd(); }", "if (name === 'goal') { row.goalInput = '/goal' + (getString(data, 'args') ?? ''); }"],
    ["if (name === 'goal') { row.goalInput", "if (name !== '') { row.goalInput"],
    [String.raw`if (!Number.isSafeInteger(seq) || seq < 1 || !id || id.length > 256 || /[\s\x00-\x1F\x7F]/.test(id)) {`, 'if (!Number.isSafeInteger(seq) || seq < 1) {'],
    ["const row = makeItem('ev-command-' + id, TrajectoryKind.MESSAGE, time);", "const row = makeItem('ev-' + seq, TrajectoryKind.MESSAGE, time);"],
    ['    row.speaker = Speaker.SYSTEM;\n    row.internal = true;\n    if (eventType === \'command/run\') {', '    row.speaker = Speaker.SYSTEM;\n    if (eventType === \'command/run\') {'],
    ["if (kind !== 'success' && kind !== 'error') { return undefined; }", 'if (false) { return undefined; }'],
    ["row.commandResult = getString(data, 'text') ?? '';", "row.commandResult = '';"],
    ["      row.commandState = kind;\n      row.commandResult = getString(data, 'text') ?? '';", "      row.commandState = kind;\n      row.commandResult = getString(data, 'text') ?? '';\n      row.body = row.commandResult;"]
  ]) {
    const mutant = hub.replace(from, to);
    assert.notEqual(mutant, hub);
    assert.throws(() => verify(mutant, trajectory), assert.AssertionError, from);
  }
  for (const [from, to] of [
    ['if (previous.commandName || next.commandName || previous.commandState || next.commandState) {', 'if (false) {'],
    ['merged.commandName = previous.commandName ?? next.commandName;', 'merged.commandName = next.commandName;'],
    ['merged.goalInput = previous.goalInput ?? next.goalInput;', 'merged.goalInput = next.goalInput;'],
    ['merged.commandState = next.commandState ?? previous.commandState;', 'merged.commandState = previous.commandState;'],
    ['merged.commandResult = next.commandResult ?? previous.commandResult;', 'merged.commandResult = previous.commandResult;'],
    ['merged.at = previous.commandName ? previous.at : next.at;', '']
  ]) {
    const mutant = trajectory.replace(from, to);
    assert.notEqual(mutant, trajectory);
    assert.throws(() => verify(hub, mutant), assert.AssertionError, from);
  }
  assert.throws(() => verify(hub, trajectory.replace('|| lateCall ?', '?')), assert.AssertionError);
}
console.log('PASS 工具结果：文档 403、结构化失败、正常错误文本、兼容旧帧及乱序补齐');
