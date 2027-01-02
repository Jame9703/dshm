/**
 * 网页搜索与获取设置（C04，对齐 WebUI `WebSearchCard` / `web-search-card-controller.ts`）。
 *
 * 涉及三个互相独立的 Host 命名空间：
 * - `web`：`searchProvider` / `fetchProvider` 提供方选择（缺省/空 = 自动选择）；
 * - `web-deepseek-api`：DeepSeek Search / Fetch API 的 `count`（1..50，默认 10）、
 *   `searchBilling` / `fetchBilling`（auto / account / api-key），以及兼容端点覆盖
 *   `searchBaseURL` / `searchApiKeyEnv` / `fetchBaseURL` / `fetchApiKeyEnv`（空 = 继承提供方默认）；
 * - `web-search-deepseek`：旧版 Messages 搜索的 `apiKeyEnv` 密钥引用（默认 `DEEPSEEK_API_KEY`）、
 *   `baseURL` 兼容端点（空 = 继承默认）与 `maxUses`（>=1，默认 5）。
 *
 * 本文件是零运行时依赖的纯投影/校验/操作生成，只写本页负责的字段，不清空同命名空间里
 * 由其他入口维护的字段（如 `web-deepseek-api.searchRequestsPerSecond`、`sendOriginalQuestion`）。
 */
import type { SettingOp } from './Settings';

export const WEB_NS: string = 'web';
export const WEB_API_NS: string = 'web-deepseek-api';
export const WEB_SEARCH_NS: string = 'web-search-deepseek';

export const WEB_BILLINGS: string[] = ['auto', 'account', 'api-key'];
export const WEB_OFFICIAL_SEARCH_PROVIDERS: string[] = ['deepseek-search-api', 'deepseek-official'];
export const WEB_OFFICIAL_FETCH_PROVIDERS: string[] = ['http', 'deepseek-fetch-api'];

export const WEB_COUNT_MIN: number = 1;
export const WEB_COUNT_MAX: number = 50;
export const WEB_COUNT_DEFAULT: number = 10;
export const WEB_MAX_USES_MIN: number = 1;
export const WEB_MAX_USES_DEFAULT: number = 5;
export const WEB_DEFAULT_API_KEY_REF: string = 'DEEPSEEK_API_KEY';

/** 网页搜索与获取设置的生效视图（未配置的字段取 Host 默认值） */
export interface WebSettingsView {
  searchProvider: string;
  fetchProvider: string;
  count: number;
  searchBilling: string;
  fetchBilling: string;
  searchBaseURL: string;
  searchApiKeyEnv: string;
  fetchBaseURL: string;
  fetchApiKeyEnv: string;
  legacyApiKeyEnv: string;
  legacyBaseURL: string;
  maxUses: number;
}

/** 按命名空间分组的待提交操作（一次保存按命名空间逐个提交） */
export interface WebSettingsPlan {
  web: SettingOp[];
  api: SettingOp[];
  legacy: SettingOp[];
}

function recOf(source: Object | undefined, field: string): Object | undefined {
  if (source === undefined || source === null || typeof source !== 'object' || Array.isArray(source)) {
    return undefined;
  }
  return (source as Record<string, Object>)[field];
}

function strOf(source: Object | undefined, field: string): string {
  const value: Object | undefined = recOf(source, field);
  return typeof value === 'string' ? value : '';
}

function numOf(source: Object | undefined, field: string): number {
  const value: Object | undefined = recOf(source, field);
  return typeof value === 'number' && isFinite(value) ? value : NaN;
}

function billingOf(raw: string): string {
  return WEB_BILLINGS.indexOf(raw) >= 0 ? raw : 'auto';
}

