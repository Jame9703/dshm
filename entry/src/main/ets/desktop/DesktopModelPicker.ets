// 间距收敛到 4 的倍数：padding / margin / space 统一取 4/8/12/16/20/24
import { curves, window } from '@kit.ArkUI';
import { accessibility } from '@kit.AccessibilityKit';
import { AbilityConstant, common, Configuration, EnvironmentCallback } from '@kit.AbilityKit';
import { KeyCode } from '@kit.InputKit';
import type { ModelOption, ModelSelection } from 'appstate';
import { getString } from 'connection';
import { desktopLocalizedText } from './DesktopHostActions';
import { desktopMenuOptions } from './DesktopMenuOptions';
import { desktopFilterModelGroups, desktopModelEffort, desktopModelMatches } from './DesktopModelCatalog';
import type { DesktopModelCatalog, DesktopModelFailure, DesktopModelGroup } from './DesktopModelCatalog';
import { controlMaterial, motionDuration } from 'platform';
import { Fs, Radius } from 'appstate';
import { DESKTOP_RADIUS_LG, DESKTOP_TYPE_BADGE_LINE, DESKTOP_TYPE_SMALL_LINE } from './DesktopSurfaceTokens';
import { desktopFocusBox } from './DesktopFocus';
import { StartupFrameCallback } from '../common/DesktopStartup';

const MODEL_PICKER_META_LINE: number = 16;
const MODEL_PICKER_BADGE_LINE: number = 17;
// Tag.module.css 的 0.5px outline 在 .51 的 Chromium 实测为 1px，含描边总高 21px。
const MODEL_PICKER_BADGE_BORDER: number = 1;
const MODEL_PICKER_ROOT_WIDTH: number = 240;
const MODEL_PICKER_TRIGGER_MAX_WIDTH: number = 360;
const MODEL_PICKER_PANE_WIDTH: number = 420;
const MODEL_PICKER_VIEWPORT_INSET: number = 24;
// ModelSelect.module.css .menu / .option / .check：外框 4×2、行 7×2、间距 6、勾选槽 14。
const MODEL_PICKER_OPTION_INSET: number = 8 + 14 + 6 + 14;
const MODEL_PICKER_MEASURE_BATCH: number = 32;
// .menu max-height: min(360px, 100dvh - 96px)；搜索高 26，上下间距 2 / 3。
const MODEL_PICKER_MAX_HEIGHT: number = 360;
const MODEL_PICKER_VERTICAL_INSET: number = 96;
const MODEL_PICKER_SEARCH_BLOCK: number = 31;
const MODEL_PICKER_OPTION_HEIGHT: number = 34;
const MODEL_PICKER_HEADING_HEIGHT: number = 22;

class DesktopModelFontListener extends EnvironmentCallback {
  private readonly changed: () => void;
  private signature: string = '';

  constructor(changed: () => void) {
    super();
    this.changed = changed;
  }

  onConfigurationUpdated(config: Configuration): void {
    const signature = `${config.fontId}:${config.fontSizeScale}:${config.fontWeightScale}:${config.language}:${config.screenDensity}`;
    if (signature === this.signature) { return; }
    this.signature = signature;
    this.changed();
  }

  onMemoryLevel(_level: AbilityConstant.MemoryLevel): void {}
}

@Component
export struct DesktopModelPicker {
  @Prop @Watch('sessionChanged') sessionId: string = '';
  @Prop @Watch('catalogChanged') catalog: DesktopModelCatalog | undefined = undefined;
  @Prop @Watch('effortWidthChanged') selection: ModelSelection | undefined = undefined;
  @Prop @Watch('syncAnnouncement') loading: boolean = false;
  @Prop @Watch('syncAnnouncement') problem: ResourceStr = '';
  @Prop busy: boolean = false;
  @Prop availableTriggerWidth: number = -1;
  @Prop placement: Placement = Placement.TopRight;
  @Prop hasTeam: boolean = false;
  @Prop teamEnabled: boolean = false;
  @Prop teamReady: boolean = false;
  @Prop teamUsed: boolean = false;
  @Prop teamSaving: boolean = false;
  @Prop @Watch('syncAnnouncement') teamProblem: ResourceStr = '';
  onLoad: (refresh: boolean) => void = (): void => {};
  onSettings: () => void = (): void => {};
  onTeamMode: (enabled: boolean) => void = (): void => {};
  onSelect: (selection: ModelSelection) => Promise<string> = (): Promise<string> => Promise.resolve('');

  @State private opened: boolean = false;
  @State private pane: string = 'root';
  @State private query: string = '';
  @State private groups: DesktopModelGroup[] = [];
  @State private highlighted: number = -1;
  @State private highlightedPart: string = '';
  @State private hoverKey: string = '';
  @State private focusKey: string = '';
  @State private triggerHovered: boolean = false;
  @State private saving: boolean = false;
  @State private pendingSelection: ModelSelection | undefined = undefined;
  // -1 跟随当前选中项。用户搜索、悬停或用方向键移动后，刷新目录只限幅，不重新定位。
  private explicitIndex: number = -1;
  private searchShown: boolean = false;
  private searchFocused: boolean = false;
  private focusedModel: string = '';
  @State private viewportWidth: number = 0;
  @State private viewportHeight: number = 0;
  @State private noticeHeight: number = 0;
  @State private stuckProvider: string = '';
  private firstGroup: number = 0;
  private readonly effortScroller: ListScroller = new ListScroller();
  @State private popupNaturalWidth: number = MODEL_PICKER_PANE_WIDTH;
  private readonly popupLabelWidths: Map<string, number> = new Map<string, number>();
  private popupMeasureTimer: number = -1;
  private popupMeasureBudget: number = 0;
  private popupMeasuredRows: number = 0;
  private popupMeasuredWidth: number = MODEL_PICKER_ROOT_WIDTH;
  private popupFontPixels: number = 0;
  private popupApplication?: common.ApplicationContext;
  private popupFontListener: number = -1;
  private rows: ModelOption[] = [];
  private chooseVersion: number = 0;
  private keyboard: boolean = false;
  private mouseActivation: boolean = false;
  private focusTimer: number = -1;
  private focusToken: number = 0;
  private popupSerial: number = 0;
  private restoreAfterHide: boolean = false;
  private suppressRelease: boolean = false;
  private viewportWindow?: window.Window;
  private readonly viewportChanged = (): void => { this.readPopupViewport(); };
  private readonly scroller: ListScroller = new ListScroller();
  /** 最近一次已播报的列表状态（空态 / 目录问题 / 团队失败），避免同一文案重复播报。 */
  private announcedState: string = '';

  aboutToDisappear(): void {
    this.popupSerial++;
    this.restoreAfterHide = false;
    this.chooseVersion++;
    this.pendingSelection = undefined;
    this.saving = false;
    this.cancelFocusPending();
    this.releasePopupViewport();
  }

  private cancelFocusPending(): void {
    this.focusToken++;
    if (this.focusTimer !== -1) {
      clearTimeout(this.focusTimer);
      this.focusTimer = -1;
    }
  }

  private captionText(res: ResourceStr): string {
    if (res === '') { return ''; }
    if (typeof res === 'string') { return res; }
    return this.getUIContext().getHostContext()?.resourceManager.getStringSync(res.id) ?? '';
  }

  /**
   * ModelSelect.tsx:682 空列表 role="status"（不打断）；目录问题 / 团队保存失败 role="alert"（立即播报）。
   * 只在模型列表 / 团队面板可见时播报，避免关闭状态下的旧文案重复朗读。
   */
  private syncAnnouncement(): void {
    // 加载、错误和空态会改变内容宽度，在播报去重前同步当前列表。
    if (this.opened && (this.pane === 'models' || this.pane === 'effort')) { this.refreshPopupWidth(); }
    let message: ResourceStr = '';
    let key = '';
    let urgent = false;
    if (this.opened && (this.pane === 'models' || this.pane === 'effort') && !this.loading) {
      if (this.problem !== '') {
        message = this.issueText();
        key = 'p:' + message;
        urgent = true;
      } else if (this.pane === 'models' && this.groups.length === 0) {
        message = this.query ? $r('app.string.desktop_chat_model_search_empty') : $r('app.string.desktop_chat_model_empty');
        key = 'e:' + this.query;
      }
    } else if (this.opened && this.pane === 'team' && this.teamProblem !== '') {
      message = this.teamProblem;
      key = 't:' + this.captionText(this.teamProblem);
      urgent = true;
    }
    if (key === '') {
      this.announcedState = '';
      return;
    }
    if (key === this.announcedState) { return; }
    this.announcedState = key;
    const context = this.getUIContext().getHostContext();
    if (context === undefined) { return; }
    try {
      const event = new accessibility.EventInfo(
        urgent ? 'announceForAccessibility' : 'announceForAccessibilityNotInterrupt',
        context.applicationInfo.name, 'common');
      if (typeof message === 'string') { event.textAnnouncedForAccessibility = message; }
      else { event.textResourceAnnouncedForAccessibility = message; }
      accessibility.sendAccessibilityEvent(event).catch((): void => {});
    } catch (_) {}
  }

