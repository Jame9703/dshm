/**
 * 手机原生界面纯工具函数：时间/标题格式化、设置项文案、对话条目哈希与会话辅助逻辑。
 * 从 MobileShell.ets 拆出，均不依赖页面 @State 状态。
 */
import { common } from '@kit.AbilityKit';
import { curves } from '@kit.ArkUI';
import { vibrator } from '@kit.SensorServiceKit';
import {
  SettingKind, Speaker, ToolKind, ToolState, TrajectoryKind, formatAccountBalance, formatBytes, formatDuration,
  toolKindOf, toolStateLabel
} from 'appstate';
import type {
  AccountWallet,
  ActionNotice,
  CompactionInfo,
  HubSnapshot,
  MessageAttachment,
  PermissionOption,
  PresentedDocument,
  SessionHub,
  SessionListItem,
  SessionRecallStat,
  SettingChoice,
  SettingItem,
  TrajectoryItem,
  WorkflowInfo,
  WorkflowMember
} from 'appstate';
import { getArray, getBoolean, getRecord, getString, isStringArray, parseJson, toStringArray } from 'connection';
import { HeadsetVoiceController, KEY_ACCOUNT_BROWSER_LOGIN, localized } from 'platform';
import type { CachedPermissionOption, PickedFile } from 'platform';
import { Light } from './MobileTheme';
import {
  LOCAL_HOST_ID,
  TAB_HOME,
  TAB_ME,
  TAB_SESSIONS,
  TAB_TASKS
} from './MobileModels';
import type { ConversationEntry, ConversationPart, TurnChangeAnchor } from './MobileModels';
import {
  busyEnterSteers as pureBusyEnterSteers,
  conversationBodyFontSize as pureConversationBodyFontSize,
  conversationCodeFontSize as pureConversationCodeFontSize,
  generalChoiceText as pureGeneralChoiceText,
  generalGroupIconKind as pureGeneralGroupIconKind,
  generalGroupLabel as pureGeneralGroupLabel,
  generalGroupSummary as pureGeneralGroupSummary,
  generalItemHint as pureGeneralItemHint,
  generalItemLabel as pureGeneralItemLabel,
  generalSettingValueText as pureGeneralSettingValueText,
  generalSettingVisible as pureGeneralSettingVisible
} from './MobileSettingsCopy';

export function tabBarIconColor(selected: boolean, dark: boolean): string {
  if (selected) {
    return dark ? '#317AF7' : '#0A59F7';
  }
  return dark ? '#99FFFFFF' : '#99000000';
}

export function themePreferenceInSnapshot(snapshot: HubSnapshot): string {
  for (let i: number = 0; i < snapshot.settings.length; i++) {
    const items: SettingItem[] = snapshot.settings[i].items;
    for (let j: number = 0; j < items.length; j++) {
      if (items[j].key === 'ui-theme.preference') {
        return items[j].textValue;
      }
    }
  }
  return '';
}

export function clockLabel(ms: number): string {
  if (ms <= 0) {
    return '';
  }
  const d: Date = new Date(ms);
  const hh: string = d.getHours() < 10 ? `0${d.getHours()}` : `${d.getHours()}`;
  const mm: string = d.getMinutes() < 10 ? `0${d.getMinutes()}` : `${d.getMinutes()}`;
  return `${hh}:${mm}`;
}

export function setAccountBrowserLogin(active: boolean): void {
  const current: boolean = AppStorage.get<boolean>(KEY_ACCOUNT_BROWSER_LOGIN) ?? false;
  if (current !== active) {
    AppStorage.setOrCreate<boolean>(KEY_ACCOUNT_BROWSER_LOGIN, active);
  }
}

export function walletListText(wallets: AccountWallet[]): string {
  const parts: string[] = [];
  for (let i = 0; i < wallets.length; i++) {
    const wallet: AccountWallet = wallets[i];
    parts.push(formatAccountBalance(wallet.balance, wallet.currency));
  }
  return parts.join(' · ');
}

export function headsetVoiceEnabled(json: string): boolean {
  if (json.length === 0) {
    return false;
  }
  try {
    const parsed: Record<string, Object> = JSON.parse(json) as Record<string, Object>;
    return parsed['enabled'] === true;
  } catch (_e) {
    return false;
  }
}

export function headsetVoiceText(json: string): string {
  if (json.length === 0) {
    return '状态：已关闭';
  }
  try {
    const parsed: Record<string, Object> = JSON.parse(json) as Record<string, Object>;
    const error: string = typeof parsed['error'] === 'string' ? parsed['error'] as string : '';
    if (error.length > 0) {
      return error;
    }
    const phase: string = typeof parsed['phase'] === 'string' ? parsed['phase'] as string : '';
    const phaseLabels: Record<string, string> = {
      'disabled': '已关闭',
      'idle': '等待耳机键',
      'listening': '正在听写',
      'transcribing': '正在识别',
      'thinking': '正在执行',
      'speaking': '正在播报',
      'error': '异常'
    };
    const label: string = phaseLabels[phase] !== undefined ? phaseLabels[phase] : '已关闭';
    const title: string = typeof parsed['sessionTitle'] === 'string' ? parsed['sessionTitle'] as string : '';
    return title.length > 0 ? `${label} · 当前会话：${title}` : label;
  } catch (_e) {
    return '状态：已关闭';
  }
}

export function toggleHeadsetVoice(on: boolean): void {
  try {
    HeadsetVoiceController.sharedInstance().toggle(on ? '1' : '0');
  } catch (_e) { /* ignore */ }
}

export function permissionOptionsFromCache(list: CachedPermissionOption[] | undefined): PermissionOption[] {
  const result: PermissionOption[] = [];
  if (list === undefined) {
    return result;
  }
  for (let i: number = 0; i < list.length; i++) {
    const one: CachedPermissionOption = list[i];
    result.push({ value: one.value, name: one.name, description: one.description });
  }
  return result;
}

export function cachedPermissionOptionsForDisk(list: PermissionOption[]): CachedPermissionOption[] {
  const result: CachedPermissionOption[] = [];
  for (let i: number = 0; i < list.length; i++) {
    const one: PermissionOption = list[i];
    result.push({ value: one.value, name: one.name, description: one.description });
  }
  return result;
}

export function samePermissionOptionList(a: PermissionOption[], b: PermissionOption[]): boolean {
  if (a.length !== b.length) {
    return false;
  }
  for (let i: number = 0; i < a.length; i++) {
    if (a[i].value !== b[i].value || a[i].name !== b[i].name
      || a[i].description !== b[i].description) {
      return false;
    }
  }
  return true;
}

export function isSubagentSession(item: SessionListItem): boolean {
  return item.origin === 'subagent' || item.parentSessionId.length > 0;
}

/**
 * 读取 Host 会话列表投影里的「空白/未开始」显式标记。
 *
 * 协议线形（hostcore/thirdparty/ds-harness-remote 的 sessionSummary）：
 * 顶层 `blank` 与 `projections.values.sessionListMetadata.blank` 同源；
 * 新会话在未发出首条提示词前为 true，首条提示词进入后置 false（失败回滚才恢复）。
 * 字段缺失/类型不符返回 undefined（未知状态，不能当空白隐藏）；
 * 任一显式 false 都是「已有消息/活动」证据，优先于另一处的 true，避免误伤真实会话。
 * 绝不读取标题判断空白——真实会话标题也可能为空、回退为工作区名或「新会话」。
 */
