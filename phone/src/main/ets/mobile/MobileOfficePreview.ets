import type { MobileReadAnchor } from './MobileModels';
import { legacyWordBlocks } from './MobileLegacyWord';
import { legacySlideBlocks } from './MobileLegacySlides';
import { MobileSheetActions } from './MobileSheetActions';
import { taskpool } from '@kit.ArkTS';
import { FrameCallback } from '@kit.ArkUI';
import { actionButtonMaterial, immersiveMaterialSupported, OcrService } from 'platform';
import { officeBlocks, blockText, selectedOfficeText, officeOcrItems, officeOcrDraft } from './MobileOfficeText';
import type { OfficeBlock, OfficePicture, OfficeOcrItem } from './MobileOfficeText';
import { RowListDataSource, applyAnchorInset, readAnchorInset } from './MobileModels';
import { maskedDisplay } from './MobileSecretDisplay';
import { Light, accentTint, neutralText, neutralTint } from './MobileTheme';
import { findFileMatches } from './MobileTextSearch';
import type { FileMatch } from './MobileTextSearch';
import { copyMobileText } from './MarkdownView';
import { WebUiIcon, WebUiGlyph } from './WebUiIcon';

interface OfficeSearchLine {
  block: number;
  field: number;
  text: string;
}

interface OfficeMatch {
  block: number;
  field: number;
  start: number;
  end: number;
}

class OfficeFrameCallback extends FrameCallback {
  private action: () => void;

  constructor(action: () => void) {
    super();
    this.action = action;
  }

  onFrame(_frameTimeInNano: number): void {
    this.action();
  }
}

@Concurrent
async function loadOffice(bytes: Uint8Array, slides: boolean, legacy: boolean, pictures: boolean = true): Promise<OfficeBlock[] | string> {
  if (legacy) {
    try {
      const blocks: OfficeBlock[] = slides ? legacySlideBlocks(bytes) : legacyWordBlocks(bytes);
      return blocks.length > 0 ? blocks : 'empty';
    } catch (err) {
      return err instanceof Error && err.message === 'limit' ? 'limit' : 'failed';
    }
  }
  return await officeBlocks(bytes, slides, pictures);
}

function allOfficeText(blocks: OfficeBlock[]): string {
  const ids: number[] = [];
  for (let i = 0; i < blocks.length; i++) {
    if (blockText(blocks[i])) { ids.push(i); }
  }
  return selectedOfficeText(blocks, ids);
}

export async function draftOfficeText(data: Uint8Array, name: string): Promise<string> {
  try {
    if (!data || !(data instanceof Uint8Array) || data.length < 1 || data.length > 16777216) { return ''; }
    if (typeof name !== 'string' || !/\.(docx?|pptx?)$/i.test(name)) { return ''; }
    const slides: boolean = /\.pptx?$/i.test(name);
    const legacy: boolean = /\.(doc|ppt)$/i.test(name);
    // taskpool 会转移 ArrayBuffer，先复制一份，避免原文件字节失效。
    const copy: Uint8Array = new Uint8Array(data);
    const task = new taskpool.Task(loadOffice, copy, slides, legacy, false);
    const result = await taskpool.execute(task);
    if (typeof result === 'string' || !Array.isArray(result) || !result.length) { return ''; }
    return allOfficeText(result);
  } catch (_err) {
    return '';
  }
}

@Concurrent
function officeSearchLines(blocks: OfficeBlock[]): OfficeSearchLine[] {
  const lines: OfficeSearchLine[] = [];
  for (let i: number = 0; i < blocks.length; i++) {
    if (taskpool.Task.isCanceled()) { return lines; }
    const block: OfficeBlock = blocks[i];
    if (block.title.length > 0) {
      lines.push({ block: i, field: 0, text: maskedDisplay(block.title) });
    }
    if (block.columns !== undefined) {
      const columns: string[] = block.columns;
      for (let c: number = 0; c < columns.length; c++) {
        lines.push({ block: i, field: 2 + c, text: maskedDisplay(columns[c]) });
      }
    } else if (block.text.length > 0) {
      lines.push({ block: i, field: 1, text: maskedDisplay(block.text) });
    }
  }
  return lines;
}

@Concurrent
function searchOfficeTexts(texts: string[], term: string, matchCase: boolean, whole: boolean): string {
  if (taskpool.Task.isCanceled()) { return ''; }
  const found: FileMatch[] = findFileMatches(texts, term, matchCase, whole);
  if (taskpool.Task.isCanceled()) { return ''; }
  return JSON.stringify(found);
}

