import { Fs } from 'appstate';
import { KeyCode } from '@kit.InputKit';
import type { SettingItem } from 'appstate';
import { StartupFrameCallback } from '../common/DesktopStartup';
import { desktopMenuOptions } from './DesktopMenuOptions';
import {
  DESKTOP_LANGUAGE_OPTIONS,
  desktopLanguageLabel, desktopLanguageResolved, desktopLanguageTitle
} from './DesktopLanguagePreferenceModel';
import type { DesktopLanguageOption } from './DesktopLanguagePreferenceModel';
import type { DesktopLocaleCatalog } from './DesktopLocaleCatalog';
import { DesktopLocaleProvider } from './DesktopLocaleProvider';

export { hasDesktopLanguagePreference, isDesktopLanguagePreference } from './DesktopLanguagePreferenceModel';

const LANGUAGE_BUTTON_ID: string = 'desktopLanguagePreference';
const LANGUAGE_ENTRY_ID: string = 'desktopLanguagePreferencePopupEntry';

interface DesktopLanguagePicker {
  id: number;
  generation: number;
  focusRequest: string;
  keyboardActive: boolean;
  returnFocus: boolean;
}

/**
 * 通用页的「语言」行：一次点击打开原生沉浸菜单。
 *
 * 两种目录来源，按优先级：
 *   1. 设置窗口在「通用」分区且已连上当前 Host 时，宿主传入 `localeSourceUrl`。
 *      这里以 1×1 叠放的方式挂一个 `DesktopLocaleProvider` 去拉**实时目录**；
 *      收到后标题 / 当前值 / 选项全部改用权威目录（支持 Web 运行时 `addLanguage`
 *      扩展出来的语言），删除当前语言时依实时 `active` 回退。
 *   2. 未收到实时目录（手机 / 设置其他分区 / URL 为空 / 仍在加载）时，回落到随包
 *      八语的母语名列表——这是既有行为，保持手机与其他分区的观感不变。
 *
 * 写入仍只走 `onPickChoice`：不新增任何写接口；同值提交、修订冲突与状态回执
 * 都由它原来的宿主路径处理。点击在当前目录里已经不存在（已失效）的项不写。
 */
@Component
export struct DesktopLanguagePreference {
  @Prop item: SettingItem;
  /**
   * 设置窗口当前 Host 的启动链接（已成功 configure/connect 且与最新地址一致）。
   * 空串 = 不拉 Web，沿用随包八语。
   */
  @Prop @Watch('onLocaleSourceUrlChanged') localeSourceUrl: string = '';
  onPickChoice: (key: string, current: string, selection: string) => void = () => {
  };
  onResetSetting: (key: string) => void = () => {
  };

  /** 实时目录（`undefined` = 还没收到，用随包八语兜底） */
  @State private catalog?: DesktopLocaleCatalog = undefined;
  /**
   * 目录世代：URL 一变就递增，并清空旧目录。
   * Provider 用 keyed mount 重建、回调再核对世代，避免上一个 Host 的迟到目录串进来。
   */
  @State private generation: number = 0;
  @State private pickerOpen: boolean = false;
  @State private itemsFocusable: boolean = false;
  private picker?: DesktopLanguagePicker;
  private pickerId: number = 0;

  aboutToDisappear(): void {
    this.cancelPicker();
  }

  private onLocaleSourceUrlChanged(): void {
    this.cancelPicker();
    this.generation++;
    this.catalog = undefined;
  }

  private acceptCatalog(catalog: DesktopLocaleCatalog | undefined, reported: number): void {
    if (reported !== this.generation || this.localeSourceUrl.length === 0) { return; }
    this.catalog = catalog;
  }

  /** 菜单选项：收到实时目录就用它，否则回落到随包八语 */
  private menuOptions(): DesktopLanguageOption[] {
    const catalog = this.catalog;
    if (catalog === undefined) { return DESKTOP_LANGUAGE_OPTIONS; }
    const rows: DesktopLanguageOption[] = [];
    for (const option of catalog.options) {
      const row: DesktopLanguageOption = { id: option.id, label: option.label };
      rows.push(row);
    }
    return rows;
  }

