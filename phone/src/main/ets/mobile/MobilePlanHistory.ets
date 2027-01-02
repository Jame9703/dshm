/** 历史计划只在选中该标签时读取，返回列表保留位置。 */
import { curves } from '@kit.ArkUI';
import { SessionHub, ToolState, formatDate, formatClock } from 'appstate';
import type { HubSnapshot, HubSubscriber, SessionPlanEntry, SessionPlanPage, TrajectoryItem } from 'appstate';
import { actionButtonMaterial, immersiveMaterialSupported, localized } from 'platform';
import { Light, accentTint } from './MobileTheme';
import { MobilePlanPreview } from './MobilePlanPreview';
import { MobileSheetActions } from './MobileSheetActions';
import { maskedDisplay } from './MobileSecretDisplay';

const PLAN_EMPTY_SKIP_LIMIT: number = 3;
const PLAN_ROW_GAP: number = 6;

function planMatches(plan: SessionPlanEntry, query: string): boolean {
  const needle = query.trim().toLowerCase();
  return !needle || maskedDisplay(plan.title).toLowerCase().includes(needle) ||
    maskedDisplay(plan.markdown).toLowerCase().includes(needle);
}

// Extract only after masking the complete body so a cut token cannot leak its tail.
function planExcerpt(plan: SessionPlanEntry, query: string): string {
  const body = maskedDisplay(plan.markdown);
  const needle = query.trim().toLowerCase();
  if (!needle || !body) return '';
  const found = body.toLowerCase().indexOf(needle);
  const heading = /^\uFEFF?\s*#\s+([^\r\n]+)\r?\n\s*/.exec(body);
  const skip = heading && heading[1].trim() === maskedDisplay(plan.title).trim() ? heading[0].length : 0;
  let start = Math.max(skip, found - 12);
  if (start >= body.length) start = 0;
  if (body.charCodeAt(start) >= 0xdc00 && body.charCodeAt(start) <= 0xdfff) start--;
  let end = Math.min(body.length, start + 140);
  if (body.charCodeAt(end) >= 0xdc00 && body.charCodeAt(end) <= 0xdfff) end--;
  const segment = body.slice(start, end).replace(/\s+/g, ' ').trim();
  return (start > skip ? '…' : '') + segment + (end < body.length ? '…' : '');
}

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
  @State private failure: string = '';
  @State private restart: boolean = false;
  @State private query: string = '';
  @State private filter: string = '';
  @State private matches: SessionPlanEntry[] = [];
  private filterTicket: number = 0;
  private filterTimer: number = -1;
  @State private skipped: boolean = false;
  @State private selected: SessionPlanEntry | undefined = undefined;
  private hub: SessionHub = SessionHub.shared();
  private mounted: boolean = false;
  private ticket: number = 0;
  private documentHeight: number = 0;
  private finding: boolean = false;
  @State private previewId: number = 0;

  private titleFontSize(): number {
    return Math.max(13, Number.isFinite(this.bodySize) && this.bodySize > 0 ? this.bodySize : 15);
  }

  private statusFontSize(): number {
    const code: number = Number.isFinite(this.codeSize) && this.codeSize > 0 ? this.codeSize : 13;
    return Math.max(11, Math.min(this.titleFontSize(), code) - 1);
  }

  private titleLineHeight(): number {
    return Math.ceil(this.titleFontSize() * 1.35);
  }

  private statusLineHeight(): number {
    return Math.ceil(this.statusFontSize() * 1.35);
  }

  private rowEstimate(): number {
    return Math.max(48, this.titleLineHeight() + this.statusLineHeight() + 2 + 16);
  }

  private rowsHeight(rows: number): number {
    if (rows <= 0) {
      return Math.max(20, this.emptyHeight > 0 ? this.emptyHeight : this.statusLineHeight());
    }
    const row: number = this.rowHeight > 0 ? this.rowHeight : this.rowEstimate() + (this.filter ? this.statusLineHeight() + 2 : 0);
    return rows * row + Math.max(0, rows - 1) * PLAN_ROW_GAP;
  }

  private measuredRowHeight(height: number): void {
    if (!Number.isFinite(height)) { return; }
    const measured: number = Math.ceil(height);
    if (measured <= 0 || measured === this.rowHeight) { return; }
    this.rowHeight = measured;
    this.syncHeight();
  }

  private measuredEmptyHeight(height: number): void {
    if (!Number.isFinite(height)) { return; }
    const measured: number = Math.ceil(height);
    if (measured <= 0 || measured === this.emptyHeight) { return; }
    this.emptyHeight = measured;
    this.syncHeight();
  }

  private searchVisible(): boolean {
    return this.plans.length > 1 || this.query.length > 0 || (this.hasMore && this.plans.length > 0);
  }

  private shownPlans(): SessionPlanEntry[] {
    return this.filter ? this.matches : this.plans;
  }

  private cancelFilter(): void {
    this.filterTicket++;
    if (this.filterTimer >= 0) clearTimeout(this.filterTimer);
    this.filterTimer = -1;
  }

  private filterPlans(text: string, submit: boolean): void {
    this.cancelFilter();
    this.query = text;
    const ticket = this.filterTicket;
    const apply = (): void => {
      if (ticket !== this.filterTicket || !this.contextCurrent()) return;
      this.filterTimer = -1;
      if (!!this.filter !== !!text.trim()) this.rowHeight = 0;
      this.filter = text.trim();
      this.matches = this.filter ? this.plans.filter((plan: SessionPlanEntry): boolean =>
        planMatches(plan, this.filter)) : [];
      this.syncHeight();
    };
    if (submit || !text.trim()) apply();
    else this.filterTimer = setTimeout(apply, 140);
  }

  private errorLabel(): Resource {
    switch (this.failure) {
      case 'expired': return $r('app.string.mobile_plan_history_expired');
      case 'missing': return $r('app.string.mobile_plan_history_missing');
      case 'offline': return $r('app.string.mobile_plan_history_offline');
      case 'invalid': return $r('app.string.mobile_plan_history_invalid');
      case 'unsupported': return $r('app.string.mobile_plan_history_unsupported');
      default: return this.plans.length ? $r('app.string.mobile_plan_history_partial') :
        $r('app.string.mobile_plan_history_failed');
    }
  }

  private emptyLabel(): Resource {
    if (this.failed) return this.errorLabel();
    if (this.filter) return this.hasMore ? $r('app.string.mobile_plan_history_more_matches') :
      $r('app.string.mobile_plan_history_nomatch');
    return this.hasMore ? $r('app.string.mobile_plan_history_older') : $r('app.string.mobile_plan_history_empty');
  }

  private nextLabel(): Resource {
    if (this.failed) return this.restart ? $r('app.string.mobile_plan_history_restart') :
      $r('app.string.mobile_plan_history_retry');
    return this.filter ? $r('app.string.mobile_plan_history_search_more') : $r('app.string.mobile_plan_history_load_more');
  }

  private syncHeight(): void {
    if (!this.mounted || !this.active) { return; }
    if (this.page === 'planDocument') {
      this.planHeight = this.finding ? 0 : 90 + Math.max(64, this.documentHeight);
    } else {
      // 独立历史页没有搜索标签行；其余为标签行与面板上下留白。行高取实测值，未测量时按可用字号估算。
      const chrome: number = this.historyOnly ? 22 : 68;
      const rows = this.shownPlans().length;
      this.planHeight = Math.ceil(chrome + this.rowsHeight(rows) + (this.searchVisible() ? 54 : 0) +
        (this.hasMore ? 68 : 0) + ((this.failed || (this.skipped && !this.filter)) && rows > 0 ? 30 : 0));
    }
  }
  private host: number = -1;
  private sessionId: string = '';
  private throughSeq: number = -1;
  private beforeSeq: number = -1;
  private seen: Set<string> = new Set<string>();
  planStatus: (item: TrajectoryItem) => string = (_item: TrajectoryItem): string => '';
  @State private outcomes: Map<string, string> = new Map<string, string>();
  private newer: SessionPlanPage | undefined = undefined;
  private rowHeight: number = 0;
  private emptyHeight: number = 0;
  private pendingPlans: Map<string, SessionPlanEntry> = new Map<string, SessionPlanEntry>();
  private onProgress: HubSubscriber = (snapshot: HubSnapshot): void => {
    if (!this.active || !this.mounted || this.pendingPlans.size === 0 ||
      snapshot.selectedSessionId !== this.sessionId || this.host !== this.hub.terminalHostRevision()) { return; }
    this.updateOutcomes(snapshot.trajectory, this.pendingPlans);
  };

  aboutToAppear(): void {
    this.mounted = true;
    this.reset();
    this.hub.subscribe(this.onProgress);
  }

  aboutToDisappear(): void {
    this.mounted = false;
    this.cancelFilter();
    this.hub.unsubscribe(this.onProgress);
    this.pendingPlans.clear();
    this.ticket++;
    this.newer = undefined;
  }

  private reset(): void {
    this.cancelFilter();
    this.query = '';
    this.rowHeight = 0;
    this.filter = '';
    this.matches = [];
    this.restart = false;
    this.failure = '';
    this.ticket++;
    this.newer = undefined;
    this.plans = [];
    this.seen.clear();
    this.pendingPlans.clear();
    this.outcomes = new Map<string, string>();
    this.skipped = false;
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

  private contextCurrent(): boolean {
    return this.mounted && this.active && this.host === this.hub.terminalHostRevision() &&
      this.sessionId === this.hub.snapshot().selectedSessionId;
  }

  private current(token: number): boolean {
    if (!this.contextCurrent()) {
      this.newer = undefined;
      return false;
    }
    return token === this.ticket;
  }

  // 每次最多读三页。没有新计划时保留继续向前查找的入口。
  private async loadMore(): Promise<void> {
    if (!this.current(this.ticket)) { return; }
    if (this.loading || !this.hasMore) { return; }
    this.loading = true;
    this.failed = false;
    this.skipped = false;
    const token: number = ++this.ticket;
    try {
      for (let i = 0; i < PLAN_EMPTY_SKIP_LIMIT && this.hasMore; i++) {
        let reason = 'failed';
        const page: SessionPlanPage | undefined = await this.hub.readPlanPage(this.sessionId, this.host,
          this.restart ? -1 : this.throughSeq, this.restart ? -1 : this.beforeSeq,
          this.restart ? undefined : this.newer, (failure: string): void => { reason = failure; });
        if (!this.current(token)) { return; }
        if (!page) {
          if (reason === 'expired' || (reason === 'offline' && this.newer)) this.restart = true;
          this.failure = reason;
          this.failed = true;
          return;
        }
        // Replace an expired snapshot only after the host accepts a new first page.
        if (this.restart) {
          this.restart = false;
          this.plans = [];
          this.matches = [];
          this.pendingPlans.clear();
          this.outcomes = new Map<string, string>();
          this.seen.clear();
        }
        this.throughSeq = page.throughSeq;
        this.beforeSeq = page.beforeSeq;
        this.hasMore = page.hasMore;
        // 只保留上次成功获取的原页对象供下一次请求与重试使用；没有更多时立即释放。
        this.newer = this.hasMore ? page : undefined;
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
          if (!this.filter) return;
          const hits = added.filter((plan: SessionPlanEntry): boolean => planMatches(plan, this.filter));
          this.matches = this.matches.concat(hits);
          if (hits.length) return;
        }
      }
      this.skipped = this.hasMore;
    } catch {
      if (this.current(token)) { this.failure = 'failed'; this.failed = true; }
    } finally {
      if (this.current(token)) { this.loading = false; this.syncHeight(); }
    }
  }

  private openPlan(plan: SessionPlanEntry): void {
    if (!this.current(this.ticket) || this.page || !this.seen.has(plan.callId) ||
      !this.shownPlans().some((entry: SessionPlanEntry): boolean => entry.callId === plan.callId &&
        entry.seq === plan.seq && entry.markdown === plan.markdown)) { return; }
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
    this.updateOutcomes(this.hub.snapshot().trajectory, byCall);
  }

  private updateOutcomes(items: TrajectoryItem[], byCall: Map<string, SessionPlanEntry>): void {
    let next: Map<string, string> | undefined = undefined;
    for (const item of items) {
      if (item.toolName !== 'exit_plan_mode' || !item.callId || item.internal) { continue; }
      const plan = byCall.get(item.callId);
      if (!plan || plan.title !== item.submittedPlanTitle || plan.markdown !== item.submittedPlanMarkdown) { continue; }
      if (item.toolState === ToolState.PENDING || item.toolState === ToolState.RUNNING) {
        if (plan.review) { continue; }
        this.pendingPlans.set(plan.callId, plan);
      } else {
        this.pendingPlans.delete(plan.callId);
      }
      const status = this.planStatus(item);
      if (this.outcomes.get(plan.callId) === status) { continue; }
      if (!next) { next = new Map<string, string>(this.outcomes); }
      next.set(plan.callId, status);
    }
    if (next) { this.outcomes = next; }
  }

  private reviewLabel(review: string | undefined): string {
    if (!review) { return ''; }
    if (review === 'approved') { return localized(getContext(this), $r('app.string.mobile_plan_approved')); }
    if (review === 'kept') { return localized(getContext(this), $r('app.string.mobile_plan_kept')); }
    if (review === 'revision') { return localized(getContext(this), $r('app.string.mobile_revision_requested')); }
    if (review === 'discussed') { return localized(getContext(this), $r('app.string.mobile_plan_discussed')); }
    return '';
  }

  private dateLabel(plan: SessionPlanEntry): string {
    const status: string = this.outcomes.get(plan.callId) || this.reviewLabel(plan.review);
    const date = formatDate(plan.time) + '  ' + formatClock(plan.time);
    return status.length > 0 ? status + '  ·  ' + date : date;
  }

  @Builder
  PlanRow(plan: SessionPlanEntry) {
    Row({ space: 10 }) {
      Column({ space: 2 }) {
        Text(maskedDisplay(plan.title))
          .fontSize(this.titleFontSize())
          .lineHeight(this.titleLineHeight())
          .fontWeight(FontWeight.Medium)
          .fontColor(Light.TEXT)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .width('100%')
        if (this.filter) {
          Text(planExcerpt(plan, this.filter))
            .fontSize(this.statusFontSize()).lineHeight(this.statusLineHeight())
            .fontColor(Light.TEXT).width('100%').maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        }
        Text(maskedDisplay(this.dateLabel(plan)))
          .fontSize(this.statusFontSize())
          .lineHeight(this.statusLineHeight())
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
    .constraintSize({ minHeight: 48 })
    .padding({ left: 14, right: 12, top: 8, bottom: 8 })
    .borderRadius(16)
    .backgroundColor(Light.SURFACE_ALT)
    .border({ width: 0.5, color: Light.TILE_BORDER })
    .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
    .onAreaChange((_old: Area, area: Area): void => {
      this.measuredRowHeight(Number(area.height));
    })
    .accessibilityGroup(true)
    .accessibilityText($r('app.string.mobile_plan_history_row_aria',
      this.filter ? maskedDisplay(plan.title) + ' ' + planExcerpt(plan, this.filter) : maskedDisplay(plan.title),
      maskedDisplay(this.dateLabel(plan))))
    .onClick((): void => {
      this.getUIContext().getFocusController().clearFocus();
      this.openPlan(plan);
    })
  }

  @Builder
  ListPage() {
    if (this.searchVisible()) {
      Search({ value: this.query, placeholder: this.hasMore ? $r('app.string.mobile_plan_history_search_loaded') :
        $r('app.string.mobile_plan_history_search') })
        .id('planHistorySearch').height(44).width('100%').margin({ bottom: 10 })
        .backgroundColor(Light.FIELD_BG).fontColor(Light.TEXT).placeholderColor(Light.TEXT_TERTIARY)
        .maxLength(160)
        .onChange((text: string): void => { this.filterPlans(text, false); })
        .onSubmit((text: string): void => { this.filterPlans(text, true); })
    }
    if (this.shownPlans().length) {
      List({ space: PLAN_ROW_GAP }) {
        ForEach(this.shownPlans(), (plan: SessionPlanEntry) => {
          ListItem() { this.PlanRow(plan) }
        }, (plan: SessionPlanEntry): string => plan.callId + ':' + plan.seq)
      }.width('100%').layoutWeight(1).scrollBar(BarState.Auto)
    } else {
      Column() {
        if (!this.loading) {
          Text(this.emptyLabel())
            .fontSize(14).fontColor(Light.TEXT_SECONDARY)
            .onAreaChange((_old: Area, area: Area): void => {
              this.measuredEmptyHeight(Number(area.height));
            })
        }
      }.width('100%').layoutWeight(1).justifyContent(FlexAlign.Center)
    }
    if (this.loading) {
      LoadingProgress().width(28).height(28).color(Light.ACCENT).margin(12)
    } else if (this.hasMore) {
      if (this.failed && this.shownPlans().length > 0) {
        Text(this.errorLabel()).fontSize(13).fontColor(Light.WARNING).margin({ top: 8 })
      } else if (this.skipped && !this.filter && this.plans.length > 0) {
        Text($r('app.string.mobile_plan_history_older'))
          .fontSize(13).fontColor(Light.TEXT_SECONDARY).margin({ top: 8 })
      }
      MobileSheetActions({ actionHeight: 44 }) {
        Button(this.nextLabel())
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
            sessionId: this.sessionId, host: this.host,
            workspace: this.hub.planWorkspace(this.sessionId, this.host),
            isCurrent: (body: string): boolean => this.contextCurrent() && this.page === 'planDocument' &&
              id === this.previewId && this.selected?.markdown === body,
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
