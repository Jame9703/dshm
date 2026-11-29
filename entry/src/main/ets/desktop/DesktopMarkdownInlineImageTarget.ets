import { image } from '@kit.ImageKit';
import { DesktopAttachmentContextMenu, DesktopAttachmentMenuState } from './DesktopAttachmentMenu';
import { startDesktopAttachmentDrag } from './DesktopAttachmentTransfer';
import type { DesktopImageTransferSource } from './DesktopAttachmentTransfer';

/** An ImageSpan supplies the painting and text metrics. The matching native hit area supplies file dragging. */
@Component
export struct DesktopMarkdownInlineImageTarget {
  @Prop nodeKey: string = '';
  @Prop picture: string | image.PixelMap = '';
  @Prop label: string = '';
  @Prop boxWidth: number = 0;
  @Prop boxHeight: number = 0;
  transfer?: DesktopImageTransferSource;
  onOpen: () => void = (): void => {};
  @State private imageMenu: DesktopAttachmentMenuState = new DesktopAttachmentMenuState();

  aboutToDisappear(): void { this.imageMenu.clear(); }

  private beginDrag(event: DragEvent): DragItemInfo {
    this.imageMenu.clear();
    const context = this.getUIContext().getHostContext();
    const source = this.transfer;
    if (context !== undefined && source !== undefined && source.current()) {
      startDesktopAttachmentDrag(event, context, source);
    }
    return typeof this.picture === 'string' ? { builder: (): void => { this.DragPreview(); } } : { pixelMap: this.picture };
  }

  @Builder
  private DragPreview() {
    Image(this.picture).width(this.boxWidth).height(this.boxHeight).objectFit(ImageFit.Contain).borderRadius(8)
  }

  build() {
    Button({ type: ButtonType.Normal, buttonStyle: ButtonStyleMode.TEXTUAL }) {
      Stack().width('100%').height('100%').hitTestBehavior(HitTestMode.None)
    }.key(this.nodeKey).width(this.boxWidth).height(this.boxHeight).padding(0).borderRadius(8)
      .backgroundColor(Color.Transparent).accessibilityText(this.label).focusOnTouch(false).focusable(true)
      .draggable(true).onDragStart((event: DragEvent): DragItemInfo => this.beginDrag(event))
      .onMouse((event: MouseEvent): void => { this.imageMenu.mouse(event, this.transfer, this.boxHeight); })
      .onKeyEvent((event: KeyEvent): boolean => this.imageMenu.keyboard(event, this.transfer))
      .bindContextMenu(this.imageMenu.anchor !== undefined, DesktopAttachmentContextMenu(this.imageMenu),
        this.imageMenu.options(this.getUIContext()))
      .onClick((): void => { this.imageMenu.clear(); this.onOpen(); })
  }
}
