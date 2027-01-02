/**
 * pi-ai 提供方路由的**纯逻辑**：对齐 dsh 官方 Models 页的「提供方编辑 + 添加自定义模型 API」。
 *
 * ## 这个文件解决什么
 *
 * 官方 Models 页对 pi-ai 路由给的是**逐字段编辑器**：显示名 / 端点(`baseURL`) /
 * **API 协议**(`api`) / 模型目录(`models`)，另加一个「自定义模型 API」**创建表单**
 * （Provider ID + 端点 + 协议 + 至少一个模型 + 密钥）。
 *
 * 我们此前只有"把整个 `providers` 当一块 JSON 编辑"这一条路，于是：
 *   1. **没有任何入口能新建自定义路由**——候选列表来自
 *      `llm/listProviders ∪ llm/listConfigurableProviders`，那是 **pi-ai 自带目录**；
 *      用户自己的中转站/自部署路由（如 `wb2api`）两个目录里都没有 ⇒ 界面上无处可加。
 *      这正是"自定义 API 保存不了"的直接原因。
 *   2. 改一个端点要动整块 JSON，且与官方形态完全不同。
 *
 * ## 为什么是独立文件、零依赖
 *
 * 与 `SettingsDomains` / `SettingEditors` 同一条纪律：判定要能被
 * `tools/check-layout-fixtures.mjs` 直接执行。那个门禁只编译**零依赖**的纯逻辑
 * `.ets`（不碰 `connection` 的 JSON 取值工具），所以这里自带最小的类型守卫，
 * 不 import 任何模块。
 *
 * ## 写入原语的实测结论（真 Host `settings/mutate`，2026-09-26）
 *
 * | 目标 | 写法 | 结果 |
 * |---|---|---|
 * | 新建路由 | `set ['providers','<route>']` = profile 对象 | ✅ |
 * | 逐字段改标量 | `set ['providers','<route>','baseURL']` 等 | ✅（四条都通） |
 * | 模型目录 | `set ['providers','<route>','models']` = 整个数组 | ✅ |
 * | 模型数组的**下标** | `set [...'models','0','name']` | 字符串段被当对象键（能写进去但不达意）；**数字段被网关拒**（`gateway/input-invalid`） |
 * | 删除路由 | `unset ['providers','<route>']` | ✅ |
 * | 删单字段 | `unset ['providers','<route>','displayName']` | ✅ |
 *
 * ⇒ 结论：**标量逐字段写、数组整值写**。数组元素一律"读出来→本地改→整个写回"，
 * 不按下标写（下标写对数组语义是错的）。
 */

/** 一条模型声明里可用推理强度的一行：档位 + 该档位发送的线协议取值（`isNull` 表示 JSON null，仅 `off` 合法）。 */
export interface PiAiEffortEntry {
  level: string;
  wire: string;
  isNull: boolean;
}

/** 一个 pi-ai 路由的模型行（官方每行可编辑 id / 显示名 / 上下文窗口 / 最大输出） */
export interface PiAiModelRow {
  id: string;
  name: string;
  contextWindow: number;
  maxTokens: number;
  /** 声明的输入类型（`text` / `image`）；缺省或空数组表示沿用模型目录默认（C02）。 */
  input?: string[];
  /** 声明的可用推理强度（按存储顺序）；缺省表示继承目录，`effortsBroken` 表示原值不可用（null/非对象）。 */
  efforts?: PiAiEffortEntry[];
  effortsBroken?: boolean;
  /** 行里未识别的其它字段：原样写回，编辑不丢配置。 */
  extra?: Record<string, Object>;
}

/** 一个 pi-ai 路由的完整可编辑视图 */
export interface PiAiProviderView {
  /** 路由 id（settings 的键，也是凭据引用词干） */
  route: string;
  /** 显示名（空 ⇒ 界面回落显示 route） */
  displayName: string;
  /** 端点 */
  baseURL: string;
  /** **API 协议**（官方文案 "API 协议"；取值是 schema 里的协议标识符） */
  api: string;
  /** 该路由记录的凭据引用（如 `WB2API_API_KEY`） */
  apiKeyEnv: string;
  models: PiAiModelRow[];
}

/** 一个字段的编辑结果：合法性与原因 */
export interface PiAiFieldCheck {
  ok: boolean;
  /** 不合法时给人看的一句话（合法时为空串） */
  message: string;
}

/** pi-ai 路由所在的设置命名空间 */
export const PIAI_SETTINGS_NS: string = 'llm-pi-ai';

/**
 * 路由 id 的合法形态。
 *
 * 【为什么与官方逐字一致】官方 `CustomProviderCard` 用
 * `/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/`，并附了一条理由：id 同时是
 * **settings 的键**、**凭据引用词干**（`deriveKeyRef` 大写并把非字母数字换成 `_`），
 * 而凭据引用是 POSIX shell 标识符、**不能以数字开头**。
 * 一个数字开头的 id 能通过所有本页检查，却在凭据那一层以用户看不懂的正则报错失败。
 */
const ROUTE_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

/**
 * 由路由 id 派生默认凭据引用（官方 `deriveKeyRef`，逐字一致）。
 *
 * 官方页面**从不询问环境变量名**：用户填的那把键就存在这个派生引用下，
 * 而 profile 把引用名记进 `apiKeyEnv`。两端必须用同一个规则，
 * 否则"密钥存了但路由读的是另一个引用"⇒ 表现为 `MISSING_CREDENTIAL`。
 */
export function deriveKeyRef(route: string): string {
  return `${route.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_API_KEY`;
}

/** 协议标识符 → 产品名（官方 `protocolLabel` 的三个已命名协议） */
export function protocolLabel(api: string): string {
  if (api === 'openai-completions') {
    return 'OpenAI Chat Completions';
  }
  if (api === 'openai-responses') {
    return 'OpenAI Responses';
  }
  if (api === 'anthropic-messages') {
    return 'Anthropic Messages';
  }
  // 适配器新增而官方页面尚未命名的协议：**直接显示标识符**，不编一个像样的名字
  return api;
}

