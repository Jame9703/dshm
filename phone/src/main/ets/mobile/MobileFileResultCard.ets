import { fileResultRows } from './MobileFileResult';
import type { MobileFileResult, MobileFileResultRow } from './MobileFileResult';
import type { MobileFileLink } from './MobileFileLink';
import { fileArtwork } from './MobileFileArtwork';
import { Light } from './MobileTheme';
import { WebUiGlyph, WebUiIcon } from './WebUiIcon';

const PAGE_ROWS: number = 32;

class ResultPage {
  rows: MobileFileResultRow[] = [];
  index: number = 0;
  pages: number = 1;
  digits: number = 3;
  hidden: number = 0;
  gap: number = -1;
}

/** Limit live ArkUI nodes, without changing the model's retained text or clipboard result. */
function resultPage(result: MobileFileResult, expanded: boolean, collapsed: number[], index: number): ResultPage {
  const visible = fileResultRows(result, expanded, collapsed);
  const page = new ResultPage();
  page.pages = Math.max(1, Math.ceil(visible.rows.length / PAGE_ROWS));
  page.index = Math.max(0, Math.min(index, page.pages - 1));
  page.gap = visible.gapIndex;
  page.hidden = visible.hidden;
  const start = page.index * PAGE_ROWS;
  page.rows = visible.rows.slice(start, start + PAGE_ROWS);
  // A page cut through a grep group needs its owning header, even for identical leaf names.
  const first = page.rows[0];
  if (start > 0 && first?.kind === 'match') {
    const owner = visible.rows.find((row: MobileFileResultRow): boolean =>
      row.kind === 'file' && row.group === first.group);
    if (owner) { page.rows.unshift(owner); }
  }
  for (const row of page.rows) {
    if (row.line > 0) { page.digits = Math.max(page.digits, String(row.line).length); }
  }
  return page;
}

@Component
export struct MobileFileResultCard {
  @Prop @Watch('reset') result: MobileFileResult;
  @Prop externalCopy: boolean = false;
  @Prop codeFamily: string = 'monospace';
  @Prop codeSize: number = 13;
  locate: (link: MobileFileLink) => void = (_link: MobileFileLink): void => {};
  copy: (text: string) => void = (_text: string): void => {};
  @State private page: ResultPage = new ResultPage();
  @State private expanded: boolean = false;
  @State private wrapped: boolean = false;
  private collapsed: number[] = [];
  private revision: number = 0;
  private mounted: boolean = false;

  aboutToAppear(): void {
    this.mounted = true;
    this.reset();
  }

  aboutToDisappear(): void {
    this.mounted = false;
  }

  private reset(): void {
    this.collapsed = [];
    this.wrapped = false;
    this.expanded = false;
    this.showPage(0);
  }

  private showPage(index: number): void {
    this.revision++;
    this.page = resultPage(this.result, this.expanded, this.collapsed, index);
  }

  private toggleFold(): void {
    this.expanded = !this.expanded;
    this.showPage(0);
  }

  private toggleWrap(): void {
    this.wrapped = !this.wrapped;
  }

  private rowAction(row: MobileFileResultRow): () => void {
    const revision = this.revision;
    return (): void => {
      if (!this.mounted || revision !== this.revision) { return; }
      if (row.kind === 'file') {
        const index = this.collapsed.indexOf(row.group);
        if (index >= 0) { this.collapsed.splice(index, 1); }
        else { this.collapsed.push(row.group); }
        this.showPage(this.page.index);
      } else if (row.target) {
        this.locate(row.target);
      }
    };
  }

  private copyAction(): () => void {
    // Folding or paging only changes the visible rows. The toolbar still owns the whole result.
    const result = this.result;
    return (): void => {
      if (this.mounted && result === this.result && this.result.copy.length > 0) { this.copy(this.result.copy); }
    };
  }

