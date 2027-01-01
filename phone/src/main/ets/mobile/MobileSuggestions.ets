/**
 * 输入触发建议面板：文件、目录、会话、技能与命令候选的紧凑浮层。
 * 原生沉浸光感面板，最多露出 3 行半（约 160vp），更多候选在面板内滚动；
 * 整块面板与关闭按钮不参与焦点链，点按不抢输入框键盘焦点，无按压缩小。
 */
import { fileArtwork } from './MobileFileArtwork';
import { immersiveMaterialSupported, tintedMaterial } from 'platform';
import { Light, isNativeDark, RADIUS_CARD, topControlLightColor } from './MobileTheme';
import { WebUiGlyph, WebUiIcon } from './WebUiIcon';

export interface MobileSuggestion {
  inlineDefinition?: string;
  kind: string;
  title: string;
  detail: string;
  insert: string;
  ticket?: number;
}

interface BrowseSegment {
  label: string;
  destination: string;
}

const SUGGESTION_ROW_HEIGHT: number = 40;
const SUGGESTION_LIST_MAX_HEIGHT: number = 154;
const BROWSE_HEADER_HEIGHT: number = 36;
const BROWSE_CRUMB_HEIGHT: number = 32;
const BROWSE_CRUMB_MAX_WIDTH: number = 132;
const BROWSE_BUTTON_SIZE: number = 40;
// 技能与命令名较短时仍可露出精简副文；较长时优先保证全名完整显示。
const SUGGESTION_SHORT_TITLE_MAX: number = 9;
const PANEL_TINT_DARK: string = '#EB16171C';
const PANEL_TINT_LIGHT: string = '#F2FFFFFF';

@Component
export struct MobileSuggestions {
  @Prop items: MobileSuggestion[] = [];
  onPick: (item: MobileSuggestion) => void = (_item: MobileSuggestion): void => {};
  onClose: () => void = (): void => {};
  onBrowse: (item: MobileSuggestion, destination: string) => void =
    (_item: MobileSuggestion, _destination: string): void => {};
  @State private materialSupported: boolean = false;

  aboutToAppear(): void {
    this.materialSupported = immersiveMaterialSupported();
  }

  private hasDetail(item: MobileSuggestion): boolean {
    return item.kind !== 'file' && !this.isDirectory(item) && item.detail.length > 0;
  }

  private isDirectory(item: MobileSuggestion): boolean {
    return item.kind === 'folder' || item.kind === 'directory';
  }

  private hasParent(): boolean {
    return this.items.length > 0 && this.items[0].kind === 'parent';
  }

  private candidateItems(): MobileSuggestion[] {
    return this.hasParent() ? this.items.slice(1) : this.items;
  }

  private hasPanelContent(): boolean {
    return this.items.length > 0;
  }

  private browseSegments(title: string): BrowseSegment[] {
    const normalized: string = title;
    const result: BrowseSegment[] = [];
    if (normalized.length === 0) {
      return result;
    }
    const parts: string[] = normalized.split('/');
    let prefix: string = '';
    for (let i: number = 0; i < parts.length; i++) {
      const part: string = parts[i];
      if (part.length === 0) {
        continue;
      }
      prefix = prefix.length === 0 ? part : prefix + '/' + part;
      result.push({ label: part, destination: prefix });
    }
    return result;
  }

  private browseParentDestination(title: string): string {
    const segments: BrowseSegment[] = this.browseSegments(title);
    if (segments.length <= 1) {
      return '';
    }
    return segments[segments.length - 2].destination;
  }

  private isCurrentBrowse(title: string, destination: string): boolean {
    return title === destination;
  }

  private preferFullTitle(item: MobileSuggestion): boolean {
    return item.kind === 'skill' || item.kind === 'command';
  }

