import { MobileSheetActions } from './MobileSheetActions';
import { jobDurationTitle, jobIsLive, jobStatusLabel, jobTickerNeeded, orderedJobs } from 'appstate';
import type { JobOutput, SessionJob } from 'appstate';
import { actionButtonMaterial, immersiveMaterialSupported } from 'platform';
import { Light, accentTint } from './MobileTheme';
import { copyMobileText } from './MarkdownView';
import { WebUiGlyph, WebUiIcon } from './WebUiIcon';

function statusColor(status: string): string {
  if (status === 'running') { return Light.ACCENT; }
  if (status === 'completed') { return Light.SUCCESS; }
  if (status === 'killed' || status === 'stopping') { return Light.WARNING; }
  return Light.DANGER;
}

function jobIdentity(row: SessionJob): string {
  return JSON.stringify([row.jobScope, row.id, row.owner, row.kind, row.startedAt]);
}

/** 面板关闭时只解除输出订阅，不影响任务或模型自己的消费游标。 */
@Component
export struct MobileBackgroundJobs {
  @Prop @Watch('syncClock') rows: SessionJob[] = [];
  @Prop @Watch('syncClock') active: boolean = false;
  @Prop output: JobOutput | undefined = undefined;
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
  @State private showBoth: boolean = false;

  aboutToAppear(): void {
    this.mounted = true;
    this.syncClock();
  }

  aboutToDisappear(): void {
    this.mounted = false;
    this.syncClock();
  }

  private syncClock(): void {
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

  private currentJob(job: SessionJob): SessionJob | undefined {
    const key: string = jobIdentity(job);
    return this.rows.find((entry: SessionJob): boolean => jobIdentity(entry) === key);
  }

  private inspect(job: SessionJob): void {
    if (!this.active || !this.mounted || !this.currentJob(job)?.canObserve) { return; }
    this.follow = true;
    this.showBoth = false;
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
      message: job.label || job.kind,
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

  @Builder
  JobHeader(job: SessionJob) {
    Row({ space: 10 }) {
      WebUiIcon({ glyph: WebUiGlyph.TERMINAL, iconSize: 21, color: statusColor(job.status), strokeWidth: 1.2 })
      Column({ space: 4 }) {
        Text(job.label || job.kind)
          .fontColor(Light.TEXT)
          .fontWeight(FontWeight.Medium)
          .fontSize(15)
          .lineHeight(21)
          .maxLines(this.output ? 6 : 2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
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
        if (job.progress || (job.detail && job.detail !== 'exit code: ' + job.exitCode)) {
          Text(job.progress || job.detail || '')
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
    const data: string = this.output?.text ?? '';
    return this.output?.duplicateChannel && !this.showBoth ? data.slice(0, data.length / 2) : data;
  }

  @Builder
  OutputView() {
    ForEach(this.rows.filter((item: SessionJob): boolean => item.id === this.output?.jobId), (item: SessionJob) => {
      this.JobHeader(item)
    }, (item: SessionJob): string => JSON.stringify(item))
    Row({ space: 10 }) {
      Text($r('app.string.mobile_jobs_output'))
        .fontSize(13)
        .fontColor(Light.TEXT_SECONDARY)
      if (this.output?.loading) {
        LoadingProgress().width(16).height(16).color(Light.ACCENT)
      }
      Blank()
      if (this.visibleOutput().length > 0) {
        Button($r('app.string.mobile_jobs_copy'))
          .height(38)
          .fontSize(13)
          .fontColor(Light.ACCENT)
          .backgroundColor(Color.Transparent)
          .onClick((): void => { copyMobileText(this.getUIContext(), this.visibleOutput()); })
      }
    }
    .width('100%')
    if (this.output?.truncated || this.output?.error) {
      Text(this.output?.error ? $r('app.string.mobile_jobs_stream_error') : $r('app.string.mobile_jobs_gap'))
        .width('100%')
        .fontColor(Light.WARNING)
        .fontSize(13)
    }
    if (this.output?.duplicateChannel) {
      Text(this.showBoth ? $r('app.string.mobile_jobs_fold_streams') : $r('app.string.mobile_jobs_expand_streams'))
        .fontSize(12)
        .fontColor(Light.ACCENT)
        .padding({ top: 8, bottom: 8 })
        .width('100%')
        .onClick((): void => { this.showBoth = !this.showBoth; })
    }
    Scroll(this.scroller) {
      Text(this.visibleOutput() || (this.output?.done ? $r('app.string.mobile_jobs_no_output') : $r('app.string.mobile_jobs_wait')))
        .fontFamily(this.codeFamily)
        .fontSize(13)
        .lineHeight(20)
        .width('100%')
        .fontColor(this.visibleOutput() ? Light.TEXT : Light.TEXT_TERTIARY)
        .wordBreak(WordBreak.BREAK_ALL)
        .copyOption(CopyOptions.LocalDevice)
        .onAreaChange((): void => {
          if (this.follow) { this.scroller.scrollEdge(Edge.Bottom); }
        })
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