  private pickerKey(part: string): string { return 'desktopModelPicker-' + part + '-' + this.sessionId; }

  private sessionChanged(): void {
    this.popupSerial++;
    this.restoreAfterHide = false;
    this.chooseVersion++;
    this.pendingSelection = undefined;
    this.saving = false;
    this.cancelFocusPending();
    this.close();
  }

  private selectedModel(): ModelOption | undefined {
    const selected = this.selection;
    return selected === undefined ? undefined : this.catalog?.byProvider.get(selected.provider)?.get(selected.modelId);
  }

  private supportsEffort(): boolean { return this.selectedModel()?.supportsReasoning === true; }

  private effortName(id: string): string {
    const model = this.selectedModel();
    return model === undefined ? id : desktopModelEffort(model, id);
  }

  // ModelSelect.tsx:161–173。原始 efforts / effortLabels 并行数组不得原地裁剪。
  private effortChoices(): string[] {
    const model = this.selectedModel();
    if (!model?.supportsReasoning) { return []; }
    const hideOff = (model.provider === 'deepseek-account' || model.provider === 'deepseek-official') &&
      model.defaultEffort !== 'off';
    const choices = model.efforts.filter((id: string): boolean => !hideOff || id !== 'off');
    if (!model.defaultEffort) { choices.unshift(''); }
    return choices;
  }

  private effortLabel(id: string): ResourceStr {
    return id ? this.effortName(id) : $r('app.string.desktop_chat_effort_default');
  }

  private focusEffortPart(): string {
    const choices = this.effortChoices();
    const selected = this.selection?.effort || this.selectedModel()?.defaultEffort || '';
    if (choices.length === 0) { return 'popup'; }
    return this.effortKey(choices.includes(selected) ? selected : choices[0]);
  }

  private effortCaption(): ResourceStr {
    const model = this.selectedModel();
    if (model === undefined) { return ''; }
    const id = this.selection?.effort || model.defaultEffort;
    return id ? desktopModelEffort(model, id) : $r('app.string.desktop_chat_effort_default');
  }

  private modelCaption(): ResourceStr {
    return this.selectedModel()?.modelName || (this.loading ? $r('app.string.desktop_chat_model_loading') :
      $r('app.string.desktop_chat_select_model'));
  }

  private triggerEffortCaption(): ResourceStr {
    if (this.supportsEffort()) { return this.effortCaption(); }
    return this.selectedModel() === undefined ? '' : this.selection?.effort ?? '';
  }

  private triggerTextWidth(text: ResourceStr, fontSize: number, weight: number = 400): number {
    const ui = this.getUIContext();
    return ui.px2vp(ui.getMeasureUtils().measureText({ textContent: text, fontSize: fontSize, fontWeight: weight }));
  }

  // control-row-layout.ts 以实际展开的整颗触发器计宽；360 上限包括图标、内距、徽章与推理等级。
  private expandedTriggerWidth(): number {
    const badge = desktopLocalizedText(this.selectedModel()?.badge, 'text');
    const effort = this.triggerEffortCaption();
    const width = 8 + 4 + 14 + 4 +
      this.triggerTextWidth(this.modelCaption(), Fs.COMPACT) +
      (badge ? this.badgeInset(this.selectedModel()) + this.triggerTextWidth(badge, Fs.MICRO, 500) : 0) +
      (effort ? 4 + this.triggerTextWidth(effort, Fs.COMPACT) : 0);
    return Math.min(width, MODEL_PICKER_TRIGGER_MAX_WIDTH);
  }

  private compactTrigger(): boolean {
    return this.availableTriggerWidth >= 0 && this.availableTriggerWidth < MODEL_PICKER_TRIGGER_MAX_WIDTH &&
      this.expandedTriggerWidth() > this.availableTriggerWidth;
  }

  private triggerContentSize(): SizeOptions {
    // Row 需要确定的主轴宽度才执行 flexShrink。只有触发器碰到上限才给定，短名称保留原生自然宽度。
    if ((this.availableTriggerWidth < 0 || this.availableTriggerWidth >= MODEL_PICKER_TRIGGER_MAX_WIDTH) &&
      this.expandedTriggerWidth() === MODEL_PICKER_TRIGGER_MAX_WIDTH) {
      return { width: MODEL_PICKER_TRIGGER_MAX_WIDTH - 8 - 4 };
    }
    return {};
  }

  private triggerSize(): SizeOptions {
    // 紧凑态只隐藏文字，内距 8/4 + 16 数据图标 + 4 间距 + 14 箭头或进度。
    return this.compactTrigger() ? { width: 46, height: 28 } : { height: 28 };
  }

  private triggerAccessibilityText(): string {
    // R18-1：走 captionText（数值 id 重载）。直接把 Resource 变量交给 getStringSync 会命中
    // `getStringSync(resource: Resource)` 重载，按 Resource 里编进的 bundleName/moduleName 找 HAP
    // 资源管理器；身份切换后缓存产物里的 bundleName 仍是旧值 → resMgr 为空 → 同步抛 9001002 并
    // 在 build 阶段带走进程。无选中/加载中/已选中（string）三种状态都由 captionText 统一收口。
    const current = this.selectedModel();
    const resources = this.getUIContext().getHostContext()?.resourceManager;
    if (current === undefined || resources === undefined) { return this.captionText(this.modelCaption()); }
    const effort = this.captionText(this.triggerEffortCaption());
    return effort ? resources.getStringSync($r('app.string.desktop_model_picker_current_effort').id, current.modelName, effort) :
      resources.getStringSync($r('app.string.desktop_model_picker_current').id, current.modelName);
  }

  // 对应 aria-activedescendant：输入框保留焦点，按方向键时更新当前项及位置。
  private searchPosition(): string {
    if (!this.groups.length || this.highlighted < 0) { return ''; }
    const row = this.rows[this.highlighted];
    if (row === undefined) { return ''; }
    const resources = this.getUIContext().getHostContext()?.resourceManager;
    return resources?.getStringSync($r('app.string.desktop_model_picker_search_position').id, row.modelName,
      this.captionText(this.providerName(row.provider, row.providerName)), this.highlighted + 1, this.rows.length) ?? row.modelName;
  }

  private canSearch(): boolean { return (this.catalog?.models.length ?? 0) > 4; }

  private providerName(id: string, name: string): ResourceStr {
    return id === 'deepseek-account' ? $r('app.string.desktop_chat_model_account_provider') : name;
  }

  private catalogChanged(): void {
    if (!this.opened) { return; }
    if (this.pane === 'models') {
      const changed = this.searchShown !== this.canSearch();
      this.updateResults(this.query, changed ? -1 : this.explicitIndex);
      if (changed) { this.focusEnteredPane(); }
    } else { this.effortWidthChanged(); }
  }

  private effortWidthChanged(): void {
    if (!this.opened) { return; }
    if (this.pane === 'effort') { this.refreshPopupWidth(); }
    if (this.pane === 'models' && this.explicitIndex < 0) { this.syncHighlight(); }
  }

  private updateResults(query: string, index: number = -1): void {
    this.clearRowFeedback();
    this.firstGroup = 0;
    this.stuckProvider = '';
    this.searchShown = this.canSearch();
    this.query = this.searchShown ? query : '';
    this.groups = desktopFilterModelGroups(this.catalog?.groups ?? [], this.query);
    this.rows = this.groups.flatMap((group: DesktopModelGroup): ModelOption[] => group.models);
    this.explicitIndex = this.searchShown ? index : -1;
    this.syncHighlight();
    this.syncAnnouncement();
  }

  private syncHighlight(): void {
    const selected = this.explicitIndex >= 0 ? this.explicitIndex :
      this.rows.findIndex((row: ModelOption): boolean => desktopModelMatches(row, this.selection));
    this.highlightModel(Math.min(Math.max(0, selected), this.rows.length - 1));
    if (this.highlighted < 0) { return; }
    // 等 ListItemGroup 完成新布局。切页、换目录、清空搜索时不让旧回调滚动新列表。
    const rows = this.rows;
    const version = this.chooseVersion;
    this.getUIContext().postFrameCallback(new StartupFrameCallback((): void => {
      if (this.opened && this.pane === 'models' && rows === this.rows && version === this.chooseVersion) {
        this.revealModel();
      }
    }));
  }

  // 未选中模型时，常规打开直达列表。仅辅助操作进入原生根菜单，保留团队开关及模型设置。
  private hasAlternateRoot(): boolean {
    return this.selectedModel() === undefined && (this.hasTeam || !this.catalog?.models.length);
  }

  private openAlternateRoot(keyboard: boolean, longPress: boolean = false): void {
    if (this.opened || this.busy || !this.hasAlternateRoot()) { return; }
    this.suppressRelease = longPress;
    this.show(keyboard, true);
  }

  private clickTrigger(): void {
    if (this.suppressRelease) { this.suppressRelease = false; return; }
    this.show(false);
  }

