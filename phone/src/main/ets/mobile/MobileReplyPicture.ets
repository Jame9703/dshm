import { Light } from './MobileTheme';
import type { MarkdownPicture } from './MobileMarkdownImage';

export interface PictureHandle {
  uri: string;
  open: () => void;
}

export type PictureLoad = (path: string) => Promise<PictureHandle | undefined>;

/** Reserve the same viewport during loading, decode and fallback, including while scrolling. */
@Component
export struct MobileReplyPicture {
  @Prop picture: MarkdownPicture;
  load: PictureLoad = async (_path: string): Promise<PictureHandle | undefined> => undefined;
  locate: (path: string) => void = (_path: string): void => {};
  @State private uri: string = '';
  @State private phase: string = 'idle';
  private handle?: PictureHandle;
  private version: number = 0;
  private mounted: boolean = false;

  aboutToAppear(): void { this.mounted = true; }

  aboutToDisappear(): void {
    this.version++;
    this.mounted = false;
    this.handle = undefined;
    this.uri = '';
    this.phase = 'idle';
  }

  private async fetchPicture(): Promise<void> {
    if (!this.mounted || this.phase === 'loading' || this.phase === 'ready') { return; }
    const key = ++this.version;
    const path = this.picture.path;
    this.phase = 'loading';
    let handle: PictureHandle | undefined = undefined;
    try { handle = await this.load(path); } catch (_err) { /* 文本回退不显示宿主诊断。 */ }
    if (!this.mounted || this.version !== key || this.picture.path !== path) { return; }
    if (!handle || !/^data:image\/(png|jpeg|webp|gif);base64,/.test(handle.uri)) {
      this.phase = 'error';
      return;
    }
    this.handle = handle;
    this.uri = handle.uri;
    this.phase = 'ready';
  }

  private name(): string {
    return this.picture.alt || this.picture.path.slice(this.picture.path.lastIndexOf('/') + 1);
  }

  build() {
    Stack() {
      if (this.phase === 'ready' && this.uri) {
        Image(this.uri)
          .width('100%').height('100%')
          .objectFit(ImageFit.Contain)
          .autoResize(true)
          .accessibilityText(this.name())
          .onClick((): void => { if (this.mounted) { this.handle?.open(); } })
          .onError((): void => {
            if (this.mounted && this.phase === 'ready') {
              this.handle = undefined;
              this.uri = '';
              this.phase = 'error';
            }
          })
      } else if (this.phase === 'error') {
        Column({ space: 8 }) {
          SymbolGlyph($r('sys.symbol.picture')).fontSize(25).fontColor([Light.TEXT_TERTIARY])
          Text(this.name()).maxLines(2).fontSize(13).fontColor(Light.TEXT_SECONDARY)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          Row({ space: 10 }) {
            Button($r('app.string.mobile_history_image_retry')).height(36).fontSize(14).fontColor(Light.ACCENT)
              .backgroundColor(Color.Transparent).onClick((): void => { this.fetchPicture(); })
            Button($r('app.string.mobile_files_locate')).height(36).fontSize(14).fontColor(Light.ACCENT)
              .backgroundColor(Color.Transparent).onClick((): void => {
                if (this.mounted) { this.locate(this.picture.path); }
              })
          }
        }.width('100%').padding(16)
      } else {
        LoadingProgress().height(25).width(25).color(Light.ACCENT)
      }
    }
    .height(184).width('100%').backgroundColor(Light.SURFACE_ALT).clip(true).borderRadius(16)
    .onVisibleAreaChange([0], (visible: boolean): void => {
      if (visible && this.phase === 'idle') { this.fetchPicture(); }
    })
  }
}
