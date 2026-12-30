/**
 * 会话尾部实时助手占位：独立订阅 Hub 的流式助手视图，只驱动本节点局部状态。
 * 位于消息列表末尾占位项内，被 List 回收后重建时立即回放恢复；正式消息到达后让位避免重复。
 */
import { SessionHub } from 'appstate';
import type { LiveAssistantView } from 'appstate';
import { UIContext } from '@kit.ArkUI';
import { Light } from './MobileTheme';
import { MarkdownView } from './MarkdownView';

const LIVE_HANDOFF_GRACE_MS: number = 400;
/** 思考结束收起动画：约 240ms 缓出，仅预览容器高度与透明度收缩，不牵动正文。 */
const REASON_COLLAPSE_MS: number = 240;
/** 思考区固定预览行数：按当前正文字号换算高度，随字号一起变化。 */
const REASON_VIEWPORT_LINES: number = 4;
/** 自动跟随时的有界尾部预算，避免长思考每帧全量渲染。 */
const REASON_TAIL_MAX_CHARS: number = 360;
const REASON_TAIL_MAX_LINES: number = 12;
/** 流式正文渐进：单条逐帧回调链，立即首步加最多 3 个 16ms 帧，约 48ms 内追平。 */
const STREAM_PACE_FRAME_MS: number = 16;
const STREAM_PACE_MAX_FRAMES: number = 4;
const STREAM_PACE_IMMEDIATE_CHARS: number = 8;
const STREAM_PACE_LONG_BACKFILL: number = 192;

@Component
export struct MobileLiveAssistant {
  hub: SessionHub = SessionHub.shared();
  @Prop @Watch('onContextChanged') private sessionId: string = '';
  @Prop @Watch('onContextChanged') private hostKey: string = '';
  @Prop @Watch('onContextChanged') private visible: boolean = false;
  @Prop private waiting: boolean = false;
  @Prop private bodyFamily: string = '';
  @Prop private codeFamily: string = 'monospace';
  @Prop private bodySize: number = 15;
  @Prop private codeSize: number = 13;
  @Prop private workspace: string = '';
  /** 当前轮正式落盘的消息末尾内容；与流式内容一致时立即让位官方行。 */
  @Prop @Watch('onDurableChanged') private durableBody: string = '';
  @Prop @Watch('onDurableChanged') private durableReasoning: string = '';
  onGrow: () => void = (): void => {};
  /** 思考已结束时点击查看：由外层用独立沉浸光感浮窗展示模型实际给出的完整思考文本。 */
  onOpenReasoning: (text: string, session: string, hostKey: string) => void =
    (_text: string, _session: string, _hostKey: string): void => {};

  @State private liveAttempt: string = '';
  @State private liveBody: string = '';
  @State private liveReasoning: string = '';
  @State private hasReasoning: boolean = false;
  @State private liveReasonOpen: boolean = false;
  @State private reasoningActive: boolean = false;
  @State private liveReasonFull: boolean = false;
  @State private liveReasonFollow: boolean = true;
  @State private reasonCollapseActive: boolean = false;
  @State private reasonCollapseScale: number = 1;

  private pendingAttempt: string = '';
  private pendingBody: string = '';
  private pendingReasoning: string = '';
  private pendingReasoningActive: boolean = false;
  private baselineDurableBody: string = '';
  private baselineDurableReasoning: string = '';
  private latestReasoning: string = '';
  private reasoningAutoCollapsed: boolean = false;
  private reasoningUserToggled: boolean = false;
  private reasonScroller: Scroller = new Scroller();
  private disposeWatch: (() => void) | undefined = undefined;
  private watching: boolean = false;
  private boundSession: string = '';
  private boundHost: string = '';
  private watchToken: number = 0;
  private graceTimer: number = -1;
  private graceToken: number = 0;
  private paceTimer: number = -1;
  private paceToken: number = 0;
  private paceFramesLeft: number = 0;
  private reasonCollapseToken: number = 0;

  aboutToAppear(): void {
    this.syncWatch();
  }

  aboutToDisappear(): void {
    this.stopWatch(true);
  }

  private onContextChanged(): void {
    this.syncWatch();
  }

  /** 正式行落盘后清掉流式局部状态，后续新一轮开始不会复现旧正文。 */
  private onDurableChanged(): void {
    if (this.visible && this.officialCoversLive()) {
      this.clearLiveNow();
    }
  }

  private syncWatch(): void {
    if (!this.visible || this.sessionId.length === 0) {
      if (this.watching || this.disposeWatch !== undefined || this.boundSession.length > 0 || this.boundHost.length > 0) {
        this.stopWatch(true);
      }
      return;
    }
    if (this.watching && this.boundSession === this.sessionId && this.boundHost === this.hostKey) {
      return;
    }
    this.stopWatch(true);
    this.startWatch();
  }

  private startWatch(): void {
    const token: number = ++this.watchToken;
    this.boundSession = this.sessionId;
    this.boundHost = this.hostKey;
    this.watching = true;
    this.disposeWatch = this.hub.watchLiveAssistant((view: LiveAssistantView | undefined): void => {
      if (token !== this.watchToken || !this.visible || this.boundSession !== this.sessionId) {
        return;
      }
      this.onLiveView(view);
    });
  }

