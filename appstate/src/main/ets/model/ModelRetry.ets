/**
 * 手机模型提供方的重试策略投影与校验（纯逻辑，只依赖 connection 的 JSON 取值工具）。
 *
 * 数据来源只有 Host 的 `settings/describe`：按 WebUI 的 base / user / value
 * 三层读取 `retryPolicy`，只投影重试策略本身与展示名，不携带提供方的其余配置
 * 或任何密钥引用。写回前的校验以上游 `dsh-llm/src/retry-policy.ts` 的默认值、
 * 字段边界与跨字段约束为准；未知键/未知模式一律拒绝，避免覆盖不认识的结构。
 */

import {
  getArray,
  getField,
  getNumber,
  getRecord,
  getString,
  isRecord,
  isStringArray,
  toStringArray
} from 'connection';

/** 退避参数（字段均可省略，省略时继承 base 或上游默认值） */
export interface RetryBackoff {
  /** 初始延迟毫秒（> 0 且 <= 2147483647，默认 500） */
  initialDelayMs?: number;
  /** 最大延迟毫秒（> 0 且 <= 2147483647，默认 10000，且不小于初始延迟） */
  maxDelayMs?: number;
  /** 抖动比例（0..1，默认 0.1） */
  jitterRatio?: number;
}

/** 提供方重试策略（mode 仅 normal / always；省略字段继承 base） */
export interface RetryPolicy {
  mode?: string;
  maxRetries?: number;
  retryableCodes?: string[];
  backoff?: RetryBackoff;
}

/** 一个可编辑的重试策略目标（提供方直连或 pi-ai 路由） */
export interface RetryTarget {
  /** 设置命名空间（如 llm-deepseek / llm-pi-ai） */
  ns: string;
  /** 命名空间内的策略路径，末段固定为 retryPolicy；含点的路由 id 保持为单段 */
  path: string[];
  /** 提供方展示名（pi-ai 取 displayName，缺省回落路由 id） */
  label: string;
  /** 命名空间写操作的并发令牌；缺失或非法时为 -1 且不可写 */
  revision: number;
  /** Host 是否接受写（缺失或非法的 revision 也会强制为 false） */
  writable: boolean;
  /** 生效时机（live / restart） */
  applies: string;
  /** 组合基线层（继承值） */
  base: RetryPolicy;
  /** 仅当用户层显式覆盖 retryPolicy 时存在 */
  user?: RetryPolicy;
  /** 当前生效值（value 层） */
  current: RetryPolicy;
}

const MAX_TIMER_DELAY_MS: number = 2147483647;
const MAX_RETRIES_LIMIT: number = 9007199254740991;
const MODE_NORMAL: string = 'normal';
const MODE_ALWAYS: string = 'always';
const PIAI_SETTINGS_NS: string = 'llm-pi-ai';
const DEFAULT_INITIAL_DELAY_MS: number = 500;
const DEFAULT_MAX_DELAY_MS: number = 10000;
const DEFAULT_JITTER_RATIO: number = 0.1;

interface PolicyRead {
  present: boolean;
  ok: boolean;
  policy: RetryPolicy;
}

interface MapLayer {
  present: boolean;
  ok: boolean;
  map: Object | undefined;
}

// ── 静态取值辅助：只用 connection 的类型化读取，不做动态索引 ───────────────

function finiteNumber(value: Object | undefined): number | undefined {
  if (typeof value !== 'number') {
    return undefined;
  }
  if (!Number.isFinite(value)) {
    return undefined;
  }
  return value;
}

function hasKey(source: Object, key: string): boolean {
  return Object.keys(source).indexOf(key) >= 0;
}

function policySchemaKey(key: string): boolean {
  return key === 'mode' || key === 'maxRetries' || key === 'retryableCodes' || key === 'backoff';
}

// ── 策略投影：只保留已知字段，未知结构返回失败 ─────────────────────────────

