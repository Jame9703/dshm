import { getArray, getBoolean, getNumber, getRecord, getString } from 'connection';
import { maskedDisplay } from './MobileSecretDisplay';

export class TraceEvent {
  seq: number = -1;
  at: number = 0;
  type: string = '';
  turn: number = 0;
  step: number = 0;
  text: string = '';
  name: string = '';
  call: string = '';
  root: string = '';
  parent: string = '';
  state: string = '';
  model: string = '';
  input: number = -1;
  output: number = -1;
  reasoning: number = -1;
  cache: number = -1;
  cacheWrite: number = -1;
  total: number = -1;
  first: number = 0;
  /** request/header 的安全选项摘要（仅白名单标量）；空串表示无。 */
  options: string = '';
  /** request/header 的原因（initial/resume/change/series）；其余事件为空。 */
  reason: string = '';
}

export class TraceLine {
  event: TraceEvent;
  start: number;
  duration: number = -1;
  result: string = '';
  state: string;
  depth: number = 0;
  model: string = '';
  children: TraceLine[] = [];

  constructor(event: TraceEvent) {
    this.event = event;
    this.start = event.at;
    this.state = event.state;
  }
}

export class TraceTurn {
  partial: boolean = false;
  number: number = 0;
  seq: number = -1;
  next: number = -1;
  start: number = 0;
  duration: number = -1;
  state: string = '';
  prompt: string = '';
  lines: TraceLine[] = [];
}

function countOf(data: Object | undefined, key: string): number {
  const value = getNumber(data, key) ?? -1;
  return Number.isSafeInteger(value) && value >= 0 ? value : -1;
}

function keyOf(data: Object | undefined, key: string): string {
  const value = getString(data, key) ?? '';
  return value.length <= 256 && !/[\s\x00-\x1f\x7f]/.test(value) ? value : '';
}

function safeExcerpt(text: string): string {
  // Leave look-ahead for masking tokens at the edge of the preview without retaining the full output.
  const content = text.trimStart();
  const sample = content.slice(0, 65536);
  const safe = maskedDisplay(sample).trim();
  if (!safe || (safe.length <= 1600 && sample.length === content.length)) { return safe; }
  let end = Math.min(1599, safe.length);
  const last = safe.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) { end--; }
  return safe.slice(0, end) + '…';
}

function visibleText(data: Object | undefined): string {
  const blocks = getArray(data, 'content');
  if (!blocks) { return ''; }
  const values: string[] = [];
  for (const block of blocks) {
    if (getString(block, 'type') !== 'text') { continue; }
    const text = safeExcerpt(getString(block, 'text') ?? '');
    if (text) { values.push(text); }
    if (values.length >= 4) { break; }
  }
  return safeExcerpt(values.join('\n'));
}

function firstToken(data: Object): number {
  const stream = getArray(data, 'stream');
  if (!stream) { return 0; }
  for (const record of stream) {
    const kind = getString(record, 'type');
    if (kind === 'chunk') {
      const chunk = getRecord(record, 'chunk');
      const type = getString(chunk, 'type');
      if (((type === 'text-delta' || type === 'reasoning-delta') && getString(chunk, 'text')) ||
        (type === 'tool-call-delta' && (getString(chunk, 'name') || getString(chunk, 'argumentsDelta')))) {
        return countOf(record, 'time');
      }
    } else if (kind === 'reasoning-chunks' || kind === 'text-chunks' || kind === 'tool-call-chunks') {
      let time = countOf(record, 'time0');
      if (time <= 0) { continue; }
      if (kind === 'tool-call-chunks' && getString(record, 'name')) { return time; }
      const parts = getArray(record, kind === 'tool-call-chunks' ? 'args' : 'texts');
      const delta = getArray(record, 'dt');
      if (!parts) { continue; }
      for (let i = 0; i < parts.length; i++) {
        if (i > 0) {
          const ms = delta?.[i - 1];
          if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) { return 0; }
          time += ms;
        }
        if (typeof parts[i] === 'string' && parts[i] !== '') { return time; }
      }
    }
  }
  return 0;
}