  private locale(): string {
    return this.catalog?.active ?? desktopLanguageResolved(this.item.textValue);
  }

  private title(): string {
    const catalog = this.catalog;
    if (catalog !== undefined && catalog.title.length > 0) { return catalog.title; }
    return desktopLanguageTitle(this.locale());
  }

  private valueLabel(): string {
    const catalog = this.catalog;
    const active = this.locale();
    if (catalog !== undefined) {
      for (const option of catalog.options) {
        if (option.id === active) { return option.label; }
      }
    }
    return desktopLanguageLabel(active);
  }

  private writable(): boolean {
    return this.item.hostWritable && !this.item.readOnly;
  }

  /** 以**当前**目录核对：菜单打开期间目录变了，已失效的项就不许写 */
  private isLiveOption(id: string): boolean {
    for (const option of this.menuOptions()) {
      if (option.id === id) { return true; }
    }
    return false;
  }

  private togglePicker(returnFocus: boolean): boolean {
    const picker = this.picker;
    if (picker !== undefined) { return this.closePicker(picker, returnFocus); }
    if (!this.writable()) { return false; }
    const next: DesktopLanguagePicker = {
      id: ++this.pickerId, generation: this.generation, focusRequest: '',
      keyboardActive: false, returnFocus: false
    };
    this.picker = next;
    this.itemsFocusable = false;
    this.pickerOpen = true;
    return true;
  }

  private currentPicker(picker: DesktopLanguagePicker): boolean {
    return this.picker === picker && this.pickerOpen && picker.generation === this.generation && this.writable();
  }

  private closePicker(picker: DesktopLanguagePicker, returnFocus: boolean): boolean {
    if (!this.currentPicker(picker)) { return false; }
    picker.returnFocus = returnFocus;
    this.pickerOpen = false;
    return true;
  }

  private releaseKeyboard(picker: DesktopLanguagePicker, remainActive: boolean): void {
    if (!picker.keyboardActive) { return; }
    picker.keyboardActive = false;
    try { this.getUIContext().getFocusController().activate(remainActive, true); } catch (_) {}
  }

  private cancelPicker(): void {
    this.pickerId++;
    const picker = this.picker;
    this.picker = undefined;
    this.pickerOpen = false;
    this.itemsFocusable = false;
    if (picker !== undefined) { this.releaseKeyboard(picker, false); }
  }

  private finishPicker(picker: DesktopLanguagePicker): void {
    if (this.picker !== picker) { return; }
    const returnFocus = picker.returnFocus && picker.generation === this.generation && this.writable();
    this.picker = undefined;
    this.pickerOpen = false;
    this.itemsFocusable = false;
    this.releaseKeyboard(picker, returnFocus);
    if (returnFocus) { this.restoreButton(picker, 0); }
  }

  private requestFocus(id: string): boolean {
    try {
      this.getUIContext().getFocusController().requestFocus(id);
      return true;
    } catch (_) {
      return false;
    }
  }

  private restoreButton(picker: DesktopLanguagePicker, attempt: number): void {
    this.getUIContext().postFrameCallback(new StartupFrameCallback((): void => {
      if (picker.id !== this.pickerId || this.picker !== undefined ||
        picker.generation !== this.generation || !this.writable()) { return; }
      if (!this.requestFocus(LANGUAGE_BUTTON_ID) && attempt < 2) { this.restoreButton(picker, attempt + 1); }
    }));
  }

  private focusEntry(picker: DesktopLanguagePicker, attempt: number): void {
    this.getUIContext().postFrameCallback(new StartupFrameCallback((): void => {
      if (!this.currentPicker(picker) || this.itemsFocusable) { return; }
      if (!this.requestFocus(LANGUAGE_ENTRY_ID) && attempt < 2) {
        this.focusEntry(picker, attempt + 1);
        return;
      }
      try {
        this.getUIContext().getFocusController().activate(true, false);
        picker.keyboardActive = true;
      } catch (_) {}
    }));
  }

  private optionId(id: string): string {
    return LANGUAGE_BUTTON_ID + '-' + id;
  }

