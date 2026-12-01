import { KeyCode } from '@kit.InputKit';
import { StartupFrameCallback } from '../common/DesktopStartup';
import { desktopMenuOptions } from './DesktopMenuOptions';
import { desktopOpenInAppTitle, desktopOpenInAppDefaultLabel, desktopOpenInAppMoreLabel } from './DesktopOpenInApp';
import type { DesktopDirectoryOpenTarget, DesktopOpenInAppOption } from './DesktopOpenInApp';

const DIRECTORY_OPEN_TOOLTIP_DELAY_MS: number = 500;

/** Compact split open control: an icon-only default action plus an optional flat application menu. */
@Component
export struct DesktopDirectoryOpenButton {
  @Prop @Watch('targetChanged') target?: DesktopDirectoryOpenTarget = undefined;
  @Prop @Watch('targetChanged') scope: string = '';

  @State private menuOpen: boolean = false;
  @State private tooltipVisible: boolean = false;
  @State private tooltipText: string = '';

  private disposed: boolean = false;
  private generation: number = 0;
  private preparedKey: string = '';
  private mountedKey: string = '';
  private tooltipTimer: number = -1;
  private restoreOnDismiss: boolean = false;
  private keyboardActive: boolean = false;
  private mainHovered: boolean = false;
  private mainFocused: boolean = false;

  aboutToAppear(): void {
    this.disposed = false;
    this.mountedKey = this.targetKey();
    this.prepare();
  }

  aboutToDisappear(): void {
    this.generation++;
    this.disposed = true;
    this.menuOpen = false;
    this.restoreOnDismiss = false;
    this.releaseKeyboard(false);
    this.cancelTooltip();
  }

  private targetKey(): string {
    const target = this.target;
    return this.scope + '\u0000' + (target === undefined ? '' : target.origin + '\u0000' + target.path);
  }

  /** Every delayed callback and focus retry carries the key and generation it was scheduled for. */
  private isCurrent(key: string, generation: number): boolean {
    return !this.disposed && this.generation === generation && this.targetKey() === key;
  }

  private targetChanged(): void {
    const key = this.targetKey();
    if (key !== this.mountedKey || this.target?.disabled === true) {
      this.mountedKey = key;
      this.generation++;
      this.menuOpen = false;
      this.restoreOnDismiss = false;
      this.releaseKeyboard(false);
      this.cancelTooltip();
    }
    if (this.target === undefined) { this.preparedKey = ''; }
    this.prepare();
  }

  /** Host icons are resolved lazily; ask once when a directory first becomes available. */
  private prepare(): void {
    const target = this.target;
    if (target === undefined || !target.path || this.preparedKey === this.targetKey()) { return; }
    this.preparedKey = this.targetKey();
    target.onPrepare();
  }

  private preferred(): DesktopOpenInAppOption | undefined {
    const target = this.target;
    if (target === undefined || !target.preferredId) { return undefined; }
    return target.apps.find((app: DesktopOpenInAppOption): boolean => app.id === target.preferredId);
  }

  private hasMenu(): boolean {
    return this.target !== undefined && this.target.apps.length > 1;
  }

  private mainId(): string {
    return 'desktopDirectoryOpenMain-' + this.scope;
  }

  private moreId(): string {
    return 'desktopDirectoryOpenMore-' + this.scope;
  }

  private choiceId(appId: string): string {
    return 'desktopDirectoryOpenChoice-' + this.scope + '-' + appId;
  }

  private titleText(): string {
    const target = this.target;
    const app = this.preferred();
    if (target === undefined || app === undefined) { return ''; }
    return desktopOpenInAppTitle(target.locale, app.label);
  }

  private syncTooltip(): void {
    if (this.menuOpen || this.hasBusyTarget() || (!this.mainHovered && !this.mainFocused)) { this.cancelTooltip(); return; }
    if (this.tooltipVisible || this.tooltipTimer !== -1) { return; }
    const shortcut = this.target?.shortcut ?? '';
    this.tooltipText = this.titleText() + (shortcut === '' ? '' : ' ' + shortcut);
    const key = this.targetKey();
    const generation = this.generation;
    this.tooltipTimer = setTimeout((): void => {
      this.tooltipTimer = -1;
      if (this.isCurrent(key, generation) && !this.menuOpen) { this.tooltipVisible = true; }
    }, DIRECTORY_OPEN_TOOLTIP_DELAY_MS);
  }

  private cancelTooltip(): void {
    if (this.tooltipTimer !== -1) { clearTimeout(this.tooltipTimer); this.tooltipTimer = -1; }
    this.tooltipVisible = false;
  }

  @Builder
  private OpenTooltip() {
    Text(this.tooltipText).fontSize(12).fontColor($r('sys.color.font_primary'))
      .padding({ left: 8, right: 8, top: 5, bottom: 5 })
      .accessibilityLevel('no').hitTestBehavior(HitTestMode.None)
  }

