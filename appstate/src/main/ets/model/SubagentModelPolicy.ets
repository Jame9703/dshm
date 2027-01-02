/**
 * 子智能体模型策略（C03，对齐 WebUI `SubagentModelSelectionFields`）。
 *
 * Host 命名空间 `subagent-model-selection-settings`：
 * - `enabled`：是否允许子智能体在委派时自主选择模型（每次委派实时读取）；
 * - `allowedModels`：允许子智能体选用的精确路由白名单 `{provider, model}`；
 * - `defaultModel`：未指定路由时子会话使用的默认路由；缺省表示继承父会话路由。
 *
 * 本文件是零运行时依赖的纯投影/校验/操作生成，供 Host 快照层与界面共用，
 * 规则逐条对齐 WebUI 控制器（`subagent-model-selection-card-controller.ts`）。
 */
import type { ModelOption } from './Settings';
import type { SettingOp } from './Settings';

/** Host 命名空间名（设置清单里的原名） */
export const SUBAGENT_MODEL_SELECTION_NS: string = 'subagent-model-selection-settings';

/** 一条精确的 provider/model 路由 */
export interface SubagentRoute {
  provider: string;
  model: string;
}

/** 策略的生效视图 */
export interface SubagentPolicyView {
  enabled: boolean;
  allowedModels: SubagentRoute[];
  defaultModel: SubagentRoute | undefined;
}

/** 界面候选行：模型目录 ∪ 已存路由（目录没有的仍可取消勾选） */
export interface SubagentModelCandidate {
  key: string;
  provider: string;
  providerName: string;
  model: string;
  modelName: string;
  available: boolean;
  selected: boolean;
}

