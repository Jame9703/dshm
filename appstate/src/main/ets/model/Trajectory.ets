/**
 * 轨迹（会话内容）视图模型。
 *
 * 这些类型是**呈现层契约**：UI 只认识它们，不认识协议原始对象。
 * 因此「桩数据」与「真实事件投影」可以互换而不改动任何组件（见 StubFeed）。
 *
 * 与 D3 §3.2 / §3.3 的界面规格一一对应。
 */

import { getArray, getBoolean, getField, getNumber, getRecord, getString, isRecord, parseJson } from 'connection';
import type { ToolDiff } from './ToolDiff';
import type { WorkflowInfo } from './Workflow';
import { mergeWorkflowInfo } from './Workflow';
import { mergeQuestionReply } from './QuestionReply';
import type { AnsweredQuestion } from './QuestionReply';
import type { TurnTodo } from './SessionActivity';

/** 角色 */
export enum Speaker {
  USER = 'user',
  ASSISTANT = 'assistant',
  SYSTEM = 'system'
}

/** 工具调用状态（D3 §3.3 的徽标） */
export enum ToolState {
  PENDING = 'pending',
  RUNNING = 'running',
  SUCCESS = 'success',
  FAILED = 'failed',
  REJECTED = 'rejected'
}

/** 轨迹条目类型 */
export enum TrajectoryKind {
  MESSAGE = 'message',
  REASONING = 'reasoning',
  TOOL = 'tool',
  SUBAGENT = 'subagent',
  DELIVERABLE = 'deliverable',
  GOAL = 'goal',
  JOB = 'job',
  ERROR = 'error',
  COMPACTION = 'compaction',
  WORKFLOW = 'workflow'
}

/** .52 上下文压缩事务呈现信息；摘要正文不进入轨迹，仅保存可定位元数据。 */
export interface CompactionInfo {
  id: string;
  /** running / complete / failed / interrupted；成功只以 replacement compact-checkpoint 为准。 */
  status: string;
  manual: boolean;
  /** 被压缩条目数；未知为 -1。 */
  itemCount: number;
  /** 被压缩 token 数；未知为 -1。 */
  tokenCount: number;
  /** 对应 compaction/summary 的事件 seq；无摘要为 -1。 */
  summarySeq: number;
}

/** .52 RecallBody 单个引用会话的完整性与保留统计；仅经过严格校验的引用才会携带。 */
export interface SessionRecallStat {
  label: string;
  retained: number;
  omitted: number;
  truncated: boolean;
}

/** 用户消息里的只读附件摘要。禁止携带回执、存储标识、路径及原始数据。 */
export interface MessageAttachment {
  kind: string;
  name: string;
  /** 未知大小为 -1，零字节文件为 0。 */
  bytes: number;
  mediaType: string;
  /** 已校验的图片摘要。轨迹可读原图，队列只允许按当前条目读取缩略图。 */
  previewable?: boolean;
  /** 仅 previewable 图片提供：已校验 width / height，供缩略图按比例显示。 */
  imageAspect?: number;
}

/** .52 `deliverables/presented` 的单个交付文件（保序、按路径去重）。 */
export interface PresentedDocument {
  path: string;
  description: string;
}

/** write/edit 成功回执中经校验的结构化改动元数据；仅来自真实 tool/result，不访问磁盘。 */
export interface RecordedToolChange {
  seq: number;
  turn: number;
  callId: string;
  operation: string;
  path: string;
  diffs: ToolDiff[];
  createdText?: string;
}

/** Provider-reported retry metadata. The opaque chain id is only used for grouping. */
interface ModelRetry {
  chain: string;
  turn: number;
  step: number;
  seq: number;
  attempt: number;
  maximum: number;
  delay: number;
  cause: string;
  started: boolean;
}