  private shortcutLabel(item: MobileSuggestion): Resource | undefined {
    if (item.kind === 'command') {
      switch (item.title) {
        case '/file': return $r('app.string.mobile_suggest_file');
        case '/model': return $r('app.string.mobile_suggest_model');
        case '/permission': return $r('app.string.mobile_suggest_permission');
        case '/feedback': return $r('app.string.mobile_session_feedback_title');
        case '/export': return $r('app.string.mobile_suggest_export');
      }
    }
    if (item.kind === 'skill') {
      switch (item.title) {
        case '/office': return $r('app.string.mobile_suggest_office');
        case '/dsh-doc': return $r('app.string.mobile_suggest_docs');
        case '/dsh-upgrade-plugin': return $r('app.string.mobile_suggest_upgrade');
      }
    }
    return undefined;
  }

  private showsDetail(item: MobileSuggestion): boolean {
    if (!this.hasDetail(item)) {
      return false;
    }
    if (item.inlineDefinition) { return true; }
    if (this.preferFullTitle(item)) {
      return item.title.length <= SUGGESTION_SHORT_TITLE_MAX;
    }
    return true;
  }

  private detailMaxWidth(item: MobileSuggestion): string {
    return this.preferFullTitle(item) ? '30%' : '34%';
  }

  @Builder
  KindIcon(kind: string, title: string) {
    if (kind === 'folder' || kind === 'directory') {
      Image(fileArtwork(title, true)).width(19).height(19)
    } else if (kind === 'session') {
      SymbolGlyph($r('sys.symbol.message'))
        .fontSize(16)
        .fontColor([Light.TEXT_SECONDARY])
    } else if (kind === 'skill') {
      WebUiIcon({ glyph: WebUiGlyph.SKILL, iconSize: 17, color: Light.TEXT_SECONDARY, strokeWidth: 1.15 })
    } else if (kind === 'command') {
      SymbolGlyph($r('sys.symbol.code'))
        .fontSize(16)
        .fontColor([Light.TEXT_SECONDARY])
    } else {
      Image(fileArtwork(title)).width(19).height(19)
    }
  }