/** 端点占位示例（官方随协议变化：Anthropic 的 SDK 会自己追加 /v1/messages） */
export function baseURLPlaceholder(api: string): string {
  return api === 'anthropic-messages' ? 'https://gateway.example' : 'https://gateway.example/v1';
}

// ── 最小的 JSON 读取工具（零依赖：不能 import connection 的取值工具）──────────

/** 是不是一个"普通对象"（非数组、非 null） */
function isRec(value: Object | undefined): boolean {
  return value !== undefined && value !== null && typeof value === 'object' && !Array.isArray(value);
}

function recOf(source: Object | undefined, key: string): Object | undefined {
  if (!isRec(source)) {
    return undefined;
  }
  return (source as Record<string, Object>)[key];
}

function strOf(source: Object | undefined, key: string): string {
  const value: Object | undefined = recOf(source, key);
  return typeof value === 'string' ? value : '';
}

function numOf(source: Object | undefined, key: string): number {
  const value: Object | undefined = recOf(source, key);
  return typeof value === 'number' ? value : 0;
}

// ── schema 读取：协议候选 ──────────────────────────────────────────────────

/**
 * 从 `llm-pi-ai` 命名空间的 schema 里读出**可声明的 API 协议**。
 *
 * 【为什么必须读 schema 而不是写死三个】官方 `protocolChoices` 的理由原文：
 * 让它保持"读 schema 而不是线协议字段"，这样**页面给出的选项不可能与适配器接受的
 * 选项漂移**——两者来自同一个 `Config`。适配器新增协议时本页自动跟上。
 *
 * 路径（实测 `settings/describe` 的形状）：
 *   refs[rootUid].dict.providers  →  providers 节点（type=dict）
 *   refs[providersUid].inner      →  该 dict 的**值类型**（一个 provider profile，type=object）
 *   refs[innerUid].dict.api       →  api 字段（type=union）
 *   refs[apiUid].list[]           →  每个候选（type=const, value=<协议标识符>）
 *
 * @param refs schema 的 `refs`（uid 字符串 → 节点）
 * @param rootUid schema 的根 uid
 * @returns 协议标识符列表；结构不认识时返回**空数组**（调用方据此禁用协议选择，
 *          而不是编一个候选出来）
 */
export function piAiProtocolChoices(refs: Object | undefined, rootUid: number): string[] {
  const out: string[] = [];
  if (!isRec(refs)) {
    return out;
  }
  const root: Object | undefined = recOf(refs, `${rootUid}`);
  const providersUid: Object | undefined = recOf(recOf(root, 'dict'), 'providers');
  if (typeof providersUid !== 'number') {
    return out;
  }
  const innerUid: Object | undefined = recOf(recOf(refs, `${providersUid}`), 'inner');
  if (typeof innerUid !== 'number') {
    return out;
  }
  const apiUid: Object | undefined = recOf(recOf(recOf(refs, `${innerUid}`), 'dict'), 'api');
  if (typeof apiUid !== 'number') {
    return out;
  }
  const apiNode: Object | undefined = recOf(refs, `${apiUid}`);
  const list: Object | undefined = recOf(apiNode, 'list');
  if (!Array.isArray(list)) {
    return out;
  }
  for (let i = 0; i < list.length; i++) {
    const entry: Object = list[i] as Object;
    const value: Object | undefined = recOf(entry, 'value');
    if (typeof value === 'string' && value.length > 0 && out.indexOf(value) < 0) {
      out.push(value);
    }
  }
  return out;
}

// ── 投影：providers 值 → 可编辑视图 ────────────────────────────────────────

/**
 * 把 `settings/describe` 里 `llm-pi-ai.value.providers` 投影成路由列表。
 *
 * **只读取，不补默认值**：`displayName` 缺就是空串（界面回落显示 route），
 * `api` 缺就是空串（界面显示"未选择"，与官方 `customApiUnset` 同语义）。
 * 编一个默认协议出来会让"用户没配"与"配了 openai-completions"两件事长得一样。
 */
export function projectPiAiProviders(providers: Object | undefined): PiAiProviderView[] {
  const out: PiAiProviderView[] = [];
  if (!isRec(providers)) {
    return out;
  }
  const map: Record<string, Object> = providers as Record<string, Object>;
  const routes: string[] = Object.keys(map);
  for (let i = 0; i < routes.length; i++) {
    const route: string = routes[i];
    const profile: Object | undefined = map[route];
    if (!isRec(profile)) {
      continue;
    }
    out.push({
      route: route,
      displayName: strOf(profile, 'displayName'),
      baseURL: strOf(profile, 'baseURL'),
      api: strOf(profile, 'api'),
      apiKeyEnv: strOf(profile, 'apiKeyEnv'),
      models: projectPiAiModels(recOf(profile, 'models')),
    });
  }
  return out;
}

/** 投影一个路由的模型目录（`models[]`） */
export function projectPiAiModels(models: Object | undefined): PiAiModelRow[] {
  const out: PiAiModelRow[] = [];
  if (!Array.isArray(models)) {
    return out;
  }
  for (let i = 0; i < models.length; i++) {
    const row: Object = models[i] as Object;
    if (!isRec(row)) {
      continue;
    }
    const input: string[] = rawInputOf(row);
    const effortsValue: Object | undefined = recOf(row, 'reasoningEfforts');
    let efforts: PiAiEffortEntry[] | undefined = undefined;
    let effortsBroken: boolean = false;
    if (effortsValue === undefined) {
      efforts = undefined;
    } else if (typeof effortsValue === 'boolean') {
      if (effortsValue === false) {
        efforts = undefined;
      } else {
        effortsBroken = true;
      }
    } else if (effortsValue === null || !isRec(effortsValue) || Array.isArray(effortsValue)) {
      effortsBroken = true;
    } else {
      efforts = effortEntriesOf(effortsValue);
    }
    out.push({
      id: strOf(row, 'id'),
      name: strOf(row, 'name'),
      contextWindow: numOf(row, 'contextWindow'),
      maxTokens: numOf(row, 'maxTokens'),
      input: input,
      efforts: efforts,
      effortsBroken: effortsBroken,
      extra: extraModelFields(row)
    });
  }
  return out;
}

