#!/usr/bin/env node
/** 在隔离 VM 回放五种子代理工具静态回执。不连接、不跳转、不执行指令、不访问设备或剪贴板。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const mobile = name => read('phone/src/main/ets/mobile/' + name + '.ets');
const source = mobile('MobileAgentReceipt');
const json = read('connection/src/main/ets/protocol/JsonValue.ets');
const mask = mobile('MobileSecretDisplay');

function compile(raw) {
  const code = [json, mask, raw, '({agentReceipt,maskedDisplay})'].join('\n')
    .replace(/^import .*;$/gm, '').replaceAll('export ', '');
  return runInNewContext(stripTypeScriptTypes(code), {
    ToolState: { SUCCESS: 'success' }, TrajectoryKind: { TOOL: 'tool' }
  });
}

const capacity = 'Subagent capacity: running=0, limit=8';
const make = (toolName, args, toolOutput) => ({
  id: 'ev-call-result', callId: 'result', kind: 'tool', toolName,
  toolArgs: JSON.stringify(args), toolOutput,
  cardCall: true, toolSingleText: true, toolCallTurn: 1, toolSuccessTurn: 1, toolState: 'success'
});
const row = (title, detail, status, primary = false) => ({ title, detail, status, primary });
const receipt = (kind, rows, running = -1, limit = -1) => ({ kind, rows, running, limit });

function verify(raw) {
  assert.doesNotMatch(raw, /@kit\.|fileIo|sendPrompt|copyMobileText|startTerminal|openExternal|console\.|fetch\(|WebSocket|clipboard|router\.|promptAction/);
  const { agentReceipt, maskedDisplay } = compile(raw);
  const result = item => {
    const value = agentReceipt(item);
    return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
  };
  const call = (toolName, args, text) => result(make(toolName, args, text));

  // 真实 list_agents 样例：容量头 + 主代理
  const agentsSample = make('list_agents', {}, capacity + '\nlead [running] — root agent');
  const before = JSON.stringify(agentsSample);
  assert.deepEqual(result(agentsSample), receipt('agents', [row('lead', 'root agent', 'running', true)], 0, 8));
  assert.equal(JSON.stringify(agentsSample), before, '原始回执仍可查看');
  assert.deepEqual(call('list_agents', {}, [
    'Subagent capacity: running=2, limit=8',
    'lead [running] — root agent',
    'reviewer [inactive] — code review',
    'reviewer/checker [corrupt] — broken branch',
    'worker [unsupported] — old bridge',
    'lost [unavailable] — missing session'
  ].join('\n')), receipt('agents', [
    row('lead', 'root agent', 'running', true),
    row('reviewer', 'code review', 'inactive'),
    row('reviewer/checker', 'broken branch', 'corrupt'),
    row('worker', 'old bridge', 'unsupported'),
    row('lost', 'missing session', 'unavailable')
  ], 2, 8));
  assert.deepEqual(call('list_agents', {}, 'sess-1 [inactive] parent=root depth=1 — old child'),
    receipt('agents', [row('sess-1', 'old child', 'inactive')]));
  assert.deepEqual(call('list_agents', {}, 'lead [running]'),
    receipt('agents', [row('lead', '', 'running', true)]));
  assert.deepEqual(call('list_agents', {}, '(no subagents)'), receipt('agents', []));
  assert.deepEqual(call('list_agents', {}, capacity + '\n(no subagents)'), receipt('agents', [], 0, 8));
  const cleanAgent = call('list_agents', {}, capacity + '\nl\x1b[31mead [running] — r\x1b[32moot agent\u202e');
  assert.deepEqual(cleanAgent, receipt('agents', [row('lead', 'root agent', 'running', true)], 0, 8));

  const secret = 'sk-' + 'A1'.repeat(14);
  const maskedAgents = call('list_agents', {}, capacity + '\n' + secret + ' [running] — note ' + secret);
  assert.equal(maskedAgents.rows[0].title, maskedDisplay(secret));
  assert.equal(maskedAgents.rows[0].detail, maskedDisplay('note ' + secret));
  assert.ok(!JSON.stringify(maskedAgents).includes(secret));
  const embedded = secret.slice(0, 2) + '\x1b[31m' + secret.slice(2) + '\x1b[0m';
  const maskedBody = call('list_agents', {}, capacity + '\nlead [running] — note ' + embedded);
  assert.equal(maskedBody.rows[0].detail, maskedDisplay('note ' + secret));
  assert.ok(!JSON.stringify(maskedBody).includes(secret));

  for (const text of [
    '', capacity, capacity + '\n', capacity + '\nlead [idle] — x',
    capacity + '\nlead [running] — x\n', capacity + '\nlead [running] — x\n[output truncated]',
    capacity + '\nlead [running] parent=x depth=y — x',
    capacity + '\nlead [running] — ' + 'x'.repeat(1025),
    capacity.replace('running=0', 'running=x') + '\nlead [running] — root agent',
    capacity.replace('limit=8', 'limit=9007199254740992') + '\nlead [running] — root agent'
  ]) assert.equal(call('list_agents', {}, text), undefined, JSON.stringify(text.slice(0, 80)));
  const manyAgents = Array.from({ length: 64 }, (_, i) => 'a' + i + ' [inactive] — d').join('\n');
  assert.equal(call('list_agents', {}, capacity + '\n' + manyAgents).rows.length, 64);
  assert.equal(call('list_agents', {}, capacity + '\n' + manyAgents + '\nextra [inactive] — d'), undefined);
  assert.equal(call('list_agents', {}, Array.from({ length: 65 }, (_, i) => 'a' + i + ' [inactive]').join('\n')), undefined);

  // list_subagent_models 无参：真实 provider 样例，不把 provider 当模型
  assert.deepEqual(call('list_subagent_models', {}, 'deveco-code — DevEco Code'),
    receipt('providers', [row('deveco-code', 'DevEco Code', '')]));
  assert.deepEqual(call('list_subagent_models', {}, '(no LLM providers)'), receipt('providers', []));
  assert.deepEqual(call('list_subagent_models', {}, 'one — One\ntwo — Two — Extra'),
    receipt('providers', [row('one', 'One', ''), row('two', 'Two — Extra', '')]));
  assert.deepEqual(call('list_subagent_models', {}, 'p — D\x1b[31mev\x1b[0m'),
    receipt('providers', [row('p', 'Dev', '')]));
  assert.deepEqual(call('list_subagent_models', {}, 'p — N ' + secret),
    receipt('providers', [row('p', maskedDisplay('N ' + secret), '')]));
  assert.ok(!JSON.stringify(call('list_subagent_models', {}, 'p — N ' + secret)).includes(secret));
  for (const text of [
    '', 'deveco-code', 'deveco-code — ', 'deveco-code/model — Model',
    'p — ' + 'x'.repeat(1025), 'p — x\n', '(no LLM providers)\n',
    Array.from({ length: 65 }, (_, i) => 'p' + i + ' — n').join('\n')
  ]) assert.equal(call('list_subagent_models', {}, text), undefined, JSON.stringify(text.slice(0, 80)));
  assert.deepEqual(call('list_subagent_models', { provider: '' }, 'deveco-code — DevEco Code'),
    receipt('providers', [row('deveco-code', 'DevEco Code', '')]));
  for (const args of [{ model: 'x' }, { provider: 7 }, { provider: ' ', model: '' }]) {
    assert.equal(call('list_subagent_models', args, 'deveco-code — DevEco Code'), undefined, JSON.stringify(args));
  }
  assert.equal(call('list_subagent_models', { provider: 'deveco-code', model: 7 }, 'deveco-code — DevEco Code'), undefined);

  // 仅 provider：模型列表；模型 ID 可含斜杠，文字说明保留
  assert.deepEqual(call('list_subagent_models', { provider: 'deveco-code' },
    'deveco-code/deepseek-v4 — DeepSeek V4: fast'),
    receipt('models', [row('deveco-code/deepseek-v4', 'DeepSeek V4: fast', '')]));
  assert.deepEqual(call('list_subagent_models', { provider: 'deveco-code' },
    'deveco-code/org/deepseek-v4 — Org DeepSeek: long\nsecond/m — Second — Extra'),
    undefined, '模型行不得省略 provider/ 前缀');
  assert.deepEqual(call('list_subagent_models', { provider: 'deveco-code' },
    'deveco-code/org/deepseek-v4 — Org DeepSeek: long\ndeveco-code/m2 — M2 — Extra'),
    receipt('models', [
      row('deveco-code/org/deepseek-v4', 'Org DeepSeek: long', ''),
      row('deveco-code/m2', 'M2 — Extra', '')
    ]));
  assert.deepEqual(call('list_subagent_models', { provider: 'deveco-code' },
    '(no advertised models for deveco-code)'), receipt('models', []));
  assert.deepEqual(call('list_subagent_models', { provider: 'deveco-code', model: '' },
    'deveco-code/m — M'), receipt('models', [row('deveco-code/m', 'M', '')]));
  const maskedModels = call('list_subagent_models', { provider: 'deveco-code' },
    'deveco-code/' + secret + ' — Name ' + secret);
  assert.equal(maskedModels.rows[0].title, maskedDisplay('deveco-code/' + secret));
  assert.equal(maskedModels.rows[0].detail, maskedDisplay('Name ' + secret));
  assert.ok(!JSON.stringify(maskedModels).includes(secret));
  for (const text of [
    '', 'deveco-code — DevEco Code', 'deveco-codX/model — X',
    'deveco-code/org model — X', 'deveco-code/ — X', 'deveco-code/m — ',
    'deveco-code/m — X\n', 'deveco-code/m — ' + 'x'.repeat(1025),
    'deveco-code/m — X\n[output truncated]',
    Array.from({ length: 65 }, (_, i) => 'deveco-code/m' + i + ' — N').join('\n')
  ]) assert.equal(call('list_subagent_models', { provider: 'deveco-code' }, text), undefined, JSON.stringify(text.slice(0, 80)));

  // provider + model：仅解析 effort 列表，default 为主档
  const effortHead = 'deveco-code/org/deepseek-v4 — Org DeepSeek: long\nReasoning efforts:\n';
  const effortArgs = { provider: 'deveco-code', model: 'org/deepseek-v4' };
  assert.deepEqual(call('list_subagent_models', effortArgs,
    effortHead + 'low — Low\nhigh (default) — High: deep\nx — X — Y'),
    receipt('efforts', [
      row('low', 'Low', ''),
      row('high', 'High: deep', '', true),
      row('x', 'X — Y', '')
    ]));
  assert.deepEqual(call('list_subagent_models', effortArgs,
    effortHead + '(no advertised reasoning efforts)'), receipt('efforts', []));
  assert.deepEqual(call('list_subagent_models', effortArgs,
    effortHead + 'l\x1b[31mow\x1b[0m — Low'),
    receipt('efforts', [row('low', 'Low', '')]));
  const maskedEffort = call('list_subagent_models', effortArgs,
    effortHead + 'high (default) — High ' + secret);
  assert.equal(maskedEffort.rows[0].detail, maskedDisplay('High ' + secret));
  assert.equal(maskedEffort.rows[0].primary, true);
  assert.ok(!JSON.stringify(maskedEffort).includes(secret));
  const maxEfforts = effortHead + Array.from({ length: 64 }, (_, i) => 'e' + i + ' — E' + i).join('\n');
  assert.equal(call('list_subagent_models', effortArgs, maxEfforts).rows.length, 64);
  for (const text of [
    '', effortHead.replace('Reasoning efforts:', 'Other:') + 'low — Low',
    effortHead + 'low: Low', effortHead + 'low — Low\n',
    effortHead + 'low — Low\nhigh (default) — H\nother (default) — O',
    effortHead + 'e — ' + 'x'.repeat(1025),
    effortHead + Array.from({ length: 65 }, (_, i) => 'e' + i + ' — E' + i).join('\n'),
    effortHead + 'low — Low\n[output truncated]',
    'deveco-code/org/other — M\nReasoning efforts:\nlow — Low',
    'deveco-code/org/deepseek-v4 — \nReasoning efforts:\nlow — Low',
    'deveco-code/org/deepseek-v4 — ' + 'x'.repeat(1025) + '\nReasoning efforts:\nlow — Low'
  ]) assert.equal(call('list_subagent_models', effortArgs, text), undefined, JSON.stringify(text.slice(0, 80)));

  // wait_agent: timeout / ended / noProgress
  assert.deepEqual(call('wait_agent', {}, '{"timedOut":true}'),
    receipt('wait', [row('wait_agent', '', 'timeout')]));
  assert.deepEqual(call('wait_agent', { timeout_ms: 30000 }, '{"timedOut":false}'),
    receipt('wait', [row('wait_agent', '', 'ended')]));
  assert.deepEqual(call('wait_agent', {}, '{"timedOut":true,"noProgress":{"message":"No active ' + secret + '"}}'),
    receipt('wait', [row('wait_agent', maskedDisplay('No active ' + secret), 'noProgress')]));
  assert.ok(!JSON.stringify(call('wait_agent', {}, '{"timedOut":true,"noProgress":{"message":"' + secret + '"}}')).includes(secret));
  assert.deepEqual(call('wait_agent', {}, '{"timedOut":false,"noProgress":{"message":"stuck"}}'),
    receipt('wait', [row('wait_agent', 'stuck', 'noProgress')]));
  for (const args of [{ timeout_ms: 9999 }, { timeout_ms: 3600001 }, { timeout_ms: 10000.5 }, { timeout_ms: '30000' }]) {
    assert.equal(call('wait_agent', args, '{"timedOut":false}'), undefined, JSON.stringify(args));
  }
  for (const text of [
    '', '{}', '{"timedOut":1}', '{"timedOut":"yes"}', '[]', 'null',
    '{"timedOut":true', '{"noProgress":{"message":"x"}}',
    '{"timedOut":true,"noProgress":{}}', '{"timedOut":true,"noProgress":"x"}',
    '{"timedOut":true,"noProgress":{"message":7}}',
    '{"timedOut":true} ', ' {"timedOut":true}', '{"timedOut":true}\n',
    '[output truncated]', '{"timedOut":true,"noProgress":{"message":"' + 'x'.repeat(1025) + '"}}'
  ]) assert.equal(call('wait_agent', {}, text), undefined, JSON.stringify(text.slice(0, 80)));

  // send_message: delivered / accepted / queued
  const sendArgs = { agent: 'reviewer', message: 'continue ' + secret };
  const delivered = call('send_message', sendArgs, 'message delivered to agent reviewer');
  assert.deepEqual(delivered, receipt('delivery', [row('reviewer', maskedDisplay('continue ' + secret), 'delivered')]));
  assert.ok(!JSON.stringify(delivered).includes(secret));
  for (const status of ['accepted', 'queued', 'delivered']) {
    assert.deepEqual(call('send_message', sendArgs, '{"status":"' + status + '"}'),
      receipt('delivery', [row('reviewer', maskedDisplay('continue ' + secret), status)]));
  }
  assert.deepEqual(call('send_message', { agent_id: 'reviewer', message: 'hi' },
    'message delivered to agent reviewer'), receipt('delivery', [row('reviewer', 'hi', 'delivered')]));
  assert.deepEqual(call('send_message', { target: 'reviewer', message: 'hi' },
    'message delivered to agent reviewer'), receipt('delivery', [row('reviewer', 'hi', 'delivered')]));
  assert.deepEqual(call('send_message', { agent: 'reviewer', message: 'a\x1b[31mb\x1b[0m\u202ec' },
    'message delivered to agent reviewer'), receipt('delivery', [row('reviewer', 'abc', 'delivered')]));
  const maskedTarget = call('send_message', { agent: secret, message: 'hi' },
    'message delivered to agent ' + secret);
  assert.equal(maskedTarget.rows[0].title, maskedDisplay(secret));
  assert.ok(!JSON.stringify(maskedTarget).includes(secret));
  assert.equal(call('send_message', sendArgs, 'message delivered to agent reviewer\n'), undefined);
  assert.equal(call('send_message', sendArgs, 'message delivered to agent other'), undefined);
  assert.equal(call('send_message', sendArgs, '{"status":"sent"}'), undefined);
  assert.equal(call('send_message', sendArgs, '{"messageId":"m1"}'), undefined);
  assert.equal(call('send_message', sendArgs, '{}'), undefined);
  assert.equal(call('send_message', sendArgs, '{broken'), undefined);
  assert.equal(call('send_message', { message: 'hi' }, 'message delivered to agent reviewer'), undefined);
  assert.equal(call('send_message', { agent: 'reviewer' }, 'message delivered to agent reviewer'), undefined);
  assert.equal(call('send_message', { agent: ' ', message: 'hi' }, 'message delivered to agent  '), undefined);
  assert.equal(call('send_message', { agent: 'a b', message: 'hi' }, 'message delivered to agent a b'), undefined);
  assert.equal(call('send_message', { agent: 'a'.repeat(1000), message: 'hi' },
    'message delivered to agent ' + 'a'.repeat(1000)), undefined);

  // interrupt_agent: 固定 requested 回执
  assert.deepEqual(call('interrupt_agent', { agent: 'worker' }, 'interrupt requested for agent worker'),
    receipt('interrupt', [row('worker', '', 'requested')]));
  assert.deepEqual(call('interrupt_agent', { agent: 'worker' }, '{"previousStatus":"running"}'),
    receipt('interrupt', [row('worker', 'running', 'requested')]));
  assert.deepEqual(call('interrupt_agent', { agent: 'worker' }, '{"accepted":true}'),
    receipt('interrupt', [row('worker', '', 'requested')]));
  const maskedInterrupt = call('interrupt_agent', { agent: secret }, '{"previousStatus":"' + secret + '"}');
  assert.equal(maskedInterrupt.rows[0].title, maskedDisplay(secret));
  assert.equal(maskedInterrupt.rows[0].detail, maskedDisplay(secret));
  assert.ok(!JSON.stringify(maskedInterrupt).includes(secret));
  assert.deepEqual(call('interrupt_agent', { agent_id: 'worker' }, 'interrupt requested for agent worker'),
    receipt('interrupt', [row('worker', '', 'requested')]));
  for (const [args, text] of [
    [{}, 'interrupt requested for agent worker'],
    [{ agent: ' ' }, 'interrupt requested for agent  '],
    [{ agent: 'worker' }, 'interrupt requested for agent other'],
    [{ agent: 'worker' }, 'interrupt requested for agent worker\n'],
    [{ agent: 'worker' }, '{"accepted":false}'],
    [{ agent: 'worker' }, '{}'],
    [{ agent: 'worker' }, '{"previousStatus":7}'],
    [{ agent: 'worker' }, '{"accepted":true} '],
    [{ agent: 'worker' }, '{broken'],
    [{ agent: 'a'.repeat(1000) }, 'interrupt requested for agent ' + 'a'.repeat(1000)]
  ]) assert.equal(call('interrupt_agent', args, text), undefined, JSON.stringify(text.slice(0, 80)));

  // 单文本同轮守卫与输入大小
  const guardBase = make('send_message', { agent: 'reviewer', message: 'hi' }, 'message delivered to agent reviewer');
  for (const patch of [
    { id: 'ev-call-other' }, { callId: 'missing' }, { callId: '', id: 'ev-call-' },
    { kind: 'message' }, { toolName: 'unknown' }, { toolName: 'terminal_list' },
    { cardCall: false }, { toolSingleText: false }, { toolSingleText: undefined },
    { toolState: 'failed' }, { toolState: 'running' }, { toolDiffStatus: 'nested' },
    { toolCallTurn: 0, toolSuccessTurn: 0 }, { streaming: true },
    { toolCallTurn: -1, toolSuccessTurn: -1 }, { toolCallTurn: 1.5, toolSuccessTurn: 1.5 },
    { toolCallTurn: 2 }, { toolSuccessTurn: undefined },
    { toolArgs: '{broken' }, { toolArgs: '[]' },
    { toolOutput: 'x'.repeat(262145) },
    { toolArgs: JSON.stringify({ agent: 'reviewer', message: 'x'.repeat(33000) }) }
  ]) assert.equal(result({ ...guardBase, ...patch }), undefined, JSON.stringify(patch).slice(0, 80));
  assert.equal(result({ ...make('list_agents', {}, capacity + '\nlead [running] — root agent'), toolArgs: '[]' }), undefined);
}

verify(source);
if (process.argv.includes('--self-test')) {
  for (const [from, to] of [
    ['return maskedDisplay(value.replace', 'return (value.replace'],
    ["name === 'lead' || description === 'root agent'", 'false'],
    ["provider.indexOf('/') >= 0", 'false'],
    ['!line.startsWith(prefix)', 'false'],
    ['if (/\\s/.test(modelId) || !description.trim()) { return undefined; }',
      'if (!description.trim()) { return undefined; }'],
    ["plainRow(match[1], match[3], '', isDefault)", "plainRow(match[1], match[3], '', false)"],
    ['if (isDefault && defaults > 0) { return undefined; }', 'if (false) { return undefined; }'],
    ["lines[1] !== 'Reasoning efforts:'", 'false'],
    ['if (timedOut === undefined) { return undefined; }', 'if (false) { return undefined; }'],
    ["timedOut ? 'timeout' : 'ended'", "'ended'"],
    ["plainRow('wait_agent', message, 'noProgress', false)", "plainRow('wait_agent', message, 'ended', false)"],
    ['timeout < 10000 || timeout > 3600000', 'false'],
    ['if (text !== text.trim()) { return undefined; }', 'if (false) { return undefined; }'],
    ['if (previousStatus === undefined && accepted !== true) { return undefined; }',
      'if (false) { return undefined; }'],
    ["if (text !== 'message delivered to agent ' + target) { return undefined; }",
      'if (false) { return undefined; }'],
    ["if (status !== 'accepted' && status !== 'queued' && status !== 'delivered') { return undefined; }",
      'if (false) { return undefined; }'],
    ['item.toolState !== ToolState.SUCCESS', 'false'],
    ["item.id !== 'ev-call-' + item.callId", 'false'],
    ['!item.callId', 'false'],
    ['item.cardCall !== true', 'false'],
    ['item.toolSingleText !== true', 'false'],
    ['item.toolSuccessTurn !== item.toolCallTurn', 'false'],
    ["item.toolDiffStatus === 'nested'", 'false'],
    ['item.streaming ||', 'false ||'],
    ['item.toolCallTurn < 1', 'false'],
    ['!Number.isSafeInteger(item.toolCallTurn)', 'false'],
    ['item.toolArgs.length > 32768', 'false'],
    ['!isRecord(args)', 'false']
  ]) {
    const mutant = source.replaceAll(from, to);
    assert.notEqual(mutant, source, from);
    assert.throws(() => verify(mutant), assert.AssertionError, from);
  }
}
console.log('PASS 手机子代理回执：五类工具/七种回执、容量、主代理与默认档、模型斜杠、脱敏、边界与原始回退');