function readBackoff(raw: Object | undefined): RetryBackoff | undefined {
  if (raw === undefined || !isRecord(raw)) {
    return undefined;
  }
  const out: RetryBackoff = {};
  const keys: string[] = Object.keys(raw);
  for (const key of keys) {
    const value: Object | undefined = getField(raw, key);
    if (key === 'initialDelayMs') {
      const initial: number | undefined = finiteNumber(value);
      if (initial === undefined) {
        return undefined;
      }
      out.initialDelayMs = initial;
    } else if (key === 'maxDelayMs') {
      const maxDelay: number | undefined = finiteNumber(value);
      if (maxDelay === undefined) {
        return undefined;
      }
      out.maxDelayMs = maxDelay;
    } else if (key === 'jitterRatio') {
      const jitter: number | undefined = finiteNumber(value);
      if (jitter === undefined) {
        return undefined;
      }
      out.jitterRatio = jitter;
    } else {
      return undefined;
    }
  }
  return out;
}

function readPolicy(raw: Object | undefined): PolicyRead {
  if (raw === undefined) {
    return { present: false, ok: true, policy: {} };
  }
  if (!isRecord(raw)) {
    return { present: true, ok: false, policy: {} };
  }
  const policy: RetryPolicy = {};
  const keys: string[] = Object.keys(raw);
  for (const key of keys) {
    const value: Object | undefined = getField(raw, key);
    if (key === 'mode') {
      const mode: string | undefined = getString(raw, key);
      if (mode !== MODE_NORMAL && mode !== MODE_ALWAYS) {
        return { present: true, ok: false, policy: {} };
      }
      policy.mode = mode;
    } else if (key === 'maxRetries') {
      const maxRetries: number | undefined = finiteNumber(value);
      if (maxRetries === undefined) {
        return { present: true, ok: false, policy: {} };
      }
      policy.maxRetries = maxRetries;
    } else if (key === 'retryableCodes') {
      const list: Object[] | undefined = getArray(raw, key);
      if (list === undefined || !isStringArray(list)) {
        return { present: true, ok: false, policy: {} };
      }
      policy.retryableCodes = toStringArray(list);
    } else if (key === 'backoff') {
      const backoff: RetryBackoff | undefined = readBackoff(value);
      if (backoff === undefined) {
        return { present: true, ok: false, policy: {} };
      }
      policy.backoff = backoff;
    } else {
      return { present: true, ok: false, policy: {} };
    }
  }
  return { present: true, ok: true, policy };
}

// ── schema 读取：只认带 mode 常量分支的 retryPolicy 联合 ───────────────────

function entryNode(refs: Object, entry: Object | undefined): Object | undefined {
  if (typeof entry === 'number') {
    if (!Number.isFinite(entry)) {
      return undefined;
    }
    const node: Object | undefined = getField(refs, `${entry}`);
    if (node === undefined || !isRecord(node)) {
      return undefined;
    }
    return node;
  }
  if (entry === undefined || !isRecord(entry)) {
    return undefined;
  }
  return entry;
}

function backoffSchemaOk(refs: Object, entry: Object | undefined): boolean {
  const node: Object | undefined = entryNode(refs, entry);
  if (node === undefined || getString(node, 'type') !== 'object') {
    return false;
  }
  const dict: Object | undefined = getRecord(node, 'dict');
  if (dict === undefined) {
    return false;
  }
  const keys: string[] = Object.keys(dict);
  for (const key of keys) {
    if (key !== 'initialDelayMs' && key !== 'maxDelayMs' && key !== 'jitterRatio') {
      return false;
    }
    const fieldNode: Object | undefined = entryNode(refs, getField(dict, key));
    if (fieldNode === undefined || getString(fieldNode, 'type') !== 'number') {
      return false;
    }
  }
  return true;
}

function isRetrySchema(refs: Object, entry: Object | undefined): boolean {
  const node: Object | undefined = entryNode(refs, entry);
  if (node === undefined || getString(node, 'type') !== 'union') {
    return false;
  }
  const list: Object[] | undefined = getArray(node, 'list');
  if (list === undefined || list.length === 0) {
    return false;
  }
  let modes: number = 0;
  for (const branchEntry of list) {
    const branch: Object | undefined = entryNode(refs, branchEntry);
    if (branch === undefined || getString(branch, 'type') !== 'object') {
      return false;
    }
    const dict: Object | undefined = getRecord(branch, 'dict');
    if (dict === undefined) {
      return false;
    }
    const keys: string[] = Object.keys(dict);
    for (const key of keys) {
      if (!policySchemaKey(key)) {
        return false;
      }
    }
    const modeNode: Object | undefined = entryNode(refs, getField(dict, 'mode'));
    if (modeNode === undefined || getString(modeNode, 'type') !== 'const') {
      return false;
    }
    const mode: string | undefined = getString(modeNode, 'value');
    if (mode !== MODE_NORMAL && mode !== MODE_ALWAYS) {
      return false;
    }
    if (hasKey(dict, 'backoff') && !backoffSchemaOk(refs, getField(dict, 'backoff'))) {
      return false;
    }
    modes++;
  }
  return modes > 0;
}

