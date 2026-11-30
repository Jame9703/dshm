import { Fs } from 'appstate';
import type { SettingItem } from 'appstate';
import { desktopMenuOptions } from './DesktopMenuOptions';
import {
  DESKTOP_LANGUAGE_OPTIONS,
  desktopLanguageLabel, desktopLanguageResolved, desktopLanguageTitle
} from './DesktopLanguagePreferenceModel';
import type { DesktopLanguageOption } from './DesktopLanguagePreferenceModel';
import type { DesktopLocaleCatalog } from './DesktopLocaleCatalog';
import { DesktopLocaleProvider } from './DesktopLocaleProvider';

export { hasDesktopLanguagePreference, isDesktopLanguagePreference } from './DesktopLanguagePreferenceModel';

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

  private onLocaleSourceUrlChanged(): void {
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

  @Builder
  private LanguageMenu() {
    Menu() {
      ForEach(this.menuOptions(), (option: DesktopLanguageOption): void => {
        MenuItem({ content: option.label })
          .key('desktopLanguagePreference-' + option.id)
          .selectIcon(true)
          .selected(this.locale() === option.id)
          .onChange((): void => {
            /*
             * 菜单可能一直开着而目录/active 已经变化（另一个窗口改了语言、或运行时
             * addLanguage/removeLanguage）：提交前按**当前**目录再核对一次，失效项不写。
             * 同值与修订冲突仍交给原 `onPickChoice`，不在这里另造判定。
             */
            if (this.writable() && this.isLiveOption(option.id)) {
              this.onPickChoice(this.item.key, this.locale(), option.id);
            }
          })
        // id 是稳定身份，label / 选中态参与 key ⇒ 菜单持续打开时也能刷新勾选与文案，
        // 同时不摧毁整个菜单，键盘焦点仍在原来的项上。
      }, (option: DesktopLanguageOption): string =>
        option.id + '|' + option.label + '|' + (this.locale() === option.id ? '1' : '0'))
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
        Button({ type: ButtonType.Normal, buttonStyle: ButtonStyleMode.NORMAL }) {
          Row({ space: 12 }) {
            Text(this.valueLabel()).fontSize(14).fontColor($r('sys.color.font_primary'))
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
            Image($r('app.media.dsh_queue_chevron_down_outline')).width(12).height(12)
              .supportSvg2(true).accessibilityLevel('no')
          }
        }.key('desktopLanguagePreference').height(36).padding({ left: 14, right: 14 }).borderRadius(8)
          .constraintSize({ maxWidth: '48%' })
          .accessibilityText(this.title()).accessibilityDescription(this.valueLabel())
          .enabled(this.writable())
          .bindMenu(this.LanguageMenu, desktopMenuOptions(Placement.BottomRight))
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
