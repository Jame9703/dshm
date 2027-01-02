/**
 * 手机端朗读服务选项（C05，对齐 WebUI `ReadAloudSettings` 的端侧版本）。
 *
 * 只呈现系统离线语音：音色选择（立即生效并落本地偏好）、不可用音色禁用、
 * 旧别名/不可用在线音色提示、语言说明、设备能力状态，以及系统语音与云语音的边界。
 * 试听由底部操作栏触发（Shell 调 ReadAloud.start 播放固定示例句），本组件不直接接触引擎。
 */
import {
  READ_ALOUD_VOICES,
  readAloudLanguageLine,
  readAloudSelectionProblem,
  readAloudServiceNote,
  readAloudStatusLine,
  readAloudVoiceAvailable,
  readAloudVoiceDetail,
  readAloudVoiceLabel,
  readAloudVoiceNeedsDownload,
  readAloudVoiceNotice,
  readAloudVoiceSummary,
  storedReadAloudVoice
} from 'appstate';
import type { ReadAloudVoiceOption } from 'appstate';
import { Light, RADIUS_CARD, RADIUS_TILE } from './MobileTheme';

@Component
export struct MobileReadAloudSettings {
  @Prop @Watch('onCurrentVoiceChanged') currentVoice: string = 'female';
  @Prop @Watch('onPreviewingChanged') previewing: boolean = false;
  @Prop textReaderAvailable: boolean = false;
  applyVoice: (voice: string) => Promise<string> = (_voice: string): Promise<string> => Promise.resolve('');
  togglePreview: () => void = (): void => {};

  @State private selected: string = 'female';
  @State private busy: boolean = false;
  @State private note: string = '';
  @State private failed: boolean = false;

  private mounted: boolean = false;
  private opSerial: number = 0;

  aboutToAppear(): void {
    this.mounted = true;
    this.selected = storedReadAloudVoice(this.currentVoice);
    this.note = '';
    this.failed = false;
  }

  aboutToDisappear(): void {
    this.mounted = false;
    this.opSerial++;
  }

  private onCurrentVoiceChanged(): void {
    if (this.mounted && !this.busy) {
      this.selected = storedReadAloudVoice(this.currentVoice);
    }
  }

  private onPreviewingChanged(): void {
    if (this.mounted && !this.previewing && !this.busy) {
      this.failed = false;
    }
  }

  private chooseVoice(id: string): void {
    if (this.busy) {
      return;
    }
    const problem: string = readAloudSelectionProblem(id);
    if (problem.length > 0) {
      this.note = problem;
      this.failed = true;
      return;
    }
    if (id === this.selected && readAloudVoiceAvailable(id)) {
      this.note = `当前已是「${readAloudVoiceLabel(id)}」，可点底部按钮试听。`;
      this.failed = false;
      return;
    }
    this.busy = true;
    this.note = readAloudVoiceNeedsDownload(id) ? '正在切换并检查系统语音包，首次使用可能需要下载…' : '正在切换音色…';
    this.failed = false;
    const serial: number = ++this.opSerial;
    this.applyVoice(id).then((error: string): void => {
      if (!this.mounted || serial !== this.opSerial) {
        return;
      }
      this.busy = false;
      if (error.length === 0) {
        this.selected = id;
        this.note = `已切换并保存：${readAloudVoiceLabel(id)}。`;
        this.failed = false;
      } else {
        this.note = error;
        this.failed = true;
      }
    }).catch((err: Error): void => {
      if (!this.mounted || serial !== this.opSerial) {
        return;
      }
      this.busy = false;
      this.note = `切换音色失败：${err.message}`;
      this.failed = true;
    });
  }

  private rowTag(id: string): string {
    if (!readAloudVoiceAvailable(id)) {
      return '不可用';
    }
    if (id === this.selected) {
      return '当前';
    }
    return readAloudVoiceNeedsDownload(id) ? '需下载语音包' : '可选';
  }