// ── 目标投影 ───────────────────────────────────────────────────────────────

function policyOfProfile(profile: Object | undefined): PolicyRead {
  if (profile === undefined) {
    return { present: false, ok: true, policy: {} };
  }
  if (!isRecord(profile)) {
    return { present: true, ok: false, policy: {} };
  }
  return readPolicy(getField(profile, 'retryPolicy'));
}

function targetOfLayer(layer: Object | undefined, direct: boolean, route: string): PolicyRead {
  if (direct) {
    return readPolicy(getField(layer, 'retryPolicy'));
  }
  const providers: Object | undefined = getRecord(layer, 'providers');
  if (providers === undefined) {
    return { present: false, ok: true, policy: {} };
  }
  return policyOfProfile(getField(providers, route));
}

function providersMap(layer: Object | undefined): MapLayer {
  const raw: Object | undefined = getField(layer, 'providers');
  if (raw === undefined) {
    return { present: false, ok: true, map: undefined };
  }
  if (!isRecord(raw)) {
    return { present: true, ok: false, map: undefined };
  }
  return { present: true, ok: true, map: raw };
}

function displayNameOf(profile: Object | undefined, fallback: string): string {
  const value: string | undefined = getString(profile, 'displayName');
  if (value !== undefined && value.trim().length > 0) {
    return value;
  }
  return fallback;
}

function layerProfile(map: Object | undefined, route: string): Object | undefined {
  if (map === undefined || !hasKey(map, route)) {
    return undefined;
  }
  return getField(map, route);
}

/**
 * 把 `settings/describe` 的 namespaces 投影成重试策略目标。
 *
 * 只接受 schema 明确声明 retryPolicy 的 `llm-*` 直连命名空间，以及
 * `llm-pi-ai` 中 value 层实际存在的路由（路由 id 即使含点也作为 path 的单段）。
 * 任一层出现未知键、未知模式或错误类型时跳过该目标，避免覆盖不认识的结构。
 * revision 缺失或非法时仍投影（只读），但 writable 强制为 false，禁止写回。
 * 输出不含提供方原始配置与密钥。
 */