  private stopWatch(clearState: boolean): void {
    this.watchToken++;
    this.watching = false;
    this.cancelReasonCollapse();
    const stop: (() => void) | undefined = this.disposeWatch;
    this.disposeWatch = undefined;
    this.boundSession = '';
    this.boundHost = '';
    this.pendingAttempt = '';
    this.pendingBody = '';
    this.pendingReasoning = '';
    this.pendingReasoningActive = false;
    this.baselineDurableBody = '';
    this.baselineDurableReasoning = '';
    this.latestReasoning = '';
    this.reasoningAutoCollapsed = false;
    this.reasoningUserToggled = false;
    this.clearGraceTimer();
    this.cancelPacing();
    if (clearState) {
      this.resetLiveState();
    }
    if (stop !== undefined) {
      try {
        stop();
      } catch (err) { /* Host 会话切换时旧订阅可能已失效 */ }
    }
  }

  private resetLiveState(): void {
    this.cancelReasonCollapse();
    if (this.liveAttempt.length > 0) { this.liveAttempt = ''; }
    if (this.liveBody.length > 0) { this.liveBody = ''; }
    if (this.liveReasoning.length > 0) { this.liveReasoning = ''; }
    if (this.liveReasonOpen) { this.liveReasonOpen = false; }
    this.hasReasoning = false;
    this.reasoningActive = false;
    this.liveReasonFull = false;
    this.liveReasonFollow = true;
  }

  /** 立即终止思考预览收起动画并复位；换会话、重试、落盘、隐藏和结束清理都走这里。 */
  private cancelReasonCollapse(): void {
    this.reasonCollapseToken++;
    if (this.reasonCollapseActive) {
      this.reasonCollapseActive = false;
    }
    if (this.reasonCollapseScale !== 1) {
      this.reasonCollapseScale = 1;
    }
  }

  /** 思考结束：正在显示的四行预览用原生动画缓出收起高度与透明度，正文不受影响。 */
  private collapseReasonPreview(): void {
    if (!this.liveReasonOpen) {
      return;
    }
    this.liveReasonOpen = false;
    this.liveReasonFull = false;
    this.liveReasonFollow = true;
    this.cancelReasonCollapse();
    if (this.liveReasoning.length === 0) {
      return;
    }
    this.reasonCollapseActive = true;
    this.reasonCollapseScale = 1;
    const token: number = ++this.reasonCollapseToken;
    const ui: UIContext = this.getUIContext();
    ui.animateTo({
      duration: REASON_COLLAPSE_MS,
      curve: Curve.EaseOut,
      onFinish: (): void => {
        this.finishReasonCollapse(token);
      }
    }, (): void => {
      this.reasonCollapseScale = 0;
    });
  }

  /** 动画收尾校验令牌，旧回调或已被取消的收起不得清理新状态。 */
  private finishReasonCollapse(token: number): void {
    if (token !== this.reasonCollapseToken || !this.reasonCollapseActive) {
      return;
    }
    this.reasonCollapseToken++;
    this.reasonCollapseActive = false;
    this.reasonCollapseScale = 1;
    if (!this.liveReasonOpen && this.liveReasoning.length > 0) {
      this.liveReasoning = '';
    }
  }

  /** 预览容器高度：正常为四行视口高度，收起动画期间随比例缩至零。 */
  private reasonPreviewHeight(): number {
    const base: number = this.reasoningViewportHeight();
    if (!this.reasonCollapseActive) {
      return base;
    }
    return base * this.reasonPreviewOpacity();
  }

  /** 预览容器透明度：收起动画期间与高度同步由 1 缓出到 0。 */
  private reasonPreviewOpacity(): number {
    if (!this.reasonCollapseActive) {
      return 1;
    }
    const scale: number = this.reasonCollapseScale;
    if (scale <= 0) {
      return 0;
    }
    if (scale >= 1) {
      return 1;
    }
    return scale;
  }

  private clearLiveNow(): void {
    this.clearGraceTimer();
    this.cancelPacing();
    this.pendingAttempt = '';
    this.pendingBody = '';
    this.pendingReasoning = '';
    this.pendingReasoningActive = false;
    this.latestReasoning = '';
    this.reasoningAutoCollapsed = false;
    this.reasoningUserToggled = false;
    this.resetLiveState();
  }

  private clearGraceTimer(): void {
    this.graceToken++;
    if (this.graceTimer >= 0) {
      clearTimeout(this.graceTimer);
      this.graceTimer = -1;
    }
  }

  private scheduleGraceClear(): void {
    this.clearGraceTimer();
    const token: number = this.graceToken;
    this.graceTimer = setTimeout((): void => {
      this.graceTimer = -1;
      if (token !== this.graceToken || !this.visible) {
        return;
      }
      this.clearLiveNow();
    }, LIVE_HANDOFF_GRACE_MS);
  }

