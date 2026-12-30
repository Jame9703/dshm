/**
 * 手机待办历史详情卡。
 * 对齐 WebUI todo-diff-model：先给进度与相对上次清单的变化摘要，再列有变化的条目，
 * 未变化条目折叠。历史基线与复制文本由 todoHistory 计算，本卡只负责呈现，不读取当前 snap.todos。
 * 外层已提供 Scroll、标题与沉浸光感复制按钮，这里不重复。
 */
import type { TodoHistory, TodoHistoryRow } from './MobileTodoHistory';
import { Light } from './MobileTheme';

@Component
export struct MobileTodoHistoryCard {
  @Prop value: TodoHistory = { rows: [], unchanged: [], total: 0, done: 0, baseline: '', copy: '' };
  @State private showUnchanged: boolean = false;

  private baselineKnown(): boolean {
    return this.value.baseline === 'initial' || this.value.baseline === 'previous' ||
      this.value.baseline === 'unavailable';
  }

  private baselineLabel(): Resource {
    switch (this.value.baseline) {
      case 'initial': return $r('app.string.mobile_todo_history_baseline_initial');
      case 'unavailable': return $r('app.string.mobile_todo_history_baseline_unavailable');
      default: return $r('app.string.mobile_todo_history_baseline_previous');
    }
  }

  private addedCount(): number {
    let count: number = 0;
    for (const row of this.value.rows) {
      if (row.change === 'added') { count++; }
    }
    return count;
  }

  private updatedCount(): number {
    let count: number = 0;
    for (const row of this.value.rows) {
      if (row.change === 'updated' || row.change === 'moved') { count++; }
    }
    return count;
  }

  private removedCount(): number {
    let count: number = 0;
    for (const row of this.value.rows) {
      if (row.change === 'removed') { count++; }
    }
    return count;
  }

  private changeCount(): number {
    return this.addedCount() + this.updatedCount() + this.removedCount();
  }

  private progressPercent(): string {
    const total: number = this.value.total;
    if (total <= 0) { return '0%'; }
    const percent: number = Math.round(Math.max(0, Math.min(this.value.done, total)) * 100 / total);
    return percent.toString() + '%';
  }

  private isEmptyList(): boolean {
    return this.value.total === 0 && this.value.rows.length === 0 && this.value.unchanged.length === 0;
  }

  private emptyLabel(): Resource {
    return this.value.baseline === 'previous'
      ? $r('app.string.mobile_todo_history_no_changes') : $r('app.string.mobile_todo_history_empty');
  }

  private isKnownStatus(status: string): boolean {
    return status === 'completed' || status === 'in_progress' || status === 'pending';
  }

  private statusLabel(status: string): Resource {
    switch (status) {
      case 'completed': return $r('app.string.mobile_todo_history_status_completed');
      case 'in_progress': return $r('app.string.mobile_todo_history_status_in_progress');
      default: return $r('app.string.mobile_todo_history_status_pending');
    }
  }

  private statusColor(status: string): string {
    if (status === 'completed') { return Light.SUCCESS; }
    if (status === 'in_progress') { return Light.ACCENT; }
    return Light.TEXT_TERTIARY;
  }

  private showPreviousTransition(row: TodoHistoryRow): boolean {
    return row.change === 'updated' && row.previous.length > 0 && row.previous !== row.status &&
      this.isKnownStatus(row.previous);
  }

  private changeLabel(change: string): Resource {
    switch (change) {
      case 'added': return $r('app.string.mobile_todo_history_change_added');
      case 'updated': return $r('app.string.mobile_todo_history_change_updated');
      case 'moved': return $r('app.string.mobile_todo_history_change_moved');
      default: return $r('app.string.mobile_todo_history_change_removed');
    }
  }

  private changeColor(change: string): string {
    if (change === 'added') { return Light.SUCCESS; }
    if (change === 'removed') { return Light.DANGER; }
    return Light.ACCENT;
  }

  private changeSoft(change: string): string {
    if (change === 'added') { return Light.SUCCESS_SOFT; }
    if (change === 'removed') { return Light.DANGER_SOFT; }
    return Light.ACCENT_SOFT;
  }

