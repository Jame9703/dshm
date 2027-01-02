/**
 * 手机原生壳 · 会话正文 Markdown 渲染。
 *
 * 解析复用共享模型 `appstate/model/Markdown`（与 entry 的 MarkdownRenderer 同一套规则：
 * 标题 / 列表 / 围栏代码 / 引用 / 行内代码、强调、删除线、链接），本文件只负责按手机
 * 原生壳的明暗色板把它画出来。ArkUI 的行内富文本只有 `Text > Span`，因此强调跟着
 * 文字流换行，不需要额外布局技巧。
 */

import { inlineVisibleOffset } from './MobileInlineOffset';
import { MobileLongCodeText, codeColor, textHitTop } from './MobileLongCodeText';
import { codeHint, codeRuns } from './MobileCodeSyntax';
import type { CodeRun } from './MobileCodeSyntax';
import { isNativeDark } from './MobileTheme';
import { MobileReplyPicture } from './MobileReplyPicture';
import type { PictureLoad } from './MobileReplyPicture';
import { splitMarkdownPictures } from './MobileMarkdownImage';
import type { MarkdownPicture } from './MobileMarkdownImage';
import { parseFrontmatterFields, splitFrontmatter } from './MobileFrontmatter';
import type { FrontmatterField } from './MobileFrontmatter';
import { renderMobileFootnotes } from './MobileMarkdownFootnotes';
import { MobileFormula } from './MobileFormula';
import { settledMath } from './MobileMarkdownMath';
import type { DisplayFormula } from './MobileMarkdownMath';
import { liveMarkdownTable, parseMarkdownTable, splitTableParagraph, tableHitAt } from './MobileMarkdownTable';
import type { LiveMarkdownTable, MarkdownTable, TableHit } from './MobileMarkdownTable';
import { MdBlock, MdBlockKind, MdSpan, parseInline, parseMarkdown } from 'appstate';
import { maskedDisplay } from './MobileSecretDisplay';
import { copyText, dialogMaterial, isOpenableUrl, openExternalUrl } from 'platform';
import { FrameCallback, SelectionContainer, SelectionContainerController, SelectionContainerTextJoinStyle, UIContext } from '@kit.ArkUI';
import type { SelectionContainerAttribute, SelectionContainerEditMenuOptions } from '@kit.ArkUI';
import { deviceInfo } from '@kit.BasicServicesKit';
import { WebUiGlyph, WebUiIcon } from './WebUiIcon';
import { repairMobileLinkTargets, resolveMobileFileLink } from './MobileFileLink';
import type { MobileFileLink } from './MobileFileLink';

// 非回答视图仍使用完整的系统菜单，不为每段文字创建引用回调。
const SYSTEM_TEXT_MENU: EditMenuOptions = {
  onCreateMenu: (items: TextMenuItem[]): TextMenuItem[] => items,
  onMenuItemClick: (_item: TextMenuItem, _range: TextRange): boolean => false
};

/** TextRange 落在实际绘制的 Text / Span 文本上，不包含 Markdown 标记和链接地址。 */
function selectedBlockText(block: MdBlock, range: TextRange): string {
  const first: number = range.start ?? -1;
  const last: number = range.end ?? -1;
  const start: number = Math.min(first, last);
  const end: number = Math.max(first, last);
  if (start < 0 || start === end || !Number.isSafeInteger(start) || !Number.isSafeInteger(end)) {
    return '';
  }
  let selected: string = '';
  if (block.kind === MdBlockKind.CODE) {
    // 未闭合围栏后缀的空格与光标只用于展示。
    if (end > block.text.length + (block.closed ? 0 : 2)) { return ''; }
    selected = block.text.substring(start, end);
  } else {
    let offset: number = 0;
    for (const span of block.spans) {
      const limit: number = offset + span.text.length;
      if (limit > start) {
        selected += span.text.substring(Math.max(0, start - offset), Math.min(span.text.length, end - offset));
      }
      offset = limit;
      if (offset >= end) { break; }
    }
    if (offset < end) { return ''; }
  }
  if (!selected.trim() || /^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/.test(selected)) { return ''; }
  return selected;
}


/** 常见私有凭据的链接参数名；展示前统一遮蔽，避免把 token、签名等明文放进弹窗。 */
const LINK_SECRET_PARAM: RegExp = /^(?:access[_-]?token|refresh[_-]?token|id[_-]?token|token|auth(?:orization)?|api[_-]?key|apikey|key|secret|client[_-]?secret|password|passwd|pwd|sig(?:nature)?|credential|x-amz-credential|x-amz-signature|x-goog-signature|session(?:id)?|cookie|jwt|bearer|ticket|code)$/i;

function maskLinkParam(part: string): string {
  const eq: number = part.indexOf('=');
  if (eq <= 0) {
    return part;
  }
  const key: string = part.substring(0, eq);
  try {
    if (!LINK_SECRET_PARAM.test(decodeURIComponent(key).trim())) { return part; }
  } catch (_err) {
    // Do not display a value when its parameter name cannot be decoded.
  }
  return key + '=***';
}

function maskLinkParams(source: string): string {
  return source.split('&').map((part: string): string => maskLinkParam(part)).join('&');
}

/** 把 http(s) 链接转为可展示地址：保留主机与路径，遮蔽 userinfo 及敏感查询/片段参数。 */
function linkDisplayText(href: string): string {
  const raw: string = href.trim();
  const schemeEnd: number = raw.indexOf('://');
  if (schemeEnd < 0) {
    return raw;
  }
  const scheme: string = raw.substring(0, schemeEnd + 3);
  const after: string = raw.substring(schemeEnd + 3);
  let cut: number = after.length;
  const marks: string[] = ['/', '?', '#'];
  for (const mark of marks) {
    const at: number = after.indexOf(mark);
    if (at >= 0 && at < cut) {
      cut = at;
    }
  }
  let authority: string = after.substring(0, cut);
  const userAt: number = authority.lastIndexOf('@');
  if (userAt >= 0) {
    authority = '***@' + authority.substring(userAt + 1);
  }
  let rest: string = after.substring(cut);
  let fragment: string = '';
  const hashAt: number = rest.indexOf('#');
  if (hashAt >= 0) {
    fragment = rest.substring(hashAt + 1);
    rest = rest.substring(0, hashAt);
  }
  let query: string = '';
  const queryAt: number = rest.indexOf('?');
  if (queryAt >= 0) {
    query = rest.substring(queryAt + 1);
    rest = rest.substring(0, queryAt);
  }
  let out: string = scheme + authority + rest;
  if (query.length > 0) {
    out += '?' + maskLinkParams(query);
  }
  if (fragment.length > 0) {
    const fragmentQuery: number = fragment.indexOf('?');
    if (fragmentQuery >= 0) {
      out += '#' + fragment.substring(0, fragmentQuery + 1) + maskLinkParams(fragment.substring(fragmentQuery + 1));
    } else {
      out += '#' + maskLinkParams(fragment);
    }
  }
  return maskedDisplay(out);
}

export function copyMobileText(ui: UIContext, value: string): void {
  if (!value) { return; }
  copyText(value).then((ok: boolean): void => {
    ui.getPromptAction().showToast({ message: ok ? $r('app.string.chat_copy_ok') : $r('app.string.chat_copy_error') });
  }).catch((_err: Object) => {});
}

interface MergedSpan {
  text: string;
  headingLevel: number;
  bold: boolean;
  italic: boolean;
  code: boolean;
  strike: boolean;
  href: string;
  marker: boolean;
  separator: boolean;
}

/** 合并组选区跳过列表符号；跨块时用换行衔接，代理对不完整时不回填。 */
function mergedSelectedText(spans: MergedSpan[], range: TextRange): string {
  const first: number = range.start ?? -1;
  const last: number = range.end ?? -1;
  const start: number = Math.min(first, last);
  const end: number = Math.max(first, last);
  if (start < 0 || start === end || !Number.isSafeInteger(start) || !Number.isSafeInteger(end)) {
    return '';
  }
  let selected: string = '';
  let offset: number = 0;
  let pendingBreak: boolean = false;
  for (const span of spans) {
    const length: number = span.text.length;
    const limit: number = offset + length;
    if (limit > start && offset < end) {
      if (span.separator) {
        if (selected.length > 0) {
          pendingBreak = true;
        }
      } else if (!span.marker) {
        const from: number = Math.max(0, start - offset);
        const to: number = Math.min(length, end - offset);
        if (to > from) {
          if (pendingBreak && selected.length > 0) {
            selected += '\n';
          }
          pendingBreak = false;
          selected += span.text.substring(from, to);
        }
      }
    }
    offset = limit;
    if (offset >= end) {
      break;
    }
  }
  if (!selected.trim() || /^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/.test(selected)) {
    return '';
  }
  return selected;
}

const STREAM_FADE_DURATION_MS: number = 150;
const STREAM_FADE_START_ALPHA: string = '#66';

/** 流式新增片段先用同色低透明度显示，随后由原生属性动画过渡到最终颜色。 */
function streamFadeStartColor(color: string): string {
  let hex: string = color.startsWith('#') ? color.substring(1) : color;
  if (hex.length === 8) {
    hex = hex.substring(2);
  }
  if (hex.length !== 6 || !/^[0-9a-fA-F]{6}$/.test(hex)) {
    return color;
  }
  return STREAM_FADE_START_ALPHA + hex;
}

function fadeSpan(text: string): MdSpan {
  const out: MdSpan = {
    text: text, bold: false, italic: false, code: false, strike: false, href: ''
  };
  return out;
}

