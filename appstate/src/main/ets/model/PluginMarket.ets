/**
 * 插件市场的呈现层契约（E03）。
 *
 * 数据来源（上游 typert remote 契约，dsh-plugin-market）：
 *   · `pluginMarket/listIndexes` → [{url, title?, description?, error?}]
 *   · `pluginMarket/setIndexes`  → void（urls: string[]）
 *   · `pluginMarket/search`      → {url,title,description?,metadata,fetchedAt,entries[],total,nextOffset}
 *   · `pluginMarket/readEntryDetail` → {status:'found',origin,markdown,document} | {status:'none'}
 *
 * 仅在宿主确实启用了市场扩展（端点可用）时才由界面展示；本文件不做任何“实验插件清单 = 市场”的替代。
 */

import { getArray, getBoolean, getNumber, getString, isRecord } from 'connection';
import { localizedField } from './PluginManager';

export interface MarketIndexRow {
  url: string;
  title: string;
  description: string;
  error: string;
}

export interface MarketEntryRow {
  name: string;
  title: string;
  description: string;
  /** 展示/默认安装版本（defaultVersion 对应项，否则第一个版本）。 */
  version: string;
  /** 该版本的安装来源（versions[].install.spec）。 */
  spec: string;
  registry: string;
  versions: number;
  compatible: boolean;
  installation: string;
  installedVersion: string;
  update: boolean;
  author: string;
}

export interface MarketSearchPage {
  url: string;
  title: string;
  entries: MarketEntryRow[];
  total: number;
  nextOffset: number;
  fetchedAt: number;
  /** 宿主是否以数组形状返回了 entries。 */
  known: boolean;
}

export interface MarketDetail {
  status: string;
  origin: string;
  markdown: string;
  document: string;
}

const MAX_MARKDOWN: number = 6000;

function recordField(source: Object | null | undefined, key: string): Object | undefined {
  if (source === undefined || source === null || !isRecord(source)) {
    return undefined;
  }
  const holder: Record<string, Object> = source as Record<string, Object>;
  const value: Object | undefined = holder[key];
  return isRecord(value) ? value : undefined;
}

/** 投影 `pluginMarket/listIndexes`：顶层非数组返回 undefined（形状未识别）。 */
export function projectMarketIndexes(value: Object | undefined): MarketIndexRow[] | undefined {
  if (value === undefined || !Array.isArray(value)) {
    return undefined;
  }
  const raw: Object[] = value as Object[];
  const out: MarketIndexRow[] = [];
  for (let i = 0; i < raw.length; i++) {
    const one: Object = raw[i];
    const url: string = getString(one, 'url') ?? '';
    if (url.length === 0) {
      continue;
    }
    out.push({
      url: url,
      title: localizedField(recordField(one, 'title')),
      description: localizedField(recordField(one, 'description')),
      error: getString(one, 'error') ?? ''
    });
  }
  return out;
}

function entryVersionObject(entry: Object): Object | undefined {
  const versions: Object[] | undefined = getArray(entry, 'versions');
  if (versions === undefined || versions.length === 0) {
    return undefined;
  }
  const wanted: string = getString(entry, 'defaultVersion') ?? '';
  if (wanted.length > 0) {
    for (let i = 0; i < versions.length; i++) {
      if (getString(versions[i], 'version') === wanted) {
        return versions[i];
      }
    }
  }
  return versions[0];
}

/** 投影 `pluginMarket/search` 的一页结果。 */
export function projectMarketSearch(value: Object | undefined): MarketSearchPage | undefined {
  if (value === undefined || !isRecord(value)) {
    return undefined;
  }
  const rawEntries: Object[] | undefined = getArray(value, 'entries');
  const page: MarketSearchPage = {
    url: getString(value, 'url') ?? '',
    title: localizedField(recordField(value, 'title')),
    entries: [],
    total: getNumber(value, 'total') ?? 0,
    nextOffset: getNumber(value, 'nextOffset') ?? -1,
    fetchedAt: getNumber(value, 'fetchedAt') ?? 0,
    known: rawEntries !== undefined
  };
  if (rawEntries === undefined) {
    return page;
  }
  for (let i = 0; i < rawEntries.length; i++) {
    const one: Object = rawEntries[i];
    if (!isRecord(one)) {
      continue;
    }
    const name: string = getString(one, 'name') ?? '';
    if (name.length === 0) {
      continue;
    }
    const versionObject: Object | undefined = entryVersionObject(one);
    const install: Object | undefined = versionObject === undefined ? undefined : recordField(versionObject, 'install');
    const compatibility: Object | undefined = versionObject === undefined ? undefined : recordField(versionObject, 'compatibility');
    const installation: Object | undefined = recordField(one, 'installation');
    const versions: Object[] | undefined = getArray(one, 'versions');
    const titleText: string = localizedField(recordField(one, 'title'));
    page.entries.push({
      name: name,
      title: titleText.length > 0 ? titleText : name,
      description: localizedField(recordField(one, 'description')),
      version: versionObject === undefined ? '' : (getString(versionObject, 'version') ?? ''),
      spec: install === undefined ? '' : (getString(install, 'spec') ?? ''),
      registry: install === undefined ? '' : (getString(install, 'registry') ?? ''),
      versions: versions === undefined ? 0 : versions.length,
      compatible: compatibility === undefined ? true : getBoolean(compatibility, 'compatible') !== false,
      installation: installation === undefined ? '' : (getString(installation, 'status') ?? ''),
      installedVersion: installation === undefined ? '' : (getString(installation, 'installedVersion') ?? ''),
      update: versionObject === undefined ? false : getBoolean(versionObject, 'update') === true,
      author: getString(one, 'author') ?? ''
    });
  }
  return page;
}