  private requestChoiceFocus(appId: string): boolean {
    try {
      this.getUIContext().getFocusController().requestFocus(this.choiceId(appId));
      return true;
    } catch (_) {
      return false;
    }
  }

  private releaseKeyboard(active: boolean): void {
    if (!this.keyboardActive) { return; }
    this.keyboardActive = false;
    try {
      this.getUIContext().getFocusController().activate(active, true);
    } catch (_) {}
  }

  /** The popup does not focus its items; retry a few frames, then hold keyboard-active focus. */
  private focusFirstChoice(key: string, generation: number, attempt: number): void {
    this.getUIContext().postFrameCallback(new StartupFrameCallback((): void => {
      if (!this.isCurrent(key, generation) || !this.menuOpen) { return; }
      const target = this.target;
      if (target === undefined || target.apps.length === 0) { return; }
      if (!this.requestChoiceFocus(target.apps[0].id)) {
        if (attempt < 2) { this.focusFirstChoice(key, generation, attempt + 1); }
        return;
      }
      this.keyboardActive = true;
      try {
        this.getUIContext().getFocusController().activate(true, false);
      } catch (_) {
        this.keyboardActive = false;
      }
    }));
  }

  /** Only an Esc/Back dismissal travels back to the More button; pointer dismissal does not. */
  private restoreMoreFocus(key: string, generation: number, id: string, attempt: number): void {
    this.getUIContext().postFrameCallback(new StartupFrameCallback((): void => {
      if (!this.isCurrent(key, generation)) { return; }
      try {
        this.getUIContext().getFocusController().requestFocus(id);
      } catch (_) {
        if (attempt < 2) { this.restoreMoreFocus(key, generation, id, attempt + 1); }
      }
    }));
  }

  private finishDismiss(key: string, generation: number, moreId: string): void {
    if (!this.isCurrent(key, generation)) { return; }
    this.menuOpen = false;
    const restore = this.restoreOnDismiss;
    this.restoreOnDismiss = false;
    this.releaseKeyboard(restore);
    if (restore) { this.restoreMoreFocus(key, generation, moreId, 0); }
  }

  private open(id: string, remember: boolean, key: string, generation: number): void {
    if (!this.isCurrent(key, generation)) { return; }
    const target = this.target;
    if (target === undefined || target.disabled) { return; }
    if (!target.apps.some((app: DesktopOpenInAppOption): boolean => app.id === id)) { return; }
    target.onOpen(id, remember);
  }

  private choose(key: string, generation: number, appId: string): void {
    if (!this.menuOpen || !this.isCurrent(key, generation)) { return; }
    this.menuOpen = false;
    this.restoreOnDismiss = false;
    this.releaseKeyboard(false);
    this.open(appId, true, key, generation);
  }

  private choiceKey(event: KeyEvent, key: string, generation: number, index: number): boolean {
    if (event.type !== KeyType.Down || !this.isCurrent(key, generation)) { return false; }
    const code = event.keyCode;
    if (code === KeyCode.KEYCODE_ESCAPE) {
      this.restoreOnDismiss = true;
      this.menuOpen = false;
      event.stopPropagation();
      return true;
    }
    const target = this.target;
    if (target === undefined || target.apps.length === 0) { return false; }
    const apps = target.apps;
    let next = index;
    if (code === KeyCode.KEYCODE_DPAD_DOWN) { next = (index + 1) % apps.length; }
    else if (code === KeyCode.KEYCODE_DPAD_UP) { next = (index + apps.length - 1) % apps.length; }
    else if (code === KeyCode.KEYCODE_MOVE_HOME) { next = 0; }
    else if (code === KeyCode.KEYCODE_MOVE_END) { next = apps.length - 1; }
    else { return false; }
    if (!this.requestChoiceFocus(apps[next].id)) { return false; }
    event.stopPropagation();
    return true;
  }

  private choiceApps(key: string, generation: number): DesktopOpenInAppOption[] {
    if (!this.isCurrent(key, generation)) { return []; }
    return this.target === undefined ? [] : this.target.apps;
  }

  private choiceLabel(option: DesktopOpenInAppOption): string {
    const target = this.target;
    if (target === undefined) { return option.label; }
    return option.id === target.preferredId
      ? desktopOpenInAppDefaultLabel(target.locale, option.label)
      : option.label;
  }