function fadeSpanCopy(source: MdSpan, text: string): MdSpan {
  const out: MdSpan = {
    text: text, bold: source.bold, italic: source.italic, code: source.code,
    strike: source.strike, href: source.href
  };
  return out;
}

class FadeRun {
  span: MdSpan;
  faded: boolean;

  constructor(span: MdSpan, faded: boolean) {
    this.span = span;
    this.faded = faded;
  }
}

class FadeSpanSplit {
  runs: FadeRun[] = [];
}

function splitFadeSpans(spans: MdSpan[], split: number, suffixText: string): FadeSpanSplit {
  const result: FadeSpanSplit = new FadeSpanSplit();
  let offset: number = 0;
  for (const sp of spans) {
    const length: number = sp.text.length;
    const end: number = offset + length;
    if (split <= offset) {
      result.runs.push(new FadeRun(sp, true));
    } else if (split >= end) {
      result.runs.push(new FadeRun(sp, false));
    } else {
      const cut: number = split - offset;
      if (cut > 0) {
        result.runs.push(new FadeRun(fadeSpanCopy(sp, sp.text.substring(0, cut)), false));
      }
      if (cut < length) {
        result.runs.push(new FadeRun(fadeSpanCopy(sp, sp.text.substring(cut)), true));
      }
    }
    offset = end;
  }
  if (suffixText.length > 0) {
    result.runs.push(new FadeRun(fadeSpan(suffixText), false));
  }
  return result;
}

class StreamFadeFrame extends FrameCallback {
  private readonly run: () => void;

  constructor(run: () => void) {
    super();
    this.run = run;
  }

  onFrame(_frameTimeInNano: number): void {
    this.run();
  }
}

/**
 * 仅承载当前块末尾新增片段的原生颜色渐显。
 * 前缀与尾部仍排在同一 Text 的 Span 流中，字号、行高、字体、换行和复制选区与原先一致；
 * 只有尾部 Span 的 fontColor 绑定小型 @State，在 onAppear 的下一帧用 animateTo 过渡；
 * 不使用组件级透明度或位移，动画只改颜色，不改变文本高度，也不触发整页重排。
 */
@Component
struct StreamFadeText {
  @Prop spans: MdSpan[] = [];
  @Prop split: number = 0;
  @Prop suffixText: string = '';
  @Prop textSize: number = 15;
  @Prop lineHeightValue: number = 23;
  @Prop inlineSize: number = 14;
  @Prop weight: FontWeight = FontWeight.Normal;
  @Prop color: string = '#1B2028';
  @Prop accentColor: string = '#0A59F7';
  @Prop bodyFamily: string = '';
  @Prop codeFamily: string = 'monospace';
  onOpenLink: (href: string) => void = (_href: string): void => {};
  @State private tailColor: string = '';
  @State private tailAccentColor: string = '';
  private fadeStarted: boolean = false;
  private fadeAlive: boolean = true;
  private splitCache: FadeSpanSplit | undefined = undefined;

  private splitViews(): FadeSpanSplit {
    const cached: FadeSpanSplit | undefined = this.splitCache;
    if (cached !== undefined) {
      return cached;
    }
    const built: FadeSpanSplit = splitFadeSpans(this.spans, this.split, this.suffixText);
    this.splitCache = built;
    return built;
  }

  private startFade(): void {
    if (this.fadeStarted) {
      // 已开始过（例如移出视口后再出现）直接落到终态，不重放旧尾部动画。
      this.tailColor = this.color;
      this.tailAccentColor = this.accentColor;
      return;
    }
    this.fadeStarted = true;
    this.fadeAlive = true;
    this.tailColor = streamFadeStartColor(this.color);
    this.tailAccentColor = streamFadeStartColor(this.accentColor);
    const ui: UIContext = this.getUIContext();
    ui.postFrameCallback(new StreamFadeFrame((): void => {
      if (!this.fadeAlive) {
        return;
      }
      ui.animateTo({ duration: STREAM_FADE_DURATION_MS, curve: Curve.EaseOut }, (): void => {
        this.tailColor = this.color;
        this.tailAccentColor = this.accentColor;
      });
    }));
  }

  aboutToDisappear(): void {
    this.fadeAlive = false;
  }

  build() {
    Text() {
      ForEach(this.splitViews().runs, (run: FadeRun, index: number) => {
        if (run.span.href.length > 0 && isOpenableUrl(run.span.href)) {
          Span(run.span.text)
            .fontSize(run.span.code ? this.inlineSize : this.textSize)
            .fontWeight(run.span.bold ? FontWeight.Bold : this.weight)
            .fontStyle(run.span.italic ? FontStyle.Italic : FontStyle.Normal)
            .fontColor(run.faded
              ? (this.tailAccentColor.length > 0 ? this.tailAccentColor : streamFadeStartColor(this.accentColor))
              : this.accentColor)
            .decoration({
              type: run.span.strike ? TextDecorationType.LineThrough : TextDecorationType.Underline,
              color: run.faded
                ? (this.tailAccentColor.length > 0 ? this.tailAccentColor : streamFadeStartColor(this.accentColor))
                : this.accentColor
            })
            .fontFamily(run.span.code ? this.codeFamily : this.bodyFamily)
            .onClick((): void => { this.onOpenLink(run.span.href); })
        } else {
          Span(run.span.text)
            .fontSize(run.span.code ? this.inlineSize : this.textSize)
            .fontWeight(run.span.bold ? FontWeight.Bold : this.weight)
            .fontStyle(run.span.italic ? FontStyle.Italic : FontStyle.Normal)
            .fontColor(run.faded
              ? (run.span.code
                ? (this.tailAccentColor.length > 0 ? this.tailAccentColor : streamFadeStartColor(this.accentColor))
                : (this.tailColor.length > 0 ? this.tailColor : streamFadeStartColor(this.color)))
              : (run.span.code ? this.accentColor : this.color))
            .decoration({
              type: run.span.strike ? TextDecorationType.LineThrough : TextDecorationType.None,
              color: run.faded
                ? (run.span.code
                  ? (this.tailAccentColor.length > 0 ? this.tailAccentColor : streamFadeStartColor(this.accentColor))
                  : (this.tailColor.length > 0 ? this.tailColor : streamFadeStartColor(this.color)))
                : this.color
            })
            .fontFamily(run.span.code ? this.codeFamily : this.bodyFamily)
        }
      }, (run: FadeRun, index: number): string =>
        `${run.faded ? 't' : 'p'}|${index}|${run.span.text.length}|${run.span.href.length}|${run.span.code ? 1 : 0}`)
    }
    .fontSize(this.textSize)
    .lineHeight(this.lineHeightValue)
    .width('100%')
    .textAlign(TextAlign.Start)
    .copyOption(CopyOptions.LocalDevice)
    .editMenuOptions(SYSTEM_TEXT_MENU)
    .onAppear((): void => { this.startFade(); })
  }
}

@Component
export struct MarkdownView {
  @Prop text: string = '';
  @Prop textColor: string = '#1B2028';
  @Prop secondaryColor: string = '#69727E';
  @Prop accentColor: string = '#0A59F7';
  @Prop codeBackground: string = '#F4F6F9';
  @Prop dividerColor: string = '#E4E7EC';
  @Prop muted: boolean = false;
  /** 会话正文基准字号（由 Host「字号大小」换算，默认 15） */
  @Prop bodySize: number = 15;
  /** 代码块字号（由 Host「代码字号」换算，默认 13） */
  @Prop codeSize: number = 13;
  @Prop bodyFamily: string = '';
  @Prop codeFamily: string = 'monospace';
  @Prop workspace: string = '';
  @Prop pictureId: string = '';
  @Prop documentPath: string = '';
  /** 文档预览：剥离开头 YAML frontmatter 并显示元数据；聊天正文保持原样。 */
  @Prop previewDocument: boolean = false;
  @Prop locateId: string = '';
  @Prop @Watch('locationChanged') locateOffset: number = -1;
  private locatedCell?: TableHit;
  private richController?: TextController;
  @State private richHitTop: number = -1;
  private tableScrollers: Map<number, Scroller> = new Map<number, Scroller>();

  private locationChanged(): void {
    this.locatedAt = -1;
    this.locatedCell = undefined;
    this.richController = undefined;
    this.richHitTop = -1;
  }
  private locatedBlocks?: MdBlock[];
  private locatedAt: number = -1;
  private locatedIndex: number = -1;
  private locatedLocal: number = -1;
  @Prop fileMentions: Map<string, string> | undefined = undefined;
  onMentionFile?: (value: string, path: string) => void;
  loadPicture?: PictureLoad;
  private pictureScope: string = '';
  private pictures?: Map<number, MarkdownPicture>;
  @Prop streaming: boolean = false;
  @Prop quoteEnabled: boolean = false;
  onQuote?: (selectedText: string) => void;
  onWebLink?: (href: string) => void;
  onFileLink: (target: MobileFileLink) => void = (_target: MobileFileLink): void => {};

  // ForEach 直接订阅 text，解析结果只属于当前视图，无需再把每个块交给状态代理。
  @State private tableOffsets: number[] = [];
  @State private horizontalCode: string[] = [];
  private syntaxCache: WeakMap<MdBlock, CodeRun[]> = new WeakMap<MdBlock, CodeRun[]>();
  private liveTables?: Array<LiveMarkdownTable | undefined>;
  private parsedStreaming: boolean = false;
  private parsedText: string = '';
  private blocks: MdBlock[] = [];
  private formulas?: Map<number, DisplayFormula>;
  private blockVersions: number[] = [];
  private blockFadeStart: number[] = [];
  private textVersion: number = 0;
  private groupPlanBlocks: MdBlock[] | undefined = undefined;
  private groupPlanStreaming: boolean = false;
  private groupOwner: number[] = [];
  private groupEnds: number[] = [];
  private mergedCache: Map<number, MergedSpan[]> | undefined = undefined;
  private selectionController: SelectionContainerController | undefined = undefined;
  private selectedParts: string[] = [];