  private onLiveView(view: LiveAssistantView | undefined): void {
    if (!this.visible) {
      return;
    }
    if (view === undefined) {
      // 结束、失败或取消：立即收敛已收到的完整正文并停掉逐帧链，不把收尾拖进宽限期。
      if (this.convergePacedBody()) {
        this.onGrow();
      }
      if (this.pendingAttempt.length === 0 || (this.pendingBody.length === 0 && this.pendingReasoning.length === 0)) {
        // 回到页面立即回放 undefined 时没有当前 attempt 的 pending，旧局部正文必须清掉而非继续展示。
        if (this.liveAttempt.length > 0 || this.liveBody.length > 0 || this.liveReasoning.length > 0
          || this.hasReasoning || this.liveReasonOpen || this.reasoningActive || this.liveReasonFull
          || this.reasonCollapseActive) {
          this.clearLiveNow();
        }
        return;
      }
      if (this.officialCoversLive(false)) {
        this.clearLiveNow();
        return;
      }
      // 收到结束事件：思考结束，正在显示的预览走原生收起动画，宽限期内保留完整思考入口。
      if (this.hasReasoning === true) {
        this.reasoningActive = false;
        this.reasoningAutoCollapsed = true;
        if (this.liveReasonOpen) {
          this.collapseReasonPreview();
        }
      }
      this.scheduleGraceClear();
      return;
    }
    if (view.sessionId !== this.sessionId) {
      return;
    }
    this.clearGraceTimer();
    const attemptChanged: boolean = view.attemptId !== this.pendingAttempt;
    if (attemptChanged) {
      this.cancelPacing();
      this.cancelReasonCollapse();
      this.pendingAttempt = view.attemptId;
      this.baselineDurableBody = this.durableBody;
      this.baselineDurableReasoning = this.durableReasoning;
      this.pendingBody = '';
      this.pendingReasoning = '';
      this.pendingReasoningActive = false;
      this.latestReasoning = '';
      this.reasoningAutoCollapsed = false;
      this.reasoningUserToggled = false;
      this.liveAttempt = view.attemptId;
      if (this.liveBody.length > 0) { this.liveBody = ''; }
      if (this.liveReasoning.length > 0) { this.liveReasoning = ''; }
      if (this.liveReasonOpen) { this.liveReasonOpen = false; }
      this.hasReasoning = false;
      this.reasoningActive = false;
      this.liveReasonFull = false;
      this.liveReasonFollow = true;
    }
    const body: string = view.body;
    const reasoning: string = view.reasoning;
    const reasoningPresence: boolean = reasoning.length > 0;
    const activeFlag: boolean | undefined = view.reasoningActive;
    const active: boolean = activeFlag !== undefined ? activeFlag === true : (reasoningPresence && body.length === 0);
    if (!attemptChanged && body === this.pendingBody && reasoning === this.pendingReasoning
      && active === this.pendingReasoningActive) {
      return;
    }
    const previousBodyLength: number = this.pendingBody.length;
    const priorTarget: string = this.pendingBody;
    const previousActive: boolean = this.pendingReasoningActive;
    const hadReasoning: boolean = this.hasReasoning;
    this.pendingBody = body;
    this.pendingReasoning = reasoning;
    this.pendingReasoningActive = active;
    this.latestReasoning = reasoning;
    if (this.officialCoversLive()) {
      this.cancelPacing();
      this.cancelReasonCollapse();
      if (this.liveBody.length > 0) { this.liveBody = ''; }
      if (this.liveReasoning.length > 0) { this.liveReasoning = ''; }
      if (this.liveReasonOpen) { this.liveReasonOpen = false; }
      this.hasReasoning = false;
      this.reasoningActive = false;
      this.liveReasonFull = false;
      this.liveReasonFollow = true;
      return;
    }
    let grew: boolean = false;
    let collapseAfterBody: boolean = false;
    if (this.liveBody !== body) {
      const bodyBegan: boolean = hadReasoning && reasoningPresence && previousBodyLength === 0
        && body.length > 0 && !this.reasoningAutoCollapsed;
      if (bodyBegan) {
        this.reasoningAutoCollapsed = true;
        collapseAfterBody = this.liveReasonOpen;
      }
      if (this.applyStreamBody(body, priorTarget, attemptChanged)) {
        grew = true;
      }
      // 正文先落节点再启动预览收起，两者互不绑定动画。
      if (collapseAfterBody) {
        this.collapseReasonPreview();
      }
    } else if (this.paceTimer >= 0) {
      this.cancelPacing();
    }
    if (this.hasReasoning !== reasoningPresence) {
      this.hasReasoning = reasoningPresence;
      if (reasoningPresence) { grew = true; }
    }
    let previewRequested: boolean = false;
    if (!reasoningPresence) {
      this.cancelReasonCollapse();
      if (this.liveReasonOpen) {
        this.liveReasonOpen = false;
        grew = true;
      }
      if (this.liveReasoning.length > 0) { this.liveReasoning = ''; }
      this.liveReasonFull = false;
      this.liveReasonFollow = true;
      this.reasoningActive = false;
      this.reasoningAutoCollapsed = false;
    } else {
      this.reasoningActive = active;
      if (!hadReasoning) {
        this.reasoningAutoCollapsed = false;
        this.reasoningUserToggled = false;
        if (active) {
          // 新思考默认展开，仅用有界尾部预览随流滚动，避免长思考逐帧全量重排。
          this.cancelReasonCollapse();
          this.liveReasonOpen = true;
          this.liveReasonFull = false;
          this.liveReasonFollow = true;
          this.liveReasoning = this.reasoningTailPreview(reasoning);
          previewRequested = true;
          grew = true;
        } else {
          this.cancelReasonCollapse();
          this.liveReasonOpen = false;
          this.liveReasonFull = false;
          this.liveReasonFollow = true;
          this.liveReasoning = '';
          this.reasoningAutoCollapsed = true;
        }
      } else {
        const activeChanged: boolean = active !== previousActive;
        if (activeChanged && active) {
          this.reasoningAutoCollapsed = false;
          this.cancelReasonCollapse();
          if (!this.liveReasonOpen && !this.reasoningUserToggled) {
            this.liveReasonOpen = true;
            this.liveReasonFull = false;
            this.liveReasonFollow = true;
            this.liveReasoning = this.reasoningTailPreview(reasoning);
            previewRequested = true;
            grew = true;
          }
        }
        if (activeChanged && !active && !this.reasoningAutoCollapsed) {
          this.reasoningAutoCollapsed = true;
          if (this.liveReasonOpen) {
            this.collapseReasonPreview();
            grew = true;
          }
        }
        if (this.liveReasonOpen) {
          if (this.liveReasonFull) {
            if (this.liveReasoning !== reasoning && (!active || this.liveReasonFollow)) {
              this.liveReasoning = reasoning;
              grew = true;
              if (active && this.liveReasonFollow) { previewRequested = true; }
            }
          } else if (active && this.liveReasonFollow) {
            const preview: string = this.reasoningTailPreview(reasoning);
            if (this.liveReasoning !== preview) {
              this.liveReasoning = preview;
              previewRequested = true;
              grew = true;
            }
          }
        }
      }
    }
    if (grew) {
      this.onGrow();
    }
    if (previewRequested && this.liveReasonOpen && !this.liveReasonFull && this.reasoningActive && this.liveReasonFollow) {
      this.scrollReasonToBottom();
    }
  }