  private triggerKey(event: KeyEvent): boolean {
    if (event.type !== KeyType.Down) { return false; }
    if (this.opened && (event.keyCode === KeyCode.KEYCODE_ESCAPE || event.keyCode === KeyCode.KEYCODE_TAB)) {
      return this.popupKey(event);
    }
    if (!this.opened && this.hasAlternateRoot() && (event.keyCode === KeyCode.KEYCODE_MENU ||
      (event.keyCode === KeyCode.KEYCODE_F10 && event.getModifierKeyState?.(['Shift']) === true))) {
      this.openAlternateRoot(true);
      return true;
    }
    if (event.keyCode === KeyCode.KEYCODE_ENTER || event.keyCode === KeyCode.KEYCODE_SPACE ||
      event.keyCode === KeyCode.KEYCODE_DPAD_DOWN) {
      this.show(true);
      return true;
    }
    return false;
  }

  private show(keyboard: boolean, alternate: boolean = false): void {
    if (this.opened) { this.close(keyboard); return; }
    this.cancelFocusPending();
    this.clearRowFeedback();
    this.keyboard = keyboard;
    this.popupSerial++;
    this.restoreAfterHide = false;
    this.pane = !alternate && this.selectedModel() === undefined ? 'models' : 'root';
    if (this.pane === 'models') { this.updateResults(''); }
    this.watchPopupViewport();
    this.opened = true;
    this.watchPopupFont();
    this.syncAnnouncement();
    this.onLoad(false);
  }

  private close(restoreFocus: boolean = false): void {
    const wasOpened = this.opened;
    this.restoreAfterHide = wasOpened && restoreFocus;
    this.clearRowFeedback();
    this.opened = false;
    this.searchFocused = false;
    this.focusedModel = '';
    this.releasePopupViewport();
    this.syncAnnouncement();
    if (!wasOpened) { return; }
    this.cancelFocusPending();
  }

  private canReturnToRoot(): boolean {
    return this.pane === 'team' || (this.pane !== 'root' && this.selectedModel() !== undefined);
  }

  private dismissPopup(menu: number): (action: DismissPopupAction) => void {
    return (action: DismissPopupAction): void => {
      if (menu === this.popupSerial) {
        if (action.reason === DismissReason.TOUCH_OUTSIDE) {
          this.restoreAfterHide = false;
          this.cancelFocusPending();
        } else if (action.reason === DismissReason.PRESS_BACK && this.opened) {
          this.keyboard = true;
          if (this.canReturnToRoot()) { this.back(); return; }
          this.restoreAfterHide = true;
        }
      }
      action.dismiss();
    };
  }

  private popupState(menu: number): (event: PopupStateChangeParam) => void {
    return (event: PopupStateChangeParam): void => {
      if (menu !== this.popupSerial || event.isVisible) { return; }
      // 弹层退场完成后还焦。点击外部、会话变化和旧轮回调均不能抢焦点。
      const restore = this.restoreAfterHide;
      this.restoreAfterHide = false;
      if (this.opened) { this.close(); }
      if (restore) { this.refocusTrigger(menu); }
    };
  }

  // 与 DesktopPluginsPane 的菜单一致：隐藏后下一帧归还焦点，不等待弹层脱树。
  private refocusTrigger(menu: number): void {
    const token = this.focusToken;
    const session = this.sessionId;
    this.getUIContext().postFrameCallback(new StartupFrameCallback((): void => {
      if (token !== this.focusToken || menu !== this.popupSerial || session !== this.sessionId ||
        this.opened || this.busy) { return; }
      try {
        this.getUIContext().getFocusController().requestFocus(this.pickerKey('trigger'));
      } catch (_) {}
    }));
  }

  private focusAfterRender(part: string): void {
    this.cancelFocusPending();
    const token = this.focusToken;
    const session = this.sessionId;
    const pane = this.pane;
    const opened = this.opened;
    const id = this.pickerKey(part);
    this.focusTimer = setTimeout((): void => {
      this.focusTimer = -1;
      if (token !== this.focusToken) { return; }
      if (this.sessionId !== session) { return; }
      if (this.opened !== opened) { return; }
      if (this.pane !== pane) { return; }
      try {
        this.getUIContext().getFocusController().requestFocus(id);
      } catch (_) {}
    }, 30);
  }

  private drill(pane: string): void {
    this.clearRowFeedback();
    this.cancelPopupMeasurement();
    this.pane = pane;
    if (pane === 'models') { this.updateResults(''); }
    else { this.syncAnnouncement(); }
    this.focusEnteredPane();
  }

  private notePickerPointer(source: SourceType, tool: SourceTool): void {
    this.keyboard = false;
    this.mouseActivation = tool !== SourceTool.Finger && tool !== SourceTool.Pen &&
      (source === SourceType.Mouse || tool === SourceTool.MOUSE || tool === SourceTool.TOUCHPAD);
  }

  private focusEnteredPane(): void {
    if (this.keyboard) { this.focusCurrentPane(); return; }
    if (this.pane !== 'models') { return; }
    // 同一台设备可随时在鼠标与触摸间切换。触摸/笔进入时定位已选行，避免唤起软键盘。
    if (this.mouseActivation && this.canSearch()) { this.focusAfterRender('search'); }
    else if (this.highlighted >= 0) { this.focusAfterRender(this.rowPart(this.rows[this.highlighted])); }
  }

  private focusCurrentPane(): void {
    const part = this.pane === 'models' ? (this.canSearch() ? 'search' :
      (this.highlighted < 0 ? 'popup' : this.rowPart(this.rows[this.highlighted]))) :
      this.pane === 'effort' ? this.focusEffortPart() :
        this.pane === 'team' ? 'team-switch' : 'models-entry';
    this.focusAfterRender(part);
  }

  private rowPart(row?: ModelOption): string {
    return row === undefined ? 'back' :
      `row-${row.provider.length}-${row.provider}-${row.modelId.length}-${row.modelId}`;
  }

  private indexOfRow(row: ModelOption): number {
    return this.rows.findIndex((candidate: ModelOption): boolean =>
      candidate.provider === row.provider && candidate.modelId === row.modelId);
  }

  // 筛选前后都可能命中第 0 行。ForEach 复用候选项时索引不变，仍需通知旧行和新行。
  private highlightModel(index: number): void {
    this.highlighted = index;
    const row = this.rows[index];
    this.highlightedPart = row === undefined ? '' : this.rowPart(row);
  }

  private isHighlighted(row: ModelOption): boolean {
    return this.highlightedPart === this.rowPart(row);
  }

  private clearRowFeedback(): void {
    this.hoverKey = '';
    this.focusKey = '';
  }

  private rowActive(key: string): boolean {
    if (this.saving || this.busy) { return false; }
    return this.hoverKey === key || this.focusKey === key;
  }

  private updateHover(key: string, hovered: boolean): void {
    if (this.saving || this.busy) { return; }
    if (hovered) {
      this.hoverTransition((): void => { this.hoverKey = key; });
    } else if (this.hoverKey === key) {
      this.hoverTransition((): void => { this.hoverKey = ''; });
    }
  }

  private updateFocus(key: string, focused: boolean): void {
    if (focused) { this.focusKey = key; }
    else if (this.focusKey === key) { this.focusKey = ''; }
  }

  private effortKey(id: string): string { return 'effort-' + (id || 'default'); }

  /** Hover paint eases over 100ms so the row highlight does not jump on pointer entry. */
  private hoverTransition(update: () => void): void {
    this.getUIContext().animateTo({ duration: motionDuration(100, this.getUIContext().getHostContext()), curve: curves.cubicBezierCurve(0.4, 0, 0.2, 1) }, update);
  }

  private groupModels(id: string): ModelOption[] {
    return this.groups.find((group: DesktopModelGroup): boolean => group.id === id)?.models ?? [];
  }

  private back(): void {
    this.cancelPopupMeasurement();
    if (this.canReturnToRoot()) {
      const from = this.pane;
      this.pane = 'root';
      if (this.keyboard) { this.focusAfterRender(from + '-entry'); }
    } else { this.close(this.keyboard); }
  }

  private moveModel(step: number): void {
    if (this.rows.length === 0) { return; }
    this.highlightModel((this.highlighted + this.rows.length + step) % this.rows.length);
    this.explicitIndex = this.highlighted;
    this.revealModel();
    if (!this.canSearch()) { this.focusAfterRender(this.rowPart(this.rows[this.highlighted])); }
  }

  private revealModel(): void {
    if (this.highlighted < 0 || this.highlighted >= this.rows.length) { return; }
    let at = this.highlighted;
    for (let group = 0; group < this.groups.length; group++) {
      const count = this.groups[group].models.length;
      if (at < count) {
        this.scroller.scrollToItemInGroup(group, at, false, ScrollAlign.AUTO);
        break;
      }
      at -= count;
    }
  }