const MODEL_KNOWN_FIELDS: string[] = ['id', 'name', 'contextWindow', 'maxTokens', 'input', 'reasoningEfforts'];

/** 深拷贝 JSON 形状的值（数组/普通对象递归；标量原样返回），用于隔离模型行里未识别字段。 */
function cloneJsonValue(value: Object): Object {
  if (Array.isArray(value)) {
    const out: Object[] = [];
    for (let i = 0; i < value.length; i++) {
      out.push(cloneJsonValue(value[i] as Object));
    }
    return out;
  }
  if (value !== null && typeof value === 'object') {
    const source: Record<string, Object> = value as Record<string, Object>;
    const out: Record<string, Object> = {};
    const keys: string[] = Object.keys(source);
    for (let k = 0; k < keys.length; k++) {
      out[keys[k]] = cloneJsonValue(source[keys[k]]);
    }
    return out;
  }
  return value;
}

/** 行内未识别的字段（原样保留，写回时先铺这些键，已知字段再覆盖）。 */
function extraModelFields(row: Object): Record<string, Object> {
  const out: Record<string, Object> = {};
  const source: Record<string, Object> = row as Record<string, Object>;
  const keys: string[] = Object.keys(source);
  for (let i = 0; i < keys.length; i++) {
    const key: string = keys[i];
    if (MODEL_KNOWN_FIELDS.indexOf(key) < 0) {
      out[key] = source[key];
    }
  }
  return out;
}

/** 只收 pi-ai 认识的输入类型（text / image），保持声明顺序并去重。 */
function rawInputOf(row: Object): string[] {
  const out: string[] = [];
  const value: Object | undefined = recOf(row, 'input');
  if (!Array.isArray(value)) {
    return out;
  }
  for (let i = 0; i < value.length; i++) {
    const item: Object = value[i] as Object;
    if (typeof item === 'string' && PI_AI_MODALITIES.indexOf(item) >= 0 && out.indexOf(item) < 0) {
      out.push(item);
    }
  }
  return out;
}

/** 把一个对象形状的 `reasoningEfforts` 按存储顺序投影为档位行。 */
function effortEntriesOf(value: Object): PiAiEffortEntry[] {
  const out: PiAiEffortEntry[] = [];
  const source: Record<string, Object> = value as Record<string, Object>;
  const keys: string[] = Object.keys(source);
  for (let i = 0; i < keys.length; i++) {
    const level: string = keys[i];
    const raw: Object = source[level];
    if (raw === null) {
      out.push({ level: level, wire: '', isNull: true });
    } else if (typeof raw === 'string') {
      out.push({ level: level, wire: raw, isNull: false });
    } else {
      // 非字符串值适配器不接受：保留成空取值，校验会拒绝并提示修复
      out.push({ level: level, wire: '', isNull: false });
    }
  }
  return out;
}

// ── 校验 ──────────────────────────────────────────────────────────────────

/** 路由 id 是否合法（官方同一正则） */
export function isRouteValid(route: string): boolean {
  return ROUTE_PATTERN.test(route);
}

/** 端点是否是可解析的 http/https URL（官方 `isHttpUrl`） */
export function isHttpUrl(value: string): boolean {
  const lower: string = value.trim().toLowerCase();
  if (!(lower.startsWith('http://') || lower.startsWith('https://'))) {
    return false;
  }
  // 必须有主机名部分（"http://" 之后不能立刻是空或斜杠）
  const rest: string = lower.startsWith('https://') ? value.trim().substring(8) : value.trim().substring(7);
  if (rest.length === 0) {
    return false;
  }
  const host: string = rest.startsWith('/') ? '' : (rest.indexOf('/') < 0 ? rest : rest.substring(0, rest.indexOf('/')));
  return host.length > 0 && host.indexOf(' ') < 0;
}

/**
 * 检查**创建**表单的路由 id：格式 + 是否已被占用。
 *
 * 【为什么占用检查在客户端也做一遍】官方把 `taken` 作为表单的就地提示
 * （`customRouteTaken`），而不是等 Host 拒绝——Host 对"覆盖已有路由"是**允许**的
 * （就是一次 set），所以服务端不会替你拦这个错。这个检查是**唯一**的拦点。
 */
export function checkRoute(route: string, takenRoutes: string[]): PiAiFieldCheck {
  const value: string = route.trim();
  if (value.length === 0) {
    return { ok: false, message: '请填写 Provider ID（用于设置键与凭据引用名）。' };
  }
  if (!isRouteValid(value)) {
    return {
      ok: false,
      message: 'Provider ID 只能是小写字母、数字与连字符，且必须以字母开头（例如 my-gateway）。'
    };
  }
  for (let i = 0; i < takenRoutes.length; i++) {
    if (takenRoutes[i] === value) {
      return { ok: false, message: `「${value}」已经存在，请换一个 ID。` };
    }
  }
  return { ok: true, message: '' };
}

/** 检查端点 */
export function checkBaseURL(baseURL: string): PiAiFieldCheck {
  const value: string = baseURL.trim();
  if (value.length === 0) {
    return { ok: false, message: '请填写 API 地址（端点）。' };
  }
  if (!isHttpUrl(value)) {
    return { ok: false, message: '端点必须是一个 http:// 或 https:// 地址。' };
  }
  return { ok: true, message: '' };
}

/**
 * 检查协议：必须是 schema 给出的候选之一。
 *
 * 【为什么不能只判"非空"】协议是路由**唯一的线协议声明**，写错字的后果是
 * 每次请求都失败且原因难查。官方把它做成下拉正是为了让取值不可能写错。
 * 这里对空候选（schema 没读到）的情况如实报"读不到候选"，而不是放行任何字符串。
 */
export function checkProtocol(api: string, choices: string[]): PiAiFieldCheck {
  if (choices.length === 0) {
    return { ok: false, message: 'Host 没有报告可声明的协议（schema 未读到），暂时无法新建路由。' };
  }
  if (api.length === 0) {
    return { ok: false, message: '请选择 API 协议。' };
  }
  for (let i = 0; i < choices.length; i++) {
    if (choices[i] === api) {
      return { ok: true, message: '' };
    }
  }
  return { ok: false, message: `协议「${api}」不在 Host 报告的候选里。` };
}

