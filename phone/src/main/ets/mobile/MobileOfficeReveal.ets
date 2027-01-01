import { actionButtonMaterial, immersiveMaterialSupported } from 'platform';
import { maskedDisplay, needsMask } from './MobileSecretDisplay';
import { getString } from 'connection';
import type { OfficeChange } from 'connection';
import { MobileOfficeDraft } from './MobileOfficeDraft';
import { Light, accentTint, neutralTint, neutralText } from './MobileTheme';
import { MobileSheetActions } from './MobileSheetActions';
import { documentWindow, isOfficePageOverflow, officeReference } from './MobileRevealModel';
import type { OfficeTarget, OfficePassage, OfficeWindow } from './MobileRevealModel';

@Extend(Button)
function officeActionStyle(primary: boolean) {
  .layoutWeight(1).height(46).fontSize(15).fontWeight(primary ? 600 : 500)
  .fontColor(primary ? Color.White : neutralText())
  .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : (primary ? Light.ACCENT : Light.SURFACE_ALT))
  .systemMaterial(actionButtonMaterial(primary ? accentTint() : neutralTint()))
}

export interface OfficeView {
  target: OfficeTarget;
  read: (anchor: string, page: number, query: string) => Promise<Object | undefined>;
  current: () => boolean;
  reloadPreview?: () => boolean;
  fit: (height: number) => void;
  insert: (text: string) => boolean;
  save: (version: string, changes: OfficeChange[]) => Promise<string>;
  protect: (dirty: boolean, saving: boolean) => void;
  locate: (path: string) => void;
}

@Component
export struct MobileOfficeReveal {
  view: OfficeView = {
    target: { path: '', anchor: '', quote: '', note: '' }, read: async (): Promise<Object | undefined> => undefined,
    save: async (): Promise<string> => '', protect: (): void => {}, locate: (): void => {},
    fit: (_height: number): void => {}, current: (): boolean => false, insert: (_text: string): boolean => false
  };
  @State private phase: string = 'loading';
  @State private editorText: string = '';
  @State private error: string = '';
  @State private editCount: number = 0;
  @State private uncertain: boolean = false;
  @State private savedPath: string = '';
  private draft?: MobileOfficeDraft;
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
  private editedLabels: Map<string, string> = new Map<string, string>();
  private scroller: Scroller = new Scroller();

  aboutToAppear(): void {
    this.live = true;
    const target = this.view.target;
    this.draft = new MobileOfficeDraft(target.path);
    if (target.outline?.length) { this.showOutline(); }
    else { this.load(target.anchor, target.page ?? 0, target.query ?? ''); }
  }

  aboutToDisappear(): void {
    this.live = false;
    this.ticket++;
    this.draft?.clear();
    this.editedLabels.clear();
    this.editorText = '';
  }

  private fit(): void {
    if (this.pages > 1 && this.phase !== 'outline') { this.view.fit(0); return; }
    let height = (this.phase === 'outline' ? 194 : 260) + (this.note ? 10 + 21 * Math.min(3, Math.ceil(this.note.length / 20)) : 0);
    for (const row of this.rows) {
      height += 47 + 24 * Math.max(1, Math.ceil(row.value.length / 20), row.value.split('\n').length);
    }
    if (this.editCount && this.phase === 'outline') { height += 66; }
    if (this.error || this.uncertain) { height += 48; }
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
    if (!this.live || !view.current() || this.phase === 'stale' || this.phase === 'editing' ||
      this.phase === 'saving' || this.phase === 'saved') { return; }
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
          this.stale();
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
      if (this.editCount) { return; }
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
    if (!this.editCount && this.phase === 'ready' && row && row.value.trim() && this.live && this.view.current() &&
      !this.view.insert(officeReference(this.view.target.path, row))) {
      this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_reveal_busy') });
    }
  }


  private editable(): boolean {
    const item = this.rows[this.selected];
    return this.phase === 'ready' && !!item && this.draft?.canEdit(item) === true;
  }

