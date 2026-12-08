/**
 * 侧栏会话标题：静止时按 WebUI 的省略号裁切，指针停在行上（或该行菜单展开）时
 * 把被裁掉的标题匀速滚到末端并停住，指针离开立刻回到起点。
 *
 * 口径来自 WebUI `dsh-client-ui-workspace/src/client/rows/Rows.tsx` 的
 * `useHoverMarquee(titleRef, { hold: menuOpen })` 与
 * `Rows.module.css:202-208` 的注释：匀速到远端 → 停住 → 离开时一步回位
 * （不是循环跑马灯，所以不用 ArkUI 的 `Marquee`，它只会无限循环）。
 *
 * 实现取「静止=Text 省略号 / 悬停=横向 Scroll 单向滚动」两条分支：
 * 静止分支保留省略号，悬停分支让 Text 拿到自身宽度再滚到 `content - viewport`。
 * Scroll 关掉交互（`enableScrollInteraction(false)`），滚轮/拖动不会抢行内点击与拖拽手势。
 */
import { motionDuration } from 'platform';

/** WebUI 观感是匀速；这里取 36vp/s，短标题再给一个下限，避免一帧闪过去。 */
const MARQUEE_SPEED: number = 36;
const MARQUEE_MIN_MS: number = 320;

@Component
export struct DesktopSidebarMarquee {
  @Prop text: ResourceStr = '';
  @Prop @Watch('activeChanged') active: boolean = false;
  @Prop tone: ResourceColor = $r('sys.color.font_primary');
  @Prop textFamily: string = '';
  /** 标题双击（重命名）由行拥有：事件语义在行里，本组件只负责转发。 */
  onTitleDoubleTap: (event: GestureEvent) => void = (_event: GestureEvent): void => {};
  @State private contentWidth: number = 0;
  @State private viewportWidth: number = 0;
  private readonly scroller: Scroller = new Scroller();
  private started: boolean = false;

  private activeChanged(): void {
    if (!this.active) {
      // 回到静止分支：Scroll 卸载后本身就在起点，清掉测量值让下一次悬停重新起跑。
      this.started = false;
      this.contentWidth = 0;
      this.viewportWidth = 0;
    }
  }

  private distance(): number {
    return Math.max(0, this.contentWidth - this.viewportWidth);
  }

  private start(): void {
    const distance = this.distance();
    if (!this.active || this.started || distance <= 0) { return; }
    this.started = true;
    // 减动效开启时 duration=0：直接落到末端，不再做位移动画。
    const duration = motionDuration(Math.max(MARQUEE_MIN_MS, Math.round(distance / MARQUEE_SPEED * 1000)),
      this.getUIContext().getHostContext());
    const animation: ScrollAnimationOptions = { duration: duration, curve: Curve.Linear };
    const options: ScrollOptions = { xOffset: distance, yOffset: 0, animation: animation };
    this.scroller.scrollTo(options);
  }

  build() {
    if (this.active) {
      Scroll(this.scroller) {
        Text(this.text)
          .fontSize(14).fontFamily(this.textFamily).fontColor(this.tone)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Clip })
          .onAreaChange((_old: Area, area: Area): void => {
            this.contentWidth = Number(area.width);
            this.start();
          })
          .parallelGesture(TapGesture({ count: 2 }).onAction((event: GestureEvent): void => {
            this.onTitleDoubleTap(event);
          }))
      }
      .scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off)
      .edgeEffect(EdgeEffect.None).enableScrollInteraction(false)
      .width('100%').height(20).align(Alignment.Start)
      .onAreaChange((_old: Area, area: Area): void => {
        this.viewportWidth = Number(area.width);
        this.start();
      })
    } else {
      Text(this.text)
        .fontSize(14).fontFamily(this.textFamily).fontColor(this.tone)
        .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
        .parallelGesture(TapGesture({ count: 2 }).onAction((event: GestureEvent): void => {
          this.onTitleDoubleTap(event);
        }))
    }
  }
}
