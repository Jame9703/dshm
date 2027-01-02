/**
 * 同一会话的 follow 快照与 control 增量可能交错。不同投影并不在同一事件更新，
 * 因此各自记录 seq，旧快照可以补缺项但不能回滚已有数据。
 */
import { getArray, getBoolean, getField, getNumber, getRecord, getString, isRecord } from 'connection';
import { PROJECTION_AGENT_PRESET, PROJECTION_CONVERSATION_CONTINUATION, PROJECTION_GOAL, PROJECTION_INBOX, PROJECTION_MODEL_SELECTION, PROJECTION_PLAN, PROJECTION_TODOS, PROJECTION_SESSION_STATS, PROJECTION_TOKEN_USAGE, PROJECTION_USER_QUESTIONS } from 'dshcompat';
import type { SessionJob } from './Jobs';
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

/** Agent Teams 任务板上的单条任务视图（`agentTeam` 投影的 wire view）。 */
export interface TeamTask {
  id: string;
  revision: number;
  subject: string;
  description: string;
  status: string;
  blockedBy: string[];
  ownerName: string;
  ownerId: string;
  ready: boolean;
  writeScopes: string[];
  writeScopeWarnings: string[];
}

/** `agentTeam` 投影：已保存的开关状态、非 deleted 任务，以及可选的投影失败原因。 */
export interface TeamBoard {
  enabled: boolean;
  tasks: TeamTask[];
  failure: string;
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

/** 目标唤醒判定只保留消息身份、来源类别与坐标，不保留正文或原始消息批次。 */
class GoalInboxIdentity {
  id: string;
  human: boolean;

  constructor(id: string, human: boolean) {
    this.id = id;
    this.human = human;
  }
}

/** 对应 inbox.ts 的单个队列状态；pending 中的空 id 表示历史缺口处的未知占位。 */
class GoalInboxLane {
  pending: GoalInboxIdentity[] = [];
  claimed: Set<string> = new Set<string>();
  claimSeq: number = -1;
  firstHumanDefined: boolean = false;
}

/** 与目标唤醒有关的轻量事件：inbox splice、turn/step 边界、带坐标事件、合法 goal 消息。 */
class GoalTrackEvent {
  seq: number = -1;
  boundary: number = 0;
  explicitSession: boolean = false;
  explicitTurn: number = -1;
  explicitStep: number = -1;
  spliceTarget: number = 0;
  spliceStart: number = 0;
  spliceRemoved: number = 0;
  spliceCanceled: boolean = false;
  spliceInserted: GoalInboxIdentity[] | undefined = undefined;
  messageId: string = '';
  goalRound: number = 0;
}

class GoalPrefix {
  first: number = -1;
  events: GoalTrackEvent[] = [];
}

/** 按 WebUI conversation-nodes/{inbox,message}.ts 的批次 claim 与 waking 规则折叠事件。 */
class GoalFoldState {
  private currentTurn: number = -1;
  private currentStep: number = -1;
  private currentTurnStart: number = -1;
  private locationStep: number = -1;
  private locationTurnStart: number = -1;
  private nextTurn: GoalInboxLane = new GoalInboxLane();
  private nextStep: GoalInboxLane = new GoalInboxLane();

  /** 返回 source.round 表示真实自动唤醒，否则返回 0。 */
  apply(event: GoalTrackEvent): number {
    this.updateLocation(event);
    if (event.spliceTarget === 1) {
      this.applySplice(this.nextTurn, event);
    } else if (event.spliceTarget === 2) {
      this.applySplice(this.nextStep, event);
    }
    if (event.goalRound > 0 && this.isWaking(event.messageId)) { return event.goalRound; }
    return 0;
  }

  private updateLocation(event: GoalTrackEvent): void {
    // boundary: 1 turn/start, 2 turn/end, 3 step/start, 4 step/end
    if (event.boundary === 1) {
      if (event.explicitTurn >= 0) {
        this.currentTurn = event.explicitTurn;
        this.currentTurnStart = event.seq;
      }
      this.currentStep = -1;
    } else if (event.boundary === 3) {
      if (event.explicitTurn >= 0) {
        if (this.currentTurn !== event.explicitTurn) { this.currentTurnStart = -1; }
        this.currentTurn = event.explicitTurn;
      }
      if (event.explicitStep >= 0) { this.currentStep = event.explicitStep; }
    }
    if (!event.explicitSession && event.explicitTurn >= 0) {
      if (this.currentTurn !== event.explicitTurn) { this.currentStep = -1; this.currentTurnStart = -1; }
      this.currentTurn = event.explicitTurn;
      if (event.explicitStep >= 0) { this.currentStep = event.explicitStep; }
    }
    const locTurn: number = event.explicitSession ? -1
      : (event.explicitTurn >= 0 ? event.explicitTurn : this.currentTurn);
    let locStep: number = -1;
    if (!event.explicitSession && event.boundary !== 1 && event.boundary !== 2) {
      if (event.explicitStep >= 0) {
        locStep = event.explicitStep;
      } else if (locTurn === this.currentTurn) {
        locStep = this.currentStep;
      }
    }
    this.locationStep = locStep;
    this.locationTurnStart = locTurn >= 0 && locTurn === this.currentTurn ? this.currentTurnStart : -1;
    if (event.boundary === 4 && this.currentTurn === event.explicitTurn &&
      this.currentStep === event.explicitStep) {
      this.currentStep = -1;
    }
    if (event.boundary === 2 && this.currentTurn === event.explicitTurn) {
      this.currentTurn = -1;
      this.currentStep = -1;
    }
  }

