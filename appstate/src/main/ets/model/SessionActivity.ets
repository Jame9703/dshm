/**
 * 同一会话的 follow 快照与 control 增量可能交错。不同投影并不在同一事件更新，
 * 因此各自记录 seq，旧快照可以补缺项但不能回滚已有数据。
 */
import { getArray, getBoolean, getField, getNumber, getRecord, getString, isRecord } from 'connection';
import { PROJECTION_AGENT_PRESET, PROJECTION_CONVERSATION_CONTINUATION, PROJECTION_GOAL, PROJECTION_INBOX, PROJECTION_MODEL_SELECTION, PROJECTION_PLAN, PROJECTION_TODOS, PROJECTION_SESSION_STATS, PROJECTION_TOKEN_USAGE, PROJECTION_USER_QUESTIONS } from 'dshcompat';
import type { ModelSelection } from './Settings';
import { projectQueuedItems } from './Wire';
import type { QueuedAttachmentProjector, QueuedItem, SessionQueuedItem } from './Wire';

function inboxRows(value: Object, owner: number, projectAttachment?: QueuedAttachmentProjector): QueuedItem[] {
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
  return projectQueuedItems(rows, owner, projectAttachment);
}

/** inputTokens 仅含未命中缓存的部分。推理已计入输出，不能再次加进总量。 */
export interface ReplyCounts {
  uncachedInputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  reasoningTokens?: number;
}

export interface ReplyUsageRoute extends ReplyCounts {
  provider: string;
  model: string;
}

export interface ReplyUsage extends ReplyCounts {
  /** 仅当每次请求都有明确归属时，才按提供方和模型给出明细。 */
  routes?: ReplyUsageRoute[];
}

function emptyReplyUsage(): ReplyUsage {
  return {
    uncachedInputTokens: 0, outputTokens: 0, totalTokens: 0,
    cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0, routes: []
  };
}

/** 缺报为 undefined，非法为 -1。非法的可选字段也应拒绝整次统计。 */
function usageCount(usage: Object, key: string): number | undefined {
  if (getField(usage, key) === undefined) { return undefined; }
  const n: number = getNumber(usage, key) ?? -1;
  return Number.isSafeInteger(n) && n >= 0 ? n : -1;
}

/** 对齐 dsh-token-meter/turn-usage：结算消息优先直接用量，重试仅取最后一个原始 usage 块。 */
function usageOfAttempt(data: Object, settled: boolean): Object | undefined {
  if (settled && getField(data, 'usage') !== undefined) { return getRecord(data, 'usage'); }
  const stream = getArray(data, 'stream');
  if (stream !== undefined) {
    for (let i = stream.length - 1; i >= 0; i--) {
      if (getString(stream[i], 'type') !== 'chunk') { continue; }
      const chunk = getRecord(stream[i], 'chunk');
      if (getString(chunk, 'type') === 'usage') { return getRecord(chunk, 'usage'); }
    }
  }
  return undefined;
}

function sampleUsage(data: Object, settled: boolean): ReplyUsageRoute | undefined {
  const usage = usageOfAttempt(data, settled);
  if (usage === undefined) { return undefined; }
  const input = usageCount(usage, 'inputTokens');
  const output = usageCount(usage, 'outputTokens');
  const read = usageCount(usage, 'cacheReadTokens');
  const write = usageCount(usage, 'cacheWriteTokens');
  const reasoning = usageCount(usage, 'reasoningTokens');
  const reported = usageCount(usage, 'totalTokens');
  if (input === undefined || output === undefined || input < 0 || output < 0 ||
    (read ?? 0) < 0 || (write ?? 0) < 0 || (reasoning ?? 0) < 0 || (reasoning ?? 0) > output) {
    return undefined;
  }
  const known: number = input + output + (read ?? 0) + (write ?? 0);
  const complete: boolean = read !== undefined && write !== undefined;
  if (!Number.isSafeInteger(known) || (reported === undefined && !complete) ||
    (reported !== undefined && (reported < known || (complete && reported !== known)))) {
    return undefined;
  }
  const source = settled ? getRecord(getRecord(data, 'message'), 'source') : undefined;
  return {
    provider: getString(source, 'provider') ?? '', model: getString(source, 'model') ?? '',
    uncachedInputTokens: input, outputTokens: output, totalTokens: reported ?? known,
    cacheReadTokens: read, cacheWriteTokens: write, reasoningTokens: reasoning
  };
}

