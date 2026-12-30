import { legacyWordBlocks } from './MobileLegacyWord';
import { legacySlideBlocks } from './MobileLegacySlides';
import { MobileSheetActions } from './MobileSheetActions';
import { taskpool } from '@kit.ArkTS';
import { actionButtonMaterial, immersiveMaterialSupported } from 'platform';
import { officeBlocks, blockText, selectedOfficeText } from './MobileOfficeText';
import type { OfficeBlock } from './MobileOfficeText';
import { RowListDataSource } from './MobileModels';
import { maskedDisplay } from './MobileSecretDisplay';
import { Light, accentTint, neutralTint } from './MobileTheme';

@Concurrent
async function loadOffice(bytes: Uint8Array, slides: boolean, legacy: boolean): Promise<OfficeBlock[] | string> {
  if (legacy) {
    try {
      const blocks: OfficeBlock[] = slides ? legacySlideBlocks(bytes) : legacyWordBlocks(bytes);
      return blocks.length > 0 ? blocks : 'empty';
    } catch (err) {
      return err instanceof Error && err.message === 'limit' ? 'limit' : 'failed';
    }
  }
  return await officeBlocks(bytes, slides);
}

@Component
export struct MobileOfficePreview {
  @Prop slides: boolean = false;
  @Prop legacy: boolean = false;
  @Prop byteSize: number = 0;
  read: () => Promise<Uint8Array | undefined> = async (): Promise<Uint8Array | undefined> => undefined;
  insert: (text: string) => boolean = (_text: string): boolean => false;
  @State private phase: string = 'loading';
  @State private selected: number[] = [];
  private blocks: OfficeBlock[] = [];
  private hasText: boolean = false;
  private source: RowListDataSource<OfficeBlock> = new RowListDataSource<OfficeBlock>();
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
      if (!data || data.length !== this.byteSize || data.length > 16777216) { this.phase = 'failed'; return; }
      this.task = new taskpool.Task(loadOffice, data, this.slides, this.legacy);
      const result = await taskpool.execute(this.task);
      if (!this.alive) { return; }
      if (typeof result === 'string') { this.phase = result; return; }
      if (!Array.isArray(result) || !result.length) { this.phase = 'failed'; return; }
      this.blocks = result;
      this.hasText = this.blocks.some((block: OfficeBlock): boolean => !!blockText(block));
      this.source.setData(this.blocks);
      this.phase = 'ready';
    } catch (_err) {
      if (this.alive) { this.phase = 'failed'; }
    } finally { this.task = undefined; }
  }

  private toggle(index: number): void {
    if (!this.alive || !this.blocks[index] || !blockText(this.blocks[index])) { return; }
    if (this.selected.includes(index)) {
      this.selected = this.selected.filter((id: number): boolean => id !== index);
    } else {
      this.selected = this.selected.concat([index]);
    }
  }

  private add(): void {
    if (!this.alive || this.phase !== 'ready') { return; }
    const ids = this.selected.length ? this.selected : this.blocks.map((_b: OfficeBlock, i: number): number => i)
      .filter((id: number): boolean => blockText(this.blocks[id]).length > 0);
    const text = selectedOfficeText(this.blocks, ids);
    if (!text) {
      this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_office_large') });
    } else if (!this.insert(text)) {
      this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_files_read_failed') });
    }
  }

  @Builder
  Block(block: OfficeBlock, index: number) {
    Row({ space: 8 }) {
      Column({ space: 5 }) {
        if (this.slides) {
          Text($r('app.string.mobile_office_slide', block.number)).fontSize(12).fontColor(Light.ACCENT)
        }
        if (block.title.length > 0) {
          Text(maskedDisplay(block.title)).fontSize(18).fontWeight(600).lineHeight(25).fontColor(Light.TEXT)
        }
        if (block.columns !== undefined) {
          Row({ space: 8 }) {
            ForEach(block.columns, (value: string) => {
              Text(maskedDisplay(value)).layoutWeight(1).fontSize(14).lineHeight(21)
                .fontColor(Light.TEXT).wordBreak(WordBreak.BREAK_ALL)
            }, (_value: string, i: number): string => String(i))
          }.width('100%')
        } else if (block.text.length > 0) {
          Text(maskedDisplay(block.text)).fontSize(block.kind === 'row' ? 14 : 15)
            .fontColor(Light.TEXT).lineHeight(22).wordBreak(WordBreak.BREAK_WORD)
        } else if (!block.title) {
          Text($r('app.string.mobile_office_no_text')).fontSize(13).fontColor(Light.TEXT_SECONDARY)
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
        List({ space: 4 }) {
          LazyForEach(this.source, (block: OfficeBlock, index: number) => {
            ListItem() { this.Block(block, index) }
          }, (_block: OfficeBlock, index: number): string => String(index))
        }.width('100%').layoutWeight(1).cachedCount(3).scrollBar(BarState.Auto)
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
            Button(this.selected.length ? $r('app.string.mobile_table_add') : $r('app.string.mobile_office_all'))
              .height(36).fontSize(13).fontColor(Color.White)
              .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.ACCENT)
              .systemMaterial(actionButtonMaterial(accentTint()))
              .enabled(this.hasText)
              .onClick((): void => { this.add(); })
          }.width('100%').height(40)
        }
      }
    }.height('100%').width('100%').justifyContent(FlexAlign.Center)
  }
}