  @Builder
  CountChip(label: Resource, tone: string, soft: string) {
    Text(label)
      .fontSize(12)
      .fontWeight(FontWeight.Medium)
      .fontColor(tone)
      .padding({ left: 8, right: 8, top: 3, bottom: 3 })
      .borderRadius(8)
      .backgroundColor(soft)
  }

  @Builder
  Summary() {
    Column({ space: 8 }) {
      Row({ space: 8 }) {
        if (this.value.total > 0) {
          Text($r('app.string.mobile_todo_history_progress', this.value.done, this.value.total))
            .fontSize(15)
            .fontWeight(FontWeight.Medium)
            .fontColor(Light.TEXT)
          Blank()
        }
        if (this.baselineKnown()) {
          Text(this.baselineLabel())
            .fontSize(12)
            .fontColor(Light.TEXT_SECONDARY)
        }
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)
      if (this.value.total > 0) {
        Stack({ alignContent: Alignment.Start }) {
          Row().width('100%').height(5).borderRadius(3).backgroundColor(Light.TRACK_BG)
          Row().width(this.progressPercent()).height(5).borderRadius(3).backgroundColor(Light.SUCCESS)
        }
        .width('100%')
        .height(5)
      }
      if (this.value.baseline !== 'unavailable' && (this.changeCount() > 0 || this.value.total > 0)) {
        if (this.changeCount() > 0) {
          Row({ space: 6 }) {
            if (this.addedCount() > 0) {
              this.CountChip($r('app.string.mobile_todo_history_added', this.addedCount()), Light.SUCCESS, Light.SUCCESS_SOFT)
            }
            if (this.updatedCount() > 0) {
              this.CountChip($r('app.string.mobile_todo_history_updated', this.updatedCount()), Light.ACCENT, Light.ACCENT_SOFT)
            }
            if (this.removedCount() > 0) {
              this.CountChip($r('app.string.mobile_todo_history_removed', this.removedCount()), Light.DANGER, Light.DANGER_SOFT)
            }
          }
          .width('100%')
        } else {
          Text($r('app.string.mobile_todo_history_no_changes'))
            .fontSize(12)
            .fontColor(Light.TEXT_SECONDARY)
        }
      }
    }
    .width('100%')
    .padding(12)
    .borderRadius(16)
    .backgroundColor(Light.SURFACE_ALT)
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  StatusIcon(row: TodoHistoryRow) {
    Row() {
      if (row.status === 'completed') {
        SymbolGlyph($r('sys.symbol.checkmark_circle'))
          .fontSize(20)
          .fontColor([row.change === 'removed' ? Light.TEXT_TERTIARY : Light.SUCCESS])
      } else if (row.status === 'in_progress') {
        Circle()
          .width(17)
          .height(17)
          .strokeWidth(3)
          .stroke(row.change === 'removed' ? Light.TEXT_TERTIARY : Light.ACCENT)
          .fill(row.change === 'removed' ? Color.Transparent : Light.ACCENT_SOFT)
      } else {
        Circle()
          .width(17)
          .height(17)
          .strokeWidth(1.5)
          .stroke(Light.TEXT_TERTIARY)
          .fill(Color.Transparent)
      }
    }
    .width(20)
    .height(24)
    .justifyContent(FlexAlign.Center)
  }

  @Builder
  HistoryRow(row: TodoHistoryRow) {
    Row({ space: 10 }) {
      this.StatusIcon(row)
      Column({ space: 3 }) {
        Text(row.content)
          .width('100%')
          .fontSize(15)
          .lineHeight(22)
          .fontColor(row.status === 'completed' || row.change === 'removed' ? Light.TEXT_SECONDARY : Light.TEXT)
          .decoration({
            type: row.change === 'removed' ? TextDecorationType.LineThrough : TextDecorationType.None,
            color: Light.TEXT_TERTIARY
          })
          .copyOption(CopyOptions.LocalDevice)
        if (this.showPreviousTransition(row)) {
          Row({ space: 4 }) {
            Text(this.statusLabel(row.previous))
              .fontSize(12)
              .fontColor(Light.TEXT_SECONDARY)
            Text($r('app.string.mobile_todo_history_arrow'))
              .fontSize(12)
              .fontColor(Light.TEXT_TERTIARY)
            Text(this.statusLabel(row.status))
              .fontSize(12)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.statusColor(row.status))
          }
          .alignItems(VerticalAlign.Center)
        } else if (row.change === 'added' || row.change === 'updated' ||
          row.change === 'moved' || row.change === 'removed') {
          Text(this.changeLabel(row.change))
            .fontSize(12)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.changeColor(row.change))
            .padding({ left: 6, right: 6, top: 1, bottom: 1 })
            .borderRadius(6)
            .backgroundColor(this.changeSoft(row.change))
        }
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start)
      if (!this.showPreviousTransition(row) && row.change !== 'removed') {
        Text(this.statusLabel(row.status))
          .fontSize(12)
          .lineHeight(22)
          .fontColor(this.statusColor(row.status))
      }
    }
    .width('100%')
    .alignItems(VerticalAlign.Top)
    .constraintSize({ minHeight: 42 })
    .padding({ left: 8, right: 8, top: 7, bottom: 7 })
    .borderRadius(12)
    .backgroundColor(row.status === 'in_progress' && row.change !== 'removed' ? Light.ACCENT_SOFT : Color.Transparent)
    .accessibilityGroup(true)
  }

  @Builder
  UnchangedSection() {
    Column({ space: 2 }) {
      Row({ space: 4 }) {
        SymbolGlyph($r('sys.symbol.chevron_right'))
          .fontSize(11)
          .fontColor([Light.TEXT_SECONDARY])
          .rotate({ angle: this.showUnchanged ? 90 : 0 })
        Text($r('app.string.mobile_todo_history_unchanged', this.value.unchanged.length))
          .fontSize(13)
          .fontWeight(FontWeight.Medium)
          .fontColor(Light.TEXT_SECONDARY)
      }
      .width('100%')
      .constraintSize({ minHeight: 44 })
      .padding({ left: 8, right: 8, top: 6, bottom: 6 })
      .borderRadius(12)
      .accessibilityGroup(true)
      .accessibilityDescription(this.showUnchanged ? $r('app.string.mobile_todo_history_collapse')
        : $r('app.string.mobile_todo_history_expand'))
      .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
      .onClick((): void => { this.showUnchanged = !this.showUnchanged; })
      if (this.showUnchanged) {
        ForEach(this.value.unchanged, (row: TodoHistoryRow, index: number) => {
          this.HistoryRow(row)
        }, (row: TodoHistoryRow, index: number): string => index + '|' + row.status + '|' + row.content)
      }
    }
    .width('100%')
    .padding(6)
    .borderRadius(16)
    .backgroundColor(Light.SURFACE_ALT)
    .alignItems(HorizontalAlign.Start)
  }

  build() {
    Column({ space: 10 }) {
      if (this.value.total > 0 || this.baselineKnown()) {
        this.Summary()
      }
      if (this.value.rows.length > 0) {
        Column({ space: 2 }) {
          ForEach(this.value.rows, (row: TodoHistoryRow, index: number) => {
            this.HistoryRow(row)
          }, (row: TodoHistoryRow, index: number): string =>
            index + '|' + row.change + '|' + row.status + '|' + row.previous + '|' + row.content)
        }
        .width('100%')
        .padding(6)
        .borderRadius(16)
        .backgroundColor(Light.SURFACE_ALT)
        .alignItems(HorizontalAlign.Start)
      }
      if (this.isEmptyList()) {
        Text(this.emptyLabel())
          .width('100%')
          .padding({ left: 14, right: 14, top: 16, bottom: 16 })
          .fontSize(14)
          .fontColor(Light.TEXT_SECONDARY)
          .textAlign(TextAlign.Center)
          .borderRadius(16)
          .backgroundColor(Light.SURFACE_ALT)
      }
      if (this.value.unchanged.length > 0) {
        this.UnchangedSection()
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }
}
