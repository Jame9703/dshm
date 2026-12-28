/**
 * 手机 / 折叠屏折叠态 · 鸿蒙原生移动界面（首期垂直线）。
 *
 * 与官方 DSH Web 界面是同一份 Host 连接与业务能力：
 *   · 数据统一走 SessionHub（本机或经本机 /__dshm_remote 代理的远端主机）；
 *   · 主机列表与切换走本机 Host 的 /dshm-hosts/api/*；
 *   · 界面风格由 LocalPrefs 持久化，热切换不重启 Host。
 *
 * 首期覆盖：首页、会话列表、会话详情/输入区、待处理与运行中任务、我的（风格/主机/连接）。
 */

import { common, ConfigurationConstant } from '@kit.AbilityKit';
import { webview } from '@kit.ArkWeb';
import fs from '@ohos.file.fs';
import { vibrator } from '@kit.SensorServiceKit';
import { scanBarcode, scanCore } from '@kit.ScanKit';
import { AnimatorOptions, AnimatorResult, AttributeUpdater, FrameCallback, LengthMetrics, SymbolGlyphModifier, uiMaterial, curves } from '@kit.ArkUI';
import {
  HdsNavigation,
  HdsNavigationTitleMode,
  HdsNavDestination,
  HdsNavDestinationTitleMode,
  HdsNavigationMenuItemOptions,
  HdsTabs,
  HdsTabsController,
  hdsMaterial,
  ScrollEffectType,
  BlurStrategy,
  TitleBarContentOptions,
  HdsSnackBar,
  SnackBarIconOptions,
  SnackBarMessageOptions,
  SnackBarOperationOptions,
  SnackBarStyleOptions,
  SnackBarOperationType
} from '@kit.UIDesignKit';
import { getBoolean, getNumber, getString, parseTarget } from 'connection';
import {
  HubPhase,
  NodeKind,
  PendingKind,
  PIAI_SETTINGS_NS,
  baseURLPlaceholder,
  buildRouteProfile,
  buildSubagentRoster,
  checkApiKeyDraft,
  checkBaseURL,
  checkModels,
  checkProtocol,
  checkRoute,
  deriveKeyRef,
  emptyAccountOverview,
  formatAccountBalance,
  formatBytes,
  jobCountLabel,
  liveJobCount,
  makeItem,
  parseSettingInput,
  piAiRoutePath,
  protocolLabel,
  SettingsWriteOutcome,
  permissionConfirmCopy,
  permissionLabelOf,
  permissionNeedsConfirm,
  pluginSummary,
  presetIsBundled,
  projectGeneralGroups,
  SessionHub,
  SettingKind,
  subagentMetaLabel,
  subagentModeLabel,
  SubagentRowState,
  Speaker,
  ToolState,
  TrajectoryKind
} from 'appstate';
import type {
  AccountOverview,
  AccountWallet,
  ActionNotice,
  AnsweredQuestion,
  AskUserQuestionAnswerItem,
  AgentPresetRow,
  AttachOutcome,
  CommandCandidate,
  CompactionInfo,
  CredentialItem,
  CredentialWriteResult,
  FeedbackRow,
  FileNode,
  FilePreview,
  HubSnapshot,
  HubSubscriber,
  ReplyUsage,
  MessageAttachment,
  ModelOption,
  PendingAttachment,
  PendingItem,
  PresentedDocument,
  PermissionOption,
  SettingInputResult,
  PiAiModelRow,
  PiAiProviderView,
  PluginItem,
  QueuedItem,
  PendingQuestion,
  QuestionWait,
  ReferenceCandidate,
  SessionJob,
  SettingChoice,
  SettingGroup,
  SettingItem,
  SessionListItem,
  SessionReadingRow,
  SkillRow,
  SubagentRosterResult,
  SubagentRosterRow,
  TrajectoryItem,
  TurnChangeDiff,
  TurnChangeSummary,
  WorkflowInfo,
  WorkflowMember,
  WorkspaceRow
} from 'appstate';
import {
  KEY_ACTIVE_HOST_ID,
  KEY_ACTIVE_HOST_NAME,
  KEY_APP_FOREGROUND,
  KEY_APP_FOREGROUND_ACTIVE,
  KEY_ACCOUNT_BROWSER_LOGIN,
  KEY_LOCAL_HOST_WORKSPACE,
  KEY_NATIVE_DARK,
  KEY_THEME_MODE,
  localized,
  BackgroundTransfer,
  LocalPrefs,
  CachedPermissionOption,
  MobileDefaultsCache,
  applyThemeMode,
  themeModeOf,
  ThemeMode,
  pickDocument,
  pickImage,
  pickFolder,
  takePhoto,
  ReadAloud,
  HeadsetVoiceController,
  shareText,
  PickOutcome,
  adaptiveMaterial,
  actionButtonMaterial,
  toggleSystemMaterial,
  dialogMaterial,
  immersiveMaterialSupported,
  isOpenableUrl,
  openExternalUrl,
  tintedMaterial,
  LiveViewDebugPanel,
  UiStyle
} from 'platform';
import type { PickedFile, PickedFolder } from 'platform';
import { MobileHostClient } from './MobileHostClient';
import type { MobileHostInfo } from './MobileHostClient';
import { permissionWebGlyph, WebUiGlyph, WebUiIcon } from './WebUiIcon';
import {
  MOBILE_DICTATION_CODE_BUSY,
  MOBILE_DICTATION_CODE_EMPTY,
  MOBILE_DICTATION_CODE_PERMISSION_BLOCKED,
  MOBILE_DICTATION_CODE_PERMISSION_DENIED,
  MOBILE_DICTATION_CODE_PERMISSION_FAILED,
  MOBILE_DICTATION_CODE_TIMEOUT,
  MOBILE_DICTATION_CODE_UNAVAILABLE,
  MOBILE_DICTATION_IDLE,
  MOBILE_DICTATION_PERMISSION_DENIED,
  MOBILE_DICTATION_REQUESTING,
  MobileDictationController,
  MobileDictationSystemEnv
} from './MobileDictation';
import type { MobileDictationListener } from './MobileDictation';
import { nativeFontList, terminalFontSize, transcriptMode } from './MobileSettingsCopy';
import { importableDocument, importDocumentCopy } from './MobileDocumentImport';
import { MobileScanner, mobileScanAvailable } from './MobileScan';
import type { MobileScanResult } from './MobileScan';
import { MobileTerminalPanel } from './MobileTerminalPanel';
import { MarkdownView, copyMobileText } from './MarkdownView';
import { MobileFeedback } from './MobileFeedback';
import { MobilePlanPreview, MobilePlanTile } from './MobilePlanPreview';
import { MobileReplyUsage } from './MobileReplyUsage';
import { MobileFileReader, MobileWorkspaceBrowser } from './MobileWorkspace';
import { resolveToolFileLink, resolveMobileFileLink } from './MobileFileLink';
import type { MobileFileLink } from './MobileFileLink';
import { MobileDraftStore } from './MobileDraftStore';
import type { SavedMobileDraft } from './MobileDraftStore';
import { MobileMessageSearch } from './MobileMessageSearch';
import { MobilePresetPicker } from './MobilePresetPicker';
import { MobileSuggestions, MobileSuggestion } from './MobileSuggestions';
import { MobileLiveAssistant } from './MobileLiveAssistant';
import {
  adjustMobileCaretAfterEdit,
  applyMobileSuggestionEdit,
  detectMobileSuggestion,
  filterMobileSuggestionOptions,
  mobileSuggestionInsertFor,
  mobileSuggestionSafeInsert,
  MobileSuggestionEdit,
  MobileSuggestionOption,
  MobileSuggestionTrigger
} from './MobileSuggestionQuery';
import { MobileQueuePanel, MobileTodoPanel, todoSummary } from './MobileTurnPanels';
import { MobileSessionActions } from './MobileSessionActions';
import { MobileSessionIndicator } from './MobileSessionIndicator';
import { picker } from '@kit.CoreFileKit';
import { MobileSessionExport, writeExport } from './MobileSessionExport';
import type { SessionDownload } from 'connection';
import { MobileBackgroundJobs } from './MobileBackgroundJobs';
import { MobileToolDiff, hasMobileToolDiff } from './MobileToolDiff';
import { MobileHistoryImage } from './MobileHistoryImage';
import { runImageAction } from './MobileImageActions';
import { MobileThumbnail } from './MobileThumbnail';
import { MobileQuestionCard, questionDraftFor } from './MobileQuestionCard';
import { MobileDeliverables } from './MobileDeliverables';
import { MobileChangeReview, MobileChangeSummary } from './MobileChangeReview';
import { MobileCompactMarker, MobileCompactPreview } from './MobileCompactPreview';
import { MobileWorkflowPanel } from './MobileWorkflowPanel';
import { MobileQuestionReply } from './MobileQuestionReply';
import { AboutPanel } from '../view/AboutPanel';

import {
  Light,
  PRESS_SCALE_ROW,
  PRESS_SCALE_SMALL,
  RADIUS_CARD,
  RADIUS_PILL,
  RADIUS_TILE,
  accentTint,
  dangerTint,
  isNativeDark,
  sessionSegmentMaterial,
  setNativeDark,
  topControlLightColor
} from './MobileTheme';
import {
  COMPOSER_SHADOW_TOP_ROOM,
  EFFORT_HINT_DELAY_MS,
  EFFORT_STAR_CYCLE_MS,
  EFFORT_STAR_IDS,
  EFFORT_STAR_SPECS,
  EFFORT_THUMB_SIZE,
  EFFORT_TRACK_HEIGHT,
  EffortStarSpec,
  HeaderTopLightState,
  HomeComposerLightState,
  LOCAL_HOST_ID,
  SESSIONS_HEADER_SHADOW_ROOM,
  ConversationRowDataSource,
  RowListDataSource,
  SessionGroupDataSource,
  TAB_HOME,
  TAB_ME,
  TAB_SESSIONS,
  TAB_TASKS
} from './MobileModels';
import type { ConversationEntry, ConversationPart, ConversationRow, MeRow, ModelProviderGroup, SessionGroup, SettingRow, TaskRow, TurnChangeAnchor } from './MobileModels';
import { HomeSendButton, PressSurface, SessionAddButton } from './MobileControls';
import {
  AmbientBackdrop,
  DefaultAccountAvatar,
  EmptyCard,
  SectionTitle,
  WebEmptyCard
} from './MobileWidgets';
import {
  actionError,
  bottomActionTransition,
  busyEnterSteers,
  cachedPermissionOptionsForDisk,
  clockLabel,
  compactionHasSummary,
  compactionInfoValid,
  conversationBodyFontSize,
  conversationCodeFontSize,
  conversationEntryHasContent,
  effortDisplayName,
  effortTimeHaptic,
  experimentalPluginModules,
  generalChoiceText,
  generalGroupIconKind,
  generalGroupLabel,
  generalGroupSummary,
  generalItemHint,
  generalItemLabel,
  generalItemSummary,
  generalSettingVisible,
  greeting,
  greetingForHour,
  headsetVoiceEnabled,
  headsetVoiceText,
  compactHomeViewport,
  homeComposerTopY,
  homeStagedMeta,
  hostIdValue,
  hostStatusColor,
  hostStatusLabel,
  isChangeAnchorItem,
  isChangeRecordItem,
  isToolChangeAnchorItem,
  isImageStaged,
  isSubagentSession,
  joinConversationText,
  messageTime,
  activityDetail,
  activitySummary,
  isCommandTool,
  newConversationEntry,
  pathKey,
  permissionOptionsFromCache,
  sameConversationEntry,
  samePermissionOptionList,
  sameWorkflowInfo,
  sessionCwdLabel,
  sessionHasStartedEvidence,
  sessionTitle,
  sessionVisibleInMobileList,
  setAccountBrowserLogin,
  speechText,
  subagentItemTitle,
  tabBarIconColor,
  tabFromIndex,
  tabTimeHaptic,
  themePreferenceInSnapshot,
  timeLabel,
  timeText,
  toggleHeadsetVoice,
  walletListText,
  workflowInfoValid,
  workspaceTail
} from './MobileHelpers';

class ConversationFrame extends FrameCallback {
  private readonly run: () => void;

  constructor(run: () => void) {
    super();
    this.run = run;
  }

  onFrame(_frameTime: number): void {
    this.run();
  }
}

/** 会话行按下预读的触摸阈值：移动/长按即失效，只保留为原 onClick 加速。 */
const PRESS_PREFETCH_LONG_MS: number = 480;
const PRESS_PREFETCH_SLOP: number = 12;
const PRESS_PREFETCH_RELEASE_IDLE_MS: number = 200;

/** 浮层防触摸穿透：只拦截与开层手势同一落点的连续第二击，不同落点不等待。 */
const SHEET_GUARD_RADIUS_VP: number = 48;
const SHEET_GUARD_WINDOW_MS: number = 320;
const SHEET_GUARD_PRESS_MAX_MS: number = 600;

/** 输入区控件的焦点恢复：只给原本展开键盘的输入框留下一次性凭据，不轮询、不强制弹起已收起的键盘。 */
const COMPOSER_INPUT_ID_HOME: string = 'mobileHomeComposerInput';
const COMPOSER_INPUT_ID_CONVERSATION: string = 'mobileConversationComposerInput';
const COMPOSER_FOCUS_NONE: string = '';
const COMPOSER_FOCUS_HOME: string = 'home';
const COMPOSER_FOCUS_CONVERSATION: string = 'conversation';
const COMPOSER_FOCUS_RESTORE_DELAY_MS: number = 72;

/** 会话多行输入：字号 16fp，行高 22vp，上下各 11vp 内边距使首行仍占 44vp。 */
const COMPOSER_EDITOR_LINE_HEIGHT: number = 22;
const COMPOSER_EDITOR_VERTICAL_PADDING: number = 11;
const COMPOSER_EDITOR_BASE_HEIGHT: number = COMPOSER_EDITOR_LINE_HEIGHT + COMPOSER_EDITOR_VERTICAL_PADDING * 2;
/** 键盘展开/收起时普通手机可见约 5 / 7 行，超出由原生文本域内部滚动。 */
const COMPOSER_EDITOR_IME_LINES: number = 5;
const COMPOSER_EDITOR_REST_LINES: number = 7;
/** 首页软键盘展开时输入区高度（vp），约 2-3 行；默认空白态仍沿用原高度。 */
const HOME_COMPOSER_INPUT_IME_HEIGHT: number = 80;

/** 消息内嵌图片缩略图最大显示框（vp）；实际宽高由 MobileThumbnail 按 imageAspect 在框内等比收敛。 */
const MESSAGE_SINGLE_IMAGE_WIDTH_VP: number = 190;
const MESSAGE_SINGLE_IMAGE_HEIGHT_VP: number = 170;
const MESSAGE_THUMBNAIL_WIDTH_VP: number = 96;
const MESSAGE_THUMBNAIL_HEIGHT_VP: number = 108;
const MESSAGE_THUMBNAIL_GAP_VP: number = 6;
const TOOL_THUMBNAIL_WIDTH_VP: number = 200;
const TOOL_THUMBNAIL_HEIGHT_VP: number = 148;
/** 会话列表左右各 16vp，用户气泡最大占行宽 82%，左右内边距各 15vp。 */
const MESSAGE_LIST_SIDE_PADDING_VP: number = 32;
const MESSAGE_BUBBLE_PADDING_VP: number = 30;
const MESSAGE_BUBBLE_MAX_WIDTH_RATIO: number = 0.82;
const MESSAGE_IMAGE_MIN_WIDTH_VP: number = 40;
const FALLBACK_SHELL_WIDTH_VP: number = 440;

/** 输入建议：主机引用查询防抖、候选上限与建议身份分隔符。 */
const MOBILE_SUGGESTION_DEBOUNCE_MS: number = 160;
const MOBILE_SUGGESTION_REFERENCE_LIMIT: number = 20;
const MOBILE_SUGGESTION_SEPARATOR: string = '\u0001';

/** 底部模型/权限浮层打开时临时锁住底层视口；关闭后等待输入法回弹，超时即恢复完整视口。 */
const IME_UNDERLAY_RESTORE_TIMEOUT_MS: number = 600;

/** 星尘流动优先请求 120Hz，由 RenderService 原生 translate 动画驱动。 */
const EFFORT_STAR_FRAME_RATE_RANGE: ExpectedFrameRateRange = { expected: 120, min: 120, max: 120 };
/** 星尘亮度闪烁的低频画布刷新间隔：仅更新透明度纹理，不驱动位移。 */
const EFFORT_STAR_TWINKLE_INTERVAL_MS: number = 100;

interface MobileSessionLaunch {
  action: string;
  sessionId: string;
  hostId: string;
  refreshing: boolean;
}

@Observed
class MobileTextDraft {
  text: string = '';
  version: number = 0;
  /** 草稿最近一次确认的光标位置；-1 表示未记录，恢复时落到末尾。 */
  caret: number = -1;
  /** 该草稿上次由原生多行编辑器测得的额外高度，切会话或重开时立即还原。 */
  editorExtra: number = 0;
  /** 程序改写正文后等待下一帧恢复光标，期间忽略迟到的旧 selection。 */
  caretPending: boolean = false;
  caretPendingFocused: boolean = false;
  private requestId: string = '';
  private requestFiles: string = '';
  /** 草稿归属（仅内存）：用于草稿恢复按主机与会话隔离存取。 */
  draftHost: string = '';
  draftSession: string = '';
  /** 恢复时带附件但附件未随恢复保留；用户重新添加附件前保持提示位。 */
  restoredNeedsAttachments: boolean = false;
  /** 当前草稿是否持有待发附件；由匹配快照或附件增删事件维护。 */
  draftHasAttachments: boolean = false;
  /** 附件状态是否已由匹配快照或附件事件确认，热路径不读 Hub。 */
  draftAttachmentKnown: boolean = false;

  markEdited(): void {
    this.version++;
    this.requestId = '';
  }

  promptId(hub: SessionHub, files: string = ''): string {
    if (!this.requestId || this.requestFiles !== files) {
      this.requestId = hub.newPromptId();
      this.requestFiles = files;
    }
    return this.requestId;
  }

  clearPromptKey(): void {
    this.requestId = '';
    this.requestFiles = '';
  }

  edit(next: string): void {
    if (next !== this.text) {
      this.markEdited();
      this.text = next;
    }
  }

  acknowledge(version: number): boolean {
    if (this.version === version) {
      this.edit('');
      this.caret = -1;
      this.editorExtra = 0;
      this.caretPending = false;
      return true;
    }
    return false;
  }
}

@Observed
class MobileHomeDraft extends MobileTextDraft {
  files: PickedFile[] = [];
  goal: string = '';
  plan: boolean = false;
  retrySession: string = '';
  workspace: string = '';
  goalRounds: number = 0;
  appliedPlan: boolean = false;
  appliedPreset: string = '';
  /** 首页下一条新会话临时选定的 Agent 预设；空串沿用 Host 默认，仅在本次创建时生效。 */
  agentPreset: string = '';
  /** 当前 retrySession 创建时使用的 Agent 预设，用于阻止重试复用不匹配预设的会话。 */
  createdAgentPreset: string = '';

  promptId(hub: SessionHub, files: string = ''): string {
    const scope: string = `${files.length}:${files}\u0001${this.goal.length}:${this.goal}\u0001${this.goalRounds}`;
    return super.promptId(hub, scope);
  }
}

/** 拖动滑杆时直接更新 Row 的渲染变换，避免触发 MobileShell 整页重建与逐帧布局。 */
class MobileEffortTranslateUpdater extends AttributeUpdater<RowAttribute> {
  private readonly readX: () => number;
  private currentX: number = 0;

  constructor(readX: () => number) {
    super();
    this.readX = readX;
  }

  applyNormalAttribute(instance: RowAttribute): void {
    const x: number = this.readX();
    this.currentX = x;
    instance.translate({ x: x, y: 0 });
  }

  applyX(x: number): void {
    if (Math.abs(x - this.currentX) < 0.01) {
      return;
    }
    const attr: RowAttribute | undefined = this.attribute;
    if (attr !== undefined && attr !== null) {
      this.currentX = x;
      attr.translate({ x: x, y: 0 });
    }
  }
}

/** 按键只影响输入行。按钮材质与弹簧动画仅在可发送状态变化时更新。 */
@Component
struct ConversationSendButton {
  @Prop ready: boolean = false;
  @Prop tint: string = '';
  /** 常驻节点：收起时仅隐藏并脱离命中，避免键盘弹出瞬间重建材质按钮。 */
  @Prop composerExpanded: boolean = true;
  onControlTouch: (event: TouchEvent) => void = (_event: TouchEvent): void => {};
  submit: () => void = (): void => {};

  build() {
    Button({ type: ButtonType.Circle }) {
      SymbolGlyph($r('sys.symbol.arrow_up'))
        .fontSize(18)
        .fontWeight(600)
        .fontColor([Color.White])
    }
    .width(40)
    .height(40)
    .backgroundColor($r('sys.color.brand'))
    .systemMaterial(tintedMaterial('thick', true, this.tint, true))
    .accessibilityText('发送消息')
    .focusOnTouch(false)
    .onTouch((event: TouchEvent): void => { this.onControlTouch(event); })
    .enabled(this.composerExpanded && this.ready)
    .opacity(this.ready ? 1 : 0.35)
    .scale({ x: this.ready ? 1 : 0.92, y: this.ready ? 1 : 0.92 })
    .animation({ duration: 240, curve: curves.springMotion(0.34, 0.78) })
    .clickEffect({ level: ClickEffectLevel.LIGHT, scale: PRESS_SCALE_SMALL })
    .responseRegion({ x: -3, y: -3, width: 46, height: 46 })
    .visibility(this.composerExpanded ? Visibility.Visible : Visibility.None)
    .hitTestBehavior(this.composerExpanded ? HitTestMode.Default : HitTestMode.None)
    .onClick(() => {
      this.submit();
    })
  }
}

/**
 * 输入卡内的待发附件预览：图片显示 90vp 圆角缩略图，文件与加载失败的图片回退为文件名卡片。
 * 只持有本地临时 URI（不持有/不持久化编码内容），同一对象键下图片源不变时不重复解码。
 */
@Component
struct MobileAttachmentPreview {
  @Prop source: string = '';
  @Prop attachmentName: string = '';
  @Prop attachmentMeta: string = '';
  @Prop isImage: boolean = false;
  onRemove: () => void = (): void => {};
  /** 供父级在按下前记录编辑态，避免控件触摸把焦点/软键盘带走。 */
  onRemoveTouch: (event: TouchEvent) => void = (_event: TouchEvent): void => {};
  @State private previewFailed: boolean = false;

  private showImage(): boolean {
    return this.isImage && !this.previewFailed && this.source.length > 0;
  }

  build() {
    Stack({ alignContent: Alignment.TopEnd }) {
      if (this.showImage()) {
        Image(this.source)
          .width(90)
          .height(90)
          .objectFit(ImageFit.Cover)
          .borderRadius(RADIUS_TILE)
          .sourceSize({ width: 270, height: 270 })
          .backgroundColor(Light.SURFACE_ALT)
          .onError(() => {
            this.previewFailed = true;
          })
      } else {
        Column({ space: 4 }) {
          Row() {
            SymbolGlyph(this.isImage ? $r('sys.symbol.picture') : $r('sys.symbol.doc_text'))
              .fontSize(15)
              .fontColor([Light.ACCENT])
          }
          .width(24)
          .height(24)
          .borderRadius(8)
          .backgroundColor(Light.ACCENT_SOFT)
          .justifyContent(FlexAlign.Center)
          Text(this.attachmentName)
            .fontSize(11)
            .lineHeight(13)
            .fontWeight(500)
            .fontColor(Light.TEXT)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .width('100%')
            .textAlign(TextAlign.Start)
          if (this.attachmentMeta.length > 0) {
            Text(this.attachmentMeta)
              .fontSize(10)
              .lineHeight(12)
              .fontColor(Light.TEXT_TERTIARY)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .width('100%')
              .textAlign(TextAlign.Start)
          }
        }
        .width(150)
        .height(90)
        .padding({ left: 9, right: 9, top: 7, bottom: 7 })
        .borderRadius(RADIUS_TILE)
        .backgroundColor(Light.SURFACE_ALT)
        .border({ width: 0.5, color: Light.TILE_BORDER })
        .alignItems(HorizontalAlign.Start)
        .justifyContent(FlexAlign.Start)
      }
      Button({ type: ButtonType.Circle }) {
        SymbolGlyph($r('sys.symbol.xmark'))
          .fontSize(13)
          .fontWeight(600)
          .fontColor([Color.White])
      }
      .width(24)
      .height(24)
      .backgroundColor('#B3444444')
      .border({ width: 0.5, color: Light.BORDER })
      .shadow({ radius: 4, color: Light.SHADOW_SOFT, offsetX: 0, offsetY: 1 })
      .responseRegion({ x: -8, y: -8, width: 40, height: 40 })
      .margin({ top: 4, right: 4 })
      .focusOnTouch(false)
      .clickEffect({ level: ClickEffectLevel.LIGHT, scale: PRESS_SCALE_SMALL })
      .accessibilityText($r('app.string.action_delete'))
      .onTouch((event: TouchEvent): void => { this.onRemoveTouch(event); })
      .onClick(() => {
        this.onRemove();
      })
    }
  }
}

/** 建议状态只下发给独立浮层组件，避免逐键写 MobileShell @State 触发整页重建。 */
class MobileSuggestionBridge {
  private sink: ((items: MobileSuggestion[]) => void) | undefined = undefined;
  private pending: MobileSuggestion[] = [];
  private visible: boolean = false;

  bind(sink: (items: MobileSuggestion[]) => void): void {
    this.sink = sink;
    sink(this.pending);
  }

  unbind(): void {
    this.sink = undefined;
  }

  show(items: MobileSuggestion[]): void {
    this.pending = items;
    this.visible = items.length > 0;
    const sink: ((items: MobileSuggestion[]) => void) | undefined = this.sink;
    if (sink !== undefined) {
      sink(items);
    }
  }

  hide(): void {
    if (!this.visible && this.pending.length === 0) {
      return;
    }
    this.show([]);
  }
}

@Component
struct ConversationSuggestionOverlay {
  bridge: MobileSuggestionBridge = new MobileSuggestionBridge();
  @Prop lift: number = 0;
  onPick: (item: MobileSuggestion) => void = (_item: MobileSuggestion): void => {};
  onClose: () => void = (): void => {};
  @State private suggestions: MobileSuggestion[] = [];

  aboutToAppear(): void {
    this.bridge.bind((items: MobileSuggestion[]): void => {
      this.suggestions = items;
    });
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      if (this.suggestions.length > 0) {
        MobileSuggestions({
          items: this.suggestions,
          onPick: (item: MobileSuggestion): void => { this.onPick(item); },
          onClose: (): void => { this.onClose(); }
        })
      }
    }
    .width('100%')
    .height('100%')
    .padding({ left: 12, right: 12, bottom: this.lift })
    .zIndex(1)
    .hitTestBehavior(HitTestMode.Transparent)
  }
}

@Component
export struct MobileShell {
  /** 当前是否显示原生界面（由 WebApp 按界面风格传入）；隐藏时保留状态 */
  @Prop @Watch('onActiveChanged') active: boolean = false;
  /** 本机 Host 启动 URL（含 token；由 WebApp 透传，不落盘、不打印） */
  @Prop @Watch('onLaunchUrlChanged') launchUrl: string = '';
  @Prop hostBootError: string = '';
  /** 应用外观是否深色（仅作占位，视觉主要用系统语义色） */
  /** 底部系统避让高度（vp）；WebApp 已持有该读数，原生壳沿用同一安全区 */
  @Prop bottomInset: number = 0;
  /** 软键盘是否打开（由 WebApp 的 avoidAreaChange 同步）；打开时隐藏底部四页签 */
  @Prop @Watch('onComposerKeyboardChanged') keyboardOpen: boolean = false;
  /** 华为账号中心浮层当前是否打开（由 WebApp 同步）；系统返回优先关闭它 */
  @Prop @Watch('onPendingGuardChanged') huaweiAccountOpen: boolean = false;
  /** 云同步浮层当前是否打开（由 WebApp 同步）；系统返回优先关闭它 */
  @Prop @Watch('onPendingGuardChanged') cloudSyncOpen: boolean = false;
  /** 切换到另一套界面风格（由 WebApp 落盘并切换可见性） */
  onSwitchStyle: (style: string) => void = (_style: string): void => {};
  /** 通知宿主重新断言状态栏外观（明亮/暗黑主题切换后同步系统栏） */
  onNeedLightChrome: () => void = (): void => {};
  /** 打开宿主原生云同步/云备份面板 */
  onOpenCloudSync: () => void = (): void => {};
  /** 请求 WebApp 关闭华为账号中心浮层 */
  onCloseHuaweiAccount: () => void = (): void => {};
  /** 请求 WebApp 关闭云同步浮层 */
  onCloseCloudSync: () => void = (): void => {};
  /** 打开原生恢复页（Host 启动失败时仍可用的本地修复入口） */
  onOpenRecovery: () => void = (): void => {};
  /** 打开原生问题反馈面板（与关于DSHM 同一套 Sheet 形态） */
  onOpenFeedback: () => void = (): void => {};

  @StorageProp(KEY_ACTIVE_HOST_ID) @Watch('onActiveHostStorageChanged') activeHostId: string = '';
  @StorageProp(KEY_ACTIVE_HOST_NAME) activeHostName: string = '';
  /** 本机 Host 沙箱默认工作区（EntryAbility 从 host-ready.json 发布） */
  @StorageProp(KEY_LOCAL_HOST_WORKSPACE) localHostWorkspace: string = '';
  @StorageProp(KEY_NATIVE_DARK) @Watch('onNativeDarkChanged') private nativeDark: boolean = false;
  @State private tabsThemeDark: boolean = false;
  @StorageProp(KEY_THEME_MODE) @Watch('onThemeModeChanged') private themeModeSetting: string = 'system';
  @State private themeModeLabel: string = '跟随系统';
  @StorageProp(KEY_APP_FOREGROUND) @Watch('onAppForeground') private appForegroundTick: number = 0;
  @StorageProp(KEY_APP_FOREGROUND_ACTIVE) @Watch('onForegroundActiveChanged')
  private appForegroundActive: boolean = true;
  @StorageProp('dshBackTick') @Watch('onShellBackTick') private shellBackTick: number = 0;
  /** WebApp 转交的快捷方式动作（phone 原生界面不加载 Web DOM，改由本壳执行）。 */
  @StorageProp('dshNativeLaunchAction') @Watch('onNativeLaunchActionChanged')
  private nativeLaunchAction: string = '';
  private pendingNativeLaunch: MobileSessionLaunch | undefined = undefined;

  @State private snap: HubSnapshot = SessionHub.shared().snapshot();
  /** API 26 沉浸光感可用（不可用时回退到渐变/模糊兜底样式） */
  @State private materialSupported: boolean = false;
  @State @Watch('onChromeLayoutChanged') private tab: string = TAB_HOME;
  @State @Watch('onChromeLayoutChanged') private detailOpen: boolean = false;
  // 根页签仅在自身需要避让时更新。进出详情不重新配置整条悬浮栏。
  @State private rootKeyboardOpen: boolean = false;
  @State private shellWidth: number = 440;
  /** 根容器实际高度（vp）：由根 onAreaChange 更新，键盘展开时用于记录可编辑视口高度。 */
  private shellHeight: number = 0;
  @State private imeUnderlayHeight: number = 0;
  private imeUnderlayTimer: number = -1;
  /** 展开/收起的思考与工具行（按条目/工具 id 记录）。 */
  @State private chatViewMode: string = 'detailed';
  @State private chatFinalOnly: boolean = false;
  @State private chatDeferFold: boolean = false;
  @State private chatCompactUsage: boolean = false;
  @State private showCodeWork: boolean = true;
  @State private chatTextFamily: string = '';
  @State private chatCodeFamily: string = 'monospace';
  @State private chatTerminalFamily: string = 'monospace';
  @State private expandedTurns: string[] = [];
  @State private latestAssistantId: string = '';
  private detailFirstVisible: number = 0;
  private detailListViewport: number = 0;
  private liveAssistantGrow: () => void = (): void => { this.onLiveAssistantGrow(); };
  private historyTouch: boolean = false;
  private historyGesture: boolean = false;
  private historyReachedStart: boolean = false;
  private olderRequestKey: string = '';
  private olderTicket: number = 0;
  private historyMotion: number = 0;
  private jumpAnchorId: string = '';
  @State private expandedReasons: string[] = [];
  @State private expandedTools: string[] = [];
  /** 会话详情是否停在底部；停在底部时新消息自动跟随，否则只提示有新内容。 */
  private detailAtBottom: boolean = true;
  private detailScrolling: boolean = false;
  @State private detailHasNew: boolean = false;
  /** 长会话从末尾布局：贴底时由 List 自己跟随系统 RESIZE 动画，短对话仍从顶部排列。 */
  @State private detailStackFromEnd: boolean = false;
  /** 当前会话内容是否已超出一屏；只在贴底稳定后更新，避免滚动中切换布局。 */
  private detailHasOverflow: boolean = false;
  // IME 已经持有编辑中的正文。逐键只写草稿，避免把文本再送回 TextInput 触发第二次布局。
  private sessionInput: MobileTextDraft = new MobileTextDraft();
  @State private editorRevision: number = 0;
  @State private sessionHasText: boolean = false;
  @State private sessionMissingAttachments: boolean = false;
  @State private homeInput: MobileHomeDraft = new MobileHomeDraft();
  private sessionDrafts: Map<string, MobileTextDraft> = new Map<string, MobileTextDraft>();
  private homeDrafts: Map<string, MobileHomeDraft> = new Map<string, MobileHomeDraft>();
  /** 草稿恢复存储：挂载后异步打开；未就绪时保持原有内存草稿行为。 */
  private mobileDraftStore: MobileDraftStore | undefined = undefined;
  private mobileDraftOpenToken: number = 0;
  private composerKey: string = '';
  private composerHost: string = '';
  private composerSession: string = '';
  /** 输入区控件被按下时的焦点恢复凭据：仅对原本展开键盘且上下文未变的输入框按需恢复。 */
  private composerFocusTarget: string = COMPOSER_FOCUS_NONE;
  private composerFocusContext: string = '';
  private composerFocusToken: number = 0;
  private composerFocusTimer: number = -1;
  private homeComposerFocused: boolean = false;
  private conversationComposerFocused: boolean = false;
  /** 已选会话输入框 @ 引用 / 命令技能建议：全部为普通字段，逐键不写 @State。 */
  private suggestionBridge: MobileSuggestionBridge = new MobileSuggestionBridge();
  private suggestionTicket: number = 0;
  private suggestionTimer: number = -1;
  private suggestionTrigger: string = '';
  private suggestionStart: number = -1;
  private suggestionEnd: number = -1;
  private suggestionQuery: string = '';
  private suggestionRaw: string = '';
  private suggestionOwnerKey: string = '';
  private suggestionOwnerHost: string = '';
  private suggestionOwnerGeneration: number = -1;
  private suggestionDraft: MobileTextDraft | undefined = undefined;
  private suggestionDraftVersion: number = -1;
  private suggestionSignature: string = '';
  private suggestionDismissed: string = '';
  private suggestionItems: MobileSuggestion[] = [];
  private suggestionItemSignature: string = '';
  /** 会话多行编辑器：原生 TextArea 真实布局行数换算出的增量高度，仅行数变化时写状态。 */
  @State private conversationEditorExtra: number = 0;
  private conversationEditorController: TextAreaController = new TextAreaController();
  private conversationEditorMeasurePending: boolean = false;
  /** 系统相机/选图/文件选择器与权限设置进行中：保留凭据，回到前台/返回后恢复，不抢弹窗焦点。 */
  private systemPickerActive: boolean = false;
  private dictationPermissionDialogOpen: boolean = false;
  /** 本端已确认发出首条提示词（含离线待发）的会话：Host 列表刷新前也立即出现在列表。 */
  private locallyStartedSessions: string[] = [];
  /** 会话输入栏与首页输入卡共用语音听写：识别中的文本只在内存预览，停止后一次性写入各自草稿。 */
  @State private dictationState: string = MOBILE_DICTATION_IDLE;
  @State private dictationPreview: string = '';
  private dictation: MobileDictationController | undefined = undefined;
  private dictationToken: number = 0;
  private dictationBaseText: string = '';
  private dictationTargetHost: string = '';
  private dictationTargetSession: string = '';
  private dictationTargetKey: string = '';
  private dictationTargetDraft: MobileTextDraft | undefined = undefined;
  private dictationTargetHome: boolean = false;
  /** 首页草稿预览回滚/提交时忽略一次原生输入框回流，避免误把程序同步当成用户编辑。 */
  private homeDraftEchoPending: boolean = false;
  private homeDraftEchoText: string = '';
  /** 麦克风权限被拒/受限后置位：下次点按语音按钮由用户主动确认重新授权，不连弹、不自动跳设置。 */
  private dictationPermissionBlocked: boolean = false;
  private dictationPermissionBusy: boolean = false;
  private dictationPermissionToken: number = 0;
  private dictationPermissionHome: boolean = false;
  @State private sending: boolean = false;
  @State private notice: string = '';
  @State private sessionGroups: SessionGroup[] = [];
  private sessionGroupSource: SessionGroupDataSource = new SessionGroupDataSource();
  /** 已读自动确认：新进入会话的手动提醒清除标记、当前会话与界面侧去重（Host 仍二次校验）。 */
  private readingEnteredSessionId: string = '';
  private readingAckSelected: string = '';
  private readingAckAttempt: string = '';
  private readingAckBusy: boolean = false;
  private conversationRowSource: ConversationRowDataSource = new ConversationRowDataSource();
  private taskRunSource: RowListDataSource<TaskRow> = new RowListDataSource<TaskRow>();
  private taskSubSource: RowListDataSource<TaskRow> = new RowListDataSource<TaskRow>();
  private taskTrajSource: RowListDataSource<TaskRow> = new RowListDataSource<TaskRow>();
  /** 任务页展示用计数：显式 @State 才能在派生缓存命中时仍被 ArkUI 订阅重绘 */
  @State private taskRunningCount: number = 0;
  @State private taskActiveSubagentCount: number = 0;
  @State private taskSubagentRowCount: number = 0;
  @State private taskSubagentListCount: number = 0;
  @State private taskTrajectoryCount: number = 0;
  @State private taskHistoryCount: number = 0;
  @State private taskHistoryExpanded: boolean = false;
  private meGeneralSource: RowListDataSource<MeRow> = new RowListDataSource<MeRow>();
  /** 我的页通用设置分组是否有行：显式 @State 才能在派生缓存命中时仍被 ArkUI 订阅重绘 */
  @State private meDisplayVisible: boolean = false;
  @State private meChatVisible: boolean = false;
  @State private meConversationVisible: boolean = false;
  @State private meGeneralVisible: boolean = false;
  private settingRowSource: RowListDataSource<SettingRow> = new RowListDataSource<SettingRow>();
  private taskRunSig: string = '';
  private taskSubSig: string = '';
  private taskTrajSig: string = '';
  private meGeneralSig: string = '';
  private settingRowSig: string = '';

  @State private hosts: MobileHostInfo[] = [];
  @State private localName: string = '本机';
  @State private hostsLoading: boolean = false;
  @State private hostsError: string = '';
  @State private hostsChecking: boolean = false;
  @State private hostPickerOpen: boolean = false;
  @State private connectBusy: boolean = false;

  /** 已登录 DeepSeek 账号概览（我的页顶部卡片 + 账号管理浮层） */
  @State private account: AccountOverview = emptyAccountOverview();
  @State private accountLoading: boolean = false;
  @State private accountLoaded: boolean = false;
  @State private accountEntered: boolean = false;
  @State private accountAvatarFailed: boolean = false;
  @State private accountNote: string = '';
  @State private accountSignOutBusy: boolean = false;
  @State private accountSignInBusy: boolean = false;
  /** 用户主动发起的登录流程（用于自动打开发送授权页一次）。 */
  private accountSignInFlow: boolean = false;
  private accountAutoOpenUrl: string = '';
  private accountPollTimer: number = -1;
  /** 内嵌 DeepSeek 登录页（系统浏览器不可用或回调失败时的备用通道）。 */
  @State private accountWebUrl: string = '';
  @State private accountWebLoading: boolean = false;
  private accountWebController: webview.WebviewController = new webview.WebviewController();
  /** 账号管理子页（应用内登录）是否已挂载，用于退出时保留滑动动画。 */
  @State private accountWebPresent: boolean = false;
  /** 功能 Sheet：'' | model | permission | commands | files */
  @State @Watch('onModelFlowSheetChanged') private sheet: string = '';
  /** 最近一次真正展示功能浮层的时间戳：弹出瞬间防触摸穿透的时间边界（开层手势松开时刻） */
  private featureSheetShownAt: number = 0;
  /** 开层手势按下的屏幕落点（vp）：只拦截同一落点附近的连续第二击，其它位置立即可操作 */
  private sheetGuardX: number = -1;
  private sheetGuardY: number = -1;
  private sheetGuardArmed: boolean = false;
  /** 页面根容器被动旁听到的最近一次按下位置与时刻，供开层时识别手势边界；不消费事件 */
  private shellTouchX: number = -1;
  private shellTouchY: number = -1;
  private shellTouchDownAt: number = 0;
  @State private currentModelProvider: string = '';
  @State private currentModelId: string = '';
  @State private currentModelName: string = '';
  @State private currentModelEffort: string = '';
  @State private modelPickProvider: string = '';
  @State @Watch('onModelFlowStateChanged') private modelPickModel: string = '';
  /** 选择模型列表是否展开；false 时浮层首页直接显示当前模型的思考强度滑块。 */
  @State @Watch('onModelFlowStateChanged') private modelPickShowList: boolean = false;
  @State private modelPickName: string = '';
  @State private modelPickEfforts: string[] = [];
  @State private modelPickEffort: string = '';
  /** 思考强度滑块连续位置（0..档位数-1）；仅驱动渲染变换，不再作为 @State 触发整页重建。 */
  private modelPickEffortPos: number = 0;
  @State private effortSliderWidth: number = 0;
  private effortDragging: boolean = false;
  @State private effortPressed: boolean = false;
  @State private effortLabelScale: number = 1;
  @State private effortBadgeSweep: number = 1;
  /** 最高档提示收束成光带，再向两侧展开模型名。 */
  @State private effortHintOpacity: number = 0;
  @State private effortHintScale: number = 1;
  @State private effortModelOpacity: number = 1;
  @State private effortModelScale: number = 1;
  @State private effortModelShift: number = 0;
  @State private effortBeamOpacity: number = 0;
  @State private effortBeamSpread: number = 0;
  private effortThumbUpdater: MobileEffortTranslateUpdater =
    new MobileEffortTranslateUpdater((): number => this.effortThumbTranslateX());
  private effortStarClipUpdater: MobileEffortTranslateUpdater =
    new MobileEffortTranslateUpdater((): number => this.effortFillTranslateX());
  private effortFillBlueUpdater: MobileEffortTranslateUpdater =
    new MobileEffortTranslateUpdater((): number => this.effortFillTranslateX());
  private effortFillMaxUpdater: MobileEffortTranslateUpdater =
    new MobileEffortTranslateUpdater((): number => this.effortFillTranslateX());
  private effortTapReady: boolean = false;
  private effortTapStarted: number = 0;
  private effortTapDuration: number = 0;
  private effortTapFrom: number = 0;
  private effortSnapAnimator: AnimatorResult | undefined = undefined;
  private effortLastHapticAt: number | undefined = undefined;
  private effortHintTimer: number = -1;
  private effortTitleGen: number = 0;
  private effortStarSettings: RenderingContextSettings = new RenderingContextSettings(true);
  private effortStarCtx: CanvasRenderingContext2D = new CanvasRenderingContext2D(this.effortStarSettings);
  private effortStarCanvasWidth: number = 0;
  private effortStarCanvasHeight: number = EFFORT_TRACK_HEIGHT;
  private effortStarCanvasReady: boolean = false;
  @State private effortStarFlowOn: boolean = false;
  private effortStarPhase: number = 0;
  private effortStarLastTick: number = 0;
  private effortStarTwinkleTimer: number = -1;
  /** 星尘静态几何缓存：半径、纵向比例、相位偏移与闪烁基角的正余弦，首次绘制构建后逐帧只读。 */
  private effortStarRadii: number[] = [];
  private effortStarYRatio: number[] = [];
  private effortStarOffsets: number[] = [];
  private effortStarTwinkleCos: number[] = [];
  private effortStarTwinkleSin: number[] = [];
  /** 随画布高度重算的星尘中心 Y 缓存，避免逐帧重复计算。 */
  private effortStarCenterY: number[] = [];
  private effortStarLayoutHeight: number = -1;
  private effortAutoSaveTimer: number = -1;
  private pendingEffortSave: (() => void) | undefined = undefined;
  private effortPanInitial: number = 0;
  /** 模型设置串行写入队列：自动保存与“设为默认”共用，避免并发写设置 revision 冲突。 */
  private saveChain: Promise<void> = Promise.resolve();
  private desiredKey: string = '';
  private desiredProvider: string = '';
  private desiredModelId: string = '';
  private desiredName: string = '';
  private desiredEffort: string = '';
  private desiredMode: string = '';
  private lastSavedKey: string = '';
  /** 乐观更新：先刷新 UI，再等 Host 确认；失败时回滚到最近一次 Host 确认值并提示。 */
  private lastGoodProvider: string = '';
  private lastGoodModelId: string = '';
  private lastGoodName: string = '';
  private lastGoodEffort: string = '';
  @State private optimisticDefaultActive: boolean = false;
  private optimisticDefaultProvider: string = '';
  private optimisticDefaultModelId: string = '';
  private optimisticDefaultName: string = '';
  private optimisticDefaultEffort: string = '';
  @State private modelDefaultBusy: boolean = false;
  @State private modelDefaultDone: boolean = false;
    private modelDefaultCloseTimer: number = -1;
  private modelDefaultGen: number = 0;
  private effortPanStartPos: number = 0;
  @State private attachBusy: boolean = false;
  /** 首页输入卡暂存的本地附件（发送时才创建会话并上传）。 */
  @State private homeAttachBusy: boolean = false;
  /** 首页下一条新会话的会话指令：计划模式与长期目标。 */
  @State private homeGoalDraft: string = '';
  @State private sessionGoalBusy: boolean = false;
  @State private goalRoundsDraft: string = '';
  @State private planSwitchBusy: boolean = false;
  @State private pendingApprovalTicket: number = -1;
  private inlineParent: string = '';
  private inlineHost: string = '';
  @State private activeChildTitle: string = '';
  private jobDetailMounted: boolean = false;
  @State private actionItem: SessionListItem | undefined = undefined;
  private actionHost: number = -1;
  private actionTicket: number = 0;
  private exportSessionId: string = '';
  private exportTyped: boolean = false;
  private exportZip: boolean = false;
  private exportDraft: MobileTextDraft | undefined = undefined;
  private exportDraftVersion: number = -1;
  private turnPanelOwner: string = '';
  private turnPanelGeneration: number = -1;
  @State private locatedEntryId: string = '';
  private locateEpoch: number = 0;
  private locateTimer: number = -1;
  private forking: boolean = false;
  private editingGoalId: string = '';
  private editingGoalRevision: number = 0;
  @State private scanMode: string = '';
  private scanRequestId: number = 0;
  private scanHost: string = '';
  private scanGeneration: number = -1;
  private scanSession: string = '';
  private scanDraft?: MobileTextDraft;
  private scanHome: boolean = false;
  private captureTarget?: MobileTextDraft;
  private captureGeneration: number = -1;
  private goalSession: string = '';
  private goalHost: string = '';
  private goalGeneration: number = -1;
  private goalRequest: number = 0;
  @State private goalActionPendingKeys: string[] = [];
  @State private homeToolsVisible: boolean = false;
  @State private chatToolsVisible: boolean = false;
  /** 添加菜单逐项入场进度（0..6）。 */
  @State private composerRevealStep: number = 0;
  private composerRevealTimer: number = -1;
  /** 模型设置 / 会话模式浮层内容的整体入场动画开关。 */
  @State private sheetReveal: boolean = false;
  private sheetRevealTimer: number = -1;
  @State private modelTarget: string = 'session';
  /** 从模型设置进入的“选择默认模型”子页：标题与返回行为按子页处理。 */
  @State private modelFromSettings: boolean = false;
  /** 设置子页标识（设置项已整合到“我的”页，不再有抽屉里的设置中心首页）。 */
  @State private settingsTab: string = '';
  /** 模型设置子页标识：'' = 首页，models = 可用模型，add = 添加模型方式选择，providers = 第三方模型提供商，credentials = 自定义模型 API。 */
  @State @Watch('onModelFlowStateChanged') private modelsPage: string = '';
  /** 通用设置当前浮窗对应的 Host 分组标题（如 ui-theme / ui-chat），每个分组一个独立浮窗。 */
  @State @Watch('onGeneralPageChanged') private generalPage: string = '';
  /** 通用设置浮窗内部二级页：'' = 分组项列表，非空 = 单个设置项的 key。 */
  @State private generalItemKey: string = '';
  @State private generalItemDraft: string = '';
  @State private generalItemSwitch: boolean = false;
  /** 原生会话字号：由 Host 通用设置「字号大小」「代码字号」换算，仅作用于会话内容。 */
  @State private chatBodyFontSize: number = 15;
  @State private chatCodeFontSize: number = 13;
  @State private chatTerminalSize: number = 13;
  @State private generalRefreshing: boolean = false;
  /** 诊断与日志子页标识：'' = 首页，status = 连接状态，events = 未识别事件，logs = 运行日志。 */
  @State private diagnosticsPage: string = '';
  @State private credentialEditing: string = '';
  @State private credentialDraft: string = '';
  @State private credentialBusy: boolean = false;
  @State private credentialNote: string = '';
  /** 当前选择的工作空间（空 = 使用 Host 默认工作区） */
  @State private selectedWorkspaceId: string = '';
  @State private selectedWorkspacePath: string = '';
  @State private cachedWorkspaceName: string = '';
  @State private workspacePicking: boolean = false;
  @State private workspaceNote: string = '';
  /** 启动时先从 ArkTS 本地缓存展示的默认值；Host 加载完成后核对并回退到 Host 真值。 */
  @State private cachedModelActive: boolean = false;
  private cachedModelProvider: string = '';
  private cachedModelId: string = '';
  private cachedModelName: string = '';
  private cachedModelEffort: string = '';
  @State private cachedPermissionActive: boolean = false;
  private cachedPermissionPreset: string = '';
  private cachedPermissionLabel: string = '';
  /** 启动缓存里的权限预设目录：Host 未就绪或目录尚未刷新时回退展示，避免启动即显示“暂无权限选项”。 */
  @State private cachedPermissionOptions: PermissionOption[] = [];
  @State private cachedPermissionDefaultOptions: PermissionOption[] = [];
  /** 首页工具条显示的权限文案（具体预设名，不使用泛称）。 */
  @State private permissionChipLabel: string = '工作区内修改';
  private bootModelFromCache: boolean = false;
  private modelUserTouched: boolean = false;
  private mobileCacheHydrated: boolean = false;
  private prefsReady: Promise<void> = Promise.resolve();
  /** 主题双端同步：本地改了待写 Host / 正在写 Host（期间忽略旧快照回写，避免界面来回闪）。 */
  private themeSyncPending: boolean = false;
  private themeWriteBusy: boolean = false;
  private themeWriteRetries: number = 0;
  /** 权限浮层：首页编辑当前新会话权限（UI 立即生效），会话内编辑当前会话，我的页编辑新会话默认权限。 */
  @State private permissionTarget: string = 'default';
  @State private permissionDraft: string = '';
  /** 首页为下一个新会话单独选择的权限；创建会话后再补给 Host，不污染默认权限。 */
  @State private newPermissionPreset: string = '';
  /** 会话列表新建入口为本次新会话单独选择的 Agent 预设；与首页草稿互不串用。 */
  @State private newAgentPreset: string = '';
  /** 首页 Agent 预设浮层绑定的草稿、主机与连接代际，防主机切换及草稿错位。 */
  private agentPresetDraft: MobileHomeDraft | undefined = undefined;
  private agentPresetHost: string = '';
  private agentPresetGeneration: number = -1;
  @State private permissionConfirmOpen: boolean = false;
  @State private permissionPending: string = '';
  @State private permissionAck: boolean = false;
  @State private permissionNote: string = '';
  @State private permissionBusy: boolean = false;
  @State private permissionDone: boolean = false;
  @State private optimisticSessionPermissionActive: boolean = false;
  @State private optimisticSessionPermissionPreset: string = '';
  private desiredSessionPermission: string = '';
  private desiredSessionPermissionSession: string = '';
  private desiredSessionPermissionKey: string = '';
  /** 新建会话的权限补给先挂起，等 UI 快照切到新会话后再进入会话权限队列，避免误改上一个会话。 */
  private pendingCreatedSessionPermissionId: string = '';
  private pendingCreatedSessionPermissionPreset: string = '';
  private lastSavedSessionPermissionKey: string = '';
  private permissionSaveChain: Promise<void> = Promise.resolve();
  private permissionBootRefreshed: boolean = false;
  private permissionCloseTimer: number = -1;
  private permissionGen: number = 0;
  /** 通用设置 / 预设 / 诊断交互态 */
  @State private settingsNote: string = '';
  @State private settingBusy: boolean = false;
  @State private presetFromId: string = '';
  @State private presetCopyId: string = '';
  @State private presetCopyName: string = '';
  private presetReadGeneration: number = 0;
  @State private presetViewId: string = '';
  @State private presetViewText: string = '';
  @State private diagnosticsNote: string = '';
  @State private meScrolled: boolean = false;
  @State private homeScrolled: boolean = false;
  /** 首页本地核心启动卡片循环动画相位：核心呼吸、轨道角度、扩散光环与三点波。 */
  @State private bootPulse: number = 1;
  @State private bootSpin: number = 0;
  @State private bootHalo: number = 0;
  @State private bootDotA: number = 0.35;
  @State private bootDotB: number = 0.35;
  @State private bootDotC: number = 0.35;
  @State private tasksScrolled: boolean = false;
  /** 新增主机（扫码/配对码） */
  @State private pairingUri: string = '';
  @State private pairingToken: string = '';
  @State private pairingNote: string = '';
  @State private pairingBusy: boolean = false;
  @State private scanning: boolean = false;
  /** 新增主机子页：'' 主列表 | scan 扫码 | link 粘贴链接 | local 本机配对码 */
  @State private pairingPage: string = '';
  /** 退场动画期间保留的详情页展示态，避免退出瞬间内容闪回「本机配对码」 */
  @State private pairingViewPage: string = '';
  private pairingExitTimer: number = -1;
  @State private ossCode: string = '';
  @State private pairIncludeToken: boolean = true;
  @State private hostPairRunning: boolean = false;
  @State private hostPairUri: string = '';
  @State private hostPairCode: string = '';
  @State private hostPairExpires: number = 0;
  private pairPollTimer: number = -1;
  private floatingPollTimer: number = -1;
  /** 设备控制（无线调试） */
  @State private devicePort: string = '';
  @State private deviceAuthorized: boolean = false;
  @State private deviceAutoReconnect: boolean = false;
  @State private deviceNote: string = '';
  @State private deviceBusy: boolean = false;
  @State private deviceDiscovering: boolean = false;
  /** 设备控制子页：'' 主列表 | headset 耳机语音 | wireless 无线调试 */
  @State private devicePage: string = '';
  /** 鸿蒙特性（悬浮球/隐私/云同步/后台继续任务） */
  @State private backgroundTransferEnabled: boolean = true;
  @State private floatingEnabled: boolean = false;
  @State private floatingPrivacy: boolean = false;
  @State private floatingOpacity: number = 100;
  @State private floatingBg: string = '#1769df';
  @State private floatingFg: string = '#ffffff';
  @State private floatingTitle: string = '';
  @State private floatingContent: string = '';
  @State private floatingSessionTitle: string = '';
  @State private floatingPhase: string = 'idle';
  @State private floatingRunning: number = 0;
  @State private floatingWaiting: number = 0;
  @State private floatingNote: string = '';
  @State private floatingBusy: boolean = false;
  /** 鸿蒙特性子页：'' 主列表 | cloud 云同步 | floating 悬浮球 | privacy 后台与隐私 */
  @State private harmonyPage: string = '';
  /** 新增模型提供方 */
  @State private addModelRoute: string = '';
  @State private addModelName: string = '';
  @State private addModelBaseUrl: string = '';
  @State private addModelApi: string = '';
  @State private addModelId: string = '';
  @State private addModelDisplay: string = '';
  @State private addModelKey: string = '';
  @State private addModelNote: string = '';
  @State private addModelBusy: boolean = false;
  @State private newModelProvider: string = '';
  @State private newModelId: string = '';
  @State private newModelName: string = '';
  @State private newModelEffort: string = '';
  /** 新建会话浮窗当前子页：'' 为根页，其余为 workspace / model / permission。 */
  @State @Watch('onNewSessionPageChanged') private newSessionPage: string = '';
  @State private creatingSession: boolean = false;
  /** 新建会话确认票号与所属票号：关闭/重置或重新打开新建浮窗即失效，旧异步流程不得回写。 */
  private newSessionTicket: number = 0;
  private creatingSessionTicket: number = -1;
  /** 底栏按钮过渡状态：当前渲染面、翻转角度、缩放、透明度与位移。 */
  @State private bottomFace: string = '';
  @State private bottomAngle: number = 0;
  @State private bottomScale: number = 1;
  @State private bottomOpacity: number = 1;
  @State private bottomOffsetY: number = 0;
  @State private bottomFlipping: boolean = false;
  /** 模型设置底栏翻转状态：当前渲染面、翻转角度、缩放、透明度与位移。 */
  @State private modelFlowFace: string = '';
  @State private modelFlowAngle: number = 0;
  @State private modelFlowScale: number = 1;
  @State private modelFlowOpacity: number = 1;
  @State private modelFlowOffsetY: number = 0;
  @State private modelFlowFlipping: boolean = false;
  @State private sessionQuery: string = '';
  @State private appliedSessionQuery: string = '';
  private sessionQueryTimer: number = -1;
  private sessionFocusTimer: number = -1;
  private pressPrefetchTarget: string = '';
  private pressPrefetchLongTimer: number = -1;
  private pressPrefetchReleaseTimer: number = -1;
  private pressPrefetchStartX: number = 0;
  private pressPrefetchStartY: number = 0;
  private pressPrefetchCancelled: boolean = false;
  @State private sessionSearchOpen: boolean = false;
  @State private pendingArchivedIds: string[] = [];
  @State private pendingUnarchivedIds: string[] = [];
  @State private showArchived: boolean = false;
  /** 会话页各工作区分组的折叠状态 key（会话/归档分开记）。 */
  @State private collapsedGroupKeys: string[] = [];
  @State private openedGroupCwd: string = '';
  @State private openedGroupArchived: boolean = false;
  @State private archivedGroups: SessionGroup[] = [];
  @State private headerTopLight: HeaderTopLightState = new HeaderTopLightState();
  /** 首页输入卡光场分组状态（控制发送键与相邻光感按钮的光晕隔离）。 */
  @State private homeComposerLight: HomeComposerLightState = new HomeComposerLightState();

  /** 正在朗读的助手卡 entry id（空 = 未朗读） */
  @State private readingEntryId: string = '';

  private hub: SessionHub = SessionHub.shared();
  private hostClient: MobileHostClient = new MobileHostClient();
  private prefs: LocalPrefs = new LocalPrefs();
  private listener: HubSubscriber = (snapshot: HubSnapshot): void => {
    if (!this.active || !this.appForegroundActive) {
      this.snapshotDirty = true;
      return;
    }
    // 首批历史不排在流式合并窗口后面。仍在下一轮事件循环消费最新快照，
    // 避免在 Hub.notify 内重入，切会话、退后台时沿用同一取消路径。
    const firstHistory: boolean = this.detailOpen && this.snap.historyLoading === true &&
      this.snap.selectedSessionId === snapshot.selectedSessionId && snapshot.historyLoading === false;
    this.pendingSnapshot = snapshot;
    if (this.snapshotFlushTimer >= 0) {
      if (!firstHistory || this.historyFlushQueued) {
        return;
      }
      clearTimeout(this.snapshotFlushTimer);
    }
    this.historyFlushQueued = firstHistory;
    this.snapshotFlushTimer = setTimeout((): void => {
      this.snapshotFlushTimer = -1;
      this.historyFlushQueued = false;
      const next: HubSnapshot | undefined = this.pendingSnapshot;
      this.pendingSnapshot = undefined;
      if (next === undefined) {
        return;
      }
      if (!this.active || !this.appForegroundActive) {
        this.snapshotDirty = true;
        return;
      }
      this.applySnapshot(next);
    }, firstHistory ? 0 : 80);
  };
  private historyFlushQueued: boolean = false;
  private pendingSnapshot: HubSnapshot | undefined = undefined;
  private snapshotFlushTimer: number = -1;
  private bottomFlipTimer: number = -1;
  private bottomFlipToken: number = 0;
  private modelFlowFlipTimer: number = -1;
  private modelFlowFlipToken: number = 0;
  /** 隐藏/后台期间跳过的快照更新标记：重新激活时一次性补齐。 */
  private snapshotDirty: boolean = false;
  /** 对话条目/待处理项派生缓存：每次快照刷新只计算一次。 */
  private cachedEntries: ConversationEntry[] = [];
  /** 实例内单调递增。切换会话时不重置，避免不同会话中同 ID 的节点复用旧内容。 */
  private conversationRevision: number = 0;
  private rowStyle: string = '';
  private entriesReady: boolean = false;
  private cachedPending: PendingItem[] = [];
  private pendingReady: boolean = false;
  private detailScrollFrame: ConversationFrame | undefined = undefined;
  /** 派生列表（运行中会话/插件/设置分组等）每次快照只计算一次。 */
  private snapshotVersion: number = 0;
  private groupsVersion: number = 0;
  private derivedReady: boolean = false;
  private derivedRunningSessions: SessionListItem[] = [];
  private derivedMainRunning: SessionListItem[] = [];
  private derivedSubagentRoster: SubagentRosterRow[] = [];
  private derivedSubagentRunningCount: number = 0;
  private derivedSubagentHistoryCount: number = 0;
  private derivedSubagentTrajectory: TrajectoryItem[] = [];
  private derivedVisiblePlugins: PluginItem[] = [];
  private derivedGeneralGroups: SettingGroup[] = [];
  private modelGroupsReady: boolean = false;
  private cachedModelProviderGroups: ModelProviderGroup[] = [];
  @State private activeSessionCountValue: number = 0;
  @State private archivedSessionCountValue: number = 0;
  private openedGroupCacheKey: string = '';
  private openedGroupCache: SessionListItem[] = [];
  @State private usageDetail: ReplyUsage | undefined = undefined;
  @State private planPreviewTitle: string = '';
  @State private planPreviewMarkdown: string = '';
  private planPreviewOwner: string = '';
  private planPreviewGeneration: number = -1;
  private planPreviewHost: string = '';
  private planPreviewHostRevision: number = -1;
  private planPreviewSession: string = '';
  private planPreviewTicket: number = 0;
  /** 本轮改动审阅：只读，绑定会话/主机/连接代际与票据，关闭即清理。 */
  @State private changeReviewSummary: TurnChangeSummary | undefined = undefined;
  @State private changeReviewIndex: number = 0;
  private changeReviewSeq: number = 0;
  private changeReviewTurn: number = 0;
  private changeReviewTicket: number = 0;
  private changeReviewOwner: string = '';
  private changeReviewGeneration: number = -1;
  private changeReviewHost: string = '';
  private changeReviewHostRevision: number = -1;
  private changeReviewSession: string = '';
  /** 上下文压缩摘要浮窗：只读，绑定会话/主机/连接代际与票据，关闭即作废在途回包。 */
  private compactPreviewId: string = '';
  private compactPreviewSeq: number = -1;
  private compactPreviewTicket: number = 0;
  private compactPreviewOwner: string = '';
  private compactPreviewGeneration: number = -1;
  private compactPreviewHost: string = '';
  private compactPreviewHostRevision: number = -1;
  private compactPreviewSession: string = '';
  @State private selectedFeedback: FeedbackRow | undefined = undefined;
  private feedbackTicket: number = 0;
  private feedbackSession: string = '';
  private feedbackGeneration: number = -1;
  private feedbackRevision: number = -1;
  private feedbackDraft: MobileTextDraft | undefined = undefined;
  private feedbackDraftVersion: number = -1;
  @State private messageWorkspace: string = '';
  @State private fileListingRevision: number = 0;
  @State private fileLinkLine: number = 0;
  private filesOwner: string = '';
  private filesGeneration: number = -1;
  private lastGroupsSessions: SessionListItem[] | undefined = undefined;
  private lastGroupsArchived: string[] | undefined = undefined;
  private lastGroupsWorkspace: WorkspaceRow[] | undefined = undefined;
  private lastGroupsQuery: string = '';
  private lastGroupsOverride: string = '';
  private lastGroupsArchivedKey: string = '';
  private lastGroupsLocalKey: string = '';
  private archiveSnackBar: HdsSnackBar | undefined = undefined;
  private archiveRestoreTicket: number = 0;
  @State private archiveRestoreBusyKey: string = '';
  @State private archiveRestoreError: string = '';
  private archiveRestoreErrorKey: string = '';
  private lastArchiveInputState: number = 0;
  private connectedKey: string = '';
  private cachedLocalWorkspace: string = '';
  private cachedLocalWorkspaceRead: boolean = false;
  private hostsInflight: boolean = false;
  private switching: boolean = false;
  private connectGeneration: number = 0;
  private lastSelectedSession: string = '';
  private hdsStack: NavPathStack = new NavPathStack();
  private hdsTabs: HdsTabsController = new HdsTabsController();
  /** 被动监听页签栏长按拖选，只负责触觉反馈；切换与动画全部交给 HdsTabs 原生逻辑。 */
  private tabScrubActive: boolean = false;
  private tabScrubIndex: number = -1;
  private tabPressTimer: number = -1;
  private tabPressIndex: number = -1;
  private tabPressStartX: number = 0;
  private tabPressStartY: number = 0;
  private tabBarMonitorWidth: number = 0;
  /** 最近一次页签栏触摸时间：用于把点按/页签栏滑动引起的变化与内容区横滑区分开。 */
  private lastTabBarTouchAt: number = 0;
  /** 代码主动调用 changeIndex 切换页签时置位，避免把程序切换当成滑动而震动。 */
  private tabSwitchProgrammatic: boolean = false;
  private homeScroller: Scroller = new Scroller();
  private sessionsScroller: ListScroller = new ListScroller();
  private tasksScroller: Scroller = new Scroller();
  private meScroller: Scroller = new Scroller();
  private detailScroller: Scroller = new Scroller();
  private detailScrollKey: string = '';
  // 保存 Hub 发布的原始数组引用，避免把 ArkUI 的 @State 代理和原始值相比。
  private previousSnapshot: HubSnapshot | undefined = undefined;
  private readAloud: ReadAloud = ReadAloud.sharedInstance();
  private readTimer: number = -1;
  private taskPollTimer: number = -1;
  /** 任务页空闲轮询降频计数：每 3 个周期（约 6 秒）刷新一次，运行中仍每 2 秒刷新。 */
  private taskPollIdleTick: number = 0;
  @State private featureSheetVisible: boolean = false;
  /** 仅在短视口分界变化时更新布局，键盘状态由 WebApp 提供。 */
  @State private shortHomeViewport: boolean = false;
  /** 首页承载层最近一次实测高度（非状态字段），仅在首页可见时同步到短视口标记。 */
  private homeViewportHeight: number = 0;
  /** 首页输入卡顶部位置（vp）：绝对定位，显式动画过渡，避免随窗口 RESIZE 的原生布局动画抖动。 */
  @State private homeComposerY: number = -1;
  /** 首页纵向滚动偏移：让输入卡材质承载层跟着内容一起滚动。 */
  @State private homeScrollY: number = 0;
  /** 对话底部输入浮层实测高度：列表据此预留底部滚动余量，滚动内容可从输入卡下方穿过。 */
  @State private detailComposerHeight: number = 0;
  /** 耳机语音状态 JSON（由 platform/HeadsetVoiceController 写入 AppStorage） */
  @StorageProp('dshHeadsetVoiceStatus') private headsetVoiceStatus: string = '';
  /** 关于 DSHM 独立浮层（与 Web 壳同一份 AboutPanel，从设置页最后一项进入）。 */
  @State private aboutOpen: boolean = false;
  /** 待答/授权浮窗：前台会话详情有可答项时自动弹出，只能由明确回答/跳过或 Host 撤回结束。 */
  @State private pendingSheetVisible: boolean = false;
  @State private pendingSheetKey: string = '';
  private pendingSheetIdentity: WeakMap<PendingItem, number> = new WeakMap<PendingItem, number>();
  private pendingSheetIdentitySeq: number = 0;
  /** 待答浮窗绑定身份：每次重新展示递增；退场只允许清理对应票据，不能误伤后续浮窗。 */
  private pendingSheetShowTicket: number = 0;
  private pendingSheetTicket: number = 0;
  /** 历史图片预览：原始附件对象只保存在非状态字段，供给 Host 做身份校验。 */
  @State private historyImageUri: string = '';
  @State private historyImageLoading: boolean = false;
  @State private historyImageFailed: boolean = false;
  private historyImageFile: MessageAttachment | undefined = undefined;
  private historyImageOwner: string = '';
  private historyImageGeneration: number = -1;
  private historyImageTicket: number = 0;
  private historyImageInserting: boolean = false;
  private historyImageDraftInserted: boolean = false;
  @State private historyImageActionBusy: boolean = false;
  private historyImageActionTicket: number = 0;
  private historyImageSaving: boolean = false;
  /** 消息缩略图按图片对象身份分配稳定标识；重投影替换图片对象时键与加载闭包同步更新。 */
  private thumbnailIdentities: WeakMap<MessageAttachment, number> = new WeakMap<MessageAttachment, number>();
  private thumbnailIdentitySeq: number = 0;
  private sheetMaterialBuilt: boolean = false;
  private sheetMaterialDark: boolean = false;
  private sheetMaterial: uiMaterial.ImmersiveMaterial | undefined = undefined;
  /** 原生面板可以在前一张退场时打开，旧回调不能清理正在使用的状态。 */
  @State private sheetDismissing: boolean = false;
  private closingSheetCount: number = 0;

  aboutToAppear(): void {
    this.tabsThemeDark = this.nativeDark;
    setNativeDark(this.nativeDark);
    this.syncThemeModeLabel();
    this.materialSupported = immersiveMaterialSupported();
    BackgroundTransfer.init();
    this.backgroundTransferEnabled = BackgroundTransfer.enabled();
    this.syncRootKeyboardOpen();
    this.bindComposerHost();
    this.openMobileDraftStore();
    this.hub.subscribe(this.listener);
    this.applySnapshot(this.hub.snapshot());
    this.startTaskPoll();
    this.prefsReady = this.prefs.attach(getContext(this) as common.UIAbilityContext).then(async () => {
      await this.restoreMobileDefaultsCache();
    }).catch((_err: Object) => {});
    if (this.launchUrl.length > 0) {
      this.onLaunchUrlChanged();
    }
    if (this.active) {
      this.startOrRefresh(false);
      this.consumeNativeLaunchAction();
    }
  }

  private onNativeLaunchActionChanged(): void {
    this.consumeNativeLaunchAction();
  }

  /** 消费快捷方式动作：new-session / open-last-session / open-task-status（phone 原生界面）。 */
  private consumeNativeLaunchAction(): void {
    if (!this.active) {
      return;
    }
    const id: string = this.nativeLaunchAction;
    if (id.length === 0) {
      return;
    }
    this.pendingNativeLaunch = undefined;
    AppStorage.setOrCreate<string>('dshNativeLaunchAction', '');
    if (id === 'new-session') {
      this.tab = TAB_HOME;
      this.detailOpen = false;
      this.notice = '';
      return;
    }
    if (id === 'open-task-status') {
      this.showNativeTaskStatus();
      return;
    }
    if (id !== 'open-session' && id !== 'open-last-session' && id !== 'stop-task') {
      return;
    }
    const sid: string = id === 'open-last-session'
      ? (AppStorage.get<string>('dshActiveSessionId') ?? '')
      : (AppStorage.get<string>('dshNativeLaunchSessionId') ?? '');
    AppStorage.setOrCreate<string>('dshNativeLaunchSessionId', '');
    // 通知和桌面卡片来自本机 task-state / card-state，不可把它们的会话 ID 投向远端。
    if (id !== 'open-last-session' && this.activeHostId.length > 0) {
      this.notice = localized(getContext(this), $r('app.string.mobile_launch_local_required'));
      return;
    }
    this.pendingNativeLaunch = {
      action: id, sessionId: sid, hostId: this.activeHostId, refreshing: false
    };
    this.resolveNativeLaunch();
  }

  /** 首次连接先公布 LIVE，再加载列表。等待连接完成，缺项最多主动补拉一次。 */
  private resolveNativeLaunch(afterRefresh: boolean = false): void {
    const launch: MobileSessionLaunch | undefined = this.pendingNativeLaunch;
    if (launch === undefined || !this.active || !this.appForegroundActive) {
      return;
    }
    if (launch.hostId !== this.activeHostId) {
      this.pendingNativeLaunch = undefined;
      return;
    }
    if (this.connectBusy || this.launchUrl.length === 0 ||
      this.connectedKey !== `${this.launchUrl}|${this.activeHostId}`) {
      return;
    }
    // this.snap 可能还在等待合并刷新，必须以当前连接的最新快照为准。
    const latest: HubSnapshot = this.hub.snapshot();
    if (!latest.connected) {
      return;
    }
    const id: string = launch.action;
    if (id === 'stop-task') {
      this.pendingNativeLaunch = undefined;
      const sid: string = launch.sessionId.length > 0 ? launch.sessionId : latest.selectedSessionId;
      if (sid.length === 0) {
        this.notice = '当前没有可停止的任务';
        return;
      }
      this.hub.cancelTurn(sid).then((ok: boolean): void => {
        if (!ok) {
          const fresh: HubSnapshot = this.hub.snapshot();
          this.notice = fresh.lastError.length > 0 ? fresh.lastError : '停止任务失败';
        }
      }).catch((_err: Object): void => {
        this.notice = '停止任务失败';
      });
      return;
    }
    let target: SessionListItem | undefined = undefined;
    for (let i = 0; i < latest.sessions.length; i++) {
      const row: SessionListItem = latest.sessions[i];
      if (id === 'open-last-session' && row.origin === 'subagent') {
        continue;
      }
      if (launch.sessionId.length > 0 && row.id === launch.sessionId) {
        target = row;
        break;
      }
      if (id === 'open-last-session' && (target === undefined || row.updatedAt > target.updatedAt)) {
        target = row;
      }
    }
    if (target !== undefined) {
      this.pendingNativeLaunch = undefined;
      this.openSession(target);
      return;
    }
    if (afterRefresh) {
      this.pendingNativeLaunch = undefined;
      this.notice = id === 'open-session' ? '找不到对应会话' : '暂无最近会话';
      return;
    }
    if (launch.refreshing) {
      return;
    }
    launch.refreshing = true;
    this.hub.refreshSessions().then((): void => {
      if (this.pendingNativeLaunch === launch) {
        launch.refreshing = false;
        this.resolveNativeLaunch(true);
      }
    }).catch((_err: Object): void => {
      if (this.pendingNativeLaunch === launch) {
        this.pendingNativeLaunch = undefined;
        this.notice = this.hub.snapshot().lastError;
      }
    });
  }

  /** 读 task-state.json 并用系统 Toast + 页内提示告知任务状态。 */
  private showNativeTaskStatus(): void {
    let message: string = '当前无进行中任务';
    try {
      const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext;
      const path: string = ctx.filesDir + '/dsh/home/task-state.json';
      if (fs.accessSync(path)) {
        const rec = JSON.parse(fs.readTextSync(path)) as Record<string, Object>;
        if (rec.active === true) {
          const title: string = String(rec.title ?? '').length > 0 ? String(rec.title) : 'DSHM 任务';
          const turn: number = Number(rec.turn);
          message = '任务执行中：' + title + (Number.isFinite(turn) && turn > 0 ? '（第 ' + turn + ' 轮）' : '');
        } else if (rec.anyActive === true) {
          message = localized(ctx, $r('app.string.mobile_task_other_active'));
        } else if (String(rec.state ?? '') === 'error') {
          message = '最近任务失败';
        } else if (String(rec.state ?? '') === 'done') {
          message = '最近任务已完成';
        }
      }
    } catch (e) { /* 读不到按无任务 */ }
    this.notice = message;
    try {
      this.getUIContext().getPromptAction().showToast({ message: message, duration: 2500 });
    } catch (e) { /* ignore */ }
  }

  aboutToDisappear(): void {
    this.cancelDictation();
    if (this.mobileDraftStore !== undefined) {
      this.persistActiveMobileDrafts();
      this.flushMobileDraftsNow();
    }
    this.mobileDraftOpenToken++;
    this.clearSuggestions();
    this.suggestionBridge.unbind();
    if (this.jobDetailMounted) {
      this.jobDetailMounted = false;
      this.hub.unwatchBackgroundJobs();
    }
    this.releaseHistoryImage();
    this.clearLocatedMessage();
    this.cancelMobileScan();
    this.cancelSessionPressPrefetch();
    this.cancelComposerFocusRestore();
    this.releaseImeUnderlayHold();
    this.conversationEditorMeasurePending = false;
    this.pendingNativeLaunch = undefined;
    this.hub.unsubscribe(this.listener);
    this.cancelSessionSearchTimers();
    if (this.snapshotFlushTimer >= 0) {
      clearTimeout(this.snapshotFlushTimer);
      this.snapshotFlushTimer = -1;
    }
    this.historyFlushQueued = false;
    this.pendingSnapshot = undefined;
    this.detailScrollFrame = undefined;
    if (this.taskPollTimer >= 0) {
      clearInterval(this.taskPollTimer);
      this.taskPollTimer = -1;
    }
    this.stopAccountPoll();
    this.stopOssPairPoll();
    if (this.floatingPollTimer >= 0) {
      clearInterval(this.floatingPollTimer);
      this.floatingPollTimer = -1;
    }
    this.stopReadAloud();
    this.cancelEffortAutoSave();
    this.stopEffortSnapMotion();
    this.releaseEffortStarSync();
    try {
      this.readAloud.release();
    } catch (e) { /* 已释放 */ }
  }

  /** 任务页轮询：事件流可能漏掉状态变化，这里确保运行中会话/子智能体实时刷新。 */
  private startTaskPoll(): void {
    if (this.taskPollTimer >= 0) {
      return;
    }
    this.taskPollTimer = setInterval((): void => {
      if (!this.active || !this.appForegroundActive) {
        return;
      }
      if (this.tab !== TAB_TASKS || this.detailOpen) {
        this.taskPollIdleTick = 0;
        return;
      }
      const busy: boolean = this.snap.running || this.snap.pending.length > 0
        || this.runningSessions().length > 0 || this.activeSubagentCount() > 0;
      this.taskPollIdleTick++;
      // 空闲时每 4 拍（约 12 秒）才兜底拉一次；有任务运行或子智能体活跃时保持 3 秒节奏。
      if (!busy && this.taskPollIdleTick % 4 !== 0) {
        return;
      }
      this.hub.refreshSessions().catch((_err: Object): void => {});
    }, 3000);
  }

  private onShellBackTick(): void {
    if (this.scanMode.length > 0) {
      this.cancelMobileScan();
      return;
    }
    if (!this.active) {
      return;
    }
    // 该弹时先立即唤起；待答/授权浮窗必须明确回答或跳过，返回键不绕过浮窗直接离开详情。
    this.syncPendingSheet();
    if (this.pendingSheetVisible) {
      return;
    }
    if (this.cloudSyncOpen) {
      this.onCloseCloudSync();
      return;
    }
    if (this.huaweiAccountOpen) {
      this.onCloseHuaweiAccount();
      return;
    }
    if (this.dictation !== undefined || this.dictationActive() || this.dictationPermissionBusy
      || this.dictationPermissionHome) {
      this.cancelDictation();
      return;
    }
    if (this.sheet === 'backgroundJobs' && this.snap.jobOutput !== undefined) {
      this.hub.closeJobOutput();
      return;
    }
    if (this.sheet === 'files' && this.snap.filePreview !== undefined) {
      this.hub.closeFilePreview();
      return;
    }
    if (this.sheet.length > 0 || this.featureSheetVisible || this.hostPickerOpen) {
      this.hostPickerOpen = false;
      this.closeSheet();
      return;
    }
    if (this.detailOpen) {
      if (this.inlineParent && this.inlineHost === this.activeHostId && this.inlineParent === this.snap.subagentParentId) {
        this.returnToParent();
        return;
      }
      this.closeDetail();
      return;
    }
    try {
      const ctx: common.UIAbilityContext = getContext(this) as common.UIAbilityContext;
      ctx.moveAbilityToBackground().then((): void => {}).catch((_err: Object): void => {});
    } catch (e) { /* 最小化失败则保持前台 */ }
  }

  private closeDetail(): void {
    if (typeof this.clearSuggestions === 'function') {
      this.clearSuggestions();
    }
    this.clearLocatedMessage();
    this.inlineParent = '';
    this.activeChildTitle = '';
    this.cancelComposerFocusRestore();
    this.conversationComposerFocused = false;
    this.cancelDictation();
    this.stopReadAloud();
    this.detailOpen = false;
    this.notice = '';
    if (typeof this.rebuildGroups === 'function') {
      this.rebuildGroups(this.snap.sessions, this.snap.archivedSessionIds);
    }
  }

  private onNativeDarkChanged(): void {
    setNativeDark(this.nativeDark);
    this.onNeedLightChrome();
    if (this.sheet === 'model') {
      // 新底栏宽度通常不变，清除旧测量值以便首次布局重新同步填充和旋钮。
      this.stopEffortSnapMotion();
      this.modelPickEffortPos = this.effortSelectedIndex();
      this.effortSliderWidth = 0;
      this.effortStarCanvasReady = false;
      this.stopEffortStarTimer();
    }
    this.tabsThemeDark = this.nativeDark;
  }

  /** 回到前台补拉当前会话历史与运行态：后台期间模型/工具结果可能已结束但事件流未送达。 */
  private onAppForeground(): void {
    if (!this.active || this.launchUrl.length === 0) {
      return;
    }
    if (this.tab === TAB_ME) {
      this.refreshAccountHeader();
    }
    // 恢复后由 applySnapshot 根据实际可见内容和用户的贴底状态决定是否跟随。
    this.hub.resumeAfterForeground().catch((_err: Object) => {});
  }

  private syncThemeModeLabel(): void {
    if (this.themeModeSetting === 'light') {
      this.themeModeLabel = '浅色';
    } else if (this.themeModeSetting === 'dark') {
      this.themeModeLabel = '深色';
    } else {
      this.themeModeLabel = '跟随系统';
    }
  }

  private onThemeModeChanged(): void {
    this.syncThemeModeLabel();
  }

  /** 系统强调蓝：浅色 #0A59F7，深色使用更亮一档以避免过深；带透明度供沉浸材质着色。 */
  private systemAccentTint(): string {
    return this.nativeDark ? '#B8317AF7' : '#B80A59F7';
  }

  private systemAccentSolid(): string {
    return this.nativeDark ? '#317AF7' : '#0A59F7';
  }

  /** 底部 HdsTabs 图标颜色：直接随 nativeDark 重算，避免切换深浅后系统资源色被缓存成旧模式。 */
  /** 危险操作按钮材质着色：与系统强调蓝同档透明度，保持同一套沉浸光感。 */
  private systemDangerTint(): string {
    return this.nativeDark ? '#B8D94A40' : '#B8D93025';
  }

  /** 次级按钮（取消）材质着色：中性半透明玻璃底。 */
  private systemNeutralTint(): string {
    return this.nativeDark ? '#40FFFFFF' : '#99FFFFFF';
  }

  /** 设置原生界面主题：跟随系统 / 浅色 / 深色；同时写入 Host 的 ui-theme.preference，让 WebUI 跟随。 */
  private setNativeTheme(mode: string): void {
    this.themeWriteRetries = 0;
    this.applyNativeThemeLocally(mode, true);
    this.themeSyncPending = true;
    this.pushThemePreferenceToHost();
  }

  private applyNativeThemeLocally(mode: string, persistLocal: boolean): void {
    const next: ThemeMode = themeModeOf(mode);
    const ctx: common.UIAbilityContext = getContext(this) as common.UIAbilityContext;
    if (persistLocal) {
      this.prefs.saveThemeMode(next).catch((_err: Object) => {});
    }
    applyThemeMode(ctx, next);
    AppStorage.setOrCreate<string>(KEY_THEME_MODE, next as string);
    let dark: boolean = next === ThemeMode.DARK;
    if (next === ThemeMode.SYSTEM) {
      try {
        dark = ctx.config.colorMode === ConfigurationConstant.ColorMode.COLOR_MODE_DARK;
      } catch (e) {
        dark = false;
      }
    }
    AppStorage.setOrCreate<boolean>(KEY_NATIVE_DARK, dark);
    setTimeout(() => {
      try {
        const saved: string = AppStorage.get<string>(KEY_THEME_MODE) ?? (ThemeMode.SYSTEM as string);
        if (saved === (next as string) && next === ThemeMode.SYSTEM) {
          const d: boolean = ctx.config.colorMode === ConfigurationConstant.ColorMode.COLOR_MODE_DARK;
          AppStorage.setOrCreate<boolean>(KEY_NATIVE_DARK, d);
        }
      } catch (e) {
        // 忽略配置读取失败
      }
      this.onNeedLightChrome();
    }, 160);
  }

  /** Host 设置到达/更新时核对主题：WebUI 改了 Host 的 ui-theme.preference，ArkUI 跟随。 */
  private reconcileThemeFromHostSnapshot(snapshot: HubSnapshot): void {
    const hostMode: string = themePreferenceInSnapshot(snapshot);
    if (hostMode !== 'light' && hostMode !== 'dark' && hostMode !== 'system') {
      return;
    }
    const localMode: string = AppStorage.get<string>(KEY_THEME_MODE) ?? (ThemeMode.SYSTEM as string);
    if (this.themeSyncPending) {
      // 本地切换后 Host 设置可能还在路上：只有 Host 追平到当前本地模式才解除保护，
      // 期间旧快照一律不能把本地主题回滚。
      if (hostMode === localMode) {
        this.themeSyncPending = false;
        return;
      }
      this.pushThemePreferenceToHost();
      return;
    }
    if (this.themeWriteBusy) {
      return;
    }
    if (hostMode !== localMode) {
      this.applyNativeThemeLocally(hostMode, true);
    }
  }

  /** 把本地主题模式写到 Host（ui-theme.preference）；设置尚未加载或离线时保留待同步标记。 */
  private pushThemePreferenceToHost(): void {
    if (this.themeWriteBusy || !this.themeSyncPending) {
      return;
    }
    const item: SettingItem | undefined = this.findSettingItem('ui-theme.preference');
    if (item === undefined) {
      return;
    }
    const desired: string = AppStorage.get<string>(KEY_THEME_MODE) ?? this.themeModeSetting;
    if (item.textValue === desired) {
      this.themeSyncPending = false;
      return;
    }
    this.themeWriteBusy = true;
    this.hub.writeSetting('ui-theme.preference', desired as Object).then((result): void => {
      this.finishThemeWrite(desired, result.outcome === SettingsWriteOutcome.OK,
        result.outcome === SettingsWriteOutcome.OK ? '' : result.message);
    }).catch((e: Error): void => {
      this.finishThemeWrite(desired, false, e.message);
    });
  }

  /** 写入收尾：写入期间用户又切了主题时继续同步最新值，而不是清掉 pending 让旧快照回滚。 */
  private finishThemeWrite(written: string, ok: boolean, message: string): void {
    this.themeWriteBusy = false;
    const localMode: string = AppStorage.get<string>(KEY_THEME_MODE) ?? this.themeModeSetting;
    if (ok) {
      if (localMode !== written) {
        this.themeWriteRetries = 0;
        this.themeSyncPending = true;
        this.pushThemePreferenceToHost();
        return;
      }
      const hostMode: string = themePreferenceInSnapshot(this.hub.snapshot());
      if (hostMode === localMode) {
        this.themeSyncPending = false;
        return;
      }
      if (this.themeWriteRetries < 2) {
        this.themeWriteRetries += 1;
        this.themeSyncPending = true;
        this.pushThemePreferenceToHost();
        return;
      }
      this.themeSyncPending = false;
      return;
    }
    if (localMode !== written) {
      this.themeWriteRetries = 0;
      this.themeSyncPending = true;
      this.pushThemePreferenceToHost();
      return;
    }
    this.themeSyncPending = false;
    this.notice = `主题同步到 Host 失败：${message}`;
  }

  private findSettingItem(key: string): SettingItem | undefined {
    const groups: SettingGroup[] = this.snap.settings;
    for (let i: number = 0; i < groups.length; i++) {
      const items: SettingItem[] = groups[i].items;
      for (let j: number = 0; j < items.length; j++) {
        if (items[j].key === key) {
          return items[j];
        }
      }
    }
    return undefined;
  }

  private settingTextValue(key: string): string {
    const item: SettingItem | undefined = this.findSettingItem(key);
    return item === undefined ? '' : item.textValue;
  }

  /** 从 Host 通用设置派生原生会话字号；设置在缺省或非法时回落到原生默认字号。 */
  private syncChatTypography(): void {
    const view: string = transcriptMode(this.settingTextValue('ui-chat.transcriptView'));
    if (view !== this.chatViewMode) {
      this.chatViewMode = view;
      this.expandedTools = [];
      this.expandedTurns = [];
    }
    this.chatDeferFold = this.settingTextValue('ui-chat.collapseTiming') === 'next-input';
    this.chatFinalOnly = this.settingTextValue('ui-chat.foldedReplies') === 'final';
    this.chatCompactUsage = this.settingTextValue('ui-chat.performanceUsage') === 'compact';
    const codeWork: boolean = this.findSettingItem('ui-settings.enabled')?.boolValue ?? true;
    if (this.showCodeWork !== codeWork) {
      this.showCodeWork = codeWork;
      this.expandedTurns = [];
      this.expandedTools = [];
    }
    this.chatTextFamily = nativeFontList(this.settingTextValue('ui-theme.textFontFamily'), false);
    this.chatCodeFamily = nativeFontList(this.settingTextValue('ui-theme.codeFontFamily'), true);
    this.chatTerminalFamily = nativeFontList(this.settingTextValue('ui-theme.terminalFontFamily'), true);
    const body: number = conversationBodyFontSize(this.settingTextValue('ui-theme.fontSize'));
    const code: number = conversationCodeFontSize(this.settingTextValue('ui-theme.codeFontSize'));
    const terminal: number = terminalFontSize(this.settingTextValue('ui-theme.terminalFontSize'));
    if (body !== this.chatBodyFontSize) {
      this.chatBodyFontSize = body;
    }
    if (code !== this.chatCodeFontSize) {
      this.chatCodeFontSize = code;
    }
    if (terminal !== this.chatTerminalSize) {
      this.chatTerminalSize = terminal;
    }
  }

  /** 繁忙时发送是否采用插话（ui-conversation.busyEnter = steer）。 */
  private busySendSteers(): boolean {
    return busyEnterSteers(this.settingTextValue('ui-conversation.busyEnter'));
  }

  private reasoningFontSize(): number {
    const size: number = this.chatBodyFontSize - 3;
    return size < 11 ? 11 : size;
  }

  private reasoningLineHeight(): number {
    return this.reasoningFontSize() + 6;
  }

  private toolTextFontSize(): number {
    const size: number = this.chatCodeFontSize - 1;
    return size < 11 ? 11 : size;
  }

  private toolTextLineHeight(): number {
    return this.toolTextFontSize() + 4;
  }

  // ───────────────────────── 功能面板：模型 / 插件 / 会话模式 / 主机 / 设备 / 鸿蒙特性 ─────────────────────────

  // ───────────────────────── DeepSeek 账号（我的页顶部卡片 + 账号管理浮层） ─────────────────────────

  /** 拉取账号状态/资料/余额；用于连接成功、进入“我的”页、登录轮询和打开账号管理时。 */
  private refreshAccountHeader(): void {
    if (this.accountLoading) {
      return;
    }
    this.accountLoading = true;
    const wasSignedIn: boolean = this.account.signedIn;
    this.hub.loadAccountOverview().then((overview: AccountOverview): void => {
      this.applyAccountOverview(overview, wasSignedIn);
    }).catch((_err: Object): void => {
      this.accountLoading = false;
      this.accountLoaded = true;
    });
  }

  private applyAccountOverview(overview: AccountOverview, wasSignedIn: boolean): void {
    if (overview.avatarUrl !== this.account.avatarUrl) {
      this.accountAvatarFailed = false;
    }
    this.account = overview;
    this.accountLoaded = true;
    this.accountLoading = false;
    if (overview.signedIn) {
      this.accountSignInFlow = false;
      this.accountAutoOpenUrl = '';
      setAccountBrowserLogin(false);
      this.closeAccountWeb();
      this.stopAccountPoll();
      if (!wasSignedIn) {
        this.accountNote = '已登录 DeepSeek';
        this.accountEntered = false;
        setTimeout((): void => {
          this.accountEntered = true;
        }, 24);
      } else {
        this.accountEntered = true;
      }
      return;
    }

    this.accountEntered = false;
    const phase: string = overview.loginPhase;
    if (phase === 'failed' || phase === 'expired') {
      this.accountSignInFlow = false;
      this.accountAutoOpenUrl = '';
      setAccountBrowserLogin(false);
      this.closeAccountWeb();
      this.stopAccountPoll();
      this.accountNote = phase === 'expired' ? '登录已超时，请重新尝试' : '登录失败，请重试';
      return;
    }
    if (this.accountLoginActive()) {
      if (this.accountSignInFlow && overview.loginAuthorizeUrl.length > 0
        && this.accountAutoOpenUrl !== overview.loginAuthorizeUrl) {
        this.accountAutoOpenUrl = overview.loginAuthorizeUrl;
        this.launchAccountSignInUrl(overview.loginAuthorizeUrl);
      }
      this.startAccountPoll();
      return;
    }
    this.stopAccountPoll();
  }

  private accountLoginActive(): boolean {
    const phase: string = this.account.loginPhase;
    return phase === 'initializing' || phase === 'waiting-browser'
      || phase === 'exchanging' || phase === 'committing';
  }

  private startAccountPoll(): void {
    if (this.accountPollTimer >= 0) {
      return;
    }
    this.accountPollTimer = setInterval((): void => {
      if (!this.active || !this.appForegroundActive) {
        return;
      }
      if (!this.accountLoginActive()) {
        this.stopAccountPoll();
        return;
      }
      this.refreshAccountHeader();
    }, 1200);
  }

  private closeAccountWeb(): void {
    this.accountWebUrl = '';
    this.accountWebLoading = false;
  }

  private stopAccountPoll(): void {
    if (this.accountPollTimer >= 0) {
      clearInterval(this.accountPollTimer);
      this.accountPollTimer = -1;
    }
  }

  private beginAccountSignIn(): void {
    if (this.accountSignInBusy) {
      return;
    }
    this.accountSignInBusy = true;
    this.accountNote = '';
    this.notice = '';
    this.accountAutoOpenUrl = '';
    setAccountBrowserLogin(false);
    this.showSheet('account');
    this.hub.startAccountSignIn().then((overview: AccountOverview): void => {
      this.accountSignInBusy = false;
      if (overview.signedIn) {
        this.applyAccountOverview(overview, false);
        return;
      }
      if (overview.loginAttemptId.length === 0) {
        this.accountSignInFlow = false;
        this.closeAccountWeb();
        this.accountNote = this.snap.phase === HubPhase.LIVE
          ? '暂时无法启动登录，请稍后重试'
          : '请先连接主机后再登录 DeepSeek';
        return;
      }
      this.account = overview;
      this.accountLoaded = true;
      this.accountEntered = false;
      this.accountSignInFlow = true;
      if (overview.loginAuthorizeUrl.length > 0) {
        this.accountAutoOpenUrl = overview.loginAuthorizeUrl;
        this.launchAccountSignInUrl(overview.loginAuthorizeUrl);
      }
      this.startAccountPoll();
    }).catch((_err: Object): void => {
      this.accountSignInBusy = false;
      this.accountSignInFlow = false;
      this.accountNote = this.snap.phase === HubPhase.LIVE
        ? '暂时无法启动登录，请稍后重试'
        : '请先连接主机后再登录 DeepSeek';
    });
  }

  private resumeAccountSignIn(): void {
    this.accountNote = '';
    this.notice = '';
    this.showSheet('account');
    if (this.account.loginAuthorizeUrl.length > 0) {
      this.launchAccountSignInUrl(this.account.loginAuthorizeUrl);
    }
    if (this.accountLoginActive()) {
      this.startAccountPoll();
    }
  }

  /** 系统浏览器等待回调期间通知 EntryAbility 保活 Host；退出等待即释放。 */
  private launchAccountSignInUrl(url: string): void {
    if (url.indexOf('https://') !== 0 && url.indexOf('http://') !== 0) {
      this.accountNote = '登录链接无效，请重新尝试';
      return;
    }
    this.accountNote = '';
    this.closeAccountWeb();
    setAccountBrowserLogin(true);
    openExternalUrl(url).then((ok: boolean): void => {
      if (!ok) {
        setAccountBrowserLogin(false);
        this.openAccountInApp(url, '系统浏览器打开失败，已切换到应用内登录');
      }
    }).catch((_err: Object): void => {
      setAccountBrowserLogin(false);
      this.openAccountInApp(url, '系统浏览器打开失败，已切换到应用内登录');
    });
  }

  /** 备用通道：在账号管理浮层内用 ArkWeb 完成授权，不依赖后台保活。 */
  private openAccountInApp(url: string, note: string): void {
    if (url.indexOf('https://') !== 0 && url.indexOf('http://') !== 0) {
      this.accountNote = '登录链接无效，请重新尝试';
      return;
    }
    setAccountBrowserLogin(false);
    this.accountNote = note;
    this.accountWebPresent = true;
    if (this.accountWebUrl.length === 0) {
      this.accountWebController = new webview.WebviewController();
      this.accountWebUrl = url;
    } else if (this.accountWebUrl !== url) {
      try {
        this.accountWebController.loadUrl(url);
      } catch (_err) {
        this.accountWebUrl = url;
      }
    }
    this.accountWebLoading = true;
  }

  /** 是否正在展示内嵌登录页（账号管理抽屉切换到 Web 登录视图）。 */
  private accountWebVisible(): boolean {
    return this.sheet === 'account' && this.accountWebUrl.length > 0;
  }

  private cancelAccountSignIn(): void {
    if (this.accountSignInBusy) {
      return;
    }
    const attemptId: string = this.account.loginAttemptId;
    this.closeAccountWeb();
    setAccountBrowserLogin(false);
    this.accountSignInFlow = false;
    this.accountAutoOpenUrl = '';
    if (attemptId.length === 0) {
      this.stopAccountPoll();
      return;
    }
    this.accountSignInBusy = true;
    this.hub.cancelAccountSignIn(attemptId).then((overview: AccountOverview): void => {
      this.accountSignInBusy = false;
      this.account = overview;
      this.accountLoading = false;
      this.accountLoaded = true;
      this.stopAccountPoll();
      if (overview.signedIn) {
        this.accountNote = '已登录 DeepSeek';
        this.accountEntered = true;
      } else {
        this.accountEntered = false;
        this.accountNote = '已取消登录';
      }
    }).catch((_err: Object): void => {
      this.accountSignInBusy = false;
      this.accountNote = '取消登录失败，请稍后重试';
    });
  }

  private accountDisplayName(): string {
    if (this.account.name.length > 0) {
      return this.account.name;
    }
    return '已登录 DeepSeek';
  }

  private accountSubtitle(): string {
    if (this.account.contact.length > 0) {
      return this.account.contact;
    }
    if (this.accountLoading && !this.account.profileLoaded) {
      return '正在读取账号信息…';
    }
    if (this.account.profileFailed) {
      return '账号资料暂不可用';
    }
    return 'DeepSeek 账号';
  }

  private rechargeBalanceText(): string {
    const text: string = walletListText(this.account.rechargeWallets);
    if (text.length > 0) {
      return text;
    }
    if (!this.account.balanceLoaded) {
      return this.accountLoading ? '读取中…' : '前往开放平台查看';
    }
    return '前往开放平台查看';
  }

  private bonusBalanceText(): string {
    const text: string = walletListText(this.account.bonusWallets);
    if (text.length > 0) {
      return text;
    }
    return this.account.balanceLoaded ? '' : (this.accountLoading ? '读取中…' : '前往开放平台查看');
  }

  private showBonusBalanceRow(): boolean {
    return this.account.bonusWallets.length > 0 || !this.account.balanceLoaded;
  }

  private openAccountSheet(): void {
    this.accountNote = '';
    this.notice = '';
    this.refreshAccountHeader();
    this.showSheet('account');
  }

  private openAccountLink(url: string): void {
    if (url.length === 0) {
      this.accountNote = '暂未获取到开放平台入口';
      return;
    }
    this.openAboutLink(url);
  }

  private confirmAccountSignOut(): void {
    if (this.accountSignOutBusy) {
      return;
    }
    this.accountSignOutBusy = true;
    this.hub.hasRunningAccountTasks().then((running: boolean): void => {
      this.accountSignOutBusy = false;
      this.showAccountSignOutDialog(running);
    }).catch((_err: Object): void => {
      this.accountSignOutBusy = false;
      this.showAccountSignOutDialog(false);
    });
  }

  private showAccountSignOutDialog(running: boolean): void {
    this.getUIContext().showAlertDialog({
      title: '退出登录？',
      message: running
        ? '当前有任务正在执行，退出登录会打断这些任务，是否继续？'
        : '退出登录不会丢失任何数据，你仍可以登录此账号。',
      autoCancel: true,
      systemMaterial: dialogMaterial(),
      primaryButton: {
        value: '取消',
        action: (): void => {
        }
      },
      secondaryButton: {
        value: '退出登录',
        action: (): void => {
          this.performAccountSignOut();
        }
      }
    });
  }

  private performAccountSignOut(): void {
    if (this.accountSignOutBusy) {
      return;
    }
    this.accountSignOutBusy = true;
    this.accountNote = '';
    this.hub.signOutAccount().then((ok: boolean): void => {
      this.accountSignOutBusy = false;
      if (!ok) {
        this.accountNote = '退出登录失败，请稍后重试';
        return;
      }
      this.account = emptyAccountOverview();
      this.accountAvatarFailed = false;
      this.accountEntered = false;
      this.accountSignInFlow = false;
      this.accountAutoOpenUrl = '';
      setAccountBrowserLogin(false);
      this.stopAccountPoll();
      this.accountNote = '已退出 DeepSeek 账号';
    }).catch((_err: Object): void => {
      this.accountSignOutBusy = false;
      this.accountNote = '退出登录失败，请稍后重试';
    });
  }

  private openModelsSheet(): void {
    this.settingsNote = '';
    this.notice = '';
    this.modelsPage = '';
    this.hub.refreshSettings().catch((_err: Object) => {});
    this.hub.loadStaticFacts().catch((_err: Object) => {});
    this.showSheet('modelsettings');
  }

  /** 从设置页（我的）直接打开一个设置子页；不再经过抽屉里的设置中心首页。 */
  private openSettingsSubpage(tab: string): void {
    this.settingsNote = '';
    this.notice = '';
    if (tab === 'presets' || tab === 'credentials' || tab === 'general' || tab === 'permissions') {
      this.hub.refreshSettings().catch((_err: Object) => {});
    }
    if (tab === 'presets') {
      this.hub.refreshAgentPresets().catch((_err: Object) => {});
    } else if (tab === 'skills') {
      this.hub.refreshSkills().catch((_err: Object) => {});
    }
    this.settingsTab = tab;
    this.generalPage = '';
    this.generalItemKey = '';
    this.generalItemDraft = '';
    this.generalItemSwitch = false;
    this.diagnosticsPage = '';
    this.showSheet('settings');
  }

  private openPluginsSheet(): void {
    this.notice = '';
    this.hub.loadStaticFacts().catch((_err: Object) => {});
    this.showSheet('plugins');
  }

  /** 打开模型设置的二级页（models=可用模型，add=添加模型方式选择，providers=第三方模型提供商，credentials=自定义模型 API）。 */
  private openModelsPage(page: string): void {
    if (page === 'providers') {
      this.hub.refreshProviderCatalog().catch((_err: Object) => {});
    } else if (page === 'credentials') {
      this.credentialEditing = '';
      this.credentialDraft = '';
      this.credentialNote = '';
      this.hub.refreshSettings().catch((_err: Object) => {});
    }
    this.modelsPage = page;
  }

  /** 模型设置各层的固定顺序，用于决定横向滑入/滑出方向。 */
  private modelsPageIndex(): number {
    if (this.sheet === 'addmodel') {
      return 5;
    }
    if (this.modelsPage === 'models') {
      return 1;
    }
    if (this.modelsPage === 'add') {
      return 2;
    }
    if (this.modelsPage === 'providers') {
      return 3;
    }
    if (this.modelsPage === 'credentials') {
      return 4;
    }
    return 0;
  }

  private modelsLayerOffset(index: number): string {
    const current: number = this.modelsPageIndex();
    if (current === index) {
      return '0%';
    }
    return index > current ? '28%' : '-28%';
  }

  private modelsHomeActive(): boolean {
    return this.sheet === 'modelsettings' && this.modelsPage.length === 0;
  }

  private modelsSubActive(page: string): boolean {
    return this.sheet === 'modelsettings' && this.modelsPage === page;
  }

  /** 直接打开某个 General 分组对应的独立浮窗（每个分组一个浮窗，不再经过通用设置首页）。 */
  private openGeneralGroupSheet(groupTitle: string): void {
    this.settingsNote = '';
    this.notice = '';
    this.generalItemKey = '';
    this.generalItemDraft = '';
    this.generalItemSwitch = false;
    this.hub.refreshSettings().catch((_err: Object) => {});
    this.settingsTab = 'general';
    this.generalPage = groupTitle;
    this.diagnosticsPage = '';
    this.showSheet('settings');
  }

  /** 打开单个通用设置项子页，并带入当前值作为草稿。 */
  private openGeneralItemSheet(item: SettingItem): void {
    this.settingsNote = '';
    this.generalItemKey = item.key;
    this.generalItemDraft = item.key === 'ui-chat.transcriptView' ? transcriptMode(item.textValue) : item.textValue;
    this.generalItemSwitch = item.boolValue;
  }

  /** 从单个设置项子页返回到所属分组列表。 */
  private backGeneralItem(): void {
    this.settingsNote = '';
    this.generalItemKey = '';
    this.generalItemDraft = '';
    this.generalItemSwitch = false;
  }

  private generalItemHomeActive(): boolean {
    return this.generalItemKey.length === 0;
  }

  private generalItemSubActive(): boolean {
    return this.generalItemKey.length > 0;
  }

  private openDiagnosticsPage(page: string): void {
    this.diagnosticsPage = page;
  }

  private diagnosticsHomeActive(): boolean {
    return this.sheet === 'settings' && this.settingsTab === 'diagnostics' && this.diagnosticsPage.length === 0;
  }

  private diagnosticsSubActive(page: string): boolean {
    return this.sheet === 'settings' && this.settingsTab === 'diagnostics' && this.diagnosticsPage === page;
  }

  private defaultModelSummary(): string {
    const name: string = this.defaultModelName();
    const effort: string = this.defaultModelEffortLabel();
    return effort.length > 0 ? `${name} · ${effort}` : name;
  }

  private openAddModelSheet(): void {
    this.addModelRoute = '';
    this.addModelName = '';
    this.addModelBaseUrl = '';
    this.addModelApi = this.snap.piAiProtocols.length > 0 ? this.snap.piAiProtocols[0] : '';
    this.addModelId = '';
    this.addModelDisplay = '';
    this.addModelKey = '';
    this.addModelNote = '';
    this.addModelBusy = false;
    this.hub.refreshSettings().catch((_err: Object) => {});
    this.showSheet('addmodel');
  }

  private async submitAddModel(): Promise<void> {
    if (this.addModelBusy) {
      return;
    }
    const route: string = this.addModelRoute.trim();
    const taken: string[] = [];
    for (let i = 0; i < this.snap.piAiProviders.length; i++) {
      taken.push(this.snap.piAiProviders[i].route);
    }
    let check = checkRoute(route, taken);
    if (!check.ok) {
      this.addModelNote = check.message;
      return;
    }
    check = checkBaseURL(this.addModelBaseUrl);
    if (!check.ok) {
      this.addModelNote = check.message;
      return;
    }
    check = checkProtocol(this.addModelApi, this.snap.piAiProtocols);
    if (!check.ok) {
      this.addModelNote = check.message;
      return;
    }
    const modelId: string = this.addModelId.trim();
    const models: PiAiModelRow[] = [{
      id: modelId,
      name: this.addModelDisplay.trim(),
      contextWindow: 0,
      maxTokens: 0
    }];
    check = checkModels(models);
    if (!check.ok) {
      this.addModelNote = check.message;
      return;
    }
    check = checkApiKeyDraft(this.addModelKey);
    if (!check.ok) {
      this.addModelNote = check.message;
      return;
    }
    const storesKey: boolean = this.addModelKey.trim().length > 0;
    const keyRef: string = deriveKeyRef(route);
    const view: PiAiProviderView = {
      route: route,
      displayName: this.addModelName.trim(),
      baseURL: this.addModelBaseUrl.trim(),
      api: this.addModelApi,
      apiKeyEnv: storesKey ? keyRef : '',
      models: models
    };
    const profile: Record<string, Object> = buildRouteProfile(view, storesKey, keyRef);
    this.addModelBusy = true;
    this.addModelNote = '正在保存模型提供方…';
    try {
      const res = await this.hub.writeSettingPath(PIAI_SETTINGS_NS, piAiRoutePath(route), profile as Object);
      if (res.outcome !== SettingsWriteOutcome.OK) {
        this.addModelNote = res.message;
        return;
      }
      if (storesKey) {
        const stored: CredentialWriteResult = await this.hub.setCredential(keyRef, this.addModelKey.trim());
        if (!stored.ok) {
          this.addModelNote = `提供方已保存，但密钥未写入：${stored.message}`;
          return;
        }
      }
      this.settingsNote = `已添加模型提供方「${route}」${storesKey ? '，密钥已写入' : ''}。`;
      this.notice = this.settingsNote;
      this.hub.refreshSettings().catch((_err: Object) => {});
      this.hub.loadStaticFacts().catch((_err: Object) => {});
      this.openModelsSheet();
      this.settingsNote = this.notice;
    } catch (e) {
      this.addModelNote = `保存失败：${(e as Error).message}`;
    } finally {
      this.addModelBusy = false;
    }
  }

  private clearPairingExit(): void {
    if (this.pairingExitTimer >= 0) {
      clearTimeout(this.pairingExitTimer);
      this.pairingExitTimer = -1;
    }
    this.pairingViewPage = '';
  }

  private openPairingSheet(): void {
    this.pairingUri = '';
    this.pairingToken = '';
    this.pairingNote = '';
    this.ossCode = '';
    this.pairingBusy = false;
    this.scanning = false;
    this.pairingPage = '';
    this.clearPairingExit();
    this.stopOssPairPoll();
    this.showSheet('pairing');
    this.hostClient.hostPairState().then((res): void => {
      if (res.ok && res.body !== undefined) {
        this.applyHostPairSnapshot(res.body);
      }
    }).catch((_err: Object) => {});
  }

  private openPairingPage(page: string): void {
    this.clearPairingExit();
    this.pairingPage = page;
    this.pairingViewPage = page;
    this.pairingNote = '';
  }

  private backPairingPage(): void {
    if (this.pairingBusy || this.scanning) {
      return;
    }
    const leaving: string = this.pairingPage;
    this.pairingPage = '';
    this.pairingNote = '';
    if (leaving.length === 0) {
      this.clearPairingExit();
      return;
    }
    // 详情层还要播放 380ms 滑出动画，期间保持其内容与底部按钮不变，动画结束后再清展示态
    this.pairingViewPage = leaving;
    if (this.pairingExitTimer >= 0) {
      clearTimeout(this.pairingExitTimer);
    }
    this.pairingExitTimer = setTimeout((): void => {
      this.pairingExitTimer = -1;
      this.pairingViewPage = '';
    }, 420);
  }

  private async scanPairing(): Promise<void> {
    if (this.scanning || this.pairingBusy) {
      return;
    }
    this.scanning = true;
    this.pairingNote = '正在打开扫码…';
    try {
      const ctx: common.UIAbilityContext = getContext(this) as common.UIAbilityContext;
      const result = await scanBarcode.startScanForResult(ctx, { scanTypes: [scanCore.ScanType.QR_CODE] });
      const text: string = result !== undefined && result !== null && typeof result.originalValue === 'string'
        ? result.originalValue : '';
      this.scanning = false;
      if (text.length === 0) {
        this.pairingNote = '已取消扫码';
        if (this.sheet !== 'pairing') {
          this.showSheet('pairing');
        }
        return;
      }
      await this.handlePairingText(text);
    } catch (e) {
      this.scanning = false;
      this.pairingNote = '扫码失败或已取消';
    }
    if (this.sheet !== 'pairing') {
      this.showSheet('pairing');
    }
  }

  private async handlePairingText(text: string): Promise<void> {
    const value: string = text.trim();
    if (value.length === 0) {
      this.pairingNote = '请扫码或粘贴配对链接';
      return;
    }
    this.pairingBusy = true;
    this.ossCode = '';
    this.pairingNote = '正在配对…';
    try {
      if (value.startsWith('dshkit:')) {
        const res = await this.hostClient.connectRemote(value, this.pairingToken.trim());
        if (res.ok) {
          this.pairingNote = '配对成功，远程主机已加入主机列表。';
          this.pairingUri = '';
          this.pairingToken = '';
          await this.loadHosts();
        } else {
          this.pairingNote = `连接失败：${res.error}`;
        }
        return;
      }
      if (/^https?:\/\//i.test(value)) {
        const res = await this.hostClient.ossPairStart(value);
        if (res.ok && res.body !== undefined) {
          const code: string = getString(res.body, 'verificationCode') ?? '';
          this.ossCode = code;
          this.pairingUri = '';
          this.pairingNote = code.length > 0
            ? `已读取配对码，请把 8 位验证码 ${code} 告诉对方，并在对方设备上确认绑定。`
            : '配对请求已发送，等待对方确认…';
          this.startOssPairPoll();
        } else {
          this.pairingNote = `配对失败：${res.error}`;
        }
        return;
      }
      this.pairingNote = '无法识别的内容：请扫描 DSHM 或 Remote 配对二维码';
    } catch (e) {
      this.pairingNote = `配对失败：${(e as Error).message}`;
    } finally {
      this.pairingBusy = false;
    }
  }

  private stopOssPairPoll(): void {
    if (this.pairPollTimer !== -1) {
      clearInterval(this.pairPollTimer);
      this.pairPollTimer = -1;
    }
  }

  private startOssPairPoll(): void {
    this.stopOssPairPoll();
    this.pairPollTimer = setInterval((): void => {
      this.hostClient.ossPairStatus().then((res): void => {
        if (!res.ok || res.body === undefined) {
          return;
        }
        const state: string = getString(res.body, 'state') ?? '';
        if (state === 'completed') {
          this.stopOssPairPoll();
          this.ossCode = '';
          this.pairingNote = '配对完成，远程主机已加入主机列表。';
          this.loadHosts().catch((_err: Object) => {});
        } else if (state === 'failed' || state === 'expired' || state === 'cancelled') {
          this.stopOssPairPoll();
          const reason: string = getString(res.body, 'failureReason') ?? '';
          this.pairingNote = `配对结束：${state}${reason.length > 0 ? '（' + reason + '）' : ''}`;
        }
      }).catch((_err: Object) => {});
    }, 2200);
  }

  private applyHostPairSnapshot(body: Record<string, Object>): void {
    this.hostPairRunning = getBoolean(body, 'running') === true;
    this.hostPairUri = getString(body, 'uri') ?? '';
    this.hostPairCode = getString(body, 'manualCode') ?? '';
    this.hostPairExpires = getNumber(body, 'expiresAt') ?? 0;
    if (!this.hostPairRunning) {
      this.hostPairUri = '';
      this.hostPairCode = '';
      this.hostPairExpires = 0;
    }
  }

  private async generateHostPairing(): Promise<void> {
    if (this.pairingBusy) {
      return;
    }
    this.pairingBusy = true;
    this.pairingNote = '正在生成配对码…';
    try {
      const res = await this.hostClient.hostPair(this.pairIncludeToken);
      if (res.ok && res.body !== undefined) {
        this.applyHostPairSnapshot(res.body);
        this.pairingNote = this.hostPairCode.length > 0
          ? '配对码已生成，5 分钟内有效。'
          : '已开启被连接，可直接用其他设备扫码配对。';
      } else {
        this.pairingNote = `生成配对码失败：${res.error}`;
      }
    } catch (e) {
      this.pairingNote = `生成配对码失败：${(e as Error).message}`;
    } finally {
      this.pairingBusy = false;
    }
  }

  private async stopHostPairing(): Promise<void> {
    if (this.pairingBusy) {
      return;
    }
    this.pairingBusy = true;
    try {
      const res = await this.hostClient.hostStop();
      if (res.ok) {
        this.hostPairRunning = false;
        this.hostPairUri = '';
        this.hostPairCode = '';
        this.hostPairExpires = 0;
        this.pairingNote = '已停止被连接。';
      } else {
        this.pairingNote = `停止失败：${res.error}`;
      }
    } finally {
      this.pairingBusy = false;
    }
  }

  /** 把当前选中会话同步到 AppStorage，供耳机语音发送/展示使用（与 WebApp 的 reportActiveSession 同键）。 */
  private publishActiveSession(snapshot: HubSnapshot): void {
    try {
      const sid: string = snapshot.selectedSessionId;
      const item: SessionListItem | undefined = snapshot.sessions.find((row: SessionListItem): boolean => row.id === sid);
      const title: string = item !== undefined ? sessionTitle(item) : '';
      if (AppStorage.get<string>('dshActiveSessionId') !== sid) {
        AppStorage.setOrCreate<string>('dshActiveSessionId', sid);
      }
      if (AppStorage.get<string>('dshActiveSessionTitle') !== title) {
        AppStorage.setOrCreate<string>('dshActiveSessionTitle', title);
      }
    } catch (_e) { /* ignore */ }
  }

  private openDevicePage(page: string): void {
    this.devicePage = page;
    this.deviceNote = '';
  }

  private backDevicePage(): void {
    if (this.deviceBusy || this.deviceDiscovering) {
      return;
    }
    this.devicePage = '';
    this.deviceNote = '';
  }

  private openDeviceControlSheet(): void {
    this.deviceNote = '';
    this.deviceBusy = false;
    this.devicePage = '';
    this.showSheet('devicecontrol');
    this.refreshDeviceControl().catch((_err: Object) => {});
  }

  private async refreshDeviceControl(): Promise<void> {
    const res = await this.hostClient.deviceControlState();
    if (res.ok && res.body !== undefined) {
      this.applyDeviceControlState(res.body);
    } else {
      this.deviceNote = `读取设备控制状态失败：${res.error}`;
    }
  }

  private applyDeviceControlState(body: Record<string, Object>): void {
    this.deviceAuthorized = getBoolean(body, 'authenticated') === true;
    this.deviceAutoReconnect = getBoolean(body, 'autoReconnect') === true;
    const draftPort: number = getNumber(body, 'draftPort') ?? 0;
    const savedPort: number = getNumber(body, 'port') ?? 0;
    if (this.devicePort.length === 0) {
      const port: number = draftPort > 0 ? draftPort : savedPort;
      if (port > 0) {
        this.devicePort = String(port);
      }
    }
  }

  private async discoverDevicePort(): Promise<void> {
    if (this.deviceDiscovering) {
      return;
    }
    this.deviceDiscovering = true;
    this.deviceNote = '正在查找本机无线调试端口…';
    try {
      const res = await this.hostClient.deviceDiscover();
      if (res.body !== undefined) {
        const port: number = getNumber(res.body, 'port') ?? 0;
        if (port > 0) {
          this.devicePort = String(port);
          this.deviceNote = `已发现无线调试端口 ${port}，请点“授权连接”。`;
        } else {
          const reason: string = getString(res.body, 'error') ?? '';
          this.deviceNote = reason.length > 0 ? `未找到端口：${reason}` : '未找到无线调试端口，请确认已开启无线调试后手动输入。';
        }
      } else {
        this.deviceNote = `查找端口失败：${res.error}`;
      }
    } catch (e) {
      this.deviceNote = `查找端口失败：${(e as Error).message}`;
    } finally {
      this.deviceDiscovering = false;
    }
  }

  private async authorizeDevice(): Promise<void> {
    if (this.deviceBusy) {
      return;
    }
    const port: number = Number(this.devicePort.trim());
    if (!this.devicePort.trim().match(/^[0-9]{1,5}$/) || port < 1 || port > 65535) {
      this.deviceNote = '请输入手机「无线调试」页面显示的端口';
      return;
    }
    this.deviceBusy = true;
    this.deviceNote = '正在请求系统 HDC 授权认证…';
    try {
      const res = await this.hostClient.deviceAuthorize(port);
      if (res.ok) {
        this.deviceAuthorized = true;
        this.deviceNote = 'HDC 授权认证成功，本机无线调试已连接。';
      } else {
        const reason: string = res.body !== undefined ? (getString(res.body, 'error') ?? '') : '';
        this.deviceNote = `授权失败：${reason.length > 0 ? reason : res.error}`;
      }
    } catch (e) {
      this.deviceNote = `授权失败：${(e as Error).message}`;
    } finally {
      this.deviceBusy = false;
    }
  }

  private async saveDeviceAutoReconnect(value: boolean): Promise<void> {
    this.deviceAutoReconnect = value;
    const body: Record<string, Object> = { 'autoReconnect': value };
    const res = await this.hostClient.deviceControlSave(body);
    if (!res.ok) {
      this.deviceAutoReconnect = !value;
      this.deviceNote = `保存设置失败：${res.error}`;
    } else {
      this.deviceNote = value ? '已开启自动重连。' : '已关闭自动重连。';
    }
  }

  private openHarmonyPage(page: string): void {
    if (page === 'recovery') {
      this.openRecoveryFromHarmony();
      return;
    }
    this.harmonyPage = page;
    this.floatingNote = '';
  }

  private backHarmonyPage(): void {
    this.harmonyPage = '';
    this.floatingNote = '';
  }

  private openHarmonySheet(): void {
    this.floatingNote = '';
    this.harmonyPage = '';
    this.showSheet('harmony');
    this.refreshFloating().catch((_err: Object) => {});
    if (this.floatingPollTimer >= 0) {
      clearInterval(this.floatingPollTimer);
    }
    this.floatingPollTimer = setInterval((): void => {
      if (this.sheet === 'harmony') {
        this.refreshFloating().catch((_err: Object) => {});
      }
    }, 3000);
  }

  private applyFloatingState(body: Record<string, Object>): void {
    // POST /dshm-floating/api/settings 只回 settings 字段，不包含运行态；
    // 若整包覆盖会把正在运行的 title/running/waiting/state 清空，故按字段存在性局部更新。
    const enabled: boolean | undefined = getBoolean(body, 'enabled');
    if (enabled !== undefined) {
      this.floatingEnabled = enabled;
    }
    const phase: string | undefined = getString(body, 'state');
    if (phase !== undefined && phase.length > 0) {
      this.floatingPhase = phase;
    }
    const running: number | undefined = getNumber(body, 'running');
    if (running !== undefined) {
      this.floatingRunning = running;
    }
    const waiting: number | undefined = getNumber(body, 'waiting');
    if (waiting !== undefined) {
      this.floatingWaiting = waiting;
    }
    const title: string | undefined = getString(body, 'title');
    if (title !== undefined) {
      this.floatingTitle = title;
    }
    const sessionTitle: string | undefined = getString(body, 'sessionTitle');
    if (sessionTitle !== undefined) {
      this.floatingSessionTitle = sessionTitle;
    }
    const content: string | undefined = getString(body, 'content');
    if (content !== undefined) {
      this.floatingContent = content;
    }
    const bg: string = getString(body, 'bgColor') ?? '';
    if (/^#[0-9a-fA-F]{6}$/.test(bg)) {
      this.floatingBg = bg;
    }
    const fg: string = getString(body, 'fgColor') ?? '';
    if (/^#[0-9a-fA-F]{6}$/.test(fg)) {
      this.floatingFg = fg;
    }
    const opacity: number = getNumber(body, 'opacity') ?? -1;
    if (opacity >= 10 && opacity <= 100) {
      this.floatingOpacity = opacity;
    }
    const privacy: boolean | undefined = getBoolean(body, 'privacy');
    if (privacy !== undefined) {
      this.floatingPrivacy = privacy;
    }
  }

  private async refreshFloating(): Promise<void> {
    const res = await this.hostClient.floatingStatus();
    if (res.ok && res.body !== undefined) {
      this.applyFloatingState(res.body);
    } else {
      this.floatingNote = `读取悬浮球状态失败：${res.error}`;
    }
  }

  private async saveFloating(body: Record<string, Object>): Promise<void> {
    if (this.floatingBusy) {
      return;
    }
    this.floatingBusy = true;
    this.floatingNote = '';
    try {
      const res = await this.hostClient.floatingSave(body);
      if (res.ok && res.body !== undefined) {
        this.applyFloatingState(res.body);
      } else {
        this.floatingNote = `保存失败：${res.error}`;
      }
    } catch (e) {
      this.floatingNote = `保存失败：${(e as Error).message}`;
    } finally {
      this.floatingBusy = false;
    }
  }

  private openNativeCloudSync(): void {
    this.closeSheet();
    setTimeout(() => {
      this.onOpenCloudSync();
    }, 120);
  }

  private syncBackgroundJobs(): void {
    if (this.detailOpen && this.jobDetailMounted && this.active && this.appForegroundActive) {
      this.hub.watchBackgroundJobs(this.snap.selectedSessionId);
    } else {
      this.hub.unwatchBackgroundJobs();
    }
  }

  private onActiveChanged(): void {
    if (this.jobDetailMounted) { this.syncBackgroundJobs(); }
    this.syncPendingSheet();
    if (!this.active) {
      this.dismissHistoryImage();
      this.releaseImeUnderlayHold();
      this.cancelSessionPressPrefetch();
      this.cancelDictation();
      if (!this.systemPickerActive && !this.dictationPermissionBusy) {
        this.cancelComposerFocusRestore();
      }
      if (this.mobileDraftStore !== undefined) {
        this.persistActiveMobileDrafts();
        this.flushMobileDraftsNow();
      }
      this.pendingNativeLaunch = undefined;
      this.stopReadAloud();
      this.stopEffortStarTimer();
      return;
    }
    if (this.active) {
      // 隐藏/后台期间 listener 只置脏标记；重新显示时一次性补齐最新快照。
      this.flushSnapshotNow();
      this.syncEffortStarTimer();
      if (this.launchUrl.length > 0) {
        this.hostClient.configure(this.launchUrl);
        this.loadHosts();
      }
      this.startOrRefresh(false);
      this.consumeNativeLaunchAction();
      this.syncHomeViewportCompact();
      this.scheduleComposerFocusRestore(COMPOSER_FOCUS_RESTORE_DELAY_MS);
    }
  }

  /** 回到前台：补上后台期间跳过的快照更新（不重新订阅/不重建连接）。 */
  private onForegroundActiveChanged(): void {
    if (this.jobDetailMounted) { this.syncBackgroundJobs(); }
    this.syncPendingSheet();
    if (!this.appForegroundActive) {
      // DocumentViewPicker may background the app while the owner sheet remains open.
      if (!this.historyImageSaving) { this.dismissHistoryImage(); }
      this.releaseImeUnderlayHold();
      this.cancelSessionPressPrefetch();
      this.cancelDictation();
      if (!this.systemPickerActive && !this.dictationPermissionBusy) {
        this.cancelComposerFocusRestore();
      }
      if (this.mobileDraftStore !== undefined) {
        this.persistActiveMobileDrafts();
        this.flushMobileDraftsNow();
      }
      if (this.snapshotFlushTimer >= 0) {
        clearTimeout(this.snapshotFlushTimer);
        this.snapshotFlushTimer = -1;
      }
      this.historyFlushQueued = false;
      this.pendingSnapshot = undefined;
      this.snapshotDirty = true;
      this.stopEffortStarTimer();
      return;
    }
    if (!this.active) {
      return;
    }
    this.flushSnapshotNow();
    if (this.mobileDraftStore !== undefined) {
      this.persistActiveMobileDrafts();
      this.flushMobileDraftsNow();
    }
    this.scheduleComposerFocusRestore(COMPOSER_FOCUS_RESTORE_DELAY_MS);
    this.syncEffortStarTimer();
  }

  /** 立即消费最新 Hub 快照（取消尚未触发的节流定时器）。 */
  private flushSnapshotNow(): void {
    if (this.snapshotFlushTimer >= 0) {
      clearTimeout(this.snapshotFlushTimer);
      this.snapshotFlushTimer = -1;
    }
    this.historyFlushQueued = false;
    this.pendingSnapshot = undefined;
    this.snapshotDirty = false;
    this.applySnapshot(this.hub.snapshot());
  }

  /** 一个会话目的页。通知在详情内切换目标时复用导航栈，由列表重新定位。 */
  private onChromeLayoutChanged(): void {
    this.releaseImeUnderlayHold();
    this.syncRootKeyboardOpen();
    this.syncHomeViewportCompact();
    if (this.tab !== TAB_SESSIONS || this.detailOpen) {
      this.cancelSessionSearchTimers();
    } else if (this.sessionSearchOpen) {
      this.onSessionQueryChanged(true);
    }
    if (this.dictation !== undefined || this.dictationPermissionBusy) {
      const homeScope: boolean = this.dictationTargetHome || this.dictationPermissionHome;
      const stillVisible: boolean = homeScope ? this.tab === TAB_HOME && !this.detailOpen : this.detailOpen;
      if (!stillVisible) {
        this.cancelDictation();
      }
    }
    if (this.detailOpen) {
      if (this.hdsStack.size() === 0) {
        this.hdsStack.pushPathByName('conversation', this.snap.selectedSessionId, true);
      }
    } else {
      this.detailScrollFrame = undefined;
      if (this.hdsStack.size() > 0) {
        this.hdsStack.pop(true);
      }
      this.onNeedLightChrome();
    }
    this.syncPendingSheet();
  }

  private onLaunchUrlChanged(): void {
    if (this.connectedKey.length > 0) {
      this.pendingNativeLaunch = undefined;
    }
    this.cachedLocalWorkspaceRead = false;
    if (this.launchUrl.length === 0) {
      return;
    }
    this.hostClient.configure(this.launchUrl);
    this.loadHosts();
    if (this.active) {
      this.startOrRefresh(false);
    }
  }

  private onActiveHostStorageChanged(): void {
    this.clearPresetPreview();
    this.bindComposerHost();
    this.pendingNativeLaunch = undefined;
    if (!this.active) {
      // 非激活期间主机变了：下次显示时按新主机重连
      this.connectedKey = '';
      this.syncPendingSheet();
      return;
    }
    this.startOrRefresh(false);
    this.syncPendingSheet();
  }

  private applySnapshot(snapshot: HubSnapshot): void {
    const selectionChanged: boolean = snapshot.selectedSessionId !== this.lastSelectedSession;
    const previous: HubSnapshot | undefined = this.previousSnapshot;
    this.previousSnapshot = snapshot;
    const historyChanged: boolean = selectionChanged || !previous || previous.trajectory !== snapshot.trajectory;
    const pendingChanged: boolean = selectionChanged || !previous || previous.pending !== snapshot.pending;
    const settingsChanged: boolean = !previous || previous.settings !== snapshot.settings;
    // 只有运行中的会话使用轨迹补齐子任务。阅读已完成的历史不必重新遍历所有工作区。
    const tasksChanged: boolean = !previous || previous.sessions !== snapshot.sessions ||
      previous.running !== snapshot.running || (snapshot.running && historyChanged);
    if (this.sheet === 'historyImage' && (selectionChanged || snapshot.phase !== HubPhase.LIVE || !snapshot.connected)) {
      this.closeSheet();
    }
    if (selectionChanged) {
      if (this.locatedEntryId) { this.clearLocatedMessage(); }
      if (this.sheet === 'sessionGoal' || this.sheet === 'files' || this.sheet === 'replyUsage' || this.sheet === 'replyFeedback'
        || this.sheet === 'sessionFeedback' || this.sheet === 'planPreview' || this.sheet === 'changeReview'
        || this.sheet === 'compactPreview'
        || this.sheet === 'agentRoster' || this.sheet === 'turnQueue' || this.sheet === 'backgroundJobs' || this.sheet === 'turnTodos') {
        this.closeSheet();
      }
      this.cachedEntries = [];
      this.cachedPending = [];
    }
    if (historyChanged) {
      this.entriesReady = false;
    }
    if (pendingChanged) {
      this.pendingReady = false;
    }
    if (tasksChanged) {
      this.derivedReady = false;
    }
    if (!previous || previous.models !== snapshot.models) {
      this.modelGroupsReady = false;
    }
    this.snapshotVersion++;
    this.snap = snapshot;
    const archivedNow: string[] = snapshot.archivedSessionIds ?? [];
    const selectedNow: string = snapshot.selectedSessionId ?? '';
    const parentNow: string = snapshot.subagentParentId ?? '';
    const archiveInputBlocked: boolean = archivedNow.includes(selectedNow) ||
      (parentNow.length > 0 && archivedNow.includes(parentNow));
    if (archiveInputBlocked && this.lastArchiveInputState === 0) {
      this.clearSuggestions();
      this.conversationComposerFocused = false;
      if (this.dictation !== undefined && this.dictationActive() && !this.dictationTargetHome) {
        this.cancelDictation();
      }
    }
    this.lastArchiveInputState = archiveInputBlocked ? 1 : 0;
    if (this.sheet === 'planPreview' && !this.planPreviewCurrent(this.planPreviewTicket)) {
      this.closeSheet();
    }
    if (this.sheet === 'changeReview' && !this.changeReviewCurrent(this.changeReviewTicket)) {
      this.closeSheet();
    }
    if (this.sheet === 'compactPreview' && !this.compactPreviewCurrent(this.compactPreviewTicket)) {
      this.closeSheet();
    }
    if (this.jobDetailMounted && (selectionChanged || previous?.connected !== snapshot.connected)) {
      this.syncBackgroundJobs();
    }
    if ((this.sheet === 'sessionActions' || this.sheet === 'sessionExport') && (this.actionHost !== snapshot.sessionActionHost ||
      (this.sheet === 'sessionExport' && this.exportSessionId !== snapshot.selectedSessionId))) {
      this.closeSheet();
    }
    if (this.sheet === 'turnTodos' && snapshot.todos.length === 0) {
      this.closeSheet();
    }
    if (selectionChanged || !previous || previous.sessions !== snapshot.sessions) {
      this.messageWorkspace = this.selectedSession()?.cwd ?? '';
    }
    if (this.sheet === 'files' && previous?.fileNodes !== snapshot.fileNodes) {
      this.fileListingRevision++;
    }
    this.selectComposer(snapshot.selectedSessionId);
    if (this.composerHost === this.activeHostId && this.composerSession.length > 0 &&
      snapshot.selectedSessionId === this.composerSession &&
      this.sessionInput.draftHost === this.composerHost && this.sessionInput.draftSession === this.composerSession) {
      this.sessionInput.draftAttachmentKnown = true;
      this.sessionInput.draftHasAttachments = snapshot.attachments.length > 0;
      if (snapshot.attachments.length > 0) {
        this.sessionInput.restoredNeedsAttachments = false;
        this.sessionMissingAttachments = false;
      }
    }
    const oldBody: number = this.chatBodyFontSize;
    const oldCode: number = this.chatCodeFontSize;
    if (!previous || previous.plugins !== snapshot.plugins) {
      this.refreshVisiblePlugins();
    }
    if (settingsChanged) {
      this.derivedGeneralGroups = this.phoneGeneralGroups(snapshot.settings);
      this.syncChatTypography();
      this.rebuildMeRows();
      this.rebuildSettingRows();
    }
    if (selectionChanged || !previous || previous.sessions !== snapshot.sessions) {
      this.publishActiveSession(snapshot);
    }
    this.rebuildGroups(snapshot.sessions, snapshot.archivedSessionIds);
    if (tasksChanged) {
      this.rebuildTaskRows();
    }
    if (selectionChanged) {
      this.lastSelectedSession = snapshot.selectedSessionId;
      this.optimisticSessionPermissionActive = false;
      this.optimisticSessionPermissionPreset = '';
      this.desiredSessionPermissionKey = '';
      if (this.pendingCreatedSessionPermissionId.length > 0
        && snapshot.selectedSessionId === this.pendingCreatedSessionPermissionId) {
        this.activatePendingCreatedSessionPermission();
      }
    } else if (this.optimisticSessionPermissionActive
      && snapshot.permissionsCurrent === this.optimisticSessionPermissionPreset) {
      this.optimisticSessionPermissionActive = false;
      this.optimisticSessionPermissionPreset = '';
    }
    // 默认模型只在 App 启动（当前选择尚为空或仍来自本地启动缓存）时作为初始选择；
    // Host 快照到达后核对：以 Host 的默认模型为准并回写本地缓存。
    if (snapshot.defaultSelection !== undefined) {
      if (this.currentModelId.length === 0
        || (this.bootModelFromCache && !this.modelUserTouched && !this.optimisticDefaultActive)) {
        this.bootModelFromCache = false;
        this.cachedModelActive = false;
        this.syncDefaultModel(snapshot);
      }
      this.cacheDefaultModelFromSnapshot(snapshot);
    }
    this.reconcileCachedPermission(snapshot);
    this.cachePermissionCatalogFromSnapshot(snapshot);
    this.syncPermissionChipLabel();
    this.reconcileCachedWorkspace(snapshot);
    this.reconcileThemeFromHostSnapshot(snapshot);
    if (snapshot.phase !== HubPhase.LIVE) {
      this.permissionBootRefreshed = false;
    } else if (!this.permissionBootRefreshed) {
      this.permissionBootRefreshed = true;
      this.hub.refreshPermissionCatalog().catch((_err: Object) => {});
      this.hub.refreshSettings().catch((_err: Object) => {});
    }
    if (this.detailOpen && (historyChanged || pendingChanged ||
      oldBody !== this.chatBodyFontSize || oldCode !== this.chatCodeFontSize)) {
      const oldLast: number = this.conversationRowSource.totalCount() - 1;
      const oldEntry: ConversationEntry | undefined = this.olderRequestKey && oldLast >= 0
        ? this.conversationRowSource.getData(oldLast).entry : undefined;
      const oldBodyPart: ConversationPart | undefined = oldEntry?.parts[oldEntry.parts.length - 1];
      this.rebuildConversationRows();
      const entries: ConversationEntry[] = this.conversationEntries();
      const pending: PendingItem[] = this.pendingForSelected();
      const tail: string = entries.length > 0 ? entries[entries.length - 1].key : '';
      // 前插旧记录时总行数会变，但末行没有变化，不应打断阅读。
      const key: string = `${snapshot.selectedSessionId}:${tail}`;
      let added: boolean = false;
      if (pendingChanged) {
        for (let i = 0; i < pending.length; i++) {
          const id: string = pending[i].id;
          if (!previous || !previous.pending.some((item: PendingItem): boolean => item.id === id)) {
            added = true;
            break;
          }
        }
      }
      if (key !== this.detailScrollKey || added) {
        this.detailScrollKey = key;
        if (this.detailAtBottom) {
          // 原生末尾布局只处理视口变化。追加消息时仍需定位到新的尾部占位项。
          this.scrollConversationToBottom(true);
        } else {
          // 补到工具或思考开头会给助手行换 key。末条正文没有改变时仍是同一条回复。
          const last: ConversationEntry | undefined = entries[entries.length - 1];
          const lastPart: ConversationPart | undefined = last?.parts[last.parts.length - 1];
          if (added || !oldBodyPart || oldBodyPart.kind !== 'text' || lastPart?.id !== oldBodyPart.id ||
            lastPart.text !== oldBodyPart.text) {
            this.detailHasNew = true;
          }
        }
      }
    }
    this.resolveNativeLaunch();
    this.syncPendingSheet();
  }

  private activeWork(entry: ConversationEntry): boolean {
    return entry.streaming || (entry.id === this.latestAssistantId && this.snap.running);
  }

  /** Host 把继续规划作为 PLAN_REVISION_REQUESTED 退回给模型，不是执行故障。 */
  private requestedPlanRevision(item: TrajectoryItem): boolean {
    if (item.toolName !== 'exit_plan_mode' || item.toolState !== ToolState.FAILED) {
      return false;
    }
    const reason: string = item.toolOutput.substring(0, 180);
    return /^(?:Error: )?The user chose to keep planning;/.test(reason)
      || /^PLAN_REVISION_REQUESTED(?:\b|:)/.test(reason);
  }

  private foldableTurn(entry: ConversationEntry): boolean {
    if (entry.tools.length === 0 || entry.errors.length > 0 ||
      (this.chatViewMode === 'verbose' && this.showCodeWork)) {
      return false;
    }
    const active: boolean = this.activeWork(entry);
    if (active && this.chatViewMode === 'detailed' && this.showCodeWork) {
      return false;
    }
    if (!active && ((entry.body.length === 0 && entry.parts[entry.parts.length - 1]?.kind !== 'image') ||
      (entry.parts[entry.parts.length - 1]?.kind !== 'text' && entry.parts[entry.parts.length - 1]?.kind !== 'image') ||
      (entry.id === this.latestAssistantId && this.chatDeferFold && this.showCodeWork))) {
      return false;
    }
    return !entry.tools.some((tool: TrajectoryItem) =>
      (tool.toolState === ToolState.FAILED && !this.requestedPlanRevision(tool)) || tool.toolState === ToolState.REJECTED ||
      (!active && (tool.toolState === ToolState.PENDING || tool.toolState === ToolState.RUNNING)));
  }

  private turnIsFolded(entry: ConversationEntry): boolean {
    return this.foldableTurn(entry) && (!this.showCodeWork || this.expandedTurns.indexOf(entry.id) < 0);
  }

  private toggleTurnSteps(id: string): void {
    this.expandedTurns = this.expandedTurns.indexOf(id) >= 0
      ? this.expandedTurns.filter((key: string): boolean => key !== id) : this.expandedTurns.concat([id]);
  }

  private finalReply(entry: ConversationEntry): string {
    for (let i = entry.parts.length - 1; i >= 0; i--) {
      if (entry.parts[i].kind === 'text' && entry.parts[i].text.trim().length > 0) {
        return entry.parts[i].text;
      }
    }
    return entry.body;
  }

  private visibleReply(entry: ConversationEntry): string {
    return this.chatFinalOnly && this.showCodeWork && !this.activeWork(entry) && this.turnIsFolded(entry)
      ? this.finalReply(entry) : entry.body;
  }

  private isReasoningExpanded(id: string): boolean {
    return this.expandedReasons.indexOf(id) >= 0;
  }

  private toggleReasoning(id: string): void {
    const next: string[] = this.expandedReasons.slice();
    const index: number = next.indexOf(id);
    if (index >= 0) {
      next.splice(index, 1);
    } else {
      next.push(id);
    }
    this.expandedReasons = next;
  }

  private isToolExpanded(id: string): boolean {
    return (this.expandedTools.indexOf(id) >= 0) !== (this.chatViewMode === 'verbose' && this.showCodeWork);
  }

  private toggleTool(id: string): void {
    const next: string[] = this.expandedTools.slice();
    const index: number = next.indexOf(id);
    if (index >= 0) {
      next.splice(index, 1);
    } else {
      next.push(id);
    }
    this.expandedTools = next;
  }

  /** 键盘避让布局是否仍生效：浮层覆盖键盘期间即使 IME 暂收起也保持原布局，避免跳变。 */
  private imeLayoutOpen(): boolean {
    return this.keyboardOpen || this.imeUnderlayHeight > 0;
  }

  private syncRootKeyboardOpen(): void {
    this.rootKeyboardOpen = !this.detailOpen && this.imeLayoutOpen();
  }

  private beginImeUnderlayHold(): void {
    if (this.imeUnderlayHeight > 0) {
      this.cancelImeUnderlayTimer();
    } else if (this.keyboardOpen && this.shellHeight > 0 && this.composerFocusTarget !== COMPOSER_FOCUS_NONE) {
      this.imeUnderlayHeight = this.shellHeight;
    }
  }

  private cancelImeUnderlayTimer(): void {
    if (this.imeUnderlayTimer >= 0) {
      clearTimeout(this.imeUnderlayTimer);
      this.imeUnderlayTimer = -1;
    }
  }

  private releaseImeUnderlayHold(): void {
    this.cancelImeUnderlayTimer();
    if (this.imeUnderlayHeight > 0) {
      this.imeUnderlayHeight = 0;
      this.syncRootKeyboardOpen();
    }
  }

  private onImeUnderlaySheetClosed(): void {
    if (this.imeUnderlayHeight <= 0) {
      return;
    }
    this.cancelImeUnderlayTimer();
    // 输入法恢复和窗口 RESIZE 可能不在同一帧，等实际高度收敛再解锁。
    if (!this.appForegroundActive || !this.active || (this.keyboardOpen && Math.abs(this.shellHeight - this.imeUnderlayHeight) < 0.5)) {
      this.releaseImeUnderlayHold();
      return;
    }
    // 硬件键盘、切后台或输入法拒绝弹出时不能永久锁住布局。
    this.imeUnderlayTimer = setTimeout((): void => {
      this.releaseImeUnderlayHold();
    }, IME_UNDERLAY_RESTORE_TIMEOUT_MS);
  }

  private onComposerKeyboardChanged(): void {
    this.syncPendingSheet();
    if (this.imeUnderlayHeight > 0) {
      if (this.keyboardOpen && !this.featureSheetVisible && !this.sheetDismissing
        && Math.abs(this.shellHeight - this.imeUnderlayHeight) < 0.5) {
        this.releaseImeUnderlayHold();
      }
      return;
    }
    this.syncRootKeyboardOpen();
    this.scheduleConversationEditorMeasure();
    if (this.active && this.detailOpen && this.detailAtBottom) {
      this.scrollConversationToBottom();
    }
  }

  private scrollConversationToBottomNow(): void {
    this.historyMotion++;
    this.jumpAnchorId = '';
    this.detailAtBottom = true;
    this.detailHasNew = false;
    this.scrollConversationToBottom(true);
  }

  private conversationBottomInset(): number {
    return this.imeLayoutOpen() ? 0 : this.bottomInset;
  }

  private conversationAttachmentStripExtra(): number {
    return this.snap.attachments.length > 0 ? 92 : 0;
  }

  private conversationCardHeight(): number {
    return this.expandedComposer()
      ? 102 + this.conversationEditorExtraHeight() + this.conversationAttachmentStripExtra()
      : 56;
  }

  /** 多行增量：展开态按原生文本域行数增加，键盘展开最多 5 行、收起最多 7 行。 */
  private conversationEditorVisibleLines(): number {
    return this.imeLayoutOpen() ? COMPOSER_EDITOR_IME_LINES : COMPOSER_EDITOR_REST_LINES;
  }

  private conversationEditorMaxExtraHeight(): number {
    return (this.conversationEditorVisibleLines() - 1) * COMPOSER_EDITOR_LINE_HEIGHT;
  }

  private conversationEditorExtraHeight(): number {
    if (!this.expandedComposer()) {
      return 0;
    }
    const maxExtra: number = this.conversationEditorMaxExtraHeight();
    const extra: number = this.conversationEditorExtra;
    return extra < 0 ? 0 : extra > maxExtra ? maxExtra : extra;
  }

  private conversationEditorHeight(): number {
    return COMPOSER_EDITOR_BASE_HEIGHT + this.conversationEditorExtraHeight();
  }

  private scheduleConversationEditorMeasure(): void {
    if (!this.detailOpen || !this.active || this.conversationEditorMeasurePending) {
      return;
    }
    if (this.sessionInput.text.length === 0 && this.editorText(this.editorRevision).length === 0) {
      return;
    }
    this.conversationEditorMeasurePending = true;
    const frame: ConversationFrame = new ConversationFrame((): void => {
      this.conversationEditorMeasurePending = false;
      this.measureConversationEditorHeight();
    });
    this.getUIContext().postFrameCallback(frame);
  }

  /** 读取 TextArea 原生正文真实行数，按固定行高决定 44vp 以上的增量，不做字符数估测。 */
  private measureConversationEditorHeight(): void {
    if (!this.detailOpen || !this.active) {
      return;
    }
    let extra: number = 0;
    if (this.expandedComposer()) {
      const rawLines: number = this.conversationEditorController.getTextContentLineCount();
      const lines: number = rawLines > 1 ? Math.floor(rawLines) : 1;
      const visible: number = Math.min(lines, this.conversationEditorVisibleLines());
      extra = Math.max(0, visible - 1) * COMPOSER_EDITOR_LINE_HEIGHT;
    }
    if (this.sessionInput.text.length > 0) {
      this.sessionInput.editorExtra = extra;
    } else if (this.sessionInput.editorExtra !== 0) {
      this.sessionInput.editorExtra = 0;
    }
    if (Math.abs(extra - this.conversationEditorExtra) > 0.5) {
      this.conversationEditorExtra = extra;
    }
  }

  /** 程序改写正文（切会话、建议替换、听写、发送清空）后在新帧恢复原生光标。 */
  private scheduleConversationEditorCaret(): void {
    if (!this.detailOpen || !this.active) {
      return;
    }
    const revision: number = this.editorRevision;
    if (this.editorText(revision).length === 0) {
      return;
    }
    const draft: MobileTextDraft = this.sessionInput;
    const frame: ConversationFrame = new ConversationFrame((): void => {
      if (!this.detailOpen || !this.active || revision !== this.editorRevision) {
        return;
      }
      try {
        this.conversationEditorController.caretPosition(this.composerCaretForEditor(revision));
        if (draft === this.sessionInput) {
          draft.caretPending = false;
        }
      } catch (err) { /* 文本域尚未挂载时保留草稿状态 */ }
    });
    this.getUIContext().postFrameCallback(frame);
  }

  /** 输入控件挂载或重挂后按草稿恢复高度与光标，不请求焦点、不弹键盘；空草稿无操作。 */
  private onConversationEditorAppear(): void {
    if (!this.detailOpen || !this.active || this.sessionInput.text.length === 0) {
      return;
    }
    this.sessionInput.caretPending = true;
    this.sessionInput.caretPendingFocused = this.conversationComposerFocused;
    this.scheduleConversationEditorMeasure();
    this.scheduleConversationEditorCaret();
  }

  private conversationBarHeight(): number {
    return this.conversationCardHeight() + this.goalStripHeight() + COMPOSER_SHADOW_TOP_ROOM + 8 + this.conversationBottomInset();
  }

  /**
   * 消息列表底部渐隐长度：从列表底边向上延伸到浮动输入区（含目标条）上沿，与输入框自然衔接。
   * 计入收起/展开高度、键盘避让与底部安全区；ArkUI fadingEdge 上下共用同一长度且无单侧开关，
   * 因此向上扩展可用的最大渐隐长度并由外层裁切，再用 contentStartOffset 等量补偿，
   * 让顶部渐隐落在裁切区外、只保留底部渐隐，顶部完全交给 HDS 沉浸标题材质。
   */
  private conversationFadeLength(): number {
    return Math.max(28, this.conversationBarHeight() - COMPOSER_SHADOW_TOP_ROOM);
  }

  /** 顶部扩展量在一次键盘过渡内保持不变，读历史时首行不会跟随输入框高度移动。 */
  private conversationTopExtension(): number {
    // 最大输入卡（多行正文和工具条 + 附件）+ 目标条 + 底部边距和安全区。
    return 102 + (COMPOSER_EDITOR_REST_LINES - 1) * COMPOSER_EDITOR_LINE_HEIGHT + 92 + 44 + 8 + this.bottomInset;
  }

  /** 输入浮层占位高度：扣除承载层顶部为阴影预留的透明区，保持列表末尾位置不变。 */
  private detailComposerContentHeight(): number {
    const estimated: number = this.conversationBarHeight() - COMPOSER_SHADOW_TOP_ROOM + 6;
    if (this.detailComposerHeight <= 0) {
      return estimated;
    }
    // 编辑区增高当帧即抬高占位与建议浮层，实测值随后收敛；状态条等额外高度仍由实测保留。
    return Math.max(Math.max(0, this.detailComposerHeight - COMPOSER_SHADOW_TOP_ROOM), estimated);
  }

  /** 当前轮已落盘的助手正文，用于流式占位与正式行交接，避免重复展示。 */
  private liveDurableTailBody(): string {
    const entries: ConversationEntry[] = this.cachedEntries;
    for (let i = entries.length - 1; i >= 0; i--) {
      if (entries[i].role === 'user') { return ''; }
      if (entries[i].role === 'assistant') { return entries[i].body; }
    }
    return '';
  }

  private liveDurableTailReasoning(): string {
    const entries: ConversationEntry[] = this.cachedEntries;
    for (let i = entries.length - 1; i >= 0; i--) {
      if (entries[i].role === 'user') { return ''; }
      if (entries[i].role === 'assistant') { return entries[i].reasoning; }
    }
    return '';
  }

  /** 尾部占位被长流式正文撑高后，索引仍在末行不代表贴底；以实测底边兜底。 */
  private detailTailAtViewportEnd(): boolean {
    if (!(this.detailListViewport > 0)) {
      return true;
    }
    try {
      const total: number = this.conversationRowSource.totalCount();
      const rect: RectResult = this.detailScroller.getItemRect(total);
      if (rect.height <= 0) {
        return true;
      }
      return rect.y + rect.height <= this.detailListViewport + 2;
    } catch (err) {
      return true;
    }
  }

  /** 流式助手增长时只在贴底且未手势阅读时跟随；上滑查看历史不抢位置。 */
  private onLiveAssistantGrow(): void {
    if (!this.detailOpen || !this.active || !this.appForegroundActive) {
      return;
    }
    if (!this.detailAtBottom || this.detailScrolling || this.historyTouch) {
      return;
    }
    if (!this.detailTailAtViewportEnd()) {
      return;
    }
    this.scrollConversationToBottom(true);
  }

  /** 首帧由 initialIndex 定位。贴底长会话交给 List 原生末尾布局跟随 RESIZE；其余变化每帧至多跟随一次，手势开始立即作废。 */
  private scrollConversationToBottom(force: boolean = false): void {
    if (!this.detailOpen || !this.detailAtBottom || this.detailScrollFrame !== undefined) {
      return;
    }
    if (!force && this.detailStackFromEnd === true) {
      return;
    }
    const sessionId: string = this.snap.selectedSessionId;
    const ownerKey: string = this.composerKey;
    const hostKey: string = `${this.activeHostId}:${this.connectGeneration}`;
    const frame: ConversationFrame = new ConversationFrame((): void => {
      if (this.detailScrollFrame !== frame) {
        return;
      }
      this.detailScrollFrame = undefined;
      if (!this.detailOpen || !this.detailAtBottom || sessionId !== this.snap.selectedSessionId ||
        ownerKey !== this.composerKey || hostKey !== `${this.activeHostId}:${this.connectGeneration}`) {
        return;
      }
      const total: number = this.conversationRowSource.totalCount();
      if (total > 0) {
        try {
          this.detailScroller.scrollToIndex(total, false, ScrollAlign.END);
        } catch (err) { /* 导航切换时列表可能已卸载 */ }
      }
    });
    this.detailScrollFrame = frame;
    this.getUIContext().postFrameCallback(frame);
  }

  private syncDefaultModel(snapshot: HubSnapshot): void {
    const def = snapshot.defaultSelection;
    if (def === undefined || def.modelId.length === 0) {
      return;
    }
    this.currentModelProvider = def.provider;
    this.currentModelId = def.modelId;
    this.currentModelEffort = def.effort;
    let name: string = def.modelId;
    for (let i = 0; i < snapshot.models.length; i++) {
      const m: ModelOption = snapshot.models[i];
      if (m.provider === def.provider && m.modelId === def.modelId) {
        name = m.modelName.length > 0 ? m.modelName : m.modelId;
        break;
      }
    }
    this.currentModelName = name;
    this.lastGoodProvider = def.provider;
    this.lastGoodModelId = def.modelId;
    this.lastGoodName = name;
    this.lastGoodEffort = def.effort;
  }

  /** 读取 ArkTS 启动缓存：先立刻展示上次与 Host 对齐的默认模型 / 工作空间 / 权限。 */
  private async restoreMobileDefaultsCache(): Promise<void> {
    const cached: MobileDefaultsCache | undefined = await this.prefs.loadMobileDefaultsCache();
    if (cached !== undefined) {
      this.cachedModelProvider = cached.modelProvider;
      this.cachedModelId = cached.modelId;
      this.cachedModelName = cached.modelName;
      this.cachedModelEffort = cached.modelEffort;
      if (this.snap.defaultSelection === undefined && this.currentModelId.length === 0
        && cached.modelId.length > 0) {
        this.cachedModelActive = true;
        this.bootModelFromCache = true;
        this.currentModelProvider = cached.modelProvider;
        this.currentModelId = cached.modelId;
        this.currentModelName = cached.modelName.length > 0 ? cached.modelName : cached.modelId;
        this.currentModelEffort = cached.modelEffort;
      }
      if (this.selectedWorkspacePath.length === 0 && cached.workspacePath.length > 0) {
        this.selectedWorkspacePath = cached.workspacePath;
        this.selectedWorkspaceId = cached.workspaceId;
        this.cachedWorkspaceName = cached.workspaceName;
        this.hub.setDefaultWorkspace(cached.workspacePath);
        if (this.hub.snapshot().connected) {
          this.reconcileCachedWorkspaceWithHost();
        }
      }
      if (this.snap.permissionDefaultPreset.length === 0 && cached.permissionPreset.length > 0) {
        this.cachedPermissionActive = true;
        this.cachedPermissionPreset = cached.permissionPreset;
        this.cachedPermissionLabel = cached.permissionLabel;
      }
      if (this.snap.permissionOptions.length === 0 && this.cachedPermissionOptions.length === 0) {
        this.cachedPermissionOptions = permissionOptionsFromCache(cached.permissionOptions);
      }
      if (this.snap.permissionDefaultOptions.length === 0 && this.cachedPermissionDefaultOptions.length === 0) {
        this.cachedPermissionDefaultOptions = permissionOptionsFromCache(cached.permissionDefaultOptions);
      }
    }
    this.mobileCacheHydrated = true;
    this.syncPermissionChipLabel();
  }

  /** 把当前内存中的默认值写入本机缓存（供下次启动首帧直接展示）。 */
  private persistMobileDefaultsCache(): void {
    const cache: MobileDefaultsCache = {
      modelProvider: this.cachedModelProvider,
      modelId: this.cachedModelId,
      modelName: this.cachedModelName,
      modelEffort: this.cachedModelEffort,
      workspacePath: this.selectedWorkspacePath,
      workspaceId: this.selectedWorkspaceId,
      workspaceName: this.cachedWorkspaceName,
      permissionPreset: this.cachedPermissionPreset,
      permissionLabel: this.cachedPermissionLabel,
      permissionOptions: cachedPermissionOptionsForDisk(this.cachedPermissionOptions),
      permissionDefaultOptions: cachedPermissionOptionsForDisk(this.cachedPermissionDefaultOptions)
    };
    this.prefsReady.then((): void => {
      this.prefs.saveMobileDefaultsCache(cache).catch((_err: Object) => {});
    }).catch((_err: Object) => {});
  }

  private cacheDefaultModel(provider: string, modelId: string, name: string, effort: string): void {
    const displayName: string = name.length > 0 ? name : modelId;
    if (this.cachedModelProvider === provider && this.cachedModelId === modelId
      && this.cachedModelName === displayName && this.cachedModelEffort === effort) {
      return;
    }
    this.cachedModelProvider = provider;
    this.cachedModelId = modelId;
    this.cachedModelName = displayName;
    this.cachedModelEffort = effort;
    if (this.mobileCacheHydrated) {
      this.persistMobileDefaultsCache();
    }
  }

  private cacheDefaultModelFromSnapshot(snapshot: HubSnapshot): void {
    const def = snapshot.defaultSelection;
    if (def === undefined || def.modelId.length === 0) {
      return;
    }
    let name: string = def.modelId;
    for (let i: number = 0; i < snapshot.models.length; i++) {
      const m: ModelOption = snapshot.models[i];
      if (m.provider === def.provider && m.modelId === def.modelId) {
        name = m.modelName.length > 0 ? m.modelName : m.modelId;
        break;
      }
    }
    this.cacheDefaultModel(def.provider, def.modelId, name, def.effort);
  }

  private reconcileCachedPermission(snapshot: HubSnapshot): void {
    const preset: string = snapshot.permissionDefaultPreset;
    if (preset.length === 0) {
      return;
    }
    const options: PermissionOption[] = snapshot.permissionDefaultOptions.length > 0
      ? snapshot.permissionDefaultOptions
      : (snapshot.permissionOptions.length > 0 ? snapshot.permissionOptions
        : (this.cachedPermissionDefaultOptions.length > 0
          ? this.cachedPermissionDefaultOptions : this.cachedPermissionOptions));
    const label: string = permissionLabelOf(preset, options);
    const changed: boolean = this.cachedPermissionPreset !== preset || this.cachedPermissionLabel !== label;
    this.cachedPermissionActive = false;
    this.cachedPermissionPreset = preset;
    this.cachedPermissionLabel = label;
    if (changed && this.mobileCacheHydrated && !this.permissionBusy) {
      this.persistMobileDefaultsCache();
    }
  }

  /** Host 快照给出权限目录后回写本地缓存；离线/启动阶段空目录不覆盖已有缓存。 */
  private cachePermissionCatalogFromSnapshot(snapshot: HubSnapshot): void {
    let changed: boolean = false;
    if (snapshot.permissionOptions.length > 0
      && !samePermissionOptionList(snapshot.permissionOptions, this.cachedPermissionOptions)) {
      this.cachedPermissionOptions = snapshot.permissionOptions.slice();
      changed = true;
    }
    if (snapshot.permissionDefaultOptions.length > 0
      && !samePermissionOptionList(snapshot.permissionDefaultOptions, this.cachedPermissionDefaultOptions)) {
      this.cachedPermissionDefaultOptions = snapshot.permissionDefaultOptions.slice();
      changed = true;
    }
    if (changed && this.mobileCacheHydrated) {
      this.persistMobileDefaultsCache();
    }
  }

  private reconcileCachedWorkspace(snapshot: HubSnapshot): void {
    if (this.selectedWorkspacePath.length === 0) {
      return;
    }
    for (let i: number = 0; i < snapshot.workspaceRows.length; i++) {
      const row: WorkspaceRow = snapshot.workspaceRows[i];
      if (row.path === this.selectedWorkspacePath) {
        const title: string = row.title.length > 0 ? row.title : this.cachedWorkspaceName;
        if (this.selectedWorkspaceId !== row.id || this.cachedWorkspaceName !== title) {
          this.selectedWorkspaceId = row.id;
          this.cachedWorkspaceName = title;
          if (this.mobileCacheHydrated) {
            this.persistMobileDefaultsCache();
          }
        }
        return;
      }
    }
  }

  /** 连接成功/缓存恢复后用 Host 重新注册工作空间，核对 workspaceId。 */
  private reconcileCachedWorkspaceWithHost(): void {
    const path: string = this.selectedWorkspacePath;
    if (path.length === 0 || !this.hub.snapshot().connected) {
      return;
    }
    this.hub.setDefaultWorkspace(path);
    this.hub.ensureWorkspace(path).then((note: string): void => {
      if (note.indexOf('工作区已') !== 0 || this.selectedWorkspacePath !== path) {
        return;
      }
      this.reconcileCachedWorkspace(this.hub.snapshot());
      this.hub.refreshWorkspaceRegistry();
    }).catch((_err: Object): void => {});
  }

  private workspaceTitleFor(path: string): string {
    const tail: string = workspaceTail(path);
    return tail.length > 0 ? tail : (path.length > 0 ? path : '未分组工作区');
  }

  private findOrCreateGroup(groups: SessionGroup[], index: Map<string, SessionGroup>,
    cwd: string, title: string): SessionGroup {
    const key: string = pathKey(cwd);
    const found: SessionGroup | undefined = index.get(key);
    if (found !== undefined) {
      return found;
    }
    const created: SessionGroup = {
      cwd: cwd,
      label: title.length > 0 ? title : this.workspaceTitleFor(cwd),
      sessions: [],
      rows: new RowListDataSource<SessionListItem>()
    };
    groups.push(created);
    index.set(key, created);
    return created;
  }

  private rebuildGroups(sessions: SessionListItem[], archivedIds: string[]): void {
    let localStarted: string[] = this.locallyStartedSessions || [];
    if (localStarted.length > 0) {
      const kept: string[] = [];
      for (let i: number = 0; i < localStarted.length; i++) {
        const startedId: string = localStarted[i];
        let hostConfirmed: boolean = false;
        for (let j: number = 0; j < sessions.length; j++) {
          const candidate: SessionListItem = sessions[j];
          if (candidate.id === startedId && sessionHasStartedEvidence(candidate)) {
            hostConfirmed = true;
            break;
          }
        }
        if (!hostConfirmed) {
          kept.push(startedId);
        }
      }
      if (kept.length !== localStarted.length) {
        this.locallyStartedSessions = kept;
      }
      localStarted = kept;
    }
    const selectedId: string = this.snap.selectedSessionId || '';
    const selectedRunning: boolean = this.snap.running === true;
    let localDraftKey: string = '';
    const drafts: Map<string, MobileTextDraft> | undefined = this.sessionDrafts;
    if (drafts !== undefined) {
      drafts.forEach((draft: MobileTextDraft, key: string): void => {
        if (draft.text.trim().length > 0) {
          localDraftKey += `${key};`;
        }
      });
    }
    const activeComposer: string = this.composerSession || '';
    if (activeComposer.length > 0 && this.sessionHasText === true) {
      localDraftKey += `active:${activeComposer};`;
    }
    const attachHub: SessionHub | undefined = this.hub;
    const attachRevision: number = attachHub !== undefined ? attachHub.mobileAttachmentDraftRevision() : 0;
    const localKey: string = `${this.composerHost}|${selectedId}|${selectedRunning ? '1' : '0'}|${localStarted.join(',')}|${localDraftKey}|${attachRevision}`;
    const overrideKey: string = `${this.pendingArchivedIds.join(',')}|${this.pendingUnarchivedIds.join(',')}`;
    const pinnedIds: string[] = this.snap.pinnedSessionIds ?? [];
    const archivedKey: string = JSON.stringify([archivedIds, pinnedIds]);
    if (this.lastGroupsSessions === sessions && this.lastGroupsArchived === archivedIds
      && this.lastGroupsWorkspace === this.snap.workspaceRows
      && this.lastGroupsQuery === this.appliedSessionQuery
      && this.lastGroupsOverride === overrideKey
      && this.lastGroupsArchivedKey === archivedKey
      && this.lastGroupsLocalKey === localKey) {
      return;
    }
    this.lastGroupsSessions = sessions;
    this.lastGroupsArchived = archivedIds;
    this.lastGroupsWorkspace = this.snap.workspaceRows;
    this.lastGroupsQuery = this.appliedSessionQuery;
    this.lastGroupsOverride = overrideKey;
    this.lastGroupsArchivedKey = archivedKey;
    this.lastGroupsLocalKey = localKey;
    const pinOrder: Map<string, number> = new Map<string, number>();
    for (let i = 0; i < pinnedIds.length; i++) { pinOrder.set(pinnedIds[i], i); }
    const pinned: SessionListItem[] = [];
    const activeGroups: SessionGroup[] = [];
    const archivedGroups: SessionGroup[] = [];
    const query: string = this.appliedSessionQuery;
    const activeIndex: Map<string, SessionGroup> = new Map<string, SessionGroup>();
    const archiveIndex: Map<string, SessionGroup> = new Map<string, SessionGroup>();
    // 保持工作区注册顺序及空工作区，搜索时仅建立命中的分组。
    if (query.length === 0) {
      for (let i: number = 0; i < this.snap.workspaceRows.length; i++) {
        const row: WorkspaceRow = this.snap.workspaceRows[i];
        this.findOrCreateGroup(activeGroups, activeIndex, row.path, row.title);
      }
    }
    const archived: Set<string> = new Set<string>(archivedIds);
    for (let i: number = 0; i < this.pendingUnarchivedIds.length; i++) {
      archived.delete(this.pendingUnarchivedIds[i]);
    }
    for (let i: number = 0; i < this.pendingArchivedIds.length; i++) {
      archived.add(this.pendingArchivedIds[i]);
    }
    let activeCount: number = 0;
    let archivedCount: number = 0;
    for (let i: number = 0; i < sessions.length; i++) {
      const item: SessionListItem = sessions[i];
      if (isSubagentSession(item)) {
        continue;
      }
      if (!sessionVisibleInMobileList(item,
        this.sessionLocallyStarted(item.id), this.sessionLocalDraftExists(item.id),
        selectedId === item.id && selectedRunning)) {
        continue;
      }
      if (query.length > 0 && `${sessionTitle(item)} ${item.cwd}`.toLowerCase().indexOf(query) < 0) {
        continue;
      }
      if (archived.has(item.id)) {
        this.findOrCreateGroup(archivedGroups, archiveIndex, item.cwd, '').sessions.push(item);
        archivedCount++;
      } else if (pinOrder.has(item.id)) {
        pinned.push(item);
        activeCount++;
      } else {
        this.findOrCreateGroup(activeGroups, activeIndex, item.cwd, '').sessions.push(item);
        activeCount++;
      }
    }
    if (pinned.length > 0) {
      pinned.sort((a: SessionListItem, b: SessionListItem): number => (pinOrder.get(a.id) ?? 0) - (pinOrder.get(b.id) ?? 0));
      const top: SessionGroup = {
        cwd: 'dshm:pinned',
        label: localized(getContext(this), $r('app.string.mobile_session_pinned')),
        sessions: pinned, rows: new RowListDataSource<SessionListItem>()
      };
      activeGroups.unshift(top);
    }
    const activeChanged: boolean = this.syncSessionGroupRows(activeGroups, this.sessionGroups);
    const archiveChanged: boolean = this.syncSessionGroupRows(archivedGroups, this.archivedGroups);
    if (!activeChanged && !archiveChanged) {
      return;
    }
    this.activeSessionCountValue = activeCount;
    this.archivedSessionCountValue = archivedCount;
    if (activeChanged) {
      this.sessionGroups = activeGroups;
    }
    if (archiveChanged) {
      this.archivedGroups = archivedGroups;
    }
    if (this.showArchived ? archiveChanged : activeChanged) {
      this.sessionGroupSource.setData(this.showArchived ? archivedGroups : activeGroups);
    }
    this.groupsVersion++;
  }

  private sessionLocallyStarted(id: string): boolean {
    const started: string[] = this.locallyStartedSessions || [];
    for (let i: number = 0; i < started.length; i++) {
      if (started[i] === id) {
        return true;
      }
    }
    return false;
  }

  private sessionLocalDraftExists(id: string): boolean {
    if (id.length === 0) {
      return false;
    }
    if (this.composerSession === id && this.sessionInput.text.trim().length > 0) {
      return true;
    }
    const key: string = `${this.composerHost.length}:${this.composerHost}:${id}`;
    const draft: MobileTextDraft | undefined = this.sessionDrafts.get(key);
    if (draft !== undefined && draft.text.trim().length > 0) {
      return true;
    }
    const hub: SessionHub | undefined = this.hub;
    if (hub !== undefined) {
      return hub.hasMobileAttachmentDraft(id);
    }
    return false;
  }

  private sameSessionGroupRow(a: SessionListItem, b: SessionListItem): boolean {
    return a.id === b.id && a.title === b.title && a.blank === b.blank && a.running === b.running
      && a.updatedAt === b.updatedAt && a.cwd === b.cwd && a.origin === b.origin
      && a.parentSessionId === b.parentSessionId;
  }

  /** 仅在行发生变化时通知组内数据源，外层的吸顶分组不依赖全部标题拼接而成的长键。 */
  private syncSessionGroupRows(next: SessionGroup[], prev: SessionGroup[]): boolean {
    const previous: Map<string, SessionGroup> = new Map<string, SessionGroup>();
    for (let i: number = 0; i < prev.length; i++) {
      previous.set(prev[i].cwd, prev[i]);
    }
    let changed: boolean = next.length !== prev.length;
    for (let i: number = 0; i < next.length; i++) {
      const group: SessionGroup = next[i];
      const old: SessionGroup | undefined = previous.get(group.cwd);
      if (old === undefined || old.label !== group.label || old.sessions.length !== group.sessions.length) {
        group.rows.setData(group.sessions);
        changed = true;
        continue;
      }
      if (prev[i] !== old) {
        changed = true;
      }
      group.rows = old.rows;
      for (let j: number = 0; j < group.sessions.length; j++) {
        if (!this.sameSessionGroupRow(group.sessions[j], old.sessions[j])) {
          group.rows.setData(group.sessions);
          changed = true;
          break;
        }
      }
    }
    return changed;
  }

  private sessionGroupLazyKey(group: SessionGroup): string {
    return `${this.sessionGroupKey(group)}|${group.label}|${group.sessions.length}|${this.isGroupCollapsed(group)}`;
  }

  private sessionItemLazyKey(item: SessionListItem, index: number, count: number): string {
    return `${item.id}|${item.updatedAt}|${item.blank}|${item.running}|${index === 0}|${index === count - 1}|${item.title}`;
  }

  /** 同步任务页三个懒加载列表：按内容签名判断是否需要重建，避免流式快照触发整表刷新。 */
  private rebuildTaskRows(): void {
    const main: SessionListItem[] = this.mainRunningSessions();
    const roster: SubagentRosterRow[] = this.subagentRoster();
    const trajs: TrajectoryItem[] = this.subagentTrajectoryItems();
    const runRows: TaskRow[] = [];
    let runSig: string = '';
    for (let i = 0; i < main.length; i++) {
      const item: SessionListItem = main[i];
      const runTitle: string = sessionTitle(item);
      const runHint: string = `${sessionCwdLabel(item.cwd)} · ${timeLabel(item.updatedAt)}`;
      const row: TaskRow = {
        key: `task:run:${item.id}:${runTitle}:${runHint}`,
        title: runTitle,
        hint: runHint,
        body: '',
        elapsedMs: 0,
        gapAfter: i === main.length - 1 ? 14 : 0,
        first: i === 0,
        last: i === main.length - 1,
        session: item,
        parentId: '',
        running: true,
        done: false,
        meta: '',
        historyToggle: false,
        subagentId: '',
        subagentMode: '',
        depth: 0
      };
      runRows.push(row);
      runSig += `${row.key}|${row.title}|${row.hint}|${row.gapAfter}|${row.first ? '1' : '0'}|${row.last ? '1' : '0'};`;
    }
    if (runSig !== this.taskRunSig) {
      this.taskRunSig = runSig;
      this.taskRunSource.setData(runRows);
    }
    const activeRows: SubagentRosterRow[] = [];
    const historyRows: SubagentRosterRow[] = [];
    for (let i = 0; i < roster.length; i++) {
      const entry: SubagentRosterRow = roster[i];
      if (entry.state === SubagentRowState.RUNNING) {
        activeRows.push(entry);
      } else {
        historyRows.push(entry);
      }
    }
    const subRows: TaskRow[] = [];
    let subSig: string = '';
    for (let i = 0; i < activeRows.length; i++) {
      const entry: SubagentRosterRow = activeRows[i];
      const activeHint: string = `上级：${entry.parentTitle}`;
      const activeMeta: string = subagentMetaLabel(entry.durationMs, entry.tokensTotal);
      const row: TaskRow = {
        key: `task:sub:${entry.id}:running:${entry.depth}:${entry.title}:${activeHint}:${activeMeta}`,
        title: entry.title,
        hint: activeHint,
        body: '',
        elapsedMs: 0,
        gapAfter: 0,
        first: false,
        last: false,
        session: undefined,
        parentId: entry.parentId,
        running: true,
        done: false,
        meta: activeMeta,
        historyToggle: false,
        subagentId: entry.id,
        subagentMode: entry.mode,
        depth: entry.depth
      };
      subRows.push(row);
    }
    if (historyRows.length > 0) {
      if (this.taskHistoryExpanded) {
        for (let i = 0; i < historyRows.length; i++) {
          const entry: SubagentRosterRow = historyRows[i];
          const historyHint: string = `上级：${entry.parentTitle}`;
          const historyMeta: string = subagentMetaLabel(entry.durationMs, entry.tokensTotal);
          const row: TaskRow = {
            key: `task:sub:${entry.id}:${entry.state}:${entry.depth}:${entry.title}:${historyHint}:${historyMeta}`,
            title: entry.title,
            hint: historyHint,
            body: '',
            elapsedMs: 0,
            gapAfter: 0,
            first: false,
            last: false,
            session: undefined,
            parentId: entry.parentId,
            running: false,
            done: entry.state === SubagentRowState.DONE,
            meta: historyMeta,
            historyToggle: false,
            subagentId: entry.id,
            subagentMode: entry.mode,
            depth: entry.depth
          };
          subRows.push(row);
        }
      }
      const toggleRow: TaskRow = {
        key: `task:sub:history:${this.taskHistoryExpanded ? '1' : '0'}:${historyRows.length}`,
        title: this.taskHistoryExpanded ? '收起历史委派' : `历史委派 ${historyRows.length} 条`,
        hint: this.taskHistoryExpanded ? '点击收起' : '点击展开查看已完成/空闲条目',
        body: '',
        elapsedMs: 0,
        gapAfter: 0,
        first: false,
        last: false,
        session: undefined,
        parentId: '',
        running: false,
        done: false,
        meta: '',
        historyToggle: true,
        subagentId: '',
        subagentMode: '',
        depth: 0
      };
      subRows.push(toggleRow);
    }
    for (let i = 0; i < subRows.length; i++) {
      const row: TaskRow = subRows[i];
      row.first = i === 0;
      row.last = i === subRows.length - 1;
      row.gapAfter = row.last && trajs.length > 0 ? 14 : 0;
      subSig += `${row.key}|${row.title}|${row.hint}|${row.meta}|${row.running ? '1' : '0'}|${row.done ? '1' : '0'}|${row.historyToggle ? '1' : '0'}|${row.subagentId}|${row.subagentMode}|${row.depth}|${row.gapAfter}|${row.first ? '1' : '0'}|${row.last ? '1' : '0'};`;
    }
    if (subSig !== this.taskSubSig) {
      this.taskSubSig = subSig;
      this.taskSubSource.setData(subRows);
    }
    const trajRows: TaskRow[] = [];
    let trajSig: string = '';
    for (let i = 0; i < trajs.length; i++) {
      const item: TrajectoryItem = trajs[i];
      const last: boolean = i === trajs.length - 1;
      const trajTitle: string = subagentItemTitle(item);
      const row: TaskRow = {
        key: `task:traj:${item.id}:${trajTitle}:${item.model}:${item.elapsedMs}:${item.body}`,
        title: trajTitle,
        hint: item.model,
        body: item.body,
        elapsedMs: item.elapsedMs,
        gapAfter: last ? 0 : 8,
        first: false,
        last: false,
        session: undefined,
        parentId: '',
        running: false,
        done: false,
        meta: '',
        historyToggle: false,
        subagentId: '',
        subagentMode: '',
        depth: 0
      };
      trajRows.push(row);
      trajSig += `${row.key}|${row.title}|${row.hint}|${row.body}|${row.elapsedMs}|${row.gapAfter};`;
    }
    if (trajSig !== this.taskTrajSig) {
      this.taskTrajSig = trajSig;
      this.taskTrajSource.setData(trajRows);
    }
    this.taskRunningCount = main.length;
    this.taskActiveSubagentCount = this.activeSubagentCount();
    this.taskSubagentRowCount = this.subagentRowCount();
    this.taskSubagentListCount = subRows.length;
    this.taskTrajectoryCount = trajs.length;
    this.taskHistoryCount = historyRows.length;
  }

  /** 展开/收起历史委派行（纯本地状态，不重新请求宿主）。 */
  private toggleTaskHistory(): void {
    this.taskHistoryExpanded = !this.taskHistoryExpanded;
    this.rebuildTaskRows();
  }

  /** 任务页子智能体行的左缩进：按嵌套层级递增，最多三层，避免深层把内容压得过窄。 */
  private taskDepthIndent(depth: number): number {
    const capped: number = depth > 3 ? 3 : depth;
    return 14 + capped * 12;
  }

  /** 同步我的页通用设置分组的懒加载行。 */
  private rebuildMeRows(): void {
    const all: SettingGroup[] = this.generalGroups();
    this.meDisplayVisible = all.some((group: SettingGroup) => group.title === 'ui-theme');
    this.meChatVisible = all.some((group: SettingGroup) => group.title === 'ui-chat');
    this.meConversationVisible = all.some((group: SettingGroup) => group.title === 'ui-conversation');
    const groups: SettingGroup[] = all.filter((group: SettingGroup) =>
      group.title !== 'ui-theme' && group.title !== 'ui-conversation' && group.title !== 'ui-chat');
    const rows: MeRow[] = [];
    let sig: string = '';
    for (let i = 0; i < groups.length; i++) {
      const group: SettingGroup = groups[i];
      const last: boolean = i === groups.length - 1;
      const row: MeRow = {
        key: `me:general:${group.title}`,
        title: generalGroupLabel(group.title),
        iconKind: generalGroupIconKind(group.title),
        action: `general:${group.title}`,
        first: i === 0,
        last: last,
        gapAfter: last ? 18 : 0
      };
      rows.push(row);
      sig += `${row.key}|${row.title}|${row.iconKind}|${row.action}|${row.first ? '1' : '0'}|${row.last ? '1' : '0'}|${row.gapAfter};`;
    }
    const visible: boolean = rows.length > 0;
    if (this.meGeneralVisible !== visible) {
      this.meGeneralVisible = visible;
    }
    if (sig === this.meGeneralSig) {
      return;
    }
    this.meGeneralSig = sig;
    this.meGeneralSource.setData(rows);
  }

  /** 同步设置分组页的懒加载设置项行。 */
  private rebuildSettingRows(): void {
    const items: SettingItem[] = this.generalActiveItems();
    const rows: SettingRow[] = [];
    let sig: string = this.generalPage + '|';
    for (let i = 0; i < items.length; i++) {
      const item: SettingItem = items[i];
      const row: SettingRow = {
        key: `setting:${item.key}:${generalItemSummary(item)}:${item.userSet ? '1' : '0'}`,
        item: item,
        first: i === 0,
        last: i === items.length - 1
      };
      rows.push(row);
      sig += `${item.key}|${generalItemLabel(item)}|${generalItemSummary(item)}|${item.userSet ? '1' : '0'};`;
    }
    if (sig === this.settingRowSig) {
      return;
    }
    this.settingRowSig = sig;
    this.settingRowSource.setData(rows);
  }

  private onGeneralPageChanged(): void {
    this.rebuildSettingRows();
  }

  private cancelSessionSearchTimers(): void {
    if (this.sessionQueryTimer >= 0) {
      clearTimeout(this.sessionQueryTimer);
      this.sessionQueryTimer = -1;
    }
    if (this.sessionFocusTimer >= 0) {
      clearTimeout(this.sessionFocusTimer);
      this.sessionFocusTimer = -1;
    }
  }

  private applySessionQuery(query: string): void {
    if (this.appliedSessionQuery !== query) {
      this.appliedSessionQuery = query;
      this.rebuildGroups(this.snap.sessions, this.snap.archivedSessionIds);
    }
  }

  private onSessionQueryChanged(immediate: boolean = false): void {
    if (this.sessionQueryTimer >= 0) {
      clearTimeout(this.sessionQueryTimer);
      this.sessionQueryTimer = -1;
    }
    const query: string = this.sessionQuery.trim().toLowerCase();
    if (immediate || query.length === 0) {
      this.applySessionQuery(query);
    } else if (query !== this.appliedSessionQuery) {
      this.sessionQueryTimer = setTimeout((): void => {
        this.sessionQueryTimer = -1;
        if (this.sessionSearchOpen && this.tab === TAB_SESSIONS && !this.detailOpen) {
          this.applySessionQuery(query);
        }
      }, 120);
    }
  }

  private sessionSearching(): boolean {
    return this.appliedSessionQuery.length > 0;
  }

  private setShowArchived(value: boolean): void {
    if (this.showArchived === value) {
      return;
    }
    this.showArchived = value;
    this.sessionGroupSource.setData(value ? this.archivedGroups : this.sessionGroups);
  }

  private activeSessionCount(): number {
    return this.activeSessionCountValue;
  }

  private archivedSessionCount(): number {
    return this.archivedSessionCountValue;
  }

  private readLocalHostWorkspaceFile(): string {
    try {
      const ctx: common.UIAbilityContext = getContext(this) as common.UIAbilityContext;
      const path: string = `${ctx.filesDir}/dsh/home/host-ready.json`;
      if (!fs.accessSync(path)) {
        return '';
      }
      const parsed = JSON.parse(fs.readTextSync(path)) as Record<string, string>;
      return typeof parsed.workspace === 'string' ? parsed.workspace : '';
    } catch (e) {
      return '';
    }
  }

  private dshCoreVersion(): string {
    try {
      const ctx = getContext(this) as common.UIAbilityContext;
      const names: string[] = fs.listFileSync(`${ctx.filesDir}/dsh/cores`);
      const versions: string[] = [];
      for (let i = 0; i < names.length; i++) {
        const n: string = names[i];
        if (!n.endsWith('.staging') && !n.startsWith('.')) {
          versions.push(n);
        }
      }
      if (versions.length === 0) {
        return '（核心树为空）';
      }
      versions.sort();
      return versions[versions.length - 1];
    } catch (e) {
      return '（未知）';
    }
  }

  private async loadHosts(): Promise<void> {
    if (!this.hostClient.isConfigured()) {
      return;
    }
    // 单飞：激活/回前台/URL 变化可能同时触发多次主机列表请求，避免旧响应覆盖新状态。
    if (this.hostsInflight) {
      return;
    }
    this.hostsInflight = true;
    this.hostsLoading = true;
    try {
      const result = await this.hostClient.listHosts();
      if (result.ok) {
        this.hosts = result.hosts;
        this.localName = result.localName.length > 0 ? result.localName : '本机';
        this.hostsError = '';
      } else {
        this.hostsError = result.error;
      }
    } finally {
      this.hostsInflight = false;
      this.hostsLoading = false;
    }
  }

  /** 生成 SessionHub 可连接的目标：本机启动 URL，或带路径前缀的本机远端代理 URL */
  private connectUrlFor(hostId: string): string {
    if (hostId.length === 0) {
      return this.launchUrl;
    }
    const target = parseTarget(this.launchUrl);
    if (target === undefined) {
      return '';
    }
    const tokenPart: string = target.token !== undefined && target.token.length > 0
      ? `?token=${encodeURIComponent(target.token)}` : '';
    return `${target.address.origin}/__dshm_remote/${encodeURIComponent(hostId)}${tokenPart}`;
  }

  private hostNameOf(hostId: string): string {
    if (hostId.length === 0) {
      return this.localName.length > 0 ? this.localName : '本机';
    }
    for (let i = 0; i < this.hosts.length; i++) {
      if (this.hosts[i].id === hostId) {
        return this.hosts[i].name;
      }
    }
    return this.activeHostName.length > 0 ? this.activeHostName : '远端主机';
  }

  private activeHostLabel(): string {
    return this.hostNameOf(this.activeHostId);
  }

  private async startOrRefresh(force: boolean): Promise<void> {
    if (!this.active || this.launchUrl.length === 0) {
      return;
    }
    this.hostClient.configure(this.launchUrl);
    const hostId: string = this.activeHostId;
    const key: string = `${this.launchUrl}|${hostId}`;
    if (!force && key === this.connectedKey) {
      return;
    }
    this.connectedKey = key;
    const generation: number = ++this.connectGeneration;
    const url: string = this.connectUrlFor(hostId);
    if (url.length === 0) {
      this.notice = '无法解析本机启动地址';
      return;
    }
    this.connectBusy = true;
    this.syncPendingSheet();
    this.notice = '';
    this.cancelSessionPressPrefetch();
    const hub: SessionHub = this.hub;
    await hub.disconnect();
    if (generation !== this.connectGeneration) {
      return;
    }
    hub.bindMobileHost(hostId);
    if (!hub.configure(url, this.hostNameOf(hostId))) {
      this.connectBusy = false;
      this.syncPendingSheet();
      this.notice = 'Host 地址无法解析';
      return;
    }
    const ok: boolean = await hub.connect();
    if (generation !== this.connectGeneration) {
      return;
    }
    this.connectBusy = false;
    this.syncPendingSheet();
    if (!ok) {
      const fresh: HubSnapshot = hub.snapshot();
      this.notice = fresh.lastError.length > 0 ? fresh.lastError : '连接 Host 失败';
      if (hostId.length > 0) {
        this.hostsError = this.notice;
        this.loadHosts().catch((_err: Object) => {});
      }
      return;
    }
    this.resolveNativeLaunch();
    this.refreshAccountHeader();
    const localWs: string = this.localWorkspacePath();
    if (this.activeHostId.length === 0 && localWs.length > 0
      && this.selectedWorkspacePath.length === 0) {
      this.hub.setDefaultWorkspace(localWs);
      this.hub.ensureWorkspace(localWs).catch((_err: Object) => {});
    } else if (this.selectedWorkspacePath.length > 0) {
      this.reconcileCachedWorkspaceWithHost();
    }
  }

  private isActiveHost(id: string): boolean {
    return hostIdValue(id) === this.activeHostId;
  }

  private openHostPicker(): void {
    this.hostPickerOpen = true;
    this.syncPendingSheet();
    this.hostsError = '';
    this.loadHosts().then(() => this.detectHosts(false)).catch((_err: Object) => {});
  }

  /** 检测所有已配对远端主机是否在线；connectWhenOnline 为真时自动切换到在线主机 */
  private async detectHosts(connectWhenOnline: boolean): Promise<void> {
    if (this.hostsChecking || !this.hostClient.isConfigured()) {
      return;
    }
    this.hostsChecking = true;
    this.hostsError = '';
    try {
      await this.loadHosts();
      const targets: MobileHostInfo[] = this.hosts.slice();
      let onlineId: string = '';
      let onlineName: string = '';
      let lastError: string = '';
      for (let i = 0; i < targets.length; i++) {
        const h: MobileHostInfo = targets[i];
        const result = await this.hostClient.connectHost(h.id);
        if (result.ok) {
          if (result.hosts.length > 0) {
            this.hosts = result.hosts;
          }
          const status: string = result.host !== undefined ? result.host.status : 'online';
          if (status === 'online' || status.length === 0) {
            if (onlineId.length === 0 || h.id === this.activeHostId) {
              onlineId = h.id;
              onlineName = h.name;
            }
          }
        } else if (lastError.length === 0) {
          lastError = result.error;
        }
      }
      await this.loadHosts();
      if (onlineId.length > 0) {
        this.hostsError = '';
        if (connectWhenOnline) {
          if (onlineId === this.activeHostId) {
            this.notice = `主机「${onlineName}」在线`;
            this.startOrRefresh(true).catch((_err: Object) => {});
          } else {
            await this.selectHost(onlineId, onlineName, true);
          }
        } else {
          this.notice = `检测到在线主机：${onlineName}`;
        }
      } else if (targets.length > 0) {
        this.hostsError = lastError.length > 0 ? `远端主机均不可用：${lastError}` : '未检测到在线的远端主机';
        this.notice = this.hostsError;
      }
    } catch (e) {
      this.hostsError = `检测主机失败：${(e as Error).message}`;
    } finally {
      this.hostsChecking = false;
    }
  }

  private async selectHost(id: string, name: string, skipProbe: boolean = false): Promise<void> {
    if (this.connectBusy) {
      return;
    }
    const targetId: string = hostIdValue(id);
    if (targetId === this.activeHostId) {
      this.hostPickerOpen = false;
      return;
    }
    this.connectBusy = true;
    this.hostsError = '';
    this.notice = '';
    try {
      if (targetId.length > 0) {
        let status: string = '';
        for (let i = 0; i < this.hosts.length; i++) {
          if (this.hosts[i].id === targetId) {
            status = this.hosts[i].status;
            break;
          }
        }
        if (!skipProbe || status !== 'online') {
          this.notice = `正在检测「${name}」是否在线…`;
          const result = await this.hostClient.connectHost(targetId);
          if (!result.ok) {
            this.connectBusy = false;
            this.hostsError = `主机「${name}」连接失败：${result.error}`;
            this.notice = this.hostsError;
            this.loadHosts().catch((_err: Object) => {});
            return;
          }
          if (result.hosts.length > 0) {
            this.hosts = result.hosts;
          }
          const onlineStatus: string = result.host !== undefined ? result.host.status : 'online';
          if (onlineStatus.length > 0 && onlineStatus !== 'online') {
            this.connectBusy = false;
            this.hostsError = `主机「${name}」当前离线（${hostStatusLabel(onlineStatus)}）`;
            this.notice = this.hostsError;
            this.loadHosts().catch((_err: Object) => {});
            return;
          }
        }
      }
      this.connectBusy = false;
      const targetName: string = targetId.length === 0
        ? (this.localName.length > 0 ? this.localName : '本机') : name;
      AppStorage.setOrCreate<string>(KEY_ACTIVE_HOST_ID, targetId);
      AppStorage.setOrCreate<string>(KEY_ACTIVE_HOST_NAME, targetName);
      this.hostPickerOpen = false;
      this.notice = '';
      this.prefs.saveActiveHost(targetId, targetName).catch((_err: Object) => {});
    } catch (e) {
      this.connectBusy = false;
      this.hostsError = `切换主机失败：${(e as Error).message}`;
      this.notice = this.hostsError;
    }
  }

  private async switchStyle(style: string): Promise<void> {
    if (this.switching) {
      return;
    }
    this.switching = true;
    this.onSwitchStyle(style);
    this.switching = false;
  }

  private openWorkspaceGroup(group: SessionGroup, archived: boolean): void {
    this.openedGroupCwd = group.cwd;
    this.openedGroupArchived = archived;
    this.showSheet('workspaceSessions');
  }

  private openedGroupSessions(): SessionListItem[] {
    const key: string = `${this.groupsVersion}|${this.openedGroupArchived ? '1' : '0'}|${this.openedGroupCwd}`;
    if (key === this.openedGroupCacheKey) {
      return this.openedGroupCache;
    }
    const groups: SessionGroup[] = this.openedGroupArchived ? this.archivedGroups : this.sessionGroups;
    let found: SessionListItem[] = [];
    for (let i = 0; i < groups.length; i++) {
      if (groups[i].cwd === this.openedGroupCwd) {
        found = groups[i].sessions;
        break;
      }
    }
    this.openedGroupCacheKey = key;
    this.openedGroupCache = found;
    return found;
  }

  private openedGroupLabel(): string {
    const groups: SessionGroup[] = this.openedGroupArchived ? this.archivedGroups : this.sessionGroups;
    for (let i = 0; i < groups.length; i++) {
      if (groups[i].cwd === this.openedGroupCwd) {
        return groups[i].label;
      }
    }
    return this.workspaceTitleFor(this.openedGroupCwd);
  }

  /** 进入会话详情前的公共状态复位（普通会话与子智能体会话共用）。 */
  private beginDetailOpen(fromTasks: boolean): void {
    this.cancelComposerFocusRestore();
    this.homeComposerFocused = false;
    this.conversationComposerFocused = false;
    if (this.dictation !== undefined || this.dictationActive() || this.dictationPermissionBusy
      || this.dictationPermissionHome) {
      this.cancelDictation();
    }
    this.pendingNativeLaunch = undefined;
    if (this.readingEntryId.length > 0 || this.readTimer >= 0) {
      this.stopReadAloud();
    }
    const replacing: boolean = this.detailOpen;
    this.detailScrollFrame = undefined;
    if (!replacing) {
      this.detailComposerHeight = 0;
    }
    this.detailScrolling = false;
    this.detailStackFromEnd = false;
    this.detailHasOverflow = false;
    // 已挂载时 applySnapshot 已同步行，只有新挂载才需要初始化数据源。
    if (!replacing) {
      this.rebuildConversationRows();
    }
    const entries: ConversationEntry[] = this.conversationEntries();
    const tail: string = entries.length > 0 ? entries[entries.length - 1].key : '';
    this.detailScrollKey = `${this.snap.selectedSessionId}:${tail}`;
    this.detailAtBottom = true;
    this.detailHasNew = false;
    this.tab = fromTasks ? TAB_TASKS : TAB_SESSIONS;
    this.jumpAnchorId = '';
    this.detailOpen = true;
    if (replacing) {
      this.scrollConversationToBottom();
    }
    this.notice = '';
    if (this.featureSheetVisible || this.sheet.length > 0) {
      if (this.featureSheetVisible) {
        this.sheetDismissing = true;
      }
      this.featureSheetVisible = false;
      this.resetSheetState();
    }
  }

  private openSession(item: SessionListItem, fromTasks: boolean = false): void {
    this.clearSessionPressTimers();
    this.pressPrefetchTarget = '';
    this.pressPrefetchCancelled = false;
    this.readingEnteredSessionId = item.id;
    this.readingAckAttempt = '';
    const selected: Promise<void> = this.hub.selectSession(item.id);
    // 预读已在 selectSession 内同步消费；这里只清理未被点击消费的残留，不影响正常回退。
    this.hub.cancelPressPrefetch();
    this.showSelectedConversation(item.id, fromTasks, selected);
  }

  private showSelectedConversation(id: string, fromTasks: boolean, selected: Promise<void>): void {
    // Hub 在首次 await 前发布目标会话。取消尚未合并的旧快照，首帧不绘制上一个会话。
    this.flushSnapshotNow();
    if (this.snap.selectedSessionId === id) {
      this.beginDetailOpen(fromTasks);
    }
    selected.then((): void => {
      if (this.detailOpen && this.hub.snapshot().selectedSessionId === id) {
        this.hub.refreshGoal().catch((_err: Object) => {});
      }
    }).catch((_err: Object) => {});
  }

  /** 打开子智能体会话：走 subagent 追流地址（父会话 id + 子会话 id + 模式）。 */
  private openSubagentSession(row: TaskRow): void {
    const childId: string = row.subagentId;
    const parentId: string = row.parentId;
    if (childId.length === 0 || parentId.length === 0) {
      return;
    }
    if (row.subagentMode === 'external') {
      this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_agent_external') });
      return;
    }
    this.activeChildTitle = row.title;
    this.readingEnteredSessionId = '';
    this.readingAckAttempt = '';
    const selected: Promise<void> = this.hub.selectSubagent(parentId, childId, row.subagentMode);
    this.showSelectedConversation(childId, true, selected);
  }

  private async newSession(): Promise<void> {
    this.openNewSessionSheet();
  }

  private openNewSessionSheet(): void {
    this.invalidateNewSessionConfirm();
    this.notice = '';
    const def = this.snap.defaultSelection;
    if (this.currentModelProvider.length > 0 && this.currentModelId.length > 0) {
      this.newModelProvider = this.currentModelProvider;
      this.newModelId = this.currentModelId;
      this.newModelEffort = this.currentModelEffort;
      this.newModelName = this.currentModelName.length > 0 ? this.currentModelName : this.currentModelId;
    } else {
      this.newModelProvider = def === undefined ? '' : def.provider;
      this.newModelId = def === undefined ? '' : def.modelId;
      this.newModelEffort = def === undefined ? '' : def.effort;
      this.newModelName = this.newModelId.length > 0 ? this.newModelId : '';
    }
    for (let i = 0; i < this.snap.models.length; i++) {
      const m: ModelOption = this.snap.models[i];
      if (m.provider === this.newModelProvider && m.modelId === this.newModelId) {
        this.newModelName = m.modelName.length > 0 ? m.modelName : m.modelId;
        break;
      }
    }
    this.newSessionPage = '';
    this.newAgentPreset = '';
    this.resetNewSessionBottomFlip();
    this.clearPermissionSheetState();
    this.showSheet('new');
  }

  private pickNewSessionModel(model: ModelOption): void {
    this.newModelProvider = model.provider;
    this.newModelId = model.modelId;
    this.newModelName = model.modelName.length > 0 ? model.modelName : model.modelId;
    this.newModelEffort = model.defaultEffort.length > 0
      ? model.defaultEffort : (model.efforts.length > 0 ? model.efforts[0] : '');
    this.newSessionPage = '';
  }

  /** 新建会话根页三项设置进入各自子页（与配对/模型等浮窗子页共用同一套滑入与返回动画）。 */
  private openNewSessionPage(page: string): void {
    if (page === 'workspace') {
      this.workspaceNote = '';
      this.workspacePicking = false;
      this.notice = '';
      this.hub.refreshWorkspaceRegistry();
      this.hub.refreshSessions().catch((_err: Object) => {});
      this.newSessionPage = 'workspace';
      return;
    }
    if (page === 'model') {
      this.notice = '';
      this.newSessionPage = 'model';
      return;
    }
    if (page === 'preset') {
      this.notice = '';
      this.hub.refreshAgentPresets().catch((_err: Object) => {});
      this.newSessionPage = 'preset';
      return;
    }
    if (page === 'permission') {
      this.clearPermissionSheetState();
      this.permissionTarget = 'new';
      this.permissionDraft = this.permissionCurrentFor('new');
      this.notice = '';
      this.hub.refreshPermissionCatalog().catch((_err: Object) => {});
      this.hub.refreshSettings().catch((_err: Object) => {});
      this.newSessionPage = 'permission';
    }
  }

  private backNewSessionPage(): void {
    if (this.newSessionPage === 'permission') {
      if (this.permissionConfirmOpen) {
        this.cancelPermissionConfirm();
        return;
      }
      this.clearPermissionSheetState();
    }
    if (this.newSessionPage === 'workspace') {
      this.workspacePicking = false;
      this.workspaceNote = '';
    }
    this.newSessionPage = '';
  }

  private onNewSessionPageChanged(): void {
    if (this.sheet !== 'new') {
      this.resetNewSessionBottomFlip();
      return;
    }
    this.syncNewSessionBottomFace();
  }

  private resetNewSessionBottomFlip(): void {
    this.bottomFlipToken++;
    if (this.bottomFlipTimer >= 0) {
      clearTimeout(this.bottomFlipTimer);
      this.bottomFlipTimer = -1;
    }
    this.bottomFace = '';
    this.bottomAngle = 0;
    this.bottomScale = 1;
    this.bottomOpacity = 1;
    this.bottomOffsetY = 0;
    this.bottomFlipping = false;
  }

  private animateBottom(angle: number, scale: number, opacity: number, offsetY: number,
    duration: number, curve: Curve): void {
    this.getUIContext().animateTo({ duration: duration, curve: curve }, () => {
      this.bottomAngle = angle;
      this.bottomScale = scale;
      this.bottomOpacity = opacity;
      this.bottomOffsetY = offsetY;
    });
  }

  /** 进入工作空间子页与从任意子页退回根页时使用 3D 翻转；进入模型、权限子页仍用正常淡出。 */
  private syncNewSessionBottomFace(): void {
    const target: string = this.newSessionPage === ''
      ? '' : (this.newSessionPage === 'workspace' ? 'workspace' : 'none');
    this.bottomFlipToken++;
    const token: number = this.bottomFlipToken;
    if (this.bottomFlipTimer >= 0) {
      clearTimeout(this.bottomFlipTimer);
      this.bottomFlipTimer = -1;
    }
    if (target === this.bottomFace) {
      this.bottomFlipping = false;
      this.animateBottom(0, 1, 1, 0, 160, Curve.EaseOut);
      return;
    }
    if (this.bottomFace === 'none') {
      this.bottomFace = target;
      if (target === '') {
        this.bottomAngle = -54;
        this.bottomScale = 0.93;
        this.bottomOpacity = 0;
        this.bottomOffsetY = 0;
        this.bottomFlipping = true;
        this.animateBottom(0, 1, 1, 0, 200, Curve.EaseOut);
        this.bottomFlipTimer = setTimeout((): void => {
          this.bottomFlipTimer = -1;
          if (token === this.bottomFlipToken) {
            this.bottomFlipping = false;
          }
        }, 210);
        return;
      }
      this.bottomAngle = 0;
      this.bottomScale = 1;
      this.bottomOpacity = 0;
      this.bottomOffsetY = 8;
      this.bottomFlipping = true;
      this.animateBottom(0, 1, 1, 0, 240, Curve.EaseOut);
      this.bottomFlipTimer = setTimeout((): void => {
        this.bottomFlipTimer = -1;
        if (token === this.bottomFlipToken) {
          this.bottomFlipping = false;
        }
      }, 250);
      return;
    }
    const enteringWorkspace: boolean = this.bottomFace === '' && target === 'workspace';
    const returningRoot: boolean = this.bottomFace === 'workspace' && target === '';
    if (enteringWorkspace || returningRoot) {
      const outAngle: number = enteringWorkspace ? -54 : 54;
      this.bottomFlipping = true;
      this.animateBottom(outAngle, 0.93, 0, 0, 110, Curve.EaseIn);
      this.bottomFlipTimer = setTimeout((): void => {
        this.bottomFlipTimer = -1;
        if (token !== this.bottomFlipToken) {
          return;
        }
        this.bottomFace = target;
        this.bottomAngle = -outAngle;
        this.bottomScale = 0.93;
        this.bottomOpacity = 0;
        this.bottomOffsetY = 0;
        this.animateBottom(0, 1, 1, 0, 190, Curve.EaseOut);
        this.bottomFlipTimer = setTimeout((): void => {
          this.bottomFlipTimer = -1;
          if (token === this.bottomFlipToken) {
            this.bottomFlipping = false;
          }
        }, 200);
      }, 110);
      return;
    }
    this.bottomFlipping = true;
    this.animateBottom(0, 1, 0, 8, 130, Curve.EaseIn);
    this.bottomFlipTimer = setTimeout((): void => {
      this.bottomFlipTimer = -1;
      if (token !== this.bottomFlipToken) {
        return;
      }
      this.bottomFace = target;
      if (target === 'none') {
        this.bottomAngle = 0;
        this.bottomScale = 1;
        this.bottomOpacity = 1;
        this.bottomOffsetY = 0;
        this.bottomFlipping = false;
        return;
      }
      this.bottomAngle = 0;
      this.bottomScale = 1;
      this.bottomOpacity = 0;
      this.bottomOffsetY = 8;
      this.animateBottom(0, 1, 1, 0, 220, Curve.EaseOut);
      this.bottomFlipTimer = setTimeout((): void => {
        this.bottomFlipTimer = -1;
        if (token === this.bottomFlipToken) {
          this.bottomFlipping = false;
        }
      }, 230);
    }, 130);
  }

  /** 模型设置底栏当前应展示的面：'add' 添加模型，'default' 设为默认，'' 无底部操作。 */
  private modelFlowFaceTarget(): string {
    if (this.modelsAddBottomActive()) {
      return 'add';
    }
    if (this.modelDefaultBottomActive()) {
      return 'default';
    }
    return '';
  }

  /** 翻转过程中按状态机当前面渲染，其余时间直接跟随最新目标面。 */
  private modelFlowShowingFace(): string {
    if (this.modelFlowFlipping) {
      return this.modelFlowFace;
    }
    const target: string = this.modelFlowFaceTarget();
    return target.length > 0 ? target : this.modelFlowFace;
  }

  private resetModelFlowBottomFlip(): void {
    this.modelFlowFlipToken++;
    if (this.modelFlowFlipTimer >= 0) {
      clearTimeout(this.modelFlowFlipTimer);
      this.modelFlowFlipTimer = -1;
    }
    this.modelFlowFace = '';
    this.modelFlowAngle = 0;
    this.modelFlowScale = 1;
    this.modelFlowOpacity = 1;
    this.modelFlowOffsetY = 0;
    this.modelFlowFlipping = false;
  }

  private cancelModelFlowFlip(): void {
    this.modelFlowFlipToken++;
    if (this.modelFlowFlipTimer >= 0) {
      clearTimeout(this.modelFlowFlipTimer);
      this.modelFlowFlipTimer = -1;
    }
    this.modelFlowAngle = 0;
    this.modelFlowScale = 1;
    this.modelFlowOpacity = 1;
    this.modelFlowOffsetY = 0;
    this.modelFlowFlipping = false;
  }

  private animateModelFlow(angle: number, scale: number, opacity: number, offsetY: number,
    duration: number, curve: Curve): void {
    this.getUIContext().animateTo({ duration: duration, curve: curve }, () => {
      this.modelFlowAngle = angle;
      this.modelFlowScale = scale;
      this.modelFlowOpacity = opacity;
      this.modelFlowOffsetY = offsetY;
    });
  }

  /** 模型设置首页与默认模型子页之间的底部操作交接使用 3D 翻转，返回时反向。 */
  private onModelFlowSheetChanged(): void {
    if (this.sheet !== 'modelsettings' && this.sheet !== 'model') {
      this.resetModelFlowBottomFlip();
      return;
    }
    const target: string = this.modelFlowFaceTarget();
    if (target.length === 0) {
      // 新页面不展示底部操作（如默认模型先落到列表页）：按钮卸载并复位变换。
      this.cancelModelFlowFlip();
      return;
    }
    const from: string = this.modelFlowFace;
    if (from.length === 0 || from === target) {
      this.cancelModelFlowFlip();
      this.modelFlowFace = target;
      return;
    }
    const enteringDefault: boolean = from === 'add' && target === 'default';
    const outAngle: number = enteringDefault ? -54 : 54;
    this.modelFlowFlipToken++;
    const token: number = this.modelFlowFlipToken;
    if (this.modelFlowFlipTimer >= 0) {
      clearTimeout(this.modelFlowFlipTimer);
      this.modelFlowFlipTimer = -1;
    }
    this.modelFlowFace = from;
    this.modelFlowFlipping = true;
    this.animateModelFlow(outAngle, 0.93, 0, 0, 110, Curve.EaseIn);
    this.modelFlowFlipTimer = setTimeout((): void => {
      this.modelFlowFlipTimer = -1;
      if (token !== this.modelFlowFlipToken) {
        return;
      }
      this.modelFlowFace = target;
      this.modelFlowAngle = -outAngle;
      this.modelFlowScale = 0.93;
      this.modelFlowOpacity = 0;
      this.modelFlowOffsetY = 0;
      this.animateModelFlow(0, 1, 1, 0, 190, Curve.EaseOut);
      this.modelFlowFlipTimer = setTimeout((): void => {
        this.modelFlowFlipTimer = -1;
        if (token === this.modelFlowFlipToken) {
          this.modelFlowFlipping = false;
        }
      }, 200);
    }, 110);
  }

  /** 子页内部列表/模型草稿变化时静默同步当前面，不触发翻转。 */
  private onModelFlowStateChanged(): void {
    if (this.sheet !== 'modelsettings' && this.sheet !== 'model') {
      return;
    }
    if (this.modelFlowFlipping) {
      return;
    }
    const target: string = this.modelFlowFaceTarget();
    if (target.length > 0) {
      this.modelFlowFace = target;
    }
  }

  private newSessionWorkspaceSummary(): string {
    return this.selectedWorkspacePath.length > 0 ? this.workspaceLabel() : '默认工作区';
  }

  private newSessionModelSummary(): string {
    if (this.newModelName.length > 0) {
      return this.newModelName;
    }
    return this.newModelId.length > 0 ? this.newModelId : 'Host 默认模型';
  }

  private newSessionPermissionSummary(): string {
    const value: string = this.permissionCurrentFor('new');
    if (value.length === 0) {
      return '工作区内修改';
    }
    return this.permissionLabelForTarget(value, 'default');
  }

  private newSessionSummaryFor(page: string): string {
    if (page === 'workspace') {
      return this.newSessionWorkspaceSummary();
    }
    if (page === 'model') {
      return this.newSessionModelSummary();
    }
    if (page === 'preset') {
      return this.newSessionAgentSummary();
    }
    return this.newSessionPermissionSummary();
  }

  private newSessionAgentSummary(): string {
    if (this.newAgentPreset.length > 0) {
      return this.agentPresetText(this.newAgentPreset);
    }
    return localized(getContext(this), $r('app.string.mobile_preset_picker_default_title'));
  }

  private agentPresetText(id: string): string {
    if (id.length === 0) {
      return '';
    }
    const known: AgentPresetRow | undefined = this.snap.presets.find((preset: AgentPresetRow): boolean => preset.id === id);
    if (known === undefined) {
      return id;
    }
    if (presetIsBundled(known) && !known.name) {
      if (known.id === 'standard') { return localized(getContext(this), $r('app.string.agent_mode_standard')); }
      if (known.id === 'chat') { return localized(getContext(this), $r('app.string.agent_mode_chat')); }
      if (known.id === 'minimal') { return localized(getContext(this), $r('app.string.agent_mode_minimal')); }
      if (known.id === 'ptc') { return localized(getContext(this), $r('app.string.agent_mode_ptc')); }
      if (known.id === 'cordis') { return localized(getContext(this), $r('app.string.agent_mode_cordis')); }
    }
    return known.name || known.id;
  }

  /** 首页与会话列表新建入口各自的 Agent 预设选择，互不复用状态；空串表示沿用默认。 */
  private pickHomeAgentPreset(id: string): void {
    const draft: MobileHomeDraft | undefined = this.agentPresetDraft;
    if (this.sending || draft === undefined || draft !== this.homeInput ||
      this.activeHostId !== this.agentPresetHost || this.composerHost !== this.activeHostId ||
      this.connectGeneration !== this.agentPresetGeneration) {
      return;
    }
    draft.agentPreset = id;
    this.closeSheet();
  }

  private pickNewSessionAgentPreset(id: string): void {
    if (this.sheet !== 'new' || this.newSessionPage !== 'preset' || this.sending ||
      this.composerHost !== this.activeHostId) {
      return;
    }
    this.newAgentPreset = id;
    this.newSessionPage = '';
  }

  private clearHomeAgentPreset(): void {
    if (this.sending) {
      return;
    }
    this.homeInput.agentPreset = '';
  }

  private agentPresetSheetSelected(): string {
    return this.agentPresetDraft !== undefined ? this.agentPresetDraft.agentPreset : '';
  }

  private openHomeAgentPresetSheet(): void {
    if (this.sending) {
      return;
    }
    this.agentPresetDraft = this.homeInput;
    this.agentPresetHost = this.activeHostId;
    this.agentPresetGeneration = this.connectGeneration;
    this.notice = '';
    this.hub.refreshAgentPresets().catch((_err: Object) => {});
    this.showSheet('agentPreset');
  }

  /** 新建会话确认的目标守卫：当前主机、连接代际、页面激活、浮窗仍为新建页且票号未失效。 */
  private newSessionCurrent(ticket: number, host: string, generation: number): boolean {
    return this.active && this.featureSheetVisible && this.sheet === 'new' &&
      this.activeHostId === host && this.composerHost === host &&
      generation === this.connectGeneration && ticket === this.newSessionTicket;
  }

  /** 关闭、重置或重新打开新建浮窗时作废在途确认；不提前清空下一次预设或默认权限。 */
  private invalidateNewSessionConfirm(): void {
    this.newSessionTicket++;
    if (this.creatingSessionTicket >= 0) {
      this.creatingSessionTicket = -1;
      this.creatingSession = false;
    }
  }

  private async confirmNewSession(): Promise<void> {
    if (this.creatingSession || this.composerHost !== this.activeHostId || !this.active ||
      !this.featureSheetVisible || this.sheet !== 'new') {
      return;
    }
    const host: string = this.activeHostId;
    const generation: number = this.connectGeneration;
    const ticket: number = ++this.newSessionTicket;
    this.creatingSessionTicket = ticket;
    this.creatingSession = true;
    this.notice = '';
    const current = (): boolean => this.newSessionCurrent(ticket, host, generation);
    const pendingPreset: string = this.newPermissionPreset;
    const pendingAgent: string = this.newAgentPreset;
    try {
      const workspaceReady: boolean = await this.prepareWorkspaceForNewSession();
      if (!workspaceReady || !current()) {
        return;
      }
      const id: string | undefined = await this.hub.createSession(pendingAgent, current);
      if (!current()) {
        return;
      }
      if (id === undefined) {
        const fresh: HubSnapshot = this.hub.snapshot();
        this.notice = fresh.lastError.length > 0 ? fresh.lastError : '新建会话失败';
        return;
      }
      if (this.newModelProvider.length > 0 && this.newModelId.length > 0) {
        await this.hub.selectSessionModel(this.newModelProvider, this.newModelId, this.newModelEffort);
        if (!current()) {
          return;
        }
      }
      if (pendingPreset.length > 0 && this.newPermissionPreset === pendingPreset) {
        this.newPermissionPreset = '';
      }
      if (this.newAgentPreset === pendingAgent) {
        this.newAgentPreset = '';
      }
      this.scheduleCreatedSessionPermission(id, pendingPreset);
      this.closeSheet();
      this.flushSnapshotNow();
      this.beginDetailOpen(false);
    } finally {
      if (this.creatingSessionTicket === ticket) {
        this.creatingSessionTicket = -1;
        this.creatingSession = false;
      }
    }
  }

  /** 从本端 host-ready.json 读取沙箱默认工作区（AppStorage 未及时发布时的兜底） */
  private localWorkspacePath(): string {
    if (this.localHostWorkspace.length > 0) {
      return this.localHostWorkspace;
    }
    if (!this.cachedLocalWorkspaceRead) {
      this.cachedLocalWorkspace = this.readLocalHostWorkspaceFile();
      this.cachedLocalWorkspaceRead = true;
    }
    return this.cachedLocalWorkspace;
  }

  private pickerWorkspaceRows(): WorkspaceRow[] {
    const out: WorkspaceRow[] = [];
    const localPath: string = this.localWorkspacePath();
    const localKey: string = this.activeHostId.length === 0 && localPath.length > 0
      ? pathKey(localPath) : '';
    for (let i = 0; i < this.snap.workspaceRows.length; i++) {
      const row: WorkspaceRow = this.snap.workspaceRows[i];
      if (localKey.length > 0 && pathKey(row.path) === localKey) {
        continue;
      }
      out.push(row);
    }
    return out;
  }

  /**
   * 建会话前准备有效工作区：本机优先使用 Host 沙箱默认目录并注册，
   * 避免 Host 回落到工作目录 / 被 DSHM 访问围栏拒绝；远端主机保留其自身默认工作区。
   */
  private async prepareWorkspaceForNewSession(): Promise<boolean> {
    if (this.selectedWorkspacePath.length > 0) {
      this.hub.setDefaultWorkspace(this.selectedWorkspacePath);
      const note: string = await this.hub.ensureWorkspace(this.selectedWorkspacePath);
      if (note.indexOf('工作区已') !== 0) {
        this.notice = note;
        return false;
      }
      return true;
    }
    if (this.activeHostId.length === 0) {
      let path: string = this.localWorkspacePath();
      if (path.length === 0) {
        const rows: WorkspaceRow[] = this.pickerWorkspaceRows();
        if (rows.length > 0) {
          path = rows[0].path;
        }
      }
      if (path.length === 0) {
        this.hub.clearWorkspaceSelection();
        this.notice = '未找到可用的默认工作区，请先打开「工作空间」选择或创建目录。';
        return false;
      }
      this.hub.setDefaultWorkspace(path);
      const note: string = await this.hub.ensureWorkspace(path);
      if (note.indexOf('工作区已') !== 0) {
        this.notice = '默认工作区准备失败：' + note;
        return false;
      }
      return true;
    }
    this.hub.clearWorkspaceSelection();
    this.hub.setDefaultWorkspace('');
    return true;
  }

  private workspaceLabel(): string {
    if (this.selectedWorkspacePath.length === 0) {
      const localPath: string = this.localWorkspacePath();
      if (this.activeHostId.length === 0 && localPath.length > 0) {
        return '应用专属目录';
      }
      return '工作空间';
    }
    for (let i = 0; i < this.snap.workspaceRows.length; i++) {
      const row: WorkspaceRow = this.snap.workspaceRows[i];
      if (row.path === this.selectedWorkspacePath && row.title.length > 0) {
        return row.title;
      }
    }
    if (this.cachedWorkspaceName.length > 0) {
      return this.cachedWorkspaceName;
    }
    const fallbackName: string = workspaceTail(this.selectedWorkspacePath);
    return fallbackName.length > 0 ? fallbackName : this.selectedWorkspacePath;
  }

  private openWorkspaceSheet(): void {
    this.workspaceNote = '';
    this.workspacePicking = false;
    this.notice = '';
    this.hub.refreshWorkspaceRegistry();
    this.hub.refreshSessions().catch((_err: Object) => {});
    this.showSheet('workspace');
  }

  private selectDefaultWorkspace(): void {
    this.hub.clearWorkspaceSelection();
    this.hub.setDefaultWorkspace('');
    this.selectedWorkspaceId = '';
    this.selectedWorkspacePath = '';
    this.cachedWorkspaceName = '';
    this.workspaceNote = '';
    if (this.mobileCacheHydrated) {
      this.persistMobileDefaultsCache();
    }
    if (this.sheet === 'new') {
      this.newSessionPage = '';
      return;
    }
    this.closeSheet();
  }

  private async chooseWorkspaceRow(row: WorkspaceRow): Promise<void> {
    if (this.workspacePicking) {
      return;
    }
    this.workspacePicking = true;
    this.workspaceNote = `正在选择工作空间：${row.path}`;
    try {
      this.hub.setDefaultWorkspace(row.path);
      const note: string = await this.hub.ensureWorkspace(row.path);
      if (note.indexOf('工作区已') === 0) {
        this.selectedWorkspaceId = row.id;
        this.selectedWorkspacePath = row.path;
        this.cachedWorkspaceName = row.title.length > 0 ? row.title : workspaceTail(row.path);
        this.persistMobileDefaultsCache();
        this.workspaceNote = '';
        if (this.sheet === 'new') {
          this.newSessionPage = '';
        } else {
          this.closeSheet();
        }
      } else {
        this.workspaceNote = note;
      }
    } catch (e) {
      this.workspaceNote = `选择工作空间失败：${(e as Error).message}`;
    } finally {
      this.workspacePicking = false;
    }
  }

  private async pickNewWorkspace(): Promise<void> {
    if (this.workspacePicking) {
      return;
    }
    this.workspacePicking = true;
    this.workspaceNote = '正在打开文件夹选择器…';
    try {
      const picked: PickedFolder = await pickFolder(getContext(this) as common.UIAbilityContext);
      if (picked.outcome === PickOutcome.CANCELLED) {
        this.workspaceNote = '已取消选择文件夹';
        return;
      }
      if (picked.outcome !== PickOutcome.PICKED || picked.path.length === 0) {
        this.workspaceNote = picked.reason.length > 0 ? picked.reason : '未能取得所选文件夹路径';
        return;
      }
      const path: string = picked.path;
      this.hub.setDefaultWorkspace(path);
      const note: string = await this.hub.ensureWorkspace(path);
      if (note.indexOf('工作区已') !== 0) {
        this.workspaceNote = note;
        return;
      }
      this.selectedWorkspaceId = '';
      this.selectedWorkspacePath = path;
      this.cachedWorkspaceName = workspaceTail(path);
      for (let i: number = 0; i < this.snap.workspaceRows.length; i++) {
        const row: WorkspaceRow = this.snap.workspaceRows[i];
        if (row.path === path) {
          this.selectedWorkspaceId = row.id;
          if (row.title.length > 0) {
            this.cachedWorkspaceName = row.title;
          }
          break;
        }
      }
      this.persistMobileDefaultsCache();
      this.hub.refreshWorkspaceRegistry();
      this.hub.refreshSessions().catch((_err: Object) => {});
      if (this.sheet === 'new') {
        this.workspaceNote = '';
        this.newSessionPage = '';
      } else {
        this.workspaceNote = picked.reason.length > 0 ? `${note}；${picked.reason}` : note;
      }
    } catch (e) {
      this.workspaceNote = `创建工作空间失败：${(e as Error).message}`;
    } finally {
      this.workspacePicking = false;
    }
  }

  private async archiveCurrentSession(): Promise<void> {
    const sid: string = this.snap.selectedSessionId;
    if (sid.length === 0) {
      return;
    }
    let title: string = this.snap.selectedTitle.length > 0 ? this.snap.selectedTitle : '当前会话';
    for (let i: number = 0; i < this.snap.sessions.length; i++) {
      if (this.snap.sessions[i].id === sid) {
        title = sessionTitle(this.snap.sessions[i]);
        break;
      }
    }
    const note: ActionNotice = await this.hub.archiveSession(sid);
    if (note.code === 'session.archived') {
      this.pendingUnarchivedIds = this.pendingUnarchivedIds.filter((id: string): boolean => id !== sid);
      if (this.pendingArchivedIds.indexOf(sid) < 0) {
        this.pendingArchivedIds = this.pendingArchivedIds.concat([sid]);
      }
      this.rebuildGroups(this.snap.sessions, this.snap.archivedSessionIds);
      this.detailOpen = false;
      this.notice = '';
      this.showArchiveUndoToast(sid, title);
    } else {
      const reason: string = note.params['reason'] ?? note.code;
      this.notice = `归档失败：${reason}`;
    }
  }

  /** 0 正常；1 当前会话已归档；2 子代理自身或祖先已归档（独立 fork 不继承）。 */
  private archiveBlockStateFor(snapshot: HubSnapshot): number {
    const selected: string = snapshot.selectedSessionId ?? '';
    if (selected.length === 0) {
      return 0;
    }
    const archived: string[] = snapshot.archivedSessionIds ?? [];
    const sessions: SessionListItem[] = snapshot.sessions ?? [];
    const parent: string = snapshot.subagentParentId ?? '';
    let selectedRow: SessionListItem | undefined = undefined;
    for (let i: number = 0; i < sessions.length; i++) {
      if (sessions[i].id === selected) {
        selectedRow = sessions[i];
        break;
      }
    }
    const selectedOrigin: string = selectedRow !== undefined ? (selectedRow.origin ?? '') : '';
    const selectedParent: string = selectedRow !== undefined ? (selectedRow.parentSessionId ?? '') : '';
    const forkRow: boolean = selectedOrigin !== 'subagent' && selectedParent.length > 0;
    const subagent: boolean = selectedOrigin === 'subagent' || (parent.length > 0 && !forkRow);
    if (!subagent) {
      return archived.includes(selected) ? 1 : 0;
    }
    if (archived.includes(selected)) {
      return 2;
    }
    let cursor: string = parent.length > 0 ? parent : (selectedOrigin === 'subagent' ? selectedParent : '');
    const visited: string[] = [];
    while (cursor.length > 0 && visited.indexOf(cursor) < 0) {
      if (archived.includes(cursor)) {
        return 2;
      }
      visited.push(cursor);
      let next: string = '';
      for (let i: number = 0; i < sessions.length; i++) {
        const row: SessionListItem = sessions[i];
        const rowOrigin: string = row.origin ?? '';
        const rowParent: string = row.parentSessionId ?? '';
        if (row.id === cursor && rowOrigin === 'subagent' && rowParent.length > 0) {
          next = rowParent;
          break;
        }
      }
      cursor = next;
    }
    return 0;
  }

  private archiveSendBlocked(): boolean {
    return this.archiveBlockStateFor(this.snap) !== 0 || this.archiveBlockStateFor(this.hub.snapshot()) !== 0;
  }

  private archiveRestoreKeyFor(host: string, sid: string, generation: number): string {
    return `${host.length}:${host}:${sid.length}:${sid}:${generation}`;
  }

  private archiveRestoreCurrentKey(): string {
    return this.archiveRestoreKeyFor(this.composerHost, this.composerSession, this.connectGeneration);
  }

  private archiveRestoreBusyCurrent(): boolean {
    return this.archiveRestoreBusyKey.length > 0 && this.archiveRestoreBusyKey === this.archiveRestoreCurrentKey();
  }

  private archiveRestoreErrorText(): string {
    if (this.archiveRestoreErrorKey !== this.archiveRestoreCurrentKey()) {
      return '';
    }
    return this.archiveRestoreError;
  }

  private archiveRestoreOwnerCurrent(host: string, sid: string, generation: number): boolean {
    return this.active && this.detailOpen && host === this.activeHostId && host === this.composerHost &&
      sid.length > 0 && sid === this.composerSession && sid === this.snap.selectedSessionId &&
      sid === this.hub.snapshot().selectedSessionId && generation === this.connectGeneration &&
      this.archiveRestoreCurrentKey() === this.archiveRestoreKeyFor(host, sid, generation) &&
      (this.snap.subagentParentId ?? '').length === 0 &&
      (this.hub.snapshot().subagentParentId ?? '').length === 0;
  }

  /** 仅用户点击取消归档按钮触发；不发送草稿、不主动补发，失败保留状态可重试。 */
  private async restoreArchivedCurrent(): Promise<void> {
    const sid: string = this.composerSession;
    const host: string = this.composerHost;
    const generation: number = this.connectGeneration;
    const key: string = this.archiveRestoreKeyFor(host, sid, generation);
    if (this.archiveRestoreBusyKey === key) {
      return;
    }
    if (!this.active || !this.detailOpen || this.connectBusy || this.sending || this.attachBusy ||
      host !== this.activeHostId || sid.length === 0 || sid !== this.snap.selectedSessionId ||
      sid !== this.hub.snapshot().selectedSessionId || (this.snap.subagentParentId ?? '').length > 0 ||
      (this.hub.snapshot().subagentParentId ?? '').length > 0 ||
      this.archiveBlockStateFor(this.snap) !== 1 || this.archiveBlockStateFor(this.hub.snapshot()) !== 1) {
      return;
    }
    const request: number = ++this.archiveRestoreTicket;
    this.archiveRestoreBusyKey = key;
    this.archiveRestoreError = '';
    this.archiveRestoreErrorKey = '';
    this.notice = '';
    try {
      const note: ActionNotice = await this.hub.unarchiveSession(sid);
      const sameHostGeneration: boolean = this.activeHostId === host && this.composerHost === host &&
        this.connectGeneration === generation;
      const currentOwner: boolean = request === this.archiveRestoreTicket &&
        this.archiveRestoreBusyKey === key && this.archiveRestoreOwnerCurrent(host, sid, generation);
      if (note.code === 'session.unarchived') {
        if (sameHostGeneration) {
          this.pendingArchivedIds = this.pendingArchivedIds.filter((id: string): boolean => id !== sid);
          this.pendingUnarchivedIds = this.pendingUnarchivedIds.filter((id: string): boolean => id !== sid);
          if (this.archiveSnackBar !== undefined) {
            this.archiveSnackBar.dismiss();
          }
        }
        if (currentOwner) {
          this.archiveRestoreError = '';
          this.archiveRestoreErrorKey = '';
          this.flushSnapshotNow();
          this.hub.refreshSessions().catch((_err: Object): void => {});
        }
      } else if (currentOwner) {
        const reason: string = note.params['reason'] ?? note.code;
        this.archiveRestoreError = localized(getContext(this), $r('app.string.mobile_archive_restore_failed')) + '：' + reason;
        this.archiveRestoreErrorKey = key;
      }
    } catch (_err) {
      const currentOwner: boolean = request === this.archiveRestoreTicket &&
        this.archiveRestoreBusyKey === key && this.archiveRestoreOwnerCurrent(host, sid, generation);
      if (currentOwner) {
        this.archiveRestoreError = localized(getContext(this), $r('app.string.mobile_archive_restore_failed'))
          + '：' + localized(getContext(this), $r('app.string.mobile_archive_restore_retry_hint'));
        this.archiveRestoreErrorKey = key;
      }
    } finally {
      if (request === this.archiveRestoreTicket && this.archiveRestoreBusyKey === key) {
        this.archiveRestoreBusyKey = '';
      }
    }
  }

  private async saveCredential(): Promise<void> {
    if (this.credentialBusy || this.credentialEditing.length === 0) {
      return;
    }
    const ref: string = this.credentialEditing;
    const value: string = this.credentialDraft;
    this.credentialBusy = true;
    const result: CredentialWriteResult = await this.hub.setCredential(ref, value);
    this.credentialBusy = false;
    this.credentialNote = result.message;
    if (result.ok) {
      this.credentialDraft = '';
      this.credentialEditing = '';
    }
  }

  private async clearCredential(ref: string): Promise<void> {
    if (this.credentialBusy) {
      return;
    }
    this.credentialBusy = true;
    const result: CredentialWriteResult = await this.hub.unsetCredential(ref);
    this.credentialBusy = false;
    this.credentialNote = result.message;
  }

  private async deletePreset(id: string): Promise<void> {
    const note: ActionNotice = await this.hub.deleteAgentPreset(id);
    if (note.code !== 'agentPreset.deleted' && note.code !== 'preset.deleted') {
      if (note.code !== 'preset.delete.ok') {
        const reason: string = note.params['reason'] ?? '';
        if (reason.length > 0) {
          this.notice = `删除预设失败：${reason}`;
        }
      }
    }
  }

  /** 挂载时以私有 cacheDir 异步打开草稿存储；打开完成前不读取旧草稿，也不阻塞首屏。 */
  private openMobileDraftStore(): void {
    const token: number = this.mobileDraftOpenToken + 1;
    this.mobileDraftOpenToken = token;
    const store: MobileDraftStore = new MobileDraftStore();
    this.mobileDraftStore = store;
    try {
      const context: common.Context = getContext(this);
      const cacheDir: string = context.cacheDir;
      store.open(cacheDir).then((): void => {
        if (token !== this.mobileDraftOpenToken || this.mobileDraftStore !== store) {
          return;
        }
        this.restoreCurrentMobileDrafts();
        this.flushMobileDraftsNow();
      }).catch((_err: Object): void => {});
    } catch (_err) {
      // 缓存目录暂不可用时保持纯内存草稿，不影响输入与发送。
    }
  }

  /** 仅恢复当前仍从未编辑过的草稿对象，避免异步打开后覆盖新输入、清空或跨主机迟到。 */
  private restoreCurrentMobileDrafts(): void {
    if (this.mobileDraftStore === undefined) {
      return;
    }
    const host: string = this.composerHost;
    if (this.homeInput.draftHost === host && this.homeInput.draftSession.length === 0) {
      this.restoreMobileDraft(this.homeInput, host, '', true);
    }
    if (this.composerSession.length > 0 && this.sessionInput.draftHost === host &&
      this.sessionInput.draftSession === this.composerSession) {
      if (this.restoreMobileDraft(this.sessionInput, host, this.composerSession, false)) {
        this.syncEditor();
        this.refreshSuggestionsOnDraft();
      }
    }
  }

  private activeDraftNeedsAttachments(draft: MobileTextDraft): boolean {
    if (draft === this.homeInput && draft.draftHost === this.composerHost && draft.draftSession.length === 0) {
      return this.homeInput.files.length > 0 || draft.restoredNeedsAttachments;
    }
    if (draft === this.sessionInput && this.composerSession.length > 0 && draft.draftHost === this.composerHost &&
      draft.draftSession === this.composerSession) {
      if (draft.restoredNeedsAttachments) {
        return true;
      }
      if (draft.draftAttachmentKnown) {
        return draft.draftHasAttachments;
      }
      if (this.composerHost !== this.activeHostId) {
        return false;
      }
      const snap: HubSnapshot = this.snap;
      if (snap.selectedSessionId === this.composerSession) {
        return snap.attachments.length > 0;
      }
      return false;
    }
    if (draft.restoredNeedsAttachments) {
      return true;
    }
    if (draft.draftAttachmentKnown) {
      return draft.draftHasAttachments;
    }
    const store: MobileDraftStore | undefined = this.mobileDraftStore;
    if (store === undefined) {
      return false;
    }
    const existing: SavedMobileDraft | undefined = store.read(draft.draftHost, draft.draftSession);
    return existing !== undefined ? existing.needsAttachments === true : false;
  }

  /** 附件增删或异步回执落地后同步当前草稿的附件态并写入草稿行，避免读其他会话附件。 */
  private noteMobileDraftAttachments(draft: MobileTextDraft, host: string, session: string, has: boolean): void {
    if (draft.draftHost !== host || draft.draftSession !== session) {
      return;
    }
    const changed: boolean = !draft.draftAttachmentKnown || draft.draftHasAttachments !== has ||
      (has && draft.restoredNeedsAttachments);
    if (has) {
      draft.restoredNeedsAttachments = false;
    }
    if (draft === this.sessionInput && has) { this.sessionMissingAttachments = false; }
    draft.draftHasAttachments = has;
    draft.draftAttachmentKnown = true;
    if (changed) {
      draft.markEdited();
    }
    if (this.mobileDraftStore !== undefined) {
      this.persistMobileDraft(draft);
    }
  }

  /** 异步上传回执落到发起时的主机/会话草稿；若当前或暂存已有同一归属的新草稿则更新其草稿行。 */
  private noteSessionDraftAttachmentAdded(target: MobileTextDraft, host: string, session: string): void {
    if (session.length === 0) {
      return;
    }
    let owner: MobileTextDraft = target;
    if (this.composerHost === host && this.composerSession === session) {
      owner = this.sessionInput;
    } else {
      const key: string = host.length + ':' + host + ':' + session;
      const parked: MobileTextDraft | undefined = this.sessionDrafts.get(key);
      if (parked !== undefined) {
        owner = parked;
      }
    }
    this.noteMobileDraftAttachments(owner, host, session, true);
  }

  /** 只写入文本、光标与是否需重新添加附件；请求标识、附件数据、预设、目标和计划均不入库。 */
  private persistMobileDraft(draft: MobileTextDraft): void {
    const store: MobileDraftStore | undefined = this.mobileDraftStore;
    if (store === undefined) {
      return;
    }
    if (draft === this.sessionInput && this.composerSession.length === 0 && draft.draftSession.length === 0) {
      return;
    }
    if (draft === this.homeInput && this.dictation !== undefined && this.dictationTargetHome && this.dictationActive()) {
      return;
    }
    const needsAttachments: boolean = this.activeDraftNeedsAttachments(draft);
    if (draft.version === 0 && draft.text.length === 0 && !needsAttachments) {
      return;
    }
    const row: SavedMobileDraft = {
      host: draft.draftHost,
      session: draft.draftSession,
      text: draft.text,
      caret: draft.caret,
      needsAttachments: needsAttachments
    };
    store.put(row);
  }

  private persistActiveMobileDrafts(): void {
    if (this.mobileDraftStore === undefined) {
      return;
    }
    this.persistMobileDraft(this.homeInput);
    if (this.composerSession.length > 0) {
      this.persistMobileDraft(this.sessionInput);
    }
  }

  /** 发送确认后按草稿自身归属清掉对应主机/会话记录；迟到确认不得误删已有新草稿。 */
  private clearMobileDraftRow(draft: MobileTextDraft, expectedText: string | undefined = undefined, expectedNeeds: boolean = false): void {
    const store: MobileDraftStore | undefined = this.mobileDraftStore;
    if (store === undefined) {
      return;
    }
    const host: string = draft.draftHost;
    const session: string = draft.draftSession;
    if (draft === this.sessionInput && this.composerSession.length === 0 && session.length === 0) {
      return;
    }
    if (session.length === 0) {
      if (host === this.composerHost && draft !== this.homeInput) {
        return;
      }
      const parkedHome: MobileHomeDraft | undefined = this.homeDrafts.get(host);
      if (parkedHome !== undefined && parkedHome !== draft) {
        return;
      }
    } else {
      if (host === this.composerHost && session === this.composerSession && draft !== this.sessionInput) {
        return;
      }
      const mapKey: string = host.length + ':' + host + ':' + session;
      const parked: MobileTextDraft | undefined = this.sessionDrafts.get(mapKey);
      if (parked !== undefined && parked !== draft) {
        return;
      }
    }
    const expected: string = expectedText === undefined ? draft.text : expectedText;
    const needs: boolean = expectedNeeds === true;
    const existing: SavedMobileDraft | undefined = store.read(host, session);
    if (existing !== undefined) {
      if (existing.host !== host || existing.session !== session || existing.text !== expected ||
        existing.needsAttachments !== needs) {
        return;
      }
      const row: SavedMobileDraft = {
        host: host,
        session: session,
        text: '',
        caret: -1,
        needsAttachments: false
      };
      store.put(row);
    }
    draft.restoredNeedsAttachments = false;
    draft.draftHasAttachments = false;
    draft.draftAttachmentKnown = true;
    this.flushMobileDraftsNow();
  }

  /** 从内存命中读取并恢复到未编辑草稿；带附件草稿只提示重新添加，绝不自动发送。 */
  private restoreMobileDraft(draft: MobileTextDraft, host: string, session: string, home: boolean): boolean {
    const store: MobileDraftStore | undefined = this.mobileDraftStore;
    if (store === undefined) {
      return false;
    }
    if (draft.draftHost !== host || draft.draftSession !== session) {
      return false;
    }
    if (draft.version !== 0 || draft.text.length > 0 || draft.caretPending) {
      return false;
    }
    if (this.dictation !== undefined && this.dictationActive()) {
      return false;
    }
    if (home) {
      if (draft !== this.homeInput || this.composerHost !== host) {
        return false;
      }
    } else if (session.length === 0 || draft !== this.sessionInput || this.composerHost !== host ||
      this.composerSession !== session) {
      return false;
    }
    const saved: SavedMobileDraft | undefined = store.read(host, session);
    if (saved === undefined || saved.host !== host || saved.session !== session) {
      return false;
    }
    if (saved.text.length === 0 && !saved.needsAttachments) {
      return false;
    }
    let caret: number = saved.caret;
    if (caret < 0 || caret > saved.text.length) {
      caret = saved.text.length;
    }
    draft.restoredNeedsAttachments = saved.needsAttachments === true;
    draft.draftHasAttachments = false;
    draft.draftAttachmentKnown = true;
    if (home) {
      this.homeDraftEchoPending = true;
      this.homeDraftEchoText = saved.text;
      draft.text = saved.text;
      draft.caret = caret;
      draft.markEdited();
    } else {
      draft.edit(saved.text);
      if (draft.version === 0) {
        draft.markEdited();
      }
      draft.caret = caret;
    }
    if (!home) { this.sessionMissingAttachments = draft.restoredNeedsAttachments; }
    return true;
  }

  /** 显式 flush 仅用于生命周期、发送确认与必要的主机/会话切换；逐键 put 由存储层防抖。 */
  private flushMobileDraftsNow(): void {
    const store: MobileDraftStore | undefined = this.mobileDraftStore;
    if (store === undefined) {
      return;
    }
    store.flush().catch((_err: Object): void => {});
  }

  private bindComposerHost(): void {
    if (this.composerHost !== this.activeHostId) {
      this.clearSuggestions();
      this.suggestionDismissed = '';
      this.dismissHistoryImage();
      this.cancelComposerFocusRestore();
      this.homeComposerFocused = false;
      this.conversationComposerFocused = false;
      if (this.dictation !== undefined || this.dictationPermissionBusy || this.dictationPermissionHome) {
        this.cancelDictation();
      }
      if (this.mobileDraftStore !== undefined) {
        this.persistMobileDraft(this.homeInput);
        if (this.composerSession.length > 0) {
          this.persistMobileDraft(this.sessionInput);
        }
        this.flushMobileDraftsNow();
      }
      this.homeDrafts.set(this.composerHost, this.homeInput);
      this.composerHost = this.activeHostId;
      this.homeInput = this.homeDrafts.get(this.composerHost) ?? new MobileHomeDraft();
      this.homeInput.draftHost = this.composerHost;
      this.homeInput.draftSession = '';
      this.homeDrafts.delete(this.composerHost);
      this.homeGoalDraft = '';
      this.newPermissionPreset = '';
      this.newAgentPreset = '';
      this.agentPresetDraft = undefined;
      this.agentPresetHost = '';
      this.agentPresetGeneration = -1;
      if (this.sheet === 'agentPreset') {
        this.closeSheet();
      }
      this.detailOpen = false;
      this.locallyStartedSessions = [];
      this.selectComposer('');
    }
  }

  private selectComposer(id: string): void {
    const key: string = this.composerHost.length + ':' + this.composerHost + ':' + id;
    if (this.composerKey === key) {
      return;
    }
    if (this.mobileDraftStore !== undefined && this.composerSession.length > 0) {
      this.persistMobileDraft(this.sessionInput);
      this.flushMobileDraftsNow();
    }
    this.clearSuggestions();
    this.suggestionDismissed = '';
    this.cancelComposerFocusRestore();
    if (this.dictation !== undefined || this.dictationPermissionBusy) {
      this.cancelDictation();
    }
    if (this.composerKey.length > 0 && this.sessionInput.text.length > 0) {
      this.sessionDrafts.set(this.composerKey, this.sessionInput);
    }
    if (this.expandedReasons.length > 0) {
      this.expandedReasons = [];
    }
    if (this.expandedTools.length > 0) {
      this.expandedTools = [];
    }
    this.expandedTurns = [];
    this.latestAssistantId = '';
    this.detailFirstVisible = 0;
    this.jumpAnchorId = '';
    this.historyGesture = false;
    this.historyReachedStart = false;
    this.historyTouch = false;
    this.olderRequestKey = '';
    this.olderTicket++;
    this.composerKey = key;
    this.composerSession = id;
    this.sessionInput = this.sessionDrafts.get(key) ?? new MobileTextDraft();
    this.sessionDrafts.delete(key);
    this.sessionInput.draftHost = this.composerHost;
    this.sessionInput.draftSession = id;
    if (this.mobileDraftStore !== undefined) {
      if (id.length > 0) {
        this.restoreMobileDraft(this.sessionInput, this.composerHost, id, false);
      } else {
        this.restoreMobileDraft(this.homeInput, this.composerHost, '', true);
      }
    }
    const restoredExtra: number = this.sessionInput.text.length > 0 ? this.sessionInput.editorExtra : 0;
    if (this.conversationEditorExtra !== restoredExtra) {
      this.conversationEditorExtra = restoredExtra;
    }
    this.syncEditor();
  }

  private syncEditor(): void {
    this.sessionMissingAttachments = this.sessionInput.restoredNeedsAttachments;
    this.sessionHasText = this.sessionInput.text.trim().length > 0;
    this.editorRevision++;
    if (this.sessionInput.text.length === 0) {
      this.sessionInput.caret = -1;
      this.sessionInput.editorExtra = 0;
      this.sessionInput.caretPending = false;
      if (this.conversationEditorExtra !== 0) {
        this.conversationEditorExtra = 0;
      }
    } else {
      if (this.sessionInput.caret > this.sessionInput.text.length) {
        this.sessionInput.caret = this.sessionInput.text.length;
      }
      this.sessionInput.caretPending = true;
      this.sessionInput.caretPendingFocused = this.conversationComposerFocused;
    }
    this.scheduleConversationEditorMeasure();
    this.scheduleConversationEditorCaret();
  }

  private editSessionInput(text: string): void {
    if (this.dictation !== undefined && this.dictationActive() && !this.dictationTargetHome) {
      if (text === this.dictationPreview) {
        return;
      }
      // 用户在听写期间手动编辑：取消听写并保留用户输入，避免合并冲突覆盖草稿。
      this.cancelDictation();
    }
    const previousText: string = this.sessionInput.text;
    const previousVersion: number = this.sessionInput.version;
    const previousCaret: number = this.sessionInput.caret;
    const nextCaret: number = adjustMobileCaretAfterEdit(previousText, text, previousCaret);
    this.sessionInput.edit(text);
    if (this.sessionInput.version !== previousVersion) {
      this.sessionInput.caret = nextCaret;
      this.sessionInput.caretPending = false;
      if (this.sessionInput.text.length === 0) {
        this.sessionInput.editorExtra = 0;
        if (this.conversationEditorExtra !== 0) {
          this.conversationEditorExtra = 0;
        }
      }
      this.refreshSuggestionsOnDraft();
      this.scheduleConversationEditorMeasure();
      if (this.mobileDraftStore !== undefined) {
        this.persistMobileDraft(this.sessionInput);
      }
    }
    const ready: boolean = text.trim().length > 0;
    if (this.sessionHasText !== ready) {
      this.sessionHasText = ready;
    }
  }

  /** 建议浮层底边贴在输入卡上沿外侧，只覆盖消息区，不改变输入浮层测量高度。 */
  private conversationSuggestionLift(): number {
    return this.detailComposerContentHeight() + COMPOSER_SHADOW_TOP_ROOM + 4;
  }

  private composerCaretForEditor(_revision: number): number {
    const text: string = this.editorText(_revision);
    const caret: number = this.sessionInput.caret;
    if (caret < 0) {
      return text.length;
    }
    return caret > text.length ? text.length : caret;
  }

  private composerCurrentCaret(text: string): number {
    const caret: number = this.sessionInput.caret;
    if (caret < 0) {
      return text.length;
    }
    return caret > text.length ? text.length : caret;
  }

  private onComposerSelection(selectionStart: number, selectionEnd: number): void {
    this.applyComposerSelection(selectionStart, selectionEnd, this.sessionInput, this.editorRevision);
  }

  private composerSelectionSink(draft: MobileTextDraft, revision: number): (selectionStart: number, selectionEnd: number) => void {
    return (selectionStart: number, selectionEnd: number): void => {
      this.applyComposerSelection(selectionStart, selectionEnd, draft, revision);
    };
  }

  private applyComposerSelection(selectionStart: number, selectionEnd: number, draft: MobileTextDraft, revision: number): void {
    if (draft !== this.sessionInput || revision !== this.editorRevision) {
      return;
    }
    const length: number = draft.text.length;
    let caret: number = selectionEnd;
    if (caret < 0) {
      caret = 0;
    }
    if (caret > length) {
      caret = length;
    }
    if (draft.caretPending) {
      const cached: number = draft.caret < 0 ? length : (draft.caret > length ? length : draft.caret);
      const edgeReset: boolean = caret === 0 || caret === length;
      if (caret !== cached && edgeReset && (draft.caretPendingFocused || !this.conversationComposerFocused)) {
        return;
      }
    }
    draft.caret = caret;
    this.refreshSuggestionsOnDraft();
    if (this.mobileDraftStore !== undefined) {
      this.persistMobileDraft(draft);
    }
  }

  /** 技能清单按当前会话从 Host 按需读取（hub 按会话缓存），不读取设置页遗留的 snap.skills。 */
  private async availableSkills(): Promise<SkillRow[]> {
    try {
      const rows: SkillRow[] = await this.hub.mobileSkills();
      return rows;
    } catch (_err) {
      return [];
    }
  }

  private suggestionTargetAvailable(): boolean {
    if (!this.active || !this.detailOpen || this.sending || this.attachBusy || this.connectBusy) {
      return false;
    }
    if (this.snap.subagentReadOnly || this.snap.subagentParentId) {
      return false;
    }
    if (this.sheet.length > 0) {
      return false;
    }
    if (this.dictation !== undefined && this.dictationActive()) {
      return false;
    }
    if (this.composerHost !== this.activeHostId || this.composerSession.length === 0 || this.composerKey.length === 0) {
      return false;
    }
    const sid: string = this.composerSession;
    if (sid !== this.snap.selectedSessionId) {
      return false;
    }
    const snapshot: HubSnapshot = this.hub.snapshot();
    if (sid !== snapshot.selectedSessionId || snapshot.subagentParentId) {
      return false;
    }
    if (this.archiveSendBlocked()) {
      return false;
    }
    return true;
  }

  private suggestionIdentityAt(text: string, caretInput: number, version: number): string {
    if (caretInput < 0 || caretInput > text.length) {
      return '';
    }
    const trigger: MobileSuggestionTrigger | undefined = detectMobileSuggestion(text, caretInput);
    if (trigger === undefined) {
      return '';
    }
    const raw: string = text.substring(trigger.start, trigger.end);
    return trigger.trigger + MOBILE_SUGGESTION_SEPARATOR + trigger.start + MOBILE_SUGGESTION_SEPARATOR + trigger.end
      + MOBILE_SUGGESTION_SEPARATOR + trigger.query + MOBILE_SUGGESTION_SEPARATOR + raw
      + MOBILE_SUGGESTION_SEPARATOR + version;
  }

  private invalidateSuggestionTimer(): number {
    if (this.suggestionTimer >= 0) {
      clearTimeout(this.suggestionTimer);
      this.suggestionTimer = -1;
    }
    this.suggestionTicket++;
    return this.suggestionTicket;
  }

  /** 显式清除建议、防抖计时器与票号；不改变草稿。 */
  private clearSuggestions(): void {
    if (this.suggestionTimer >= 0) {
      clearTimeout(this.suggestionTimer);
      this.suggestionTimer = -1;
    }
    this.suggestionTicket++;
    this.suggestionTrigger = '';
    this.suggestionStart = -1;
    this.suggestionEnd = -1;
    this.suggestionQuery = '';
    this.suggestionRaw = '';
    this.suggestionOwnerKey = '';
    this.suggestionOwnerHost = '';
    this.suggestionOwnerGeneration = -1;
    this.suggestionDraft = undefined;
    this.suggestionDraftVersion = -1;
    this.suggestionSignature = '';
    this.suggestionItems = [];
    this.suggestionItemSignature = '';
    this.suggestionBridge.hide();
  }

  private onSuggestionClose(): void {
    if (this.suggestionSignature.length > 0) {
      this.suggestionDismissed = this.suggestionSignature;
    }
    this.clearSuggestions();
  }

  private showSuggestionItems(items: MobileSuggestion[]): void {
    let signature: string = '';
    for (let i: number = 0; i < items.length; i++) {
      const item: MobileSuggestion = items[i];
      signature = signature + item.kind + MOBILE_SUGGESTION_SEPARATOR + item.title + MOBILE_SUGGESTION_SEPARATOR
        + item.detail + MOBILE_SUGGESTION_SEPARATOR + item.insert + '\n';
    }
    if (signature === this.suggestionItemSignature) {
      this.suggestionItems = items;
      return;
    }
    this.suggestionItemSignature = signature;
    this.suggestionItems = items;
    this.suggestionBridge.show(items);
  }

  private slashSuggestionItems(query: string, skills: SkillRow[] = []): MobileSuggestion[] {
    const options: MobileSuggestionOption[] = [];
    const commands: CommandCandidate[] = this.localCommandItems();
    for (let i: number = 0; i < commands.length; i++) {
      const cmd: CommandCandidate = commands[i];
      options.push({
        kind: 'command',
        title: cmd.name,
        detail: cmd.detail ?? '',
        insert: cmd.name
      });
    }
    for (let i: number = 0; i < skills.length; i++) {
      const skill: SkillRow = skills[i];
      const rawName: string = skill.name.startsWith('/') ? skill.name.substring(1) : skill.name;
      const name: string = rawName.trim();
      if (name.length === 0) {
        continue;
      }
      const description: string = skill.description.trim();
      const whenToUse: string = skill.whenToUse.trim();
      const detail: string = description.length > 0 ? description : whenToUse;
      const title: string = '/' + name;
      options.push({ kind: 'skill', title: title, detail: detail, insert: title });
    }
    const filtered: MobileSuggestionOption[] = filterMobileSuggestionOptions(query, options);
    const items: MobileSuggestion[] = [];
    for (let i: number = 0; i < filtered.length; i++) {
      const option: MobileSuggestionOption = filtered[i];
      items.push({ kind: option.kind, title: option.title, detail: option.detail, insert: option.insert });
    }
    return items;
  }

  private referenceSuggestionItems(candidates: ReferenceCandidate[]): MobileSuggestion[] {
    const items: MobileSuggestion[] = [];
    for (let i: number = 0; i < candidates.length && items.length < MOBILE_SUGGESTION_REFERENCE_LIMIT; i++) {
      const candidate: ReferenceCandidate = candidates[i];
      const insert: string = mobileSuggestionSafeInsert(candidate.insert);
      if (insert.length === 0) {
        continue;
      }
      items.push({
        kind: candidate.kind.length > 0 ? candidate.kind : 'file',
        title: candidate.label.length > 0 ? candidate.label : insert,
        detail: candidate.detail,
        insert: insert
      });
    }
    return items;
  }

  private suggestionContextCurrent(ticket: number, draft: MobileTextDraft, version: number, start: number, end: number,
    query: string, ownerKey: string, ownerHost: string, generation: number): boolean {
    if (ticket !== this.suggestionTicket) {
      return false;
    }
    if (!this.suggestionTargetAvailable()) {
      return false;
    }
    if (draft !== this.sessionInput || draft.version !== version || this.suggestionDraft !== draft
      || this.suggestionDraftVersion !== version) {
      return false;
    }
    if (this.composerKey !== ownerKey || this.composerHost !== ownerHost || this.connectGeneration !== generation
      || this.suggestionOwnerKey !== ownerKey || this.suggestionOwnerHost !== ownerHost
      || this.suggestionOwnerGeneration !== generation) {
      return false;
    }
    if (this.suggestionTrigger !== '@' || this.suggestionStart !== start || this.suggestionEnd !== end
      || this.suggestionQuery !== query) {
      return false;
    }
    if (start < 0 || end < start || end > draft.text.length) {
      return false;
    }
    if (draft.text.substring(start, end) !== this.suggestionRaw) {
      return false;
    }
    return true;
  }

  /** / 技能异步回包校验：原票据、输入框焦点、绑定主机/会话/代际与草稿上下文必须全部一致。 */
  private slashSuggestionContextCurrent(ticket: number, draft: MobileTextDraft, version: number, start: number,
    end: number, query: string, ownerKey: string, ownerHost: string, generation: number): boolean {
    if (ticket !== this.suggestionTicket || !this.conversationComposerFocused) {
      return false;
    }
    if (!this.suggestionTargetAvailable()) {
      return false;
    }
    if (draft !== this.sessionInput || draft.version !== version || this.suggestionDraft !== draft
      || this.suggestionDraftVersion !== version) {
      return false;
    }
    if (this.composerKey !== ownerKey || this.composerHost !== ownerHost || this.connectGeneration !== generation
      || this.suggestionOwnerKey !== ownerKey || this.suggestionOwnerHost !== ownerHost
      || this.suggestionOwnerGeneration !== generation) {
      return false;
    }
    if (this.suggestionTrigger !== '/' || this.suggestionStart !== start || this.suggestionEnd !== end
      || this.suggestionQuery !== query) {
      return false;
    }
    if (start < 0 || end < start || end > draft.text.length) {
      return false;
    }
    if (draft.text.substring(start, end) !== this.suggestionRaw) {
      return false;
    }
    return true;
  }

  /** / 触发先展示现有命令，再异步加载当前会话实际技能并用同一票据与焦点守卫刷新条目。 */
  private async requestSlashSuggestions(ticket: number, query: string, draft: MobileTextDraft, version: number,
    start: number, end: number, ownerKey: string, ownerHost: string, generation: number): Promise<void> {
    const skills: SkillRow[] = await this.availableSkills();
    if (!this.slashSuggestionContextCurrent(ticket, draft, version, start, end, query, ownerKey, ownerHost, generation)) {
      return;
    }
    this.showSuggestionItems(this.slashSuggestionItems(query, skills));
  }

  /**
   * 手机 @ 引用按需调用 hub.mobileReferences(query)（带防抖与票号），
   * 不重复 WebUI 的 refreshReferences(query) 全量通知，也不读取 snapshot.references 旧查询快照。
   */
  private async requestReferenceSuggestions(ticket: number, query: string, draft: MobileTextDraft, version: number,
    start: number, end: number, ownerKey: string, ownerHost: string, generation: number): Promise<void> {
    try {
      const candidates: ReferenceCandidate[] = await this.hub.mobileReferences(query);
      if (!this.suggestionContextCurrent(ticket, draft, version, start, end, query, ownerKey, ownerHost, generation)) {
        return;
      }
      this.showSuggestionItems(this.referenceSuggestionItems(candidates));
    } catch (_err) {
      if (this.suggestionContextCurrent(ticket, draft, version, start, end, query, ownerKey, ownerHost, generation)) {
        this.showSuggestionItems([]);
      }
    }
  }

  /** 输入或光标变化后重算触发；普通正文直接清空且不发任何主机请求。 */
  private refreshSuggestionsOnDraft(): void {
    const text: string = this.sessionInput.text;
    const caret: number = this.composerCurrentCaret(text);
    const hasSuggestionState: boolean = this.suggestionTimer >= 0 || this.suggestionTrigger.length > 0
      || this.suggestionSignature.length > 0 || this.suggestionStart >= 0 || this.suggestionEnd >= 0
      || this.suggestionQuery.length > 0 || this.suggestionRaw.length > 0 || this.suggestionOwnerKey.length > 0
      || this.suggestionOwnerHost.length > 0 || this.suggestionOwnerGeneration >= 0
      || this.suggestionDraft !== undefined || this.suggestionDraftVersion >= 0
      || this.suggestionItems.length > 0 || this.suggestionItemSignature.length > 0;
    if (caret <= 0 || caret > text.length) {
      if (hasSuggestionState) {
        this.clearSuggestions();
      }
      return;
    }
    // 廉价本地预判：只在光标附近有限窗口寻找候选触发，普通长文本不扫描全文也不查主机状态。
    let candidate: boolean = false;
    let lead: number = 0;
    while (lead < caret) {
      const leadChar: string = text.charAt(lead);
      if (leadChar !== ' ' && leadChar !== '\n' && leadChar !== '\r' && leadChar !== '\t'
        && leadChar !== '\u00A0' && leadChar !== '\u3000') {
        break;
      }
      lead++;
    }
    if (lead < caret && text.charAt(lead) === '/') {
      candidate = true;
    } else if (this.suggestionSignature.length > 0 || this.suggestionTrigger.length > 0) {
      candidate = true;
    } else {
      const scanStart: number = caret > 256 ? caret - 256 : 0;
      let tokenStart: number = caret;
      let hitBoundary: boolean = false;
      while (tokenStart > scanStart) {
        const prev: string = text.charAt(tokenStart - 1);
        if (prev === ' ' || prev === '\n' || prev === '\r' || prev === '\t' || prev === '\u00A0' || prev === '\u3000') {
          hitBoundary = true;
          break;
        }
        tokenStart--;
      }
      if (tokenStart < caret && (tokenStart === 0 || hitBoundary) && text.charAt(tokenStart) === '@') {
        candidate = true;
      }
      if (!candidate) {
        let quoteIndex: number = -1;
        for (let i: number = caret - 1; i >= scanStart; i--) {
          const ch: string = text.charAt(i);
          if (ch === '"') {
            quoteIndex = i;
            break;
          }
          if (ch === '\n' || ch === '\r') {
            break;
          }
        }
        if (quoteIndex >= 1 && text.charAt(quoteIndex - 1) === '@') {
          const startIndex: number = quoteIndex - 1;
          if (startIndex === 0) {
            candidate = true;
          } else {
            const before: string = text.charAt(startIndex - 1);
            if (before === ' ' || before === '\n' || before === '\r' || before === '\t'
              || before === '\u00A0' || before === '\u3000') {
              candidate = true;
            }
          }
        }
      }
    }
    if (!candidate) {
      if (hasSuggestionState) {
        this.clearSuggestions();
      }
      return;
    }
    const trigger: MobileSuggestionTrigger | undefined = detectMobileSuggestion(text, caret);
    if (trigger === undefined) {
      if (!hasSuggestionState) {
        return;
      }
      this.clearSuggestions();
      return;
    }
    if (!this.suggestionTargetAvailable()) {
      if (hasSuggestionState) {
        this.clearSuggestions();
      }
      return;
    }
    const raw: string = text.substring(trigger.start, trigger.end);
    const identity: string = trigger.trigger + MOBILE_SUGGESTION_SEPARATOR + trigger.start
      + MOBILE_SUGGESTION_SEPARATOR + trigger.end + MOBILE_SUGGESTION_SEPARATOR + trigger.query
      + MOBILE_SUGGESTION_SEPARATOR + raw + MOBILE_SUGGESTION_SEPARATOR + this.sessionInput.version;
    if (this.suggestionDismissed.length > 0 && identity === this.suggestionDismissed) {
      this.clearSuggestions();
      return;
    }
    if (this.suggestionDismissed.length > 0) {
      this.suggestionDismissed = '';
    }
    if (identity === this.suggestionSignature && this.suggestionDraft === this.sessionInput
      && this.suggestionOwnerKey === this.composerKey && this.suggestionOwnerHost === this.composerHost
      && this.suggestionOwnerGeneration === this.connectGeneration
      && this.suggestionDraftVersion === this.sessionInput.version && trigger.trigger === this.suggestionTrigger) {
      return;
    }
    const ticket: number = this.invalidateSuggestionTimer();
    this.suggestionTrigger = trigger.trigger;
    this.suggestionStart = trigger.start;
    this.suggestionEnd = trigger.end;
    this.suggestionQuery = trigger.query;
    this.suggestionRaw = raw;
    this.suggestionOwnerKey = this.composerKey;
    this.suggestionOwnerHost = this.composerHost;
    this.suggestionOwnerGeneration = this.connectGeneration;
    this.suggestionDraft = this.sessionInput;
    this.suggestionDraftVersion = this.sessionInput.version;
    this.suggestionSignature = identity;
    const draft: MobileTextDraft = this.sessionInput;
    const version: number = draft.version;
    const start: number = trigger.start;
    const end: number = trigger.end;
    const query: string = trigger.query;
    const ownerKey: string = this.composerKey;
    const ownerHost: string = this.composerHost;
    const generation: number = this.connectGeneration;
    if (trigger.trigger === '/') {
      // 先同步展示已有命令，再异步加载当前会话实际技能刷新；普通输入与 @ 不查询技能。
      this.showSuggestionItems(this.slashSuggestionItems(query));
      this.requestSlashSuggestions(ticket, query, draft, version, start, end, ownerKey, ownerHost, generation)
        .catch((_err: Object): void => {});
      return;
    }
    // 主机引用查询防抖：新查询立即作废旧列表与旧票号，空闲后再发一次请求。
    this.showSuggestionItems([]);
    this.suggestionTimer = setTimeout((): void => {
      this.suggestionTimer = -1;
      if (ticket !== this.suggestionTicket) {
        return;
      }
      this.requestReferenceSuggestions(ticket, query, draft, version, start, end, ownerKey, ownerHost, generation)
        .catch((_err: Object): void => {});
    }, MOBILE_SUGGESTION_DEBOUNCE_MS);
  }

  private findSuggestionCommand(title: string): CommandCandidate | undefined {
    const items: CommandCandidate[] = this.localCommandItems();
    for (let i: number = 0; i < items.length; i++) {
      if (items[i].name === title) {
        return items[i];
      }
    }
    return undefined;
  }

  /** 选中技能或命令写回草稿，不自动发送；本地命令和技能不会被误当成待执行主机命令。 */
  private pickSuggestion(item: MobileSuggestion): void {
    if (!this.suggestionTargetAvailable() || this.suggestionTrigger.length === 0) {
      this.clearSuggestions();
      return;
    }
    const draft: MobileTextDraft = this.sessionInput;
    if (this.suggestionDraft !== draft || this.suggestionDraftVersion !== draft.version
      || this.suggestionOwnerKey !== this.composerKey || this.suggestionOwnerHost !== this.composerHost
      || this.suggestionOwnerGeneration !== this.connectGeneration) {
      this.clearSuggestions();
      return;
    }
    const text: string = draft.text;
    if (this.suggestionStart < 0 || this.suggestionEnd < this.suggestionStart || this.suggestionEnd > text.length
      || this.suggestionStart > text.length) {
      this.clearSuggestions();
      return;
    }
    if (text.substring(this.suggestionStart, this.suggestionEnd) !== this.suggestionRaw) {
      this.clearSuggestions();
      return;
    }
    const trigger: string = this.suggestionTrigger;
    let insert: string = mobileSuggestionSafeInsert(item.insert);
    if (insert.length === 0) {
      return;
    }
    if (trigger === '/') {
      insert = mobileSuggestionInsertFor('/', insert);
      if (insert.length === 0) {
        return;
      }
    }
    if (trigger === '/' && item.kind === 'command') {
      const command: CommandCandidate | undefined = this.findSuggestionCommand(item.title);
      if (command === undefined) {
        this.notice = localized(getContext(this), $r('app.string.mobile_command_unavailable'));
        this.clearSuggestions();
        return;
      }
      if (!this.localCommand(command.name, command)) {
        const trailing: string = text.substring(this.suggestionEnd);
        if (!command.acceptsInput && trailing.trim().length > 0) {
          this.notice = localized(getContext(this), $r('app.string.mobile_command_no_args'));
          this.clearSuggestions();
          return;
        }
        if (!command.acceptsAttachments && this.hub.snapshot().attachments.length > 0) {
          this.notice = localized(getContext(this), $r('app.string.mobile_command_no_files'));
          this.clearSuggestions();
          return;
        }
      }
    }
    const edit: MobileSuggestionEdit = applyMobileSuggestionEdit(text, this.suggestionStart, this.suggestionEnd, insert);
    if (edit.text === text) {
      return;
    }
    draft.edit(edit.text);
    draft.caret = edit.caret;
    if (trigger === '/' && item.kind === 'command') {
      const chosen: CommandCandidate | undefined = this.findSuggestionCommand(item.title);
      if (chosen !== undefined) {
        if (this.localCommand(chosen.name, chosen)) {
          this.chosenCommands.delete(draft);
        } else {
          this.chosenCommands.set(draft, chosen);
        }
      }
    } else if (trigger === '/' && item.kind === 'skill') {
      this.chosenCommands.delete(draft);
    }
    this.suggestionDismissed = this.suggestionIdentityAt(edit.text, edit.caret, draft.version);
    this.clearSuggestions();
    this.syncEditor();
    if (this.mobileDraftStore !== undefined) {
      this.persistMobileDraft(draft);
    }
    try {
      this.getUIContext().getFocusController().requestFocus(COMPOSER_INPUT_ID_CONVERSATION);
    } catch (_err) {
      // 焦点恢复失败不影响已写回的草稿与光标位置。
    }
  }

  /** 文本开头的 /name 是否为当前会话实际可用技能：发送时不应因命令目录失败把技能误判成错误命令。 */
  private async isAvailableSkillToken(text: string): Promise<boolean> {
    const trimmed: string = text.trim();
    if (trimmed.length <= 1 || !trimmed.startsWith('/')) {
      return false;
    }
    const token: string = this.commandToken(trimmed);
    const name: string = token.startsWith('/') ? token.substring(1) : token;
    if (name.length === 0) {
      return false;
    }
    const skills: SkillRow[] = await this.availableSkills();
    for (let i = 0; i < skills.length; i++) {
      const rawName: string = skills[i].name.startsWith('/') ? skills[i].name.substring(1) : skills[i].name;
      if (rawName.trim() === name) {
        return true;
      }
    }
    return false;
  }

  /** 首页输入框回流：听写中忽略预览回流；用户主动编辑则取消听写并保留其输入与附件。 */
  private editHomeInput(text: string): void {
    if (this.homeDictationActive()) {
      if (text === this.dictationPreview) {
        this.homeDraftEchoPending = false;
        this.homeDraftEchoText = '';
        return;
      }
      this.cancelDictation();
    }
    if (this.homeDraftEchoPending && text === this.homeDraftEchoText) {
      this.homeDraftEchoPending = false;
      this.homeDraftEchoText = '';
      return;
    }
    this.homeDraftEchoPending = false;
    this.homeDraftEchoText = '';
    if (this.homeInput.text !== text) {
      this.homeInput.text = text;
    }
    this.homeInput.markEdited();
    if (this.mobileDraftStore !== undefined) {
      this.persistMobileDraft(this.homeInput);
    }
  }

  private acknowledgeSessionInput(input: MobileTextDraft, version: number, consumedAttachments: boolean = false): void {
    const sentText: string = input.text;
    const sentNeeds: boolean = consumedAttachments || this.activeDraftNeedsAttachments(input);
    const cleared: boolean = input.acknowledge(version);
    if (consumedAttachments === true) {
      input.restoredNeedsAttachments = false;
      input.draftHasAttachments = false;
      input.draftAttachmentKnown = true;
    }
    if (this.mobileDraftStore !== undefined) {
      if (cleared) {
        this.clearMobileDraftRow(input, sentText, sentNeeds);
      } else if (input === this.sessionInput) {
        this.persistMobileDraft(input);
      }
    }
    if (cleared && input === this.sessionInput) {
      this.syncEditor();
    }
  }

  private async sendDraft(): Promise<void> {
    if (this.sessionInput.restoredNeedsAttachments) { return; }
    if (this.dictation !== undefined && this.dictationActive()) {
      return;
    }
    if (this.suggestionSignature.length > 0) {
      this.suggestionDismissed = this.suggestionSignature;
    }
    this.clearSuggestions();
    const input: MobileTextDraft = this.sessionInput;
    const text: string = input.text.trim();
    const version: number = input.version;
    const sendHost: string = this.composerHost;
    const sendGeneration: number = this.connectGeneration;
    const sid: string = this.composerSession;
    const pendingAttachments: PendingAttachment[] = this.hub.snapshot().attachments.slice();
    const hasAttachments: boolean = pendingAttachments.length > 0;
    if (this.snap.subagentReadOnly || (this.snap.subagentParentId && hasAttachments)) {
      return;
    }
    if ((!text && !hasAttachments) || !sid || this.sending || this.attachBusy || this.connectBusy ||
      sid !== this.snap.selectedSessionId || sid !== this.hub.snapshot().selectedSessionId) {
      return;
    }
    if (this.archiveSendBlocked()) {
      this.notice = localized(getContext(this), $r('app.string.mobile_archive_send_blocked'));
      return;
    }
    if (text.startsWith('/')) {
      if (this.snap.subagentParentId || this.hub.snapshot().subagentParentId) {
        this.notice = localized(getContext(this), $r('app.string.mobile_agent_plain'));
        return;
      }
      // 客户端命令不依赖 Host 目录。系统文件选择器会检查 sending，必须在取得发送锁之前分流。
      const local = this.localCommand(this.commandToken(text));
      if (local) {
        if (!this.sheet && this.currentCommandTarget(sid, this.connectGeneration)) {
          this.openLocalCommand(local, text);
        }
        return;
      }
    }
    this.sending = true;
    this.notice = '';
    try {
      if (text.startsWith('/')) {
        const generation: number = this.connectGeneration;
        if (!this.currentCommandTarget(sid, generation)) {
          return;
        }
        // 目录加载失败不能把原本要在本地执行的指令当普通提问发给模型。
        if (this.hub.snapshot().commandsFor !== sid) {
          await this.hub.refreshCommands();
          if (!this.currentCommandTarget(sid, generation) || input !== this.sessionInput || input.version !== version ||
            sendHost !== this.composerHost || sendGeneration !== this.connectGeneration ||
            this.archiveSendBlocked()) {
            return;
          }
          const latest: HubSnapshot = this.hub.snapshot();
          let skillPrompt: boolean = false;
          if (latest.commandsFor !== sid) {
            skillPrompt = await this.isAvailableSkillToken(text);
            if (!this.currentCommandTarget(sid, generation) || input !== this.sessionInput || input.version !== version ||
              sendHost !== this.composerHost || sendGeneration !== this.connectGeneration ||
              this.archiveSendBlocked()) {
              return;
            }
          }
          const settled: HubSnapshot = this.hub.snapshot();
          if ((settled.commandsFor !== sid && !skillPrompt) || settled.attachments.length !== pendingAttachments.length ||
            pendingAttachments.some((item: PendingAttachment, index: number): boolean => settled.attachments[index] !== item)) {
            this.notice = localized(getContext(this), $r('app.string.mobile_command_unavailable'));
            return;
          }
        }
      }
      if (text.length > 0) {
        const command: CommandCandidate | undefined = this.findCommandForText(text);
        const chosen: CommandCandidate | undefined = this.chosenCommands.get(input);
        if (chosen !== undefined && chosen.name === this.commandToken(text) &&
          (command === undefined || command.definitionId !== chosen.definitionId)) {
          this.notice = localized(getContext(this), $r('app.string.mobile_command_unavailable'));
          return;
        }
        if (command !== undefined) {
          const token: string = this.commandToken(text);
          // 第三方作用域可能给官方定义改名，仍按定义处理，不能绕过本地权限和反馈入口。
          const local = this.localCommand(token, command);
          if (local) {
            this.openLocalCommand(local, text);
            return;
          }
          if (text.length > token.length && !command.acceptsInput) {
            this.notice = localized(getContext(this), $r('app.string.mobile_command_no_args'));
            return;
          }
          if (hasAttachments && !command.acceptsAttachments) {
            this.notice = localized(getContext(this), $r('app.string.mobile_command_no_files'));
            return;
          }
          // 与 WebUI 一样只替换第一个分隔符，保留参数内部换行、缩进及尾空格。
          const line: string = text.length > token.length
            ? command.name + ' ' + input.text.trimStart().substring(token.length + 1) : command.name;
          if (sendHost !== this.composerHost ||
            sendGeneration !== this.connectGeneration || sid !== this.composerSession ||
            sid !== this.snap.selectedSessionId || sid !== this.hub.snapshot().selectedSessionId ||
            this.archiveSendBlocked()) {
            return;
          }
          const note: ActionNotice = await this.hub.executeCommand(line, pendingAttachments);
          const err: string = actionError(note, ['command.executed']);
          if (err.length === 0) {
            this.chosenCommands.delete(input);
            this.acknowledgeSessionInput(input, version, hasAttachments);
          } else if (this.sessionInput === input) {
            this.notice = `命令执行失败：${err}`;
          }
          return;
        }
      }
      const attachments: string = pendingAttachments.map((file: PendingAttachment): string => file.receiptId).join('|');
      const copies: string[] = pendingAttachments.map((file: PendingAttachment): string => file.workspaceCopy ?? '');
      const documents: string[] = pendingAttachments.map((file: PendingAttachment): string =>
        this.composerHost.length === 0 && this.activeHostId.length === 0 ? file.workspaceDocument ?? '' : '');
      const promptText: string = this.documentPrompt(text.length > 0 ? text : '请查看附件', copies, documents);
      if (sendHost !== this.composerHost ||
        sendGeneration !== this.connectGeneration || sid !== this.composerSession ||
        sid !== this.snap.selectedSessionId || sid !== this.hub.snapshot().selectedSessionId ||
        this.archiveSendBlocked()) {
        return;
      }
      const ok: boolean = await this.hub.sendPrompt(promptText, this.busySendSteers(), input.promptId(this.hub, attachments));
      if (ok || this.hub.promptWasQueuedOffline()) {
        this.acknowledgeSessionInput(input, version, hasAttachments);
        if (this.composerHost === sendHost && this.locallyStartedSessions && this.locallyStartedSessions.indexOf(sid) < 0) {
          this.locallyStartedSessions.push(sid);
        }
      }
      if (!ok && this.sessionInput === input) {
        this.showSendFailure();
      }
    } catch (err) {
      if (this.sessionInput === input) {
        this.showSendFailure();
      }
    } finally {
      this.sending = false;
    }
  }

  private showSendFailure(): void {
    const error: string = this.hub.snapshot().lastError;
    this.notice = error.length > 0 ? error : localized(getContext(this), $r('app.string.mobile_send_failed'));
  }

  private stillSendingHome(input: MobileHomeDraft, generation: number, id: string): boolean {
    if (this.active && generation === this.connectGeneration && input === this.homeInput &&
      this.activeHostId === this.composerHost && this.hub.snapshot().selectedSessionId === id) {
      return true;
    }
    if (input === this.homeInput) {
      this.notice = localized(getContext(this), $r('app.string.mobile_target_changed'));
    }
    return false;
  }

  private async quickSend(): Promise<void> {
    if ((this.dictation !== undefined && this.dictationActive()) || !this.homeCanSend()) {
      return;
    }
    this.sending = true;
    this.notice = '';
    const input: MobileHomeDraft = this.homeInput;
    try {
      await this.submitHome(input, this.connectGeneration);
    } catch (err) {
      if (this.homeInput === input) {
        this.showSendFailure();
      }
    } finally {
      this.sending = false;
    }
  }

  private async submitHome(input: MobileHomeDraft, generation: number): Promise<void> {
    const version: number = input.version;
    const text: string = input.text.trim();
    const files: PickedFile[] = input.files.slice();
    const requestId: string = input.promptId(this.hub);
    const preset: string = this.newPermissionPreset;
    // 已有会话的选择不能替代首页显示的 Host 默认值。
    const preferred = this.snap.defaultSelection;
    const provider: string = this.optimisticDefaultActive ? this.optimisticDefaultProvider : preferred?.provider ?? this.currentModelProvider;
    const model: string = this.optimisticDefaultActive ? this.optimisticDefaultModelId : preferred?.modelId ?? this.currentModelId;
    const effort: string = this.optimisticDefaultActive ? this.optimisticDefaultEffort : preferred?.effort ?? this.currentModelEffort;
    const initial: string = this.hub.snapshot().selectedSessionId;
    const workspace: string = this.selectedWorkspacePath;
    const goal: string = input.goal.trim();
    const plan: boolean = input.plan;
    const goalRounds: number = input.goalRounds;
    // 仅在首条消息之前为本次新会话选定 Agent 预设，空串沿用 Host 默认。
    const agentPreset: string = input.agentPreset;
    // 同一份草稿重试沿用原会话和幂等键。仅在已有配置不再匹配或预设不一致时重建。
    let id: string = input.retrySession;
    if (!id || id !== initial || input.workspace !== workspace ||
      input.appliedPlan && !plan || input.appliedPreset !== '' && input.appliedPreset !== preset ||
      input.createdAgentPreset !== agentPreset) {
      if (!await this.prepareWorkspaceForNewSession() || !this.stillSendingHome(input, generation, initial)) {
        return;
      }
      const created: string | undefined = agentPreset.length > 0
        ? await this.hub.createSession(agentPreset)
        : await this.hub.createSession();
      if (!created) {
        if (this.homeInput === input) {
          this.showSendFailure();
        }
        return;
      }
      id = created;
      if (!this.stillSendingHome(input, generation, id)) {
        return;
      }
      input.retrySession = id;
      input.workspace = workspace;
      input.appliedPlan = false;
      input.appliedPreset = '';
      input.createdAgentPreset = agentPreset;
    }
    if (provider && model) {
      const modelNote: ActionNotice = await this.hub.selectSessionModel(provider, model, effort);
      if (!this.stillSendingHome(input, generation, id)) {
        return;
      }
      const modelError: string = actionError(modelNote, ['model.selected']);
      if (modelError.length > 0) {
        this.notice = modelError;
        return;
      }
    }
    if (preset && input.appliedPreset !== preset) {
      const pNote: ActionNotice = await this.hub.setSessionPermission(preset);
      if (!this.stillSendingHome(input, generation, id)) {
        return;
      }
      const pErr: string = actionError(pNote, ['permission.session.set']);
      if (pErr.length > 0) {
        this.notice = `设置新会话权限失败：${pErr}`;
        return;
      }
      input.appliedPreset = preset;
      this.optimisticSessionPermissionPreset = preset;
      this.optimisticSessionPermissionActive = true;
    }
    // 回执只供本次提交使用。任一上传失败后仍保留完整文件，重试重新上传，避免引用过期回执。
    const receipts: PendingAttachment[] = [];
    for (let i = 0; i < files.length; i++) {
      const file: PickedFile = files[i];
      const outcome: AttachOutcome = await this.hub.attachLocalFile(file.name, file.base64,
        file.bytes, file.mediaType, receipts);
      if (!this.stillSendingHome(input, generation, id)) {
        return;
      }
      if (!outcome.ok) {
        this.notice = `附件「${file.name}」添加失败：${outcome.reason}`;
        return;
      }
    }
    if (plan && !input.appliedPlan) {
      const planNote: ActionNotice = await this.hub.executeCommand('/plan');
      if (!this.stillSendingHome(input, generation, id)) {
        return;
      }
      const planErr: string = actionError(planNote, ['command.executed']);
      if (planErr.length > 0) {
        this.notice = `开启计划模式失败：${planErr}`;
        return;
      }
      input.appliedPlan = true;
    }
    let body: string = text;
    if (goal.length > 0) {
      if (text.length === 0) {
        body = goal;
      } else if (text !== goal) {
        const prefix: string = localized(getContext(this), $r('app.string.mobile_goal_prefix'));
        body = `${text}\n\n${prefix}${goal}`;
      }
    }
    const promptText: string = this.documentPrompt(body.length > 0 ? body : '请查看附件',
      files.map((file: PickedFile): string => file.workspaceCopy && file.workspaceRoot === this.importRoot(true)
        ? file.workspaceCopy : ''));
    const ok: boolean = await this.hub.sendPreparedPrompt(id, promptText, receipts, requestId);
    if (!ok) {
      if (this.homeInput === input) {
        this.showSendFailure();
      }
      return;
    }
    if (this.homeInput === input && this.locallyStartedSessions && this.locallyStartedSessions.indexOf(id) < 0) {
      this.locallyStartedSessions.push(id);
    }
    const sentHomeText: string = input.text;
    const sentHomeNeeds: boolean = this.activeDraftNeedsAttachments(input);
    const homeCleared: boolean = input.acknowledge(version);
    input.files = input.files.filter((file: PickedFile): boolean => files.indexOf(file) < 0);
    input.restoredNeedsAttachments = false;
    if (this.mobileDraftStore !== undefined) {
      if (homeCleared) {
        this.clearMobileDraftRow(input, sentHomeText, sentHomeNeeds);
      } else if (input === this.homeInput) {
        this.persistMobileDraft(input);
      }
    }
    input.clearPromptKey();
    input.retrySession = '';
    input.agentPreset = '';
    input.createdAgentPreset = '';
    if (plan) {
      input.plan = false;
    }
    if (input !== this.homeInput || generation !== this.connectGeneration) {
      return;
    }
    // goals/create 会直接唤醒空闲 Agent。消息确认后才启动目标，失败也不能重发已接收的首条消息。
    let goalFailed: boolean = false;
    if (goal && this.stillSendingHome(input, generation, id)) {
      try {
        const note: ActionNotice = await this.hub.createGoal(goal, goalRounds);
        goalFailed = actionError(note, ['goal.created']).length > 0;
      } catch (err) {
        goalFailed = true;
      }
      if (!goalFailed && input.goal.trim() === goal && input.goalRounds === goalRounds) {
        input.goal = '';
        input.goalRounds = 0;
      }
      if (input !== this.homeInput || generation !== this.connectGeneration) {
        return;
      }
    }
    if (this.newPermissionPreset === preset) {
      this.newPermissionPreset = '';
    }
    if (this.hub.snapshot().selectedSessionId === id && this.tab === TAB_HOME && !this.detailOpen) {
      this.flushSnapshotNow();
      this.beginDetailOpen(false);
      if (goalFailed) {
        this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_goal_unapplied') });
      }
    }
  }

  private async stopTurn(): Promise<void> {
    await this.hub.cancelTurn();
  }

  private async decidePending(item: PendingItem, allow: boolean): Promise<void> {
    const ticket: number | undefined = item.approvalTicket;
    if (item.kind !== PendingKind.APPROVAL || ticket === undefined || this.pendingApprovalTicket >= 0 ||
      !this.detailOpen || this.composerHost !== this.activeHostId || (item.sessionId && item.sessionId !== this.composerSession) ||
      (this.snap.archivedSessionIds ?? []).includes(this.composerSession) ||
      (this.hub.snapshot().archivedSessionIds ?? []).includes(this.composerSession) ||
      (this.snap.archivedSessionIds ?? []).includes(this.snap.subagentParentId ?? '') ||
      (this.hub.snapshot().archivedSessionIds ?? []).includes(this.hub.snapshot().subagentParentId ?? '')) {
      return;
    }
    const generation: number = this.connectGeneration;
    const scope: string = this.composerKey;
    this.pendingApprovalTicket = ticket;
    let ok: boolean = false;
    try {
      ok = await this.hub.decideApproval(item.id, allow, false, ticket);
    } catch (err) {
      ok = false;
    } finally {
      if (this.pendingApprovalTicket === ticket) {
        this.pendingApprovalTicket = -1;
      }
      if (!ok && this.detailOpen && scope === this.composerKey && generation === this.connectGeneration &&
        this.hub.snapshot().pending.some((row: PendingItem): boolean => row.approvalTicket === ticket && row.id === item.id)) {
        this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_approval_failed') });
      }
    }
  }

  // ───────────────────────── 会话内 DSH 原生能力 ─────────────────────────

  /**
   * 记录开层手势边界（按下时刻与屏幕落点）。仅当开层动作紧跟一次真实页面触摸时布防：
   * 紧随其后的连续双击第二击若仍在保护窗口内且落在同一落点会被精准拦截；
   * 其余位置与时机的点击不受整块面板锁定，新面板立即可操作。
   */
  private armSheetTouchGuard(): void {
    const now: number = Date.now();
    const pressAge: number = now - this.shellTouchDownAt;
    const fresh: boolean = this.shellTouchDownAt > 0
      && pressAge >= 0 && pressAge <= SHEET_GUARD_PRESS_MAX_MS
      && this.shellTouchX >= 0 && this.shellTouchY >= 0;
    this.featureSheetShownAt = now;
    this.sheetGuardArmed = fresh;
    this.sheetGuardX = fresh ? this.shellTouchX : -1;
    this.sheetGuardY = fresh ? this.shellTouchY : -1;
  }

  private clearSheetTouchGuard(): void {
    this.sheetGuardArmed = false;
    this.sheetGuardX = -1;
    this.sheetGuardY = -1;
    this.featureSheetShownAt = 0;
  }

  /** 判定一次按下是否属于刚开层手势的连续第二击（按下时刻窗口 + 落点距离）；判定后保护即失效。 */
  private isSheetGuardTap(x: number, y: number, at: number): boolean {
    if (!this.sheetGuardArmed) {
      return false;
    }
    this.sheetGuardArmed = false;
    const elapsed: number = at - this.featureSheetShownAt;
    if (elapsed < 0 || elapsed > SHEET_GUARD_WINDOW_MS) {
      return false;
    }
    const dx: number = x - this.sheetGuardX;
    const dy: number = y - this.sheetGuardY;
    return dx * dx + dy * dy <= SHEET_GUARD_RADIUS_VP * SHEET_GUARD_RADIUS_VP;
  }

  /** 只观察触摸命中测试，不在列表滚动期间逐帧接收 Move。 */
  private observeSheetTrigger(event: TouchEvent): HitTestMode {
    const touch: TouchObject | undefined = event.changedTouches[0] ?? event.touches[0];
    if (event.type === TouchType.Down && touch !== undefined) {
      this.shellTouchX = touch.screenX;
      this.shellTouchY = touch.screenY;
      this.shellTouchDownAt = Date.now();
    }
    return HitTestMode.Default;
  }

  private judgeSheetTouch(event: TouchEvent): HitTestMode {
    const touch: TouchObject | undefined = event.changedTouches[0] ?? event.touches[0];
    if (event.type === TouchType.Down && touch !== undefined
      && this.isSheetGuardTap(touch.screenX, touch.screenY, Date.now())) {
      return HitTestMode.BLOCK_DESCENDANTS;
    }
    return HitTestMode.Default;
  }

  private showSheet(name: string): void {
    if (typeof this.clearSuggestions === 'function') {
      this.clearSuggestions();
    }
    if (name === 'settings' && this.settingsTab.length === 0) {
      this.settingsTab = 'theme';
    }
    if (this.featureSheetVisible) {
      if (this.sheet === 'historyImage' && name !== 'historyImage') {
        this.releaseHistoryImage();
      }
      if (name !== 'model') {
        this.stopEffortStarTimer();
      }
      this.sheet = name;
      if (name === 'model' || name === 'permission') {
        this.beginImeUnderlayHold();
      }
      return;
    }
    // 不等待上一个面板的弹簧动画完全结束。
    this.sheetDismissing = false;
    if (name === 'model' || name === 'permission') {
      this.beginImeUnderlayHold();
    }
    this.sheet = name;
    this.armSheetTouchGuard();
    this.featureSheetVisible = true;
    this.syncPendingSheet();
  }

  /**
   * 交互式关闭（下滑/侧滑/点遮罩/返回键）开始收起时标记收起中。
   *
   * 不挂 onWillDismiss：声明它后必须调用 action.dismiss()，系统会丢弃当前拖拽位移、
   * 从完全展开位置重新播放关闭动画，表现为浮窗先向上弹一下再向下关闭。
   * onWillDisappear 统一处理手势、返回键及显式关闭。单向绑定避免旧面板退场结束时反写新面板可见性。
   */
  private onFeatureSheetWillDisappear(): void {
    this.closingSheetCount++;
    this.sheetDismissing = true;
    this.featureSheetVisible = false;
    this.clearComposerFocusTimer();
    if (this.sheet.length > 0) {
      this.resetSheetState();
    }
    if (this.imeUnderlayHeight > 0 && !this.keyboardOpen) {
      this.restoreComposerFocus(true);
    }
  }

  private onFeatureSheetDisappear(): void {
    this.closingSheetCount = Math.max(0, this.closingSheetCount - 1);
    if (this.featureSheetVisible || !this.sheetDismissing) {
      return;
    }
    if (this.closingSheetCount > 0) {
      // 两轮退场重叠时，系统移除旧焦点域可能再次隐藏刚唤起的键盘。
      // 仅在这种情况下等焦点域交接，再校验一次；不阻塞点击或打开新面板。
      if (this.imeUnderlayHeight > 0) {
        this.clearComposerFocusTimer();
        const token: number = this.composerFocusToken;
        this.composerFocusTimer = setTimeout((): void => {
          this.composerFocusTimer = -1;
          if (token === this.composerFocusToken && this.sheetDismissing && !this.featureSheetVisible
            && this.imeUnderlayHeight > 0 && !this.keyboardOpen) {
            this.restoreComposerFocus(true);
          }
        }, 48);
      }
      return;
    }
    this.clearComposerFocusTimer();
    this.sheetDismissing = false;
    this.restoreComposerFocus();
    if (this.historyImageDraftInserted) {
      this.historyImageDraftInserted = false;
      this.scheduleConversationEditorMeasure();
    }
    this.onImeUnderlaySheetClosed();
    this.syncPendingSheet();
  }

  private closeSheet(): void {
    if (this.featureSheetVisible) {
      this.sheetDismissing = true;
    }
    this.featureSheetVisible = false;
    this.resetSheetState();
  }

  private resetSheetState(): void {
    this.invalidateNewSessionConfirm();
    if (typeof this.clearSuggestions === 'function') {
      this.clearSuggestions();
    }
    this.releaseHistoryImage();
    if (this.sheet === 'backgroundJobs') { this.hub.closeJobOutput(); }
    this.actionItem = undefined;
    this.actionHost = -1;
    this.actionTicket++;
    this.exportSessionId = '';
    this.exportTyped = false;
    this.exportZip = false;
    this.exportDraft = undefined;
    this.usageDetail = undefined;
    this.planPreviewTicket++;
    this.planPreviewOwner = '';
    this.planPreviewGeneration = -1;
    this.planPreviewHost = '';
    this.planPreviewHostRevision = -1;
    this.planPreviewSession = '';
    this.planPreviewTitle = '';
    this.planPreviewMarkdown = '';
    // 改动审阅只清理自身票据与上下文，不触碰其它浮层状态。
    this.changeReviewTicket++;
    this.changeReviewSummary = undefined;
    this.changeReviewIndex = 0;
    this.changeReviewSeq = 0;
    this.changeReviewTurn = 0;
    this.changeReviewOwner = '';
    this.changeReviewGeneration = -1;
    this.changeReviewHost = '';
    this.changeReviewHostRevision = -1;
    this.changeReviewSession = '';
    // 压缩摘要只清理自身票据与上下文，不触碰其它浮层状态。
    this.compactPreviewTicket++;
    this.compactPreviewId = '';
    this.compactPreviewSeq = -1;
    this.compactPreviewOwner = '';
    this.compactPreviewGeneration = -1;
    this.compactPreviewHost = '';
    this.compactPreviewHostRevision = -1;
    this.compactPreviewSession = '';
    this.feedbackTicket++;
    this.selectedFeedback = undefined;
    this.feedbackSession = '';
    this.feedbackDraft = undefined;
    this.feedbackDraftVersion = -1;
    this.turnPanelOwner = '';
    this.turnPanelGeneration = -1;
    if (this.sheet === 'files') {
      this.filesOwner = '';
      this.filesGeneration = -1;
      this.fileLinkLine = 0;
      this.hub.closeFilePreview();
    }
    this.goalRequest++;
    this.goalSession = '';
    this.sessionGoalBusy = false;
    this.clearSheetTouchGuard();
    this.closeAccountWeb();
    this.accountWebPresent = false;
    setAccountBrowserLogin(false);
    this.stopOssPairPoll();
    if (this.floatingPollTimer >= 0) {
      clearInterval(this.floatingPollTimer);
      this.floatingPollTimer = -1;
    }
    if (this.composerRevealTimer >= 0) {
      clearInterval(this.composerRevealTimer);
      this.composerRevealTimer = -1;
    }
    this.composerRevealStep = 0;
    this.sheet = '';
    this.newSessionPage = '';
    this.agentPresetDraft = undefined;
    this.agentPresetHost = '';
    this.agentPresetGeneration = -1;
    this.resetNewSessionBottomFlip();
    this.resetModelFlowBottomFlip();
    if (this.settingsTab === 'presets') {
      this.clearPresetPreview();
    }
    this.settingsTab = '';
    this.modelsPage = '';
    this.modelFromSettings = false;
    this.generalPage = '';
    this.generalItemKey = '';
    this.generalItemDraft = '';
    this.generalItemSwitch = false;
    this.generalRefreshing = false;
    this.diagnosticsPage = '';
    this.clearModelPickSubpage();
    this.clearPermissionSheetState();
  }

  /** 浮层/半模态材质：档位交给系统决定，仅用低透明度底色让抽屉略实心一点。 */
  private sheetSystemMaterial(): uiMaterial.ImmersiveMaterial | undefined {
    if (!this.sheetMaterialBuilt || this.sheetMaterialDark !== this.nativeDark) {
      this.sheetMaterialBuilt = true;
      this.sheetMaterialDark = this.nativeDark;
      this.sheetMaterial = adaptiveMaterial(false, Light.GLASS_SHADE);
    }
    return this.sheetMaterial;
  }

  /** 关于浮层：与其他原生浮窗一致的固定高度底部半模态（不设 detents，不可拖动拉大），边距沿用内容 16vp。 */
  private aboutSheetOptions(): SheetOptions {
    return {
      preferType: SheetType.BOTTOM,
      height: 600,
      dragBar: false,
      showClose: false,
      systemMaterial: this.sheetSystemMaterial(),
      onDisappear: (): void => { this.onAboutDisappear(); }
    };
  }

  /** 当前运行的 dsh 核心版本：core 目录名（与 Web 壳关于页同口径）。 */
  /** 设置页最后一项 → 专门的关于浮层；关闭后留在设置页。 */
  private openAboutFromSettings(): void {
    this.closeSheet();
    this.aboutOpen = true;
    this.syncPendingSheet();
  }

  private openFeedbackFromSettings(): void {
    this.closeSheet();
    setTimeout((): void => { this.onOpenFeedback(); }, 120);
  }

  private openRecoveryFromHarmony(): void {
    this.closeSheet();
    setTimeout((): void => { this.onOpenRecovery(); }, 120);
  }

  private closeAbout(): void {
    this.aboutOpen = false;
  }

  private onAboutDisappear(): void {
    this.aboutOpen = false;
    this.syncPendingSheet();
  }

  private openAboutLink(url: string): void {
    const target: string = url.trim();
    if (!isOpenableUrl(target)) {
      return;
    }
    this.getUIContext().showAlertDialog({
      title: '打开外部浏览器？',
      message: target,
      autoCancel: true,
      systemMaterial: dialogMaterial(),
      primaryButton: {
        value: '取消',
        action: (): void => {
        }
      },
      secondaryButton: {
        value: '打开',
        action: (): void => {
          openExternalUrl(target).then((ok: boolean): void => {
            if (!ok) {
              this.notice = '无法打开外部浏览器，请确认已安装浏览器';
            }
          }).catch((_err: Object): void => {
          });
        }
      }
    });
  }

  private sheetHasHeader(): boolean {
    // 所有原生浮层统一使用顶部标题 + 副标题 + 关闭按钮，避免不同面板头部样式不一致。
    return this.sheet.length > 0;
  }

  private sheetTitle(): string {
    if (this.sheet === 'model') {
      return this.modelFromSettings ? '选择默认模型' : '选择模型';
    }
    if (this.sheet === 'permission') {
      if (this.permissionTarget === 'default') {
        return '默认会话权限';
      }
      return '会话权限';
    }
    if (this.sheet === 'modelsettings') {
      if (this.modelsPage === 'models') {
        return '可用模型';
      }
      if (this.modelsPage === 'add') {
        return '添加模型';
      }
      if (this.modelsPage === 'providers') {
        return '第三方模型提供商';
      }
      if (this.modelsPage === 'credentials') {
        return '自定义模型 API';
      }
      return '模型设置';
    }
    if (this.sheet === 'plugins') {
      return '插件';
    }
    if (this.sheet === 'pairing') {
      return '新增主机';
    }
    if (this.sheet === 'devicecontrol') {
      return '设备控制';
    }
    if (this.sheet === 'harmony') {
      return '鸿蒙特性';
    }
    if (this.sheet === 'addmodel') {
      return '添加模型提供方';
    }
    if (this.sheet === 'workspaceSessions') {
      return this.openedGroupLabel();
    }
    if (this.sheet === 'workspace') {
      return '工作空间';
    }
    if (this.sheet === 'commands') {
      return '斜杠命令';
    }
    if (this.sheet === 'composer') {
      return '添加';
    }
    if (this.sheet === 'goal' || this.sheet === 'sessionGoal') {
      return '设置目标';
    }
    if (this.sheet === 'capture') {
      return localized(getContext(this), $r('app.string.mobile_add_scan'));
    }
    if (this.sheet === 'terminal') {
      return localized(getContext(this), $r('app.string.mobile_add_terminal'));
    }
    if (this.sheet === 'messageSearch') {
      return localized(getContext(this), $r('app.string.mobile_message_search_title'));
    }
    if (this.sheet === 'sessionActions') {
      return localized(getContext(this), $r('app.string.mobile_session_menu'));
    }
    if (this.sheet === 'sessionExport') {
      return localized(getContext(this), $r('app.string.mobile_export_title'));
    }
    if (this.sheet === 'backgroundJobs') {
      return localized(getContext(this), this.snap.jobOutput ? $r('app.string.mobile_jobs_output') : $r('app.string.mobile_jobs_title'));
    }
    if (this.sheet === 'turnQueue') {
      return localized(getContext(this), $r('app.string.mobile_queue_title'));
    }
    if (this.sheet === 'turnTodos') {
      return localized(getContext(this), $r('app.string.mobile_task_title'));
    }
    if (this.sheet === 'agentRoster') {
      return localized(getContext(this), $r('app.string.mobile_agent_title'));
    }
    if (this.sheet === 'sessionFeedback') {
      return localized(getContext(this), $r('app.string.mobile_session_feedback_title'));
    }
    if (this.sheet === 'replyFeedback') {
      return localized(getContext(this), $r('app.string.mobile_feedback_title'));
    }
    if (this.sheet === 'replyUsage') {
      return localized(getContext(this), $r('app.string.mobile_usage_title'));
    }
    if (this.sheet === 'planPreview') {
      return localized(getContext(this), $r('app.string.mobile_plan_entry_title'));
    }
    if (this.sheet === 'changeReview') {
      return this.changeReviewSummary !== undefined && this.changeReviewSummary.toolOnly === true
        ? '工具改动记录' : '本轮改动';
    }
    if (this.sheet === 'compactPreview') {
      return localized(getContext(this), $r('app.string.mobile_compact_entry_title'));
    }
    if (this.sheet === 'historyImage') {
      return localized(getContext(this), $r('app.string.mobile_history_image_title'));
    }
    if (this.sheet === 'files') {
      return this.snap.filePreview?.name || '工作区文件';
    }
    if (this.sheet === 'settings') {
      return this.settingsPageTitle();
    }
    if (this.sheet === 'new') {
      if (this.newSessionPage === 'workspace') {
        return '工作空间';
      }
      if (this.newSessionPage === 'model') {
        return '选择模型';
      }
      if (this.newSessionPage === 'preset') {
        return localized(getContext(this), $r('app.string.mobile_agent_preset_title'));
      }
      if (this.newSessionPage === 'permission') {
        return '会话权限';
      }
      return '新建会话';
    }
    if (this.sheet === 'agentPreset') {
      return localized(getContext(this), $r('app.string.mobile_agent_preset_title'));
    }
    if (this.sheet === 'account') {
      return this.accountWebVisible() ? '登录 DeepSeek' : '账号管理';
    }
    return '';
  }

  private sheetSubtitle(): string {
    if (this.sheet === 'model') {
      if (this.modelFromSettings) {
        return '选择新会话默认使用的模型与思考强度';
      }
      return this.modelTarget === 'default'
        ? '切换当前使用的模型与推理强度'
        : '选择当前会话使用的模型与推理强度';
    }
    if (this.sheet === 'permission') {
      if (this.permissionTarget === 'default') {
        return '选择新会话默认使用的权限模式';
      }
      return this.permissionTarget === 'session'
        ? '选择当前会话的权限模式'
        : '选择当前新会话的权限模式';
    }
    if (this.sheet === 'modelsettings') {
      if (this.modelsPage === 'models') {
        return '点选模型可调整思考强度或设为默认';
      }
      if (this.modelsPage === 'add') {
        return '选择第三方模型提供商或自定义模型 API';
      }
      if (this.modelsPage === 'providers') {
        return '接入中转站或自部署服务，配置端点与模型';
      }
      if (this.modelsPage === 'credentials') {
        return '填写 API Key 或管理 Host 凭据引用';
      }
      return '默认模型与可用模型';
    }
    if (this.sheet === 'plugins') {
      return '查看已安装插件的启用状态与运行阶段';
    }
    if (this.sheet === 'pairing') {
      if (this.pairingPage === 'scan') {
        return '扫描其他设备「被远程连接」的二维码';
      }
      if (this.pairingPage === 'link') {
        return '粘贴配对链接并填写启动令牌';
      }
      if (this.pairingPage === 'local') {
        return '让其他设备扫描二维码或输入配对码连接本机';
      }
      return '选择一种方式连接其他设备或本机';
    }
    if (this.sheet === 'devicecontrol') {
      if (this.devicePage === 'headset') {
        return '耳机按键听写与自动播报';
      }
      if (this.devicePage === 'wireless') {
        return '通过无线调试授权操作本机';
      }
      return '选择耳机语音或无线调试';
    }
    if (this.sheet === 'harmony') {
      if (this.harmonyPage === 'cloud') {
        return '华为账号云同步、上传/拉取与云备份';
      }
      if (this.harmonyPage === 'floating') {
        return '悬浮球开关、外观与运行状态';
      }
      if (this.harmonyPage === 'privacy') {
        return '后台运行与会话隐私保护';
      }
      return '云同步、悬浮球、恢复模式与后台隐私';
    }
    if (this.sheet === 'addmodel') {
      return '新增自定义模型 API 与模型';
    }
    if (this.sheet === 'workspaceSessions') {
      return `${this.openedGroupSessions().length} 个会话`;
    }
    if (this.sheet === 'workspace') {
      return '选择或创建 Agent 工作目录';
    }
    if (this.sheet === 'commands') {
      return '点选后填入输入框，补充参数后发送执行';
    }
    if (this.sheet === 'composer') {
      return '为下一条任务添加内容或会话指令';
    }
    if (this.sheet === 'goal' || this.sheet === 'sessionGoal') {
      return this.sheet === 'sessionGoal' ? localized(getContext(this), $r('app.string.mobile_add_goal_current')) : '设定新会话要持续推进的长期目标';
    }
    if (this.sheet === 'capture') {
      return localized(getContext(this), $r('app.string.mobile_capture_hint'));
    }
    if (this.sheet === 'terminal') {
      return localized(getContext(this), $r('app.string.mobile_terminal_scope'));
    }
    if (this.sheet === 'messageSearch') {
      return this.activeHostLabel();
    }
    if (this.sheet === 'sessionActions') {
      return this.activeHostLabel() + ' · ' + sessionCwdLabel(this.actionItem?.cwd ?? '');
    }
    if (this.sheet === 'sessionExport') {
      return this.activeHostLabel() + ' · ' + localized(getContext(this), $r('app.string.mobile_export_subtitle'));
    }
    if (this.sheet === 'backgroundJobs') {
      return this.snap.jobs.length ? jobCountLabel(this.snap.jobs) : localized(getContext(this), $r('app.string.mobile_jobs_hint'));
    }
    if (this.sheet === 'turnQueue') {
      return localized(getContext(this), $r('app.string.mobile_queue_hint'));
    }
    if (this.sheet === 'turnTodos') {
      return todoSummary(this.snap.todos);
    }
    if (this.sheet === 'agentRoster') {
      return this.snap.selectedTitle;
    }
    if (this.sheet === 'sessionFeedback') {
      return localized(getContext(this), $r('app.string.mobile_session_feedback_desc'));
    }
    if (this.sheet === 'replyFeedback') {
      return localized(getContext(this), $r('app.string.mobile_feedback_desc'));
    }
    if (this.sheet === 'replyUsage') {
      return localized(getContext(this), $r('app.string.mobile_usage_desc'));
    }
    if (this.sheet === 'planPreview') {
      return localized(getContext(this), $r('app.string.mobile_plan_entry_subtitle'));
    }
    if (this.sheet === 'changeReview') {
      return this.changeReviewSubtitle();
    }
    if (this.sheet === 'compactPreview') {
      return localized(getContext(this), $r('app.string.mobile_compact_entry_subtitle'));
    }
    if (this.sheet === 'historyImage') {
      return localized(getContext(this), $r('app.string.mobile_history_image_subtitle'));
    }
    if (this.sheet === 'files') {
      return this.activeHostLabel() + ' · ' + this.workspaceLabelOfSelected();
    }
    if (this.sheet === 'settings') {
      return this.settingsPageSubtitle();
    }
    if (this.sheet === 'new') {
      if (this.newSessionPage === 'workspace') {
        return '选择新会话的工作目录';
      }
      if (this.newSessionPage === 'model') {
        return '选择新会话使用的模型';
      }
      if (this.newSessionPage === 'preset') {
        return localized(getContext(this), $r('app.string.mobile_agent_preset_subtitle'));
      }
      if (this.newSessionPage === 'permission') {
        return '选择当前新会话的权限模式';
      }
      return '工作空间、模型与会话权限';
    }
    if (this.sheet === 'agentPreset') {
      return localized(getContext(this), $r('app.string.mobile_agent_preset_subtitle'));
    }
    if (this.sheet === 'account') {
      if (this.accountWebVisible()) {
        return '完成授权后自动返回账号管理';
      }
      return this.account.signedIn ? 'DeepSeek 账号、余额与登录状态' : 'DeepSeek 账号';
    }
    return '';
  }

  private settingsPageTitle(): string {
    if (this.settingsTab === 'theme' || this.settingsTab === 'appearance') {
      return '主题';
    }
    if (this.settingsTab === 'style') {
      return '界面风格';
    }
    if (this.settingsTab === 'general') {
      if (this.generalItemKey.length > 0) {
        const item: SettingItem | undefined = this.findSettingItem(this.generalItemKey);
        if (item !== undefined) {
          return generalItemLabel(item);
        }
      }
      return this.generalPageTitle();
    }
    if (this.settingsTab === 'permissions') {
      return '默认会话权限';
    }
    if (this.settingsTab === 'models') {
      return '模型设置';
    }
    if (this.settingsTab === 'credentials') {
      return '凭据';
    }
    if (this.settingsTab === 'plugins') {
      return '插件';
    }
    if (this.settingsTab === 'skills') {
      return '技能';
    }
    if (this.settingsTab === 'presets') {
      return 'Agent 预设';
    }
    if (this.settingsTab === 'usage') {
      return '用量统计';
    }
    if (this.settingsTab === 'diagnostics') {
      if (this.diagnosticsPage === 'status') {
        return '连接状态';
      }
      if (this.diagnosticsPage === 'events') {
        return '未识别事件';
      }
      if (this.diagnosticsPage === 'logs') {
        return '运行日志';
      }
    }
    return '诊断与日志';
  }

  private settingsPageSubtitle(): string {
    if (this.settingsTab === 'theme' || this.settingsTab === 'appearance') {
      return '选择浅色、深色或跟随系统';
    }
    if (this.settingsTab === 'style') {
      return '选择鸿蒙原生或官方 DSH 界面';
    }
    if (this.settingsTab === 'general') {
      if (this.generalItemKey.length > 0) {
        return generalGroupLabel(this.generalPage);
      }
      return this.generalPageSubtitle();
    }
    if (this.settingsTab === 'permissions') {
      return '新会话默认权限与当前会话权限';
    }
    if (this.settingsTab === 'models') {
      return '默认模型、自定义模型提供方与模型目录';
    }
    if (this.settingsTab === 'credentials') {
      return '查看、修改或清除 Host 凭据引用';
    }
    if (this.settingsTab === 'plugins') {
      return '查看已安装插件的启用状态与运行阶段';
    }
    if (this.settingsTab === 'skills') {
      return '当前 Host 可用的技能清单';
    }
    if (this.settingsTab === 'presets') {
      return '查看预设内容，选择新会话的默认模式';
    }
    if (this.settingsTab === 'usage') {
      return '当前会话的轮次、步骤与 Token 用量';
    }
    if (this.settingsTab === 'diagnostics') {
      if (this.diagnosticsPage === 'status') {
        return 'Host 连接阶段、地址与最近错误';
      }
      if (this.diagnosticsPage === 'events') {
        return 'Host 未识别的事件类型';
      }
      if (this.diagnosticsPage === 'logs') {
        return 'Host 最近记录与诊断结果';
      }
    }
    return '连接状态、未识别事件与运行日志';
  }

  /** 浮层头部是否需要返回按钮：所有子页面统一把返回收到标题栏左侧。 */
  private sheetCanGoBack(): boolean {
    if (this.sheet === 'backgroundJobs' && this.snap.jobOutput !== undefined) { return true; }
    if (this.sheet === 'files' && this.snap.filePreview !== undefined) {
      return true;
    }
    if (this.sheet === 'addmodel' || this.accountWebVisible()) {
      return true;
    }
    if (this.sheet === 'new' && this.newSessionPage.length > 0) {
      return true;
    }
    if (this.sheet === 'modelsettings' && this.modelsPage.length > 0) {
      return true;
    }
    if (this.sheet === 'settings' && this.settingsTab === 'diagnostics' && this.diagnosticsPage.length > 0) {
      return true;
    }
    if (this.sheet === 'settings' && this.settingsTab === 'general' && this.generalItemKey.length > 0) {
      return true;
    }
    if (this.sheet === 'model' && (this.modelPickShowList || this.modelFromSettings)) {
      return true;
    }
    if (this.sheet === 'permission' && this.permissionConfirmOpen) {
      return true;
    }
    if (this.sheet === 'pairing' && this.pairingPage.length > 0) {
      return true;
    }
    if (this.sheet === 'devicecontrol' && this.devicePage.length > 0) {
      return true;
    }
    return this.sheet === 'harmony' && this.harmonyPage.length > 0;
  }

  private sheetGoBack(): void {
    if (this.sheet === 'backgroundJobs' && this.snap.jobOutput !== undefined) {
      this.hub.closeJobOutput();
      return;
    }
    if (this.sheet === 'files' && this.snap.filePreview !== undefined) {
      this.hub.closeFilePreview();
      return;
    }
    if (this.accountWebVisible()) {
      this.closeAccountWeb();
      return;
    }
    if (this.sheet === 'new' && this.newSessionPage.length > 0) {
      this.backNewSessionPage();
      return;
    }
    if (this.sheet === 'addmodel') {
      this.sheet = 'modelsettings';
      return;
    }
    if (this.sheet === 'modelsettings' && (this.modelsPage === 'providers' || this.modelsPage === 'credentials')) {
      this.modelsPage = 'add';
      return;
    }
    if (this.sheet === 'modelsettings' && this.modelsPage.length > 0) {
      this.modelsPage = '';
      return;
    }
    if (this.sheet === 'settings' && this.settingsTab === 'diagnostics' && this.diagnosticsPage.length > 0) {
      this.diagnosticsPage = '';
      return;
    }
    if (this.sheet === 'settings' && this.settingsTab === 'general' && this.generalItemKey.length > 0) {
      this.backGeneralItem();
      return;
    }
    if (this.sheet === 'goal' || this.sheet === 'sessionGoal') {
      this.closeSheet();
      return;
    }
    if (this.sheet === 'model' && this.modelPickShowList) {
      this.closeModelPickList();
      return;
    }
    if (this.sheet === 'model' && this.modelFromSettings) {
      this.clearModelPickSubpage();
      this.modelFromSettings = false;
      this.sheet = 'modelsettings';
      return;
    }
    if (this.sheet === 'permission' && this.permissionConfirmOpen) {
      this.cancelPermissionConfirm();
      return;
    }
    if (this.sheet === 'pairing' && this.pairingPage.length > 0) {
      this.backPairingPage();
      return;
    }
    if (this.sheet === 'devicecontrol' && this.devicePage.length > 0) {
      this.backDevicePage();
      return;
    }
    if (this.sheet === 'harmony' && this.harmonyPage.length > 0) {
      this.backHarmonyPage();
    }
  }

  private modelLabel(): string {
    const name: string = this.currentModelName.length > 0 ? this.currentModelName : this.currentModelId;
    if (name.length === 0) {
      return '选择模型';
    }
    if (this.currentModelEffort.length > 0) {
      return `${name} · ${this.currentModelEffort}`;
    }
    return name;
  }

  private conversationModelLabel(): string {
    const selection = this.snap.sessionSelection ?? (this.snap.sessionModelUsesDefault ? this.snap.defaultSelection : undefined);
    if (selection === undefined) {
      return this.snap.sessionModelUsesDefault ? this.defaultModelLabel() : localized(getContext(this), $r('app.string.mobile_model_auto'));
    }
    const model: ModelOption | undefined = this.findModelOption(selection.provider, selection.modelId);
    const name: string = model?.modelName || selection.modelId;
    const effort: string = selection.effort || model?.defaultEffort || '';
    return effort.length > 0 ? name + ' · ' + effortDisplayName(effort) : name;
  }

  private defaultModelLabel(): string {
    if (this.optimisticDefaultActive) {
      const oname: string = this.optimisticDefaultName.length > 0 ? this.optimisticDefaultName : this.optimisticDefaultModelId;
      return this.optimisticDefaultEffort.length > 0 ? `${oname} · ${this.optimisticDefaultEffort}` : oname;
    }
    if (this.cachedModelActive) {
      const cname: string = this.cachedModelName.length > 0 ? this.cachedModelName : this.cachedModelId;
      return this.cachedModelEffort.length > 0 ? `${cname} · ${this.cachedModelEffort}` : cname;
    }
    const def = this.snap.defaultSelection;
    if (def !== undefined && def.modelId.length > 0) {
      let name: string = def.modelId;
      for (let i: number = 0; i < this.snap.models.length; i++) {
        const m: ModelOption = this.snap.models[i];
        if (m.provider === def.provider && m.modelId === def.modelId) {
          name = m.modelName.length > 0 ? m.modelName : m.modelId;
          break;
        }
      }
      return def.effort.length > 0 ? `${name} · ${def.effort}` : name;
    }
    return this.modelLabel();
  }

  private defaultModelName(): string {
    if (this.optimisticDefaultActive) {
      return this.optimisticDefaultName.length > 0 ? this.optimisticDefaultName : this.optimisticDefaultModelId;
    }
    if (this.cachedModelActive) {
      return this.cachedModelName.length > 0 ? this.cachedModelName : this.cachedModelId;
    }
    const def = this.snap.defaultSelection;
    if (def !== undefined && def.modelId.length > 0) {
      for (let i: number = 0; i < this.snap.models.length; i++) {
        const m: ModelOption = this.snap.models[i];
        if (m.provider === def.provider && m.modelId === def.modelId) {
          return m.modelName.length > 0 ? m.modelName : m.modelId;
        }
      }
      return def.modelId;
    }
    return this.modelLabel();
  }

  private defaultModelEffortLabel(): string {
    if (this.optimisticDefaultActive) {
      return this.optimisticDefaultEffort.length > 0 ? effortDisplayName(this.optimisticDefaultEffort) : '';
    }
    if (this.cachedModelActive) {
      return this.cachedModelEffort.length > 0 ? effortDisplayName(this.cachedModelEffort) : '';
    }
    const def = this.snap.defaultSelection;
    return def !== undefined && def.effort.length > 0 ? effortDisplayName(def.effort) : '';
  }

  private isDefaultModelOption(model: ModelOption): boolean {
    if (model.modelId.length === 0) {
      return false;
    }
    if (this.optimisticDefaultActive) {
      return model.modelId === this.optimisticDefaultModelId && model.provider === this.optimisticDefaultProvider;
    }
    if (this.cachedModelActive) {
      return model.modelId === this.cachedModelId && model.provider === this.cachedModelProvider;
    }
    const def = this.snap.defaultSelection;
    if (def !== undefined && def.modelId.length > 0) {
      return model.modelId === def.modelId && model.provider === def.provider;
    }
    return model.modelId === this.currentModelId && model.provider === this.currentModelProvider;
  }

  /** 模型列表高亮：优先对应当前浮层里正在预览的模型，避免改动未确认时勾选跳到旧模型。 */
  private isModelRowSelected(model: ModelOption): boolean {
    if (this.modelPickModel.length > 0) {
      return model.provider === this.modelPickProvider && model.modelId === this.modelPickModel;
    }
    return model.modelId.length > 0 && model.modelId === this.currentModelId
      && model.provider === this.currentModelProvider;
  }

  /** 模型按提供商分组：同一快照内复用结果，避免多个选择列表在每次渲染时重复分组。 */
  private modelProviderGroups(): ModelProviderGroup[] {
    if (this.modelGroupsReady) {
      return this.cachedModelProviderGroups;
    }
    const groups: ModelProviderGroup[] = [];
    for (let i: number = 0; i < this.snap.models.length; i++) {
      const model: ModelOption = this.snap.models[i];
      const key: string = model.provider.length > 0 ? model.provider
        : (model.providerName.length > 0 ? model.providerName : 'default');
      let found: number = -1;
      for (let j: number = 0; j < groups.length; j++) {
        if (groups[j].key === key) {
          found = j;
          break;
        }
      }
      if (found < 0) {
        const label: string = model.providerName.length > 0 ? model.providerName
          : (model.provider.length > 0 ? model.provider : '默认提供商');
        groups.push({ key: key, label: label, models: [] });
        found = groups.length - 1;
      }
      groups[found].models.push(model);
    }
    this.cachedModelProviderGroups = groups;
    this.modelGroupsReady = true;
    return groups;
  }

  private permissionLabel(): string {
    const current: string = this.sessionPermissionValue();
    if (current.length === 0) {
      return '权限';
    }
    return this.permissionLabelForTarget(current, 'session');
  }

  private clearEffortTitleTimers(): void {
    this.effortTitleGen++;
    if (this.effortHintTimer >= 0) {
      clearTimeout(this.effortHintTimer);
      this.effortHintTimer = -1;
    }
  }

  /** 重置思考强度标题：最高档先显示“使用额度消耗更快”，其余档位直接显示模型名与箭头。 */
  private resetEffortTitleState(): void {
    this.clearEffortTitleTimers();
    this.effortBeamOpacity = 0;
    this.effortBeamSpread = 0;
    this.effortHintScale = 1;
    this.effortModelScale = 1;
    this.effortModelShift = 0;
    if (this.isModelPickMaxEffort()) {
      this.effortHintOpacity = 1;
      this.effortModelOpacity = 0;
    } else {
      this.effortHintOpacity = 0;
      this.effortModelOpacity = 1;
    }
  }

  /** 直接展示模型名与箭头，不播提示和晕染（用于从子页面返回）。 */
  private showEffortModelTitleDirect(): void {
    this.clearEffortTitleTimers();
    this.effortBeamOpacity = 0;
    this.effortBeamSpread = 0;
    this.effortHintOpacity = 0;
    this.effortHintScale = 1;
    this.effortModelOpacity = 1;
    this.effortModelScale = 1;
    this.effortModelShift = 0;
  }

  private scheduleEffortHintMorph(): void {
    this.clearEffortTitleTimers();
    if (!this.isModelPickMaxEffort()) {
      return;
    }
    const gen: number = this.effortTitleGen;
    this.effortHintTimer = setTimeout((): void => {
      this.effortHintTimer = -1;
      if (gen !== this.effortTitleGen) {
        return;
      }
      if (this.sheet !== 'model' || this.modelPickShowList || !this.isModelPickMaxEffort()) {
        return;
      }
      this.playEffortHintMorph();
    }, EFFORT_HINT_DELAY_MS);
  }

  /** 动画由渲染侧推进，不用延迟回调切换文字。收束和展开共用一束光。 */
  private playEffortHintMorph(): void {
    const ui = this.getUIContext();
    this.effortModelShift = 8;
    this.effortModelScale = 0.84;
    ui.keyframeAnimateTo({ expectedFrameRateRange: EFFORT_STAR_FRAME_RATE_RANGE }, [
      { duration: 260, curve: Curve.EaseIn, event: (): void => {
        this.effortHintScale = 0.65;
        this.effortHintOpacity = 0;
        this.effortBeamOpacity = 1;
        this.effortBeamSpread = 0.32;
      } },
      { duration: 300, curve: Curve.EaseOut, event: (): void => {
        this.effortBeamSpread = 0.82;
        this.effortBeamOpacity = 0.6;
        this.effortModelShift = -0.8;
        this.effortModelScale = 1.04;
        this.effortModelOpacity = 1;
      } },
      { duration: 380, curve: Curve.EaseOut, event: (): void => {
        this.effortBeamOpacity = 0;
        this.effortBeamSpread = 1;
        this.effortModelShift = 0;
        this.effortModelScale = 1;
      } }
    ]);
  }

  private onEffortTitleChanged(wasMax: boolean): void {
    if (this.isModelPickMaxEffort()) {
      this.resetEffortTitleState();
      this.scheduleEffortHintMorph();
      return;
    }
    if (wasMax) {
      // 离开最高档立即撤下提示，模型名独立上浮，避免两个文本同时占据一行。
      this.showEffortModelTitleDirect();
      this.effortModelShift = 4;
      this.getUIContext().animateTo({ duration: 260, curve: Curve.EaseOut }, () => {
        this.effortModelShift = 0;
      });
    }
  }

  private openModelPickList(): void {
    this.clearEffortTitleTimers();
    this.stopEffortSnapMotion();
    this.modelPickEffortPos = this.effortSelectedIndex();
    this.syncEffortMotionDirect();
    this.stopEffortStarTimer();
    this.modelPickShowList = true;
  }

  private closeModelPickList(): void {
    this.modelPickShowList = false;
    this.showEffortModelTitleDirect();
    this.syncEffortStarTimer();
  }

  private clearModelPickSubpage(): void {
    this.flushEffortAutoSave();
    this.stopEffortSnapMotion();
    this.modelDefaultGen++;
    if (this.modelDefaultCloseTimer >= 0) {
      clearTimeout(this.modelDefaultCloseTimer);
      this.modelDefaultCloseTimer = -1;
    }
    this.modelDefaultBusy = false;
    this.modelDefaultDone = false;
    this.stopEffortStarTimer();
    this.clearEffortTitleTimers();
    this.effortHintOpacity = 0;
    this.effortHintScale = 1;
    this.effortModelOpacity = 1;
    this.effortModelScale = 1;
    this.effortModelShift = 0;
    this.effortBeamOpacity = 0;
    this.effortBeamSpread = 0;
    this.modelPickShowList = false;
    this.modelPickModel = '';
    this.modelPickProvider = '';
    this.modelPickName = '';
    this.modelPickEfforts = [];
    this.modelPickEffort = '';
    this.modelPickEffortPos = 0;
    this.effortSliderWidth = 0;
    this.effortPressed = false;
    this.effortDragging = false;
    this.effortLabelScale = 1;
    this.effortBadgeSweep = 1;
    this.effortStarPhase = 0;
    this.effortStarCanvasReady = false;
  }

  private findModelOption(provider: string, modelId: string): ModelOption | undefined {
    if (provider.length === 0 || modelId.length === 0) {
      return undefined;
    }
    for (let i: number = 0; i < this.snap.models.length; i++) {
      const model: ModelOption = this.snap.models[i];
      if (model.provider === provider && model.modelId === modelId) {
        return model;
      }
    }
    return undefined;
  }

  /** 填充思考强度页数据；preferredEffort 无效时回退到模型默认档位。 */
  private enterModelPick(model: ModelOption, preferredEffort: string): boolean {
    const efforts: string[] = model.efforts.slice();
    if (efforts.length === 0 && preferredEffort.length > 0) {
      efforts.push(preferredEffort);
    }
    if (efforts.length === 0 && model.defaultEffort.length > 0) {
      efforts.push(model.defaultEffort);
    }
    if (efforts.length === 0) {
      return false;
    }
    this.cancelEffortAutoSave();
    this.stopEffortSnapMotion();
    this.stopEffortStarTimer();
    this.modelPickProvider = model.provider;
    this.modelPickModel = model.modelId;
    this.modelPickName = model.modelName.length > 0 ? model.modelName : model.modelId;
    this.modelPickEfforts = efforts;
    let target: string = preferredEffort;
    if (target.length === 0 || efforts.indexOf(target) < 0) {
      target = model.defaultEffort.length > 0 && efforts.indexOf(model.defaultEffort) >= 0
        ? model.defaultEffort : efforts[0];
    }
    this.modelPickEffort = target;
    this.modelPickEffortPos = Math.max(0, efforts.indexOf(target));
    this.syncEffortMotionDirect();
    this.effortDragging = false;
    this.effortLabelScale = 1;
    this.effortBadgeSweep = 1;
    this.resetEffortTitleState();
    this.scheduleEffortHintMorph();
    return true;
  }

  /** 打开模型浮层：首页直接展示当前模型的思考强度滑块，点当前模型才进入模型列表。 */
  private openModelSheet(target: string = 'session'): void {
    this.modelFromSettings = target === 'default' && this.sheet === 'modelsettings';
    this.clearModelPickSubpage();
    this.modelTarget = target;
    this.notice = '';
    let provider: string = this.currentModelProvider;
    let modelId: string = this.currentModelId;
    let effort: string = this.currentModelEffort;
    const def = this.snap.defaultSelection;
    const selected = this.snap.sessionSelection ?? (this.snap.sessionModelUsesDefault ? def : undefined);
    if (target === 'session' && this.snap.sessionModelSelectable === false) {
      return;
    }
    if (target === 'session' && selected !== undefined) {
      provider = selected.provider;
      modelId = selected.modelId;
      effort = selected.effort;
    } else if (target === 'default' && this.optimisticDefaultActive) {
      provider = this.optimisticDefaultProvider;
      modelId = this.optimisticDefaultModelId;
      effort = this.optimisticDefaultEffort;
    } else if (target === 'default' && this.cachedModelActive) {
      provider = this.cachedModelProvider;
      modelId = this.cachedModelId;
      effort = this.cachedModelEffort;
    } else if (target === 'default' && def !== undefined && def.modelId.length > 0) {
      // 从“模型设置 → 更换”进入时，以 Host 的默认模型作为草稿起点，不受首页当前会话选择影响。
      provider = def.provider;
      modelId = def.modelId;
      effort = def.effort;
    } else if ((provider.length === 0 || modelId.length === 0) && def !== undefined) {
      provider = def.provider;
      modelId = def.modelId;
      effort = def.effort;
    }
    let current: ModelOption | undefined = this.findModelOption(provider, modelId);
    if (current === undefined && this.snap.models.length > 0) {
      current = this.snap.models[0];
      effort = '';
    }
    let seeded: boolean = false;
    if (current !== undefined) {
      seeded = this.enterModelPick(current, effort);
    }
    this.modelPickShowList = !seeded;
    this.showSheet('model');
  }

  private pickModel(model: ModelOption): void {
    const sameDraft: boolean = model.provider === this.modelPickProvider && model.modelId === this.modelPickModel;
    if (this.enterModelPick(model, sameDraft ? this.modelPickEffort : model.defaultEffort)) {
      this.modelPickShowList = false;
      this.showEffortModelTitleDirect();
      this.syncEffortStarTimer();
      if (this.modelTarget === 'session') {
        this.syncActiveModelFromPick();
        this.cancelEffortAutoSave();
        this.enqueueModelPersist(model.provider, model.modelId, this.modelPickName,
          this.modelPickEffort, 'session').catch((_err: Object) => {});
      } else {
        // 默认模型浮层里的选择也直接提交 Host；成功后再由保存队列同步首页当前模型。
        this.cancelEffortAutoSave();
        this.enqueueModelPersist(model.provider, model.modelId, this.modelPickName,
          this.modelPickEffort, 'default').catch((_err: Object) => {});
      }
      return;
    }
    const effort: string = model.efforts.length === 1 ? model.efforts[0] : (model.defaultEffort.length > 0 ? model.defaultEffort : '');
    this.applyModelSelection(model.provider, model.modelId,
      model.modelName.length > 0 ? model.modelName : model.modelId, effort)
      .then((ok: boolean): void => {
        if (ok) {
          this.closeSheet();
        }
      }).catch((_err: Object) => {});
  }

  /** Codex 风格档位名称：内部仍是后端原始 id，仅展示层映射为 Codex 的称呼。 */
  private effortSliderMax(): number {
    return Math.max(0, this.modelPickEfforts.length - 1);
  }

  private effortSliderRatio(): number {
    const max: number = this.effortSliderMax();
    if (max <= 0) {
      return 0;
    }
    return Math.max(0, Math.min(max, this.modelPickEffortPos)) / max;
  }

  private effortFillWidth(): number {
    const width: number = Math.max(0, this.effortSliderWidth);
    return width * this.effortSliderRatio();
  }

  /** 填充层保持整宽，通过负向位移在固定胶囊剪裁内露出左侧进度，避免缩放压缩圆角。 */
  private effortFillTranslateX(): number {
    const width: number = Math.max(0, this.effortSliderWidth);
    return this.effortFillWidth() - width;
  }

  private effortThumbX(): number {
    const width: number = Math.max(0, this.effortSliderWidth);
    return width * this.effortSliderRatio() - EFFORT_THUMB_SIZE / 2;
  }

  private effortStopX(index: number): number {
    const width: number = Math.max(0, this.effortSliderWidth);
    const max: number = this.effortSliderMax();
    if (max <= 0 || width <= 12) {
      return 0;
    }
    const raw: number = width * index / max - 2.5;
    return Math.max(9, Math.min(width - 14, raw));
  }

  private effortThumbTranslateX(): number {
    return Math.max(0, this.effortSliderWidth) * this.effortSliderRatio();
  }

  private effortSelectedIndex(): number {
    return Math.max(0, this.modelPickEfforts.indexOf(this.modelPickEffort));
  }

  /** 把连续位置直接映射到滑块 translate 与填充剪裁位移，仅走渲染合成，不触发布局。 */
  private syncEffortMotionDirect(): void {
    if (this.effortSliderWidth <= 0) {
      return;
    }
    const max: number = this.effortSliderMax();
    const width: number = Math.max(0, this.effortSliderWidth);
    const ratio: number = max > 0 ? Math.max(0, Math.min(max, this.modelPickEffortPos)) / max : 0;
    this.effortThumbUpdater.applyX(width * ratio);
    const fillOffsetX: number = this.effortFillTranslateX();
    this.effortFillBlueUpdater.applyX(fillOffsetX);
    this.effortFillMaxUpdater.applyX(fillOffsetX);
    this.effortStarClipUpdater.applyX(fillOffsetX);
  }

  // 点按由系统插值。只有手势打断时才按同一条三次缓出曲线还原当前位置。
  private effortTapPosition(): number {
    if (this.effortTapDuration <= 0) {
      return this.modelPickEffortPos;
    }
    const elapsed: number = Math.max(0, Date.now() - this.effortTapStarted);
    const remaining: number = Math.max(0, 1 - elapsed / this.effortTapDuration);
    return this.modelPickEffortPos + (this.effortTapFrom - this.modelPickEffortPos) * remaining * remaining * remaining;
  }

  private stopEffortSnapMotion(): void {
    this.effortTapDuration = 0;
    const animator: AnimatorResult | undefined = this.effortSnapAnimator;
    if (animator !== undefined) {
      this.effortSnapAnimator = undefined;
      try {
        animator.cancel();
      } catch (e) { /* 动画已结束 */ }
    }
  }

  /** 松手后用轻量帧回调把位置连续缓动到整数档，只更新渲染变换，不重建整个界面。 */
  private startEffortSnapMotion(fromPos: number, toPos: number): void {
    this.stopEffortSnapMotion();
    this.modelPickEffortPos = fromPos;
    this.syncEffortMotionDirect();
    const max: number = this.effortSliderMax();
    const width: number = Math.max(0, this.effortSliderWidth);
    const distance: number = Math.abs(toPos - fromPos);
    if (max <= 0 || width <= 0 || distance < 0.001) {
      this.modelPickEffortPos = toPos;
      this.syncEffortMotionDirect();
      return;
    }
    // 原生 Animator 按 vsync 推进帧，这里只用闭式缓出曲线写 translate，避免依赖 springMotion().interpolate。
    const span: number = Math.min(1, distance / max);
    const duration: number = Math.round(220 + 200 * span);
    try {
      const options: AnimatorOptions = {
        duration: duration,
        easing: 'linear',
        delay: 0,
        fill: 'forwards',
        direction: 'normal',
        iterations: 1,
        begin: 0,
        end: 1
      };
      const animator: AnimatorResult = this.getUIContext().createAnimator(options);
      animator.setExpectedFrameRateRange(EFFORT_STAR_FRAME_RATE_RANGE);
      animator.onFrame = (progress: number): void => {
        if (this.effortSnapAnimator !== animator) {
          return;
        }
        const fraction: number = progress > 0 ? (progress < 1 ? progress : 1) : 0;
        const remain: number = 1 - fraction;
        const eased: number = 1 - remain * remain * remain;
        this.modelPickEffortPos = Math.max(0, Math.min(max, fromPos + (toPos - fromPos) * eased));
        this.syncEffortMotionDirect();
      };
      animator.onFinish = (): void => {
        if (this.effortSnapAnimator !== animator) {
          return;
        }
        this.effortSnapAnimator = undefined;
        this.modelPickEffortPos = toPos;
        this.syncEffortMotionDirect();
      };
      animator.onCancel = (): void => {
        if (this.effortSnapAnimator === animator) {
          this.effortSnapAnimator = undefined;
        }
      };
      this.effortSnapAnimator = animator;
      animator.play();
    } catch (e) {
      this.effortSnapAnimator = undefined;
      this.modelPickEffortPos = toPos;
      this.syncEffortMotionDirect();
    }
  }

  /** 当前是否处于该模型的最高思考档位（DeepSeek 为 max），用于触发 Codex 紫蓝星尘效果。 */
  private isModelPickMaxEffort(): boolean {
    const max: number = this.effortSliderMax();
    return max > 0 && this.modelPickEffort === this.modelPickEfforts[max];
  }

  private effortHasStars(): boolean {
    return this.effortSelectedIndex() * 2 > this.effortSliderMax();
  }

  private isModelPickMinEffort(): boolean {
    return this.modelPickEfforts.length > 0 && this.modelPickEffort === this.modelPickEfforts[0];
  }

  /** 标题色块底色：索引 0 灰底，中间档沿用蓝色，实际末档用蓝紫底色承载扫光。 */
  private effortTitleBadgeBaseColor(): string {
    if (this.isModelPickMaxEffort()) {
      return isNativeDark() ? '#5143D8' : '#6758F2';
    }
    if (this.isModelPickMinEffort()) {
      return isNativeDark() ? '#343438' : '#E6E6E8';
    }
    return isNativeDark() ? '#20304A' : '#E2EFFF';
  }

  /** 标题色块文字：最低档灰字，中间档沿用主题蓝，实际末档用高对比白字。 */
  private effortTitleBadgeTextColor(): string {
    if (this.isModelPickMaxEffort()) {
      return '#FFFFFF';
    }
    if (this.isModelPickMinEffort()) {
      return isNativeDark() ? '#C0C0C5' : '#55565B';
    }
    return Light.ACCENT;
  }

  /** 星尘是否应运行：组件可见、App 在前台、模型浮层停在强度页且档位超过中点、画布已就绪。 */
  private effortStarShouldRun(): boolean {
    return this.active && this.appForegroundActive && this.featureSheetVisible
      && this.sheet === 'model' && !this.modelPickShowList
      && this.effortStarCanvasReady && this.effortStarCanvasWidth > 0.5 && this.effortHasStars();
  }

  /** 立即停止星尘：外层 RenderService 位移回到静止位并清理低频闪烁定时器。 */
  private stopEffortStarTimer(): void {
    if (this.effortStarTwinkleTimer >= 0) {
      clearInterval(this.effortStarTwinkleTimer);
      this.effortStarTwinkleTimer = -1;
    }
    this.effortStarLastTick = 0;
    if (this.effortStarFlowOn) {
      this.effortStarFlowOn = false;
    }
  }

  /** 组件销毁时回收星尘定时器与画布就绪标记；再次显示时按需重建。 */
  private releaseEffortStarSync(): void {
    this.stopEffortStarTimer();
    this.effortStarCanvasReady = false;
  }

  /** 低频刷新星尘亮度纹理；位移由外层 translate 原生动画独立驱动。 */
  private startEffortStarTwinkle(): void {
    if (this.effortStarTwinkleTimer >= 0) {
      return;
    }
    this.effortStarLastTick = Date.now();
    this.effortStarTwinkleTimer = setInterval((): void => {
      if (!this.effortStarShouldRun()) {
        this.stopEffortStarTimer();
        return;
      }
      const now: number = Date.now();
      const elapsed: number = Math.max(1, Math.min(300, now - this.effortStarLastTick));
      this.effortStarLastTick = now;
      this.effortStarPhase = (this.effortStarPhase + elapsed / EFFORT_STAR_CYCLE_MS) % 1;
      this.drawEffortStars();
    }, EFFORT_STAR_TWINKLE_INTERVAL_MS);
  }

  /** 可见且超过中点时启动原生循环流动；隐藏、失活或切档时立即停止。 */
  private syncEffortStarTimer(): void {
    if (!this.effortStarShouldRun()) {
      this.stopEffortStarTimer();
      return;
    }
    if (this.effortStarFlowOn) {
      if (this.effortStarTwinkleTimer < 0) {
        this.startEffortStarTwinkle();
      }
      return;
    }
    this.drawEffortStars();
    this.effortStarFlowOn = true;
    this.startEffortStarTwinkle();
  }

  /** 一次性构建星尘几何缓存：半径、纵向比例、相位偏移与闪烁基角正余弦，避免逐帧重算与对象属性访问。 */
  private ensureEffortStarCache(): void {
    const count: number = EFFORT_STAR_SPECS.length;
    if (this.effortStarRadii.length === count) {
      return;
    }
    const radii: number[] = [];
    const yRatios: number[] = [];
    const offsets: number[] = [];
    const twinkleCos: number[] = [];
    const twinkleSin: number[] = [];
    for (let i: number = 0; i < count; i++) {
      const spec: EffortStarSpec = EFFORT_STAR_SPECS[i];
      radii.push(spec.size / 2);
      yRatios.push(spec.yRatio);
      offsets.push(spec.offset);
      const baseAngle: number = Math.PI * 2 * spec.twinkle;
      twinkleCos.push(Math.cos(baseAngle));
      twinkleSin.push(Math.sin(baseAngle));
    }
    this.effortStarRadii = radii;
    this.effortStarYRatio = yRatios;
    this.effortStarOffsets = offsets;
    this.effortStarTwinkleCos = twinkleCos;
    this.effortStarTwinkleSin = twinkleSin;
    this.effortStarCenterY = [];
    this.effortStarLayoutHeight = -1;
  }

  /** 仅在画布高度变化时重算各星纵向落点并缓存，逐帧直接读取。 */
  private ensureEffortStarLayout(height: number): void {
    this.ensureEffortStarCache();
    const count: number = this.effortStarRadii.length;
    if (count === 0) {
      return;
    }
    if (this.effortStarLayoutHeight === height && this.effortStarCenterY.length === count) {
      return;
    }
    const centerY: number[] = [];
    for (let i: number = 0; i < count; i++) {
      const radius: number = this.effortStarRadii[i];
      let span: number = height - 2 * radius - 6;
      if (span < 1) {
        span = 1;
      }
      centerY.push(radius + 3 + this.effortStarYRatio[i] * span);
    }
    this.effortStarCenterY = centerY;
    this.effortStarLayoutHeight = height;
  }

  /**
   * 一次性绘制两倍宽循环星空纹理：一个 1500ms 周期内 20 颗星，X 方向复制相邻周期段；
   * 之后仅由外层 RenderService translate 匀速平移，Canvas 只在低频闪烁更新时重绘亮度。
   */
  private drawEffortStars(): void {
    if (!this.effortStarCanvasReady) {
      return;
    }
    const textureWidth: number = this.effortStarCanvasWidth;
    const height: number = this.effortStarCanvasHeight > 0 ? this.effortStarCanvasHeight : EFFORT_TRACK_HEIGHT;
    const ctx: CanvasRenderingContext2D = this.effortStarCtx;
    ctx.clearRect(0, 0, textureWidth, height);
    if (textureWidth <= 0 || !this.effortHasStars()) {
      return;
    }
    this.ensureEffortStarLayout(height);
    const radii: number[] = this.effortStarRadii;
    const count: number = radii.length;
    const centerY: number[] = this.effortStarCenterY;
    if (count === 0 || centerY.length !== count) {
      return;
    }
    const offsets: number[] = this.effortStarOffsets;
    const twinkleCos: number[] = this.effortStarTwinkleCos;
    const twinkleSin: number[] = this.effortStarTwinkleSin;
    const phase: number = this.effortStarPhase;
    const period: number = textureWidth / 2;
    const fullCircle: number = Math.PI * 2;
    const sweep: number = fullCircle * 2 * phase;
    const sweepSin: number = Math.sin(sweep);
    const sweepCos: number = Math.cos(sweep);
    ctx.fillStyle = '#FFFFFF';
    for (let i: number = 0; i < count; i++) {
      const radius: number = radii[i];
      const baseX: number = offsets[i] * period;
      const twinkleWave: number = sweepSin * twinkleCos[i] + sweepCos * twinkleSin[i];
      let alpha: number = 0.45 + 0.55 * (0.5 + 0.5 * twinkleWave);
      if (alpha < 0) {
        alpha = 0;
      } else if (alpha > 1) {
        alpha = 1;
      }
      ctx.globalAlpha = alpha;
      // 同一颗星在相邻周期各画一份，边界处由外层圆角 clip 自然裁切，循环平移无缝衔接。
      for (let segment: number = 0; segment <= 2; segment++) {
        const centerX: number = baseX + segment * period;
        if (centerX - radius > textureWidth) {
          continue;
        }
        ctx.beginPath();
        ctx.arc(centerX, centerY[i], radius, 0, fullCircle);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
  }

  /** 思考强度档位切换触感：优先偏硬预置效果，退回较长短振，尽量明显。 */
  private effortHaptic(): void {
    const now: number = Date.now();
    const last: number | undefined = this.effortLastHapticAt;
    if (last !== undefined && now > last && now - last < 48) {
      return;
    }
    this.effortLastHapticAt = now;
    try {
      const effect: vibrator.VibratePreset = {
        type: 'preset',
        effectId: vibrator.HapticFeedback.EFFECT_HARD
      };
      vibrator.startVibration(effect, { usage: 'touch' }).catch((_err: Object): void => {
        effortTimeHaptic();
      });
    } catch (err) {
      effortTimeHaptic();
    }
  }

  private pulseEffortLabel(): void {
    const peak: boolean = this.isModelPickMaxEffort();
    const ui = this.getUIContext();
    // 复位在裁剪区外。徽章先落定，再由单一光峰沿一个方向掠过。
    ui.animateTo({ duration: 0 }, () => {
      this.effortLabelScale = peak ? 0.86 : 0.95;
      this.effortBadgeSweep = -1;
    });
    ui.animateTo({ curve: curves.springMotion(peak ? 0.56 : 0.38, 0.8),
      expectedFrameRateRange: EFFORT_STAR_FRAME_RATE_RANGE }, () => {
      this.effortLabelScale = 1;
    });
    ui.animateTo({
      duration: peak ? 1380 : 840, curve: Curve.Linear,
      expectedFrameRateRange: EFFORT_STAR_FRAME_RATE_RANGE
    }, () => {
      this.effortBadgeSweep = 1;
    });
  }

  /** 更新当前档位；吸附时只提交档位，位置交给对应手势的动画更新。 */
  private updateEffortSelection(position: number, animateToStop: boolean): void {
    const max: number = this.effortSliderMax();
    if (max <= 0) {
      return;
    }
    const clampedPos: number = Math.max(0, Math.min(max, position));
    const snapped: number = Math.max(0, Math.min(max, Math.round(clampedPos)));
    const effort: string = this.modelPickEfforts[snapped] ?? '';
    const changed: boolean = effort.length > 0 && effort !== this.modelPickEffort;
    const wasMax: boolean = this.isModelPickMaxEffort();
    if (changed) {
      this.modelPickEffort = effort;
      const mode: string = this.modelTarget === 'session' ? 'session' : 'default';
      this.previewModelSelection(this.modelPickProvider, this.modelPickModel,
        this.modelPickName, effort, mode);
      this.effortHaptic();
      this.onEffortTitleChanged(wasMax);
    }
    if (!animateToStop) {
      this.modelPickEffortPos = clampedPos;
    }
    if (changed) {
      this.pulseEffortLabel();
      if (!this.effortDragging) {
        this.scheduleEffortAutoSave();
      }
    }
    if (changed || animateToStop) {
      this.syncEffortStarTimer();
    }
  }

  private beginEffortDrag(): void {
    const position: number = this.effortTapPosition();
    this.stopEffortSnapMotion();
    this.modelPickEffortPos = position;
    this.syncEffortMotionDirect();
    // 在途的上一次选择只暂停计时，手势取消时仍按原来的会话和档位提交。
    this.pauseEffortAutoSave();
    this.effortPanInitial = this.effortSelectedIndex();
    this.effortTapReady = true;
    this.effortPanStartPos = this.modelPickEffortPos;
    this.effortDragging = true;
  }

  private snapEffortSlider(cancelled: boolean = false): void {
    if (!this.effortDragging) {
      return;
    }
    const max: number = this.effortSliderMax();
    const from: number = this.modelPickEffortPos;
    const clampedFrom: number = Math.max(0, Math.min(max, from));
    const releaseTarget: number = Math.max(0, Math.min(max, Math.round(clampedFrom)));
    const restoreTarget: number = Math.max(0, Math.min(max, this.effortPanInitial));
    const target: number = cancelled ? restoreTarget : releaseTarget;
    this.updateEffortSelection(cancelled ? this.effortPanInitial : from, true);
    this.effortDragging = false;
    if (!cancelled && target !== this.effortPanInitial) {
      this.scheduleEffortAutoSave();
    } else if (this.pendingEffortSave !== undefined) {
      this.flushEffortAutoSave();
    }
    this.startEffortSnapMotion(from, target);
  }

  private onEffortSliderPanUpdate(offsetX: number): void {
    const max: number = this.effortSliderMax();
    const width: number = this.effortSliderWidth;
    if (max <= 0 || width <= 0) {
      return;
    }
    const nextPos: number = this.effortPanStartPos + offsetX / width * max;
    this.updateEffortSelection(nextPos, false);
  }

  private onEffortTrackClick(event: ClickEvent): void {
    const max: number = this.effortSliderMax();
    const width: number = this.effortSliderWidth;
    if (max <= 0 || width <= 0) {
      return;
    }
    const fromPos: number = this.effortTapPosition();
    const ratio: number = Math.max(0, Math.min(1, event.x / width));
    const rawPos: number = ratio * max;
    const targetPos: number = Math.max(0, Math.min(max, Math.round(rawPos)));
    if (targetPos === this.modelPickEffortPos && this.effortSnapAnimator === undefined) {
      return;
    }
    this.stopEffortSnapMotion();
    this.updateEffortSelection(rawPos, true);
    // 初次挂载时，端点的零位移还没有可插值的起点。首次走与松手相同的连续吸附。
    if (!this.effortTapReady) {
      this.effortTapReady = true;
      this.startEffortSnapMotion(fromPos, targetPos);
      return;
    }
    this.effortTapFrom = fromPos;
    this.effortTapStarted = Date.now();
    this.effortTapDuration = Math.round(220 + 200 * Math.abs(fromPos - targetPos) / max);
    this.getUIContext().animateTo({
      duration: this.effortTapDuration,
      curve: curves.cubicBezierCurve(1 / 3, 1, 2 / 3, 1),
      expectedFrameRateRange: EFFORT_STAR_FRAME_RATE_RANGE
    }, () => {
      this.modelPickEffortPos = targetPos;
      this.syncEffortMotionDirect();
    });
  }

  private cancelEffortAutoSave(): void {
    this.pauseEffortAutoSave();
    this.pendingEffortSave = undefined;
  }

  private flushEffortAutoSave(): void {
    const save = this.pendingEffortSave;
    this.cancelEffortAutoSave();
    if (save !== undefined) {
      save();
    }
  }

  private pauseEffortAutoSave(): void {
    if (this.effortAutoSaveTimer >= 0) {
      clearTimeout(this.effortAutoSaveTimer);
      this.effortAutoSaveTimer = -1;
    }
  }

  /** 拖动/点选滑块后稍等片刻自动保存，避免连续跨档时重复发起请求。 */
  private scheduleEffortAutoSave(): void {
    if (this.modelPickModel.length === 0 || this.modelPickEffort.length === 0) {
      return;
    }
    this.cancelEffortAutoSave();
    const provider: string = this.modelPickProvider;
    const modelId: string = this.modelPickModel;
    const name: string = this.modelPickName;
    const effort: string = this.modelPickEffort;
    // 当前会话直接保存当前模型；默认模型浮层则直接写 Host 默认模型，成功后同步首页当前模型。
    const mode: string = this.modelTarget === 'session' ? 'session' : 'default';
    const host: string = this.activeHostId;
    const session: string = this.snap.selectedSessionId;
    this.pendingEffortSave = (): void => {
      if (this.activeHostId === host && (mode === 'default' || this.snap.selectedSessionId === session)) {
        this.enqueueModelPersist(provider, modelId, name, effort, mode).catch((_err: Object) => {});
      }
    };
    this.effortAutoSaveTimer = setTimeout((): void => { this.flushEffortAutoSave(); }, 220);
  }

  private modelSaveKey(provider: string, modelId: string, effort: string, mode: string): string {
    const session: string = mode === 'default' ? '' : this.snap.selectedSessionId;
    return JSON.stringify([this.activeHostId, session, mode, provider, modelId, effort]);
  }

  /**
   * 把一次模型写入挂到串行队列。队列每一步执行时读取最新目标值，
   * 因此连续拖动只会落盘最后一次；自动保存与“设为默认”也不会并发写 revision。
   */
  private enqueueModelPersist(provider: string, modelId: string, name: string,
    effort: string, mode: string): Promise<void> {
    this.desiredProvider = provider;
    this.desiredModelId = modelId;
    this.desiredName = name;
    this.desiredEffort = effort;
    this.desiredMode = mode;
    this.desiredKey = this.modelSaveKey(provider, modelId, effort, mode);
    this.previewModelSelection(provider, modelId, name, effort, mode);
    if (mode === 'default' || mode === 'both') {
      this.cacheDefaultModel(provider, modelId, name, effort);
    }
    this.saveChain = this.saveChain.then(async (): Promise<void> => {
      await this.drainDesiredModelSave();
    }).catch((_err: Object): void => {});
    return this.saveChain;
  }

  private async drainDesiredModelSave(): Promise<void> {
    if (this.desiredKey.length === 0) {
      return;
    }
    if (this.desiredKey !== this.modelSaveKey(this.desiredProvider, this.desiredModelId,
      this.desiredEffort, this.desiredMode)) {
      return;
    }
    if (this.desiredKey === this.lastSavedKey) {
      this.syncCurrentModelFromDesired();
      return;
    }
    const key: string = this.desiredKey;
    const provider: string = this.desiredProvider;
    const modelId: string = this.desiredModelId;
    const name: string = this.desiredName;
    const effort: string = this.desiredEffort;
    const mode: string = this.desiredMode;
    if (mode === 'local') {
      this.lastSavedKey = key;
      this.syncCurrentModelFromDesired();
      return;
    }
    if (mode === 'session' || mode === 'both') {
      const note: ActionNotice = await this.hub.selectSessionModel(provider, modelId, effort);
      if (this.modelSaveKey(provider, modelId, effort, mode) !== key) {
        return;
      }
      const err: string = actionError(note, ['model.selected']);
      if (err.length > 0) {
        if (this.desiredKey === key) {
          if (mode === 'both') {
            this.optimisticDefaultActive = false;
          }
          this.restoreLastGoodModel();
          if (mode === 'both' && this.lastGoodModelId.length > 0) {
            this.cacheDefaultModel(this.lastGoodProvider, this.lastGoodModelId, this.lastGoodName, this.lastGoodEffort);
          }
          this.notice = `切换模型失败：${err}`;
        }
        return;
      }
    }
    if (mode === 'default' || mode === 'both') {
      const message: string = await this.hub.setDefaultModel(provider, modelId, effort);
      if (this.modelSaveKey(provider, modelId, effort, mode) !== key) {
        return;
      }
      if (message.indexOf('默认模型已设为') !== 0) {
        if (this.desiredKey === key) {
          this.optimisticDefaultActive = false;
          this.restoreLastGoodModel();
          if (this.lastGoodModelId.length > 0) {
            this.cacheDefaultModel(this.lastGoodProvider, this.lastGoodModelId, this.lastGoodName, this.lastGoodEffort);
          }
          this.notice = message.length > 0 ? message : '设置默认模型失败';
        }
        return;
      }
    }
    this.lastSavedKey = key;
    this.lastGoodProvider = provider;
    this.lastGoodModelId = modelId;
    this.lastGoodName = name;
    this.lastGoodEffort = effort;
    if (this.desiredKey === key) {
      if (mode === 'default' || mode === 'both') {
        this.optimisticDefaultActive = false;
        this.cachedModelActive = false;
      }
      this.syncCurrentModelFromDesired();
    }
  }

  /** 乐观刷新：模型选择/强度调整先立即反映到 UI，再等待 Host 确认或在失败时回滚。 */
  private previewModelSelection(provider: string, modelId: string, name: string,
    effort: string, mode: string): void {
    if (mode === 'local') {
      return;
    }
    const displayName: string = name.length > 0 ? name : modelId;
    if (mode === 'default' || mode === 'both') {
      if (this.optimisticDefaultProvider !== provider) {
        this.optimisticDefaultProvider = provider;
      }
      if (this.optimisticDefaultModelId !== modelId) {
        this.optimisticDefaultModelId = modelId;
      }
      if (this.optimisticDefaultName !== displayName) {
        this.optimisticDefaultName = displayName;
      }
      if (this.optimisticDefaultEffort !== effort) {
        this.optimisticDefaultEffort = effort;
      }
      if (!this.optimisticDefaultActive) {
        this.optimisticDefaultActive = true;
      }
    }
    if (this.currentModelProvider !== provider) {
      this.currentModelProvider = provider;
    }
    if (this.currentModelId !== modelId) {
      this.currentModelId = modelId;
    }
    if (this.currentModelName !== displayName) {
      this.currentModelName = displayName;
    }
    if (this.currentModelEffort !== effort) {
      this.currentModelEffort = effort;
    }
    if (!this.modelUserTouched) {
      this.modelUserTouched = true;
    }
  }

  private restoreLastGoodModel(): void {
    if (this.lastGoodModelId.length > 0) {
      this.currentModelProvider = this.lastGoodProvider;
      this.currentModelId = this.lastGoodModelId;
      this.currentModelName = this.lastGoodName;
      this.currentModelEffort = this.lastGoodEffort;
      return;
    }
    const def = this.snap.defaultSelection;
    if (def !== undefined && def.modelId.length > 0) {
      this.currentModelProvider = def.provider;
      this.currentModelId = def.modelId;
      this.currentModelName = def.modelId;
      this.currentModelEffort = def.effort;
    }
  }

  private syncCurrentModelFromDesired(): void {
    this.currentModelProvider = this.desiredProvider;
    this.currentModelId = this.desiredModelId;
    this.currentModelName = this.desiredName;
    this.currentModelEffort = this.desiredEffort;
  }

  /** 切换模型或调整思考强度后立即更新当前选中模型（不改变默认模型）。 */
  private syncActiveModelFromPick(): void {
    this.currentModelProvider = this.modelPickProvider;
    this.currentModelId = this.modelPickModel;
    this.currentModelName = this.modelPickName;
    this.currentModelEffort = this.modelPickEffort;
  }

  private async applyModelSelection(provider: string, modelId: string, name: string, effort: string): Promise<boolean> {
    this.cancelEffortAutoSave();
    const mode: string = this.modelTarget === 'default' ? 'default' : 'session';
    const key: string = this.modelSaveKey(provider, modelId, effort, mode);
    await this.enqueueModelPersist(provider, modelId, name, effort, mode);
    if (this.lastSavedKey === key) {
      this.currentModelProvider = provider;
      this.currentModelId = modelId;
      this.currentModelName = name;
      this.currentModelEffort = effort;
      return true;
    }
    return false;
  }

  /** “设为默认”显式提交：处理中显示原生加载球，成功后短暂显示“设置成功”再关闭浮窗。 */
  private onSetDefaultClick(): void {
    if (this.modelDefaultBusy || this.modelDefaultDone) {
      return;
    }
    const gen: number = this.modelDefaultGen;
    this.modelDefaultBusy = true;
    this.modelDefaultDone = false;
    this.applyModelSelection(this.modelPickProvider, this.modelPickModel,
      this.modelPickName, this.modelPickEffort).then((ok: boolean): void => {
      if (gen !== this.modelDefaultGen) {
        return;
      }
      this.modelDefaultBusy = false;
      if (!ok) {
        return;
      }
      this.modelDefaultDone = true;
      this.modelDefaultCloseTimer = setTimeout((): void => {
        this.modelDefaultCloseTimer = -1;
        if (gen !== this.modelDefaultGen) {
          return;
        }
        this.modelDefaultDone = false;
        this.closeSheet();
      }, 900);
    }).catch((_err: Object): void => {
      if (gen !== this.modelDefaultGen) {
        return;
      }
      this.modelDefaultBusy = false;
      this.modelDefaultDone = false;
    });
  }

  private cancelPermissionTimers(): void {
    this.permissionGen++;
    if (this.permissionCloseTimer >= 0) {
      clearTimeout(this.permissionCloseTimer);
      this.permissionCloseTimer = -1;
    }
  }

  private clearPermissionSheetState(): void {
    this.cancelPermissionTimers();
    this.permissionTarget = 'default';
    this.permissionDraft = '';
    this.permissionConfirmOpen = false;
    this.permissionPending = '';
    this.permissionAck = false;
    this.permissionNote = '';
    this.permissionBusy = false;
    this.permissionDone = false;
  }

  /** 打开权限浮层：首页编辑当前新会话权限，会话内编辑当前会话，我的页编辑新会话默认权限。 */
  private openPermissionSheet(target: string = 'default'): void {
    const resolved: string = target === 'session' ? 'session' : (target === 'new' ? 'new' : 'default');
    this.clearPermissionSheetState();
    this.permissionTarget = resolved;
    this.permissionDraft = resolved === 'default' ? this.permissionCurrentFor('default')
      : (resolved === 'new' ? this.permissionCurrentFor('new') : '');
    this.notice = '';
    this.hub.refreshPermissionCatalog().catch((_err: Object) => {});
    this.hub.refreshSettings().catch((_err: Object) => {});
    this.showSheet('permission');
  }

  private permissionOptionsFor(target: string): PermissionOption[] {
    if (target === 'default' || target === 'new') {
      if (this.snap.permissionDefaultOptions.length > 0) {
        return this.snap.permissionDefaultOptions;
      }
      if (this.snap.permissionOptions.length > 0) {
        return this.snap.permissionOptions;
      }
      return this.cachedPermissionDefaultOptions.length > 0
        ? this.cachedPermissionDefaultOptions : this.cachedPermissionOptions;
    }
    if (this.snap.permissionOptions.length > 0) {
      return this.snap.permissionOptions;
    }
    if (this.snap.permissionDefaultOptions.length > 0) {
      return this.snap.permissionDefaultOptions;
    }
    return this.cachedPermissionOptions.length > 0
      ? this.cachedPermissionOptions : this.cachedPermissionDefaultOptions;
  }

  private sessionPermissionValue(): string {
    if (this.optimisticSessionPermissionActive && this.optimisticSessionPermissionPreset.length > 0) {
      return this.optimisticSessionPermissionPreset;
    }
    if (this.snap.permissionsCurrent.length > 0) {
      return this.snap.permissionsCurrent;
    }
    if (this.snap.permissionDefaultPreset.length > 0) {
      return this.snap.permissionDefaultPreset;
    }
    if (this.cachedPermissionPreset.length > 0) {
      return this.cachedPermissionPreset;
    }
    return '';
  }

  private permissionCurrentFor(target: string): string {
    if (target === 'session') {
      return this.sessionPermissionValue();
    }
    if (target === 'new') {
      if (this.newPermissionPreset.length > 0) {
        return this.newPermissionPreset;
      }
      return this.cachedPermissionActive ? this.cachedPermissionPreset : this.snap.permissionDefaultPreset;
    }
    if (this.cachedPermissionActive) {
      return this.cachedPermissionPreset;
    }
    return this.snap.permissionDefaultPreset;
  }

  private permissionDraftValue(): string {
    return this.permissionDraft.length > 0 ? this.permissionDraft : this.permissionCurrentFor(this.permissionTarget);
  }

  private permissionLabelForTarget(value: string, target: string): string {
    if (value.length === 0) {
      return target === 'default' ? '未设置' : '未报告';
    }
    if (target === 'default' && this.cachedPermissionActive && value === this.cachedPermissionPreset
      && this.cachedPermissionLabel.length > 0) {
      return this.cachedPermissionLabel;
    }
    return permissionLabelOf(value, this.permissionOptionsFor(target));
  }

  private permissionConfirmTitle(): string {
    return permissionConfirmCopy(this.permissionPending).title;
  }

  private permissionConfirmDescription(): string {
    const text: string = permissionConfirmCopy(this.permissionPending).description;
    if (this.permissionTarget === 'session') {
      return text.replace('新会话', '当前会话');
    }
    return text;
  }

  private permissionConfirmAckLabel(): string {
    return permissionConfirmCopy(this.permissionPending).ack;
  }

  private permissionConfirmCancelLabel(): string {
    return permissionConfirmCopy(this.permissionPending).cancel;
  }

  private permissionConfirmEnableLabel(): string {
    return permissionConfirmCopy(this.permissionPending).enable;
  }

  private cancelPermissionConfirm(): void {
    if (this.permissionBusy) {
      return;
    }
    this.permissionConfirmOpen = false;
    this.permissionPending = '';
    this.permissionAck = false;
    this.permissionNote = '';
  }

  /** 点击权限项：会话权限立即乐观生效并后台等待 Host；默认权限只改草稿，由底部「设为默认」统一提交。 */
  private choosePermission(preset: string): void {
    if (!this.permissionCanEdit() || this.permissionBusy || this.permissionDone) {
      return;
    }
    if (this.permissionTarget === 'session') {
      if (preset === this.permissionCurrentFor('session')) {
        this.permissionDraft = '';
        this.permissionNote = '';
        this.closeSheet();
        return;
      }
      if (permissionNeedsConfirm(preset)) {
        this.permissionPending = preset;
        this.permissionAck = false;
        this.permissionNote = '';
        this.permissionConfirmOpen = true;
        return;
      }
      this.applySessionPermissionSelection(preset);
      return;
    }
    if (this.permissionTarget === 'new') {
      const inNewSheet: boolean = this.sheet === 'new';
      const sameAsCurrent: boolean = preset === this.permissionCurrentFor('new');
      if (!sameAsCurrent && permissionNeedsConfirm(preset)) {
        this.permissionPending = preset;
        this.permissionAck = false;
        this.permissionNote = '';
        this.permissionConfirmOpen = true;
        return;
      }
      if (inNewSheet) {
        this.newPermissionPreset = preset;
        this.permissionConfirmOpen = false;
        this.permissionPending = '';
        this.permissionAck = false;
        this.permissionNote = '';
        this.clearPermissionSheetState();
        this.newSessionPage = '';
        return;
      }
      if (sameAsCurrent) {
        this.closeSheet();
        return;
      }
      this.applyNewPermissionSelection(preset);
      return;
    }
    if (preset === this.permissionCurrentFor('default')) {
      this.permissionDraft = preset;
      this.permissionNote = '';
      return;
    }
    if (permissionNeedsConfirm(preset)) {
      this.permissionPending = preset;
      this.permissionAck = false;
      this.permissionNote = '';
      this.permissionConfirmOpen = true;
      return;
    }
    this.permissionDraft = preset;
    this.permissionNote = '';
  }

  /** 首页新会话权限：UI 立即生效并关闭浮窗，不等待 Host；创建会话后再补给该会话。 */
  private applyNewPermissionSelection(preset: string): void {
    if (preset.length === 0) {
      return;
    }
    this.permissionConfirmOpen = false;
    this.permissionPending = '';
    this.permissionAck = false;
    this.permissionNote = '';
    this.newPermissionPreset = preset;
    if (this.sheet === 'new') {
      this.clearPermissionSheetState();
      this.newSessionPage = '';
      return;
    }
    this.closeSheet();
  }

  /** 新会话建好后等 UI 快照切到该会话，再乐观应用权限并后台补发 Host 命令。 */
  private scheduleCreatedSessionPermission(sessionId: string, preset: string): void {
    if (sessionId.length === 0 || preset.length === 0) {
      return;
    }
    this.pendingCreatedSessionPermissionId = sessionId;
    this.pendingCreatedSessionPermissionPreset = preset;
    if (this.snap.selectedSessionId === sessionId) {
      this.activatePendingCreatedSessionPermission();
    }
  }

  private activatePendingCreatedSessionPermission(): void {
    const preset: string = this.pendingCreatedSessionPermissionPreset;
    this.pendingCreatedSessionPermissionId = '';
    this.pendingCreatedSessionPermissionPreset = '';
    if (preset.length === 0) {
      return;
    }
    this.enqueueSessionPermission(preset);
  }

  /** 会话权限乐观更新：UI 立即选中并关闭面板，Host 命令在串行队列里后台执行，失败再回滚提示。 */
  private applySessionPermissionSelection(preset: string): void {
    if (preset.length === 0) {
      return;
    }
    this.permissionConfirmOpen = false;
    this.permissionPending = '';
    this.permissionAck = false;
    this.permissionNote = '';
    this.enqueueSessionPermission(preset);
    this.closeSheet();
  }

  private enqueueSessionPermission(preset: string): void {
    const sessionId: string = this.snap.selectedSessionId;
    if (preset.length === 0 || sessionId.length === 0) {
      return;
    }
    this.desiredSessionPermission = preset;
    this.desiredSessionPermissionSession = sessionId;
    this.desiredSessionPermissionKey = `${sessionId}|${preset}`;
    this.lastSavedSessionPermissionKey = '';
    this.optimisticSessionPermissionPreset = preset;
    this.optimisticSessionPermissionActive = true;
    this.notice = '';
    this.permissionSaveChain = this.permissionSaveChain.then(async (): Promise<void> => {
      await this.drainDesiredSessionPermission();
    }).catch((_err: Object): void => {});
  }

  private async drainDesiredSessionPermission(): Promise<void> {
    const key: string = this.desiredSessionPermissionKey;
    if (key.length === 0 || key === this.lastSavedSessionPermissionKey) {
      return;
    }
    if (this.desiredSessionPermissionSession !== this.snap.selectedSessionId) {
      return;
    }
    const preset: string = this.desiredSessionPermission;
    let note: ActionNotice;
    try {
      note = await this.hub.setSessionPermission(preset);
    } catch (e) {
      if (this.desiredSessionPermissionKey === key) {
        this.optimisticSessionPermissionActive = false;
        this.optimisticSessionPermissionPreset = '';
        this.notice = `切换会话权限失败：${(e as Error).message}`;
      }
      return;
    }
    if (this.desiredSessionPermissionKey !== key) {
      return;
    }
    const err: string = actionError(note, ['permission.session.set']);
    if (err.length > 0) {
      this.optimisticSessionPermissionActive = false;
      this.optimisticSessionPermissionPreset = '';
      const reason: string = note.code === 'permission.session.none' ? '请先选择一个会话'
        : (note.code === 'offline' ? '当前未连接 Host' : err);
      this.notice = `切换会话权限失败：${reason}`;
      return;
    }
    this.lastSavedSessionPermissionKey = key;
  }

  private onPermissionDefaultClick(): void {
    if (this.permissionTarget !== 'default' || this.permissionBusy || this.permissionDone
      || !this.permissionCanEdit()) {
      return;
    }
    const preset: string = this.permissionDraftValue();
    if (preset.length === 0) {
      return;
    }
    if (permissionNeedsConfirm(preset) && preset !== this.permissionCurrentFor('default')) {
      this.permissionPending = preset;
      this.permissionAck = false;
      this.permissionNote = '';
      this.permissionConfirmOpen = true;
      return;
    }
    this.applyPermission(preset).catch((_err: Object) => {});
  }

  private async applyPermission(preset: string): Promise<void> {
    if (this.permissionTarget === 'session') {
      if (preset.length === 0 || !this.permissionCanEdit()) {
        return;
      }
      this.applySessionPermissionSelection(preset);
      return;
    }
    if (this.permissionTarget === 'new') {
      if (preset.length === 0 || !this.permissionCanEdit()) {
        return;
      }
      this.applyNewPermissionSelection(preset);
      return;
    }
    if (this.permissionBusy || this.permissionDone || preset.length === 0) {
      return;
    }
    const gen: number = ++this.permissionGen;
    this.permissionBusy = true;
    this.permissionNote = '';
    try {
      const note: ActionNotice = await this.hub.setDefaultPermission(preset);
      if (gen !== this.permissionGen) {
        return;
      }
      if (note.code === 'permission.default.set') {
        this.permissionPending = '';
        this.permissionAck = false;
        this.permissionConfirmOpen = false;
        const label: string = this.permissionLabelForTarget(preset, 'default');
        this.cachedPermissionActive = true;
        this.cachedPermissionPreset = preset;
        this.cachedPermissionLabel = permissionLabelOf(preset, this.permissionOptionsFor('default'));
        this.syncPermissionChipLabel();
        this.persistMobileDefaultsCache();
        this.permissionDraft = preset;
        this.permissionNote = `已设置新会话默认权限：${label}`;
        this.hub.refreshPermissionCatalog().catch((_err: Object) => {});
        this.hub.refreshSettings().catch((_err: Object) => {});
        this.permissionDone = true;
        this.permissionCloseTimer = setTimeout((): void => {
          this.permissionCloseTimer = -1;
          if (gen !== this.permissionGen) {
            return;
          }
          this.permissionDone = false;
          this.closeSheet();
        }, 900);
      } else {
        const reason: string = note.params['reason'] ?? '';
        this.permissionNote = reason.length > 0
          ? `设置默认权限失败：${reason}`
          : '设置默认权限失败，请检查 Host 权限设置是否可写。';
      }
    } catch (e) {
      if (gen === this.permissionGen) {
        this.permissionNote = `修改权限失败：${(e as Error).message}`;
      }
    } finally {
      if (gen === this.permissionGen) {
        this.permissionBusy = false;
      }
    }
  }

  private generalGroups(): SettingGroup[] {
    return this.derivedGeneralGroups;
  }

  /** 手机端通用设置过滤：已在「主题/模型设置/权限」提供的项，以及内部 onboarding 状态不再重复展示。 */
  private phoneGeneralGroups(groups: SettingGroup[]): SettingGroup[] {
    const projected: SettingGroup[] = projectGeneralGroups(groups);
    const display: SettingItem[] = [];
    for (const group of groups) {
      for (const item of group.items) {
        if (item.key === 'ui-settings.enabled' || (item.key.startsWith('ui-chat.') && generalSettingVisible(item.key))) {
          display.push(item);
        }
      }
    }
    const out: SettingGroup[] = [];
    for (let i = 0; i < projected.length; i++) {
      const group: SettingGroup = projected[i];
      const items: SettingItem[] = [];
      for (let j = 0; j < group.items.length; j++) {
        const item: SettingItem = group.items[j];
        if (item.key !== 'ui-settings.enabled' && !item.key.startsWith('ui-chat.') && generalSettingVisible(item.key)) {
          items.push(item);
        }
      }
      if (items.length > 0) {
        const filteredGroup: SettingGroup = { title: group.title, items: items };
        out.push(filteredGroup);
      }
    }
    if (display.length > 0) {
      out.push({ title: 'ui-chat', items: display });
    }
    return out;
  }

  // normal 和 expanded 只用于兼容旧值，WebUI 也不再提供这两个选项。
  private visibleSettingChoices(item: SettingItem): SettingChoice[] {
    return item.key === 'ui-chat.transcriptView' ? item.choices.filter((choice: SettingChoice) =>
      transcriptMode(choice.value) === choice.value) : item.choices;
  }

  private generalPageTitle(): string {
    return this.generalPage.length > 0 ? generalGroupLabel(this.generalPage) : '通用设置';
  }

  private generalPageSubtitle(): string {
    return this.generalPage.length > 0 ? generalGroupSummary(this.generalPage) : 'Host 通用设置';
  }

  private generalActiveItems(): SettingItem[] {
    const groups: SettingGroup[] = this.generalGroups();
    for (let i = 0; i < groups.length; i++) {
      if (groups[i].title === this.generalPage) {
        if (this.generalPage === 'ui-chat' && this.chatViewMode === 'verbose') {
          return groups[i].items.filter((item: SettingItem) => item.key !== 'ui-chat.foldedReplies');
        }
        return groups[i].items;
      }
    }
    return [];
  }

  /** 去掉 hint 里的「Host 设置项 key」，只保留对用户有意义的说明。 */
  private async refreshGeneralSettings(): Promise<void> {
    if (this.generalRefreshing) {
      return;
    }
    this.generalRefreshing = true;
    this.settingsNote = '正在刷新通用设置…';
    try {
      await this.hub.refreshSettings();
      this.settingsNote = '通用设置已刷新';
    } catch (e) {
      this.settingsNote = `刷新设置失败：${(e as Error).message}`;
    } finally {
      this.generalRefreshing = false;
    }
  }

  private generalActiveItem(): SettingItem | undefined {
    if (this.generalItemKey.length === 0) {
      return undefined;
    }
    return this.findSettingItem(this.generalItemKey);
  }

  private generalItemWritable(): boolean {
    const item: SettingItem | undefined = this.generalActiveItem();
    return item !== undefined && item.hostWritable && !item.readOnly;
  }

  private generalActiveItemUserSet(): boolean {
    const item: SettingItem | undefined = this.generalActiveItem();
    return item !== undefined && item.userSet;
  }

  private generalActiveItemList(): SettingItem[] {
    const item: SettingItem | undefined = this.generalActiveItem();
    if (item === undefined) {
      return [];
    }
    return [item];
  }

  private async saveGeneralItem(): Promise<void> {
    const item: SettingItem | undefined = this.generalActiveItem();
    if (item === undefined || this.settingBusy) {
      return;
    }
    this.settingBusy = true;
    this.settingsNote = '';
    try {
      let value: Object = this.generalItemDraft;
      if (item.kind === SettingKind.TEXT) {
        const parsed: SettingInputResult = parseSettingInput(item, this.generalItemDraft);
        if (!parsed.ok) {
          this.settingsNote = parsed.message;
          return;
        }
        value = parsed.value as Object;
      } else if (item.kind === SettingKind.TOGGLE) {
        value = this.generalItemSwitch as Object;
      } else if (item.kind !== SettingKind.CHOICE) {
        this.settingsNote = '此设置形态暂不支持在手机端编辑。';
        return;
      }
      const result = await this.hub.writeSetting(item.key, value);
      this.settingsNote = result.message;
      if (result.outcome === SettingsWriteOutcome.OK) {
        this.generalItemKey = '';
        this.generalItemDraft = '';
        this.generalItemSwitch = false;
      }
    } catch (e) {
      this.settingsNote = `写入设置失败：${(e as Error).message}`;
    } finally {
      this.settingBusy = false;
    }
  }

  private async restoreGeneralItemDefault(): Promise<void> {
    const item: SettingItem | undefined = this.generalActiveItem();
    if (item === undefined || this.settingBusy) {
      return;
    }
    this.settingBusy = true;
    this.settingsNote = '';
    try {
      const result = await this.hub.unsetSetting(item.key);
      this.settingsNote = result.message;
      if (result.outcome === SettingsWriteOutcome.OK) {
        this.generalItemKey = '';
        this.generalItemDraft = '';
        this.generalItemSwitch = false;
      }
    } catch (e) {
      this.settingsNote = `恢复默认失败：${(e as Error).message}`;
    } finally {
      this.settingBusy = false;
    }
  }

  private agentPresetTitle(preset: AgentPresetRow): ResourceStr {
    if (presetIsBundled(preset) && !preset.name) {
      if (preset.id === 'standard') { return $r('app.string.agent_mode_standard'); }
      if (preset.id === 'chat') { return $r('app.string.agent_mode_chat'); }
      if (preset.id === 'minimal') { return $r('app.string.agent_mode_minimal'); }
      if (preset.id === 'ptc') { return $r('app.string.agent_mode_ptc'); }
      if (preset.id === 'cordis') { return $r('app.string.agent_mode_cordis'); }
    }
    return preset.name || preset.id;
  }

  private canSetDefaultAgent(preset: AgentPresetRow): boolean {
    const item: SettingItem | undefined = this.findSettingItem('agent-preset-registry.selectedDefault');
    const coding: boolean = presetIsBundled(preset) && (preset.id === 'ptc' || preset.id === 'minimal');
    return !preset.broken && !preset.isDefault && preset.id.length > 0 && item !== undefined && item.hostWritable && !item.readOnly &&
      (!coding || this.showCodeWork);
  }

  private async setDefaultAgent(preset: AgentPresetRow): Promise<void> {
    if (this.settingBusy || !this.canSetDefaultAgent(preset)) { return; }
    const host: string = this.activeHostId;
    this.settingBusy = true;
    try {
      const result = await this.hub.writeSetting('agent-preset-registry.selectedDefault', preset.id);
      if (host !== this.activeHostId) { return; }
      if (result.outcome === SettingsWriteOutcome.OK || result.outcome === SettingsWriteOutcome.CONFLICT) {
        await this.hub.refreshAgentPresets();
      }
      if (host === this.activeHostId && this.settingsTab === 'presets') {
        const applied: boolean = this.hub.snapshot().presets.some((row: AgentPresetRow) =>
          row.id === preset.id && row.isDefault);
        this.settingsNote = result.outcome === SettingsWriteOutcome.OK
          ? localized(getContext(this), applied ? $r('app.string.agent_default_ok') : $r('app.string.agent_default_check'))
          : result.message;
      }
    } catch (err) {
      if (host === this.activeHostId && this.settingsTab === 'presets') {
        this.getUIContext().getPromptAction().showToast({ message: $r('app.string.chat_preset_error') });
      }
    } finally {
      this.settingBusy = false;
    }
  }

  private startCopyPreset(preset: AgentPresetRow): void {
    this.presetFromId = preset.id;
    this.presetCopyId = `${preset.id}-copy`;
    this.presetCopyName = `${preset.name.length > 0 ? preset.name : preset.id} 副本`;
    this.clearPresetPreview();
    this.settingsNote = '';
  }

  private async confirmCopyPreset(): Promise<void> {
    const id: string = this.presetCopyId.trim();
    const name: string = this.presetCopyName.trim();
    const note: ActionNotice = await this.hub.copyAgentPreset(this.presetFromId, id, name);
    if (note.code === 'preset.copied') {
      this.settingsNote = `已复制预设：${name}`;
      this.presetFromId = '';
    } else {
      const reason: string = note.params['reason'] ?? note.code;
      this.settingsNote = `复制预设失败：${reason}`;
    }
  }

  private clearPresetPreview(): void {
    this.presetReadGeneration++;
    this.presetViewId = '';
    this.presetViewText = '';
  }

  private async viewPreset(preset: AgentPresetRow): Promise<void> {
    const generation: number = ++this.presetReadGeneration;
    this.presetViewId = preset.id;
    this.presetViewText = '正在读取预设内容…';
    const text: string = await this.hub.readAgentPreset(preset.id);
    if (generation !== this.presetReadGeneration || this.presetViewId !== preset.id) {
      return;
    }
    const clipped: string = text.length > 4000 ? `${text.substring(0, 4000)}…` : text;
    this.presetViewText = clipped.length > 0 ? clipped : '没有读取到预设内容。';
  }

  private async diagnoseNow(): Promise<void> {
    this.diagnosticsNote = '正在运行诊断…';
    try {
      await this.hub.diagnose();
      this.diagnosticsNote = '诊断检查已完成，结果已记录到运行日志。';
    } catch (e) {
      this.diagnosticsNote = `诊断失败：${(e as Error).message}`;
    }
  }

  private commandSheetKey: string = '';
  private commandSheetGeneration: number = -1;
  private chosenCommands: WeakMap<MobileTextDraft, CommandCandidate> = new WeakMap<MobileTextDraft, CommandCandidate>();

  private currentCommandTarget(sid: string, generation: number): boolean {
    const snapshot = this.hub.snapshot();
    return this.active && this.detailOpen && !this.connectBusy && !this.dictationActive()
      && generation === this.connectGeneration && this.activeHostId === this.composerHost
      && sid.length > 0 && sid === this.composerSession && sid === this.snap.selectedSessionId
      && sid === snapshot.selectedSessionId && !snapshot.subagentParentId && !this.snap.subagentParentId;
  }

  /** /model 和 /file 来自客户端。手机也接受中文菜单名；权限和反馈只打开安全的本地入口。 */
  private localCommand(token: string, cmd?: CommandCandidate): string {
    if (token === '/export' || token === '/导出' || cmd?.definitionId === '@deepseek-ai/dsh-session-log-export') {
      return 'export';
    }
    if (token === '/model' || token === '/模型') { return 'model'; }
    if (token === '/file' || token === '/文件') { return 'file'; }
    if (token === '/feedback' || token === '/反馈' ||
      cmd?.definitionId === '@deepseek-ai/dsh-command-feedback') { return 'feedback'; }
    if (token === '/permission' || token === '/权限' ||
      cmd?.definitionId === '@deepseek-ai/dsh-permission-presets') { return 'permission'; }
    return '';
  }

  private localCommandItems(): CommandCandidate[] {
    const ctx = getContext(this);
    const items: CommandCandidate[] = [
      { name: '/file', args: '', detail: localized(ctx, $r('app.string.mobile_local_command_file')) },
      { name: '/model', args: '', detail: localized(ctx, $r('app.string.mobile_local_command_model')) },
      { name: '/permission', args: '', detail: localized(ctx, $r('app.string.mobile_local_command_permission')) },
      { name: '/feedback', args: '', detail: localized(ctx, $r('app.string.mobile_local_command_feedback')) },
      { name: '/export', args: '', detail: localized(ctx, $r('app.string.mobile_export_hint')) }
    ];
    if (this.snap.commandsFor === this.composerSession) {
      for (const cmd of this.snap.commands) {
        if (!this.localCommand(cmd.name, cmd)) { items.push(cmd); }
      }
    }
    return items;
  }

  private openLocalCommand(local: string, typed: string = ''): void {
    if (local !== 'feedback' && typed.length > this.commandToken(typed).length) {
      this.notice = localized(getContext(this), local === 'permission'
        ? $r('app.string.mobile_local_permission_args') : $r('app.string.mobile_command_no_args'));
      return;
    }
    const snapshot = this.hub.snapshot();
    if (typed && local !== 'file' && snapshot.attachments.length > 0) {
      this.notice = localized(getContext(this), $r('app.string.mobile_command_no_files'));
      return;
    }
    if (local === 'feedback') {
      if (!this.currentCommandTarget(this.composerSession, this.connectGeneration) ||
        (this.sheet && this.sheet !== 'commands')) { return; }
      this.feedbackTicket++;
      this.feedbackSession = this.composerSession;
      this.feedbackGeneration = this.connectGeneration;
      this.actionHost = this.snap.sessionActionHost;
      this.feedbackDraft = typed ? this.sessionInput : undefined;
      this.feedbackDraftVersion = this.sessionInput.version;
      const note = typed.substring(this.commandToken(typed).length).trim();
      this.selectedFeedback = { messageId: '', rating: '', category: '', version: '', note: note };
      this.notice = '';
      this.showSheet('sessionFeedback');
      return;
    }
    if (local === 'model' && (snapshot.sessionModelSelectable === false || this.snap.sessionModelSelectable === false)) {
      this.notice = localized(getContext(this), $r('app.string.mobile_command_unavailable'));
      return;
    }
    if (local === 'export') {
      // 保存成功后再确认原输入；切换主机、用户取消或下载失败时保持草稿。
      this.openSessionExport(true, typed.length > 0);
      return;
    }
    // 只消费本次输入的完整命令。菜单打开面板时保留已有正文、附件与未提交的命令。
    if (typed) {
      this.chosenCommands.delete(this.sessionInput);
      this.acknowledgeSessionInput(this.sessionInput, this.sessionInput.version);
    }
    this.notice = '';
    if (local === 'model') {
      this.openModelSheet('session');
    } else if (local === 'permission') {
      this.openPermissionSheet('session');
    } else if (local === 'file') {
      if (this.sheet === 'commands') { this.closeSheet(); }
      this.addAttachment().catch((_err: Object) => {});
    }
  }

  private openCommandsSheet(): void {
    if (this.sending || this.attachBusy || !this.currentCommandTarget(this.composerSession, this.connectGeneration)) {
      return;
    }
    this.commandSheetKey = this.composerKey;
    this.commandSheetGeneration = this.connectGeneration;
    this.notice = '';
    this.flushSnapshotNow();
    this.showSheet('commands');
    this.hub.refreshCommands().catch((_err: Object): void => {
      if (this.sheet === 'commands' && this.commandSheetKey === this.composerKey) {
        this.notice = localized(getContext(this), $r('app.string.mobile_command_unavailable'));
      }
    });
  }

  private chooseCommand(cmd: CommandCandidate): void {
    if (this.sheet !== 'commands' || this.sending || this.attachBusy || this.composerKey !== this.commandSheetKey ||
      !this.currentCommandTarget(this.composerSession, this.commandSheetGeneration)) {
      return;
    }
    const local = this.localCommand(cmd.name, cmd);
    if (local) {
      const draft = this.sessionInput.text.trim();
      this.openLocalCommand(local, this.commandToken(draft) === cmd.name ? draft : '');
      return;
    }
    const current: CommandCandidate | undefined = this.findCommandForText(cmd.name);
    if (current === undefined || current.name !== cmd.name || current.definitionId !== cmd.definitionId) {
      this.notice = localized(getContext(this), $r('app.string.mobile_command_unavailable'));
      return;
    }
    const draft: string = this.sessionInput.text;
    const filled: boolean = this.commandToken(draft.trimStart()) === cmd.name;
    if (!current.acceptsInput && draft.trim().length > 0 && !filled) {
      this.notice = localized(getContext(this), $r('app.string.mobile_command_no_args'));
      return;
    }
    if (!current.acceptsAttachments && this.hub.snapshot().attachments.length > 0) {
      this.notice = localized(getContext(this), $r('app.string.mobile_command_no_files'));
      return;
    }
    if (!filled) {
      this.sessionInput.edit(`${cmd.name} ${draft}`);
      this.syncEditor();
      if (this.mobileDraftStore !== undefined) {
        this.persistMobileDraft(this.sessionInput);
      }
    }
    this.chosenCommands.set(this.sessionInput, current);
    const hint: string = cmd.args.trim();
    this.closeSheet();
    this.notice = hint.length > 0
      ? `已填入 ${cmd.name}（参数：${hint}），补充后发送即可执行`
      : `已填入 ${cmd.name}，发送即可执行`;
  }

  private messageSessionCurrent(key: string, generation: number): boolean {
    return this.active && this.detailOpen && !this.connectBusy && this.composerKey === key && generation === this.connectGeneration
      && this.activeHostId === this.composerHost && this.composerSession.length > 0
      && this.snap.selectedSessionId === this.composerSession && this.hub.snapshot().selectedSessionId === this.composerSession;
  }

  private openFilesSheet(link?: MobileFileLink): void {
    if (!this.messageSessionCurrent(this.composerKey, this.connectGeneration)) {
      return;
    }
    this.notice = '';
    this.filesOwner = this.composerKey;
    this.filesGeneration = this.connectGeneration;
    this.fileLinkLine = link?.line ?? 0;
    this.hub.closeFilePreview();
    this.showSheet('files');
    if (link !== undefined) {
      this.hub.locateWorkspaceFile(link.path, this.composerSession).catch((_err: Object) => {});
    } else {
      this.hub.openWorkspace(this.composerSession).catch((_err: Object) => {});
    }
  }

  private fileLinkAction(): (target: MobileFileLink) => void {
    const key: string = this.composerKey;
    const generation: number = this.connectGeneration;
    const root: string = this.messageWorkspace;
    return (target: MobileFileLink): void => {
      if (root && root === this.messageWorkspace && this.messageSessionCurrent(key, generation)) {
        this.openFilesSheet(target);
      }
    };
  }

  private toolFileTarget(item: TrajectoryItem): MobileFileLink | undefined {
    if (item.kind === TrajectoryKind.DELIVERABLE && !isChangeRecordItem(item)) {
      return resolveMobileFileLink(item.fileName, this.messageWorkspace);
    }
    if (item.kind !== TrajectoryKind.TOOL || item.toolState !== ToolState.SUCCESS) {
      return undefined;
    }
    return resolveToolFileLink(item.toolName, item.toolArgs, this.messageWorkspace);
  }

  private locateToolFile(item: TrajectoryItem): void {
    if (this.snap.trajectory.indexOf(item) < 0) {
      return;
    }
    const target: MobileFileLink | undefined = this.toolFileTarget(item);
    if (target !== undefined) {
      this.openFilesSheet(target);
    }
  }

  /** 收拢本轮交付物；同一路径按 WebUI 规则以后一次声明覆盖，保留首次出现顺序。 */
  private appendDeliverables(entry: ConversationEntry, item: TrajectoryItem): void {
    if (item.presentedTurn !== undefined && item.presentedTurn >= 0) {
      entry.presentedTurn = item.presentedTurn;
    }
    const documents: PresentedDocument[] | undefined = item.presentedDocuments;
    if (documents === undefined) {
      return;
    }
    for (let i: number = 0; i < documents.length; i++) {
      const doc: PresentedDocument = documents[i];
      if (doc.path.trim().length === 0) {
        continue;
      }
      const description: string = typeof doc.description === 'string' ? doc.description : '';
      let found: number = -1;
      for (let j: number = 0; j < entry.deliverables.length; j++) {
        if (entry.deliverables[j].path === doc.path) {
          found = j;
          break;
        }
      }
      const next: PresentedDocument = { path: doc.path, description: description };
      if (found >= 0) {
        entry.deliverables[found] = next;
      } else {
        entry.deliverables.push(next);
      }
    }
  }

  /**
   * 同一真实轮次只保留一个锚点：真正的 workspace/changes 永远优先；仅工具回执时保留最新 toolChangeSeq。
   * 返回是否实际发生变化，供聚合缓存判定行键。
   */
  private appendChangeAnchor(entry: ConversationEntry, seq: number, turn: number, toolOnly: boolean): boolean {
    if (!Number.isSafeInteger(turn) || turn < 1) {
      return false;
    }
    if (!Number.isSafeInteger(seq) || seq < (toolOnly ? 1 : 0)) {
      return false;
    }
    for (let i = 0; i < entry.changes.length; i++) {
      if (entry.changes[i].turn !== turn) {
        continue;
      }
      const prior: TurnChangeAnchor = entry.changes[i];
      if (prior.toolOnly) {
        if (!toolOnly) {
          entry.changes[i] = { seq: seq, turn: turn, toolOnly: false };
          return true;
        }
        if (seq > prior.seq) {
          entry.changes[i] = { seq: seq, turn: turn, toolOnly: true };
          return true;
        }
        return false;
      }
      if (toolOnly) {
        return false;
      }
      if (seq > prior.seq) {
        entry.changes[i] = { seq: seq, turn: turn, toolOnly: false };
        return true;
      }
      return false;
    }
    let insertAt: number = entry.changes.length;
    for (let i = 0; i < entry.changes.length; i++) {
      if (entry.changes[i].turn > turn) {
        insertAt = i;
        break;
      }
    }
    const anchor: TurnChangeAnchor = { seq: seq, turn: turn, toolOnly: toolOnly };
    if (insertAt >= entry.changes.length) {
      entry.changes.push(anchor);
    } else {
      entry.changes.splice(insertAt, 0, anchor);
    }
    return true;
  }

  private deliverableSessionCurrent(key: string, generation: number, workspace: string): boolean {
    return workspace.length > 0 && workspace === this.messageWorkspace
      && this.messageSessionCurrent(key, generation);
  }

  private deliverablePathAllowed(entryId: string, path: string): boolean {
    const entries: ConversationEntry[] = this.conversationEntries();
    for (let i: number = 0; i < entries.length; i++) {
      if (entries[i].id !== entryId) {
        continue;
      }
      const files: PresentedDocument[] = entries[i].deliverables;
      for (let j: number = 0; j < files.length; j++) {
        if (files[j].path === path) {
          return true;
        }
      }
      return false;
    }
    return false;
  }

  private deliverableCanLocateAction(): (path: string) => boolean {
    const key: string = this.composerKey;
    const generation: number = this.connectGeneration;
    const workspace: string = this.messageWorkspace;
    return (path: string): boolean => {
      if (!this.deliverableSessionCurrent(key, generation, workspace)) {
        return false;
      }
      return resolveMobileFileLink(path, workspace) !== undefined;
    };
  }

  private deliverableLocateAction(entry: ConversationEntry): (path: string) => void {
    const key: string = this.composerKey;
    const generation: number = this.connectGeneration;
    const workspace: string = this.messageWorkspace;
    const entryId: string = entry.id;
    return (path: string): void => {
      if (!this.deliverableSessionCurrent(key, generation, workspace)) {
        return;
      }
      if (!this.deliverablePathAllowed(entryId, path)) {
        return;
      }
      const link: MobileFileLink | undefined = resolveMobileFileLink(path, workspace);
      if (link !== undefined) {
        this.openFilesSheet(link);
      }
    };
  }

  /** 仅当前会话最新回合贴底且未手动阅读时，展开交付物后按帧跟随底部，避免收起按钮被输入区遮挡。 */
  private deliverableFollowAllowed(key: string, generation: number, entryId: string): boolean {
    if (!this.messageSessionCurrent(key, generation)) {
      return false;
    }
    if (!this.appForegroundActive || !this.detailAtBottom || this.detailScrolling ||
      this.historyTouch || this.historyGesture || this.jumpAnchorId.length > 0) {
      return false;
    }
    return entryId.length > 0 && entryId === this.latestAssistantId;
  }

  private deliverableToggleAction(entry: ConversationEntry): (expanding: boolean) => void {
    const key: string = this.composerKey;
    const generation: number = this.connectGeneration;
    const entryId: string = entry.id;
    return (expanding: boolean): void => {
      if (!expanding || !this.deliverableFollowAllowed(key, generation, entryId)) {
        return;
      }
      this.scrollConversationToBottom(true);
    };
  }

  private tapFileNode(node: FileNode): void {
    if (this.sheet !== 'files' || !this.messageSessionCurrent(this.filesOwner, this.filesGeneration) || this.snap.fileLoading) {
      return;
    }
    if (node.kind === NodeKind.DIRECTORY) {
      this.hub.toggleDirectory(node.path).catch((_err: Object) => {});
    } else {
      const line: number = node.path === this.snap.fileFocusPath ? Math.max(1, this.fileLinkLine) : 1;
      this.hub.openFile(node.path, node.name, line).catch((_err: Object) => {});
    }
  }

  private async saveWorkspaceOriginal(): Promise<void> {
    const page = this.snap.filePreview;
    const owner = this.filesOwner;
    const generation = this.filesGeneration;
    const current = (): boolean => this.sheet === 'files' && this.messageSessionCurrent(owner, generation) &&
      this.hub.snapshot().filePreview === page;
    if (!page || page.note || this.attachBusy || this.sending || this.snap.fileLoading || !current()) { return; }
    this.attachBusy = true;
    let writing = false;
    try {
      const data = await this.hub.workspaceOriginal(page);
      if (!current()) { return; }
      if (!data || data.byteLength !== page.size || data.buffer.byteLength !== page.size) {
        this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_files_read_failed') });
        return;
      }
      const context = this.getUIContext().getHostContext();
      if (!context) { return; }
      const view = new picker.DocumentViewPicker(context);
      const uris = await view.save({ newFileNames: [page.name] });
      if (!current() || uris.length !== 1 || !uris[0]) { return; }
      writing = true;
      const buffer = data.buffer;
      if (!(buffer instanceof ArrayBuffer)) { return; }
      const saved = await writeExport(uris[0], buffer, current);
      if (current()) {
        this.getUIContext().getPromptAction().showToast({ message: saved
          ? $r('app.string.mobile_files_saved') : $r('app.string.mobile_export_save_failed') });
      }
    } catch (err) {
      if (current()) {
        this.getUIContext().getPromptAction().showToast({ message: writing
          ? $r('app.string.mobile_export_save_failed') : $r('app.string.mobile_files_read_failed') });
      }
    } finally {
      this.attachBusy = false;
    }
  }

  private async attachPreviewFile(): Promise<void> {
    const page: FilePreview | undefined = this.snap.filePreview;
    const generation: number = this.filesGeneration;
    const owner: string = this.filesOwner;
    if (this.sheet !== 'files' || !this.messageSessionCurrent(owner, generation) || this.attachBusy ||
      this.sending || !page || page.note || this.snap.fileLoading) {
      return;
    }
    this.attachBusy = true;
    const targetDraft: MobileTextDraft = this.sessionInput;
    const draftHost: string = this.composerHost;
    const draftSession: string = this.composerSession;
    try {
      const result: AttachOutcome = await this.hub.attachWorkspaceFile(page.path, page.name, page.size);
      if (result.ok) {
        this.noteSessionDraftAttachmentAdded(targetDraft, draftHost, draftSession);
      }
      if (this.sheet === 'files' && this.messageSessionCurrent(owner, generation) && this.snap.filePreview?.path === page.path) {
        if (result.ok) {
          this.closeSheet();
        } else {
          this.getUIContext().getPromptAction().showToast({ message: result.reason });
        }
      }
    } catch (err) {
      if (this.sheet === 'files' && this.messageSessionCurrent(owner, generation)) {
        this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_files_attach_failure') });
      }
    } finally {
      this.attachBusy = false;
    }
  }

  private pageFile(line: number): void {
    const page: FilePreview | undefined = this.snap.filePreview;
    if (this.sheet !== 'files' || !this.messageSessionCurrent(this.filesOwner, this.filesGeneration)
      || !page || this.snap.fileLoading || (page.nextLine !== line && page.previousLine !== line)) {
      return;
    }
    this.hub.openFile(page.path, page.name, line, true).catch((_err: Object) => {});
  }

  private onComposerChip(kind: string): void {
    if (kind === 'model') {
      this.openModelSheet();
    } else if (kind === 'permission') {
      this.openPermissionSheet('session');
    } else if (kind === 'commands') {
      this.openCommandsSheet();
    } else if (kind === 'terminal') {
      if (this.detailOpen && this.snap.selectedSessionId && this.snap.selectedSessionId === this.hub.snapshot().selectedSessionId) {
        this.notice = '';
        this.showSheet('terminal');
      }
    } else if (kind === 'files') {
      this.openFilesSheet();
    } else if (kind === 'attach') {
      this.addAttachment().catch((_err: Object) => {});
    } else if (kind === 'camera') {
      this.addPhoto().catch((_err: Object) => {});
    } else if (kind === 'image') {
      this.addAttachment(true).catch((_err: Object) => {});
    } else if (kind === 'goal') {
      this.openSessionGoalEditor();
    } else if (kind === 'plan') {
      this.togglePlan().catch((_err: Object) => {});
    }
  }

  private openComposerSheet(): void {
    this.notice = '';
    this.showSheet('composer');
    this.startComposerReveal();
  }

  private startComposerReveal(): void {
    if (this.composerRevealTimer >= 0) {
      clearInterval(this.composerRevealTimer);
      this.composerRevealTimer = -1;
    }
    this.composerRevealStep = 0;
    this.composerRevealTimer = setInterval((): void => {
      if (this.composerRevealStep >= 6) {
        clearInterval(this.composerRevealTimer);
        this.composerRevealTimer = -1;
        return;
      }
      this.composerRevealStep = this.composerRevealStep + 1;
    }, 46);
  }

  private startSheetReveal(): void {
    if (this.sheetRevealTimer >= 0) {
      clearTimeout(this.sheetRevealTimer);
      this.sheetRevealTimer = -1;
    }
    this.sheetReveal = false;
    this.sheetRevealTimer = setTimeout((): void => {
      this.sheetReveal = true;
      this.sheetRevealTimer = -1;
    }, 60);
  }

  private stopSheetReveal(): void {
    if (this.sheetRevealTimer >= 0) {
      clearTimeout(this.sheetRevealTimer);
      this.sheetRevealTimer = -1;
    }
  }

  private composerRevealOpacity(index: number): number {
    return this.composerRevealStep > index ? 1 : 0;
  }

  private composerRevealOffset(index: number): number {
    return this.composerRevealStep > index ? 0 : 18;
  }

  private homeComposerAttachmentExtra(): number {
    return this.homeInput.files.length > 0 ? 102 : 0;
  }

  private homeComposerChipExtra(): number {
    return this.homeInput.plan || this.homeInput.goal.length > 0 || this.homeInput.agentPreset.length > 0 ? 46 : 0;
  }

  /** 首页是否在原生界面中可见：详情页、其他根页签和非激活期间不跟随键盘重排。 */
  private homeLayoutVisible(): boolean {
    return this.active && this.tab === TAB_HOME && !this.detailOpen;
  }

  /** 只有可见首页才按键盘切换紧凑布局，隐藏首页不响应详情页的键盘通知。 */
  private compactHome(): boolean {
    return this.shortHomeViewport || (this.homeLayoutVisible() && this.imeLayoutOpen());
  }

  /** 首页可见时才把实测高度落到状态；隐藏期间只记录高度，回到首页时补偿一次。 */
  private syncHomeViewportCompact(nextHeight: number = -1): void {
    if (nextHeight > 0) {
      this.homeViewportHeight = nextHeight;
    }
    if (!this.homeLayoutVisible() || this.homeViewportHeight <= 0) {
      return;
    }
    const shortViewport: boolean = compactHomeViewport(this.homeViewportHeight, false);
    if (this.shortHomeViewport !== shortViewport) {
      this.shortHomeViewport = shortViewport;
    }
  }

  /** 紧凑布局减少输入高度和 10vp 工具条间距；软键盘展开时保留可查看多行的输入高度。 */
  private homeComposerInputHeight(): number {
    if (!this.compactHome()) {
      return 88;
    }
    return this.homeLayoutVisible() && this.imeLayoutOpen() ? HOME_COMPOSER_INPUT_IME_HEIGHT : 52;
  }

  private homeComposerInputExtra(): number {
    return this.homeComposerInputHeight() - (this.compactHome() ? 52 : 88);
  }

  private homeComposerBlockHeight(): number {
    return (this.compactHome() ? 198 : 244) + this.homeComposerInputExtra()
      + this.homeComposerAttachmentExtra() + this.homeComposerChipExtra();
  }

  private homeComposerBarHeight(): number {
    return this.compactHome() ? this.homeComposerBlockHeight() + 30 : 340 + this.homeComposerAttachmentExtra();
  }

  private homeCanSend(): boolean {
    if (this.homeInput.restoredNeedsAttachments) { return false; }
    return (this.homeInput.text.trim().length > 0 || this.homeInput.files.length > 0
      || this.homeInput.goal.trim().length > 0)
      && !(this.dictation !== undefined && this.dictationActive())
      && !this.homeAttachBusy && !this.connectBusy && this.composerHost === this.activeHostId
      && !this.sending && this.snap.phase === HubPhase.LIVE;
  }

  private importRoot(home: boolean): string {
    if (this.activeHostId || this.composerHost || this.connectBusy) {
      return '';
    }
    const local: string = this.localWorkspacePath();
    if (home) {
      return this.selectedWorkspacePath || local;
    }
    const sid: string = this.composerSession;
    const current: SessionListItem | undefined = this.hub.snapshot().sessions.find((item: SessionListItem): boolean => item.id === sid);
    return current?.cwd ?? '';
  }

  private async offerDocumentCopy(file: PickedFile, home: boolean): Promise<boolean> {
    if (!importableDocument(file.name) || this.activeHostId || this.composerHost) {
      return true;
    }
    const root: string = this.importRoot(home);
    if (!root) {
      return true;
    }
    const generation: number = this.connectGeneration;
    const sid: string = this.composerSession;
    const draft: MobileTextDraft = home ? this.homeInput : this.sessionInput;
    const current = (): boolean => {
      return this.active && !this.activeHostId && !this.composerHost && generation === this.connectGeneration
        && root === this.importRoot(home) && (home ? this.tab === TAB_HOME && !this.detailOpen && draft === this.homeInput
          : this.detailOpen && draft === this.sessionInput && sid === this.composerSession && sid === this.hub.snapshot().selectedSessionId);
    };
    if (!current()) {
      return false;
    }
    const choice: number = await new Promise<number>((resolve: (value: number) => void) => {
      this.getUIContext().showAlertDialog({
        title: $r('app.string.mobile_import_title'),
        message: $r('app.string.mobile_import_message', file.name, root),
        cancel: (): void => { resolve(-1); },
        primaryButton: { value: $r('app.string.mobile_import_skip'), action: (): void => { resolve(0); } },
        secondaryButton: { value: $r('app.string.mobile_import_copy'), action: (): void => { resolve(1); } }
      });
    });
    if (!current() || choice < 0) {
      return false;
    }
    if (choice === 1) {
      const name: string = await importDocumentCopy(root, file, current);
      if (!current()) {
        return false;
      }
      if (!name) {
        this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_import_failed') });
      } else {
        file.workspaceCopy = name;
        file.workspaceRoot = root;
      }
    }
    return true;
  }

  /** 仅接受工作区内规范相对路径的办公文档引用：拒绝绝对与私有路径、穿越段、控制符、双向伪装和反斜线。 */
  private safeWorkspaceDocument(raw: string | undefined): string {
    if (raw === undefined) {
      return '';
    }
    const path: string = raw;
    if (path.length === 0 || path.length > 4096 || path.startsWith('/') || path.startsWith('~') ||
      /[\\:?*\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/.test(path)) {
      return '';
    }
    const parts: string[] = path.split('/');
    for (let i = 0; i < parts.length; i++) {
      const part: string = parts[i];
      if (part.length === 0 || part.startsWith('.') || part.trim() !== part || part.endsWith('.')) {
        return '';
      }
    }
    const leaf: string = parts[parts.length - 1];
    const dot: number = leaf.lastIndexOf('.');
    if (dot <= 0) {
      return '';
    }
    const ext: string = leaf.substring(dot + 1).toLowerCase();
    if (ext !== 'docx' && ext !== 'xlsx' && ext !== 'pptx' && ext !== 'pdf') {
      return '';
    }
    return path;
  }

  /** 仅附上用户在这个工作区明确导入的副本名或主动添加的文档相对路径，不发送目录、绝对路径、文件 URI 或自动拼接命令。 */
  private documentPrompt(text: string, copies: string[], documents?: string[]): string {
    let result: string = text;
    const docs: string[] = documents ?? [];
    const count: number = Math.max(copies.length, docs.length);
    for (let i = 0; i < count; i++) {
      const name: string = i < copies.length ? copies[i] : '';
      if (/^DSHM-[A-Za-z0-9-]{8,64}\.(pdf|docx|xlsx|pptx)$/.test(name)) {
        result += '\n' + getContext(this).resourceManager.getStringSync($r('app.string.mobile_import_ref').id, i + 1, name);
      }
      const document: string = i < docs.length ? this.safeWorkspaceDocument(docs[i]) : '';
      if (document.length > 0) {
        result += '\n' + getContext(this).resourceManager.getStringSync(
          $r('app.string.mobile_workspace_document_ref').id, i + 1, JSON.stringify('./' + document));
      }
    }
    return result;
  }

  private workspaceAttachHint(): boolean {
    const page: FilePreview | undefined = this.snap.filePreview;
    return page !== undefined && page.note.length === 0 && this.activeHostId.length === 0 &&
      this.composerHost.length === 0 && this.safeWorkspaceDocument(page.path).length > 0;
  }

  private addHomeStaged(picked: PickedFile): void {
    const next: PickedFile[] = this.homeInput.files.slice();
    next.push(picked);
    this.getUIContext().animateTo({ curve: curves.springMotion(0.34, 0.86) }, (): void => {
      this.homeInput.markEdited();
      this.homeInput.restoredNeedsAttachments = false;
      this.homeInput.files = next;
      if (this.mobileDraftStore !== undefined) {
        this.persistMobileDraft(this.homeInput);
      }
    });
    this.notice = `已添加「${picked.name}」`;
  }

  private removeHomeStaged(index: number): void {
    if (index < 0 || index >= this.homeInput.files.length) {
      return;
    }
    const next: PickedFile[] = this.homeInput.files.slice();
    next.splice(index, 1);
    this.getUIContext().animateTo({ duration: 240, curve: Curve.EaseOut }, (): void => {
      this.homeInput.markEdited();
      this.homeInput.restoredNeedsAttachments = false;
      this.homeInput.files = next;
      if (this.mobileDraftStore !== undefined) {
        this.persistMobileDraft(this.homeInput);
      }
    });
  }

  private async pickHomeStaged(kind: string): Promise<void> {
    if (this.homeAttachBusy) {
      return;
    }
    this.closeSheet();
    const target: MobileHomeDraft = this.homeInput;
    this.homeAttachBusy = true;
    this.systemPickerActive = true;
    try {
      const ctx: common.UIAbilityContext = getContext(this) as common.UIAbilityContext;
      let picked: PickedFile;
      if (kind === 'file') {
        picked = await pickDocument(ctx);
      } else if (kind === 'image') {
        picked = await pickImage(ctx);
      } else {
        picked = await takePhoto(ctx);
      }
      this.systemPickerActive = false;
      if (picked.outcome === PickOutcome.CANCELLED) {
        return;
      }
      if (picked.outcome === PickOutcome.TOO_LARGE || picked.outcome === PickOutcome.FAILED) {
        this.notice = picked.reason.length > 0 ? picked.reason : '选择失败';
        return;
      }
      if (kind === 'image' && picked.mediaType.indexOf('image/') !== 0) {
        picked.mediaType = 'image/jpeg';
      }
      if (this.homeInput === target && await this.offerDocumentCopy(picked, true) && this.homeInput === target) {
        this.addHomeStaged(picked);
      }
    } catch (e) {
      this.notice = '添加内容失败';
    } finally {
      this.homeAttachBusy = false;
      this.systemPickerActive = false;
      this.syncPendingSheet();
      this.scheduleComposerFocusRestore(COMPOSER_FOCUS_RESTORE_DELAY_MS);
    }
  }

  private toggleHomePlanNext(): void {
    const next: boolean = !this.homeInput.plan;
    this.homeInput.plan = next;
    this.closeSheet();
    this.notice = next ? '已开启计划模式：新会话会先规划再执行' : '已关闭计划模式';
  }

  private openSessionGoalEditor(): void {
    if (!this.detailOpen || this.snap.selectedSessionId.length === 0) {
      return;
    }
    this.goalRequest++;
    this.goalSession = this.snap.selectedSessionId;
    this.goalHost = this.activeHostId;
    this.goalGeneration = this.connectGeneration;
    this.editingGoalId = this.snap.goalText ? this.snap.goalId : '';
    this.editingGoalRevision = this.snap.goalRevision;
    this.goalRoundsDraft = this.editingGoalId && this.snap.goalMaxRounds > 0 ? String(this.snap.goalMaxRounds) : '';
    this.homeGoalDraft = this.snap.goalText;
    this.showSheet('sessionGoal');
  }

  private currentGoalEditor(request: number): boolean {
    return this.sheet === 'sessionGoal' && request === this.goalRequest
      && this.goalGeneration === this.connectGeneration && this.goalHost === this.activeHostId
      && this.detailOpen && this.goalSession.length > 0 && this.goalSession === this.snap.selectedSessionId
      && this.goalSession === this.hub.snapshot().selectedSessionId;
  }

  private goalEditorStale(): boolean {
    if (this.sheet !== 'sessionGoal') {
      return false;
    }
    return this.editingGoalId.length === 0 ? this.snap.goalText.length > 0 :
      this.snap.goalId !== this.editingGoalId || this.snap.goalRevision !== this.editingGoalRevision || !this.snap.goalText;
  }

  private goalExhausted(): boolean {
    return this.canResumeGoal() && this.snap.goalMaxRounds > 0 && this.snap.goalRoundsStarted >= this.snap.goalMaxRounds;
  }

  private canResumeGoal(): boolean {
    return this.snap.goalPhase === 'paused' || this.snap.goalPhase === 'blocked'
      || this.snap.goalPhase === 'active' && this.snap.goalActivation === 'disarmed';
  }

  private goalToggleVisible(): boolean {
    return this.snap.goalText.length > 0 && this.snap.goalId.length > 0
      && this.snap.goalPhase !== 'complete';
  }

  private goalHasRoundLimit(): boolean {
    return this.snap.goalMaxRounds > 0;
  }

  private goalProgressText(): string {
    if (!this.goalHasRoundLimit()) {
      return '';
    }
    return `${Math.max(0, this.snap.goalRoundsStarted)}/${this.snap.goalMaxRounds}`;
  }

  private goalCanPause(): boolean {
    return this.snap.goalPhase === 'active' && this.snap.goalActivation === 'armed';
  }

  /** 渲染态只读自身响应式快照，不探测 hub。 */
  private goalWriteBlockedLocal(): boolean {
    if (this.snap.subagentReadOnly || (this.snap.subagentParentId ?? '').length > 0) {
      return true;
    }
    const selected: string = this.snap.selectedSessionId ?? '';
    const archived: string[] = this.snap.archivedSessionIds ?? [];
    return selected.length === 0 || archived.includes(selected);
  }

  private goalWriteBlocked(): boolean {
    return this.goalWriteBlockedIn(this.hub.snapshot());
  }

  private goalWriteBlockedIn(hubSnap: HubSnapshot): boolean {
    if (this.snap.subagentReadOnly || hubSnap.subagentReadOnly) {
      return true;
    }
    if ((this.snap.subagentParentId ?? '').length > 0 || (hubSnap.subagentParentId ?? '').length > 0) {
      return true;
    }
    const selected: string = this.snap.selectedSessionId ?? '';
    const hubSelected: string = hubSnap.selectedSessionId ?? '';
    const archived: string[] = this.snap.archivedSessionIds ?? [];
    const hubArchived: string[] = hubSnap.archivedSessionIds ?? [];
    return selected.length === 0 || hubSelected.length === 0
      || archived.includes(selected) || hubArchived.includes(hubSelected) || hubArchived.includes(selected);
  }

  private goalActionKeyFor(session: string, host: string, generation: number, id: string,
    revision: number): string {
    return `${host.length}:${host}:${generation}:${session.length}:${session}:${id.length}:${id}:${revision}`;
  }

  private goalTogglePending(): boolean {
    const key: string = this.goalActionKeyFor(this.snap.selectedSessionId, this.activeHostId,
      this.connectGeneration, this.snap.goalId, this.snap.goalRevision);
    return key.length > 0 && this.goalActionPendingKeys.indexOf(key) >= 0;
  }

  private goalToggleEnabled(): boolean {
    if (!this.goalToggleVisible() || this.goalEditorStale() || this.goalWriteBlockedLocal()
      || this.sessionGoalBusy || this.goalTogglePending()) {
      return false;
    }
    if (!this.detailOpen || this.activeHostId !== this.composerHost
      || this.snap.selectedSessionId.length === 0) {
      return false;
    }
    return this.canResumeGoal() ? !this.goalExhausted() : this.goalCanPause();
  }

  private goalToggleLabel(): Resource {
    return this.canResumeGoal() ? $r('app.string.mobile_goal_resume') : $r('app.string.mobile_goal_pause');
  }

  private goalToggleHint(): Resource {
    if (this.canResumeGoal()) {
      return this.goalExhausted() ? $r('app.string.mobile_goal_exhausted') : $r('app.string.mobile_goal_resume');
    }
    if (this.snap.goalPhase === 'active' && this.snap.goalActivation !== 'armed') {
      return $r('app.string.mobile_goal_pause_pending');
    }
    return $r('app.string.mobile_goal_pause');
  }

  private goalBarStateLabel(): Resource {
    return this.goalExhausted() ? $r('app.string.mobile_goal_limit_reached') : this.goalStateLabel();
  }

  private goalContextCurrent(session: string, host: string, generation: number): boolean {
    return this.goalContextCurrentIn(this.hub.snapshot(), session, host, generation);
  }

  private goalContextCurrentIn(hubSnap: HubSnapshot, session: string, host: string,
    generation: number): boolean {
    return this.detailOpen && this.activeHostId === host && this.composerHost === host
      && this.connectGeneration === generation && session.length > 0
      && this.snap.selectedSessionId === session && hubSnap.selectedSessionId === session
      && !this.goalWriteBlockedIn(hubSnap);
  }

  private goalRevisionNear(current: number, base: number): boolean {
    return current === base || current === base + 1;
  }

  private goalTargetCurrent(session: string, host: string, generation: number, id: string,
    revision: number): boolean {
    return this.goalTargetCurrentIn(this.hub.snapshot(), session, host, generation, id, revision);
  }

  private goalTargetCurrentIn(hubSnap: HubSnapshot, session: string, host: string, generation: number,
    id: string, revision: number): boolean {
    if (!this.goalContextCurrentIn(hubSnap, session, host, generation)) {
      return false;
    }
    return this.snap.goalId === id && hubSnap.goalId === id
      && this.snap.goalRevision === revision && hubSnap.goalRevision === revision
      && this.snap.goalText.length > 0 && this.snap.goalPhase !== 'complete';
  }

  private goalActionStillOwned(session: string, host: string, generation: number, id: string,
    revision: number): boolean {
    const hubSnap: HubSnapshot = this.hub.snapshot();
    if (!this.goalContextCurrentIn(hubSnap, session, host, generation)) {
      return false;
    }
    return this.snap.goalId === id && hubSnap.goalId === id
      && this.goalRevisionNear(this.snap.goalRevision, revision)
      && this.goalRevisionNear(hubSnap.goalRevision, revision)
      && this.snap.goalText.length > 0 && this.snap.goalPhase !== 'complete';
  }

  private goalClearedStillOwned(session: string, host: string, generation: number, id: string): boolean {
    const hubSnap: HubSnapshot = this.hub.snapshot();
    if (!this.goalContextCurrentIn(hubSnap, session, host, generation)) {
      return false;
    }
    return hubSnap.goalId.length === 0 || hubSnap.goalId === id;
  }

  private goalRoundsValid(): boolean {
    if (this.goalRoundsDraft.length === 0) {
      return true;
    }
    const value: number = Number(this.goalRoundsDraft);
    return Number.isSafeInteger(value) && value > 0
      && (this.sheet !== 'sessionGoal' || !this.editingGoalId || value >= this.snap.goalRoundsStarted);
  }

  private async submitSessionGoal(operation: string = 'save'): Promise<void> {
    const request: number = this.goalRequest;
    const objective: string = this.homeGoalDraft.trim();
    if (this.sessionGoalBusy || this.goalTogglePending() || this.goalWriteBlocked()
      || this.goalEditorStale() || operation === 'resume' && this.goalExhausted()
      || operation === 'save' && (!objective || !this.goalRoundsValid())) {
      return;
    }
    if (!this.currentGoalEditor(request)) {
      this.closeSheet();
      return;
    }
    const id: string = this.editingGoalId;
    const revision: number = this.editingGoalRevision;
    const session: string = this.goalSession;
    const host: string = this.goalHost;
    const generation: number = this.goalGeneration;
    if (id.length > 0 && !this.goalTargetCurrent(session, host, generation, id, revision)) {
      this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_goal_stale') });
      return;
    }
    this.sessionGoalBusy = true;
    try {
      const rounds: number = Number(this.goalRoundsDraft);
      let note: ActionNotice;
      if (!id) {
        note = await this.hub.createGoal(objective, rounds);
      } else if (operation === 'clear') {
        note = await this.hub.clearGoal(id, revision);
      } else if (operation === 'pause') {
        note = await this.hub.pauseGoal(id, revision);
      } else if (operation === 'resume') {
        note = await this.hub.resumeGoal(id, revision);
      } else {
        note = await this.hub.editGoal(objective, id, revision, rounds);
      }
      if (!this.currentGoalEditor(request)) {
        return;
      }
      if (id.length > 0) {
        const owned: boolean = operation === 'clear'
          ? this.goalClearedStillOwned(session, host, generation, id)
          : this.goalActionStillOwned(session, host, generation, id, revision);
        if (!owned) {
          return;
        }
      } else if (!this.goalContextCurrent(session, host, generation)) {
        return;
      }
      const error: string = actionError(note, ['goal.created', 'goal.edited', 'goal.paused', 'goal.resumed', 'goal.cleared']);
      if (error.length > 0) {
        this.getUIContext().getPromptAction().showToast({ message: error });
        return;
      }
      this.closeSheet();
      this.hub.refreshGoal().catch((_err: Object) => {});
    } catch (e) {
      if (this.currentGoalEditor(request) && this.goalContextCurrent(session, host, generation)) {
        this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_add_goal_failed') });
      }
    } finally {
      if (this.goalRequest === request) { this.sessionGoalBusy = false; }
    }
  }

  private async toggleGoalFromBar(): Promise<void> {
    const resume: boolean = this.canResumeGoal();
    if (!this.goalToggleVisible()) {
      return;
    }
    const hubSnap: HubSnapshot = this.hub.snapshot();
    if (this.goalWriteBlockedIn(hubSnap)) {
      return;
    }
    if (resume && this.goalExhausted()) {
      this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_goal_exhausted') });
      return;
    }
    if (!this.goalToggleEnabled()) {
      return;
    }
    const session: string = this.snap.selectedSessionId;
    const host: string = this.activeHostId;
    const generation: number = this.connectGeneration;
    const id: string = this.snap.goalId;
    const revision: number = this.snap.goalRevision;
    if (!this.goalTargetCurrentIn(hubSnap, session, host, generation, id, revision)) {
      return;
    }
    const key: string = this.goalActionKeyFor(session, host, generation, id, revision);
    if (this.goalActionPendingKeys.indexOf(key) >= 0) {
      return;
    }
    const sheet: string = this.sheet;
    this.goalActionPendingKeys.push(key);
    try {
      let note: ActionNotice;
      if (resume) {
        note = await this.hub.resumeGoal(id, revision);
      } else {
        note = await this.hub.pauseGoal(id, revision);
      }
      if (!this.goalActionStillOwned(session, host, generation, id, revision)) {
        return;
      }
      const error: string = actionError(note, [resume ? 'goal.resumed' : 'goal.paused']);
      if (error.length > 0) {
        if (this.sheet === sheet) {
          this.getUIContext().getPromptAction().showToast({ message: error });
        }
        return;
      }
      this.hub.refreshGoal().catch((_err: Object) => {});
    } catch (e) {
      if (this.sheet === sheet && this.goalActionStillOwned(session, host, generation, id, revision)) {
        this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_add_goal_failed') });
      }
    } finally {
      this.goalActionPendingKeys = this.goalActionPendingKeys.filter((item: string): boolean => item !== key);
    }
  }

  private openHomeGoalEditor(): void {
    this.editingGoalId = '';
    this.goalRoundsDraft = this.homeInput.goalRounds > 0 ? String(this.homeInput.goalRounds) : '';
    this.homeGoalDraft = this.homeInput.goal;
    this.showSheet('goal');
  }

  private submitHomeGoal(): void {
    const text: string = this.homeGoalDraft.trim();
    if (text.length === 0) {
      return;
    }
    this.homeInput.goalRounds = Number(this.goalRoundsDraft);
    this.homeInput.goal = text;
    this.homeGoalDraft = '';
    this.closeSheet();
    this.notice = `已设定目标「${text}」，发送后生效`;
  }

  private clearHomeGoal(): void {
    this.homeInput.goalRounds = 0;
    this.homeInput.goal = '';
    this.homeGoalDraft = '';
  }

  private planEnabled(): boolean {
    return this.snap.planPending ? !this.snap.planActive : this.snap.planActive;
  }

  private async togglePlan(): Promise<void> {
    const sid: string = this.snap.selectedSessionId;
    const generation: number = this.connectGeneration;
    if (!sid || !this.detailOpen || this.planSwitchBusy || this.sending || sid !== this.hub.snapshot().selectedSessionId ||
      (this.snap.archivedSessionIds ?? []).includes(sid) ||
      (this.hub.snapshot().archivedSessionIds ?? []).includes(sid) ||
      (this.snap.archivedSessionIds ?? []).includes(this.snap.subagentParentId ?? '') ||
      (this.hub.snapshot().archivedSessionIds ?? []).includes(this.hub.snapshot().subagentParentId ?? '')) {
      return;
    }
    this.planSwitchBusy = true;
    try {
      const note: ActionNotice = await this.hub.executeCommand(this.planEnabled() ? '/plan off' : '/plan');
      const err: string = actionError(note, ['command.executed']);
      if (generation === this.connectGeneration && sid === this.hub.snapshot().selectedSessionId) {
        if (err) {
          this.notice = err;
        } else {
          this.flushSnapshotNow();
        }
      }
    } finally {
      this.planSwitchBusy = false;
    }
  }

  private attachmentMeta(att: PendingAttachment): string {
    return formatBytes(att.bytes);
  }

  private openCaptureTools(home: boolean): void {
    if (home === this.detailOpen || this.attachBusy || this.homeAttachBusy || this.sending) {
      return;
    }
    this.captureGeneration = this.connectGeneration;
    this.captureTarget = home ? this.homeInput : this.sessionInput;
    this.notice = '';
    this.showSheet('capture');
  }

  private startMobileScan(mode: string, home: boolean): void {
    if (this.sheet !== 'capture' || this.captureGeneration !== this.connectGeneration ||
      this.captureTarget !== (home ? this.homeInput : this.sessionInput)) {
      return;
    }
    if (this.scanMode || this.systemPickerActive || this.connectBusy || this.attachBusy || this.homeAttachBusy
      || this.sending || this.dictationActive() || home === this.detailOpen || this.composerHost !== this.activeHostId
      || !home && (!this.composerSession || this.composerSession !== this.hub.snapshot().selectedSessionId)) {
      return;
    }
    if (!mobileScanAvailable(mode)) {
      this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_scan_unsupported') });
      return;
    }
    this.closeSheet();
    this.cancelComposerFocusRestore();
    this.getUIContext().getFocusController().clearFocus();
    this.notice = '';
    this.scanHost = this.activeHostId;
    this.scanGeneration = this.connectGeneration;
    this.scanHome = home;
    this.scanSession = home ? '' : this.composerSession;
    this.scanDraft = home ? this.homeInput : this.sessionInput;
    this.scanRequestId++;
    this.systemPickerActive = true;
    this.homeAttachBusy = home;
    this.attachBusy = !home;
    this.scanMode = mode;
    this.syncPendingSheet();
  }

  private scanCurrent(id: number): boolean {
    return this.active && id === this.scanRequestId && this.scanGeneration === this.connectGeneration
      && this.scanHost === this.activeHostId && this.scanHost === this.composerHost
      && (this.scanHome ? !this.detailOpen && this.tab === TAB_HOME && this.scanDraft === this.homeInput
        : this.detailOpen && this.scanDraft === this.sessionInput && this.scanSession === this.composerSession
          && this.scanSession === this.hub.snapshot().selectedSessionId);
  }

  private cancelMobileScan(): void {
    if (!this.scanDraft) {
      return;
    }
    this.scanRequestId++;
    this.scanDraft = undefined;
    this.scanMode = '';
    this.systemPickerActive = false;
    this.homeAttachBusy = false;
    this.attachBusy = false;
    this.syncPendingSheet();
  }

  private async finishScan(id: number, result: MobileScanResult): Promise<void> {
    if (id !== this.scanRequestId || !this.scanMode) {
      return;
    }
    this.scanMode = '';
    this.systemPickerActive = false;
    this.syncPendingSheet();
    try {
      const draft: MobileTextDraft | undefined = this.scanDraft;
      if (!draft || !this.scanCurrent(id) || result.status === 'cancelled') {
        return;
      }
      if (result.text.length > 0) {
        const separator: string = draft.text.length > 0 && !draft.text.endsWith('\n') ? '\n' : '';
        draft.edit(draft.text + separator + result.text);
        if (!this.scanHome) {
          this.syncEditor();
        }
        if (this.mobileDraftStore !== undefined) {
          this.persistMobileDraft(draft);
        }
      }
      let failed: number = result.failedCount;
      for (let i = 0; i < result.files.length; i++) {
        if (!this.scanCurrent(id)) {
          return;
        }
        const file: PickedFile = result.files[i];
        if (!await this.offerDocumentCopy(file, this.scanHome) || !this.scanCurrent(id)) {
          return;
        }
        if (this.scanHome) {
          this.addHomeStaged(file);
        } else {
          const outcome: AttachOutcome = await this.hub.attachLocalFile(file.name, file.base64,
            file.bytes, file.mediaType, undefined, file.uri, file.workspaceCopy);
          if (outcome.ok) {
            this.noteSessionDraftAttachmentAdded(draft, draft.draftHost, draft.draftSession);
          } else {
            failed++;
          }
        }
      }
      if (!this.scanCurrent(id)) {
        return;
      }
      if (this.mobileDraftStore !== undefined) {
        this.persistMobileDraft(draft);
      }
      if (result.status !== 'ok' || failed > 0) {
        const message: Resource = result.status === 'empty' ? $r('app.string.mobile_scan_empty')
          : result.status === 'unsupported' ? $r('app.string.mobile_scan_unsupported')
          : result.status === 'too-large' ? $r('app.string.mobile_scan_large')
          : failed > 0 ? $r('app.string.mobile_scan_partial', failed) : $r('app.string.mobile_scan_failed');
        this.getUIContext().getPromptAction().showToast({ message: message });
      }
    } catch (err) {
      if (this.scanCurrent(id)) {
        this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_scan_failed') });
      }
    } finally {
      if (id === this.scanRequestId) {
        const restore: boolean = this.scanCurrent(id);
        this.cancelMobileScan();
        if (restore) {
          this.scheduleComposerFocusRestore(COMPOSER_FOCUS_RESTORE_DELAY_MS);
        }
      }
    }
  }

  private async addAttachment(fromGallery: boolean = false): Promise<void> {
    if (this.attachBusy || this.sending || this.connectBusy) {
      return;
    }
    if (this.snap.selectedSessionId.length === 0) {
      this.notice = '请先选择一个会话再添加附件';
      return;
    }
    const generation: number = this.connectGeneration;
    const targetHost: string = this.activeHostId || this.composerHost || '';
    const sid: string = this.snap.selectedSessionId;
    const targetDraft: MobileTextDraft = this.sessionInput;
    const draftHost: string = this.composerHost;
    const draftSession: string = this.composerSession;
    this.attachBusy = true;
    this.systemPickerActive = true;
    try {
      const ctx: common.Context = getContext(this);
      const picked: PickedFile = fromGallery ? await pickImage(ctx) : await pickDocument(ctx);
      this.systemPickerActive = false;
      if (picked.outcome === PickOutcome.CANCELLED) {
        return;
      }
      if (picked.outcome === PickOutcome.TOO_LARGE || picked.outcome === PickOutcome.FAILED) {
        if (generation === this.connectGeneration && sid === this.hub.snapshot().selectedSessionId) {
          this.notice = picked.reason.length > 0 ? picked.reason : '选择文件失败';
        }
        return;
      }
      if (generation !== this.connectGeneration || sid !== this.hub.snapshot().selectedSessionId) {
        return;
      }
      if (!fromGallery && (!await this.offerDocumentCopy(picked, false) || generation !== this.connectGeneration ||
        sid !== this.hub.snapshot().selectedSessionId)) {
        return;
      }
      const mediaType: string = fromGallery && picked.mediaType.indexOf('image/') !== 0
        ? 'image/jpeg' : picked.mediaType;
      const outcome: AttachOutcome = await this.hub.attachLocalFile(picked.name, picked.base64,
        picked.bytes, mediaType, undefined, picked.uri, picked.workspaceCopy);
      if (outcome.ok) {
        this.noteSessionDraftAttachmentAdded(targetDraft, draftHost, draftSession);
      }
      const visible: boolean = generation === this.connectGeneration
        && targetHost === (this.activeHostId || this.composerHost || '')
        && sid === this.hub.snapshot().selectedSessionId;
      if (!outcome.ok && visible) {
        this.notice = `附件「${picked.name}」添加失败：${outcome.reason}`;
      }
    } catch (e) {
      if (generation === this.connectGeneration && sid === this.hub.snapshot().selectedSessionId) {
        this.notice = '添加附件失败';
      }
    } finally {
      this.attachBusy = false;
      this.systemPickerActive = false;
      this.syncPendingSheet();
      this.scheduleComposerFocusRestore(COMPOSER_FOCUS_RESTORE_DELAY_MS);
    }
  }

  /** 系统相机拍照入会话（F3，无需 CAMERA 权限）；与附件共用同一上传链路。 */
  private async addPhoto(): Promise<void> {
    if (this.attachBusy || this.sending || this.connectBusy) {
      return;
    }
    if (this.snap.selectedSessionId.length === 0) {
      this.notice = '请先选择一个会话再拍照';
      return;
    }
    const generation: number = this.connectGeneration;
    const targetHost: string = this.activeHostId || this.composerHost || '';
    const sid: string = this.snap.selectedSessionId;
    const targetDraft: MobileTextDraft = this.sessionInput;
    const draftHost: string = this.composerHost;
    const draftSession: string = this.composerSession;
    this.attachBusy = true;
    this.systemPickerActive = true;
    try {
      const picked: PickedFile = await takePhoto(getContext(this) as common.UIAbilityContext);
      this.systemPickerActive = false;
      if (picked.outcome === PickOutcome.CANCELLED) {
        return;
      }
      if (picked.outcome === PickOutcome.TOO_LARGE || picked.outcome === PickOutcome.FAILED) {
        if (generation === this.connectGeneration && sid === this.hub.snapshot().selectedSessionId) {
          this.notice = picked.reason.length > 0 ? picked.reason : '拍照失败';
        }
        return;
      }
      if (generation !== this.connectGeneration || sid !== this.hub.snapshot().selectedSessionId) {
        return;
      }
      const outcome: AttachOutcome = await this.hub.attachLocalFile(picked.name, picked.base64,
        picked.bytes, picked.mediaType, undefined, picked.uri);
      if (outcome.ok) {
        this.noteSessionDraftAttachmentAdded(targetDraft, draftHost, draftSession);
      }
      const visible: boolean = generation === this.connectGeneration
        && targetHost === (this.activeHostId || this.composerHost || '')
        && sid === this.hub.snapshot().selectedSessionId;
      if (!outcome.ok && visible) {
        this.notice = `照片「${picked.name}」添加失败：${outcome.reason}`;
      }
    } catch (e) {
      if (generation === this.connectGeneration && sid === this.hub.snapshot().selectedSessionId) {
        this.notice = '拍照失败';
      }
    } finally {
      this.attachBusy = false;
      this.systemPickerActive = false;
      this.syncPendingSheet();
      this.scheduleComposerFocusRestore(COMPOSER_FOCUS_RESTORE_DELAY_MS);
    }
  }

  private removeAttachment(receiptId: string): void {
    const draft: MobileTextDraft = this.sessionInput;
    const host: string = this.composerHost;
    const session: string = this.composerSession;
    this.hub.removeAttachment(receiptId);
    if (this.mobileDraftStore === undefined || session.length === 0) {
      return;
    }
    if (host !== this.activeHostId || draft.draftHost !== host || draft.draftSession !== session) {
      return;
    }
    const current: HubSnapshot = this.hub.snapshot();
    if (current.selectedSessionId !== session) {
      return;
    }
    this.noteMobileDraftAttachments(draft, host, session, current.attachments.length > 0);
  }

  private clearLocatedMessage(): void {
    this.locateEpoch++;
    if (this.locateTimer >= 0) {
      clearTimeout(this.locateTimer);
      this.locateTimer = -1;
    }
    this.locatedEntryId = '';
  }

  private locateMessage(item: SessionListItem, messageId: string): void {
    const generation: number = this.connectGeneration;
    const key: string = this.composerKey;
    if (!messageId || this.sheet !== 'messageSearch' || !this.messageSessionCurrent(key, generation) ||
      this.composerSession !== item.id) {
      return;
    }
    const entries: ConversationEntry[] = this.conversationEntries();
    const entry: ConversationEntry | undefined = entries.find((row: ConversationEntry): boolean =>
      row.role === 'user' ? !row.item.relayKind && row.item.id === messageId
        : row.role === 'assistant' && row.parts.some((part: ConversationPart): boolean =>
          part.kind === 'text' && part.item.id === messageId));
    if (!entry) {
      this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_message_gone') });
      return;
    }
    this.cancelComposerFocusRestore();
    this.getUIContext().getFocusController().clearFocus();
    this.closeSheet();
    this.clearLocatedMessage();
    this.locatedEntryId = entry.id;
    this.detailAtBottom = false;
    this.detailStackFromEnd = false;
    this.detailScrollFrame = undefined;
    this.jumpAnchorId = entry.id;
    const epoch: number = this.locateEpoch;
    const motion: number = ++this.historyMotion;
    this.getUIContext().postFrameCallback(new ConversationFrame((): void => {
      if (epoch !== this.locateEpoch || !this.messageSessionCurrent(key, generation) || motion !== this.historyMotion) {
        return;
      }
      const index: number = this.conversationEntries().findIndex((row: ConversationEntry): boolean => row.id === entry.id);
      if (index < 0) { return; }
      try {
        this.detailScroller.scrollToIndex(index, false, ScrollAlign.START);
      } catch (err) { return; }
      if (entry.role === 'assistant') {
        // 助手同一轮可能有多段正文，定位到实际命中的那一段。
        this.getUIContext().postFrameCallback(new ConversationFrame((): void => {
          if (epoch !== this.locateEpoch || motion !== this.historyMotion || !this.messageSessionCurrent(key, generation)) {
            return;
          }
          const y: number | undefined = this.visibleBodyY(messageId);
          if (y !== undefined && y > 112) {
            try { this.detailScroller.scrollBy(0, y - 112); } catch (_) { /* 页面已切换 */ }
          }
        }));
      }
    }));
    this.locateTimer = setTimeout((): void => {
      if (epoch === this.locateEpoch) { this.clearLocatedMessage(); }
    }, 2100);
  }

  private openSessionExport(zip: boolean = false, typed: boolean = false): void {
    if (!this.detailOpen || this.snap.subagentParentId || this.connectBusy || this.sending ||
      !this.snap.selectedSessionId || this.snap.selectedSessionId !== this.hub.snapshot().selectedSessionId) {
      return;
    }
    this.exportSessionId = this.snap.selectedSessionId;
    this.actionHost = this.snap.sessionActionHost;
    this.exportDraft = this.sessionInput;
    this.exportDraftVersion = this.sessionInput.version;
    this.exportTyped = typed;
    this.exportZip = zip;
    this.notice = '';
    this.cancelComposerFocusRestore();
    this.getUIContext().getFocusController().clearFocus();
    this.showSheet('sessionExport');
  }

  private currentExport(session: string, host: number): boolean {
    return this.sheet === 'sessionExport' && this.detailOpen && this.exportSessionId === session &&
      this.actionHost === host && this.snap.selectedSessionId === session && this.composerSession === session &&
      this.hub.terminalHostRevision() === host && this.composerHost === this.activeHostId &&
      this.exportDraft === this.sessionInput && !this.snap.subagentParentId;
  }

  private savedExport(session: string, host: number): void {
    if (!this.currentExport(session, host)) { return; }
    if (this.exportTyped && this.exportDraft !== undefined && this.exportDraftVersion === this.sessionInput.version) {
      this.chosenCommands.delete(this.sessionInput);
      this.acknowledgeSessionInput(this.exportDraft, this.exportDraftVersion);
    }
    this.closeSheet();
    this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_export_saved') });
  }

  private sessionActionUnread(): boolean {
    const item: SessionListItem | undefined = this.actionItem;
    if (item === undefined) { return false; }
    const row: SessionReadingRow | undefined = this.snap.sessionReading.get(item.id);
    return row !== undefined && row.unread === true;
  }

  private sessionActionReadingReady(): boolean {
    if (this.actionItem === undefined) { return false; }
    return this.actionHost >= 0 && this.snap.sessionReadingReady && this.snap.connected &&
      this.snap.sessionActionHost === this.actionHost && this.hub.terminalHostRevision() === this.actionHost;
  }

  private sessionRowRunning(item: SessionListItem): boolean {
    if (item.running === true) { return true; }
    return item.id.length > 0 && item.id === this.snap.selectedSessionId && this.snap.running === true;
  }

  /** 仅映射已知对应 sessionId 的待答项：审批优先，其次方案复核，最后普通问题。 */
  private sessionPendingKind(id: string): string {
    if (id.length === 0) { return ''; }
    let plan: boolean = false;
    let question: boolean = false;
    const pending: PendingItem[] = this.snap.pending;
    for (let i: number = 0; i < pending.length; i++) {
      const item: PendingItem = pending[i];
      if (item.sessionId !== id) { continue; }
      if (item.kind === PendingKind.APPROVAL) { return 'approval'; }
      if (item.kind !== PendingKind.QUESTION) { continue; }
      if (this.pendingItemIsPlanReview(item)) {
        plan = true;
      } else {
        question = true;
      }
    }
    if (plan) { return 'plan'; }
    return question ? 'question' : '';
  }

  private pendingItemIsPlanReview(item: PendingItem): boolean {
    if (item.id.endsWith('#plan-review')) { return true; }
    const questions: PendingQuestion[] | undefined = item.questions;
    if (questions !== undefined) {
      for (let i: number = 0; i < questions.length; i++) {
        if (questions[i].planReview === true) { return true; }
      }
    }
    return false;
  }

  /** 列表行未读：手动提醒始终显示；自然完成未读在消息页正展示该会话时隐藏，语义对齐 .52。 */
  private sessionRowUnread(id: string): boolean {
    if (id.length === 0) { return false; }
    const row: SessionReadingRow | undefined = this.snap.sessionReading.get(id);
    if (row === undefined) { return false; }
    if (row.manualUnread === true) { return true; }
    const viewing: string = this.readingPageVisible() ? this.snap.selectedSessionId : '';
    return viewing !== id && row.completedTurn > row.readTurn;
  }

  private sessionRowFailed(id: string): boolean {
    if (!this.sessionRowUnread(id)) { return false; }
    const row: SessionReadingRow | undefined = this.snap.sessionReading.get(id);
    return row !== undefined && row.failed === true;
  }

  /** 当前前台消息页已展示且未被其它页面/浮层覆盖；列表、后台与预取均不满足。 */
  private readingPageVisible(): boolean {
    if (!this.active || !this.appForegroundActive || !this.detailOpen || this.connectBusy) {
      return false;
    }
    if (this.composerHost !== this.activeHostId || this.composerSession.length === 0 ||
      this.composerSession !== this.snap.selectedSessionId) {
      return false;
    }
    if (!this.snap.connected || this.snap.phase !== HubPhase.LIVE) {
      return false;
    }
    if (this.pendingSheetVisible || this.featureSheetVisible || this.sheetDismissing || this.sheet.length > 0 ||
      this.hostPickerOpen || this.aboutOpen || this.scanMode.length > 0 || this.huaweiAccountOpen ||
      this.cloudSyncOpen || this.systemPickerActive || this.dictationPermissionBusy ||
      this.dictationPermissionDialogOpen) {
      return false;
    }
    return true;
  }

  /**
   * 对齐 .52 acknowledge.ts：只确认当前正展示会话的已读。
   * 新进入会话首次确认清除手动提醒（entered=true）；后续可见时只确认正文已收到的最新完成轮次。
   */
  private syncReadingAck(): void {
    const snapshot: HubSnapshot = this.snap;
    const selected: string = snapshot.selectedSessionId || '';
    if (selected !== this.readingAckSelected) {
      this.readingAckSelected = selected;
      this.readingAckAttempt = '';
    }
    if (this.readingEnteredSessionId.length > 0 && this.readingEnteredSessionId !== selected) {
      this.readingEnteredSessionId = '';
    }
    if (!this.readingPageVisible()) {
      this.readingAckAttempt = '';
      return;
    }
    if (this.readingAckBusy || !snapshot.sessionReadingReady) {
      return;
    }
    const id: string = selected;
    if (id.length === 0 || id !== this.composerSession) {
      return;
    }
    if (this.readingEnteredSessionId === id) {
      const enteredRow: SessionReadingRow | undefined = snapshot.sessionReading.get(id);
      if (enteredRow === undefined || !enteredRow.manualUnread) {
        this.readingEnteredSessionId = '';
      }
    }
    const row: SessionReadingRow | undefined = snapshot.sessionReading.get(id);
    if (row === undefined) {
      if (this.readingEnteredSessionId === id) { this.readingEnteredSessionId = ''; }
      return;
    }
    const clearing: boolean = this.readingEnteredSessionId === id && row.manualUnread === true;
    const pendingTurn: boolean = row.completedTurn > row.readTurn;
    if (!clearing && !pendingTurn) {
      if (this.readingEnteredSessionId === id) { this.readingEnteredSessionId = ''; }
      return;
    }
    const visible: number = snapshot.visibleCompletedTurn;
    if (row.completedTurn !== 0 && row.completedTurn > visible) {
      return;
    }
    const host: number = snapshot.sessionActionHost;
    if (host !== this.hub.terminalHostRevision()) {
      return;
    }
    const key: string = `${host}:${id}:${row.completedTurn}:${visible}`;
    if (this.readingAckAttempt === key) {
      return;
    }
    this.readingAckAttempt = key;
    this.readingAckBusy = true;
    if (this.readingEnteredSessionId === id) {
      this.readingEnteredSessionId = '';
    }
    this.hub.acknowledgeReading(id, host, visible, clearing).then((_ok: boolean): void => {
      this.readingAckBusy = false;
      this.syncReadingAck();
    }).catch((_err: Object): void => {
      this.readingAckBusy = false;
      this.syncReadingAck();
    });
  }

  private showSessionActions(item: SessionListItem | undefined): void {
    if (!item || item.origin || item.parentSessionId || !item.id || this.connectBusy ||
      this.snap.archivedSessionIds.includes(item.id) || !this.snap.connected) {
      return;
    }
    this.cancelSessionPressPrefetch();
    this.actionItem = item;
    this.actionHost = this.snap.sessionActionHost;
    this.actionTicket++;
    this.notice = '';
    this.showSheet('sessionActions');
  }

  private async performSessionAction(action: string, title: string): Promise<boolean> {
    const item: SessionListItem | undefined = this.actionItem;
    const ticket: number = this.actionTicket;
    const host: number = this.actionHost;
    const readingAction: boolean = action === 'read' || action === 'unread';
    if (!item || this.sheet !== 'sessionActions' || !this.active || this.hub.terminalHostRevision() !== host ||
      this.composerHost !== this.activeHostId ||
      (readingAction
        ? (!this.snap.sessionReadingReady || !this.snap.connected || this.snap.sessionActionHost !== host)
        : (action !== 'rename' && action !== 'pin' && action !== 'unpin'))) {
      return false;
    }
    if (readingAction) {
      const marked: boolean = await this.hub.markSessionReading(item.id, host, action === 'unread');
      if (ticket !== this.actionTicket || this.sheet !== 'sessionActions' || this.actionHost !== host ||
        this.hub.terminalHostRevision() !== host || this.actionItem?.id !== item.id) {
        return false;
      }
      if (!marked) {
        return false;
      }
      this.flushSnapshotNow();
      this.closeSheet();
      return true;
    }
    const result: ActionNotice = action === 'rename' ? await this.hub.renameSession(item, title, host)
      : await this.hub.setSessionPinned(item, action === 'pin', host);
    if (ticket !== this.actionTicket || this.sheet !== 'sessionActions' || this.actionHost !== host ||
      this.hub.terminalHostRevision() !== host || this.actionItem?.id !== item.id) {
      return false;
    }
    if (result.code !== 'session.renamed' && result.code !== 'session.pinned' && result.code !== 'session.unpinned') {
      return false;
    }
    this.flushSnapshotNow();
    this.closeSheet();
    const notice: Resource = action === 'rename' ? $r('app.string.mobile_session_renamed')
      : action === 'pin' ? $r('app.string.mobile_session_pin_ok') : $r('app.string.mobile_session_unpin_ok');
    this.getUIContext().getPromptAction().showToast({ message: notice });
    return true;
  }

  private openMessageSearch(): void {
    if (this.connectBusy || this.activeHostId !== this.composerHost || this.sending || this.attachBusy) {
      return;
    }
    this.notice = '';
    this.cancelSessionSearchTimers();
    this.showSheet('messageSearch');
  }

  private openTurnPanel(name: string): void {
    if (!this.messageSessionCurrent(this.composerKey, this.connectGeneration)) {
      return;
    }
    this.turnPanelOwner = this.composerKey;
    this.turnPanelGeneration = this.connectGeneration;
    this.notice = '';
    this.showSheet(name);
  }

  private async changeQueued(action: string, item: QueuedItem, text: string): Promise<boolean> {
    if (this.sheet !== 'turnQueue' || !this.messageSessionCurrent(this.turnPanelOwner, this.turnPanelGeneration)) {
      return false;
    }
    if (action === 'steer' && this.snap.running && item.placement === 'queued') {
      return this.hub.steerQueuedItem(item.id, item);
    }
    if (action === 'remove') {
      return this.hub.removeQueuedItem(item.id, item);
    }
    if (action === 'edit' && text.trim() && item.editableText !== undefined && item.placement === 'queued') {
      return this.hub.editQueuedItem(item.id, text, item);
    }
    return false;
  }

  /** 工作流成员导航与聊天时间线共用同一上下文校验：会话、主机、连接代际与当前快照一致。 */
  private workflowContextCurrent(): boolean {
    return this.activeHostId === this.composerHost && this.snap.subagentParentId.length === 0
      && this.sheet.length === 0 && this.messageSessionCurrent(this.composerKey, this.connectGeneration);
  }

  /** 仅运行中且在当前父会话子名单内的非外部子会话可导航，顺序按成员表去重。 */
  private workflowChildRows(info: WorkflowInfo): SubagentRosterRow[] {
    const result: SubagentRosterRow[] = [];
    if (!workflowInfoValid(info) || !this.workflowContextCurrent()) {
      return result;
    }
    const parent: SessionListItem | undefined = this.selectedSession();
    if (parent === undefined || parent.id !== this.composerSession) {
      return result;
    }
    const children: SubagentRosterRow[] = this.currentChildren();
    for (let i = 0; i < info.members.length; i++) {
      const member: WorkflowMember = info.members[i];
      if (member.status !== 'running') {
        continue;
      }
      let seen: boolean = false;
      for (let j = 0; j < result.length; j++) {
        if (result[j].id === member.childId) {
          seen = true;
          break;
        }
      }
      if (seen) {
        continue;
      }
      for (let j = 0; j < children.length; j++) {
        const child: SubagentRosterRow = children[j];
        if (child.id === member.childId && child.parentId === parent.id && child.parentId === this.composerSession
          && child.mode !== 'external' && child.state === SubagentRowState.RUNNING) {
          result.push(child);
          break;
        }
      }
    }
    return result;
  }

  private workflowChildIds(info: WorkflowInfo): string[] {
    const rows: SubagentRosterRow[] = this.workflowChildRows(info);
    const ids: string[] = [];
    for (let i = 0; i < rows.length; i++) {
      ids.push(rows[i].id);
    }
    return ids;
  }

  /** 当前轨迹仍存在等价工作流投影，过期卡片回调不得导航。 */
  private workflowMarkerAllowed(info: WorkflowInfo): boolean {
    if (!workflowInfoValid(info)) {
      return false;
    }
    const trajectory: TrajectoryItem[] = this.snap.trajectory;
    for (let i = 0; i < trajectory.length; i++) {
      const item: TrajectoryItem = trajectory[i];
      if (item.kind === TrajectoryKind.WORKFLOW && sameWorkflowInfo(item.workflow, info)) {
        return true;
      }
    }
    return false;
  }

  private openWorkflowChild(item: TrajectoryItem, childId: string): void {
    const info: WorkflowInfo | undefined = item.workflow;
    if (item.kind !== TrajectoryKind.WORKFLOW || info === undefined || !workflowInfoValid(info)
      || childId.length === 0 || this.attachBusy || this.sending || !this.workflowContextCurrent()
      || !this.workflowMarkerAllowed(info)) {
      return;
    }
    const rows: SubagentRosterRow[] = this.workflowChildRows(info);
    for (let i = 0; i < rows.length; i++) {
      if (rows[i].id === childId) {
        this.openChild(rows[i], true);
        return;
      }
    }
  }

  /** 普通子智能体条目仅接受 catalog 校验后的 SUBAGENT childId；其他工具行最先短路。 */
  private subagentLinkId(item: TrajectoryItem): string {
    if (item.kind !== TrajectoryKind.SUBAGENT) {
      return '';
    }
    const childId: string | undefined = item.subagentChildId;
    if (childId === undefined || childId.length === 0 || childId.length > 512) {
      return '';
    }
    return /^[A-Za-z0-9][A-Za-z0-9._:-]{0,511}$/.test(childId) ? childId : '';
  }

  /** 当前轨迹仍存在同一卡片归属的等价子智能体条目，过期回调不得导航。 */
  private subagentMarkerAllowed(item: TrajectoryItem): boolean {
    const childId: string = this.subagentLinkId(item);
    if (childId.length === 0) {
      return false;
    }
    const trajectory: TrajectoryItem[] = this.snap.trajectory;
    for (let i = 0; i < trajectory.length; i++) {
      const current: TrajectoryItem = trajectory[i];
      if (current.id === item.id && this.subagentLinkId(current) === childId) {
        return true;
      }
    }
    return false;
  }

  /** 匹配当前父会话 continuable 子名单（含已完成，排除 external），沿用工作流上下文与忙碌校验。 */
  private subagentLinkRow(item: TrajectoryItem): SubagentRosterRow | undefined {
    const childId: string = this.subagentLinkId(item);
    if (childId.length === 0 || this.attachBusy || this.sending || !this.workflowContextCurrent()) {
      return undefined;
    }
    const parent: SessionListItem | undefined = this.selectedSession();
    if (parent === undefined || parent.id !== this.composerSession) {
      return undefined;
    }
    const children: SubagentRosterRow[] = this.currentChildren();
    for (let i = 0; i < children.length; i++) {
      const child: SubagentRosterRow = children[i];
      if (child.id === childId && child.parentId === parent.id && child.parentId === this.composerSession
        && child.mode === 'continuable') {
        return child;
      }
    }
    return undefined;
  }

  /** 可导航的普通子智能体行跳入真实子会话并返回 true；否则保留原展开行为。 */
  private openSubagentChild(item: TrajectoryItem): boolean {
    if (!this.subagentMarkerAllowed(item)) {
      return false;
    }
    const row: SubagentRosterRow | undefined = this.subagentLinkRow(item);
    if (row === undefined) {
      return false;
    }
    this.openChild(row, true);
    return true;
  }

  /** 可跳转子智能体行播报打开子会话，其余行保持原展开/收起说明。 */
  private toolRowDescription(item: TrajectoryItem): Resource {
    if (this.subagentLinkRow(item) !== undefined) {
      return $r('app.string.mobile_agent_link_open', subagentItemTitle(item));
    }
    return this.isToolExpanded(item.id) ? $r('app.string.chat_collapse') : $r('app.string.chat_expand');
  }

  private currentChildren(): SubagentRosterRow[] {
    const parent: SessionListItem | undefined = this.selectedSession();
    if (!parent || this.snap.subagentParentId) {
      return [];
    }
    const roster: SubagentRosterResult = buildSubagentRoster([parent], this.snap.sessions, Date.now());
    return roster.rows.filter((row: SubagentRosterRow): boolean => row.parentId === parent.id);
  }

  private openChild(row: SubagentRosterRow, fromWorkflow: boolean = false): void {
    const current: boolean = fromWorkflow
      ? this.messageSessionCurrent(this.composerKey, this.connectGeneration)
      : this.messageSessionCurrent(this.turnPanelOwner, this.turnPanelGeneration);
    const sheetReady: boolean = fromWorkflow ? this.sheet.length === 0 : this.sheet === 'agentRoster';
    if (!sheetReady || !current || row.parentId !== this.composerSession || row.mode === 'external' || !row.id
      || this.attachBusy || this.sending) {
      return;
    }
    if (fromWorkflow && (this.activeHostId !== this.composerHost || this.snap.subagentParentId.length > 0
      || this.hub.snapshot().selectedSessionId !== row.parentId)) {
      return;
    }
    this.inlineParent = row.parentId;
    this.inlineHost = this.activeHostId;
    this.activeChildTitle = row.title || row.name;
    if (this.sheet.length > 0) {
      this.closeSheet();
    }
    this.readingEnteredSessionId = '';
    this.readingAckAttempt = '';
    const selected: Promise<void> = this.hub.selectSubagent(row.parentId, row.id, row.mode);
    this.showSelectedConversation(row.id, this.tab === TAB_TASKS, selected);
  }

  private returnToParent(): void {
    const parent: string = this.snap.subagentParentId;
    this.inlineParent = '';
    if (!parent || this.composerHost !== this.activeHostId || this.snap.selectedSessionId !== this.hub.snapshot().selectedSessionId) {
      return;
    }
    const target: SessionListItem | undefined = this.snap.sessions.find((item: SessionListItem): boolean => item.id === parent);
    if (target !== undefined) {
      this.openSession(target, this.tab === TAB_TASKS);
    } else {
      this.closeDetail();
    }
  }

  private commandToken(trimmed: string): string {
    const end: number = trimmed.search(/\s/);
    return end < 0 ? trimmed : trimmed.substring(0, end);
  }

  private findCommandForText(text: string): CommandCandidate | undefined {
    const trimmed: string = text.trim();
    if (!trimmed.startsWith('/')) {
      return undefined;
    }
    const snapshot: HubSnapshot = this.hub.snapshot();
    if (!this.composerSession || snapshot.commandsFor !== this.composerSession ||
      snapshot.selectedSessionId !== this.composerSession) {
      return undefined;
    }
    const token: string = this.commandToken(trimmed);
    for (let i = 0; i < snapshot.commands.length; i++) {
      const cmd: CommandCandidate = snapshot.commands[i];
      if (cmd.name === token) {
        return cmd;
      }
    }
    // 只允许 WebUI 已登记的内置别名。第三方命令即使同名也不能冒用内置身份。
    let definition: string = '';
    if (token === '/目标' || token === '/goal') { definition = '@deepseek-ai/dsh-command-goal'; }
    if (token === '/计划' || token === '/plan') { definition = '@deepseek-ai/dsh-plan-mode'; }
    if (token === '/反馈' || token === '/feedback') { definition = '@deepseek-ai/dsh-command-feedback'; }
    if (token === '/压缩' || token === '/compact') { definition = '@deepseek-ai/dsh-command-compact'; }
    if (token === '/权限' || token === '/permission') { definition = '@deepseek-ai/dsh-permission-presets'; }
    if (token === '/导出' || token === '/export') { definition = '@deepseek-ai/dsh-session-log-export'; }
    if (definition.length > 0) {
      return snapshot.commands.find((cmd: CommandCandidate): boolean => cmd.definitionId === definition);
    }
    return undefined;
  }

  private hasQuestionReceipt(item: TrajectoryItem): boolean {
    const reply: AnsweredQuestion[] | undefined = item.questionReply;
    return reply !== undefined && reply.length > 0;
  }

  private sameQuestionReceiptValues(left: AnsweredQuestion[] | undefined,
    right: AnsweredQuestion[] | undefined): boolean {
    if (left === right) {
      return true;
    }
    if (left === undefined || right === undefined || left.length !== right.length) {
      return false;
    }
    for (let i = 0; i < left.length; i++) {
      const a: AnsweredQuestion = left[i];
      const b: AnsweredQuestion = right[i];
      if (a.id !== b.id || a.header !== b.header || a.question !== b.question ||
        a.values.length !== b.values.length) {
        return false;
      }
      for (let j = 0; j < a.values.length; j++) {
        if (a.values[j] !== b.values[j]) {
          return false;
        }
      }
    }
    return true;
  }

  private questionReceiptKey(item: TrajectoryItem): string {
    return item.callId.length > 0 ? `question:call:${item.callId}` : `question:item:${item.id}`;
  }

  private appendQuestionReceipt(entry: ConversationEntry, item: TrajectoryItem,
    seen: TrajectoryItem[] | undefined = undefined): void {
    if (!this.hasQuestionReceipt(item)) {
      return;
    }
    if (seen !== undefined) {
      for (let i = 0; i < seen.length; i++) {
        const prior: TrajectoryItem = seen[i];
        if ((prior.callId.length > 0 && item.callId.length > 0 && prior.callId === item.callId) ||
          ((prior.callId.length === 0 || item.callId.length === 0) &&
            this.sameQuestionReceiptValues(prior.questionReply, item.questionReply))) {
          return;
        }
      }
    }
    const key: string = this.questionReceiptKey(item);
    let insertAt: number = 0;
    for (let i = 0; i < entry.parts.length; i++) {
      const part: ConversationPart = entry.parts[i];
      if (part.kind !== 'question') {
        continue;
      }
      insertAt = i + 1;
      if (part.id === key || this.sameQuestionReceiptValues(part.item.questionReply, item.questionReply)) {
        return;
      }
    }
    entry.parts.splice(insertAt, 0, { id: key, kind: 'question', text: '', item: item });
    if (seen !== undefined) {
      seen.push(item);
    }
  }

  private questionReceiptCarrier(items: TrajectoryItem[],
    seen: TrajectoryItem[] | undefined = undefined): ConversationEntry | undefined {
    if (items.length === 0) {
      return undefined;
    }
    const first: TrajectoryItem = items[0];
    const last: TrajectoryItem = items[items.length - 1];
    const entry: ConversationEntry = newConversationEntry(`assistant:question:${first.id}`, 'assistant', last.at, first);
    for (let i = 0; i < items.length; i++) {
      this.appendQuestionReceipt(entry, items[i], seen);
    }
    entry.at = last.at;
    return conversationEntryHasContent(entry) ? entry : undefined;
  }

  private sameQuestionParts(left: ConversationEntry, right: ConversationEntry): boolean {
    if (left.parts.length !== right.parts.length) {
      return false;
    }
    for (let i = 0; i < left.parts.length; i++) {
      const a: ConversationPart = left.parts[i];
      const b: ConversationPart = right.parts[i];
      if (a.kind !== 'question') {
        continue;
      }
      if (b.kind !== 'question' || a.id !== b.id ||
        !this.sameQuestionReceiptValues(a.item.questionReply, b.item.questionReply)) {
        return false;
      }
    }
    return true;
  }

  /**
   * 对话视图条目：同一用户消息之后、下一条用户消息之前的助手消息 / 思考 / 工具 / 错误
   * 合并到一张助手卡，避免 Host 分步落盘的大模型输出显示成很多段。
   * 空内容助手事件（只有 tool-call 块）不单独成卡；对应工具卡直接并入同一轮。
   */
  private conversationEntries(): ConversationEntry[] {
    if (this.entriesReady) {
      return this.cachedEntries;
    }
    const out: ConversationEntry[] = [];
    let current: ConversationEntry | undefined = undefined;
    const pendingReceipts: TrajectoryItem[] = [];
    const seenReceipts: TrajectoryItem[] = [];
    // 单趟索引：真实轮次 -> 当前卡，避免为每个成功工具回执扫描全部历史条目。
    const changeOwners: Map<number, ConversationEntry> = new Map<number, ConversationEntry>();
    let highestChangeTurn: number = 0;
    const trajectory: TrajectoryItem[] = this.snap.trajectory;
    for (let i = 0; i < trajectory.length; i++) {
      const item: TrajectoryItem = trajectory[i];
      // 上下文压缩在历史位置独立成行：不并入助手气泡、用户消息或思考，也不触发摘要读取。
      if (item.kind === TrajectoryKind.COMPACTION) {
        const info: CompactionInfo | undefined = item.compaction;
        if (!compactionInfoValid(info)) {
          continue;
        }
        if (current !== undefined) {
          if (conversationEntryHasContent(current)) {
            out.push(current);
          }
          current = undefined;
        }
        if (pendingReceipts.length > 0) {
          const carrier: ConversationEntry | undefined = this.questionReceiptCarrier(pendingReceipts, seenReceipts);
          pendingReceipts.length = 0;
          if (carrier !== undefined) {
            out.push(carrier);
          }
        }
        out.push(newConversationEntry(`compaction:${item.id}`, 'compaction', item.at, item));
        continue;
      }
      // 工作流运行在历史位置独立成卡：不并入助手气泡、用户消息或思考。
      if (item.kind === TrajectoryKind.WORKFLOW) {
        const workflow: WorkflowInfo | undefined = item.workflow;
        if (!workflowInfoValid(workflow)) {
          continue;
        }
        if (current !== undefined) {
          if (conversationEntryHasContent(current)) {
            out.push(current);
          }
          current = undefined;
        }
        if (pendingReceipts.length > 0) {
          const carrier: ConversationEntry | undefined = this.questionReceiptCarrier(pendingReceipts, seenReceipts);
          pendingReceipts.length = 0;
          if (carrier !== undefined) {
            out.push(carrier);
          }
        }
        out.push(newConversationEntry(`workflow:${item.id}`, 'workflow', item.at, item));
        continue;
      }
      const hasReceipt: boolean = this.hasQuestionReceipt(item);
      if (item.internal) {
        if (hasReceipt && item.kind === TrajectoryKind.MESSAGE) {
          if (current !== undefined) {
            if (conversationEntryHasContent(current)) {
              out.push(current);
            }
            current = undefined;
          }
          pendingReceipts.push(item);
        }
        continue;
      }
      // 系统注入的上下文提醒不是用户可见对话（官方 Web 会话区同样不展示）
      if (item.kind === TrajectoryKind.MESSAGE
        && item.body.trimStart().startsWith('<system-reminder>')) {
        continue;
      }
      // 独立改动记录：只按真实 changeTurn 收拢到助手回合，不成为普通交付物、工具或空白气泡。
      const changeRecord: boolean = isChangeRecordItem(item);
      const changeItem: boolean = isChangeAnchorItem(item);
      if (changeRecord && !changeItem) {
        continue;
      }
      if (changeItem) {
        const changeSeq: number | undefined = item.changeSeq;
        const changeTurn: number | undefined = item.changeTurn;
        if (changeSeq !== undefined && changeTurn !== undefined) {
          const changeOwner: ConversationEntry | undefined = changeOwners.get(changeTurn);
          if (changeOwner !== undefined) {
            this.appendChangeAnchor(changeOwner, changeSeq, changeTurn, false);
            continue;
          }
          if (changeTurn < highestChangeTurn) {
            // 迟到旧轮次且当前轨迹内没有已登记归属：宁可忽略，也不得串入当前轮次。
            continue;
          }
        }
      }
      if (item.kind === TrajectoryKind.MESSAGE && item.speaker === Speaker.USER) {
        if (hasReceipt) {
          if (current !== undefined) {
            if (conversationEntryHasContent(current)) {
              out.push(current);
            }
            current = undefined;
          }
          pendingReceipts.push(item);
          continue;
        }
        if (current !== undefined) {
          if (conversationEntryHasContent(current)) {
            out.push(current);
          }
          current = undefined;
        }
        if (pendingReceipts.length > 0) {
          const carrier: ConversationEntry | undefined = this.questionReceiptCarrier(pendingReceipts, seenReceipts);
          pendingReceipts.length = 0;
          if (carrier !== undefined) {
            out.push(carrier);
          }
        }
        const entry: ConversationEntry = newConversationEntry(`user:${item.id}`, 'user', item.at, item);
        entry.body = item.relayKind ? item.body : item.userText ?? item.body;
        out.push(entry);
        continue;
      }
      const deliverableItem: boolean = !changeRecord && item.kind === TrajectoryKind.DELIVERABLE
        && (item.presentedDocuments !== undefined || item.presentedTurn !== undefined);
      if (item.kind === TrajectoryKind.MESSAGE || item.kind === TrajectoryKind.REASONING
        || item.kind === TrajectoryKind.TOOL || item.kind === TrajectoryKind.ERROR || deliverableItem || changeItem) {
        if (current === undefined) {
          current = newConversationEntry(`assistant:${item.id}`, 'assistant', item.at, item);
          for (let pending = 0; pending < pendingReceipts.length; pending++) {
            this.appendQuestionReceipt(current, pendingReceipts[pending], seenReceipts);
          }
          pendingReceipts.length = 0;
        }
        if (item.at > current.at) {
          current.at = item.at;
        }
        let contentTarget: ConversationEntry = current;
        if (item.kind === TrajectoryKind.MESSAGE) {
          if (hasReceipt) {
            this.appendQuestionReceipt(current, item, seenReceipts);
          }
          if (item.reasoning.length > 0) {
            current.reasoning = joinConversationText(current.reasoning, item.reasoning);
          }
          let hasImageContent: boolean = false;
          if (item.assistantImages !== undefined && item.assistantImages.length > 0) {
            for (let imageIndex = 0; imageIndex < item.assistantImages.length; imageIndex++) {
              const assistantImage: MessageAttachment = item.assistantImages[imageIndex];
              if (assistantImage.previewable === true && assistantImage.kind === 'image') {
                hasImageContent = true;
                break;
              }
            }
          }
          if (item.body.length > 0) {
            current.body = joinConversationText(current.body, item.body);
            current.parts.push({ id: `text:${item.id}`, kind: 'text', text: item.body, item: item });
          } else if (hasImageContent) {
            current.parts.push({ id: `image:${item.id}`, kind: 'image', text: '', item: item });
          }
          if (item.model.length > 0 && current.model.length === 0) {
            current.model = item.model;
          }
          if (item.streaming) {
            current.streaming = true;
          }
        } else if (item.kind === TrajectoryKind.REASONING) {
          current.reasoning = joinConversationText(current.reasoning, item.body);
        } else if (changeItem) {
          const changeSeq: number | undefined = item.changeSeq;
          const changeTurn: number | undefined = item.changeTurn;
          if (changeSeq !== undefined && changeTurn !== undefined) {
            this.appendChangeAnchor(current, changeSeq, changeTurn, false);
            changeOwners.set(changeTurn, current);
            if (changeTurn > highestChangeTurn) {
              highestChangeTurn = changeTurn;
            }
          }
        } else if (item.kind === TrajectoryKind.DELIVERABLE) {
          this.appendDeliverables(current, item);
        } else if (item.kind === TrajectoryKind.TOOL) {
          const toolSeq: number | undefined = item.toolChangeSeq;
          const toolTurn: number | undefined = item.toolChangeTurn;
          const toolAnchor: boolean = isToolChangeAnchorItem(item) && toolSeq !== undefined && toolTurn !== undefined;
          let toolTarget: ConversationEntry = current;
          let toolOwner: ConversationEntry | undefined = undefined;
          if (toolAnchor && toolTurn !== undefined) {
            toolOwner = changeOwners.get(toolTurn);
            if (toolOwner !== undefined && toolOwner !== current && toolTurn < highestChangeTurn) {
              toolTarget = toolOwner;
              contentTarget = toolOwner;
              if (item.at > toolTarget.at) {
                toolTarget.at = item.at;
              }
            }
          }
          if (hasReceipt) {
            this.appendQuestionReceipt(toolTarget, item, seenReceipts);
          } else {
            toolTarget.tools.push(item);
            toolTarget.parts.push({ id: `tool:${item.id}`, kind: 'tool', text: '', item: item });
          }
          if (toolAnchor && toolSeq !== undefined && toolTurn !== undefined) {
            if (toolOwner !== undefined) {
              this.appendChangeAnchor(toolOwner, toolSeq, toolTurn, true);
            } else if (toolTurn >= highestChangeTurn) {
              this.appendChangeAnchor(toolTarget, toolSeq, toolTurn, true);
              changeOwners.set(toolTurn, toolTarget);
              if (toolTurn > highestChangeTurn) {
                highestChangeTurn = toolTurn;
              }
            }
          }
        } else {
          const detail: string = item.title.length > 0 && item.title !== item.body
            ? joinConversationText(item.title, item.body) : item.body;
          const errorText: string = detail.length > 0 ? detail : '执行出错';
          current.errors = joinConversationText(current.errors, errorText);
          current.parts.push({ id: `error:${item.id}`, kind: 'error', text: errorText, item: item });
        }
        if (!changeItem && item.kind !== TrajectoryKind.DELIVERABLE && item.presentedDocuments !== undefined
          && item.presentedDocuments.length > 0) {
          this.appendDeliverables(contentTarget, item);
        }
        continue;
      }
      if (current !== undefined) {
        if (conversationEntryHasContent(current)) {
          out.push(current);
        }
        current = undefined;
      }
      if (pendingReceipts.length > 0) {
        const carrier: ConversationEntry | undefined = this.questionReceiptCarrier(pendingReceipts, seenReceipts);
        pendingReceipts.length = 0;
        if (carrier !== undefined) {
          out.push(carrier);
        }
      }
      const standalone: ConversationEntry = newConversationEntry(`item:${item.id}`, 'item', item.at, item);
      standalone.item = item;
      if (item.presentedDocuments !== undefined && item.presentedDocuments.length > 0) {
        this.appendDeliverables(standalone, item);
      }
      out.push(standalone);
    }
    if (current !== undefined && conversationEntryHasContent(current)) {
      out.push(current);
      current = undefined;
    }
    if (pendingReceipts.length > 0) {
      const carrier: ConversationEntry | undefined = this.questionReceiptCarrier(pendingReceipts, seenReceipts);
      pendingReceipts.length = 0;
      if (carrier !== undefined) {
        out.push(carrier);
      }
    }
    // 同位置和追加直接比较；前插、移除或重排时才索引剩余历史，保证未变条目的键稳定。
    let shifted: Map<string, ConversationEntry> | undefined = undefined;
    for (let i = 0; i < out.length; i++) {
      const next: ConversationEntry = out[i];
      let prior: ConversationEntry | undefined = this.cachedEntries[i];
      if (shifted === undefined && prior !== undefined && prior.id !== next.id) {
        shifted = new Map<string, ConversationEntry>();
        for (let j = i; j < this.cachedEntries.length; j++) {
          const old: ConversationEntry = this.cachedEntries[j];
          shifted.set(old.id, old);
        }
      }
      if (shifted !== undefined) {
        prior = shifted.get(next.id);
      }
      if (prior !== undefined && sameConversationEntry(prior, next) && this.sameQuestionParts(prior, next)) {
        out[i] = prior;
      } else {
        // 助手卡收到新工具结果或正文时 ID 不变，必须换键；无需再拼接和哈希整段内容。
        this.conversationRevision++;
        next.key = `${next.id}#${this.conversationRevision}`;
      }
    }
    this.cachedEntries = out;
    this.entriesReady = true;
    return out;
  }

  /** 同步会话详情懒加载数据源：只保留对话条目；待答/授权改由独立浮窗承载，不再在列表追加占位卡。 */
  private rebuildConversationRows(): void {
    const entries: ConversationEntry[] = this.conversationEntries();
    // 只追踪最后一轮，避免新消息使全部历史行失效。
    let latest: string = '';
    for (let i = entries.length - 1; i >= 0; i--) {
      if (entries[i].role === 'user') { break; }
      if (entries[i].role === 'assistant') {
        latest = entries[i].id;
        break;
      }
    }
    if (latest !== this.latestAssistantId) { this.latestAssistantId = latest; }
    const rows: ConversationRow[] = [];
    const style: string = `${this.chatBodyFontSize}:${this.chatCodeFontSize}`;
    const reuse: boolean = style === this.rowStyle;
    this.rowStyle = style;
    const oldCount: number = this.conversationRowSource.totalCount();
    for (let i = 0; i < entries.length; i++) {
      const entry: ConversationEntry = entries[i];
      if (reuse && i < oldCount) {
        const old: ConversationRow = this.conversationRowSource.getData(i);
        if (old.entry === entry) {
          rows.push(old);
          continue;
        }
      }
      const row: ConversationRow = {
        key: `entry:${entry.key}:${style}`,
        entry: entry,
        pending: undefined
      };
      rows.push(row);
    }
    if (this.olderRequestKey && !this.snap.olderLoading && oldCount > 0 && rows.length > oldCount &&
      !this.detailAtBottom && !this.detailScrolling) {
      this.preserveOlderAnchor(rows, oldCount);
    }
    if (!this.detailAtBottom && this.detailListViewport > 0 && !this.olderRequestKey &&
      rows.length > 0 && oldCount > 0 && rows[rows.length - 1] !== this.conversationRowSource.getData(oldCount - 1)) {
      this.preserveLiveReadingPosition(rows, oldCount);
    }
    this.conversationRowSource.setData(rows);
  }

  private selectedSession(): SessionListItem | undefined {
    for (let i = 0; i < this.snap.sessions.length; i++) {
      if (this.snap.sessions[i].id === this.snap.selectedSessionId) {
        return this.snap.sessions[i];
      }
    }
    return undefined;
  }

  private phaseLabel(): string {
    if (this.connectBusy) {
      return '连接中…';
    }
    if (this.snap.phase === HubPhase.LIVE) {
      return '已连接';
    }
    if (this.snap.phase === HubPhase.CONNECTING) {
      return '连接中';
    }
    if (this.snap.phase === HubPhase.DEGRADED) {
      return '连接异常';
    }
    if (this.snap.phase === HubPhase.IDLE) {
      return '未连接';
    }
    return '连接中';
  }

  private phaseColor(): string {
    if (this.snap.phase === HubPhase.LIVE) {
      return Light.SUCCESS;
    }
    if (this.snap.phase === HubPhase.DEGRADED) {
      return Light.DANGER;
    }
    return Light.WARNING;
  }

  // ───────────────────────── 明亮主题通用构件 ─────────────────────────

  private tabTitle(): string {
    if (this.tab === TAB_SESSIONS) {
      return '会话';
    }
    if (this.tab === TAB_TASKS) {
      return '任务';
    }
    if (this.tab === TAB_ME) {
      return '我的';
    }
    return '首页';
  }

  private currentTabIndex(): number {
    if (this.tab === TAB_SESSIONS) {
      return 1;
    }
    if (this.tab === TAB_TASKS) {
      return 2;
    }
    if (this.tab === TAB_ME) {
      return 3;
    }
    return 0;
  }

  private switchTab(tab: string): void {
    this.cancelComposerFocusRestore();
    this.stopReadAloud();
    const prevIndex: number = this.currentTabIndex();
    this.tab = tab;
    this.detailOpen = false;
    this.notice = '';
    if (tab === TAB_SESSIONS && typeof this.rebuildGroups === 'function') {
      this.rebuildGroups(this.snap.sessions, this.snap.archivedSessionIds);
    }
    if (tab === TAB_TASKS) {
      this.hub.refreshSessions().catch((_err: Object): void => {});
    }
    if (tab === TAB_ME) {
      this.refreshAccountHeader();
    }
    const nextIndex: number = this.currentTabIndex();
    if (prevIndex === nextIndex) {
      return;
    }
    this.homeComposerFocused = false;
    this.conversationComposerFocused = false;
    this.tabSwitchProgrammatic = true;
    setTimeout((): void => {
      this.tabSwitchProgrammatic = false;
    }, 600);
    try {
      this.hdsTabs.changeIndex(nextIndex);
    } catch (e) {
      /* 首次渲染前控制器未绑定 */
      this.tabSwitchProgrammatic = false;
    }
  }

  /** 长按拖选页签的触感：预置偏硬效果更易感知，不支持时退回短时振动。 */
  private tabScrubHaptic(): void {
    try {
      const effect: vibrator.VibratePreset = {
        type: 'preset',
        effectId: vibrator.HapticFeedback.EFFECT_HARD
      };
      vibrator.startVibration(effect, { usage: 'touch' }).catch((_err: Object): void => {
        tabTimeHaptic();
      });
    } catch (err) {
      tabTimeHaptic();
    }
  }

  private clearTabPressTimer(): void {
    if (this.tabPressTimer >= 0) {
      clearTimeout(this.tabPressTimer);
      this.tabPressTimer = -1;
    }
  }

  /** 悬浮页签栏四个页签项的横向命中区间（与 HdsTabs 默认底栏布局一致）。 */
  private tabIndexFromBarX(x: number): number {
    if (this.tabBarMonitorWidth <= 0) {
      return -1;
    }
    const nx: number = x / this.tabBarMonitorWidth;
    if (nx < 0.09 || nx > 0.91) {
      return -1;
    }
    const raw: number = Math.floor((nx - 0.1106) / 0.1945);
    if (raw < 0) {
      return 0;
    }
    if (raw > 3) {
      return 3;
    }
    return raw;
  }

  private endTabScrub(): void {
    if (!this.tabScrubActive) {
      return;
    }
    this.tabScrubActive = false;
    this.tabScrubIndex = -1;
  }

  /**
   * 页签栏被动触摸监听：不拦截、不消费事件，不主动切换页面，
   * 因此 HdsTabs 原生的点按跳转、长按光圈跟随和页面切换动画都保持原样。
   * 仅在页签栏区域长按进入拖选以及滑过相邻页签项时给出可感知的短振反馈。
   */
  private onTabBarTouchObserve(event: TouchEvent): void {
    let touch: TouchObject | undefined = undefined;
    if (event.touches.length > 0) {
      touch = event.touches[0];
    } else if (event.changedTouches.length > 0) {
      touch = event.changedTouches[0];
    }
    if (touch === undefined) {
      return;
    }
    this.lastTabBarTouchAt = Date.now();
    if (event.type === TouchType.Down) {
      this.clearTabPressTimer();
      this.tabScrubActive = false;
      this.tabScrubIndex = -1;
      this.tabPressIndex = -1;
      /* 只观察底部悬浮页签栏区域，内容区的滚动与长按不触发触觉反馈。 */
      if (this.keyboardOpen) {
        return;
      }
      this.tabPressStartX = touch.x;
      this.tabPressStartY = touch.y;
      this.tabPressIndex = this.tabIndexFromBarX(touch.x);
      if (this.tabPressIndex < 0) {
        return;
      }
      this.tabPressTimer = setTimeout((): void => {
        this.tabPressTimer = -1;
        if (this.tabPressIndex < 0) {
          return;
        }
        this.tabScrubActive = true;
        this.tabScrubIndex = this.tabPressIndex;
        this.tabScrubHaptic();
      }, 320);
    } else if (event.type === TouchType.Move) {
      if (this.tabScrubActive) {
        const nextIndex: number = this.tabIndexFromBarX(touch.x);
        if (nextIndex >= 0 && nextIndex !== this.tabScrubIndex) {
          this.tabScrubIndex = nextIndex;
          this.tabScrubHaptic();
        }
      } else if (this.tabPressIndex >= 0) {
        const dx: number = touch.x - this.tabPressStartX;
        const dy: number = touch.y - this.tabPressStartY;
        if (dx * dx + dy * dy > 400) {
          this.clearTabPressTimer();
          /* 未长按但横向滑过页签栏时也进入滑动反馈；纵向移动视为误触并取消。 */
          if (Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > 12) {
            this.tabScrubActive = true;
            const nextIndex: number = this.tabIndexFromBarX(touch.x);
            if (nextIndex >= 0 && nextIndex !== this.tabPressIndex) {
              this.tabScrubIndex = nextIndex;
              this.tabScrubHaptic();
            } else {
              this.tabScrubIndex = this.tabPressIndex;
            }
          } else {
            this.tabPressIndex = -1;
          }
        }
      }
    } else if (event.type === TouchType.Up || event.type === TouchType.Cancel) {
      this.clearTabPressTimer();
      this.tabPressIndex = -1;
      this.endTabScrub();
    }
  }

  @Builder
  NavItem(tab: string, symbol: Resource, label: string) {
    Column() {
      Column({ space: 3 }) {
        SymbolGlyph(symbol)
          .fontSize(22)
          .fontColor([this.tab === tab && !this.detailOpen ? Light.ACCENT : Light.TEXT_TERTIARY])
        Text(label)
          .fontSize(12)
          .fontWeight(this.tab === tab && !this.detailOpen ? 600 : 400)
          .fontColor(this.tab === tab && !this.detailOpen ? Light.ACCENT : Light.TEXT_TERTIARY)
      }
      .width('100%')
      .height(48)
      .justifyContent(FlexAlign.Center)
      .borderRadius(RADIUS_TILE)
      .backgroundColor(this.tab === tab && !this.detailOpen ? Light.ACCENT_SOFT : Color.Transparent)
      .clickEffect({ level: ClickEffectLevel.LIGHT, scale: PRESS_SCALE_ROW })
      .onClick(() => {
        this.switchTab(tab);
      })
    }
    .layoutWeight(1)
    .padding({ left: 4, right: 4 })
  }

  private homeModelLabel(): string {
    if (this.currentModelName.length > 0) return this.currentModelName;
    if (this.currentModelId.length > 0) return this.currentModelId;
    const def = this.snap.defaultSelection;
    if (def !== undefined && def.modelId.length > 0) return def.modelId;
    return '默认模型';
  }

  private computeHomePermissionLabel(): string {
    if (this.cachedPermissionActive && this.cachedPermissionPreset.length > 0) {
      return this.cachedPermissionLabel.length > 0 ? this.cachedPermissionLabel
        : permissionLabelOf(this.cachedPermissionPreset, this.snap.permissionDefaultOptions);
    }
    if (this.snap.permissionDefaultPreset.length > 0) {
      return permissionLabelOf(this.snap.permissionDefaultPreset, this.permissionOptionsFor('default'));
    }
    if (this.cachedPermissionPreset.length > 0) {
      return this.cachedPermissionLabel.length > 0 ? this.cachedPermissionLabel
        : permissionLabelOf(this.cachedPermissionPreset, this.permissionOptionsFor('default'));
    }
    return '工作区内修改';
  }

  private syncPermissionChipLabel(): void {
    const next: string = this.computeHomePermissionLabel();
    if (this.permissionChipLabel !== next) {
      this.permissionChipLabel = next;
    }
  }

  private homePermissionLabel(): string {
    return this.permissionChipLabel;
  }

  private homeNewPermissionLabel(): string {
    if (this.newPermissionPreset.length > 0) {
      return this.permissionLabelForTarget(this.newPermissionPreset, 'default');
    }
    return this.homePermissionLabel();
  }

  private homeNewPermissionGlyph(): WebUiGlyph {
    if (this.newPermissionPreset.length > 0) {
      return permissionWebGlyph(this.newPermissionPreset);
    }
    return this.homePermissionGlyph();
  }

  private homePermissionGlyph(): WebUiGlyph {
    if (this.cachedPermissionActive && this.cachedPermissionPreset.length > 0) {
      return permissionWebGlyph(this.cachedPermissionPreset);
    }
    if (this.snap.permissionDefaultPreset.length > 0) {
      return permissionWebGlyph(this.snap.permissionDefaultPreset);
    }
    if (this.snap.permissionsCurrent.length > 0) {
      return permissionWebGlyph(this.snap.permissionsCurrent);
    }
    return WebUiGlyph.SHIELD;
  }

  private currentPermissionGlyph(): WebUiGlyph {
    const current: string = this.sessionPermissionValue();
    if (current.length > 0) {
      return permissionWebGlyph(current);
    }
    return WebUiGlyph.SHIELD;
  }

  private onHomeMeta(kind: string): void {
    if (kind === 'host') {
      this.openHostPicker();
    } else if (kind === 'workspace') {
      this.openWorkspaceSheet();
    } else if (kind === 'permission') {
      // 首页权限胶囊只设置当前新会话的权限，不改全局默认权限
      this.openPermissionSheet('new');
    }
  }

  // ───────────────────────── 首页 ─────────────────────────

  @Builder
  StatusHint() {
    if (this.notice.length > 0) {
      Row({ space: 8 }) {
        SymbolGlyph($r('sys.symbol.exclamationmark_circle'))
          .fontSize(16)
          .fontColor([Light.WARNING])
        Text(this.notice)
          .fontSize(12)
          .fontColor(Light.TEXT_SECONDARY)
          .lineHeight(18)
          .layoutWeight(1)
          .maxLines(3)
      }
      .width('100%')
      .padding({ left: 12, right: 12, top: 10, bottom: 10 })
      .borderRadius(RADIUS_PILL)
      .backgroundColor(Light.WARNING_SOFT)
    }
  }

  @Builder
  SessionRow(item: SessionListItem) {
    PressSurface({
      radius: 22,
      baseColor: '#00000000',
      weight: 0,
      onTap: () => {
        this.openSession(item);
      }
    }) {
    Row({ space: 12 }) {
      Stack({ alignContent: Alignment.Center }) {
        SymbolGlyph($r('sys.symbol.doc_text'))
          .fontSize(19)
          .fontColor([Light.ICON])
      }
      .width(40)
      .height(40)
      .borderRadius(13)
      .backgroundColor(Light.TILE_BG)
      .border({ width: 0.5, color: Light.TILE_BORDER })

      Column({ space: 3 }) {
        Row({ space: 6 }) {
          Text(sessionTitle(item))
            .fontSize(15)
            .fontWeight(500)
            .letterSpacing(0.1)
            .fontColor(Light.TEXT)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1)
          if (item.running) {
            Text('运行中')
              .fontSize(12)
              .fontWeight(500)
              .letterSpacing(0.2)
              .fontColor(Light.SUCCESS)
              .padding({ left: 7, right: 7, top: 2, bottom: 2 })
              .borderRadius(9)
              .backgroundColor(Light.SUCCESS_SOFT)
          }
        }
        .width('100%')
        .alignItems(VerticalAlign.Center)
        Text(`${sessionCwdLabel(item.cwd)} · ${timeLabel(item.updatedAt)}`)
          .fontSize(12)
          .fontColor(Light.TEXT_SECONDARY)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .width('100%')
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1)

      MobileSessionIndicator({
        unread: this.sessionRowUnread(item.id),
        failed: this.sessionRowFailed(item.id),
        running: this.sessionRowRunning(item),
        pending: this.sessionPendingKind(item.id)
      })

      SymbolGlyph($r('sys.symbol.chevron_right'))
        .fontSize(12)
        .fontColor([Light.TEXT_TERTIARY])
    }
    .width('100%')
    .constraintSize({ minHeight: 66 })
    .padding({ left: 14, right: 12 })
    .alignItems(VerticalAlign.Center)
    .borderRadius(RADIUS_CARD)
    }
  }

  /** 会话页分组列表的单行：仅标题与相对时间，首尾行圆角拼成整组卡片。 */
  @Builder
  SessionCompactRow(item: SessionListItem, first: boolean, last: boolean) {
    Row({ space: 10 }) {
      Text(sessionTitle(item))
        .fontSize(15)
        .fontWeight(500)
        .letterSpacing(0.1)
        .fontColor(item.blank ? Light.TEXT_SECONDARY : Light.TEXT)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1)
      if (item.blank) {
        Text('未开始')
          .fontSize(12)
          .fontWeight(500)
          .fontColor(Light.TEXT_SECONDARY)
          .padding({ left: 7, right: 7, top: 2, bottom: 2 })
          .borderRadius(9)
          .backgroundColor(Light.TILE_BG)
          .maxLines(1)
      }
      MobileSessionIndicator({
        unread: this.sessionRowUnread(item.id),
        failed: this.sessionRowFailed(item.id),
        running: this.sessionRowRunning(item),
        pending: this.sessionPendingKind(item.id)
      })
      Text(timeLabel(item.updatedAt))
        .fontSize(12)
        .fontColor(Light.TEXT_SECONDARY)
        .maxLines(1)
    }
    .width('100%')
    .height(52)
    .padding({ left: 16, right: 16 })
    .alignItems(VerticalAlign.Center)
    .backgroundColor(Light.SURFACE)
    .border({ width: 0.5, color: Light.BORDER })
    .borderRadius({
      topLeft: first ? 22 : 0,
      topRight: first ? 22 : 0,
      bottomLeft: last ? 22 : 0,
      bottomRight: last ? 22 : 0
    })
    .clickEffect({ level: ClickEffectLevel.LIGHT, scale: PRESS_SCALE_ROW })
    .onTouch((event: TouchEvent): void => { this.onSessionRowTouch(item.id, event); })
    .gesture(LongPressGesture({ duration: 510, repeat: false }).onAction((): void => {
      if (!this.showArchived && !this.featureSheetVisible) { this.showSessionActions(item); }
    }))
    .onClick(() => {
      if (!this.featureSheetVisible) { this.clickSessionRow(item); }
    })
  }

  @Builder
  TopGlassOverlay() {
    if (this.materialSupported) {
      Row()
        .width('100%')
        .height(72)
        .systemMaterial(tintedMaterial('thin', false,
          Light.GLASS_FILL, false))
        .hitTestBehavior(HitTestMode.None)
    } else {
      Row()
        .width('100%')
        .height(72)
        .backdropBlur(24)
        .linearGradient({
          angle: 180,
          colors: [[Light.OVERLAY_1, 0], [Light.OVERLAY_2, 0.55], [Light.OVERLAY_3, 1]]
        })
        .hitTestBehavior(HitTestMode.None)
    }
  }

  @Builder
  HomeMetaChip(label: string, kind: string, weight: number) {
    PressSurface({
      radius: RADIUS_CARD,
      baseColor: '#00000000',
      weight: weight,
      onTap: () => {
        this.onHomeMeta(kind);
      },
      onPress: (pressed: boolean): void => {
        this.homeComposerLight.otherPressed = pressed;
        this.onComposerControlPress(true, pressed);
      }
    }) {
      Row({ space: 5 }) {
        if (kind === 'host') {
          SymbolGlyph($r('sys.symbol.link'))
            .fontSize(13)
            .fontColor([Light.ACCENT])
        } else if (kind === 'workspace') {
          SymbolGlyph($r('sys.symbol.folder'))
            .fontSize(13)
            .fontColor([Light.WARNING])
        } else {
          WebUiIcon({ glyph: this.homeNewPermissionGlyph(), iconSize: 14, color: Light.SUCCESS, strokeWidth: 1.15 })
        }

        Text(kind === 'permission' ? this.homeNewPermissionLabel() : label)
          .fontSize(12.5)
          .fontWeight(500)
          .letterSpacing(0.1)
          .fontColor(Light.TEXT)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .constraintSize({ maxWidth: '82%' })
      }
      .width('100%')
      .height(40)
      .padding({ left: 10, right: 10 })
      .justifyContent(FlexAlign.Center)
      .borderRadius(20)
      .backgroundColor(Light.TILE_BG)
      .border({ width: 0.5, color: this.nativeDark ? '#1FFFFFFF' : '#DCE3EE' })
      .shadow({ radius: 8, color: Light.SHADOW_SOFT, offsetX: 0, offsetY: 2 })
      .systemMaterial(tintedMaterial('thin', true, this.nativeDark ? '#66181A21' : '#99FFFFFF', true,
        topControlLightColor(this.nativeDark)))
      .alignItems(VerticalAlign.Center)
    }
  }

  @Builder
  HomeAttachmentStrip() {
    Scroll() {
      Row({ space: 8 }) {
        ForEach(this.homeInput.files, (file: PickedFile, index: number) => {
          MobileAttachmentPreview({
            source: isImageStaged(file) ? file.uri : '',
            attachmentName: file.name,
            attachmentMeta: homeStagedMeta(file),
            isImage: isImageStaged(file),
            onRemove: (): void => {
              this.removeHomeStaged(index);
            },
            onRemoveTouch: (event: TouchEvent): void => {
              this.onComposerControlTouch(true, event);
            }
          })
        }, (file: PickedFile, index: number) => `staged:${index}:${file.name}:${file.bytes}:${file.uri.startsWith('file://') ? file.uri : ''}`)
      }
      .padding({ left: 4, right: 4 })
      .constraintSize({ minWidth: '100%' })
      .justifyContent(FlexAlign.Start)
    }
    .width('100%')
    .height(90)
    .scrollable(ScrollDirection.Horizontal)
    .fadingEdge(true, { fadingEdgeLength: LengthMetrics.vp(18) })
    .scrollBar(BarState.Off)
  }

  private discardMissingAttachments(draft: MobileTextDraft): void {
    if ((draft !== this.homeInput && draft !== this.sessionInput) ||
      draft.draftHost !== this.composerHost || !draft.restoredNeedsAttachments) {
      return;
    }
    draft.restoredNeedsAttachments = false;
    if (draft === this.sessionInput) { this.sessionMissingAttachments = false; }
    draft.markEdited();
    this.persistMobileDraft(draft);
    this.flushMobileDraftsNow();
  }

  @Builder
  MissingDraftAttachments(draft: MobileTextDraft) {
    Row({ space: 8 }) {
      SymbolGlyph($r('sys.symbol.doc_text')).fontSize(15).fontColor([Light.WARNING])
      Text($r('app.string.mobile_draft_restored_attachments'))
        .fontSize(13)
        .fontColor(Light.TEXT)
        .layoutWeight(1)
      Button($r('app.string.mobile_draft_without_attachments'))
        .height(32)
        .fontSize(13)
        .fontColor(Light.ACCENT)
        .padding({ left: 12, right: 12 })
        .backgroundColor(Light.ACCENT_SOFT)
        .focusOnTouch(false)
        .onClick((): void => { this.discardMissingAttachments(draft); })
    }
    .width('100%')
    .padding({ left: 12, right: 6, top: 5, bottom: 5 })
    .borderRadius(20)
    .backgroundColor(this.materialSupported ? Color.Transparent : Light.CARD_STRONG)
    .systemMaterial(tintedMaterial('regular', true, Light.GLASS_THICK, true, topControlLightColor(this.nativeDark)))
  }

  @Builder
  HomeComposerBlock() {
    Column({ space: this.compactHome() ? 10 : 20 }) {
        // 悬浮输入卡
        Column({ space: 12 }) {
          if (this.homeInput.restoredNeedsAttachments) {
            this.MissingDraftAttachments(this.homeInput)
          }
          if (this.homeInput.files.length > 0) {
            this.HomeAttachmentStrip()
          }
          TextArea({ text: $$this.homeInput.text, placeholder: '描述你想完成的任务…' })
            .id(COMPOSER_INPUT_ID_HOME)
            .enableKeyboardOnFocus(true)
            .stopBackPress(true)
            .onFocus((): void => {
              this.homeComposerFocused = true;
            })
            .onBlur((): void => {
              this.homeComposerFocused = false;
            })
            .onChange((text: string): void => { this.editHomeInput(text); })
            .accessibilityText('任务输入框')
            .fontSize(16)
            .lineHeight(24)
            .fontColor(Light.TEXT)
            .placeholderColor(Light.TEXT_TERTIARY)
            .backgroundColor(Color.Transparent)
            .borderRadius(0)
            .padding({ left: 4, right: 4 })
            .height(this.homeComposerInputHeight())
            .width('100%')

          if (this.homeInput.plan || this.homeInput.goal.length > 0 || this.homeInput.agentPreset.length > 0) {
            Scroll() {
              Row({ space: 8 }) {
                if (this.homeInput.plan) {
                  Row({ space: 5 }) {
                    WebUiIcon({ glyph: WebUiGlyph.PLAN, iconSize: 13, color: Light.ACCENT, strokeWidth: 1.15 })
                    Text('计划模式')
                      .fontSize(12)
                      .fontWeight(600)
                      .fontColor(Light.ACCENT)
                    SymbolGlyph($r('sys.symbol.xmark'))
                      .fontSize(12)
                      .fontColor([Light.ACCENT])
                  }
                  .height(32)
                  .padding({ left: 9, right: 8 })
                  .borderRadius(RADIUS_TILE)
                  .backgroundColor(Light.ACCENT_SOFT)
                  .alignItems(VerticalAlign.Center)
                  .clickEffect({ level: ClickEffectLevel.LIGHT, scale: PRESS_SCALE_SMALL })
                  .transition(TransitionEffect.OPACITY.animation({ duration: 220, curve: Curve.EaseOut })
                    .combine(TransitionEffect.scale({ x: 0.86, y: 0.86 }).animation({
                      duration: 300,
                      curve: curves.springMotion(0.34, 0.82)
                    })))
                  .focusOnTouch(false)
                  .onTouch((event: TouchEvent): void => { this.onComposerControlTouch(true, event); })
                  .onClick(() => {
                    this.getUIContext().animateTo({ duration: 220, curve: Curve.EaseOut }, (): void => {
                      this.homeInput.plan = false;
                    });
                  })
                }
                if (this.homeInput.goal.length > 0) {
                  Row({ space: 5 }) {
                    WebUiIcon({ glyph: WebUiGlyph.GOAL, iconSize: 13, color: Light.ACCENT, strokeWidth: 1.15 })
                    Text(`目标 · ${this.homeInput.goal}`)
                      .fontSize(12)
                      .fontWeight(600)
                      .fontColor(Light.ACCENT)
                      .maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis })
                      .constraintSize({ maxWidth: 150 })
                    SymbolGlyph($r('sys.symbol.xmark'))
                      .fontSize(12)
                      .fontColor([Light.ACCENT])
                  }
                  .height(32)
                  .padding({ left: 9, right: 8 })
                  .borderRadius(RADIUS_TILE)
                  .backgroundColor(Light.ACCENT_SOFT)
                  .alignItems(VerticalAlign.Center)
                  .clickEffect({ level: ClickEffectLevel.LIGHT, scale: PRESS_SCALE_SMALL })
                  .transition(TransitionEffect.OPACITY.animation({ duration: 220, curve: Curve.EaseOut })
                    .combine(TransitionEffect.scale({ x: 0.86, y: 0.86 }).animation({
                      duration: 300,
                      curve: curves.springMotion(0.34, 0.82)
                    })))
                  .focusOnTouch(false)
                  .onTouch((event: TouchEvent): void => { this.onComposerControlTouch(true, event); })
                  .onClick(() => {
                    this.getUIContext().animateTo({ duration: 220, curve: Curve.EaseOut }, (): void => {
                      this.clearHomeGoal();
                    });
                  })
                }
                if (this.homeInput.agentPreset.length > 0) {
                  Row({ space: 5 }) {
                    WebUiIcon({ glyph: WebUiGlyph.AGENT_PRESET, iconSize: 13, color: Light.ACCENT, strokeWidth: 1.15 })
                    Text(`${localized(getContext(this), $r('app.string.mobile_agent_preset_tag_prefix'))} · ${this.agentPresetText(this.homeInput.agentPreset)}`)
                      .fontSize(12)
                      .fontWeight(600)
                      .fontColor(Light.ACCENT)
                      .maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis })
                      .constraintSize({ maxWidth: 150 })
                    SymbolGlyph($r('sys.symbol.xmark'))
                      .fontSize(12)
                      .fontColor([Light.ACCENT])
                  }
                  .height(32)
                  .padding({ left: 9, right: 8 })
                  .borderRadius(RADIUS_TILE)
                  .backgroundColor(Light.ACCENT_SOFT)
                  .alignItems(VerticalAlign.Center)
                  .accessibilityText($r('app.string.mobile_agent_preset_remove'))
                  .clickEffect({ level: ClickEffectLevel.LIGHT, scale: PRESS_SCALE_SMALL })
                  .transition(TransitionEffect.OPACITY.animation({ duration: 220, curve: Curve.EaseOut })
                    .combine(TransitionEffect.scale({ x: 0.86, y: 0.86 }).animation({
                      duration: 300,
                      curve: curves.springMotion(0.34, 0.82)
                    })))
                  .focusOnTouch(false)
                  .onTouch((event: TouchEvent): void => { this.onComposerControlTouch(true, event); })
                  .onClick(() => {
                    if (this.sending) {
                      return;
                    }
                    this.getUIContext().animateTo({ duration: 220, curve: Curve.EaseOut }, (): void => {
                      this.clearHomeAgentPreset();
                    });
                  })
                }
              }
              .padding({ left: 1, right: 1 })
              .constraintSize({ minWidth: '100%' })
              .justifyContent(FlexAlign.Start)
            }
            .width('100%')
            .height(34)
            .scrollable(ScrollDirection.Horizontal)
            .fadingEdge(true, { fadingEdgeLength: LengthMetrics.vp(18) })
            .scrollBar(BarState.Off)
            .transition(TransitionEffect.OPACITY.animation({ duration: 220, curve: Curve.EaseOut })
              .combine(TransitionEffect.translate({ y: -6 }).animation({ duration: 260, curve: Curve.EaseOut })))
          }

          Row({ space: 10 }) {
            Button({ type: ButtonType.Circle }) {
              if (this.homeAttachBusy) {
                LoadingProgress()
                  .width(18)
                  .height(18)
                  .color(Light.ACCENT)
              } else {
                SymbolGlyph($r('sys.symbol.plus'))
                  .fontSize(18)
                  .fontWeight(600)
                  .fontColor([this.homeInput.files.length > 0 || this.homeInput.plan || this.homeInput.goal.length > 0
                    || this.homeInput.agentPreset.length > 0 ? Light.ACCENT : Light.ICON])
                  .rotate({ angle: this.homeToolsVisible ? 45 : 0 })
                  .animation({ duration: 280, curve: curves.springMotion(0.34, 0.82) })
              }
            }
            .width(40)
            .height(40)
            .backgroundColor(this.homeInput.files.length > 0 || this.homeInput.plan || this.homeInput.goal.length > 0
              || this.homeInput.agentPreset.length > 0 ? Light.ACCENT_SOFT : Light.TILE_BG)
            .systemMaterial(tintedMaterial('thin', true,
              Light.GLASS_FILL, false, topControlLightColor(this.nativeDark)))
            .border({ width: 0.5, color: Light.TILE_BORDER })
            .animation({ duration: 240, curve: Curve.EaseOut })
            .focusOnTouch(false)
            .accessibilityText('添加内容或指令')
            .responseRegion({ x: -3, y: -3, width: 46, height: 46 })
            .clickEffect({ level: ClickEffectLevel.LIGHT, scale: PRESS_SCALE_SMALL })
            .onTouch((event: TouchEvent) => { this.onHomeOtherTouch(event); })
            .onClick(() => { this.homeToolsVisible = true; })
            .bindPopup(this.homeToolsVisible, this.addMenuOptions(true))

            Blank()

            Row({ space: 5 }) {
              WebUiIcon({ glyph: WebUiGlyph.MODEL, iconSize: 15, color: Light.ACCENT, strokeWidth: 1.2 })
              Text(this.homeModelLabel())
                .fontSize(12)
                .fontWeight(500)
                .letterSpacing(0.1)
                .fontColor(Light.TEXT)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .constraintSize({ maxWidth: Math.max(0, Math.min(170, this.shellWidth - 284)) })
              SymbolGlyph($r('sys.symbol.chevron_right'))
                .fontSize(12)
                .fontColor([Light.TEXT_TERTIARY])
                .rotate({ angle: 90 })
            }
            .height(40)
            .padding({ left: 12, right: 10 })
            .borderRadius(20)
            .backgroundColor(Light.SURFACE_ALT)
            .systemMaterial(tintedMaterial('thin', true, Light.GLASS_FILL, false,
              topControlLightColor(this.nativeDark)))
            .border({ width: 0.5, color: Light.TILE_BORDER })
            .alignItems(VerticalAlign.Center)
            .focusOnTouch(false)
            .clickEffect({ level: ClickEffectLevel.LIGHT, scale: PRESS_SCALE_ROW })
            .onTouch((event: TouchEvent) => { this.onHomeOtherTouch(event); })
            .onClick(() => {
              this.openModelSheet('default');
            })

            this.HomeDictationButton()

            HomeSendButton({
              lightState: this.homeComposerLight,
              accentTint: this.systemAccentTint(),
              dark: this.nativeDark,
              canSend: this.homeCanSend(),
              onTap: () => {
                this.quickSend().catch((_err: Object) => {});
              }
            })
          }
          .width('100%')
          .alignItems(VerticalAlign.Center)
        }
      .width('100%')
      .padding({ left: 14, right: 14, top: 18, bottom: 12 })
      .borderRadius(28)
      .backgroundColor(Light.CARD)
      .border({ width: 0.5, color: Light.CARD_BORDER })
      .shadow({ radius: 18, color: Light.SHADOW_CARD, offsetX: 0, offsetY: 6 })
      .systemMaterial(tintedMaterial('thick', false,
        Light.GLASS_THICK, true))

        // 输入框下方工具栏（本机 / 工作空间 / 权限）
        Row({ space: 8 }) {
          this.HomeMetaChip(this.activeHostLabel(), 'host', 0.9)
          this.HomeMetaChip(this.workspaceLabel(), 'workspace', 1.55)
          this.HomeMetaChip(this.homeNewPermissionLabel(), 'permission', 1.15)
        }
        .width('100%')
        .height(40)
        .alignItems(VerticalAlign.Center)
    }
    .width('100%')
    .constraintSize({ minHeight: this.homeComposerBarHeight() - 30 })
    .alignItems(HorizontalAlign.Center)
  }


  @Builder
  HomeComposerTabBar() {
    Column() {
      this.HomeComposerBlock()
    }
    .width('100%')
    .height('100%')
    .padding({ left: 18, right: 18 })
    .justifyContent(FlexAlign.Center)
    .alignItems(HorizontalAlign.Center)
  }

  /**
   * 沉浸光感材质仅对导航标题栏 / 横向 Tabs 底部 TabBar 生效。
   * 用一个单页签、透明背板的 HdsTabs 作为承载层，把输入卡放进底部 TabBar 区域；
   * 外层对齐滚动内容中的实际占位，用显式动画过渡，避免窗口 RESIZE 的原生布局动画
   * 先把承载层下推再拉回造成的输入卡抖动。
   */
  @Builder
  HomeComposerOverlay() {
    Stack({ alignContent: Alignment.TopStart }) {
      Row() {
        HdsTabs() {
          TabContent() {
          }
          .tabBar(this.HomeComposerTabBar())
        }
        // 承载层铺满屏幕，给输入卡四周阴影留出绘制空间；卡片自身由 TabBar 内边距保持原宽度
        .width('100%')
        .height(this.homeComposerBarHeight())
        .vertical(false)
        .scrollable(false)
        .barPosition(BarPosition.End)
        .barHeight(this.homeComposerBarHeight())
        .barBackgroundColor(Color.Transparent)
        .barBackgroundBlurStyle(BlurStyle.NONE)
        .focusOnTouch(false)
      }
      .width('100%')
      .height(this.homeComposerBarHeight())
      .justifyContent(FlexAlign.Center)
      .position({ x: 0, y: this.homeComposerY >= 0 ? this.homeComposerY : homeComposerTopY(this.compactHome() ? 18 : 193) })
      .hitTestBehavior(HitTestMode.Transparent)
    }
    .width('100%')
    .height('100%')
    .translate({ y: -this.homeScrollY })
    .hitTestBehavior(HitTestMode.Transparent)
    .onAreaChange((_oldArea: Area, newArea: Area) => {
      const nextHeight: number = Number(newArea.height);
      if (nextHeight > 0) {
        this.syncHomeViewportCompact(nextHeight);
      }
    })
  }

  private homeBootAccent(): string {
    return this.hostBootError.length > 0 ? Light.WARNING : Light.ACCENT;
  }

  /** 启动卡片循环动画：核心呼吸、光点绕轨、光环扩散、三点波依次起伏。 */
  private startHomeBootAnimations(): void {
    this.getUIContext().keyframeAnimateTo({ delay: 0, iterations: -1 }, [
      { duration: 900, curve: Curve.EaseInOut, event: () => { this.bootPulse = 0.3; } },
      { duration: 900, curve: Curve.EaseInOut, event: () => { this.bootPulse = 1; } }
    ]);
    this.getUIContext().animateTo({ duration: 2600, curve: Curve.Linear, iterations: -1 }, () => {
      this.bootSpin = 360;
    });
    this.getUIContext().animateTo({ duration: 1800, curve: Curve.EaseOut, iterations: -1 }, () => {
      this.bootHalo = 1;
    });
    this.getUIContext().keyframeAnimateTo({ delay: 0, iterations: -1 }, [
      { duration: 340, curve: Curve.EaseInOut, event: () => { this.bootDotA = 1; } },
      { duration: 340, curve: Curve.EaseInOut, event: () => { this.bootDotA = 0.28; } }
    ]);
    this.getUIContext().keyframeAnimateTo({ delay: -170, iterations: -1 }, [
      { duration: 340, curve: Curve.EaseInOut, event: () => { this.bootDotB = 1; } },
      { duration: 340, curve: Curve.EaseInOut, event: () => { this.bootDotB = 0.28; } }
    ]);
    this.getUIContext().keyframeAnimateTo({ delay: -340, iterations: -1 }, [
      { duration: 340, curve: Curve.EaseInOut, event: () => { this.bootDotC = 1; } },
      { duration: 340, curve: Curve.EaseInOut, event: () => { this.bootDotC = 0.28; } }
    ]);
  }

  @Builder
  HomeBootStatusCard() {
    Row({ space: 12 }) {
      Stack({ alignContent: Alignment.Center }) {
        Circle()
          .width(30)
          .height(30)
          .fill(Color.Transparent)
          .stroke(this.homeBootAccent())
          .strokeWidth(1.2)
          .opacity(0.5 * (1 - this.bootHalo))
          .scale({
            x: 0.8 + this.bootHalo * 0.9,
            y: 0.8 + this.bootHalo * 0.9
          })
        Circle()
          .width(28)
          .height(28)
          .fill(Color.Transparent)
          .stroke(this.homeBootAccent())
          .strokeWidth(1)
          .opacity(0.22)
        Stack({ alignContent: Alignment.Top }) {
          Circle()
            .width(5)
            .height(5)
            .fill(this.homeBootAccent())
        }
        .width(28)
        .height(28)
        .rotate({ angle: this.bootSpin })
        Circle()
          .width(11)
          .height(11)
          .fill(this.homeBootAccent())
          .opacity(0.72 + 0.28 * this.bootPulse)
          .scale({
            x: 0.85 + 0.2 * this.bootPulse,
            y: 0.85 + 0.2 * this.bootPulse
          })
          .shadow({ radius: 10, color: this.homeBootAccent(), offsetX: 0, offsetY: 0 })
      }
      .width(42)
      .height(42)

      Column({ space: 4 }) {
        Row({ space: 5 }) {
          Text('正在启动本地核心')
            .fontSize(14)
            .fontWeight(600)
            .letterSpacing(0.2)
            .fontColor(Light.TEXT)
          Row({ space: 3 }) {
            Circle()
              .width(3)
              .height(3)
              .fill(this.homeBootAccent())
              .opacity(0.28 + 0.72 * this.bootDotA)
            Circle()
              .width(3)
              .height(3)
              .fill(this.homeBootAccent())
              .opacity(0.28 + 0.72 * this.bootDotB)
            Circle()
              .width(3)
              .height(3)
              .fill(this.homeBootAccent())
              .opacity(0.28 + 0.72 * this.bootDotC)
          }
          .alignItems(VerticalAlign.Center)
          .margin({ top: 3 })
        }
        .alignItems(VerticalAlign.Center)

        Text(this.hostBootError.length > 0 ? this.hostBootError : '正在准备会话、工作区与模型服务')
          .fontSize(12)
          .lineHeight(17)
          .fontColor(this.hostBootError.length > 0 ? Light.DANGER : Light.TEXT_SECONDARY)
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
        if (this.hostBootError.length > 0) {
          Button('恢复模式')
            .height(32)
            .fontSize(12)
            .onClick((): void => {
              this.onOpenRecovery();
            })
        }
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1)
    }
    .width('100%')
    .padding({ left: 12, right: 14, top: 12, bottom: 12 })
    .borderRadius(20)
    .linearGradient({
      angle: 135,
      colors: [
        [this.nativeDark ? '#2A3346' : '#FFFFFF', 0],
        [this.nativeDark ? '#191D26' : '#F4F8FF', 1]
      ]
    })
    .border({ width: 0.7, color: this.nativeDark ? '#334C7FE0' : '#D7E5FF' })
    .shadow({ radius: 18, color: Light.SHADOW_SOFT, offsetX: 0, offsetY: 6 })
    .onAppear(() => {
      this.startHomeBootAnimations();
    })
    .transition(TransitionEffect.OPACITY.animation({ duration: 240, curve: Curve.EaseOut })
      .combine(TransitionEffect.translate({ y: 14 }).animation({
        duration: 420,
        curve: curves.springMotion(0.34, 0.86)
      }))
      .combine(TransitionEffect.scale({ x: 0.96, y: 0.96 }).animation({
        duration: 420,
        curve: curves.springMotion(0.34, 0.86)
      })))
  }

  @Builder
  HomeTab() {
    Stack({ alignContent: Alignment.TopStart }) {
    Scroll(this.homeScroller) {
      Column({ space: 20 }) {
        if (!this.compactHome()) {
          // 无品牌标识的简洁首页：留白、分时问候与清晰的输入卡构成主视觉
          Column({ space: 8 }) {
            Text(`${greetingForHour(new Date().getHours())}，想完成什么？`)
              .fontSize(27)
              .fontWeight(600)
              .letterSpacing(0.4)
              .fontColor(Light.TEXT)
            Text('对话、文件与任务，一个入口完成')
              .fontSize(14)
              .letterSpacing(0.3)
              .fontColor(Light.TEXT_SECONDARY)
          }
          .width('100%')
          .alignItems(HorizontalAlign.Center)
          .padding({ top: 100, bottom: 4 })
        }

        // 输入区由横向页签底栏承载层渲染，保持原高度占位
        Column()
          .width('100%')
          .height(this.homeComposerBlockHeight())
          .onAreaChange((_oldArea: Area, newArea: Area): void => {
            // 隐藏首页不跟随详情页键盘通知更新输入卡位置；首次定位仍需完成。
            if (this.homeComposerY >= 0 && !this.homeLayoutVisible()) {
              return;
            }
            // position 相对于滚动内容，滚动偏移仅由外层 translate 处理一次。
            const nextY: number = homeComposerTopY(Number(newArea.position.y));
            if (this.homeComposerY < 0) {
              this.homeComposerY = nextY;
            } else if (Math.abs(nextY - this.homeComposerY) > 0.5) {
              this.getUIContext().animateTo({ duration: 240, curve: Curve.FastOutSlowIn }, (): void => {
                this.homeComposerY = nextY;
              });
            }
          })

        if (this.launchUrl.length === 0) {
          this.HomeBootStatusCard()
        }

        this.StatusHint()

        if (this.snap.pending.length > 0 || this.runningSessions().length > 0) {
          Row({ space: 12 }) {
            Stack({ alignContent: Alignment.Center }) {
              SymbolGlyph($r('sys.symbol.checkmark_circle'))
                .fontSize(19)
                .fontColor([Light.ICON])
            }
            .width(40)
            .height(40)
            .borderRadius(13)
            .backgroundColor(Light.TILE_BG)
            .border({ width: 0.5, color: Light.TILE_BORDER })
            Column({ space: 3 }) {
              Text(this.snap.pending.length > 0 ? `有 ${this.snap.pending.length} 项待处理` : `${this.runningSessions().length} 个会话运行中`)
                .fontSize(15)
                .fontWeight(500)
                .fontColor(Light.TEXT)
              Text('点按查看任务进度并处理审批')
                .fontSize(12)
                .fontColor(Light.TEXT_SECONDARY)
            }
            .alignItems(HorizontalAlign.Start)
            .layoutWeight(1)
            SymbolGlyph($r('sys.symbol.chevron_right'))
              .fontSize(12)
              .fontColor([Light.TEXT_TERTIARY])
          }
          .width('100%')
          .padding(14)
          .borderRadius(RADIUS_CARD)
          .backgroundColor(Light.CARD_STRONG)
          .border({ width: 0.5, color: Light.CARD_BORDER })
          .shadow({ radius: 18, color: Light.SHADOW_SOFT, offsetX: 0, offsetY: 6 })
          .clickEffect({ level: ClickEffectLevel.LIGHT, scale: PRESS_SCALE_ROW })
          .onClick(() => {
            this.switchTab(TAB_TASKS);
          })
        }

      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 18, bottom: 132 })
    }
    .width('100%')
    .height('100%')
    .align(Alignment.TopStart)
    .fadingEdge(true, { fadingEdgeLength: LengthMetrics.vp(28) })
    .scrollBar(BarState.Off)
    .onScroll((_xOffset: number, yOffset: number): void => {
      const scrolled: boolean = yOffset > 6;
      if (scrolled !== this.homeScrolled) {
        this.homeScrolled = scrolled;
      }
      const current: number = this.homeScroller.currentOffset().yOffset;
      if (Math.abs(current - this.homeScrollY) > 0.25) {
        this.homeScrollY = current;
      }
    })
    if (this.homeScrolled) {
      this.TopGlassOverlay()
    }
    this.HomeComposerOverlay()
    }
    .width('100%')
    .height('100%')
  }

  // ───────────────────────── 会话列表 ─────────────────────────

  private onHeaderLeftTouch(event: TouchEvent): void {
    if (event.type === TouchType.Down) {
      this.headerTopLight.leftPressed = true;
    } else if (event.type === TouchType.Up || event.type === TouchType.Cancel) {
      this.headerTopLight.leftPressed = false;
    }
  }

  private onHomeOtherTouch(event: TouchEvent): void {
    if (event.type === TouchType.Down) {
      this.homeComposerLight.otherPressed = true;
      this.armComposerFocusRestore(COMPOSER_FOCUS_HOME);
    } else if (event.type === TouchType.Up || event.type === TouchType.Cancel) {
      this.homeComposerLight.otherPressed = false;
      if (event.type === TouchType.Up) {
        this.scheduleComposerFocusRestore(COMPOSER_FOCUS_RESTORE_DELAY_MS);
      } else if (this.composerFocusTarget === COMPOSER_FOCUS_HOME) {
        this.cancelComposerFocusRestore();
      }
    }
  }

  /** 输入区控件的按下/抬起：只记录与恢复，不拦截触摸，手势与点空白收键盘保持原样。 */
  private onComposerControlTouch(home: boolean, event: TouchEvent): void {
    const target: string = home ? COMPOSER_FOCUS_HOME : COMPOSER_FOCUS_CONVERSATION;
    if (event.type === TouchType.Down) {
      this.armComposerFocusRestore(target);
    } else if (event.type === TouchType.Up) {
      this.scheduleComposerFocusRestore(COMPOSER_FOCUS_RESTORE_DELAY_MS);
    } else if (event.type === TouchType.Cancel && this.composerFocusTarget === target) {
      this.cancelComposerFocusRestore();
    }
  }

  private onComposerControlPress(home: boolean, pressed: boolean): void {
    const target: string = home ? COMPOSER_FOCUS_HOME : COMPOSER_FOCUS_CONVERSATION;
    if (pressed) {
      this.armComposerFocusRestore(target);
    } else {
      this.scheduleComposerFocusRestore(COMPOSER_FOCUS_RESTORE_DELAY_MS);
    }
  }

  private composerFocusContextFor(target: string): string {
    if (target === COMPOSER_FOCUS_HOME) {
      if (this.tab !== TAB_HOME || this.detailOpen || this.composerHost !== this.activeHostId) {
        return '';
      }
      return this.tab + '|' + this.composerHost + '|' + this.activeHostId;
    }
    if (target === COMPOSER_FOCUS_CONVERSATION) {
      if (!this.detailOpen || this.composerSession.length === 0
        || this.composerSession !== this.snap.selectedSessionId
        || this.composerSession !== this.hub.snapshot().selectedSessionId) {
        return '';
      }
      return this.composerHost + '|' + this.activeHostId + '|' + this.composerSession;
    }
    return '';
  }

  /** 按下输入区控件前键盘原本展开才留凭据；已收起的键盘绝不因为点击控件被强制弹起。 */
  private armComposerFocusRestore(target: string): void {
    if (!this.active || !this.keyboardOpen) {
      return;
    }
    const context: string = this.composerFocusContextFor(target);
    if (context.length === 0) {
      return;
    }
    this.composerFocusToken++;
    this.composerFocusTarget = target;
    this.composerFocusContext = context;
  }

  private clearComposerFocusTimer(): void {
    if (this.composerFocusTimer >= 0) {
      clearTimeout(this.composerFocusTimer);
      this.composerFocusTimer = -1;
    }
  }

  private scheduleComposerFocusRestore(delayMs: number): void {
    if (this.composerFocusTarget === COMPOSER_FOCUS_NONE) {
      return;
    }
    this.clearComposerFocusTimer();
    const token: number = ++this.composerFocusToken;
    this.composerFocusTimer = setTimeout((): void => {
      this.composerFocusTimer = -1;
      if (token !== this.composerFocusToken) {
        return;
      }
      this.restoreComposerFocus();
    }, delayMs);
  }

  private clearComposerFocusArm(): void {
    this.composerFocusToken++;
    this.composerFocusTarget = COMPOSER_FOCUS_NONE;
    this.composerFocusContext = '';
  }

  private cancelComposerFocusRestore(): void {
    this.clearComposerFocusArm();
    this.clearComposerFocusTimer();
  }

  /** 系统选择器/浮层/听写弹窗仍在展示时绝不抢焦点；离开当前页、换会话或返回时凭据已作废。 */
  private composerFocusBlocked(closing: boolean): boolean {
    return this.pendingSheetVisible
      || (!closing && (this.sheet.length > 0 || this.featureSheetVisible || this.sheetDismissing))
      || this.hostPickerOpen || this.homeToolsVisible || this.chatToolsVisible
      || this.aboutOpen || this.systemPickerActive || this.dictationPermissionDialogOpen
      || this.dictationPermissionBusy || this.dictationState === MOBILE_DICTATION_REQUESTING;
  }

  private restoreComposerFocus(closing: boolean = false): void {
    const target: string = this.composerFocusTarget;
    if (target === COMPOSER_FOCUS_NONE) {
      return;
    }
    if (!this.active) {
      this.cancelComposerFocusRestore();
      return;
    }
    if (!this.appForegroundActive) {
      return;
    }
    if (this.composerFocusContextFor(target) !== this.composerFocusContext) {
      this.cancelComposerFocusRestore();
      return;
    }
    if (this.composerFocusBlocked(closing)) {
      return;
    }
    const alreadyFocused: boolean = target === COMPOSER_FOCUS_HOME
      ? this.homeComposerFocused
      : this.conversationComposerFocused;
    if (!closing) {
      this.clearComposerFocusArm();
    }
    if (alreadyFocused && this.keyboardOpen) {
      return;
    }
    const inputId: string = target === COMPOSER_FOCUS_HOME
      ? COMPOSER_INPUT_ID_HOME
      : COMPOSER_INPUT_ID_CONVERSATION;
    try {
      this.getUIContext().getFocusController().requestFocus(inputId);
    } catch (e) {
      /* 输入框已卸载或暂不可获焦：保持当前焦点，不重试、不回退页面或会话 */
    }
  }

  /** 会话行按下预读：松手后仍由原 onClick 选择与导航；滚动/侧滑/长按/取消等只让预读失效。 */
  private clearSessionPressTimers(): void {
    if (this.pressPrefetchLongTimer >= 0) {
      clearTimeout(this.pressPrefetchLongTimer);
      this.pressPrefetchLongTimer = -1;
    }
    if (this.pressPrefetchReleaseTimer >= 0) {
      clearTimeout(this.pressPrefetchReleaseTimer);
      this.pressPrefetchReleaseTimer = -1;
    }
  }

  private cancelSessionPressPrefetch(): void {
    this.clearSessionPressTimers();
    this.pressPrefetchTarget = '';
    this.pressPrefetchCancelled = false;
    this.hub.cancelPressPrefetch();
  }

  private clickSessionRow(item: SessionListItem): void {
    if (this.pressPrefetchTarget === item.id && this.pressPrefetchCancelled) {
      this.cancelSessionPressPrefetch();
      return;
    }
    this.openSession(item);
  }

  private onSessionRowTouch(sessionId: string, event: TouchEvent): void {
    if (event.type === TouchType.Down) {
      this.clearSessionPressTimers();
      this.pressPrefetchTarget = sessionId;
      this.pressPrefetchCancelled = false;
      let touch: TouchObject | undefined = undefined;
      if (event.touches.length > 0) {
        touch = event.touches[0];
      } else if (event.changedTouches.length > 0) {
        touch = event.changedTouches[0];
      }
      this.pressPrefetchStartX = touch === undefined ? 0 : touch.screenX;
      this.pressPrefetchStartY = touch === undefined ? 0 : touch.screenY;
      this.hub.prefetchSessionOnPress(sessionId);
      this.pressPrefetchLongTimer = setTimeout((): void => {
        this.pressPrefetchLongTimer = -1;
        if (this.pressPrefetchTarget === sessionId) {
          this.pressPrefetchCancelled = true;
          this.hub.cancelPressPrefetch();
        }
      }, PRESS_PREFETCH_LONG_MS);
    } else if (event.type === TouchType.Move) {
      if (this.pressPrefetchCancelled || this.pressPrefetchTarget !== sessionId) {
        return;
      }
      let moved: TouchObject | undefined = undefined;
      if (event.touches.length > 0) {
        moved = event.touches[0];
      } else if (event.changedTouches.length > 0) {
        moved = event.changedTouches[0];
      }
      if (moved === undefined) {
        return;
      }
      const dx: number = moved.screenX - this.pressPrefetchStartX;
      const dy: number = moved.screenY - this.pressPrefetchStartY;
      if (dx * dx + dy * dy > PRESS_PREFETCH_SLOP * PRESS_PREFETCH_SLOP) {
        this.pressPrefetchCancelled = true;
        this.clearSessionPressTimers();
        this.hub.cancelPressPrefetch();
      }
    } else if (event.type === TouchType.Up) {
      if (this.pressPrefetchTarget !== sessionId) {
        return;
      }
      if (this.pressPrefetchLongTimer >= 0) {
        clearTimeout(this.pressPrefetchLongTimer);
        this.pressPrefetchLongTimer = -1;
      }
      // 松手后原 onClick 同步消费预读；若未命中点击则短暂等待后失效，避免残留。
      if (this.pressPrefetchReleaseTimer >= 0) {
        clearTimeout(this.pressPrefetchReleaseTimer);
      }
      this.pressPrefetchReleaseTimer = setTimeout((): void => {
        this.pressPrefetchReleaseTimer = -1;
        if (this.pressPrefetchTarget === sessionId) {
          this.pressPrefetchTarget = '';
          this.hub.cancelPressPrefetch();
        }
      }, PRESS_PREFETCH_RELEASE_IDLE_MS);
    } else if (event.type === TouchType.Cancel) {
      if (this.pressPrefetchTarget === sessionId) {
        this.cancelSessionPressPrefetch();
      }
    }
  }

  /*
   * 会话页顶部导航栏放在会话页 TabContent 内部，随根 HdsTabs 横向滑页一起移动。
   * ArkUI 沉浸光感对普通组件仅限定在导航标题栏 / 横向页签底栏区域生效，
   * 因此用单页签透明背板的 HdsTabs 底部 TabBar 作为材质承载层。
   */
  @Builder
  SessionsHeaderRow() {
    Row({ space: 8 }) {
      Stack({ alignContent: Alignment.Center }) {
        Row({ space: 4 }) {
          Text(`会话 ${this.activeSessionCount()}`)
            .fontSize(13)
            .fontWeight(this.showArchived ? FontWeight.Regular : FontWeight.Medium)
            .fontColor(this.showArchived ? Light.TEXT_SECONDARY : Light.TEXT)
            .textAlign(TextAlign.Center)
            .layoutWeight(1)
            .height(36)
            .borderRadius(18)
            .backgroundColor(this.showArchived ? Color.Transparent : Light.SURFACE)
            .systemMaterial(sessionSegmentMaterial(!this.showArchived, this.nativeDark))
            .onClick(() => { this.setShowArchived(false); })
          Text(`归档 ${this.archivedSessionCount()}`)
            .fontSize(13)
            .fontWeight(this.showArchived ? FontWeight.Medium : FontWeight.Regular)
            .fontColor(this.showArchived ? Light.TEXT : Light.TEXT_SECONDARY)
            .textAlign(TextAlign.Center)
            .layoutWeight(1)
            .height(36)
            .borderRadius(18)
            .backgroundColor(this.showArchived ? Light.SURFACE : Color.Transparent)
            .systemMaterial(sessionSegmentMaterial(this.showArchived, this.nativeDark))
            .onClick(() => { this.setShowArchived(true); })
        }
        .width('100%')
        .height(44)
        .padding(4)
        .borderRadius(RADIUS_CARD)
        .backgroundColor(Light.TRACK_BG)
        .systemMaterial(tintedMaterial('thin', true,
          Light.GLASS_FILL, false, topControlLightColor(this.nativeDark)))
        .scale({ x: this.sessionSearchOpen ? 0.93 : 1, y: this.sessionSearchOpen ? 0.93 : 1 })
        .translate({ x: this.sessionSearchOpen ? -16 : 0 })
        .opacity(this.sessionSearchOpen ? 0 : 1)
        .animation({ duration: 280, curve: curves.springMotion(0.32, 0.86) })
        .hitTestBehavior(this.sessionSearchOpen ? HitTestMode.None : HitTestMode.Default)
        .onTouch((event: TouchEvent) => { this.onHeaderLeftTouch(event); })

        Row({ space: 6 }) {
          SymbolGlyph($r('sys.symbol.magnifyingglass'))
            .fontSize(15)
            .fontColor([Light.TEXT_TERTIARY])
          TextInput({ text: this.sessionQuery, placeholder: '搜索会话标题或工作区' })
            .id('sessionSearchInput')
            .fontSize(13)
            .fontColor(Light.TEXT)
            .placeholderColor(Light.TEXT_TERTIARY)
            .backgroundColor(Color.Transparent)
            .borderRadius(0)
            .padding({ left: 0, right: 0, top: 0, bottom: 0 })
            .height(40)
            .layoutWeight(1)
            .enterKeyType(EnterKeyType.Search)
            .caretColor(Light.ACCENT)
            .onChange((value: string) => {
              this.sessionQuery = value;
              this.onSessionQueryChanged();
            })
            .onSubmit((): void => { this.onSessionQueryChanged(true); })
          if (this.sessionQuery.length > 0) {
            Stack({ alignContent: Alignment.Center }) {
              SymbolGlyph($r('sys.symbol.xmark'))
                .fontSize(12)
                .fontColor([Light.TEXT_SECONDARY])
            }
            .width(26)
            .height(26)
            .borderRadius(13)
            .backgroundColor(Light.SURFACE_ALT)
            .systemMaterial(tintedMaterial('thin', true,
              Light.GLASS_FILL, false, topControlLightColor(this.nativeDark)))
            .responseRegion({ x: -9, y: -9, width: 44, height: 44 })
            .accessibilityText('清空搜索内容')
            .onClick(() => {
              this.sessionQuery = '';
              this.onSessionQueryChanged();
            })
          }
          Button($r('app.string.mobile_search_small'))
            .fontSize(13)
            .height(39)
            .backgroundColor(Color.Transparent)
            .fontColor(Light.ACCENT)
            .padding({ left: 8, right: 8 })
            .onClick((): void => { this.openMessageSearch(); })
        }
        .width('100%')
        .height(44)
        .padding({ left: 12, right: 8 })
        .borderRadius(RADIUS_CARD)
        .backgroundColor(Light.SURFACE)
        .border({ width: 0.5, color: Light.BORDER })
        .systemMaterial(tintedMaterial('thick', true,
          Light.GLASS_THICK, true, topControlLightColor(this.nativeDark)))
        .opacity(this.sessionSearchOpen ? 1 : 0)
        .scale({ x: this.sessionSearchOpen ? 1 : 0.88, y: 1 })
        .translate({ x: this.sessionSearchOpen ? 0 : 18 })
        .visibility(this.sessionSearchOpen ? Visibility.Visible : Visibility.Hidden)
        .enabled(this.sessionSearchOpen)
        .animation({ duration: 280, curve: curves.springMotion(0.32, 0.86) })
        .hitTestBehavior(this.sessionSearchOpen ? HitTestMode.Default : HitTestMode.None)
        .onTouch((event: TouchEvent) => { this.onHeaderLeftTouch(event); })
      }
      .layoutWeight(1)
      .height(44)

      Button({ type: ButtonType.Circle }) {
        SymbolGlyph($r(this.sessionSearchOpen ? 'sys.symbol.xmark' : 'sys.symbol.magnifyingglass'))
          .fontSize(this.sessionSearchOpen ? 17 : 19)
          .fontColor([this.sessionSearchOpen ? Light.ACCENT : Light.ICON])
      }
      .width(44)
      .height(44)
      .backgroundColor(Light.SURFACE)
      .border({ width: 0.5, color: Light.TILE_BORDER })
      .systemMaterial(tintedMaterial('thick', true,
        Light.GLASS_THICK, true, topControlLightColor(this.nativeDark)))
      .accessibilityText(this.sessionSearchOpen ? '关闭搜索' : '搜索会话')
      .onTouch((event: TouchEvent) => { this.onHeaderLeftTouch(event); })
      .onClick(() => {
        if (this.sessionSearchOpen) {
          this.sessionSearchOpen = false;
          this.cancelSessionSearchTimers();
          this.getUIContext().getFocusController().clearFocus();
          if (this.sessionQuery.length > 0) {
            this.sessionQuery = '';
            this.onSessionQueryChanged();
          }
        } else {
          this.sessionSearchOpen = true;
          this.sessionFocusTimer = setTimeout((): void => {
            this.sessionFocusTimer = -1;
            if (this.sessionSearchOpen && this.tab === TAB_SESSIONS && !this.detailOpen) {
              this.getUIContext().getFocusController().requestFocus('sessionSearchInput');
            }
          }, 260);
        }
      })

      SessionAddButton({
        lightState: this.headerTopLight,
        accentTint: this.systemAccentTint(),
        dark: this.nativeDark,
        onTap: () => { this.newSession().catch((_err: Object) => {}); }
      })
    }
    .width('100%')
    .padding({ left: 16, right: 16, top: 6 + SESSIONS_HEADER_SHADOW_ROOM, bottom: 6 + SESSIONS_HEADER_SHADOW_ROOM })
    .alignItems(VerticalAlign.Center)
  }

  @Builder
  SessionsHeaderTabBar() {
    Column() {
      this.SessionsHeaderRow()
    }
    .width('100%')
    .height('100%')
    .justifyContent(FlexAlign.Center)
  }
  private archiveSnackBarInstance(): HdsSnackBar {
    if (this.archiveSnackBar === undefined) {
      this.archiveSnackBar = new HdsSnackBar(this.getUIContext());
    }
    return this.archiveSnackBar;
  }

  private showArchiveUndoToast(sid: string, title: string): void {
    const snack: HdsSnackBar = this.archiveSnackBarInstance();
    snack.dismiss();
    const icon: SnackBarIconOptions = {
      icon: $r('sys.symbol.archivebox')
    };
    const message: SnackBarMessageOptions = {
      title: `已归档「${title}」`
    };
    const operation: SnackBarOperationOptions = {
      operationType: SnackBarOperationType.TEXT_ONLY,
      content: '撤销',
      onContentClick: (): void => {
        snack.dismiss();
        this.undoArchiveSession(sid);
      }
    };
    const style: SnackBarStyleOptions = {
      duration: 5000
    };
    snack.show(icon, message, operation, style);
  }

  private async archiveSessionFromList(item: SessionListItem): Promise<void> {
    const sid: string = item.id;
    const title: string = sessionTitle(item);
    const applyOptimisticHide = (): void => {
      this.pendingUnarchivedIds = this.pendingUnarchivedIds.filter((id: string): boolean => id !== sid);
      if (this.pendingArchivedIds.indexOf(sid) < 0) {
        this.pendingArchivedIds = this.pendingArchivedIds.concat([sid]);
      }
      this.rebuildGroups(this.snap.sessions, this.snap.archivedSessionIds);
    };
    this.sessionsScroller.closeAllSwipeActions({ onFinish: applyOptimisticHide });
    setTimeout(applyOptimisticHide, 200);
    const note: ActionNotice = await this.hub.archiveSession(sid);
    if (note.code === 'session.archived') {
      this.showArchiveUndoToast(sid, title);
    } else {
      this.pendingArchivedIds = this.pendingArchivedIds.filter((id: string): boolean => id !== sid);
      this.rebuildGroups(this.snap.sessions, this.snap.archivedSessionIds);
      const reason: string = note.params['reason'] ?? note.code;
      this.notice = `归档失败：${reason}`;
    }
  }

  private undoArchiveSession(sid: string): void {
    if (sid.length === 0) {
      return;
    }
    this.pendingArchivedIds = this.pendingArchivedIds.filter((id: string): boolean => id !== sid);
    if (this.pendingUnarchivedIds.indexOf(sid) < 0) {
      this.pendingUnarchivedIds = this.pendingUnarchivedIds.concat([sid]);
    }
    this.rebuildGroups(this.snap.sessions, this.snap.archivedSessionIds);
    this.hub.unarchiveSession(sid).then((note: ActionNotice) => {
      if (note.code !== 'session.unarchived') {
        const reason: string = note.params['reason'] ?? note.code;
        this.notice = `撤销归档失败：${reason}`;
        this.pendingUnarchivedIds = this.pendingUnarchivedIds.filter((id: string): boolean => id !== sid);
      } else {
        this.pendingUnarchivedIds = this.pendingUnarchivedIds.filter((id: string): boolean => id !== sid);
      }
      this.rebuildGroups(this.snap.sessions, this.snap.archivedSessionIds);
    }).catch((_err: Object) => {
      this.notice = '撤销归档失败';
      this.pendingUnarchivedIds = this.pendingUnarchivedIds.filter((id: string): boolean => id !== sid);
      this.rebuildGroups(this.snap.sessions, this.snap.archivedSessionIds);
    });
  }
  private sessionSwipeAction(item: SessionListItem): SwipeActionOptions {
    if (this.showArchived) {
      return {};
    }
    return {
      end: {
        builder: (): void => {
          this.SessionArchiveAction(item);
        },
        onAction: (): void => {
          this.archiveSessionFromList(item).catch((_err: Object): void => {});
        },
        actionAreaDistance: 76
      }
    };
  }

  private sessionGroupKey(group: SessionGroup): string {
    const scope: string = this.showArchived ? 'a' : 's';
    return `${scope}:${group.cwd.length > 0 ? group.cwd : '__default__'}`;
  }

  private isGroupCollapsed(group: SessionGroup): boolean {
    return this.collapsedGroupKeys.indexOf(this.sessionGroupKey(group)) >= 0;
  }

  private toggleGroupCollapsed(group: SessionGroup): void {
    const key: string = this.sessionGroupKey(group);
    if (this.collapsedGroupKeys.indexOf(key) >= 0) {
      this.collapsedGroupKeys = this.collapsedGroupKeys.filter((k: string): boolean => k !== key);
    } else {
      this.collapsedGroupKeys = this.collapsedGroupKeys.concat([key]);
    }
    // 折叠状态参与分组懒加载键，主动刷新可见分组只重建被切换的那一组。
    this.sessionGroupSource.setData(this.showArchived ? this.archivedGroups : this.sessionGroups);
  }

  @Builder
  SessionGroupHeader(group: SessionGroup) {
    Row({ space: 8 }) {
      SymbolGlyph(group.cwd === 'dshm:pinned' ? $r('sys.symbol.pin') : $r('sys.symbol.folder'))
        .fontSize(14)
        .fontColor([Light.ACCENT])
      Text(group.label)
        .fontSize(13)
        .fontWeight(600)
        .letterSpacing(0.2)
        .fontColor(Light.TEXT)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1)
      Text(`${group.sessions.length}`)
        .fontSize(12)
        .fontWeight(500)
        .fontColor(Light.TEXT_SECONDARY)
        .padding({ left: 7, right: 7, top: 2, bottom: 2 })
        .borderRadius(9)
        .backgroundColor(this.nativeDark ? '#24FFFFFF' : '#12000000')
      SymbolGlyph($r('sys.symbol.chevron_right'))
        .fontSize(12)
        .fontWeight(FontWeight.Bold)
        .fontColor([Light.TEXT_TERTIARY])
        .rotate({ angle: this.isGroupCollapsed(group) ? 0 : 90 })
        .animation({ duration: 200, curve: Curve.FastOutSlowIn })
    }
    .width('100%')
    .padding({ left: 12, right: 12, top: 8, bottom: 8 })
    .borderRadius(RADIUS_PILL)
    .backgroundColor(Light.BG)
    .systemMaterial(tintedMaterial('thin', true, this.nativeDark ? '#B3000000' : '#CCFFFFFF', false))
    .alignItems(VerticalAlign.Center)
    .clickEffect({ level: ClickEffectLevel.LIGHT, scale: PRESS_SCALE_ROW })
    .accessibilityText(`${group.label}，${group.sessions.length} 个会话，${this.isGroupCollapsed(group) ? '已折叠' : '已展开'}`)
    .onClick(() => {
      this.toggleGroupCollapsed(group);
    })
  }

  @Builder
  SessionArchiveAction(item: SessionListItem) {
    Row({ space: 5 }) {
      SymbolGlyph($r('sys.symbol.archivebox'))
        .fontSize(16)
        .fontColor([Light.ON_ACCENT])
      Text('归档')
        .fontSize(13)
        .fontWeight(600)
        .fontColor(Light.ON_ACCENT)
    }
    .width(76)
    .height('100%')
    .justifyContent(FlexAlign.Center)
    .borderRadius(RADIUS_CARD)
    .backgroundColor(Light.ACCENT)
    .alignItems(VerticalAlign.Center)
    .onClick(() => {
      this.archiveSessionFromList(item).catch((_err: Object): void => {});
    })
  }

  /** 会话页空态卡：直接读 @State（全局 @Builder 按值传参不会随状态变化重绘）。 */
  @Builder
  SessionsEmptyCard() {
    Column({ space: 12 }) {
      Stack({ alignContent: Alignment.Center }) {
        SymbolGlyph($r('sys.symbol.doc_text'))
          .fontSize(23)
          .fontColor([Light.ICON])
      }
      .width(50)
      .height(50)
      .borderRadius(RADIUS_TILE)
      .backgroundColor(Light.TILE_BG)
      .border({ width: 0.5, color: Light.TILE_BORDER })
      Text(this.snap.phase === HubPhase.LIVE ? (this.showArchived ? '没有归档会话' : '暂无会话') : '正在连接 Host…')
        .fontSize(15)
        .fontWeight(500)
        .letterSpacing(0.1)
        .fontColor(Light.TEXT)
      Text(this.snap.lastError.length > 0 ? this.snap.lastError : '连接就绪后，这里会列出当前主机的全部会话。')
        .fontSize(12)
        .fontColor(Light.TEXT_SECONDARY)
        .textAlign(TextAlign.Center)
        .lineHeight(19)
    }
    .width('100%')
    .padding({ left: 24, right: 24, top: 28, bottom: 28 })
    .borderRadius(RADIUS_CARD)
    .backgroundColor(Light.SURFACE)
    .border({ width: 0.5, color: Light.BORDER })
    .alignItems(HorizontalAlign.Center)
  }

  @Builder
  SessionsTab() {
    Stack({ alignContent: Alignment.TopStart }) {
    if ((this.showArchived ? this.archivedGroups : this.sessionGroups).length === 0) {
      Scroll(this.sessionsScroller) {
        Column({ space: 12 }) {
          this.StatusHint()
          if (this.sessionSearching()) {
            EmptyCard($r('sys.symbol.magnifyingglass'), '没有匹配的会话',
              '换个关键词试试，或清空搜索查看全部会话。')
          } else {
            this.SessionsEmptyCard()
          }
        }
        .width('100%')
        .padding({ left: 16, right: 16, top: 78, bottom: 110 })
      }
      .width('100%')
      .height('100%')
      .align(Alignment.TopStart)
      .fadingEdge(true, { fadingEdgeLength: LengthMetrics.vp(28) })
      .scrollBar(BarState.Off)
    } else {
      List({ space: 10, scroller: this.sessionsScroller }) {
        if (this.notice.length > 0) {
          ListItem() {
            this.StatusHint()
          }
        }
        LazyForEach(this.sessionGroupSource, (group: SessionGroup) => {
          ListItemGroup({ header: this.SessionGroupHeader(group) }) {
            if (!this.isGroupCollapsed(group)) {
              LazyForEach(group.rows, (item: SessionListItem, index: number) => {
                ListItem() {
                  this.SessionCompactRow(item, index === 0, index === group.sessions.length - 1)
                }
                .swipeAction(this.sessionSwipeAction(item))
              }, (item: SessionListItem, index: number) => this.sessionItemLazyKey(item, index, group.sessions.length))
            }
          }
        }, (group: SessionGroup) => this.sessionGroupLazyKey(group))
      }
      .width('100%')
      .height('100%')
      .padding({ left: 16, right: 16 })
      .cachedCount(3)
      // 用 contentStart/EndOffset 预留悬浮控件空间，避免 padding 收缩绘制区把内容裁在 HdsTabs 上方
      .contentStartOffset(78)
      .contentEndOffset(110)
      .sticky(StickyStyle.Header)
      .onScrollStart((): void => { this.cancelSessionPressPrefetch(); })
      .edgeEffect(EdgeEffect.Spring)
      .fadingEdge(true, { fadingEdgeLength: LengthMetrics.vp(28) })
      .scrollBar(BarState.Off)
    }
      HdsTabs() {
        TabContent() {
        }
        .tabBar(this.SessionsHeaderTabBar())
      }
      .width('100%')
      .height(56 + SESSIONS_HEADER_SHADOW_ROOM * 2)
      .translate({ y: -SESSIONS_HEADER_SHADOW_ROOM })
      .vertical(false)
      .scrollable(false)
      .barPosition(BarPosition.End)
      .barHeight(56 + SESSIONS_HEADER_SHADOW_ROOM * 2)
      .barBackgroundColor(Color.Transparent)
      .barBackgroundBlurStyle(BlurStyle.NONE)
    }
    .width('100%')
    .height('100%')
  }

  // ───────────────────────── 会话详情 ─────────────────────────

  private pendingSheetItemKey(item: PendingItem): string {
    const ticket: string = item.approvalTicket === undefined ? '' : String(item.approvalTicket);
    return `${this.activeHostId}|${this.composerHost}|${this.composerSession}|${item.sessionId}|${item.kind}|` +
      `${item.id}|${item.at}|${ticket}|${this.pendingSheetItemIdentity(item)}`;
  }

  private pendingSheetItemIdentity(item: PendingItem): number {
    const existing: number | undefined = this.pendingSheetIdentity.get(item);
    if (existing !== undefined) {
      return existing;
    }
    this.pendingSheetIdentitySeq++;
    this.pendingSheetIdentity.set(item, this.pendingSheetIdentitySeq);
    return this.pendingSheetIdentitySeq;
  }

  /** 仅当前前台会话详情、Host 连接就绪且没有其它浮层/系统弹窗抢占时允许展示待答浮窗。 */
  private pendingSheetAllowed(): boolean {
    if (!this.active || !this.appForegroundActive || !this.detailOpen || this.connectBusy) {
      return false;
    }
    if (this.composerHost !== this.activeHostId || this.composerSession.length === 0 ||
      this.composerSession !== this.snap.selectedSessionId) {
      return false;
    }
    if (!this.snap.connected || this.snap.phase !== HubPhase.LIVE) {
      return false;
    }
    if (this.featureSheetVisible || this.sheetDismissing || this.sheet.length > 0 || this.hostPickerOpen || this.aboutOpen ||
      this.scanMode.length > 0 || this.huaweiAccountOpen || this.cloudSyncOpen ||
      this.systemPickerActive || this.dictationPermissionBusy || this.dictationPermissionDialogOpen) {
      return false;
    }
    return true;
  }

  /** 当前选中会话里按顺序排在最前的可答待决项（审批或提问，含多题、方案审批与系统审批）。 */
  private firstPendingSheetItem(): PendingItem | undefined {
    const pending: PendingItem[] = this.pendingForSelected();
    for (let i = 0; i < pending.length; i++) {
      const item: PendingItem = pending[i];
      if (item.kind === PendingKind.APPROVAL || item.kind === PendingKind.QUESTION) {
        return item;
      }
    }
    return undefined;
  }

  /** 供 ForEach 使用的当前浮窗条目：键不一致或条目消失时为空，配合唯一键重建防草稿/回调串题。 */
  private pendingSheetItems(): PendingItem[] {
    if (!this.pendingSheetVisible || this.pendingSheetKey.length === 0) {
      return [];
    }
    const pending: PendingItem[] = this.pendingForSelected();
    for (let i = 0; i < pending.length; i++) {
      const item: PendingItem = pending[i];
      if (this.pendingSheetItemKey(item) === this.pendingSheetKey) {
        return [item];
      }
    }
    return [];
  }

  /**
   * 按 Host 快照、前后台、详情归属、连接与其它浮层状态收敛待答浮窗。
   * 回答成功不在这里乐观关闭：以 Host pending 消失为准，失败时条目仍在，浮窗保留供重试。
   */
  private syncPendingSheet(): void {
    // 旧待决项已被换掉时清掉其审核票号，避免残留禁用新题；仍在列表中的在途审核保留票号。
    if (this.pendingApprovalTicket >= 0) {
      let ticketAlive: boolean = false;
      const currentPending: PendingItem[] = this.pendingForSelected();
      for (let i = 0; i < currentPending.length; i++) {
        const row: PendingItem = currentPending[i];
        if (row.kind === PendingKind.APPROVAL && row.approvalTicket === this.pendingApprovalTicket) {
          ticketAlive = true;
          break;
        }
      }
      if (!ticketAlive) {
        this.pendingApprovalTicket = -1;
      }
    }
    if (this.pendingSheetAllowed()) {
      const item: PendingItem | undefined = this.firstPendingSheetItem();
      if (item !== undefined) {
        const key: string = this.pendingSheetItemKey(item);
        if (!this.pendingSheetVisible) {
          // 首次弹出前主动收回主输入框恢复计划并清焦点；已弹出后的输入焦点保持不动。
          this.cancelComposerFocusRestore();
          this.pendingSheetKey = key;
          this.pendingSheetShowTicket++;
          this.pendingSheetVisible = true;
          try {
            this.getUIContext().getFocusController().clearFocus();
          } catch (e) {
            /* 当前没有可清焦点的输入框 */
          }
          return;
        }
        if (this.pendingSheetKey !== key) {
          this.pendingSheetKey = key;
        }
        return;
      }
    }
    this.hidePendingSheet();
    if (typeof this.syncReadingAck === 'function') {
      this.syncReadingAck();
    }
  }

  private onPendingGuardChanged(): void {
    this.syncPendingSheet();
  }

  private hidePendingSheet(): void {
    if (this.pendingSheetVisible) {
      this.pendingSheetTicket = this.pendingSheetShowTicket;
      this.pendingSheetVisible = false;
      this.readingAckAttempt = '';
    }
  }

  private onPendingSheetWillDisappear(): void {
    // 只记录当前可见绑定的退场开始票据；旧绑定残留票据不覆盖新绑定。
    if (this.pendingSheetTicket === 0 || this.pendingSheetTicket === this.pendingSheetShowTicket) {
      this.pendingSheetTicket = this.pendingSheetShowTicket;
    }
  }

  private onPendingSheetDisappear(): void {
    if (this.pendingSheetVisible && this.pendingSheetTicket !== this.pendingSheetShowTicket
      && this.pendingSheetAllowed() && this.firstPendingSheetItem() !== undefined) {
      // 旧绑定退场回调迟到或尚未确认对应绑定：保留当前可见性与键，绝不闪断后续问题。
      this.pendingSheetTicket = 0;
      return;
    }
    if (this.pendingSheetVisible) {
      // 系统已收回浮窗时归一本地状态，避免 visible 残留导致假显示死锁。
      this.pendingSheetVisible = false;
    }
    this.pendingSheetKey = '';
    this.pendingSheetTicket = 0;
    this.syncPendingSheet();
  }

  // 同组按最长题预留空间，翻页时不反复调整高度。长方案与复杂审批保留大窗口。
  private pendingSheetHeight(): number | SheetSize {
    if (!this.pendingSheetVisible) { return 466; }
    if (this.keyboardOpen) { return SheetSize.LARGE; }
    const item = this.pendingSheetItems()[0];
    if (!item || item.kind === PendingKind.APPROVAL) { return 526; }
    if (!item.questions || !item.questions.length) { return SheetSize.LARGE; }
    let height: number = 390;
    for (const question of item.questions) {
      if (question.planReview || question.approvalKind || question.detail.length > 180 ||
        question.choices.length > 5) { return SheetSize.LARGE; }
      const extra = Math.min(140, Math.ceil((question.title.length + question.detail.length) / 28) * 23);
      height = Math.max(height, 314 + extra + question.choices.length * 60);
    }
    return height;
  }

  @Builder
  PendingSheetLayer() {
    Column({ space: 8 }) {
      Row({ space: 10 }) {
        SymbolGlyph($r('sys.symbol.exclamationmark_circle'))
          .fontSize(18)
          .fontColor([Light.WARNING])
        Column({ space: 2 }) {
          Text($r('app.string.mobile_pending_sheet_title'))
            .fontSize(18)
            .fontWeight(FontWeight.Bold)
            .fontColor(Light.TEXT)
          Text($r('app.string.mobile_pending_sheet_hint'))
            .fontSize(12)
            .fontColor(Light.TEXT_SECONDARY)
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1)
      }
      .width('100%')
      .padding({ left: 4, right: 4, top: 2, bottom: 2 })

      Scroll() {
        Column({ space: 12 }) {
          ForEach(this.pendingSheetItems(), (item: PendingItem) => {
            this.PendingCard(item);
          }, (item: PendingItem): string => this.pendingSheetItemKey(item))
        }
        .width('100%')
        .padding({ bottom: 8 })
      }
      .width('100%')
      .layoutWeight(1)
      .align(Alignment.Top)
      .scrollBar(BarState.Off)
      .edgeEffect(EdgeEffect.Spring)
    }
    .width('100%')
    .height('100%')
    .padding({ left: 16, right: 16, top: 6, bottom: 14 })
  }

  @Builder
  PendingCard(item: PendingItem) {
    Column({ space: 12 }) {
      if (item.kind === PendingKind.APPROVAL) {
        Row({ space: 10 }) {
          SymbolGlyph($r('sys.symbol.exclamationmark_circle'))
            .fontSize(20)
            .fontColor([Light.WARNING])
          Text($r('app.string.mobile_approval_hint'))
            .fontSize(14)
            .fontWeight(FontWeight.Medium)
            .fontColor(Light.WARNING)
          Blank()
          if (this.pendingApprovalTicket === item.approvalTicket) {
            LoadingProgress().width(17).height(17).color(Light.ACCENT)
          }
        }
        .width('100%')
        Text(item.title || $r('app.string.mobile_approval_title'))
          .fontSize(16)
          .fontWeight(FontWeight.Medium)
          .fontColor(Light.TEXT)
          .width('100%')
        if (item.detail.length > 0) {
          Text(item.detail)
            .fontSize(14)
            .lineHeight(21)
            .fontColor(Light.TEXT_SECONDARY)
            .width('100%')
        }
        if (this.hub.approvalCommand(item)) {
          Text(this.hub.approvalCommand(item))
            .fontSize(13)
            .lineHeight(19)
            .fontFamily(this.chatCodeFamily)
            .fontColor(Light.TEXT)
            .wordBreak(WordBreak.BREAK_ALL)
            .width('100%')
            .padding(12)
            .borderRadius(12)
            .backgroundColor(Light.PRESS_BG)
        } else if (item.title === 'bash' || item.title === 'terminal_send') {
          Text($r('app.string.mobile_approval_missing'))
            .fontSize(13)
            .fontColor(Light.WARNING)
            .width('100%')
        }
        Row({ space: 10 }) {
          Button($r('app.string.mobile_approval_no'))
            .fontSize(14)
            .fontWeight(600)
            .height(44)
            .layoutWeight(1)
            .padding(0)
            .backgroundColor(this.materialSupported ? dangerTint() : Light.DANGER)
            .systemMaterial(actionButtonMaterial(dangerTint()))
            .fontColor(Color.White)
            .onClick(() => { this.decidePending(item, false); })
          Button($r('app.string.mobile_approval_once'))
            .fontSize(14)
            .fontWeight(600)
            .height(44)
            .layoutWeight(1)
            .padding(0)
            .backgroundColor(this.materialSupported ? accentTint() : Light.ACCENT)
            .systemMaterial(actionButtonMaterial(accentTint()))
            .fontColor(Color.White)
            .onClick(() => { this.decidePending(item, true); })
        }
        .width('100%')
        .enabled(this.pendingApprovalTicket < 0 && item.approvalTicket !== undefined)
      } else {
        if (item.questionContinued) {
          Text($r('app.string.mobile_question_late')).fontSize(13).fontColor(Light.WARNING).width('100%')
        }
        MobileQuestionCard({
          draft: questionDraftFor(item),
          waitVisible: this.detailOpen && this.appForegroundActive && this.pendingSheetVisible,
          watchWait: (update: (state: string, seconds: number) => void): QuestionWait | undefined =>
            this.hub.watchQuestionWait(item, update),
          canCancel: false,
          bodyFamily: this.chatTextFamily,
          codeFamily: this.chatCodeFamily,
          bodySize: this.chatBodyFontSize,
          codeSize: this.chatCodeFontSize,
          sendAnswer: (answers: AskUserQuestionAnswerItem[]): Promise<boolean> => {
            if ((this.snap.archivedSessionIds ?? []).includes(this.snap.selectedSessionId) ||
              (this.hub.snapshot().archivedSessionIds ?? []).includes(this.hub.snapshot().selectedSessionId) ||
              (this.snap.archivedSessionIds ?? []).includes(this.snap.subagentParentId ?? '') ||
              (this.hub.snapshot().archivedSessionIds ?? []).includes(this.hub.snapshot().subagentParentId ?? '')) {
              return Promise.resolve(false);
            }
            return this.hub.answerQuestionGroup(item, answers);
          },
          cancelGroup: (): Promise<boolean> => this.hub.cancelQuestionGroup(item)
        })
      }
    }
    .width('100%')
    .padding(14)
    .borderRadius(20)
    .backgroundColor(this.materialSupported ? (this.nativeDark ? '#B8202126' : '#DAFFFFFF') : Light.SURFACE)
    .systemMaterial(tintedMaterial('regular', false, Light.GLASS_THICK, true, topControlLightColor(this.nativeDark)))
    .border({ width: 0.5, color: item.kind === PendingKind.APPROVAL ? Light.WARNING_BORDER : Light.TILE_BORDER })
  }

  private pendingForSelected(): PendingItem[] {
    if (this.pendingReady) {
      return this.cachedPending;
    }
    const out: PendingItem[] = [];
    const sid: string = this.snap.selectedSessionId;
    for (let i = 0; i < this.snap.pending.length; i++) {
      const item: PendingItem = this.snap.pending[i];
      if (item.sessionId.length === 0 || item.sessionId === sid) {
        out.push(item);
      }
    }
    this.cachedPending = out;
    this.pendingReady = true;
    return out;
  }

  private composerHint(): string {
    if (this.snap.subagentParentId) {
      return this.activeHostLabel() + ' · ' + subagentModeLabel(this.snap.subagentMode);
    }
    const current: string = this.sessionPermissionValue();
    if (current.length > 0) {
      return `${this.activeHostLabel()} · ${this.permissionLabelForTarget(current, 'session')}`;
    }
    return `${this.activeHostLabel()} · ${this.phaseLabel()}`;
  }

  /** 已由 .52 submittedPlan 投影的 exit_plan_mode 调用；普通工具和旧版投影仍走原工具行。 */
  private isSubmittedPlan(item: TrajectoryItem): boolean {
    if (item.kind !== TrajectoryKind.TOOL || item.toolName !== 'exit_plan_mode') {
      return false;
    }
    const title: string | undefined = item.submittedPlanTitle;
    const markdown: string | undefined = item.submittedPlanMarkdown;
    return title !== undefined && title.length > 0 && markdown !== undefined && markdown.length > 0;
  }

  private submittedPlanTitle(item: TrajectoryItem): string {
    return item.submittedPlanTitle ?? item.toolName;
  }

  private planItemKey(item: TrajectoryItem): string {
    return item.callId.length > 0 ? 'plan:' + item.callId : 'plan-id:' + item.id;
  }

  /** 只遍历当前助手回合已有的工具，按 callId 去重出各版已提交计划，避免扫描完整轨迹。 */
  private turnPlans(entry: ConversationEntry): TrajectoryItem[] {
    const plans: TrajectoryItem[] = [];
    if (entry.tools.length === 0) {
      return plans;
    }
    const seen: Set<string> = new Set<string>();
    for (let i = 0; i < entry.tools.length; i++) {
      const item: TrajectoryItem = entry.tools[i];
      if (!this.isSubmittedPlan(item)) {
        continue;
      }
      const key: string = item.callId.length > 0 ? item.callId : item.id;
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      plans.push(item);
    }
    return plans;
  }

  private workToolCount(entry: ConversationEntry): number {
    let count: number = 0;
    for (let i = 0; i < entry.tools.length; i++) {
      if (!this.isSubmittedPlan(entry.tools[i])) {
        count++;
      }
    }
    return count;
  }

  private lastWorkTool(entry: ConversationEntry): TrajectoryItem | undefined {
    for (let i = entry.tools.length - 1; i >= 0; i--) {
      if (!this.isSubmittedPlan(entry.tools[i])) {
        return entry.tools[i];
      }
    }
    return undefined;
  }

  /** 压缩摘要只读上下文：本机或远程主机、会话、连接代际与当前快照全部一致才允许打开/读取。 */
  private compactContextCurrent(key: string, generation: number, host: string, hostRevision: number,
    session: string): boolean {
    if (key.length === 0 || session.length === 0 || hostRevision < 0) {
      return false;
    }
    if (!this.messageSessionCurrent(key, generation)) {
      return false;
    }
    const hubSnap: HubSnapshot = this.hub.snapshot();
    return this.activeHostId === host && this.composerHost === host
      && hubSnap.connected === true && this.snap.connected === true
      && hubSnap.selectedSessionId === session && this.snap.selectedSessionId === session
      && this.snap.sessionActionHost === hostRevision && this.hub.terminalHostRevision() === hostRevision;
  }

  /** 当前轨迹仍存在同 id/摘要位置且结构有效的压缩标记。 */
  private compactMarkerAllowed(id: string, summarySeq: number): boolean {
    if (id.length === 0 || !Number.isSafeInteger(summarySeq) || summarySeq < 0) {
      return false;
    }
    const trajectory: TrajectoryItem[] = this.snap.trajectory;
    for (let i = 0; i < trajectory.length; i++) {
      const item: TrajectoryItem = trajectory[i];
      if (item.kind !== TrajectoryKind.COMPACTION) {
        continue;
      }
      const info: CompactionInfo | undefined = item.compaction;
      if (info !== undefined && info.id === id && info.summarySeq === summarySeq && compactionHasSummary(info)) {
        return true;
      }
    }
    return false;
  }

  private compactPreviewCurrent(ticket: number): boolean {
    if (this.sheet !== 'compactPreview' || ticket <= 0 || ticket !== this.compactPreviewTicket
      || this.compactPreviewId.length === 0 || !Number.isSafeInteger(this.compactPreviewSeq)
      || this.compactPreviewSeq < 0) {
      return false;
    }
    if (!this.compactContextCurrent(this.compactPreviewOwner, this.compactPreviewGeneration, this.compactPreviewHost,
      this.compactPreviewHostRevision, this.compactPreviewSession)) {
      return false;
    }
    return this.compactPreviewSession === this.snap.selectedSessionId
      && this.compactMarkerAllowed(this.compactPreviewId, this.compactPreviewSeq);
  }

  /** 点击历史压缩标记后只打开只读浮窗；不发送消息、不自动触发压缩。 */
  private openCompactPreview(item: TrajectoryItem): void {
    const info: CompactionInfo | undefined = item.compaction;
    if (item.kind !== TrajectoryKind.COMPACTION || info === undefined || !compactionHasSummary(info)) {
      return;
    }
    if (this.sheet.length > 0 || this.connectBusy) {
      return;
    }
    const key: string = this.composerKey;
    const generation: number = this.connectGeneration;
    const host: string = this.activeHostId;
    const hostRevision: number = this.hub.terminalHostRevision();
    const session: string = this.snap.selectedSessionId;
    if (!this.compactContextCurrent(key, generation, host, hostRevision, session)) {
      return;
    }
    if (!this.compactMarkerAllowed(info.id, info.summarySeq)) {
      return;
    }
    const ticket: number = ++this.compactPreviewTicket;
    this.compactPreviewId = info.id;
    this.compactPreviewSeq = info.summarySeq;
    this.compactPreviewOwner = key;
    this.compactPreviewGeneration = generation;
    this.compactPreviewHost = host;
    this.compactPreviewHostRevision = hostRevision;
    this.compactPreviewSession = session;
    this.notice = '';
    this.cancelComposerFocusRestore();
    this.getUIContext().getFocusController().clearFocus();
    this.showSheet('compactPreview');
    if (!this.compactPreviewCurrent(ticket)) {
      this.closeSheet();
    }
  }

  /** 摘要仅在浮窗挂载后按需读取；主机/会话/代际/关闭后的旧回包一律丢弃。 */
  private compactPreviewLoader(ticket: number): () => Promise<string> {
    const id: string = this.compactPreviewId;
    const seq: number = this.compactPreviewSeq;
    const owner: string = this.compactPreviewOwner;
    const generation: number = this.compactPreviewGeneration;
    const host: string = this.compactPreviewHost;
    const hostRevision: number = this.compactPreviewHostRevision;
    const session: string = this.compactPreviewSession;
    return (): Promise<string> => {
      if (ticket <= 0 || ticket !== this.compactPreviewTicket || id.length === 0
        || !Number.isSafeInteger(seq) || seq < 0) {
        return Promise.resolve('');
      }
      const allowed = (): boolean => this.sheet === 'compactPreview' && ticket === this.compactPreviewTicket
        && this.compactContextCurrent(owner, generation, host, hostRevision, session)
        && this.compactPreviewSession === this.snap.selectedSessionId
        && this.compactMarkerAllowed(id, seq);
      if (!allowed()) {
        return Promise.resolve('');
      }
      return this.hub.readCompactionSummary(id, seq).then((text: string): string => {
        if (!allowed()) {
          return '';
        }
        return typeof text === 'string' ? text : '';
      });
    };
  }

  private planPreviewCurrent(ticket: number): boolean {
    return this.sheet === 'planPreview' && ticket > 0 && ticket === this.planPreviewTicket
      && this.planPreviewTitle.length > 0 && this.planPreviewMarkdown.length > 0
      && this.planPreviewOwner.length > 0
      && this.messageSessionCurrent(this.planPreviewOwner, this.planPreviewGeneration)
      && this.planPreviewSession.length > 0 && this.planPreviewSession === this.snap.selectedSessionId
      && this.planPreviewSession === this.hub.snapshot().selectedSessionId
      && this.planPreviewHost === this.activeHostId && this.planPreviewHost === this.composerHost
      && this.planPreviewHostRevision >= 0 && this.planPreviewHostRevision === this.snap.sessionActionHost
      && this.planPreviewHostRevision === this.hub.terminalHostRevision()
      && this.snap.connected && this.hub.snapshot().connected;
  }

  private openPlanPreview(item: TrajectoryItem): void {
    const title: string | undefined = item.submittedPlanTitle;
    const markdown: string | undefined = item.submittedPlanMarkdown;
    if (!this.isSubmittedPlan(item) || title === undefined || markdown === undefined
      || !this.messageSessionCurrent(this.composerKey, this.connectGeneration) || this.sheet.length > 0) {
      return;
    }
    const ticket: number = ++this.planPreviewTicket;
    this.planPreviewOwner = this.composerKey;
    this.planPreviewGeneration = this.connectGeneration;
    this.planPreviewHost = this.activeHostId;
    this.planPreviewHostRevision = this.hub.terminalHostRevision();
    this.planPreviewSession = this.snap.selectedSessionId;
    this.planPreviewTitle = title;
    this.planPreviewMarkdown = markdown;
    this.notice = '';
    this.cancelComposerFocusRestore();
    this.getUIContext().getFocusController().clearFocus();
    this.showSheet('planPreview');
    if (!this.planPreviewCurrent(ticket)) {
      this.closeSheet();
    }
  }

  private changeReviewSubtitle(): string {
    const summary: TurnChangeSummary | undefined = this.changeReviewSummary;
    if (summary === undefined) {
      return '';
    }
    const scope: string = summary.toolOnly === true ? '工具记录' : '全量净变更';
    return `第 ${summary.turn} 轮 · ${scope} · ${summary.total} 个文件 · +${summary.added} -${summary.deleted}`;
  }

  private changeSummaryValid(summary: TurnChangeSummary, seq: number, turn: number): boolean {
    if (!Number.isSafeInteger(seq) || seq < 0 || summary.turn !== turn || !Number.isSafeInteger(summary.turn)) {
      return false;
    }
    if (summary.toolOnly !== undefined && summary.toolOnly !== true && summary.toolOnly !== false) {
      return false;
    }
    if (summary.cwd.length === 0 || summary.files.length === 0 || summary.files.length > 512) {
      return false;
    }
    if (!Number.isSafeInteger(summary.total) || summary.total < summary.files.length) {
      return false;
    }
    if (!Number.isSafeInteger(summary.added) || summary.added < 0
      || !Number.isSafeInteger(summary.deleted) || summary.deleted < 0) {
      return false;
    }
    for (let i = 0; i < summary.files.length; i++) {
      if (summary.files[i].path.length === 0 || summary.files[i].display.length === 0) {
        return false;
      }
      if (!Number.isSafeInteger(summary.files[i].added) || summary.files[i].added < 0
        || !Number.isSafeInteger(summary.files[i].deleted) || summary.files[i].deleted < 0) {
        return false;
      }
    }
    return true;
  }

  /** 会话、主机、连接代际与当前快照全部一致时才允许读取/渲染改动审阅。 */
  private changeContextCurrent(key: string, generation: number, host: string, hostRevision: number,
    session: string): boolean {
    // 本机的 Host ID 是空串，归属由会话键、当前 Host 和连接代际共同校验。
    if (key.length === 0 || session.length === 0 || hostRevision < 0) {
      return false;
    }
    if (!this.messageSessionCurrent(key, generation)) {
      return false;
    }
    const hubSnap: HubSnapshot = this.hub.snapshot();
    return this.activeHostId === host && this.composerHost === host
      && hubSnap.connected === true && this.snap.connected === true
      && hubSnap.selectedSessionId === session && this.snap.selectedSessionId === session
      && this.snap.sessionActionHost === hostRevision && this.hub.terminalHostRevision() === hostRevision;
  }

  private changeReviewCurrent(ticket: number): boolean {
    const summary: TurnChangeSummary | undefined = this.changeReviewSummary;
    if (this.sheet !== 'changeReview' || ticket <= 0 || ticket !== this.changeReviewTicket || summary === undefined) {
      return false;
    }
    if (!this.changeSummaryValid(summary, this.changeReviewSeq, this.changeReviewTurn)) {
      return false;
    }
    return this.changeContextCurrent(this.changeReviewOwner, this.changeReviewGeneration, this.changeReviewHost,
      this.changeReviewHostRevision, this.changeReviewSession)
      && this.changeReviewSession === this.snap.selectedSessionId;
  }

  private changeEntryAllows(entryId: string, seq: number, turn: number): boolean {
    const entries: ConversationEntry[] = this.conversationEntries();
    for (let i = 0; i < entries.length; i++) {
      if (entries[i].id !== entryId) {
        continue;
      }
      const anchors: TurnChangeAnchor[] = entries[i].changes;
      for (let j = 0; j < anchors.length; j++) {
        if (anchors[j].seq === seq && anchors[j].turn === turn) {
          return true;
        }
      }
      return false;
    }
    return false;
  }

  /** 改动摘要按需读取：绑定渲染时的会话/主机/连接代际，过期或失配结果一律丢弃。 */
  private changeSummaryLoader(): (seq: number, turn: number) => Promise<TurnChangeSummary | undefined> {
    const key: string = this.composerKey;
    const generation: number = this.connectGeneration;
    const host: string = this.activeHostId;
    const hostRevision: number = this.hub.terminalHostRevision();
    const session: string = this.snap.selectedSessionId;
    return (seq: number, turn: number): Promise<TurnChangeSummary | undefined> => {
      if (!Number.isSafeInteger(seq) || seq < 0 || !Number.isSafeInteger(turn) || turn < 1) {
        return Promise.resolve(undefined);
      }
      if (!this.changeContextCurrent(key, generation, host, hostRevision, session)) {
        return Promise.resolve(undefined);
      }
      return this.hub.changeSummary(seq, turn).then((summary: TurnChangeSummary | undefined):
        TurnChangeSummary | undefined => {
        if (summary === undefined || !this.changeContextCurrent(key, generation, host, hostRevision, session)) {
          return undefined;
        }
        return this.changeSummaryValid(summary, seq, turn) ? summary : undefined;
      }).catch((_err: Object): TurnChangeSummary | undefined => {
        return undefined;
      });
    };
  }

  private changeOpenAction(anchor: TurnChangeAnchor, entryId: string): (summary: TurnChangeSummary, index: number) => void {
    const key: string = this.composerKey;
    const generation: number = this.connectGeneration;
    const host: string = this.activeHostId;
    const hostRevision: number = this.hub.terminalHostRevision();
    const session: string = this.snap.selectedSessionId;
    const seq: number = anchor.seq;
    const turn: number = anchor.turn;
    return (summary: TurnChangeSummary, index: number): void => {
      if (this.sheet.length > 0) {
        return;
      }
      if (!this.changeContextCurrent(key, generation, host, hostRevision, session)) {
        return;
      }
      if (!this.changeSummaryValid(summary, seq, turn)) {
        return;
      }
      if (!this.changeEntryAllows(entryId, seq, turn)) {
        return;
      }
      const safeIndex: number = Number.isSafeInteger(index) && index >= 0 && index < summary.files.length ? index : 0;
      this.changeReviewTicket++;
      const ticket: number = this.changeReviewTicket;
      this.changeReviewSummary = summary;
      this.changeReviewIndex = safeIndex;
      this.changeReviewSeq = seq;
      this.changeReviewTurn = turn;
      this.changeReviewOwner = key;
      this.changeReviewGeneration = generation;
      this.changeReviewHost = host;
      this.changeReviewHostRevision = hostRevision;
      this.changeReviewSession = session;
      this.notice = '';
      this.cancelComposerFocusRestore();
      this.getUIContext().getFocusController().clearFocus();
      this.showSheet('changeReview');
      if (!this.changeReviewCurrent(ticket)) {
        this.closeSheet();
      }
    };
  }

  /** 逐文件对照只在审阅浮窗仍为当前票据、且目标与摘要一致时读取。 */
  private changeDiffAction(): (index: number, path: string) => Promise<TurnChangeDiff | undefined> {
    const ticket: number = this.changeReviewTicket;
    const seq: number = this.changeReviewSeq;
    const turn: number = this.changeReviewTurn;
    return (index: number, path: string): Promise<TurnChangeDiff | undefined> => {
      if (!this.changeReviewCurrent(ticket)) {
        return Promise.resolve(undefined);
      }
      const summary: TurnChangeSummary | undefined = this.changeReviewSummary;
      if (summary === undefined || path.length === 0) {
        return Promise.resolve(undefined);
      }
      if (!Number.isSafeInteger(index) || index < 0 || index >= summary.files.length
        || summary.files[index].path !== path) {
        return Promise.resolve(undefined);
      }
      return this.hub.changeDiff(seq, turn, index, path).then((diff: TurnChangeDiff | undefined):
        TurnChangeDiff | undefined => {
        if (diff === undefined || !this.changeReviewCurrent(ticket) || diff.path !== path) {
          return undefined;
        }
        return diff;
      }).catch((_err: Object): TurnChangeDiff | undefined => {
        return undefined;
      });
    };
  }

  private activityLabel(item: TrajectoryItem, expanded: boolean): string {
    const ctx: common.Context | undefined = this.getUIContext().getHostContext();
    if (ctx === undefined) {
      return item.title || item.toolName || item.body;
    }
    if (this.requestedPlanRevision(item)) {
      const title: string = localized(ctx, $r('app.string.mobile_revision_requested'));
      return expanded && item.toolArgs ? title + '\n\n' + item.toolArgs : title;
    }
    if (!expanded && item.toolName === 'exit_plan_mode') {
      if (item.toolState === ToolState.SUCCESS) {
        return localized(ctx, $r('app.string.mobile_plan_reviewed'));
      }
      if (item.toolState === ToolState.RUNNING) {
        return localized(ctx, $r('app.string.mobile_plan_waiting'));
      }
    }
    return expanded ? activityDetail(item, ctx) : activitySummary(item, ctx);
  }

  private activitySymbol(item: TrajectoryItem): Resource {
    if (item.kind === TrajectoryKind.TOOL) {
      return isCommandTool(item) ? $r('sys.symbol.code') : $r('sys.symbol.wrench_and_screwdriver');
    }
    if (item.kind === TrajectoryKind.DELIVERABLE) {
      return $r('sys.symbol.doc_text');
    }
    if (item.kind === TrajectoryKind.SUBAGENT) {
      return $r('sys.symbol.person');
    }
    return $r('sys.symbol.list_bullet');
  }

  private activityColor(item: TrajectoryItem): string {
    if (item.kind === TrajectoryKind.TOOL) {
      if (this.requestedPlanRevision(item)) {
        return Light.TEXT_SECONDARY;
      }
      if (item.toolState === ToolState.FAILED || item.toolState === ToolState.REJECTED) {
        return Light.DANGER;
      }
      if (item.toolState === ToolState.RUNNING) {
        return Light.ACCENT;
      }
    }
    return Light.TEXT_SECONDARY;
  }

  /** 常态只建摘要，展开才读取参数和完整输出。 */
  @Builder
  InlineToolRow(item: TrajectoryItem) {
    if (this.isSubmittedPlan(item)) {
      MobilePlanTile({
        title: this.submittedPlanTitle(item),
        status: this.activityLabel(item, false),
        onOpen: (): void => { this.openPlanPreview(item); }
      })
        .width('100%')
    } else {
      Column({ space: 4 }) {
      Row({ space: 6 }) {
        if (item.kind === TrajectoryKind.GOAL) {
          WebUiIcon({ glyph: WebUiGlyph.GOAL, iconSize: 15, color: this.activityColor(item), strokeWidth: 1.15 })
        } else {
          SymbolGlyph(this.activitySymbol(item))
            .fontSize(15)
            .fontColor([this.activityColor(item)])
        }
        Text(this.activityLabel(item, false))
          .fontSize(14)
          .fontColor(this.activityColor(item))
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .constraintSize({ maxWidth: '81%' })
        SymbolGlyph($r('sys.symbol.chevron_right'))
          .fontSize(11)
          .fontColor([Light.TEXT_TERTIARY])
          .rotate({ angle: this.isToolExpanded(item.id) ? 90 : 0 })
      }
      .width('100%')
      .constraintSize({ minHeight: 38 })
      .accessibilityGroup(true)
      .accessibilityDescription(this.toolRowDescription(item))
      .onClick((): void => {
        if (!this.openSubagentChild(item)) {
          this.toggleTool(item.id);
        }
      })
      if (this.itemHasPreviewImage(item)) {
        this.ToolImageGallery(item)
      }
      if (this.isToolExpanded(item.id)) {
        if (this.toolFileTarget(item) !== undefined && !this.itemHasPreviewImage(item)) {
          Row({ space: 8 }) {
            SymbolGlyph($r('sys.symbol.doc_text'))
              .fontSize(16)
              .fontColor([Light.ACCENT])
            Text(this.toolFileTarget(item)?.path ?? '')
              .fontSize(13)
              .fontColor(Light.ACCENT)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .layoutWeight(1)
            SymbolGlyph($r('sys.symbol.chevron_right'))
              .fontSize(11)
              .fontColor([Light.ACCENT])
          }
          .padding({ left: 12, right: 12 })
          .height(44)
          .width('100%')
          .borderRadius(12)
          .backgroundColor(Light.ACCENT_SOFT)
          .accessibilityGroup(true)
          .accessibilityDescription($r('app.string.mobile_files_locate'))
          .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
          .onClick((): void => { this.locateToolFile(item); })
        }
        if (hasMobileToolDiff(item)) {
          MobileToolDiff({ item: item, codeFamily: this.chatCodeFamily, codeSize: this.toolTextFontSize() })
        }
        if (this.toolRawToggle(item)) {
          Button(this.isToolExpanded('raw:' + item.id) ? $r('app.string.mobile_jobs_hide_raw') : $r('app.string.mobile_jobs_show_raw'))
            .height(38)
            .fontSize(13)
            .fontColor(Light.ACCENT)
            .backgroundColor(Color.Transparent)
            .onClick((): void => { this.toggleTool('raw:' + item.id); })
        }
        if (this.toolRawVisible(item)) {
          Text(this.activityLabel(item, true))
          .fontSize(this.toolTextFontSize())
          .lineHeight(this.toolTextLineHeight())
          .fontFamily(this.chatCodeFamily)
          .fontColor(Light.TEXT_SECONDARY)
          .copyOption(CopyOptions.LocalDevice)
          .width('100%')
          .padding(12)
          .borderRadius(12)
          .backgroundColor(Light.SURFACE_ALT)
        }
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    }
  }

  @Builder
  ConversationReasoning(entry: ConversationEntry) {
    Column({ space: 4 }) {
      Row({ space: 6 }) {
        Text(entry.streaming && entry.body.length === 0 ? $r('app.string.chat_thinking') : $r('app.string.chat_thought'))
          .fontSize(14)
          .fontColor(Light.TEXT_SECONDARY)
        SymbolGlyph($r('sys.symbol.chevron_right'))
          .fontSize(11)
          .fontColor([Light.TEXT_SECONDARY])
          .rotate({ angle: this.isReasoningExpanded(entry.id) ? 90 : 0 })
      }
      .constraintSize({ minHeight: 38, minWidth: 94 })
      .accessibilityGroup(true)
      .accessibilityDescription(this.isReasoningExpanded(entry.id) ? $r('app.string.chat_collapse') : $r('app.string.chat_expand'))
      .onClick(() => { this.toggleReasoning(entry.id); })
      if (this.isReasoningExpanded(entry.id)) {
        Text(entry.reasoning)
          .fontFamily(this.chatTextFamily)
          .fontSize(this.reasoningFontSize())
          .lineHeight(this.reasoningLineHeight())
          .fontColor(Light.TEXT_SECONDARY)
          .copyOption(CopyOptions.LocalDevice)
          .width('100%')
          .border({ width: { left: 2 }, color: Light.DIVIDER })
          .padding({ left: 12, top: 3, bottom: 3 })
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }

  private quoteAction(messageId: string): (selection: string) => void {
    const owner: string = this.composerKey;
    const generation: number = this.connectGeneration;
    const draft: MobileTextDraft = this.sessionInput;
    return (selection: string): void => {
      if (!selection.trim() || draft !== this.sessionInput || !this.messageSessionCurrent(owner, generation)
        || this.snap.subagentReadOnly || this.sending || this.dictationActive() || this.sheet
        || (this.snap.archivedSessionIds ?? []).includes(this.snap.selectedSessionId ?? '')
        || (this.hub.snapshot().archivedSessionIds ?? []).includes(this.hub.snapshot().selectedSessionId ?? '')
        || (this.snap.archivedSessionIds ?? []).includes(this.snap.subagentParentId ?? '')
        || (this.hub.snapshot().archivedSessionIds ?? []).includes(this.hub.snapshot().subagentParentId ?? '')
        || !this.snap.trajectory.some((item: TrajectoryItem): boolean => item.id === messageId && !item.streaming
          && item.speaker === Speaker.ASSISTANT && item.kind === TrajectoryKind.MESSAGE && !item.internal)) {
        return;
      }
      const quote: string = selection.replace(/\r\n?/g, '\n').split('\n').map((line: string): string => '> ' + line).join('\n');
      const before: string = draft.text && !draft.text.endsWith('\n\n') ? (draft.text.endsWith('\n') ? '\n' : '\n\n') : '';
      this.editSessionInput(draft.text + before + quote + '\n\n');
      this.syncEditor();
      this.getUIContext().getFocusController().requestFocus(COMPOSER_INPUT_ID_CONVERSATION);
    };
  }

  @Builder
  AnswerText(body: string, streaming: boolean = false, messageId: string = '') {
    MarkdownView({
      text: body,
      workspace: this.messageWorkspace,
      streaming: streaming,
      onFileLink: this.fileLinkAction(),
      quoteEnabled: !streaming && !this.snap.subagentReadOnly && messageId.length > 0,
      onQuote: this.quoteAction(messageId),
      textColor: Light.TEXT,
      secondaryColor: Light.TEXT_SECONDARY,
      accentColor: Light.ACCENT,
      codeBackground: Light.SURFACE_ALT,
      dividerColor: Light.DIVIDER,
      bodyFamily: this.chatTextFamily,
      codeFamily: this.chatCodeFamily,
      bodySize: this.chatBodyFontSize,
      codeSize: this.chatCodeFontSize
    })
      .id('reply-content-' + messageId)
  }

  @Builder
  ConversationPartView(part: ConversationPart) {
    if (part.kind === 'tool') {
      if (!this.isSubmittedPlan(part.item)) {
        this.InlineToolRow(part.item)
      }
    } else if (part.kind === 'error') {
      Text(part.text)
        .fontSize(14)
        .fontColor(Light.DANGER)
        .lineHeight(21)
        .width('100%')
        .copyOption(CopyOptions.LocalDevice)
    } else if (part.kind === 'text') {
      this.AnswerText(part.text, part.item.streaming, part.item.id)
      if (this.hasAssistantImages(part.item)) {
        this.AssistantImageGallery(part.item, this.assistantMessageSingleImage(part.item))
      }
    } else if (part.kind === 'image') {
      if (this.hasAssistantImages(part.item)) {
        this.AssistantImageGallery(part.item, this.assistantMessageSingleImage(part.item))
      }
    }
  }

  private questionParts(entry: ConversationEntry): ConversationPart[] {
    const parts: ConversationPart[] = [];
    for (let i = 0; i < entry.parts.length; i++) {
      if (entry.parts[i].kind === 'question') {
        parts.push(entry.parts[i]);
      }
    }
    return parts;
  }

  @Builder
  WorkSteps(entry: ConversationEntry) {
    if (this.workToolCount(entry) > 0) {
      Row({ space: 6 }) {
        Text($r('app.string.chat_work_steps'))
          .fontSize(13)
          .fontColor(Light.TEXT_SECONDARY)
        Text(`${this.workToolCount(entry)}`)
          .fontSize(12)
          .fontColor(Light.TEXT_TERTIARY)
        if (this.turnIsFolded(entry) && this.chatViewMode !== 'compact') {
          Text(this.activityLabel(this.lastWorkTool(entry) ?? entry.tools[entry.tools.length - 1], false))
            .fontSize(12)
            .fontColor(Light.TEXT_TERTIARY)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1)
        }
        SymbolGlyph($r('sys.symbol.chevron_right'))
          .fontSize(11)
          .fontColor([Light.TEXT_SECONDARY])
          .rotate({ angle: this.turnIsFolded(entry) ? 0 : 90 })
      }
      .width('100%')
      .constraintSize({ minHeight: 38 })
      .accessibilityGroup(true)
      .accessibilityDescription(this.turnIsFolded(entry) ? $r('app.string.chat_expand') : $r('app.string.chat_collapse'))
      .onClick(() => { this.toggleTurnSteps(entry.id); })
    }
  }

  private forkPoint(entry: ConversationEntry): number {
    const part: ConversationPart | undefined = entry.parts[entry.parts.length - 1];
    return part !== undefined && part.kind === 'text' ? this.snap.replyForkSeq.get(part.item.id) ?? -1 : -1;
  }

  private async branchFromReply(entry: ConversationEntry): Promise<void> {
    const atSeq: number = this.forkPoint(entry);
    const parent: string = this.snap.selectedSessionId;
    const generation: number = this.connectGeneration;
    if (this.forking || atSeq < 0 || !this.detailOpen || !parent || this.sending || this.attachBusy ||
      this.composerSession !== parent || this.dictationActive()) {
      return;
    }
    const item: TrajectoryItem = entry.parts[entry.parts.length - 1].item;
    if (this.snap.trajectory.indexOf(item) < 0) {
      return;
    }
    this.forking = true;
    try {
      const id: string = await this.hub.forkReply(item.id, atSeq, parent);
      if (!this.detailOpen || generation !== this.connectGeneration || this.hub.snapshot().selectedSessionId !== parent) {
        return;
      }
      if (!id) {
        this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_fork_failed') });
        return;
      }
      await this.hub.refreshSessions();
      if (!this.detailOpen || generation !== this.connectGeneration || this.hub.snapshot().selectedSessionId !== parent) {
        return;
      }
      const child: SessionListItem | undefined = this.hub.snapshot().sessions.find((row: SessionListItem): boolean => row.id === id);
      if (child !== undefined && !this.sending && !this.attachBusy && !this.dictationActive() && !this.sheet) {
        this.openSession(child);
      } else {
        this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_fork_created') });
      }
    } finally {
      this.forking = false;
    }
  }

  private feedbackTarget(entry: ConversationEntry): string {
    const part: ConversationPart | undefined = entry.parts[entry.parts.length - 1];
    return part?.kind === 'text' && !part.item.streaming ? part.item.feedbackMessageId ?? '' : '';
  }

  private async openMessageFeedback(entry: ConversationEntry): Promise<void> {
    const id: string = this.feedbackTarget(entry);
    const generation: number = this.connectGeneration;
    const owner: string = this.composerKey;
    const ticket: number = ++this.feedbackTicket;
    if (!id || !this.messageSessionCurrent(owner, generation) || this.sheet) {
      return;
    }
    if (this.hub.snapshot().feedbackRevision < 0) {
      await this.hub.refreshFeedback();
    }
    if (ticket !== this.feedbackTicket || !this.messageSessionCurrent(owner, generation) || this.sheet) {
      return;
    }
    this.flushSnapshotNow();
    if (this.snap.feedbackRevision < 0 || !this.snap.trajectory.some((item: TrajectoryItem): boolean =>
      item.feedbackMessageId === id)) {
      this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_feedback_unavailable') });
      return;
    }
    this.feedbackRevision = this.snap.feedbackRevision;
    this.feedbackSession = this.composerSession;
    this.feedbackGeneration = generation;
    const existing: FeedbackRow | undefined = this.hub.feedbackOf(id);
    const initial: FeedbackRow = { messageId: id, rating: '', category: '', version: '', note: '' };
    this.selectedFeedback = existing ?? initial;
    this.notice = '';
    this.showSheet('replyFeedback');
  }

  private sessionFeedbackCurrent(): boolean {
    return this.sheet === 'sessionFeedback' && this.currentCommandTarget(this.feedbackSession, this.feedbackGeneration) &&
      this.hub.terminalHostRevision() === this.actionHost && this.selectedFeedback?.messageId === '';
  }

  private async sendSessionFeedback(row: FeedbackRow, withdraw: boolean): Promise<string> {
    const ticket: number = this.feedbackTicket;
    if (withdraw || row.messageId || row.rating || row.version || !this.sessionFeedbackCurrent()) {
      return 'feedback.conflict';
    }
    const result = await this.hub.recordSessionFeedback(this.feedbackSession, this.actionHost, row.category, row.note, true);
    if (ticket !== this.feedbackTicket || !this.sessionFeedbackCurrent()) { return 'feedback.conflict'; }
    if (result.code === 'feedback.saved') {
      if (this.feedbackDraft === this.sessionInput && this.feedbackDraftVersion === this.sessionInput.version) {
        this.chosenCommands.delete(this.sessionInput);
        this.acknowledgeSessionInput(this.sessionInput, this.feedbackDraftVersion);
      }
      this.closeSheet();
      this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_session_feedback_saved') });
    }
    return result.code;
  }

  private async sendMessageFeedback(row: FeedbackRow, withdraw: boolean): Promise<string> {
    const ticket: number = this.feedbackTicket;
    if (this.sheet !== 'replyFeedback' || !this.detailOpen || this.feedbackGeneration !== this.connectGeneration
      || this.feedbackSession !== this.composerSession || this.activeHostId !== this.composerHost
      || row.messageId !== this.selectedFeedback?.messageId || row.version !== this.selectedFeedback?.version
      || this.feedbackRevision !== this.hub.snapshot().feedbackRevision) {
      return 'feedback.conflict';
    }
    const result: ActionNotice = await this.hub.submitFeedback(this.feedbackSession, row, this.feedbackRevision, true, withdraw);
    if (ticket === this.feedbackTicket && this.sheet === 'replyFeedback' && this.feedbackGeneration === this.connectGeneration &&
      this.composerSession === this.feedbackSession && (result.code === 'feedback.saved' || result.code === 'feedback.withdrawn')) {
      this.closeSheet();
      this.getUIContext().getPromptAction().showToast({
        message: withdraw ? $r('app.string.mobile_feedback_withdrawn') : $r('app.string.mobile_feedback_saved')
      });
    }
    return result.code;
  }

  private openReplyUsage(entry: ConversationEntry): void {
    const part: ConversationPart | undefined = entry.parts[entry.parts.length - 1];
    if (part === undefined || part.kind !== 'text' || this.snap.trajectory.indexOf(part.item) < 0 || entry.streaming) {
      return;
    }
    const usage: ReplyUsage | undefined = this.snap.replyUsage.get(part.item.id);
    if (usage === undefined) {
      return;
    }
    this.notice = '';
    this.usageDetail = usage;
    this.showSheet('replyUsage');
  }

  private replyUsage(entry: ConversationEntry): number {
    const part = entry.parts[entry.parts.length - 1];
    return part !== undefined && part.kind === 'text' ? (this.snap.replyTokens.get(part.item.id) ?? 0) : 0;
  }

  @Builder
  ConversationDeliverables(entry: ConversationEntry) {
    MobileDeliverables({
      files: entry.deliverables,
      canLocate: this.deliverableCanLocateAction(),
      onLocate: this.deliverableLocateAction(entry),
      onToggle: this.deliverableToggleAction(entry)
    })
  }

  @Builder
  ConversationChanges(entry: ConversationEntry) {
    Column({ space: 8 }) {
      ForEach(entry.changes, (anchor: TurnChangeAnchor) => {
        MobileChangeSummary({
          seq: anchor.seq,
          turn: anchor.turn,
          load: this.changeSummaryLoader(),
          onOpen: this.changeOpenAction(anchor, entry.id)
        })
      }, (anchor: TurnChangeAnchor): string => `${anchor.turn}:${anchor.seq}`)
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  AssistantTurnCard(entry: ConversationEntry) {
    Column({ space: 6 }) {
      if (entry.reasoning.length > 0) {
        this.ConversationReasoning(entry)
      }
      if (this.showCodeWork && this.foldableTurn(entry)) {
        this.WorkSteps(entry)
      }
      if (this.questionParts(entry).length > 0) {
        Column({ space: 8 }) {
          ForEach(this.questionParts(entry), (part: ConversationPart) => {
            MobileQuestionReply({
              questions: part.item.questionReply ?? [],
              at: part.item.at
            })
          }, (part: ConversationPart): string => part.id)
        }
        .width('100%')
      }
      if (this.turnIsFolded(entry)) {
        if (this.hasTurnToolImages(entry)) {
          this.FoldedToolImages(entry)
        }
        if (this.chatFinalOnly && this.showCodeWork && !this.activeWork(entry)) {
          if (entry.parts[entry.parts.length - 1].kind === 'image') {
            if (this.hasAssistantImages(entry.parts[entry.parts.length - 1].item)) {
              this.AssistantImageGallery(entry.parts[entry.parts.length - 1].item,
                this.assistantMessageSingleImage(entry.parts[entry.parts.length - 1].item))
            }
          } else {
            this.AnswerText(this.finalReply(entry), entry.streaming, entry.parts[entry.parts.length - 1].item.id)
            if (this.hasAssistantImages(entry.parts[entry.parts.length - 1].item)) {
              this.AssistantImageGallery(entry.parts[entry.parts.length - 1].item,
                this.assistantMessageSingleImage(entry.parts[entry.parts.length - 1].item))
            }
          }
        } else {
          ForEach(entry.parts, (part: ConversationPart) => {
            if (part.kind === 'text') {
              this.AnswerText(part.text, part.item.streaming, part.item.id)
              if (this.hasAssistantImages(part.item)) {
                this.AssistantImageGallery(part.item, this.assistantMessageSingleImage(part.item))
              }
            } else if (part.kind === 'image') {
              if (this.hasAssistantImages(part.item)) {
                this.AssistantImageGallery(part.item, this.assistantMessageSingleImage(part.item))
              }
            }
          }, (part: ConversationPart) => part.id)
        }
      } else if (entry.parts.length === 1) {
        this.ConversationPartView(entry.parts[0])
      } else if (entry.parts.length > 1) {
        ForEach(entry.parts, (part: ConversationPart) => {
          this.ConversationPartView(part)
        }, (part: ConversationPart) => part.id)
      }
      if ((entry.streaming && (entry.reasoning.length === 0 || entry.body.length > 0)) ||
        (!entry.streaming && !this.showCodeWork && this.activeWork(entry) && this.turnIsFolded(entry))) {
        Row({ space: 7 }) {
          LoadingProgress()
            .width(15)
            .height(15)
            .color(Light.TEXT_SECONDARY)
          Text(entry.body.length > 0 ? $r('app.string.chat_writing') : $r('app.string.chat_thinking'))
            .fontSize(12)
            .fontColor(Light.TEXT_SECONDARY)
        }
      }

      if (!entry.streaming && entry.body.length > 0) {
        Row({ space: 6 }) {
          Button({ type: ButtonType.Circle }) {
            WebUiIcon({ glyph: WebUiGlyph.COPY, iconSize: 16, color: Light.TEXT_SECONDARY })
          }
          .width(36)
          .height(36)
          .backgroundColor(Color.Transparent)
          .accessibilityText($r('app.string.chat_copy_reply'))
          .onClick(() => { copyMobileText(this.getUIContext(), this.finalReply(entry)); })
          Button({ type: ButtonType.Circle }) {
            SymbolGlyph(this.readingEntryId === entry.id ? $r('sys.symbol.speaker_wave_3') : $r('sys.symbol.speaker_wave_2'))
              .fontSize(17)
              .fontColor([this.readingEntryId === entry.id ? Light.ACCENT : Light.TEXT_SECONDARY])
          }
          .width(36)
          .height(36)
          .backgroundColor(Color.Transparent)
          .responseRegion({ x: -4, y: -4, width: 40, height: 44 })
          .accessibilityText(this.readingEntryId === entry.id ? $r('app.string.chat_read_stop') : $r('app.string.chat_read'))
          .onClick(() => { this.toggleReadAloud(entry); })
          Button({ type: ButtonType.Circle }) {
            SymbolGlyph($r('sys.symbol.share'))
              .fontSize(16)
              .fontColor([Light.TEXT_SECONDARY])
          }
          .width(36)
          .height(36)
          .backgroundColor(Color.Transparent)
          .responseRegion({ x: -4, y: -4, width: 44, height: 44 })
          .accessibilityText($r('app.string.chat_share'))
          .onClick(() => { this.shareAssistantText(entry); })
          if (this.forkPoint(entry) >= 0) {
            Button({ type: ButtonType.Circle }) {
              WebUiIcon({ glyph: WebUiGlyph.FORK, iconSize: 17, color: Light.TEXT_SECONDARY })
            }
            .width(36)
            .height(36)
            .focusOnTouch(false)
            .backgroundColor(Color.Transparent)
            .accessibilityText($r('app.string.mobile_fork'))
            .onClick((): void => {
              this.branchFromReply(entry).catch((_err: Object) => {});
            })
          }
          if (this.feedbackTarget(entry)) {
            Button({ type: ButtonType.Circle }) {
              SymbolGlyph(this.snap.feedbackRatings.get(this.feedbackTarget(entry)) === 'positive' ? $r('sys.symbol.hand_thumbsup')
                : this.snap.feedbackRatings.get(this.feedbackTarget(entry)) === 'negative' ? $r('sys.symbol.hand_thumbsdown')
                : $r('sys.symbol.ellipsis_bubble'))
                .fontSize(16)
                .fontColor([this.snap.feedbackRatings.has(this.feedbackTarget(entry)) ? Light.ACCENT : Light.TEXT_SECONDARY])
            }
            .width(36)
            .height(36)
            .focusOnTouch(false)
            .backgroundColor(Color.Transparent)
            .accessibilityText($r('app.string.mobile_feedback_title'))
            .onClick((): void => { this.openMessageFeedback(entry).catch((_err: Object) => {}); })
          }
          Row({ space: 6 }) {
            if (!this.chatCompactUsage && this.replyUsage(entry) > 0) {
              Text(`${this.replyUsage(entry)} tokens`)
                .fontSize(11)
                .fontColor(Light.TEXT_SECONDARY)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
            }
            if (entry.model.length > 0) {
              Text(entry.model)
                .fontSize(11)
                .fontColor(Light.TEXT_TERTIARY)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .layoutWeight(1)
                .textAlign(TextAlign.End)
            }
            if (entry.at > 0) {
              Text(messageTime(entry.at))
                .fontSize(11)
                .fontColor(Light.TEXT_TERTIARY)
                .maxLines(1)
            }
          }
          .height(36)
          .layoutWeight(1)
          .borderRadius(10)
          .accessibilityGroup(true)
          .accessibilityDescription(this.replyUsage(entry) > 0 ? localized(getContext(this), $r('app.string.mobile_usage_action')) : '')
          .enabled(this.replyUsage(entry) > 0)
          .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
          .onClick((): void => { this.openReplyUsage(entry); })
        }
        .width('100%')
      }
      if (this.turnPlans(entry).length > 0) {
        Column({ space: 8 }) {
          ForEach(this.turnPlans(entry), (plan: TrajectoryItem) => {
            MobilePlanTile({
              title: this.submittedPlanTitle(plan),
              status: this.activityLabel(plan, false),
              onOpen: (): void => { this.openPlanPreview(plan); }
            })
          }, (plan: TrajectoryItem): string => this.planItemKey(plan))
        }
        .width('100%')
      }
      if (entry.deliverables.length > 0) {
        this.ConversationDeliverables(entry)
      }
      if (entry.changes.length > 0) {
        this.ConversationChanges(entry)
      }
    }
    .alignItems(HorizontalAlign.Start)
    .padding({ left: 4, right: 4 })
    .width('100%')
  }

  private messageImage(file: MessageAttachment): boolean {
    // 文件服务对普通 file 引用不返回 MIME，扩展名只用于选择显示图标。
    return file.kind === 'image' || file.mediaType.startsWith('image/')
      || /\.(jpe?g|png|webp|heic|heif|gif|bmp)$/i.test(file.name);
  }

  private historyImageCurrent(owner: string, generation: number): boolean {
    return this.sheet === 'historyImage' && this.messageSessionCurrent(owner, generation);
  }

  /** 清理图片引用与在途请求票据；只释放内存状态，不写盘、不记录标识。 */
  private releaseHistoryImage(): void {
    this.historyImageActionTicket++;
    this.historyImageSaving = false;
    this.historyImageActionBusy = false;
    this.historyImageTicket++;
    this.historyImageFile = undefined;
    this.historyImageOwner = '';
    this.historyImageGeneration = -1;
    this.historyImageUri = '';
    this.historyImageLoading = false;
    this.historyImageFailed = false;
  }

  private dismissHistoryImage(): void {
    if (this.sheet === 'historyImage') {
      this.closeSheet();
    } else {
      this.releaseHistoryImage();
    }
  }

  private requestHistoryImage(file: MessageAttachment, owner: string, generation: number): void {
    this.historyImageActionTicket++;
    this.historyImageSaving = false;
    this.historyImageActionBusy = false;
    const ticket: number = ++this.historyImageTicket;
    this.historyImageUri = '';
    this.historyImageFailed = false;
    this.historyImageLoading = true;
    this.hub.loadSessionImage(file).then((uri: string): void => {
      if (ticket !== this.historyImageTicket || this.historyImageFile !== file
        || !this.historyImageCurrent(owner, generation)) {
        return;
      }
      const valid: string = uri.indexOf('data:image/') === 0 ? uri : '';
      this.historyImageUri = valid;
      this.historyImageFailed = valid.length === 0;
      this.historyImageLoading = false;
    }).catch((_err: Object): void => {
      if (ticket !== this.historyImageTicket || this.historyImageFile !== file
        || !this.historyImageCurrent(owner, generation)) {
        return;
      }
      this.historyImageUri = '';
      this.historyImageFailed = true;
      this.historyImageLoading = false;
    });
  }

  /** 仅在用户点击可预览入口时请求，原始 file 对象直接传给 Hub 校验身份。 */
  private openHistoryImage(file: MessageAttachment): void {
    if (file.previewable !== true) {
      return;
    }
    const owner: string = this.composerKey;
    const generation: number = this.connectGeneration;
    if (!this.messageSessionCurrent(owner, generation)) {
      return;
    }
    this.releaseHistoryImage();
    this.notice = '';
    this.historyImageOwner = owner;
    this.historyImageGeneration = generation;
    this.historyImageFile = file;
    this.showSheet('historyImage');
    this.requestHistoryImage(file, owner, generation);
  }

  private retryHistoryImage(): void {
    const file: MessageAttachment | undefined = this.historyImageFile;
    if (file === undefined || this.historyImageLoading || !this.historyImageCurrent(this.historyImageOwner,
      this.historyImageGeneration)) {
      return;
    }
    this.requestHistoryImage(file, this.historyImageOwner, this.historyImageGeneration);
  }

  private onHistoryImageDecodeFailed(): void {
    if (this.historyImageLoading || this.historyImageUri.length === 0
      || !this.historyImageCurrent(this.historyImageOwner, this.historyImageGeneration)) {
      return;
    }
    this.historyImageActionTicket++;
    this.historyImageSaving = false;
    this.historyImageActionBusy = false;
    this.historyImageTicket++;
    this.historyImageUri = '';
    this.historyImageFailed = true;
  }

  /** 历史图片预览“插入草稿”：捕获当前浮窗票据、图片、会话、主机与连接代际，迟到或跨上下文回放一律拒绝。 */
  private historyImageInsertSink(): (text: string) => boolean {
    const ticket: number = this.historyImageTicket;
    const file: MessageAttachment | undefined = this.historyImageFile;
    const owner: string = this.historyImageOwner;
    const generation: number = this.historyImageGeneration;
    const host: string = this.composerHost;
    const session: string = this.composerSession;
    const connection: number = this.connectGeneration;
    return (text: string): boolean => {
      return this.insertHistoryImageText(text, ticket, file, owner, generation, host, session, connection);
    };
  }

  /** 按下插入时读取最新当前会话草稿：非空换行追加，保留已有文字与附件，同步输入框后关闭浮窗；不发送、不复制、不记录。 */
  private insertHistoryImageText(text: string, ticket: number, file: MessageAttachment | undefined,
    owner: string, generation: number, host: string, session: string, connection: number): boolean {
    if (this.historyImageInserting || text.length === 0 || file === undefined
      || ticket !== this.historyImageTicket || this.historyImageFile !== file
      || this.historyImageOwner !== owner || this.historyImageGeneration !== generation
      || host !== this.composerHost || session !== this.composerSession || connection !== this.connectGeneration
      || this.activeHostId !== host || this.sheet !== 'historyImage'
      || !this.historyImageCurrent(owner, generation) || this.sending || this.connectBusy
      || this.systemPickerActive || this.attachBusy || this.homeAttachBusy || this.dictationActive()) {
      return false;
    }
    const draft: MobileTextDraft = this.sessionInput;
    const current: string = draft.text;
    const separator: string = current.length > 0 && !current.endsWith('\n') ? '\n' : '';
    const next: string = current + separator + text;
    this.historyImageInserting = true;
    try {
      draft.edit(next);
      if (draft.text !== next) {
        return false;
      }
      draft.caret = next.length;
      this.syncEditor();
      if (this.mobileDraftStore !== undefined) {
        this.persistMobileDraft(draft);
      }
      this.historyImageDraftInserted = true;
    } finally {
      this.historyImageInserting = false;
    }
    this.dismissHistoryImage();
    return true;
  }

  /** 校验图片操作上下文：票据、图片对象、来源、会话、主机、连接代际与本机当前浮层任一变化即失效。 */
  private historyImageActionCurrent(actionTicket: number, ticket: number, file: MessageAttachment | undefined,
    source: string, owner: string, generation: number, host: string, session: string, connection: number): boolean {
    return this.historyImageActionBusy && actionTicket === this.historyImageActionTicket
      && ticket === this.historyImageTicket && this.historyImageFile === file && this.historyImageUri === source
      && this.historyImageOwner === owner && this.historyImageGeneration === generation
      && host === this.composerHost && session === this.composerSession && connection === this.connectGeneration
      && this.activeHostId === host && this.sheet === 'historyImage'
      && this.historyImageCurrent(owner, generation);
  }

  private applyHistoryImageActionResult(result: string): void {
    if (result === 'saved') {
      this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_image_action_saved') });
    } else if (result === 'copied') {
      this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_image_action_copied') });
    } else if (result === 'too-large') {
      this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_image_action_too_large') });
    } else if (result === 'failed') {
      this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_image_action_failed') });
    }
  }

  /** 仅由用户显式点击复制/保存触发；异步前后均校验当前上下文，取消静默，过期回包无任何副作用。 */
  private async onHistoryImageAction(action: string): Promise<void> {
    if (action !== 'save' && action !== 'copy') {
      return;
    }
    if (this.historyImageActionBusy) {
      return;
    }
    const ticket: number = this.historyImageTicket;
    const file: MessageAttachment | undefined = this.historyImageFile;
    const source: string = this.historyImageUri;
    const owner: string = this.historyImageOwner;
    const generation: number = this.historyImageGeneration;
    const host: string = this.composerHost;
    const session: string = this.composerSession;
    const connection: number = this.connectGeneration;
    if (file === undefined || source.length === 0 || source.indexOf('data:image/') !== 0
      || !this.historyImageCurrent(owner, generation)) {
      return;
    }
    const name: string = file.name;
    const context: common.Context | undefined = this.getUIContext().getHostContext();
    if (context === undefined) {
      this.applyHistoryImageActionResult('failed');
      return;
    }
    const actionTicket: number = ++this.historyImageActionTicket;
    this.historyImageSaving = action === 'save';
    this.historyImageActionBusy = true;
    let result: string = 'failed';
    try {
      result = await runImageAction(action, source, name, context,
        (): boolean => this.historyImageActionCurrent(actionTicket, ticket, file, source, owner, generation,
          host, session, connection));
    } catch (_err) {
      result = 'failed';
    }
    if (actionTicket !== this.historyImageActionTicket) {
      return;
    }
    const current: boolean = this.historyImageActionCurrent(actionTicket, ticket, file, source, owner, generation,
      host, session, connection);
    this.historyImageSaving = false;
    this.historyImageActionBusy = false;
    if (!current || result === 'cancelled') {
      return;
    }
    this.applyHistoryImageActionResult(result);
  }

  /** 仅可预览图片允许生成缩略图或请求原图，普通附件继续按原卡片展示。 */
  private previewableImage(file: MessageAttachment): boolean {
    return file.previewable === true && file.kind === 'image';
  }

  private itemHasPreviewImage(item: TrajectoryItem): boolean {
    const files: MessageAttachment[] | undefined = item.toolImages;
    if (files === undefined || files.length === 0) {
      return false;
    }
    for (let i = 0; i < files.length; i++) {
      if (this.previewableImage(files[i])) {
        return true;
      }
    }
    return false;
  }

  private hasTurnToolImages(entry: ConversationEntry): boolean {
    const tools: TrajectoryItem[] = entry.tools;
    for (let i = 0; i < tools.length; i++) {
      if (!this.isSubmittedPlan(tools[i]) && this.itemHasPreviewImage(tools[i])) {
        return true;
      }
    }
    return false;
  }

  /** 以图片对象本身为弱键分配稳定唯一标识；新对象必然得到新标识，旧对象重投影保持不变。 */
  private thumbnailIdentityOf(file: MessageAttachment): string {
    let id: number | undefined = this.thumbnailIdentities.get(file);
    if (id === undefined) {
      this.thumbnailIdentitySeq++;
      id = this.thumbnailIdentitySeq;
      this.thumbnailIdentities.set(file, id);
    }
    return 'thumb-' + id;
  }

  /** 可预览图片按对象标识生成 ForEach 键，对象更换时重建子树并重绑加载闭包；普通附件沿用旧键。 */
  private imageForEachKey(file: MessageAttachment, index: number): string {
    if (this.previewableImage(file)) {
      return index + ':thumb:' + this.thumbnailIdentityOf(file);
    }
    return index + ':' + file.name + ':' + file.bytes + ':' + file.mediaType;
  }

  /** 折叠工具列表的外层键同样包含图片对象标识，避免重投影后沿用旧闭包。 */
  private toolImageItemKey(item: TrajectoryItem): string {
    let key: string = item.id;
    const files: MessageAttachment[] | undefined = item.toolImages;
    if (files !== undefined) {
      for (let i = 0; i < files.length; i++) {
        if (this.previewableImage(files[i])) {
          key += '|' + this.thumbnailIdentityOf(files[i]);
        }
      }
    }
    return key;
  }

  /** 缩略图读取只校验当前会话、连接代际与主机；预览浮窗开合不属于失效条件。 */
  private thumbnailContextCurrent(owner: string, generation: number, host: string, session: string): boolean {
    if (owner.length === 0 || session.length === 0 || host !== this.composerHost || host !== this.activeHostId
      || generation !== this.connectGeneration || session !== this.composerSession) {
      return false;
    }
    return this.messageSessionCurrent(owner, generation) && this.hub.snapshot().selectedSessionId === session;
  }

  private thumbnailLoader(file: MessageAttachment): () => Promise<string> {
    const owner: string = this.composerKey;
    const generation: number = this.connectGeneration;
    const host: string = this.composerHost;
    const session: string = this.composerSession;
    return (): Promise<string> => {
      return this.loadThumbnailImage(file, owner, generation, host, session);
    };
  }

  /** 仅缩略图可见首帧同步命中：沿用加载闭包的上下文快照，命中才复用缓存，否则返回空串走既有异步加载。 */
  private thumbnailPeek(file: MessageAttachment): () => string {
    const owner: string = this.composerKey;
    const generation: number = this.connectGeneration;
    const host: string = this.composerHost;
    const session: string = this.composerSession;
    return (): string => {
      if (!this.previewableImage(file) || !this.thumbnailContextCurrent(owner, generation, host, session)) {
        return '';
      }
      const uri: string = this.hub.peekSessionThumbnail(file);
      if (uri.indexOf('data:image/') !== 0) {
        return '';
      }
      return uri;
    };
  }

  /** 仅视口内缩略图调用：显式请求缩略图，原始 file 对象交给 Hub 做身份校验，迟到/跨上下文或非受信 data URL 一律丢弃。 */
  private loadThumbnailImage(file: MessageAttachment, owner: string, generation: number, host: string,
    session: string): Promise<string> {
    if (!this.previewableImage(file) || !this.thumbnailContextCurrent(owner, generation, host, session)) {
      return Promise.resolve('');
    }
    return this.hub.loadSessionImage(file, true).then((uri: string): string => {
      if (!this.previewableImage(file) || !this.thumbnailContextCurrent(owner, generation, host, session)
        || uri.indexOf('data:image/') !== 0) {
        return '';
      }
      return uri;
    }).catch((_err: Object): string => {
      return '';
    });
  }

  /** 用户消息仅有一张可预览图片时用大图框，多张图片使用紧凑网格框。 */
  private userMessageSingleImage(entry: ConversationEntry): boolean {
    const files: MessageAttachment[] | undefined = entry.item.userAttachments;
    if (files === undefined) {
      return false;
    }
    let count: number = 0;
    for (let i = 0; i < files.length; i++) {
      if (this.previewableImage(files[i])) {
        count++;
        if (count > 1) {
          return false;
        }
      }
    }
    return count === 1;
  }

  private hasAssistantImages(item: TrajectoryItem): boolean {
    const files: MessageAttachment[] | undefined = item.assistantImages;
    if (files === undefined || files.length === 0) {
      return false;
    }
    for (let i = 0; i < files.length; i++) {
      if (this.previewableImage(files[i])) {
        return true;
      }
    }
    return false;
  }

  private assistantMessageSingleImage(item: TrajectoryItem): boolean {
    const files: MessageAttachment[] | undefined = item.assistantImages;
    if (files === undefined || files.length === 0) {
      return false;
    }
    let count: number = 0;
    for (let i = 0; i < files.length; i++) {
      if (this.previewableImage(files[i])) {
        count++;
        if (count > 1) {
          return false;
        }
      }
    }
    return count === 1;
  }

  /** 用户气泡内可用宽度：屏宽扣除列表两侧、气泡 82% 上限与左右内边距，避免小屏溢出。 */
  private userImageAvailableWidth(): number {
    const shell: number = this.shellWidth > 0 ? this.shellWidth : FALLBACK_SHELL_WIDTH_VP;
    return Math.max(0, Math.floor((shell - MESSAGE_LIST_SIDE_PADDING_VP) * MESSAGE_BUBBLE_MAX_WIDTH_RATIO
      - MESSAGE_BUBBLE_PADDING_VP));
  }

  private messageThumbnailWidthVp(single: boolean): number {
    const available: number = this.userImageAvailableWidth();
    if (single) {
      return Math.max(MESSAGE_IMAGE_MIN_WIDTH_VP, Math.min(MESSAGE_SINGLE_IMAGE_WIDTH_VP, available));
    }
    const half: number = Math.floor((available - MESSAGE_THUMBNAIL_GAP_VP) / 2);
    return Math.min(MESSAGE_THUMBNAIL_WIDTH_VP, Math.max(MESSAGE_IMAGE_MIN_WIDTH_VP, half));
  }

  private toolPreviewImages(item: TrajectoryItem): MessageAttachment[] {
    const files: MessageAttachment[] | undefined = item.toolImages;
    const out: MessageAttachment[] = [];
    if (files === undefined) {
      return out;
    }
    for (let i = 0; i < files.length; i++) {
      if (this.previewableImage(files[i])) {
        out.push(files[i]);
      }
    }
    return out;
  }

  /** 仅成功且只返回一张可预览图片的 read_image 合并为单一预览行。 */
  private singleToolImage(item: TrajectoryItem): MessageAttachment | undefined {
    if (item.kind !== TrajectoryKind.TOOL || item.toolState !== ToolState.SUCCESS
      || item.toolName !== 'read_image') {
      return undefined;
    }
    const files: MessageAttachment[] = this.toolPreviewImages(item);
    return files.length === 1 ? files[0] : undefined;
  }

  /** 成功的图片工具原始输出与其他工具的原始输出一致，默认收起并按需展开。 */
  private toolImageOutput(item: TrajectoryItem): boolean {
    return item.kind === TrajectoryKind.TOOL && item.toolState === ToolState.SUCCESS
      && item.toolName === 'read_image';
  }

  private toolRawToggle(item: TrajectoryItem): boolean {
    return hasMobileToolDiff(item) || this.toolImageOutput(item);
  }

  private toolRawVisible(item: TrajectoryItem): boolean {
    return !this.toolRawToggle(item) || this.isToolExpanded('raw:' + item.id);
  }

  private toolImageName(name: string): string {
    return name.length > 0 ? name : localized(getContext(this), $r('app.string.mobile_history_image_label'));
  }

  private toolImageOpenDescription(name: string): string {
    return localized(getContext(this), $r('app.string.mobile_history_image_open')) + ' ' + this.toolImageName(name);
  }

  private toolImageLocateDescription(name: string): string {
    return localized(getContext(this), $r('app.string.mobile_files_locate')) + ' ' + this.toolImageName(name);
  }

  private openToolImage(item: TrajectoryItem): void {
    const file: MessageAttachment | undefined = this.singleToolImage(item);
    if (file !== undefined) {
      this.openHistoryImage(file);
    }
  }

  private sentAttachmentMeta(file: MessageAttachment): string {
    const suffix: number = file.name.lastIndexOf('.');
    const extension: string = suffix > 0 ? file.name.substring(suffix + 1) : '';
    const type: string = /^[A-Za-z0-9]{1,8}$/.test(extension) ? extension.toUpperCase() : file.mediaType;
    const size: string = file.bytes >= 0 ? formatBytes(file.bytes) : '';
    return type && size ? type + ' · ' + size : type || size;
  }

  @Builder
  SentAttachment(file: MessageAttachment) {
    Row({ space: 9 }) {
      SymbolGlyph(this.messageImage(file)
        ? $r('sys.symbol.picture') : $r('sys.symbol.doc_text'))
        .fontSize(19)
        .fontColor([Light.ACCENT])
      Column({ space: 3 }) {
        Text(file.name || (file.kind === 'image' ? $r('app.string.mobile_message_image') : $r('app.string.mobile_message_file')))
          .fontSize(13)
          .fontWeight(500)
          .fontColor(Light.TEXT)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
        if (file.bytes >= 0 || file.mediaType.length > 0) {
          Text(this.sentAttachmentMeta(file))
            .fontSize(11)
            .maxLines(1)
            .fontColor(Light.TEXT_SECONDARY)
        }
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1)
      if (file.previewable === true) {
        SymbolGlyph($r('sys.symbol.chevron_right'))
          .fontSize(11)
          .fontColor([Light.TEXT_TERTIARY])
      }
    }
    .width(Math.max(112, Math.min(222, this.shellWidth * 0.7 - 42)))
    .padding(10)
    .borderRadius(13)
    .backgroundColor(this.nativeDark ? '#12FFFFFF' : '#08000000')
    .accessibilityGroup(true)
    .accessibilityDescription(file.previewable === true
      ? localized(getContext(this), $r('app.string.mobile_history_image_open')) : '')
    .onClick((): void => {
      if (file.previewable === true) {
        this.openHistoryImage(file);
      }
    })
  }

  @Builder
  MessageThumbnail(file: MessageAttachment, single: boolean) {
    MobileThumbnail({
      identity: this.thumbnailIdentityOf(file),
      label: this.toolImageName(file.name),
      aspect: file.imageAspect ?? 1,
      widthVp: this.messageThumbnailWidthVp(single),
      heightVp: single ? MESSAGE_SINGLE_IMAGE_HEIGHT_VP : MESSAGE_THUMBNAIL_HEIGHT_VP,
      load: this.thumbnailLoader(file),
      cached: this.thumbnailPeek(file),
      onOpen: (): void => { this.openHistoryImage(file); }
    })
  }

  /** 助手消息正文图片块复用消息缩略图样式，不解析 Markdown 网络图片。 */
  @Builder
  AssistantImageGallery(item: TrajectoryItem, single: boolean) {
    if (item.assistantImages !== undefined) {
      Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(6), cross: LengthMetrics.vp(6) } }) {
        ForEach(item.assistantImages, (file: MessageAttachment) => {
          if (this.previewableImage(file)) {
            this.MessageThumbnail(file, single)
          }
        }, (file: MessageAttachment, index: number): string => this.imageForEachKey(file, index))
      }
      .constraintSize({ maxWidth: '100%' })
    }
  }

  @Builder
  ToolFileLocate(item: TrajectoryItem) {
    Row({ space: 8 }) {
      SymbolGlyph($r('sys.symbol.doc_text'))
        .fontSize(16)
        .fontColor([Light.ACCENT])
      Text(this.toolFileTarget(item)?.path ?? '')
        .fontSize(13)
        .fontColor(Light.ACCENT)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1)
      SymbolGlyph($r('sys.symbol.chevron_right'))
        .fontSize(11)
        .fontColor([Light.ACCENT])
    }
    .padding({ left: 12, right: 12 })
    .height(44)
    .width('100%')
    .borderRadius(12)
    .backgroundColor(Light.ACCENT_SOFT)
    .accessibilityGroup(true)
    .accessibilityDescription($r('app.string.mobile_files_locate'))
    .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
    .onClick((): void => { this.locateToolFile(item); })
  }

  @Builder
  ToolImageEntry(file: MessageAttachment) {
    MobileThumbnail({
      identity: this.thumbnailIdentityOf(file),
      label: this.toolImageName(file.name),
      widthVp: TOOL_THUMBNAIL_WIDTH_VP,
      heightVp: TOOL_THUMBNAIL_HEIGHT_VP,
      aspect: file.imageAspect ?? 1,
      load: this.thumbnailLoader(file),
      cached: this.thumbnailPeek(file),
      onOpen: (): void => { this.openHistoryImage(file); }
    })
  }

  /** 单图缩略图与工作区定位入口紧邻并排，背景随内容收口，右侧不保留大面积空白底色。 */
  @Builder
  ToolImageRow(item: TrajectoryItem, file: MessageAttachment) {
    Row({ space: 8 }) {
      MobileThumbnail({
        identity: this.thumbnailIdentityOf(file),
        label: this.toolImageName(file.name),
        aspect: file.imageAspect ?? 1,
        widthVp: TOOL_THUMBNAIL_WIDTH_VP,
        heightVp: TOOL_THUMBNAIL_HEIGHT_VP,
        load: this.thumbnailLoader(file),
        cached: this.thumbnailPeek(file),
        onOpen: (): void => { this.openToolImage(item); }
      })
      if (this.toolFileTarget(item) !== undefined) {
        Stack({ alignContent: Alignment.Center }) {
          SymbolGlyph($r('sys.symbol.folder'))
            .fontSize(16)
            .fontColor([Light.ACCENT])
        }
        .width(44)
        .height(44)
        .accessibilityGroup(true)
        .accessibilityDescription(this.toolImageLocateDescription(file.name))
        .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
        .onClick((): void => { this.locateToolFile(item); })
      }
    }
    .padding({ left: 8, right: 6, top: 6, bottom: 6 })
    .borderRadius(12)
    .backgroundColor(Light.ACCENT_SOFT)
    .clip(true)
    .constraintSize({ maxWidth: '100%' })
    .accessibilityGroup(false)
  }

  /** 工具图片直接显示为缩略图；多图按对象标识换键，定位按钮沿用原有工作区入口。 */
  @Builder
  ToolImageGallery(item: TrajectoryItem) {
    if (this.itemHasPreviewImage(item)) {
      if (this.singleToolImage(item) !== undefined) {
        Row() {
          ForEach(this.toolPreviewImages(item), (file: MessageAttachment) => {
            this.ToolImageRow(item, file)
          }, (file: MessageAttachment, index: number): string => this.imageForEachKey(file, index))
        }
        .width('100%')
      } else {
        Column({ space: 6 }) {
          if (this.toolFileTarget(item) !== undefined) {
            this.ToolFileLocate(item)
          }
          Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(6), cross: LengthMetrics.vp(6) } }) {
            ForEach(this.toolPreviewImages(item), (file: MessageAttachment) => {
              this.ToolImageEntry(file)
            }, (file: MessageAttachment, index: number): string => this.imageForEachKey(file, index))
          }
          .width('100%')
        }
        .width('100%')
      }
    }
  }

  /** 工作步骤折叠时仍直接展示工具图片缩略图，与展开态的 InlineToolRow 互斥不重复渲染。 */
  @Builder
  FoldedToolImages(entry: ConversationEntry) {
    Column({ space: 6 }) {
      ForEach(entry.tools, (item: TrajectoryItem) => {
        if (!this.isSubmittedPlan(item) && this.itemHasPreviewImage(item)) {
          this.ToolImageGallery(item)
        }
      }, (item: TrajectoryItem, index: number): string => index + ':' + this.toolImageItemKey(item))
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  HistoryImageSheetContent() {
    Column({ space: 12 }) {
      if (this.historyImageLoading) {
        Column({ space: 10 }) {
          LoadingProgress()
            .width(32)
            .height(32)
            .color(Light.ACCENT)
          Text($r('app.string.mobile_history_image_loading'))
            .fontSize(14)
            .fontColor(Light.TEXT_SECONDARY)
        }
        .width('100%')
        .layoutWeight(1)
        .justifyContent(FlexAlign.Center)
      } else if (this.historyImageFailed || this.historyImageUri.length === 0) {
        Column({ space: 12 }) {
          SymbolGlyph($r('sys.symbol.picture'))
            .fontSize(34)
            .fontColor([Light.TEXT_TERTIARY])
          Text($r('app.string.mobile_history_image_failed'))
            .fontSize(14)
            .fontColor(Light.TEXT_SECONDARY)
          Row({ space: 10 }) {
            Button($r('app.string.mobile_history_image_close'))
              .height(40)
              .fontSize(14)
              .fontColor(this.nativeDark ? Light.TEXT : '#1F2937')
              .backgroundColor(this.systemNeutralTint())
              .systemMaterial(actionButtonMaterial(this.systemNeutralTint()))
              .onClick((): void => { this.closeSheet(); })
            Button($r('app.string.mobile_history_image_retry'))
              .height(40)
              .fontSize(14)
              .fontColor(Color.White)
              .backgroundColor(this.systemAccentTint())
              .systemMaterial(actionButtonMaterial(this.systemAccentTint()))
              .enabled(this.historyImageFile !== undefined && !this.historyImageLoading)
              .onClick((): void => { this.retryHistoryImage(); })
          }
        }
        .width('100%')
        .layoutWeight(1)
        .justifyContent(FlexAlign.Center)
      } else {
        MobileHistoryImage({
          source: this.historyImageUri,
          actionBusy: this.historyImageActionBusy,
          onDecodeFailed: (): void => { this.onHistoryImageDecodeFailed(); },
          onInsertText: this.historyImageInsertSink(),
          onImageAction: (action: string): void => { this.onHistoryImageAction(action); }
        })
          .width('100%')
          .layoutWeight(1)
      }
    }
    .width('100%')
    .layoutWeight(1)
    .padding({ left: 16, right: 16, bottom: 8 })
  }

  /** 使用原生操作菜单，只有按住气泡时才创建，避免为长会话的每一行常驻一个菜单。 */
  private async userMessageActions(entry: ConversationEntry): Promise<void> {
    const draft: MobileTextDraft = this.sessionInput;
    const generation: number = this.connectGeneration;
    if (!entry.body || !this.detailOpen || this.sending || this.dictationActive()) {
      return;
    }
    const choice = await this.getUIContext().getPromptAction().showActionMenu({
      buttons: [
        { text: $r('app.string.mobile_user_copy'), color: Light.TEXT },
        { text: $r('app.string.mobile_user_reuse'), color: Light.TEXT }
      ]
    });
    if (this.sessionInput !== draft || !this.detailOpen || this.connectGeneration !== generation) {
      return;
    }
    if (choice.index === 0) {
      copyMobileText(this.getUIContext(), entry.body);
    } else if (choice.index === 1 && !this.sending && !this.dictationActive()) {
      this.editSessionInput(draft.text.length > 0 ? draft.text + '\n' + entry.body : entry.body);
      this.syncEditor();
    }
  }

  @Builder
  AgentRelay(entry: ConversationEntry) {
    Column({ space: 7 }) {
      Row({ space: 8 }) {
        SymbolGlyph(entry.item.relayKind === 'tool-jobs' ? $r('sys.symbol.clock') : $r('sys.symbol.person'))
          .fontSize(15).fontColor([Light.ACCENT])
        Text(entry.item.relayKind === 'tool-jobs' ? $r('app.string.mobile_jobs_notice')
          : entry.item.relayKind === 'agent-message' ? $r('app.string.mobile_agent_task')
          : entry.item.relayReason === 'completed' ? $r('app.string.mobile_agent_report') : $r('app.string.mobile_agent_update'))
          .fontSize(13)
          .fontWeight(FontWeight.Medium)
          .fontColor(Light.TEXT_SECONDARY)
        Blank()
        SymbolGlyph($r('sys.symbol.chevron_down'))
          .fontSize(12)
          .fontColor([Light.TEXT_SECONDARY])
          .rotate({ angle: this.isToolExpanded(entry.id) ? 180 : 0 })
      }
      .width('100%')
      Text(entry.item.relayKind === 'tool-jobs' && entry.item.progress && !this.isToolExpanded(entry.id)
        ? entry.item.progress : entry.body)
        .fontSize(14)
        .lineHeight(21)
        .fontColor(Light.TEXT)
        .maxLines(this.isToolExpanded(entry.id) ? 10000 : 3)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .copyOption(CopyOptions.LocalDevice)
        .width('100%')
    }
    .padding(13)
    .width('100%')
    .borderRadius(16)
    .backgroundColor(Light.PRESS_BG)
    .alignItems(HorizontalAlign.Start)
    .onClick((): void => { this.toggleTool(entry.id); })
  }

  @Builder
  ConversationEntryRow(entry: ConversationEntry) {
    if (entry.role === 'workflow') {
      this.ConversationWorkflowCard(entry)
    } else if (entry.role === 'compaction') {
      this.ConversationCompactMarker(entry)
    } else if (entry.item.relayKind) {
      this.AgentRelay(entry)
    } else if (entry.role === 'user') {
      Column({ space: 4 }) {
        Row() {
          Column({ space: 9 }) {
            if (entry.item.userAttachments !== undefined) {
              Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(6), cross: LengthMetrics.vp(6) } }) {
                ForEach(entry.item.userAttachments, (file: MessageAttachment) => {
                  if (this.previewableImage(file)) {
                    this.MessageThumbnail(file, this.userMessageSingleImage(entry))
                  } else {
                    this.SentAttachment(file)
                  }
                }, (file: MessageAttachment, index: number): string => this.imageForEachKey(file, index))
              }
              .constraintSize({ maxWidth: '100%' })
            }
            if (entry.body.length > 0) {
              Text(entry.body)
                .fontFamily(this.chatTextFamily)
                .fontSize(this.chatBodyFontSize)
                .lineHeight(this.chatBodyFontSize + 7)
                .fontColor(this.nativeDark ? '#F2F2F2' : '#1E2025')
            }
          }
            .alignItems(HorizontalAlign.Start)
            .padding({ left: 15, right: 15, top: 11, bottom: 11 })
            .borderRadius({ topLeft: 20, topRight: 20, bottomLeft: 20, bottomRight: 6 })
            .backgroundColor(this.nativeDark ? '#292929' : '#F0F3F9')
            .constraintSize({ maxWidth: '82%' })
            .gesture(LongPressGesture({ duration: 460, repeat: false }).onAction((): void => {
              this.userMessageActions(entry).catch((_err: Object) => {});
            }))
        }
        .width('100%')
        .justifyContent(FlexAlign.End)
        if (entry.at > 0) {
          Text(messageTime(entry.at))
            .fontSize(11)
            .lineHeight(15)
            .fontColor(Light.TEXT_TERTIARY)
            .maxLines(1)
            .textAlign(TextAlign.End)
        }
      }
      .width('100%')
      .alignItems(HorizontalAlign.End)
    } else if (entry.role === 'item') {
      if (entry.deliverables.length > 0) {
        this.ConversationDeliverables(entry)
      } else {
        this.InlineToolRow(entry.item)
      }
    } else {
      this.AssistantTurnCard(entry)
    }
  }

  @Builder
  ConversationCompactMarker(entry: ConversationEntry) {
    if (entry.item.compaction !== undefined && compactionInfoValid(entry.item.compaction)) {
      MobileCompactMarker({
        info: entry.item.compaction,
        onOpen: (): void => { this.openCompactPreview(entry.item); }
      })
    }
  }

  @Builder
  ConversationWorkflowCard(entry: ConversationEntry) {
    if (entry.item.workflow !== undefined && workflowInfoValid(entry.item.workflow)) {
      MobileWorkflowPanel({
        info: entry.item.workflow,
        childIds: this.workflowChildIds(entry.item.workflow),
        onOpen: (id: string): void => { this.openWorkflowChild(entry.item, id); }
      })
    }
  }

  private async requestOlder(manual: boolean): Promise<void> {
    if (!this.detailOpen || !this.snap.historyHasMore || this.snap.historyLoading || this.snap.olderLoading ||
      this.olderRequestKey || this.connectBusy || !this.composerSession || this.snap.selectedSessionId !== this.composerSession ||
      this.hub.snapshot().selectedSessionId !== this.composerSession || this.activeHostId !== this.composerHost ||
      (!manual && (this.snap.olderFailed || this.detailAtBottom || this.detailFirstVisible !== 0))) {
      return;
    }
    const ticket: number = ++this.olderTicket;
    this.olderRequestKey = this.composerKey;
    try {
      const accepted: boolean = await this.hub.loadOlderHistory();
      if (ticket !== this.olderTicket || !this.detailOpen || this.composerKey !== this.olderRequestKey) {
        return;
      }
      this.flushSnapshotNow();
      if (!accepted && this.snap.olderFailed) {
        this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_older_failed') });
      }
    } finally {
      if (ticket === this.olderTicket) {
        this.olderRequestKey = '';
      }
    }
  }

  private visibleBodyY(id: string): number | undefined {
    if (id) {
      try {
        const bounds = this.getUIContext().getComponentUtils().getRectangleById('reply-content-' + id);
        if (bounds.size.height > 0) {
          return px2vp(bounds.windowOffset.y);
        }
      } catch (err) { /* 未挂载的正文改用列表行定位。 */ }
    }
    return undefined;
  }

  /** 流式正文从尾部占位移入正式消息时，用正文的屏幕坐标保留用户阅读位置。 */
  private preserveLiveReadingPosition(rows: ConversationRow[], oldCount: number): void {
    const index = rows.length - 1;
    const entry = rows[index].entry;
    if (!entry || entry.role !== 'assistant' || this.historyTouch || this.detailScrolling) { return; }
    const part = entry.parts[entry.parts.length - 1];
    if (!part || part.kind !== 'text' || !part.item.id) { return; }
    const target = this.visibleBodyY('live-preview');
    if (target === undefined || target > 90) { return; }
    try {
      const rect = this.detailScroller.getItemRect(oldCount);
      if (rect.height <= 0 || rect.y + rect.height <= this.detailListViewport + 2) { return; }
    } catch (err) { return; }
    const owner = this.composerKey;
    const motion = this.historyMotion;
    const key = rows[index].key;
    const bodyId = part.item.id;
    const active = (): boolean => this.detailOpen && this.active && this.appForegroundActive &&
      this.composerKey === owner && this.historyMotion === motion && !this.historyTouch &&
      !this.detailScrolling && this.conversationRowSource.getData(index)?.key === key;
    this.detailScrollFrame = undefined;
    this.detailStackFromEnd = false;
    this.getUIContext().postFrameCallback(new ConversationFrame((): void => {
      if (!active()) { return; }
      try {
        this.detailAtBottom = false;
        const y = this.visibleBodyY(bodyId);
        if (y === undefined) {
          this.detailScroller.scrollToIndex(index, false, ScrollAlign.START, { extraOffset: LengthMetrics.vp(68 - target) });
        } else if (Math.abs(y - target) > 1) {
          this.detailScroller.scrollBy(0, y - target);
        }
        this.getUIContext().postFrameCallback(new ConversationFrame((): void => {
          if (!active()) { return; }
          const finalY = this.visibleBodyY(bodyId);
          if (finalY !== undefined && Math.abs(finalY - target) > 1) {
            this.detailScroller.scrollBy(0, finalY - target);
          }
        }));
      } catch (err) { /* 导航切换后不再定位 */ }
    }));
  }

  /** 纯前插由 List 保位。跨页时同一个答复可能从正文开头变成工具开头，此时用末段正文 id 对齐。 */
  private preserveOlderAnchor(rows: ConversationRow[], count: number): void {
    const added: number = rows.length - count;
    if (added <= 0 || (this.conversationRowSource.getData(0).key === rows[added].key &&
      this.conversationRowSource.getData(count - 1).key === rows[rows.length - 1].key)) {
      return;
    }
    const top: number = this.conversationTopExtension() + 68;
    const limit: number = Math.min(count, this.detailFirstVisible + 12);
    for (let i = this.detailFirstVisible; i < limit; i++) {
      const entry: ConversationEntry | undefined = this.conversationRowSource.getData(i).entry;
      if (!entry) {
        continue;
      }
      let y: number = 0;
      let height: number = 0;
      try {
        const rect: RectResult = this.detailScroller.getItemRect(i);
        if (!rect.height || rect.y + rect.height <= top) {
          continue;
        }
        y = rect.y;
        height = rect.height;
      } catch (err) { return; }
      const tail: ConversationPart | undefined = entry.parts[entry.parts.length - 1];
      let index: number = rows.findIndex((row: ConversationRow): boolean => row.entry?.id === entry.id);
      let pinBottom: boolean = false;
      if (index < 0 && tail?.kind === 'text') {
        index = rows.findIndex((row: ConversationRow): boolean => {
          const cell: ConversationEntry | undefined = row.entry;
          return cell !== undefined && cell.parts[cell.parts.length - 1]?.id === tail.id;
        });
        pinBottom = true;
      }
      if (index < 0) {
        continue;
      }
      const rowKey: string = rows[index].key;
      const bodyId: string = tail?.kind === 'text' ? tail.item?.id ?? '' : '';
      const bodyY: number | undefined = bodyId ? this.visibleBodyY(bodyId) : undefined;
      const owner: string = this.composerKey;
      const motion: number = this.historyMotion;
      this.getUIContext().postFrameCallback(new ConversationFrame((): void => {
        if (!this.detailOpen || this.composerKey !== owner || this.detailScrolling || this.historyTouch ||
          this.historyMotion !== motion || this.conversationRowSource.getData(index)?.key !== rowKey) {
          return;
        }
        try {
          const current: RectResult = this.detailScroller.getItemRect(index);
          if (current.height > 0) {
            const delta: number = current.y - y + (pinBottom ? current.height - height : 0);
            if (Math.abs(delta) > 1) {
              this.detailScroller.scrollBy(0, delta);
            }
          } else {
            this.detailScroller.scrollToIndex(index, false, ScrollAlign.START, { extraOffset: LengthMetrics.vp(top - y) });
          }
          if (bodyY !== undefined) {
            // 旧卡片与新卡片可能不能在同一帧同时测量。待新正文挂载，只修正仍存在的可见偏差。
            this.getUIContext().postFrameCallback(new ConversationFrame((): void => {
              if (!this.detailOpen || this.composerKey !== owner || this.historyTouch || motion !== this.historyMotion ||
                this.conversationRowSource.getData(index)?.key !== rowKey) {
                return;
              }
              const next: number | undefined = this.visibleBodyY(bodyId);
              if (next !== undefined && Math.abs(next - bodyY) > 1) {
                this.detailScroller.scrollBy(0, next - bodyY);
              }
            }));
          }
        } catch (err) { /* 已退出或仍在重排时保持当前位置。 */ }
      }));
      break;
    }
  }

  /** 在本地已加载的消息中定位用户轮次，不触发历史分页或额外请求。 */
  private jumpChatTurn(direction: number): void {
    this.historyMotion++;
    const entries: ConversationEntry[] = this.conversationEntries();
    // 标题下方经常露出上一条回复，不能把那个半可见行当作上次的跳转目标。
    const anchor: number = this.jumpAnchorId ? entries.findIndex((row: ConversationEntry) =>
      row.id === this.jumpAnchorId) : -1;
    let start: number = anchor >= 0 ? anchor : Math.min(entries.length, this.detailFirstVisible);
    if (anchor < 0 && !this.detailAtBottom && this.detailHasOverflow) {
      // 首个列表索引可能在顶部扩展区内，只在主动跳转时测量一次实际可见行。
      try {
        const y: number = this.conversationTopExtension() + 69;
        const index: number = this.detailScroller.getItemIndex(24, y);
        if (index >= 0) { start = Math.min(index, entries.length); }
      } catch (err) { /* 列表重建时沿用最近一次滚动回报 */ }
    }
    if (anchor < 0 && this.detailAtBottom) {
      // 一屏能放下多轮时，从最后一个提问开始，不能从屏幕最上面那一轮开始。
      start = entries.length;
      while (start > 0) {
        start--;
        if (entries[start].role === 'user' && !entries[start].item?.relayKind) { break; }
      }
    }
    for (let i = start + direction; i >= 0 && i < entries.length; i += direction) {
      if (entries[i].role === 'user' && !entries[i].item?.relayKind) {
        if (this.detailHasOverflow) {
          try {
            this.detailScroller.scrollToIndex(i, false, ScrollAlign.START);
          } catch (err) { return; }
          this.detailAtBottom = false;
          this.detailScrollFrame = undefined;
        }
        this.jumpAnchorId = entries[i].id;
        return;
      }
    }
    this.getUIContext().getPromptAction().showToast({ message: $r('app.string.chat_turn_edge') });
  }

  /** 标题、返回键和菜单交给目的页，分别参与系统导航转场。 */
  private detailTitleBarContent(): TitleBarContentOptions {
    const items: HdsNavigationMenuItemOptions[] = [];
    if (this.snap.running && !this.snap.subagentReadOnly) {
      items.push({
        content: {
          icon: new SymbolGlyphModifier($r('sys.symbol.stop_circle')).fontColor([Light.DANGER]),
          label: $r('app.string.mobile_stop_turn'),
          action: (): void => { this.stopTurn().catch((_err: Object): void => {}); }
        }
      });
    }
    if (this.snap.subagentParentId) {
      items.push({
        content: {
          icon: new SymbolGlyphModifier($r('sys.symbol.person')).fontColor([Light.ICON]),
          label: $r('app.string.mobile_agent_parent'),
          action: (): void => { this.returnToParent(); }
        }
      });
    } else {
      if (this.archiveBlockStateFor(this.snap) === 0) {
        items.push({
          content: {
            icon: new SymbolGlyphModifier($r('sys.symbol.archivebox')).fontColor([Light.ICON]),
            label: $r('app.string.mobile_archive_session'),
            action: (): void => { this.archiveCurrentSession().catch((_err: Object): void => {}); }
          }
        });
      }
      if ((this.selectedSession()?.subagentCatalog.length ?? 0) > 0) {
        items.push({
          content: {
            icon: new SymbolGlyphModifier($r('sys.symbol.person')).fontColor([Light.ICON]),
            label: $r('app.string.mobile_agent_title'),
            action: (): void => { this.openTurnPanel('agentRoster'); }
          }
        });
      }
    }
    items.push({
      content: {
        icon: new SymbolGlyphModifier($r('sys.symbol.arrow_up')).fontColor([Light.ICON]),
        label: $r('app.string.chat_prev_turn'),
        action: (): void => { this.jumpChatTurn(-1); }
      }
    });
    items.push({
      content: {
        icon: new SymbolGlyphModifier($r('sys.symbol.arrow_down')).fontColor([Light.ICON]),
        label: $r('app.string.chat_next_turn'),
        action: (): void => { this.jumpChatTurn(1); }
      }
    });
    items.push({
      content: {
        icon: new SymbolGlyphModifier($r('sys.symbol.magnifyingglass')).fontColor([Light.ICON]),
        label: $r('app.string.mobile_message_search_title'),
        action: (): void => { this.openMessageSearch(); }
      }
    });
    if (!this.snap.subagentParentId && this.selectedSession() !== undefined) {
      if (!this.selectedSession()?.origin && !this.selectedSession()?.parentSessionId &&
        !this.snap.archivedSessionIds.includes(this.snap.selectedSessionId)) {
        items.push({
          content: {
            icon: new SymbolGlyphModifier($r('sys.symbol.square_and_pencil')).fontColor([Light.ICON]),
            label: $r('app.string.mobile_session_menu'),
            action: (): void => { this.showSessionActions(this.selectedSession()); }
          }
        });
      }
      items.push({
        content: {
          icon: new SymbolGlyphModifier($r('sys.symbol.share')).fontColor([Light.ICON]),
          label: $r('app.string.mobile_export_title'),
          action: (): void => { this.openSessionExport(); }
        }
      });
    }
    if (this.snap.jobs.length > 0 || this.snap.jobsError === 'failed') {
      items.push({
        content: {
          icon: new SymbolGlyphModifier($r('sys.symbol.clock')).fontColor([Light.ICON]),
          label: $r('app.string.mobile_jobs_title'),
          action: (): void => { this.openTurnPanel('backgroundJobs'); }
        }
      });
    }
    if (this.snap.historyHasMore) {
      items.push({
        content: {
          icon: new SymbolGlyphModifier($r('sys.symbol.chevron_up')).fontColor([Light.ICON]),
          label: this.snap.olderFailed ? $r('app.string.mobile_older_retry') : $r('app.string.mobile_older_open'),
          action: (): void => { this.requestOlder(true).catch((_err: Object) => {}); }
        }
      });
    }
    items.push({
      content: {
        icon: new SymbolGlyphModifier($r('sys.symbol.doc_text')).fontColor([Light.ICON]),
        label: $r('app.string.chat_usage'),
        action: (): void => { this.openSettingsSubpage('usage'); }
      }
    });
    return {
      title: {
        mainTitle: this.snap.subagentParentId && this.activeChildTitle ? this.activeChildTitle
          : this.snap.selectedTitle.length > 0 ? this.snap.selectedTitle : $r('app.string.mobile_conversation'),
        subTitle: this.composerHint()
      },
      menu: { value: items, maxCount: 2 }
    };
  }

  // 显式订阅外部修订号；普通按键由原生编辑器持有，不逐键重设文本。
  private editorText(_revision: number): string {
    if (this.dictation !== undefined && this.dictationActive() && !this.dictationTargetHome) {
      return this.dictationPreview;
    }
    return this.sessionInput.text;
  }

  private dictationActive(): boolean {
    return this.dictationState !== MOBILE_DICTATION_IDLE;
  }

  private homeDictationActive(): boolean {
    return this.dictationActive() && this.dictationTargetHome;
  }

  private dictationNoticeResource(code: string): Resource {
    if (code === MOBILE_DICTATION_CODE_PERMISSION_BLOCKED) {
      return $r('app.string.mobile_dictation_permission_blocked');
    }
    if (code === MOBILE_DICTATION_CODE_PERMISSION_DENIED) {
      return $r('app.string.mobile_dictation_permission_denied');
    }
    if (code === MOBILE_DICTATION_CODE_PERMISSION_FAILED) {
      return $r('app.string.mobile_dictation_permission_failed');
    }
    if (code === MOBILE_DICTATION_CODE_BUSY) {
      return $r('app.string.mobile_dictation_busy');
    }
    if (code === MOBILE_DICTATION_CODE_UNAVAILABLE) {
      return $r('app.string.mobile_dictation_unavailable');
    }
    if (code === MOBILE_DICTATION_CODE_TIMEOUT) {
      return $r('app.string.mobile_dictation_timeout');
    }
    if (code === MOBILE_DICTATION_CODE_EMPTY) {
      return $r('app.string.mobile_dictation_empty');
    }
    if (code === 'no-session') {
      return $r('app.string.mobile_dictation_no_session');
    }
    if (code === 'draft-changed') {
      return $r('app.string.mobile_dictation_draft_changed');
    }
    return $r('app.string.mobile_dictation_failed');
  }

  private showDictationNotice(code: string): void {
    this.notice = localized(getContext(this), this.dictationNoticeResource(code));
  }

  private toggleDictation(): void {
    this.toggleDictationFor(false);
  }

  private toggleHomeDictation(): void {
    this.toggleDictationFor(true);
  }

  private toggleDictationFor(home: boolean): void {
    if (this.dictationActive() && this.dictationTargetHome === home) {
      const active: MobileDictationController | undefined = this.dictation;
      if (active !== undefined) {
        active.stop();
      }
      return;
    }
    this.startDictation(home);
  }

  /** 首页听写预览镜像到首页草稿文本（不改版本/请求号），取消时按基线回滚。 */
  private writeHomeDictationPreview(next: string): void {
    const target: MobileTextDraft | undefined = this.dictationTargetDraft;
    if (target === undefined || target !== this.homeInput) {
      return;
    }
    this.homeDraftEchoPending = true;
    this.homeDraftEchoText = next;
    target.text = next;
  }

  private restoreHomeDictationPreview(target: MobileTextDraft | undefined, preview: string, baseText: string): void {
    if (target === undefined || target.text !== preview) {
      return;
    }
    if (target === this.homeInput) {
      this.homeDraftEchoPending = true;
      this.homeDraftEchoText = baseText;
    }
    target.text = baseText;
  }

  /** 会话输入栏与首页输入卡共用同一条系统离线听写生命周期；home 为 true 时写入首页独立草稿。 */
  private startDictation(home: boolean = false): void {
    if (!this.active || !this.appForegroundActive) {
      return;
    }
    if (home) {
      if (this.tab !== TAB_HOME || this.detailOpen) {
        return;
      }
    } else if (!this.detailOpen) {
      return;
    }
    if (this.dictation !== undefined || this.dictationActive() || this.sending || this.connectBusy) {
      return;
    }
    if (home && (this.homeAttachBusy || this.composerHost !== this.activeHostId)) {
      return;
    }
    let sid: string = '';
    if (!home) {
      sid = this.composerSession;
      if (sid.length === 0 || sid !== this.snap.selectedSessionId) {
        this.showDictationNotice('no-session');
        return;
      }
    }
    if (this.dictationPermissionBusy) {
      return;
    }
    this.dictationPermissionHome = home;
    // 用户可能已在系统设置里改过权限，每次主动点击都以系统当前状态为准。
    try {
      const env: MobileDictationSystemEnv = new MobileDictationSystemEnv(getContext(this));
      this.dictationPermissionBlocked = env.checkMicPermission() === MOBILE_DICTATION_PERMISSION_DENIED;
    } catch (e) {
      this.dictationPermissionHome = false;
      this.showDictationNotice(MOBILE_DICTATION_CODE_PERMISSION_FAILED);
      return;
    }
    if (this.dictationPermissionBlocked) {
      this.promptDictationPermission();
      return;
    }
    this.dictationPermissionHome = false;
    this.notice = '';
    this.dictationToken++;
    const token: number = this.dictationToken;
    const targetDraft: MobileTextDraft = home ? this.homeInput : this.sessionInput;
    this.dictationBaseText = targetDraft.text;
    this.dictationPreview = this.dictationBaseText;
    this.dictationTargetHost = this.composerHost;
    this.dictationTargetSession = sid;
    this.dictationTargetKey = this.composerKey;
    this.dictationTargetDraft = targetDraft;
    this.dictationTargetHome = home;
    const listener: MobileDictationListener = {
      onState: (state: string, _detail: string): void => {
        if (token !== this.dictationToken) {
          return;
        }
        this.dictationState = state;
        if (state !== MOBILE_DICTATION_REQUESTING) {
          this.scheduleComposerFocusRestore(COMPOSER_FOCUS_RESTORE_DELAY_MS);
        }
      },
      onTranscript: (text: string): void => {
        if (token !== this.dictationToken) {
          return;
        }
        const next: string = this.dictationBaseText + text;
        this.dictationPreview = next;
        if (this.dictationTargetHome) {
          this.writeHomeDictationPreview(next);
        } else {
          this.editorRevision++;
          this.scheduleConversationEditorCaret();
          this.scheduleConversationEditorMeasure();
        }
      },
      onFinished: (text: string, cancelled: boolean, code: string): void => {
        if (token !== this.dictationToken) {
          return;
        }
        this.onDictationFinished(text, cancelled, code);
      }
    };
    const controller: MobileDictationController =
      new MobileDictationController(new MobileDictationSystemEnv(getContext(this)), listener);
    this.dictation = controller;
    this.dictationState = MOBILE_DICTATION_REQUESTING;
    controller.start();
  }

  private promptDictationPermission(): void {
    if (this.dictationPermissionBusy) {
      return;
    }
    const ctx: common.Context = getContext(this);
    this.dictationPermissionDialogOpen = true;
    this.getUIContext().showAlertDialog({
      title: localized(ctx, $r('app.string.mobile_dictation_permission_title')),
      message: localized(ctx, $r('app.string.mobile_dictation_permission_message')),
      autoCancel: true,
      systemMaterial: dialogMaterial(),
      cancel: (): void => {
        this.dictationPermissionHome = false;
        this.dictationPermissionDialogOpen = false;
        this.scheduleComposerFocusRestore(COMPOSER_FOCUS_RESTORE_DELAY_MS);
      },
      onDidDisappear: (): void => {
        this.dictationPermissionDialogOpen = false;
        this.scheduleComposerFocusRestore(COMPOSER_FOCUS_RESTORE_DELAY_MS);
        this.syncPendingSheet();
      },
      primaryButton: {
        value: localized(ctx, $r('app.string.mobile_dictation_permission_cancel')),
        action: (): void => {
          this.dictationPermissionHome = false;
          this.dictationPermissionDialogOpen = false;
          this.scheduleComposerFocusRestore(COMPOSER_FOCUS_RESTORE_DELAY_MS);
        }
      },
      secondaryButton: {
        value: localized(ctx, $r('app.string.mobile_dictation_permission_reauth')),
        action: (): void => {
          this.dictationPermissionDialogOpen = false;
          this.reauthorizeDictation();
          this.scheduleComposerFocusRestore(COMPOSER_FOCUS_RESTORE_DELAY_MS);
        }
      }
    });
  }

  private reauthorizeDictation(): void {
    if (this.dictationPermissionBusy) {
      return;
    }
    if (!this.active || !this.appForegroundActive) {
      return;
    }
    if (this.dictationPermissionHome) {
      if (this.tab !== TAB_HOME || this.detailOpen || this.composerHost !== this.activeHostId) {
        return;
      }
    } else if (!this.detailOpen) {
      return;
    }
    this.dictationPermissionBusy = true;
    this.dictationPermissionToken++;
    const token: number = this.dictationPermissionToken;
    const env: MobileDictationSystemEnv = new MobileDictationSystemEnv(getContext(this));
    env.requestMicPermissionOnSetting()
      .then((granted: boolean): void => {
        this.dictationPermissionBusy = false;
        this.scheduleComposerFocusRestore(COMPOSER_FOCUS_RESTORE_DELAY_MS);
        this.syncPendingSheet();
        if (token !== this.dictationPermissionToken) {
          return;
        }
        if (!granted) {
          this.showDictationNotice(MOBILE_DICTATION_CODE_PERMISSION_BLOCKED);
          return;
        }
        this.dictationPermissionBlocked = false;
        if (this.active && this.appForegroundActive && this.dictation === undefined && !this.dictationActive()) {
          if (this.dictationPermissionHome) {
            if (this.tab === TAB_HOME && !this.detailOpen && this.composerHost === this.activeHostId) {
              this.startDictation(true);
            }
          } else if (this.detailOpen) {
            this.startDictation();
          }
        }
      })
      .catch((_err: Object): void => {
        this.dictationPermissionBusy = false;
        this.scheduleComposerFocusRestore(COMPOSER_FOCUS_RESTORE_DELAY_MS);
        this.syncPendingSheet();
        if (token === this.dictationPermissionToken) {
          this.showDictationNotice(MOBILE_DICTATION_CODE_PERMISSION_FAILED);
        }
      });
  }

  private cancelDictation(): void {
    this.dictationPermissionToken++;
    this.dictationPermissionHome = false;
    const active: MobileDictationController | undefined = this.dictation;
    if (active === undefined && this.dictationState === MOBILE_DICTATION_IDLE && this.dictationPreview.length === 0) {
      return;
    }
    const targetHome: boolean = this.dictationTargetHome;
    const targetDraft: MobileTextDraft | undefined = this.dictationTargetDraft;
    const preview: string = this.dictationPreview;
    const baseText: string = this.dictationBaseText;
    this.dictationToken++;
    this.dictation = undefined;
    this.dictationState = MOBILE_DICTATION_IDLE;
    this.dictationPreview = '';
    this.dictationTargetDraft = undefined;
    this.dictationTargetHome = false;
    if (targetHome) {
      this.restoreHomeDictationPreview(targetDraft, preview, baseText);
    }
    if (active !== undefined) {
      active.cancel();
    }
    this.editorRevision++;
    this.scheduleConversationEditorCaret();
    this.scheduleConversationEditorMeasure();
  }

  private onDictationFinished(text: string, cancelled: boolean, code: string): void {
    const targetHome: boolean = this.dictationTargetHome;
    const preview: string = this.dictationPreview;
    const baseText: string = this.dictationBaseText;
    const targetDraft: MobileTextDraft | undefined = this.dictationTargetDraft;
    this.dictation = undefined;
    this.dictationState = MOBILE_DICTATION_IDLE;
    this.dictationPreview = '';
    this.dictationTargetDraft = undefined;
    this.dictationTargetHome = false;
    this.editorRevision++;
    this.scheduleConversationEditorCaret();
    this.scheduleConversationEditorMeasure();
    this.scheduleComposerFocusRestore(COMPOSER_FOCUS_RESTORE_DELAY_MS);
    if (cancelled) {
      if (targetHome) {
        this.restoreHomeDictationPreview(targetDraft, preview, baseText);
      }
      return;
    }
    if (text.length === 0) {
      if (targetHome) {
        this.restoreHomeDictationPreview(targetDraft, preview, baseText);
      }
      if (code === MOBILE_DICTATION_CODE_PERMISSION_DENIED || code === MOBILE_DICTATION_CODE_PERMISSION_BLOCKED) {
        this.dictationPermissionBlocked = true;
      }
      this.showDictationNotice(code.length > 0 ? code : MOBILE_DICTATION_CODE_EMPTY);
      return;
    }
    if (targetHome) {
      if (targetDraft === undefined || targetDraft !== this.homeInput || !this.active || !this.appForegroundActive
        || this.tab !== TAB_HOME || this.detailOpen
        || this.composerHost !== this.dictationTargetHost || this.composerHost !== this.activeHostId
        || this.composerKey !== this.dictationTargetKey) {
        this.restoreHomeDictationPreview(targetDraft, preview, baseText);
        this.showDictationNotice('draft-changed');
        return;
      }
      if (targetDraft.text !== preview && targetDraft.text !== baseText) {
        this.homeDraftEchoPending = false;
        this.homeDraftEchoText = '';
        this.showDictationNotice('draft-changed');
        return;
      }
      const nextText: string = baseText + text;
      this.homeDraftEchoPending = true;
      this.homeDraftEchoText = nextText;
      if (targetDraft.text === nextText) {
        targetDraft.markEdited();
      } else {
        targetDraft.edit(nextText);
      }
      if (this.mobileDraftStore !== undefined) {
        this.persistMobileDraft(this.homeInput);
      }
      if (code.length > 0) {
        this.showDictationNotice(code);
      }
      return;
    }
    if (targetDraft === undefined || targetDraft !== this.sessionInput || !this.active || !this.appForegroundActive
      || !this.detailOpen || this.composerHost !== this.dictationTargetHost
      || this.composerSession !== this.dictationTargetSession || this.composerKey !== this.dictationTargetKey
      || this.snap.selectedSessionId !== this.dictationTargetSession) {
      this.showDictationNotice('draft-changed');
      return;
    }
    if (targetDraft.text === this.dictationBaseText) {
      targetDraft.edit(this.dictationBaseText + text);
    } else if (targetDraft.text.startsWith(this.dictationBaseText)) {
      // 听写期间用户在末尾继续输入：保留并追加，不覆盖并发编辑。
      targetDraft.edit(targetDraft.text + text);
    } else {
      this.showDictationNotice('draft-changed');
      return;
    }
    this.syncEditor();
    if (code.length > 0) {
      this.showDictationNotice(code);
    }
    if (this.mobileDraftStore !== undefined) {
      this.persistMobileDraft(this.sessionInput);
    }
  }

  private expandedComposer(): boolean {
    return this.imeLayoutOpen() || this.sessionHasText || this.snap.attachments.length > 0;
  }

  private goalStripHeight(): number {
    return this.snap.goalText.length > 0 || this.planEnabled() ? 44 : 0;
  }

  private goalStateLabel(): Resource {
    if (this.snap.goalPhase === 'complete') {
      return $r('app.string.mobile_goal_done');
    }
    if (this.goalEditorStale()) {
      return $r('app.string.mobile_goal_changed');
    }
    if (this.snap.goalPhase === 'blocked') {
      return $r('app.string.mobile_goal_blocked');
    }
    if (this.snap.goalPhase === 'paused') {
      return $r('app.string.mobile_goal_paused');
    }
    return this.canResumeGoal() ? $r('app.string.mobile_goal_ready') : $r('app.string.mobile_goal_running');
  }

  private confirmClearGoal(): void {
    const request: number = this.goalRequest;
    this.getUIContext().showAlertDialog({
      title: $r('app.string.mobile_goal_clear'),
      message: $r('app.string.mobile_goal_clear_tip'),
      primaryButton: { value: $r('app.string.mobile_goal_cancel'), action: (): void => {} },
      secondaryButton: {
        value: $r('app.string.mobile_goal_clear'),
        fontColor: Light.DANGER,
        action: (): void => {
          if (this.currentGoalEditor(request)) {
            this.submitSessionGoal('clear').catch((_err: Object) => {});
          }
        }
      }
    });
  }

  @Builder
  ConversationGoalBanner() {
    if ((this.snap.goalText.length > 0 && this.snap.goalPhase !== 'complete') || this.planEnabled()) {
      Row({ space: 8 }) {
        if (this.planEnabled()) {
          Row({ space: 5 }) {
            WebUiIcon({ glyph: WebUiGlyph.PLAN, iconSize: 15, color: Light.ACCENT, strokeWidth: 1.25 })
            Text(this.snap.planPending ? $r('app.string.mobile_plan_pending') : $r('app.string.chat_plan_on'))
              .fontSize(13)
              .fontColor(Light.ACCENT)
          }
          .height(34)
          .padding({ left: 12, right: 12 })
          .borderRadius(17)
          .backgroundColor(this.materialSupported ? Color.Transparent : Light.ACCENT_SOFT)
          .systemMaterial(tintedMaterial('thin', true, Light.GLASS_FILL, true, topControlLightColor(this.nativeDark)))
          .focusOnTouch(false)
          .onTouch((event: TouchEvent): void => { this.onComposerControlTouch(false, event); })
          .onClick(() => { this.onComposerChip('plan'); })
        }
        if (this.snap.goalText.length > 0 && this.snap.goalPhase !== 'complete') {
          Row({ space: 2 }) {
            Row({ space: 5 }) {
              WebUiIcon({ glyph: WebUiGlyph.GOAL, iconSize: 14, color: Light.TEXT, strokeWidth: 1.25 })
              Text(this.goalBarStateLabel())
                .fontSize(12)
                .fontWeight(500)
                .fontColor(Light.TEXT)
                .maxLines(1)
              if (this.goalHasRoundLimit()) {
                Text(this.goalProgressText())
                  .fontSize(11)
                  .fontWeight(500)
                  .fontColor(this.goalExhausted() ? Light.WARNING : Light.TEXT_SECONDARY)
                  .maxLines(1)
                  .height(18)
                  .padding({ left: 4, right: 4 })
                  .borderRadius(9)
                  .backgroundColor(this.materialSupported ? Light.ACCENT_SOFT_2 : Light.SURFACE_ALT)
                  .accessibilityText($r('app.string.mobile_goal_progress_aria',
                    this.snap.goalRoundsStarted, this.snap.goalMaxRounds))
              }
              Text(this.snap.goalText)
                .fontSize(13)
                .fontColor(Light.TEXT_SECONDARY)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .layoutWeight(1)
                .constraintSize({ minWidth: 0 })
              SymbolGlyph($r('sys.symbol.chevron_right'))
                .fontSize(10)
                .fontColor([Light.TEXT_SECONDARY])
            }
            .layoutWeight(1)
            .height(34)
            .padding({ left: 10, right: 2 })
            .focusOnTouch(false)
            .accessibilityGroup(true)
            .onClick(() => {
              this.armComposerFocusRestore(COMPOSER_FOCUS_CONVERSATION);
              this.openSessionGoalEditor();
            })
            Button({ type: ButtonType.Circle }) {
              WebUiIcon({
                glyph: this.canResumeGoal() ? WebUiGlyph.PLAY : WebUiGlyph.PAUSE,
                iconSize: 14,
                color: this.goalToggleEnabled()
                  ? (this.canResumeGoal() ? Light.ACCENT : Light.TEXT) : Light.TEXT_TERTIARY,
                strokeWidth: 1.25
              })
            }
            .width(30)
            .height(30)
            .padding(0)
            .backgroundColor(this.materialSupported ? Color.Transparent : Light.SURFACE_ALT)
            .systemMaterial(tintedMaterial('thin', true, Light.GLASS_FILL, true,
              topControlLightColor(this.nativeDark)))
            .borderRadius(15)
            .stateStyles({
              pressed: {
                .backgroundColor(Light.PRESS_BG)
              }
            })
            .focusOnTouch(false)
            .accessibilityText(this.goalToggleLabel())
            .accessibilityDescription(this.goalToggleHint())
            .enabled(this.goalToggleEnabled())
            .opacity(this.goalToggleEnabled() ? 1 : 0.4)
            .onTouch((event: TouchEvent): void => { this.onComposerControlTouch(false, event); })
            .onClick(() => { this.toggleGoalFromBar().catch((_err: Object) => {}); })
          }
          .layoutWeight(1)
          .height(34)
          .padding({ left: 0, right: 2 })
          .borderRadius(17)
          .backgroundColor(this.materialSupported ? Color.Transparent : Light.CARD_STRONG)
          .systemMaterial(tintedMaterial('regular', true, Light.GLASS_THICK, true,
            topControlLightColor(this.nativeDark)))
          .alignItems(VerticalAlign.Center)
        }
      }
      .width('100%')
      .height(44)
      .alignItems(VerticalAlign.Top)
      .padding({ left: 4, right: 4 })
    }
  }

  /** 收起/展开共用唯一语音输入按钮；听写中同一按钮变为显式停止按钮，发送按钮同步禁用。 */
  @Builder
  ConversationDictationButton() {
    Button({ type: ButtonType.Circle }) {
      if (this.dictationActive()) {
        SymbolGlyph($r('sys.symbol.square_fill'))
          .fontSize(15)
          .fontColor([Light.ACCENT])
      } else {
        SymbolGlyph($r('sys.symbol.mic'))
          .fontSize(22)
          .fontWeight(500)
          .fontColor([Light.TEXT])
      }
    }
    .width(38)
    .height(38)
    .stateStyles({
      normal: {
        .backgroundColor(Color.Transparent)
        .border({ width: 0.5, color: Color.Transparent })
      },
      pressed: {
        .backgroundColor(Light.GLASS_FILL)
        .border({ width: 0.5, color: Light.GLASS_BORDER })
      }
    })
    .enabled(this.dictationActive() || (!this.attachBusy && !this.sending && !this.connectBusy))
    .accessibilityText(this.dictationActive()
      ? $r('app.string.mobile_dictation_listening')
      : $r('app.string.mobile_dictation_start'))
    .focusOnTouch(false)
    .responseRegion({ x: -2, y: -3, width: 43, height: 44 })
    .clickEffect({ level: ClickEffectLevel.LIGHT, scale: PRESS_SCALE_SMALL })
    .onTouch((event: TouchEvent): void => { this.onComposerControlTouch(false, event); })
    .onClick(() => { this.toggleDictation(); })
  }

  @Builder
  ConversationAttachmentStrip() {
    Scroll() {
      Row({ space: 8 }) {
        ForEach(this.snap.attachments, (att: PendingAttachment) => {
          MobileAttachmentPreview({
            source: att.previewUri ?? '',
            attachmentName: att.name,
            attachmentMeta: this.attachmentMeta(att),
            isImage: att.mediaType.indexOf('image/') === 0,
            onRemove: (): void => {
              this.removeAttachment(att.receiptId);
            },
            onRemoveTouch: (event: TouchEvent): void => {
              this.onComposerControlTouch(false, event);
            }
          })
        }, (att: PendingAttachment) => att.receiptId)
      }
      .padding({ left: 6, right: 4 })
      .constraintSize({ minWidth: '100%' })
      .justifyContent(FlexAlign.Start)
    }
    .width('100%')
    .height(90)
    .scrollable(ScrollDirection.Horizontal)
    .fadingEdge(true, { fadingEdgeLength: LengthMetrics.vp(18) })
    .scrollBar(BarState.Off)
  }

  /** 首页输入卡语音按钮：同款空心麦克风与透明按压，听写中变为停止。 */
  @Builder
  HomeDictationButton() {
    Button({ type: ButtonType.Circle }) {
      if (this.homeDictationActive()) {
        SymbolGlyph($r('sys.symbol.square_fill'))
          .fontSize(15)
          .fontColor([Light.ACCENT])
      } else {
        SymbolGlyph($r('sys.symbol.mic'))
          .fontSize(22)
          .fontWeight(500)
          .fontColor([Light.TEXT])
      }
    }
    .width(38)
    .height(38)
    .backgroundColor(Color.Transparent)
    .border({ width: 1, color: Color.Transparent })
    .stateStyles({
      pressed: {
        .backgroundColor(Light.PRESS_BG)
        .border({ width: 1, color: Light.CONTROL_BORDER })
      }
    })
    .enabled(this.homeDictationActive() || (!this.homeAttachBusy && !this.sending && !this.connectBusy
      && this.composerHost === this.activeHostId))
    .accessibilityText(this.homeDictationActive()
      ? $r('app.string.mobile_dictation_listening')
      : $r('app.string.mobile_dictation_start'))
    .focusOnTouch(false)
    .responseRegion({ x: -2, y: -3, width: 43, height: 44 })
    .clickEffect({ level: ClickEffectLevel.LIGHT, scale: PRESS_SCALE_SMALL })
    .onTouch((event: TouchEvent) => { this.onHomeOtherTouch(event); })
    .onClick(() => { this.toggleHomeDictation(); })
  }

  /** 只把材质和操作交给 HDS 底栏，原生输入框独立于页签测量、显隐和键盘重排。 */
  @Builder
  ConversationBarSurface() {
    Column() {
      this.ConversationGoalBanner()
      Column({ space: 2 }) {
        if (this.snap.attachments.length > 0) {
          this.ConversationAttachmentStrip()
        }
        Row()
          .width('100%')
          .height(this.conversationEditorHeight())
          .hitTestBehavior(HitTestMode.None)
          .visibility(this.expandedComposer() ? Visibility.Visible : Visibility.None)
        Row({ space: 5 }) {
          if (this.snap.subagentParentId) {
            Button({ type: ButtonType.Circle }) {
              SymbolGlyph($r('sys.symbol.person')).fontSize(19).fontColor([Light.TEXT])
            }
            .width(38)
            .height(38)
            .backgroundColor(Color.Transparent)
            .accessibilityText($r('app.string.mobile_agent_parent'))
            .focusOnTouch(false)
            .onClick((): void => { this.returnToParent(); })
          } else {
          Button({ type: ButtonType.Circle }) {
            SymbolGlyph($r('sys.symbol.plus'))
              .fontSize(21)
              .fontWeight(500)
              .fontColor([Light.TEXT])
          }
          .width(38)
          .height(38)
          .stateStyles({
            normal: {
              .backgroundColor(Color.Transparent)
              .border({ width: 0.5, color: Color.Transparent })
            },
            pressed: {
              .backgroundColor(Light.GLASS_FILL)
              .border({ width: 0.5, color: Light.GLASS_BORDER })
            }
          })
          .focusOnTouch(false)
          .responseRegion({ x: -3, y: -3, width: 44, height: 44 })
          .accessibilityText($r('app.string.chat_tools'))
          .onTouch((event: TouchEvent): void => { this.onComposerControlTouch(false, event); })
          .onClick(() => { this.chatToolsVisible = true; })
          .bindPopup(this.chatToolsVisible, this.addMenuOptions(false))

          Button({ type: ButtonType.Circle }) {
            WebUiIcon({ glyph: this.currentPermissionGlyph(), iconSize: 19,
              color: this.currentPermissionGlyph() === WebUiGlyph.PERMISSION_FULL_ACCESS ? Light.WARNING : Light.TEXT,
              strokeWidth: 1.3 })
          }
          .width(38)
          .height(38)
          .stateStyles({
            normal: {
              .backgroundColor(Color.Transparent)
              .border({ width: 0.5, color: Color.Transparent })
            },
            pressed: {
              .backgroundColor(Light.GLASS_FILL)
              .border({ width: 0.5, color: Light.GLASS_BORDER })
            }
          })
          .focusOnTouch(false)
          .accessibilityText(this.permissionLabel())
          .responseRegion({ x: -2, y: -3, width: 43, height: 44 })
          .visibility(this.expandedComposer() ? Visibility.Visible : Visibility.None)
          .hitTestBehavior(this.expandedComposer() ? HitTestMode.Default : HitTestMode.None)
          .enabled(this.expandedComposer())
          .onTouch((event: TouchEvent): void => { this.onComposerControlTouch(false, event); })
          .onClick(() => { this.onComposerChip('permission'); })
          }
          Blank()
          Row({ space: 4 }) {
            Text(this.conversationModelLabel())
              .fontSize(13)
              .fontWeight(500)
              .fontColor(Light.TEXT)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .constraintSize({ maxWidth: Math.max(50, Math.min(210, this.shellWidth - 266)) })
            SymbolGlyph($r('sys.symbol.chevron_down'))
              .fontSize(10)
              .fontColor([Light.TEXT_SECONDARY])
          }
          .height(36)
          .accessibilityText(this.conversationModelLabel())
          .padding({ left: 10, right: 9 })
          .borderRadius(18)
          .stateStyles({
            normal: {
              .backgroundColor(Color.Transparent)
              .border({ width: 0.5, color: Color.Transparent })
            },
            pressed: {
              .backgroundColor(Light.GLASS_FILL)
              .border({ width: 0.5, color: Light.GLASS_BORDER })
            }
          })
          .focusOnTouch(false)
          .clickEffect({ level: ClickEffectLevel.LIGHT, scale: PRESS_SCALE_ROW })
          .enabled(this.expandedComposer() && this.snap.sessionModelSelectable)
          .visibility(this.expandedComposer() ? Visibility.Visible : Visibility.None)
          .hitTestBehavior(this.expandedComposer() ? HitTestMode.Default : HitTestMode.None)
          .onTouch((event: TouchEvent): void => { this.onComposerControlTouch(false, event); })
          .onClick(() => { this.onComposerChip('model'); })
          this.ConversationDictationButton()
          ConversationSendButton({
            composerExpanded: this.expandedComposer(),
            ready: (this.sessionHasText || this.snap.attachments.length > 0) && !this.dictationActive() && !this.sending && !this.attachBusy && !this.connectBusy && !this.sessionMissingAttachments,
            tint: this.systemAccentTint(),
            onControlTouch: (event: TouchEvent): void => { this.onComposerControlTouch(false, event); },
            submit: (): void => { this.sendDraft().catch((_err: Object) => {}); }
          })
        }
        .width('100%')
        .height(44)
        .alignItems(VerticalAlign.Center)
      }
      .width('100%')
      .height(this.conversationCardHeight())
      // 收起时仅一行 44vp：固定 top 6 + Start 与原先 top 0 + End 的落点一致，展开/收起不再切换布局属性。
      .padding({ left: 8, right: 8, top: 6, bottom: 6 })
      .justifyContent(FlexAlign.Start)
      .borderRadius(this.expandedComposer() ? 26 : 28)
      .backgroundColor(this.materialSupported ? Color.Transparent : Light.CARD_STRONG)
      .border({ width: this.materialSupported ? 0 : 0.5, color: Light.CARD_BORDER })
      .systemMaterial(tintedMaterial('regular', false, this.nativeDark ? '#9E29292C' : '#B5FFFFFF', true,
        topControlLightColor(this.nativeDark)))
    }
    .width('100%')
    .height('100%')
    .padding({ left: 12, right: 12, top: COMPOSER_SHADOW_TOP_ROOM, bottom: 8 + this.conversationBottomInset() })
    .justifyContent(FlexAlign.End)
  }

  @Builder
  ArchivedComposerNotice() {
    Column() {
      Column({ space: 10 }) {
        Row({ space: 10 }) {
          SymbolGlyph($r('sys.symbol.archivebox'))
            .fontSize(18)
            .fontColor([Light.TEXT_SECONDARY])
          Column({ space: 2 }) {
            Text($r('app.string.mobile_archive_readonly_title'))
              .fontSize(14)
              .fontWeight(600)
              .fontColor(Light.TEXT)
              .width('100%')
            Text($r('app.string.mobile_archive_readonly_hint'))
              .fontSize(13)
              .lineHeight(19)
              .fontColor(Light.TEXT_SECONDARY)
              .width('100%')
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start)
        }
        .width('100%')
        .alignItems(VerticalAlign.Top)
        if (this.archiveRestoreErrorText().length > 0) {
          Text(this.archiveRestoreErrorText())
            .fontSize(12)
            .fontColor(Light.DANGER)
            .width('100%')
        }
        Button() {
          Text(this.archiveRestoreBusyCurrent()
            ? $r('app.string.mobile_archive_restoring')
            : (this.archiveRestoreErrorText().length > 0
              ? $r('app.string.mobile_archive_restore_retry') : $r('app.string.mobile_archive_restore_action')))
            .fontSize(15)
            .fontWeight(600)
            .fontColor(Color.White)
        }
        .width('100%')
        .height(46)
        .padding({ left: 16, right: 16 })
        .backgroundColor(this.materialSupported ? accentTint() : Light.ACCENT)
        .systemMaterial(actionButtonMaterial(accentTint()))
        .enabled(!this.archiveRestoreBusyCurrent() && !this.connectBusy)
        .focusOnTouch(false)
        .onClick((): void => { this.restoreArchivedCurrent().catch((_err: Object): void => {}); })
      }
      .width('100%')
      .padding(14)
      .borderRadius(26)
      .backgroundColor(this.materialSupported ? Color.Transparent : Light.CARD_STRONG)
      .border({ width: this.materialSupported ? 0 : 0.5, color: Light.CARD_BORDER })
      .systemMaterial(tintedMaterial('regular', false,
        this.nativeDark ? '#9E29292C' : '#B5FFFFFF', true, topControlLightColor(this.nativeDark)))
    }
    .width('100%')
    .padding({ left: 12, right: 12, bottom: 8 + this.conversationBottomInset() })
  }

  @Builder
  ArchivedSubagentNotice() {
    Column() {
      Column({ space: 10 }) {
        Column({ space: 2 }) {
          Text($r('app.string.mobile_archive_parent_title'))
            .fontSize(14)
            .fontWeight(600)
            .fontColor(Light.TEXT)
            .width('100%')
          Text($r('app.string.mobile_archive_parent_blocked'))
            .fontSize(13)
            .lineHeight(19)
            .fontColor(Light.TEXT_SECONDARY)
            .width('100%')
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
        Button() {
          Text($r('app.string.mobile_agent_parent'))
            .fontSize(15)
            .fontWeight(600)
            .fontColor(Color.White)
        }
        .width('100%')
        .height(46)
        .padding({ left: 16, right: 16 })
        .backgroundColor(this.materialSupported ? accentTint() : Light.ACCENT)
        .systemMaterial(actionButtonMaterial(accentTint()))
        .focusOnTouch(false)
        .onClick((): void => { this.returnToParent(); })
      }
      .width('100%')
      .padding(14)
      .borderRadius(26)
      .backgroundColor(this.materialSupported ? Color.Transparent : Light.CARD_STRONG)
      .border({ width: this.materialSupported ? 0 : 0.5, color: Light.CARD_BORDER })
      .systemMaterial(tintedMaterial('regular', false,
        this.nativeDark ? '#9E29292C' : '#B5FFFFFF', true, topControlLightColor(this.nativeDark)))
    }
    .width('100%')
    .padding({ left: 12, right: 12, bottom: 8 + this.conversationBottomInset() })
  }

  @Builder
  ConversationComposer() {
    Stack({ alignContent: Alignment.TopStart }) {
      HdsTabs() {
        TabContent() {
        }
        .tabBar(this.ConversationBarSurface())
      }
      .width('100%')
      .height(this.conversationBarHeight())
      .vertical(false)
      .scrollable(false)
      .barPosition(BarPosition.End)
      .barHeight(this.conversationBarHeight())
      .barBackgroundColor(Color.Transparent)
      .barBackgroundBlurStyle(BlurStyle.NONE)
      .focusOnTouch(false)

      TextArea({ text: this.editorText(this.editorRevision), placeholder: '给 DSH 发消息…',
        controller: this.conversationEditorController })
        .id(COMPOSER_INPUT_ID_CONVERSATION)
        .enableKeyboardOnFocus(true)
        .stopBackPress(true)
        .enterKeyType(EnterKeyType.NEW_LINE)
        .onFocus((): void => {
          this.conversationComposerFocused = true;
        })
        .onBlur((): void => {
          this.conversationComposerFocused = false;
          this.clearSuggestions();
          this.scheduleConversationEditorMeasure();
        })
        .onTextSelectionChange((this.composerSelectionSink(this.sessionInput, this.editorRevision)))
        .onAppear((): void => { this.onConversationEditorAppear(); })
        .onChange((text: string): void => { this.editSessionInput(text); })
        .accessibilityText('消息输入框')
        .fontSize(16)
        .lineHeight(COMPOSER_EDITOR_LINE_HEIGHT)
        .fontColor(Light.TEXT)
        .placeholderColor(Light.TEXT_TERTIARY)
        .backgroundColor(Color.Transparent)
        .borderRadius(0)
        .padding({ left: 3, right: 3, top: COMPOSER_EDITOR_VERTICAL_PADDING, bottom: COMPOSER_EDITOR_VERTICAL_PADDING })
        .width(this.expandedComposer() ? 'calc(100% - 52vp)' : 'calc(100% - 128vp)')
        .height(this.conversationEditorHeight())
        .position({ x: this.expandedComposer() ? 26 : 64,
          y: COMPOSER_SHADOW_TOP_ROOM + this.goalStripHeight() + 6 + this.conversationAttachmentStripExtra() })
        .onAreaChange((oldArea: Area, newArea: Area): void => {
          const oldWidth: number = Number(oldArea.width);
          const newWidth: number = Number(newArea.width);
          if (!(oldWidth > 0) || Math.abs(newWidth - oldWidth) > 0.5) {
            this.scheduleConversationEditorMeasure();
          }
        })
    }
    .width('100%')
    .height(this.conversationBarHeight())
  }

  @Builder
  ConversationRowItem(row: ConversationRow) {
    if (row.entry !== undefined) {
      this.ConversationEntryRow(row.entry);
    }
  }

  private retryInputClear(): boolean {
    return !this.sending && !this.attachBusy && !this.connectBusy && !this.dictationActive()
      && !this.dictationPermissionBusy && !this.sessionInput.text.trim() && !this.chosenCommands.has(this.sessionInput)
      && this.snap.attachments.length === 0 && this.snap.queued.length === 0 && this.pendingForSelected().length === 0;
  }

  private async retryFailure(session: string, seq: number, generation: number): Promise<void> {
    if (!this.detailOpen || !session || session !== this.composerSession || session !== this.snap.selectedSessionId ||
      seq < 0 || seq !== this.snap.retryFailureSeq || generation !== this.connectGeneration ||
      this.composerHost !== this.activeHostId || !this.retryInputClear() ||
      (this.snap.archivedSessionIds ?? []).includes(session) ||
      (this.hub.snapshot().archivedSessionIds ?? []).includes(session) ||
      (this.snap.archivedSessionIds ?? []).includes(this.snap.subagentParentId ?? '') ||
      (this.hub.snapshot().archivedSessionIds ?? []).includes(this.hub.snapshot().subagentParentId ?? '')) {
      return;
    }
    this.sending = true;
    try {
      const accepted: boolean = await this.hub.retryGeneration(session, seq, true);
      if (this.detailOpen && generation === this.connectGeneration && session === this.composerSession && !accepted) {
        this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_retry_unconfirmed') });
      }
    } finally {
      this.sending = false;
    }
  }

  @Builder
  RetryGenerationButton(session: string, seq: number, generation: number) {
    Button($r('app.string.mobile_retry_generation'))
      .height(44)
      .fontSize(14)
      .fontColor(Light.ACCENT)
      .backgroundColor(this.materialSupported ? Color.Transparent : Light.ACCENT_SOFT)
      .systemMaterial(tintedMaterial('regular', true, Light.GLASS_FILL, true, topControlLightColor(this.nativeDark)))
      .focusOnTouch(false)
      .onClick((): void => { this.retryFailure(session, seq, generation).catch((_err: Object) => {}); })
  }

  @Builder
  ConversationDestination(_name: string, _params: Object) {
    HdsNavDestination() {
      this.ConversationView()
    }
    .titleMode(HdsNavDestinationTitleMode.MINI)
    .bindToScrollable([this.detailScroller])
    .titleBar({
      content: this.detailTitleBarContent(),
      style: {
        scrollEffectOpts: {
          enableScrollEffect: true,
          scrollEffectType: ScrollEffectType.IMMERSIVE_GRADIENT_BLUR,
          blurEffectiveStartOffset: LengthMetrics.vp(0),
          blurEffectiveEndOffset: LengthMetrics.vp(56)
        },
        blurStrategy: BlurStrategy.ENABLE,
        thermoCtrl: true,
        // 底部对齐和待答卡增高时，列表可能已经穿过标题栏，而首次滚动尚未发生。
        originalStyle: {
          backgroundStyle: {
            backgroundColor: this.nativeDark ? '#66080A10' : '#80FFFFFF',
            maskExtraHeight: 0,
            blurRadius: 52
          }
        },
        scrollEffectStyle: {
          backgroundStyle: {
            backgroundColor: this.nativeDark ? '#99080A10' : '#ADFFFFFF',
            maskExtraHeight: 0,
            blurRadius: 76
          }
        },
        systemMaterialEffect: {
          materialType: hdsMaterial.MaterialType.IMMERSIVE,
          materialLevel: hdsMaterial.MaterialLevel.ADAPTIVE
        }
      }
    })
    .systemTransition(NavigationSystemTransitionType.DEFAULT)
    .onShown((): void => {
      this.onNeedLightChrome();
      this.jobDetailMounted = true;
      this.syncBackgroundJobs();
    })
    .onBackPressed((): boolean => {
      this.onShellBackTick();
      return true;
    })
    .onWillDisappear((): void => {
      this.jobDetailMounted = false;
      this.hub.unwatchBackgroundJobs();
      if (this.detailOpen && this.hdsStack.size() === 0) {
        this.closeDetail();
      }
    })
  }

  @Builder
  TurnChip(icon: Resource, tint: string, name: string) {
    Row({ space: 6 }) {
      SymbolGlyph(icon).fontSize(15).fontColor([tint])
      Text(name === 'backgroundJobs' ? jobCountLabel(this.snap.jobs) : name === 'turnTodos'
        ? localized(getContext(this), $r('app.string.mobile_task_title')) + '  ' + todoSummary(this.snap.todos)
        : localized(getContext(this), $r('app.string.mobile_queue_title')) + '  ' + this.snap.queued.length
          + '  ' + (this.snap.queued[0]?.text ?? ''))
        .fontSize(13)
        .fontColor(Light.TEXT)
        .fontWeight(FontWeight.Medium)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1)
      SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(10).fontColor([Light.TEXT_TERTIARY])
    }
    .height(40)
    .layoutWeight(1)
    .padding({ left: 13, right: 12 })
    .borderRadius(20)
    .backgroundColor(this.materialSupported ? Color.Transparent : Light.CARD_STRONG)
    .systemMaterial(tintedMaterial('regular', true, Light.GLASS_THICK, true, topControlLightColor(this.nativeDark)))
    .accessibilityGroup(true)
    .focusOnTouch(false)
    .stateStyles({ pressed: { .opacity(0.7) } })
    .onClick((): void => { this.openTurnPanel(name); })
  }

  @Builder
  ConversationView() {
    Stack({ alignContent: Alignment.TopStart }) {
      // 独立不透明底色，避免转场透出上一页。
      Stack({ alignContent: Alignment.TopStart }) {
      if (this.snap.historyLoading === true && this.snap.trajectory.length === 0 && this.pendingForSelected().length === 0) {
        LoadingProgress()
          .width(26)
          .height(26)
          .color(Light.TEXT_TERTIARY)
          .position({ x: '50%', y: '45%' })
          .markAnchor({ x: '50%', y: '50%' })
      } else if (this.snap.trajectory.length === 0 && this.pendingForSelected().length === 0) {
        Column({ space: 12 }) {
          Stack({ alignContent: Alignment.Center }) {
            SymbolGlyph($r('sys.symbol.doc_text'))
              .fontSize(28)
              .fontColor([Light.ACCENT])
          }
          .width(64)
          .height(64)
          .borderRadius(RADIUS_CARD)
          .backgroundColor(Light.ACCENT_SOFT)
          Text('这个会话还没有消息')
            .fontSize(16)
            .fontWeight(600)
            .fontColor(Light.TEXT)
          Text('在下方输入任务开始对话。')
            .fontSize(12)
            .fontColor(Light.TEXT_SECONDARY)
        }
        .width('100%')
        .height('100%')
        .padding({ bottom: this.detailComposerContentHeight() })
        .justifyContent(FlexAlign.Center)
        .alignItems(HorizontalAlign.Center)
      } else {
        List({ space: 14, scroller: this.detailScroller, initialIndex: this.conversationRowSource.totalCount() }) {
          LazyForEach(this.conversationRowSource, (row: ConversationRow) => {
            ListItem() {
              this.ConversationRowItem(row)
            }
            .borderRadius(15)
            .backgroundColor(this.locatedEntryId && this.locatedEntryId === row.entry?.id ? Light.ACCENT_SOFT : Color.Transparent)
          }, (row: ConversationRow) => row.key)
          // 底部输入浮层占位：用尾部留白项撑起滚动空间，避免 List padding 裁掉输入卡下方内容
          ListItem() {
            Column() {
              MobileLiveAssistant({
                hub: this.hub,
                sessionId: this.snap.selectedSessionId,
                hostKey: `${this.activeHostId}:${this.connectGeneration}`,
                visible: this.active && this.appForegroundActive && this.detailOpen,
                bodyFamily: this.chatTextFamily,
                codeFamily: this.chatCodeFamily,
                bodySize: this.chatBodyFontSize,
                codeSize: this.chatCodeFontSize,
                workspace: this.messageWorkspace,
                durableBody: this.liveDurableTailBody(),
                durableReasoning: this.liveDurableTailReasoning(),
                onGrow: this.liveAssistantGrow
              })
              Column()
                .width('100%')
                .height(this.detailComposerContentHeight() + 12)
            }
            .width('100%')
          }
        }
        .width('100%')
        // 将原生顶部渐隐移出可见区域，并保持原有起点和滚动范围。
        .height(`calc(100% + ${this.conversationTopExtension()}vp)`)
        .offset({ x: 0, y: -this.conversationTopExtension() })
        // 顶部始终由原有 HDS 标题栏处理；目标与计划纳入底部浮层的实测高度。
        .padding({ left: 16, right: 16 })
        .contentStartOffset(68 + this.conversationTopExtension())
        .cachedCount(4)
        .maintainVisibleContentPosition(true)
        .fadingEdge(true, { fadingEdgeLength: LengthMetrics.vp(this.conversationFadeLength()) })
        .scrollBar(BarState.Auto)
        .stackFromEnd(this.detailStackFromEnd)
        .onTouch((event: TouchEvent): void => {
          if (event.type === TouchType.Down) {
            this.jumpAnchorId = '';
            this.historyTouch = true;
            this.historyMotion++;
          } else if (event.type === TouchType.Up || event.type === TouchType.Cancel) {
            this.historyTouch = false;
          }
        })
        .onAreaChange((oldArea: Area, newArea: Area) => {
          this.detailListViewport = Number(newArea.height);
          // RESIZE 会先缩短列表再通知键盘高度；仅手动滚动可以解除贴底。
          if (this.detailAtBottom && !this.detailScrolling && Number(oldArea.height) > 0 && Number(oldArea.height) !== Number(newArea.height)) {
            this.scrollConversationToBottom();
          }
        })
        .onReachStart((): void => {
          if (this.historyGesture) {
            this.historyReachedStart = true;
          }
        })
        .onScrollStop(() => {
          this.detailScrolling = false;
          if (this.detailListViewport > 0) {
            try {
              const tailIndex: number = this.conversationRowSource.totalCount();
              const rect: RectResult = this.detailScroller.getItemRect(tailIndex);
              if (rect.height > 0) {
                this.detailAtBottom = rect.y + rect.height <= this.detailListViewport + 2;
              }
            } catch (err) { /* 列表未完成布局时保留索引判定 */ }
          }
          if (this.historyGesture && this.historyReachedStart && this.snap.historyHasMore) {
            this.requestOlder(false).catch((_err: Object) => {});
          }
          this.historyGesture = false;
          this.historyReachedStart = false;
          const anchorEnd: boolean = this.detailAtBottom && this.detailHasOverflow === true;
          if (this.detailStackFromEnd !== anchorEnd) {
            this.detailStackFromEnd = anchorEnd;
          }
        })
        .onScrollStart(() => {
          this.historyGesture = this.historyTouch;
          this.historyReachedStart = false;
          this.detailScrolling = true;
          this.detailStackFromEnd = false;
          this.detailScrollFrame = undefined;
        })
        .onScrollIndex((_start: number, end: number, _center: number) => {
          this.detailFirstVisible = Math.max(0, _start);
          const total: number = this.conversationRowSource.totalCount();
          // 末尾还有一项输入浮层留白占位（下标为 total）
          const atBottom: boolean = total <= 0 || end >= total;
          let tailAtBottom: boolean = atBottom;
          if (tailAtBottom && this.detailListViewport > 0) {
            try {
              const rect: RectResult = this.detailScroller.getItemRect(total);
              if (rect.height > 0) {
                tailAtBottom = rect.y + rect.height <= this.detailListViewport + 2;
              }
            } catch (err) { /* 布局未完成时沿用索引判定 */ }
          }
          if (tailAtBottom !== this.detailAtBottom && (tailAtBottom || this.detailScrolling)) {
            this.detailAtBottom = tailAtBottom;
          }
          if (tailAtBottom && this.detailHasNew) {
            this.detailHasNew = false;
          }
          // 以键盘收起时的视口为准，避免只有键盘展开时才超过一屏的短会话被永久推到底部。
          if (!this.imeLayoutOpen()) {
            let overflow: boolean = _start > 0 || end < total;
            if (!overflow && total > 0) {
              try {
                overflow = this.detailScroller.currentOffset().yOffset > 0.5;
              } catch (err) { /* 列表切换时保留默认顶部布局 */ }
            }
            this.detailHasOverflow = overflow;
          }
          if (tailAtBottom && !this.detailScrolling && this.detailStackFromEnd !== this.detailHasOverflow) {
            this.detailStackFromEnd = this.detailHasOverflow;
          }
        })

      }

      }
      .width('100%')
      .height('100%')
      .clip(true)

      ConversationSuggestionOverlay({
        bridge: this.suggestionBridge,
        lift: this.conversationSuggestionLift(),
        onPick: (item: MobileSuggestion): void => { this.pickSuggestion(item); },
        onClose: (): void => { this.onSuggestionClose(); }
      })

      // 底部输入浮层：覆盖在列表上方，让消息内容延伸到输入卡下方
      Column() {
        Column({ space: 8 }) {
      if (this.snap.olderLoading) {
        Text($r('app.string.mobile_older_loading'))
          .fontSize(13)
          .fontColor(Light.TEXT_SECONDARY)
          .padding({ left: 12, right: 12, top: 6, bottom: 6 })
          .borderRadius(16)
          .backgroundColor(Light.CARD_STRONG)
      }
      if (this.snap.retryFailureSeq >= 0 && this.retryInputClear()) {
        this.RetryGenerationButton(this.snap.selectedSessionId, this.snap.retryFailureSeq, this.connectGeneration)
      }
      if (this.detailHasNew) {
        Row({ space: 5 }) {
          SymbolGlyph($r('sys.symbol.chevron_down'))
            .fontSize(12)
            .fontColor([Light.ACCENT])
          Text('有新内容，回到底部')
            .fontSize(12)
            .fontWeight(600)
            .fontColor(Light.ACCENT)
        }
        .constraintSize({ minHeight: 44 })
        .padding({ left: 14, right: 14 })
        .borderRadius(RADIUS_TILE)
        .backgroundColor(Light.ACCENT_SOFT)
        .border({ width: 0.5, color: Light.BORDER })
        .clickEffect({ level: ClickEffectLevel.LIGHT, scale: PRESS_SCALE_ROW })
        .transition(TransitionEffect.OPACITY.animation({ duration: 200, curve: Curve.EaseOut })
          .combine(TransitionEffect.translate({ y: 8 }).animation({ duration: 200, curve: Curve.EaseOut })))
        .onClick(() => {
          this.scrollConversationToBottomNow();
        })
      }

      // 状态条随输入框一起避让键盘。
      Column({ space: 8 }) {
        if (this.sessionMissingAttachments && !this.snap.subagentReadOnly && this.archiveBlockStateFor(this.snap) === 0) {
          this.MissingDraftAttachments(this.sessionInput)
        }
        if (this.notice.length > 0 || this.snap.queued.length > 0 || this.snap.todos.length > 0 || liveJobCount(this.snap.jobs) > 0) {
          Column({ space: 8 }) {
            if (this.notice.length > 0) {
              this.StatusHint()
            }
            if (this.snap.todos.length > 0 || this.snap.queued.length > 0 || liveJobCount(this.snap.jobs) > 0) {
              Row({ space: 8 }) {
                if (liveJobCount(this.snap.jobs) > 0) {
                  this.TurnChip($r('sys.symbol.clock'), Light.SUCCESS, 'backgroundJobs')
                }
                if (this.snap.todos.length > 0) {
                  this.TurnChip($r('sys.symbol.list_bullet'), Light.ACCENT, 'turnTodos')
                }
                if (this.snap.queued.length > 0) {
                  this.TurnChip($r('sys.symbol.clock'), Light.WARNING, 'turnQueue')
                }
              }
              .width('100%')
            }
          }
          .width('100%')
          .padding({ left: 12, right: 12 })
        }
        if (this.snap.subagentReadOnly) {
          Button($r('app.string.mobile_agent_back'))
            .fontSize(14)
            .fontColor(Light.TEXT)
            .height(50)
            .padding({ left: 19, right: 19 })
            .backgroundColor(this.materialSupported ? Color.Transparent : Light.CARD_STRONG)
            .systemMaterial(tintedMaterial('regular', true, Light.GLASS_THICK, true, topControlLightColor(this.nativeDark)))
            .margin({ bottom: this.conversationBottomInset() })
            .onClick((): void => { this.returnToParent(); })
        } else if (this.archiveBlockStateFor(this.snap) === 2) {
          this.ArchivedSubagentNotice()
        } else if (this.archiveBlockStateFor(this.snap) === 1) {
          this.ArchivedComposerNotice()
        } else {
          this.ConversationComposer()
        }
      }
      .width('100%')
      .padding({ left: 0, right: 0, top: 6, bottom: 0 })
      }
      .width('100%')
      .onAreaChange((_oldArea: Area, newArea: Area) => {
        const next: number = Number(newArea.height);
        if (next > 0) {
          const before: number = this.detailComposerContentHeight();
          const current: number = this.detailComposerHeight > 0
            ? Math.max(0, this.detailComposerHeight - COMPOSER_SHADOW_TOP_ROOM)
            : before;
          const measured: number = Math.max(0, next - COMPOSER_SHADOW_TOP_ROOM);
          // 实测高度与当前生效占位一致时不再写状态，避免首帧后多一次整页重绘。
          if (Math.abs(measured - current) > 0.5) {
            this.detailComposerHeight = next;
          }
          // 输入卡已按附件或目标条算出新高度时，测量值与占位相等，仍需跟随真实的高度变化。
          const previousHeight: number = Number(_oldArea.height);
          const resized: boolean = previousHeight > 0 && Math.abs(previousHeight - next) > 0.5;
          if (this.detailAtBottom && !this.detailScrolling
            && (resized || Math.abs(before - this.detailComposerContentHeight()) > 0.5)) {
            this.scrollConversationToBottom();
          }
        }
      })
    }
    .width('100%')
    .height('100%')
    .justifyContent(FlexAlign.End)
    .alignItems(HorizontalAlign.Center)
    .hitTestBehavior(HitTestMode.Transparent)
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.nativeDark ? '#101010' : '#FFFFFF')
  }

  /** 朗读文本预处理：剥离 Markdown 标记与代码块，避免读出符号。 */
  private stopReadAloud(): void {
    if (this.readTimer >= 0) {
      clearTimeout(this.readTimer);
      this.readTimer = -1;
    }
    this.readingEntryId = '';
    try {
      this.readAloud.stop();
    } catch (e) { /* 尚未初始化 */ }
  }

  private toggleReadAloud(entry: ConversationEntry): void {
    if (this.readingEntryId === entry.id) {
      this.stopReadAloud();
      return;
    }
    this.stopReadAloud();
    const clean: string = speechText(this.visibleReply(entry));
    if (clean.length === 0) {
      this.notice = '这条回答没有可朗读的文本';
      return;
    }
    try {
      const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext;
      if (ctx === undefined || ctx === null) {
        this.notice = '当前环境不支持语音播报';
        return;
      }
      const outcome: string = this.readAloud.start(ctx, clean);
      if (outcome === 'unavailable' || outcome === 'empty') {
        this.notice = '当前设备不支持语音播报';
        return;
      }
      this.readingEntryId = entry.id;
      const estimate: number = Math.min(300000, Math.max(4000, clean.length * 190));
      this.readTimer = setTimeout((): void => {
        this.readingEntryId = '';
        this.readTimer = -1;
      }, estimate);
    } catch (e) {
      this.notice = '语音播报启动失败';
    }
  }

  private shareAssistantText(entry: ConversationEntry): void {
    const text: string = this.visibleReply(entry).trim();
    if (text.length === 0) {
      return;
    }
    try {
      const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext;
      if (ctx === undefined || ctx === null) {
        this.notice = '无法打开系统分享面板';
        return;
      }
      const title: string = this.snap.selectedTitle.length > 0 ? this.snap.selectedTitle : 'DSHM 回答';
      shareText(ctx, { content: text, title: title }).then((ok: boolean): void => {
        if (!ok) {
          this.notice = '未能打开系统分享面板';
        }
      }).catch((_err: Object): void => {
        this.notice = '分享失败';
      });
    } catch (e) {
      this.notice = '分享失败';
    }
  }

  // ───────────────────────── 任务中心 ───────────���─────────────

  private ensureDerived(): void {
    if (this.derivedReady) {
      return;
    }
    const running: SessionListItem[] = [];
    const mainRunning: SessionListItem[] = [];
    let hasSelected: boolean = false;
    for (let i = 0; i < this.snap.sessions.length; i++) {
      const item: SessionListItem = this.snap.sessions[i];
      if (!item.running) {
        continue;
      }
      running.push(item);
      if (!isSubagentSession(item)) {
        mainRunning.push(item);
        if (item.id === this.snap.selectedSessionId) {
          hasSelected = true;
        }
      }
    }
    if (!hasSelected && this.snap.running && this.snap.selectedSessionId.length > 0) {
      for (let i = 0; i < this.snap.sessions.length; i++) {
        const item: SessionListItem = this.snap.sessions[i];
        if (item.id === this.snap.selectedSessionId && !isSubagentSession(item)) {
          mainRunning.unshift(item);
          break;
        }
      }
    }
    let selectedHasCatalog: boolean = false;
    for (let i = 0; i < mainRunning.length; i++) {
      const parent: SessionListItem = mainRunning[i];
      if (parent.id === this.snap.selectedSessionId && parent.subagentCatalog.length > 0) {
        selectedHasCatalog = true;
        break;
      }
    }
    const roster: SubagentRosterResult = buildSubagentRoster(mainRunning, this.snap.sessions, Date.now());
    const subTrajectory: TrajectoryItem[] = [];
    if (this.snap.running && !selectedHasCatalog) {
      for (let i = 0; i < this.snap.trajectory.length; i++) {
        const item: TrajectoryItem = this.snap.trajectory[i];
        if (item.kind === TrajectoryKind.SUBAGENT && !item.internal) {
          subTrajectory.push(item);
        }
      }
    }
    this.derivedRunningSessions = running;
    this.derivedMainRunning = mainRunning;
    this.derivedSubagentRoster = roster.rows;
    this.derivedSubagentRunningCount = roster.runningCount;
    this.derivedSubagentHistoryCount = roster.historyCount;
    this.derivedSubagentTrajectory = subTrajectory;
    this.derivedReady = true;
  }

  private runningSessions(): SessionListItem[] {
    this.ensureDerived();
    return this.derivedRunningSessions;
  }

  private mainRunningSessions(): SessionListItem[] {
    this.ensureDerived();
    return this.derivedMainRunning;
  }

  private subagentRoster(): SubagentRosterRow[] {
    this.ensureDerived();
    return this.derivedSubagentRoster;
  }

  private subagentTrajectoryItems(): TrajectoryItem[] {
    this.ensureDerived();
    return this.derivedSubagentTrajectory;
  }

  /** 任务页“活跃子智能体”指标：只在运行的子智能体与轨迹条目计入 */
  private activeSubagentCount(): number {
    this.ensureDerived();
    return this.derivedSubagentRunningCount + this.subagentTrajectoryItems().length;
  }

  /** 任务页子智能体分区展示的总行数（含目录里已完成/空闲的历史委派） */
  private subagentRowCount(): number {
    return this.subagentRoster().length + this.subagentTrajectoryItems().length;
  }

  /** 历史委派（已完成或空闲）行数 */
  private subagentHistoryCount(): number {
    this.ensureDerived();
    return this.derivedSubagentHistoryCount;
  }

  private openSubagentParentById(parentId: string): void {
    if (parentId.length === 0) {
      return;
    }
    for (let i = 0; i < this.snap.sessions.length; i++) {
      const parent: SessionListItem = this.snap.sessions[i];
      if (parent.id === parentId) {
        this.openSession(parent, true);
        return;
      }
    }
  }

  /** 任务页分区标题：直接读 @State 计数，保证运行中数量变化时刷新。 */
  @Builder
  TaskSectionHeader(kind: string) {
    Row({ space: 8 }) {
      Text(kind === 'run' ? '运行中的会话' : '子智能体')
        .fontSize(13)
        .fontWeight(600)
        .letterSpacing(0.6)
        .fontColor(Light.TEXT_SECONDARY)
        .layoutWeight(1)
      Text(kind === 'run' ? `${this.taskRunningCount}`
        : (this.taskHistoryCount > 0
          ? `活跃 ${this.taskActiveSubagentCount} · 历史 ${this.taskHistoryCount}`
          : `${this.taskActiveSubagentCount}`))
        .fontSize(12)
        .fontWeight(500)
        .fontColor(Light.TEXT_SECONDARY)
    }
    .width('100%')
    .alignItems(VerticalAlign.Center)
  }

  /** 任务页：无会话时只展示空态图标与描述；有任务时展示分区计数与关键行信息。 */
  @Builder
  TasksTab() {
    Stack({ alignContent: Alignment.TopStart }) {
    if (this.taskRunningCount === 0 && this.taskSubagentRowCount === 0) {
      Column({ space: 14 }) {
        SymbolGlyph($r('sys.symbol.doc_text'))
          .fontSize(72)
          .fontColor([Light.TEXT_TERTIARY])
        Text('无运行中会话、子智能体')
          .fontSize(14)
          .fontColor(Light.TEXT_SECONDARY)
      }
      .width('100%')
      .height('100%')
      .padding({ left: 24, right: 24, bottom: 96 })
      .alignItems(HorizontalAlign.Center)
      .justifyContent(FlexAlign.Center)
    } else {
    List({ scroller: this.tasksScroller }) {
      if (this.notice.length > 0) {
        ListItem() {
          Column() {
            this.StatusHint()
          }
          .width('100%')
          .padding({ bottom: 14 })
        }
      }
        ListItem() {
          Column() {
            this.TaskSectionHeader('run')
          }
          .width('100%')
          .padding({ bottom: 14 })
        }
        if (this.taskRunningCount === 0) {
          ListItem() {
            Text('暂无运行中的会话')
              .fontSize(12)
              .fontColor(Light.TEXT_SECONDARY)
              .width('100%')
              .padding({ left: 4, bottom: 14 })
          }
        } else {
          LazyForEach(this.taskRunSource, (row: TaskRow) => {
            ListItem() {
              Column() {
                this.TaskSessionRow(row, 'run')
              }
              .width('100%')
              .padding({ bottom: row.gapAfter })
            }
          }, (row: TaskRow) => row.key)
        }
        ListItem() {
          Column() {
            this.TaskSectionHeader('sub')
          }
          .width('100%')
          .padding({ bottom: 14 })
        }
        if (this.taskSubagentRowCount === 0) {
          ListItem() {
            Text('暂无活跃的子智能体')
              .fontSize(12)
              .fontColor(Light.TEXT_SECONDARY)
              .width('100%')
              .padding({ left: 4, bottom: 14 })
          }
        } else {
          if (this.taskSubagentListCount > 0) {
            LazyForEach(this.taskSubSource, (row: TaskRow) => {
              ListItem() {
                Column() {
                  this.TaskSessionRow(row, 'sub')
                }
                .width('100%')
                .padding({ bottom: row.gapAfter })
              }
            }, (row: TaskRow) => row.key)
          }
          if (this.taskTrajectoryCount > 0) {
            ListItem() {
              Column() {
                Row({ space: 6 }) {
                  Text('当前会话')
                    .fontSize(12)
                    .fontWeight(500)
                    .fontColor(Light.TEXT_SECONDARY)
                  Blank()
                  Text('运行中')
                    .fontSize(12)
                    .fontColor(Light.SUCCESS)
                }
                .width('100%')
                .padding({ left: 4, right: 4 })
                .alignItems(VerticalAlign.Center)
              }
              .width('100%')
              .padding({ bottom: 8 })
            }
            LazyForEach(this.taskTrajSource, (row: TaskRow) => {
              ListItem() {
                Column() {
                  this.TaskTrajectoryRow(row)
                }
                .width('100%')
                .padding({ bottom: row.gapAfter })
              }
            }, (row: TaskRow) => row.key)
          }
        }
      }
    .width('100%')
    .height('100%')
    .padding({ left: 16, right: 16 })
    .contentStartOffset(16)
    .contentEndOffset(110)
    .fadingEdge(true, { fadingEdgeLength: LengthMetrics.vp(28) })
    .scrollBar(BarState.Off)
    .cachedCount(4)
    .onDidScroll((_offset: number, _state: ScrollState): void => {
      const scrolled: boolean = this.tasksScroller.currentOffset().yOffset > 6;
      if (scrolled !== this.tasksScrolled) {
        this.tasksScrolled = scrolled;
      }
    })
    if (this.tasksScrolled) {
      this.TopGlassOverlay()
    }
    }
    }
    .width('100%')
    .height('100%')
    .onAppear(() => {
      this.hub.refreshSessions().catch((_err: Object): void => {});
    })
  }

  /** 任务会话行：运行中的会话（run）或子智能体会话（sub），首尾行拼接为同一张卡片。 */
  @Builder
  TaskSessionRow(row: TaskRow, variant: string) {
    Column() {
      PressSurface({
        radius: 20,
        baseColor: '#00000000',
        weight: 0,
        onTap: () => {
          if (variant === 'run') {
            const item: SessionListItem | undefined = row.session;
            if (item !== undefined) {
              this.openSession(item, true);
            }
            return;
          }
          if (row.historyToggle) {
            this.toggleTaskHistory();
            return;
          }
          this.openSubagentSession(row);
        }
      }) {
        if (variant === 'run') {
          Row({ space: 8 }) {
            Text(row.title)
              .fontSize(15)
              .fontWeight(500)
              .letterSpacing(0.1)
              .fontColor(Light.TEXT)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .layoutWeight(1)
            Text('运行中')
              .fontSize(12)
              .fontWeight(500)
              .fontColor(Light.SUCCESS)
          }
          .width('100%')
          .padding({ left: 14, right: 14, top: 14, bottom: 14 })
          .alignItems(VerticalAlign.Center)
          .borderRadius(20)
        } else if (row.historyToggle) {
          Row() {
            Text(this.taskHistoryExpanded
              ? '收起历史委派'
              : `历史委派 ${this.taskHistoryCount} 条`)
              .fontSize(12)
              .fontWeight(500)
              .fontColor(Light.ACCENT)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .width('100%')
          }
          .width('100%')
          .padding({ left: 14, right: 14, top: 12, bottom: 12 })
          .alignItems(VerticalAlign.Center)
          .borderRadius(20)
        } else {
          Row() {
            Column({ space: 3 }) {
              Row({ space: 8 }) {
                Text(row.title)
                  .fontSize(14)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(Light.TEXT)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                  .layoutWeight(1)
                Text(row.running ? '运行中' : (row.done ? '已完成' : '空闲'))
                  .fontSize(12)
                  .fontWeight(500)
                  .fontColor(row.running ? Light.SUCCESS : (row.done ? Light.ACCENT : Light.TEXT_SECONDARY))
              }
              .width('100%')
              .alignItems(VerticalAlign.Center)
              if (row.meta.length > 0) {
                Text(row.meta)
                  .fontSize(11)
                  .fontColor(Light.TEXT_TERTIARY)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                  .width('100%')
              }
            }
            .alignItems(HorizontalAlign.Start)
            .layoutWeight(1)
          }
          .width('100%')
          .padding({ left: this.taskDepthIndent(row.depth), right: 14, top: 12, bottom: 12 })
          .alignItems(VerticalAlign.Center)
          .borderRadius(20)
        }
      }
    }
    .width('100%')
    .backgroundColor(Light.SURFACE)
    .border({ width: 0.5, color: Light.BORDER })
    .borderRadius({
      topLeft: row.first ? RADIUS_CARD : 0,
      topRight: row.first ? RADIUS_CARD : 0,
      bottomLeft: row.last ? RADIUS_CARD : 0,
      bottomRight: row.last ? RADIUS_CARD : 0
    })
  }

  /** 子智能体轨迹卡片：标题、模型标签、正文摘要与耗时。 */
  @Builder
  TaskTrajectoryRow(row: TaskRow) {
    Column({ space: 6 }) {
      Row({ space: 8 }) {
        Text(row.title)
          .fontSize(14)
          .fontWeight(FontWeight.Medium)
          .fontColor(Light.TEXT)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)
        if (row.hint.length > 0) {
          Text(row.hint)
            .fontSize(12)
            .fontColor(Light.ACCENT)
            .padding({ left: 7, right: 7, top: 2, bottom: 2 })
            .borderRadius(8)
            .backgroundColor(Light.ACCENT_SOFT)
        }
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)
      if (row.body.length > 0) {
        Text(row.body)
          .fontSize(12)
          .lineHeight(18)
          .fontColor(Light.TEXT_SECONDARY)
          .maxLines(4)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .width('100%')
      }
      if (row.elapsedMs > 0) {
        Text(`耗时 ${Math.max(1, Math.round(row.elapsedMs / 1000))} 秒`)
          .fontSize(12)
          .fontColor(Light.TEXT_TERTIARY)
          .width('100%')
      }
    }
    .width('100%')
    .padding(12)
    .borderRadius(18)
    .backgroundColor(Light.SURFACE)
    .border({ width: 0.5, color: Light.BORDER })
    .shadow({ radius: 14, color: Light.SHADOW_SOFT, offsetX: 0, offsetY: 4 })
    .alignItems(HorizontalAlign.Start)
    .clickEffect({ level: ClickEffectLevel.LIGHT, scale: PRESS_SCALE_ROW })
    .onClick(() => {
      const selected: SessionListItem | undefined = this.selectedSession();
      if (selected !== undefined) {
        this.openSession(selected, true);
      }
    })
  }
  // ───────────────────────── 我的 ─────────────────────────

  /** 界面风格卡片：纯文字信息，无图形装饰；当前项用强调色边框与文字标签区分。 */
  @Builder
  StyleCard(style: string, title: string, desc: string) {
    PressSurface({
      highlightOnly: true,
      radius: 18,
      baseColor: style === this.currentUiStyle() ? Light.ACCENT_SOFT : Light.SURFACE_ALT,
      weight: 1,
      onTap: () => {
        if (style !== this.currentUiStyle()) {
          this.switchStyle(style).catch((_err: Object) => {});
        }
      }
    }) {
      Column({ space: 5 }) {
        Row({ space: 6 }) {
          Text(title)
            .fontSize(14)
            .fontWeight(600)
            .letterSpacing(0.2)
            .fontColor(Light.TEXT)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1)
          if (style === this.currentUiStyle()) {
            Text('当前')
              .fontSize(12)
              .fontWeight(600)
              .fontColor(Light.ACCENT)
          }
        }
        .width('100%')
        .alignItems(VerticalAlign.Center)
        Text(desc)
          .fontSize(12)
          .lineHeight(16)
          .fontColor(Light.TEXT_SECONDARY)
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .width('100%')
      }
      .width('100%')
      .padding({ left: 14, right: 14, top: 15, bottom: 15 })
      .borderRadius(18)
      .border({
        width: style === this.currentUiStyle() ? 1.2 : 0.5,
        color: style === this.currentUiStyle() ? Light.ACCENT : Light.BORDER
      })
      .shadow({
        radius: style === this.currentUiStyle() ? 12 : 0,
        color: style === this.currentUiStyle() ? Light.SHADOW_SOFT : '#00000000',
        offsetX: 0,
        offsetY: 4
      })
    }
  }
  @Builder
  HostRow(id: string, name: string, provider: string, status: string, last: boolean) {
    Column() {
      Row({ space: 8 }) {
        Column({ space: 3 }) {
          Text(name)
            .fontSize(16)
            .fontWeight(600)
            .fontColor(this.isActiveHost(id) ? Light.ACCENT : Light.TEXT)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          Row({ space: 5 }) {
            Circle({ width: 7, height: 7 })
              .fill(hostIdValue(id).length === 0 ? Light.SUCCESS : hostStatusColor(status))
            Text(hostIdValue(id).length === 0
              ? '本地核心 · 在线'
              : `${provider === 'native' ? '原生远端' : '远端主机'} · ${hostStatusLabel(status)}`)
              .fontSize(12)
              .fontColor(Light.TEXT_SECONDARY)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
          }
          .alignItems(VerticalAlign.Center)
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1)

        if (this.isActiveHost(id)) {
          Text('当前')
            .fontSize(12)
            .fontWeight(600)
            .fontColor(Light.ACCENT)
            .padding({ left: 9, right: 9, top: 4, bottom: 4 })
            .borderRadius(11)
            .backgroundColor(Light.ACCENT_BADGE_BG)
        }
      }
      .width('100%')
      .height(64)
      .padding({ left: 18, right: 16 })
      .linearGradient({
        angle: 120,
        colors: this.isActiveHost(id)
          ? (this.nativeDark
            ? [['#1C2A45', 0], ['#25213D', 1]]
            : [['#EFF5FF', 0], ['#F5F1FF', 1]])
          : (this.nativeDark
            ? [['#181A21', 0], ['#181A21', 1]]
            : [['#FFFFFF', 0], ['#FFFFFF', 1]])
      })
      .alignItems(VerticalAlign.Center)
      .stateStyles({ pressed: { .opacity(0.65) } })
      .animation({ duration: 120, curve: Curve.EaseOut })
      .onClick(() => {
        this.selectHost(id, name).catch((_err: Object) => {});
      })

      if (!last) {
        Divider()
          .color(Light.HAIRLINE)
          .strokeWidth(0.8)
          .margin({ left: 18, right: 18 })
      }
    }
    .width('100%')
  }
  @Builder
  HostChip(id: string, name: string, status: string) {
    Row({ space: 6 }) {
      Circle({ width: 7, height: 7 })
        .fill(hostIdValue(id).length === 0 ? Light.SUCCESS : hostStatusColor(status))
      Text(name)
        .fontSize(12)
        .fontWeight(this.isActiveHost(id) ? 600 : 500)
        .fontColor(this.isActiveHost(id) ? Light.ACCENT : Light.TEXT_SECONDARY)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .constraintSize({ maxWidth: 130 })
    }
    .height(34)
    .padding({ left: 11, right: 11 })
    .borderRadius(17)
    .backgroundColor(this.isActiveHost(id) ? Light.ACCENT_SOFT : Light.TILE_BG)
    .border({
      width: 0.5,
      color: this.isActiveHost(id) ? Light.ACCENT : Light.TILE_BORDER
    })
    .alignItems(VerticalAlign.Center)
    .clickEffect({ level: ClickEffectLevel.LIGHT, scale: PRESS_SCALE_SMALL })
    .onClick(() => {
      this.selectHost(id, name).catch((_err: Object): void => {});
    })
  }

  private onMeFeature(action: string): void {
    // 浮层已弹出/正在弹出时忽略底层设置行的连续点击，避免误切子页或误触遮罩
    if (this.featureSheetVisible) {
      return;
    }
    if (action.startsWith('general:')) {
      this.openGeneralGroupSheet(action.substring(8));
      return;
    }
    if (action === 'models') {
      this.openModelsSheet();
    } else if (action === 'theme') {
      this.openSettingsSubpage('theme');
    } else if (action === 'style' || action === 'appearance') {
      this.openSettingsSubpage('style');
    } else if (action === 'presets') {
      this.openSettingsSubpage('presets');
    } else if (action === 'permissions') {
      this.openPermissionSheet('default');
    } else if (action === 'plugins') {
      this.openPluginsSheet();
    } else if (action === 'skills') {
      this.openSettingsSubpage('skills');
    } else if (action === 'credentials') {
      this.openSettingsSubpage('credentials');
    } else if (action === 'general') {
      if (this.generalGroups().length > 0) {
        this.openGeneralGroupSheet(this.generalGroups()[0].title);
      }
    } else if (action === 'usage') {
      this.openSettingsSubpage('usage');
    } else if (action === 'diagnostics') {
      this.openSettingsSubpage('diagnostics');
    } else if (action === 'pair') {
      this.openPairingSheet();
    } else if (action === 'device') {
      this.openDeviceControlSheet();
    } else if (action === 'harmony') {
      this.openHarmonySheet();
    } else if (action === 'feedback') {
      this.openFeedbackFromSettings();
    } else if (action === 'about') {
      this.openAboutFromSettings();
    }
  }

  @Builder
  MeWebIcon(glyph: WebUiGlyph) {
    WebUiIcon({ glyph: glyph, iconSize: 18, color: Light.ICON, strokeWidth: 1.2 })
  }

  /** 我的页行图标：统一 28 槽位、18 视觉尺寸与同色系，避免各入口图标大小与颜色漂移。 */
  @Builder
  MeRowIcon(iconKind: string) {
    Stack({ alignContent: Alignment.Center }) {
      if (iconKind === 'model') {
        this.MeWebIcon(WebUiGlyph.MODEL)
      } else if (iconKind === 'session') {
        this.MeWebIcon(permissionWebGlyph(this.permissionCurrentFor('default')))
      } else if (iconKind === 'plugin') {
        this.MeWebIcon(WebUiGlyph.PLUGIN)
      } else if (iconKind === 'theme') {
        this.MeWebIcon(WebUiGlyph.LIGHT)
      } else if (iconKind === 'appearance') {
        this.MeWebIcon(WebUiGlyph.LAYERS)
      } else if (iconKind === 'presets') {
        this.MeWebIcon(WebUiGlyph.AGENT_PRESET)
      } else if (iconKind === 'skills') {
        this.MeWebIcon(WebUiGlyph.SKILL)
      } else if (iconKind === 'usage') {
        this.MeWebIcon(WebUiGlyph.GAUGE)
      } else if (iconKind === 'general:ui-theme') {
        SymbolGlyph($r('sys.symbol.textformat'))
          .fontSize(18)
          .fontColor([Light.ICON])
      } else if (iconKind === 'general:ui-chat') {
        SymbolGlyph($r('sys.symbol.list_bullet'))
          .fontSize(18)
          .fontColor([Light.ICON])
      } else if (iconKind === 'general:ui-conversation') {
        SymbolGlyph($r('sys.symbol.message'))
          .fontSize(18)
          .fontColor([Light.ICON])
      } else if (iconKind === 'general') {
        this.MeWebIcon(WebUiGlyph.SETTINGS)
      } else if (iconKind === 'diagnostics') {
        this.MeWebIcon(WebUiGlyph.TERMINAL)
      } else if (iconKind === 'harmony') {
        this.MeWebIcon(WebUiGlyph.SLIDERS_TWO)
      } else if (iconKind === 'feedback') {
        this.MeWebIcon(WebUiGlyph.QUESTION)
      } else if (iconKind === 'about') {
        this.MeWebIcon(WebUiGlyph.INFO)
      } else if (iconKind === 'pair') {
        this.MeWebIcon(WebUiGlyph.LINK)
      } else if (iconKind === 'device') {
        this.MeWebIcon(WebUiGlyph.REMOTE_CONNECTION)
      } else {
        SymbolGlyph($r('sys.symbol.list_bullet'))
          .fontSize(18)
          .fontColor([Light.ICON])
      }
    }
    .width(28)
    .height(28)
  }

  @Builder
  MeFeatureRow(iconKind: string, title: string, action: string) {
    PressSurface({
      highlightOnly: true,
      onTap: () => {
        this.onMeFeature(action);
      }
    }) {
      Row({ space: 12 }) {
        this.MeRowIcon(iconKind)
        Text(title)
          .fontSize(15)
          .fontWeight(500)
          .letterSpacing(0.1)
          .fontColor(Light.TEXT)
          .layoutWeight(1)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
        SymbolGlyph($r('sys.symbol.chevron_right'))
          .fontSize(13)
          .fontColor([Light.TEXT_TERTIARY])
      }
      .width('100%')
      .constraintSize({ minHeight: 52 })
      .padding({ left: 16, right: 16 })
      .alignItems(VerticalAlign.Center)
    }
  }

  /** 我的页卡片内分隔线：左缘与行文案对齐，右侧保持统一内边距。 */
  @Builder
  MeCardDivider(inset: number) {
    Divider()
      .strokeWidth(0.5)
      .color(Light.DIVIDER)
      .margin({ left: inset, right: 16 })
  }

  /** 我的页通用设置分组入口行：首尾行拼接为同一张卡片，与系统浮窗分组卡一致。 */
  @Builder
  MeGeneralRowCard(row: MeRow) {
    Column() {
      this.MeFeatureRow(row.iconKind, row.title, row.action)
      if (!row.last) {
        this.MeCardDivider(56)
      }
    }
    .width('100%')
    .backgroundColor(Light.SURFACE_ELEVATED)
    .borderRadius({
      topLeft: row.first ? RADIUS_CARD : 0,
      topRight: row.first ? RADIUS_CARD : 0,
      bottomLeft: row.last ? RADIUS_CARD : 0,
      bottomRight: row.last ? RADIUS_CARD : 0
    })
    .clip(true)
  }

  /** 当前生效的界面风格：原生壳可见时为鸿蒙原生，否则为官方 DSH。 */
  private currentUiStyle(): string {
    return this.active ? UiStyle.HARMONY : UiStyle.DSH;
  }

  private handleSystemRadio(kind: string, value: string): void {
    if (kind === 'theme') {
      if (this.themeModeSetting !== value) {
        this.setNativeTheme(value);
      }
      return;
    }
    if (value !== this.currentUiStyle()) {
      this.switchStyle(value).catch((_err: Object) => {});
    }
  }

  @Builder
  SystemRadioRow(kind: string, value: string, title: string, desc: string, last: boolean) {
    Column() {
      Row({ space: 12 }) {
        Column({ space: 2 }) {
          Text(title)
            .fontSize(15)
            .fontWeight(500)
            .fontColor(Light.TEXT)
          if (desc.length > 0) {
            Text(desc)
              .fontSize(12)
              .lineHeight(17)
              .fontColor(Light.TEXT_SECONDARY)
          }
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1)
        Radio({ value: `${kind}:${value}`, group: kind === 'theme' ? 'theme-radio' : 'style-radio' })
          .checked(kind === 'theme' ? this.themeModeSetting === value : value === this.currentUiStyle())
          .radioStyle({
            checkedBackgroundColor: this.systemAccentSolid(),
            uncheckedBorderColor: Light.CONTROL_BORDER,
            indicatorColor: '#FFFFFF'
          })
          .width(24)
          .height(24)
          .hitTestBehavior(HitTestMode.None)
      }
      .width('100%')
      .constraintSize({ minHeight: desc.length > 0 ? 64 : 54 })
      .padding({ left: 16, right: 14, top: 10, bottom: 10 })
      .alignItems(VerticalAlign.Center)
      .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
      .animation({ duration: 120, curve: Curve.EaseOut })
      .onClick(() => {
        this.handleSystemRadio(kind, value);
      })
      if (!last) {
        Divider().strokeWidth(0.5).color(Light.DIVIDER).margin({ left: 16, right: 16 })
      }
    }
    .width('100%')
  }

  @Builder
  AccountAvatar(size: number) {
    Stack({ alignContent: Alignment.Center }) {
      SymbolGlyph($r('sys.symbol.person_fill'))
        .fontSize(size * 0.44)
        .fontColor([Light.ACCENT])
      if (this.account.avatarUrl.length > 0 && !this.accountAvatarFailed) {
        Image(this.account.avatarUrl)
          .width(size)
          .height(size)
          .objectFit(ImageFit.Cover)
          .borderRadius(size / 2)
          .backgroundColor(Light.ACCENT_SOFT)
          .onError(() => {
            this.accountAvatarFailed = true;
          })
      }
    }
    .width(size)
    .height(size)
    .borderRadius(size / 2)
    .backgroundColor(Light.ACCENT_SOFT)
    .border({ width: 0.5, color: Light.TILE_BORDER })
    .clip(true)
  }

  @Builder
  AccountSheetContent() {
    Stack({ alignContent: Alignment.TopStart }) {
      // 柔和环境光晕：垫在玻璃卡片下方，让账号管理浮窗也有沉浸光感层次
      Column()
        .width(220)
        .height(220)
        .borderRadius(110)
        .radialGradient({
          center: ['50%', '50%'],
          radius: 110,
          colors: [[Light.HERO_AURA_1, 0], ['#00000000', 1]]
        })
        .position({ x: 150, y: -110 })
        .hitTestBehavior(HitTestMode.None)
      Column()
        .width(190)
        .height(190)
        .borderRadius(95)
        .radialGradient({
          center: ['50%', '50%'],
          radius: 95,
          colors: [[Light.HERO_AURA_3, 0], ['#00000000', 1]]
        })
        .position({ x: -90, y: 240 })
        .hitTestBehavior(HitTestMode.None)

    Scroll() {
      Column({ space: 12 }) {
        if (this.account.signedIn) {
          Column({ space: 12 }) {
            Row({ space: 14 }) {
              this.AccountAvatar(56)
              Column({ space: 4 }) {
                Text(this.accountDisplayName())
                  .fontSize(18)
                  .fontWeight(600)
                  .letterSpacing(0.1)
                  .fontColor(Light.TEXT)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                Text(this.accountSubtitle())
                  .fontSize(12)
                  .fontColor(Light.TEXT_SECONDARY)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
              }
              .alignItems(HorizontalAlign.Start)
              .layoutWeight(1)
            }
            .width('100%')
            .alignItems(VerticalAlign.Center)

            if (this.account.accountInfoUrl.length > 0) {
              Divider().strokeWidth(0.5).color(Light.DIVIDER)
              Row({ space: 8 }) {
                Text('更多账号信息')
                  .fontSize(14)
                  .fontWeight(500)
                  .fontColor(Light.TEXT)
                  .layoutWeight(1)
                Text('开放平台')
                  .fontSize(12)
                  .fontColor(Light.TEXT_TERTIARY)
                SymbolGlyph($r('sys.symbol.chevron_right'))
                  .fontSize(12)
                  .fontColor([Light.TEXT_TERTIARY])
              }
              .width('100%')
              .constraintSize({ minHeight: 44 })
              .alignItems(VerticalAlign.Center)
              .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
              .animation({ duration: 120, curve: Curve.EaseOut })
              .onClick(() => {
                this.openAccountLink(this.account.accountInfoUrl);
              })
            }
          }
          .width('100%')
          .padding(16)
          .borderRadius(RADIUS_CARD)
          .linearGradient({
            angle: 135,
            colors: [[Light.BRAND_GRAD_1, 0], [Light.BRAND_GRAD_2, 1]]
          })
          .border({ width: 0.5, color: Light.BORDER })
          .shadow({ radius: 18, color: Light.SHADOW_SOFT, offsetX: 0, offsetY: 6 })
          .systemMaterial(tintedMaterial('thin', false,
            Light.GLASS_SHADE, false))

          Column({ space: 12 }) {
            Row({ space: 8 }) {
              Text('充值余额')
                .fontSize(14)
                .fontColor(Light.TEXT_SECONDARY)
                .layoutWeight(1)
              Text(this.rechargeBalanceText())
                .fontSize(16)
                .fontWeight(600)
                .fontColor(Light.TEXT)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
            }
            .width('100%')
            .alignItems(VerticalAlign.Center)

            if (this.showBonusBalanceRow()) {
              Divider().strokeWidth(0.5).color(Light.DIVIDER)
              Row({ space: 8 }) {
                Text('赠金余额')
                  .fontSize(14)
                  .fontColor(Light.TEXT_SECONDARY)
                  .layoutWeight(1)
                Text(this.bonusBalanceText())
                  .fontSize(15)
                  .fontWeight(500)
                  .fontColor(Light.TEXT)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
              }
              .width('100%')
              .alignItems(VerticalAlign.Center)
            }

            Divider().strokeWidth(0.5).color(Light.DIVIDER)
            Row({ space: 8 }) {
              Text('更多')
                .fontSize(13)
                .fontColor(Light.TEXT_SECONDARY)
                .layoutWeight(1)
              Text('查询用量')
                .fontSize(13)
                .fontWeight(500)
                .fontColor(Light.ACCENT)
                .constraintSize({ minHeight: 44 })
                .padding({ left: 8, right: 8 })
                .clickEffect({ level: ClickEffectLevel.LIGHT, scale: PRESS_SCALE_SMALL })
                .onClick(() => {
                  this.openAccountLink(this.account.usageUrl);
                })
              Text('去充值')
                .fontSize(13)
                .fontWeight(600)
                .fontColor(Light.ACCENT)
                .padding({ left: 14, right: 14, top: 9, bottom: 9 })
                .borderRadius(12)
                .backgroundColor(Light.ACCENT_SOFT)
                .clickEffect({ level: ClickEffectLevel.LIGHT, scale: PRESS_SCALE_SMALL })
                .onClick(() => {
                  this.openAccountLink(this.account.topUpUrl);
                })
            }
            .width('100%')
            .alignItems(VerticalAlign.Center)
          }
          .width('100%')
          .padding(16)
          .borderRadius(RADIUS_CARD)
          .linearGradient({
            angle: 135,
            colors: [[Light.BRAND_GRAD_1, 0], [Light.BRAND_GRAD_2, 1]]
          })
          .systemMaterial(tintedMaterial('thin', false,
            Light.GLASS_SHADE, false))
          .border({ width: 0.5, color: Light.BORDER })
          .shadow({ radius: 18, color: Light.SHADOW_SOFT, offsetX: 0, offsetY: 6 })

          this.AccountSignOutButton()
        } else {
          Column({ space: 12 }) {
            DefaultAccountAvatar(56)
            Text(this.accountLoginActive() ? '等待完成登录' : '登录 DeepSeek')
              .fontSize(17)
              .fontWeight(600)
              .fontColor(Light.TEXT)
            Text(this.accountLoginActive()
              ? (this.account.loginAuthorizeUrl.length > 0
                ? '请在系统浏览器完成 DeepSeek 授权，完成后会自动返回当前账号。若回调无响应，可改用应用内登录。'
                : '正在准备登录页面，请稍候…')
              : '登录后可同步头像、昵称与余额，并可在账号管理中查看用量与充值。')
              .fontSize(12)
              .lineHeight(18)
              .fontColor(Light.TEXT_SECONDARY)
              .textAlign(TextAlign.Center)
            if (this.accountLoginActive()) {
              if (this.account.loginAuthorizeUrl.length > 0) {
                Button('重新打开系统浏览器')
                  .fontSize(14)
                  .fontWeight(600)
                  .constraintSize({ minHeight: 44 })
                  .width('100%')
                  .backgroundColor(Light.ACCENT)
                  .fontColor(Light.ON_ACCENT)
                  .borderRadius(RADIUS_PILL)
                  .clickEffect({ level: ClickEffectLevel.LIGHT, scale: PRESS_SCALE_ROW })
                  .onClick(() => {
                    this.launchAccountSignInUrl(this.account.loginAuthorizeUrl);
                  })
                Button('改用应用内登录')
                  .fontSize(14)
                  .fontWeight(500)
                  .constraintSize({ minHeight: 44 })
                  .width('100%')
                  .backgroundColor(Light.TILE_BG)
                  .fontColor(Light.TEXT)
                  .border({ width: 0.5, color: Light.BORDER })
                  .borderRadius(RADIUS_PILL)
                  .clickEffect({ level: ClickEffectLevel.LIGHT, scale: PRESS_SCALE_ROW })
                  .onClick(() => {
                    this.openAccountInApp(this.account.loginAuthorizeUrl, '');
                  })
              }
              Button(this.accountSignInBusy ? '正在取消…' : '取消登录')
                .fontSize(14)
                .fontWeight(500)
                .constraintSize({ minHeight: 44 })
                .width('100%')
                .backgroundColor(Light.TILE_BG)
                .fontColor(Light.TEXT)
                .border({ width: 0.5, color: Light.BORDER })
                .borderRadius(RADIUS_PILL)
                .enabled(!this.accountSignInBusy)
                .clickEffect({ level: ClickEffectLevel.LIGHT, scale: PRESS_SCALE_ROW })
                .onClick(() => {
                  this.cancelAccountSignIn();
                })
            } else {
              Button(this.accountSignInBusy ? '正在准备登录…' : '登录 DeepSeek')
                .fontSize(14)
                .fontWeight(600)
                .constraintSize({ minHeight: 44 })
                .width('100%')
                .backgroundColor(Light.ACCENT)
                .fontColor(Light.ON_ACCENT)
                .borderRadius(RADIUS_PILL)
                .enabled(!this.accountSignInBusy)
                .clickEffect({ level: ClickEffectLevel.LIGHT, scale: PRESS_SCALE_ROW })
                .onClick(() => {
                  this.beginAccountSignIn();
                })
              Button('暂不登录')
                .fontSize(14)
                .fontWeight(500)
                .constraintSize({ minHeight: 44 })
                .width('100%')
                .backgroundColor(Light.TILE_BG)
                .fontColor(Light.TEXT)
                .border({ width: 0.5, color: Light.BORDER })
                .borderRadius(RADIUS_PILL)
                .clickEffect({ level: ClickEffectLevel.LIGHT, scale: PRESS_SCALE_ROW })
                .onClick(() => {
                  this.closeSheet();
                })
            }
          }
          .width('100%')
          .padding(20)
          .borderRadius(RADIUS_CARD)
          .linearGradient({
            angle: 135,
            colors: [[Light.BRAND_GRAD_1, 0], [Light.BRAND_GRAD_2, 1]]
          })
          .border({ width: 0.5, color: Light.BORDER })
          .shadow({ radius: 18, color: Light.SHADOW_SOFT, offsetX: 0, offsetY: 6 })
          .systemMaterial(tintedMaterial('thin', false,
            Light.GLASS_SHADE, false))
        }

        if (this.accountNote.length > 0) {
          Text(this.accountNote)
            .fontSize(12)
            .lineHeight(18)
            .fontColor(Light.TEXT_SECONDARY)
            .width('100%')
            .padding(10)
            .borderRadius(12)
            .backgroundColor(Light.ACCENT_SOFT_2)
            .systemMaterial(tintedMaterial('thin', false,
              Light.GLASS_SHADE, false))
        }
      }
      .width('100%')
      .padding({ left: 16, right: 16, bottom: 20 })
    }
    .width('100%')
    .height('100%')
    .align(Alignment.TopStart)
    .scrollBar(BarState.Off)
    }
    .width('100%')
    .layoutWeight(1)
  }

  @Builder
  AccountSignOutTabBar() {
    Column() {
      Button() {
        Row({ space: 8 }) {
          if (this.accountSignOutBusy) {
            LoadingProgress()
              .width(18)
              .height(18)
              .color(Color.White)
          }
          Text(this.accountSignOutBusy ? '正在退出…' : '退出登录')
            .fontSize(15)
            .fontWeight(600)
            .fontColor(Color.White)
        }
        .height('100%')
        .alignItems(VerticalAlign.Center)
        .justifyContent(FlexAlign.Center)
      }
      .width('100%')
      .height(50)
      .padding(0)
      .backgroundColor(Color.Transparent)
      .systemMaterial(actionButtonMaterial(this.systemDangerTint()))
      .enabled(!this.accountSignOutBusy)
      .opacity(this.accountSignOutBusy ? 0.8 : 1)
      .clickEffect({ level: ClickEffectLevel.LIGHT, scale: PRESS_SCALE_ROW })
      .onClick(() => {
        this.confirmAccountSignOut();
      })
    }
    .width('100%')
    .height('100%')
    .padding({ left: 0, right: 0, top: 6, bottom: 6 })
    .justifyContent(FlexAlign.Center)
  }

  @Builder
  AccountSignOutButton() {
    HdsTabs() {
      TabContent() {
      }
      .tabBar(this.AccountSignOutTabBar())
    }
    .width('100%')
    .height(62)
    .vertical(false)
    .scrollable(false)
    .barPosition(BarPosition.End)
    .barHeight(62)
    .barBackgroundColor(Color.Transparent)
    .barBackgroundBlurStyle(BlurStyle.NONE)
  }

  /**
   * 内嵌 DeepSeek 授权页（备用通道）。
   * 默认仍跳系统浏览器，并在等待回调期间由 EntryAbility 临时保活 Host；
   * 系统浏览器打不开或回调无响应时，可切换到应用内 ArkWeb，让授权页与 Host 同在前台应用内。
   */
  @Builder
  AccountWebLoginContent() {
    Stack({ alignContent: Alignment.Center }) {
      Web({ src: this.accountWebUrl, controller: this.accountWebController })
        .width('100%')
        .height('100%')
        .javaScriptAccess(true)
        .domStorageAccess(true)
        .fileAccess(false)
        .darkMode(WebDarkMode.Auto)
        .backgroundColor(this.nativeDark ? '#14151A' : '#FFFFFF')
        .onPageBegin((_event: OnPageBeginEvent) => {
          this.accountWebLoading = true;
        })
        .onPageEnd((event: OnPageEndEvent) => {
          this.accountWebLoading = false;
          const url: string = event && typeof event.url === 'string' ? event.url : '';
          if (url.indexOf('/oauth/callback') >= 0 || url.indexOf('/dsh/authorized') >= 0) {
            this.refreshAccountHeader();
          }
        })
        .onErrorReceive((_event: OnErrorReceiveEvent) => {
          this.accountWebLoading = false;
        })
      if (this.accountWebLoading) {
        LoadingProgress()
          .width(28)
          .height(28)
          .color(Light.ACCENT)
          .hitTestBehavior(HitTestMode.None)
      }
    }
    .width('100%')
    .layoutWeight(1)
    .margin({ left: 14, right: 14, bottom: 6 })
    .borderRadius(18)
    .clip(true)
    .backgroundColor(this.nativeDark ? '#14151A' : '#FFFFFF')
  }

  /** 账号管理 <-> 应用内登录 子页滑动容器：两页同时层叠，前进从左滑入/旧页左移淡出，返回反向。 */
  @Builder
  AccountSheetStack() {
    Stack({ alignContent: Alignment.TopStart }) {
      Column() {
        this.AccountSheetContent()
      }
      .width('100%')
      .height('100%')
      .translate({ x: this.accountWebVisible() ? '-28%' : '0%' })
      .scale({
        x: this.accountWebVisible() ? 0.96 : 1,
        y: this.accountWebVisible() ? 0.96 : 1
      })
      .opacity(this.accountWebVisible() ? 0 : 1)
      .animation({ duration: 380, curve: curves.springMotion(0.34, 0.86) })
      .hitTestBehavior(this.accountWebVisible() ? HitTestMode.BLOCK_DESCENDANTS : HitTestMode.Default)

      if (this.accountWebPresent) {
        Column() {
          this.AccountWebLoginContent()
        }
        .width('100%')
        .height('100%')
        .translate({ x: this.accountWebVisible() ? '0%' : '28%' })
        .scale({
          x: this.accountWebVisible() ? 1 : 0.96,
          y: this.accountWebVisible() ? 1 : 0.96
        })
        .opacity(this.accountWebVisible() ? 1 : 0)
        .animation({ duration: 380, curve: curves.springMotion(0.34, 0.86) })
        .hitTestBehavior(this.accountWebVisible() ? HitTestMode.Default : HitTestMode.BLOCK_DESCENDANTS)
      }
    }
    .width('100%')
    .layoutWeight(1)
    .clip(true)
  }

  /** 我的页顶部玻璃身份卡：账号、云备份与当前主机收进同一张卡，保留系统沉浸光感。 */
  @Builder
  MeIdentityCard() {
    Column() {
      if (this.account.signedIn) {
        PressSurface({
          highlightOnly: true,
          onTap: () => {
            this.openAccountSheet();
          }
        }) {
          Row({ space: 14 }) {
            this.AccountAvatar(52)
            Column({ space: 2 }) {
              Text(this.accountDisplayName())
                .fontSize(17)
                .fontWeight(600)
                .fontColor(Light.TEXT)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
              Text(this.accountSubtitle())
                .fontSize(13)
                .lineHeight(18)
                .fontColor(Light.TEXT_SECONDARY)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
            }
            .alignItems(HorizontalAlign.Start)
            .layoutWeight(1)
            SymbolGlyph($r('sys.symbol.chevron_right'))
              .fontSize(13)
              .fontColor([Light.TEXT_TERTIARY])
          }
          .width('100%')
          .padding({ left: 16, right: 16, top: 16, bottom: 16 })
          .alignItems(VerticalAlign.Center)
          .opacity(this.accountEntered ? 1 : 0)
          .translate({ y: this.accountEntered ? 0 : 6 })
          .animation({ duration: 280, curve: Curve.EaseOut })
        }
      } else {
        PressSurface({
          highlightOnly: true,
          onTap: () => {
            if (this.accountSignInBusy) {
              return;
            }
            if (this.accountLoginActive()) {
              this.resumeAccountSignIn();
            } else {
              this.beginAccountSignIn();
            }
          }
        }) {
          Row({ space: 14 }) {
            DefaultAccountAvatar(52)
            Column({ space: 2 }) {
              Text('账号管理')
                .fontSize(17)
                .fontWeight(600)
                .fontColor(Light.TEXT)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
              Text(this.accountSignInHint())
                .fontSize(13)
                .lineHeight(18)
                .fontColor(Light.TEXT_SECONDARY)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
            }
            .alignItems(HorizontalAlign.Start)
            .layoutWeight(1)
            SymbolGlyph($r('sys.symbol.chevron_right'))
              .fontSize(13)
              .fontColor([Light.TEXT_TERTIARY])
          }
          .width('100%')
          .padding({ left: 16, right: 16, top: 16, bottom: 16 })
          .alignItems(VerticalAlign.Center)
        }
      }

      this.MeCardDivider(56)

      PressSurface({
        highlightOnly: true,
        onTap: () => {
          this.onOpenCloudSync();
        }
      }) {
        Row({ space: 12 }) {
          Stack({ alignContent: Alignment.Center }) {
            SymbolGlyph($r('sys.symbol.cloud'))
              .fontSize(18)
              .fontColor([Light.ACCENT])
          }
          .width(28)
          .height(28)
          Text($r('app.string.mobile_account_cloud_sync'))
            .fontSize(15)
            .fontWeight(500)
            .letterSpacing(0.1)
            .fontColor(Light.TEXT)
            .layoutWeight(1)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          SymbolGlyph($r('sys.symbol.chevron_right'))
            .fontSize(13)
            .fontColor([Light.TEXT_TERTIARY])
        }
        .width('100%')
        .constraintSize({ minHeight: 52 })
        .padding({ left: 16, right: 16 })
        .alignItems(VerticalAlign.Center)
      }

      this.MeCardDivider(56)

      Column() {
        PressSurface({
          highlightOnly: true,
          onTap: () => {
            this.openHostPicker();
          }
        }) {
          Row({ space: 12 }) {
            Stack({ alignContent: Alignment.Center }) {
              Circle({ width: 8, height: 8 })
                .fill(this.phaseColor())
            }
            .width(28)
            .height(28)
            Column({ space: 2 }) {
              Text(this.activeHostLabel())
                .fontSize(15)
                .fontWeight(500)
                .fontColor(Light.TEXT)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
              Row({ space: 6 }) {
                Text(this.phaseLabel())
                  .fontSize(12)
                  .fontWeight(500)
                  .fontColor(this.snap.phase === HubPhase.LIVE ? Light.SUCCESS : Light.WARNING)
                  .maxLines(1)
                if (this.snap.authority.length > 0) {
                  Text(this.snap.authority)
                    .fontSize(12)
                    .fontColor(Light.TEXT_TERTIARY)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                    .layoutWeight(1)
                }
              }
              .width('100%')
              .alignItems(VerticalAlign.Center)
            }
            .alignItems(HorizontalAlign.Start)
            .layoutWeight(1)
            SymbolGlyph($r('sys.symbol.chevron_right'))
              .fontSize(13)
              .fontColor([Light.TEXT_TERTIARY])
          }
          .width('100%')
          .constraintSize({ minHeight: 52 })
          .padding({ left: 16, right: 16, top: 10, bottom: 10 })
          .alignItems(VerticalAlign.Center)
        }

        if (!this.hostPickerOpen && (this.hostsLoading || this.hostsError.length > 0)) {
          Text(this.hostsLoading ? '正在读取主机…' : this.hostsError)
            .fontSize(12)
            .fontColor(this.hostsError.length > 0 ? Light.DANGER : Light.TEXT_TERTIARY)
            .width('100%')
            .padding({ left: 56, right: 16, bottom: 12 })
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }

        if (this.snap.lastError.length > 0) {
          Text(this.snap.lastError)
            .fontSize(12)
            .lineHeight(18)
            .fontColor(Light.DANGER)
            .width('100%')
            .padding({ left: 56, right: 16, bottom: 12 })
            .maxLines(3)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)
    }
    .width('100%')
    .borderRadius(RADIUS_CARD)
    .clip(true)
    .linearGradient({
      angle: 135,
      colors: [[Light.BRAND_GRAD_1, 0], [Light.BRAND_GRAD_2, 1]]
    })
    .systemMaterial(tintedMaterial('thin', false, Light.GLASS_SHADE, false))
    .border({ width: 0.8, color: Light.BORDER })
    .shadow({ radius: 12, color: Light.SHADOW_SOFT, offsetX: 0, offsetY: 3 })
  }

  /** 我的页账号状态副文案：统一收进独立资源，精简为短句。 */
  private accountSignInHint(): Resource {
    if (this.accountSignInBusy) {
      return $r('app.string.mobile_me_account_preparing');
    }
    if (this.accountLoginActive()) {
      return $r('app.string.mobile_me_account_waiting');
    }
    return $r('app.string.mobile_me_account_signin_hint');
  }

  @Builder
  MeTab() {
    Stack({ alignContent: Alignment.TopStart }) {
      List({ scroller: this.meScroller }) {
        ListItem() {
          Column() {
            this.MeIdentityCard()
          }
          .width('100%')
          .padding({ bottom: 18 })
        }
        ListItem() {
          Column({ space: 8 }) {
            SectionTitle('外观与个性化', '')
            Column() {
              this.MeFeatureRow('theme', '主题', 'theme')
              this.MeCardDivider(56)
              this.MeFeatureRow('appearance', '界面风格', 'style')
              if (this.meDisplayVisible) {
                this.MeCardDivider(56)
                this.MeFeatureRow('general:ui-theme', generalGroupLabel('ui-theme'), 'general:ui-theme')
              }
            }
            .width('100%')
            .borderRadius(RADIUS_CARD)
            .clip(true)
            .backgroundColor(Light.SURFACE_ELEVATED)
          }
          .width('100%')
          .padding({ bottom: 18 })
        }
        ListItem() {
          Column({ space: 8 }) {
            SectionTitle('模型与对话', '')
            Column() {
              this.MeFeatureRow('model', '模型设置', 'models')
              this.MeCardDivider(56)
              this.MeFeatureRow('presets', 'Agent 预设', 'presets')
              this.MeCardDivider(56)
              this.MeFeatureRow('session', '默认会话权限', 'permissions')
              if (this.meConversationVisible) {
                this.MeCardDivider(56)
                this.MeFeatureRow('general:ui-conversation', generalGroupLabel('ui-conversation'), 'general:ui-conversation')
              }
              this.MeCardDivider(56)
              if (this.meChatVisible) {
                this.MeFeatureRow('general:ui-chat', generalGroupLabel('ui-chat'), 'general:ui-chat')
                this.MeCardDivider(56)
              }
              this.MeFeatureRow('usage', '用量统计', 'usage')
            }
            .width('100%')
            .borderRadius(RADIUS_CARD)
            .clip(true)
            .backgroundColor(Light.SURFACE_ELEVATED)
          }
          .width('100%')
          .padding({ bottom: 18 })
        }
        if (this.meGeneralVisible) {
          ListItem() {
            Column() {
              SectionTitle('通用设置', '')
            }
            .width('100%')
            .padding({ bottom: 8 })
          }
          LazyForEach(this.meGeneralSource, (row: MeRow) => {
            ListItem() {
              Column() {
                this.MeGeneralRowCard(row)
              }
              .width('100%')
              .padding({ bottom: row.gapAfter })
            }
          }, (row: MeRow) => row.key)
        }
        ListItem() {
          Column({ space: 8 }) {
            SectionTitle('扩展', '')
            Column() {
              this.MeFeatureRow('plugin', '插件', 'plugins')
              this.MeCardDivider(56)
              this.MeFeatureRow('skills', '技能', 'skills')
            }
            .width('100%')
            .borderRadius(RADIUS_CARD)
            .clip(true)
            .backgroundColor(Light.SURFACE_ELEVATED)
          }
          .width('100%')
          .padding({ bottom: 18 })
        }
        ListItem() {
          Column({ space: 8 }) {
            SectionTitle('系统与运行', '')
            Column() {
              this.MeFeatureRow('harmony', '鸿蒙特性', 'harmony')
              this.MeCardDivider(56)
              this.MeFeatureRow('diagnostics', '诊断与日志', 'diagnostics')
            }
            .width('100%')
            .borderRadius(RADIUS_CARD)
            .clip(true)
            .backgroundColor(Light.SURFACE_ELEVATED)
          }
          .width('100%')
          .padding({ bottom: 18 })
        }
        ListItem() {
          Column({ space: 8 }) {
            SectionTitle('连接与设备', '')
            Column() {
              this.MeFeatureRow('pair', '新增主机', 'pair')
              this.MeCardDivider(56)
              this.MeFeatureRow('device', '设备控制', 'device')

            }
            .width('100%')
            .borderRadius(RADIUS_CARD)
            .clip(true)
            .backgroundColor(Light.SURFACE_ELEVATED)
          }
          .width('100%')
          .padding({ bottom: 18 })
        }
        ListItem() {
          Column({ space: 8 }) {
            SectionTitle('关于', '')
            Column() {
              this.MeFeatureRow('feedback', '问题反馈', 'feedback')
              this.MeCardDivider(56)
              this.MeFeatureRow('about', '关于 DSHM', 'about')
            }
            .width('100%')
            .borderRadius(RADIUS_CARD)
            .clip(true)
            .backgroundColor(Light.SURFACE_ELEVATED)
          }
          .width('100%')
        }
      }
      .width('100%')
      .height('100%')
      .padding({ left: 16, right: 16 })
      .contentStartOffset(18)
      .contentEndOffset(110)
      .fadingEdge(true, { fadingEdgeLength: LengthMetrics.vp(28) })
      .scrollBar(BarState.Off)
      .cachedCount(4)
      .onDidScroll((_offset: number, _state: ScrollState): void => {
        const scrolled: boolean = this.meScroller.currentOffset().yOffset > 6;
        if (scrolled !== this.meScrolled) {
          this.meScrolled = scrolled;
        }
      })
      if (this.meScrolled) {
        this.TopGlassOverlay()
      }
    }
    .width('100%')
    .height('100%')
  }

  /** 加号菜单统一选项：系统真 systemMaterial 自适应材质，低版本回退纯色底。 */
  private addMenuOptions(home: boolean): CustomPopupOptions {
    const options: CustomPopupOptions = {
      builder: home ? (): void => this.homeTools() : (): void => this.conversationTools(),
      placement: Placement.TopLeft,
      enableArrow: false,
      focusable: false,
      keyboardAvoidMode: KeyboardAvoidMode.DEFAULT,
      autoCancel: true,
      radius: 22,
      targetSpace: 6,
      systemMaterial: this.sheetSystemMaterial(),
      onStateChange: (event: PopupStateChangeParam): void => {
        if (!event.isVisible) {
          if (home) {
            this.homeToolsVisible = false;
          } else {
            this.chatToolsVisible = false;
          }
          this.scheduleComposerFocusRestore(COMPOSER_FOCUS_RESTORE_DELAY_MS);
        }
      }
    };
    if (!this.materialSupported) {
      options.popupColor = Light.CARD_STRONG;
    }
    return options;
  }

  @Builder
  AddToolItem(icon: Resource | WebUiGlyph, label: Resource, enabled: boolean, action: () => void) {
    Row({ space: 14 }) {
      if (typeof icon === 'string') {
        WebUiIcon({ glyph: icon, iconSize: 22, color: Light.TEXT, strokeWidth: 1.25 })
      } else {
        SymbolGlyph(icon)
          .fontSize(21)
          .fontColor([Light.TEXT])
      }
      Text(label)
        .fontSize(16)
        .fontWeight(500)
        .fontColor(Light.TEXT)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1)
    }
    .width('100%')
    .height(48)
    .padding({ left: 14, right: 12 })
    .borderRadius(14)
    .backgroundColor(Color.Transparent)
    .enabled(enabled)
    .opacity(enabled ? 1 : 0.42)
    .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
    .onClick(() => {
      this.homeToolsVisible = false;
      this.chatToolsVisible = false;
      action();
    })
  }

  @Builder
  AddToolDivider() {
    Divider().color(Light.TILE_BORDER).margin({ top: 5, bottom: 5 }).width('90%')
  }

  @Builder
  CaptureTools(home: boolean) {
    this.AddToolItem(WebUiGlyph.DOCUMENT_SCAN, $r('app.string.mobile_add_document'),
      !this.attachBusy && !this.homeAttachBusy && !this.sending, () => { this.startMobileScan('document', home); })
    this.AddToolItem(WebUiGlyph.SHEET, $r('app.string.mobile_add_sheet'),
      !this.attachBusy && !this.homeAttachBusy && !this.sending, () => { this.startMobileScan('sheet', home); })
    this.AddToolItem(WebUiGlyph.TEXT_SCAN, $r('app.string.mobile_add_recognize'),
      !this.attachBusy && !this.homeAttachBusy && !this.sending, () => { this.startMobileScan('recognize', home); })
    this.AddToolItem($r('sys.symbol.textformat'), $r('app.string.mobile_add_ocr'),
      !this.attachBusy && !this.homeAttachBusy && !this.sending, () => { this.startMobileScan('ocr', home); })
  }

  @Builder
  homeTools() {
    Scroll() {
      Column() {
        this.AddToolItem($r('sys.symbol.camera'), $r('app.string.mobile_add_camera'),
          !this.homeAttachBusy && !this.sending, () => { this.pickHomeStaged('photo').catch((_err: Object) => {}); })
        this.AddToolItem($r('sys.symbol.picture'), $r('app.string.mobile_add_photo'),
          !this.homeAttachBusy && !this.sending, () => { this.pickHomeStaged('image').catch((_err: Object) => {}); })
        this.AddToolItem($r('sys.symbol.doc_text'), $r('app.string.mobile_add_file'),
          !this.homeAttachBusy && !this.sending, () => { this.pickHomeStaged('file').catch((_err: Object) => {}); })
        this.AddToolDivider()
        this.AddToolItem(WebUiGlyph.GOAL, $r('app.string.mobile_add_goal'),
          true, () => { this.openHomeGoalEditor(); })
        this.AddToolItem(WebUiGlyph.PLAN,
          this.homeInput.plan ? $r('app.string.mobile_plan_off') : $r('app.string.mobile_add_plan'),
          !this.sending, () => { this.toggleHomePlanNext(); })
        this.AddToolItem(WebUiGlyph.AGENT_PRESET, $r('app.string.mobile_agent_preset_title'),
          !this.sending, () => { this.openHomeAgentPresetSheet(); })
        this.AddToolDivider()
        this.AddToolItem(WebUiGlyph.DOCUMENT_SCAN, $r('app.string.mobile_add_scan'),
          !this.homeAttachBusy && !this.sending, () => { this.openCaptureTools(true); })
      }
      .width('100%')
      .padding(6)
    }
    .width(285)
    .constraintSize({ maxHeight: 380 })
    .scrollBar(BarState.Auto)
    .borderRadius(22)
    .backgroundColor(this.materialSupported ? Color.Transparent : Light.CARD_STRONG)
    .clip(true)
  }

  @Builder
  conversationTools() {
    Scroll() {
      Column() {
        this.AddToolItem($r('sys.symbol.camera'), $r('app.string.mobile_add_camera'),
          !this.attachBusy && !this.sending, () => { this.onComposerChip('camera'); })
        this.AddToolItem($r('sys.symbol.picture'), $r('app.string.mobile_add_photo'),
          !this.attachBusy && !this.sending, () => { this.onComposerChip('image'); })
        this.AddToolItem($r('sys.symbol.doc_text'), $r('app.string.mobile_add_file'),
          !this.attachBusy && !this.sending, () => { this.onComposerChip('attach'); })
        this.AddToolDivider()
        this.AddToolItem(WebUiGlyph.GOAL, $r('app.string.mobile_add_goal'),
          true, () => { this.onComposerChip('goal'); })
        this.AddToolItem(WebUiGlyph.PLAN,
          this.planEnabled() ? $r('app.string.mobile_plan_off') : $r('app.string.mobile_add_plan'),
          !this.planSwitchBusy && !this.sending, () => { this.onComposerChip('plan'); })
        this.AddToolDivider()
        this.AddToolItem(WebUiGlyph.TERMINAL, $r('app.string.mobile_add_terminal'),
          !this.connectBusy && this.snap.selectedSessionId.length > 0, () => { this.onComposerChip('terminal'); })
        this.AddToolItem(WebUiGlyph.DOCUMENT_SCAN, $r('app.string.mobile_add_scan'),
          !this.attachBusy && !this.sending, () => { this.openCaptureTools(false); })
        this.AddToolDivider()
        this.AddToolItem($r('sys.symbol.folder'), $r('app.string.mobile_add_workspace'),
          true, () => { this.onComposerChip('files'); })
        this.AddToolItem($r('sys.symbol.code'), $r('app.string.mobile_add_commands'),
          true, () => { this.onComposerChip('commands'); })
      }
      .width('100%')
      .padding(6)
    }
    .width(285)
    .constraintSize({ maxHeight: 490 })
    .scrollBar(BarState.Auto)
    .borderRadius(22)
    .backgroundColor(this.materialSupported ? Color.Transparent : Light.CARD_STRONG)
    .clip(true)
  }

  /**
   * 思考强度滑杆本体：轨道/填充/星尘仍沿用自绘逻辑；槽内系统材质固定为非交互，
   * 不跟手形变也不触发光斑，同一时刻只显示一层轨道材质；填充保持整宽并在固定胶囊剪裁内位移，
   * 避免缩放压缩圆角；旋钮同样为非交互半透材质，关闭触点光斑，以清晰描边与柔和投影保持悬浮层次。
   */
  @Builder
  EffortSliderTrack() {
    Stack({ alignContent: Alignment.Start }) {
      Row()
        .width('100%')
        .height(EFFORT_TRACK_HEIGHT)
        .borderRadius(EFFORT_TRACK_HEIGHT / 2)
        .backgroundColor(this.materialSupported ? Color.Transparent : (isNativeDark() ? '#2B2E38' : '#DEE5F0'))
        .systemMaterial(tintedMaterial('thin', false,
          isNativeDark() ? '#66181A21' : '#7D9BACCA', false))
        .border({ width: isNativeDark() ? 0 : 0.8, color: '#52677B9A' })
        .opacity(this.materialSupported && this.isModelPickMaxEffort() ? 0 : 1)
        .animation({ duration: 340, curve: Curve.EaseOut })
        .position({ x: 0, y: 14 })
        .hitTestBehavior(HitTestMode.None)
      Row() {
        Row()
          .width('100%')
          .height(EFFORT_TRACK_HEIGHT)
          .linearGradient({
            angle: 90,
            colors: [[isNativeDark() ? '#1F73E8' : '#0169cc', 0], ['#4C8DFF', 1]]
          })
          .attributeModifier(this.effortFillBlueUpdater)
          .hitTestBehavior(HitTestMode.None)
      }
      .width('100%')
      .height(EFFORT_TRACK_HEIGHT)
      .borderRadius(EFFORT_TRACK_HEIGHT / 2)
      .clip(true)
      .position({ x: 0, y: 14 })
      .hitTestBehavior(HitTestMode.None)
      Row() {
        Row()
          .width('100%')
          .height(EFFORT_TRACK_HEIGHT)
          .linearGradient({
            angle: 90,
            colors: isNativeDark()
              ? [['#2b4cc2', 0], ['#ac72ff', 0.55], ['#9273f8', 1]]
              : [['#2847B8', 0], ['#A367F7', 0.55], ['#8869F0', 1]]
          })
          .attributeModifier(this.effortFillMaxUpdater)
          .hitTestBehavior(HitTestMode.None)
      }
      .width('100%')
      .height(EFFORT_TRACK_HEIGHT)
      .borderRadius(EFFORT_TRACK_HEIGHT / 2)
      .clip(true)
      .opacity(this.isModelPickMaxEffort() ? 1 : 0)
      .animation({ duration: 340, curve: Curve.EaseOut })
      .position({ x: 0, y: 14 })
      .hitTestBehavior(HitTestMode.None)
      if (this.materialSupported) {
        // 最高档星尘底轨：Canvas 星尘仍画在最上层，材质只做底层紫色光感，不改粒子绘制。
        Row()
          .width('100%')
          .height(EFFORT_TRACK_HEIGHT)
          .borderRadius(EFFORT_TRACK_HEIGHT / 2)
          .systemMaterial(tintedMaterial('thin', false,
            isNativeDark() ? '#286B41D4' : '#385839D4', false))
          .opacity(this.isModelPickMaxEffort() ? 1 : 0)
          .animation({ duration: 340, curve: Curve.EaseOut })
          .position({ x: 0, y: 14 })
          .hitTestBehavior(HitTestMode.None)
      }
      Row() {
        Row() {
          Canvas(this.effortStarCtx)
            .width('200%')
            .height(EFFORT_TRACK_HEIGHT)
            .translate({ x: this.effortStarFlowOn ? '0%' : '-50%' })
            .animation({
              duration: this.effortStarFlowOn ? EFFORT_STAR_CYCLE_MS : 0,
              curve: Curve.Linear,
              iterations: this.effortStarFlowOn ? -1 : 1,
              expectedFrameRateRange: EFFORT_STAR_FRAME_RATE_RANGE
            })
            .onReady(() => {
              this.effortStarCanvasReady = true;
              this.drawEffortStars();
              this.syncEffortStarTimer();
            })
            .onAreaChange((_oldArea: Area, newArea: Area) => {
              const nextWidth: number = Number(newArea.width);
              const nextHeight: number = Number(newArea.height);
              if (Math.abs(nextWidth - this.effortStarCanvasWidth) <= 0.5
                && Math.abs(nextHeight - this.effortStarCanvasHeight) <= 0.5) {
                return;
              }
              if (Math.abs(nextHeight - this.effortStarCanvasHeight) > 0.5) {
                this.effortStarLayoutHeight = -1;
              }
              this.effortStarCanvasWidth = nextWidth;
              this.effortStarCanvasHeight = nextHeight;
              this.drawEffortStars();
              this.syncEffortStarTimer();
            })
        }
        .width('100%')
        .height(EFFORT_TRACK_HEIGHT)
        .clip(true)
        .attributeModifier(this.effortStarClipUpdater)
      }
      .width('100%')
      .height(EFFORT_TRACK_HEIGHT)
      .borderRadius(EFFORT_TRACK_HEIGHT / 2)
      .clip(true)
      .opacity(this.effortHasStars() ? 1 : 0)
      .animation({ duration: 340, curve: Curve.EaseOut })
      .position({ x: 0, y: 14 })
      .hitTestBehavior(HitTestMode.None)
      ForEach(this.modelPickEfforts, (effort: string, index: number) => {
        Row()
          .width(5)
          .height(5)
          .borderRadius(2.5)
          .backgroundColor(index <= this.effortSelectedIndex()
            ? '#CCFFFFFF' : (isNativeDark() ? '#80FFFFFF' : '#66000000'))
          .opacity(this.effortPressed ? 1 : 0)
          .animation({ duration: this.effortPressed ? 0 : 100, curve: Curve.EaseOut })
          .position({ x: this.effortStopX(index), y: 25.5 })
          .hitTestBehavior(HitTestMode.None)
      }, (effort: string) => effort)
      Row()
        .width(EFFORT_THUMB_SIZE)
        .height(EFFORT_THUMB_SIZE)
        .borderRadius(EFFORT_THUMB_SIZE / 2)
        .backgroundColor(this.materialSupported ? Color.Transparent : (isNativeDark() ? '#70E8ECF5' : '#D9F4F8FF'))
        .systemMaterial(tintedMaterial('thin', false, isNativeDark() ? '#7ACDE9FF' : '#8CC5D6F1', false))
        .linearGradient({ angle: 105, colors: [['#16FFFFFF', 0], ['#58F5FAFF', 1]] })
        .border({ width: isNativeDark() ? 0.8 : 0, color: '#B3FFFFFF' })
        .position({ x: -EFFORT_THUMB_SIZE / 2, y: 10 })
        .attributeModifier(this.effortThumbUpdater)
        .hitTestBehavior(HitTestMode.Transparent)
    }
    .width('100%')
    .height(56)
    .responseRegion([
      { x: -22, y: 0, width: 22, height: 56 },
      { x: 0, y: 0, width: '100%', height: 56 },
      { x: '100%', y: 0, width: 22, height: 56 }
    ])
    .onAppear(() => { this.effortTapReady = false; })
    .accessibilityText(`思考强度滑块，当前${effortDisplayName(this.modelPickEffort)}`)
    .onAreaChange((_oldArea: Area, newArea: Area) => {
      const nextWidth: number = Number(newArea.width);
      if (nextWidth > 0 && Math.abs(nextWidth - this.effortSliderWidth) > 0.5) {
        this.effortSliderWidth = nextWidth;
        this.syncEffortMotionDirect();
      }
    })
    .onTouch((event: TouchEvent): void => {
      if (event.type === TouchType.Down) {
        this.effortPressed = true;
      } else if (event.type === TouchType.Up || event.type === TouchType.Cancel) {
        this.effortPressed = false;
      }
    })
    .gesture(
      PanGesture({ fingers: 1, direction: PanDirection.Horizontal, distance: 1 })
        .onActionStart((_event: GestureEvent): void => {
          this.beginEffortDrag();
        })
        .onActionUpdate((event: GestureEvent): void => {
          this.onEffortSliderPanUpdate(event.offsetX);
          this.syncEffortMotionDirect();
        })
        .onActionEnd((_event: GestureEvent): void => {
          this.snapEffortSlider();
        })
        .onActionCancel((_event: GestureEvent): void => {
          this.snapEffortSlider(true);
        })
    )
    .onClick((event: ClickEvent): void => {
      this.onEffortTrackClick(event);
    })
  }

  @Builder
  EffortTrackSurface() {
    Row() {
      this.EffortSliderTrack()
    }
    .width('100%')
    .height(56)
    // 为端点处的滑块和拖动放大留足空间，避免底栏裁剪。
    .padding({ left: 22, right: 22 })
  }

  /** 单页签透明 HdsTabs 底栏承载自绘滑杆，使滑杆与旋钮材质在底栏区域获得系统原生悬浮质感。 */
  @Builder
  EffortSliderHost() {
    HdsTabs() {
      TabContent() {
      }
      .tabBar(this.EffortTrackSurface())
    }
    .width('100%')
    .height(56)
    .vertical(false)
    .scrollable(false)
    .barPosition(BarPosition.End)
    .barHeight(56)
    .barBackgroundColor(Color.Transparent)
    .barBackgroundBlurStyle(BlurStyle.NONE)
    .focusOnTouch(false)
    .hitTestBehavior(HitTestMode.Transparent)
  }

  @Builder
  EffortRevealStar(side: number) {
    Shape() {
      Path().commands('M8 0 C9 6 10 7 16 8 C10 9 9 10 8 16 C7 10 6 9 0 8 C6 7 7 6 8 0 Z')
        .fill(side > 0 ? '#DBBCFF' : '#A3D8FF')
        .strokeOpacity(0)
    }
    .width('16px')
    .height('16px')
    .scale({ x: vp2px(10) / 16, y: vp2px(10) / 16 })
    .rotate({ angle: 110 * this.effortBeamSpread })
    .translate({ x: side * 113 * this.effortBeamSpread, y: 8 * this.effortBeamSpread })
    .opacity(this.effortBeamOpacity)
    .hitTestBehavior(HitTestMode.None)
  }

  // 两侧星芒与扫光共用动画进度，离开最高档立即隐藏。
  @Builder
  EffortBadgeFlare(right: boolean) {
    Shape() {
      Path().commands('M8 0 C9 6 10 7 16 8 C10 9 9 10 8 16 C7 10 6 9 0 8 C6 7 7 6 8 0 Z')
        .fill(right ? '#FFE6A3' : '#B9C8FF')
        .strokeOpacity(0)
    }
    .width('16px')
    .height('16px')
    .scale({ x: vp2px(14) / 16, y: vp2px(14) / 16 })
    .rotate({ angle: this.effortBadgeSweep * 58 })
    .translate({ x: (right ? 1 : -1) * (22 + this.effortBadgeSweep * 14),
      y: (right ? -1 : 1) * (6 + this.effortBadgeSweep * 5) })
    .opacity(this.isModelPickMaxEffort() ? (1 - this.effortBadgeSweep) / 2 : 0)
    .hitTestBehavior(HitTestMode.None)
  }

  // 扫光跟随标题的实际宽度，不参与色块测量。
  @Builder
  EffortTitleBadgeSweep() {
    Row()
      .width('100%')
      .height('100%')
      .linearGradient({
        angle: 108,
        colors: isNativeDark() || this.isModelPickMaxEffort()
          ? [['#00FFF3CE', 0], ['#32FFECC1', 0.27], ['#ADFFF7DF', 0.46],
            ['#C4FFFFFF', 0.51], ['#65F4EEFF', 0.65], ['#00E5DDFF', 1]]
          : [['#0074ACFF', 0], ['#245497FA', 0.33], ['#B967ACFF', 0.46],
            ['#EC667BFF', 0.51], ['#55665CE6', 0.62], ['#00665CE6', 1]]
      })
      .opacity(this.isModelPickMaxEffort() ? 0.50 : (isNativeDark() ? 0.28 : 0.52))
      .translate({ x: this.effortBadgeSweep * 100 + '%' })
      .hitTestBehavior(HitTestMode.None)
  }

  /** Codex 风格思考强度滑块：顶部档位标签 + 模型名，下方宽轨道；最高档淡入蓝紫渐变与流动星尘。 */
  @Builder
  EffortSliderCard() {
    Column({ space: 10 }) {
      Column({ space: 3 }) {
        Row() {
          this.EffortBadgeFlare(false)
          Text(effortDisplayName(this.modelPickEffort))
            .fontSize(18)
            .fontWeight(600)
            .fontColor(this.effortTitleBadgeTextColor())
            .padding({ left: 12, right: 12, top: 5, bottom: 5 })
            .borderRadius(10)
            .backgroundColor(this.effortTitleBadgeBaseColor())
            .overlay(this.EffortTitleBadgeSweep())
            .clip(true)
          this.EffortBadgeFlare(true)
        }
        .scale({ x: this.effortLabelScale, y: this.effortLabelScale })
        Stack({ alignContent: Alignment.Center }) {
          Row()
            .width(224)
            .height(3)
            .borderRadius(2)
            .linearGradient({ angle: 90, colors: [['#008CBAFF', 0], ['#829AFF', 0.18],
              ['#FFFAEC', 0.5], ['#C391FF', 0.82], ['#00C391FF', 1]] })
            .shadow({ radius: 9, color: '#B0856BFF', offsetY: 0 })
            .scale({ x: this.effortBeamSpread, y: 1.1 - this.effortBeamSpread * 0.85 })
            .translate({ y: 8 * this.effortBeamSpread })
            .opacity(this.effortBeamOpacity)
            .hitTestBehavior(HitTestMode.None)
          this.EffortRevealStar(-1)
          this.EffortRevealStar(1)
          Text(`${this.modelPickName} ›`)
            .fontSize(13)
            .fontColor(Light.TEXT_SECONDARY)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .opacity(this.effortModelOpacity)
            .scale({ x: this.effortModelScale, y: this.effortModelScale })
            .rotate({ x: 1, y: 0, z: 0, angle: -8 * this.effortModelShift })
            .translate({ x: 0, y: this.effortModelShift })
            .padding({ left: 8, right: 8, top: 2, bottom: 2 })
            .hitTestBehavior(HitTestMode.None)
          Text('使用额度消耗更快')
            .fontSize(13)
            .fontColor('#b06dff')
            .opacity(this.effortHintOpacity)
            .scale({ x: this.effortHintScale, y: this.effortHintScale })
            .rotate({ x: 1, y: 0, z: 0, angle: (1 - this.effortHintOpacity) * 78 })
            .hitTestBehavior(HitTestMode.None)
        }
        .width('100%')
        .height(20)
        .accessibilityText('更换模型')
        .onClick(() => {
          this.openModelPickList();
        })
      }
      .width('100%')
      .alignItems(HorizontalAlign.Center)

      // 切换外观时重建材质宿主，让轨道和旋钮的位移更新器重新绑定到当前节点。
      ForEach(this.rootTabsThemes(), (dark: boolean) => {
        this.EffortSliderHost()
      }, (dark: boolean) => dark ? 'dark' : 'light')
    }
    .width('100%')
    .padding({ left: 14, right: 14, top: 14, bottom: 12 })
    .borderRadius(24)
    .backgroundColor(Light.SURFACE)
    .border({ width: 0.5, color: Light.CARD_BORDER })
    .shadow({ radius: 24, color: Light.SHADOW_SOFT, offsetX: 0, offsetY: 10 })
    .onAppear(() => {
      this.syncEffortStarTimer();
    })
    .onDisAppear(() => {
      this.stopEffortStarTimer();
      this.effortStarCanvasReady = false;
    })
  }

  @Builder
  ModelSliderPage() {
    Scroll() {
      Column({ space: 10 }) {
        if (this.modelPickModel.length > 0) {
          this.EffortSliderCard()
        }
      }
      .width('100%')
      .padding({ left: 16, right: 16, bottom: 20 })
    }
    .width('100%')
    .height('100%')
    .align(Alignment.TopStart)
    .scrollBar(BarState.Off)
  }

  @Builder
  ModelOptionRowTabBar(model: ModelOption) {
    Row({ space: 12 }) {
      Text(model.modelName.length > 0 ? model.modelName : model.modelId)
        .fontSize(16)
        .fontWeight(600)
        .fontColor(this.isModelRowSelected(model) ? Light.ACCENT : Light.TEXT)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1)

      if (this.isDefaultModelOption(model)) {
        Text('默认')
          .fontSize(12)
          .fontWeight(600)
          .fontColor(Light.ACCENT)
          .padding({ left: 9, right: 9, top: 4, bottom: 4 })
          .borderRadius(11)
          .backgroundColor(isNativeDark() ? '#24365E' : '#E6EEFF')
      }
    }
    .width('100%')
    .height(58)
    .padding({ left: 18, right: 16 })
    .linearGradient({
      angle: 120,
      colors: this.isModelRowSelected(model)
        ? (isNativeDark()
          ? [['#1C2A45', 0], ['#25213D', 1]]
          : [['#EFF5FF', 0], ['#F5F1FF', 1]])
        : (isNativeDark()
          ? [['#181A21', 0], ['#181A21', 1]]
          : [['#FFFFFF', 0], ['#FFFFFF', 1]])
    })
    .accessibilityText(`${model.modelName.length > 0 ? model.modelName : model.modelId}，${model.providerName.length > 0 ? model.providerName : model.provider}`)
    .stateStyles({ pressed: { .opacity(0.65) } })
    .animation({ duration: 120, curve: Curve.EaseOut })
    .onClick(() => { this.pickModel(model); })
  }

  @Builder
  ModelOptionRow(model: ModelOption, last: boolean) {
    Column() {
      this.ModelOptionRowTabBar(model)

      if (!last) {
        Divider()
          .color(isNativeDark() ? '#14FFFFFF' : '#0B0F172A')
          .strokeWidth(0.8)
          .margin({ left: 18, right: 18 })
      }
    }
    .width('100%')
  }

  @Builder
  ModelListPage() {
    Scroll() {
      Column({ space: 16 }) {
        if (this.snap.models.length === 0) {
          WebEmptyCard(WebUiGlyph.MODEL, '暂无可用模型', '模型目录会在连接 Host 后自动读取。')
        } else {
          ForEach(this.modelProviderGroups(), (group: ModelProviderGroup) => {
            Column({ space: 8 }) {
              Text(group.label)
                .fontSize(12)
                .fontWeight(600)
                .fontColor(Light.TEXT_SECONDARY)
                .padding({ left: 4 })

              Column() {
                ForEach(group.models, (model: ModelOption, index: number) => {
                  this.ModelOptionRow(model, index === group.models.length - 1)
                }, (model: ModelOption) => `pick:${group.key}/${model.provider}/${model.modelId}`)
              }
              .width('100%')
              .borderRadius(RADIUS_CARD)
              .clip(true)
              .backgroundColor(Light.SURFACE_ELEVATED)
              .border({ width: 0.8, color: Light.BORDER })
              .shadow({ radius: 18, color: Light.SHADOW_SOFT, offsetX: 0, offsetY: 6 })
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start)
          }, (group: ModelProviderGroup) => `provider:${group.key}`)
        }
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 2, bottom: 20 })
    }
    .width('100%')
    .height('100%')
    .align(Alignment.TopStart)
    .scrollBar(BarState.Off)
  }

  @Builder
  ModelSheetContent() {
    Stack({ alignContent: Alignment.TopStart }) {
      Column() {
        this.ModelSliderPage()
      }
      .width('100%')
      .height('100%')
      .translate({ x: this.modelPickShowList ? '-28%' : '0%' })
      .scale({
        x: this.modelPickShowList ? 0.96 : 1,
        y: this.modelPickShowList ? 0.96 : 1
      })
      .opacity(this.modelPickShowList ? 0 : 1)
      .animation({ duration: 380, curve: curves.springMotion(0.34, 0.86) })
      .hitTestBehavior(this.modelPickShowList ? HitTestMode.BLOCK_DESCENDANTS : HitTestMode.Default)

      Column() {
        this.ModelListPage()
      }
      .width('100%')
      .height('100%')
      .translate({ x: this.modelPickShowList ? '0%' : '28%' })
      .scale({
        x: this.modelPickShowList ? 1 : 0.96,
        y: this.modelPickShowList ? 1 : 0.96
      })
      .opacity(this.modelPickShowList ? 1 : 0)
      .animation({ duration: 380, curve: curves.springMotion(0.34, 0.86) })
      .hitTestBehavior(this.modelPickShowList ? HitTestMode.Default : HitTestMode.BLOCK_DESCENDANTS)
    }
    .width('100%')
    .layoutWeight(1)
    .clip(true)
  }

  private permissionCanEdit(): boolean {
    if (this.permissionTarget === 'session') {
      return this.snap.selectedSessionId.length > 0 && this.permissionOptionsFor('session').length > 0;
    }
    if (this.permissionTarget === 'new') {
      return this.permissionOptionsFor('new').length > 0;
    }
    return this.snap.permissionDefaultPresent && this.snap.permissionDefaultWritable;
  }

  private isPermissionDraft(opt: PermissionOption): boolean {
    return opt.value === this.permissionDraftValue();
  }

  private isDefaultPermission(opt: PermissionOption): boolean {
    return opt.value === this.permissionCurrentFor('default');
  }

  @Builder
  PermissionOptionRow(opt: PermissionOption, last: boolean) {
    Column() {
      Row({ space: 8 }) {
        Text(permissionLabelOf(opt.value, [opt]))
          .fontSize(16)
          .fontWeight(600)
          .fontColor(this.isPermissionDraft(opt) ? Light.ACCENT : Light.TEXT)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)
        if (this.isDefaultPermission(opt)) {
          Text('默认')
            .fontSize(12)
            .fontWeight(600)
            .fontColor(Light.ACCENT)
            .padding({ left: 9, right: 9, top: 4, bottom: 4 })
            .borderRadius(11)
            .backgroundColor(Light.ACCENT_BADGE_BG)
        }
      }
      .width('100%')
      .height(58)
      .padding({ left: 18, right: 16 })
      .linearGradient({
        angle: 120,
        colors: this.isPermissionDraft(opt)
          ? (this.nativeDark
            ? [['#1C2A45', 0], ['#25213D', 1]]
            : [['#EFF5FF', 0], ['#F5F1FF', 1]])
          : (this.nativeDark
            ? [['#181A21', 0], ['#181A21', 1]]
            : [['#FFFFFF', 0], ['#FFFFFF', 1]])
      })
      .opacity(this.permissionCanEdit() ? 1 : 0.55)
      .stateStyles({ pressed: { .opacity(0.65) } })
      .animation({ duration: 120, curve: Curve.EaseOut })
      .onClick(() => { this.choosePermission(opt.value); })

      if (!last) {
        Divider()
          .color(Light.HAIRLINE)
          .strokeWidth(0.8)
          .margin({ left: 18, right: 18 })
      }
    }
    .width('100%')
  }

  @Builder
  PermissionDefaultTabBar() {
    Column() {
      Button() {
        Row({ space: 8 }) {
          if (this.permissionBusy) {
            LoadingProgress()
              .width(18)
              .height(18)
              .color(Color.White)
          } else if (this.permissionDone) {
            SymbolGlyph($r('sys.symbol.checkmark'))
              .fontSize(15)
              .fontColor([Light.SUCCESS])
          }
          Text(this.permissionBusy ? '处理中' : (this.permissionDone ? '设置成功' : '设为默认'))
            .fontSize(15)
            .fontWeight(600)
            .fontColor(this.permissionDone ? Light.SUCCESS : Color.White)
        }
        .height('100%')
        .alignItems(VerticalAlign.Center)
        .justifyContent(FlexAlign.Center)
      }
        .height(50)
        .width('100%')
        .padding(0)
        .backgroundColor(this.permissionDone
          ? (this.nativeDark ? '#332F9E63' : '#CCEAF6EF')
          : Color.Transparent)
        .systemMaterial(this.permissionDone
          ? undefined
          : actionButtonMaterial(this.systemAccentTint()))
        .enabled(this.permissionCanEdit() && !this.permissionBusy)
        .opacity(this.permissionCanEdit() ? 1 : 0.55)
        .onClick(() => {
          this.onPermissionDefaultClick();
        })
    }
    .width('100%')
    .height('100%')
    .padding({ left: 16, right: 16, top: 8, bottom: 6 })
    .justifyContent(FlexAlign.Center)
  }

  /** 与「选择模型」同款的底部「设为默认」沉浸光感按钮。 */
  @Builder
  PermissionDefaultButton() {
    HdsTabs() {
      TabContent() {
      }
      .tabBar(this.PermissionDefaultTabBar())
    }
    .width('100%')
    .height(72)
    .vertical(false)
    .barPosition(BarPosition.End)
    .barHeight(72)
    .barBackgroundColor(Color.Transparent)
    .barBackgroundBlurStyle(BlurStyle.NONE)
    .transition(TransitionEffect.OPACITY.animation({ duration: 260, curve: Curve.EaseOut })
      .combine(TransitionEffect.translate({ x: 64, y: 12 }).animation({
        duration: 320,
        curve: curves.springMotion(0.34, 0.86)
      })))
  }

  @Builder
  PermissionDefaultPage() {
    Scroll() {
      Column({ space: 12 }) {
        if (this.permissionNote.length > 0) {
          Row({ space: 8 }) {
            SymbolGlyph($r('sys.symbol.lightbulb'))
              .fontSize(15)
              .fontColor([Light.ACCENT])
            Text(this.permissionNote)
              .fontSize(12)
              .lineHeight(18)
              .fontColor(Light.TEXT_SECONDARY)
              .layoutWeight(1)
          }
          .width('100%')
          .padding(12)
          .borderRadius(RADIUS_TILE)
          .backgroundColor(Light.ACCENT_SOFT_2)
          .alignItems(VerticalAlign.Top)
          .transition(TransitionEffect.OPACITY.animation({ duration: 220, curve: Curve.EaseOut })
            .combine(TransitionEffect.translate({ y: 8 }).animation({
              duration: 280,
              curve: curves.springMotion(0.36, 0.86)
            })))
        }
        if (this.snap.permissionError.length > 0) {
          Row({ space: 8 }) {
            SymbolGlyph($r('sys.symbol.exclamationmark_circle'))
              .fontSize(15)
              .fontColor([Light.DANGER])
            Text(this.snap.permissionError)
              .fontSize(12)
              .lineHeight(18)
              .fontColor(Light.DANGER)
              .layoutWeight(1)
          }
          .width('100%')
          .padding(12)
          .borderRadius(RADIUS_TILE)
          .backgroundColor(Light.DANGER_SOFT)
          .alignItems(VerticalAlign.Top)
        }
        if (this.permissionTarget === 'default' && !this.snap.connected
          && this.permissionOptionsFor('default').length > 0) {
          Row({ space: 8 }) {
            SymbolGlyph($r('sys.symbol.lightbulb'))
              .fontSize(15)
              .fontColor([Light.ACCENT])
            Text('Host 尚未连接，当前展示上次缓存的权限选项；连接完成后可修改新会话默认权限。')
              .fontSize(12)
              .lineHeight(18)
              .fontColor(Light.TEXT_SECONDARY)
              .layoutWeight(1)
          }
          .width('100%')
          .padding(12)
          .borderRadius(RADIUS_TILE)
          .backgroundColor(Light.ACCENT_SOFT_2)
          .alignItems(VerticalAlign.Top)
        }
        if (this.permissionTarget === 'default' && this.snap.connected
          && (!this.snap.permissionDefaultPresent || !this.snap.permissionDefaultWritable)) {
          Row({ space: 8 }) {
            SymbolGlyph($r('sys.symbol.exclamationmark_circle'))
              .fontSize(15)
              .fontColor([Light.WARNING])
            Text(!this.snap.permissionDefaultPresent
              ? 'Host 没有报告 permission 设置命名空间，当前无法修改新会话默认权限。'
              : 'Host 当前不接受修改新会话默认权限。')
              .fontSize(12)
              .lineHeight(18)
              .fontColor(Light.TEXT_SECONDARY)
              .layoutWeight(1)
          }
          .width('100%')
          .padding(12)
          .borderRadius(RADIUS_TILE)
          .backgroundColor(Light.WARNING_SOFT)
          .alignItems(VerticalAlign.Top)
        }
        if (this.permissionTarget === 'session' && this.snap.selectedSessionId.length === 0) {
          Row({ space: 8 }) {
            SymbolGlyph($r('sys.symbol.exclamationmark_circle'))
              .fontSize(15)
              .fontColor([Light.WARNING])
            Text('请先选择一个会话后再设置当前会话权限。')
              .fontSize(12)
              .lineHeight(18)
              .fontColor(Light.TEXT_SECONDARY)
              .layoutWeight(1)
          }
          .width('100%')
          .padding(12)
          .borderRadius(RADIUS_TILE)
          .backgroundColor(Light.WARNING_SOFT)
          .alignItems(VerticalAlign.Top)
        }

        if (this.permissionOptionsFor(this.permissionTarget).length === 0) {
          Column({ space: 12 }) {
            WebEmptyCard(WebUiGlyph.SHIELD, '暂无权限选项', '权限预设目录会在连接 Host 后自动读取。')
            Button('重新读取权限目录')
              .fontSize(13)
              .fontWeight(600)
              .height(44)
              .width('100%')
              .backgroundColor(Light.ACCENT_SOFT)
              .fontColor(Light.ACCENT)
              .clickEffect({ level: ClickEffectLevel.LIGHT, scale: PRESS_SCALE_SMALL })
              .onClick(() => {
                this.hub.refreshPermissionCatalog().catch((_err: Object) => {});
              })
          }
          .width('100%')
        } else {
          Column() {
            ForEach(this.permissionOptionsFor(this.permissionTarget), (opt: PermissionOption, index: number) => {
              this.PermissionOptionRow(opt, index === this.permissionOptionsFor(this.permissionTarget).length - 1)
            }, (opt: PermissionOption) => `permission:${opt.value}`)
          }
          .width('100%')
          .borderRadius(RADIUS_CARD)
          .clip(true)
          .backgroundColor(Light.SURFACE_ELEVATED)
          .border({ width: 0.8, color: Light.BORDER })
          .shadow({ radius: 18, color: Light.SHADOW_SOFT, offsetX: 0, offsetY: 6 })
          .opacity(this.sheetReveal ? 1 : 0)
          .translate({ y: this.sheetReveal ? 0 : 16 })
          .animation({ duration: 420, delay: 60, curve: curves.springMotion(0.36, 0.86) })
        }
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 2, bottom: 20 })
    }
    .width('100%')
    .height('100%')
    .align(Alignment.TopStart)
    .scrollBar(BarState.Off)
    .onAppear(() => {
      this.startSheetReveal();
    })
    .onDisAppear(() => {
      this.stopSheetReveal();
    })
  }

  @Builder
  PermissionConfirmTabBar() {
    Column() {
      Row({ space: 10 }) {
        Button() {
          Text(this.permissionConfirmCancelLabel())
            .fontSize(15)
            .fontWeight(600)
            .fontColor(this.nativeDark ? Light.TEXT : '#1F2937')
        }
          .height(50)
          .layoutWeight(1)
          .padding(0)
          .backgroundColor(Color.Transparent)
          .systemMaterial(actionButtonMaterial(this.systemNeutralTint()))
          .enabled(!this.permissionBusy)
          .opacity(this.permissionBusy ? 0.5 : 1)
          .onClick(() => {
            this.cancelPermissionConfirm();
          })

        Button() {
          Row({ space: 8 }) {
            if (this.permissionBusy) {
              LoadingProgress()
                .width(18)
                .height(18)
                .color(Color.White)
            }
            Text(this.permissionBusy ? '处理中' : this.permissionConfirmEnableLabel())
              .fontSize(15)
              .fontWeight(600)
              .fontColor(Color.White)
          }
          .height('100%')
          .alignItems(VerticalAlign.Center)
          .justifyContent(FlexAlign.Center)
        }
          .height(50)
          .layoutWeight(1)
          .padding(0)
          .backgroundColor(Color.Transparent)
          .systemMaterial(actionButtonMaterial(this.systemDangerTint()))
          .enabled(this.permissionAck && !this.permissionBusy)
          .opacity(this.permissionAck ? (this.permissionBusy ? 0.86 : 1) : 0.55)
          .onClick(() => {
            this.applyPermission(this.permissionPending).catch((_err: Object) => {});
          })
      }
      .width('100%')
      .height('100%')
      .padding({ left: 16, right: 16, top: 8, bottom: 6 })
      .alignItems(VerticalAlign.Center)
    }
    .width('100%')
    .height('100%')
  }

  /** 完全权限确认子页底部的两个材质按钮，同样交给 HdsTabs 底栏承载系统沉浸光感。 */
  @Builder
  PermissionConfirmButtonBar() {
    HdsTabs() {
      TabContent() {
      }
      .tabBar(this.PermissionConfirmTabBar())
    }
    .width('100%')
    .height(72)
    .vertical(false)
    .barPosition(BarPosition.End)
    .barHeight(72)
    .barBackgroundColor(Color.Transparent)
    .barBackgroundBlurStyle(BlurStyle.NONE)
    .transition(TransitionEffect.OPACITY.animation({ duration: 260, curve: Curve.EaseOut })
      .combine(TransitionEffect.translate({ x: 64, y: 12 }).animation({
        duration: 320,
        curve: curves.springMotion(0.34, 0.86)
      })))
  }

  @Builder
  PermissionConfirmPage() {
    Scroll() {
      Column({ space: 14 }) {
        Column({ space: 16 }) {
          Row({ space: 12 }) {
            Stack({ alignContent: Alignment.Center }) {
              SymbolGlyph($r('sys.symbol.exclamationmark_circle'))
                .fontSize(22)
                .fontColor([Light.WARNING])
            }
            .width(46)
            .height(46)
            .borderRadius(23)
            .backgroundColor(this.nativeDark ? '#33F2A45E' : '#26D9772A')

            Text(this.permissionConfirmTitle())
              .fontSize(18)
              .fontWeight(700)
              .fontColor(Light.TEXT)
              .lineHeight(24)
              .layoutWeight(1)
          }
          .width('100%')
          .alignItems(VerticalAlign.Center)

          Text(this.permissionConfirmDescription())
            .fontSize(13)
            .lineHeight(21)
            .fontColor(Light.TEXT_SECONDARY)
            .width('100%')

          Row({ space: 10 }) {
            Stack({ alignContent: Alignment.Center }) {
              SymbolGlyph($r('sys.symbol.checkmark_circle'))
                .fontSize(19)
                .fontColor([Light.ACCENT])
                .scale({ x: this.permissionAck ? 1 : 0.55, y: this.permissionAck ? 1 : 0.55 })
                .opacity(this.permissionAck ? 1 : 0)
                .animation({ duration: 220, curve: curves.springMotion(0.34, 0.78) })
            }
            .width(21)
            .height(21)
            .borderRadius(10.5)
            .border({
              width: this.permissionAck ? 0 : 1.5,
              color: this.permissionAck ? Light.ACCENT : Light.TEXT_TERTIARY
            })
            Text(this.permissionConfirmAckLabel())
              .fontSize(13)
              .lineHeight(19)
              .fontWeight(500)
              .fontColor(Light.TEXT)
              .layoutWeight(1)
          }
          .width('100%')
          .padding({ left: 13, right: 13, top: 13, bottom: 13 })
          .borderRadius(RADIUS_TILE)
          .backgroundColor(Light.FIELD_BG)
          .border({
            width: 0.8,
            color: this.permissionAck ? (this.nativeDark ? '#4D7AA7FF' : '#804F7FE0') : Light.BORDER
          })
          .alignItems(VerticalAlign.Center)
          .stateStyles({ pressed: { .opacity(0.65) } })
          .onClick(() => {
            if (!this.permissionBusy) {
              this.permissionAck = !this.permissionAck;
            }
          })
          .animation({ duration: 240, curve: curves.springMotion(0.34, 0.82) })

          if (this.permissionNote.length > 0) {
            Row({ space: 7 }) {
              SymbolGlyph($r('sys.symbol.exclamationmark_circle'))
                .fontSize(14)
                .fontColor([Light.DANGER])
              Text(this.permissionNote)
                .fontSize(12)
                .lineHeight(18)
                .fontColor(Light.DANGER)
                .layoutWeight(1)
            }
            .width('100%')
            .alignItems(VerticalAlign.Top)
            .transition(TransitionEffect.OPACITY.animation({ duration: 200, curve: Curve.EaseOut }))
          }
        }
        .width('100%')
        .padding({ left: 20, right: 20, top: 20, bottom: 20 })
        .borderRadius(26)
        .backgroundColor(Light.SURFACE_ELEVATED)
        .border({ width: 0.8, color: Light.BORDER })
        .shadow({ radius: 20, color: Light.SHADOW_SOFT, offsetX: 0, offsetY: 8 })
        .alignItems(HorizontalAlign.Start)
        .opacity(this.sheetReveal ? 1 : 0)
        .translate({ y: this.sheetReveal ? 0 : 12 })
        .animation({ duration: 380, delay: 40, curve: curves.springMotion(0.36, 0.86) })
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 2, bottom: 20 })
    }
    .width('100%')
    .height('100%')
    .align(Alignment.TopStart)
    .scrollBar(BarState.Off)
  }
  /** 主页面与完全权限确认子页横向滑入滑出，交互与模型列表子页一致。 */
  @Builder
  PermissionSheetContent() {
    Stack({ alignContent: Alignment.TopStart }) {
      Column() {
        this.PermissionDefaultPage()
      }
      .width('100%')
      .height('100%')
      .translate({ x: this.permissionConfirmOpen ? '-28%' : '0%' })
      .scale({
        x: this.permissionConfirmOpen ? 0.96 : 1,
        y: this.permissionConfirmOpen ? 0.96 : 1
      })
      .opacity(this.permissionConfirmOpen ? 0 : 1)
      .animation({ duration: 380, curve: curves.springMotion(0.34, 0.86) })
      .hitTestBehavior(this.permissionConfirmOpen
        ? HitTestMode.BLOCK_DESCENDANTS : HitTestMode.Default)

      Column() {
        this.PermissionConfirmPage()
      }
      .width('100%')
      .height('100%')
      .translate({ x: this.permissionConfirmOpen ? '0%' : '28%' })
      .scale({
        x: this.permissionConfirmOpen ? 1 : 0.96,
        y: this.permissionConfirmOpen ? 1 : 0.96
      })
      .opacity(this.permissionConfirmOpen ? 1 : 0)
      .animation({ duration: 380, curve: curves.springMotion(0.34, 0.86) })
      .hitTestBehavior(this.permissionConfirmOpen
        ? HitTestMode.Default : HitTestMode.BLOCK_DESCENDANTS)
    }
    .width('100%')
    .layoutWeight(1)
    .clip(true)
  }
  @Builder
  ComposerTile(index: number, kind: string, label: string, desc: string) {
    Column({ space: 5 }) {
      Stack({ alignContent: Alignment.Center }) {
        if (kind === 'file') {
          SymbolGlyph($r('sys.symbol.doc_text'))
            .fontSize(20)
            .fontColor([Light.ACCENT])
        } else if (kind === 'image') {
          SymbolGlyph($r('sys.symbol.picture'))
            .fontSize(20)
            .fontColor([Light.ACCENT])
        } else {
          SymbolGlyph($r('sys.symbol.camera'))
            .fontSize(20)
            .fontColor([Light.ACCENT])
        }
      }
      .width(44)
      .height(44)
      .borderRadius(15)
      .backgroundColor(Light.ACCENT_SOFT)
      .border({ width: 0.5, color: this.nativeDark ? '#334F7FE0' : '#1F2A5CE6' })

      Text(label)
        .fontSize(14)
        .fontWeight(600)
        .fontColor(Light.TEXT)
        .maxLines(1)
      Text(desc)
        .fontSize(12)
        .fontColor(Light.TEXT_TERTIARY)
        .maxLines(1)
    }
    .layoutWeight(1)
    .height(112)
    .justifyContent(FlexAlign.Center)
    .alignItems(HorizontalAlign.Center)
    .borderRadius(20)
    .backgroundColor(Light.SURFACE_ALT)
    .systemMaterial(tintedMaterial('thin', true, Light.GLASS_FILL, false))
    .border({ width: 0.5, color: Light.TILE_BORDER })
    .shadow({ radius: 12, color: Light.SHADOW_SOFT, offsetX: 0, offsetY: 4 })
    .clickEffect({ level: ClickEffectLevel.LIGHT, scale: PRESS_SCALE_SMALL })
    .opacity(this.composerRevealOpacity(index))
    .translate({ y: this.composerRevealOffset(index) })
    .animation({ duration: 360, curve: curves.springMotion(0.36, 0.86) })
    .onClick(() => {
      if (kind === 'commands') {
        this.startComposerReveal();
      } else {
        this.pickHomeStaged(kind).catch((_err: Object) => {});
      }
    })
  }

  @Builder
  ComposerActionRow(index: number, kind: string, label: string, desc: string) {
    Row({ space: 11 }) {
      Stack({ alignContent: Alignment.Center }) {
        if (kind === 'plan') {
          WebUiIcon({ glyph: WebUiGlyph.PLAN, iconSize: 18, color: this.homeInput.plan ? Light.ACCENT : Light.TEXT_SECONDARY, strokeWidth: 1.15 })
        } else if (kind === 'goal') {
          WebUiIcon({ glyph: WebUiGlyph.GOAL, iconSize: 18, color: this.homeInput.goal.length > 0 ? Light.ACCENT : Light.TEXT_SECONDARY, strokeWidth: 1.15 })
        } else {
          SymbolGlyph($r('sys.symbol.code'))
            .fontSize(18)
            .fontColor([Light.TEXT_SECONDARY])
        }
      }
      .width(40)
      .height(40)
      .borderRadius(RADIUS_PILL)
      .backgroundColor(kind === 'plan' && this.homeInput.plan
        || kind === 'goal' && this.homeInput.goal.length > 0 ? Light.ACCENT_SOFT : Light.TILE_BG)
      .animation({ duration: 240, curve: Curve.EaseOut })

      Column({ space: 2 }) {
        Text(label)
          .fontSize(14)
          .fontWeight(600)
          .fontColor(Light.TEXT)
        Text(desc)
          .fontSize(12)
          .fontColor(Light.TEXT_SECONDARY)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1)

      if (kind === 'plan') {
        Text(this.homeInput.plan ? '已开启' : '关闭')
          .fontSize(12)
          .fontWeight(600)
          .fontColor(this.homeInput.plan ? Light.ACCENT : Light.TEXT_TERTIARY)
          .padding({ left: 10, right: 10, top: 5, bottom: 5 })
          .borderRadius(12)
          .backgroundColor(this.homeInput.plan ? Light.ACCENT_SOFT : Light.SURFACE_ALT)
          .animation({ duration: 220, curve: Curve.EaseOut })
      } else {
        SymbolGlyph($r('sys.symbol.chevron_right'))
          .fontSize(13)
          .fontColor([Light.TEXT_TERTIARY])
      }
    }
    .width('100%')
    .height(58)
    .padding({ left: 10, right: 10 })
    .borderRadius(17)
    .backgroundColor(Light.SURFACE_ALT)
    .systemMaterial(tintedMaterial('thin', true, Light.GLASS_FILL, false))
    .border({ width: 0.5, color: Light.TILE_BORDER })
    .alignItems(VerticalAlign.Center)
    .stateStyles({ pressed: { .opacity(0.65) } })
    .opacity(this.composerRevealOpacity(index))
    .translate({ y: this.composerRevealOffset(index) })
    .animation({ duration: 360, curve: curves.springMotion(0.36, 0.86) })
    .onClick(() => {
      if (kind === 'plan') {
        this.toggleHomePlanNext();
      } else if (kind === 'goal') {
        this.openHomeGoalEditor();
      }
    })
  }

  @Builder
  ComposerMenuSheetContent() {
    Column({ space: 12 }) {
      Text('添加内容')
        .fontSize(12)
        .fontWeight(600)
        .letterSpacing(0.5)
        .fontColor(Light.TEXT_SECONDARY)
        .width('100%')
      Row({ space: 10 }) {
        this.ComposerTile(0, 'file', '文件', '任意格式')
        this.ComposerTile(1, 'image', '图片', '从相册选择')
        this.ComposerTile(2, 'photo', '拍照', '相机拍摄')
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)

      Text('会话指令')
        .fontSize(12)
        .fontWeight(600)
        .letterSpacing(0.5)
        .fontColor(Light.TEXT_SECONDARY)
        .width('100%')
        .margin({ top: 2 })
      Column({ space: 8 }) {
        this.ComposerActionRow(3, 'plan', '计划模式',
          this.homeInput.plan ? '新会话会先制定计划再执行' : '先规划步骤，再开始执行')
        this.ComposerActionRow(4, 'goal', '目标',
          this.homeInput.goal.length > 0 ? `已设定：${this.homeInput.goal}` : '设定新会话的长期目标')
      }
      .width('100%')
    }
    .width('100%')
    .padding({ left: 16, right: 16, bottom: 20 })
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  HomeGoalSheetContent() {
    Column({ space: 14 }) {
      Row({ space: 11 }) {
        Stack({ alignContent: Alignment.Center }) {
          WebUiIcon({ glyph: WebUiGlyph.GOAL, iconSize: 20, color: Light.ACCENT, strokeWidth: 1.15 })
        }
        .width(42)
        .height(42)
        .borderRadius(RADIUS_PILL)
        .backgroundColor(Light.ACCENT_SOFT)
        Column({ space: 2 }) {
          Text(this.editingGoalId ? this.goalStateLabel() : $r('app.string.chat_goal_label'))
            .fontSize(14)
            .fontWeight(600)
            .fontColor(Light.TEXT)
          Text(this.goalEditorStale() ? $r('app.string.mobile_goal_stale')
            : this.editingGoalId && this.goalExhausted() ? $r('app.string.mobile_goal_exhausted')
            : this.editingGoalId ? (this.snap.goalBlockedReason || $r('app.string.mobile_goal_round_count', this.snap.goalRoundsStarted))
            : this.sheet === 'sessionGoal' ? $r('app.string.mobile_add_goal_current') : '目标会附加到新会话，Agent 会围绕它持续推进')
            .fontSize(12)
            .fontColor(Light.TEXT_SECONDARY)
            .maxLines(2)
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1)
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)

      TextArea({ text: $$this.homeGoalDraft, placeholder: '例如：持续优化移动端性能与交互体验' })
        .enabled(!this.sessionGoalBusy && !this.goalEditorStale())
        .fontSize(15)
        .lineHeight(22)
        .fontColor(Light.TEXT)
        .placeholderColor(Light.TEXT_TERTIARY)
        .backgroundColor(Light.SURFACE_ALT)
        .borderRadius(18)
        .border({ width: 0.5, color: Light.TILE_BORDER })
        .padding(14)
        .height(108)
        .width('100%')

      Row({ space: 12 }) {
        Text($r('app.string.mobile_goal_rounds'))
          .fontSize(14)
          .fontColor(Light.TEXT)
        Blank()
        TextInput({ text: this.goalRoundsDraft, placeholder: $r('app.string.mobile_goal_rounds_hint') })
          .type(InputType.Number)
          .maxLength(16)
          .fontSize(14)
          .fontColor(Light.TEXT)
          .placeholderColor(Light.TEXT_TERTIARY)
          .textAlign(TextAlign.End)
          .width(154)
          .height(40)
          .backgroundColor(Light.SURFACE_ALT)
          .enabled(!this.sessionGoalBusy && !this.goalEditorStale())
          .onChange((value: string): void => { this.goalRoundsDraft = value; })
      }
      .width('100%')
      if (!this.goalRoundsValid()) {
        Text($r('app.string.mobile_goal_invalid'))
          .fontSize(12)
          .fontColor(Light.DANGER)
          .width('100%')
      }
      if (this.sheet === 'sessionGoal' && this.editingGoalId.length > 0 && this.snap.goalPhase !== 'complete') {
        Row({ space: 10 }) {
          Button(this.goalToggleLabel())
            .fontColor(Light.ACCENT)
            .backgroundColor(this.materialSupported ? Color.Transparent : Light.ACCENT_SOFT)
            .systemMaterial(tintedMaterial('thin', true, Light.GLASS_FILL, true,
              topControlLightColor(this.nativeDark)))
            .fontSize(14)
            .height(44)
            .layoutWeight(1)
            .accessibilityDescription(this.goalToggleHint())
            .enabled(this.goalToggleEnabled())
            .opacity(this.goalToggleEnabled() ? 1 : 0.4)
            .clickEffect({ level: ClickEffectLevel.LIGHT, scale: PRESS_SCALE_SMALL })
            .onClick((): void => {
              this.submitSessionGoal(this.canResumeGoal() ? 'resume' : 'pause').catch((_err: Object) => {});
            })
          Button($r('app.string.mobile_goal_clear'))
            .fontColor(Light.DANGER)
            .backgroundColor(this.materialSupported ? Color.Transparent : Light.SURFACE_ALT)
            .systemMaterial(tintedMaterial('thin', true, Light.GLASS_FILL, true,
              topControlLightColor(this.nativeDark)))
            .fontSize(14)
            .height(44)
            .layoutWeight(1)
            .clickEffect({ level: ClickEffectLevel.LIGHT, scale: PRESS_SCALE_SMALL })
            .onClick((): void => { this.confirmClearGoal(); })
        }
        .enabled(!this.sessionGoalBusy && !this.goalEditorStale() && !this.goalWriteBlockedLocal())
        .width('100%')
      }

      Button() {
        Row({ space: 8 }) {
          SymbolGlyph($r('sys.symbol.checkmark'))
            .fontSize(15)
            .fontColor([Light.ON_ACCENT])
          Text(this.editingGoalId ? $r('app.string.mobile_goal_update') : $r('app.string.mobile_goal_set'))
            .fontSize(15)
            .fontWeight(600)
            .fontColor(Light.ON_ACCENT)
        }
        .height('100%')
        .alignItems(VerticalAlign.Center)
      }
      .height(50)
      .width('100%')
      .padding(0)
      .backgroundColor(Light.ACCENT)
      .systemMaterial(tintedMaterial('thick', true,
        this.nativeDark ? '#997AA7FF' : '#992A5CE6', true))
      .shadow({ radius: 18, color: Light.SHADOW_CARD, offsetX: 0, offsetY: 6 })
      .enabled(!this.sessionGoalBusy && !this.goalEditorStale() && this.homeGoalDraft.trim().length > 0 && this.goalRoundsValid())
      .opacity(this.homeGoalDraft.trim().length > 0 && this.goalRoundsValid() ? 1 : 0.4)
      .clickEffect({ level: ClickEffectLevel.LIGHT, scale: PRESS_SCALE_SMALL })
      .onClick(() => {
        if (this.sheet === 'sessionGoal') {
          this.submitSessionGoal().catch((_err: Object) => {});
        } else {
          this.submitHomeGoal();
        }
      })
    }
    .width('100%')
    .padding({ left: 16, right: 16, bottom: 20 })
    .alignItems(HorizontalAlign.Center)
    .transition(TransitionEffect.OPACITY.animation({ duration: 220, curve: Curve.EaseOut })
      .combine(TransitionEffect.translate({ x: 24 }).animation({
        duration: 300,
        curve: curves.springMotion(0.34, 0.86)
      })))
  }

  @Builder
  CommandSheetContent() {
    Scroll() {
      Column({ space: 8 }) {
        ForEach(this.localCommandItems(), (cmd: CommandCandidate) => {
          Row({ space: 10 }) {
            Stack({ alignContent: Alignment.Center }) {
              SymbolGlyph($r('sys.symbol.code'))
                .fontSize(16)
                .fontColor([Light.ACCENT])
            }
            .width(36)
            .height(36)
            .borderRadius(12)
            .backgroundColor(Light.ACCENT_SOFT)
            Column({ space: 3 }) {
              Text(`${cmd.name}${cmd.args.length > 0 ? ' ' + cmd.args : ''}`)
                .fontSize(14)
                .fontWeight(FontWeight.Medium)
                .fontColor(Light.TEXT)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
              if (cmd.detail.length > 0) {
                Text(cmd.detail)
                  .fontSize(12)
                  .lineHeight(17)
                  .fontColor(Light.TEXT_SECONDARY)
                  .maxLines(2)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
              }
            }
            .alignItems(HorizontalAlign.Start)
            .layoutWeight(1)
            SymbolGlyph($r('sys.symbol.chevron_right'))
              .fontSize(13)
              .fontColor([Light.TEXT_TERTIARY])
          }
          .width('100%')
          .padding(12)
          .borderRadius(RADIUS_TILE)
          .backgroundColor(Light.SURFACE_ALT)
          .stateStyles({ pressed: { .opacity(0.65) } })
          .animation({ duration: 120, curve: Curve.EaseOut })
          .onClick(() => { this.chooseCommand(cmd); })
        }, (cmd: CommandCandidate) => `${cmd.name}|${cmd.args}|${cmd.definitionId ?? ''}|${cmd.detail}`)
      }
      .width('100%')
      .padding({ left: 16, right: 16, bottom: 20 })
    }
    .width('100%')
    .layoutWeight(1)
    .align(Alignment.TopStart)
    .scrollBar(BarState.Off)
  }

  private workspaceLabelOfSelected(): string {
    const selected: SessionListItem | undefined = this.selectedSession();
    return selected !== undefined ? sessionCwdLabel(selected.cwd) : '当前会话';
  }

  @Builder
  ChildAgentPanel() {
    List({ space: 8 }) {
      ListItem() {
        Text($r('app.string.mobile_agent_return_hint'))
          .fontSize(13)
          .lineHeight(19)
          .fontColor(Light.TEXT_SECONDARY)
          .padding({ left: 5, right: 5 })
      }
      ForEach(this.currentChildren(), (item: SubagentRosterRow) => {
        ListItem() {
          Row({ space: 11 }) {
            SymbolGlyph($r('sys.symbol.person'))
              .fontSize(19)
              .fontColor([item.state === SubagentRowState.RUNNING ? Light.SUCCESS : Light.ACCENT])
            Column({ space: 4 }) {
              Text(item.title || item.name || $r('app.string.mobile_agent_title'))
                .fontSize(15)
                .fontColor(Light.TEXT)
                .fontWeight(FontWeight.Medium)
                .maxLines(3)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
              Text(item.mode === 'external' ? $r('app.string.mobile_agent_external') :
                subagentModeLabel(item.mode) + '  ' + subagentMetaLabel(item.durationMs, item.tokensTotal))
                .fontSize(12)
                .fontColor(Light.TEXT_SECONDARY)
                .maxLines(2)
            }
            .layoutWeight(1)
            .alignItems(HorizontalAlign.Start)
            if (item.mode !== 'external') {
              SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(12).fontColor([Light.TEXT_TERTIARY])
            }
          }
          .padding(14)
          .width('100%')
          .borderRadius(16)
          .backgroundColor(Light.PRESS_BG)
          .stateStyles({ pressed: { .opacity(0.75) } })
          .accessibilityGroup(true)
          .enabled(item.mode !== 'external')
          .onClick((): void => { this.openChild(item); })
        }
      }, (item: SubagentRosterRow) => JSON.stringify([item.parentId, item.id, item.mode, item.title, item.state,
        item.durationMs, item.tokensTotal]))
    }
    .layoutWeight(1)
    .width('100%')
    .padding({ left: 16, right: 16, top: 6, bottom: 18 })
  }

  @Builder
  FilesSheetContent() {
    Stack() {
      MobileWorkspaceBrowser({
        revision: this.fileListingRevision,
        getRoots: (): FileNode[] => this.snap.fileNodes,
        focusPath: this.snap.fileFocusPath,
        focusLine: this.fileLinkLine,
        loading: this.snap.fileLoading,
        error: this.snap.fileError,
        truncated: this.snap.fileTruncated,
        onChoose: (node: FileNode): void => { this.tapFileNode(node); },
        onRefresh: (): void => {
          if (this.messageSessionCurrent(this.filesOwner, this.filesGeneration)) {
            this.hub.refreshWorkspaceFiles().catch((_err: Object) => {});
          }
        }
      })
        .visibility(this.snap.filePreview === undefined ? Visibility.Visible : Visibility.Hidden)
      if (this.snap.filePreview !== undefined) {
        Column({ space: 4 }) {
          if (this.workspaceAttachHint()) {
            Text($r('app.string.mobile_workspace_attach_hint'))
              .fontSize(12)
              .lineHeight(17)
              .fontColor(Light.TEXT_SECONDARY)
              .width('100%')
              .padding({ left: 16, right: 16, top: 4 })
          }
          MobileFileReader({
            page: this.snap.filePreview,
            loading: this.snap.fileLoading,
            bodyFamily: this.chatTextFamily,
            codeFamily: this.chatCodeFamily,
            onSaveFile: (): void => { this.saveWorkspaceOriginal().catch((_err: Object) => {}); },
            onAttachFile: (): void => { this.attachPreviewFile().catch((_err: Object) => {}); },
            attaching: this.attachBusy || this.sending,
            onPageRequest: (line: number) => { this.pageFile(line); }
          })
            .layoutWeight(1)
        }
        .width('100%')
        .height('100%')
      }
    }
    .width('100%')
    .layoutWeight(1)
  }

  @Builder
  SettingsModelRowTabBar(model: ModelOption) {
    Row({ space: 12 }) {
      Text(model.modelName.length > 0 ? model.modelName : model.modelId)
        .fontSize(15)
        .fontWeight(600)
        .fontColor(this.isDefaultModelOption(model) ? Light.ACCENT : Light.TEXT)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1)

      if (this.isDefaultModelOption(model)) {
        Text('默认')
          .fontSize(12)
          .fontWeight(600)
          .fontColor(Light.ACCENT)
          .padding({ left: 9, right: 9, top: 4, bottom: 4 })
          .borderRadius(11)
          .backgroundColor(isNativeDark() ? '#24365E' : '#E6EEFF')
      }
      if (model.efforts.length > 0) {
        Text(`${model.efforts.length} 档`)
          .fontSize(12)
          .fontColor(Light.TEXT_TERTIARY)
      }
      SymbolGlyph($r('sys.symbol.chevron_right'))
        .fontSize(12)
        .fontColor([Light.TEXT_TERTIARY])
    }
    .width('100%')
    .height(56)
    .padding({ left: 18, right: 16 })
    .linearGradient({
      angle: 120,
      colors: this.isDefaultModelOption(model)
        ? (isNativeDark()
          ? [['#1C2A45', 0], ['#25213D', 1]]
          : [['#EFF5FF', 0], ['#F5F1FF', 1]])
        : (isNativeDark()
          ? [['#181A21', 0], ['#181A21', 1]]
          : [['#FFFFFF', 0], ['#FFFFFF', 1]])
    })
    .alignItems(VerticalAlign.Center)
    .accessibilityText(`${model.modelName.length > 0 ? model.modelName : model.modelId}，${model.providerName.length > 0 ? model.providerName : model.provider}`)
    .stateStyles({ pressed: { .opacity(0.65) } })
    .animation({ duration: 120, curve: Curve.EaseOut })
    .onClick(() => { this.openModelSheet('default'); })
  }

  @Builder
  SettingsModelRow(model: ModelOption, last: boolean) {
    Column() {
      this.SettingsModelRowTabBar(model)

      if (!last) {
        Divider()
          .strokeWidth(0.8)
          .color(isNativeDark() ? '#14FFFFFF' : '#0B0F172A')
          .margin({ left: 18, right: 18 })
      }
    }
    .width('100%')
  }

  @Builder
  ModelsHomeRowTabBar(title: string, subtitle: string, action: string) {
    // 触点光效只作用于底层，文字和箭头保持固定位置。
    Stack() {
      Row()
      .width('100%')
      .height('100%')
      .systemMaterial(tintedMaterial('thin', true,
        isNativeDark() ? '#66181A21' : '#CCFFFFFF', false,
        topControlLightColor(this.nativeDark)))
      .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
      .animation({ duration: 120, curve: Curve.EaseOut })
      .hitTestBehavior(HitTestMode.Transparent)
      Row({ space: 8 }) {
        Column({ space: 3 }) {
          Text(title)
            .fontSize(16)
            .fontWeight(600)
            .fontColor(Light.TEXT)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          Text(subtitle)
            .fontSize(12)
            .fontColor(Light.TEXT_SECONDARY)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1)
        SymbolGlyph($r('sys.symbol.chevron_right'))
          .fontSize(13)
          .fontColor([Light.TEXT_TERTIARY])
      }
      .width('100%')
      .height('100%')
      .padding({ left: 18, right: 16 })
      .alignItems(VerticalAlign.Center)
      .hitTestBehavior(HitTestMode.Transparent)
      .accessibilityLevel('no-hide-descendants')
    }
    .width('100%')
    .height('100%')
    .accessibilityText(`${title}，${subtitle}`)
    .onClick(() => {
      if (action === 'default') {
        this.openModelSheet('default');
      } else {
        this.openModelsPage(action);
      }
    })
  }

  @Builder
  ModelsHomeRow(title: string, subtitle: string, action: string, last: boolean) {
    Column() {
      HdsTabs() {
        TabContent() {
        }
        .tabBar(this.ModelsHomeRowTabBar(title, subtitle, action))
      }
      .width('100%')
      .height(64)
      .vertical(false)
      .scrollable(false)
      .barPosition(BarPosition.End)
      .barHeight(64)
      .barBackgroundColor(Color.Transparent)
      .barBackgroundBlurStyle(BlurStyle.NONE)
      .focusOnTouch(false)
      .hitTestBehavior(HitTestMode.Transparent)

      if (!last) {
        Divider()
          .color(Light.HAIRLINE)
          .strokeWidth(0.8)
          .margin({ left: 18, right: 18 })
      }
    }
    .width('100%')
  }

  /** 模型设置首页：极简两行入口，添加模型走底部光感按钮与选择子页，目录、提供方与凭据收进子页。 */
  @Builder
  SettingsModelsContent() {
    Scroll() {
      Column({ space: 12 }) {
        Column() {
          this.ModelsHomeRow('默认模型', this.defaultModelSummary(), 'default', false)
          this.ModelsHomeRow('可用模型',
            this.snap.models.length > 0 ? `${this.snap.models.length} 个模型可选` : '连接 Host 后读取模型目录',
            'models', true)
        }
        .width('100%')
        .borderRadius(RADIUS_CARD)
        .clip(true)
        .backgroundColor(Light.SURFACE_ELEVATED)
        .border({ width: 0.8, color: Light.BORDER })
        .shadow({ radius: 18, color: Light.SHADOW_SOFT, offsetX: 0, offsetY: 6 })
        .opacity(this.sheetReveal ? 1 : 0)
        .translate({ y: this.sheetReveal ? 0 : 16 })
        .animation({ duration: 420, delay: 60, curve: curves.springMotion(0.36, 0.86) })

        if (this.settingsNote.length > 0) {
          Row({ space: 8 }) {
            SymbolGlyph($r('sys.symbol.lightbulb'))
              .fontSize(15)
              .fontColor([Light.ACCENT])
            Text(this.settingsNote)
              .fontSize(12)
              .lineHeight(18)
              .fontColor(Light.TEXT_SECONDARY)
              .layoutWeight(1)
          }
          .width('100%')
          .padding(12)
          .borderRadius(RADIUS_TILE)
          .backgroundColor(Light.ACCENT_SOFT_2)
          .alignItems(VerticalAlign.Top)
          .transition(TransitionEffect.OPACITY.animation({ duration: 220, curve: Curve.EaseOut }))
        }
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 2, bottom: 24 })
    }
    .width('100%')
    .layoutWeight(1)
    .align(Alignment.TopStart)
    .scrollBar(BarState.Off)
    .onAppear(() => {
      this.startSheetReveal();
    })
    .onDisAppear(() => {
      this.stopSheetReveal();
    })
  }

  /** 添加模型方式选择子页：第三方模型提供商或自定义模型 API。 */
  @Builder
  ModelsAddPickerPage() {
    Scroll() {
      Column({ space: 12 }) {
        Column() {
          this.ModelsHomeRow('第三方模型提供商', '接入中转站或自部署服务', 'providers', false)
          this.ModelsHomeRow('自定义模型 API', '填写 API Key 管理模型凭据', 'credentials', true)
        }
        .width('100%')
        .borderRadius(RADIUS_CARD)
        .clip(true)
        .backgroundColor(Light.SURFACE_ELEVATED)
        .border({ width: 0.8, color: Light.BORDER })
        .shadow({ radius: 18, color: Light.SHADOW_SOFT, offsetX: 0, offsetY: 6 })
        .opacity(this.sheetReveal ? 1 : 0)
        .translate({ y: this.sheetReveal ? 0 : 16 })
        .animation({ duration: 420, delay: 60, curve: curves.springMotion(0.36, 0.86) })
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 2, bottom: 24 })
    }
    .width('100%')
    .layoutWeight(1)
    .align(Alignment.TopStart)
    .scrollBar(BarState.Off)
    .onAppear(() => {
      this.startSheetReveal();
    })
    .onDisAppear(() => {
      this.stopSheetReveal();
    })
  }

  /** 可用模型子页：按提供方分组的极简模型列表。 */
  @Builder
  ModelsListPage() {
    Scroll() {
      Column({ space: 12 }) {
        if (this.snap.models.length === 0) {
          WebEmptyCard(WebUiGlyph.MODEL, '暂无模型', '连接 Host 后自动读取模型目录与提供方。')
        } else {
          ForEach(this.modelProviderGroups(), (group: ModelProviderGroup, index: number) => {
            Column({ space: 8 }) {
              Text(group.label)
                .fontSize(12)
                .fontWeight(600)
                .fontColor(Light.TEXT_SECONDARY)
                .padding({ left: 4 })

              Column() {
                ForEach(group.models, (model: ModelOption, rowIndex: number) => {
                  this.SettingsModelRow(model, rowIndex === group.models.length - 1)
                }, (model: ModelOption) => `settings-model:${group.key}/${model.provider}/${model.modelId}`)
              }
              .width('100%')
              .borderRadius(RADIUS_CARD)
              .clip(true)
              .backgroundColor(Light.SURFACE_ELEVATED)
              .border({ width: 0.8, color: Light.BORDER })
              .shadow({ radius: 18, color: Light.SHADOW_SOFT, offsetX: 0, offsetY: 6 })
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start)
            .opacity(this.sheetReveal ? 1 : 0)
            .translate({ y: this.sheetReveal ? 0 : 16 })
            .animation({ duration: 420, delay: 60 + index * 45, curve: curves.springMotion(0.36, 0.86) })
          }, (group: ModelProviderGroup) => `settings-provider-group:${group.key}`)
        }
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 2, bottom: 24 })
    }
    .width('100%')
    .layoutWeight(1)
    .align(Alignment.TopStart)
    .scrollBar(BarState.Off)
  }

  @Builder
  ModelsProviderAddTabBar() {
    // 触点光效只作用于底层，文字和箭头保持固定位置。
    Stack() {
      Row()
      .width('100%')
      .height('100%')
      .systemMaterial(tintedMaterial('thin', true,
        isNativeDark() ? '#66181A21' : '#CCFFFFFF', false,
        topControlLightColor(this.nativeDark)))
      .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
      .animation({ duration: 120, curve: Curve.EaseOut })
      .hitTestBehavior(HitTestMode.Transparent)
      Row({ space: 12 }) {
        Stack({ alignContent: Alignment.Center }) {
          SymbolGlyph($r('sys.symbol.plus'))
            .fontSize(16)
            .fontColor([Light.ACCENT])
        }
        .width(32)
        .height(32)
        .borderRadius(10)
        .backgroundColor(Light.ACCENT_SOFT)

        Column({ space: 2 }) {
          Text('添加模型提供方')
            .fontSize(15)
            .fontWeight(600)
            .fontColor(Light.TEXT)
          Text('声明 pi-ai 目录之外的中转站或自部署服务')
            .fontSize(12)
            .fontColor(Light.TEXT_SECONDARY)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1)

        SymbolGlyph($r('sys.symbol.chevron_right'))
          .fontSize(13)
          .fontColor([Light.TEXT_TERTIARY])
      }
      .width('100%')
      .height('100%')
      .padding({ left: 16, right: 16 })
      .alignItems(VerticalAlign.Center)
      .hitTestBehavior(HitTestMode.Transparent)
      .accessibilityLevel('no-hide-descendants')
    }
    .width('100%')
    .height('100%')
    .accessibilityText('添加模型提供方，声明 pi-ai 目录之外的中转站或自部署服务')
    .onClick(() => { this.openAddModelSheet(); })
  }

  /** 模型提供方子页：添加入口、自定义提供方明细与已注册列表。 */
  @Builder
  ModelsProvidersPage() {
    Scroll() {
      Column({ space: 12 }) {
        Column() {
          HdsTabs() {
            TabContent() {
            }
            .tabBar(this.ModelsProviderAddTabBar())
          }
          .width('100%')
          .height(64)
          .vertical(false)
          .scrollable(false)
          .barPosition(BarPosition.End)
          .barHeight(64)
          .barBackgroundColor(Color.Transparent)
          .barBackgroundBlurStyle(BlurStyle.NONE)
          .focusOnTouch(false)
          .hitTestBehavior(HitTestMode.Transparent)
        }
        .width('100%')
        .borderRadius(RADIUS_CARD)
        .backgroundColor(Light.SURFACE_ELEVATED)
        .border({ width: 0.8, color: Light.BORDER })
        .shadow({ radius: 18, color: Light.SHADOW_SOFT, offsetX: 0, offsetY: 6 })
        .opacity(this.sheetReveal ? 1 : 0)
        .translate({ y: this.sheetReveal ? 0 : 16 })
        .animation({ duration: 420, delay: 60, curve: curves.springMotion(0.36, 0.86) })

        if (this.snap.piAiProviders.length === 0) {
          Row({ space: 12 }) {
            Stack({ alignContent: Alignment.Center }) {
              SymbolGlyph($r('sys.symbol.link'))
                .fontSize(18)
                .fontColor([Light.TEXT_TERTIARY])
            }
            .width(40)
            .height(40)
            .borderRadius(13)
            .backgroundColor(this.nativeDark ? '#222533' : '#F1F3F7')

            Text('未配置自定义模型提供方。')
              .fontSize(12)
              .lineHeight(18)
              .fontColor(Light.TEXT_SECONDARY)
              .layoutWeight(1)
          }
          .width('100%')
          .padding(14)
          .borderRadius(RADIUS_CARD)
          .backgroundColor(Light.SURFACE_ELEVATED)
          .border({ width: 0.8, color: Light.BORDER })
          .alignItems(VerticalAlign.Center)
          .opacity(this.sheetReveal ? 1 : 0)
          .translate({ y: this.sheetReveal ? 0 : 16 })
          .animation({ duration: 420, delay: 100, curve: curves.springMotion(0.36, 0.86) })
        } else {
          Column() {
            ForEach(this.snap.piAiProviders, (provider: PiAiProviderView, index: number) => {
              Column() {
                Row({ space: 12 }) {
                  Stack({ alignContent: Alignment.Center }) {
                    SymbolGlyph($r('sys.symbol.link'))
                      .fontSize(18)
                      .fontColor([Light.ACCENT])
                  }
                  .width(40)
                  .height(40)
                  .borderRadius(13)
                  .backgroundColor(Light.ACCENT_SOFT)

                  Column({ space: 2 }) {
                    Text(provider.displayName.length > 0 ? provider.displayName : provider.route)
                      .fontSize(15)
                      .fontWeight(600)
                      .fontColor(Light.TEXT)
                      .maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis })
                    Text(`${provider.api} · ${provider.baseURL.length > 0 ? provider.baseURL : '未配置端点'}`)
                      .fontSize(12)
                      .fontColor(Light.TEXT_SECONDARY)
                      .maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis })
                    Text(`${provider.models.length} 个模型 · 凭据 ${provider.apiKeyEnv.length > 0 ? provider.apiKeyEnv : '—'}`)
                      .fontSize(12)
                      .fontColor(Light.TEXT_TERTIARY)
                      .maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis })
                  }
                  .alignItems(HorizontalAlign.Start)
                  .layoutWeight(1)
                }
                .width('100%')
                .padding({ left: 14, right: 14, top: 12, bottom: 12 })
                .alignItems(VerticalAlign.Center)

                if (index < this.snap.piAiProviders.length - 1) {
                  Divider()
                    .strokeWidth(0.8)
                    .color(Light.DIVIDER)
                    .margin({ left: 66, right: 14 })
                }
              }
              .width('100%')
            }, (provider: PiAiProviderView) => provider.route)
          }
          .width('100%')
          .borderRadius(RADIUS_CARD)
          .clip(true)
          .backgroundColor(Light.SURFACE_ELEVATED)
          .border({ width: 0.8, color: Light.BORDER })
          .shadow({ radius: 18, color: Light.SHADOW_SOFT, offsetX: 0, offsetY: 6 })
          .opacity(this.sheetReveal ? 1 : 0)
          .translate({ y: this.sheetReveal ? 0 : 16 })
          .animation({ duration: 420, delay: 100, curve: curves.springMotion(0.36, 0.86) })
        }

        if (this.snap.providerCatalog.length > 0) {
          Text(`已注册：${this.snap.providerCatalog.join(' · ')}`)
            .fontSize(12)
            .lineHeight(16)
            .fontColor(Light.TEXT_TERTIARY)
            .width('100%')
            .padding({ left: 4, right: 4 })
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .opacity(this.sheetReveal ? 1 : 0)
            .translate({ y: this.sheetReveal ? 0 : 12 })
            .animation({ duration: 420, delay: 140, curve: curves.springMotion(0.36, 0.86) })
        }
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 2, bottom: 24 })
    }
    .width('100%')
    .layoutWeight(1)
    .align(Alignment.TopStart)
    .scrollBar(BarState.Off)
  }

  @Builder
  SettingsCredentialsContent() {
    Scroll() {
      Column({ space: 10 }) {
        if (this.credentialNote.length > 0) {
          Text(this.credentialNote)
            .fontSize(12)
            .fontColor(Light.TEXT_SECONDARY)
            .width('100%')
            .padding(10)
            .borderRadius(12)
            .backgroundColor(Light.ACCENT_SOFT_2)
        }
        if (this.snap.credentials.length === 0) {
          EmptyCard($r('sys.symbol.key'), '暂无凭据引用', 'Host 返回的凭据引用会显示在这里。')
        } else {
          ForEach(this.snap.credentials, (cred: CredentialItem) => {
            Column({ space: 8 }) {
              Row({ space: 12 }) {
                Stack({ alignContent: Alignment.Center }) {
                  SymbolGlyph($r('sys.symbol.key'))
                    .fontSize(16)
                    .fontColor([cred.configured ? Light.SUCCESS : Light.TEXT_TERTIARY])
                }
                .width(34)
                .height(34)
                .borderRadius(11)
                .backgroundColor(cred.configured ? Light.SUCCESS_SOFT : Light.SURFACE_ALT)
                Column({ space: 2 }) {
                  Text(cred.ref)
                    .fontSize(14)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(Light.TEXT)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                  Text(`${cred.configured ? '已配置' : '未配置'}${cred.source.length > 0 ? ' · ' + cred.source : ''}${cred.writable ? '' : ' · 只读'}`)
                    .fontSize(12)
                    .fontColor(Light.TEXT_SECONDARY)
                }
                .alignItems(HorizontalAlign.Start)
                .layoutWeight(1)
                if (cred.writable && this.credentialEditing !== cred.ref) {
                  Text(cred.configured ? '修改' : '设置')
                    .fontSize(13)
                    .fontColor(Light.ACCENT)
                    .clickEffect({ level: ClickEffectLevel.LIGHT, scale: PRESS_SCALE_SMALL })
                    .onClick(() => {
                      this.credentialEditing = cred.ref;
                      this.credentialDraft = '';
                      this.credentialNote = '';
                    })
                }
                if (cred.writable && cred.configured && this.credentialEditing !== cred.ref) {
                  Text('清除')
                    .fontSize(13)
                    .fontColor(Light.DANGER)
                    .clickEffect({ level: ClickEffectLevel.LIGHT, scale: PRESS_SCALE_SMALL })
                    .onClick(() => { this.clearCredential(cred.ref).catch((_err: Object) => {}); })
                }
              }
              .width('100%')
              .alignItems(VerticalAlign.Center)
              if (this.credentialEditing === cred.ref) {
                Row({ space: 8 }) {
                  TextInput({ text: this.credentialDraft, placeholder: '输入新值' })
                    .type(InputType.Password)
                    .fontSize(13)
                    .backgroundColor(Light.SURFACE_ALT)
                    .borderRadius(RADIUS_PILL)
                    .constraintSize({ minHeight: 44 })
                    .layoutWeight(1)
                    .onChange((value: string) => { this.credentialDraft = value; })
                  Button('保存')
                    .fontSize(12)
                    .constraintSize({ minHeight: 44 })
                    .backgroundColor(Light.ACCENT)
                    .fontColor(Light.ON_ACCENT)
                    .enabled(!this.credentialBusy && this.credentialDraft.length > 0)
                    .clickEffect({ level: ClickEffectLevel.LIGHT, scale: PRESS_SCALE_SMALL })
                    .onClick(() => { this.saveCredential().catch((_err: Object) => {}); })
                  Button('取消')
                    .fontSize(12)
                    .constraintSize({ minHeight: 44 })
                    .backgroundColor(Light.SURFACE_ALT)
                    .fontColor(Light.TEXT_SECONDARY)
                    .clickEffect({ level: ClickEffectLevel.LIGHT, scale: PRESS_SCALE_SMALL })
                    .onClick(() => { this.credentialEditing = ''; this.credentialDraft = ''; })
                }
                .width('100%')
              }
            }
            .width('100%')
            .padding(12)
            .borderRadius(RADIUS_TILE)
            .backgroundColor(Light.SURFACE)
            .border({ width: 0.5, color: Light.BORDER })
          }, (cred: CredentialItem) => cred.ref)
        }
      }
      .width('100%')
      .padding({ left: 16, right: 16, bottom: 20 })
    }
    .width('100%')
    .layoutWeight(1)
    .align(Alignment.TopStart)
    .scrollBar(BarState.Off)
  }

  /** 仅展示官方实验性插件与用户自行安装的插件 */
  private refreshVisiblePlugins(): void {
    const experimental: string[] = experimentalPluginModules();
    const plugins: PluginItem[] = [];
    for (let i = 0; i < this.snap.plugins.length; i++) {
      const item: PluginItem = this.snap.plugins[i];
      const isExperimental: boolean = experimental.indexOf(item.moduleName) >= 0;
      const isCustom: boolean = item.moduleName.indexOf('@deepseek-ai/dshm-') === 0 || !item.firstParty;
      if (isExperimental || isCustom) {
        plugins.push(item);
      }
    }
    this.derivedVisiblePlugins = plugins;
  }

  private visiblePlugins(): PluginItem[] {
    return this.derivedVisiblePlugins;
  }

  @Builder
  SettingsPluginsContent() {
    Scroll() {
      Column({ space: 8 }) {
        Text(pluginSummary(this.visiblePlugins()))
          .fontSize(12)
          .fontColor(Light.TEXT_SECONDARY)
          .width('100%')
        if (this.visiblePlugins().length === 0) {
          WebEmptyCard(WebUiGlyph.PLUGIN, '暂无插件',
            '这里只显示官方实验性插件和用户自行安装的插件。')
        } else {
          Column() {
            ForEach(this.visiblePlugins(), (plugin: PluginItem, index: number) => {
              Row({ space: 12 }) {
                Stack({ alignContent: Alignment.Center }) {
                  Image($r('app.media.webui_plugin_row'))
                    .width(24)
                    .height(24)
                    .opacity(plugin.enabled ? 1 : 0.45)
                }
                .width(34)
                .height(34)
                .borderRadius(11)
                .backgroundColor(Light.ACCENT_SOFT)

                Column({ space: 2 }) {
                  Text(plugin.moduleName)
                    .fontSize(13)
                    .fontColor(Light.TEXT)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                  Text(`${plugin.enabled ? '已启用' : '未启用'}${plugin.phase.length > 0 ? ' · ' + plugin.phase : ''}${experimentalPluginModules().indexOf(plugin.moduleName) >= 0 ? ' · 官方实验性' : ' · 用户安装'}`)
                    .fontSize(12)
                    .fontColor(Light.TEXT_SECONDARY)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                }
                .alignItems(HorizontalAlign.Start)
                .layoutWeight(1)
              }
              .width('100%')
              .padding({ left: 12, right: 12, top: 10, bottom: 10 })
              .alignItems(VerticalAlign.Center)

              if (index < this.visiblePlugins().length - 1) {
                Divider()
                  .strokeWidth(0.5)
                  .color(Light.DIVIDER)
                  .margin({ left: 58, right: 12 })
              }
            }, (plugin: PluginItem) => plugin.entryId)
          }
          .width('100%')
          .borderRadius(18)
          .backgroundColor(Light.SURFACE)
          .border({ width: 0.5, color: Light.BORDER })
        }
        Text('仅显示官方实验性插件与用户自行安装的插件；基础运行模块不在此列出。')
          .fontSize(12)
          .lineHeight(16)
          .fontColor(Light.TEXT_TERTIARY)
          .width('100%')
          .padding({ left: 4, right: 4 })
      }
      .width('100%')
      .padding({ left: 16, right: 16, bottom: 20 })
    }
    .width('100%')
    .layoutWeight(1)
    .align(Alignment.TopStart)
    .scrollBar(BarState.Off)
  }

  @Builder
  SettingsSkillsContent() {
    Scroll() {
      Column({ space: 10 }) {
        if (this.snap.skillNote.length > 0) {
          Text(this.snap.skillNote)
            .fontSize(12)
            .fontColor(Light.TEXT_SECONDARY)
            .width('100%')
        }
        if (this.snap.skills.length === 0) {
          EmptyCard($r('sys.symbol.lightbulb'), '暂无技能', '当前 Host 没有返回技能清单。')
        } else {
          Column() {
            ForEach(this.snap.skills, (skill: SkillRow, index: number) => {
              Row({ space: 12 }) {
                Stack({ alignContent: Alignment.Center }) {
                  WebUiIcon({ glyph: WebUiGlyph.SKILL, iconSize: 17, color: Light.ACCENT })
                }
                .width(34)
                .height(34)
                .borderRadius(11)
                .backgroundColor(Light.ACCENT_SOFT)

                Column({ space: 3 }) {
                  Text(skill.name)
                    .fontSize(14)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(Light.TEXT)
                  if (skill.description.length > 0) {
                    Text(skill.description)
                      .fontSize(12)
                      .lineHeight(16)
                      .fontColor(Light.TEXT_SECONDARY)
                      .maxLines(2)
                      .textOverflow({ overflow: TextOverflow.Ellipsis })
                  }
                }
                .alignItems(HorizontalAlign.Start)
                .layoutWeight(1)
              }
              .width('100%')
              .padding(12)
              .alignItems(VerticalAlign.Top)

              if (index < this.snap.skills.length - 1) {
                Divider()
                  .strokeWidth(0.5)
                  .color(Light.DIVIDER)
                  .margin({ left: 58, right: 12 })
              }
            }, (skill: SkillRow) => `${skill.provider}/${skill.name}`)
          }
          .width('100%')
          .borderRadius(18)
          .backgroundColor(Light.SURFACE)
          .border({ width: 0.5, color: Light.BORDER })
        }
      }
      .width('100%')
      .padding({ left: 16, right: 16, bottom: 20 })
    }
    .width('100%')
    .layoutWeight(1)
    .align(Alignment.TopStart)
    .scrollBar(BarState.Off)
  }

  @Builder
  SettingsPresetsContent() {
    Scroll() {
      Column({ space: 10 }) {
        if (this.settingsNote.length > 0) {
          Text(this.settingsNote)
            .fontSize(12)
            .lineHeight(18)
            .fontColor(Light.TEXT_SECONDARY)
            .width('100%')
            .padding(10)
            .borderRadius(12)
            .backgroundColor(Light.ACCENT_SOFT_2)
        }
        if (this.snap.presetNote.length > 0) {
          Text(this.snap.presetNote)
            .fontSize(12)
            .fontColor(Light.TEXT_SECONDARY)
            .width('100%')
        }
        if (this.snap.presets.length === 0) {
          EmptyCard($r('sys.symbol.person_2'), '暂无预设', '当前 Host 没有返回 Agent 预设。')
        } else {
          ForEach(this.snap.presets, (preset: AgentPresetRow) => {
            Column({ space: 8 }) {
              Row({ space: 12 }) {
                Stack({ alignContent: Alignment.Center }) {
                  WebUiIcon({ glyph: WebUiGlyph.AGENT_PRESET, iconSize: 17, color: Light.ACCENT })
                }
                .width(34)
                .height(34)
                .borderRadius(11)
                .backgroundColor(Light.ACCENT_SOFT)
                Column({ space: 2 }) {
                  Row({ space: 6 }) {
                    Text(this.agentPresetTitle(preset))
                      .fontSize(14)
                      .fontWeight(FontWeight.Medium)
                      .fontColor(Light.TEXT)
                      .maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis })
                      .layoutWeight(1)
                    if (preset.broken) {
                      Text($r('app.string.agent_mode_broken')).fontSize(12).fontColor(Light.DANGER)
                    } else if (preset.isDefault) {
                      Text('默认')
                        .fontSize(12)
                        .fontColor(Light.ACCENT)
                        .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                        .borderRadius(7)
                        .backgroundColor(Light.ACCENT_SOFT)
                    }
                    if (presetIsBundled(preset)) {
                      Text('随附')
                        .fontSize(12)
                        .fontColor(Light.TEXT_TERTIARY)
                        .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                        .borderRadius(7)
                        .backgroundColor(Light.SURFACE)
                    }
                  }
                  .width('100%')
                  .alignItems(VerticalAlign.Center)
                  if (preset.description.length > 0) {
                    Text(preset.description)
                      .fontSize(12)
                      .fontColor(Light.TEXT_SECONDARY)
                      .maxLines(2)
                  }
                }
                .alignItems(HorizontalAlign.Start)
                .layoutWeight(1)
                Row({ space: 10 }) {
                  Text('查看')
                    .fontSize(12)
                    .fontColor(Light.ACCENT)
                    .clickEffect({ level: ClickEffectLevel.LIGHT, scale: PRESS_SCALE_SMALL })
                    .onClick(() => { this.viewPreset(preset).catch((_err: Object) => {}); })
                  if (this.hub.canCopyAgentPreset()) {
                    Text('复制')
                      .fontSize(12)
                      .fontColor(Light.ACCENT)
                      .clickEffect({ level: ClickEffectLevel.LIGHT, scale: PRESS_SCALE_SMALL })
                      .onClick(() => { this.startCopyPreset(preset); })
                  }
                  if (!presetIsBundled(preset) && this.hub.canDeleteAgentPreset()) {
                    Text('删除')
                      .fontSize(12)
                      .fontColor(Light.DANGER)
                      .clickEffect({ level: ClickEffectLevel.LIGHT, scale: PRESS_SCALE_SMALL })
                      .onClick(() => { this.deletePreset(preset.id).catch((_err: Object) => {}); })
                  }
                }
                .alignItems(VerticalAlign.Center)
              }
              .width('100%')
              .alignItems(VerticalAlign.Top)

              if (this.canSetDefaultAgent(preset)) {
                Button($r('app.string.chat_default_agent'))
                  .fontSize(13)
                  .fontColor(Light.ACCENT)
                  .backgroundColor(Light.ACCENT_SOFT)
                  .height(36)
                  .enabled(!this.settingBusy)
                  .onClick(() => { this.setDefaultAgent(preset).catch((_err: Object) => {}); })
              }
              if (this.presetFromId === preset.id) {
                Column({ space: 8 }) {
                  TextInput({ text: this.presetCopyId, placeholder: '新预设 ID（kebab-case）' })
                    .fontSize(13)
                    .fontColor(Light.TEXT)
                    .backgroundColor(Light.SURFACE)
                    .borderRadius(12)
                    .height(38)
                    .width('100%')
                    .onChange((value: string) => { this.presetCopyId = value; })
                  TextInput({ text: this.presetCopyName, placeholder: '显示名称' })
                    .fontSize(13)
                    .fontColor(Light.TEXT)
                    .backgroundColor(Light.SURFACE)
                    .borderRadius(12)
                    .constraintSize({ minHeight: 44 })
                    .width('100%')
                    .onChange((value: string) => { this.presetCopyName = value; })
                  Row({ space: 8 }) {
                    Button('取消')
                      .fontSize(12)
                      .height(36)
                      .layoutWeight(1)
                      .backgroundColor(Light.SURFACE)
                      .fontColor(Light.TEXT_SECONDARY)
                      .clickEffect({ level: ClickEffectLevel.LIGHT, scale: PRESS_SCALE_SMALL })
                      .onClick(() => { this.presetFromId = ''; })
                    Button('确认复制')
                      .fontSize(12)
                      .height(36)
                      .layoutWeight(1)
                      .backgroundColor(Light.ACCENT)
                      .fontColor(Light.ON_ACCENT)
                      .enabled(this.presetCopyId.trim().length > 0 && this.presetCopyName.trim().length > 0)
                      .clickEffect({ level: ClickEffectLevel.LIGHT, scale: PRESS_SCALE_SMALL })
                      .onClick(() => { this.confirmCopyPreset().catch((_err: Object) => {}); })
                  }
                  .width('100%')
                }
                .width('100%')
                .padding(10)
                .borderRadius(12)
                .backgroundColor(Light.ACCENT_SOFT_2)
              }

              if (this.presetViewId === preset.id) {
                Column({ space: 6 }) {
                  Row() {
                    Text('预设内容')
                      .fontSize(12)
                      .fontWeight(FontWeight.Medium)
                      .fontColor(Light.TEXT)
                      .layoutWeight(1)
                    Text('关闭')
                      .fontSize(12)
                      .fontColor(Light.ACCENT)
                      .clickEffect({ level: ClickEffectLevel.LIGHT, scale: PRESS_SCALE_SMALL })
                      .onClick(() => {
                        this.clearPresetPreview();
                      })
                  }
                  .width('100%')
                  Text(this.presetViewText)
                    .fontSize(12)
                    .lineHeight(16)
                    .fontColor(Light.TEXT_SECONDARY)
                    .width('100%')
                    .fontFamily(this.chatCodeFamily)
                    .copyOption(CopyOptions.LocalDevice)
                }
                .width('100%')
                .padding(10)
                .borderRadius(12)
                .backgroundColor(Light.ACCENT_SOFT_2)
                .alignItems(HorizontalAlign.Start)
              }
            }
            .width('100%')
            .padding(12)
            .borderRadius(RADIUS_TILE)
            .backgroundColor(Light.SURFACE)
            .border({ width: 0.5, color: Light.BORDER })
            .alignItems(HorizontalAlign.Start)
          }, (preset: AgentPresetRow) => `${preset.id}:${preset.isDefault}:${preset.broken}:${preset.trust}:${preset.name}:${preset.description}`)
        }
        Text($r('app.string.chat_preset_scope'))
          .fontSize(12)
          .fontColor(Light.TEXT_TERTIARY)
          .width('100%')
          .padding({ left: 4, right: 4 })
      }
      .width('100%')
      .padding({ left: 16, right: 16, bottom: 24 })
    }
    .width('100%')
    .layoutWeight(1)
    .align(Alignment.TopStart)
    .scrollBar(BarState.Off)
  }

  /** 通用设置分组列表行：只做入口，具体修改进入对应设置项子页。 */
  @Builder
  GeneralSettingRow(item: SettingItem) {
    Row({ space: 8 }) {
      Column({ space: 2 }) {
        Text(generalItemLabel(item))
          .fontSize(15)
          .fontWeight(500)
          .fontColor(Light.TEXT)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1)

      Text(generalItemSummary(item))
        .fontSize(12)
        .fontColor(Light.TEXT_SECONDARY)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .constraintSize({ maxWidth: 140 })
      SymbolGlyph($r('sys.symbol.chevron_right'))
        .fontSize(13)
        .fontColor([Light.TEXT_TERTIARY])
    }
    .width('100%')
    .constraintSize({ minHeight: 60 })
    .padding({ left: 16, right: 14, top: 10, bottom: 10 })
    .alignItems(VerticalAlign.Center)
    .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
    .animation({ duration: 120, curve: Curve.EaseOut })
    .onClick(() => { this.openGeneralItemSheet(item); })
  }

  /** 设置分组卡片行：首尾行拼接圆角，行间共享边界形成整卡。 */
  @Builder
  SettingCardRow(row: SettingRow) {
    Column() {
      this.GeneralSettingRow(row.item)
    }
    .width('100%')
    .backgroundColor(Light.SURFACE_ELEVATED)
    .border({ width: 0.8, color: Light.BORDER })
    .borderRadius({
      topLeft: row.first ? RADIUS_CARD : 0,
      topRight: row.first ? RADIUS_CARD : 0,
      bottomLeft: row.last ? RADIUS_CARD : 0,
      bottomRight: row.last ? RADIUS_CARD : 0
    })
    .clip(true)
  }

  @Builder
  GeneralNoteBanner() {
    if (this.settingsNote.length > 0) {
      Text(this.settingsNote)
        .fontSize(12)
        .lineHeight(18)
        .fontColor(Light.TEXT_SECONDARY)
        .width('100%')
        .padding(10)
        .borderRadius(12)
        .backgroundColor(Light.ACCENT_SOFT_2)
    }
  }

  /** 单个通用设置分组浮窗首页：列出该分组下的设置项，点击进入设置项子页。 */
  @Builder
  SettingsGeneralGroupPage() {
    List() {
      if (this.settingsNote.length > 0) {
        ListItem() {
          Column() {
            this.GeneralNoteBanner()
          }
          .width('100%')
          .padding({ bottom: 12 })
        }
      }
      if (this.generalActiveItems().length === 0) {
        ListItem() {
          WebEmptyCard(WebUiGlyph.SETTINGS, '该分组暂无可调项', '连接 Host 后会自动读取这一分组的设置。')
        }
      } else {
        LazyForEach(this.settingRowSource, (row: SettingRow) => {
          ListItem() {
            this.SettingCardRow(row)
          }
        }, (row: SettingRow) => row.key)
      }
    }
    .width('100%')
    .layoutWeight(1)
    .padding({ left: 16, right: 16 })
    .contentStartOffset(2)
    .contentEndOffset(24)
    .scrollBar(BarState.Off)
    .cachedCount(4)
  }

  /** 单个设置项子页：展示说明与控件，保存/恢复默认由底部沉浸光感按钮触发。 */
  @Builder
  GeneralItemPageBody(item: SettingItem) {
    Scroll() {
      Column({ space: 12 }) {
        this.GeneralNoteBanner()
        Column({ space: 12 }) {
          if (generalItemHint(item).length > 0) {
            Text(generalItemHint(item))
              .fontSize(13)
              .lineHeight(19)
              .fontColor(Light.TEXT_SECONDARY)
              .width('100%')
          }
          if (item.kind !== SettingKind.TEXT && item.kind !== SettingKind.CHOICE) {
            Row() {
              Blank()
              Text(`当前值 ${generalItemSummary(item)}`)
                .fontSize(12)
                .fontColor(Light.TEXT_SECONDARY)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .constraintSize({ maxWidth: 170 })
            }
            .width('100%')
            .alignItems(VerticalAlign.Center)
          }

          if (item.kind === SettingKind.TEXT) {
            TextInput({
              text: this.generalItemDraft,
              placeholder: item.textValue.length > 0 ? item.textValue : '请输入'
            })
              .fontSize(17)
              .fontColor(Light.TEXT)
              .backgroundColor(Light.SURFACE_ALT)
              .borderRadius(RADIUS_TILE)
              .height(56)
              .width('100%')
              .enabled(item.hostWritable && !item.readOnly)
              .onChange((value: string) => { this.generalItemDraft = value; })
          } else if (item.kind === SettingKind.TOGGLE) {
            Row() {
              Text(generalItemLabel(item))
                .fontSize(15)
                .fontWeight(500)
                .fontColor(Light.TEXT)
                .layoutWeight(1)
              Toggle({ type: ToggleType.Switch, isOn: this.generalItemSwitch })
                .enabled(item.hostWritable && !item.readOnly)
                .onChange((isOn: boolean) => { this.generalItemSwitch = isOn; })
                .systemMaterial(toggleSystemMaterial())
            }
            .width('100%')
            .constraintSize({ minHeight: 56 })
            .alignItems(VerticalAlign.Center)
          } else if (item.kind === SettingKind.CHOICE && item.choices.length > 0) {
            Column() {
              ForEach(this.visibleSettingChoices(item), (choice: SettingChoice, index: number) => {
                Row({ space: 12 }) {
                  Column({ space: 2 }) {
                    Text(generalChoiceText(item.key, choice.value, choice.label))
                      .fontSize(15)
                      .fontWeight(500)
                      .fontColor(Light.TEXT)
                      .maxLines(2)
                      .textOverflow({ overflow: TextOverflow.Ellipsis })
                  }
                  .alignItems(HorizontalAlign.Start)
                  .layoutWeight(1)
                  Radio({ value: choice.value, group: 'general-item-choice' })
                    .checked(this.generalItemDraft === choice.value)
                    .radioStyle({
                      checkedBackgroundColor: this.systemAccentSolid(),
                      uncheckedBorderColor: Light.CONTROL_BORDER,
                      indicatorColor: '#FFFFFF'
                    })
                    .width(24)
                    .height(24)
                    .hitTestBehavior(HitTestMode.None)
                }
                .width('100%')
                .constraintSize({ minHeight: 56 })
                .padding({ top: 8, bottom: 8 })
                .alignItems(VerticalAlign.Center)
                .opacity(item.hostWritable && !item.readOnly ? 1 : 0.6)
                .enabled(item.hostWritable && !item.readOnly)
                .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
                .animation({ duration: 120, curve: Curve.EaseOut })
                .onClick(() => {
                  if (item.hostWritable && !item.readOnly) {
                    this.generalItemDraft = choice.value;
                  }
                })
                if (index < this.visibleSettingChoices(item).length - 1) {
                  Divider().strokeWidth(0.8).color(Light.DIVIDER)
                }
              }, (choice: SettingChoice) => choice.value)
            }
            .width('100%')
          } else if (item.kind === SettingKind.CHOICE && item.options.length > 0) {
            Column() {
              ForEach(item.options, (opt: string, index: number) => {
                Row({ space: 12 }) {
                  Text(opt)
                    .fontSize(15)
                    .fontWeight(500)
                    .fontColor(Light.TEXT)
                    .layoutWeight(1)
                  Radio({ value: opt, group: 'general-item-choice' })
                    .checked(this.generalItemDraft === opt)
                    .radioStyle({
                      checkedBackgroundColor: this.systemAccentSolid(),
                      uncheckedBorderColor: Light.CONTROL_BORDER,
                      indicatorColor: '#FFFFFF'
                    })
                    .width(24)
                    .height(24)
                    .hitTestBehavior(HitTestMode.None)
                }
                .width('100%')
                .constraintSize({ minHeight: 56 })
                .padding({ top: 8, bottom: 8 })
                .alignItems(VerticalAlign.Center)
                .opacity(item.hostWritable && !item.readOnly ? 1 : 0.6)
                .enabled(item.hostWritable && !item.readOnly)
                .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
                .animation({ duration: 120, curve: Curve.EaseOut })
                .onClick(() => {
                  if (item.hostWritable && !item.readOnly) {
                    this.generalItemDraft = opt;
                  }
                })
                if (index < item.options.length - 1) {
                  Divider().strokeWidth(0.8).color(Light.DIVIDER)
                }
              }, (opt: string) => opt)
            }
            .width('100%')
          } else {
            Text(generalItemSummary(item))
              .fontSize(15)
              .fontColor(Light.TEXT)
              .width('100%')
          }

          if ((!item.hostWritable || item.readOnly) && item.kind !== SettingKind.INFO) {
            Text(item.hostWritable ? '此设置形态暂不支持在手机端编辑。' : 'Host 不允许修改这一项。')
              .fontSize(12)
              .fontColor(Light.TEXT_TERTIARY)
              .width('100%')
          }
        }
        .width('100%')
        .padding(16)
        .borderRadius(RADIUS_CARD)
        .backgroundColor(Light.SURFACE_ELEVATED)
        .border({ width: 0.8, color: Light.BORDER })
        .shadow({ radius: 18, color: Light.SHADOW_SOFT, offsetX: 0, offsetY: 6 })
        .alignItems(HorizontalAlign.Start)
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 2, bottom: 24 })
    }
    .width('100%')
    .layoutWeight(1)
    .align(Alignment.TopStart)
    .scrollBar(BarState.Off)
  }

  @Builder
  SettingsGeneralItemPage() {
    if (this.generalActiveItemList().length === 0) {
      Scroll() {
        Column() {
          WebEmptyCard(WebUiGlyph.SETTINGS, '设置项已不存在', '返回上一页重新选择设置项。')
        }
        .width('100%')
        .padding({ left: 16, right: 16, top: 2, bottom: 24 })
      }
      .width('100%')
      .layoutWeight(1)
      .align(Alignment.TopStart)
      .scrollBar(BarState.Off)
    } else {
      ForEach(this.generalActiveItemList(), (item: SettingItem) => {
        this.GeneralItemPageBody(item)
      }, (item: SettingItem) => item.key)
    }
  }

  /** 通用设置：分组列表 <-> 单个设置项子页滑动容器。 */
  @Builder
  GeneralStack() {
    Stack({ alignContent: Alignment.TopStart }) {
      Column() {
        this.SettingsGeneralGroupPage()
      }
      .width('100%')
      .height('100%')
      .translate({ x: this.generalItemHomeActive() ? '0%' : '-28%' })
      .scale({
        x: this.generalItemHomeActive() ? 1 : 0.96,
        y: this.generalItemHomeActive() ? 1 : 0.96
      })
      .opacity(this.generalItemHomeActive() ? 1 : 0)
      .animation({ duration: 380, curve: curves.springMotion(0.34, 0.86) })
      .hitTestBehavior(this.generalItemHomeActive()
        ? HitTestMode.Default : HitTestMode.BLOCK_DESCENDANTS)

      Column() {
        this.SettingsGeneralItemPage()
      }
      .width('100%')
      .height('100%')
      .translate({ x: this.generalItemSubActive() ? '0%' : '28%' })
      .scale({
        x: this.generalItemSubActive() ? 1 : 0.96,
        y: this.generalItemSubActive() ? 1 : 0.96
      })
      .opacity(this.generalItemSubActive() ? 1 : 0)
      .animation({ duration: 380, curve: curves.springMotion(0.34, 0.86) })
      .hitTestBehavior(this.generalItemSubActive()
        ? HitTestMode.Default : HitTestMode.BLOCK_DESCENDANTS)
    }
    .width('100%')
    .layoutWeight(1)
    .clip(true)
  }

  /** 单个设置项底部操作：恢复默认（中性材质）与保存（强调材质），由 HdsTabs 承载系统沉浸光感。 */
  @Builder
  GeneralItemActionTabBar() {
    Column() {
      Row({ space: 10 }) {
        if (this.generalActiveItemUserSet()) {
          Button() {
            Text('恢复默认')
              .fontSize(15)
              .fontWeight(600)
              .fontColor(this.nativeDark ? Light.TEXT : '#1F2937')
          }
          .height(50)
          .layoutWeight(1)
          .padding(0)
          .backgroundColor(Color.Transparent)
          .systemMaterial(actionButtonMaterial(this.systemNeutralTint()))
          .enabled(!this.settingBusy)
          .onClick(() => {
            this.restoreGeneralItemDefault().catch((_err: Object) => {});
          })
        }
        Button() {
          Text(this.settingBusy ? '保存中…' : '保存')
            .fontSize(15)
            .fontWeight(600)
            .fontColor(Color.White)
        }
        .height(50)
        .layoutWeight(1)
        .padding(0)
        .backgroundColor(Color.Transparent)
        .systemMaterial(actionButtonMaterial(this.systemAccentTint()))
        .enabled(!this.settingBusy)
        .onClick(() => {
          this.saveGeneralItem().catch((_err: Object) => {});
        })
      }
      .width('100%')
      .height('100%')
      .padding({ left: 16, right: 16, top: 8, bottom: 6 })
      .alignItems(VerticalAlign.Center)
    }
    .width('100%')
    .height('100%')
  }

  @Builder
  GeneralItemActionButton() {
    if (this.generalItemWritable()) {
      HdsTabs() {
        TabContent() {
        }
        .tabBar(this.GeneralItemActionTabBar())
      }
      .width('100%')
      .height(72)
      .vertical(false)
      .barPosition(BarPosition.End)
      .barHeight(72)
      .barBackgroundColor(Color.Transparent)
      .barBackgroundBlurStyle(BlurStyle.NONE)
      .transition(this.bottomActionEnterTransition())
    }
  }

  /** 通用设置分组浮窗底部操作：刷新 Host 通用设置，由 HdsTabs 承载系统沉浸光感。 */
  @Builder
  GeneralRefreshTabBar() {
    Column() {
      Button() {
        Text(this.generalRefreshing ? '刷新中…' : '刷新设置')
          .fontSize(15)
          .fontWeight(600)
          .fontColor(Color.White)
      }
      .height(50)
      .width('100%')
      .padding(0)
      .backgroundColor(Color.Transparent)
      .systemMaterial(actionButtonMaterial(this.systemAccentTint()))
      .onClick(() => {
        this.refreshGeneralSettings().catch((_err: Object) => {});
      })
    }
    .width('100%')
    .height('100%')
    .padding({ left: 16, right: 16, top: 8, bottom: 6 })
    .alignItems(HorizontalAlign.Center)
  }

  @Builder
  GeneralRefreshButton() {
    HdsTabs() {
      TabContent() {
      }
      .tabBar(this.GeneralRefreshTabBar())
    }
    .width('100%')
    .height(72)
    .vertical(false)
    .barPosition(BarPosition.End)
    .barHeight(72)
    .barBackgroundColor(Color.Transparent)
    .barBackgroundBlurStyle(BlurStyle.NONE)
    .transition(this.bottomActionEnterTransition())
  }

  @Builder
  SettingsGeneralContent() {
    this.GeneralStack()
  }

@Builder
  SettingsPermissionsContent() {
    Scroll() {
      Column({ space: 14 }) {
        if (this.permissionNote.length > 0) {
          Row({ space: 8 }) {
            SymbolGlyph($r('sys.symbol.lightbulb'))
              .fontSize(15)
              .fontColor([Light.ACCENT])
            Text(this.permissionNote)
              .fontSize(12)
              .lineHeight(18)
              .fontColor(Light.TEXT_SECONDARY)
              .layoutWeight(1)
          }
          .width('100%')
          .padding(12)
          .borderRadius(RADIUS_TILE)
          .backgroundColor(Light.ACCENT_SOFT_2)
          .alignItems(VerticalAlign.Top)
        }
        if (this.snap.permissionError.length > 0) {
          Row({ space: 8 }) {
            SymbolGlyph($r('sys.symbol.exclamationmark_circle'))
              .fontSize(15)
              .fontColor([Light.DANGER])
            Text(this.snap.permissionError)
              .fontSize(12)
              .lineHeight(18)
              .fontColor(Light.DANGER)
              .layoutWeight(1)
          }
          .width('100%')
          .padding(12)
          .borderRadius(RADIUS_TILE)
          .backgroundColor(Light.DANGER_SOFT)
          .alignItems(VerticalAlign.Top)
        }

        Column({ space: 10 }) {
          Row({ space: 12 }) {
            Stack({ alignContent: Alignment.Center }) {
              SymbolGlyph($r('sys.symbol.checkmark_circle'))
                .fontSize(19)
                .fontColor([Light.ACCENT])
            }
            .width(42)
            .height(42)
            .borderRadius(RADIUS_PILL)
            .backgroundColor(this.nativeDark ? '#20304A' : '#E6EEFF')

            Column({ space: 3 }) {
              Text('新会话默认权限')
                .fontSize(15)
                .fontWeight(600)
                .fontColor(Light.TEXT)
              Text(this.homePermissionLabel())
                .fontSize(12)
                .fontColor(Light.TEXT_SECONDARY)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
            }
            .alignItems(HorizontalAlign.Start)
            .layoutWeight(1)

            Row({ space: 3 }) {
              Text('修改')
                .fontSize(12)
                .fontWeight(600)
                .fontColor(Light.ACCENT)
              SymbolGlyph($r('sys.symbol.chevron_right'))
                .fontSize(12)
                .fontColor([Light.ACCENT])
            }
            .height(34)
            .padding({ left: 11, right: 8 })
            .borderRadius(17)
            .backgroundColor(Light.ACCENT_SOFT)
            .alignItems(VerticalAlign.Center)
            .clickEffect({ level: ClickEffectLevel.LIGHT, scale: PRESS_SCALE_SMALL })
            .onClick(() => { this.openPermissionSheet('default'); })
          }
          .width('100%')
          .alignItems(VerticalAlign.Center)

          Text('对应 Host 设置 permission.defaultPreset，影响之后创建的新会话。')
            .fontSize(12)
            .lineHeight(16)
            .fontColor(Light.TEXT_TERTIARY)
            .width('100%')
        }
        .width('100%')
        .padding(14)
        .borderRadius(RADIUS_CARD)
        .backgroundColor(Light.SURFACE_ELEVATED)
        .border({ width: 0.8, color: Light.BORDER })
        .shadow({ radius: 18, color: Light.SHADOW_SOFT, offsetX: 0, offsetY: 6 })
        .alignItems(HorizontalAlign.Start)
        .opacity(this.sheetReveal ? 1 : 0)
        .translate({ y: this.sheetReveal ? 0 : 14 })
        .animation({ duration: 420, curve: curves.springMotion(0.36, 0.86) })

        Column({ space: 10 }) {
          Row({ space: 12 }) {
            Stack({ alignContent: Alignment.Center }) {
              WebUiIcon({ glyph: WebUiGlyph.SHIELD, iconSize: 20, color: Light.ACCENT, strokeWidth: 1.2 })
            }
            .width(42)
            .height(42)
            .borderRadius(RADIUS_PILL)
            .backgroundColor(this.nativeDark ? '#20304A' : '#E6EEFF')

            Column({ space: 3 }) {
              Text('当前会话权限')
                .fontSize(15)
                .fontWeight(600)
                .fontColor(Light.TEXT)
              Text(this.snap.selectedSessionId.length > 0
                ? this.permissionLabelForTarget(this.sessionPermissionValue(), 'session')
                : '未选择会话')
                .fontSize(12)
                .fontColor(Light.TEXT_SECONDARY)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
            }
            .alignItems(HorizontalAlign.Start)
            .layoutWeight(1)

            Row({ space: 3 }) {
              Text('修改')
                .fontSize(12)
                .fontWeight(600)
                .fontColor(this.snap.selectedSessionId.length > 0 ? Light.ACCENT : Light.TEXT_TERTIARY)
              SymbolGlyph($r('sys.symbol.chevron_right'))
                .fontSize(12)
                .fontColor([this.snap.selectedSessionId.length > 0 ? Light.ACCENT : Light.TEXT_TERTIARY])
            }
            .height(34)
            .padding({ left: 11, right: 8 })
            .borderRadius(17)
            .backgroundColor(this.snap.selectedSessionId.length > 0
              ? Light.ACCENT_SOFT : (this.nativeDark ? '#222533' : '#F1F3F7'))
            .alignItems(VerticalAlign.Center)
            .enabled(this.snap.selectedSessionId.length > 0)
            .clickEffect({ level: ClickEffectLevel.LIGHT, scale: PRESS_SCALE_SMALL })
            .onClick(() => { this.openPermissionSheet('session'); })
          }
          .width('100%')
          .alignItems(VerticalAlign.Center)

          Text('通过 Host 权限预设接口切换当前会话权限，需要先选中会话。')
            .fontSize(12)
            .lineHeight(16)
            .fontColor(Light.TEXT_TERTIARY)
            .width('100%')
        }
        .width('100%')
        .padding(14)
        .borderRadius(RADIUS_CARD)
        .backgroundColor(Light.SURFACE_ELEVATED)
        .border({ width: 0.8, color: Light.BORDER })
        .shadow({ radius: 18, color: Light.SHADOW_SOFT, offsetX: 0, offsetY: 6 })
        .alignItems(HorizontalAlign.Start)
        .opacity(this.sheetReveal ? 1 : 0)
        .translate({ y: this.sheetReveal ? 0 : 16 })
        .animation({ duration: 420, delay: 60, curve: curves.springMotion(0.36, 0.86) })

        Button('重新读取权限目录')
          .fontSize(13)
          .fontWeight(600)
          .height(44)
          .width('100%')
          .borderRadius(RADIUS_CARD)
          .backgroundColor(Light.ACCENT_SOFT)
          .fontColor(Light.ACCENT)
          .clickEffect({ level: ClickEffectLevel.LIGHT, scale: PRESS_SCALE_SMALL })
          .onClick(() => {
            this.hub.refreshPermissionCatalog().catch((_err: Object) => {});
          })
          .opacity(this.sheetReveal ? 1 : 0)
          .translate({ y: this.sheetReveal ? 0 : 18 })
          .animation({ duration: 420, delay: 120, curve: curves.springMotion(0.36, 0.86) })
      }
      .width('100%')
      .padding({ left: 16, right: 16, bottom: 24 })
    }
    .width('100%')
    .layoutWeight(1)
    .align(Alignment.TopStart)
    .scrollBar(BarState.Off)
    .onAppear(() => {
      this.startSheetReveal();
    })
    .onDisAppear(() => {
      this.stopSheetReveal();
    })
  }

  private usageSpeed(): string {
    const ms: number = this.snap.statsDecodeMs;
    if (ms <= 0 || this.snap.statsDecodeTokens <= 0) { return '—'; }
    return Math.round(this.snap.statsDecodeTokens * 1000 / ms) + ' tok/s';
  }

  private usageCacheRate(): string {
    const total: number = this.snap.tokensUncachedInput + this.snap.tokensCacheRead + this.snap.tokensCacheWrite;
    return total > 0 ? Math.round(100 * this.snap.tokensCacheRead / total) + '%' : '—';
  }

  private sessionAgentLabel(): ResourceStr {
    const id: string = this.snap.agentPreset;
    const known = this.snap.presets.find((preset: AgentPresetRow) => preset.id === id);
    return known !== undefined ? this.agentPresetTitle(known) : id;
  }

  @Builder
  SettingsUsageContent() {
    Scroll() {
      Column({ space: 12 }) {
        if (this.snap.agentPreset.length > 0) {
          Row() {
            Text($r('app.string.chat_session_preset')).fontSize(13).fontColor(Light.TEXT_SECONDARY)
            Blank()
            Text(this.sessionAgentLabel()).fontSize(13).fontColor(Light.TEXT).maxLines(1)
              .constraintSize({ maxWidth: '60%' }).textOverflow({ overflow: TextOverflow.Ellipsis })
          }
          .width('100%')
          .padding({ left: 12, right: 12 })
        }
        Row({ space: 12 }) {
          Column({ space: 4 }) {
            Text('轮次')
              .fontSize(12)
              .fontColor(Light.TEXT_SECONDARY)
            Text(`${this.snap.statsTurns}`)
              .fontSize(24)
              .fontWeight(FontWeight.Medium)
              .fontColor(Light.TEXT)
          }
          .layoutWeight(1)
          .padding(14)
          .borderRadius(18)
          .backgroundColor(Light.SURFACE)
          .border({ width: 0.5, color: Light.BORDER })
          .alignItems(HorizontalAlign.Start)

          Column({ space: 4 }) {
            Text('步数')
              .fontSize(12)
              .fontColor(Light.TEXT_SECONDARY)
            Text(`${this.snap.statsSteps}`)
              .fontSize(24)
              .fontWeight(FontWeight.Medium)
              .fontColor(Light.TEXT)
          }
          .layoutWeight(1)
          .padding(14)
          .borderRadius(18)
          .backgroundColor(Light.SURFACE)
          .border({ width: 0.5, color: Light.BORDER })
          .alignItems(HorizontalAlign.Start)
        }
        .width('100%')

        Row({ space: 12 }) {
          Text(this.usageSpeed()).fontSize(14).fontColor(Light.TEXT).fontWeight(FontWeight.Medium)
          Blank()
          Text($r('app.string.chat_cache_rate')).fontSize(13).fontColor(Light.TEXT_SECONDARY)
          Text(this.usageCacheRate()).fontSize(14).fontColor(Light.TEXT).fontWeight(FontWeight.Medium)
        }
        .width('100%')
        .padding(14)
        .borderRadius(18)
        .backgroundColor(Light.SURFACE)

        if (this.chatCompactUsage) {
          Column({ space: 10 }) {
            Row() {
              Text($r('app.string.chat_usage_total')).fontSize(13).fontColor(Light.TEXT_SECONDARY).layoutWeight(1)
              Text(`${this.snap.tokensUncachedInput + this.snap.tokensCacheRead + this.snap.tokensCacheWrite}`).fontSize(13).fontColor(Light.TEXT)
            }.width('100%')
            Row() {
              Text('输出').fontSize(13).fontColor(Light.TEXT_SECONDARY).layoutWeight(1)
              Text(`${this.snap.tokensOutput}`).fontSize(13).fontColor(Light.TEXT)
            }.width('100%')
          }
          .width('100%')
          .padding(14)
          .borderRadius(18)
          .backgroundColor(Light.SURFACE)
        } else {
          Column({ space: 10 }) {
            Row() {
              Text('模型用时').fontSize(13).fontColor(Light.TEXT_SECONDARY).layoutWeight(1)
              Text(timeText(this.snap.statsLlmMs)).fontSize(13).fontColor(Light.TEXT)
            }.width('100%')
            Divider().strokeWidth(0.5).color(Light.DIVIDER)
            Row() {
              Text('工具用时').fontSize(13).fontColor(Light.TEXT_SECONDARY).layoutWeight(1)
              Text(timeText(this.snap.statsToolMs)).fontSize(13).fontColor(Light.TEXT)
            }.width('100%')
            Divider().strokeWidth(0.5).color(Light.DIVIDER)
            Row() {
              Text($r('app.string.chat_ttft_avg')).fontSize(13).fontColor(Light.TEXT_SECONDARY).layoutWeight(1)
              Text(this.snap.statsTtftSteps > 0
                ? timeText(Math.round(this.snap.statsTtftMs / this.snap.statsTtftSteps)) : '—')
                .fontSize(13).fontColor(Light.TEXT)
            }.width('100%')
            Divider().strokeWidth(0.5).color(Light.DIVIDER)
            Row() {
              Text($r('app.string.chat_decode_stats')).fontSize(13).fontColor(Light.TEXT_SECONDARY).layoutWeight(1)
              Text(`${this.snap.statsDecodeTokens} tokens · ${timeText(this.snap.statsDecodeMs)}`).fontSize(13).fontColor(Light.TEXT)
            }.width('100%')
          }
          .width('100%')
          .padding(14)
          .borderRadius(18)
          .backgroundColor(Light.SURFACE)
          .border({ width: 0.5, color: Light.BORDER })

          SectionTitle('Token 用量', `${this.snap.tokensUncachedInput + this.snap.tokensOutput + this.snap.tokensCacheRead + this.snap.tokensCacheWrite}`)
          Column({ space: 10 }) {
            Row() {
              Text('未缓存输入').fontSize(13).fontColor(Light.TEXT_SECONDARY).layoutWeight(1)
              Text(`${this.snap.tokensUncachedInput}`).fontSize(13).fontColor(Light.TEXT)
            }.width('100%')
            Divider().strokeWidth(0.5).color(Light.DIVIDER)
            Row() {
              Text('输出').fontSize(13).fontColor(Light.TEXT_SECONDARY).layoutWeight(1)
              Text(`${this.snap.tokensOutput}`).fontSize(13).fontColor(Light.TEXT)
            }.width('100%')
            Divider().strokeWidth(0.5).color(Light.DIVIDER)
            Row() {
              Text('缓存读取').fontSize(13).fontColor(Light.TEXT_SECONDARY).layoutWeight(1)
              Text(`${this.snap.tokensCacheRead}`).fontSize(13).fontColor(Light.TEXT)
            }.width('100%')
            Divider().strokeWidth(0.5).color(Light.DIVIDER)
            Row() {
              Text('缓存写入').fontSize(13).fontColor(Light.TEXT_SECONDARY).layoutWeight(1)
              Text(`${this.snap.tokensCacheWrite}`).fontSize(13).fontColor(Light.TEXT)
            }.width('100%')
          }
          .width('100%')
          .padding(14)
          .borderRadius(18)
          .backgroundColor(Light.SURFACE)
          .border({ width: 0.5, color: Light.BORDER })
        }
        if (this.snap.statsTurns === 0 && this.snap.statsSteps === 0) {
          Text('当前会话还没有可用的用量统计；发起对话后会自动累计。')
            .fontSize(12)
            .lineHeight(18)
            .fontColor(Light.TEXT_TERTIARY)
            .width('100%')
        }
      }
      .width('100%')
      .padding({ left: 16, right: 16, bottom: 24 })
    }
    .width('100%')
    .layoutWeight(1)
    .align(Alignment.TopStart)
    .scrollBar(BarState.Off)
  }

  @Builder
  DiagnosticsHomeRow(title: string, subtitle: string, page: string, last: boolean) {
    Column() {
      Row({ space: 8 }) {
        Column({ space: 3 }) {
          Text(title)
            .fontSize(16)
            .fontWeight(600)
            .fontColor(Light.TEXT)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          Text(subtitle)
            .fontSize(12)
            .fontColor(Light.TEXT_SECONDARY)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1)
        SymbolGlyph($r('sys.symbol.chevron_right'))
          .fontSize(13)
          .fontColor([Light.TEXT_TERTIARY])
      }
      .width('100%')
      .height(64)
      .padding({ left: 18, right: 16 })
      .alignItems(VerticalAlign.Center)
      .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
      .animation({ duration: 120, curve: Curve.EaseOut })
      .onClick(() => { this.openDiagnosticsPage(page); })

      if (!last) {
        Divider()
          .color(Light.HAIRLINE)
          .strokeWidth(0.8)
          .margin({ left: 18, right: 18 })
      }
    }
    .width('100%')
  }

  /** 诊断与日志首页：极简三行入口，状态细节、事件与日志收进子页。 */
  @Builder
  SettingsDiagnosticsContent() {
    Scroll() {
      Column({ space: 12 }) {
        Column() {
          this.DiagnosticsHomeRow('连接状态',
            this.snap.authority.length > 0
              ? `${this.phaseLabel()} · ${this.snap.authority}` : this.phaseLabel(),
            'status', false)
          this.DiagnosticsHomeRow('未识别事件',
            this.snap.unknownEventTypes.length > 0
              ? `${this.snap.unknownEventTypes.length} 类事件` : '暂无未识别事件',
            'events', false)
          this.DiagnosticsHomeRow('运行日志',
            this.snap.trace.length > 0 ? `${this.snap.trace.length} 条记录` : '暂无运行日志',
            'logs', true)
        }
        .width('100%')
        .borderRadius(RADIUS_CARD)
        .clip(true)
        .backgroundColor(Light.SURFACE_ELEVATED)
        .border({ width: 0.8, color: Light.BORDER })
        .shadow({ radius: 18, color: Light.SHADOW_SOFT, offsetX: 0, offsetY: 6 })
        .opacity(this.sheetReveal ? 1 : 0)
        .translate({ y: this.sheetReveal ? 0 : 16 })
        .animation({ duration: 420, delay: 60, curve: curves.springMotion(0.36, 0.86) })

        if (this.diagnosticsNote.length > 0) {
          Row({ space: 8 }) {
            SymbolGlyph($r('sys.symbol.lightbulb'))
              .fontSize(15)
              .fontColor([Light.ACCENT])
            Text(this.diagnosticsNote)
              .fontSize(12)
              .lineHeight(18)
              .fontColor(Light.TEXT_SECONDARY)
              .layoutWeight(1)
          }
          .width('100%')
          .padding(12)
          .borderRadius(RADIUS_TILE)
          .backgroundColor(Light.ACCENT_SOFT_2)
          .alignItems(VerticalAlign.Top)
          .transition(TransitionEffect.OPACITY.animation({ duration: 220, curve: Curve.EaseOut }))
        }
        LiveViewDebugPanel()
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 2, bottom: 24 })
    }
    .width('100%')
    .layoutWeight(1)
    .align(Alignment.TopStart)
    .scrollBar(BarState.Off)
    .onAppear(() => {
      this.startSheetReveal();
    })
    .onDisAppear(() => {
      this.stopSheetReveal();
    })
  }

  /** 连接状态子页：阶段、地址、流与最近错误。 */
  @Builder
  DiagnosticsStatusPage() {
    Scroll() {
      Column() {
        Column({ space: 12 }) {
          Row({ space: 8 }) {
            Circle({ width: 8, height: 8 }).fill(this.phaseColor())
            Text(this.phaseLabel())
              .fontSize(16)
              .fontWeight(600)
              .fontColor(Light.TEXT)
              .layoutWeight(1)
            Text(`流 ${this.snap.activeStreams} · 待发 ${this.snap.outbox}`)
              .fontSize(12)
              .fontColor(Light.TEXT_TERTIARY)
          }
          .width('100%')
          .alignItems(VerticalAlign.Center)

          Divider()
            .strokeWidth(0.8)
            .color(Light.HAIRLINE)

          Column({ space: 4 }) {
            Text('Host 地址')
              .fontSize(12)
              .fontColor(Light.TEXT_TERTIARY)
            Text(this.snap.authority.length > 0 ? this.snap.authority : '未知 Host 地址')
              .fontSize(14)
              .fontWeight(500)
              .fontColor(Light.TEXT)
              .maxLines(2)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .width('100%')
          }
          .alignItems(HorizontalAlign.Start)
          .width('100%')

          if (this.snap.lastError.length > 0) {
            Row({ space: 8 }) {
              SymbolGlyph($r('sys.symbol.exclamationmark_circle'))
                .fontSize(15)
                .fontColor([Light.DANGER])
              Text(this.snap.lastError)
                .fontSize(12)
                .lineHeight(18)
                .fontColor(Light.DANGER)
                .layoutWeight(1)
            }
            .width('100%')
            .padding(12)
            .borderRadius(RADIUS_TILE)
            .backgroundColor(Light.DANGER_SOFT)
            .alignItems(VerticalAlign.Top)
          }

          if (this.diagnosticsNote.length > 0) {
            Row({ space: 8 }) {
              SymbolGlyph($r('sys.symbol.lightbulb'))
                .fontSize(15)
                .fontColor([Light.ACCENT])
              Text(this.diagnosticsNote)
                .fontSize(12)
                .lineHeight(18)
                .fontColor(Light.TEXT_SECONDARY)
                .layoutWeight(1)
            }
            .width('100%')
            .padding(12)
            .borderRadius(RADIUS_TILE)
            .backgroundColor(Light.ACCENT_SOFT_2)
            .alignItems(VerticalAlign.Top)
          }
        }
        .width('100%')
        .padding(16)
        .borderRadius(RADIUS_CARD)
        .backgroundColor(Light.SURFACE_ELEVATED)
        .border({ width: 0.8, color: Light.BORDER })
        .shadow({ radius: 18, color: Light.SHADOW_SOFT, offsetX: 0, offsetY: 6 })
        .alignItems(HorizontalAlign.Start)
        .opacity(this.sheetReveal ? 1 : 0)
        .translate({ y: this.sheetReveal ? 0 : 16 })
        .animation({ duration: 420, delay: 60, curve: curves.springMotion(0.36, 0.86) })
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 2, bottom: 24 })
    }
    .width('100%')
    .layoutWeight(1)
    .align(Alignment.TopStart)
    .scrollBar(BarState.Off)
  }

  /** 未识别事件子页：按类型列出的极简列表。 */
  @Builder
  DiagnosticsEventsPage() {
    Scroll() {
      Column() {
        if (this.snap.unknownEventTypes.length === 0) {
          Row({ space: 12 }) {
            Stack({ alignContent: Alignment.Center }) {
              SymbolGlyph($r('sys.symbol.checkmark_circle'))
                .fontSize(18)
                .fontColor([Light.SUCCESS])
            }
            .width(40)
            .height(40)
            .borderRadius(13)
            .backgroundColor(Light.SUCCESS_SOFT)
            Text('暂无未识别事件')
              .fontSize(13)
              .fontColor(Light.TEXT_SECONDARY)
              .layoutWeight(1)
          }
          .width('100%')
          .padding(14)
          .borderRadius(RADIUS_CARD)
          .backgroundColor(Light.SURFACE_ELEVATED)
          .border({ width: 0.8, color: Light.BORDER })
          .alignItems(VerticalAlign.Center)
        } else {
          Column() {
            ForEach(this.snap.unknownEventTypes, (eventType: string, index: number) => {
              Column() {
                Row({ space: 12 }) {
                  Stack({ alignContent: Alignment.Center }) {
                    SymbolGlyph($r('sys.symbol.exclamationmark_circle'))
                      .fontSize(17)
                      .fontColor([Light.WARNING])
                  }
                  .width(36)
                  .height(36)
                  .borderRadius(12)
                  .backgroundColor(Light.WARNING_SOFT)
                  Text(eventType)
                    .fontSize(14)
                    .fontColor(Light.TEXT)
                    .layoutWeight(1)
                    .maxLines(2)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                }
                .width('100%')
                .padding({ left: 14, right: 14, top: 12, bottom: 12 })
                .alignItems(VerticalAlign.Center)
                if (index < this.snap.unknownEventTypes.length - 1) {
                  Divider()
                    .strokeWidth(0.8)
                    .color(Light.DIVIDER)
                    .margin({ left: 62, right: 14 })
                }
              }
              .width('100%')
            }, (eventType: string) => eventType)
          }
          .width('100%')
          .borderRadius(RADIUS_CARD)
          .clip(true)
          .backgroundColor(Light.SURFACE_ELEVATED)
          .border({ width: 0.8, color: Light.BORDER })
          .shadow({ radius: 18, color: Light.SHADOW_SOFT, offsetX: 0, offsetY: 6 })
        }
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 2, bottom: 24 })
      .opacity(this.sheetReveal ? 1 : 0)
      .translate({ y: this.sheetReveal ? 0 : 16 })
      .animation({ duration: 420, delay: 60, curve: curves.springMotion(0.36, 0.86) })
    }
    .width('100%')
    .layoutWeight(1)
    .align(Alignment.TopStart)
    .scrollBar(BarState.Off)
  }

  /** 运行日志子页：最近记录文本卡。 */
  @Builder
  DiagnosticsLogsPage() {
    Scroll() {
      Column() {
        if (this.snap.trace.length === 0) {
          Row({ space: 12 }) {
            Stack({ alignContent: Alignment.Center }) {
              SymbolGlyph($r('sys.symbol.doc_text'))
                .fontSize(18)
                .fontColor([Light.TEXT_TERTIARY])
            }
            .width(40)
            .height(40)
            .borderRadius(13)
            .backgroundColor(this.nativeDark ? '#222533' : '#F1F3F7')
            Text('暂无运行日志')
              .fontSize(13)
              .fontColor(Light.TEXT_SECONDARY)
              .layoutWeight(1)
          }
          .width('100%')
          .padding(14)
          .borderRadius(RADIUS_CARD)
          .backgroundColor(Light.SURFACE_ELEVATED)
          .border({ width: 0.8, color: Light.BORDER })
          .alignItems(VerticalAlign.Center)
        } else {
          Column({ space: 8 }) {
            Text(`最近 ${Math.min(25, this.snap.trace.length)} 条 / 共 ${this.snap.trace.length} 条`)
              .fontSize(12)
              .fontColor(Light.TEXT_TERTIARY)
              .width('100%')
            Text(this.snap.trace.slice(Math.max(0, this.snap.trace.length - 25)).join('\n'))
              .fontSize(12)
              .lineHeight(17)
              .fontColor(Light.TEXT_SECONDARY)
              .width('100%')
              .maxLines(80)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
          }
          .width('100%')
          .padding(14)
          .borderRadius(RADIUS_CARD)
          .backgroundColor(Light.SURFACE_ELEVATED)
          .border({ width: 0.8, color: Light.BORDER })
          .shadow({ radius: 18, color: Light.SHADOW_SOFT, offsetX: 0, offsetY: 6 })
          .alignItems(HorizontalAlign.Start)
        }
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 2, bottom: 24 })
      .opacity(this.sheetReveal ? 1 : 0)
      .translate({ y: this.sheetReveal ? 0 : 16 })
      .animation({ duration: 420, delay: 60, curve: curves.springMotion(0.36, 0.86) })
    }
    .width('100%')
    .layoutWeight(1)
    .align(Alignment.TopStart)
    .scrollBar(BarState.Off)
  }

  /** 诊断与日志首页 <-> 连接状态 / 未识别事件 / 运行日志 子页滑动容器。 */
  @Builder
  DiagnosticsStack() {
    Stack({ alignContent: Alignment.TopStart }) {
      Column() {
        this.SettingsDiagnosticsContent()
      }
      .width('100%')
      .height('100%')
      .translate({ x: this.diagnosticsHomeActive() ? '0%' : '-28%' })
      .scale({
        x: this.diagnosticsHomeActive() ? 1 : 0.96,
        y: this.diagnosticsHomeActive() ? 1 : 0.96
      })
      .opacity(this.diagnosticsHomeActive() ? 1 : 0)
      .animation({ duration: 380, curve: curves.springMotion(0.34, 0.86) })
      .hitTestBehavior(this.diagnosticsHomeActive()
        ? HitTestMode.Default : HitTestMode.BLOCK_DESCENDANTS)

      Column() {
        this.DiagnosticsStatusPage()
      }
      .width('100%')
      .height('100%')
      .translate({ x: this.diagnosticsSubActive('status') ? '0%' : '28%' })
      .scale({
        x: this.diagnosticsSubActive('status') ? 1 : 0.96,
        y: this.diagnosticsSubActive('status') ? 1 : 0.96
      })
      .opacity(this.diagnosticsSubActive('status') ? 1 : 0)
      .animation({ duration: 380, curve: curves.springMotion(0.34, 0.86) })
      .hitTestBehavior(this.diagnosticsSubActive('status')
        ? HitTestMode.Default : HitTestMode.BLOCK_DESCENDANTS)

      Column() {
        this.DiagnosticsEventsPage()
      }
      .width('100%')
      .height('100%')
      .translate({ x: this.diagnosticsSubActive('events') ? '0%' : '28%' })
      .scale({
        x: this.diagnosticsSubActive('events') ? 1 : 0.96,
        y: this.diagnosticsSubActive('events') ? 1 : 0.96
      })
      .opacity(this.diagnosticsSubActive('events') ? 1 : 0)
      .animation({ duration: 380, curve: curves.springMotion(0.34, 0.86) })
      .hitTestBehavior(this.diagnosticsSubActive('events')
        ? HitTestMode.Default : HitTestMode.BLOCK_DESCENDANTS)

      Column() {
        this.DiagnosticsLogsPage()
      }
      .width('100%')
      .height('100%')
      .translate({ x: this.diagnosticsSubActive('logs') ? '0%' : '28%' })
      .scale({
        x: this.diagnosticsSubActive('logs') ? 1 : 0.96,
        y: this.diagnosticsSubActive('logs') ? 1 : 0.96
      })
      .opacity(this.diagnosticsSubActive('logs') ? 1 : 0)
      .animation({ duration: 380, curve: curves.springMotion(0.34, 0.86) })
      .hitTestBehavior(this.diagnosticsSubActive('logs')
        ? HitTestMode.Default : HitTestMode.BLOCK_DESCENDANTS)
    }
    .width('100%')
    .layoutWeight(1)
    .clip(true)
  }

  /** 诊断与日志底部操作栏：清理缓存（中性材质）与运行诊断（强调材质），由 HdsTabs 承载系统沉浸光感。 */
  @Builder
  DiagnosticsActionTabBar() {
    Column() {
      Row({ space: 10 }) {
        Button() {
          Text('清理本机缓存')
            .fontSize(15)
            .fontWeight(600)
            .fontColor(this.nativeDark ? Light.TEXT : '#1F2937')
        }
          .height(50)
          .layoutWeight(1)
          .padding(0)
          .backgroundColor(Color.Transparent)
          .systemMaterial(actionButtonMaterial(this.systemNeutralTint()))
          .onClick(() => {
            this.hub.clearLocalCache();
            this.diagnosticsNote = '已清理本机缓存';
          })

        Button() {
          Text('运行诊断')
            .fontSize(15)
            .fontWeight(600)
            .fontColor(Color.White)
        }
          .height(50)
          .layoutWeight(1)
          .padding(0)
          .backgroundColor(Color.Transparent)
          .systemMaterial(actionButtonMaterial(this.systemAccentTint()))
          .onClick(() => { this.diagnoseNow().catch((_err: Object) => {}); })
      }
      .width('100%')
      .height('100%')
      .padding({ left: 16, right: 16, top: 8, bottom: 6 })
      .alignItems(VerticalAlign.Center)
    }
    .width('100%')
    .height('100%')
  }

  @Builder
  DiagnosticsActionButton() {
    HdsTabs() {
      TabContent() {
      }
      .tabBar(this.DiagnosticsActionTabBar())
    }
    .width('100%')
    .height(72)
    .vertical(false)
    .barPosition(BarPosition.End)
    .barHeight(72)
    .barBackgroundColor(Color.Transparent)
    .barBackgroundBlurStyle(BlurStyle.NONE)
    .transition(TransitionEffect.OPACITY.animation({ duration: 260, curve: Curve.EaseOut })
      .combine(TransitionEffect.translate({ x: 64, y: 12 }).animation({
        duration: 320,
        curve: curves.springMotion(0.34, 0.86)
      })))
  }

  @Builder
  ThemeSheetContent() {
    Scroll() {
      Column({ space: 12 }) {
        Column() {
          this.SystemRadioRow('theme', 'system', '跟随系统', '', false)
          this.SystemRadioRow('theme', 'light', '浅色', '', false)
          this.SystemRadioRow('theme', 'dark', '深色', '', true)
        }
        .width('100%')
        .borderRadius(RADIUS_CARD)
        .backgroundColor(Light.SURFACE)
        .border({ width: 0.5, color: Light.BORDER })
        .shadow({ radius: 18, color: Light.SHADOW_SOFT, offsetX: 0, offsetY: 6 })
        Text('选择「跟随系统」时，会随设备深浅色自动切换。')
          .fontSize(12)
          .lineHeight(17)
          .fontColor(Light.TEXT_TERTIARY)
          .width('100%')
          .padding({ left: 4, right: 4 })
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 6, bottom: 24 })
      .alignItems(HorizontalAlign.Start)
    }
    .width('100%')
    .layoutWeight(1)
    .align(Alignment.TopStart)
    .scrollBar(BarState.Off)
  }

  @Builder
  StyleSheetContent() {
    Scroll() {
      Column({ space: 12 }) {
        Column() {
          this.SystemRadioRow('style', UiStyle.HARMONY, '鸿蒙原生', '更轻快，适合日常使用', false)
          this.SystemRadioRow('style', UiStyle.DSH, '官方 DSH', '保留完整官方 Web 界面', true)
        }
        .width('100%')
        .borderRadius(RADIUS_CARD)
        .backgroundColor(Light.SURFACE)
        .border({ width: 0.5, color: Light.BORDER })
        .shadow({ radius: 18, color: Light.SHADOW_SOFT, offsetX: 0, offsetY: 6 })
        Text('切换风格不会重启 Host，也不会丢失当前会话；每台设备独立保存。')
          .fontSize(12)
          .lineHeight(17)
          .fontColor(Light.TEXT_TERTIARY)
          .width('100%')
          .padding({ left: 4, right: 4 })
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 6, bottom: 24 })
      .alignItems(HorizontalAlign.Start)
    }
    .width('100%')
    .layoutWeight(1)
    .align(Alignment.TopStart)
    .scrollBar(BarState.Off)
  }

  @Builder
  SettingsSheetContent() {
    if (this.settingsTab === 'theme' || this.settingsTab === 'appearance') {
      this.ThemeSheetContent()
    } else if (this.settingsTab === 'style') {
      this.StyleSheetContent()
    } else if (this.settingsTab === 'general') {
      this.SettingsGeneralContent()
    } else if (this.settingsTab === 'permissions') {
      this.SettingsPermissionsContent()
    } else if (this.settingsTab === 'models') {
      this.SettingsModelsContent()
    } else if (this.settingsTab === 'credentials') {
      this.SettingsCredentialsContent()
    } else if (this.settingsTab === 'plugins') {
      this.SettingsPluginsContent()
    } else if (this.settingsTab === 'skills') {
      this.SettingsSkillsContent()
    } else if (this.settingsTab === 'presets') {
      this.SettingsPresetsContent()
    } else if (this.settingsTab === 'usage') {
      this.SettingsUsageContent()
    } else if (this.settingsTab === 'diagnostics') {
      this.DiagnosticsStack()
    } else {
      this.ThemeSheetContent()
    }
  }

  @Builder
  NewSessionActionTabBar() {
    Column() {
      Button() {
        Row({ space: 8 }) {
          if (this.creatingSession) {
            LoadingProgress()
              .width(18)
              .height(18)
              .color(Color.White)
          }
          Text(this.creatingSession ? '正在创建…' : '创建会话')
            .fontSize(15)
            .fontWeight(600)
            .fontColor(Color.White)
        }
        .height('100%')
        .alignItems(VerticalAlign.Center)
        .justifyContent(FlexAlign.Center)
      }
        .height(50)
        .width('100%')
        .padding(0)
        .backgroundColor(Color.Transparent)
        .systemMaterial(actionButtonMaterial(this.systemAccentTint()))
        .enabled(!this.creatingSession)
        .opacity(this.creatingSession ? 0.65 : 1)
        .onClick(() => {
          this.confirmNewSession().catch((_err: Object) => {});
        })
    }
    .width('100%')
    .height('100%')
    .padding({ left: 16, right: 16, top: 8, bottom: 6 })
    .justifyContent(FlexAlign.Center)
  }

  @Builder
  NewSessionActionButton() {
    HdsTabs() {
      TabContent() {
      }
      .tabBar(this.NewSessionActionTabBar())
    }
    .width('100%')
    .height(72)
    .vertical(false)
    .barPosition(BarPosition.End)
    .barHeight(72)
    .barBackgroundColor(Color.Transparent)
    .barBackgroundBlurStyle(BlurStyle.NONE)
  }

  /** 新建会话根页与工作空间子页共用的固定底栏槽位，进入工作空间与子页退回时做 3D 翻转交接。 */
  @Builder
  NewSessionBottomActions() {
    Stack({ alignContent: Alignment.Bottom }) {
      Column() {
        if (this.bottomFace === 'workspace') {
          this.WorkspaceActionTabs()
        } else if (this.bottomFace === '') {
          this.NewSessionActionButton()
        }
      }
      .width('100%')
      .height(72)
      .rotate({
        x: 0,
        y: 1,
        z: 0,
        angle: this.bottomAngle,
        perspective: 1100
      })
      .scale({ x: this.bottomScale, y: this.bottomScale })
      .opacity(this.bottomOpacity)
      .translate({ y: this.bottomOffsetY })
      .hitTestBehavior(this.bottomFlipping ? HitTestMode.Block : HitTestMode.Default)
    }
    .width('100%')
    .height(72)
    .transition(TransitionEffect.OPACITY.animation({ duration: 240, curve: Curve.EaseOut })
      .combine(TransitionEffect.translate({ y: 12 }).animation({
        duration: 320,
        curve: curves.springMotion(0.34, 0.86)
      })))
  }

  @Builder
  NewSessionOptionRow(title: string, page: string, last: boolean) {
    Column() {
      Row({ space: 12 }) {
        Text(title)
          .fontSize(15)
          .fontWeight(500)
          .fontColor(Light.TEXT)
          .maxLines(1)

        Text(this.newSessionSummaryFor(page))
          .fontSize(12)
          .fontColor(Light.TEXT_SECONDARY)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .textAlign(TextAlign.End)
          .layoutWeight(1)

        SymbolGlyph($r('sys.symbol.chevron_right'))
          .fontSize(13)
          .fontColor([Light.TEXT_TERTIARY])
      }
      .width('100%')
      .height(60)
      .padding({ left: 18, right: 14 })
      .alignItems(VerticalAlign.Center)
      .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
      .animation({ duration: 120, curve: Curve.EaseOut })
      .onClick(() => { this.openNewSessionPage(page); })

      if (!last) {
        Divider()
          .color(Light.HAIRLINE)
          .strokeWidth(0.8)
          .margin({ left: 18, right: 14 })
      }
    }
    .width('100%')
  }

  @Builder
  NewSessionHomePage() {
    Scroll() {
      Column({ space: 14 }) {
        Column() {
          this.NewSessionOptionRow('工作空间', 'workspace', false)
          this.NewSessionOptionRow('模型', 'model', false)
          this.NewSessionOptionRow('Agent 预设', 'preset', false)
          this.NewSessionOptionRow('会话权限', 'permission', true)
        }
        .width('100%')
        .borderRadius(RADIUS_CARD)
        .clip(true)
        .backgroundColor(Light.SURFACE_ELEVATED)
        .border({ width: 0.8, color: Light.BORDER })
        .shadow({ radius: 18, color: Light.SHADOW_SOFT, offsetX: 0, offsetY: 6 })
        .opacity(this.sheetReveal ? 1 : 0)
        .translate({ y: this.sheetReveal ? 0 : 16 })
        .animation({ duration: 420, delay: 60, curve: curves.springMotion(0.36, 0.86) })
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 2, bottom: 20 })
    }
    .width('100%')
    .height('100%')
    .align(Alignment.TopStart)
    .scrollBar(BarState.Off)
    .onAppear(() => {
      this.startSheetReveal();
    })
    .onDisAppear(() => {
      this.stopSheetReveal();
    })
  }

  @Builder
  NewSessionModelRow(model: ModelOption, last: boolean) {
    Column() {
      Row({ space: 10 }) {
        Column({ space: 2 }) {
          Text(model.modelName.length > 0 ? model.modelName : model.modelId)
            .fontSize(15)
            .fontWeight(500)
            .fontColor(this.newModelProvider === model.provider && this.newModelId === model.modelId
              ? Light.ACCENT : Light.TEXT)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          if (model.providerName.length > 0 || model.provider.length > 0) {
            Text(model.providerName.length > 0 ? model.providerName : model.provider)
              .fontSize(12)
              .fontColor(Light.TEXT_SECONDARY)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
          }
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1)

        if (this.newModelProvider === model.provider && this.newModelId === model.modelId) {
          SymbolGlyph($r('sys.symbol.checkmark_circle'))
            .fontSize(17)
            .fontColor([Light.ACCENT])
        }
      }
      .width('100%')
      .height(60)
      .padding({ left: 18, right: 16 })
      .alignItems(VerticalAlign.Center)
      .linearGradient({
        angle: 120,
        colors: this.newModelProvider === model.provider && this.newModelId === model.modelId
          ? (this.nativeDark ? [['#1C2A45', 0], ['#25213D', 1]] : [['#EFF5FF', 0], ['#F5F1FF', 1]])
          : (this.nativeDark ? [['#181A21', 0], ['#181A21', 1]] : [['#FFFFFF', 0], ['#FFFFFF', 1]])
      })
      .stateStyles({ pressed: { .opacity(0.65) } })
      .animation({ duration: 120, curve: Curve.EaseOut })
      .onClick(() => { this.pickNewSessionModel(model); })

      if (!last) {
        Divider()
          .color(Light.HAIRLINE)
          .strokeWidth(0.8)
          .margin({ left: 18, right: 18 })
      }
    }
    .width('100%')
  }

  @Builder
  NewSessionModelPage() {
    Scroll() {
      Column({ space: 16 }) {
        if (this.snap.models.length === 0) {
          WebEmptyCard(WebUiGlyph.MODEL, '暂无可用模型', '模型目录会在连接 Host 后自动读取。')
        } else {
          ForEach(this.modelProviderGroups(), (group: ModelProviderGroup) => {
            Column({ space: 8 }) {
              Text(group.label)
                .fontSize(12)
                .fontWeight(600)
                .fontColor(Light.TEXT_SECONDARY)
                .padding({ left: 4 })
              Column() {
                ForEach(group.models, (model: ModelOption, index: number) => {
                  this.NewSessionModelRow(model, index === group.models.length - 1)
                }, (model: ModelOption) => `new-pick:${group.key}/${model.provider}/${model.modelId}`)
              }
              .width('100%')
              .borderRadius(RADIUS_CARD)
              .clip(true)
              .backgroundColor(Light.SURFACE_ELEVATED)
              .border({ width: 0.8, color: Light.BORDER })
              .shadow({ radius: 18, color: Light.SHADOW_SOFT, offsetX: 0, offsetY: 6 })
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start)
          }, (group: ModelProviderGroup) => `new-provider:${group.key}`)
        }
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 2, bottom: 20 })
    }
    .width('100%')
    .height('100%')
    .align(Alignment.TopStart)
    .scrollBar(BarState.Off)
    .onAppear(() => {
      this.startSheetReveal();
    })
    .onDisAppear(() => {
      this.stopSheetReveal();
    })
  }

  @Builder
  NewSessionPresetPage() {
    Column() {
      MobilePresetPicker({
        presets: this.snap.presets,
        selectedId: this.newAgentPreset,
        onPick: (id: string): void => { this.pickNewSessionAgentPreset(id); }
      })
    }
    .width('100%')
    .height('100%')
  }

  @Builder
  NewSessionPermissionPage() {
    Stack({ alignContent: Alignment.TopStart }) {
      Column() {
        this.PermissionDefaultPage()
      }
      .width('100%')
      .height('100%')
      .translate({ x: this.permissionConfirmOpen ? '-28%' : '0%' })
      .scale({
        x: this.permissionConfirmOpen ? 0.96 : 1,
        y: this.permissionConfirmOpen ? 0.96 : 1
      })
      .opacity(this.permissionConfirmOpen ? 0 : 1)
      .animation({ duration: 380, curve: curves.springMotion(0.34, 0.86) })
      .hitTestBehavior(this.permissionConfirmOpen
        ? HitTestMode.BLOCK_DESCENDANTS : HitTestMode.Default)

      Column() {
        this.PermissionConfirmPage()
      }
      .width('100%')
      .height('100%')
      .translate({ x: this.permissionConfirmOpen ? '0%' : '28%' })
      .scale({
        x: this.permissionConfirmOpen ? 1 : 0.96,
        y: this.permissionConfirmOpen ? 1 : 0.96
      })
      .opacity(this.permissionConfirmOpen ? 1 : 0)
      .animation({ duration: 380, curve: curves.springMotion(0.34, 0.86) })
      .hitTestBehavior(this.permissionConfirmOpen
        ? HitTestMode.Default : HitTestMode.BLOCK_DESCENDANTS)
    }
    .width('100%')
    .height('100%')
    .clip(true)
  }

  @Builder
  NewSessionSheetContent() {
    Stack({ alignContent: Alignment.TopStart }) {
      Column() {
        this.NewSessionHomePage()
      }
      .width('100%')
      .height('100%')
      .translate({ x: this.newSessionPage.length > 0 ? '-28%' : '0%' })
      .scale({
        x: this.newSessionPage.length > 0 ? 0.96 : 1,
        y: this.newSessionPage.length > 0 ? 0.96 : 1
      })
      .opacity(this.newSessionPage.length > 0 ? 0 : 1)
      .animation({ duration: 380, curve: curves.springMotion(0.34, 0.86) })
      .hitTestBehavior(this.newSessionPage.length > 0
        ? HitTestMode.BLOCK_DESCENDANTS : HitTestMode.Default)

      Column() {
        if (this.newSessionPage === 'workspace') {
          this.WorkspaceSheetContent()
        } else if (this.newSessionPage === 'model') {
          this.NewSessionModelPage()
        } else if (this.newSessionPage === 'preset') {
          this.NewSessionPresetPage()
        } else if (this.newSessionPage === 'permission') {
          this.NewSessionPermissionPage()
        }
      }
      .width('100%')
      .height('100%')
      .translate({ x: this.newSessionPage.length > 0 ? '0%' : '28%' })
      .scale({
        x: this.newSessionPage.length > 0 ? 1 : 0.96,
        y: this.newSessionPage.length > 0 ? 1 : 0.96
      })
      .opacity(this.newSessionPage.length > 0 ? 1 : 0)
      .animation({ duration: 380, curve: curves.springMotion(0.34, 0.86) })
      .hitTestBehavior(this.newSessionPage.length > 0
        ? HitTestMode.Default : HitTestMode.BLOCK_DESCENDANTS)
    }
    .width('100%')
    .layoutWeight(1)
    .clip(true)
  }

  private onPairingPrimaryAction(): void {
    if (this.pairingPage.length === 0 && this.pairingViewPage.length > 0) {
      return;
    }
    if (this.pairingViewPage === 'link') {
      this.handlePairingText(this.pairingUri).catch((_err: Object) => {});
      return;
    }
    if (this.pairingViewPage === 'local') {
      this.generateHostPairing().catch((_err: Object) => {});
      return;
    }
    if (this.pairingPage.length === 0) {
      this.clearPairingExit();
      this.pairingPage = 'scan';
      this.pairingViewPage = 'scan';
      this.pairingNote = '';
    }
    this.scanPairing().catch((_err: Object) => {});
  }

  @Builder
  PairingMethodRow(title: string, subtitle: string, page: string, last: boolean) {
    Column() {
      Row({ space: 8 }) {
        Column({ space: 3 }) {
          Text(title)
            .fontSize(16)
            .fontWeight(600)
            .fontColor(Light.TEXT)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          Text(subtitle)
            .fontSize(12)
            .fontColor(Light.TEXT_SECONDARY)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1)
        SymbolGlyph($r('sys.symbol.chevron_right'))
          .fontSize(13)
          .fontColor([Light.TEXT_TERTIARY])
      }
      .width('100%')
      .height(64)
      .padding({ left: 18, right: 16 })
      .alignItems(VerticalAlign.Center)
      .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
      .animation({ duration: 120, curve: Curve.EaseOut })
      .onClick(() => {
        this.openPairingPage(page);
      })

      if (!last) {
        Divider()
          .color(Light.HAIRLINE)
          .strokeWidth(0.8)
          .margin({ left: 18, right: 18 })
      }
    }
    .width('100%')
  }

  @Builder
  PairingNoteCard() {
    Row({ space: 8 }) {
      SymbolGlyph($r('sys.symbol.lightbulb'))
        .fontSize(15)
        .fontColor([Light.ACCENT])
      Text(this.pairingNote)
        .fontSize(12)
        .lineHeight(18)
        .fontColor(Light.TEXT_SECONDARY)
        .layoutWeight(1)
    }
    .width('100%')
    .padding(12)
    .borderRadius(RADIUS_TILE)
    .backgroundColor(Light.FIELD_BG)
    .alignItems(VerticalAlign.Top)
  }

  @Builder
  PairingHomePage() {
    Scroll() {
      Column({ space: 12 }) {
        if (this.pairingNote.length > 0) {
          this.PairingNoteCard()
        }

        Column() {
          this.PairingMethodRow('扫码配对', '扫描其他设备「被远程连接」的二维码', 'scan', false)
          this.PairingMethodRow('粘贴配对链接',
            '粘贴 dshkit:// 或 https:// 配对链接', 'link', false)
          this.PairingMethodRow('本机配对码',
            '让其他设备扫描二维码或输入配对码连接本机', 'local', true)
        }
        .width('100%')
        .borderRadius(RADIUS_CARD)
        .clip(true)
        .backgroundColor(Light.SURFACE_ELEVATED)
        .border({ width: 0.8, color: Light.BORDER })
        .shadow({ radius: 18, color: Light.SHADOW_SOFT, offsetX: 0, offsetY: 6 })
        .opacity(this.sheetReveal ? 1 : 0)
        .translate({ y: this.sheetReveal ? 0 : 16 })
        .animation({ duration: 420, delay: 60, curve: curves.springMotion(0.36, 0.86) })

        Text('配对成功后，主机会出现在「主机」列表，可直接切换并接管远端会话。')
          .fontSize(12)
          .lineHeight(16)
          .fontColor(Light.TEXT_TERTIARY)
          .width('100%')
          .padding({ left: 4, right: 4 })
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 2, bottom: 16 })
    }
    .width('100%')
    .height('100%')
    .align(Alignment.TopStart)
    .scrollBar(BarState.Off)
    .onAppear(() => {
      this.startSheetReveal();
    })
    .onDisAppear(() => {
      this.stopSheetReveal();
    })
  }

  @Builder
  PairingDetailPage() {
    Scroll() {
      Column({ space: 14 }) {
        if (this.pairingViewPage === 'scan') {
          Column({ space: 16 }) {
            Text('扫码添加主机')
              .fontSize(18)
              .fontWeight(700)
              .fontColor(Light.TEXT)
              .width('100%')
            Text('扫描其他设备「被远程连接」的二维码')
              .fontSize(13)
              .lineHeight(21)
              .fontColor(Light.TEXT_SECONDARY)
              .width('100%')

            if (this.ossCode.length > 0) {
              Column({ space: 5 }) {
                Text('8 位验证码')
                  .fontSize(12)
                  .fontColor(Light.TEXT_SECONDARY)
                Text(this.ossCode)
                  .fontSize(28)
                  .fontWeight(FontWeight.Bold)
                  .fontColor(Light.TEXT)
                  .letterSpacing(4)
                Text('请把这个验证码告诉对方，并在对方设备上确认绑定')
                  .fontSize(12)
                  .fontColor(Light.TEXT_SECONDARY)
                  .textAlign(TextAlign.Center)
              }
              .width('100%')
              .padding(14)
              .borderRadius(RADIUS_TILE)
              .backgroundColor(Light.FIELD_BG)
              .alignItems(HorizontalAlign.Center)
            }
            if (this.pairingNote.length > 0) {
              this.PairingNoteCard()
            }
          }
          .width('100%')
          .padding({ left: 20, right: 20, top: 20, bottom: 20 })
          .borderRadius(26)
          .backgroundColor(Light.SURFACE_ELEVATED)
          .border({ width: 0.8, color: Light.BORDER })
          .shadow({ radius: 20, color: Light.SHADOW_SOFT, offsetX: 0, offsetY: 8 })
          .alignItems(HorizontalAlign.Start)
          .opacity(this.sheetReveal ? 1 : 0)
          .translate({ y: this.sheetReveal ? 0 : 12 })
          .animation({ duration: 380, delay: 40, curve: curves.springMotion(0.36, 0.86) })
        } else if (this.pairingViewPage === 'link') {
          Column({ space: 14 }) {
            Text('粘贴配对链接')
              .fontSize(18)
              .fontWeight(700)
              .fontColor(Light.TEXT)
              .width('100%')
            TextInput({
              text: this.pairingUri,
              placeholder: '粘贴 dshkit://pair?... 或 https://.../pair#v1...'
            })
              .fontSize(13)
              .fontColor(Light.TEXT)
              .placeholderColor(Light.TEXT_TERTIARY)
              .backgroundColor(Light.FIELD_BG)
              .borderRadius(RADIUS_PILL)
              .height(46)
              .padding({ left: 14, right: 14 })
              .width('100%')
              .onChange((value: string) => { this.pairingUri = value; })
            TextInput({
              text: this.pairingToken,
              placeholder: 'PC 启动令牌（配对URI未含 dshToken 时填写）'
            })
              .type(InputType.Password)
              .fontSize(13)
              .fontColor(Light.TEXT)
              .placeholderColor(Light.TEXT_TERTIARY)
              .backgroundColor(Light.FIELD_BG)
              .borderRadius(RADIUS_PILL)
              .height(46)
              .padding({ left: 14, right: 14 })
              .width('100%')
              .onChange((value: string) => { this.pairingToken = value; })
            if (this.pairingNote.length > 0) {
              this.PairingNoteCard()
            }
          }
          .width('100%')
          .padding({ left: 20, right: 20, top: 20, bottom: 20 })
          .borderRadius(26)
          .backgroundColor(Light.SURFACE_ELEVATED)
          .border({ width: 0.8, color: Light.BORDER })
          .shadow({ radius: 20, color: Light.SHADOW_SOFT, offsetX: 0, offsetY: 8 })
          .alignItems(HorizontalAlign.Start)
          .opacity(this.sheetReveal ? 1 : 0)
          .translate({ y: this.sheetReveal ? 0 : 12 })
          .animation({ duration: 380, delay: 40, curve: curves.springMotion(0.36, 0.86) })
        } else {
          Column({ space: 12 }) {
            Text('本机配对码')
              .fontSize(18)
              .fontWeight(700)
              .fontColor(Light.TEXT)
              .width('100%')

            Row({ space: 10 }) {
              Column({ space: 3 }) {
                Text('包含启动令牌')
                  .fontSize(14)
                  .fontWeight(600)
                  .fontColor(Light.TEXT)
                Text('仅分享给可信设备，扫码后可直连')
                  .fontSize(12)
                  .fontColor(Light.TEXT_SECONDARY)
              }
              .alignItems(HorizontalAlign.Start)
              .layoutWeight(1)
              Toggle({ type: ToggleType.Switch, isOn: this.pairIncludeToken })
                .onChange((isOn: boolean) => { this.pairIncludeToken = isOn; })
                .systemMaterial(toggleSystemMaterial())
            }
            .width('100%')
            .padding({ left: 14, right: 12, top: 12, bottom: 12 })
            .borderRadius(RADIUS_TILE)
            .backgroundColor(Light.FIELD_BG)
            .alignItems(VerticalAlign.Center)

            if (this.hostPairRunning && this.hostPairUri.length > 0) {
              Column({ space: 10 }) {
                Stack({ alignContent: Alignment.Center }) {
                  QRCode(this.hostPairUri)
                    .width(144)
                    .height(144)
                }
                .padding(8)
                .borderRadius(18)
                .backgroundColor('#FFFFFF')
                if (this.hostPairCode.length > 0) {
                  Text(`配对码 ${this.hostPairCode}`)
                    .fontSize(22)
                    .fontWeight(FontWeight.Bold)
                    .fontColor(Light.TEXT)
                    .letterSpacing(2)
                }
                if (this.hostPairExpires > 0) {
                  Text(`有效期至 ${clockLabel(this.hostPairExpires)}`)
                    .fontSize(12)
                    .fontColor(Light.TEXT_TERTIARY)
                }
              }
              .width('100%')
              .padding({ top: 2, bottom: 0 })
              .alignItems(HorizontalAlign.Center)
            }
            if (this.pairingNote.length > 0) {
              this.PairingNoteCard()
            }
          }
          .width('100%')
          .padding({ left: 18, right: 18, top: 18, bottom: 16 })
          .borderRadius(26)
          .backgroundColor(Light.SURFACE_ELEVATED)
          .border({ width: 0.8, color: Light.BORDER })
          .shadow({ radius: 20, color: Light.SHADOW_SOFT, offsetX: 0, offsetY: 8 })
          .alignItems(HorizontalAlign.Start)
          .opacity(this.sheetReveal ? 1 : 0)
          .translate({ y: this.sheetReveal ? 0 : 12 })
          .animation({ duration: 380, delay: 40, curve: curves.springMotion(0.36, 0.86) })
        }

        Text('配对成功后，主机会出现在「主机」列表，可直接切换并接管远端会话。')
          .fontSize(12)
          .lineHeight(16)
          .fontColor(Light.TEXT_TERTIARY)
          .width('100%')
          .padding({ left: 4, right: 4 })
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 2, bottom: 16 })
    }
    .width('100%')
    .height('100%')
    .align(Alignment.TopStart)
    .scrollBar(BarState.Off)
  }

  @Builder
  PairingActionTabBar() {
    Column() {
      if (this.pairingViewPage === 'local' && this.hostPairRunning && this.hostPairUri.length > 0) {
        Row({ space: 10 }) {
          Button() {
            Row({ space: 8 }) {
              if (this.pairingBusy) {
                LoadingProgress()
                  .width(18)
                  .height(18)
                  .color(Color.White)
              }
              Text(this.pairingBusy ? '处理中…' : '刷新配对码')
                .fontSize(15)
                .fontWeight(600)
                .fontColor(Color.White)
            }
            .height('100%')
            .alignItems(VerticalAlign.Center)
            .justifyContent(FlexAlign.Center)
          }
            .height(50)
            .layoutWeight(1)
            .padding(0)
            .backgroundColor(Color.Transparent)
            .systemMaterial(actionButtonMaterial(this.systemAccentTint()))
            .enabled(!this.pairingBusy)
            .opacity(this.pairingBusy ? 0.65 : 1)
            .onClick(() => { this.generateHostPairing().catch((_err: Object) => {}); })

          Button() {
            Text('停止被连接')
              .fontSize(15)
              .fontWeight(600)
              .fontColor(this.nativeDark ? Light.TEXT : '#1F2937')
          }
            .height(50)
            .layoutWeight(1)
            .padding(0)
            .backgroundColor(Color.Transparent)
            .systemMaterial(actionButtonMaterial(this.systemNeutralTint()))
            .enabled(!this.pairingBusy)
            .opacity(this.pairingBusy ? 0.5 : 1)
            .onClick(() => { this.stopHostPairing().catch((_err: Object) => {}); })
        }
        .width('100%')
        .height('100%')
        .padding({ left: 16, right: 16, top: 8, bottom: 6 })
        .alignItems(VerticalAlign.Center)
      } else {
        Button() {
          Row({ space: 8 }) {
            if (this.pairingViewPage === 'link'
              ? this.pairingBusy
              : (this.pairingViewPage === 'local' ? this.pairingBusy : (this.scanning || this.pairingBusy))) {
              LoadingProgress()
                .width(18)
                .height(18)
                .color(Color.White)
            }
            Text(this.pairingViewPage === 'link'
              ? (this.pairingBusy ? '正在处理…' : '连接 / 配对')
              : (this.pairingViewPage === 'local'
                ? (this.pairingBusy ? '正在生成…' : '生成配对二维码')
                : (this.scanning ? '正在打开扫码…' : '扫码配对')))
              .fontSize(15)
              .fontWeight(600)
              .fontColor(Color.White)
          }
          .height('100%')
          .alignItems(VerticalAlign.Center)
          .justifyContent(FlexAlign.Center)
        }
          .height(50)
          .width('100%')
          .padding(0)
          .backgroundColor(Color.Transparent)
          .systemMaterial(actionButtonMaterial(this.systemAccentTint()))
          .enabled(this.pairingViewPage === 'link'
            ? (!this.pairingBusy && this.pairingUri.trim().length > 0)
            : (this.pairingViewPage === 'local'
              ? !this.pairingBusy : (!this.scanning && !this.pairingBusy)))
          .opacity(this.pairingViewPage === 'link'
            ? (!this.pairingBusy && this.pairingUri.trim().length > 0 ? 1 : 0.55)
            : (this.pairingViewPage === 'local'
              ? (this.pairingBusy ? 0.65 : 1) : (!this.scanning && !this.pairingBusy ? 1 : 0.65)))
          .onClick(() => { this.onPairingPrimaryAction(); })
      }
    }
    .width('100%')
    .height('100%')
    .padding({ left: 16, right: 16, top: 8, bottom: 6 })
    .justifyContent(FlexAlign.Center)
  }

  @Builder
  PairingActionButton() {
    HdsTabs() {
      TabContent() {
      }
      .tabBar(this.PairingActionTabBar())
    }
    .width('100%')
    .height(72)
    .vertical(false)
    .barPosition(BarPosition.End)
    .barHeight(72)
    .barBackgroundColor(Color.Transparent)
    .barBackgroundBlurStyle(BlurStyle.NONE)
  }

  @Builder
  PairingSheetContent() {
    Stack({ alignContent: Alignment.TopStart }) {
      Column() {
        this.PairingHomePage()
      }
      .width('100%')
      .height('100%')
      .translate({ x: this.pairingPage.length > 0 ? '-28%' : '0%' })
      .scale({
        x: this.pairingPage.length > 0 ? 0.96 : 1,
        y: this.pairingPage.length > 0 ? 0.96 : 1
      })
      .opacity(this.pairingPage.length > 0 ? 0 : 1)
      .animation({ duration: 380, curve: curves.springMotion(0.34, 0.86) })
      .hitTestBehavior(this.pairingPage.length > 0
        ? HitTestMode.BLOCK_DESCENDANTS : HitTestMode.Default)

      Column() {
        this.PairingDetailPage()
      }
      .width('100%')
      .height('100%')
      .translate({ x: this.pairingPage.length > 0 ? '0%' : '28%' })
      .scale({
        x: this.pairingPage.length > 0 ? 1 : 0.96,
        y: this.pairingPage.length > 0 ? 1 : 0.96
      })
      .opacity(this.pairingPage.length > 0 ? 1 : 0)
      .animation({ duration: 380, curve: curves.springMotion(0.34, 0.86) })
      .hitTestBehavior(this.pairingPage.length > 0
        ? HitTestMode.Default : HitTestMode.BLOCK_DESCENDANTS)
    }
    .width('100%')
    .layoutWeight(1)
    .clip(true)
  }
  @Builder
  DeviceMethodRow(title: string, page: string, last: boolean) {
    Column() {
      Row({ space: 8 }) {
        Column({ space: 3 }) {
          Text(title)
            .fontSize(16)
            .fontWeight(600)
            .fontColor(Light.TEXT)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          if (page === 'headset') {
            Text(headsetVoiceText(this.headsetVoiceStatus))
              .fontSize(12)
              .fontColor(Light.TEXT_SECONDARY)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
          } else {
            Text(this.deviceAuthorized ? '已授权 · 可通过无线调试操作本机' : '未连接 · 需要无线调试授权')
              .fontSize(12)
              .fontColor(this.deviceAuthorized ? Light.SUCCESS : Light.TEXT_SECONDARY)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
          }
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1)
        SymbolGlyph($r('sys.symbol.chevron_right'))
          .fontSize(13)
          .fontColor([Light.TEXT_TERTIARY])
      }
      .width('100%')
      .height(64)
      .padding({ left: 18, right: 16 })
      .alignItems(VerticalAlign.Center)
      .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
      .animation({ duration: 120, curve: Curve.EaseOut })
      .onClick(() => { this.openDevicePage(page); })

      if (!last) {
        Divider()
          .color(Light.HAIRLINE)
          .strokeWidth(0.8)
          .margin({ left: 18, right: 18 })
      }
    }
    .width('100%')
  }

  @Builder
  DeviceNoteCard() {
    Row({ space: 8 }) {
      SymbolGlyph($r('sys.symbol.lightbulb'))
        .fontSize(15)
        .fontColor([Light.ACCENT])
      Text(this.deviceNote)
        .fontSize(12)
        .lineHeight(18)
        .fontColor(Light.TEXT_SECONDARY)
        .layoutWeight(1)
    }
    .width('100%')
    .padding(12)
    .borderRadius(RADIUS_TILE)
    .backgroundColor(Light.FIELD_BG)
    .alignItems(VerticalAlign.Top)
  }

  @Builder
  DeviceControlHomePage() {
    Scroll() {
      Column({ space: 12 }) {
        Column() {
          this.DeviceMethodRow('耳机语音', 'headset', false)
          this.DeviceMethodRow('无线调试', 'wireless', true)
        }
        .width('100%')
        .borderRadius(RADIUS_CARD)
        .clip(true)
        .backgroundColor(Light.SURFACE_ELEVATED)
        .border({ width: 0.8, color: Light.BORDER })
        .shadow({ radius: 18, color: Light.SHADOW_SOFT, offsetX: 0, offsetY: 6 })
        .opacity(this.sheetReveal ? 1 : 0)
        .translate({ y: this.sheetReveal ? 0 : 16 })
        .animation({ duration: 420, delay: 60, curve: curves.springMotion(0.36, 0.86) })

        Text('授权后 AI 可在当前对话中通过无线调试操作本机；仅在你信任的任务中使用。')
          .fontSize(12)
          .lineHeight(16)
          .fontColor(Light.TEXT_TERTIARY)
          .width('100%')
          .padding({ left: 4, right: 4 })
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 2, bottom: 16 })
    }
    .width('100%')
    .height('100%')
    .align(Alignment.TopStart)
    .scrollBar(BarState.Off)
    .onAppear(() => {
      this.startSheetReveal();
    })
    .onDisAppear(() => {
      this.stopSheetReveal();
    })
  }

  @Builder
  DeviceControlDetailPage() {
    Scroll() {
      Column({ space: 14 }) {
        if (this.devicePage === 'headset') {
          Column({ space: 16 }) {
            Text('耳机语音')
              .fontSize(18)
              .fontWeight(700)
              .fontColor(Light.TEXT)
              .width('100%')
            Text('按一下耳机键开始听写，再按一下结束并发送到当前会话；模型完成后自动播报')
              .fontSize(13)
              .lineHeight(21)
              .fontColor(Light.TEXT_SECONDARY)
              .width('100%')
            Row({ space: 10 }) {
              Text(headsetVoiceText(this.headsetVoiceStatus))
                .fontSize(13)
                .fontColor(Light.TEXT)
                .maxLines(2)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .layoutWeight(1)
              Toggle({ type: ToggleType.Switch, isOn: headsetVoiceEnabled(this.headsetVoiceStatus) })
                .onChange((isOn: boolean) => {
                  toggleHeadsetVoice(isOn);
                })
                .systemMaterial(toggleSystemMaterial())
            }
            .width('100%')
            .padding({ left: 14, right: 12, top: 12, bottom: 12 })
            .borderRadius(RADIUS_TILE)
            .backgroundColor(Light.FIELD_BG)
            .alignItems(VerticalAlign.Center)
            if (this.deviceNote.length > 0) {
              this.DeviceNoteCard()
            }
          }
          .width('100%')
          .padding({ left: 20, right: 20, top: 20, bottom: 20 })
          .borderRadius(26)
          .backgroundColor(Light.SURFACE_ELEVATED)
          .border({ width: 0.8, color: Light.BORDER })
          .shadow({ radius: 20, color: Light.SHADOW_SOFT, offsetX: 0, offsetY: 8 })
          .alignItems(HorizontalAlign.Start)
          .opacity(this.sheetReveal ? 1 : 0)
          .translate({ y: this.sheetReveal ? 0 : 12 })
          .animation({ duration: 380, delay: 40, curve: curves.springMotion(0.36, 0.86) })
        } else {
          Column({ space: 14 }) {
            Text('无线调试')
              .fontSize(18)
              .fontWeight(700)
              .fontColor(Light.TEXT)
              .width('100%')
            Row({ space: 8 }) {
              Circle({ width: 8, height: 8 })
                .fill(this.deviceAuthorized ? Light.SUCCESS : Light.TEXT_TERTIARY)
              Text(this.deviceAuthorized ? '本机无线调试已授权' : '本机无线调试未连接')
                .fontSize(14)
                .fontWeight(600)
                .fontColor(this.deviceAuthorized ? Light.SUCCESS : Light.TEXT)
            }
            .width('100%')
            .alignItems(VerticalAlign.Center)

            Row({ space: 8 }) {
              Text('无线调试端口')
                .fontSize(13)
                .fontColor(Light.TEXT_SECONDARY)
                .layoutWeight(1)
              Text('扫描本机监听端口')
                .fontSize(12)
                .fontWeight(500)
                .fontColor(Light.ACCENT)
                .padding({ left: 10, right: 10, top: 6, bottom: 6 })
                .borderRadius(13)
                .backgroundColor(this.nativeDark ? '#1F2B44' : '#EAF2FF')
                .opacity(this.deviceDiscovering ? 0.5 : 1)
                .clickEffect({ level: ClickEffectLevel.LIGHT, scale: PRESS_SCALE_SMALL })
                .onClick(() => {
                  if (!this.deviceDiscovering) {
                    this.discoverDevicePort().catch((_err: Object) => {});
                  }
                })
            }
            .width('100%')
            .alignItems(VerticalAlign.Center)

            TextInput({ text: this.devicePort, placeholder: '输入无线调试页面显示的端口' })
              .type(InputType.Number)
              .fontSize(14)
              .fontColor(Light.TEXT)
              .placeholderColor(Light.TEXT_TERTIARY)
              .backgroundColor(Light.FIELD_BG)
              .borderRadius(RADIUS_PILL)
              .height(46)
              .padding({ left: 14, right: 14 })
              .width('100%')
              .onChange((value: string) => {
                this.devicePort = value.replace(/[^0-9]/g, '').slice(0, 5);
              })
            Text('开启路径：设置 → 系统 → 开发者选项 → 无线调试（需连接 Wi-Fi）')
              .fontSize(12)
              .lineHeight(17)
              .fontColor(Light.TEXT_TERTIARY)
              .width('100%')

            Row({ space: 10 }) {
              Column({ space: 3 }) {
                Text('自动重连')
                  .fontSize(14)
                  .fontWeight(600)
                  .fontColor(Light.TEXT)
                Text('启动时自动连接上次授权的设备')
                  .fontSize(12)
                  .fontColor(Light.TEXT_SECONDARY)
              }
              .alignItems(HorizontalAlign.Start)
              .layoutWeight(1)
              Toggle({ type: ToggleType.Switch, isOn: this.deviceAutoReconnect })
                .onChange((isOn: boolean) => {
                  this.saveDeviceAutoReconnect(isOn).catch((_err: Object) => {});
                })
                .systemMaterial(toggleSystemMaterial())
            }
            .width('100%')
            .padding({ left: 14, right: 12, top: 12, bottom: 12 })
            .borderRadius(RADIUS_TILE)
            .backgroundColor(Light.FIELD_BG)
            .alignItems(VerticalAlign.Center)

            if (this.deviceNote.length > 0) {
              this.DeviceNoteCard()
            }
          }
          .width('100%')
          .padding({ left: 20, right: 20, top: 20, bottom: 20 })
          .borderRadius(26)
          .backgroundColor(Light.SURFACE_ELEVATED)
          .border({ width: 0.8, color: Light.BORDER })
          .shadow({ radius: 20, color: Light.SHADOW_SOFT, offsetX: 0, offsetY: 8 })
          .alignItems(HorizontalAlign.Start)
          .opacity(this.sheetReveal ? 1 : 0)
          .translate({ y: this.sheetReveal ? 0 : 12 })
          .animation({ duration: 380, delay: 40, curve: curves.springMotion(0.36, 0.86) })
        }

        if (this.devicePage !== 'headset') {
          Text('授权后 AI 可在当前对话中通过无线调试操作本机；仅在你信任的任务中使用。')
            .fontSize(12)
            .lineHeight(16)
            .fontColor(Light.TEXT_TERTIARY)
            .width('100%')
            .padding({ left: 4, right: 4 })
        }
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 2, bottom: 16 })
    }
    .width('100%')
    .height('100%')
    .align(Alignment.TopStart)
    .scrollBar(BarState.Off)
  }

  @Builder
  DeviceControlActionTabBar() {
    Column() {
      if (this.devicePage === 'wireless' && !this.deviceAuthorized) {
        Row({ space: 10 }) {
          Button() {
            Text('刷新状态')
              .fontSize(15)
              .fontWeight(600)
              .fontColor(this.nativeDark ? Light.TEXT : '#1F2937')
          }
            .height(50)
            .layoutWeight(1)
            .padding(0)
            .backgroundColor(Color.Transparent)
            .systemMaterial(actionButtonMaterial(this.systemNeutralTint()))
            .onClick(() => {
              this.deviceNote = '';
              this.refreshDeviceControl().catch((_err: Object) => {});
            })

          Button() {
            Row({ space: 8 }) {
              if (this.deviceBusy) {
                LoadingProgress()
                  .width(18)
                  .height(18)
                  .color(Color.White)
              }
              Text(this.deviceBusy ? '正在授权…' : '授权连接')
                .fontSize(15)
                .fontWeight(600)
                .fontColor(Color.White)
            }
            .height('100%')
            .alignItems(VerticalAlign.Center)
            .justifyContent(FlexAlign.Center)
          }
            .height(50)
            .layoutWeight(1)
            .padding(0)
            .backgroundColor(Color.Transparent)
            .systemMaterial(actionButtonMaterial(this.systemAccentTint()))
            .enabled(!this.deviceBusy)
            .opacity(this.deviceBusy ? 0.65 : 1)
            .onClick(() => { this.authorizeDevice().catch((_err: Object) => {}); })
        }
        .width('100%')
        .height('100%')
        .padding({ left: 16, right: 16, top: 8, bottom: 6 })
        .alignItems(VerticalAlign.Center)
      } else if (this.devicePage === 'headset') {
        Button() {
          Text(headsetVoiceEnabled(this.headsetVoiceStatus) ? '关闭耳机语音' : '开启耳机语音')
            .fontSize(15)
            .fontWeight(600)
            .fontColor(headsetVoiceEnabled(this.headsetVoiceStatus) || this.nativeDark
              ? Color.White : '#1F2937')
        }
          .height(50)
          .width('100%')
          .padding(0)
          .backgroundColor(Color.Transparent)
          .systemMaterial(actionButtonMaterial(headsetVoiceEnabled(this.headsetVoiceStatus)
            ? this.systemNeutralTint() : this.systemAccentTint()))
          .onClick(() => {
            toggleHeadsetVoice(!headsetVoiceEnabled(this.headsetVoiceStatus));
          })
      } else {
        Button() {
          Text('刷新状态')
            .fontSize(15)
            .fontWeight(600)
            .fontColor(Color.White)
        }
          .height(50)
          .width('100%')
          .padding(0)
          .backgroundColor(Color.Transparent)
          .systemMaterial(actionButtonMaterial(this.systemAccentTint()))
          .onClick(() => {
            this.deviceNote = '';
            this.refreshDeviceControl().catch((_err: Object) => {});
          })
      }
    }
    .width('100%')
    .height('100%')
    .padding({ left: 16, right: 16, top: 8, bottom: 6 })
    .justifyContent(FlexAlign.Center)
  }

  @Builder
  DeviceControlActionButton() {
    HdsTabs() {
      TabContent() {
      }
      .tabBar(this.DeviceControlActionTabBar())
    }
    .width('100%')
    .height(72)
    .vertical(false)
    .barPosition(BarPosition.End)
    .barHeight(72)
    .barBackgroundColor(Color.Transparent)
    .barBackgroundBlurStyle(BlurStyle.NONE)
  }

  @Builder
  DeviceControlSheetContent() {
    Stack({ alignContent: Alignment.TopStart }) {
      Column() {
        this.DeviceControlHomePage()
      }
      .width('100%')
      .height('100%')
      .translate({ x: this.devicePage.length > 0 ? '-28%' : '0%' })
      .scale({
        x: this.devicePage.length > 0 ? 0.96 : 1,
        y: this.devicePage.length > 0 ? 0.96 : 1
      })
      .opacity(this.devicePage.length > 0 ? 0 : 1)
      .animation({ duration: 380, curve: curves.springMotion(0.34, 0.86) })
      .hitTestBehavior(this.devicePage.length > 0
        ? HitTestMode.BLOCK_DESCENDANTS : HitTestMode.Default)

      Column() {
        this.DeviceControlDetailPage()
      }
      .width('100%')
      .height('100%')
      .translate({ x: this.devicePage.length > 0 ? '0%' : '28%' })
      .scale({
        x: this.devicePage.length > 0 ? 1 : 0.96,
        y: this.devicePage.length > 0 ? 1 : 0.96
      })
      .opacity(this.devicePage.length > 0 ? 1 : 0)
      .animation({ duration: 380, curve: curves.springMotion(0.34, 0.86) })
      .hitTestBehavior(this.devicePage.length > 0
        ? HitTestMode.Default : HitTestMode.BLOCK_DESCENDANTS)
    }
    .width('100%')
    .layoutWeight(1)
    .clip(true)
  }
  private floatingPhaseLabel(): string {
    if (this.floatingPhase === 'waiting') {
      return '有待授权操作';
    }
    if (this.floatingPhase === 'running') {
      return '任务执行中';
    }
    if (this.floatingPhase === 'done') {
      return '刚完成一个任务';
    }
    return '空闲';
  }

  @Builder
  HarmonyMethodRow(title: string, page: string, last: boolean) {
    Column() {
      Row({ space: 8 }) {
        Column({ space: 3 }) {
          Text(title)
            .fontSize(16)
            .fontWeight(600)
            .fontColor(Light.TEXT)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          if (page === 'recovery') {
            Text('不启动 Host，本地修复核心、插件与配置')
              .fontSize(11)
              .fontColor(Light.TEXT_SECONDARY)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
          } else if (page === 'cloud') {
            Text('华为账号云同步、上传/拉取与云备份')
              .fontSize(12)
              .fontColor(Light.TEXT_SECONDARY)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
          } else if (page === 'floating') {
            Text(this.floatingEnabled
              ? (this.floatingTitle.length > 0 ? this.floatingTitle
                : (this.floatingSessionTitle.length > 0
                  ? this.floatingSessionTitle : `已开启 · ${this.floatingPhaseLabel()}`))
              : '在其他应用上方显示任务状态')
              .fontSize(12)
              .fontColor(this.floatingEnabled ? Light.SUCCESS : Light.TEXT_SECONDARY)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
          } else {
            Text('后台继续任务与会话防截屏')
              .fontSize(12)
              .fontColor(Light.TEXT_SECONDARY)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
          }
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1)
        SymbolGlyph($r('sys.symbol.chevron_right'))
          .fontSize(13)
          .fontColor([Light.TEXT_TERTIARY])
      }
      .width('100%')
      .height(64)
      .padding({ left: 18, right: 16 })
      .alignItems(VerticalAlign.Center)
      .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
      .animation({ duration: 120, curve: Curve.EaseOut })
      .onClick(() => { this.openHarmonyPage(page); })

      if (!last) {
        Divider()
          .color(Light.HAIRLINE)
          .strokeWidth(0.8)
          .margin({ left: 18, right: 18 })
      }
    }
    .width('100%')
  }

  @Builder
  HarmonyNoteCard() {
    Row({ space: 8 }) {
      SymbolGlyph($r('sys.symbol.lightbulb'))
        .fontSize(15)
        .fontColor([Light.ACCENT])
      Text(this.floatingNote)
        .fontSize(12)
        .lineHeight(18)
        .fontColor(Light.TEXT_SECONDARY)
        .layoutWeight(1)
    }
    .width('100%')
    .padding(12)
    .borderRadius(RADIUS_TILE)
    .backgroundColor(Light.FIELD_BG)
    .alignItems(VerticalAlign.Top)
  }

  @Builder
  HarmonyHomePage() {
    Scroll() {
      Column({ space: 12 }) {
        Column() {
          this.HarmonyMethodRow('恢复模式', 'recovery', false)
          this.HarmonyMethodRow('云同步与云备份', 'cloud', false)
          this.HarmonyMethodRow('悬浮球', 'floating', false)
          this.HarmonyMethodRow('后台与隐私', 'privacy', true)
        }
        .width('100%')
        .borderRadius(RADIUS_CARD)
        .clip(true)
        .backgroundColor(Light.SURFACE_ELEVATED)
        .border({ width: 0.8, color: Light.BORDER })
        .shadow({ radius: 18, color: Light.SHADOW_SOFT, offsetX: 0, offsetY: 6 })
        .opacity(this.sheetReveal ? 1 : 0)
        .translate({ y: this.sheetReveal ? 0 : 16 })
        .animation({ duration: 420, delay: 60, curve: curves.springMotion(0.36, 0.86) })

        Text('云同步使用 Host 原生云同步面板；悬浮球开关、防截屏与外观直接写入 Host 配置。')
          .fontSize(12)
          .lineHeight(16)
          .fontColor(Light.TEXT_TERTIARY)
          .width('100%')
          .padding({ left: 4, right: 4 })
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 2, bottom: 16 })
    }
    .width('100%')
    .height('100%')
    .align(Alignment.TopStart)
    .scrollBar(BarState.Off)
    .onAppear(() => {
      this.startSheetReveal();
    })
    .onDisAppear(() => {
      this.stopSheetReveal();
    })
  }

  @Builder
  HarmonyDetailPage() {
    Scroll() {
      Column({ space: 14 }) {
        if (this.harmonyPage === 'cloud') {
          Column({ space: 16 }) {
            Text('云同步与云备份')
              .fontSize(18)
              .fontWeight(700)
              .fontColor(Light.TEXT)
              .width('100%')
            Text('华为账号云同步、上传/拉取与云备份')
              .fontSize(13)
              .lineHeight(21)
              .fontColor(Light.TEXT_SECONDARY)
              .width('100%')
          }
          .width('100%')
          .padding({ left: 20, right: 20, top: 20, bottom: 20 })
          .borderRadius(26)
          .backgroundColor(Light.SURFACE_ELEVATED)
          .border({ width: 0.8, color: Light.BORDER })
          .shadow({ radius: 20, color: Light.SHADOW_SOFT, offsetX: 0, offsetY: 8 })
          .alignItems(HorizontalAlign.Start)
          .opacity(this.sheetReveal ? 1 : 0)
          .translate({ y: this.sheetReveal ? 0 : 12 })
          .animation({ duration: 380, delay: 40, curve: curves.springMotion(0.36, 0.86) })
        } else if (this.harmonyPage === 'floating') {
          Column({ space: 14 }) {
            Text('悬浮球')
              .fontSize(18)
              .fontWeight(700)
              .fontColor(Light.TEXT)
              .width('100%')

            Row({ space: 10 }) {
              Column({ space: 3 }) {
                if (this.floatingEnabled) {
                  Text(this.floatingTitle.length > 0 ? this.floatingTitle
                    : (this.floatingSessionTitle.length > 0 ? this.floatingSessionTitle : '空闲'))
                    .fontSize(14)
                    .fontWeight(600)
                    .fontColor(Light.TEXT)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                    .width('100%')
                  Text(this.floatingContent.length > 0 ? this.floatingContent
                    : `${this.floatingPhaseLabel()} · 执行中 ${this.floatingRunning} · 待授权 ${this.floatingWaiting}`)
                    .fontSize(12)
                    .fontColor(Light.TEXT_SECONDARY)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                    .width('100%')
                } else {
                  Text('在其他应用上方显示任务状态')
                    .fontSize(13)
                    .fontColor(Light.TEXT_SECONDARY)
                }
              }
              .alignItems(HorizontalAlign.Start)
              .layoutWeight(1)
              Toggle({ type: ToggleType.Switch, isOn: this.floatingEnabled })
                .enabled(!this.floatingBusy)
                .onChange((isOn: boolean) => {
                  this.saveFloating({ 'enabled': isOn }).catch((_err: Object) => {});
                })
                .systemMaterial(toggleSystemMaterial())
            }
            .width('100%')
            .padding({ left: 14, right: 12, top: 12, bottom: 12 })
            .borderRadius(RADIUS_TILE)
            .backgroundColor(Light.FIELD_BG)
            .alignItems(VerticalAlign.Center)

            Row({ space: 8 }) {
              Text('透明档位')
                .fontSize(13)
                .fontColor(Light.TEXT_SECONDARY)
                .layoutWeight(1)
              Text('100%')
                .fontSize(12)
                .fontColor(this.floatingOpacity === 100 ? Light.ACCENT : Light.TEXT_SECONDARY)
                .padding({ left: 10, right: 10, top: 6, bottom: 6 })
                .borderRadius(12)
                .backgroundColor(this.floatingOpacity === 100 ? Light.ACCENT_SOFT
                  : (Light.FIELD_BG))
                .clickEffect({ level: ClickEffectLevel.LIGHT, scale: PRESS_SCALE_SMALL })
                .onClick(() => { this.saveFloating({ 'opacity': 100 }).catch((_err: Object) => {}); })
              Text('85%')
                .fontSize(12)
                .fontColor(this.floatingOpacity === 85 ? Light.ACCENT : Light.TEXT_SECONDARY)
                .padding({ left: 10, right: 10, top: 6, bottom: 6 })
                .borderRadius(12)
                .backgroundColor(this.floatingOpacity === 85 ? Light.ACCENT_SOFT
                  : (Light.FIELD_BG))
                .clickEffect({ level: ClickEffectLevel.LIGHT, scale: PRESS_SCALE_SMALL })
                .onClick(() => { this.saveFloating({ 'opacity': 85 }).catch((_err: Object) => {}); })
              Text('70%')
                .fontSize(12)
                .fontColor(this.floatingOpacity === 70 ? Light.ACCENT : Light.TEXT_SECONDARY)
                .padding({ left: 10, right: 10, top: 6, bottom: 6 })
                .borderRadius(12)
                .backgroundColor(this.floatingOpacity === 70 ? Light.ACCENT_SOFT
                  : (Light.FIELD_BG))
                .clickEffect({ level: ClickEffectLevel.LIGHT, scale: PRESS_SCALE_SMALL })
                .onClick(() => { this.saveFloating({ 'opacity': 70 }).catch((_err: Object) => {}); })
            }
            .width('100%')
            .alignItems(VerticalAlign.Center)

            Row({ space: 8 }) {
              Text('悬浮球底色')
                .fontSize(13)
                .fontColor(Light.TEXT_SECONDARY)
                .layoutWeight(1)
              this.FloatingColorDot('#1769df')
              this.FloatingColorDot('#2eb872')
              this.FloatingColorDot('#f59e0b')
              this.FloatingColorDot('#8b5cf6')
              this.FloatingColorDot('#1f2328')
            }
            .width('100%')
            .padding({ left: 14, right: 10, top: 6, bottom: 6 })
            .borderRadius(RADIUS_TILE)
            .backgroundColor(Light.FIELD_BG)
            .alignItems(VerticalAlign.Center)

            if (this.floatingNote.length > 0) {
              this.HarmonyNoteCard()
            }
          }
          .width('100%')
          .padding({ left: 20, right: 20, top: 20, bottom: 20 })
          .borderRadius(26)
          .backgroundColor(Light.SURFACE_ELEVATED)
          .border({ width: 0.8, color: Light.BORDER })
          .shadow({ radius: 20, color: Light.SHADOW_SOFT, offsetX: 0, offsetY: 8 })
          .alignItems(HorizontalAlign.Start)
          .opacity(this.sheetReveal ? 1 : 0)
          .translate({ y: this.sheetReveal ? 0 : 12 })
          .animation({ duration: 380, delay: 40, curve: curves.springMotion(0.36, 0.86) })
        } else {
          Column({ space: 12 }) {
            Text('后台与隐私')
              .fontSize(18)
              .fontWeight(700)
              .fontColor(Light.TEXT)
              .width('100%')

            Row({ space: 10 }) {
              Column({ space: 3 }) {
                Text('后台继续任务')
                  .fontSize(14)
                  .fontWeight(600)
                  .fontColor(Light.TEXT)
                Text('切到后台时保持会话运行，系统可能显示通知')
                  .fontSize(12)
                  .fontColor(Light.TEXT_SECONDARY)
                  .maxLines(2)
              }
              .alignItems(HorizontalAlign.Start)
              .layoutWeight(1)
              Toggle({ type: ToggleType.Switch, isOn: this.backgroundTransferEnabled })
                .onChange((isOn: boolean) => {
                  this.backgroundTransferEnabled = isOn;
                  BackgroundTransfer.confirm(isOn);
                })
                .systemMaterial(toggleSystemMaterial())
            }
            .width('100%')
            .padding({ left: 14, right: 12, top: 12, bottom: 12 })
            .borderRadius(RADIUS_TILE)
            .backgroundColor(Light.FIELD_BG)
            .alignItems(VerticalAlign.Center)

            Row({ space: 10 }) {
              Column({ space: 3 }) {
                Text('会话防截屏')
                  .fontSize(14)
                  .fontWeight(600)
                  .fontColor(Light.TEXT)
                Text('截屏与录屏显示黑屏')
                  .fontSize(12)
                  .fontColor(Light.TEXT_SECONDARY)
              }
              .alignItems(HorizontalAlign.Start)
              .layoutWeight(1)
              Toggle({ type: ToggleType.Switch, isOn: this.floatingPrivacy })
                .enabled(!this.floatingBusy)
                .onChange((isOn: boolean) => {
                  this.saveFloating({ 'privacy': isOn }).catch((_err: Object) => {});
                })
                .systemMaterial(toggleSystemMaterial())
            }
            .width('100%')
            .padding({ left: 14, right: 12, top: 12, bottom: 12 })
            .borderRadius(RADIUS_TILE)
            .backgroundColor(Light.FIELD_BG)
            .alignItems(VerticalAlign.Center)

            if (this.floatingNote.length > 0) {
              this.HarmonyNoteCard()
            }
          }
          .width('100%')
          .padding({ left: 20, right: 20, top: 20, bottom: 20 })
          .borderRadius(26)
          .backgroundColor(Light.SURFACE_ELEVATED)
          .border({ width: 0.8, color: Light.BORDER })
          .shadow({ radius: 20, color: Light.SHADOW_SOFT, offsetX: 0, offsetY: 8 })
          .alignItems(HorizontalAlign.Start)
          .opacity(this.sheetReveal ? 1 : 0)
          .translate({ y: this.sheetReveal ? 0 : 12 })
          .animation({ duration: 380, delay: 40, curve: curves.springMotion(0.36, 0.86) })
        }

        Text(this.harmonyPage === 'cloud' ? '云同步使用 Host 原生云同步面板。'
          : (this.harmonyPage === 'floating' ? '悬浮球开关与外观直接写入 Host 配置。'
            : '后台与防截屏设置直接写入 Host 配置。'))
          .fontSize(12)
          .lineHeight(16)
          .fontColor(Light.TEXT_TERTIARY)
          .width('100%')
          .padding({ left: 4, right: 4 })
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 2, bottom: 16 })
    }
    .width('100%')
    .height('100%')
    .align(Alignment.TopStart)
    .scrollBar(BarState.Off)
  }

  @Builder
  HarmonyActionTabBar() {
    Column() {
      Button() {
        Text(this.harmonyPage === 'cloud' ? '打开云同步' : '刷新状态')
          .fontSize(15)
          .fontWeight(600)
          .fontColor(Color.White)
      }
        .height(50)
        .width('100%')
        .padding(0)
        .backgroundColor(Color.Transparent)
        .systemMaterial(actionButtonMaterial(this.systemAccentTint()))
        .onClick(() => {
          if (this.harmonyPage === 'cloud') {
            this.openNativeCloudSync();
            return;
          }
          this.floatingNote = '';
          this.refreshFloating().catch((_err: Object) => {});
        })
    }
    .width('100%')
    .height('100%')
    .padding({ left: 16, right: 16, top: 8, bottom: 6 })
    .justifyContent(FlexAlign.Center)
  }

  @Builder
  HarmonyActionButton() {
    HdsTabs() {
      TabContent() {
      }
      .tabBar(this.HarmonyActionTabBar())
    }
    .width('100%')
    .height(72)
    .vertical(false)
    .barPosition(BarPosition.End)
    .barHeight(72)
    .barBackgroundColor(Color.Transparent)
    .barBackgroundBlurStyle(BlurStyle.NONE)
  }

  @Builder
  HarmonySheetContent() {
    Stack({ alignContent: Alignment.TopStart }) {
      Column() {
        this.HarmonyHomePage()
      }
      .width('100%')
      .height('100%')
      .translate({ x: this.harmonyPage.length > 0 ? '-28%' : '0%' })
      .scale({
        x: this.harmonyPage.length > 0 ? 0.96 : 1,
        y: this.harmonyPage.length > 0 ? 0.96 : 1
      })
      .opacity(this.harmonyPage.length > 0 ? 0 : 1)
      .animation({ duration: 380, curve: curves.springMotion(0.34, 0.86) })
      .hitTestBehavior(this.harmonyPage.length > 0
        ? HitTestMode.BLOCK_DESCENDANTS : HitTestMode.Default)

      Column() {
        this.HarmonyDetailPage()
      }
      .width('100%')
      .height('100%')
      .translate({ x: this.harmonyPage.length > 0 ? '0%' : '28%' })
      .scale({
        x: this.harmonyPage.length > 0 ? 1 : 0.96,
        y: this.harmonyPage.length > 0 ? 1 : 0.96
      })
      .opacity(this.harmonyPage.length > 0 ? 1 : 0)
      .animation({ duration: 380, curve: curves.springMotion(0.34, 0.86) })
      .hitTestBehavior(this.harmonyPage.length > 0
        ? HitTestMode.Default : HitTestMode.BLOCK_DESCENDANTS)
    }
    .width('100%')
    .layoutWeight(1)
    .clip(true)
  }
  @Builder
  FloatingColorDot(color: string) {
    Column()
      .width(28)
      .height(28)
      .borderRadius(RADIUS_PILL)
      .backgroundColor(color)
      .border({
        width: this.floatingBg.toLowerCase() === color.toLowerCase() ? 2 : 0.8,
        color: this.floatingBg.toLowerCase() === color.toLowerCase() ? Light.TEXT : Light.TILE_BORDER
      })
      .responseRegion({ x: -8, y: -8, width: 44, height: 44 })
      .clickEffect({ level: ClickEffectLevel.LIGHT, scale: PRESS_SCALE_SMALL })
      .onClick(() => {
        this.saveFloating({ 'bgColor': color }).catch((_err: Object) => {});
      })
  }

  /** 浮窗底部操作按钮统一样式：淡入 + 右下侧滑入。 */
  /** 底部操作按钮仅播放入场动画，退场直接移除，避免父子页按钮进出场叠播。 */
  private bottomActionEnterTransition(): TransitionEffect {
    return TransitionEffect.asymmetric(bottomActionTransition(), TransitionEffect.IDENTITY);
  }

  /** 模型设置首页底部操作是否激活（「添加模型」）。 */
  private modelsAddBottomActive(): boolean {
    return this.sheet === 'modelsettings' && this.modelsPage.length === 0;
  }

  /** 模型子页默认模型底部操作是否激活（「设为默认」）。 */
  private modelDefaultBottomActive(): boolean {
    return this.sheet === 'model' && !this.modelPickShowList && this.modelPickModel.length > 0;
  }

  /**
   * 模型设置/默认模型共用的底部操作按钮：用单页签透明背板的 HdsTabs 承载系统沉浸光感，
   * 按钮外壳保持挂载，父子页切换时仅标签文字淡入淡出。
   */
  @Builder
  ModelFlowActionTabBar() {
    Column() {
      Button() {
        Stack({ alignContent: Alignment.Center }) {
          if (this.modelFlowShowingFace() === 'add') {
            Row() {
              Text('添加模型')
                .fontSize(15)
                .fontWeight(600)
                .fontColor(Color.White)
            }
            .width('100%')
            .height('100%')
            .alignItems(VerticalAlign.Center)
            .justifyContent(FlexAlign.Center)
            .hitTestBehavior(HitTestMode.None)
          } else {
            Row({ space: 8 }) {
              if (this.modelDefaultBusy) {
                LoadingProgress()
                  .width(18)
                  .height(18)
                  .color(Color.White)
              } else if (this.modelDefaultDone) {
                SymbolGlyph($r('sys.symbol.checkmark'))
                  .fontSize(15)
                  .fontColor([Light.SUCCESS])
              }
              Text(this.modelDefaultBusy ? '处理中' : (this.modelDefaultDone ? '设置成功' : '设为默认'))
                .fontSize(15)
                .fontWeight(600)
                .fontColor(this.modelDefaultDone ? Light.SUCCESS : Color.White)
            }
            .width('100%')
            .height('100%')
            .alignItems(VerticalAlign.Center)
            .justifyContent(FlexAlign.Center)
            .hitTestBehavior(HitTestMode.None)
          }
        }
        .width('100%')
        .height('100%')
      }
      .height(50)
      .width('100%')
      .padding(0)
      .backgroundColor(this.modelFlowShowingFace() !== 'add' && this.modelDefaultDone
        ? (this.nativeDark ? '#332F9E63' : '#CCEAF6EF')
        : Color.Transparent)
      .systemMaterial(this.modelFlowShowingFace() !== 'add' && this.modelDefaultDone
        ? undefined
        : actionButtonMaterial(this.systemAccentTint()))
      .onClick(() => {
        if (this.modelFlowShowingFace() === 'add') {
          this.openModelsPage('add');
        } else {
          this.onSetDefaultClick();
        }
      })
    }
    .width('100%')
    .height('100%')
    .padding({ left: 16, right: 16, top: 8, bottom: 6 })
    .alignItems(HorizontalAlign.Center)
  }

  @Builder
  ModelFlowActionButton() {
    Stack({ alignContent: Alignment.Bottom }) {
      Column() {
        HdsTabs() {
          TabContent() {
          }
          .tabBar(this.ModelFlowActionTabBar())
        }
        .width('100%')
        .height(72)
        .vertical(false)
        .barPosition(BarPosition.End)
        .barHeight(72)
        .barBackgroundColor(Color.Transparent)
        .barBackgroundBlurStyle(BlurStyle.NONE)
      }
      .width('100%')
      .height(72)
      .rotate({
        x: 0,
        y: 1,
        z: 0,
        angle: this.modelFlowAngle,
        perspective: 1100
      })
      .scale({ x: this.modelFlowScale, y: this.modelFlowScale })
      .opacity(this.modelFlowOpacity)
      .translate({ y: this.modelFlowOffsetY })
      .hitTestBehavior(this.modelFlowFlipping ? HitTestMode.Block : HitTestMode.Default)
    }
    .width('100%')
    .height(72)
    .transition(this.bottomActionEnterTransition())
  }

  /** 模型设置各层子页滑动容器：首页 / 可用模型 / 添加模型选择 / 第三方模型提供商 / 自定义模型 API / 添加提供方表单。 */
  @Builder
  ModelsSettingsStack() {
    Stack({ alignContent: Alignment.TopStart }) {
      Column() {
        this.SettingsModelsContent()
      }
      .width('100%')
      .height('100%')
      .translate({ x: this.modelsLayerOffset(0) })
      .scale({
        x: this.modelsHomeActive() ? 1 : 0.96,
        y: this.modelsHomeActive() ? 1 : 0.96
      })
      .opacity(this.modelsHomeActive() ? 1 : 0)
      .animation({ duration: 380, curve: curves.springMotion(0.34, 0.86) })
      .hitTestBehavior(this.modelsHomeActive() ? HitTestMode.Default : HitTestMode.BLOCK_DESCENDANTS)

      Column() {
        this.ModelsListPage()
      }
      .width('100%')
      .height('100%')
      .translate({ x: this.modelsLayerOffset(1) })
      .scale({
        x: this.modelsSubActive('models') ? 1 : 0.96,
        y: this.modelsSubActive('models') ? 1 : 0.96
      })
      .opacity(this.modelsSubActive('models') ? 1 : 0)
      .animation({ duration: 380, curve: curves.springMotion(0.34, 0.86) })
      .hitTestBehavior(this.modelsSubActive('models')
        ? HitTestMode.Default : HitTestMode.BLOCK_DESCENDANTS)

      Column() {
        this.ModelsAddPickerPage()
      }
      .width('100%')
      .height('100%')
      .translate({ x: this.modelsLayerOffset(2) })
      .scale({
        x: this.modelsSubActive('add') ? 1 : 0.96,
        y: this.modelsSubActive('add') ? 1 : 0.96
      })
      .opacity(this.modelsSubActive('add') ? 1 : 0)
      .animation({ duration: 380, curve: curves.springMotion(0.34, 0.86) })
      .hitTestBehavior(this.modelsSubActive('add')
        ? HitTestMode.Default : HitTestMode.BLOCK_DESCENDANTS)

      Column() {
        this.ModelsProvidersPage()
      }
      .width('100%')
      .height('100%')
      .translate({ x: this.modelsLayerOffset(3) })
      .scale({
        x: this.modelsSubActive('providers') ? 1 : 0.96,
        y: this.modelsSubActive('providers') ? 1 : 0.96
      })
      .opacity(this.modelsSubActive('providers') ? 1 : 0)
      .animation({ duration: 380, curve: curves.springMotion(0.34, 0.86) })
      .hitTestBehavior(this.modelsSubActive('providers')
        ? HitTestMode.Default : HitTestMode.BLOCK_DESCENDANTS)

      Column() {
        this.SettingsCredentialsContent()
      }
      .width('100%')
      .height('100%')
      .translate({ x: this.modelsLayerOffset(4) })
      .scale({
        x: this.modelsSubActive('credentials') ? 1 : 0.96,
        y: this.modelsSubActive('credentials') ? 1 : 0.96
      })
      .opacity(this.modelsSubActive('credentials') ? 1 : 0)
      .animation({ duration: 380, curve: curves.springMotion(0.34, 0.86) })
      .hitTestBehavior(this.modelsSubActive('credentials')
        ? HitTestMode.Default : HitTestMode.BLOCK_DESCENDANTS)

      Column() {
        this.AddModelSheetContent()
      }
      .width('100%')
      .height('100%')
      .translate({ x: this.modelsLayerOffset(5) })
      .scale({
        x: this.sheet === 'addmodel' ? 1 : 0.96,
        y: this.sheet === 'addmodel' ? 1 : 0.96
      })
      .opacity(this.sheet === 'addmodel' ? 1 : 0)
      .animation({ duration: 380, curve: curves.springMotion(0.34, 0.86) })
      .hitTestBehavior(this.sheet === 'addmodel' ? HitTestMode.Default : HitTestMode.BLOCK_DESCENDANTS)
    }
    .width('100%')
    .layoutWeight(1)
    .clip(true)
  }

@Builder
  AddModelSheetContent() {
    Scroll() {
      Column({ space: 14 }) {
        Row({ space: 8 }) {
          SymbolGlyph($r('sys.symbol.lightbulb'))
            .fontSize(15)
            .fontColor([Light.ACCENT])
          Text('为 pi-ai 目录之外的中转站或自部署服务声明端点、协议与模型。')
            .fontSize(12)
            .lineHeight(18)
            .fontColor(Light.TEXT_SECONDARY)
            .layoutWeight(1)
        }
        .width('100%')
        .padding(12)
        .borderRadius(RADIUS_TILE)
        .backgroundColor(Light.ACCENT_SOFT_2)
        .alignItems(VerticalAlign.Top)

        Column({ space: 10 }) {
          Text('连接信息')
            .fontSize(13)
            .fontWeight(600)
            .fontColor(Light.TEXT_SECONDARY)
            .width('100%')

          Text('Provider ID')
            .fontSize(12)
            .fontWeight(600)
            .fontColor(Light.TEXT_SECONDARY)
            .width('100%')
          TextInput({ text: this.addModelRoute, placeholder: 'my-gateway' })
            .fontSize(14)
            .fontColor(Light.TEXT)
            .backgroundColor(Light.SURFACE_MUTED)
            .borderRadius(RADIUS_PILL)
            .height(46)
            .width('100%')
            .onChange((value: string) => { this.addModelRoute = value.trim(); })
          Text('小写字母、数字与连字符，同时作为设置键与凭据引用名。')
            .fontSize(12)
            .fontColor(Light.TEXT_TERTIARY)
            .width('100%')

          Text('显示名（可选）')
            .fontSize(12)
            .fontWeight(600)
            .fontColor(Light.TEXT_SECONDARY)
            .width('100%')
          TextInput({ text: this.addModelName, placeholder: '我的模型服务' })
            .fontSize(14)
            .fontColor(Light.TEXT)
            .backgroundColor(Light.SURFACE_MUTED)
            .borderRadius(RADIUS_PILL)
            .height(46)
            .width('100%')
            .onChange((value: string) => { this.addModelName = value; })

          Text('API 地址（端点）')
            .fontSize(12)
            .fontWeight(600)
            .fontColor(Light.TEXT_SECONDARY)
            .width('100%')
          TextInput({ text: this.addModelBaseUrl, placeholder: baseURLPlaceholder(this.addModelApi) })
            .fontSize(14)
            .fontColor(Light.TEXT)
            .backgroundColor(Light.SURFACE_MUTED)
            .borderRadius(RADIUS_PILL)
            .height(46)
            .width('100%')
            .onChange((value: string) => { this.addModelBaseUrl = value; })

          Text('API 协议')
            .fontSize(12)
            .fontWeight(600)
            .fontColor(Light.TEXT_SECONDARY)
            .width('100%')
          if (this.snap.piAiProtocols.length === 0) {
            Text('Host 未报告可声明的协议（schema 未读到），暂时无法新增模型。')
              .fontSize(12)
              .lineHeight(18)
              .fontColor(Light.WARNING)
              .width('100%')
              .padding(12)
              .borderRadius(RADIUS_PILL)
              .backgroundColor(Light.WARNING_SOFT)
          } else {
            Scroll() {
              Row({ space: 8 }) {
                ForEach(this.snap.piAiProtocols, (api: string) => {
                  Text(protocolLabel(api))
                    .fontSize(12)
                    .fontWeight(this.addModelApi === api ? 600 : 500)
                    .fontColor(this.addModelApi === api ? Light.ACCENT : Light.TEXT_SECONDARY)
                    .padding({ left: 13, right: 13, top: 9, bottom: 9 })
                    .borderRadius(15)
                    .backgroundColor(this.addModelApi === api
                      ? Light.ACCENT_SOFT : (Light.SURFACE_MUTED))
                    .animation({ duration: 220, curve: Curve.EaseOut })
                    .clickEffect({ level: ClickEffectLevel.LIGHT, scale: PRESS_SCALE_SMALL })
                    .onClick(() => { this.addModelApi = api; })
                }, (api: string) => api)
              }
            }
            .width('100%')
            .scrollable(ScrollDirection.Horizontal)
            .scrollBar(BarState.Off)
          }
        }
        .width('100%')
        .padding(16)
        .borderRadius(RADIUS_CARD)
        .backgroundColor(Light.SURFACE_ELEVATED)
        .border({ width: 0.8, color: Light.BORDER })
        .shadow({ radius: 18, color: Light.SHADOW_SOFT, offsetX: 0, offsetY: 6 })
        .alignItems(HorizontalAlign.Start)
        .opacity(this.sheetReveal ? 1 : 0)
        .translate({ y: this.sheetReveal ? 0 : 14 })
        .animation({ duration: 420, curve: curves.springMotion(0.36, 0.86) })

        Column({ space: 10 }) {
          Text('模型凭据')
            .fontSize(13)
            .fontWeight(600)
            .fontColor(Light.TEXT_SECONDARY)
            .width('100%')

          Text('模型 ID')
            .fontSize(12)
            .fontWeight(600)
            .fontColor(Light.TEXT_SECONDARY)
            .width('100%')
          TextInput({ text: this.addModelId, placeholder: '例如 deepseek-chat' })
            .fontSize(14)
            .fontColor(Light.TEXT)
            .backgroundColor(Light.SURFACE_MUTED)
            .borderRadius(RADIUS_PILL)
            .height(46)
            .width('100%')
            .onChange((value: string) => { this.addModelId = value; })

          Text('模型显示名（可选）')
            .fontSize(12)
            .fontWeight(600)
            .fontColor(Light.TEXT_SECONDARY)
            .width('100%')
          TextInput({ text: this.addModelDisplay, placeholder: '例如 DeepSeek Chat' })
            .fontSize(14)
            .fontColor(Light.TEXT)
            .backgroundColor(Light.SURFACE_MUTED)
            .borderRadius(RADIUS_PILL)
            .height(46)
            .width('100%')
            .onChange((value: string) => { this.addModelDisplay = value; })

          Text('API 密钥（可选）')
            .fontSize(12)
            .fontWeight(600)
            .fontColor(Light.TEXT_SECONDARY)
            .width('100%')
          TextInput({ text: this.addModelKey, placeholder: '留空可稍后在凭据中配置' })
            .type(InputType.Password)
            .fontSize(14)
            .fontColor(Light.TEXT)
            .backgroundColor(Light.SURFACE_MUTED)
            .borderRadius(RADIUS_PILL)
            .height(46)
            .width('100%')
            .onChange((value: string) => { this.addModelKey = value; })
        }
        .width('100%')
        .padding(16)
        .borderRadius(RADIUS_CARD)
        .backgroundColor(Light.SURFACE_ELEVATED)
        .border({ width: 0.8, color: Light.BORDER })
        .shadow({ radius: 18, color: Light.SHADOW_SOFT, offsetX: 0, offsetY: 6 })
        .alignItems(HorizontalAlign.Start)
        .opacity(this.sheetReveal ? 1 : 0)
        .translate({ y: this.sheetReveal ? 0 : 16 })
        .animation({ duration: 420, delay: 60, curve: curves.springMotion(0.36, 0.86) })

        if (this.addModelNote.length > 0) {
          Text(this.addModelNote)
            .fontSize(12)
            .lineHeight(18)
            .fontColor(this.addModelNote.indexOf('已添加') === 0 ? Light.SUCCESS : Light.DANGER)
            .width('100%')
            .padding(12)
            .borderRadius(RADIUS_TILE)
            .backgroundColor(this.addModelNote.indexOf('已添加') === 0
              ? Light.SUCCESS_SOFT : Light.DANGER_SOFT)
        }

        Row({ space: 8 }) {
          Button('取消')
            .fontSize(13)
            .fontWeight(600)
            .height(46)
            .borderRadius(23)
            .layoutWeight(1)
            .backgroundColor(this.nativeDark ? '#2A2D38' : '#FFFFFF')
            .fontColor(Light.TEXT_SECONDARY)
            .clickEffect({ level: ClickEffectLevel.LIGHT, scale: PRESS_SCALE_SMALL })
            .onClick(() => { this.showSheet('modelsettings'); })
          Button(this.addModelBusy ? '正在保存…' : '添加')
            .fontSize(13)
            .fontWeight(600)
            .height(46)
            .borderRadius(23)
            .layoutWeight(1)
            .backgroundColor(Light.ACCENT)
            .fontColor(Light.ON_ACCENT)
            .enabled(!this.addModelBusy)
            .clickEffect({ level: ClickEffectLevel.LIGHT, scale: PRESS_SCALE_SMALL })
            .onClick(() => { this.submitAddModel().catch((_err: Object) => {}); })
        }
        .width('100%')
        .opacity(this.sheetReveal ? 1 : 0)
        .translate({ y: this.sheetReveal ? 0 : 18 })
        .animation({ duration: 420, delay: 120, curve: curves.springMotion(0.36, 0.86) })
      }
      .width('100%')
      .padding({ left: 16, right: 16, bottom: 24 })
    }
    .width('100%')
    .layoutWeight(1)
    .align(Alignment.TopStart)
    .scrollBar(BarState.Off)
    .onAppear(() => {
      this.startSheetReveal();
    })
    .onDisAppear(() => {
      this.stopSheetReveal();
    })
  }

  @Builder
  WorkspaceSessionsContent() {
    Scroll() {
      Column({ space: 10 }) {
        if (this.openedGroupCwd.length > 0) {
          Text(this.openedGroupCwd)
            .fontSize(12)
            .fontColor(Light.TEXT_TERTIARY)
            .width('100%')
            .padding({ left: 4, right: 4 })
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }
        if (this.openedGroupSessions().length === 0) {
          EmptyCard($r('sys.symbol.doc_text'), '该工作区暂无会话', '在首页输入任务或点击「+」即可在该工作区新建会话。')
        } else {
          Column() {
            ForEach(this.openedGroupSessions(), (item: SessionListItem, index: number) => {
              Column() {
                this.SessionRow(item)
                if (index < this.openedGroupSessions().length - 1) {
                  Divider()
                    .strokeWidth(0.5)
                    .color(Light.DIVIDER)
                    .margin({ left: 70, right: 16 })
                }
              }
              .width('100%')

              .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
              .animation({ duration: 120, curve: Curve.EaseOut })
              .onTouch((event: TouchEvent): void => { this.onSessionRowTouch(item.id, event); })
              .onClick(() => { this.clickSessionRow(item); })
            }, (item: SessionListItem) => item.id)
          }
          .width('100%')
          .borderRadius(RADIUS_CARD)
          .backgroundColor(Light.SURFACE)
          .border({ width: 0.5, color: Light.BORDER })
        }
        Text('点击会话后会加载历史记录，并在原会话内继续发送消息。')
          .fontSize(12)
          .lineHeight(16)
          .fontColor(Light.TEXT_TERTIARY)
          .width('100%')
          .padding({ left: 4, right: 4 })
      }
      .width('100%')
      .padding({ left: 16, right: 16, bottom: 24 })
    }
    .width('100%')
    .layoutWeight(1)
    .align(Alignment.TopStart)
    .scrollBar(BarState.Off)
  }

  @Builder
  WorkspaceDefaultRow(last: boolean) {
    Column() {
      Row({ space: 8 }) {
        Column({ space: 3 }) {
          Text(this.activeHostId.length === 0 && this.localWorkspacePath().length > 0
            ? '应用专属目录' : '默认工作区')
            .fontSize(16)
            .fontWeight(600)
            .fontColor(this.selectedWorkspacePath.length === 0 ? Light.ACCENT : Light.TEXT)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          Text(this.activeHostId.length === 0 && this.localWorkspacePath().length > 0
            ? 'Host 沙箱默认工作区' : '使用 Host 默认工作区')
            .fontSize(12)
            .fontColor(Light.TEXT_SECONDARY)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1)

        if (this.selectedWorkspacePath.length === 0) {
          Text('当前')
            .fontSize(12)
            .fontWeight(600)
            .fontColor(Light.ACCENT)
            .padding({ left: 9, right: 9, top: 4, bottom: 4 })
            .borderRadius(11)
            .backgroundColor(Light.ACCENT_BADGE_BG)
        }
      }
      .width('100%')
      .height(64)
      .padding({ left: 18, right: 16 })
      .linearGradient({
        angle: 120,
        colors: this.selectedWorkspacePath.length === 0
          ? (this.nativeDark
            ? [['#1C2A45', 0], ['#25213D', 1]]
            : [['#EFF5FF', 0], ['#F5F1FF', 1]])
          : (this.nativeDark
            ? [['#181A21', 0], ['#181A21', 1]]
            : [['#FFFFFF', 0], ['#FFFFFF', 1]])
      })
      .alignItems(VerticalAlign.Center)
      .stateStyles({ pressed: { .opacity(0.65) } })
      .animation({ duration: 120, curve: Curve.EaseOut })
      .onClick(() => {
        this.selectDefaultWorkspace();
      })

      if (!last) {
        Divider()
          .color(Light.HAIRLINE)
          .strokeWidth(0.8)
          .margin({ left: 18, right: 18 })
      }
    }
    .width('100%')
  }

  @Builder
  WorkspaceOptionRow(row: WorkspaceRow, last: boolean) {
    Column() {
      Row({ space: 8 }) {
        Column({ space: 3 }) {
          Text(row.title.length > 0 ? row.title : this.workspaceTitleFor(row.path))
            .fontSize(16)
            .fontWeight(600)
            .fontColor(row.path === this.selectedWorkspacePath ? Light.ACCENT : Light.TEXT)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          Text(`${row.path} · ${row.sessionCount} 个会话`)
            .fontSize(12)
            .fontColor(Light.TEXT_SECONDARY)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1)

        if (row.path === this.selectedWorkspacePath) {
          Text('当前')
            .fontSize(12)
            .fontWeight(600)
            .fontColor(Light.ACCENT)
            .padding({ left: 9, right: 9, top: 4, bottom: 4 })
            .borderRadius(11)
            .backgroundColor(Light.ACCENT_BADGE_BG)
        }
      }
      .width('100%')
      .height(64)
      .padding({ left: 18, right: 16 })
      .linearGradient({
        angle: 120,
        colors: row.path === this.selectedWorkspacePath
          ? (this.nativeDark
            ? [['#1C2A45', 0], ['#25213D', 1]]
            : [['#EFF5FF', 0], ['#F5F1FF', 1]])
          : (this.nativeDark
            ? [['#181A21', 0], ['#181A21', 1]]
            : [['#FFFFFF', 0], ['#FFFFFF', 1]])
      })
      .alignItems(VerticalAlign.Center)
      .stateStyles({ pressed: { .opacity(0.65) } })
      .animation({ duration: 120, curve: Curve.EaseOut })
      .onClick(() => {
        this.chooseWorkspaceRow(row).catch((_err: Object) => {});
      })

      if (!last) {
        Divider()
          .color(Light.HAIRLINE)
          .strokeWidth(0.8)
          .margin({ left: 18, right: 18 })
      }
    }
    .width('100%')
  }

  @Builder
  WorkspaceActionTabBar() {
    Column() {
      Button() {
        Row({ space: 8 }) {
          if (this.workspacePicking) {
            LoadingProgress()
              .width(18)
              .height(18)
              .color(Color.White)
          }
          Text(this.workspacePicking ? '正在处理…' : '选择文件夹并创建工作空间')
            .fontSize(15)
            .fontWeight(600)
            .fontColor(Color.White)
        }
        .height('100%')
        .alignItems(VerticalAlign.Center)
        .justifyContent(FlexAlign.Center)
      }
        .height(50)
        .width('100%')
        .padding(0)
        .backgroundColor(Color.Transparent)
        .systemMaterial(actionButtonMaterial(this.systemAccentTint()))
        .enabled(!this.workspacePicking)
        .opacity(this.workspacePicking ? 0.65 : 1)
        .onClick(() => {
          this.pickNewWorkspace().catch((_err: Object) => {});
        })
    }
    .width('100%')
    .height('100%')
    .padding({ left: 16, right: 16, top: 8, bottom: 6 })
    .justifyContent(FlexAlign.Center)
  }

  @Builder
  WorkspaceActionTabs() {
    HdsTabs() {
      TabContent() {
      }
      .tabBar(this.WorkspaceActionTabBar())
    }
    .width('100%')
    .height(72)
    .vertical(false)
    .barPosition(BarPosition.End)
    .barHeight(72)
    .barBackgroundColor(Color.Transparent)
    .barBackgroundBlurStyle(BlurStyle.NONE)
  }

  @Builder
  WorkspaceActionButton() {
    Column() {
      this.WorkspaceActionTabs()
    }
    .width('100%')
    .height(72)
    .transition(TransitionEffect.OPACITY.animation({ duration: 260, curve: Curve.EaseOut })
      .combine(TransitionEffect.translate({ x: 64, y: 12 }).animation({
        duration: 320,
        curve: curves.springMotion(0.34, 0.86)
      })))
  }

  @Builder
  WorkspaceSheetContent() {
    Scroll() {
      Column({ space: 12 }) {
        if (this.workspaceNote.length > 0) {
          Row({ space: 8 }) {
            SymbolGlyph($r('sys.symbol.lightbulb'))
              .fontSize(15)
              .fontColor([Light.ACCENT])
            Text(this.workspaceNote)
              .fontSize(12)
              .lineHeight(18)
              .fontColor(Light.TEXT_SECONDARY)
              .layoutWeight(1)
          }
          .width('100%')
          .padding(12)
          .borderRadius(RADIUS_TILE)
          .backgroundColor(Light.ACCENT_SOFT_2)
          .alignItems(VerticalAlign.Top)
        }

        Column() {
          this.WorkspaceDefaultRow(this.pickerWorkspaceRows().length === 0)
          ForEach(this.pickerWorkspaceRows(), (row: WorkspaceRow, index: number) => {
            this.WorkspaceOptionRow(row, index === this.pickerWorkspaceRows().length - 1)
          }, (row: WorkspaceRow) => `ws:${row.id}`)
        }
        .width('100%')
        .borderRadius(RADIUS_CARD)
        .clip(true)
        .backgroundColor(Light.SURFACE_ELEVATED)
        .border({ width: 0.8, color: Light.BORDER })
        .shadow({ radius: 18, color: Light.SHADOW_SOFT, offsetX: 0, offsetY: 6 })
        .opacity(this.sheetReveal ? 1 : 0)
        .translate({ y: this.sheetReveal ? 0 : 16 })
        .animation({ duration: 420, delay: 60, curve: curves.springMotion(0.36, 0.86) })

        if (this.pickerWorkspaceRows().length === 0) {
          Text('还没有注册的工作区，可点下方按钮选择文件夹创建。')
            .fontSize(12)
            .lineHeight(18)
            .fontColor(Light.TEXT_TERTIARY)
            .width('100%')
            .padding({ left: 4, right: 4 })
        }

        Text('选择工作区后，新会话会在该目录下创建；创建只登记目录，不会改动目录里的文件。')
          .fontSize(12)
          .lineHeight(16)
          .fontColor(Light.TEXT_TERTIARY)
          .width('100%')
          .padding({ left: 4, right: 4 })
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 2, bottom: 16 })
    }
    .width('100%')
    .layoutWeight(1)
    .align(Alignment.TopStart)
    .scrollBar(BarState.Off)
    .onAppear(() => {
      this.startSheetReveal();
    })
    .onDisAppear(() => {
      this.stopSheetReveal();
    })
  }
  @Builder
  ProjectAboutSheet() {
    WithTheme({ colorMode: this.nativeDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT }) {
      AboutPanel({
        coreVersion: this.dshCoreVersion(),
        themeDark: this.nativeDark,
        dragHandle: true,
        solidSurface: this.sheetSystemMaterial() === undefined,
        onLink: (url: string): void => this.openAboutLink(url),
        onClose: (): void => { this.closeAbout(); }
      })
    }
  }

  @Builder
  SheetCloseTabBar() {
    Column() {
      Button({ type: ButtonType.Circle }) {
        SymbolGlyph($r('sys.symbol.xmark'))
          .fontSize(16)
          .fontWeight(FontWeight.Bold)
          .fontColor([Light.ICON])
      }
      .width(40)
      .height(40)
      .backgroundColor(this.materialSupported ? Color.Transparent : Light.TILE_BG)
      .systemMaterial(tintedMaterial('thick', true, Light.GLASS_BORDER, true,
        topControlLightColor(this.nativeDark)))
      .border({ width: this.materialSupported ? 0 : 0.5, color: Light.TILE_BORDER })
      .accessibilityText('关闭')
      .responseRegion({ x: -6, y: -6, width: 52, height: 52 })
      .onClick(() => { this.closeSheet(); })
    }
    .width('100%')
    .height('100%')
    .justifyContent(FlexAlign.Center)
    .alignItems(HorizontalAlign.Center)
  }

  @Builder
  SheetBackTabBar() {
    Column() {
      Button({ type: ButtonType.Circle }) {
        SymbolGlyph($r('sys.symbol.chevron_left'))
          .fontSize(20)
          .fontWeight(FontWeight.Bold)
          .fontColor([Light.ICON])
      }
      .width(40)
      .height(40)
      .backgroundColor(this.materialSupported ? Color.Transparent : Light.TILE_BG)
      .systemMaterial(tintedMaterial('thick', true, Light.GLASS_BORDER, true,
        topControlLightColor(this.nativeDark)))
      .border({ width: this.materialSupported ? 0 : 0.5, color: Light.TILE_BORDER })
      .accessibilityText('返回')
      .responseRegion({ x: -6, y: -6, width: 52, height: 52 })
      .onClick(() => { this.sheetGoBack(); })
    }
    .width('100%')
    .height('100%')
    .justifyContent(FlexAlign.Center)
    .alignItems(HorizontalAlign.Center)
  }

  @Builder
  FeatureSheetLayer() {
    Column({ space: 10 }) {
      Row()
        .width(32)
        .height(4)
        .borderRadius(2)
        .backgroundColor(Light.TEXT_TERTIARY)
        .opacity(0.45)
        .margin({ top: 8 })

      Row() {
        // 返回钮始终挂载，进入/退出子页时随槽位宽度、透明度与弹性缩放一起展开/收起，标题同步平滑让位
        Stack({ alignContent: Alignment.Center }) {
          HdsTabs() {
            TabContent() {
            }
            .tabBar(this.SheetBackTabBar())
          }
          .width(84)
          .height(88)
          .position({ x: -16, y: -18 })
          .vertical(false)
          .scrollable(false)
          .barPosition(BarPosition.End)
          .barHeight(88)
          .barBackgroundColor(Color.Transparent)
          .barBackgroundBlurStyle(BlurStyle.NONE)
          .hitTestBehavior(HitTestMode.Transparent)
        }
        .width(this.sheetCanGoBack() ? 52 : 0)
        .height(52)
        .margin({ right: this.sheetCanGoBack() ? 10 : 0 })
        .opacity(this.sheetCanGoBack() ? 1 : 0)
        .scale({
          x: this.sheetCanGoBack() ? 1 : 0.55,
          y: this.sheetCanGoBack() ? 1 : 0.55
        })
        .translate({ x: this.sheetCanGoBack() ? 0 : -14 })
        .hitTestBehavior(this.sheetCanGoBack() ? HitTestMode.Default : HitTestMode.None)
        .animation({ duration: 360, curve: curves.springMotion(0.34, 0.86) })

        if (this.sheetHasHeader()) {
          Column({ space: 3 }) {
            Text(this.sheetTitle())
              .fontSize(22)
              .fontWeight(600)
              .letterSpacing(0.2)
              .fontColor(Light.TEXT)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
            Text(this.sheetSubtitle())
              .fontSize(12)
              .lineHeight(17)
              .fontColor(Light.TEXT_SECONDARY)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
          }
          .alignItems(HorizontalAlign.Start)
          .layoutWeight(1)
          .margin({ right: 10 })
        } else {
          Blank()
        }
        // 承载层向外扩出阴影空间，避免原生材质阴影被 HdsTabs 自身边界裁切
        Stack({ alignContent: Alignment.Center }) {
          HdsTabs() {
            TabContent() {
            }
            .tabBar(this.SheetCloseTabBar())
          }
          .width(84)
          .height(88)
          .position({ x: -16, y: -18 })
          .vertical(false)
          .scrollable(false)
          .barPosition(BarPosition.End)
          .barHeight(88)
          .barBackgroundColor(Color.Transparent)
          .barBackgroundBlurStyle(BlurStyle.NONE)
          .hitTestBehavior(HitTestMode.Transparent)
        }
        .width(52)
        .height(52)
      }
      .width('100%')
      .padding({ left: 18, right: 18, top: 0 })
      .alignItems(VerticalAlign.Center)
      .margin({ bottom: 8 })

      if (this.notice.length > 0 && !this.accountWebVisible()) {
        Column() {
          this.StatusHint()
        }
        .width('100%')
        .padding({ left: 16, right: 16 })
      }
      if (this.sheet === 'model') {
        this.ModelSheetContent()
      } else if (this.sheet === 'permission') {
        this.PermissionSheetContent()
      } else if (this.sheet === 'commands') {
        this.CommandSheetContent()
      } else if (this.sheet === 'composer') {
        this.ComposerMenuSheetContent()
      } else if (this.sheet === 'goal' || this.sheet === 'sessionGoal') {
        this.HomeGoalSheetContent()
      } else if (this.sheet === 'capture') {
        Column({ space: 4 }) {
          this.CaptureTools(!this.detailOpen)
        }
        .width('100%')
        .padding({ left: 9, right: 9 })
      } else if (this.sheet === 'terminal' && this.detailOpen && this.snap.selectedSessionId.length > 0) {
        MobileTerminalPanel({
          sessionId: this.snap.selectedSessionId, hostId: this.activeHostId,
          terminalSize: this.chatTerminalSize, terminalFamily: this.chatTerminalFamily
        })
          .layoutWeight(1)
      } else if (this.sheet === 'messageSearch') {
        MobileMessageSearch({
          active: this.sheet === 'messageSearch',
          owner: JSON.stringify([this.activeHostId, this.connectGeneration, this.snap.selectedSessionId]),
          seedQuery: this.detailOpen ? '' : this.sessionQuery,
          currentConversation: this.detailOpen,
          archivedOnly: this.showArchived,
          onLocate: (item: SessionListItem, messageId: string): void => { this.locateMessage(item, messageId); },
          onOpen: (item: SessionListItem): void => {
            if (this.sheet === 'messageSearch' && !this.connectBusy && this.activeHostId === this.composerHost) {
              this.closeSheet();
              this.getUIContext().getFocusController().clearFocus();
              this.openSession(item);
            }
          }
        })
      } else if (this.sheet === 'sessionActions' && this.actionItem !== undefined) {
        MobileSessionActions({
          item: this.actionItem,
          pinned: this.snap.pinnedSessionIds.includes(this.actionItem.id),
          pinReady: this.snap.sessionPinReady,
          unread: this.sessionActionUnread(),
          readingReady: this.sessionActionReadingReady(),
          perform: (action: string, title: string): Promise<boolean> => this.performSessionAction(action, title)
        })
      } else if (this.sheet === 'sessionExport') {
        MobileSessionExport({
          title: this.snap.selectedTitle,
          sessionId: this.exportSessionId,
          host: this.actionHost,
          initialZip: this.exportZip,
          valid: (id: string, host: number): boolean => this.currentExport(id, host),
          start: (id: string, host: number, format: string): SessionDownload | undefined =>
            this.hub.prepareSessionExport(id, host, format, (): boolean => this.currentExport(id, host)),
          onSaved: (id: string, host: number): void => { this.savedExport(id, host); }
        })
      } else if (this.sheet === 'backgroundJobs') {
        MobileBackgroundJobs({
          rows: this.snap.jobs, loading: this.snap.jobsLoading, error: this.snap.jobsError,
          output: this.snap.jobOutput, stopping: this.snap.jobStoppingId,
          active: this.appForegroundActive && this.detailOpen, codeFamily: this.chatCodeFamily,
          onInspect: (job: SessionJob): boolean => {
            return this.sheet === 'backgroundJobs' && this.messageSessionCurrent(this.turnPanelOwner, this.turnPanelGeneration)
              && this.hub.openJobOutput(job);
          },
          onStopRequest: async (job: SessionJob): Promise<string> => {
            if (this.sheet !== 'backgroundJobs' || !this.messageSessionCurrent(this.turnPanelOwner, this.turnPanelGeneration)) {
              return 'stale';
            }
            return this.hub.stopBackgroundJob(job, true);
          },
          onRefresh: (): void => {
            if (this.sheet === 'backgroundJobs' && this.messageSessionCurrent(this.turnPanelOwner, this.turnPanelGeneration)) {
              this.hub.watchBackgroundJobs(this.snap.selectedSessionId, true);
            }
          }
        })
      } else if (this.sheet === 'turnQueue') {
        MobileQueuePanel({
          items: this.snap.queued, running: this.snap.running,
          perform: (operation: string, item: QueuedItem, text: string): Promise<boolean> => this.changeQueued(operation, item, text)
        })
      } else if (this.sheet === 'turnTodos') {
        MobileTodoPanel({ todos: this.snap.todos })
      } else if (this.sheet === 'agentRoster') {
        this.ChildAgentPanel()
      } else if (this.sheet === 'sessionFeedback' && this.selectedFeedback !== undefined) {
        MobileFeedback({
          sessionLevel: true,
          original: this.selectedFeedback,
          hostLabel: this.activeHostLabel(),
          canSubmit: this.feedbackGeneration === this.connectGeneration && this.actionHost === this.snap.sessionActionHost &&
            this.snap.selectedSessionId === this.feedbackSession && this.snap.connected &&
            !this.snap.archivedSessionIds.includes(this.feedbackSession),
          send: (row: FeedbackRow, withdraw: boolean): Promise<string> => this.sendSessionFeedback(row, withdraw)
        })
      } else if (this.sheet === 'replyFeedback' && this.selectedFeedback !== undefined) {
        MobileFeedback({
          original: this.selectedFeedback,
          hostLabel: this.activeHostLabel(),
          canSubmit: this.feedbackRevision === this.snap.feedbackRevision && this.feedbackGeneration === this.connectGeneration,
          send: (row: FeedbackRow, withdraw: boolean): Promise<string> => this.sendMessageFeedback(row, withdraw)
        })
      } else if (this.sheet === 'replyUsage' && this.usageDetail !== undefined) {
        MobileReplyUsage({ usage: this.usageDetail })
      } else if (this.sheet === 'planPreview' && this.planPreviewCurrent(this.planPreviewTicket)) {
        MobilePlanPreview({
          markdown: this.planPreviewMarkdown,
          bodyFamily: this.chatTextFamily,
          codeFamily: this.chatCodeFamily,
          bodySize: this.chatBodyFontSize,
          codeSize: this.chatCodeFontSize
        })
          .width('100%')
          .layoutWeight(1)
      } else if (this.sheet === 'changeReview' && this.changeReviewCurrent(this.changeReviewTicket)
        && this.changeReviewSummary !== undefined) {
        MobileChangeReview({
          summary: this.changeReviewSummary,
          index: this.changeReviewIndex,
          loadDiff: this.changeDiffAction(),
          codeFamily: this.chatCodeFamily,
          codeSize: this.chatCodeFontSize
        })
          .width('100%')
          .layoutWeight(1)
      } else if (this.sheet === 'historyImage') {
        this.HistoryImageSheetContent()
      } else if (this.sheet === 'compactPreview' && this.compactPreviewCurrent(this.compactPreviewTicket)) {
        MobileCompactPreview({
          load: this.compactPreviewLoader(this.compactPreviewTicket),
          bodyFamily: this.chatTextFamily,
          codeFamily: this.chatCodeFamily,
          bodySize: this.chatBodyFontSize,
          codeSize: this.chatCodeFontSize
        })
          .width('100%')
          .layoutWeight(1)
      } else if (this.sheet === 'files') {
        this.FilesSheetContent()
      } else if (this.sheet === 'settings') {
        this.SettingsSheetContent()
      } else if (this.sheet === 'new') {
        this.NewSessionSheetContent()
      } else if (this.sheet === 'agentPreset') {
        MobilePresetPicker({
          presets: this.snap.presets,
          selectedId: this.agentPresetSheetSelected(),
          onPick: (id: string): void => { this.pickHomeAgentPreset(id); }
        })
      } else if (this.sheet === 'workspace') {
        this.WorkspaceSheetContent()
      } else if (this.sheet === 'modelsettings' || this.sheet === 'addmodel') {
        this.ModelsSettingsStack()
      } else if (this.sheet === 'plugins') {
        this.SettingsPluginsContent()
      } else if (this.sheet === 'pairing') {
        this.PairingSheetContent()
      } else if (this.sheet === 'devicecontrol') {
        this.DeviceControlSheetContent()
      } else if (this.sheet === 'harmony') {
        this.HarmonySheetContent()
      } else if (this.sheet === 'workspaceSessions') {
        this.WorkspaceSessionsContent()
      } else if (this.sheet === 'account') {
        this.AccountSheetStack()
      }
      if (this.modelsAddBottomActive() || this.modelDefaultBottomActive()) {
        this.ModelFlowActionButton()
      } else if (this.sheet === 'permission' && this.permissionTarget === 'default'
        && this.snap.connected && !this.permissionConfirmOpen
        && this.permissionOptionsFor('default').length > 0) {
        this.PermissionDefaultButton()
      } else if (this.permissionConfirmOpen && (this.sheet === 'permission' || this.sheet === 'new')) {
        this.PermissionConfirmButtonBar()
      } else if (this.sheet === 'workspace') {
        this.WorkspaceActionButton()
      } else if (this.sheet === 'new' && !this.permissionConfirmOpen) {
        this.NewSessionBottomActions()
      } else if (this.sheet === 'pairing') {
        this.PairingActionButton()
      } else if (this.sheet === 'devicecontrol') {
        this.DeviceControlActionButton()
      } else if (this.sheet === 'harmony') {
        this.HarmonyActionButton()
      } else if (this.sheet === 'settings' && this.settingsTab === 'diagnostics'
        && this.diagnosticsPage.length === 0) {
        this.DiagnosticsActionButton()
      } else if (this.sheet === 'settings' && this.settingsTab === 'general'
        && this.generalItemKey.length > 0) {
        this.GeneralItemActionButton()
      } else if (this.sheet === 'settings' && this.settingsTab === 'general') {
        this.GeneralRefreshButton()
      }
    }
    .width('100%')
    .height('100%')
    .padding({ bottom: 4 + this.bottomInset })
    .alignItems(HorizontalAlign.Center)
    .onTouchIntercept((event: TouchEvent): HitTestMode => this.judgeSheetTouch(event))
  }

  // ───────────────────────── 主机选择浮层 ─────────────────────────

  @Builder
  HostActionTabBar() {
    Column() {
      Button() {
        Row({ space: 8 }) {
          if (this.hostsChecking || this.connectBusy) {
            LoadingProgress()
              .width(18)
              .height(18)
              .color(Color.White)
          }
          Text(this.hostsChecking ? '正在检测在线主机…' : '检测在线并连接')
            .fontSize(15)
            .fontWeight(600)
            .fontColor(Color.White)
        }
        .height('100%')
        .alignItems(VerticalAlign.Center)
        .justifyContent(FlexAlign.Center)
      }
        .height(50)
        .width('100%')
        .padding(0)
        .backgroundColor(Color.Transparent)
        .systemMaterial(actionButtonMaterial(this.systemAccentTint()))
        .enabled(!this.hostsChecking && !this.connectBusy)
        .opacity(!this.hostsChecking && !this.connectBusy ? 1 : 0.65)
        .onClick(() => {
          this.detectHosts(true).catch((_err: Object) => {});
        })
    }
    .width('100%')
    .height('100%')
    .padding({ left: 16, right: 16, top: 8, bottom: 6 })
    .justifyContent(FlexAlign.Center)
  }

  @Builder
  HostActionButton() {
    HdsTabs() {
      TabContent() {
      }
      .tabBar(this.HostActionTabBar())
    }
    .width('100%')
    .height(72)
    .vertical(false)
    .barPosition(BarPosition.End)
    .barHeight(72)
    .barBackgroundColor(Color.Transparent)
    .barBackgroundBlurStyle(BlurStyle.NONE)
  }

  @Builder
  HostPickerCloseTabBar() {
    Column() {
      Button({ type: ButtonType.Circle }) {
        SymbolGlyph($r('sys.symbol.xmark'))
          .fontSize(16)
          .fontWeight(FontWeight.Bold)
          .fontColor([Light.ICON])
      }
      .width(40)
      .height(40)
      .backgroundColor(this.materialSupported ? Color.Transparent : Light.TILE_BG)
      .systemMaterial(tintedMaterial('thick', true, Light.GLASS_BORDER, true,
        topControlLightColor(this.nativeDark)))
      .border({ width: this.materialSupported ? 0 : 0.5, color: Light.TILE_BORDER })
      .accessibilityText('关闭主机选择')
      .responseRegion({ x: -6, y: -6, width: 52, height: 52 })
      .onClick(() => {
        this.hostPickerOpen = false;
      })
    }
    .width('100%')
    .height('100%')
    .justifyContent(FlexAlign.Center)
    .alignItems(HorizontalAlign.Center)
  }

  @Builder
  HostPickerLayer() {
    Column({ space: 10 }) {
      Row()
        .width(32)
        .height(4)
        .borderRadius(2)
        .backgroundColor(Light.TEXT_TERTIARY)
        .opacity(0.45)
        .margin({ top: 8 })

      Row({ space: 10 }) {
        Column({ space: 3 }) {
          Text('选择主机')
            .fontSize(22)
            .fontWeight(600)
            .letterSpacing(0.2)
            .fontColor(Light.TEXT)
          Text('只显示已配对的远端主机，切换后接管对应会话')
            .fontSize(12)
            .lineHeight(17)
            .fontColor(Light.TEXT_SECONDARY)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1)
        // 承载层向外扩出阴影空间，避免原生材质阴影被 HdsTabs 自身边界裁切
        Stack({ alignContent: Alignment.Center }) {
          HdsTabs() {
            TabContent() {
            }
            .tabBar(this.HostPickerCloseTabBar())
          }
          .width(84)
          .height(88)
          .position({ x: -16, y: -18 })
          .vertical(false)
          .scrollable(false)
          .barPosition(BarPosition.End)
          .barHeight(88)
          .barBackgroundColor(Color.Transparent)
          .barBackgroundBlurStyle(BlurStyle.NONE)
          .hitTestBehavior(HitTestMode.Transparent)
        }
        .width(52)
        .height(52)
      }
      .width('100%')
      .padding({ left: 18, right: 18, top: 0 })
      .alignItems(VerticalAlign.Center)
      .margin({ bottom: 8 })

      if (this.hostsError.length > 0) {
        Row({ space: 8 }) {
          SymbolGlyph($r('sys.symbol.exclamationmark_circle'))
            .fontSize(15)
            .fontColor([Light.DANGER])
          Text(this.hostsError)
            .fontSize(12)
            .lineHeight(18)
            .fontColor(Light.DANGER)
            .layoutWeight(1)
        }
        .width('100%')
        .padding({ left: 16, right: 16 })
        .alignItems(VerticalAlign.Top)
      }
      if (this.hostsError.length === 0) {
        this.StatusHint()
      }

      Scroll() {
        Column({ space: 12 }) {
          Column() {
            this.HostRow(LOCAL_HOST_ID, this.localName, '', 'online', this.hosts.length === 0)
            ForEach(this.hosts, (host: MobileHostInfo, index: number) => {
              this.HostRow(host.id, host.name, host.provider, host.status,
                index === this.hosts.length - 1)
            }, (host: MobileHostInfo) => `pick:${host.id}`)
          }
          .width('100%')
          .borderRadius(RADIUS_CARD)
          .clip(true)
          .backgroundColor(Light.SURFACE_ELEVATED)
          .border({ width: 0.8, color: Light.BORDER })
          .shadow({ radius: 18, color: Light.SHADOW_SOFT, offsetX: 0, offsetY: 6 })

          if (this.hosts.length === 0 && this.hostsLoading) {
            Text('正在读取已配对主机…')
              .fontSize(12)
              .lineHeight(18)
              .fontColor(Light.TEXT_TERTIARY)
              .width('100%')
              .padding({ left: 4, right: 4 })
          }

          Row({ space: 8 }) {
            Button('刷新主机')
              .fontSize(13)
              .fontWeight(500)
              .fontColor(Light.TEXT)
              .height(40)
              .layoutWeight(1)
              .backgroundColor(Light.TILE_BG)
              .border({ width: 0.5, color: Light.TILE_BORDER })
              .borderRadius(RADIUS_PILL)
              .clickEffect({ level: ClickEffectLevel.LIGHT, scale: PRESS_SCALE_SMALL })
              .onClick(() => {
                this.loadHosts().catch((_err: Object) => {});
              })
            Button('重新连接')
              .fontSize(13)
              .fontWeight(600)
              .fontColor(Light.ACCENT)
              .height(40)
              .layoutWeight(1)
              .backgroundColor(Light.ACCENT_SOFT)
              .borderRadius(RADIUS_PILL)
              .clickEffect({ level: ClickEffectLevel.LIGHT, scale: PRESS_SCALE_SMALL })
              .onClick(() => {
                this.startOrRefresh(true).catch((_err: Object) => {});
              })
          }
          .width('100%')

          Button() {
            Row({ space: 6 }) {
              SymbolGlyph($r('sys.symbol.plus'))
                .fontSize(13)
                .fontColor([Light.ACCENT])
              Text('新增主机')
                .fontSize(13)
                .fontWeight(600)
                .fontColor(Light.ACCENT)
            }
            .alignItems(VerticalAlign.Center)
            .justifyContent(FlexAlign.Center)
          }
            .height(42)
            .width('100%')
            .backgroundColor(Light.ACCENT_SOFT)
            .clickEffect({ level: ClickEffectLevel.LIGHT, scale: PRESS_SCALE_SMALL })
            .onClick(() => {
              this.hostPickerOpen = false;
              this.openPairingSheet();
            })
        }
        .width('100%')
        .padding({ left: 16, right: 16, top: 2, bottom: 16 })
      }
      .width('100%')
      .layoutWeight(1)
      .align(Alignment.TopStart)
      .scrollBar(BarState.Off)

      this.HostActionButton()
    }
    .width('100%')
    .height('100%')
    .padding({ bottom: 4 + this.bottomInset })
    .alignItems(HorizontalAlign.Center)
  }
  @Builder
  RootTabsStack(dark: boolean) {
    Stack({ alignContent: Alignment.Bottom }) {
    HdsTabs({ controller: this.hdsTabs, index: this.currentTabIndex() }) {
      TabContent() {
        this.HomeTab()
      }
      .tabBar(new BottomTabBarStyle({
        normal: new SymbolGlyphModifier($r('sys.symbol.house_fill'))
          .fontColor([tabBarIconColor(false, dark)])
          .renderingStrategy(SymbolRenderingStrategy.SINGLE),
        selected: new SymbolGlyphModifier($r('sys.symbol.house_fill'))
          .fontColor([tabBarIconColor(true, dark)])
          .renderingStrategy(SymbolRenderingStrategy.SINGLE)
      }, '首页'))

      TabContent() {
        this.SessionsTab()
      }
      .tabBar(new BottomTabBarStyle({
        normal: new SymbolGlyphModifier($r('sys.symbol.message_fill'))
          .fontColor([tabBarIconColor(false, dark)])
          .renderingStrategy(SymbolRenderingStrategy.SINGLE),
        selected: new SymbolGlyphModifier($r('sys.symbol.message_fill'))
          .fontColor([tabBarIconColor(true, dark)])
          .renderingStrategy(SymbolRenderingStrategy.SINGLE)
      }, '会话'))

      TabContent() {
        this.TasksTab()
      }
      .tabBar(new BottomTabBarStyle({
        normal: new SymbolGlyphModifier($r('sys.symbol.list_bullet_square_fill'))
          .fontColor([tabBarIconColor(false, dark)])
          .renderingStrategy(SymbolRenderingStrategy.SINGLE),
        selected: new SymbolGlyphModifier($r('sys.symbol.list_bullet_square_fill'))
          .fontColor([tabBarIconColor(true, dark)])
          .renderingStrategy(SymbolRenderingStrategy.SINGLE)
      }, '任务'))

      TabContent() {
        this.MeTab()
      }
      .tabBar(new BottomTabBarStyle({
        normal: new SymbolGlyphModifier($r('sys.symbol.person_fill'))
          .fontColor([tabBarIconColor(false, dark)])
          .renderingStrategy(SymbolRenderingStrategy.SINGLE),
        selected: new SymbolGlyphModifier($r('sys.symbol.person_fill'))
          .fontColor([tabBarIconColor(true, dark)])
          .renderingStrategy(SymbolRenderingStrategy.SINGLE)
      }, '我的'))
    }
    .width('100%')
    .height('100%')
    .barOverlap(true)
    .vertical(false)
    .barPosition(BarPosition.End)
    .barHeight(this.rootKeyboardOpen ? 0 : 56)
    .barFloatingStyle(this.rootKeyboardOpen ? undefined : {
      barBottomMargin: 14,
      adaptToHandedness: true,
      lightColor: dark ? '#808080' : '#FFFFFF',
      systemMaterialEffect: {
        materialType: hdsMaterial.MaterialType.IMMERSIVE,
        materialLevel: hdsMaterial.MaterialLevel.ADAPTIVE
      }
    })
    .onChange((index: number) => {
      const programmatic: boolean = this.tabSwitchProgrammatic;
      const fromTabBar: boolean = Date.now() - this.lastTabBarTouchAt < 400;
      const prevTab: string = this.tab;
      this.tabSwitchProgrammatic = false;
      this.tab = tabFromIndex(index);
      if (this.tab === TAB_ME && prevTab !== TAB_ME) {
        this.refreshAccountHeader();
      }
      /* 页签栏自身的点按/滑动已由旁听层处理；内容区横滑翻页时补一次触觉反馈。 */
      if (!programmatic && !fromTabBar) {
        this.tabScrubHaptic();
      }
    })
    if (!this.rootKeyboardOpen) {
      Row()
        .width('100%')
        .height(110)
        .backgroundColor(Color.Transparent)
        /* 仅被动旁听，不消费事件：HdsTabs 原生点击、长按滑动和切换动画照常工作。 */
        .hitTestBehavior(HitTestMode.Transparent)
        .onTouch((event: TouchEvent) => {
          this.onTabBarTouchObserve(event);
        })
    }
    }
    .width('100%')
    .height('100%')
    .onAreaChange((_oldArea: Area, newArea: Area) => {
      this.tabBarMonitorWidth = Number(newArea.width);
    })
  }

  private rootTabsThemes(): boolean[] {
    return [this.tabsThemeDark];
  }

  /** 应用氛围背景：根页与消息页各自持有一份，消息页滑入时可完整盖住原页面，保持视觉连续。 */
  build() {
    Stack({ alignContent: Alignment.TopStart }) {
      // 氛围背景层：落在内容下方，为 HDS 标题栏/悬浮页签和顶部玻璃提供可透视内容
      AmbientBackdrop()

      Column() {
        HdsNavigation(this.hdsStack) {
          Stack() {
            // 仅主题切换时重建 HdsTabs；进出会话由导航栈保留列表及滚动位置。
            ForEach(this.rootTabsThemes(), (dark: boolean) => {
              this.RootTabsStack(dark)
            }, (dark: boolean): string => dark ? 'root-tabs-dark' : 'root-tabs-light')
          }
          .width('100%')
          .height('100%')
        }
        .width('100%')
        .height('100%')
        .mode(NavigationMode.Stack)
        .hideBackButton(true)
        .hideTitleBar(true, false)
        .titleMode(HdsNavigationTitleMode.MINI)
        .bindToScrollable([this.homeScroller, this.sessionsScroller, this.tasksScroller, this.meScroller])
        .navDestination(this.ConversationDestination)
      }
      .width('100%')
      .height(this.imeUnderlayHeight > 0 ? this.imeUnderlayHeight : '100%')
      .backgroundColor(Color.Transparent)

      // 功能浮层自带页面内蒙层（配合 enableOutsideInteractive: true）：
      // 仅当这一下恰好是开层手势落点处的连续第二击时忽略，其余点击蒙层立即可关闭。
      if (this.featureSheetVisible) {
        Row()
          .width('100%')
          .height('100%')
          .backgroundColor(isNativeDark() ? '#66000000' : '#33000000')
          .transition(TransitionEffect.OPACITY.animation({ duration: 200, curve: Curve.EaseOut }))
          .onClick((): void => {
            const x: number = this.shellTouchX;
            const y: number = this.shellTouchY;
            if (this.isSheetGuardTap(x, y, this.shellTouchDownAt)) {
              return;
            }
            this.closeSheet();
          })
      }

      /*
       * 弹层/半模态走系统接口（不铺内容区材质）：
       * API 26 + 应用级 UIMaterial.state=enable 时，bindSheet 自动获得材质、形变与流光；
       * systemMaterial 使用系统自适应沉浸材质（不写死档位，低透明度底色让浮层略实心），
       * 材质强度仍由系统沉浸光感配置决定；低版本返回 undefined 时回退系统默认背景。
       */
      Column()
        .width(1)
        .height(1)
        .position({ x: 0, y: 0 })
        .hitTestBehavior(HitTestMode.None)
        .bindSheet($$this.hostPickerOpen, this.HostPickerLayer(), {
          preferType: SheetType.BOTTOM,
          height: 600,
          dragBar: false,
          showClose: false,
          systemMaterial: this.sheetSystemMaterial(),
          onDisappear: () => {
            this.hostPickerOpen = false;
            this.scheduleComposerFocusRestore(COMPOSER_FOCUS_RESTORE_DELAY_MS);
            this.syncPendingSheet();
          }
        })

      Column()
        .width(1)
        .height(1)
        .position({ x: 0, y: 0 })
        .hitTestBehavior(HitTestMode.None)
        .bindSheet(this.featureSheetVisible, this.FeatureSheetLayer(), {
          preferType: SheetType.BOTTOM,
          // 模型与权限选择占满原键盘区域，文字编辑面板仍需避让输入法。
          keyboardAvoidMode: this.sheet === 'model' || this.sheet === 'permission'
            ? SheetKeyboardAvoidMode.NONE : this.sheet === 'messageSearch' ? SheetKeyboardAvoidMode.RESIZE_ONLY
            : this.sheet === 'terminal' || this.sheet === 'turnQueue' || this.sheet === 'historyImage'
              ? SheetKeyboardAvoidMode.TRANSLATE_AND_RESIZE : SheetKeyboardAvoidMode.TRANSLATE_AND_SCROLL,
          height: this.sheet === 'settings' && (this.settingsTab === 'theme' || this.settingsTab === 'style')
            ? 384
            : (this.sheet === 'messageSearch' || this.sheet === 'historyImage' || this.sheet === 'planPreview') ? SheetSize.LARGE
            : this.sheet === 'changeReview' ? SheetSize.LARGE
            : this.sheet === 'compactPreview' ? SheetSize.LARGE
            : this.sheet === 'sessionActions' ? 438 : this.sheet === 'sessionExport' ? 530
            : this.sheet === 'agentRoster' ? Math.min(622, 208 + this.currentChildren().length * 94)
            : this.sheet === 'turnTodos' ? Math.min(620, 154 + this.snap.todos.length * 71)
            : this.sheet === 'replyUsage' ? ((this.usageDetail?.routes?.length ?? 0) > 1 ? 640 : 430)
            : this.sheet === 'capture' ? 358 : (this.sheet === 'composer'
              ? 566
              : ((this.sheet === 'goal' || this.sheet === 'sessionGoal') ? (this.editingGoalId ? 502 : 444) : (this.accountWebVisible() ? 760 : 620))),
          dragBar: false,
          showClose: false,
          systemMaterial: this.sheetSystemMaterial(),
          // 关闭系统蒙层（否则连续点击的第二下会落在刚出现的蒙层上把浮窗立刻点掉），
          // 改由页面内蒙层接管：短时间防误触 + 点击空白处关闭，下滑/返回键仍走系统自然手势。
          enableOutsideInteractive: true,
          onWillDisappear: (): void => { this.onFeatureSheetWillDisappear(); },
          onDisappear: () => { this.onFeatureSheetDisappear(); }
        })

      Column()
        .width(1)
        .height(1)
        .position({ x: 0, y: 0 })
        .hitTestBehavior(HitTestMode.None)
        .bindSheet($$this.aboutOpen, this.ProjectAboutSheet(), this.aboutSheetOptions())

      // 待答/授权独立浮窗：系统沉浸材质，默认模态遮罩禁止操作底层；不提供关闭按钮，
      // onWillDismiss 不调用 dismiss，点击外侧、下拉与返回键都不会关闭，必须明确回答或跳过。
      Column()
        .width(1)
        .height(1)
        .position({ x: 0, y: 0 })
        .hitTestBehavior(HitTestMode.None)
        .bindSheet($$this.pendingSheetVisible, this.PendingSheetLayer(), {
          preferType: SheetType.BOTTOM,
          height: this.pendingSheetHeight(),
          dragBar: false,
          showClose: false,
          enableOutsideInteractive: false,
          systemMaterial: this.sheetSystemMaterial(),
          keyboardAvoidMode: SheetKeyboardAvoidMode.TRANSLATE_AND_RESIZE,
          onWillDismiss: (_action: DismissSheetAction): void => {
            // 不调用 action.dismiss()：阻止点外侧、下拉与返回键误关，避免待答请求被无声撤回。
          },
          onWillDisappear: (): void => { this.onPendingSheetWillDisappear(); },
          onDisappear: (): void => { this.onPendingSheetDisappear(); }
        })

      if (this.scanMode.length > 0) {
        MobileScanner({
          mode: this.scanMode,
          requestId: this.scanRequestId,
          onResult: (id: number, result: MobileScanResult): void => {
            this.finishScan(id, result).catch((_err: Object) => {});
          }
        })
          .width('100%')
          .height('100%')
          .backgroundColor(Light.SURFACE)
          .zIndex(60)
      }
    }
    .width('100%')
    .height('100%')
    .onTouchIntercept((event: TouchEvent): HitTestMode => this.observeSheetTrigger(event))
      .onAreaChange((_oldArea: Area, newArea: Area) => {
        const next: number = Number(newArea.width);
        if (next > 0 && Math.abs(next - this.shellWidth) > 0.5) {
          this.releaseImeUnderlayHold();
          this.shellWidth = next;
        }
        const nextHeight: number = Number(newArea.height);
        if (nextHeight > 0) {
          this.shellHeight = nextHeight;
          if (this.imeUnderlayHeight > 0 && !this.featureSheetVisible && !this.sheetDismissing
            && this.keyboardOpen && Math.abs(nextHeight - this.imeUnderlayHeight) < 0.5) {
            this.releaseImeUnderlayHold();
          }
        }
      })
  }
}