/** 轨迹条目基类（用一个接口承载所有可选字段，避免 ArkTS 联合类型在 UI 中难用） */
export interface TrajectoryItem {
  /** 原始会话事件序号。工具结果沿用其调用在时间线中的位置。 */
  wireSeq?: number;
  modelRetry?: ModelRetry;
  /** Host turn for positioning durable reply artifacts, independent of tool change receipts. */
  artifactTurn?: number;
  id: string;
  /** 仅来自实际追加的助手消息，不能使用轨迹行的 ev- 序号提交反馈。 */
  feedbackMessageId?: string;
  /** 只从已标明来源的委派帧生成，普通用户输入不参与推断。 */
  relayKind?: string;
  relaySender?: string;
  relayReason?: string;
  kind: TrajectoryKind;
  /** 稳定排序键（毫秒时间戳） */
  at: number;
  /** 正文（Markdown；仅 MESSAGE / REASONING / ERROR 使用） */
  body: string;
  /** 仅含附件的用户消息为 ''；未拆分附件的旧消息仍用 body。 */
  userText?: string;
  userAttachments?: MessageAttachment[];
  /** 仅 Host 注入的 session-reference 事件携带的标签；注入正文、id 与附件均不投影。 */
  sessionRecallLabels?: string[];
  /** 仅 source.references 全部通过严格校验时携带的引用统计；缺失畸形不显示。 */
  sessionRecallStats?: SessionRecallStat[];
  /** 仅 source.kind=user 的原始人类输入为 true；供仅紧邻前一条附加引用标签。 */
  humanPrompt?: boolean;
  /** 原生普通提示词的请求标识，仅用于按请求关联随后的助手终稿。 */
  promptRequestId?: string;
  /** 宿主生成的运行环境、技能目录或时间上下文；只依据结构化来源判定。 */
  hostContext?: boolean;
  /** Explicit user abort in a durable turn/end event, never inferred from visible text. */
  stoppedByUser?: boolean;
  /** The provider ended this turn at its output token limit, without a transport error. */
  outputLimited?: boolean;
  /** User slash command and its durable receipt. Never treated as assistant text or a user turn. */
  commandName?: string;
  goalInput?: string;
  goalOperation?: string;
  goalProgress?: string;
  goalReason?: string;
  commandState?: string;
  commandResult?: string;
  /** Sanitized terminal failure category, no provider payload. */
  turnFailure?: string;
  /** 仅正规 assistant/message 中通过严格校验的 image 块，按出现顺序保留对象身份。 */
  assistantImages?: MessageAttachment[];
  /**
   * 思考内容（仅 MESSAGE；E107）。
   *
   * 【为什么单独一个字段】真实事件里的助手消息是**多块**的：
   *   `content: [{type:'reasoning', text:…}, {type:'text', text:…}]`
   * 早先的解析把所有块**拼成一段**塞进 `body`，于是界面上"思考"与"正文"糊在一个气泡里
   * （真机截图就是这样：先一段英文自述、再一句回答）。官方 web 把思考放进**折叠块**、
   * 正文单独成段——在这里把两者分开，视图层才能照做。
   */
  reasoning: string;
  /** 角色（仅 MESSAGE） */
  speaker: Speaker;
  /** 模型名（仅 ASSISTANT 消息显示为次要信息） */
  model: string;
  /** 耗时毫秒（0 = 不显示） */
  elapsedMs: number;
  /** 工具名（仅 TOOL） */
  toolName: string;
  /**
   * 工具调用 id（仅 TOOL；`tool/call` 与 `tool/result` 靠它配对）。
   *
   * 实测：`tool/result` 用 `message.source.callId` 指回调用，
   * 但**结果帧本身不携带工具名**——工具名只在 `tool/call` 上。
   * 因此两帧必须合成同一条目，否则工具卡会显示成「没有名字的结果」。
   */
  callId: string;
  /** 工具参数摘要（仅 TOOL，单行） */
  toolArgs: string;
  /** 仅保存工具回传且验证通过的改动片段。原始参数继续独立保留。 */
  toolDiffs?: ToolDiff[];
  toolDiffStatus?: string;
  /** 仅受控终端工具成功结果携带的终端链接；每条仅 sessionId 与 id，不进入任何文本。 */
  terminalLinks?: TerminalLink[];
  terminalSend?: TerminalSendReceipt;
  /** 成功工具结果中按 .52 ImageAttachmentRef 投影的图片摘要。 */
  toolImages?: MessageAttachment[];
  /** .52 submittedPlan 投影的计划标题（顶级 Markdown 标题）。 */
  submittedPlanTitle?: string;
  /** .52 submittedPlan 投影的完整计划 Markdown。 */
  submittedPlanMarkdown?: string;
  /** .52 已结算问答回执（普通提问/PTC/迟到回复；无回执时保留通用工具卡）。 */
  questionReply?: AnsweredQuestion[];
  /** .52 手动/自动上下文压缩事务元数据；COMPACTION 条目使用，正文恒为空。 */
  compaction?: CompactionInfo;
  /** .52 tool-workflow 运行记录；WORKFLOW 条目使用，缺 run-start 时不产生条目。 */
  workflow?: WorkflowInfo;
  /** 仅已持久化的 todo/write 事件经严格白名单校验后赋值；其余条目绝不携带。 */
  todoSnapshot?: TurnTodo[];
  /** 工具状态（仅 TOOL） */
  toolState: ToolState;
  /** 工具输出（仅 TOOL；大输出由 UI 截断，D3 §3.3） */
  toolOutput: string;
  /** 仅保留失败结果中的结构化 TerminalError 码，禁止根据输出文本推断。 */
  terminalErrorCode?: string;
  /** 子代理名称（仅 SUBAGENT） */
  subagentName: string;
  /** .52 `subagent/catalog` 严格校验后的子代理会话 ID；仅 catalog 赋值，descriptor 不设置。 */
  subagentChildId?: string;
  /** 交付物文件名（仅 DELIVERABLE；兼容旧界面，始终为首项路径） */
  fileName: string;
  /** `.52 deliverables/presented` 的全部交付文件（保序、按路径去重） */
  presentedDocuments?: PresentedDocument[];
  /** `.52 deliverables/presented` 所属轮次 */
  presentedTurn?: number;
  /** `.52 workspace/changes` 宣告事件的 seq；仅独立只读改动记录携带，不混入普通交付物或工具。 */
  changeSeq?: number;
  /** `.52 workspace/changes` 宣告的轮次。 */
  changeTurn?: number;
  /** 成功匹配的 write/edit tool/result 事件 seq；仅在真实回执通过校验并配对调用后出现。 */
  toolChangeSeq?: number;
  /** 成功匹配的 write/edit tool/result 的 data.turn。 */
  toolChangeTurn?: number;
  /** 成功回执的受限改动元数据，供无权威摘要时按轮聚合；不直接作为 git 净差异。 */
  toolChange?: RecordedToolChange;
  /** 结果帧暂存的候选回执，仅在与匹配调用帧合并校验通过后才转入 toolChange。 */
  toolChangeCandidate?: RecordedToolChange;
  /** 仅 tool/call 帧暂存的轮次，用于与结果帧做跨轮配对校验。 */
  toolCallTurn?: number;
  /** Verified tool/result boundary for on-demand reads of program subcalls. */
  toolResultSeq?: number;
  /** Only a validated top-level tool/result with an explicit success flag. */
  toolSuccessTurn?: number;
  /** .52 只有 tool/call 带工具名。结果先到时暂存已校验字段，配对前不向卡片公开。 */
  cardCall?: boolean;
  cardCandidate?: ToolCardCandidate;
  fileResultMeta?: Object;
  webResultMeta?: Object;
  terminalCwd?: string;
  toolSingleText?: boolean;
  /** Host cancelled a question before an answer; never inferred from a tool's text. */
  questionAborted?: boolean;
  /** 交付物大小（字节；0 = 未知） */
  fileSize: number;
  /** 目标/任务标题（仅 GOAL / JOB） */
  title: string;
  /** 目标/任务进度描述（仅 GOAL / JOB） */
  progress: string;
  /** 进度百分比（0–100；负数 = 不确定） */
  percent: number;
  /** 是否正在流式输出（UI 显示尾部光标） */
  streaming: boolean;
  /**
   * **内部事件**：只属于轨迹详情，不属于对话（P0-1）。
   *
   * 【为什么要有这个结构字段】对话视图此前靠"正文文本 + speaker"判断该显示什么，
   * 而"这个事件是不是用户可见的会话内容"是**来源事实**，不是内容特征：
   *   · `system/message`（系统提示词）、`command/run`（斜杠命令）、
   *     `compaction/summary`（上下文压缩摘要）都是 MESSAGE 族，会被当成"助手的回答"；
   *   · **未识别事件**更糟：投影会把原始载荷 JSON 当正文，对话里就出现一条"助手说：{…}"。
   * 判定由 `dshcompat.isConversationVisibleEvent()` 在**投影时**（拿到事件类型名那一刻）做出，
   * 这里只存结论——视图与分组模型都不再猜。
   *
   * 轨迹视图**保留**它们（排查需要），但必须与普通回答视觉隔离。
   */
  internal: boolean;
  /** 是否默认展开（如失败的工具、错误） */
  expanded: boolean;
}

