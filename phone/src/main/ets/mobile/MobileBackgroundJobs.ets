import { visibleOutput, commandRuns } from './MobileCommandResult';
import { runColor } from './MobileAnsi';
import type { CommandRun } from './MobileAnsi';
import { MobileSheetActions } from './MobileSheetActions';
import { jobDurationTitle, jobIsLive, jobStatusLabel, jobTickerNeeded, orderedJobs } from 'appstate';
import type { JobOutput, SessionJob } from 'appstate';
import { actionButtonMaterial, copyText, immersiveMaterialSupported } from 'platform';
import { Light, accentTint } from './MobileTheme';
import { maskedDisplay } from './MobileSecretDisplay';
import { WebUiGlyph, WebUiIcon } from './WebUiIcon';

function statusColor(status: string): string {
  if (status === 'running') { return Light.ACCENT; }
  if (status === 'completed') { return Light.SUCCESS; }
  if (status === 'killed' || status === 'stopping') { return Light.WARNING; }
  return Light.DANGER;
}

export function jobIdentity(row: SessionJob): string {
  return JSON.stringify([row.jobScope, row.id, row.owner, row.kind, row.startedAt]);
}

/** 列表与详情里的命令标签、状态细节、输出均只在展示/复制时脱敏，不改写模型数据。 */
export function jobDisplayLabel(job: SessionJob): string {
  return maskedDisplay(job.label.trim().length > 0 ? job.label : job.kind);
}

/** 独立复制入口只复制任务标签（bash 命令）；空标签不提供复制，避免把类型名当命令。 */
export function jobCopyLabel(job: SessionJob): string {
  return job.label.trim().length > 0 ? maskedDisplay(job.label) : '';
}

export function jobHasDetail(job: SessionJob): boolean {
  return (job.progress !== undefined && job.progress.length > 0)
    || (job.detail !== undefined && job.detail.length > 0 && job.detail !== 'exit code: ' + job.exitCode);
}

export function jobDisplayDetail(job: SessionJob): string {
  if (!jobHasDetail(job)) { return ''; }
  const raw: string = job.progress !== undefined && job.progress.length > 0 ? job.progress : (job.detail ?? '');
  return maskedDisplay(raw);
}

/** 与 .52 TerminalBlock 的 copyText={job.label} 对齐：输出单独复制，只取当前可见且脱敏后的文本。 */
function jobRawOutput(output: JobOutput | undefined, showBoth: boolean): string {
  const data: string = output?.text ?? '';
  const visible: string = output?.duplicateChannel && !showBoth ? data.slice(0, data.length / 2) : data;
  return visible;
}

export function jobOutputCopy(output: JobOutput | undefined, showBoth: boolean): string {
  const visible = jobRawOutput(output, showBoth);
  return visibleOutput(visible);
}

function clockPart(n: number): string {
  return n < 10 ? '0' + String(n) : String(n);
}

function jobStamp(time: Date, includeDate: boolean): string {
  const day = includeDate ? clockPart(time.getMonth() + 1) + '/' + clockPart(time.getDate()) + ' ' : '';
  return day + clockPart(time.getHours()) + ':' + clockPart(time.getMinutes()) + ':' + clockPart(time.getSeconds());
}

export function jobTimeRange(job: SessionJob): string {
  const start = new Date(job.startedAt);
  if (!Number.isFinite(start.getTime()) || job.startedAt <= 0) { return ''; }
  const first = jobStamp(start, true);
  if (job.finishedAt === undefined || job.finishedAt < job.startedAt || jobIsLive(job)) { return first; }
  const end = new Date(job.finishedAt);
  if (!Number.isFinite(end.getTime())) { return first; }
  return first + ' – ' + jobStamp(end, start.toDateString() !== end.toDateString());
}

function outputErrorLabel(error: string): Resource {
  if (error === 'denied') { return $r('app.string.mobile_jobs_read_denied'); }
  if (error === 'not-found') { return $r('app.string.mobile_jobs_missing'); }
  return $r('app.string.mobile_jobs_stream_error');

}

