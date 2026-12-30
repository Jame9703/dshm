import { MarkdownView } from './MarkdownView';
import { Light } from './MobileTheme';
import type { MobileWebResult, WebSourceRow } from './MobileWebResult';

@Component
export struct MobileWebCard {
  @Prop result: MobileWebResult;
  @State private expanded: number = -1;
  @Prop family: string = '';
  @Prop textSize: number = 14;
  open: (address: string) => void = (_address: string): void => {};

  private toggleSource(index: number): void {
    this.expanded = this.expanded === index ? -1 : index;
  }

  @Builder
  Source(row: WebSourceRow, index: number) {
    Column({ space: 5 }) {
      Row({ space: 8 }) {
        if (this.result.status > 0) {
          Text(this.result.status >= 400 ? $r('app.string.chat_web_failed') :
            this.result.status >= 300 ? $r('app.string.chat_web_moved') : $r('app.string.chat_web_loaded'))
            .fontSize(12).fontWeight(500)
            .fontColor(this.result.status >= 400 ? Light.DANGER : Light.SUCCESS)
        } else {
          Text(String(index + 1)).fontSize(12).fontColor(Light.TEXT_SECONDARY)
        }
        Text(row.domain || row.title).fontColor(Light.TEXT_SECONDARY).fontSize(12)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
        if (row.date) {
          Text(row.date).fontSize(12).fontColor(Light.TEXT_SECONDARY)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).constraintSize({ maxWidth: '40%' })
        }
        if (row.url) {
          SymbolGlyph($r('sys.symbol.arrow_up_right')).fontSize(13).fontColor([Light.ACCENT])
        }
      }.width('100%')
      Text(row.title).fontSize(this.textSize).fontFamily(this.family).fontWeight(500)
        .fontColor(row.url ? Light.ACCENT : Light.TEXT).width('100%')
        .maxLines(3).textOverflow({ overflow: TextOverflow.Ellipsis })
    }.width('100%').alignItems(HorizontalAlign.Start).padding({ top: 10, bottom: 5 })
    .accessibilityGroup(true)
    .onClick((): void => { if (row.url) { this.open(row.url); } })
    if (row.snippet) {
      Row({ space: 6 }) {
        Text(row.snippet).layoutWeight(1).fontSize(this.textSize).lineHeight(this.textSize + 6)
          .fontFamily(this.family).fontColor(Light.TEXT).copyOption(CopyOptions.LocalDevice)
          .maxLines(this.expanded === index ? 65536 : 2).textOverflow({ overflow: TextOverflow.Ellipsis })
          .onClick((): void => { this.toggleSource(index); })
        if (row.snippet.length > 36 || row.snippet.includes('\n')) {
          SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(11).fontColor([Light.TEXT_TERTIARY])
            .rotate({ angle: this.expanded === index ? -90 : 90 })
            .onClick((): void => { this.toggleSource(index); })
        }
      }.width('100%').padding({ bottom: 5 })
    }
  }

  build() {
    Column({ space: 4 }) {
      Scroll() {
        Column() {
          if (this.result.answer) {
            MarkdownView({ text: this.result.answer, textColor: Light.TEXT, secondaryColor: Light.TEXT_SECONDARY,
              accentColor: Light.ACCENT, codeBackground: Light.PRESS_BG, dividerColor: Light.HAIRLINE,
              bodySize: this.textSize, bodyFamily: this.family, onWebLink: this.open })
          }
          if (!this.result.answer && this.result.sources.length === 0) {
            Text($r('app.string.chat_web_empty')).fontColor(Light.TEXT_SECONDARY).fontSize(this.textSize)
          }
          ForEach(this.result.sources, (row: WebSourceRow, index: number) => {
            if (index > 0 || this.result.answer) {
              Divider().color(Light.HAIRLINE).margin({ top: 5 }).strokeWidth(0.6)
            }
            this.Source(row, index)
          })
        }.width('100%').alignItems(HorizontalAlign.Start)
      }.width('100%').constraintSize({ maxHeight: 324 }).scrollBar(BarState.Auto)
        .nestedScroll({ scrollForward: NestedScrollMode.SELF_FIRST, scrollBackward: NestedScrollMode.SELF_FIRST })
      if (this.result.truncated) {
        Text(this.result.status ? $r('app.string.chat_web_short') : $r('app.string.chat_web_more'))
          .fontColor(Light.TEXT_SECONDARY).fontSize(12)
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
      .padding({ left: 13, right: 13, top: 6, bottom: 9 }).borderRadius(15).backgroundColor(Light.SURFACE_ALT)
  }
}
