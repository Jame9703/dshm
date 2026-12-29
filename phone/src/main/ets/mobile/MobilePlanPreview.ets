/**
 * 手机原生壁 · 计划卡片与只读计划预览。
 * 计划卡片对应 WebUI PlanCard：文件图标、单行标题与已审核 / 已请求修改状态，不使用阴影和缩放动画。
 * 预览对应 WebUI PlanPreview：嵌入现有 sheet 的全高只读 Markdown 正文，复用 MarkdownView，
 * 底部提供复制 Markdown 与原文 / 排版切换，按钮沿用工作区的半透明着色和系统沉浸光感材质。
 */
import { PreviewKind } from 'appstate';
import type { FilePreview } from 'appstate';
import { MobileFileReader } from './MobileWorkspace';
import { MobileSheetActions } from './MobileSheetActions';
import { actionButtonMaterial, immersiveMaterialSupported } from 'platform';
import { Light, accentTint, neutralText, neutralTint } from './MobileTheme';
import { copyMobileText, MarkdownView } from './MarkdownView';
import { fileArtwork } from './MobileFileArtwork';

@Component
export struct MobilePlanTile {
  @Prop title: string = '';
  @Prop status: string = '';
  onOpen: () => void = (): void => {};

  build() {
    Row({ space: 10 }) {
      Image(fileArtwork('plan.md')).width(29).height(29).objectFit(ImageFit.Contain)
      Column({ space: 3 }) {
        Text(this.title)
          .fontSize(14)
          .fontWeight(FontWeight.Medium)
          .fontColor(Light.TEXT)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
        Row({ space: 6 }) {
          Text($r('app.string.mobile_plan_document')).fontSize(12).fontColor(Light.TEXT_SECONDARY)
          if (this.status.length > 0) {
            Text(this.status).fontSize(12).fontColor(Light.TEXT_SECONDARY).maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
          }
        }.width('100%')
      }.layoutWeight(1).alignItems(HorizontalAlign.Start)
      Text($r('app.string.mobile_plan_open')).fontColor(Light.ACCENT).fontSize(13)
        .fontWeight(FontWeight.Medium)
    }
    .width('100%')
    .constraintSize({ minHeight: 52 })
    .padding({ left: 10, right: 12, top: 8, bottom: 8 })
    .borderRadius(16)
    .backgroundColor(Light.SURFACE)
    .border({ width: 0.5, color: Light.TILE_BORDER })
    .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
    .accessibilityGroup(true)
    .accessibilityDescription($r('app.string.mobile_plan_open_title', this.title))
    .onClick((): void => { this.onOpen(); })
  }
}

@Component
export struct MobilePlanPreview {
  @Prop markdown: string = '';
  @Prop bodyFamily: string = '';
  @Prop codeFamily: string = 'monospace';
  @Prop bodySize: number = 15;
  @Prop codeSize: number = 13;
  @State private raw: boolean = false;
  @State private finding: boolean = false;

  private searchPage(): FilePreview {
    return {
      path: 'plan.md', name: 'plan.md', kind: PreviewKind.TEXT, text: this.markdown,
      language: '', size: this.markdown.length, truncated: false, note: ''
    };
  }

  private closeSearch(): void {
    this.getUIContext().getFocusController().clearFocus();
    this.finding = false;
  }

  @Builder
  MarkdownBody() {
    if (this.markdown.length > 0) {
      Scroll() {
        MarkdownView({
          text: this.markdown,
          textColor: Light.TEXT,
          secondaryColor: Light.TEXT_SECONDARY,
          accentColor: Light.ACCENT,
          codeBackground: Light.SURFACE_ALT,
          dividerColor: Light.DIVIDER,
          bodyFamily: this.bodyFamily,
          codeFamily: this.codeFamily,
          bodySize: this.bodySize,
          codeSize: this.codeSize
        })
      }
      .width('100%')
      .layoutWeight(1)
      .align(Alignment.TopStart)
      .scrollBar(BarState.Auto)
      .padding({ left: 6, right: 6, top: 4, bottom: 8 })
    } else {
      Text($r('app.string.mobile_plan_preview_empty'))
        .fontSize(14)
        .fontColor(Light.TEXT_SECONDARY)
        .width('100%')
        .layoutWeight(1)
    }
  }

