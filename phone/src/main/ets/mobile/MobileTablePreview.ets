import { taskpool } from '@kit.ArkTS';
import { actionButtonMaterial, immersiveMaterialSupported } from 'platform';
import { parseDelimited, tableColumn, tableSelection } from './MobileDelimited';
import { RowListDataSource } from './MobileModels';
import { maskedDisplay } from './MobileSecretDisplay';
import { Light, accentTint } from './MobileTheme';

@Component
export struct MobileTablePreview {
  @Prop tab: boolean = false;
  @Prop byteSize: number = 0;
  read: () => Promise<Uint8Array | undefined> = async (): Promise<Uint8Array | undefined> => undefined;
  insert: (text: string) => boolean = (_text: string): boolean => false;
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

  aboutToAppear(): void {
    this.alive = true;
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
      this.task = new taskpool.Task(parseDelimited, data, this.tab);
      const result = await taskpool.execute(this.task);
      if (!this.alive) { return; }
      if (typeof result === 'string') { this.phase = result; return; }
      if (!Array.isArray(result) || !result.length) { this.phase = 'failed'; return; }
      this.rows = result;
      let width = 0;
      for (const record of this.rows) { width = Math.max(width, record.length); }
      this.columnCount = width;
      this.source.setData(this.rows);
      this.phase = 'ready';
    } catch (_err) {
      if (this.alive) { this.phase = 'failed'; }
    } finally { this.task = undefined; }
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

  private cellText(): string {
    if (this.row < 0 || !this.rows[this.row]) { return ''; }
    return this.rows[this.row][this.column] ?? '';
  }

  private add(): void {
    if (!this.alive) { return; }
    const value = this.selected.length ? tableSelection(this.rows, this.selected) : this.cellText();
    if (!value.trim() || value.length > 32000) {
      this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_table_large') });
    } else if (!this.insert(value)) {
      this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_files_read_failed') });
    }
  }

  @Builder
  Cell(record: string[], index: number, offset: number) {
    Text(maskedDisplay(record[this.first + offset] ?? '').slice(0, 256))
      .layoutWeight(1).height(43).padding({ left: 6, right: 6 }).fontSize(13)
      .fontColor(Light.TEXT).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
      .wordBreak(WordBreak.BREAK_ALL)
      .backgroundColor(this.row === index && this.column === this.first + offset ? Light.PRESS_BG : Color.Transparent)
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
      this.first = Math.max(0, Math.min(this.columnCount - 3, this.first + delta));
      this.row = -1;
    })
  }

  build() {
    Column({ space: 6 }) {
      if (this.phase === 'loading') {
        LoadingProgress().width(32).height(32).color(Light.ACCENT)
      } else if (this.phase !== 'ready') {
        Text(this.phase === 'limit' ? $r('app.string.mobile_table_limit') : this.phase === 'encoding' ?
          $r('app.string.mobile_table_encoding') : $r('app.string.mobile_table_invalid'))
          .fontSize(14).fontColor(Light.TEXT_SECONDARY).textAlign(TextAlign.Center)
        Button($r('app.string.mobile_table_retry')).fontSize(14).fontColor(Light.ACCENT)
          .backgroundColor(Light.PRESS_BG).onClick((): void => { this.load(); })
      } else {
        Row() {
          Text($r('app.string.mobile_table_size', this.rows.length, this.columnCount))
            .fontSize(13).fontColor(Light.TEXT_SECONDARY)
          Blank()
          if (this.columnCount > 3) {
            this.Shift(-3)
            this.Shift(3)
          }
        }.width('100%').height(34)
        Column() {
          Row() {
            Text('#').width(48).textAlign(TextAlign.Center).fontColor(Light.TEXT_SECONDARY).fontSize(12)
            this.Heading(0)
            if (this.columnCount > 1) { this.Heading(1) }
            if (this.columnCount > 2) { this.Heading(2) }
          }.height(31).width('100%').backgroundColor(Light.PRESS_BG)
          List() {
            LazyForEach(this.source, (record: string[], index: number) => {
              ListItem() { this.TableRow(record, index) }
            }, (_record: string[], index: number): string => String(index))
          }.width('100%').layoutWeight(1).cachedCount(3)
          .divider({ strokeWidth: 0.5, color: Light.DIVIDER })
        }.layoutWeight(1).width('100%').borderRadius(13).clip(true)
        Row({ space: 6 }) {
          if (this.selected.length > 0) {
            Text($r('app.string.mobile_table_selected', this.selected.length))
              .layoutWeight(1).fontSize(13).fontColor(Light.ACCENT)
            Button($r('app.string.mobile_table_reset')).fontSize(13).fontColor(Light.TEXT_SECONDARY)
              .backgroundColor(Color.Transparent).onClick((): void => { this.selected = []; })
          } else if (this.row >= 0) {
            Text(tableColumn(this.column) + String(this.row + 1)).fontColor(Light.ACCENT).fontSize(13)
            Scroll() {
              Text(maskedDisplay(this.cellText()).slice(0, 32000)).width('100%').fontSize(14)
                .fontColor(Light.TEXT).copyOption(CopyOptions.LocalDevice)
            }.layoutWeight(1).constraintSize({ maxHeight: 75 })
            if (this.cellText().length > 32000) {
              Text('…').fontColor(Light.TEXT_SECONDARY)
            }
          } else {
            Text($r('app.string.mobile_table_hint')).fontSize(13).fontColor(Light.TEXT_SECONDARY)
          }
          if (this.selected.length || this.row >= 0) {
            Button($r('app.string.mobile_table_add')).height(36).fontSize(13).fontColor(Color.White)
              .backgroundColor(immersiveMaterialSupported() ? accentTint() : Light.ACCENT)
              .systemMaterial(actionButtonMaterial(accentTint()))
              .enabled(this.selected.length > 0 || !!this.cellText().trim())
              .onClick((): void => { this.add(); })
          }
        }.width('100%').constraintSize({ minHeight: 40 })
      }
    }.width('100%').height('100%').justifyContent(FlexAlign.Center)
  }
}
