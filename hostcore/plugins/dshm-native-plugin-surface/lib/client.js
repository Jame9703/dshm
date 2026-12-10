window.__ModuleLoader__.load({
	id: "@deepseek-ai/dshm-native-plugin-surface",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let React = require("react");

/**
 * DSHM 端侧的 **原生插件面** —— 浏览器半边（嵌在原生表面的 WebView 里）。
 *
 * ── 两个载体，同一套桥 ─────────────────────────────────────────────
 * · `settings`（第一轮，原生设置页）：把官方 `settings.section` 分区搬进原生设置外壳。
 *   注册一个专用 `main` 面板并 `ctx.layout.selectPanel()`，WebView 整块只剩分区正文。
 * · `right-dock`（第二轮，原生右侧坞页签）：**不碰布局、不换页**，只让上游 `rightbar`
 *   在 WebView 里显示，并用 CSS 把 dsh 其余列收起 ⇒ 原生坞里看到的就是插件自己的
 *   真实右侧页签（Better Sidebar 的 `files` 等），一个像素都不重画。
 *
 * 两模式都只在原生于 document start 写入 `globalThis.__DSHM_NATIVE_PLUGIN_SURFACE_MODE__`
 * 时才生效；其它环境（桌面网页、普通壳）`apply()` 立即 return，零注册、零副作用。
 *
 * ── 核实的官方契约（本机 alpha.3，dist/core/work/dsh-core-0.2.3-alpha.3+dshm.28）────
 * · 右坞服务由 `@deepseek-ai/dsh-client-ui-sidebar-right` 自证：
 *   `ctx.reflect.provide('sidebarRightTabs', tabs)` /
 *   `ctx.reflect.provide('sidebarRight', controller)`（lib/client.js `:128719`）。
 *   ⇒ 注入名就是 `sidebarRightTabs` / `sidebarRight`（cordis `reflect.provide` 按名入 ctx）。
 * · 注册表：`entries()` → 当前 in-force 的定义数组（`active().map(e => e.definition)`，
 *   definition 形如 `{id, kind, title(address), multiple?, priority?}`）；
 *   `get(kind)` → 该 kind 的 in-force 定义；`subscribe(fn)` 变更通知。
 *   kind 的接管语义是 `RANKS = {extension:3, builtin:2, fallback:1}` 的 `enter/leave`
 *   （`inForce`/`shadowed`，`:109181`）——Better Sidebar 用 `extension` 接管 `files`。
 * · 控制器：`openTabIn(sessionId, kind, options)`（显式会话；`actionsFor(sessionId)` 不存在
 *   时静默 no-op）、`openTab(kind, options)`（只认**已上屏**会话，内部 `require()` 会抛
 *   `sidebarRight: no session surface is mounted`，`:70393`）。
 *   `placeTab` 的可选项只认 `paneId / replaceTab / revealIfOpened / preferNewPane / params`
 *   （`:61161` / `:59443`），没有"只留一个页签"的开关。
 * · 上屏会话：`actions.setExpanded(sessionId, true)`（ExpandButton 同一条 store 动作）；
 *   `openDockTab` 之前必须先让会话在 WebUI 里被 adopt（`adopted` 由会话视图订阅填充，
 *   `:57555`），否则 `actionsFor` 永远 undefined。
 * · 会话绑定沿用既有交接口：`__DSHM_OPEN_WORKSPACE_SESSION__`（
 *   `tools/pack-core.mjs:4929` 给 `dsh-client-ui-workspace` 打的 `openById`），
 *   它对 `sessions.list` / `archivedSessionIds` / 子智能体地址做前置校验。
 * · 上游 DOM 锚点（CSS 只认这些，不认哈希类名）：
 *   面板 `[data-sidebar-right-panel][data-sidebar-right-session="<id>"]`
 *   （`data-sidebar-right-panel` 值是 `push|fullscreen`，展开时另有 `data-sidebar-right-open`）；
 *   页签体 `[data-sidebar-right-tab="<occurrence>"]`；帧 `div:has(> [data-shell-bottom])`。
 *   `RightbarRoot` 只为 `views` 里的会话渲染（`visible = panelInfo.activePanelId === null`）。
 *
 * ── 纪律 ──────────────────────────────────────────────────────────
 * · 不注册 `settings.section`、不改上游插件、不重画页签正文。
 * · 非显式模式零副作用；`settings` 模式行为与本轮之前逐字节等价。
 * · 所有订阅与定时器都在 `ctx.effect` 的清理里撤掉，不留全局残留。
 *
 * @module dshm-native-plugin-surface/client
 */

/** 本插件的模块 id / 包名（样式登记与摘除按它精确匹配）。 */
const PKG = '@deepseek-ai/dshm-native-plugin-surface';

/**
 * 样式标签的登记 id。
 * 摘除按 `style[data-plugin=<模块 id>]` 精确匹配
 * （`@deepseek-ai/dsh-client-modules/lib/client.js:194-197` 的 removeOwnedStyles），
 * 所以 `data-plugin` 必须写成包名，不能写模块 id。
 */
const CSS_TAG = PKG + '/NativePluginSurface.module.css';

/** React.createElement 的短名（本文件不 require react/jsx-runtime，与仓内既有插件一致）。 */
const jsx = React.createElement;

/** 原生在 document start 写入模式的全局名（原生侧同一个字面量）。 */
const MODE_GLOBAL = '__DSHM_NATIVE_PLUGIN_SURFACE_MODE__';

/** 原生在 document start 写入目标会话 id 的全局名（仅右坞模式读）。 */
const SESSION_GLOBAL = '__DSHM_NATIVE_PLUGIN_SURFACE_SESSION_ID__';

/** 既有会话交接口（`dsh-client-ui-workspace` 的 ArkUI 补丁）。 */
const OPEN_SESSION_GLOBAL = '__DSHM_OPEN_WORKSPACE_SESSION__';

/** 原生读取快照、调用选择的桥对象名。 */
const SURFACE_GLOBAL = '__DSHM_NATIVE_PLUGIN_SURFACE__';

/**
 * 原生侧用自己的外壳（ArkUI 标题栏/返回/分区导航，或坞页签）包住这个 WebView，
 * 所以本插件在文档根上打一个属性，CSS 据此只放行正文、收起 dsh 自己的列。
 */
const MODE_ATTR = 'data-dshm-native-plugin-surface';

/** 本插件独占的 main 面板 key（ctx.layout.selectPanel 的入参，也是 slots 的 keyed key）。 */
const MAIN_KEY = 'dshm-native-plugin-surface';

/** `settings.section` 槽位名（官方契约名）。 */
const SECTION_SLOT = 'settings.section';

/** 官方分区页 Factory 名（由 ui-settings-general 注册，本插件只渲染）。 */
const SECTION_VIEW_FACTORY = 'settings.section.view';

/** 载体一：原生设置页。 */
const MODE_SETTINGS = 'settings';

/** 载体二：原生右侧坞页签（只显示上游 `rightbar`）。 */
const MODE_RIGHT_DOCK = 'right-dock';

/** 右坞：上游面板的 DOM 锚点（属性名，值见 module 文档）。 */
const PANEL_ATTR = 'data-sidebar-right-panel';
const PANEL_SESSION_ATTR = 'data-sidebar-right-session';

/** 右坞：绑定会话的有界等待（首帧时 WebUI 可能还没 adopt 这条会话）。 */
const BIND_INTERVAL_MS = 250;
const BIND_TIMEOUT_MS = 15000;

/** 右坞：页签打开后等面板真正上屏的有界复查。 */
const SETTLE_INTERVAL_MS = 200;
const SETTLE_BUDGET = 12;

/** 当前生效模式（apply 时定；仅用于标签/诊断，不参与判定）。 */
let activeMode = '';

/**
 * 设置面的可见状态。原生拿到的 `snapshot()` 就是它的结构化投影。
 * `catalog` 只存 `{id,label}`（原生只认这两个字段）。
 */
const state = {
	ready: false,
	selected: '',
	closeRequested: false,
	catalog: []
};

/**
 * 右坞面的状态。`tabs` 是注册表的 in-force 页签（`{id:kind,label}`），
 * `selected` 是**kind**（原生按 kind 选页签，不按 definition id）。
 */
const dock = {
	sessionId: '',
	opened: false,
	bound: false,
	ready: false,
	selected: '',
	tabs: [],
	error: ''
};

/** 订阅者（React 正文 + 不需要其它消费者；原生走轮询/native 回调）。 */
const listeners = new Set();

/** 广播一次变更（同步；订阅者自己吞错，不让一个坏订阅拖垮台账同步）。 */
function notify() {
	for (const listener of Array.from(listeners)) {
		try {
			listener();
		} catch (error) {
			/* 单个订阅者炸了不影响其余订阅者与状态本身 */
		}
	}
}

/** 订阅状态变更。@returns 退订函数。 */
function subscribe(listener) {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

/** 读原生写入的模式；没有就返回空串（⇒ 不进入本插件）。 */
function readMode() {
	try {
		const value = globalThis[MODE_GLOBAL];
		return typeof value === 'string' ? value : '';
	} catch (error) {
		return '';
	}
}

/** 读原生写入的目标会话 id（右坞模式）。 */
function readSessionId() {
	try {
		const value = globalThis[SESSION_GLOBAL];
		return typeof value === 'string' ? value : '';
	} catch (error) {
		return '';
	}
}

/** 解析一个 list 槽位的 label（可能是 thunk：官方按 locale 重新求值）。 */
function resolveLabel(entry) {
	const label = entry !== null && entry !== undefined && entry.options !== undefined
		? entry.options.label
		: undefined;
	if (typeof label === 'function') {
		try {
			const value = label();
			return typeof value === 'string' ? value : '';
		} catch (error) {
			return '';
		}
	}
	return typeof label === 'string' ? label : '';
}

/**
 * 从槽位台账现读分区目录。
 *
 * 与官方设置外壳的投影逐条对齐（ui-settings-general src/client/index.ts:208-224）：
 * 用 `entries()`（不是 `entriesOfSlot()`）、丢掉没有 id 的条目、按 `order` 升序
 * （JS `sort` 稳定 ⇒ 同 order 保持注册顺序）、label 现解析。
 *
 * 没有包名白名单：第三方插件的 `settings.section` 注册与内置分区完全同构，
 * `options.module` 不参与筛选。
 *
 * @param ctx - 客户端根上下文。
 * @returns `[{id, label}]`（原生契约字段，不含 order）。
 */
function readCatalog(ctx) {
	let entries = [];
	try {
		entries = ctx.slots.entries(SECTION_SLOT) || [];
	} catch (error) {
		entries = [];
	}
	const rows = [];
	for (const entry of entries) {
		const options = entry !== null && entry !== undefined ? entry.options : undefined;
		const id = options !== undefined && typeof options.id === 'string' ? options.id : '';
		if (id.length === 0) continue;
		const order = options !== undefined && typeof options.order === 'number' ? options.order : 0;
		rows.push({ id, order, label: resolveLabel(entry) });
	}
	rows.sort((left, right) => left.order - right.order);
	return rows.map((row) => ({ id: row.id, label: row.label }));
}

/** 目录是否等价（id+label；原生只关心这两个字段，避免无意义的 notify）。 */
function sameCatalog(left, right) {
	if (left.length !== right.length) return false;
	for (let index = 0; index < left.length; index += 1) {
		if (left[index].id !== right[index].id || left[index].label !== right[index].label) return false;
	}
	return true;
}

/**
 * 重扫目录并维护选择：**初始选择＝第一条可选项**；选中的 id 消失时回到第一条。
 * @param ctx - 客户端根上下文。
 */
function syncCatalog(ctx) {
	const next = readCatalog(ctx);
	const catalogChanged = !sameCatalog(state.catalog, next);
	if (catalogChanged) state.catalog = next;
	const first = next.length > 0 ? next[0].id : '';
	let selectionChanged = false;
	if (state.selected.length === 0 || !next.some((row) => row.id === state.selected)) {
		if (state.selected !== first) {
			state.selected = first;
			selectionChanged = true;
		}
	}
	if (catalogChanged || selectionChanged) notify();
}

/**
 * 把本插件的 main 面板切到前台。
 *
 * `ctx.layout.selectPanel` 对未注册 key 抛错（service.ts:72-80）。注册失败/布局未就位时
 * 静默放弃：正文不挂载，`snapshot().ready` 保持 false，原生据此可判定"这次没起来"。
 * @param ctx - 客户端根上下文。
 */
function ensurePanel(ctx) {
	try {
		const layout = ctx.layout;
		if (layout !== null && layout !== undefined && typeof layout.selectPanel === 'function') {
			layout.selectPanel(MAIN_KEY);
		}
	} catch (error) {
		/* 见上：不阻断，ready 保持 false */
	}
}

/**
 * 原生读取的状态快照（每次现造普通对象，JSON 友好；不要让原生持有内部引用）。
 * 设置模式：`{ready, sections:[{id,label}], selected, closeRequested}`。
 * @returns 快照对象。
 */
function snapshot() {
	return {
		mode: MODE_SETTINGS,
		ready: state.ready === true,
		sections: state.catalog.map((row) => ({ id: row.id, label: row.label })),
		selected: state.selected,
		closeRequested: state.closeRequested === true
	};
}

/**
 * 建桥对象（设置模式）。`select(id)`：
 *   · 非字符串 / 空串 / 不在目录里 ⇒ `false`，状态不动（原生据此提示"没有这一页"）；
 *   · 命中 ⇒ 写选中、清 `closeRequested`（重新打开设置页时不会立刻被关掉）、
 *   确保面板在前台，返回 `true`。
 * @param ctx - 客户端根上下文。
 */
function makeBridge(ctx) {
	return {
		snapshot,
		select(id) {
			const target = typeof id === 'string' ? id : '';
			if (target.length === 0) return false;
			if (!state.catalog.some((row) => row.id === target)) return false;
			if (state.selected !== target) state.selected = target;
			if (state.closeRequested === true) state.closeRequested = false;
			ensurePanel(ctx);
			notify();
			return true;
		}
	};
}

/** 空态/缺页正文（分区被卸载、Factory 未注册、或一个分区都没有时仍要有可见交代）。 */
function emptyNode(id) {
	return jsx('div', {
		className: 'dshmNativeSurface_empty',
		'data-dshm-native-surface-empty': id.length > 0 ? id : 'none',
		children: jsx('p', {
			className: 'dshmNativeSurface_emptyText',
			children: id.length > 0
				? '这个设置分区暂时无法显示，请返回后重试。'
				: '还没有可用的设置分区。'
		})
	});
}

/**
 * 正文：官方 `settings.section.view` 的一次真实渲染。
 *
 * props 由框架给（`GlobalStandardProps` + `PropsRenderFactories`，slots client `:483-489`
 * 的 `FactoryComponentPropsOf` 对应的是 Factory 侧；main 组件拿到的是
 * `PropsRuntime<'main'>` + 全部 standard kit）。这里只用 `renderFactorySlot`。
 *
 * `close` 是 owner 交给分区的"离开设置页"动作（contract `:172-175`）。原生外壳的返回键
 * 不归本插件管；分区主动 close 时把它投影成 `closeRequested=true`，由原生决定怎么退。
 *
 * @param props - `{renderFactorySlot}`。
 * @returns 满视口的分区正文。
 */
function NativePluginSurfaceBody(props) {
	const [, bump] = React.useReducer((count) => count + 1, 0);

	React.useEffect(() => {
		const off = subscribe(() => { bump(); });
		// 第一次真正挂载才把 ready 置真：原生据此判断"WebView 里确实出画面了"。
		if (state.ready !== true) {
			state.ready = true;
			notify();
		}
		return off;
	}, []);

	const close = React.useCallback(() => {
		if (state.closeRequested === true) return;
		state.closeRequested = true;
		notify();
	}, []);

	const id = state.selected;
	let content = null;
	if (id.length > 0) {
		try {
			content = typeof props.renderFactorySlot === 'function'
				? props.renderFactorySlot(SECTION_VIEW_FACTORY, { id, close }, { fallback: emptyNode(id) })
				: emptyNode(id);
		} catch (error) {
			// 单个分区渲染抛错时退化成空态：不能让一处异常把整面打成空白且无解释。
			content = emptyNode(id);
		}
	} else {
		content = emptyNode('');
	}

	return jsx('div', {
		className: 'dshmNativeSurface_root',
		'data-dshm-native-surface-root': '',
		'data-dshm-native-surface-mode': activeMode,
		children: content
	});
}

/**
 * 右坞：把注册表的一条 definition 投影成 `{id:kind,label}`。
 *
 * `title` 是 `(address) => string`（地址由 `pageAddress(kind)`＝`sidebar://<kind>` 生成），
 * 也可能是普通字符串；解析失败退回 kind（原生至少要看到一个可点的名字）。
 *
 * @param definition - 注册表定义。
 * @param kind - 该定义的 kind。
 * @returns 标题串。
 */
function resolveTabLabel(definition, kind) {
	const title = definition !== null && definition !== undefined ? definition.title : undefined;
	if (typeof title === 'function') {
		try {
			const value = title('sidebar://' + kind);
			return typeof value === 'string' && value.length > 0 ? value : kind;
		} catch (error) {
			return kind;
		}
	}
	return typeof title === 'string' && title.length > 0 ? title : kind;
}

/**
 * 从 `ctx.sidebarRightTabs` 现读 in-force 页签目录。
 *
 * 只认注册表已经裁定过的 in-force 项（`entries()` 的产物），因此 Better Sidebar 用
 * `extension` 接管 `files` 之后，这里给出的就是**接管者**的 `kind`，不需要包名白名单。
 *
 * @param ctx - 客户端根上下文。
 * @returns `[{id:kind,label}]`。
 */
function readDockTabs(ctx) {
	const registry = ctx.sidebarRightTabs;
	if (registry === null || registry === undefined || typeof registry.entries !== 'function') return [];
	let entries = [];
	try {
		entries = registry.entries() || [];
	} catch (error) {
		return [];
	}
	const rows = [];
	const seen = new Set();
	for (const entry of entries) {
		// 注册表给的是 definition；兼容 `{definition}` 形态，避免上游包装层变化即失效。
		const definition = entry !== null && entry !== undefined && entry.definition !== undefined
			? entry.definition
			: entry;
		const kind = definition !== null && definition !== undefined && typeof definition.kind === 'string'
			? definition.kind
			: '';
		if (kind.length === 0 || seen.has(kind)) continue;
		seen.add(kind);
		rows.push({ id: kind, label: resolveTabLabel(definition, kind) });
	}
	return rows;
}

/** 重扫右坞页签目录；选中的 kind 消失时回落到第一条（与设置模式同语义）。 */
function syncDock(ctx) {
	const next = readDockTabs(ctx);
	let changed = !sameCatalog(dock.tabs, next);
	if (changed) dock.tabs = next;
	const first = next.length > 0 ? next[0].id : '';
	if (dock.selected.length === 0 || !next.some((row) => row.id === dock.selected)) {
		if (dock.selected !== first) {
			dock.selected = first;
			changed = true;
		}
	}
	if (changed) notify();
}

/** 目标会话是否已被本页 adopt（`actionsFor` 只在 adopted 里有值时返回）。 */
function dockActions(ctx, sessionId) {
	const controller = ctx.sidebarRight;
	if (controller === null || controller === undefined || typeof controller.actionsFor !== 'function') return undefined;
	try {
		return controller.actionsFor(sessionId);
	} catch (error) {
		return undefined;
	}
}

/**
 * 让目标会话在 WebUI 里上屏（既有交接口）。
 *
 * 成功后停止重试：`__DSHM_OPEN_WORKSPACE_SESSION__` 会对会话 id / 归档 / 子智能体地址做校验，
 * 失败返回 false；之后由有界等待观察 `actionsFor` 是否就位。
 * @param sessionId - 目标会话 id。
 * @returns 是否报告成功。
 */
function openSessionOnce(sessionId) {
	try {
		const open = globalThis[OPEN_SESSION_GLOBAL];
		if (typeof open !== 'function') return false;
		return open(sessionId) === true;
	} catch (error) {
		return false;
	}
}

/**
 * 打开（并聚焦）注册表里的一个页签。
 *
 * 用 `openTabIn(sessionId, kind, options)`：它先看 `actionsFor(sessionId)`，不存在就 no-op，
 * **不会**像 `openTab()` 那样在没上屏会话时抛错。可选字段只传上游认的那几个
 * （`paneId / replaceTab / revealIfOpened / preferNewPane / params`），这里不传任何
 * "清空其它页签"的私有选项 —— 保留上游自己的坞布局语义。
 *
 * @param ctx - 客户端根上下文。
 * @param kind - 页签 kind。
 * @returns 是否成功发起。
 */
function openDockTab(ctx, kind) {
	const controller = ctx.sidebarRight;
	const registry = ctx.sidebarRightTabs;
	if (controller === null || controller === undefined) return false;
	if (dock.sessionId.length === 0 || kind.length === 0) return false;
	if (registry === null || registry === undefined || typeof registry.get !== 'function') return false;
	let definition;
	try {
		definition = registry.get(kind);
	} catch (error) {
		return false;
	}
	if (definition === undefined) return false;
	const actions = dockActions(ctx, dock.sessionId);
	if (actions === undefined) return false;
	// 面板在收起态时不渲染正文（translateX + aria-hidden），先展开再开页签。
	try {
		if (typeof actions.setExpanded === 'function') actions.setExpanded(dock.sessionId, true);
	} catch (error) { /* 展开失败也要继续：若本就展开则无影响 */ }
	try {
		if (typeof controller.openTabIn === 'function') {
			controller.openTabIn(dock.sessionId, kind, {});
			return true;
		}
		// 兜底：`openTab` 只认已上屏会话，`dockActions` 已经证明这条会话被 adopt。
		if (typeof controller.openTab === 'function') {
			controller.openTab(kind, {});
			return true;
		}
	} catch (error) {
		return false;
	}
	return false;
}

/**
 * 右坞面板是否已上屏（上游 DOM 锚点，不认哈希类名）。
 * @param sessionId - 目标会话 id。
 * @returns 面板存在且属于该会话时为 true。
 */
function panelPresent(sessionId) {
	if (typeof document === 'undefined' || document === null || sessionId.length === 0) return false;
	let escaped = sessionId;
	try {
		if (typeof CSS !== 'undefined' && CSS !== null && typeof CSS.escape === 'function') {
			escaped = CSS.escape(sessionId);
		}
	} catch (error) { /* 没有 CSS.escape 就用原串：会话 id 是安全字符集 */ }
	try {
		const panel = document.querySelector(
			'[' + PANEL_ATTR + '][' + PANEL_SESSION_ATTR + '="' + escaped + '"]');
		return panel !== null;
	} catch (error) {
		return false;
	}
}

/** 右坞快照：与设置模式同字段（`sections` = 页签目录），另加会话/绑定诊断字段。 */
function dockSnapshot() {
	return {
		mode: MODE_RIGHT_DOCK,
		ready: dock.ready === true,
		sections: dock.tabs.map((row) => ({ id: row.id, label: row.label })),
		selected: dock.selected,
		closeRequested: false,
		sessionId: dock.sessionId,
		bound: dock.bound === true,
		error: dock.error
	};
}

/**
 * 右坞桥。`select(kind)`：
 *   · 空串 / 不在 in-force 目录 ⇒ `false`；
 *   · 命中 ⇒ 记选中、发起 `openTabIn`，返回 `true`（面板是否真上屏由 `ready` 表达）。
 * @param ctx - 客户端根上下文。
 */
function makeDockBridge(ctx) {
	return {
		snapshot: dockSnapshot,
		select(id) {
			const target = typeof id === 'string' ? id : '';
			if (target.length === 0) return false;
			if (!dock.tabs.some((row) => row.id === target)) return false;
			if (dock.selected !== target) dock.selected = target;
			openDockTab(ctx, target);
			notify();
			return true;
		}
	};
}

/**
 * 注入样式（只做一次；按包名登记，卸载时由 dsh-client-modules 精确摘除）。
 *
 * 【为什么这么写 CSS】
 * · 设置模式：`.dshmNativeSurface_root` 是 `position:fixed; inset:0`，z-index 80 ——
 *   高于框架里的抽屉侧栏（AppFrame.module.css:71）、dockkit（70）与拖拽手柄（11），
 *   低于**所有插件 portal**：Modal/Menu/Toast/Tooltip/ImageLightbox 都在 1000–1101
 *   （ui-primitives 各自 module.css），SettingsRoot 是 1000。
 *   ⇒ 弹层、菜单、输入法候选、toast 仍然画在本面之上、点得到。
 * · **不碰 body / #root / [data-shell-overlay]**：portal 目标仍是原处（不隐藏、不改
 *   pointer-events、不改 overflow），"preserve plugin portals/input" 就是这条。
 * · 只在"本面确实挂载"时才收起 dsh 自己的列：首帧/未选中时不动布局；收起的是与正文
 *   同级的列、底栏、leading 座、手柄、抽屉遮罩，`[data-shell-overlay]`（插件 portal
 *   的家）**显式排除**。
 * · 右坞模式：**不重画面板**，把上游 `[data-sidebar-right-panel]` 铺满视口并顶掉
 *   侧栏宽度变量（`--dsh-sidebar-right-panel-width` 是行内 style，故必须 `!important`
 *   才能盖过它），再收起同帧其它列。`transform:none` 兜住"收起态 translateX"。
 *   面板仍是上游那棵 React 树 ⇒ 页签体、菜单、拖拽、滚动全是原版。
 * · 帧的 class 是 CSS modules 哈希名，不能硬编码；用结构定位：
 *   `div:has(> [data-shell-bottom])` 唯一命中 AppFrame 的帧
 *   （AppFrame.tsx:336 无条件渲染 `[data-shell-bottom]`）。
 *
 * `:has()` 在 ArkWeb（Chromium 内核）可用；万一不支持也只是"少收几列"，
 * 因为固定层（z-index 80）已经盖住了它们。
 */
const CSS = [
	'.dshmNativeSurface_root{position:fixed;inset:0;z-index:80;box-sizing:border-box;display:flex;flex-direction:column;min-width:0;min-height:0;overflow-x:hidden;overflow-y:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;background:var(--dsw-alias-bg-base,#f5f6f8);color:var(--dsw-alias-label-primary,#1f2328);font-family:var(--dsw-font-family)}',
	'.dshmNativeSurface_root>*{flex:none;min-width:0}',
	'.dshmNativeSurface_empty{display:flex;flex:1 1 auto;min-height:0;align-items:center;justify-content:center;padding:24px;box-sizing:border-box;color:var(--dsw-alias-label-secondary,#6b7280);font-size:13px;line-height:20px;text-align:center}',
	'.dshmNativeSurface_emptyText{margin:0;max-width:32em}',
	'html[data-dshm-native-plugin-surface]{background:var(--dsw-alias-bg-base,#f5f6f8)}',
	// 框架的 shell.overlay（插件 toast/角标的家）在 AppFrame.module.css:392-399 是 z-index 20：
	// 本面 z-index 80 会盖住它。抬到 90 ⇒ 本面的正文不压住插件自己的浮层；该层本身
	// pointer-events:none，只有条目自己 opt-in，不会挡住分区里的输入。
	'html[data-dshm-native-plugin-surface] [data-shell-overlay]{z-index:90}',
	'html[data-dshm-native-plugin-surface]:has([data-dshm-native-surface-root]) div:has(> [data-shell-bottom]){grid-template-columns:0 minmax(0,1fr) 0!important}',
	'html[data-dshm-native-plugin-surface]:has([data-dshm-native-surface-root]) div:has(> [data-shell-bottom])>:not(:has([data-dshm-native-surface-root])):not([data-shell-overlay]){display:none!important}',
	// ── right-dock：让上游 rightbar 独占视口 ────────────────────────────
	'html[data-dshm-native-plugin-surface="right-dock"] [data-sidebar-right-panel]{position:fixed!important;inset:0!important;z-index:80!important;width:100vw!important;max-width:100vw!important;height:100%!important;--dsh-sidebar-right-panel-width:100vw!important;transform:none!important;visibility:visible!important;box-shadow:none!important;border-radius:0!important;background:var(--dsw-alias-bg-base,#f5f6f8);overscroll-behavior:contain}',
	'html[data-dshm-native-plugin-surface="right-dock"] [data-sidebar-right-panel]>*{min-width:0;width:100%}',
	'html[data-dshm-native-plugin-surface="right-dock"] div:has(> [data-shell-bottom])>:not(:has([data-sidebar-right-panel])):not([data-shell-overlay]){display:none!important}'
].join('');

/** 注入样式标签；已有同 id 标签就跳过（热重载/重复求值都安全）。 */
function installStyles() {
	if (typeof document === 'undefined' || document === null || !document.head) return;
	if (document.querySelector('style[data-plugin-css="' + CSS_TAG + '"]') !== null) return;
	const tag = document.createElement('style');
	tag.dataset.plugin = PKG;
	tag.dataset.pluginCss = CSS_TAG;
	tag.textContent = CSS;
	document.head.appendChild(tag);
}

/** 摘掉本插件注入的样式标签（只认自己登记的 id）。 */
function removeStyles() {
	if (typeof document === 'undefined' || document === null || !document.head) return;
	const tag = document.querySelector('style[data-plugin-css="' + CSS_TAG + '"]');
	if (tag === null) return;
	if (typeof tag.remove === 'function') tag.remove();
	else if (tag.parentNode) tag.parentNode.removeChild(tag);
}

/**
 * 设置模式（第一轮载体）：专用 main 面板 + 官方 `settings.section.view`。
 * 行为与上一轮逐字节等价，唯一的改动是搬进独立函数。
 * @param ctx - 客户端根上下文。
 */
function applySettingsMode(ctx) {
	activeMode = MODE_SETTINGS;

	installStyles();
	const bridge = makeBridge(ctx);

	// 模式入口：文档根属性、原生桥、目录订阅与初始选择。全部收在一个 effect 里，
	// 插件卸载（ctx 销毁）时原样撤掉，不留全局残留。
	ctx.effect(() => {
		const root = typeof document !== 'undefined' && document !== null ? document.documentElement : null;
		if (root !== null) root.setAttribute(MODE_ATTR, MODE_SETTINGS);
		const previous = globalThis[SURFACE_GLOBAL];
		globalThis[SURFACE_GLOBAL] = bridge;
		let offCatalog = () => {};
		let offLocale = () => {};
		try {
			if (ctx.slots && typeof ctx.slots.subscribe === 'function') {
				offCatalog = ctx.slots.subscribe(SECTION_SLOT, () => { syncCatalog(ctx); });
			}
		} catch (error) { /* 订阅失败：仍然用下面这一次同步结果兜底 */ }
		try {
			// label 可能是 locale thunk（官方 shell 同样订阅 locale 重扫，index.ts:226-233）
			if (ctx.locale && typeof ctx.locale.subscribe === 'function') {
				offLocale = ctx.locale.subscribe(() => { syncCatalog(ctx); });
			}
		} catch (error) { /* 同上 */ }
		syncCatalog(ctx);
		return () => {
			offCatalog();
			offLocale();
			if (globalThis[SURFACE_GLOBAL] === bridge) delete globalThis[SURFACE_GLOBAL];
			if (root !== null) root.removeAttribute(MODE_ATTR);
			// 卸载后不要把状态留给下一次：ready 必须重新由挂载置真
			state.ready = false;
			state.selected = '';
			state.closeRequested = false;
			state.catalog = [];
			removeStyles();
		};
	}, PKG + ': native surface mode entry');

	// 专用 main 面板：keyed 槽位 `main` 由 ui-layout 的 root 注册声明；
	// `slots.inject` 等声明就位后才注册，未声明时自己等待（registry.ts:228-290）。
	ctx.effect(() => ctx.slots.inject('main', () => {
		const dispose = ctx.slots.register({ name: 'main', key: MAIN_KEY }, NativePluginSurfaceBody);
		// 先注册、后 select：selectPanel 对未注册 key 抛错（service.ts:72-80）。
		ensurePanel(ctx);
		return () => { dispose(); };
	}), PKG + ': native surface main panel');
}

/**
 * 右坞模式（第二轮载体）：保持 WebUI 原页，只让上游 `rightbar` 显示。
 *
 * 顺序是硬的，不能反：
 *   1. 用既有交接口让目标会话在 WebUI 上屏（否则 `actionsFor` 永远 undefined，
 *      `openTabIn` 静默 no-op，`openTab` 直接抛 `no session surface is mounted`）；
 *   2. 有界等待会话被 adopt（首帧 30–60s 解包窗口之外通常 < 1s）；
 *   3. `actions.setExpanded(sessionId,true)` + `openTabIn(sessionId, kind)`；
 *   4. 有界复查 `[data-sidebar-right-panel][data-sidebar-right-session]` 上屏后才置 ready。
 * 任一环超时：`snapshot().error` 给出原因，`ready` 保持 false，定时器立刻停。
 *
 * @param ctx - 客户端根上下文。
 */
function applyRightDockMode(ctx) {
	activeMode = MODE_RIGHT_DOCK;
	dock.sessionId = readSessionId();

	installStyles();
	const bridge = makeDockBridge(ctx);

	ctx.effect(() => {
		const root = typeof document !== 'undefined' && document !== null ? document.documentElement : null;
		if (root !== null) root.setAttribute(MODE_ATTR, MODE_RIGHT_DOCK);
		globalThis[SURFACE_GLOBAL] = bridge;

		let bindTimer = -1;
		let settleTimer = -1;
		let settleLeft = 0;
		const deadline = Date.now() + BIND_TIMEOUT_MS;

		const stopBind = () => {
			if (bindTimer !== -1) { clearTimeout(bindTimer); bindTimer = -1; }
		};
		const stopSettle = () => {
			if (settleTimer !== -1) { clearTimeout(settleTimer); settleTimer = -1; }
			settleLeft = 0;
		};

		const refreshReady = () => {
			const present = dock.bound === true && panelPresent(dock.sessionId);
			if (dock.ready !== present) {
				dock.ready = present;
				if (present && dock.error === 'panel-not-visible') dock.error = '';
				notify();
			}
		};

		// 页签发起之后，面板要等 React 走完一轮才上屏：有界复查，不当场判定失败。
		const settle = () => {
			stopSettle();
			settleLeft = SETTLE_BUDGET;
			const step = () => {
				settleTimer = -1;
				refreshReady();
				if (settleLeft <= 0) {
					if (dock.ready !== true && dock.error.length === 0) {
						dock.error = 'panel-not-visible';
						notify();
					}
					return;
				}
				settleLeft -= 1;
				settleTimer = setTimeout(step, SETTLE_INTERVAL_MS);
			};
			settleTimer = setTimeout(step, SETTLE_INTERVAL_MS);
		};

		const bind = () => {
			bindTimer = -1;
			if (dock.sessionId.length === 0) {
				dock.error = 'missing-session';
				notify();
				return;
			}
			if (dock.bound) return;
			if (!dock.opened) {
				dock.opened = openSessionOnce(dock.sessionId);
			}
			if (dockActions(ctx, dock.sessionId) !== undefined) {
				dock.bound = true;
				dock.error = '';
				syncDock(ctx);
				if (openDockTab(ctx, dock.selected)) settle();
				else dock.error = 'tab-open-failed';
				notify();
				return;
			}
			if (Date.now() >= deadline) {
				dock.error = 'session-not-ready';
				notify();
				return;
			}
			bindTimer = setTimeout(bind, BIND_INTERVAL_MS);
		};

		let offTabs = () => {};
		try {
			if (ctx.sidebarRightTabs && typeof ctx.sidebarRightTabs.subscribe === 'function') {
				offTabs = ctx.sidebarRightTabs.subscribe(() => {
					syncDock(ctx);
					// 注册表变化（插件 `sync()` 重注册、接管者更替）不自动换页签：
					// 原生只按 snapshot 里的目录重选，避免把用户的 kind 抢走。
					refreshReady();
				});
			}
		} catch (error) { /* 订阅失败：下面这次同步兜底 */ }
		let offLocale = () => {};
		try {
			// title 可能是 locale thunk（选项取自注册表定义，解析时机同设置模式）。
			if (ctx.locale && typeof ctx.locale.subscribe === 'function') {
				offLocale = ctx.locale.subscribe(() => { syncDock(ctx); });
			}
		} catch (error) { /* 同上 */ }

		syncDock(ctx);
		bind();

		return () => {
			stopBind();
			stopSettle();
			offTabs();
			offLocale();
			if (globalThis[SURFACE_GLOBAL] === bridge) delete globalThis[SURFACE_GLOBAL];
			if (root !== null) root.removeAttribute(MODE_ATTR);
			dock.sessionId = '';
			dock.opened = false;
			dock.bound = false;
			dock.ready = false;
			dock.selected = '';
			dock.tabs = [];
			dock.error = '';
			removeStyles();
		};
	}, PKG + ': native right dock entry');
}

/**
 * 插件入口（浏览器半边）。
 *
 * **只有显式模式**才做任何事：原生在 document start 写入
 * `globalThis.__DSHM_NATIVE_PLUGIN_SURFACE_MODE__`：
 *   · `"settings"`    → 原生设置页正文（注册专用 main 面板）；
 *   · `"right-dock"`  → 原生右坞页签（不换页，只显示上游 `rightbar`），
 *                       另读 `__DSHM_NATIVE_PLUGIN_SURFACE_SESSION_ID__`。
 * 其它情况（含桌面网页）立即 return —— 零注册、零副作用。
 *
 * @param ctx - 客户端根上下文。
 */
function apply(ctx) {
	const mode = readMode();
	if (mode === MODE_SETTINGS) {
		applySettingsMode(ctx);
		return;
	}
	if (mode === MODE_RIGHT_DOCK) {
		applyRightDockMode(ctx);
	}
}

/** 声明依赖的客户端服务（由 dsh 的 client 加载器注入）。 */
const inject = ['slots', 'layout', 'locale', 'sidebarRight', 'sidebarRightTabs'];

		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	}
});
