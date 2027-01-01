/** 历史计划只在选中该标签时读取，返回列表保留位置。 */
import { curves } from '@kit.ArkUI';
import { SessionHub, formatDate, formatClock } from 'appstate';
import type { SessionPlanEntry, SessionPlanPage, TrajectoryItem } from 'appstate';
import { actionButtonMaterial, immersiveMaterialSupported, localized } from 'platform';
import { Light, accentTint } from './MobileTheme';
import { MobilePlanPreview } from './MobilePlanPreview';
import { MobileSheetActions } from './MobileSheetActions';
import { maskedDisplay } from './MobileSecretDisplay';

const PLAN_EMPTY_SKIP_LIMIT: number = 3;

@Component
export struct MobilePlanHistory {
  @Prop @Watch('reset') owner: string = '';
  @Prop @Watch('reset') active: boolean = false;
  @Link @Watch('syncHeight') page: string;
  @Link planHeight: number;
  @Link planTitle: string;
  @Prop @Watch('syncHeight') historyOnly: boolean = false;
  @Prop bodyFamily: string = '';
  @Prop codeFamily: string = 'monospace';
  @Prop bodySize: number = 15;
  @Prop codeSize: number = 13;

  @State private plans: SessionPlanEntry[] = [];
  @State private hasMore: boolean = true;
  @State private loading: boolean = false;
  @State private failed: boolean = false;
  @State private skipped: boolean = false;
  @State private selected: SessionPlanEntry | undefined = undefined;
  private hub: SessionHub = SessionHub.shared();
  private mounted: boolean = false;
  private ticket: number = 0;
  private documentHeight: number = 0;
  private finding: boolean = false;
  @State private previewId: number = 0;

  private syncHeight(): void {
    if (!this.mounted || !this.active) { return; }
    if (this.page === 'planDocument') {
      this.planHeight = this.finding ? 0 : 90 + Math.max(64, this.documentHeight);
    } else if (this.historyOnly) {
      // 独立历史页没有搜索标签行，只保留上下内边距，少量计划按实际行数收紧。
      const rows: number = this.plans.length;
      this.planHeight = 22 + (rows > 0 ? rows * 71 : 88) + (this.hasMore ? 68 : 0) +
        (this.skipped && rows > 0 ? 30 : 0);
    } else {
      // 标签行、间距和底部安全留白，短列表随内容收紧。
      this.planHeight = 68 + Math.max(88, this.plans.length * 71) + (this.hasMore ? 68 : 0) +
        (this.skipped && this.plans.length > 0 ? 30 : 0);
    }
  }
  private host: number = -1;
  private sessionId: string = '';
  private throughSeq: number = -1;
  private beforeSeq: number = -1;
  private seen: Set<string> = new Set<string>();
  planStatus: (item: TrajectoryItem) => string = (_item: TrajectoryItem): string => '';
  private outcomes: Map<string, string> = new Map<string, string>();

  aboutToAppear(): void {
    this.mounted = true;
    this.reset();
  }

  aboutToDisappear(): void {
    this.mounted = false;
    this.ticket++;
  }

  private reset(): void {
    this.ticket++;
    this.plans = [];
    this.seen.clear();
    this.outcomes.clear();
    this.selected = undefined;
    this.failed = false;
    this.loading = false;
    this.hasMore = true;
    this.throughSeq = -1;
    this.beforeSeq = -1;
    this.host = this.hub.terminalHostRevision();
    this.sessionId = this.hub.snapshot().selectedSessionId;
    if (this.mounted && this.active) { this.loadMore(); }
  }

  private current(token: number): boolean {
    return this.mounted && this.active && token === this.ticket && this.host === this.hub.terminalHostRevision() &&
      this.sessionId === this.hub.snapshot().selectedSessionId;
  }