  private choicePopup(placement: Placement): CustomPopupOptions {
    const key = this.targetKey();
    const generation = this.generation;
    const moreId = this.moreId();
    const options: CustomPopupOptions = {
      builder: (): void => { this.ChoicesMenu(key, generation); },
      placement: placement,
      targetSpace: 4,
      enableArrow: false,
      mask: false,
      autoCancel: true,
      focusable: true,
      systemMaterial: desktopMenuOptions(placement).systemMaterial,
      onWillDismiss: (action: DismissPopupAction): void => {
        if (this.isCurrent(key, generation) && action.reason === DismissReason.PRESS_BACK) {
          this.restoreOnDismiss = true;
        }
        action.dismiss();
      },
      onStateChange: (event: PopupStateChangeParam): void => {
        if (!this.isCurrent(key, generation)) { return; }
        if (event.isVisible) { this.focusFirstChoice(key, generation, 0); }
        else { this.finishDismiss(key, generation, moreId); }
      }
    };
    return options;
  }

  @Builder
  private ChoicesMenu(key: string, generation: number) {
    Menu() {
      ForEach(this.choiceApps(key, generation), (option: DesktopOpenInAppOption, index: number): void => {
        MenuItem({ content: this.choiceLabel(option),
          startIcon: option.icon ?? $r('app.media.dsh_reference_menu_right_up') })
          .id(this.choiceId(option.id)).key(this.choiceId(option.id))
          .selected(option.id === this.target?.preferredId)
          .onKeyPreIme((event: KeyEvent): boolean => this.choiceKey(event, key, generation, index))
          .onChange((): void => { this.choose(key, generation, option.id); })
      }, (option: DesktopOpenInAppOption): string => option.id + ':' + this.choiceLabel(option) + (option.icon ? ':icon' : ''))
    }
    .width(240).backgroundColor($r('app.color.workspace_panel'))
      .borderRadius(12).shadow(ShadowStyle.OUTER_DEFAULT_MD)
  }

  build() {
    Row({ space: 0 }) {
      if (this.preferred() !== undefined) {
        Button({ type: ButtonType.Normal, buttonStyle: ButtonStyleMode.TEXTUAL }) {
          Image(this.preferred()?.icon ?? $r('app.media.dsh_reference_menu_right_up'))
            .width(13).height(13).supportSvg2(true).draggable(false).accessibilityLevel('no')
        }
        .key(this.mainId()).id(this.mainId())
        .width(24).height(24).padding(0).borderRadius(4).backgroundColor(Color.Transparent)
        .focusOnTouch(false).enabled(!this.hasBusyTarget())
        .accessibilityText(this.titleText())
        .onHover((hovered: boolean): void => { this.mainHovered = hovered; this.syncTooltip(); })
        .onFocus((): void => { this.mainFocused = true; this.syncTooltip(); })
        .onBlur((): void => { this.mainFocused = false; this.syncTooltip(); })
        .onClick((): void => {
          const key = this.targetKey();
          const generation = this.generation;
          const app = this.preferred();
          if (app !== undefined) { this.open(app.id, false, key, generation); }
        })
        .bindPopup(this.tooltipVisible && !this.menuOpen, {
          builder: this.OpenTooltip(), placement: Placement.Bottom, targetSpace: 6, enableArrow: false,
          focusable: false, mask: false, autoCancel: false,
          systemMaterial: desktopMenuOptions(Placement.Bottom).systemMaterial,
          onStateChange: (event: PopupStateChangeParam): void => {
            if (!event.isVisible) { this.tooltipVisible = false; }
          }
        })

        if (this.hasMenu()) {
          Button({ type: ButtonType.Normal, buttonStyle: ButtonStyleMode.TEXTUAL }) {
            Image($r('app.media.dsh_queue_chevron_down_outline'))
              .width(13).height(13).supportSvg2(true).draggable(false).accessibilityLevel('no')
          }
          .key(this.moreId()).id(this.moreId())
          .width(24).height(24).padding(0).borderRadius(4).backgroundColor(Color.Transparent)
          .border({ width: { left: 0.5 }, color: $r('app.color.workspace_border') })
          .focusOnTouch(false).enabled(!this.hasBusyTarget())
          .accessibilityText(this.target === undefined ? '' : desktopOpenInAppMoreLabel(this.target.locale))
          .onClick((): void => {
            const key = this.targetKey();
            const generation = this.generation;
            if (!this.isCurrent(key, generation) || this.hasBusyTarget()) { return; }
            this.cancelTooltip();
            if (this.menuOpen) { this.menuOpen = false; return; }
            this.generation++;
            this.restoreOnDismiss = false;
            this.menuOpen = true;
          })
          .bindPopup(this.menuOpen, this.choicePopup(Placement.BottomRight))
        }
      }
    }
    .height(24).borderRadius(5)
      .border({ width: 0.5, color: $r('app.color.workspace_border') })
      .backgroundColor(Color.Transparent)
      .visibility(this.preferred() !== undefined ? Visibility.Visible : Visibility.None)
  }

  private hasBusyTarget(): boolean {
    return this.target === undefined || this.target.disabled;
  }
}
