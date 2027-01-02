/**
 * 插件管理的呈现层契约（E01/E02）。
 *
 * 数据来源（上游 typert remote 契约，dsh-plugin-manager）：
 *   · `pluginManager/listBundles` → ManagedBundle[]（插件包：版本、启用、可移除、回滚/错误）
 *   · `pluginManager/listPlugins`  → Loader 条目[]（entryId / enabled / fiberPhase / diagnostic）
 *   · `pluginManager/installBundle | setBundleEnabled | setPluginEnabled | removeBundle`
 *       → ChangeResult（application: applied | restart-required | overridden | failed | cancelled）
 *
 * 本文件只做「上游回复 → 呈现契约」的投影与中文文案，不认识连接与 UI。
 * 投影对形状保持保守：顶层不是数组/对象时返回 undefined，由调用方如实说明形状未识别。
 */

import { getArray, getBoolean, getNumber, getString, isRecord } from 'connection';

/** 一个插件包（listBundles 的一行投影）。 */
export interface ManagedBundleRow {
  name: string;
  title: string;
  description: string;
  version: string;
  official: boolean;
  installed: boolean;
  enabled: boolean;
  removable: boolean;
  optional: boolean;
  availability: string;
  listedByDefault: boolean;
  update: string;
  /** 官方按需目录项的安装来源（installTarget.spec）；空串=无。 */
  installSpec: string;
  readOnlyReason: string;
  errorCode: string;
  errorDiagnostic: string;
  /** 该包补丁插入的 Loader 条目 id（用于核对「已启用但客户端未同步」）。 */
  rowIds: string[];
}

/** 一个 Loader 条目（listPlugins 的一行投影）。 */
export interface ManagedPluginRow {
  entryId: string;
  moduleName: string;
  title: string;
  enabled: boolean;
  phase: string;
  diagnostic: string;
}

/** 一次插件改动（installBundle / setBundleEnabled / setPluginEnabled / removeBundle）的投影。 */
export interface PluginChangeOutcome {
  received: boolean;
  application: string;
  restartReason: string;
  stage: string;
  target: string;
  enabled: boolean;
  errorCode: string;
  errorDiagnostic: string;
  incompatible: string;
  pendingBuilds: string[];
  approvedBuilds: string[];
  bundle: string;
  version: string;
  packageKind: string;
  exitCode: number;
  logPath: string;
  output: string;
}

export const PLUGIN_APPLICATION_APPLIED: string = 'applied';
export const PLUGIN_APPLICATION_RESTART: string = 'restart-required';
export const PLUGIN_APPLICATION_OVERRIDDEN: string = 'overridden';
export const PLUGIN_APPLICATION_FAILED: string = 'failed';
export const PLUGIN_APPLICATION_CANCELLED: string = 'cancelled';

/** 多语言字段（字符串或 {zh,en,…}）取中文优先的展示文本。 */
export function localizedField(value: Object | undefined): string {
  if (typeof value === 'string') {
    return value as string;
  }
  if (!isRecord(value)) {
    return '';
  }
  const order: string[] = ['zh', 'zh-CN', 'en'];
  for (let i = 0; i < order.length; i++) {
    const picked: string | undefined = getString(value, order[i]);
    if (picked !== undefined && picked.length > 0) {
      return picked;
    }
  }
  return '';
}

function stringListOf(source: Object | null | undefined, key: string): string[] {
  const raw: Object[] | undefined = getArray(source, key);
  const out: string[] = [];
  if (raw === undefined) {
    return out;
  }
  for (let i = 0; i < raw.length; i++) {
    if (typeof raw[i] === 'string') {
      const text: string = raw[i] as string;
      if (text.length > 0) {
        out.push(text);
      }
    }
  }
  return out;
}

function errorCodeOf(value: Object | null | undefined): string {
  const failure: Object | undefined = recordField(value, 'error');
  if (failure === undefined) {
    return '';
  }
  return getString(failure, 'code') ?? '';
}

function errorDiagnosticOf(value: Object | null | undefined): string {
  const failure: Object | undefined = recordField(value, 'error');
  if (failure === undefined) {
    return '';
  }
  return getString(failure, 'diagnostic') ?? '';
}

function recordField(source: Object | null | undefined, key: string): Object | undefined {
  if (source === undefined || source === null || !isRecord(source)) {
    return undefined;
  }
  const holder: Record<string, Object> = source as Record<string, Object>;
  const value: Object | undefined = holder[key];
  return isRecord(value) ? value : undefined;
}