/** 检查模型目录：至少一个，且每行都要有 id，id 不能重复 */
export function checkModels(models: PiAiModelRow[]): PiAiFieldCheck {
  if (models.length === 0) {
    return { ok: false, message: '至少需要一个模型（模型 id 是路由提供什么的唯一依据）。' };
  }
  const seen: string[] = [];
  for (let i = 0; i < models.length; i++) {
    const id: string = models[i].id.trim();
    if (id.length === 0) {
      return { ok: false, message: `第 ${i + 1} 个模型缺少 id。` };
    }
    if (seen.indexOf(id) >= 0) {
      return { ok: false, message: `模型 id「${id}」重复了。` };
    }
    seen.push(id);
  }
  return { ok: true, message: '' };
}

/**
 * 检查密钥草稿（官方 `apiKeyFailure` 的语义）。
 *
 * 三条，逐字对齐官方：
 *   · **空字段不是失败**——每张卡打开时密钥框都是空的，即使已经存了密钥；
 *     空表示"保留原来那把"（这是"只写不读"的必然结果：页面读不回明文）。
 *   · **只有空白是失败**，不是空字段——否则用户输入的内容被静默丢弃。
 *   · 含换行/引号等非法字符是失败。
 */
export function checkApiKeyDraft(draft: string): PiAiFieldCheck {
  if (draft.length === 0) {
    return { ok: true, message: '' };
  }
  const value: string = draft.trim();
  if (value.length === 0) {
    return { ok: false, message: '密钥不能只有空白字符。' };
  }
  if (value.indexOf('\n') >= 0 || value.indexOf('\r') >= 0) {
    return { ok: false, message: '密钥不能包含换行。' };
  }
  if (value.startsWith('"') || value.startsWith("'")) {
    return { ok: false, message: '密钥不要加引号，请直接填值。' };
  }
  return { ok: true, message: '' };
}

// ── 写入载荷：与 settings/mutate 的 op 一一对应 ─────────────────────────────

/**
 * 一个路由的字段写入路径（`settings/mutate` 的 `path` 段数组）。
 *
 * 标量逐字段写；`models` 虽然也是字段，但见 `piAiModelsPath` 的说明。
 */
export function piAiFieldPath(route: string, field: string): string[] {
  return ['providers', route, field];
}

/**
 * 模型目录的写入路径。
 *
 * 【为什么整值写而不是按下标写】实测：`models.0.name`（字符串段）会被当成对象属性名
 * 写进去、却不改变数组元素；`models.0`（数字段）直接被网关拒
 * （`gateway/input-invalid`）。**数组元素无法按路径寻址**是本项目的既定事实，
 * 所以模型行的增删改一律"读出来 → 本地改 → 整个 models 数组写回"。
 * 注意这是**整体替换**语义：写回的数组就是 Host 上最终的目录。
 */
export function piAiModelsPath(route: string): string[] {
  return ['providers', route, 'models'];
}

/** 新建/覆盖一个路由的写入路径（`['providers', route]`） */
export function piAiRoutePath(route: string): string[] {
  return ['providers', route];
}

/**
 * 由表单值构造**新建路由**的 profile 对象。
 *
 * 【为什么字段名在这里写死一次】这三个字段共同构成"一个手工声明的路由"：
 * 端点、协议、至少一个模型。官方把这些列为必填，理由原文是
 * "没有任何东西能为它们兜底"——pi-ai 目录不认识这个路由，所以默认值无从谈起。
 *
 * 【`apiKeyEnv` 只在真的要存密钥时写】官方：`...storesKey ? { apiKeyEnv: keyRef } : {}`。
 * 不填密钥时不写这个字段，让路由沿用 Host 上的既有值（编辑场景下尤其重要：
 * 用户只是来改端点的，不该顺手把密钥引用改掉）。
 */
export function buildRouteProfile(view: PiAiProviderView, storesKey: boolean,
  keyRef: string): Record<string, Object> {
  const out: Record<string, Object> = {};
  const displayName: string = view.displayName.trim();
  if (displayName.length > 0) {
    out['displayName'] = displayName;
  }
  if (storesKey) {
    out['apiKeyEnv'] = keyRef;
  }
  out['api'] = view.api;
  out['baseURL'] = view.baseURL.trim();
  out['models'] = modelsPayload(view.models);
  return out;
}

/**
 * 模型行 → 写入载荷。
 *
 * 【为什么 `name` 空就不写】官方每行的 `name` 是"可选显示名"；写空串会把它变成
 * "显示名是空"而不是"没设显示名"。省略让 Host 侧沿用默认（用 id 显示）。
 * `contextWindow`/`maxTokens` 为 0 视为未填，同样省略——它们是**可选覆盖**，
 * 写 0 会变成一个真实的上限 0（比不写危险得多）。
 */
export function modelsPayload(models: PiAiModelRow[]): Object[] {
  const out: Object[] = [];
  for (let i = 0; i < models.length; i++) {
    const row: PiAiModelRow = models[i];
    const item: Record<string, Object | null> = {};
    const extra: Record<string, Object> | undefined = row.extra;
    if (extra !== undefined) {
      const extraKeys: string[] = Object.keys(extra);
      for (let k = 0; k < extraKeys.length; k++) {
        if (MODEL_KNOWN_FIELDS.indexOf(extraKeys[k]) < 0) {
          item[extraKeys[k]] = extra[extraKeys[k]];
        }
      }
    }
    item['id'] = row.id.trim();
    const name: string = row.name.trim();
    if (name.length > 0) {
      item['name'] = name;
    }
    if (row.contextWindow > 0) {
      item['contextWindow'] = row.contextWindow;
    }
    if (row.maxTokens > 0) {
      item['maxTokens'] = row.maxTokens;
    }
    if (row.input !== undefined && row.input.length > 0) {
      item['input'] = row.input.slice();
    }
    if (row.effortsBroken === true) {
      item['reasoningEfforts'] = null;
    } else if (row.efforts !== undefined && row.efforts.length > 0) {
      item['reasoningEfforts'] = effortsPayload(row.efforts);
    }
    out.push(item);
  }
  return out;
}