  private beginEdit(): void {
    const item = this.rows[this.selected];
    if (!this.live || this.uncertain || !this.view.current() || !this.editable() || !this.draft || !item) { return; }
    this.editorText = this.draft.value(item);
    this.error = '';
    this.searching = false;
    this.phase = 'editing';
    this.view.protect(true, false);
    this.view.fit(436);
  }

  private finishEdit(commit: boolean): void {
    const item = this.rows[this.selected];
    if (!this.live || !this.view.current() || this.phase !== 'editing' || !item || !this.draft) { return; }
    if (commit) {
      this.error = this.draft.set(item, this.editorText);
      if (this.error) { return; }
      if (this.draft.changed(item.id) && item.label) {
        this.editedLabels.set(item.id, item.label);
      } else {
        this.editedLabels.delete(item.id);
      }
      this.editCount = this.draft.count();
    }
    this.getUIContext().getFocusController().clearFocus();
    this.error = '';
    this.editorText = '';
    this.phase = 'ready';
    this.view.protect(this.editCount > 0, false);
    this.fit();
  }

  private async saveCopy(): Promise<void> {
    const view = this.view;
    if (!this.live || !view.current() || !this.draft || !this.version || !this.editCount || this.uncertain ||
      (this.phase !== 'ready' && this.phase !== 'empty' && this.phase !== 'outline' && this.phase !== 'failed')) { return; }
    const changes = this.draft.changes();
    if (changes.length !== this.editCount) { return; }
    const token = ++this.ticket;
    const version = this.version;
    const previous = this.phase;
    this.phase = 'saving';
    this.error = '';
    this.searching = false;
    this.getUIContext().getFocusController().clearFocus();
    view.protect(true, true);
    let saved = ':unknown';
    try {
      saved = await view.save(version, changes);
    } catch (_err) { /* 不自动重发。响应丢失时磁盘上可能已有副本。 */ }
    if (!this.live || this.view !== view || !view.current() || this.ticket !== token) { return; }
    view.protect(true, false);
    if (saved === ':stale') {
      this.stale();
    } else if (saved === ':unknown' || saved === '') {
      this.phase = previous;
      this.uncertain = saved === ':unknown';
      this.error = saved ? 'unknown' : 'failure';
      this.fit();
    } else {
      this.draft.clear();
      this.editedLabels.clear();
      this.editCount = 0;
      this.rows = [];
      this.selected = -1;
      this.savedPath = saved;
      this.phase = 'saved';
      view.protect(false, false);
      view.fit(308);
    }
  }

  private insertSavedPath(): void {
    if (!this.live || this.phase !== 'saved' || !this.savedPath || needsMask(this.savedPath) ||
      !this.view.current()) { return; }
    if (!this.view.insert(this.savedPath)) {
      this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_reveal_busy') });
    }
  }

  private stale(): void {
    this.rows = [];
    this.selected = -1;
    this.phase = 'stale';
    this.error = '';
    let height = 310;
    for (const change of this.draft?.changes() ?? []) {
      height += 47 + 24 * Math.max(1, Math.ceil(change.value.length / 20), change.value.split('\n').length);
      if (height > 645) { break; }
    }
    this.view.fit(height > 645 ? 0 : height);
  }

  private reload(): void {
    if (!this.live || !this.view.current() || this.phase !== 'stale') { return; }
    this.editedLabels.clear();
    this.draft?.clear();
    this.editCount = 0;
    this.view.protect(false, false);
    if (this.view.reloadPreview?.()) { return; }
    this.retry();
  }

  private requestReload(): void {
    if (!this.editCount) { this.reload(); return; }
    this.getUIContext().showAlertDialog({
      title: $r('app.string.mobile_copy_discard'),
      message: $r('app.string.mobile_copy_discard_text'),
      primaryButton: { value: $r('app.string.mobile_copy_cancel'), action: (): void => {} },
      secondaryButton: { value: $r('app.string.mobile_copy_discard_ok'), action: (): void => { this.reload(); } }
    });
  }

