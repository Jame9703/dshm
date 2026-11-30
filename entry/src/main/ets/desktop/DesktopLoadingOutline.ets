import { accessibility } from '@kit.AccessibilityKit';

@Component
export struct DesktopLoadingOutline {
  @Prop iconEdge: number = 16;
  @Prop tint: ResourceColor = Color.White;
  @State private angle: number = 0;
  @State private reducedMotion: boolean = true;
  private observingMotion: boolean = false;
  private readonly motionChanged = (enabled: boolean): void => {
    this.angle = 0;
    this.reducedMotion = enabled;
  };

  aboutToAppear(): void {
    try {
      this.reducedMotion = accessibility.isAnimationReduceEnabledSync();
      accessibility.onAnimationReduceStateChange(this.motionChanged);
      this.observingMotion = true;
    } catch (_) {
      this.reducedMotion = true;
    }
  }

  aboutToDisappear(): void {
    if (this.observingMotion) {
      try { accessibility.offAnimationReduceStateChange(this.motionChanged); } catch (_) {}
      this.observingMotion = false;
    }
  }

  @Builder
  private Icon() {
    Image($r('app.media.dsh_account_loading_outline')).width(this.iconEdge).height(this.iconEdge)
      .fillColor(this.tint).draggable(false).supportSvg2(true)
  }

  build() {
    Stack() {
      if (this.reducedMotion) {
        this.Icon()
      } else {
        Stack() { this.Icon() }
          .rotate({ angle: this.angle })
          .onAppear((): void => {
            this.getUIContext().animateTo({ duration: 1000, curve: Curve.Linear, iterations: -1 }, (): void => {
              this.angle = 360;
            });
          })
      }
    }.width(this.iconEdge).height(this.iconEdge).accessibilityLevel('no').hitTestBehavior(HitTestMode.None)
  }
}
