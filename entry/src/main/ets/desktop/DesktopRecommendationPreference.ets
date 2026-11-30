import { KeyCode } from '@kit.InputKit';
import { desktopMenuOptions } from './DesktopMenuOptions';

@Component
export struct DesktopRecommendationPreference {
  @Prop checked: boolean = false;
  @Prop controlAvailable: boolean = false;
  @Prop saveError: boolean = false;
  @Prop toggleEpoch: number = 0;
  onChoose: (next: boolean) => void = (_next: boolean): void => {};
  @State private detailsOpen: boolean = false;
  private detailsPinned: boolean = false;
  private detailsTimer: number = -1;

  aboutToDisappear(): void { this.closeDetails(); }

  private closeDetails(): void {
    clearTimeout(this.detailsTimer);
    this.detailsTimer = -1;
    this.detailsPinned = false;
    this.detailsOpen = false;
  }

  private hoverDetails(hovered: boolean): void {
    if (!hovered) {
      if (!this.detailsPinned) { this.closeDetails(); }
    } else if (!this.detailsOpen && this.detailsTimer < 0) {
      this.detailsTimer = setTimeout((): void => {
        this.detailsTimer = -1;
        this.detailsOpen = true;
      }, 300);
    }
  }

  private toggleDetails(): void {
    if (this.detailsPinned) { this.closeDetails(); return; }
    clearTimeout(this.detailsTimer);
    this.detailsTimer = -1;
    this.detailsPinned = true;
    this.detailsOpen = true;
  }

  @Builder
  private Details() {
    Column() {
      Text($r('app.string.desktop_recommendations_details')).key('desktopRecommendationsDetails')
        .fontSize(13).lineHeight(20).fontColor($r('sys.color.font_primary'))
    }.constraintSize({ maxWidth: 300 }).padding(12).alignItems(HorizontalAlign.Start)
  }

  @Builder
  private InfoButton() {
    Button({ type: ButtonType.Normal, buttonStyle: ButtonStyleMode.TEXTUAL }) {
      Image($r('app.media.dsh_file_search_info')).width(11).height(11).supportSvg2(true)
        .draggable(false).accessibilityLevel('no')
    }.key('desktopRecommendationsInfo').width(20).height(20).padding(0).borderRadius(6)
      .accessibilityText($r('app.string.desktop_recommendations_details_label')).accessibilitySelected(this.detailsOpen)
      .onHover((hovered: boolean): void => { this.hoverDetails(hovered); })
      .onClick((): void => { this.toggleDetails(); })
      .onKeyEvent((event: KeyEvent): boolean => {
        if (event.type !== KeyType.Down || event.keyCode !== KeyCode.KEYCODE_ESCAPE || !this.detailsOpen) { return false; }
        this.closeDetails();
        return true;
      })
      .bindPopup(this.detailsOpen, {
        builder: this.Details(), placement: Placement.Bottom, targetSpace: 8, enableArrow: false, mask: false,
        focusable: false, autoCancel: true, systemMaterial: desktopMenuOptions(Placement.Bottom).systemMaterial,
        onStateChange: (event): void => { if (!event.isVisible) { this.closeDetails(); } }
      })
  }

  build() {
    Column() {
      Row({ space: 24 }) {
        Column({ space: 4 }) {
          Text($r('app.string.desktop_recommendations_title')).fontSize(14).lineHeight(20)
          Flex({ wrap: FlexWrap.Wrap, alignItems: ItemAlign.Center }) {
            Text($r('app.string.desktop_recommendations_description')).fontSize(12).lineHeight(18)
              .fontColor($r('sys.color.font_secondary')).margin({ right: 4 })
            this.InfoButton()
          }.width('100%')
          if (this.saveError) {
            Text($r('app.string.desktop_recommendations_failed')).key('desktopRecommendationsSaveError')
              .fontSize(13).fontColor($r('app.color.workspace_status_error'))
          }
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
        ForEach([this.toggleEpoch], (_epoch: number): void => {
          Toggle({ type: ToggleType.Switch, isOn: this.checked }).width(36).height(22)
            .key('desktopRecommendationsToggle').accessibilityText($r('app.string.desktop_recommendations_title'))
            .enabled(this.controlAvailable).onChange((enabled: boolean): void => { this.onChoose(enabled); })
        }, (epoch: number): string => epoch.toString())
      }.width('100%').padding({ top: 16, bottom: 16 })
      Divider().strokeWidth(0.5).color($r('app.color.workspace_border'))
    }.key('desktopRecommendations').width('100%').alignItems(HorizontalAlign.Start)
  }
}