  private errorLabel(): Resource {
    if (this.error === 'formula') { return $r('app.string.mobile_copy_edit_formula'); }
    if (this.error === 'limit') { return $r('app.string.mobile_copy_edit_limit'); }
    if (this.error === 'failure') { return $r('app.string.mobile_copy_failure'); }
    if (this.error === 'unknown') { return $r('app.string.mobile_copy_unknown'); }
    return $r('app.string.mobile_copy_edit_invalid');
  }

  private localizedHeading(label: string): Resource | undefined {
    const paragraph = /^Paragraph (\d+)$/.exec(label);
    if (paragraph) { return $r('app.string.mobile_reveal_para', paragraph[1]); }
    const slideLabel = /^Slide (\d+)$/.exec(label);
    if (slideLabel) { return $r('app.string.mobile_office_slide', Number(slideLabel[1])); }
    const cell = /^Table (\d+) cell (\d+) paragraph (\d+)$/.exec(label);
    if (cell) { return $r('app.string.mobile_reveal_cell', cell[1], cell[2], cell[3]); }
    const slide = /^Slide (\d+) (shape|table) (\d+) paragraph (\d+)$/.exec(label);
    if (slide) {
      return slide[2] === 'shape' ? $r('app.string.mobile_reveal_shape', slide[1], slide[3], slide[4]) :
        $r('app.string.mobile_reveal_slide_cell', slide[1], slide[3], slide[4]);
    }
    return undefined;
  }

  private heading(item: OfficePassage): ResourceStr {
    if (this.phase === 'outline' && /^docx:p:\d+$/.test(item.id)) {
      return $r('app.string.mobile_reveal_para', String(Number(item.id.substring(7)) + 1));
    }
    if (this.phase === 'outline' && /^doc:p:\d+$/.test(item.id)) {
      return $r('app.string.mobile_reveal_para', String(Number(item.id.substring(6)) + 1));
    }
    if (this.phase === 'outline' && /^ppt:s:\d+$/.test(item.id)) {
      return $r('app.string.mobile_office_slide', Number(item.id.substring(6)));
    }
    const located = this.localizedHeading(item.label);
    if (located) { return located; }
    return maskedDisplay(item.label || item.id);
  }

