import type { MobileTurnMark, TracePageCursor } from 'appstate';
import { makeItem, TrajectoryKind, ToolState, formatDuration } from 'appstate';
import { immersiveMaterialSupported, actionButtonMaterial, localized } from 'platform';
import { Light, accentTint } from './MobileTheme';
import { MobileSheetActions } from './MobileSheetActions';
import { RowListDataSource } from './MobileModels';
import { activitySummary } from './MobileHelpers';
import type { TraceBand, TraceSpan, TraceViewport } from './MobileTraceData';
import { TraceDomain, traceZoom, traceCoordinate, traceWindowPart, traceSpans, traceHit, traceRange, traceSelection, traceBands, TraceEvent, TraceLine, TraceTurn, traceEvent, TraceWindow, traceSpeed, traceTimeValue, traceIsToolLine } from './MobileTraceData';

interface TraceRow {
  turn: TraceTurn;
  line?: TraceLine;
  label: string;
  key: string;
}

@Component
export struct MobileExecutionTrace {
  @Link page: string;
  load: (through: number, before: number, accept: (event: Object) => void) => Promise<TracePageCursor | undefined> =
    async (): Promise<TracePageCursor | undefined> => undefined;
  jump: (mark: MobileTurnMark, next: number) => Promise<boolean> = async (): Promise<boolean> => false;
  live: () => boolean = (): boolean => false;
  @State private busy: boolean = false;
  @State private toolsOnly: boolean = false;
  @State private unixStart: boolean = false;
  @State private error: boolean = false;
  @State private more: boolean = false;
  @State private equal: boolean = false;
  @State private actualTime: boolean = false;
  @State private zoomReadout: string = '';
  private domain: TraceDomain = new TraceDomain();
  @State private view: TraceViewport = { left: 0, width: 1 };
  private rangeFrom: number = 0;
  private rangeTo: number = 0;
  private pinchMid: number = 0;
  private pinchDistance: number = 0;
  @State private all: boolean = false;
  @State private query: string = '';
  @State private count: number = 0;
  @State private detail: TraceRow | undefined = undefined;
  private chart: CanvasRenderingContext2D = new CanvasRenderingContext2D(new RenderingContextSettings(true));
  private ready: boolean = false;
  private spans: TraceSpan[] = [];
  private rangeIds: Set<number> = new Set<number>();
  @State private rangeActive: boolean = false;
  @State private rangeLeft: number = 0;
  @State private rangeWidth: number = 0;
  private touchStart: number = -1;
  private savedLeft: number = 0;
  private savedWidth: number = 0;
  private history: TraceWindow = new TraceWindow();
  private turns: TraceTurn[] = [];
  private expanded: Set<number> = new Set<number>();
  private tree: Set<number> = new Set<number>();
  private source: RowListDataSource<TraceRow> = new RowListDataSource<TraceRow>();
  private list: Scroller = new Scroller();
  private cursor?: TracePageCursor;
  private alive: boolean = false;
  private revision: number = 0;
  private renderVersion: number = 0;
  private timer: number = -1;
  private liveTimer: number = -1;
  private titles: Map<number, string> = new Map<number, string>();

  aboutToAppear(): void {
    this.alive = true;
    this.reload(false);
    this.liveTimer = setInterval((): void => { this.liveTick(); }, 1500);
  }

  aboutToDisappear(): void {
    this.alive = false;
    this.ready = false;
    if (this.liveTimer >= 0) { clearInterval(this.liveTimer); this.liveTimer = -1; }
    this.spans = [];
    this.rangeIds.clear();
    this.revision++;
    if (this.timer >= 0) { clearTimeout(this.timer); }
    this.history = new TraceWindow();
    this.turns = [];
    this.detail = undefined;
    this.titles.clear();
    this.source.setData([]);
  }

  /** 运行中每 1.5 秒静默补读最新页；保持用户已展开的回合与缩放，不打断详情页。 */
  private liveTick(): void {
    if (!this.alive || this.busy || this.page === 'traceDetail' || !this.live()) { return; }
    this.reload(false, true);
  }

