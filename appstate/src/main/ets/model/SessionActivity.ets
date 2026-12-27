/**
 * 同一会话的 follow 快照与 control 增量可能交错。不同投影并不在同一事件更新，
 * 因此各自记录 seq，旧快照可以补缺项但不能回滚已有数据。
 */
import { getArray, getField, getNumber, getRecord, getString, isRecord } from 'connection';
import { PROJECTION_AGENT_PRESET, PROJECTION_INBOX, PROJECTION_SESSION_STATS, PROJECTION_TOKEN_USAGE } from 'dshcompat';
import { projectQueuedItems } from './Wire';
import type { QueuedItem, SessionQueuedItem } from './Wire';

function inboxRows(value: Object): QueuedItem[] {
  const rows: SessionQueuedItem[] = [];
  for (const lane of ['next-step', 'next-turn']) {
    const items = getArray(value, lane);
    if (items === undefined) { continue; }
    for (const message of items) {
      const id = getString(message, 'id');
      // 插话通道也承载系统注入的上下文，不能把它当作用户能删除的消息。
      if (!id || getString(getRecord(message, 'source'), 'kind') !== 'user') { continue; }
      rows.push({ id: id, placement: lane === 'next-turn' ? 'queued' : 'steering', message: message });
    }
  }
  return projectQueuedItems(rows);
}

/**
 * 仅按完整 turn/start…turn/end 计算本轮用量。投影给出的是会话累计数，
 * 不能用它猜某条回复。只留数字和序号，不保留原始事件或工具正文。
 */
function sampleTotal(data: Object): number | undefined {
  let usage = getRecord(data, 'usage');
  if (usage === undefined) {
    const stream = getArray(data, 'stream');
    if (stream !== undefined) {
      for (let i = stream.length - 1; i >= 0; i--) {
        const chunk = getRecord(stream[i], 'chunk');
        if (getString(chunk, 'type') === 'usage') {
          usage = getRecord(chunk, 'usage');
          break;
        }
      }
    }
  }
  const input = getNumber(usage, 'inputTokens');
  const output = getNumber(usage, 'outputTokens');
  const read = getNumber(usage, 'cacheReadTokens');
  const write = getNumber(usage, 'cacheWriteTokens');
  const total = getNumber(usage, 'totalTokens');
  if (input === undefined || output === undefined || input < 0 || output < 0 ||
    !Number.isSafeInteger(input) || !Number.isSafeInteger(output)) { return undefined; }
  const sum = input + output + (read ?? 0) + (write ?? 0);
  if ((read ?? 0) < 0 || (write ?? 0) < 0 || !Number.isSafeInteger(sum)) { return undefined; }
  if (read !== undefined && write !== undefined) {
    return total === undefined || total === sum ? sum : undefined;
  }
  return total !== undefined && Number.isSafeInteger(total) && total >= sum ? total : undefined;
}

class TurnMeter {
  private turn: number = -1;
  private step: number = -1;
  private stage: string = '';
  private sum: number = 0;
  private reply: number = -1;
  private lastSeq: number = -1;

  accept(event: Object, totals: Map<string, number>): void {
    const type = getString(event, 'type');
    const data = getRecord(event, 'data');
    const seq: number = getNumber(event, 'seq') ?? -1;
    const turn: number = getNumber(data, 'turn') ?? -1;
    const step: number = getNumber(data, 'step') ?? -1;
    if (type === 'turn/start') {
      this.turn = turn;
      this.stage = 'idle';
      this.sum = 0;
      this.reply = -1;
      this.lastSeq = seq;
      return;
    }
    if (this.turn < 0 || seq <= this.lastSeq) { return; }
    if (seq !== this.lastSeq + 1) {
      this.turn = -1;
      return;
    }
    this.lastSeq = seq;
    if (type === 'turn/end') {
      if (turn === this.turn && this.stage === 'idle' && this.reply >= 0 && this.sum > 0 &&
        getString(getRecord(data, 'reason'), 'kind') === 'completed') {
        totals.set(`ev-${this.reply}`, this.sum);
      }
      this.turn = -1;
      return;
    }
    if (type === 'step/start' && this.stage === 'idle' && turn === this.turn && step >= 0) {
      this.step = step;
      this.reply = -1;
      this.stage = 'open';
    } else if (type === 'llm/retry-started' && this.stage === 'retry' && step === this.step && turn === this.turn) {
      this.stage = 'open';
    } else if (type === 'assistant/message' || type === 'assistant/attempt') {
      const total = data === undefined ? undefined : sampleTotal(data);
      if (turn !== this.turn || step !== this.step || this.stage !== 'open' || total === undefined) {
        this.turn = -1;
        return;
      }
      this.sum += total;
      if (type === 'assistant/message') {
        this.reply = seq;
        this.stage = 'answered';
      } else {
        this.stage = 'attempt';
      }
    } else if (type === 'llm/retry' && this.stage === 'attempt' && step === this.step && turn === this.turn) {
      this.stage = 'retry';
    } else if (type === 'step/end' && this.stage === 'answered' && step === this.step && turn === this.turn) {
      this.stage = 'idle';
    } else if (type === 'tool/call') {
      this.reply = -1;
    } else if (type === 'step/start' || type === 'step/end' || type === 'llm/retry' || type === 'llm/retry-started') {
      this.turn = -1;
    }
  }
}

