import { StartupFrameCallback } from '../common/DesktopStartup';
import { desktopMenuOptions } from './DesktopMenuOptions';
import { desktopOpenInAppTitle, desktopOpenInAppDefaultLabel, desktopOpenInAppMoreLabel,
  desktopFileOpenLabel, desktopFileRevealLabel, desktopFileAppsError } from './DesktopOpenInApp';
import type { DesktopDirectoryOpenTarget, DesktopOpenInAppOption } from './DesktopOpenInApp';
import { controlMaterial, dialogMaterial } from 'platform';

const DIRECTORY_OPEN_TOOLTIP_DELAY_MS: number = 500;

/** Compact split open control: an icon-only default action plus an optional native application menu. */
@Component
export struct DesktopDirectoryOpenButton {
  @Prop @Watch('targetChanged') target?: DesktopDirectoryOpenTarget = undefined;
  @Prop @Watch('targetChanged') scope: string = '';
  @Prop prominent: boolean = false;

  @State private tooltipVisible: boolean = false;
  @State private tooltipText: string = '';
  @State private pending: boolean = false;

  private disposed: boolean = false;
  private generation: number = 0;
  private preparedKey: string = '';
  private mountedKey: string = '';
  private mountedFile: boolean = false;
  private tooltipTimer: number = -1;
  private mainHovered: boolean = false;
  private mainFocused: boolean = false;

  aboutToAppear(): void {
    this.disposed = false;
    this.mountedKey = this.targetKey();
    this.mountedFile = this.isFile();
    this.prepare();
  }

  aboutToDisappear(): void {
    this.generation++;
    this.disposed = true;
    this.pending = false;
    this.cancelTooltip();
  }

  /** The file variant is opt-in: a target that can reveal is always a file target. */
  private isFile(): boolean {
    const target = this.target;
    return target !== undefined && target.onReveal !== undefined;
  }

  private targetKey(): string {
    const target = this.target;
    return this.scope + '\u0000' + (target === undefined ? '' : target.origin + '\u0000' + target.path);
  }

  private resourceText(label: Resource): string {
    return this.getUIContext().getHostContext()?.resourceManager.getStringSync(label) ?? '';
  }

  private moreLabel(): string {
    return this.target === undefined ? this.resourceText($r('app.string.desktop_a11y_open_in_more')) :
      desktopOpenInAppMoreLabel(this.target.locale);
  }

  /** Every delayed callback and focus retry carries the key and generation it was scheduled for. */
  private isCurrent(key: string, generation: number): boolean {
    return !this.disposed && this.generation === generation && this.targetKey() === key;
  }

  private targetChanged(): void {
    const key = this.targetKey();
    const file = this.isFile();
    if (key !== this.mountedKey || file !== this.mountedFile || this.busy()) {
      this.mountedKey = key;
      this.mountedFile = file;
      this.generation++;
      this.pending = false;
      this.cancelTooltip();
    }
    if (this.target === undefined) { this.preparedKey = ''; }
    this.prepare();
  }

  /** Busy is disabled or a settling gesture; an association refresh is not busy. */
  private busy(): boolean {
    const target = this.target;
    return target === undefined || target.disabled === true || this.pending;
  }

  /** Loading disables the two controls but deliberately does not close a refreshed menu. */
  private isDisabled(): boolean {
    const target = this.target;
    if (this.busy()) { return true; }
    return this.isFile() && target !== undefined && target.loading === true;
  }

  /** Host icons are resolved lazily; ask once when a target first becomes available. */
  private prepare(): void {
    if (this.isFile()) { return; }
    const target = this.target;
    if (target === undefined || !target.path || this.preparedKey === this.targetKey()) { return; }
    this.preparedKey = this.targetKey();
    target.onPrepare();
  }

  /** More refreshes a file association query; the open menu survives the loading flag. */
  private refreshAssociations(key: string, generation: number): void {
    if (!this.isCurrent(key, generation)) { return; }
    const target = this.target;
    if (target === undefined || target.onPrepare === undefined) { return; }
    target.onPrepare();
  }

