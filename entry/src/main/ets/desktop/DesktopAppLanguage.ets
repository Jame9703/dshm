/*
 * 原生壳的界面语言（与宿主 `locale.preference` 对齐）。
 *
 * 为什么需要它：原生文案大多走 `$r('app.string.*')`，而 $r 只按**应用/系统配置**解析，
 * 不认宿主里的 `locale.preference`。宿主的语言是 WebUI 的偏好，用户切了语言后原生仍按
 * 系统语言渲染，就出现「导航中文、外观英文」的回退。
 *
 * 做法：把解析后的语言 id 落到端侧 preferences，并在 EntryAbility 启动（页面构建前）
 * 与设置快照变化时调 `ApplicationContext.setLanguage`。资源只有 base/en_US 两套，
 * 其余语言回落到 base（中文）——这与当前包内资源面一致，不伪造翻译。
 */
import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { i18n } from '@kit.LocalizationKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { hilog } from '@kit.PerformanceAnalysisKit';

const STORE_NAME: string = 'dshm_desktop_app_language';
const LOCALE_KEY: string = 'appLocale';

export function readDesktopAppLanguage(context: common.Context): string {
  try {
    const store: preferences.Preferences = preferences.getPreferencesSync(context, { name: STORE_NAME });
    const value: preferences.ValueType = store.getSync(LOCALE_KEY, '');
    return typeof value === 'string' ? value : '';
  } catch (_) {
    return '';
  }
}

export function writeDesktopAppLanguage(context: common.Context, locale: string): void {
  if (locale.length === 0) {
    return;
  }
  try {
    const store: preferences.Preferences = preferences.getPreferencesSync(context, { name: STORE_NAME });
    store.putSync(LOCALE_KEY, locale);
    store.flush();
  } catch (_) {
    // 落盘失败只影响下次启动的早期语言，不阻塞本次设置。
  }
}

/** 把语言应用到应用资源层；调用方负责只在与上次不同的时候调。 */
export function applyDesktopAppLanguage(context: common.Context, locale: string): void {
  if (locale.length === 0) {
    return;
  }
  /*
   * 首选 `i18n.System.setAppPreferredLanguage`：它是系统级的"本应用语言"，会持久化，
   * 下次启动在第一帧之前就按该语言解析资源；`ApplicationContext.setLanguage` 作为
   * 兜底（两者都失败时保持系统语言，不抛给界面）。
   */
  try {
    i18n.System.setAppPreferredLanguage(locale);
    hilog.info(0x0000, 'DSHM-LANG', 'preferred=%{public}s now=%{public}s',
      locale, i18n.System.getAppPreferredLanguage());
    return;
  } catch (error) {
    const e: BusinessError = error as BusinessError;
    hilog.info(0x0000, 'DSHM-LANG', 'preferred failed %{public}s code=%{public}d', locale, e.code);
  }
  try {
    context.getApplicationContext().setLanguage(locale);
  } catch (_) {
    // 旧系统/受限环境：保持系统语言解析。
  }
}