  @Builder
  VoiceRow(option: ReadAloudVoiceOption) {
    Row({ space: 10 }) {
      Column({ space: 3 }) {
        Text(option.label)
          .fontSize(14)
          .fontWeight(600)
          .fontColor(option.available ? Light.TEXT : Light.TEXT_TERTIARY)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
        Text(option.detail)
          .fontSize(12)
          .lineHeight(17)
          .fontColor(Light.TEXT_TERTIARY)
        Text(option.engineLabel)
          .fontSize(11)
          .fontColor(Light.TEXT_SECONDARY)
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1)

      Text(this.rowTag(option.id))
        .fontSize(12)
        .fontWeight(600)
        .fontColor(!option.available ? Light.TEXT_TERTIARY
          : (option.id === this.selected ? Light.ACCENT : Light.TEXT_SECONDARY))
        .padding({ left: 10, right: 10, top: 5, bottom: 5 })
        .borderRadius(12)
        .backgroundColor(option.id === this.selected ? Light.ACCENT_SOFT : Light.SURFACE_MUTED)
    }
    .width('100%')
    .padding({ left: 14, right: 14, top: 10, bottom: 10 })
    .alignItems(VerticalAlign.Top)
    .opacity(option.available ? (this.busy ? 0.6 : 1) : 0.55)
    .onClick((): void => { this.chooseVoice(option.id); })
  }

  build() {
    Column({ space: 12 }) {
      Text('朗读服务')
        .fontSize(18)
        .fontWeight(700)
        .fontColor(Light.TEXT)
        .width('100%')

      Row({ space: 8 }) {
        Text(readAloudServiceNote())
          .fontSize(12)
          .lineHeight(18)
          .fontColor(Light.TEXT_SECONDARY)
          .layoutWeight(1)
      }
      .width('100%')
      .padding(12)
      .borderRadius(RADIUS_TILE)
      .backgroundColor(Light.ACCENT_SOFT_2)

      Column({ space: 6 }) {
        Text(readAloudVoiceSummary(this.selected))
          .fontSize(14)
          .fontWeight(600)
          .fontColor(Light.TEXT)
          .width('100%')
        Text(readAloudStatusLine(this.textReaderAvailable))
          .fontSize(12)
          .lineHeight(17)
          .fontColor(Light.TEXT_SECONDARY)
          .width('100%')
        Text(readAloudLanguageLine())
          .fontSize(12)
          .lineHeight(17)
          .fontColor(Light.TEXT_SECONDARY)
          .width('100%')
      }
      .width('100%')
      .padding(14)
      .borderRadius(RADIUS_CARD)
      .backgroundColor(Light.SURFACE_ELEVATED)
      .border({ width: 0.8, color: Light.BORDER })
      .alignItems(HorizontalAlign.Start)

      Column({ space: 0 }) {
        Text('系统朗读音色（点击立即切换并保存到本机）')
          .fontSize(12)
          .fontWeight(600)
          .fontColor(Light.TEXT_SECONDARY)
          .width('100%')
          .padding({ left: 14, right: 14, top: 12, bottom: 4 })
        ForEach(READ_ALOUD_VOICES, (option: ReadAloudVoiceOption, index: number) => {
          this.VoiceRow(option)
        }, (option: ReadAloudVoiceOption) => option.id)
      }
      .width('100%')
      .padding({ bottom: 6 })
      .borderRadius(RADIUS_CARD)
      .backgroundColor(Light.SURFACE_ELEVATED)
      .border({ width: 0.8, color: Light.BORDER })
      .alignItems(HorizontalAlign.Start)

      if (readAloudVoiceNotice(this.currentVoice).length > 0) {
        Text(readAloudVoiceNotice(this.currentVoice))
          .fontSize(12)
          .lineHeight(17)
          .fontColor(Light.TEXT_SECONDARY)
          .width('100%')
          .padding(12)
          .borderRadius(RADIUS_TILE)
          .backgroundColor(Light.SURFACE_MUTED)
      }

      Text('底部按钮用当前已保存的音色试听固定示例句，不读取任何会话内容；不会启动麦克风或收音。')
        .fontSize(12)
        .lineHeight(17)
        .fontColor(Light.TEXT_TERTIARY)
        .width('100%')

      if (this.note.length > 0) {
        Text(this.note)
          .fontSize(12)
          .lineHeight(18)
          .fontColor(this.failed ? Light.DANGER : Light.TEXT_SECONDARY)
          .width('100%')
          .padding(12)
          .borderRadius(RADIUS_TILE)
          .backgroundColor(this.failed ? Light.DANGER_SOFT : Light.ACCENT_SOFT_2)
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }
}
