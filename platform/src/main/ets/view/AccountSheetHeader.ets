import { HdsTabs } from '@kit.UIDesignKit';
import { Sp, Sz } from '../ui/Tokens';
import { immersiveMaterialSupported, tintedMaterial } from '../ui/ImmersiveMaterialKit';

/** 账号、云备份和插件恢复共用的系统浮窗标题。 */
@Component
export struct AccountSheetHeader {
  @Prop heading: ResourceStr = '';
  @Prop subtitle: ResourceStr = '';
  @Prop closeLabel: ResourceStr = '';
  @Prop busy: boolean = false;
  @Prop dragHandle: boolean = false;
  @Prop themeDark: boolean = false;
  onClose: () => void = (): void => {};

  private closeLabelText(): string {
    const label: ResourceStr = this.closeLabel;
    if (typeof label === 'string') {
      return label;
    }
    return this.getUIContext().getHostContext()?.resourceManager.getStringSync(label.id) ?? '';
  }

  /** Sheet 内关闭钮的实底兜底色，与系统浮窗浅/深色一致。 */
  private glassTileBg(): string {
    return this.themeDark ? '#1E2028' : '#F2F4F8';
  }

  private glassTileBorder(): string {
    return this.themeDark ? '#2B2E3A' : '#E7EBF2';
  }

  /** 关闭按钮沉浸光感（由 HdsTabs 页签底栏承载原生材质与光感反馈）。 */
  @Builder
  private SheetCloseTabBar() {
    Column() {
      Button({ type: ButtonType.Circle }) {
        SymbolGlyph($r('sys.symbol.xmark'))
          .fontSize(16)
          .fontWeight(FontWeight.Bold)
          .fontColor([$r('sys.color.font_primary')])
      }
      .width(40)
      .height(40)
      .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : this.glassTileBg())
      .systemMaterial(tintedMaterial('thick', true, this.themeDark ? '#33FFFFFF' : '#66FFFFFF', true,
        this.themeDark ? '#808080' : '#FFFFFF'))
      .border({ width: immersiveMaterialSupported() ? 0 : 0.5, color: this.glassTileBorder() })
      .accessibilityText(this.closeLabelText())
      .responseRegion({ x: -6, y: -6, width: 52, height: 52 })
      .onClick((): void => {
        this.onClose();
      })
    }
    .width('100%')
    .height('100%')
    .justifyContent(FlexAlign.Center)
    .alignItems(HorizontalAlign.Center)
  }

  /** Sheet 标题栏：对齐原生浮窗（22/600 标题 + 12 副标题 + 右侧关闭/加载态）。 */
  @Builder
  private SheetHeader() {
    Row() {
      Column({ space: 3 }) {
        Text(this.heading)
          .fontSize(22)
          .fontWeight(600)
          .letterSpacing(0.2)
          .fontColor($r('sys.color.font_primary'))
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
        Text(this.subtitle)
          .fontSize(12)
          .lineHeight(17)
          .fontColor($r('sys.color.font_secondary'))
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1)
      .margin({ right: 10 })
      if (this.busy) {
        LoadingProgress()
          .width(Sz.POINTER_MIN)
          .height(Sz.POINTER_MIN)
          .color($r('sys.color.brand'))
          .margin({ right: 8 })
      }
      if (this.dragHandle && immersiveMaterialSupported()) {
        // 承载层向外扩出阴影空间，避免原生材质阴影被 HdsTabs 自身边界裁切
        Stack({ alignContent: Alignment.Center }) {
          HdsTabs() {
            TabContent() {
            }
            .tabBar(this.SheetCloseTabBar())
          }
          .width(84)
          .height(88)
          .position({ x: -16, y: -18 })
          .vertical(false)
          .scrollable(false)
          .barPosition(BarPosition.End)
          .barHeight(88)
          .barBackgroundColor(Color.Transparent)
          .barBackgroundBlurStyle(BlurStyle.NONE)
          .hitTestBehavior(HitTestMode.Transparent)
        }
        .width(52)
        .height(52)
      } else {
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.xmark'))
            .fontSize(14)
            .fontColor([$r('sys.color.font_primary')])
        }
        .width(34)
        .constraintSize({ minHeight: 44 })
        .backgroundColor(this.glassTileBg())
        .border({ width: 0.5, color: this.glassTileBorder() })
        .accessibilityText(this.closeLabelText())
        .responseRegion({ x: -5, y: -5, width: 44, height: 44 })
        .clickEffect({ level: ClickEffectLevel.LIGHT, scale: 0.94 })
        .onClick((): void => {
          this.onClose();
        })
      }
    }
    .width('100%')
    .padding({ left: 18, right: 18, top: this.dragHandle ? 0 : Sp.M })
    .alignItems(VerticalAlign.Center)
    .margin({ bottom: 8 })
  }

  build() {
    Column() {
      if (this.dragHandle) {
        Row()
          .width(32)
          .height(4)
          .borderRadius(2)
          .backgroundColor($r('sys.color.font_tertiary'))
          .opacity(0.45)
          .margin({ top: Sp.S, bottom: 10 })
      }
      this.SheetHeader()
    }
    .width('100%')
  }
}
