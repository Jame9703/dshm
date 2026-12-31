import { watchGripHandedness } from 'platform';
import type { GripSide } from 'platform';
import { MobileSheetActions } from './MobileSheetActions';

const HEIGHT_KEY: string = 'dshmPhoneVoiceDockRise';

/** Home-only microphone. The sensor owns placement, never microphone activation. */
@Component
export struct MobileVoiceDock {
  @BuilderParam content: () => void;
  @Prop @Watch('syncGrip') visible: boolean = false;
  @Prop bottomGap: number = 0;
  @Prop availableWidth: number = 0;
  @Prop composerTop: number = 0;
  @Prop composerHeight: number = 0;
  @State private left: boolean = false;
  @State private availableHeight: number = 0;
  @State private rise: number = 0;
  @State private dragging: boolean = false;
  @State private dragX: number = 0;
  private startX: number = 0;
  private startRise: number = 0;
  private dragLimit: number = 0;
  private savedRise: number = 0;
  private unsubscribe?: () => void;
  private epoch: number = 0;
  private touching: boolean = false;
  private pendingSide: GripSide = 'unknown';

  aboutToAppear(): void {
    try {
      if (!AppStorage.has(HEIGHT_KEY)) PersistentStorage.persistProp<number>(HEIGHT_KEY, 0);
      const saved: number = AppStorage.get<number>(HEIGHT_KEY) ?? 0;
      if (Number.isFinite(saved) && saved >= 0) this.rise = saved;
    } catch (_err) { /* Keep the dock usable without persistent storage. */ }
    this.syncGrip();
  }

  aboutToDisappear(): void {
    this.stopGrip();
  }

  private stopGrip(): void {
    if (this.dragging) {
      this.rise = this.savedRise;
      this.dragging = false;
    }
    this.epoch++;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.touching = false;
    this.pendingSide = 'unknown';
  }

  private syncGrip(): void {
    if (!this.visible) {
      this.stopGrip();
      return;
    }
    if (this.unsubscribe) return;
    const epoch: number = ++this.epoch;
    this.unsubscribe = watchGripHandedness((side: GripSide): void => {
      if (this.epoch !== epoch || !this.visible || side === 'unknown') return;
      if (this.dragging) return;
      if (this.touching) {
        this.pendingSide = side;
      } else {
        this.moveTo(side);
      }
    });
  }

  private moveTo(side: GripSide): void {
    if (side === 'unknown' || !this.visible || this.left === (side === 'left')) return;
    this.getUIContext().animateTo({ duration: 320, curve: Curve.EaseInOut }, (): void => {
      this.left = side === 'left';
    });
  }

  private holdPosition(type: TouchType): void {
    if (type === TouchType.Down) this.touching = true;
    if (type === TouchType.Up || type === TouchType.Cancel) {
      this.touching = false;
      this.moveTo(this.pendingSide);
      this.pendingSide = 'unknown';
    }
  }

  private rightEdge(): number {
    return Math.max(10, this.availableWidth - 74);
  }

  private maxRise(): number {
    return Math.max(0, this.availableHeight - this.bottomGap - 74);
  }

  private visibleRise(): number {
    const limit = this.maxRise();
    const requested = Math.min(this.rise, limit);
    if (this.dragging || !(this.composerHeight > 0)) return requested;
    // The 64 vp host includes 6 vp of clearance around the button. Keep the whole
    // host outside the card and its toolbar, without changing the saved height.
    const floor = this.availableHeight - this.bottomGap;
    const above = floor - this.composerTop;
    const below = floor - 64 - (this.composerTop + this.composerHeight);
    if (requested >= above || requested <= below) return requested;
    if (below < 0) return Math.min(limit, above);
    if (above > limit) return below;
    return (above - requested < requested - below) ? above : below;
  }

  private beginDrag(): void {
    this.startX = this.left ? 10 : this.rightEdge();
    this.dragX = this.startX;
    this.savedRise = this.rise;
    this.dragLimit = this.maxRise();
    this.startRise = this.visibleRise();
    this.rise = this.startRise;
    this.pendingSide = 'unknown';
    this.dragging = true;
  }

  private dragBy(dx: number, dy: number): void {
    if (!this.dragging) return;
    this.dragX = Math.min(this.rightEdge(), Math.max(10, this.startX + dx));
    // Cancel height changes if the keyboard or window resized mid-gesture.
    if (this.dragLimit !== this.maxRise()) this.dragLimit = 0;
    if (this.dragLimit > 0) {
      this.rise = Math.min(this.dragLimit, Math.max(0, this.startRise - dy));
    }
  }

  private endDrag(cancelled: boolean): void {
    if (!this.dragging) return;
    // A horizontal drag may begin at the temporary IME ceiling, below the saved position.
    const saveHeight: boolean = !cancelled && this.dragLimit > 0 && this.dragLimit === this.maxRise() &&
      Math.abs(this.rise - this.startRise) >= 4;
    if (saveHeight) {
      try { AppStorage.set<number>(HEIGHT_KEY, this.rise); } catch (_err) {}
    }
    this.getUIContext().animateTo({ duration: 240, curve: Curve.FastOutSlowIn }, (): void => {
      if (!saveHeight) this.rise = this.savedRise;
      if (!cancelled) {
        this.left = this.dragX + 32 < this.availableWidth / 2;
      }
      this.dragging = false;
    });
  }

  build() {
    Stack({ alignContent: Alignment.BottomStart }) {
      Column() {
        MobileSheetActions({ actionHeight: 52 }) {
          this.content()
        }
      }
      .width(64)
      .height(64)
      .justifyContent(FlexAlign.Center)
      .translate({
        x: this.dragging ? this.dragX : (this.left ? 10 : this.rightEdge()),
        y: -this.visibleRise()
      })
      .onTouch((event: TouchEvent): void => { this.holdPosition(event.type); })
      .priorityGesture(PanGesture({ fingers: 1, direction: PanDirection.All, distance: 5 })
        .onActionStart((event: GestureEvent): void => {
          this.beginDrag();
          this.dragBy(event.offsetX, event.offsetY);
        })
        .onActionUpdate((event: GestureEvent): void => { this.dragBy(event.offsetX, event.offsetY); })
        .onActionEnd((): void => { this.endDrag(false); })
        .onActionCancel((): void => { this.endDrag(true); }))
    }
    .width('100%')
    .height('100%')
    .onAreaChange((_before: Area, area: Area): void => {
      const height: number = Number(area.height);
      // Tabs may report zero while detaching a page. Keep the last measured
      // viewport so a restored drag height is never clamped to the bottom.
      if (Number.isFinite(height) && height > 0) {
        this.availableHeight = height;
      }
    })
    .padding({ bottom: this.bottomGap })
    // The tab owns the slide. Keep its dock laid out during a swipe, but
    // enable input and the grip sensor only after Home is selected.
    .visibility(this.availableHeight > 0 ? Visibility.Visible : Visibility.Hidden)
    .accessibilityLevel(this.visible ? 'auto' : 'no-hide-descendants')
    .hitTestBehavior(this.visible ? HitTestMode.Transparent : HitTestMode.None)
  }
}
