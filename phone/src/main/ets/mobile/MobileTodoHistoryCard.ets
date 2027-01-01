/** Read-only snapshot. Keep changes and the ordered list on the same sheet. */
import type { TodoHistory, TodoHistoryRow } from './MobileTodoHistory';
import { Light } from './MobileTheme';

@Component
export struct MobileTodoHistoryCard {
  @Prop value: TodoHistory = {
    rows: [], unchanged: [], ordered: [], total: 0, done: 0, baseline: '', copy: '', currentCopy: ''
  };
  @Prop full: boolean = false;

  private progressPercent(): string {
    if (!this.value.total) return '0%';
    return Math.round(this.value.done * 100 / this.value.total).toString() + '%';
  }

  private statusLabel(status: string): Resource {
    if (status === 'completed') return $r('app.string.mobile_todo_history_status_completed');
    if (status === 'in_progress') return $r('app.string.mobile_todo_history_status_in_progress');
    return $r('app.string.mobile_todo_history_status_pending');
  }

  private statusColor(status: string): string {
    if (status === 'completed') return Light.SUCCESS;
    if (status === 'in_progress') return Light.ACCENT;
    return Light.TEXT_SECONDARY;
  }

  private visibleRows(): TodoHistoryRow[] {
    return this.full || this.value.baseline !== 'previous' ? this.value.ordered : this.value.rows;
  }

  @Builder
  Summary() {
    Column({ space: 8 }) {
      Row({ space: 8 }) {
        Text($r('app.string.mobile_todo_history_progress', this.value.done, this.value.total))
          .fontSize(15).fontWeight(FontWeight.Medium).fontColor(Light.TEXT)
          .layoutWeight(1)
        if (this.value.baseline === 'previous') {
          if (this.full) {
            Text($r('app.string.mobile_todo_history_all')).fontSize(12).fontColor(Light.TEXT_SECONDARY)
          } else if (this.value.unchanged.length > 0) {
            Text($r('app.string.mobile_todo_history_unchanged', this.value.unchanged.length))
              .fontSize(12).fontColor(Light.TEXT_SECONDARY)
          } else {
            Text($r('app.string.mobile_todo_history_baseline_previous')).fontSize(12).fontColor(Light.TEXT_SECONDARY)
          }
        } else {
          Text(this.value.baseline === 'unavailable' ? $r('app.string.mobile_todo_history_baseline_unavailable') :
            $r('app.string.mobile_todo_history_baseline_initial')).fontSize(12).fontColor(Light.TEXT_SECONDARY)
        }
      }.width('100%')
      if (this.value.total > 0) {
        Stack({ alignContent: Alignment.Start }) {
          Row().width('100%').height(4).borderRadius(2).backgroundColor(Light.TRACK_BG)
          Row().width(this.progressPercent()).height(4).borderRadius(2).backgroundColor(Light.SUCCESS)
        }.width('100%').height(4)
      }
    }.width('100%').alignItems(HorizontalAlign.Start).padding({ left: 6, right: 6, bottom: 4 })
  }

  @Builder
  StatusIcon(row: TodoHistoryRow) {
    Row() {
      if (row.change === 'removed') {
        SymbolGlyph($r('sys.symbol.minus_circle')).fontSize(19).fontColor([Light.TEXT_TERTIARY])
      } else if (row.status === 'completed') {
        SymbolGlyph($r('sys.symbol.checkmark_circle')).fontSize(19).fontColor([Light.SUCCESS])
      } else {
        Circle().width(16).height(16).strokeWidth(row.status === 'in_progress' ? 3 : 1.5)
          .stroke(row.status === 'in_progress' ? Light.ACCENT : Light.TEXT_TERTIARY)
          .fill(row.status === 'in_progress' ? Light.ACCENT_SOFT : Color.Transparent)
      }
    }.width(20).height(22).justifyContent(FlexAlign.Center)
    .accessibilityText(this.statusLabel(row.status))
  }

  @Builder
  HistoryRow(row: TodoHistoryRow) {
    Row({ space: 9 }) {
      this.StatusIcon(row)
      Text(row.content)
        .layoutWeight(1).fontSize(15).lineHeight(22)
        .fontColor(row.change === 'removed' || row.status === 'completed' ? Light.TEXT_SECONDARY : Light.TEXT)
        .decoration({ type: row.change === 'removed' ? TextDecorationType.LineThrough : TextDecorationType.None,
          color: Light.TEXT_TERTIARY })
        .copyOption(CopyOptions.LocalDevice)
      if (row.change === 'updated') {
        Row({ space: 4 }) {
          Text(this.statusLabel(row.previous)).fontSize(12).fontColor(Light.TEXT_SECONDARY)
          Text($r('app.string.mobile_todo_history_arrow')).fontSize(12).fontColor(Light.TEXT_TERTIARY)
          Text(this.statusLabel(row.status)).fontSize(12).fontColor(this.statusColor(row.status))
        }.constraintSize({ maxWidth: '55%' })
      } else if (row.change === 'moved') {
        Text(row.fromIndex && row.toIndex && row.fromIndex !== row.toIndex ?
          $r('app.string.mobile_todo_history_position', row.fromIndex, row.toIndex) :
          $r('app.string.mobile_todo_history_change_moved'))
          .fontSize(12).fontColor(Light.ACCENT).constraintSize({ maxWidth: '48%' })
      } else if (row.change === 'removed') {
        Text($r('app.string.mobile_todo_history_change_removed')).fontSize(12).fontColor(Light.TEXT_SECONDARY)
      } else if (row.change === 'added') {
        Text($r('app.string.mobile_todo_history_change_added')).fontSize(12).fontColor(Light.SUCCESS)
      } else {
        Text(this.statusLabel(row.status)).fontSize(12).fontColor(this.statusColor(row.status))
      }
    }.width('100%').constraintSize({ minHeight: 42 })
    .padding({ left: 10, right: 10, top: 8, bottom: 8 })
    .borderRadius(12)
    .backgroundColor(row.status === 'in_progress' && row.change !== 'removed' ? Light.ACCENT_SOFT : Color.Transparent)
    .accessibilityGroup(true)
  }

  build() {
    Column({ space: 8 }) {
      this.Summary()
      Column({ space: 2 }) {
        if (this.visibleRows().length === 0) {
          Text(!this.full && this.value.baseline === 'previous' ? $r('app.string.mobile_todo_history_no_changes') :
            $r('app.string.mobile_todo_history_empty'))
            .width('100%').padding(16).fontSize(14).fontColor(Light.TEXT_SECONDARY).textAlign(TextAlign.Center)
        } else {
          ForEach(this.visibleRows(), (row: TodoHistoryRow) => {
            this.HistoryRow(row)
          }, (row: TodoHistoryRow, index: number): string =>
            index + '|' + row.change + '|' + row.status + '|' + row.previous + '|' + row.content)
        }
      }.width('100%').padding(5).borderRadius(16).backgroundColor(Light.SURFACE_ALT)
    }.width('100%').alignItems(HorizontalAlign.Start)
  }
}