/** 投影 `pluginMarket/readEntryDetail`（found/none），markdown 限长保存避免撑爆快照。 */
export function projectMarketDetail(value: Object | undefined): MarketDetail {
  const detail: MarketDetail = { status: 'none', origin: '', markdown: '', document: '' };
  if (value === undefined || !isRecord(value)) {
    return detail;
  }
  detail.status = getString(value, 'status') ?? 'none';
  detail.origin = getString(value, 'origin') ?? '';
  detail.document = getString(value, 'document') ?? '';
  if (detail.status === 'found') {
    const markdown: string = getString(value, 'markdown') ?? '';
    detail.markdown = markdown.length > MAX_MARKDOWN ? markdown.substring(0, MAX_MARKDOWN) + '\n…（已截断）' : markdown;
  }
  return detail;
}

/** 市场条目的状态文案。 */
export function marketEntryStatus(entry: MarketEntryRow): string {
  if (!entry.compatible) {
    return '与当前宿主不兼容';
  }
  if (entry.installation === 'installed') {
    return entry.installedVersion.length > 0 ? `已安装 v${entry.installedVersion}` : '已安装';
  }
  if (entry.installation === 'update-available') {
    return entry.installedVersion.length > 0 ? `可更新（已装 v${entry.installedVersion}）` : '可更新';
  }
  if (entry.installation === 'different-version') {
    return entry.installedVersion.length > 0 ? `已安装其他版本 v${entry.installedVersion}` : '已安装其他版本';
  }
  if (entry.installation === 'provided') {
    return '由宿主提供';
  }
  return '未安装';
}

/** 该条目是否可由手机发起安装（有版本、兼容、不是宿主自带，且尚未安装）。 */
export function marketEntryInstallable(entry: MarketEntryRow): boolean {
  if (!entry.compatible || entry.version.length === 0) {
    return false;
  }
  return entry.installation === '' || entry.installation === 'not-installed' ||
    entry.installation === 'different-version' || entry.installation === 'update-available';
}

/** 索引来源名称：有标题用标题，否则取主机的 host 部分，解析不了就原样显示。 */
export function marketIndexLabel(index: MarketIndexRow): string {
  if (index.title.length > 0) {
    return index.title;
  }
  const scheme: string = '://';
  const at: number = index.url.indexOf(scheme);
  if (at < 0) {
    return index.url;
  }
  const rest: string = index.url.substring(at + scheme.length);
  const slash: number = rest.indexOf('/');
  const host: string = slash < 0 ? rest : rest.substring(0, slash);
  return host.length > 0 ? host : index.url;
}

/** 将多行 Markdown 压成适合首屏说明的短文本（去掉标题符号与代码围栏标记）。 */
export function marketExcerpt(markdown: string, limit: number): string {
  const lines: string[] = markdown.split('\n');
  const parts: string[] = [];
  let total: number = 0;
  for (let i = 0; i < lines.length; i++) {
    let line: string = lines[i].trim();
    if (line.length === 0 || line.indexOf('```') === 0) {
      continue;
    }
    while (line.length > 0 && line.charAt(0) === '#') {
      line = line.substring(1).trim();
    }
    if (line.length === 0) {
      continue;
    }
    if (total + line.length > limit) {
      parts.push(line.substring(0, Math.max(0, limit - total)) + '…');
      break;
    }
    parts.push(line);
    total += line.length + 1;
  }
  return parts.join('\n');
}

/** 索引来源 URL 的本地预检（http(s) 且非空；git/无效来源由宿主拒绝并给出原因）。 */
export function marketSourceLooksValid(url: string): boolean {
  const trimmed: string = url.trim();
  if (trimmed.length === 0 || trimmed.length > 1024) {
    return false;
  }
  return trimmed.indexOf('http://') === 0 || trimmed.indexOf('https://') === 0;
}