function sessionListBlankFlag(item: SessionListItem): boolean | undefined {
  const topLevel: boolean | undefined = getBoolean(item.raw, 'blank');
  let metadata: boolean | undefined = undefined;
  const projections: Object | undefined = getRecord(item.raw, 'projections');
  if (projections !== undefined) {
    const values: Object | undefined = getRecord(projections, 'values');
    if (values !== undefined) {
      const listMetadata: Object | undefined = getRecord(values, 'sessionListMetadata');
      if (listMetadata !== undefined) {
        metadata = getBoolean(listMetadata, 'blank');
      }
    }
  }
  if (topLevel === false || metadata === false) {
    return false;
  }
  if (topLevel === true || metadata === true) {
    return true;
  }
  return undefined;
}

/** Host 是否给出可靠的「已开始」证据：显式非空白、或运行中的活动状态。 */
export function sessionHasStartedEvidence(item: SessionListItem): boolean {
  if (item.running) {
    return true;
  }
  if (sessionListBlankFlag(item) === false) {
    return true;
  }
  if (getBoolean(item.raw, 'running') === true) {
    return true;
  }
  return false;
}

/**
 * 是否为可靠的「未开始空白会话」：
 * 仅在 Host 显式空白且无活动证据时成立；未知状态（字段缺失）或投影为 false 一律不隐藏。
 */
export function sessionIsBlankNotStarted(item: SessionListItem): boolean {
  if (sessionHasStartedEvidence(item)) {
    return false;
  }
  const flag: boolean | undefined = sessionListBlankFlag(item);
  if (flag !== undefined) {
    return flag;
  }
  return item.blank === true;
}

/**
 * 手机端会话列表行是否展示：
 * · 真会话与未知状态始终保留；
 * · 明确未开始的空白会话隐藏，但本地仍有草稿、刚发出首条消息或处于选中运行态时保留，
 *   确保草稿可达、创建进入不受影响、首发后立即出现在列表且不丢会话；
 * · 不以标题作为过滤依据，搜索/分组统一消费同一份可见列表。
 */
export function sessionVisibleInMobileList(item: SessionListItem, locallyStarted: boolean,
  hasLocalDraft: boolean, selectedRunning: boolean): boolean {
  if (locallyStarted || hasLocalDraft || selectedRunning) {
    return true;
  }
  return !sessionIsBlankNotStarted(item);
}

/**
 * 工作区分组/偏好键，与 WebUI sidebar-files 的 workspaceKey 同口径：
 * 去掉尾部多余的 `/` 和 `\`，但不改写大小写和分隔符本身——同一目录的不同拼写保持独立键；
 * 文件系统根保留其分隔符（`/`、`C:\`、`C:/`）。
 */
export function pathKey(path: string): string {
  const trimmed: string = path.replace(/[/\\]+$/, '');
  if (trimmed.length === 0) {
    return path.substring(0, 1);
  }
  if (/^[A-Za-z]:$/.test(trimmed) && path.length > trimmed.length) {
    return path.substring(0, 3);
  }
  return trimmed;
}

export function hostIdValue(id: string): string {
  return id === LOCAL_HOST_ID ? '' : id;
}

export function workspaceTail(path: string): string {
  if (path.length === 0) {
    return '';
  }
  let end: number = path.length;
  while (end > 0 && (path.charAt(end - 1) === '/' || path.charAt(end - 1) === '\\')) {
    end--;
  }
  let start: number = end;
  while (start > 0) {
    const ch: string = path.charAt(start - 1);
    if (ch === '/' || ch === '\\') {
      break;
    }
    start--;
  }
  return path.substring(start, end);
}

export function actionError(note: ActionNotice, okCodes: string[]): string {
  for (let i = 0; i < okCodes.length; i++) {
    if (note.code === okCodes[i]) {
      return '';
    }
  }
  const reason: string = note.params['reason'] ?? '';
  if (reason.length > 0) {
    return reason;
  }
  return note.code;
}

export function effortDisplayName(effort: string): string {
  const key: string = effort.trim().toLowerCase();
  if (key === 'off' || key === 'none') {
    return 'Off';
  }
  if (key === 'minimal') {
    return 'Minimal';
  }
  if (key === 'low' || key === 'light') {
    return 'Light';
  }
  if (key === 'medium') {
    return 'Medium';
  }
  if (key === 'high') {
    return 'High';
  }
  if (key === 'xhigh' || key === 'extra-high' || key === 'extra_high' || key === 'extrahigh') {
    return 'Extra High';
  }
  if (key === 'max') {
    return 'Max';
  }
  if (key === 'ultra') {
    return 'Ultra';
  }
  return effort.length > 0 ? effort.charAt(0).toUpperCase() + effort.substring(1) : '—';
}

export function effortTimeHaptic(): void {
  try {
    const effect: vibrator.VibrateTime = { type: 'time', duration: 40 };
    vibrator.startVibration(effect, { usage: 'touch' }).catch((_err: Object): void => {});
  } catch (err) { /* 无马达或触感关闭时静默 */ }
}

export function tabTimeHaptic(): void {
  try {
    const effect: vibrator.VibrateTime = { type: 'time', duration: 30 };
    vibrator.startVibration(effect, { usage: 'touch' }).catch((_err: Object): void => {});
  } catch (err) { /* 无马达或触感关闭时静默 */ }
}

export function generalSettingVisible(key: string): boolean {
  return pureGeneralSettingVisible(key);
}

export function generalGroupIconKind(title: string): string {
  return pureGeneralGroupIconKind(title);
}

export function generalGroupLabel(title: string): string {
  return pureGeneralGroupLabel(title);
}

export function generalGroupSummary(title: string): string {
  return pureGeneralGroupSummary(title);
}

export function generalChoiceText(key: string, value: string, fallback: string): string {
  return pureGeneralChoiceText(key, value, fallback);
}

export function conversationBodyFontSize(settingText: string): number {
  return pureConversationBodyFontSize(settingText);
}

export function conversationCodeFontSize(settingText: string): number {
  return pureConversationCodeFontSize(settingText);
}

export function busyEnterSteers(settingText: string): boolean {
  return pureBusyEnterSteers(settingText);
}

export function generalItemLabel(item: SettingItem): string {
  return pureGeneralItemLabel(item.key, item.label);
}

export function generalItemHint(item: SettingItem): string {
  return pureGeneralItemHint(item.key, item.hint);
}

export function generalItemSummary(item: SettingItem): string {
  if (item.kind === SettingKind.TOGGLE) {
    return item.boolValue ? '已开启' : '已关闭';
  }
  if (item.kind === SettingKind.CHOICE) {
    if (item.key === 'ui-chat.transcriptView' && item.textValue.length === 0) {
      return pureGeneralChoiceText(item.key, 'detailed', '');
    }
    for (let i = 0; i < item.choices.length; i++) {
      const choice: SettingChoice = item.choices[i];
      if (choice.value === item.textValue) {
        return pureGeneralChoiceText(item.key, choice.value, choice.label);
      }
    }
    for (let i = 0; i < item.options.length; i++) {
      if (item.options[i] === item.textValue) {
        return pureGeneralChoiceText(item.key, item.options[i], item.options[i]);
      }
    }
    return item.textValue.length > 0
      ? pureGeneralChoiceText(item.key, item.textValue, item.textValue) : '未设置';
  }
  return item.textValue.length > 0
    ? pureGeneralSettingValueText(item.key, item.textValue) : '未设置';
}