/** 受控终端投影条目：仅允许 pty-正整数 会话标识与小写 v4 UUID。 */
export interface TerminalLink {
  sessionId: string;
  id: string;
}

/** 严格校验 resultMeta.dshmTerminalLinks：最多 64 条，任一畸形、重复或歧义即整体拒绝。 */
export function projectTerminalLinks(meta: Object): TerminalLink[] | undefined {
  const field: Object | undefined = getField(meta, 'dshmTerminalLinks');
  if (field === undefined || !Array.isArray(field)) { return undefined; }
  const entries: Object[] = field;
  if (entries.length === 0 || entries.length > 64) { return undefined; }
  const out: TerminalLink[] = [];
  const seenSessions: string[] = [];
  const seenIds: string[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry: Object = entries[i];
    if (!isRecord(entry)) { return undefined; }
    const sessionId: string | undefined = getString(entry, 'sessionId');
    const id: string | undefined = getString(entry, 'id');
    if (sessionId === undefined || id === undefined) { return undefined; }
    if (!/^pty-[1-9][0-9]{0,15}$/.test(sessionId)) { return undefined; }
    if (!Number.isSafeInteger(Number(sessionId.substring(4)))) { return undefined; }
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)) { return undefined; }
    if (seenSessions.indexOf(sessionId) >= 0 || seenIds.indexOf(id) >= 0) { return undefined; }
    seenSessions.push(sessionId);
    seenIds.push(id);
    out.push({ sessionId: sessionId, id: id });
  }
  return out;
}

export interface TerminalSendReceipt {
  raw: string;
  outputLength: number;
  waitReason: string;
  exit: string;
  truncated: boolean;
}

/** Only a matching presentation record can distinguish the host trailer from literal terminal output. */
export function projectTerminalSend(meta: Object, raw: string): TerminalSendReceipt | undefined {
  if (!raw || raw.length > 262144) return undefined;
  const viewport = getString(meta, 'viewport');
  const wait = getString(meta, 'waitReason');
  const clipped = getBoolean(meta, 'truncated');
  const state = getRecord(meta, 'sessionStatus');
  if (viewport === undefined || viewport.length > 262144 || clipped === undefined || !state ||
    (wait !== 'stdin_read' && wait !== 'inferred_idle' && wait !== 'timeout' && wait !== 'session_exit')) return undefined;
  const kind = getString(state, 'kind');
  let status = 'running';
  let exit = '';
  if (kind === 'exited') {
    const code = getField(state, 'exitCode');
    const signal = getField(state, 'signal');
    if (code !== null && code !== undefined && (typeof code !== 'number' || !Number.isSafeInteger(code))) return undefined;
    if (signal !== null && signal !== undefined &&
      (typeof signal !== 'string' || !/^SIG[A-Z0-9]{1,16}$/.test(signal))) return undefined;
    const codeText = typeof code === 'number' ? code.toString() : 'null';
    const signalText = typeof signal === 'string' ? signal : 'null';
    status = 'exited code=' + codeText + ' signal=' + signalText;
    exit = typeof signal === 'string' ? signal : codeText;
  } else if (kind !== 'running' || wait === 'session_exit') {
    return undefined;
  }
  const marker = '\n[output truncated]';
  const truncated = raw.endsWith(marker);
  if (clipped && !truncated) return undefined;
  const footer = '\n[wait: ' + wait + ']\n[session: ' + status + ']' + (truncated ? marker : '');
  if (!raw.endsWith(footer)) return undefined;
  const length = raw.length - footer.length;
  const visible = raw.slice(0, length);
  const expected = viewport || '(no new output)';
  // The byte limiter can retain just the tail. Never fill it from hidden metadata.
  if (visible !== expected && (!truncated || !expected.endsWith(visible))) return undefined;
  return { raw: raw, outputLength: viewport ? length : 0, waitReason: wait, exit: exit, truncated: truncated };
}

interface ToolCardCandidate {
  singleText: boolean;
  file?: Object;
  cwd?: string;
  web?: Object;
  webTool?: string;
  terminalLinks?: TerminalLink[];
  terminalSend?: TerminalSendReceipt;
}

/** 构造一个带默认值的条目（ArkTS 要求显式初始化所有字段） */
export function makeItem(id: string, kind: TrajectoryKind, at: number): TrajectoryItem {
  return {
    id: id,
    kind: kind,
    at: at,
    body: '',
    reasoning: '',
    speaker: Speaker.ASSISTANT,
    model: '',
    elapsedMs: 0,
    toolName: '',
    callId: '',
    toolArgs: '',
    toolState: ToolState.PENDING,
    toolOutput: '',
    subagentName: '',
    fileName: '',
    fileSize: 0,
    title: '',
    progress: '',
    percent: -1,
    streaming: false,
    expanded: false,
    internal: false
  };
}

