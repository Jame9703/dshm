import type { CommandRun } from './MobileAnsi';
import { runColor } from './MobileAnsi';
import { jobStatusLabel } from 'appstate';
import type { JobReceiptRow, MobileCommandResult } from './MobileCommandResult';
import { Light } from './MobileTheme';
import { WebUiGlyph, WebUiIcon } from './WebUiIcon';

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
  @Prop externalCopy: boolean = false;
  @Prop terminalTitle: string = '';
  @State private longLine: boolean = false;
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
    this.longLine = lines.some((line: string): boolean => line.length > 24 || /[^\x20-\x7e]/.test(line) && line.length > 12);
    this.hidden = lines.length > 12 ? lines.length - 8 : 0;
    this.head = this.hidden ? lines.slice(0, 4).join('\n') : text;
    this.tail = this.hidden ? lines.slice(-4).join('\n') : '';
  }

  private output(): string {
    const text = this.result.output;
    return text.endsWith('\n') ? text.slice(0, -1) : text;
  }

  private failedState(): boolean {
    return this.result.failed || this.result.jobState === 'failed';
  }

  /** 终端发送的等待状态；只按宿主给出的标记说明，推测不作为确定结果。 */
  private waitLabel(wait: string): ResourceStr {
    if (wait === 'stdin_read') { return $r('app.string.mobile_terminal_wait_stdin'); }
    if (wait === 'inferred_idle') { return $r('app.string.mobile_terminal_wait_idle'); }
    if (wait === 'timeout') { return $r('app.string.mobile_terminal_wait_timeout'); }
    if (wait === 'session_exit') { return $r('app.string.mobile_terminal_wait_exit'); }
    return '';
  }

  private waitTone(): string {
    const wait = this.result.terminalWait ?? '';
    if (this.result.exit || wait === 'session_exit') {
      return this.failedState() ? Light.DANGER : Light.TEXT_SECONDARY;
    }
    if (wait === 'timeout') { return Light.WARNING; }
    if (wait === 'stdin_read') { return Light.ACCENT; }
    return Light.TEXT_SECONDARY;
  }

  private status(): ResourceStr {
    if (this.result.jobState) { return jobStatusLabel(this.result.jobState); }
    if (this.result.terminalWait !== undefined) {
      if (this.result.exit || this.result.terminalWait === 'session_exit') { return $r('app.string.mobile_terminal_wait_exit'); }
      return this.waitLabel(this.result.terminalWait);
    }
    if (this.result.exit) {
      return this.failedState() ? $r('app.string.mobile_command_failure') : $r('app.string.mobile_command_success');
    }
    return this.terminalTitle || $r('app.string.mobile_run_session');
  }

  /** 成功时收起退出码；失败时保留退出码、信号或主机给出的失败详情。 */
  private failureDetail(): ResourceStr {
    if (this.result.jobState) {
      if (this.result.jobState !== 'failed') { return ''; }
      const text = (this.result.jobDetail ?? '').trim();
      const exit = /^exit code: (-?\d+)$/.exec(text);
      return exit ? $r('app.string.mobile_run_code', exit[1]) : text;
    }
    if (!this.result.failed) { return ''; }
    const exit = this.result.exit;
    if (exit === 'null' || exit === '') { return $r('app.string.mobile_run_no_exit'); }
    return /^-?\d+$/.test(exit) ? $r('app.string.mobile_run_code', exit) : $r('app.string.mobile_run_signal', exit);
  }

  private detail(): ResourceStr {
    if (this.result.terminalWait !== undefined) { return this.failedState() ? this.failureDetail() : ''; }
    if (this.failedState() || this.result.exit) { return this.failureDetail(); }
    if (this.result.range) {
      const match = /^0–(\d+) \/ (\d+)$/.exec(this.result.range);
      if (match && !this.result.truncated && match[1] === match[2]) {
        return $r('app.string.mobile_run_lines', match[1]);
      }
      return this.result.truncated ? $r('app.string.mobile_run_clipped', this.result.range) : this.result.range;
    }
    return '';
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

  private jobTone(state: string): string {
    if (state === 'running') { return Light.ACCENT; }
    if (state === 'completed') { return Light.SUCCESS; }
    if (state === 'failed') { return Light.DANGER; }
    if (state === 'finished') { return Light.TEXT_SECONDARY; }
    return Light.WARNING;
  }

  private jobBadge(state: string): ResourceStr {
    if (state === 'requested') { return $r('app.string.chat_job_requested'); }
    if (state === 'finished') { return $r('app.string.chat_job_finished'); }
    return jobStatusLabel(state);
  }

  /** 任务列表只给中文任务描述，不展示随机任务编号和工具英文名。 */
  private jobTitle(row: JobReceiptRow, index: number): ResourceStr {
    if (row.status === 'requested' || row.status === 'finished') {
      return $r('app.string.mobile_jobs_title');
    }
    return $r('app.string.mobile_tool_job_number', String(index + 1));
  }

  @Builder
  JobRows(rows: JobReceiptRow[]) {
    if (rows.length === 0) {
      Text($r('app.string.mobile_jobs_empty')).fontSize(13).fontColor(Light.TEXT_SECONDARY).padding(8)
    } else {
      Scroll() {
        Column() {
          ForEach(rows, (row: JobReceiptRow, index: number) => {
            if (index) { Divider().color(Light.HAIRLINE).strokeWidth(0.6) }
            Row({ space: 9 }) {
              Text(this.jobTitle(row, index)).fontSize(14).fontColor(Light.TEXT)
                .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
                .copyOption(CopyOptions.LocalDevice)
              Text(this.jobBadge(row.status)).fontSize(12).fontColor(this.jobTone(row.status))
            }.width('100%').padding({ top: 8, bottom: 8 }).constraintSize({ minHeight: 40 })
          })
        }.width('100%')
      }.width('100%').constraintSize({ maxHeight: 260 }).scrollBar(BarState.Auto)
        .nestedScroll({ scrollForward: NestedScrollMode.SELF_FIRST, scrollBackward: NestedScrollMode.SELF_FIRST })
    }
  }

  /** 终端发送的状态行：左侧为终端标题或输出，右侧为状态、失败详情和截断提示。 */
  @Builder
  WaitStatus() {
    Row({ space: 7 }) {
      Circle().width(7).height(7).fill(this.waitTone())
      Text(this.terminalTitle || $r('app.string.mobile_run_session')).fontSize(13).fontWeight(FontWeight.Medium)
        .fontColor(Light.TEXT).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1).copyOption(CopyOptions.LocalDevice)
      Text(this.status()).fontSize(13).fontWeight(FontWeight.Medium)
        .fontColor(this.failedState() ? Light.DANGER : Light.TEXT).maxLines(1)
      if (this.failedState()) {
        Text(this.detail()).fontSize(12).fontColor(Light.DANGER)
          .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis }).constraintSize({ maxWidth: '35%' })
      }
      if (this.result.truncated) {
        Text($r('app.string.mobile_run_truncated')).fontSize(12).fontColor(Light.WARNING).maxLines(1)
      }
    }.width('100%').constraintSize({ minHeight: 24 })
  }

  @Builder
  OutputBody() {
    if (this.result.terminalWait !== undefined) {
      this.WaitStatus()
    } else {
      Row({ space: 7 }) {
        Circle().width(7).height(7).fill(this.result.jobState ? this.jobTone(this.result.jobState) :
          (this.failedState() ? Light.DANGER : Light.SUCCESS))
        Text(this.status()).fontSize(13).fontWeight(FontWeight.Medium)
          .fontColor(this.failedState() ? Light.DANGER : Light.TEXT)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        Text(this.detail()).fontSize(12)
          .fontColor(this.failedState() ? Light.DANGER : Light.TEXT_TERTIARY)
          .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
      }.width('100%').constraintSize({ minHeight: 24 })
    }
    if (!this.externalCopy && this.result.command.trim()) {
      Text(this.result.command.trimEnd()).fontFamily(this.codeFamily).fontSize(12)
        .lineHeight(18).fontColor(Light.TEXT_TERTIARY).maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis }).copyOption(CopyOptions.LocalDevice)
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
      if (!this.externalCopy || this.longLine || this.result.repeated) {
        Row({ space: 4 }) {
          if (this.result.repeated) {
            Text($r('app.string.mobile_run_duplicate')).fontSize(12).fontColor(Light.TEXT_TERTIARY)
              .layoutWeight(1).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          } else {
            Blank()
          }
          if (this.longLine) {
            Button(this.wrapped ? $r('app.string.chat_code_scroll') : $r('app.string.chat_code_wrap'))
              .fontSize(12).fontColor(this.wrapped ? Light.TEXT_SECONDARY : Light.ACCENT)
              .padding({ left: 5, right: 5 }).height(36).backgroundColor(Color.Transparent)
              .focusOnTouch(false).onClick((): void => { this.wrapped = !this.wrapped; })
          }
          if (!this.externalCopy) {
            Button({ type: ButtonType.Capsule }) {
              Row({ space: 3 }) {
                WebUiIcon({ glyph: WebUiGlyph.COPY, iconSize: 14, color: Light.ACCENT })
                Text($r('app.string.mobile_tool_copy_result')).fontSize(12).fontColor(Light.ACCENT)
              }
            }.id('mobile-command-copy').height(36).padding({ left: 8, right: 8 })
              .backgroundColor(Light.ACCENT_SOFT).focusOnTouch(false)
              .accessibilityText($r('app.string.mobile_tool_copy_result'))
              .onClick((): void => { this.copy(this.result.output); })
          }
        }.width('100%').constraintSize({ minHeight: 36 })
      }
    } else {
      Text(this.result.jobState ? $r('app.string.chat_job_empty') : $r('app.string.mobile_run_empty'))
        .fontSize(13).fontColor(Light.TEXT_SECONDARY)
    }
    if (this.result.jobState && this.result.truncated) {
      Text($r('app.string.chat_job_truncated')).fontSize(12).fontColor(Light.WARNING)
    }
  }

  build() {
    Column({ space: 8 }) {
      if (this.result.jobs !== undefined) {
        this.JobRows(this.result.jobs)
      } else {
        this.OutputBody()
      }
    }
    .padding({ left: 12, right: 10, top: 8, bottom: 10 })
    .alignItems(HorizontalAlign.Start).width('100%').borderRadius(14).clip(true)
    .backgroundColor(Light.SURFACE_ALT)
  }
}