export interface JobCopyTicket {
  text: string;
  token: number;
  kind: string;
  target: string;
  mode: string;
}

/**
 * 复制入口的纯逻辑守卫：把 mounted/active、currentJob 身份、输出切换代次收在一处，
 * 供异步复制回调判断是否已过期，避免切换输出或离开页面后弹出旧提示。
 */
export class JobCopyGuard {
  private mounted: boolean = false;
  private active: boolean = false;
  private rows: SessionJob[] = [];
  private outputJob: string = '';
  private outputMode: string = 'fold';
  private outputKey: string = '';
  private token: number = 0;
  private life: number = 0;

  update(rows: SessionJob[], active: boolean, mounted: boolean): void {
    const before: boolean = this.ready();
    this.rows = rows;
    this.active = active;
    this.mounted = mounted;
    if (before !== this.ready()) {
      this.life += 1;
      this.token += 1;
    }
  }

  /** 返回是否切换了输出所属任务；任务切换时代次与折叠态一并重置。 */
  syncOutput(jobId: string, phase: string, showBoth: boolean): boolean {
    const switched: boolean = jobId !== this.outputJob;
    this.outputJob = jobId;
    this.outputMode = !switched && showBoth ? 'both' : 'fold';
    const key: string = jobId ? jobId + '|' + phase + '|' + this.outputMode : '';
    if (key !== this.outputKey) {
      this.outputKey = key;
      this.token += 1;
    }
    return switched;
  }

  private ready(): boolean {
    return this.mounted && this.active;
  }

  private current(job: SessionJob): SessionJob | undefined {
    const key: string = jobIdentity(job);
    return this.rows.find((entry: SessionJob): boolean => jobIdentity(entry) === key);
  }

  labelTicket(job: SessionJob): JobCopyTicket | undefined {
    if (!this.ready()) { return undefined; }
    const row: SessionJob | undefined = this.current(job);
    if (!row) { return undefined; }
    const text: string = jobCopyLabel(row);
    if (!text) { return undefined; }
    return { text: text, token: this.life, kind: 'label', target: jobIdentity(row), mode: 'label' };
  }

  outputTicket(output: JobOutput | undefined, showBoth: boolean): JobCopyTicket | undefined {
    if (!this.ready() || !output || !this.outputJob || output.jobId !== this.outputJob) { return undefined; }
    if (!this.rows.some((entry: SessionJob): boolean => entry.id === output.jobId)) { return undefined; }
    const mode: string = showBoth ? 'both' : 'fold';
    if (mode !== this.outputMode) { return undefined; }
    const text: string = jobOutputCopy(output, showBoth);
    if (!text) { return undefined; }
    return { text: text, token: this.token, kind: 'output', target: output.jobId, mode: mode };
  }

  acceptLabel(ticket: JobCopyTicket): boolean {
    if (!this.ready() || ticket.kind !== 'label' || ticket.token !== this.life) { return false; }
    return this.rows.some((entry: SessionJob): boolean => jobIdentity(entry) === ticket.target);
  }

  acceptOutput(ticket: JobCopyTicket): boolean {
    return this.ready() && ticket.kind === 'output' && ticket.token === this.token
      && this.outputJob === ticket.target && this.outputMode === ticket.mode
      && this.rows.some((entry: SessionJob): boolean => entry.id === ticket.target);
  }
}

/** 面板关闭时只解除输出订阅，不影响任务或模型自己的消费游标。 */
@Component
export struct MobileBackgroundJobs {
  @Prop @Watch('syncClock') rows: SessionJob[] = [];
  @Prop @Watch('syncClock') active: boolean = false;
  @Prop @Watch('syncOutput') output: JobOutput | undefined = undefined;
  @Prop loading: boolean = false;
  @Prop error: string = '';
  @Prop stopping: string = '';
  @Prop codeFamily: string = 'monospace';
  onInspect: (job: SessionJob) => boolean = (_job: SessionJob): boolean => false;
  onStopRequest: (job: SessionJob) => Promise<string> = (_job: SessionJob): Promise<string> => Promise.resolve('denied');
  onRefresh: () => void = (): void => {};

