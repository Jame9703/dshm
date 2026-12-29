import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { desktopWorkspaceSelectionHost } from './DesktopWorkspacePreference';
import type { DesktopNativePluginSection } from './DesktopNativePluginSurface';
import type { DesktopSurfaceManifest, DesktopSurfaceManifestEntry } from './DesktopSurfaceManifest';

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
export const PLUGIN_SECTIONS_RETIRED: string = 'retired|';
const PLUGIN_SECTION_EVIDENCE: string = 'dshPluginSectionEvidence';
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

/** 仅保存在内存中。旧 Preferences / 缓存行不含来源，不能证明卸载。 */
interface DesktopPluginSectionEvidence {
  host: string;
  epoch: number;
  rev: string;
  releaseKey: string;
  catalog: string;
  owners: string[];
  clients: string[];
}

function currentSectionEvidence(): DesktopPluginSectionEvidence | undefined {
  const evidence: DesktopPluginSectionEvidence | undefined = AppStorage.get<DesktopPluginSectionEvidence>(PLUGIN_SECTION_EVIDENCE);
  if (evidence === undefined || evidence.host !== AppStorage.get<string>(PLUGIN_SECTIONS_OWNER) ||
    evidence.epoch !== desktopPluginSectionsEpoch() || evidence.catalog !== AppStorage.get<string>(PLUGIN_SECTIONS_KEY)) {
    return undefined;
  }
  return evidence;
}

export function desktopPluginSectionEvidenceRev(): string {
  return currentSectionEvidence()?.rev ?? '';
}

/** 始终比较完整的模块名，绝不把 dyn/、作用域或 /client 等文本当作可剥离的前缀或后缀。 */
export function acceptDesktopPluginSectionSource(rows: DesktopNativePluginSection[], catalog: string,
  manifest: DesktopSurfaceManifest | undefined, full: boolean): boolean {
  const current: string = AppStorage.get<string>(PLUGIN_SECTIONS_KEY) ?? '';
  const previous: DesktopPluginSectionEvidence | undefined = currentSectionEvidence();
  const guarded: boolean = current.startsWith(PLUGIN_SECTIONS_RETIRED) || previous !== undefined;
  if (!full || manifest === undefined || !manifest.catalogComplete || !manifest.hasThirdPartyClient ||
    !rows.some((row: DesktopNativePluginSection): boolean => !!row.catalogRev)) {
    // 普通回报保持原有功能，但不能覆盖已经核准的归属或复活已撤销的目录。
    return !guarded;
  }
  const owners: string[] = [];
  for (const row of rows) {
    const moduleId: string = row.ownerModule ?? '';
    if (!validDesktopPluginSectionId(row.id) || row.catalogRev !== manifest.rev || !moduleId ||
      moduleId.length === 200 || moduleId.length > 512 ||
      !manifest.clientEntries.some((entry: DesktopSurfaceManifestEntry): boolean =>
        entry.thirdParty && entry.id === moduleId)) { return false; }
    if (!owners.includes(moduleId)) { owners.push(moduleId); }
  }
  if (owners.length === 0) { return false; }
  // 同一注册表的再次挂载可能只到了一部分，仍在图上的旧来源不能被当作已卸载。
  if (previous !== undefined && previous.releaseKey === manifest.releaseKey) {
    for (const id of previous.owners) {
      if (!owners.includes(id) && manifest.clientEntries.some((entry: DesktopSurfaceManifestEntry): boolean => entry.id === id)) {
        owners.push(id);
      }
    }
  }
  if (previous !== undefined && previous.catalog === catalog && previous.rev === manifest.rev &&
    previous.releaseKey === manifest.releaseKey && previous.owners.length === owners.length &&
    previous.owners.every((id: string): boolean => owners.includes(id))) { return true; }
  const evidence: DesktopPluginSectionEvidence = {
    host: AppStorage.get<string>(PLUGIN_SECTIONS_OWNER) ?? '', epoch: desktopPluginSectionsEpoch(),
    rev: manifest.rev, releaseKey: manifest.releaseKey, catalog: catalog, owners: owners,
    clients: manifest.clientEntries.filter((entry: DesktopSurfaceManifestEntry): boolean => entry.thirdParty)
      .map((entry: DesktopSurfaceManifestEntry): string => entry.id)
  };
  AppStorage.setOrCreate<DesktopPluginSectionEvidence>(PLUGIN_SECTION_EVIDENCE, evidence);
  return true;
}

/** 只认同一发行版纯移除的完整新图，且旧目录的每个来源都已消失。并发安装可能接管同名分区。 */
export function retiredDesktopPluginSections(manifest: DesktopSurfaceManifest, requestedRev: string): string {
  const previous: DesktopPluginSectionEvidence | undefined = currentSectionEvidence();
  if (!manifest.catalogComplete || !manifest.hasThirdPartyClient || previous === undefined ||
    previous.rev !== requestedRev || manifest.rev === previous.rev || manifest.releaseKey !== previous.releaseKey) {
    return '';
  }
  for (const entry of manifest.clientEntries) {
    if (previous.owners.includes(entry.id) || (entry.thirdParty && !previous.clients.includes(entry.id))) { return ''; }
  }
  const ids: string[] = previous.catalog.substring(PLUGIN_SECTIONS_VERSION.length).split('&')
    .map((pair: string): string => pair.substring(0, pair.indexOf('=') + 1));
  return PLUGIN_SECTIONS_RETIRED + PLUGIN_SECTIONS_VERSION + ids.join('&');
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
  if (!origin || (value.length > PLUGIN_SECTIONS_MAX && !value.startsWith(PLUGIN_SECTIONS_RETIRED))) { return; }
  try {
    const store = preferences.getPreferencesSync(context, { name: PLUGIN_SECTIONS_STORE });
    if (store.getSync(origin, '') === value) { return; }
    if (value.length > 0 && value !== PLUGIN_SECTIONS_EMPTY && !value.startsWith(PLUGIN_SECTIONS_RETIRED)) {
      store.putSync(origin, value);
    } else { store.deleteSync(origin); }
    store.flush().catch((): void => {});
  } catch (_) {}
}