  private isWaking(messageId: string): boolean {
    if (messageId.length === 0) { return false; }
    if (this.nextTurn.claimed.has(messageId)) { return true; }
    const turnStart: number = this.locationTurnStart;
    if (this.locationStep !== 1 || turnStart < 0) { return false; }
    if (!(this.nextStep.claimSeq > turnStart)) { return false; }
    if (!(this.nextTurn.claimSeq < turnStart)) { return false; }
    if (this.nextStep.firstHumanDefined) { return false; }
    return this.nextStep.claimed.has(messageId);
  }

  private pad(lane: GoalInboxLane, length: number): void {
    while (lane.pending.length < length) {
      lane.pending.push(new GoalInboxIdentity('', false));
    }
  }

  private applySplice(lane: GoalInboxLane, event: GoalTrackEvent): void {
    const start: number = event.spliceStart;
    const removedCount: number = event.spliceRemoved;
    const inserted: GoalInboxIdentity[] = event.spliceInserted === undefined ? [] : event.spliceInserted;
    // 序号来自宿主。畸形或过大的队列不能按其坐标分配占位，也不能继续沿用旧的领取记录。
    if (start + removedCount > 4096 || Math.max(start, lane.pending.length - removedCount) + inserted.length > 4096) {
      lane.pending = [];
      lane.claimed.clear();
      lane.claimSeq = -1;
      lane.firstHumanDefined = true;
      return;
    }
    this.pad(lane, start + removedCount);
    const pending: GoalInboxIdentity[] = lane.pending;
    const removed: GoalInboxIdentity[] = pending.slice(start, start + removedCount);
    const next: GoalInboxIdentity[] = [];
    for (let i: number = 0; i < start && i < pending.length; i++) { next.push(pending[i]); }
    for (let i: number = 0; i < inserted.length; i++) { next.push(inserted[i]); }
    for (let i: number = start + removedCount; i < pending.length; i++) { next.push(pending[i]); }
    lane.pending = next;
    if (removedCount > 0 && !event.spliceCanceled) {
      const claimed: Set<string> = new Set<string>();
      let firstHumanDefined: boolean = false;
      for (const entry of removed) {
        if (entry.id.length === 0) {
          // 历史缺口处的未知身份可能属于真人，不能据此放行 idleSteer。
          firstHumanDefined = true;
        } else {
          claimed.add(entry.id);
          if (!firstHumanDefined && entry.human) { firstHumanDefined = true; }
        }
      }
      lane.claimed = claimed;
      lane.claimSeq = event.seq;
      lane.firstHumanDefined = firstHumanDefined;
      return;
    }
    for (const entry of inserted) {
      if (entry.id.length > 0) { lane.claimed.delete(entry.id); }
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

/** actionCards 投影扁平化后的单张动作卡；未决 phase 为空串，种类专属字段使用空默认值。 */
export interface SessionActionCard {
  cardId: string;
  turn: number;
  action: string;
  title: string;
  brief: string;
  slot: string;
  initialContent: string;
  name: string;
  phase: string;
  application: string;
  pendingBuilds: string[];
  customLocation: string;
}

const AGENT_TEAM_PROJECTION: string = 'agentTeam';
const ACTION_CARDS_PROJECTION: string = 'actionCards';
const CONTEXT_PRESSURE: string = 'contextPressure';
const CONTEXT_BREAKDOWN: string = 'contextBreakdown';

function contextCount(value: Object | undefined, key: string): number {
  const count = getNumber(value, key) ?? -1;
  return Number.isSafeInteger(count) && count >= 0 ? count : -1;
}
const ACTION_CARD_PAGE: string = 'create_personalized_page';
const ACTION_CARD_PLUGIN: string = 'enable_official_plugin';
const ACTION_CARD_VIEW_KEYS: string[] = ['proposals', 'decisions'];
const ACTION_CARD_PROPOSAL_KEYS: string[] = ['cardId', 'turn', 'action', 'title', 'brief', 'details'];
const ACTION_CARD_DECISION_KEYS: string[] = ['cardId', 'action', 'phase', 'data'];
const ACTION_CARD_SLOTS: string[] = ['sidebar-right', 'page', 'sidebar-left'];
const ACTION_CARD_APPLICATIONS: string[] = ['applied', 'restart-required', 'overridden', 'failed', 'cancelled'];
const TEAM_TASK_ID_PATTERN: RegExp = /^task-(\d+)$/;
const TEAM_TASK_KEYS: string[] = [
  'id', 'revision', 'subject', 'description', 'status', 'blockedBy', 'writeScopes', 'ownerId', 'ownerName',
  'ready', 'writeScopeWarnings'
];
const TEAM_BOARD_KEYS: string[] = ['enabled', 'tasks', 'failure'];
const TEAM_TASK_STATUSES: string[] = ['pending', 'in_progress', 'completed', 'deleted'];

function hasOnlyTeamKeys(value: Object, allowed: string[]): boolean {
  const keys: string[] = Object.keys(value);
  for (let i: number = 0; i < keys.length; i++) {
    if (allowed.indexOf(keys[i]) < 0) { return false; }
  }
  return true;
}

function validTeamTaskId(value: string | undefined): string | undefined {
  if (value === undefined || value.length === 0) { return undefined; }
  const match: RegExpExecArray | null = TEAM_TASK_ID_PATTERN.exec(value);
  if (match !== null && !Number.isSafeInteger(Number(match[1]))) { return undefined; }
  return value;
}

function readTeamStringArray(row: Object, key: string, ids: boolean): string[] | undefined {
  const raw: Object[] | undefined = getArray(row, key);
  if (raw === undefined) { return undefined; }
  const out: string[] = [];
  for (let i: number = 0; i < raw.length; i++) {
    const item: Object = raw[i];
    if (typeof item !== 'string') { return undefined; }
    const text: string = item;
    if (ids && validTeamTaskId(text) === undefined) { return undefined; }
    out.push(text);
  }
  return out;
}

/** 缺省可选字段返回空串；存在但类型/取值非法返回 undefined。 */
function readOptionalTeamString(row: Object, key: string, nonEmpty: boolean): string | undefined {
  const raw: Object | undefined = getField(row, key);
  if (raw === undefined) { return ''; }
  if (typeof raw !== 'string') { return undefined; }
  const text: string = raw;
  if (nonEmpty && text.length === 0) { return undefined; }
  return text;
}

function parseTeamTask(row: Object, seen: Set<string>): TeamTask | undefined {
  if (!isRecord(row) || !hasOnlyTeamKeys(row, TEAM_TASK_KEYS)) { return undefined; }
  const id: string | undefined = validTeamTaskId(getString(row, 'id'));
  if (id === undefined || seen.has(id)) { return undefined; }
  seen.add(id);
  const revision: number | undefined = getNumber(row, 'revision');
  const subject: string | undefined = getString(row, 'subject');
  const description: string | undefined = getString(row, 'description');
  const status: string | undefined = getString(row, 'status');
  const blockedBy: string[] | undefined = readTeamStringArray(row, 'blockedBy', true);
  const writeScopes: string[] | undefined = readTeamStringArray(row, 'writeScopes', false);
  const writeScopeWarnings: string[] | undefined = readTeamStringArray(row, 'writeScopeWarnings', false);
  const ready: boolean | undefined = getBoolean(row, 'ready');
  const ownerName: string | undefined = readOptionalTeamString(row, 'ownerName', true);
  const ownerId: string | undefined = readOptionalTeamString(row, 'ownerId', true);
  if (revision === undefined || !Number.isSafeInteger(revision) || revision < 1 ||
    subject === undefined || description === undefined || status === undefined ||
    TEAM_TASK_STATUSES.indexOf(status) < 0 || blockedBy === undefined ||
    writeScopes === undefined || writeScopeWarnings === undefined || ready === undefined ||
    ownerName === undefined || ownerId === undefined) {
    return undefined;
  }
  return {
    id: id, revision: revision, subject: subject, description: description, status: status,
    blockedBy: blockedBy, ownerName: ownerName, ownerId: ownerId, ready: ready,
    writeScopes: writeScopes, writeScopeWarnings: writeScopeWarnings
  };
}

function parseTeamBoard(value: Object | null | undefined): TeamBoard | undefined {
  if (!value || !isRecord(value) || !hasOnlyTeamKeys(value, TEAM_BOARD_KEYS)) { return undefined; }
  const board: Object = value;
  const enabled: boolean | undefined = getBoolean(board, 'enabled');
  const rawTasks: Object[] | undefined = getArray(board, 'tasks');
  const failure: string | undefined = readOptionalTeamString(board, 'failure', false);
  if (enabled === undefined || rawTasks === undefined || failure === undefined) { return undefined; }
  const seen: Set<string> = new Set<string>();
  const tasks: TeamTask[] = [];
  for (let i: number = 0; i < rawTasks.length; i++) {
    const task: TeamTask | undefined = parseTeamTask(rawTasks[i], seen);
    if (task === undefined) { return undefined; }
    if (task.status !== 'deleted') { tasks.push(task); }
  }
  return { enabled: enabled, tasks: tasks, failure: failure };
}

interface ParsedActionCardDecision {
  action: string;
  phase: string;
  data: Object | undefined;
}

function parseActionCardProposal(key: string, value: Object | undefined): SessionActionCard | undefined {
  if (value === undefined || !isRecord(value) || !hasOnlyTeamKeys(value, ACTION_CARD_PROPOSAL_KEYS)) { return undefined; }
  const cardId: string | undefined = getString(value, 'cardId');
  const turn: number | undefined = getNumber(value, 'turn');
  const action: string | undefined = getString(value, 'action');
  const title: string | undefined = getString(value, 'title');
  const brief: string | undefined = getString(value, 'brief');
  const details: Object | undefined = getRecord(value, 'details');
  if (cardId === undefined || cardId.length === 0 || cardId !== key ||
    turn === undefined || !Number.isSafeInteger(turn) || turn < 0 ||
    action === undefined || action.trim().length === 0 ||
    title === undefined || title.trim().length === 0 ||
    brief === undefined || brief.trim().length === 0 ||
    details === undefined) {
    return undefined;
  }
  const card: SessionActionCard = {
    cardId: cardId, turn: turn, action: action, title: title, brief: brief,
    slot: '', initialContent: '', name: '', phase: '', application: '', pendingBuilds: [], customLocation: ''
  };
  if (action === ACTION_CARD_PAGE) {
    const slot: string | undefined = getString(details, 'slot');
    if (slot !== undefined && ACTION_CARD_SLOTS.indexOf(slot) >= 0) { card.slot = slot; }
    const content: Object | undefined = getField(details, 'initialContent');
    if (content !== undefined && typeof content === 'string') { card.initialContent = content as string; }
  } else if (action === ACTION_CARD_PLUGIN) {
    const name: Object | undefined = getField(details, 'name');
    if (name !== undefined && typeof name === 'string') { card.name = name as string; }
  }
  return card;
}

function parseActionCardDecision(key: string, value: Object | undefined): ParsedActionCardDecision | undefined {
  if (value === undefined || !isRecord(value) || !hasOnlyTeamKeys(value, ACTION_CARD_DECISION_KEYS)) { return undefined; }
  const cardId: string | undefined = getString(value, 'cardId');
  const action: string | undefined = getString(value, 'action');
  const phase: string | undefined = getString(value, 'phase');
  if (cardId === undefined || cardId.length === 0 || cardId !== key ||
    action === undefined || action.trim().length === 0 ||
    phase === undefined || phase.trim().length === 0) {
    return undefined;
  }
  let data: Object | undefined = undefined;
  if (getField(value, 'data') !== undefined) {
    data = getRecord(value, 'data');
    if (data === undefined) { return undefined; }
  }
  return { action: action, phase: phase, data: data };
}

function applyActionCardDecision(card: SessionActionCard, decision: ParsedActionCardDecision): void {
  card.phase = decision.phase;
  const data: Object | undefined = decision.data;
  if (data === undefined) { return; }
  if (card.action === ACTION_CARD_PAGE) {
    const slot: string | undefined = getString(data, 'slot');
    if (slot !== undefined && ACTION_CARD_SLOTS.indexOf(slot) >= 0) { card.slot = slot; }
    const customLocation: Object | undefined = getField(data, 'customLocation');
    if (customLocation !== undefined && typeof customLocation === 'string') {
      card.customLocation = customLocation as string;
    }
    const application: string | undefined = getString(data, 'application');
    if (application !== undefined && ACTION_CARD_APPLICATIONS.indexOf(application) >= 0) {
      card.application = application;
    }
  } else if (card.action === ACTION_CARD_PLUGIN) {
    const application: string | undefined = getString(data, 'application');
    if (application === 'restart-required') { card.application = application; }
    const rawBuilds: Object[] | undefined = getArray(data, 'pendingBuilds');
    if (rawBuilds !== undefined) {
      const builds: string[] = [];
      let valid: boolean = true;
      for (let i: number = 0; i < rawBuilds.length; i++) {
        const item: Object = rawBuilds[i];
        if (typeof item !== 'string') { valid = false; break; }
        builds.push(item as string);
      }
      if (valid) { card.pendingBuilds = builds; }
    }
  }
}

/** 只信任 actionCards 投影里的 proposal/decision；身份、同轮去重与误配均由结构判定，不读正文构造。 */
function parseActionCards(value: Object | null | undefined): Map<string, SessionActionCard> | undefined {
  if (value === undefined || value === null || !isRecord(value) || !hasOnlyTeamKeys(value, ACTION_CARD_VIEW_KEYS)) {
    return undefined;
  }
  const proposalMap: Object | undefined = getRecord(value, 'proposals');
  const decisionMap: Object | undefined = getRecord(value, 'decisions');
  if (proposalMap === undefined || decisionMap === undefined) { return undefined; }
  const proposalKeys: string[] = Object.keys(proposalMap);
  const proposals: SessionActionCard[] = [];
  const proposalActions: Map<string, string> = new Map<string, string>();
  for (let i: number = 0; i < proposalKeys.length; i++) {
    const key: string = proposalKeys[i];
    const card: SessionActionCard | undefined = parseActionCardProposal(key, getField(proposalMap, key));
    if (card === undefined) { return undefined; }
    proposals.push(card);
    proposalActions.set(card.cardId, card.action);
  }
  const decisionKeys: string[] = Object.keys(decisionMap);
  const decisions: Map<string, ParsedActionCardDecision> = new Map<string, ParsedActionCardDecision>();
  const mismatched: Set<string> = new Set<string>();
  for (let i: number = 0; i < decisionKeys.length; i++) {
    const key: string = decisionKeys[i];
    const decision: ParsedActionCardDecision | undefined = parseActionCardDecision(key, getField(decisionMap, key));
    if (decision === undefined) { return undefined; }
    const proposalAction: string | undefined = proposalActions.get(key);
    if (proposalAction === undefined) { continue; }
    if (proposalAction !== decision.action) {
      mismatched.add(key);
      continue;
    }
    decisions.set(key, decision);
  }
  const winners: Map<number, string> = new Map<number, string>();
  for (let i: number = 0; i < proposals.length; i++) {
    const card: SessionActionCard = proposals[i];
    const current: string | undefined = winners.get(card.turn);
    if (current === undefined || card.cardId < current) { winners.set(card.turn, card.cardId); }
  }
  const cards: Map<string, SessionActionCard> = new Map<string, SessionActionCard>();
  for (let i: number = 0; i < proposals.length; i++) {
    const card: SessionActionCard = proposals[i];
    if (winners.get(card.turn) !== card.cardId || mismatched.has(card.cardId)) { continue; }
    const decision: ParsedActionCardDecision | undefined = decisions.get(card.cardId);
    if (decision !== undefined) { applyActionCardDecision(card, decision); }
    cards.set(card.cardId, card);
  }
  return cards;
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

  /** 真实自动目标唤醒：user/message 的 wire seq → source.round；仅在内容变化时替换引用。 */
  goalTriggers: Map<number, number> | undefined = undefined;
  private goalLog: GoalTrackEvent[] | undefined = undefined;
  private goalState: GoalFoldState | undefined = undefined;
  private goalFirst: number = -1;
  private goalLast: number = -1;

  /** 清空本地历史缓存时一并丢弃目标唤醒索引；切会话由新的 SessionActivity 天然隔离。 */
  resetGoalTriggers(): void {
    this.goalTriggers = undefined;
    this.goalLog = undefined;
    this.goalState = undefined;
    this.goalFirst = -1;
    this.goalLast = -1;
  }

  private parseGoalTrackEvent(event: Object | undefined, seq: number): GoalTrackEvent | undefined {
    if (event === undefined) { return undefined; }
    const type: string = getString(event, 'type') ?? '';
    const data: Object | undefined = getRecord(event, 'data');
    let boundary: number = 0;
    if (type === 'turn/start') {
      boundary = 1;
    } else if (type === 'turn/end') {
      boundary = 2;
    } else if (type === 'step/start') {
      boundary = 3;
    } else if (type === 'step/end') {
      boundary = 4;
    }
    const turnValue: Object | null | undefined = getField(data, 'turn');
    const explicitSession: boolean = turnValue === null;
    let explicitTurn: number = -1;
    let explicitStep: number = -1;
    if (!explicitSession) {
      const rawTurn: number | undefined = getNumber(data, 'turn');
      if (rawTurn !== undefined && Number.isSafeInteger(rawTurn) && rawTurn >= 0) { explicitTurn = rawTurn; }
      const rawStep: number | undefined = getNumber(data, 'step');
      if (rawStep !== undefined && Number.isSafeInteger(rawStep) && rawStep >= 0) { explicitStep = rawStep; }
    }
    const hasCoordinates: boolean = explicitSession || explicitTurn >= 0 || explicitStep >= 0;
    let spliceTarget: number = 0;
    let spliceStart: number = 0;
    let spliceRemoved: number = 0;
    let spliceCanceled: boolean = false;
    let spliceInserted: GoalInboxIdentity[] | undefined = undefined;
    if (type === 'agent/inbox/spliced' && data !== undefined) {
      const target: string = getString(data, 'target') ?? '';
      if (target === 'next-turn' || target === 'next-step') {
        const rawStart: number | undefined = getNumber(data, 'start');
        const removedValue: Object | null | undefined = getField(data, 'removedCount');
        const removedCount: number | undefined = removedValue === undefined || removedValue === null
          ? 0 : getNumber(data, 'removedCount');
        if (rawStart !== undefined && Number.isSafeInteger(rawStart) && rawStart >= 0 &&
          removedCount !== undefined && Number.isSafeInteger(removedCount) && removedCount >= 0) {
          spliceTarget = target === 'next-turn' ? 1 : 2;
          spliceStart = rawStart;
          spliceRemoved = removedCount;
          spliceCanceled = getString(data, 'outcome') === 'canceled';
          const rawInserted: Object[] | undefined = getArray(data, 'inserted');
          const inserted: GoalInboxIdentity[] = [];
          if (rawInserted && rawInserted.length > 4096) {
            spliceStart = 4097;
          } else if (rawInserted !== undefined) {
            for (const message of rawInserted) {
              const id: string = getString(message, 'id') ?? '';
              if (id.length > 0 && id.length <= 512) {
                const source: Object | undefined = getRecord(message, 'source');
                inserted.push(new GoalInboxIdentity(id, getString(source, 'kind') === 'user'));
              } else {
                inserted.push(new GoalInboxIdentity('', false));
              }
            }
          }
          spliceInserted = inserted;
        }
      }
    }
    let goalRound: number = 0;
    let messageId: string = '';
    if (type === 'user/message' && data !== undefined) {
      const surface: Object | undefined = getField(event, 'surfaceOp');
      const surfaceKind: string | undefined = getString(event, 'surfaceOp');
      const appendSurface: boolean = surface === undefined || surfaceKind === 'append';
      if (appendSurface) {
        const source: Object | undefined = getRecord(data, 'source');
        if (getString(source, 'kind') === 'goal') {
          const goalId: string = getString(source, 'goalId') ?? '';
          const id: string = getString(data, 'id') ?? '';
          const round: number | undefined = getNumber(source, 'round');
          if (goalId.length > 0 && id.length > 0 && round !== undefined &&
            Number.isSafeInteger(round) && round > 0) {
            goalRound = round;
            messageId = id;
          }
        }
      }
    }
    const isSplice: boolean = spliceTarget !== 0;
    const isBoundary: boolean = boundary !== 0;
    const isGoal: boolean = goalRound > 0;
    if (!isSplice && !isBoundary && !hasCoordinates && !isGoal) { return undefined; }
    const tracked: GoalTrackEvent = new GoalTrackEvent();
    tracked.seq = seq;
    tracked.boundary = boundary;
    tracked.explicitSession = explicitSession;
    tracked.explicitTurn = explicitTurn;
    tracked.explicitStep = explicitStep;
    if (isSplice) {
      tracked.spliceTarget = spliceTarget;
      tracked.spliceStart = spliceStart;
      tracked.spliceRemoved = spliceRemoved;
      tracked.spliceCanceled = spliceCanceled;
      tracked.spliceInserted = spliceInserted;
    }
    if (isGoal) {
      tracked.messageId = messageId;
      tracked.goalRound = goalRound;
    }
    return tracked;
  }

  private startGoalSegment(seq: number): void {
    this.goalFirst = seq;
    this.goalLast = seq - 1;
    this.goalLog = undefined;
    this.goalState = undefined;
  }

  private addGoalTrigger(seq: number, round: number): void {
    const current: Map<number, number> | undefined = this.goalTriggers;
    if (current !== undefined && current.get(seq) === round) { return; }
    const next: Map<number, number> = new Map<number, number>();
    if (current !== undefined) {
      current.forEach((value: number, key: number): void => { next.set(key, value); });
    }
    next.set(seq, round);
    this.goalTriggers = next;
  }

  private mergeGoalTriggers(found: Map<number, number>): void {
    const current: Map<number, number> | undefined = this.goalTriggers;
    let changed: boolean = current === undefined;
    if (current !== undefined) {
      found.forEach((round: number, seq: number): void => {
        if (current.get(seq) !== round) { changed = true; }
      });
    }
    if (!changed) { return; }
    const next: Map<number, number> = new Map<number, number>();
    if (current !== undefined) {
      current.forEach((value: number, key: number): void => { next.set(key, value); });
    }
    found.forEach((round: number, seq: number): void => { next.set(seq, round); });
    this.goalTriggers = next;
  }

  private replayGoalLog(events: GoalTrackEvent[]): void {
    const state: GoalFoldState = new GoalFoldState();
    let found: Map<number, number> | undefined = undefined;
    for (const event of events) {
      const round: number = state.apply(event);
      if (round > 0) {
        if (found === undefined) { found = new Map<number, number>(); }
        found.set(event.seq, round);
      }
    }
    this.goalState = state;
    if (found !== undefined) { this.mergeGoalTriggers(found); }
  }

  private prependGoalEvents(newFirst: number, added: GoalTrackEvent[]): void {
    if (added.length === 0) {
      this.goalFirst = newFirst;
      if (newFirst === 0) { this.goalLog = undefined; }
      return;
    }
    const oldLog: GoalTrackEvent[] | undefined = this.goalLog;
    const combined: GoalTrackEvent[] = [];
    for (const event of added) { combined.push(event); }
    if (oldLog !== undefined) {
      for (const event of oldLog) { combined.push(event); }
    }
    this.goalFirst = newFirst;
    this.replayGoalLog(combined);
    // 已覆盖到序号 0 后不可能再有更早补页，无需保留重算日志。
    this.goalLog = newFirst === 0 ? undefined : combined;
  }

  private applyGoalTracked(event: Object, seq: number): void {
    const tracked: GoalTrackEvent | undefined = this.parseGoalTrackEvent(event, seq);
    if (tracked === undefined) {
      this.goalLast = seq;
      return;
    }
    if (this.goalState === undefined) { this.goalState = new GoalFoldState(); }
    if (this.goalFirst > 0) {
      if (this.goalLog === undefined) { this.goalLog = []; }
      this.goalLog.push(tracked);
    }
    const round: number = this.goalState.apply(tracked);
    if (round > 0) { this.addGoalTrigger(seq, round); }
    this.goalLast = seq;
  }

  private appendGoalRecord(record: Object): void {
    const event: Object | undefined = getRecord(record, 'event');
    const seq: number = getNumber(event, 'seq') ?? -1;
    if (event === undefined || !Number.isSafeInteger(seq) || seq < 0) { return; }
    if (seq <= this.goalLast) { return; }
    if (this.goalLast < 0 || seq !== this.goalLast + 1) { this.startGoalSegment(seq); }
    this.applyGoalTracked(event, seq);
  }

  private collectGoalPrefix(records: Object[], upperExclusive: number): GoalPrefix | undefined {
    let result: GoalPrefix | undefined = undefined;
    let lastSeen: number = -1;
    for (const record of records) {
      const event: Object | undefined = getRecord(record, 'event');
      const seq: number = getNumber(event, 'seq') ?? -1;
      if (event === undefined || !Number.isSafeInteger(seq) || seq < 0) { continue; }
      if (seq >= upperExclusive || seq <= lastSeen) { continue; }
      if (lastSeen >= 0 && seq !== lastSeen + 1) { result = undefined; }
      if (result === undefined) {
        result = new GoalPrefix();
        result.first = seq;
      }
      const tracked: GoalTrackEvent | undefined = this.parseGoalTrackEvent(event, seq);
      if (tracked !== undefined) { result.events.push(tracked); }
      lastSeen = seq;
    }
    if (result === undefined || lastSeen !== upperExclusive - 1) { return undefined; }
    return result;
  }

  private ingestGoalHistory(records: Object[]): void {
    let first: number = -1;
    let last: number = -1;
    for (const record of records) {
      const event: Object | undefined = getRecord(record, 'event');
      const seq: number = getNumber(event, 'seq') ?? -1;
      if (event === undefined || !Number.isSafeInteger(seq) || seq < 0) { continue; }
      if (first < 0) { first = seq; }
      last = seq;
    }
    if (first < 0) { return; }
    if (this.goalLast < 0) {
      this.startGoalSegment(first);
      for (const record of records) { this.appendGoalRecord(record); }
      return;
    }
    if (last < this.goalFirst) {
      if (last !== this.goalFirst - 1) { return; }
      const prefix: GoalPrefix | undefined = this.collectGoalPrefix(records, this.goalFirst);
      if (prefix !== undefined) { this.prependGoalEvents(prefix.first, prefix.events); }
      return;
    }
    if (first > this.goalLast) {
      if (first !== this.goalLast + 1) { this.startGoalSegment(first); }
      for (const record of records) { this.appendGoalRecord(record); }
      return;
    }
    if (first < this.goalFirst) {
      const prefix: GoalPrefix | undefined = this.collectGoalPrefix(records, this.goalFirst);
      if (prefix !== undefined) { this.prependGoalEvents(prefix.first, prefix.events); }
    }
    if (last > this.goalLast) {
      for (const record of records) { this.appendGoalRecord(record); }
    }
  }

  private ingestGoalLive(event: Object): void {
    const seq: number = getNumber(event, 'seq') ?? -1;
    if (!Number.isSafeInteger(seq) || seq < 0) { return; }
    if (this.goalLast < 0) {
      this.startGoalSegment(seq);
      this.applyGoalTracked(event, seq);
      return;
    }
    if (seq === this.goalLast + 1) {
      this.applyGoalTracked(event, seq);
      return;
    }
    if (seq <= this.goalLast && seq >= this.goalFirst) { return; }
    if (seq === this.goalFirst - 1) {
      const tracked: GoalTrackEvent | undefined = this.parseGoalTrackEvent(event, seq);
      const added: GoalTrackEvent[] = [];
      if (tracked !== undefined) { added.push(tracked); }
      this.prependGoalEvents(seq, added);
      return;
    }
    if (seq > this.goalLast + 1) {
      this.startGoalSegment(seq);
      this.applyGoalTracked(event, seq);
    }
  }

  /** 任务列表不含 toolCall，使用同一会话真实注册事件核对，不能仅凭终端输出中的编号。 */
  private registeredJobs?: Map<string, string>;

  private noteJob(event: Object): void {
    const type = getString(event, 'type');
    if (type !== 'job/registered' && type !== 'job/settled') { return; }
    const data = getRecord(event, 'data');
    const tool = getRecord(data, 'toolCall');
    const call = getString(tool, 'callId');
    const id = getString(data, 'jobId');
    const kind = getString(data, 'kind');
    const owner = getString(data, 'owner');
    const label = getString(data, 'label');
    const start = getNumber(data, 'startedAt');
    if (!call || call.length > 256 || call !== getString(tool, 'rootCallId') ||
      !id || id.length > 96 || !owner || owner.length > 256 || !label || label.length > 32768 ||
      (kind !== 'bash' && kind !== 'pwsh') || start === undefined || !Number.isSafeInteger(start) || start < 0) { return; }
    if (!this.registeredJobs) { this.registeredJobs = new Map<string, string>(); }
    const previous = this.registeredJobs.get(id);
    if (previous === undefined && this.registeredJobs.size >= 512) { return; }
    const identity = JSON.stringify([owner, kind, call, label, start]);
    this.registeredJobs.set(id, previous !== undefined && previous !== identity ? '' : identity);
  }

  matchesJobCall(row: SessionJob, call: string): boolean {
    return this.registeredJobs?.get(row.id) === JSON.stringify([row.owner, row.kind, call, row.label, row.startedAt]);
  }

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
    this.ingestGoalHistory(records);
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
      this.noteJob(event);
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
    this.ingestGoalLive(value);
    this.acceptRetryEvent(value);
    this.acceptTodoEvent(value);
    this.noteInherited(value);
    this.noteJob(value);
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
  contextUsed: number = -1;
  contextCapacity: number = 0;
  contextSystem: number = -1;
  contextTools: number = -1;
  contextMessages: number = -1;
  agentPreset: string = '';
  teamBoard: TeamBoard | undefined = undefined;
  actionCards: Map<string, SessionActionCard> = new Map<string, SessionActionCard>();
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
  goalBlockedCode: string = '';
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
    const blocked = getRecord(goal, 'blockedReason');
    this.goalBlockedCode = phase === 'blocked' ? (getString(blocked, 'code') ?? '').trim() : '';
    this.goalBlockedReason = phase === 'blocked' ? getString(blocked, 'message') ?? '' : '';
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
    let rejected: boolean = false;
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
    } else if (key === CONTEXT_PRESSURE && Number.isSafeInteger(seq)) {
      const projected = getField(value, 'projectedTokens');
      this.contextUsed = contextCount(value, projected === undefined || projected === null ? 'pressureTokens' : 'projectedTokens');
      this.contextCapacity = Math.max(0, contextCount(value, 'contextWindow'));
    } else if (key === CONTEXT_BREAKDOWN && Number.isSafeInteger(seq)) {
      this.contextSystem = contextCount(value, 'systemTokens');
      this.contextTools = contextCount(value, 'toolsTokens');
      this.contextMessages = contextCount(value, 'messageTokens');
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
    } else if (key === AGENT_TEAM_PROJECTION) {
      const board: TeamBoard | undefined = parseTeamBoard(value);
      if (board === undefined) { return false; }
      this.teamBoard = board;
    } else if (key === ACTION_CARDS_PROJECTION) {
      const cards: Map<string, SessionActionCard> | undefined = parseActionCards(value);
      if (cards === undefined) {
        // 解析失败立即失效旧卡片，并推进版本门禁，避免旧快照或旧组件继续操作。
        this.actionCards = new Map<string, SessionActionCard>();
        rejected = true;
      } else {
        this.actionCards = cards;
      }
    } else {
      return false;
    }
    this.revisions.set(key, seq);
    return !rejected;
  }

  snapshot(block: Object | undefined): void {
    const values = getRecord(block, 'values');
    if (values === undefined) { return; }
    const seq = getNumber(block, 'asOfSeq') ?? 0;
    for (const key of [PROJECTION_SESSION_STATS, PROJECTION_TOKEN_USAGE, PROJECTION_AGENT_PRESET, PROJECTION_INBOX,
      PROJECTION_GOAL, PROJECTION_PLAN, PROJECTION_TODOS, PROJECTION_MODEL_SELECTION, PROJECTION_CONVERSATION_CONTINUATION,
      PROJECTION_USER_QUESTIONS, AGENT_TEAM_PROJECTION, ACTION_CARDS_PROJECTION, CONTEXT_PRESSURE, CONTEXT_BREAKDOWN]) {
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
