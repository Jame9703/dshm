import { actionButtonMaterial, immersiveMaterialSupported, OcrService } from 'platform';
import { Light, accentTint, neutralText, neutralTint } from './MobileTheme';
import { copyMobileText } from './MarkdownView';

const HISTORY_MIN_SCALE: number = 1;
const HISTORY_MAX_SCALE: number = 4;
const HISTORY_TAP_SCALE: number = 2.5;
const OCR_PHASE_IDLE: number = 0;
const OCR_PHASE_BUSY: number = 1;
const OCR_PHASE_READY: number = 2;
const OCR_PHASE_EMPTY: number = 3;
const OCR_PHASE_FAILED: number = 4;

/**
 * 历史图片查看器只接收已加载的本机 data URL，不持有附件对象、不发起请求。
 * 文字提取只在用户点击时调用端侧 OCR，结果仅停留在内存预览，不自动复制、发送或落盘。
 */
@Component
export struct MobileHistoryImage {
  @Prop @Watch('onSourceChanged') source: string = '';
  onDecodeFailed: () => void = (): void => {};
  onInsertText: (text: string) => boolean = (_text: string): boolean => false;
  @State private scaleValue: number = HISTORY_MIN_SCALE;
  @State private offsetX: number = 0;
  @State private offsetY: number = 0;
  @State private materialSupported: boolean = false;
  @State private ocrPhase: number = OCR_PHASE_IDLE;
  @State private ocrText: string = '';
  @State private editing: boolean = false;
  private pinchStartScale: number = HISTORY_MIN_SCALE;
  private panStartX: number = 0;
  private panStartY: number = 0;
  private viewWidth: number = 0;
  private viewHeight: number = 0;
  private mounted: boolean = false;
  private ocrTicket: number = 0;

  aboutToAppear(): void {
    this.materialSupported = immersiveMaterialSupported();
    this.mounted = true;
    this.resetOcrState();
  }

  aboutToDisappear(): void {
    this.mounted = false;
    this.resetOcrState();
  }

  private onSourceChanged(): void {
    this.resetOcrState();
    this.restore();
  }

  private zoomed(): boolean {
    return this.scaleValue > 1.01;
  }

  private maxOffset(span: number): number {
    return Math.max(0, (span * (this.scaleValue - 1)) / 2);
  }

  private clampOffset(): void {
    const maxX: number = this.maxOffset(this.viewWidth);
    const maxY: number = this.maxOffset(this.viewHeight);
    this.offsetX = Math.max(-maxX, Math.min(maxX, this.offsetX));
    this.offsetY = Math.max(-maxY, Math.min(maxY, this.offsetY));
  }

  private resetOffset(): void {
    this.offsetX = 0;
    this.offsetY = 0;
  }

  private setScale(value: number): void {
    this.scaleValue = Math.max(HISTORY_MIN_SCALE, Math.min(HISTORY_MAX_SCALE, value));
    if (this.zoomed()) {
      this.clampOffset();
    } else {
      this.resetOffset();
    }
  }

  private restore(): void {
    this.scaleValue = HISTORY_MIN_SCALE;
    this.resetOffset();
  }

  private toggleZoom(): void {
    if (this.zoomed()) {
      this.restore();
      return;
    }
    this.scaleValue = HISTORY_TAP_SCALE;
    this.resetOffset();
    this.clampOffset();
  }

  /** 清理识别文本并推进票据，使在途结果与旧请求全部失效。 */
  private resetOcrState(): void {
    this.ocrTicket++;
    this.ocrPhase = OCR_PHASE_IDLE;
    this.ocrText = '';
    this.editing = false;
  }

  private isOcrCurrent(ticket: number, source: string): boolean {
    return this.mounted && ticket === this.ocrTicket && this.source === source
      && this.ocrPhase === OCR_PHASE_BUSY;
  }

  private dismissKeyboard(): void {
    try {
      this.getUIContext().getFocusController().clearFocus();
    } catch (_err) {
      return;
    }
  }

