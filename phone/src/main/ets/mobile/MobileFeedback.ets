/** 会话和回复反馈均只在确认后写入，关闭/切换会话不回放请求。 */
import { WebUiGlyph, WebUiIcon } from './WebUiIcon';
import { MobileSheetActions } from './MobileSheetActions';
import { LengthMetrics } from '@kit.ArkUI';
import { FEEDBACK_CATEGORIES } from 'appstate';
import type { FeedbackCategory, FeedbackRow } from 'appstate';
import { actionButtonMaterial, immersiveMaterialSupported } from 'platform';
import { Light, accentTint, dangerTint } from './MobileTheme';

@Component
export struct MobileFeedback {
  @Prop sessionLevel: boolean = false;
  @Prop original: FeedbackRow;
  @Prop choice: string = '';
  @Prop hostLabel: string = '';
  @Prop canSubmit: boolean = false;
  send: (row: FeedbackRow, withdraw: boolean) => Promise<string> =
    (_row: FeedbackRow, _withdraw: boolean): Promise<string> => Promise.resolve('feedback.unavailable');

  @State private rating: string = '';
  @State private note: string = '';
  @State private category: string = '';
  @State private submitting: boolean = false;
  @State private status: string = '';
  private mounted: boolean = false;

  aboutToAppear(): void {
    this.mounted = true;
    this.rating = !this.sessionLevel && (this.choice === 'positive' || this.choice === 'negative')
      ? this.choice : this.original.rating;
    this.note = this.original.note;
    this.category = this.original.category;
  }

  aboutToDisappear(): void {
    this.mounted = false;
  }

  private changed(): boolean {
    if (this.sessionLevel) { return true; }
    return this.rating.length > 0 && (this.original.rating !== this.rating ||
      this.note.trim() !== this.original.note || this.original.category !== this.category);
  }

  private confirmFeedback(withdraw: boolean): void {
    if (!this.canSubmit || this.submitting || !this.mounted ||
      (withdraw ? !this.original.version : !this.changed())) {
      return;
    }
    const draft: FeedbackRow = {
      messageId: this.original.messageId,
      version: this.original.version,
      rating: this.rating,
      category: this.category,
      note: this.note.trim()
    };
    this.getUIContext().showAlertDialog({
      title: this.sessionLevel ? $r('app.string.mobile_session_feedback_confirm')
        : withdraw ? $r('app.string.mobile_feedback_confirm_remove') : $r('app.string.mobile_feedback_confirm'),
      message: this.sessionLevel ? $r('app.string.mobile_session_feedback_notice', this.hostLabel)
        : $r('app.string.mobile_feedback_notice', this.hostLabel),
      primaryButton: { value: $r('app.string.mobile_feedback_cancel'), action: (): void => {} },
      secondaryButton: {
        value: withdraw ? $r('app.string.mobile_feedback_remove') : $r('app.string.mobile_feedback_submit'),
        action: (): void => { this.submitConfirmed(draft, withdraw).catch((_err: Object) => {}); }
      }
    });
  }

  private async submitConfirmed(draft: FeedbackRow, withdraw: boolean): Promise<void> {
    if (this.submitting || !this.mounted || !this.canSubmit || this.original.messageId !== draft.messageId ||
      this.original.version !== draft.version || draft.rating !== this.rating || draft.note !== this.note.trim()
      || draft.category !== this.category) {
      return;
    }
    this.submitting = true;
    try {
      const code: string = await this.send(draft, withdraw);
      if (this.mounted && code !== 'feedback.saved' && code !== 'feedback.withdrawn') {
        this.status = code;
      }
    } catch (err) {
      if (this.mounted) { this.status = 'feedback.failed'; }
    } finally {
      if (this.mounted) { this.submitting = false; }
    }
  }

  @Builder
  RatingChoice(value: string, label: Resource, icon: WebUiGlyph) {
    Row({ space: 8 }) {
      WebUiIcon({ glyph: icon, iconSize: 17, filled: this.rating === value,
        color: this.rating === value ? Light.ACCENT : Light.TEXT_SECONDARY })
      Text(label)
        .fontSize(14)
        .fontWeight(FontWeight.Medium)
        .fontColor(this.rating === value ? Light.ACCENT : Light.TEXT)
    }
    .layoutWeight(1)
    .height(49)
    .borderRadius(16)
    .justifyContent(FlexAlign.Center)
    .accessibilityGroup(true)
    .accessibilitySelected(this.rating === value)
    .backgroundColor(this.rating === value ? Light.ACCENT_SOFT : Light.PRESS_BG)
    .stateStyles({ pressed: { .opacity(0.7) } })
    .onClick((): void => { this.rating = value; this.status = ''; })
  }