  // 每次最多读三页。没有新计划时保留继续向前查找的入口。
  private async loadMore(): Promise<void> {
    if (this.loading || !this.hasMore || !this.current(this.ticket)) { return; }
    this.loading = true;
    this.failed = false;
    this.skipped = false;
    const token: number = ++this.ticket;
    try {
      for (let i = 0; i < PLAN_EMPTY_SKIP_LIMIT && this.hasMore; i++) {
        const page: SessionPlanPage | undefined = await this.hub.readPlanPage(this.sessionId, this.host,
          this.throughSeq, this.beforeSeq);
        if (!this.current(token)) { return; }
        if (!page) { this.failed = true; return; }
        this.throughSeq = page.throughSeq;
        this.beforeSeq = page.beforeSeq;
        this.hasMore = page.hasMore;
        const added: SessionPlanEntry[] = [];
        for (const entry of page.plans) {
          if (!this.seen.has(entry.callId)) {
            this.seen.add(entry.callId);
            added.push(entry);
          }
        }
        if (added.length > 0) {
          this.matchOutcomes(added);
          this.plans = this.plans.concat(added);
          return;
        }
      }
      this.skipped = this.hasMore;
    } catch {
      if (this.current(token)) { this.failed = true; }
    } finally {
      if (this.current(token)) { this.loading = false; this.syncHeight(); }
    }
  }

  private openPlan(plan: SessionPlanEntry): void {
    if (!this.current(this.ticket) || this.page || !this.seen.has(plan.callId)) { return; }
    this.finding = false;
    this.documentHeight = Math.min(620, Math.ceil(plan.markdown.length / 24) * 24);
    this.previewId++;
    this.selected = plan;
    this.planTitle = plan.title;
    this.page = 'planDocument';
  }

  // Prefer the live trajectory when it contains the exact same submission.
  private matchOutcomes(plans: SessionPlanEntry[]): void {
    const byCall = new Map<string, SessionPlanEntry>();
    for (const plan of plans) { byCall.set(plan.callId, plan); }
    for (const item of this.hub.snapshot().trajectory) {
      if (item.toolName !== 'exit_plan_mode' || !item.callId || item.internal) { continue; }
      const plan = byCall.get(item.callId);
      if (plan && plan.title === item.submittedPlanTitle && plan.markdown === item.submittedPlanMarkdown) {
        this.outcomes.set(plan.callId, this.planStatus(item));
      }
    }
  }

  private dateLabel(plan: SessionPlanEntry): string {
    let status = this.outcomes.get(plan.callId);
    if (!status && plan.review) {
      if (plan.review === 'approved') { status = localized(getContext(this), $r('app.string.mobile_plan_approved')); }
      if (plan.review === 'revision') { status = localized(getContext(this), $r('app.string.mobile_revision_requested')); }
      if (plan.review === 'discussed') { status = localized(getContext(this), $r('app.string.mobile_plan_discussed')); }
    }
    const date = formatDate(plan.time) + '  ' + formatClock(plan.time);
    return status ? status + '  ·  ' + date : date;
  }

  @Builder
  PlanRow(plan: SessionPlanEntry) {
    Row({ space: 10 }) {
      Column({ space: 3 }) {
        Text(maskedDisplay(plan.title))
          .fontSize(15)
          .fontWeight(FontWeight.Medium)
          .fontColor(Light.TEXT)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .width('100%')
        Text(this.dateLabel(plan))
          .fontSize(12)
          .fontColor(Light.TEXT_SECONDARY)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .width('100%')
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start)
      SymbolGlyph($r('sys.symbol.chevron_right'))
        .fontSize(12)
        .fontColor([Light.TEXT_TERTIARY])
    }
    .width('100%')
    .constraintSize({ minHeight: 54 })
    .padding({ left: 14, right: 12, top: 10, bottom: 10 })
    .borderRadius(16)
    .backgroundColor(Light.SURFACE_ALT)
    .border({ width: 0.5, color: Light.TILE_BORDER })
    .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
    .accessibilityGroup(true)
    .accessibilityText($r('app.string.mobile_plan_history_row_aria',
      maskedDisplay(plan.title), this.dateLabel(plan)))
    .onClick((): void => { this.openPlan(plan); })
  }

