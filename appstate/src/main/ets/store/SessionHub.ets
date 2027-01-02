/**
 * 会话中枢（SessionHub）——全应用**唯一**的连接与会话状态所有者。
 *
 * ────────────────────────────────────────────────────────────────────────
 * 存在理由（D1 §7.7.5b，P0）：
 *   规范原文：「全应用**单一**连接池 + 单一会话状态机 + 单一待发队列；
 *   窗口只是视图，不得各自开连接或各自维护会话状态」。
 *
 *   实现依据（系统事实）：HarmonyOS 的 `specified` 启动模式会为不同 key 创建不同的
 *   UIAbility 实例，但官方文档明确这些实例是在**同一个应用进程**中创建的
 *   （见 `platform/src/main/ets/window/WindowRegistry.ets` 的窗口模型说明）。
 *   同一进程 ⇒ 模块级单例被所有窗口共享 ⇒ 把连接放这里就天然是「单一连接池」。
 *
 *   可核查性：`platform.RuntimeSingleton` 给出进程级 runtimeId 与窗口台账。
 *   诊断页展示它们；若两个窗口显示不同 runtimeId，说明单例假设被推翻，
 *   必须改跨进程方案——本文件不掩盖这种可能性。
 * ────────────────────────────────────────────────────────────────────────
 *
 * 流的所有权（精确到条数，便于抓包核对）：
 *   - 1 条物理 mux 连接（`/api/remote.mux`）
 *   - 1 条 `$events` 逻辑流（由 `Connection.start()` 持有）→ 审批/提问/通知
 *   - 1 条 `session/control` 逻辑流 → 队列/作业/投影基线
 *   - 0 或 1 条 `session/follow` 逻辑流 → 当前选中会话的轨迹
 *   切换会话时**先取消**旧的 follow，再开新的；绝不并发两条 follow。
 *
 * 数据来源纪律：
 *   本文件只做「机制 → 呈现契约」的投影，不认识 UI，也不认识上游字段细节之外的策略。
 *   上游事件名与词汇全部来自 `dshcompat`（`RemoteEvents` / `Aliases`），
 *   本文件不出现任何上游字面量。
 */

import { util } from '@kit.ArkTS';
import { isDocumentAttachment } from '../model/AttachmentPreview';
import { readStoredDocument } from './StoredDocument';
import { Connection } from 'connection';
import type { WorkspaceSearchPage } from './WorkspaceFiles';
import { WorkspaceFileBrowser, workspaceMentionExists, workspaceRelativePath, workspaceRoot } from './WorkspaceFiles';
import type { JobOutput, SessionJob } from '../model/Jobs';
import { BackgroundJobs } from './BackgroundJobs';
import { SessionReadingModel, SESSION_READING_FOLLOW_ENDPOINT, SESSION_READING_MARK_ENDPOINT } from './SessionReading';
import type { SessionReadingRow } from './SessionReading';
import { LiveAssistant } from './LiveAssistant';
import type { LiveAssistantView } from './LiveAssistant';
import { emptyAccountOverview, projectAccountOverview } from '../model/Account';
import type { AccountOverview } from '../model/Account';
import { ConnectionState } from 'connection';
import { MAX_ATTACHMENT_BYTES, PickOutcome } from 'platform';
import type { PickedFile } from 'platform';
import type { DiagnosticReport, EventSink, ExtensionsReply, HostFacts, RemoteFailure, RpcResult, StreamSink } from 'connection';
import { SessionActivity, sessionModelSelection } from '../model/SessionActivity';
import { applyQuestionEvent, lateQuestionReply } from '../model/QuestionReply';
import type { AnsweredQuestion } from '../model/QuestionReply';
import type { OfficeChange, SessionDownload } from 'connection';
import type { ReplyUsage, TurnTodo, TeamBoard, SessionActionCard } from '../model/SessionActivity';
import { EVENTS_RESULT_ENDPOINT, getArray, getBoolean, getField, getNumber, getRecord, getString, isRecord, isStringArray, parseJson, readPath, toStringArray } from 'connection';
import {
  ACCOUNT_GET_STATE_ENDPOINT,
  ACCOUNT_GET_PROFILE_ENDPOINT,
  ACCOUNT_GET_BALANCE_ENDPOINT,
  ACCOUNT_SIGN_OUT_ENDPOINT,
  ACCOUNT_START_SIGN_IN_ENDPOINT,
  ACCOUNT_CANCEL_SIGN_IN_ENDPOINT,
  ACCOUNT_HAS_RUNNING_TASKS_ENDPOINT,
  APPROVAL_ALLOWED_ONCE,
  APPROVAL_REJECTED,
  argsFor,
  classifyEventType,
  ContentSlot,
  eventShapeOf,
  EventFamily,
  EVENT_CREDENTIALS_REFERENCE_UPDATED,
  EVENT_COMMANDS_CHANGE,
  EVENT_GOAL_ACTIVATION_CHANGED,
  EVENT_SCHEDULE_CHANGED,
  EVENT_PERMISSION_CATALOG_CHANGED,
  EVENT_SETTINGS_DOCUMENT_UPDATED,
  EVENT_TURN_END,
  EVENT_SUBAGENT_CATALOG,
  GATEWAY_ARGUMENTS_INVALID,
  GATEWAY_INPUT_INVALID,
  GATEWAY_SIGNATURE_INVALID,
  isAuditEventType,
  isKnownEventType,
  isSessionListEvent,
  isUserAuthoredEvent,
  isConversationVisibleEvent,
  isSystemAuthoredEvent,
  mayChangeSessionTitle,
  mayChangeSubagentRoster,
  mayChangeTurnState,
  CREDENTIALS_DESCRIBE_ENDPOINT,
  CREDENTIALS_SET_ENDPOINT,
  CREDENTIALS_UNSET_ENDPOINT,
  CREDENTIAL_REJECTED,
  MODEL_CATALOG_ENDPOINT,
  LEGACY_MODEL_CATALOG_ENDPOINT,
  PLUGIN_INVENTORY_ENDPOINT,
  PLUGIN_MANAGER_LIST_BUNDLES_ENDPOINT,
  PLUGIN_MANAGER_LIST_PLUGINS_ENDPOINT,
  PLUGIN_MANAGER_INSTALL_BUNDLE_ENDPOINT,
  PLUGIN_MANAGER_SET_BUNDLE_ENABLED_ENDPOINT,
  PLUGIN_MANAGER_SET_PLUGIN_ENABLED_ENDPOINT,
  PLUGIN_MANAGER_REMOVE_BUNDLE_ENDPOINT,
  PLUGIN_MANAGER_WAIT_FOR_INSTALL_ENDPOINT,
  PLUGIN_MANAGER_CANCEL_INSTALL_ENDPOINT,
  PLUGIN_MARKET_LIST_INDEXES_ENDPOINT,
  PLUGIN_MARKET_SET_INDEXES_ENDPOINT,
  PLUGIN_MARKET_SEARCH_ENDPOINT,
  PLUGIN_MARKET_READ_ENTRY_DETAIL_ENDPOINT,
  PROJECTION_TITLE,
  PROJECTION_INBOX,
  PROJECTION_PERMISSIONS,
  SETTINGS_DESCRIBE_ENDPOINT,
  SETTINGS_CONFLICT,
  SETTINGS_MUTATE_ENDPOINT,
  SETTINGS_REJECTED,
  RemoteEventFrameType,
  SESSION_CANCEL_ENDPOINT,
  SUBAGENT_INTERRUPT_ENDPOINT,
  SUBAGENT_PROMPT_ENDPOINT,
  SESSION_CONTROL_ENDPOINT,
  SESSION_CREATE_ENDPOINT,
  SESSION_FOLLOW_ENDPOINT,
  SESSION_FORK_ENDPOINT,
  USER_QUESTIONS_ANSWER_ENDPOINT,
  SESSION_LIST_ENDPOINT,
  SESSION_SEARCH_ENDPOINT,
  SESSION_PROJECTIONS_ENDPOINT,
  SESSION_PROMPT_ENDPOINT,
  SESSION_RENAME_ENDPOINT,
  SESSION_UPDATE_QUEUE_ENDPOINT,
  slotBinding,
  SURFACE,
  WATERFALL_APPROVAL,
  WATERFALL_QUESTION,
  WORKSPACE_CREATE_ENDPOINT,
  WORKSPACE_FOLLOW_ENDPOINT,
  WORKSPACE_DELETE_ENDPOINT,
  WORKSPACE_RENAME_ENDPOINT,
  WORKSPACE_ARCHIVE_SESSION_ENDPOINT,
  WORKSPACE_ARCHIVE_ALL_SESSIONS_ENDPOINT,
  DIRECTORY_PICKER_LIST_ENDPOINT,
  DIRECTORY_PICKER_CREATE_ENDPOINT,
  DIRECTORY_PICKER_PICK_ENDPOINT,
  WORKSPACE_UNARCHIVE_SESSION_ENDPOINT,
  WORKSPACE_PIN_SESSION_ENDPOINT,
  WORKSPACE_UNPIN_SESSION_ENDPOINT,
  SKILLS_LIST_ENDPOINT,
  GOALS_GET_ENDPOINT,
  GOALS_CREATE_ENDPOINT,
  GOALS_EDIT_ENDPOINT,
  GOALS_PAUSE_ENDPOINT,
  GOALS_RESUME_ENDPOINT,
  GOALS_CLEAR_ENDPOINT,
  MESSAGE_FEEDBACK_DELETE_ENDPOINT,
  MESSAGE_FEEDBACK_LIST_ENDPOINT,
  SESSION_FEEDBACK_RECORD_ENDPOINT,
  MESSAGE_FEEDBACK_PUT_ENDPOINT,
  endpointOf,
  AGENT_PRESETS_LIST_ENDPOINT,
  AGENT_PRESETS_COPY_ENDPOINT,
  AGENT_PRESETS_DELETE_ENDPOINT,
  AGENT_PRESETS_READ_ENDPOINT,
  LLM_LIST_PROVIDERS_ENDPOINT,
  LLM_LIST_CONFIGURABLE_PROVIDERS_ENDPOINT,
  PERMISSION_PRESETS_CATALOG_ENDPOINT,
  PERMISSION_PRESETS_SET_ENDPOINT
} from 'dshcompat';
import type { SessionEventShape, SlotBinding } from 'dshcompat';
import { projectSessionList } from '../model/SessionList';
import {
  notifyInputForPending,
  notifyInputForTurn,
  withdrawalKeysForPending
} from '../model/Notify';
import type { NotifyInput } from '../model/Notify';
import type { SessionListItem, SubagentCatalogEntry } from '../model/SessionList';
import {
  APPROVAL_CHOICE_ALLOW,
  APPROVAL_CHOICE_ALLOW_ALWAYS,
  APPROVAL_CHOICE_DENY,
  indexOfItem,
  makeItem,
  mergeTrajectoryItem,
  projectTerminalLinks,
  projectTerminalSend,
  PendingKind,
  RiskLevel,
  Speaker,
  ToolState,
  TrajectoryKind
} from '../model/Trajectory';
import type { CompactionInfo, MessageAttachment, PendingChoice, PendingItem, PendingQuestion, PresentedDocument, RecordedToolChange, SessionRecallStat, TerminalLink, TrajectoryItem } from '../model/Trajectory';
import { compactionSummaryEndpoint, compactionSummaryText } from '../model/Compaction';
import {
  abandonWorkflow,
  applyWorkflowEvent,
  mergeWorkflowInfo,
  workflowEventInfo,
  workflowItemId
} from '../model/Workflow';
import type { WorkflowInfo } from '../model/Workflow';
import { parseTurnChangeDiff, parseTurnChangeSummary, safeTurnChangePath } from '../model/TurnChanges';
import type { TurnChangeDiff, TurnChangeFile, TurnChangeSummary } from '../model/TurnChanges';
import { projectTurnOutline } from '../model/TurnOutline';
import type { MobileTurnMark } from '../model/TurnOutline';
import { buildRecordedDiff, buildRecordedSummary } from '../model/RecordedEdits';
import type { ToolDiff } from '../model/ToolDiff';
import { normalizedAnswers, pendingQuestions } from '../model/QuestionGroup';
import { QuestionWait } from './QuestionWait';
import {
  projectCredentials,
  projectSettingsEntries,
  projectDefaultSelection,
  projectModelCatalog,
  projectPluginInventory,
  projectCredentialRefs,
  CredentialRefInfo,
  settingsMutateArgs,
  settingsUnsetArgs,
  SettingOp,
  SettingsWriteOutcome,
  splitSettingKey
} from '../model/Settings';
import {
  SUBAGENT_MODEL_SELECTION_NS,
  projectSubagentPolicy
} from '../model/SubagentModelPolicy';
import type { SubagentPolicyView } from '../model/SubagentModelPolicy';
import {
  WEB_NS,
  WEB_API_NS,
  WEB_SEARCH_NS,
  projectWebSettings
} from '../model/WebSearchSettings';
import type { WebSettingsView } from '../model/WebSearchSettings';
import {
  PIAI_SETTINGS_NS,
  piAiProtocolChoices,
  piAiReasoningLevelChoices,
  projectPiAiProviders
} from '../model/PiAiProviders';
import {
  bundleErrorText,
  bundleSyncPending,
  changeNoticeText,
  installSpecLooksValid,
  pendingBuildsText,
  projectManagedBundles,
  projectManagedPlugins,
  projectPluginChange
} from '../model/PluginManager';
import type { ManagedBundleRow, ManagedPluginRow, PluginChangeOutcome } from '../model/PluginManager';
import {
  marketEntryInstallable,
  marketEntryStatus,
  marketSourceLooksValid,
  projectMarketDetail,
  projectMarketIndexes,
  projectMarketSearch
} from '../model/PluginMarket';
import type { MarketDetail, MarketEntryRow, MarketIndexRow, MarketSearchPage } from '../model/PluginMarket';
import {
  buildSaveCommandPayload,
  buildSaveSkillPayload,
  extensionDeletedNotice,
  extensionFailureText,
  extensionSavedNotice,
  parseUserExtensions,
  validateCommandDraft,
  validateSkillDraft
} from '../model/UserExtensions';
import type { UserCommandRow, UserExtensionsSnapshot, UserSkillRow } from '../model/UserExtensions';
import type { PiAiProviderView } from '../model/PiAiProviders';
import { projectRetryTargets, validRetryPolicy } from '../model/ModelRetry';
import type { RetryBackoff, RetryPolicy, RetryTarget } from '../model/ModelRetry';
import {
  emptyPermissionCatalog,
  projectPermissionCatalog,
  projectPermissionSettings
} from '../model/Permission';
import type {
  PermissionCatalog,
  PermissionOption,
  PermissionSettingsState
} from '../model/Permission';
import type {
  CredentialItem,
  CredentialWriteResult,
  ModelOption,
  ModelSelection,
  PluginItem,
  SettingGroup,
  SettingsGroupEntry,
  SettingsKeyParts,
  SettingsNamespaceState,
  SettingsWriteResult
} from '../model/Settings';
import {
  commandsListEndpoint,
  commandsListPayload,
  commandsExecuteEndpoint,
  commandsExecutePayload,
  sessionSelectModelEndpoint,
  sessionSelectModelPayload,
  ControlFrameType,
  filePart,
  fileReferencesEndpoint,
  fileReferencesPayload,
  fileUploadEndpoint,
  fileUploadPayload,
  outcomeRejected,
  outcomeResult,
  questionAnswerItem,
  projectCommands,
  projectFileReferences,
  projectFileUpload,
  projectQueuedItems,
  projectSessionFork,
  subagentInterruptPayload,
  subagentPromptAccepted,
  subagentPromptPayload,
  projectSessionPrompt,
  projectSessionReferences,
  projectSessionPage,
  sessionCursorOf,
  sessionForkPayload,
  followSessionAddress,
  followSubagentAddress,
  sessionPageEndpoint,
  sessionPagePayload,
  promptPayload,
  PromptMode,
  queueEditAction,
  queueRemoveAction,
  queueSteerAction,
  jobsOf,
  readControlFrame,
  queuedItemsOf,
  sessionReferencesEndpoint,
  sessionReferencesPayload,
  sessionUpdateQueuePayload,
  textPart
} from '../model/Wire';
import type {
  AskUserQuestionAnswer,
  AskUserQuestionAnswerItem,
  WireError,
  CommandCandidate,
  ControlFrame,
  FollowSubagentAddress,
  FileUploadValue,
  PromptContentPart,
  QueuedItem,
  QueueActionBody,
  ReferenceCandidate,
  SessionForkValue,
  SessionPageValue,
  WorkspaceBytesWire
} from '../model/Wire';
import { NodeKind } from '../model/Workspace';
import { PreviewKind } from '../model/Workspace';
import type { FileNode, FilePreview } from '../model/Workspace';

/** 中枢运行阶段 */
export enum HubPhase {
  /** 未配置 Host */
  IDLE = 'idle',
  /** 正在认证/连接 */
  CONNECTING = 'connecting',
  /** 已连接，事件流就绪 */
  LIVE = 'live',
  /** 连接失败或降级（仍可看缓存与会话内已有数据） */
  DEGRADED = 'degraded'
}

/** 待发队列里的一条（离线时用户已提交但尚未送达的提示词） */
export interface OutboxEntry {
  /** 客户端生成的请求 id（与 prompt 的 requestId 一致，用于去重与回执匹配） */
  requestId: string;
  sessionId: string;
  text: string;
  at: number;
}

/** 重试策略写回载荷：只包含用户显式给出的字段，未给出的字段继续继承。 */
interface RetryBackoffPayload {
  initialDelayMs?: number;
  maxDelayMs?: number;
  jitterRatio?: number;
}

interface RetryPolicyPayload {
  mode?: string;
  maxRetries?: number;
  retryableCodes?: string[];
  backoff?: RetryBackoffPayload;
}

interface RetryMutateOp {
  op: string;
  path: string[];
  value?: RetryPolicyPayload;
}

interface RetryMutateArgs {
  ns: string;
  ops: RetryMutateOp[];
  expectedRevision: number;
}

/** 构造 retryPolicy 用户层写入值（省略 undefined 字段，避免把继承值固化成用户覆盖）。 */
function retryPolicyPayload(policy: RetryPolicy): RetryPolicyPayload {
  const out: RetryPolicyPayload = {};
  if (policy.mode !== undefined) { out.mode = policy.mode; }
  if (policy.maxRetries !== undefined) { out.maxRetries = policy.maxRetries; }
  if (policy.retryableCodes !== undefined) {
    const codes: string[] = [];
    for (let i = 0; i < policy.retryableCodes.length; i++) {
      codes.push(policy.retryableCodes[i]);
    }
    out.retryableCodes = codes;
  }
  if (policy.backoff !== undefined) {
    const backoff: RetryBackoffPayload = {};
    if (policy.backoff.initialDelayMs !== undefined) { backoff.initialDelayMs = policy.backoff.initialDelayMs; }
    if (policy.backoff.maxDelayMs !== undefined) { backoff.maxDelayMs = policy.backoff.maxDelayMs; }
    if (policy.backoff.jitterRatio !== undefined) { backoff.jitterRatio = policy.backoff.jitterRatio; }
    out.backoff = backoff;
  }
  return out;
}

/** 按字段比较重试策略（对象键顺序无关；数组按元素顺序比较）。 */
function sameRetryPolicy(actual: RetryPolicy | undefined, expected: RetryPolicy): boolean {
  if (actual === undefined) { return false; }
  if (actual.mode !== expected.mode || actual.maxRetries !== expected.maxRetries) { return false; }
  const actualCodes: string[] | undefined = actual.retryableCodes;
  const expectedCodes: string[] | undefined = expected.retryableCodes;
  if (actualCodes === undefined || expectedCodes === undefined) {
    if (actualCodes !== expectedCodes) { return false; }
  } else {
    if (actualCodes.length !== expectedCodes.length) { return false; }
    for (let i = 0; i < actualCodes.length; i++) {
      if (actualCodes[i] !== expectedCodes[i]) { return false; }
    }
  }
  const actualBackoff: RetryBackoff | undefined = actual.backoff;
  const expectedBackoff: RetryBackoff | undefined = expected.backoff;
  if (actualBackoff === undefined || expectedBackoff === undefined) {
    return actualBackoff === expectedBackoff;
  }
  return actualBackoff.initialDelayMs === expectedBackoff.initialDelayMs &&
    actualBackoff.maxDelayMs === expectedBackoff.maxDelayMs &&
    actualBackoff.jitterRatio === expectedBackoff.jitterRatio;
}

/** 在目标投影中按命名空间与路径查找目标。 */
function findRetryTarget(list: RetryTarget[], ns: string, path: string[]): RetryTarget | undefined {
  for (let i = 0; i < list.length; i++) {
    const candidate: RetryTarget = list[i];
    if (candidate.ns !== ns || candidate.path.length !== path.length) { continue; }
    let samePath: boolean = true;
    for (let j = 0; j < path.length; j++) {
      if (candidate.path[j] !== path[j]) { samePath = false; }
    }
    if (samePath) { return candidate; }
  }
  return undefined;
}

/** 仅接受工作区内规范相对路径的办公文档引用：拒绝绝对路径、穿越段与控制符。 */
function workspaceDocumentPath(path: string): string {
  if (path.length === 0 || path.length > 4096 || path.startsWith('/') || path === '~' || path.startsWith('~/') ||
    /[\\:?*\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/.test(path)) {
    return '';
  }
  const parts: string[] = path.split('/');
  for (let i = 0; i < parts.length; i++) {
    const part: string = parts[i];
    if (part.length === 0 || part === '.' || part === '..' || part.trim() !== part || part.endsWith('.')) {
      return '';
    }
  }
  const leaf: string = parts[parts.length - 1];
  const dot: number = leaf.lastIndexOf('.');
  if (dot <= 0) { return ''; }
  const ext: string = leaf.substring(dot + 1).toLowerCase();
  if (ext !== 'doc' && ext !== 'ppt' && ext !== 'docx' && ext !== 'xlsx' && ext !== 'pptx' && ext !== 'pdf' && ext !== 'csv' && ext !== 'tsv') { return ''; }
  return path;
}

/**
 * 已上传、等待随下一条提示词发出的附件。
 *
 * 回执和展示信息与预览能力分开。远程待发项只在私有弱映射中持有选取时的内容，
 * 不把它或对应文件描述符写入快照、会话历史或草稿缓存。
 */
export interface PendingAttachment {
  /** 不透明回执（**会话作用域**；只对当前选中会话有效） */
  receiptId: string;
  /** 展示名（Host 消毒后的名字） */
  name: string;
  /** 精确字节数 */
  bytes: number;
  /** 推断出的 MIME（仅展示） */
  mediaType: string;
  /** 手机端图片预览临时地址，仅随待发回执存在内存，不进入 prompt。 */
  previewUri?: string;
  /** 本机用户主动导入的同会话工作区副本相对名。 */
  workspaceCopy?: string;
  /** 手机本机用户在文件树主动添加的工作区文档安全相对路径。 */
  workspaceDocument?: string;
}

/** 一次添加附件的结果（UI 据此决定提示什么） */
export interface AttachOutcome {
  ok: boolean;
  name: string;
  /** 失败原因（可直接展示；成功时为空串） */
  reason: string;
  /** 手机会话页上传成功后保留原对象，供同批重试定位。 */
  pending?: PendingAttachment;
  /** 仅已取得文件内容，且当前手机会话的上传未得到网络响应时可重试。 */
  retryable?: boolean;
}

/**
 * 通知发布钩子。
 *
 * 【为什么由**能力层**实现而不是中枢直接发通知】
 *   发系统通知需要一个 `UIAbilityContext`（授权申请、渠道创建都要它），
 *   而那只有 `EntryAbility` 持有。中枢若自己去拿 context，就会把"UI 生命周期"
 *   拖进状态层；反过来，中枢把**发生了什么**告诉能力层、由后者决定怎么发，
 *   两侧都只做自己知道的事。
 *
 * 【为什么用钩子而不是让能力层轮询快照】通知的时机是**事件**（待决项出现、
 * 轮次结束），不是状态；轮询快照需要上层自己 diff，而 diff 一旦写错就会
 * 漏通知或重复通知——都是只在锁屏上才看得见的错误。
 */
export interface NotifyHooks {
  /**
   * 出现一个待决项（审批/提问）：应立即发布一条决策类通知
   *
   * 【为什么成员写成"函数类型属性"而不是方法语法】`arkts-no-untyped-obj-literals`
   * 会拒绝把对象字面量赋给**方法语法**声明的接口（即使标注完全正确），
   * 而"函数类型属性"可以——这正是本仓库 `EventSink`/`StreamSink` 能写字面量的原因。
   */
  onPending: (input: NotifyInput) => void;
  /** 待决项已处理：撤回对应通知（按待决项自己的 kind 算键，不能按"全部 kind"撤） */
  onPendingResolved: (keys: string[]) => void;
  /** 轮次结束（完成或失败） */
  onTurn: (input: NotifyInput) => void;
}

interface SessionTitleState {
  seq: number;
  title: string;
}

/** 中枢快照：UI 只读它，不直接碰连接 */
export interface HubSnapshot {
  phase: HubPhase;
  hostName: string;
  authority: string;
  sessions: SessionListItem[];
  pending: PendingItem[];
  trajectory: TrajectoryItem[];
  /** Live delivery only, never included in snapshot replay. */
  liveOfficeReveal?: TrajectoryItem;
  /** 新会话首批历史尚未返回。空快照表示已加载的空会话。 */
  historyLoading?: boolean;
  /** 仅表示已装载窗口之前还有服务端历史，不包含首次加载和尾部刷新。 */
  historyHasMore?: boolean;
  /** 当前历史窗口内最后一条有效继承历史标记的真实序号；无标记或 rewind 子会话时不提供。 */
  inheritedSeq?: number;
  olderLoading?: boolean;
  olderFailed?: boolean;
  /** 仅在当前会话允许手动继续生成时返回失败序号，-1 代表不可操作。 */
  retryFailureSeq: number;
  feedbackRevision: number;
  feedbackRatings: Map<string, string>;
  selectedSessionId: string;
  selectedTitle: string;
  subagentParentId: string;
  subagentMode: string;
  subagentReadOnly: boolean;
  running: boolean;
  /** `$events` 是否已收到 ready 帧 */
  eventsReady: boolean;
  /** `session/control` 是否已收到 baseline 帧 */
  controlReady: boolean;
  /**
   * 是否已连上 Host（认证 + 载体验证通过），一元能力可用。
   *
   * **与 `phase === LIVE` 不是一回事**：`phase` 会因事件流终止而降级为 `DEGRADED`，
   * 那时一元调用仍然可用。视图判断「该用真实数据还是桩数据」必须用本字段——
   * 用 `phase` 会让「连上了但事件流恰好断了」的时刻又退回桩数据，等于给用户看假会话。
   */
  connected: boolean;
  /** 当前 mux 上的活动逻辑流数（诊断用；正常为 2 或 3） */
  activeStreams: number;
  /** 离线待发条数 */
  outbox: number;
  lastError: string;
  /** 协议旁路日志（诊断页；仅在开启时累积） */
  trace: string[];
  /** 未识别的上游事件类型（自证缺口：设备上跑一次就能看到真实清单） */
  unknownEventTypes: string[];
  /** 模型目录（来自 `models/catalog`；未连接或能力缺失时为空数组） */
  models: ModelOption[];
  mobileDefaultsHost?: string;
  modelCatalogState?: string;
  /** Host 为未配置会话准备的默认模型选择（无则 undefined，界面保持当前选择） */
  defaultSelection: ModelSelection | undefined;
  /** 当前会话下一步选择。没有投影时不从默认模型或上个会话补造选择。 */
  sessionSelection: ModelSelection | undefined;
  sessionModelSelectable: boolean;
  sessionModelUsesDefault: boolean;
  /**
   * 宿主报告的权限组合（E124）：`currentValue` 当前访问模式，`options` 可选集合。
   * 空串 / 空数组表示宿主没有投影它（那时界面不显示这一行，而不是编一个默认值）。
   */
  permissionsCurrent: string;
  permissionsOptions: string[];
  /** 官方权限预设目录（`permissionPresets/catalog`） */
  permissionOptions: PermissionOption[];
  /** 可作为新会话默认值的预设（`defaultOptions`） */
  permissionDefaultOptions: PermissionOption[];
  /** settings 里 `permission.defaultPreset`（若 Host 没报告则为空串） */
  permissionDefaultPreset: string;
  /** settings 文档里是否存在 `permission` namespace */
  permissionDefaultPresent: boolean;
  /** 默认权限是否可写（settings 顶层 writable） */
  permissionDefaultWritable: boolean;
  /** `permission` namespace 的 revision（并发令牌） */
  permissionDefaultRevision: number;
  /** 目录是否已加载 */
  permissionCatalogLoaded: boolean;
  /** 最近一次权限写操作/加载的错误（空串=无） */
  permissionError: string;
  /** 是否正在保存权限设置 */
  permissionSaving: boolean;
  /** 会话统计与 Token 用量（E125；字段缺失一律 0，表示"没有"而不是"未探测"） */
  replyTokens: Map<string, number>;
  replyUsage: Map<string, ReplyUsage>;
  /** 主会话最后一条助手消息的轨迹 id → 对应的已完成轮次结束序号。 */
  replyForkSeq: Map<string, number>;
  /** 已核实的成功终稿及其 turn/end 序号，与当前会话是否允许创建分支无关。 */
  completedReplySeq?: Map<string, number>;
  statsTurns: number;
  statsSteps: number;
  statsLlmMs: number;
  statsToolMs: number;
  statsTtftMs: number;
  statsTtftSteps: number;
  statsDecodeMs: number;
  statsDecodeTokens: number;
  tokensUncachedInput: number;
  tokensOutput: number;
  tokensCacheRead: number;
  tokensCacheWrite: number;
  contextUsed: number;
  contextCapacity: number;
  contextSystem: number;
  contextTools: number;
  contextMessages: number;
  /** 会话的 Agent 预设（E129；空串=宿主没投影，界面不显示） */
  agentPreset: string;
  /** 工作区注册表行（E132：带 workspaceId，删除/归档要用它；与按 cwd 派生的列表并存） */
  workspaceRows: WorkspaceRow[];
  /** 注册表全局归档集合（E132）：常规列表按它过滤，归档视图按它列出 */
  archivedSessionIds: string[];
  /** 最近置顶的在前，首次有效基线到达之前不可更改。 */
  pinnedSessionIds: string[];
  sessionPinReady: boolean;
  /** 会话菜单打开时记录，提交时校验，避免同名会话跨主机操作。 */
  sessionActionHost: number;
  /** Host 确认的已读记录（sessionStatus/follow 投影；请求回执不写这里）。 */
  sessionReading: Map<string, SessionReadingRow>;
  /** 当前主机已有完整已读 baseline，可以发送显式或自动已读标记。 */
  sessionReadingReady: boolean;
  /** 当前会话已加载历史正文中实际出现的 turn/end 最新编号；不用服务端未送达的进度。 */
  visibleCompletedTurn: number;
  activeRetrySeq: number;
  retryDeadline: number;
  /** 技能清单（E135）与其读取结论（结论非空时界面必须显示它，不能假装"没有技能"） */
  skills: SkillRow[];
  skillNote: string;
  /** Agent 预设名单（E159 真机确证契约；空数组=未读到，note 说明原因） */
  presets: AgentPresetRow[];
  presetNote: string;
  /** 提供方目录（E179：已注册 + 可配置，用于'可添加'） */
  providerCatalog: string[];
  providerCatalogNote: string;
  /** 插件清单（来自 `pluginInventory/list`） */
  plugins: PluginItem[];
  /** 插件包管理（E01/E02：pluginManager/listBundles + listPlugins 的投影） */
  pluginBundles: ManagedBundleRow[];
  managedPlugins: ManagedPluginRow[];
  pluginNote: string;
  pluginBusy: boolean;
  pluginLoaded: boolean;
  /** 安装被待批准的构建脚本拦下时，宿主报告的待批准包名与可重试的来源 */
  pluginPendingBuilds: string[];
  pluginPendingSpec: string;
  pluginPendingName: string;
  pluginPendingKind: string;
  /** 「已启用但客户端未同步」提示（空串=正常） */
  pluginSyncNote: string;
  pluginErrorCode: string;
  /** 插件市场（E03）：仅在宿主启用市场扩展（pluginMarket 端点可用）时投影数据。 */
  marketProbed: boolean;
  marketAvailable: boolean;
  marketIndexes: MarketIndexRow[];
  marketIndexUrl: string;
  marketTitle: string;
  marketEntries: MarketEntryRow[];
  marketQuery: string;
  marketTotal: number;
  marketCanMore: boolean;
  marketBusy: boolean;
  marketNote: string;
  marketDetail: MarketDetail | undefined;
  marketDetailName: string;
  /** 用户技能与用户斜杠命令管理（E04/E05，仅本机 Host 的 /dshm-ext/* 接口）。 */
  userExtensionsAvailable: boolean;
  userExtensionsLoaded: boolean;
  userExtensionsBusy: boolean;
  userExtensionsNote: string;
  userSkills: UserSkillRow[];
  userCommands: UserCommandRow[];
  /** 凭据状态（来自 `settings/describe` 取 refs + `credentials/describe` 取状态）。**永不含明文** */
  credentials: CredentialItem[];
  /** Host 设置分组（来自 `settings/describe`，每个命名空间一组） */
  settings: SettingGroup[];
  /**
   * pi-ai 的路由（= 官方 Models 页的"提供方"，含**自定义模型 API** 新建的那些）。
   *
   * 【为什么不复用 `settings` 的那组 items】`llm-pi-ai` 的 schema 根是
   * `{providers: dict}`，投影出来只有一个 `llm-pi-ai.providers` item（object），
   * 界面只能把它当一整块 JSON 编辑。官方形态是**逐字段**（显示名/端点/API 协议/模型），
   * 而且必须能**新建**路由——目录里没有的中转站只能从创建表单来。
   * 两个形态的粒度不同，所以单独投影一份。
   */
  piAiProviders: PiAiProviderView[];
  /** pi-ai 可声明的 API 协议（来自该命名空间 schema 的 `api` union；空=没读到，界面禁用选择） */
  piAiProtocols: string[];
  /** pi-ai 模型可声明的推理档位（来自 schema 的 `models[].reasoningEfforts` 键集；空=没读到，界面不给档位编辑） */
  piAiReasoningLevels: string[];
  /** 子智能体模型策略（`subagent-model-selection-settings`：自主选模型开关、候选白名单、默认路由） */
  subagentPolicy: SubagentPolicyView;
  /** 网页搜索与获取设置（`web` / `web-deepseek-api` / `web-search-deepseek`） */
  webSettings: WebSettingsView;
  /**
   * 每个设置命名空间的**写状态**（`revision` 是并发令牌）。
   *
   * 为什么要暴露给界面：它是「界面上的值到底对应 Host 的哪一版」的唯一依据。
   * 写操作后 revision 必然 +1；若界面显示的 revision 没变，
   * 就说明**界面拿的是旧视图**——这类不一致不看 revision 无法察觉
   * （值恰好相同的时候尤其如此）。
   */
  settingsStates: SettingsNamespaceState[];
  /** 斜杠命令目录（**全部来自 Host**；未连接或未拉到时为空数组） */
  commands: CommandCandidate[];
  commandsFor?: string;
  /** 长期任务目标（E242：`goals/get`；空串=该会话没有目标） */
  goalText: string;
  goalNote: string;
  goalId: string;
  goalRevision: number;
  goalPhase: string;
  goalActivation: string;
  goalBlockedCode?: string;
  goalBlockedReason: string;
  goalRoundsStarted: number;
  goalMaxRounds: number;
  /** 当前会话真实自动目标唤醒：user/message 的 wire seq → source.round；无唤醒时不分配。 */
  goalTriggers?: Map<number, number>;
  todos: TurnTodo[];
  teamBoard?: TeamBoard;
  actionCards?: Map<string, SessionActionCard>;
  /** 计划模式（E201：`plan` 投影的 active/pending） */
  planActive: boolean;
  planPending: boolean;
  /** `@` 引用候选（来自 Host 的两个候选端点；只对应当前查询串） */
  references: ReferenceCandidate[];
  /** 当前会话工作区的根层文件节点（子层挂在 `children` 上，按需加载） */
  fileNodes: FileNode[];
  /** 根层是否被上游条目上限截断 */
  fileTruncated: boolean;
  /** 当前预览的文件（未打开时为 undefined） */
  filePreview: FilePreview | undefined;
  fileLoading: boolean;
  fileError: string;
  fileFocusPath: string;
  /**
   * 已上传、等待随下一条提示词发出的附件。
   *
   * 暴露给界面而不是留在中枢内部：用户必须能看到「这条消息会带哪些附件」，
   * 否则他无法判断附件到底加上了没有——而这正是历史上那个假附件名造成的困惑。
   */
  attachments: PendingAttachment[];
  /**
   * 当前会话的**排队项**（已提交、尚未进入轮次的用户消息）。
   *
   * 与 `outbox`（离线待发队列）是**两回事**，不要合并：
   *   - `queued` 是 **Host 侧**的真实队列，用户可以对它编辑/移除/插话；
   *   - `outbox` 是**端侧**因离线而暂存的提示词，只在连接恢复后自动补发。
   * 把两者混在一个列表里会让用户对着一条"端侧暂存"的消息点"插话"，
   * 而那条消息 Host 根本还没见过。
   */
  queued: QueuedItem[];
  /**
   * 本会话的后台任务注册表（`JOBS` 控制帧 / `BASELINE` 帧）。
   *
   * 界面据 `model/Jobs` 的规则决定：要不要出现控件、怎么排、时长怎么算（纯函数，有断言）。
   */
  jobs: SessionJob[];
  jobsLoading: boolean;
  jobsError: string;
  jobOutput: JobOutput | undefined;
  jobStoppingId: string;
}

/**
 * 订阅者：**每窗口一个**（窗口只是视图）。
 *
 * 为什么是函数类型而不是 `{ onHubSnapshot(s): void }` 这样的单方法接口：
 * ArkTS 的 `arkts-no-untyped-obj-literals` 会拒绝在页面里写
 * `const l: HubListener = { onHubSnapshot: … }`（即使标注完全正确，
 * 编译器仍认为目标不是「已声明的类或接口」）。
 * 函数类型没有这个问题，而且对只有一个方法的订阅者来说更直接。
 */
export type HubSubscriber = (snapshot: HubSnapshot) => void;

/** trace 上限，避免长时间运行吃内存 */
const TRACE_LIMIT: number = 300;
/** 会话列表刷新节流（上游事件可能成串到达） */
const SESSION_REFRESH_THROTTLE_MS: number = 800;
/**
 * 设置刷新节流。
 *
 * 比列表刷新长：实测 `settings/document-updated` 在**每次**提交后都会发，
 * 包括本端自己写的那次。太短会让「本端写 → 事件 → 重拉」与写操作本身的
 * 重拉叠在一起，白白多打一次 RPC。
 */
const SETTINGS_REFRESH_THROTTLE_MS: number = 1200;
/**
 * 一元读回历史的兜底节奏与单页上限。
 *
 * 3 秒：比长连接的断线周期（约 5 秒）短，因此即使每次开流都失败，
 * 用户也能在几秒内看到内容；又不至于把一元通道打满。
 * 200 条：`session/page` 的默认单页是 50，实测传 200 也能整段取回（19 条的会话一次拿完）；
 * 去掉"翻页"这条分支能让兜底通路保持简单——它本来就是应急用的。
 */
const PAGE_FALLBACK_INTERVAL_MS: number = 3000;
const PAGE_MAX_MESSAGES: number = 200;
const FOLLOW_MAX_MESSAGES: number = 60;
const OLDER_MAX_MESSAGES: number = 500;

/** 仅持有原始日志边界。消息与工具合并后，UI 行号不再对应事件序号。 */
interface HubHistoryWindow {
  first: number;
  last: number;
  hasMore: boolean;
  loading: boolean;
  failed: boolean;
}

/** 单个 compaction/summary 的关联补丁；仅在内存中保存计数与 seq，不保存摘要文本。 */
interface PendingCompactionSummary {
  itemId: string;
  itemCount: number;
  tokenCount: number;
  summarySeq: number;
}

/** 同名审批和问题可在不同主机或事件流重复出现，不能从 UI 卡片 ID 反推网关事件。 */
interface WaterfallDelivery {
  eventId: string;
  clientId: string;
  hostRevision: number;
  sessionId: string;
  sending: boolean;
  callId?: string;
  timed?: boolean;
  timeoutId?: string;
  wait?: QuestionWait;
}

interface ContinuedAnswerArgs {
  agentId: string;
  callId: string;
  answer: AskUserQuestionAnswer;
}

interface QuestionCardsSnapshot {
  owner: SessionActivity;
  revision: number;
  foreground: PendingItem[];
  cards: PendingItem[];
}
/**
 * 按下预读的节奏与边界：延迟发起避开滚动，单条在途/缓存，短期有效。
 * 预读只把一页 `session/page` 结果暂存在内存，不选择会话、不改轨迹与草稿。
 */
const PRESS_PREFETCH_DELAY_MS: number = 80;
const PRESS_PREFETCH_TTL_MS: number = 2000;
const PRESS_PREFETCH_MIN_INTERVAL_MS: number = 160;

/** 按下预读的单条内存暂存；仅在未过期且目标/主机/游标一致时被当前会话页复用。 */
interface HubPressPrefetchEntry {
  sessionId: string;
  hostRevision: number;
  cursor: number;
  generation: number;
  expiresAt: number;
  result: RpcResult | undefined;
  pending: Promise<RpcResult | undefined> | undefined;
}

interface GoalEditRequest {
  objective: string;
  maxGoalRounds?: number;
}

interface GoalVersionRef {
  id: string;
  revision: number;
}

interface CreatedGoalView extends GoalVersionRef {
  objective: string;
  maxGoalRounds: number;
  phase: string;
  activation: string;
}

interface GoalWriteArgs {
  agentId: string;
  ref?: GoalVersionRef;
  request?: GoalEditRequest;
}

interface SessionImageDimensions {
  width: number;
  height: number;
}

/** 仅内存保存的 .52 ImageAttachmentRef 投影；不随摘要序列化到界面。 */
interface SessionImageRef {
  attachmentId: string;
  mediaType: string;
  bytes: number;
  width: number;
  height: number;
  name?: string;
  originalDimensions?: SessionImageDimensions;
}

interface StoredDocumentRef {
  picked?: PickedFile;
  host?: string;
  session?: string;
  imageObject?: boolean;
  hash: string;
  name: string;
  size: number;
}

const SESSION_DOCUMENT_REFS: WeakMap<MessageAttachment, StoredDocumentRef> =
  new WeakMap<MessageAttachment, StoredDocumentRef>();

const SESSION_IMAGE_REFS: WeakMap<MessageAttachment, SessionImageRef> = new WeakMap<MessageAttachment, SessionImageRef>();

/** 手机消息缩略图短时内存缓存：默认完整预览不使用，仅在 thumbnail=true 时生效。 */
const SESSION_IMAGE_CACHE_TTL_MS: number = 30000;
const SESSION_IMAGE_CACHE_MAX_ENTRIES: number = 16;
/** 总字符串上限按 UTF-16 保守估算约 4 MB（2 Mi 字符）。 */
const SESSION_IMAGE_CACHE_MAX_CHARS: number = 2 * 1024 * 1024;

/** 缩略图缓存作用域：主机世代、主机、会话、活动对象与连接任一变化都不得复用。 */
interface SessionImageCacheScope {
  hostRevision: number;
  hostId: string;
  sessionId: string;
  activity: SessionActivity;
  conn: Connection;
}

interface SessionImageCacheEntry {
  uri: string;
  expiresAt: number;
}

interface SessionImagePendingEntry {
  promise: Promise<string>;
}

/** Markdown 正文内联图片只读：单张上限 6 MiB，最多同时合并 4 个不同的在途读取。 */
const MARKDOWN_PICTURE_MAX_BYTES: number = 6 * 1024 * 1024;
const MARKDOWN_PICTURE_MAX_PENDING: number = 4;

interface MarkdownPicturePendingEntry {
  promise: Promise<string>;
}

interface MarkdownDestinationResult {
  dest: string;
  end: number;
}

/** 去掉围栏代码块（保留行结构），块内图片语法不视为真实 Markdown 图片。 */
function markdownFenceStrip(body: string): string[] {
  const lines: string[] = body.split('\n');
  const out: string[] = [];
  let fenceChar: string = '';
  let fenceLen: number = 0;
  for (let i = 0; i < lines.length; i++) {
    let line: string = lines[i];
    if (line.endsWith('\r')) { line = line.substring(0, line.length - 1); }
    let indent: number = 0;
    while (indent < line.length && indent < 3 && line.charAt(indent) === ' ') { indent++; }
    const first: string = line.charAt(indent);
    if (fenceChar.length === 0) {
      if (first === '`' || first === '~') {
        let run: number = 0;
        while (indent + run < line.length && line.charAt(indent + run) === first) { run++; }
        if (run >= 3) {
          fenceChar = first;
          fenceLen = run;
          out.push('');
          continue;
        }
      }
      out.push(line);
    } else {
      let run: number = 0;
      while (indent + run < line.length && line.charAt(indent + run) === fenceChar) { run++; }
      const rest: string = line.substring(indent + run);
      if (first === fenceChar && run >= fenceLen && rest.trim().length === 0) {
        fenceChar = '';
        fenceLen = 0;
      }
      out.push('');
    }
  }
  return out;
}

/** 将行内代码跨度替换为空格，长度与原文一致，避免把示例代码当作图片。 */
function maskMarkdownCodeSpan(line: string): string {
  const chars: string[] = [];
  let i: number = 0;
  while (i < line.length) {
    if (line.charAt(i) !== '`') {
      chars.push(line.charAt(i));
      i++;
      continue;
    }
    let run: number = 1;
    while (i + run < line.length && line.charAt(i + run) === '`') { run++; }
    let j: number = i + run;
    let close: number = -1;
    while (j < line.length) {
      if (line.charAt(j) === '`') {
        let r: number = 1;
        while (j + r < line.length && line.charAt(j + r) === '`') { r++; }
        if (r === run) { close = j; break; }
        j += r;
      } else {
        j++;
      }
    }
    const end: number = close >= 0 ? close + run : i + run;
    while (i < end) { chars.push(' '); i++; }
  }
  return chars.join('');
}

function markdownEscaped(text: string, index: number): boolean {
  let count: number = 0;
  let i: number = index - 1;
  while (i >= 0 && text.charAt(i) === '\\') { count++; i--; }
  return count % 2 === 1;
}

function markdownLabelKey(label: string): string {
  return label.trim().replace(/\s+/g, ' ').toLowerCase();
}

function markdownUnescape(raw: string): string {
  let out: string = '';
  let i: number = 0;
  while (i < raw.length) {
    if (raw.charAt(i) === '\\' && i + 1 < raw.length) {
      const next: string = raw.charAt(i + 1);
      if (/[!"#$%&'()*+,\-.\/:;<=>?@\[\\\]^_`{|}~]/.test(next)) {
        out += next;
        i += 2;
        continue;
      }
    }
    out += raw.charAt(i);
    i++;
  }
  return out;
}

/** 只收集单行引用定义；第一项定义优先，与 CommonMark 一致。 */
function markdownDefinition(line: string, definitions: Map<string, string>): void {
  let i: number = 0;
  while (i < line.length && i < 3 && line.charAt(i) === ' ') { i++; }
  if (line.charAt(i) !== '[' || (i > 0 && line.charAt(i - 1) === '!')) { return; }
  let j: number = i + 1;
  let found: number = -1;
  while (j < line.length) {
    const c: string = line.charAt(j);
    if (c === '\\') { j += 2; continue; }
    if (c === '[') { return; }
    if (c === ']') { found = j; break; }
    j++;
  }
  if (found < 0 || line.charAt(found + 1) !== ':') { return; }
  const key: string = markdownLabelKey(line.substring(i + 1, found));
  if (key.length === 0 || definitions.has(key)) { return; }
  let k: number = found + 2;
  while (k < line.length && (line.charAt(k) === ' ' || line.charAt(k) === '\t')) { k++; }
  if (k >= line.length) { return; }
  let dest: string = '';
  if (line.charAt(k) === '<') {
    let end: number = k + 1;
    while (end < line.length && line.charAt(end) !== '>') {
      if (line.charAt(end) === '\\' && end + 1 < line.length) { end += 2; continue; }
      if (line.charAt(end) === '<') { return; }
      end++;
    }
    if (end >= line.length) { return; }
    dest = line.substring(k + 1, end);
    k = end + 1;
  } else {
    let end: number = k;
    while (end < line.length) {
      const c2: string = line.charAt(end);
      if (c2 === '\\' && end + 1 < line.length) { end += 2; continue; }
      if (c2 === ' ' || c2 === '\t') { break; }
      end++;
    }
    dest = line.substring(k, end);
    k = end;
  }
  if (dest.length === 0) { return; }
  while (k < line.length && (line.charAt(k) === ' ' || line.charAt(k) === '\t')) { k++; }
  if (k < line.length) {
    const opener: string = line.charAt(k);
    let closer: string = '';
    if (opener === '"') { closer = '"'; }
    else if (opener === '\'') { closer = '\''; }
    else if (opener === '(') { closer = ')'; }
    else { return; }
    let titleEnd: number = k + 1;
    while (titleEnd < line.length && line.charAt(titleEnd) !== closer) {
      if (line.charAt(titleEnd) === '\\' && titleEnd + 1 < line.length) { titleEnd += 2; continue; }
      titleEnd++;
    }
    if (titleEnd >= line.length) { return; }
    k = titleEnd + 1;
    while (k < line.length && (line.charAt(k) === ' ' || line.charAt(k) === '\t')) { k++; }
    if (k !== line.length) { return; }
  }
  definitions.set(key, markdownUnescape(dest));
}

/** 解析 ![alt](dest "title") 的目的地与结束位置；畸形语法返回 undefined。 */
function markdownInlineDestination(line: string, open: number, literalSpaces: boolean = false): MarkdownDestinationResult | undefined {
  let i: number = open + 1;
  while (i < line.length && (line.charAt(i) === ' ' || line.charAt(i) === '\t')) { i++; }
  if (i >= line.length) { return undefined; }
  let dest: string = '';
  if (line.charAt(i) === '<') {
    i++;
    let raw: string = '';
    let closed: boolean = false;
    while (i < line.length) {
      const c: string = line.charAt(i);
      if (c === '\\' && i + 1 < line.length) { raw += c; raw += line.charAt(i + 1); i += 2; continue; }
      if (c === '<') { return undefined; }
      if (c === '>') { closed = true; break; }
      raw += c;
      i++;
    }
    if (!closed) { return undefined; }
    dest = markdownUnescape(raw);
    i++;
  } else {
    let depth: number = 0;
    let raw: string = '';
    while (i < line.length) {
      const c: string = line.charAt(i);
      if (c === '\\' && i + 1 < line.length) { raw += c; raw += line.charAt(i + 1); i += 2; continue; }
      if (c === '(') { depth++; raw += c; i++; continue; }
      if (c === ')') {
        if (depth === 0) { break; }
        depth--;
        raw += c;
        i++;
        continue;
      }
      if ((!literalSpaces && c === ' ') || c === '\t') { break; }
      if (c === '<' || c === '>') { return undefined; }
      raw += c;
      i++;
    }
    if (raw.length === 0) { return undefined; }
    dest = markdownUnescape(raw);
  }
  while (i < line.length && (line.charAt(i) === ' ' || line.charAt(i) === '\t')) { i++; }
  if (i >= line.length) { return undefined; }
  if (line.charAt(i) === ')') { return { dest: dest, end: i + 1 }; }
  const opener: string = line.charAt(i);
  let closer: string = '';
  if (opener === '"') { closer = '"'; }
  else if (opener === '\'') { closer = '\''; }
  else if (opener === '(') { closer = ')'; }
  else { return undefined; }
  i++;
  let titleDone: boolean = false;
  while (i < line.length) {
    const c: string = line.charAt(i);
    if (c === '\\' && i + 1 < line.length) { i += 2; continue; }
    if (c === closer) { titleDone = true; i++; break; }
    if (closer === ')' && c === '(') { return undefined; }
    i++;
  }
  if (!titleDone) { return undefined; }
  while (i < line.length && (line.charAt(i) === ' ' || line.charAt(i) === '\t')) { i++; }
  if (i >= line.length || line.charAt(i) !== ')') { return undefined; }
  return { dest: dest, end: i + 1 };
}

function markdownClosingBracket(line: string, open: number): number {
  let depth: number = 1;
  let i: number = open + 1;
  while (i < line.length) {
    const c: string = line.charAt(i);
    if (c === '\\' && i + 1 < line.length) { i += 2; continue; }
    if (c === '[') { depth++; i++; continue; }
    if (c === ']') {
      depth--;
      if (depth === 0) { return i; }
    }
    i++;
  }
  return -1;
}

/** 与手机文件链接一致，只对消息中的目的地解码一次。调用方传入的路径已校验且不再解码。 */
function markdownPictureMatches(dest: string, target: string, root: string): boolean {
  if (!dest || dest.length > 4096 || !root || root === '/') { return false; }
  try {
    let path = decodeURIComponent(dest);
    if (/%[a-f0-9]{2}/i.test(path)) { return false; }
    if (path.startsWith(root + '/')) { path = path.slice(root.length + 1); }
    else if (path.startsWith('./')) { path = path.slice(2); }
    return workspaceRelativePath(path) && path === target;
  } catch (_err) { return false; }
}

function markdownLineHasImage(line: string, target: string, definitions: Map<string, string>, root: string): boolean {
  let i: number = 0;
  while (i < line.length) {
    if (line.charAt(i) !== '!' || markdownEscaped(line, i)) { i++; continue; }
    if (i + 1 >= line.length || line.charAt(i + 1) !== '[') { i++; continue; }
    const close: number = markdownClosingBracket(line, i + 1);
    if (close < 0) { return false; }
    const alt: string = line.substring(i + 2, close);
    const next: string = line.charAt(close + 1);
    if (next === '(') {
      // 标准带标题语法优先；兼容手机端文件链接允许的未编码空格。
      const parsed = markdownInlineDestination(line, close + 1) ?? markdownInlineDestination(line, close + 1, true);
      if (parsed !== undefined) {
        if (markdownPictureMatches(parsed.dest, target, root)) { return true; }
        i = parsed.end;
        continue;
      }
      i++;
      continue;
    }
    if (next === '[') {
      let refEnd: number = close + 2;
      while (refEnd < line.length && line.charAt(refEnd) !== ']') {
        if (line.charAt(refEnd) === '\\' && refEnd + 1 < line.length) { refEnd += 2; continue; }
        if (line.charAt(refEnd) === '[') { break; }
        refEnd++;
      }
      if (refEnd < line.length && line.charAt(refEnd) === ']') {
        const explicit: string = line.substring(close + 2, refEnd);
        const key: string = markdownLabelKey(explicit.length > 0 ? explicit : alt);
        const dest: string | undefined = definitions.get(key);
        if (dest !== undefined && markdownPictureMatches(dest, target, root)) { return true; }
        i = refEnd + 1;
        continue;
      }
      i++;
      continue;
    }
    const shortcutKey: string = markdownLabelKey(alt);
    if (shortcutKey.length > 0) {
      const shortcut: string | undefined = definitions.get(shortcutKey);
      if (shortcut !== undefined && shortcut === target) { return true; }
    }
    i = close + 1;
  }
  return false;
}

/** 只有正文确实出现指向 target 的 Markdown 图片（排除围栏代码、行内代码和转义文本）才返回 true。 */
function markdownBodyHasImage(body: string, target: string, root: string): boolean {
  if (body.length > 262144 || !body.includes('![')) { return false; }
  const lines: string[] = markdownFenceStrip(body);
  const masked: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    masked.push(lines[i].length > 0 ? maskMarkdownCodeSpan(lines[i]) : '');
  }
  const definitions: Map<string, string> = new Map<string, string>();
  for (let i = 0; i < masked.length; i++) {
    markdownDefinition(masked[i], definitions);
  }
  for (let i = 0; i < masked.length; i++) {
    if (masked[i].length <= 32768 && markdownLineHasImage(masked[i], target, definitions, root)) { return true; }
  }
  return false;
}

export class SessionHub {
  private static instance: SessionHub | undefined;

  /** 全局唯一实例（模块级单例 = 进程级单例，见文件头「实现依据」） */
  static shared(): SessionHub {
    if (SessionHub.instance === undefined) {
      SessionHub.instance = new SessionHub();
    }
    return SessionHub.instance;
  }

  private conn: Connection;

  /** 供用户主动打开的终端复用当前连接。 */
  terminalConnection(): Connection {
    return this.conn;
  }

  terminalHostRevision(): number {
    return this.hostRevision;
  }

  private listeners: HubSubscriber[] = [];

  // ── 状态 ──
  private phase: HubPhase = HubPhase.IDLE;

  /**
   * 启动宽限期计时器（docs/330）。
   *
   * 【它解决什么】实测用户反馈「刚进去左下角就提示连接失败，点一下重连才好」。
   * 根因不是连接坏了（`Connection` 的自动重连是**无限持续**的，一次失败必然会被后续重试治愈），
   * 而是**过早显示错误**：`connect()` 的第一次 `authenticate()` / `start()` 失败就直接置
   * `DEGRADED`，界面立刻弹出横幅 —— 而通常几百毫秒后重连就成功了。
   *
   * ⇒ 首次连接（还没 `LIVE` 过）失败时**先留在 `CONNECTING`**，给自动重连一个宽限窗口；
   * 窗口内连上就什么都不显示；窗口过了还没连上才置 `DEGRADED` 并显示原因。
   * 已经 `LIVE` 过再断的情况**不走宽限**（那时用户确实需要知道"掉了"）。
   */
  private graceTimer: number = -1;
  /** 本次运行是否已经 `LIVE` 过（决定宽限是否适用）。 */
  private everLive: boolean = false;
  /**
   * 是否有一次 `connect()` 正在飞（并发闸）。
   *
   * 【为什么不复用 `phase === CONNECTING`】phase 是**给界面看的呈现状态**：
   * 启动宽限期会故意让它停在 CONNECTING 等重连。若并发闸也用它，
   * 就变成"宽限期内新的 token 到来也进不来 connect()"（docs/330 的真实缺陷）。
   * 两件事分开表达 —— 这与 `running` / `unaryReady` 各自独立的做法一致。
   */
  private connecting: boolean = false;
  private connectionEpoch: number = 0;
  /** 启动宽限期（毫秒）。取值理由见 `enterDegradedOrGrace`。 */
  private static readonly STARTUP_GRACE_MS: number = 12000;
  private hostName: string = '';
  private authority: string = '';
  /** 浏览器登录回调应回到的 Host origin（不含路径前缀，如 http://127.0.0.1:3131）。 */
  private accountCallbackOrigin: string = '';
  private sessions: SessionListItem[] = [];
  private pendingList: PendingItem[] = [];
  private trajectoryList: TrajectoryItem[] = [];
  private pendingCompactionSummaries: Map<string, PendingCompactionSummary> | undefined =
    new Map<string, PendingCompactionSummary>();
  /** 已观察到的最近 turn/end 时间；旧页补载时用于把此前遗留的 running 压缩标为 interrupted。 */
  private compactionTurnEndAt: number = -1;
  /** 缺 run-start 的工作流更新暂存；只有在 start 到账后才并入轨迹。 */
  private pendingWorkflows: Map<string, WorkflowInfo> | undefined = new Map<string, WorkflowInfo>();
  /** 最近一次 turn/end 时间，用于区分当前轮次启动的工作流与已转入后台的旧运行。 */
  private workflowTurnBoundaryAt: number = -1;
  /** 最近一次 interrupted/forked turn/end 前的轮次边界，用于补载旧页时判定中断。 */
  private workflowAbandonFrom: number = -1;
  private workflowAbandonAt: number = -1;
  /**
 * `.52 workspace/changes` 摘要短缓存与在途去重（键含主机世代/主机/选中会话/事件坐标）。
 * 压缩临时状态与工具摘要缓存同处会话缓存层，切主机/清理/换会话时必须一并清空。
 */
  private turnChangeSummaries: Map<string, TurnChangeSummary> = new Map<string, TurnChangeSummary>();
  private turnChangePending: Map<string, Promise<TurnChangeSummary | undefined>> =
    new Map<string, Promise<TurnChangeSummary | undefined>>();
  private selectedSessionId: string = '';
  /** 当前选中的是子智能体会话时，追流地址所需的父会话 id 与委派模式（普通会话为空串） */
  private selectedSubagentParentId: string = '';
  private selectedSubagentMode: string = '';
  private running: boolean = false;
  private eventsReady: boolean = false;
  private scheduleListeners: Set<() => void> = new Set<() => void>();

  watchScheduleChanges(listener: () => void): () => void {
    this.scheduleListeners.add(listener);
    return (): void => { this.scheduleListeners.delete(listener); };
  }
  private controlReady: boolean = false;
  /**
   * **一元能力是否可用**——与「事件流是否存活」解耦。
   *
   * 存在理由（真机验证发现的设计缺陷）：原先 `createSession` / `sendPrompt` 用
   * `phase === LIVE` 作为前置条件，而 `phase` 会在 `$events` 流终止时降级为 `DEGRADED`。
   * 于是「事件流死了」连带把**仍然可用**的一元调用也一起禁掉了——
   * 真机上表现为「连上了、列表能拉（`list ok 4 条`）、但点新建会话毫无反应」。
   *
   * 事实是：一元 RPC 走 HTTP，`$events` 走 WebSocket，**两者是独立的载体**，
   * 一条断了不代表另一条不能用。因此这里用一个独立的标志表示
   * 「认证与载体已就绪，一元调用可以尝试」，只在 `disconnect()` 时清除。
   * 至于调用到底成不成，交给调用本身去回答——**预判可用性比尝试更不可靠**。
   */
  private unaryReady: boolean = false;
  private lastError: string = '';
  private traceLines: string[] = [];
  /**
   * 协议旁路日志开关。
   *
   * **默认开启**（有 300 行上限，不构成内存风险）。理由：连接问题是移动端最难复现的一类，
   * 而「连上了但列表是空的」「连上几秒后掉线」这些症状**无法从界面区分原因**——
   * 必须能看到「list ok 4 条」「list fail gateway/...」「events end ...」这类原始轨迹。
   * 首次真机验证就吃了这个亏：错误只存进状态没渲染，导致「列表为空」被误读成
   * 「Host 上没有会话」。D3 §7.8 的旁路日志本就要求可查，这里只是把默认值改成开。
   */
  private traceEnabled: boolean = true;
  private unknownTypes: string[] = [];
  private outboxList: OutboxEntry[] = [];
  private mobileHostId: string = '';
  private hostRevision: number = 0;
  private parkedOutboxes: Map<string, OutboxEntry[]> = new Map<string, OutboxEntry[]>();
  /** 手机壳调用过 bindMobileHost 后才启用按「主机 + 会话」隔离的附件草稿；非手机调用方保持原行为。 */
  private mobileAttachmentScoped: boolean = false;
  /** 按「主机 + 会话」暂存的附件草稿：只含回执与展示信息，不保存 base64。 */
  private parkedAttachments: Map<string, PendingAttachment[]> | undefined = undefined;
  /** 清空草稿时推进的世代，用于丢弃清空前发起、清空后才返回的迟到上传回执。 */
  private attachmentClearStamps: Map<string, number> | undefined = undefined;
  private attachmentClearSeq: number = 0;
  private attachmentRevision: number = 0;

  mobileAttachmentDraftRevision(): number {
    return this.attachmentRevision;
  }
  /** 按下预读仅保留一条内存结果/在途请求，不参与快照，不落盘。 */
  private pressPrefetch: HubPressPrefetchEntry | undefined = undefined;
  private pressPrefetchTimer: number = -1;
  private pressPrefetchGeneration: number = 0;
  private pressPrefetchLastAt: number = -1000000;
  /** 缩略图短时内存缓存与在途合并；仅保存受信 ref 对应的 data URL，不写轨迹、快照、日志或磁盘。 */
  private sessionImageScope: SessionImageCacheScope | undefined = undefined;
  private sessionImageCache: Map<string, SessionImageCacheEntry> = new Map<string, SessionImageCacheEntry>();
  private sessionImageCacheOrder: string[] = [];
  private sessionImageCacheChars: number = 0;
  private sessionImagePending: Map<string, SessionImagePendingEntry> =
    new Map<string, SessionImagePendingEntry>();
  /** Markdown 正文图片只读的短时在途合并；仅保存 data URI，不写轨迹、日志、草稿或磁盘。 */
  private mentionChecks: Map<string, Promise<boolean>> = new Map<string, Promise<boolean>>();
  private confirmedMentions: Set<string> = new Set<string>();
  private markdownPictureActive: number = 0;
  private markdownPictureQueue: Array<() => void> = [];
  private markdownPicturePending: Map<string, MarkdownPicturePendingEntry> =
    new Map<string, MarkdownPicturePendingEntry>();
  /** 每页仅弱引用保存未配对审核回执枚举；不保留消息、反馈或旧页链。 */
  private planPageTokens: WeakMap<SessionPlanPage, PlanPageToken> | undefined = undefined;

  /** 切换手机代理目标时隔离待发文本与回执。相同主机重连保留会话和草稿。 */
  bindMobileHost(id: string): void {
    // 首次设置（含本机空 id）也要开启附件草稿隔离；同主机重连直接返回，保留当前与暂存草稿。
    this.mobileAttachmentScoped = true;
    if (id === this.mobileHostId) {
      return;
    }
    if (this.sessionImageScope !== undefined) { this.invalidateSessionImageCache(); }
    this.markdownPicturePending?.clear();
    this.confirmedMentions?.clear();
    // 只有确有预读/定时器时才清理，保持仅提取 bindMobileHost 的旧检查无需感知预读字段。
    if (this.pressPrefetch !== undefined || this.pressPrefetchTimer >= 0) {
      this.dropPressPrefetch();
    }
    this.hostRevision++;
    this.backgroundJobs?.dispose();
    this.backgroundJobs = undefined;
    if (this.cancelWorkspace !== undefined) { this.stopWorkspaceStream(); }
    this.workspaceRows = [];
    this.workspaceId = '';
    this.workspacePath = '';
    this.workspaceSelectionEpoch++;
    this.archivedIds = [];
    this.pendingArchiveIds = [];
    this.pinnedIds = [];
    this.sessionPinReady = false;
    this.pinRevision = 0;
    this.archiveRevision = 0;
    this.sessionActionWriter = undefined;
    this.readingEpoch = (this.readingEpoch ?? 0) + 1;
    const cancelReading: (() => void) | undefined = this.cancelSessionReading;
    this.cancelSessionReading = undefined;
    if (cancelReading !== undefined) {
      try { cancelReading(); } catch { /* 流已经关闭 */ }
    }
    if (this.readingModel !== undefined) { this.readingModel.reset(); }
    this.sessionReadingWriter = new Map<string, number>();
    this.sessionReadingAttempts = new Map<string, string>();
    this.sessionReadingEnteredId = '';
    this.visibleCompletedTurn = 0;
    this.confirmedTitles = new Map<string, SessionTitleState>();
    this.fileBrowser?.dispose();
    this.fileBrowser = undefined;
    this.models = [];
    this.modelCatalogState = '';
    this.catalogRequest = undefined;
    this.defaultSelection = undefined;
    this.presetReadId++;
    this.presetRows = [];
    this.presetNote = '';
    this.presetHost = -1;
    this.pluginReadId++;
    this.pluginWriteTicket++;
    this.pluginBundles = [];
    this.managedPlugins = [];
    this.pluginNote = '';
    this.pluginBusy = false;
    this.pluginLoaded = false;
    this.pluginPendingBuilds = [];
    this.pluginPendingSpec = '';
    this.pluginPendingName = '';
    this.pluginPendingKind = '';
    this.pluginSyncNote = '';
    this.pluginErrorCode = '';
    this.marketReadId++;
    this.marketIndexes = [];
    this.marketEntries = [];
    this.marketDetail = undefined;
    this.marketDetailName = '';
    this.marketNote = '';
    this.marketBusy = false;
    this.marketProbed = false;
    this.marketAvailable = false;
    this.marketIndexUrl = '';
    this.marketTitle = '';
    this.marketQuery = '';
    this.marketTotal = 0;
    this.marketNextOffset = -1;
    this.marketFetchedAt = 0;
    this.userExtensionsReadId++;
    this.userExtensionsAvailable = false;
    this.userExtensionsLoaded = false;
    this.userExtensionsBusy = false;
    this.userExtensionsNote = '';
    this.userSkills = [];
    this.userCommands = [];
    this.settingsGroups = [];
    this.namespaceStates = [];
    this.retryTargetList = [];
    if (this.outboxList.length > 0) {
      this.parkedOutboxes.set(this.mobileHostId, this.outboxList);
    }
    const previousHost: string = this.mobileHostId;
    const previousSession: string = this.selectedSessionId;
    const knownDrafts: Map<string, PendingAttachment[]> | undefined = this.parkedAttachments;
    const drafts: Map<string, PendingAttachment[]> = knownDrafts !== undefined
      ? knownDrafts : new Map<string, PendingAttachment[]>();
    this.parkedAttachments = drafts;
    if (previousSession.length > 0) {
      const previousKey: string = previousHost.length + ':' + previousHost + ':' + previousSession;
      const currentFiles: PendingAttachment[] | undefined = this.attachmentList;
      if (currentFiles !== undefined && currentFiles.length > 0) {
        drafts.set(previousKey, currentFiles);
      } else {
        drafts.delete(previousKey);
      }
    }
    this.mobileHostId = id;
    this.outboxList = this.parkedOutboxes.get(id) ?? [];
    this.parkedOutboxes.delete(id);
    this.stopRunWatch();
    this.followEpoch++;
    this.liveAssistant?.reset('');
    this.historyLoading = false;
    this.historyWindow = undefined;
    this.selectedSessionId = '';
    this.selectedSubagentParentId = '';
    this.selectedSubagentMode = '';
    this.sessions = [];
    this.commands = [];
    this.commandsFor = '';
    this.references = [];
    this.referencesFor = '';
    this.mobileReferenceTicket++;
    this.goalNote = '';
    this.trajectoryList = [];
    if (this.pendingCompactionSummaries !== undefined) { this.pendingCompactionSummaries.clear(); }
    this.compactionTurnEndAt = -1;
    if (this.pendingWorkflows !== undefined) { this.pendingWorkflows.clear(); }
    this.workflowTurnBoundaryAt = -1;
    this.workflowAbandonFrom = -1;
    this.workflowAbandonAt = -1;
    if (this.waterfallEventIds?.size) {
      this.clearWaterfalls();
    } else {
      this.pendingList = [];
    }
    this.attachmentList = [];
    this.activity = new SessionActivity(this.projectQueueAttachment);
    this.jobs = [];
    this.running = false;
    this.turnSettling = false;
    this.notify();
  }
  private models: ModelOption[] = [];
  private modelCatalogState: string = '';
  private defaultSelection: ModelSelection | undefined = undefined;
  private catalogRequest: Object | undefined = undefined;
  private plugins: PluginItem[] = [];
  private pluginBundles: ManagedBundleRow[] = [];
  private managedPlugins: ManagedPluginRow[] = [];
  private pluginNote: string = '';
  private pluginBusy: boolean = false;
  private pluginLoaded: boolean = false;
  private pluginPendingBuilds: string[] = [];
  private pluginPendingSpec: string = '';
  private pluginPendingName: string = '';
  private pluginPendingKind: string = '';
  private pluginSyncNote: string = '';
  private pluginErrorCode: string = '';
  private pluginReadId: number = 0;
  private pluginWriteTicket: number = 0;
  private marketIndexes: MarketIndexRow[] = [];
  private marketEntries: MarketEntryRow[] = [];
  private marketDetail: MarketDetail | undefined = undefined;
  private marketDetailName: string = '';
  private marketNote: string = '';
  private marketBusy: boolean = false;
  private marketProbed: boolean = false;
  private marketAvailable: boolean = false;
  private marketIndexUrl: string = '';
  private marketTitle: string = '';
  private marketQuery: string = '';
  private marketTotal: number = 0;
  private marketNextOffset: number = -1;
  private marketFetchedAt: number = 0;
  private marketReadId: number = 0;
  private userExtensionsAvailable: boolean = false;
  private userExtensionsLoaded: boolean = false;
  private userExtensionsBusy: boolean = false;
  private userExtensionsNote: string = '';
  private userSkills: UserSkillRow[] = [];
  private userCommands: UserCommandRow[] = [];
  private userExtensionsReadId: number = 0;
  private credentials: CredentialItem[] = [];
  /**
   * Host 设置分组（来自 `settings/describe`，已按命名空间分组）。
   *
   * 与 `credentials` 共享同一次 `settings/describe` 调用：一次 RPC 同时喂两个页面，
   * 而不是为了「干净」再拉一次。
   */
  private settingsGroups: SettingGroup[] = [];
  private settingsReadId: number = 0;
  private appliedSettingsReadId: number = 0;
  private presetReadId: number = 0;
  /**
   * 每个 Host 设置命名空间的写状态（**并发令牌 `revision` 的唯一副本**）。
   *
   * 为什么不能放进 `SettingItem`：revision 属于命名空间而不属于某个字段。
   * 存多份副本必然不同步——改完 A 字段后改 B 字段会带着过期 revision，恒被 Host 拒绝。
   */
  private namespaceStates: SettingsNamespaceState[] = [];
  /** 模型提供方重试策略投影（来自 settings/describe）；只属于当前主机，切换主机清空。 */
  private retryTargetList: RetryTarget[] = [];
  /** 已应用 describe 的次数（只增不减；用于写后确认回读确实刷新） */
  private settingsAppliedCount: number = 0;
  /** pi-ai 路由视图（来自 `settings/describe` 的 `llm-pi-ai` 命名空间） */
  private piAiViews: PiAiProviderView[] = [];
  /** pi-ai 可声明协议（同上命名空间 schema 的 `api` union） */
  private piAiProtocolList: string[] = [];
  /** pi-ai 模型可声明的推理档位（同上命名空间 schema 的 `models[].reasoningEfforts`） */
  private piAiReasoningLevelList: string[] = [];
  /** 子智能体模型策略（同上 `settings/describe` 的 `subagent-model-selection-settings` 命名空间） */
  private subagentPolicyState: SubagentPolicyView = { enabled: false, allowedModels: [], defaultModel: undefined };
  /** 网页搜索与获取设置（同上 `settings/describe` 的三个网页命名空间） */
  private webSettingsState: WebSettingsView = projectWebSettings(undefined, undefined, undefined);
  /** `settings/describe` 的顶层 `writable`（Host 是否整体接受写） */
  private describeWritable: boolean = false;
  /** 从 `settings/describe` 取到的凭据引用（`credentials/describe` 的入参） */
  private credentialRefs: CredentialRefInfo[] = [];
  /**
   * 宿主报告的**权限组合**（E124）：`currentValue` 是当前访问模式，`options` 是可选集合。
   *
   * 【用途与边界】只用于**如实显示**"当前是什么模式"。切换需要 `dsh-permission-presets`，
   * 它在端侧因依赖 shell 服务无法启用（E116），所以界面上不给可切换的假档位。
   */
  private permissionsCurrent: string = '';
  private permissionsOptions: string[] = [];
  private permissionCatalog: PermissionCatalog = emptyPermissionCatalog();
  private permissionSettings: PermissionSettingsState = {
    present: false,
    revision: 0,
    writable: false,
    defaultPreset: ''
  };
  private permissionError: string = '';
  private permissionSaving: boolean = false;
  /** 队列只投影文件元数据，不能获得本地文档权限。 */
  private readonly projectQueueAttachment = (kind: string, block: Object): MessageAttachment =>
    messageAttachment(kind, block, false);
  /** 预设、统计和排队项的生命周期均限于当前主机和会话。 */
  private activity: SessionActivity = new SessionActivity(this.projectQueueAttachment);
  private controlEpoch: number = 0;
  /**
   * 工作区**注册表**行（E132）：来自 `workspace/follow` 的基线/增量。
   *
   * 【与 `sessions` 派生的工作区列表有何不同】派生列表只有路径（由会话 `cwd` 归并），
   * 注册表行带 **`workspaceId`** —— 删除与归档都要用它，所以两者并存、用途不同。
   */
  private workspaceRows: WorkspaceRow[] = [];
  /** 注册表全局的**归档集合**（`workspace/follow` 基线与 `workspace/archiveSession` 回复都给） */
  private archivedIds: string[] = [];
  /** 已发起但尚未收到回执的归档目标；发包前保守拒绝，失败回执后解除，绝不自动取消归档。 */
  private pendingArchiveIds: string[] = [];
  private pinnedIds: string[] = [];
  private sessionPinReady: boolean = false;
  private pinRevision: number = 0;
  private archiveRevision: number = 0;
  private sessionActionWriter: Object | undefined = undefined;
  private confirmedTitles: Map<string, SessionTitleState> = new Map<string, SessionTitleState>();
  private cancelWorkspace: (() => void) | undefined = undefined;
  private workspaceEpoch: number = 0;
  /** 会话已读状态流（与 workspace/follow 同生命周期）；不进连接主路径。 */
  private readingModel: SessionReadingModel | undefined = new SessionReadingModel();
  private readingEpoch: number = 0;
  private readingSerial: number = 0;
  private cancelSessionReading: (() => void) | undefined = undefined;
  private sessionReadingWriter: Map<string, number> = new Map<string, number>();
  private sessionReadingAttempts: Map<string, string> = new Map<string, string>();
  private sessionReadingEnteredId: string = '';
  private visibleCompletedTurn: number = 0;
  /** 工作区选择世代：切换主机、清除选择或发起新的注册时递增，丢弃迟到的注册回包。 */
  private workspaceSelectionEpoch: number = 0;
  /** 技能清单（E135：来自 `skills/list`；失败或形状未知时为空 + 一条诊断记录） */
  private skillRows: SkillRow[] = [];
  /** 技能清单的读取结论（面向界面的一句话，空串=未读/正常） */
  private skillNote: string = '';
  /** 手机按需技能目录：仅按「主机世代 + 手机主机 + 会话」短缓存与合并在途请求，不写设置页快照 */
  private mobileSkillCacheKey: string = '';
  private mobileSkillCacheRows: SkillRow[] = [];
  private mobileSkillCacheAt: number = 0;
  private mobileSkillPending: Map<string, Promise<SkillRow[]>> = new Map<string, Promise<SkillRow[]>>();
  /** Agent 预设名单（E159）与其读取结论；仅对读取时的 hostRevision 有效 */
  private presetRows: AgentPresetRow[] = [];
  private presetNote: string = '';
  private presetHost: number = -1;
  /** 提供方目录（E179）：已注册路由 + 可配置提供方 ⇒ 「可添加」的来源 */
  private providerCatalog: string[] = [];
  private providerCatalogNote: string = '';
  /**
   * 建会话时使用的**默认工作区**（E98）。
   *
   * 【为什么需要它】真机上建出来的会话 `cwd` 是 `/`（宿主进程的工作目录继承自应用进程），
   * 于是打开会话时 `session/follow` 抛 `gateway/internal …reading 'kind'`（用户看到
   * 「轨迹流失败」），`workspaceFiles/list` 也必然失败。入口脚本会把沙箱里的可写目录
   * 写进 `host-ready.json`，由页面注入到这里；**空串表示不传 `cwd`**（回到 Host 默认行为），
   * 绝不猜一个路径。
   */
  private defaultWorkspace: string = '';
  /** 已注册的工作区 id / 路径（E98；空串 = 尚未注册） */
  private workspaceId: string = '';
  private workspacePath: string = '';
  /** 斜杠命令目录（来自 `commands/list`，按当前会话的 agentId） */
  private commands: CommandCandidate[] = [];
  /** 命令目录是为哪个会话拉的（切会话后必须重拉，否则命令集是别人的） */
  private commandsFor: string = '';
  /** `@` 引用候选（来自 `fileReferences/list` + `sessionReferenceResolver/candidates`） */
  private references: ReferenceCandidate[] = [];
  /** 引用候选对应的查询串（回包只对得上这个查询，用于丢弃过期回包） */
  private referencesFor: string = '';
  /** 手机端按需引用候选的递增票号：只接受最后一次请求的回包。 */
  private mobileReferenceTicket: number = 0;
  private fileBrowser: WorkspaceFileBrowser | undefined = undefined;
  private readonly emptyFileTree: FileNode[] = [];
  /** 目标与计划的值由 SessionActivity 按会话及投影序号维护。 */
  private goalNote: string = '';
  /** 每次 CONNECTED 递增；旧连接的读写回包不得覆盖新连接或新目标。 */
  private goalConnection: number = 0;
  /** 消息级反馈（E253：`messageFeedback/list`；按 messageId 查） */
  private feedbackRows: FeedbackRow[] = [];
  private feedbackFor: string = '';
  private feedbackOwner: SessionActivity | undefined = undefined;
  private sessionFeedbackWriting: boolean = false;
  private feedbackWriter: SessionActivity | undefined = undefined;
  private feedbackHost: number = -1;
  private feedbackRevision: number = 0;
  private feedbackRatings: Map<string, string> = new Map<string, string>();
  /** 待发附件仅含回执与展示信息，选取快照不进入 HubSnapshot。 */
  private attachmentList: PendingAttachment[] = [];
  // A receipt is only useful for sending. Keep the verified local file reference
  // separate from snapshots and let it expire with its exact draft item.
  private readonly pendingDocumentRefs: WeakMap<PendingAttachment, StoredDocumentRef> =
    new WeakMap<PendingAttachment, StoredDocumentRef>();
  /**
   * 本会话的后台任务注册表（`JOBS` 控制帧 / `BASELINE` 帧里的 `jobs`）。
   *
   * 【为什么是"整份替换"】JOBS 帧给的是**当前注册表的全量**（与队列帧同理），
   * 按 id 做增量合并会引入"哪条被删了"的推断——而帧里根本没表达删除，只有新列表本身。
   */
  private jobs: SessionJob[] = [];
  /** 仅在手机端消息页显式观察时启动。桌面和旧主机保留原有控制帧。 */
  private backgroundJobs: BackgroundJobs | undefined = undefined;
  /** 通知发布钩子（由 `EntryAbility` 注入；未注入时一切照常，只是不发通知） */
  private notifyHooks?: NotifyHooks;
  /** 一元读回历史的兜底轮询计时器（-1 = 未启用） */
  private pageTimer: number = -1;
  /** 运行中兜底轮询（-1 = 未启用）：事件流漏掉 turn/end / 工具结果时靠 session/page 补齐 */
  private runWatchTimer: number = -1;
  /** 当前轮次用户提示词（用于确认 session/page 已包含本轮记录） */
  private runAnchor: string = '';
  /** 开跑前最后一条可见条目的 id（避免把上一轮遗留的最终回答误判为本轮已完成） */
  private runBaselineId: string = '';
  /** turn/end 已到但页面投影可能还差一拍：保持补齐轮询直到最终回答落盘 */
  private turnSettling: boolean = false;
  private runWatchTicks: number = 0;
  /** 运行态世代：轮次启动、结束或停止后递增，迟到回执不得覆盖当前轮次。 */
  private runGeneration: number = 0;

  /** waterfall 待答项：eventId → 呈现项 id（应答时必须原样带回 eventId） */
  private waterfallEventIds: Map<string, string> = new Map();
  private questionSerial: number = 0;
  private questionDeliveries: WeakMap<PendingItem, WaterfallDelivery> = new WeakMap<PendingItem, WaterfallDelivery>();
  private questionCardsSnapshot?: QuestionCardsSnapshot;
  private approvalSequence: number = 0;
  private approvalDeliveries: WeakMap<PendingItem, WaterfallDelivery> = new WeakMap<PendingItem, WaterfallDelivery>();
  private queueWriter: SessionActivity | undefined = undefined;
  /**
   * 逻辑流的取消闭包（`Connection.openStream` 的返回值）。
   *
   * 用闭包而不是记 streamId：流的生命周期由连接层拥有，上层不该知道 streamId 的形态，
   * 也不该能凭一个陈旧 id 去取消一条已经属于别人的流。闭包天然「只能取消自己开的那条」。
   */
  private followCancel: (() => void) | undefined;
  /**
   * 轨迹流的**世代 + 序号连续性**（2026-11-29，P0-2）。
   *
   * 【要解决什么】`session/follow` 的契约是「每世代先发 snapshot，再发严格递增 seq 的 event」。
   * 原实现只按 `ev-${seq}` 生成条目 id 做去重，**不做连续性判断**：
   * 一旦中间丢了一帧（载体抖动、mux 换世代），轨迹会静默缺一段，用户看到的是
   * "回答跳到一半"，而日志里没有任何异常。
   *
   * 【判据】三个计数器，各自回答一个问题：
   *   - `followEpoch`：重开一次流就 +1，用来丢弃**上一世代**迟到帧（否则旧帧会把新轨迹写脏）；
   *   - `followLastSeq`：本世代已接受的最大 seq，`seq <= last` 视为重复（幂等丢弃），
   *     `seq > last + 1` 视为**断层**（要求重新快照）；
   *   - `followResyncs`：断层次数上限，防止对端持续坏帧时把"重新快照"变成死循环。
   */
  private followEpoch: number = 0;
  private liveAssistant: LiveAssistant = new LiveAssistant();
  private followLastSeq: number = -1;
  private followAwaitingSnapshot: boolean = true;
  private followResyncs: number = 0;
  private historyLoading: boolean = false;
  private historyTimer: number = -1;
  private historyPageRequest: number = 0;
  private historyWindow: HubHistoryWindow | undefined = undefined;
  /** 最近一次 sendPrompt 是否因离线进了待发队列（供 UI 决定是否清空草稿）。 */
  private promptQueuedOffline: boolean = false;
  private controlCancel: (() => void) | undefined;
  /**
   * 控制流的有界重连（2026-11-10）。
   *
   * 【要解决什么】`openControlStream` 的 onError/onEnd 只清 cancel、记一行日志、通知一次，
   * 之后**不再重开**。这条流是 jobs / queues 的唯一实时来源 ⇒ 流一断，界面上的
   * running 与排队就停在最后一帧：计时继续走，但状态永远不再更新。
   * 【为什么必须有上限】这不是"断了就立刻无限重连"的场合：宿主被挂起 / 网关拒绝时
   * 无限重连只会刷日志。1s → 3s → 8s 三次，拿到 BASELINE 即清零。
   */
  private controlRetryTimer: number = -1;
  private controlRetries: number = 0;
  private lastRefreshAt: number = 0;
  private refreshTimer: number = -1;
  /** 设置刷新自己的节流状态（与列表刷新分开，理由见 `scheduleSettingsRefresh`） */
  private lastSettingsRefreshAt: number = 0;
  private settingsRefreshTimer: number = -1;

  private constructor() {
    this.conn = new Connection({ surface: SURFACE });
    // 【订阅必须只做一次，放在构造里】此前它写在 `connect()` 开头，
    // 而 `connect()` 会被**每次自动重连与手动重连**调用，于是每重连一次就多一个
    // 监听者：同一份降级事件被处理 N 次（N = 重连次数）。这类泄漏不会报错，
    // 只会让日志与状态更新随运行时长越来越重，属于最难在测试里发现的一类。
    this.conn.onStateChange((state: ConnectionState, detail: string) => {
      this.handleConnectionState(state, detail);
    });
  }

  // ───────────────────────── 生命周期 ─────────────────────────

  /** 配置目标 Host。返回规范化后的配置摘要（供 UI 显示 authority）。 */
  configure(address: string, name?: string): boolean {
    const cfg = this.conn.configure(address, name);
    if (cfg === undefined) {
      this.lastError = '地址无法解析：请检查形如 http://主机:端口 的写法';
      this.notify();
      return false;
    }
    this.hostName = cfg.name;
    this.authority = cfg.authority;
    this.accountCallbackOrigin = `${cfg.scheme}://${cfg.authority}`;
    this.lastError = '';
    this.notify();
    return true;
  }

  /**
   * 建立连接并按顺序打开各条流。
   *
   * 顺序有意义：先认证（拿 cookie）→ 再起 `$events`（证明网关事件源可用）
   * → 再开控制流 → 最后拉一次会话列表。
   * 任一步失败都进入 DEGRADED 而不是抛错：移动端网络随时可能不可用，
   * 降级可读比崩溃重要（D3 §4「每处失败都有建议」）。
   */
  /**
   * 连接失败时的**分流**：首次连接先进宽限期，其余情况立即降级（docs/330）。
   *
   * 【为什么宽限是 12 秒】三条实测依据：
   *   · Host 冷启动到 `BOOT_65_AUTH_URL` 实测 **+6846ms**（PC 日志），首解包时更久；
   *   · Web 侧的首个请求与 Host 就绪之间有近 1 秒的天然错位；
   *   · `Connection` 的重连退避从秒级起、持续递增，12 秒内必然已试过数次。
   * 取 12 秒 ≈ "足够的自愈窗口" 又不会让用户对着空白等太久。
   *
   * 【为什么 `everLive` 为真时**不走**宽限】那时数据已经在屏上，用户需要知道"掉线了"；
   * 宽限只用于"从没连上过的首次启动"这一种场景 —— 也就是用户看到的那条
   * 「刚进去就提示连接失败」。
   */
  private enterDegradedOrGrace(message: string): void {
    if (this.everLive) {
      this.phase = HubPhase.DEGRADED;
      this.lastError = message;
      this.notify();
      return;
    }
    if (this.graceTimer !== -1) {
      /* 已在宽限窗口内：继续等自动重连，不刷屏也不提前报错 */
      this.record(`grace 内再次失败（继续等待）：${message}`);
      return;
    }
    this.record(`首次连接失败，进入 ${SessionHub.STARTUP_GRACE_MS}ms 宽限：${message}`);
    /*
     * 先记下原因但不改 phase（仍是 CONNECTING）：界面上"连接中"是诚实的，
     * 而"连接失败 + 需要点重连"在这种可自愈的时刻是**误导**。
     */
    this.lastError = message;
    this.graceTimer = setTimeout(() => {
      this.graceTimer = -1;
      if (this.phase === HubPhase.LIVE) {
        return;
      }
      /* 宽限用完仍未连上：这时才把它当成真失败展示给用户 */
      this.phase = HubPhase.DEGRADED;
      this.notify();
    }, SessionHub.STARTUP_GRACE_MS);
    this.notify();
  }

  /** 连上后清掉宽限计时器（否则它会在 12 秒后把 LIVE 又翻回 DEGRADED）。 */
  private clearGrace(): void {
    if (this.graceTimer !== -1) {
      clearTimeout(this.graceTimer);
      this.graceTimer = -1;
    }
  }

  async connect(onAuthFailure?: (transport: boolean) => void): Promise<boolean> {
    /*
     * ⚠️ 2026-10-31 第三次修（docs/331）：这里**不能再**因 `phase === CONNECTING` 早退。
     *
     * 上一版（docs/330）加了启动宽限：首次连接失败时**故意把 phase 留在 CONNECTING**
     * 等自动重连。但 `connect()` 第一行的旧早退判据是「CONNECTING ⇒ 直接返回 false」，
     * 于是宽限期虽然"在等"，**新的 token 到达后根本进不来** ——
     * 最终必然在 12 秒后降级，用户看到的就是「进去提示连接异常，点一下才好」。
     * 而"点一下"之所以有效，是因为手动重连会先 `disconnect()` 把 phase 清成 IDLE。
     *
     * 正确判据只有一条：**已经 LIVE 就不再重连**；CONNECTING 只用于防止"同一时刻两次并发连接"，
     * 由 `connecting` 这个独立标志表达（而不是借用 phase —— phase 是给界面看的呈现状态，
     * 它不该同时承担并发控制）。
     */
    if (this.phase === HubPhase.LIVE) {
      return true;
    }
    if (this.connecting) {
      return false;
    }
    this.connecting = true;
    // 【连接状态订阅已在构造函数里做过一次】这里**不再重复订阅**：
    // 重复订阅会让同一次降级被处理多次，且随重连次数累积。
    this.phase = HubPhase.CONNECTING;
    this.lastError = '';
    this.notify();

    const eventHost: number = this.hostRevision;
    const epoch = ++this.connectionEpoch;
    const current = (): boolean => epoch === this.connectionEpoch && eventHost === this.hostRevision;
    const auth = await this.conn.authenticate();
    if (!current()) { return false; }
    if (!auth.ok) {
      this.connecting = false;
      if (onAuthFailure !== undefined) {
        onAuthFailure(auth.transportFailure === true);
      }
      this.enterDegradedOrGrace(
        authAdvice(auth.status, auth.reason === undefined ? '未提供原因' : auth.reason));
      return false;
    }

    // The transport can finish its own backoff after start() returns false.
    // Use the same initialization path once, without resending an accepted prompt.
    let awaitingRecovery = false;
    const activate = async (): Promise<void> => {
      this.openControlStream();
      // E132：工作区注册表变更流——删除与归档都以它的 id 为键
      this.openWorkspaceStream();
      this.openSessionReadingStream();
      this.clearGrace();
      this.connecting = false;
      this.everLive = true;
      this.phase = HubPhase.LIVE;
      // 认证与载体已就绪：一元能力从此可用，且**不随事件流的生死变化**
      this.unaryReady = true;
      this.notify();
      await this.refreshSessions();
      if (!current()) { return; }
      // 静态事实（模型目录 / 插件清单）随后拉一次：无参只读，失败不影响连接
      await this.loadStaticFacts();
      if (current()) { this.flushOutbox(); }
    };
    const sink: EventSink = {
      onReady: (facts: HostFacts) => {
        if (!current()) { return; }
        // 重新订阅后，仍待处理的请求由网关重新投递，旧卡不能用本次 clientId 应答。
        this.clearWaterfalls();
        this.eventsReady = true;
        if (awaitingRecovery) {
          awaitingRecovery = false;
          this.lastError = '';
          activate().catch((_err: Object): void => {});
        } else if (this.unaryReady && this.phase === HubPhase.DEGRADED) {
          this.phase = HubPhase.LIVE;
          this.lastError = '';
        }
        this.scheduleListeners?.forEach(listener => { listener(); });
        this.record(`events ready clientId=${facts.clientId.substring(0, 8)} home=${facts.home}`);
        this.notify();
      },
      onEvent: (event: Object) => {
        if (!current()) { return; }
        this.handleForwardedEvent(event);
      },
      onEnd: (error?: string) => {
        if (!current()) { return; }
        this.eventsReady = false;
        this.releaseQuestionWaits();
        if (error !== undefined && error.length > 0) {
          this.lastError = `事件流终止：${error}`;
          this.record(`events end ${error}`);
        }
        this.phase = this.phase === HubPhase.LIVE ? HubPhase.DEGRADED : this.phase;
        this.notify();
      }
    };

    const started = await this.conn.start(sink);
    if (!current()) { return false; }
    if (!started) {
      awaitingRecovery = true;
      this.connecting = false;
      this.enterDegradedOrGrace(
        this.conn.getLastError() ?? '连接未建立：请检查 Host 是否在运行、令牌是否有效');
      return false;
    }

    await activate();
    return current();
  }

  /**
   * 把底层的连接状态映射到中枢阶段。
   *
   * 【为什么映射而不是照抄】中枢的阶段是**呈现契约**（IDLE/CONNECTING/LIVE/DEGRADED），
   * 底层的状态是**载体事实**（idle/connecting/connected/disconnected）。
   * 两者不是一回事：底层 `CONNECTING` 在中枢看来是「降级（可读但实时性损失）」
   * 而不是「正在首次连接」——因为此时界面上的数据仍在、只是可能不新。
   * 直接把枚举抄过来会让界面把「重连中」显示成「首次连接中」，误导用户以为
   * 自己从没连上过。
   */
  private handleConnectionState(state: ConnectionState, detail: string): void {
    if (state === ConnectionState.CONNECTED) {
      /*
       * 载体恢复 ⇒ 此后任何断线都该让用户知道（不再走启动宽限）。
       * 这里同时清掉宽限计时器：否则它会在窗口到点时把已经 LIVE 的界面翻成 DEGRADED。
       */
      this.everLive = true;
      this.clearGrace();
      this.record('connection connected');
      // Every CONNECTED is a new Host connection: replies from the previous
      // connection must not overwrite this connection's activation or goal.
      this.goalConnection = (this.goalConnection ?? 0) + 1;
      this.activity.goalReadId++;
      if (this.unaryReady && this.fileBrowser?.scope === this.selectedSessionId) {
        this.fileBrowser?.resumeDirectoryWatches();
      }
      if (this.backgroundJobs !== undefined && this.unaryReady) {
        this.watchBackgroundJobs(this.selectedSessionId, true);
      }
      /**
       * 【必须在载体恢复后重新开流】这里曾经直接 `return`，于是**一次断线之后
       * `session/follow` 永远不会再被打开**：轨迹停在断开那一刻的内容上，
       * 用户看到的是「消息发出去了、对方永远不回」——而 Host 其实早就把这一轮算完了、
       * 结果就在它自己的日志里（实测：无订阅时 Host 仍会跑完整轮，
       * 迟到的 follow 快照里能读到 `assistant/message`）。
       * 在"约 5 秒必断"的设备上，这条缺陷会让应用**看起来完全不能执行任务**。
       */
      this.refreshSessions();
      if (this.selectedSessionId.length > 0) {
        // Activation belongs to the Host process. A new connection may point
        // at a restarted Host with the same durable goal ID and revision.
        // The handshake may emit CONNECTED before unaryReady is set; clear the
        // old activation now and let notify confirm it once activation is ready.
        if (this.activity.goalPhase === 'active' && this.activity.goalId) {
          this.activity.goalActivation = '';
          this.activity.goalActivationNeeded = true;
          // notify coalesces the read and defers it while a goal write is in flight.
          this.notify();
        }
        // `selectSession` 的守卫已放宽为「同会话但流已断 ⇒ 重开」，因此这里可以安全复用
        this.reopenSelectedFollow();
      }
      return;
    }
    if (state === ConnectionState.DISCONNECTED) {
      /*
       * 【首次启动的主路径在这里，不在 connect() 的返回值里】
       * 载体在握手阶段就断开时，`Connection` 是通过这个状态回调通知的 ——
       * 原实现无条件置 DEGRADED，于是"刚进去就弹连接失败"。
       * 现在同样过 `enterDegradedOrGrace`：没 LIVE 过就先等自动重连。
       */
      this.record(`connection disconnected: ${detail}`);
      this.enterDegradedOrGrace(this.lastError.length === 0 ? detail : this.lastError);
      return;
    }
    if (state === ConnectionState.CONNECTING && this.phase === HubPhase.LIVE) {
      // 从 LIVE 退回 CONNECTING：载体失效、正在重连 —— 中枢据此显示「降级」
      this.phase = HubPhase.DEGRADED;
      this.eventsReady = false;
      this.record(`connection degraded: ${detail}`);
      this.notify();
    }
  }

  /**
   * 手动重连（D3 §4「已断连」横幅的必需动作）。
   *
   * 【为什么自动重连之外还必须有它】自动重试的档位表**有终点**：
   * 走到「重试已耗尽」就是终态，此后不再有任何自动尝试。
   * 而问题往往只是 Host 刚重启、网络刚恢复——此时用户唯一的动作竟只能是
   * **重启应用**，这显然不合规范，也不合直觉。
   *
   * 【为什么先 `disconnect()` 而不是直接 `connect()`】`connect()` 在
   * `CONNECTING` 时会早退（避免并发连接），而「重试耗尽」后底层可能还留着
   * 半死的 socket 与探活计时器。先显式停干净再重来，重连路径只有一条，
   * 不会出现「旧的探活计时器把新连接判死」这种交叉。
   */
  async reconnect(): Promise<boolean> {
    this.record('手动重连');
    await this.disconnect();
    return await this.connect();
  }

  /** 断开并释放所有流（仅一个窗口会调用；其他窗口只订阅快照） */
  async disconnect(): Promise<void> {
    this.connectionEpoch++;
    this.clearGrace();
    this.backgroundJobs?.dispose();
    this.backgroundJobs = undefined;
    this.fileBrowser?.dispose();
    this.fileBrowser = undefined;
    this.appliedSettingsReadId = ++this.settingsReadId;
    this.presetReadId++;
    this.presetRows = [];
    this.presetNote = '';
    this.presetHost = -1;
    this.pluginReadId++;
    this.pluginWriteTicket++;
    this.pluginBundles = [];
    this.managedPlugins = [];
    this.pluginNote = '';
    this.pluginBusy = false;
    this.pluginLoaded = false;
    this.pluginPendingBuilds = [];
    this.pluginPendingSpec = '';
    this.pluginPendingName = '';
    this.pluginPendingKind = '';
    this.pluginSyncNote = '';
    this.pluginErrorCode = '';
    this.marketReadId++;
    this.marketIndexes = [];
    this.marketEntries = [];
    this.marketDetail = undefined;
    this.marketDetailName = '';
    this.marketNote = '';
    this.marketBusy = false;
    this.marketProbed = false;
    this.marketAvailable = false;
    this.marketIndexUrl = '';
    this.marketTitle = '';
    this.marketQuery = '';
    this.marketTotal = 0;
    this.marketNextOffset = -1;
    this.marketFetchedAt = 0;
    this.userExtensionsReadId++;
    this.userExtensionsAvailable = false;
    this.userExtensionsLoaded = false;
    this.userExtensionsBusy = false;
    this.userExtensionsNote = '';
    this.userSkills = [];
    this.userCommands = [];
    this.dropPressPrefetch();
    if (this.sessionImageScope !== undefined) { this.invalidateSessionImageCache(); }
    this.markdownPicturePending?.clear();
    this.confirmedMentions?.clear();
    this.cancelFollow();
    this.cancelControl();
    this.stopWorkspaceStream();
    this.stopSessionReadingStream();
    this.controlRetries = 0;
    await this.conn.stop();
    this.connecting = false;
    this.phase = HubPhase.IDLE;
    this.eventsReady = false;
    this.controlReady = false;
    this.unaryReady = false;
    this.record('connection stopped');
    this.notify();
  }

  private cancelFollow(): void {
    // 先让旧流及其并发 page 失效，取消可能同步触发 onEnd。
    this.followEpoch++;
    this.liveAssistant?.reset('');
    if (this.historyWindow !== undefined) {
      this.historyWindow.loading = false;
    }
    this.finishHistoryLoading();
    const cancel: (() => void) | undefined = this.followCancel;
    this.followCancel = undefined;
    if (cancel !== undefined) {
      cancel();
    }
    // 取消之后若仍选中着会话，一元兜底应当接管（否则切会话会留下一个空白的会话页）
    this.ensurePageFallback();
  }

  private cancelControl(): void {
    this.controlEpoch++;
    const cancel: (() => void) | undefined = this.controlCancel;
    this.controlCancel = undefined;
    if (cancel !== undefined) {
      cancel();
    }
    if (this.controlRetryTimer >= 0) {
      clearTimeout(this.controlRetryTimer);
      this.controlRetryTimer = -1;
    }
  }

  /** 控制流断开后的有界重连（见 controlRetryTimer 的说明）。 */
  private scheduleControlRetry(reason: string): void {
    if (this.controlRetryTimer >= 0 || this.phase === HubPhase.IDLE) {
      return;
    }
    if (this.controlRetries >= 3) {
      this.record(`control 重连已放弃（${reason}）`);
      return;
    }
    const delay: number = this.controlRetries === 0 ? 1000 : (this.controlRetries === 1 ? 3000 : 8000);
    this.controlRetries += 1;
    this.controlRetryTimer = setTimeout((): void => {
      this.controlRetryTimer = -1;
      if (this.phase === HubPhase.IDLE) {
        return;
      }
      this.record(`control 重连 #${this.controlRetries}（${reason}）`);
      this.openControlStream();
    }, delay);
  }

  // ───────────────────────── 订阅 ─────────────────────────

  subscribe(listener: HubSubscriber): void {
    this.listeners.push(listener);
    listener(this.snapshot());
  }

  /** 订阅当前助手实时预览（仅手机端使用），立即回调当前值，返回取消订阅闭包。 */
  watchLiveAssistant(listener: (view: LiveAssistantView | undefined) => void): () => void {
    const unsubscribe: () => void = this.liveAssistant.watch(listener);
    return unsubscribe;
  }

  unsubscribe(listener: HubSubscriber): void {
    const next: HubSubscriber[] = [];
    for (let i = 0; i < this.listeners.length; i++) {
      if (this.listeners[i] !== listener) {
        next.push(this.listeners[i]);
      }
    }
    this.listeners = next;
  }

  /** 仅返回当前已装载窗口内的真实继承标记序号；rewind 子会话按 WebUI 规则不显示分隔。 */
  private visibleInheritedSeq(): number {
    const seq: number = this.activity.inheritedSeq;
    const window: HubHistoryWindow | undefined = this.historyWindow;
    if (!Number.isSafeInteger(seq) || seq < 0 || window === undefined || seq < window.first || seq > window.last) {
      return -1;
    }
    const selected: SessionListItem | undefined = this.sessions?.find(
      (row: SessionListItem): boolean => row.id === this.selectedSessionId);
    if (selected !== undefined && selected.origin === 'rewind') { return -1; }
    return seq;
  }

  snapshot(): HubSnapshot {
    const feedbackRevision: number = this.currentFeedbackRevision();
    const snap: HubSnapshot = {
      phase: this.phase,
      hostName: this.hostName,
      authority: this.authority,
      sessions: this.sessions,
      pending: this.pendingCards(),
      trajectory: this.trajectoryList,
      historyLoading: this.historyLoading,
      historyHasMore: this.historyWindow?.hasMore === true,
      olderLoading: this.historyWindow?.loading === true,
      olderFailed: this.historyWindow?.failed === true,
      retryFailureSeq: this.retryableFailure(),
      feedbackRevision: feedbackRevision,
      feedbackRatings: feedbackRevision < 0 ? new Map<string, string>() : this.feedbackRatings,
      selectedSessionId: this.selectedSessionId,
      selectedTitle: this.titleOf(this.selectedSessionId),
      subagentParentId: this.selectedSubagentParentId,
      subagentMode: this.selectedSubagentMode,
      subagentReadOnly: this.selectedSubagentParentId.length > 0 && this.selectedSubagentMode !== 'continuable',
      running: this.running,
      eventsReady: this.eventsReady,
      controlReady: this.controlReady,
      connected: this.unaryReady,
      activeStreams: this.activeStreamCount(),
      outbox: this.outboxList.length,
      lastError: this.lastError,
      trace: this.traceLines,
      unknownEventTypes: this.unknownTypes,
      models: this.models,
      mobileDefaultsHost: this.mobileHostId,
      modelCatalogState: this.modelCatalogState,
      defaultSelection: this.defaultSelection,
      sessionSelection: this.activity.sessionSelection,
      sessionModelSelectable: this.selectedSubagentParentId.length === 0 || this.selectedSubagentMode === 'continuable',
      sessionModelUsesDefault: this.selectedSubagentParentId.length === 0,
      permissionsCurrent: this.permissionsCurrent,
      permissionsOptions: this.permissionsOptions,
      permissionOptions: this.permissionCatalog.options,
      permissionDefaultOptions: this.permissionCatalog.defaultOptions,
      permissionDefaultPreset: this.permissionSettings.defaultPreset.length > 0
        ? this.permissionSettings.defaultPreset
        : this.permissionCatalog.defaultPreset,
      permissionDefaultPresent: this.permissionSettings.present,
      permissionDefaultWritable: this.permissionSettings.writable,
      permissionDefaultRevision: this.permissionSettings.revision,
      permissionCatalogLoaded: this.permissionCatalog.loaded,
      permissionError: this.permissionError,
      permissionSaving: this.permissionSaving,
      replyTokens: this.activity.replyTokens,
      replyUsage: this.activity.replyUsage,
      replyForkSeq: this.replyForks(),
      completedReplySeq: this.activity.replyForkSeq,
      statsTurns: this.activity.statsTurns,
      statsSteps: this.activity.statsSteps,
      statsLlmMs: this.activity.statsLlmMs,
      statsToolMs: this.activity.statsToolMs,
      statsTtftMs: this.activity.statsTtftMs,
      statsTtftSteps: this.activity.statsTtftSteps,
      statsDecodeMs: this.activity.statsDecodeMs,
      statsDecodeTokens: this.activity.statsDecodeTokens,
      tokensUncachedInput: this.activity.tokensUncachedInput,
      tokensOutput: this.activity.tokensOutput,
      tokensCacheRead: this.activity.tokensCacheRead,
      tokensCacheWrite: this.activity.tokensCacheWrite,
      contextUsed: this.activity.contextUsed,
      contextCapacity: this.activity.contextCapacity,
      contextSystem: this.activity.contextSystem,
      contextTools: this.activity.contextTools,
      contextMessages: this.activity.contextMessages,
      agentPreset: this.activity.agentPreset,
      workspaceRows: this.workspaceRows,
      archivedSessionIds: this.archivedIds,
      pinnedSessionIds: this.pinnedIds,
      sessionPinReady: this.sessionPinReady,
      sessionActionHost: this.hostRevision,
      sessionReading: this.readingModel === undefined
        ? new Map<string, SessionReadingRow>() : this.readingModel.rowsSnapshot(),
      sessionReadingReady: this.readingModel === undefined ? false : this.readingModel.ready,
      visibleCompletedTurn: this.visibleCompletedTurn ?? 0,
      activeRetrySeq: this.activity.activeRetrySeq,
      retryDeadline: this.activity.retryDeadline,
      skills: this.skillRows,
      skillNote: this.skillNote,
      presets: this.presetRows,
      presetNote: this.presetNote,
      providerCatalog: this.providerCatalog,
      providerCatalogNote: this.providerCatalogNote,
      plugins: this.plugins,
      pluginBundles: this.pluginBundles,
      managedPlugins: this.managedPlugins,
      pluginNote: this.pluginNote,
      pluginBusy: this.pluginBusy,
      pluginLoaded: this.pluginLoaded,
      pluginPendingBuilds: this.pluginPendingBuilds,
      pluginPendingSpec: this.pluginPendingSpec,
      pluginPendingName: this.pluginPendingName,
      pluginPendingKind: this.pluginPendingKind,
      pluginSyncNote: this.pluginSyncNote,
      pluginErrorCode: this.pluginErrorCode,
      marketProbed: this.marketProbed,
      marketAvailable: this.marketAvailable,
      marketIndexes: this.marketIndexes,
      marketIndexUrl: this.marketIndexUrl,
      marketTitle: this.marketTitle,
      marketEntries: this.marketEntries,
      marketQuery: this.marketQuery,
      marketTotal: this.marketTotal,
      marketCanMore: this.marketNextOffset >= 0,
      marketBusy: this.marketBusy,
      marketNote: this.marketNote,
      marketDetail: this.marketDetail,
      marketDetailName: this.marketDetailName,
      userExtensionsAvailable: this.userExtensionsAvailable,
      userExtensionsLoaded: this.userExtensionsLoaded,
      userExtensionsBusy: this.userExtensionsBusy,
      userExtensionsNote: this.userExtensionsNote,
      userSkills: this.userSkills,
      userCommands: this.userCommands,
      credentials: this.credentials,
      settings: this.settingsGroups,
      settingsStates: this.namespaceStates,
      piAiProviders: this.piAiViews,
      piAiProtocols: this.piAiProtocolList,
      piAiReasoningLevels: this.piAiReasoningLevelList,
      subagentPolicy: this.subagentPolicyState,
      webSettings: this.webSettingsState,
      commands: this.commands,
      commandsFor: this.commandsFor,
      goalText: this.activity.goalText,
      goalNote: this.activity.goalText.length > 0 ? '' : this.goalNote,
      goalId: this.activity.goalId,
      goalRevision: this.activity.goalRevision,
      goalPhase: this.activity.goalPhase,
      goalActivation: this.activity.goalActivation,
      goalBlockedCode: this.activity.goalBlockedCode,
      goalBlockedReason: this.activity.goalBlockedReason,
      goalRoundsStarted: this.activity.goalRoundsStarted,
      goalMaxRounds: this.activity.goalMaxRounds,
      goalTriggers: this.activity.goalTriggers,
      todos: this.activity.todos,
      teamBoard: this.activity.teamBoard,
      actionCards: this.activity.actionCards,
      planActive: this.activity.planActive,
      planPending: this.activity.planPending,
      references: this.references,
      fileNodes: this.fileBrowser?.nodes ?? this.emptyFileTree,
      fileTruncated: this.fileBrowser?.truncated ?? false,
      filePreview: this.fileBrowser?.preview,
      fileLoading: this.fileBrowser?.loading() ?? false,
      fileError: this.fileBrowser?.error ?? '',
      fileFocusPath: this.fileBrowser?.focus ?? '',
      attachments: this.attachmentList,
      queued: this.activity.queued,
      jobs: this.backgroundJobs?.rows ?? this.jobs,
      jobsLoading: this.backgroundJobs?.loading ?? false,
      jobsError: this.backgroundJobs?.error ?? '',
      jobOutput: this.backgroundJobs?.output,
      jobStoppingId: this.backgroundJobs?.stoppingId ?? ''
    };
    const inheritedSeq: number = this.visibleInheritedSeq();
    if (inheritedSeq >= 0) { snap.inheritedSeq = inheritedSeq; }
    return snap;
  }

  private notify(reveal?: TrajectoryItem): void {
    if (this.activity.goalActivationNeeded) { this.confirmGoalActivation(); }
    const snap: HubSnapshot = this.snapshot();
    if (reveal) { snap.liveOfficeReveal = reveal; }
    for (let i = 0; i < this.listeners.length; i++) {
      this.listeners[i](snap);
    }
  }

  /** 活动逻辑流数：控制流 + follow（`$events` 由连接层持有，单独看 eventsReady） */
  private activeStreamCount(): number {
    let n: number = this.backgroundJobs?.streamCount() ?? 0;
    if (this.eventsReady) {
      n++;
    }
    if (this.controlCancel !== undefined) {
      n++;
    }
    if (this.followCancel !== undefined) {
      n++;
    }
    return n;
  }

  setTraceEnabled(on: boolean): void {
    this.traceEnabled = on;
    this.notify();
  }

  // ───────────────────────── 上游事件处理 ─────────────────────────

  /**
   * 处理一条 `$events` 转发事件。
   *
   * 帧判别（`dshcompat.RemoteEventFrameType`）：`ready` / `emit` / `waterfall` / `cancel`。
   * `emit` 是单向通知，`waterfall` 需要应答（审批与提问走这条）。
   */
  private handleForwardedEvent(raw: Object): void {
    const type: string = getString(raw, 'type') ?? '';
    if (type === RemoteEventFrameType.READY) {
      this.eventsReady = true;
      this.notify();
      return;
    }
    if (type === RemoteEventFrameType.WATERFALL) {
      this.handleWaterfall(raw);
      return;
    }
    if (type === RemoteEventFrameType.CANCEL) {
      // 另一端已处理：撤回卡片与通知（D3 §6「通知去重」、POC-8 步骤 4）
      const eventId: string = getString(raw, 'eventId') ?? '';
      this.resolvePendingById(eventId, '已由其他端处理');
      return;
    }
    if (type === RemoteEventFrameType.EMIT) {
      const name: string = getString(raw, 'event') ?? '';
      this.record(`emit ${name}`);
      // 通知类事件只需触发一次「重新拉取」；具体投影由各页各自负责，
      // 中枢只维护会话列表这一项（它被多个页面共享）。
      if (name === EVENT_SCHEDULE_CHANGED) {
        this.scheduleListeners.forEach(listener => { listener(); });
        return;
      }
      if (isSessionListEvent(name)) {
        this.scheduleSessionRefresh();
      }
      // 设置文档 / 凭据引用被别的客户端（或 Host 自身）改了：拉一次最新状态。
      //
      // 【为什么必须处理这两条事件】`settings/describe` 是**读一次就冻结**的快照。
      // 不接它们时，另一个窗口或另一台设备改了设置，本端界面会一直显示旧值，
      // 而且**正在编辑的 revision 已经过期**——用户改一次撞一次
      // `settings/conflict`，却看不出为什么。
      // `credentials/reference-updated` 同理：别的客户端新增/删除凭据后，
      // 本端的 refs 列表（它只来自 `settings/describe`）会多一项或少一项。
      //
      // 【为什么要节流】实测 `settings/document-updated` 在每次提交后都会发
      // （**包括本端自己写的那次**）。不节流会与写操作自身的重拉叠在一起，
      // 白白多打一次 RPC。节流让一串连改合并成一次读取。
      if (name === EVENT_SETTINGS_DOCUMENT_UPDATED || name === EVENT_CREDENTIALS_REFERENCE_UPDATED) {
        this.scheduleSettingsRefresh();
      }
      // .52 后台保存默认模型；命令回应不能证明持久化成功，等实际变更通知再重读目录。
      if (name === EVENT_SETTINGS_DOCUMENT_UPDATED && this.unaryReady
        && readPath(raw, 'args.0') === 'agent-default-model') {
        this.loadHostFacts(true).catch((_err: Object): void => {});
      }
      // 命令目录是插件装的：插件启用/禁用后命令集会变。上游为此发了
      // `commands/change`。不接它，用户会一直看到一批已经失效的命令。
      if (name === EVENT_COMMANDS_CHANGE) {
        this.refreshCommands();
      }
      if (name === EVENT_PERMISSION_CATALOG_CHANGED) {
        this.refreshPermissionCatalog();
      }
      if (name === EVENT_GOAL_ACTIVATION_CHANGED) {
        const change: Object | undefined = readPath(raw, 'args.0');
        if (this.selectedSessionId.length > 0 && getString(change, 'sessionId') === this.selectedSessionId) {
          const goal: Object | undefined = getRecord(change, 'goal');
          if (goal !== undefined && this.activity.setGoalActivation(goal)) {
            this.notify();
          } else {
            // 激活通知可能在对应的持久投影之前到达，按当前会话回读确认。
            this.refreshGoal().catch((_err: Object): void => {});
          }
        }
      }
      return;
    }
    this.noteUnknown(`events:${type}`);
  }

  /** 处理 waterfall（审批/提问）——客户端价值的核心路径 */
  private handleWaterfall(raw: Object): void {
    const event: string = getString(raw, 'event') ?? '';
    const eventId: string = getString(raw, 'eventId') ?? '';
    const agentId: string = getString(raw, 'agentId') ?? '';
    const request: Object | undefined = getRecord(raw, 'request');
    if (eventId.length === 0 || request === undefined) {
      this.noteUnknown(`waterfall:${event}:malformed`);
      return;
    }

    if (event === WATERFALL_APPROVAL) {
      this.addApprovalPending(eventId, agentId, request);
      return;
    }
    if (event === WATERFALL_QUESTION) {
      this.addQuestionPending(eventId, agentId, request);
      return;
    }
    // 白名单里将来可能新增 waterfall：不认识就**交还给 Host 链条**，
    // 绝不假装处理（假装会让 Host 以为有人答了，实际没人答）。
    this.declineToHandle(eventId);
    this.noteUnknown(`waterfall:${event}`);
  }

  private addApprovalPending(eventId: string, agentId: string, request: Object): void {
    const clientId = this.conn.getHostFactsClientId();
    if (!clientId || !eventId || this.waterfallEventIds.has(eventId)) { return; }
    if (!agentId || !getString(request, 'toolName')) {
      this.declineToHandle(eventId).catch((_err: Object): void => {});
      return;
    }
    const toolName: string = getString(request, 'toolName') ?? '未知操作';
    const display = getRecord(request, 'displayReason');
    const reason = getString(display, 'zh') || getString(display, 'zh-CN') ||
      getString(request, 'reason') || getString(display, 'en') || '';
    const callId: string = getString(request, 'callId') ?? '';

    const item: PendingItem = {
      id: eventId,
      kind: PendingKind.APPROVAL,
      approvalCallId: callId,
      approvalTicket: ++this.approvalSequence,
      // agentId 在根会话上等于会话 id（实测形态待真机审批场景确认，见 D4 POC-8）
      sessionId: agentId,
      sessionTitle: this.titleOf(agentId),
      title: toolName,
      detail: reason,
      raw: JSON.stringify(request),
      risk: riskOfTool(toolName),
      choices: approvalChoices(),
      multiSelect: false,
      allowFreeText: false,
      at: Date.now()
    };
    const delivery: WaterfallDelivery = {
      eventId: eventId, clientId: clientId, hostRevision: this.hostRevision, sessionId: agentId, sending: false
    };
    this.approvalDeliveries.set(item, delivery);
    this.waterfallEventIds.set(eventId, eventId);
    this.upsertPending(item);
    this.record(`waterfall approval eventId=${eventId.substring(0, 8)} tool=${toolName} callId=${callId.length > 0 ? callId.substring(0, 8) : '-'}`);
  }

  private addQuestionPending(eventId: string, agentId: string, request: Object): void {
    if (this.waterfallEventIds.has(eventId)) { return; }
    const clientId: string = this.conn.getHostFactsClientId() ?? '';
    if (!clientId || !eventId) { return; }
    const questions: PendingQuestion[] | undefined = pendingQuestions(request);
    if (!agentId || questions === undefined) {
      this.declineToHandle(eventId).catch((_err: Object): void => {});
      this.noteUnknown(`waterfall:${WATERFALL_QUESTION}:invalid-group`);
      return;
    }
    const wait = getRecord(request, 'wait');
    const delivery: WaterfallDelivery = {
      eventId: eventId, clientId: clientId, sessionId: agentId, hostRevision: this.hostRevision,
      callId: getString(wait, 'callId'), timed: getBoolean(wait, 'timed') === true,
      timeoutId: getString(getRecord(request, 'timeout'), 'id'), sending: false
    };
    const item = this.questionCard(delivery, questions, JSON.stringify(request));
    this.waterfallEventIds.set(eventId, item.id);
    this.upsertPending(item);
    this.record(`waterfall questions count=${questions.length}`);
  }

  private questionCard(delivery: WaterfallDelivery, questions: PendingQuestion[], raw: string): PendingItem {
    const first: PendingQuestion = questions[0];
    this.questionSerial++;
    const item: PendingItem = {
      id: `question:${this.questionSerial}#${first.id}`,
      kind: PendingKind.QUESTION,
      sessionId: delivery.sessionId,
      sessionTitle: this.titleOf(delivery.sessionId),
      title: first.title,
      detail: first.detail,
      raw: raw,
      risk: RiskLevel.NORMAL,
      choices: first.choices,
      multiSelect: first.multiSelect,
      allowFreeText: first.allowFreeText,
      questions: questions,
      questionCanCancel: delivery.callId === undefined,
      questionCallId: delivery.callId,
      questionContinued: delivery.eventId.length === 0,
      at: Date.now()
    };
    this.questionDeliveries.set(item, delivery);
    return item;
  }

  /** 前台投递优先。限时问题仅在原会话投影确认 continued 且收件箱没有答复时提供补答。 */
  private pendingCards(): PendingItem[] {
    const owner = this.activity;
    const sid = this.selectedSessionId;
    if (!sid || this.selectedSubagentParentId || owner.continuedQuestions.length === 0) {
      this.questionCardsSnapshot = undefined;
      return this.pendingList;
    }
    const previous = this.questionCardsSnapshot;
    if (previous !== undefined && previous.owner === owner && previous.revision === owner.questionRevision &&
      previous.foreground === this.pendingList) {
      return previous.cards;
    }
    const cards: PendingItem[] = this.pendingList.slice();
    for (const request of owner.continuedQuestions) {
      const call = getString(request, 'callId');
      if (!call || owner.queuedQuestionCalls.has(call) || owner.answeredQuestionCalls.has(call) ||
        this.pendingList.some((item: PendingItem): boolean => item.sessionId === sid &&
          this.questionDeliveries.get(item)?.callId === call)) {
        continue;
      }
      const raw: string = JSON.stringify(request);
      const saved = previous !== undefined && previous.owner === owner
        ? previous.cards.find((item: PendingItem): boolean => item.questionContinued === true &&
          item.sessionId === sid && item.raw === raw) : undefined;
      if (saved !== undefined) {
        cards.push(saved);
        continue;
      }
      const questions = pendingQuestions(request);
      // 审批和方案评审只能经原始 waterfall 作答，不能从普通会话投影恢复为补答入口。
      if (questions === undefined || questions.some((q: PendingQuestion): boolean => !q.canSkip)) { continue; }
      const delivery: WaterfallDelivery = {
        eventId: '', clientId: '', hostRevision: this.hostRevision, sessionId: sid, callId: call, sending: false
      };
      cards.push(this.questionCard(delivery, questions, raw));
    }
    this.questionCardsSnapshot = {
      owner: owner, revision: owner.questionRevision, foreground: this.pendingList, cards: cards
    };
    return cards;
  }

  // ───────────────────────── 应答（核心价值路径） ─────────────────────────

  /** 按 WebUI 的同会话 callId 显示命令。只读所需参数，不复制到 pending、通知或日志。 */
  approvalCommand(item: PendingItem): string {
    if (!item.approvalCallId || !item.sessionId || item.sessionId !== this.selectedSessionId ||
      item.approvalTicket === undefined || !this.pendingList.some((row: PendingItem): boolean =>
        row.kind === PendingKind.APPROVAL && row.id === item.id && row.approvalTicket === item.approvalTicket &&
        row.sessionId === item.sessionId && row.approvalCallId === item.approvalCallId && row.title === item.title)) {
      return '';
    }
    const tool = this.trajectoryList.find((row: TrajectoryItem): boolean =>
      row.kind === TrajectoryKind.TOOL && row.callId === item.approvalCallId && row.toolName === item.title &&
      row.toolState === ToolState.RUNNING);
    if (tool === undefined) { return ''; }
    const args = parseJson(tool.toolArgs);
    const text = getString(args, tool.toolName === 'terminal_send' ? 'text' : 'command') ?? '';
    // 保留换行和制表符。控制字符与双向排版字符必须可见，避免改变命令的阅读顺序。
    return text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g,
      (ch: string): string => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'));
  }

  /** 旧壳保留三参数入口。授权仅限本次，手机还须核对发起点击的卡片。 */
  async decideApproval(pendingId: string, allow: boolean, allowAlways: boolean,
    observedTicket?: number): Promise<boolean> {
    const row = this.pendingList.find((item: PendingItem): boolean =>
      item.id === pendingId && item.kind === PendingKind.APPROVAL);
    if (row === undefined || row.approvalTicket === undefined || !this.unaryReady ||
      (observedTicket !== undefined && row.approvalTicket !== observedTicket) ||
      (this.mobileAttachmentScoped && (!row.sessionId || row.sessionId !== this.selectedSessionId ||
        observedTicket === undefined))) { return false; }
    const delivery = this.approvalDeliveries.get(row);
    if (delivery === undefined || delivery.sending || row.sessionId !== delivery.sessionId) { return false; }
    const current = (): boolean => this.eventsReady && delivery.hostRevision === this.hostRevision && this.pendingList.includes(row) &&
      delivery.clientId === this.conn.getHostFactsClientId() && this.waterfallEventIds.get(delivery.eventId) === row.id;
    // .52 的服务直接读取 outcome.value，嵌套 {value: ...} 会被当作 unavailable。
    const value: string = allow ? APPROVAL_ALLOWED_ONCE : APPROVAL_REJECTED;
    if (allowAlways) { this.record('审批仅支持单次授权'); }
    delivery.sending = true;
    try {
      if (!await this.answerWithResultValue(delivery.eventId, value, current) || !current()) { return false; }
      this.waterfallEventIds.delete(pendingId);
      this.resolvePending(pendingId, allow ? '已允许' : '已拒绝');
      return true;
    } catch (err) {
      return false;
    } finally {
      delivery.sending = false;
    }
  }

  /** 答复提问（结构化答案：选中项 + 可选自由文本） */
  async answerQuestion(pendingId: string, selected: string[], custom: string): Promise<boolean> {
    const item = this.pendingCards().find((row: PendingItem): boolean => row.id === pendingId);
    if (item === undefined || item.questions === undefined || item.questions.length !== 1) { return false; }
    const answer: AskUserQuestionAnswerItem = questionAnswerItem(item.questions[0].id, selected, custom);
    // 旧桌面待答列表可跨会话作答，但仍需当前 Host、原始投递及单问校验。
    return this.submitQuestions(item, [answer], this.mobileAttachmentScoped === true);
  }

  async answerQuestionGroup(item: PendingItem, answers: AskUserQuestionAnswerItem[]): Promise<boolean> {
    return this.submitQuestions(item, answers, true);
  }

  async cancelQuestionGroup(item: PendingItem): Promise<boolean> {
    return this.submitQuestions(item, undefined, true);
  }

  watchQuestionWait(item: PendingItem, update: (state: string, seconds: number) => void): QuestionWait | undefined {
    const delivery = this.questionDeliveries.get(item);
    if (delivery === undefined || delivery.sending || !delivery.eventId || !this.questionCurrent(item, delivery) ||
      this.selectedSessionId !== delivery.sessionId) { return undefined; }
    const callId = delivery.timed ? delivery.callId : undefined;
    const timeoutId = delivery.timeoutId;
    if ((!callId?.trim() && !timeoutId?.trim()) || (delivery.callId !== undefined && timeoutId !== undefined)) {
      return undefined;
    }
    delivery.wait?.dispose();
    const current = (): boolean => this.questionCurrent(item, delivery) && this.selectedSessionId === delivery.sessionId;
    const wait = new QuestionWait(this.conn, delivery.sessionId, callId, timeoutId, current, update,
      (): Promise<void> => this.expireQuestion(item, delivery));
    delivery.wait = wait;
    wait.start();
    return wait;
  }

  private async expireQuestion(item: PendingItem, delivery: WaterfallDelivery): Promise<void> {
    const current = (): boolean => this.questionCurrent(item, delivery);
    if (!delivery.timed || !delivery.callId || delivery.sending || this.selectedSessionId !== delivery.sessionId ||
      !current()) { return; }
    const error: WireError = {
      name: 'UserQuestionError', code: 'ASK_TIMED_OUT', message: 'ask_user_question timed out before the user answered'
    };
    delivery.sending = true;
    try {
      const ok = await this.sendEventResult(delivery.eventId, outcomeRejected(error), current);
      if (ok && current()) { this.resolvePendingById(delivery.eventId, '已超时'); }
    } catch (err) { /* 不重放。释放流后由 Host 撤回请求。 */ }
    finally { delivery.sending = false; }
  }

  private async submitQuestions(item: PendingItem, answers: AskUserQuestionAnswerItem[] | undefined,
    selectedOnly: boolean): Promise<boolean> {
    const delivery = this.questionDeliveries.get(item);
    if (delivery === undefined || delivery.sending || item.kind !== PendingKind.QUESTION ||
      item.questions === undefined || (selectedOnly && this.selectedSessionId !== delivery.sessionId)) {
      return false;
    }
    if (delivery.eventId.length === 0) {
      if (answers === undefined) { return false; }
      const answer = normalizedAnswers(item.questions, answers);
      return answer !== undefined && await this.answerContinued(item, delivery, answer);
    }
    const current = (): boolean => this.questionCurrent(item, delivery);
    if (!current()) { return false; }
    let outcome: Object;
    if (answers === undefined) {
      if (item.questionCanCancel !== true) { return false; }
      const error: WireError = {
        name: 'UserQuestionError', code: 'ASK_CANCELLED', message: 'the user cancelled ask_user_question'
      };
      outcome = outcomeRejected(error);
    } else {
      const value = normalizedAnswers(item.questions, answers);
      if (value === undefined) { return false; }
      outcome = outcomeResult(value);
    }
    delivery.wait?.takeTime();
    delivery.sending = true;
    try {
      const ok: boolean = await this.sendEventResult(delivery.eventId, outcome, current);
      if (!ok || !current()) { return false; }
      this.resolvePendingById(delivery.eventId, answers === undefined ? '已取消' : '已回答');
      return true;
    } catch (err) {
      return false;
    } finally {
      delivery.sending = false;
    }
  }

  private questionCurrent(item: PendingItem, delivery: WaterfallDelivery): boolean {
    return this.eventsReady && this.hostRevision === delivery.hostRevision &&
      this.conn.getHostFactsClientId() === delivery.clientId && item.sessionId === delivery.sessionId &&
      this.waterfallEventIds.get(delivery.eventId) === item.id && this.pendingList.indexOf(item) >= 0;
  }

  private releaseQuestionWaits(): void {
    for (const item of this.pendingList) {
      const delivery = this.questionDeliveries.get(item);
      if (delivery?.wait !== undefined) {
        delivery.wait.dispose();
        delivery.wait = undefined;
      }
    }
  }

  private async answerContinued(item: PendingItem, delivery: WaterfallDelivery,
    answer: AskUserQuestionAnswer): Promise<boolean> {
    const owner = this.activity;
    const call = delivery.callId;
    const current = (): boolean => owner === this.activity && delivery.hostRevision === this.hostRevision &&
      delivery.sessionId === this.selectedSessionId && !this.selectedSubagentParentId &&
      this.pendingCards().indexOf(item) >= 0;
    if (!call || !this.unaryReady || !current()) { return false; }
    const body: ContinuedAnswerArgs = { agentId: delivery.sessionId, callId: call, answer: answer };
    const args = argsFor(USER_QUESTIONS_ANSWER_ENDPOINT, body);
    if (args === undefined) { return false; }
    delivery.sending = true;
    try {
      const result = await this.conn.call(USER_QUESTIONS_ANSWER_ENDPOINT, args, { allowAuthRetry: false });
      if (!current()) { return false; }
      // true 表示已入队，false 表示请求已不再开放。网络异常或缺少明确确认时原地保留草稿。
      if ((result.ok && typeof result.value === 'boolean') || result.error?.code === 'REPLY_QUEUED') {
        owner.answeredQuestionCalls.add(call);
        owner.questionRevision++;
        this.notify();
      }
      return result.ok && result.value === true;
    } catch (err) {
      return false;
    } finally {
      delivery.sending = false;
    }
  }

  /**
   * 明确「我不处理这一条」，把它交还 Host 的应答者链条。
   *
   * 这是 waterfall 语义允许的**正确**回应之一，也是我们处理未知 waterfall 事件的唯一
   * 正当做法：`{kind:'next'}` 让 Host 继续问下一个应答者。
   * 相比之下「回一个空结果」会让 Host 认为已有人答了，从而丢掉这次审批。
   */
  async declineToHandle(eventId: string): Promise<boolean> {
    const outcome: Record<string, Object> = {};
    outcome['kind'] = 'next';
    return await this.sendEventResult(eventId, outcome as Object);
  }

  /**
   * 发送 `$events/result`。
   *
   * 参数是**扁平**的 `{clientId, eventId, outcome}`（实测：上游
   * `parseRemoteEventResult(payload.args)` 直接读 args，没有 `request` 包装层）。
   * `clientId` 来自 `$events` 的 ready 帧，必须与当前那次事件流 generation 一致——
   * 重连后 clientId 会变，用旧值会被 Host 拒绝（`identifies no active event stream`）。
   * 因此这里每次都向连接层现取。
   */
  private async answerWithResultValue(eventId: string, value: Object, current?: () => boolean): Promise<boolean> {
    if (eventId.length === 0) {
      return false;
    }
    const outcome: Record<string, Object> = {};
    outcome['kind'] = 'result';
    outcome['value'] = value;
    return await this.sendEventResult(eventId, outcome, current);
  }

  private async sendEventResult(eventId: string, outcome: Object, current?: () => boolean): Promise<boolean> {
    if (current !== undefined && !current()) { return false; }
    const owner = this.activity;
    const clientId: string | undefined = this.conn.getHostFactsClientId();
    if (clientId === undefined || clientId.length === 0) {
      this.lastError = '事件流尚未就绪，无法应答；请等待连接恢复后重试';
      this.notify();
      return false;
    }
    const args: Record<string, Object> = {};
    args['clientId'] = clientId;
    args['eventId'] = eventId;
    args['outcome'] = outcome;

    const result: RpcResult = await this.conn.call(EVENTS_RESULT_ENDPOINT, args, { allowAuthRetry: false });
    if (clientId !== this.conn.getHostFactsClientId() || (current !== undefined && !current())) { return false; }
    if (result.ok) {
      this.record(`result ok eventId=${eventId.substring(0, 8)}`);
      return true;
    }
    if (owner !== this.activity) { return false; }
    const failure = result.error;
    const code: string = failure === undefined ? 'unknown' : failure.code;
    this.lastError = '应答未被 Host 接受，请确认待处理项仍有效。';
    this.record(`result fail ${code}`);
    this.notify();
    return false;
  }

  // ───────────────────────── 会话与轨迹 ─────────────────────────

  /**
   * 拉取「静态事实」：模型目录 + 插件清单。
   *
   * 这两个端点是**无参只读**的（参数形态 `NONE`，实测可用，见 D2 §8.7.2），
   * 因此可以在连接建立后无条件拉一次，作为模型页/插件页的真实数据来源。
   *
   * 失败不抛也不阻断连接：能力缺失（老 Host 没有这些端点）应当表现为
   * 「对应页面为空 + 可解释」，而不是让整个连接失败。
   */
  async loadStaticFacts(): Promise<void> {
    await this.loadHostFacts(false);
  }

  private async loadHostFacts(catalogOnly: boolean): Promise<void> {
    const host: number = this.hostRevision;
    const empty: Record<string, Object> = {};

    const catalogArgs: Object | undefined = argsFor(MODEL_CATALOG_ENDPOINT, empty as Object);
    if (catalogArgs !== undefined) {
      this.catalogRequest = catalogArgs;
      this.modelCatalogState = 'loading';
      let result: RpcResult = await this.conn.call(MODEL_CATALOG_ENDPOINT, catalogArgs);
      if (host !== this.hostRevision) { return; }
      // 两版目录都是无参只读。仅路径不存在时回退，避免重复请求或掩盖鉴权失败。
      if (this.catalogRequest === catalogArgs && !result.ok && result.error?.httpStatus === 404) {
        result = await this.conn.call(LEGACY_MODEL_CATALOG_ENDPOINT, catalogArgs);
      }
      if (host !== this.hostRevision) { return; }
      if (this.catalogRequest === catalogArgs && result.ok) {
        this.models = projectModelCatalog(result.value);
        this.modelCatalogState = 'ready';
        this.defaultSelection = projectDefaultSelection(result.value);
        this.record(`modelCatalog ok ${this.models.length} 个模型`);
      } else if (this.catalogRequest === catalogArgs) {
        const f = result.error;
        this.modelCatalogState = 'failed';
        this.record(`modelCatalog fail ${f === undefined ? '?' : f.code}`);
      }
    }
    if (catalogOnly) {
      this.notify();
      return;
    }

    const pluginArgs: Object | undefined = argsFor(PLUGIN_INVENTORY_ENDPOINT, empty as Object);
    if (pluginArgs !== undefined) {
      const result: RpcResult = await this.conn.call(PLUGIN_INVENTORY_ENDPOINT, pluginArgs);
      if (result.ok) {
        this.plugins = projectPluginInventory(result.value);
        this.record(`pluginInventory ok ${this.plugins.length} 个条目`);
      } else {
        const f = result.error;
        this.record(`pluginInventory fail ${f === undefined ? '?' : f.code}`);
      }
    }

    // 凭据：两跳。第一跳 settings/describe 拿 refs（credentials/describe 没有「列出全部」模式），
    // 第二跳 credentials/describe 拿状态。**任何一跳失败都只是让凭据页为空**，
    // 绝不因此把整个连接判为失败。
    const settingsArgs: Object | undefined = argsFor(SETTINGS_DESCRIBE_ENDPOINT, empty as Object);
    if (settingsArgs !== undefined && host === this.hostRevision) {
      const read: number = ++this.settingsReadId;
      const described: RpcResult = await this.conn.call(SETTINGS_DESCRIBE_ENDPOINT, settingsArgs);
      if (host !== this.hostRevision) { return; }
      if (described.ok) {
        // 同一次回复同时喂设置页与凭据页：两者都来自 settings/describe，
        // 再拉一次只为了「一个函数做一件事」是浪费一次 RPC。
        this.applySettingsDescribe(described.value, read);
        const refs: CredentialRefInfo[] = this.credentialRefs;
        let itemCount: number = 0;
        for (let i = 0; i < this.settingsGroups.length; i++) {
          itemCount += this.settingsGroups[i].items.length;
        }
        this.record(`settings/describe ok, ${refs.length} 个凭据引用, ${itemCount} 个设置项`);
        if (refs.length > 0) {
          const credArgs: Record<string, Object> = {};
          credArgs['refs'] = this.refNames(refs);
          const creds: RpcResult = await this.conn.call(CREDENTIALS_DESCRIBE_ENDPOINT, credArgs as Object);
          if (creds.ok) {
            this.credentials = projectCredentials(creds.value, refs);
            this.record(`credentials ok ${this.credentials.length} 条`);
          } else {
            const f = creds.error;
            this.record(`credentials fail ${f === undefined ? '?' : f.code}`);
          }
        } else {
          // 该 Host 没有任何声明了 secret 的命名空间：这是**正常状态**，不是失败
          this.credentials = [];
        }
      } else {
        const f = described.error;
        this.record(`settings/describe fail ${f === undefined ? '?' : f.code}`);
      }
    }

    await this.refreshPermissionCatalog();
    this.notify();
  }

  /**
   * 节流地重新读取设置。
   *
   * 与 `scheduleSessionRefresh` 同样的形状，但用**独立的计时器与时间戳**：
   * 两类刷新由不同事件驱动、频率也不同（设置改动远少于会话活动）。
   * 共用一个时间戳会让「刚刷过会话列表」把设置刷新一起压掉——
   * 表现为另一个客户端改了设置而本端半天不动。
   */
  private scheduleSettingsRefresh(): void {
    const now: number = Date.now();
    if (now - this.lastSettingsRefreshAt < SETTINGS_REFRESH_THROTTLE_MS) {
      if (this.settingsRefreshTimer !== -1) {
        return;
      }
      const wait: number = SETTINGS_REFRESH_THROTTLE_MS - (now - this.lastSettingsRefreshAt);
      this.settingsRefreshTimer = setTimeout(() => {
        this.settingsRefreshTimer = -1;
        this.lastSettingsRefreshAt = Date.now();
        this.refreshSettings();
      }, wait);
      return;
    }
    this.lastSettingsRefreshAt = now;
    this.refreshSettings();
  }

  /**
   * 写入一个 Host 设置项（`settings/mutate`，按路径 set 单个字段）。
   *
   * 【为什么必须带 `expectedRevision`】上游把「并发写」做成一种**独立结果**
   * （`settings/conflict{expected, actual}`），而不是静默后写覆盖先写。
   * 省略 revision 等于放弃这个保护：两个客户端同时改同一命名空间时，
   * 后提交的人会**无声地抹掉**前一个人的改动。
   *
   * 冲突的处置是**重新读取后再改**，不是重试同一请求——重试必然再次失败，
   * 用户看到的是「点了没反应」。因此冲突分支会主动刷新设置并给出这句建议。
   *
   * @param key - 设置项 key（`ns.field`）
   * @param value - 新值（布尔 / 字符串 / 数字，按 schema 类型由调用方给对）
   * @returns 面向界面的结果（含可执行建议）
   */
  async writeSetting(key: string, value: Object): Promise<SettingsWriteResult> {
    const parts: SettingsKeyParts | undefined = splitSettingKey(key);
    if (parts === undefined) {
      return {
        outcome: SettingsWriteOutcome.FAILED, actualRevision: -1,
        message: `设置项标识「${key}」无法解析出命名空间，已拒绝写入（这属于本客户端的缺陷，请提交诊断报告）。`
      };
    }
    const state: SettingsNamespaceState | undefined = this.namespaceState(parts.ns);
    if (state === undefined) {
      return {
        outcome: SettingsWriteOutcome.FAILED, actualRevision: -1,
        message: `Host 上没有名为「${parts.ns}」的设置命名空间，已拒绝写入。请重新连接以刷新设置清单。`
      };
    }
    if (!state.writable) {
      return {
        outcome: SettingsWriteOutcome.REJECTED, actualRevision: state.revision,
        message: 'Host 不接受对这项设置的写入（可能是只读来源，例如环境变量或文件基线）。'
      };
    }
    if (!this.unaryReady) {
      return {
        outcome: SettingsWriteOutcome.FAILED, actualRevision: state.revision,
        message: '尚未连接 Host，改动没有生效。请先完成连接后重试。'
      };
    }

    const args: Object = settingsMutateArgs(parts.ns, parts.fieldPath, value, state.revision);
    const result: RpcResult = await this.conn.call(SETTINGS_MUTATE_ENDPOINT, args);
    if (result.ok) {
      // 【为什么写成功后要整页重拉，而不是用回复里的视图局部替换】
      //   局部替换只在「界面当前持有的视图确实来自 Host」时才安全。
      //   而写操作前后可能已经被其它刷新（定时列表刷新、事件触发的重载）改过
      //   `settingsGroups`，此时局部替换会把旧的分组原样保留下来——
      //   表现就是「Host 说写入成功、界面值却没变」，而且**不报错**。
      //   实测就踩到了：写了两次，第二次界面仍显示旧值。
      //   整页重拉的代价是一次 RPC；换来的是「界面一定等于 Host 的当前状态」这个不变量。
      await this.refreshSettings();
      this.record(`settings/mutate ok ${key}`);
      this.notify();
      return {
        outcome: SettingsWriteOutcome.OK, actualRevision: this.namespaceState(parts.ns) === undefined
          ? state.revision : (this.namespaceState(parts.ns) as SettingsNamespaceState).revision,
        message: `已写入 ${key}。`
      };
    }

    const failure: RemoteFailure | undefined = result.error;
    const code: string = failure === undefined ? 'unknown' : failure.code;
    if (code === SETTINGS_CONFLICT) {
      const actual: number = this.conflictActualRevision(failure);
      this.record(`settings/mutate conflict ${key} expected=${state.revision} actual=${actual}`);
      // 冲突后必须刷新：用户手上的界面已经过期，让他们在旧值上继续改只会连撞冲突
      await this.refreshSettings();
      return {
        outcome: SettingsWriteOutcome.CONFLICT, actualRevision: actual,
        message: '这项设置已被其他客户端改过，你的界面是旧的。已为你重新读取最新值，请确认后再改一次。'
      };
    }
    if (code === SETTINGS_REJECTED) {
      this.record(`settings/mutate rejected ${key}`);
      await this.refreshSettings();
      return {
        outcome: SettingsWriteOutcome.REJECTED, actualRevision: state.revision,
        message: 'Host 拒绝了这个值（可能不符合该设置的类型或取值范围）。已重新读取最新值，请检查后重试。'
      };
    }
    this.record(`settings/mutate fail ${key} ${code}`);
    return {
      outcome: SettingsWriteOutcome.FAILED, actualRevision: state.revision,
      message: `写入未生效：${friendlyFailure(code, failure === undefined ? '' : failure.message)}`
    };
  }

  /**
   * 删除一个 Host 设置项在**用户层**的取值（`settings/mutate` 的 `unset`）。
   *
   * 语义是「恢复默认」而不是「清空」：实测该键的用户层被移除后，
   * 值回落到 schema 默认（`.research/protocol/probe-deep-path.mjs`）。
   * 这一点必须在界面文案上说清——用户以为自己在清空、实际在恢复默认
   * （或反过来）都会造成困惑。
   */
  async unsetSetting(key: string): Promise<SettingsWriteResult> {
    const parts: SettingsKeyParts | undefined = splitSettingKey(key);
    if (parts === undefined) {
      return {
        outcome: SettingsWriteOutcome.FAILED, actualRevision: -1,
        message: `设置项标识「${key}」无法解析出命名空间，已拒绝操作。`
      };
    }
    const state: SettingsNamespaceState | undefined = this.namespaceState(parts.ns);
    if (state === undefined) {
      return {
        outcome: SettingsWriteOutcome.FAILED, actualRevision: -1,
        message: `Host 上没有名为「${parts.ns}」的设置命名空间。请重新连接以刷新设置清单。`
      };
    }
    if (!state.writable) {
      return {
        outcome: SettingsWriteOutcome.REJECTED, actualRevision: state.revision,
        message: 'Host 不接受对这项设置的写入（可能是只读来源）。'
      };
    }
    if (!this.unaryReady) {
      return {
        outcome: SettingsWriteOutcome.FAILED, actualRevision: state.revision,
        message: '尚未连接 Host，未做改动。请先完成连接后重试。'
      };
    }
    const args: Object = settingsUnsetArgs(parts.ns, parts.fieldPath, state.revision);
    const result: RpcResult = await this.conn.call(SETTINGS_MUTATE_ENDPOINT, args);
    if (result.ok) {
      await this.refreshSettings();
      this.record(`settings/unset ok ${key}`);
      this.notify();
      return { outcome: SettingsWriteOutcome.OK, actualRevision: state.revision, message: `已恢复 ${key} 的默认值。` };
    }
    const failure: RemoteFailure | undefined = result.error;
    const code: string = failure === undefined ? 'unknown' : failure.code;
    if (code === SETTINGS_CONFLICT) {
      const actual: number = this.conflictActualRevision(failure);
      this.record(`settings/unset conflict ${key} expected=${state.revision} actual=${actual}`);
      await this.refreshSettings();
      return {
        outcome: SettingsWriteOutcome.CONFLICT, actualRevision: actual,
        message: '这项设置已被其他客户端改过，你的界面是旧的。已重新读取最新值，请确认后再操作。'
      };
    }
    if (code === SETTINGS_REJECTED) {
      this.record(`settings/unset rejected ${key}`);
      await this.refreshSettings();
      return {
        outcome: SettingsWriteOutcome.REJECTED, actualRevision: state.revision,
        message: 'Host 拒绝了这个操作（该键可能不允许删除，或是必填项）。已重新读取最新值。'
      };
    }
    this.record(`settings/unset fail ${key} ${code}`);
    return {
      outcome: SettingsWriteOutcome.FAILED, actualRevision: state.revision,
      message: `未生效：${friendlyFailure(code, failure === undefined ? '' : failure.message)}`
    };
  }

  /**
   * 设置**默认模型**（E96，对齐官方 web）。
   *
   * 【为什么是这三个字段】`settings/describe` 里 `agent-default-model` 是一个**结构化命名空间**：
   * `{"provider": string(required), "model": string(required), "reasoningEffort": string}`，
   * `value/base/user` 三层合并。它不像其它命名空间那样暴露成一串"设置项"，
   * 所以设置页的通用渲染看不到它——**这就是模型页此前"选不了模型"的根因**。
   *
   * 【为什么分三次写】上游 `settings/mutate` 的语义就是"一次一个字段的 set"
   * （官方的编辑卡片也是每个改动字段一次 set）。每次失败都**如实回报**，
   * 不做乐观更新：半写成功的状态由 Host 的 revision 与随后的 describe 兜住。
   *
   * 【推理强度为什么跟模型一起写】它是**模型的能力**（`reasoningEfforts` 因模型而异），
   * 换模型时把旧档位带过去可能不被接受，所以调用方应在换模型时给出该模型支持的档位。
   */
  async setDefaultModel(provider: string, model: string, effort: string): Promise<string> {
    const host: number = this.hostRevision;
    if (provider.length === 0 || model.length === 0) {
      return '未选择模型：provider 与 model 都不能为空。';
    }
    const fields: string[] = ['provider', 'model'];
    const values: string[] = [provider, model];
    if (effort.length > 0) {
      fields.push('reasoningEffort');
      values.push(effort);
    }
    const done: string[] = [];
    for (let i = 0; i < fields.length; i++) {
      const res: SettingsWriteResult = await this.writeSetting(`agent-default-model.${fields[i]}`, values[i]);
      // 中途切换主机后，绝不能把剩余字段写到新的设置命名空间。
      if (host !== this.hostRevision) { return ''; }
      if (res.outcome !== SettingsWriteOutcome.OK) {
        this.lastError = res.message;
        this.notify();
        return `默认模型只写成了 ${done.length > 0 ? done.join('、') : '0'} 个字段：${res.message}`;
      }
      done.push(fields[i]);
    }
    // 默认模型变了 ⇒ 模型目录里的 defaultSelection 也会变：重拉静态事实让界面同步
    await this.loadStaticFacts();
    if (host !== this.hostRevision) { return ''; }
    this.record(`默认模型 → ${provider}/${model}${effort.length > 0 ? ` · ${effort}` : ''}`);
    this.notify();
    return `默认模型已设为 ${provider} / ${model}${effort.length > 0 ? ` · 推理强度 ${effort}` : ''}。新会话会用它。`;
  }

  /** 重新拉一次 `settings/describe`（只刷新设置页与凭据，不做其它副作用） */
  async refreshSettings(): Promise<void> {
    const host: number = this.hostRevision;
    const read: number = ++this.settingsReadId;
    const empty: Record<string, Object> = {};
    const args: Object | undefined = argsFor(SETTINGS_DESCRIBE_ENDPOINT, empty as Object);
    if (args === undefined) {
      return;
    }
    const described: RpcResult = await this.conn.call(SETTINGS_DESCRIBE_ENDPOINT, args);
    if (!described.ok || host !== this.hostRevision || read < this.appliedSettingsReadId) {
      return;
    }
    this.applySettingsDescribe(described.value, read);
    this.notify();
  }

  /**
   * 写入一份凭据（`credentials/set`）。
   *
   * 【本客户端**绝不保存**这份明文】它只在一次 `set` 调用里存在，
   * 之后立刻从内存里消失（D1 §11.5 S3/S4：端侧不保存也不显示明文值）。
   * 真正持有它的是 Host 的凭据存储。
   *
   * 【成功回复是 `{ok:true}`——没有 `value` 键】不能用「有没有 value」判成败：
   * 那会把每一次成功都判为畸形响应（D2b §4.1 / D2 §8.7.6 缺陷 2）。
   * 解析层已按键存在性处理，这里只看 `result.ok`。
   *
   * @param ref - 凭据引用（实测编码：`path.join('.')`，**不带命名空间前缀**）
   * @param value - 明文值；调用方用完即弃，不要存进任何状态
   */
  async setCredential(ref: string, value: string): Promise<CredentialWriteResult> {
    if (ref.length === 0 || value.length === 0) {
      return { ok: false, message: '凭据引用或值不能为空。' };
    }
    if (!this.unaryReady) {
      return { ok: false, message: '尚未连接 Host，值没有写入。请先完成连接后重试。' };
    }
    const args: Record<string, Object> = {};
    args['ref'] = ref;
    args['value'] = value;
    const result: RpcResult = await this.conn.call(CREDENTIALS_SET_ENDPOINT, args as Object);
    if (result.ok) {
      // 写完立刻回读状态：界面要显示的是**Host 的实际状态**，
      // 而不是「我们认为写成功了」。实测 `source` 会变成写入目标（如 `file`）。
      await this.refreshCredentials();
      this.record(`credentials/set ok ${ref} 快照已配置=${this.countConfiguredCredentials()}`);
      this.notify();
      return { ok: true, message: `已写入 ${ref}。明文没有留在本机。` };
    }
    const failure: RemoteFailure | undefined = result.error;
    const code: string = failure === undefined ? 'unknown' : failure.code;
    this.record(`credentials/set fail ${ref} ${code}`);
    if (code === CREDENTIAL_REJECTED) {
      // 上游只回传 `ref`，不回传任何值——这里也不能把它打印出来
      return {
        ok: false,
        message: `${ref} 被 Host 拒绝：可能是只读来源（例如环境变量）遮蔽了这个引用。`
          + '请在 Host 侧检查该引用的来源后重试。'
      };
    }
    return { ok: false, message: `写入未生效：${friendlyFailure(code, failure === undefined ? '' : failure.message)}` };
  }

  /**
   * 按**路径**写一个设置命名空间里的值（`settings/mutate` 的 `set`）。
   *
   * 【为什么不能复用 `writeSetting(key, value)`】那个接口的 key 是 `ns.field` 字符串，
   * 只能表达**一级字段**。而 pi-ai 的路由结构是
   * `providers.<route>.<field>`——路由 id 由用户起名、名字里可能含点，
   * 拼成字符串再切开必然切错（`splitSettingKey` 只切第一个点，正是为此）。
   * 这里直接收**段数组**，与线协议的 `path` 一一对应，不做任何字符串往返。
   *
   * 【为什么沿用同一个 revision 语义】`expectedRevision` 仍是必需的乐观并发令牌，
   * 省略等于放弃保护：两个客户端同时改同一命名空间时后写者会静默抹掉前一个。
   *
   * @param ns - 命名空间（如 `llm-pi-ai`）
   * @param path - 段数组（如 `['providers','wb2api','baseURL']`）
   * @param value - 待写入的值（标量以逐字段写；数组**必须整值写**，见 PiAiProviders 注释）
   */
  async writeSettingPath(ns: string, path: string[], value: Object): Promise<SettingsWriteResult> {
    if (ns.length === 0 || path.length === 0) {
      return {
        outcome: SettingsWriteOutcome.FAILED, actualRevision: -1,
        message: '写入路径为空，已拒绝（这属于本客户端的缺陷，请提交诊断报告）。'
      };
    }
    const state: SettingsNamespaceState | undefined = this.namespaceState(ns);
    if (state === undefined) {
      return {
        outcome: SettingsWriteOutcome.FAILED, actualRevision: -1,
        message: `Host 上没有名为「${ns}」的设置命名空间，已拒绝写入。请重新连接以刷新设置清单。`
      };
    }
    if (!state.writable) {
      return {
        outcome: SettingsWriteOutcome.REJECTED, actualRevision: state.revision,
        message: 'Host 不接受对这项设置的写入（可能是只读来源，例如环境变量或文件基线）。'
      };
    }
    if (!this.unaryReady) {
      return {
        outcome: SettingsWriteOutcome.FAILED, actualRevision: state.revision,
        message: '尚未连接 Host，改动没有生效。请先完成连接后重试。'
      };
    }
    const op: Record<string, Object> = {};
    op['op'] = 'set';
    op['path'] = path;
    op['value'] = value;
    const args: Record<string, Object> = {};
    args['ns'] = ns;
    args['ops'] = [op as Object];
    args['expectedRevision'] = state.revision;
    const result: RpcResult = await this.conn.call(SETTINGS_MUTATE_ENDPOINT, args as Object);
    if (result.ok) {
      // 与 writeSetting 同一条纪律：写成功后整页重拉，保证"界面 == Host 当前状态"
      await this.refreshSettings();
      this.record(`settings/mutate ok ${ns} ${path.join('.')}`);
      this.notify();
      return {
        outcome: SettingsWriteOutcome.OK,
        actualRevision: this.namespaceState(ns) === undefined
          ? state.revision : (this.namespaceState(ns) as SettingsNamespaceState).revision,
        message: `已写入 ${ns} ${path.join('.')}。`
      };
    }
    const failure: RemoteFailure | undefined = result.error;
    const code: string = failure === undefined ? 'unknown' : failure.code;
    if (code === SETTINGS_CONFLICT) {
      const actual: number = this.conflictActualRevision(failure);
      this.record(`settings/mutate conflict ${ns} ${path.join('.')} expected=${state.revision} actual=${actual}`);
      await this.refreshSettings();
      return {
        outcome: SettingsWriteOutcome.CONFLICT, actualRevision: actual,
        message: '这项设置已被其他客户端改过，你的界面是旧的。已为你重新读取最新值，请确认后再改一次。'
      };
    }
    if (code === SETTINGS_REJECTED) {
      this.record(`settings/mutate rejected ${ns} ${path.join('.')}`);
      await this.refreshSettings();
      return {
        outcome: SettingsWriteOutcome.REJECTED, actualRevision: state.revision,
        message: 'Host 拒绝了这个值（可能不符合该设置的类型或取值范围）。已重新读取最新值，请检查后重试。'
      };
    }
    this.record(`settings/mutate fail ${ns} ${path.join('.')} ${code}`);
    return {
      outcome: SettingsWriteOutcome.FAILED, actualRevision: state.revision,
      message: `写入未生效：${friendlyFailure(code, failure === undefined ? '' : failure.message)}`
    };
  }

  /**
   * 一次提交多个操作（`settings/mutate` 的 `ops[]`，共用同一个 `expectedRevision`）。
   *
   * 用于"要么都生效、要么都不生效"的多字段设置（如子智能体模型策略的 enabled + allowedModels + defaultModel）：
   * 拆成多次单字段写会在中途失败时留下 Host 拒绝的半成品配置。
   */
  async mutateSettingOps(ns: string, ops: SettingOp[]): Promise<SettingsWriteResult> {
    if (ns.length === 0 || ops.length === 0) {
      return { outcome: SettingsWriteOutcome.OK, actualRevision: -1, message: '没有需要提交的改动。' };
    }
    const state: SettingsNamespaceState | undefined = this.namespaceState(ns);
    if (state === undefined) {
      return {
        outcome: SettingsWriteOutcome.FAILED, actualRevision: -1,
        message: `Host 上没有名为「${ns}」的设置命名空间，已拒绝写入。请重新连接以刷新设置清单。`
      };
    }
    if (!state.writable) {
      return {
        outcome: SettingsWriteOutcome.REJECTED, actualRevision: state.revision,
        message: 'Host 不接受对这项设置的写入（可能是只读来源，例如环境变量或文件基线）。'
      };
    }
    if (!this.unaryReady) {
      return {
        outcome: SettingsWriteOutcome.FAILED, actualRevision: state.revision,
        message: '尚未连接 Host，改动没有生效。请先完成连接后重试。'
      };
    }
    const args: Record<string, Object> = {};
    args['ns'] = ns;
    args['ops'] = ops as Object;
    args['expectedRevision'] = state.revision;
    const result: RpcResult = await this.conn.call(SETTINGS_MUTATE_ENDPOINT, args as Object);
    if (result.ok) {
      await this.refreshSettings();
      this.record(`settings/mutate ok ${ns} ${ops.length} ops`);
      this.notify();
      return {
        outcome: SettingsWriteOutcome.OK,
        actualRevision: this.namespaceState(ns) === undefined
          ? state.revision : (this.namespaceState(ns) as SettingsNamespaceState).revision,
        message: `已保存 ${ns}（${ops.length} 项改动）。`
      };
    }
    const failure: RemoteFailure | undefined = result.error;
    const code: string = failure === undefined ? 'unknown' : failure.code;
    if (code === SETTINGS_CONFLICT) {
      const actual: number = this.conflictActualRevision(failure);
      this.record(`settings/mutate conflict ${ns} expected=${state.revision} actual=${actual}`);
      await this.refreshSettings();
      return {
        outcome: SettingsWriteOutcome.CONFLICT, actualRevision: actual,
        message: '这项设置已被其他客户端改过，你的界面是旧的。已为你重新读取最新值，请确认后再改一次。'
      };
    }
    if (code === SETTINGS_REJECTED) {
      this.record(`settings/mutate rejected ${ns}`);
      await this.refreshSettings();
      return {
        outcome: SettingsWriteOutcome.REJECTED, actualRevision: state.revision,
        message: 'Host 拒绝了这个值（可能不符合该设置的类型或取值范围）。已重新读取最新值，请检查后重试。'
      };
    }
    this.record(`settings/mutate fail ${ns} ${code}`);
    return {
      outcome: SettingsWriteOutcome.FAILED, actualRevision: state.revision,
      message: `写入未生效：${friendlyFailure(code, failure === undefined ? '' : failure.message)}`
    };
  }

  /**
   * 删除一个设置命名空间里的路径取值（`settings/mutate` 的 `unset`）。
   *
   * `unset` 的语义是**回落 schema 默认**，不是"设为 null"（`null` 在若干 schema 里
   * 是合法取值）。界面上必须说成"恢复默认"——把两者混为一谈会让用户以为自己清空了、
   * 实际只是回到默认（或反过来）。
   */
  async unsetSettingPath(ns: string, path: string[]): Promise<SettingsWriteResult> {
    if (ns.length === 0 || path.length === 0) {
      return { outcome: SettingsWriteOutcome.FAILED, actualRevision: -1, message: '删除路径为空，已拒绝。' };
    }
    const state: SettingsNamespaceState | undefined = this.namespaceState(ns);
    if (state === undefined) {
      return {
        outcome: SettingsWriteOutcome.FAILED, actualRevision: -1,
        message: `Host 上没有名为「${ns}」的设置命名空间，未做改动。`
      };
    }
    if (!state.writable) {
      return {
        outcome: SettingsWriteOutcome.REJECTED, actualRevision: state.revision,
        message: 'Host 不接受对这项设置的写入（可能是只读来源）。'
      };
    }
    if (!this.unaryReady) {
      return {
        outcome: SettingsWriteOutcome.FAILED, actualRevision: state.revision,
        message: '尚未连接 Host，未做改动。请先完成连接后重试。'
      };
    }
    const op: Record<string, Object> = {};
    op['op'] = 'unset';
    op['path'] = path;
    const args: Record<string, Object> = {};
    args['ns'] = ns;
    args['ops'] = [op as Object];
    args['expectedRevision'] = state.revision;
    const result: RpcResult = await this.conn.call(SETTINGS_MUTATE_ENDPOINT, args as Object);
    if (result.ok) {
      await this.refreshSettings();
      this.record(`settings/unset ok ${ns} ${path.join('.')}`);
      this.notify();
      return { outcome: SettingsWriteOutcome.OK, actualRevision: state.revision,
        message: `已恢复 ${ns} ${path.join('.')} 的默认值。` };
    }
    const failure: RemoteFailure | undefined = result.error;
    const code: string = failure === undefined ? 'unknown' : failure.code;
    this.record(`settings/unset fail ${ns} ${path.join('.')} ${code}`);
    if (code === SETTINGS_CONFLICT) {
      const actual: number = this.conflictActualRevision(failure);
      await this.refreshSettings();
      return {
        outcome: SettingsWriteOutcome.CONFLICT, actualRevision: actual,
        message: '这项设置已被其他客户端改过，你的界面是旧的。已为你重新读取最新值，请确认后再操作。'
      };
    }
    if (code === SETTINGS_REJECTED) {
      await this.refreshSettings();
      return {
        outcome: SettingsWriteOutcome.REJECTED, actualRevision: state.revision,
        message: 'Host 拒绝了这个操作（该键可能不允许删除，或是必填项）。已重新读取最新值。'
      };
    }
    return {
      outcome: SettingsWriteOutcome.FAILED, actualRevision: state.revision,
      message: `未生效：${friendlyFailure(code, failure === undefined ? '' : failure.message)}`
    };
  }

  /** 当前主机报告的模型提供方重试策略目标（返回数组副本；元素为只读投影对象）。 */
  retryTargets(): RetryTarget[] {
    return this.retryTargetList.slice();
  }

  /**
   * 写入某个模型提供方的重试策略（原子 settings/mutate，只改 retryPolicy 子树）。
   *
   * policy 为 undefined 表示 unset：恢复继承基线，而不是把值设为 null。
   * 写入前核对连接、宿主身份、当前投影中的路径、版本、可写性与字段合法性；
   * 写入中切换宿主时丢弃迟到结果，不把旧宿主的状态套到新宿主上。
   */
  async writeRetryPolicy(target: RetryTarget, policy?: RetryPolicy): Promise<SettingsWriteResult> {
    const host: number = this.hostRevision;
    if (!this.unaryReady) {
      return {
        outcome: SettingsWriteOutcome.FAILED, actualRevision: -1,
        message: '尚未连接 Host，重试策略没有生效。请先完成连接后重试。'
      };
    }
    if (target === undefined || target.ns.length === 0 || target.path.length === 0) {
      return {
        outcome: SettingsWriteOutcome.FAILED, actualRevision: -1,
        message: '重试策略目标路径为空，已拒绝写入（这属于本客户端的缺陷，请提交诊断报告）。'
      };
    }
    let pathValid: boolean = target.path[target.path.length - 1] === 'retryPolicy';
    for (let i = 0; i < target.path.length; i++) {
      if (target.path[i].length === 0) { pathValid = false; }
    }
    if (!pathValid) {
      return {
        outcome: SettingsWriteOutcome.FAILED, actualRevision: -1,
        message: '重试策略写入路径必须指向 retryPolicy，已拒绝写入。'
      };
    }
    let actual: RetryTarget | undefined = undefined;
    for (let i = 0; i < this.retryTargetList.length; i++) {
      const candidate: RetryTarget = this.retryTargetList[i];
      if (candidate.ns !== target.ns || candidate.path.length !== target.path.length) { continue; }
      let samePath: boolean = true;
      for (let j = 0; j < candidate.path.length; j++) {
        if (candidate.path[j] !== target.path[j]) { samePath = false; }
      }
      if (samePath) { actual = candidate; }
    }
    if (actual === undefined) {
      return {
        outcome: SettingsWriteOutcome.FAILED, actualRevision: -1,
        message: 'Host 没有报告这个提供方的重试策略（可能已更换宿主或尚未刷新设置），已拒绝写入。请重新读取设置。'
      };
    }
    if (policy !== undefined && !validRetryPolicy(policy, actual.base)) {
      return {
        outcome: SettingsWriteOutcome.REJECTED, actualRevision: actual.revision,
        message: '重试策略字段不合法：请检查模式、重试次数、错误码与退避参数。'
      };
    }
    const state: SettingsNamespaceState | undefined = this.namespaceState(actual.ns);
    if (state === undefined) {
      return {
        outcome: SettingsWriteOutcome.FAILED, actualRevision: -1,
        message: `Host 上没有名为「${actual.ns}」的设置命名空间，已拒绝写入。请重新连接以刷新设置清单。`
      };
    }
    if (!actual.writable || !state.writable) {
      return {
        outcome: SettingsWriteOutcome.REJECTED, actualRevision: actual.revision,
        message: 'Host 不接受对这项设置的写入（可能是只读来源，例如环境变量或文件基线）。'
      };
    }
    if (target.revision !== actual.revision || state.revision !== actual.revision ||
      target.writable !== actual.writable) {
      return {
        outcome: SettingsWriteOutcome.CONFLICT, actualRevision: actual.revision,
        message: '这项设置已被其他客户端改过，你的界面是旧的。请重新读取最新值后再改一次。'
      };
    }
    const revision: number = actual.revision;
    const op: RetryMutateOp = policy === undefined
      ? { op: 'unset', path: actual.path }
      : { op: 'set', path: actual.path, value: retryPolicyPayload(policy) };
    const ops: RetryMutateOp[] = [op];
    const args: RetryMutateArgs = { ns: actual.ns, ops: ops, expectedRevision: revision };
    const result: RpcResult = await this.conn.call(SETTINGS_MUTATE_ENDPOINT, args);
    if (host !== this.hostRevision) {
      return {
        outcome: SettingsWriteOutcome.FAILED, actualRevision: -1,
        message: '已切换 Host，这次重试策略写入的结果已丢弃。请重新读取当前 Host 的设置。'
      };
    }
    if (result.ok) {
      const appliedBefore: number = this.settingsAppliedCount;
      await this.refreshSettings();
      if (host !== this.hostRevision) {
        return {
          outcome: SettingsWriteOutcome.FAILED, actualRevision: -1,
          message: '已切换 Host，这次重试策略写入的结果已丢弃。请重新读取当前 Host 的设置。'
        };
      }
      if (this.settingsAppliedCount <= appliedBefore) {
        this.record(`settings/mutate ok ${actual.ns} ${actual.path.join('.')} 回读未刷新`);
        return {
          outcome: SettingsWriteOutcome.FAILED, actualRevision: revision,
          message: '重试策略写入后未能重新读取 Host 设置（或回读结果是旧回包），无法确认改动已生效。请刷新设置后确认。'
        };
      }
      const refreshedState: SettingsNamespaceState | undefined = this.namespaceState(actual.ns);
      if (refreshedState === undefined) {
        this.record(`settings/mutate ok ${actual.ns} ${actual.path.join('.')} 回读缺少命名空间`);
        return {
          outcome: SettingsWriteOutcome.FAILED, actualRevision: -1,
          message: '写入后 Host 不再报告该设置命名空间，无法确认重试策略已生效。请重新连接并检查设置。'
        };
      }
      const refreshed: RetryTarget | undefined = findRetryTarget(this.retryTargetList, actual.ns, actual.path);
      if (refreshed === undefined) {
        this.record(`settings/mutate ok ${actual.ns} ${actual.path.join('.')} 回读缺少目标`);
        return {
          outcome: SettingsWriteOutcome.CONFLICT, actualRevision: refreshedState.revision,
          message: '写入后回读的设置中找不到这个提供方的重试策略（可能已被其他客户端移除或配置已变化）。已拒绝视为成功，请重新读取设置后确认。'
        };
      }
      if (refreshed.revision !== refreshedState.revision) {
        this.record(`settings/mutate ok ${actual.ns} ${actual.path.join('.')} 回读版本不一致`);
        return {
          outcome: SettingsWriteOutcome.FAILED, actualRevision: refreshed.revision,
          message: '写入后回读的重试策略版本与设置命名空间不一致，回包可能已过期。请重新读取设置后确认。'
        };
      }
      const reflected: boolean = policy === undefined
        ? refreshed.user === undefined
        : sameRetryPolicy(refreshed.user, policy);
      const unchanged: boolean = policy === undefined
        ? actual.user === undefined
        : actual.user !== undefined && sameRetryPolicy(actual.user, policy);
      if (!reflected || refreshed.revision < revision || (!unchanged && refreshed.revision === revision)) {
        this.record(`settings/mutate ok ${actual.ns} ${actual.path.join('.')} 回读不一致 expected=${revision} actual=${refreshed.revision}`);
        return {
          outcome: SettingsWriteOutcome.CONFLICT, actualRevision: refreshed.revision,
          message: '写入后回读的重试策略仍与预期不一致（可能已被其他客户端修改，或回读仍是旧值）。已拒绝视为成功，请重新读取设置后确认。'
        };
      }
      this.record(`settings/mutate ok ${actual.ns} ${actual.path.join('.')}`);
      this.notify();
      return {
        outcome: SettingsWriteOutcome.OK, actualRevision: refreshed.revision,
        message: policy === undefined
          ? `已恢复 ${actual.label} 的重试策略继承。`
          : `已写入 ${actual.label} 的重试策略。`
      };
    }
    const failure: RemoteFailure | undefined = result.error;
    const code: string = failure === undefined ? 'unknown' : failure.code;
    if (code === SETTINGS_CONFLICT) {
      const actualRev: number = this.conflictActualRevision(failure);
      this.record(`settings/mutate conflict ${actual.ns} ${actual.path.join('.')} expected=${revision} actual=${actualRev}`);
      await this.refreshSettings();
      if (host !== this.hostRevision) {
        return {
          outcome: SettingsWriteOutcome.FAILED, actualRevision: -1,
          message: '已切换 Host，这次重试策略写入的结果已丢弃。请重新读取当前 Host 的设置。'
        };
      }
      return {
        outcome: SettingsWriteOutcome.CONFLICT, actualRevision: actualRev,
        message: '这项设置已被其他客户端改过，你的界面是旧的。已为你重新读取最新值，请确认后再改一次。'
      };
    }
    if (code === SETTINGS_REJECTED) {
      this.record(`settings/mutate rejected ${actual.ns} ${actual.path.join('.')}`);
      await this.refreshSettings();
      if (host !== this.hostRevision) {
        return {
          outcome: SettingsWriteOutcome.FAILED, actualRevision: -1,
          message: '已切换 Host，这次重试策略写入的结果已丢弃。请重新读取当前 Host 的设置。'
        };
      }
      return {
        outcome: SettingsWriteOutcome.REJECTED, actualRevision: revision,
        message: 'Host 拒绝了这个重试策略（可能不符合该设置的字段约束）。已重新读取最新值，请检查后重试。'
      };
    }
    this.record(`settings/mutate fail ${actual.ns} ${actual.path.join('.')} ${code}`);
    return {
      outcome: SettingsWriteOutcome.FAILED, actualRevision: revision,
      message: `写入未生效：${friendlyFailure(code, failure === undefined ? '' : failure.message)}`
    };
  }

  /**
   * 删除一份凭据（`credentials/unset`）。
   *
   * 【为什么需要显式确认】这是**破坏性**操作：Host 侧的值会被删除，
   * 依赖它的功能（例如联网搜索）会立刻失效。调用方必须来自一次明确的用户确认。
   */
  async unsetCredential(ref: string): Promise<CredentialWriteResult> {
    if (ref.length === 0) {
      return { ok: false, message: '凭据引用不能为空。' };
    }
    if (!this.unaryReady) {
      return { ok: false, message: '尚未连接 Host，未做改动。请先完成连接后重试。' };
    }
    const args: Record<string, Object> = {};
    args['ref'] = ref;
    const result: RpcResult = await this.conn.call(CREDENTIALS_UNSET_ENDPOINT, args as Object);
    if (result.ok) {
      await this.refreshCredentials();
      this.record(`credentials/unset ok ${ref} 快照已配置=${this.countConfiguredCredentials()}`);
      this.notify();
      return { ok: true, message: `已清除 ${ref}。` };
    }
    const failure: RemoteFailure | undefined = result.error;
    const code: string = failure === undefined ? 'unknown' : failure.code;
    this.record(`credentials/unset fail ${ref} ${code}`);
    if (code === CREDENTIAL_REJECTED) {
      return { ok: false, message: `${ref} 被 Host 拒绝删除：该引用由只读来源提供。` };
    }
    return { ok: false, message: `清除未生效：${friendlyFailure(code, failure === undefined ? '' : failure.message)}` };
  }

  /** 已配置的凭据数（诊断用；凭据写入后界面没变时靠它区分「Host 说没配置」与「我们没刷新」） */
  private countConfiguredCredentials(): number {
    let configured: number = 0;
    for (let i = 0; i < this.credentials.length; i++) {
      if (this.credentials[i].configured) {
        configured++;
      }
    }
    return configured;
  }

  /** 重新拉一次凭据状态（`settings/describe` 取 refs → `credentials/describe` 取状态） */
  async refreshCredentials(): Promise<void> {
    if (this.credentialRefs.length === 0) {
      this.credentials = [];
      return;
    }
    const credArgs: Record<string, Object> = {};
    credArgs['refs'] = this.refNames(this.credentialRefs);
    const creds: RpcResult = await this.conn.call(CREDENTIALS_DESCRIBE_ENDPOINT, credArgs as Object);
    if (creds.ok) {
      this.credentials = projectCredentials(creds.value, this.credentialRefs);
      // 记下**回读到的**状态：凭据写入成功但界面没变时，这行是唯一能区分
      // 「Host 说没配置」与「我们没刷新」的证据（实测靠它定位过）。
      let configured: number = 0;
      for (let i = 0; i < this.credentials.length; i++) {
        if (this.credentials[i].configured) {
          configured++;
        }
      }
      this.record(`credentials 回读 refs=${this.credentialRefs.length} 已配置=${configured}`);
    } else {
      const f = creds.error;
      this.record(`credentials 回读失败 ${f === undefined ? '?' : f.code}`);
    }
  }

  /** 在命名空间台账里找写状态 */
  private namespaceState(ns: string): SettingsNamespaceState | undefined {
    for (let i = 0; i < this.namespaceStates.length; i++) {
      if (this.namespaceStates[i].ns === ns) {
        return this.namespaceStates[i];
      }
    }
    return undefined;
  }


  /** 从冲突错误的 details 里取实际 revision（取不到返回 -1，不猜） */
  private conflictActualRevision(failure: RemoteFailure | undefined): number {
    if (failure === undefined) {
      return -1;
    }
    const details: Object | undefined = failure.details;
    if (details === undefined) {
      return -1;
    }
    return getNumber(details, 'actual') ?? -1;
  }

  /** 把一次 `settings/describe` 回复应用到设置页与凭据页 */
  private applySettingsDescribe(value: Object | undefined, read: number): void {
    if (read < this.appliedSettingsReadId) { return; }
    this.appliedSettingsReadId = read;
    const ns: string = 'agent-preset-registry';
    const previous: number = this.namespaceState(ns)?.revision ?? -1;
    const entries: SettingsGroupEntry[] = projectSettingsEntries(value);
    const groups: SettingGroup[] = [];
    const states: SettingsNamespaceState[] = [];
    for (let i = 0; i < entries.length; i++) {
      groups.push(entries[i].group);
      states.push(entries[i].state);
    }
    this.settingsGroups = groups;
    this.namespaceStates = states;
    // 重试策略目标随同一次 describe 更新，只保留当前主机的投影。
    this.retryTargetList = projectRetryTargets(value);
    this.settingsAppliedCount++;
    // WebUI 写入后，settings/describe 是配置，真正生效的默认项由 agentPresets/list 给出。
    // 只在读过名单且预设命名空间发生变化时更新，避免无关设置触发额外请求。
    if (this.presetRows.length > 0 && previous !== (this.namespaceState(ns)?.revision ?? -1)) {
      this.refreshAgentPresets().catch((_err: Object): void => {});
    }
    // pi-ai 路由与协议候选单独投影（见 HubSnapshot.piAiProviders 的说明）
    this.applyPiAiDescribe(value);
    this.applySubagentPolicyDescribe(value);
    this.applyWebSettingsDescribe(value);
    this.describeWritable = value === undefined ? false : getBoolean(value, 'writable') === true;
    this.permissionSettings = projectPermissionSettings(value);
    const refs: CredentialRefInfo[] = projectCredentialRefs(value);
    this.credentialRefs = refs;
  }

  /**
   * 从同一次 `settings/describe` 回复里取出 pi-ai 的**路由视图**与**协议候选**。
   *
   * 【为什么两件事一起做】它们来自同一个命名空间对象、同一次回复：
   * 路由在 `value.providers`，协议在 `schema.refs`。分两处读会让"界面显示的协议候选"
   * 与"当前路由值"可能来自不同的 revision。
   *
   * 【不做任何兜底编码】命名空间不在（旧核心/未挂载）或形状不认识时，两者都如实置空：
   * 界面据此显示"Host 没有报告"，而不是画一个空的可添加列表（那会像"没有可加的"）。
   */
  private applyPiAiDescribe(value: Object | undefined): void {
    const namespaces: Object[] | undefined = value === undefined
      ? undefined : getArray(value, 'namespaces');
    let ns: Object | undefined = undefined;
    if (namespaces !== undefined) {
      for (let i = 0; i < namespaces.length; i++) {
        if (getString(namespaces[i], 'ns') === PIAI_SETTINGS_NS) {
          ns = namespaces[i];
        }
      }
    }
    if (ns === undefined) {
      this.piAiViews = [];
      this.piAiProtocolList = [];
      this.piAiReasoningLevelList = [];
      return;
    }
    const providers: Object | undefined = fieldOf(fieldOf(ns, 'value'), 'providers');
    this.piAiViews = projectPiAiProviders(providers);
    const schema: Object | undefined = fieldOf(ns, 'schema');
    this.piAiProtocolList = schema === undefined
      ? [] : piAiProtocolChoices(fieldOf(schema, 'refs'), getNumber(schema, 'uid') ?? 0);
    this.piAiReasoningLevelList = schema === undefined
      ? [] : piAiReasoningLevelChoices(fieldOf(schema, 'refs'), getNumber(schema, 'uid') ?? 0);
  }

  /**
   * 从同一次 `settings/describe` 回复里取子智能体模型策略（`subagent-model-selection-settings`）。
   * 命名空间不在（旧核心/未挂载）时按缺省视图处理：关闭、无白名单、继承父路由。
   */
  private applySubagentPolicyDescribe(value: Object | undefined): void {
    const namespaces: Object[] | undefined = value === undefined
      ? undefined : getArray(value, 'namespaces');
    let ns: Object | undefined = undefined;
    if (namespaces !== undefined) {
      for (let i = 0; i < namespaces.length; i++) {
        if (getString(namespaces[i], 'ns') === SUBAGENT_MODEL_SELECTION_NS) {
          ns = namespaces[i];
        }
      }
    }
    this.subagentPolicyState = projectSubagentPolicy(ns === undefined ? undefined : fieldOf(ns, 'value'));
  }

  /**
   * 从同一次 `settings/describe` 回复里取网页搜索与获取设置：
   * `web`（提供方选择）、`web-deepseek-api`（Search/Fetch API）、`web-search-deepseek`（旧版 Messages 搜索）。
   * 任一命名空间不在时按 Host 默认值投影。
   */
  private applyWebSettingsDescribe(value: Object | undefined): void {
    const namespaces: Object[] | undefined = value === undefined
      ? undefined : getArray(value, 'namespaces');
    let webNs: Object | undefined = undefined;
    let apiNs: Object | undefined = undefined;
    let legacyNs: Object | undefined = undefined;
    if (namespaces !== undefined) {
      for (let i = 0; i < namespaces.length; i++) {
        const name: string = getString(namespaces[i], 'ns') ?? '';
        if (name === WEB_NS) {
          webNs = namespaces[i];
        } else if (name === WEB_API_NS) {
          apiNs = namespaces[i];
        } else if (name === WEB_SEARCH_NS) {
          legacyNs = namespaces[i];
        }
      }
    }
    this.webSettingsState = projectWebSettings(
      webNs === undefined ? undefined : fieldOf(webNs, 'value'),
      apiNs === undefined ? undefined : fieldOf(apiNs, 'value'),
      legacyNs === undefined ? undefined : fieldOf(legacyNs, 'value'));
  }

  /**
   * 线协议只认**引用名数组**（`credentials/describe` 的 `refs`），而内存里我们多带了
   * 命名空间与提供方 id（E96：用来把密钥挂到"提供方"上）。这个映射只此一处，
   * 免得两处各写一遍、日后又对不上。
   */
  private refNames(refs: CredentialRefInfo[]): string[] {
    const out: string[] = [];
    for (let i = 0; i < refs.length; i++) {
      out.push(refs[i].ref);
    }
    return out;
  }

  /**
   * 设置建会话用的默认工作区并**向 Host 注册它**（E98）。
   *
   * 【为什么必须注册，而不只是传 cwd】`workspace/create` 的语义是"在已有目录上创建或
   * 幂等解析一个工作区"。只给 `session/create` 传 `cwd` 时，会话没有可折叠的工作区条目：
   * 真机上表现为打开会话即抛 `gateway/internal Cannot read properties of undefined
   * (reading 'kind')`（用户看到的「轨迹流失败」），`workspaceFiles/list` 也必然 `cannot list`。
   * 注册一次、把 `workspaceId` 带进建会话请求，两处都成立。
   *
   * 幂等：同一目录重复调用只会 resolve 已有工作区（回复里的 `created` 区分是新注册还是复用）。
   */
  async ensureWorkspace(dir: string): Promise<string> {
    if (dir.length === 0) {
      return '未提供工作区目录：保持 Host 默认行为。';
    }
    if (this.workspaceId.length > 0 && this.workspacePath === dir) {
      return `工作区已就绪：${dir}`;
    }
    if (!this.unaryReady) {
      return '尚未连接 Host，工作区未注册。';
    }
    const host: number = this.hostRevision;
    const selection: number = ++this.workspaceSelectionEpoch;
    /*
     * 【不要把 body 手工包成 `{request: …}`】`dshcompat.buildArgs` 对 `ArgsShape.REQUEST`
     * 的端点**自己会包一层**（`{'request': body}`）。这里若再包一次，宿主收到的是
     * `request.request`，于是 `path` 变成 undefined —— 真机实测报错：
     *   `workspace/invalid-path cannot create a Workspace at "undefined"`
     * 所以这里传**内层请求对象**本身。
     */
    const inner: Record<string, Object> = {};
    inner['path'] = dir;
    const args: Object | undefined = argsFor(WORKSPACE_CREATE_ENDPOINT, inner as Object);
    if (args === undefined) {
      return '兼容面缺少工作区注册端点的参数契约（上表未生成？）。';
    }
    const result: RpcResult = await this.conn.call(WORKSPACE_CREATE_ENDPOINT, args);
    if (host !== this.hostRevision || selection !== this.workspaceSelectionEpoch) { return ''; }
    if (!result.ok) {
      const f = result.error;
      const code: string = f === undefined ? 'unknown' : f.code;
      this.record(`workspace/create fail ${code}`);
      return `工作区注册失败：${friendlyFailure(code, f === undefined ? '' : f.message)}`;
    }
    const value: Object | undefined = result.value;
    const ws: Object | undefined = value === undefined ? undefined : getRecord(value, 'workspace');
    const id: string = ws === undefined ? '' : (getString(ws, 'workspaceId') ?? '');
    const created: boolean = value === undefined ? false : getBoolean(value, 'created') === true;
    if (id.length === 0) {
      // 注册"看起来成功"但拿不到 id：如实回报，并且**不假装**后续建会话会带上它
      this.record('workspace/create ok 但没有 workspaceId');
      return '工作区注册回复里没有 workspaceId，后续建会话将退回 Host 默认行为。';
    }
    this.workspaceId = id;
    this.workspacePath = dir;
    this.record(`workspace ${created ? 'created' : 'resolved'} ${id.substring(0, 12)}`);
    this.notify();
    return `工作区已${created ? '注册' : '就绪'}：${dir}`;
  }

  /**
   * 重新订阅工作区注册表流（移动端选择/创建工作区后刷新列表）。
   * 取消旧流再开新流，等待 Host 发送 baseline；已有 baseline 时重复订阅幂等。
   */
  refreshWorkspaceRegistry(): void {
    if (!this.unaryReady) {
      return;
    }
    this.openWorkspaceStream();
  }

  /**
   * 清理**本机缓存**（E130：诊断页「清理离线缓存」此前是空实现）。
   *
   * 【清什么、不清什么】只清我们自己攒下的东西：旁路日志、未识别事件清单、
   * 缓存的会话/轨迹/待决视图。**不碰 Host 侧任何数据**——诊断页不该有
   * "顺手删远端东西"的按钮；那类动作必须由用户在明确的语境里发起。
   * 清完立即 notify，界面读到的就是"清空后的真实状态"。
   */
  clearLocalCache(): void {
    this.historyPageRequest++;
    this.historyWindow = undefined;
    this.finishHistoryLoading();
    this.traceLines = [];
    this.unknownTypes = [];
    this.trajectoryList = [];
    if (this.sessionImageScope !== undefined) { this.invalidateSessionImageCache(); }
    this.markdownPicturePending?.clear();
    this.confirmedMentions?.clear();
    if (this.pendingCompactionSummaries !== undefined) { this.pendingCompactionSummaries.clear(); }
    this.compactionTurnEndAt = -1;
    if (this.pendingWorkflows !== undefined) { this.pendingWorkflows.clear(); }
    this.workflowTurnBoundaryAt = -1;
    this.workflowAbandonFrom = -1;
    this.workflowAbandonAt = -1;
    this.visibleCompletedTurn = 0;
    this.activity.resetInherited();
    this.activity.resetGoalTriggers();
    this.clearWaterfalls();
    this.fileBrowser?.dispose();
    this.fileBrowser = undefined;
    this.record('已清理本机缓存');
    this.notify();
  }

  /**
   * 设置建会话用的默认工作区（E98）。空串 = 交回 Host 的默认行为。
   */
  setDefaultWorkspace(dir: string): void {
    if (this.defaultWorkspace !== dir) {
      this.record(`默认工作区 ${dir.length > 0 ? dir : '(未设)'}`);
      this.defaultWorkspace = dir;
    }
  }

  /** 清除已注册工作区选择，让下一次新建会话回到 Host 默认/默认工作区 */
  clearWorkspaceSelection(): void {
    this.workspaceId = '';
    this.workspacePath = '';
    this.workspaceSelectionEpoch++;
  }

  /** 当前生效的默认工作区（诊断用；空串表示未设） */
  defaultWorkspaceDir(): string {
    return this.defaultWorkspace;
  }

  /**
   * 新建会话。
   *
   * 上游 `session/create` 的 `request` 字段**全部可选**，传 `{}` 即
   * 「用默认工作区建一个新会话」——已实测（D2 §8.7.2）：返回 `{sessionId, agentPreset}`。
   * 不传 `cwd` 是刻意的：`cwd` 由 Host 的默认工作区决定，客户端不该猜一个路径塞过去。
   *
   * 建好后立刻拉一次列表并选中它：新会话在 Host 上 `blank: true`、`title: null`，
   * 界面上会显示为「新会话 + cwd 末段」，用户马上就能往里发消息。
   *
   * @returns 新会话 id；失败或未连接时返回 undefined（错误已写入 lastError 并广播）
   */
  async createSession(agentPreset: string = '', current?: () => boolean): Promise<string | undefined> {
    if (current !== undefined && !current()) {
      return undefined;
    }
    if (!this.unaryReady) {
      this.lastError = '尚未连接 Host，无法新建会话。请先在「添加 Host」里完成连接。';
      this.notify();
      return undefined;
    }
    const host: number = this.hostRevision;
    const requested: string = agentPreset;
    if (requested.length > 0) {
      let available: boolean = false;
      if (this.presetHost === host) {
        for (let i = 0; i < this.presetRows.length; i++) {
          const row: AgentPresetRow = this.presetRows[i];
          if (row.id === requested && !row.broken) {
            available = true;
            break;
          }
        }
      }
      if (!available) {
        this.lastError = '所选 Agent 预设未在当前 Host 加载或不可用，已取消新建会话。';
        this.record(`create reject preset ${requested}`);
        this.notify();
        return undefined;
      }
    }
    // 空对象也要有声明类型：ArkTS 禁止无类型对象字面量
    const inner: Record<string, Object> = {};
    // E98：注册过的工作区是**权威**（cwd 一并带上，便于 Host 校验/回退）。
    // 真机上只传 cwd 而不注册工作区时，打开会话会抛 `…reading 'kind'`（轨迹流失败）。
    /*
     * 【E101】注册过的工作区是**权威**，而且二者**只能给一个**：真机实测 Host 会直接拒绝
     *   `gateway/bad-request session.create accepts workspaceId or cwd, not both`
     * 所以有 `workspaceId` 就只送它；没有才退回 `cwd`（都没设则不送，交回 Host 默认行为）。
     */
    if (this.workspaceId.length > 0) {
      inner['workspaceId'] = this.workspaceId;
    } else if (this.defaultWorkspace.length > 0) {
      inner['cwd'] = this.defaultWorkspace;
    }
    if (requested.length > 0) {
      inner['agentPreset'] = requested;
    }
    /*
     * 【不要把 body 手工包成 `{request: …}`（E101，真机根因）】`dshcompat.buildArgs` 对
     * `ArgsShape.REQUEST` 的端点**自己会包一层**（`{'request': body}`，见 CompatIndex.buildArgs）。
     * 这里再包一次 ⇒ 线上是 `request.request` ⇒ Host 看不到 `workspaceId`/`cwd`/`prompt` 等字段，
     * 一切"参数没生效"的现象都由此而来（真机取证：会话 `cwd` 始终是 `/`，而请求体里确实带了路径）。
     * 所以这里传**内层请求对象**本身。
     */
    const args: Object | undefined = argsFor(SESSION_CREATE_ENDPOINT, inner as Object);
    if (args === undefined) {
      this.lastError = '兼容面缺少会话创建端点的参数契约（上表未生成？）';
      this.notify();
      return undefined;
    }
    if (host !== this.hostRevision) {
      this.record('create abort host switch before call');
      return undefined;
    }
    // 守卫可为空：调用方已切走（关窗/切页/换任务）时不再发建会话 RPC，也不写错误或广播。
    if (current !== undefined && !current()) {
      this.record('create abort stale before call');
      return undefined;
    }
    const revision: number = this.hostRevision;
    const selection: string = this.selectedSessionId;
    const result: RpcResult = await this.conn.call(SESSION_CREATE_ENDPOINT, args);
    if (host !== this.hostRevision || revision !== this.hostRevision) {
      this.record('create abort host switch after call');
      return undefined;
    }
    if (current !== undefined && !current()) {
      this.record('create abort stale after call');
      return undefined;
    }
    if (!result.ok) {
      const failure = result.error;
      const code: string = failure === undefined ? 'unknown' : failure.code;
      this.lastError = `新建会话失败：${friendlyFailure(code, failure === undefined ? '' : failure.message)}`;
      this.record(`create fail ${code}`);
      this.notify();
      return undefined;
    }
    const value: Object | undefined = result.value;
    if (requested.length > 0) {
      const applied: string | undefined = value === undefined ? undefined : getString(value, 'agentPreset');
      if (applied !== requested) {
        this.lastError = `新建会话失败：所选 Agent 预设 ${requested} 未生效。`;
        this.record(`create preset mismatch ${requested} != ${applied === undefined ? '(未回包)' : applied}`);
        this.notify();
        return undefined;
      }
    }
    const sessionId: string | undefined = value === undefined ? undefined : getString(value, 'sessionId');
    this.record(`create ok ${sessionId === undefined ? '(无 sessionId)' : sessionId.substring(0, 12)}`);
    await this.refreshSessions();
    if (revision !== this.hostRevision || selection !== this.selectedSessionId) {
      return undefined;
    }
    if (current !== undefined && !current()) {
      this.record('create abort stale before select');
      return undefined;
    }
    if (sessionId !== undefined && sessionId.length > 0) {
      await this.selectSession(sessionId);
    }
    return sessionId;
  }

  /**
   * 拉取会话列表
   */
  async refreshSessions(): Promise<void> {
    const body: Record<string, Object> = {};
    const args: Object | undefined = argsFor(SESSION_LIST_ENDPOINT, body as Object);
    if (args === undefined) {
      this.lastError = '兼容面缺少会话列表端点的参数契约（上表未生成？）';
      this.notify();
      return;
    }
    const revision: number = this.hostRevision;
    const result: RpcResult = await this.conn.call(SESSION_LIST_ENDPOINT, args);
    if (revision !== this.hostRevision) {
      return;
    }
    if (!result.ok) {
      const failure = result.error;
      const code: string = failure === undefined ? 'unknown' : failure.code;
      this.lastError = `会话列表获取失败：${friendlyFailure(code, failure === undefined ? '' : failure.message)}`;
      this.record(`list fail ${code}`);
      this.notify();
      return;
    }
    const page = projectSessionList(result.value);
    if (this.confirmedTitles?.size) { this.reconcileSessionTitles(page.items); }
    this.sessions = page.items;
    if (this.fileBrowser !== undefined && !this.fileBrowser.valid()) {
      this.fileBrowser.dispose();
      this.fileBrowser = undefined;
    }
    if (this.selectedSessionId.length > 0) {
      const current = this.sessions.find((row: SessionListItem) => row.id === this.selectedSessionId);
      if (current !== undefined) { this.activity.snapshot(getRecord(current.raw, 'projections')); }
    }
    this.record(`list ok ${page.items.length} 条`);
    this.notify();
  }

  /** 运行中兜底：每 2s 拉会话列表 + session/page，补偿事件流丢失的 turn/end、工具结果与最终回答。 */
  private startRunWatch(): void {
    if (this.runWatchTimer !== -1) {
      return;
    }
    this.runWatchTimer = setInterval((): void => {
      if (this.selectedSessionId.length === 0 || !this.unaryReady
        || (!this.running && !this.turnSettling)) {
        this.stopRunWatch();
        return;
      }
      this.refreshRunFallback(this.selectedSessionId).catch((_err: Object): void => {});
    }, 2000);
  }

  private stopRunWatch(): void {
    if (this.runWatchTimer !== -1) {
      clearInterval(this.runWatchTimer);
      this.runWatchTimer = -1;
    }
  }

  /** 记录本轮基线：上一轮最后一条可见内容 + 当前用户提示词。 */
  private captureRunStart(anchor: string): void {
    this.runGeneration++;
    this.turnSettling = false;
    this.runWatchTicks = 0;
    if (anchor.trim().length > 0) {
      this.runAnchor = anchor.trim();
    }
    let lastId: string = '';
    for (let i = this.trajectoryList.length - 1; i >= 0; i--) {
      const item: TrajectoryItem = this.trajectoryList[i];
      if (item.internal) {
        continue;
      }
      if (item.kind === TrajectoryKind.MESSAGE && item.speaker === Speaker.SYSTEM) {
        continue;
      }
      lastId = item.id;
      break;
    }
    this.runBaselineId = lastId;
    if (this.runAnchor.length === 0) {
      for (let i = this.trajectoryList.length - 1; i >= 0; i--) {
        const item: TrajectoryItem = this.trajectoryList[i];
        if (!item.internal && item.kind === TrajectoryKind.MESSAGE && item.speaker === Speaker.USER) {
          this.runAnchor = item.body.trim();
          break;
        }
      }
    }
  }

  /**
   * 轨迹是否已经落到本轮最终态：
   * ① 页面里已经出现本轮提示词（防止先读到上一轮遗留回答）；
   * ② 没有仍在运行/流式的工具或消息；
   * ③ 最后一条可见内容是本轮助手回答或错误，且不再是开跑前的基线条目。
   */
  private trajectorySettled(): boolean {
    const anchor: string = this.runAnchor.trim();
    if (anchor.length > 0) {
      let matched: boolean = false;
      for (let i = 0; i < this.trajectoryList.length; i++) {
        const item: TrajectoryItem = this.trajectoryList[i];
        if (item.internal || item.kind !== TrajectoryKind.MESSAGE || item.speaker !== Speaker.USER) {
          continue;
        }
        const body: string = item.body.trim();
        if (body.length === 0) {
          continue;
        }
        if (body === anchor || body.startsWith(anchor) || anchor.startsWith(body)) {
          matched = true;
        }
      }
      if (!matched) {
        return false;
      }
    }
    let lastVisible: number = -1;
    for (let i = 0; i < this.trajectoryList.length; i++) {
      const item: TrajectoryItem = this.trajectoryList[i];
      if (item.internal) {
        continue;
      }
      if (item.kind === TrajectoryKind.MESSAGE && item.speaker === Speaker.SYSTEM) {
        continue;
      }
      lastVisible = i;
      if (item.streaming) {
        return false;
      }
      if (item.kind === TrajectoryKind.TOOL
        && (item.toolState === ToolState.PENDING || item.toolState === ToolState.RUNNING)) {
        return false;
      }
    }
    if (lastVisible < 0) {
      return false;
    }
    const last: TrajectoryItem = this.trajectoryList[lastVisible];
    if (this.runBaselineId.length > 0 && last.id === this.runBaselineId) {
      return false;
    }
    if (last.kind === TrajectoryKind.ERROR) {
      return true;
    }
    if (last.kind === TrajectoryKind.MESSAGE && last.speaker === Speaker.ASSISTANT) {
      return last.body.trim().length > 0 || last.reasoning.trim().length > 0
        || (last.assistantImages !== undefined && last.assistantImages.length > 0);
    }
    return false;
  }

  /** 立即探一次当前页面（不改变运行态）；供 turn/end 与取消后的补齐使用。 */
  private scheduleRunProbe(sessionId: string, delay: number = 250): void {
    setTimeout((): void => {
      if (this.selectedSessionId !== sessionId || !this.unaryReady) {
        return;
      }
      if (!this.running && !this.turnSettling) {
        return;
      }
      this.refreshRunFallback(sessionId).catch((_err: Object): void => {});
    }, delay);
  }

  /** 取消等一次性场景：稍后补拉一次列表与轨迹，不进入持续轮询。 */
  private refreshPageSoon(sessionId: string, delay: number = 400): void {
    setTimeout((): void => {
      this.refreshPageOnce(sessionId).catch((_err: Object): void => {});
    }, delay);
  }

  private async refreshPageOnce(sessionId: string): Promise<void> {
    if (this.selectedSessionId !== sessionId || !this.unaryReady) {
      return;
    }
    await this.refreshSessions();
    if (this.selectedSessionId !== sessionId || !this.unaryReady) {
      return;
    }
    await this.refreshTrajectoryByPage();
    this.notify();
  }

  private async refreshRunFallback(sessionId: string): Promise<void> {
    if (this.selectedSessionId !== sessionId) {
      this.stopRunWatch();
      return;
    }
    this.runWatchTicks += 1;
    await this.refreshSessions();
    if (this.selectedSessionId !== sessionId) {
      this.stopRunWatch();
      return;
    }
    let selectedRunning: boolean = true;
    let found: boolean = false;
    for (let i = 0; i < this.sessions.length; i++) {
      if (this.sessions[i].id === sessionId) {
        selectedRunning = this.sessions[i].running;
        found = true;
        break;
      }
    }
    if (this.followCancel === undefined) {
      await this.refreshTrajectoryByPage();
    }
    if (this.selectedSessionId !== sessionId) {
      this.stopRunWatch();
      return;
    }
    const settled: boolean = this.trajectorySettled();
    const hostQuiet: boolean = found && !selectedRunning;
    if (settled && (this.turnSettling || hostQuiet)) {
      this.runGeneration++;
      this.running = false;
      this.turnSettling = false;
      this.runAnchor = '';
      this.runBaselineId = '';
      this.stopRunWatch();
      try {
        await this.refreshGoal();
      } catch (e) { /* 目标刷新失败不影响历史补齐 */ }
    } else if (this.runWatchTicks > 45 && hostQuiet) {
      /* Host 明确不在跑且长时间等不到可确认的最终回答：停止轮询，避免后台空转。 */
      this.runGeneration++;
      this.running = false;
      this.turnSettling = false;
      this.runAnchor = '';
      this.runBaselineId = '';
      this.stopRunWatch();
    }
    this.notify();
  }

  /**
   * 回前台补拉（原生壳）：后台期间事件流可能被系统挂起/断开，当前轨迹与运行态会停在离开那一刻。
   * 顺序：刷新会话列表（拿最新 asOfSeq 与 running）→ 一元 session/page 整体替换轨迹 → 刷新目标。
   */
  async resumeAfterForeground(): Promise<void> {
    if (!this.unaryReady) {
      this.notify();
      return;
    }
    await this.refreshSessions();
    let selectedRunning: boolean = false;
    let found: boolean = false;
    for (let i = 0; i < this.sessions.length; i++) {
      if (this.sessions[i].id === this.selectedSessionId) {
        selectedRunning = this.sessions[i].running;
        found = true;
        break;
      }
    }
    if (this.selectedSessionId.length > 0) {
      await this.refreshTrajectoryByPage();
      try {
        await this.refreshGoal();
      } catch (e) { /* 目标读取失败不影响历史刷新 */ }
    }
    if (found) {
      this.runGeneration++;
      this.running = selectedRunning;
      if (this.running) {
        if (!this.turnSettling) {
          this.captureRunStart('');
        }
        this.startRunWatch();
      } else {
        this.turnSettling = false;
        this.runAnchor = '';
        this.runBaselineId = '';
        this.stopRunWatch();
      }
    }
    this.notify();
  }

  private scheduleSessionRefresh(): void {
    const now: number = Date.now();
    if (now - this.lastRefreshAt < SESSION_REFRESH_THROTTLE_MS) {
      if (this.refreshTimer !== -1) {
        return;
      }
      const wait: number = SESSION_REFRESH_THROTTLE_MS - (now - this.lastRefreshAt);
      this.refreshTimer = setTimeout(() => {
        this.refreshTimer = -1;
        this.lastRefreshAt = Date.now();
        this.refreshSessions();
      }, wait);
      return;
    }
    this.lastRefreshAt = now;
    this.refreshSessions();
  }

  /** 只允许明确出现在主会话列表中的普通会话。子智能体、侧话题、回退记录不提供入口。 */
  private replyForks(): Map<string, number> {
    const cuts: Map<string, number> = this.activity.replyForkSeq;
    if (cuts.size === 0) { return cuts; }
    if (this.unaryReady && this.selectedSessionId.length > 0 && this.selectedSubagentParentId.length === 0
      && this.sessions.some((row: SessionListItem): boolean => row.id === this.selectedSessionId
        && row.origin === '' && row.parentSessionId === '')) {
      return cuts;
    }
    return new Map<string, number>();
  }

  /** Explicit session-menu action only. The Host chooses the latest ended turn, never the in-flight prompt. */
  async forkLatestSession(item: SessionListItem, host: number): Promise<ActionNotice> {
    const target = this.actionSession(item, host);
    if (!target || target.blank || this.sessionActionWriter !== undefined || this.activity.forkPending) {
      return notice('session.action-unavailable');
    }
    const request: Record<string, Object> = { 'sessionId': target.id, 'allowMigration': false };
    const args = argsFor(SESSION_FORK_ENDPOINT, request);
    if (!args) { return notice('session.action-unavailable'); }
    this.sessionActionWriter = args;
    try {
      const result = await this.conn.call(SESSION_FORK_ENDPOINT, args, { allowAuthRetry: false });
      if (this.sessionActionWriter !== args || !this.actionSession(target, host)) {
        return notice('session.action-unavailable');
      }
      if (!result.ok) {
        if (result.error?.code === 'session/fork-unavailable') { return notice('session.fork-empty'); }
        if (result.error?.code === 'session/migration-required') { return notice('session.fork-open'); }
        if (result.error?.code === 'session/workspace-attach-failed') { return notice('session.fork-unattached'); }
        return notice('session.action-failed');
      }
      const child = projectSessionFork(result.value);
      if (!child || child.sessionId === target.id) { return notice('session.action-failed'); }
      return noticeWith('session.forked', 'id', child.sessionId);
    } catch (_err) {
      return notice('session.action-failed');
    } finally {
      if (this.sessionActionWriter === args) { this.sessionActionWriter = undefined; }
    }
  }

  /** 仅创建分支，打开子会话由仍在原页面的调用方决定。绝不回退为省略 atSeq 的最新轮次。 */
  async forkReply(itemId: string, atSeq: number, expectedSessionId: string = ''): Promise<string> {
    const parent: string = this.selectedSessionId;
    const owner: SessionActivity = this.activity;
    if (owner.forkPending || (expectedSessionId.length > 0 && parent !== expectedSessionId)
      || !Number.isSafeInteger(atSeq) || atSeq < 0 || this.replyForks().get(itemId) !== atSeq) {
      return '';
    }
    const message: TrajectoryItem | undefined = this.trajectoryList.find(
      (row: TrajectoryItem): boolean => row.id === itemId);
    if (message === undefined || message.kind !== TrajectoryKind.MESSAGE || message.speaker !== Speaker.ASSISTANT
      || message.internal || message.streaming || message.body.trim().length === 0) {
      return '';
    }
    const args: Object | undefined = sessionForkPayload(SESSION_FORK_ENDPOINT, parent, atSeq);
    if (args === undefined) { return ''; }
    const host: number = this.hostRevision;
    const epoch: number = this.followEpoch;
    owner.forkPending = true;
    try {
      const result: RpcResult = await this.conn.call(SESSION_FORK_ENDPOINT, args);
      if (!result.ok || parent !== this.selectedSessionId || owner !== this.activity
        || host !== this.hostRevision || epoch !== this.followEpoch || this.replyForks().get(itemId) !== atSeq) {
        return '';
      }
      const child: SessionForkValue | undefined = projectSessionFork(result.value);
      return child !== undefined && child.sessionId !== parent ? child.sessionId : '';
    } catch (err) {
      return '';
    } finally {
      owner.forkPending = false;
    }
  }

  /**
   * 选中会话并打开它的轨迹流。
   *
   * 「先取消旧 follow、再开新 follow」是硬约束：并发两条 follow 会让同一个会话的轨迹
   * 被写两遍，且抓包会看到多于一条 follow 流，直接违反 D1 §7.7.5b 的验收点。
   */
  async selectSession(sessionId: string): Promise<void> {
    // 通知或链接可能只给出子会话 id。没有可靠的父级地址时不能当作普通会话续聊。
    const child: SessionListItem | undefined = this.sessions?.find(
      (row: SessionListItem): boolean => row.id === sessionId && row.origin === 'subagent');
    if (child !== undefined) {
      const parent: SessionListItem | undefined = this.sessions.find(
        (row: SessionListItem): boolean => row.id === child.parentSessionId);
      const entry: SubagentCatalogEntry | undefined = parent?.subagentCatalog.find(
        (item: SubagentCatalogEntry): boolean => item.id === sessionId);
      await this.selectSubagent(child.parentSessionId, sessionId, entry?.mode ?? 'unknown');
      return;
    }
    if (this.selectedSessionId === sessionId && this.selectedSubagentParentId.length > 0) {
      // 当前子会话可能只出现在父级目录里，不可因普通列表缺项而退回主会话地址。
      await this.selectSubagent(this.selectedSubagentParentId, sessionId, this.selectedSubagentMode);
      return;
    }
    this.selectedSubagentParentId = '';
    this.selectedSubagentMode = '';
    // 同会话且流仍存活时 openFollowSession 会早退，不能在守卫前清掉正在进行的实时预览；
    // 换会话/断流重开统一由 openFollowSession 在守卫之后重置并绑定会话。
    await this.openFollowSession(sessionId, undefined);
  }

  /**
   * 选中子智能体会话：追流使用 subagent 地址（父子 id + 模式），
   * 重连与失序重开时保持同一地址，不会退化成普通会话地址。
   */
  async selectSubagent(parentSessionId: string, childSessionId: string, mode: string): Promise<void> {
    if (!parentSessionId || !childSessionId || parentSessionId === childSessionId || mode === 'external') {
      return;
    }
    const child: SessionListItem | undefined = this.sessions?.find((row: SessionListItem): boolean => row.id === childSessionId);
    if (child !== undefined && (child.origin !== 'subagent' || child.parentSessionId !== parentSessionId)) {
      return;
    }
    const parent: SessionListItem | undefined = this.sessions?.find((row: SessionListItem): boolean => row.id === parentSessionId);
    const known: SubagentCatalogEntry | undefined = parent?.subagentCatalog?.find(
      (item: SubagentCatalogEntry): boolean => item.id === childSessionId);
    if (known?.mode === 'external') { return; }
    const agreed: boolean = known === undefined || known.mode === mode;
    const followMode: string = agreed && (mode === 'continuable' || mode === 'one-shot') ? mode : 'unknown';
    if (this.selectedSessionId === childSessionId &&
      (this.selectedSubagentParentId !== parentSessionId || this.selectedSubagentMode !== followMode)) {
      this.cancelFollow();
    }
    this.selectedSubagentParentId = parentSessionId;
    this.selectedSubagentMode = followMode;
    await this.openFollowSession(childSessionId, followSubagentAddress(parentSessionId, childSessionId, followMode));
  }

  /** 重连/失序后按原地址重开当前 follow。 */
  private reopenSelectedFollow(): void {
    if (this.selectedSessionId.length === 0) {
      return;
    }
    if (this.selectedSubagentParentId.length > 0) {
      this.selectSubagent(this.selectedSubagentParentId, this.selectedSessionId, this.selectedSubagentMode);
      return;
    }
    this.selectSession(this.selectedSessionId);
  }

  private finishHistoryLoading(): void {
    this.historyLoading = false;
    if (this.historyTimer >= 0) {
      clearTimeout(this.historyTimer);
      this.historyTimer = -1;
    }
  }

  private async openFollowSession(sessionId: string, subagentAddress: FollowSubagentAddress | undefined): Promise<void> {
    /**
     * 【守卫为什么要看 `followCancel`】只比 id 会让"重连后重开流"无处落脚：
     * 载体恢复时 `selectedSessionId` 没变，而 `followCancel` 已在流被终结时清空。
     * 于是同 id 会被直接 `return`，轨迹永远停在断开那一刻——
     * 用户看到的是"发出去了、永远不回"（而 Host 其实早算完了）。
     */
    if (this.selectedSessionId === sessionId && this.followCancel !== undefined) {
      this.dropPressPrefetch();
      return;
    }
    // 只有**换了会话**才清空那些与会话绑定的东西（附件回执、排队项）；
    // 重连重开流时清空会把用户刚加好的附件悄悄丢掉。
    const changed: boolean = this.selectedSessionId !== sessionId;
    const previousSession: string = this.selectedSessionId;
    this.cancelFollow();
    const epoch: number = this.followEpoch;
    this.followLastSeq = -1;
    this.followAwaitingSnapshot = true;
    this.selectedSessionId = sessionId;
    this.liveAssistant?.reset(sessionId);
    if (changed) {
      if (this.sessionImageScope !== undefined) { this.invalidateSessionImageCache(); }
      this.markdownPicturePending?.clear();
      this.confirmedMentions?.clear();
      this.visibleCompletedTurn = 0;
      this.sessionReadingEnteredId = sessionId;
      this.sessionReadingAttempts = new Map<string, string>();
      if (this.readingModel !== undefined && this.readingModel.ready === true) {
        const enteredRow: SessionReadingRow | undefined = this.readingModel.row(sessionId);
        if (enteredRow === undefined || !enteredRow.manualUnread) {
          this.sessionReadingEnteredId = '';
        }
      }
      // 正在编辑时本地倒计时已暂停，不能靠下一次 tick 或旧列表项销毁释放计时流。
      if (this.waterfallEventIds?.size) { this.releaseQuestionWaits(); }
      this.backgroundJobs?.dispose();
      this.backgroundJobs = undefined;
      this.fileBrowser?.dispose();
      this.fileBrowser = undefined;
    }
    this.runGeneration++;
    this.running = false;
    this.turnSettling = false;
    this.runAnchor = '';
    this.runBaselineId = '';
    this.runWatchTicks = 0;
    this.stopRunWatch();
    if (changed) {
      this.followResyncs = 0;
      this.historyWindow = undefined;
      this.trajectoryList = [];
      if (this.pendingCompactionSummaries !== undefined) { this.pendingCompactionSummaries.clear(); }
      this.compactionTurnEndAt = -1;
      if (this.pendingWorkflows !== undefined) { this.pendingWorkflows.clear(); }
      this.workflowTurnBoundaryAt = -1;
      this.workflowAbandonFrom = -1;
      this.workflowAbandonAt = -1;
      this.commands = [];
      this.commandsFor = '';
      this.references = [];
      this.referencesFor = '';
      this.mobileReferenceTicket++;
      this.goalNote = '';
      if (this.mobileAttachmentScoped === true) {
        // 手机端按「主机 + 会话」暂存回执：离开时挂到原会话，回来时取回；其它会话/主机的草稿互不可见。
        const knownDrafts: Map<string, PendingAttachment[]> | undefined = this.parkedAttachments;
        const drafts: Map<string, PendingAttachment[]> = knownDrafts !== undefined
          ? knownDrafts : new Map<string, PendingAttachment[]>();
        this.parkedAttachments = drafts;
        const oldKey: string = this.mobileHostId.length + ':' + this.mobileHostId + ':' + previousSession;
        const currentFiles: PendingAttachment[] | undefined = this.attachmentList;
        if (previousSession.length > 0 && currentFiles !== undefined && currentFiles.length > 0) {
          drafts.set(oldKey, currentFiles);
        } else {
          drafts.delete(oldKey);
        }
        const nextKey: string = this.mobileHostId.length + ':' + this.mobileHostId + ':' + sessionId;
        const restored: PendingAttachment[] | undefined = drafts.get(nextKey);
        this.attachmentList = restored !== undefined ? restored : [];
        drafts.delete(nextKey);
      } else {
        // 非手机调用方保持原行为：附件回执是上一个会话的 Agent 作用域内的东西，切会话后一律失效。
        this.attachmentList = [];
      }
      // 排队项同理：它是**每个会话各自**的队列。切会话后旧列表必须清空，
      // 否则用户会对着 A 会话的队列项在 B 会话上点"插话"。
      this.activity = new SessionActivity(this.projectQueueAttachment);
      // 用当前会话自己的列表快照填充首屏，控制流和 follow 再按各投影的 seq 补新值。
      const selected: SessionListItem | undefined = this.sessions?.find(
        (row: SessionListItem): boolean => row.id === sessionId);
      if (selected !== undefined) { this.activity.snapshot(getRecord(selected.raw, 'projections')); }
      // 后台任务同样是**每个会话各自**的注册表：切会话后不清空会把 A 会话的任务显示在 B 上
      this.jobs = [];
    }
    // 同会话断线重开时保留已有正文。无游标且流无响应时也要结束首屏等待。
    if (sessionId.length > 0 && this.trajectoryList.length === 0) {
      this.historyLoading = true;
      this.historyTimer = setTimeout((): void => {
        if (epoch === this.followEpoch && this.historyLoading) {
          this.finishHistoryLoading();
          this.notify();
        }
      }, PAGE_FALLBACK_INTERVAL_MS);
    }
    this.notify();
    if (sessionId.length === 0) {
      this.dropPressPrefetch();
      return;
    }

    const request: Record<string, Object> = {};
    if (subagentAddress !== undefined) {
      const subAddress: Record<string, Object> = {};
      subAddress['kind'] = subagentAddress.kind;
      subAddress['parentSessionId'] = subagentAddress.parentSessionId;
      subAddress['childSessionId'] = subagentAddress.childSessionId;
      subAddress['mode'] = subagentAddress.mode;
      request['address'] = subAddress as Object;
    } else {
      const address: Record<string, Object> = {};
      address['kind'] = 'session';
      address['sessionId'] = sessionId;
      request['address'] = address as Object;
    }
    request['maxMessages'] = FOLLOW_MAX_MESSAGES;
    // assistantStream:true 让 Host 额外推送「正在进行中的助手输出」，
    // 这样流式光标与逐字输出才有数据（否则只能等整条消息落盘）。
    request['assistantStream'] = true;
    // 【E101】不要再手工包 `request`：`argsFor` 会按端点形态自己包（`session/follow` 是 REQUEST）。
    // 双重包裹会让 Host 收到 `request.request`，服务端随后在折叠快照时抛
    // `gateway/internal Cannot read properties of undefined (reading 'kind')`
    // —— 这正是用户看到的「轨迹流失败」。
    const args: Object | undefined = argsFor(SESSION_FOLLOW_ENDPOINT, request as Object);
    if (args === undefined) {
      this.finishHistoryLoading();
      this.lastError = '兼容面缺少轨迹流端点的参数契约';
      this.notify();
      return;
    }

    // 把开流那一刻的世代号钉进闭包：旧世代迟到的帧到这里就被挡住，不会写脏新轨迹。
    const sink: StreamSink = {
      onItem: (value: Object) => {
        if (epoch !== this.followEpoch) {
          this.record(`follow 丢弃旧世代帧 epoch=${epoch}（当前 ${this.followEpoch}）`);
          return;
        }
        this.handleFollowFrame(value);
      },
      onError: (code: string, message: string) => {
        if (epoch !== this.followEpoch) {
          return;
        }
        this.finishHistoryLoading();
        this.followCancel = undefined;
        this.lastError = `轨迹流失败：${code} ${message}`;
        this.record(`follow error ${code}`);
        this.liveAssistant?.reset(this.selectedSessionId);
        // 流没了 ⇒ 立刻接管：这是设备上最常见的一条路径（开流帧发出后 ~40ms 就撞上载体死亡）
        this.ensurePageFallback();
        this.notify();
      },
      onEnd: () => {
        if (epoch !== this.followEpoch) {
          return;
        }
        this.finishHistoryLoading();
        // 正常结束（上游会显式发 `end` 帧）：不是错误，不触发重连
        this.followCancel = undefined;
        this.record('follow end');
        this.liveAssistant?.reset(this.selectedSessionId);
        this.ensurePageFallback();
        this.notify();
      }
    };
    const cancel = this.conn.openStream(SESSION_FOLLOW_ENDPOINT, args, sink);
    if (cancel === undefined) {
      this.lastError = '无法打开轨迹流：连接尚未就绪';
      this.liveAssistant?.reset(sessionId);
      // 流开不起来 ⇒ 交给一元兜底（否则会话页会永远空白）
      this.ensurePageFallback();
      this.notify();
      this.refreshTrajectoryByPage();
      return;
    }
    this.followCancel = cancel;
    this.record(`follow open ${sessionId.substring(0, 12)}`);
    // 流开起来了 ⇒ 停掉一元兜底轮询（它只是"流开不起来时"的替代通路）
    this.ensurePageFallback();
    this.notify();
    // 【先一元读一次历史】不能等流的第一帧：在这台设备上流往往开不起来（§8.7.19），
    // 而用户已经把会话点开了——一元的这一次读回能立刻把内容显示出来。
    // 失败也无所谓（能力缺失 / 老 Host 没有 session/page），流式通路照旧。
    this.refreshTrajectoryByPage();
    // 命令目录与文件树都是**会话作用域**的（`commands/list` 要 agentId，
    // `workspaceFiles/*` 要 workspaceFileScopeId = sessionId）。因此切会话必须重拉。
    //
    // 【但重连重开流时不该重拉】自从 `handleConnectionState(CONNECTED)` 会重开 follow，
    // 每次重连都会走到这里；在"约 5 秒必断、每 2 秒重连"的设备上，
    // 无条件重拉意味着**每 2 秒多打 4 个一元调用**（命令目录 / 文件树根 / 两类引用候选），
    // 而它们的内容一个字都没变。
    // 判据用「数据是否已经属于这个会话」而不是「是否换了会话」：
    // 若上一次拉取失败（例如选会话时恰好离线），`commandsFor` 仍是空串，
    // 那么重连时必须补拉——只看"换没换"会让命令目录永远空着。
    if (changed || this.commandsFor !== sessionId || this.fileBrowser?.scope !== sessionId) {
      // E253：反馈也是会话范围的，跟随同一处刷新（保持 E245 的"状态→触发→呈现"成环）
      this.refreshFeedback();
      this.refreshSessionScoped();
    }
  }

  /**
   * 拉取与「当前选中会话」绑定的三类数据：命令目录、文件树根、`@` 引用候选。
   *
   * 三个调用都是只读的，且互不依赖，所以顺序发起即可，不需要并发原语。
   */
  private refreshSessionScoped(): void {
    this.refreshCommands();
    this.openWorkspace(this.selectedSessionId);
    // 手机端只在 @ 菜单按需调用 mobileReferences(query)，进入会话不再空查一轮全局快照。
    if (this.mobileAttachmentScoped !== true) {
      this.refreshReferences('');
    }
  }

  // ─────────────────── 一元读回历史（长连接开不起来时的兜底） ───────────────────

  /**
   * 一元读回当前会话的历史（`session/list` 取游标 → `session/page` 读记录）。
   *
   * ───────────────────── 为什么必须有这条兜底 ─────────────────────
   *   实测（D2 §8.7.19）：设备侧 ArkTS 的 WebSocket 不回 Pong，服务端每 2 s Ping、
   *   漏两次即关，因此 `session/follow` 经常连不上（诊断页显示
   *   「WebSocket 已建立；事件流 opening」）。而**一元 HTTP 一直是好的**
   *   （`session/list` / `settings/describe` / `commands/list` 都能成功）。
   *   没有这条兜底，用户看到的是一个**永远空白的会话**：明明能列出会话、能发消息，
   *   却读不出任何内容——这是"看起来完全不能用"的最直接来源。
   *
   * ───────────────────── 为什么能复用 follow 的投影 ─────────────────────
   *   `session/page` 的 `records` 与 `session/follow` 快照的 `records` **同形**
   *   （都是 `{type:'event', event:{type,seq,time,data}}`），因此同一条
   *   `projectWireRecord()` 直接可用——这条通路的实现成本因此很低。
   *
   * 返回是否读到了内容（`false` 表示能力缺失/调用失败，调用方据此保持现状）。
   */
  async refreshTrajectoryByPage(): Promise<boolean> {
    const sessionId: string = this.selectedSessionId;
    // 游标从**已有的会话列表**里取（`projections.asOfSeq`），不额外打一次 list：
    // 列表本来就在快照里；而没有真实游标时 `session/page` 只会读回空页（见 D2 §8.7.23）。
    const ready: boolean = this.unaryReady && sessionId.length > 0;
    const cursor: number = ready ? this.cursorOfSession(sessionId) : -1;
    if (ready && cursor < 0) {
      this.record('page skip：取不到游标（projections.asOfSeq）');
    }
    const subagent: FollowSubagentAddress | undefined = this.selectedSubagentParentId.length > 0
      ? followSubagentAddress(this.selectedSubagentParentId, sessionId, this.selectedSubagentMode) : undefined;
    const payload: Object | undefined = cursor < 0 ? undefined
      : sessionPagePayload(sessionId, cursor, PAGE_MAX_MESSAGES, undefined, subagent);
    if (payload === undefined) {
      this.dropPressPrefetch();
      if (this.historyLoading && this.followCancel === undefined) {
        this.finishHistoryLoading();
        this.notify();
      }
      return false;
    }
    const epoch: number = this.followEpoch;
    const request: number = ++this.historyPageRequest;
    const baseline: TrajectoryItem[] = this.trajectoryList;
    const adopted: HubPressPrefetchEntry | undefined = subagent === undefined
      ? this.takePressPrefetch(sessionId, cursor) : undefined;
    let result: RpcResult | undefined = undefined;
    if (adopted !== undefined && adopted.result !== undefined) {
      result = adopted.result;
    } else if (adopted !== undefined && adopted.pending !== undefined) {
      try {
        result = await adopted.pending;
      } catch (e) {
        result = undefined;
      }
    } else {
      try {
        result = await this.conn.call(sessionPageEndpoint(), payload);
      } catch (e) {
        this.record('page call failed');
      }
    }
    // 先丢弃旧请求，再做记录投影。只比较 sessionId 会漏掉 A→B→A 和跨主机重名。
    if (epoch !== this.followEpoch || request !== this.historyPageRequest || sessionId !== this.selectedSessionId) {
      return false;
    }
    const wasLoading: boolean = this.historyLoading;
    this.finishHistoryLoading();
    if (result === undefined || !result.ok) {
      const code: string = result === undefined || result.error === undefined ? 'unknown' : result.error.code;
      this.record(`page fail ${code}`);
      if (wasLoading) {
        this.notify();
      }
      return false;
    }
    const page: SessionPageValue = projectSessionPage(result.value);
    const advanced: boolean = baseline !== this.trajectoryList || cursor < this.followLastSeq;
    if (!this.acceptHistoryWindow(page.records, page.hasMore, false, advanced)) {
      if (wasLoading) { this.notify(); }
      return false;
    }
    this.record(`page ok ${page.records.length} 条（cursor=${cursor}）`);
    this.notify();
    return this.trajectoryList.length > 0;
  }

  /** 仅由 turn/end 推进轮次边界；记录最近一次中断轮次的起止窗口，供迟到页与实时交叠复用。 */
  private noteWorkflowTurnEnd(at: number, reason: string): void {
    if (!Number.isFinite(at) || at < 0) { return; }
    const boundary: number = Number.isFinite(this.workflowTurnBoundaryAt) ? this.workflowTurnBoundaryAt : -1;
    const abandonFrom: number = Number.isFinite(this.workflowAbandonFrom) ? this.workflowAbandonFrom : -1;
    const abandonAt: number = Number.isFinite(this.workflowAbandonAt) ? this.workflowAbandonAt : -1;
    const abandoned: boolean = reason === 'interrupted' || reason === 'forked';
    if (at > boundary) {
      if (abandoned) {
        this.workflowAbandonFrom = boundary;
        this.workflowAbandonAt = at;
      }
      this.workflowTurnBoundaryAt = at;
      return;
    }
    if (at < abandonAt && at > abandonFrom) {
      // 更早的 turn/end 收紧中断轮次下界，避免补载旧页时误伤前一轮后台工作流。
      this.workflowAbandonFrom = at;
    }
  }

  /** 合并缺 start 暂存的工作流更新，并对补载旧页应用已观察到的中断轮次窗口。 */
  private settleWorkflowItems(items: TrajectoryItem[]): void {
    if (!this.pendingWorkflows?.size && !(this.workflowAbandonAt >= 0)) { return; }
    const pending: Map<string, WorkflowInfo> | undefined = this.pendingWorkflows;
    const abandonAt: number = Number.isFinite(this.workflowAbandonAt) ? this.workflowAbandonAt : -1;
    const abandonFrom: number = Number.isFinite(this.workflowAbandonFrom) ? this.workflowAbandonFrom : -1;
    for (let i = 0; i < items.length; i++) {
      const wf: WorkflowInfo | undefined = items[i].workflow;
      if (wf === undefined) {
        continue;
      }
      let info: WorkflowInfo = wf;
      let changed: boolean = false;
      if (pending !== undefined) {
        const patch: WorkflowInfo | undefined = pending.get(items[i].id);
        if (patch !== undefined) {
          const merged: WorkflowInfo | undefined = mergeWorkflowInfo(info, patch);
          if (merged !== undefined) {
            info = merged;
            changed = true;
          }
          pending.delete(items[i].id);
        }
      }
      if (abandonAt >= 0 && info.status === 'running' &&
        items[i].at <= abandonAt && items[i].at > abandonFrom) {
        info = abandonWorkflow(info);
        changed = true;
      }
      if (changed) {
        const incoming: TrajectoryItem = makeItem(items[i].id, TrajectoryKind.WORKFLOW, items[i].at);
        incoming.speaker = Speaker.ASSISTANT;
        incoming.internal = false;
        incoming.workflow = info;
        items[i] = mergeTrajectoryItem(items[i], incoming);
      }
    }
  }

  /** 新快照只替换覆盖到的区间，已向前翻过的页不能被 60 或 200 条的刷新窗口截掉。 */
  private acceptHistoryWindow(records: Object[], more: boolean, follow: boolean, advanced: boolean): boolean {
    const page: HubHistoryWindow | undefined = historyWindowOf(records, more);
    if (page === undefined) { return false; }
    const prior: HubHistoryWindow | undefined = this.historyWindow;
    const overlap: boolean = prior !== undefined && page.first <= prior.last + 1 && page.last >= prior.first - 1;
    if (prior !== undefined && page.last < prior.first - 1) { return false; }
    const keepTail: boolean = prior !== undefined && (page.last < prior.last || (advanced && page.last === prior.last));
    if (follow || !keepTail || (prior !== undefined && page.first < prior.first)) {
      this.activity.history(records, follow);
    }
    if (keepTail && prior !== undefined && page.first >= prior.first) { return false; }
    let latestVisibleTurn: number = 0;
    let latestTurnEndTime: number = -1;
    for (let i: number = 0; i < records.length; i++) {
      const rec: Object = records[i];
      if (getString(rec, 'type') !== 'event') { continue; }
      const ev: Object | undefined = getRecord(rec, 'event');
      if (ev === undefined || getString(ev, 'type') !== 'turn/end') { continue; }
      const data: Object | undefined = getRecord(ev, 'data');
      const turn: number | undefined = data === undefined ? undefined : getNumber(data, 'turn');
      if (turn !== undefined && Number.isSafeInteger(turn) && turn > latestVisibleTurn) { latestVisibleTurn = turn; }
      const endTime: number | undefined = getNumber(ev, 'time');
      if (endTime !== undefined && Number.isFinite(endTime)) {
        const endReason: string = getString(getRecord(data, 'reason'), 'kind') ?? '';
        this.noteWorkflowTurnEnd(endTime, endReason);
        if (endTime > latestTurnEndTime) { latestTurnEndTime = endTime; }
      }
    }
    if (latestVisibleTurn > (this.visibleCompletedTurn ?? 0)) { this.visibleCompletedTurn = latestVisibleTurn; }
    if (latestTurnEndTime >= 0) {
      const priorEnd: number = Number.isFinite(this.compactionTurnEndAt) ? this.compactionTurnEndAt : -1;
      if (latestTurnEndTime > priorEnd) { this.compactionTurnEndAt = latestTurnEndTime; }
    }
    // 仅同一会话已有历史窗口时复用其已保存的 turn/end 时间；缺失 turn/end 的补页仍须关闭旧 running。
    const endCutoff: number = prior !== undefined && Number.isFinite(this.compactionTurnEndAt)
      ? Math.max(this.compactionTurnEndAt, latestTurnEndTime) : latestTurnEndTime;
    const items: TrajectoryItem[] = projectHistory(records, this.pendingWorkflows);
    if (overlap && prior !== undefined) {
      if (keepTail) {
        this.trajectoryList = historyWithPrefix(items, this.trajectoryList);
      } else if (page.first > prior.first) {
        this.trajectoryList = historyWithPrefix(this.trajectoryList, items);
      } else {
        this.trajectoryList = items;
        if (this.pendingCompactionSummaries !== undefined) { this.pendingCompactionSummaries.clear(); }
      }
      if (page.first >= prior.first) {
        if (endCutoff >= 0) {
          const current: TrajectoryItem[] = this.trajectoryList;
          for (let k: number = 0; k < current.length; k++) {
            const info: CompactionInfo | undefined = current[k].compaction;
            if (info !== undefined && info.status === 'running' && current[k].at <= endCutoff) {
              info.status = 'interrupted';
            }
          }
        }
        prior.last = Math.max(prior.last, page.last);
        if (page.first === prior.first) { prior.hasMore = page.hasMore; }
        this.settleWorkflowItems(this.trajectoryList);
        return true;
      }
      page.last = Math.max(page.last, prior.last);
    } else {
      this.trajectoryList = items;
      if (this.pendingCompactionSummaries !== undefined) { this.pendingCompactionSummaries.clear(); }
    }
    if (endCutoff >= 0) {
      const merged: TrajectoryItem[] = this.trajectoryList;
      for (let k: number = 0; k < merged.length; k++) {
        const info: CompactionInfo | undefined = merged[k].compaction;
        if (info !== undefined && info.status === 'running' && merged[k].at <= endCutoff) {
          info.status = 'interrupted';
        }
      }
    }
    this.settleWorkflowItems(this.trajectoryList);
    this.historyWindow = page;
    return true;
  }

  /** 每次只读一页。独立于尾部轮询；首个事件变化、切会话、断线或清缓存都会使迟到结果失效。 */
  async loadOlderHistory(): Promise<boolean> {
    const window: HubHistoryWindow | undefined = this.historyWindow;
    const sid: string = this.selectedSessionId;
    if (!this.unaryReady || !sid || window === undefined || !window.hasMore || window.loading || window.first <= 0) {
      return false;
    }
    const epoch: number = this.followEpoch;
    const cut: number = window.last;
    const before: number = window.first;
    const address: FollowSubagentAddress | undefined = this.selectedSubagentParentId.length > 0
      ? followSubagentAddress(this.selectedSubagentParentId, sid, this.selectedSubagentMode) : undefined;
    const payload: Object | undefined = sessionPagePayload(sid, cut, OLDER_MAX_MESSAGES, before, address);
    window.loading = true;
    window.failed = false;
    this.notify();
    const current = (): boolean => epoch === this.followEpoch && sid === this.selectedSessionId &&
      window === this.historyWindow && window.first === before;
    try {
      if (payload === undefined || !current()) { return false; }
      const reply: RpcResult = await this.conn.call(sessionPageEndpoint(), payload);
      if (!current() || !reply.ok) { return false; }
      const page: SessionPageValue = projectSessionPage(reply.value);
      const older: HubHistoryWindow | undefined = historyWindowOf(page.records, page.hasMore);
      // .52 的 beforeSeq 是排他上界。拒绝空页、倒序、缺口和重复页，保留重试入口。
      if (page.cursor !== cut || older === undefined || older.last !== before - 1 ||
        page.hasMore !== (older.first > 0)) {
        return false;
      }
      const prefix: TrajectoryItem[] = projectHistory(page.records, this.pendingWorkflows);
      for (let i: number = 0; i < page.records.length; i++) {
        const rec: Object = page.records[i];
        if (getString(rec, 'type') !== 'event') { continue; }
        const ev: Object | undefined = getRecord(rec, 'event');
        if (ev === undefined || getString(ev, 'type') !== 'turn/end') { continue; }
        const data: Object | undefined = getRecord(ev, 'data');
        const turn: number | undefined = data === undefined ? undefined : getNumber(data, 'turn');
        if (turn !== undefined && Number.isSafeInteger(turn) && turn > (this.visibleCompletedTurn ?? 0)) {
          this.visibleCompletedTurn = turn;
        }
        const endTime: number | undefined = getNumber(ev, 'time');
        if (endTime !== undefined && Number.isFinite(endTime)) {
          const endReason: string = getString(getRecord(data, 'reason'), 'kind') ?? '';
          this.noteWorkflowTurnEnd(endTime, endReason);
        }
      }
      const joined: TrajectoryItem[] = historyWithPrefix(prefix, this.trajectoryList);
      const endAt: number = Number.isFinite(this.compactionTurnEndAt) ? this.compactionTurnEndAt : -1;
      if (endAt >= 0) {
        for (let k: number = 0; k < joined.length; k++) {
          const info: CompactionInfo | undefined = joined[k].compaction;
          if (info !== undefined && info.status === 'running' && joined[k].at <= endAt) {
            info.status = 'interrupted';
          }
        }
      }
      this.settleWorkflowItems(joined);
      this.activity.history(page.records, false);
      older.last = window.last;
      this.trajectoryList = joined;
      this.historyWindow = older;
      this.notify();
      return true;
    } catch (err) {
      return false;
    } finally {
      if (current()) {
        window.loading = false;
        window.failed = true;
        this.notify();
      }
    }
  }

  /**
   * 已加载历史窗口的最早事件序号；尚未拿到窗口时为 -1。
   * 直接读现存 `historyWindow.first`，不额外发请求、不改窗口状态。
   */
  turnWindowStart(): number {
    const window: HubHistoryWindow | undefined = this.historyWindow;
    return window === undefined ? -1 : window.first;
  }

  /** Open a bounded history page ending exactly at the selected program's result. */
  async readCodeSteps(item: TrajectoryItem, session: string, host: number, accept: (event: Object) => void): Promise<boolean> {
    const end = item.toolResultSeq;
    if (!session || !end || !Number.isSafeInteger(end) || end <= 0 || !item.callId ||
      item.kind !== TrajectoryKind.TOOL || item.toolName !== 'run_code' || !item.toolCallTurn ||
      item.id !== 'ev-call-' + item.callId || item.internal || item.streaming) { return false; }
    const epoch = this.followEpoch;
    const owner = this.activity;
    const conn = this.conn;
    const current = (): boolean => session === this.selectedSessionId && host === this.hostRevision &&
      this.unaryReady && conn === this.conn && epoch === this.followEpoch && owner === this.activity &&
      this.trajectoryList.includes(item) && item.toolResultSeq === end;
    if (!current()) { return false; }
    const address: FollowSubagentAddress | undefined = this.selectedSubagentParentId.length > 0
      ? followSubagentAddress(this.selectedSubagentParentId, session, this.selectedSubagentMode) : undefined;
    const args = sessionPagePayload(session, end, 1, undefined, address);
    if (!args) { return false; }
    const reply = await conn.call(sessionPageEndpoint(), args);
    if (!current() || !reply.ok || getNumber(reply.value, 'cursor') !== end) { return false; }
    const records = getArray(reply.value, 'records');
    if (!records || !records.length) { return false; }
    let last = -1;
    for (const record of records) {
      const event = getRecord(record, 'event');
      const seq = getNumber(event, 'seq') ?? -1;
      if (!event || getString(record, 'type') !== 'event' || !Number.isSafeInteger(seq) ||
        seq < 0 || seq > end || (last >= 0 && seq !== last + 1)) { return false; }
      last = seq;
      const type = getString(event, 'type');
      if (type === 'tool/call' || type === 'tool/result' || type === 'tool/ptc-dispatch-start' ||
        type === 'tool/ptc-dispatch') { accept(event); }
    }
    return last === end;
  }

  /** Read one immutable trace window without adding raw events to the chat snapshot or its history cache. */
  async readTracePage(session: string, host: number, through: number, before: number,
    accept: (event: Object) => void): Promise<TracePageCursor | undefined> {
    const owner = this.activity;
    const epoch = this.followEpoch;
    const conn = this.conn;
    const parent = this.selectedSubagentParentId;
    const mode = this.selectedSubagentMode;
    const current = (): boolean => this.unaryReady && this.selectedSessionId === session && host === this.hostRevision &&
      this.conn === conn && this.activity === owner && this.followEpoch === epoch &&
      parent === this.selectedSubagentParentId && mode === this.selectedSubagentMode;
    const fresh = through === -1 && before === -1;
    if (!session || !current() || (!fresh && (!Number.isSafeInteger(through) || !Number.isSafeInteger(before) ||
      before <= 0 || before > through))) { return undefined; }
    const endpoint = fresh ? compactionSummaryEndpoint(sessionPageEndpoint()) : sessionPageEndpoint();
    // Prefer a turn boundary, but retain a hard message budget for a single large turn.
    const window: Record<string, number> = { 'minMessages': 15, 'minTurns': 2 };
    const request: Record<string, Object> = {
      'address': parent ? followSubagentAddress(parent, session, mode) : followSessionAddress(session),
      'turnWindow': window,
      'maxMessages': 30
    };
    if (!fresh) {
      request['throughSeq'] = through;
      request['beforeSeq'] = before;
    }
    const args = argsFor(endpoint, request);
    if (!args) { return undefined; }
    const result = await conn.call(endpoint, args);
    if (!current() || !result.ok) { return undefined; }
    const records = getArray(result.value, 'records');
    const cursor = getNumber(result.value, 'cursor') ?? -1;
    const more = getBoolean(result.value, 'hasMore');
    if (!records || !Number.isSafeInteger(cursor) || cursor < 0 || (!fresh && cursor !== through) ||
      more === undefined) { return undefined; }
    let oldest = -1;
    let last = -1;
    const events: Object[] = [];
    for (const record of records) {
      const event = getRecord(record, 'event');
      const seq = getNumber(event, 'seq') ?? -1;
      if (!event || getString(record, 'type') !== 'event' || !getString(event, 'type') ||
        !Number.isSafeInteger(seq) || seq <= last || seq > cursor || (!fresh && seq >= before)) { return undefined; }
      if (oldest < 0) { oldest = seq; }
      last = seq;
      events.push(event);
    }
    if (more && oldest <= 0) { return undefined; }
    for (const event of events) { accept(event); }
    return { through: cursor, before: oldest, more: more };
  }

  /**
   * 按需读取当前会话的整段轮次大纲（`session/projections` 的 sequenced 值）。
   *
   * 只在用户进入轮次导航时调用，不在首帧或切会话时自动读取。
   * 空/不可用/不可信、回包过期、会话或主机已切换、当前处于折叠子代理视图时
   * 一律返回空数组；只记录脱敏计数/错误码，不把 prompt/response 写进日志或状态。
   */
  async readTurnOutline(): Promise<MobileTurnMark[]> {
    const agentId: string = this.selectedSessionId;
    if (!this.unaryReady || agentId.length === 0 || this.selectedSubagentParentId.length > 0) {
      return [];
    }
    const selected: SessionListItem | undefined = this.sessions.find(
      (row: SessionListItem): boolean => row.id === agentId);
    if (selected !== undefined && selected.origin === 'subagent') {
      return [];
    }
    const host: number = this.hostRevision;
    const hostId: string = this.mobileHostId;
    const owner: SessionActivity = this.activity;
    const epoch: number = this.followEpoch;
    const parent: string = this.selectedSubagentParentId;
    try {
      const request: MobileProjectionsRequest = { sessionId: agentId };
      const args: Object | undefined = argsFor(SESSION_PROJECTIONS_ENDPOINT, request);
      if (args === undefined) {
        this.record('turn outline args unavailable');
        return [];
      }
      const result: RpcResult = await this.conn.call(SESSION_PROJECTIONS_ENDPOINT, args);
      if (!this.unaryReady || this.selectedSessionId !== agentId || this.hostRevision !== host
        || this.mobileHostId !== hostId || this.activity !== owner || this.followEpoch !== epoch
        || this.selectedSubagentParentId !== parent || parent.length > 0) {
        return [];
      }
      const current: SessionListItem | undefined = this.sessions.find(
        (row: SessionListItem): boolean => row.id === agentId);
      if (current !== undefined && current.origin === 'subagent') {
        return [];
      }
      if (!result.ok) {
        const raw: string = result.error?.code ?? '';
        const code: string = /^[A-Za-z0-9_./-]{1,64}$/.test(raw) ? raw : 'unknown';
        this.record('turn outline fail ' + code);
        return [];
      }
      const marks: MobileTurnMark[] = projectTurnOutline(result.value);
      return marks;
    } catch (err) {
      this.record('turn outline exception');
      return [];
    }
  }

  /** 取某个会话的日志游标（列表摘要的 `projections.asOfSeq`）；取不到返回 -1 */
  private cursorOfSession(sessionId: string): number {
    for (let i = 0; i < this.sessions.length; i++) {
      if (this.sessions[i].id === sessionId) {
        return sessionCursorOf(this.sessions[i].raw);
      }
    }
    return -1;
  }

  /**
   * 按下会话行：短延迟后发起一次有界预读；不选择会话、不改动可见状态。
   * 同目标/同主机/同游标且未过期的暂存直接复用，不重复请求。
   */
  prefetchSessionOnPress(sessionId: string): void {
    if (sessionId.length === 0 || !this.unaryReady || this.selectedSessionId === sessionId) {
      this.dropPressPrefetch();
      return;
    }
    const hostRevision: number = this.hostRevision;
    const cursor: number = this.cursorOfSession(sessionId);
    if (cursor < 0) {
      this.dropPressPrefetch();
      return;
    }
    const existing: HubPressPrefetchEntry | undefined = this.pressPrefetch;
    if (existing !== undefined && existing.sessionId === sessionId && existing.hostRevision === hostRevision
      && existing.cursor === cursor && !this.isPressPrefetchExpired(existing)) {
      return;
    }
    this.dropPressPrefetch();
    const generation: number = this.pressPrefetchGeneration;
    this.pressPrefetchTimer = setTimeout((): void => {
      this.pressPrefetchTimer = -1;
      if (generation === this.pressPrefetchGeneration) {
        this.startPressPrefetch(sessionId, generation);
      }
    }, PRESS_PREFETCH_DELAY_MS);
  }

  /** 滚动、侧滑、长按、取消、换目标、切主机/后台/退出时使预读失效。 */
  cancelPressPrefetch(): void {
    this.dropPressPrefetch();
  }

  private dropPressPrefetch(): void {
    this.clearPressPrefetchTimer();
    this.pressPrefetch = undefined;
    this.pressPrefetchGeneration++;
  }

  private clearPressPrefetchTimer(): void {
    if (this.pressPrefetchTimer >= 0) {
      clearTimeout(this.pressPrefetchTimer);
      this.pressPrefetchTimer = -1;
    }
  }

  private isPressPrefetchExpired(entry: HubPressPrefetchEntry): boolean {
    return Date.now() > entry.expiresAt;
  }

  private startPressPrefetch(sessionId: string, generation: number): void {
    if (generation !== this.pressPrefetchGeneration || !this.unaryReady) {
      return;
    }
    if (sessionId.length === 0 || this.selectedSessionId === sessionId) {
      return;
    }
    const hostRevision: number = this.hostRevision;
    const cursor: number = this.cursorOfSession(sessionId);
    if (cursor < 0) {
      return;
    }
    const existing: HubPressPrefetchEntry | undefined = this.pressPrefetch;
    if (existing !== undefined && existing.sessionId === sessionId && existing.hostRevision === hostRevision
      && existing.cursor === cursor && !this.isPressPrefetchExpired(existing)) {
      return;
    }
    const now: number = Date.now();
    if (this.pressPrefetchLastAt > 0 && now - this.pressPrefetchLastAt < PRESS_PREFETCH_MIN_INTERVAL_MS) {
      return;
    }
    const payload: Object | undefined = sessionPagePayload(sessionId, cursor, PAGE_MAX_MESSAGES);
    if (payload === undefined) {
      return;
    }
    let pending: Promise<RpcResult | undefined> = Promise.resolve<RpcResult | undefined>(undefined);
    try {
      const call: Promise<RpcResult> = this.conn.call(sessionPageEndpoint(), payload);
      pending = call.then(
        (result: RpcResult): RpcResult | undefined => result,
        (_err: Object): RpcResult | undefined => undefined
      );
    } catch (e) {
      return;
    }
    this.pressPrefetchLastAt = now;
    const entry: HubPressPrefetchEntry = {
      sessionId: sessionId,
      hostRevision: hostRevision,
      cursor: cursor,
      generation: generation,
      expiresAt: now + PRESS_PREFETCH_TTL_MS,
      result: undefined,
      pending: pending
    };
    this.pressPrefetch = entry;
    pending.then((resolved: RpcResult | undefined): void => {
      this.finishPressPrefetch(entry, resolved);
    });
  }

  private finishPressPrefetch(entry: HubPressPrefetchEntry, result: RpcResult | undefined): void {
    if (this.pressPrefetch !== entry) {
      return;
    }
    entry.pending = undefined;
    if (result === undefined || !result.ok || Date.now() > entry.expiresAt) {
      this.pressPrefetch = undefined;
      return;
    }
    entry.result = result;
    entry.expiresAt = Date.now() + PRESS_PREFETCH_TTL_MS;
  }

  private takePressPrefetch(sessionId: string, cursor: number): HubPressPrefetchEntry | undefined {
    this.clearPressPrefetchTimer();
    const entry: HubPressPrefetchEntry | undefined = this.pressPrefetch;
    if (entry === undefined) {
      return undefined;
    }
    this.pressPrefetch = undefined;
    if (entry.sessionId !== sessionId || entry.hostRevision !== this.hostRevision || entry.cursor !== cursor) {
      return undefined;
    }
    if (entry.generation !== this.pressPrefetchGeneration || this.isPressPrefetchExpired(entry)) {
      return undefined;
    }
    if (entry.result === undefined && entry.pending === undefined) {
      return undefined;
    }
    return entry;
  }

  /**
   * 兜底轮询的启停：**只在当前会话的轨迹流没开着时**启用。
   *
   * 【为什么按需而不是常开】长连接正常时轮询是纯浪费（每轮一次一元调用），
   * 而它要救的恰恰是"长连接开不起来"这一种情况。判据用 `followCancel === undefined`
   * ——它精确表示"这条流不在"，比任何阶段标志都直接。
   */
  private ensurePageFallback(): void {
    const need: boolean = this.selectedSessionId.length > 0
      && this.unaryReady && this.followCancel === undefined;
    if (!need) {
      if (this.pageTimer !== -1) {
        clearInterval(this.pageTimer);
        this.pageTimer = -1;
      }
      return;
    }
    if (this.pageTimer !== -1) {
      return;
    }
    this.pageTimer = setInterval(() => {
      if (this.selectedSessionId.length === 0 || this.followCancel !== undefined) {
        // 流又开了（或被切了会话）：停掉轮询并交还给流式通路
        this.ensurePageFallback();
        return;
      }
      this.refreshTrajectoryByPage();
    }, PAGE_FALLBACK_INTERVAL_MS);
  }

  // ─────────────────── 斜杠命令（commands/list） ───────────────────

  /**
   * 拉取当前会话的斜杠命令目录。
   *
   * 【为什么按会话拉，而不是拉一次全局共用】上游 `commands/list` 的第一个参数是
   * `agentId`——命令集是**每个 agent 的**（插件可对单个会话禁用命令）。
   * 用别人的结果会让界面显示一批发出去必然失败的命令。
   */
  async refreshCommands(): Promise<void> {
    const agentId: string = this.selectedSessionId;
    if (!this.unaryReady || agentId.length === 0) {
      this.commands = [];
      this.commandsFor = '';
      this.notify();
      return;
    }
    const payload: Object | undefined = commandsListPayload(agentId);
    if (payload === undefined) {
      // 能力缺失（老 Host 没有这个端点）：**清空而不是保留旧值**，
      // 否则界面上会留着一份来自上一个会话/上一个 Host 的命令集。
      this.commands = [];
      this.commandsFor = '';
      this.record('commands 端点不在兼容上表');
      this.notify();
      return;
    }
    const revision: number = this.hostRevision;
    const owner: SessionActivity = this.activity;
    const result: RpcResult = await this.conn.call(commandsListEndpoint(), payload);
    if (owner !== this.activity || revision !== this.hostRevision || this.selectedSessionId !== agentId) {
      return;
    }
    if (!result.ok) {
      const failure = result.error;
      const code: string = failure === undefined ? 'unknown' : failure.code;
      this.commands = [];
      this.commandsFor = '';
      this.record(`commands fail ${code}`);
      this.notify();
      return;
    }
    const list: CommandCandidate[] = projectCommands(result.value);
    this.commands = list;
    this.commandsFor = agentId;
    this.record(`commands ok ${list.length} 条`);
    this.notify();
  }

  // ─────────────────── @ 引用候选（两个候选端点） ───────────────────

  /**
   * 拉取 `@` 引用候选。
   *
   * 【两个端点都发，合并结果】文件候选与会话候选是**两个不同端点**
   * （`fileReferences/list` / `sessionReferenceResolver/candidates`），
   * 没有哪一个能替代另一个。任一失败都只用另一个的结果，
   * 不用「失败的那个」的旧数据充数。
   *
   * `query` 是用户在输入框里已经打出的前缀：上游按它做**服务端筛选**，
   * 因此本地不再二次筛选（本地筛会与 Host 的排序/匹配规则不一致）。
   */
  async refreshReferences(query: string): Promise<void> {
    const agentId: string = this.selectedSessionId;
    this.referencesFor = query;
    if (!this.unaryReady || agentId.length === 0) {
      this.references = [];
      this.notify();
      return;
    }
    const filePayload: Object | undefined = fileReferencesPayload(agentId, query);
    const sessionPayload: Object | undefined = sessionReferencesPayload(agentId, query);
    const merged: ReferenceCandidate[] = [];
    if (filePayload !== undefined) {
      const files: RpcResult = await this.conn.call(fileReferencesEndpoint(), filePayload);
      if (files.ok) {
        const list: ReferenceCandidate[] = projectFileReferences(files.value);
        for (let i = 0; i < list.length; i++) {
          merged.push(list[i]);
        }
      } else {
        this.record(`refs(file) fail ${files.error === undefined ? 'unknown' : files.error.code}`);
      }
    }
    if (sessionPayload !== undefined) {
      const sessions: RpcResult = await this.conn.call(sessionReferencesEndpoint(), sessionPayload);
      if (sessions.ok) {
        const list: ReferenceCandidate[] = projectSessionReferences(sessions.value, agentId);
        for (let i = 0; i < list.length; i++) {
          merged.push(list[i]);
        }
      } else {
        this.record(`refs(session) fail ${sessions.error === undefined ? 'unknown' : sessions.error.code}`);
      }
    }
    // 丢弃过期回包：用户已经又敲了一个字符，这批候选对应的不是当前查询。
    if (this.referencesFor !== query || this.selectedSessionId !== agentId) {
      return;
    }
    this.references = merged;
    this.notify();
  }

  /**
   * 手机端按需引用候选：并行请求文件与会话候选，直接返回结果，不写全局快照也不触发 notify。
   *
   * query 为 `@` 后的原始查询文本（不含 `@`），不落日志。
   * 回包按调用时的 hostRevision/activity/会话/手机主机与递增票号校验，过期结果一律丢弃。
   */
  async mobileReferences(query: string): Promise<ReferenceCandidate[]> {
    const agentId: string = this.selectedSessionId;
    const host: number = this.hostRevision;
    const owner: SessionActivity = this.activity;
    const hostId: string = this.mobileHostId;
    const ticket: number = ++this.mobileReferenceTicket;
    if (!this.unaryReady || agentId.length === 0) {
      return [];
    }
    const filePayload: Object | undefined = fileReferencesPayload(agentId, query);
    const sessionPayload: Object | undefined = sessionReferencesPayload(agentId, query);
    const empty: Promise<RpcResult | undefined> = Promise.resolve<RpcResult | undefined>(undefined);
    const fileWork: Promise<RpcResult | undefined> = filePayload === undefined
      ? empty : this.mobileReferenceCall(fileReferencesEndpoint(), filePayload, 'file');
    const sessionWork: Promise<RpcResult | undefined> = sessionPayload === undefined
      ? empty : this.mobileReferenceCall(sessionReferencesEndpoint(), sessionPayload, 'session');
    const results: Array<RpcResult | undefined> = await Promise.all<RpcResult | undefined>([fileWork, sessionWork]);
    if (ticket !== this.mobileReferenceTicket || host !== this.hostRevision || owner !== this.activity
      || hostId !== this.mobileHostId || !this.unaryReady || agentId !== this.selectedSessionId) {
      return [];
    }
    const merged: ReferenceCandidate[] = [];
    const files: RpcResult | undefined = results[0];
    if (files !== undefined && files.ok) {
      const list: ReferenceCandidate[] = projectFileReferences(files.value);
      for (let i = 0; i < list.length; i++) {
        merged.push(list[i]);
      }
    }
    const sessions: RpcResult | undefined = results[1];
    if (sessions !== undefined && sessions.ok) {
      const list: ReferenceCandidate[] = projectSessionReferences(sessions.value, agentId);
      for (let i = 0; i < list.length; i++) {
        merged.push(list[i]);
      }
    }
    return merged;
  }

  /**
   * 手机端 `/` 技能建议的按需目录：只读当前选中会话，走 .52 `skills/list`，
   * 直接返回结果，不写设置页快照也不触发 notify。
   * 同主机同会话短时缓存并合并并发；主机、会话或连接态变化后的迟到回包一律丢弃。
   */
  async mobileSkills(): Promise<SkillRow[]> {
    const agentId: string = this.selectedSessionId;
    if (!this.unaryReady || agentId.length === 0) {
      return [];
    }
    const host: number = this.hostRevision;
    const hostId: string = this.mobileHostId;
    const owner: SessionActivity = this.activity;
    const key: string = host + ':' + hostId + ':' + agentId;
    const age: number = Date.now() - this.mobileSkillCacheAt;
    if (this.mobileSkillCacheKey === key && age >= 0 && age < MOBILE_SKILL_CACHE_MS) {
      return this.mobileSkillCacheRows.slice();
    }
    const pending: Promise<SkillRow[]> | undefined = this.mobileSkillPending.get(key);
    if (pending !== undefined) {
      return pending;
    }
    const work: Promise<SkillRow[]> = this.loadMobileSkills(key, agentId, host, hostId, owner);
    this.mobileSkillPending.set(key, work);
    work.then((_rows: SkillRow[]): void => {
      if (this.mobileSkillPending.get(key) === work) {
        this.mobileSkillPending.delete(key);
      }
    }, (_err: Object): void => {
      if (this.mobileSkillPending.get(key) === work) {
        this.mobileSkillPending.delete(key);
      }
    });
    return work;
  }

  /** 单次手机技能目录读取：只认 .52 `{skills:[…]}`；失败或形状未知返回空且不污染缓存。 */
  private async loadMobileSkills(key: string, agentId: string, host: number,
    hostId: string, owner: SessionActivity): Promise<SkillRow[]> {
    try {
      const request: MobileSkillsRequest = { sessionId: agentId };
      const args: Object | undefined = argsFor(SKILLS_LIST_ENDPOINT, request);
      if (args === undefined) {
        this.record('mobile skills/list args unavailable');
        return [];
      }
      const result: RpcResult = await this.conn.call(SKILLS_LIST_ENDPOINT, args);
      if (!this.unaryReady || this.selectedSessionId !== agentId || this.hostRevision !== host
        || this.mobileHostId !== hostId || this.activity !== owner) {
        return [];
      }
      if (!result.ok) {
        const raw: string = result.error?.code ?? '';
        const code: string = /^[A-Za-z0-9_./-]{1,64}$/.test(raw) ? raw : 'unknown';
        this.record('mobile skills/list fail ' + code);
        return [];
      }
      const value: Object | undefined = result.value;
      const rows: SkillRow[] | undefined = value === undefined ? undefined : mobileSkillsFromReply(value);
      if (rows === undefined) {
        this.record('mobile skills/list shape unknown');
        return [];
      }
      this.mobileSkillCacheKey = key;
      this.mobileSkillCacheRows = rows;
      this.mobileSkillCacheAt = Date.now();
      return rows.slice();
    } catch (err) {
      this.record('mobile skills/list exception');
      return [];
    }
  }

  /** 单个引用端点调用：异常与失败只记录脱敏错误码，不记录 query，不向 UI 抛出。 */
  private async mobileReferenceCall(endpoint: string, payload: Object, scope: string): Promise<RpcResult | undefined> {
    try {
      const result: RpcResult = await this.conn.call(endpoint, payload);
      if (!result.ok) {
        const raw: string = result.error?.code ?? '';
        const code: string = /^[A-Za-z0-9_./-]{1,64}$/.test(raw) ? raw : 'unknown';
        this.record(`refs(${scope}) fail ${code}`);
      }
      return result;
    } catch (err) {
      this.record(`refs(${scope}) fail exception`);
      return undefined;
    }
  }

  // ─────────────────── 工作区文件（workspaceFiles/*） ───────────────────

  /** .52 优先使用会话 workingDirectory，其次是 header.cwd；不以全局或新会话目录代替。 */
  /** Only metadata for a visible user-authored path. Opening still revalidates the file. */
  async confirmFileMention(session: string, root: string, message: string, text: string,
    path: string, folder: boolean): Promise<boolean> {
    const owner = this.activity;
    const host = this.hostRevision;
    const epoch = this.connectionEpoch;
    const current = (): boolean => this.mobileAttachmentScoped && this.unaryReady && !!session &&
      session === this.selectedSessionId && !this.selectedSubagentParentId && this.activity === owner &&
      this.hostRevision === host && this.connectionEpoch === epoch && root === this.fileRootFor(session);
    if (!current() || !workspaceRelativePath(path) || !/^ev-\d+$/.test(message) ||
      !this.trajectoryList.some((row: TrajectoryItem): boolean => row.id === message && row.humanPrompt === true &&
        row.speaker === Speaker.USER && !row.internal && !row.relayKind && (row.userText ?? row.body) === text)) {
      return false;
    }
    const key = JSON.stringify([String(host), String(epoch), session, root, folder ? 'd' : 'f', path]);
    if (this.confirmedMentions.has(key)) { return true; }
    let pending = this.mentionChecks.get(key);
    if (!pending) {
      if (this.mentionChecks.size >= 8) { return false; }
      pending = workspaceMentionExists(this.conn, session, root, path, folder);
      this.mentionChecks.set(key, pending);
    }
    try {
      if (!await pending || !current()) { return false; }
      if (this.confirmedMentions.size >= 256) { this.confirmedMentions.clear(); }
      this.confirmedMentions.add(key);
      return true;
    } finally {
      if (this.mentionChecks.get(key) === pending) { this.mentionChecks.delete(key); }
    }
  }

  // A plan never borrows the interactive file browser or changes its selection.
  planWorkspace(session: string, host: number): string {
    if (!session || !this.mobileAttachmentScoped || this.mobileHostId || !this.unaryReady ||
      this.selectedSessionId !== session || this.hostRevision !== host || this.selectedSubagentParentId ||
      this.sessions.some((row: SessionListItem): boolean => row.id === session && row.origin === 'subagent')) return '';
    const root = this.fileRootFor(session);
    return root.length > 1 ? root : '';
  }

  async readPlanPicture(session: string, host: number, root: string, body: string, path: string,
    active: () => boolean): Promise<string> {
    const owner = this.activity;
    const conn = this.conn;
    const epoch = this.connectionEpoch;
    const current = (): boolean => active() && this.activity === owner && this.conn === conn &&
      this.connectionEpoch === epoch && root === this.planWorkspace(session, host);
    if (!root || !workspaceRelativePath(path) || !/\.(png|jpe?g|gif|webp)$/i.test(path) ||
      !current() || !markdownBodyHasImage(body, path, root)) return '';
    const uri = await this.scheduleMarkdownPicture(conn, session, root, path, current);
    return current() ? uri : '';
  }

  async openPlanFile(session: string, host: number, root: string, path: string, line: number,
    active: () => boolean): Promise<PlanFileReader | undefined> {
    const owner = this.activity;
    const conn = this.conn;
    const epoch = this.connectionEpoch;
    let closed = false;
    const current = (): boolean => !closed && active() && this.activity === owner && this.conn === conn &&
      this.connectionEpoch === epoch && root === this.planWorkspace(session, host);
    if (!root || !workspaceRelativePath(path) || !Number.isSafeInteger(line) || line < 0 || !current()) return undefined;
    const browser = new WorkspaceFileBrowser(conn, session, root, current, (): void => {}, (): string[] => [], true);
    const name = path.slice(path.lastIndexOf('/') + 1);
    const close = (): void => {
      if (!closed) { closed = true; browser.dispose(); }
    };
    const validPage = (): FilePreview | undefined => {
      const page = browser.preview;
      return current() && page && !page.note && page.path === path && page.name === name ? page : undefined;
    };
    let handedOff = false;
    try {
      if (!await browser.locate(path) || !current()) return undefined;
      await browser.open(path, name, Math.max(1, line), false);
      const page = validPage();
      if (!page) return undefined;
      let busy = false;
      const reader: PlanFileReader = {
        page: page, current: current, close: close,
        read: async (): Promise<Uint8Array | undefined> => {
          const target = validPage();
          if (!target || busy) return undefined;
          const data = await browser.original(target);
          return target === validPage() ? data : undefined;
        },
        turn: async (target: number): Promise<FilePreview | undefined> => {
          const before = validPage();
          if (!before || busy || !Number.isSafeInteger(target) || target < 1 ||
            (target !== before.nextLine && target !== before.previousLine)) return undefined;
          busy = true;
          try {
            await browser.open(path, name, target, true);
            const next = validPage();
            return next !== before ? next : undefined;
          } finally { busy = false; }
        }
      };
      handedOff = true;
      return reader;
    } finally {
      if (!handedOff) close();
    }
  }

  private fileRootFor(scope: string): string {
    const row: SessionListItem | undefined = this.sessions.find((item: SessionListItem): boolean => item.id === scope);
    if (row === undefined) { return ''; }
    const values: Object | undefined = getRecord(getRecord(row.raw, 'projections'), 'values');
    return workspaceRoot(getString(values, 'workingDirectory') ?? row.cwd);
  }

  /** 仅正式助手消息（ev-数字、非内部非流式）且正文确实含指向 path 的 Markdown 图片时返回该条目。 */
  private markdownPictureMessage(messageId: string, path: string, root: string): TrajectoryItem | undefined {
    if (!workspaceRelativePath(path) || !/^ev-\d+$/.test(messageId)) { return undefined; }
    const items: TrajectoryItem[] = this.trajectoryList;
    for (let i = 0; i < items.length; i++) {
      const item: TrajectoryItem = items[i];
      if (item.id !== messageId) { continue; }
      if (item.kind !== TrajectoryKind.MESSAGE || item.speaker !== Speaker.ASSISTANT ||
        item.internal || item.streaming || item.body.length === 0) { return undefined; }
      return markdownBodyHasImage(item.body, path, root) ? item : undefined;
    }
    return undefined;
  }

  /** 本机、已鉴权、当前指定手机会话工作区、原消息对象与工作区根均未变化。 */
  private markdownPictureCurrent(session: string, host: number, owner: SessionActivity, conn: Connection,
    root: string, messageId: string, body: string, message: TrajectoryItem): boolean {
    if (!this.mobileAttachmentScoped || this.mobileHostId.length !== 0 || !this.unaryReady ||
      this.hostRevision !== host || this.selectedSessionId !== session || this.selectedSubagentParentId.length !== 0 ||
      this.activity !== owner || this.conn !== conn || root.length <= 1 || root !== this.fileRootFor(session) ||
      this.sessions.some((row: SessionListItem): boolean => row.id === session && row.origin === 'subagent') ||
      !this.trajectoryList.includes(message) || message.id !== messageId || message.body !== body ||
      message.streaming || message.internal || message.speaker !== Speaker.ASSISTANT) { return false; }
    return true;
  }

  /** 每次只读使用独立临时浏览实例，不替换、不置空也不操作现有 fileBrowser、草稿或订阅。 */
  /** 等待者按进入顺序接手空出的槽位。失效请求不启动新的工作区读取。 */
  private async scheduleMarkdownPicture(conn: Connection, session: string, root: string, path: string,
    current: () => boolean): Promise<string> {
    if (this.markdownPictureActive >= MARKDOWN_PICTURE_MAX_PENDING) {
      if (this.markdownPictureQueue.length >= 16) { return ''; }
      await new Promise<void>((resolve): void => {
        this.markdownPictureQueue.push((): void => { resolve(); });
      });
    } else {
      this.markdownPictureActive++;
    }
    try {
      if (!current()) { return ''; }
      return await this.fetchMarkdownPicture(conn, session, root, path, current);
    } finally {
      const next = this.markdownPictureQueue.shift();
      if (next) { next(); } else { this.markdownPictureActive--; }
    }
  }

  private async fetchMarkdownPicture(conn: Connection, session: string, root: string, path: string,
    current: () => boolean): Promise<string> {
    const browser: WorkspaceFileBrowser = new WorkspaceFileBrowser(conn, session, root, current,
      (): void => {}, (): string[] => [], true);
    try {
      return await browser.readPictureDataUri(path, MARKDOWN_PICTURE_MAX_BYTES);
    } catch (err) {
      return '';
    } finally {
      browser.dispose();
    }
  }

  /**
   * 读取正式助手消息正文中真实 Markdown 图片指向的工作区栅格图片，返回 data URI 或空串。
   * 仅本机指定会话、已鉴权且相对路径位于当前工作区；读取复用严格身份校验与读后复核，
   * 切换会话、主机、连接或消息失效后不返回内容。相同请求在途合并，最多 4 个不同在途请求。
   */
  async readMarkdownPicture(session: string, host: number, messageId: string, path: string): Promise<string> {
    try {
      const owner: SessionActivity = this.activity;
      const conn: Connection = this.conn;
      const root: string = this.fileRootFor(session);
      const found: TrajectoryItem | undefined = this.markdownPictureMessage(messageId, path, root);
      if (found === undefined) { return ''; }
      const message: TrajectoryItem = found;
      const body = message.body;
      const current = (): boolean => this.markdownPictureCurrent(session, host, owner, conn, root,
        messageId, body, message);
      if (!current()) { return ''; }
      const key: string = session.length + ':' + session + ':' + host + ':' + messageId.length + ':' + messageId +
        ':' + path.length + ':' + path;
      const pending: MarkdownPicturePendingEntry | undefined = this.markdownPicturePending.get(key);
      if (pending !== undefined) {
        const shared: string = await pending.promise;
        return current() ? shared : '';
      }
      const task = this.scheduleMarkdownPicture(conn, session, root, path, current);
      const entry: MarkdownPicturePendingEntry = { promise: task };
      this.markdownPicturePending.set(key, entry);
      try {
        const loaded = await task;
        return current() ? loaded : '';
      } finally {
        if (this.markdownPicturePending.get(key) === entry) { this.markdownPicturePending.delete(key); }
      }
    } catch (err) {
      return '';
    }
  }

  async readOfficeReveal(session: string, host: number, path: string, anchor: string, page: number,
    query: string): Promise<Object | undefined> {
    const owner = this.activity;
    const root = this.fileRootFor(session);
    const current = (): boolean => this.unaryReady && this.activity === owner && this.hostRevision === host &&
      !!session && this.selectedSessionId === session && !this.selectedSubagentParentId &&
      root.length > 1 && path.startsWith(root + '/') && root === this.fileRootFor(session);
    if (!current()) { return undefined; }
    const result = await this.conn.officePage(path, anchor, page, query);
    return current() ? result : undefined;
  }

  private officeCopyWriter?: SessionActivity;

  /** 只允许在当前本机会话的工作区另存。发出后切换会话，不能断言磁盘上未生成副本。 */
  async saveOfficeCopy(session: string, host: number, path: string, version: string,
    changes: OfficeChange[]): Promise<string> {
    const owner = this.activity;
    const conn = this.conn;
    const root = this.fileRootFor(session);
    const current = (): boolean => this.mobileAttachmentScoped && !this.mobileHostId && this.unaryReady &&
      this.conn === conn && this.activity === owner && this.hostRevision === host &&
      !!session && this.selectedSessionId === session && !this.selectedSubagentParentId &&
      !this.sessions.some((row: SessionListItem): boolean => row.id === session && row.origin === 'subagent') &&
      !this.archiveBlocksSend(session, '') && root.length > 1 && path.startsWith(root + '/') &&
      root === this.fileRootFor(session);
    if (this.officeCopyWriter === owner || !current()) { return ''; }
    this.officeCopyWriter = owner;
    try {
      const result = await conn.saveOfficeCopy(path, version, changes);
      return current() ? result : ':unknown';
    } catch (_err) {
      return ':unknown';
    } finally {
      if (this.officeCopyWriter === owner) { this.officeCopyWriter = undefined; }
    }
  }

  private beginFileBrowser(scope: string): WorkspaceFileBrowser | undefined {
    // PC 的工作区页可独立选择浏览范围，手机只浏览当前会话。
    if (this.mobileAttachmentScoped && scope !== this.selectedSessionId) { return undefined; }
    this.fileBrowser?.dispose();
    this.fileBrowser = undefined;
    if (!this.unaryReady || !scope) {
      this.notify();
      return undefined;
    }
    const host: number = this.hostRevision;
    const selection: string = this.selectedSessionId;
    const root: string = this.fileRootFor(scope);
    const current = (): boolean => this.unaryReady && host === this.hostRevision &&
      selection === this.selectedSessionId && root === this.fileRootFor(scope);
    const browser: WorkspaceFileBrowser = new WorkspaceFileBrowser(this.conn, scope, root, current,
      (): void => { this.notify(); }, (): string[] => this.deliverablePaths(), this.mobileAttachmentScoped);
    this.fileBrowser = browser;
    return browser;
  }

  async openWorkspace(sessionId: string): Promise<void> {
    const browser: WorkspaceFileBrowser | undefined = this.beginFileBrowser(sessionId);
    if (browser !== undefined) { await browser.refresh(); }
  }

  async refreshWorkspaceFiles(): Promise<void> {
    const browser: WorkspaceFileBrowser | undefined = this.fileBrowser;
    if (browser !== undefined && browser.valid()) {
      await browser.refresh();
    } else {
      await this.openWorkspace(this.selectedSessionId);
    }
  }

  /** 按需搜索，不发布到全局快照。查询只属于这一轮连接和当前工作区。 */
  async searchWorkspaceFiles(query: string, includeHidden: boolean,
    respectGitignore: boolean, excludedPaths?: string[]): Promise<WorkspaceSearchPage | undefined> {
    const browser = this.fileBrowser;
    const epoch = this.connectionEpoch;
    if (!browser || !this.mobileAttachmentScoped || browser.scope !== this.selectedSessionId ||
      !browser.valid() || browser.preview) { return undefined; }
    const exclusions: string[] | undefined = excludedPaths === undefined ? undefined : excludedPaths.slice();
    const page = await browser.search(query, includeHidden, respectGitignore, exclusions);
    return browser === this.fileBrowser && browser.valid() && !browser.preview &&
      epoch === this.connectionEpoch && browser.scope === this.selectedSessionId ? page : undefined;
  }

  /** 搜索结果只是路径提示。点击后再核实每级目录和文件身份，不能直接按返回的路径读取。 */
  async openWorkspaceMatch(node: FileNode, active: () => boolean): Promise<boolean> {
    const browser = this.fileBrowser;
    const epoch = this.connectionEpoch;
    if (!browser || !this.mobileAttachmentScoped || browser.loading() || browser.preview ||
      !workspaceRelativePath(node.path) || node.name !== node.path.slice(node.path.lastIndexOf('/') + 1) ||
      (node.kind !== NodeKind.FILE && node.kind !== NodeKind.DIRECTORY)) { return false; }
    const current = (): boolean => browser === this.fileBrowser && browser.valid() &&
      epoch === this.connectionEpoch && browser.scope === this.selectedSessionId && active();
    const directory = node.kind === NodeKind.DIRECTORY;
    if (!current() || !await browser.locate(node.path, directory) || !current() ||
      browser.focus !== node.path || browser.preview) { return false; }
    if (directory) { return true; }
    await browser.open(node.path, node.name, 1, false);
    return current() && this.fileBrowser?.preview?.path === node.path;
  }

  /** 文件链接只定位目录项，用户另行点击才发起文本读取。 */
  async locateWorkspaceFile(path: string, sessionId: string): Promise<boolean> {
    if (!sessionId || sessionId !== this.selectedSessionId) { return false; }
    const browser: WorkspaceFileBrowser | undefined = this.beginFileBrowser(sessionId);
    return browser !== undefined && await browser.locate(path);
  }

  private deliverablePaths(): string[] {
    const out: string[] = [];
    const seen: string[] = [];
    for (const item of this.trajectoryList) {
      if (item.kind !== TrajectoryKind.DELIVERABLE || item.changeSeq !== undefined || item.changeTurn !== undefined) {
        continue;
      }
      const docs: PresentedDocument[] | undefined = item.presentedDocuments;
      if (docs !== undefined && docs.length > 0) {
        for (const doc of docs) {
          if (safeDeliverablePath(doc.path) && seen.indexOf(doc.path) < 0) {
            seen.push(doc.path);
            out.push(doc.path);
          }
        }
        continue;
      }
      if (item.fileName.length > 0 && safeDeliverablePath(item.fileName) && seen.indexOf(item.fileName) < 0) {
        seen.push(item.fileName);
        out.push(item.fileName);
      }
    }
    return out;
  }

  async toggleDirectory(path: string): Promise<void> {
    await this.fileBrowser?.toggle(path);
  }

  async openFile(path: string, name: string, line: number = 1, paging: boolean = false): Promise<void> {
    await this.fileBrowser?.open(path, name, line, paging);
  }

  async reloadFilePreview(page: FilePreview): Promise<void> {
    await this.fileBrowser?.open(page.path, page.name, 1, false, page);
  }

  watchFilePreview(page: FilePreview, changed: () => void): (() => void) | undefined {
    return this.fileBrowser?.watchPreview(page, changed);
  }

  closeFilePreview(release: boolean = false): void {
    if (release && this.fileBrowser) {
      this.fileBrowser.dispose();
      this.fileBrowser = undefined;
      this.notify();
      return;
    }
    this.fileBrowser?.close();
  }

  /**
   * 契约被破坏时重新快照（P0-2）。
   *
   * 为什么不是"补一条 ACK 继续跑"：轨迹是 append-only 的呈现层，一旦中间缺帧，唯一的
   * 正确答案是**重新要一份快照**（Host 的快照永远是自洽的），自己拼补丁只会把错误固化。
   *
   * 为什么要限流：对端持续发坏帧时，"发现断层 → 重开流 → 又断层"会形成死循环，
   * 把本来还能用的界面刷成空白。三次为限，之后停在当前轨迹并记录，等人看一眼。
   */
  private requestFollowResync(reason: string): void {
    if (this.followResyncs >= 3) {
      this.record(`follow resync 放弃（已 ${this.followResyncs} 次）：${reason}`);
      this.lastError = `轨迹流反复失序（${reason}），已停止自动重试`;
      this.notify();
      return;
    }
    this.followResyncs += 1;
    const sessionId: string = this.selectedSessionId;
    this.record(`follow resync #${this.followResyncs}：${reason}`);
    this.cancelFollow();
    // cancelFollow 已解除同 ID 守卫。保留当前会话与内容，用户切走后旧重试失效。
    const epoch: number = this.followEpoch;
    setTimeout(() => {
      if (epoch === this.followEpoch && this.selectedSessionId === sessionId) {
        this.reopenSelectedFollow();
      }
    }, 300);
  }

  /** 处理 `session/follow` 的一帧：snapshot / event / assistant-stream */
  private handleFollowFrame(value: Object): void {
    const type: string = getString(value, 'type') ?? '';
    if (type === 'snapshot') {
      this.followAwaitingSnapshot = false;
      this.finishHistoryLoading();
      const records: Object[] | undefined = getArray(value, 'records');
      if (records !== undefined && records.length > 0) {
        this.acceptHistoryWindow(records, getBoolean(value, 'hasMore') === true, true, false);
      }
      this.applySessionProjections(value);
      this.followLastSeq = maxSeqOfRecords(records);
      this.followResyncs = 0;
      this.liveAssistant?.applySnapshot(this.selectedSessionId, getRecord(value, 'assistantStream'));
      this.record(`follow snapshot records=${records === undefined ? 0 : records.length} lastSeq=${this.followLastSeq}`);
      this.notify();
      return;
    }
    if (type === 'event') {
      const frameEvent: Object | undefined = getRecord(value, 'event');
      const frameSeq: number = frameEvent === undefined ? -1 : (getNumber(frameEvent, 'seq') ?? -1);
      /*
       * 【契约守卫】三道判断，任何一道不满足都不许把这一帧写进轨迹：
       *   ① 世代内必须先有 snapshot（否则 append 出来的轨迹没有基线，等于拼半张图）；
       *   ② seq 必须严格递增（`<=` 是重复投递，幂等丢弃）；
       *   ③ 允许的间隔只有 1（`>` 就是丢了帧，必须重新快照）。
       * 重新快照走 `requestFollowResync()`：取消当前流并重开，而不是自己拼 ACK。
       */
      if (this.followAwaitingSnapshot) {
        this.record(`follow 契约违例：snapshot 之前收到 event seq=${frameSeq} ⇒ 重新快照`);
        this.requestFollowResync('event-before-snapshot');
        return;
      }
      if (frameSeq >= 0) {
        if (frameSeq <= this.followLastSeq) {
          this.record(`follow 重复帧 seq=${frameSeq}（已到 ${this.followLastSeq}）⇒ 丢弃`);
          return;
        }
        if (this.followLastSeq >= 0 && frameSeq > this.followLastSeq + 1) {
          this.record(`follow 断层 seq=${this.followLastSeq}→${frameSeq} ⇒ 重新快照`);
          this.requestFollowResync('seq-gap');
          return;
        }
        this.followLastSeq = frameSeq;
        if (this.historyWindow !== undefined && frameSeq > this.historyWindow.last) {
          this.historyWindow.last = frameSeq;
        }
      }
      // E112：一条事件可能展开成多条（消息 + 夹带的工具调用）
      const liveEvent: Object | undefined = getRecord(value, 'event');
      const liveType: string = getString(liveEvent, 'type') ?? '';
      const liveWorkflow: boolean = liveType === 'tool-workflow/run-start' ||
        liveType === 'tool-workflow/agent-start' || liveType === 'tool-workflow/agent-end' ||
        liveType === 'tool-workflow/run-end';
      const projected: TrajectoryItem[] = projectWireRecords(value);
      const needsTrajectory: boolean = projected.length > 0 || liveType === 'compaction/summary' ||
        liveType === EVENT_TURN_END || liveWorkflow;
      let nextTrajectory: TrajectoryItem[] | undefined = undefined;
      if (needsTrajectory) {
        nextTrajectory = this.trajectoryList.slice();
      }
      if (nextTrajectory !== undefined && liveType === 'compaction/summary') {
        const sData: Object | undefined = liveEvent === undefined ? undefined : getRecord(liveEvent, 'data');
        const sSeq: number = liveEvent === undefined ? -1 : (getNumber(liveEvent, 'seq') ?? -1);
        if (sData !== undefined && Number.isSafeInteger(sSeq) && sSeq >= 0) {
          const rawId: string | undefined = getString(sData, 'compactionId');
          let valid: boolean = rawId !== undefined && rawId.length > 0 && rawId.length <= 256 &&
            !/[\s\u0000-\u001f\u007f-\u009f]/.test(rawId);
          let sourceCommandId: string = '';
          if (valid) {
            const commandField: Object | undefined = getField(sData, 'sourceCommandId');
            if (commandField !== undefined) {
              const command: string | undefined = getString(sData, 'sourceCommandId');
              if (command === undefined || command.length === 0 || command.length > 256 ||
                /[\s\u0000-\u001f\u007f-\u009f]/.test(command)) {
                valid = false;
              } else {
                sourceCommandId = command;
              }
            }
          }
          if (valid && rawId !== undefined) {
            let itemCount: number = -1;
            const shadowed: Object[] | undefined = getArray(sData, 'shadowedSeqs');
            if (shadowed !== undefined) {
              let seqsOk: boolean = true;
              for (let k = 0; k < shadowed.length; k++) {
                const value: Object = shadowed[k];
                if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
                  seqsOk = false;
                  break;
                }
              }
              if (seqsOk) {
                itemCount = shadowed.length;
              }
            }
            let tokenCount: number = -1;
            const tokenRaw: number | undefined = getNumber(sData, 'shadowedTokenCount');
            if (tokenRaw !== undefined && Number.isSafeInteger(tokenRaw) && tokenRaw >= 0) {
              tokenCount = tokenRaw;
            }
            const itemKey: string = 'ev-compaction-' + sourceCommandId.length + ':' + sourceCommandId + ':' + rawId;
            let applied: boolean = false;
            for (let k = 0; k < nextTrajectory.length; k++) {
              if (nextTrajectory[k].id === itemKey) {
                const info: CompactionInfo | undefined = nextTrajectory[k].compaction;
                if (info !== undefined) {
                  if (itemCount >= 0) { info.itemCount = itemCount; }
                  if (tokenCount >= 0) { info.tokenCount = tokenCount; }
                  info.summarySeq = sSeq;
                  applied = true;
                }
                break;
              }
            }
            if (!applied && this.pendingCompactionSummaries !== undefined) {
              this.pendingCompactionSummaries.set(itemKey, {
                itemId: itemKey,
                itemCount: itemCount,
                tokenCount: tokenCount,
                summarySeq: sSeq
              });
            }
          }
        }
      }
      let reveal: TrajectoryItem | undefined = undefined;
      if (nextTrajectory !== undefined && projected.length > 0) {
        for (let i = 0; i < projected.length; i++) {
          const incoming: TrajectoryItem = projected[i];
          const incomingInfo: CompactionInfo | undefined = incoming.compaction;
          if (incomingInfo !== undefined) {
            if (this.pendingCompactionSummaries !== undefined) {
              const patch: PendingCompactionSummary | undefined = this.pendingCompactionSummaries.get(incoming.id);
              if (patch !== undefined) {
                if (patch.itemCount >= 0) { incomingInfo.itemCount = patch.itemCount; }
                if (patch.tokenCount >= 0) { incomingInfo.tokenCount = patch.tokenCount; }
                incomingInfo.summarySeq = patch.summarySeq;
                this.pendingCompactionSummaries.delete(incoming.id);
              }
            }
            let priorAt: number = -1;
            for (let k = 0; k < nextTrajectory.length; k++) {
              if (nextTrajectory[k].id === incoming.id) {
                priorAt = k;
                break;
              }
            }
            if (priorAt >= 0 && incomingInfo.status === 'complete') {
              const priorInfo: CompactionInfo | undefined = nextTrajectory[priorAt].compaction;
              if (priorInfo !== undefined && priorInfo.status !== 'complete') {
                if (incomingInfo.itemCount < 0) { incomingInfo.itemCount = priorInfo.itemCount; }
                if (incomingInfo.tokenCount < 0) { incomingInfo.tokenCount = priorInfo.tokenCount; }
                if (incomingInfo.summarySeq < 0) { incomingInfo.summarySeq = priorInfo.summarySeq; }
                nextTrajectory.splice(priorAt, 1);
              }
            }
          }
          const merged = appendOrMerge(nextTrajectory, incoming);
          if (liveType === 'tool/result' && incoming.toolSuccessTurn !== undefined &&
            merged.toolName === 'doc_reveal' && merged.toolCallTurn === incoming.toolSuccessTurn) {
            reveal = merged;
          }
        }
      }
      if (nextTrajectory !== undefined && liveWorkflow && liveEvent !== undefined) {
        const wData: Object | undefined = getRecord(liveEvent, 'data');
        const wPatch: WorkflowInfo | undefined = workflowEventInfo(liveType, wData);
        if (wPatch !== undefined) {
          const wId: string = workflowItemId(wPatch.id);
          const wTime: number = getNumber(liveEvent, 'time') ?? 0;
          let priorIndex: number = -1;
          for (let k = 0; k < nextTrajectory.length; k++) {
            if (nextTrajectory[k].id === wId && nextTrajectory[k].workflow !== undefined) {
              priorIndex = k;
              break;
            }
          }
          if (liveType === 'tool-workflow/run-start') {
            let base: WorkflowInfo | undefined = priorIndex >= 0
              ? nextTrajectory[priorIndex].workflow : undefined;
            if (base === undefined && this.pendingWorkflows !== undefined) {
              base = this.pendingWorkflows.get(wId);
            }
            const nextInfo: WorkflowInfo | undefined = applyWorkflowEvent(base, liveType, wData);
            if (nextInfo !== undefined) {
              if (priorIndex >= 0) {
                const incoming: TrajectoryItem = makeItem(wId, TrajectoryKind.WORKFLOW, nextTrajectory[priorIndex].at);
                incoming.speaker = Speaker.ASSISTANT;
                incoming.internal = false;
                incoming.workflow = nextInfo;
                nextTrajectory[priorIndex] = mergeTrajectoryItem(nextTrajectory[priorIndex], incoming);
              } else {
                const created: TrajectoryItem = makeItem(wId, TrajectoryKind.WORKFLOW, wTime);
                created.speaker = Speaker.ASSISTANT;
                created.internal = false;
                created.workflow = nextInfo;
                nextTrajectory.push(created);
              }
              if (this.pendingWorkflows !== undefined) {
                this.pendingWorkflows.delete(wId);
              }
            }
          } else if (priorIndex >= 0) {
            const nextInfo: WorkflowInfo | undefined = applyWorkflowEvent(
              nextTrajectory[priorIndex].workflow, liveType, wData);
            if (nextInfo !== undefined) {
              const incoming: TrajectoryItem = makeItem(wId, TrajectoryKind.WORKFLOW, nextTrajectory[priorIndex].at);
              incoming.speaker = Speaker.ASSISTANT;
              incoming.internal = false;
              incoming.workflow = nextInfo;
              nextTrajectory[priorIndex] = mergeTrajectoryItem(nextTrajectory[priorIndex], incoming);
            }
          } else if (this.pendingWorkflows !== undefined) {
            const base: WorkflowInfo | undefined = this.pendingWorkflows.get(wId);
            const nextInfo: WorkflowInfo | undefined = applyWorkflowEvent(base, liveType, wData);
            if (nextInfo !== undefined) {
              this.pendingWorkflows.set(wId, nextInfo);
            }
          }
        }
      }
      if (nextTrajectory !== undefined && liveType === EVENT_TURN_END) {
        for (let i = 0; i < nextTrajectory.length; i++) {
          const info: CompactionInfo | undefined = nextTrajectory[i].compaction;
          if (info !== undefined && info.status === 'running') {
            info.status = 'interrupted';
          }
        }
        const wfData: Object | undefined = liveEvent === undefined ? undefined : getRecord(liveEvent, 'data');
        const wfReason: string = getString(getRecord(wfData, 'reason'), 'kind') ?? '';
        const wfEndTime: number | undefined = liveEvent === undefined ? undefined : getNumber(liveEvent, 'time');
        const priorBoundary: number = Number.isFinite(this.workflowTurnBoundaryAt)
          ? this.workflowTurnBoundaryAt : -1;
        if (wfReason === 'interrupted' || wfReason === 'forked') {
          for (let i = 0; i < nextTrajectory.length; i++) {
            const wf: WorkflowInfo | undefined = nextTrajectory[i].workflow;
            if (wf !== undefined && wf.status === 'running' && nextTrajectory[i].at > priorBoundary &&
              (wfEndTime === undefined || !Number.isFinite(wfEndTime) || nextTrajectory[i].at <= wfEndTime)) {
              const incoming: TrajectoryItem = makeItem(nextTrajectory[i].id, TrajectoryKind.WORKFLOW, nextTrajectory[i].at);
              incoming.speaker = Speaker.ASSISTANT;
              incoming.internal = false;
              incoming.workflow = abandonWorkflow(wf);
              nextTrajectory[i] = mergeTrajectoryItem(nextTrajectory[i], incoming);
            }
          }
        }
        if (wfEndTime !== undefined && Number.isFinite(wfEndTime)) {
          this.noteWorkflowTurnEnd(wfEndTime, wfReason);
        }
        const endTime: number | undefined = liveEvent === undefined ? undefined : getNumber(liveEvent, 'time');
        if (endTime !== undefined && Number.isFinite(endTime)) {
          const priorEnd: number = Number.isFinite(this.compactionTurnEndAt) ? this.compactionTurnEndAt : -1;
          if (endTime > priorEnd) { this.compactionTurnEndAt = endTime; }
        }
      }
      if (nextTrajectory !== undefined) {
        this.trajectoryList = nextTrajectory;
      }
      const event: Object | undefined = liveEvent;
      if (event !== undefined) {
        this.liveAssistant?.applyDurable(event);
        this.activity.event(event);
        const eventType: string = getString(event, 'type') ?? '';
        // 未识别的事件类型要汇总到诊断页供回填形状表。
        // 判据是 `isKnownEventType()` 而**不是** `classifyEventType()` 的返回值：
        // 后者对未知类型刻意降级为 MESSAGE，用返回值判断会把「新事件」
        // 和「已知但不占行的内容事件」混为一谈，于是升级永远静默通过。
        if (!isKnownEventType(eventType)) {
          this.noteUnknown(`event:${eventType}`);
        }
        // 运行态与标题都可能因事件变化；标题取投影，需要重新拉列表才准，
        // 这里只在「轮次结束」类事件上做一次轻量刷新，避免每个 token 都拉一次列表。
        if (mayChangeTurnState(eventType) || mayChangeSessionTitle(eventType)
          || mayChangeSubagentRoster(eventType)) {
          this.scheduleSessionRefresh();
        }
        if (eventType === EVENT_TURN_END) {
          const turnData: Object | undefined = getRecord(event, 'data');
          const endedTurn: number | undefined = turnData === undefined ? undefined : getNumber(turnData, 'turn');
          if (endedTurn !== undefined && Number.isSafeInteger(endedTurn) && endedTurn > (this.visibleCompletedTurn ?? 0)) {
            this.visibleCompletedTurn = endedTurn;
          }
          /**
           * 轮次结束是**唯一**可靠的"跑完了"信号，而在此之前中枢从没处理过它：
           * `running` 只在「发送被接受」时置真、「取消」时置假，
           * 因此正常跑完一轮之后，界面会一直显示"运行中"（停止按钮再也变不回发送按钮）。
           *
           * 失败与否从 `data.reason.kind` 判定：实测失败轮次的形状是
           * `turn/end {turn, reason:{kind:'error', error:{message}}}`。
           * **判据只认 `kind === 'error'`**：其它取值（含未知的新取值）一律按"正常完成"，
           * 因为把一次正常完成误报成失败会让用户白查一场。
           */
          this.runGeneration++;
          this.running = false;
          this.turnSettling = true;
          this.startRunWatch();
          this.scheduleRunProbe(this.selectedSessionId);
          this.publishTurnNotice(event);
        }
      }
      this.notify(reveal);
      return;
    }
    if (type === 'assistant-stream') {
      // 进行中的助手输出：点亮「运行中」；实时正文/思考走独立预览通道，不触发全量 notify。
      // 只在运行态真的翻转时 notify：逐块帧不携带已渲染的正文，每帧通知会让所有监听方
      // 反复重建快照与列表（原生壳实测每帧都会重扫会话）。
      if (!this.running) {
        this.captureRunStart('');
        this.running = true;
        this.startRunWatch();
        this.notify();
      }
      const inner: Object | undefined = getRecord(value, 'frame');
      if (inner !== undefined) {
        const signal: string = this.liveAssistant?.acceptFrame(inner) ?? 'none';
        if (signal === 'rebaseline') {
          this.liveAssistant?.reset(this.selectedSessionId);
          this.requestFollowResync('assistant-stream');
        }
      }
      return;
    }
    this.noteUnknown(`follow:${type}`);
  }

  /** 从 snapshot 里读投影，更新运行态（标题等由列表投影负责） */
  private applySessionProjections(value: Object): void {
    const projections: Object | undefined = getRecord(value, 'projections');
    if (projections === undefined) {
      return;
    }
    const values: Object | undefined = getRecord(projections, 'values');
    if (values === undefined) {
      return;
    }
    const typed: Record<string, Object> = values as Record<string, Object>;
    const title: Object | undefined = typed[PROJECTION_TITLE];
    if (typeof title === 'string') {
      const text: string = title as string;
      this.updateSessionTitle(this.selectedSessionId, text, getNumber(projections, 'asOfSeq') ?? -1);
    }
    /*
     * 【E124：权限组合本来就投影过来了】线协议文档（`Wire.ets` 的投影样例）里写着
     * `"permissions":{"options":[…],"currentValue":"workspace-write"}`，而此前我们**从未读它**——
     * 界面上的"工作区内修改"是我写死的字符串，而不是 Host 的事实。
     * 这里按结构取出来（`options` 允许缺失：缺失表示这一档没有可选集合），
     * 让界面显示**宿主真正报告的档位**。
     */
    const permissions: Object | undefined = typed[PROJECTION_PERMISSIONS];
    if (permissions !== undefined) {
      const current: string = getString(permissions, 'currentValue') ?? '';
      const optionsArray: Object[] | undefined = getArray(permissions, 'options');
      const options: string[] = [];
      if (optionsArray !== undefined) {
        for (let i = 0; i < optionsArray.length; i++) {
          const one: Object = optionsArray[i];
          if (typeof one === 'string') {
            options.push(one as string);
          }
        }
      }
      if (current !== this.permissionsCurrent || options.length !== this.permissionsOptions.length) {
        this.permissionsCurrent = current;
        this.permissionsOptions = options;
        this.notify();
      }
    }
    this.activity.snapshot(projections);
    this.notify();
  }

  private updateSessionTitle(sessionId: string, title: string, seq: number): void {
    const known = this.confirmedTitles.get(sessionId);
    if (known !== undefined) {
      if (seq < known.seq || (seq === known.seq && known.title !== title)) { return; }
      known.seq = seq;
      known.title = title;
    }
    let changed: boolean = false;
    const next: SessionListItem[] = [];
    for (let i = 0; i < this.sessions.length; i++) {
      const s: SessionListItem = this.sessions[i];
      if (s.id === sessionId && s.title !== title) {
        changed = true;
        next.push({
          id: s.id, title: title, cwd: s.cwd, updatedAt: s.updatedAt, createdAt: s.createdAt,
          running: s.running, blank: s.blank, raw: s.raw,
          parentSessionId: s.parentSessionId, origin: s.origin,
          subagentCatalog: s.subagentCatalog, subagentTiming: s.subagentTiming,
          tokenTotal: s.tokenTotal
        });
      } else {
        next.push(s);
      }
    }
    if (changed) {
      this.sessions = next;
    }
  }

  /** 只为手动更名涉及的会话记住已确认序号。其他列表字段继续由新投影更新。 */
  private reconcileSessionTitles(items: SessionListItem[]): void {
    for (const item of items) {
      const known = this.confirmedTitles.get(item.id);
      if (known === undefined) { continue; }
      const projection = getRecord(item.raw, 'projections');
      const seq = getNumber(projection, 'asOfSeq') ?? -1;
      const title = getString(getRecord(projection, 'values'), PROJECTION_TITLE);
      if (Number.isSafeInteger(seq) && seq > known.seq && title?.trim()) {
        known.seq = seq;
        known.title = title;
      }
      item.title = known.title;
    }
  }

  /** 菜单可操作列表里的非当前行。只认打开菜单时的主机、会话和工作区，不切换当前详情。 */
  private actionSession(item: SessionListItem, host: number): SessionListItem | undefined {
    if (!this.unaryReady || host !== this.hostRevision || !item.id || item.origin || item.parentSessionId ||
      this.archivedIds.includes(item.id) || (this.selectedSessionId === item.id && this.selectedSubagentParentId)) {
      return undefined;
    }
    return this.sessions.find((row: SessionListItem): boolean => row.id === item.id && row.cwd === item.cwd &&
      !row.origin && !row.parentSessionId);
  }

  /** 以 Host 返回的规范化标题和落盘序号为准。读取投影不能覆盖已确认的更新。 */
  async renameSession(item: SessionListItem, title: string, host: number): Promise<ActionNotice> {
    const target = this.actionSession(item, host);
    if (target === undefined || target.title !== item.title || this.sessionActionWriter !== undefined) {
      return notice('session.action-unavailable');
    }
    const text = title.trim();
    if (!text) { return notice('session.title-invalid'); }
    const request: Record<string, Object> = { 'sessionId': target.id, 'title': text };
    const args = argsFor(SESSION_RENAME_ENDPOINT, request);
    if (args === undefined) { return notice('session.action-unavailable'); }
    let state = this.confirmedTitles.get(target.id);
    if (state === undefined) {
      state = { title: target.title, seq: getNumber(getRecord(target.raw, 'projections'), 'asOfSeq') ?? -1 };
      this.confirmedTitles.set(target.id, state);
    }
    this.sessionActionWriter = args;
    try {
      const result = await this.conn.call(SESSION_RENAME_ENDPOINT, args, { allowAuthRetry: false });
      if (this.sessionActionWriter !== args || this.actionSession(target, host) === undefined) {
        return notice('session.action-unavailable');
      }
      const accepted = getString(result.value, 'title');
      const seq = getNumber(result.value, 'seq');
      if (!result.ok || !accepted || !accepted.trim() || seq === undefined || !Number.isSafeInteger(seq) || seq < 0) {
        return notice('session.action-failed');
      }
      if (seq <= state.seq && accepted !== state.title) { return notice('session.action-unavailable'); }
      this.updateSessionTitle(target.id, accepted, seq);
      this.notify();
      return noticeWith('session.renamed', 'title', accepted);
    } catch (err) {
      return notice('session.action-failed');
    } finally {
      if (this.sessionActionWriter === args) { this.sessionActionWriter = undefined; }
    }
  }

  /** 空数组是合法完整快照，缺字段、重复或异常条目均不能当成空列表。 */
  private registrySessionIds(value: Object | undefined, key: string): string[] | undefined {
    if (value === undefined) { return undefined; }
    const raw = getArray(value, key);
    if (raw === undefined) { return undefined; }
    const ids = getStringArray(value, key);
    if (ids.length !== raw.length || ids.some((id: string): boolean => !id.trim()) ||
      new Set<string>(ids).size !== ids.length) { return undefined; }
    return ids;
  }

  async setSessionPinned(item: SessionListItem, pinned: boolean, host: number): Promise<ActionNotice> {
    const target = this.actionSession(item, host);
    if (target === undefined || target.title !== item.title || this.sessionActionWriter !== undefined ||
      !this.sessionPinReady || this.pinnedIds.includes(item.id) === pinned) {
      return notice('session.action-unavailable');
    }
    const endpoint = pinned ? WORKSPACE_PIN_SESSION_ENDPOINT : WORKSPACE_UNPIN_SESSION_ENDPOINT;
    const request: Record<string, Object> = { 'sessionId': target.id };
    const args = argsFor(endpoint, request);
    if (args === undefined) { return notice('session.action-unavailable'); }
    const revision = this.pinRevision;
    this.sessionActionWriter = args;
    try {
      const result = await this.conn.call(endpoint, args, { allowAuthRetry: false });
      if (this.sessionActionWriter !== args || !this.sessionPinReady || this.actionSession(target, host) === undefined) {
        return notice('session.action-unavailable');
      }
      const ids = this.registrySessionIds(result.value, 'pinnedSessionIds');
      if (!result.ok || ids === undefined || ids.includes(target.id) !== pinned) {
        return notice('session.action-failed');
      }
      // .52 的写回和 follow 都是全量集合，回包没有版本。流先到时不能用迟到的写回覆盖它。
      if (this.pinRevision === revision) {
        this.pinnedIds = ids.filter((id: string): boolean => !this.archivedIds.includes(id));
        this.pinRevision++;
        this.notify();
      } else if (this.pinnedIds.includes(target.id) !== pinned) {
        return notice('session.action-unavailable');
      }
      return notice(pinned ? 'session.pinned' : 'session.unpinned');
    } catch (err) {
      return notice('session.action-failed');
    } finally {
      if (this.sessionActionWriter === args) { this.sessionActionWriter = undefined; }
    }
  }

  // ───────────────────────── 控制流（队列/作业/投影） ─────────────────────────

  /** 先断开旧回调，再取消旧流。取消的同步回调不能覆盖刚订阅的新流。 */
  private stopWorkspaceStream(): number {
    const epoch: number = ++this.workspaceEpoch;
    this.sessionPinReady = false;
    const cancel: (() => void) | undefined = this.cancelWorkspace;
    this.cancelWorkspace = undefined;
    if (cancel !== undefined) {
      try { cancel(); } catch { /* 流已经关闭 */ }
    }
    return epoch;
  }

  /**
   * 工作区注册表变更流（E132）。
   *
   * 【首帧是基线，后续是增量】实测形状（`dsh-api-workspace-controller` 的类型定义）：
   *   `{type:'baseline', value:{items: WorkspaceView[], archivedSessionIds}}`
   *   `{type:'upsert', workspace}`（增量）
   * 注册表是**唯一**给出 `workspaceId` 的地方；`workspace/delete` 与
   * `workspace/archiveSession` 都以 id 为键，所以这条流是那两个动作的前置。
   *
   * 【失败不阻断连接】拿不到注册表只影响"删除工作区/看归档"这两件事，
   * 不该让整个客户端连不上——所以这里失败只记账，不改 phase。
   */
  private openWorkspaceStream(): void {
    const host: number = this.hostRevision;
    const epoch: number = this.stopWorkspaceStream();
    const current = (): boolean => this.hostRevision === host && this.workspaceEpoch === epoch;
    if (!current()) { return; }
    // ArkTS 禁止无类型的空对象字面量：先声明再传
    const empty: Record<string, Object> = {};
    const args: Object | undefined = argsFor(WORKSPACE_FOLLOW_ENDPOINT, empty as Object);
    if (args === undefined) {
      this.record('workspace/follow 不在兼容上表');
      return;
    }
    const sink: StreamSink = {
      onItem: (value: Object) => {
        if (current()) { this.handleWorkspaceFrame(value); }
      },
      onError: (code: string, message: string) => {
        if (!current()) { return; }
        this.sessionPinReady = false;
        this.record(`workspace follow error ${code}`);
        this.lastError = `工作区注册表流异常：${friendlyFailure(code, message)}`;
        this.notify();
      },
      onEnd: () => {
        if (current()) {
          this.sessionPinReady = false;
          this.record('workspace follow end');
          this.notify();
        }
      }
    };
    const cancel: (() => void) | undefined = this.conn.openStream(WORKSPACE_FOLLOW_ENDPOINT, args, sink);
    if (!current()) {
      try { cancel?.(); } catch { /* 开流期间已切换 */ }
      return;
    }
    this.cancelWorkspace = cancel;
    /*
     * E164：**开流本身也要记账**。此前只有失败分支有记录，于是设备上"没有 baseline 也没有 error"
     * 时无法判断到底是"流没开"还是"开了但没送数据"——这正是归档集在重启后为空、
     * 归档会话"复活"的取证卡点。加上这一行，一次真机运行就能分清。
     */
    this.record(`workspace follow opened cancel=${this.cancelWorkspace === undefined ? 'none' : 'ok'}`);
  }

  /** 停止已读状态流：递增世代并清空在途写回，旧帧与旧回执全部失效。 */
  private stopSessionReadingStream(): number {
    const epoch: number = (this.readingEpoch ?? 0) + 1;
    this.readingEpoch = epoch;
    if (this.readingModel !== undefined) { this.readingModel.disconnect(); }
    this.sessionReadingWriter = new Map<string, number>();
    this.sessionReadingAttempts = new Map<string, string>();
    const cancel: (() => void) | undefined = this.cancelSessionReading;
    this.cancelSessionReading = undefined;
    if (cancel !== undefined) {
      try { cancel(); } catch { /* 流已经关闭 */ }
    }
    return epoch;
  }

  /**
   * sessionStatus/follow：首帧 baseline 整表替换，后续 changed 按会话替换。
   * 与 workspace/follow 同生命周期；失败只关闭已读写开关，不改连接阶段或会话主路径。
   */
  private openSessionReadingStream(): void {
    const host: number = this.hostRevision;
    const epoch: number = this.stopSessionReadingStream();
    const current = (): boolean => host === this.hostRevision && epoch === this.readingEpoch;
    if (!current()) { return; }
    const model: SessionReadingModel | undefined = this.readingModel;
    if (model === undefined) { return; }
    const empty: Record<string, Object> = {};
    const args: Object | undefined = argsFor(SESSION_READING_FOLLOW_ENDPOINT, empty as Object);
    if (args === undefined) {
      this.record('sessionStatus/follow 不在兼容上表');
      model.disconnect();
      return;
    }
    const sink: StreamSink = {
      onItem: (value: Object) => {
        if (!current()) { return; }
        const beforeReady: boolean = model.ready;
        if (!model.applyFrame(value)) {
          this.record('sessionStatus/follow 丢弃无效或乱序帧');
          return;
        }
        if (!beforeReady && model.ready) {
          this.sessionReadingAttempts = new Map<string, string>();
        }
        if (model.ready && this.sessionReadingEnteredId.length > 0) {
          const enteredRow: SessionReadingRow | undefined = model.row(this.sessionReadingEnteredId);
          if (enteredRow === undefined || !enteredRow.manualUnread) {
            this.sessionReadingEnteredId = '';
          }
        }
        this.notify();
      },
      onError: (code: string, message: string) => {
        if (!current()) { return; }
        model.disconnect();
        this.cancelSessionReading = undefined;
        this.record(`sessionStatus/follow error ${code}`);
        this.notify();
      },
      onEnd: () => {
        if (!current()) { return; }
        model.disconnect();
        this.cancelSessionReading = undefined;
        this.record('sessionStatus/follow end');
        this.notify();
      }
    };
    const cancel: (() => void) | undefined = this.conn.openStream(SESSION_READING_FOLLOW_ENDPOINT, args, sink);
    if (!current()) {
      try { cancel?.(); } catch { /* 开流期间已切换 */ }
      return;
    }
    if (cancel === undefined) {
      model.disconnect();
      this.record('sessionStatus/follow unavailable');
      this.notify();
      return;
    }
    this.cancelSessionReading = cancel;
    this.record(`sessionStatus/follow opened cancel=${this.cancelSessionReading === undefined ? 'none' : 'ok'}`);
  }

  /**
   * 显式标记已读/未读（对齐 .52 SessionReadModel.mark）。
   * 请求回执不写投影；只有 follow changed 帧能改变记录。同会话在途请求去重，失败不自动重放。
   */
  async markSessionReading(id: string, host: number, unread: boolean): Promise<boolean> {
    const model: SessionReadingModel | undefined = this.readingModel;
    if (model === undefined || !model.ready || !this.unaryReady) { return false; }
    if (host !== this.hostRevision) { return false; }
    if (typeof unread !== 'boolean') { return false; }
    if (typeof id !== 'string' || id.length === 0 || id.length > 512) { return false; }
    let known: boolean = this.selectedSessionId === id;
    if (!known) {
      const rows: SessionListItem[] = this.sessions ?? [];
      for (let i: number = 0; i < rows.length; i++) {
        if (rows[i].id === id) { known = true; break; }
      }
    }
    if (!known && model.row(id) === undefined) { return false; }
    const currentPending: Map<string, number> = this.sessionReadingWriter ?? new Map<string, number>();
    this.sessionReadingWriter = currentPending;
    if (currentPending.has(id)) { return false; }
    const row: SessionReadingRow | undefined = model.row(id);
    const throughTurn: number = row === undefined ? 0 : row.completedTurn;
    if (!Number.isSafeInteger(throughTurn) || throughTurn < 0) { return false; }
    const action: Record<string, Object> = {};
    if (unread === true) {
      action['type'] = 'unread';
    } else {
      action['type'] = 'read';
      action['throughTurn'] = throughTurn;
    }
    const body: Record<string, Object> = {};
    body['sessionId'] = id;
    body['action'] = action as Object;
    const args: Object | undefined = argsFor(SESSION_READING_MARK_ENDPOINT, body as Object);
    if (args === undefined) { return false; }
    const epoch: number = this.readingEpoch ?? 0;
    const token: number = (this.readingSerial ?? 0) + 1;
    this.readingSerial = token;
    const pendingOwner: Map<string, number> = currentPending;
    pendingOwner.set(id, token);
    let result: RpcResult | undefined = undefined;
    try {
      result = await this.conn.call(SESSION_READING_MARK_ENDPOINT, args, { allowAuthRetry: false });
    } catch (e) {
      result = undefined;
    }
    if (pendingOwner.get(id) === token) { pendingOwner.delete(id); }
    const alive: boolean = host === this.hostRevision && epoch === (this.readingEpoch ?? 0)
      && this.readingModel === model && model.ready && this.sessionReadingWriter === pendingOwner;
    if (!alive) { return false; }
    if (result === undefined || !result.ok) {
      const code: string = result === undefined || result.error === undefined ? 'unknown' : result.error.code;
      this.record(`sessionStatus/mark fail ${code}`);
      return false;
    }
    return true;
  }

  /**
   * 消息页可见时由界面显式通知的已读确认（对齐 .52 acknowledge.ts）。
   * 只确认当前选中会话已加载到正文的轮次；显式手动提醒仅在新进入该会话后确认时才清除。
   */
  async acknowledgeReading(id: string, host: number, throughTurn: number, entered: boolean): Promise<boolean> {
    const model: SessionReadingModel | undefined = this.readingModel;
    if (model === undefined || !model.ready || !this.unaryReady) { return false; }
    if (host !== this.hostRevision) { return false; }
    if (typeof id !== 'string' || id.length === 0 || id.length > 512) { return false; }
    if (this.selectedSessionId !== id) { return false; }
    if (!Number.isSafeInteger(throughTurn) || throughTurn < 0) { return false; }
    const visible: number = this.visibleCompletedTurn ?? 0;
    if (throughTurn !== visible) { return false; }
    const row: SessionReadingRow | undefined = model.row(id);
    if (row === undefined) { return false; }
    const clearing: boolean = entered === true && this.sessionReadingEnteredId === id;
    if (!clearing && row.completedTurn <= row.readTurn) { return false; }
    if (row.completedTurn !== 0 && row.completedTurn > visible) { return false; }
    const currentPending: Map<string, number> = this.sessionReadingWriter ?? new Map<string, number>();
    this.sessionReadingWriter = currentPending;
    if (currentPending.has(id)) { return false; }
    const attempts: Map<string, string> = this.sessionReadingAttempts ?? new Map<string, string>();
    this.sessionReadingAttempts = attempts;
    const attemptKey: string = host + ':' + row.completedTurn;
    if (attempts.get(id) === attemptKey) { return false; }
    const action: Record<string, Object> = {};
    action['type'] = clearing ? 'read' : 'acknowledge';
    action['throughTurn'] = throughTurn;
    const body: Record<string, Object> = {};
    body['sessionId'] = id;
    body['action'] = action as Object;
    const args: Object | undefined = argsFor(SESSION_READING_MARK_ENDPOINT, body as Object);
    if (args === undefined) { return false; }
    const epoch: number = this.readingEpoch ?? 0;
    const token: number = (this.readingSerial ?? 0) + 1;
    this.readingSerial = token;
    const pendingOwner: Map<string, number> = currentPending;
    pendingOwner.set(id, token);
    attempts.set(id, attemptKey);
    if (clearing) { this.sessionReadingEnteredId = ''; }
    let result: RpcResult | undefined = undefined;
    try {
      result = await this.conn.call(SESSION_READING_MARK_ENDPOINT, args, { allowAuthRetry: false });
    } catch (e) {
      result = undefined;
    }
    if (pendingOwner.get(id) === token) { pendingOwner.delete(id); }
    const alive: boolean = host === this.hostRevision && epoch === (this.readingEpoch ?? 0)
      && this.readingModel === model && model.ready && this.sessionReadingWriter === pendingOwner
      && this.selectedSessionId === id;
    if (!alive) { return false; }
    if (result === undefined || !result.ok) {
      const code: string = result === undefined || result.error === undefined ? 'unknown' : result.error.code;
      this.record(`sessionStatus/ack fail ${code}`);
      return false;
    }
    return true;
  }

  /** 处理注册表帧：基线整表替换，增量按 id upsert */
  private handleWorkspaceFrame(value: Object): void {
    const type: string = getString(value, 'type') ?? '';
    if (type === 'baseline' || type === 'replace') {
      const baseline: Object | undefined = getRecord(value, 'value');
      if (baseline === undefined) {
        return;
      }
      this.workspaceRows = projectWorkspaceRows(baseline);
      this.archivedIds = getStringArray(baseline, 'archivedSessionIds');
      this.archiveRevision++;
      const pins = getField(baseline, 'pinnedSessionIds') === undefined ? undefined :
        this.registrySessionIds(baseline, 'pinnedSessionIds');
      this.sessionPinReady = pins !== undefined;
      this.pinnedIds = pins?.filter((id: string): boolean => !this.archivedIds.includes(id)) ?? [];
      this.pinRevision++;
      /*
       * E166：**把 id 打出来**，而不是只报个数。
       * 反馈②（归档会话仍出现在工作区）卡在"分组里那些行到底在不在归档集里"——
       * 只报 `archived=3` 无法回答这个问题。这一行让下一次真机运行直接给出答案
       * （E164 修好了 hilog 通道，记账才真正可用于排障）。
       */
      this.record(`workspace baseline items=${this.workspaceRows.length} archived=${this.archivedIds.length}`
        + ` ids=${this.archivedIds.map((v: string) => v.substring(0, 12)).join(',')}`);
      this.notify();
      return;
    }
    if (type === 'pinned') {
      const pins = this.registrySessionIds(value, 'pinnedSessionIds');
      this.sessionPinReady = pins !== undefined;
      if (pins !== undefined) { this.pinnedIds = pins.filter((id: string): boolean => !this.archivedIds.includes(id)); }
      this.pinRevision++;
      this.notify();
      return;
    }
    if (type === 'archived') {
      const archived = this.registrySessionIds(value, 'archivedSessionIds');
      if (archived !== undefined) {
        this.acceptArchiveSet(archived);
        this.notify();
      }
      return;
    }
    if (type === 'upsert') {
      const ws: Object | undefined = getRecord(value, 'workspace');
      if (ws === undefined) {
        return;
      }
      const row: WorkspaceRow | undefined = projectWorkspaceRow(ws);
      if (row === undefined) {
        return;
      }
      const next: WorkspaceRow[] = [];
      let replaced: boolean = false;
      for (let i = 0; i < this.workspaceRows.length; i++) {
        if (this.workspaceRows[i].id === row.id) {
          next.push(row);
          replaced = true;
        } else {
          next.push(this.workspaceRows[i]);
        }
      }
      if (!replaced) {
        next.push(row);
      }
      this.workspaceRows = next;
      this.notify();
    }
  }

  /**
   * 删除一个工作区注册（E132）。请求 `{workspaceId}`，回复 `{deleted:true}`。
   *
   * 【只删注册，不删目录】官方语义如此：删除的是"这个目录曾被登记为工作区"这件事，
   * 磁盘上的文件一个都不动。界面上必须把这句话写清楚，否则没人敢按。
   */
  async deleteWorkspace(workspaceId: string): Promise<ActionNotice> {
    if (workspaceId.length === 0) {
      return notice('workspace.no-id');
    }
    if (!this.unaryReady) {
      return noticeWith('offline', 'action', 'workspace.delete');
    }
    const inner: Record<string, Object> = {};
    inner['workspaceId'] = workspaceId;
    const args: Object | undefined = argsFor(WORKSPACE_DELETE_ENDPOINT, inner as Object);
    if (args === undefined) {
      return noticeWith('contract.missing', 'endpoint', WORKSPACE_DELETE_ENDPOINT);
    }
    const host: number = this.hostRevision;
    const result: RpcResult = await this.conn.call(WORKSPACE_DELETE_ENDPOINT, args);
    if (host !== this.hostRevision) { return noticeWith('offline', 'action', 'workspace.delete'); }
    if (!result.ok) {
      const f = result.error;
      const code: string = f === undefined ? 'unknown' : f.code;
      this.record(`workspace/delete fail ${code}`);
      return noticeWith('workspace.delete.failed', 'reason',
        friendlyFailure(code, f === undefined ? '' : f.message));
    }
    // 本地立即过滤（流的增量帧可能稍后才到，界面不该等它）
    const next: WorkspaceRow[] = [];
    for (let i = 0; i < this.workspaceRows.length; i++) {
      if (this.workspaceRows[i].id !== workspaceId) {
        next.push(this.workspaceRows[i]);
      }
    }
    this.workspaceRows = next;
    this.record(`workspace/delete ok ${workspaceId.substring(0, 8)}`);
    this.notify();
    return notice('workspace.deleted');
  }

  /**
   * 重命名工作区登记（对齐 Web `workspace/rename`）。请求 `{workspaceId, title}`，
   * 回复 `{workspace}`；空白标题本地拒绝，重名由 Host 以 `workspace/name-conflict` 拒绝。
   * 只改显示名，不改目录、文件与会话归属。
   */
  async renameWorkspace(workspaceId: string, title: string): Promise<ActionNotice> {
    const nextTitle: string = title.trim();
    if (workspaceId.length === 0) {
      return notice('workspace.no-id');
    }
    if (nextTitle.length === 0) {
      return notice('workspace.rename.empty');
    }
    if (!this.unaryReady) {
      return noticeWith('offline', 'action', 'workspace.rename');
    }
    const inner: Record<string, Object> = {};
    inner['workspaceId'] = workspaceId;
    inner['title'] = nextTitle;
    const args: Object | undefined = argsFor(WORKSPACE_RENAME_ENDPOINT, inner as Object);
    if (args === undefined) {
      return noticeWith('contract.missing', 'endpoint', WORKSPACE_RENAME_ENDPOINT);
    }
    const host: number = this.hostRevision;
    const result: RpcResult = await this.conn.call(WORKSPACE_RENAME_ENDPOINT, args);
    if (host !== this.hostRevision) { return noticeWith('offline', 'action', 'workspace.rename'); }
    if (!result.ok) {
      const f = result.error;
      const code: string = f === undefined ? 'unknown' : f.code;
      this.record(`workspace/rename fail ${code}`);
      return noticeWith('workspace.rename.failed', 'reason',
        friendlyFailure(code, f === undefined ? '' : f.message));
    }
    const updated = getRecord(result.value, 'workspace');
    const row: WorkspaceRow | undefined = updated === undefined ? undefined : projectWorkspaceRow(updated);
    if (row === undefined || row.id !== workspaceId) {
      return notice('workspace.rename.failed');
    }
    const next: WorkspaceRow[] = [];
    for (let i = 0; i < this.workspaceRows.length; i++) {
      next.push(this.workspaceRows[i].id === workspaceId ? row : this.workspaceRows[i]);
    }
    if (next.length === this.workspaceRows.length) { this.workspaceRows = next; }
    this.record(`workspace/rename ok ${workspaceId.substring(0, 8)}`);
    this.notify();
    return noticeWith('workspace.renamed', 'title', row.title);
  }

  /** 上游归档会同时移除置顶。两类流帧可分开到达，不能出现一行同时归档和置顶。 */
  private acceptArchiveSet(archived: string[]): void {
    this.archivedIds = archived;
    this.archiveRevision++;
    const pins = this.pinnedIds.filter((id: string): boolean => !archived.includes(id));
    if (pins.length !== this.pinnedIds.length) {
      this.pinnedIds = pins;
      this.pinRevision++;
    }
  }

  /**
   * 归档一个会话（E132）。请求 `{sessionId}`，回复**完整**归档集合。
   *
   * 归档集是"注册表全局"的：客户端按它把会话从常规列表过滤掉——
   * 这也是官方 `workspace/follow` 基线里带 `archivedSessionIds` 的原因。
   */
  async archiveSession(sessionId: string): Promise<ActionNotice> {
    if (sessionId.length === 0) {
      return notice('archive.no-session');
    }
    if (!this.unaryReady) {
      return noticeWith('offline', 'action', 'session.archive');
    }
    const inner: Record<string, Object> = {};
    inner['sessionId'] = sessionId;
    const args: Object | undefined = argsFor(WORKSPACE_ARCHIVE_SESSION_ENDPOINT, inner as Object);
    if (args === undefined) {
      return noticeWith('contract.missing', 'endpoint', WORKSPACE_ARCHIVE_SESSION_ENDPOINT);
    }
    const host: number = this.hostRevision;
    const archiveRevision = this.archiveRevision;
    if (this.pendingArchiveIds.includes(sessionId)) { return notice('archive.failed'); }
    this.pendingArchiveIds.push(sessionId);
    try {
      const result: RpcResult = await this.conn.call(WORKSPACE_ARCHIVE_SESSION_ENDPOINT, args);
      if (host !== this.hostRevision) { return noticeWith('offline', 'action', 'session.archive'); }
      if (!result.ok) {
        const f = result.error;
        const code: string = f === undefined ? 'unknown' : f.code;
        this.record(`workspace/archiveSession fail ${code}`);
        return noticeWith('archive.failed', 'reason',
          friendlyFailure(code, f === undefined ? '' : f.message));
      }
      const archived = this.registrySessionIds(result.value, 'archivedSessionIds');
      if (archived === undefined || !archived.includes(sessionId)) { return notice('archive.failed'); }
      if (this.archiveRevision === archiveRevision) { this.acceptArchiveSet(archived); }
      if (!this.archivedIds.includes(sessionId)) { return notice('archive.failed'); }
      this.record(`archive ok ${sessionId.substring(0, 12)}（归档集 ${this.archivedIds.length}）`);
      this.notify();
      return notice('session.archived');
    } finally {
      if (host === this.hostRevision) {
        this.pendingArchiveIds = this.pendingArchiveIds.filter((id: string): boolean => id !== sessionId);
      }
    }
  }


  /**
   * 带运行态确认的归档请求（对齐 Web 的两段式确认）。
   * stopActivity=false：会话仍有运行中的回合/作业/子智能体/定时执行时，Host 以
   * `workspace/session-active` 拒绝且不写入；这里解析 details.activity 供界面列出对象。
   * 确认后调用 stopActivity=true：Host 先写归档，再请求停止各活动家族。
   * 被拒绝时不修改任何本地归档状态。
   */
  async archiveSessionAttempt(sessionId: string, stopActivity: boolean): Promise<ArchiveAttempt> {
    const failed: ArchiveAttempt = { status: 'failed', archivedSessionIds: [], activity: [], reason: '' };
    if (sessionId.length === 0) {
      failed.reason = 'archive.no-session';
      return failed;
    }
    if (!this.unaryReady) {
      failed.reason = 'offline';
      return failed;
    }
    const inner: Record<string, Object> = {};
    inner['sessionId'] = sessionId;
    if (stopActivity) { inner['stopActivity'] = true; }
    const args: Object | undefined = argsFor(WORKSPACE_ARCHIVE_SESSION_ENDPOINT, inner as Object);
    if (args === undefined) {
      failed.reason = 'contract.missing';
      return failed;
    }
    const host: number = this.hostRevision;
    const archiveRevision = this.archiveRevision;
    if (this.pendingArchiveIds.includes(sessionId)) { return failed; }
    this.pendingArchiveIds.push(sessionId);
    try {
      const result: RpcResult = await this.conn.call(WORKSPACE_ARCHIVE_SESSION_ENDPOINT, args);
      if (host !== this.hostRevision) { failed.reason = 'offline'; return failed; }
      if (!result.ok) {
        const f = result.error;
        const code: string = f === undefined ? 'unknown' : f.code;
        this.record(`workspace/archiveSession fail ${code}`);
        if (code === 'workspace/session-active') {
          const activity: ArchiveActivityGroup[] = archiveActivityGroups(f);
          if (activity.length > 0) {
            return { status: 'active', archivedSessionIds: [], activity: activity, reason: '' };
          }
        }
        failed.reason = friendlyFailure(code, f === undefined ? '' : f.message);
        return failed;
      }
      const archived = this.registrySessionIds(result.value, 'archivedSessionIds');
      if (archived === undefined || !archived.includes(sessionId)) {
        failed.reason = 'archive.failed';
        return failed;
      }
      if (this.archiveRevision === archiveRevision) { this.acceptArchiveSet(archived); }
      if (!this.archivedIds.includes(sessionId)) {
        failed.reason = 'archive.failed';
        return failed;
      }
      this.record(`archive ok ${sessionId.substring(0, 12)}（归档集 ${this.archivedIds.length}）${stopActivity ? ' stop' : ''}`);
      this.notify();
      return { status: 'archived', archivedSessionIds: archived, activity: [], reason: '' };
    } finally {
      if (host === this.hostRevision) {
        this.pendingArchiveIds = this.pendingArchiveIds.filter((id: string): boolean => id !== sessionId);
      }
    }
  }


  /**
   * 归档整个工作区的全部未归档会话（对齐 Web `workspace/archiveAllSessions`）。
   * Host 在任一成员仍有运行中工作时整体拒绝（`workspace/sessions-active`）且不写入，
   * 界面据此列出活动会话并报告“未归档任何会话”；成功时只返回新增 id 集合供撤销。
   */
  async archiveWorkspaceSessions(workspaceId: string): Promise<ArchiveWorkspaceAttempt> {
    const failed: ArchiveWorkspaceAttempt = {
      status: 'failed', archivedSessionIds: [], newlyArchivedSessionIds: [], activeSessions: [], reason: ''
    };
    if (workspaceId.length === 0) {
      failed.reason = 'workspace.no-id';
      return failed;
    }
    if (!this.unaryReady) {
      failed.reason = 'offline';
      return failed;
    }
    const inner: Record<string, Object> = {};
    inner['workspaceId'] = workspaceId;
    const args: Object | undefined = argsFor(WORKSPACE_ARCHIVE_ALL_SESSIONS_ENDPOINT, inner as Object);
    if (args === undefined) {
      failed.reason = 'contract.missing';
      return failed;
    }
    const host: number = this.hostRevision;
    const archiveRevision = this.archiveRevision;
    const result: RpcResult = await this.conn.call(WORKSPACE_ARCHIVE_ALL_SESSIONS_ENDPOINT, args);
    if (host !== this.hostRevision) { failed.reason = 'offline'; return failed; }
    if (!result.ok) {
      const f = result.error;
      const code: string = f === undefined ? 'unknown' : f.code;
      this.record(`workspace/archiveAllSessions fail ${code}`);
      if (code === 'workspace/sessions-active') {
        const active: ArchiveActiveSession[] = archiveActiveSessions(f);
        if (active.length > 0) {
          return {
            status: 'active', archivedSessionIds: [], newlyArchivedSessionIds: [], activeSessions: active, reason: ''
          };
        }
      }
      failed.reason = friendlyFailure(code, f === undefined ? '' : f.message);
      return failed;
    }
    const archived = this.registrySessionIds(result.value, 'archivedSessionIds');
    const newly = this.registrySessionIds(result.value, 'newlyArchivedSessionIds');
    if (archived === undefined || newly === undefined) {
      failed.reason = 'archive.failed';
      return failed;
    }
    const archivedSet: Set<string> = new Set<string>(archived);
    for (let i = 0; i < newly.length; i++) {
      if (!archivedSet.has(newly[i])) {
        failed.reason = 'archive.failed';
        return failed;
      }
    }
    if (this.archiveRevision === archiveRevision) { this.acceptArchiveSet(archived); }
    this.record(`archive workspace ok ${newly.length}/${archived.length}`);
    this.notify();
    return {
      status: 'archived', archivedSessionIds: archived, newlyArchivedSessionIds: newly, activeSessions: [], reason: ''
    };
  }

  /**
   * 读取远端主机的目录列表（对齐 Web DirectoryBrowser 的远端语义）。
   * path 为空表示 Host 主目录；路径解析完全由 Host 完成，客户端不拼接路径。
   * 失败时 reason 为上游错误码（如 directory-picker/unavailable 表示该主机只提供原生选择器）。
   */
  async listRemoteDirectory(path: string): Promise<RemoteDirListing> {
    const failed: RemoteDirListing = {
      ok: false, path: '', home: '', crumbs: [], entries: [], truncated: false, reason: ''
    };
    if (!this.unaryReady) {
      failed.reason = 'offline';
      return failed;
    }
    const body: Record<string, Object> = {};
    if (path.length > 0) { body['path'] = path; }
    const args: Object | undefined = argsFor(DIRECTORY_PICKER_LIST_ENDPOINT, body as Object);
    if (args === undefined) {
      failed.reason = 'contract.missing';
      return failed;
    }
    const host: number = this.hostRevision;
    const result: RpcResult = await this.conn.call(DIRECTORY_PICKER_LIST_ENDPOINT, args);
    if (host !== this.hostRevision) { failed.reason = 'offline'; return failed; }
    if (!result.ok) {
      const f = result.error;
      failed.reason = f === undefined ? 'unknown' : f.code;
      this.record(`directoryPicker/list fail ${failed.reason}`);
      return failed;
    }
    const listing: Object | undefined = result.value !== undefined && isRecord(result.value)
      ? result.value : getRecord(result.value, 'listing');
    const listedPath: string = listing === undefined ? '' : (getString(listing, 'path') ?? '');
    if (listing === undefined || listedPath.length === 0) {
      failed.reason = 'directory-picker/invalid-listing';
      return failed;
    }
    const crumbs: RemoteDirEntry[] = projectDirectoryEntries(getArray(listing, 'crumbs'));
    const entries: RemoteDirEntry[] = projectDirectoryEntries(getArray(listing, 'entries'));
    return {
      ok: true,
      path: listedPath,
      home: getString(listing, 'home') ?? '',
      crumbs: crumbs,
      entries: entries,
      truncated: getBoolean(listing, 'truncated') === true,
      reason: ''
    };
  }

  /** 在远端主机指定父目录下创建子目录（单个目录名）；返回 Host 给出的新目录绝对路径。 */
  async createRemoteDirectory(parentPath: string, name: string): Promise<RemoteDirResult> {
    const failed: RemoteDirResult = { status: 'failed', path: '', reason: '' };
    if (!this.unaryReady) {
      failed.reason = 'offline';
      return failed;
    }
    const trimmedName: string = name.trim();
    if (parentPath.length === 0 || trimmedName.length === 0 ||
      trimmedName.indexOf('/') >= 0 || trimmedName.indexOf('\\') >= 0 ||
      trimmedName === '.' || trimmedName === '..') {
      failed.reason = 'directory-picker/invalid-name';
      return failed;
    }
    const body: Record<string, Object> = {};
    body['path'] = parentPath;
    body['name'] = trimmedName;
    const args: Object | undefined = argsFor(DIRECTORY_PICKER_CREATE_ENDPOINT, body as Object);
    if (args === undefined) {
      failed.reason = 'contract.missing';
      return failed;
    }
    const host: number = this.hostRevision;
    const result: RpcResult = await this.conn.call(DIRECTORY_PICKER_CREATE_ENDPOINT, args);
    if (host !== this.hostRevision) { failed.reason = 'offline'; return failed; }
    if (!result.ok) {
      const f = result.error;
      failed.reason = f === undefined ? 'unknown' : f.code;
      this.record(`directoryPicker/createDirectory fail ${failed.reason}`);
      return failed;
    }
    const created: string = typeof result.value === 'string' ? result.value as string
      : (getString(result.value, 'path') ?? '');
    if (created.length === 0) {
      failed.reason = 'directory-picker/create-failed';
      return failed;
    }
    return { status: 'created', path: created, reason: '' };
  }

  /**
   * 请远端主机在自己的桌面上打开系统目录选择器（仅当远端只提供 native picker 时回退使用）。
   * 返回值：picked（用户选定 Host 侧目录）/ cancelled（用户取消）/ failed。
   */
  async pickRemoteDirectory(): Promise<RemoteDirResult> {
    const failed: RemoteDirResult = { status: 'failed', path: '', reason: '' };
    if (!this.unaryReady) {
      failed.reason = 'offline';
      return failed;
    }
    const empty: Record<string, Object> = {};
    const args: Object | undefined = argsFor(DIRECTORY_PICKER_PICK_ENDPOINT, empty as Object);
    if (args === undefined) {
      failed.reason = 'contract.missing';
      return failed;
    }
    const host: number = this.hostRevision;
    let result: RpcResult;
    try {
      result = await this.conn.call(DIRECTORY_PICKER_PICK_ENDPOINT, args);
    } catch (err) {
      failed.reason = 'carrier/transport';
      return failed;
    }
    if (host !== this.hostRevision) { failed.reason = 'offline'; return failed; }
    if (!result.ok) {
      const f = result.error;
      failed.reason = f === undefined ? 'unknown' : f.code;
      this.record(`directoryPicker/pick fail ${failed.reason}`);
      return failed;
    }
    const picked: string = typeof result.value === 'string' ? result.value as string
      : (getString(result.value, 'path') ?? '');
    if (picked.length === 0) {
      return { status: 'cancelled', path: '', reason: '' };
    }
    return { status: 'picked', path: picked, reason: '' };
  }

  /**
   * 取消归档一个会话：请求 {sessionId}，回复完整归档集合。
   */
  async unarchiveSession(sessionId: string): Promise<ActionNotice> {
    if (sessionId.length === 0) {
      return notice('unarchive.no-session');
    }
    if (!this.unaryReady) {
      return noticeWith('offline', 'action', 'session.unarchive');
    }
    const inner: Record<string, Object> = {};
    inner['sessionId'] = sessionId;
    const args: Object | undefined = argsFor(WORKSPACE_UNARCHIVE_SESSION_ENDPOINT, inner as Object);
    if (args === undefined) {
      return noticeWith('contract.missing', 'endpoint', WORKSPACE_UNARCHIVE_SESSION_ENDPOINT);
    }
    const host: number = this.hostRevision;
    const archiveRevision = this.archiveRevision;
    const result: RpcResult = await this.conn.call(WORKSPACE_UNARCHIVE_SESSION_ENDPOINT, args);
    if (host !== this.hostRevision) { return noticeWith('offline', 'action', 'session.unarchive'); }
    if (!result.ok) {
      const f = result.error;
      const code: string = f === undefined ? 'unknown' : f.code;
      this.record(`workspace/unarchiveSession fail ${code}`);
      return noticeWith('unarchive.failed', 'reason',
        friendlyFailure(code, f === undefined ? '' : f.message));
    }
    const archived = this.registrySessionIds(result.value, 'archivedSessionIds');
    if (archived === undefined || archived.includes(sessionId)) { return notice('unarchive.failed'); }
    if (this.archiveRevision === archiveRevision) { this.acceptArchiveSet(archived); }
    if (this.archivedIds.includes(sessionId)) { return notice('unarchive.failed'); }
    this.record(`unarchive ok ${sessionId.substring(0, 12)}（归档集 ${this.archivedIds.length}）`);
    this.notify();
    return notice('session.unarchived');
  }

  /**
   * **复制**一个预设（E169：官方唯一的创建入口）。
   *
   * 【契约来自宿主 schema，不是猜的】`typert.host.js` 里 `agentPresets/copy` 的参数是
   * **`from` + `id` + `name`** 三个：
   * `from` = 被复制的预设标识，`id` = 新预设的标识（kebab-case），`name` = 它的显示名。
   * 这也解释了此前的崩溃：只传 `{id,name}` 时处理函数读 `from.length` 得到 undefined。
   * 复制成功后刷新名单。
   */
  async copyAgentPreset(from: string, id: string, name: string): Promise<ActionNotice> {
    if (!this.unaryReady) {
      return noticeWith('offline', 'action', 'agentPresets.copy');
    }
    if (from.length === 0 || id.length === 0 || name.length === 0) {
      return notice('preset.copy.missing');
    }
    const inner: Record<string, Object> = {};
    inner['from'] = from;
    inner['id'] = id;
    inner['name'] = name;
    const args: Object | undefined = argsFor(AGENT_PRESETS_COPY_ENDPOINT, inner as Object);
    if (args === undefined) {
      return noticeWith('contract.missing', 'endpoint', AGENT_PRESETS_COPY_ENDPOINT);
    }
    const result: RpcResult = await this.conn.call(AGENT_PRESETS_COPY_ENDPOINT, args);
    if (!result.ok) {
      const f = result.error;
      const code: string = f === undefined ? 'unknown' : f.code;
      this.record(`agentPresets/copy fail ${code}`);
      return noticeWith('preset.copy.failed', 'reason',
        friendlyFailure(code, f === undefined ? '' : f.message));
    }
    this.record(`agentPresets/copy ok ${from} → ${id}`);
    await this.refreshAgentPresets();
    return noticeWith('preset.copied', 'id', id);
  }

  /**
   * 删除一个**自定义**预设（E169）。
   *
   * 【随附预设的只读由宿主强制】真机实测：对 `standard` 调用会返回
   * `agent-presets: preset "standard" cannot be written: it ships with the deployment`
   * ⇒ 我们不需要自己判断"能不能删"，把宿主的话原样转达即可（`params.reason`）。
   */
  async deleteAgentPreset(id: string): Promise<ActionNotice> {
    if (!this.unaryReady) {
      return noticeWith('offline', 'action', 'agentPresets.deletePreset');
    }
    if (id.length === 0) {
      return notice('preset.delete.missing');
    }
    if (this.presetRows.some((row: AgentPresetRow): boolean => row.id === id && presetIsBundled(row))) {
      return noticeWith('preset.delete.failed', 'reason', '随附预设不可删除');
    }
    const inner: Record<string, Object> = {};
    inner['id'] = id;
    const args: Object | undefined = argsFor(AGENT_PRESETS_DELETE_ENDPOINT, inner as Object);
    if (args === undefined) {
      return noticeWith('contract.missing', 'endpoint', AGENT_PRESETS_DELETE_ENDPOINT);
    }
    const result: RpcResult = await this.conn.call(AGENT_PRESETS_DELETE_ENDPOINT, args);
    if (!result.ok) {
      const f = result.error;
      const code: string = f === undefined ? 'unknown' : f.code;
      this.record(`agentPresets/deletePreset fail ${code}`);
      return noticeWith('preset.delete.failed', 'reason',
        friendlyFailure(code, f === undefined ? '' : f.message));
    }
    this.record(`agentPresets/deletePreset ok ${id}`);
    await this.refreshAgentPresets();
    return noticeWith('preset.deleted', 'id', id);
  }

  canCopyAgentPreset(): boolean {
    return endpointOf(AGENT_PRESETS_COPY_ENDPOINT) !== undefined;
  }

  canDeleteAgentPreset(): boolean {
    return endpointOf(AGENT_PRESETS_DELETE_ENDPOINT) !== undefined;
  }

  /**
   * 读取一个预设的内容（E169：只读查看器用）。
   *
   * 【参数名是 `agentPreset`】宿主 schema 里 `agentPresets/read` 只有一个字段 `agentPreset`
   * （回复也是 `{agentPreset: …}`）——`id`/`presetId`/`name` 都被描述符拒过，别再试。
   */
  async readAgentPreset(id: string): Promise<string> {
    if (!this.unaryReady) {
      return '';
    }
    const inner: Record<string, Object> = {};
    inner['agentPreset'] = id;
    const args: Object | undefined = argsFor(AGENT_PRESETS_READ_ENDPOINT, inner as Object);
    if (args === undefined) {
      return '';
    }
    const result: RpcResult = await this.conn.call(AGENT_PRESETS_READ_ENDPOINT, args);
    if (!result.ok) {
      this.record(`agentPresets/read fail ${result.error === undefined ? 'unknown' : result.error.code}`);
      return '';
    }
    const value: Object | undefined = result.value;
    if (value === undefined) {
      return '';
    }
    // 当前 Host 的 agentPreset 是标识符，content 才是预设正文。
    const text: string | undefined = getString(value, 'content') ?? getString(value, 'agentPreset');
    if (text !== undefined) {
      return text;
    }
    return JSON.stringify(value, null, 2) ?? '';
  }

  /**
   * 读取**提供方目录**（E179）：官方 Models 页把"已注册路由"与"声明的可配置提供方"联合起来，
   * 前者是"当前可用"，后者是"**可添加**"。
   *
   * 【两个端点都是 NONE 形态】`llm/listProviders` 与 `llm/listConfigurableProviders` 都不收参数
   * （兼容表里 shape=NONE ⇒ `argsFor` 给出空具名参数）。**形状未在真机确证**：
   * 这里沿用既定纪律——容忍 `providers` / `items` / 裸数组三种，**都不中就返回 undefined**，
   * 由调用方把**真实顶层键**记进旁路日志（E164 之后 hdc 可见），绝不猜一个键名当事实用。
   */
  async refreshProviderCatalog(): Promise<void> {
    if (!this.unaryReady) {
      this.providerCatalogNote = '尚未连接 Host，提供方目录未读取。';
      this.notify();
      return;
    }
    const registered: string[] = await this.providerNamesFrom(LLM_LIST_PROVIDERS_ENDPOINT);
    const configurable: string[] = await this.providerNamesFrom(LLM_LIST_CONFIGURABLE_PROVIDERS_ENDPOINT);
    const merged: string[] = [];
    for (let i = 0; i < registered.length; i++) {
      if (merged.indexOf(registered[i]) < 0) {
        merged.push(registered[i]);
      }
    }
    for (let i = 0; i < configurable.length; i++) {
      if (merged.indexOf(configurable[i]) < 0) {
        merged.push(configurable[i]);
      }
    }
    this.providerCatalog = merged;
    this.providerCatalogNote = merged.length === 0
      ? '宿主没有报告可配置的提供方（两个目录都为空或形状未识别，见旁路日志）。'
      : '';
    this.record(`llm providers registered=${registered.length} configurable=${configurable.length}`);
    this.notify();
  }

  /**
   * **执行一条斜杠命令**（E188，官方命令面板的落点）。
   *
   * 名字用 `CommandCandidate.name`（宿主给的、含前导 `/`，与用户手输一致）⇒ 不翻译不拼接。
   * 参数契约缺失或执行失败时，把原因**原样**带回去并记账：若字段名与宿主不符，
   * 宿主返回的那条 `gateway/arguments-invalid` 就是唯一能告诉我们正确形状的东西——
   * 客户端不猜着"修正"。
   */
  /** 重新拉取官方权限预设目录（`permissionPresets/catalog`） */
  async refreshPermissionCatalog(): Promise<void> {
    if (!this.unaryReady) {
      return;
    }
    const empty: Record<string, Object> = {};
    const args: Object | undefined = argsFor(PERMISSION_PRESETS_CATALOG_ENDPOINT, empty as Object);
    if (args === undefined) {
      return;
    }
    const result: RpcResult = await this.conn.call(PERMISSION_PRESETS_CATALOG_ENDPOINT, args);
    if (result.ok) {
      this.permissionCatalog = projectPermissionCatalog(result.value);
      this.permissionError = '';
      this.record(`permissionPresets/catalog ok ${this.permissionCatalog.options.length} 个预设`);
    } else {
      const f: RemoteFailure | undefined = result.error;
      const code: string = f === undefined ? 'unknown' : f.code;
      this.permissionCatalog = {
        options: [],
        defaultOptions: [],
        defaultPreset: '',
        loaded: true
      };
      this.permissionError = friendlyFailure(code, f === undefined ? '' : f.message);
      this.record(`permissionPresets/catalog fail ${code}`);
    }
    this.notify();
  }

  /**
   * 设置**新会话默认权限**（设置页）。
   *
   * 官方语义：写 settings 文档里 `permission.defaultPreset`，带 namespace revision
   * 做乐观并发检查；写成功后重新读取 settings 与 catalog。
   */
  async setDefaultPermission(preset: string): Promise<ActionNotice> {
    if (!this.unaryReady) {
      return noticeWith('offline', 'action', 'permission.default');
    }
    if (!this.permissionSettings.present) {
      return noticeWith('permission.default.unavailable', 'action', 'permission.default');
    }
    if (!this.permissionSettings.writable) {
      return noticeWith('permission.default.readonly', 'action', 'permission.default');
    }
    if (preset.length === 0) {
      return notice('permission.default.empty');
    }
    if (this.permissionSaving) {
      return notice('permission.default.busy');
    }
    this.permissionSaving = true;
    this.permissionError = '';
    this.notify();
    const payload: Object = settingsMutateArgs(
      'permission', 'defaultPreset', preset, this.permissionSettings.revision);
    const result: RpcResult = await this.conn.call(SETTINGS_MUTATE_ENDPOINT, payload);
    if (!result.ok) {
      const f: RemoteFailure | undefined = result.error;
      const code: string = f === undefined ? 'unknown' : f.code;
      this.permissionSaving = false;
      this.permissionError = friendlyFailure(code, f === undefined ? '' : f.message);
      this.record(`permission default fail ${code}`);
      this.notify();
      return noticeWith('permission.default.failed', 'reason', this.permissionError);
    }
    await this.refreshSettings();
    await this.refreshPermissionCatalog();
    this.permissionSaving = false;
    this.record(`permission default set ${preset}`);
    this.notify();
    return noticeWith('permission.default.set', 'preset', preset);
  }

  /**
   * 切换**当前会话**的权限预设。
   *
   * 走 `permissionPresets/set`（`{ sessionId, preset }`，由 `argsFor` 包进 `request`）。
   * 这条依赖当前会话仍是 live Session；`commands/execute` 的 `/permission` 需要先拿到
   * agentId（新会话可能尚未加载命令目录），不可靠且会撞参数契约。
   */
  async setSessionPermission(preset: string): Promise<ActionNotice> {
    if (!this.unaryReady) {
      return noticeWith('offline', 'action', 'permission.session');
    }
    const session: string = this.selectedSessionId;
    if (session.length === 0) {
      return notice('permission.session.none');
    }
    if (preset.length === 0) {
      return notice('permission.session.empty');
    }
    const body: Record<string, Object> = {
      'sessionId': session,
      'preset': preset
    };
    const payload: Object | undefined = argsFor(PERMISSION_PRESETS_SET_ENDPOINT, body as Object);
    if (payload === undefined) {
      return noticeWith('contract.missing', 'endpoint', PERMISSION_PRESETS_SET_ENDPOINT);
    }
    const result: RpcResult = await this.conn.call(PERMISSION_PRESETS_SET_ENDPOINT, payload);
    if (!result.ok) {
      const f: RemoteFailure | undefined = result.error;
      const code: string = f === undefined ? 'unknown' : f.code;
      const why: string = friendlyFailure(code, f === undefined ? '' : f.message);
      this.record(`permissionPresets/set fail ${code}`);
      return noticeWith('permission.session.failed', 'reason', why);
    }
    this.record(`permissionPresets/set ok ${preset}`);
    return noticeWith('permission.session.set', 'preset', preset);
  }

  async executeCommand(name: string, files: PendingAttachment[] = []): Promise<ActionNotice> {
    if (this.selectedSubagentParentId) { return notice('command.not-loaded'); }
    if (!this.unaryReady) {
      return noticeWith('offline', 'action', 'commands.execute');
    }
    // 与 commands/list 使用同一个目标。不能把上一次目录回包的作用域用在新会话上。
    const agent: string = this.selectedSessionId;
    if (agent.length === 0) {
      return notice('command.not-loaded');
    }
    if (name.length === 0) {
      return notice('command.no-name');
    }
    const owner: SessionActivity = this.activity;
    const revision: number = this.hostRevision;
    const scopeHost: string = this.mobileHostId;
    const attachments: PromptContentPart[] = [];
    for (const file of files) {
      if (this.attachmentList.indexOf(file) < 0) {
        return notice('command.not-loaded');
      }
      attachments.push(filePart(file.receiptId));
    }
    const payload: Object | undefined = commandsExecutePayload(agent, name, attachments);
    if (payload === undefined) {
      return noticeWith('contract.missing', 'endpoint', commandsExecuteEndpoint());
    }
    const result: RpcResult = await this.conn.call(commandsExecuteEndpoint(), payload);
    if (!result.ok) {
      const f = result.error;
      const code: string = f === undefined ? 'unknown' : f.code;
      const why: string = friendlyFailure(code, f === undefined ? '' : f.message);
      this.record('commands/execute fail ' + code + ' ' + (f === undefined ? '' : f.message));
      return noticeWith('command.failed', 'reason', why);
    }
    // 命令未注册时返回 undefined；处理器拒绝时 RPC 仍然成功，但 result.kind 为 error。
    const settled: Object | undefined = getRecord(result.value, 'result');
    if (getString(settled, 'kind') !== 'success') {
      const reason: string = getString(settled, 'text') ?? '';
      return reason.length > 0 ? noticeWith('command.failed', 'reason', reason) : notice('command.not-loaded');
    }
    if (files.length > 0) {
      this.consumeSubmittedFiles(scopeHost, agent, files);
    }
    if (owner === this.activity && revision === this.hostRevision && this.selectedSessionId === agent) {
      // 控制流不可用时用列表投影补齐状态，不重复发送命令。
      if (/^\/goal(?:\s|$)/.test(name)) {
        this.refreshGoal().catch((_err: Object): void => {});
      } else if (/^\/plan(?:\s|$)/.test(name) && !this.controlReady) {
        this.refreshSessions().catch((_err: Object): void => {});
      }
    }
    this.record('commands/execute ok');
    return noticeWith('command.executed', 'name', name);
  }
  /**
   * **按会话切换模型与推理强度**（E194；官方把该控件放在会话输入区）。
   *
   * 【与 `setDefaultModel` 的分工】后者写 `agent-default-model`（**新会话默认用什么**，
   * 设置页的职责）；本方法写 `session/selectModel`（**这个会话从现在起用什么**）。
   * 官方也是这样分成两处的——此前我们只有前者，等于"已存在的会话改不了模型"。
   *
   * 前置与失败处理沿用 `executeCommand` 的分档：未连接 / 未选会话 / 参数不全 / 契约缺失
   * 各自返回结构化回执；执行失败把宿主原文作为 `reason` 带回并记账（字段名若与宿主不符，
   * 那条 `arguments-invalid` 就是唯一能告诉我们正确形状的东西）。
   */
  async selectSessionModel(provider: string, model: string, effort: string): Promise<ActionNotice> {
    if (!this.unaryReady) {
      return noticeWith('offline', 'action', 'session.selectModel');
    }
    const scope: string = this.selectedSessionId;
    if (scope.length === 0) {
      return notice('model.needs-session');
    }
    if (provider.length === 0 || model.length === 0) {
      return notice('model.incomplete');
    }
    const child: boolean = this.selectedSubagentParentId.length > 0;
    if (child && this.selectedSubagentMode !== 'continuable') {
      return notice('model.select.failed');
    }
    const owner: SessionActivity = this.activity;
    const host: number = this.hostRevision;
    const epoch: number = this.followEpoch;
    const request: number = ++owner.modelWriteId;
    const endpoint: string = sessionSelectModelEndpoint(child);
    const payload: Object | undefined = sessionSelectModelPayload(scope, provider, model, effort, child);
    if (payload === undefined) {
      return noticeWith('contract.missing', 'endpoint', endpoint);
    }
    const result: RpcResult = await this.conn.call(endpoint, payload);
    if (host !== this.hostRevision || epoch !== this.followEpoch || owner !== this.activity
      || scope !== this.selectedSessionId || request !== owner.modelWriteId) {
      return notice('model.needs-session');
    }
    if (!result.ok) {
      const f = result.error;
      const code: string = f === undefined ? 'unknown' : f.code;
      const why: string = friendlyFailure(code, f === undefined ? '' : f.message);
      this.record('session/selectModel fail ' + code + ' ' + (f === undefined ? '' : f.message));
      return noticeWith('model.select.failed', 'reason', why);
    }
    const selected: ModelSelection | undefined = sessionModelSelection(getRecord(result.value, 'selected'));
    if (selected === undefined || selected.provider !== provider || selected.modelId !== model || selected.effort !== effort) {
      return notice('model.select.failed');
    }
    // 回执不带投影序号。不得用它覆盖更晚的控制帧，缺失时只回读，不重发选择。
    const projected: ModelSelection | undefined = owner.sessionSelection;
    if (!child && (projected === undefined || projected.provider !== provider
      || projected.modelId !== model || projected.effort !== effort)) {
      this.refreshSessions().catch((_err: Object): void => {});
    }
    this.record('session/selectModel ok ' + provider + '/' + model + ' effort=' + effort);
    return noticeWith('model.selected', 'model', provider + '/' + model);
  }

  /** 无目标的合法结果是 undefined。目标变更、激活事件或切换会话会使在途读取过期。 */
  private confirmGoalActivation(): void {
    const owner: SessionActivity = this.activity;
    if (!owner.goalActivationNeeded || owner.goalWriting || !this.unaryReady || !this.selectedSessionId) return;
    // Consume once per projection revision. A failed confirmation must not loop on notify().
    owner.goalActivationNeeded = false;
    this.refreshGoal(true).catch((_err: Object): void => {});
  }

  async refreshGoal(activationOnly: boolean = false): Promise<void> {
    const agent: string = this.selectedSessionId;
    if (!this.unaryReady || agent.length === 0) {
      return;
    }
    const owner: SessionActivity = this.activity;
    const revision: number = this.hostRevision;
    const body: GoalWriteArgs = { agentId: agent };
    const args: Object | undefined = argsFor(GOALS_GET_ENDPOINT, body);
    if (args === undefined) {
      this.goalNote = '兼容面缺少目标端点的参数契约。';
      this.notify();
      return;
    }
    owner.goalActivationNeeded = false;
    const read: number = ++owner.goalReadId;
    const result: RpcResult = await this.conn.call(GOALS_GET_ENDPOINT, args);
    if (revision !== this.hostRevision || agent !== this.selectedSessionId ||
      owner !== this.activity || read !== owner.goalReadId) {
      return;
    }
    if (!result.ok) {
      const f = result.error;
      const code: string = f === undefined ? 'unknown' : f.code;
      this.goalNote = '目标读取失败：' + friendlyFailure(code, f === undefined ? '' : f.message);
      this.record('goals/get fail ' + code);
    } else if (activationOnly) {
      // 重开时持久投影可能落后于 goals/get。相同版本只确认激活，更新版本必须是同一目标的完整视图。
      const view = result.value;
      if (!view || !owner.goalId || getString(view, 'id') !== owner.goalId) { return; }
      if (!owner.setGoalActivation(view)) {
        const next: number = getNumber(view, 'revision') ?? 0;
        const activation: string = getString(view, 'activation') ?? '';
        const rounds: number = getNumber(view, 'roundsStarted') ?? -1;
        const limit: number = getNumber(view, 'maxGoalRounds') ?? 0;
        if (next <= owner.goalRevision || getRecord(view, 'goal') !== undefined ||
          (activation !== 'armed' && activation !== 'disarmed') ||
          !Number.isSafeInteger(rounds) || rounds < owner.goalRoundsStarted ||
          !Number.isSafeInteger(limit) || limit < 1 || rounds > limit || !owner.setGoal(view)) { return; }
      }
      this.goalNote = '';
    } else if (owner.setGoal(result.value)) {
      this.goalNote = '';
    } else if (owner.goalId.length === 0) {
      // 早期 Host 仅返回文本。可展示，未提供版本时不发带 ref 的修改。
      owner.goalText = goalTextFromReply(result.value) ?? '';
    }
    this.notify();
  }

  async createGoal(objective: string, maxRounds: number = 0): Promise<ActionNotice> {
    return this.writeGoal(GOALS_CREATE_ENDPOINT, 'goal.created', '', 0, objective, maxRounds);
  }

  async editGoal(objective: string, id: string, revision: number, maxRounds: number = 0): Promise<ActionNotice> {
    return this.writeGoal(GOALS_EDIT_ENDPOINT, 'goal.edited', id, revision, objective, maxRounds);
  }

  async pauseGoal(id: string, revision: number): Promise<ActionNotice> {
    return this.writeGoal(GOALS_PAUSE_ENDPOINT, 'goal.paused', id, revision);
  }

  async resumeGoal(id: string, revision: number): Promise<ActionNotice> {
    return this.writeGoal(GOALS_RESUME_ENDPOINT, 'goal.resumed', id, revision);
  }

  async clearGoal(id: string, revision: number): Promise<ActionNotice> {
    return this.writeGoal(GOALS_CLEAR_ENDPOINT, 'goal.cleared', id, revision);
  }

  /** 更新使用打开编辑器时的 ref，拒绝基于过期版本覆写。写失败只回读，不自动重放动作。 */
  private async writeGoal(endpoint: string, success: string, id: string, revision: number,
    objective: string = '', maxRounds: number = 0): Promise<ActionNotice> {
    const agent: string = this.selectedSessionId;
    const owner: SessionActivity = this.activity;
    const host: number = this.hostRevision;
    const connection: number = this.goalConnection ?? 0;
    if (!this.unaryReady) {
      return noticeWith('offline', 'action', endpoint);
    }
    if (!agent) { return notice('goal.needs-session'); }
    if (owner.goalWriting) { return notice('goal.busy'); }
    const creating: boolean = endpoint === GOALS_CREATE_ENDPOINT;
    const text: string = objective.trim();
    const body: GoalWriteArgs = { agentId: agent };
    if (!creating) {
      if (!id || revision < 1 || owner.goalId !== id || owner.goalRevision !== revision) {
        return notice('goal.stale');
      }
      body.ref = { id: id, revision: revision };
    }
    if (creating || endpoint === GOALS_EDIT_ENDPOINT) {
      if (!text) { return notice('goal.empty'); }
      if (!Number.isSafeInteger(maxRounds) || maxRounds < 0 ||
        (!creating && maxRounds > 0 && maxRounds < owner.goalRoundsStarted)) {
        return notice('goal.invalid-limit');
      }
      const request: GoalEditRequest = { objective: text };
      if (maxRounds > 0) { request.maxGoalRounds = maxRounds; }
      body.request = request;
    }
    const args: Object | undefined = argsFor(endpoint, body);
    if (args === undefined) {
      return noticeWith('contract.missing', 'endpoint', endpoint);
    }
    owner.goalWriting = true;
    owner.goalReadId++;
    const before: number = owner.goalChangeId;
    try {
      const result: RpcResult = await this.conn.call(endpoint, args);
      if (host !== this.hostRevision || owner !== this.activity || agent !== this.selectedSessionId) {
        return notice('goal.needs-session');
      }
      if (connection !== (this.goalConnection ?? 0)) {
        // A previous connection's write reply must not overwrite the new
        // connection; its pending activation confirmation runs in finally.
        return notice('goal.failed');
      }
      owner.goalReadId++;
      if (!result.ok) {
        const f = result.error;
        const code: string = f === undefined ? 'unknown' : f.code;
        this.refreshGoal().catch((_err: Object): void => {});
        return noticeWith('goal.failed', 'reason', friendlyFailure(code, f === undefined ? '' : f.message));
      }
      // create 返回 ref，clear 返回墓碑 ref，其他修改返回带新版本的完整视图。
      const ref: Object | undefined = creating ? getRecord(result.value, 'ref') : result.value;
      const updatedId: string = getString(ref, 'id') ?? '';
      if (!updatedId || (!creating && updatedId !== id) || getNumber(ref, 'revision') !== revision + 1) {
        this.refreshGoal().catch((_err: Object): void => {});
        return notice('goal.failed');
      }
      if (creating && owner.goalChangeId === before) {
        // 控制流可能先于创建回执发布更新或清除事件，此时保留较新的状态。
        const goal: CreatedGoalView = {
          id: updatedId,
          revision: 1,
          objective: text,
          maxGoalRounds: maxRounds,
          phase: 'active',
          activation: 'armed'
        };
        owner.setGoal(goal);
      } else if (!creating && owner.goalId === id && owner.goalRevision === revision) {
        if (endpoint === GOALS_CLEAR_ENDPOINT) {
          owner.setGoal(undefined);
        } else if (!owner.setGoal(result.value)) {
          this.refreshGoal().catch((_err: Object): void => {});
          return notice('goal.failed');
        }
      }
      this.goalNote = '';
      this.notify();
      return noticeWith(success, 'objective', owner.goalText);
    } finally {
      owner.goalWriting = false;
      if (owner === this.activity && owner.goalActivationNeeded) { this.confirmGoalActivation(); }
    }
  }

  private feedbackSession(): boolean {
    return this.unaryReady && this.selectedSessionId.length > 0 && !this.selectedSubagentParentId &&
      !this.archivedIds.includes(this.selectedSessionId) && this.sessions.some((row: SessionListItem): boolean =>
        row.id === this.selectedSessionId && !row.origin && !row.parentSessionId);
  }

  private currentFeedbackRevision(): number {
    return this.feedbackOwner === this.activity && this.feedbackHost === this.hostRevision &&
      this.feedbackFor === this.selectedSessionId && this.feedbackSession() ? this.feedbackRevision : -1;
  }

  private setFeedbackRows(rows: FeedbackRow[]): void {
    this.feedbackRows = rows;
    this.feedbackFor = this.selectedSessionId;
    this.feedbackOwner = this.activity;
    this.feedbackHost = this.hostRevision;
    const ratings: Map<string, string> = new Map<string, string>();
    for (const row of rows) { ratings.set(row.messageId, row.rating); }
    this.feedbackRatings = ratings;
  }

  /** 只读取投影。先使旧列表失效，不能把读取失败当成“当前没有标记”。 */
  async refreshFeedback(): Promise<void> {
    if (this.feedbackWriter === this.activity) { return; }
    const owner = this.activity;
    const host = this.hostRevision;
    const scope = this.selectedSessionId;
    const read = ++this.feedbackRevision;
    this.feedbackOwner = undefined;
    this.feedbackRows = [];
    this.feedbackRatings = new Map<string, string>();
    if (!this.feedbackSession()) { this.notify(); return; }
    const request: Record<string, Object> = { 'sessionId': scope };
    const args = argsFor(MESSAGE_FEEDBACK_LIST_ENDPOINT, request);
    if (args === undefined) { this.notify(); return; }
    try {
      const result = await this.conn.call(MESSAGE_FEEDBACK_LIST_ENDPOINT, args, { allowAuthRetry: false });
      if (host !== this.hostRevision || owner !== this.activity || scope !== this.selectedSessionId ||
        read !== this.feedbackRevision) { return; }
      if (result.ok && getBoolean(result.value, 'ok') === true) {
        const rows = feedbackFromReply(getRecord(result.value, 'value'));
        if (rows !== undefined) { this.setFeedbackRows(rows); }
      }
    } catch (err) {
      // 反馈正文及服务器错误信息都不写日志。
    } finally {
      if (owner === this.activity && read === this.feedbackRevision) { this.notify(); }
    }
  }

  feedbackOf(messageId: string): FeedbackRow | undefined {
    if (this.currentFeedbackRevision() < 0) { return undefined; }
    const row = this.feedbackRows.find((item: FeedbackRow): boolean => item.messageId === messageId);
    if (row === undefined) { return undefined; }
    return { messageId: row.messageId, rating: row.rating, note: row.note, category: row.category, version: row.version };
  }

  /** 会话反馈可能触发主机投递日志。空表单也需要单独确认，且不得随重连重放。 */
  async recordSessionFeedback(session: string, host: number, category: string, text: string,
    confirmed: boolean): Promise<ActionNotice> {
    if (confirmed !== true) { return notice('feedback.cancelled'); }
    if (this.sessionFeedbackWriting || !this.feedbackSession() || session !== this.selectedSessionId ||
      host !== this.hostRevision || (category && !FEEDBACK_CATEGORIES.some((item: FeedbackCategory): boolean =>
        item.id === category))) {
      return notice('feedback.unavailable');
    }
    const request: Record<string, Object> = { 'sessionId': session };
    if (category) { request['category'] = category; }
    if (text.trim()) { request['text'] = text.trim(); }
    const args = argsFor(SESSION_FEEDBACK_RECORD_ENDPOINT, request);
    if (args === undefined) { return notice('feedback.unavailable'); }
    const owner = this.activity;
    this.sessionFeedbackWriting = true;
    try {
      const result = await this.conn.call(SESSION_FEEDBACK_RECORD_ENDPOINT, args, { allowAuthRetry: false });
      if (owner !== this.activity || host !== this.hostRevision || session !== this.selectedSessionId ||
        !this.feedbackSession()) { return notice('feedback.unavailable'); }
      if (result.ok && getBoolean(result.value, 'ok') === true &&
        getBoolean(getRecord(result.value, 'value'), 'recorded') === true) {
        return notice('feedback.saved');
      }
    } catch (err) {
      // 保留编辑内容，不记录说明或服务器错误，无法确认时不自动重复提交。
    } finally {
      this.sessionFeedbackWriting = false;
    }
    return notice('feedback.failed');
  }

  /** 手机仅接受确认时仍然指向弹窗原消息和原版本的操作，包括撤回。 */
  async submitFeedback(sessionId: string, row: FeedbackRow, observedRevision: number,
    confirmed: boolean, withdraw: boolean = false): Promise<ActionNotice> {
    if (confirmed !== true) { return notice('feedback.cancelled'); }
    return this.writeFeedback(sessionId, row, observedRevision, withdraw);
  }

  /** 兼容其它壳已确认的主动操作。不可把轨迹行号冒充消息 ID。 */
  async putFeedback(messageId: string, rating: string, note: string, category: string = ''): Promise<ActionNotice> {
    if (this.mobileAttachmentScoped || /^ev-\d+$/.test(messageId)) { return notice('feedback.incomplete'); }
    const version = this.feedbackOf(messageId)?.version ?? '';
    const row: FeedbackRow = { messageId: messageId, rating: rating, note: note, category: category, version: version };
    return this.writeFeedback(this.selectedSessionId, row, this.currentFeedbackRevision(), false);
  }

  async clearFeedback(messageId: string): Promise<ActionNotice> {
    if (this.mobileAttachmentScoped || /^ev-\d+$/.test(messageId)) { return notice('feedback.incomplete'); }
    const row = this.feedbackOf(messageId);
    if (row === undefined) { return notice('feedback.no-version'); }
    return this.writeFeedback(this.selectedSessionId, row, this.currentFeedbackRevision(), true);
  }

  private async writeFeedback(scope: string, row: FeedbackRow, revision: number, withdraw: boolean): Promise<ActionNotice> {
    const id = row.messageId;
    const owner = this.activity;
    const host = this.hostRevision;
    if (!id || !scope || scope !== this.selectedSessionId || revision < 0 || this.feedbackWriter === owner ||
      !this.trajectoryList.some((item: TrajectoryItem): boolean => item.feedbackMessageId === id &&
        item.kind === TrajectoryKind.MESSAGE && item.speaker === Speaker.ASSISTANT && !item.internal && !item.streaming)) {
      return notice('feedback.unavailable');
    }
    if (this.currentFeedbackRevision() !== revision || (this.feedbackOf(id)?.version ?? '') !== row.version) {
      return notice('feedback.conflict');
    }
    if (withdraw && !row.version) { return notice('feedback.unavailable'); }
    const request: FeedbackWriteRequest = { sessionId: scope, messageId: id, ifVersion: row.version || null };
    if (!withdraw) {
      if ((row.rating !== 'positive' && row.rating !== 'negative') || (row.category &&
        !FEEDBACK_CATEGORIES.some((item: FeedbackCategory): boolean => item.id === row.category))) {
        return notice('feedback.unavailable');
      }
      const note = row.note.trim();
      if (note && new util.TextEncoder().encodeInto(note).length > 8192) {
        return notice('feedback.note-too-large');
      }
      request.rating = row.rating;
      if (row.category) { request.category = row.category; }
      if (note) { request.note = note; }
    }
    const endpoint = withdraw ? MESSAGE_FEEDBACK_DELETE_ENDPOINT : MESSAGE_FEEDBACK_PUT_ENDPOINT;
    const args = argsFor(endpoint, request);
    if (args === undefined) { return notice('feedback.unavailable'); }
    this.feedbackWriter = owner;
    const write = ++this.feedbackRevision;
    try {
      const result = await this.conn.call(endpoint, args, { allowAuthRetry: false });
      if (host !== this.hostRevision || owner !== this.activity || scope !== this.selectedSessionId ||
        write !== this.currentFeedbackRevision()) { return notice('feedback.unavailable'); }
      if (!result.ok) { return notice('feedback.failed'); }
      const error = getRecord(result.value, 'error');
      const ok = getBoolean(result.value, 'ok');
      const conflict = ok === false && getString(error, 'code') === 'version-conflict';
      if (!conflict && ok !== true) {
        return notice(getString(error, 'code') === 'note-too-large' ? 'feedback.note-too-large' : 'feedback.failed');
      }
      const value = getRecord(result.value, 'value');
      const remove = conflict ? getField(error, 'current') === null : withdraw;
      const next = this.feedbackRows.filter((item: FeedbackRow): boolean => item.messageId !== id);
      if (!remove) {
        const saved = feedbackRow(conflict ? getRecord(error, 'current') : value);
        if (saved === undefined || saved.messageId !== id || (!conflict && saved.rating !== request.rating)) {
          return notice('feedback.failed');
        }
        next.push(saved);
      } else if (!conflict && getBoolean(value, 'absent') !== true) {
        return notice('feedback.failed');
      }
      this.setFeedbackRows(next);
      if (conflict) { return notice('feedback.conflict'); }
      return withdraw ? notice('feedback.withdrawn') : noticeWith('feedback.saved', 'rating', row.rating);
    } catch (err) {
      return notice('feedback.failed');
    } finally {
      if (this.feedbackWriter === owner) { this.feedbackWriter = undefined; }
      if (owner === this.activity && host === this.hostRevision) { this.notify(); }
    }
  }

  /** 从"提供方目录"类端点取名字数组；形状不识别时返回空数组并记账（不猜） */
  private async providerNamesFrom(endpoint: string): Promise<string[]> {
    const inner: Record<string, Object> = {};
    const args: Object | undefined = argsFor(endpoint, inner as Object);
    if (args === undefined) {
      this.record(`${endpoint} 缺少参数契约`);
      return [];
    }
    const result: RpcResult = await this.conn.call(endpoint, args);
    if (!result.ok) {
      const f = result.error;
      this.record(`${endpoint} fail ${f === undefined ? 'unknown' : f.code}`);
      return [];
    }
    const value: Object | undefined = result.value;
    if (value === undefined) {
      return [];
    }
    let raw: Object[] | undefined = getArray(value, 'providers');
    if (raw === undefined) {
      raw = getArray(value, 'items');
    }
    if (raw === undefined && Array.isArray(value)) {
      raw = value as Object[];
    }
    if (raw === undefined) {
      const keys: string = Object.keys(value as Record<string, Object>).join(', ');
      this.record(`${endpoint} shape unknown keys=${keys}`);
      return [];
    }
    const out: string[] = [];
    for (let i = 0; i < raw.length; i++) {
      const one: Object = raw[i];
      // 元素可能是字符串，也可能是带 id/name 的对象——两种都收（官方目录两种形态都可能出现）
      if (typeof one === 'string') {
        out.push(one as string);
        continue;
      }
      const id: string = getString(one, 'id') ?? getString(one, 'provider') ?? getString(one, 'name') ?? '';
      if (id.length > 0) {
        out.push(id);
      }
    }
    return out;
  }

  /**
   * 读取 Agent 预设名单（E159）。
   *
   * 【形状是实测的，不是推的】真机探针：`agentPresets/list` **不接受 `request` 包裹**
   * （带包裹会被 `gateway/arguments-invalid: unexpected "request"` 拒），传**空具名参数**才成功；
   * 回复是 `{"presets":[{id,trust,isDefault,name,description}…]}`。
   * 这与 `session/*` 那一族的 `request` 包裹**相反**——所以这里用 `argsFor` 的具名分支结果即可
   * （端点形态在兼容表里，`argsFor` 会按它处理）。
   */
  async refreshAgentPresets(): Promise<void> {
    const host: number = this.hostRevision;
    const read: number = ++this.presetReadId;
    if (!this.unaryReady) {
      this.presetRows = [];
      this.presetHost = -1;
      this.presetNote = '尚未连接 Host，预设名单未读取。';
      this.notify();
      return;
    }
    const empty: Record<string, Object> = {};
    const args: Object | undefined = argsFor(AGENT_PRESETS_LIST_ENDPOINT, empty as Object);
    if (args === undefined) {
      this.presetRows = [];
      this.presetHost = -1;
      this.presetNote = '兼容面缺少预设名单端点的参数契约。';
      this.notify();
      return;
    }
    const result: RpcResult = await this.conn.call(AGENT_PRESETS_LIST_ENDPOINT, args);
    if (read !== this.presetReadId || host !== this.hostRevision) { return; }
    if (!result.ok) {
      const f = result.error;
      const code: string = f === undefined ? 'unknown' : f.code;
      this.presetNote = `预设名单读取失败：${friendlyFailure(code, f === undefined ? '' : f.message)}`;
      this.record(`agentPresets/list fail ${code}`);
      this.notify();
      return;
    }
    const value: Object | undefined = result.value;
    const rows: AgentPresetRow[] | undefined = value === undefined ? undefined : presetsFromReply(value);
    if (rows === undefined) {
      const keys: string = value === undefined ? '(空回复)' : Object.keys(value as Record<string, Object>).join(', ');
      this.presetRows = [];
      this.presetHost = -1;
      this.presetNote = `宿主返回的预设名单形状未识别（顶层键：${keys}）；已记账，待按真实形状收紧解析。`;
      this.record(`agentPresets/list shape unknown keys=${keys}`);
      this.notify();
      return;
    }
    if (host !== this.hostRevision) { return; }
    this.presetRows = rows;
    this.presetHost = host;
    this.presetNote = rows.length === 0 ? '宿主报告没有可用预设。' : '';
    this.record(`agentPresets/list ok ${rows.length} 项`);
    this.notify();
  }

  /**
   * 读取技能清单（E135）。
   *
   * 【为什么解析要容忍三种形状】见 `skillsFromReply` 的说明：外层键未确证。
   * 都不中时**不猜**：把回复的键名打进旁路日志（`record`），界面上如实显示"宿主返回的形状未识别"——
   * 下一次连真机时这一条就会把真实形状写出来，然后收紧解析。
   */
  async refreshSkills(): Promise<void> {
    if (!this.unaryReady) {
      this.skillNote = '尚未连接 Host，技能清单未读取。';
      this.notify();
      return;
    }
    /*
     * E174（用户反馈：技能读取失败）——真机错误原文：
     * `failed to observe session "undefined": cannot read properties of undefined (reading 'length')`
     *
     * 【读出了什么】`skills/list` **不是"全局读名单"**，它要**观察一个会话**：
     * 技能的可调用性取决于该会话的 scope（工具/权限/预设），因此请求必须带**会话范围**。
     * 我们此前传空 `{}` ⇒ 宿主拿到 `sessionId = undefined` ⇒ 内部读 `.length` 直接抛。
     * 这也解释了"技能"页为什么一直读不出来。
     *
     * 【修法】带上当前选中的会话；**没选中会话就不发请求**，并如实说明原因——
     * "发了再报错"会把上游的 TypeError 当成本功能坏掉，是误导。
     */
    const skillScope: string = this.selectedSessionId;
    if (skillScope.length === 0) {
      this.skillRows = [];
      this.skillNote = '技能清单取决于具体会话（可调用的工具与权限随会话而定）：请先在工作区里选中一个会话，再回来看这里。';
      this.notify();
      return;
    }
    const inner: Record<string, Object> = {};
    inner['sessionId'] = skillScope;
    const args: Object | undefined = argsFor(SKILLS_LIST_ENDPOINT, inner as Object);
    if (args === undefined) {
      this.skillNote = '兼容面缺少技能清单端点的参数契约。';
      this.notify();
      return;
    }
    const result: RpcResult = await this.conn.call(SKILLS_LIST_ENDPOINT, args);
    if (!result.ok) {
      const f = result.error;
      const code: string = f === undefined ? 'unknown' : f.code;
      this.skillNote = `技能清单读取失败：${friendlyFailure(code, f === undefined ? '' : f.message)}`;
      this.record(`skills/list fail ${code}`);
      this.notify();
      return;
    }
    const value: Object | undefined = result.value;
    const rows: SkillRow[] | undefined = value === undefined ? undefined : skillsFromReply(value);
    if (rows === undefined) {
      // 形状未识别：如实记账（含真实键名），界面不假装"没有技能"
      const keys: string = value === undefined ? '(空回复)' : Object.keys(value as Record<string, Object>).join(', ');
      this.skillRows = [];
      this.skillNote = `宿主返回的技能清单形状未识别（顶层键：${keys}）；已记账，待按真实形状收紧解析。`;
      this.record(`skills/list shape unknown keys=${keys}`);
      this.notify();
      return;
    }
    this.skillRows = rows;
    this.skillNote = rows.length === 0 ? '宿主报告没有可用技能。' : '';
    this.record(`skills/list ok ${rows.length} 项`);
    this.notify();
  }

  // ───────────────────────── 插件管理（E01/E02）─────────────────────────

  /** 读取插件包与 Loader 条目（listBundles + listPlugins），供设置页插件管理使用。 */
  async refreshPluginManager(): Promise<void> {
    if (!this.unaryReady) {
      this.pluginNote = '尚未连接 Host，插件列表未读取。';
      this.notify();
      return;
    }
    const host: number = this.hostRevision;
    const read: number = ++this.pluginReadId;
    const empty: Record<string, Object> = {};
    const bundlesArgs: Object | undefined = argsFor(PLUGIN_MANAGER_LIST_BUNDLES_ENDPOINT, empty as Object);
    const pluginsArgs: Object | undefined = argsFor(PLUGIN_MANAGER_LIST_PLUGINS_ENDPOINT, empty as Object);
    if (bundlesArgs === undefined || pluginsArgs === undefined) {
      this.pluginNote = '当前宿主未提供插件管理接口。';
      this.pluginLoaded = true;
      this.notify();
      return;
    }
    const bundlesResult: RpcResult = await this.conn.call(PLUGIN_MANAGER_LIST_BUNDLES_ENDPOINT, bundlesArgs);
    if (read !== this.pluginReadId || host !== this.hostRevision) { return; }
    if (!bundlesResult.ok) {
      const failure = bundlesResult.error;
      const code: string = failure === undefined ? 'unknown' : failure.code;
      this.pluginBundles = [];
      this.pluginLoaded = true;
      this.pluginNote = `插件列表读取失败：${bundleErrorText(code, failure === undefined ? '' : failure.message)}`;
      this.record(`pluginManager/listBundles fail ${code}`);
      this.notify();
      return;
    }
    const bundles: ManagedBundleRow[] | undefined = projectManagedBundles(bundlesResult.value);
    if (bundles === undefined) {
      this.pluginBundles = [];
      this.pluginLoaded = true;
      this.pluginNote = '宿主返回的插件列表形状未识别；已记账，待按真实形状收紧解析。';
      this.record('pluginManager/listBundles shape unknown');
      this.notify();
      return;
    }
    const pluginsResult: RpcResult = await this.conn.call(PLUGIN_MANAGER_LIST_PLUGINS_ENDPOINT, pluginsArgs);
    if (read !== this.pluginReadId || host !== this.hostRevision) { return; }
    if (!pluginsResult.ok) {
      const failure = pluginsResult.error;
      const code: string = failure === undefined ? 'unknown' : failure.code;
      this.pluginBundles = bundles;
      this.managedPlugins = [];
      this.pluginLoaded = true;
      this.pluginNote = `插件运行状态读取失败：${bundleErrorText(code, failure === undefined ? '' : failure.message)}`;
      this.record(`pluginManager/listPlugins fail ${code}`);
      this.notify();
      return;
    }
    const rows: ManagedPluginRow[] | undefined = projectManagedPlugins(pluginsResult.value);
    if (rows === undefined) {
      this.pluginBundles = bundles;
      this.managedPlugins = [];
      this.pluginLoaded = true;
      this.pluginNote = '宿主返回的插件运行状态形状未识别；已记账，待按真实形状收紧解析。';
      this.record('pluginManager/listPlugins shape unknown');
      this.notify();
      return;
    }
    this.pluginBundles = bundles;
    this.managedPlugins = rows;
    this.pluginLoaded = true;
    this.pluginNote = '';
    this.pluginErrorCode = '';
    this.recomputePluginSync();
    this.record(`pluginManager ok ${bundles.length} 个插件包 / ${rows.length} 个条目`);
    this.notify();
  }

  /** 重新计算「服务器已启用但客户端未同步」提示（只看 bundle 自己声明的行）。 */
  private recomputePluginSync(): void {
    const notes: string[] = [];
    for (let i = 0; i < this.pluginBundles.length; i++) {
      const bundle: ManagedBundleRow = this.pluginBundles[i];
      if (bundleSyncPending(bundle, this.managedPlugins)) {
        notes.push(bundle.title.length > 0 ? bundle.title : bundle.name);
      }
    }
    this.pluginSyncNote = notes.length === 0 ? '' : `服务器已启用但本端尚未同步：${notes.join('、')}。可点击刷新重读；仍不一致请重启宿主。`;
  }

  /**
   * 统一的插件改动调用与结果处理。
   * kind = install | enable | remove | entry；target 用于失败后重试。
   */
  private async runPluginChange(kind: string, payload: Object, target: string): Promise<void> {
    let endpoint: string = PLUGIN_MANAGER_SET_BUNDLE_ENABLED_ENDPOINT;
    if (kind === 'install') {
      endpoint = PLUGIN_MANAGER_INSTALL_BUNDLE_ENDPOINT;
    } else if (kind === 'remove') {
      endpoint = PLUGIN_MANAGER_REMOVE_BUNDLE_ENDPOINT;
    } else if (kind === 'entry') {
      endpoint = PLUGIN_MANAGER_SET_PLUGIN_ENABLED_ENDPOINT;
    }
    const args: Object | undefined = argsFor(endpoint, payload);
    const host: number = this.hostRevision;
    const ticket: number = ++this.pluginWriteTicket;
    this.pluginBusy = true;
    this.pluginNote = '';
    this.pluginErrorCode = '';
    this.notify();
    if (args === undefined) {
      this.pluginBusy = false;
      this.pluginNote = '当前宿主未提供该插件管理操作。';
      this.notify();
      return;
    }
    let result: RpcResult = { ok: false };
    try {
      result = await this.conn.call(endpoint, args);
    } catch (_err) {
      if (ticket !== this.pluginWriteTicket || host !== this.hostRevision) { return; }
      this.pluginBusy = false;
      this.pluginNote = '插件操作未收到宿主回应；请刷新插件列表核对实际状态。';
      this.notify();
      return;
    }
    if (ticket !== this.pluginWriteTicket || host !== this.hostRevision) { return; }
    this.pluginBusy = false;
    if (!result.ok) {
      const failure = result.error;
      const code: string = failure === undefined ? 'unknown' : failure.code;
      this.pluginErrorCode = code;
      this.pluginNote = `插件操作失败：${bundleErrorText(code, failure === undefined ? '' : failure.message)}`;
      this.record(`pluginManager ${kind} fail ${code}`);
      this.notify();
      return;
    }
    const outcome: PluginChangeOutcome = projectPluginChange(result.value);
    this.pluginErrorCode = outcome.errorCode;
    const notice: string = changeNoticeText(outcome);
    if (outcome.pendingBuilds.length > 0) {
      this.pluginPendingBuilds = outcome.pendingBuilds;
      this.pluginPendingSpec = target;
      this.pluginPendingKind = kind;
      this.pluginPendingName = '';
      this.pluginNote = `${pendingBuildsText(outcome.pendingBuilds)}${outcome.errorCode.length > 0 ? ' ' + bundleErrorText(outcome.errorCode, outcome.errorDiagnostic) : ''}`;
    } else {
      this.pluginNote = notice;
      if (outcome.application === 'applied') {
        this.pluginPendingBuilds = [];
        this.pluginPendingSpec = '';
        this.pluginPendingKind = '';
        this.pluginPendingName = '';
      }
    }
    this.record(`pluginManager ${kind} application=${outcome.application}${outcome.errorCode.length > 0 ? ' error=' + outcome.errorCode : ''}`);
    // 改动后重读主机事实：bundle 列表 + Loader 条目 + 旧插件清单。
    await this.refreshPluginManager();
    await this.loadHostFacts(false);
  }

  /** 启用/停用一个插件包。 */
  async setPluginBundleEnabled(name: string, enabled: boolean): Promise<void> {
    if (name.length === 0) {
      return;
    }
    const payload: Record<string, Object> = {};
    payload['name'] = name;
    payload['enabled'] = enabled;
    await this.runPluginChange('enable', payload as Object, name);
  }

  /** 启用/停用一个 Loader 条目（bundle 内的单个插件行）。 */
  async setPluginEntryEnabled(entryId: string, enabled: boolean): Promise<void> {
    if (entryId.length === 0) {
      return;
    }
    const payload: Record<string, Object> = {};
    payload['id'] = entryId;
    payload['enabled'] = enabled;
    await this.runPluginChange('entry', payload as Object, entryId);
  }

  /** 移除一个用户安装的插件包。 */
  async removePluginBundle(name: string): Promise<void> {
    if (name.length === 0) {
      return;
    }
    const payload: Record<string, Object> = {};
    payload['name'] = name;
    await this.runPluginChange('remove', payload as Object, name);
  }

  /**
   * 安装一个插件包（用户指定的 npm 包名 / 版本 / 路径 / git 地址）。
   * approvedBuilds 非空时把待批准的构建脚本一并授权给本次安装（重试路径）。
   */
  async installPluginBundle(spec: string, approvedBuilds: string[], registry: string = ''): Promise<void> {
    if (!installSpecLooksValid(spec)) {
      this.pluginNote = '请填写有效的插件包名或安装地址。';
      this.notify();
      return;
    }
    const trimmed: string = spec.trim();
    const options: Record<string, Object> = {};
    options['enabled'] = true;
    options['requestId'] = mintRequestId();
    if (registry.length > 0) {
      options['registry'] = registry;
    }
    if (approvedBuilds.length > 0) {
      const approved: Object[] = [];
      for (let i = 0; i < approvedBuilds.length; i++) {
        approved.push(approvedBuilds[i]);
      }
      options['approvedBuilds'] = approved;
    }
    const payload: Record<string, Object> = {};
    payload['spec'] = trimmed;
    payload['options'] = options as Object;
    await this.runPluginChange('install', payload as Object, trimmed);
  }

  /** 批准待批准的构建脚本并用同一来源重试安装。 */
  async retryPendingPluginChange(): Promise<void> {
    if (this.pluginPendingBuilds.length === 0) {
      return;
    }
    if (this.pluginPendingKind === 'install') {
      await this.installPluginBundle(this.pluginPendingSpec, this.pluginPendingBuilds);
      return;
    }
    this.clearPluginPendingBuilds();
  }

  /** 清除待批准提示（用户放弃本次安装）。 */
  clearPluginPendingBuilds(): void {
    this.pluginPendingBuilds = [];
    this.pluginPendingSpec = '';
    this.pluginPendingName = '';
    this.pluginPendingKind = '';
    this.pluginNote = '';
    this.notify();
  }

  /** 刷新插件页：重读插件包/条目。 */
  async reloadPluginManager(): Promise<void> {
    await this.refreshPluginManager();
  }

  private copyStrings(source: string[]): string[] {
    const out: string[] = [];
    for (let i = 0; i < source.length; i++) {
      out.push(source[i]);
    }
    return out;
  }

  // ───────────────────────── 插件市场（E03）─────────────────────────

  /**
   * 探测并读取插件市场索引源（pluginMarket/listIndexes）。
   * 端点不存在/不可用（宿主未启用市场扩展）时把 marketAvailable 置 false，界面据此隐藏市场区，
   * 绝不用实验插件清单冒充市场。
   */
  async refreshPluginMarket(): Promise<void> {
    if (!this.unaryReady) {
      this.marketNote = '';
      this.notify();
      return;
    }
    const host: number = this.hostRevision;
    const read: number = ++this.marketReadId;
    const empty: Record<string, Object> = {};
    const args: Object | undefined = argsFor(PLUGIN_MARKET_LIST_INDEXES_ENDPOINT, empty as Object);
    if (args === undefined) {
      this.marketProbed = true;
      this.marketAvailable = false;
      this.notify();
      return;
    }
    const result: RpcResult = await this.conn.call(PLUGIN_MARKET_LIST_INDEXES_ENDPOINT, args);
    if (read !== this.marketReadId || host !== this.hostRevision) { return; }
    this.marketProbed = true;
    if (!result.ok) {
      const failure = result.error;
      const code: string = failure === undefined ? 'unknown' : failure.code;
      this.marketAvailable = false;
      this.marketIndexes = [];
      this.marketEntries = [];
      this.marketDetail = undefined;
      this.marketDetailName = '';
      this.marketNote = '';
      this.record(`pluginMarket/listIndexes unavailable ${code}`);
      this.notify();
      return;
    }
    const indexes: MarketIndexRow[] | undefined = projectMarketIndexes(result.value);
    if (indexes === undefined) {
      this.marketAvailable = true;
      this.marketIndexes = [];
      this.marketEntries = [];
      this.marketNote = '插件市场索引形状未识别；已记账，待按真实形状收紧解析。';
      this.record('pluginMarket/listIndexes shape unknown');
      this.notify();
      return;
    }
    this.marketAvailable = true;
    this.marketIndexes = indexes;
    this.marketNote = '';
    let selected: string = this.marketIndexUrl;
    let found: boolean = false;
    for (let i = 0; i < indexes.length; i++) {
      if (indexes[i].url === selected) {
        found = true;
        break;
      }
    }
    if (!found) {
      selected = indexes.length > 0 ? indexes[0].url : '';
    }
    this.marketIndexUrl = selected;
    if (selected.length === 0) {
      this.marketEntries = [];
      this.marketTitle = '';
      this.marketTotal = 0;
      this.marketNextOffset = -1;
      this.marketNote = '尚未配置插件市场索引源；可在下方添加索引地址。';
      this.notify();
      return;
    }
    this.record(`pluginMarket/listIndexes ok ${indexes.length} 个索引源`);
    await this.loadMarketPage(selected, this.marketQuery, 0, false, true);
  }

  /** 选择索引源并读取其首屏列表。 */
  async selectPluginMarketIndex(url: string): Promise<void> {
    if (url.length === 0 || !this.marketAvailable) {
      return;
    }
    this.marketIndexUrl = url;
    this.marketQuery = '';
    this.marketDetail = undefined;
    this.marketDetailName = '';
    await this.loadMarketPage(url, '', 0, false, true);
  }

  /** 在当前索引源内按关键词重新搜索（空串回到索引默认顺序）。 */
  async searchPluginMarket(text: string): Promise<void> {
    if (!this.marketAvailable || this.marketIndexUrl.length === 0) {
      return;
    }
    this.marketQuery = text;
    await this.loadMarketPage(this.marketIndexUrl, text, 0, false, true);
  }

  /** 加载下一页并追加。 */
  async morePluginMarket(): Promise<void> {
    if (!this.marketAvailable || this.marketNextOffset < 0 || this.marketBusy) {
      return;
    }
    await this.loadMarketPage(this.marketIndexUrl, this.marketQuery, this.marketNextOffset, true, false);
  }

  /**
   * 调 pluginMarket/search 读取一页。
   * append=true 时按 fetchedAt 固定索引文档并追加；refresh=true 时要求宿主重新拉取索引。
   */
  private async loadMarketPage(url: string, text: string, offset: number, append: boolean, refresh: boolean): Promise<void> {
    const host: number = this.hostRevision;
    const read: number = ++this.marketReadId;
    const trimmed: string = text.trim();
    const query: Record<string, Object> = {};
    const sort: Record<string, Object> = {};
    sort['kind'] = trimmed.length === 0 ? 'index' : 'relevance';
    query['sort'] = sort as Object;
    query['offset'] = offset;
    query['limit'] = 50;
    if (trimmed.length > 0) {
      query['text'] = trimmed;
    }
    if (append && this.marketFetchedAt > 0) {
      query['fetchedAt'] = this.marketFetchedAt;
    }
    if (refresh) {
      query['refresh'] = true;
    }
    const payload: Record<string, Object> = {};
    payload['url'] = url;
    payload['query'] = query as Object;
    const args: Object | undefined = argsFor(PLUGIN_MARKET_SEARCH_ENDPOINT, payload as Object);
    if (args === undefined) {
      this.marketNote = '当前宿主未提供插件市场搜索接口。';
      this.notify();
      return;
    }
    this.marketBusy = true;
    this.notify();
    const result: RpcResult = await this.conn.call(PLUGIN_MARKET_SEARCH_ENDPOINT, args);
    if (read !== this.marketReadId || host !== this.hostRevision) { return; }
    this.marketBusy = false;
    if (!result.ok) {
      const failure = result.error;
      const code: string = failure === undefined ? 'unknown' : failure.code;
      this.marketNote = `插件市场读取失败：${friendlyFailure(code, failure === undefined ? '' : failure.message)}`;
      this.record(`pluginMarket/search fail ${code}`);
      this.notify();
      return;
    }
    const page: MarketSearchPage | undefined = projectMarketSearch(result.value);
    if (page === undefined || !page.known) {
      this.marketNote = '插件市场返回的列表形状未识别；已记账，待按真实形状收紧解析。';
      this.record('pluginMarket/search shape unknown');
      this.notify();
      return;
    }
    if (append && page.fetchedAt !== this.marketFetchedAt) {
      // 索引文档在翻页期间被替换：重新从第一页读，避免把两份索引拼在一起。
      await this.loadMarketPage(url, text, 0, false, false);
      return;
    }
    const merged: MarketEntryRow[] = append ? this.copyMarketEntries(this.marketEntries) : [];
    for (let i = 0; i < page.entries.length; i++) {
      merged.push(page.entries[i]);
    }
    this.marketEntries = merged;
    this.marketIndexUrl = page.url.length > 0 ? page.url : url;
    this.marketTitle = page.title;
    this.marketQuery = text;
    this.marketTotal = page.total;
    this.marketNextOffset = page.nextOffset;
    this.marketFetchedAt = page.fetchedAt;
    this.marketNote = merged.length === 0 ? '市场没有匹配的插件。' : '';
    this.record(`pluginMarket/search ok ${merged.length}/${page.total}`);
    this.notify();
  }

  private copyMarketEntries(source: MarketEntryRow[]): MarketEntryRow[] {
    const out: MarketEntryRow[] = [];
    for (let i = 0; i < source.length; i++) {
      out.push(source[i]);
    }
    return out;
  }

  /** 读取某个市场条目的详情文档（readEntryDetail）。 */
  async readPluginMarketDetail(name: string): Promise<void> {
    if (!this.marketAvailable || this.marketIndexUrl.length === 0) {
      return;
    }
    let entry: MarketEntryRow | undefined = undefined;
    for (let i = 0; i < this.marketEntries.length; i++) {
      if (this.marketEntries[i].name === name) {
        entry = this.marketEntries[i];
        break;
      }
    }
    if (entry === undefined || entry.version.length === 0) {
      this.marketNote = '找不到该市场条目的可读版本。';
      this.notify();
      return;
    }
    const host: number = this.hostRevision;
    const read: number = ++this.marketReadId;
    const payload: Record<string, Object> = {};
    payload['url'] = this.marketIndexUrl;
    payload['name'] = entry.name;
    payload['version'] = entry.version;
    payload['language'] = 'zh-CN';
    const options: Record<string, Object> = {};
    payload['options'] = options as Object;
    const args: Object | undefined = argsFor(PLUGIN_MARKET_READ_ENTRY_DETAIL_ENDPOINT, payload as Object);
    if (args === undefined) {
      this.marketNote = '当前宿主未提供插件市场详情接口。';
      this.notify();
      return;
    }
    this.marketBusy = true;
    this.marketDetailName = entry.name;
    this.notify();
    const result: RpcResult = await this.conn.call(PLUGIN_MARKET_READ_ENTRY_DETAIL_ENDPOINT, args);
    if (read !== this.marketReadId || host !== this.hostRevision) { return; }
    this.marketBusy = false;
    if (!result.ok) {
      const failure = result.error;
      const code: string = failure === undefined ? 'unknown' : failure.code;
      this.marketNote = `插件详情读取失败：${friendlyFailure(code, failure === undefined ? '' : failure.message)}`;
      this.marketDetail = undefined;
      this.record(`pluginMarket/readEntryDetail fail ${code}`);
      this.notify();
      return;
    }
    const detail: MarketDetail = projectMarketDetail(result.value);
    this.marketDetail = detail;
    this.marketDetailName = entry.name;
    this.marketNote = detail.status === 'found' ? '' : '该条目没有可显示的详情文档。';
    this.notify();
  }

  /** 安装市场条目（使用该条目默认版本的 install.spec 与 registry）。 */
  async installPluginMarketEntry(name: string): Promise<void> {
    let entry: MarketEntryRow | undefined = undefined;
    for (let i = 0; i < this.marketEntries.length; i++) {
      if (this.marketEntries[i].name === name) {
        entry = this.marketEntries[i];
        break;
      }
    }
    if (entry === undefined) {
      return;
    }
    if (!marketEntryInstallable(entry) || entry.spec.length === 0) {
      this.pluginNote = `${entry.title} 当前不可安装：${marketEntryStatus(entry)}。`;
      this.notify();
      return;
    }
    await this.installPluginBundle(entry.spec, [], entry.registry);
    // 安装会改变已安装状态：重读当前市场页（不强制刷新索引文档）。
    if (this.marketAvailable && this.marketIndexUrl.length > 0) {
      await this.loadMarketPage(this.marketIndexUrl, this.marketQuery, 0, false, false);
    }
  }

  /** 保存索引源列表（setIndexes）并重读。 */
  private async saveMarketSources(urls: string[]): Promise<boolean> {
    const host: number = this.hostRevision;
    const options: Record<string, Object> = {};
    options['urls'] = urls;
    const args: Object | undefined = argsFor(PLUGIN_MARKET_SET_INDEXES_ENDPOINT, options as Object);
    if (args === undefined) {
      this.marketNote = '当前宿主未提供插件市场索引源设置接口。';
      this.notify();
      return false;
    }
    this.marketBusy = true;
    this.notify();
    const result: RpcResult = await this.conn.call(PLUGIN_MARKET_SET_INDEXES_ENDPOINT, args);
    if (host !== this.hostRevision) { return false; }
    this.marketBusy = false;
    if (!result.ok) {
      const failure = result.error;
      const code: string = failure === undefined ? 'unknown' : failure.code;
      this.marketNote = `索引源保存失败：${friendlyFailure(code, failure === undefined ? '' : failure.message)}`;
      this.record(`pluginMarket/setIndexes fail ${code}`);
      this.notify();
      return false;
    }
    return true;
  }

  /** 添加一个市场索引源。 */
  async addPluginMarketSource(url: string): Promise<void> {
    if (!marketSourceLooksValid(url)) {
      this.marketNote = '请填写以 http:// 或 https:// 开头的索引源地址。';
      this.notify();
      return;
    }
    const trimmed: string = url.trim();
    const urls: string[] = [];
    for (let i = 0; i < this.marketIndexes.length; i++) {
      urls.push(this.marketIndexes[i].url);
    }
    if (urls.indexOf(trimmed) >= 0) {
      this.marketNote = '该索引源已在列表中。';
      this.notify();
      return;
    }
    urls.push(trimmed);
    if (await this.saveMarketSources(urls)) {
      this.marketIndexUrl = trimmed;
      await this.refreshPluginMarket();
    }
  }

  /** 移除一个市场索引源。 */
  async removePluginMarketSource(url: string): Promise<void> {
    const urls: string[] = [];
    for (let i = 0; i < this.marketIndexes.length; i++) {
      if (this.marketIndexes[i].url !== url) {
        urls.push(this.marketIndexes[i].url);
      }
    }
    if (urls.length === this.marketIndexes.length) {
      return;
    }
    if (this.marketIndexUrl === url) {
      this.marketIndexUrl = '';
      this.marketEntries = [];
      this.marketDetail = undefined;
      this.marketDetailName = '';
    }
    if (await this.saveMarketSources(urls)) {
      await this.refreshPluginMarket();
    }
  }

  // ─────────────────────── 用户技能与斜杠命令管理（E04/E05） ───────────────────────

  /** 读取本机 Host 的用户技能/命令清单（/dshm-ext/list）；远端主机明确报不可用。 */
  async refreshUserExtensions(): Promise<void> {
    const host: number = this.hostRevision;
    const read: number = ++this.userExtensionsReadId;
    this.userExtensionsBusy = true;
    this.notify();
    let reply: ExtensionsReply | undefined = undefined;
    try {
      reply = await this.conn.listUserExtensions();
    } catch (_err) {
      reply = undefined;
    }
    if (read !== this.userExtensionsReadId || host !== this.hostRevision) { return; }
    this.userExtensionsBusy = false;
    this.userExtensionsLoaded = true;
    if (reply === undefined) {
      this.userExtensionsAvailable = false;
      this.userExtensionsNote = '未能读取用户技能与命令。';
      this.notify();
      return;
    }
    if (!reply.ok) {
      const unsupported: boolean = reply.status === 403 || reply.status === 404;
      this.userExtensionsAvailable = !unsupported && this.conn.extensionsAvailable();
      this.userExtensionsNote = unsupported
        ? '当前主机不支持技能与命令管理（仅本机 Host 可用）。'
        : extensionFailureText(reply.error);
      this.record(`dshm-ext/list fail status=${reply.status}`);
      this.notify();
      return;
    }
    const snapshot: UserExtensionsSnapshot = parseUserExtensions(reply.value);
    if (!snapshot.known) {
      this.userExtensionsAvailable = true;
      this.userExtensionsNote = '宿主返回的技能/命令清单形状未识别；已记账，待按真实形状收紧解析。';
      this.record('dshm-ext/list shape unknown');
      this.notify();
      return;
    }
    this.userExtensionsAvailable = true;
    this.userSkills = snapshot.skills;
    this.userCommands = snapshot.commands;
    this.userExtensionsNote = '';
    this.record(`dshm-ext/list ok skills=${snapshot.skills.length} commands=${snapshot.commands.length}`);
    this.notify();
  }

  private async commitUserExtension(kind: string, payload: Record<string, Object>, name: string,
    isNew: boolean): Promise<boolean> {
    const host: number = this.hostRevision;
    this.userExtensionsBusy = true;
    this.notify();
    let reply: ExtensionsReply = { status: 0, ok: false, error: '' };
    try {
      reply = kind === 'skill' ? await this.conn.saveUserSkill(payload) : await this.conn.saveUserCommand(payload);
    } catch (_err) {
      reply = { status: 0, ok: false, error: '' };
    }
    if (host !== this.hostRevision) { return false; }
    this.userExtensionsBusy = false;
    if (!reply.ok) {
      this.userExtensionsNote = extensionFailureText(reply.error);
      this.record(`dshm-ext save-${kind} fail status=${reply.status}`);
      this.notify();
      return false;
    }
    const savedName: string = getString(reply.value, 'name') ?? name;
    await this.refreshUserExtensions();
    await this.refreshSkills();
    await this.refreshCommands();
    if (this.userExtensionsNote.length === 0) {
      this.userExtensionsNote = extensionSavedNotice(kind, savedName, isNew);
    }
    this.notify();
    return true;
  }

  private async removeUserExtension(kind: string, name: string): Promise<boolean> {
    if (name.length === 0) {
      return false;
    }
    const host: number = this.hostRevision;
    this.userExtensionsBusy = true;
    this.notify();
    let reply: ExtensionsReply = { status: 0, ok: false, error: '' };
    try {
      reply = kind === 'skill' ? await this.conn.deleteUserSkill(name) : await this.conn.deleteUserCommand(name);
    } catch (_err) {
      reply = { status: 0, ok: false, error: '' };
    }
    if (host !== this.hostRevision) { return false; }
    this.userExtensionsBusy = false;
    if (!reply.ok) {
      this.userExtensionsNote = extensionFailureText(reply.error);
      this.record(`dshm-ext delete-${kind} fail status=${reply.status}`);
      this.notify();
      return false;
    }
    await this.refreshUserExtensions();
    await this.refreshSkills();
    await this.refreshCommands();
    if (this.userExtensionsNote.length === 0) {
      this.userExtensionsNote = extensionDeletedNotice(kind, name);
    }
    this.notify();
    return true;
  }

  /** 新建（originalName=''）或编辑用户技能；内置技能只读会被本地预检拦下。 */
  async saveUserSkillDraft(name: string, description: string, whenToUse: string, body: string,
    originalName: string): Promise<boolean> {
    const trimmedName: string = name.trim();
    const error: string = validateSkillDraft(trimmedName, description, body, originalName, this.userSkills);
    if (error.length > 0) {
      this.userExtensionsNote = error;
      this.notify();
      return false;
    }
    const payload: Record<string, Object> = buildSaveSkillPayload(trimmedName, description.trim(), whenToUse.trim(),
      body.trim(), originalName);
    return await this.commitUserExtension('skill', payload, trimmedName, originalName.length === 0);
  }

  /** 删除用户技能；内置技能由宿主与本地预检双重拒绝。 */
  async deleteUserSkillByName(name: string): Promise<boolean> {
    return await this.removeUserExtension('skill', name);
  }

  /** 新建（originalName=''）或编辑用户斜杠命令；保留命令名会被本地预检拦下。 */
  async saveUserCommandDraft(name: string, description: string, body: string, originalName: string): Promise<boolean> {
    const trimmedName: string = name.trim();
    const error: string = validateCommandDraft(trimmedName, description, body, originalName, this.userCommands);
    if (error.length > 0) {
      this.userExtensionsNote = error;
      this.notify();
      return false;
    }
    const payload: Record<string, Object> = buildSaveCommandPayload(trimmedName, description.trim(), body.trim(), originalName);
    return await this.commitUserExtension('command', payload, trimmedName, originalName.length === 0);
  }

  /** 删除用户斜杠命令。 */
  async deleteUserCommandByName(name: string): Promise<boolean> {
    return await this.removeUserExtension('command', name);
  }


  private openControlStream(): void {
    this.cancelControl();
    const epoch = this.controlEpoch;
    const host = this.hostRevision;
    const sink: StreamSink = {
      onItem: (value: Object) => {
        if (epoch !== this.controlEpoch || host !== this.hostRevision) { return; }
        const frame: ControlFrame = readControlFrame(value);
        if (frame.type === ControlFrameType.BASELINE) {
          this.controlReady = true;
          /* 拿到基线 = 这条流真的活着 ⇒ 重连预算清零。 */
          this.controlRetries = 0;
          // 新协议将完整收件箱放在 projections；旧主机仍走 queues。
          if (frame.baseline !== undefined && this.selectedSessionId.length > 0) {
            const block = getRecord(frame.baseline.projections, this.selectedSessionId);
            if (getRecord(getRecord(block, 'values'), PROJECTION_INBOX) === undefined) {
              this.activity.queued = projectQueuedItems(queuedItemsOf(frame.baseline.queues, this.selectedSessionId),
                this.activity.queueOwner, this.projectQueueAttachment);
            }
            this.activity.snapshot(block);
          }
          // 基线里带着本会话的后台任务（与 queues 同构：sessionId → 任务数组）。
          // 不读它的话，重连后任务列表会空着直到下一次状态变化——"没有"与"没收到"分不开。
          this.jobs = jobsOf(frame.baseline === undefined ? undefined : frame.baseline.jobs,
            this.selectedSessionId);
          this.record('control baseline');
          this.notify();
          return;
        }
        if (frame.type === ControlFrameType.QUEUE) {
          // 队列帧是**整份替换**（不是增量），因此直接整体覆盖。
          // 只接受当前会话的帧：别的会话的队列与正在看的这一屏无关。
          if (frame.sessionId === this.selectedSessionId) {
            this.activity.queued = projectQueuedItems(frame.items, this.activity.queueOwner, this.projectQueueAttachment);
            this.record(`control queue ${frame.items.length} 条`);
            this.notify();
          }
          return;
        }
        if (frame.type === ControlFrameType.JOBS) {
          // 整份替换（帧给的是当前注册表全量）；只接受当前会话的帧
          if (frame.sessionId === this.selectedSessionId) {
            this.jobs = frame.jobs;
            this.record(`control jobs ${frame.jobs.length} 条`);
            this.notify();
          }
          return;
        }
        if (frame.type === ControlFrameType.PROJECTION) {
          if (frame.sessionId === this.selectedSessionId && frame.sessionId.length > 0 && this.activity.update(value)) {
            this.notify();
          }
          return;
        }
        this.noteUnknown(`control:${frame.type}`);
      },
      onError: (code: string, message: string) => {
        if (epoch !== this.controlEpoch || host !== this.hostRevision) { return; }
        this.controlCancel = undefined;
        this.controlReady = false;
        this.record(`control error ${code}`);
        if (code !== GATEWAY_SIGNATURE_INVALID) {
          this.lastError = `控制流失败：${code} ${message}`;
        }
        this.notify();
        this.scheduleControlRetry(`error ${code}`);
      },
      onEnd: () => {
        if (epoch !== this.controlEpoch || host !== this.hostRevision) { return; }
        this.controlCancel = undefined;
        this.controlReady = false;
        this.record('control end');
        this.notify();
        this.scheduleControlRetry('end');
      }
    };
    // 空参数也要有声明类型：ArkTS 禁止无类型对象字面量（arkts-no-untyped-obj-literals）
    const emptyArgs: Record<string, Object> = {};
    const args: Object | undefined = argsFor(SESSION_CONTROL_ENDPOINT, emptyArgs as Object);
    if (args === undefined) {
      this.noteUnknown('control:no-args-contract');
      return;
    }
    const cancel = this.conn.openStream(SESSION_CONTROL_ENDPOINT, args, sink);
    this.controlCancel = cancel;
    this.record(`control open ${cancel === undefined ? 'failed' : 'ok'}`);
  }

  // ───────────────────────── 附件（投喂本机文件） ─────────────────────────

  /**
   * 上传一个本机文件并把得到的**回执**挂到待发附件上。
   *
   * 为什么回执必须存在中枢而不是视图里：回执是 **Agent 作用域**的
   * （上游注释：只在接收它的 Agent 作用域内有效），因此它天然绑定
   * 「当前会话」这份状态——而那是中枢独占的。放在视图里会在多窗口下
   * 出现「两个窗口各持一份回执、其中一份已经因会话切换而失效」。
   *
   * @param name 展示名（Host 会再消毒一次）
   * @param base64 文件字节的规范 base64（由 `platform.pickDocument` 产出）
   * @param bytes 精确字节数（仅用于界面展示）
   * @param before 同批重试时，插入到仍属于当前草稿的后续成功项之前。
   */
  async attachLocalFile(name: string, base64: string, bytes: number,
    mediaType: string, staged?: PendingAttachment[], previewUri?: string, workspaceCopy?: string,
    workspaceDocument?: string, selection?: PickedFile, before?: PendingAttachment): Promise<AttachOutcome> {
    if (this.selectedSubagentParentId) {
      return { ok: false, name: name, reason: '子智能体会话不接受文件附件。' };
    }
    const revision: number = this.hostRevision;
    const agentId: string = this.selectedSessionId;
    if (agentId.length === 0) {
      return { ok: false, name: name, reason: '请先选择一个会话：附件回执绑定在会话作用域上。' };
    }
    const scoped: boolean = this.mobileAttachmentScoped === true && staged === undefined;
    const canRetry: boolean = scoped && base64.length > 0 && Number.isSafeInteger(bytes) && bytes > 0;
    const anchorReceipt: string = before?.receiptId ?? '';
    const anchorCurrent = (): boolean => before === undefined || (scoped && anchorReceipt.length > 0 &&
      before.receiptId === anchorReceipt && this.attachmentList.includes(before));
    if (!anchorCurrent()) {
      return { ok: false, name: name, reason: '待发附件已变化，请重新选择文件。' };
    }
    if (!this.unaryReady) {
      if (canRetry) {
        return { ok: false, name: name, reason: '当前离线，连接恢复后可重试。', retryable: true };
      }
      return { ok: false, name: name, reason: '当前离线，无法上传附件。连接恢复后请重新选择文件。' };
    }
    // 本机手机作用域下的受支持图片优先走原始字节图片上传（包含首页 staged 暂存），
    // 需要 MIME 与实际图片字节签名一致；失败不回退到通用文件上传，避免静默双发。
    let localImage: boolean = false;
    if (this.mobileAttachmentScoped === true && this.mobileHostId.length === 0 && base64.length >= 4 &&
      (mediaType === 'image/png' || mediaType === 'image/jpeg' || mediaType === 'image/webp' || mediaType === 'image/gif')) {
      const head: string = base64.substring(0, 16);
      const detected: string = /^iVBORw0KGg[opqr]./.test(head) ? 'image/png'
        : /^\/9j\//.test(head) ? 'image/jpeg'
        : /^R0lGOD[dl]h/.test(head) ? 'image/gif'
        : /^UklGR[g-v].{4}[BFJNRVZdhlptx159]XRUJQ/.test(head) ? 'image/webp' : '';
      localImage = detected.length > 0 && detected === mediaType;
    }
    const owner: SessionActivity = this.activity;
    const connection: Connection = this.conn;
    const scopeHost: string = this.mobileHostId;
    const scopeKey: string = scopeHost.length + ':' + scopeHost + ':' + agentId;
    let clearStamp: number = 0;
    if (scoped) {
      const stampsAtStart: Map<string, number> | undefined = this.attachmentClearStamps;
      if (stampsAtStart !== undefined) {
        const knownStart: number | undefined = stampsAtStart.get(scopeKey);
        if (knownStart !== undefined) {
          clearStamp = knownStart;
        }
      }
    }
    let result: RpcResult;
    if (localImage) {
      try {
        result = await this.conn.uploadImage(agentId, name, mediaType, base64, bytes);
      } catch (err) {
        return { ok: false, name: name, reason: '图片上传失败，草稿已保留，请稍后重试。' };
      }
    } else {
      const payload: Object | undefined = fileUploadPayload(agentId, base64, name);
      if (payload === undefined) {
        return { ok: false, name: name, reason: '该 Host 不提供附件上传端点（兼容面上表里没有它）。' };
      }
      result = await this.conn.call(fileUploadEndpoint(), payload);
    }
    if (scoped) {
      const current: boolean = revision === this.hostRevision && scopeHost === this.mobileHostId &&
        owner === this.activity && connection === this.conn && agentId === this.selectedSessionId &&
        !this.selectedSubagentParentId && anchorCurrent();
      if (before !== undefined && !current) {
        return { ok: false, name: name, reason: '待发附件已变化，请重新选择文件。' };
      }
      if (!result.ok) {
        const failure = result.error;
        const code: string = failure === undefined ? 'unknown' : failure.code;
        const message: string = failure === undefined ? '' : failure.message;
        this.record(`upload fail ${code}`);
        // carrier/transport 也用于 HTTP 拒绝，只有未收到响应的链路错误允许保留重试。
        if (canRetry && current && (this.attachmentClearStamps?.get(scopeKey) ?? 0) === clearStamp &&
          (failure?.httpStatus ?? 0) === 0 &&
          (code === 'carrier/transport' || code === 'carrier/timeout' || code === 'carrier/closed')) {
          return { ok: false, name: name, reason: friendlyFailure(code, message), retryable: true };
        }
        return { ok: false, name: name, reason: friendlyFailure(code, message) };
      }
      const uploadedInScope: FileUploadValue | undefined = projectFileUpload(result.value);
      if (uploadedInScope === undefined) {
        this.record('upload ok 但缺 receiptId');
        return { ok: false, name: name, reason: '上传已返回，但没有回执 id（上游回复缺 receiptId）。' };
      }
      // 清空草稿会推进世代：清空前发起、清空后才返回的迟到回执直接丢弃，避免复活已清空的附件。
      let latestStamp: number = 0;
      const stampsNow: Map<string, number> | undefined = this.attachmentClearStamps;
      if (stampsNow !== undefined) {
        const knownNow: number | undefined = stampsNow.get(scopeKey);
        if (knownNow !== undefined) {
          latestStamp = knownNow;
        }
      }
      if (latestStamp !== clearStamp) {
        this.record('upload dropped: draft cleared');
        return { ok: false, name: name, reason: '附件草稿已清空' };
      }
      if (before !== undefined && this.attachmentList.some((file: PendingAttachment): boolean =>
        file.receiptId === uploadedInScope.receiptId)) {
        return { ok: false, name: name, reason: '上传回执重复，请重新选择文件。' };
      }
      const pendingInScope: PendingAttachment = {
        receiptId: uploadedInScope.receiptId,
        name: uploadedInScope.file.name.length > 0 ? uploadedInScope.file.name : name,
        bytes: uploadedInScope.file.bytes > 0 ? uploadedInScope.file.bytes : bytes,
        mediaType: mediaType
      };
      const stored = uploadedInScope.file;
      // Remote receipts cannot resolve local content hashes. Bind the phone's selection
      // to the exact pending object, never open a path or a URL supplied by a server.
      if (scopeHost && selection && selection.name === name && selection.bytes === bytes &&
        selection.mediaType === mediaType && Number.isSafeInteger(bytes) && bytes > 0 && bytes <= MAX_ATTACHMENT_BYTES &&
        pendingInScope.name === name && attachmentLeaf(name) === name &&
        pendingInScope.bytes === bytes && (selection.snapshot || selection.base64 === base64) &&
        (/^image\/(png|jpeg|webp|gif)$/.test(mediaType) ||
          isDocumentAttachment(name))) {
        this.pendingDocumentRefs.set(pendingInScope, { hash: '', size: bytes, name: pendingInScope.name,
          host: scopeHost, session: agentId, picked: selection });
      } else if (selection?.snapshot) {
        selection.snapshot.release();
      }
      if (!scopeHost && localImage && Number.isSafeInteger(stored.bytes) && stored.bytes > 0 && stored.bytes <= 16777216 &&
        /^sha256:[a-f0-9]{64}$/.test(stored.attachmentId) && attachmentLeaf(pendingInScope.name) === pendingInScope.name) {
        this.pendingDocumentRefs.set(pendingInScope, {
          hash: stored.attachmentId.slice(7), name: pendingInScope.name, size: stored.bytes, imageObject: true
        });
      }
      if (!scopeHost && !localImage && stored.bytes === bytes && bytes > 0 && bytes <= 16777216 &&
        /^sha256:[a-f0-9]{64}$/.test(stored.attachmentId) &&
        isDocumentAttachment(stored.name) &&
        attachmentLeaf(stored.name) === stored.name) {
        this.pendingDocumentRefs.set(pendingInScope, { hash: stored.attachmentId.slice(7), name: stored.name, size: bytes });
      }
      if (!scopeHost && workspaceCopy) {
        pendingInScope.workspaceCopy = workspaceCopy;
      }
      if (!scopeHost && workspaceDocument !== undefined) {
        const documentPath: string = workspaceDocumentPath(workspaceDocument);
        if (documentPath.length > 0) {
          pendingInScope.workspaceDocument = documentPath;
        }
      }
      // 仅存本地预览，扫描缩略图上限 24 KiB。上传与提示词只使用原文件及回执。
      // 原图可为任意受支持图片类型；data URI 仅接受 <=24 KiB 的 JPEG 缩略图。
      if (mediaType.startsWith('image/') && previewUri !== undefined &&
        (previewUri.startsWith('file://') || (previewUri.length <= 32791
          && ['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(mediaType)
          && (previewUri.length - 23) % 4 === 0 && /^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]*={0,2}$/.test(previewUri)))) {
        pendingInScope.previewUri = previewUri;
      }
      const sameHost: boolean = scopeHost === this.mobileHostId;
      const sameSession: boolean = agentId === this.selectedSessionId;
      if (sameHost && sameSession) {
        const nextInScope: PendingAttachment[] = this.attachmentList.slice();
        if (before === undefined) {
          nextInScope.push(pendingInScope);
        } else {
          nextInScope.splice(nextInScope.indexOf(before), 0, pendingInScope);
        }
        this.attachmentList = nextInScope;
      } else {
        // 切换会话/主机过程中迟到的成功回执：只落到发起上传时的主机+会话草稿，不污染当前会话。
        const knownDrafts: Map<string, PendingAttachment[]> | undefined = this.parkedAttachments;
        const drafts: Map<string, PendingAttachment[]> = knownDrafts !== undefined
          ? knownDrafts : new Map<string, PendingAttachment[]>();
        this.parkedAttachments = drafts;
        const existing: PendingAttachment[] | undefined = drafts.get(scopeKey);
        const nextParked: PendingAttachment[] = existing !== undefined ? existing.slice() : [];
        nextParked.push(pendingInScope);
        drafts.set(scopeKey, nextParked);
      }
      this.attachmentRevision++;
      this.notify();
      this.record(`upload ok ${uploadedInScope.file.name} ${uploadedInScope.file.bytes}B`);
      return { ok: true, name: uploadedInScope.file.name, reason: '', pending: pendingInScope };
    }
    if (revision !== this.hostRevision || agentId !== this.selectedSessionId) {
      return { ok: false, name: name, reason: '请先选择一个会话再添加附件' };
    }
    if (!result.ok) {
      const failure = result.error;
      const code: string = failure === undefined ? 'unknown' : failure.code;
      const message: string = failure === undefined ? '' : failure.message;
      this.record(`upload fail ${code}`);
      return { ok: false, name: name, reason: friendlyFailure(code, message) };
    }
    const uploaded: FileUploadValue | undefined = projectFileUpload(result.value);
    if (uploaded === undefined) {
      // 没有回执就没法构造 `filePart()`。**不能**乐观地认为「上传成功」：
      // 那样用户会看到一个附件条目，而它发出去时会被 Host 判为未知回执。
      this.record('upload ok 但缺 receiptId');
      return { ok: false, name: name, reason: '上传已返回，但没有回执 id（上游回复缺 receiptId）。' };
    }
    const pending: PendingAttachment = {
      receiptId: uploaded.receiptId,
      name: uploaded.file.name.length > 0 ? uploaded.file.name : name,
      bytes: uploaded.file.bytes > 0 ? uploaded.file.bytes : bytes,
      mediaType: mediaType
    };
    if (staged !== undefined) {
      staged.push(pending);
      this.record(`upload ok ${uploaded.file.name} ${uploaded.file.bytes}B`);
      return { ok: true, name: uploaded.file.name, reason: '' };
    }
    const next: PendingAttachment[] = this.attachmentList.slice();
    next.push(pending);
    this.attachmentList = next;
    this.notify();
    this.record(`upload ok ${uploaded.file.name} ${uploaded.file.bytes}B`);
    return { ok: true, name: uploaded.file.name, reason: '' };
  }

  /** 文档插图只随当前本机 Markdown 预览读取，共用回复插图队列，不切换文件树。 */
  async readPreviewPicture(page: FilePreview, path: string): Promise<string> {
    const browser = this.fileBrowser;
    const session = this.selectedSessionId;
    const conn = this.conn;
    const host = this.hostRevision;
    const owner = this.activity;
    const root = this.fileRootFor(session);
    if (!browser || !session || root.length <= 1 || page.kind !== PreviewKind.MARKDOWN ||
      page.note || page.truncated || !workspaceRelativePath(path) || !/\.(png|jpe?g|gif|webp)$/i.test(path)) { return ''; }
    const current = (): boolean => this.mobileAttachmentScoped && !this.mobileHostId && this.unaryReady &&
      this.selectedSessionId === session && !this.selectedSubagentParentId && this.hostRevision === host &&
      this.conn === conn && this.activity === owner && this.fileRootFor(session) === root &&
      browser === this.fileBrowser && browser.valid() && browser.scope === session && browser.preview === page &&
      !this.sessions.some((row: SessionListItem): boolean => row.id === session && row.origin === 'subagent');
    if (!current()) { return ''; }
    const uri = await this.scheduleMarkdownPicture(conn, session, root, path, current);
    return current() ? uri : '';
  }

  async workspaceOfficePath(page: FilePreview): Promise<string> {
    const browser = this.fileBrowser;
    if (!browser || !this.unaryReady || !this.mobileAttachmentScoped || this.mobileHostId ||
      this.selectedSubagentParentId || browser.scope !== this.selectedSessionId || browser.preview !== page ||
      this.archiveBlocksSend(this.selectedSessionId, '')) { return ''; }
    const host = this.hostRevision;
    const path = await browser.officePath(page);
    return browser === this.fileBrowser && browser.valid() && browser.preview === page && !this.mobileHostId &&
      this.unaryReady && this.hostRevision === host && this.selectedSessionId === browser.scope &&
      !this.archiveBlocksSend(this.selectedSessionId, '') ? path : '';
  }

  async workspaceOriginal(page: FilePreview): Promise<Uint8Array | undefined> {
    const browser = this.fileBrowser;
    if (!browser || browser.scope !== this.selectedSessionId || browser.preview !== page) { return undefined; }
    const data = await browser.original(page);
    return browser === this.fileBrowser && browser.valid() && browser.preview === page ? data : undefined;
  }

  /** 用户在当前工作区文件树上明确选择附件。浏览范围和会话不一致时不跨会话转发。 */
  async attachWorkspaceFile(path: string, name: string, bytes: number,
    thumbnail?: (data: string, mediaType: string) => Promise<string>): Promise<AttachOutcome> {
    const browser: WorkspaceFileBrowser | undefined = this.fileBrowser;
    if (browser === undefined || browser.scope !== this.selectedSessionId || !browser.valid() ||
      (this.mobileAttachmentScoped && (browser.preview?.path !== path || browser.preview.note.length > 0))) {
      return { ok: false, name: name, reason: '请先在当前会话的工作区选择文件。' };
    }
    const page: FilePreview | undefined = browser.preview;
    const conn: Connection = this.conn;
    const session: string = this.selectedSessionId;
    const host: number = this.hostRevision;
    const hostId: string = this.mobileHostId;
    const epoch: number = this.connectionEpoch;
    const owner: SessionActivity = this.activity;
    const mobileScoped: boolean = this.mobileAttachmentScoped === true;
    const current = (): boolean => browser === this.fileBrowser && browser.valid() &&
      browser.preview === page && browser.scope === session && session === this.selectedSessionId &&
      this.conn === conn && this.hostRevision === host && this.mobileHostId === hostId &&
      this.connectionEpoch === epoch && this.activity === owner &&
      this.mobileAttachmentScoped === mobileScoped &&
      (!mobileScoped || (page !== undefined && page.path === path && page.note.length === 0));
    if (bytes > MAX_ATTACHMENT_BYTES) {
      return { ok: false, name: name, reason: '文件超过端侧附件上限，请改用更小的文件。' };
    }
    try {
      const content: WorkspaceBytesWire | undefined = await browser.attachment(path, name, MAX_ATTACHMENT_BYTES);
      if (content === undefined || !current()) {
        return { ok: false, name: name, reason: '无法确认完整的文件原件，请刷新后重试或选择本地文件。' };
      }
      let actualMime: string = '';
      if (content.data.length >= 4) {
        const head: string = content.data.substring(0, 16);
        actualMime = /^iVBORw0KGg[opqr]./.test(head) ? 'image/png'
          : /^\/9j\//.test(head) ? 'image/jpeg'
          : /^R0lGOD[dl]h/.test(head) ? 'image/gif'
          : /^UklGR[g-v].{4}[BFJNRVZdhlptx159]XRUJQ/.test(head) ? 'image/webp' : '';
      }
      let documentPath: string = '';
      if (this.mobileAttachmentScoped === true && this.mobileHostId.length === 0) {
        const preview: FilePreview | undefined = browser.preview;
        if (preview !== undefined && preview.path === path && preview.note.length === 0) {
          documentPath = workspaceDocumentPath(this.selectedSessionId === browser.scope ? preview.path : '');
        }
      }
      let previewUri: string | undefined = undefined;
      if (thumbnail !== undefined && mobileScoped && actualMime.length > 0) {
        try {
          const uri: string | undefined = await thumbnail(content.data, actualMime);
          if (typeof uri === 'string' && uri.length <= 32791 &&
            (uri.length - 23) % 4 === 0 && /^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]*={0,2}$/.test(uri)) {
            previewUri = uri;
          }
        } catch (err) {
          previewUri = undefined;
        }
        if (!current()) {
          return { ok: false, name: name, reason: '无法确认完整的文件原件，请刷新后重试或选择本地文件。' };
        }
      }
      let selection: PickedFile | undefined = undefined;
      if (this.mobileAttachmentScoped === true && this.mobileHostId.length > 0 &&
        page !== undefined && page.kind === PreviewKind.IMAGE && page.path === path && page.note.length === 0 &&
        actualMime.length > 0 && content.bytes > 0 && content.bytes <= MAX_ATTACHMENT_BYTES && content.data.length > 0) {
        const picked: PickedFile = {
          outcome: PickOutcome.PICKED,
          uri: '',
          name: name,
          mediaType: actualMime,
          bytes: content.bytes,
          base64: content.data,
          reason: ''
        };
        selection = picked;
      }
      return await this.attachLocalFile(name, content.data, content.bytes, actualMime,
        undefined, previewUri, undefined, documentPath.length > 0 ? documentPath : undefined, selection);
    } catch (err) {
      return { ok: false, name: name, reason: '主机无法读取该文件。' };
    }
  }

  /** 移除一个待发附件（只影响当前会话的本地列表；Host 侧的回执会自然过期） */
  removeAttachment(receiptId: string): void {
    const current: PendingAttachment[] | undefined = this.attachmentList;
    const next: PendingAttachment[] = [];
    if (current !== undefined) {
      for (let i = 0; i < current.length; i++) {
        if (current[i].receiptId !== receiptId) {
          next.push(current[i]);
        } else {
          this.pendingDocumentRefs?.get(current[i])?.picked?.snapshot?.release();
          this.pendingDocumentRefs?.delete(current[i]);
        }
      }
    }
    this.attachmentList = next;
    this.attachmentRevision++;
    if (this.mobileAttachmentScoped === true && next.length === 0 && this.selectedSessionId.length > 0) {
      const drafts: Map<string, PendingAttachment[]> | undefined = this.parkedAttachments;
      if (drafts !== undefined) {
        drafts.delete(this.mobileHostId.length + ':' + this.mobileHostId + ':' + this.selectedSessionId);
      }
    }
    this.notify();
  }

  /**
   * 清空当前会话的待发附件。
   *
   * 手机端只清空当前「主机 + 会话」的草稿，不触碰其它会话/主机暂存的回执；
   * 同时推进清空世代，丢弃清空前发起、清空后才返回的迟到上传回执。
   * 非手机调用方保持原行为：切会话时清空，不带旧回执发送。
   */
  clearAttachments(): void {
    if (this.mobileAttachmentScoped === true && this.selectedSessionId.length > 0) {
      const key: string = this.mobileHostId.length + ':' + this.mobileHostId + ':' + this.selectedSessionId;
      const knownStamps: Map<string, number> | undefined = this.attachmentClearStamps;
      const stamps: Map<string, number> = knownStamps !== undefined ? knownStamps : new Map<string, number>();
      this.attachmentClearStamps = stamps;
      const knownSeq: number | undefined = this.attachmentClearSeq;
      const nextSeq: number = knownSeq === undefined ? 1 : knownSeq + 1;
      this.attachmentClearSeq = nextSeq;
      stamps.set(key, nextSeq);
      const drafts: Map<string, PendingAttachment[]> | undefined = this.parkedAttachments;
      if (drafts !== undefined) {
        drafts.delete(key);
      }
    }
    const current: PendingAttachment[] | undefined = this.attachmentList;
    if (current === undefined || current.length === 0) {
      return;
    }
    for (const file of current) {
      this.pendingDocumentRefs?.get(file)?.picked?.snapshot?.release();
      this.pendingDocumentRefs?.delete(file);
    }
    this.attachmentList = [];
    this.attachmentRevision++;
    this.notify();
  }

  /** 当前手机主机下某会话是否有非空附件草稿（供手机壳过滤空白会话，不暴露回执内容）。 */
  hasMobileAttachmentDraft(sessionId: string): boolean {
    if (sessionId.length === 0) {
      return false;
    }
    if (sessionId === this.selectedSessionId) {
      const current: PendingAttachment[] | undefined = this.attachmentList;
      return current !== undefined && current.length > 0;
    }
    const drafts: Map<string, PendingAttachment[]> | undefined = this.parkedAttachments;
    if (drafts === undefined) {
      return false;
    }
    const key: string = this.mobileHostId.length + ':' + this.mobileHostId + ':' + sessionId;
    const parked: PendingAttachment[] | undefined = drafts.get(key);
    return parked !== undefined && parked.length > 0;
  }

  // ───────────────────────── 排队项（已提交但未进入轮次） ─────────────────────────

  /**
   * 修改一个排队项的动作。
   *
   * 三个动作都走同一个端点（`session/updateQueue`），Host 处理完会推一份**整份**的
   * `queue` 帧回来，因此这里**不做乐观更新**：本地改一份、Host 再推一份，
   * 两份一旦不一致（例如 Host 拒绝了这次编辑），界面就会停在错误的状态上，
   * 而用户以为自己改成功了。等 Host 的回帧是唯一不会说谎的做法。
   */
  private async updateQueue(action: QueueActionBody, itemId: string, observed?: QueuedItem): Promise<boolean> {
    const sessionId = this.selectedSessionId;
    const owner = this.activity;
    const host = this.hostRevision;
    if (!sessionId || !itemId || this.queueWriter === owner ||
      (this.selectedSubagentParentId && this.selectedSubagentMode !== 'continuable')) {
      return false;
    }
    if (!this.unaryReady) {
      this.lastError = '当前离线，无法修改待发队列。';
      this.notify();
      return false;
    }
    const row = owner.queued.find((item: QueuedItem): boolean => item.id === itemId);
    if (row === undefined || (row.placement !== 'queued' && row.placement !== 'steering') ||
      (observed !== undefined && (observed.id !== itemId || observed.placement !== row.placement ||
        observed.queueOwner !== row.queueOwner || observed.attachmentRevision !== row.attachmentRevision ||
        observed.text !== row.text || observed.editableText !== row.editableText)) ||
      (action.kind === 'edit' && (row.placement !== 'queued' || row.editableText === undefined)) ||
      (action.kind === 'steer' && (row.placement !== 'queued' || !this.running))) {
      this.lastError = '待发消息或当前轮次已变化，请重新确认。';
      this.notify();
      return false;
    }
    const payload = sessionUpdateQueuePayload(sessionId, itemId, action);
    if (payload === undefined) {
      this.lastError = '兼容面缺少队列更新端点的参数契约';
      this.notify();
      return false;
    }
    const current = (): boolean => this.activity === owner && this.hostRevision === host &&
      this.selectedSessionId === sessionId;
    this.queueWriter = owner;
    try {
      const result = await this.conn.call(SESSION_UPDATE_QUEUE_ENDPOINT, payload, { allowAuthRetry: false });
      // 收件箱投影可能先于 RPC 到达，成功不要求原行仍在，也不本地重写或删除行。
      if (!current()) { return false; }
      if (result.ok && getBoolean(result.value, 'accepted') === true) { return true; }
      this.lastError = '未能确认队列变更，请查看最新待发消息。';
      this.notify();
      return false;
    } catch (err) {
      if (current()) {
        this.lastError = '未能确认队列变更，请查看最新待发消息。';
        this.notify();
      }
      return false;
    } finally {
      if (this.queueWriter === owner) { this.queueWriter = undefined; }
    }
  }

  /** 移除一个排队项。 */
  /** Even an empty queue has an owner. A reset or reconnect cannot stand in for delivery. */
  canReturnQueuedEdit(session: string, item: QueuedItem): boolean {
    return this.unaryReady && this.controlReady && !!session && this.selectedSessionId === session &&
      !this.selectedSubagentParentId && !this.archivedIds.includes(session) && !!item.id &&
      item.placement === 'queued' && item.editableText !== undefined && item.queueOwner !== undefined &&
      item.queueOwner === this.activity.queueOwner &&
      !this.activity.queued.some((row: QueuedItem): boolean => row.id === item.id && row.placement === 'queued');
  }

  async removeQueuedItem(itemId: string, observed?: QueuedItem): Promise<boolean> {
    return await this.updateQueue(queueRemoveAction(), itemId, observed);
  }

  /** 将下一轮的用户输入提前到当前轮的下一个步骤。 */
  async steerQueuedItem(itemId: string, observed?: QueuedItem): Promise<boolean> {
    return await this.updateQueue(queueSteerAction(), itemId, observed);
  }

  /** 原地编辑纯文本项，保留缩进、换行和尾部空格。 */
  async editQueuedItem(itemId: string, text: string, observed?: QueuedItem): Promise<boolean> {
    if (!text.trim()) {
      this.lastError = '排队项内容不能为空。';
      this.notify();
      return false;
    }
    return await this.updateQueue(queueEditAction([text]), itemId, observed);
  }

  // ───────────────────────── 发送与取消 ─────────────────────────

  /** 会话或其子代理祖先已归档/归档在途时返回 true；独立 fork 等非子代理不追溯。 */
  private archiveBlocksSend(sessionId: string, archiveHint: string): boolean {
    let archiveCursor: string = sessionId;
    const archiveSeen: string[] = [];
    while (archiveCursor.length > 0 && archiveSeen.indexOf(archiveCursor) < 0) {
      if (this.archivedIds?.includes(archiveCursor) === true ||
        this.pendingArchiveIds?.includes(archiveCursor) === true) {
        return true;
      }
      archiveSeen.push(archiveCursor);
      const archiveRow: SessionListItem | undefined =
        this.sessions?.find((item: SessionListItem): boolean => item.id === archiveCursor);
      let archiveOrigin: string = '';
      let archiveNext: string = '';
      if (archiveRow === undefined) {
        if (archiveHint.length > 0) {
          archiveOrigin = 'subagent';
          archiveNext = archiveHint;
        }
      } else {
        archiveOrigin = archiveRow.origin ? archiveRow.origin : '';
        archiveNext = archiveRow.parentSessionId ? archiveRow.parentSessionId : '';
        if (archiveOrigin === 'subagent' && archiveNext.length === 0 && archiveHint.length > 0) {
          archiveNext = archiveHint;
        }
      }
      if (archiveOrigin !== 'subagent' || archiveNext.length === 0) { break; }
      archiveHint = '';
      archiveCursor = archiveNext;
    }
    return false;
  }

  /** 平板显式插话只针对当前轮次，断线或轮次已结束时保留草稿，不能降级为排队发送。 */
  async sendSteeringPrompt(text: string): Promise<boolean> {
    if (!this.unaryReady || !this.running) {
      this.promptQueuedOffline = false;
      this.lastError = this.unaryReady ? '当前轮次已结束，无法插话' : '当前离线，无法插话';
      this.notify();
      return false;
    }
    return this.sendPrompt(text, true);
  }

  /**
   * 发送提示词。
   *
   * 离线时进入待发队列（D3 §3.6「离线排队」）：网络恢复后由 `flushOutbox()` 按序补发。
   * `requestId` 由客户端生成，用于把乐观回显与最终落盘消息对上（上游 `SessionPromptRequest`
   * 的 `requestId` 就是为这个用途存在的）。
   */
  async sendPrompt(text: string, steerWhileBusy: boolean = false, retryId: string = ''): Promise<boolean> {
    this.promptQueuedOffline = false;
    const sessionId: string = this.selectedSessionId;
    if (sessionId.length === 0) {
      this.lastError = '尚未选择会话';
      this.notify();
      return false;
    }
    const trimmed: string = text;
    if (trimmed.trim().length === 0) {
      return false;
    }
    const archiveHint: string = sessionId === this.selectedSessionId && this.selectedSubagentParentId
      ? this.selectedSubagentParentId : '';
    if (this.archiveBlocksSend(sessionId, archiveHint)) {
      this.lastError = '该会话已归档或正在归档，无法发送。请先取消归档后再试。';
      this.record(`prompt blocked archived ${sessionId.substring(0, 12)}`);
      this.notify();
      return false;
    }
    const requestId: string = retryId.length > 0 ? retryId : mintRequestId();
    if (this.selectedSubagentParentId) {
      return this.sendSubagentPrompt(requestId, sessionId, trimmed, steerWhileBusy);
    }
    if (this.sessions?.some((row: SessionListItem): boolean => row.id === sessionId && row.origin === 'subagent')) {
      return false;
    }
    if (!this.unaryReady) {
      // 手机保留整份图文草稿。纯文本队列不能代替带附件的请求。
      if (this.mobileAttachmentScoped && this.attachmentList.length > 0) {
        this.lastError = '当前离线，已保留文字和附件。请在连接恢复后重新发送。';
        this.notify();
        return false;
      }
      // 【离线时**不**排队附件】回执是会话作用域的、且有生命周期
      // （进入某个 prompt 的收件箱后 Host 就回收它）。排队一条「等会儿再发」的
      // 附件消息，几乎注定在补发时因回执已失效而失败，而用户以为它会发出去。
      // 因此离线时只排文本，并明确告知附件不会跟着走。
      if (this.attachmentList.length > 0) {
        this.lastError = '当前离线：已加入待发队列，但**附件不会随队列发送**，请恢复连接后重新添加附件。';
      } else {
        this.lastError = '当前离线：已加入待发队列，连接恢复后自动发送';
      }
      this.outboxList.push({ requestId: requestId, sessionId: sessionId, text: trimmed, at: Date.now() });
      this.promptQueuedOffline = true;
      this.notify();
      return false;
    }
    const mode: PromptMode = steerWhileBusy && this.running ? PromptMode.STEER : PromptMode.QUEUE;
    return await this.sendPromptNow(requestId, sessionId, trimmed, mode);
  }

  /** 子会话没有普通会话的离线补发语义，失败时保留原子会话草稿。 */
  private async sendSubagentPrompt(requestId: string, childId: string, text: string,
    steerWhileBusy: boolean): Promise<boolean> {
    const parent: string = this.selectedSubagentParentId;
    if (!parent || childId !== this.selectedSessionId || this.selectedSubagentMode !== 'continuable') {
      this.lastError = '此子智能体会话只支持查看。';
      this.notify();
      return false;
    }
    if (this.archiveBlocksSend(childId, parent)) {
      this.lastError = '该会话已归档或正在归档，无法发送。请先取消归档后再试。';
      this.record(`subagent prompt blocked archived ${childId.substring(0, 12)}`);
      this.notify();
      return false;
    }
    if (!this.unaryReady || this.attachmentList.length > 0) {
      this.lastError = this.unaryReady ? '子智能体会话不接受文件附件。' : '当前离线，已保留子智能体会话的草稿。';
      this.notify();
      return false;
    }
    const mode: PromptMode = steerWhileBusy && this.running ? PromptMode.STEER : PromptMode.QUEUE;
    const args: Object | undefined = subagentPromptPayload(requestId, childId, mode, text);
    if (args === undefined) { return false; }
    const host: number = this.hostRevision;
    const epoch: number = this.followEpoch;
    const connection: number = this.connectionEpoch;
    const seq: number = this.followLastSeq;
    const firstRun: boolean = !this.running;
    const run: number = this.runGeneration;
    const result: RpcResult = await this.conn.call(SUBAGENT_PROMPT_ENDPOINT, args);
    const accepted: boolean = result.ok && subagentPromptAccepted(result.value);
    // 迟到的成功仍可确认原草稿，但不得写入当前会话的运行状态或失败信息。
    if (host !== this.hostRevision || epoch !== this.followEpoch || connection !== this.connectionEpoch ||
      parent !== this.selectedSubagentParentId || childId !== this.selectedSessionId) {
      return accepted;
    }
    if (!accepted) {
      const failure: RemoteFailure | undefined = result.error;
      this.lastError = failure === undefined ? '子智能体未确认接收消息。'
        : friendlyFailure(failure.code, failure.message);
      this.notify();
      return false;
    }
    // 仅未运行的首次提交可乐观启动；当前轮次已结束、被停止或下一轮已启动时以事件为准。
    if (firstRun && !this.running && this.followLastSeq === seq && run === this.runGeneration) {
      this.captureRunStart(text);
      this.running = true;
      this.startRunWatch();
    }
    this.scheduleSessionRefresh();
    this.notify();
    return true;
  }

  /** 最近一次 sendPrompt 是否进了离线待发队列。 */
  promptWasQueuedOffline(): boolean {
    return this.promptQueuedOffline;
  }

  newPromptId(): string {
    return mintRequestId();
  }

  private retryableFailure(): number {
    const sessionId = this.selectedSessionId;
    const activity = this.activity;
    if (activity.retryFailureSeq < 0 || activity.retryPending || !activity.retryInboxClear ||
      !this.unaryReady || this.phase !== HubPhase.LIVE || !this.controlReady || this.historyLoading ||
      !sessionId || this.selectedSubagentParentId.length > 0 || this.running || activity.queued.length > 0 ||
      this.attachmentList.length > 0 || this.outboxList.length > 0 || this.archivedIds.includes(sessionId) ||
      this.pendingArchiveIds?.includes(sessionId) === true ||
      this.pendingList.some((item: PendingItem): boolean => !item.sessionId || item.sessionId === sessionId)) {
      return -1;
    }
    const current = this.sessions.find((row: SessionListItem): boolean => row.id === sessionId);
    return current !== undefined && !current.running && current.origin !== 'subagent' ? activity.retryFailureSeq : -1;
  }

  /** 仅响应用户对指定失败的点击。原生输入栏另行确认没有草稿、上传或正在提交的输入。 */
  async retryGeneration(sessionId: string, failureSeq: number, inputClear: boolean): Promise<boolean> {
    if (!inputClear || sessionId !== this.selectedSessionId || !Number.isSafeInteger(failureSeq) ||
      failureSeq < 0 || this.retryableFailure() !== failureSeq) {
      return false;
    }
    if (this.archiveBlocksSend(sessionId, this.selectedSubagentParentId ? this.selectedSubagentParentId : '')) {
      this.lastError = '该会话已归档或正在归档，无法继续生成。请先取消归档后再试。';
      this.notify();
      return false;
    }
    const owner = this.activity;
    const host = this.hostRevision;
    const epoch = this.followEpoch;
    // 回执丢失后同一失败的再次点击复用请求 ID。空数组是 Host 的继续协议，禁止附带旧消息或附件。
    if (!owner.retryRequestId) { owner.retryRequestId = this.newPromptId(); }
    const empty: PromptContentPart[] = [];
    const args = promptPayload(owner.retryRequestId, sessionId, PromptMode.QUEUE, empty, '');
    if (args === undefined) { return false; }
    owner.retryPending = true;
    this.notify();
    try {
      const result = await this.conn.call(SESSION_PROMPT_ENDPOINT, args, { allowAuthRetry: false });
      if (host !== this.hostRevision || epoch !== this.followEpoch || owner !== this.activity ||
        sessionId !== this.selectedSessionId || !result.ok || !projectSessionPrompt(result.value).accepted) {
        return false;
      }
      // 先到的 control 或 follow 可以已经开始甚至结束下一轮，不能被迟到回执重新置为运行中。
      if (owner.retryFailureSeq === failureSeq) {
        owner.retireRetry(failureSeq);
        if (!this.running) {
          this.captureRunStart('');
          this.running = true;
          this.startRunWatch();
        }
      }
      return true;
    } catch (err) {
      return false;
    } finally {
      owner.retryPending = false;
      if (this.activity === owner) { this.notify(); }
    }
  }

  /** 首页重试沿用原会话和独立的附件清单，未送达时由首页保管，避免同时进离线队列。 */
  async sendPreparedPrompt(sessionId: string, text: string, files: PendingAttachment[], requestId: string): Promise<boolean> {
    if (this.selectedSubagentParentId) { return false; }
    if (!this.unaryReady || sessionId.length === 0 || this.selectedSessionId !== sessionId || text.trim().length === 0) {
      return false;
    }
    return this.sendPromptNow(requestId, sessionId, text, PromptMode.QUEUE, files);
  }

  /** 提示词与斜杠命令均只在收到成功回执后消费本次提交的附件。 */
  private consumeSubmittedFiles(scopeHost: string, sessionId: string, files: PendingAttachment[]): void {
    if (files.length > 0) {
      for (const file of files) {
        this.pendingDocumentRefs?.get(file)?.picked?.snapshot?.release();
        this.pendingDocumentRefs?.delete(file);
      }
      // 发送成功只消费本次发出的那批回执；即使切换会话/主机后才收到迟到确认，
      // 也只从发起时的主机+会话草稿里移除这些对象，不影响新加附件或其它会话。
      const activeTarget: boolean = scopeHost === this.mobileHostId && sessionId === this.selectedSessionId;
      const targetKey: string = scopeHost.length + ':' + scopeHost + ':' + sessionId;
      if (activeTarget) {
        const current: PendingAttachment[] | undefined = this.attachmentList;
        if (current !== undefined && current.length > 0) {
          const remaining: PendingAttachment[] = current.filter(
            (item: PendingAttachment): boolean => files.indexOf(item) < 0);
          if (remaining.length !== current.length) {
            this.attachmentList = remaining;
            this.attachmentRevision++;
            this.notify();
          }
        }
      } else {
        const drafts: Map<string, PendingAttachment[]> | undefined = this.parkedAttachments;
        if (drafts !== undefined) {
          const parked: PendingAttachment[] | undefined = drafts.get(targetKey);
          if (parked !== undefined && parked.length > 0) {
            const remaining: PendingAttachment[] = parked.filter(
              (item: PendingAttachment): boolean => files.indexOf(item) < 0);
            if (remaining.length !== parked.length) {
              if (remaining.length > 0) {
                drafts.set(targetKey, remaining);
              } else {
                drafts.delete(targetKey);
              }
              this.attachmentRevision++;
              this.notify();
            }
          }
        }
      }
    }
  }

  private async sendPromptNow(requestId: string, sessionId: string, text: string,
    mode: PromptMode = PromptMode.QUEUE, staged?: PendingAttachment[]): Promise<boolean> {
    const revision: number = this.hostRevision;
    const scopeHost: string = this.mobileHostId;
    const follow: number = this.followEpoch;
    const connection: number = this.connectionEpoch;
    const firstRun: boolean = !this.running;
    const run: number = this.runGeneration;
    const archiveHint: string = sessionId === this.selectedSessionId && this.selectedSubagentParentId
      ? this.selectedSubagentParentId : '';
    if (this.archiveBlocksSend(sessionId, archiveHint)) {
      if (revision === this.hostRevision && sessionId === this.selectedSessionId) {
        this.lastError = '该会话已归档或正在归档，无法发送。请先取消归档后再试。';
        this.notify();
      }
      this.record(`prompt blocked archived ${sessionId.substring(0, 12)}`);
      return false;
    }
    const scoped: boolean = this.mobileAttachmentScoped === true && staged === undefined;
    const files: PendingAttachment[] = staged ?? this.attachmentList;
    // 只把「属于本次会话」的附件带上：会话可能在入队后切换过，
    // 而回执绑定会话——带上别的会话的回执会被 Host 判为未知回执。
    const content: PromptContentPart[] = [textPart(text)];
    for (let i = 0; i < files.length; i++) {
      content.push(filePart(files[i].receiptId));
    }
    const args: Object | undefined =
      promptPayload(requestId, sessionId, mode, content, '');
    if (args === undefined) {
      this.lastError = '兼容面缺少提示词端点的参数契约';
      this.notify();
      return false;
    }
    const result: RpcResult = await this.conn.call(SESSION_PROMPT_ENDPOINT, args);
    const accepted: boolean = result.ok && projectSessionPrompt(result.value).accepted;
    if (accepted && scoped && files.length > 0) {
      this.consumeSubmittedFiles(scopeHost, sessionId, files);
    }
    if (revision !== this.hostRevision || sessionId !== this.selectedSessionId ||
      follow !== this.followEpoch || connection !== this.connectionEpoch) {
      return accepted;
    }
    if (accepted) {
      // 仅未运行的首次提交可乐观启动；运行中排队/插话或过期回执不得重启当前轮次。
      if (firstRun && !this.running && run === this.runGeneration) {
        this.captureRunStart(text);
        this.running = true;
        this.startRunWatch();
      }
      // 回执「成功进入收件箱」后即被 Host 回收，因此发送成功后必须消费掉对应回执：
      // 留着它下次再发会被判为未知回执，而用户以为附件还在。
      // 手机作用域已在上面按原主机+原会话精确消费；这里仅保留非手机调用方的原行为。
      if (staged === undefined && !scoped) {
        this.attachmentList = this.attachmentList.filter((item: PendingAttachment): boolean => files.indexOf(item) < 0);
      }
      this.record(`prompt accepted ${requestId.substring(0, 8)}`);
      this.notify();
      return true;
    }
    if (result.ok) {
      // `ok` 但没被接受（上游回复缺 `accepted`）——**不当作成功**：
      // 乐观清空附件会让用户丢失一次上传，而失败的原因被掩盖。
      this.lastError = '发送未获确认：Host 没有明确接受这次提示词。';
      this.record('prompt ok 但未 accepted');
      this.notify();
      return false;
    }
    const failure = result.error;
    this.lastError = `发送失败：${friendlyFailure(failure === undefined ? 'unknown' : failure.code, failure === undefined ? '' : failure.message)}`;
    this.record(`prompt fail ${failure === undefined ? '?' : failure.code}`);
    this.notify();
    return false;
  }

  /** 网络恢复后按序补发待发队列 */
  private async flushOutbox(): Promise<void> {
    if (!this.unaryReady || this.outboxList.length === 0) {
      return;
    }
    const queue: OutboxEntry[] = this.outboxList;
    const revision: number = this.hostRevision;
    // Keep archived sessions queued without blocking unrelated sessions or rescanning the prefix.
    let cursor: number = 0;
    const archiveBlocked = (targetId: string): boolean => {
      const hint: string = targetId === this.selectedSessionId && this.selectedSubagentParentId
        ? this.selectedSubagentParentId : '';
      return this.archiveBlocksSend(targetId, hint);
    };
    while (cursor < queue.length && revision === this.hostRevision && this.unaryReady) {
      const entry: OutboxEntry = queue[cursor];
      if (archiveBlocked(entry.sessionId)) {
        cursor++;
        continue;
      }
      const ok: boolean = await this.sendPromptNow(entry.requestId, entry.sessionId, entry.text, PromptMode.QUEUE, []);
      if (!ok) {
        if (archiveBlocked(entry.sessionId)) {
          cursor++;
          continue;
        }
        break;
      }
      if (queue[cursor] === entry) {
        queue.splice(cursor, 1);
      } else {
        const at: number = queue.indexOf(entry);
        if (at >= 0) { queue.splice(at, 1); }
        cursor = 0;
      }
    }
    this.notify();
  }

  /**
   * 取消当前轮次（D3 §5.1 Esc / 停止按钮）。
   * 可选 sessionIdOverride 用于通知动作按钮等非当前选中会话的取消请求。
   */
  async cancelTurn(sessionIdOverride?: string): Promise<boolean> {
    const target: string = sessionIdOverride !== undefined && sessionIdOverride.length > 0
      ? sessionIdOverride : this.selectedSessionId;
    const sessionId: string = target;
    if (sessionId.length === 0 || !this.unaryReady) {
      return false;
    }
    const child: boolean = sessionId === this.selectedSessionId && this.selectedSubagentParentId.length > 0;
    if (child && this.selectedSubagentMode !== 'continuable') { return false; }
    if (!child && this.sessions.some((row: SessionListItem): boolean => row.id === sessionId && row.origin === 'subagent')) {
      return false;
    }
    const host: number = this.hostRevision;
    const epoch: number = this.followEpoch;
    const request: Record<string, Object> = {};
    request['sessionId'] = sessionId;
    // 【E101】同前：不要手工包 `request`（`argsFor` 按端点形态自己包）
    const args: Object | undefined = child ? subagentInterruptPayload(sessionId) : argsFor(SESSION_CANCEL_ENDPOINT, request);
    if (args === undefined) {
      return false;
    }
    const endpoint: string = child ? SUBAGENT_INTERRUPT_ENDPOINT : SESSION_CANCEL_ENDPOINT;
    // A retry after reauthentication could cancel the next queued turn.
    const result: RpcResult = await this.conn.call(endpoint, args, { allowAuthRetry: false });
    const accepted: boolean = result.ok && getBoolean(result.value, 'accepted') === true;
    if (host !== this.hostRevision || epoch !== this.followEpoch || sessionId !== this.selectedSessionId) {
      return accepted;
    }
    if (accepted) {
      // The host keeps the inbox. A delayed acknowledgement must not clear a
      // newer turn or its live output. Only the event stream / run probe settles it.
      this.scheduleSessionRefresh();
      this.refreshPageSoon(sessionId, 250);
      this.record('cancel accepted');
      this.notify();
      return true;
    }
    const failure = result.error;
    this.lastError = `取消失败：${friendlyFailure(failure === undefined ? 'unknown' : failure.code, failure === undefined ? '' : failure.message)}`;
    this.notify();
    return false;
  }

  // ───────────────────────── 诊断 ─────────────────────────

  /** 连接诊断 + 中枢自身事实（D1 §7.8 五项的落点） */
  async diagnose(): Promise<DiagnosticReport> {
    return await this.conn.diagnose();
  }

  // ───────────────────────── 内部工具 ─────────────────────────

  private titleOf(sessionId: string): string {
    for (let i = 0; i < this.sessions.length; i++) {
      if (this.sessions[i].id === sessionId) {
        return this.sessions[i].title;
      }
    }
    return '';
  }

  private clearWaterfalls(): void {
    this.releaseQuestionWaits();
    const previous = this.pendingList;
    this.pendingList = [];
    this.waterfallEventIds.clear();
    const hooks = this.notifyHooks;
    if (hooks !== undefined) {
      for (const item of previous) { hooks.onPendingResolved(withdrawalKeysForPending(item)); }
    }
  }

  private upsertPending(item: PendingItem): void {
    const next: PendingItem[] = [];
    let replaced: boolean = false;
    for (let i = 0; i < this.pendingList.length; i++) {
      if (this.pendingList[i].id === item.id) {
        next.push(item);
        replaced = true;
      } else {
        next.push(this.pendingList[i]);
      }
    }
    if (!replaced) {
      next.push(item);
      // 【只对新出现的项发通知】重复的 `upsert` 来自快照重放与断线重连，
      // 每次都发会让同一个待决项在锁屏上刷屏；而 `upsert` 的语义是"同一 id 覆盖"，
      // 只有 `!replaced` 才是"这是一件新事情"。
      this.publishPendingNotice(item);
    }
    this.pendingList = next;
    this.notify();
  }

  private resolvePending(pendingId: string, note: string): void {
    this.record(`pending resolved ${pendingId.substring(0, 8)} ${note}`);
    this.removePending(pendingId);
  }

  private resolvePendingById(eventId: string, note: string): void {
    const renderId: string | undefined = this.waterfallEventIds.get(eventId);
    this.waterfallEventIds.delete(eventId);
    if (renderId !== undefined) {
      this.resolvePending(renderId, note);
      return;
    }
    this.removePending(eventId);
  }

  private removePending(pendingId: string): void {
    const next: PendingItem[] = [];
    let removed: PendingItem | undefined = undefined;
    for (let i = 0; i < this.pendingList.length; i++) {
      if (this.pendingList[i].id !== pendingId) {
        next.push(this.pendingList[i]);
      } else {
        removed = this.pendingList[i];
      }
    }
    this.pendingList = next;
    if (removed?.kind === PendingKind.QUESTION) { this.questionDeliveries.get(removed)?.wait?.dispose(); }
    // 待决项处理完就撤回它的通知：留着会让用户在一个已经答复过的问题上继续点。
    const hooks: NotifyHooks | undefined = this.notifyHooks;
    if (removed !== undefined && hooks !== undefined) {
      hooks.onPendingResolved(withdrawalKeysForPending(removed));
    }
    this.notify();
  }

  /** 发布一条待决项通知（未注入钩子时静默跳过——没有通知不等于丢事件） */
  private publishPendingNotice(item: PendingItem): void {
    const hooks: NotifyHooks | undefined = this.notifyHooks;
    if (hooks === undefined) {
      return;
    }
    hooks.onPending(notifyInputForPending(item, this.titleOf(item.sessionId), this.hostName));
  }

  /** 注入通知钩子（由持有 `UIAbilityContext` 的能力层调用；传 undefined 可撤销） */
  setNotifyHooks(hooks: NotifyHooks | undefined): void {
    this.notifyHooks = hooks;
  }

  /** 轮次结束 → 一条完成或失败的通知（失败判据见调用处） */
  private publishTurnNotice(turnEndEvent: Object): void {
    const hooks: NotifyHooks | undefined = this.notifyHooks;
    if (hooks === undefined) {
      return;
    }
    const data: Object | undefined = getRecord(turnEndEvent, 'data');
    const reason: Object | undefined = data === undefined ? undefined : getRecord(data, 'reason');
    const kind: string = reason === undefined ? '' : (getString(reason, 'kind') ?? '');
    const failed: boolean = kind === 'error';
    const sessionId: string = this.selectedSessionId;
    hooks.onTurn(notifyInputForTurn(sessionId, this.titleOf(sessionId), this.hostName, failed));
  }

  // ───────────────────────── DeepSeek 账号（我的页顶部卡片 + 账号管理浮层） ─────────────────────────

  /** profile/balance/signOut 共用的客户端身份元数据（对齐官方 accountClientMetadata）。 */
  private accountClientMetadata(): Object {
    const client: Record<string, Object> = {};
    client['version'] = 'dshm-harmony';
    client['locale'] = 'zh-CN';
    client['timezoneOffsetSeconds'] = -new Date().getTimezoneOffset() * 60;
    return client as Object;
  }

  /**
   * 读取账号概览：状态 → 资料 → 余额。
   *
   * 任一查询失败都不抛异常：界面按已确认的部分展示、失败项回退到「前往开放平台查看」。
   * 未登录时只返回 signedIn=false，不再请求资料与余额。
   */
  async loadAccountOverview(): Promise<AccountOverview> {
    const empty: Record<string, Object> = {};
    const stateArgs: Object | undefined = argsFor(ACCOUNT_GET_STATE_ENDPOINT, empty as Object);
    if (stateArgs === undefined) {
      return emptyAccountOverview();
    }
    const stateResult: RpcResult = await this.conn.call(ACCOUNT_GET_STATE_ENDPOINT, stateArgs);
    if (!stateResult.ok) {
      const f = stateResult.error;
      this.record(`account/getState fail ${f === undefined ? '?' : f.code}`);
      return emptyAccountOverview();
    }
    const status: string = getString(stateResult.value, 'status') ?? '';
    this.record(`account/getState ${status.length > 0 ? status : '(empty)'}`);
    if (status !== 'credential-stored') {
      return projectAccountOverview(stateResult.value, undefined, undefined);
    }

    const body: Record<string, Object> = {};
    body['client'] = this.accountClientMetadata();
    let profileValue: Object | undefined = undefined;
    const profileArgs: Object | undefined = argsFor(ACCOUNT_GET_PROFILE_ENDPOINT, body as Object);
    if (profileArgs !== undefined) {
      const profileResult: RpcResult = await this.conn.call(ACCOUNT_GET_PROFILE_ENDPOINT, profileArgs);
      if (profileResult.ok) {
        profileValue = profileResult.value;
        this.record('account/getProfile ok');
      } else {
        const f = profileResult.error;
        this.record(`account/getProfile fail ${f === undefined ? '?' : f.code}`);
      }
    }

    let balanceValue: Object | undefined = undefined;
    const balanceArgs: Object | undefined = argsFor(ACCOUNT_GET_BALANCE_ENDPOINT, body as Object);
    if (balanceArgs !== undefined) {
      const balanceResult: RpcResult = await this.conn.call(ACCOUNT_GET_BALANCE_ENDPOINT, balanceArgs);
      if (balanceResult.ok) {
        balanceValue = balanceResult.value;
        this.record('account/getBalance ok');
      } else {
        const f = balanceResult.error;
        this.record(`account/getBalance fail ${f === undefined ? '?' : f.code}`);
      }
    }

    return projectAccountOverview(stateResult.value, profileValue, balanceValue);
  }

  /** 启动 DeepSeek 浏览器登录；返回含登录尝试信息与 authorizeUrl 的新状态。 */
  async startAccountSignIn(): Promise<AccountOverview> {
    if (this.accountCallbackOrigin.length === 0) {
      this.record('account/startSignIn fail no-origin');
      return emptyAccountOverview();
    }
    const body: Record<string, Object> = {};
    body['client'] = this.accountClientMetadata();
    body['callbackOrigin'] = this.accountCallbackOrigin;
    body['loginSource'] = 'web';
    const args: Object | undefined = argsFor(ACCOUNT_START_SIGN_IN_ENDPOINT, body as Object);
    if (args === undefined) {
      return emptyAccountOverview();
    }
    const result: RpcResult = await this.conn.call(ACCOUNT_START_SIGN_IN_ENDPOINT, args);
    if (!result.ok) {
      const f = result.error;
      this.record(`account/startSignIn fail ${f === undefined ? '?' : f.code}`);
      return emptyAccountOverview();
    }
    const status: string = getString(result.value, 'status') ?? '';
    this.record(`account/startSignIn ${status.length > 0 ? status : '(empty)'}`);
    if (status === 'credential-stored') {
      return this.loadAccountOverview();
    }
    return projectAccountOverview(result.value, undefined, undefined);
  }

  /** 取消正在等待的浏览器登录尝试；返回取消后的账号状态。 */
  async cancelAccountSignIn(attemptId: string): Promise<AccountOverview> {
    const body: Record<string, Object> = {};
    body['attemptId'] = attemptId;
    const args: Object | undefined = argsFor(ACCOUNT_CANCEL_SIGN_IN_ENDPOINT, body as Object);
    if (args === undefined) {
      return emptyAccountOverview();
    }
    const result: RpcResult = await this.conn.call(ACCOUNT_CANCEL_SIGN_IN_ENDPOINT, args);
    if (!result.ok) {
      const f = result.error;
      this.record(`account/cancelSignIn fail ${f === undefined ? '?' : f.code}`);
      return emptyAccountOverview();
    }
    const status: string = getString(result.value, 'status') ?? '';
    this.record(`account/cancelSignIn ${status.length > 0 ? status : '(empty)'}`);
    if (status === 'credential-stored') {
      return this.loadAccountOverview();
    }
    return projectAccountOverview(result.value, undefined, undefined);
  }

  /** 是否有正在使用账号凭据的任务（退出登录前用于提示影响范围）。 */
  async hasRunningAccountTasks(): Promise<boolean> {
    const empty: Record<string, Object> = {};
    const args: Object | undefined = argsFor(ACCOUNT_HAS_RUNNING_TASKS_ENDPOINT, empty as Object);
    if (args === undefined) {
      return false;
    }
    const result: RpcResult = await this.conn.call(ACCOUNT_HAS_RUNNING_TASKS_ENDPOINT, args);
    if (!result.ok) {
      return false;
    }
    return JSON.stringify(result.value) === 'true';
  }

  /** 退出本机保存的 DeepSeek 账号凭据；不会删除数据。 */
  async signOutAccount(): Promise<boolean> {
    const body: Record<string, Object> = {};
    body['client'] = this.accountClientMetadata();
    const args: Object | undefined = argsFor(ACCOUNT_SIGN_OUT_ENDPOINT, body as Object);
    if (args === undefined) {
      return false;
    }
    const result: RpcResult = await this.conn.call(ACCOUNT_SIGN_OUT_ENDPOINT, args);
    if (!result.ok) {
      const f = result.error;
      this.record(`account/signOut fail ${f === undefined ? '?' : f.code}`);
      return false;
    }
    this.record('account/signOut ok');
    return true;
  }

  private record(line: string): void {
    /*
     * E164：**记账必须先出去，再谈留档**。
     *
     * 此前这里有两个"看不见"的问题叠加：① 只写应用内 trace、**不写 hilog**（hdc 侧看不到）；
     * ② 而且被 `traceEnabled`（界面上的旁路日志开关）挡着——默认关闭 ⇒ **平时一行都不产出**。
     * 结果是：本项目一路写的"如实记账"（工作区流、技能/预设形状、归档/删除结果…）
     * 在真机排障时**等于不存在**，我只能靠猜（本轮就在"流没开"和"开了没数据"之间卡住）。
     * 现在改成：**无条件 `console.info`**（ArkTS 的 console 会进 hilog，tag=JSAPP，hdc 可直接 grep），
     * 应用内 trace 仍尊重开关（那是给用户看的界面，不是排障通道）。
     */
    console.info(`DSHM-TRACE ${line}`);
    if (!this.traceEnabled) {
      return;
    }
    const next: string[] = this.traceLines.slice();
    next.push(`${new Date().toISOString().substring(11, 23)}  ${line}`);
    while (next.length > TRACE_LIMIT) {
      next.shift();
    }
    this.traceLines = next;
  }

  /**
   * 记录一条我们**不认识**的上游事件类型。
   *
   * 存在理由：轨迹的事件类型清单无法从「我们没有的文档」里得到，
   * 但我们可以在真实设备上**观测**到它。把未识别类型汇总在诊断页，
   * 一次真机运行就能得到权威清单——把「未知」变成可观测、可收敛的缺口，
   * 而不是让它静默丢失。
   */
  private noteUnknown(kind: string): void {
    for (let i = 0; i < this.unknownTypes.length; i++) {
      if (this.unknownTypes[i] === kind) {
        return;
      }
    }
    const next: string[] = this.unknownTypes.slice();
    next.push(kind);
    this.unknownTypes = next;
    this.record(`unknown ${kind}`);
    this.notify();
  }

  /** 消息页只订阅当前会话的整份任务列表，显式重试或重连时替换观察代次。 */
  prepareSessionExport(session: string, host: number, format: string, visible: () => boolean): SessionDownload | undefined {
    if (format !== 'markdown' && format !== 'zip') { return undefined; }
    const owner = this.activity;
    const current = (): boolean => this.unaryReady && this.hostRevision === host && this.activity === owner
      && !!session && !this.selectedSubagentParentId && this.selectedSessionId === session && visible();
    return current() ? this.conn.exportSession(session, format, current) : undefined;
  }

  /** 只允许当前根会话已登记的提案。正文、工具输出和旧组件都不具有操作权限。 */
  private pendingCardActions: Set<string> = new Set<string>();

  async describeCardPlugin(session: string, card: SessionActionCard): Promise<string> {
    const owner = this.activity;
    const epoch = this.followEpoch;
    const allowed = (): boolean => this.unaryReady && !this.selectedSubagentParentId &&
      session === this.selectedSessionId && owner === this.activity && epoch === this.followEpoch &&
      owner.actionCards.get(card.cardId)?.name === card.name && card.action === 'enable_official_plugin';
    if (!allowed() || !card.name || !/^@[a-z0-9._-]+\/[a-z0-9._-]+$/.test(card.name)) { return ''; }
    const endpoint = 'pluginRecommendations/describe';
    const body: Record<string, Object> = { 'agentId': session, 'cardId': card.cardId };
    const args = argsFor(endpoint, body);
    if (!args) { return ''; }
    try {
      const reply = await this.conn.call(endpoint, args);
      if (!reply.ok || !allowed()) { return ''; }
      const status = getString(reply.value, 'status');
      if (status === 'installable') { return 'installable'; }
      if (status !== 'available') { return ''; }
      return getBoolean(reply.value, 'enabled') === true ? 'enabled' : 'available';
    } catch { return ''; }
  }

  async actOnCard(session: string, card: SessionActionCard, verb: string, slot: string,
    location: string): Promise<boolean> {
    const host = this.hostRevision;
    const epoch = this.followEpoch;
    const owner = this.activity;
    const current = (): boolean => !!session && this.unaryReady && !this.running && !this.selectedSubagentParentId &&
      this.selectedSessionId === session && owner === this.activity && this.hostRevision === host &&
      this.followEpoch === epoch && !this.archivedIds.includes(session);
    const valid = (): boolean => {
      const latest = owner.actionCards.get(card.cardId);
      return current() && !!latest && latest.turn === card.turn && latest.action === card.action &&
        latest.phase === card.phase && latest.name === card.name && latest.title === card.title &&
        latest.brief === card.brief && latest.slot === card.slot && latest.initialContent === card.initialContent &&
        latest.customLocation === card.customLocation;
    };
    const page = card.action === 'create_personalized_page';
    const plugin = card.action === 'enable_official_plugin';
    const key = JSON.stringify([host, session, card.cardId]);
    if (!valid() || this.pendingCardActions.has(key) || card.phase === 'dismissed') { return false; }
    const fields: Record<string, Object> = {};
    if (page && (verb === 'create' || verb === 'dismiss')) {
      if (verb === 'create' && (!['page', 'sidebar-left', 'sidebar-right'].includes(slot) ||
        location.trim().length > 1000)) { return false; }
      if (slot) { fields['slot'] = slot; }
      if (location.trim()) { fields['customLocation'] = location.trim(); }
    }
    if (verb !== 'dismiss' && !(page && ['create', 'cancel', 'undo', 'restore'].includes(verb)) &&
      !(plugin && verb === 'enable' && card.name && !card.pendingBuilds.length)) { return false; }
    this.pendingCardActions.add(key);
    try {
      if (plugin && verb === 'enable') {
        const mode = await this.describeCardPlugin(session, card);
        if (!valid() || (mode !== 'available' && mode !== 'installable')) { return false; }
      }
      const endpoint = 'actionCards/act';
      const body: Record<string, Object> = {
        'agentId': session, 'cardId': card.cardId, 'verb': verb, 'payload': fields
      };
      const args = argsFor(endpoint, body);
      if (!args || !valid()) { return false; }
      const reply = await this.conn.call(endpoint, args, { allowAuthRetry: false });
      const status = getString(reply.value, 'status');
      return current() && reply.ok && (status === 'accepted' || status === 'settled');
    } catch { return false; }
    finally { this.pendingCardActions.delete(key); }
  }

  async setTeamEnabled(sessionId: string, enabled: boolean): Promise<boolean> {
    const owner = this.activity;
    const host = this.hostRevision;
    const epoch = this.followEpoch;
    if (!sessionId || this.selectedSessionId !== sessionId || !this.unaryReady ||
      this.selectedSubagentParentId || !owner.teamBoard || this.running ||
      this.sessions.some((row: SessionListItem): boolean => row.id === sessionId && row.origin === 'subagent')) {
      return false;
    }
    if (owner.teamBoard.enabled === enabled) { return true; }
    const endpoint = 'agentTeams/setEnabled';
    const body: Record<string, Object> = { 'agentId': sessionId, 'enabled': enabled };
    const args = argsFor(endpoint, body);
    if (!args) { return false; }
    try {
      const result = await this.conn.call(endpoint, args, { allowAuthRetry: false });
      return result.ok && host === this.hostRevision && owner === this.activity &&
        epoch === this.followEpoch && this.selectedSessionId === sessionId;
    } catch { return false; }
  }

  watchBackgroundJobs(sessionId: string, force: boolean = false): void {
    if (!this.unaryReady || !sessionId || sessionId !== this.selectedSessionId) { return; }
    if (!force && this.backgroundJobs?.sessionId === sessionId) { return; }
    const previous: BackgroundJobs | undefined = this.backgroundJobs;
    const host: number = this.hostRevision;
    const activity: SessionActivity = this.activity;
    const watcher: BackgroundJobs = new BackgroundJobs(this.conn, sessionId,
      (): boolean => this.unaryReady && host === this.hostRevision && activity === this.activity
        && this.selectedSessionId === sessionId, (): void => this.notify());
    if (previous !== undefined) { watcher.resumeFrom(previous); }
    previous?.dispose();
    this.backgroundJobs = watcher;
    watcher.start();
    if (this.backgroundJobs === watcher && watcher.loading) { this.notify(); }
  }

  unwatchBackgroundJobs(): void {
    const watcher: BackgroundJobs | undefined = this.backgroundJobs;
    if (!watcher) { return; }
    this.backgroundJobs = undefined;
    watcher.dispose();
    this.notify();
  }

  matchesJobCall(row: SessionJob, call: string): boolean {
    return row.owner === this.selectedSessionId && this.activity.matchesJobCall(row, call);
  }

  openJobOutput(job: SessionJob): boolean {
    return this.backgroundJobs?.openOutput(job) ?? false;
  }

  closeJobOutput(): void {
    if (this.backgroundJobs?.output !== undefined) { this.backgroundJobs.closeOutput(); }
  }

  async stopBackgroundJob(job: SessionJob, confirmed: boolean): Promise<string> {
    const watcher: BackgroundJobs | undefined = this.backgroundJobs;
    if (!watcher || this.selectedSubagentMode === 'external') { return 'stale'; }
    return await watcher.stop(job, confirmed);
  }

  /** 搜索词和命中片段仅在当前搜索面板内使用，不入快照、诊断或会话轨迹。 */
  async searchSessionMessages(query: string): Promise<RpcResult | undefined> {
    const text: string = query.trim();
    if (!this.unaryReady || this.sessions.length === 0 || !text || text.length > 500 || text.includes('\u0000')) {
      return undefined;
    }
    const owner: SessionActivity = this.activity;
    const host: number = this.hostRevision;
    const selected: string = this.selectedSessionId;
    const body: Record<string, string> = { 'query': text };
    const args: Object | undefined = argsFor(SESSION_SEARCH_ENDPOINT, body);
    if (args === undefined) { return undefined; }
    const result: RpcResult = await this.conn.call(SESSION_SEARCH_ENDPOINT, args, { allowAuthRetry: false });
    return this.unaryReady && this.hostRevision === host && this.activity === owner && this.selectedSessionId === selected
      ? result : undefined;
  }

  /**
   * 按 WebUI 正式 `session/events` 读取当前轨迹中压缩记录的摘要 Markdown。
   * 仅当前主机/会话/轨迹仍归属同一 compaction id 与 summarySeq 时发起，保留当前 subagent 地址；
   * 回包严格校验 seq/id 并只接收 text 块；失败或上下文变化返回空串，不记录日志也不写回轨迹。
   */
  async readCompactionSummary(id: string, seq: number): Promise<string> {
    try {
      if (id.length === 0 || id.length > 256 || /[\s\u0000-\u001f\u007f-\u009f]/.test(id)) {
        return '';
      }
      if (!Number.isSafeInteger(seq) || seq < 0) {
        return '';
      }
      if (this.unaryReady !== true) {
        return '';
      }
      const sessionId: string = this.selectedSessionId;
      if (sessionId.length === 0) {
        return '';
      }
      const parentId: string = this.selectedSubagentParentId;
      const mode: string = this.selectedSubagentMode;
      let owned: boolean = false;
      const items: TrajectoryItem[] = this.trajectoryList;
      for (let i = 0; i < items.length; i++) {
        const info: CompactionInfo | undefined = items[i].compaction;
        if (items[i].kind === TrajectoryKind.COMPACTION && info !== undefined &&
          info.id === id && info.summarySeq === seq) {
          owned = true;
          break;
        }
      }
      if (!owned) {
        return '';
      }
      const host: number = this.hostRevision;
      const hostId: string = this.mobileHostId;
      const owner: SessionActivity = this.activity;
      const conn: Connection = this.conn;
      const address: Object = parentId.length > 0
        ? followSubagentAddress(parentId, sessionId, mode) : followSessionAddress(sessionId);
      const endpoint: string = compactionSummaryEndpoint(sessionPageEndpoint());
      if (endpoint.length === 0) {
        return '';
      }
      const request: Record<string, Object> = {
        'address': address,
        'throughSeq': seq,
        'maxMessages': 1
      };
      const args: Object | undefined = argsFor(endpoint, request);
      if (args === undefined) {
        return '';
      }
      const result: RpcResult = await conn.call(endpoint, args);
      if (this.selectedSessionId !== sessionId || this.hostRevision !== host || this.mobileHostId !== hostId ||
        this.activity !== owner || this.conn !== conn || this.selectedSubagentParentId !== parentId ||
        this.selectedSubagentMode !== mode || this.unaryReady !== true) {
        return '';
      }
      if (result === undefined || result === null || result.ok !== true || result.value === undefined) {
        return '';
      }
      let stillOwned: boolean = false;
      const currentItems: TrajectoryItem[] = this.trajectoryList;
      for (let i = 0; i < currentItems.length; i++) {
        const info: CompactionInfo | undefined = currentItems[i].compaction;
        if (currentItems[i].kind === TrajectoryKind.COMPACTION && info !== undefined &&
          info.id === id && info.summarySeq === seq) {
          stillOwned = true;
          break;
        }
      }
      if (!stillOwned) {
        return '';
      }
      return compactionSummaryText(result.value, id, seq);
    } catch (e) {
      return '';
    }
  }

  /**
   * 只读分页读取当前会话历史中的已提交计划（exit_plan_mode）。
   * 首次以两个 -1 通过 session/events 取当前游标，后续固定 throughSeq 与上页最小 seq
   * 走 session/page；保留当前子代理地址。严格拒绝畸形回包、游标漂移或非递减分页，
   * 主机版本/活动/连接/会话或子代理地址在 await 后变化时返回 undefined；
   * 可选第五参传入紧邻上一页原样 page 对象，仅用于配对跨页审核回执。
   * 不修改轨迹、不通知、不记录日志。
   */
  async readPlanPage(sessionId: string, host: number, throughSeq: number = -1,
    beforeSeq: number = -1, newer?: SessionPlanPage, onFailure?: (reason: string) => void): Promise<SessionPlanPage | undefined> {
    try {
      if (sessionId.length === 0 || sessionId.length > 512 ||
        /[\s\u0000-\u001f\u007f-\u009f]/.test(sessionId)) {
        onFailure?.('invalid');
        return undefined;
      }
      const fresh: boolean = throughSeq === -1 && beforeSeq === -1;
      if (!fresh) {
        if (!Number.isSafeInteger(throughSeq) || throughSeq < 0) {
          return undefined;
        }
        if (beforeSeq !== -1 && (!Number.isSafeInteger(beforeSeq) || beforeSeq < 0 ||
          beforeSeq > throughSeq)) {
          return undefined;
        }
      } else if (newer !== undefined) {
        return undefined;
      }
      if (this.unaryReady !== true || this.hostRevision !== host ||
        this.selectedSessionId !== sessionId) {
        onFailure?.(this.unaryReady ? 'expired' : 'offline');
        return undefined;
      }
      const parentId: string = this.selectedSubagentParentId;
      const mode: string = this.selectedSubagentMode;
      const hostId: string = this.mobileHostId;
      const owner: SessionActivity = this.activity;
      const conn: Connection = this.conn;
      const epoch: number = this.followEpoch;
      let newerToken: PlanPageToken | undefined = undefined;
      if (newer !== undefined) {
        const tokens: WeakMap<SessionPlanPage, PlanPageToken> | undefined = this.planPageTokens;
        const token: PlanPageToken | undefined = tokens === undefined ? undefined : tokens.get(newer);
        if (token === undefined || token.sessionId !== sessionId || token.host !== host ||
          token.hostId !== hostId || token.owner !== owner || token.conn !== conn ||
          token.epoch !== epoch || token.parentId !== parentId || token.mode !== mode ||
          token.throughSeq !== throughSeq || token.beforeSeq !== beforeSeq || token.hasMore !== true ||
          newer.throughSeq !== token.throughSeq || newer.beforeSeq !== token.beforeSeq ||
          newer.hasMore !== token.hasMore) {
          onFailure?.('expired');
          return undefined;
        }
        newerToken = token;
      }
      const address: Object = parentId.length > 0
        ? followSubagentAddress(parentId, sessionId, mode) : followSessionAddress(sessionId);
      const endpoint: string = fresh
        ? compactionSummaryEndpoint(sessionPageEndpoint()) : sessionPageEndpoint();
      if (endpoint.length === 0) {
        onFailure?.('unsupported');
        return undefined;
      }
      const request: Record<string, Object> = {
        'address': address,
        'maxMessages': 30
      };
      if (!fresh) {
        request['throughSeq'] = throughSeq;
        if (beforeSeq >= 0) {
          request['beforeSeq'] = beforeSeq;
        }
      }
      const args: Object | undefined = argsFor(endpoint, request);
      if (args === undefined) {
        return undefined;
      }
      const result: RpcResult = await conn.call(endpoint, args);
      if (this.selectedSessionId !== sessionId || this.hostRevision !== host ||
        this.mobileHostId !== hostId || this.activity !== owner || this.conn !== conn ||
        this.selectedSubagentParentId !== parentId || this.selectedSubagentMode !== mode ||
        this.followEpoch !== epoch || this.unaryReady !== true) {
        onFailure?.(this.unaryReady ? 'expired' : 'offline');
        return undefined;
      }
      if (result === undefined || result === null || result.ok !== true || result.value === undefined) {
        const code = result?.error?.code ?? '';
        if (code === 'session/not-found') onFailure?.('missing');
        else if (code === 'gateway/carrier-lost' || code === 'gateway/peer-disposed') onFailure?.('offline');
        else if (code === 'gateway/method-unavailable') onFailure?.('unsupported');
        else onFailure?.('failed');
        return undefined;
      }
      const value: Object = result.value;
      const records: Object[] | undefined = getArray(value, 'records');
      const cursor: number | undefined = getNumber(value, 'cursor');
      const hasMoreValue: boolean | undefined = getBoolean(value, 'hasMore');
      if (records === undefined || cursor === undefined || !Number.isSafeInteger(cursor) ||
        cursor < 0 || hasMoreValue === undefined) {
        return undefined;
      }
      if (!fresh && cursor !== throughSeq) {
        onFailure?.('expired');
        return undefined;
      }
      const cut: number = fresh ? cursor : throughSeq;
      const hasMore: boolean = hasMoreValue;
      const collected: SessionPlanEntry[] = [];
      const pendingPlans = new Map<string, PlanHistoryCall>();
      const receipts: PlanPageReceipt[] = [];
      const planCallIds: Set<string> = new Set<string>();
      const duplicateCallIds: Set<string> = new Set<string>();
      const resultCallIds: Set<string> = new Set<string>();
      let oldestSeq: number = -1;
      let previousSeq: number = -1;
      for (let i = 0; i < records.length; i++) {
        const record: Object = records[i];
        if (getString(record, 'type') !== 'event') {
          return undefined;
        }
        const event: Object | undefined = getRecord(record, 'event');
        if (event === undefined) {
          return undefined;
        }
        const eventType: string | undefined = getString(event, 'type');
        const seq: number | undefined = getNumber(event, 'seq');
        const time: number | undefined = getNumber(event, 'time');
        if (eventType === undefined || seq === undefined || time === undefined ||
          !Number.isSafeInteger(seq) || seq < 0 || seq > cut ||
          !Number.isFinite(time) || time < 0) {
          return undefined;
        }
        if (i > 0 && seq <= previousSeq) {
          return undefined;
        }
        if (!fresh && beforeSeq >= 0 && seq >= beforeSeq) {
          return undefined;
        }
        if (oldestSeq < 0) {
          oldestSeq = seq;
        }
        previousSeq = seq;
        const data = getRecord(event, 'data');
        if (eventType === 'tool/result') {
          const message = getRecord(data, 'message');
          const source = getRecord(message, 'source');
          const callId: string = getString(source, 'callId') ?? '';
          const claimed: boolean = pendingPlans.has(callId);
          if (callId.length > 0) { resultCallIds.add(callId); }
          if (pendingPlans.size > 0) {
            matchPlanReview(pendingPlans, data);
          }
          if (!claimed) {
            const receipt: PlanPageReceipt | undefined = planReviewReceipt(data, seq);
            if (receipt !== undefined) { receipts.push(receipt); }
          }
          continue;
        }
        const view = submittedPlanOf(eventType, data);
        if (view !== undefined) {
          const plan: SessionPlanEntry = { callId: view.callId, title: view.title, markdown: view.markdown, seq: seq, time: time };
          collected.push(plan);
          const turn = getNumber(data, 'turn');
          if (planCallIds.has(view.callId)) { duplicateCallIds.add(view.callId); }
          planCallIds.add(view.callId);
          if (eventType === 'tool/call' && getField(data, 'parentCallId') === undefined &&
            turn !== undefined && Number.isSafeInteger(turn) && turn > 0) {
            pendingPlans.set(view.callId, { turn: turn, plan: plan });
          }
        }
      }
      if (hasMore && oldestSeq <= 0) {
        return undefined;
      }
      if (beforeSeq >= 0 && oldestSeq >= beforeSeq) {
        return undefined;
      }
      if (newerToken !== undefined) {
        const token: PlanPageToken = newerToken;
        pendingPlans.forEach((call: PlanHistoryCall, callId: string): void => {
          if (duplicateCallIds.has(callId) || resultCallIds.has(callId)) { return; }
          let matched: PlanPageReceipt | undefined = undefined;
          let count: number = 0;
          for (let ri = 0; ri < token.receipts.length; ri++) {
            const receipt: PlanPageReceipt = token.receipts[ri];
            if (receipt.callId !== callId) { continue; }
            count++;
            matched = receipt;
          }
          if (count !== 1 || matched === undefined) { return; }
          const review: string = matched.review;
          if (review !== 'approved' && review !== 'revision' && review !== 'discussed' && review !== 'kept') { return; }
          if (matched.callId !== callId || matched.turn !== call.turn ||
            matched.seq <= call.plan.seq || matched.seq < token.beforeSeq ||
            matched.seq > token.throughSeq) { return; }
          call.plan.review = review;
        });
      }
      const plans: SessionPlanEntry[] = [];
      const seen: Set<string> = new Set<string>();
      for (let i = collected.length - 1; i >= 0; i--) {
        const entry: SessionPlanEntry = collected[i];
        if (seen.has(entry.callId)) {
          continue;
        }
        seen.add(entry.callId);
        plans.push(entry);
      }
      const unpaired: PlanPageReceipt[] = [];
      for (let i = 0; i < receipts.length; i++) {
        if (!planCallIds.has(receipts[i].callId)) {
          unpaired.push(receipts[i]);
        }
      }
      const page: SessionPlanPage = {
        plans: plans,
        throughSeq: cut,
        beforeSeq: oldestSeq,
        hasMore: hasMore
      };
      if (!hasMore) { return page; }
      if (this.planPageTokens === undefined) {
        this.planPageTokens = new WeakMap<SessionPlanPage, PlanPageToken>();
      }
      this.planPageTokens.set(page, {
        sessionId: sessionId,
        host: host,
        hostId: hostId,
        owner: owner,
        conn: conn,
        epoch: epoch,
        parentId: parentId,
        mode: mode,
        throughSeq: cut,
        beforeSeq: oldestSeq,
        hasMore: hasMore,
        receipts: unpaired
      });
      return page;
    } catch (_error) {
      onFailure?.(this.unaryReady ? 'failed' : 'offline');
      return undefined;
    }
  }


  /** 清理缩略图内存缓存与在途合并，不触碰轨迹、草稿或磁盘。 */
  private invalidateSessionImageCache(): void {
    if (this.sessionImageCache.size > 0) {
      this.sessionImageCache.clear();
    }
    this.sessionImageCacheOrder = [];
    this.sessionImageCacheChars = 0;
    if (this.sessionImagePending.size > 0) {
      this.sessionImagePending.clear();
    }
    this.sessionImageScope = undefined;
  }

  hasPendingDocument(file: PendingAttachment): boolean {
    const ref = this.pendingDocumentRefs.get(file);
    if (!ref || ref.name !== file.name || ref.size !== file.bytes || !this.mobileAttachmentScoped ||
      !this.unaryReady || !this.selectedSessionId || !this.attachmentList.includes(file)) { return false; }
    if (ref.picked) {
      return !!this.mobileHostId && ref.host === this.mobileHostId && ref.session === this.selectedSessionId &&
        ref.picked.mediaType === file.mediaType;
    }
    return !this.mobileHostId && this.conn.getConfig()?.isLoopback === true;
  }

  async loadPendingDocument(file: PendingAttachment, filesDir: string): Promise<Uint8Array | undefined> {
    const ref = this.pendingDocumentRefs.get(file);
    if (!ref || !this.hasPendingDocument(file)) { return undefined; }
    const session = this.selectedSessionId;
    const host = this.hostRevision;
    const owner = this.activity;
    const connection = this.conn;
    const hostId = this.mobileHostId;
    const current = (): boolean => this.sessionImageContextCurrent(session, host, hostId, owner, connection) &&
      this.hasPendingDocument(file);
    const picked = ref.picked;
    if (picked) {
      try {
        const data = picked.snapshot ? await picked.snapshot.read() : await new util.Base64Helper().decode(picked.base64);
        return current() && data?.byteLength === ref.size ? data : undefined;
      } catch (_err) { return undefined; }
    }
    if (hostId) { return undefined; }
    const bytes = await readStoredDocument(filesDir, ref.hash, ref.name, ref.size, current, ref.imageObject === true);
    return current() ? bytes : undefined;
  }

  hasLocalDocument(file: MessageAttachment): boolean {
    return this.mobileAttachmentScoped && !this.mobileHostId && this.conn.getConfig()?.isLoopback === true &&
      file.kind === 'file' && SESSION_DOCUMENT_REFS.has(file);
  }

  ownsLocalDocument(file: MessageAttachment): boolean {
    if (!this.hasLocalDocument(file) || !this.unaryReady || !this.selectedSessionId) { return false; }
    const ref = SESSION_DOCUMENT_REFS.get(file);
    return !!ref && ref.size === file.bytes && ref.name === file.name &&
      this.trajectoryList.some((item: TrajectoryItem): boolean =>
        !item.internal && item.humanPrompt === true && item.userAttachments?.includes(file) === true);
  }

  async loadLocalDocument(file: MessageAttachment, filesDir: string): Promise<Uint8Array | undefined> {
    const ref = SESSION_DOCUMENT_REFS.get(file);
    if (!ref || !this.ownsLocalDocument(file)) { return undefined; }
    const session = this.selectedSessionId;
    const host = this.hostRevision;
    const owner = this.activity;
    const connection = this.conn;
    const current = (): boolean => this.sessionImageContextCurrent(session, host, '', owner, connection) && this.unaryReady;
    const bytes = await readStoredDocument(filesDir, ref.hash, ref.name, ref.size, current);
    return current() && this.ownsLocalDocument(file) ? bytes : undefined;
  }

  private sessionImageContextCurrent(sessionId: string, host: number, hostId: string,
    owner: SessionActivity, conn: Connection): boolean {
    return this.selectedSessionId === sessionId && this.hostRevision === host && this.mobileHostId === hostId &&
      this.activity === owner && this.conn === conn;
  }

  private sessionImageScopeCurrent(scope: SessionImageCacheScope): boolean {
    return this.sessionImageScope === scope &&
      this.sessionImageContextCurrent(scope.sessionId, scope.hostRevision, scope.hostId, scope.activity, scope.conn);
  }

  private ensureSessionImageScope(sessionId: string, host: number, hostId: string,
    owner: SessionActivity, conn: Connection): SessionImageCacheScope {
    const existing: SessionImageCacheScope | undefined = this.sessionImageScope;
    if (existing !== undefined && existing.sessionId === sessionId && existing.hostRevision === host &&
      existing.hostId === hostId && existing.activity === owner && existing.conn === conn) {
      return existing;
    }
    this.invalidateSessionImageCache();
    const scope: SessionImageCacheScope = {
      hostRevision: host,
      hostId: hostId,
      sessionId: sessionId,
      activity: owner,
      conn: conn
    };
    this.sessionImageScope = scope;
    return scope;
  }

  /** 以对象身份确认图片附件仍属于当前会话轨迹；缓存命中前与异步返回时都必须通过。 */
  private sessionImageOwned(file: MessageAttachment): boolean {
    if (file === undefined || file === null || file.kind !== 'image' || file.previewable !== true) {
      return false;
    }
    const items: TrajectoryItem[] = this.trajectoryList;
    for (let i = 0; i < items.length; i++) {
      const item: TrajectoryItem = items[i];
      const attachments: MessageAttachment[] | undefined = item.userAttachments;
      if (attachments !== undefined) {
        for (let j = 0; j < attachments.length; j++) {
          if (attachments[j] === file) { return true; }
        }
      }
      const images: MessageAttachment[] | undefined = item.toolImages;
      if (images !== undefined) {
        for (let k = 0; k < images.length; k++) {
          if (images[k] === file) { return true; }
        }
      }
      const assistantImages: MessageAttachment[] | undefined = item.assistantImages;
      if (assistantImages !== undefined) {
        for (let mi = 0; mi < assistantImages.length; mi++) {
          if (assistantImages[mi] === file) { return true; }
        }
      }
    }
    return false;
  }

  /** 仅按受信 SessionImageRef 的五个稳定字段建键，不依赖投影对象身份，也不暴露到轨迹。 */
  private sessionImageCacheKey(ref: SessionImageRef): string {
    const id: string = ref.attachmentId;
    const mediaType: string = ref.mediaType;
    return id.length + ':' + id + ':' + mediaType.length + ':' + mediaType + ':' +
      ref.bytes + ':' + ref.width + ':' + ref.height;
  }

  private pruneSessionImageCache(now: number): void {
    const order: string[] = this.sessionImageCacheOrder;
    for (let i = order.length - 1; i >= 0; i--) {
      const key: string = order[i];
      const entry: SessionImageCacheEntry | undefined = this.sessionImageCache.get(key);
      if (entry === undefined || now >= entry.expiresAt) {
        order.splice(i, 1);
        if (entry !== undefined) {
          this.sessionImageCache.delete(key);
          this.sessionImageCacheChars -= entry.uri.length;
        }
      }
    }
    if (this.sessionImageCacheChars < 0) { this.sessionImageCacheChars = 0; }
  }

  private touchSessionImageCache(key: string): void {
    const order: string[] = this.sessionImageCacheOrder;
    const index: number = order.indexOf(key);
    if (index < 0) { return; }
    order.splice(index, 1);
    order.push(key);
  }

  private removeSessionImageCacheKey(key: string): void {
    const order: string[] = this.sessionImageCacheOrder;
    const index: number = order.indexOf(key);
    if (index >= 0) { order.splice(index, 1); }
  }

  private storeSessionImageCache(key: string, uri: string, now: number): void {
    if (uri.length === 0 || uri.length > SESSION_IMAGE_CACHE_MAX_CHARS) {
      return;
    }
    this.pruneSessionImageCache(now);
    const previous: SessionImageCacheEntry | undefined = this.sessionImageCache.get(key);
    if (previous !== undefined) {
      this.sessionImageCache.delete(key);
      this.removeSessionImageCacheKey(key);
      this.sessionImageCacheChars -= previous.uri.length;
      if (this.sessionImageCacheChars < 0) { this.sessionImageCacheChars = 0; }
    }
    while (this.sessionImageCacheOrder.length >= SESSION_IMAGE_CACHE_MAX_ENTRIES ||
      this.sessionImageCacheChars + uri.length > SESSION_IMAGE_CACHE_MAX_CHARS) {
      const oldest: string | undefined = this.sessionImageCacheOrder.shift();
      if (oldest === undefined) { break; }
      const evicted: SessionImageCacheEntry | undefined = this.sessionImageCache.get(oldest);
      this.sessionImageCache.delete(oldest);
      if (evicted !== undefined) {
        this.sessionImageCacheChars -= evicted.uri.length;
      }
      if (this.sessionImageCacheChars < 0) { this.sessionImageCacheChars = 0; }
    }
    if (this.sessionImageCacheChars + uri.length > SESSION_IMAGE_CACHE_MAX_CHARS) {
      return;
    }
    const entry: SessionImageCacheEntry = { uri: uri, expiresAt: now + SESSION_IMAGE_CACHE_TTL_MS };
    this.sessionImageCache.set(key, entry);
    this.sessionImageCacheOrder.push(key);
    this.sessionImageCacheChars += uri.length;
  }

  private async fetchSessionImageThumbnail(ref: SessionImageRef, sessionId: string, host: number, hostId: string,
    owner: SessionActivity, conn: Connection, scope: SessionImageCacheScope, key: string): Promise<string> {
    try {
      const uri: string = await this.readSessionImage(ref, sessionId, host, hostId, owner, conn);
      if (uri.length === 0 || !this.sessionImageScopeCurrent(scope)) {
        return '';
      }
      this.storeSessionImageCache(key, uri, Date.now());
      return uri;
    } catch (err) {
      return '';
    }
  }

  private async readSessionImage(ref: SessionImageRef, sessionId: string, host: number, hostId: string,
    owner: SessionActivity, conn: Connection): Promise<string> {
    try {
      const limit: number = 16 * 1024 * 1024;
      const result: RpcResult = await conn.readSessionImage(sessionId, ref);
      if (!this.sessionImageContextCurrent(sessionId, host, hostId, owner, conn)) {
        return '';
      }
      if (result === undefined || result === null || result.ok !== true || result.value === undefined) {
        return '';
      }
      const value: Object = result.value;
      const attachment: Object | undefined = getRecord(value, 'attachment');
      const data: string | undefined = getString(value, 'data');
      if (attachment === undefined || data === undefined || data.length === 0) { return ''; }
      const attachmentId: string | undefined = getString(attachment, 'attachmentId');
      const mediaType: string | undefined = getString(attachment, 'mediaType');
      const bytes: number | undefined = getNumber(attachment, 'bytes');
      const width: number | undefined = getNumber(attachment, 'width');
      const height: number | undefined = getNumber(attachment, 'height');
      if (attachmentId !== ref.attachmentId || mediaType !== ref.mediaType || bytes !== ref.bytes ||
        width !== ref.width || height !== ref.height) {
        return '';
      }
      if (mediaType !== 'image/png' && mediaType !== 'image/jpeg' && mediaType !== 'image/webp' && mediaType !== 'image/gif') {
        return '';
      }
      if (bytes === undefined || !Number.isSafeInteger(bytes) || bytes < 1 || bytes > limit) { return ''; }
      const alphabet: string = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
      const maxChars: number = Math.ceil(limit / 3) * 4;
      if (data.length < 4 || data.length > maxChars || data.length % 4 !== 0 ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) {
        return '';
      }
      let padding: number = 0;
      if (data.charAt(data.length - 1) === '=') {
        padding = data.charAt(data.length - 2) === '=' ? 2 : 1;
      }
      if (padding === 1) {
        const tail: number = alphabet.indexOf(data.charAt(data.length - 2));
        if (tail < 0 || (tail & 3) !== 0) { return ''; }
      } else if (padding === 2) {
        const tail: number = alphabet.indexOf(data.charAt(data.length - 3));
        if (tail < 0 || (tail & 15) !== 0) { return ''; }
      }
      const decoded: number = Math.floor(data.length / 4) * 3 - padding;
      if (decoded !== bytes) { return ''; }
      return 'data:' + mediaType + ';base64,' + data;
    } catch (err) {
      return '';
    }
  }

  /**
   * 读取当前会话轨迹中受信图片摘要对应的原图 data URL。
   * 仅接受本会话轨迹对象；主机/会话/活动对象/连接变更、校验失败或超过 16 MiB 均返回空串，不写日志也不写入轨迹。
   * 仅 thumbnail=true 时使用短时内存 LRU 与并发合并；完整预览默认走原始读取路径。
   */
  async loadSessionImage(file: MessageAttachment, thumbnail: boolean = false): Promise<string> {
    return this.loadCheckedImage(file, thumbnail, (): boolean => this.sessionImageOwned(file));
  }

  /** @Prop 会复制摘要。只用副本定位，取图始终使用当前队列中的原件。 */
  private queuedImage(item: QueuedItem, index: number): MessageAttachment | undefined {
    if (!this.unaryReady || !this.controlReady || !this.selectedSessionId || !item.id ||
      item.queueOwner !== this.activity.queueOwner || item.attachmentRevision === undefined ||
      (item.placement !== 'queued' && item.placement !== 'steering') ||
      !Number.isSafeInteger(index) || index < 0) {
      return undefined;
    }
    const row = this.activity.queued.find((current: QueuedItem): boolean =>
      current.id === item.id && current.queueOwner === item.queueOwner && current.placement === item.placement &&
        current.attachmentRevision === item.attachmentRevision && current.text === item.text);
    const file: MessageAttachment | undefined = row?.attachments?.[index];
    const shown: MessageAttachment | undefined = item.attachments?.[index];
    if (!file || !shown || file.kind !== 'image' || file.previewable !== true ||
      shown.kind !== file.kind || shown.previewable !== true || shown.name !== file.name ||
      shown.bytes !== file.bytes || shown.mediaType !== file.mediaType || shown.imageAspect !== file.imageAspect) {
      return undefined;
    }
    return file;
  }

  async loadQueuedThumbnail(item: QueuedItem, index: number): Promise<string> {
    const file = this.queuedImage(item, index);
    if (file === undefined) { return ''; }
    return this.loadCheckedImage(file, true, (): boolean => this.queuedImage(item, index) === file);
  }

  private async loadCheckedImage(file: MessageAttachment, thumbnail: boolean, owned: () => boolean): Promise<string> {
    try {
      if (!owned()) { return ''; }
      const sessionId: string = this.selectedSessionId;
      if (sessionId.length === 0) { return ''; }
      const ref: SessionImageRef | undefined = SESSION_IMAGE_REFS.get(file);
      if (ref === undefined) { return ''; }
      const limit: number = 16 * 1024 * 1024;
      if (!Number.isSafeInteger(ref.bytes) || ref.bytes < 1 || ref.bytes > limit) { return ''; }
      const host: number = this.hostRevision;
      const hostId: string = this.mobileHostId;
      const owner: SessionActivity = this.activity;
      const conn: Connection = this.conn;
      if (thumbnail !== true) {
        const uri: string = await this.readSessionImage(ref, sessionId, host, hostId, owner, conn);
        if (!this.sessionImageContextCurrent(sessionId, host, hostId, owner, conn) || !owned()) {
          return '';
        }
        return uri;
      }
      const scope: SessionImageCacheScope = this.ensureSessionImageScope(sessionId, host, hostId, owner, conn);
      const key: string = this.sessionImageCacheKey(ref);
      const now: number = Date.now();
      this.pruneSessionImageCache(now);
      const cached: SessionImageCacheEntry | undefined = this.sessionImageCache.get(key);
      if (cached !== undefined) {
        this.touchSessionImageCache(key);
        if (!this.sessionImageScopeCurrent(scope) || !owned()) { return ''; }
        return cached.uri;
      }
      const pending: SessionImagePendingEntry | undefined = this.sessionImagePending.get(key);
      if (pending !== undefined) {
        const merged: string = await pending.promise;
        if (!this.sessionImageScopeCurrent(scope) || !owned()) { return ''; }
        return merged;
      }
      const task: Promise<string> = this.fetchSessionImageThumbnail(ref, sessionId, host, hostId,
        owner, conn, scope, key);
      const entry: SessionImagePendingEntry = { promise: task };
      this.sessionImagePending.set(key, entry);
      task.then((): void => {
        if (this.sessionImagePending.get(key) === entry) {
          this.sessionImagePending.delete(key);
        }
      }, (): void => {
        if (this.sessionImagePending.get(key) === entry) {
          this.sessionImagePending.delete(key);
        }
      });
      const loaded: string = await task;
      if (this.sessionImagePending.get(key) === entry) {
        this.sessionImagePending.delete(key);
      }
      if (!this.sessionImageScopeCurrent(scope) || !owned()) { return ''; }
      return loaded;
    } catch (err) {
      return '';
    }
  }

  /**
   * 同步窥视当前缩略图缓存：仅命中当前作用域、当前会话/主机、仍在轨迹中的对象且未过期的条目。
   * 未命中返回空串，不发起请求、不续期；命中仅 touch LRU 顺序。
   */
  peekSessionThumbnail(file: MessageAttachment): string {
    try {
      const scope: SessionImageCacheScope | undefined = this.sessionImageScope;
      if (scope === undefined || !this.sessionImageScopeCurrent(scope)) { return ''; }
      if (!this.sessionImageOwned(file)) { return ''; }
      const ref: SessionImageRef | undefined = SESSION_IMAGE_REFS.get(file);
      if (ref === undefined) { return ''; }
      const key: string = this.sessionImageCacheKey(ref);
      const now: number = Date.now();
      this.pruneSessionImageCache(now);
      const entry: SessionImageCacheEntry | undefined = this.sessionImageCache.get(key);
      if (entry === undefined) { return ''; }
      this.touchSessionImageCache(key);
      return entry.uri;
    } catch (err) {
      return '';
    }
  }

  /** 仅在当前会话轨迹中查找与 seq/turn 完全匹配的 workspace/changes 只读记录。 */
  private findTurnChangeItem(seq: number, turn: number): TrajectoryItem | undefined {
    if (!Number.isSafeInteger(seq) || seq < 1 || !Number.isSafeInteger(turn) || turn < 1) {
      return undefined;
    }
    const items: TrajectoryItem[] = this.trajectoryList;
    for (let i = 0; i < items.length; i++) {
      const item: TrajectoryItem = items[i];
      if (item.kind === TrajectoryKind.DELIVERABLE && item.changeSeq === seq && item.changeTurn === turn) {
        return item;
      }
    }
    return undefined;
  }

  /** 仅在当前会话轨迹中查找 seq/turn 对应真实成功 write/edit 回执的工具条目。 */
  private findToolChangeItem(seq: number, turn: number): TrajectoryItem | undefined {
    if (!Number.isSafeInteger(seq) || seq < 1 || !Number.isSafeInteger(turn) || turn < 1) {
      return undefined;
    }
    const items: TrajectoryItem[] = this.trajectoryList;
    for (let i = 0; i < items.length; i++) {
      const item: TrajectoryItem = items[i];
      if (item.kind === TrajectoryKind.TOOL && item.toolState === ToolState.SUCCESS &&
        item.toolChangeSeq === seq && item.toolChangeTurn === turn && item.toolChange !== undefined &&
        item.toolChange.seq === seq && item.toolChange.turn === turn) {
        return item;
      }
    }
    return undefined;
  }

  /** 汇总当前会话同一真实轮次的成功工具回执，按回执 seq 升序去重，不读取磁盘。 */
  private toolChangeReceipts(turn: number): RecordedToolChange[] {
    const collected: RecordedToolChange[] = [];
    const seenSeqs: number[] = [];
    const items: TrajectoryItem[] = this.trajectoryList;
    for (let i = 0; i < items.length; i++) {
      const item: TrajectoryItem = items[i];
      const receipt: RecordedToolChange | undefined = item.toolChange;
      if (item.kind !== TrajectoryKind.TOOL || item.toolState !== ToolState.SUCCESS ||
        item.toolChangeSeq === undefined || item.toolChangeTurn !== turn || receipt === undefined ||
        receipt.seq !== item.toolChangeSeq || receipt.turn !== turn) {
        continue;
      }
      if (seenSeqs.indexOf(receipt.seq) >= 0) {
        continue;
      }
      seenSeqs.push(receipt.seq);
      collected.push(receipt);
    }
    for (let i = 1; i < collected.length; i++) {
      const current: RecordedToolChange = collected[i];
      let at: number = i - 1;
      while (at >= 0 && collected[at].seq > current.seq) {
        collected[at + 1] = collected[at];
        at--;
      }
      collected[at + 1] = current;
    }
    return collected;
  }

  /** 工具回执后备同样要求权限、连接/主机世代、当前会话与活动归属同时成立。 */
  private toolChangeContextCurrent(sessionId: string, host: number, hostId: string, owner: SessionActivity,
    conn: Connection): boolean {
    return this.unaryReady && this.conn === conn && this.mobileHostId === hostId &&
      this.hostRevision === host && this.activity === owner && sessionId.length > 0 &&
      this.selectedSessionId === sessionId;
  }

  /** 只读权限、连接/主机世代、当前会话与事件归属同时成立才允许读取。 */
  private turnChangeReadable(sessionId: string, seq: number, turn: number, host: number, hostId: string,
    owner: SessionActivity, conn: Connection): boolean {
    return this.unaryReady && this.conn === conn && this.hostRevision === host && this.mobileHostId === hostId &&
      this.activity === owner && sessionId.length > 0 && this.selectedSessionId === sessionId &&
      this.findTurnChangeItem(seq, turn) !== undefined;
  }

  private async readTurnChangeSummary(sessionId: string, seq: number, turn: number, host: number, hostId: string,
    owner: SessionActivity, conn: Connection, key: string): Promise<TurnChangeSummary | undefined> {
    let result: TurnChangeSummary | undefined = undefined;
    try {
      const raw: Object | undefined = await conn.readChangeReview(sessionId, seq, -1);
      if (raw !== undefined && raw !== null) {
        const summary: TurnChangeSummary | undefined = parseTurnChangeSummary(raw);
        if (summary !== undefined && summary.turn === turn &&
          this.turnChangeReadable(sessionId, seq, turn, host, hostId, owner, conn)) {
          if (this.turnChangeSummaries.size >= 64) {
            this.turnChangeSummaries.clear();
          }
          this.turnChangeSummaries.set(key, summary);
          result = summary;
        }
      }
    } catch (err) {
      result = undefined;
    }
    this.turnChangePending.delete(key);
    return result;
  }

  /**
   * 读取当前会话某条 workspace/changes 事件的摘要（index=-1，只读）。
   * 仅当事件存在于当前轨迹且权限、连接、主机代际与会话未变时调用；摘要短期缓存并合并在途请求。
   */
  async changeSummary(seq: number, turn: number): Promise<TurnChangeSummary | undefined> {
    try {
      if (!this.unaryReady) {
        return undefined;
      }
      const sessionId: string = this.selectedSessionId;
      const host: number = this.hostRevision;
      const hostId: string = this.mobileHostId;
      const owner: SessionActivity = this.activity;
      const conn: Connection = this.conn;
      if (this.findTurnChangeItem(seq, turn) === undefined) {
        if (this.findToolChangeItem(seq, turn) === undefined ||
          !this.toolChangeContextCurrent(sessionId, host, hostId, owner, conn)) {
          return undefined;
        }
        // 工具回执后备只在本地合并，绝不使用 toolChangeSeq 向主机发起 GET。
        return buildRecordedSummary(turn, this.fileRootFor(sessionId), this.toolChangeReceipts(turn));
      }
      if (!this.turnChangeReadable(sessionId, seq, turn, host, hostId, owner, conn)) {
        return undefined;
      }
      const key: string = host + ':' + hostId + ':' + sessionId + ':' + seq + ':' + turn;
      const cached: TurnChangeSummary | undefined = this.turnChangeSummaries.get(key);
      if (cached !== undefined) {
        return cached;
      }
      const pending: Promise<TurnChangeSummary | undefined> | undefined = this.turnChangePending.get(key);
      if (pending !== undefined) {
        return await pending;
      }
      const task: Promise<TurnChangeSummary | undefined> = this.readTurnChangeSummary(sessionId, seq, turn,
        host, hostId, owner, conn, key);
      this.turnChangePending.set(key, task);
      return await task;
    } catch (err) {
      return undefined;
    }
  }

  /**
   * 读取已校验摘要中原始 index 对应文件的只读对照。
   * index/path 必须与摘要 files[index] 一致；响应路径、显示名及 binary/oversized/text 类型均须一致。
   */
  async changeDiff(seq: number, turn: number, index: number, path: string): Promise<TurnChangeDiff | undefined> {
    try {
      if (!Number.isSafeInteger(index) || index < 0 || !safeTurnChangePath(path) || !this.unaryReady) {
        return undefined;
      }
      const sessionId: string = this.selectedSessionId;
      const host: number = this.hostRevision;
      const hostId: string = this.mobileHostId;
      const owner: SessionActivity = this.activity;
      const conn: Connection = this.conn;
      if (this.findTurnChangeItem(seq, turn) === undefined) {
        if (this.findToolChangeItem(seq, turn) === undefined ||
          !this.toolChangeContextCurrent(sessionId, host, hostId, owner, conn)) {
          return undefined;
        }
        return buildRecordedDiff(turn, this.fileRootFor(sessionId), this.toolChangeReceipts(turn), index, path);
      }
      if (!this.turnChangeReadable(sessionId, seq, turn, host, hostId, owner, conn)) {
        return undefined;
      }
      const summary: TurnChangeSummary | undefined = await this.changeSummary(seq, turn);
      if (summary === undefined || index >= summary.files.length) {
        return undefined;
      }
      const file: TurnChangeFile = summary.files[index];
      if (file.path !== path || !this.turnChangeReadable(sessionId, seq, turn, host, hostId, owner, conn)) {
        return undefined;
      }
      const raw: Object | undefined = await conn.readChangeReview(sessionId, seq, index);
      if (raw === undefined || raw === null) {
        return undefined;
      }
      const diff: TurnChangeDiff | undefined = parseTurnChangeDiff(raw, file.path, file.display);
      if (diff === undefined) {
        return undefined;
      }
      const expectedKind: string = file.oversized ? 'oversized' : (file.binary ? 'binary' : 'text');
      if (diff.kind !== expectedKind ||
        !this.turnChangeReadable(sessionId, seq, turn, host, hostId, owner, conn)) {
        return undefined;
      }
      return diff;
    } catch (err) {
      return undefined;
    }
  }
}

// ───────────────────────── 纯函数：线上事件 → 呈现契约 ─────────────────────────

/**
 * 把一条 `session/follow` 记录投影成轨迹条目。
 *
 * 【取值路径从哪来（这一版的关键变化）】
 *   字段名与取值路径**全部**来自 `dshcompat` 的实测形状表
 *   （`SESSION_EVENT_SHAPES`，见 D2 §8.7.7：逐帧解码 Host 落盘日志取得）。
 *   本文件不再持有任何字段名——这不是纪律上的洁癖：**写错字段名不会报错，
 *   只会让正文永远是空的**，这种失效必须在编译期与门禁上被拦住。
 *
 *   上一版这里把整段 `data` 用 `JSON.stringify` 塞进正文，理由是
 *   「字段名还没有实测证据」。证据现已取得，那条妥协随之失效：
 *   用户该看到的是消息正文，不是一段 JSON。
 *
 * 【未识别事件怎么办】
 *   形状表里没有的类型（升级后新出现的）**不静默丢弃**：仍按消息呈现原始
 *   `data` 并标记展开，同时由 `noteUnknown()` 汇总到诊断页，
 *   让下次升级时能回填形状表。宁可多一行「未识别」，也不要让对话少一截。
 */
/**
 * 把一条记录投影成**一组**条目（E112：一条消息里可以夹带多个工具调用）。
 *
 * 【为什么需要它】真机截图暴露了旧行为：助手消息的 `content` 里除了思考与正文，
 * 还夹着 `tool-call` 块，而 `splitBlocks` 只认识文本 ⇒ 界面出现 `[tool-call]` 占位，
 * 甚至把一整段 `{"id":…,"toolName":"write","callId":…}` 当成助手正文显示出来。
 * 官方 web 把这类块渲染成**工具卡**（名字 + 参数 + 状态 + 结果），这里就在数据层分出条目，
 * 视图层无需再猜。
 *
 * 兼容：`projectWireRecord`（单条）保持原样导出，老调用点不受影响。
 */
export function projectWireRecords(record: Object): TrajectoryItem[] {
  const primary: TrajectoryItem | undefined = projectWireRecord(record);
  const out: TrajectoryItem[] = [];
  const wireEvent: Object | undefined = getRecord(record, 'event');
  const wireSeq = getNumber(wireEvent, 'seq');
  if (primary !== undefined) {
    primary.wireSeq = wireSeq;
    out.push(primary);
  }
  const wireType: string = getString(wireEvent, 'type') ?? '';
  const wireData: Object | undefined = wireEvent === undefined ? undefined : getRecord(wireEvent, 'data');
  const wireSource: Object | undefined = getRecord(wireData, 'source');
  if (wireType === 'compaction/start' || wireType === 'compaction/summary' || wireType === 'compaction/end' ||
    wireType === 'tool-workflow/run-start' || wireType === 'tool-workflow/agent-start' ||
    wireType === 'tool-workflow/agent-end' || wireType === 'tool-workflow/run-end' ||
    (wireType === 'user/message' && wireSource !== undefined &&
      (getString(wireSource, 'kind') === 'compact-checkpoint' ||
        getString(wireSource, 'kind') === 'session-reference'))) {
    // 压缩事件、checkpoint 与 session-reference 注入不展开任何工具卡，恶意载荷也不得回退成消息或工具。
    return out;
  }
  const tools: TrajectoryItem[] = toolItemsOfRecord(record);
  for (let i = 0; i < tools.length; i++) {
    tools[i].wireSeq = wireSeq;
    out.push(tools[i]);
  }
  return out;
}

/**
 * 记录里夹带的工具调用块 → 工具卡条目。
 *
 * 认得的块类型：`tool-call` / `tool_call` / `tool-use` / `tool_use`。
 * 工具名与参数按**多个候选字段**取（上游不同适配器用 `toolName`/`name`、`arguments`/`args`/`input`），
 * 取到哪个算哪个——取不到名字就不造条目（宁可少一行，也不要一张没有名字的工具卡）。
 */
function toolItemsOfRecord(record: Object): TrajectoryItem[] {
  const out: TrajectoryItem[] = [];
  const event: Object | undefined = getRecord(record, 'event');
  if (event === undefined) {
    return out;
  }
  const data: Object | undefined = getRecord(event, 'data');
  if (data === undefined) {
    return out;
  }
  const time: number = getNumber(event, 'time') ?? 0;
  const seq: number = getNumber(event, 'seq') ?? 0;
  // 消息块可能直接放在 data.content，也可能在 data.message.content
  const message: Object | undefined = getRecord(data, 'message');
  const blocks: Object[] | undefined = getArray(data, 'content')
    ?? (message === undefined ? undefined : getArray(message, 'content'));
  if (blocks === undefined) {
    return out;
  }
  for (let i = 0; i < blocks.length; i++) {
    const block: Object = blocks[i];
    const blockType: string = getString(block, 'type') ?? '';
    if (!isToolCallBlock(blockType)) {
      continue;
    }
    const name: string = firstStringOf(block, ['toolName', 'name', 'tool']);
    if (name.length === 0) {
      continue;
    }
    const item: TrajectoryItem = makeItem(`ev-tool-${seq}-${i}`, TrajectoryKind.TOOL, time);
    item.speaker = Speaker.ASSISTANT;
    item.toolName = name;
    item.toolArgs = firstStringOf(block, ['arguments', 'args', 'input', 'parameters']);
    item.callId = firstStringOf(block, ['callId', 'id', 'toolCallId']);
    if (item.callId.length > 0) {
      item.id = `ev-call-${item.callId}`;
    }
    item.toolState = ToolState.RUNNING;
    out.push(item);
  }
  return out;
}

function isToolCallBlock(type: string): boolean {
  return type === 'tool-call' || type === 'tool_call' || type === 'tool-use' || type === 'tool_use';
}

/** 依次尝试多个字段名，返回第一个非空字符串（上游字段名不统一，这是实测的应对） */
function firstStringOf(container: Object, keys: string[]): string {
  for (let i = 0; i < keys.length; i++) {
    const value: string | undefined = getString(container, keys[i]);
    if (value !== undefined && value.length > 0) {
      return value;
    }
  }
  return '';
}

/**
 * 操作结果的**结构化回执**（E143 方案①的样板）。
 *
 * 【为什么不让中枢直接给字符串】中枢是纯 TS 模块、没有 UI 上下文 ⇒ 既拿不到资源、
 * 也不知道用户在用哪种语言。让中枢产出**码 + 参数**、由视图层本地化，是唯一
 * 不把 UI 依赖倒灌进状态层的做法（与"协议事实集中在 dshcompat、展示逻辑归视图"同一条纪律）。
 *
 * `code` 用点分命名（`workspace.deleted`），`params` 只放**数据**（名字、id、Host 给的原因），
 * 不放任何整句文案。视图层若遇到不认识的码，必须回落到"显示码本身 + 数据"，
 * 而不是显示空白——那会让人以为操作没发生。
 */
export interface ActionNotice {
  code: string;
  params: Record<string, string>;
}

/**
 * 构造回执（唯一的构造点）。
 *
 * 【为什么不是一个 `notice(code, {…})`】ArkTS 的 `arkts-no-untyped-obj-literals` 不允许
 * 把**无类型的对象字面量**当作参数传出去；而这里恰恰需要"键值对任意"的载荷。
 * 于是提供两个无字面量的构造器：不带参数的、以及带**单个键值**的
 * （需要两个以上键时连续调用 `put()` 追加即可）。
 */
export function notice(code: string): ActionNotice {
  const params: Record<string, string> = {};
  return { code: code, params: params };
}

/** 带一个键值参数的回执 */
export function noticeWith(code: string, key: string, value: string): ActionNotice {
  const n: ActionNotice = notice(code);
  n.params[key] = value;
  return n;
}

/** 追加一个键值参数（返回自身，便于链式书写） */
export function put(n: ActionNotice, key: string, value: string): ActionNotice {
  n.params[key] = value;
  return n;
}

/** 一组仍占用会话的活动对象（对齐 Host `SessionActivity`：turn / job / subagent / schedule 等家族） */
export interface ArchiveActivityGroup {
  kind: string;
  entries: string[];
}

/**
 * 归档尝试的结果（两段式确认用）。
 * status：`archived` 已归档；`active` Host 以 workspace/session-active 拒绝且列出活动；
 * `failed` 其它失败（reason 为可展示原因）。
 */
export interface ArchiveAttempt {
  status: string;
  archivedSessionIds: string[];
  activity: ArchiveActivityGroup[];
  reason: string;
}

/** 批量归档被拒时仍在运行的一个会话及其活动 */
export interface ArchiveActiveSession {
  sessionId: string;
  activity: ArchiveActivityGroup[];
}

/**
 * 归档整个工作区会话的尝试结果（`workspace/archiveAllSessions`）。
 * status：`archived` 已归档（newlyArchivedSessionIds 为本次新增，用于限定撤销范围）；
 * `active` 被 Host 以 workspace/sessions-active 整体拒绝（未写入任何一条）；
 * `failed` 其它失败。
 */
export interface ArchiveWorkspaceAttempt {
  status: string;
  archivedSessionIds: string[];
  newlyArchivedSessionIds: string[];
  activeSessions: ArchiveActiveSession[];
  reason: string;
}

/** 从 `{sessionId, activity}` 列表解析活动对象（批量归档被拒 details.sessions） */
function archiveActiveSessions(failure: RemoteFailure | undefined): ArchiveActiveSession[] {
  if (failure === undefined) { return []; }
  const parsed: Object | undefined = parseJson(failure.details);
  if (parsed === undefined) { return []; }
  const sessions: Object[] | undefined = getArray(parsed, 'sessions');
  if (sessions === undefined) { return []; }
  const out: ArchiveActiveSession[] = [];
  for (let i = 0; i < sessions.length; i++) {
    const row: Object = sessions[i];
    const sid: string = getString(row, 'sessionId') ?? '';
    const activity: ArchiveActivityGroup[] = archiveActivityGroupsOf(getRecord(row, 'activity'));
    if (sid.length > 0 && activity.length > 0) {
      out.push({ sessionId: sid, activity: activity });
    }
  }
  return out;
}

/** 从 workspace/session-active 的 details（JSON 字符串 `{sessionId, activity}`）提取活动清单 */
function archiveActivityGroups(failure: RemoteFailure | undefined): ArchiveActivityGroup[] {
  if (failure === undefined) { return []; }
  const parsed: Object | undefined = parseJson(failure.details);
  if (parsed === undefined) { return []; }
  return archiveActivityGroupsOf(getRecord(parsed, 'activity'));
}

function archiveActivityGroupsOf(activity: Object | undefined): ArchiveActivityGroup[] {
  if (activity === undefined) { return []; }
  const kind: string = getString(activity, 'kind') ?? '';
  if (kind.length === 0) { return []; }
  const entries: string[] = [];
  const items: Object[] | undefined = getArray(activity, 'items');
  if (items !== undefined) {
    for (let i = 0; i < items.length; i++) {
      const item: Object = items[i];
      const label: string = getString(item, 'label') ?? '';
      const id: string = getString(item, 'id') ?? '';
      const text: string = label.length > 0 ? label : id;
      if (text.length > 0) { entries.push(text); }
    }
  }
  return [{ kind: kind, entries: entries }];
}

/** 远端主机目录项（Host DirectoryEntry：绝对 path 由 Host 给出，客户端不拼接） */
export interface RemoteDirEntry {
  name: string;
  path: string;
  hidden: boolean;
}

/** 远端主机一层目录列表结果（对齐 Host DirectoryListing） */
export interface RemoteDirListing {
  ok: boolean;
  path: string;
  home: string;
  crumbs: RemoteDirEntry[];
  entries: RemoteDirEntry[];
  truncated: boolean;
  reason: string;
}

/** 远端新建目录/原生选择结果 */
export interface RemoteDirResult {
  status: string;
  path: string;
  reason: string;
}

/** 把 Host 目录项数组投影为强类型条目（保留 Host 给出的绝对路径） */
function projectDirectoryEntries(raw: Object[] | undefined): RemoteDirEntry[] {
  const out: RemoteDirEntry[] = [];
  if (raw === undefined) { return out; }
  for (let i = 0; i < raw.length; i++) {
    const item: Object = raw[i];
    const path: string = getString(item, 'path') ?? '';
    if (path.length === 0) { continue; }
    out.push({
      name: getString(item, 'name') ?? path,
      path: path,
      hidden: getBoolean(item, 'hidden') === true
    });
  }
  return out;
}

/** 工作区注册表的一行（E132：`workspace/follow` 投影） */
export interface WorkspaceRow {
  id: string;
  path: string;
  title: string;
  /** 该工作区记账的会话数（注册表给的是 sessionIds，这里只留数量供列表显示） */
  sessionCount: number;
  /** 该工作区的手动会话顺序（Host 记账顺序；顶部按置顶集合再排序） */
  sessionIds: string[];
}

/** 单个 `WorkspaceView` → 行；没有 id 就不造行（id 是删除/归档唯一的键） */
function projectWorkspaceRow(view: Object): WorkspaceRow | undefined {
  const id: string = getString(view, 'workspaceId') ?? '';
  if (id.length === 0) {
    return undefined;
  }
  const sessionIds: Object[] | undefined = getArray(view, 'sessionIds');
  const ids: string[] = [];
  if (sessionIds !== undefined) {
    for (let i = 0; i < sessionIds.length; i++) {
      if (typeof sessionIds[i] === 'string') {
        ids.push(sessionIds[i] as string);
      }
    }
  }
  return {
    id: id,
    path: getString(view, 'path') ?? '',
    title: getString(view, 'title') ?? '',
    sessionCount: sessionIds === undefined ? 0 : sessionIds.length,
    sessionIds: ids
  };
}

function projectWorkspaceRows(baseline: Object): WorkspaceRow[] {
  const items: Object[] | undefined = getArray(baseline, 'items');
  const out: WorkspaceRow[] = [];
  if (items === undefined) {
    return out;
  }
  for (let i = 0; i < items.length; i++) {
    const row: WorkspaceRow | undefined = projectWorkspaceRow(items[i]);
    if (row !== undefined) {
      out.push(row);
    }
  }
  return out;
}

/** 取字符串数组（缺字段一律空数组——"没有"与"没读到"在这里无需区分） */
/**
 * 按字面键取一个字段（`connection` 的取值工具只吃点分路径，
 * 而上游的键名可能含点 ⇒ pi-ai 的 `providers.<route>` 这类结构必须按字面键取）。
 */
function fieldOf(source: Object | undefined, key: string): Object | undefined {
  if (source === undefined || source === null || typeof source !== 'object' || Array.isArray(source)) {
    return undefined;
  }
  return (source as Record<string, Object>)[key];
}

function getStringArray(container: Object, key: string): string[] {
  const raw: Object[] | undefined = getArray(container, key);
  const out: string[] = [];
  if (raw === undefined) {
    return out;
  }
  for (let i = 0; i < raw.length; i++) {
    const one: Object = raw[i];
    if (typeof one === 'string') {
      out.push(one as string);
    }
  }
  return out;
}

/** 技能清单的一行（E135：`dsh-skill` 的 `SkillSummary` 摘出来的可显示字段） */
export interface SkillRow {
  name: string;
  description: string;
  whenToUse: string;
  provider: string;
}

/** .52 `skills/list` 的会话范围请求体（ArgsShape.REQUEST 参数契约）。 */
interface MobileSkillsRequest {
  sessionId: string;
}

/** .52 `session/projections` 的会话请求体（ArgsShape.REQUEST 参数契约）。 */
interface MobileProjectionsRequest {
  sessionId: string;
}

/** 手机按需技能目录短缓存窗口（毫秒）。 */
const MOBILE_SKILL_CACHE_MS: number = 15000;

/**
 * Agent 预设名单的一行（E159 真机确证）。
 *
 * 新版 Host 的随附预设可省略 name、trust，旧版继续沿用显式 trust。
 * 语义（用户纠正 + 官方文档）：预设 = **一个会话的 Agent 所运行的插件组装**（工具/提示词/能力）。
 * `trust === 'system'` 表示**随附预设**：保护原件，禁止删除。
 */
export interface AgentPresetRow {
  id: string;
  name: string;
  description: string;
  trust: string;
  broken: boolean;
  isDefault: boolean;
}

/** 是否随附（只读）预设 */
export function presetIsBundled(row: AgentPresetRow): boolean {
  return row.trust === 'system';
}

/**
 * 解析 `agentPresets/list` 的回复（E159 真机形状：`{presets:[…]}`）。
 *
 * 【为什么这里可以"直接认 presets 键"】与 skills 不同：**这个形状是真机探针实测到的**
 * （`args={}` → `{"presets":[…]}`，5 项），不是从类型定义推的。仍然容忍缺字段：
 * 没有 `id` 的行跳过（id 是后续 copy/delete 的键），其余字段缺就是空。
 */
function presetsFromReply(value: Object): AgentPresetRow[] | undefined {
  const raw: Object[] | undefined = getArray(value, 'presets');
  if (raw === undefined) {
    return undefined;
  }
  const out: AgentPresetRow[] = [];
  for (let i = 0; i < raw.length; i++) {
    const one: Object = raw[i];
    const id: string = getString(one, 'id') ?? '';
    if (id.length === 0) {
      continue;
    }
    // 对齐官方 preset-registry/display：同名但自行提供 name 的自定义预设不是内置项。
    const name: string | undefined = getString(one, 'name');
    const shipped: boolean = name === undefined &&
      (id === 'standard' || id === 'chat' || id === 'ptc' || id === 'minimal' || id === 'cordis');
    out.push({
      id: id,
      name: name ?? '',
      description: getString(one, 'description') ?? '',
      trust: getString(one, 'trust') ?? (shipped ? 'system' : ''),
      broken: getString(one, 'broken') !== undefined,
      isDefault: getBoolean(one, 'isDefault') === true
    });
  }
  return out;
}

/**
 * 手机端 `/` 技能建议的投影：只认 .52 `skills/list` 的 `{skills:[…]}`。
 * 宿主已按 isUserInvocable 过滤；这里仍防御性跳过显式禁用项，并保留
 * `modelInvocable:false`（上游明确它仍是用户可调用的 `/name` 技能）。失败形状返回 undefined。
 */
function mobileSkillsFromReply(value: Object): SkillRow[] | undefined {
  const raw: Object[] | undefined = getArray(value, 'skills');
  if (raw === undefined) {
    return undefined;
  }
  const out: SkillRow[] = [];
  const seen: Set<string> = new Set<string>();
  for (let i = 0; i < raw.length; i++) {
    const one: Object = raw[i];
    if (getBoolean(one, 'disabled') === true || getBoolean(one, 'enabled') === false
      || getBoolean(one, 'userInvocable') === false) {
      continue;
    }
    const name: string = (getString(one, 'name') ?? '').trim();
    if (name.length === 0 || seen.has(name)) {
      continue;
    }
    seen.add(name);
    out.push({
      name: name,
      description: getString(one, 'description') ?? '',
      whenToUse: getString(one, 'whenToUse') ?? '',
      provider: getString(one, 'provider') ?? ''
    });
  }
  return out;
}

/**
 * 从 `skills/list` 的回复里取技能数组（E135）。
 *
 * 【为什么容忍三种形状】类型定义只给了**单个摘要**的字段，没说列表挂在哪：
 * `{skills:[…]}` / `{items:[…]}` / 裸数组都可能。这里三种都试，
 * **都不中就返回 undefined**，由调用方如实记账（把真实键名打进旁路日志），
 * 而不是猜一个键名然后把它当成事实用一整个版本。
 */
function skillsFromReply(value: Object): SkillRow[] | undefined {
  let raw: Object[] | undefined = getArray(value, 'skills');
  if (raw === undefined) {
    raw = getArray(value, 'items');
  }
  if (raw === undefined && Array.isArray(value)) {
    raw = value as Object[];
  }
  if (raw === undefined) {
    return undefined;
  }
  const out: SkillRow[] = [];
  for (let i = 0; i < raw.length; i++) {
    const one: Object = raw[i];
    const name: string = getString(one, 'name') ?? '';
    if (name.length === 0) {
      continue;
    }
    out.push({
      name: name,
      description: getString(one, 'description') ?? '',
      whenToUse: getString(one, 'whenToUse') ?? '',
      provider: getString(one, 'provider') ?? ''
    });
  }
  return out;
}

/**
 * 从 `goals/get` 的回复里取目标文本（E242）。
 *
 * 形状未确证 ⇒ 依次尝试：`value` 是字符串；`goal` 是字符串；`goal` 是对象里的
 * `text`/`objective`/`title`/`description`；顶层直接带这些键。**都不中返回 undefined**，
 * 由调用方把真实顶层键记账——不猜键名（本会话已用这条纪律避过多次误判）。
 */
function goalTextFromReply(value: Object | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value === 'string') {
    return value as string;
  }
  const GOAL_TEXT_KEYS: string[] = ['text', 'objective', 'title', 'description', 'content'];
  const goal: Object | undefined = getRecord(value, 'goal');
  if (goal !== undefined) {
    const nested: string = firstStringOf(goal, GOAL_TEXT_KEYS);
    if (nested.length > 0) {
      return nested;
    }
    // goal 是对象但没有可读文本 ⇒ 仍算"读到了、只是为空"
    return '';
  }
  const direct: string = firstStringOf(value, GOAL_TEXT_KEYS);
  if (direct.length > 0) {
    return direct;
  }
  return undefined;
}

/* E242 备注：原本我还写了一个 firstStringOf，但**它已经存在**（构建报重复实现）——已删除并复用既有的那个。
   这正是本项目"先查再写"的纪律：新增辅助函数前先搜一遍，否则同一功能会有两份实现（本会话已因此返工数次）。 */

/**
 * 一条消息反馈（E253：官方 `ui-message-feedback`）。
 *
 * 字段按上游契约：`messageId` + `rating`（总体判断）+ `note?`（说明）+ `category?`（分类）。
 * 我们只存渲染需要的四个字符串，避免把上游类型整棵搬进来。
 */
/**
 * 反馈类别（契约 D2b §6.7 给出的取值域，7 个）。
 *
 * 【为什么把线上取值与界面文案放在一起】取值域是**契约事实**，文案是它的显示名；
 * 两者分开写必然漂移（加了一个取值，界面还显示旧的 6 个）。放在一处，改的时候一眼看到。
 */
export interface FeedbackCategory {
  /** 线上取值（发 `messageFeedback/put` 的 `category`） */
  id: string;
  /** 界面文案 */
  label: string;
}

export const FEEDBACK_CATEGORIES: FeedbackCategory[] = [
  { id: 'task-result', label: '任务结果' },
  { id: 'instruction-following', label: '指令遵循' },
  { id: 'product-interaction', label: '产品交互' },
  { id: 'service-stability', label: '服务稳定性' },
  { id: 'resource-cost', label: '资源消耗' },
  { id: 'security-privacy-permission', label: '安全隐私权限' },
  { id: 'other', label: '其他' }
];

export interface FeedbackRow {
  messageId: string;
  rating: string;
  note: string;
  category: string;
  /**
   * 乐观并发令牌（E254）。
   *
   * 上游 `MessageFeedbackItem.version` 的注释是 *"Equality-only token replaced by every material
   * create or update"*；写入时必须回传 `ifVersion`（值就是它，或 `null` 表示"要求原本不存在"）。
   * 空串 = 我们没拿到（只可能出现在"新建"场景）⇒ 调用方据此决定怎么带 `ifVersion`。
   */
  version: string;
}

interface FeedbackWriteRequest {
  sessionId: string;
  messageId: string;
  ifVersion: string | null;
  rating?: string;
  note?: string;
  category?: string;
}

function feedbackRow(value: Object | undefined): FeedbackRow | undefined {
  const messageId = getString(value, 'messageId');
  const rating = getString(value, 'rating');
  const version = getString(value, 'version');
  if (!messageId || !version || (rating !== 'positive' && rating !== 'negative')) { return undefined; }
  return {
    messageId: messageId, rating: rating, version: version,
    note: getString(value, 'note') ?? '', category: getString(value, 'category') ?? ''
  };
}

function feedbackFromReply(value: Object | undefined): FeedbackRow[] | undefined {
  const items = getArray(value, 'items');
  if (items === undefined) { return undefined; }
  const rows: FeedbackRow[] = [];
  const seen: Set<string> = new Set<string>();
  for (const item of items) {
    const row = feedbackRow(item);
    if (row === undefined || seen.has(row.messageId)) { return undefined; }
    seen.add(row.messageId);
    rows.push(row);
  }
  return rows;
}

interface PlanHistoryCall {
  turn: number;
  plan: SessionPlanEntry;
}

// 只从同页已配对的工具回执提取结论。跨页或无法确认时留空，不保存修改意见。
function matchPlanReview(calls: Map<string, PlanHistoryCall>, data: Object | undefined): void {
  const message = getRecord(data, 'message');
  const source = getRecord(message, 'source');
  const callId = getString(source, 'callId') ?? '';
  const call = calls.get(callId);
  if (!call || getNumber(data, 'turn') !== call.turn || getField(data, 'parentCallId') !== undefined ||
    getString(source, 'kind') !== 'tool' || getString(message, 'role') !== 'tool' ||
    (getField(message, 'toolCallId') !== undefined && getString(message, 'toolCallId') !== callId) ||
    (getField(data, 'callId') !== undefined && getString(data, 'callId') !== callId)) { return; }
  calls.delete(callId);
  const blocks = getArray(message, 'content');
  if (!blocks || blocks.length !== 1 || getString(blocks[0], 'type') !== 'text') { return; }
  const text = getString(blocks[0], 'text') ?? '';
  const failed = getBoolean(message, 'isError');
  if (failed === true && /^(?:Error: )?The user chose to keep planning;/.test(text)) {
    if (getField(data, 'error') !== undefined &&
      getString(getRecord(data, 'error'), 'code') !== 'PLAN_REVISION_REQUESTED') { return; }
    // 填写了修改意见与无意见继续规划分开记录；只认宿主两种标准回执。
    call.plan.review = text.includes('their feedback:') ? 'revision'
      : text.includes('revise the plan and present it again.') ? 'kept' : 'revision';
  } else if (failed === false && getField(data, 'error') === undefined) {
    if (text === 'Plan approved — plan mode exited; carry out the plan starting with your next step.') {
      call.plan.review = 'approved';
    } else if (text === 'The user dismissed the plan review to reply in their own words; plan mode remains active.') {
      call.plan.review = 'discussed';
    }
  }
}

export interface PlanFileReader {
  page: FilePreview;
  current: () => boolean;
  turn: (line: number) => Promise<FilePreview | undefined>;
  read: () => Promise<Uint8Array | undefined>;
  close: () => void;
}

/** 只读历史计划分页：单条已提交计划的元数据与完整 Markdown。 */
export interface SessionPlanEntry {
  review?: string;
  callId: string;
  title: string;
  markdown: string;
  seq: number;
  time: number;
}

/** 只读历史计划分页：当前页计划（从新到旧）与下一页游标。 */
export interface SessionPlanPage {
  plans: SessionPlanEntry[];
  throughSeq: number;
  beforeSeq: number;
  hasMore: boolean;
}

/** Only metadata crosses page requests. Events stay in the active reader. */
export interface TracePageCursor {
  through: number;
  before: number;
  more: boolean;
}

interface PlanPageReceipt {
  callId: string;
  turn: number;
  seq: number;
  review: string;
}

interface PlanPageToken {
  sessionId: string;
  host: number;
  hostId: string;
  owner: SessionActivity;
  conn: Connection;
  epoch: number;
  parentId: string;
  mode: string;
  throughSeq: number;
  beforeSeq: number;
  hasMore: boolean;
  receipts: PlanPageReceipt[];
}

// 仅保存严格校验后的回执枚举，复用 matchPlanReview 的形状与结论校验，不保留原始消息。
function planReviewReceipt(data: Object | undefined, seq: number): PlanPageReceipt | undefined {
  const message: Object | undefined = getRecord(data, 'message');
  const source: Object | undefined = getRecord(message, 'source');
  const callId: string | undefined = getString(source, 'callId');
  if (callId === undefined || callId.length === 0) {
    return undefined;
  }
  const turn: number | undefined = getNumber(data, 'turn');
  if (turn === undefined || !Number.isSafeInteger(turn) || turn <= 0) {
    return { callId: callId, turn: -1, seq: seq, review: '' };
  }
  const plan: SessionPlanEntry = { callId: callId, title: '', markdown: '', seq: seq, time: 0 };
  const probe: Map<string, PlanHistoryCall> = new Map<string, PlanHistoryCall>();
  probe.set(callId, { turn: turn, plan: plan });
  matchPlanReview(probe, data);
  return {
    callId: callId,
    turn: turn,
    seq: seq,
    review: probe.has(callId) ? '' : (plan.review ?? '')
  };
}

/** .52 `submittedPlan()` 的已校验投影，仅在拿到事件时解析一次。 */
interface SubmittedPlanView {
  callId: string;
  title: string;
  markdown: string;
}

/**
 * 按 .52 `dsh-client-ui-plan` 的 submittedPlan 契约读取 `exit_plan_mode` 计划。
 * 原生调用参数是 JSON 字符串；两个 PTC 事件参数已是对象并使用 subCallId。
 * 其余事件、非计划工具及畸形参数一律返回 undefined。
 */
function submittedPlanOf(eventType: string, data: Object | undefined): SubmittedPlanView | undefined {
  if (eventType !== 'tool/call' && eventType !== 'tool/ptc-dispatch-start'
    && eventType !== 'tool/ptc-dispatch') {
    return undefined;
  }
  if (data === undefined || getString(data, 'name') !== 'exit_plan_mode') {
    return undefined;
  }
  const callId: string | undefined = eventType === 'tool/call'
    ? getString(data, 'callId') : getString(data, 'subCallId');
  if (callId === undefined || callId.length === 0) {
    return undefined;
  }
  let args: Object | undefined = undefined;
  if (eventType === 'tool/call') {
    const raw: string | undefined = getString(data, 'arguments');
    if (raw === undefined) {
      return undefined;
    }
    args = parseJson(raw);
  } else {
    const rawArgs: Object | undefined = getField(data, 'arguments');
    if (rawArgs === undefined || rawArgs === null || typeof rawArgs !== 'object'
      || Array.isArray(rawArgs)) {
      return undefined;
    }
    args = rawArgs;
  }
  if (args === undefined || args === null || typeof args !== 'object' || Array.isArray(args)) {
    return undefined;
  }
  const markdown: string | undefined = getString(args, 'plan');
  if (markdown === undefined) {
    return undefined;
  }
  const match: RegExpExecArray | null = /^#\s+(\S[^\r\n]*)/.exec(markdown.trim());
  if (match === null) {
    return undefined;
  }
  return { callId: callId, title: match[1], markdown: markdown };
}

function providerFailureKind(error: Object | undefined): string {
  // A provider message can contain request headers, identifiers and local paths.
  // Preserve only the user-facing category, never the provider's raw error.
  const code = getString(error, 'code') ?? '';
  const status = getNumber(error, 'status') ?? 0;
  const message = (getString(error, 'message') ?? '').slice(0, 512);
  if (code === 'ACCOUNT_SIGNED_OUT') {
    return 'signedOut';
  } else if (code === 'ACCOUNT_SIGN_IN_REQUIRED') {
    return 'signIn';
  } else if (code === 'INTERRUPTED') {
    return 'interrupted';
  } else if (code === 'QUOTA' || code === 'ACCOUNT_QUOTA' || status === 402) {
    return 'quota';
  } else if (code === 'RATE_LIMIT' || status === 429) {
    return 'rate';
  } else if (code === 'NETWORK' || code === 'TRANSPORT' || code === 'TIMEOUT' || status === 408) {
    return 'network';
  } else if (code === 'SERVER' || (status >= 500 && status < 600)) {
    return 'service';
  } else if (/insufficient (?:ai )?(?:credits|quota|balance)|quota exhausted|额度(?:已用尽|不足)|余额不足/i.test(message)) {
    // This is the provider's refusal for one request, not a balance lookup.
    return 'quota';
  } else if ((status === 403 || code === 'AUTH') &&
    /^\s*(?:new session )?request rate exceeded(?:[.!\s]|$)/i.test(message)) {
    // Some providers wrap explicit new-session throttling in a generic AUTH error.
    return 'rate';
  } else if (code === 'AUTH' || status === 401 || status === 403) {
    return 'auth';
  } else if (code === 'EMPTY_RESPONSE') {
    return 'empty';
  } else if (code === 'INVALID_TOOL_ARGUMENTS') {
    return 'toolArgs';
  } else if (code === 'STREAM_CLOSED') {
    return 'stream';
  } else {
    return 'other';
  }
}

/** 严格校验 `subagent/catalog` 的 childId：仅接受受限 ASCII 标识，拒绝空白、控制、路径分隔与不可见字符。 */
function validSubagentChildId(value: string | undefined): boolean {
  return value !== undefined && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,511}$/.test(value);
}

/** 仅保留可显示的路径。实际定位时仍由调用方独立校验所属工作区。 */
function cardPathValid(path: string, absolute: boolean): boolean {
  if (!path || path.length > 4096 || path.trim() !== path ||
    /[\x00-\x1f\x7f-\x9f\u061c\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/.test(path)) { return false; }
  const drive = /^[a-z]:[\\/]/i.test(path);
  const normalized = path.replace(/\\/g, '/');
  if (absolute && !path.startsWith('/') && !drive) { return false; }
  if (normalized.includes('//') || /(^|\/)\.\.(\/|$)/.test(normalized) ||
    (absolute && /(^|\/)\.(\/|$)/.test(normalized))) { return false; }
  return !(drive ? normalized.slice(2) : normalized).includes(':');
}

/** .52 read / grep / glob 的白名单投影。限制行数和字符串总量，不序列化整份 meta 或保留未知子树。 */
function fileCardMeta(meta: Object): Object | undefined {
  const shape = getField(meta, 'shape');
  let budget = 65536;
  if (shape === undefined) {
    const path = getString(meta, 'path') ?? '';
    const offset = getNumber(meta, 'offset') ?? 0;
    const totalLines = getNumber(meta, 'totalLines') ?? -1;
    const lines = getArray(meta, 'lines');
    const lang = getString(meta, 'lang');
    if (!cardPathValid(path, false) || !Number.isSafeInteger(offset) || offset < 1 ||
      !Number.isSafeInteger(totalLines) || totalLines < 0 || !lines || lines.length > 2000 ||
      (getField(meta, 'lang') !== undefined && (!lang || lang.length > 64)) ||
      getBoolean(meta, 'truncated') === true) { return undefined; }
    const rows: Record<string, Object>[] = [];
    let previous = offset - 1;
    for (const line of lines) {
      const lineNo = getNumber(line, 'number') ?? 0;
      const text = getString(line, 'text');
      if (!Number.isSafeInteger(lineNo) || lineNo <= previous || lineNo > totalLines ||
        text === undefined || text.length > 2048 || text.length > budget || /[\r\n\x00]/.test(text)) { return undefined; }
      rows.push({ 'number': lineNo, 'text': text });
      previous = lineNo;
      budget -= text.length;
    }
    const result: Record<string, Object> = { 'path': path, 'offset': offset, 'lines': rows, 'totalLines': totalLines };
    if (lang !== undefined) { result['lang'] = lang; }
    return result;
  }
  const total = getNumber(meta, 'total') ?? -1;
  const truncated = getBoolean(meta, 'truncated');
  if (!Number.isSafeInteger(total) || total < 0 || truncated === undefined) { return undefined; }
  if (shape === 'paths') {
    const paths = getArray(meta, 'paths');
    if (!paths || paths.length > 100 || paths.length > total || (!truncated && paths.length !== total)) {
      return undefined;
    }
    if (!isStringArray(paths)) { return undefined; }
    const names = toStringArray(paths);
    for (const path of names) {
      if (!cardPathValid(path, false) || path.length > budget) { return undefined; }
      budget -= path.length;
    }
    const result: Record<string, Object> = { 'shape': shape, 'paths': names, 'total': total, 'truncated': truncated };
    return result;
  }
  const files = getArray(meta, 'files');
  if (shape !== 'matches' || !files || files.length > 250) { return undefined; }
  const groups: Record<string, Object>[] = [];
  let count = 0;
  for (const file of files) {
    const path = getString(file, 'path') ?? '';
    const matches = getArray(file, 'matches');
    if (!cardPathValid(path, false) || path.length > budget || !matches || !matches.length ||
      count + matches.length > 250) { return undefined; }
    budget -= path.length;
    count += matches.length;
    const rows: Record<string, Object>[] = [];
    for (const match of matches) {
      const lineNumber = getNumber(match, 'lineNumber') ?? 0;
      // grep splits on LF. CRLF files retain one trailing CR in match metadata only.
      const rawLine = getString(match, 'line');
      const line = rawLine !== undefined && rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
      if (!Number.isSafeInteger(lineNumber) || lineNumber < 1 || line === undefined ||
        line.length > 2048 || line.length > budget || /[\r\n\x00]/.test(line)) { return undefined; }
      budget -= line.length;
      rows.push({ 'lineNumber': lineNumber, 'line': line });
    }
    groups.push({ 'path': path, 'matches': rows });
  }
  if (count > total || (!truncated && count !== total)) { return undefined; }
  const result: Record<string, Object> = { 'shape': shape, 'files': groups, 'total': total, 'truncated': truncated };
  return result;
}

export function projectWireRecord(record: Object): TrajectoryItem | undefined {
  const type: string = getString(record, 'type') ?? '';
  if (type !== 'event') {
    return undefined;
  }
  const event: Object | undefined = getRecord(record, 'event');
  if (event === undefined) {
    return undefined;
  }
  const eventType: string = getString(event, 'type') ?? '';
  const seq: number = getNumber(event, 'seq') ?? 0;
  const time: number = getNumber(event, 'time') ?? 0;
  const data: Object | undefined = getRecord(event, 'data');
  const shape: SessionEventShape | undefined = eventShapeOf(eventType);

  // Keep log-only command records out of turn accounting. Match by commandId, never by adjacency.
  if (eventType === 'command/run' || eventType === 'command/done') {
    const id = getString(data, 'commandId') ?? '';
    if (!Number.isSafeInteger(seq) || seq < 1 || !id || id.length > 256 || /[\s\x00-\x1F\x7F]/.test(id)) {
      return undefined;
    }
    const row = makeItem('ev-command-' + id, TrajectoryKind.MESSAGE, time);
    row.speaker = Speaker.SYSTEM;
    row.internal = true;
    if (eventType === 'command/run') {
      const name = getString(data, 'name') ?? '';
      if (getString(getRecord(data, 'source'), 'kind') !== 'user' || !name || name.length > 128 ||
        /[\s/\x00-\x1F\x7F]/.test(name)) { return undefined; }
      row.commandName = name;
      if (name === 'goal') { row.goalInput = '/goal' + (getString(data, 'args') ?? '').trimEnd(); }
    } else {
      const kind = getString(data, 'kind');
      if (kind !== 'success' && kind !== 'error') { return undefined; }
      row.commandState = kind;
      row.commandResult = getString(data, 'text') ?? '';
    }
    return row;
  }

  if (eventType === 'llm/retry' || eventType === 'llm/retry-started') {
    const chain = getString(data, 'retryId') ?? '';
    const turn = getNumber(data, 'turn') ?? -1;
    const step = getNumber(data, 'step') ?? -1;
    const attempt = getNumber(data, 'retry') ?? 0;
    if (!chain.trim() || chain.length > 256 || !Number.isSafeInteger(seq) || seq < 1 ||
      !Number.isSafeInteger(turn) || turn < 1 || !Number.isSafeInteger(step) || step < 0 ||
      !Number.isSafeInteger(attempt) || attempt < 1) { return undefined; }
    const started = eventType === 'llm/retry-started';
    const mode = getString(data, 'mode');
    const maximum = started || mode === 'always' ? 0 : getNumber(data, 'maxRetries') ?? 0;
    const delay = started ? 0 : getNumber(data, 'delayMs') ?? -1;
    const cause = getRecord(data, 'failure');
    if (!started && (!cause || !Number.isFinite(delay) || delay < 0 || delay > 2147483647 ||
      (mode !== 'always' && (mode !== 'normal' || !Number.isSafeInteger(maximum) || maximum < attempt)))) {
      return undefined;
    }
    const retry = makeItem('ev-' + seq, TrajectoryKind.MESSAGE, time);
    retry.speaker = Speaker.SYSTEM;
    retry.internal = true;
    retry.modelRetry = { chain, turn, step, seq, attempt, maximum, delay,
      cause: started ? '' : providerFailureKind(cause), started };
    return retry;
  }

  // Keep only the explicit user-cancel boundary. A host restart, a failed
  // request and a model-authored string must never masquerade as a user stop.
  if (eventType === 'turn/end' && Number.isSafeInteger(seq) && seq > 0) {
    const reason = getRecord(data, 'reason');
    if (getString(reason, 'kind') === 'max-tokens') {
      const limited = makeItem('ev-' + seq, TrajectoryKind.MESSAGE, time);
      limited.speaker = Speaker.SYSTEM;
      limited.internal = true;
      limited.outputLimited = true;
      return limited;
    }
    if (getString(reason, 'kind') === 'interrupted') {
      const interrupted = makeItem('ev-' + seq, TrajectoryKind.MESSAGE, time);
      interrupted.speaker = Speaker.SYSTEM;
      interrupted.internal = true;
      interrupted.turnFailure = 'interrupted';
      return interrupted;
    }
    if (getString(reason, 'kind') === 'error') {
      const failure = makeItem('ev-' + seq, TrajectoryKind.MESSAGE, time);
      failure.speaker = Speaker.SYSTEM;
      failure.internal = true;
      failure.turnFailure = providerFailureKind(getRecord(reason, 'error'));
      return failure;
    }
    if (getString(reason, 'kind') === 'aborted' && getString(getRecord(reason, 'reason'), 'kind') === 'user') {
      const stopped = makeItem('ev-' + seq, TrajectoryKind.MESSAGE, time);
      stopped.speaker = Speaker.SYSTEM;
      stopped.internal = true;
      stopped.stoppedByUser = true;
      return stopped;
    }
  }

  // .52 tool-workflow 四事件由 projectHistory / follow 专用折叠处理，缺 start 不产生条目。
  if (eventType === 'tool-workflow/run-start' || eventType === 'tool-workflow/agent-start' ||
    eventType === 'tool-workflow/agent-end' || eventType === 'tool-workflow/run-end') {
    return undefined;
  }

  // .52 session-reference 注入仅按结构化 source 隐藏；绝不投影注入正文、原始消息 id、附件或工具。
  if (isUserAuthoredEvent(eventType)) {
    const recallSource: Object | undefined = getRecord(data, 'source');
    if (recallSource !== undefined && getString(recallSource, 'kind') === 'session-reference') {
      const recallItem: TrajectoryItem = makeItem(`ev-${seq}`, TrajectoryKind.MESSAGE, time);
      recallItem.speaker = Speaker.USER;
      recallItem.internal = true;
      recallItem.body = '';
      const labels: string[] = [];
      if (getString(recallSource, 'form') === 'recall' && getNumber(recallSource, 'version') === 1) {
        const references: Object[] | undefined = getArray(recallSource, 'references');
        if (references !== undefined) {
          let total: number = 0;
          for (let i = 0; i < references.length && i < 256 && labels.length < 64; i++) {
            const label: string | undefined = getString(references[i], 'label');
            if (label === undefined || label.length === 0 || label.length > 256 ||
              total + label.length > 4096) {
              continue;
            }
            let duplicate: boolean = false;
            for (let j = 0; j < labels.length; j++) {
              if (labels[j] === label) {
                duplicate = true;
                break;
              }
            }
            if (!duplicate) {
              total += label.length;
              labels.push(label);
            }
          }
          // .52 RecallBody: 所有引用的完整性与计数必须全部合法，任一缺失畸形则不显示统计。
          if (references.length > 0 && references.length <= 64) {
            const stats: SessionRecallStat[] = [];
            let statsValid: boolean = true;
            let statChars: number = 0;
            for (let i = 0; i < references.length; i++) {
              const reference: Object = references[i];
              if (!isRecord(reference)) {
                statsValid = false;
                break;
              }
              const label: string | undefined = getString(reference, 'label');
              const retained: number | undefined = getNumber(reference, 'retainedMessages');
              const omitted: number | undefined = getNumber(reference, 'omittedMessages');
              const truncated: boolean | undefined = getBoolean(reference, 'truncated');
              if (label === undefined || label.length === 0 || label.length > 256 ||
                statChars + label.length > 4096 ||
                retained === undefined || !Number.isSafeInteger(retained) || retained < 0 ||
                omitted === undefined || !Number.isSafeInteger(omitted) || omitted < 0 ||
                truncated === undefined) {
                statsValid = false;
                break;
              }
              statChars += label.length;
              stats.push({
                label: label,
                retained: retained,
                omitted: omitted,
                truncated: truncated
              });
            }
            if (statsValid) {
              recallItem.sessionRecallStats = stats;
            }
          }
        }
      }
      recallItem.sessionRecallLabels = labels;
      return recallItem;
    }
  }

  // .52 上下文压缩：仅真实事务事件与替换型 compact-checkpoint 参与；摘要永不进入正文。
  if (eventType === 'compaction/start' || eventType === 'compaction/summary' || eventType === 'compaction/end') {
    if (eventType === 'compaction/summary' || data === undefined || !Number.isSafeInteger(seq) || seq < 0) {
      return undefined;
    }
    const rawId: string | undefined = getString(data, 'compactionId');
    if (rawId === undefined || rawId.length === 0 || rawId.length > 256 ||
      /[\s\u0000-\u001f\u007f-\u009f]/.test(rawId)) {
      return undefined;
    }
    let sourceCommandId: string = '';
    const commandField: Object | undefined = getField(data, 'sourceCommandId');
    if (commandField !== undefined) {
      const command: string | undefined = getString(data, 'sourceCommandId');
      if (command === undefined || command.length === 0 || command.length > 256 ||
        /[\s\u0000-\u001f\u007f-\u009f]/.test(command)) {
        return undefined;
      }
      sourceCommandId = command;
    }
    const compactionItemId: string = 'ev-compaction-' + sourceCommandId.length + ':' + sourceCommandId + ':' + rawId;
    const compactionItem: TrajectoryItem = makeItem(compactionItemId, TrajectoryKind.COMPACTION, time);
    compactionItem.internal = true;
    compactionItem.body = '';
    compactionItem.compaction = {
      id: rawId,
      status: eventType === 'compaction/start' ? 'running' : 'failed',
      manual: sourceCommandId.length > 0,
      itemCount: -1,
      tokenCount: -1,
      summarySeq: -1
    };
    return compactionItem;
  }
  if (eventType === 'user/message') {
    const compactSource: Object | undefined = getRecord(data, 'source');
    if (compactSource !== undefined && getString(compactSource, 'kind') === 'compact-checkpoint') {
      const surface: Object | undefined = getField(event, 'surfaceOp');
      let replacement: boolean = false;
      if (surface !== undefined) {
        const surfaceText: string | undefined = getString(event, 'surfaceOp');
        replacement = surfaceText !== undefined ? surfaceText !== 'append' : isRecord(surface);
      }
      if (!replacement || !Number.isSafeInteger(seq) || seq < 0) {
        return undefined;
      }
      const rawId: string | undefined = getString(compactSource, 'compactionId');
      if (rawId === undefined || rawId.length === 0 || rawId.length > 256 ||
        /[\s\u0000-\u001f\u007f-\u009f]/.test(rawId)) {
        return undefined;
      }
      let sourceCommandId: string = '';
      const commandField: Object | undefined = getField(compactSource, 'sourceCommandId');
      if (commandField !== undefined) {
        const command: string | undefined = getString(compactSource, 'sourceCommandId');
        if (command === undefined || command.length === 0 || command.length > 256 ||
          /[\s\u0000-\u001f\u007f-\u009f]/.test(command)) {
          return undefined;
        }
        sourceCommandId = command;
      }
      const checkpointId: string = 'ev-compaction-' + sourceCommandId.length + ':' + sourceCommandId + ':' + rawId;
      const checkpointItem: TrajectoryItem = makeItem(checkpointId, TrajectoryKind.COMPACTION, time);
      checkpointItem.internal = true;
      checkpointItem.body = '';
      checkpointItem.compaction = {
        id: rawId,
        status: 'complete',
        manual: sourceCommandId.length > 0,
        itemCount: -1,
        tokenCount: -1,
        summarySeq: -1
      };
      return checkpointItem;
    }
  }

  // .52 workspace/changes：独立只读改动记录，不进入普通交付物/工具字段，也不得伪造坐标。
  if (eventType === 'workspace/changes') {
    return projectTurnChangeEvent(seq, time, data);
  }

  // PTC 的 exit_plan_mode 子调用按 .52 submittedPlan 合并到 callId 对应的工具卡。
  if ((eventType === 'tool/ptc-dispatch-start' || eventType === 'tool/ptc-dispatch')
    && data !== undefined) {
    const plan: SubmittedPlanView | undefined = submittedPlanOf(eventType, data);
    if (plan !== undefined) {
      const ptc: TrajectoryItem = makeItem(`ev-call-${plan.callId}`, TrajectoryKind.TOOL, time);
      ptc.speaker = Speaker.ASSISTANT;
      ptc.internal = false;
      ptc.callId = plan.callId;
      ptc.toolName = 'exit_plan_mode';
      ptc.toolArgs = asText(getField(data, 'arguments'));
      const planTurn = getNumber(data, 'turn');
      if (planTurn !== undefined && Number.isSafeInteger(planTurn) && planTurn > 0) {
        ptc.artifactTurn = planTurn;
      }
      ptc.submittedPlanTitle = plan.title;
      ptc.submittedPlanMarkdown = plan.markdown;
      if (eventType === 'tool/ptc-dispatch-start') {
        ptc.toolState = ToolState.RUNNING;
      } else {
        const blocks: Object[] | undefined = getArray(data, 'content');
        ptc.toolOutput = blocks === undefined ? '' : textFromBlocks(blocks);
        if (getBoolean(data, 'isError') === true) {
          ptc.toolState = ToolState.FAILED;
          ptc.expanded = true;
        } else {
          ptc.toolState = ToolState.SUCCESS;
        }
      }
      return ptc;
    }
  }

  // PTC 的 ask_user_question 子调用按 .52 question-reply 契约投影到 subCallId 对应的工具卡。
  if ((eventType === 'tool/ptc-dispatch-start' || eventType === 'tool/ptc-dispatch')
    && data !== undefined && getString(data, 'name') === 'ask_user_question') {
    const subCallId: string | undefined = getString(data, 'subCallId');
    if (subCallId !== undefined && subCallId.length > 0) {
      const ptc: TrajectoryItem = makeItem(`ev-call-${subCallId}`, TrajectoryKind.TOOL, time);
      ptc.speaker = Speaker.ASSISTANT;
      ptc.internal = false;
      ptc.callId = subCallId;
      ptc.toolName = 'ask_user_question';
      ptc.toolArgs = asText(getField(data, 'arguments'));
      if (eventType === 'tool/ptc-dispatch-start') {
        ptc.toolState = ToolState.RUNNING;
      } else {
        const blocks: Object[] | undefined = getArray(data, 'content');
        ptc.toolOutput = blocks === undefined ? '' : textFromBlocks(blocks);
        if (getBoolean(data, 'isError') === true) {
          ptc.toolState = ToolState.FAILED;
          ptc.expanded = true;
        } else {
          ptc.toolState = ToolState.SUCCESS;
        }
      }
      applyQuestionEvent(ptc, eventType, event, data, seq);
      return ptc;
    }
  }

  // 审计类事件不进轨迹：它们没有用户可读内容，放进去只会淹没对话
  if (isAuditEventType(eventType)) {
    return undefined;
  }
  // 边界事件（轮次/步/标题…）驱动状态但不占行——一次对话会被它们刷屏
  if (shape !== undefined && !shape.standalone) {
    return undefined;
  }

  const family: EventFamily = classifyEventType(eventType);
  const kind: TrajectoryKind = familyKind(family);
  const item: TrajectoryItem = makeItem(`ev-${seq}`, kind, time);
  /*
   * 角色三分（E109）：用户 / 系统 / 助手。
   *
   * 以前只有"用户或助手"两分，于是 `system/message`（系统提示词）被标成**助手**，
   * 真机截图里就出现了一条"助手说：You are an AI agent powered by DeepSeek Harness…"。
   * 官方 web 不把系统上下文放进对话视图——这里标对角色，视图层才能在对话里隐去、
   * 在轨迹里可查。
   */
  item.speaker = isUserAuthoredEvent(eventType) ? Speaker.USER
    : (isSystemAuthoredEvent(eventType) ? Speaker.SYSTEM : Speaker.ASSISTANT);
  /*
   * P0-1：这一条**是不是用户可见的会话内容**，在拿到事件类型名的此刻一次性判定。
   *
   * 【为什么必须在这里判定，而不是在视图里】"内部事件"是**来源事实**（系统提示词、斜杠命令、
   * 上下文压缩、以及**未识别类型**——后者的正文是原始载荷 JSON），不是内容特征；
   * 靠正文文本或 speaker 去猜必然漏（`command/run` 与 `compaction/summary` 都戴着
   * "助手"的角色）。判定用 `dshcompat` 的结构化白名单，视图只读结论。
   */
  item.internal = !isConversationVisibleEvent(eventType);
  // 用户角色也承载 Host 向模型注入的模式通知，按结构区分，绝不按正文前缀过滤真实输入。
  if (item.speaker === Speaker.USER) {
    const source: Object | undefined = getRecord(data, 'source');
    const origin: string = getString(source, 'kind') ?? '';
    if (isUserAuthoredEvent(eventType) && origin === 'user') {
      item.humanPrompt = true;
      // session/prompt 的 requestId 原样保存在用户消息的 source.rpcId。
      const rpcId: string = getString(source, 'rpcId') ?? '';
      if (/^req-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(rpcId)) {
        item.promptRequestId = rpcId;
      }
    } else if (origin === 'runtime-context' || origin === 'skill-catalog' || origin === 'time-context') {
      item.hostContext = true;
    }
    // 迁移记录的系统上下文不一定有 XML 外壳，不能将它当成一次真实提问而拆开助手回复。
    if (isUserAuthoredEvent(eventType) && (item.hostContext || origin === 'compact-basic' ||
      origin === 'agent-instructions' || origin === 'ptc-mode' || origin.startsWith('plugin:'))) {
      item.internal = true;
    }
    if ((origin === 'tool-goal' || origin === 'plan-mode') && getString(source, 'form') === 'notice') {
      item.internal = true;
    } else if (origin === 'goal' && getString(source, 'goalId') && (getNumber(source, 'round') ?? 0) > 0) {
      item.internal = true;
    } else if (origin === 'skill-invocation') {
      // .52 dsh-skill 以 user/message + source.kind=skill-invocation 注入技能正文；
      // 仅按结构化来源隐藏，保留原始用户输入及手写同名 XML。
      item.internal = true;
    }
  }

  if (shape === undefined) {
    // 未识别类型：如实呈现原始载荷（不是猜测，也不丢弃）
    item.body = data === undefined ? '' : (JSON.stringify(data) ?? '');
    item.expanded = true;
    return item;
  }
  const assistantMessage: boolean = eventType === 'assistant/message';
  const text: ResolvedSlot = resolveSlot(data, shape, ContentSlot.CONTENT_BLOCKS);
  if (text.found) {
    // E107：按块类型拆分——思考进 `reasoning`（折叠块），正文进 `body`
    const source: Object | undefined = item.speaker === Speaker.USER ? getRecord(data, 'source') : undefined;
    const attribution: string = getString(source, 'kind') ?? '';
    const sender: string = getString(source, 'senderSessionId') ?? '';
    const form: string = getString(source, 'form') ?? '';
    if (attribution === 'tool-jobs' && form === 'notice') {
      item.relayKind = 'tool-jobs';
      item.progress = getString(source, 'summary') ?? '';
    }
    if (sender && ((attribution === 'agent-message' && form === 'relay')
      || (attribution === 'subagent-settled' && form === 'notice'))) {
      item.relayKind = attribution;
      item.relaySender = sender;
      item.relayReason = getString(source, 'stopReason') ?? '';
    }
    // 仅正式 assistant/message 投影 content 图片块，不影响 user、工具、内部或流式条目。
    const formalAssistant: boolean = assistantMessage &&
      item.kind === TrajectoryKind.MESSAGE && item.speaker === Speaker.ASSISTANT &&
      !item.internal && !item.streaming;
    const split: BlockText = splitBlocks(text.value, item.speaker === Speaker.USER, formalAssistant);
    item.reasoning = split.reasoning;
    item.body = split.body;
    // Trust only the host attribution. Keep the original text for clients and exports.
    if (eventType === 'user/message' && attribution === 'schedule' && !split.userAttachments) {
      item.relayKind = 'schedule';
    }
    if (item.relayKind && Array.isArray(text.value)) {
      // 仅对已验证的 .52 传话帧去掉已知包装块。保留附件、正文及未知格式。
      const blocks: Object[] = text.value;
      const first: string = getString(blocks[0], 'text') ?? '';
      const last: string = getString(blocks[blocks.length - 1], 'text') ?? '';
      let start: number = 0;
      let end: number = blocks.length;
      if (item.relayKind === 'agent-message') {
        if (/^Agent .+ sent a message: $/.test(first) && end > 1) { start = 1; }
        if (end - start > 1 && last.startsWith('Your final answer is delivered automatically if your parent is still online.')
          && last.endsWith('the completion notice omits your final answer; include the result and relevant evidence in that message.')) {
          end--;
        }
      } else if (first === getString(source, 'summary') && end > 1) {
        start = 1;
        if (end > 2 && getString(blocks[1], 'text') === 'Its closing message:') { start = 2; }
      }
      if (start > 0 || end < blocks.length) {
        item.body = splitBlocks(blocks.slice(start, end), true).body;
      }
    }
    if (split.userAttachments !== undefined) {
      item.userAttachments = split.userAttachments;
      item.userText = split.userText;
    }
    if (formalAssistant && split.assistantImages !== undefined) {
      item.assistantImages = split.assistantImages;
    }
  }
  const model: ResolvedSlot = resolveSlot(data, shape, ContentSlot.MODEL);
  if (assistantMessage && !item.internal && !item.streaming) {
    const replyTurn = getNumber(data, 'turn');
    if (replyTurn !== undefined && Number.isSafeInteger(replyTurn) && replyTurn > 0) {
      item.artifactTurn = replyTurn;
    }
  }
  if (assistantMessage && getString(event, 'surfaceOp') === 'append' &&
    !item.internal && !item.streaming && item.body.trim().length > 0) {
    const message = getRecord(data, 'message');
    const messageId = getString(message, 'id');
    if (messageId && (getArray(message, 'content')?.length ?? 0) > 0) {
      item.feedbackMessageId = messageId;
    }
  }
  if (model.found) {
    item.model = asText(model.value);
  }

  if (kind === TrajectoryKind.TOOL) {
    applyToolSlots(item, data, shape);
    // 用调用 id 作条目 id：`tool/call` 与 `tool/result` 因此落到同一张工具卡
    const callId: ResolvedSlot = resolveSlot(data, shape, ContentSlot.CALL_ID);
    if (callId.found) {
      item.callId = asText(callId.value);
      item.id = `ev-call-${item.callId}`;
    }
    if (eventType === 'tool/call') {
      if (data !== undefined) {
        const callTurn: number | undefined = getNumber(data, 'turn');
        if (callTurn !== undefined && Number.isSafeInteger(callTurn) && callTurn >= 1) {
          item.toolCallTurn = callTurn;
          const name = item.toolName;
          if ((name === 'grep' || name === 'glob' || name === 'read' ||
            name === 'job_list' || name === 'job_output' || name === 'job_kill' ||
            name === 'web_search' || name === 'web_fetch' ||
            name === 'user_terminal_list' || name === 'user_terminal_read' ||
            name === 'terminal_open' || name === 'terminal_list' || name === 'terminal_close' || name === 'terminal_signal' ||
            name === 'list_agents' || name === 'list_subagent_models' || name === 'wait_agent' ||
            name === 'interrupt_agent' || name === 'send_message' ||
            name === 'schedule_create' || name === 'schedule_view' || name === 'schedule_list' || name === 'schedule_edit' ||
            name === 'bash' || name === 'pwsh' || name === 'terminal_send' || name === 'terminal_read') &&
            item.toolDiffStatus !== 'nested' && getString(data, 'callId') === item.callId &&
            getString(data, 'arguments') === item.toolArgs && item.toolArgs.length <= 65536 &&
            isRecord(parseJson(item.toolArgs))) {
            item.cardCall = true;
          }
        }
      }
      const plan: SubmittedPlanView | undefined = submittedPlanOf(eventType, data);
      if (plan !== undefined) {
        item.artifactTurn = item.toolCallTurn;
        item.submittedPlanTitle = plan.title;
        item.submittedPlanMarkdown = plan.markdown;
      }
    }
    // 只认可顶层的结构化成功回执。文档定位与改动审阅还需分别匹配工具名和调用轮次。
    if (eventType === 'tool/result' && data !== undefined && Number.isSafeInteger(seq) && seq >= 1) {
      const resultTurn: number | undefined = getNumber(data, 'turn');
      const resultMessage: Object | undefined = getRecord(data, 'message');
      const resultSource: Object | undefined = getRecord(resultMessage, 'source');
      const resultMeta: Object | undefined = getRecord(data, 'meta');
      const resultContent: Object | undefined = getField(resultMessage, 'content');
      if (getString(resultSource, 'kind') === 'tool' && getString(resultSource, 'callId') === item.callId &&
        getString(resultMessage, 'role') === 'tool' && item.callId && getField(data, 'parentCallId') === undefined) {
        item.toolResultSeq = seq;
      }
      let contentStructured: boolean = false;
      if (Array.isArray(resultContent)) {
        const blocks: Object[] = resultContent;
        if (blocks.length > 0 && isRecord(blocks[0])) {
          const blockType: string = getString(blocks[0], 'type') ?? '';
          contentStructured = blockType === 'text' || blockType === 'tool-result';
        }
      }
      const success: boolean = resultTurn !== undefined && Number.isSafeInteger(resultTurn) && resultTurn >= 1 &&
        getField(data, 'parentCallId') === undefined && getField(data, 'error') === undefined &&
        resultMessage !== undefined && resultSource !== undefined &&
        getString(resultSource, 'kind') === 'tool' && contentStructured &&
        getBoolean(resultMessage, 'isError') === false &&
        item.callId.length > 0 && item.callId.length <= 256 &&
        getString(resultSource, 'callId') === item.callId &&
        item.toolState === ToolState.SUCCESS && item.toolDiffStatus !== 'nested';
      if (success && getString(resultMessage, 'role') === 'tool') {
        item.toolSuccessTurn = resultTurn;
        if ((getField(resultMessage, 'toolCallId') === undefined || getString(resultMessage, 'toolCallId') === item.callId) &&
          (getField(data, 'callId') === undefined || getString(data, 'callId') === item.callId) &&
          !/[\s\x00-\x1f\x7f]/.test(item.callId) && !item.toolImages && Array.isArray(resultContent) &&
          getBoolean(resultMeta, 'stopped') !== true && getBoolean(resultMeta, 'binary') !== true &&
          getBoolean(resultMeta, 'isBinary') !== true && getField(resultMeta, 'diffs') === undefined) {
          const blocks: Object[] = resultContent;
          const textOnly = blocks.length <= 64 && blocks.every((block: Object): boolean =>
            getString(block, 'type') === 'text' && getString(block, 'text') !== undefined &&
            getBoolean(block, 'isError') !== true);
          const singleText = textOnly && blocks.length === 1;
          const cwd = getString(resultMeta, 'cwd');
          const file = textOnly && resultMeta && (getField(resultMeta, 'shape') !== undefined ||
            getField(resultMeta, 'lines') !== undefined) ? fileCardMeta(resultMeta) : undefined;
          let web: Object | undefined = undefined;
          let webTool: string | undefined = undefined;
          if (textOnly && resultMeta !== undefined) {
            if (getField(resultMeta, 'sources') !== undefined) {
              const webTruncated = getBoolean(resultMeta, 'truncated');
              const rawSources = getArray(resultMeta, 'sources');
              const answerField = getField(resultMeta, 'answer');
              const answer = getString(resultMeta, 'answer');
              if (webTruncated !== undefined && rawSources !== undefined && rawSources.length <= 32 &&
                (answerField === undefined || answer !== undefined) &&
                (answer === undefined || answer.length <= 16384)) {
                let total = answer === undefined ? 0 : answer.length;
                if (total <= 65536) {
                  const rows: Record<string, Object>[] = [];
                  let webOk = true;
                  for (let wi = 0; wi < rawSources.length; wi++) {
                    const entry: Object = rawSources[wi];
                    const url = getString(entry, 'url');
                    const titleField = getField(entry, 'title');
                    const title = getString(entry, 'title');
                    const snippetField = getField(entry, 'snippet');
                    const snippet = getString(entry, 'snippet');
                    const publishedField = getField(entry, 'publishedAt');
                    const publishedAt = getString(entry, 'publishedAt');
                    if (!isRecord(entry) || url === undefined || url.length > 4096 ||
                      (titleField !== undefined && title === undefined) ||
                      (snippetField !== undefined && snippet === undefined) ||
                      (publishedField !== undefined && publishedAt === undefined)) {
                      webOk = false;
                      break;
                    }
                    const cost = url.length + (title === undefined ? 0 : title.length) +
                      (snippet === undefined ? 0 : snippet.length) +
                      (publishedAt === undefined ? 0 : publishedAt.length);
                    if (cost > 65536 - total) {
                      webOk = false;
                      break;
                    }
                    total += cost;
                    const row: Record<string, Object> = { 'url': url };
                    if (title !== undefined) { row['title'] = title; }
                    if (snippet !== undefined) { row['snippet'] = snippet; }
                    if (publishedAt !== undefined) { row['publishedAt'] = publishedAt; }
                    rows.push(row);
                  }
                  if (webOk) {
                    const projectedWeb: Record<string, Object> = { 'sources': rows, 'truncated': webTruncated };
                    if (answer !== undefined) { projectedWeb['answer'] = answer; }
                    web = projectedWeb;
                    webTool = 'web_search';
                  }
                }
              }
            } else if (getField(resultMeta, 'url') !== undefined || getField(resultMeta, 'statusCode') !== undefined) {
              const url = getString(resultMeta, 'url');
              const statusCode = getNumber(resultMeta, 'statusCode');
              const truncated = getBoolean(resultMeta, 'truncated');
              if (url !== undefined && url.length <= 4096 && statusCode !== undefined &&
                Number.isInteger(statusCode) && truncated !== undefined) {
                const projectedFetch: Record<string, Object> = { 'url': url, 'statusCode': statusCode, 'truncated': truncated };
                web = projectedFetch;
                webTool = 'web_fetch';
              }
            }
          }
          let terminalLinks: TerminalLink[] | undefined = undefined;
          if (singleText && resultMeta !== undefined && getField(resultMeta, 'dshmTerminalLinks') !== undefined) {
            terminalLinks = projectTerminalLinks(resultMeta);
          }
          if (singleText || file || web) {
            item.cardCandidate = { singleText: singleText, file: file,
              cwd: cwd && cardPathValid(cwd, true) ? cwd : undefined, web: web, webTool: webTool,
              terminalLinks: terminalLinks,
              terminalSend: singleText && resultMeta && getField(resultMeta, 'waitReason') !== undefined ?
                projectTerminalSend(resultMeta, getString(blocks[0], 'text') ?? '') : undefined };
          }
        }
      }
      if (success && resultTurn !== undefined && resultMeta !== undefined &&
        item.toolDiffStatus !== 'failed' && item.toolDiffStatus !== 'invalid' &&
        item.toolDiffStatus !== 'truncated' && item.toolDiffStatus !== 'binary' &&
        item.toolDiffStatus !== 'large' &&
        getBoolean(resultMeta, 'truncated') !== true && getBoolean(resultMeta, 'binary') !== true &&
        getBoolean(resultMeta, 'isBinary') !== true && getBoolean(resultMeta, 'stopped') !== true) {
        const operationField: Object | undefined = getField(resultMeta, 'operation');
        let operation: string = '';
        if (operationField === undefined) {
          operation = 'edit';
        } else {
          const operationText: string | undefined = getString(resultMeta, 'operation');
          if (operationText === 'create' || operationText === 'update') {
            operation = operationText;
          }
        }
        const rawDiffs: Object[] | undefined = getArray(resultMeta, 'diffs');
        const metaPath: string | undefined = getString(resultMeta, 'path');
        if (operation.length > 0 && rawDiffs !== undefined && metaPath !== undefined) {
          let pathOk: boolean = metaPath.length > 0 && metaPath.length <= 1024 && metaPath.trim() === metaPath &&
            (metaPath.startsWith('/') || /^[A-Za-z]:[\\/]/.test(metaPath)) &&
            !metaPath.startsWith('//') && !metaPath.startsWith('\\\\') &&
            !metaPath.endsWith('/') && !metaPath.endsWith('\\') &&
            !/[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/.test(metaPath);
          if (pathOk) {
            const lowerPath: string = metaPath.toLowerCase();
            if (lowerPath.includes('%2e') || lowerPath.includes('%2f') ||
              lowerPath.includes('%5c') || lowerPath.includes('%00')) {
              pathOk = false;
            }
          }
          if (pathOk) {
            const normalizedPath: string = metaPath.replace(/\\/g, '/');
            const pathParts: string[] = normalizedPath.split('/');
            for (let pi = 0; pi < pathParts.length; pi++) {
              const part: string = pathParts[pi];
              if (part === '..' || part === '.' ||
                (part.length === 0 && !(pi === 0 && normalizedPath.startsWith('/')))) {
                pathOk = false;
                break;
              }
            }
          }
          if (pathOk) {
            if (operation === 'create') {
              if (rawDiffs.length === 0 && item.toolDiffStatus === 'empty' && item.toolDiffs === undefined) {
                item.toolChangeCandidate = {
                  seq: seq,
                  turn: resultTurn,
                  callId: item.callId,
                  operation: 'create',
                  path: metaPath,
                  diffs: []
                };
              }
            } else {
              const validated: ToolDiff[] | undefined = item.toolDiffs;
              let diffsOk: boolean = item.toolDiffStatus === 'applied' && validated !== undefined &&
                validated.length > 0 && validated.length === rawDiffs.length;
              if (diffsOk && validated !== undefined) {
                for (let di = 0; di < validated.length; di++) {
                  if (validated[di].path !== metaPath) {
                    diffsOk = false;
                    break;
                  }
                }
                if (diffsOk) {
                  const copied: ToolDiff[] = [];
                  for (let di = 0; di < validated.length; di++) {
                    copied.push({
                      path: validated[di].path,
                      oldText: validated[di].oldText,
                      newText: validated[di].newText
                    });
                  }
                  item.toolChangeCandidate = {
                    seq: seq,
                    turn: resultTurn,
                    callId: item.callId,
                    operation: operation,
                    path: metaPath,
                    diffs: copied
                  };
                }
              }
            }
          }
        }
      }
    }
  } else if (kind === TrajectoryKind.SUBAGENT) {
    const label: ResolvedSlot = resolveSlot(data, shape, ContentSlot.SUBAGENT_LABEL);
    if (label.found) {
      item.title = asText(label.value);
    }
    item.subagentName = item.title;
    if (eventType === EVENT_SUBAGENT_CATALOG) {
      const childId: string | undefined = getString(data, 'childId');
      if (childId !== undefined && validSubagentChildId(childId)) {
        item.subagentChildId = childId;
      }
    }
  } else if (kind === TrajectoryKind.GOAL) {
    const goal = getRecord(data, 'goal');
    const started = getNumber(data, 'roundsStarted') ?? -1;
    const budget = getNumber(goal, 'maxGoalRounds') ?? 0;
    const operation = getString(data, 'operation') ?? '';
    if (goal && Number.isSafeInteger(started) && started >= 0 && Number.isSafeInteger(budget) &&
      budget > 0 && started <= budget && ['create', 'pause', 'resume', 'edit', 'block', 'complete'].includes(operation)) {
      const reason = getRecord(goal, 'blockedReason');
      item.goalOperation = operation;
      item.goalProgress = String(started) + '/' + String(budget);
      if (operation === 'block') {
        item.goalReason = getString(reason, 'code') === 'round-limit' && started === budget ?
          'round-limit' : getString(reason, 'message');
      }
    }
    if (operation === 'clear' && !goal && getString(getRecord(data, 'cleared'), 'id')) {
      item.goalOperation = 'clear';
    }
    const objective: ResolvedSlot = resolveSlot(data, shape, ContentSlot.GOAL_TITLE);
    if (objective.found) {
      item.title = asText(objective.value);
    }
    const phase: ResolvedSlot = resolveSlot(data, shape, ContentSlot.GOAL_PHASE);
    if (phase.found) {
      item.progress = asText(phase.value);
    }
  } else if (kind === TrajectoryKind.JOB) {
    applyTodoSlots(item, eventType, data, shape);
  } else if (kind === TrajectoryKind.DELIVERABLE) {
    if (eventType !== 'deliverables/presented' || !applyDeliverableSlots(item, data, shape)) {
      return undefined;
    }
  } else if (!text.found) {
    // 压缩摘要等「有正文但无 role」的事件：摘要就是正文
    const summary: ResolvedSlot = resolveSlot(data, shape, ContentSlot.SUMMARY);
    if (summary.found) {
      item.body = asText(summary.value);
    }
  }

  if (kind === TrajectoryKind.ERROR) {
    // 失败信号默认展开：D3 §4 要求失败必须可见，而不是等用户点开
    item.expanded = true;
    const retry: ResolvedSlot = resolveSlot(data, shape, ContentSlot.RETRY);
    if (retry.found) {
      item.title = `重试 ${asText(retry.value)}`;
    }
  }
  if (kind === TrajectoryKind.TOOL) {
    applyQuestionEvent(item, eventType, event, data, seq);
  }
  const lateReply: AnsweredQuestion[] | undefined = lateQuestionReply(eventType, event, data);
  if (lateReply !== undefined) {
    item.questionReply = lateReply;
    item.internal = false;
  }
  return item;
}

/**
 * 把投影结果并入列表：同 id 则合并，否则追加。
 *
 * 为什么不是简单 `push`：`tool/call` 与 `tool/result` 共享同一个条目 id
 * （由 `callId` 派生），而**只有 call 携带工具名**。若各占一行，
 * 用户看到的是「没有名字的工具卡 + 不知出处的输出」。
 * 合并策略与到达顺序无关（见 `mergeTrajectoryItem`）。
 */
/**
 * 快照里的最大 `seq`，用它的下一帧作为 continuity 基线。
 *
 * 为什么不在快照后把 lastSeq 归零：快照本身就带 `asOfSeq`，归零会把"快照已覆盖到的历史"
 * 当成"还没见过"，随后第一条实时事件看起来像断层，触发一次无意义的重新快照。
 * 取不到任何 seq 时返回 -1，表示"从下一帧开始接受任意正数"（首帧不做断层判断）。
 */
function maxSeqOfRecords(records: Object[] | undefined): number {
  if (records === undefined) {
    return -1;
  }
  let max: number = -1;
  for (let i = 0; i < records.length; i++) {
    const record: Object = records[i];
    const type: string = getString(record, 'type') ?? '';
    if (type !== 'event') {
      continue;
    }
    const event: Object | undefined = getRecord(record, 'event');
    if (event === undefined) {
      continue;
    }
    const seq: number = getNumber(event, 'seq') ?? -1;
    if (seq > max) {
      max = seq;
    }
  }
  return max;
}

/** 整页投影按 ID 合并工具调用和结果，避免为每一条记录反复扫描历史。 */
function projectHistory(records: Object[] | undefined,
  pendingWorkflow?: Map<string, WorkflowInfo>): TrajectoryItem[] {
  const items: TrajectoryItem[] = [];
  if (records === undefined) {
    return items;
  }
  const positions: Map<string, number> = new Map<string, number>();
  const summaries: Map<string, PendingCompactionSummary> = new Map<string, PendingCompactionSummary>();
  let workflowBoundary: number = -1;
  for (let i = 0; i < records.length; i++) {
    const recEvent: Object | undefined = getRecord(records[i], 'event');
    const recType: string = getString(recEvent, 'type') ?? '';
    if (recType === 'tool-workflow/run-start' || recType === 'tool-workflow/agent-start' ||
      recType === 'tool-workflow/agent-end' || recType === 'tool-workflow/run-end') {
      if (recEvent === undefined) {
        continue;
      }
      const wData: Object | undefined = getRecord(recEvent, 'data');
      const wPatch: WorkflowInfo | undefined = workflowEventInfo(recType, wData);
      if (wPatch === undefined) {
        continue;
      }
      const wId: string = workflowItemId(wPatch.id);
      const wTime: number = getNumber(recEvent, 'time') ?? 0;
      const at: number | undefined = positions.get(wId);
      let base: WorkflowInfo | undefined = at !== undefined ? items[at].workflow : undefined;
      if (at === undefined && pendingWorkflow !== undefined) {
        base = pendingWorkflow.get(wId);
      }
      const nextInfo: WorkflowInfo | undefined = applyWorkflowEvent(base, recType, wData);
      if (nextInfo === undefined) {
        continue;
      }
      if (recType === 'tool-workflow/run-start' && at === undefined) {
        const item: TrajectoryItem = makeItem(wId, TrajectoryKind.WORKFLOW, wTime);
        item.wireSeq = getNumber(recEvent, 'seq');
        item.speaker = Speaker.ASSISTANT;
        item.internal = false;
        item.workflow = nextInfo;
        positions.set(wId, items.length);
        items.push(item);
        if (pendingWorkflow !== undefined) {
          pendingWorkflow.delete(wId);
        }
      } else if (at !== undefined) {
        const incoming: TrajectoryItem = makeItem(wId, TrajectoryKind.WORKFLOW, items[at].at);
        incoming.speaker = Speaker.ASSISTANT;
        incoming.internal = false;
        incoming.workflow = nextInfo;
        items[at] = mergeTrajectoryItem(items[at], incoming);
      } else if (pendingWorkflow !== undefined) {
        pendingWorkflow.set(wId, nextInfo);
      }
      continue;
    }
    if (recType === 'compaction/summary') {
      const sData: Object | undefined = recEvent === undefined ? undefined : getRecord(recEvent, 'data');
      const sSeq: number = recEvent === undefined ? -1 : (getNumber(recEvent, 'seq') ?? -1);
      if (sData !== undefined && Number.isSafeInteger(sSeq) && sSeq >= 0) {
        const rawId: string | undefined = getString(sData, 'compactionId');
        let valid: boolean = rawId !== undefined && rawId.length > 0 && rawId.length <= 256 &&
          !/[\s\u0000-\u001f\u007f-\u009f]/.test(rawId);
        let sourceCommandId: string = '';
        if (valid) {
          const commandField: Object | undefined = getField(sData, 'sourceCommandId');
          if (commandField !== undefined) {
            const command: string | undefined = getString(sData, 'sourceCommandId');
            if (command === undefined || command.length === 0 || command.length > 256 ||
              /[\s\u0000-\u001f\u007f-\u009f]/.test(command)) {
              valid = false;
            } else {
              sourceCommandId = command;
            }
          }
        }
        if (valid && rawId !== undefined) {
          let itemCount: number = -1;
          const shadowed: Object[] | undefined = getArray(sData, 'shadowedSeqs');
          if (shadowed !== undefined) {
            let seqsOk: boolean = true;
            for (let k = 0; k < shadowed.length; k++) {
              const value: Object = shadowed[k];
              if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
                seqsOk = false;
                break;
              }
            }
            if (seqsOk) {
              itemCount = shadowed.length;
            }
          }
          let tokenCount: number = -1;
          const tokenRaw: number | undefined = getNumber(sData, 'shadowedTokenCount');
          if (tokenRaw !== undefined && Number.isSafeInteger(tokenRaw) && tokenRaw >= 0) {
            tokenCount = tokenRaw;
          }
          const itemKey: string = 'ev-compaction-' + sourceCommandId.length + ':' + sourceCommandId + ':' + rawId;
          const at: number | undefined = positions.get(itemKey);
          if (at !== undefined) {
            const info: CompactionInfo | undefined = items[at].compaction;
            if (info !== undefined) {
              if (itemCount >= 0) { info.itemCount = itemCount; }
              if (tokenCount >= 0) { info.tokenCount = tokenCount; }
              info.summarySeq = sSeq;
            }
          }
          summaries.set(itemKey, {
            itemId: itemKey,
            itemCount: itemCount,
            tokenCount: tokenCount,
            summarySeq: sSeq
          });
        }
      }
      continue;
    }
    if (recType === 'turn/end') {
      for (let k = 0; k < items.length; k++) {
        const info: CompactionInfo | undefined = items[k].compaction;
        if (info !== undefined && info.status === 'running') {
          info.status = 'interrupted';
        }
      }
      const wEndData: Object | undefined = recEvent === undefined ? undefined : getRecord(recEvent, 'data');
      const wReason: string = getString(getRecord(wEndData, 'reason'), 'kind') ?? '';
      const wEndTime: number | undefined = recEvent === undefined ? undefined : getNumber(recEvent, 'time');
      if (wReason === 'interrupted' || wReason === 'forked') {
        for (let k = 0; k < items.length; k++) {
          const wf: WorkflowInfo | undefined = items[k].workflow;
          if (wf !== undefined && wf.status === 'running' && items[k].at > workflowBoundary) {
            const incoming: TrajectoryItem = makeItem(items[k].id, TrajectoryKind.WORKFLOW, items[k].at);
            incoming.speaker = Speaker.ASSISTANT;
            incoming.internal = false;
            incoming.workflow = abandonWorkflow(wf);
            items[k] = mergeTrajectoryItem(items[k], incoming);
          }
        }
      }
      if (wEndTime !== undefined && Number.isFinite(wEndTime) && wEndTime > workflowBoundary) {
        workflowBoundary = wEndTime;
      }
    }
    const projected: TrajectoryItem[] = projectWireRecords(records[i]);
    for (let j = 0; j < projected.length; j++) {
      const item: TrajectoryItem = projected[j];
      const freshInfo: CompactionInfo | undefined = item.compaction;
      if (freshInfo !== undefined) {
        const patch: PendingCompactionSummary | undefined = summaries.get(item.id);
        if (patch !== undefined) {
          if (patch.itemCount >= 0) { freshInfo.itemCount = patch.itemCount; }
          if (patch.tokenCount >= 0) { freshInfo.tokenCount = patch.tokenCount; }
          freshInfo.summarySeq = patch.summarySeq;
        }
      }
      const at: number | undefined = positions.get(item.id);
      if (at === undefined) {
        positions.set(item.id, items.length);
        items.push(item);
      } else {
        const previousInfo: CompactionInfo | undefined = items[at].compaction;
        const mergedItem: TrajectoryItem = mergeTrajectoryItem(items[at], item);
        if (previousInfo !== undefined && freshInfo !== undefined &&
          previousInfo.status !== 'complete' && freshInfo.status === 'complete') {
          // 成功压缩节点与上游一致落在 checkpoint 事件位置，而非早期 start 锚点。
          items.splice(at, 1);
          for (let k = at; k < items.length; k++) {
            positions.set(items[k].id, k);
          }
          positions.set(mergedItem.id, items.length);
          items.push(mergedItem);
        } else {
          items[at] = mergedItem;
        }
      }
    }
  }
  return items;
}

/** 记录窗口只接受按序完整的持久事件，不能由投影后的可见行数推导游标。 */
function historyWindowOf(records: Object[], more: boolean): HubHistoryWindow | undefined {
  if (records.length === 0) { return undefined; }
  let first: number = -1;
  for (let i: number = 0; i < records.length; i++) {
    const record: Object = records[i];
    if (getString(record, 'type') !== 'event') { return undefined; }
    const event: Object | undefined = getRecord(record, 'event');
    if (event === undefined) { return undefined; }
    const seq: number = getNumber(event, 'seq') ?? -1;
    if (i === 0) { first = seq; }
    if (!Number.isSafeInteger(seq) || seq < 0 || seq !== first + i) { return undefined; }
  }
  return { first: first, last: first + records.length - 1, hasMore: more && first > 0, loading: false, failed: false };
}

/** 调用方已核验日志窗口相邻或重叠。跨页同一工具的调用/结果共享 ID，必须落在原调用位置。 */
function historyWithPrefix(older: TrajectoryItem[], live: TrajectoryItem[]): TrajectoryItem[] {
  if (older.length === 0) { return live; }
  if (live.length === 0) { return older; }
  const output: TrajectoryItem[] = older.slice();
  const positions: Map<string, number> = new Map<string, number>();
  for (let i: number = 0; i < older.length; i++) {
    positions.set(older[i].id, i);
  }
  for (const item of live) {
    const at: number | undefined = positions.get(item.id);
    if (at === undefined) {
      output.push(item);
    } else {
      const previous: TrajectoryItem = output[at];
      const previousInfo: CompactionInfo | undefined = previous.compaction;
      const incomingInfo: CompactionInfo | undefined = item.compaction;
      if (previousInfo !== undefined && incomingInfo !== undefined &&
        previousInfo.status !== 'complete' && incomingInfo.status === 'complete') {
        // 跨页到账的成功 checkpoint 落在 live 页中的 checkpoint 位置，同时保留旧页计数。
        const mergedItem: TrajectoryItem = mergeTrajectoryItem(previous, item);
        output.splice(at, 1);
        for (let k = at; k < output.length; k++) {
          positions.set(output[k].id, k);
        }
        output.push(mergedItem);
        positions.set(mergedItem.id, output.length - 1);
      } else {
        const mergeNeeded: boolean = item.callId !== undefined && item.callId.length > 0 ||
          item.compaction !== undefined || previous.compaction !== undefined ||
          item.subagentChildId !== undefined || previous.subagentChildId !== undefined ||
          item.workflow !== undefined || previous.workflow !== undefined ||
          item.sessionRecallLabels !== undefined || previous.sessionRecallLabels !== undefined ||
          item.sessionRecallStats !== undefined || previous.sessionRecallStats !== undefined ||
          item.todoSnapshot !== undefined || previous.todoSnapshot !== undefined ||
          item.humanPrompt === true || previous.humanPrompt === true;
        output[at] = mergeNeeded ? mergeTrajectoryItem(previous, item) : item;
      }
    }
  }
  return output;
}

function appendOrMerge(items: TrajectoryItem[], incoming: TrajectoryItem): TrajectoryItem {
  const at: number = indexOfItem(items, incoming.id);
  if (at < 0) {
    items.push(incoming);
    return incoming;
  }
  items[at] = mergeTrajectoryItem(items[at], incoming);
  return items[at];
}


/** 形状表里一个槽位的解析结果 */
interface ResolvedSlot {
  /** 是否命中了某条路径（命中但值为空串也算命中——空串是有效内容） */
  found: boolean;
  value: Object | undefined;
}

/**
 * 按形状表取一个槽位的值。
 *
 * 只走形状表给出的那**一条**路径。**不做任何类型转换、不做候选回退**：
 * 取到的可能是字符串、数组、对象，由调用方按槽位语义解释。
 * 路径取不到就如实「没取到」——静默回退到别的字段名比取不到更危险。
 */
function resolveSlot(data: Object | undefined, shape: SessionEventShape,
  slot: ContentSlot): ResolvedSlot {
  const binding: SlotBinding | undefined = slotBinding(shape, slot);
  if (binding === undefined || data === undefined) {
    return { found: false, value: undefined };
  }
  const value: Object | undefined = readPath(data, binding.path);
  if (value === undefined) {
    return { found: false, value: undefined };
  }
  return { found: true, value: value };
}

/** 按块类型拆开的文本（E107）：思考与正文分开，视图层才能分开展示 */
interface BlockText {
  reasoning: string;
  body: string;
  userText?: string;
  userAttachments?: MessageAttachment[];
  assistantImages?: MessageAttachment[];
}

/** 只接受显示名，兼容旧记录里的两种路径分隔符，不解码 URL 或附件内容。 */
function attachmentLeaf(raw: string): string {
  if (!raw || raw.length > 1024 || /(?:^|\s)(?:data|blob|https?|file|content|sha256):|base64,|%2f|%5c/i.test(raw)) {
    return '';
  }
  const start: number = Math.max(raw.lastIndexOf('/'), raw.lastIndexOf('\\')) + 1;
  const leaf: string = raw.substring(start).replace(/[\u0000-\u001F\u007F-\u009F\u2028-\u202E\u2066-\u2069]/g, '').trim();
  if (!leaf || leaf === '.' || leaf === '..' || /[:?#]/.test(leaf)
    || /^[A-Za-z0-9+_-]{48,}={0,2}$/.test(leaf)) {
    return '';
  }
  return leaf.length <= 120 ? leaf : leaf.substring(0, 119).replace(/[\uD800-\uDBFF]$/, '') + '…';
}

/** .52 已落盘的 file/image 块共用 attachment 引用，仅投影允许展示的字段。 */
function messageAttachment(kind: string, block: Object, allowDocument: boolean = true): MessageAttachment {
  const ref: Object | undefined = getRecord(block, 'attachment');
  const bytes: number = getNumber(ref, 'bytes') ?? -1;
  const mime: string = getString(ref, 'mediaType') ?? '';
  const summary: MessageAttachment = {
    kind: kind,
    name: attachmentLeaf(getString(ref, 'name') ?? ''),
    bytes: bytes >= 0 && Number.isSafeInteger(bytes) ? bytes : -1,
    mediaType: mime.length <= 128 &&
      /^(application|audio|font|image|message|model|multipart|text|video)\/[a-z0-9][a-z0-9.+_-]*$/i.test(mime) ? mime : ''
  };
  if (allowDocument && kind === 'file' && ref && summary.bytes > 0 && summary.bytes <= 16 * 1024 * 1024 &&
    summary.name === getString(ref, 'name') && isDocumentAttachment(summary.name)) {
    const storedId = getString(ref, 'attachmentId') ?? '';
    if (/^sha256:[a-f0-9]{64}$/.test(storedId)) {
      SESSION_DOCUMENT_REFS.set(summary, { hash: storedId.slice(7), name: summary.name, size: summary.bytes });
    }
  }
  if (kind !== 'image' || ref === undefined) { return summary; }
  const id: string | undefined = getString(ref, 'attachmentId');
  const width: number | undefined = getNumber(ref, 'width');
  const height: number | undefined = getNumber(ref, 'height');
  if (id === undefined || !/^sha256:[a-f0-9]{64}$/.test(id) ||
    (summary.mediaType !== 'image/png' && summary.mediaType !== 'image/jpeg' &&
      summary.mediaType !== 'image/webp' && summary.mediaType !== 'image/gif') ||
    summary.bytes < 1 || summary.bytes > 16 * 1024 * 1024 ||
    width === undefined || height === undefined || !Number.isSafeInteger(width) || !Number.isSafeInteger(height) ||
    width < 1 || height < 1) {
    return summary;
  }
  const stored: SessionImageRef = {
    attachmentId: id,
    mediaType: summary.mediaType,
    bytes: summary.bytes,
    width: width,
    height: height
  };
  if (summary.name.length > 0) { stored.name = summary.name; }
  const original: Object | undefined = getRecord(ref, 'originalDimensions');
  if (original !== undefined) {
    const ow: number | undefined = getNumber(original, 'width');
    const oh: number | undefined = getNumber(original, 'height');
    if (ow === undefined || oh === undefined || !Number.isSafeInteger(ow) || !Number.isSafeInteger(oh) ||
      ow < 1 || oh < 1) {
      return summary;
    }
    stored.originalDimensions = { width: ow, height: oh };
  }
  summary.previewable = true;
  summary.imageAspect = width / height;
  SESSION_IMAGE_REFS.set(summary, stored);
  return summary;
}

/**
 * 判断一个内容块是否为**思考**块。
 *
 * 上游用过的类型名不止一个（`reasoning` / `thinking` / `analysis`），所以按**集合**判断，
 * 而不是只认一个字符串——漏认的后果是思考又混回正文里，界面上看不出区别。
 */
function isReasoningBlock(type: string): boolean {
  return type === 'reasoning' || type === 'thinking' || type === 'analysis'
    || type === 'reasoning-text' || type === 'reasoning_text';
}

/**
 * `content` 块数组 → `{reasoning, body}`（E107）。
 *
 * 真机取证：助手消息常常是 `[{type:'reasoning',…},{type:'text',…}]`，早先的 `textFromBlocks`
 * 把它们**拼成一段**，于是界面上"思考"和"回答"糊在同一个气泡里（截图可见：先一段英文自述、
 * 再一句回答）。官方 web 把思考收进**折叠块**、正文单独成段；这里先把两者分开。
 */
function splitBlocks(value: Object | undefined, user: boolean = false,
  assistantMessage: boolean = false): BlockText {
  if (typeof value === 'string') {
    return { reasoning: '', body: value as string };
  }
  if (!Array.isArray(value)) {
    if (user && value !== undefined && (getString(value, 'type') === 'file' || getString(value, 'type') === 'image')) {
      const single: Object[] = [value];
      return splitBlocks(single, true);
    }
    return { reasoning: '', body: asText(value) };
  }
  const blocks: Object[] = value as Object[];
  const reasoning: string[] = [];
  const body: string[] = [];
  let attachments: MessageAttachment[] | undefined = undefined;
  let assistantImages: MessageAttachment[] | undefined = undefined;
  let userText: string[] | undefined = undefined;
  for (let i = 0; i < blocks.length; i++) {
    const block: Object = blocks[i];
    const blockType: string = getString(block, 'type') ?? '';
    if (user && (blockType === 'file' || blockType === 'image')) {
      if (attachments === undefined) {
        attachments = [];
        userText = body.slice();
      }
      const file: MessageAttachment = messageAttachment(blockType, block);
      attachments.push(file);
      // 旧视图只消费 body，按原顺序留下安全提示。结构化视图只画 userText 和附件。
      const icon: string = blockType === 'image' ? '🖼' : '📎';
      const label: string = file.name || file.mediaType;
      body.push(label.length > 0 ? icon + ' ' + label : icon);
      continue;
    }
    // 仅正规 assistant/message 的结构化 image 块投影为缩略图；校验失败仍保留 [image] 占位。
    if (!user && assistantMessage && blockType === 'image') {
      const projected: MessageAttachment = messageAttachment('image', block);
      if (projected.previewable === true) {
        if (assistantImages === undefined) {
          assistantImages = [];
        }
        assistantImages.push(projected);
        continue;
      }
    }
    if (isReasoningBlock(blockType)) {
      const text: string | undefined = getString(block, 'text');
      if (text !== undefined && text.length > 0) {
        reasoning.push(text);
      }
      continue;
    }
    // 工具调用块由 `toolItemsOfRecord` 单独出条目（工具卡），正文里不再留 `[tool-call]` 占位
    if (isToolCallBlock(blockType)) {
      continue;
    }
    // 工具结果块：正文在内层 content 里（实测）
    const nested: Object[] | undefined = getArray(block, 'content');
    if (nested !== undefined && blockType === 'tool-result') {
      const inner: string = textFromBlocks(nested);
      if (inner.length > 0) {
        body.push(inner);
        userText?.push(inner);
      }
      continue;
    }
    const text: string | undefined = getString(block, 'text');
    if (text !== undefined) {
      body.push(text);
      userText?.push(text);
      continue;
    }
    if (blockType.length > 0 && blockType !== 'text') {
      // 非文本块：显示类型占位，不猜内部结构
      body.push(`[${blockType}]`);
      userText?.push(`[${blockType}]`);
    }
  }
  const result: BlockText = { reasoning: reasoning.join('\n'), body: body.join('\n') };
  if (attachments !== undefined && userText !== undefined) {
    result.userAttachments = attachments;
    result.userText = userText.join('\n');
  }
  if (assistantImages !== undefined) {
    result.assistantImages = assistantImages;
  }
  return result;
}

/**
 * `content` 块数组 → 文本。
 *
 * 实测形状（D2 §8.7.7）：`array<{type:'text', text}>`。
 * 需要处理两种真实的嵌套：
 *   1. `tool/result` 的块是 `{type:'tool-result', content:[…]}`——正文在**内层** `content`；
 *   2. 非文本块的内部形状**仍未实测**，因此按块类型名占位，
 *      而不是猜它的字段名去渲染（猜错只会显示空白，且不报错）。
 * 若整段根本不是数组（旧版或异常），按字符串处理。
 */
function textFromBlocks(value: Object | undefined): string {
  if (typeof value === 'string') {
    return value as string;
  }
  if (!Array.isArray(value)) {
    return asText(value);
  }
  const blocks: Object[] = value as Object[];
  const parts: string[] = [];
  for (let i = 0; i < blocks.length; i++) {
    const block: Object = blocks[i];
    // 工具结果块：正文在内层 content 里（实测）
    const nested: Object[] | undefined = getArray(block, 'content');
    if (nested !== undefined && getString(block, 'type') === 'tool-result') {
      const inner: string = textFromBlocks(nested);
      if (inner.length > 0) {
        parts.push(inner);
      }
      continue;
    }
    const text: string | undefined = getString(block, 'text');
    if (text !== undefined) {
      parts.push(text);
      continue;
    }
    const blockType: string = getString(block, 'type') ?? '';
    if (blockType.length > 0 && blockType !== 'text') {
      // 非文本块：显示类型占位，不猜内部结构
      parts.push(`[${blockType}]`);
    }
  }
  return parts.join('\n');
}

/** 把任意 JSON 值渲染成一行可读文本（用于标题类槽位） */
function asText(value: Object | undefined): string {
  if (value === undefined) {
    return '';
  }
  if (typeof value === 'string') {
    return value as string;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return `${value}`;
  }
  return JSON.stringify(value) ?? '';
}

/** .52 根工具结果的 meta.diffs 是相互独立的片段。整组验证，不保存其余不透明元数据。 */
function projectToolDiffs(item: TrajectoryItem, meta: Object): void {
  const parts = getArray(meta, 'diffs');
  item.toolDiffStatus = 'invalid';
  if (getBoolean(meta, 'truncated') === true) { item.toolDiffStatus = 'truncated'; return; }
  if (getBoolean(meta, 'binary') === true || getBoolean(meta, 'isBinary') === true) {
    item.toolDiffStatus = 'binary';
    return;
  }
  if (parts === undefined) { return; }
  const stopped = getBoolean(meta, 'stopped');
  if (getField(meta, 'stopped') !== undefined && stopped === undefined) { return; }
  if (parts.length === 0) { item.toolDiffStatus = stopped ? 'stopped' : 'empty'; return; }
  // 历史分页时只保留有界字符串，展开卡片后再计算当前片段的行级差异。
  if (parts.length > 24) { item.toolDiffStatus = 'large'; return; }
  const diffs: ToolDiff[] = [];
  let length: number = 0;
  for (const part of parts) {
    if (getBoolean(part, 'truncated') === true) { item.toolDiffStatus = 'truncated'; return; }
    if (getBoolean(part, 'binary') === true || getBoolean(part, 'isBinary') === true) {
      item.toolDiffStatus = 'binary';
      return;
    }
    const path = getString(part, 'path');
    const before: string | null | undefined = getField(part, 'oldText') === null ? null : getString(part, 'oldText');
    const after = getString(part, 'newText');
    if (!path || path.length > 1024 || !path.trim() || /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/.test(path) ||
      before === undefined || after === undefined) { return; }
    length += path.length + (before?.length ?? 0) + after.length;
    if (length > 65536) { item.toolDiffStatus = 'large'; return; }
    if (after.includes('\u0000') || before?.includes('\u0000')) { item.toolDiffStatus = 'binary'; return; }
    diffs.push({ path: path, oldText: before, newText: after });
  }
  item.toolDiffs = diffs;
  item.toolDiffStatus = stopped ? 'partial' : 'applied';
}

/** 工具类事件的槽位填充（名称 / 参数 / 输出 / 配对 id） */
function applyToolSlots(item: TrajectoryItem, data: Object | undefined,
  shape: SessionEventShape): void {
  const name: ResolvedSlot = resolveSlot(data, shape, ContentSlot.TOOL_NAME);
  if (name.found) {
    item.toolName = asText(name.value);
  }
  const args: ResolvedSlot = resolveSlot(data, shape, ContentSlot.TOOL_ARGS);
  if (args.found) {
    // 实测：`arguments` 已是 JSON 编码后的**字符串**；直接显示，不要二次编码
    item.toolArgs = asText(args.value);
  }
  const output: ResolvedSlot = resolveSlot(data, shape, ContentSlot.TOOL_OUTPUT);
  if (output.found) {
    item.toolOutput = asText(output.value);
  } else {
    const blocks: ResolvedSlot = resolveSlot(data, shape, ContentSlot.CONTENT_BLOCKS);
    if (blocks.found) {
      item.toolOutput = textFromBlocks(blocks.value);
    }
  }
  const callId: ResolvedSlot = resolveSlot(data, shape, ContentSlot.CALL_ID);
  if (callId.found) {
    item.callId = asText(callId.value);
  }

  const resultFrame: boolean = slotBinding(shape, ContentSlot.TOOL_NAME) === undefined;
  if (item.toolState === ToolState.PENDING) {
    // 形状里有没有「工具名」绑定，决定这是调用帧还是结果帧——
    // 不去看工具名**字符串**是否为空：结果帧本来就不携带工具名（实测），
    // 用字符串判空会把每个结果都当成「还没开始的调用」。
    item.toolState = resultFrame ? ToolState.SUCCESS : ToolState.RUNNING;
  }
  if (getField(data, 'parentCallId') !== undefined) { item.toolDiffStatus = 'nested'; }
  if (!resultFrame) { return; }
  // .52 的 createToolResultMessage 把结果标志放在 message 上。普通 Error 没有
  // 顶层 error.info，只有旧格式才看内容块或错误标识。输出文本本身不能判定成败。
  const isError: boolean | undefined = getBoolean(getRecord(data, 'message'), 'isError');
  const errorCode: ResolvedSlot = resolveSlot(data, shape, ContentSlot.TOOL_ERROR_CODE);
  const errorName: ResolvedSlot = resolveSlot(data, shape, ContentSlot.TOOL_ERROR_NAME);
  if (isError === true || (isError === undefined &&
    (boolSlot(data, shape, ContentSlot.TOOL_IS_ERROR) === true || errorCode.found || errorName.found))) {
    // 用户明确拒绝后命令没有执行；不能与运行时失败或审批通道不可用混淆。
    item.toolState = errorCode.found && asText(errorCode.value) === 'SANDBOX_ESCALATION_REJECTED'
      ? ToolState.REJECTED : ToolState.FAILED;
    if (errorName.value === 'TerminalError' && typeof errorCode.value === 'string' &&
      /^[A-Z_]{1,48}$/.test(errorCode.value) && item.toolState === ToolState.FAILED) {
      item.terminalErrorCode = errorCode.value;
    }
    if (errorCode.value === 'ASK_ABORTED' && errorName.value === 'UserQuestionError') {
      item.questionAborted = true;
    }
    const label: string = errorName.found ? asText(errorName.value) : asText(errorCode.value);
    if (label.length > 0 && item.toolOutput.indexOf(label) < 0) {
      item.toolOutput = item.toolOutput.length === 0 ? label : `${item.toolOutput}\n[${label}]`;
    }
    // D3 §4：失败默认展开
    item.expanded = true;
  }
  if (item.toolState === ToolState.SUCCESS && getRecord(data, 'error') === undefined) {
    const blocksSlot: ResolvedSlot = resolveSlot(data, shape, ContentSlot.CONTENT_BLOCKS);
    if (blocksSlot.found && Array.isArray(blocksSlot.value)) {
      const rawBlocks: Object[] = blocksSlot.value;
      const images: MessageAttachment[] = [];
      for (let i = 0; i < rawBlocks.length; i++) {
        const block: Object = rawBlocks[i];
        const blockType: string = getString(block, 'type') ?? '';
        if (blockType === 'image') {
          images.push(messageAttachment('image', block));
        } else if (blockType === 'tool-result') {
          const nested: Object[] | undefined = getArray(block, 'content');
          if (nested !== undefined) {
            for (let j = 0; j < nested.length; j++) {
              const inner: Object = nested[j];
              if ((getString(inner, 'type') ?? '') === 'image') {
                images.push(messageAttachment('image', inner));
              }
            }
          }
        }
      }
      if (images.length > 0) { item.toolImages = images; }
    }
  }
  const meta = getRecord(data, 'meta');
  if (item.toolDiffStatus === 'nested' || meta === undefined || getField(meta, 'diffs') === undefined) { return; }
  const message = getRecord(data, 'message');
  const source = getRecord(message, 'source');
  if (item.toolState !== ToolState.SUCCESS || getRecord(data, 'error') !== undefined) {
    item.toolDiffStatus = 'failed';
  } else if (!item.callId || getString(source, 'callId') !== item.callId ||
    (getField(message, 'isError') !== undefined && isError === undefined)) {
    item.toolDiffStatus = 'invalid';
  } else {
    projectToolDiffs(item, meta);
  }
}

/** 读一个布尔槽位（值不是布尔时视为未取到） */
function boolSlot(data: Object | undefined, shape: SessionEventShape,
  slot: ContentSlot): boolean | undefined {
  const resolved: ResolvedSlot = resolveSlot(data, shape, slot);
  if (!resolved.found) {
    return undefined;
  }
  return typeof resolved.value === 'boolean' ? resolved.value as boolean : undefined;
}

const DELIVERABLE_PATH_LIMIT: number = 1024;
const DELIVERABLE_DESC_LIMIT: number = 4096;
const DELIVERABLE_FILE_LIMIT: number = 256;
const DELIVERABLE_CALL_LIMIT: number = 256;
const DELIVERABLE_UNSAFE_CHARS: RegExp =
  /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/;
const DELIVERABLE_DESC_UNSAFE: RegExp =
  /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/;

/** 严格校验交付路径：拒绝空白、控制/双向字符、穿越段、编码穿越、协议/UNC 与家目录。 */
function safeDeliverablePath(path: string): boolean {
  if (path.length === 0 || path.length > DELIVERABLE_PATH_LIMIT || path.trim() !== path) {
    return false;
  }
  if (DELIVERABLE_UNSAFE_CHARS.test(path)) {
    return false;
  }
  const lower: string = path.toLowerCase();
  if (lower.startsWith('//') || path.startsWith('\\\\')) {
    return false;
  }
  if (/^[a-z][a-z0-9+.-]*:/.test(lower) && !/^[a-z]:[\\/]/.test(lower)) {
    return false;
  }
  if (lower.includes('%2e') || lower.includes('%2f') || lower.includes('%5c') || lower.includes('%00')) {
    return false;
  }
  if (lower.startsWith('~')) {
    return false;
  }
  if (path.endsWith('/') || path.endsWith('\\')) {
    return false;
  }
  const normalized: string = path.replace(/\\/g, '/');
  const parts: string[] = normalized.split('/');
  for (let i = 0; i < parts.length; i++) {
    const part: string = parts[i];
    if (part === '..' || part === '.') {
      return false;
    }
    if (part.length === 0 && !(i === 0 && normalized.startsWith('/'))) {
      return false;
    }
  }
  return true;
}

function safeDeliverableDescription(description: string): boolean {
  if (description.length > DELIVERABLE_DESC_LIMIT) {
    return false;
  }
  return !DELIVERABLE_DESC_UNSAFE.test(description);
}

/** .52 `workspace/changes` 投影：严格校验 seq/time/turn，产出独立只读 DELIVERABLE 记录。 */
function projectTurnChangeEvent(seq: number, time: number, data: Object | undefined): TrajectoryItem | undefined {
  if (!Number.isSafeInteger(seq) || seq < 1 || !Number.isSafeInteger(time) || time < 0 || data === undefined) {
    return undefined;
  }
  const turn: number | undefined = getNumber(data, 'turn');
  if (turn === undefined || !Number.isSafeInteger(turn) || turn < 1) {
    return undefined;
  }
  const item: TrajectoryItem = makeItem(`ev-${seq}`, TrajectoryKind.DELIVERABLE, time);
  item.speaker = Speaker.ASSISTANT;
  item.internal = false;
  item.changeSeq = seq;
  item.changeTurn = turn;
  return item;
}

/** .52 `deliverables/presented` 槽位填充：严格校验 envelope 与全部文件，保留稳定顺序并去重。 */
function applyDeliverableSlots(item: TrajectoryItem, data: Object | undefined,
  shape: SessionEventShape): boolean {
  if (data === undefined) {
    return false;
  }
  const turn: number | undefined = getNumber(data, 'turn');
  const callId: string | undefined = getString(data, 'callId');
  const files: Object[] | undefined = getArray(data, 'files');
  if (turn === undefined || !Number.isSafeInteger(turn) || turn < 1) {
    return false;
  }
  if (callId === undefined || callId.length === 0 || callId.length > DELIVERABLE_CALL_LIMIT ||
    DELIVERABLE_UNSAFE_CHARS.test(callId)) {
    return false;
  }
  if (files === undefined || files.length === 0 || files.length > DELIVERABLE_FILE_LIMIT) {
    return false;
  }
  const docs: PresentedDocument[] = [];
  const seen: string[] = [];
  for (let i = 0; i < files.length; i++) {
    const entry: Object = files[i];
    const path: string | undefined = getString(entry, 'path');
    if (path === undefined || !safeDeliverablePath(path)) {
      continue;
    }
    const descField: Object | undefined = getField(entry, 'description');
    if (descField !== undefined && typeof descField !== 'string') {
      continue;
    }
    const description: string = getString(entry, 'description') ?? '';
    if (!safeDeliverableDescription(description)) {
      continue;
    }
    if (seen.indexOf(path) >= 0) {
      continue;
    }
    seen.push(path);
    docs.push({ path: path, description: description });
  }
  if (docs.length === 0) {
    return false;
  }
  item.callId = callId;
  item.presentedTurn = turn;
  item.presentedDocuments = docs;
  item.fileName = docs[0].path;
  item.title = docs[0].path;
  item.progress = docs[0].description;
  item.body = docs[0].description;
  return true;
}

/** 待办快照上限：仅接受有限规模的持久 todo/write 列表，超出即整体拒绝。 */
const TODO_ITEM_LIMIT: number = 256;
const TODO_CONTENT_LIMIT: number = 1024;
const TODO_TOTAL_CHAR_LIMIT: number = 65536;

/**
 * 严格白名单投影持久 todo/write 的待办列表。
 * 只读取 content（trim 后非空、不超限、去重）与 status（三态），丢弃其他字段；
 * 任一条目缺失、类型错误、越界或重复即整体拒绝，空数组合法。
 */
function todoSnapshotOf(todos: Object[]): TurnTodo[] | undefined {
  if (todos.length > TODO_ITEM_LIMIT) {
    return undefined;
  }
  const snapshot: TurnTodo[] = [];
  const titles: Set<string> = new Set<string>();
  let total: number = 0;
  for (let i = 0; i < todos.length; i++) {
    const entry: Object = todos[i];
    if (!isRecord(entry)) {
      return undefined;
    }
    const rawContent: string | undefined = getString(entry, 'content');
    const status: string | undefined = getString(entry, 'status');
    if (rawContent === undefined || status === undefined) {
      return undefined;
    }
    if (status !== 'pending' && status !== 'in_progress' && status !== 'completed') {
      return undefined;
    }
    if (rawContent.length > TODO_CONTENT_LIMIT) {
      return undefined;
    }
    const content: string = rawContent.trim();
    if (content.length === 0) {
      return undefined;
    }
    if (titles.has(content)) { return undefined; }
    titles.add(content);
    total += content.length;
    if (total > TODO_TOTAL_CHAR_LIMIT) {
      return undefined;
    }
    snapshot.push({ content: content, status: status });
  }
  return snapshot;
}

/** 任务清单类事件的槽位填充（`array<{content,status}>`） */
function applyTodoSlots(item: TrajectoryItem, eventType: string, data: Object | undefined,
  shape: SessionEventShape): void {
  const list: ResolvedSlot = resolveSlot(data, shape, ContentSlot.TODO_LIST);
  if (!list.found || !Array.isArray(list.value)) {
    return;
  }
  const todos: Object[] = list.value as Object[];
  const lines: string[] = [];
  let done: number = 0;
  for (let i = 0; i < todos.length; i++) {
    const content: string = getString(todos[i], 'content') ?? '';
    const status: string = getString(todos[i], 'status') ?? '';
    if (status === 'completed') {
      done++;
    }
    const mark: string = status === 'completed' ? '✓' : (status === 'in_progress' ? '▸' : '·');
    lines.push(`${mark} ${content}`);
  }
  item.body = lines.join('\n');
  item.title = `任务清单（${done}/${todos.length}）`;
  item.progress = item.title;
  item.percent = todos.length === 0 ? -1 : Math.round(done * 100 / todos.length);
  // 仅已持久化的 todo/write 事件赋值快照；旧 body/title/progress/percent 保持不变。
  if (eventType === 'todo/write') {
    const snapshot: TurnTodo[] | undefined = todoSnapshotOf(todos);
    if (snapshot !== undefined) {
      item.todoSnapshot = snapshot;
    }
  }
}

/** 上游呈现家族（`dshcompat.EventFamily`）→ 本层轨迹枚举 */
function familyKind(family: EventFamily): TrajectoryKind {
  if (family === EventFamily.REASONING) {
    return TrajectoryKind.REASONING;
  }
  if (family === EventFamily.TOOL) {
    return TrajectoryKind.TOOL;
  }
  if (family === EventFamily.SUBAGENT) {
    return TrajectoryKind.SUBAGENT;
  }
  if (family === EventFamily.GOAL) {
    return TrajectoryKind.GOAL;
  }
  if (family === EventFamily.JOB) {
    return TrajectoryKind.JOB;
  }
  if (family === EventFamily.ERROR) {
    return TrajectoryKind.ERROR;
  }
  if (family === EventFamily.DELIVERABLE) {
    return TrajectoryKind.DELIVERABLE;
  }
  return TrajectoryKind.MESSAGE;
}

/**
 * 审批的三选。
 *
 * id 取自 `Trajectory.ets` 的稳定契约（桩数据与中枢必须一致，否则「主选项判定」会失效——
 * 真实发生过：桩用 `once`、中枢用 `allow`，导致真机上危险动作的拒绝按钮拿不到主选样式）。
 *
 * 上游只有一次性授权与拒绝（见 `decideApproval` 的词汇纪律说明），
 * 因此第三项「本次会话内均允许」必须是**本地策略**，文案如实说明，
 * 不能让用户以为它改变了 Host 的行为。
 */
function approvalChoices(): PendingChoice[] {
  return [
    { id: APPROVAL_CHOICE_ALLOW, label: '允许一次', detail: '仅本次放行' },
    { id: APPROVAL_CHOICE_ALLOW_ALWAYS, label: '本次会话内均允许', detail: '仅在本客户端生效，Host 侧仍逐次询问' },
    { id: APPROVAL_CHOICE_DENY, label: '拒绝', detail: '阻止该操作' }
  ];
}

/** 由工具名推断风险等级（D3 §3.4「危险动作视觉权重反转」） */
function riskOfTool(toolName: string): RiskLevel {
  const lower: string = toolName.toLowerCase();
  if (lower.indexOf('bash') >= 0 || lower.indexOf('pwsh') >= 0 || lower.indexOf('shell') >= 0
    || lower.indexOf('delete') >= 0 || lower.indexOf('rm') >= 0 || lower.indexOf('write') >= 0
    || lower.indexOf('edit') >= 0) {
    return RiskLevel.DANGEROUS;
  }
  if (lower.indexOf('web') >= 0 || lower.indexOf('fetch') >= 0 || lower.indexOf('git') >= 0) {
    return RiskLevel.ELEVATED;
  }
  return RiskLevel.NORMAL;
}

/** 生成客户端请求 id（用于乐观回显与落盘消息对账） */
function mintRequestId(): string {
  const hex: string = '0123456789abcdef';
  let out: string = '';
  for (let i = 0; i < 32; i++) {
    out += hex.charAt(Math.floor(Math.random() * 16));
  }
  return `req-${out.substring(0, 8)}-${out.substring(8, 12)}-${out.substring(12, 16)}-${out.substring(16, 20)}-${out.substring(20)}`;
}

/**
 * 认证失败的用户可见建议。
 *
 * D3 §4 纪律：错误文案必须包含「发生了什么 + 可以做什么」，
 * 禁止裸抛技术栈信息。因此这里把状态码翻译成可执行动作。
 */
function authAdvice(status: number, message: string): string {
  if (status === 401) {
    return 'Host 拒绝了本次访问（未认证）。请回到「添加 Host」重新粘贴带令牌的启动链接。';
  }
  if (status === 403) {
    return 'Host 的信任栅栏拒绝了该来源。请确认你是通过本机回环地址或已配对的隧道访问，而不是直接暴露 Host。';
  }
  if (status === 404) {
    return '该地址上没有 dsh Web 服务。请确认 Host 已启动，且端口与链接中的一致。';
  }
  return `连接失败（HTTP ${status}）：${message}。请检查网络与 Host 状态后重试。`;
}

/**
 * 把载体层失败码翻译成「发生了什么 + 可以做什么」。
 *
 * 为什么必须做这层翻译（有实测驱动）：首次真机端到端验证时，界面显示的是
 * `carrier/parse invalid JSON body for session/list`。这条消息对用户毫无用处——
 * 它既不说清是网络问题还是 Host 问题，也指不出下一步。而 D3 §4 明确要求
 * 每条失败文案都要给出可执行动作。
 *
 * 这几条翻译背后是一个**真实的排查结论**：`carrier/parse` 与 `carrier/closed`
 * 同时出现，说明载体链路本身不可靠（典型场景是用 `hdc rport` 之类的开发转发
 * 通道承载多条并发长连接），而不是 Host 或协议栈的问题——
 * 同样的调用从宿主直连全部成功。文案要能把用户引向这个判断。
 */
function friendlyFailure(code: string, message: string): string {
  if (code === 'client/endpoint-invalid') {
    return `客户端拼装了一个 Host 不认识的 endpoint（${message}）。这是本客户端的兼容面缺陷，`
      + '请提交诊断报告以便修正上表——重试与换网络都不会有用。';
  }
  if (code === 'carrier/parse') {
    return '响应无法解析——通常是中间转发通道截断了连接（开发期的端口转发常见）。'
      + '请改用直连本机回环，或使用 hostkit 的加密隧道。'
      + (message.length > 0 ? `（底层原因：${message}）` : '');
  }
  if (code === 'carrier/closed' || code === 'carrier/transport') {
    /*
     * 【为什么必须把底层 `message` 带上（E71）】`reason` 一路从
     * `RemoteMux.onSocketClosed(reason)`（`:457` 以 `onError('carrier/closed', reason)` 传给每条
     * 逻辑流）传到这里，内容通常是**明确的**——例如 `探活超时（连接级）：在阈值内未收到任何回帧`
     * 或 `send 失败 code=-1`。但这条固定文案把它覆盖掉了，于是端侧只能看到
     * "连接在传输中断开"，排查被迫从零开始猜（本项目为此耗掉数轮，且一度把方向指向"转发通道"）。
     * 带上它，一次运行就能判定该改探活判死策略还是发送时机。
     */
    return '连接在传输中断开——中间转发通道不稳定，或 Host 已停止。'
      + '请检查 Host 是否仍在运行；若经端口转发访问，请改用 hostkit 隧道。'
      + (message.length > 0 ? `（底层原因：${message}）` : '');
  }
  if (code === 'carrier/timeout') {
    return '请求超时。请检查网络连通性；若 Host 负载很高可稍后重试。';
  }
  if (code === GATEWAY_ARGUMENTS_INVALID || code === GATEWAY_INPUT_INVALID) {
    return `调用参数与 Host 的契约不符（${message}）。这是客户端兼容面的问题，请提交诊断报告以便修正上表。`;
  }
  return `${code} ${message}`;
}