/**
 * 投影 `pluginManager/listBundles` 的回复。
 * 顶层不是数组时返回 undefined（形状未识别，调用方如实记账而不是假装「没有插件」）。
 */
export function projectManagedBundles(value: Object | undefined): ManagedBundleRow[] | undefined {
  if (value === undefined || !Array.isArray(value)) {
    return undefined;
  }
  const raw: Object[] = value as Object[];
  const out: ManagedBundleRow[] = [];
  for (let i = 0; i < raw.length; i++) {
    const one: Object = raw[i];
    if (!isRecord(one)) {
      continue;
    }
    const name: string = getString(one, 'name') ?? '';
    if (name.length === 0) {
      continue;
    }
    const meta: Object | undefined = recordField(one, 'meta');
    const metaTitle: string = meta === undefined ? '' : localizedField(recordValue(meta, 'title'));
    const metaError: string = meta === undefined ? '' : (getString(meta, 'error') ?? '');
    const description: string = getString(one, 'description') ?? metaError;
    const rawRows: Object[] | undefined = getArray(one, 'rows');
    const rowIds: string[] = [];
    if (rawRows !== undefined) {
      for (let j = 0; j < rawRows.length; j++) {
        const row: Object = rawRows[j];
        const entryId: string = getString(row, 'entryId') ?? '';
        if (entryId.length > 0) {
          rowIds.push(entryId);
        }
      }
    }
    const target: Object | undefined = recordField(one, 'installTarget');
    const installSpec: string = target === undefined ? '' : (getString(target, 'spec') ?? '');
    out.push({
      name: name,
      title: metaTitle.length > 0 ? metaTitle : name,
      description: description,
      version: getString(one, 'version') ?? '',
      official: getBoolean(one, 'official') === true,
      installed: getBoolean(one, 'installed') === true,
      enabled: getBoolean(one, 'enabled') === true,
      removable: getBoolean(one, 'removable') === true,
      optional: getBoolean(one, 'optional') === true,
      availability: getString(one, 'availability') ?? '',
      listedByDefault: getBoolean(one, 'listedByDefault') !== false,
      update: getString(one, 'update') ?? '',
      installSpec: installSpec,
      readOnlyReason: getString(one, 'readOnlyReason') ?? '',
      errorCode: errorCodeOf(one),
      errorDiagnostic: errorDiagnosticOf(one),
      rowIds: rowIds
    });
  }
  return out;
}

function recordValue(source: Object, key: string): Object | undefined {
  const holder: Record<string, Object> = source as Record<string, Object>;
  return holder[key];
}

/** 投影 `pluginManager/listPlugins` 的回复（Loader 条目）。 */
export function projectManagedPlugins(value: Object | undefined): ManagedPluginRow[] | undefined {
  if (value === undefined || !Array.isArray(value)) {
    return undefined;
  }
  const raw: Object[] = value as Object[];
  const out: ManagedPluginRow[] = [];
  for (let i = 0; i < raw.length; i++) {
    const one: Object = raw[i];
    if (!isRecord(one)) {
      continue;
    }
    const entryId: string = getString(one, 'entryId') ?? '';
    if (entryId.length === 0) {
      continue;
    }
    const meta: Object | undefined = recordField(one, 'meta');
    const title: string = meta === undefined ? '' : localizedField(recordValue(meta, 'title'));
    out.push({
      entryId: entryId,
      moduleName: getString(one, 'moduleName') ?? '',
      title: title,
      enabled: getBoolean(one, 'enabled') === true,
      phase: getString(one, 'fiberPhase') ?? '',
      diagnostic: getString(one, 'diagnostic') ?? ''
    });
  }
  return out;
}

function incompatibleText(failure: Object | undefined): string {
  if (failure === undefined) {
    return '';
  }
  const raw: Object[] | undefined = getArray(failure, 'incompatible');
  if (raw === undefined || raw.length === 0) {
    return '';
  }
  const parts: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    const name: string = getString(raw[i], 'name') ?? '';
    const version: string = getString(raw[i], 'version') ?? '';
    const runtime: string = getString(raw[i], 'runtimeVersion') ?? '';
    if (name.length > 0) {
      parts.push(runtime.length > 0 ? `${name} ${version}（需要宿主 ${runtime}）` : `${name} ${version}`);
    }
  }
  return parts.join('；');
}