/** 投影三个命名空间的当前值；缺省命名空间返回 Host 默认值。 */
export function projectWebSettings(web: Object | undefined, api: Object | undefined,
  legacy: Object | undefined): WebSettingsView {
  const countRaw: number = numOf(api, 'count');
  const maxUsesRaw: number = numOf(legacy, 'maxUses');
  const keyRef: string = strOf(legacy, 'apiKeyEnv');
  return {
    searchProvider: strOf(web, 'searchProvider'),
    fetchProvider: strOf(web, 'fetchProvider'),
    count: isFinite(countRaw) ? countRaw : WEB_COUNT_DEFAULT,
    searchBilling: billingOf(strOf(api, 'searchBilling')),
    fetchBilling: billingOf(strOf(api, 'fetchBilling')),
    searchBaseURL: strOf(api, 'searchBaseURL'),
    searchApiKeyEnv: strOf(api, 'searchApiKeyEnv'),
    fetchBaseURL: strOf(api, 'fetchBaseURL'),
    fetchApiKeyEnv: strOf(api, 'fetchApiKeyEnv'),
    legacyApiKeyEnv: keyRef.length > 0 ? keyRef : WEB_DEFAULT_API_KEY_REF,
    legacyBaseURL: strOf(legacy, 'baseURL'),
    maxUses: isFinite(maxUsesRaw) ? maxUsesRaw : WEB_MAX_USES_DEFAULT
  };
}

function hasWhitespace(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code: number = text.charCodeAt(i);
    if (code <= 32 || code === 0x3000) {
      return true;
    }
  }
  return false;
}

function validEndpoint(text: string): boolean {
  if (hasWhitespace(text)) {
    return false;
  }
  const lower: string = text.toLowerCase();
  if (!lower.startsWith('http://') && !lower.startsWith('https://')) {
    return false;
  }
  return text.length > (lower.startsWith('https://') ? 8 : 7);
}

/** 端点/引用类字段的规整检查：空值表示继承；返回值是问题文案，空串表示合法。 */
function checkToken(label: string, text: string): string {
  if (text.length > 0 && hasWhitespace(text)) {
    return `${label}不能包含空白字符。`;
  }
  return '';
}

function checkEndpoint(label: string, text: string): string {
  if (text.length === 0) {
    return '';
  }
  if (!validEndpoint(text)) {
    return `${label}需为空（继承默认）或以 http:// / https:// 开头的完整地址，且不含空白字符。`;
  }
  return '';
}

/** 校验草稿；返回空串表示合法，否则返回面向用户的提示。 */
export function webSettingsProblem(view: WebSettingsView): string {
  const providerProblem: string = checkToken('搜索提供方 ID', view.searchProvider);
  if (providerProblem.length > 0) {
    return providerProblem;
  }
  const fetchProblem: string = checkToken('获取提供方 ID', view.fetchProvider);
  if (fetchProblem.length > 0) {
    return fetchProblem;
  }
  if (!isFinite(view.count) || Math.floor(view.count) !== view.count
    || view.count < WEB_COUNT_MIN || view.count > WEB_COUNT_MAX) {
    return `搜索结果数量需为 ${WEB_COUNT_MIN}–${WEB_COUNT_MAX} 的整数。`;
  }
  if (WEB_BILLINGS.indexOf(view.searchBilling) < 0) {
    return '搜索 API 凭据方式只能是 auto、account 或 api-key。';
  }
  if (WEB_BILLINGS.indexOf(view.fetchBilling) < 0) {
    return '获取 API 凭据方式只能是 auto、account 或 api-key。';
  }
  const endpoints: string[] = [
    checkEndpoint('Search API 兼容端点', view.searchBaseURL),
    checkToken('Search API 密钥引用', view.searchApiKeyEnv),
    checkEndpoint('Fetch API 兼容端点', view.fetchBaseURL),
    checkToken('Fetch API 密钥引用', view.fetchApiKeyEnv),
    checkToken('旧版搜索密钥引用', view.legacyApiKeyEnv),
    checkEndpoint('旧版 Messages 端点', view.legacyBaseURL)
  ];
  for (let i = 0; i < endpoints.length; i++) {
    if (endpoints[i].length > 0) {
      return endpoints[i];
    }
  }
  if (!isFinite(view.maxUses) || Math.floor(view.maxUses) !== view.maxUses || view.maxUses < WEB_MAX_USES_MIN) {
    return `旧版 Messages 搜索的最大使用次数需为不小于 ${WEB_MAX_USES_MIN} 的整数。`;
  }
  return '';
}

