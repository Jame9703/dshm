import { MobileSheetActions } from './MobileSheetActions';
import { WebUiIcon, WebUiGlyph } from './WebUiIcon';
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
  @Prop actionBusy: boolean = false;
  @Prop readOnly: boolean = false;
  @Prop previewOnly: boolean = false;
  @Prop illustrationOnly: boolean = false;
  @Prop @Watch('onOcrOpenChanged') ocrOpen: boolean = false;
  onOcrChange?: (open: boolean) => void;
  onDecodeFailed: () => void = (): void => {};
  onInsertText: (text: string) => boolean = (_text: string): boolean => false;
  onImageAction: (action: string) => void = (_action: string): void => {};
  onShare?: (text: string) => Promise<boolean>;
  @State private scaleValue: number = HISTORY_MIN_SCALE;
  @State private offsetX: number = 0;
  @State private offsetY: number = 0;
  @State private materialSupported: boolean = false;
  @State private ocrPhase: number = OCR_PHASE_IDLE;
  @State private ocrText: string = '';
  @State private editing: boolean = false;
  @State private sharing: boolean = false;
  private imageAspect: number = 0;
  private firstId: number = -1;
  private secondId: number = -1;
  private focusX: number = 0;
  private focusY: number = 0;
  private distance: number = 0;
  private multiTouch: boolean = false;
  private viewWidth: number = 0;
  private viewHeight: number = 0;
  private mounted: boolean = false;
  private ocrTicket: number = 0;
  private shareTicket: number = 0;
  private suppressOcrNotify: boolean = false;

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
    this.imageAspect = 0;
    this.restore();
  }

  private zoomed(): boolean {
    return this.scaleValue > 1.01;
  }

  /** Only the visible pixels of a contained image may travel beyond the viewport. */
  private clampOffset(): void {
    if (this.viewWidth <= 0 || this.viewHeight <= 0) { return; }
    const aspect: number = this.imageAspect;
    const width: number = aspect > 0 ? Math.min(this.viewWidth, this.viewHeight * aspect) : this.viewWidth;
    const height: number = aspect > 0 ? Math.min(this.viewHeight, this.viewWidth / aspect) : this.viewHeight;
    const maxX: number = Math.max(0, (width * this.scaleValue - this.viewWidth) / 2);
    const maxY: number = Math.max(0, (height * this.scaleValue - this.viewHeight) / 2);
    this.offsetX = Math.max(-maxX, Math.min(maxX, this.offsetX));
    this.offsetY = Math.max(-maxY, Math.min(maxY, this.offsetY));
  }

  private resetTouches(): void {
    this.firstId = -1;
    this.secondId = -1;
    this.distance = 0;
  }

  // Use untransformed viewport coordinates. Changing the finger set establishes
  // a new origin without altering the last rendered scale or position.
  private handleImageTouch(event: TouchEvent): void {
    if (event.type === TouchType.Cancel) {
      this.resetTouches();
      return;
    }
    let first: TouchObject | undefined = undefined;
    let second: TouchObject | undefined = undefined;
    for (const point of event.touches) {
      if (event.type === TouchType.Up && event.changedTouches.some((up: TouchObject): boolean => up.id === point.id)) {
        continue;
      }
      if (first === undefined) {
        first = point;
      } else {
        second = point;
        break;
      }
    }
    if (first === undefined) {
      this.resetTouches();
      return;
    }
    if (event.type === TouchType.Down && this.firstId < 0) { this.multiTouch = false; }
    if (second !== undefined) { this.multiTouch = true; }
    const x: number = second === undefined ? first.x : (first.x + second.x) * 0.5;
    const y: number = second === undefined ? first.y : (first.y + second.y) * 0.5;
    const span: number = second === undefined ? 0 : Math.hypot(second.x - first.x, second.y - first.y);
    const a: number = second === undefined ? first.id : Math.min(first.id, second.id);
    const b: number = second === undefined ? -1 : Math.max(first.id, second.id);
    if (event.type === TouchType.Move && this.firstId === a && this.secondId === b) {
      const scale: number = this.scaleValue;
      const target: number = span >= 6 && this.distance >= 6 ? scale * span / this.distance : scale;
      const next: number = Math.max(HISTORY_MIN_SCALE, Math.min(HISTORY_MAX_SCALE, target));
      if (next > HISTORY_MIN_SCALE) {
        const ratio: number = next / scale;
        const cx: number = this.viewWidth * 0.5;
        const cy: number = this.viewHeight * 0.5;
        this.offsetX = x - cx - (this.focusX - cx - this.offsetX) * ratio;
        this.offsetY = y - cy - (this.focusY - cy - this.offsetY) * ratio;
        this.scaleValue = next;
        this.clampOffset();
      } else if (scale !== HISTORY_MIN_SCALE) {
        this.scaleValue = HISTORY_MIN_SCALE;
        this.resetOffset();
      }
    }
    // Update even at the edge so reversing direction moves immediately.
    this.firstId = a;
    this.secondId = b;
    this.focusX = x;
    this.focusY = y;
    this.distance = span;
  }

  private resetOffset(): void {
    this.offsetX = 0;
    this.offsetY = 0;
  }

  private restore(): void {
    this.resetTouches();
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

  private notifyOcrChange(open: boolean): void {
    if (this.suppressOcrNotify || this.onOcrChange === undefined) {
      return;
    }
    try {
      this.onOcrChange(open);
    } catch (_err) {
      return;
    }
  }

  private onOcrOpenChanged(): void {
    if (this.ocrOpen || !this.mounted || this.ocrPhase === OCR_PHASE_IDLE) {
      return;
    }
    this.suppressOcrNotify = true;
    try {
      this.backToImage();
    } finally {
      this.suppressOcrNotify = false;
    }
  }

  /** 取消在途分享的结果回写与提示，换源、离页或切换识别态时调用。 */
  private cancelShare(): void {
    this.shareTicket++;
    this.sharing = false;
  }

  /** 清理识别文本并推进票据，使在途结果与旧请求全部失效。 */
  private resetOcrState(): void {
    this.cancelShare();
    const wasOpen: boolean = this.ocrPhase !== OCR_PHASE_IDLE;
    this.ocrTicket++;
    this.ocrPhase = OCR_PHASE_IDLE;
    this.ocrText = '';
    this.editing = false;
    if (wasOpen && this.mounted) {
      this.notifyOcrChange(false);
    }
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
    if (this.actionBusy) {
      return;
    }
    this.cancelShare();
    const ticket: number = ++this.ocrTicket;
    const source: string = this.source;
    this.ocrText = '';
    this.editing = false;
    this.ocrPhase = OCR_PHASE_BUSY;
    this.notifyOcrChange(true);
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

  /** 仅在用户显式点击复制/保存时向宿主发起一次图片操作，忙态由宿主维护。 */
  private requestImageAction(action: string): void {
    if (this.actionBusy || this.source.length === 0) {
      return;
    }
    if (action !== 'copy' && action !== 'save') {
      return;
    }
    if (this.ocrPhase !== OCR_PHASE_IDLE) {
      return;
    }
    try {
      this.onImageAction(action);
    } catch (_err) {
      return;
    }
  }

  private requestShareImage(): void {
    if (this.ocrPhase !== OCR_PHASE_IDLE || this.source.length === 0) {
      return;
    }
    // Empty text requests the original file. OCR sharing always requires nonblank text.
    this.beginShare('');
  }

  private requestShareText(): void {
    if (this.ocrPhase !== OCR_PHASE_READY || this.ocrText.trim().length === 0) {
      return;
    }
    this.beginShare(this.ocrText);
  }

  /** 分享为只读操作：仅受忙态、预览态、在途请求与回调存在性约束，不受 readOnly 限制。 */
  private beginShare(text: string): void {
    if (!this.mounted || this.actionBusy || this.sharing || this.previewOnly) {
      return;
    }
    const callback: ((text: string) => Promise<boolean>) | undefined = this.onShare;
    if (callback === undefined) {
      return;
    }
    const ticket: number = ++this.shareTicket;
    const source: string = this.source;
    this.sharing = true;
    try {
      callback(text).then((shared: boolean): void => {
        this.finishShare(ticket, source, shared === true);
      }).catch((_err: Object): void => {
        this.finishShare(ticket, source, false);
      });
    } catch (_err) {
      this.finishShare(ticket, source, false);
    }
  }

  private finishShare(ticket: number, source: string, shared: boolean): void {
    if (!this.mounted || ticket !== this.shareTicket || this.source !== source) {
      return;
    }
    this.sharing = false;
    if (shared) {
      return;
    }
    try {
      this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_files_share_failed') });
    } catch (_err) {
      return;
    }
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
    if (this.readOnly) {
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
        MobileSheetActions({ actionHeight: 48 }) {
          Row({ space: 8 }) {
            if (!this.previewOnly && this.onShare !== undefined) {
              Button({ type: ButtonType.Circle }) {
                WebUiIcon({ glyph: WebUiGlyph.SHARE, iconSize: 19, color: neutralText() })
              }
              .width(44)
              .height(44)
              .padding(0)
              .backgroundColor(this.materialSupported ? Color.Transparent : Light.SURFACE_ALT)
              .systemMaterial(actionButtonMaterial(neutralTint()))
              .enabled(this.ocrText.trim().length > 0 && !this.actionBusy && !this.sharing)
              .accessibilityText($r('app.string.mobile_image_share_text'))
              .focusOnTouch(false)
              .onClick((): void => { this.requestShareText(); })
            }
            if (this.onOcrChange === undefined) {
              Button() {
                Text($r('app.string.mobile_image_ocr_back'))
                  .fontSize(15)
                  .fontWeight(600)
                  .fontColor(neutralText())
              }
              .height(44)
              .layoutWeight(1)
              .padding(0)
              .backgroundColor(this.materialSupported ? Color.Transparent : Light.SURFACE_ALT)
              .systemMaterial(actionButtonMaterial(neutralTint()))
              .focusOnTouch(false)
              .onClick((): void => { this.backToImage(); })
            }
            Button() {
              Text($r('app.string.mobile_image_ocr_copy'))
                .fontSize(15)
                .fontWeight(600)
                .fontColor(neutralText())
            }
            .height(44)
            .layoutWeight(1)
            .padding(0)
            .backgroundColor(this.materialSupported ? Color.Transparent : Light.SURFACE_ALT)
            .systemMaterial(actionButtonMaterial(neutralTint()))
            .enabled(this.ocrText.trim().length > 0)
            .focusOnTouch(false)
            .onClick((): void => { this.copyResult(); })
            if (!this.readOnly) {
              Button() {
                Text($r('app.string.mobile_image_ocr_insert'))
                  .fontSize(15)
                  .fontWeight(600)
                  .fontColor(Color.White)
              }
              .height(44)
              .layoutWeight(1)
              .padding(0)
              .backgroundColor(this.materialSupported ? Color.Transparent : Light.ACCENT)
              .systemMaterial(actionButtonMaterial(accentTint()))
              .enabled(this.ocrText.trim().length > 0)
              .focusOnTouch(false)
              .onClick((): void => { this.insertDraft(); })
            }
          }
          .width('100%')
          .padding({ left: 4, right: 4, bottom: 4 })
        }
      }
      if (this.ocrPhase === OCR_PHASE_IDLE) {
        Stack({ alignContent: Alignment.TopEnd }) {
          Stack({ alignContent: Alignment.Center }) {
            Image(this.source)
              .width('100%')
              .height('100%')
              .objectFit(ImageFit.Contain)
              .scale({ x: this.scaleValue, y: this.scaleValue })
              .translate({ x: this.offsetX, y: this.offsetY })
              .onComplete((info) => {
                if (info && info.width > 0 && info.height > 0) {
                  this.imageAspect = info.width / info.height;
                  this.clampOffset();
                }
              })
              .onError((): void => { this.onDecodeFailed(); })
              .hitTestBehavior(HitTestMode.None)
          }
          .width('100%')
          .height('100%')
          .onAreaChange((_oldArea: Area, newArea: Area): void => {
            this.viewWidth = Number(newArea.width);
            this.viewHeight = Number(newArea.height);
            this.clampOffset();
          })
          .monopolizeEvents(true)
          .onTouch((event: TouchEvent): void => { this.handleImageTouch(event); })
          // 限制双击的触点移动距离，防止连续短拖触发还原。
          .gesture(TapGesture({ count: 2, distanceThreshold: 3 }).onAction((): void => {
            if (!this.multiTouch) { this.toggleZoom(); }
          }))
          .borderRadius(18)
          .backgroundColor(Light.SURFACE_ALT)
          .clip(true)
          if (!this.previewOnly && this.onShare !== undefined) {
            Button({ type: ButtonType.Circle }) {
              WebUiIcon({ glyph: WebUiGlyph.SHARE, iconSize: 19, color: neutralText() })
            }
            .width(40)
            .height(40)
            .padding(0)
            .margin({ top: 10, right: 10 })
            .backgroundColor(this.materialSupported ? Color.Transparent : Light.SURFACE_ALT)
            .systemMaterial(actionButtonMaterial(neutralTint()))
            .enabled(this.source.length > 0 && !this.actionBusy && !this.sharing)
            .accessibilityText($r('app.string.mobile_image_share_original'))
            .focusOnTouch(false)
            .onClick((): void => { this.requestShareImage(); })
          }
        }
        .width('100%')
        .layoutWeight(1)
      } else {
        Column() {
          if (this.ocrPhase === OCR_PHASE_READY) {
            TextArea({ text: this.ocrText, placeholder: $r('app.string.mobile_image_ocr_placeholder') })
              .accessibilityDescription(this.editing ? $r('app.string.mobile_image_ocr_result_hint') :
                $r('app.string.mobile_image_ocr_result_title'))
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

      if (!this.previewOnly && this.ocrPhase === OCR_PHASE_IDLE) {
        MobileSheetActions({ actionHeight: 48 }) {
          Row({ space: 8 }) {
            Button() {
              Text(this.zoomed() ? $r('app.string.mobile_history_image_zoom_out') : $r('app.string.mobile_history_image_zoom_in'))
                .fontSize(15)
                .fontWeight(600)
                .fontColor(neutralText())
                .maxLines(1)
            }
            .height(44)
            .layoutWeight(1)
            .padding(0)
            .backgroundColor(this.materialSupported ? Color.Transparent : Light.SURFACE_ALT)
            .systemMaterial(actionButtonMaterial(neutralTint()))
            .onClick((): void => { this.toggleZoom(); })
            if (!this.illustrationOnly) {
              Button() {
                Text($r('app.string.mobile_image_action_copy'))
                  .fontSize(15)
                  .fontWeight(600)
                  .fontColor(neutralText())
                  .maxLines(1)
              }
              .height(44)
              .padding({ left: 12, right: 12 })
              .backgroundColor(this.materialSupported ? Color.Transparent : Light.SURFACE_ALT)
              .systemMaterial(actionButtonMaterial(neutralTint()))
              .enabled(!this.actionBusy)
              .accessibilityText($r('app.string.mobile_image_action_copy_a11y'))
              .onClick((): void => { this.requestImageAction('copy'); })
              Button() {
                Text($r('app.string.mobile_image_action_save'))
                  .fontSize(15)
                  .fontWeight(600)
                  .fontColor(neutralText())
                  .maxLines(1)
              }
              .height(44)
              .padding({ left: 12, right: 12 })
              .backgroundColor(this.materialSupported ? Color.Transparent : Light.SURFACE_ALT)
              .systemMaterial(actionButtonMaterial(neutralTint()))
              .enabled(!this.actionBusy)
              .accessibilityText($r('app.string.mobile_image_action_save_a11y'))
              .onClick((): void => { this.requestImageAction('save'); })
            }
            Button() {
              Text($r('app.string.mobile_image_ocr_extract'))
                .fontSize(15)
                .fontWeight(600)
                .fontColor(Color.White)
                .maxLines(1)
            }
            .height(44)
            .layoutWeight(2)
            .padding(0)
            .backgroundColor(this.materialSupported ? Color.Transparent : Light.ACCENT)
            .systemMaterial(actionButtonMaterial(accentTint()))
            .onClick((): void => { this.startOcr(); })
          }
          .width('100%')
          .padding({ left: 4, right: 4, bottom: 4 })
        }
      } else if (!this.previewOnly && this.ocrPhase !== OCR_PHASE_READY) {
        MobileSheetActions({ actionHeight: 48 }) {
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
            .backgroundColor(this.materialSupported ? Color.Transparent : Light.SURFACE_ALT)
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
              .backgroundColor(this.materialSupported ? Color.Transparent : Light.ACCENT)
              .systemMaterial(actionButtonMaterial(accentTint()))
              .onClick((): void => { this.retryOcr(); })
            }
          }
          .width('100%')
          .padding({ left: 4, right: 4, bottom: 4 })
        }
      }
    }
    .width('100%')
    .height('100%')
  }
}