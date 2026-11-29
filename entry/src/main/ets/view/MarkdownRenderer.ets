/**
 * Markdown 渲染（P2：会话正文的呈现）。
 *
 * 【为什么与模型分开】切块与行内标注是**纯字符串处理**（`appstate/model/Markdown`，
 * 由 `tools/check-layout-fixtures.mjs` 本机直接跑）；这里只管"画成什么样"——
 * 字号、行高、代码块底色、引用条的取色与间距。分开放的好处是：解析规则能被断言，
 * 而样式调整不会碰到规则。
 *
 * 【为什么每次文本变化都重解析】流式回复是**一次一次追加**的，没有"解析一次用到底"的时机；
 * 文本长度是消息级（几 KB），重解析代价远低于渲染本身。解析器本身对"半截标记"是安全的
 * （未闭合的围栏、未配对的 `*` 都原样保留），所以流式过程中界面不会闪。
 *
 * 【为什么用 `Text > Span` 而不是每段一个组件】行内强调必须**跟着文字流换行**
 * （`**很长的一段粗体**` 在窄栏里要正常折行）。ArkUI 里只有 `Text > Span` 能做到；
 * `Row` 拼小块会在每块之间断开，窄栏下会变成一列碎块。
 */

import { Border, Fs, Lh, MdBlock, MdBlockKind, MdSpan, Radius, SemanticColor, Sp, parseMarkdown, plainTextOf } from 'appstate';
import type { MdImage, MdTable, MdTableAlignment, MdTableCell } from 'appstate';
import lazy { SelectionContainer, SelectionContainerController, SelectionContainerEditMenuOptions,
  SelectionContainerOptions, SelectionContainerAttribute } from '@kit.ArkUI';
import { deviceInfo } from '@kit.BasicServicesKit';
import { copyText, openExternalUrl } from 'platform';
import { DesktopMarkdownImage } from '../desktop/DesktopMarkdownImage';
import type { DesktopHostActions } from '../desktop/DesktopHostActions';
import type { DesktopTypography } from '../desktop/DesktopTheme';
import { clearDesktopTranscriptTextSelection, desktopTranscriptQuoteMenu, desktopTranscriptQuoteMenuItems,
  isDesktopTranscriptQuoteMenuItem } from './DesktopTranscriptQuoteSelection';
import hilog from '@ohos.hilog';

const DOMAIN: number = 0xD5A2;
const TAG: string = 'dshm/markdown';
const TABLE_COLUMN_MIN: number = 100;
const TABLE_COLUMN_MAX: number = 320;
const TABLE_PAD_X: number = 16;
const TABLE_PAD_Y: number = 10;

interface MarkdownMediaRun {
  spans: MdSpan[];
  image?: MdImage;
  href: string;
}

@Component
export struct MarkdownRenderer {
  /**
   * 原始 Markdown 文本（由宿主给；变化即重解析）。
   *
   * 【为什么传原文而不是传解析结果】解析结果要经过宿主（`Index` 的投影/host 门面）才能进来，
   * 那会把"呈现细节"塞进状态层；传原文则宿主完全不必知道 Markdown 的存在。
   */
  @Prop @Watch('onTextChanged') text: string = '';
  /**
   * 次要语气（思考过程、过程说明用）：字号小一档、颜色降一级。
   *
   * 【为什么用入参而不是在调用点包一层样式】同一份 Markdown 在两处的差别只有"语气"，
   * 包一层等于把渲染逻辑抄两遍。
   */
  @Prop muted: boolean = false;
  @Prop typography: DesktopTypography | undefined = undefined;
  @Prop @Watch('onQuoteOwnerChanged') quoteOwner: string = '';
  @Prop quoteSourceKey: string = '';
  @Prop assetSessionId: string = '';
  @Prop assetDirectory: string = '';
  assetHost?: DesktopHostActions;
  onLink?: (href: string) => void;
  canQuote?: (sessionId: string) => boolean;
  onQuote?: (sessionId: string, excerpt: string) => boolean;

