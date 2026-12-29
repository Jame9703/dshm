import { MobileSheetActions } from './MobileSheetActions';
import { pdfService, pdfViewManager, PdfView } from '@kit.PDFKit';
import { deviceInfo } from '@kit.BasicServicesKit';
import { fileIo as fs } from '@kit.CoreFileKit';
import { readPdfPages } from './MobilePdfText';
import { taskpool, util } from '@kit.ArkTS';
import fileIO from '@ohos.fileio';
import { actionButtonMaterial, immersiveMaterialSupported } from 'platform';
import { Light, accentTint, neutralTint } from './MobileTheme';

export function canShowPdf(): boolean {
  return canIUse('SystemCapability.OfficeService.PDFService.Core');
}

function documentBuffer(data: Uint8Array | undefined, size: number): ArrayBuffer | undefined {
  if (!data || data.byteLength !== size || size < 8 || size > 16 * 1024 * 1024 ||
    data[0] !== 37 || data[1] !== 80 || data[2] !== 68 || data[3] !== 70 || data[4] !== 45) {
    return undefined;
  }
  const buffer = data.buffer;
  if (buffer instanceof ArrayBuffer && data.byteOffset === 0 && buffer.byteLength === size) { return buffer; }
  const copy = new ArrayBuffer(size);
  new Uint8Array(copy).set(data);
  return copy;
}

// API 26 consumes the original bytes directly. Older controllers require a private file.
class PdfSource {
  private path: string = '';
  private bytes?: ArrayBuffer;

  async open(controller: pdfViewManager.PdfController, data: ArrayBuffer, cache: string,
    current: () => boolean): Promise<pdfService.ParseResult | undefined> {
    if (!current()) { return undefined; }
    if (deviceInfo.sdkApiVersion >= 26) {
      this.bytes = data;
      return controller.loadDocumentFromMemory(data);
    }
    if (!cache.startsWith('/') || cache === '/') { return undefined; }
    const name = cache + '/dshm-preview-' + util.generateRandomUUID() + '.pdf';
    const fd = await fileIO.open(name, fs.OpenMode.WRITE_ONLY | fs.OpenMode.CREATE | 0o200 | fs.OpenMode.NOFOLLOW, 0o600);
    if (fd < 0) { return undefined; }
    this.path = name;
    try {
      if (!current() || await fs.write(fd, data) !== data.byteLength) { return undefined; }
    } finally {
      await fs.close(fd);
    }
    if (!current()) { return undefined; }
    return controller.loadDocument(name);
  }

  release(controller: pdfViewManager.PdfController): void {
    try { controller.releaseDocument(); } catch (_err) { /* Parse may have failed. */ }
    this.bytes = undefined;
    const path = this.path;
    this.path = '';
    if (path) { fs.unlink(path).catch((_err: Object): void => {}); }
  }
}

@Component
export struct MobilePdfPreview {
  @Prop byteSize: number = 0;
  read: () => Promise<Uint8Array | undefined> = async (): Promise<Uint8Array | undefined> => undefined;
  insert: (text: string) => boolean = (_text: string): boolean => false;
  @State private extracting: boolean = false;
  private task?: taskpool.Task;
  @State private phase: string = 'loading';
  @State private index: number = 0;
  @State private count: number = 0;
  private controller: pdfViewManager.PdfController = new pdfViewManager.PdfController();
  private source: PdfSource = new PdfSource();
  private alive: boolean = false;
  private opening: boolean = false;

  aboutToAppear(): void {
    this.alive = true;
  }

  aboutToDisappear(): void {
    this.alive = false;
    if (this.task) {
      try { taskpool.cancel(this.task); } catch (_err) { /* Already finished. */ }
      this.task = undefined;
    }
    if (!this.opening && !this.extracting) { this.source.release(this.controller); }
  }

  private async open(): Promise<void> {
    if (this.opening || !this.alive || this.phase !== 'loading') { return; }
    this.opening = true;
    try {
      const data = documentBuffer(await this.read(), this.byteSize);
      if (!this.alive) { return; }
      if (!data) { this.phase = 'failed'; return; }
      const cacheDir = this.getUIContext().getHostContext()?.cacheDir ?? '';
      this.controller.registerPageChangedListener((page: number): void => {
        if (this.alive && page >= 0 && page < this.count) { this.index = page; }
      });
      const result = await this.source.open(this.controller, data, cacheDir, (): boolean => this.alive);
      if (!this.alive) { return; }
      if (result !== pdfService.ParseResult.PARSE_SUCCESS) {
        this.phase = result === pdfService.ParseResult.PARSE_ERROR_PASSWORD ? 'locked' : 'failed';
        return;
      }
      this.count = this.controller.getPageCount();
      this.phase = this.count > 0 ? 'ready' : 'failed';
    } catch (_err) {
      if (this.alive) { this.phase = 'failed'; }
    } finally {
      this.opening = false;
      if (!this.alive) { this.source.release(this.controller); }
    }
  }

