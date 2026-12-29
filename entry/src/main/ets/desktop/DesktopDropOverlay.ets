import { Fs, Sp } from 'appstate';
import { desktopDropImageSizeText } from './DesktopAttachmentIntake';

/** WebUI DropOverlay.module.css `.mask` 的 `backdrop-filter: blur(10px)`。 */
const DESKTOP_DROP_OVERLAY_BLUR: number = 10;
/** WebUI DropOverlay.module.css `.title` 的 `--dsw-font-l-20`：500 20px/28px。 */
const DESKTOP_DROP_TITLE_LINE: number = 28;
/** WebUI DropOverlay.module.css `.desc` 的 `--dsw-font-s-14`：400 14px/22px。 */
const DESKTOP_DROP_DESC_LINE: number = 22;
/** WebUI DropOverlay.module.css `.illustration`：115x84。 */
const DESKTOP_DROP_ILLUSTRATION_WIDTH: number = 115;
const DESKTOP_DROP_ILLUSTRATION_HEIGHT: number = 84;
/** WebUI DropOverlay.module.css `.wrap` 的左右 40px 留白。 */
const DESKTOP_DROP_WRAP_PADDING: number = 40;
/** WebUI DropOverlay.module.css `.mask` 的 `z-index: 1000`。 */
const DESKTOP_DROP_OVERLAY_Z_INDEX: number = 1000;

/**
 * WebUI 拖入附件全页提示（dsh-client-ui-attachment/src/DropOverlay.tsx + DropOverlay.module.css）。
 *
 * 仅作装饰：`hitTestBehavior(HitTestMode.None)` 对应 `pointer-events: none`，不接管触摸、
 * 点击、键盘焦点或拖放目标。DesktopWorkspace 挂载，DesktopConversationPane 独占投递。
 * `disabled` 为真时展示禁用插图与 blocked 标题并隐藏限制说明，与 DropOverlay.tsx:34-38 一致。
 */
@Component
export struct DesktopDropOverlay {
  @Prop disabled: boolean = false;
  @Prop imageCount: number = 0;
  @Prop imageBytes: number = 0;

  private illustration(): Resource {
    return this.disabled ? $r('app.media.dsh_drop_overlay_upload_disabled') : $r('app.media.dsh_drop_overlay_upload');
  }

  private title(): Resource {
    return this.disabled ? $r('app.string.desktop_drop_overlay_blocked') : $r('app.string.desktop_drop_overlay_title');
  }

  private showsLimits(): boolean {
    return !this.disabled && this.imageCount > 0 && this.imageBytes > 0;
  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
      Column() {
        Image(this.illustration())
          .width(DESKTOP_DROP_ILLUSTRATION_WIDTH).height(DESKTOP_DROP_ILLUSTRATION_HEIGHT)
          .supportSvg2(true).draggable(false).accessibilityLevel('no')
        Text(this.title())
          .margin({ top: Sp.L })
          .fontSize(Fs.TITLE_L).lineHeight(DESKTOP_DROP_TITLE_LINE).fontWeight(FontWeight.Medium)
          .fontColor($r('app.color.desktop_surface_label_primary'))
          .textAlign(TextAlign.Center)
        if (this.showsLimits()) {
          Text($r('app.string.desktop_drop_overlay_desc', this.imageCount, desktopDropImageSizeText(this.imageBytes)))
            .margin({ top: Sp.L })
            .fontSize(Fs.SECONDARY).lineHeight(DESKTOP_DROP_DESC_LINE).fontWeight(FontWeight.Normal)
            .fontColor($r('app.color.desktop_surface_label_tertiary'))
            .textAlign(TextAlign.Center)
        }
      }
      .alignItems(HorizontalAlign.Center)
      .margin({ top: '-3%' })
      .padding({ left: DESKTOP_DROP_WRAP_PADDING, right: DESKTOP_DROP_WRAP_PADDING })
      .accessibilityGroup(true)
    }
    .width('100%').height('100%')
    .backgroundColor($r('app.color.desktop_drop_mask'))
    .backdropBlur(DESKTOP_DROP_OVERLAY_BLUR)
    .hitTestBehavior(HitTestMode.None)
    .focusable(false)
    .zIndex(DESKTOP_DROP_OVERLAY_Z_INDEX)
  }
}