  private summary(): Resource {
    const shown = String(this.result.shown);
    const total = String(this.result.total);
    if (this.result.kind === 'grep') {
      const files = String(this.result.files);
      return this.result.truncated ? $r('app.string.mobile_result_matches_window', shown, total, files)
        : $r('app.string.mobile_result_matches', shown, files);
    }
    if (this.result.kind === 'glob') {
      return this.result.truncated ? $r('app.string.mobile_result_paths_window', shown, total)
        : $r('app.string.mobile_result_paths', shown);
    }
    return this.result.shown < this.result.total ? $r('app.string.mobile_result_lines_window', shown, total)
      : $r('app.string.mobile_result_lines', shown);
  }

  @Builder
  PathLabel(path: string) {
    Image(fileArtwork(path)).width(19).height(19).objectFit(ImageFit.Contain)
    Column({ space: 2 }) {
      Text(path.substring(path.lastIndexOf('/') + 1))
        .fontSize(13).fontWeight(FontWeight.Medium).fontColor(Light.TEXT)
        .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
      if (path.lastIndexOf('/') > 0) {
        Text(path.substring(0, path.lastIndexOf('/')))
          .fontSize(11).fontColor(Light.TEXT_SECONDARY).wordBreak(WordBreak.BREAK_ALL)
          .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
      }
    }.alignItems(HorizontalAlign.Start).layoutWeight(1)
  }

  @Builder
  Toolbar() {
    Row({ space: 4 }) {
      Text(this.summary()).fontSize(12).fontColor(Light.TEXT_SECONDARY).layoutWeight(1)
      if (this.result.shown > 0 && this.result.kind !== 'glob') {
        Button(this.wrapped ? $r('app.string.chat_code_scroll') : $r('app.string.chat_code_wrap'))
          .height(36).fontSize(12).padding({ left: 6, right: 6 }).focusOnTouch(false)
          .fontColor(this.wrapped ? Light.ACCENT : Light.TEXT_SECONDARY).backgroundColor(Color.Transparent)
          .onClick((): void => { this.toggleWrap(); })
      }
      if (!this.externalCopy && this.result.copy.length > 0) {
        Button({ type: ButtonType.Circle }) {
          WebUiIcon({ glyph: WebUiGlyph.COPY, iconSize: 16, color: Light.TEXT_SECONDARY })
        }
        .width(36).height(36).backgroundColor(Color.Transparent).focusOnTouch(false)
        .accessibilityText($r('app.string.mobile_result_copy'))
        .onClick(this.copyAction())
      }
    }.width('100%').constraintSize({ minHeight: 36 }).padding({ left: 12, right: 4 })
  }

  @Builder
  FileRow(row: MobileFileResultRow) {
    Row({ space: 8 }) {
      this.PathLabel(row.text)
      if (row.kind === 'file') {
        Text(String(row.count)).fontSize(12).fontColor(Light.TEXT_SECONDARY)
        SymbolGlyph(this.collapsed.includes(row.group) ? $r('sys.symbol.chevron_right') : $r('sys.symbol.chevron_down'))
          .fontSize(11).fontColor([Light.TEXT_SECONDARY])
      } else if (row.target) {
        SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(11).fontColor([Light.ACCENT])
      }
    }
    .width('100%').constraintSize({ minHeight: 42 }).padding({ left: 12, right: 12, top: 6, bottom: 6 })
    .backgroundColor(row.kind === 'file' ? Light.PRESS_BG : Color.Transparent)
    .accessibilityGroup(true)
    .accessibilityDescription(row.kind === 'file' ? (this.collapsed.includes(row.group)
      ? $r('app.string.mobile_result_show_group') : $r('app.string.mobile_result_hide_group'))
      : $r('app.string.mobile_files_locate'))
    .stateStyles({ pressed: { .backgroundColor(Light.ACCENT_SOFT) } })
    .onClick(this.rowAction(row))
  }