  private async reload(older: boolean, keepView: boolean = false): Promise<void> {
    if (!this.alive || this.busy || (older && !this.more)) { return; }
    const epoch = ++this.revision;
    this.busy = true;
    this.error = false;
    try {
      const incoming: TraceEvent[] = [];
      const page = await this.load(older ? this.cursor?.through ?? -1 : -1, older ? this.cursor?.before ?? -1 : -1,
        (event: Object): void => {
          if (!this.alive || epoch !== this.revision) { return; }
          const row = traceEvent(event);
          if (row) { incoming.push(row); }
        });
      if (!this.alive || epoch !== this.revision) { return; }
      if (!page) {
        // 静默刷新失败不把已显示的轨迹替换成错误态；用户点刷新时仍按原样报错。
        if (!keepView) { this.error = true; }
        return;
      }
      this.cursor = page;
      this.more = page.more;
      const tail = this.turns[this.turns.length - 1];
      const restore = older && tail?.partial && this.expanded.has(tail.seq);
      const previousCount = this.turns.length;
      if (!older) {
        this.history = new TraceWindow();
        this.titles.clear();
        this.renderVersion++;
      } else if (tail?.partial) {
        this.expanded.delete(tail.seq);
      }
      this.history.extend(incoming, page.more);
      this.turns = this.history.turns;
      this.resetAxis(older || keepView);
      if (!keepView) {
        this.detail = older && this.detail && this.page === 'traceDetail' ? this.refreshedDetail(this.detail) : undefined;
        if (!this.detail && this.page === 'traceDetail') { this.page = ''; }
      }
      if (restore) {
        const joined = this.turns[previousCount - 1];
        if (joined && joined.number === tail.number) { this.expanded.add(joined.seq); }
      }
      if (!older || previousCount === 0) {
        if (!keepView) {
          this.expanded.clear();
          this.tree.clear();
        } else {
          const keep: Set<number> = new Set<number>();
          for (const turn of this.turns) {
            keep.add(turn.seq);
            for (const line of turn.lines) { keep.add(line.event.seq); }
          }
          for (const seq of Array.from(this.expanded)) { if (!keep.has(seq)) { this.expanded.delete(seq); } }
          for (const seq of Array.from(this.tree)) { if (!keep.has(seq)) { this.tree.delete(seq); } }
        }
        if (this.turns.length > 0) { this.expanded.add(this.turns[0].seq); }
      }
      this.rebuild();
    } catch (_err) {
      if (this.alive && !keepView) { this.error = true; }
    } finally {
      if (epoch === this.revision) { this.busy = false; }
    }
  }

  private title(line: TraceLine): string {
    const event = line.event;
    const cached = this.titles.get(event.seq);
    if (cached) { return cached; }
    const context = this.getUIContext().getHostContext();
    if (!context) { return ''; }
    let title = '';
    if (event.call) {
      const tool = makeItem('', TrajectoryKind.TOOL, event.at);
      tool.toolName = event.name;
      tool.toolState = ToolState.SUCCESS;
      title = activitySummary(tool, context);
    } else {
      const label = event.type === 'user/message' ? $r('app.string.trace_user') :
        event.type === 'request/header' ? $r('app.string.trace_request') :
        event.type === 'system/message' ? $r('app.string.trace_system') :
        event.type === 'context' ? $r('app.string.trace_context') :
        event.type === 'compaction/summary' ? $r('app.string.trace_compact') :
        event.type === 'assistant/attempt' ? $r('app.string.trace_attempt') : $r('app.string.trace_reply');
      title = localized(context, label);
    }
    this.titles.set(event.seq, title);
    return title;
  }

  private matches(line: TraceLine, label: string, term: string): boolean {
    return !term || [label, line.event.text, line.result, line.model, line.event.name].some(
      (s: string): boolean => s.toLowerCase().includes(term));
  }

  private collect(turn: TraceTurn, line: TraceLine, term: string, out: TraceRow[]): void {
    const label = this.title(line);
    const matched = (!this.rangeActive || this.rangeIds.has(line.event.seq)) &&
      (!this.toolsOnly || traceIsToolLine(line)) && this.matches(line, label, term);
    const at = out.length;
    if (term || this.rangeActive || this.tree.has(line.event.seq)) {
      for (const child of line.children) { this.collect(turn, child, term, out); }
    }
    if (matched || at < out.length) {
      const open = !!term || this.rangeActive || this.tree.has(line.event.seq);
      out.splice(at, 0, { turn: turn, line: line, label: label,
        key: 'l' + turn.seq + ':' + line.event.seq + ':' + (line.children.length && open ? '1' : '0') +
          (line.model ? ':m' : '') });
    }
  }