  @Builder
  RawBody() {
    if (this.markdown.length > 0) {
      Scroll() {
        Text(this.markdown)
          .fontFamily(this.codeFamily)
          .fontSize(this.codeSize)
          .lineHeight(this.codeSize * 1.7)
          .fontColor(Light.TEXT)
          .width('100%')
          .textAlign(TextAlign.Start)
          .wordBreak(WordBreak.BREAK_ALL)
          .copyOption(CopyOptions.LocalDevice)
      }
      .width('100%')
      .layoutWeight(1)
      .align(Alignment.TopStart)
      .scrollBar(BarState.Auto)
      .padding({ left: 6, right: 6, top: 4, bottom: 8 })
    } else {
      Text($r('app.string.mobile_plan_preview_empty'))
        .fontSize(14)
        .fontColor(Light.TEXT_SECONDARY)
        .width('100%')
        .layoutWeight(1)
    }
  }

  build() {
    Column({ space: 10 }) {
      Stack({ alignContent: Alignment.Top }) {
        // Leave the original scroll and Markdown nodes mounted while searching the source.
        Column() {
          if (this.raw) {
            this.RawBody()
          } else {
            this.MarkdownBody()
          }
        }.width('100%').height('100%')
        .visibility(this.finding ? Visibility.Hidden : Visibility.Visible)
        .enabled(!this.finding)
        if (this.finding) {
          MobileFileReader({
            page: this.searchPage(), searchOnly: true, readOnly: true, codeFamily: this.codeFamily,
            onCloseSearch: (): void => { this.closeSearch(); }
          }).width('100%').height('100%')
        }
      }.width('100%').layoutWeight(1)
      MobileSheetActions({ actionHeight: 44 }) {
        Row({ space: 8 }) {
          Button({ type: ButtonType.Circle }) {
            SymbolGlyph(this.finding ? $r('sys.symbol.xmark') : $r('sys.symbol.magnifyingglass'))
              .fontSize(19).fontColor([neutralText()])
          }.width(44).height(44)
          .id('mobile-plan-find')
          .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.SURFACE_ALT)
          .systemMaterial(actionButtonMaterial(neutralTint()))
          .accessibilityText(this.finding ? $r('app.string.mobile_find_close') : $r('app.string.mobile_plan_find_hint'))
          .enabled(this.markdown.length > 0)
          .focusOnTouch(false)
          .onClick((): void => {
            if (this.finding) this.closeSearch();
            else this.finding = true;
          })
          Button() {
            Text(this.raw ? $r('app.string.mobile_plan_preview_formatted') : $r('app.string.mobile_plan_preview_raw'))
              .fontSize(15)
              .fontWeight(600)
              .fontColor(neutralText())
          }
          .height(44)
          .layoutWeight(1)
          .padding(0)
          .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.SURFACE_ALT)
          .systemMaterial(actionButtonMaterial(neutralTint()))
          .accessibilityText(this.raw ? $r('app.string.mobile_plan_preview_show_formatted_aria')
            : $r('app.string.mobile_plan_preview_show_raw_aria'))
          .onClick((): void => {
            if (this.finding) this.closeSearch();
            this.raw = !this.raw;
          })
          Button() {
            Text($r('app.string.mobile_plan_preview_copy'))
              .fontSize(15)
              .fontWeight(600)
              .fontColor(Color.White)
          }
          .height(44)
          .layoutWeight(1)
          .padding(0)
          .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.ACCENT)
          .systemMaterial(actionButtonMaterial(accentTint()))
          .enabled(this.markdown.length > 0)
          .accessibilityText($r('app.string.mobile_plan_preview_copy_aria'))
          .onClick((): void => { copyMobileText(this.getUIContext(), this.markdown); })
        }
        .width('100%')
      }
    }
    .width('100%')
    .height('100%')
    .padding({ left: 14, right: 14, bottom: 12 })
  }
}