  /** 仅截取尾部最多 limit 个非空白字符，避免每个 chunk 复制或正则全量比对长正文。 */
  private compactTail(text: string, limit: number): string {
    let out: string = '';
    let i: number = text.length - 1;
    let scanned: number = 0;
    const maxScan: number = limit * 4 + 32;
    while (i >= 0 && out.length < limit && scanned < maxScan) {
      const code: number = text.charCodeAt(i);
      if (code !== 32 && code !== 9 && code !== 10 && code !== 13) {
        out = text.charAt(i) + out;
      }
      i--;
      scanned++;
    }
    return out;
  }

  private durableEndsWith(durable: string, target: string): boolean {
    if (target.length === 0 || durable.length === 0) {
      return false;
    }
    if (durable.length >= target.length && durable.endsWith(target)) {
      return true;
    }
    // 多段正文可能由官方以空行或空白拼接：只比较有界尾部非空白特征，避免全量拷贝与正则。
    const tailLength: number = target.length > 96 ? 96 : target.length;
    const targetTail: string = this.compactTail(target, tailLength);
    if (targetTail.length === 0) {
      return false;
    }
    if (target.length > 96 && targetTail.length < 8) {
      return false;
    }
    return this.compactTail(durable, tailLength + 24).endsWith(targetTail);
  }

  private officialCoversLive(requireFresh: boolean = true): boolean {
    if (requireFresh && this.durableBody === this.baselineDurableBody
      && this.durableReasoning === this.baselineDurableReasoning) {
      // 与尝试开始前的旧正式行完全相同（如 repeated identical reply）：不能吞掉当前 attempt 的流式内容。
      return false;
    }
    if (this.pendingBody.length > 0) {
      if (this.durableBody.length === 0) {
        return false;
      }
      return this.durableEndsWith(this.durableBody, this.pendingBody);
    }
    if (this.pendingReasoning.length > 0) {
      if (this.durableReasoning.length === 0) {
        return false;
      }
      return this.durableEndsWith(this.durableReasoning, this.pendingReasoning);
    }
    return false;
  }

  private showsLive(): boolean {
    if (!this.visible) {
      return false;
    }
    if (this.liveBody.length === 0 && !this.hasReasoning) {
      return false;
    }
    return !this.officialCoversLive();
  }

  private reasoningFontSize(): number {
    const size: number = this.bodySize - 3;
    return size < 11 ? 11 : size;
  }

  private reasoningLineHeight(): number {
    return this.reasoningFontSize() + 6;
  }

  /** 固定 4 行思考预览高度，随正文字号派生出的行高变化。 */
  private reasoningViewportHeight(): number {
    return this.reasoningLineHeight() * REASON_VIEWPORT_LINES + 6;
  }

  /** 有界尾部预览：从尾部反向扫描，限制字符与行数预算。 */
  private reasoningTailPreview(text: string): string {
    if (text.length === 0) {
      return text;
    }
    let start: number = text.length;
    let scanned: number = 0;
    let lines: number = 1;
    while (start > 0 && scanned < REASON_TAIL_MAX_CHARS) {
      const code: number = text.charCodeAt(start - 1);
      if (code === 10 && lines >= REASON_TAIL_MAX_LINES) {
        break;
      }
      start--;
      scanned++;
      if (code === 10) {
        lines++;
      }
    }
    if (start <= 0) {
      return text;
    }
    const firstCode: number = text.charCodeAt(start);
    if (firstCode >= 56320 && firstCode <= 57343) {
      start--;
    }
    return text.substring(start);
  }

  private reasoningAtBottom(): boolean {
    try {
      return this.reasonScroller.isAtEnd();
    } catch (err) {
      return true;
    }
  }

  private scrollReasonToBottom(): void {
    try {
      this.reasonScroller.scrollEdge(Edge.Bottom);
    } catch (err) { /* 尚未完成布局或在无滚动容器的测试环境 */ }
  }

  /** 仅内部滚动跟随；用户手动滚离底部时停止更新，滚回底部后恢复。 */
  private onReasoningScroll(): void {
    if (!this.liveReasonOpen) {
      return;
    }
    const atBottom: boolean = this.reasoningAtBottom();
    if (this.liveReasonFollow === atBottom) {
      return;
    }
    this.liveReasonFollow = atBottom;
    if (!atBottom || !this.reasoningActive) {
      return;
    }
    if (this.liveReasonFull) {
      if (this.liveReasoning !== this.latestReasoning) {
        this.liveReasoning = this.latestReasoning;
      }
    } else {
      const preview: string = this.reasoningTailPreview(this.latestReasoning);
      if (this.liveReasoning !== preview) {
        this.liveReasoning = preview;
      }
    }
    this.scrollReasonToBottom();
  }

  /** 内容高度变化后保持末行可见；只在内部滚动，不驱动父列表。 */
  private onReasoningAreaChanged(): void {
    if (!this.liveReasonOpen || !this.reasoningActive || !this.liveReasonFollow) {
      return;
    }
    this.scrollReasonToBottom();
  }