// Project only the fields needed by the reader. No request headers, raw arguments or reasoning bodies.
export function traceEvent(event: Object): TraceEvent | undefined {
  const data = getRecord(event, 'data');
  const type = getString(event, 'type') ?? '';
  const seq = countOf(event, 'seq');
  if (!data || seq < 0) { return undefined; }
  const row = new TraceEvent();
  row.type = type;
  row.seq = seq;
  row.at = Math.max(0, countOf(event, 'time'));
  row.turn = Math.max(0, countOf(data, 'turn'));
  row.step = Math.max(0, countOf(data, 'step'));
  if (type === 'turn/start' || type === 'step/start') { return row; }
  if (type === 'turn/end') {
    row.state = getString(getRecord(data, 'reason'), 'kind') ?? '';
  } else if (type === 'request/context' || type === 'model/selection') {
    row.model = safeExcerpt(getString(data, 'model') ?? '').slice(0, 100);
  } else if (type === 'request/header') {
    // Only whitelist scalars of the request header. Tool schemas, headers and raw bodies stay out of the reader.
    const header = getRecord(data, 'header');
    const config = getRecord(header, 'config');
    if (!config) { return undefined; }
    const configModel = keyOf(config, 'model');
    if (configModel) { row.model = configModel.slice(0, 100); }
    const reason = keyOf(data, 'reason');
    if (reason === 'initial' || reason === 'resume' || reason === 'change' || reason === 'series') {
      row.reason = reason;
    }
    row.options = traceRequestOptions(header);
    row.text = row.options;
  } else if (type === 'user/message') {
    if (getString(getRecord(data, 'source'), 'kind') !== 'user') {
      row.type = 'context';
    } else {
      row.text = visibleText(data);
    }
  } else if (type === 'assistant/message' || type === 'assistant/attempt') {
    const usage = getRecord(data, 'usage');
    row.first = firstToken(data);
    row.input = countOf(usage, 'inputTokens');
    row.output = countOf(usage, 'outputTokens');
    row.cache = countOf(usage, 'cacheReadTokens');
    row.cacheWrite = countOf(usage, 'cacheWriteTokens');
    row.total = countOf(usage, 'totalTokens');
    row.reasoning = countOf(usage, 'reasoningTokens');
    if (type === 'assistant/message') { row.text = visibleText(getRecord(data, 'message')); }
    else { row.state = 'error'; }
  } else if (type === 'tool/call') {
    row.call = keyOf(data, 'callId');
    row.name = keyOf(data, 'name');
    if (!row.call || !row.name) { return undefined; }
  } else if (type === 'tool/result') {
    const message = getRecord(data, 'message');
    const source = getRecord(message, 'source');
    row.call = keyOf(source, 'callId');
    if (!row.call || getString(source, 'kind') !== 'tool') { return undefined; }
    row.state = getBoolean(message, 'isError') === true ? 'error' : 'done';
    row.text = visibleText(message);
  } else if (type === 'tool/ptc-dispatch-start' || type === 'tool/ptc-dispatch') {
    row.call = keyOf(data, 'subCallId');
    row.parent = keyOf(data, 'parentCallId');
    row.root = keyOf(data, 'rootCallId');
    row.name = keyOf(data, 'name');
    if (!row.call || !row.parent || !row.root || !row.name || row.call === row.parent || row.call === row.root) {
      return undefined;
    }
    if (type === 'tool/ptc-dispatch') {
      row.state = getBoolean(data, 'isError') === true ? 'error' : 'done';
      row.text = visibleText(data);
    }
  } else if (type !== 'system/message' && type !== 'compaction/summary') { return undefined; }
  return row;
}

/** 仅白名单标量的请求选项摘要；工具模式、请求体、停止词正文与凭据一律不进入。 */
export function traceRequestOptions(header: Object | undefined): string {
  const config = getRecord(header, 'config');
  if (!config) { return ''; }
  const parts: string[] = [];
  const provider = keyOf(config, 'provider');
  if (provider) { parts.push(provider.slice(0, 60)); }
  const effort = keyOf(config, 'reasoningEffort');
  if (effort) { parts.push('推理 ' + effort.slice(0, 32)); }
  const temperature = getNumber(config, 'temperature');
  if (temperature !== undefined && Number.isFinite(temperature) && temperature >= 0 && temperature <= 4) {
    parts.push('温度 ' + Number(temperature.toFixed(3)).toString());
  }
  const maxTokens = getNumber(config, 'maxTokens');
  if (maxTokens !== undefined && Number.isSafeInteger(maxTokens) && maxTokens > 0) {
    parts.push('最大输出 ' + maxTokens.toString());
  }
  const stop = getArray(config, 'stop');
  if (stop && stop.length > 0 && stop.length <= 64) { parts.push('停止词 ' + stop.length.toString() + ' 项'); }
  const tools = getArray(header, 'tools');
  if (tools) { parts.push('工具 ' + tools.length.toString() + ' 个'); }
  const joined = parts.join(' · ');
  return joined.length > 240 ? joined.slice(0, 239) + '…' : joined;
}

