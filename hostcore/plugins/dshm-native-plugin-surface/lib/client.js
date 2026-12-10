window.__ModuleLoader__.load({
	id: "@deepseek-ai/dshm-native-plugin-surface",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let React = require("react");

/**
 * DSHM 端侧的 **原生设置页插件面** —— 浏览器半边（嵌入在原生设置页的 WebView 里）。
 *
 * ── 它解决什么问题 ──────────────────────────────────────────────────
 * 官方设置页的分区（`settings.section`）本来就是插件槽位（第三方分区与内置分区同构），
 * 但官方那一套外壳（侧栏 + 设置弹窗 + 导航）属于 dsh 的 Web 壳。端侧的用户想要
 * **原生设置页**（ArkUI 外壳：标题栏、返回、分区导航），正文仍必须是官方 React 渲染的
 * 真分区 —— 不重画、不仿写。
 *
 * 本插件就是那座桥：
 *   · 原生在 document start 写入 `globalThis.__DSHM_NATIVE_PLUGIN_SURFACE_MODE__ = "settings"`；
 *   · 本插件在该模式下注册一个**专用 main 面板**（`ctx.slots.register({name:"main",key})`），
 *     并用 `ctx.layout.selectPanel(key)` 把它切到前台 ⇒ WebView 的整块视口只剩本插件正文；
 *   · 正文用框架注入的 `renderFactorySlot` 渲染**官方** `settings.section.view`
 *     （`{id, close}`），即 dsh 自己那套分区 React 组件；
 *   · 分区目录（id/label）从**槽位台账**现读：`ctx.slots.entries("settings.section")`
 *     + `options.label`（可能是 locale thunk）⇒ 第三方分区自动出现，**没有包名白名单**；
 *   · 原生经 `window.__DSHM_NATIVE_PLUGIN_SURFACE__` 读 `snapshot()`、调 `select(id)`。
 *
 * ── 核实的官方契约（本机 alpha.3，dist/core/work/dsh-core-0.2.3-alpha.3+dshm.28）────
 * · `main` 是 keyed 槽位：`@deepseek-ai/dsh-client-ui-layout/src/client/index.ts:75`
 *   `'main': { kind: 'keyed'; scope: 'root' }`；由同一处的 root 注册声明（`:197-210`）。
 *   keyed 注册必须带 `key`：`@deepseek-ai/dsh-client-ui-slots/src/client/index.ts:1286-1288`。
 * · 框架只渲染"被选中的 key"：
 *   `.../dsh-client-ui-layout/src/client/AppFrame.tsx:55-59`
 *   `renderSlot('main', {}, { entryKey: panelId ?? 'conversation' })`
 *   ⇒ 不 select，本插件正文不会挂载。
 * · 选中入口 `ctx.layout.selectPanel(panelId)`：
 *   `.../dsh-client-ui-layout/src/client/service.ts:36` / `:72-80`；未注册的 key 抛错
 *   （所以顺序必须是"先注册、后 select"）。
 * · `settings.section` 是 root 作用域的 list 槽位，注册必须带 `id`：
 *   `.../dsh-client-ui-settings/src/client/contract/slots.ts:80`；
 *   `.../dsh-client-ui-slots/src/client/index.ts:1294-1298`（list 无 id 直接抛）。
 *   它的语义（`id` / `order` / `label`，label 可是 thunk）见 contract `:66-80`、
 *   `:172-175`（owner 只收到 `close`）。
 * · 官方怎么投影目录（本插件逐条对齐）：
 *   `.../dsh-client-ui-settings-general/src/client/index.ts:208-224`
 *   —— `ctx.slots.entries('settings.section')` → `{id, order, label: resolveSlotLabel(...)}`
 *   → `sort(order)`；locale 变更也重扫（label 是 thunk）。
 * · 官方怎么把一页渲染出来：
 *   `.../dsh-client-ui-settings-general/src/client/SettingsSectionView.tsx:12-14`
 *   `renderSlot('settings.section', { close }, { only: id })`；
 *   该 Factory 由 `.../dsh-client-ui-settings-general/src/client/index.ts:314-317` 注册，
 *   子槽位声明挂在 Factory 上（`:316`）。**本插件不重复注册它**（重复注册会抛
 *   `slot factory "settings.section.view" already has a definition`，
 *   `.../dsh-client-ui-slots/src/client/index.ts:1092-1094`）。
 * · `renderFactorySlot` 是框架注入的通用能力：
 *   `.../dsh-client-ui-slots/src/client/index.ts:522-529`（签名）
 *   `:531-534`（`PropsRenderFactories`，每个 renderer 组件都拿到）。
 * · 台账读取/订阅：`.../dsh-client-ui-renderer/src/client/registry.ts:422 entries()`、
 *   `:481 subscribe()`、`:228 inject()`、`:490 getVersion()`。
 *
 * ── 纪律 ──────────────────────────────────────────────────────────
 * · **不注册任何 settings.section**：本插件只显示别人注册的分区，自己不当分区。
 * · **不改上游 dsh、不动 profile、不碰仓外目录**；`apply()` 不联网、不建文件。
 * · **非显式模式零副作用**：没有 `__DSHM_NATIVE_PLUGIN_SURFACE_MODE__`（或不是
 *   `"settings"`）时，`apply()` 立即 return —— 不注册槽位、不注入样式、不写 DOM、
 *   不定义全局桥。网页版 dsh 与普通壳完全看不到本插件。
 * · **不吞错**：`ctx.slots.inject('main', …)` 的声明还不存在时由它自己等待
 *   （`:228-290`），本插件不做轮询、不做 try-until。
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

/** 原生读取快照、调用选择的桥对象名。 */
const SURFACE_GLOBAL = '__DSHM_NATIVE_PLUGIN_SURFACE__';

/**
 * 原生侧用自己的外壳（ArkUI 标题栏/返回/分区导航）包住这个 WebView，
 * 所以本插件在文档根上打一个属性，CSS 据此只放行正文、收起 dsh 自己的列。
 */
const MODE_ATTR = 'data-dshm-native-plugin-surface';

/** 本插件独占的 main 面板 key（ctx.layout.selectPanel 的入参，也是 slots 的 keyed key）。 */
const MAIN_KEY = 'dshm-native-plugin-surface';

/** `settings.section` 槽位名（官方契约名）。 */
const SECTION_SLOT = 'settings.section';

/** 官方分区页 Factory 名（由 ui-settings-general 注册，本插件只渲染）。 */
const SECTION_VIEW_FACTORY = 'settings.section.view';

/** 唯一支持的模式："settings"（第一个载体＝原生设置页）。 */
const MODE_SETTINGS = 'settings';

/** 当前生效模式（apply 时定；仅用于标签/诊断，不参与判定）。 */
let activeMode = '';

/**
 * 面（surface）的可见状态。原生拿到的 `snapshot()` 就是它的结构化投影。
 * `catalog` 只存 `{id,label}`（原生只认这两个字段）。
 */
const state = {
	ready: false,
	selected: '',
	closeRequested: false,
	catalog: []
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
 * @returns `{ready, sections:[{id,label}], selected, closeRequested}`
 */
function snapshot() {
	return {
		ready: state.ready === true,
		sections: state.catalog.map((row) => ({ id: row.id, label: row.label })),
		selected: state.selected,
		closeRequested: state.closeRequested === true
	};
}

/**
 * 建桥对象。`select(id)`：
 *   · 非字符串 / 空串 / 不在目录里 ⇒ `false`，状态不动（原生据此提示"没有这一页"）；
 *   · 命中 ⇒ 写选中、清 `closeRequested`（重新打开设置页时不会立刻被关掉）、
 *     确保面板在前台，返回 `true`。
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
 * 注入样式（只做一次；按包名登记，卸载时由 dsh-client-modules 精确摘除）。
 *
 * 【为什么这么写 CSS】
 * · 原生外壳拥有标题栏/返回/导航，所以正文必须**独占 WebView 视口**：
 *   `.dshmNativeSurface_root` 是 `position:fixed; inset:0`，z-index 80 ——
 *   高于框架里的抽屉侧栏（AppFrame.module.css:71）、dockkit（70）与拖拽手柄（11），
 *   低于**所有插件 portal**：Modal/Menu/Toast/Tooltip/ImageLightbox 都在 1000–1101
 *   （ui-primitives 各自 module.css），SettingsRoot 是 1000。
 *   ⇒ 弹层、菜单、输入法候选、toast 仍然画在本面之上、点得到。
 * · **不碰 body / #root / [data-shell-overlay]**：portal 目标仍是原处（不隐藏、不改
 *   pointer-events、不改 overflow），"preserve plugin portals/input" 就是这条。
 * · 只在"本面确实挂载"（`:has([data-dshm-native-surface-root])`）时才收起 dsh 自己的列：
 *   首帧/未选中时不动布局；收起的是与正文同级的列、底栏、leading 座、手柄、抽屉遮罩，
 *   `[data-shell-overlay]`（插件 portal 的家）**显式排除**。
 * · 帧的 class 是 CSS modules 哈希名，不能硬编码；用结构定位：
 *   `div:has(> [data-shell-bottom])` 唯一命中 AppFrame 的帧
 *   （AppFrame.tsx:336 无条件渲染 `[data-shell-bottom]`）。
 *
 * `:has()` 在 ArkWeb（Chromium 内核）可用；万一不支持也只是"少收几列"，
 * 因为正文的 fixed 层（z-index 80）已经盖住了它们。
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
	'html[data-dshm-native-plugin-surface]:has([data-dshm-native-surface-root]) div:has(> [data-shell-bottom])>:not(:has([data-dshm-native-surface-root])):not([data-shell-overlay]){display:none!important}'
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

/**
 * 插件入口（浏览器半边）。
 *
 * **只有显式模式**才做任何事：原生在 document start 写入
 * `globalThis.__DSHM_NATIVE_PLUGIN_SURFACE_MODE__ = "settings"`。
 * 其它情况（含桌面网页）立即 return —— 零注册、零副作用。
 *
 * @param ctx - 客户端根上下文。
 */
function apply(ctx) {
	const mode = readMode();
	if (mode !== MODE_SETTINGS) return;
	activeMode = mode;

	installStyles();
	const bridge = makeBridge(ctx);

	// 模式入口：文档根属性、原生桥、目录订阅与初始选择。全部收在一个 effect 里，
	// 插件卸载（ctx 销毁）时原样撤掉，不留全局残留。
	ctx.effect(() => {
		const root = typeof document !== 'undefined' && document !== null ? document.documentElement : null;
		if (root !== null) root.setAttribute(MODE_ATTR, mode);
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

/** 声明依赖的客户端服务（由 dsh 的 client 加载器注入）。 */
const inject = ['slots', 'layout'];

		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	}
});