  build() {
    Column({ space: 12 }) {
      Scroll() {
        Column({ space: 12 }) {
          if (!this.sessionLevel) {
            Row({ space: 10 }) {
              this.RatingChoice('positive', $r('app.string.mobile_feedback_good'), WebUiGlyph.FEEDBACK)
              this.RatingChoice('negative', $r('app.string.mobile_feedback_bad'), WebUiGlyph.DISLIKE)
            }
            .width('100%')
          }
          Text($r('app.string.mobile_feedback_category'))
            .fontSize(13)
            .fontColor(Light.TEXT_SECONDARY)
          Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(7), cross: LengthMetrics.vp(8) } }) {
            ForEach(FEEDBACK_CATEGORIES, (item: FeedbackCategory) => {
              Button(item.label)
                .backgroundColor(this.category === item.id ? Light.ACCENT_SOFT : Light.PRESS_BG)
                .fontColor(this.category === item.id ? Light.ACCENT : Light.TEXT)
                .fontSize(13)
                .padding({ left: 13, right: 13 })
                .height(37)
                .accessibilitySelected(this.category === item.id)
                .onClick((): void => { this.category = this.category === item.id ? '' : item.id; this.status = ''; })
            }, (item: FeedbackCategory) => item.id)
          }
          .width('100%')
          TextArea({ text: this.note, placeholder: $r('app.string.mobile_feedback_note') })
            .height(86)
            .fontSize(15)
            .fontColor(Light.TEXT)
            .placeholderColor(Light.TEXT_TERTIARY)
            .backgroundColor(Light.PRESS_BG)
            .borderRadius(16)
            .onChange((value: string): void => { this.note = value; this.status = ''; })
          Text(this.sessionLevel ? $r('app.string.mobile_session_feedback_notice', this.hostLabel)
            : $r('app.string.mobile_feedback_notice', this.hostLabel))
            .fontSize(12)
            .lineHeight(18)
            .fontColor(Light.TEXT_SECONDARY)
          if (!this.canSubmit || this.status) {
            Text(this.sessionLevel ? (!this.canSubmit || this.status === 'feedback.unavailable' ||
              this.status === 'feedback.conflict' ? $r('app.string.mobile_session_feedback_stale')
              : $r('app.string.mobile_session_feedback_pending'))
              : !this.canSubmit || this.status === 'feedback.conflict' ? $r('app.string.mobile_feedback_stale')
              : this.status === 'feedback.note-too-large' ? $r('app.string.mobile_feedback_overflow')
              : $r('app.string.mobile_feedback_failed'))
              .fontSize(13)
              .lineHeight(19)
              .fontColor(Light.DANGER)
          }
        }
        .alignItems(HorizontalAlign.Start)
        .width('100%')
        .padding({ top: 8, bottom: 4 })
        .enabled(!this.submitting)
      }
      .align(Alignment.TopStart)
      .layoutWeight(1)
      .width('100%')
      MobileSheetActions({ actionHeight: 46 }) {
        Row({ space: 10 }) {
          if (this.original.version) {
            Button() {
              Text($r('app.string.mobile_feedback_remove'))
                .fontSize(15)
                .fontWeight(600)
                .fontColor(Color.White)
            }
            .height(46)
            .padding({ left: 16, right: 16 })
            .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.DANGER)
            .systemMaterial(actionButtonMaterial(dangerTint()))
            .onClick((): void => { this.confirmFeedback(true); })
          }
          Button() {
            Text($r('app.string.mobile_feedback_review'))
              .fontSize(15)
              .fontWeight(600)
              .fontColor(Color.White)
          }
          .height(46)
          .layoutWeight(1)
          .padding(0)
          .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.ACCENT)
          .systemMaterial(actionButtonMaterial(accentTint()))
          .enabled(this.changed())
          .onClick((): void => { this.confirmFeedback(false); })
        }
        .width('100%')
        .enabled(this.canSubmit && !this.submitting)
      }
    }
    .padding({ left: 17, right: 17, bottom: 18 })
    .width('100%')
    .layoutWeight(1)
  }
}