  private toggleReasoning(): void {
    if (!this.reasoningActive) {
      // 思考已结束（正文输出中或宽限期已落盘历史）：交外层沉浸光感浮窗展示完整思考，不原地展开。
      const full: string = this.latestReasoning;
      if (full.length > 0) {
        this.onOpenReasoning(full, this.sessionId, this.hostKey);
      }
      return;
    }
    const next: boolean = !this.liveReasonOpen;
    this.reasoningUserToggled = true;
    this.cancelReasonCollapse();
    this.liveReasonOpen = next;
    this.liveReasonFull = next;
    this.liveReasoning = next ? this.latestReasoning : '';
    if (!next) {
      this.liveReasonFollow = true;
    } else if (this.reasoningActive) {
      this.liveReasonFollow = true;
      this.scrollReasonToBottom();
    } else {
      this.liveReasonFollow = false;
    }
    this.onGrow();
  }

  /** 取消唯一逐帧渐进链，任何结束、落盘、换会话、取消或切后台路径都立即调用。 */
  private cancelPacing(): void {
    this.paceToken++;
    if (this.paceTimer >= 0) {
      clearTimeout(this.paceTimer);
      this.paceTimer = -1;
    }
    this.paceFramesLeft = 0;
  }

  /** 立即对齐到已收到的完整正文，返回可见内容是否增长。 */
  private convergePacedBody(): boolean {
    this.cancelPacing();
    const target: string = this.pendingBody;
    if (this.liveBody === target) {
      return false;
    }
    const grew: boolean = target.length > this.liveBody.length && target.length > 0;
    this.liveBody = target;
    return grew;
  }

  /**
   * 实时正文更新分派：首块、恢复历史、长回填、非前缀替换立即对齐；
   * 仅较大的前缀增量进入单条有界逐帧链，首步立即显示。
   */
  private applyStreamBody(nextBody: string, priorTarget: string, attemptChanged: boolean): boolean {
    if (this.liveBody === nextBody) {
      this.cancelPacing();
      return false;
    }
    const appended: boolean = priorTarget.length > 0 && nextBody.length >= priorTarget.length
      && nextBody.startsWith(priorTarget);
    const addedChars: number = appended ? nextBody.length - priorTarget.length : 0;
    const visiblePrefix: boolean = nextBody.startsWith(this.liveBody);
    if (attemptChanged || this.liveBody.length === 0 || !visiblePrefix || !appended
      || addedChars > STREAM_PACE_LONG_BACKFILL) {
      this.cancelPacing();
      this.liveBody = nextBody;
      return nextBody.length > 0;
    }
    const remaining: number = nextBody.length - this.liveBody.length;
    if (remaining <= STREAM_PACE_IMMEDIATE_CHARS) {
      this.cancelPacing();
      this.liveBody = nextBody;
      return nextBody.length > 0;
    }
    if (this.paceTimer >= 0) {
      if (nextBody !== priorTarget) {
        this.paceFramesLeft = STREAM_PACE_MAX_FRAMES;
      }
      return false;
    }
    this.paceFramesLeft = STREAM_PACE_MAX_FRAMES;
    return this.advancePaceFrame();
  }

  /** 推进一帧安全前缀；每批最多 4 帧预算，帧预算耗尽前必与目标收敛。 */
  private advancePaceFrame(): boolean {
    const target: string = this.pendingBody;
    const current: string = this.liveBody;
    if (target.length === 0 || !target.startsWith(current)) {
      this.cancelPacing();
      const changed: boolean = current !== target && target.length > 0;
      this.liveBody = target;
      return changed;
    }
    const remaining: number = target.length - current.length;
    if (remaining <= 0) {
      this.cancelPacing();
      return false;
    }
    let frames: number = this.paceFramesLeft;
    if (frames < 1) {
      frames = 1;
    }
    if (remaining <= STREAM_PACE_IMMEDIATE_CHARS || frames <= 1) {
      this.cancelPacing();
      this.liveBody = target;
      return target.length > 0;
    }
    let stepRaw: number = Math.ceil(remaining / frames);
    if (stepRaw < 1) {
      stepRaw = 1;
    }
    const cut: number = this.safeStreamCut(target, current.length, current.length + stepRaw);
    if (cut <= current.length) {
      this.paceFramesLeft = frames - 1;
      if (this.paceFramesLeft <= 0) {
        this.cancelPacing();
        this.liveBody = target;
        return target.length > 0;
      }
      this.schedulePaceTimer();
      return false;
    }
    if (cut >= target.length) {
      this.cancelPacing();
      this.liveBody = target;
      return true;
    }
    this.liveBody = target.substring(0, cut);
    this.paceFramesLeft = frames - 1;
    if (this.paceFramesLeft <= 0) {
      this.cancelPacing();
      this.liveBody = target;
      return true;
    }
    this.schedulePaceTimer();
    return true;
  }

  /** 只维护一条 setTimeout 逐帧链；新批次沿用同一条链，不叠加定时器。 */
  private schedulePaceTimer(): void {
    if (this.paceTimer >= 0) {
      return;
    }
    const token: number = ++this.paceToken;
    this.paceTimer = setTimeout((): void => {
      this.paceTimer = -1;
      if (token !== this.paceToken || !this.visible) {
        return;
      }
      if (this.advancePaceFrame()) {
        this.onGrow();
      }
    }, STREAM_PACE_FRAME_MS);
  }

