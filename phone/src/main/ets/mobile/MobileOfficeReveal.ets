import { actionButtonMaterial, immersiveMaterialSupported } from 'platform';
import { maskedDisplay } from './MobileSecretDisplay';
import { Light, accentTint } from './MobileTheme';
import { MobileSheetActions } from './MobileSheetActions';
import { officePage, officeReference } from './MobileRevealModel';
import type { OfficeTarget, OfficePassage } from './MobileRevealModel';

export interface OfficeView {
  target: OfficeTarget;
  read: () => Promise<Object | undefined>;
  current: () => boolean;
  fit: (height: number) => void;
  insert: (text: string) => boolean;
}

@Component
export struct MobileOfficeReveal {
  view: OfficeView = {
    target: { path: '', anchor: '', quote: '', note: '' }, read: async (): Promise<Object | undefined> => undefined,
    fit: (_height: number): void => {}, current: (): boolean => false, insert: (_text: string): boolean => false
  };
  @State private phase: string = 'loading';
  @State private rows: OfficePassage[] = [];
  @State private selected: number = -1;
  private focus: number = -1;
  private live: boolean = false;
  private scroller: Scroller = new Scroller();

  aboutToAppear(): void {
    this.live = true;
    this.load();
  }

  aboutToDisappear(): void {
    this.live = false;
  }

  private async load(): Promise<void> {
    this.phase = 'loading';
    const view = this.view;
    try {
      const page = officePage(await view.read(), view.target.anchor);
      if (!this.live || this.view !== view || !view.current()) { return; }
      if (page) {
        this.focus = page.focus;
        this.rows = page.items;
        this.selected = page.focus >= 0 ? page.focus : 0;
        // Fit short previews without laying out every row. The list still scrolls at large font sizes.
        if (this.rows.length) {
          const note = this.contextNote();
          let height = 188 + (note ? 10 + 21 * Math.min(3, Math.ceil(note.length / 20)) : 0);
          for (const row of this.rows) {
            height += 47 + 24 * Math.max(1, Math.ceil(row.value.length / 20), row.value.split('\n').length);
          }
          view.fit(height > 645 ? 0 : Math.max(278, height));
        }
        this.phase = this.rows.length ? 'ready' : 'empty';
        return;
      }
    } catch (_err) { /* Keep host paths and diagnostics out of the error hint. */ }
    if (this.live && view.current()) { this.phase = 'failed'; }
  }

  private quote(): void {
    const row = this.rows[this.selected];
    if (row && this.live && this.view.current() && !this.view.insert(officeReference(this.view.target.path, row))) {
      this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_reveal_busy') });
    }
  }

  private heading(item: OfficePassage): ResourceStr {
    const paragraph = /^Paragraph (\d+)$/.exec(item.label);
    if (paragraph) { return $r('app.string.mobile_reveal_para', paragraph[1]); }
    const cell = /^Table (\d+) cell (\d+) paragraph (\d+)$/.exec(item.label);
    if (cell) { return $r('app.string.mobile_reveal_cell', cell[1], cell[2], cell[3]); }
    const slide = /^Slide (\d+) (shape|table) (\d+) paragraph (\d+)$/.exec(item.label);
    if (slide) {
      return slide[2] === 'shape' ? $r('app.string.mobile_reveal_shape', slide[1], slide[3], slide[4]) :
        $r('app.string.mobile_reveal_slide_cell', slide[1], slide[3], slide[4]);
    }
    return maskedDisplay(item.label || item.id);
  }

  private contextNote(): string {
    const quote = this.view.target.quote.trim();
    const note = this.view.target.note.trim();
    const excerpt = quote && !this.rows[this.focus]?.value.includes(quote) ? '“' + quote + '”' : '';
    return maskedDisplay(note && excerpt ? note + '\n' + excerpt : note || excerpt);
  }

  @Builder
  Passage(item: OfficePassage, index: number) {
    Column({ space: 5 }) {
      Row({ space: 8 }) {
        Text(this.heading(item)).fontSize(13).fontWeight(500)
          .fontColor(this.selected === index ? Light.ACCENT : Light.TEXT_SECONDARY)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
        if (this.selected === index) {
          SymbolGlyph($r('sys.symbol.checkmark')).fontSize(15).fontColor([Light.ACCENT])
        }
      }.width('100%')
      Text(maskedDisplay(item.value)).fontSize(16).lineHeight(24).fontColor(Light.TEXT)
        .wordBreak(WordBreak.BREAK_WORD)
    }
    .width('100%').alignItems(HorizontalAlign.Start).padding(12).borderRadius(15)
    .backgroundColor(this.selected === index ? Light.ACCENT_SOFT : Color.Transparent)
    .accessibilityGroup(true).accessibilitySelected(this.selected === index)
    .clickEffect(null)
    .onClick((): void => { this.selected = index; })
  }

  build() {
    Column({ space: 10 }) {
      if (this.phase === 'loading') {
        LoadingProgress().width(32).height(32).color(Light.ACCENT)
      } else if (this.phase === 'ready') {
        if (this.contextNote()) {
          Text(this.contextNote())
            .fontSize(14).lineHeight(21).fontColor(Light.TEXT_SECONDARY).width('100%')
            .padding({ left: 12, right: 12 }).maxLines(3).textOverflow({ overflow: TextOverflow.Ellipsis })
        }
        List({ space: 3, scroller: this.scroller }) {
          ForEach(this.rows, (item: OfficePassage, index: number) => {
            ListItem() { this.Passage(item, index) }
          }, (item: OfficePassage): string => item.id)
        }
        .width('100%').layoutWeight(1).scrollBar(BarState.Auto)
        .onAppear((): void => {
          if (this.selected > 0) { this.scroller.scrollToIndex(this.selected, false, ScrollAlign.CENTER); }
        })
      } else {
        Text(this.phase === 'empty' ? $r('app.string.mobile_office_no_text') : $r('app.string.mobile_reveal_failed'))
          .fontColor(Light.TEXT_SECONDARY).fontSize(15).textAlign(TextAlign.Center)
      }
      if (this.phase === 'ready' || this.phase === 'failed') {
        MobileSheetActions({ actionHeight: 46 }) {
          Button(this.phase === 'ready' ? $r('app.string.mobile_reveal_quote') : $r('app.string.mobile_table_retry'))
            .width('100%').height(46).fontSize(16).fontWeight(600).fontColor(Color.White)
            .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.ACCENT)
            .systemMaterial(actionButtonMaterial(accentTint()))
            .onClick((): void => {
              if (this.phase === 'ready') { this.quote(); }
              else if (this.phase === 'failed') { this.load(); }
            })
        }
      }
    }
    .layoutWeight(1).width('100%').justifyContent(FlexAlign.Center)
    .padding({ left: 16, right: 16, bottom: 15 })
  }
}
