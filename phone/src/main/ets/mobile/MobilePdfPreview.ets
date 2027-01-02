import { MobileSheetActions } from './MobileSheetActions';
import { pdfService, pdfViewManager, PdfView } from '@kit.PDFKit';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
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

// UI page numbers are one-based. Keep the worker's zero-based request bounded,
// unique and in source order, even for overlapping or out-of-order ranges.
function selectedPdfPages(text: string, count: number): number[] | string {
  if (!Number.isSafeInteger(count) || count < 1 || !text.trim() || text.length > 160) { return 'invalid'; }
  const pages: number[] = [];
  for (const part of text.replace(/[，、]/g, ',').split(',')) {
    const match = /^([1-9]\d*)(?:\s*[-–—]\s*([1-9]\d*))?$/.exec(part.trim());
    if (!match) { return 'invalid'; }
    const first = Number(match[1]);
    const last = match[2] ? Number(match[2]) : first;
    if (first > last || last > count || !Number.isSafeInteger(last)) { return 'invalid'; }
    if (last - first >= 20) { return 'limit'; }
    for (let page = first; page <= last; page++) {
      if (!pages.includes(page - 1)) { pages.push(page - 1); }
      if (pages.length > 20) { return 'limit'; }
    }
  }
  return pages.sort((a: number, b: number): number => a - b);
}