  @State blocks: MdBlock[] = [];
  @State private tableViewports: Map<string, number> = new Map();
  @State private crossBlockSelection: boolean = false;
  @State private unwrappedCode: Set<string> = new Set();
  @State private copiedCode: Set<string> = new Set();
  private readonly codeCopyTimers: Map<string, number> = new Map();
  private codeOwnerVersion: number = 0;
  private selectionController?: SelectionContainerController;
  private readonly quoteTextOptions: Map<string, TextOptions> = new Map();
  private readonly tablePreferred: Map<MdTable, number[]> = new Map();
  private measuredTableStyle: string = '';
  private mounted: boolean = false;

  aboutToAppear(): void {
    this.mounted = true;
    this.blocks = parseMarkdown(this.text);
    this.refreshQuoteSelection();
  }

  aboutToDisappear(): void {
    this.mounted = false;
    this.quoteTextOptions.clear();
    this.resetCodeFeedback();
  }

  private resetCodeFeedback(): void {
    this.codeOwnerVersion++;
    this.codeCopyTimers.forEach((timer: number): void => { clearTimeout(timer); });
    this.codeCopyTimers.clear();
    if (this.copiedCode.size > 0) { this.copiedCode = new Set<string>(); }
  }

  onTextChanged(): void {
    this.tablePreferred.clear();
    this.blocks = parseMarkdown(this.text);
    this.refreshQuoteSelection();
  }

  onQuoteOwnerChanged(): void {
    this.resetCodeFeedback();
    this.refreshQuoteSelection();
  }

  private refreshQuoteSelection(): void {
    if (!this.mounted) { return; }
    this.selectionController?.clearTextSelection();
    const eligible = deviceInfo.sdkApiVersion >= 26 && this.quoteOwner.length > 0 &&
      (this.blocks.length > 1 || this.hasBlock(this.blocks, (block: MdBlock): boolean => block.kind === MdBlockKind.TABLE)) &&
      !this.hasBlock(this.blocks, (block: MdBlock): boolean => block.kind === MdBlockKind.CODE && !block.closed);
    if (eligible && this.selectionController === undefined) {
      try {
        this.selectionController = new SelectionContainerController();
      } catch (_) {
        // The Text selection menu also works on devices without SelectionContainer.
      }
    }
    this.crossBlockSelection = eligible && this.selectionController !== undefined;
  }

  private hasBlock(blocks: MdBlock[], matches: (block: MdBlock) => boolean): boolean {
    return blocks.some((block: MdBlock): boolean =>
      matches(block) || (block.children !== undefined && this.hasBlock(block.children, matches)));
  }

  private selectionOptions(): SelectionContainerOptions | undefined {
    const controller = this.selectionController;
    return controller === undefined ? undefined : { controller: controller };
  }

  /** 标题字号（官方 Markdown 的层级感：标题比正文大，级别越高越大） */
  private headingSize(level: number): number {
    const delta = (this.typography?.textSize ?? Fs.BODY) - Fs.BODY;
    if (level <= 1) {
      return Fs.TITLE_L + delta;
    }
    if (level === 2) {
      return Fs.TITLE_M + delta;
    }
    return Fs.TITLE_S + delta;
  }

  private inlineSize(block: MdBlock): number {
    return block.kind === MdBlockKind.HEADING ? this.headingSize(block.level) : this.typography?.textSize ?? Fs.BODY;
  }

  /** 正文基色：次要语气降一级（与 `muted` 对应） */
  private bodyColor(): Resource {
    return this.muted ? SemanticColor.TEXT_SECONDARY : SemanticColor.TEXT_PRIMARY;
  }

