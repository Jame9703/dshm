import { ToolState, TrajectoryKind } from 'appstate';
import type { TrajectoryItem } from 'appstate';
import { getBoolean, getField, getNumber, getString, isRecord, parseJson } from 'connection';
import { maskedDisplay } from './MobileSecretDisplay';

export interface AgentReceiptRow {
  title: string;
  detail: string;
  status: string;
  primary: boolean;
}

export interface AgentReceipt {
  kind: string;
  rows: AgentReceiptRow[];
  running: number;
  limit: number;
}

const LIST_LIMIT = 64;
const LINE_LIMIT = 1024;
const TRUNCATED_MARKER = '[output truncated]';

/** 仅清理展示文本：去除颜色、OSC、控制字符后再遮罩，避免转义序列打断匹配。 */
function visibleText(value: string): string {
  return maskedDisplay(value.replace(/\r\n?/g, '\n')
    .replace(/\x1b\][^\x07\x1b\n]*(?:\x07|\x1b\\|$)/g, '')
    .replace(/(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]/g, '')
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, ''));
}

function plainRow(title: string, detail: string, status: string, primary: boolean): AgentReceiptRow {
  return {
    title: visibleText(title),
    detail: visibleText(detail),
    status: status,
    primary: primary
  };
}

function emptyReceipt(kind: string, running: number, limit: number): AgentReceipt {
  return { kind: kind, rows: [], running: running, limit: limit };
}

/** list_agents: 可选容量头 + 主代理/后代行；也兼容历史 parent/depth 行格式。 */
function listAgentsReceipt(text: string): AgentReceipt | undefined {
  if (!text || text.endsWith(TRUNCATED_MARKER)) { return undefined; }
  if (text === '(no subagents)') { return emptyReceipt('agents', -1, -1); }
  const lines = text.split('\n');
  if (lines.length > LIST_LIMIT + 1) { return undefined; }
  let running = -1;
  let limit = -1;
  let start = 0;
  if (!lines[0] || lines[0].length > LINE_LIMIT) { return undefined; }
  const head = /^Subagent capacity: running=(\d+), limit=(\d+)$/.exec(lines[0]);
  if (head) {
    const run = Number(head[1]);
    const lim = Number(head[2]);
    if (!Number.isSafeInteger(run) || !Number.isSafeInteger(lim)) { return undefined; }
    running = run;
    limit = lim;
    start = 1;
    if (start < lines.length && lines[start].length <= LINE_LIMIT &&
      text.slice(lines[0].length + 1) === '(no subagents)') {
      return emptyReceipt('agents', running, limit);
    }
  }
  if (start >= lines.length) { return undefined; }
  const rows: AgentReceiptRow[] = [];
  for (let i = start; i < lines.length; i++) {
    const line = lines[i];
    if (!line || line.length > LINE_LIMIT || rows.length >= LIST_LIMIT) { return undefined; }
    const match = /^(\S+) \[(running|inactive|corrupt|unsupported|unavailable)\](?: parent=\S+ depth=\d+)?(?: — (.*))?$/.exec(line);
    if (!match) { return undefined; }
    const name = visibleText(match[1]);
    const description = visibleText(match[3] ?? '');
    rows.push({ title: name, detail: description, status: match[2],
      primary: name === 'lead' || description === 'root agent' });
  }
  if (rows.length === 0) { return undefined; }
  return { kind: 'agents', rows: rows, running: running, limit: limit };
}

/** 校验 provider/model 静态入参；空字符串等价于未提供（与 hasText 一致），model 不能脱离 provider。 */
interface AgentModelRequest {
  provider: string;
  model: string;
}

function modelRequest(args: Object): AgentModelRequest | undefined {
  const rawProvider = getField(args, 'provider');
  const rawModel = getField(args, 'model');
  const providerText = getString(args, 'provider');
  const modelText = getString(args, 'model');
  if ((rawProvider !== undefined && providerText === undefined) ||
    (rawModel !== undefined && modelText === undefined)) { return undefined; }
  const provider = providerText === undefined ? '' : providerText;
  const model = modelText === undefined ? '' : modelText;
  if (provider === '' && model !== '') { return undefined; }
  return { provider: provider, model: model };
}

