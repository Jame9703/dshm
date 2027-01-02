import type { MobileReadAnchor } from './MobileModels';
import { MobileSheetActions } from './MobileSheetActions';
import { taskpool } from '@kit.ArkTS';
import { actionButtonMaterial, immersiveMaterialSupported } from 'platform';
import type { WorkbookSheet, WorkbookMerge } from './MobileWorkbook';
import { parseWorkbook, parseDelimited, tableColumn, tableSelection } from './MobileDelimited';
import { RowListDataSource, applyAnchorInset, readAnchorInset } from './MobileModels';
import { maskedDisplay } from './MobileSecretDisplay';
import { Light, accentTint, neutralTint } from './MobileTheme';

@Component
export struct MobileTablePreview {
  @Prop legacy: boolean = false;
  @Prop workbook: boolean = false;
  @State private rawValues: boolean = false;
  @State private sheetIndex: number = 0;
  @State private rowCount: number = 0;
  private sheets: WorkbookSheet[] = [];
  private list: Scroller = new Scroller();
  @Prop tab: boolean = false;
  @Prop byteSize: number = 0;
  read: () => Promise<Uint8Array | undefined> = async (): Promise<Uint8Array | undefined> => undefined;
  insert: (text: string) => boolean = (_text: string): boolean => false;
  @State private locating: boolean = false;
  @State private address: string = '';
  @State private phase: string = 'loading';
  @State private selected: number[] = [];
  @State private row: number = -1;
  @State private column: number = -1;
  @State private first: number = 0;
  @State private columnCount: number = 0;
  private source: RowListDataSource<string[]> = new RowListDataSource<string[]>();
  private rows: string[][] = [];
  private alive: boolean = false;
  private task?: taskpool.Task;

  readAnchor?: MobileReadAnchor;
  bindAnchor?: (read: () => MobileReadAnchor | undefined) => void;
  private topIndex: number = 0;
  private initialRow: number = 0;
  private pendingInset: number = 0;
  bindBusy?: (read: () => boolean) => void;

  aboutToAppear(): void {
    this.alive = true;
    this.bindAnchor?.((): MobileReadAnchor | undefined => this.captureAnchor());
    this.bindBusy?.((): boolean => this.alive && (this.phase === 'loading' || this.locating || this.selected.length > 0 || this.row >= 0));
    this.load();
  }

  aboutToDisappear(): void {
    this.alive = false;
    if (this.task) {
      try { taskpool.cancel(this.task); } catch (_err) { /* Already complete. */ }
      this.task = undefined;
    }
  }

  private async load(): Promise<void> {
    this.phase = 'loading';
    try {
      const data = await this.read();
      if (!this.alive) { return; }
      if (!data || data.byteLength !== this.byteSize || data.length > 16777216) {
        this.phase = 'failed';
        return;
      }
      if (this.workbook) {
        this.task = new taskpool.Task(parseWorkbook, data, this.legacy);
      } else {
        this.task = new taskpool.Task(parseDelimited, data, this.tab);
      }
      const result = await taskpool.execute(this.task);
      if (!this.alive) { return; }
      if (typeof result === 'string') { this.phase = result; return; }
      if (!Array.isArray(result) || !result.length) { this.phase = 'failed'; return; }
      if (this.workbook) {
        this.sheets = result;
        const sheetName = this.readAnchor?.sheet;
        const match = sheetName ? this.sheets.findIndex((sheet: WorkbookSheet): boolean => sheet.name === sheetName) : -1;
        this.showSheet(Math.max(0, match));
        if (match >= 0) { this.restoreAnchor(); }
      } else {
        this.populate(result);
        this.restoreAnchor();
      }
      this.phase = 'ready';
    } catch (_err) {
      if (this.alive) { this.phase = 'failed'; }
    } finally { this.task = undefined; }
  }

  private captureAnchor(): MobileReadAnchor | undefined {
    if (!this.alive || this.phase !== 'ready') { return undefined; }
    return { index: this.topIndex, inset: readAnchorInset(this.list, this.topIndex),
      sheet: this.sheets[this.sheetIndex]?.name, column: this.first, raw: this.rawValues };
  }