function blockDisplayText(block: OfficeBlock): string {
  const title: string = block.title.length > 0 ? maskedDisplay(block.title) : '';
  let body: string = '';
  if (block.columns !== undefined) {
    const columns: string[] = [];
    for (let i: number = 0; i < block.columns.length; i++) {
      columns.push(maskedDisplay(block.columns[i]));
    }
    body = columns.join(block.kind === 'chart' ? '\n' : '\t');
  } else if (block.text.length > 0) {
    body = maskedDisplay(block.text);
  }
  return title && body ? title + '\n' + body : title || body;
}

function selectedOfficeDisplayText(blocks: OfficeBlock[], selected: number[]): string {
  let output = '';
  let previous = '';
  for (const id of selected.slice().sort((a: number, b: number): number => a - b)) {
    const block = blocks[id];
    if (!block) { return ''; }
    const text: string = blockDisplayText(block);
    if (!text) { return ''; }
    if (output) { output += previous === 'row' && block.kind === 'row' ? '\n' : '\n\n'; }
    output += text;
    if (output.length > 32000) { return ''; }
    previous = block.kind;
  }
  return output;
}

@Component
export struct MobileOfficePreview {
  @Prop slides: boolean = false;
  onFinding: (finding: boolean) => void = (_finding: boolean): void => {};
  @Prop legacy: boolean = false;
  @Prop byteSize: number = 0;
  onPicture?: (source: string) => void;
  read: () => Promise<Uint8Array | undefined> = async (): Promise<Uint8Array | undefined> => undefined;
  insert: (text: string) => boolean = (_text: string): boolean => false;
  @State private phase: string = 'loading';
  @State private selected: number[] = [];
  @State private finding: boolean = false;
  @State private findTerm: string = '';
  @State private matches: OfficeMatch[] = [];
  @State private matchIndex: number = -1;
  @State private searching: boolean = false;
  @State private includePicturesText: boolean = false;
  @State private ocrBusy: boolean = false;
  @State private ocrProgress: number = 0;
  @State private ocrTotal: number = 0;
  private ocrTicket: number = 0;
  private ocrCancel: boolean = false;
  private blocks: OfficeBlock[] = [];
  private hasText: boolean = false;
  private source: RowListDataSource<OfficeBlock> = new RowListDataSource<OfficeBlock>();
  private scroller: Scroller = new Scroller();
  private alive: boolean = false;
  private task?: taskpool.Task;
  private lineTask?: taskpool.Task;
  private searchTask?: taskpool.Task;
  private lineEpoch: number = 0;
  private searchTexts: string[] = [];
  private searchBlocks: number[] = [];
  private searchFields: number[] = [];
  private searchLinesReady: boolean = false;
  private findEpoch: number = 0;
  private findTimer: number = -1;

  readAnchor?: MobileReadAnchor;
  bindAnchor?: (read: () => MobileReadAnchor | undefined) => void;
  private topIndex: number = 0;
  private initialRow: number = 0;
  private pendingInset: number = 0;
  bindBusy?: (read: () => boolean) => void;

  aboutToAppear(): void {
    this.alive = true;
    this.bindAnchor?.((): MobileReadAnchor | undefined => this.captureAnchor());
    this.bindBusy?.((): boolean => this.alive && (this.phase === 'loading' || this.finding || this.selected.length > 0 || this.ocrBusy));
    this.load();
  }

  aboutToDisappear(): void {
    this.alive = false;
    this.ocrTicket++;
    this.ocrCancel = true;
    this.cancelSearch();
    this.clearSearchIndex();
    if (this.task) {
      try { taskpool.cancel(this.task); } catch (_err) { /* Already complete. */ }
      this.task = undefined;
    }
  }

  private async load(): Promise<void> {
    this.phase = 'loading';
    this.cancelSearch();
    this.clearSearchIndex();
    this.matches = [];
    this.matchIndex = -1;
    try {
      const data = await this.read();
      if (!this.alive) { return; }
      if (!data || data.length !== this.byteSize || data.length > 16777216) { this.phase = 'failed'; return; }
      this.task = new taskpool.Task(loadOffice, data, this.slides, this.legacy);
      const result = await taskpool.execute(this.task);
      if (!this.alive) { return; }
      if (typeof result === 'string') { this.phase = result; return; }
      if (!Array.isArray(result) || !result.length) { this.phase = 'failed'; return; }
      this.blocks = result;
      this.restoreAnchor();
      this.hasText = this.blocks.some((block: OfficeBlock): boolean => !!blockText(block));
      this.source.setData(this.blocks);
      this.phase = 'ready';
    } catch (_err) {
      if (this.alive) { this.phase = 'failed'; }
    } finally { this.task = undefined; }
  }

