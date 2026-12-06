import { curves } from '@kit.ArkUI';
import { desktopMenuOptions } from './DesktopMenuOptions';

@Component
export struct DesktopPlanModeChip {
  @Prop sessionId: string = '';
  @Prop active: boolean = false;
  @Prop locked: boolean = false;
  onExit: (sessionId: string) => Promise<string> = (_sessionId: string): Promise<string> => Promise.resolve('');
  @State private leaving: boolean = false;
  @State private problem: string = '';
  @State private hovered: boolean = false;
  @State private focused: boolean = false;
  @State private errorHovered: boolean = false;
  private mounted: boolean = false;

  aboutToAppear(): void { this.mounted = true; }

  aboutToDisappear(): void { this.mounted = false; }

  private async exit(): Promise<void> {
    const owner = this.sessionId;
    if (!this.mounted || !owner || !this.active || this.locked || this.leaving) { return; }
    this.leaving = true;
    this.problem = '';
    this.errorHovered = false;
    let failure = '';
    try { failure = await this.onExit(owner); }
    catch (error) { failure = error instanceof Error ? error.message : 'plan exit failed'; }
    if (this.mounted && this.sessionId === owner) {
      this.leaving = false;
      this.problem = failure;
    }
  }

  /** Hover paint eases over 100ms so the chip highlight does not jump on pointer entry. */
  private hoverTransition(update: () => void): void {
    this.getUIContext().animateTo({ duration: 100, curve: curves.cubicBezierCurve(0.4, 0, 0.2, 1) }, update);
  }

  @Builder
  private ErrorTip() {
    Text(this.problem).fontSize(12).fontColor($r('sys.color.font_primary')).constraintSize({ maxWidth: 320 })
      .padding({ left: 8, right: 8, top: 5, bottom: 5 }).accessibilityLevel('no').hitTestBehavior(HitTestMode.None)
  }

  build() {
    Row({ space: 6 }) {
      Button({ type: ButtonType.Normal, buttonStyle: ButtonStyleMode.TEXTUAL }) {
        Row({ space: 4 }) {
          Image(!this.locked && !this.leaving && (this.hovered || this.focused) ?
            $r('app.media.dsh_plan_mode_close') : $r('app.media.dsh_plan_mode_icon'))
            .width(14).height(14).supportSvg2(true).fillColor($r('sys.color.brand')).draggable(false).accessibilityLevel('no')
          Text($r('app.string.desktop_plan_mode_label')).fontSize(13).fontWeight(FontWeight.Medium)
            .fontColor($r('sys.color.brand')).accessibilityLevel('no')
        }
      }.key('desktopComposerPlanExit').height(28).constraintSize({ minWidth: 34 }).borderRadius(8)
        .padding({ left: 8, right: 8 }).focusOnTouch(false).enabled(!this.locked && !this.leaving)
        .backgroundColor(this.hovered && !this.locked && !this.leaving ?
          $r('app.color.desktop_plan_mode_hover') : $r('app.color.desktop_plan_mode_fill'))
        .opacity(this.locked || this.leaving ? 0.6 : 1)
        .accessibilityText($r('app.string.desktop_plan_mode_close'))
        .accessibilityDescription($r('app.string.desktop_plan_mode_info'))
        .onHover((hovered: boolean): void => {
          this.hoverTransition((): void => { this.hovered = hovered; });
        })
        .onFocus((): void => { this.focused = true; }).onBlur((): void => { this.focused = false; })
        .onClick((): void => { this.exit(); })
      if (this.problem) {
        Text($r('app.string.desktop_plan_mode_failure')).key('desktopComposerPlanExitError')
          // WebUI 的 .error 是 12/18（PlanModeControl.module.css），原生此前只设了字号。
          .fontSize(12).lineHeight(18).fontColor($r('app.color.workspace_status_error')).accessibilityDescription(this.problem)
          .onHover((hovered: boolean): void => { this.errorHovered = hovered; })
          .bindPopup(this.active && this.errorHovered, { builder: this.ErrorTip(), placement: Placement.Top,
            enableArrow: false, focusable: false, mask: false, systemMaterial: desktopMenuOptions(Placement.Top).systemMaterial,
            onStateChange: (event): void => { if (!event.isVisible) { this.errorHovered = false; } } })
      }
    }.visibility(this.active ? Visibility.Visible : Visibility.None)
  }
}
