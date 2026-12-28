/**
 * 手机消息内嵌图片缩略图：仅在视口内延迟按需读取 Hub 的受信 data URL，
 * 全局最多两个并发；离屏/销毁/换图取消排队并使迟到回包失效。
 * 图片只保留在当前组件实例内存中，不写缓存、不写日志、不上传。
 */
import { Light } from './MobileTheme';

const THUMBNAIL_MAX_CONCURRENT: number = 2;
const THUMBNAIL_VISIBLE_DELAY_MS: number = 80;
const THUMBNAIL_RADIUS: number = 8;
const THUMBNAIL_MIN_SIDE_VP: number = 32;
const THUMBNAIL_SOURCE_SCALE: number = 3;
const THUMBNAIL_MAX_SOURCE_PX: number = 2048;
const PHASE_IDLE: number = 0;
const PHASE_QUEUED: number = 1;
const PHASE_LOADING: number = 2;
const PHASE_READY: number = 3;
const PHASE_ERROR: number = 4;

class ThumbnailTask {
  token: number = 0;
  cancelled: boolean = false;
  settled: boolean = false;
  start: () => void = (): void => {};

  constructor(token: number) {
    this.token = token;
  }
}

class ThumbnailScheduler {
  private pending: ThumbnailTask[] = [];
  private running: number = 0;
  private pumping: boolean = false;

  enqueue(task: ThumbnailTask): void {
    this.pending.push(task);
    this.pump();
  }

  cancel(task: ThumbnailTask): void {
    task.cancelled = true;
    const index: number = this.pending.indexOf(task);
    if (index >= 0) {
      this.pending.splice(index, 1);
    }
  }

  finish(task: ThumbnailTask): void {
    if (!task.settled) {
      task.settled = true;
      this.running = Math.max(0, this.running - 1);
    }
    this.pump();
  }

  private pump(): void {
    if (this.pumping) {
      return;
    }
    this.pumping = true;
    while (this.running < THUMBNAIL_MAX_CONCURRENT && this.pending.length > 0) {
      const next: ThumbnailTask | undefined = this.pending.shift();
      if (next === undefined) {
        break;
      }
      if (next.cancelled) {
        continue;
      }
      this.running++;
      next.start();
    }
    this.pumping = false;
  }

  activeCount(): number {
    return this.running;
  }

  queuedCount(): number {
    return this.pending.length;
  }
}

const thumbnailScheduler: ThumbnailScheduler = new ThumbnailScheduler();

@Component
export struct MobileThumbnail {
  @Prop @Watch('onIdentityChanged') identity: string = '';
  @Prop label: string = '';
  @Prop widthVp: number = 96;
  @Prop heightVp: number = 96;
  /** 已校验的原图宽高比 width/height；非法值回退 1:1。 */
  @Prop aspect: number = 1;
  load: () => Promise<string> = (): Promise<string> => Promise.resolve('');
  cached: () => string = (): string => '';
  onOpen: () => void = (): void => {};
  @State private phase: number = PHASE_IDLE;
  @State private imageUri: string = '';
  private mounted: boolean = false;
  private visible: boolean = false;
  private ticket: number = 0;
  private timerId: number = -1;
  private requestTask: ThumbnailTask | undefined = undefined;

  aboutToAppear(): void {
    this.mounted = true;
  }

  aboutToDisappear(): void {
    this.mounted = false;
    this.visible = false;
    this.releasePending();
    this.imageUri = '';
    this.phase = PHASE_IDLE;
  }

  /** identity 变化时清理旧图与在途请求，仍可见则重新延迟排队。 */
  private onIdentityChanged(): void {
    this.releasePending();
    this.imageUri = '';
    this.phase = PHASE_IDLE;
    if (this.mounted && this.visible) {
      this.scheduleLoad();
    }
  }

  private onNodeDisappear(): void {
    this.visible = false;
    this.releasePending();
  }

  private handleVisibility(isVisible: boolean, currentRatio: number): void {
    const nextVisible: boolean = isVisible && currentRatio > 0;
    if (nextVisible === this.visible) {
      return;
    }
    this.visible = nextVisible;
    if (nextVisible) {
      this.scheduleLoad();
    } else {
      this.releasePending();
    }
  }