/** 空模型行（界面上「加一行模型」用的初值） */
export function emptyModelRow(): PiAiModelRow {
  return { id: '', name: '', contextWindow: 0, maxTokens: 0, input: [], efforts: undefined,
    effortsBroken: false, extra: {} };
}

/** 新建路由表单的初值 */
export function emptyProviderView(api: string): PiAiProviderView {
  return {
    route: '',
    displayName: '',
    baseURL: '',
    api: api,
    apiKeyEnv: '',
    models: [emptyModelRow()]
  };
}

/**
 * 一次"编辑已有路由"要发出的字段写入清单。
 *
 * 【为什么要先比对再写，而不是无脑全写】省略未变化的字段有两个实际好处：
 *   1. 少几次 RPC（每次写都会让 revision +1、触发一次整页 describe）；
 *   2. 用户只改端点时，不会把 `displayName` 等字段用界面上的值**覆盖**回去
 *      （若别处同时改过它们，无脑全写会静默抹掉对方的改动）。
 */
export function changedScalarFields(before: PiAiProviderView,
  after: PiAiProviderView): string[] {
  const out: string[] = [];
  if (before.displayName !== after.displayName.trim()) {
    out.push('displayName');
  }
  if (before.baseURL !== after.baseURL.trim()) {
    out.push('baseURL');
  }
  if (before.api !== after.api) {
    out.push('api');
  }
  return out;
}

/** 一个字段的写入值（与 `changedScalarFields` 配对使用） */
export function scalarFieldValue(view: PiAiProviderView, field: string): Object {
  if (field === 'displayName') {
    return view.displayName.trim();
  }
  if (field === 'baseURL') {
    return view.baseURL.trim();
  }
  return view.api;
}

/**
 * 模型目录是否与 Host 上的不同。
 *
 * 比较用**规范化后的载荷**（与写入形状一致），避免"界面上多了个空格"就判定变化。
 * 比较 JSON 字符串足够：模型目录是纯数据结构，键顺序由 `modelsPayload` 固定。
 */
export function modelsDiffer(before: PiAiModelRow[], after: PiAiModelRow[]): boolean {
  return JSON.stringify(modelsPayload(before)) !== JSON.stringify(modelsPayload(after));
}

// ── 编辑已有路由与删除确认（C01）─────────────────────────────────────────────

/** 一条路由实际引用的凭据引用：profile 记录了 `apiKeyEnv` 就用它，否则按官方规则派生。 */
export function providerKeyRef(view: PiAiProviderView): string {
  return view.apiKeyEnv.length > 0 ? view.apiKeyEnv : deriveKeyRef(view.route);
}

/**
 * 除自己之外，还有哪些路由引用同一把凭据（共享密钥）。
 *
 * 删除提供方只 `unset ['providers', route]`，Host 上的凭据独立于路由存在；
 * 但界面必须先告诉用户这把密钥是否被别的路由共用，避免误以为"删了提供方就等于删了密钥"
 * 或反过来担心"会连带清掉别的提供方在用的密钥"。
 */
export function sharedKeyRoutes(route: string, keyRef: string, all: PiAiProviderView[]): string[] {
  const out: string[] = [];
  const target: string = keyRef.length > 0 ? keyRef : deriveKeyRef(route);
  for (let i = 0; i < all.length; i++) {
    if (all[i].route === route) {
      continue;
    }
    if (providerKeyRef(all[i]) === target) {
      out.push(all[i].route);
    }
  }
  return out;
}

/** 删除提供方确认正文：说明影响范围，并明确是否影响共享密钥。 */
export function deleteProviderConfirm(view: PiAiProviderView, all: PiAiProviderView[]): string {
  const name: string = view.displayName.length > 0 ? view.displayName : view.route;
  const models: string = view.models.length > 0 ? `及其声明的 ${view.models.length} 个模型` : '';
  let text: string = `将删除提供方「${name}」${models}。只移除这条路由设置，不会删除磁盘文件或会话。`;
  const keyRef: string = providerKeyRef(view);
  if (view.apiKeyEnv.length === 0 && keyRef.length === 0) {
    return text;
  }
  const shared: string[] = sharedKeyRoutes(view.route, view.apiKeyEnv, all);
  if (shared.length > 0) {
    text += `\n密钥 ${keyRef} 同时被 ${shared.join('、')} 引用：删除提供方不会清除这把共享密钥，其他提供方继续可用。`;
  } else {
    text += `\n已保存的密钥 ${keyRef} 独立于路由存在，删除提供方不会清除它；如需清除，请到凭据页手动清除。`;
  }
  return text;
}

/** 编辑前拷贝一份视图，表单改动不直接污染 Host 快照投影。 */
export function cloneProviderView(view: PiAiProviderView): PiAiProviderView {
  const models: PiAiModelRow[] = [];
  for (let i = 0; i < view.models.length; i++) {
    models.push(cloneModelRow(view.models[i]));
  }
  return {
    route: view.route,
    displayName: view.displayName,
    baseURL: view.baseURL,
    api: view.api,
    apiKeyEnv: view.apiKeyEnv,
    models: models
  };
}

/** 拷贝一行模型声明（数组与未识别字段也复制，避免表单编辑回写快照）。 */
export function cloneModelRow(row: PiAiModelRow): PiAiModelRow {
  let input: string[] | undefined = undefined;
  if (row.input !== undefined) {
    input = row.input.slice();
  }
  let efforts: PiAiEffortEntry[] | undefined = undefined;
  if (row.efforts !== undefined) {
    efforts = [];
    for (let i = 0; i < row.efforts.length; i++) {
      efforts.push({ level: row.efforts[i].level, wire: row.efforts[i].wire, isNull: row.efforts[i].isNull });
    }
  }
  let extra: Record<string, Object> | undefined = undefined;
  if (row.extra !== undefined) {
    extra = {};
    const keys: string[] = Object.keys(row.extra);
    for (let k = 0; k < keys.length; k++) {
      extra[keys[k]] = cloneJsonValue(row.extra[keys[k]]);
    }
  }
  return {
    id: row.id,
    name: row.name,
    contextWindow: row.contextWindow,
    maxTokens: row.maxTokens,
    input: input,
    efforts: efforts,
    effortsBroken: row.effortsBroken === true,
    extra: extra
  };
}

