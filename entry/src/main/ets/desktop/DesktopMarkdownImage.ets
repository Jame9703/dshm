import { MdImage } from 'appstate';
import { PromptAction } from '@kit.ArkUI';
import { image } from '@kit.ImageKit';
import { dialogMaterial, openExternalUrl } from 'platform';
import { DesktopHostActions } from './DesktopHostActions';
import { desktopMarkdownImageSource } from './DesktopMarkdownImageModel';
import { desktopMarkdownImageTransfer, readDesktopMarkdownWorkspaceImage } from './DesktopMarkdownImageTransfer';
import { DesktopAttachmentContextMenu, DesktopAttachmentMenuState } from './DesktopAttachmentMenu';
import { startDesktopAttachmentDrag } from './DesktopAttachmentTransfer';
import type { DesktopImageTransferSource } from './DesktopAttachmentTransfer';

const PREVIEW_EDGE: number = 2048;

export async function readMarkdownImage(host: DesktopHostActions, owner: string, path: string): Promise<image.PixelMap | undefined> {
  const original = await readDesktopMarkdownWorkspaceImage(host, owner, path);
  if (original === undefined) { return undefined; }
  const source = image.createImageSource(original.bytes);
  try {
    const info = await source.getImageInfo();
    const width = info.size.width;
    const height = info.size.height;
    if (width <= 0 || height <= 0) { return undefined; }
    const ratio = Math.min(1, PREVIEW_EDGE / Math.max(width, height));
    return await source.createPixelMap({ desiredSize: {
      width: Math.max(1, Math.round(width * ratio)), height: Math.max(1, Math.round(height * ratio))
    } });
  } finally {
    await source.release();
  }
}

type MarkdownImagePhase = 'idle' | 'loading' | 'ready' | 'failed' | 'unsupported';

export class DesktopMarkdownImageDialog {
  private version: number = 0;
  private opening: boolean = false;
  private dialogId: number = -1;

  close(prompt: PromptAction): void {
    const id = this.dialogId;
    this.version++;
    this.opening = false;
    this.dialogId = -1;
    if (id >= 0) { prompt.closeCustomDialog(id); }
  }

  async open(prompt: PromptAction, builder: CustomBuilder): Promise<void> {
    if (this.opening) { return; }
    const version = ++this.version;
    this.opening = true;
    const material = dialogMaterial();
    try {
      const id = await prompt.openCustomDialog({ builder: builder,
        width: '88%', height: '82%', alignment: DialogAlignment.Center, cornerRadius: 16, isModal: true, autoCancel: true,
        systemMaterial: material, backgroundColor: material === undefined ? $r('app.color.workspace_panel') : undefined,
        onDidDisappear: (): void => {
          if (version === this.version) { this.opening = false; this.dialogId = -1; }
        } });
      if (version === this.version && this.opening) { this.dialogId = id; }
      else { prompt.closeCustomDialog(id); }
    } catch (_) {
      if (version === this.version) { this.opening = false; }
    }
  }
}

@Component
export struct DesktopMarkdownImagePreviewContent {
  @Prop source: string | image.PixelMap = '';
  @Prop alt: string = '';
  @Prop nodeKey: string = '';
  transfer?: DesktopImageTransferSource;
  onClose: () => void = (): void => {};
  @State private imageMenu: DesktopAttachmentMenuState = new DesktopAttachmentMenuState();

  aboutToDisappear(): void { this.imageMenu.clear(); }

  build() {
    Column({ space: 12 }) {
      Row() {
        Text($r('app.string.desktop_markdown_image_dialog')).fontSize(16).fontWeight(FontWeight.Medium).layoutWeight(1)
        Button($r('app.string.desktop_markdown_image_close'), { buttonStyle: ButtonStyleMode.TEXTUAL })
          .key(this.nodeKey + '-close').onClick(this.onClose)
      }.width('100%')
      Image(this.source).width('100%').layoutWeight(1).objectFit(ImageFit.Contain).draggable(false)
        .key(this.nodeKey + '-preview-image').accessibilityText(this.alt).focusable(true).focusOnTouch(false)
        .onMouse((event: MouseEvent): void => {
          this.imageMenu.mouse(event, this.transfer, Number(event.target.area.height));
        })
        .onKeyEvent((event: KeyEvent): boolean => this.imageMenu.keyboard(event, this.transfer))
        .parallelGesture(LongPressGesture({ duration: 420 }).allowedTypes([SourceTool.Finger, SourceTool.Pen])
          .onAction((event: GestureEvent): void => { this.imageMenu.touch(event, this.transfer, Number(event.target.area.height)); }))
        .bindContextMenu(this.imageMenu.anchor !== undefined, DesktopAttachmentContextMenu(this.imageMenu),
          this.imageMenu.options(this.getUIContext()))
    }.key(this.nodeKey + '-preview').width('100%').height('100%').padding(16)
  }
}

@Component
export struct DesktopMarkdownImage {
  @Prop @Watch('sourceChanged') image?: MdImage = undefined;
  @Prop href: string = '';
  @Prop @Watch('sourceChanged') sessionId: string = '';
  @Prop @Watch('sourceChanged') directory: string = '';
  @Prop nodeKey: string = '';
  host?: DesktopHostActions;
  onLink?: (href: string) => void;

  @State private picture?: image.PixelMap = undefined;
  @State private remote: string = '';
  @State private phase: MarkdownImagePhase = 'idle';
  @State private imageMenu: DesktopAttachmentMenuState = new DesktopAttachmentMenuState();
  private mounted: boolean = false;
  private visible: boolean = false;
  private generation: number = 0;
  private readonly preview: DesktopMarkdownImageDialog = new DesktopMarkdownImageDialog();