  private focusOption(picker: DesktopLanguagePicker, id: string, attempt: number): void {
    this.getUIContext().postFrameCallback(new StartupFrameCallback((): void => {
      if (!this.currentPicker(picker) || picker.focusRequest !== id || !this.isLiveOption(id)) { return; }
      if (!this.requestFocus(this.optionId(id)) && attempt < 2) { this.focusOption(picker, id, attempt + 1); }
    }));
  }

  private chooseOption(picker: DesktopLanguagePicker, id: string): boolean {
    // Live updates can remove an option between a focus event and selection.
    if (!this.isLiveOption(id) || !this.closePicker(picker, true)) { return false; }
    this.onPickChoice(this.item.key, this.locale(), id);
    return true;
  }

  private plainKey(event: KeyEvent, allowShift: boolean = false): boolean {
    return event.type === KeyType.Down && event.metaKey !== 1 && event.getModifierKeyState?.(['Ctrl']) !== true &&
      event.getModifierKeyState?.(['Alt']) !== true && (allowShift || event.getModifierKeyState?.(['Shift']) !== true);
  }

  private buttonKey(event: KeyEvent): boolean {
    const picker = this.picker;
    if (picker !== undefined) { return this.pickerKey(event, picker, ''); }
    if (!this.plainKey(event) || (event.keyCode !== KeyCode.KEYCODE_ENTER &&
      event.keyCode !== KeyCode.KEYCODE_SPACE) || !this.togglePicker(true)) { return false; }
    event.stopPropagation();
    return true;
  }

  private pickerKey(event: KeyEvent, picker: DesktopLanguagePicker, id: string): boolean {
    const key = event.keyCode;
    const tab = key === KeyCode.KEYCODE_TAB;
    if (!this.plainKey(event, tab) || !this.currentPicker(picker)) { return false; }
    if (key === KeyCode.KEYCODE_ESCAPE || (tab && event.getModifierKeyState?.(['Shift']) === true)) {
      if (!this.closePicker(picker, true)) { return false; }
    } else if (key === KeyCode.KEYCODE_ENTER || key === KeyCode.KEYCODE_SPACE || (tab && id.length > 0)) {
      if (id.length === 0 ? !this.closePicker(picker, true) : !this.chooseOption(picker, id)) { return false; }
    } else {
      const options = this.menuOptions();
      const count = options.length;
      if (count === 0) { return false; }
      const index = options.findIndex((option: DesktopLanguageOption): boolean => option.id === id);
      let next = 0;
      if (key === KeyCode.KEYCODE_DPAD_DOWN) { next = (index + 1) % count; }
      else if (key === KeyCode.KEYCODE_DPAD_UP) { next = index < 0 ? count - 1 : (index + count - 1) % count; }
      else if (key === KeyCode.KEYCODE_MOVE_END) { next = count - 1; }
      else if (key !== KeyCode.KEYCODE_MOVE_HOME && !tab) { return false; }
      const nextId = options[next].id;
      picker.focusRequest = nextId;
      this.itemsFocusable = true;
      this.focusOption(picker, nextId, 0);
    }
    event.stopPropagation();
    return true;
  }

  private popupOptions(): CustomPopupOptions {
    const picker = this.picker;
    const options: CustomPopupOptions = {
      builder: (): void => { this.LanguageMenu(picker); },
      placement: Placement.BottomRight, targetSpace: 4, focusable: true, mask: false,
      enableArrow: false, autoCancel: true, systemMaterial: desktopMenuOptions(Placement.BottomRight).systemMaterial,
      onWillDismiss: (action: DismissPopupAction): void => {
        if (picker !== undefined && this.picker === picker) {
          if (action.reason === DismissReason.TOUCH_OUTSIDE) { picker.returnFocus = false; }
          else if (action.reason === DismissReason.PRESS_BACK && this.pickerOpen) { picker.returnFocus = true; }
        }
        action.dismiss();
      },
      onStateChange: (event: PopupStateChangeParam): void => {
        if (picker === undefined || this.picker !== picker) { return; }
        if (event.isVisible) { this.focusEntry(picker, 0); }
        else { this.finishPicker(picker); }
      }
    };
    return options;
  }