  /** API26 已落盘正文由 SelectionContainer 统一跨块选择；旧 API 与流式路径保持原实现。 */
  private settledSelection(): boolean {
    return this.streaming !== true && deviceInfo.sdkApiVersion >= 26;
  }

  private selectionControllerValue(): SelectionContainerController {
    let controller: SelectionContainerController | undefined = this.selectionController;
    if (controller === undefined) {
      controller = new SelectionContainerController();
      this.selectionController = controller;
    }
    return controller;
  }

  // SelectionContainer supplies text fragments without cell coordinates. Reconstruct TSV only
  // for an unambiguous selection inside one visible table page, never by splitting a code Text.
  private selectedTableText(parts: string[]): string {
    if (parts.length > 144 || !parts[0] || !parts[parts.length - 1]) { return ''; }
    if (!this.blocks.some((b: MdBlock): boolean => b.kind === MdBlockKind.PARAGRAPH &&
      b.text.includes('|') && b.text.includes('\n'))) { return ''; }
    let match = '';
    for (let i = 0; i < this.blocks.length; i++) {
      const block = this.blocks[i];
      const table = block.kind === MdBlockKind.PARAGRAPH && block.text.includes('|') && block.text.includes('\n')
        ? parseMarkdownTable(block.text) : undefined;
      if (!table) {
        if (this.visibleTextOf(block).endsWith(parts[0])) { return ''; }
        continue;
      }
      const columns = table.widths.length;
      const start = this.tableStart(i, table);
      const rows = [table.rows[0]].concat(table.rows.slice(start + 1, start + 1 + this.tableSize(table)));
      const cells: string[] = [];
      for (const row of rows) {
        for (const cell of row) { cells.push(this.visibleTextOf(this.cellBlock(cell))); }
      }
      for (let first = 0; first + parts.length <= cells.length; first++) {
        if (!cells[first].endsWith(parts[0])) { continue; }
        let last = 1;
        while (last < parts.length - 1 && cells[first + last] === parts[last]) { last++; }
        if (last !== parts.length - 1 || !cells[first + last].startsWith(parts[last])) { continue; }
        let text = parts[0];
        for (let j = 1; j < parts.length; j++) {
          text += ((first + j) % columns === 0 ? '\n' : '\t') + parts[j];
        }
        if (match && match !== text) { return ''; }
        match = text;
      }
    }
    return match;
  }

  // The OS joins independent Text nodes using newlines. Only join a marker to
  // its own item; a numeric line inside one code Text must remain untouched.
  private selectedContent(value: string): string {
    const parts = this.selectedParts;
    if (!parts || parts.length < 2 || parts.join('\n') !== value) { return value; }
    const table = this.selectedTableText(parts);
    if (table) { return table; }
    const markers = new Map<string, string[]>();
    for (const block of this.blocks) {
      if (block.kind !== MdBlockKind.LIST_ITEM || !block.marker) { continue; }
      const bodies = markers.get(block.marker) ?? [];
      bodies.push(this.visibleTextOf(block));
      markers.set(block.marker, bodies);
    }
    let result = parts[0];
    for (let i = 1; i < parts.length; i++) {
      const part = parts[i];
      const bodies = markers.get(parts[i - 1]);
      const joined = part.length > 0 && bodies?.some((body: string): boolean => body.startsWith(part));
      result += (joined ? ' ' : '\n') + part;
    }
    return result;
  }

  private selectionQuoteMenu(): SelectionContainerEditMenuOptions {
    const quoteId: TextMenuItemId = TextMenuItemId.of('chat.reply.quote');
    const prepare = (items: TextMenuItem[]): TextMenuItem[] => {
      const menu: TextMenuItem[] = items.filter((item: TextMenuItem): boolean => !item.id.equals(quoteId));
      const copy: number = menu.findIndex((item: TextMenuItem): boolean => item.id.equals(TextMenuItemId.COPY));
      if (copy >= 0 && this.quoteEnabled && !this.streaming && this.onQuote !== undefined) {
        const action: TextMenuItem = { id: quoteId, content: $r('app.string.chat_quote') };
        menu.splice(copy + 1, 0, action);
      }
      return menu;
    };
    const options: SelectionContainerEditMenuOptions = {
      onCreateMenu: prepare,
      onPrepareMenu: prepare,
      onMenuItemClick: (item: TextMenuItem, value: string): boolean => {
        if (!item.id.equals(quoteId)) { return false; }
        if (this.quoteEnabled && !this.streaming && this.onQuote !== undefined && value.trim().length > 0) {
          this.onQuote(this.selectedContent(value));
        }
        return true;
      }
    };
    return options;
  }

  private blockMenu(block: MdBlock): EditMenuOptions {
    return this.settledSelection() ? SYSTEM_TEXT_MENU : this.quoteMenu(block);
  }

  private visibleTextOf(block: MdBlock): string {
    if (block.kind === MdBlockKind.CODE) {
      return block.text;
    }
    let out: string = '';
    for (const span of block.spans) {
      out += span.text;
    }
    return out;
  }

  private fadeStartFor(previous: MdBlock[], block: MdBlock, index: number): number {
    const visible: string = this.visibleTextOf(block);
    if (visible.length === 0) {
      return -1;
    }
    if (index >= previous.length) {
      return 0;
    }
    const beforeBlock: MdBlock = previous[index];
    if (beforeBlock.kind !== block.kind) {
      return -1;
    }
    const before: string = this.visibleTextOf(beforeBlock);
    if (before.length === 0) {
      return 0;
    }
    if (visible.length <= before.length || !visible.startsWith(before)) {
      return -1;
    }
    let split: number = before.length;
    // 不在 UTF-16 代理对中间切分；旧文本末尾若是半个 emoji，补齐后的低位代理留在前段，保持完整字形。
    const prevUnit: string = visible.substring(split - 1, split);
    const nextUnit: string = visible.substring(split, split + 1);
    if (/^[\uD800-\uDBFF]$/.test(prevUnit) && /^[\uDC00-\uDFFF]$/.test(nextUnit)) {
      split++;
    }
    return split < visible.length ? split : -1;
  }

  private fadeStartOf(block: MdBlock): number {
    if (this.streaming !== true || this.blockFadeStart.length === 0) {
      return -1;
    }
    const index: number = this.blocks.indexOf(block);
    if (index < 0) {
      return -1;
    }
    const start: number = this.blockFadeStart[index] ?? -1;
    return start >= 0 && start < this.visibleTextOf(block).length ? start : -1;
  }

  private separateTables(blocks: MdBlock[]): MdBlock[] {
    let result: MdBlock[] | undefined = undefined;
    for (let i = 0; i < blocks.length; i++) {
      const block = blocks[i];
      const parts = block.kind === MdBlockKind.PARAGRAPH ? splitTableParagraph(block.text) : [];
      if (!parts.length) {
        result?.push(block);
        continue;
      }
      if (!result) result = blocks.slice(0, i);
      for (const part of parts) {
        result.push({ kind: MdBlockKind.PARAGRAPH, level: 0, ordered: false, marker: '', lang: '',
          closed: true, spans: parseInline(part), text: part });
      }
    }
    return result ?? blocks;
  }

