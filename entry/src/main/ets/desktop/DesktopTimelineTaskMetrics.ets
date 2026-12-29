import { DesktopTimelineHelp } from './DesktopTimelineHelp';
import { desktopTimelineWeight } from './DesktopTimelineMetricsModel';
import type { DesktopTimelineTask } from './DesktopTimelineModel';
import { desktopTimelinePercent } from './DesktopTimelinePreferences';
import { Radius } from 'appstate';

export const DESKTOP_TL_METRIC_LABEL_FONT: number = 10.4;
export const DESKTOP_TL_METRIC_VALUE_FONT: number = 14.3;
export const DESKTOP_TL_METRIC_VALUE_LINE: number = 19.3;
export const DESKTOP_TL_METRIC_MIN_WIDTH: number = 117;

@Component
export struct DesktopTimelineTaskMetrics {
  @Prop task?: DesktopTimelineTask = undefined;
  @Prop decimals: number = 2;

  @Builder
  private Metric(label: ResourceStr, value: string, id: string, help: boolean = false) {
    Column({ space: 6 }) {
      Row({ space: 2 }) {
        Text(label).fontSize(DESKTOP_TL_METRIC_LABEL_FONT).fontColor($r('sys.color.font_secondary'))
        if (help) {
          DesktopTimelineHelp({ label: $r('app.string.desktop_timeline_metric_weight_hint'),
            message: $r('app.string.desktop_timeline_metric_weight_hint'),
            buttonKey: 'desktopTimelineTaskWeightHelp', popupKey: 'desktopTimelineTaskWeightPopup' })
        }
      }.height(24)
      Text(value).fontSize(DESKTOP_TL_METRIC_VALUE_FONT).lineHeight(DESKTOP_TL_METRIC_VALUE_LINE)
        .fontWeight(FontWeight.Medium).key(id)
    }.padding(12).alignItems(HorizontalAlign.Start)
      .borderRadius(Radius.M).constraintSize({ minWidth: DESKTOP_TL_METRIC_MIN_WIDTH }).margin({ right: 8, bottom: 8 })
      .backgroundColor($r('app.color.desktop_surface_layer1'))
      .border({ width: 0.5, color: $r('app.color.desktop_hairline_l1') })
  }

  build() {
    Flex({ wrap: FlexWrap.Wrap }) {
      this.Metric($r('app.string.desktop_timeline_metric_progress'),
        desktopTimelinePercent(this.task?.progress ?? 0, this.decimals) + '%', 'desktopTimelineTaskProgressMetric')
      this.Metric($r('app.string.desktop_timeline_metric_weight'), desktopTimelineWeight(this.task?.share ?? 1),
        'desktopTimelineTaskWeightMetric', true)
      if (this.task !== undefined && this.task.children === 0) {
        this.Metric($r('app.string.desktop_timeline_metric_units'),
          this.task.unitsDone + ' / ' + this.task.unitsTotal, 'desktopTimelineTaskUnitsMetric')
      }
    }.width('100%')
  }
}
