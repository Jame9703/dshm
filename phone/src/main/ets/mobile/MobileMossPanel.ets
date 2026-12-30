import { actionButtonMaterial, immersiveMaterialSupported } from 'platform';
import { maskedDisplay } from './MobileSecretDisplay';
import { MobileSheetActions } from './MobileSheetActions';
import { Light, accentTint, dangerTint, neutralText, neutralTint } from './MobileTheme';

/** 麦克风、确认和会话生命周期归外层管理，面板只响应用户的明确操作。 */
@Component
export struct MobileMossPanel {
  @Prop phase: string = 'idle';
  @Prop transcript: string = '';
  @Prop reason: string = '';
  @Prop available: boolean = false;
  @Prop canRealtime: boolean = false;
  onStart: () => void = (): void => {};
  onStop: () => void = (): void => {};
  onDictate: () => void = (): void => {};
  onRealtime: () => void = (): void => {};
  private captions: Scroller = new Scroller();

  private status(): Resource {
    switch (this.phase) {
      case 'starting': return $r('app.string.mobile_moss_starting');
      case 'listening': return $r('app.string.mobile_moss_listening');
      case 'releasing': return $r('app.string.mobile_moss_releasing');
      case 'sending': return $r('app.string.mobile_moss_sending');
      case 'waiting': return $r('app.string.mobile_moss_waiting');
      case 'speaking': return $r('app.string.mobile_moss_speaking');
      default: return $r('app.string.mobile_moss_hint');
    }
  }

  private explanation(): Resource {
    switch (this.reason) {
      case 'stopped': return $r('app.string.mobile_moss_stopped');
      case 'context': return $r('app.string.mobile_moss_context');
      case 'listen': return $r('app.string.mobile_moss_listen');
      case 'empty': return $r('app.string.mobile_moss_empty');
      case 'release': return $r('app.string.mobile_moss_release');
      case 'send': return $r('app.string.mobile_moss_send');
      case 'blocked': return $r('app.string.mobile_moss_blocked');
      case 'reply': return $r('app.string.mobile_moss_reply');
      case 'speak': return $r('app.string.mobile_moss_speak');
      case 'timeout': return $r('app.string.mobile_moss_timeout');
      default: return this.available ? $r('app.string.mobile_moss_draft_hint') : $r('app.string.mobile_moss_unavailable');
    }
  }

  @Builder
  StatusLine() {
    Row({ space: 8 }) {
      if (this.phase === 'speaking') {
        SymbolGlyph($r('sys.symbol.speaker_wave_2')).fontSize(19).fontColor([Light.ACCENT])
      } else if (this.phase === 'listening') {
        SymbolGlyph($r('sys.symbol.mic')).fontSize(19).fontColor([Light.SUCCESS])
      } else {
        LoadingProgress().width(18).height(18).color(Light.ACCENT)
      }
      Text(this.status()).fontSize(15).fontWeight(FontWeight.Medium).fontColor(Light.TEXT)
    }.accessibilityGroup(true)
  }

  build() {
    Column({ space: 12 }) {
      if (this.phase === 'idle') {
        Scroll() {
          Column({ space: 8 }) {
            SymbolGlyph($r('sys.symbol.mic')).fontSize(30).fontColor([Light.ACCENT])
            Text(this.status()).fontSize(16).lineHeight(23).fontWeight(FontWeight.Medium)
              .fontColor(Light.TEXT).textAlign(TextAlign.Center).width('100%')
            Text(this.explanation()).fontSize(13).lineHeight(19).fontColor(Light.TEXT_SECONDARY)
              .textAlign(TextAlign.Center).width('100%')
          }.width('100%').padding({ left: 6, right: 6 })
        }.layoutWeight(1).width('100%').scrollBar(BarState.Auto)
      } else {
        this.StatusLine()
        Scroll(this.captions) {
          Text(this.transcript.trim() ? maskedDisplay(this.transcript) : $r('app.string.mobile_moss_hint'))
            .fontSize(this.transcript.trim() ? 18 : 14).lineHeight(26)
            .fontColor(this.transcript.trim() ? Light.TEXT : Light.TEXT_SECONDARY)
            .textAlign(TextAlign.Center).wordBreak(WordBreak.BREAK_ALL).width('100%')
            .onAreaChange((_old: Area, area: Area): void => {
              if (this.phase !== 'idle' && Number(area.height) > Number(_old.height)) {
                this.captions.scrollEdge(Edge.Bottom);
              }
            })
        }.layoutWeight(1).width('100%').scrollBar(BarState.Auto)
      }
      MobileSheetActions({ actionHeight: 48 }) {
        Row({ space: 10 }) {
          if (this.phase === 'idle') {
            Button($r('app.string.mobile_moss_dictate')).height(48).layoutWeight(1).fontSize(15)
              .fontColor(neutralText())
              .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.SURFACE_ALT)
              .systemMaterial(actionButtonMaterial(neutralTint()))
              .onClick((): void => { if (this.phase === 'idle') { this.onDictate(); } })
            if (this.canRealtime) {
              Button($r('app.string.mobile_realtime_start')).height(48).layoutWeight(1).fontSize(15)
                .fontColor(neutralText())
                .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.SURFACE_ALT)
                .systemMaterial(actionButtonMaterial(neutralTint()))
                .onClick((): void => { if (this.phase === 'idle' && this.canRealtime) { this.onRealtime(); } })
            }
            Button($r('app.string.mobile_moss_start')).height(48).layoutWeight(1).fontSize(16).fontWeight(600)
              .fontColor(immersiveMaterialSupported() ? Color.White : Light.ON_ACCENT)
              .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.ACCENT)
              .systemMaterial(actionButtonMaterial(accentTint()))
              .enabled(this.available)
              .onClick((): void => { if (this.phase === 'idle' && this.available) { this.onStart(); } })
          } else {
            Button($r('app.string.mobile_moss_stop')).height(48).layoutWeight(1).fontSize(16).fontWeight(600)
              .fontColor(immersiveMaterialSupported() ? Color.White : Light.DANGER)
              .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.DANGER_SOFT)
              .systemMaterial(actionButtonMaterial(dangerTint()))
              .onClick((): void => { if (this.phase !== 'idle') { this.onStop(); } })
          }
        }.width('100%')
      }
    }.layoutWeight(1).width('100%').padding({ left: 16, right: 16, top: 8, bottom: 12 })
  }
}