/**
 * 编辑已有路由时的字段校验：只校验发生变化的字段。
 *
 * 端点必须仍是合法 URL；协议必须是 schema 候选之一（若 Host 没报候选，
 * 只有"协议没改"才放行，改协议则拒绝——不能写一个适配器不认识的协议）。
 */
export function checkProviderEdit(before: PiAiProviderView, after: PiAiProviderView,
  choices: string[]): PiAiFieldCheck {
  if (before.baseURL !== after.baseURL.trim()) {
    const url: PiAiFieldCheck = checkBaseURL(after.baseURL);
    if (!url.ok) {
      return url;
    }
  }
  if (before.api !== after.api) {
    return checkProtocol(after.api, choices);
  }
  return { ok: true, message: '' };
}

/** 编辑已有路由时的密钥引用：沿用 profile 原值；首次写入密钥时用官方派生名。 */
export function editKeyRef(before: PiAiProviderView): string {
  return before.apiKeyEnv.length > 0 ? before.apiKeyEnv : deriveKeyRef(before.route);
}

// ── 提供方下的模型清单（C02：增删、显示名、输入类型、可用推理强度）──────────────

/** pi-ai 模型可声明的请求模态（与适配器 MODALITIES 同集合、同顺序）。 */
export const PI_AI_MODALITIES: string[] = ['text', 'image'];

/** 模型输入类型的界面文案。 */
export function modalityLabel(modality: string): string {
  if (modality === 'text') {
    return '文字';
  }
  if (modality === 'image') {
    return '图片';
  }
  return modality;
}

/**
 * 模型实际生效的输入类型：行内声明优先；未声明（空）沿用 fallback（目录/提供方默认）；都没有按文字处理。
 */
export function effectiveModelInput(row: PiAiModelRow, fallback: string[]): string[] {
  if (row.input !== undefined && row.input.length > 0) {
    return row.input.slice();
  }
  if (fallback.length > 0) {
    return fallback.slice();
  }
  return ['text'];
}

/** 模型输入类型摘要（列表与说明行用）。 */
export function modelInputSummary(row: PiAiModelRow, fallback: string[]): string {
  const input: string[] = effectiveModelInput(row, fallback);
  const labels: string[] = [];
  for (let i = 0; i < input.length; i++) {
    labels.push(modalityLabel(input[i]));
  }
  return `${labels.join('、')}${row.input !== undefined && row.input.length > 0 ? '' : '（继承）'}`;
}

/**
 * 切换某个输入类型，返回新行（不原地改）。
 *
 * 起点是**生效值**（已声明优先，未声明按 fallback / 默认文字），与界面显示的选中态一致；
 * 不能把最后一个已选类型也取消掉：模型至少要接受一种输入；全部取消时退回未声明（继承默认）。
 * 写法与官方 ModelInputTypes 一致：`text`/`image` 固定顺序，未选不写。
 */
export function withModelInput(row: PiAiModelRow, modality: string, on: boolean, fallback: string[]): PiAiModelRow {
  if (PI_AI_MODALITIES.indexOf(modality) < 0) {
    return cloneModelRow(row);
  }
  const current: string[] = effectiveModelInput(row, fallback);
  const next: string[] = [];
  for (let i = 0; i < PI_AI_MODALITIES.length; i++) {
    const item: string = PI_AI_MODALITIES[i];
    const selected: boolean = item === modality ? on : current.indexOf(item) >= 0;
    if (selected) {
      next.push(item);
    }
  }
  const out: PiAiModelRow = cloneModelRow(row);
  out.input = next;
  return out;
}

/** 清除行内输入类型声明，恢复继承默认。 */
export function withModelInputInherited(row: PiAiModelRow): PiAiModelRow {
  const out: PiAiModelRow = cloneModelRow(row);
  out.input = [];
  return out;
}

/** 某档位的默认线协议取值：`off` 为 null（名称空串 + isNull），其余以档位名本身发送。 */
export function defaultEffortEntry(level: string): PiAiEffortEntry {
  return { level: level, wire: level === 'off' ? '' : level, isNull: level === 'off' };
}

/** 推理档位的中文显示名（档位标识符本身仍是写入值）。 */
export function effortLevelLabel(level: string): string {
  if (level === 'off') { return '关闭'; }
  if (level === 'minimal') { return '极低'; }
  if (level === 'low') { return '低'; }
  if (level === 'medium') { return '中'; }
  if (level === 'high') { return '高'; }
  if (level === 'xhigh') { return '很高'; }
  if (level === 'max') { return '最高'; }
  return level;
}

/** 开启推理时默认声明的档位：low/medium/high 中协议接受的（与官方 INITIAL_LEVELS 一致）。 */
export function initialModelEfforts(levels: string[]): PiAiEffortEntry[] {
  const out: PiAiEffortEntry[] = [];
  const seeds: string[] = ['low', 'medium', 'high'];
  for (let i = 0; i < seeds.length; i++) {
    if (levels.indexOf(seeds[i]) >= 0) {
      out.push(defaultEffortEntry(seeds[i]));
    }
  }
  return out;
}

/** 写入载荷里的 `reasoningEfforts` 对象（按声明顺序；`isNull` 写 JSON null，仅 `off` 合法）。 */
export function effortsPayload(entries: PiAiEffortEntry[]): Object {
  const out: Record<string, Object | null> = {};
  for (let i = 0; i < entries.length; i++) {
    const entry: PiAiEffortEntry = entries[i];
    out[entry.level] = entry.isNull ? null : entry.wire;
  }
  return out as Object;
}

/** 当前行是否声明了推理强度（开关打开）。`effortsBroken` 时也算已存在，界面需要显式修复。 */
export function modelReasoningOn(row: PiAiModelRow): boolean {
  return row.efforts !== undefined || row.effortsBroken === true;
}