export function homeStagedMeta(file: PickedFile): string {
  const kind: string = file.mediaType.indexOf('image/') === 0 ? '图片' : '文件';
  if (file.bytes < 1024) {
    return `${kind} · ${file.bytes} B`;
  }
  if (file.bytes < 1024 * 1024) {
    return `${kind} · ${Math.round(file.bytes / 1024)} KB`;
  }
  return `${kind} · ${(file.bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function isImageStaged(file: PickedFile): boolean {
  return file.mediaType.indexOf('image/') === 0;
}

export function newConversationEntry(id: string, role: string, at: number, item: TrajectoryItem): ConversationEntry {
  return {
    id: id,
    role: role,
    at: at,
    model: '',
    body: '',
    reasoning: '',
    streaming: false,
    parts: [],
    tools: [],
    errors: '',
    item: item,
    deliverables: [],
    presentedTurn: -1,
    changes: [],
    key: ''
  };
}

function trajectoryEventSeq(id: string): number | undefined {
  if (!/^ev-(0|[1-9][0-9]*)$/.test(id)) {
    return undefined;
  }
  const seq: number = Number(id.substring(3));
  return Number.isSafeInteger(seq) ? seq : undefined;
}

/**
 * 仅按轨迹中紧邻的结构化条目投影会话引用标签：前一条为 humanPrompt 原始人类输入，
 * 后一条为 internal 注入事件且携带 sessionRecallLabels，两条 ev-N 序号必须严格连续。
 * 正文、标签文本本身不参与判断；越界或伪造字段一律不匹配。
 */
export function projectSessionRecallLabels(human: TrajectoryItem, next: TrajectoryItem | undefined): string[] | undefined {
  if (human.kind !== TrajectoryKind.MESSAGE || human.speaker !== Speaker.USER
    || human.internal === true || human.humanPrompt !== true
    || (human.relayKind !== undefined && human.relayKind.length > 0)) {
    return undefined;
  }
  if (next === undefined || next.kind !== TrajectoryKind.MESSAGE || next.speaker !== Speaker.USER
    || next.internal !== true || next.humanPrompt === true) {
    return undefined;
  }
  const humanSeq: number | undefined = trajectoryEventSeq(human.id);
  const nextSeq: number | undefined = trajectoryEventSeq(next.id);
  if (humanSeq === undefined || nextSeq === undefined || nextSeq !== humanSeq + 1) {
    return undefined;
  }
  const rawLabels: string[] | undefined = next.sessionRecallLabels;
  if (!Array.isArray(rawLabels)) {
    return undefined;
  }
  const maxLabels: number = 64;
  const maxScan: number = 256;
  const maxLength: number = 256;
  const maxTotal: number = 4096;
  const out: string[] = [];
  let total: number = 0;
  for (let i: number = 0; i < rawLabels.length && i < maxScan && out.length < maxLabels; i++) {
    const raw: string = rawLabels[i];
    if (typeof raw !== 'string' || raw.length === 0 || raw.length > maxLength) {
      continue;
    }
    if (total + raw.length > maxTotal) {
      continue;
    }
    let duplicate: boolean = false;
    for (let j: number = 0; j < out.length; j++) {
      if (out[j] === raw) {
        duplicate = true;
        break;
      }
    }
    if (duplicate) {
      continue;
    }
    total += raw.length;
    out.push(raw);
  }
  return out.length > 0 ? out : undefined;
}

export function sameSessionLabels(left: string[] | undefined, right: string[] | undefined): boolean {
  if (left === right) {
    return true;
  }
  if (left === undefined || right === undefined || left.length !== right.length) {
    return false;
  }
  for (let i: number = 0; i < left.length; i++) {
    if (left[i] !== right[i]) {
      return false;
    }
  }
  return true;
}

/**
 * 仅按与标签相同的紧邻校验投影 RecallBody 引用统计：前一条为 humanPrompt 原始人类输入，
 * 后一条为 internal 注入事件，两条 ev-N 严格连续；任一引用统计畸形则整体不显示。
 */
export function projectSessionRecallStats(human: TrajectoryItem, next: TrajectoryItem | undefined): SessionRecallStat[] | undefined {
  if (human.kind !== TrajectoryKind.MESSAGE || human.speaker !== Speaker.USER
    || human.internal === true || human.humanPrompt !== true
    || (human.relayKind !== undefined && human.relayKind.length > 0)) {
    return undefined;
  }
  if (next === undefined || next.kind !== TrajectoryKind.MESSAGE || next.speaker !== Speaker.USER
    || next.internal !== true || next.humanPrompt === true) {
    return undefined;
  }
  const humanSeq: number | undefined = trajectoryEventSeq(human.id);
  const nextSeq: number | undefined = trajectoryEventSeq(next.id);
  if (humanSeq === undefined || nextSeq === undefined || nextSeq !== humanSeq + 1) {
    return undefined;
  }
  const rawStats: SessionRecallStat[] | undefined = next.sessionRecallStats;
  if (!Array.isArray(rawStats) || rawStats.length === 0 || rawStats.length > 64) {
    return undefined;
  }
  const out: SessionRecallStat[] = [];
  let total: number = 0;
  for (let i: number = 0; i < rawStats.length; i++) {
    const raw: SessionRecallStat = rawStats[i];
    if (raw === undefined || raw === null) {
      return undefined;
    }
    const label: string = raw.label;
    const retained: number = raw.retained;
    const omitted: number = raw.omitted;
    const truncated: boolean = raw.truncated;
    if (typeof label !== 'string' || label.length === 0 || label.length > 256 ||
      total + label.length > 4096 || typeof retained !== 'number' || !Number.isSafeInteger(retained) ||
      retained < 0 || typeof omitted !== 'number' || !Number.isSafeInteger(omitted) || omitted < 0 ||
      typeof truncated !== 'boolean') {
      return undefined;
    }
    total += label.length;
    out.push({ label: label, retained: retained, omitted: omitted, truncated: truncated });
  }
  return out;
}

export function sameSessionRecallStats(left: SessionRecallStat[] | undefined,
  right: SessionRecallStat[] | undefined): boolean {
  if (left === right) {
    return true;
  }
  if (left === undefined || right === undefined || left.length !== right.length) {
    return false;
  }
  for (let i: number = 0; i < left.length; i++) {
    const a: SessionRecallStat = left[i];
    const b: SessionRecallStat = right[i];
    if (a.label !== b.label || a.retained !== b.retained || a.omitted !== b.omitted ||
      a.truncated !== b.truncated) {
      return false;
    }
  }
  return true;
}

/** 携带 `.52 workspace/changes` 坐标的独立 DELIVERABLE 记录（不当作普通交付物/工具）。 */
export function isChangeRecordItem(item: TrajectoryItem): boolean {
  return item.kind === TrajectoryKind.DELIVERABLE && (item.changeSeq !== undefined || item.changeTurn !== undefined);
}

/** 坐标完整可信的改动记录：seq 为非负安全整数，turn 为正安全整数。 */
export function isChangeAnchorItem(item: TrajectoryItem): boolean {
  if (!isChangeRecordItem(item)) {
    return false;
  }
  const seq: number | undefined = item.changeSeq;
  const turn: number | undefined = item.changeTurn;
  return seq !== undefined && turn !== undefined
    && Number.isSafeInteger(seq) && seq >= 0 && Number.isSafeInteger(turn) && turn >= 1;
}

/** 成功工具回执携带的可信同轮改动坐标：seq 与 turn 均为正安全整数。 */
export function isToolChangeAnchorItem(item: TrajectoryItem): boolean {
  if (item.kind !== TrajectoryKind.TOOL || item.toolState !== ToolState.SUCCESS) {
    return false;
  }
  const seq: number | undefined = item.toolChangeSeq;
  const turn: number | undefined = item.toolChangeTurn;
  return seq !== undefined && turn !== undefined
    && Number.isSafeInteger(seq) && seq >= 1 && Number.isSafeInteger(turn) && turn >= 1;
}

export function joinConversationText(previous: string, next: string): string {
  if (previous.length === 0) {
    return next;
  }
  // 轨迹按事件 ID 合并。两个不同事件的正文即使相同也必须各保留一次。
  if (next.length === 0) {
    return previous;
  }
  return previous + '\n\n' + next;
}

function samePresentedDocuments(a: PresentedDocument[] | undefined, b: PresentedDocument[] | undefined): boolean {
  if (a === b) {
    return true;
  }
  if (a === undefined || b === undefined || a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i++) {
    if (a[i].path !== b[i].path || a[i].description !== b[i].description) {
      return false;
    }
  }
  return true;
}

/** 压缩标记结构校验：状态限定四种，-1 表示未知计数/摘要位置。 */
export function compactionInfoValid(info: CompactionInfo | undefined): boolean {
  if (info === undefined) {
    return false;
  }
  if (info.id.length === 0 || info.id.length > 512) {
    return false;
  }
  if (info.status !== 'running' && info.status !== 'complete' && info.status !== 'failed'
    && info.status !== 'interrupted') {
    return false;
  }
  if (info.manual !== true && info.manual !== false) {
    return false;
  }
  if (!Number.isSafeInteger(info.itemCount) || info.itemCount < -1
    || !Number.isSafeInteger(info.tokenCount) || info.tokenCount < -1
    || !Number.isSafeInteger(info.summarySeq) || info.summarySeq < -1) {
    return false;
  }
  return true;
}

/** 只有已完成的压缩且存在可读取摘要位置（summarySeq >= 0）才允许打开只读摘要。 */
export function compactionHasSummary(info: CompactionInfo | undefined): boolean {
  if (info === undefined || !compactionInfoValid(info)) {
    return false;
  }
  return info.status === 'complete' && info.summarySeq >= 0;
}

function sameCompactionInfo(a: CompactionInfo | undefined, b: CompactionInfo | undefined): boolean {
  if (a === b) {
    return true;
  }
  if (a === undefined || b === undefined) {
    return false;
  }
  return a.id === b.id && a.status === b.status && a.manual === b.manual
    && a.itemCount === b.itemCount && a.tokenCount === b.tokenCount && a.summarySeq === b.summarySeq;
}

/** 工作流状态限定五种；成员与运行共同遵守同一状态集合。 */
function workflowStatusValid(status: string): boolean {
  return status === 'running' || status === 'completed' || status === 'failed'
    || status === 'cancelled' || status === 'interrupted';
}

/** 工作流卡片结构校验：身份、状态、成员序号唯一且必填字段完整。 */
export function workflowInfoValid(info: WorkflowInfo | undefined): boolean {
  if (info === undefined) {
    return false;
  }
  if (info.id.length === 0 || info.id.length > 512 || info.name.length > 512) {
    return false;
  }
  if (!workflowStatusValid(info.status)) {
    return false;
  }
  if (info.members.length > 1024) {
    return false;
  }
  const seqs: number[] = [];
  for (let i = 0; i < info.members.length; i++) {
    const member: WorkflowMember = info.members[i];
    if (!Number.isSafeInteger(member.seq) || member.seq < 0 || seqs.indexOf(member.seq) >= 0) {
      return false;
    }
    seqs.push(member.seq);
    if (member.label.length > 512) {
      return false;
    }
    if (member.phase !== undefined && member.phase.length > 512) {
      return false;
    }
    if (member.childId.length === 0 || member.childId.length > 512) {
      return false;
    }
    if (!workflowStatusValid(member.status)) {
      return false;
    }
  }
  return true;
}

export function sameWorkflowInfo(a: WorkflowInfo | undefined, b: WorkflowInfo | undefined): boolean {
  if (a === b) {
    return true;
  }
  if (a === undefined || b === undefined) {
    return false;
  }
  if (a.id !== b.id || a.name !== b.name || a.status !== b.status || a.members.length !== b.members.length) {
    return false;
  }
  for (let i = 0; i < a.members.length; i++) {
    const left: WorkflowMember = a.members[i];
    const right: WorkflowMember = b.members[i];
    if (left.seq !== right.seq || left.label !== right.label || left.phase !== right.phase
      || left.childId !== right.childId || left.status !== right.status) {
      return false;
    }
  }
  return true;
}

/**
 * 可预览图片和本地文档按对象校验归属。重放替换引用时必须重绑点击事件；
 * 纯展示附件仍按字段比较，避免刷新无关历史行。
 */
function sameAttachmentList(left: MessageAttachment[] | undefined, right: MessageAttachment[] | undefined,
  hub?: SessionHub): boolean {
  if (left === right) {
    return true;
  }
  if (left === undefined || right === undefined || left.length !== right.length) {
    return false;
  }
  for (let i = 0; i < left.length; i++) {
    const l: MessageAttachment = left[i];
    const r: MessageAttachment = right[i];
    if (l.previewable === true || r.previewable === true) {
      if (l !== r) {
        return false;
      }
      continue;
    }
    if (l !== r && hub && (hub.hasLocalDocument(l) || hub.hasLocalDocument(r))) {
      return false;
    }
    if (l.name !== r.name || l.kind !== r.kind || l.mediaType !== r.mediaType || l.bytes !== r.bytes) {
      return false;
    }
  }
  return true;
}

/** 轨迹全量重投影会替换对象，工具和独立事件只有实际字段变化才需要更新。 */
function sameConversationItem(a: TrajectoryItem, b: TrajectoryItem): boolean {
  return a === b || (a.id === b.id && a.kind === b.kind && a.at === b.at && a.speaker === b.speaker
    && a.model === b.model && a.elapsedMs === b.elapsedMs && a.streaming === b.streaming
    && a.internal === b.internal && a.expanded === b.expanded && a.callId === b.callId
    && a.humanPrompt === b.humanPrompt
    && sameSessionLabels(a.sessionRecallLabels, b.sessionRecallLabels)
    && sameSessionRecallStats(a.sessionRecallStats, b.sessionRecallStats)
    && a.toolName === b.toolName && a.toolState === b.toolState && a.terminalErrorCode === b.terminalErrorCode && a.subagentName === b.subagentName
    && a.subagentChildId === b.subagentChildId
    && a.fileName === b.fileName && a.fileSize === b.fileSize && a.title === b.title
    && a.questionAborted === b.questionAborted
    && a.goalOperation === b.goalOperation && a.goalProgress === b.goalProgress && a.goalReason === b.goalReason
    && a.progress === b.progress && a.percent === b.percent && a.body === b.body
    && a.submittedPlanTitle === b.submittedPlanTitle && a.submittedPlanMarkdown === b.submittedPlanMarkdown
    && a.fileResultMeta === b.fileResultMeta && a.toolSingleText === b.toolSingleText
    && a.cardCall === b.cardCall && a.terminalCwd === b.terminalCwd
    && a.toolCallTurn === b.toolCallTurn && a.toolSuccessTurn === b.toolSuccessTurn
    && a.toolDiffs === b.toolDiffs && a.toolDiffStatus === b.toolDiffStatus
    && a.reasoning === b.reasoning && a.toolArgs === b.toolArgs && a.toolOutput === b.toolOutput
    && a.presentedTurn === b.presentedTurn && a.changeSeq === b.changeSeq && a.changeTurn === b.changeTurn
    && a.toolChangeSeq === b.toolChangeSeq && a.toolChangeTurn === b.toolChangeTurn
    && sameAttachmentList(a.assistantImages, b.assistantImages)
    && sameAttachmentList(a.toolImages, b.toolImages)
    && sameCompactionInfo(a.compaction, b.compaction)
    && sameWorkflowInfo(a.workflow, b.workflow)
    && samePresentedDocuments(a.presentedDocuments, b.presentedDocuments));
}

function sameChangeAnchors(a: TurnChangeAnchor[], b: TurnChangeAnchor[]): boolean {
  if (a === b) {
    return true;
  }
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i++) {
    if (a[i].seq !== b[i].seq || a[i].turn !== b[i].turn || a[i].toolOnly !== b[i].toolOnly) {
      return false;
    }
  }
  return true;
}

export function sameConversationEntry(a: ConversationEntry, b: ConversationEntry, hub: SessionHub): boolean {
  if (a.id !== b.id || a.role !== b.role || a.inheritedEnd !== b.inheritedEnd || a.at !== b.at || a.model !== b.model
    || a.streaming !== b.streaming || a.parts.length !== b.parts.length || a.reasoning !== b.reasoning
    || a.presentedTurn !== b.presentedTurn || !samePresentedDocuments(a.deliverables, b.deliverables)
    || !sameChangeAnchors(a.changes, b.changes)) {
    return false;
  }
  if (a.role === 'goalTrigger') { return a.body === b.body && a.item === b.item; }
  if (a.role === 'user') {
    if (a.body !== b.body || a.item.relayKind !== b.item.relayKind || a.item.relaySender !== b.item.relaySender ||
      a.item.relayReason !== b.item.relayReason || !sameSessionLabels(a.sessionLabels, b.sessionLabels) ||
      !sameSessionRecallStats(a.sessionRecallStats, b.sessionRecallStats) ||
      a.item.humanPrompt !== b.item.humanPrompt ||
      !sameSessionLabels(a.item.sessionRecallLabels, b.item.sessionRecallLabels) ||
      !sameSessionRecallStats(a.item.sessionRecallStats, b.item.sessionRecallStats)) {
      return false;
    }
    return sameAttachmentList(a.item.userAttachments, b.item.userAttachments, hub);
  }
  if (a.plans !== b.plans) {
    if (!a.plans || !b.plans || a.plans.length !== b.plans.length) { return false; }
    for (let i = 0; i < a.plans.length; i++) {
      if (!sameConversationItem(a.plans[i], b.plans[i])) { return false; }
    }
  }
  if (a.role === 'command') {
    return a.item.commandName === b.item.commandName && a.item.goalInput === b.item.goalInput &&
      a.item.commandState === b.item.commandState && a.item.commandResult === b.item.commandResult;
  }
  if (a.role === 'retry') {
    return a.item.id === b.item.id && a.retryStage === b.retryStage && a.retryDue === b.retryDue;
  }
  if (a.role === 'compaction') {
    return sameConversationItem(a.item, b.item);
  }
  if (a.role === 'workflow') {
    return sameConversationItem(a.item, b.item);
  }
  if (a.role === 'item') {
    return sameConversationItem(a.item, b.item);
  }
  // 纯图回复没有正文片段，仍需按引用比较助手图片，避免更换引用后复用旧行。
  if (!sameAttachmentList(a.item.assistantImages, b.item.assistantImages)) {
    return false;
  }
  // 只比较按序片段的来源，不重复扫描拼接后的全文。工具与正文换位也要让旧行失效。
  for (let i = 0; i < a.parts.length; i++) {
    const left: ConversationPart = a.parts[i];
    const right: ConversationPart = b.parts[i];
    if (left.id !== right.id || left.kind !== right.kind || !sameConversationItem(left.item, right.item)) {
      return false;
    }
  }
  return true;
}

export function conversationEntryHasContent(entry: ConversationEntry): boolean {
  return entry.parts.length > 0 || entry.reasoning.length > 0 || entry.streaming || entry.deliverables.length > 0
    || entry.changes.length > 0
    || (entry.item.assistantImages !== undefined && entry.item.assistantImages.length > 0);
}

/** 折叠时只检查短名称和命令参数。大段输出、正文及原始参数留到展开时读取。 */
export function isCommandTool(item: TrajectoryItem): boolean {
  if (item.kind !== TrajectoryKind.TOOL) {
    return false;
  }
  const name: string = item.toolName.substring(0, 128).trim().toLowerCase();
  return toolKindOf(name) === ToolKind.TERMINAL || /(^|[._:/-])(run_?command|command|cmd|sh|zsh)$/.test(name);
}

function activityLine(text: string, hideJson: boolean = false): string {
  const line: string = text.substring(0, 128).replace(/\s+/g, ' ').trim();
  if (line.length === 0 || (hideJson && (line.startsWith('{') || line.startsWith('[')))) {
    return '';
  }
  if (text.length <= 128) {
    return line;
  }
  return line.replace(/[\uD800-\uDBFF]$/, '') + '…';
}

function normalizedToolName(toolName: string): string {
  let key: string = toolName.trim().toLowerCase();
  const colon: number = key.lastIndexOf(':');
  if (colon >= 0 && colon + 1 < key.length) {
    key = key.substring(colon + 1);
  }
  const slash: number = key.lastIndexOf('/');
  if (slash >= 0 && slash + 1 < key.length) {
    key = key.substring(slash + 1);
  }
  return key;
}

function activitySubject(text: string): string {
  const cleaned: string = text.replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, ' ');
  const trimmed: string = cleaned.trim();
  if (trimmed.length === 0) {
    return '';
  }
  const first: string = trimmed.charAt(0);
  if (first === '{' || first === '[') {
    if (trimmed.length > 8192 || parseJson(trimmed) !== undefined) {
      return '';
    }
  }
  return activityLine(trimmed, false);
}

function activityFileName(args: Object | undefined): string {
  const path: string = getString(args, 'file_path') || getString(args, 'path') || getString(args, 'filePath')
    || getString(args, 'filename') || getString(args, 'file') || '';
  if (path.length === 0) {
    return '';
  }
  const cleaned: string = path.replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, ' ');
  let end: number = cleaned.length;
  while (end > 0 && (cleaned.charAt(end - 1) === '/' || cleaned.charAt(end - 1) === '\\')) {
    end--;
  }
  const trimmed: string = cleaned.substring(0, end);
  const cut: number = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  return activitySubject(trimmed.substring(cut + 1));
}

function activityArgs(item: TrajectoryItem): Object | undefined {
  if (item.toolArgs.length === 0 || item.toolArgs.length > 8192) {
    return undefined;
  }
  return parseJson(item.toolArgs);
}

function withActivitySubject(label: string, subject: string): string {
  return subject.length > 0 ? label + ' · ' + subject : label;
}

/** 仅保留中文展示描述，避免把英文命令或内部标识带到摘要里。 */
function activityDescription(args: Object | undefined): string {
  const text: string = getString(args, 'description') || '';
  if (!/[\u3400-\u9fff]/.test(text)) {
    return '';
  }
  return activitySubject(text);
}

function withActivitySubjects(label: string, first: string, second: string): string {
  if (first.length > 0 && second.length > 0) {
    return withActivitySubject(label, activityLine(first + ' · ' + second, false));
  }
  return withActivitySubject(label, first.length > 0 ? first : second);
}

// 只展示通俗中文动作及安全主题（文件名/搜索词），内部工具名、命令、随机 ID 与原始 JSON 留在详情。
function toolActionTitle(item: TrajectoryItem, context: common.Context): string {
  const key: string = normalizedToolName(item.toolName);
  if (key === 'job_list') { return localized(context, $r('app.string.chat_job_list')); }
  if (key === 'job_output') { return localized(context, $r('app.string.chat_job_output')); }
  if (key === 'job_kill') { return localized(context, $r('app.string.chat_job_kill')); }
  if (key === 'terminal_open') { return localized(context, $r('app.string.chat_step_open')); }
  if (key === 'terminal_send') { return localized(context, $r('app.string.chat_step_send')); }
  if (key === 'terminal_read' || key === 'user_terminal_read') { return localized(context, $r('app.string.chat_step_read')); }
  if (key === 'terminal_signal') { return localized(context, $r('app.string.chat_step_signal')); }
  if (key === 'terminal_list' || key === 'user_terminal_list') { return localized(context, $r('app.string.chat_step_list')); }
  if (key === 'terminal_close') { return localized(context, $r('app.string.chat_step_close')); }
  if (key === 'ask_user_question' || key === 'ask_user' || key === 'ask_question' || key === 'question') {
    return localized(context, $r('app.string.chat_step_ask'));
  }
  if (key === 'subagent' || key === 'spawn_subagent' || key === 'delegate') {
    return withActivitySubject(localized(context, $r('app.string.chat_step_subagent')),
      activityDescription(activityArgs(item)));
  }
  if (key === 'subagent_fork') { return localized(context, $r('app.string.chat_step_subagent_fork')); }
  if (key === 'spawn_teammate') { return localized(context, $r('app.string.chat_step_spawn_teammate')); }
  if (key === 'bash' || key === 'pwsh' || key === 'powershell' || key === 'shell' || key === 'sh' || key === 'zsh'
    || key === 'cmd' || key === 'command' || key === 'run_command' || key === 'run_shell' || key === 'exec'
    || key === 'exec_command' || key === 'execute_command') {
    return withActivitySubject(localized(context, $r('app.string.chat_activity_command')),
      activityDescription(activityArgs(item)));
  }
  if (key === 'read' || key === 'read_file') {
    return withActivitySubject(localized(context, $r('app.string.chat_step_file')),
      activityFileName(activityArgs(item)));
  }
  if (key === 'write' || key === 'write_file') {
    return withActivitySubject(localized(context, $r('app.string.chat_step_write')),
      activityFileName(activityArgs(item)));
  }
  if (key === 'edit' || key === 'edit_file' || key === 'str_replace' || key === 'str_replace_editor') {
    return withActivitySubject(localized(context, $r('app.string.chat_step_edit')),
      activityFileName(activityArgs(item)));
  }
  if (key === 'apply_patch') {
    return withActivitySubject(localized(context, $r('app.string.chat_step_patch')),
      activityFileName(activityArgs(item)));
  }
  if (key === 'read_image') {
    return withActivitySubject(localized(context, $r('app.string.chat_step_image')),
      activityFileName(activityArgs(item)));
  }
  if (key === 'glob') {
    return withActivitySubject(localized(context, $r('app.string.chat_step_glob')),
      activitySubject(getString(activityArgs(item), 'pattern') || ''));
  }
  if (key === 'grep') {
    const args: Object | undefined = activityArgs(item);
    return withActivitySubject(localized(context, $r('app.string.chat_step_grep')),
      activitySubject(getString(args, 'pattern') || getString(args, 'query') || ''));
  }
  if (key === 'web_search') {
    const args: Object | undefined = activityArgs(item);
    const queries: Object[] | undefined = getArray(args, 'queries');
    let target: string = '';
    if (queries !== undefined) {
      if (queries.length > 0 && queries.length <= 10 && isStringArray(queries)) {
        target = toStringArray(queries).join('、');
      }
    } else {
      target = getString(args, 'query') || '';
    }
    return withActivitySubject(localized(context, $r('app.string.chat_web_search')), activitySubject(target));
  }
  if (key === 'web_fetch') {
    const host = /^https?:\/\/([^\s@/?#\\]+)(?:[/?#]|$)/i.exec(getString(activityArgs(item), 'url') ?? '');
    return withActivitySubject(localized(context, $r('app.string.chat_web_fetch')),
      host ? activitySubject(host[1]) : '');
  }
  if (key === 'doc_outline') {
    return withActivitySubject(localized(context, $r('app.string.chat_step_doc_outline')),
      activityFileName(activityArgs(item)));
  }
  if (key === 'doc_read') {
    const args: Object | undefined = activityArgs(item);
    return withActivitySubjects(localized(context, $r('app.string.chat_step_doc_read')),
      activityFileName(args), activitySubject(getString(args, 'query') || ''));
  }
  if (key === 'doc_search') {
    const args: Object | undefined = activityArgs(item);
    return withActivitySubjects(localized(context, $r('app.string.chat_step_doc_search')),
      activityFileName(args), activitySubject(getString(args, 'query') || ''));
  }
  if (key === 'doc_reveal') {
    return withActivitySubject(localized(context, $r('app.string.chat_step_doc_reveal')),
      activityFileName(activityArgs(item)));
  }
  if (key === 'document_convert') {
    return withActivitySubject(localized(context, $r('app.string.chat_step_doc_convert')),
      activityFileName(activityArgs(item)));
  }
  if (key === 'document_render') {
    return withActivitySubject(localized(context, $r('app.string.chat_step_doc_render')),
      activityFileName(activityArgs(item)));
  }
  if (key === 'document_recalculate') {
    return withActivitySubject(localized(context, $r('app.string.chat_step_doc_recalculate')),
      activityFileName(activityArgs(item)));
  }
  if (key === 'send_message' || key === 'interrupt_agent') {
    const args = activityArgs(item);
    const target = getString(args, 'agent') || getString(args, 'agent_id') || getString(args, 'target');
    if (target === 'lead') {
      return localized(context, key === 'send_message' ? $r('app.string.chat_step_send_lead') :
        $r('app.string.chat_step_interrupt_lead'));
    }
    return localized(context, key === 'send_message' ? $r('app.string.chat_step_send_message') :
      $r('app.string.chat_step_interrupt_agent'));
  }
  if (key === 'session_send_message') { return localized(context, $r('app.string.chat_step_session_send')); }
  if (key === 'wait_agent') { return localized(context, $r('app.string.chat_step_wait_agent')); }
  if (key === 'list_agents') { return localized(context, $r('app.string.chat_step_list_agents')); }
  if (key === 'list_subagent_models') {
    const args = activityArgs(item);
    if (getString(args, 'model')?.trim()) {
      return localized(context, $r('app.string.chat_step_agent_efforts'));
    }
    if (args && !getString(args, 'provider')?.trim()) {
      return localized(context, $r('app.string.chat_step_agent_providers'));
    }
    return localized(context, $r('app.string.chat_step_model_list'));
  }
  if (key === 'create_goal') { return localized(context, $r('app.string.chat_step_goal_create')); }
  if (key === 'get_goal') { return localized(context, $r('app.string.chat_step_goal_get')); }
  if (key === 'update_goal') { return localized(context, $r('app.string.chat_step_goal_update')); }
  if (key === 'exit_plan_mode' || key === 'submit_plan') { return localized(context, $r('app.string.chat_step_plan')); }
  if (key === 'plan' || key === 'update_plan') { return localized(context, $r('app.string.chat_step_plan_write')); }
  if (key === 'todo_write' || key === 'todo_read' || key === 'update_todos') {
    return localized(context, $r('app.string.chat_step_todo'));
  }
  if (key === 'present') { return localized(context, $r('app.string.chat_step_present')); }
  if (key === 'schedule_create') { return localized(context, $r('app.string.chat_step_schedule_create')); }
  if (key === 'schedule_edit') { return localized(context, $r('app.string.chat_step_schedule_edit')); }
  if (key === 'schedule_list') { return localized(context, $r('app.string.chat_step_schedule_list')); }
  if (key === 'schedule_view') { return localized(context, $r('app.string.chat_step_schedule_view')); }
  if (key === 'schedule_delete') { return localized(context, $r('app.string.chat_step_schedule_delete')); }
  if (key === 'schedule_update') { return localized(context, $r('app.string.chat_step_schedule_update')); }
  if (key === 'cordis_inspect' || key === 'cordis_inspect_list') {
    return localized(context, $r('app.string.chat_step_cordis_inspect'));
  }
  if (key === 'cordis_inspect_query') { return localized(context, $r('app.string.chat_step_cordis_query')); }
  if (key === 'cordis_inspect_self') { return localized(context, $r('app.string.chat_step_cordis_self')); }
  if (key === 'lsp') { return localized(context, $r('app.string.chat_step_lsp')); }
  if (key === 'skill') { return localized(context, $r('app.string.chat_step_skill')); }
  if (key === 'skill_list') { return localized(context, $r('app.string.chat_step_skill_list')); }
  if (key === 'skill_save') { return localized(context, $r('app.string.chat_step_skill_save')); }
  if (key === 'command_list') { return localized(context, $r('app.string.chat_step_command_list')); }
  if (key === 'command_save') { return localized(context, $r('app.string.chat_step_command_save')); }
  if (key === 'python' || key === 'run_code') { return localized(context, $r('app.string.chat_step_code')); }
  if (key.startsWith('browser_')) { return localized(context, $r('app.string.chat_step_browser')); }
  if (key.startsWith('device_')) { return localized(context, $r('app.string.chat_step_device')); }
  if (key.startsWith('computer_') || key.startsWith('cua_')) {
    return localized(context, $r('app.string.chat_step_computer'));
  }
  if (key === 'session_search' || key === 'session_trace' || key.startsWith('session_event_')) {
    return localized(context, $r('app.string.chat_step_session'));
  }
  if (key.startsWith('team_task_')) { return localized(context, $r('app.string.chat_step_team')); }
  if (key === 'workflow') { return localized(context, $r('app.string.chat_step_workflow')); }
  if (key === 'remove' || key === 'delete' || key === 'fs_remove') {
    return withActivitySubject(localized(context, $r('app.string.chat_step_remove')),
      activityFileName(activityArgs(item)));
  }
  if (key === 'move') {
    return withActivitySubject(localized(context, $r('app.string.chat_step_move')),
      activityFileName(activityArgs(item)));
  }
  if (key === 'ralph') { return localized(context, $r('app.string.chat_step_ralph')); }
  if (key === 'list_host') { return localized(context, $r('app.string.chat_step_host_list')); }
  if (key === 'load_workspace_dependencies') { return localized(context, $r('app.string.chat_step_deps')); }
  return localized(context, $r('app.string.chat_activity_generic'));
}

export function activitySummary(item: TrajectoryItem, context: common.Context): string {
  if (item.kind === TrajectoryKind.TOOL) {
    const title: string = toolActionTitle(item, context);
    if (item.toolState === ToolState.SUCCESS) {
      return title;
    }
    return toolStateLabel(item.toolState) + ' · ' + title;
  }
  if (item.kind === TrajectoryKind.GOAL && item.goalOperation && item.goalProgress) {
    const action = item.goalOperation === 'edit' ? $r('app.string.mobile_goal_changed') :
      item.goalOperation === 'resume' ? $r('app.string.mobile_goal_resumed') :
        item.goalOperation === 'pause' ? $r('app.string.mobile_goal_halted') :
          item.goalOperation === 'complete' ? $r('app.string.mobile_goal_ended') :
            item.goalOperation === 'block' ? (item.goalReason === 'round-limit' ?
              $r('app.string.mobile_goal_limit_reached') : $r('app.string.mobile_goal_stopped')) :
              $r('app.string.mobile_goal_created');
    return localized(context, action) + ' · ' + item.goalProgress;
  }
  const title: string = activityLine(item.title) || activityLine(item.subagentName) || activityLine(item.fileName);
  if (item.kind === TrajectoryKind.SUBAGENT || item.kind === TrajectoryKind.GOAL) {
    const label: string = localized(context, item.kind === TrajectoryKind.SUBAGENT ? $r('app.string.chat_activity_agent')
      : item.progress === 'complete' ? $r('app.string.mobile_goal_ended')
      : item.progress === 'blocked' ? $r('app.string.mobile_goal_stopped')
      : item.progress === 'paused' ? $r('app.string.mobile_goal_halted')
      : item.progress === 'active' ? $r('app.string.mobile_goal_active')
      : title.length === 0 && !item.progress ? $r('app.string.mobile_goal_removed') : $r('app.string.chat_activity_goal'));
    return title.length > 0 && title !== label ? label + ' · ' + title : label;
  }
  if (title.length > 0) {
    return title;
  }
  if (item.kind === TrajectoryKind.JOB) {
    return localized(context, $r('app.string.chat_activity_tasks'));
  }
  if (item.kind === TrajectoryKind.DELIVERABLE) {
    return localized(context, $r('app.string.chat_activity_file'));
  }
  return localized(context, $r('app.string.chat_activity_event'));
}

/** 只折叠成功命令中完全相同的两段输出。不可推断宿主是否确实分别写了两个通道。 */
export function repeatedCommandOutput(item: TrajectoryItem): string {
  if (item.toolState !== ToolState.SUCCESS || !isCommandTool(item)) { return ''; }
  const text = item.toolOutput;
  const marker = '[stderr]\n';
  const pos = text.indexOf(marker);
  if (pos < 1 || text[pos - 1] !== '\n' || text.length !== pos * 2 + marker.length ||
    text.indexOf(marker, pos + marker.length) >= 0) { return ''; }
  const first = text.slice(0, pos);
  return first === text.slice(pos + marker.length) ? first : '';
}

/** 详情保留原始多行内容。投影有时将同一字段写到标题、进度和正文，避免重复呈现。 */
export function activityDetail(item: TrajectoryItem, context: common.Context, foldRepeated: boolean = false): string {
  const lines: string[] = [];
  if (item.kind === TrajectoryKind.TOOL) {
    lines.push(toolActionTitle(item, context) + ' · ' + toolStateLabel(item.toolState));
    if (item.toolArgs.length > 0) {
      lines.push(localized(context, $r('app.string.chat_activity_args')) + '\n' + item.toolArgs);
    }
    if (item.toolOutput.length > 0) {
      const output = foldRepeated ? repeatedCommandOutput(item) || item.toolOutput : item.toolOutput;
      lines.push(localized(context, $r('app.string.chat_activity_output')) + '\n' + output);
    }
  }
  if (item.kind === TrajectoryKind.GOAL && item.goalProgress) {
    const reason = item.goalReason === 'round-limit' ? localized(context, $r('app.string.mobile_goal_exhausted')) :
      item.goalReason ?? '';
    return reason ? item.title + '\n\n' + reason : item.title;
  }
  const fields: string[] = [item.title, item.subagentName, item.fileName, item.progress, item.body];
  for (let i = 0; i < fields.length; i++) {
    const field: string = fields[i];
    if (field && item.terminalErrorCode && item.toolOutput === field + '\n[TerminalError]') { continue; }
    if (field.length > 0 && field !== item.toolOutput && lines.indexOf(field) < 0) {
      lines.push(field);
    }
  }
  if (item.percent >= 0) {
    lines.push(`${item.percent}%`);
  }
  if (item.fileSize > 0) {
    lines.push(formatBytes(item.fileSize));
  }
  if (item.elapsedMs > 0) {
    lines.push(formatDuration(item.elapsedMs));
  }
  return lines.length > 0 ? lines.join('\n\n') : activitySummary(item, context);
}

export function sessionTitle(item: SessionListItem): string {
  if (item.blank) {
    return '新会话';
  }
  return item.title.length > 0 ? item.title : '未命名会话';
}

export function sessionCwdLabel(cwd: string): string {
  if (cwd.length === 0) {
    return '默认工作区';
  }
  const parts: string[] = cwd.split('/');
  for (let i = parts.length - 1; i >= 0; i--) {
    if (parts[i].length > 0) {
      return parts[i];
    }
  }
  return cwd;
}

export function timeLabel(ms: number): string {
  if (ms <= 0) {
    return '';
  }
  const diff: number = Date.now() - ms;
  if (diff < 60000) {
    return '刚刚';
  }
  if (diff < 3600000) {
    return `${Math.floor(diff / 60000)} 分钟前`;
  }
  if (diff < 86400000) {
    return `${Math.floor(diff / 3600000)} 小时前`;
  }
  const days: number = Math.floor(diff / 86400000);
  if (days < 30) {
    return `${days} 天前`;
  }
  const d: Date = new Date(ms);
  const month: number = d.getMonth() + 1;
  const day: number = d.getDate();
  return `${month}/${day}`;
}

export function greeting(): string {
  const hour: number = new Date().getHours();
  if (hour < 6) {
    return '夜深了';
  }
  if (hour < 12) {
    return '上午好';
  }
  if (hour < 18) {
    return '下午好';
  }
  return '晚上好';
}

export function hostStatusLabel(status: string): string {
  if (status === 'online') {
    return '在线';
  }
  if (status === 'reauth') {
    return '需重新授权';
  }
  if (status === 'incompatible') {
    return '版本不兼容';
  }
  if (status === 'connecting') {
    return '连接中';
  }
  return '离线';
}

export function hostStatusColor(status: string): string {
  if (status === 'online') {
    return Light.SUCCESS;
  }
  if (status === 'reauth' || status === 'incompatible') {
    return Light.WARNING;
  }
  return Light.TEXT_TERTIARY;
}

export function tabFromIndex(index: number): string {
  if (index === 1) {
    return TAB_SESSIONS;
  }
  if (index === 2) {
    return TAB_TASKS;
  }
  if (index === 3) {
    return TAB_ME;
  }
  return TAB_HOME;
}

export function greetingForHour(hour: number): string {
  if (hour >= 5 && hour < 11) {
    return '早上好';
  }
  if (hour >= 11 && hour < 13) {
    return '中午好';
  }
  if (hour >= 13 && hour < 18) {
    return '下午好';
  }
  return '晚上好';
}

/** 紧凑模式下隐藏问候区，优先给输入卡与附件留出可滚动空间。 */
export function compactHomeViewport(height: number, keyboardOpen: boolean): boolean {
  return keyboardOpen || (height > 0 && height < 480);
}

/** 材质承载层上下各留 15vp 阴影，实际卡片对齐内容流中的占位。 */
export function homeComposerTopY(placeholderTop: number): number {
  return Math.max(0, placeholderTop - 15);
}

export function messageTime(at: number): string {
  if (at <= 0) {
    return '';
  }
  const d: Date = new Date(at);
  const hh: string = d.getHours() < 10 ? `0${d.getHours()}` : `${d.getHours()}`;
  const mm: string = d.getMinutes() < 10 ? `0${d.getMinutes()}` : `${d.getMinutes()}`;
  const now: Date = new Date();
  if (d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth()
    && d.getDate() === now.getDate()) {
    return `今天 ${hh}:${mm}`;
  }
  return `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm}`;
}

export function speechText(markdown: string): string {
  const clean: string = markdown
    .replace(/```[\s\S]*?```/g, ' 代码块 ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/[*_>~|#]/g, ' ')
    .replace(/\s+/g, ' ');
  return clean.trim();
}

export function subagentItemTitle(item: TrajectoryItem): string {
  return item.subagentName.length > 0 ? item.subagentName : (item.title.length > 0 ? item.title : '未命名子代理');
}

export function experimentalPluginModules(): string[] {
  // 与内置核心 cordis.patch.yml 的实验性插件条目一一对应（按实际模块名，不是 bundle 别名）。
  return [
    '@deepseek-ai/dsh-client-ui-connectors',
    '@deepseek-ai/dsh-client-ui-exec-host',
    '@deepseek-ai/dsh-client-ui-office-frame-forwarding',
    '@deepseek-ai/dsh-client-ui-plugin-market',
    '@deepseek-ai/dsh-client-ui-read-aloud',
    '@deepseek-ai/dsh-client-ui-slot-inspector',
    '@deepseek-ai/dsh-exec-host',
    '@deepseek-ai/dsh-exec-host-ssh-config',
    '@deepseek-ai/dsh-experimental-api-speech-to-text',
    '@deepseek-ai/dsh-experimental-auto-review',
    '@deepseek-ai/dsh-experimental-client-ui-cot-translation',
    '@deepseek-ai/dsh-experimental-client-ui-forge',
    '@deepseek-ai/dsh-experimental-client-ui-stats',
    '@deepseek-ai/dsh-experimental-client-ui-voice-input',
    '@deepseek-ai/dsh-experimental-forge',
    '@deepseek-ai/dsh-experimental-forge-github',
    '@deepseek-ai/dsh-experimental-forge-session',
    '@deepseek-ai/dsh-experimental-inspector',
    '@deepseek-ai/dsh-experimental-liveshare',
    '@deepseek-ai/dsh-experimental-session-inspector',
    '@deepseek-ai/dsh-experimental-speech-to-text',
    '@deepseek-ai/dsh-experimental-speech-to-text-sensevoice',
    '@deepseek-ai/dsh-experimental-tool-worktree',
    '@deepseek-ai/dsh-experimental-translator',
    '@deepseek-ai/dsh-experimental-worktree',
    '@deepseek-ai/dsh-forge-gitlab',
    '@deepseek-ai/dsh-plugin-market',
    '@deepseek-ai/dsh-read-aloud',
    '@deepseek-ai/dsh-session-auto-resume',
    '@deepseek-ai/dsh-session-query-sqlite',
    '@deepseek-ai/dsh-session-title-all-prompts-llm',
    '@deepseek-ai/dsh-skill-badge',
    '@deepseek-ai/dsh-speech-to-text-deepseek',
    '@deepseek-ai/dsh-terminal',
    '@deepseek-ai/dsh-terminal-panel',
    '@deepseek-ai/dsh-text-to-speech',
    '@deepseek-ai/dsh-text-to-speech-deepseek',
    '@deepseek-ai/dsh-timeline',
    '@deepseek-ai/dsh-tool-exec-host',
    '@deepseek-ai/dsh-tool-ralph',
    '@deepseek-ai/dsh-tool-session-query',
    '@deepseek-ai/dsh-tool-terminal',
    '@deepseek-ai/dsh-workflow-ptc'
  ];
}

export function timeText(ms: number): string {
  if (ms <= 0) {
    return '—';
  }
  if (ms < 1000) {
    return `${ms} 毫秒`;
  }
  if (ms >= 60000) {
    const seconds: number = Math.round(ms / 1000);
    return Math.floor(seconds / 60) + ' 分 ' + seconds % 60 + ' 秒';
  }
  return (ms / 1000).toFixed(1) + ' 秒';
}

export function bottomActionTransition(): TransitionEffect {
  return TransitionEffect.OPACITY.animation({ duration: 260, curve: Curve.EaseOut })
    .combine(TransitionEffect.translate({ x: 64, y: 12 }).animation({
      duration: 320,
      curve: curves.springMotion(0.34, 0.86)
    }));
}