  private captureAnchor(): MobileReadAnchor | undefined {
    if (!this.alive || this.phase !== 'ready') { return undefined; }
    return { index: this.topIndex, inset: readAnchorInset(this.scroller, this.topIndex),
      slide: this.slides ? this.blocks[this.topIndex]?.number : undefined };
  }

  private restoreAnchor(): void {
    const anchor = this.readAnchor;
    if (!anchor) { return; }
    const slide = anchor.slide;
    const match = this.slides && slide !== undefined ?
      this.blocks.findIndex((block: OfficeBlock): boolean => block.number === slide) : -1;
    const sameRow = match >= 0 && this.blocks[anchor.index]?.number === slide;
    this.initialRow = sameRow ? anchor.index : match >= 0 ? match : Math.max(0, Math.min(this.blocks.length - 1, anchor.index));
    this.topIndex = this.initialRow;
    if (this.slides ? match >= 0 : this.initialRow === anchor.index) {
      this.pendingInset = anchor.inset ?? 0;
    }
  }

  private clearSearchIndex(): void {
    this.lineEpoch++;
    if (this.lineTask) {
      try { taskpool.cancel(this.lineTask); } catch (_err) { /* Already complete. */ }
      this.lineTask = undefined;
    }
    this.searchLinesReady = false;
    this.searchTexts = [];
    this.searchBlocks = [];
    this.searchFields = [];
  }

  private async prepareSearchIndex(): Promise<void> {
    const blocks: OfficeBlock[] = this.blocks.map((block: OfficeBlock): OfficeBlock => {
      return { kind: block.kind, title: block.title, text: block.text, number: block.number, columns: block.columns };
    });
    const epoch: number = ++this.lineEpoch;
    const task = new taskpool.Task(officeSearchLines, blocks);
    this.lineTask = task;
    try {
      const result = await taskpool.execute(task);
      if (this.lineTask === task) { this.lineTask = undefined; }
      if (!this.alive || epoch !== this.lineEpoch) { return; }
      if (!Array.isArray(result)) { throw new Error('index'); }
      const lines: OfficeSearchLine[] = result;
      const texts: string[] = [];
      const blocksById: number[] = [];
      const fields: number[] = [];
      for (let i: number = 0; i < lines.length; i++) {
        const line: OfficeSearchLine = lines[i];
        texts.push(line.text);
        blocksById.push(line.block);
        fields.push(line.field);
      }
      this.searchTexts = texts;
      this.searchBlocks = blocksById;
      this.searchFields = fields;
      this.searchLinesReady = true;
      if (this.alive && this.finding && this.findTerm) { this.searchPage(false); }
    } catch (_err) {
      if (this.lineTask === task) { this.lineTask = undefined; }
      if (this.alive && this.finding && epoch === this.lineEpoch) { this.reportSearchFailure(); }
    }
  }

  private reportSearchFailure(): void {
    this.closeFind();
    this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_office_find_failed') });
  }

  private toggle(index: number): void {
    if (this.finding) { this.dismissKeyboard(); }
    if (!this.alive || !this.blocks[index] || !blockText(this.blocks[index])) { return; }
    if (this.selected.includes(index)) {
      this.selected = this.selected.filter((id: number): boolean => id !== index);
    } else {
      this.selected = this.selected.concat([index]);
    }
  }

  private pictureCount(): number {
    if (this.phase !== 'ready' || !this.blocks.length) { return 0; }
    return officeOcrItems(this.blocks, this.selected).length;
  }

  private insertDraft(text: string): void {
    if (!text) {
      this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_office_large') });
    } else if (!this.insert(text)) {
      this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_files_read_failed') });
    }
  }

  private cancelOcr(): void {
    this.ocrCancel = true;
    this.ocrTicket++;
    this.ocrBusy = false;
    this.ocrProgress = 0;
    this.ocrTotal = 0;
  }