  @Builder
  SuggestionMain(item: MobileSuggestion) {
    Row({ space: 9 }) {
      Stack({ alignContent: Alignment.Center }) {
        this.KindIcon(item.kind, item.title)
      }
      .width(28)
      .height(28)
      .borderRadius(9)
      .backgroundColor(Light.TILE_BG)
      .border({ width: 0.5, color: Light.TILE_BORDER })

      Text(item.inlineDefinition === '@deepseek-ai/dsh-command-compact' ? $r('app.string.mobile_inline_compact') :
        (this.shortcutLabel(item) ?? item.title))
        .fontSize(15)
        .fontWeight(FontWeight.Medium)
        .fontColor(Light.TEXT)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1)

      if (this.shortcutLabel(item)) {
        Text(item.title)
          .fontSize(12)
          .fontColor(Light.TEXT_SECONDARY)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .constraintSize({ maxWidth: '58%' })
      } else if (this.showsDetail(item)) {
        Text(item.detail)
          .fontSize(12)
          .fontColor(Light.TEXT_TERTIARY)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .textAlign(TextAlign.End)
          .constraintSize({ maxWidth: this.detailMaxWidth(item) })
      }
    }
    .layoutWeight(1)
    .height(SUGGESTION_ROW_HEIGHT)
    .padding({ left: 6, right: 8 })
    .borderRadius(12)
    .alignItems(VerticalAlign.Center)
    .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
    .accessibilityGroup(true)
    .accessibilityText(this.hasDetail(item) ? item.title + ' ' + item.detail : item.title)
    .focusable(false)
    .focusOnTouch(false)
    .onClick((): void => {
      this.onPick(item);
    })
  }

  @Builder
  BrowseButton(item: MobileSuggestion) {
    Stack({ alignContent: Alignment.Center }) {
      SymbolGlyph($r('sys.symbol.chevron_right'))
        .fontSize(13)
        .fontWeight(FontWeight.Medium)
        .fontColor([Light.TEXT_TERTIARY])
    }
    .width(BROWSE_BUTTON_SIZE)
    .height(BROWSE_BUTTON_SIZE)
    .borderRadius(10)
    .backgroundColor(Color.Transparent)
    .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
    .accessibilityText($r('app.string.mobile_reference_browse_enter'))
    .focusable(false)
    .focusOnTouch(false)
    .onClick((): void => {
      this.onBrowse(item, '');
    })
  }

  @Builder
  SuggestionRow(item: MobileSuggestion) {
    Row() {
      this.SuggestionMain(item)
      if (this.isDirectory(item)) {
        this.BrowseButton(item)
      }
    }
    .width('100%')
    .height(SUGGESTION_ROW_HEIGHT)
    .alignItems(VerticalAlign.Center)
  }

  @Builder
  BrowseUp(header: MobileSuggestion) {
    Stack({ alignContent: Alignment.Center }) {
      SymbolGlyph($r('sys.symbol.chevron_left'))
        .fontSize(15)
        .fontWeight(FontWeight.Medium)
        .fontColor([Light.TEXT_SECONDARY])
    }
    .width(36)
    .height(32)
    .borderRadius(9)
    .backgroundColor(Color.Transparent)
    .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
    .accessibilityText(header.title ? $r('app.string.mobile_reference_browse_up') : $r('app.string.mobile_reference_browse_results'))
    .focusable(false)
    .focusOnTouch(false)
    .onClick((): void => {
      this.onBrowse(header, this.browseParentDestination(header.title));
    })
  }

  @Builder
  BrowseCrumb(header: MobileSuggestion, label: ResourceStr, destination: string) {
    Row() {
      Text(label)
        .fontSize(12)
        .fontWeight(this.isCurrentBrowse(header.title, destination) ? FontWeight.Medium : FontWeight.Regular)
        .fontColor(this.isCurrentBrowse(header.title, destination) ? Light.TEXT : Light.TEXT_SECONDARY)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .constraintSize({ maxWidth: BROWSE_CRUMB_MAX_WIDTH - 12 })
    }
    .height(BROWSE_CRUMB_HEIGHT)
    .padding({ left: 6, right: 6 })
    .borderRadius(8)
    .backgroundColor(this.isCurrentBrowse(header.title, destination) ? Light.TILE_BG : Color.Transparent)
    .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
    .accessibilityGroup(true)
    .focusable(false)
    .focusOnTouch(false)
    .onClick((): void => {
      this.onBrowse(header, destination);
    })
  }

  @Builder
  BrowseHeader(header: MobileSuggestion) {
    Column() {
      Row() {
        this.BrowseUp(header)
        Scroll() {
          Row({ space: 1 }) {
            this.BrowseCrumb(header, $r('app.string.mobile_reference_browse_root'), '')
            ForEach(this.browseSegments(header.title), (segment: BrowseSegment) => {
              SymbolGlyph($r('sys.symbol.chevron_right'))
                .fontSize(9)
                .fontColor([Light.TEXT_TERTIARY])
              this.BrowseCrumb(header, segment.label, segment.destination)
            }, (segment: BrowseSegment) => JSON.stringify([segment.destination, segment.label]))
          }
          .height(BROWSE_HEADER_HEIGHT)
          .alignItems(VerticalAlign.Center)
        }
        .layoutWeight(1)
        .height(BROWSE_HEADER_HEIGHT)
        .align(Alignment.Start)
        .scrollable(ScrollDirection.Horizontal)
        .scrollBar(BarState.Off)
        .edgeEffect(EdgeEffect.None)
        .accessibilityText($r('app.string.mobile_reference_browse_trail'))
        .focusable(false)
        .focusOnTouch(false)
      }
      .width('100%')
      .height(BROWSE_HEADER_HEIGHT)
      .alignItems(VerticalAlign.Center)
      .padding({ left: 2 })
      Divider()
        .strokeWidth(0.5)
        .color(Light.DIVIDER)
    }
    .width('100%')
  }

  @Builder
  BrowseStatus(label: Resource) {
    Row() {
      Text(label)
        .fontSize(12)
        .fontColor(Light.TEXT_TERTIARY)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
    }
    .width('100%')
    .height(32)
    .padding({ left: 9, right: 9 })
    .alignItems(VerticalAlign.Center)
    .accessibilityGroup(true)
    .accessibilityText(label)
    .focusable(false)
    .focusOnTouch(false)
  }

  @Builder
  CloseButton() {
    Column() {
      Button({ type: ButtonType.Circle }) {
        SymbolGlyph($r('sys.symbol.xmark'))
          .fontSize(14)
          .fontWeight(FontWeight.Medium)
          .fontColor([Light.TEXT_SECONDARY])
      }
      .width(38)
      .height(38)
      .backgroundColor(Light.TILE_BG)
      .border({ width: 0.5, color: Light.TILE_BORDER })
      .clickEffect(null)
      .stateStyles({ pressed: { .opacity(0.6) } })
      .responseRegion({ x: -3, y: -3, width: 44, height: 44 })
      .accessibilityText($r('app.string.mobile_suggestions_close'))
      .focusable(false)
      .focusOnTouch(false)
      .onClick((): void => {
        this.onClose();
      })
    }
    .padding({ left: 3, top: 1 })
  }

  build() {
    Row() {
      if (this.hasPanelContent()) {
        Column() {
          if (this.hasParent()) {
            ForEach([this.items[0]], (header: MobileSuggestion) => {
              this.BrowseHeader(header)
            }, (header: MobileSuggestion): string => String(header.ticket) + '/' + header.title)
          }
          if (this.candidateItems().length > 0) {
            List({ space: 2 }) {
              ForEach(this.candidateItems(), (item: MobileSuggestion, index: number) => {
                ListItem() {
                  this.SuggestionRow(item)
                }
              }, (item: MobileSuggestion, index: number) =>
                JSON.stringify([index, item.ticket, item.kind, item.title, item.detail, item.insert, item.inlineDefinition]))
            }
            .width('100%')
            .constraintSize({ maxHeight: SUGGESTION_LIST_MAX_HEIGHT })
            .padding({ top: 4, bottom: 4, left: 2, right: 2 })
            .scrollBar(BarState.Auto)
            .edgeEffect(EdgeEffect.None)
            .accessibilityText($r('app.string.mobile_suggestions_list'))
            .focusable(false)
            .focusOnTouch(false)
          } else if (this.hasParent() && this.items[0].detail === 'loading') {
            this.BrowseStatus($r('app.string.mobile_reference_browse_loading'))
          } else if (this.hasParent() && this.items[0].detail === 'empty') {
            this.BrowseStatus($r('app.string.mobile_reference_browse_empty'))
          }
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start)

        this.CloseButton()
      }
    }
    .width('100%')
    .padding({ left: 5, right: 4, top: 3, bottom: 3 })
    .alignItems(VerticalAlign.Top)
    .borderRadius(RADIUS_CARD)
    .backgroundColor(this.materialSupported ? (isNativeDark() ? PANEL_TINT_DARK : PANEL_TINT_LIGHT) : Light.CARD_STRONG)
    .border({ width: this.materialSupported ? 0 : 0.5, color: Light.CARD_BORDER })
    .shadow(this.materialSupported ? { radius: 0, color: '#00000000', offsetX: 0, offsetY: 0 }
      : { radius: 16, color: Light.SHADOW_CARD, offsetX: 0, offsetY: 6 })
    .systemMaterial(tintedMaterial('thick', false, isNativeDark() ? PANEL_TINT_DARK : PANEL_TINT_LIGHT, true,
      topControlLightColor(isNativeDark())))
    .visibility(this.hasPanelContent() ? Visibility.Visible : Visibility.None)
  }
}