  private rebuild(): void {
    const term = this.query.trim().toLowerCase();
    const rows: TraceRow[] = [];
    for (const turn of this.turns) {
      const visible: TraceRow[] = [];
      if (term || this.rangeActive || this.toolsOnly || this.expanded.has(turn.seq)) {
        for (const line of turn.lines) { this.collect(turn, line, term, visible); }
      }
      if (this.rangeActive && !visible.length) { continue; }
      if (this.toolsOnly && !visible.length) { continue; }
      if (term && !visible.length && String(turn.number) !== term) { continue; }
      rows.push({ turn: turn, label: turn.prompt, key: 't' + turn.seq + (term || this.rangeActive || this.toolsOnly || this.expanded.has(turn.seq) ? ':open' : '') });
      for (const row of visible) { rows.push(row); }
    }
    this.all = this.turns.length > 0 && this.turns.every((turn: TraceTurn): boolean => this.expanded.has(turn.seq));
    this.count = rows.length;
    this.source.setData(rows);
    this.drawAxis();
  }

  private filter(value: string): void {
    this.query = value;
    if (this.timer >= 0) { clearTimeout(this.timer); }
    this.timer = setTimeout((): void => {
      this.timer = -1;
      if (this.alive) { this.rebuild(); this.list.scrollEdge(Edge.Top); }
    }, 150);
  }

  private toggle(set: Set<number>, seq: number): void {
    if (set.has(seq)) { set.delete(seq); } else { set.add(seq); }
    this.rebuild();
  }

  private expandCalls(lines: TraceLine[]): void {
    for (const line of lines) {
      if (line.children.length > 0) {
        this.tree.add(line.event.seq);
        this.expandCalls(line.children);
      }
    }
  }

  private toggleAll(): void {
    this.expanded.clear();
    this.tree.clear();
    if (!this.all) {
      for (const turn of this.turns) {
        this.expanded.add(turn.seq);
        this.expandCalls(turn.lines);
      }
    }
    this.rebuild();
  }

  private async locate(turn: TraceTurn): Promise<void> {
    if (!this.alive || this.busy || turn.partial || turn.number <= 0) { return; }
    this.busy = true;
    try {
      const mark: MobileTurnMark = { turn: turn.number, seq: turn.seq, prompt: '', response: '' };
      const ok = await this.jump(mark, turn.next);
      if (this.alive && !ok) { this.error = true; }
    } catch (_err) {
      if (this.alive) { this.error = true; }
    } finally {
      if (this.alive) { this.busy = false; }
    }
  }

  private lineColor(line: TraceLine): string {
    if (line.state === 'error') { return Light.DANGER; }
    if (line.event.call) { return line.state === 'done' ? Light.SUCCESS : Light.WARNING; }
    if (line.event.type.startsWith('assistant/')) { return Light.ACCENT; }
    return Light.TEXT_TERTIARY;
  }

  private duration(ms: number): string {
    return ms === 0 ? '0 ms' : ms > 0 ? formatDuration(ms) : '—';
  }

  private time(ms: number, precise: boolean = false, showDay: boolean = false): string {
    return traceTimeValue(ms, this.unixStart, precise, showDay);
  }

  private toggleToolsOnly(): void {
    this.toolsOnly = !this.toolsOnly;
    this.rebuild();
    this.list.scrollEdge(Edge.Top);
  }

  private showLine(row: TraceRow): void {
    if (!this.alive || this.busy || !row.line) { return; }
    this.getUIContext().getFocusController().clearFocus();
    this.error = false;
    this.detail = row;
    this.page = 'traceDetail';
  }

  @Builder
  Turn(turn: TraceTurn) {
    Column({ space: 9 }) {
      Row({ space: 8 }) {
        Text($r('app.string.trace_turn', turn.number)).fontSize(14).fontColor(Light.TEXT).fontWeight(600)
        Text(turn.partial ? $r('app.string.trace_partial') : turn.prompt || this.time(turn.start)).layoutWeight(1).fontSize(13).fontColor(Light.TEXT_SECONDARY)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        if (turn.state === 'error' || turn.state === 'aborted') {
          Text(turn.state === 'error' ? $r('app.string.trace_failed') : $r('app.string.trace_stopped'))
            .fontSize(12).fontColor(Light.DANGER)
        }
        Text(this.duration(turn.duration)).fontSize(12).fontColor(Light.TEXT_SECONDARY)
        SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(11).fontColor([Light.TEXT_SECONDARY])
          .rotate({angle: this.rangeActive || this.query.trim() || this.toolsOnly || this.expanded.has(turn.seq) ? 90 : 0})
      }.width('100%')
      Row({ space: 2 }) {
        ForEach(traceBands(turn), (band: TraceBand) => {
          Row().height(4).borderRadius(2).backgroundColor(this.lineColor(band.line))
            .layoutWeight(this.equal ? band.count : band.weight)
        }, (band: TraceBand): string => band.line.event.seq.toString())
      }.height(4).width('100%')
    }.width('100%').padding(13).backgroundColor(Light.PRESS_BG).borderRadius(16)
    .accessibilityGroup(true)
    .onClick((): void => { if (!this.rangeActive && !this.query.trim() && !this.toolsOnly) { this.toggle(this.expanded, turn.seq); } })
  }

