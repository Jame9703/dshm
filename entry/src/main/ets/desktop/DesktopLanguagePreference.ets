import { Fs } from 'appstate';
import type { SettingItem } from 'appstate';
import { desktopMenuOptions } from './DesktopMenuOptions';
import {
  DESKTOP_LANGUAGE_OPTIONS,
  desktopLanguageLabel, desktopLanguageResolved, desktopLanguageTitle
} from './DesktopLanguagePreferenceModel';
import type { DesktopLanguageOption } from './DesktopLanguagePreferenceModel';

export { hasDesktopLanguagePreference, isDesktopLanguagePreference } from './DesktopLanguagePreferenceModel';

/**
 * 通用页的「语言」行：一次点击打开原生沉浸菜单，只列随包八语的母语名。
 *
 * 标题按解析到的 Host 语言取 stock `language.title`；当前值显示解析结果，
 * 菜单里对应的那一项打勾。因此**没有显式 preference 时**（`system` / 空），
 * 行上显示的是系统语言顺序推出的语言，点击它仍会写入显式 id —— 这是有意为之：
 * 用户既然点了具体语言，就不该继续停在"跟随系统"。
 */
@Component
export struct DesktopLanguagePreference {
  @Prop item: SettingItem;
  onPickChoice: (key: string, current: string, selection: string) => void = () => {
  };
  onResetSetting: (key: string) => void = () => {
  };

  private preference(): string {
    return this.item.textValue;
  }

  private locale(): string {
    return desktopLanguageResolved(this.preference());
  }

  private title(): string {
    return desktopLanguageTitle(this.locale());
  }

  private valueLabel(): string {
    return desktopLanguageLabel(this.locale());
  }

  private writable(): boolean {
    return this.item.hostWritable && !this.item.readOnly;
  }

  @Builder
  private LanguageMenu() {
    Menu() {
      ForEach(DESKTOP_LANGUAGE_OPTIONS, (option: DesktopLanguageOption): void => {
        MenuItem({ content: option.label })
          .key('desktopLanguagePreference-' + option.id)
          .selectIcon(true)
          .selected(this.locale() === option.id)
          .onChange((): void => {
            // 同一语言也提交：写入是"把推断值固化为显式 id"，不是切换。
            if (this.writable()) { this.onPickChoice(this.item.key, this.locale(), option.id); }
          })
      }, (option: DesktopLanguageOption): string => option.id)
    }
  }

  build() {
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
  }
}