function addOptionalCount(a: number | undefined, b: number | undefined): number | undefined {
  return a !== undefined && b !== undefined ? a + b : undefined;
}

function accumulateCounts(counts: ReplyCounts, sample: ReplyCounts, total: number): void {
  counts.totalTokens = total;
  counts.uncachedInputTokens += sample.uncachedInputTokens;
  counts.outputTokens += sample.outputTokens;
  counts.cacheReadTokens = addOptionalCount(counts.cacheReadTokens, sample.cacheReadTokens);
  counts.cacheWriteTokens = addOptionalCount(counts.cacheWriteTokens, sample.cacheWriteTokens);
  counts.reasoningTokens = addOptionalCount(counts.reasoningTokens, sample.reasoningTokens);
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

interface BoundaryCoordinates {
  turn: number;
  step: number;
}

function completedTurn(data: Object | undefined): boolean {
  return getString(getRecord(data, 'reason'), 'kind') === 'completed';
}

/** 页首可能始于半轮。仅保留跨页计量所需的标量，不持有正文、附件、工具结果或 stream。 */
class BoundaryEvent {
  seq: number;
  type: string;
  data: BoundaryCoordinates;
  completed: boolean;
  canFork: boolean;
  sample?: ReplyUsageRoute;

  constructor(event: Object) {
    const data = getRecord(event, 'data');
    this.seq = getNumber(event, 'seq') ?? -1;
    this.type = getString(event, 'type') ?? '';
    this.data = { turn: getNumber(data, 'turn') ?? -1, step: getNumber(data, 'step') ?? -1 };
    this.completed = completedTurn(data);
    this.canFork = this.type === 'assistant/message' && hasForkReply(data);
    if (data !== undefined && (this.type === 'assistant/message' || this.type === 'assistant/attempt')) {
      this.sample = sampleUsage(data, this.type === 'assistant/message');
    }
  }
}

class TurnMeter {
  private turn: number = -1;
  private startSeq: number = -1;
  private step: number = -1;
  private stage: string = '';
  private sum: number = 0;
  private usage: ReplyUsage = emptyReplyUsage();
  private metered: boolean = true;
  private canFork: boolean = false;
  private reply: number = -1;
  private lastSeq: number = -1;

  /** 长轮次的 page 可能先于 follow 到达，较短快照不能丢弃已经验证的起点。 */
  coversHead(first: number): boolean {
    return this.turn >= 0 && first > this.startSeq && first <= this.lastSeq + 1;
  }

  extendsLive(live: TurnMeter): boolean {
    return this.turn >= 0 && this.lastSeq > live.lastSeq;
  }

  private addSample(sample: ReplyUsageRoute): void {
    const total = sample.totalTokens;
    this.sum += total;
    // 所有分量均非负且不大于完整总量，校验总量也就覆盖了各分量与分模型累加。
    if (!Number.isSafeInteger(this.sum)) {
      this.metered = false;
      return;
    }
    accumulateCounts(this.usage, sample, this.sum);
    const routes = this.usage.routes;
    if (routes === undefined) { return; }
    if (!sample.provider.trim() || !sample.model.trim()) {
      this.usage.routes = undefined;
      return;
    }
    const row = routes.find((r: ReplyUsageRoute): boolean => r.provider === sample.provider && r.model === sample.model);
    if (row === undefined) {
      routes.push(sample);
    } else {
      accumulateCounts(row, sample, row.totalTokens + total);
    }
  }

  accept(event: Object, totals: Map<string, number>, forks: Map<string, number>, details: Map<string, ReplyUsage>): void {
    const type = getString(event, 'type');
    const data = getRecord(event, 'data');
    const seq: number = getNumber(event, 'seq') ?? -1;
    const turn: number = getNumber(data, 'turn') ?? -1;
    const step: number = getNumber(data, 'step') ?? -1;
    if (!Number.isSafeInteger(seq) || seq < 0) {
      this.turn = -1;
      return;
    }
    if (seq <= this.lastSeq) { return; }
    if (type === 'turn/start') {
      if (this.turn === turn) {
        this.turn = -1;
        return;
      }
      this.turn = Number.isSafeInteger(turn) ? turn : -1;
      this.startSeq = seq;
      this.stage = 'idle';
      this.sum = 0;
      this.usage = emptyReplyUsage();
      this.metered = true;
      this.canFork = false;
      this.reply = -1;
      this.lastSeq = seq;
      return;
    }
    if (this.turn < 0) { return; }
    if (seq !== this.lastSeq + 1) {
      this.turn = -1;
      return;
    }
    this.lastSeq = seq;
    if (type === 'turn/end') {
      if (turn === this.turn && this.stage === 'idle' && this.reply >= 0 &&
        (event instanceof BoundaryEvent ? event.completed : completedTurn(data))) {
        const id: string = `ev-${this.reply}`;
        if (this.metered && this.sum > 0) {
          totals.set(id, this.sum);
          details.set(id, this.usage);
        }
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
      if (turn !== this.turn || step !== this.step || this.stage !== 'open') {
        this.turn = -1;
        return;
      }
      // 用量不是 Host 必填字段。缺失时只隐藏统计，不丢失已验证的轮次边界。
      const sample = event instanceof BoundaryEvent ? event.sample
        : (data === undefined ? undefined : sampleUsage(data, type === 'assistant/message'));
      if (sample === undefined) {
        this.metered = false;
      } else if (this.metered) {
        this.addSample(sample);
      }
      if (type === 'assistant/message') {
        this.reply = seq;
        if (event instanceof BoundaryEvent) {
          this.canFork = event.canFork;
        } else {
          this.canFork = hasForkReply(data);
        }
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

export interface TurnTodo {
  content: string;
  status: string;
}

export class SessionActivity {
  private readonly projectAttachment?: QueuedAttachmentProjector;

  constructor(projectAttachment?: QueuedAttachmentProjector) {
    this.projectAttachment = projectAttachment;
  }

  todos: TurnTodo[] = [];

  /** session/list 不带清单，按事件序号合并 follow、page 和 control，禁止前插覆盖最新轮次。 */
  // Keep one local deadline per session. History prepends and duplicate frames must not restart it.
  activeRetrySeq: number = 0;
  retryDeadline: number = 0;
  private retryBoundary: number = 0;
  /** 当前历史窗口内最后一条有效继承历史标记（session/end-seed data.inherited===true）的真实序号，-1 表示没有。 */
  inheritedSeq: number = -1;

  private noteInherited(event: Object): void {
    if (getString(event, 'type') !== 'session/end-seed') { return; }
    const data: Object | undefined = getRecord(event, 'data');
    if (getBoolean(data, 'inherited') !== true) { return; }
    const seq: number = getNumber(event, 'seq') ?? -1;
    if (!Number.isSafeInteger(seq) || seq < 0) { return; }
    if (seq > this.inheritedSeq) { this.inheritedSeq = seq; }
  }

  /** 历史窗口被清空或重置时丢弃旧标记，避免再次装载页时复活。 */
  resetInherited(): void {
    this.inheritedSeq = -1;
  }

  private acceptRetryEvent(event: Object): void {
    const type = getString(event, 'type');
    if (type !== 'llm/retry' && type !== 'turn/start' && type !== 'step/start' &&
      type !== 'step/end' && type !== 'turn/end' && type !== 'assistant/message') { return; }
    const seq = getNumber(event, 'seq') ?? 0;
    if (!Number.isSafeInteger(seq) || seq <= this.retryBoundary) { return; }
    if (type === 'llm/retry') {
      const data = getRecord(event, 'data');
      const delay = getNumber(data, 'delayMs') ?? -1;
      if (!getString(data, 'retryId') || !Number.isFinite(delay) || delay < 0 || delay > 2147483647) { return; }
      this.activeRetrySeq = seq;
      this.retryDeadline = Date.now() + delay;
    } else {
      this.activeRetrySeq = 0;
      this.retryDeadline = 0;
    }
    this.retryBoundary = seq;
  }

  private acceptTodoEvent(event: Object): void {
    const type = getString(event, 'type');
    if (type !== 'turn/start' && type !== 'todo/write') { return; }
    const seq = getNumber(event, 'seq') ?? -1;
    const todos: Object[] | undefined = type === 'turn/start' ? [] : getArray(getRecord(event, 'data'), 'todos');
    this.apply(PROJECTION_TODOS, todos, seq);
  }

  readonly replyTokens: Map<string, number> = new Map<string, number>();
  readonly replyUsage: Map<string, ReplyUsage> = new Map<string, ReplyUsage>();
  readonly replyForkSeq: Map<string, number> = new Map<string, number>();
  forkPending: boolean = false;
  private live: TurnMeter = new TurnMeter();
  private headSeq: number = -1;
  private headOpen: boolean = false;
  private head: BoundaryEvent[] = [];

  private rememberHead(event: Object): void {
    if (!this.headOpen) { return; }
    const seq = getNumber(event, 'seq') ?? -1;
    const expected = this.headSeq + this.head.length;
    if (seq < expected) { return; }
    const type = getString(event, 'type');
    if (seq !== expected || type === 'turn/start') {
      this.headOpen = false;
      return;
    }
    this.head.push(event instanceof BoundaryEvent ? event : new BoundaryEvent(event));
    if (type === 'turn/end') { this.headOpen = false; }
  }

  history(records: Object[] | undefined, follow: boolean): void {
    if (records === undefined || records.length === 0) { return; }
    const first = getNumber(getRecord(records[0], 'event'), 'seq') ?? -1;
    const meter = follow && this.live.coversHead(first) ? this.live : new TurnMeter();
    if (follow) { this.live = meter; }
    const earlier = first >= 0 && (this.headSeq < 0 || first < this.headSeq);
    const previous = this.head;
    const unfinished = this.headOpen;
    if (earlier) {
      this.headSeq = first;
      this.headOpen = first > 0;
      this.head = [];
    }
    for (const record of records) {
      const event = getRecord(record, 'event');
      if (event === undefined) { continue; }
      this.acceptRetryEvent(event);
      this.acceptTodoEvent(event);
      this.noteInherited(event);
      if (this.headOpen) { this.rememberHead(event); }
      meter.accept(event, this.replyTokens, this.replyForkSeq, this.replyUsage);
    }
    if (earlier && previous.length > 0) {
      const last = getNumber(getRecord(records[records.length - 1], 'event'), 'seq') ?? -1;
      if (last < previous[0].seq - 1) { return; }
      for (const tail of previous) {
        if (tail.seq <= last) { continue; }
        this.rememberHead(tail);
        meter.accept(tail, this.replyTokens, this.replyForkSeq, this.replyUsage);
      }
      if (unfinished && !this.headOpen) { this.live = meter; }
    }
    // 较早页只补历史，唯有包含未结束轮次且已读到更晚序号时才接管后续增量。
    if (!follow && meter.extendsLive(this.live)) { this.live = meter; }
  }

  event(value: Object): void {
    this.acceptRetryEvent(value);
    this.acceptTodoEvent(value);
    this.noteInherited(value);
    // follow 可能先于 control 到达；新一轮已开始时不要再呈现上一轮的重试入口。
    if (getString(value, 'type') === 'turn/start') {
      this.retireRetry(getNumber(value, 'seq') ?? -1);
    }
    if (this.headOpen) { this.rememberHead(value); }
    this.live.accept(value, this.replyTokens, this.replyForkSeq, this.replyUsage);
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
  private static nextQueueOwner: number = 0;
  readonly queueOwner: number = ++SessionActivity.nextQueueOwner;
  queued: QueuedItem[] = [];
  /** 只保留可补答请求，不把已结算答案或收件箱正文留在题卡缓存中。 */
  continuedQuestions: Object[] = [];
  queuedQuestionCalls: Set<string> = new Set<string>();
  answeredQuestionCalls: Set<string> = new Set<string>();
  questionRevision: number = 0;

  private projectQuestions(value: Object): void {
    const active = getArray(value, 'active');
    const rows: Object[] = [];
    const seen: Set<string> = new Set<string>();
    if (active !== undefined) {
      for (const row of active) {
        const id = getString(row, 'callId') ?? '';
        if (!id || seen.has(id)) {
          rows.length = 0;
          break;
        }
        seen.add(id);
        if (getString(row, 'state') === 'continued') { rows.push(row); }
      }
    }
    this.continuedQuestions = rows;
    this.answeredQuestionCalls.forEach((id: string): void => {
      if (!seen.has(id)) { this.answeredQuestionCalls.delete(id); }
    });
    this.questionRevision++;
  }

  private projectQueuedQuestions(value: Object): void {
    const queued: Set<string> = new Set<string>();
    for (const lane of ['next-step', 'next-turn']) {
      const messages = getArray(value, lane);
      if (messages === undefined) { continue; }
      for (const message of messages) {
        const source = getRecord(message, 'source');
        const id = getString(source, 'callId');
        if (id && getString(source, 'kind') === 'user-question-reply') { queued.add(id); }
      }
    }
    this.queuedQuestionCalls = queued;
    this.questionRevision++;
  }
  retryFailureSeq: number = -1;
  retryPending: boolean = false;
  retryRequestId: string = '';
  retryInboxClear: boolean = false;
  private retryRetiredThrough: number = -1;

  retireRetry(seq: number): void {
    if (!Number.isSafeInteger(seq) || seq < 0) { return; }
    this.retryRetiredThrough = Math.max(this.retryRetiredThrough, seq);
    if (this.retryFailureSeq <= this.retryRetiredThrough) {
      this.retryFailureSeq = -1;
      this.retryRequestId = '';
    }
  }
  planActive: boolean = false;
  planPending: boolean = false;
  goalText: string = '';
  goalId: string = '';
  goalRevision: number = 0;
  goalPhase: string = '';
  goalActivation: string = '';
  goalActivationNeeded: boolean = false;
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
    // The durable projection omits process-local activation. Never carry it across revisions.
    const samePhase: boolean = same && phase === this.goalPhase;
    const activation: string = getString(value, 'activation') ?? (samePhase ? this.goalActivation : '');
    this.goalActivationNeeded = phase === 'active' && !activation && (!samePhase || this.goalActivationNeeded);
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
    this.goalActivationNeeded = false;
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
      if (value !== null && typeof value !== 'string') { return false; }
      this.agentPreset = typeof value === 'string' ? String(value) : '';
    } else if (key === PROJECTION_MODEL_SELECTION && isRecord(value) && Number.isSafeInteger(seq)) {
      // wire.next 已经是 pending ?? lastUsed。只有明确的 null 才撤销会话路由。
      const next: Object | null | undefined = getField(value, 'next');
      const selection: ModelSelection | undefined = next === null ? undefined : sessionModelSelection(next);
      if (next !== null && selection === undefined) { return false; }
      this.sessionSelection = selection;
    } else if (key === PROJECTION_CONVERSATION_CONTINUATION) {
      if (!Number.isSafeInteger(seq) || seq < 0) { return false; }
      const ending: number = typeof value === 'number' && Number.isSafeInteger(value) &&
        value > this.retryRetiredThrough && value <= seq ? value : -1;
      if (ending !== this.retryFailureSeq) { this.retryRequestId = ''; }
      this.retryFailureSeq = ending;
    } else if (key === PROJECTION_USER_QUESTIONS) {
      if (!Number.isSafeInteger(seq) || seq < 0) { return false; }
      this.projectQuestions(value);
    } else if (key === PROJECTION_INBOX) {
      this.projectQueuedQuestions(value);
      // 显示队列过滤了系统消息，但 Host 会拒绝任何 next-turn 和用户插话。
      const turns = getArray(value, 'next-turn');
      const steps = getArray(value, 'next-step');
      this.retryInboxClear = turns !== undefined && turns.length === 0 && steps !== undefined &&
        steps.every((message: Object): boolean => {
          const kind = getString(getRecord(message, 'source'), 'kind');
          return kind !== undefined && kind.length > 0 && kind !== 'user';
        });
      if (isRecord(value)) { this.queued = inboxRows(value, this.queueOwner, this.projectAttachment); }
    } else if (key === PROJECTION_GOAL) {
      if (!this.setGoal(value)) { return false; }
    } else if (key === PROJECTION_TODOS) {
      if (!Number.isSafeInteger(seq) || seq < 0 || value !== null && !Array.isArray(value)) {
        return false;
      }
      const list: TurnTodo[] = [];
      if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i++) {
          const text: string = getString(value[i], 'content')?.trim() ?? '';
          const status: string = getString(value[i], 'status') ?? '';
          if (!text || (status !== 'pending' && status !== 'in_progress' && status !== 'completed')) {
            return false;
          }
          list.push({ content: text, status: status });
        }
      }
      this.todos = list;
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
      PROJECTION_GOAL, PROJECTION_PLAN, PROJECTION_TODOS, PROJECTION_MODEL_SELECTION, PROJECTION_CONVERSATION_CONTINUATION,
      PROJECTION_USER_QUESTIONS]) {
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