/** 轨迹时间显示：本地时间，或按请求头同款的 Unix 秒（毫秒保留三位）。 */
export function traceTimeValue(ms: number, unix: boolean, precise: boolean = false, showDay: boolean = false): string {
  if (ms <= 0 || !Number.isFinite(ms)) { return '—'; }
  if (unix) { return (Math.round(ms) / 1000).toFixed(3); }
  const date = new Date(Math.round(ms));
  const clock = [date.getHours(), date.getMinutes(), date.getSeconds()].map((v: number): string =>
    v.toString().padStart(2, '0')).join(':');
  const day = showDay ? (date.getMonth() + 1) + '/' + date.getDate() + ' ' : '';
  return day + clock + (precise ? '.' + date.getMilliseconds().toString().padStart(3, '0') : '');
}

/** 仅看工具：保留带调用 id 的工具行（含 PTC 子调用），其余行在过滤时隐藏。 */
export function traceIsToolLine(line: TraceLine): boolean {
  return line.event.call !== '';
}

export function traceSpeed(event: TraceEvent): string {
  if (event.output < 0 || event.first <= 0 || event.at <= event.first) { return ''; }
  return (event.output * 1000 / (event.at - event.first)).toFixed(1);
}

function lineIsEcho(line: TraceLine): boolean {
  return line.state === 'done' && (line.event.name === 'bash' || line.event.name === 'pwsh');
}

function elapsed(start: number, end: number): number {
  return start > 0 && end >= start ? end - start : -1;
}

export function traceTurns(events: TraceEvent[], showPartial: boolean = false): TraceTurn[] {
  const turns: TraceTurn[] = [];
  let group: TraceTurn | undefined = undefined;
  let model = '';
  let step = 0;
  let start = 0;
  // An older page can start inside a turn. Never infer its number from another turn or invent a start time.
  if (showPartial) {
    for (const edge of events) {
      if (edge.type === 'turn/start') { break; }
      if (edge.turn > 0) {
        group = new TraceTurn();
        group.partial = true;
        group.number = edge.turn;
        group.seq = events[0].seq;
        turns.push(group);
        break;
      }
    }
  }
  const calls = new Map<string, TraceLine>();
  for (const event of events) {
    if (event.model) {
      model = event.model;
      // request/header 既是模型路由标记也要作为独立的请求选项行展示，不能只被前一条吸收。
      if (event.type !== 'request/header') { continue; }
    }
    if (event.type === 'turn/start') {
      if (turns.length) { turns[turns.length - 1].next = event.seq; }
      group = new TraceTurn();
      group.number = event.turn;
      group.seq = event.seq;
      group.start = event.at;
      turns.push(group);
      calls.clear();
      step = 0;
      start = 0;
      continue;
    }
    if (!group || (event.turn > 0 && event.turn !== group.number)) { continue; }
    if (event.type === 'turn/end') {
      for (const line of calls.values()) {
        if (!line.state) { line.state = 'interrupted'; }
      }
      group.duration = elapsed(group.start, event.at);
      group.state = event.state;
      group = undefined;
      continue;
    }
    if (event.type === 'step/start') { step = event.step; start = event.at; continue; }
    if (event.type === 'context' && group.lines[group.lines.length - 1]?.event.type === 'context') { continue; }
    if (event.type === 'user/message' && !group.prompt) { group.prompt = event.text; }
    if (event.type === 'tool/result' || event.type === 'tool/ptc-dispatch') {
      const prior = calls.get(event.call);
      if (!prior && event.parent) {
        // A dispatch may have only a settlement (e.g. a rejected invocation). No start time is implied.
        const parent = calls.get(event.parent);
        if (parent && !parent.state && (parent.event.root || parent.event.call) === event.root && parent.depth < 32) {
          const child = new TraceLine(event);
          child.start = 0;
          child.depth = parent.depth + 1;
          parent.children.push(child);
          calls.set(event.call, child);
        }
        continue;
      }
      if (!prior || prior.state || prior.event.parent !== event.parent || prior.event.root !== event.root ||
        (event.name && prior.event.name !== event.name) || (event.step && prior.event.step && event.step !== prior.event.step)) {
        continue;
      }
      prior.duration = elapsed(prior.start, event.at);
      prior.state = event.state;
      prior.result = event.text;
      if (lineIsEcho(prior)) {
        const split = event.text.indexOf('\n[stderr]\n');
        if (split > 0 && event.text.slice(0, split) === event.text.slice(split + 10)) {
          prior.result = event.text.slice(0, split);
        }
      }
      continue;
    }
    const line = new TraceLine(event);
    if (event.type === 'assistant/message' || event.type === 'assistant/attempt') {
      line.model = model;
      line.start = step > 0 && step === event.step ? start : 0;
      line.duration = elapsed(line.start, event.at);
      if (event.type === 'assistant/attempt') { start = 0; }
    }
    if (event.call) {
      if (calls.has(event.call)) { continue; }
      if (event.parent) {
        const parent = calls.get(event.parent);
        if (!parent || parent.state || (parent.event.root || parent.event.call) !== event.root || parent.depth >= 32) {
          continue;
        }
        line.depth = parent.depth + 1;
        parent.children.push(line);
      }
      calls.set(event.call, line);
    }
    if (!event.parent) { group.lines.push(line); }
  }
  if (turns[0]?.partial && !turns[0].lines.length) { turns.shift(); }
  return turns.reverse();
}