  private restoreAnchor(): void {
    const anchor = this.readAnchor;
    if (!anchor || anchor.sheet !== this.sheets[this.sheetIndex]?.name) { return; }
    this.first = Math.max(0, Math.min(this.columnCount - 3, anchor.column ?? 0));
    this.initialRow = Math.max(0, Math.min(this.rowCount - 1, anchor.index));
    this.topIndex = this.initialRow;
    if (this.initialRow === anchor.index) {
      this.pendingInset = anchor.inset ?? 0;
    }
    this.rawValues = !!anchor.raw && !!this.sheets[this.sheetIndex]?.formatted;
  }

  private populate(rows: string[][]): void {
    this.locating = false;
    this.address = '';
    this.rows = rows;
    this.rowCount = rows.length;
    let width = 0;
    for (const record of rows) { width = Math.max(width, record.length); }
    this.columnCount = width;
    this.source.setData(rows);
  }

  private showSheet(index: number): void {
    if (!this.alive || !this.sheets[index]) { return; }
    this.selected = [];
    this.first = 0;
    this.row = -1;
    this.column = -1;
    this.rawValues = false;
    this.topIndex = 0;
    this.initialRow = 0;
    this.sheetIndex = index;
    this.populate(this.sheets[index].rows);
    if (this.phase === 'ready') { this.list.scrollEdge(Edge.Top); }
  }

  private mergeAt(row: number, col: number): WorkbookMerge | undefined {
    const merges = this.sheets[this.sheetIndex]?.merges;
    if (!merges) { return undefined; }
    for (const merge of merges) {
      if (row >= merge.r && row < merge.r + merge.rs && col >= merge.c && col < merge.c + merge.cs) {
        return merge;
      }
    }
    return undefined;
  }

  private mergeLabel(row: number, col: number): string {
    const merge = this.mergeAt(row, col);
    if (!merge || (merge.rs === 1 && merge.cs === 1)) { return ''; }
    return tableColumn(merge.c) + String(merge.r + 1) + ':' +
      tableColumn(merge.c + merge.cs - 1) + String(merge.r + merge.rs);
  }

  private localized(id: number, fallback: string, label: string): string {
    try {
      return getContext(this).resourceManager.getStringSync(id, label);
    } catch (_err) {
      return fallback + label;
    }
  }

  private inspectCell(): string {
    const sheet = this.sheets[this.sheetIndex];
    const key = String(this.row) + ':' + this.column;
    const formula = sheet?.formulas[key] ?? '';
    const value = this.cellText();
    let text = formula && formula !== value ? value + '\n' + formula : value;
    const comment = sheet?.comments?.[key] ?? '';
    if (comment) {
      const line = this.localized($r('app.string.mobile_table_comment').id, '批注：', comment);
      text += (text ? '\n' : '') + line;
    }
    const label = this.row >= 0 ? this.mergeLabel(this.row, this.column) : '';
    if (label) {
      const line = this.localized($r('app.string.mobile_table_merged').id, '合并单元格：', label);
      text += (text ? '\n' : '') + line;
    }
    return text;
  }

  private unsupportedCodes(): string[] {
    const sheet = this.sheets[this.sheetIndex] ?? this.sheets[0];
    return sheet?.unsupported ?? [];
  }

  private unsupportedText(code: string): Resource {
    if (code === 'charts') { return $r('app.string.mobile_book_charts'); }
    if (code === 'images') { return $r('app.string.mobile_book_images'); }
    if (code === 'shapes') { return $r('app.string.mobile_book_shapes'); }
    return $r('app.string.mobile_book_conditional');
  }

  private detailHeight(): number {
    if (this.row < 0) { return 40; }
    const text = this.inspectCell();
    return text.length > 10 || text.includes('\n') ? 76 : 40;
  }

  private toggle(index: number): void {
    this.row = -1;
    if (this.selected.includes(index)) {
      this.selected = this.selected.filter((id: number): boolean => id !== index);
    } else if (this.selected.length < 100) {
      this.selected = this.selected.concat([index]);
    } else {
      this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_table_rows_limit') });
    }
  }

  // Keep the last, partially overlapping window aligned with direct cell jumps.
  private shiftColumns(delta: number): void {
    const page = delta < 0 ? Math.ceil(this.first / 3) - 1 : Math.floor(this.first / 3) + 1;
    this.first = Math.max(0, Math.min(this.columnCount - 3, page * 3));
    this.row = -1;
  }

