import { actionButtonMaterial, immersiveMaterialSupported } from 'platform';
import { Light, accentTint } from './MobileTheme';

const HISTORY_MIN_SCALE: number = 1;
const HISTORY_MAX_SCALE: number = 4;
const HISTORY_TAP_SCALE: number = 2.5;

/** 历史图片查看器只接收已加载的本机 data URL，不持有附件对象、不发起请求。 */
@Component
export struct MobileHistoryImage {
  @Prop source: string = '';
  onDecodeFailed: () => void = (): void => {};
  @State private scaleValue: number = HISTORY_MIN_SCALE;
  @State private offsetX: number = 0;
  @State private offsetY: number = 0;
  @State private materialSupported: boolean = false;
  private pinchStartScale: number = HISTORY_MIN_SCALE;
  private panStartX: number = 0;
  private panStartY: number = 0;
  private viewWidth: number = 0;
  private viewHeight: number = 0;

  aboutToAppear(): void {
    this.materialSupported = immersiveMaterialSupported();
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

  build() {
    Column({ space: 10 }) {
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

      Row() {
        Button() {
          Text(this.zoomed() ? $r('app.string.mobile_history_image_zoom_out') : $r('app.string.mobile_history_image_zoom_in'))
            .fontSize(13)
            .fontWeight(600)
            .fontColor(Color.White)
        }
        .height(36)
        .padding({ left: 18, right: 18 })
        .backgroundColor(this.materialSupported ? accentTint() : Light.ACCENT)
        .systemMaterial(actionButtonMaterial(accentTint()))
        .onClick((): void => { this.toggleZoom(); })
      }
      .width('100%')
      .justifyContent(FlexAlign.End)
      .padding({ left: 4, right: 4, bottom: 4 })
    }
    .width('100%')
    .height('100%')
  }
}