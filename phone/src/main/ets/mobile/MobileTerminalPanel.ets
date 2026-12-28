import { actionButtonMaterial, immersiveMaterialSupported } from 'platform';
import { Light, RADIUS_TILE, accentTint, dangerTint } from './MobileTheme';
import { MobileTerminalClient } from './MobileTerminalClient';
import { nativeFontList } from './MobileSettingsCopy';

@Component
export struct MobileTerminalPanel {
  @Prop @Watch('onTargetChanged') sessionId: string = '';
  @Prop @Watch('onTargetChanged') hostId: string = '';
  @Prop terminalSize: number = 13;
  @Prop terminalFamily: string = '';
  @State private phase: string = 'idle';
  @State private transcript: string = '';
  @State private directory: string = '';
  @State private line: string = '';
  @State private canWrite: boolean = false;
  @State private waiting: boolean = false;
  @State private historyCount: number = 0;
  @State private browsing: boolean = false;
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
    this.historyCount = 0;
    this.browsing = false;
  }

  private update(): void {
    const current: MobileTerminalClient | undefined = this.client;
    if (current === undefined) return;
    this.phase = current.status;
    this.directory = current.directory;
    this.transcript = current.transcript();
    this.canWrite = current.writable;
    this.waiting = current.pending;
    this.historyCount = current.historyCount();
    this.browsing = current.browsingHistory();
    if (current.acknowledged !== this.lastAck) {
      this.lastAck = current.acknowledged;
      this.line = '';
    }
  }

  private terminalTextSize(): number {
    const parsed: number = Number(this.terminalSize);
    if (parsed !== parsed || parsed <= 0 || parsed === Infinity) return 13;
    let size: number = Math.round(parsed);
    if (size < 10) size = 10;
    if (size > 20) size = 20;
    return size;
  }

  private terminalLineHeight(): number {
    return Math.round(this.terminalTextSize() * 1.5);
  }

  private terminalTextFamily(): string {
    const list: string = nativeFontList(this.terminalFamily, true);
    return list.length > 0 ? list : 'monospace';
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

  private recallPrevious(): void {
    const current: MobileTerminalClient | undefined = this.client;
    if (current === undefined) return;
    const recalled: string | undefined = current.historyUp(this.line);
    if (recalled !== undefined) this.line = recalled;
    this.browsing = current.browsingHistory();
  }

  private recallNext(): void {
    const current: MobileTerminalClient | undefined = this.client;
    if (current === undefined) return;
    const recalled: string | undefined = current.historyDown();
    if (recalled !== undefined) this.line = recalled;
    this.browsing = current.browsingHistory();
  }

  private clearDisplay(): void {
    const current: MobileTerminalClient | undefined = this.client;
    if (current === undefined) return;
    current.clearScreen();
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
      Row({ space: 6 }) {
        Text(this.statusLabel())
          .fontSize(14)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.phase === 'ready' ? Light.SUCCESS : Light.TEXT)
          .layoutWeight(1)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
        Button() {
          Text($r('app.string.mobile_terminal_prev'))
            .fontSize(12)
            .fontColor(Light.TEXT_SECONDARY)
        }
        .height(28)
        .padding({ left: 10, right: 10 })
        .backgroundColor(Light.SURFACE_ALT)
        .borderRadius(RADIUS_TILE)
        .focusOnTouch(false)
        .enabled(this.historyCount > 0 && (this.canWrite || this.phase === 'readonly') && !this.waiting)
        .accessibilityText($r('app.string.mobile_terminal_prev_accessibility'))
        .onClick((): void => { this.recallPrevious(); })
        Button() {
          Text($r('app.string.mobile_terminal_next'))
            .fontSize(12)
            .fontColor(Light.TEXT_SECONDARY)
        }
        .height(28)
        .padding({ left: 10, right: 10 })
        .backgroundColor(Light.SURFACE_ALT)
        .borderRadius(RADIUS_TILE)
        .focusOnTouch(false)
        .enabled(this.browsing && (this.canWrite || this.phase === 'readonly') && !this.waiting)
        .accessibilityText($r('app.string.mobile_terminal_next_accessibility'))
        .onClick((): void => { this.recallNext(); })
        Button() {
          Text($r('app.string.mobile_terminal_clear'))
            .fontSize(12)
            .fontColor(Light.TEXT_SECONDARY)
        }
        .height(28)
        .padding({ left: 10, right: 10 })
        .backgroundColor(Light.SURFACE_ALT)
        .borderRadius(RADIUS_TILE)
        .focusOnTouch(false)
        .enabled(this.transcript.length > 0)
        .accessibilityText($r('app.string.mobile_terminal_clear_accessibility'))
        .onClick((): void => { this.clearDisplay(); })
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)

      Scroll(this.transcriptScroller) {
        Column({ space: 10 }) {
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
              .fontFamily(this.terminalTextFamily())
              .fontSize(this.terminalTextSize())
              .lineHeight(this.terminalLineHeight())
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
            .constraintSize({ minHeight: 44 })
            .layoutWeight(1)
            .borderRadius(RADIUS_TILE)
            .fontFamily(this.terminalTextFamily())
            .fontSize(this.terminalTextSize())
            .fontColor(Light.TEXT)
            .backgroundColor(Light.SURFACE_ALT)
            .padding({ left: 12, right: 12, top: 8, bottom: 8 })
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