export class SessionActivity {
  readonly replyTokens: Map<string, number> = new Map<string, number>();
  private live: TurnMeter = new TurnMeter();

  history(records: Object[] | undefined, follow: boolean): void {
    // page 只补历史，不能重置正在接收增量的计数器。
    const meter = new TurnMeter();
    if (follow) { this.live = meter; }
    if (records === undefined) { return; }
    for (const record of records) {
      const event = getRecord(record, 'event');
      if (event !== undefined) { meter.accept(event, this.replyTokens); }
    }
  }

  event(value: Object): void {
    this.live.accept(value, this.replyTokens);
  }

  statsTurns: number = 0;
  statsSteps: number = 0;
  statsLlmMs: number = 0;
  statsToolMs: number = 0;
  statsTtftMs: number = 0;
  statsTtftSteps: number = 0;
  statsDecodeMs: number = 0;
  statsDecodeTokens: number = 0;
  tokensUncachedInput: number = 0;
  tokensOutput: number = 0;
  tokensCacheRead: number = 0;
  tokensCacheWrite: number = 0;
  agentPreset: string = '';
  queued: QueuedItem[] = [];
  private revisions: Map<string, number> = new Map<string, number>();

  private apply(key: string, value: Object | undefined, seq: number): boolean {
    if (value === undefined || seq <= (this.revisions.get(key) ?? -1)) { return false; }
    if (key === PROJECTION_SESSION_STATS && isRecord(value)) {
      this.statsTurns = getNumber(value, 'turns') ?? 0;
      this.statsSteps = getNumber(value, 'steps') ?? 0;
      this.statsLlmMs = getNumber(value, 'llmMs') ?? 0;
      this.statsToolMs = getNumber(value, 'toolMs') ?? 0;
      this.statsTtftMs = getNumber(value, 'ttftMs') ?? 0;
      this.statsTtftSteps = getNumber(value, 'ttftSteps') ?? 0;
      this.statsDecodeMs = getNumber(value, 'decodeMs') ?? 0;
      this.statsDecodeTokens = getNumber(value, 'decodeTokens') ?? 0;
    } else if (key === PROJECTION_TOKEN_USAGE && isRecord(value)) {
      this.tokensUncachedInput = getNumber(value, 'uncachedInputTokens') ?? 0;
      this.tokensOutput = getNumber(value, 'outputTokens') ?? 0;
      this.tokensCacheRead = getNumber(value, 'cacheReadTokens') ?? 0;
      this.tokensCacheWrite = getNumber(value, 'cacheWriteTokens') ?? 0;
    } else if (key === PROJECTION_AGENT_PRESET) {
      this.agentPreset = typeof value === 'string' ? String(value) : '';
    } else if (key === PROJECTION_INBOX && isRecord(value)) {
      this.queued = inboxRows(value);
    } else {
      return false;
    }
    this.revisions.set(key, seq);
    return true;
  }

  snapshot(block: Object | undefined): void {
    const values = getRecord(block, 'values');
    if (values === undefined) { return; }
    const seq = getNumber(block, 'asOfSeq') ?? 0;
    for (const key of [PROJECTION_SESSION_STATS, PROJECTION_TOKEN_USAGE, PROJECTION_AGENT_PRESET, PROJECTION_INBOX]) {
      this.apply(key, getField(values, key), seq);
    }
  }

  update(frame: Object): boolean {
    const seq = getNumber(frame, 'seq') ?? 0;
    const changes = getArray(frame, 'changes');
    if (changes === undefined) {
      return this.apply(getString(frame, 'key') ?? '', getField(frame, 'value'), seq);
    }
    let changed: boolean = false;
    for (const item of changes) {
      if (this.apply(getString(item, 'key') ?? '', getField(item, 'val'), seq)) {
        changed = true;
      }
    }
    return changed;
  }
}
