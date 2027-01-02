#!/usr/bin/env node
/**
 * 手机执行轨迹（M06）门禁：仅看工具过滤、Unix 时间戳、request/header 安全选项摘要、
 * 运行中静默刷新与展开状态保留的接线。
 * 用法：node tools/check-mobile-trace-filter.mjs [--self-test]
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = rel => readFileSync(new URL('../' + rel, import.meta.url), 'utf8');
const dataPath = 'phone/src/main/ets/mobile/MobileTraceData.ets';
const viewPath = 'phone/src/main/ets/mobile/MobileExecutionTrace.ets';
const shellPath = 'phone/src/main/ets/mobile/MobileShell.ets';
const resourcePath = 'phone/src/main/resources/base/element/mobile_trace.json';

function load(source) {
  const body = source
    .replace(/^import [^\n]*\n/gm, '')
    .replace(/^export /gm, '');
  const stripped = stripTypeScriptTypes(body);
  const preamble = `
    const isRecord = v => typeof v === 'object' && v !== null && !Array.isArray(v);
    const getField = (o, k) => (isRecord(o) || Array.isArray(o)) && k in o ? o[k] : undefined;
    const getString = (o, k) => { const v = getField(o, k); return typeof v === 'string' ? v : undefined; };
    const getNumber = (o, k) => { const v = getField(o, k); return typeof v === 'number' && Number.isFinite(v) ? v : undefined; };
    const getBoolean = (o, k) => { const v = getField(o, k); return typeof v === 'boolean' ? v : undefined; };
    const getArray = (o, k) => { const v = getField(o, k); return Array.isArray(v) ? v : undefined; };
    const getRecord = (o, k) => { const v = getField(o, k); return isRecord(v) ? v : undefined; };
    const maskedDisplay = s => s;
  `;
  return runInNewContext(preamble + stripped + `
    ;({ traceEvent, traceTurns, traceRequestOptions, traceTimeValue, traceIsToolLine, traceSpeed });`, {});
}

function headerEvent(overrides = {}) {
  return {
    seq: 2, time: 1700000000123, type: 'request/header',
    data: {
      reason: 'change',
      header: {
        config: { provider: 'deepseek', model: 'deepseek-chat', reasoningEffort: 'high', temperature: 0.7000000001, maxTokens: 8192, stop: ['x', 'y'] },
        tools: [{ name: 'bash', schema: { secret: 'TOOL_SCHEMA_BODY' } }, { name: 'read' }],
        apiKey: 'sk-never-shown',
      },
      ...overrides,
    },
  };
}

function testPure(api) {
  const { traceEvent, traceTurns, traceRequestOptions, traceTimeValue, traceIsToolLine } = api;

  // 1. request/header 只投影白名单标量，摘要不含工具模式、停止词正文、密钥。
  const row = traceEvent(headerEvent());
  assert.ok(row, 'request/header 必须成为可展示的轨迹行');
  assert.equal(row.type, 'request/header');
  assert.equal(row.reason, 'change');
  assert.equal(row.model, 'deepseek-chat');
  assert.equal(row.options, 'deepseek · 推理 high · 温度 0.7 · 最大输出 8192 · 停止词 2 项 · 工具 2 个');
  assert.equal(row.text, row.options);
  for (const secret of ['TOOL_SCHEMA_BODY', 'sk-never-shown', '"schema"', "'x'"]) {
    assert.ok(!JSON.stringify(row).includes(secret), '摘要不得夹带 ' + secret);
  }
  assert.equal(traceEvent(headerEvent({ reason: 'other' })).reason, '', '未知原因不展示');
  assert.equal(traceEvent({ seq: 3, time: 5, type: 'request/header', data: { reason: 'change' } }), undefined,
    '缺少 config 的请求头不产生条目');

  // 2. 非法标量被丢弃或拒绝，超长摘要截断。
  const odd = traceRequestOptions({ config: { provider: 'p', temperature: -1, maxTokens: 1.5, reasoningEffort: 'has space' }, tools: [] });
  assert.equal(odd, 'p · 工具 0 个');
  const huge = traceRequestOptions({ config: { provider: 'p'.repeat(250) } });
  assert.equal(huge, 'p'.repeat(60), '超长提供方名称截断到 60 字符');
  assert.equal(traceRequestOptions({ config: { provider: 'p'.repeat(400) } }), '', '超长且不符合键约束的字段被丢弃');

  // 3. request/header 既更新后续助手行的模型，也独立成行。
  const events = [
    { seq: 1, time: 1000, type: 'turn/start', data: { turn: 1 } },
    headerEvent(),
    { seq: 4, time: 1500, type: 'assistant/message', data: { turn: 1, step: 1, message: { content: [{ type: 'text', text: 'hi' }] }, usage: { inputTokens: 10 } } },
    { seq: 5, time: 2000, type: 'turn/end', data: { reason: { kind: 'stop' } } },
  ];
  const rows = events.map(e => traceEvent(e));
  assert.ok(rows.every(Boolean));
  const turns = traceTurns(rows);
  assert.equal(turns.length, 1);
  assert.equal(turns[0].lines.map(l => l.event.type).join(','), 'request/header,assistant/message');
  assert.equal(turns[0].lines[1].model, 'deepseek-chat', '请求头的模型继续标注后续回复');

  // 4. 仅看工具语义：只有带调用 id 的工具行（含 PTC 子调用）入选。
  assert.equal(traceIsToolLine({ event: { call: 'c1' } }), true);
  assert.equal(traceIsToolLine({ event: { call: '' } }), false);
  const toolTurns = traceTurns([
    traceEvent({ seq: 1, time: 10, type: 'turn/start', data: { turn: 1 } }),
    traceEvent({ seq: 2, time: 11, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'go' }] } }),
    traceEvent({ seq: 3, time: 12, type: 'tool/call', data: { turn: 1, callId: 'c1', name: 'bash', arguments: '{}' } }),
    traceEvent({ seq: 4, time: 13, type: 'tool/call', data: { turn: 1, callId: 'p1', name: 'run_code', arguments: '{}' } }),
    traceEvent({ seq: 5, time: 14, type: 'tool/ptc-dispatch', data: { subCallId: 's1', parentCallId: 'p1', rootCallId: 'p1', name: 'read', isError: false } }),
    traceEvent({ seq: 6, time: 15, type: 'turn/end', data: { reason: { kind: 'stop' } } }),
  ].filter(Boolean));
  const flat = toolTurns[0].lines.concat(...toolTurns[0].lines.map(l => l.children));
  assert.equal(flat.filter(traceIsToolLine).map(l => l.event.call).sort().join(','), 'c1,p1,s1');

  // 5. 时间表示：Unix 秒保留三位小数，非法值给占位符。
  assert.equal(traceTimeValue(1700000000123, true), '1700000000.123');
  assert.equal(traceTimeValue(1700000000123, false).length >= 8, true);
  assert.equal(traceTimeValue(0, true), '—');
  assert.equal(traceTimeValue(Number.NaN, false), '—');
}

function testWiring(viewOverride) {
  const data = read(dataPath);
  const view = viewOverride ?? read(viewPath);
  const shell = read(shellPath);
  const resource = JSON.parse(read(resourcePath));
  for (const text of [
    "event.type !== 'request/header'",
    'export function traceRequestOptions',
    'export function traceTimeValue',
    'export function traceIsToolLine',
  ]) assert.ok(data.includes(text), 'MobileTraceData 缺少 ' + text);

  for (const text of [
    'traceTimeValue(ms, this.unixStart)',
    'this.StartMetric(line.start)',
    'this.toolsOnly',
    'traceIsToolLine(line)',
    'private liveTick(): void',
    'this.reload(false, true)',
    'this.liveTimer = setInterval',
    'clearInterval(this.liveTimer)',
    'live: () => boolean = (): boolean => false;',
  ]) assert.ok(view.includes(text), 'MobileExecutionTrace 缺少 ' + text);
  assert.match(view, /page === 'traceDetail' \|\| !this\.live\(\)/, '详情页不触发静默刷新');
  assert.match(view, /if \(!keepView\) \{\s*this\.expanded\.clear\(\);/, '静默刷新保留展开状态');
  assert.match(view, /if \(this\.toolsOnly && !visible\.length\) \{ continue; \}/, '仅看工具时隐藏无工具命中的回合');
  assert.match(shell, /live: \(\): boolean => this\.snap\.connected && this\.snap\.running/, '主壳按运行态驱动静默刷新');
  for (const name of ['trace_request', 'trace_request_reason', 'trace_request_options', 'trace_time_switch',
    'trace_tools_only', 'trace_tools_only_on', 'trace_tools_only_hint']) {
    assert.ok(resource.string.some(s => s.name === name && s.value.length > 0), '缺少资源 ' + name);
    assert.ok(view.includes("$r('app.string." + name + "')"), '界面未使用资源 ' + name);
  }
}

const source = read(dataPath);
testPure(load(source));
testWiring();
console.log('PASS 手机执行轨迹：仅看工具、Unix 时间戳、请求选项安全摘要与运行中静默刷新接线通过');

if (process.argv.includes('--self-test')) {
  const mutations = [
    [source.replace("row.options = traceRequestOptions(header);", 'row.options = JSON.stringify(data);'),
      '泄漏原始请求头'],
    [source.replace("reason === 'initial' || reason === 'resume' || reason === 'change' || reason === 'series'", 'true'),
      '放行未知原因'],
    [source.replace("if (event.type !== 'request/header') { continue; }", 'continue;'),
      '请求头行被吞'],
    [source.replace("return line.event.call !== '';", 'return true;'),
      '仅看工具未过滤'],
    [source.replace('return (Math.round(ms) / 1000).toFixed(3);', 'return String(ms);'),
      'Unix 时间格式漂移'],
    [source.replace("parts.push('推理 ' + effort.slice(0, 32));", "parts.push(effort);"),
      '未限制推理强度长度'],
  ];
  for (const [mutated, label] of mutations) {
    assert.notEqual(mutated, source, '变异未生效：' + label);
    assert.throws(() => testPure(load(mutated)), '变异应判红：' + label);
  }
  const view = read(viewPath);
  for (const [mutated, label] of [
    [view.replace('if (this.toolsOnly && !visible.length) { continue; }', ''),
      '移除仅工具回合隐藏'],
    [view.replace('if (!keepView) {\n          this.expanded.clear();', 'if (true) {\n          this.expanded.clear();'),
      '静默刷新清空展开'],
    [view.replace("page === 'traceDetail' || !this.live()", '!this.live()'),
      '详情页被静默刷新打断'],
  ]) {
    assert.notEqual(mutated, view, '界面变异未生效：' + label);
    assert.throws(() => testWiring(mutated), '界面变异应判红：' + label);
  }
  console.log('✅ 自测通过：轨迹筛选、时间表示与刷新变异体全部判红');
}
