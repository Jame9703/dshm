import type { TerminalReceiptRow } from './MobileTerminalReceipt';
import { Light } from './MobileTheme';

/** A historical tool receipt is not a live terminal handle. */
@Component
export struct MobileTerminalReceiptCard {
  @Prop rows: TerminalReceiptRow[] = [];
  @Prop codeFamily: string = 'monospace';
  @Prop codeSize: number = 13;

  private badge(status: string): Resource {
    switch (status) {
      case 'started': return $r('app.string.chat_step_started');
      case 'running': return $r('app.string.chat_step_running');
      case 'exited': return $r('app.string.chat_step_exited');
      case 'closing': return $r('app.string.chat_step_closing');
      case 'signaled': return $r('app.string.chat_step_signaled');
      default: return $r('app.string.chat_step_closed');
    }
  }

  private tone(row: TerminalReceiptRow): string {
    if (row.status === 'running' || row.status === 'started') { return Light.SUCCESS; }
    if (row.status === 'closing' || (row.exit && row.exit !== '0' && row.exit !== 'null')) { return Light.WARNING; }
    return Light.TEXT_SECONDARY;
  }

  @Builder
  RecordLine(row: TerminalReceiptRow) {
    Column({ space: 4 }) {
      Row({ space: 8 }) {
        Text(row.name || row.id).fontColor(Light.TEXT).fontSize(14).fontWeight(500)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
        Text(this.badge(row.status)).fontSize(12).fontColor(this.tone(row))
      }.width('100%')
      Flex({ wrap: FlexWrap.Wrap }) {
        if (row.name && row.id) {
          Text(row.id).fontSize(12).fontColor(Light.TEXT_SECONDARY).margin({ right: 10 })
        }
        if (row.kind) {
          Text(row.kind).fontSize(12).fontColor(Light.TEXT_SECONDARY).margin({ right: 10 })
        }
        if (row.pid) {
          Text() {
            Span(row.status === 'signaled' ? $r('app.string.chat_step_group') : $r('app.string.chat_step_pid'))
            Span(' ' + row.pid)
          }.fontSize(12).fontColor(Light.TEXT_SECONDARY).margin({ right: 10 })
        }
        if (row.exit && row.exit !== 'null') {
          Text($r('app.string.mobile_run_code', row.exit)).fontSize(12).fontColor(Light.TEXT_SECONDARY).margin({ right: 10 })
        }
        if (row.signal && row.signal !== 'null') {
          Text(row.signal).fontSize(12).fontColor(Light.TEXT_SECONDARY)
        }
      }.width('100%')
      if (row.output.trim()) {
        Text(row.output.trimEnd()).fontSize(this.codeSize).fontFamily(this.codeFamily)
          .fontColor(Light.TEXT).maxLines(6).textOverflow({ overflow: TextOverflow.Ellipsis })
          .copyOption(CopyOptions.LocalDevice).wordBreak(WordBreak.BREAK_ALL)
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
              this.RecordLine(row)
            })
          }.width('100%')
        }.width('100%').constraintSize({ maxHeight: 260 }).scrollBar(BarState.Auto)
          .nestedScroll({ scrollForward: NestedScrollMode.SELF_FIRST, scrollBackward: NestedScrollMode.SELF_FIRST })
      }
    }.width('100%').padding({ left: 12, right: 12 }).alignItems(HorizontalAlign.Start)
      .borderRadius(14).clip(true).backgroundColor(Light.SURFACE_ALT)
  }
}
