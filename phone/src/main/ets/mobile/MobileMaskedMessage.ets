import { KEY_APP_FOREGROUND_ACTIVE } from 'platform';
import { displayPieces, maskedDisplay } from './MobileSecretDisplay';
import type { DisplayPiece } from './MobileSecretDisplay';
import { splitMobileReferenceText } from './MobileReferenceText';
import type { MobileReferenceRun } from './MobileReferenceText';

interface MaskedRun {
  label: string;
  reference: boolean;
  start: number;
  end: number;
}

@Component
export struct MobileMaskedMessage {
  @Prop @Watch('onContentChanged') text: string = '';
  @Prop labels: string[] = [];
  @Prop family: string = '';
  @Prop bodySize: number = 15;
  @Prop dark: boolean = false;
  @StorageProp(KEY_APP_FOREGROUND_ACTIVE) @Watch('onForegroundChanged') foreground: boolean = true;
  @State private shown: number = -1;
  @State private revision: number = 0;
  private hideTimer: number = -1;

  private hide(): void {
    if (this.hideTimer >= 0) {
      clearTimeout(this.hideTimer);
      this.hideTimer = -1;
    }
    this.shown = -1;
  }

  private onContentChanged(): void {
    this.hide();
    this.revision++;
  }

  private onForegroundChanged(): void {
    if (!this.foreground) { this.hide(); }
  }

  aboutToDisappear(): void {
    this.hide();
  }

  private toggle(start: number): void {
    const opening: boolean = this.shown !== start;
    this.hide();
    if (!opening || !this.foreground) { return; }
    this.shown = start;
    this.hideTimer = setTimeout((): void => { this.hide(); }, 10000);
  }

  private runs(): MaskedRun[] {
    const result: MaskedRun[] = [];
    const pieces: DisplayPiece[] = displayPieces(this.text);
    for (const piece of pieces) {
      if (piece.hidden) {
        result.push({ label: piece.text, reference: false, start: piece.start, end: piece.end });
      } else {
        const runs: MobileReferenceRun[] = splitMobileReferenceText(piece.text, this.labels);
        for (const part of runs) {
          result.push({ label: part.text, reference: part.reference, start: -1, end: -1 });
        }
      }
    }
    return result;
  }

  build() {
    Text() {
      ForEach(this.runs(), (part: MaskedRun) => {
        if (part.start >= 0) {
          Span(this.shown === part.start ? this.text.substring(part.start, part.end) : part.label)
            .fontWeight(FontWeight.Medium)
          ImageSpan(this.shown === part.start ? $r('app.media.mobile_secret_hide') : $r('app.media.mobile_secret_reveal'))
            .width(24)
            .height(20)
            .verticalAlign(ImageSpanAlignment.CENTER)
            .accessibilityText(this.shown === part.start ? $r('app.string.mobile_secret_hide') : $r('app.string.mobile_secret_reveal'))
            .onClick((): void => { this.toggle(part.start); })
        } else if (part.reference) {
          Span(part.label)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.dark ? '#A8C7FF' : '#1E46BE')
            .textBackgroundStyle({ color: this.dark ? '#39445C' : '#DCE6FA', radius: 6 })
        } else {
          Span(part.label)
        }
      }, (part: MaskedRun, index: number): string =>
        String(this.revision) + ':' + index + ':' + part.start + ':' + part.end + ':' + (this.shown === part.start))
    }
    .fontFamily(this.family)
    .fontSize(this.bodySize)
    .lineHeight(this.bodySize + 7)
    .fontColor(this.dark ? '#F2F2F2' : '#1E2025')
    .accessibilityText(maskedDisplay(this.text))
    .accessibilityDescription($r('app.string.mobile_secret_hint'))
    .onVisibleAreaChange([0], (visible: boolean, ratio: number): void => {
      if (!visible || ratio <= 0) { this.hide(); }
    })
  }
}