  private async add(): Promise<void> {
    if (!this.alive || this.phase !== 'ready' || this.ocrBusy) { return; }
    const base = this.selected.length ? selectedOfficeText(this.blocks, this.selected) : allOfficeText(this.blocks);
    const items: OfficeOcrItem[] = this.includePicturesText ? officeOcrItems(this.blocks, this.selected) : [];
    if (!items.length) {
      this.insertDraft(base);
      return;
    }
    const ticket: number = ++this.ocrTicket;
    this.ocrCancel = false;
    this.ocrBusy = true;
    this.ocrTotal = items.length;
    this.ocrProgress = 0;
    const results: Array<string | null> = [];
    let failed = 0;
    try {
      for (let i = 0; i < items.length; i++) {
        if (!this.alive || ticket !== this.ocrTicket || this.ocrCancel) { return; }
        this.ocrProgress = i;
        let text = '';
        try {
          text = await OcrService.recognizeDataUrl(items[i].source,
            (): boolean => this.alive && ticket === this.ocrTicket && !this.ocrCancel);
        } catch (_err) {
          text = '';
        }
        if (!this.alive || ticket !== this.ocrTicket || this.ocrCancel) { return; }
        if (text.trim()) {
          results.push(text);
        } else {
          failed++;
          results.push(null);
        }
        this.ocrProgress = i + 1;
      }
      if (!this.alive || ticket !== this.ocrTicket) { return; }
      const merged: string = officeOcrDraft(this.blocks, this.selected, results);
      this.ocrBusy = false;
      this.ocrProgress = 0;
      this.ocrTotal = 0;
      if (!merged) {
        this.insertDraft('');
      } else if (this.insert(merged)) {
        if (failed > 0) {
          this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_office_ocr_partial') });
        }
      } else {
        this.insertDraft('');
      }
    } finally {
      if (this.alive && ticket === this.ocrTicket) {
        this.ocrBusy = false;
        this.ocrProgress = 0;
        this.ocrTotal = 0;
      }
    }
  }

  private copySelected(): void {
    if (!this.alive || this.phase !== 'ready' || !this.selected.length) { return; }
    const text: string = selectedOfficeDisplayText(this.blocks, this.selected);
    if (!text) {
      this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_office_large') });
      return;
    }
    copyMobileText(this.getUIContext(), text);
  }

  private dismissKeyboard(): void {
    try {
      this.getUIContext().getFocusController().clearFocus();
    } catch (_err) {
      // A closing sheet can reject focus changes.
    }
  }

  private focusFind(): void {
    if (!this.alive || !this.finding) { return; }
    try {
      this.getUIContext().getFocusController().requestFocus('mobile-office-find');
    } catch (_err) {
      // Leave the field available for a manual tap.
    }
  }

  private openFind(): void {
    if (!this.alive || this.phase !== 'ready' || !this.hasText) { return; }
    this.finding = true;
    this.onFinding(true);
    if (!this.searchLinesReady && !this.lineTask) { this.prepareSearchIndex(); }
    this.findTerm = '';
    this.matches = [];
    this.matchIndex = -1;
  }

  private closeFind(): void {
    const block = this.currentMatch()?.block;
    this.dismissKeyboard();
    this.finding = false;
    this.onFinding(false);
    this.cancelSearch();
    this.findTerm = '';
    this.matches = [];
    this.matchIndex = -1;
    // 恢复底栏会压缩正文视口，尤其要保住文末的命中段落。
    if (block !== undefined) {
      const epoch = this.findEpoch;
      this.getUIContext().postFrameCallback(new OfficeFrameCallback((): void => {
        if (this.alive && !this.finding && epoch === this.findEpoch) {
          this.scroller.scrollToIndex(block, false, ScrollAlign.CENTER);
        }
      }));
    }
  }

  private clearFindTimer(): void {
    if (this.findTimer >= 0) {
      clearTimeout(this.findTimer);
      this.findTimer = -1;
    }
  }

  private cancelSearch(): void {
    this.clearFindTimer();
    this.findEpoch++;
    if (this.searchTask) {
      try { taskpool.cancel(this.searchTask); } catch (_err) { /* Already complete. */ }
      this.searchTask = undefined;
    }
    this.searching = false;
  }

  private searchPage(delay: boolean = false): void {
    this.cancelSearch();
    this.matches = [];
    this.matchIndex = -1;
    if (!this.alive || !this.finding || !this.findTerm || !this.searchLinesReady) { return; }
    if (this.searchTexts.length < 1) { return; }
    const epoch: number = this.findEpoch;
    const run = (): void => {
      if (!this.alive || !this.finding || epoch !== this.findEpoch) { return; }
      this.findTimer = -1;
      this.runSearch(epoch, this.findTerm);
    };
    if (delay) {
      this.findTimer = setTimeout(run, 180);
    } else {
      run();
    }
  }