/** 投影一次插件改动的 ChangeResult。reply 为空时 received=false，其余字段保守置空。 */
export function projectPluginChange(value: Object | undefined): PluginChangeOutcome {
  const outcome: PluginChangeOutcome = {
    received: value !== undefined && isRecord(value),
    application: '',
    restartReason: '',
    stage: '',
    target: '',
    enabled: false,
    errorCode: '',
    errorDiagnostic: '',
    incompatible: '',
    pendingBuilds: [],
    approvedBuilds: [],
    bundle: '',
    version: '',
    packageKind: '',
    exitCode: 0,
    logPath: '',
    output: ''
  };
  if (!outcome.received || value === undefined) {
    return outcome;
  }
  outcome.application = getString(value, 'application') ?? '';
  outcome.restartReason = getString(value, 'restartReason') ?? '';
  outcome.stage = getString(value, 'stage') ?? '';
  outcome.target = getString(value, 'target') ?? '';
  outcome.enabled = getBoolean(value, 'enabled') === true;
  const failure: Object | undefined = recordField(value, 'error');
  outcome.errorCode = failure === undefined ? '' : (getString(failure, 'code') ?? '');
  outcome.errorDiagnostic = failure === undefined ? '' : (getString(failure, 'diagnostic') ?? '');
  outcome.incompatible = incompatibleText(failure);
  outcome.pendingBuilds = stringListOf(value, 'pendingBuilds');
  outcome.approvedBuilds = stringListOf(value, 'approvedBuilds');
  outcome.bundle = getString(value, 'bundle') ?? '';
  outcome.version = getString(value, 'version') ?? '';
  const packages: Object | undefined = recordField(value, 'packageResult');
  if (packages !== undefined) {
    outcome.packageKind = getString(packages, 'kind') ?? '';
    outcome.exitCode = getNumber(packages, 'exitCode') ?? 0;
    outcome.logPath = getString(packages, 'logPath') ?? '';
    outcome.output = getString(packages, 'output') ?? '';
  }
  return outcome;
}

/** 失败码 → 中文原因（未知码回落 diagnostic，再回落通用句）。 */
export function bundleErrorText(code: string, diagnostic: string): string {
  if (code === 'management-required') {
    return '当前宿主未启用插件管理，无法改动插件。';
  }
  if (code === 'unaddressable') {
    return '无法定位这个插件包，暂不能管理。';
  }
  if (code === 'unknown-plugin') {
    return '宿主找不到这个插件。';
  }
  if (code === 'invalid-spec') {
    return '安装来源格式无效，请检查包名或地址。';
  }
  if (code === 'already-installed') {
    return '该插件已安装。';
  }
  if (code === 'ambiguous-install') {
    return '该来源匹配到多个包，无法确定安装哪一个。';
  }
  if (code === 'not-bundle') {
    return '该包不是可启用的插件包。';
  }
  if (code === 'not-removable') {
    return '该插件不可移除。';
  }
  if (code === 'stop-profile') {
    return '插件正在使用，需要先停止或重启宿主。';
  }
  if (code === 'bundle-in-use') {
    return '插件正在使用中，无法完成操作。';
  }
  if (code === 'stale-approval') {
    return '构建脚本批准已过期，请重新发起安装。';
  }
  if (code === 'incompatible-version') {
    return '插件与当前宿主版本不兼容。';
  }
  if (code === 'unsupported-platform') {
    return '插件不支持当前平台。';
  }
  if (code === 'unexpected-package') {
    return '安装结果与预期不符，已回滚。';
  }
  if (code === 'operation-error') {
    return '操作失败，改动已回滚。';
  }
  if (diagnostic.length > 0) {
    return diagnostic;
  }
  return code.length > 0 ? `操作未完成（${code}）。` : '操作未完成。';
}

/** 需要重启的原因 → 中文说明。 */
export function restartReasonText(reason: string): string {
  if (reason === 'no-hmr') {
    return '宿主未开启热更新';
  }
  if (reason === 'package-moved') {
    return '插件包位置已变化';
  }
  if (reason === 'host-module') {
    return '宿主模块已变更';
  }
  if (reason === 'unmanaged-plugin') {
    return '存在非托管插件';
  }
  if (reason === 'module-comparison') {
    return '模块比对显示需要重启';
  }
  return '宿主要求重启';
}

/** 失败码是否意味着宿主已撤销本次改动（回滚）；拒绝类错误在动手前失败，不改动现有配置。 */
export function failureRolledBack(code: string): boolean {
  return code === 'operation-error' || code === 'unexpected-package' || code === 'cancelled';
}