  @Builder
  CodeRow(row: MobileFileResultRow) {
    Row({ space: 10 }) {
      Text(String(row.line)).fontFamily(this.codeFamily).fontSize(this.codeSize)
        .lineHeight(this.codeSize * 1.55).textAlign(TextAlign.End)
        .width(Math.ceil(this.page.digits * this.codeSize * 0.72) + 4)
        .fontColor(row.target ? Light.ACCENT : Light.TEXT_TERTIARY)
      if (this.wrapped) {
        Text(row.text).fontFamily(this.codeFamily).fontSize(this.codeSize).lineHeight(this.codeSize * 1.55)
          .fontColor(Light.TEXT).wordBreak(WordBreak.BREAK_ALL).layoutWeight(1)
          .maxLines(12).textOverflow({ overflow: TextOverflow.Ellipsis })
      } else {
        Scroll() {
          Text(row.text).fontFamily(this.codeFamily).fontSize(this.codeSize).lineHeight(this.codeSize * 1.55)
            .fontColor(Light.TEXT).maxLines(1)
        }.scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off).align(Alignment.Start).layoutWeight(1)
      }
    }
    .width('100%').padding({ left: 8, right: 10, top: 4, bottom: 4 }).alignItems(VerticalAlign.Top)
    .accessibilityGroup(true).accessibilityDescription($r('app.string.mobile_files_locate'))
    .stateStyles({ pressed: { .backgroundColor(Light.ACCENT_SOFT) } })
    .onClick(this.rowAction(row))
  }

  @Builder
  FoldButton() {
    Button(this.expanded ? $r('app.string.mobile_result_collapse') :
      $r('app.string.mobile_result_expand', String(this.page.hidden)))
      .width('100%').height(36).borderRadius(0).fontColor(Light.ACCENT).fontSize(13)
      .backgroundColor(Light.ACCENT_SOFT).focusOnTouch(false)
      .onClick((): void => { this.toggleFold(); })
  }

  @Builder
  Pager() {
    Row() {
      Button($r('app.string.mobile_result_previous')).height(36).fontSize(13).fontColor(Light.ACCENT)
        .backgroundColor(Color.Transparent).enabled(this.page.index > 0)
        .onClick((): void => { this.showPage(this.page.index - 1); })
      Text(String(this.page.index + 1) + ' / ' + String(this.page.pages))
        .fontSize(12).fontColor(Light.TEXT_SECONDARY)
      Button($r('app.string.mobile_result_next')).height(36).fontSize(13).fontColor(Light.ACCENT)
        .backgroundColor(Color.Transparent).enabled(this.page.index + 1 < this.page.pages)
        .onClick((): void => { this.showPage(this.page.index + 1); })
    }.width('100%').justifyContent(FlexAlign.SpaceBetween)
  }

  build() {
    Column() {
      if (this.result.kind === 'read' && this.result.label) {
        Row({ space: 8 }) {
          this.PathLabel(this.result.label)
          if (this.result.lang) {
            Text(this.result.lang).fontSize(11).fontColor(Light.TEXT_SECONDARY)
              .maxLines(1).constraintSize({ maxWidth: '28%' }).textOverflow({ overflow: TextOverflow.Ellipsis })
          }
        }.width('100%').padding({ top: 10, left: 12, right: 12 })
      }
      this.Toolbar()
      if (this.result.shown === 0) {
        Text($r('app.string.mobile_result_empty')).fontSize(13).fontColor(Light.TEXT_SECONDARY)
          .padding({ top: 6, bottom: 10 })
      }
      ForEach(this.page.rows, (row: MobileFileResultRow, index: number) => {
        Column() {
          if (index === this.page.gap) {
            this.FoldButton()
          }
          if (row.kind === 'file' || row.kind === 'path') {
            this.FileRow(row)
          } else {
            this.CodeRow(row)
          }
        }.width('100%')
      }, (_row: MobileFileResultRow, index: number): string => String(this.revision) + ':' + String(index))
      if (this.page.pages > 1) {
        this.Pager()
      }
      if (this.expanded && this.page.hidden > 0) {
        this.FoldButton()
      }
    }
    .width('100%').padding({ bottom: 6 }).borderRadius(13).clip(true)
    .backgroundColor(Light.SURFACE_ALT).border({ width: 0.5, color: Light.TILE_BORDER })
  }
}
