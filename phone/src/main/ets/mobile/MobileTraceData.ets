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
  if (text.length > 65536) { return ''; }
  const safe = maskedDisplay(text).trim();
  return safe.length > 1600 ? safe.slice(0, 1599) + '…' : safe;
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

export function traceTurns(events: TraceEvent[]): TraceTurn[] {
  const turns: TraceTurn[] = [];
  let group: TraceTurn | undefined = undefined;
  let model = '';
  let step = 0;
  let start = 0;
  const calls = new Map<string, TraceLine>();
  for (const event of events) {
    if (event.model) { model = event.model; continue; }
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
  return turns.reverse();
}