  /** 安全切点：整簇 emoji/代理对不拆，未完成的 markdown 标记与围栏不截断。 */
  private safeStreamCut(text: string, floor: number, desired: number): number {
    const total: number = text.length;
    if (floor >= total) {
      return total;
    }
    let cut: number = desired;
    if (cut <= floor) {
      cut = floor + 1;
    }
    if (cut >= total) {
      return total;
    }
    for (let guard: number = 0; guard < 10; guard++) {
      if (cut >= total) {
        return total;
      }
      while (cut < total && !this.isGraphemeCut(text, cut)) {
        cut++;
      }
      if (cut >= total) {
        return total;
      }
      const runEnd: number = this.snapMarkerRun(text, cut);
      if (runEnd !== cut) {
        cut = runEnd;
        continue;
      }
      const prevCode: number = text.charCodeAt(cut - 1);
      const nextCode: number = text.charCodeAt(cut);
      if (prevCode === 33 && nextCode === 91) {
        cut++;
        continue;
      }
      if (prevCode === 92 && this.isEscapingBackslash(text, cut - 1)) {
        cut++;
        continue;
      }
      const fenceCut: number = this.fenceLineCut(text, cut, floor);
      if (fenceCut !== cut) {
        if (fenceCut <= floor) {
          return floor;
        }
        cut = fenceCut;
        continue;
      }
      const inlineCut: number = this.inlineConstructCut(text, cut, floor);
      if (inlineCut === cut) {
        return cut;
      }
      if (inlineCut <= floor) {
        return floor;
      }
      cut = inlineCut;
    }
    while (cut < total && !this.isGraphemeCut(text, cut)) {
      cut++;
    }
    return cut <= floor ? floor : cut;
  }

  private isGraphemeCut(text: string, cut: number): boolean {
    if (cut <= 0 || cut >= text.length) {
      return true;
    }
    const before: number = text.charCodeAt(cut - 1);
    const after: number = text.charCodeAt(cut);
    if (before === 13 && after === 10) {
      return false;
    }
    if (before >= 0xD800 && before <= 0xDBFF && after >= 0xDC00 && after <= 0xDFFF) {
      return false;
    }
    let afterFull: number = after;
    if (after >= 0xD800 && after <= 0xDBFF && cut + 1 < text.length) {
      const low: number = text.charCodeAt(cut + 1);
      if (low >= 0xDC00 && low <= 0xDFFF) {
        afterFull = (after - 0xD800) * 0x400 + (low - 0xDC00) + 0x10000;
      }
    }
    if (this.isEmojiExtend(afterFull) || after === 0x200D) {
      return false;
    }
    if (before === 0x200D) {
      return false;
    }
    if (this.isRegionalLow(before) && this.isRegionalHigh(after)) {
      let count: number = 0;
      let i: number = cut - 2;
      while (i >= 0 && this.isRegionalHigh(text.charCodeAt(i)) && i + 1 < text.length
        && this.isRegionalLow(text.charCodeAt(i + 1))) {
        count++;
        i -= 2;
      }
      if ((count & 1) === 1) {
        return false;
      }
    }
    return true;
  }

  private isEmojiExtend(code: number): boolean {
    if (code >= 0xFE00 && code <= 0xFE0F) {
      return true;
    }
    if (code >= 0x1F3FB && code <= 0x1F3FF) {
      return true;
    }
    if (code >= 0xE0020 && code <= 0xE007F) {
      return true;
    }
    if (code === 0x20E3) {
      return true;
    }
    return code >= 0x0300 && code <= 0x036F;
  }

  private isRegionalHigh(code: number): boolean {
    return code === 0xD83C;
  }

  private isRegionalLow(code: number): boolean {
    return code >= 0xDDE6 && code <= 0xDDFF;
  }

  private snapMarkerRun(text: string, cut: number): number {
    if (cut <= 0 || cut >= text.length) {
      return cut;
    }
    const prev: number = text.charCodeAt(cut - 1);
    const next: number = text.charCodeAt(cut);
    if (prev !== next) {
      return cut;
    }
    if (prev !== 42 && prev !== 95 && prev !== 126 && prev !== 96) {
      return cut;
    }
    let end: number = cut;
    while (end < text.length && text.charCodeAt(end) === prev) {
      end++;
    }
    return end;
  }

  private isEscapingBackslash(text: string, index: number): boolean {
    let count: number = 0;
    let i: number = index;
    while (i >= 0 && text.charCodeAt(i) === 92) {
      count++;
      i--;
    }
    return (count & 1) === 1;
  }

  /** 围栏行（三个以上反引号或波浪号）未到换行前整行等待，避免半个围栏被当成行内代码。 */
  private fenceLineCut(text: string, cut: number, floor: number): number {
    if (cut <= 0 || cut >= text.length) {
      return cut;
    }
    let lineStart: number = cut;
    while (lineStart > 0 && text.charCodeAt(lineStart - 1) !== 10) {
      lineStart--;
    }
    if (lineStart === cut) {
      return cut;
    }
    let j: number = lineStart;
    let spaces: number = 0;
    while (j < cut && spaces <= 3 && (text.charCodeAt(j) === 32 || text.charCodeAt(j) === 9)) {
      j++;
      spaces++;
    }
    if (j >= cut || spaces > 3) {
      return cut;
    }
    const ch: number = text.charCodeAt(j);
    if (ch !== 96 && ch !== 126) {
      return cut;
    }
    let r: number = j;
    while (r < cut && text.charCodeAt(r) === ch) {
      r++;
    }
    if (r - j < 3) {
      return cut;
    }
    const nl: number = text.indexOf('\n', lineStart);
    if (nl >= 0) {
      return nl + 1;
    }
    return lineStart > floor ? lineStart : floor;
  }