  @State private now: number = 0;
  @State private busy: boolean = false;
  private mounted: boolean = false;
  private timer: number = -1;
  private scroller: Scroller = new Scroller();
  private follow: boolean = true;
  private copyGuard: JobCopyGuard = new JobCopyGuard();
  @State private showBoth: boolean = false;
  @State private wrapped: boolean = true;
  @State private labelExpanded: boolean = false;
  @State private cleanOutput: string = '';
  @State private outputRuns: CommandRun[] = [];

  aboutToAppear(): void {
    this.mounted = true;
    this.syncOutput();
    this.syncClock();
  }

  aboutToDisappear(): void {
    this.mounted = false;
    this.syncClock();
  }

  private syncClock(): void {
    this.copyGuard.update(this.rows, this.active, this.mounted);
    const tick: boolean = this.mounted && this.active && jobTickerNeeded(this.rows);
    if (!tick && this.timer >= 0) {
      clearInterval(this.timer);
      this.timer = -1;
    }
    if (tick && this.timer < 0) {
      this.now = Date.now();
      this.timer = setInterval((): void => { this.now = Date.now(); }, 1000);
    }
  }

  private syncOutput(): void {
    const out: JobOutput | undefined = this.output;
    const jobId: string = out ? out.jobId : '';
    let phase: string = '';
    if (out) {
      phase = out.loading ? 'loading' : out.error ? 'error' : out.done ? 'done' : 'stream';
    }
    this.copyGuard.update(this.rows, this.active, this.mounted);
    const switched: boolean = this.copyGuard.syncOutput(jobId, phase, this.showBoth);
    if (switched) {
      this.showBoth = false;
      this.wrapped = true;
      this.follow = true;
      this.labelExpanded = false;
    }
    this.cleanOutput = this.visibleOutput();
    this.outputRuns = commandRuns(jobRawOutput(out, this.showBoth), this.cleanOutput) ?? [];
  }

  private toggleStreams(): void {
    this.showBoth = !this.showBoth;
    this.syncOutput();
  }

  private currentJob(job: SessionJob): SessionJob | undefined {
    const key: string = jobIdentity(job);
    return this.rows.find((entry: SessionJob): boolean => jobIdentity(entry) === key);
  }

  private copyLabel(job: SessionJob): void {
    const ticket: JobCopyTicket | undefined = this.copyGuard.labelTicket(job);
    if (!ticket) { return; }
    copyText(ticket.text).then((ok: boolean): void => {
      if (!this.copyGuard.acceptLabel(ticket)) { return; }
      this.getUIContext().getPromptAction().showToast({
        message: ok ? $r('app.string.chat_copy_ok') : $r('app.string.chat_copy_error')
      });
    }).catch((_err: Object): void => {});
  }

  private copyOutput(): void {
    const ticket: JobCopyTicket | undefined = this.copyGuard.outputTicket(this.output, this.showBoth);
    if (!ticket) { return; }
    copyText(ticket.text).then((ok: boolean): void => {
      if (!this.copyGuard.acceptOutput(ticket)) { return; }
      this.getUIContext().getPromptAction().showToast({
        message: ok ? $r('app.string.chat_copy_ok') : $r('app.string.chat_copy_error')
      });
    }).catch((_err: Object): void => {});
  }

  private inspect(job: SessionJob): void {
    if (!this.active || !this.mounted || !this.currentJob(job)?.canObserve) { return; }
    this.follow = true;
    this.showBoth = false;
    this.labelExpanded = false;
    if (!this.onInspect(job)) {
      this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_jobs_unavailable') });
    }
  }

  private stopEnabled(job: SessionJob): boolean {
    return !this.busy && !this.stopping && job.status === 'running' && job.canStop === true;
  }