  private clearTimer(): void {
    if (this.timerId >= 0) {
      clearTimeout(this.timerId);
      this.timerId = -1;
    }
  }

  /** 取消延迟定时器与排队任务，推进票据使在途回包失效；已就绪图片保留。 */
  private releasePending(): void {
    this.clearTimer();
    this.ticket++;
    if (this.requestTask !== undefined) {
      thumbnailScheduler.cancel(this.requestTask);
      this.requestTask = undefined;
    }
    if (this.phase === PHASE_QUEUED || this.phase === PHASE_LOADING) {
      this.phase = PHASE_IDLE;
    }
  }

  /** 同步读取 Hub 受信缩略图缓存；仅受信 data URL 可直接就绪，其余交回延迟队列。 */
  private tryCached(): boolean {
    let uri: string = '';
    try {
      uri = this.cached();
    } catch (_err) {
      return false;
    }
    if (!this.isTrustedDataUrl(uri)) {
      return false;
    }
    this.imageUri = uri;
    this.phase = PHASE_READY;
    return true;
  }

  private scheduleLoad(): void {
    if (!this.mounted || !this.visible || this.phase !== PHASE_IDLE
      || this.identity.length === 0 || this.timerId >= 0) {
      return;
    }
    if (this.tryCached()) {
      return;
    }
    this.timerId = setTimeout((): void => {
      this.timerId = -1;
      this.enqueueLoad();
    }, THUMBNAIL_VISIBLE_DELAY_MS);
  }

  private enqueueLoad(): void {
    if (!this.mounted || !this.visible || this.phase !== PHASE_IDLE || this.identity.length === 0) {
      return;
    }
    const ticket: number = ++this.ticket;
    const identity: string = this.identity;
    const task: ThumbnailTask = new ThumbnailTask(ticket);
    task.start = (): void => {
      this.beginLoad(task, ticket, identity);
    };
    this.requestTask = task;
    this.phase = PHASE_QUEUED;
    thumbnailScheduler.enqueue(task);
  }

  private isCurrent(ticket: number, identity: string): boolean {
    return this.mounted && ticket === this.ticket && identity === this.identity;
  }

  private isTrustedDataUrl(uri: string): boolean {
    return uri.length > 'data:image/'.length && uri.indexOf('data:image/') === 0
      && uri.indexOf('\n') < 0 && uri.indexOf('\r') < 0;
  }

  private beginLoad(task: ThumbnailTask, ticket: number, identity: string): void {
    if (!this.isCurrent(ticket, identity) || !this.visible) {
      thumbnailScheduler.finish(task);
      return;
    }
    this.phase = PHASE_LOADING;
    let request: Promise<string> | undefined = undefined;
    try {
      request = this.load();
    } catch (_err) {
      request = undefined;
    }
    if (request === undefined) {
      this.finishLoad(task, ticket, identity, '', false);
      return;
    }
    const pending: Promise<string> = request;
    pending.then((uri: string): void => {
      this.finishLoad(task, ticket, identity, uri, true);
    }).catch((_err: Object): void => {
      this.finishLoad(task, ticket, identity, '', false);
    });
  }

  private finishLoad(task: ThumbnailTask, ticket: number, identity: string, uri: string, ok: boolean): void {
    thumbnailScheduler.finish(task);
    if (!this.isCurrent(ticket, identity)) {
      return;
    }
    if (this.requestTask === task) {
      this.requestTask = undefined;
    }
    if (ok && this.isTrustedDataUrl(uri)) {
      this.imageUri = uri;
      this.phase = PHASE_READY;
      return;
    }
    this.imageUri = '';
    this.phase = PHASE_ERROR;
  }

  private onImageDecodeFailed(): void {
    if (this.phase !== PHASE_READY) {
      return;
    }
    this.imageUri = '';
    this.phase = PHASE_ERROR;
  }

  private tileWidth(): number {
    return Math.max(1, this.widthVp);
  }

  private tileHeight(): number {
    return Math.max(1, this.heightVp);
  }

  private normalizedAspect(): number {
    const value: number = this.aspect;
    if (!Number.isFinite(value) || value <= 0) {
      return 1;
    }
    return value;
  }

  /** 按原图比例装入 widthVp × heightVp 上限框内的未钳制尺寸。 */
  private fitWidth(): number {
    return Math.min(this.tileWidth(), this.tileHeight() * this.normalizedAspect());
  }

