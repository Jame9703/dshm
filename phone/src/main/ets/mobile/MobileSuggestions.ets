/**
 * 输入触发建议面板：文件、目录、会话、技能与命令候选的紧凑浮层。
 * 原生沉浸光感面板，最多露出 3 行半（约 160vp），更多候选在面板内滚动；
 * 整块面板与关闭按钮不参与焦点链，点按不抢输入框键盘焦点，无按压缩小。
 */
import { immersiveMaterialSupported, tintedMaterial } from 'platform';
import { Light, isNativeDark, RADIUS_CARD, topControlLightColor } from './MobileTheme';
import { WebUiGlyph, WebUiIcon } from './WebUiIcon';

export interface MobileSuggestion {
  kind: string;
  title: string;
  detail: string;
  insert: string;
}

const SUGGESTION_ROW_HEIGHT: number = 40;
const SUGGESTION_LIST_MAX_HEIGHT: number = 154;
// 技能与命令名较短时仍可露出精简副文；较长时优先保证全名完整显示。
const SUGGESTION_SHORT_TITLE_MAX: number = 9;
const PANEL_TINT_DARK: string = '#EB16171C';
const PANEL_TINT_LIGHT: string = '#F2FFFFFF';

@Component
export struct MobileSuggestions {
  @Prop items: MobileSuggestion[] = [];
  onPick: (item: MobileSuggestion) => void = (_item: MobileSuggestion): void => {};
  onClose: () => void = (): void => {};
  @State private materialSupported: boolean = false;

  aboutToAppear(): void {
    this.materialSupported = immersiveMaterialSupported();
  }

  private hasDetail(item: MobileSuggestion): boolean {
    return item.detail.length > 0;
  }

  private preferFullTitle(item: MobileSuggestion): boolean {
    return item.kind === 'skill' || item.kind === 'command';
  }

  private showsDetail(item: MobileSuggestion): boolean {
    if (item.detail.length === 0) {
      return false;
    }
    if (this.preferFullTitle(item)) {
      return item.title.length <= SUGGESTION_SHORT_TITLE_MAX;
    }
    return true;
  }

  private detailMaxWidth(item: MobileSuggestion): string {
    return this.preferFullTitle(item) ? '30%' : '34%';
  }

  @Builder
  KindIcon(kind: string) {
    if (kind === 'folder' || kind === 'directory') {
      SymbolGlyph($r('sys.symbol.folder'))
        .fontSize(16)
        .fontColor([Light.TEXT_SECONDARY])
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
      SymbolGlyph($r('sys.symbol.doc_text'))
        .fontSize(16)
        .fontColor([Light.TEXT_SECONDARY])
    }
  }

  @Builder
  SuggestionRow(item: MobileSuggestion) {
    Row({ space: 9 }) {
      Stack({ alignContent: Alignment.Center }) {
        this.KindIcon(item.kind)
      }
      .width(28)
      .height(28)
      .borderRadius(9)
      .backgroundColor(Light.TILE_BG)
      .border({ width: 0.5, color: Light.TILE_BORDER })

      Text(item.title)
        .fontSize(15)
        .fontWeight(FontWeight.Medium)
        .fontColor(Light.TEXT)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1)

      if (this.showsDetail(item)) {
        Text(item.detail)
          .fontSize(12)
          .fontColor(Light.TEXT_TERTIARY)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .textAlign(TextAlign.End)
          .constraintSize({ maxWidth: this.detailMaxWidth(item) })
      }
    }
    .width('100%')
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
      if (this.items.length > 0) {
        List({ space: 2 }) {
          ForEach(this.items, (item: MobileSuggestion) => {
            ListItem() {
              this.SuggestionRow(item)
            }
          }, (item: MobileSuggestion, index: number) => JSON.stringify([index, item.kind, item.title, item.detail, item.insert]))
        }
        .layoutWeight(1)
        .constraintSize({ maxHeight: SUGGESTION_LIST_MAX_HEIGHT })
        .padding({ top: 4, bottom: 4, left: 2, right: 2 })
        .scrollBar(BarState.Auto)
        .edgeEffect(EdgeEffect.None)
        .accessibilityText($r('app.string.mobile_suggestions_list'))
        .focusable(false)
        .focusOnTouch(false)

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
    .visibility(this.items.length > 0 ? Visibility.Visible : Visibility.None)
  }
}