  aboutToAppear(): void {
    this.mounted = true;
  }

  aboutToDisappear(): void {
    this.mounted = false;
    this.visible = false;
    this.sourceChanged();
  }

  private sourceChanged(): void {
    this.generation++;
    this.imageMenu.clear();
    this.preview.close(this.getUIContext().getPromptAction());
    this.picture?.release().catch((): void => {});
    this.picture = undefined;
    this.remote = '';
    this.phase = 'idle';
    if (this.mounted && this.visible) { this.load(); }
  }

  private async load(): Promise<void> {
    if (!this.mounted || this.phase !== 'idle') { return; }
    const source = desktopMarkdownImageSource(this.image?.destination ?? '', this.directory);
    if (source === undefined) { this.phase = 'unsupported'; return; }
    this.phase = 'loading';
    if (source.remote) { this.remote = source.remote; return; }
    const host = this.host;
    const owner = this.sessionId;
    if (host === undefined || owner.length === 0) { this.phase = 'unsupported'; return; }
    const version = this.generation;
    let picture: image.PixelMap | undefined;
    try { picture = await readMarkdownImage(host, owner, source.path); } catch (_) {}
    if (this.mounted && this.generation === version && this.host === host && this.sessionId === owner) {
      this.picture = picture;
      this.phase = picture === undefined ? 'failed' : 'ready';
    } else {
      picture?.release().catch((): void => {});
    }
  }

  private nativeLoadFinished(version: number, success: boolean): void {
    if (!this.mounted || this.generation !== version || !this.remote || this.phase === 'failed') { return; }
    this.phase = success ? 'ready' : 'failed';
  }

  private imageActionLabel(): string {
    const alt = this.image?.alt ?? '';
    if (alt) { return alt; }
    const resource = $r('app.string.desktop_markdown_image_open');
    return this.getUIContext().getHostContext()?.resourceManager.getStringSync(resource.id) ?? '';
  }

  private async activate(): Promise<void> {
    if (!this.mounted) { return; }
    if (this.href) {
      if (this.onLink) { this.onLink(this.href); }
      else { await openExternalUrl(this.href); }
      return;
    }
    if (this.phase !== 'ready') { return; }
    const source = this.picture ?? this.remote;
    const transfer = this.imageTransfer();
    const prompt = this.getUIContext().getPromptAction();
    await this.preview.open(prompt, (): void => { this.Preview(source, transfer); });
  }

  private imageTransfer(): DesktopImageTransferSource | undefined {
    if (!this.mounted || this.phase !== 'ready') { return undefined; }
    const generation = this.generation;
    const host = this.host;
    return desktopMarkdownImageTransfer(this.image?.destination ?? '', this.directory, host, this.sessionId,
      (): boolean => this.mounted && this.host === host && this.generation === generation && this.phase === 'ready');
  }

  private dragImage(event: DragEvent): void {
    const context = this.getUIContext().getHostContext();
    const source = this.imageTransfer();
    if (!this.href && context !== undefined && source !== undefined) { startDesktopAttachmentDrag(event, context, source); }
  }

  @Builder
  private Preview(source: string | image.PixelMap, transfer?: DesktopImageTransferSource) {
    DesktopMarkdownImagePreviewContent({ source: source, alt: this.image?.alt ?? '', nodeKey: this.nodeKey,
      transfer: transfer, onClose: (): void => { this.preview.close(this.getUIContext().getPromptAction()); } })
  }

  @Builder
  private Figure(version: number) {
    Button({ type: ButtonType.Normal, buttonStyle: ButtonStyleMode.TEXTUAL }) {
      Image(this.picture ?? this.remote)
        .key(this.nodeKey + '-image')
        .fitOriginalSize(true).objectFit(ImageFit.Contain)
        .constraintSize({ maxWidth: '100%', maxHeight: 420 }).draggable(this.phase === 'ready' && !this.href)
        .onDragStart((event: DragEvent): void => { this.dragImage(event); })
        .accessibilityText(this.image?.alt ?? '')
        .onComplete((): void => { this.nativeLoadFinished(version, true); })
        .onError((): void => { this.nativeLoadFinished(version, false); })
    }.key(this.nodeKey).padding(0).borderRadius(8).focusOnTouch(false).enabled(this.phase === 'ready' || !!this.href)
      .accessibilityText(this.imageActionLabel())
      .onMouse((event: MouseEvent): void => { this.imageMenu.mouse(event, this.imageTransfer(), Number(event.target.area.height)); })
      .onKeyEvent((event: KeyEvent): boolean => this.imageMenu.keyboard(event, this.imageTransfer()))
      .bindContextMenu(this.imageMenu.anchor !== undefined, DesktopAttachmentContextMenu(this.imageMenu),
        this.imageMenu.options(this.getUIContext()))
      .onClick((): void => { this.activate(); })
  }

  build() {
    Column() {
      if (this.phase === 'failed' || this.phase === 'unsupported') {
        Text(this.phase === 'failed' && !this.image?.alt ?
          $r('app.string.desktop_markdown_image_failed') : this.image?.alt ?? '')
          .key(this.nodeKey + '-alt').fontSize(13).fontColor($r('sys.color.font_secondary'))
          .onClick((): void => { if (this.href) { this.activate(); } })
      } else if (this.picture !== undefined || this.remote) {
        this.Figure(this.generation)
      } else {
        Text($r('app.string.desktop_markdown_image_loading'))
          .key(this.nodeKey + '-loading').fontSize(13).fontColor($r('sys.color.font_secondary'))
          .constraintSize({ minHeight: 40 })
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
      .onVisibleAreaChange([0.01], (visible: boolean): void => {
        this.visible = visible;
        if (visible) { this.load(); }
      })
  }
}
