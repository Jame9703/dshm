/**
 * 同一会话的 follow 快照与 control 增量可能交错。不同投影并不在同一事件更新，
 * 因此各自记录 seq，旧快照可以补缺项但不能回滚已有数据。
 */
import { getArray, getBoolean, getField, getNumber, getRecord, getString, isRecord } from 'connection';
import { PROJECTION_AGENT_PRESET, PROJECTION_GOAL, PROJECTION_INBOX, PROJECTION_MODEL_SELECTION, PROJECTION_PLAN, PROJECTION_SESSION_STATS, PROJECTION_TOKEN_USAGE } from 'dshcompat';
import type { ModelSelection } from './Settings';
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

/** 分支只挂到最后一步的可见助手正文，不能挂在思考、工具请求或内部上下文上。 */
function hasForkReply(data: Object | undefined): boolean {
  const message: Object | undefined = getRecord(data, 'message');
  const content: Object[] | undefined = getArray(message, 'content');
  if (content === undefined) {
    const text: string = (getString(message, 'content') ?? '').trimStart();
    return text.length > 0 && !text.startsWith('<system-reminder>');
  }
  let visible: boolean = false;
  for (const part of content) {
    const kind: string = getString(part, 'type') ?? '';
    if (kind === 'tool-call' || kind === 'tool_call' || kind === 'tool-use' || kind === 'tool_use') {
      return false;
    }
    if (!visible && kind === 'text') {
      const text: string = (getString(part, 'text') ?? '').trimStart();
      if (text.startsWith('<system-reminder>')) { return false; }
      visible = text.length > 0;
    }
  }
  return visible;
}

class TurnMeter {
  private turn: number = -1;
  private step: number = -1;
  private stage: string = '';
  private sum: number = 0;
  private metered: boolean = true;
  private canFork: boolean = false;
  private reply: number = -1;
  private lastSeq: number = -1;

  accept(event: Object, totals: Map<string, number>, forks: Map<string, number>): void {
    const type = getString(event, 'type');
    const data = getRecord(event, 'data');
    const seq: number = getNumber(event, 'seq') ?? -1;
    const turn: number = getNumber(data, 'turn') ?? -1;
    const step: number = getNumber(data, 'step') ?? -1;
    if (!Number.isSafeInteger(seq) || seq < 0) {
      this.turn = -1;
      return;
    }
    if (type === 'turn/start') {
      this.turn = Number.isSafeInteger(turn) ? turn : -1;
      this.stage = 'idle';
      this.sum = 0;
      this.metered = true;
      this.canFork = false;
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
      if (turn === this.turn && this.stage === 'idle' && this.reply >= 0 &&
        getString(getRecord(data, 'reason'), 'kind') === 'completed') {
        const id: string = `ev-${this.reply}`;
        if (this.metered && this.sum > 0) { totals.set(id, this.sum); }
        // atSeq 是闭区间的结束事件，不能用助手消息的序号替代。
        if (this.canFork) { forks.set(id, seq); }
      }
      this.turn = -1;
      return;
    }
    if (type === 'step/start' && this.stage === 'idle' && turn === this.turn && step >= 0 && Number.isSafeInteger(step)) {
      this.step = step;
      this.reply = -1;
      this.canFork = false;
      this.stage = 'open';
    } else if (type === 'llm/retry-started' && this.stage === 'retry' && step === this.step && turn === this.turn) {
      this.stage = 'open';
    } else if (type === 'assistant/message' || type === 'assistant/attempt') {
      const total = data === undefined ? undefined : sampleTotal(data);
      if (turn !== this.turn || step !== this.step || this.stage !== 'open') {
        this.turn = -1;
        return;
      }
      // 用量不是 Host 必填字段。缺失时只隐藏统计，不丢失已验证的轮次边界。
      if (total === undefined) {
        this.metered = false;
      } else {
        this.sum += total;
      }
      if (type === 'assistant/message') {
        this.reply = seq;
        this.canFork = hasForkReply(data);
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
    } else if (type === 'tool/result' || type === 'user/message') {
      this.canFork = false;
    } else if (type === 'step/start' || type === 'step/end' || type === 'llm/retry' || type === 'llm/retry-started') {
      this.turn = -1;
    }
  }
}

/** 会话投影和选择回执共用同一份模型结构，缺省强度由适配器决定。 */
export function sessionModelSelection(value: Object | undefined): ModelSelection | undefined {
  const provider: string = getString(value, 'provider') ?? '';
  const model: string = getString(value, 'model') ?? '';
  const effort: string = getString(value, 'reasoningEffort') ?? '';
  if (!provider.trim() || !model.trim() ||
    (getField(value, 'reasoningEffort') !== undefined && !effort.trim())) {
    return undefined;
  }
  return { provider: provider, modelId: model, effort: effort };
}

export class SessionActivity {
  readonly replyTokens: Map<string, number> = new Map<string, number>();
  readonly replyForkSeq: Map<string, number> = new Map<string, number>();
  forkPending: boolean = false;
  private live: TurnMeter = new TurnMeter();

