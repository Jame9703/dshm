import { makeItem, ToolState, TrajectoryKind, formatDuration } from 'appstate';
import { Light } from './MobileTheme';
import { activitySummary } from './MobileHelpers';
import type { TraceLine } from './MobileTraceData';

@Component
export struct MobileCodeSteps {
  outcome: Resource = $r('app.string.mobile_tool_complete');
  load: () => Promise<TraceLine[] | undefined> = async (): Promise<TraceLine[] | undefined> => undefined;
  @State private rows: TraceLine[] = [];
  @State private failed: boolean = false;
  @State private busy: boolean = false;
  @State private expanded: number = -1;
  @State private limit: number = 8;
  private alive: boolean = false;
  private generation: number = 0;

  aboutToAppear(): void {
    this.alive = true;
    this.fetchRows();
  }

  aboutToDisappear(): void {
    this.alive = false;
    this.generation++;
    this.rows = [];
  }

  private async fetchRows(): Promise<void> {
    if (!this.alive || this.busy) { return; }
    const generation = ++this.generation;
    this.failed = false;
    this.busy = true;
    try {
      const result = await this.load();
      if (!this.alive || this.generation !== generation) { return; }
      if (result === undefined) { this.failed = true; }
      else { this.rows = result; }
    } catch (_err) {
      if (this.alive && generation === this.generation) { this.failed = true; }
    } finally {
      if (generation === this.generation) { this.busy = false; }
    }
  }

  private title(line: TraceLine): string {
    const context = this.getUIContext().getHostContext();
    if (!context) { return ''; }
    const item = makeItem('', TrajectoryKind.TOOL, line.event.at);
    item.toolState = ToolState.SUCCESS;
    item.toolName = line.event.name;
    return activitySummary(item, context);
  }

  @Builder
  Child(line: TraceLine, index: number) {
    Column({space: 4}) {
      Row({space: 9}) {
        Text((index + 1).toString()).width(24).fontSize(12).fontColor(Light.TEXT_SECONDARY)
          .textAlign(TextAlign.Center)
        Column({space: 4}) {
          Text(this.title(line)).fontSize(15).fontWeight(FontWeight.Medium).fontColor(Light.TEXT)
          if (line.result && this.expanded !== line.event.seq) {
            Text(line.result).fontSize(13).fontColor(Light.TEXT_SECONDARY)
              .maxLines(1).textOverflow({overflow:TextOverflow.Ellipsis})
          }
        }.alignItems(HorizontalAlign.Start).layoutWeight(1)
        if (line.state !== 'done') {
          Text(line.state === 'error' ? $r('app.string.trace_failed') : $r('app.string.trace_stopped'))
            .fontSize(12).fontColor(Light.DANGER)
        }
        if (line.duration >= 0) {
          Text(line.duration > 0 ? formatDuration(line.duration) : '0 ms')
            .fontSize(12).fontColor(Light.TEXT_SECONDARY)
        }
        if (line.result) {
          SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(11).fontColor([Light.TEXT_TERTIARY])
            .rotate({angle:this.expanded === line.event.seq ? 90 : 0})
        }
      }
      .width('100%').constraintSize({minHeight:44})
      .padding({top:8,bottom:8,right:12,left:4 + Math.min(3, line.depth - 1) * 12})
      .accessibilityGroup(true)
      .backgroundColor(Color.Transparent)
      .stateStyles({pressed:{.backgroundColor(Light.PRESS_BG)}})
      .onClick((): void => {
        if (line.result) { this.expanded = this.expanded === line.event.seq ? -1 : line.event.seq; }
      })
      if (this.expanded === line.event.seq && line.result) {
        Text(line.result).fontColor(Light.TEXT).fontSize(15).lineHeight(22).width('100%')
          .copyOption(CopyOptions.LocalDevice)
          .padding({left:15,right:15,top:4,bottom:14})
      }
    }.width('100%')
  }

  build() {
    Column({space:8}) {
      Row({space:8}) {
        Text(this.outcome).fontSize(14).fontColor(Light.TEXT).layoutWeight(1)
        if (this.busy) {
          LoadingProgress().width(18).height(18).color(Light.ACCENT)
        } else if (this.failed) {
          Button($r('app.string.trace_children_retry')).fontSize(13).height(34)
            .backgroundColor(Color.Transparent).fontColor(Light.ACCENT)
            .onClick((): void => { this.fetchRows(); })
        } else if (this.rows.length) {
          Text($r('app.string.trace_children',this.rows.length)).fontSize(13).fontColor(Light.TEXT_SECONDARY)
        }
      }.width('100%').padding({left:8,right:8})
      if (this.rows.length > 0) {
        Column() {
          ForEach(this.rows.slice(0,this.limit), (line: TraceLine, index: number) => {
            if (index > 0) { Divider().strokeWidth(0.5).color(Light.DIVIDER).margin({left:37,right:12}) }
            this.Child(line,index)
          }, (line: TraceLine): string => line.event.seq.toString())
          if (this.limit < this.rows.length) {
            Button($r('app.string.trace_children_more')).width('100%').height(40).fontSize(14)
              .fontColor(Light.ACCENT).backgroundColor(Color.Transparent)
              .onClick((): void => { this.limit += 8; })
          }
        }.width('100%').borderRadius(16).backgroundColor(Light.PRESS_BG).clip(true)
      }
    }.width('100%')
  }
}
