/**
 * 手机工作区搜索选项的纯逻辑与本地持久化（无 UI）。
 * 按 scope（主机工作区组合标识）隔离存储，键为定长摘要而非真实路径；不保存搜索词。
 * 读取逐字段修复异常值，默认值恢复时清理当前 scope 的记录。
 */
import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { defaultWorkspaceExclusions, normalizeWorkspaceExclusion } from 'appstate';
import { getArray, getBoolean, getString, parseJson } from 'connection';

export interface SearchRule {
  path: string;
  enabled: boolean;
}

export interface SearchOptions {
  rules: SearchRule[];
  showHidden: boolean;
  respectGitignore: boolean;
}

const STORE_NAME: string = 'dshm_mobile_search_options_v1';
export const MAX_RULES: number = 128;
export const MAX_RULE_PATH: number = 1024;
const MAX_JSON: number = 32 * 1024;
const HEX: string = '0123456789abcdef';

/** 与宿主的固定排除表一致，不能通过关闭用户规则重新纳入。 */
export function searchMetadataPath(path: string): boolean {
  return path.split('/').some((part: string): boolean =>
    ['.git', '.svn', '.hg', '.bzr', '.jj', '.sl'].includes(part));
}

export function defaultSearchOptions(): SearchOptions {
  const paths: string[] = defaultWorkspaceExclusions();
  const rules: SearchRule[] = [];
  for (let i: number = 0; i < paths.length; i++) {
    const rule: SearchRule = { path: paths[i], enabled: true };
    rules.push(rule);
  }
  return { rules: rules, showHidden: false, respectGitignore: true };
}

export function readSearchOptions(context: common.Context, scope: string): SearchOptions {
  if (typeof scope !== 'string' || scope.length === 0) { return defaultSearchOptions(); }
  try {
    const store: preferences.Preferences = preferences.getPreferencesSync(context, { name: STORE_NAME });
    const raw: preferences.ValueType = store.getSync(scopeKey(scope), '');
    if (typeof raw !== 'string') { return defaultSearchOptions(); }
    return decodeOptions(raw);
  } catch (_err) {
    return defaultSearchOptions();
  }
}

export async function writeSearchOptions(
  context: common.Context, scope: string, options: SearchOptions): Promise<boolean> {
  if (typeof scope !== 'string' || scope.length === 0) { return false; }
  if (options.rules.length > MAX_RULES) { return false; }
  const normalized: SearchOptions = {
    rules: parseRules(options.rules), showHidden: options.showHidden, respectGitignore: options.respectGitignore
  };
  if (normalized.rules.length !== options.rules.length) { return false; }
  try {
    const store: preferences.Preferences = preferences.getPreferencesSync(context, { name: STORE_NAME });
    const key: string = scopeKey(scope);
    if (isDefaultOptions(normalized)) {
      store.deleteSync(key);
    } else {
      const json: string = JSON.stringify(normalized);
      if (json.length > MAX_JSON) { return false; }
      store.putSync(key, json);
    }
    await store.flush();
    return true;
  } catch (_err) {
    return false;
  }
}

function scopeKey(scope: string): string {
  let first: number = 0x811c9dc5;
  let second: number = 5381;
  for (let i: number = 0; i < scope.length; i++) {
    const code: number = scope.charCodeAt(i);
    first = Math.imul(first ^ code, 0x01000193) >>> 0;
    second = (Math.imul(second, 33) + code) >>> 0;
  }
  return 's' + scope.length.toString(36) + '_' + hex8(first) + hex8(second);
}

function hex8(value: number): string {
  let out: string = '';
  let n: number = value >>> 0;
  for (let i: number = 0; i < 8; i++) {
    out = HEX.charAt(n & 15) + out;
    n = n >>> 4;
  }
  return out;
}

function decodeOptions(raw: string): SearchOptions {
  const defaults: SearchOptions = defaultSearchOptions();
  if (raw.length === 0 || raw.length > MAX_JSON) { return defaults; }
  const parsed: Object | undefined = parseJson(raw);
  if (parsed === undefined) { return defaults; }
  const storedRules: Object[] | undefined = getArray(parsed, 'rules');
  const storedHidden: boolean | undefined = getBoolean(parsed, 'showHidden');
  const storedGitignore: boolean | undefined = getBoolean(parsed, 'respectGitignore');
  const options: SearchOptions = {
    rules: storedRules === undefined ? defaults.rules : parseRules(storedRules),
    showHidden: storedHidden === undefined ? defaults.showHidden : storedHidden,
    respectGitignore: storedGitignore === undefined ? defaults.respectGitignore : storedGitignore
  };
  return options;
}

function parseRules(entries: Object[]): SearchRule[] {
  const rules: SearchRule[] = [];
  for (let i: number = 0; i < entries.length && rules.length < MAX_RULES; i++) {
    const pathValue: string | undefined = getString(entries[i], 'path');
    const enabledValue: boolean | undefined = getBoolean(entries[i], 'enabled');
    if (pathValue === undefined || enabledValue === undefined) { continue; }
    const normalized: string = normalizeWorkspaceExclusion(pathValue);
    if (normalized.length === 0 || normalized.length > MAX_RULE_PATH || hasRule(rules, normalized)) {
      continue;
    }
    const rule: SearchRule = { path: normalized, enabled: enabledValue };
    rules.push(rule);
  }
  return rules;
}

function hasRule(rules: SearchRule[], path: string): boolean {
  for (let i: number = 0; i < rules.length; i++) {
    if (rules[i].path === path) { return true; }
  }
  return false;
}

function isDefaultOptions(options: SearchOptions): boolean {
  const defaults: SearchOptions = defaultSearchOptions();
  if (options.showHidden !== defaults.showHidden || options.respectGitignore !== defaults.respectGitignore) {
    return false;
  }
  if (options.rules.length !== defaults.rules.length) { return false; }
  for (let i: number = 0; i < defaults.rules.length; i++) {
    if (options.rules[i].path !== defaults.rules[i].path || options.rules[i].enabled !== defaults.rules[i].enabled) {
      return false;
    }
  }
  return true;
}