  build() {
    Column({ space: Sp.S }) {
      if (this.crossBlockSelection) {
        SelectionContainer(this.selectionOptions()) {
          Column({ space: Sp.S }) {
            this.Blocks()
          }.width('100%').alignItems(HorizontalAlign.Start)
        }
        .key(this.quoteSourceKey + '-selection').width('100%').copyOption(CopyOptions.LocalDevice)
        .editMenuOptions(this.crossBlockQuoteMenu(this.quoteOwner))
      } else {
        this.Blocks()
      }
    }
    .key(this.quoteSourceKey)
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  private Blocks() {
    this.contentBlocks(this.blocks, '', false)
  }

  private blockPath(containerPath: string, index: number): string {
    return containerPath ? containerPath + '-' + index : String(index);
  }

  @Builder
  private contentBlocks(blocks: MdBlock[], containerPath: string, inQuote: boolean) {
    ForEach(blocks, (b: MdBlock, index: number) => {
      this.blockView(b, this.blockPath(containerPath, index), inQuote)
    }, (b: MdBlock, index: number) => index + ':' + b.kind + ':' +
      (b.kind === MdBlockKind.TABLE || b.children !== undefined || this.hasMarkdownImages(b.spans) ?
        b.text : String(b.text.length)))
  }

  @Builder
  blockView(b: MdBlock, index: string, inQuote: boolean) {
    if (b.kind === MdBlockKind.HEADING) {
      this.inlineOrMedia(b, FontWeight.Bold, index)
    } else if (b.kind === MdBlockKind.CODE) {
      this.codeBlock(b, index)
    } else if (b.kind === MdBlockKind.LIST_ITEM) {
      this.listRow(b, index, inQuote)
    } else if (b.kind === MdBlockKind.QUOTE) {
      this.quoteBlock(b, index)
    } else if (b.kind === MdBlockKind.TABLE && b.table !== undefined) {
      this.markdownTable(b.table, index, this.tableColumnWidths(b.table, index, inQuote))
    } else if (b.kind === MdBlockKind.RULE) {
      Divider().color(SemanticColor.DIVIDER).width('100%')
    } else {
      this.inlineOrMedia(b, FontWeight.Normal, index)
    }
  }

  /**
   * 一行行内文本（`Text > Span`）。
   *
   * 【`Span` 上只放"文字属性"】字号/字重/斜体/删除线/颜色都在 `Span` 上；
   * 段落级的行高与宽度在 `Text` 上。这样换行由文字流自己决定，不需要任何布局技巧。
   */
  @Builder
  inlineText(b: MdBlock, weight: FontWeight, index: string) {
    this.proseRun(b.spans, weight, this.inlineSize(b), index, TextAlign.Start)
  }

  private hasMarkdownImages(spans: MdSpan[]): boolean {
    return spans.some((span: MdSpan): boolean => span.image !== undefined);
  }

  private mediaRuns(spans: MdSpan[]): MarkdownMediaRun[] {
    const runs: MarkdownMediaRun[] = [];
    let text: MdSpan[] = [];
    for (const span of spans) {
      const image = span.image;
      if (image === undefined) { text.push(span); }
      else {
        if (text.length > 0) { runs.push({ spans: text, href: '' }); text = []; }
        runs.push({ image: image, spans: [], href: span.href });
      }
    }
    if (text.length > 0) { runs.push({ spans: text, href: '' }); }
    return runs;
  }

  @Builder
  private inlineOrMedia(block: MdBlock, weight: FontWeight, index: string) {
    if (this.hasMarkdownImages(block.spans)) {
      this.markdownMedia(block.spans, weight, this.inlineSize(block), index, TextAlign.Start)
    } else {
      this.inlineText(block, weight, index)
    }
  }

  @Builder
  private markdownMedia(spans: MdSpan[], weight: FontWeight, size: number, index: string, alignment: TextAlign) {
    Column({ space: Sp.XS }) {
      ForEach(this.mediaRuns(spans), (run: MarkdownMediaRun, item: number): void => {
        if (run.image !== undefined) {
          DesktopMarkdownImage({ image: run.image, href: run.href, nodeKey: 'desktopMarkdownImage-' + index + '-' + item,
            host: this.assetHost, sessionId: this.assetSessionId, directory: this.assetDirectory,
            onLink: (href: string): void => { this.openLink(href); } })
        } else {
          this.proseRun(run.spans, weight, size, index + '-text-' + item, alignment)
        }
      }, (run: MarkdownMediaRun, item: number): string => item + ':' +
        (run.image === undefined ? this.spansText(run.spans) : run.image.destination + ':' + run.image.alt + ':' + run.href))
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  @Builder
  private proseRun(spans: MdSpan[], weight: FontWeight, size: number, index: string, alignment: TextAlign) {
    Text(undefined, this.blockTextOptions(index)) {
      this.inlineSpans(spans, weight, size, false)
    }
    .fontSize(size)
    .lineHeight(this.typography === undefined ? size * Lh.BODY : size + 10)
    .width('100%')
    .textAlign(alignment)
    .copyOption(CopyOptions.LocalDevice)
    .editMenuOptions(this.textQuoteMenu((): string => this.spansText(spans), this.quoteOwner, index))
  }

  @Builder
  private inlineSpans(spans: MdSpan[], weight: FontWeight, size: number, tableCell: boolean) {
    ForEach(spans, (sp: MdSpan) => {
      Span(sp.text)
        .fontSize(sp.code ? (tableCell ? this.typography?.codeSize ?? 11 : this.typography === undefined ?
          size : this.typography.codeSize + 1) : size)
        .fontWeight(sp.bold ? FontWeight.Bold : weight)
        .fontStyle(sp.italic ? FontStyle.Italic : FontStyle.Normal)
        .fontColor(sp.code || sp.href.length > 0 ? SemanticColor.BRAND : this.bodyColor())
        .decoration({
          type: sp.strike ? TextDecorationType.LineThrough :
            (sp.href.length > 0 ? TextDecorationType.Underline : TextDecorationType.None),
          color: sp.href.length > 0 ? SemanticColor.BRAND : this.bodyColor()
        })
        .fontFamily(sp.code ? this.typography?.codeFamily ?? 'monospace' : this.typography?.textFamily ?? '')
        .onClick((): void => { if (sp.href.length > 0) { this.openLink(sp.href); } })
    })
  }

  private tableFontSize(): number {
    return this.typography?.textSize ?? Fs.BODY;
  }

  private preferredTableWidths(table: MdTable): number[] {
    const family = this.typography?.textFamily ?? '';
    const fontSize = this.tableFontSize();
    const style = family + ':' + fontSize;
    if (style !== this.measuredTableStyle) {
      this.measuredTableStyle = style;
      this.tablePreferred.clear();
    }
    const cached = this.tablePreferred.get(table);
    if (cached !== undefined) { return cached; }
    const ui = this.getUIContext();
    const measure = ui.getMeasureUtils();
    const widths: number[] = [];
    for (let col = 0; col < table.header.length; col++) {
      let longest = TABLE_COLUMN_MIN;
      for (let row = 0; row <= table.rows.length && longest < TABLE_COLUMN_MAX; row++) {
        const cell = row === 0 ? table.header[col] : table.rows[row - 1][col];
        const text = this.spansText(cell.spans);
        const pixels = measure.measureText({ textContent: text, fontSize: fontSize, fontFamily: family,
          fontWeight: row === 0 ? FontWeight.Medium : FontWeight.Normal });
        if (Number.isFinite(pixels)) {
          longest = Math.min(TABLE_COLUMN_MAX, Math.max(longest, Math.ceil(ui.px2vp(pixels)) + TABLE_PAD_X * 2));
        }
      }
      widths.push(longest);
    }
    this.tablePreferred.set(table, widths);
    return widths;
  }

  private tableColumnWidths(table: MdTable, index: string, inQuote: boolean): number[] {
    const widths = this.preferredTableWidths(table);
    const columns = widths.length;
    const viewport = this.tableViewports.get(index) ?? 0;
    const total = widths.reduce((sum: number, width: number): number => sum + width, 0);
    if ((columns >= 4 && !inQuote) || columns === 0 || viewport <= 0) { return widths; }
    if (viewport >= total) {
      return widths.map((width: number): number => width + (viewport - total) / columns);
    }
    const minimum = columns * TABLE_COLUMN_MIN;
    if (viewport <= minimum) { return widths.map((_width: number): number => TABLE_COLUMN_MIN); }
    const scale = (viewport - minimum) / (total - minimum);
    return widths.map((width: number): number => TABLE_COLUMN_MIN + (width - TABLE_COLUMN_MIN) * scale);
  }

  private tableAlignment(alignment: MdTableAlignment): TextAlign {
    if (alignment === 'center') { return TextAlign.Center; }
    if (alignment === 'right') { return TextAlign.End; }
    return TextAlign.Start;
  }

  @Builder
  private markdownTable(table: MdTable, index: string, widths: number[]) {
    Scroll() {
      Column() {
        this.markdownTableRow(table.header, table.alignments, widths, 'desktopMarkdownTableHeader-' + index, true)
        ForEach(table.rows, (row: MdTableCell[], rowIndex: number): void => {
          this.markdownTableRow(row, table.alignments, widths, 'desktopMarkdownTableCell-' + index + '-' + rowIndex, false)
        }, (row: MdTableCell[], rowIndex: number): string => rowIndex + ':' + widths.join('/') + ':' +
          row.map((cell: MdTableCell): string => cell.text).join('\u0001'))
      }.alignItems(HorizontalAlign.Start)
    }.width('100%').scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Auto).edgeEffect(EdgeEffect.None)
      .key('desktopMarkdownTable-' + index)
      .onAreaChange((_previous: Area, area: Area): void => {
        const width = Math.round(Number(area.width));
        if (width > 0 && width !== this.tableViewports.get(index)) {
          const next = new Map<string, number>(this.tableViewports);
          next.set(index, width);
          this.tableViewports = next;
        }
      })
  }

  @Builder
  private markdownTableRow(cells: MdTableCell[], alignments: MdTableAlignment[], widths: number[], prefix: string, header: boolean) {
    Row() {
      ForEach(cells, (cell: MdTableCell, col: number): void => {
        this.markdownTableCell(cell, alignments[col], widths[col], prefix + '-' + col, header,
          col === 0 ? 0 : TABLE_PAD_X, col === cells.length - 1 && !header ? 0 : TABLE_PAD_X)
      }, (cell: MdTableCell, col: number): string => col + ':' + widths[col] + ':' + alignments[col] + ':' + cell.text)
    }.alignItems(VerticalAlign.Center)
      .border({ width: { bottom: Border.HAIRLINE }, color: header ? SemanticColor.DIVIDER : $r('app.color.workspace_border') })
  }

  @Builder
  private markdownTableCell(cell: MdTableCell, alignment: MdTableAlignment, width: number, key: string, header: boolean,
    left: number, right: number) {
    if (this.hasMarkdownImages(cell.spans)) {
      Column() {
        this.markdownMedia(cell.spans, header ? FontWeight.Medium : FontWeight.Normal, this.tableFontSize(), key,
          this.tableAlignment(alignment))
      }.key(key).width(width).padding({ left: left, right: right, top: TABLE_PAD_Y, bottom: TABLE_PAD_Y })
    } else {
      Text(undefined, this.quoteOptions(key)) {
        this.inlineSpans(cell.spans, header ? FontWeight.Medium : FontWeight.Normal, this.tableFontSize(), true)
      }.key(key).width(width).constraintSize({ minHeight: this.tableFontSize() + TABLE_PAD_Y * 2 })
        .padding({ left: left, right: right, top: TABLE_PAD_Y, bottom: TABLE_PAD_Y })
        .textAlign(this.tableAlignment(alignment)).fontSize(this.tableFontSize())
        .lineHeight(this.tableFontSize() + 6).fontColor(this.bodyColor())
        .copyOption(cell.spans.length === 0 ? CopyOptions.None : CopyOptions.LocalDevice)
        .editMenuOptions(this.textQuoteMenu((): string => this.spansText(cell.spans), this.quoteOwner, key))
    }
  }

  /**
   * 围栏代码块。
   *
   * 【未闭合时给出光标（`closed === false`）】流式生成时围栏常常还没收尾。
   * 这里不改变样式（避免"闭合那一刻画面跳一下"），只在末尾加一个光标——
   * 与正文的流式光标是同一个约定。
   */
  @Builder
  codeBlock(b: MdBlock, index: string) {
    Column({ space: Sp.XS }) {
      if (b.text.length > 0) { this.codeToolbar(b, index) }
      if (this.unwrappedCode.has(index)) {
        Scroll() {
          this.codeText(b, index, false)
        }.key('desktopMarkdownCodeUnwrapped-' + index).width('100%')
          .scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Auto).align(Alignment.TopStart)
      } else {
        this.codeText(b, index, true)
      }
    }
    .key('desktopMarkdownCodeBlock-' + index).width('100%').alignItems(HorizontalAlign.Start)
    .padding(Sp.S)
    .borderRadius(Radius.S)
    .backgroundColor(SemanticColor.BG_SECONDARY)
    .borderWidth(Border.HAIRLINE)
    .borderColor(SemanticColor.DIVIDER)
  }

  private codeSource(block: MdBlock): string {
    return block.text.endsWith('\n') ? block.text.slice(0, -1) : block.text;
  }

  private toggleCodeWrap(index: string): void {
    const next = new Set<string>(this.unwrappedCode);
    if (next.has(index)) { next.delete(index); }
    else { next.add(index); }
    this.unwrappedCode = next;
  }

  private async copyCode(block: MdBlock, index: string): Promise<void> {
    const source = this.codeSource(block);
    const version = this.codeOwnerVersion;
    if (!source || this.copiedCode.has(index) || !(await copyText(source)) || !this.mounted ||
      version !== this.codeOwnerVersion) { return; }
    const copied = new Set<string>(this.copiedCode);
    copied.add(index);
    this.copiedCode = copied;
    const previous = this.codeCopyTimers.get(index);
    if (previous !== undefined) { clearTimeout(previous); }
    this.codeCopyTimers.set(index, setTimeout((): void => {
      this.codeCopyTimers.delete(index);
      const remaining = new Set<string>(this.copiedCode);
      remaining.delete(index);
      this.copiedCode = remaining;
    }, 1000));
  }

  private copyCodeLabel(index: string): Resource {
    return this.copiedCode.has(index) ? $r('app.string.desktop_markdown_code_copied') :
      $r('app.string.desktop_markdown_code_copy');
  }

  @Builder
  private codeToolbar(block: MdBlock, index: string) {
    Row({ space: 3 }) {
      Text(block.lang || $r('app.string.desktop_markdown_code_label'))
        .fontSize(Fs.CAPTION_XS).fontColor(SemanticColor.TEXT_TERTIARY).copyOption(CopyOptions.None)
        .layoutWeight(1).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
      Button({ type: ButtonType.Normal, buttonStyle: ButtonStyleMode.TEXTUAL }) {
        Image(this.unwrappedCode.has(index) ? $r('app.media.dsh_file_preview_wrap') :
          $r('app.media.dsh_file_preview_nowrap')).width(14).height(14).supportSvg2(true).accessibilityLevel('no')
      }.key('desktopMarkdownCodeWrap-' + index).width(28).height(28).padding(0).borderRadius(6)
        .accessibilityText($r('app.string.desktop_markdown_code_wrap')).accessibilitySelected(!this.unwrappedCode.has(index))
        .focusOnTouch(false).bindTips(this.unwrappedCode.has(index) ? $r('app.string.desktop_markdown_code_wrap') :
          $r('app.string.desktop_markdown_code_unwrap'), { appearingTime: 480, enableArrow: false })
        .onClick((): void => { this.toggleCodeWrap(index); })
      Button({ type: ButtonType.Normal, buttonStyle: ButtonStyleMode.TEXTUAL }) {
        Image(this.copiedCode.has(index) ? $r('app.media.dsh_dock_check') : $r('app.media.dsh_session_copy'))
          .width(14).height(14).supportSvg2(true).accessibilityLevel('no')
      }.key('desktopMarkdownCodeCopy-' + index).width(28).height(28).padding(0).borderRadius(6)
        .accessibilityText(this.copyCodeLabel(index)).focusOnTouch(false)
        .bindTips(this.copyCodeLabel(index), { appearingTime: 480, enableArrow: false })
        .onClick((): void => { this.copyCode(block, index); })
    }.width('100%')
  }

  @Builder
  private codeText(block: MdBlock, index: string, wrapped: boolean) {
    Text(block.closed ? this.codeSource(block) : this.codeSource(block) + ' ▌', this.blockTextOptions(index))
      .fontSize(this.typography?.codeSize ?? Fs.SECONDARY)
      .fontFamily(this.typography?.codeFamily ?? 'monospace')
      .fontColor(this.bodyColor()).width(wrapped ? '100%' : undefined)
      .textAlign(TextAlign.Start).copyOption(CopyOptions.LocalDevice)
      .editMenuOptions(this.quoteMenu(block, this.quoteOwner, index))
  }

  /** 列表项：标记 + 内容（标记固定宽度，多行内容左对齐成一列） */
  @Builder
  listRow(b: MdBlock, index: string, inQuote: boolean) {
    Row({ space: Sp.S }) {
      Text(b.marker)
        .fontSize(this.typography?.textSize ?? Fs.BODY)
        .fontFamily(this.typography?.textFamily ?? '')
        .fontColor(SemanticColor.BRAND)
        .textAlign(TextAlign.End)
        .width(Sp.XL)
        .copyOption(CopyOptions.None)
      Column({ space: Sp.S }) {
        if (b.children !== undefined) { this.contentBlocks(b.children, index, inQuote) }
        else { this.inlineOrMedia(b, FontWeight.Normal, index) }
      }
      .layoutWeight(1)
    }
    .key('desktopMarkdownList-' + index)
    .width('100%')
    .alignItems(VerticalAlign.Top)
  }

  /** 引用：左侧一条品牌色竖条 + 内容降一级语气 */
  @Builder
  quoteBlock(b: MdBlock, index: string) {
    if (b.children !== undefined) {
      Column({ space: Sp.S }) {
        this.contentBlocks(b.children, index, true)
      }.key('desktopMarkdownQuote-' + index).width('100%').alignItems(HorizontalAlign.Start)
        .padding({ left: Sp.S * 2 }).border({ width: { left: Border.HAIRLINE * 3 }, color: SemanticColor.BRAND })
    } else {
      Row({ space: Sp.S }) {
        Column()
          .width(Border.HAIRLINE * 3)
          .height('100%')
          .backgroundColor(SemanticColor.BRAND)
        Column() {
          if (this.hasMarkdownImages(b.spans)) {
            this.markdownMedia(b.spans, FontWeight.Normal, this.typography?.textSize ?? Fs.SECONDARY, index, TextAlign.Start)
          } else {
            Text(this.spansText(b.spans), this.blockTextOptions(index))
              .fontSize(this.typography?.textSize ?? Fs.SECONDARY)
              .fontFamily(this.typography?.textFamily ?? '')
              .fontColor(SemanticColor.TEXT_SECONDARY)
              .width('100%')
              .textAlign(TextAlign.Start)
              .copyOption(CopyOptions.LocalDevice)
              .editMenuOptions(this.quoteMenu(b, this.quoteOwner, index))
          }
        }
        .layoutWeight(1)
      }
      .key('desktopMarkdownQuote-' + index)
      .width('100%')
      .alignItems(VerticalAlign.Top)
      .padding({ left: Sp.S })
    }
  }

  /** 片段拼成纯文本（引用块按整段渲染：引用里再分行会显得碎） */
  private spansText(spans: MdSpan[]): string {
    let out: string = '';
    for (let i = 0; i < spans.length; i++) {
      out += spans[i].text;
    }
    return out;
  }

  private blockTextOptions(index: string): TextOptions | undefined {
    return this.quoteOptions(index);
  }

  private quoteOptions(key: string): TextOptions | undefined {
    if (this.crossBlockSelection || this.quoteSourceKey.length === 0) { return undefined; }
    const existing = this.quoteTextOptions.get(key);
    if (existing !== undefined) { return existing; }
    const options: TextOptions = { controller: new TextController() };
    this.quoteTextOptions.set(key, options);
    return options;
  }

  private quoteMenu(block: MdBlock, owner: string, index: string): EditMenuOptions {
    return this.textQuoteMenu((): string => block.kind === MdBlockKind.CODE ? this.codeSource(block) : this.spansText(block.spans),
      owner, index);
  }

  private textQuoteMenu(readText: () => string, owner: string, key: string): EditMenuOptions {
    const controller = this.quoteOptions(key)?.controller;
    return desktopTranscriptQuoteMenu(readText,
      (): boolean => this.mayQuote(owner),
      (excerpt: string): boolean => this.onQuote?.(owner, excerpt) ?? false,
      (): void => { if (controller !== undefined) { clearDesktopTranscriptTextSelection(controller); } });
  }

  private mayQuote(owner: string): boolean {
    return this.mounted && owner.length > 0 && owner === this.quoteOwner && this.onQuote !== undefined &&
      this.canQuote?.(owner) === true;
  }

  private crossBlockQuoteMenu(owner: string): SelectionContainerEditMenuOptions {
    return {
      onCreateMenu: (items: TextMenuItem[]): TextMenuItem[] =>
        desktopTranscriptQuoteMenuItems(items, this.crossBlockSelection && this.mayQuote(owner)),
      onMenuItemClick: (item: TextMenuItem, selected: string): boolean => {
        if (!isDesktopTranscriptQuoteMenuItem(item)) { return false; }
        const excerpt = selected.trim();
        if (this.crossBlockSelection && this.mayQuote(owner) && excerpt.length > 0 &&
          this.onQuote?.(owner, excerpt) === true) {
          this.selectionController?.clearTextSelection();
        }
        return true;
      }
    };
  }

  /**
   * 打开链接。
   *
   * 【为什么失败要说话】点链接的意图是"去看那个页面"；打不开却毫无反应，
   * 用户只会以为是应用卡了。这里用 hilog 留痕（端侧没有 toast 通道，见 `platform/notify` 的说明），
   * 不伪造成功。
   */
  private openLink(href: string): void {
    if (this.onLink !== undefined) {
      this.onLink(href);
      return;
    }
    openExternalUrl(href).then((ok: boolean) => {
      if (!ok) {
        hilog.warn(DOMAIN, TAG, 'open link failed');
      }
    }).catch((e: Object) => {
      hilog.warn(DOMAIN, TAG, 'open link threw: %{public}s', (e as Error).message);
    });
  }

  /** 无障碍/复制的降级文本（去掉标记，只留内容） */
  plainText(): string {
    return plainTextOf(this.blocks);
  }
}
