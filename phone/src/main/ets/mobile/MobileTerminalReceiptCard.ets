import type { TerminalReceiptRow } from './MobileTerminalReceipt';
import { Light } from './MobileTheme';

/** A historical tool receipt is not a live terminal handle. */
@Component
export struct MobileTerminalReceiptCard {
  @Prop rows: TerminalReceiptRow[] = [];
  tabTitle?: (index: number) => string;
  canView: (index: number) => boolean = (_index: number): boolean => true;
  onView?: (index: number) => void;

  private badge(status: string): Resource {
    switch (status) {
      case 'started': return $r('app.string.chat_step_started');
      case 'running': return $r('app.string.chat_step_running');
      case 'exited': return $r('app.string.chat_step_exited');
      case 'closing': return $r('app.string.chat_step_closing');
      case 'signaled': return $r('app.string.chat_step_signaled');
      case 'busy': return $r('app.string.mobile_terminal_was_busy');
      case 'idle': return $r('app.string.mobile_terminal_was_idle');
      case 'unknown': return $r('app.string.mobile_terminal_was_unknown');
      default: return $r('app.string.chat_step_closed');
    }
  }

  private tone(row: TerminalReceiptRow): string {
    if (row.status === 'running' || row.status === 'started' || row.status === 'busy') { return Light.SUCCESS; }
    if (row.status === 'closing' || (row.exit && row.exit !== '0' && row.exit !== 'null')) { return Light.WARNING; }
    return Light.TEXT_SECONDARY;
  }

  private title(row: TerminalReceiptRow, index: number): ResourceStr {
    const label = this.tabTitle?.(index);
    if (label) return label;
    if (row.name) { return row.name; }
    const number = /^(?:pty|term)-(\d{1,8})$/.exec(row.id);
    if (number) { return $r('app.string.mobile_terminal_number', number[1]); }
    return this.rows.length > 1 ? $r('app.string.mobile_terminal_number', (index + 1).toString()) :
      $r('app.string.mobile_terminal_default_title');
  }

  @Builder
  RecordLine(row: TerminalReceiptRow, index: number) {
    Column({ space: 4 }) {
      Row({ space: 8 }) {
        Text(this.title(row, index)).fontColor(Light.TEXT).fontSize(14).fontWeight(500)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
        Text(this.badge(row.status)).fontSize(12).fontColor(this.tone(row))
        if (this.onView && this.canView(index)) {
          SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(12).fontColor([Light.TEXT_TERTIARY])
        }
      }.width('100%')
      if (row.status === 'running' && row.control) {
        Text(row.control === 'agent' ? $r('app.string.mobile_terminal_was_agent') :
          $r('app.string.mobile_terminal_was_user')).fontSize(12).fontColor(Light.TEXT_SECONDARY)
      }
      if (row.output.trim()) {
        Text(row.output).fontFamily('monospace').fontSize(13).lineHeight(20).fontColor(Light.TEXT)
          .width('100%').wordBreak(WordBreak.BREAK_ALL).copyOption(CopyOptions.LocalDevice)
      }
    }.width('100%').alignItems(HorizontalAlign.Start).padding({ top: 9, bottom: 9 })
  }

  build() {
    Column() {
      if (this.rows.length === 0) {
        Text($r('app.string.chat_step_empty')).fontSize(13).fontColor(Light.TEXT_SECONDARY).padding(10)
      } else {
        Scroll() {
          Column() {
            ForEach(this.rows, (row: TerminalReceiptRow, index: number) => {
              if (index > 0) { Divider().color(Light.HAIRLINE).strokeWidth(0.6) }
              if (this.onView && this.canView(index)) {
                Row() {
                  this.RecordLine(row, index)
                }.width('100%').constraintSize({ minHeight: 44 }).borderRadius(12)
                  .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
                  .accessibilityGroup(true).accessibilityDescription($r('app.string.mobile_terminal_view'))
                  .onClick((): void => { this.onView?.(index); })
              } else {
                this.RecordLine(row, index)
              }
            })
          }.width('100%')
        }.width('100%').constraintSize({ maxHeight: 260 }).scrollBar(BarState.Auto)
          .nestedScroll({ scrollForward: NestedScrollMode.SELF_FIRST, scrollBackward: NestedScrollMode.SELF_FIRST })
      }
    }.width('100%').padding({ left: 12, right: 12 }).alignItems(HorizontalAlign.Start)
      .borderRadius(14).clip(true).backgroundColor(Light.SURFACE_ALT)
  }
}