/** list_subagent_models 无参: 只列出授权 provider，不混入任何模型行。 */
function providerReceipt(text: string): AgentReceipt | undefined {
  if (text === '(no LLM providers)') { return emptyReceipt('providers', -1, -1); }
  if (!text || text.endsWith(TRUNCATED_MARKER)) { return undefined; }
  const lines = text.split('\n');
  if (lines.length > LIST_LIMIT) { return undefined; }
  const rows: AgentReceiptRow[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line || line.length > LINE_LIMIT) { return undefined; }
    const split = line.indexOf(' — ');
    if (split <= 0) { return undefined; }
    const provider = line.slice(0, split);
    const name = line.slice(split + 3);
    if (!name.trim() || /\s/.test(provider) || provider.indexOf('/') >= 0) { return undefined; }
    rows.push(plainRow(provider, name, '', false));
  }
  return { kind: 'providers', rows: rows, running: -1, limit: -1 };
}

/** list_subagent_models + provider: 模型行必须以该 provider/ 开头，模型 ID 内斜杠原样保留。 */
function modelReceipt(text: string, provider: string): AgentReceipt | undefined {
  if (text === '(no advertised models for ' + provider + ')') {
    return emptyReceipt('models', -1, -1);
  }
  if (!text || text.endsWith(TRUNCATED_MARKER)) { return undefined; }
  const lines = text.split('\n');
  if (lines.length > LIST_LIMIT) { return undefined; }
  const prefix = provider + '/';
  const rows: AgentReceiptRow[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line || line.length > LINE_LIMIT || !line.startsWith(prefix)) { return undefined; }
    const rest = line.slice(prefix.length);
    const split = rest.indexOf(' — ');
    if (split <= 0) { return undefined; }
    const modelId = rest.slice(0, split);
    const description = rest.slice(split + 3);
    if (/\s/.test(modelId) || !description.trim()) { return undefined; }
    rows.push(plainRow(prefix + modelId, description, '', false));
  }
  return { kind: 'models', rows: rows, running: -1, limit: -1 };
}

/** list_subagent_models + provider + model: 模型头只用于校验来源，行仅列 reasoning efforts。 */
function effortReceipt(text: string, provider: string, model: string): AgentReceipt | undefined {
  if (!text || text.endsWith(TRUNCATED_MARKER)) { return undefined; }
  const lines = text.split('\n');
  if (lines.length < 3 || lines.length > LIST_LIMIT + 2 || lines[0].length > LINE_LIMIT ||
    lines[1].length > LINE_LIMIT || lines[1] !== 'Reasoning efforts:') { return undefined; }
  const route = provider + '/' + model;
  const headPrefix = route + ' — ';
  if (!lines[0].startsWith(headPrefix) || !lines[0].slice(headPrefix.length).trim()) { return undefined; }
  if (lines.length === 3 && lines[2] === '(no advertised reasoning efforts)') {
    return emptyReceipt('efforts', -1, -1);
  }
  const rows: AgentReceiptRow[] = [];
  let defaults = 0;
  for (let i = 2; i < lines.length; i++) {
    const line = lines[i];
    if (!line || line.length > LINE_LIMIT || rows.length >= LIST_LIMIT) { return undefined; }
    const match = /^(\S+)( \(default\))? — (.+)$/.exec(line);
    if (!match) { return undefined; }
    const isDefault = match[2] !== undefined;
    if (isDefault && defaults > 0) { return undefined; }
    if (isDefault) { defaults = 1; }
    rows.push(plainRow(match[1], match[3], '', isDefault));
  }
  return { kind: 'efforts', rows: rows, running: -1, limit: -1 };
}

function modelsReceipt(text: string, args: Object): AgentReceipt | undefined {
  const request = modelRequest(args);
  if (request === undefined) { return undefined; }
  const provider = request.provider;
  const model = request.model;
  if (provider === '') { return providerReceipt(text); }
  if (model === '') { return modelReceipt(text, provider); }
  return effortReceipt(text, provider, model);
}

/** wait_agent: 单行 JSON；timedOut 与可选 noProgress.message 对应三种状态。 */
function waitReceipt(text: string, args: Object): AgentReceipt | undefined {
  const rawTimeout = getField(args, 'timeout_ms');
  if (rawTimeout !== undefined) {
    const timeout = getNumber(args, 'timeout_ms');
    if (timeout === undefined || !Number.isSafeInteger(timeout) || timeout < 10000 || timeout > 3600000) {
      return undefined;
    }
  }
  if (!text || text.length > LINE_LIMIT || text.endsWith(TRUNCATED_MARKER)) { return undefined; }
  if (text !== text.trim()) { return undefined; }
  const json = parseJson(text);
  if (!isRecord(json)) { return undefined; }
  const timedOut = getBoolean(json, 'timedOut');
  if (timedOut === undefined) { return undefined; }
  const rawNoProgress = getField(json, 'noProgress');
  if (rawNoProgress !== undefined) {
    if (!isRecord(rawNoProgress)) { return undefined; }
    const message = getString(rawNoProgress, 'message');
    if (message === undefined) { return undefined; }
    return {
      kind: 'wait',
      rows: [plainRow('wait_agent', message, 'noProgress', false)],
      running: -1,
      limit: -1
    };
  }
  return {
    kind: 'wait',
    rows: [plainRow('wait_agent', '', timedOut ? 'timeout' : 'ended', false)],
    running: -1,
    limit: -1
  };
}