  /**
   * 检查切点是否落在未闭合行内代码、粗体/删除线、链接或裸方括号中：
   * 目标已有闭合则整段推进到闭合之后，否则退到开标记前等待，避免半截 markdown。
   */
  private inlineConstructCut(text: string, cut: number, floor: number): number {
    const total: number = text.length;
    let i: number = 0;
    let fenceChar: number = 0;
    let fenceLen: number = 0;
    let tickLen: number = 0;
    let tickStart: number = -1;
    let starStart: number = -1;
    let starLen: number = 0;
    let underStart: number = -1;
    let underLen: number = 0;
    let tildeStart: number = -1;
    let tildeLen: number = 0;
    let bracketStart: number = -1;
    let linkStart: number = -1;
    let atLineStart: boolean = true;
    while (i < cut && i < total) {
      if (atLineStart) {
        let j: number = i;
        let spaces: number = 0;
        while (j < total && spaces < 4 && text.charCodeAt(j) === 32) {
          j++;
          spaces++;
        }
        const fc: number = j < total ? text.charCodeAt(j) : 0;
        if (spaces <= 3 && (fc === 96 || fc === 126)) {
          let r: number = j;
          while (r < total && text.charCodeAt(r) === fc) {
            r++;
          }
          if (r - j >= 3) {
            if (fenceChar === 0) {
              fenceChar = fc;
              fenceLen = r - j;
            } else if (fenceChar === fc && r - j >= fenceLen) {
              fenceChar = 0;
              fenceLen = 0;
            }
            const nl: number = text.indexOf('\n', j);
            i = nl < 0 ? total : nl + 1;
            atLineStart = true;
            continue;
          }
        }
      }
      if (fenceChar !== 0) {
        const nl2: number = text.indexOf('\n', i);
        i = nl2 < 0 ? total : nl2 + 1;
        atLineStart = true;
        continue;
      }
      const cc: number = text.charCodeAt(i);
      if (cc === 10) {
        i++;
        atLineStart = true;
        continue;
      }
      atLineStart = false;
      if (cc === 92) {
        i += 2;
        continue;
      }
      if (cc === 96) {
        let r: number = i;
        while (r < total && text.charCodeAt(r) === 96) {
          r++;
        }
        const run: number = r - i;
        if (tickLen === 0) {
          tickLen = run;
          tickStart = i;
        } else if (run === tickLen) {
          tickLen = 0;
          tickStart = -1;
        }
        i = r;
        continue;
      }
      if (tickLen !== 0) {
        i++;
        continue;
      }
      if (cc === 42 || cc === 95 || cc === 126) {
        let r: number = i;
        while (r < total && text.charCodeAt(r) === cc) {
          r++;
        }
        const run: number = r - i;
        if (run >= 2) {
          if (cc === 42) {
            if (starStart < 0) {
              starStart = i;
              starLen = run;
            } else {
              starStart = -1;
              starLen = 0;
            }
          } else if (cc === 95) {
            if (underStart < 0) {
              underStart = i;
              underLen = run;
            } else {
              underStart = -1;
              underLen = 0;
            }
          } else {
            if (tildeStart < 0) {
              tildeStart = i;
              tildeLen = run;
            } else {
              tildeStart = -1;
              tildeLen = 0;
            }
          }
        }
        i = r;
        continue;
      }
      if (cc === 91) {
        bracketStart = i;
        i++;
        continue;
      }
      if (cc === 93) {
        if (bracketStart >= 0) {
          const open: number = bracketStart;
          bracketStart = -1;
          if (i + 1 < total && text.charCodeAt(i + 1) === 40) {
            let depth: number = 1;
            let k: number = i + 2;
            while (k < cut && k < total && depth > 0) {
              const kc: number = text.charCodeAt(k);
              if (kc === 92) {
                k += 2;
                continue;
              }
              if (kc === 40) {
                depth++;
              } else if (kc === 41) {
                depth--;
              }
              k++;
            }
            if (depth > 0) {
              linkStart = open;
              i = cut;
              break;
            }
            i = k;
            continue;
          }
        }
        i++;
        continue;
      }
      i++;
    }
    if (linkStart >= 0) {
      let depthOut: number = 1;
      let k: number = cut;
      if (k < total && text.charCodeAt(k) === 40) {
        k++;
      }
      while (k < total && depthOut > 0) {
        const kc: number = text.charCodeAt(k);
        if (kc === 92) {
          k += 2;
          continue;
        }
        if (kc === 40) {
          depthOut++;
        } else if (kc === 41) {
          depthOut--;
        }
        k++;
      }
      if (depthOut === 0) {
        return k;
      }
      return linkStart > floor ? linkStart : floor;
    }
    if (bracketStart >= 0) {
      let close: number = this.findCloseBracket(text, cut);
      if (close >= 0) {
        if (close + 1 < total && text.charCodeAt(close + 1) === 40) {
          let depthOut2: number = 1;
          let k2: number = close + 2;
          while (k2 < total && depthOut2 > 0) {
            const kc2: number = text.charCodeAt(k2);
            if (kc2 === 92) {
              k2 += 2;
              continue;
            }
            if (kc2 === 40) {
              depthOut2++;
            } else if (kc2 === 41) {
              depthOut2--;
            }
            k2++;
          }
          if (depthOut2 === 0) {
            return k2;
          }
          return bracketStart > floor ? bracketStart : floor;
        }
        return close + 1;
      }
      return bracketStart > floor ? bracketStart : floor;
    }
    if (tickLen > 0) {
      const closeTick: number = this.findDelimiterClose(text, cut, 96, tickLen);
      if (closeTick >= 0) {
        return closeTick;
      }
      return tickStart > floor ? tickStart : floor;
    }
    if (starStart >= 0) {
      const closeStar: number = this.findDelimiterClose(text, cut, 42, starLen);
      if (closeStar >= 0) {
        return closeStar;
      }
      return starStart > floor ? starStart : floor;
    }
    if (underStart >= 0) {
      const closeUnder: number = this.findDelimiterClose(text, cut, 95, underLen);
      if (closeUnder >= 0) {
        return closeUnder;
      }
      return underStart > floor ? underStart : floor;
    }
    if (tildeStart >= 0) {
      const closeTilde: number = this.findDelimiterClose(text, cut, 126, tildeLen);
      if (closeTilde >= 0) {
        return closeTilde;
      }
      return tildeStart > floor ? tildeStart : floor;
    }
    return cut;
  }