  private blocksFor(text: string): MdBlock[] {
    const scope = !this.streaming && this.pictureId && this.workspace && this.loadPicture
      ? this.pictureId + ':' + this.workspace : '';
    if (text === this.parsedText && this.parsedStreaming === this.streaming && this.pictureScope === scope) {
      this.blockFadeStart = [];
      return this.blocks;
    }
    const previousBlocks: MdBlock[] = this.blocks;
    const previousText: string = this.parsedText;
    const split = this.previewDocument && !this.streaming ? splitFrontmatter(text) : undefined;
    // 文档预览的元数据不进入正文解析；聊天正文不走该分支。
    const parsed = split === undefined
      ? parseMarkdown(!this.streaming && text.includes('[^') ? renderMobileFootnotes(text) : text)
      : parseMarkdown(!this.streaming && split.body.includes('[^') ? renderMobileFootnotes(split.body) : split.body);
    const content: string = split === undefined ? text : split.body;
    let next: MdBlock[] = content.includes('|') ? this.separateTables(parsed) : parsed;
    const oldPictures = this.pictures;
    const scopeChanged = this.pictureScope !== scope;
    this.pictureScope = scope;
    this.pictures = undefined;
    if (scope && content.includes('![')) {
      const pictures = new Map<number, MarkdownPicture>();
      next = splitMarkdownPictures(next, this.workspace, pictures, this.documentPath);
      if (pictures.size) { this.pictures = pictures; }
    }
    const previousFormulas = this.formulas;
    const settling = this.parsedStreaming && !this.streaming;
    this.formulas = undefined;
    const settled = !this.streaming && (content.includes('$') || content.includes('\\(') || content.includes('\\[') ||
      content.includes('math') && (content.includes('~~~') || content.includes('\x60\x60\x60')));
    if (settled) {
      const formulas = new Map<number, DisplayFormula>();
      if (this.pictures) {
        const indexed = new Map<MdBlock, MarkdownPicture>();
        this.pictures.forEach((picture: MarkdownPicture, index: number): void => { indexed.set(next[index], picture); });
        this.pictures.clear();
        next = settledMath(next, formulas);
        for (let i = 0; i < next.length; i++) {
          const picture = indexed.get(next[i]);
          if (picture) { this.pictures.set(i, picture); }
        }
      } else {
        next = settledMath(next, formulas);
      }
      if (formulas.size) { this.formulas = formulas; }
    }
    const oldTables = this.liveTables;
    let tables: Array<LiveMarkdownTable | undefined> | undefined = undefined;
    if (this.streaming && content.includes('|')) {
      tables = [];
      for (let i = 0; i < next.length; i++) {
        const block = next[i];
        tables.push(block.kind === MdBlockKind.PARAGRAPH && block.text.includes('\n')
          ? liveMarkdownTable(block.text, oldTables?.[i]) : undefined);
      }
    }
    this.liveTables = tables;
    this.parsedStreaming = this.streaming;
    if (content.includes('](')) {
      for (const block of next) {
        if (block.kind === MdBlockKind.CODE || block.kind === MdBlockKind.RULE) {
          continue;
        }
        const repaired: string = repairMobileLinkTargets(block.text);
        if (repaired !== block.text) {
          block.spans = parseInline(repaired);
        }
      }
    }
    // 首次挂载的块默认版本为 0。仅在已有正文发生变化时分配版本表。
    if (this.blocks.length > 0) {
      const versions: number[] = [];
      this.textVersion++;
      for (let i: number = 0; i < next.length; i++) {
        const before = oldTables?.[i];
        const after = tables?.[i];
        // Reuse the same horizontal scroller and header only for a verified table prefix.
        const unchanged: boolean = before || after
          ? !!before && !!after && before.table.align === after.table.align
          : i < this.blocks.length && this.sameBlock(this.blocks[i], next[i]);
        const formulaChanged = previousFormulas?.get(i)?.source !== this.formulas?.get(i)?.source ||
          (settled && settling && !before && (next[i].text.includes('$') || next[i].text.includes('\\(')));
        const pictureChanged = oldPictures?.get(i)?.path !== this.pictures?.get(i)?.path ||
          oldPictures?.get(i)?.alt !== this.pictures?.get(i)?.alt ||
          (scopeChanged && !!this.pictures?.has(i));
        versions.push(unchanged && !formulaChanged && !pictureChanged ? (this.blockVersions[i] ?? 0) : this.textVersion);
      }
      this.blockVersions = versions;
    }
    const fades: number[] = [];
    const appendOnly: boolean = this.streaming === true && previousBlocks.length > 0 && previousText.length > 0
      && text.length > previousText.length && text.startsWith(previousText);
    if (appendOnly) {
      // ForEach 保留的历史块不需要拆分或重复拼接行内文字。
      for (let i: number = 0; i < next.length; i++) {
        fades.push(!tables?.[i] && this.blockVersions[i] === this.textVersion
          ? this.fadeStartFor(previousBlocks, next[i], i) : -1);
      }
    }
    this.blockFadeStart = fades;
    this.parsedText = text;
    this.blocks = next;
    return next;
  }

  private sameBlock(a: MdBlock, b: MdBlock): boolean {
    return a.kind === b.kind && a.level === b.level && a.ordered === b.ordered
      && a.marker === b.marker && a.lang === b.lang && a.closed === b.closed && a.text === b.text;
  }

  private isPlainText(block: MdBlock): boolean {
    if (block.spans.length !== 1) {
      return false;
    }
    const span: MdSpan = block.spans[0];
    return !span.bold && !span.italic && !span.code && !span.strike && span.href.length === 0;
  }

  private headingSize(level: number): number {
    if (level <= 1) {
      return this.bodySize + 5;
    }
    if (level === 2) {
      return this.bodySize + 3;
    }
    return this.bodySize + 1;
  }

  private quoteSize(): number {
    const size: number = this.bodySize - 2;
    return size < 11 ? 11 : size;
  }

  private inlineCodeSize(blockSize: number): number {
    const base: number = this.codeSize + 1;
    const relative: number = blockSize - 2;
    return base > relative ? base : relative;
  }

  private codeLineHeight(): number {
    return Math.round(this.codeSize * 1.55);
  }

  private bodyColor(): string {
    return this.muted ? this.secondaryColor : this.textColor;
  }

  /** ForEach 枚举键时不再拼接、逐字扫描正文，追加时保留未变块。 */
  private blockKey(index: number): string {
    return `${index}:${this.blockVersions[index] ?? 0}:${this.bodySize}:${this.codeSize}`;
  }

  private quoteMenu(block: MdBlock): EditMenuOptions {
    if (!this.quoteEnabled || this.streaming || this.onQuote === undefined || !block.text.length) {
      return SYSTEM_TEXT_MENU;
    }
    const quoteId: TextMenuItemId = TextMenuItemId.of('chat.reply.quote');
    const prepare = (items: TextMenuItem[]): TextMenuItem[] => {
      const menu: TextMenuItem[] = items.filter((item: TextMenuItem): boolean => !item.id.equals(quoteId));
      const copy: number = menu.findIndex((item: TextMenuItem): boolean => item.id.equals(TextMenuItemId.COPY));
      if (copy >= 0 && this.quoteEnabled && !this.streaming && this.onQuote !== undefined) {
        const action: TextMenuItem = { id: quoteId, content: $r('app.string.chat_quote') };
        menu.splice(copy + 1, 0, action);
      }
      return menu;
    };
    const options: EditMenuOptions = {
      onCreateMenu: prepare,
      onPrepareMenu: prepare,
      onMenuItemClick: (item: TextMenuItem, range: TextRange): boolean => {
        if (!item.id.equals(quoteId)) { return false; }
        if (this.quoteEnabled && !this.streaming && this.onQuote !== undefined) {
          const selected: string = selectedBlockText(block, range);
          if (selected) { this.onQuote(selected); }
        }
        return true;
      }
    };
    return options;
  }

  private mergeableBlock(index: number): boolean {
    const block: MdBlock = this.blocks[index];
    if (block.kind !== MdBlockKind.HEADING && block.kind !== MdBlockKind.PARAGRAPH &&
      block.kind !== MdBlockKind.LIST_ITEM) {
      return false;
    }
    if (this.pictures?.has(index) || this.formulas?.has(index)) {
      return false;
    }
    if (block.kind === MdBlockKind.PARAGRAPH && block.text.includes('|') && block.text.includes('\n') &&
      parseMarkdownTable(block.text) !== undefined) {
      return false;
    }
    return true;
  }

  /** 非流式落盘正文按连续可合并块分组；流式、图片、公式、表格与代码等保持独立绘制。 */
  private refreshMergedGroups(): void {
    if (this.groupPlanBlocks === this.blocks && this.groupPlanStreaming === this.streaming) {
      return;
    }
    this.groupPlanBlocks = this.blocks;
    this.groupPlanStreaming = this.streaming;
    this.mergedCache = undefined;
    const owner: number[] = [];
    const ends: number[] = [];
    const count: number = this.blocks.length;
    for (let i: number = 0; i < count; i++) {
      owner.push(-1);
      ends.push(-1);
    }
    if (this.streaming !== true && !this.settledSelection()) {
      let i: number = 0;
      while (i < count) {
        if (!this.mergeableBlock(i)) {
          i++;
          continue;
        }
        let j: number = i + 1;
        while (j < count && this.mergeableBlock(j)) {
          j++;
        }
        if (j - i >= 2) {
          ends[i] = j;
          for (let k: number = i; k < j; k++) {
            owner[k] = i;
          }
        }
        i = j;
      }
    }
    this.groupOwner = owner;
    this.groupEnds = ends;
  }

  private mergedFollower(index: number): boolean {
    if (this.streaming || this.settledSelection()) { return false; }
    this.refreshMergedGroups();
    const owner: number = this.groupOwner[index] ?? -1;
    return owner >= 0 && owner !== index;
  }

  private mergedStart(index: number): boolean {
    if (this.streaming || this.settledSelection()) { return false; }
    this.refreshMergedGroups();
    return (this.groupOwner[index] ?? -1) === index && (this.groupEnds[index] ?? -1) > index;
  }

  /** 组首键随组内任一成员版本或边界变化，避免后续块更新时沿用旧合并文本。 */
  private groupStamp(index: number): string {
    if (this.streaming) { return ''; }
    this.refreshMergedGroups();
    const end: number = this.groupEnds[index] ?? -1;
    if (end <= index) {
      return '';
    }
    let version: number = 0;
    for (let i: number = index; i < end; i++) {
      const value: number = this.blockVersions[i] ?? 0;
      if (value > version) {
        version = value;
      }
    }
    return `:${index}:${end}:${version}`;
  }

  private mergedSpanOf(text: string, headingLevel: number, bold: boolean, italic: boolean, code: boolean,
    strike: boolean, href: string, marker: boolean, separator: boolean): MergedSpan {
    const span: MergedSpan = {
      text: text, headingLevel: headingLevel, bold: bold, italic: italic,
      code: code, strike: strike, href: href, marker: marker, separator: separator
    };
    return span;
  }

  private buildMergedSpans(start: number, end: number): MergedSpan[] {
    const spans: MergedSpan[] = [];
    for (let i: number = start; i < end; i++) {
      const block: MdBlock = this.blocks[i];
      if (i > start) {
        spans.push(this.mergedSpanOf('\n', 0, false, false, false, false, '', false, true));
      }
      if (block.kind === MdBlockKind.LIST_ITEM && block.marker.length > 0) {
        spans.push(this.mergedSpanOf(block.marker + ' ', 0, false, false, false, false, '', true, false));
      }
      const headingLevel: number = block.kind === MdBlockKind.HEADING ? block.level : 0;
      for (const sp of block.spans) {
        if (sp.text.length === 0) {
          continue;
        }
        spans.push(this.mergedSpanOf(sp.text, headingLevel, sp.bold, sp.italic, sp.code, sp.strike,
          sp.href, false, false));
      }
    }
    return spans;
  }