/** 目标参数优先 agent，兼容历史 agent_id / target 记录；拒绝空白或含空白的名称。 */
function targetOf(args: Object): string | undefined {
  const agent = getString(args, 'agent');
  const agentId = getString(args, 'agent_id');
  const target = getString(args, 'target');
  const chosen = agent !== undefined && agent !== '' ? agent :
    (agentId !== undefined && agentId !== '' ? agentId :
    (target !== undefined && target !== '' ? target : ''));
  if (!chosen || /\s/.test(chosen)) { return undefined; }
  return chosen;
}

/** send_message: 文本只确认投递给静态目标；JSON 形态保留 accepted/queued/delivered 状态。 */
function deliveryReceipt(text: string, args: Object): AgentReceipt | undefined {
  const target = targetOf(args);
  const message = getString(args, 'message');
  if (target === undefined || message === undefined) { return undefined; }
  if (!text || text.length > LINE_LIMIT || text.endsWith(TRUNCATED_MARKER)) { return undefined; }
  if (text !== text.trim()) { return undefined; }
  const json = parseJson(text);
  if (isRecord(json)) {
    const status = getString(json, 'status');
    if (status !== 'accepted' && status !== 'queued' && status !== 'delivered') { return undefined; }
    return {
      kind: 'delivery',
      rows: [plainRow(target, message, status, false)],
      running: -1,
      limit: -1
    };
  }
  if (text !== 'message delivered to agent ' + target) { return undefined; }
  return {
    kind: 'delivery',
    rows: [plainRow(target, message, 'delivered', false)],
    running: -1,
    limit: -1
  };
}

/** interrupt_agent: 只接受固定请求回执或带 previousStatus/accepted 的 JSON 回执。 */
function interruptReceipt(text: string, args: Object): AgentReceipt | undefined {
  const target = targetOf(args);
  if (target === undefined) { return undefined; }
  if (!text || text.length > LINE_LIMIT || text.endsWith(TRUNCATED_MARKER)) { return undefined; }
  if (text !== text.trim()) { return undefined; }
  const json = parseJson(text);
  if (isRecord(json)) {
    const previousStatus = getString(json, 'previousStatus');
    const accepted = getBoolean(json, 'accepted');
    if (previousStatus === undefined && accepted !== true) { return undefined; }
    return {
      kind: 'interrupt',
      rows: [plainRow(target, previousStatus ?? '', 'requested', false)],
      running: -1,
      limit: -1
    };
  }
  if (text !== 'interrupt requested for agent ' + target) { return undefined; }
  return {
    kind: 'interrupt',
    rows: [plainRow(target, '', 'requested', false)],
    running: -1,
    limit: -1
  };
}

/** 只解析同轮成功的五种子代理工具静态回执，不连接、不跳转、不执行任何操作。 */
export function agentReceipt(item: TrajectoryItem): AgentReceipt | undefined {
  const name = item.toolName;
  if ((name !== 'list_agents' && name !== 'list_subagent_models' && name !== 'wait_agent' &&
    name !== 'send_message' && name !== 'interrupt_agent') || item.kind !== TrajectoryKind.TOOL ||
    item.toolState !== ToolState.SUCCESS || !item.callId || item.id !== 'ev-call-' + item.callId ||
    item.cardCall !== true || item.toolSingleText !== true || item.toolDiffStatus === 'nested' ||
    item.streaming || !item.toolCallTurn || !Number.isSafeInteger(item.toolCallTurn) ||
    item.toolCallTurn < 1 || item.toolSuccessTurn !== item.toolCallTurn ||
    item.toolArgs.length > 32768 || item.toolOutput.length > 262144) { return undefined; }
  const args = parseJson(item.toolArgs);
  if (args === undefined || !isRecord(args)) { return undefined; }
  if (name === 'list_agents') { return listAgentsReceipt(item.toolOutput); }
  if (name === 'list_subagent_models') { return modelsReceipt(item.toolOutput, args); }
  if (name === 'wait_agent') { return waitReceipt(item.toolOutput, args); }
  if (name === 'send_message') { return deliveryReceipt(item.toolOutput, args); }
  return interruptReceipt(item.toolOutput, args);
}