  private startOcr(): void {
    if (!this.mounted || this.ocrPhase === OCR_PHASE_BUSY || this.source.length === 0) {
      return;
    }
    const ticket: number = ++this.ocrTicket;
    const source: string = this.source;
    this.ocrText = '';
    this.editing = false;
    this.ocrPhase = OCR_PHASE_BUSY;
    OcrService.recognizeDataUrl(source, (): boolean => this.isOcrCurrent(ticket, source))
      .then((text: string): void => { this.applyOcrResult(ticket, source, text); })
      .catch((_err: Object): void => { this.applyOcrFailure(ticket, source); });
  }

  private applyOcrResult(ticket: number, source: string, text: string): void {
    if (!this.isOcrCurrent(ticket, source)) {
      return;
    }
    const value: string = text;
    if (value.trim().length === 0) {
      this.ocrText = '';
      this.editing = false;
      this.ocrPhase = OCR_PHASE_EMPTY;
      return;
    }
    this.ocrText = value;
    this.editing = false;
    this.ocrPhase = OCR_PHASE_READY;
  }

  private applyOcrFailure(ticket: number, source: string): void {
    if (!this.isOcrCurrent(ticket, source)) {
      return;
    }
    this.ocrText = '';
    this.editing = false;
    this.ocrPhase = OCR_PHASE_FAILED;
  }

  private retryOcr(): void {
    if (this.ocrPhase === OCR_PHASE_EMPTY || this.ocrPhase === OCR_PHASE_FAILED) {
      this.startOcr();
    }
  }

  private backToImage(): void {
    if (this.ocrPhase === OCR_PHASE_IDLE) {
      return;
    }
    this.dismissKeyboard();
    this.resetOcrState();
  }

  private updateOcrText(value: string): void {
    if (this.ocrPhase !== OCR_PHASE_READY) {
      return;
    }
    this.ocrText = value;
  }

  private copyResult(): void {
    if (this.ocrPhase !== OCR_PHASE_READY || this.ocrText.trim().length === 0) {
      return;
    }
    copyMobileText(this.getUIContext(), this.ocrText);
  }

  private insertDraft(): void {
    if (this.ocrPhase !== OCR_PHASE_READY || this.ocrText.trim().length === 0) {
      return;
    }
    const text: string = this.ocrText;
    let inserted: boolean = false;
    try {
      inserted = this.onInsertText(text) === true;
    } catch (_err) {
      inserted = false;
    }
    if (!inserted) {
      this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_image_ocr_insert_unavailable') });
      return;
    }
    this.dismissKeyboard();
    this.resetOcrState();
  }