  private preferred(): DesktopOpenInAppOption | undefined {
    const target = this.target;
    if (target === undefined) { return undefined; }
    const byId: DesktopOpenInAppOption | undefined =
      target.apps.find((app: DesktopOpenInAppOption): boolean => app.id === target.preferredId);
    if (byId !== undefined || !this.isFile()) { return byId; }
    const bySystem: DesktopOpenInAppOption | undefined =
      target.apps.find((app: DesktopOpenInAppOption): boolean => app.systemDefault === true);
    return bySystem === undefined ? target.apps[0] : bySystem;
  }

  private hasMenu(): boolean {
    const target = this.target;
    if (target === undefined) { return false; }
    if (this.isFile()) {
      return target.loading === true || target.failed === true || target.apps.length >= 1;
    }
    return target.apps.length > 1;
  }

  private isRevealDefault(): boolean {
    const target = this.target;
    return this.isFile() && target !== undefined && this.preferred() === undefined && target.loading !== true;
  }

  private showPrimary(): boolean {
    return this.target !== undefined && (this.isFile() || this.preferred() !== undefined);
  }

  private mainId(): string {
    return (this.isFile() ? 'desktopFileOpenMain-' : 'desktopDirectoryOpenMain-') + this.scope;
  }

  private moreId(): string {
    return (this.isFile() ? 'desktopFileOpenMore-' : 'desktopDirectoryOpenMore-') + this.scope;
  }

  private isDefaultChoice(option: DesktopOpenInAppOption): boolean {
    const target = this.target;
    if (target === undefined) { return false; }
    return option.id === target.preferredId;
  }

  private titleText(): string {
    const target = this.target;
    if (target === undefined) { return ''; }
    if (this.isRevealDefault()) { return desktopFileRevealLabel(target.locale); }
    const app = this.preferred();
    if (app === undefined) { return ''; }
    return desktopOpenInAppTitle(target.locale, app.label);
  }

  private primaryIcon(): ResourceStr {
    if (this.isRevealDefault()) { return $r('app.media.dsh_reference_menu_folder_open'); }
    const app = this.preferred();
    if (app === undefined || app.icon === undefined) { return $r('app.media.dsh_reference_menu_right_up'); }
    return app.icon;
  }

  private primaryLabel(): string {
    const target = this.target;
    if (target === undefined) { return ''; }
    return this.isRevealDefault() ? desktopFileRevealLabel(target.locale) : desktopFileOpenLabel(target.locale);
  }

  private revealLabel(): string {
    const target = this.target;
    if (target === undefined) { return ''; }
    return this.isRevealDefault()
      ? desktopOpenInAppDefaultLabel(target.locale, desktopFileRevealLabel(target.locale))
      : desktopFileRevealLabel(target.locale);
  }

  private primaryAccessibilityText(): string {
    return this.isFile() && this.prominent ? '' : this.titleText();
  }