  private changeHeading(change: OfficeChange, index: number): ResourceStr {
    const label = this.editedLabels.get(change.id);
    const located = label ? this.localizedHeading(label) : undefined;
    if (located) { return located; }
    const paragraph = /^docx:p:(\d+)$/.exec(change.id);
    if (paragraph) { return $r('app.string.mobile_reveal_para', String(Number(paragraph[1]) + 1)); }
    const cell = /^docx:t:(\d+):(\d+):(\d+)$/.exec(change.id);
    if (cell) {
      return $r('app.string.mobile_reveal_cell', String(Number(cell[1]) + 1),
        String(Number(cell[2]) + 1), String(Number(cell[3]) + 1));
    }
    return $r('app.string.mobile_changes_review_tool_hunk', index + 1);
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
        if (this.editCount && this.phase === 'ready' && this.draft?.changed(item.id)) {
          Text($r('app.string.mobile_copy_changed')).fontSize(12).fontWeight(500).fontColor(Light.ACCENT)
        }
        if (this.phase === 'outline') {
          SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(13).fontColor([Light.TEXT_TERTIARY])
        } else if (this.selected === index) {
          SymbolGlyph($r('sys.symbol.checkmark')).fontSize(15).fontColor([Light.ACCENT])
        }
      }.width('100%')
      if (item.value.length) {
        Text(this.editCount && this.phase === 'ready' && this.draft ? this.draft.value(item) : maskedDisplay(item.value))
          .fontSize(16).lineHeight(24).fontColor(Light.TEXT)
          .copyOption(this.phase === 'ready' && this.selected === index ? CopyOptions.LocalDevice : CopyOptions.None)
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

  @Builder
  EditPassage() {
    Row({ space: 8 }) {
      Text(this.heading(this.rows[this.selected])).fontSize(15).fontColor(Light.ACCENT)
        .fontWeight(500).layoutWeight(1).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
      if (this.editorText !== this.rows[this.selected].value) {
        Button($r('app.string.mobile_copy_revert')).fontSize(14).fontColor(Light.TEXT_SECONDARY)
          .backgroundColor(Color.Transparent).height(36).focusOnTouch(false)
          .onClick((): void => { this.editorText = this.rows[this.selected].value; this.error = ''; })
      }
    }.width('100%').height(36).padding({ left: 8 })
    TextArea({ text: this.editorText })
      .id('mobile-office-text').layoutWeight(1).width('100%').fontSize(16).lineHeight(24)
      .fontColor(Light.TEXT).backgroundColor(Light.FIELD_BG).borderRadius(16).padding(14)
      .caretColor(Light.ACCENT).defaultFocus(true)
      .onChange((value: string): void => { this.editorText = value; this.error = ''; })
    Text(this.error ? this.errorLabel() : $r('app.string.mobile_copy_hint'))
      .fontSize(12).lineHeight(17).fontColor(this.error ? Light.DANGER : Light.TEXT_SECONDARY)
      .width('100%').padding({ left: 6, right: 6 })
    MobileSheetActions({ actionHeight: 46 }) {
      Row({ space: 10 }) {
        Button($r('app.string.mobile_copy_cancel')).officeActionStyle(false)
          .onClick((): void => { this.finishEdit(false); })
        Button($r('app.string.mobile_copy_done')).officeActionStyle(true)
          .enabled(!!this.editorText.trim()).onClick((): void => { this.finishEdit(true); })
      }.width('100%')
    }
  }

  @Builder
  CopyResult() {
    Column({ space: 8 }) {
      SymbolGlyph($r('sys.symbol.checkmark_circle')).fontSize(28).fontColor([Light.SUCCESS])
      Text($r('app.string.mobile_copy_saved')).fontSize(17).fontWeight(600).fontColor(Light.TEXT)
      Text(maskedDisplay(this.savedPath.slice(this.savedPath.lastIndexOf('/') + 1)))
        .fontSize(14).fontColor(Light.TEXT_SECONDARY).textAlign(TextAlign.Center)
        .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
    }.width('100%').layoutWeight(1).justifyContent(FlexAlign.Center)
    MobileSheetActions({ actionHeight: 46 }) {
      Row({ space: 10 }) {
        if (!needsMask(this.savedPath)) {
          Button($r('app.string.mobile_copy_insert')).officeActionStyle(false)
            .onClick((): void => { this.insertSavedPath(); })
        }
        Button($r('app.string.mobile_copy_locate')).officeActionStyle(true).onClick((): void => {
          if (this.live && this.view.current() && this.phase === 'saved') { this.view.locate(this.savedPath); }
        })
      }.width('100%')
    }
  }

  @Builder
  ReaderActions() {
    MobileSheetActions({ actionHeight: 46 }) {
      Row({ space: 9 }) {
        if (this.phase === 'ready' && this.query) {
          Button($r('app.string.mobile_office_context')).officeActionStyle(false)
            .enabled(this.selected >= 0).onClick((): void => { this.context(); })
        } else if (this.phase === 'failed' && (this.returnQuery || this.view.target.outline?.length)) {
          Button(this.returnQuery ? $r('app.string.mobile_office_back') : $r('app.string.mobile_office_see_outline'))
            .officeActionStyle(false)
            .onClick((): void => { if (this.returnQuery) { this.backToMatches(); } else { this.showOutline(); } })
        }
        if (this.phase === 'ready' && !/\.(doc|ppt)$/i.test(this.view.target.path)) {
          // 直接绑定选区，避免传给 Builder 的值参数在底栏首次挂载后不再刷新。
          Button(this.selected >= 0 && !this.editable() ? $r('app.string.mobile_copy_readonly') :
            $r('app.string.mobile_copy_edit')).officeActionStyle(false)
            .enabled(this.editable() && !this.uncertain)
            .onClick((): void => { this.beginEdit(); })
        }
        if (this.phase === 'failed' || this.phase === 'stale') {
          Button(this.phase === 'stale' ? $r('app.string.mobile_office_reload') : $r('app.string.mobile_table_retry'))
            .officeActionStyle(!this.editCount || this.phase === 'stale')
            .onClick((): void => {
              if (this.phase === 'stale') { this.requestReload(); } else { this.retry(); }
            })
        }
        if (this.editCount && this.phase !== 'stale') {
          Button($r('app.string.mobile_copy_save', this.editCount)).officeActionStyle(true)
            .enabled(!this.uncertain).onClick((): void => { this.saveCopy(); })
        } else if (this.phase === 'ready') {
          Button($r('app.string.mobile_reveal_quote')).officeActionStyle(true)
            .enabled(!!this.rows[this.selected]?.value.trim()).onClick((): void => { this.quote(); })
        }
      }.width('100%')
    }
  }

  @Builder
  StaleContent() {
    Text(this.editCount ? $r('app.string.mobile_office_edit_conflict') : $r('app.string.mobile_office_changed'))
      .fontSize(14).fontColor(Light.TEXT_SECONDARY)
      .textAlign(TextAlign.Center).padding(8)
    if (this.editCount) {
      Scroll() {
        Column({ space: 14 }) {
          ForEach(this.draft?.changes() ?? [], (change: OfficeChange, index: number) => {
            Column({ space: 6 }) {
              Text(this.changeHeading(change, index)).fontSize(12).fontColor(Light.TEXT_SECONDARY)
              Text(maskedDisplay(change.value)).fontSize(16).fontColor(Light.TEXT).copyOption(CopyOptions.LocalDevice)
            }.width('100%').alignItems(HorizontalAlign.Start)
          }, (change: OfficeChange): string => change.id)
        }.padding(14).width('100%')
      }.width('100%').layoutWeight(1).align(Alignment.TopStart).scrollBar(BarState.Auto)
    }
  }

  build() {
    Column({ space: 8 }) {
      if (this.phase === 'ready' || this.phase === 'empty' || this.phase === 'outline') {
        this.Toolbar()
      }
      if (this.phase === 'editing') {
        this.EditPassage()
      } else if (this.phase === 'saving') {
        LoadingProgress().width(32).height(32).color(Light.ACCENT)
        Text($r('app.string.mobile_copy_saving')).fontSize(14).fontColor(Light.TEXT_SECONDARY)
      } else if (this.phase === 'saved') {
        this.CopyResult()
      } else if (this.phase === 'stale') {
        this.StaleContent()
      } else if (this.phase === 'loading') {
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
          $r('app.string.mobile_office_no_text')) : $r('app.string.mobile_reveal_failed'))
          .fontColor(Light.TEXT_SECONDARY).fontSize(15).textAlign(TextAlign.Center).layoutWeight(1)
      }
      if (this.phase !== 'editing' && this.phase !== 'saving' && this.phase !== 'loading' &&
        this.phase !== 'stale' && (this.error || this.uncertain)) {
        Text(this.uncertain ? $r('app.string.mobile_copy_unknown') : this.errorLabel())
          .fontSize(13).lineHeight(18).fontColor(Light.DANGER).width('100%').padding({ left: 8, right: 8 })
      }
      if (this.phase === 'ready' || this.phase === 'failed' || this.phase === 'stale' ||
        (this.editCount > 0 && (this.phase === 'empty' || this.phase === 'outline'))) {
        this.ReaderActions()
      }
    }
    .layoutWeight(1).width('100%').justifyContent(FlexAlign.Center)
    .padding({ left: 16, right: 16, bottom: 15 })
  }
}
