import { KeyCode } from '@kit.InputKit';
import { desktopCreatorAvailability } from './DesktopAgentPresetPicker';
import type { DesktopHostActions } from './DesktopHostActions';
import { desktopMenuOptions } from './DesktopMenuOptions';

enum DesktopPluginCreatorState {
  CHECKING,
  AVAILABLE,
  UNAVAILABLE,
  MISSING
}

@Component
export struct DesktopPluginAddMenu {
  host?: DesktopHostActions;
  @Prop @Watch('availabilityChanged') canAdd: boolean = false;
  onInstall: () => void = (): void => {};
  onCreate: () => void = (): void => {};
  @State private open: boolean = false;
  @State private creator: DesktopPluginCreatorState = DesktopPluginCreatorState.CHECKING;
  private revision: number = 0;
  private focusTimer: number = -1;
  private keyboard: boolean = false;

  aboutToDisappear(): void {
    this.revision++;
    clearTimeout(this.focusTimer);
  }

  private close(): void {
    clearTimeout(this.focusTimer);
    this.open = false;
    this.revision++;
  }

  private availabilityChanged(): void { if (!this.canAdd) { this.close(); } }

  private async toggle(keyboard: boolean = false): Promise<void> {
    const host = this.host;
    if (!this.canAdd || host === undefined) { return; }
    if (this.open) { this.close(); return; }
    this.keyboard = keyboard;
    const revision = ++this.revision;
    this.creator = DesktopPluginCreatorState.CHECKING;
    this.open = true;
    const available = await desktopCreatorAvailability(host);
    if (!this.open || this.revision !== revision || this.host !== host) { return; }
    this.creator = available === undefined ? DesktopPluginCreatorState.UNAVAILABLE :
      available ? DesktopPluginCreatorState.AVAILABLE : DesktopPluginCreatorState.MISSING;
  }

  private install(): void {
    if (!this.canAdd) { return; }
    this.close();
    this.onInstall();
  }

  private create(): void {
    if (!this.canAdd || this.creator !== DesktopPluginCreatorState.AVAILABLE) { return; }
    this.close();
    this.onCreate();
  }

  private actionDescription(creatorRow: boolean, state: DesktopPluginCreatorState): Resource {
    if (!creatorRow) { return $r('app.string.desktop_plugin_add_install_description'); }
    switch (state) {
      case DesktopPluginCreatorState.AVAILABLE: return $r('app.string.desktop_plugin_add_creator_description');
      case DesktopPluginCreatorState.UNAVAILABLE: return $r('app.string.desktop_plugin_add_creator_unavailable');
      case DesktopPluginCreatorState.MISSING: return $r('app.string.desktop_plugin_add_creator_missing');
      default: return $r('app.string.desktop_plugin_add_creator_checking');
    }
  }

  @Builder
  private MenuRow(id: string, title: Resource, icon: Resource, creatorRow: boolean) {
    Button({ type: ButtonType.Normal, buttonStyle: ButtonStyleMode.TEXTUAL }) {
      Row({ space: 10 }) {
        Image(icon).width(14).height(14).supportSvg2(true).draggable(false).accessibilityLevel('no')
        Column({ space: 2 }) {
          Text(title).fontSize(14).lineHeight(20).fontColor($r('sys.color.font_primary'))
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          Text(this.actionDescription(creatorRow, this.creator)).fontSize(12).lineHeight(18).fontColor($r('sys.color.font_secondary'))
            .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
      }.width('100%')
    }.key(id).id(id).width('100%').height(72).padding({ left: 12, right: 12 }).borderRadius(8)
      .enabled(this.canAdd && (!creatorRow || this.creator === DesktopPluginCreatorState.AVAILABLE))
      .accessibilityText(title).accessibilityDescription(this.actionDescription(creatorRow, this.creator))
      .onClick((): void => {
        if (creatorRow) { this.create(); }
        else { this.install(); }
      })
  }

  @Builder
  private Popup() {
    Column() {
      this.MenuRow('desktopPluginAddInstall', $r('app.string.desktop_plugin_add_install'),
        $r('app.media.dsh_session_download'), false)
      this.MenuRow('desktopPluginAddCreator', $r('app.string.desktop_plugin_add_creator'),
        $r('app.media.dsh_agent_preset_outline'), true)
    }.key('desktopPluginAddPopup').width(320).padding(4)
      .onAppear((): void => {
        if (this.keyboard) {
          this.focusTimer = setTimeout((): void => {
            if (this.open) { this.getUIContext().getFocusController().requestFocus('desktopPluginAddInstall'); }
          }, 0);
        }
      })
      .onKeyEvent((event: KeyEvent): boolean => {
        if (event.type !== KeyType.Down || event.keyCode !== KeyCode.KEYCODE_ESCAPE) { return false; }
        this.close();
        return true;
      })
  }

  build() {
    Row() {
      Button({ type: ButtonType.Normal, buttonStyle: ButtonStyleMode.EMPHASIZED }) {
        Row({ space: 6 }) {
          Image($r('app.media.dsh_reference_menu_plus')).width(13).height(13).supportSvg2(true)
            .fillColor($r('app.color.desktop_plugin_add_ink')).draggable(false).accessibilityLevel('no')
          Text($r('app.string.desktop_plugin_install_add')).fontSize(13).lineHeight(20)
            .fontColor($r('app.color.desktop_plugin_add_ink'))
        }
      }.key('desktopPluginOpenInstall').id('desktopPluginOpenInstall').height(32).padding({ left: 12, right: 12 })
        .backgroundColor($r('app.color.desktop_plugin_add_fill'))
        .borderRadius({ topLeft: 12, bottomLeft: 12, topRight: 0, bottomRight: 0 }).enabled(this.canAdd)
        .accessibilityText($r('app.string.desktop_plugin_install_add')).onClick((): void => { this.install(); })
      Button({ type: ButtonType.Normal, buttonStyle: ButtonStyleMode.EMPHASIZED }) {
        Image($r('app.media.dsh_queue_chevron_down_outline')).width(12).height(12).supportSvg2(true)
          .fillColor($r('app.color.desktop_plugin_add_ink')).draggable(false).accessibilityLevel('no')
      }.key('desktopPluginAddMore').width(32).height(32).padding(0)
        .backgroundColor($r('app.color.desktop_plugin_add_fill'))
        .border({ width: { left: 0.5 }, color: $r('app.color.desktop_plugin_add_divider') })
        .borderRadius({ topLeft: 0, bottomLeft: 0, topRight: 12, bottomRight: 12 }).enabled(this.canAdd)
        .accessibilityText($r('app.string.desktop_plugin_add_method')).accessibilitySelected(this.open)
        .onClick((): void => { this.toggle(); })
        .onKeyEvent((event: KeyEvent): boolean => {
          if (event.type !== KeyType.Down) { return false; }
          if (event.keyCode === KeyCode.KEYCODE_ENTER || event.keyCode === KeyCode.KEYCODE_SPACE ||
            (!this.open && event.keyCode === KeyCode.KEYCODE_DPAD_DOWN)) {
            this.toggle(true);
            return true;
          }
          return false;
        })
        .bindPopup(this.open, { builder: this.Popup(), placement: Placement.BottomRight,
          focusable: true, mask: false, enableArrow: false, systemMaterial: desktopMenuOptions(Placement.BottomRight).systemMaterial,
          onStateChange: (event): void => { if (!event.isVisible && this.open) { this.close(); } } })
    }
  }
}
