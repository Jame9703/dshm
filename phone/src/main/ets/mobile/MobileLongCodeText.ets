import { text as graphicsText } from '@kit.ArkGraphics2D';
import { LengthMetrics, UIContext } from '@kit.ArkUI';
import { taskpool } from '@kit.ArkTS';
import { longCodeRuns } from './MobileCodeSyntax';
import type { CodeRun } from './MobileCodeSyntax';

// LayoutManager measures UTF-16 ranges in physical pixels, including wrapped lines.
export function textHitTop(ui: UIContext, controller: TextController, source: string,
  start: number, line: number): number {
  if (start < 0 || start >= source.length) { return -1; }
  try {
    const end = start + ((source.codePointAt(start) ?? 0) > 0xffff ? 2 : 1);
    const boxes = controller.getLayoutManager().getRectsForRange({ start: start, end: end },
      graphicsText.RectWidthStyle.TIGHT, graphicsText.RectHeightStyle.TIGHT);
    if (!boxes.length) { return -1; }
    const box = boxes[0].rect;
    const y = ui.px2vp((box.top + box.bottom) / 2) - line / 2;
    return Number.isFinite(y) ? Math.max(0, y) : -1;
  } catch (_err) { return -1; }
}

export function codeColor(kind: string, dark: boolean, foreground: string): string {
  switch (kind) {
    case 'keyword': return dark ? '#FAA2C1' : '#AE2258';
    case 'number':
    case 'constant': return dark ? '#4DABF7' : '#1768AA';
    case 'property':
    case 'type': return dark ? '#74C0FC' : '#185F9E';
    case 'function': return dark ? '#B197FC' : '#6741D9';
    case 'string':
    case 'added': return dark ? '#69DB7C' : '#227837';
    case 'removed': return dark ? '#FF9999' : '#B62432';
    case 'comment': return dark ? '#ADB5BD' : '#626B76';
    default: return foreground;
  }
}

@Concurrent
function tokenizeLongCode(text: string, info: string): CodeRun[] {
  return longCodeRuns(text, info);
}

// One native Text keeps selection offsets, wrapping and accessibility stable across styles.
// MarkdownView keys the enclosing block by content revision and font size.
@Component
export struct MobileLongCodeText {
  @Prop source: string = '';
  @Prop info: string = '';
  @Prop horizontal: boolean = false;
  @Prop matchId: string = '';
  @Prop matchOffset: number = -1;
  @State private hitTop: number = -1;
  @Prop codeSize: number = 13;
  @Prop line: number = 20;
  @Prop @Watch('invalidateStyle') family: string = 'monospace';
  @Prop @Watch('invalidateStyle') foreground: string = '';
  @Prop @Watch('invalidateStyle') dark: boolean = false;
  menu: EditMenuOptions = {
    onCreateMenu: (items: TextMenuItem[]): TextMenuItem[] => items,
    onMenuItemClick: (_item: TextMenuItem, _range: TextRange): boolean => false
  };
  private controller: TextController = new TextController();
  private job?: taskpool.Task;
  private painted: boolean = false;
  private visible: boolean = false;
  private attempted: boolean = false;
  private runs: CodeRun[] = [];

  aboutToDisappear(): void {
    this.visible = false;
    this.painted = false;
    if (this.job) {
      try { taskpool.cancel(this.job); } catch (_err) { /* Already complete. */ }
      this.job = undefined;
    }
    this.runs = [];
    this.attempted = false;
  }

  private async highlight(): Promise<void> {
    if (!this.visible || this.attempted || this.job) { return; }
    const source = this.source;
    const info = this.info;
    this.attempted = true;
    try {
      const job = new taskpool.Task(tokenizeLongCode, source, info);
      this.job = job;
      const result = await taskpool.execute(job);
      if (job !== this.job) { return; }
      this.job = undefined;
      if (this.source !== source || this.info !== info || !Array.isArray(result)) { return; }
      this.runs = result;
      this.paint();
    } catch (_err) {
      // The plain source is already rendered even when the worker is unavailable.
    }
  }

  private invalidateStyle(): void {
    this.painted = false;
    this.paint();
  }

  private paint(): void {
    if (this.painted) { return; }
    if (!this.visible || !this.runs.length) { return; }
    try {
      const styles: StyleOptions[] = [];
      const fonts = new Map<string, TextStyle>();
      let offset = 0;
      for (const run of this.runs) {
        if (!run.text.length || !this.source.startsWith(run.text, offset)) { return; }
        let style = fonts.get(run.kind);
        if (style === undefined) {
          style = new TextStyle({ fontSize: LengthMetrics.fp(this.codeSize), fontFamily: this.family,
            fontColor: codeColor(run.kind, this.dark, this.foreground) });
          fonts.set(run.kind, style);
        }
        styles.push({ start: offset, length: run.text.length, styledKey: StyledStringKey.FONT, styledValue: style });
        offset += run.text.length;
      }
      if (offset !== this.source.length) { return; }
      styles.push({ start: 0, length: offset, styledKey: StyledStringKey.LINE_HEIGHT,
        styledValue: new LineHeightStyle(LengthMetrics.vp(this.line)) });
      this.controller.setStyledString(new StyledString(this.source, styles));
      this.painted = true;
    } catch (_err) { /* Leave the plain text in place. */ }
  }

  private measureHit(): void {
    if (this.matchId) {
      this.hitTop = textHitTop(this.getUIContext(), this.controller, this.source, this.matchOffset, this.line);
    }
  }

  build() {
    if (this.matchOffset >= 0 && this.matchId) {
      Stack({ alignContent: Alignment.TopStart }) {
        this.SourceText()
        if (this.hitTop >= 0) {
          Row()
            .id('reply-content-line-' + this.matchId)
            .width('100%').height(this.line)
            .position({ x: 0, y: this.hitTop })
            .borderRadius(5)
            .backgroundColor('#435E97FF')
            .hitTestBehavior(HitTestMode.None)
        }
      }
      .width(this.horizontal ? undefined : '100%')
      .onAreaChange((): void => { if (this.hitTop < 0) { this.measureHit(); } })
    } else {
      this.SourceText()
    }
  }

  @Builder
  SourceText() {
    Text(this.source, { controller: this.controller })
      .fontSize(this.codeSize)
      .fontFamily(this.family)
      .fontColor(this.foreground)
      .lineHeight(this.line)
      .width(this.horizontal ? undefined : '100%')
      .textAlign(TextAlign.Start)
      .copyOption(CopyOptions.LocalDevice)
      .editMenuOptions(this.menu)
      .onVisibleAreaChange([0], (visible: boolean): void => {
        this.visible = visible;
        if (visible && this.info) {
          if (this.runs.length) { this.paint(); }
          else { this.highlight(); }
        }
      })
  }
}