// Keep just the unpaired prefix for the next page. Completed turns retain their objects and list keys.
export class TraceWindow {
  turns: TraceTurn[] = [];
  private prefix: TraceEvent[] = [];

  extend(older: TraceEvent[], more: boolean): void {
    const batch = older.concat(this.prefix);
    const boundary = batch.findIndex((event: TraceEvent): boolean => event.type === 'turn/start');
    const additions = traceTurns(batch, more);
    this.prefix = more ? (boundary < 0 ? batch : batch.slice(0, boundary)) : [];
    const last = this.turns[this.turns.length - 1];
    if (last?.partial) { this.turns.pop(); }
    if (this.turns.length > 0 && additions.length > 0) {
      additions[0].next = this.turns[this.turns.length - 1].seq;
    }
    // A newly loaded model selection can precede steps already displayed without a known model.
    let priorModel = '';
    for (let i = batch.length - 1; i >= 0; i--) {
      if (batch[i].model) { priorModel = batch[i].model; break; }
    }
    if (priorModel) {
      for (let i = this.turns.length - 1; i >= 0 && priorModel; i--) {
        for (const line of this.turns[i].lines) {
          if (line.model) { priorModel = ''; break; }
          if (line.event.type === 'assistant/message' || line.event.type === 'assistant/attempt') {
            line.model = priorModel;
          }
        }
      }
    }
    for (const turn of additions) { this.turns.push(turn); }
  }
}

export interface TraceBand {
  line: TraceLine;
  count: number;
  weight: number;
}

// Group adjacent events only when they would be narrower than the overview can display.
// The longest event sets the tint unless a failure in the group needs attention.
export function traceBands(turn: TraceTurn): TraceBand[] {
  const lines = turn.lines.filter((line: TraceLine): boolean => line.duration >= 0);
  const bands: TraceBand[] = [];
  for (let i = 0; i < lines.length; i++) {
    const index = lines.length <= 60 ? i : Math.floor(i * 60 / lines.length);
    const line = lines[i];
    if (index === bands.length) {
      bands.push({ line: line, count: 1, weight: Math.max(1, line.duration) });
    } else {
      const band = bands[index];
      band.count++;
      band.weight += Math.max(1, line.duration);
      if (line.state === 'error' || (band.line.state !== 'error' && line.duration > band.line.duration)) {
        band.line = line;
      }
    }
  }
  return bands;
}

export interface TraceSpan {
  turn: TraceTurn;
  line: TraceLine;
  lane: number;
  left: number;
  right: number;
}

function addSpans(turn: TraceTurn, lines: TraceLine[], equal: boolean, out: TraceSpan[]): void {
  for (const line of lines) {
    const lane = line.event.call ? 2 :
      (line.event.type.startsWith('assistant/') || line.event.type === 'compaction/summary' ? 1 : 0);
    const start = line.start > 0 ? line.start : line.event.at;
    if (equal || start > 0) {
      const left = equal ? out.length : start;
      out.push({ turn: turn, line: line, lane: lane, left: left,
        right: left + (equal ? 1 : Math.max(0, line.duration)) });
    }
    addSpans(turn, line.children, equal, out);
  }
}

export class TraceDomain {
  start: number = 0;
  size: number = 0;
  minWidth: number = 1;
}

export interface TraceViewport {
  left: number;
  width: number;
}