/** 开关推理：开 → 默认档位；关 → 删除声明（恢复继承）。同时修复损坏值。 */
export function withModelReasoning(row: PiAiModelRow, on: boolean, levels: string[]): PiAiModelRow {
  const out: PiAiModelRow = cloneModelRow(row);
  out.effortsBroken = false;
  if (on) {
    const existing: PiAiEffortEntry[] | undefined = row.efforts;
    if (existing !== undefined && existing.length > 0 && row.effortsBroken !== true) {
      out.efforts = existing.slice();
    } else {
      out.efforts = initialModelEfforts(levels);
    }
  } else {
    out.efforts = undefined;
  }
  return out;
}

/** 还能新增哪些档位（schema 顺序中尚未出现的）。 */
export function unusedEffortLevels(row: PiAiModelRow, levels: string[]): string[] {
  const used: string[] = effortLevelsOf(row);
  const out: string[] = [];
  for (let i = 0; i < levels.length; i++) {
    if (used.indexOf(levels[i]) < 0) {
      out.push(levels[i]);
    }
  }
  return out;
}

function effortLevelsOf(row: PiAiModelRow): string[] {
  const out: string[] = [];
  if (row.efforts === undefined) {
    return out;
  }
  for (let i = 0; i < row.efforts.length; i++) {
    out.push(row.efforts[i].level);
  }
  return out;
}

/** 新增一档：从当前最高档之后找下一个未用档位；都在前面就取第一个未用的（与官方 addLevel 一致）。 */
export function addModelEffort(row: PiAiModelRow, levels: string[]): PiAiModelRow {
  const out: PiAiModelRow = cloneModelRow(row);
  const used: string[] = effortLevelsOf(row);
  let highest: number = -1;
  for (let i = 0; i < used.length; i++) {
    const at: number = levels.indexOf(used[i]);
    if (at > highest) {
      highest = at;
    }
  }
  let chosen: string = '';
  for (let i = 0; i < levels.length; i++) {
    if (i > highest && used.indexOf(levels[i]) < 0) {
      chosen = levels[i];
      break;
    }
  }
  if (chosen.length === 0) {
    for (let i = 0; i < levels.length; i++) {
      if (used.indexOf(levels[i]) < 0) {
        chosen = levels[i];
        break;
      }
    }
  }
  if (chosen.length === 0) {
    return out;
  }
  const entries: PiAiEffortEntry[] = row.effortsBroken === true || row.efforts === undefined ? [] : row.efforts.slice();
  entries.push(defaultEffortEntry(chosen));
  out.efforts = entries;
  out.effortsBroken = false;
  return out;
}

/** 删除某一档。删空后仍保留空声明（校验会要求至少一个思考档位或关闭开关）。 */
export function removeModelEffortAt(row: PiAiModelRow, index: number): PiAiModelRow {
  const out: PiAiModelRow = cloneModelRow(row);
  if (row.efforts === undefined || index < 0 || index >= row.efforts.length) {
    return out;
  }
  const entries: PiAiEffortEntry[] = [];
  for (let i = 0; i < row.efforts.length; i++) {
    if (i !== index) {
      entries.push(row.efforts[i]);
    }
  }
  out.efforts = entries;
  out.effortsBroken = false;
  return out;
}

/**
 * 改某一行的档位。跨思考档位且原取值是自定义拼写时保留原取值；跨到/离开 Off 或协议只接受固定档位时重置。
 */
export function changeModelEffortLevel(row: PiAiModelRow, index: number, to: string, levelsOnly: boolean): PiAiModelRow {
  const out: PiAiModelRow = cloneModelRow(row);
  if (row.efforts === undefined || index < 0 || index >= row.efforts.length) {
    return out;
  }
  const from: PiAiEffortEntry = row.efforts[index];
  const carried: boolean = !levelsOnly && !from.isNull && from.wire.length > 0 && from.wire !== from.level
    && from.level !== 'off' && to !== 'off';
  const entries: PiAiEffortEntry[] = [];
  for (let i = 0; i < row.efforts.length; i++) {
    if (i === index) {
      const replacement: PiAiEffortEntry = carried
        ? { level: to, wire: from.wire, isNull: false } : defaultEffortEntry(to);
      entries.push(replacement);
    } else {
      entries.push(row.efforts[i]);
    }
  }
  out.efforts = entries;
  return out;
}

/** 改某一档的线协议取值：空文本回到该档默认（Off 回到 null）。 */
export function editModelEffortWire(row: PiAiModelRow, index: number, text: string): PiAiModelRow {
  const out: PiAiModelRow = cloneModelRow(row);
  if (row.efforts === undefined || index < 0 || index >= row.efforts.length) {
    return out;
  }
  const trimmed: string = text.trim();
  const entries: PiAiEffortEntry[] = [];
  for (let i = 0; i < row.efforts.length; i++) {
    if (i === index) {
      const level: string = row.efforts[i].level;
      entries.push(trimmed.length === 0 ? defaultEffortEntry(level)
        : { level: level, wire: trimmed, isNull: false });
    } else {
      entries.push(row.efforts[i]);
    }
  }
  out.efforts = entries;
  return out;
}

/** 校验失败：第几行（0 起）与原因码（level/levels-only/value-required/needs-level/empty/broken）。 */
export interface PiAiEffortFailure {
  index: number;
  code: string;
  level: string;
  message: string;
}

/**
 * 按 pi-ai 适配器的拒绝条件预检整份模型清单的 `reasoningEfforts`（与官方 validateReasoningEfforts 同语义）。
 * 返回第一处失败的说明；全部可接受时返回 undefined。
 */