  @Builder
  EventRow(row: TraceRow, line: TraceLine) {
    Row({ space: 9 }) {
      if (line.children.length > 0) {
        if (this.rangeActive || this.query.trim()) {
          SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(13).fontColor([Light.TEXT_SECONDARY])
            .rotate({ angle: 90 }).width(32)
        } else {
          Button({ type: ButtonType.Circle }) {
            SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(13).fontColor([Light.ACCENT])
              .rotate({ angle: this.tree.has(line.event.seq) ? 90 : 0 })
          }
          .width(34).height(34).backgroundColor(Light.ACCENT_SOFT)
          .accessibilityText(this.tree.has(line.event.seq) ? $r('app.string.trace_children_fold') :
            $r('app.string.trace_children_expand'))
          .onClick((): void => { this.toggle(this.tree, line.event.seq); })
        }
      } else {
        Circle().width(7).height(7).fill(this.lineColor(line))
      }
      Column({ space: 3 }) {
        Text(row.label).fontSize(14).fontColor(Light.TEXT).fontWeight(FontWeight.Medium)
        if (line.children.length > 0) {
          Text($r('app.string.trace_children',line.children.length)).fontSize(12).fontColor(Light.TEXT_SECONDARY)
        } else if (line.event.text || line.result || line.model) {
          Text(line.event.text || line.result || line.model).fontSize(12).fontColor(Light.TEXT_SECONDARY)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        }
      }.alignItems(HorizontalAlign.Start).layoutWeight(1)
      if (line.event.call && line.state !== 'done' && line.state !== 'error') {
        Text(line.state === 'interrupted' ? $r('app.string.trace_stopped') : $r('app.string.trace_pending'))
          .fontColor(Light.WARNING).fontSize(12)
      }
      if (line.state === 'error') {
        Text($r('app.string.trace_failed')).fontColor(Light.DANGER).fontSize(12)
      }
      Text(this.duration(line.duration)).fontSize(12).fontColor(Light.TEXT_SECONDARY)
      SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(10).fontColor([Light.TEXT_TERTIARY])
    }.width('100%').constraintSize({ minHeight: 44 })
    .padding({left: 14 + Math.min(4, line.depth) * 14, right: 12, top: 6, bottom: 6})
    .borderRadius(12).backgroundColor(Color.Transparent)
    .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
    .onClick((): void => { this.showLine(row); })
  }

  @Builder
  Metric(label: Resource, value: string) {
    Row({ space: 10 }) {
      Text(label).fontSize(14).fontColor(Light.TEXT_SECONDARY)
      Text(value).fontSize(14).fontColor(Light.TEXT).layoutWeight(1).textAlign(TextAlign.End)
        .copyOption(CopyOptions.LocalDevice)
    }.width('100%').padding({top: 7,bottom: 7})
  }

  /** 开始时间点按在本地时间与 Unix 秒之间切换（与 Web 轨迹详情同款）。 */
  @Builder
  StartMetric(ms: number) {
    Row({ space: 10 }) {
      Text($r('app.string.trace_start')).fontSize(14).fontColor(Light.TEXT_SECONDARY)
      Text(traceTimeValue(ms, this.unixStart)).fontSize(14).fontColor(Light.TEXT).layoutWeight(1).textAlign(TextAlign.End)
        .copyOption(CopyOptions.LocalDevice)
    }
    .width('100%').constraintSize({ minHeight: 44 })
    .accessibilityText($r('app.string.trace_time_switch'))
    .accessibilityDescription(traceTimeValue(ms, this.unixStart))
    .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
    .onClick((): void => { this.unixStart = !this.unixStart; })
  }

