import type { CommandRun, MobileCommandResult } from './MobileCommandResult';
import { Light, isNativeDark } from './MobileTheme';
import { WebUiGlyph, WebUiIcon } from './WebUiIcon';

function runColor(code: number): string {
  if (!code) { return Light.TEXT; }
  switch (code % 10) {
    case 0: return Light.TEXT_SECONDARY;
    case 1: return Light.DANGER;
    case 2: return Light.SUCCESS;
    case 3: return Light.WARNING;
    case 4: return Light.ACCENT;
    case 5: return isNativeDark() ? '#D9A3FF' : '#8939AD';
    case 6: return isNativeDark() ? '#66D5EA' : '#006E82';
    default: return Light.TEXT;
  }
}

// Slice by the same UTF-16 offsets as the plain, folded output, including partial runs.
function runWindow(runs: CommandRun[], start: number, length: number): CommandRun[] {
  const out: CommandRun[] = [];
  let offset = 0;
  for (const run of runs) {
    if (offset >= start + length) { break; }
    const end = offset + run.text.length;
    if (end > start) {
      out.push({ text: run.text.slice(Math.max(0, start - offset), start + length - offset),
        color: run.color, bold: run.bold });
    }
    offset = end;
  }
  return out;
}

/** 不把命令、路径、退出状态和展示用的折叠提示混入复制结果。 */
@Component
export struct MobileCommandCard {
  @Prop @Watch('reset') result: MobileCommandResult;
  @Prop codeFamily: string = 'monospace';
  @Prop codeSize: number = 13;
  copy: (text: string) => void = (_text: string): void => {};
  @State private expanded: boolean = false;
  @State private head: string = '';
  @State private tail: string = '';
  @State private hidden: number = 0;
  @State private wrapped: boolean = true;

  aboutToAppear(): void { this.reset(); }

  private reset(): void {
    this.expanded = false;
    this.wrapped = true;
    const text = this.output();
    const lines = text.split('\n');
    this.hidden = lines.length > 12 ? lines.length - 8 : 0;
    this.head = this.hidden ? lines.slice(0, 4).join('\n') : text;
    this.tail = this.hidden ? lines.slice(-4).join('\n') : '';
  }

  private output(): string {
    const text = this.result.output;
    return text.endsWith('\n') ? text.slice(0, -1) : text;
  }

  private prompt(): string {
    const path = this.result.cwd.replace(/[\\/]+$/, '');
    return path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);
  }

  private status(): ResourceStr {
    if (this.result.range) {
      return this.result.truncated ? $r('app.string.mobile_run_clipped', this.result.range) : this.result.range;
    }
    if (this.result.exit === 'null') { return $r('app.string.mobile_run_no_exit'); }
    if (!this.result.exit) { return $r('app.string.mobile_run_session'); }
    return /^-?\d+$/.test(this.result.exit) ? $r('app.string.mobile_run_code', this.result.exit) :
      $r('app.string.mobile_run_signal', this.result.exit);
  }

  @Builder
  Code(value: string, offset: number) {
    if (this.result.runs && value.length) {
      Text() {
        ForEach(runWindow(this.result.runs, offset, value.length), (run: CommandRun) => {
          Span(run.text).fontColor(runColor(run.color))
            .fontWeight(run.bold ? FontWeight.Bold : FontWeight.Normal)
        })
      }
      .fontFamily(this.codeFamily).fontSize(this.codeSize).lineHeight(this.codeSize + 7)
      .wordBreak(WordBreak.BREAK_ALL).copyOption(CopyOptions.LocalDevice)
    } else {
      Text(value)
        .fontFamily(this.codeFamily).fontSize(this.codeSize).lineHeight(this.codeSize + 7)
        .fontColor(Light.TEXT).wordBreak(WordBreak.BREAK_ALL).copyOption(CopyOptions.LocalDevice)
    }
  }

  @Builder
  Lines(value: string, offset: number) {
    if (this.wrapped) {
      this.Code(value, offset)
    } else {
      Scroll() {
        this.Code(value, offset)
      }
      .scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Auto).width('100%').align(Alignment.Start)
    }
  }

  build() {
    Column({ space: 8 }) {
      Row({ space: 6 }) {
        Circle().width(7).height(7).fill(this.result.failed ? Light.DANGER : Light.SUCCESS)
        Text(this.status()).fontSize(12).fontWeight(500)
          .fontColor(this.result.failed ? Light.DANGER : Light.TEXT_SECONDARY)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).constraintSize({ maxWidth: '48%' })
        Text(this.prompt()).fontSize(12).fontColor(Light.TEXT_TERTIARY).maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
        if (this.result.output.trim()) {
          Button(this.wrapped ? $r('app.string.chat_code_scroll') : $r('app.string.chat_code_wrap'))
            .fontSize(12).fontColor(this.wrapped ? Light.TEXT_SECONDARY : Light.ACCENT)
            .padding({ left: 5, right: 5 }).height(36).backgroundColor(Color.Transparent)
            .focusOnTouch(false).onClick((): void => { this.wrapped = !this.wrapped; })
          Button({ type: ButtonType.Circle }) {
            WebUiIcon({ glyph: WebUiGlyph.COPY, iconSize: 16, color: Light.TEXT_SECONDARY })
          }.id('mobile-command-copy').width(36).height(36).backgroundColor(Color.Transparent)
            .focusOnTouch(false).accessibilityText($r('app.string.mobile_run_copy'))
            .onClick((): void => { this.copy(this.result.output); })
        }
      }.width('100%').constraintSize({ minHeight: 32 })
      if (this.result.command.trim()) {
        Text('$ ' + this.result.command.trimEnd()).fontFamily(this.codeFamily).fontSize(this.codeSize)
          .lineHeight(this.codeSize + 7).fontColor(Light.ACCENT).wordBreak(WordBreak.BREAK_ALL)
          .copyOption(CopyOptions.LocalDevice)
      }
      if (this.result.output.trim()) {
        Divider().color(Light.HAIRLINE).strokeWidth(0.7)
        if (this.hidden && this.expanded) {
          Scroll() {
            Column() {
              this.Lines(this.output(), 0)
            }.width('100%').alignItems(HorizontalAlign.Start)
          }.width('100%').constraintSize({ maxHeight: 335 }).scrollBar(BarState.Auto)
            .nestedScroll({ scrollForward: NestedScrollMode.SELF_FIRST, scrollBackward: NestedScrollMode.SELF_FIRST })
        } else {
          this.Lines(this.head, 0)
        }
        if (this.hidden) {
          Button(this.expanded ? $r('app.string.mobile_run_collapse') :
            $r('app.string.mobile_run_expand', String(this.hidden)))
            .width('100%').height(36).fontSize(13).fontColor(Light.ACCENT)
            .backgroundColor(Color.Transparent).onClick((): void => { this.expanded = !this.expanded; })
          if (!this.expanded) { this.Lines(this.tail, this.output().length - this.tail.length) }
        }
        if (this.result.repeated) {
          Text($r('app.string.mobile_run_duplicate')).fontSize(12).fontColor(Light.TEXT_TERTIARY)
        }
      } else {
        Text($r('app.string.mobile_run_empty')).fontSize(13).fontColor(Light.TEXT_SECONDARY)
      }
    }
    .padding({ left: 12, right: 10, top: 5, bottom: 12 })
    .alignItems(HorizontalAlign.Start).width('100%').borderRadius(14).clip(true)
    .backgroundColor(Light.SURFACE_ALT)
  }
}