  @Builder
  private LanguageMenu(picker: DesktopLanguagePicker | undefined) {
    Stack({ alignContent: Alignment.TopStart }) {
      if (picker !== undefined) {
        // The open list has no focused option until a navigation key reaches the popup.
        Text('').id(LANGUAGE_ENTRY_ID).width(1).height(1).position({ x: 0, y: 0 })
          .focusable(true).defaultFocus(true).hitTestBehavior(HitTestMode.None).accessibilityLevel('no')
          .onKeyPreIme((event: KeyEvent): boolean => this.pickerKey(event, picker, ''))
        Menu() {
          ForEach(this.menuOptions(), (option: DesktopLanguageOption): void => {
            MenuItem({ content: option.label }).key(this.optionId(option.id)).id(this.optionId(option.id))
              .focusable(this.itemsFocusable).selectIcon(true).selected(this.locale() === option.id)
              .onKeyPreIme((event: KeyEvent): boolean => this.pickerKey(event, picker, option.id))
              .onChange((): void => { this.chooseOption(picker, option.id); })
          }, (option: DesktopLanguageOption): string =>
            option.id + '|' + option.label + '|' + (this.locale() === option.id ? '1' : '0'))
        }.id('desktopLanguagePreferenceMenu')
      }
    }
  }

  build() {
    Stack({ alignContent: Alignment.TopStart }) {
      Row({ space: 12 }) {
        Column({ space: 4 }) {
          Text(this.title()).key('desktopLanguagePreferenceTitle').fontSize(14)
            .fontColor($r('sys.color.font_primary')).width('100%')
          if (!this.writable()) {
            Text($r('app.string.desktop_transcript_readonly')).fontSize(12)
              .fontColor($r('sys.color.font_tertiary')).width('100%')
          }
        }.layoutWeight(1)
        if (this.item.userSet && this.writable()) {
          Text($r('app.string.action_reset')).fontSize(Fs.CAPTION).fontColor($r('sys.color.brand'))
            .onClick((): void => {
              this.onResetSetting(this.item.key);
            })
        }
        Stack({ alignContent: Alignment.End }) {
          Button(this.valueLabel(), { type: ButtonType.Normal, buttonStyle: ButtonStyleMode.NORMAL })
            .key(LANGUAGE_BUTTON_ID).id(LANGUAGE_BUTTON_ID).height(36).padding({ left: 14, right: 38 }).borderRadius(8)
            .fontSize(14).fontWeight(FontWeight.Normal).fontColor($r('sys.color.font_primary'))
            .labelStyle({ overflow: TextOverflow.Ellipsis, maxLines: 1 })
            .accessibilityText(this.title()).accessibilityDescription(this.valueLabel())
            .enabled(this.writable()).focusable(true).tabIndex(0)
            .onClick((): void => { this.togglePicker(false); })
            .onKeyPreIme((event: KeyEvent): boolean => this.buttonKey(event))
            .bindPopup(this.pickerOpen, this.popupOptions())
          Image($r('app.media.dsh_queue_chevron_down_outline')).width(12).height(12)
            .margin({ right: 14 }).supportSvg2(true).focusable(false).hitTestBehavior(HitTestMode.None)
            .accessibilityLevel('no')
        }.constraintSize({ maxWidth: '48%' })
      }.width('100%').padding({ top: 16, bottom: 16 })
        .borderWidth({ bottom: 0.5 }).borderColor($r('sys.color.comp_divider'))
      /*
       * 实时目录的拉取器：1×1 叠在行上，不占版面。
       * URL 为空（手机 / 其他分区 / 隐藏）时不渲染 ⇒ 本窗口设置模块卸载或隐藏时**不拉 Web**。
       * ForEach 以世代为 key ⇒ URL 变化时重建 Provider，避免旧 Host 的目录滞留。
       */
      if (this.localeSourceUrl.length > 0) {
        ForEach([this.generation], (generation: number): void => {
          Column() {
            DesktopLocaleProvider({
              launchUrl: this.localeSourceUrl,
              launchGeneration: generation,
              onCatalog: (catalog: DesktopLocaleCatalog | undefined, reported: number): void => {
                this.acceptCatalog(catalog, reported);
              }
            })
          }.width(1).height(1).accessibilityLevel('no')
        }, (generation: number): string => generation.toString())
      }
    }.width('100%')
  }
}