  private jumpToCell(): void {
    if (!this.alive || this.phase !== 'ready' || !this.locating) { return; }
    const match = /^\$?([A-Za-z]{1,4})\$?([1-9]\d{0,5})$/.exec(this.address.trim());
    const letters = match ? match[1].toUpperCase() : '';
    let col = 0;
    for (let i = 0; i < letters.length; i++) {
      col = col * 26 + letters.charCodeAt(i) - 64;
    }
    const row = match ? Number(match[2]) - 1 : -1;
    if (row < 0 || row >= this.rowCount || col < 1 || col > this.columnCount || col > this.rows[row].length) {
      this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_table_bad_address') });
      return;
    }
    this.selected = [];
    this.column = col - 1;
    this.first = Math.max(0, Math.min(this.columnCount - 3, Math.floor(this.column / 3) * 3));
    this.row = row;
    this.locating = false;
    this.list.scrollToIndex(row, false, ScrollAlign.CENTER);
  }

  private displays(): Record<string, string> | undefined {
    if (!this.workbook || this.rawValues) { return undefined; }
    const sheet = this.sheets[this.sheetIndex];
    return sheet?.formatted ? sheet.displays : undefined;
  }

  private visibleCell(record: string[], row: number, col: number): string {
    return this.displays()?.[String(row) + ':' + col] ?? record[col] ?? '';
  }

  private cellText(): string {
    if (this.row < 0 || !this.rows[this.row]) { return ''; }
    return this.visibleCell(this.rows[this.row], this.row, this.column);
  }

  private add(): void {
    if (!this.alive) { return; }
    const value = this.selected.length ? tableSelection(this.rows, this.selected, this.displays()) : this.cellText();
    if (!value.trim() || value.length > 32000) {
      this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_table_large') });
    } else if (!this.insert(value)) {
      this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_files_read_failed') });
    }
  }

  @Builder
  Cell(record: string[], index: number, offset: number) {
    Text(maskedDisplay(this.visibleCell(record, index, this.first + offset)).slice(0, 256))
      .layoutWeight(1).height(43).padding({ left: 6, right: 6 }).fontSize(13)
      .fontColor(Light.TEXT).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
      .wordBreak(WordBreak.BREAK_ALL)
      .backgroundColor(this.row === index && this.column === this.first + offset ? Light.PRESS_BG :
        this.mergeAt(index, this.first + offset) ? Light.SURFACE_ALT : Color.Transparent)
      .onClick((): void => {
        if (this.first + offset >= record.length) { return; }
        this.selected = [];
        this.row = index;
        this.column = this.first + offset;
      })
  }

  @Builder
  TableRow(record: string[], index: number) {
    Row() {
      Text(String(index + 1))
        .width(48).height(43).fontSize(12).textAlign(TextAlign.Center)
        .fontWeight(this.selected.includes(index) ? FontWeight.Bold : FontWeight.Normal)
        .fontColor(this.selected.includes(index) ? Color.White : Light.ACCENT)
        .backgroundColor(this.selected.includes(index) ? Light.ACCENT : Light.PRESS_BG)
        .accessibilityText($r('app.string.mobile_table_row', index + 1))
        .accessibilitySelected(this.selected.includes(index))
        .onClick((): void => { this.toggle(index); })
      this.Cell(record, index, 0)
      if (this.columnCount > 1) { this.Cell(record, index, 1) }
      if (this.columnCount > 2) { this.Cell(record, index, 2) }
    }
    .width('100%').height(43)
    .backgroundColor(this.selected.includes(index) ? Light.PRESS_BG : Color.Transparent)
  }

  @Builder
  Heading(offset: number) {
    Text(this.first + offset < this.columnCount ? tableColumn(this.first + offset) : '')
      .layoutWeight(1).padding({ left: 6 }).fontSize(13).fontWeight(600).fontColor(Light.TEXT_SECONDARY)
  }

  @Builder
  Shift(delta: number) {
    Button({ type: ButtonType.Circle }) {
      SymbolGlyph(delta < 0 ? $r('sys.symbol.chevron_left') : $r('sys.symbol.chevron_right'))
        .fontColor([Light.ACCENT]).fontSize(16)
    }.height(34).width(38).backgroundColor(Light.PRESS_BG).margin({ left: 6 })
    .enabled(delta < 0 ? this.first > 0 : this.first + 3 < this.columnCount)
    .accessibilityText(delta < 0 ? $r('app.string.mobile_table_prev') : $r('app.string.mobile_table_next'))
    .onClick((): void => {
      this.shiftColumns(delta);
    })
  }