export function projectRetryTargets(value: Object | undefined): RetryTarget[] {
  const out: RetryTarget[] = [];
  if (!isRecord(value)) {
    return out;
  }
  const namespaces: Object[] | undefined = getArray(value, 'namespaces');
  if (namespaces === undefined) {
    return out;
  }
  const writable: boolean = getField(value, 'writable') === true;
  for (const rawView of namespaces) {
    if (!isRecord(rawView)) {
      continue;
    }
    const nsRaw: string | undefined = getString(rawView, 'ns');
    const ns: string = nsRaw === undefined ? '' : nsRaw;
    if (ns.length === 0) {
      continue;
    }
    const schema: Object | undefined = getRecord(rawView, 'schema');
    if (schema === undefined) {
      continue;
    }
    const refs: Object | undefined = getRecord(schema, 'refs');
    const uidValue: number | undefined = getNumber(schema, 'uid');
    if (refs === undefined || uidValue === undefined || !Number.isFinite(uidValue)) {
      continue;
    }
    const uid: number = uidValue;
    const rootNode: Object | undefined = getField(refs, `${uid}`);
    if (rootNode === undefined || !isRecord(rootNode)) {
      continue;
    }
    const rootDict: Object | undefined = getRecord(rootNode, 'dict');
    if (rootDict === undefined) {
      continue;
    }
    const revisionValue: number | undefined = getNumber(rawView, 'revision');
    let revision: number = -1;
    if (revisionValue !== undefined && Number.isFinite(revisionValue)
      && Number.isSafeInteger(revisionValue) && revisionValue >= 0) {
      revision = revisionValue;
    }
    const canWrite: boolean = writable && revision >= 0;
    const appliesRaw: string | undefined = getString(rawView, 'applies');
    const applies: string = appliesRaw === undefined ? 'live' : appliesRaw;
    const baseLayer: Object | undefined = getField(rawView, 'base');
    const userLayer: Object | undefined = getField(rawView, 'user');
    const valueLayer: Object | undefined = getField(rawView, 'value');
    const isLlm: boolean = ns.indexOf('llm-') === 0;

    if (isLlm && hasKey(rootDict, 'retryPolicy')
      && isRetrySchema(refs, getField(rootDict, 'retryPolicy'))) {
      const baseRead: PolicyRead = targetOfLayer(baseLayer, true, '');
      const userRead: PolicyRead = targetOfLayer(userLayer, true, '');
      const currentRead: PolicyRead = targetOfLayer(valueLayer, true, '');
      if (baseRead.ok && userRead.ok && currentRead.ok) {
        const current: RetryPolicy = currentRead.present ? currentRead.policy : baseRead.policy;
        const target: RetryTarget = {
          ns: ns,
          path: ['retryPolicy'],
          label: ns,
          revision: revision,
          writable: canWrite,
          applies: applies,
          base: baseRead.policy,
          current: current
        };
        if (userRead.present) {
          target.user = userRead.policy;
        }
        out.push(target);
      }
    }

    if (ns === PIAI_SETTINGS_NS && hasKey(rootDict, 'providers')) {
      const providersNode: Object | undefined = entryNode(refs, getField(rootDict, 'providers'));
      if (providersNode === undefined || getString(providersNode, 'type') !== 'dict') {
        continue;
      }
      const profileNode: Object | undefined = entryNode(refs, getField(providersNode, 'inner'));
      if (profileNode === undefined || getString(profileNode, 'type') !== 'object') {
        continue;
      }
      const profileDict: Object | undefined = getRecord(profileNode, 'dict');
      if (profileDict === undefined || !hasKey(profileDict, 'retryPolicy')
        || !isRetrySchema(refs, getField(profileDict, 'retryPolicy'))) {
        continue;
      }
      const baseMap: MapLayer = providersMap(baseLayer);
      const userMap: MapLayer = providersMap(userLayer);
      const valueMap: MapLayer = providersMap(valueLayer);
      if (!baseMap.ok || !userMap.ok || !valueMap.ok) {
        continue;
      }
      // 只接受 value 层实际存在的路由；base/user 多出的路由不投影。
      const routes: string[] = valueMap.map === undefined ? [] : Object.keys(valueMap.map);
      for (const route of routes) {
        const baseProfile: Object | undefined = layerProfile(baseMap.map, route);
        const userProfile: Object | undefined = layerProfile(userMap.map, route);
        const valueProfile: Object | undefined = layerProfile(valueMap.map, route);
        if ((baseProfile !== undefined && !isRecord(baseProfile))
          || (userProfile !== undefined && !isRecord(userProfile))
          || (valueProfile !== undefined && !isRecord(valueProfile))) {
          continue;
        }
        const baseRead: PolicyRead = targetOfLayer(baseLayer, false, route);
        const userRead: PolicyRead = targetOfLayer(userLayer, false, route);
        const currentRead: PolicyRead = targetOfLayer(valueLayer, false, route);
        if (!baseRead.ok || !userRead.ok || !currentRead.ok) {
          continue;
        }
        const current: RetryPolicy = currentRead.present ? currentRead.policy : baseRead.policy;
        const target: RetryTarget = {
          ns: ns,
          path: ['providers', route, 'retryPolicy'],
          label: displayNameOf(valueProfile, displayNameOf(baseProfile, route)),
          revision: revision,
          writable: canWrite,
          applies: applies,
          base: baseRead.policy,
          current: current
        };
        if (userRead.present) {
          target.user = userRead.policy;
        }
        out.push(target);
      }
    }
  }
  return out;
}

// ── 策略校验 ───────────────────────────────────────────────────────────────

function structureOk(raw: Object): boolean {
  if (!isRecord(raw)) {
    return false;
  }
  const keys: string[] = Object.keys(raw);
  for (const key of keys) {
    const value: Object | undefined = getField(raw, key);
    if (key === 'mode') {
      const mode: string | undefined = getString(raw, key);
      if (mode !== MODE_NORMAL && mode !== MODE_ALWAYS) {
        return false;
      }
    } else if (key === 'maxRetries') {
      if (finiteNumber(value) === undefined) {
        return false;
      }
    } else if (key === 'retryableCodes') {
      const list: Object[] | undefined = getArray(raw, key);
      if (list === undefined || !isStringArray(list)) {
        return false;
      }
    } else if (key === 'backoff') {
      if (readBackoff(value) === undefined) {
        return false;
      }
    } else {
      return false;
    }
  }
  return true;
}