  private async extract(): Promise<void> {
    if (!this.alive || this.phase !== 'ready' || this.extracting) { return; }
    this.extracting = true;
    const prompt = this.getUIContext().getPromptAction();
    let start = this.index;
    let limit = start + 1;
    try {
      if (this.count > 1 && this.count <= 20) {
        try {
          const choice = await prompt.showActionMenu({
            title: $r('app.string.mobile_pdf_choose'),
            buttons: [
              { text: $r('app.string.mobile_pdf_all', this.count), color: Light.TEXT },
              { text: $r('app.string.mobile_pdf_one', start + 1), color: Light.TEXT }
            ]
          });
          if (choice.index === 0) { start = 0; limit = this.count; }
          else if (choice.index !== 1) { return; }
        } catch (_err) { return; }
      }
      if (!this.alive) { return; }
      // Recheck file identity and transfer only a fresh buffer, never the native viewer's bytes.
      const bytes = documentBuffer(await this.read(), this.byteSize);
      if (!this.alive) { return; }
      const ctx = this.getUIContext().getHostContext();
      if (!ctx || !bytes) { throw new Error('unavailable'); }
      this.task = new taskpool.Task(readPdfPages, ctx.cacheDir, bytes, start, limit);
      const result = await taskpool.execute(this.task);
      this.task = undefined;
      if (!this.alive) { return; }
      if (typeof result !== 'string' || !result) { throw new Error('unavailable'); }
      if (result === 'limit') {
        prompt.showToast({ message: $r('app.string.mobile_pdf_limit') });
        return;
      }
      const pages: string[] = JSON.parse(result);
      if (!Array.isArray(pages) || pages.length !== limit - start) { throw new Error('incomplete'); }
      const parts: string[] = [];
      let found = false;
      for (let i = 0; i < pages.length; i++) {
        const label = ctx.resourceManager.getStringSync($r('app.string.mobile_pdf_page').id, start + i + 1);
        const content = pages[i].trim();
        if (content) { found = true; }
        parts.push(label + '\n' + (content || ctx.resourceManager.getStringSync($r('app.string.mobile_pdf_empty').id)));
      }
      if (!found) { prompt.showToast({ message: $r('app.string.mobile_pdf_empty') }); return; }
      if (!this.insert(parts.join('\n\n'))) { throw new Error('changed'); }
    } catch (_err) {
      if (this.alive) { prompt.showToast({ message: $r('app.string.mobile_pdf_error') }); }
    } finally {
      this.task = undefined;
      if (this.alive) { this.extracting = false; }
      else { this.source.release(this.controller); }
    }
  }

  private turn(delta: number): void {
    const target = this.index + delta;
    if (!this.alive || this.phase !== 'ready' || target < 0 || target >= this.count) { return; }
    try { this.controller.goToPage(target); } catch (_err) { /* View already detached. */ }
  }

  @Builder
  TurnButton(delta: number) {
    Button(delta < 0 ? $r('app.string.mobile_files_previous') : $r('app.string.mobile_files_next'))
      .height(36).fontSize(14).fontColor(Light.ACCENT).padding({ left: 9, right: 9 })
      .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.SURFACE_ALT)
      .systemMaterial(actionButtonMaterial(neutralTint()))
      .enabled(delta < 0 ? this.index > 0 : this.index + 1 < this.count)
      .onClick((): void => { this.turn(delta); })
  }

  build() {
    Column({ space: 4 }) {
      Stack() {
        PdfView({
          controller: this.controller, pageLayout: pdfService.PageLayout.LAYOUT_SINGLE,
          isContinuous: true, showScroll: true, pageFit: pdfService.PageFit.FIT_WIDTH
        })
          .width('100%').height('100%')
          .opacity(this.phase === 'ready' ? 1 : 0)
          .enabled(this.phase === 'ready')
          .onAppear((): void => { this.open(); })
        if (this.phase === 'loading') {
          LoadingProgress().width(32).height(32).color(Light.ACCENT)
        } else if (this.phase !== 'ready') {
          Text(this.phase === 'locked' ? $r('app.string.mobile_pdf_password') : $r('app.string.mobile_pdf_failed'))
            .fontSize(14).fontColor(Light.TEXT_SECONDARY).textAlign(TextAlign.Center).padding(18)
        }
      }
      .width('100%').layoutWeight(1).borderRadius(12).clip(true).backgroundColor(Light.PRESS_BG)
      if (this.phase === 'ready') {
        MobileSheetActions({ actionHeight: 40 }) {
          Row({ space: 5 }) {
            this.TurnButton(-1)
            Blank()
            Text(String(this.index + 1) + ' / ' + this.count).fontSize(13).fontColor(Light.TEXT_SECONDARY)
            Blank()
            this.TurnButton(1)
            Button(this.extracting ? $r('app.string.mobile_pdf_working') : $r('app.string.mobile_pdf_extract'))
              .height(36).fontSize(13).fontColor(Color.White).padding({ left: 10, right: 10 })
              .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.ACCENT)
              .systemMaterial(actionButtonMaterial(accentTint()))
              .enabled(!this.extracting)
              .onClick((): void => { this.extract(); })
          }.width('100%').height(40)
        }
        }
    }.width('100%').height('100%')
  }
}