  private revealEffort(): void {
    const menu = this.popupSerial;
    this.getUIContext().postFrameCallback(new StartupFrameCallback((): void => {
      if (!this.opened || this.pane !== 'effort' || this.popupSerial !== menu) { return; }
      const index = this.effortChoices().indexOf(this.selection?.effort || this.selectedModel()?.defaultEffort || '');
      if (index >= 0) { this.effortScroller.scrollToIndex(index, false, ScrollAlign.AUTO); }
    }));
  }

  private effortNavigation(key: number): boolean {
    const down = key === KeyCode.KEYCODE_DPAD_DOWN;
    if (!down && key !== KeyCode.KEYCODE_DPAD_UP && key !== KeyCode.KEYCODE_TAB) { return false; }
    const choices = this.effortChoices();
    if (choices.length === 0) { return false; }
    const at = choices.findIndex((id: string): boolean => this.effortKey(id) === this.focusKey);
    if (key === KeyCode.KEYCODE_TAB) {
      if (at < 0) { return false; }
      this.chooseEffort(choices[at]);
      return true;
    }
    const index = at < 0 ? (down ? 0 : choices.length - 1) : (at + choices.length + (down ? 1 : -1)) % choices.length;
    this.effortScroller.scrollToIndex(index, false, ScrollAlign.AUTO);
    this.focusAfterRender(this.effortKey(choices[index]));
    return true;
  }

  private popupKey(event: KeyEvent): boolean {
    if (event.type !== KeyType.Down || !this.opened) { return false; }
    this.keyboard = true;
    const key = event.keyCode;
    if (key === KeyCode.KEYCODE_ESCAPE || (key === KeyCode.KEYCODE_TAB && event.getModifierKeyState?.(['Shift']))) {
      this.back();
      return true;
    }
    if (this.saving || this.busy) { return false; }
    if (this.pane === 'root') {
      const forward = key === KeyCode.KEYCODE_DPAD_DOWN || key === KeyCode.KEYCODE_TAB;
      const backward = key === KeyCode.KEYCODE_DPAD_UP;
      if (forward || backward) {
        const entries: string[] = ['models-entry'];
        if (this.supportsEffort()) { entries.push('effort-entry'); }
        if (this.hasTeam) { entries.push('team-entry'); }
        if (!this.catalog?.models.length) { entries.push('settings'); }
        const focused = this.focusKey ? this.focusKey : '';
        const current = focused.startsWith('drill-') ? focused.slice(6) + '-entry' :
          (focused === 'settings' ? 'settings' : '');
        const at = entries.indexOf(current);
        const next = at < 0 ? (forward ? entries[0] : entries[entries.length - 1]) :
          entries[(at + entries.length + (forward ? 1 : -1)) % entries.length];
        this.focusAfterRender(next);
        return true;
      }
      return false;
    }
    if (this.pane === 'effort') { return this.effortNavigation(key); }
    if (this.pane !== 'models') { return false; }
    if (key === KeyCode.KEYCODE_DPAD_UP || key === KeyCode.KEYCODE_DPAD_DOWN) {
      this.moveModel(key === KeyCode.KEYCODE_DPAD_UP ? -1 : 1);
      if (this.canSearch() && !this.searchFocused) { this.focusAfterRender('search'); }
      return true;
    }
    if (key === KeyCode.KEYCODE_ENTER || key === KeyCode.KEYCODE_TAB) {
      // 重试、返回、清空等按钮由各自的点击/Tab 路径处理，不误提交高亮行。
      const target = this.searchFocused && this.canSearch() ? this.rows[this.highlighted] :
        this.rows.find((row: ModelOption): boolean => this.rowPart(row) === this.focusedModel);
      if (target === undefined) { return false; }
      this.chooseModel(target);
      return true;
    }
    return false;
  }

  private chooseModel(model?: ModelOption): void {
    if (!this.opened || this.busy || this.saving || model === undefined) { return; }
    if (desktopModelMatches(model, this.selection)) { this.close(true); return; }
    this.submit({ provider: model.provider, modelId: model.modelId, effort: '' });
  }

  private chooseEffort(id: string): void {
    const selection = this.selection;
    if (!this.opened || this.busy || this.saving || selection === undefined || !this.effortChoices().includes(id)) { return; }
    if ((selection.effort || this.selectedModel()?.defaultEffort || '') === id) { this.close(true); return; }
    this.submit({ provider: selection.provider, modelId: selection.modelId, effort: id });
  }

  private async submit(selection: ModelSelection): Promise<void> {
    if (this.saving || this.busy) { return; }
    const version = ++this.chooseVersion;
    const menu = this.popupSerial;
    const token = this.focusToken;
    this.pendingSelection = selection;
    this.saving = true;
    // R13 LOC-16：失败兜底文案资源化（此前硬编码中文，en_US 下仍显示中文）。
    let problem: ResourceStr;
    try { problem = await this.onSelect(selection); } catch (_) { problem = $r('app.string.desktop_settings_r14_model_picker_switch_failed'); }
    if (version !== this.chooseVersion) { return; }
    this.pendingSelection = undefined;
    this.saving = false;
    // ModelSelect.closeAfterSelection 对触摸和键盘一视同仁。外部关闭或重开后不接管新焦点。
    if (!problem) {
      if (this.opened && menu === this.popupSerial && token === this.focusToken) { this.close(true); }
    }
    else { this.getUIContext().getPromptAction().showToast({ message: problem }); }
  }

  private pendingEffort(id: string): boolean {
    const pending = this.pendingSelection;
    return pending !== undefined && pending.provider === this.selection?.provider &&
      pending.modelId === this.selection?.modelId && pending.effort === id;
  }

  @Builder
  private PendingMark() {
    Image($r('app.media.dsh_account_loading_outline')).width(14).height(14).supportSvg2(true)
      .colorFilter($r('app.color.desktop_surface_label_tertiary')).draggable(false).accessibilityLevel('no')
  }

  private badgeTone(model?: ModelOption): string {
    return getString(model?.badge, 'tone') ?? 'outline';
  }

  private badgeStroke(model?: ModelOption): number {
    return this.badgeTone(model) === 'outline' ? MODEL_PICKER_BADGE_BORDER : 0;
  }

  private badgeInset(model?: ModelOption): number {
    return 4 + 16 + 2 * this.badgeStroke(model);
  }

  private badgeInk(tone: string): Resource {
    if (tone === 'info') { return $r('app.color.desktop_state_business_primary'); }
    if (tone === 'success') { return $r('app.color.desktop_state_success_primary'); }
    if (tone === 'warning') { return $r('app.color.desktop_state_warn_primary'); }
    if (tone === 'neutral') { return $r('app.color.desktop_surface_label_secondary'); }
    return $r('app.color.desktop_surface_label_tertiary');
  }

  private badgeFill(tone: string): ResourceColor {
    if (tone === 'info') { return $r('app.color.desktop_state_business_background'); }
    if (tone === 'success') { return $r('app.color.desktop_state_success_background'); }
    if (tone === 'warning') { return $r('app.color.desktop_surface_warn_tint'); }
    if (tone === 'neutral') { return $r('app.color.composer_selector_fill'); }
    return Color.Transparent;
  }

  @Builder
  private Badge(model?: ModelOption) {
    if (desktopLocalizedText(model?.badge, 'text')) {
      Text(desktopLocalizedText(model?.badge, 'text')).fontSize(Fs.MICRO).lineHeight(MODEL_PICKER_BADGE_LINE).fontWeight(FontWeight.Medium)
        .padding({ left: 8, right: 8, top: 1, bottom: 1 }).maxLines(1).flexShrink(0)
        .constraintSize({ minHeight: MODEL_PICKER_BADGE_LINE + 2 + 2 * this.badgeStroke(model) })
        .border({ width: this.badgeStroke(model), color: $r('app.color.desktop_hairline_l4') }).borderRadius(Radius.PILL)
        .backgroundColor(this.badgeFill(this.badgeTone(model))).fontColor(this.badgeInk(this.badgeTone(model)))
    }
  }