  private async runSearch(epoch: number, term: string): Promise<void> {
    this.searching = true;
    const texts: string[] = this.searchTexts;
    const task = new taskpool.Task(searchOfficeTexts, texts, term, false, false);
    this.searchTask = task;
    try {
      const result = await taskpool.execute(task);
      if (this.searchTask === task) { this.searchTask = undefined; }
      if (!this.alive || !this.finding || epoch !== this.findEpoch) { return; }
      this.searching = false;
      if (typeof result !== 'string' || !result) {
        this.applyHits([]);
        return;
      }
      const found: FileMatch[] = JSON.parse(result);
      if (!Array.isArray(found)) {
        this.applyHits([]);
        return;
      }
      this.applyHits(found);
    } catch (_err) {
      if (this.searchTask === task) { this.searchTask = undefined; }
      if (!this.alive || !this.finding || epoch !== this.findEpoch) { return; }
      this.reportSearchFailure();
    }
  }

  private applyHits(found: FileMatch[]): void {
    const out: OfficeMatch[] = [];
    for (let i: number = 0; i < found.length; i++) {
      const hit: FileMatch = found[i];
      if (hit.row < 0 || hit.row >= this.searchBlocks.length || hit.row >= this.searchFields.length) { continue; }
      out.push({
        block: this.searchBlocks[hit.row],
        field: this.searchFields[hit.row],
        start: hit.start,
        end: hit.end
      });
    }
    this.matches = out;
    this.matchIndex = out.length > 0 ? 0 : -1;
    if (this.matchIndex >= 0) { this.scrollToMatch(); }
  }

  private stepMatch(delta: number): void {
    const count: number = this.matches.length;
    if (!this.finding || count === 0) { return; }
    this.dismissKeyboard();
    this.matchIndex = (this.matchIndex + delta + count) % count;
    this.scrollToMatch();
  }

  private matchLabel(): string {
    const total: number = this.matches.length;
    const current: number = total > 0 && this.matchIndex >= 0 ? this.matchIndex + 1 : 0;
    return `${current}/${total}${total >= 2000 ? '+' : ''}`;
  }

  private currentMatch(): OfficeMatch | undefined {
    if (!this.finding || this.matchIndex < 0 || this.matchIndex >= this.matches.length) { return undefined; }
    return this.matches[this.matchIndex];
  }

  private hitStart(text: string, block: number, field: number): number {
    const hit: OfficeMatch | undefined = this.currentMatch();
    if (!hit || hit.block !== block || hit.field !== field) { return -1; }
    if (hit.start < 0 || hit.end <= hit.start || hit.end > text.length) { return -1; }
    return hit.start;
  }

  private hitEnd(text: string, block: number, field: number): number {
    const hit: OfficeMatch | undefined = this.currentMatch();
    if (!hit || hit.block !== block || hit.field !== field) { return -1; }
    if (hit.start < 0 || hit.end <= hit.start || hit.end > text.length) { return -1; }
    return hit.end;
  }

  private scrollToMatch(): void {
    const hit: OfficeMatch | undefined = this.currentMatch();
    if (!hit) { return; }
    const epoch: number = this.findEpoch;
    const block: number = hit.block;
    this.getUIContext().postFrameCallback(new OfficeFrameCallback((): void => {
      if (!this.alive || !this.finding || epoch !== this.findEpoch) { return; }
      const current: OfficeMatch | undefined = this.currentMatch();
      if (!current || current.block !== block) { return; }
      this.scroller.scrollToIndex(block, false, ScrollAlign.CENTER);
    }));
  }

  private findButtonEnabled(kind: string): boolean {
    return kind === 'close' || this.matches.length > 0;
  }

  @Builder
  TitleText(text: string, block: number, field: number) {
    if (this.hitStart(text, block, field) >= 0) {
      Text() {
        Span(text.substring(0, this.hitStart(text, block, field)))
        Span(text.substring(this.hitStart(text, block, field), this.hitEnd(text, block, field)))
          .fontColor(Light.ACCENT).fontWeight(FontWeight.Bold)
          .textBackgroundStyle({ color: Light.ACCENT_SOFT, radius: 4 })
        Span(text.substring(this.hitEnd(text, block, field)))
      }
      .fontSize(18).fontWeight(600).lineHeight(25).fontColor(Light.TEXT)
    } else {
      Text(text).fontSize(18).fontWeight(600).lineHeight(25).fontColor(Light.TEXT)
    }
  }