  build() {
    Column({ space: 6 }) {
      if (this.phase === 'loading') {
        LoadingProgress().width(32).height(32).color(Light.ACCENT)
      } else if (this.phase !== 'ready') {
        Text(this.phase === 'bookLocked' ? $r('app.string.mobile_book_locked') :
          this.phase === 'bookLimit' ? $r('app.string.mobile_book_limit') :
          this.phase === 'limit' ? $r('app.string.mobile_table_limit') : this.phase === 'encoding' ?
          $r('app.string.mobile_table_encoding') : $r('app.string.mobile_table_invalid'))
          .fontSize(14).fontColor(Light.TEXT_SECONDARY).textAlign(TextAlign.Center)
        Button($r('app.string.mobile_table_retry')).fontSize(14).fontColor(Light.ACCENT)
          .backgroundColor(Light.PRESS_BG).onClick((): void => { this.load(); })
      } else {
        if (this.workbook) {
          Row({ space: 8 }) {
            Scroll() {
              Row({ space: 6 }) {
                ForEach(this.sheets, (sheet: WorkbookSheet, i: number) => {
                  Button(maskedDisplay(sheet.name))
                    .height(34).constraintSize({ maxWidth: 192 }).fontSize(14)
                    .fontColor(this.sheetIndex === i ? Light.ACCENT : Light.TEXT_SECONDARY)
                    .backgroundColor(this.sheetIndex === i ? Light.PRESS_BG : Color.Transparent)
                    .accessibilitySelected(this.sheetIndex === i)
                    .onClick((): void => { if (i !== this.sheetIndex) { this.showSheet(i); } })
                }, (_sheet: WorkbookSheet, i: number): string => String(i))
              }
            }.scrollable(ScrollDirection.Horizontal).align(Alignment.Start).layoutWeight(1).scrollBar(BarState.Off)
            if (this.sheets[this.sheetIndex].skippedHidden) {
              Text($r('app.string.mobile_book_hidden_skipped'))
                .fontSize(12).fontColor(Light.TEXT_SECONDARY).maxLines(1)
            }
          }.width('100%')
        }
        if (this.workbook && !this.legacy && this.unsupportedCodes().length > 0) {
          Row({ space: 4 }) {
            Text($r('app.string.mobile_book_unsupported_prefix')).fontSize(12).fontColor(Light.WARNING)
            ForEach(this.unsupportedCodes(), (code: string) => {
              Text(this.unsupportedText(code)).fontSize(12).fontColor(Light.WARNING)
            }, (code: string): string => code)
          }.width('100%')
        }
        if (this.locating) {
          Row({ space: 6 }) {
            TextInput({ text: this.address, placeholder: $r('app.string.mobile_table_address') })
              .id('mobile-table-address').height(34).layoutWeight(1).fontSize(14)
              .backgroundColor(Light.PRESS_BG).fontColor(Light.TEXT).placeholderColor(Light.TEXT_SECONDARY)
              .maxLength(16).enterKeyType(EnterKeyType.Go)
              .onAppear((): void => {
                if (this.alive && this.locating) {
                  this.getUIContext().getFocusController().requestFocus('mobile-table-address');
                }
              })
              .onChange((value: string): void => { this.address = value; })
              .onSubmit((): void => { this.jumpToCell(); })
            Button($r('app.string.mobile_table_cancel')).height(34).fontSize(13)
              .backgroundColor(Color.Transparent).fontColor(Light.TEXT_SECONDARY)
              .onClick((): void => { this.locating = false; })
            Button($r('app.string.mobile_table_go')).height(34).fontSize(13).fontColor(Color.White)
              .backgroundColor(immersiveMaterialSupported() ? accentTint() : Light.ACCENT)
              .systemMaterial(actionButtonMaterial(accentTint()))
              .enabled(this.address.trim().length > 0).onClick((): void => { this.jumpToCell(); })
          }.width('100%').height(34)
        } else {
          Row() {
            Text($r('app.string.mobile_table_size', this.rowCount, this.columnCount))
              .fontSize(13).fontColor(Light.TEXT_SECONDARY)
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
            Button($r('app.string.mobile_table_locate')).height(32).fontSize(13)
              .fontColor(Light.ACCENT).padding({ left: 10, right: 10 }).backgroundColor(Color.Transparent)
              .onClick((): void => {
                this.address = '';
                this.locating = true;
              })
            if (this.workbook && this.sheets[this.sheetIndex].formatted) {
              Button(this.rawValues ? $r('app.string.mobile_book_formatted') : $r('app.string.mobile_book_raw'))
                .height(32).padding({ left: 9, right: 9 }).fontSize(13)
                .fontColor(Light.ACCENT).backgroundColor(Light.PRESS_BG)
                .onClick((): void => { this.rawValues = !this.rawValues; })
            }
            if (this.workbook && this.sheets[this.sheetIndex].missing > 0) {
              Text($r('app.string.mobile_book_missing', this.sheets[this.sheetIndex].missing))
                .fontSize(12).fontColor(Light.WARNING)
            }
            if (this.columnCount > 3) {
              this.Shift(-3)
              this.Shift(3)
            }
          }.width('100%').height(34)
        }
        Column() {
          Row() {
            Text('#').width(48).textAlign(TextAlign.Center).fontColor(Light.TEXT_SECONDARY).fontSize(12)
            this.Heading(0)
            if (this.columnCount > 1) { this.Heading(1) }
            if (this.columnCount > 2) { this.Heading(2) }
          }.height(31).width('100%').backgroundColor(Light.PRESS_BG)
          List({ scroller: this.list, initialIndex: this.initialRow }) {
            LazyForEach(this.source, (record: string[], index: number) => {
              ListItem() { this.TableRow(record, index) }
            }, (_record: string[], index: number): string => String(this.sheetIndex) + ':' + index)
          }.width('100%').layoutWeight(1).cachedCount(3)
          .onScrollIndex((first: number): void => { if (first >= 0) { this.topIndex = first; } })
          .divider({ strokeWidth: 0.5, color: Light.DIVIDER })
          .onAreaChange((previous: Area, current: Area): void => {
            if (this.alive && this.pendingInset > 0) {
              const inset = this.pendingInset;
              this.pendingInset = 0;
              applyAnchorInset(this.list, this.initialRow, inset);
            }
            if (this.alive && this.row >= 0 && Number(current.height) < Number(previous.height)) {
              this.list.scrollToIndex(this.row, false, ScrollAlign.AUTO);
            }
          })
        }.layoutWeight(1).width('100%').borderRadius(13).clip(true)
        MobileSheetActions({ actionHeight: this.detailHeight() }) {
          Row({ space: 6 }) {
            if (this.selected.length > 0) {
              Text($r('app.string.mobile_table_selected', this.selected.length))
                .layoutWeight(1).fontSize(13).fontColor(Light.ACCENT)
              Button($r('app.string.mobile_table_reset')).fontSize(13).fontColor(Light.TEXT_SECONDARY)
                .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.SURFACE_ALT)
                .systemMaterial(actionButtonMaterial(neutralTint())).onClick((): void => { this.selected = []; })
            } else if (this.row >= 0) {
              Text(tableColumn(this.column) + String(this.row + 1)).fontColor(Light.ACCENT).fontSize(13)
              Scroll() {
                Text(maskedDisplay(this.inspectCell()).slice(0, 32000)).width('100%').fontSize(14)
                  .fontColor(Light.TEXT).copyOption(CopyOptions.LocalDevice)
              }.layoutWeight(1).constraintSize({ maxHeight: this.detailHeight() })
              if (this.cellText().length > 32000) {
                Text('…').fontColor(Light.TEXT_SECONDARY)
              }
            } else {
              Text(this.legacy ? $r('app.string.mobile_xls_hint') : this.workbook ? $r('app.string.mobile_book_hint') : $r('app.string.mobile_table_hint')).fontSize(13).fontColor(Light.TEXT_SECONDARY)
            }
            if (this.selected.length || this.row >= 0) {
              Button($r('app.string.mobile_table_add')).height(36).fontSize(13).fontColor(Color.White)
                .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.ACCENT)
                .systemMaterial(actionButtonMaterial(accentTint()))
                .enabled(this.selected.length > 0 || !!this.cellText().trim())
                .onClick((): void => { this.add(); })
            }
          }.width('100%').constraintSize({ minHeight: 40 })
        }
      }
    }.width('100%').height('100%').justifyContent(FlexAlign.Center)
  }
}
