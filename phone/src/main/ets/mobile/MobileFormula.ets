import { texLayout, TexBox } from './MobileFormulaLayout';
import type { TexNode } from './MobileTex';
import { WebUiGlyph, WebUiIcon } from './WebUiIcon';

// Canvas 的几何坐标是 vp，CSS 字体字符串中的 px 必须显式换算。
function formulaFont(size: number, italic: boolean): string {
  return (italic ? 'italic ' : '') + vp2px(size).toFixed(2) + 'px serif';
}

/** 单个公式只用一个原生画布。正文无 WebView，不执行 TeX 中的脚本或资源引用。 */
@Component
export struct MobileFormula {
  @Prop source: string = '';
  @Prop node: TexNode;
  @Prop mathSize: number = 16;
  @Prop @Watch('paint') color: string = '#151515';
  @Prop secondary: string = '#777777';
  copy: (text: string) => void = (_text: string): void => {};
  private canvas: CanvasRenderingContext2D = new CanvasRenderingContext2D(new RenderingContextSettings(true));
  private box: TexBox = new TexBox();
  private ready: boolean = false;
  private drawable: boolean = false;

  aboutToAppear(): void {
    const context = new OffscreenCanvasRenderingContext2D(1, 1, new RenderingContextSettings(true));
    try {
      this.box = texLayout(this.node, Math.min(28, Math.max(17, this.mathSize + 2)),
        (text: string, em: number, italic: boolean): number => {
          context.font = formulaFont(em, italic);
          return context.measureText(text).width;
        });
      const height = this.box.above + this.box.below;
      this.drawable = this.box.width > 0 && this.box.width < 3072 && height > 0 && height < 256 &&
        this.box.width * height <= 240000;
    } catch (_err) { this.drawable = false; }
  }

  private paint(): void {
    if (!this.ready || !this.drawable) { return; }
    const ctx = this.canvas;
    ctx.clearRect(0, 0, ctx.width, ctx.height);
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = this.color;
    ctx.strokeStyle = this.color;
    ctx.lineCap = 'round';
    for (const part of this.box.ink) {
      const x = 5 + part.x;
      const y = 5 + this.box.above + part.y;
      if (part.text) {
        ctx.font = formulaFont(part.size, part.italic);
        ctx.fillText(part.text, x, y);
      } else {
        ctx.beginPath();
        ctx.lineWidth = part.size;
        ctx.moveTo(x, y);
        ctx.lineTo(x + part.dx, y + part.dy);
        ctx.stroke();
      }
    }
  }

  build() {
    Row({ space: 6 }) {
      if (this.drawable) {
        Scroll() {
          Canvas(this.canvas)
            .width(Math.ceil(this.box.width + 10))
            .height(Math.ceil(this.box.above + this.box.below + 10))
            .onReady((): void => { this.ready = true; this.paint(); })
            .accessibilityText(this.source)
        }
        .layoutWeight(1).scrollable(ScrollDirection.Horizontal).align(Alignment.Center)
        .scrollBar(BarState.Auto)
      } else {
        Text(this.source).layoutWeight(1).fontSize(this.mathSize).fontColor(this.color)
          .copyOption(CopyOptions.LocalDevice)
      }
      Button({ type: ButtonType.Circle }) {
        WebUiIcon({ glyph: WebUiGlyph.COPY, iconSize: 15, color: this.secondary })
      }.height(34).width(34).focusOnTouch(false).backgroundColor(Color.Transparent)
        .accessibilityText($r('app.string.mobile_formula_copy'))
        .onClick((): void => { this.copy(this.source); })
    }.width('100%').padding({ top: 4, bottom: 4 })
  }
}