/**
 * 改动结果 → 界面提示（区分：已生效 / 需重启 / 被覆盖 / 配置失败（未改动）/ 失败回滚 / 已取消）。
 * 返回空串表示已生效且无需提示。
 */
export function changeNoticeText(outcome: PluginChangeOutcome): string {
  if (!outcome.received) {
    return '宿主未返回明确结果；请稍后刷新插件列表核对实际状态。';
  }
  if (outcome.application === PLUGIN_APPLICATION_FAILED) {
    const reasonText: string = bundleErrorText(outcome.errorCode, outcome.errorDiagnostic);
    const detail: string = outcome.incompatible.length > 0 ? ` ${outcome.incompatible}。` : '';
    if (failureRolledBack(outcome.errorCode)) {
      return `操作失败，改动已回滚：${reasonText}${detail}`;
    }
    return `操作失败，现有配置未改动：${reasonText}${detail}`;
  }
  if (outcome.application === PLUGIN_APPLICATION_CANCELLED) {
    return '操作已取消，插件文件与配置已回滚。';
  }
  if (outcome.application === PLUGIN_APPLICATION_RESTART) {
    return `改动已保存，重启宿主后生效（${restartReasonText(outcome.restartReason)}）。`;
  }
  if (outcome.application === PLUGIN_APPLICATION_OVERRIDDEN) {
    return '改动已保存但被其他配置层覆盖，当前不会生效。';
  }
  if (outcome.application === PLUGIN_APPLICATION_APPLIED) {
    return '';
  }
  return '宿主未给出可识别的生效状态；请刷新插件列表核对。';
}

/** 构建脚本待批准提示。 */
export function pendingBuildsText(pending: string[]): string {
  if (pending.length === 0) {
    return '';
  }
  return `需要先批准以下依赖的构建脚本才能继续安装：${pending.join('、')}`;
}

/**
 * 「服务器已启用但客户端未同步」：bundle 已启用，但其补丁插入的 Loader 条目
 * 尚未全部出现在本端清单，或未全部启用/进入 active。
 * 只核对 bundle 自己声明的 rowIds，避免把其他包的条目误判为本包状态。
 */
export function bundleSyncPending(bundle: ManagedBundleRow, plugins: ManagedPluginRow[]): boolean {
  if (!bundle.enabled || bundle.rowIds.length === 0) {
    return false;
  }
  for (let i = 0; i < bundle.rowIds.length; i++) {
    const entryId: string = bundle.rowIds[i];
    let matched: ManagedPluginRow | undefined = undefined;
    for (let j = 0; j < plugins.length; j++) {
      if (plugins[j].entryId === entryId) {
        matched = plugins[j];
        break;
      }
    }
    if (matched === undefined) {
      return true;
    }
    if (!matched.enabled) {
      return true;
    }
    if (matched.phase !== 'active') {
      return true;
    }
  }
  return false;
}

/** 界面要展示的插件包：非默认列出但已安装/启用/可更新的也保留，用户安装的排在前面。 */
export function visibleBundles(bundles: ManagedBundleRow[]): ManagedBundleRow[] {
  const picked: ManagedBundleRow[] = [];
  for (let i = 0; i < bundles.length; i++) {
    const row: ManagedBundleRow = bundles[i];
    if (row.listedByDefault || row.installed || row.enabled || row.update.length > 0 || row.removable ||
      row.optional || row.installSpec.length > 0) {
      picked.push(row);
    }
  }
  const ordered: ManagedBundleRow[] = [];
  for (let i = 0; i < picked.length; i++) {
    if (!picked[i].official && picked[i].installed) {
      ordered.push(picked[i]);
    }
  }
  for (let i = 0; i < picked.length; i++) {
    const row: ManagedBundleRow = picked[i];
    if (row.official === false && row.installed) {
      continue;
    }
    ordered.push(row);
  }
  return ordered;
}

/** 安装来源的基础校验（仅本地预检；真实合法性以宿主 inspect/install 为准）。 */
export function installSpecLooksValid(spec: string): boolean {
  const trimmed: string = spec.trim();
  if (trimmed.length === 0) {
    return false;
  }
  if (trimmed.length > 512) {
    return false;
  }
  for (let i = 0; i < trimmed.length; i++) {
    const code: number = trimmed.charCodeAt(i);
    if (code < 32 || code === 127) {
      return false;
    }
  }
  return true;
}