  build() {
    Column({ space: 10 }) {
      // Keep result actions reachable above the editor even when the IME overlays a large sheet.
      if (this.ocrPhase === OCR_PHASE_READY) {
        Row({ space: 8 }) {
          Button() {
            Text($r('app.string.mobile_image_ocr_back'))
              .fontSize(15)
              .fontWeight(600)
              .fontColor(neutralText())
          }
          .height(44)
          .layoutWeight(1)
          .padding(0)
          .backgroundColor(this.materialSupported ? neutralTint() : Light.SURFACE_ALT)
          .systemMaterial(actionButtonMaterial(neutralTint()))
          .focusOnTouch(false)
          .onClick((): void => { this.backToImage(); })
          Button() {
            Text($r('app.string.mobile_image_ocr_copy'))
              .fontSize(15)
              .fontWeight(600)
              .fontColor(neutralText())
          }
          .height(44)
          .layoutWeight(1)
          .padding(0)
          .backgroundColor(this.materialSupported ? neutralTint() : Light.SURFACE_ALT)
          .systemMaterial(actionButtonMaterial(neutralTint()))
          .enabled(this.ocrText.trim().length > 0)
          .focusOnTouch(false)
          .onClick((): void => { this.copyResult(); })
          Button() {
            Text($r('app.string.mobile_image_ocr_insert'))
              .fontSize(15)
              .fontWeight(600)
              .fontColor(Color.White)
          }
          .height(44)
          .layoutWeight(1)
          .padding(0)
          .backgroundColor(this.materialSupported ? accentTint() : Light.ACCENT)
          .systemMaterial(actionButtonMaterial(accentTint()))
          .enabled(this.ocrText.trim().length > 0)
          .focusOnTouch(false)
          .onClick((): void => { this.insertDraft(); })
        }
        .width('100%')
        .padding({ left: 4, right: 4, bottom: 4 })
      }
      if (this.ocrPhase === OCR_PHASE_IDLE) {
        Stack({ alignContent: Alignment.Center }) {
          Image(this.source)
            .width('100%')
            .height('100%')
            .objectFit(ImageFit.Contain)
            .scale({ x: this.scaleValue, y: this.scaleValue })
            .translate({ x: this.offsetX, y: this.offsetY })
            .onAreaChange((_oldArea: Area, newArea: Area): void => {
              this.viewWidth = Number(newArea.width);
              this.viewHeight = Number(newArea.height);
              this.clampOffset();
            })
            .onError((): void => { this.onDecodeFailed(); })
            .gesture(
              GestureGroup(GestureMode.Parallel,
                PanGesture({ fingers: 1, direction: PanDirection.All, distance: 4 })
                  .onActionStart((_event: GestureEvent): void => {
                    if (this.zoomed()) {
                      this.panStartX = this.offsetX;
                      this.panStartY = this.offsetY;
                    }
                  })
                  .onActionUpdate((event: GestureEvent): void => {
                    if (!this.zoomed()) {
                      return;
                    }
                    const maxX: number = this.maxOffset(this.viewWidth);
                    const maxY: number = this.maxOffset(this.viewHeight);
                    this.offsetX = Math.max(-maxX, Math.min(maxX, this.panStartX + event.offsetX));
                    this.offsetY = Math.max(-maxY, Math.min(maxY, this.panStartY + event.offsetY));
                  })
                  .onActionEnd((): void => { this.clampOffset(); })
                  .onActionCancel((): void => { this.clampOffset(); }),
                PinchGesture({ fingers: 2 })
                  .onActionStart((): void => { this.pinchStartScale = this.scaleValue; })
                  .onActionUpdate((event: GestureEvent): void => {
                    this.setScale(this.pinchStartScale * event.scale);
                  })
                  .onActionEnd((): void => { this.pinchStartScale = this.scaleValue; }),
                TapGesture({ count: 2 })
                  .onAction((): void => { this.toggleZoom(); })
              )
            )
        }
        .width('100%')
        .layoutWeight(1)
        .padding(10)
        .borderRadius(18)
        .backgroundColor(Light.SURFACE_ALT)
        .clip(true)
      } else {
        Column() {
          if (this.ocrPhase === OCR_PHASE_READY) {
            Row({ space: 6 }) {
              SymbolGlyph($r('sys.symbol.doc_text'))
                .fontSize(15)
                .fontColor([Light.ACCENT])
              Text($r('app.string.mobile_image_ocr_result_title'))
                .fontSize(13)
                .fontWeight(FontWeight.Medium)
                .fontColor(Light.TEXT_SECONDARY)
              Blank()
              Text($r('app.string.mobile_image_ocr_result_hint'))
                .fontSize(12)
                .fontColor(Light.TEXT_TERTIARY)
            }
            .width('100%')
            .padding({ left: 2, right: 2, bottom: 8 })
            TextArea({ text: this.ocrText, placeholder: $r('app.string.mobile_image_ocr_placeholder') })
              .fontSize(15)
              .lineHeight(23)
              .fontColor(Light.TEXT)
              .placeholderColor(Light.TEXT_TERTIARY)
              .caretColor(Light.ACCENT)
              .backgroundColor(Light.SURFACE)
              .borderRadius(14)
              .border({ width: 1, color: this.editing ? Light.ACCENT : Light.BORDER })
              .padding(12)
              .width('100%')
              .layoutWeight(1)
              .onChange((value: string): void => { this.updateOcrText(value); })
              .onEditChange((value: boolean): void => { this.editing = value; })
          } else if (this.ocrPhase === OCR_PHASE_BUSY) {
            Column({ space: 12 }) {
              LoadingProgress()
                .width(32)
                .height(32)
                .color(Light.ACCENT)
              Text($r('app.string.mobile_image_ocr_busy'))
                .fontSize(14)
                .fontColor(Light.TEXT_SECONDARY)
            }
            .width('100%')
            .layoutWeight(1)
            .justifyContent(FlexAlign.Center)
          } else if (this.ocrPhase === OCR_PHASE_EMPTY) {
            Column({ space: 10 }) {
              SymbolGlyph($r('sys.symbol.doc_text'))
                .fontSize(34)
                .fontColor([Light.TEXT_TERTIARY])
              Text($r('app.string.mobile_image_ocr_empty'))
                .fontSize(15)
                .fontWeight(FontWeight.Medium)
                .fontColor(Light.TEXT)
              Text($r('app.string.mobile_image_ocr_empty_hint'))
                .fontSize(13)
                .lineHeight(19)
                .fontColor(Light.TEXT_SECONDARY)
                .textAlign(TextAlign.Center)
            }
            .width('100%')
            .layoutWeight(1)
            .padding({ left: 12, right: 12 })
            .justifyContent(FlexAlign.Center)
          } else {
            Column({ space: 10 }) {
              SymbolGlyph($r('sys.symbol.exclamationmark_circle'))
                .fontSize(34)
                .fontColor([Light.WARNING])
              Text($r('app.string.mobile_image_ocr_failed'))
                .fontSize(15)
                .fontWeight(FontWeight.Medium)
                .fontColor(Light.TEXT)
              Text($r('app.string.mobile_image_ocr_failed_hint'))
                .fontSize(13)
                .lineHeight(19)
                .fontColor(Light.TEXT_SECONDARY)
                .textAlign(TextAlign.Center)
            }
            .width('100%')
            .layoutWeight(1)
            .padding({ left: 12, right: 12 })
            .justifyContent(FlexAlign.Center)
          }
        }
        .width('100%')
        .layoutWeight(1)
        .padding(12)
        .borderRadius(18)
        .backgroundColor(Light.SURFACE_ALT)
        .clip(true)
      }

      if (this.ocrPhase === OCR_PHASE_IDLE) {
        Row({ space: 10 }) {
          Button() {
            Text(this.zoomed() ? $r('app.string.mobile_history_image_zoom_out') : $r('app.string.mobile_history_image_zoom_in'))
              .fontSize(15)
              .fontWeight(600)
              .fontColor(neutralText())
          }
          .height(44)
          .layoutWeight(1)
          .padding(0)
          .backgroundColor(this.materialSupported ? neutralTint() : Light.SURFACE_ALT)
          .systemMaterial(actionButtonMaterial(neutralTint()))
          .onClick((): void => { this.toggleZoom(); })
          Button() {
            Text($r('app.string.mobile_image_ocr_extract'))
              .fontSize(15)
              .fontWeight(600)
              .fontColor(Color.White)
          }
          .height(44)
          .layoutWeight(1)
          .padding(0)
          .backgroundColor(this.materialSupported ? accentTint() : Light.ACCENT)
          .systemMaterial(actionButtonMaterial(accentTint()))
          .onClick((): void => { this.startOcr(); })
        }
        .width('100%')
        .padding({ left: 4, right: 4, bottom: 4 })
      } else if (this.ocrPhase !== OCR_PHASE_READY) {
        Row({ space: 10 }) {
          Button() {
            Text($r('app.string.mobile_image_ocr_back'))
              .fontSize(15)
              .fontWeight(600)
              .fontColor(neutralText())
          }
          .height(44)
          .layoutWeight(1)
          .padding(0)
          .backgroundColor(this.materialSupported ? neutralTint() : Light.SURFACE_ALT)
          .systemMaterial(actionButtonMaterial(neutralTint()))
          .onClick((): void => { this.backToImage(); })
          if (this.ocrPhase !== OCR_PHASE_BUSY) {
            Button() {
              Text($r('app.string.mobile_image_ocr_retry'))
                .fontSize(15)
                .fontWeight(600)
                .fontColor(Color.White)
            }
            .height(44)
            .layoutWeight(1)
            .padding(0)
            .backgroundColor(this.materialSupported ? accentTint() : Light.ACCENT)
            .systemMaterial(actionButtonMaterial(accentTint()))
            .onClick((): void => { this.retryOcr(); })
          }
        }
        .width('100%')
        .padding({ left: 4, right: 4, bottom: 4 })
      }
    }
    .width('100%')
    .height('100%')
  }
}