/**
 * 合并两条**同一工具调用**的条目（`tool/call` 与 `tool/result`）。
 *
 * 【为什么必须合并，而不是各占一行】
 *   实测（D2 §8.7.7）：`tool/call` 携带 `name` + `arguments`，
 *   `tool/result` 只携带 `message.content` + `message.source.callId`——
 *   **结果帧里没有工具名**。若各占一行，用户会看到一张没有名字的工具卡，
 *   后面跟着一段不知从哪来的输出。两帧必须落在同一张卡上。
 *
 * 【保留策略】把 `next`（后到的那条）当作真相：
 *   - 工具名与参数**只在 call 上有**，所以从 `previous` 补；
 *   - 输出与状态**只在 result 上有**，所以以 `next` 为准；
 *   - `at` 取两者较晚者（排序键要跟着最新活动走）。
 *   这是纯函数，刻意与事件到达顺序解耦：无论 snapshot 里哪条先出现，
 *   合并结果都一样——顺序依赖正是这类缺陷最难查的形态。
 */
export function mergeTrajectoryItem(previous: TrajectoryItem, next: TrajectoryItem): TrajectoryItem {
  const merged: TrajectoryItem = makeItem(previous.id, next.kind, Math.max(previous.at, next.at));
  // 与正文采用同一来源，防止新正文复用旧附件，也不能把仅附件消息当空正文丢掉。
  const source: TrajectoryItem = next.body.length > 0 || next.userAttachments !== undefined ||
    next.assistantImages !== undefined ? next : previous;
  merged.body = source.body;
  merged.wireSeq = previous.wireSeq ?? next.wireSeq;
  merged.artifactTurn = previous.artifactTurn ?? next.artifactTurn;
  if (previous.commandName || next.commandName || previous.commandState || next.commandState) {
    merged.commandName = previous.commandName ?? next.commandName;
    merged.goalInput = previous.goalInput ?? next.goalInput;
    merged.commandState = next.commandState ?? previous.commandState;
    merged.commandResult = next.commandResult ?? previous.commandResult;
    merged.at = previous.commandName ? previous.at : next.at;
  }
  merged.modelRetry = next.modelRetry ?? previous.modelRetry;
  merged.turnFailure = next.turnFailure ?? previous.turnFailure;
  if (previous.outputLimited || next.outputLimited) { merged.outputLimited = true; }
  if (previous.stoppedByUser || next.stoppedByUser) { merged.stoppedByUser = true; }
  merged.feedbackMessageId = source.feedbackMessageId;
  merged.relayKind = source.relayKind;
  merged.relaySender = source.relaySender;
  merged.relayReason = source.relayReason;
  if (previous.humanPrompt === true || next.humanPrompt === true) {
    merged.humanPrompt = true;
    merged.promptRequestId = next.promptRequestId ?? previous.promptRequestId;
  } else if (source.hostContext) {
    merged.hostContext = true;
  }
  const recallLabels: string[] | undefined = next.sessionRecallLabels !== undefined
    ? next.sessionRecallLabels : previous.sessionRecallLabels;
  if (recallLabels !== undefined) {
    const copiedLabels: string[] = [];
    for (let i = 0; i < recallLabels.length; i++) {
      if (typeof recallLabels[i] === 'string') {
        copiedLabels.push(recallLabels[i]);
      }
    }
    merged.sessionRecallLabels = copiedLabels;
  }
  const recallStats: SessionRecallStat[] | undefined = next.sessionRecallStats !== undefined
    ? next.sessionRecallStats : previous.sessionRecallStats;
  if (recallStats !== undefined) {
    const copiedStats: SessionRecallStat[] = [];
    for (let i = 0; i < recallStats.length; i++) {
      const stat: SessionRecallStat = recallStats[i];
      if (stat !== undefined && typeof stat.label === 'string' && typeof stat.retained === 'number' &&
        typeof stat.omitted === 'number' && typeof stat.truncated === 'boolean') {
        copiedStats.push({
          label: stat.label,
          retained: stat.retained,
          omitted: stat.omitted,
          truncated: stat.truncated
        });
      }
    }
    merged.sessionRecallStats = copiedStats;
  }
  if (source.userAttachments !== undefined) {
    merged.userAttachments = source.userAttachments;
    merged.userText = source.userText;
  }
  // 纯图助手消息正文为空，仍须按原对象身份保留已投影图片。
  merged.assistantImages = next.assistantImages !== undefined ? next.assistantImages : previous.assistantImages;
  // 思考内容与内部标记同样需要保留：合并重复事件时不能把 reasoning 丢掉
  merged.reasoning = next.reasoning.length > 0 ? next.reasoning : previous.reasoning;
  merged.speaker = next.speaker;
  merged.model = next.model.length > 0 ? next.model : previous.model;
  merged.elapsedMs = next.elapsedMs > 0 ? next.elapsedMs : previous.elapsedMs;
  merged.toolSuccessTurn = next.toolSuccessTurn ?? previous.toolSuccessTurn;
  merged.toolName = next.toolName.length > 0 ? next.toolName : previous.toolName;
  merged.callId = next.callId.length > 0 ? next.callId : previous.callId;
  merged.toolArgs = next.toolArgs.length > 0 ? next.toolArgs : previous.toolArgs;
  merged.toolOutput = next.toolOutput.length > 0 ? next.toolOutput : previous.toolOutput;
  merged.toolImages = next.toolImages !== undefined ? next.toolImages : previous.toolImages;
  // PTC start 优先于 settle；与结果合并时结果帧不带计划，保留调用帧已有的计划。
  const planTitle: string | undefined = previous.submittedPlanTitle !== undefined
    ? previous.submittedPlanTitle : next.submittedPlanTitle;
  if (planTitle !== undefined) {
    merged.submittedPlanTitle = planTitle;
  }
  const planMarkdown: string | undefined = previous.submittedPlanMarkdown !== undefined
    ? previous.submittedPlanMarkdown : next.submittedPlanMarkdown;
  if (planMarkdown !== undefined) {
    merged.submittedPlanMarkdown = planMarkdown;
  }
  // 同一个 callId 的调用帧可能在结果帧后补齐，不能把已有的终态回退成运行中。
  const lateCall: boolean = next.toolState === ToolState.RUNNING &&
    (previous.toolState === ToolState.SUCCESS || previous.toolState === ToolState.FAILED ||
      previous.toolState === ToolState.REJECTED);
  merged.toolState = next.toolState === ToolState.PENDING || lateCall ? previous.toolState : next.toolState;
  const result = next.toolState === ToolState.PENDING || lateCall ? previous : next;
  if (result.toolResultSeq !== undefined && result.callId === merged.callId) {
    merged.toolResultSeq = result.toolResultSeq;
  }
  if (result.terminalErrorCode && result.toolState === ToolState.FAILED) {
    merged.terminalErrorCode = result.terminalErrorCode;
  }
  if (result.questionAborted === true) { merged.questionAborted = true; }
  if (previous.toolDiffStatus === 'nested' || next.toolDiffStatus === 'nested') {
    merged.toolDiffStatus = 'nested';
  } else {
    merged.toolDiffStatus = result.toolDiffStatus;
    merged.toolDiffs = result.toolDiffs;
  }
  merged.subagentName = next.subagentName.length > 0 ? next.subagentName : previous.subagentName;
  if (next.subagentChildId !== undefined) {
    merged.subagentChildId = next.subagentChildId;
  } else if (previous.subagentChildId !== undefined) {
    merged.subagentChildId = previous.subagentChildId;
  }
  merged.fileName = next.fileName.length > 0 ? next.fileName : previous.fileName;
  const previousDocs: PresentedDocument[] | undefined = previous.presentedDocuments;
  const nextDocs: PresentedDocument[] | undefined = next.presentedDocuments;
  if (previousDocs !== undefined || nextDocs !== undefined) {
    const mergedDocs: PresentedDocument[] = [];
    if (previousDocs !== undefined) {
      for (let i = 0; i < previousDocs.length; i++) {
        const doc: PresentedDocument = previousDocs[i];
        let exists: boolean = false;
        for (let j = 0; j < mergedDocs.length; j++) {
          if (mergedDocs[j].path === doc.path) {
            exists = true;
            break;
          }
        }
        if (!exists && doc.path.length > 0) {
          mergedDocs.push({ path: doc.path, description: doc.description });
        }
      }
    }
    if (nextDocs !== undefined) {
      for (let i = 0; i < nextDocs.length; i++) {
        const doc: PresentedDocument = nextDocs[i];
        let at: number = -1;
        for (let j = 0; j < mergedDocs.length; j++) {
          if (mergedDocs[j].path === doc.path) {
            at = j;
            break;
          }
        }
        if (at < 0) {
          if (doc.path.length > 0) {
            mergedDocs.push({ path: doc.path, description: doc.description });
          }
        } else if (mergedDocs[at].description.length === 0 && doc.description.length > 0) {
          mergedDocs[at] = { path: doc.path, description: doc.description };
        }
      }
    }
    if (mergedDocs.length > 0) {
      merged.presentedDocuments = mergedDocs;
      merged.fileName = mergedDocs[0].path;
    }
  }
  const presentedTurn: number | undefined = next.presentedTurn !== undefined
    ? next.presentedTurn : previous.presentedTurn;
  if (presentedTurn !== undefined) {
    merged.presentedTurn = presentedTurn;
  }
  // 改动记录坐标成对保留：合并/重放/分页拼接时不得丢失，也不与普通交付物互相覆盖。
  if (next.changeSeq !== undefined && next.changeTurn !== undefined) {
    merged.changeSeq = next.changeSeq;
    merged.changeTurn = next.changeTurn;
  } else if (previous.changeSeq !== undefined && previous.changeTurn !== undefined) {
    merged.changeSeq = previous.changeSeq;
    merged.changeTurn = previous.changeTurn;
  }
  // 工具改动回执：仅在调用帧与真实成功结果帧按 callId、turn、工具名全部匹配后才公开坐标。
  if (next.toolCallTurn !== undefined) {
    merged.toolCallTurn = next.toolCallTurn;
  } else if (previous.toolCallTurn !== undefined) {
    merged.toolCallTurn = previous.toolCallTurn;
  }
  // 迟到的首次调用可补齐结果；已有调用后再次进入运行态则是新尝试，不沿用旧卡片。
  if (merged.kind === TrajectoryKind.TOOL && previous.kind === TrajectoryKind.TOOL &&
    previous.id === next.id && previous.callId === next.callId && merged.toolDiffStatus !== 'nested') {
    const call = next.toolName || next.toolState === ToolState.RUNNING ? next : previous;
    if (call.cardCall) { merged.cardCall = true; }
    const receipt = lateCall && !previous.toolName ? previous : next;
    if (!merged.toolName && receipt.cardCandidate) {
      merged.cardCandidate = receipt.cardCandidate;
    } else if (merged.cardCall && receipt.toolState === ToolState.SUCCESS && receipt.toolSuccessTurn !== undefined &&
      receipt.toolSuccessTurn === call.toolCallTurn && merged.id === 'ev-call-' + merged.callId) {
      const candidate = receipt.cardCandidate;
      const single = candidate?.singleText ?? receipt.toolSingleText;
      if (single) {
        merged.toolSingleText = true;
        // 空文本也是本次命令的原始输出，不能回落到上次的退出码。
        merged.toolOutput = receipt.toolOutput;
      }
      const name = call.toolName;
      const meta = candidate?.file ?? receipt.fileResultMeta;
      if (meta !== undefined) {
        const shape = getString(meta, 'shape');
        if ((name === 'read' && single && shape === undefined) || (name === 'grep' && shape === 'matches') ||
          (name === 'glob' && shape === 'paths')) {
          merged.fileResultMeta = meta;
        }
      }
      const webMeta: Object | undefined = candidate?.web ?? receipt.webResultMeta;
      const webTool: string | undefined = candidate?.webTool;
      if (single && webMeta !== undefined) {
        const searchSources: Object[] | undefined = getArray(webMeta, 'sources');
        const fetchUrl: string | undefined = getString(webMeta, 'url');
        const fetchCode: number | undefined = getNumber(webMeta, 'statusCode');
        const webTruncated: boolean | undefined = getBoolean(webMeta, 'truncated');
        const searchOk: boolean = webTruncated !== undefined && searchSources !== undefined &&
          getField(webMeta, 'url') === undefined && getField(webMeta, 'statusCode') === undefined;
        const fetchOk: boolean = webTruncated !== undefined && fetchUrl !== undefined &&
          fetchCode !== undefined && getField(webMeta, 'sources') === undefined;
        if ((name === 'web_search' && searchOk && (webTool === undefined || webTool === 'web_search')) ||
          (name === 'web_fetch' && fetchOk && (webTool === undefined || webTool === 'web_fetch'))) {
          merged.webResultMeta = webMeta;
        }
      }
      if (single && (name === 'bash' || name === 'pwsh' || name === 'terminal_send' || name === 'terminal_read')) {
        merged.terminalCwd = candidate?.cwd ?? receipt.terminalCwd;
      }
      if (single && name === 'terminal_send') {
        const send = candidate?.terminalSend ?? receipt.terminalSend;
        if (send && send.raw === merged.toolOutput) merged.terminalSend = send;
      }
      if (single && (name === 'terminal_open' || name === 'terminal_send' || name === 'terminal_read' ||
        name === 'terminal_list')) {
        const links: TerminalLink[] | undefined = candidate?.terminalLinks ?? receipt.terminalLinks;
        if (links) merged.terminalLinks = links;
      }
    }
  }
  const changeReceipt: RecordedToolChange | undefined =
    next.toolChangeCandidate !== undefined ? next.toolChangeCandidate
      : (previous.toolChangeCandidate !== undefined ? previous.toolChangeCandidate
        : (next.toolChange !== undefined ? next.toolChange : previous.toolChange));
  if (changeReceipt !== undefined && merged.toolState === ToolState.SUCCESS &&
    previous.callId.length > 0 && next.callId.length > 0 &&
    previous.callId === changeReceipt.callId && next.callId === changeReceipt.callId &&
    changeReceipt.callId.length <= 256 && merged.toolCallTurn !== undefined &&
    merged.toolCallTurn === changeReceipt.turn && Number.isSafeInteger(changeReceipt.turn) &&
    changeReceipt.turn >= 1 && Number.isSafeInteger(changeReceipt.seq) && changeReceipt.seq >= 1) {
    if (merged.toolName === 'write' && changeReceipt.operation === 'create') {
      if (merged.toolDiffStatus === 'empty' && changeReceipt.diffs.length === 0 &&
        changeReceipt.path.length > 0 && changeReceipt.path.length <= 1024) {
        const args: Object | undefined = parseJson(merged.toolArgs);
        const filePath: string | undefined = getString(args, 'file_path');
        const content: string | undefined = getString(args, 'content');
        let fileOk: boolean = args !== undefined && filePath !== undefined && content !== undefined &&
          filePath.length > 0 && filePath.length <= 1024 && filePath.trim().length > 0 &&
          !/[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/.test(filePath) &&
          content.length <= 65536 && content.indexOf('\u0000') < 0;
        if (fileOk && filePath !== undefined && content !== undefined) {
          const absNorm: string = changeReceipt.path.replace(/\\/g, '/');
          let argNorm: string = filePath.replace(/\\/g, '/');
          const drive: boolean = /^[A-Za-z]:\//.test(absNorm);
          if (argNorm.startsWith('/') || /^[A-Za-z]:\//.test(argNorm)) {
            fileOk = argNorm === absNorm || (drive && argNorm.toLowerCase() === absNorm.toLowerCase());
          } else {
            while (argNorm.startsWith('./')) {
              argNorm = argNorm.substring(2);
            }
            fileOk = argNorm.length > 0 && !argNorm.startsWith('/') && !argNorm.includes('..') &&
              (absNorm.endsWith('/' + argNorm) ||
                (drive && absNorm.toLowerCase().endsWith('/' + argNorm.toLowerCase())));
          }
          if (fileOk) {
            merged.toolChange = {
              seq: changeReceipt.seq,
              turn: changeReceipt.turn,
              callId: changeReceipt.callId,
              operation: 'create',
              path: changeReceipt.path,
              diffs: [],
              createdText: content
            };
            merged.toolChangeSeq = changeReceipt.seq;
            merged.toolChangeTurn = changeReceipt.turn;
          }
        }
      }
    } else if ((merged.toolName === 'write' && changeReceipt.operation === 'update') ||
      (merged.toolName === 'edit' && changeReceipt.operation === 'edit')) {
      let diffsOk: boolean = merged.toolDiffStatus === 'applied' && changeReceipt.diffs.length > 0 &&
        changeReceipt.path.length > 0 && changeReceipt.path.length <= 1024;
      if (diffsOk) {
        const parts: ToolDiff[] | undefined = merged.toolDiffs;
        if (parts === undefined || parts.length !== changeReceipt.diffs.length) {
          diffsOk = false;
        } else {
          for (let i = 0; i < changeReceipt.diffs.length; i++) {
            if (changeReceipt.diffs[i].path !== changeReceipt.path || parts[i].path !== changeReceipt.path ||
              parts[i].oldText !== changeReceipt.diffs[i].oldText ||
              parts[i].newText !== changeReceipt.diffs[i].newText) {
              diffsOk = false;
              break;
            }
          }
        }
      }
      if (diffsOk) {
        merged.toolChange = {
          seq: changeReceipt.seq,
          turn: changeReceipt.turn,
          callId: changeReceipt.callId,
          operation: changeReceipt.operation,
          path: changeReceipt.path,
          diffs: changeReceipt.diffs
        };
        merged.toolChangeSeq = changeReceipt.seq;
        merged.toolChangeTurn = changeReceipt.turn;
      }
    }
  }
  // 持久 todo/write 快照：合并与分页拼接时保留，后到的合法快照优先，复制为独立数组防共享变更。
  const todoSnapshot: TurnTodo[] | undefined = next.todoSnapshot !== undefined
    ? next.todoSnapshot : previous.todoSnapshot;
  if (todoSnapshot !== undefined) {
    const copiedTodos: TurnTodo[] = [];
    for (let i = 0; i < todoSnapshot.length; i++) {
      copiedTodos.push({ content: todoSnapshot[i].content, status: todoSnapshot[i].status });
    }
    merged.todoSnapshot = copiedTodos;
  }
  merged.fileSize = next.fileSize > 0 ? next.fileSize : previous.fileSize;
  if (next.kind === TrajectoryKind.GOAL) {
    merged.goalOperation = next.goalOperation ?? previous.goalOperation;
    merged.goalProgress = next.goalProgress ?? previous.goalProgress;
    merged.goalReason = next.goalReason ?? previous.goalReason;
  }
  merged.title = next.title.length > 0 ? next.title : previous.title;
  merged.progress = next.progress.length > 0 ? next.progress : previous.progress;
  merged.percent = next.percent >= 0 ? next.percent : previous.percent;
  merged.streaming = next.streaming;
  merged.expanded = next.expanded || previous.expanded;
  merged.internal = next.internal || previous.internal;
  const questionReply: AnsweredQuestion[] | undefined = mergeQuestionReply(previous, next, merged);
  if (questionReply !== undefined) {
    merged.questionReply = questionReply;
  }
  // 压缩事务按 id 与来源关联；成功只认 checkpoint，终态不回退到 running，已知计数不被未知覆盖。
  const previousCompaction: CompactionInfo | undefined = previous.compaction;
  const nextCompaction: CompactionInfo | undefined = next.compaction;
  if (previousCompaction !== undefined && nextCompaction === undefined) {
    merged.compaction = {
      id: previousCompaction.id,
      status: previousCompaction.status,
      manual: previousCompaction.manual,
      itemCount: previousCompaction.itemCount,
      tokenCount: previousCompaction.tokenCount,
      summarySeq: previousCompaction.summarySeq
    };
  } else if (previousCompaction === undefined && nextCompaction !== undefined) {
    merged.compaction = {
      id: nextCompaction.id,
      status: nextCompaction.status,
      manual: nextCompaction.manual,
      itemCount: nextCompaction.itemCount,
      tokenCount: nextCompaction.tokenCount,
      summarySeq: nextCompaction.summarySeq
    };
  } else if (previousCompaction !== undefined && nextCompaction !== undefined) {
    if (previousCompaction.id !== nextCompaction.id || previousCompaction.manual !== nextCompaction.manual) {
      merged.compaction = {
        id: nextCompaction.id,
        status: nextCompaction.status,
        manual: nextCompaction.manual,
        itemCount: nextCompaction.itemCount,
        tokenCount: nextCompaction.tokenCount,
        summarySeq: nextCompaction.summarySeq
      };
    } else {
      let status: string = 'running';
      if (previousCompaction.status === 'complete' || nextCompaction.status === 'complete') {
        status = 'complete';
      } else if (previousCompaction.status === 'failed' || nextCompaction.status === 'failed') {
        status = 'failed';
      } else if (previousCompaction.status === 'interrupted' || nextCompaction.status === 'interrupted') {
        status = 'interrupted';
      } else {
        status = nextCompaction.status;
      }
      merged.compaction = {
        id: nextCompaction.id,
        status: status,
        manual: nextCompaction.manual,
        itemCount: nextCompaction.itemCount >= 0 ? nextCompaction.itemCount : previousCompaction.itemCount,
        tokenCount: nextCompaction.tokenCount >= 0 ? nextCompaction.tokenCount : previousCompaction.tokenCount,
        summarySeq: nextCompaction.summarySeq >= 0 ? nextCompaction.summarySeq : previousCompaction.summarySeq
      };
    }
  }
  // 工作流运行记录：合并按成员 seq 去重，终态不回退；锚点保持在 start 位置。
  if (previous.workflow !== undefined || next.workflow !== undefined) {
    const mergedWorkflow: WorkflowInfo | undefined = mergeWorkflowInfo(previous.workflow, next.workflow);
    if (mergedWorkflow !== undefined) {
      merged.workflow = mergedWorkflow;
    }
    if (previous.workflow !== undefined) {
      merged.at = previous.at;
    }
  }
  return merged;
}

/** 在列表中按 id 定位条目；不存在返回 -1 */
export function indexOfItem(items: TrajectoryItem[], id: string): number {
  for (let i = 0; i < items.length; i++) {
    if (items[i].id === id) {
      return i;
    }
  }
  return -1;
}

/**
 * 按种类筛出条目（P3-4：右栏面板要的就是"本次会话的某一类条目"）。
 *
 * 【为什么放在模型里】右栏的「交付物」「工具」「子代理」三个面板做的都是同一件事：
 * **把过程流按种类筛一遍**。筛法（保序、按 id 去重、跳过程序性条目）是可以被断言的东西，
 * 而"视图里写一个 for 循环"既测不到、又会在三个面板里各写一遍（写三遍必然走样）。
 *
 * @param items 过程流（通常是当前会话的 `trajectoryItems`）
 * @param kind 想要的种类
 */
export function itemsOfKind(items: TrajectoryItem[], kind: TrajectoryKind): TrajectoryItem[] {
  const out: TrajectoryItem[] = [];
  const seen: string[] = [];
  for (let i = 0; i < items.length; i++) {
    const item: TrajectoryItem = items[i];
    if (item.kind !== kind) {
      continue;
    }
    // 同 id 只留最后一条：过程流里同一条会被反复 merge（流式更新），去重后才是"有几件事"
    const at: number = seen.indexOf(item.id);
    if (at >= 0) {
      out[at] = item;
      continue;
    }
    seen.push(item.id);
    out.push(item);
  }
  return out;
}

/** 本次会话的交付物（右栏「交付物」面板用；保序；排除独立改动只读记录） */
export function deliverablesOf(items: TrajectoryItem[]): TrajectoryItem[] {
  const out: TrajectoryItem[] = [];
  const seen: string[] = [];
  for (let i = 0; i < items.length; i++) {
    const item: TrajectoryItem = items[i];
    if (item.kind !== TrajectoryKind.DELIVERABLE || item.changeSeq !== undefined || item.changeTurn !== undefined) {
      continue;
    }
    const at: number = seen.indexOf(item.id);
    if (at >= 0) {
      out[at] = item;
      continue;
    }
    seen.push(item.id);
    out.push(item);
  }
  return out;
}

/** 审批风险等级（D3 §3.4：危险动作视觉权重反转） */
export enum RiskLevel {
  NORMAL = 'normal',
  ELEVATED = 'elevated',
  DANGEROUS = 'dangerous'
}

/** 待决类型 */
export enum PendingKind {
  APPROVAL = 'approval',
  QUESTION = 'question'
}

/** 审批/提问的候选项 */
export interface PendingChoice {
  id: string;
  label: string;
  detail: string;
}

/** 同一次 user-questions/request 中的一道题。选项 ID 保留 Host 的原始 label。 */
export interface PendingQuestion {
  id: string;
  title: string;
  header: string;
  detail: string;
  choices: PendingChoice[];
  multiSelect: boolean;
  allowFreeText: boolean;
  planReview: boolean;
  approveLabel: string;
  canSkip: boolean;
  /** 仅 .52 Computer Use 审批：合法值为 cua-app-access 或 cua-system-input。 */
  approvalKind?: string;
  /** 原始拒绝动作标签（仅 CUA 审批）。 */
  rejectLabel?: string;
  /** 主机完整成对提供且与普通动作不重合时开放（仅 cua-app-access）。 */
  rememberApprove?: string;
  rememberReject?: string;
  /** 应用名称（仅 cua-app-access）。 */
  subjectName?: string;
  /** 仅有限大小的嵌入式 PNG/JPEG data URL，绝不来自远程地址。 */
  subjectIcon?: string;
  /** 展示文案：优先中文，缺失时回退英文；线上动作标签仍是原始值。 */
  displayQuestion?: string;
  displayDetail?: string;
  displayApprove?: string;
}

/**
 * 审批三选的**稳定 id 契约**。
 *
 * 为什么必须集中声明：审批卡的「主选项判定」（D3 §3.4 危险动作把拒绝提为主选）
 * 依赖 `choice.id`。曾出现过桩数据用 `once`、真实中枢用 `allow` 的分歧——
 * 结果是在真机上**危险动作的拒绝按钮拿不到主选样式**，
 * 而界面看起来完全正常，只是权重反转悄悄失效了（正是最难发现的那类不一致）。
 * 因此把 id 提为唯一契约，桩数据与中枢都从这里取，视图也用它判定。
 *
 * 与上游的对应关系：上游审批结果词表是 `allowed-once | rejected | cancelled | unavailable`
 * （见 `dshcompat.APPROVAL_OUTCOMES`），**没有**「始终允许」。
 * `APPROVAL_CHOICE_ALLOW_ALWAYS` 因此只表达**客户端侧**的「本会话内不再打扰」，
 * 发往 Host 的仍然是 `allowed-once`。
 */
export const APPROVAL_CHOICE_ALLOW: string = 'allow';
/** 客户端侧的「本会话内不再打扰」（**不是**一个上游 outcome） */
export const APPROVAL_CHOICE_ALLOW_ALWAYS: string = 'allow-always';
/** 拒绝 */
export const APPROVAL_CHOICE_DENY: string = 'deny';

/** 待决事项（审批或提问；D3 §3.4 / §3.5） */
export interface PendingItem {
  id: string;
  kind: PendingKind;
  /** 审批对应的工具调用，以及本次投递的本地序号。相同 eventId 重放时序号仍会变化。 */
  approvalCallId?: string;
  approvalTicket?: number;
  /** 所属会话 id */
  sessionId: string;
  /** 所属会话标题（聚合页展示） */
  sessionTitle: string;
  /** 动作名 / 问题正文 */
  title: string;
  /** 影响说明 / 问题补充说明 */
  detail: string;
  /** 原始请求载荷（可展开查看） */
  raw: string;
  /** 风险等级 */
  risk: RiskLevel;
  /** 选项（审批为三选，提问来自 Host） */
  choices: PendingChoice[];
  /** 是否允许多选（仅提问） */
  multiSelect: boolean;
  /** 是否允许自由文本（仅提问） */
  allowFreeText: boolean;
  /** 每组只占一个待答项和通知；旧单问界面仍可使用上面的首题字段。 */
  questions?: PendingQuestion[];
  /** 带 wait.callId 的请求由 Host 管理等待，关闭 UI 不等于取消工具调用。 */
  questionCanCancel?: boolean;
  /** Only a Host tool call can link a live question to its continued projection. */
  questionCallId?: string;
  /** 前台等待已结束，Host 仍允许在原会话显式补答。 */
  questionContinued?: boolean;
  /** 入队时间 */
  at: number;
}