  private confirmStop(job: SessionJob): void {
    if (!this.active || !this.mounted || !this.stopEnabled(job)) { return; }
    this.getUIContext().showAlertDialog({
      title: $r('app.string.mobile_jobs_confirm'),
      message: jobDisplayLabel(job),
      primaryButton: { value: $r('app.string.mobile_jobs_keep'), action: (): void => {} },
      secondaryButton: {
        value: $r('app.string.mobile_jobs_stop'),
        fontColor: Light.DANGER,
        action: (): void => { this.stopConfirmed(job); }
      }
    });
  }

  private async stopConfirmed(job: SessionJob): Promise<void> {
    const latest: SessionJob | undefined = this.currentJob(job);
    if (!this.active || !this.mounted || !latest || !this.stopEnabled(latest)) { return; }
    this.busy = true;
    let result: string = 'failed';
    try {
      result = await this.onStopRequest(latest);
    } catch (err) {
      result = 'failed';
    } finally {
      if (this.mounted) { this.busy = false; }
    }
    if (!this.active || !this.mounted || !this.currentJob(job)) { return; }
    const label: Resource = result === 'requested' ? $r('app.string.mobile_jobs_requested')
      : result === 'already-finished' ? $r('app.string.mobile_jobs_finished')
      : result === 'denied' ? $r('app.string.mobile_jobs_denied') : $r('app.string.mobile_jobs_stop_failed');
    this.getUIContext().getPromptAction().showToast({ message: label });
  }

  private labelLong(job: SessionJob): boolean {
    const text: string = jobDisplayLabel(job);
    return text.length > 22 || text.indexOf('\n') >= 0;
  }

  private toggleLabel(job: SessionJob): void {
    if (!this.output || !this.labelLong(job)) { return; }
    this.labelExpanded = !this.labelExpanded;
  }