  @Builder
  private DrillRow(id: string, label: ResourceStr, value: ResourceStr) {
    Button({ type: ButtonType.Normal, buttonStyle: ButtonStyleMode.TEXTUAL }) {
      // 二级入口行：ModelSelect.module.css:344-362 `.cell`（h34、r12、gap6、13/20、pad 0 8）。
      Row({ space: 6 }) {
        Text(label).fontSize(Fs.COMPACT).lineHeight(DESKTOP_TYPE_SMALL_LINE).fontColor($r('app.color.desktop_surface_label_primary'))
        Row({ space: 4 }) {
          Text(value).fontSize(Fs.COMPACT).layoutWeight(1).maxLines(1).textAlign(TextAlign.End)
            .textOverflow({ overflow: TextOverflow.Ellipsis }).fontColor($r('app.color.desktop_surface_label_tertiary'))
          if (id === 'models') { this.Badge(this.selectedModel()) }
        }.layoutWeight(1)
        Image($r('app.media.dsh_browser_chevron_right_outline')).width(12).height(12).supportSvg2(true).colorFilter($r('app.color.desktop_surface_label_tertiary')).accessibilityLevel('no')
      }.width('100%')
    }.key(this.pickerKey(id + '-entry')).id(this.pickerKey(id + '-entry')).width('100%').height(34).padding({ left: 8, right: 8 }).borderRadius(Radius.M)
      .backgroundColor(this.rowActive('drill-' + id) ? $r('app.color.desktop_surface_hover') : Color.Transparent)
      .defaultFocus(id === 'models').enabled(!this.saving && !this.busy).focusOnTouch(false).focusBox(desktopFocusBox())
      .onClick((): void => { this.drill(id); }).hoverEffect(HoverEffect.None).fontSize(Fs.SECONDARY)
      .onTouch((event: TouchEvent): void => {
        if (event.type === TouchType.Down) { this.notePickerPointer(event.source, event.sourceTool); }
      })
      .onMouse((event: MouseEvent): void => {
        if (event.action === MouseAction.Press) { this.notePickerPointer(event.source, event.sourceTool); }
      })
      .onKeyPreIme((event: KeyEvent): boolean => {
        if (event.keyCode === KeyCode.KEYCODE_ENTER || event.keyCode === KeyCode.KEYCODE_SPACE) {
          if (event.type === KeyType.Down) { this.keyboard = true; this.drill(id); }
          return true;
        }
        if (event.type === KeyType.Down) { this.keyboard = true; }
        return false;
      })
      .onHover((hovered: boolean): void => { this.updateHover('drill-' + id, hovered); })
      .onFocus((): void => { this.updateFocus('drill-' + id, true); })
      .onBlur((): void => { this.updateFocus('drill-' + id, false); })
  }

  @Builder
  private PaneTitle(title: ResourceStr) {
    if (this.selectedModel() !== undefined || this.hasTeam) {
      Button({ type: ButtonType.Normal, buttonStyle: ButtonStyleMode.TEXTUAL }) {
        Row({ space: 6 }) {
          Image($r('app.media.dsh_browser_chevron_left_outline')).width(14).height(14).supportSvg2(true).accessibilityLevel('no')
          Text(title).fontSize(Fs.COMPACT).fontWeight(FontWeight.Medium)
        }.width('100%')
      }.key(this.pickerKey('back')).width('100%').height(30).padding({ left: 6, right: 6 })
        .accessibilityText($r('app.string.desktop_chat_model_back')).focusOnTouch(false).focusBox(desktopFocusBox())
        .onClick((): void => { this.back(); }).hoverEffect(HoverEffect.Auto).borderRadius(Radius.M).fontSize(Fs.CAPTION)
    }
  }

  // 只观察首个可见组。与 MenuGroup 的起点哨兵一致，标题已经吸顶才铺底。
  private syncStuckProvider(first: number): void {
    this.firstGroup = first;
    const group = this.groups[first];
    let id: string = '';
    if (group !== undefined) {
      const rect = this.scroller.getItemRect(first);
      if (rect.y < 0 && rect.y + rect.height > 0) { id = group.id; }
    }
    if (this.stuckProvider !== id) { this.stuckProvider = id; }
  }

  @Builder
  private ProviderHeading(group: DesktopModelGroup) {
    Text(this.providerName(group.id, group.name)).fontSize(Fs.MICRO).lineHeight(MODEL_PICKER_META_LINE).width('100%')
      .padding({ left: 7, right: 7, top: 4, bottom: 2 }).fontWeight(500)
      .constraintSize({ minHeight: MODEL_PICKER_HEADING_HEIGHT })
      .fontColor($r('app.color.desktop_surface_label_tertiary')).borderRadius(Radius.M)
      .backgroundColor(this.stuckProvider === group.id ? $r('app.color.desktop_model_group_stuck') : Color.Transparent)
  }