function validDelay(value: number): boolean {
  return Number.isFinite(value) && value > 0 && value <= MAX_TIMER_DELAY_MS;
}

function validJitter(value: number): boolean {
  return Number.isFinite(value) && value >= 0 && value <= 1;
}

function validRetries(value: number): boolean {
  return Number.isFinite(value) && Number.isSafeInteger(value) && value >= 0 && value <= MAX_RETRIES_LIMIT;
}

function validCodes(source: Object, key: string): boolean {
  const list: Object[] | undefined = getArray(source, key);
  if (list === undefined || list.length === 0 || !isStringArray(list)) {
    return false;
  }
  const codes: string[] = toStringArray(list);
  const seen: string[] = [];
  for (const code of codes) {
    if (code.length === 0) {
      return false;
    }
    if (seen.indexOf(code) >= 0) {
      return false;
    }
    seen.push(code);
  }
  return true;
}

function fieldNumber(source: Object | undefined, key: string): number | undefined {
  if (source === undefined) {
    return undefined;
  }
  return finiteNumber(getField(source, key));
}

function pickNumber(over: Object | undefined, base: Object | undefined,
  key: string, fallback: number): number {
  const own: number | undefined = fieldNumber(over, key);
  if (own !== undefined) {
    return own;
  }
  const inherited: number | undefined = fieldNumber(base, key);
  if (inherited !== undefined) {
    return inherited;
  }
  return fallback;
}

function effectiveBackoffOk(p: Object, b: Object): boolean {
  const pBack: Object | undefined = getField(p, 'backoff');
  const bBack: Object | undefined = getField(b, 'backoff');
  const initial: number = pickNumber(pBack, bBack, 'initialDelayMs', DEFAULT_INITIAL_DELAY_MS);
  const maxDelay: number = pickNumber(pBack, bBack, 'maxDelayMs', DEFAULT_MAX_DELAY_MS);
  const jitter: number = pickNumber(pBack, bBack, 'jitterRatio', DEFAULT_JITTER_RATIO);
  if (!validDelay(initial) || !validDelay(maxDelay) || !validJitter(jitter)) {
    return false;
  }
  return initial <= maxDelay;
}

/**
 * 校验候选策略（可与 base 继承字段组合后）是否满足上游约束。
 *
 * normal 检查 maxRetries（非负安全整数）、retryableCodes（非空且无重复的非空字符串）
 * 与退避；always 只检查退避并在结构上接受遗留的 normal 字段（与上游一致忽略）。
 * 任一侧出现未知键、未知模式、错误类型时返回 false，未知结构不会被覆盖。
 */
export function validRetryPolicy(policy: RetryPolicy, base: RetryPolicy): boolean {
  if (!isRecord(policy) || !isRecord(base)) {
    return false;
  }
  if (!structureOk(policy) || !structureOk(base)) {
    return false;
  }
  const pMode: string | undefined = getString(policy, 'mode');
  const bMode: string | undefined = getString(base, 'mode');
  let mode: string = MODE_NORMAL;
  if (pMode !== undefined) {
    mode = pMode;
  } else if (bMode !== undefined) {
    mode = bMode;
  }
  if (!effectiveBackoffOk(policy, base)) {
    return false;
  }
  if (mode === MODE_NORMAL) {
    const ownMax: Object | undefined = getField(policy, 'maxRetries');
    const maxRaw: Object | undefined = ownMax !== undefined ? ownMax : getField(base, 'maxRetries');
    if (maxRaw !== undefined) {
      const maxRetries: number | undefined = finiteNumber(maxRaw);
      if (maxRetries === undefined || !validRetries(maxRetries)) {
        return false;
      }
    }
    if (getField(policy, 'retryableCodes') !== undefined) {
      if (!validCodes(policy, 'retryableCodes')) {
        return false;
      }
    } else if (getField(base, 'retryableCodes') !== undefined) {
      if (!validCodes(base, 'retryableCodes')) {
        return false;
      }
    }
  }
  return true;
}