/** 路由的稳定标识（仅用于查找，不解析） */
export function subagentRouteKey(provider: string, model: string): string {
  return `${provider}\u0000${model}`;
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

/** 读一条路由；provider/model 任一为空或非字符串则不是合法路由。 */
export function subagentRouteOf(value: Object | undefined): SubagentRoute | undefined {
  if (value === undefined || value === null || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }
  const provider: string = strOf(value, 'provider');
  const model: string = strOf(value, 'model');
  if (provider.length === 0 || model.length === 0) {
    return undefined;
  }
  return { provider: provider, model: model };
}

/** 投影 `subagent-model-selection-settings` 命名空间的当前值（缺省 = 全关、无白名单、继承父路由）。 */
export function projectSubagentPolicy(value: Object | undefined): SubagentPolicyView {
  const enabled: boolean = recOf(value, 'enabled') === true;
  const allowed: SubagentRoute[] = [];
  const rawList: Object | undefined = recOf(value, 'allowedModels');
  if (Array.isArray(rawList)) {
    const seen: string[] = [];
    for (let i = 0; i < rawList.length; i++) {
      const route: SubagentRoute | undefined = subagentRouteOf(rawList[i] as Object);
      if (route === undefined) {
        continue;
      }
      const key: string = subagentRouteKey(route.provider, route.model);
      if (seen.indexOf(key) >= 0) {
        continue;
      }
      seen.push(key);
      allowed.push(route);
    }
  }
  return { enabled: enabled, allowedModels: allowed, defaultModel: subagentRouteOf(recOf(value, 'defaultModel')) };
}

/** 白名单写回载荷：去掉重复项，只保留 `{provider, model}` 两个键。 */
export function subagentRoutesPayload(routes: SubagentRoute[]): Object[] {
  const out: Object[] = [];
  const seen: string[] = [];
  for (let i = 0; i < routes.length; i++) {
    const route: SubagentRoute = routes[i];
    if (route.provider.length === 0 || route.model.length === 0) {
      continue;
    }
    const key: string = subagentRouteKey(route.provider, route.model);
    if (seen.indexOf(key) >= 0) {
      continue;
    }
    seen.push(key);
    const item: Record<string, Object> = {};
    item['provider'] = route.provider;
    item['model'] = route.model;
    out.push(item);
  }
  return out;
}

export function subagentRoutePayload(route: SubagentRoute): Object {
  const item: Record<string, Object> = {};
  item['provider'] = route.provider;
  item['model'] = route.model;
  return item;
}

/** 保存前校验：开启自主选模型却没有任何白名单路由时不可保存（Host 会拒绝该配置）。返回空串表示可保存。 */
export function subagentPolicyProblem(view: SubagentPolicyView): string {
  if (view.enabled && subagentRoutesPayload(view.allowedModels).length === 0) {
    return '已开启自主选模型，但还没有勾选任何候选模型：至少勾选一个，或关闭开关。';
  }
  return '';
}

function sameRoute(left: SubagentRoute | undefined, right: SubagentRoute | undefined): boolean {
  if (left === undefined || right === undefined) {
    return left === right;
  }
  return left.provider === right.provider && left.model === right.model;
}

/** 白名单按集合比较（顺序无关），与 Host 语义一致。 */
export function subagentRoutesEqual(left: SubagentRoute[], right: SubagentRoute[]): boolean {
  const leftPayload: Object[] = subagentRoutesPayload(left);
  const rightPayload: Object[] = subagentRoutesPayload(right);
  if (leftPayload.length !== rightPayload.length) {
    return false;
  }
  for (let i = 0; i < leftPayload.length; i++) {
    const route: SubagentRoute = left[i];
    const key: string = subagentRouteKey(route.provider, route.model);
    let hit: boolean = false;
    for (let k = 0; k < right.length; k++) {
      if (subagentRouteKey(right[k].provider, right[k].model) === key) {
        hit = true;
        break;
      }
    }
    if (!hit) {
      return false;
    }
  }
  return true;
}

/** 草稿是否与 Host 当前值一致（一致则无需写入）。 */
export function subagentPolicyMatches(host: SubagentPolicyView, draft: SubagentPolicyView): boolean {
  return host.enabled === draft.enabled && subagentRoutesEqual(host.allowedModels, draft.allowedModels)
    && sameRoute(host.defaultModel, draft.defaultModel);
}

/**
 * 生成一次 revision-fenced 的 `settings/mutate` 操作序列（与 WebUI save 一致）：
 * set enabled、set allowedModels，默认路由仅在变化时 set/unset。
 */
export function subagentPolicyOps(host: SubagentPolicyView, draft: SubagentPolicyView): SettingOp[] {
  const ops: SettingOp[] = [];
  if (subagentPolicyMatches(host, draft) || subagentPolicyProblem(draft).length > 0) {
    return ops;
  }
  const enabledOp: SettingOp = { op: 'set', path: ['enabled'], value: draft.enabled };
  ops.push(enabledOp);
  const routesOp: SettingOp = { op: 'set', path: ['allowedModels'], value: subagentRoutesPayload(draft.allowedModels) };
  ops.push(routesOp);
  if (!sameRoute(host.defaultModel, draft.defaultModel)) {
    if (draft.defaultModel === undefined) {
      ops.push({ op: 'unset', path: ['defaultModel'] });
    } else {
      ops.push({ op: 'set', path: ['defaultModel'], value: subagentRoutePayload(draft.defaultModel) });
    }
  }
  return ops;
}

/**
 * 候选行 = 当前模型目录（按目录顺序）∪ 已存路由（目录里已下线的排在后面且 available=false）。
 * @param catalog - 快照里的可用模型（ModelOption[]，按 provider 分组顺序拍平）
 * @param retained - 需要保留可见的路由（已存白名单 ∪ 草稿白名单 ∪ 已存/草稿默认路由）
 * @param selectedKeys - 草稿白名单的 key 集合
 */
export function subagentPolicyCandidates(catalog: ModelOption[], retained: SubagentRoute[],
  selectedKeys: string[]): SubagentModelCandidate[] {
  const out: SubagentModelCandidate[] = [];
  const seen: string[] = [];
  for (let i = 0; i < catalog.length; i++) {
    const option: ModelOption = catalog[i];
    if (option.provider.length === 0 || option.modelId.length === 0) {
      continue;
    }
    const key: string = subagentRouteKey(option.provider, option.modelId);
    if (seen.indexOf(key) >= 0) {
      continue;
    }
    seen.push(key);
    out.push({
      key: key,
      provider: option.provider,
      providerName: option.providerName.length > 0 ? option.providerName : option.provider,
      model: option.modelId,
      modelName: option.modelName.length > 0 ? option.modelName : option.modelId,
      available: true,
      selected: selectedKeys.indexOf(key) >= 0
    });
  }
  for (let i = 0; i < retained.length; i++) {
    const route: SubagentRoute = retained[i];
    if (route.provider.length === 0 || route.model.length === 0) {
      continue;
    }
    const key: string = subagentRouteKey(route.provider, route.model);
    if (seen.indexOf(key) >= 0) {
      continue;
    }
    seen.push(key);
    out.push({
      key: key,
      provider: route.provider,
      providerName: route.provider,
      model: route.model,
      modelName: route.model,
      available: false,
      selected: selectedKeys.indexOf(key) >= 0
    });
  }
  return out;
}

/** 草稿白名单里增/删一条路由（不动入参）。 */
export function toggleSubagentRoute(routes: SubagentRoute[], provider: string, model: string): SubagentRoute[] {
  if (provider.length === 0 || model.length === 0) {
    return subagentRoutesCopy(routes);
  }
  const key: string = subagentRouteKey(provider, model);
  const out: SubagentRoute[] = [];
  let removed: boolean = false;
  for (let i = 0; i < routes.length; i++) {
    const route: SubagentRoute = routes[i];
    if (subagentRouteKey(route.provider, route.model) === key) {
      removed = true;
      continue;
    }
    out.push({ provider: route.provider, model: route.model });
  }
  if (!removed) {
    out.push({ provider: provider, model: model });
  }
  return out;
}

export function subagentRoutesCopy(routes: SubagentRoute[]): SubagentRoute[] {
  const out: SubagentRoute[] = [];
  for (let i = 0; i < routes.length; i++) {
    out.push({ provider: routes[i].provider, model: routes[i].model });
  }
  return out;
}

/** 摘要文案（模型设置首页入口行用）。 */
export function subagentPolicySummary(view: SubagentPolicyView): string {
  if (!view.enabled) {
    return view.defaultModel === undefined ? '未允许自主选模型 · 继承父会话模型'
      : `未允许自主选模型 · 默认 ${view.defaultModel.provider}/${view.defaultModel.model}`;
  }
  return `已允许自主选模型 · ${subagentRoutesPayload(view.allowedModels).length} 个候选`;
}
