import { controlMaterial, dialogMaterial } from 'platform';
import {
  DESKTOP_DOCUMENT_ZOOM_MAXIMUM, DESKTOP_DOCUMENT_ZOOM_MINIMUM, DESKTOP_DOCUMENT_ZOOM_PRESETS,
  steppedDesktopDocumentZoom
} from './DesktopDocumentZoomModel';

function zoomPercent(scale: number): string {
  return String(Math.round(scale * 100)) + '%';
}

@Component
export struct DesktopDocumentZoomControls {
  @Prop zoomScale: number = 1;
  @Prop fitWidth: boolean = true;
  @Prop visible: boolean = true;
  @Prop showFit: boolean = true;
  @Prop keyPrefix: string = 'desktopDocumentZoom';
  @Prop minimumScale: number = DESKTOP_DOCUMENT_ZOOM_MINIMUM;
  @Prop maximumScale: number = DESKTOP_DOCUMENT_ZOOM_MAXIMUM;
  onZoom: (scale: number) => void = () => {};
  onFit: () => void = () => {};
  onActiveChange: (active: boolean) => void = () => {};

  @State private hovered: boolean = false;
  @State private focused: boolean = false;

  aboutToDisappear(): void {
    this.onActiveChange(false);
  }

  private active(): boolean {
    return this.hovered || this.focused;
  }

  private focusChanged(focused: boolean): void {
    this.focused = focused;
    this.onActiveChange(this.active());
  }

  private presets(): number[] {
    return DESKTOP_DOCUMENT_ZOOM_PRESETS.filter((scale: number): boolean =>
      scale >= this.minimumScale && scale <= this.maximumScale);
  }

  private zoomOptions(): SelectOption[] {
    const options: SelectOption[] = [];
    if (this.showFit) {
      const fit: SelectOption = { value: $r('app.string.desktop_document_zoom_fit'),
        icon: this.fitWidth ? $r('app.media.dsh_dock_check') : undefined };
      options.push(fit);
    }
    for (const scale of this.presets()) {
      const preset: SelectOption = { value: zoomPercent(scale),
        icon: !this.fitWidth && this.zoomScale === scale ? $r('app.media.dsh_dock_check') : undefined };
      options.push(preset);
    }
    return options;
  }

  private zoomIndex(): number {
    const offset = this.showFit ? 1 : 0;
    if (this.showFit && this.fitWidth) { return 0; }
    const index = this.presets().findIndex((scale: number): boolean => scale === this.zoomScale);
    return index < 0 ? offset : index + offset;
  }

  private chooseZoom(index: number): void {
    const scales = this.presets();
    const offset = this.showFit ? 1 : 0;
    if (this.showFit && index === 0) { this.onFit(); return; }
    const position = index - offset;
    if (position >= 0 && position < scales.length) { this.onZoom(scales[position]); }
  }

  @Builder
  private Tool(direction: number, icon: Resource, label: Resource, suffix: string, enabled: boolean) {
    Button({ type: ButtonType.Normal, buttonStyle: ButtonStyleMode.TEXTUAL }) {
      Image(icon).width(14).height(14).supportSvg2(true).draggable(false).accessibilityLevel('no')
    }.key(this.keyPrefix + suffix).width(28).height(28).padding(0).borderRadius(6)
      .enabled(enabled).focusOnTouch(false).accessibilityText(label)
      .onFocus((): void => { this.focusChanged(true); }).onBlur((): void => { this.focusChanged(false); })
      .onClick((): void => {
        this.onZoom(steppedDesktopDocumentZoom(this.zoomScale, direction, this.minimumScale, this.maximumScale));
      })
  }

  build() {
    Row({ space: 2 }) {
      this.Tool(-1, $r('app.media.dsh_document_zoom_minus'), $r('app.string.desktop_document_zoom_out'), 'Out',
        this.zoomScale > this.minimumScale)
      Select(this.zoomOptions())
        .key(this.keyPrefix + 'Menu')
        .selected(this.zoomIndex()).value(zoomPercent(this.zoomScale))
        .font({ size: 12 }).fontColor($r('sys.color.font_primary'))
        .height(28).constraintSize({ minWidth: 58 }).borderRadius(6)
        .accessibilityText($r('app.string.desktop_document_zoom_menu'))
        .accessibilityDescription(zoomPercent(this.zoomScale))
        .onFocus((): void => { this.focusChanged(true); }).onBlur((): void => { this.focusChanged(false); })
        .systemMaterial(controlMaterial()).menuSystemMaterial(dialogMaterial())
        .onSelect((index: number, _value: string): void => { this.chooseZoom(index); })
      this.Tool(1, $r('app.media.dsh_reference_menu_plus'), $r('app.string.desktop_document_zoom_in'), 'In',
        this.zoomScale < this.maximumScale)
    }.key(this.keyPrefix + 'Controls').padding({ left: 6, right: 6, top: 4, bottom: 4 })
      .accessibilityDescription($r('app.string.desktop_document_zoom_controls'))
      .border({ width: 0.5, color: $r('app.color.workspace_border'), radius: 12 })
      .backgroundColor($r('app.color.workspace_canvas')).shadow(ShadowStyle.OUTER_DEFAULT_MD)
      .opacity(this.visible || this.active() ? 1 : 0)
      .hitTestBehavior(this.visible || this.active() ? HitTestMode.Default : HitTestMode.None)
      .onHover((hovered: boolean): void => {
        this.hovered = hovered;
        this.onActiveChange(this.active());
      })
  }
}
