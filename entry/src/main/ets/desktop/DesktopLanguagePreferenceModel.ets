/**
 * 桌面设置 · 通用「语言」行的模型（对齐随包 WebUI `LanguageRow`）。
 *
 * ## 为什么需要单独一行
 *
 * 宿主把 `locale.preference` 投影成「带 pattern 的可选 String」，没有 enum ⇒
 * `projectSettingsNamespace` 判成 `SettingKind.TEXT`，通用页只能落一个原始 id 的
 * 自由文本编辑器。官方 WebUI 给的是母语名列表 + 沉浸菜单，本文件把同一份目录
 * 固定下来，让端侧用原生 `bindMenu` 复现，而不是让用户手打 `zh` / `ja`。
 *
 * ## 边界
 *
 *  · 只认随包八语（与 `DesktopSessionMenu.ets` 的 `DESKTOP_SESSION_MENU_LOCALES`
 *    同一集合）。Web 运行时可以 `addLanguage` 扩展，原生侧没有对应接口，无法枚举；
 *    遇到这八个以外的存量值，显示按系统语言解析出的结果，写入仍走既有契约。
 *  · 不读设置：preference 由调用方从已投影的 `SettingItem.textValue` 传入。
 */

import { i18n } from '@kit.LocalizationKit';
import type { SettingItem } from 'appstate';
import { desktopSessionMenuExplicit, desktopSessionMenuLocale } from './DesktopSessionMenu';

export interface DesktopLanguageOption {
  id: string;
  label: string;
}

export const DESKTOP_LANGUAGE_PREFERENCE_KEY: string = 'locale.preference';

/**
 * 顺序与随包 WebUI 一致：`BUILT_IN_LOCALES` 先是 zh、en，随后 `apply()` 依次
 * `addLanguage` ja / es / fr / de / ru / pt。label 与 `BUILT_IN_LOCALE_METADATA`
 * 及各扩展的 `addLanguage({ label })` 逐字相同（母语名，不翻译）。
 */
export const DESKTOP_LANGUAGE_OPTIONS: DesktopLanguageOption[] = [
  { id: 'zh', label: '中文' },
  { id: 'en', label: 'English' },
  { id: 'ja', label: '日本語' },
  { id: 'es', label: 'Español' },
  { id: 'fr', label: 'Français' },
  { id: 'de', label: 'Deutsch' },
  { id: 'ru', label: 'Русский' },
  { id: 'pt', label: 'Português' }
];

/**
 * 标题取随包 `dsh-client-locale/src/locales/settings.ts` 的 8 条 `language.title`，
 * 按解析到的 Host 语言原样使用（不追加任何端侧措辞）。
 */
const DESKTOP_LANGUAGE_TITLES: Record<string, string> = {
  'zh': '语言',
  'en': 'Language',
  'ja': '言語',
  'es': 'Idioma',
  'fr': 'Langue',
  'de': 'Sprache',
  'ru': 'Язык',
  'pt': 'Idioma'
};

export function isDesktopLanguagePreference(key: string): boolean {
  return key === DESKTOP_LANGUAGE_PREFERENCE_KEY;
}

export function desktopLanguageItem(items: SettingItem[]): SettingItem | undefined {
  return items.find((item: SettingItem): boolean => item.key === DESKTOP_LANGUAGE_PREFERENCE_KEY);
}

/**
 * 只在宿主确实投影出 `locale.preference` 时返回 true。
 * 元数据缺失时保留原 generic 行（含原有写入契约），不凭空造可写行。
 */
export function hasDesktopLanguagePreference(items: SettingItem[]): boolean {
  return desktopLanguageItem(items) !== undefined;
}

/**
 * 解析界面语言：显式且随包认识的 preference 直接命中；`system` / 空 / 未知值
 * 走 `desktopSessionMenuLocale` 的系统语言顺序（先整 tag、再主语言子标签，末位 en）。
 */
export function desktopLanguageResolved(preference: string): string {
  const systemLanguages: string[] = desktopSessionMenuExplicit(preference) ? [] :
    i18n.System.getPreferredLanguageList().concat([i18n.System.getSystemLanguage()]);
  return desktopSessionMenuLocale(preference, systemLanguages);
}

export function desktopLanguageLabel(locale: string): string {
  const option: DesktopLanguageOption | undefined =
    DESKTOP_LANGUAGE_OPTIONS.find((candidate: DesktopLanguageOption): boolean => candidate.id === locale);
  return option === undefined ? 'English' : option.label;
}

export function desktopLanguageTitle(locale: string): string {
  const title: string | undefined = DESKTOP_LANGUAGE_TITLES[locale];
  return title === undefined ? 'Language' : title;
}