  @Builder
  ColumnText(text: string, block: number, field: number) {
    if (this.hitStart(text, block, field) >= 0) {
      Text() {
        Span(text.substring(0, this.hitStart(text, block, field)))
        Span(text.substring(this.hitStart(text, block, field), this.hitEnd(text, block, field)))
          .fontColor(Light.ACCENT).fontWeight(FontWeight.Bold)
          .textBackgroundStyle({ color: Light.ACCENT_SOFT, radius: 4 })
        Span(text.substring(this.hitEnd(text, block, field)))
      }
      .layoutWeight(1).fontSize(14).lineHeight(21)
      .fontColor(Light.TEXT).wordBreak(WordBreak.BREAK_ALL)
    } else {
      Text(text).layoutWeight(1).fontSize(14).lineHeight(21)
        .fontColor(Light.TEXT).wordBreak(WordBreak.BREAK_ALL)
    }
  }

  @Builder
  BodyText(text: string, block: number, field: number, small: boolean) {
    if (this.hitStart(text, block, field) >= 0) {
      Text() {
        Span(text.substring(0, this.hitStart(text, block, field)))
        Span(text.substring(this.hitStart(text, block, field), this.hitEnd(text, block, field)))
          .fontColor(Light.ACCENT).fontWeight(FontWeight.Bold)
          .textBackgroundStyle({ color: Light.ACCENT_SOFT, radius: 4 })
        Span(text.substring(this.hitEnd(text, block, field)))
      }
      .fontSize(small ? 14 : 15).fontColor(Light.TEXT).lineHeight(22).wordBreak(WordBreak.BREAK_WORD)
    } else {
      Text(text).fontSize(small ? 14 : 15).fontColor(Light.TEXT).lineHeight(22).wordBreak(WordBreak.BREAK_WORD)
    }
  }

  @Builder
  FindButton(icon: Resource, label: Resource, kind: string, action: () => void) {
    Button({ type: ButtonType.Circle }) {
      SymbolGlyph(icon).fontSize(17).fontColor([this.findButtonEnabled(kind) ? Light.TEXT : Light.TEXT_TERTIARY])
    }.height(36).width(36).backgroundColor(Color.Transparent)
    .accessibilityText(label).focusOnTouch(false).enabled(this.findButtonEnabled(kind)).onClick(action)
  }

  @Builder
  FindBar() {
    Row({ space: 2 }) {
      TextInput({ text: this.findTerm, placeholder: $r('app.string.mobile_find_file') })
        .id('mobile-office-find').layoutWeight(1).height(38).fontSize(14)
        .fontColor(Light.TEXT).backgroundColor(Light.SURFACE_ALT)
        .maxLength(256).enterKeyType(EnterKeyType.Search)
        .onAppear((): void => { this.focusFind(); })
        .onChange((value: string): void => { this.findTerm = value; this.searchPage(true); })
        .onSubmit((): void => {
          this.dismissKeyboard();
          if (this.findTimer >= 0) { this.searchPage(false); }
          else { this.stepMatch(1); }
        })
      if (this.searching || !this.searchLinesReady) {
        LoadingProgress().width(20).height(20).color(Light.ACCENT).margin({ left: 4 })
      } else {
        Text(this.matchLabel()).fontSize(12).fontColor(Light.TEXT_SECONDARY).margin({ left: 4 })
      }
      this.FindButton($r('sys.symbol.chevron_up'), $r('app.string.mobile_find_prev'), 'prev',
        (): void => { this.stepMatch(-1); })
      this.FindButton($r('sys.symbol.chevron_down'), $r('app.string.mobile_find_next'), 'next',
        (): void => { this.stepMatch(1); })
      this.FindButton($r('sys.symbol.xmark'), $r('app.string.mobile_find_close'), 'close', (): void => {
        this.closeFind();
      })
    }.width('100%')
  }

  private noticeText(code: string): Resource {
    if (code === 'picture-external') { return $r('app.string.mobile_office_notice_external'); }
    if (code === 'picture-vector') { return $r('app.string.mobile_office_notice_vector'); }
    if (code === 'picture-format') { return $r('app.string.mobile_office_notice_format'); }
    if (code === 'picture-limit') { return $r('app.string.mobile_office_notice_limit'); }
    return $r('app.string.mobile_office_notice_size');
  }