// 多页提取时同一页眉/页脚会反复出现：只保留最早一页的首次出现，避免重复标记进入草稿。
function dedupePdfPages(pages: Array<string | null>): Array<string | null> {
  if (pages.length < 2) { return pages; }
  const counts: Map<string, number> = new Map<string, number>();
  for (const page of pages) {
    if (page === null) { continue; }
    const seen: Set<string> = new Set<string>();
    for (const raw of page.split('\n')) {
      const key: string = raw.replace(/\s+/g, ' ').trim();
      if (!key || seen.has(key)) { continue; }
      seen.add(key);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  const emitted: Set<string> = new Set<string>();
  const result: Array<string | null> = [];
  for (const page of pages) {
    if (page === null) { result.push(null); continue; }
    const kept: string[] = [];
    for (const raw of page.split('\n')) {
      const line: string = raw.trim();
      if (!line) { continue; }
      const key: string = line.replace(/\s+/g, ' ');
      if ((counts.get(key) ?? 0) > 1) {
        if (emitted.has(key)) { continue; }
        emitted.add(key);
      }
      kept.push(line);
    }
    result.push(kept.join('\n'));
  }
  return result;
}

// API 26 consumes the original bytes directly. Older controllers require a private file.
class PdfSource {
  private path: string = '';
  private bytes?: ArrayBuffer;

  async open(controller: pdfViewManager.PdfController, data: ArrayBuffer, cache: string,
    current: () => boolean, initPage: number = 0): Promise<pdfService.ParseResult | undefined> {
    if (!current()) { return undefined; }
    if (deviceInfo.sdkApiVersion >= 26) {
      this.bytes = data;
      return controller.loadDocumentFromMemory(data, '', initPage);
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
    return controller.loadDocument(name, '', initPage);
  }

  release(controller: pdfViewManager.PdfController): void {
    try { controller.releaseDocument(); } catch (_err) { /* Parse may have failed. */ }
    this.bytes = undefined;
    const path = this.path;
    this.path = '';
    if (path) { fs.unlink(path).catch((_err: Object): void => {}); }
  }
}

const READING_MEMORY_LIMIT: number = 12;
const HEX_DIGITS: string = '0123456789abcdef';

// Hash the exact bytes before PDFKit consumes them. Failures just skip memory.
async function digestPdfBytes(data: ArrayBuffer): Promise<string> {
  try {
    const md = cryptoFramework.createMd('SHA256');
    const blob: cryptoFramework.DataBlob = { data: new Uint8Array(data) };
    await md.update(blob);
    const digest = await md.digest();
    const bytes = digest.data;
    if (!bytes || bytes.length === 0) { return ''; }
    let hex: string = '';
    for (let i = 0; i < bytes.length; i++) {
      const value: number = bytes[i];
      hex += HEX_DIGITS.charAt((value >> 4) & 15) + HEX_DIGITS.charAt(value & 15);
    }
    return hex;
  } catch (_err) {
    return '';
  }
}

// 只保留定位数据。每次打开占用独立记录，旧视图的迟到回调不能覆盖新视图。
class PdfPosition {
  digest: string;
  page: number = 0;
  zoom: number = 0;
  offsetX: number = -1;
  offsetY: number = -1;

  constructor(digest: string) { this.digest = digest; }
}

const readingMemory: Map<string, PdfPosition> = new Map<string, PdfPosition>();

@Component
export struct MobilePdfPreview {
  @Prop byteSize: number = 0;
  @Prop readingKey: string = '';
  read: () => Promise<Uint8Array | undefined> = async (): Promise<Uint8Array | undefined> => undefined;
  insert: (text: string) => boolean = (_text: string): boolean => false;
  onControlsChange?: (busy: boolean) => void;
  @State private pageMode: string = '';
  @State private pageInput: string = '';
  @State private extracting: boolean = false;
  @State private cancelling: boolean = false;
  @State private progress: number = 0;
  @State private pageNumber: number = 0;
  @State private pageTotal: number = 0;
  private task?: taskpool.Task;
  @State private phase: string = 'loading';
  @State private index: number = 0;
  @State private count: number = 0;
  @State private findText: string = '';
  @State private findTotal: number = 0;
  @State private findIndex: number = 0;
  @State private narrow: boolean = false;
  private findTicket: number = 0;
  private findQuery: string = '';
  @State private findPending: boolean = false;
  private findTimer: number = -1;
  private controller: pdfViewManager.PdfController = new pdfViewManager.PdfController();
  private source: PdfSource = new PdfSource();
  private alive: boolean = false;
  private opening: boolean = false;
  private listening: boolean = false;
  private generation: number = 0;
  private pdfPosition?: PdfPosition;
  private readingMoved: boolean = false;

  bindBusy?: (read: () => boolean) => void;

  aboutToAppear(): void {
    this.alive = true;
    this.bindBusy?.((): boolean => this.alive && (this.phase === 'loading' || this.extracting || !!this.pageMode));
  }

  aboutToDisappear(): void {
    this.alive = false;
    this.cancelFindTimer();
    this.generation++;
    this.findTicket++;
    this.findPending = false;
    this.pdfPosition = undefined;
    try { this.controller.clearSearch(); } catch (_err) { /* View already detached. */ }
    if (this.task) {
      try { taskpool.cancel(this.task); } catch (_err) { /* Already finished. */ }
      this.task = undefined;
    }
    if (!this.opening && !this.extracting) { this.source.release(this.controller); }
  }

  private startFind(): void {
    if (!this.alive || this.phase !== 'ready' || this.extracting || this.pageMode === 'find') { return; }
    this.pageMode = 'find';
    this.onControlsChange?.(true);
    this.findTicket++;
    this.findText = '';
    this.findQuery = '';
    this.findPending = false;
    this.findTotal = 0;
    this.findIndex = 0;
    try { this.controller.clearSearch(); } catch (_err) { /* View already detached. */ }
  }

  private cancelFindTimer(): void {
    if (this.findTimer >= 0) { clearTimeout(this.findTimer); this.findTimer = -1; }
  }

  private scheduleFind(text: string): void {
    if (!this.alive || this.pageMode !== 'find') { return; }
    this.cancelFindTimer();
    this.findText = text;
    if (!text.trim()) { this.searchPdf(''); return; }
    const ticket = ++this.findTicket;
    this.findPending = true;
    this.findTimer = setTimeout((): void => {
      if (ticket !== this.findTicket) { return; }
      this.findTimer = -1;
      this.searchPdf(text);
    }, 180);
  }

  private searchPdf(text: string): void {
    if (!this.alive || this.phase !== 'ready' || this.pageMode !== 'find') { return; }
    const query: string = text.trim();
    if (this.findText !== text) { this.findText = text; }
    this.findQuery = query;
    this.findTotal = 0;
    this.findIndex = 0;
    const ticket: number = ++this.findTicket;
    if (!query) {
      this.findPending = false;
      try { this.controller.clearSearch(); } catch (_err) { /* View already detached. */ }
      return;
    }
    this.findPending = true;
    try {
      this.controller.searchKey(query, (total: number): void => {
        if (!this.alive || ticket !== this.findTicket || this.phase !== 'ready' || this.pageMode !== 'find') {
          return;
        }
        this.findPending = false;
        this.findTotal = Number.isFinite(total) && total > 0 ? Math.floor(total) : 0;
        this.findIndex = 0;
        if (this.findTotal > 0) { this.moveMatch(0); }
      });
    } catch (_err) {
      if (ticket === this.findTicket) {
        this.findPending = false;
        this.findTotal = 0;
        this.findIndex = 0;
      }
    }
  }

  private moveMatch(delta: number): void {
    if (!this.alive || this.phase !== 'ready' || this.pageMode !== 'find' || this.findTotal <= 0) { return; }
    let target: number = (this.findIndex + delta) % this.findTotal;
    if (target < 0) { target += this.findTotal; }
    this.readingMoved = true;
    this.findIndex = target;
    try { this.controller.setSearchIndex(target); } catch (_err) { /* View already detached. */ }
  }

  private closeFind(): void {
    if (!this.alive || this.pageMode !== 'find') { return; }
    this.findTicket++;
    this.cancelFindTimer();
    this.pageMode = '';
    this.onControlsChange?.(false);
    this.findText = '';
    this.findQuery = '';
    this.findPending = false;
    this.findTotal = 0;
    this.findIndex = 0;
    try { this.controller.clearSearch(); } catch (_err) { /* View already detached. */ }
    this.dismissFindFocus();
  }

  private stepFind(delta: number): void {
    if (!this.alive || this.phase !== 'ready' || this.pageMode !== 'find' || this.findPending) { return; }
    this.dismissFindFocus();
    this.moveMatch(delta);
  }

  private findSearched(): boolean {
    return !this.findPending && this.findQuery.length > 0 && this.findText.trim() === this.findQuery;
  }

  private findButtonEnabled(kind: string): boolean {
    return kind === 'close' || (!this.findPending && this.findTotal > 0);
  }

  private dismissFindFocus(): void {
    try { this.getUIContext().getFocusController().clearFocus(); } catch (_err) { /* Focus already moved. */ }
  }

  private focusFind(): void {
    if (!this.alive || this.pageMode !== 'find') { return; }
    try { this.getUIContext().getFocusController().requestFocus('mobile-pdf-find'); } catch (_err) { /* Manual tap remains. */ }
  }

  private async open(): Promise<void> {
    if (this.opening || !this.alive || this.phase !== 'loading') { return; }
    this.opening = true;
    const generation = ++this.generation;
    try {
      const data = documentBuffer(await this.read(), this.byteSize);
      if (generation !== this.generation || !this.alive) { return; }
      if (!data) { this.phase = 'failed'; return; }
      const readingKey: string = this.readingKey ? this.readingKey.trim() : '';
      let digest: string = '';
      if (readingKey) {
        digest = await digestPdfBytes(data);
        if (generation !== this.generation || !this.alive) { return; }
      }
      const last = digest ? readingMemory.get(readingKey) : undefined;
      const remembered = last && last.digest === digest ? last : undefined;
      const initPage = remembered?.page ?? 0;
      const cacheDir = this.getUIContext().getHostContext()?.cacheDir ?? '';
      if (!this.listening) {
        this.controller.registerPageChangedListener((page: number): void => { this.pageChanged(page); });
        this.listening = true;
      }
      const result = await this.source.open(this.controller, data, cacheDir,
        (): boolean => generation === this.generation && this.alive, initPage);
      if (generation !== this.generation || !this.alive) { return; }
      if (result !== pdfService.ParseResult.PARSE_SUCCESS) {
        this.phase = result === pdfService.ParseResult.PARSE_ERROR_PASSWORD ? 'locked' : 'failed';
        return;
      }
      this.count = this.controller.getPageCount();
      if (this.count <= 0) { this.phase = 'failed'; return; }
      this.index = initPage < this.count ? initPage : 0;
      if (digest && readingKey === this.readingKey) {
        const position = new PdfPosition(digest);
        position.page = this.index;
        readingMemory.delete(readingKey);
        readingMemory.set(readingKey, position);
        if (readingMemory.size > READING_MEMORY_LIMIT) {
          const keys = Array.from(readingMemory.keys());
          readingMemory.delete(keys[0]);
        }
        this.pdfPosition = position;
        this.restorePosition(remembered);
      }
      this.phase = 'ready';
    } catch (_err) {
      if (generation === this.generation && this.alive) {
        this.pdfPosition = undefined;
        this.phase = 'failed';
      }
    } finally {
      this.opening = false;
      if (generation !== this.generation || !this.alive) {
        this.source.release(this.controller);
        if (this.alive && this.phase === 'loading') { this.open(); }
      }
    }
  }

  private pageChanged(page: number): void {
    if (!this.alive || this.phase !== 'ready' || this.opening) { return; }
    if (!Number.isInteger(page) || page < 0 || page >= this.count) { return; }
    this.index = page;
    if (this.pdfPosition && this.readingMoved) { this.pdfPosition.page = page; }
  }

  private restorePosition(saved: PdfPosition | undefined): void {
    const position = this.pdfPosition;
    if (!position) { return; }
    // 恢复期间的布局回调不是用户滚动，不得反复累积偏移。
    this.readingMoved = !saved;
    if (saved && saved.page === position.page) {
      try {
        if (saved.zoom > 0) {
          this.controller.setPageFit(pdfService.PageFit.FIT_NONE);
          this.controller.setPageZoom(saved.zoom);
          position.zoom = saved.zoom;
        }
        if (saved.offsetX >= 0 && saved.offsetY >= 0) {
          this.controller.setViewOffset(saved.offsetX, saved.offsetY, true);
          position.offsetX = saved.offsetX;
          position.offsetY = saved.offsetY;
        }
      } catch (_err) { /* 缩放不可用时仍保留初始页。 */ }
    }
    try {
      this.controller.registerScaleChangedListener((scale: number): void => {
        if (this.readingMoved && this.pdfPosition === position && scale >= 0.1 && scale <= 10) { position.zoom = scale; }
      });
      this.controller.registerScrollListener((scroll: pdfViewManager.ScrollParam): void => {
        if (!this.readingMoved || this.pdfPosition !== position || !(scroll.offsetX >= 0 && scroll.offsetX <= 1 &&
          scroll.offsetY >= 0 && scroll.offsetY <= 1)) { return; }
        position.offsetX = scroll.offsetX;
        position.offsetY = scroll.offsetY;
      });
    } catch (_err) { /* 页码记忆仍然可用。 */ }
  }

  private retry(): void {
    if (!this.alive || this.opening || this.phase !== 'failed') { return; }
    this.source.release(this.controller);
    this.phase = 'loading';
    this.open();
  }

  private choosePages(mode: string): void {
    if (this.extracting || !this.alive || this.phase !== 'ready') { return; }
    this.pageInput = '';
    if (mode !== 'jump' && this.count === 1) {
      this.extract([0], mode === 'scan', mode === 'mixed');
      return;
    }
    this.pageMode = mode;
    this.onControlsChange?.(true);
  }

  private confirmPages(): void {
    if (!this.alive || this.phase !== 'ready' || !this.pageMode || this.extracting) { return; }
    const jump = this.pageMode === 'jump';
    const fullPage = this.pageMode === 'scan';
    const mixed = this.pageMode === 'mixed';
    const pages = selectedPdfPages(this.pageInput, this.count);
    if (typeof pages === 'string' || (jump && pages.length !== 1)) {
      this.getUIContext().getPromptAction().showToast({
        message: !jump && pages === 'limit' ? $r('app.string.mobile_pdf_range_limit') :
          $r('app.string.mobile_pdf_bad_page', this.count)
      });
      return;
    }
    this.pageMode = '';
    if (jump) {
      this.onControlsChange?.(false);
      this.turn(pages[0] - this.index);
    } else {
      this.extract(pages, fullPage, mixed);
    }
  }

  private cancelExtraction(): void {
    if (!this.alive || !this.extracting || this.cancelling) { return; }
    this.cancelling = true;
    if (this.task) {
      try { taskpool.cancel(this.task); } catch (_err) { /* Ignore any queued result as well. */ }
    }
  }

  private async extract(indices: number[], fullPage: boolean = false, mixed: boolean = false): Promise<void> {
    if (!this.alive || this.phase !== 'ready' || this.extracting) { return; }
    this.cancelling = false;
    this.progress = 1;
    this.pageNumber = indices[0] + 1;
    this.pageTotal = indices.length;
    this.extracting = true;
    this.onControlsChange?.(true);
    const prompt = this.getUIContext().getPromptAction();
    try {
      // Recheck file identity and transfer only a fresh buffer, never the native viewer's bytes.
      const bytes = documentBuffer(await this.read(), this.byteSize);
      if (!this.alive || this.cancelling) { return; }
      const ctx = this.getUIContext().getHostContext();
      if (!ctx || !bytes) { throw new Error('unavailable'); }
      const task = new taskpool.Task(readPdfPages, ctx.cacheDir, bytes, indices, fullPage, mixed);
      this.task = task;
      task.onReceiveData((position: number): void => {
        if (!this.alive || this.cancelling || this.task !== task || !Number.isInteger(position) ||
          position <= this.progress || position > indices.length) { return; }
        this.progress = position;
        this.pageNumber = indices[position - 1] + 1;
      });
      const result = await taskpool.execute(task);
      this.task = undefined;
      if (!this.alive || this.cancelling) { return; }
      if (typeof result !== 'string' || !result) { throw new Error('unavailable'); }
      if (result === 'limit') {
        prompt.showToast({ message: $r('app.string.mobile_pdf_limit') });
        return;
      }
      const pages: Array<string | null> = JSON.parse(result);
      if (!Array.isArray(pages) || pages.length !== indices.length) { throw new Error('incomplete'); }
      const cleaned: Array<string | null> = dedupePdfPages(pages);
      const parts: string[] = [];
      let found = false;
      let failed = false;
      for (let i = 0; i < pages.length; i++) {
        const label = ctx.resourceManager.getStringSync($r('app.string.mobile_pdf_page').id, indices[i] + 1);
        const page = cleaned[i];
        if (page === null) {
          failed = true;
          parts.push(label + '\n' + ctx.resourceManager.getStringSync($r('app.string.mobile_pdf_page_failed').id));
          continue;
        }
        const content = page.trim();
        if (content) { found = true; }
        parts.push(label + '\n' + (content || ctx.resourceManager.getStringSync($r('app.string.mobile_pdf_empty').id)));
      }
      if (!found) {
        prompt.showToast({ message: failed ? $r('app.string.mobile_pdf_error') : $r('app.string.mobile_pdf_empty') });
        return;
      }
      const text = parts.join('\n\n');
      if (text.length > 32000) { prompt.showToast({ message: $r('app.string.mobile_pdf_limit') }); return; }
      if (!this.insert(text)) { throw new Error('changed'); }
    } catch (_err) {
      if (this.alive && !this.cancelling) { prompt.showToast({ message: $r('app.string.mobile_pdf_error') }); }
    } finally {
      this.task = undefined;
      if (this.alive) {
        this.extracting = false;
        this.cancelling = false;
        this.onControlsChange?.(false);
      }
      else { this.source.release(this.controller); }
    }
  }

  private turn(delta: number): void {
    const target = this.index + delta;
    if (!this.alive || this.phase !== 'ready' || target < 0 || target >= this.count) { return; }
    this.readingMoved = true;
    try { this.controller.goToPage(target); } catch (_err) { /* View already detached. */ }
  }

  @Builder
  TurnButton(delta: number) {
    Button({ type: ButtonType.Circle }) {
      SymbolGlyph(delta < 0 ? $r('sys.symbol.chevron_left') : $r('sys.symbol.chevron_right'))
        .fontSize(16).fontColor([Light.TEXT])
    }
      .height(36).width(36)
      .accessibilityText(delta < 0 ? $r('app.string.mobile_files_previous') : $r('app.string.mobile_files_next'))
      .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.SURFACE_ALT)
      .systemMaterial(actionButtonMaterial(neutralTint()))
      .enabled(delta < 0 ? this.index > 0 : this.index + 1 < this.count)
      .onClick((): void => { this.turn(delta); })
  }

  @Builder
  PageEditor() {
    Row({ space: 6 }) {
      TextInput({ text: this.pageInput, placeholder: this.pageMode === 'jump' ?
        $r('app.string.mobile_pdf_jump_hint', this.count) : $r('app.string.mobile_pdf_range_hint') })
        .id('mobile-pdf-pages').layoutWeight(1).height(38).fontSize(14)
        .fontColor(Light.TEXT).placeholderColor(Light.TEXT_SECONDARY).backgroundColor(Light.PRESS_BG)
        .maxLength(160).enterKeyType(EnterKeyType.Go)
        .onChange((value: string): void => { this.pageInput = value; })
        .onSubmit((): void => { this.confirmPages(); })
        .onAppear((): void => {
          if (this.alive && this.pageMode === 'jump') {
            this.getUIContext().getFocusController().requestFocus('mobile-pdf-pages');
          }
        })
      if (this.pageMode !== 'jump') {
        Button($r('app.string.mobile_pdf_one', this.index + 1)).height(34)
          .fontSize(13).fontColor(Light.ACCENT).backgroundColor(Light.PRESS_BG)
          .padding({ left: 10, right: 10 })
          .onClick((): void => { this.pageInput = String(this.index + 1); })
        if (this.count <= 20) {
          Button($r('app.string.mobile_pdf_all', this.count)).height(34)
            .fontSize(13).fontColor(Light.ACCENT).backgroundColor(Light.PRESS_BG)
            .padding({ left: 10, right: 10 })
            .onClick((): void => { this.pageInput = '1-' + this.count; })
        }
      }
    }.width('100%')
    MobileSheetActions({ actionHeight: 40 }) {
      Row({ space: 10 }) {
        Button($r('app.string.mobile_pdf_cancel')).height(40).layoutWeight(1).fontSize(14)
          .fontColor(Light.TEXT)
          .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.SURFACE_ALT)
          .systemMaterial(actionButtonMaterial(neutralTint()))
          .onClick((): void => { this.pageMode = ''; this.onControlsChange?.(false); })
        Button(this.pageMode === 'jump' ? $r('app.string.mobile_pdf_go') :
          this.pageMode === 'scan' ? $r('app.string.mobile_pdf_scan_add') :
          this.pageMode === 'mixed' ? $r('app.string.mobile_pdf_mixed_add') : $r('app.string.mobile_pdf_add'))
          .height(40).layoutWeight(2).fontSize(14).fontColor(Color.White)
          .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.ACCENT)
          .systemMaterial(actionButtonMaterial(accentTint()))
          .enabled(this.pageInput.trim().length > 0)
          .onClick((): void => { this.confirmPages(); })
      }.width('100%')
    }
  }

  @Builder
  FindButton(icon: Resource, label: Resource, kind: string) {
    Button({ type: ButtonType.Circle }) {
      SymbolGlyph(icon)
        .fontSize(16).fontColor([this.findButtonEnabled(kind) ? Light.TEXT : Light.TEXT_TERTIARY])
    }
      .height(this.narrow ? 32 : 36).width(this.narrow ? 32 : 36)
      .accessibilityText(label)
      .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.SURFACE_ALT)
      .systemMaterial(actionButtonMaterial(neutralTint()))
      .enabled(this.findButtonEnabled(kind))
      .focusOnTouch(false)
      .onClick((): void => {
        if (kind === 'prev') { this.stepFind(-1); }
        else if (kind === 'next') { this.stepFind(1); }
        else { this.closeFind(); }
      })
  }

  @Builder
  FindBar() {
    MobileSheetActions({ actionHeight: 40 }) {
      Row({ space: this.narrow ? 0 : 2 }) {
        TextInput({ text: this.findText, placeholder: $r('app.string.mobile_pdf_find_hint') })
          .id('mobile-pdf-find').layoutWeight(1).height(38).fontSize(14)
          .fontColor(Light.TEXT).placeholderColor(Light.TEXT_SECONDARY)
          .backgroundColor(Light.PRESS_BG).maxLength(160).enterKeyType(EnterKeyType.Search)
          .onAppear((): void => { this.focusFind(); })
          .onChange((value: string): void => { this.scheduleFind(value); })
          .onSubmit((): void => { this.dismissFindFocus(); })
        if (this.findSearched()) {
          if (this.findTotal > 0) {
            Text(String(this.findIndex + 1) + '/' + String(this.findTotal))
              .fontSize(12).fontColor(Light.TEXT_SECONDARY).maxLines(1).margin({ left: 4, right: 4 })
          } else {
            Text($r('app.string.mobile_pdf_find_empty'))
              .fontSize(12).fontColor(Light.TEXT_SECONDARY).maxLines(1).margin({ left: 4, right: 4 })
          }
        }
        this.FindButton($r('sys.symbol.chevron_up'), $r('app.string.mobile_find_prev'), 'prev')
        this.FindButton($r('sys.symbol.chevron_down'), $r('app.string.mobile_find_next'), 'next')
        this.FindButton($r('sys.symbol.xmark'), $r('app.string.mobile_find_close'), 'close')
      }.width('100%')
    }
  }

  @Builder
  SearchButton() {
    Button({ type: ButtonType.Circle }) {
      SymbolGlyph($r('sys.symbol.magnifyingglass')).fontSize(16).fontColor([Light.TEXT])
    }
      .height(36).width(36)
      .accessibilityText($r('app.string.mobile_pdf_find'))
      .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.SURFACE_ALT)
      .systemMaterial(actionButtonMaterial(neutralTint()))
      .focusOnTouch(false)
      .onClick((): void => { this.startFind(); })
  }

  @Builder
  ScanButton() {
    if (canIUse('SystemCapability.AI.OCR.TextRecognition')) {
      Button($r('app.string.mobile_pdf_scan'))
        .height(36).fontSize(13).fontColor(Light.TEXT).padding({ left: 10, right: 10 })
        .accessibilityDescription($r('app.string.mobile_pdf_scan_desc'))
        .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.SURFACE_ALT)
        .systemMaterial(actionButtonMaterial(neutralTint()))
        .onClick((): void => { this.choosePages('scan'); })
    }
  }

  @Builder
  MixedButton() {
    if (canIUse('SystemCapability.AI.OCR.TextRecognition')) {
      Button($r('app.string.mobile_pdf_mixed'))
        .height(36).fontSize(13).fontColor(Light.TEXT).padding({ left: 10, right: 10 })
        .accessibilityDescription($r('app.string.mobile_pdf_mixed_desc'))
        .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.SURFACE_ALT)
        .systemMaterial(actionButtonMaterial(neutralTint()))
        .onClick((): void => { this.choosePages('mixed'); })
    }
  }

  @Builder
  ExtractButton() {
    Button($r('app.string.mobile_pdf_extract'))
      .height(36).fontSize(13).fontColor(Color.White).padding({ left: 10, right: 10 })
      .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.ACCENT)
      .systemMaterial(actionButtonMaterial(accentTint()))
      .enabled(!this.extracting)
      .onClick((): void => { this.choosePages('range'); })
  }

  @Builder
  PageLabel() {
    Text(String(this.index + 1) + ' / ' + this.count)
      .layoutWeight(1).textAlign(TextAlign.Center).fontSize(13).fontColor(Light.ACCENT).height(40).maxLines(1)
      .accessibilityDescription($r('app.string.mobile_pdf_go'))
      .onClick((): void => { this.choosePages('jump'); })
  }

  @Builder
  PageToolbar() {
    if (this.narrow) {
      MobileSheetActions({ actionHeight: 80 }) {
        Column({ space: 4 }) {
          Row({ space: 5 }) {
            this.TurnButton(-1)
            this.PageLabel()
            this.TurnButton(1)
            this.SearchButton()
          }.width('100%').height(40)
          Row({ space: 8 }) {
            this.ScanButton()
            this.MixedButton()
            this.ExtractButton()
          }.width('100%').height(36).justifyContent(FlexAlign.Center)
        }.width('100%')
      }
    } else {
      MobileSheetActions({ actionHeight: 40 }) {
        Row({ space: 5 }) {
          this.TurnButton(-1)
          this.PageLabel()
          this.TurnButton(1)
          this.SearchButton()
          this.ScanButton()
          this.MixedButton()
          this.ExtractButton()
        }.width('100%').height(40)
      }
    }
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
          .onTouch((event: TouchEvent): void => {
            if (event.type === TouchType.Move && this.phase === 'ready') { this.readingMoved = true; }
          })
          .onAppear((): void => { this.open(); })
        if (this.phase === 'loading') {
          LoadingProgress().width(32).height(32).color(Light.ACCENT)
        } else if (this.phase === 'locked') {
          Text($r('app.string.mobile_pdf_password'))
            .fontSize(14).fontColor(Light.TEXT_SECONDARY).textAlign(TextAlign.Center).padding(18)
        } else if (this.phase === 'failed') {
          Column({ space: 12 }) {
            Text($r('app.string.mobile_pdf_failed'))
              .fontSize(14).fontColor(Light.TEXT_SECONDARY).textAlign(TextAlign.Center).padding({ left: 18, right: 18 })
            MobileSheetActions({ actionHeight: 40 }) {
              Button($r('app.string.mobile_pdf_retry'))
                .height(40).fontSize(14).fontColor(Color.White).padding({ left: 22, right: 22 })
                .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.ACCENT)
                .systemMaterial(actionButtonMaterial(accentTint()))
                .onClick((): void => { this.retry(); })
            }
          }
        }
      }
      .width('100%').layoutWeight(1).borderRadius(12).clip(true).backgroundColor(Light.PRESS_BG)
      if (this.extracting) {
        MobileSheetActions({ actionHeight: 40 }) {
          Row({ space: 9 }) {
            LoadingProgress().width(18).height(18).color(Light.ACCENT)
            Text(this.cancelling ? $r('app.string.mobile_pdf_cancelling') :
              $r('app.string.mobile_pdf_progress', this.pageNumber, this.progress, this.pageTotal))
              .layoutWeight(1).fontSize(13).fontColor(Light.TEXT_SECONDARY)
            Button($r('app.string.mobile_pdf_cancel')).height(38).fontSize(14).fontColor(Light.TEXT)
              .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.SURFACE_ALT)
              .systemMaterial(actionButtonMaterial(neutralTint()))
              .enabled(!this.cancelling).onClick((): void => { this.cancelExtraction(); })
          }.width('100%')
        }
      } else if (this.phase === 'ready' && this.pageMode === 'find') {
        this.FindBar()
      } else if (this.phase === 'ready' && this.pageMode) {
        this.PageEditor()
      } else if (this.phase === 'ready') {
        this.PageToolbar()
      } else if (this.phase === 'loading') {
        Blank().height(this.narrow ? 80 : 40)
      }
    }.width('100%').height('100%')
    .onAreaChange((_previous: Area, area: Area): void => {
      const width: number = Number(area.width);
      if (Number.isFinite(width) && width > 0) {
        const narrow: boolean = width < 360;
        if (narrow !== this.narrow) { this.narrow = narrow; }
      }
    })
  }
}