  private findCloseBracket(text: string, start: number): number {
    let i: number = start;
    while (i < text.length) {
      const c: number = text.charCodeAt(i);
      if (c === 92) {
        i += 2;
        continue;
      }
      if (c === 93) {
        return i;
      }
      i++;
    }
    return -1;
  }

  private findDelimiterClose(text: string, start: number, ch: number, runLen: number): number {
    let i: number = start;
    while (i < text.length) {
      const c: number = text.charCodeAt(i);
      if (c === 92) {
        i += 2;
        continue;
      }
      if (c === ch) {
        let r: number = i;
        while (r < text.length && text.charCodeAt(r) === ch) {
          r++;
        }
        if (r - i >= runLen) {
          return r;
        }
        i = r;
        continue;
      }
      i++;
    }
    return -1;
  }

  build() {
    Column() {
      if (this.showsLive()) {
        Column({ space: 6 }) {
          if (this.hasReasoning) {
            Column() {
              Row({ space: 6 }) {
                Text(this.reasoningActive ? $r('app.string.chat_thinking') : $r('app.string.chat_thought'))
                  .fontSize(14)
                  .fontColor(Light.TEXT_SECONDARY)
                SymbolGlyph($r('sys.symbol.chevron_right'))
                  .fontSize(11)
                  .fontColor([Light.TEXT_SECONDARY])
                  .rotate({ angle: this.liveReasonOpen ? 90 : (this.reasonCollapseActive ? 90 * this.reasonPreviewOpacity() : 0) })
              }
              .constraintSize({ minHeight: 38, minWidth: 94 })
              .accessibilityGroup(true)
              .id('mobile-reasoning-live')
              .accessibilityDescription(this.liveReasonOpen ? $r('app.string.chat_collapse') : $r('app.string.chat_expand'))
              .onClick((): void => { this.toggleReasoning(); })
              if (this.liveReasonOpen || this.reasonCollapseActive) {
                Column() {
                  Scroll(this.reasonScroller) {
                    Text(this.liveReasoning)
                      .fontFamily(this.bodyFamily)
                      .fontSize(this.reasoningFontSize())
                      .lineHeight(this.reasoningLineHeight())
                      .fontColor(Light.TEXT_SECONDARY)
                      .copyOption(CopyOptions.LocalDevice)
                      .width('100%')
                      .constraintSize({ minHeight: this.reasoningViewportHeight() })
                      .padding({ top: 3, bottom: 3 })
                      .onAreaChange((_oldArea: Area, _newArea: Area): void => {
                        this.onReasoningAreaChanged();
                      })
                  }
                  .width('100%')
                  .constraintSize({ maxHeight: this.reasoningViewportHeight() })
                  .align(Alignment.TopStart)
                  .scrollable(ScrollDirection.Vertical)
                  .scrollBar(BarState.Off)
                  .edgeEffect(EdgeEffect.None)
                  .nestedScroll({
                    scrollForward: NestedScrollMode.SELF_FIRST,
                    scrollBackward: NestedScrollMode.SELF_FIRST
                  })
                  .onScroll((_xOffset: number, _yOffset: number): void => {
                    this.onReasoningScroll();
                  })
                  .border({ width: { left: 2 }, color: Light.DIVIDER })
                  .padding({ left: 12 })
                }
                .width('100%')
                .id('mobile-reasoning-collapse')
                .height(this.reasonPreviewHeight())
                .margin({ top: 4 * this.reasonPreviewOpacity() })
                .opacity(this.reasonPreviewOpacity())
                .clip(true)
              }
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start)
          }
          if (this.liveBody.length > 0) {
            MarkdownView({
              text: this.liveBody,
              workspace: this.workspace,
              streaming: true,
              textColor: Light.TEXT,
              secondaryColor: Light.TEXT_SECONDARY,
              accentColor: Light.ACCENT,
              codeBackground: Light.SURFACE_ALT,
              dividerColor: Light.DIVIDER,
              bodyFamily: this.bodyFamily,
              codeFamily: this.codeFamily,
              bodySize: this.bodySize,
              codeSize: this.codeSize
            })
              .id('reply-content-live-preview')
            Row({ space: 7 }) {
              LoadingProgress()
                .width(15)
                .height(15)
                .color(Light.TEXT_SECONDARY)
              Text($r('app.string.chat_writing'))
                .fontSize(12)
                .fontColor(Light.TEXT_SECONDARY)
            }
          }
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
        .padding({ left: 4, right: 4 })
      } else if (this.visible && this.waiting) {
        Row({ space: 7 }) {
          LoadingProgress().width(15).height(15).color(Light.TEXT_SECONDARY)
          Text($r('app.string.chat_waiting_response'))
            .fontSize(13)
            .fontColor(Light.TEXT_SECONDARY)
        }
        .padding({ left: 4, right: 4, top: 3, bottom: 3 })
        .id('mobile-chat-waiting-response')
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }
}