  @Builder
  ListPage() {
    if (this.plans.length) {
      List({ space: 8 }) {
        ForEach(this.plans, (plan: SessionPlanEntry) => {
          ListItem() { this.PlanRow(plan) }
        }, (plan: SessionPlanEntry): string => plan.callId)
      }.width('100%').layoutWeight(1).scrollBar(BarState.Auto)
    } else {
      Column() {
        if (!this.loading) {
          Text(this.failed ? $r('app.string.mobile_plan_history_failed') : this.hasMore ?
            $r('app.string.mobile_plan_history_older') : $r('app.string.mobile_plan_history_empty'))
            .fontSize(14).fontColor(Light.TEXT_SECONDARY)
        }
      }.width('100%').layoutWeight(1).justifyContent(FlexAlign.Center)
    }
    if (this.loading) {
      LoadingProgress().width(28).height(28).color(Light.ACCENT).margin(12)
    } else if (this.hasMore) {
      if (this.skipped && this.plans.length > 0) {
        Text($r('app.string.mobile_plan_history_older'))
          .fontSize(13).fontColor(Light.TEXT_SECONDARY).margin({ top: 8 })
      }
      MobileSheetActions({ actionHeight: 44 }) {
        Button(this.failed ? $r('app.string.mobile_plan_history_retry') : $r('app.string.mobile_plan_history_load_more'))
          .height(44).width('100%').fontSize(15).fontColor(Color.White)
          .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.ACCENT)
          .systemMaterial(actionButtonMaterial(accentTint()))
          .onClick((): void => { this.loadMore(); })
      }
    }
  }

  build() {
    Stack({ alignContent: Alignment.TopStart }) {
      Column() {
        this.ListPage()
      }
      .width('100%')
      .height('100%')
      .translate({ x: this.page === 'planDocument' ? '-28%' : '0%' })
      .scale({ x: this.page === 'planDocument' ? 0.96 : 1, y: this.page === 'planDocument' ? 0.96 : 1 })
      .opacity(this.page === 'planDocument' ? 0 : 1)
      .animation({ duration: 380, curve: curves.springMotion(0.34, 0.86) })
      .hitTestBehavior(this.page === 'planDocument' ? HitTestMode.None : HitTestMode.Default)
      .enabled(this.page !== 'planDocument')

      Column() {
        ForEach(this.selected ? [this.previewId] : [], (id: number) => {
          MobilePlanPreview({
            markdown: this.selected?.markdown ?? '', headerTitle: this.selected?.title ?? '', bodyFamily: this.bodyFamily,
            codeFamily: this.codeFamily, bodySize: this.bodySize, codeSize: this.codeSize,
            onBodyHeight: (height: number): void => {
              if (id === this.previewId && this.page === 'planDocument') {
                this.documentHeight = height;
                this.syncHeight();
              }
            },
            onFinding: (finding: boolean): void => {
              if (id === this.previewId && this.page === 'planDocument') {
                this.finding = finding;
                this.syncHeight();
              }
            }
          })
        }, (id: number): string => String(id))
      }
      .width('100%')
      .height('100%')
      .translate({ x: this.page === 'planDocument' ? '0%' : '28%' })
      .scale({ x: this.page === 'planDocument' ? 1 : 0.96, y: this.page === 'planDocument' ? 1 : 0.96 })
      .opacity(this.page === 'planDocument' ? 1 : 0)
      .animation({ duration: 380, curve: curves.springMotion(0.34, 0.86) })
      .hitTestBehavior(this.page === 'planDocument' ? HitTestMode.Default : HitTestMode.None)
      .enabled(this.page === 'planDocument')
    }
    .width('100%')
    .layoutWeight(1)
    .clip(true)
  }
}