  @Builder
  Primary(label: Resource, run: () => void) {
    MobileSheetActions({ actionHeight: 44 }) {
      Button(this.busy ? $r('app.string.trace_loading') : label).width('100%').height(44).fontSize(15).fontColor(Color.White)
        .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.ACCENT)
        .systemMaterial(actionButtonMaterial(accentTint())).enabled(!this.busy)
        .onClick(run)
    }
  }

  @Builder
  Detail(row: TraceRow, line: TraceLine) {
    Column({ space: 10 }) {
      Scroll() {
        Column({ space: 12 }) {
          Text(row.label).fontSize(19).fontWeight(600).fontColor(Light.TEXT)
          Column() {
            this.Metric($r('app.string.trace_round'), row.turn.number.toString())
            if (line.event.step > 0) { this.Metric($r('app.string.trace_step'), line.event.step.toString()) }
            if (line.start > 0) { this.StartMetric(line.start) }
            if (line.event.type === 'request/header' && line.event.reason) {
              this.Metric($r('app.string.trace_request_reason'), line.event.reason)
            }
            if (line.event.options) {
              this.Metric($r('app.string.trace_request_options'), line.event.options)
            }
            if (line.duration >= 0) { this.Metric($r('app.string.trace_duration'),this.duration(line.duration)) }
            if (line.model) { this.Metric($r('app.string.trace_model'),line.model) }
            if (line.start > 0 && line.event.first >= line.start && line.event.first <= line.event.at) {
              this.Metric($r('app.string.trace_latency'), this.duration(line.event.first - line.start))
            }
            if (line.event.first > 0 && line.event.at >= line.event.first) {
              this.Metric($r('app.string.trace_generate'), this.duration(line.event.at - line.event.first))
              if (traceSpeed(line.event)) {
                this.Metric($r('app.string.trace_speed'), traceSpeed(line.event) + ' tok/s')
              }
            }
            if (line.event.total >= 0) { this.Metric($r('app.string.trace_total'), line.event.total.toString()) }
            if (line.event.cacheWrite >= 0) { this.Metric($r('app.string.trace_write'), line.event.cacheWrite.toString()) }
            if (line.event.input >= 0) { this.Metric($r('app.string.trace_input'), line.event.input.toString()) }
            if (line.event.cache >= 0) { this.Metric($r('app.string.trace_cache'), line.event.cache.toString()) }
            if (line.event.output >= 0) { this.Metric($r('app.string.trace_output'), line.event.output.toString()) }
            if (line.event.reasoning >= 0) { this.Metric($r('app.string.trace_reasoning'), line.event.reasoning.toString()) }
          }.padding(14).width('100%').backgroundColor(Light.PRESS_BG).borderRadius(16)
          if ((line.event.text || line.result) && line.event.type !== 'request/header') {
            Text(line.event.text || line.result).fontSize(16).lineHeight(25).width('100%').fontColor(Light.TEXT)
              .copyOption(CopyOptions.LocalDevice).padding(6)
          }
        }.width('100%').alignItems(HorizontalAlign.Start)
      }.layoutWeight(1).width('100%').align(Alignment.TopStart)
      if (this.error) { Text($r('app.string.trace_jump_failed')).fontSize(13).fontColor(Light.DANGER) }
      if (row.turn.partial) {
        this.Primary($r('app.string.trace_older'), (): void => {
          this.reload(true);
        })
      } else {
        this.Primary($r('app.string.trace_jump'), (): void => { this.locate(row.turn); })
      }
    }.width('100%').height('100%')
  }

  private setView(view: TraceViewport): void {
    this.view = view;
    this.zoomReadout = this.viewLabel();
    this.layoutRange();
    this.drawAxis();
  }

  private viewLabel(): string {
    if (this.actualTime && this.domain.start > 0) {
      const first = this.domain.start + this.domain.size * this.view.left;
      const last = first + this.domain.size * this.view.width;
      const precise = last - first < 10000;
      const day = !precise && new Date(first).toDateString() !== new Date(last).toDateString();
      return this.time(first, precise, day) + ' – ' + this.time(last, precise, day);
    }
    if (this.view.width >= 1) { return ''; }
    const ratio = 1 / this.view.width;
    return ratio.toFixed(ratio >= 10 ? 0 : 1) + '×';
  }

  private layoutRange(): void {
    if (!this.rangeActive || !this.ready || this.chart.width <= 0) {
      this.rangeWidth = 0;
      this.rangeLeft = 0;
      return;
    }
    const width = this.chart.width;
    const left = traceWindowPart(this.view, this.rangeFrom);
    const right = traceWindowPart(this.view, this.rangeTo);
    this.rangeWidth = this.rangeTo < this.view.left || this.rangeFrom > this.view.left + this.view.width ? 0 :
      Math.min(width, Math.max(3, (right - left) * width));
    this.rangeLeft = Math.min(width - this.rangeWidth, left * width);
  }

  private fitRange(): void {
    if (!this.rangeActive || this.busy) { return; }
    const middle = (this.rangeFrom + this.rangeTo) / 2;
    const target = Math.max(this.domain.minWidth, (this.rangeTo - this.rangeFrom) * 1.12);
    this.setView(traceZoom({ left: 0, width: 1 }, middle, 0.5, target, this.domain.minWidth));
  }

  private cycleScale(): void {
    if (this.busy) { return; }
    const clock = this.equal;
    this.equal = !this.equal && !this.actualTime;
    this.actualTime = clock;
    this.resetAxis();
    this.rebuild();
  }

  private pinch(event: TouchEvent): boolean {
    if (event.type === TouchType.Cancel || event.type === TouchType.Up || event.touches.length < 2) {
      if (this.pinchDistance > 0) {
        this.pinchDistance = 0;
        this.touchStart = -1;
        return true;
      }
      return false;
    }
    this.touchStart = -1;
    const a = event.touches[0];
    const b = event.touches[1];
    const distance = Math.max(6, Math.hypot(a.x - b.x, a.y - b.y));
    const middle = Math.max(0, Math.min(1, (a.x + b.x) / (2 * this.chart.width)));
    if (event.type === TouchType.Move && this.pinchDistance > 0) {
      const factor = this.pinchDistance / distance;
      this.setView(traceZoom(this.view, this.pinchMid, middle, factor, this.domain.minWidth));
    } else {
      this.layoutRange();
    }
    this.pinchMid = middle;
    this.pinchDistance = distance;
    return true;
  }

  private resetAxis(keepRange: boolean = false): void {
    const oldSize = this.domain.size;
    this.domain = new TraceDomain();
    this.spans = traceSpans(this.turns, this.equal, this.actualTime, this.domain);
    this.touchStart = -1;
    this.pinchDistance = 0;
    if (keepRange && oldSize > 0 && this.domain.size > 0 && this.view.width < 1) {
      // A fixed history cursor means older pages extend the left edge of the timeline.
      const ratio = oldSize / this.domain.size;
      this.view = traceZoom({left: 0, width: 1}, 1 - (1 - this.view.left) * ratio, 0,
        this.view.width * ratio, this.domain.minWidth);
    } else {
      this.view = { left: 0, width: 1 };
    }
    const selection = keepRange && this.rangeActive ? traceSelection(this.spans, this.rangeIds) : undefined;
    if (selection) {
      this.rangeFrom = selection.left;
      this.rangeTo = selection.right;
    } else {
      this.rangeActive = false;
      this.rangeIds.clear();
    }
    this.zoomReadout = this.viewLabel();
    this.layoutRange();
  }

  private drawAxis(): void {
    if (!this.ready || !this.alive) { return; }
    const ctx = this.chart;
    const width = ctx.width;
    const row = ctx.height / 3;
    if (!(width > 0 && row > 0)) { return; }
    ctx.clearRect(0, 0, width, ctx.height);
    ctx.fillStyle = Light.PRESS_BG;
    for (let i = 0; i < 3; i++) { ctx.fillRect(0, i * row + 4, width, row - 8); }
    const term = this.query.trim().toLowerCase();
    for (const span of this.spans) {
      if (span.right < this.view.left || span.left > this.view.left + this.view.width) { continue; }
      if (term) {
        const line = span.line;
        ctx.globalAlpha = this.matches(line, this.title(line), term) ? 1 : 0.20;
      }
      const left = traceWindowPart(this.view, span.left);
      const right = traceWindowPart(this.view, span.right);
      const x = Math.min(width - 2, Math.floor(left * width));
      ctx.fillStyle = this.lineColor(span.line);
      ctx.fillRect(x, span.lane * row + 5, Math.max(2, (right - left) * width - 1), row - 10);
    }
    ctx.globalAlpha = 1;
  }

  private clearRange(): void {
    this.rangeActive = false;
    this.rangeIds.clear();
    this.rangeLeft = 0;
    this.rangeWidth = 0;
    this.rebuild();
    this.list.scrollEdge(Edge.Top);
  }

  private brush(event: TouchEvent): void {
    if (!this.alive || !this.ready || !this.spans.length || this.busy || this.page === 'traceDetail') { return; }
    const point = event.changedTouches[0] ?? event.touches[0];
    const width = this.chart.width;
    if (width > 0 && this.pinch(event)) { return; }
    if (!point || width <= 0 || event.type === TouchType.Cancel) {
      this.touchStart = -1;
      this.rangeLeft = this.savedLeft;
      this.rangeWidth = this.savedWidth;
      return;
    }
    const x = Math.min(1, Math.max(0, point.x / width));
    if (event.type === TouchType.Down) {
      this.touchStart = x;
      this.savedLeft = this.rangeLeft;
      this.savedWidth = this.rangeWidth;
      return;
    }
    if (this.touchStart < 0) { return; }
    const start = this.touchStart;
    this.rangeLeft = Math.min(x, start) * width;
    this.rangeWidth = Math.abs(x - start) * width;
    if (event.type !== TouchType.Up) { return; }
    this.touchStart = -1;
    if (this.rangeWidth < 6) {
      this.rangeLeft = this.savedLeft;
      this.rangeWidth = this.savedWidth;
      const term = this.query.trim().toLowerCase();
      const candidates = this.rangeActive || term ? this.spans.filter((s: TraceSpan): boolean =>
        (!this.rangeActive || this.rangeIds.has(s.line.event.seq)) &&
          this.matches(s.line, this.title(s.line), term)) : this.spans;
      const span = traceHit(candidates, Math.floor(point.y * 3 / this.chart.height),
        traceCoordinate(this.view, x), 6 * this.view.width / width);
      if (span) {
        this.showLine({ turn: span.turn, line: span.line, label: this.title(span.line), key: 'a' + span.line.event.seq });
      } else if (this.rangeActive) { this.clearRange(); }
      return;
    }
    this.rangeFrom = traceCoordinate(this.view, Math.min(start, x));
    this.rangeTo = traceCoordinate(this.view, Math.max(start, x));
    this.rangeIds = traceRange(this.spans, this.rangeFrom, this.rangeTo);
    this.rangeActive = true;
    this.rebuild();
    this.list.scrollEdge(Edge.Top);
  }

  private refreshedDetail(previous: TraceRow): TraceRow | undefined {
    const seq = previous.line?.event.seq;
    if (seq === undefined) { return undefined; }
    const span = this.spans.find((item: TraceSpan): boolean => item.line.event.seq === seq);
    if (!span) { return undefined; }
    return { turn: span.turn, line: span.line, label: this.title(span.line), key: 'a' + seq };
  }

  @Builder
  Axis() {
    Row({ space: 8 }) {
      Column() {
        Text($r('app.string.trace_lane_input')).height(22).fontSize(11).fontColor(Light.TEXT_SECONDARY)
        Text($r('app.string.trace_lane_reply')).height(22).fontSize(11).fontColor(Light.TEXT_SECONDARY)
        Text($r('app.string.trace_lane_call')).height(22).fontSize(11).fontColor(Light.TEXT_SECONDARY)
      }
      Stack({alignContent: Alignment.Start}) {
        Canvas(this.chart)
          .width('100%').height(66)
          .onReady((): void => { this.ready = true; this.layoutRange(); this.drawAxis(); })
          .onAreaChange((old: Area, next: Area): void => {
            if (Number(next.width) > 0 && old.width !== next.width) {
              if (Number(old.width) > 0) {
                const ratio = Number(next.width) / Number(old.width);
                this.rangeLeft *= ratio;
                this.rangeWidth *= ratio;
              }
              this.drawAxis();
            }
          })
          .onTouch((event: TouchEvent): void => { this.brush(event); })
          .accessibilityText($r('app.string.trace_axis_help'))
        if (this.rangeWidth > 0) {
          Row() {
            Row().height('100%').width(this.rangeLeft).backgroundColor(Light.BACKDROP)
              .hitTestBehavior(HitTestMode.None)
            Row().height('100%').width(this.rangeWidth).border({ width: 1, color: Light.ACCENT }).borderRadius(4)
              .hitTestBehavior(HitTestMode.None)
            Row().height('100%').layoutWeight(1).backgroundColor(Light.BACKDROP)
              .hitTestBehavior(HitTestMode.None)
          }.width('100%').height('100%').hitTestBehavior(HitTestMode.None)
        }
      }.layoutWeight(1).height(66).clip(true)
    }.width('100%').padding({left:6,right:6})
  }

  @Builder
  Overview() {
    Column({ space: 8 }) {
      Row({ space: 6 }) {
        TextInput({text:this.query,placeholder:$r('app.string.trace_search')})
          .height(40).layoutWeight(1).fontSize(14).backgroundColor(Light.PRESS_BG).fontColor(Light.TEXT)
          .onChange((value: string): void => { this.filter(value); })
        Button(this.actualTime ? $r('app.string.trace_clock') :
          this.equal ? $r('app.string.trace_equal') : $r('app.string.trace_actual'))
          .fontSize(13).fontColor(Light.ACCENT).height(38).backgroundColor(Color.Transparent)
          .onClick((): void => { this.cycleScale(); })
        Button(this.rangeActive ? $r('app.string.trace_clear_range') :
          this.all ? $r('app.string.trace_fold') : $r('app.string.trace_expand'))
          .fontSize(13).fontColor(Light.ACCENT).height(38).backgroundColor(Color.Transparent)
          .enabled((this.rangeActive || (!this.query.trim() && this.count > 0)) && !this.busy)
          .onClick((): void => { if (this.rangeActive) { this.clearRange(); } else { this.toggleAll(); } })
      }.width('100%')
      Row({ space: 6 }) {
        Button(this.toolsOnly ? $r('app.string.trace_tools_only_on') : $r('app.string.trace_tools_only'))
          .fontSize(13).fontWeight(500).height(34)
          .fontColor(this.toolsOnly ? Color.White : Light.ACCENT)
          .backgroundColor(this.toolsOnly ? Light.ACCENT : Light.ACCENT_SOFT)
          .accessibilityDescription(this.toolsOnly ? $r('app.string.trace_tools_only_on') : $r('app.string.trace_tools_only'))
          .onClick((): void => { this.toggleToolsOnly(); })
        Blank()
        if (this.toolsOnly) {
          Text($r('app.string.trace_tools_only_hint')).fontSize(12).fontColor(Light.TEXT_SECONDARY)
            .maxLines(1).maxFontSize(12).minFontSize(9)
        }
      }.width('100%').height(36)
      this.Axis()
      if (this.zoomReadout || this.rangeActive) {
        Row({ space: 4 }) {
          Text(this.zoomReadout).layoutWeight(1).fontSize(12).fontColor(Light.TEXT_SECONDARY)
            .maxLines(1).minFontSize(10).maxFontSize(12)
          if (this.rangeActive) {
            Button($r('app.string.trace_fit')).height(34).fontSize(13)
              .fontColor(Light.ACCENT).backgroundColor(Color.Transparent)
              .onClick((): void => { this.fitRange(); })
          }
          if (this.rangeActive || this.view.width < 1) {
            Button($r('app.string.trace_reset')).height(34).fontSize(13)
              .fontColor(Light.ACCENT).backgroundColor(Color.Transparent)
              .onClick((): void => { this.setView({left:0, width:1}); this.clearRange(); })
          }
        }.width('100%').padding({left:8})
      }
      List({space: 5, scroller: this.list}) {
        LazyForEach(this.source, (row: TraceRow) => {
          ListItem() {
            if (row.line) { this.EventRow(row,row.line) }
            else { this.Turn(row.turn) }
          }
        }, (row: TraceRow): string => row.key + ':' + this.renderVersion)
        ListItem() {
          if (this.more) {
            Button($r('app.string.trace_older')).width('100%').height(40).fontColor(Light.ACCENT)
              .backgroundColor(Color.Transparent).enabled(!this.busy)
              .onClick((): void => { this.reload(true); })
          }
        }
      }.width('100%').layoutWeight(1).cachedCount(3).maintainVisibleContentPosition(true).scrollBar(BarState.Auto)
      if (this.error) {
        Text($r('app.string.trace_failed_load')).fontColor(Light.DANGER).fontSize(13)
      } else if (!this.count && !this.busy) {
        Text(this.query || this.rangeActive || this.toolsOnly ? $r('app.string.trace_no_match') : $r('app.string.trace_empty'))
          .fontSize(14).fontColor(Light.TEXT_SECONDARY)
      }
      this.Primary($r('app.string.trace_refresh'),
        (): void => { this.reload(false); })
    }.width('100%').height('100%')
  }

  build() {
    Stack() {
      Column() { this.Overview() }.width('100%').height('100%')
        .opacity(this.page === 'traceDetail' ? 0 : 1)
        .translate({x:this.page === 'traceDetail' ? '-25%' : '0%'})
        .hitTestBehavior(this.page === 'traceDetail' ? HitTestMode.BLOCK_DESCENDANTS : HitTestMode.Default)
        .animation({duration:260,curve:Curve.EaseOut})
      if (this.detail && this.detail.line) {
        Column() {
          ForEach([this.detail], (row: TraceRow) => {
            if (row.line) { this.Detail(row, row.line) }
          }, (row: TraceRow): string => row.key + ':' + this.revision)
        }.width('100%').height('100%')
          .translate({x:this.page === 'traceDetail' ? '0%' : '104%'})
          .opacity(this.page === 'traceDetail' ? 1 : 0)
          .hitTestBehavior(this.page === 'traceDetail' ? HitTestMode.Default : HitTestMode.BLOCK_DESCENDANTS)
          .animation({duration:260,curve:Curve.EaseOut})
      }
    }.width('100%').layoutWeight(1).clip(true)
    .padding({left:16,right:16,top:6,bottom:10})
  }
}