  @Builder
  OcrProgress() {
    Row({ space: 8 }) {
      LoadingProgress().width(18).height(18).color(Light.ACCENT)
      Text($r('app.string.mobile_office_ocr_progress', Math.min(this.ocrProgress + 1, this.ocrTotal), this.ocrTotal))
        .fontSize(13).fontColor(Light.TEXT_SECONDARY).layoutWeight(1)
      Button($r('app.string.mobile_office_ocr_cancel')).height(32).fontSize(13)
        .fontColor(Light.ACCENT)
        .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.PRESS_BG)
        .systemMaterial(actionButtonMaterial(neutralTint()))
        .onClick((): void => { this.cancelOcr(); })
    }.width('100%').height(36).padding({ left: 12, right: 12 })
  }

  @Builder
  Block(block: OfficeBlock, index: number) {
    Row({ space: 8 }) {
      Column({ space: 5 }) {
        if (this.slides && (index === 0 || this.blocks[index - 1].number !== block.number)) {
          Text($r('app.string.mobile_office_slide', block.number)).fontSize(12).fontColor(Light.ACCENT)
        }
        if (block.kind === 'header' || block.kind === 'footer' || block.kind === 'footnote' ||
          block.kind === 'endnote' || block.kind === 'comment') {
          Text(block.kind === 'header' ? $r('app.string.mobile_office_header') :
            block.kind === 'footer' ? $r('app.string.mobile_office_footer') :
            block.kind === 'footnote' ? $r('app.string.mobile_office_footnote') :
            block.kind === 'endnote' ? $r('app.string.mobile_office_endnote') : $r('app.string.mobile_office_comment'))
            .fontSize(12).fontColor(Light.ACCENT)
        }
        if (block.title.length > 0) {
          this.TitleText(maskedDisplay(block.title), index, 0)
        }
        if (block.bars && block.columns) {
          ForEach(block.columns, (label: string, row: number) => {
            Column({ space: 4 }) {
              this.BodyText(maskedDisplay(label), index, row + 2, true)
              Row() {
                if (block.bars && block.bars[row].start > 0) {
                  Row().width(block.bars[row].start + '%').height(7)
                }
                if (block.bars && block.bars[row].width > 0) {
                  Row().height(7).borderRadius(4).width(block.bars[row].width + '%')
                    .backgroundColor(block.bars[row].series % 2 === 0 ? Light.ACCENT : Light.SUCCESS)
                }
              }.width('100%').height(7).borderRadius(4).backgroundColor(Light.DIVIDER).clip(true)
            }.width('100%').alignItems(HorizontalAlign.Start).padding({ bottom: 5 })
          }, (_label: string, row: number): string => String(row))
        } else if (block.columns !== undefined) {
          Row({ space: 8 }) {
            ForEach(block.columns, (value: string, col: number) => {
              this.ColumnText(maskedDisplay(value), index, 2 + col)
            }, (_value: string, i: number): string => String(i))
          }.width('100%')
        } else if (block.text.length > 0) {
          this.BodyText(maskedDisplay(block.text), index, 1, block.kind === 'row')
        } else if (!block.title && !block.pictures) {
          Text($r('app.string.mobile_office_no_text')).fontSize(13).fontColor(Light.TEXT_SECONDARY)
        }
        if (block.pictures) {
          ForEach(block.pictures, (picture: OfficePicture) => {
            Image(picture.source).width('100%').aspectRatio(Math.max(0.72, picture.ratio))
              .objectFit(ImageFit.Contain).borderRadius(8).draggable(false)
              .accessibilityText($r('app.string.mobile_office_picture'))
              .onClick((): void => {
                if (this.alive && this.phase === 'ready' && this.blocks[index] === block) {
                  this.onPicture?.(picture.source);
                }
              })
          }, (_picture: OfficePicture, index: number): string => String(index))
        }
        if (block.notices) {
          ForEach(block.notices, (code: string) => {
            Text(this.noticeText(code)).fontSize(12).lineHeight(18).fontColor(Light.TEXT_SECONDARY)
          }, (code: string): string => code)
        }
      }.alignItems(HorizontalAlign.Start).layoutWeight(1)
      if (blockText(block)) {
        Text(this.selected.includes(index) ? '✓' : '').height(20).width(20)
          .fontSize(13).fontColor(Color.White).textAlign(TextAlign.Center).borderRadius(10)
          .backgroundColor(this.selected.includes(index) ? Light.ACCENT : Color.Transparent)
          .border({ width: 1, color: this.selected.includes(index) ? Light.ACCENT : Light.TEXT_TERTIARY })
      }
    }.width('100%').padding({ top: 10, bottom: 10, left: 12, right: 12 })
    .borderRadius(13)
    .backgroundColor(this.selected.includes(index) ? Light.PRESS_BG :
      this.slides || block.kind === 'row' ? Light.SURFACE_ALT : Color.Transparent)
    .accessibilitySelected(this.selected.includes(index))
    .onClick((): void => { this.toggle(index); })
  }

  build() {
    Column({ space: 8 }) {
      if (this.phase === 'loading') {
        LoadingProgress().width(32).height(32).color(Light.ACCENT)
      } else if (this.phase !== 'ready') {
        Text(this.phase === 'limit' ? $r('app.string.mobile_office_limit') :
          this.phase === 'empty' ? $r('app.string.mobile_office_no_text') : $r('app.string.mobile_office_failed'))
          .fontColor(Light.TEXT_SECONDARY).fontSize(14).textAlign(TextAlign.Center)
        if (this.phase === 'failed') {
          Button($r('app.string.mobile_table_retry')).fontSize(14).fontColor(Light.ACCENT)
            .backgroundColor(Light.PRESS_BG).onClick((): void => { this.load(); })
        }
      } else {
        if (this.finding) { this.FindBar() }
        if (this.legacy) {
          Text($r('app.string.mobile_office_legacy_images')).fontSize(12).fontColor(Light.TEXT_SECONDARY)
            .padding({ left: 12, right: 12 })
        }
        List({ space: 4, scroller: this.scroller, initialIndex: this.initialRow }) {
          LazyForEach(this.source, (block: OfficeBlock, index: number) => {
            ListItem() { this.Block(block, index) }
          }, (_block: OfficeBlock, index: number): string => String(index))
        }.width('100%').layoutWeight(1).cachedCount(3).scrollBar(BarState.Auto)
        .onScrollIndex((first: number): void => { if (first >= 0) { this.topIndex = first; } })
        .onAreaChange((before: Area, after: Area): void => {
          if (this.alive && this.pendingInset > 0) {
            const inset = this.pendingInset;
            this.pendingInset = 0;
            applyAnchorInset(this.scroller, this.initialRow, inset);
          }
          if (this.finding && before.height !== after.height) { this.scrollToMatch(); }
        })
        if (this.ocrBusy) { this.OcrProgress() }
        MobileSheetActions({ actionHeight: 40 }) {
          Row({ space: 6 }) {
            if (this.selected.length > 0) {
              Text($r('app.string.mobile_office_selected', this.selected.length)).fontSize(13)
                .fontColor(Light.ACCENT).layoutWeight(1)
              Button($r('app.string.mobile_table_reset')).fontSize(13).height(36).padding(4)
                .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.SURFACE_ALT)
                .systemMaterial(actionButtonMaterial(neutralTint())).fontColor(Light.TEXT_SECONDARY)
                .onClick((): void => { this.selected = []; })
            } else {
              Text($r('app.string.mobile_office_hint')).fontSize(13).fontColor(Light.TEXT_SECONDARY).layoutWeight(1)
            }
            if (!this.finding) {
              Button({ type: ButtonType.Circle }) {
                SymbolGlyph($r('sys.symbol.magnifyingglass')).fontSize(17).fontColor([neutralText()])
              }
              .width(36).height(36)
              .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.SURFACE_ALT)
              .systemMaterial(actionButtonMaterial(neutralTint()))
              .accessibilityText($r('app.string.mobile_office_search'))
              .enabled(this.hasText)
              .focusOnTouch(false)
              .onClick((): void => { this.openFind(); })
            }
            if (this.selected.length > 0) {
              Button({ type: ButtonType.Circle }) {
                WebUiIcon({ glyph: WebUiGlyph.COPY, iconSize: 17, color: neutralText() })
              }
              .width(36).height(36)
              .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.SURFACE_ALT)
              .systemMaterial(actionButtonMaterial(neutralTint()))
              .accessibilityText($r('app.string.mobile_office_copy'))
              .focusOnTouch(false)
              .onClick((): void => { this.copySelected(); })
            }
            if (this.pictureCount() > 0) {
              Button($r('app.string.mobile_office_include_pictures'))
                .height(32).fontSize(12).padding({ left: 8, right: 8 })
                .fontColor(this.includePicturesText ? Light.ACCENT : Light.TEXT_SECONDARY)
                .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.SURFACE_ALT)
                .systemMaterial(actionButtonMaterial(neutralTint()))
                .enabled(!this.ocrBusy)
                .accessibilitySelected(this.includePicturesText)
                .onClick((): void => { this.includePicturesText = !this.includePicturesText; })
            }
            Button(this.selected.length ? $r('app.string.mobile_table_add') : $r('app.string.mobile_office_all'))
              .height(36).fontSize(13).fontColor(Color.White)
              .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.ACCENT)
              .systemMaterial(actionButtonMaterial(accentTint()))
              .enabled(!this.ocrBusy && (this.hasText || (this.includePicturesText && this.pictureCount() > 0)))
              .onClick((): void => { this.add(); })
          }.width('100%').height(40)
        }
      }
    }.height('100%').width('100%').justifyContent(FlexAlign.Center)
  }
}