  history(records: Object[] | undefined, follow: boolean): void {
    // page 只补历史，不能重置正在接收增量的计数器。
    const meter = new TurnMeter();
    if (follow) { this.live = meter; }
    if (records === undefined) { return; }
    for (const record of records) {
      const event = getRecord(record, 'event');
      if (event !== undefined) { meter.accept(event, this.replyTokens, this.replyForkSeq); }
    }
  }

  event(value: Object): void {
    this.live.accept(value, this.replyTokens, this.replyForkSeq);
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
  sessionSelection: ModelSelection | undefined = undefined;
  modelWriteId: number = 0;
  queued: QueuedItem[] = [];
  planActive: boolean = false;
  planPending: boolean = false;
  goalText: string = '';
  goalId: string = '';
  goalRevision: number = 0;
  goalPhase: string = '';
  goalActivation: string = '';
  goalBlockedReason: string = '';
  goalRoundsStarted: number = 0;
  goalMaxRounds: number = 0;
  /** 读取开始后若目标或激活状态已推进，旧回包不得覆盖新状态。 */
  goalReadId: number = 0;
  /** 同一会话可能在 create 回执前又被其他客户端修改或清空。 */
  goalChangeId: number = 0;
  goalWriting: boolean = false;
  private revisions: Map<string, number> = new Map<string, number>();

  /** 持久投影把目标放在 goal 下，goals/get 和修改回包直接返回 GoalView。 */
  setGoal(value: Object | null | undefined): boolean {
    const empty: boolean = value === undefined || value === null;
    const goal: Object | null | undefined = getRecord(value, 'goal') ?? value;
    const id: string = getString(goal, 'id') ?? '';
    const revision: number = getNumber(goal, 'revision') ?? 0;
    const text: string = getString(goal, 'objective') ?? '';
    const phase: string = getString(goal, 'phase') ?? '';
    if (!empty && (!id || !Number.isSafeInteger(revision) || revision < 1 || !text ||
      (phase !== 'active' && phase !== 'blocked' && phase !== 'paused' && phase !== 'complete'))) {
      return false;
    }
    if (id.length > 0 && id === this.goalId && revision < this.goalRevision) {
      return false;
    }
    const same: boolean = id === this.goalId && revision === this.goalRevision;
    const samePhase: boolean = id === this.goalId && phase === this.goalPhase;
    const activation: string = getString(value, 'activation') ?? (samePhase ? this.goalActivation : '');
    if (!same || activation !== this.goalActivation) {
      this.goalReadId++;
      this.goalChangeId++;
    }
    this.goalId = id;
    this.goalRevision = revision;
    this.goalText = phase === 'complete' ? '' : text;
    this.goalPhase = phase;
    this.goalActivation = activation;
    this.goalBlockedReason = getString(getRecord(goal, 'blockedReason'), 'message') ?? '';
    this.goalRoundsStarted = Math.max(same ? this.goalRoundsStarted : 0, getNumber(value, 'roundsStarted') ?? 0);
    this.goalMaxRounds = getNumber(goal, 'maxGoalRounds') ?? 0;
    return true;
  }

  /** activation 仅存在于当前进程，不能从 active 阶段推断。 */
  setGoalActivation(goal: Object): boolean {
    const activation: string = getString(goal, 'activation') ?? '';
    if (!this.goalId || getString(goal, 'id') !== this.goalId || getNumber(goal, 'revision') !== this.goalRevision
      || (activation !== 'armed' && activation !== 'disarmed')) {
      return false;
    }
    this.goalReadId++;
    this.goalActivation = activation;
    return true;
  }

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
    } else if (key === PROJECTION_MODEL_SELECTION && isRecord(value) && Number.isSafeInteger(seq)) {
      // wire.next 已经是 pending ?? lastUsed。只有明确的 null 才撤销会话路由。
      const next: Object | null | undefined = getField(value, 'next');
      const selection: ModelSelection | undefined = next === null ? undefined : sessionModelSelection(next);
      if (next !== null && selection === undefined) { return false; }
      this.sessionSelection = selection;
    } else if (key === PROJECTION_INBOX && isRecord(value)) {
      this.queued = inboxRows(value);
    } else if (key === PROJECTION_GOAL) {
      if (!this.setGoal(value)) { return false; }
    } else if (key === PROJECTION_PLAN) {
      const active: boolean | undefined = getBoolean(value, 'active');
      const pending: boolean | undefined = getBoolean(value, 'pending');
      if (active === undefined || pending === undefined) { return false; }
      this.planActive = active;
      this.planPending = pending;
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
    for (const key of [PROJECTION_SESSION_STATS, PROJECTION_TOKEN_USAGE, PROJECTION_AGENT_PRESET, PROJECTION_INBOX,
      PROJECTION_GOAL, PROJECTION_PLAN, PROJECTION_MODEL_SELECTION]) {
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
