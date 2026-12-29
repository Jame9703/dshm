import { actionButtonMaterial, immersiveMaterialSupported } from 'platform';
import { maskedDisplay, needsMask } from './MobileSecretDisplay';
import { getString } from 'connection';
import { Light, accentTint, neutralTint, neutralText } from './MobileTheme';
import { MobileSheetActions } from './MobileSheetActions';
import { documentWindow, isOfficePageOverflow, officeReference } from './MobileRevealModel';
import type { OfficeTarget, OfficePassage, OfficeWindow } from './MobileRevealModel';

export interface OfficeView {
  target: OfficeTarget;
  read: (anchor: string, page: number, query: string) => Promise<Object | undefined>;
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
  @State private page: number = 0;
  @State private pages: number = 0;
  @State private total: number = 0;
  @State private query: string = '';
  @State private input: string = '';
  @State private searching: boolean = false;
  @State private note: string = '';
  @State private returnQuery: string = '';
  private returnPage: number = 0;
  private returnAnchor: string = '';
  private version: string = '';
  private ticket: number = 0;
  private requestedAnchor: string = '';
  private requestedQuery: string = '';
  private requestedPage: number = 0;
  private focus: number = -1;
  private live: boolean = false;
  private scroller: Scroller = new Scroller();

  aboutToAppear(): void {
    this.live = true;
    const target = this.view.target;
    if (target.outline?.length) { this.showOutline(); }
    else { this.load(target.anchor, target.page ?? 0, target.query ?? ''); }
  }

  aboutToDisappear(): void {
    this.live = false;
    this.ticket++;
  }

  private fit(): void {
    if (this.pages > 1 && this.phase !== 'outline') { this.view.fit(0); return; }
    let height = (this.phase === 'outline' ? 194 : 260) + (this.note ? 10 + 21 * Math.min(3, Math.ceil(this.note.length / 20)) : 0);
    for (const row of this.rows) {
      height += 47 + 24 * Math.max(1, Math.ceil(row.value.length / 20), row.value.split('\n').length);
    }
    this.view.fit(height > 645 ? 0 : Math.max(330, height));
  }

  private showOutline(): void {
    if (!this.live || !this.view.current()) { return; }
    this.ticket++;
    this.rows = this.view.target.outline ?? [];
    this.selected = -1;
    this.query = '';
    this.returnQuery = '';
    this.note = '';
    this.searching = false;
    this.phase = 'outline';
    this.fit();
  }

  private async load(anchor: string, index: number, query: string): Promise<void> {
    const view = this.view;
    if (!this.live || !view.current() || this.phase === 'stale') { return; }
    this.phase = 'loading';
    this.searching = false;
    this.requestedAnchor = anchor;
    this.requestedQuery = query;
    this.requestedPage = index;
    const token = ++this.ticket;
    try {
      const raw = await view.read(anchor, index, query);
      if (!this.live || token !== this.ticket || this.view !== view || !view.current()) { return; }
      const page = documentWindow(raw, anchor, index);
      const overflow = !page && index > 0 && isOfficePageOverflow(raw, anchor, index);
      if (page || overflow) {
        const version = getString(raw, 'version') ?? '';
        if (this.version && this.version !== version) {
          this.rows = [];
          this.selected = -1;
          this.phase = 'stale';
          this.view.fit(310);
          return;
        }
        if (page) {
          this.present(page, query, anchor);
        } else {
          this.version = version;
          await this.load('', 0, query);
        }
        return;
      }
    } catch (_err) { /* Keep host paths and diagnostics out of the error hint. */ }
    if (this.live && token === this.ticket && view.current()) { this.phase = 'failed'; }
  }

  private present(page: OfficeWindow, query: string, anchor: string): void {
    this.version = page.version;
    this.page = page.page;
    this.pages = page.pages;
    this.total = page.total;
    this.query = query;
    this.input = needsMask(query) ? '' : query;
    this.focus = page.focus;
    this.selected = page.focus >= 0 ? page.focus : page.items.length === 1 ? 0 : -1;
    this.rows = page.items;
    this.note = anchor === this.view.target.anchor && !query && (anchor || this.page === 0) ? this.contextNote() : '';
    this.fit();
    this.phase = page.items.length ? 'ready' : 'empty';
  }

  private retry(): void {
    if (this.phase === 'stale') {
      this.version = '';
      this.returnQuery = '';
      this.phase = 'loading';
      this.load('', 0, '');
    } else if (this.phase === 'failed') {
      this.load(this.requestedAnchor, this.requestedPage, this.requestedQuery);
    }
  }

  private go(index: number): void {
    if (this.phase !== 'ready' || index < 0 || index >= this.pages) { return; }
    this.load('', index, this.query);
  }

  private search(value: string): void {
    if (!this.live || !this.view.current()) { return; }
    this.getUIContext().getFocusController().clearFocus();
    this.returnQuery = '';
    this.load('', 0, value.trim());
  }

