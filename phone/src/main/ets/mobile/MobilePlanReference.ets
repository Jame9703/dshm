/**
 * 手机原生壁 · 计划引用的只读文件子页面。
 * 顶部保留沉浸光感返回按钮与文件名，正文复用有界分页的文件阅读器，
 * 仅展示当前计划工作区中的引用文件，不提供保存、分享或编辑入口。
 */
import type { FilePreview, PlanFileReader } from 'appstate';
import { MobileFileReader } from './MobileWorkspace';
import { actionButtonMaterial, immersiveMaterialSupported } from 'platform';
import { Light, neutralText, neutralTint } from './MobileTheme';

@Component
export struct MobilePlanReference {
  @Prop @Watch('onTarget') path: string = '';
  @Prop @Watch('onTarget') line: number = 1;
  @Prop bodyFamily: string = '';
  @Prop codeFamily: string = 'monospace';
  openFile: (path: string, line: number, current: () => boolean) => Promise<PlanFileReader | undefined> =
    async (_path: string, _line: number, _current: () => boolean): Promise<PlanFileReader | undefined> => undefined;
  onBack: () => void = (): void => {};

  @State private phase: string = 'loading';
  @State private page: FilePreview | undefined = undefined;
  private reader: PlanFileReader | undefined = undefined;
  private alive: boolean = false;
  private epoch: number = 0;
  private turnEpoch: number = 0;
  private turning: boolean = false;

  aboutToAppear(): void {
    this.alive = true;
    this.load();
  }

  aboutToDisappear(): void {
    this.alive = false;
    this.epoch++;
    this.releaseReader();
    this.page = undefined;
    this.phase = 'loading';
  }

  private onTarget(): void {
    if (this.alive) { this.load(); }
  }

  private closeReader(reader: PlanFileReader): void {
    try {
      reader.close();
    } catch (_err) {
      // 已关闭的阅读器无需再次释放。
    }
  }

  private releaseReader(): void {
    const reader = this.reader;
    this.reader = undefined;
    this.turnEpoch++;
    this.turning = false;
    if (reader !== undefined) { this.closeReader(reader); }
  }

  private failReader(reader: PlanFileReader): void {
    if (this.reader !== reader) { return; }
    this.releaseReader();
    this.page = undefined;
    this.phase = 'failed';
  }

  private async load(): Promise<void> {
    if (!this.alive) { return; }
    this.epoch++;
    const epoch: number = this.epoch;
    this.releaseReader();
    this.page = undefined;
    this.phase = 'loading';
    const path: string = this.path;
    const line: number = this.line;
    const current = (): boolean => this.alive && epoch === this.epoch && this.path === path && this.line === line;
    let reader: PlanFileReader | undefined = undefined;
    try {
      reader = await this.openFile(path, line, current);
    } catch (_err) {
      if (current()) { this.phase = 'failed'; }
      return;
    }
    if (!current()) {
      if (reader !== undefined) { this.closeReader(reader); }
      return;
    }
    if (reader === undefined || !reader.current()) {
      if (reader !== undefined) { this.closeReader(reader); }
      this.phase = 'failed';
      return;
    }
    this.reader = reader;
    this.page = reader.page;
    this.phase = 'ready';
  }

  private requestTurn(line: number): void {
    this.turnPage(line);
  }

  private async turnPage(line: number): Promise<void> {
    const reader = this.reader;
    if (!this.alive || this.phase !== 'ready' || reader === undefined || this.turning) { return; }
    if (!reader.current()) {
      this.failReader(reader);
      return;
    }
    const epoch: number = this.epoch;
    const turnToken: number = ++this.turnEpoch;
    this.turning = true;
    let next: FilePreview | undefined = undefined;
    try {
      next = await reader.turn(line);
    } catch (_err) {
      next = undefined;
    }
    if (!this.alive || epoch !== this.epoch || turnToken !== this.turnEpoch || this.reader !== reader) {
      return;
    }
    this.turning = false;
    if (next !== undefined && reader.current()) {
      this.page = next;
      return;
    }
    this.failReader(reader);
  }

  private async readDocument(path: string): Promise<Uint8Array | undefined> {
    const reader = this.reader;
    const page = this.page;
    if (!this.alive || this.phase !== 'ready' || reader === undefined || page === undefined ||
      path !== page.path || !reader.current()) {
      return undefined;
    }
    try {
      const data: Uint8Array | undefined = await reader.read();
      if (!this.alive || this.phase !== 'ready' || this.reader !== reader || this.page !== page ||
        !reader.current()) {
        return undefined;
      }
      return data;
    } catch (_err) {
      return undefined;
    }
  }

  private fileName(): string {
    const page = this.page;
    if (page !== undefined && page.name.length > 0) { return page.name; }
    const path: string = this.path;
    const cut: number = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
    const name: string = path.slice(cut + 1);
    return name.length > 0 ? name : path;
  }

  @Builder
  ReferenceHeader() {
    Row({ space: 10 }) {
      Button({ type: ButtonType.Circle }) {
        SymbolGlyph($r('sys.symbol.chevron_left'))
          .fontSize(20)
          .fontWeight(FontWeight.Medium)
          .fontColor([neutralText()])
      }
      .width(44)
      .height(44)
      .padding(0)
      .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.SURFACE_ALT)
      .systemMaterial(actionButtonMaterial(neutralTint()))
      .id('mobile-plan-reference-back')
      .accessibilityText($r('app.string.mobile_plan_reference_back'))
      .focusOnTouch(false)
      .onClick((): void => { this.onBack(); })
      Text(this.fileName())
        .fontSize(16)
        .fontWeight(FontWeight.Medium)
        .fontColor(Light.TEXT)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1)
    }
    .width('100%')
    .height(52)
    .alignItems(VerticalAlign.Center)
    .padding({ left: 10, right: 14 })
  }

  @Builder
  FailureState() {
    Column({ space: 14 }) {
      Text($r('app.string.mobile_plan_reference_failed'))
        .fontSize(14)
        .lineHeight(21)
        .fontColor(Light.TEXT_SECONDARY)
        .textAlign(TextAlign.Center)
      Button($r('app.string.mobile_table_retry'))
        .height(40)
        .padding({ left: 18, right: 18 })
        .fontSize(14)
        .fontColor(Light.ACCENT)
        .backgroundColor(Light.PRESS_BG)
        .focusOnTouch(false)
        .onClick((): void => { this.load(); })
    }
    .width('100%')
    .layoutWeight(1)
    .justifyContent(FlexAlign.Center)
    .padding({ left: 24, right: 24 })
  }

  build() {
    Column({ space: 4 }) {
      this.ReferenceHeader()
      if (this.phase === 'ready' && this.page !== undefined) {
        MobileFileReader({
          page: this.page,
          referenceOnly: true,
          sent: true,
          readOnly: true,
          readDocument: (path: string): Promise<Uint8Array | undefined> => this.readDocument(path),
          onPageRequest: (line: number): void => { this.requestTurn(line); },
          bodyFamily: this.bodyFamily,
          codeFamily: this.codeFamily
        })
          .width('100%')
          .layoutWeight(1)
      } else if (this.phase === 'failed') {
        this.FailureState()
      } else {
        Column() {
          LoadingProgress().width(32).height(32).color(Light.ACCENT)
        }
        .width('100%')
        .layoutWeight(1)
        .justifyContent(FlexAlign.Center)
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor(Color.Transparent)
  }
}
