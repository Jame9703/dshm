import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { desktopWorkspaceSelectionHost } from './DesktopWorkspacePreference';
import type { DesktopNativePluginSection } from './DesktopNativePluginSurface';

/**
 * 第三方原版设置分区目录的镜像与持久化。
 *
 * 【为什么要有这一层】原生设置导航要列出插件贡献的 `settings.section`，但宿主没有分区
 * 清单（`settings/describe` 只有配置命名空间），清单只有插件面（`mode=settings`）能读到。
 * 所以：插件面报一次 → 宿主记在这里 → 下次打开设置（含冷启）导航就有条目，不必每次都
 * 先把原版设置面打开一遍。
 *
 * 键按 host origin 分开：不同宿主装的插件不同，不能把 A 宿主的「费用」带到 B 宿主里。
 * 值用 `encodeURIComponent(id)=encodeURIComponent(label)` 以 `&` 连接的单行串：Preferences
 * 把值当纯文本落盘，换行 / 控制字符会把存储写坏（真机上出现过 `.broken` 文件），
 * 所以这里只写 ASCII，解析时再解码。
 */
const PLUGIN_SECTIONS_STORE: string = 'dshm_desktop_plugin_nav_sections';
const PLUGIN_SECTIONS_MAX: number = 8192;

/**
 * 值的版本前缀。
 *
 * 目录只是缓存：换了读法 / 加了"首次运行自举"之后，旧值格式要能一次性作废，
 * 否则老设备会拿旧串去解析。带前缀的值才算有效，缺前缀按"没有目录"处理。
 */
const PLUGIN_SECTIONS_VERSION: string = 'v2|';
/** 值前缀：设置壳解析前要先摘掉它。 */
export const PLUGIN_SECTIONS_VERSION_PREFIX: string = 'v2|';

/** AppStorage 键：设置壳按它镜像导航；宿主按同一键读写与持久化。 */
export const PLUGIN_SECTIONS_KEY: string = 'dshPluginSettingsSections';

/**
 * 第三方分区在设置导航里的 id 前缀：`plugin-section:<原版分区 id>`。
 *
 * 设置壳画导航、宿主解析「上次停在哪个分区」都用这一个口径，别在两处各写一份字面量。
 */
export const PLUGIN_SECTION_ID_PREFIX: string = 'plugin-section:';

/** 原版 requestedSettingsSection 会 trim 并截到 120；不要把较长的 id 误投到它的前缀。 */
const PLUGIN_SECTION_RESERVED: string[] = [
  'general', 'models', 'agent-presets', 'plugins', 'account', 'remote-connection', 'dshm-cloud-sync',
  'dshm-user-extensions', 'dshm-dev-env', '@first'
];

export function validDesktopPluginSectionId(id: string): boolean {
  if (!id || id.length > 120 || id.trim() !== id ||
    /[\s\x00-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/.test(id.replace(/ /g, '')) ||
    id.startsWith(PLUGIN_SECTION_ID_PREFIX) || PLUGIN_SECTION_RESERVED.includes(id)) { return false; }
  try { encodeURIComponent(id); } catch (_) { return false; }
  return true;
}

/** 空清单标记仅对当前绑定有效，不从 Preferences 恢复。 */
export const PLUGIN_SECTIONS_EMPTY: string = 'manifest-zero';
export const PLUGIN_SECTIONS_OWNER: string = 'dshPluginSettingsSectionsOwner';
export const PLUGIN_SECTIONS_EPOCH: string = 'dshPluginSettingsSectionsEpoch';

export function desktopPluginSectionsEpoch(): number {
  return AppStorage.get<number>(PLUGIN_SECTIONS_EPOCH) ?? 0;
}

export function desktopPluginSectionsOwnedBy(launchUrl: string): boolean {
  const owner: string = desktopWorkspaceSelectionHost(launchUrl);
  return owner.length > 0 && AppStorage.get<string>(PLUGIN_SECTIONS_OWNER) === owner;
}

/** 校验当前宿主镜像的完整 id 字段；WebUI 还会在打开时实时查 settings.section。 */
export function registeredDesktopPluginSection(launchUrl: string, id: string): boolean {
  return desktopPluginSectionsOwnedBy(launchUrl) &&
    desktopPluginSectionInCatalog(AppStorage.get<string>(PLUGIN_SECTIONS_KEY) ?? '', id);
}

export function desktopPluginSectionInCatalog(catalog: string, id: string): boolean {
  if (!validDesktopPluginSectionId(id) || !catalog.startsWith(PLUGIN_SECTIONS_VERSION)) { return false; }
  const field: string = encodeURIComponent(id) + '=';
  return catalog.substring(PLUGIN_SECTIONS_VERSION.length).split('&').some((row: string): boolean => row.startsWith(field));
}

/** 从导航 id 里取出原版分区 id；不是第三方分区就返回空串。 */
export function desktopPluginSectionId(section: string): string {
  if (section.indexOf(PLUGIN_SECTION_ID_PREFIX) !== 0) { return ''; }
  return section.substring(PLUGIN_SECTION_ID_PREFIX.length);
}

/** 把目录编码成落盘 / 镜像用的单行串（带版本前缀；空目录返回空串）。 */
export function encodeDesktopPluginSections(rows: DesktopNativePluginSection[]): string {
  const pairs: string[] = [];
  for (let index = 0; index < rows.length; index++) {
    const row: DesktopNativePluginSection = rows[index];
    if (!validDesktopPluginSectionId(row.id)) { continue; }
    try {
      const pair: string = encodeURIComponent(row.id) + '=' + encodeURIComponent(row.label);
      pairs.push(row.before ? pair + '=' + encodeURIComponent(row.before) : pair);
    } catch (_) {
      // 标签含孤立代理项时，保持原 id 可用，设置导航会用 id 兜底。
      pairs.push(encodeURIComponent(row.id) + '=');
    }
  }
  if (pairs.length === 0) { return ''; }
  return PLUGIN_SECTIONS_VERSION + pairs.join('&');
}

/** 读回某个宿主上次记住的分区目录；没有 / 损坏 / 旧格式 / 超长都按空串处理。 */
export function readDesktopPluginSections(context: common.Context, origin: string): string {
  if (!origin) { return ''; }
  try {
    const text = preferences.getPreferencesSync(context, { name: PLUGIN_SECTIONS_STORE }).getSync(origin, '');
    if (typeof text !== 'string' || text.length === 0 || text.length > PLUGIN_SECTIONS_MAX) { return ''; }
    return text.indexOf(PLUGIN_SECTIONS_VERSION) === 0 ? text : '';
  } catch (_) { return ''; }
}

/** 记住某个宿主的分区目录；空串表示清掉（例如宿主换成了没有插件分区的那个）。 */
export function saveDesktopPluginSections(context: common.Context, origin: string, value: string): void {
  if (!origin || value.length > PLUGIN_SECTIONS_MAX) { return; }
  try {
    const store = preferences.getPreferencesSync(context, { name: PLUGIN_SECTIONS_STORE });
    if (store.getSync(origin, '') === value) { return; }
    if (value.length > 0 && value !== PLUGIN_SECTIONS_EMPTY) { store.putSync(origin, value); }
    else { store.deleteSync(origin); }
    store.flush().catch((): void => {});
  } catch (_) {}
}