  private syncTooltip(): void {
    if (this.isDisabled() || (!this.mainHovered && !this.mainFocused)) { this.cancelTooltip(); return; }
    if (this.tooltipVisible || this.tooltipTimer !== -1) { return; }
    const shortcut = this.target?.shortcut ?? '';
    this.tooltipText = this.titleText() + (shortcut === '' ? '' : ' ' + shortcut);
    const key = this.targetKey();
    const generation = this.generation;
    this.tooltipTimer = setTimeout((): void => {
      this.tooltipTimer = -1;
      if (this.isCurrent(key, generation)) { this.tooltipVisible = true; }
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

  private markPending(key: string, generation: number): void {
    if (!this.isCurrent(key, generation)) { return; }
    this.pending = true;
    this.getUIContext().postFrameCallback(new StartupFrameCallback((): void => {
      if (this.isCurrent(key, generation)) { this.pending = false; }
    }));
  }

  private open(id: string, remember: boolean, key: string, generation: number): void {
    if (!this.isCurrent(key, generation)) { return; }
    const target = this.target;
    if (target === undefined || target.disabled) { return; }
    if (this.isFile() && target.loading === true) { return; }
    if (!target.apps.some((app: DesktopOpenInAppOption): boolean => app.id === id)) { return; }
    if (this.isFile()) { this.markPending(key, generation); }
    target.onOpen(id, remember);
  }

  private reveal(key: string, generation: number): void {
    if (!this.isCurrent(key, generation) || this.pending) { return; }
    const target = this.target;
    if (target === undefined || target.disabled || target.loading === true) { return; }
    if (target.onReveal === undefined) { return; }
    this.markPending(key, generation);
    target.onReveal();
  }

  private choose(key: string, generation: number, appId: string): void {
    if (!this.isCurrent(key, generation)) { return; }
    this.open(appId, true, key, generation);
  }

  private chooseReveal(key: string, generation: number): void {
    if (!this.isCurrent(key, generation)) { return; }
    this.reveal(key, generation);
  }

  private choiceApps(): DesktopOpenInAppOption[] {
    return this.target === undefined ? [] : this.target.apps;
  }

  private hasAppsError(): boolean {
    const target = this.target;
    return this.isFile() && target !== undefined && target.failed === true;
  }

  private hasRevealChoice(): boolean {
    const target = this.target;
    return this.isFile() && target !== undefined && target.onReveal !== undefined;
  }

  private choiceLabel(option: DesktopOpenInAppOption): string {
    const target = this.target;
    if (target === undefined) { return option.label; }
    return this.isDefaultChoice(option)
      ? desktopOpenInAppDefaultLabel(target.locale, option.label)
      : option.label;
  }

  /** Apps first in host order, then the disabled error row, then the focusable reveal footer. */
  private errorIndex(): number {
    return this.hasAppsError() ? this.choiceApps().length : -1;
  }

  private revealIndex(): number {
    if (!this.hasRevealChoice()) { return -1; }
    return this.choiceApps().length + (this.hasAppsError() ? 1 : 0);
  }

  /**
   * Native option rows: the default row carries the check in the icon slot, every other row keeps its own
   * application icon; the error row and the reveal footer are plain options (Select has no per-row enabled flag).
   */
  private choiceOptions(): SelectOption[] {
    const options: SelectOption[] = [];
    for (const app of this.choiceApps()) {
      const option: SelectOption = {
        value: this.choiceLabel(app),
        icon: this.isDefaultChoice(app) ? $r('app.media.dsh_dock_check') :
          (app.icon ?? $r('app.media.dsh_reference_menu_right_up'))
      };
      options.push(option);
    }
    if (this.hasAppsError()) {
      const option: SelectOption = {
        value: desktopFileAppsError(this.target?.locale ?? ''),
        icon: $r('app.media.dsh_reference_menu_folder_open')
      };
      options.push(option);
    }
    if (this.hasRevealChoice()) {
      const option: SelectOption = {
        value: this.revealLabel(),
        icon: $r('app.media.dsh_reference_menu_folder_open')
      };
      options.push(option);
    }
    return options;
  }

  private defaultIndex(): number {
    const target = this.target;
    if (target === undefined) { return 0; }
    const index = this.choiceApps().findIndex((app: DesktopOpenInAppOption): boolean => app.id === target.preferredId);
    return index < 0 ? 0 : index;
  }

  /** The error row is swallowed by index: no write-back, no open. Everything else routes to the old chain. */
  private pickChoice(index: number): void {
    const key = this.targetKey();
    const generation = this.generation;
    if (!this.isCurrent(key, generation)) { return; }
    const apps = this.choiceApps();
    if (index >= 0 && index < apps.length) { this.choose(key, generation, apps[index].id); return; }
    if (index === this.errorIndex()) { return; }
    if (index === this.revealIndex()) { this.chooseReveal(key, generation); }
  }

  build() {
    Row({ space: 0 }) {
      if (this.showPrimary()) {
        Button({ type: ButtonType.Normal, buttonStyle: ButtonStyleMode.TEXTUAL }) {
          Row() {
            if (this.isFile() && this.target?.loading === true && this.preferred() === undefined) {
              Row()
                .width(this.prominent ? 18 : 13).height(this.prominent ? 18 : 13)
                .borderRadius(2).backgroundColor($r('app.color.workspace_border'))
                .accessibilityLevel('no').hitTestBehavior(HitTestMode.None)
            } else {
              Image(this.primaryIcon())
                .width(this.prominent ? 18 : 13).height(this.prominent ? 18 : 13)
                .supportSvg2(true).draggable(false).accessibilityLevel('no')
              if (this.isFile() && this.prominent) {
                Text(this.primaryLabel()).fontSize(14).margin({ left: 6 })
                  .fontColor($r('sys.color.font_primary'))
              }
            }
          }
        }
        .key(this.mainId()).id(this.mainId())
        .width(this.prominent ? 'auto' : 24).height(this.prominent ? 36 : 24)
        .padding(this.prominent ? { left: 9, right: 9 } : 0)
        .borderRadius(4).backgroundColor(Color.Transparent)
        .focusOnTouch(false).enabled(!this.isDisabled())
        .accessibilityText(this.primaryAccessibilityText())
        .onHover((hovered: boolean): void => { this.mainHovered = hovered; this.syncTooltip(); })
        .onFocus((): void => { this.mainFocused = true; this.syncTooltip(); })
        .onBlur((): void => { this.mainFocused = false; this.syncTooltip(); })
        .onClick((): void => {
          const key = this.targetKey();
          const generation = this.generation;
          if (!this.isCurrent(key, generation) || this.isDisabled()) { return; }
          if (this.isFile()) {
            const app = this.preferred();
            if (app === undefined) { this.reveal(key, generation); }
            else { this.open(app.id, false, key, generation); }
            return;
          }
          const app = this.preferred();
          if (app !== undefined) { this.open(app.id, false, key, generation); }
        })
        .bindPopup(this.tooltipVisible, {
          builder: this.OpenTooltip(), placement: Placement.Bottom, targetSpace: 6, enableArrow: false,
          focusable: false, mask: false, autoCancel: false,
          systemMaterial: desktopMenuOptions(Placement.Bottom).systemMaterial,
          onStateChange: (event: PopupStateChangeParam): void => {
            if (!event.isVisible) { this.tooltipVisible = false; }
          }
        })

        if (this.hasMenu()) {
          /*
           * 【原生化】分裂按钮的 chevron 触发器由 `Button + bindPopup(ChoicesMenu)` 换成 ArkUI 原生 `Select`：
           * 菜单体、键盘上下/Enter/Esc、焦点回到触发器全部交给 Select 默认行为（自定义的
           * `focusFirstChoice` / `restoreMoreFocus` / `choiceKey` 焦点编排因此删除）；
           * 材质按沉浸光感纪律挂 `controlMaterial()`（控件）+ `menuSystemMaterial(dialogMaterial())`（菜单）。
           * 外层 Row 只保留原来的左侧分隔线——材质节点自身不再与 borderWidth/backgroundColor 同点设置。
           */
          Row() {
            Select(this.choiceOptions())
              .key(this.moreId()).id(this.moreId())
              .selected(this.defaultIndex())
              .value('')
              .font({ size: 12 })
              .controlSize(ControlSize.SMALL)
              .width(24).height(this.prominent ? 36 : 24)
              .optionWidth(240)
              .menuAlign(MenuAlignType.END)
              .focusOnTouch(false)
              .enabled(!this.isDisabled())
              .accessibilityText(this.moreLabel())
              .systemMaterial(controlMaterial())
              .menuSystemMaterial(dialogMaterial())
              .onClick((): void => {
                const key = this.targetKey();
                if (!this.isCurrent(key, this.generation) || this.isDisabled()) { return; }
                this.cancelTooltip();
                const generation = ++this.generation;
                if (this.isFile()) { this.refreshAssociations(key, generation); }
              })
              .onSelect((index: number, _value: string): void => { this.pickChoice(index); })
          }
          .border({ width: { left: 0.5 }, color: $r('app.color.workspace_border') })
        }
      }
    }
    .height(this.prominent ? 36 : 24).borderRadius(5)
      .border({ width: 0.5, color: $r('app.color.workspace_border') })
      .backgroundColor(Color.Transparent)
      .visibility(this.showPrimary() ? Visibility.Visible : Visibility.None)
  }
}