  @Builder
  JobHeader(job: SessionJob) {
    Row({ space: 10 }) {
      WebUiIcon({ glyph: WebUiGlyph.TERMINAL, iconSize: 21, color: statusColor(job.status), strokeWidth: 1.2 })
      Column({ space: 4 }) {
        Row({ space: 4 }) {
          if (this.output) {
            Column({ space: 2 }) {
              Scroll() {
                Text(jobDisplayLabel(job))
                  .fontColor(Light.TEXT)
                  .fontWeight(FontWeight.Medium)
                  .fontSize(15)
                  .lineHeight(21)
                  .maxLines(this.labelExpanded ? undefined : 2)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                  .width('100%')
              }
              .width('100%')
              .scrollable(this.labelExpanded ? ScrollDirection.Vertical : ScrollDirection.None)
              .scrollBar(this.labelExpanded ? BarState.Auto : BarState.Off)
              .constraintSize({ maxHeight: this.labelExpanded ? 116 : 42 })
              if (this.labelLong(job)) {
                Row() {
                  Blank()
                  SymbolGlyph(this.labelExpanded ? $r('sys.symbol.chevron_up') : $r('sys.symbol.chevron_down'))
                    .fontSize(14)
                    .fontColor([Light.TEXT_SECONDARY])
                }
                .width('100%')
              }
            }
            .width('100%')
            .layoutWeight(1)
            .gesture(TapGesture().onAction((_event: GestureEvent): void => { this.toggleLabel(job); }))
          } else {
            Text(jobDisplayLabel(job))
              .fontColor(Light.TEXT)
              .fontWeight(FontWeight.Medium)
              .fontSize(15)
              .lineHeight(21)
              .maxLines(2)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .layoutWeight(1)
          }
          if (jobCopyLabel(job).length > 0) {
            Button({ type: ButtonType.Circle }) {
              WebUiIcon({ glyph: WebUiGlyph.COPY, iconSize: 15, color: Light.TEXT_SECONDARY, strokeWidth: 1.2 })
            }
            .width(32)
            .height(32)
            .backgroundColor(Color.Transparent)
            .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
            .focusOnTouch(false)
            .accessibilityText($r('app.string.mobile_jobs_copy_label'))
            .onClick((): void => { this.copyLabel(job); })
          }
        }
        .width('100%')
        .alignItems(VerticalAlign.Top)
        Row({ space: 7 }) {
          Text(jobStatusLabel(job.status))
            .fontColor(statusColor(job.status))
            .fontSize(12)
          Text(jobDurationTitle(job, this.now))
            .fontSize(12)
            .fontColor(Light.TEXT_SECONDARY)
          if (job.exitCode !== undefined) {
            Text($r('app.string.mobile_jobs_exit', job.exitCode))
              .fontSize(12)
              .fontColor(Light.TEXT_SECONDARY)
          }
        }
        if (jobHasDetail(job)) {
          Text(jobDisplayDetail(job))
            .fontColor(Light.TEXT_SECONDARY)
            .fontSize(12)
            .maxLines(this.output ? 6 : 2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1)
      .constraintSize({ minHeight: 42 })
      .justifyContent(FlexAlign.Center)
      .onClick((): void => {
        if (!this.output && job.canObserve) { this.inspect(job); }
      })
      if (jobIsLive(job) && job.canStop === true) {
        Button($r('app.string.mobile_jobs_stop'))
          .height(40)
          .fontSize(13)
          .fontColor(Light.DANGER)
          .backgroundColor(Light.DANGER_SOFT)
          .enabled(this.stopEnabled(job))
          .onClick((): void => { this.confirmStop(job); })
      }
      if (!this.output && job.canObserve) {
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(11).fontColor([Light.TEXT_TERTIARY])
        }
        .height(36).width(36).backgroundColor(Color.Transparent)
        .accessibilityText($r('app.string.mobile_jobs_output'))
        .onClick((): void => { this.inspect(job); })
      }
    }
    .width('100%')
    .constraintSize({ minHeight: 64 })
    .padding(13)
    .borderRadius(16)
    .backgroundColor(Light.PRESS_BG)
  }

  private visibleOutput(): string {
    return jobOutputCopy(this.output, this.showBoth);
  }

  @Builder
  OutputText() {
    Text() {
      if (this.outputRuns.length) {
        ForEach(this.outputRuns, (run: CommandRun) => {
          Span(run.text).fontColor(runColor(run.color))
            .fontWeight(run.bold ? FontWeight.Bold : FontWeight.Normal)
        }, (run: CommandRun, index: number): string => JSON.stringify([index, run.color, run.bold, run.text]))
      } else if (this.cleanOutput) {
        Span(this.cleanOutput).fontColor(Light.TEXT)
      } else {
        Span(this.output?.done || this.output?.error ? $r('app.string.mobile_jobs_no_output') : $r('app.string.mobile_jobs_wait'))
          .fontColor(Light.TEXT_TERTIARY)
      }
    }
    .fontFamily(this.codeFamily)
    .fontSize(13)
    .lineHeight(20)
    .width(this.wrapped ? '100%' : undefined)
    .wordBreak(WordBreak.BREAK_ALL)
    .copyOption(CopyOptions.LocalDevice)
    .onAreaChange((): void => {
      if (this.follow) { this.scroller.scrollEdge(Edge.Bottom); }
    })
  }

  @Builder
  OutputView() {
    ForEach(this.rows.filter((item: SessionJob): boolean => item.id === this.output?.jobId), (item: SessionJob) => {
      this.JobHeader(item)
    }, (item: SessionJob): string => JSON.stringify(item))
    Row({ space: 2 }) {
      if (this.output?.loading) {
        LoadingProgress().width(16).height(16).color(Light.ACCENT)
      }
      if (this.output?.duplicateChannel) {
        Button({ type: ButtonType.Circle }) {
          WebUiIcon({ glyph: WebUiGlyph.LAYERS, iconSize: 16,
            color: this.showBoth ? Light.ACCENT : Light.TEXT_SECONDARY, strokeWidth: 1.2 })
        }
        .width(36).height(36).backgroundColor(Color.Transparent)
        .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
        .focusOnTouch(false)
        .accessibilityText(this.showBoth ? $r('app.string.mobile_jobs_fold_streams')
          : $r('app.string.mobile_jobs_expand_streams'))
        .onClick((): void => { this.toggleStreams(); })
      }
      Blank()
      if (this.cleanOutput) {
        Button(this.wrapped ? $r('app.string.chat_code_scroll') : $r('app.string.chat_code_wrap'))
          .height(36).fontSize(13).fontColor(Light.TEXT_SECONDARY)
          .padding({ left: 8, right: 8 }).backgroundColor(Color.Transparent)
          .focusOnTouch(false)
          .onClick((): void => { this.wrapped = !this.wrapped; })
        Button({ type: ButtonType.Circle }) {
          WebUiIcon({ glyph: WebUiGlyph.COPY, iconSize: 16, color: Light.ACCENT, strokeWidth: 1.2 })
        }
        .width(36).height(36).backgroundColor(Color.Transparent)
        .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
        .focusOnTouch(false)
        .accessibilityText($r('app.string.mobile_jobs_copy'))
        .onClick((): void => { this.copyOutput(); })
      }
    }
    .width('100%')
    if (this.output?.truncated) {
      Text($r('app.string.mobile_jobs_gap')).width('100%').fontColor(Light.WARNING).fontSize(13)
    }
    if (this.output?.error) {
      Text(outputErrorLabel(this.output?.error ?? '')).width('100%').fontColor(Light.WARNING).fontSize(13)
    }
    Scroll(this.scroller) {
      if (this.wrapped) {
        this.OutputText()
      } else {
        Scroll() {
          this.OutputText()
        }
        .scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Auto).width('100%').align(Alignment.Start)
      }
    }
    .layoutWeight(1)
    .width('100%')
    .align(Alignment.TopStart)
    .backgroundColor(Light.PRESS_BG)
    .borderRadius(16)
    .padding(13)
    .scrollBar(BarState.Auto)
    .onTouch((event: TouchEvent): void => { if (event.type === TouchType.Down) { this.follow = false; } })
    .onReachEnd((): void => { this.follow = true; })
    if (this.output?.error) {
      MobileSheetActions({ actionHeight: 40 }) {
        Button() {
          Text($r('app.string.mobile_jobs_retry'))
            .fontSize(15)
            .fontWeight(600)
            .fontColor(Color.White)
        }
        .height(40)
        .padding({ left: 16, right: 16 })
        .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.ACCENT)
        .systemMaterial(actionButtonMaterial(accentTint()))
        .onClick((): void => {
          const job: SessionJob | undefined = this.rows.find((item: SessionJob): boolean => item.id === this.output?.jobId);
          if (job) { this.inspect(job); }
        })
      }
    }
  }

  build() {
    Column({ space: 9 }) {
      if (this.output !== undefined) {
        this.OutputView()
      } else if (this.error) {
        Text(this.error === 'unsupported' ? $r('app.string.mobile_jobs_unsupported') : $r('app.string.mobile_jobs_unavailable'))
          .fontSize(14)
          .fontColor(Light.TEXT_SECONDARY)
        MobileSheetActions({ actionHeight: 40 }) {
          Button() {
            Text($r('app.string.mobile_jobs_retry'))
              .fontSize(15)
              .fontWeight(600)
              .fontColor(Color.White)
          }
          .height(40)
          .padding({ left: 16, right: 16 })
          .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.ACCENT)
          .systemMaterial(actionButtonMaterial(accentTint()))
          .onClick((): void => { this.onRefresh(); })
        }
      } else if (this.loading && this.rows.length === 0) {
        LoadingProgress().width(26).height(26).color(Light.ACCENT)
      } else if (this.rows.length > 0) {
        List({ space: 8 }) {
          ForEach(orderedJobs(this.rows), (job: SessionJob) => {
            ListItem() { this.JobHeader(job) }
          }, (job: SessionJob): string => JSON.stringify(job))
        }
        .layoutWeight(1)
        .width('100%')
        .scrollBar(BarState.Auto)
      } else {
        Text($r('app.string.mobile_jobs_empty')).fontSize(14).fontColor(Light.TEXT_SECONDARY)
      }
    }
    .width('100%')
    .layoutWeight(1)
    .justifyContent(FlexAlign.Center)
    .padding({ left: 15, right: 15, bottom: 20 })
  }
}