function diffText(ops: SettingOp[], path: string, hostValue: string, draftValue: string): void {
  if (draftValue === hostValue) {
    return;
  }
  if (draftValue.length === 0) {
    ops.push({ op: 'unset', path: [path] });
  } else {
    ops.push({ op: 'set', path: [path], value: draftValue });
  }
}

/** 生成三个命名空间各自的变更操作；草稿非法时不产生任何操作。 */
export function webSettingsPlan(host: WebSettingsView, draft: WebSettingsView): WebSettingsPlan {
  const plan: WebSettingsPlan = { web: [], api: [], legacy: [] };
  if (webSettingsProblem(draft).length > 0) {
    return plan;
  }
  const webOps: SettingOp[] = plan.web;
  diffText(webOps, 'searchProvider', host.searchProvider, draft.searchProvider);
  diffText(webOps, 'fetchProvider', host.fetchProvider, draft.fetchProvider);

  const apiOps: SettingOp[] = plan.api;
  if (draft.count !== host.count) {
    apiOps.push({ op: 'set', path: ['count'], value: draft.count });
  }
  diffText(apiOps, 'searchBilling', host.searchBilling, draft.searchBilling);
  diffText(apiOps, 'fetchBilling', host.fetchBilling, draft.fetchBilling);
  diffText(apiOps, 'searchBaseURL', host.searchBaseURL, draft.searchBaseURL);
  diffText(apiOps, 'searchApiKeyEnv', host.searchApiKeyEnv, draft.searchApiKeyEnv);
  diffText(apiOps, 'fetchBaseURL', host.fetchBaseURL, draft.fetchBaseURL);
  diffText(apiOps, 'fetchApiKeyEnv', host.fetchApiKeyEnv, draft.fetchApiKeyEnv);

  const legacyOps: SettingOp[] = plan.legacy;
  diffText(legacyOps, 'apiKeyEnv', host.legacyApiKeyEnv, draft.legacyApiKeyEnv);
  diffText(legacyOps, 'baseURL', host.legacyBaseURL, draft.legacyBaseURL);
  if (draft.maxUses !== host.maxUses) {
    legacyOps.push({ op: 'set', path: ['maxUses'], value: draft.maxUses });
  }
  return plan;
}

export function webSettingsPlanCount(plan: WebSettingsPlan): number {
  return plan.web.length + plan.api.length + plan.legacy.length;
}

/** 首页入口摘要：当前搜索/获取提供方（空 = 自动选择）。 */
export function webSettingsSummary(view: WebSettingsView): string {
  const search: string = view.searchProvider.length > 0 ? view.searchProvider : '自动选择';
  const fetchProvider: string = view.fetchProvider.length > 0 ? view.fetchProvider : '自动选择';
  return `搜索 ${search} · 获取 ${fetchProvider}`;
}

export function webBillingLabel(billing: string): string {
  if (billing === 'account') {
    return '账号';
  }
  if (billing === 'api-key') {
    return 'API Key';
  }
  return '自动';
}

/** 深拷贝一份视图，避免界面草稿直接改到 Host 快照对象。 */
export function copyWebSettings(view: WebSettingsView): WebSettingsView {
  return {
    searchProvider: view.searchProvider,
    fetchProvider: view.fetchProvider,
    count: view.count,
    searchBilling: view.searchBilling,
    fetchBilling: view.fetchBilling,
    searchBaseURL: view.searchBaseURL,
    searchApiKeyEnv: view.searchApiKeyEnv,
    fetchBaseURL: view.fetchBaseURL,
    fetchApiKeyEnv: view.fetchApiKeyEnv,
    legacyApiKeyEnv: view.legacyApiKeyEnv,
    legacyBaseURL: view.legacyBaseURL,
    maxUses: view.maxUses
  };
}

/** 解析界面里的整数文本；空串或非法返回 NaN，交给校验提示。 */
export function parseWebInt(text: string): number {
  const trimmed: string = text.trim();
  if (trimmed.length === 0) {
    return NaN;
  }
  for (let i = 0; i < trimmed.length; i++) {
    const code: number = trimmed.charCodeAt(i);
    if (code < 48 || code > 57) {
      return NaN;
    }
  }
  return Number(trimmed);
}