  @Builder
  private ModelRow(row: ModelOption) {
    Button({ type: ButtonType.Normal, buttonStyle: ButtonStyleMode.TEXTUAL }) {
      Row({ space: 6 }) {
        Row({ space: 4 }) {
          Text(row.modelName).fontSize(Fs.COMPACT).lineHeight(DESKTOP_TYPE_BADGE_LINE)
            .fontColor(this.saving || this.busy ? $r('app.color.desktop_surface_label_dimmed') : $r('app.color.desktop_surface_label_primary')).maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis }).flexShrink(1)
          this.Badge(row)
        }.layoutWeight(1)
        Stack() {
          if (desktopModelMatches(row, this.pendingSelection)) { this.PendingMark() }
          else if (desktopModelMatches(row, this.selection)) {
            Image($r('app.media.dsh_dock_check')).width(14).height(14).supportSvg2(true)
              .colorFilter($r('app.color.desktop_surface_label_primary')).accessibilityLevel('no')
          }
        }.width(14).height(14)
      }.width('100%')
    }.key(this.pickerKey(this.rowPart(row))).id(this.pickerKey(this.rowPart(row))).width('100%').height(34).borderRadius(Radius.M).padding({ left: 7, right: 7, top: 5, bottom: 5 })
      .backgroundColor(!this.saving && !this.busy && this.isHighlighted(row) ? $r('app.color.desktop_surface_hover') : Color.Transparent)
      .accessibilityDescription(this.captionText(this.providerName(row.provider, row.providerName)))
      .accessibilitySelected(desktopModelMatches(row, this.selection)).enabled(!this.saving && !this.busy)
      .focusOnTouch(false).focusBox(desktopFocusBox())
      .onMouse((event: MouseEvent): void => {
        if (event.action !== MouseAction.Move || this.saving || this.busy || this.isHighlighted(row)) { return; }
        this.highlightModel(this.indexOfRow(row));
        this.explicitIndex = this.highlighted;
        if (!this.canSearch()) { this.focusAfterRender(this.rowPart(row)); }
      })
      .onFocus((): void => {
        if (this.saving || this.busy) { return; }
        this.focusedModel = this.rowPart(row);
        this.highlightModel(this.indexOfRow(row));
        this.explicitIndex = this.highlighted;
      })
      .onBlur((): void => { if (this.focusedModel === this.rowPart(row)) { this.focusedModel = ''; } })
      .onClick((): void => { this.chooseModel(row); }).hoverEffect(HoverEffect.None).fontSize(Fs.SECONDARY)
  }

  // 文字测量与视觉提示使用同一条已本地化的完整句子。仅读数值 ID，避免跨包资源引用。
  private issueText(failure?: DesktopModelFailure): string {
    const message = failure === undefined ? this.captionText(this.problem) : failure.message;
    const resources = this.getUIContext().getHostContext()?.resourceManager;
    if (resources === undefined) { return message; }
    if (failure === undefined) {
      return resources.getStringSync($r('app.string.desktop_model_picker_action_error').id, message);
    }
    const name = this.captionText(this.providerName(failure.id, failure.name));
    return resources.getStringSync($r('app.string.desktop_model_picker_provider_warning').id, name, message);
  }

  private retryLabel(): Resource {
    return this.pane === 'effort' ? $r('app.string.desktop_chat_model_reload') : $r('app.string.desktop_common_retry');
  }

  @Builder
  private CatalogIssue(message: string, warning: boolean) {
    Row({ space: 6 }) {
      Text(message).fontSize(Fs.MICRO).lineHeight(MODEL_PICKER_META_LINE).maxLines(2)
        .textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
        .fontColor(warning ? $r('app.color.desktop_state_warn_label') : $r('app.color.desktop_state_error_primary'))
      Button(this.retryLabel(), { type: ButtonType.Normal, buttonStyle: ButtonStyleMode.TEXTUAL })
        .height(16).padding(0).enabled(!this.loading && !this.saving).focusOnTouch(false).focusBox(desktopFocusBox())
        .onClick((): void => { this.onLoad(true); }).hoverEffect(HoverEffect.Auto).borderRadius(Radius.M)
        .fontSize(Fs.MICRO).fontWeight(600)
        .fontColor(warning ? $r('app.color.desktop_state_warn_label') : $r('app.color.desktop_state_error_primary'))
    }.width('100%').alignItems(VerticalAlign.Top).padding({ left: 7, right: 7, top: 6, bottom: 6 }).borderRadius(Radius.M)
      .margin({ bottom: 3 })
      .backgroundColor(warning ? $r('app.color.composer_selector_fill') : $r('app.color.desktop_surface_hover_danger'))
  }

  @Builder
  private CatalogNotices() {
    Scroll() {
      Column() {
        if (this.pane === 'models' && this.loading) {
          Text($r('app.string.desktop_model_picker_refreshing')).fontSize(Fs.CAPTION).lineHeight(DESKTOP_TYPE_BADGE_LINE).padding(8)
            .fontColor($r('app.color.desktop_surface_label_tertiary'))
        }
        if (this.problem) { this.CatalogIssue(this.issueText(), false) }
        if (this.pane === 'models') {
          ForEach(this.catalog?.failures ?? [], (entry: DesktopModelFailure): void => {
            this.CatalogIssue(this.issueText(entry), true)
          }, (entry: DesktopModelFailure): string => JSON.stringify([entry.id, entry.name, entry.message]))
        }
      }.width('100%').alignItems(HorizontalAlign.Start)
    }.width('100%').constraintSize({ maxHeight: this.noticeLimit() }).scrollBar(BarState.Auto)
      .onAreaChange((_old: Area, area: Area): void => {
        const height = Math.ceil(Number(area.height));
        if (Number.isFinite(height) && this.noticeHeight !== height) { this.noticeHeight = height; }
      })
  }

  @Builder
  private ModelList() {
    if (this.canSearch()) {
      Stack({ alignContent: Alignment.End }) {
        TextInput({ text: this.query, placeholder: $r('app.string.desktop_chat_model_search') })
          .key(this.pickerKey('search')).id(this.pickerKey('search')).height(26).width('100%')
          .fontSize(Fs.CAPTION).fontWeight(FontWeight.Normal).lineHeight(MODEL_PICKER_META_LINE).enabled(!this.saving)
          .placeholderFont({ size: Fs.CAPTION, weight: FontWeight.Normal })
          .padding({ left: 7, right: this.query ? 34 : 7, top: 0, bottom: 0 }).borderRadius(Radius.M).backgroundColor(Color.Transparent)
          .fontColor($r('app.color.desktop_surface_label_primary'))
          .placeholderColor($r('app.color.desktop_surface_label_caption'))
          .accessibilityText($r('app.string.desktop_chat_model_search'))
          // 仅禁止程序聚焦时自动弹键盘。直接点击 TextInput 仍走系统编辑路径。
          .enableKeyboardOnFocus(false)
          .accessibilityDescription(this.searchPosition())
          .onFocus((): void => { this.searchFocused = true; })
          .onBlur((): void => { this.searchFocused = false; })
          .onChange((query: string): void => { this.updateResults(query, 0); })
          .onKeyPreIme((event: KeyEvent): boolean => this.popupKey(event))
        if (this.query) {
          Button({ buttonStyle: ButtonStyleMode.TEXTUAL }) {
            Image($r('app.media.dsh_dock_close_fill')).width(14).height(14).supportSvg2(true)
              .colorFilter($r('app.color.desktop_surface_label_secondary')).accessibilityLevel('no')
          }.key(this.pickerKey('clear')).width(24).height(24).padding(0).borderRadius(Radius.PILL)
            .margin({ right: 4 })
            .backgroundColor(this.rowActive('search-clear') ? $r('app.color.desktop_surface_hover') : Color.Transparent)
            .enabled(!this.saving && !this.busy)
            .accessibilityText($r('app.string.desktop_chat_model_search_clear'))
            .focusOnTouch(false).focusBox(desktopFocusBox())
            .onClick((): void => { this.updateResults('', 0); this.focusAfterRender('search'); }).hoverEffect(HoverEffect.None)
            .onHover((hovered: boolean): void => { this.updateHover('search-clear', hovered); })
            .onFocus((): void => { this.updateFocus('search-clear', true); })
            .onBlur((): void => { this.updateFocus('search-clear', false); })
        }
      }.width('100%').margin({ top: 2, bottom: 3 })
    }
    if (this.hasNotices()) { this.CatalogNotices() }
    if (this.groups.length > 0) {
      List({ scroller: this.scroller }) {
        ForEach(this.groups, (group: DesktopModelGroup, index: number): void => {
          ListItemGroup({ header: this.ProviderHeading(group) }) {
            ForEach(this.groupModels(group.id), (row: ModelOption): void => { ListItem() { this.ModelRow(row) } },
              (row: ModelOption): string => JSON.stringify([row.modelId, row.modelName, desktopLocalizedText(row.badge, 'text'), this.badgeTone(row)]))
          }.margin({ top: index > 0 ? 3 : 0 })
        }, (group: DesktopModelGroup): string => group.id + ':' + group.name)
      }.width('100%').constraintSize({ maxHeight: this.listLimit() })
        .sticky(StickyStyle.Header).scrollBar(BarState.Auto).edgeEffect(EdgeEffect.None)
        .onScrollIndex((first: number): void => { this.syncStuckProvider(first); })
        .onDidScroll((): void => { this.syncStuckProvider(this.firstGroup); })
    } else if (!this.loading && !this.problem) {
      Text(this.query ? $r('app.string.desktop_chat_model_search_empty') : $r('app.string.desktop_chat_model_empty'))
        .fontSize(Fs.CAPTION).lineHeight(DESKTOP_TYPE_BADGE_LINE).padding(8).fontColor($r('app.color.desktop_surface_label_tertiary'))
    }
  }

  @Builder
  private EffortRow(id: string, label: ResourceStr) {
    Button({ type: ButtonType.Normal, buttonStyle: ButtonStyleMode.TEXTUAL }) {
      // 推理强度行：ModelSelect.module.css:251-261（min-h34、r12、pad 5 7、gap6）+ `:295-306`（13/18）。
      Row({ space: 6 }) {
        Text(label).fontSize(Fs.COMPACT).lineHeight(DESKTOP_TYPE_BADGE_LINE).layoutWeight(1)
          .fontColor(this.saving || this.busy ? $r('app.color.desktop_surface_label_dimmed') : $r('app.color.desktop_surface_label_primary'))
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        Stack() {
          if (this.pendingEffort(id)) { this.PendingMark() }
          else if ((this.selection?.effort || this.selectedModel()?.defaultEffort || '') === id) {
            Image($r('app.media.dsh_dock_check')).width(14).height(14).supportSvg2(true)
              .colorFilter($r('app.color.desktop_surface_label_primary')).accessibilityLevel('no')
          }
        }.width(14).height(14)
      }.width('100%')
    }.key(this.pickerKey('effort-' + (id || 'default'))).id(this.pickerKey(this.effortKey(id))).width('100%').height(34).borderRadius(Radius.M)
      .padding({ left: 7, right: 7, top: 5, bottom: 5 })
      .backgroundColor(this.rowActive(this.effortKey(id)) ? $r('app.color.desktop_surface_hover') : Color.Transparent)
      .accessibilitySelected((this.selection?.effort || this.selectedModel()?.defaultEffort || '') === id)
      .enabled(!this.saving && !this.busy).focusOnTouch(false).focusBox(desktopFocusBox())
      .onClick((): void => { this.chooseEffort(id); }).hoverEffect(HoverEffect.None).fontSize(Fs.SECONDARY)
      .onHover((hovered: boolean): void => { this.updateHover(this.effortKey(id), hovered); })
      .onFocus((): void => { this.updateFocus(this.effortKey(id), true); })
      .onBlur((): void => { this.updateFocus(this.effortKey(id), false); })
  }

  @Builder
  private TeamPane() {
    // 标题走资源（ModelSelect.tsx:544-578 全部 t()），不再写死中文。
    this.PaneTitle($r('app.string.desktop_model_team'))
    Row({ space: 8 }) {
      Text($r('app.string.desktop_model_team')).fontSize(Fs.SECONDARY).layoutWeight(1)
      Toggle({ type: ToggleType.Switch, isOn: this.teamEnabled }).systemMaterial(controlMaterial()).key(this.pickerKey('team-switch'))
        .accessibilityText($r('app.string.desktop_model_team')).enabled(this.teamReady && !this.busy && !this.teamSaving)
        .focusOnTouch(false).focusBox(desktopFocusBox())
        .onChange((enabled: boolean): void => {
          if (!enabled && this.teamUsed) { this.close(); }
          this.onTeamMode(enabled);
        })
    }.width('100%').padding(6)
    Text($r('app.string.desktop_model_team_hint'))
      .fontSize(Fs.COMPACT).padding(6).fontColor($r('app.color.desktop_surface_label_secondary'))
    if (this.teamProblem) { this.TeamProblemRow() }
  }

  private watchPopupFont(): void {
    try {
      const app = this.getUIContext().getHostContext()?.getApplicationContext();
      if (app === undefined) { return; }
      let id: number = -1;
      const listener = new DesktopModelFontListener((): void => {
        if (!this.opened || this.popupApplication !== app || this.popupFontListener !== id) { return; }
        this.popupLabelWidths.clear();
        if (this.pane === 'models' || this.pane === 'effort') { this.refreshPopupWidth(); }
      });
      id = app.on('environment', listener);
      this.popupFontListener = id;
      this.popupApplication = app;
    } catch (_) {}
  }

  private cancelPopupMeasurement(): void {
    if (this.popupMeasureTimer !== -1) {
      clearTimeout(this.popupMeasureTimer);
      this.popupMeasureTimer = -1;
    }
  }

  // 同一轮打开按最终文案和字形缓存。过滤复用已量的行，目录改名、徽章和字号不同则分别测量。
  private popupLabelWidth(label: ResourceStr, fontSize: number, weight: number = 400): number {
    const text = this.captionText(label);
    if (!text) { return 0; }
    const key = fontSize + ':' + weight + ':' + text;
    const cached = this.popupLabelWidths.get(key);
    if (cached !== undefined) { return cached; }
    // 只向新文字收取预算，负数表示当前行尚未测完，下一拍从该行继续。
    this.popupMeasureBudget--;
    if (this.popupMeasureBudget < 0) { return MODEL_PICKER_PANE_WIDTH; }
    const ui = this.getUIContext();
    const width = ui.px2vp(ui.getMeasureUtils().measureText({
      textContent: text, fontSize: fontSize, fontWeight: weight
    }));
    if (!Number.isFinite(width) || width <= 0) { return MODEL_PICKER_PANE_WIDTH; }
    this.popupLabelWidths.set(key, width);
    return width;
  }

  private issueWidth(failure?: DesktopModelFailure): number {
    const retry = this.popupLabelWidth(this.retryLabel(), Fs.MICRO, 600);
    return 8 + 14 + 6 + retry + this.popupLabelWidth(this.issueText(failure), Fs.MICRO);
  }

  private modelListWidth(): number {
    let width = this.popupMeasuredWidth;
    while (this.popupMeasuredRows < this.rows.length) {
      const row = this.rows[this.popupMeasuredRows];
      const badge = desktopLocalizedText(row.badge, 'text');
      const extra = badge ? this.badgeInset(row) + this.popupLabelWidth(badge, Fs.MICRO, 500) : 0;
      width = Math.max(width, MODEL_PICKER_OPTION_INSET + this.popupLabelWidth(row.modelName, Fs.COMPACT) + extra);
      if (width >= MODEL_PICKER_PANE_WIDTH) { return MODEL_PICKER_PANE_WIDTH; }
      this.popupMeasuredWidth = width;
      this.popupMeasuredRows++;
    }
    for (const group of this.groups) {
      width = Math.max(width, 8 + 14 + this.popupLabelWidth(this.providerName(group.id, group.name), Fs.MICRO, 500));
      if (width >= MODEL_PICKER_PANE_WIDTH) { return MODEL_PICKER_PANE_WIDTH; }
    }
    if (this.loading || (!this.problem && this.groups.length === 0)) {
      const status = this.loading ? $r('app.string.desktop_model_picker_refreshing') :
        (this.query ? $r('app.string.desktop_chat_model_search_empty') : $r('app.string.desktop_chat_model_empty'));
      width = Math.max(width, 8 + 16 + this.popupLabelWidth(status, Fs.CAPTION));
    }
    if (this.problem) {
      width = Math.max(width, this.issueWidth());
    }
    for (const failure of this.catalog?.failures ?? []) {
      width = Math.max(width, this.issueWidth(failure));
      if (width >= MODEL_PICKER_PANE_WIDTH) { return MODEL_PICKER_PANE_WIDTH; }
    }
    return width;
  }

  private effortListWidth(): number {
    const choices = this.effortChoices();
    let width = this.problem ? this.issueWidth() : 0;
    if (choices.length === 0) {
      return Math.max(width, 8 + 16 + this.popupLabelWidth($r('app.string.desktop_model_picker_efforts_empty'), Fs.CAPTION));
    }
    for (const id of choices) {
      width = Math.max(width, MODEL_PICKER_OPTION_INSET + this.popupLabelWidth(this.effortLabel(id), Fs.COMPACT));
      if (width >= MODEL_PICKER_PANE_WIDTH) { return MODEL_PICKER_PANE_WIDTH; }
    }
    return width;
  }

  // .menu 的 fit-content 在目录或可见结果变化时确定。渲染、键盘高亮、调整窗口只做数值限幅。
  private refreshPopupWidth(): void {
    this.popupMeasuredRows = 0;
    this.popupMeasuredWidth = MODEL_PICKER_ROOT_WIDTH;
    // 连续搜索 / 刷新沿用已预约的回调，既不推迟它，也不在同一拍重复领取预算。
    if (this.popupMeasureTimer === -1) { this.measurePopupBatch(); }
  }

  private measurePopupBatch(): void {
    try {
      const pixels = this.getUIContext().fp2px(Fs.COMPACT);
      if (pixels !== this.popupFontPixels) {
        this.popupFontPixels = pixels;
        this.popupLabelWidths.clear();
        this.popupMeasuredRows = 0;
        this.popupMeasuredWidth = MODEL_PICKER_ROOT_WIDTH;
      }
      this.popupMeasureBudget = MODEL_PICKER_MEASURE_BATCH;
      const width = this.pane === 'effort' ? this.effortListWidth() : this.modelListWidth();
      this.popupNaturalWidth = Math.min(MODEL_PICKER_PANE_WIDTH, Math.max(MODEL_PICKER_ROOT_WIDTH, Math.ceil(width)));
      if (this.popupMeasureBudget < 0) {
        // 测完前使用显式上限，避免每一批新结果都把菜单向外撑一次。
        let timer: number = -1;
        timer = setTimeout((): void => {
          if (timer !== this.popupMeasureTimer) { return; }
          this.popupMeasureTimer = -1;
          if (this.opened && (this.pane === 'models' || this.pane === 'effort')) { this.measurePopupBatch(); }
        }, 16);
        this.popupMeasureTimer = timer;
      }
    } catch (_) {
      this.popupNaturalWidth = MODEL_PICKER_PANE_WIDTH;
    }
  }

  /**
   * R597：弹层根容器必须显式定宽（constraintSize 只是上限，子项 width('100%') 会撑出外框）。
   * root/team 240；models/effort 上限 420，窄窗按视口减 24 收窄。视口宽仅在打开时读取一次并订阅
   * windowSizeChange（同 DesktopInteractionPane），渲染期只读 @State，不再同步查窗口。
   */
  private popupWidth(): number {
    const target = this.pane === 'root' || this.pane === 'team' ? MODEL_PICKER_ROOT_WIDTH : this.popupNaturalWidth;
    const viewport = this.viewportWidth;
    if (!Number.isFinite(viewport) || viewport <= 0) { return target; }
    return Math.max(1, Math.min(target, Math.floor(viewport - MODEL_PICKER_VIEWPORT_INSET)));
  }

  private popupMaxHeight(): number {
    if (!Number.isFinite(this.viewportHeight) || this.viewportHeight <= 0) { return MODEL_PICKER_MAX_HEIGHT; }
    return Math.max(1, Math.min(MODEL_PICKER_MAX_HEIGHT, Math.floor(this.viewportHeight - MODEL_PICKER_VERTICAL_INSET)));
  }

  private contentHeight(): number {
    const search = this.pane === 'models' && this.canSearch() ? MODEL_PICKER_SEARCH_BLOCK : 0;
    return Math.max(1, this.popupMaxHeight() - 8 - search);
  }

  private hasNotices(): boolean {
    return !!this.problem || (this.pane === 'models' && (this.loading || (this.catalog?.failures.length ?? 0) > 0));
  }

  // 多条告警独立滚动。正常短窗至少保留一个分组标题和一个选项的空间。
  private noticeLimit(): number {
    const room = this.contentHeight();
    const reserve = this.pane === 'models' && this.groups.length > 0 ?
      MODEL_PICKER_HEADING_HEIGHT + MODEL_PICKER_OPTION_HEIGHT : MODEL_PICKER_OPTION_HEIGHT;
    return Math.max(1, Math.floor(Math.max(room / 2, room - reserve)));
  }

  private listLimit(): number {
    const notices = this.hasNotices() ? Math.min(this.noticeHeight, this.noticeLimit()) : 0;
    return Math.max(1, this.contentHeight() - notices);
  }

  private readPopupViewport(): void {
    const owner = this.viewportWindow;
    if (owner === undefined) { return; }
    try {
      const rect = owner.getWindowProperties().windowRect;
      const viewport = this.getUIContext().px2vp(rect.width);
      const height = this.getUIContext().px2vp(rect.height);
      if (Number.isFinite(height) && height > 0) { this.viewportHeight = height; }
      if (Number.isFinite(viewport) && viewport > 0) { this.viewportWidth = viewport; }
    } catch (_) {}
  }

  private watchPopupViewport(): void {
    if (this.viewportWindow !== undefined) { return; }
    try {
      const name = this.getUIContext().getWindowName();
      if (!name) { return; }
      const owner = window.findWindow(name);
      this.viewportWindow = owner;
      this.readPopupViewport();
      owner.on('windowSizeChange', this.viewportChanged);
    } catch (_) {
      this.releasePopupViewport();
    }
  }

  private releasePopupViewport(): void {
    this.cancelPopupMeasurement();
    const app = this.popupApplication;
    this.popupApplication = undefined;
    if (app !== undefined && this.popupFontListener >= 0) {
      try { app.off('environment', this.popupFontListener).catch((): void => {}); } catch (_) {}
    }
    this.popupFontListener = -1;
    this.popupLabelWidths.clear();
    const owner = this.viewportWindow;
    this.viewportWindow = undefined;
    this.viewportWidth = 0;
    this.viewportHeight = 0;
    this.noticeHeight = 0;
    if (owner === undefined) { return; }
    try { owner.off('windowSizeChange', this.viewportChanged); } catch (_) {}
  }

  @Builder
  private Popup() {
    Column() {
      if (this.pane === 'root') {
        Scroll() {
          Column() {
            this.DrillRow('models', $r('app.string.desktop_chat_model'), this.modelCaption())
            if (this.supportsEffort()) {
              this.DrillRow('effort', $r('app.string.desktop_chat_effort'), this.effortCaption())
            }
            // R13 LOC-22：入口名与开/关态走资源（此前硬编码中文，en_US 漏译）。
            if (this.hasTeam) {
              this.DrillRow('team', $r('app.string.desktop_settings_r14_model_picker_team_entry'),
                this.teamEnabled ? $r('app.string.desktop_settings_r14_model_picker_team_on') :
                  $r('app.string.desktop_settings_r14_model_picker_team_off'))
            }
            if (!this.catalog?.models.length) {
              Button($r('app.string.desktop_chat_model_settings'), { type: ButtonType.Normal, buttonStyle: ButtonStyleMode.TEXTUAL })
                .key(this.pickerKey('settings')).id(this.pickerKey('settings')).focusOnTouch(false).focusBox(desktopFocusBox())
                .onFocus((): void => { this.focusKey = 'settings'; })
                .onBlur((): void => { if (this.focusKey === 'settings') { this.focusKey = ''; } })
                .onClick((): void => { this.close(); this.onSettings(); }).hoverEffect(HoverEffect.Auto).borderRadius(Radius.M).height(36).fontSize(Fs.SECONDARY)
            }
          }.width('100%').alignItems(HorizontalAlign.Start)
        }.width('100%').constraintSize({ maxHeight: this.contentHeight() }).scrollBar(BarState.Auto)
      } else if (this.pane === 'models') {
        this.ModelList()
      } else if (this.pane === 'effort') {
        if (this.hasNotices()) { this.CatalogNotices() }
        if (this.effortChoices().length === 0) {
          Text($r('app.string.desktop_model_picker_efforts_empty')).fontSize(Fs.CAPTION).lineHeight(DESKTOP_TYPE_BADGE_LINE)
            .padding(8).fontColor($r('app.color.desktop_surface_label_tertiary'))
        } else {
          List({ scroller: this.effortScroller }) {
            ForEach(this.effortChoices(), (id: string): void => {
              ListItem() { this.EffortRow(id, this.effortLabel(id)) }
            }, (id: string): string => JSON.stringify([id, this.effortName(id)]))
          }.width('100%').constraintSize({ maxHeight: this.listLimit() }).scrollBar(BarState.Auto)
            .edgeEffect(EdgeEffect.None)
            .onAppear((): void => { this.revealEffort(); })
        }
      } else {
        Scroll() {
          Column() { this.TeamPane() }.width('100%').alignItems(HorizontalAlign.Start)
        }.width('100%').constraintSize({ maxHeight: this.contentHeight() }).scrollBar(BarState.Auto)
      }
    }.key(this.pickerKey('popup')).width(this.popupWidth()).padding(4).alignItems(HorizontalAlign.Start)
      .constraintSize({ maxHeight: this.popupMaxHeight() })
      .id(this.pickerKey('popup')).focusable(true)
      .onAppear((): void => { this.focusEnteredPane(); })
      .onKeyEvent((event: KeyEvent): boolean => this.popupKey(event))
  }

  build() {
    Button({ type: ButtonType.Normal, buttonStyle: ButtonStyleMode.TEXTUAL }) {
      Row({ space: 4 }) {
        if (this.compactTrigger()) {
          // R534 窄态：16 数据图标 + 4 间距 + 12 尾部槽（箭头/saving 进度），加内距 8/4 恰为 44；静态 UI 不加动画。
          Image($r('app.media.dsh_model_data_outline')).width(16).height(16).supportSvg2(true)
            .colorFilter($r('app.color.desktop_surface_label_tertiary')).accessibilityLevel('no')
          if (this.saving) { LoadingProgress().width(14).height(14).color($r('app.color.desktop_surface_label_tertiary')).flexShrink(0) }
          else {
            Image($r('app.media.dsh_queue_chevron_down_outline')).width(14).height(14).supportSvg2(true).flexShrink(0)
              .colorFilter($r('app.color.desktop_surface_label_caption'))
              .rotate({ angle: this.opened ? 180 : 0 }).accessibilityLevel('no')
          }
        } else {
          // 宽态只显示文字：WebUI 的 .triggerIcon 默认 display:none，只有放不下文字时才用图标替换
          // （ModelSelect.module.css:69-80）。原先宽态也挂了一枚常驻的数据图标，比参考多一个元素。
          this.Badge(this.selectedModel())
          // `.trigger` 行高 20px（ModelSelect.module.css:29），13/20/400。
          Text(this.modelCaption()).fontSize(Fs.COMPACT).lineHeight(DESKTOP_TYPE_SMALL_LINE)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).fontWeight(FontWeight.Normal).flexShrink(1)
            .fontColor(!this.busy || this.opened ? $r('app.color.desktop_surface_label_secondary') : $r('app.color.desktop_surface_label_dimmed')).constraintSize({ maxWidth: 360 })
          if (this.triggerEffortCaption()) {
            Text(this.triggerEffortCaption()).fontSize(Fs.COMPACT).lineHeight(DESKTOP_TYPE_SMALL_LINE)
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).fontWeight(FontWeight.Normal).flexShrink(1000)
              .fontColor($r('app.color.desktop_surface_label_caption'))
          }
          if (this.saving) { LoadingProgress().width(14).height(14).color($r('app.color.desktop_surface_label_tertiary')).flexShrink(0) }
          else {
            Image($r('app.media.dsh_queue_chevron_down_outline')).width(14).height(14).supportSvg2(true).flexShrink(0)
              .colorFilter($r('app.color.desktop_surface_label_caption'))
              .rotate({ angle: this.opened ? 180 : 0 }).accessibilityLevel('no')
              .animation({ duration: motionDuration(120, this.getUIContext().getHostContext()), curve: Curve.Ease })
          }
        }
      }.size(this.triggerContentSize())
    }.key(this.pickerKey('trigger')).id(this.pickerKey('trigger')).size(this.triggerSize())
      .constraintSize({ maxWidth: MODEL_PICKER_TRIGGER_MAX_WIDTH })
      .padding({ left: 8, right: 4 }).borderRadius(Radius.S).focusOnTouch(false).focusBox(desktopFocusBox())
      .accessibilityText(this.triggerAccessibilityText())
      .accessibilityDescription(this.hasAlternateRoot() ? this.captionText($r('app.string.desktop_model_picker_more_hint')) : '')
      .backgroundColor(this.triggerHovered && (!this.busy || this.opened) ? $r('app.color.desktop_surface_hover') : Color.Transparent)
      .enabled(!this.busy || this.opened).accessibilitySelected(this.opened)
      .onHover((hovered: boolean): void => { this.triggerHovered = hovered && (!this.busy || this.opened); })
      .onTouch((event: TouchEvent): void => {
        if (event.type === TouchType.Down) {
          this.suppressRelease = false;
          this.notePickerPointer(event.source, event.sourceTool);
        }
      })
      .parallelGesture(LongPressGesture({ duration: 420 }).allowedTypes([SourceTool.Finger, SourceTool.Pen])
        .onAction((): void => { this.openAlternateRoot(false, true); }))
      .onMouse((event: MouseEvent): void => {
        if (event.action === MouseAction.Press) { this.notePickerPointer(event.source, event.sourceTool); }
        if (event.button !== MouseButton.Right || !this.hasAlternateRoot()) { return; }
        if (event.action === MouseAction.Press) { event.stopPropagation(); }
        if (event.action === MouseAction.Release) {
          event.stopPropagation();
          this.openAlternateRoot(false);
        }
      })
      .onClick((): void => { this.clickTrigger(); })
      .onKeyEvent((event: KeyEvent): boolean => this.triggerKey(event))
      .bindPopup(this.opened, { builder: this.Popup(), placement: this.placement, focusable: true, mask: false,
        enableArrow: false, radius: DESKTOP_RADIUS_LG,
        systemMaterial: desktopMenuOptions(this.placement).systemMaterial,
        onWillDismiss: this.dismissPopup(this.popupSerial),
        onStateChange: this.popupState(this.popupSerial) }).hoverEffect(HoverEffect.None)
  }

  /** ModelSelect.module.css:144-154 `.error`：gap6 / margin-bottom 3 / pad 6 7 / r12 / interactive-bg-hover-danger 底 / 11-16。 */
  @Builder
  private TeamProblemRow() {
    Row({ space: 6 }) {
      Text(this.teamProblem).fontSize(Fs.MICRO).lineHeight(MODEL_PICKER_META_LINE).layoutWeight(1).fontColor($r('app.color.desktop_state_error_primary')) // token-exempt: ModelSelect.module.css:153 .error line-height 16px
    }.width('100%').alignItems(VerticalAlign.Top).padding({ left: 7, right: 7, top: 6, bottom: 6 })
      .borderRadius(Radius.M).margin({ bottom: 3 }).backgroundColor($r('app.color.desktop_surface_hover_danger'))
  }
}
