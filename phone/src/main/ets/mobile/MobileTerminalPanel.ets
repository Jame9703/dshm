import { actionButtonMaterial, immersiveMaterialSupported } from 'platform';
import { Light, RADIUS_TILE, accentTint, dangerTint } from './MobileTheme';
import { MobileTerminalClient } from './MobileTerminalClient';

@Component
export struct MobileTerminalPanel {
  @Prop @Watch('onTargetChanged') sessionId: string = '';
  @Prop @Watch('onTargetChanged') hostId: string = '';
  @State private phase: string = 'idle';
  @State private transcript: string = '';
  @State private directory: string = '';
  @State private line: string = '';
  @State private canWrite: boolean = false;
  @State private waiting: boolean = false;
  private client: MobileTerminalClient | undefined = undefined;
  private lastAck: number = 0;
  private followEnd: boolean = true;
  private transcriptScroller: Scroller = new Scroller();

  aboutToDisappear(): void {
    this.release();
  }

  private release(): void {
    const current: MobileTerminalClient | undefined = this.client;
    this.client = undefined;
    current?.stop().catch((_err: Object): void => {});
  }

  private onTargetChanged(): void {
    this.release();
    this.line = '';
    this.directory = '';
    this.transcript = '';
    this.phase = 'idle';
    this.canWrite = false;
    this.waiting = false;
  }

  private update(): void {
    const current: MobileTerminalClient | undefined = this.client;
    if (current === undefined) return;
    this.phase = current.status;
    this.directory = current.directory;
    this.transcript = current.transcript();
    this.canWrite = current.writable;
    this.waiting = current.pending;
    if (current.acknowledged !== this.lastAck) {
      this.lastAck = current.acknowledged;
      this.line = '';
    }
  }

  private canStart(): boolean {
    return this.phase === 'idle' || this.phase === 'failed' || this.phase === 'closed' || this.phase === 'uncertain';
  }

  private handleAction(): void {
    if (this.canStart()) {
      if (this.sessionId.length === 0) return;
      this.release();
      this.followEnd = true;
      this.lastAck = 0;
      const terminal: MobileTerminalClient = new MobileTerminalClient(this.sessionId, this.hostId, (): void => {
        this.update();
      });
      this.client = terminal;
      this.update();
      terminal.open().catch((_err: Object): void => {
        terminal.stop('failed').catch((_stopError: Object): void => {});
      });
    } else if (this.phase !== 'stopping') {
      this.client?.stop().catch((_err: Object): void => {});
    }
  }

  private submit(): void {
    if (!this.canWrite || this.waiting || !this.line.trim()) return;
    this.followEnd = true;
    this.client?.send(this.line).catch((_err: Object): void => {
      this.client?.stop('uncertain').catch((_stopError: Object): void => {});
    });
  }

  private statusLabel(): Resource {
    if (this.phase === 'idle') return $r('app.string.mobile_terminal_idle');
    if (this.phase === 'starting') return $r('app.string.mobile_terminal_starting');
    if (this.phase === 'stopping') return $r('app.string.mobile_terminal_stopping');
    if (this.phase === 'closed') return $r('app.string.mobile_terminal_closed');
    if (this.phase === 'uncertain') return $r('app.string.mobile_terminal_uncertain');
    if (this.phase === 'closeFailed') return $r('app.string.mobile_terminal_close_failed');
    if (this.phase === 'invalid') return $r('app.string.mobile_terminal_invalid');
    if (this.phase === 'failed') return $r('app.string.mobile_terminal_failed');
    if (this.phase === 'readonly') return $r('app.string.mobile_terminal_readonly');
    return this.waiting ? $r('app.string.mobile_terminal_waiting') : $r('app.string.mobile_terminal_ready');
  }

  build() {
    Column({ space: 10 }) {
      Scroll(this.transcriptScroller) {
        Column({ space: 10 }) {
          Text(this.statusLabel())
            .fontSize(14)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.phase === 'ready' ? Light.SUCCESS : Light.TEXT)
          if (this.directory.length > 0) {
            Text(this.directory)
              .width('100%')
              .fontSize(12)
              .fontColor(Light.TEXT_SECONDARY)
              .wordBreak(WordBreak.BREAK_ALL)
          }
          if (this.canStart() || this.phase === 'starting') {
            Text(this.hostId.length === 0 ? $r('app.string.mobile_terminal_local') : $r('app.string.mobile_terminal_remote'))
              .fontSize(13)
              .fontColor(Light.TEXT_SECONDARY)
          }
          if (this.transcript.length > 0) {
            Text(this.transcript)
              .width('100%')
              .fontFamily('monospace')
              .fontSize(13)
              .lineHeight(19)
              .fontColor(Light.TEXT)
              .copyOption(CopyOptions.LocalDevice)
              .wordBreak(WordBreak.BREAK_ALL)
              .onAreaChange((_oldArea: Area, _newArea: Area): void => {
                if (this.followEnd) this.transcriptScroller.scrollEdge(Edge.Bottom);
              })
          }
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
      }
      .width('100%')
      .layoutWeight(1)
      .align(Alignment.TopStart)
      .scrollBar(BarState.Auto)
      .backgroundColor(Light.PRESS_BG)
      .border({ width: 0.5, color: Light.TILE_BORDER })
      .borderRadius(RADIUS_TILE)
      .padding(14)
      .onTouch((event: TouchEvent): void => {
        if (event.type === TouchType.Down) this.followEnd = false;
      })
      .onReachEnd((): void => { this.followEnd = true; })

      if (this.canWrite || this.phase === 'readonly') {
        Row({ space: 8 }) {
          TextInput({ text: this.line, placeholder: $r('app.string.mobile_terminal_placeholder') })
            .height(44)
            .layoutWeight(1)
            .borderRadius(RADIUS_TILE)
            .fontColor(Light.TEXT)
            .backgroundColor(Light.SURFACE_ALT)
            .enabled(this.canWrite && !this.waiting)
            .enterKeyType(EnterKeyType.Send)
            .onChange((value: string): void => { this.line = value; })
            .onSubmit((): void => { this.submit(); })
          Button() {
            Text($r('app.string.mobile_terminal_run'))
              .fontSize(15)
              .fontWeight(600)
              .fontColor(Color.White)
          }
          .height(44)
          .padding({ left: 16, right: 16 })
          .backgroundColor(immersiveMaterialSupported() ? accentTint() : Light.ACCENT)
          .systemMaterial(actionButtonMaterial(accentTint()))
          .focusOnTouch(false)
          .enabled(this.canWrite && !this.waiting && this.line.trim().length > 0)
          .onClick((): void => { this.submit(); })
        }
        .width('100%')
      }

      Button() {
        Text(this.canStart() ? $r('app.string.mobile_terminal_open') : $r('app.string.mobile_terminal_stop'))
          .fontSize(15)
          .fontWeight(600)
          .fontColor(Color.White)
      }
      .height(44)
      .width('100%')
      .padding(0)
      .backgroundColor(immersiveMaterialSupported() ? (this.canStart() ? accentTint() : dangerTint())
        : (this.canStart() ? Light.ACCENT : Light.DANGER))
      .systemMaterial(actionButtonMaterial(this.canStart() ? accentTint() : dangerTint()))
      .enabled(this.phase !== 'stopping' && (!this.canStart() || this.sessionId.length > 0))
      .onClick((): void => { this.handleAction(); })
    }
    .width('100%')
    .height('100%')
    .padding({ left: 16, right: 16, bottom: 14 })
  }
}