  private context(): void {
    const row = this.rows[this.selected];
    if (this.phase !== 'ready' || !this.query || !row) { return; }
    this.returnQuery = this.query;
    this.returnPage = this.page;
    this.returnAnchor = row.id;
    this.load(row.id, 0, '');
  }

  private backToMatches(): void {
    if (!this.returnQuery || this.phase === 'stale') { return; }
    const query = this.returnQuery;
    this.returnQuery = '';
    this.load(this.returnAnchor, this.returnPage, query);
  }

  private quote(): void {
    const row = this.rows[this.selected];
    if (this.phase === 'ready' && row && row.value.trim() && this.live && this.view.current() &&
      !this.view.insert(officeReference(this.view.target.path, row))) {
      this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_reveal_busy') });
    }
  }

  private heading(item: OfficePassage): ResourceStr {
    if (this.phase === 'outline' && /^docx:p:\d+$/.test(item.id)) {
      return $r('app.string.mobile_reveal_para', String(Number(item.id.substring(7)) + 1));
    }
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
        if (this.phase === 'outline') {
          SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(13).fontColor([Light.TEXT_TERTIARY])
        } else if (this.selected === index) {
          SymbolGlyph($r('sys.symbol.checkmark')).fontSize(15).fontColor([Light.ACCENT])
        }
      }.width('100%')
      if (item.value.length) {
        Text(maskedDisplay(item.value)).fontSize(16).lineHeight(24).fontColor(Light.TEXT)
          .wordBreak(WordBreak.BREAK_WORD)
      }
    }
    .width('100%').alignItems(HorizontalAlign.Start).padding(12).borderRadius(15)
    .backgroundColor(this.selected === index ? Light.ACCENT_SOFT : Color.Transparent)
    .accessibilityGroup(true).accessibilitySelected(this.selected === index)
    .clickEffect(null)
    .onClick((): void => {
      if (this.rows[index]?.id !== item.id) { return; }
      if (this.phase === 'outline') { this.load(item.id, 0, ''); }
      else if (this.phase === 'ready') { this.selected = index; }
    })
  }

  @Builder
  PageButton(previous: boolean) {
    Button() {
      SymbolGlyph(previous ? $r('sys.symbol.chevron_left') : $r('sys.symbol.chevron_right'))
        .fontSize(15).fontColor([Light.TEXT])
    }
    .width(36).height(36).backgroundColor(Color.Transparent)
    .accessibilityText(previous ? $r('app.string.mobile_files_previous') : $r('app.string.mobile_files_next'))
    .enabled(previous ? this.page > 0 : this.page + 1 < this.pages)
    .onClick((): void => { this.go(this.page + (previous ? -1 : 1)); })
  }

  @Builder
  Toolbar() {
    Row({ space: 4 }) {
      if (this.searching) {
        TextInput({ text: this.input, placeholder: $r('app.string.mobile_find_file') })
          .maxLength(500).height(38).layoutWeight(1).fontSize(14).fontColor(Light.TEXT)
          .backgroundColor(Light.FIELD_BG).enterKeyType(EnterKeyType.Search).defaultFocus(true)
          .onChange((text: string): void => { this.input = text; })
          .onSubmit((): void => { this.search(this.input); })
        Button($r('app.string.mobile_office_search')).height(36).fontSize(14)
          .fontColor(Light.ACCENT).backgroundColor(Color.Transparent).padding(6)
          .onClick((): void => { this.search(this.input); })
        Button() {
          SymbolGlyph($r('sys.symbol.xmark')).fontSize(14).fontColor([Light.TEXT_SECONDARY])
        }.width(34).height(34).backgroundColor(Light.PRESS_BG)
        .accessibilityText($r('app.string.mobile_find_close'))
        .onClick((): void => {
          this.getUIContext().getFocusController().clearFocus();
          this.searching = false;
          this.input = needsMask(this.query) ? '' : this.query;
        })
      } else if (this.phase === 'outline') {
        Text($r('app.string.mobile_office_headings')).fontSize(15).fontWeight(500).fontColor(Light.TEXT)
        Blank()
        Button($r('app.string.mobile_office_all_text')).height(36).fontSize(14)
          .fontColor(Light.ACCENT).backgroundColor(Color.Transparent)
          .onClick((): void => { this.load('', 0, ''); })
      } else {
        if (this.returnQuery) {
          Button($r('app.string.mobile_office_back')).height(36).fontSize(14).padding(5)
            .fontColor(Light.ACCENT).backgroundColor(Color.Transparent)
            .onClick((): void => { this.backToMatches(); })
        } else if (this.query) {
          Text(maskedDisplay(this.query)).maxLines(1).fontSize(14).fontColor(Light.TEXT)
            .textOverflow({ overflow: TextOverflow.Ellipsis }).constraintSize({ maxWidth: '29%' })
          Button() {
            SymbolGlyph($r('sys.symbol.xmark')).fontSize(12).fontColor([Light.TEXT_SECONDARY])
          }.width(30).height(30).backgroundColor(Light.PRESS_BG)
          .accessibilityText($r('app.string.mobile_find_close'))
          .onClick((): void => { this.search(''); })
        } else if (this.view.target.outline?.length) {
          Button($r('app.string.mobile_office_see_outline')).height(36).fontSize(14).padding(5)
            .fontColor(Light.ACCENT).backgroundColor(Color.Transparent)
            .onClick((): void => { this.showOutline(); })
        }
        Blank()
        if (this.pages > 1) {
          this.PageButton(true)
          Text(String(this.page + 1) + ' / ' + String(this.pages)).fontSize(14).fontColor(Light.TEXT_SECONDARY)
          this.PageButton(false)
        } else {
          Text($r('app.string.mobile_office_total', this.total)).fontSize(13).fontColor(Light.TEXT_SECONDARY)
        }
        Button() {
          SymbolGlyph($r('sys.symbol.magnifyingglass')).fontSize(18).fontColor([Light.TEXT])
        }.width(36).height(36).backgroundColor(Color.Transparent)
        .accessibilityText($r('app.string.mobile_find_file'))
        .onClick((): void => { this.searching = true; })
      }
    }.width('100%').height(40).padding({ left: 6 })
  }

  build() {
    Column({ space: 8 }) {
      if (this.phase === 'ready' || this.phase === 'empty' || this.phase === 'outline') {
        this.Toolbar()
      }
      if (this.phase === 'loading') {
        LoadingProgress().width(32).height(32).color(Light.ACCENT)
      } else if (this.phase === 'ready' || this.phase === 'outline') {
        if (this.note) {
          Text(this.note)
            .fontSize(14).lineHeight(21).fontColor(Light.TEXT_SECONDARY).width('100%')
            .padding({ left: 12, right: 12 }).maxLines(3).textOverflow({ overflow: TextOverflow.Ellipsis })
        }
        List({ space: 3, scroller: this.scroller }) {
          ForEach(this.rows, (item: OfficePassage, index: number) => {
            ListItem() { this.Passage(item, index) }
          }, (item: OfficePassage): string => this.phase + ':' + item.id)
        }
        .width('100%').layoutWeight(1).scrollBar(BarState.Auto)
        .onAppear((): void => {
          this.scroller.scrollToIndex(Math.max(0, this.selected), false, this.selected > 0 ? ScrollAlign.CENTER : ScrollAlign.START);
        })
      } else {
        Text(this.phase === 'empty' ? (this.query ? $r('app.string.mobile_office_missing') :
          $r('app.string.mobile_office_no_text')) : this.phase === 'stale' ?
          $r('app.string.mobile_office_changed') : $r('app.string.mobile_reveal_failed'))
          .fontColor(Light.TEXT_SECONDARY).fontSize(15).textAlign(TextAlign.Center).layoutWeight(1)
      }
      if (this.phase === 'ready' || this.phase === 'failed' || this.phase === 'stale') {
        MobileSheetActions({ actionHeight: 46 }) {
          Row({ space: 10 }) {
            if (this.phase === 'ready' && this.query) {
              Button($r('app.string.mobile_office_context')).layoutWeight(1).height(46).fontSize(15)
                .fontColor(neutralText()).enabled(this.selected >= 0)
                .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.SURFACE_ALT)
                .systemMaterial(actionButtonMaterial(neutralTint()))
                .onClick((): void => { this.context(); })
            } else if (this.phase === 'failed' && (this.returnQuery || this.view.target.outline?.length)) {
              Button(this.returnQuery ? $r('app.string.mobile_office_back') : $r('app.string.mobile_office_see_outline'))
                .layoutWeight(1).height(46).fontSize(15).fontColor(neutralText())
                .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.SURFACE_ALT)
                .systemMaterial(actionButtonMaterial(neutralTint()))
                .onClick((): void => { if (this.returnQuery) { this.backToMatches(); } else { this.showOutline(); } })
            }
            Button(this.phase === 'ready' ? $r('app.string.mobile_reveal_quote') :
              this.phase === 'stale' ? $r('app.string.mobile_office_reload') : $r('app.string.mobile_table_retry'))
              .layoutWeight(1).height(46).fontSize(16).fontWeight(600).fontColor(Color.White)
              .enabled(this.phase !== 'ready' || !!this.rows[this.selected]?.value.trim())
              .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.ACCENT)
              .systemMaterial(actionButtonMaterial(accentTint()))
              .onClick((): void => {
                if (this.phase === 'ready') { this.quote(); } else { this.retry(); }
              })
          }.width('100%')
        }
      }
    }
    .layoutWeight(1).width('100%').justifyContent(FlexAlign.Center)
    .padding({ left: 16, right: 16, bottom: 15 })
  }
}