  private fitHeight(): number {
    return Math.min(this.tileHeight(), this.tileWidth() / this.normalizedAspect());
  }

  /** 极细/极宽图保留最小点击区，图片仍以 Contain 等比绘制。 */
  private displayWidth(): number {
    const maxWidth: number = this.tileWidth();
    const minWidth: number = Math.min(THUMBNAIL_MIN_SIDE_VP, maxWidth);
    return Math.min(maxWidth, Math.max(minWidth, this.fitWidth()));
  }

  private displayHeight(): number {
    const maxHeight: number = this.tileHeight();
    const minHeight: number = Math.min(THUMBNAIL_MIN_SIDE_VP, maxHeight);
    return Math.min(maxHeight, Math.max(minHeight, this.fitHeight()));
  }

  /** 缓存解码尺寸按原图比例等比换算，避免 sourceSize 拉伸并限制上限。 */
  private sourceScale(): number {
    const fitW: number = this.fitWidth();
    const fitH: number = this.fitHeight();
    let scale: number = THUMBNAIL_SOURCE_SCALE;
    if (fitW * scale > THUMBNAIL_MAX_SOURCE_PX) {
      scale = THUMBNAIL_MAX_SOURCE_PX / fitW;
    }
    if (fitH * scale > THUMBNAIL_MAX_SOURCE_PX) {
      scale = THUMBNAIL_MAX_SOURCE_PX / fitH;
    }
    return scale;
  }

  private sourceWidth(): number {
    const width: number = Math.round(this.fitWidth() * this.sourceScale());
    return Math.max(1, Math.min(THUMBNAIL_MAX_SOURCE_PX, width));
  }

  private sourceHeight(): number {
    const height: number = Math.round(this.fitHeight() * this.sourceScale());
    return Math.max(1, Math.min(THUMBNAIL_MAX_SOURCE_PX, height));
  }

  private openOriginal(): void {
    this.onOpen();
  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
      if (this.phase === PHASE_READY && this.imageUri.length > 0) {
        Image(this.imageUri)
          .width('100%')
          .height('100%')
          .objectFit(ImageFit.Contain)
          .sourceSize({ width: this.sourceWidth(), height: this.sourceHeight() })
          .autoResize(true)
          .borderRadius(THUMBNAIL_RADIUS)
          .onError((): void => { this.onImageDecodeFailed(); })
      } else if (this.phase === PHASE_ERROR) {
        Column({ space: 4 }) {
          SymbolGlyph($r('sys.symbol.picture'))
            .fontSize(18)
            .fontColor([Light.ACCENT])
          Text(this.label.length > 0 ? this.label : $r('app.string.mobile_thumbnail_label'))
            .fontSize(11)
            .lineHeight(14)
            .fontWeight(FontWeight.Medium)
            .fontColor(Light.TEXT)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .textAlign(TextAlign.Center)
        }
        .width('100%')
        .height('100%')
        .padding(4)
        .justifyContent(FlexAlign.Center)
      } else {
        Column({ space: 4 }) {
          SymbolGlyph($r('sys.symbol.picture'))
            .fontSize(18)
            .fontColor([Light.TEXT_TERTIARY])
          if (this.phase === PHASE_LOADING) {
            LoadingProgress()
              .width(14)
              .height(14)
              .color(Light.ACCENT)
          }
        }
        .width('100%')
        .height('100%')
        .justifyContent(FlexAlign.Center)
      }
    }
    .width(this.displayWidth())
    .height(this.displayHeight())
    .borderRadius(THUMBNAIL_RADIUS)
    .backgroundColor(Light.SURFACE_ALT)
    .border({ width: 0.5, color: Light.TILE_BORDER })
    .clip(true)
    .accessibilityGroup(true)
    .accessibilityText(this.phase === PHASE_LOADING
      ? $r('app.string.mobile_thumbnail_loading') : $r('app.string.mobile_thumbnail_open'))
    .onDisAppear((): void => { this.onNodeDisappear(); })
    .onVisibleAreaChange([0.0, 1.0], (isVisible: boolean, currentRatio: number): void => {
      this.handleVisibility(isVisible, currentRatio);
    })
    .onClick((): void => { this.openOriginal(); })
  }
}