// Anchor the same event under the moving midpoint. The second finger also pans at constant distance.
export function traceZoom(view: TraceViewport, from: number, to: number, factor: number, minimum: number): TraceViewport {
  const width = Math.max(minimum, Math.min(1, view.width * factor));
  if (width >= 0.999 || !Number.isFinite(width) || !Number.isFinite(from) || !Number.isFinite(to)) {
    return { left: 0, width: 1 };
  }
  const start = view.left + view.width * from - width * to;
  return { left: Math.max(0, Math.min(1 - width, start)), width: width };
}

export function traceCoordinate(view: TraceViewport, fraction: number): number {
  return view.left + view.width * Math.max(0, Math.min(1, fraction));
}

export function traceWindowPart(view: TraceViewport, position: number): number {
  return Math.max(0, Math.min(1, (position - view.left) / view.width));
}

// Oldest first. Compress idle gaps without counting overlapping model and tool time twice.
export function traceSpans(turns: TraceTurn[], equal: boolean, actual: boolean = false,
  domain?: TraceDomain): TraceSpan[] {
  const out: TraceSpan[] = [];
  for (let i = turns.length - 1; i >= 0; i--) { addSpans(turns[i], turns[i].lines, equal, out); }
  if (!out.length) { return out; }
  let total = out.length;
  if (!equal) {
    out.sort((a: TraceSpan, b: TraceSpan): number => a.left - b.left || a.right - b.right);
    let end = out[0].left;
    let skipped = end;
    if (domain) { domain.start = end; }
    for (const span of out) {
      if (!actual) { skipped += Math.max(0, span.left - end); }
      end = Math.max(end, span.right);
      span.left -= skipped;
      span.right -= skipped;
    }
    total = end - skipped;
    if (total <= 0) { return traceSpans(turns, true, false, domain); }
  }
  if (domain) {
    if (equal) { domain.start = 0; }
    domain.size = total;
    domain.minWidth = Math.min(1, (equal ? 4 : 20) / total);
  }
  for (const span of out) {
    span.left /= total;
    span.right /= total;
  }
  return out;
}

export function traceHit(spans: TraceSpan[], lane: number, x: number, tolerance: number): TraceSpan | undefined {
  let best: TraceSpan | undefined = undefined;
  let distance = tolerance;
  for (const span of spans) {
    if (span.lane !== lane) { continue; }
    const d = Math.max(0, span.left - x, x - span.right);
    if (d <= distance) {
      best = span;
      distance = d;
    }
  }
  return best;
}

export function traceRange(spans: TraceSpan[], a: number, b: number): Set<number> {
  const start = Math.min(a, b);
  const end = Math.max(a, b);
  const ids = new Set<number>();
  for (const span of spans) {
    if (span.left <= end && span.right >= start) { ids.add(span.line.event.seq); }
  }
  return ids;
}

export interface TraceSelection {
  left: number;
  right: number;
}

// Newly loaded older records move the chart's origin. Keep the previously selected event IDs.
export function traceSelection(spans: TraceSpan[], ids: Set<number>): TraceSelection | undefined {
  let left = 1;
  let right = 0;
  for (const span of spans) {
    if (ids.has(span.line.event.seq)) {
      left = Math.min(left, span.left);
      right = Math.max(right, span.right);
    }
  }
  if (left > right) { return undefined; }
  return { left: left, right: right };
}

// Only pair dispatched children from the same root, turn and committed result as the opened card.
export function codeStepRows(events: TraceEvent[], id: string, turn: number, end: number): TraceLine[] | undefined {
  const root = events.find((e: TraceEvent): boolean => e.call === id && e.type === 'tool/call');
  const last = events[events.length - 1];
  if (!root || root.name !== 'run_code' || !id || turn <= 0 || root.turn !== turn ||
    !last || last.type !== 'tool/result' || last.call !== id || last.turn !== turn || last.seq !== end ||
    root.step !== last.step || root.seq >= end) { return undefined; }
  const selected = events.filter((e: TraceEvent): boolean =>
    e === root || e === last || (e.root === id && !!e.parent && e.seq > root.seq && e.seq < end));
  const tree = traceTurns(selected, true);
  const parent = tree[0]?.lines[0];
  if (!parent || parent.event.call !== id || !parent.state) { return undefined; }
  const out: TraceLine[] = [];
  const pending = parent.children.slice().reverse();
  while (pending.length) {
    const child = pending.pop();
    if (!child) { break; }
    out.push(child);
    for (let i = child.children.length - 1; i >= 0; i--) { pending.push(child.children[i]); }
  }
  return out;
}