  private groupSpansByStart(start: number): MergedSpan[] {
    this.refreshMergedGroups();
    const end: number = this.groupEnds[start] ?? -1;
    if (end <= start) {
      return [];
    }
    const cached: MergedSpan[] | undefined = this.mergedCache?.get(start);
    if (cached !== undefined) {
      return cached;
    }
    const built: MergedSpan[] = this.buildMergedSpans(start, end);
    if (this.mergedCache === undefined) {
      this.mergedCache = new Map<number, MergedSpan[]>();
    }
    this.mergedCache.set(start, built);
    return built;
  }

  private mergedQuoteMenu(start: number): EditMenuOptions {
    if (!this.quoteEnabled || this.streaming || this.onQuote === undefined) {
      return SYSTEM_TEXT_MENU;
    }
    const spans: MergedSpan[] = this.groupSpansByStart(start);
    if (spans.length === 0) {
      return SYSTEM_TEXT_MENU;
    }
    const quoteId: TextMenuItemId = TextMenuItemId.of('chat.reply.quote');
    const prepare = (items: TextMenuItem[]): TextMenuItem[] => {
      const menu: TextMenuItem[] = items.filter((item: TextMenuItem): boolean => !item.id.equals(quoteId));
      const copy: number = menu.findIndex((item: TextMenuItem): boolean => item.id.equals(TextMenuItemId.COPY));
      if (copy >= 0 && this.quoteEnabled && !this.streaming && this.onQuote !== undefined) {
        const action: TextMenuItem = { id: quoteId, content: $r('app.string.chat_quote') };
        menu.splice(copy + 1, 0, action);
      }
      return menu;
    };
    const options: EditMenuOptions = {
      onCreateMenu: prepare,
      onPrepareMenu: prepare,
      onMenuItemClick: (item: TextMenuItem, range: TextRange): boolean => {
        if (!item.id.equals(quoteId)) { return false; }
        if (this.quoteEnabled && !this.streaming && this.onQuote !== undefined) {
          const selected: string = mergedSelectedText(spans, range);
          if (selected) { this.onQuote(selected); }
        }
        return true;
      }
    };
    return options;
  }