export function validateReasoningEfforts(rows: PiAiModelRow[], levels: string[], levelsOnly: boolean): PiAiEffortFailure | undefined {
  for (let i = 0; i < rows.length; i++) {
    const row: PiAiModelRow = rows[i];
    if (row.effortsBroken === true) {
      return { index: i, code: 'broken', level: '', message: `模型「${row.id.trim()}」的可用推理强度存的不是对象，请关闭后重新开启或补全档位。` };
    }
    if (row.efforts === undefined) {
      continue;
    }
    if (row.efforts.length === 0) {
      return { index: i, code: 'empty', level: '', message: `模型「${row.id.trim()}」声明了空的可用推理强度：至少补一个档位，或关闭推理声明。` };
    }
    for (let e = 0; e < row.efforts.length; e++) {
      const entry: PiAiEffortEntry = row.efforts[e];
      if (levelsOnly && (levels.indexOf(entry.level) < 0 || entry.isNull || entry.wire !== entry.level)) {
        return { index: i, code: 'levels-only', level: entry.level, message: `模型「${row.id.trim()}」的档位「${entry.level}」不被当前协议接受：该协议只按档位名发送已列出的档位。` };
      }
      if (levels.indexOf(entry.level) < 0) {
        return { index: i, code: 'level', level: entry.level, message: `模型「${row.id.trim()}」的档位「${entry.level}」不在可声明的档位列表里。` };
      }
      if (entry.isNull ? entry.level !== 'off' : entry.wire.trim().length === 0) {
        return { index: i, code: 'value-required', level: entry.level, message: `模型「${row.id.trim()}」的档位「${entry.level}」缺少要发送的取值（只有 off 可以留空）。` };
      }
    }
    let thinking: boolean = false;
    for (let e = 0; e < row.efforts.length; e++) {
      if (row.efforts[e].level !== 'off') {
        thinking = true;
      }
    }
    if (!thinking) {
      return { index: i, code: 'needs-level', level: '', message: `模型「${row.id.trim()}」只声明了 off：至少再声明一个思考档位，或关闭推理声明。` };
    }
  }
  return undefined;
}

/** 协议对可用推理强度的额外限制（与官方 protocolReasoningLevels 一致）。 */
export interface PiAiProtocolLevels {
  levels: string[];
  levelsOnly: boolean;
}

/** pi-ai 的 Gemini 协议只接受固定五个档位且按档位名发送。 */
export function protocolReasoningLevels(protocol: string, levels: string[]): PiAiProtocolLevels {
  if (protocol !== 'google-generative-ai') {
    return { levels: levels.slice(), levelsOnly: false };
  }
  const allowed: string[] = ['minimal', 'low', 'medium', 'high', 'xhigh'];
  const out: string[] = [];
  for (let i = 0; i < levels.length; i++) {
    if (allowed.indexOf(levels[i]) >= 0) {
      out.push(levels[i]);
    }
  }
  return { levels: out, levelsOnly: true };
}

/**
 * 从 `llm-pi-ai` 命名空间的 schema 读出模型可声明的推理档位（schema 顺序）。
 *
 * 路径：refs[root].dict.providers(dict).inner → profile.dict.models(array).inner → 模型行.dict.reasoningEfforts(union)
 * → 找 type=dict 的分支 → 其 sKey.list[] 的 value。结构不认识时返回空数组（不猜档位）。
 */
export function piAiReasoningLevelChoices(refs: Object | undefined, rootUid: number): string[] {
  const out: string[] = [];
  if (!isRec(refs)) {
    return out;
  }
  const root: Object | undefined = recOf(refs, `${rootUid}`);
  const providersUid: Object | undefined = recOf(recOf(root, 'dict'), 'providers');
  if (typeof providersUid !== 'number') {
    return out;
  }
  const profileUid: Object | undefined = recOf(recOf(refs, `${providersUid}`), 'inner');
  if (typeof profileUid !== 'number') {
    return out;
  }
  const modelsUid: Object | undefined = recOf(recOf(recOf(refs, `${profileUid}`), 'dict'), 'models');
  const modelUid: Object | undefined = recOf(recOf(refs, `${modelsUid}`), 'inner');
  if (typeof modelsUid !== 'number' || typeof modelUid !== 'number') {
    return out;
  }
  const effortsUid: Object | undefined = recOf(recOf(recOf(refs, `${modelUid}`), 'dict'), 'reasoningEfforts');
  if (typeof effortsUid !== 'number') {
    return out;
  }
  const list: Object | undefined = recOf(recOf(refs, `${effortsUid}`), 'list');
  if (!Array.isArray(list)) {
    return out;
  }
  for (let i = 0; i < list.length; i++) {
    const branch: Object = list[i] as Object;
    if (strOf(branch, 'type') !== 'dict') {
      continue;
    }
    const keys: Object | undefined = recOf(branch, 'sKey');
    const keyList: Object | undefined = recOf(keys, 'list');
    if (!Array.isArray(keyList)) {
      continue;
    }
    for (let k = 0; k < keyList.length; k++) {
      const entry: Object = keyList[k] as Object;
      const value: Object | undefined = recOf(entry, 'value');
      if (typeof value === 'string' && value.length > 0 && out.indexOf(value) < 0) {
        out.push(value);
      }
    }
  }
  return out;
}

/** 清单级操作（返回新数组，不改入参）。 */
export function addEmptyModelRow(rows: PiAiModelRow[]): PiAiModelRow[] {
  const out: PiAiModelRow[] = cloneModelRows(rows);
  out.push(emptyModelRow());
  return out;
}

export function removeModelRowAt(rows: PiAiModelRow[], index: number): PiAiModelRow[] {
  const out: PiAiModelRow[] = [];
  for (let i = 0; i < rows.length; i++) {
    if (i !== index) {
      out.push(cloneModelRow(rows[i]));
    }
  }
  return out;
}

export function replaceModelRowAt(rows: PiAiModelRow[], index: number, row: PiAiModelRow): PiAiModelRow[] {
  const out: PiAiModelRow[] = [];
  for (let i = 0; i < rows.length; i++) {
    out.push(i === index ? cloneModelRow(row) : cloneModelRow(rows[i]));
  }
  return out;
}

export function cloneModelRows(rows: PiAiModelRow[]): PiAiModelRow[] {
  const out: PiAiModelRow[] = [];
  for (let i = 0; i < rows.length; i++) {
    out.push(cloneModelRow(rows[i]));
  }
  return out;
}