  build() {
    Column() {
      if (this.settledSelection()) {
        SelectionContainer({ controller: this.selectionControllerValue() }) {
          this.messageColumn()
        }
        .width('100%')
        .copyOption(CopyOptions.LocalDevice)
        .textJoinStyle(SelectionContainerTextJoinStyle.NEWLINE)
        .editMenuOptions(this.selectionQuoteMenu())
        .onTextSelectionChange((parts: string[]): void => { this.selectedParts = parts; })
        .onWillCopy((value: string): boolean => {
          const text = this.selectedContent(value);
          if (text === value) { return true; }
          copyMobileText(this.getUIContext(), text);
          return false;
        })
      } else {
        this.messageColumn()
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }

  // Map the original UTF-16 offset only while locating. Repeated lines resolve in source order.
  private searchBlock(): number {
    if (this.locateOffset < 0 || this.locateOffset >= this.text.length || this.streaming || !this.locateId) { return -1; }
    if (this.locatedBlocks === this.blocks && this.locatedAt === this.locateOffset) { return this.locatedIndex; }
    this.locatedBlocks = this.blocks;
    this.locatedAt = this.locateOffset;
    this.locatedIndex = -1;
    this.locatedLocal = -1;
    this.locatedCell = undefined;
    const source = this.text.replace(/\r\n/g, '\n');
    const offset = this.text.substring(0, this.locateOffset).replace(/\r\n/g, '\n').length;
    let cursor = 0;
    for (let i = 0; i < this.blocks.length; i++) {
      const block = this.blocks[i];
      if (block.kind === MdBlockKind.CODE) {
        // Consume both fences. The first line may repeat the language hint or an earlier code block.
        const marker = /^[ \t]*(?:\x60{3,}|~{3,})[^\n]*(?:\n|$)/gm;
        marker.lastIndex = cursor;
        const open = marker.exec(source);
        if (!open) { return -1; }
        const start = marker.lastIndex;
        if (!source.startsWith(block.text, start)) { return -1; }
        const end = start + block.text.length;
        cursor = end;
        if (block.closed) {
          const close = source.indexOf('\n', end + (source[end] === '\n' ? 1 : 0));
          cursor = close < 0 ? source.length : close + 1;
        }
        if (offset >= open.index && offset < cursor) {
          this.locatedIndex = i;
          if (offset >= start && offset < end) { this.locatedLocal = offset - start; }
          break;
        }
        continue;
      }
      if (!block.text) { continue; }
      const start = source.indexOf(block.text, cursor);
      if (start < 0) { return -1; }
      cursor = start + block.text.length;
      if (offset < cursor) {
        if (offset >= start) {
          this.locatedIndex = this.mergedFollower(i) ? this.groupOwner[i] : i;
          if (block.kind === MdBlockKind.PARAGRAPH && block.text.includes('|') && block.text.includes('\n')) {
            this.locatedCell = tableHitAt(block.text, offset - start);
          }
          if (this.locatedIndex === i && block.kind === MdBlockKind.PARAGRAPH && !this.locatedCell &&
            !(block.text.includes('|') && block.text.includes('\n') && parseMarkdownTable(block.text))) {
            this.locatedLocal = this.isPlainText(block) && block.spans[0].text === block.text
              ? offset - start : inlineVisibleOffset(block.text, block.spans, offset - start);
          }
        }
        break;
      }
    }
    return this.locatedIndex;
  }

  private lineOffset(block: MdBlock): number {
    if (this.locateOffset < 0 || this.streaming || this.locatedLocal < 0 ||
      this.blocks[this.locatedIndex] !== block) { return -1; }
    return this.locatedLocal;
  }

  private frontmatterFields(): FrontmatterField[] {
    if (!this.previewDocument || this.streaming) { return []; }
    const split = splitFrontmatter(this.text);
    if (split === undefined || split.source.length === 0) { return []; }
    return parseFrontmatterFields(split.source) ?? [];
  }

  private frontmatterFallback(): string {
    if (!this.previewDocument || this.streaming) { return ''; }
    const split = splitFrontmatter(this.text);
    if (split === undefined || split.source.length === 0) { return ''; }
    return parseFrontmatterFields(split.source) === undefined ? split.source : '';
  }

  private frontmatterVisible(): boolean {
    if (!this.previewDocument || this.streaming) { return false; }
    const split = splitFrontmatter(this.text);
    if (split === undefined) { return false; }
    const fields = parseFrontmatterFields(split.source);
    return fields === undefined ? split.source.length > 0 : fields.length > 0;
  }

  private frontmatterSize(): number {
    return Math.max(12, this.bodySize - 2);
  }

  @Builder
  FrontmatterBox() {
    if (this.frontmatterVisible()) {
      Column({ space: 4 }) {
        if (this.frontmatterFallback().length > 0) {
          Text(this.frontmatterFallback())
            .fontSize(this.frontmatterSize())
            .fontFamily(this.codeFamily)
            .fontColor(this.bodyColor())
            .lineHeight(this.frontmatterSize() * 1.65)
            .width('100%')
            .textAlign(TextAlign.Start)
            .copyOption(CopyOptions.LocalDevice)
        } else {
          ForEach(this.frontmatterFields(), (field: FrontmatterField, index: number) => {
            Row({ space: 12 }) {
              Text(field.key)
                .fontSize(this.frontmatterSize())
                .fontFamily(this.codeFamily)
                .fontColor(this.secondaryColor)
                .lineHeight(this.frontmatterSize() * 1.65)
                .constraintSize({ maxWidth: '42%' })
                .copyOption(CopyOptions.LocalDevice)
              Text(field.value)
                .fontSize(this.frontmatterSize())
                .fontFamily(field.block ? this.codeFamily : this.bodyFamily)
                .fontColor(this.bodyColor())
                .lineHeight(this.frontmatterSize() * 1.65)
                .layoutWeight(1)
                .copyOption(CopyOptions.LocalDevice)
            }
            .width('100%')
            .alignItems(VerticalAlign.Top)
          }, (field: FrontmatterField, index: number): string =>
            index + '|' + field.key + '|' + field.value.length + '|' + (field.block ? 1 : 0))
        }
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)
      .padding({ left: 12, right: 12, top: 10, bottom: 10 })
      .backgroundColor(this.codeBackground)
      .borderRadius(10)
      .border({ width: 0.5, color: this.dividerColor })
      .margin({ bottom: 4 })
    }
  }

  @Builder
  messageColumn() {
    Column({ space: 8 }) {
      if (this.previewDocument && !this.streaming) {
        this.FrontmatterBox()
      }
      ForEach(this.blocksFor(this.text), (block: MdBlock, index: number) => {
        if (this.locateOffset >= 0 && this.searchBlock() === index && !this.locatedCell) {
          Column() {
            this.blockView(block, index)
          }
          .id('reply-content-search-' + this.locateId)
          .width('100%')
          .alignItems(HorizontalAlign.Start)
          .backgroundColor(this.lineOffset(block) >= 0 ? Color.Transparent : '#435E97FF')
          .borderRadius(8)
        } else {
          this.blockView(block, index)
        }
      }, (_block: MdBlock, index: number) => this.blockKey(index) + this.groupStamp(index))
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  PictureView(value: MarkdownPicture | undefined) {
    if (value && this.loadPicture) {
      MobileReplyPicture({
        picture: value,
        load: this.loadPicture,
        locate: (path: string): void => { this.onFileLink({ path: path, line: 0 }); }
      })
    }
  }

  @Builder
  FormulaView(value: DisplayFormula | undefined) {
    if (value) {
      MobileFormula({ node: value.node, source: value.source, mathSize: this.bodySize, color: this.bodyColor(),
        secondary: this.secondaryColor, copy: (text: string): void => { copyMobileText(this.getUIContext(), text); } })
    }
  }

  @Builder
  blockView(block: MdBlock, index: number) {
    if (!this.mergedFollower(index)) {
      if (this.mergedStart(index)) {
        this.mergedTextView(index)
      } else if (!this.streaming && this.pictures?.has(index)) {
        this.PictureView(this.pictures?.get(index))
      } else if (!this.streaming && this.formulas?.has(index)) {
        this.FormulaView(this.formulas?.get(index))
      } else if (block.kind === MdBlockKind.PARAGRAPH && this.lineOffset(block) >= 0 && !this.isPlainText(block)) {
        this.locatedRichText(block)
      } else if (block.kind === MdBlockKind.PARAGRAPH && this.lineOffset(block) >= 0) {
        MobileLongCodeText({
          source: block.spans[0].text, info: '', horizontal: false,
          codeSize: this.bodySize, line: this.bodySize * 1.55, family: this.bodyFamily,
          foreground: this.bodyColor(), dark: isNativeDark(), menu: this.blockMenu(block),
          matchId: this.locateId, matchOffset: this.lineOffset(block)
        })
      } else if (block.kind === MdBlockKind.HEADING) {
        this.inlineText(block, this.headingSize(block.level), FontWeight.Bold, this.bodyColor())
      } else if (block.kind === MdBlockKind.CODE) {
        this.codeBlock(block, String(index) + ':' + block.lang)
      } else if (block.kind === MdBlockKind.LIST_ITEM) {
        this.listRow(block)
      } else if (block.kind === MdBlockKind.QUOTE) {
        this.quoteBlock(block)
      } else if (block.kind === MdBlockKind.RULE) {
        Divider()
          .color(this.dividerColor)
          .strokeWidth(0.5)
          .width('100%')
      } else if (this.streaming && this.liveTables?.[index]) {
        this.liveTableView(index, this.liveTables[index])
      } else if (!this.streaming && block.kind === MdBlockKind.PARAGRAPH &&
        block.text.includes('|') && block.text.includes('\n')) {
        this.tableOrText(block, index, parseMarkdownTable(block.text))
      } else {
        this.inlineText(block, this.bodySize, FontWeight.Normal, this.bodyColor())
      }
    }
  }

  @Builder
  inlineText(block: MdBlock, size: number, weight: FontWeight, color: string) {
    if (this.fadeStartOf(block) >= 0) {
      this.fadeInlineText(block, size, weight, color)
    } else if (this.isPlainText(block)) {
      // 使用已处理转义的片段；普通文字无需额外的 Span、ForEach 和点击回调。
      Text(block.spans[0].text)
        .fontSize(size)
        .fontFamily(this.bodyFamily)
        .fontWeight(weight)
        .fontColor(color)
        .lineHeight(size * 1.55)
        .width('100%')
        .layoutWeight(block.kind === MdBlockKind.LIST_ITEM ? 1 : 0)
        .textAlign(TextAlign.Start)
        .copyOption(CopyOptions.LocalDevice)
        .editMenuOptions(this.blockMenu(block))
    } else {
      this.richTextBlock(block, size, weight, color, TextAlign.Start)
    }
  }

  private richOptions(block: MdBlock): TextOptions | undefined {
    if (this.lineOffset(block) < 0) { return undefined; }
    if (!this.richController) { this.richController = new TextController(); }
    return { controller: this.richController };
  }

  @Builder
  locatedRichText(block: MdBlock) {
    Stack({ alignContent: Alignment.TopStart }) {
      this.richTextBlock(block, this.bodySize, FontWeight.Normal, this.bodyColor(), TextAlign.Start)
      if (this.richHitTop >= 0) {
        Row()
          .id('reply-content-line-' + this.locateId)
          .width('100%').height(this.bodySize * 1.55)
          .position({ x: 0, y: this.richHitTop })
          .borderRadius(5)
          .backgroundColor('#435E97FF')
          .hitTestBehavior(HitTestMode.None)
      }
    }
    .width('100%')
    .onAreaChange((): void => {
      if (this.richHitTop < 0 && this.richController && this.lineOffset(block) >= 0) {
        this.richHitTop = textHitTop(this.getUIContext(), this.richController, this.visibleTextOf(block),
          this.lineOffset(block), this.bodySize * 1.55);
      }
    })
  }

  @Builder
  richTextBlock(block: MdBlock, size: number, weight: FontWeight, color: string, align: TextAlign) {
    Text('', this.richOptions(block)) {
      ForEach(block.spans, (sp: MdSpan) => {
        if (sp.href.length > 0 && this.linkAvailable(sp.href)) {
          // 仅链接片段注册点击和手势命中，普通样式片段不挂空回调。
          Span(sp.text)
            .fontSize(sp.code ? this.inlineCodeSize(size) : size)
            .fontWeight(sp.bold ? FontWeight.Bold : weight)
            .fontStyle(sp.italic ? FontStyle.Italic : FontStyle.Normal)
            .fontColor(this.accentColor)
            .decoration({
              type: sp.strike ? TextDecorationType.LineThrough : TextDecorationType.Underline,
              color: this.accentColor
            })
            .fontFamily(sp.code ? this.codeFamily : this.bodyFamily)
            .onClick(() => {
              this.openLink(sp.href);
            })
        } else if (this.mentionPath(sp.code, sp.href, sp.text)) {
          Span(sp.text)
            .fontSize(this.inlineCodeSize(size))
            .fontWeight(sp.bold ? FontWeight.Bold : weight)
            .fontStyle(sp.italic ? FontStyle.Italic : FontStyle.Normal)
            .fontColor(this.accentColor)
            .decoration({ type: sp.strike ? TextDecorationType.LineThrough : TextDecorationType.Underline,
              color: this.accentColor })
            .fontFamily(this.codeFamily)
            .onClick((): void => { this.openMention(sp.text); })
        } else {
          Span(sp.text)
            .fontSize(sp.code ? this.inlineCodeSize(size) : size)
            .fontWeight(sp.bold ? FontWeight.Bold : weight)
            .fontStyle(sp.italic ? FontStyle.Italic : FontStyle.Normal)
            .fontColor(sp.code ? this.accentColor : color)
            .decoration({
              type: sp.strike ? TextDecorationType.LineThrough : TextDecorationType.None,
              color: color
            })
            .fontFamily(sp.code ? this.codeFamily : this.bodyFamily)
        }
      }, (sp: MdSpan, index: number) => `${index}|${sp.text.length}|${sp.href.length}`)
    }
    .fontSize(size)
    .lineHeight(size * 1.55)
    .width('100%')
    .layoutWeight(block.kind === MdBlockKind.LIST_ITEM ? 1 : 0)
    .textAlign(align)
    .copyOption(CopyOptions.LocalDevice)
    .editMenuOptions(this.blockMenu(block))
  }

  private mergedSpanSize(span: MergedSpan): number {
    const base: number = span.headingLevel > 0 ? this.headingSize(span.headingLevel) : this.bodySize;
    return span.code ? this.inlineCodeSize(base) : base;
  }

  private mergedSpanLineHeight(span: MergedSpan): number {
    const base: number = span.headingLevel > 0 ? this.headingSize(span.headingLevel) : this.bodySize;
    return base * 1.55;
  }

  /** 相邻段落、标题、列表项合成一个原生可选 Text：符号与正文同一行基线，跨块选区由合并偏移换算引用文本。 */
  @Builder
  mergedTextView(start: number) {
    Text() {
      ForEach(this.groupSpansByStart(start), (span: MergedSpan, index: number) => {
        if (span.marker) {
          Span(span.text)
            .fontSize(this.bodySize)
            .fontWeight(FontWeight.Normal)
            .fontColor(this.accentColor)
            .lineHeight(this.bodySize * 1.55)
            .fontFamily(this.bodyFamily)
        } else if (span.separator) {
          Span(span.text)
            .fontSize(this.bodySize)
            .fontColor(this.bodyColor())
            .lineHeight(this.bodySize * 1.55)
            .fontFamily(this.bodyFamily)
        } else if (span.href.length > 0 && this.linkAvailable(span.href)) {
          Span(span.text)
            .fontSize(this.mergedSpanSize(span))
            .fontWeight((span.bold || span.headingLevel > 0) ? FontWeight.Bold : FontWeight.Normal)
            .fontStyle(span.italic ? FontStyle.Italic : FontStyle.Normal)
            .fontColor(this.accentColor)
            .decoration({
              type: span.strike ? TextDecorationType.LineThrough : TextDecorationType.Underline,
              color: this.accentColor
            })
            .lineHeight(this.mergedSpanLineHeight(span))
            .fontFamily(span.code ? this.codeFamily : this.bodyFamily)
            .onClick((): void => { this.openLink(span.href); })
        } else if (this.mentionPath(span.code, span.href, span.text)) {
          Span(span.text)
            .fontSize(this.mergedSpanSize(span))
            .fontWeight((span.bold || span.headingLevel > 0) ? FontWeight.Bold : FontWeight.Normal)
            .fontStyle(span.italic ? FontStyle.Italic : FontStyle.Normal)
            .fontColor(this.accentColor)
            .decoration({ type: span.strike ? TextDecorationType.LineThrough : TextDecorationType.Underline,
              color: this.accentColor })
            .lineHeight(this.mergedSpanLineHeight(span))
            .fontFamily(this.codeFamily)
            .onClick((): void => { this.openMention(span.text); })
        } else {
          Span(span.text)
            .fontSize(this.mergedSpanSize(span))
            .fontWeight((span.bold || span.headingLevel > 0) ? FontWeight.Bold : FontWeight.Normal)
            .fontStyle(span.italic ? FontStyle.Italic : FontStyle.Normal)
            .fontColor(span.code ? this.accentColor : this.bodyColor())
            .decoration({
              type: span.strike ? TextDecorationType.LineThrough : TextDecorationType.None,
              color: this.bodyColor()
            })
            .lineHeight(this.mergedSpanLineHeight(span))
            .fontFamily(span.code ? this.codeFamily : this.bodyFamily)
        }
      }, (span: MergedSpan, index: number): string =>
        `${index}|${span.text.length}|${span.href.length}|${span.marker ? 1 : 0}|${span.separator ? 1 : 0}`)
    }
    .fontSize(this.bodySize)
    .fontFamily(this.bodyFamily)
    .lineHeight(this.bodySize * 1.55)
    .width('100%')
    .textAlign(TextAlign.Start)
    .copyOption(CopyOptions.LocalDevice)
    .editMenuOptions(this.mergedQuoteMenu(start))
  }

  private cellBlock(value: string): MdBlock {
    const text = value.length ? repairMobileLinkTargets(value) : ' ';
    return { kind: MdBlockKind.PARAGRAPH, level: 0, ordered: false, marker: '', lang: '',
      closed: true, spans: parseInline(text), text: text };
  }

  private tableSize(table: MarkdownTable): number {
    // Keep a bounded number of cells mounted even for wide replies.
    return Math.min(20, Math.floor(120 / table.widths.length));
  }

  private tableStart(index: number, table: MarkdownTable): number {
    if (this.locateOffset >= 0 && this.searchBlock() === index && this.locatedCell) {
      const size = this.tableSize(table);
      return Math.floor(Math.max(0, this.locatedCell.row - 1) / size) * size;
    }
    const start = this.tableOffsets[index] ?? 0;
    return start < table.rows.length - 1 ? start : 0;
  }

  private turnTable(index: number, table: MarkdownTable, direction: number): void {
    const next = this.tableStart(index, table) + this.tableSize(table) * direction;
    if (next < 0 || next >= table.rows.length - 1) return;
    if (index === this.locatedIndex) { this.locatedCell = undefined; }
    const offsets = this.tableOffsets.slice();
    offsets[index] = next;
    this.tableOffsets = offsets;
  }

  private tableScroller(index: number): Scroller {
    let scroller = this.tableScrollers.get(index);
    if (!scroller) {
      scroller = new Scroller();
      this.tableScrollers.set(index, scroller);
    }
    return scroller;
  }

  private cellMatches(index: number, row: number, column: number): boolean {
    return index >= 0 && this.locateOffset >= 0 && this.searchBlock() === index &&
      this.locatedCell?.row === row && this.locatedCell?.column === column;
  }

  private revealCell(index: number, table: MarkdownTable, row: number, column: number): void {
    const offset = this.locateOffset;
    this.getUIContext().postFrameCallback(new StreamFadeFrame((): void => {
      if (offset !== this.locateOffset || !this.cellMatches(index, row, column)) { return; }
      const start = this.tableStart(index, table);
      if (this.tableOffsets[index] !== start) {
        const pages = this.tableOffsets.slice();
        pages[index] = start;
        this.tableOffsets = pages;
      }
      if (table.widths.length < 4) { return; }
      let left = 0;
      for (let i = 0; i < column; i++) { left += this.columnWidth(table, i, ''); }
      try { this.tableScroller(index).scrollTo({ xOffset: left, yOffset: 0, animation: false }); }
      catch (_err) { /* The containing reply was detached. */ }
    }));
  }

  // Subscribe live cells to incoming text so growing column widths update in place.
  private columnWidth(table: MarkdownTable, column: number, _source: string): number {
    return Math.round(table.widths[column] * Math.max(1, this.bodySize / 15));
  }

  @Builder
  tableCell(value: string, table: MarkdownTable, header: boolean, column: number) {
    this.richTextBlock(this.cellBlock(value), Math.max(12, this.bodySize - 1),
      header ? FontWeight.Bold : FontWeight.Normal, this.bodyColor(),
      table.align[column] === 'right' ? TextAlign.End : table.align[column] === 'center' ? TextAlign.Center : TextAlign.Start)
  }

  @Builder
  tableCells(values: string[], table: MarkdownTable, header: boolean, index: number, row: number) {
    Row() {
      ForEach(values, (value: string, column: number) => {
        if (this.cellMatches(index, row, column)) {
          Column() {
            this.tableCell(value, table, header, column)
          }
          .id('reply-content-line-' + this.locateId)
          .backgroundColor('#435E97FF').borderRadius(6)
          .width(this.columnWidth(table, column, ''))
          .layoutWeight(table.widths.length < 4 ? 1 : 0)
          .padding({ left: 10, right: 10, top: 9, bottom: 9 })
          .onAppear((): void => { this.revealCell(index, table, row, column); })
        } else {
          Column() {
            this.tableCell(value, table, header, column)
          }
          .width(this.columnWidth(table, column, this.streaming ? this.text : ''))
          .layoutWeight(table.widths.length < 4 ? 1 : 0)
          .padding({ left: 10, right: 10, top: 9, bottom: 9 })
        }
      }, (_value: string, column: number) => String(column))
    }
    .alignItems(VerticalAlign.Center)
    .backgroundColor(header ? this.codeBackground : Color.Transparent)
    .border({ width: { top: header ? 0 : 0.5 }, color: this.dividerColor })
  }

  // The text argument registers a render dependency for retained ForEach blocks.
  private liveTableRows(index: number, _text: string): string[][] {
    const table = this.liveTables?.[index]?.table;
    return table ? table.rows.slice(1, 1 + this.tableSize(table)) : [];
  }

  private liveTableCount(index: number, _text: string): number {
    return Math.max(0, (this.liveTables?.[index]?.table.rows.length ?? 1) - 1);
  }

  @Builder
  liveGrid(index: number, table: MarkdownTable) {
    Column() {
      this.tableCells(table.rows[0], table, true, -1, 0)
      ForEach(this.liveTableRows(index, this.text), (values: string[]) => {
        this.tableCells(values, table, false, -1, 0)
      }, (values: string[], row: number): string => row + 1 < (this.liveTables?.[index]?.committed ?? 0)
        ? String(row) : String(row) + ':' + JSON.stringify(values))
    }
  }

  @Builder
  liveTableView(index: number, live: LiveMarkdownTable | undefined) {
    if (live !== undefined) {
      Column({ space: 4 }) {
        if (live.table.widths.length < 4) {
          this.liveGrid(index, live.table)
        } else {
          Scroll() {
            this.liveGrid(index, live.table)
          }.width('100%').align(Alignment.Start)
          .scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Auto)
        }
        Text($r('app.string.chat_table_stream', this.liveTableCount(index, this.text)))
          .width('100%').height(32).fontSize(12).fontColor(this.secondaryColor)
          .textAlign(TextAlign.End).padding({ right: 10 })
      }
      .width('100%').borderRadius(12).clip(true)
      .border({ width: 0.5, color: this.dividerColor })
    }
  }

  @Builder
  tableRows(table: MarkdownTable, start: number, index: number) {
    Column() {
      this.tableCells(table.rows[0], table, true, index, 0)
      ForEach(table.rows.slice(start + 1, start + 1 + this.tableSize(table)), (values: string[], row: number) => {
        this.tableCells(values, table, false, index, start + row + 1)
      }, (_values: string[], row: number) => String(start + row))
    }
  }

  @Builder
  tableOrText(block: MdBlock, index: number, table: MarkdownTable | undefined) {
    if (table !== undefined) {
      Column({ space: 4 }) {
        // Remount only the rows when paging, keeping the horizontal viewport in place.
        if (table.widths.length < 4) {
          ForEach([this.tableStart(index, table)], (start: number) => {
            this.tableRows(table, start, index)
          }, (start: number): string => String(start))
        } else {
          Scroll(this.tableScroller(index)) {
            Column() {
              ForEach([this.tableStart(index, table)], (start: number) => {
                this.tableRows(table, start, index)
              }, (start: number): string => String(start))
            }
          }
          .width('100%')
          .align(Alignment.Start)
          .scrollable(ScrollDirection.Horizontal)
          .scrollBar(BarState.Auto)
        }
        Row({ space: 4 }) {
          if (table.rows.length - 1 > this.tableSize(table)) {
            Button($r('app.string.mobile_files_previous'))
              .height(32).fontSize(12).fontColor(this.accentColor).backgroundColor(Color.Transparent)
              .enabled(this.tableStart(index, table) > 0)
              .onClick((): void => { this.turnTable(index, table, -1); })
            Text($r('app.string.chat_table_range', this.tableStart(index, table) + 1,
              Math.min(table.rows.length - 1, this.tableStart(index, table) + this.tableSize(table)), table.rows.length - 1))
              .fontSize(11).fontColor(this.secondaryColor)
            Button($r('app.string.mobile_files_next'))
              .height(32).fontSize(12).fontColor(this.accentColor).backgroundColor(Color.Transparent)
              .enabled(this.tableStart(index, table) + this.tableSize(table) < table.rows.length - 1)
              .onClick((): void => { this.turnTable(index, table, 1); })
          }
          Blank()
          Button($r('app.string.chat_table_copy'))
            .height(32).fontSize(12).fontColor(this.secondaryColor).backgroundColor(Color.Transparent)
            .padding({ left: 10, right: 10 }).focusOnTouch(false)
            .onClick((): void => { copyMobileText(this.getUIContext(), block.text); })
        }.width('100%')
      }
      .width('100%').borderRadius(12).clip(true)
      .border({ width: 0.5, color: this.dividerColor })
    } else {
      this.inlineText(block, this.bodySize, FontWeight.Normal, this.bodyColor())
    }
  }

  @Builder
  fadeInlineText(block: MdBlock, size: number, weight: FontWeight, color: string) {
    StreamFadeText({
      spans: block.spans,
      split: this.fadeStartOf(block),
      suffixText: '',
      textSize: size,
      lineHeightValue: size * 1.55,
      inlineSize: this.inlineCodeSize(size),
      weight: weight,
      color: color,
      accentColor: this.accentColor,
      bodyFamily: this.bodyFamily,
      codeFamily: this.codeFamily,
      onOpenLink: (href: string): void => { this.openLink(href); }
    })
      .width('100%')
      .layoutWeight(block.kind === MdBlockKind.LIST_ITEM ? 1 : 0)
  }

  private codeLanguage(info: string): ResourceStr {
    return codeHint(info) || $r('app.string.chat_code_label');
  }

  // Only mounted, complete fences pay for lexing. A still-growing fence keeps its existing fade.
  private syntaxFor(block: MdBlock): CodeRun[] {
    if (this.streaming && !block.closed) { return []; }
    const previous = this.syntaxCache.get(block);
    if (previous !== undefined) { return previous; }
    const runs = codeRuns(block.text, block.lang);
    this.syntaxCache.set(block, runs);
    return runs;
  }

  private tokenColor(kind: string): string {
    return codeColor(kind, isNativeDark(), this.bodyColor());
  }

  private useLongCode(block: MdBlock): boolean {
    return (block.closed || !this.streaming) && block.text.length > 192 && block.text.length <= 32768 &&
      !!codeHint(block.lang) && this.syntaxFor(block).length === 0;
  }

  @Builder
  codeText(block: MdBlock, horizontal: boolean) {
    if (this.useLongCode(block) || this.lineOffset(block) >= 0) {
      MobileLongCodeText({
        source: block.text, info: block.lang, horizontal: horizontal,
        matchId: this.locateId, matchOffset: this.lineOffset(block),
        codeSize: this.codeSize, line: this.codeLineHeight(), family: this.codeFamily,
        foreground: this.bodyColor(), dark: isNativeDark(), menu: this.blockMenu(block)
      })
    } else {
      Text() {
        if (this.syntaxFor(block).length > 0) {
          ForEach(this.syntaxFor(block), (run: CodeRun) => {
            Span(run.text).fontColor(this.tokenColor(run.kind))
          }, (_run: CodeRun, index: number): string => String(index))
        } else {
          Span(block.text).fontColor(this.bodyColor())
        }
      }
      .fontSize(this.codeSize)
      .lineHeight(this.codeLineHeight())
      .fontFamily(this.codeFamily)
      .width(horizontal ? undefined : '100%')
      .textAlign(TextAlign.Start)
      .copyOption(CopyOptions.LocalDevice)
      .editMenuOptions(this.blockMenu(block))
    }
  }

  private toggleCodeWrap(key: string): void {
    if (this.horizontalCode.includes(key)) {
      this.horizontalCode = this.horizontalCode.filter((value: string): boolean => value !== key);
    } else {
      this.horizontalCode = this.horizontalCode.concat([key]);
    }
  }

  @Builder
  codeBlock(block: MdBlock, key: string) {
    Column({ space: 4 }) {
      Row() {
        Text(this.codeLanguage(block.lang))
          .fontSize(11)
          .fontColor(this.secondaryColor)
          .copyOption(CopyOptions.None)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)
        if (block.text.length > 0) {
          Button(this.horizontalCode.includes(key) ? $r('app.string.chat_code_wrap') : $r('app.string.chat_code_scroll'))
            .fontSize(12).height(32).fontColor(this.secondaryColor).backgroundColor(Color.Transparent)
            .padding({ left: 8, right: 8 }).focusOnTouch(false)
            .onClick((): void => { this.toggleCodeWrap(key); })
        }
        Button({ type: ButtonType.Circle }) {
          WebUiIcon({ glyph: WebUiGlyph.COPY, iconSize: 15, color: this.secondaryColor })
        }
        .width(32)
        .height(32)
        .backgroundColor(Color.Transparent)
        .accessibilityText($r('app.string.chat_copy_code'))
        .enabled(block.text.length > 0)
        .onClick(() => { copyMobileText(this.getUIContext(), block.text); })
      }
      .width('100%')
      if (this.horizontalCode.includes(key)) {
        Scroll() {
          this.codeText(block, true)
        }
        .width('100%')
        .scrollable(ScrollDirection.Horizontal)
        .scrollBar(BarState.Auto)
        .align(Alignment.Start)
      } else if (this.fadeStartOf(block) >= 0) {
        this.fadeCodeText(block)
      } else {
        this.codeText(block, false)
      }
    }
    .width('100%')
    .padding(10)
    .borderRadius(10)
    .backgroundColor(this.codeBackground)
    .border({ width: 0.5, color: this.dividerColor })
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  fadeCodeText(block: MdBlock) {
    StreamFadeText({
      spans: [fadeSpan(block.text)],
      split: this.fadeStartOf(block),
      suffixText: '',
      textSize: this.codeSize,
      lineHeightValue: this.codeLineHeight(),
      inlineSize: this.codeSize + 1,
      weight: FontWeight.Normal,
      color: this.bodyColor(),
      accentColor: this.accentColor,
      bodyFamily: this.codeFamily,
      codeFamily: this.codeFamily,
      onOpenLink: (href: string): void => { this.openLink(href); }
    })
      .width('100%')
  }

  private listMarkerWidth(block: MdBlock): number {
    const width: number = Math.ceil(block.marker.length * this.bodySize * 0.68);
    return width > 24 ? width : 24;
  }

  @Builder
  listRow(block: MdBlock) {
    Row({ space: 8 }) {
      Text(block.marker)
        .fontSize(this.bodySize)
        .fontWeight(FontWeight.Normal)
        .fontFamily(this.bodyFamily)
        .lineHeight(this.bodySize * 1.55)
        .fontColor(this.accentColor)
        .textAlign(TextAlign.End)
        .copyOption(this.settledSelection() ? CopyOptions.LocalDevice : CopyOptions.None)
        .constraintSize({ minWidth: this.listMarkerWidth(block) })
        .width(24)
      this.inlineText(block, this.bodySize, FontWeight.Normal, this.bodyColor())
    }
    .width('100%')
    .alignItems(VerticalAlign.Top)
  }

  @Builder
  quoteBlock(block: MdBlock) {
    Column() {
      this.inlineText(block, this.quoteSize(), FontWeight.Normal, this.secondaryColor)
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .padding({ left: 10, top: 2, bottom: 2 })
    .border({ width: { left: 3 }, color: this.accentColor })
  }

  private mentionPath(code: boolean, href: string, text: string): string {
    if (!code || href || this.streaming || !this.onMentionFile || !this.fileMentions ||
      text.length > 4096 || /^https?:/i.test(text)) { return ''; }
    return this.fileMentions.get(text.replace(/\r?\n/g, ' ')) ?? '';
  }

  private openMention(text: string): void {
    const path = this.mentionPath(true, '', text);
    if (path && this.onMentionFile) { this.onMentionFile(text.replace(/\r?\n/g, ' '), path); }
  }

  private linkAvailable(href: string): boolean {
    return isOpenableUrl(href) || (!this.streaming && resolveMobileFileLink(href, this.workspace, this.documentPath) !== undefined);
  }

  private openWebLinkDialog(href: string): void {
    if (!isOpenableUrl(href)) { return; }
    const url: string = href.trim();
    const shown: string = linkDisplayText(url);
    const masked: boolean = shown !== url;
    const ui: UIContext = this.getUIContext();
    ui.showAlertDialog({
      title: masked ? $r('app.string.chat_link_open_title_masked') : $r('app.string.chat_link_open_title'),
      message: shown,
      systemMaterial: dialogMaterial(),
      autoCancel: true,
      cancel: (): void => {},
      buttons: [
        { value: $r('app.string.chat_link_open_cancel'), action: (): void => {} },
        { value: $r('app.string.chat_link_open_copy'), action: (): void => { copyMobileText(ui, url); } },
        {
          value: $r('app.string.chat_link_open_browser'),
          action: (): void => {
            if (!isOpenableUrl(url)) { return; }
            openExternalUrl(url).catch((_err: Object): void => {});
          }
        }
      ]
    });
  }

  private openLink(href: string): void {
    if (this.onWebLink) { this.onWebLink(href); return; }
    if (isOpenableUrl(href)) {
      this.openWebLinkDialog(href);
      return;
    }
    if (!this.streaming) {
      const target: MobileFileLink | undefined = resolveMobileFileLink(href, this.workspace, this.documentPath);
      if (target !== undefined) {
        this.onFileLink(target);
      }
    }
  }
}

