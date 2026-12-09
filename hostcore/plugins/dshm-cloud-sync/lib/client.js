window.__ModuleLoader__.load({
	id: "@deepseek-ai/dshm-cloud-sync",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let React = require("react");

		/* ── 以下为 src/client.src.js 的逐字内容（由 tools/gen-cloud-sync-client.mjs 生成，勿手改）── */
/**
 * DSHM 云同步插件 —— 浏览器半边（**官方设置里的「云同步」分区**，docs/319）。
 *
 * ── 为什么做成插件（而不是再注一次 DOM）────────────────────────────────
 * 前四版入口在手持档全部失败（见 docs/311/315/316/317/318）：
 * 顶栏菜单（手机无顶栏）、账号菜单注入（手机不可达）、手持浮钮（真机未见）、
 * DOM 注入设置面板（PC 有、手机被 React 重渲染冲掉）。
 *
 * 用户裁决（2026-10-30）：「那就按插件的形式去做，只是直接内置而已」。
 * 插件走官方 `settings.section` 槽位注册，分区由**官方** React 渲染：
 * 与「通用设置 / 内置插件」等分区同构 ⇒ 不存在"被冲掉"或"样式对不齐"。
 *
 * ── 这一版做到了什么（第二步：可交互）────────────────────────────────
 * 第一步（只读四行）已证明"分区出得来"；本版把它做成**完整功能面**：
 *   · 华为账号：登录 / 退出；
 *   · 云服务：开关、[上传]、[拉取并导入]；
 *   · 当前任务：阶段 + 进度条 + 成功/失败/跳过（三段任务分开显示）；
 *   · 同步内容：会话/附件、技能、插件清单的真实计数；
 *   · 插件恢复：入口（逐项勾选落到原生面板，见下）。
 *
 * ── 登录**不再跳任何界面**（2026-10-31，docs/323）──────────────────────
 * 旧版点「登录」由桥打开原生面板，再在面板里完成授权 —— 用户明确反对这种"二级菜单"
 * 与前后 UI 割裂（docs/322）。现在登录走 `silentSignIn()`（`forceLogin:false` 的静默授权）：
 * 壳在**当前进程内**直接取 UnionID，成功与否经 `cloudSyncState()` 回流到这张分区，
 * 网页侧只负责发一次 `login` 动作，**不产生任何新界面**。
 *
 * 仍会落到原生面板的只有**插件恢复**（要逐项多选，官方分区没有现成的多选控件）。
 *
 * ── 数据从哪来 ────────────────────────────────────────────────────────
 * 能力 `cloudSyncState`（`__DSHM_COMPAT__.call`）—— 同步返回一段 JSON；
 * 动作走能力 `cloudSyncAction(action)` —— 同步受理，结果回流到状态里
 * （长任务不可能同步返回；插件每秒轮询状态，任务结束自然可见）。
 * 桥未就位时显示"尚未就绪"，**不编造状态**（docs/313 §12.3「不得假成功」）。
 *
 * @module dshm-cloud-sync/client
 */

/** 本插件的模块 id / 包名（样式登记与摘除按它精确匹配）。 */
const PKG = '@deepseek-ai/dshm-cloud-sync';

/** 样式标签的登记 id（`<style data-plugin-css=…>`，与官方插件的登记口径一致）。 */
const CSS_TAG = PKG + '/CloudSync.module.css';

/** React.createElement 的短名（分区由官方 React 渲染；本文件不直接 require react/jsx-runtime）。 */
const jsx = React.createElement;

/** locale 命名空间（本插件自有，避免与上游撞名）。 */
const NS = 'settings.cloudsync';

/**
 * 两份扁平字典（与 office-system-preview 同风格：小写点分 key、中文不当 key）。
 *
 * 占位用花括号名（`{count}` / `{size}` / `{time}` / `{label}`），由下面的
 * `fillParams` 在运行时替换；未替换到的占位保持原样（不吞字、不编造）。
 */
const zh = {
	'section.title': '云同步',
	'section.notReady': '云同步尚未就绪（原生桥未挂载）。',

	'account.group': '华为账号',
	'account.signedOut': '未登录',
	'account.signedOutHint': '登录后，换到另一台设备用同一个华为账号即可拉取并导入，继续之前的工作。',
	'account.expired': '需重新登录',
	'account.login': '登录华为账号',
	'account.loginOk': '已打开登录面板',
	'account.signedIn': '已登录',
	'account.label': '华为账号 {label}',
	'account.logout': '退出登录',
	'account.logoutOk': '已退出华为账号',
	'account.defaultName': '华为账号用户',

	'cloud.service': '云服务',
	'cloud.detecting': '尚未检测',
	'cloud.undetected': '未检测',

	'sync.group': '云同步',
	'sync.enable': '开启云同步',
	'sync.onHint': '数据变更后可同步到云端',
	'sync.offHint': '关闭后仅在本机保存，不会上传',
	'sync.on': '已开启',
	'sync.off': '已关闭',
	'sync.last': '最近一次：{time}',
	'sync.never': '还没有同步过',

	'action.busy': '进行中…',
	'action.upload': '上传本机数据',
	'action.pull': '拉取并导入',
	'action.restore': '从云端恢复插件',
	'action.restoreOk': '已打开插件恢复',
	'action.notAccepted': '操作未受理',
	'action.retry': '重试上次任务',
	'action.cancel': '取消当前任务',

	'content.group': '同步内容',
	'content.sessions': '会话记录与附件',
	'content.sessionsHint': '会话记录与附件会随华为账号同步',
	'content.skills': '技能',
	'content.skillsHint': '技能文件（体积小，随账号走）',
	'content.plugins': '插件清单',
	'content.pending': '{count} 个 · {size}',
	'content.notInstalled': '未安装',
	'content.count': '{count} 个',

	'plugin.none': '本机没有安装用户插件',
	'plugin.gitSuffix': '（GitHub）',
	'plugin.more': '…另有 {count} 个',

	'unit.never': '尚未同步',
	'unit.synced': '同步表 {count} 项 · {size}',

	'progress.fallback': '同步进度',
	'progress.success': '成功 {count}',
	'progress.prepared': '本地已准备 {count}',
	'progress.failed': '失败 {count}',
	'progress.skipped': '跳过 {count}',

	'scope.head': '将同步这些内容',
	'scope.yes.sessions': '会话记录与附件',
	'scope.yes.skills': '技能',
	'scope.yes.plugins': '插件清单（只记安装地址）',
	'scope.no.runtime': '核心运行库与缓存',
	'scope.no.credentials': '账号凭据与授权码',
	'scope.no.paths': '本机绝对路径',

	'task.phase.scan': '扫描',
	'task.phase.stage_file': '准备文件',
	'task.phase.write_db': '写入同步表',
	'task.phase.cloud_sync': '云端同步',
	'task.phase.verify': '核对',
	'task.phase.discover': '发现变更',
	'task.phase.fetch_meta': '取元数据',
	'task.phase.fetch_asset': '下载内容',
	'task.phase.ready': '待导入',
	'task.phase.map_workspace': '映射工作区',
	'task.phase.stage': '暂存',
	'task.phase.commit': '落位',
	'task.phase.verify_usable': '可用性验收',
	'task.phase.done': '完成',
	'task.phase.failed': '失败，可重试',

	'task.title.upload': '上传进度',
	'task.title.pull': '拉取进度',
	'task.title.import': '导入进度',
	'task.title.plugins': '插件安装',
	'task.title.uploadLocal': '本地处理进度（云端结果见下方）',
	'task.title.fallback': '同步进度',

	'bridge.notReady': '原生桥未就绪',
	'bridge.actionFailed': '动作调用失败',
	'bridge.noReply': '原生侧没有回执',
	'bridge.badReply': '回执格式不可读'
};

const en = {
	'section.title': 'Cloud Sync',
	'section.notReady': 'Cloud Sync is not ready yet (the native bridge is not attached).',

	'account.group': 'Huawei Account',
	'account.signedOut': 'Not signed in',
	'account.signedOutHint': 'After signing in, use the same Huawei account on another device to pull and import, and continue where you left off.',
	'account.expired': 'Sign-in expired',
	'account.login': 'Sign in with Huawei Account',
	'account.loginOk': 'Sign-in panel opened',
	'account.signedIn': 'Signed in',
	'account.label': 'Huawei account {label}',
	'account.logout': 'Sign out',
	'account.logoutOk': 'Signed out of Huawei account',
	'account.defaultName': 'Huawei account user',

	'cloud.service': 'Cloud service',
	'cloud.detecting': 'Not detected yet',
	'cloud.undetected': 'Undetected',

	'sync.group': 'Cloud Sync',
	'sync.enable': 'Enable cloud sync',
	'sync.onHint': 'Changes can be synced to the cloud',
	'sync.offHint': 'Stored only on this device; nothing is uploaded',
	'sync.on': 'Enabled',
	'sync.off': 'Disabled',
	'sync.last': 'Last sync: {time}',
	'sync.never': 'No syncs yet',

	'action.busy': 'Working…',
	'action.upload': "Upload this device's data",
	'action.pull': 'Pull and import',
	'action.restore': 'Restore plugins from cloud',
	'action.restoreOk': 'Plugin restore opened',
	'action.notAccepted': 'The action was not accepted',
	'action.retry': 'Retry last task',
	'action.cancel': 'Cancel current task',

	'content.group': 'Synced content',
	'content.sessions': 'Sessions and attachments',
	'content.sessionsHint': 'Sessions and attachments sync with your Huawei account',
	'content.skills': 'Skills',
	'content.skillsHint': 'Skill files (small; travel with your account)',
	'content.plugins': 'Plugin list',
	'content.pending': '{count} items · {size}',
	'content.notInstalled': 'Not installed',
	'content.count': '{count} items',

	'plugin.none': 'No user plugins installed on this device',
	'plugin.gitSuffix': ' (GitHub)',
	'plugin.more': '…and {count} more',

	'unit.never': 'Not synced yet',
	'unit.synced': 'Sync table {count} items · {size}',

	'progress.fallback': 'Sync progress',
	'progress.success': 'Succeeded {count}',
	'progress.prepared': 'Prepared locally {count}',
	'progress.failed': 'Failed {count}',
	'progress.skipped': 'Skipped {count}',

	'scope.head': 'These will be synced',
	'scope.yes.sessions': 'Sessions and attachments',
	'scope.yes.skills': 'Skills',
	'scope.yes.plugins': 'Plugin list (install source only)',
	'scope.no.runtime': 'Core runtime and caches',
	'scope.no.credentials': 'Account credentials and authorization codes',
	'scope.no.paths': 'Absolute local paths',

	'task.phase.scan': 'Scanning',
	'task.phase.stage_file': 'Preparing files',
	'task.phase.write_db': 'Writing sync table',
	'task.phase.cloud_sync': 'Cloud sync',
	'task.phase.verify': 'Verifying',
	'task.phase.discover': 'Discovering changes',
	'task.phase.fetch_meta': 'Fetching metadata',
	'task.phase.fetch_asset': 'Downloading content',
	'task.phase.ready': 'Ready to import',
	'task.phase.map_workspace': 'Mapping workspace',
	'task.phase.stage': 'Staging',
	'task.phase.commit': 'Committing',
	'task.phase.verify_usable': 'Usability check',
	'task.phase.done': 'Done',
	'task.phase.failed': 'Failed; retry available',

	'task.title.upload': 'Upload progress',
	'task.title.pull': 'Pull progress',
	'task.title.import': 'Import progress',
	'task.title.plugins': 'Plugin installation',
	'task.title.uploadLocal': 'Local processing progress (cloud result below)',
	'task.title.fallback': 'Sync progress',

	'bridge.notReady': 'Native bridge is not ready',
	'bridge.actionFailed': 'Action call failed',
	'bridge.noReply': 'No reply from the native side',
	'bridge.badReply': 'Reply format is unreadable'
};

/** 把 `{name}` 占位替换成 `params[name]`；缺参时保留原占位（不吞字）。 */
function fillParams(text, params) {
	if (params === undefined || params === null) {
		return text;
	}
	return String(text).replace(/\{([a-zA-Z0-9_]+)\}/g, (whole, name) =>
		params[name] === undefined || params[name] === null ? whole : String(params[name])
	);
}

/**
 * 当前语言的取词器（组件与纯函数共用）。
 *
 * 默认实现读 zh 字典；`apply()` 里 locale 就绪后替换成带 bind 的版本。
 * 读不到 key 时回退到 key 本身（与官方 locale 的降级口径一致，不抛错）。
 */
let t = (key, params) => fillParams(zh[key] === undefined ? key : zh[key], params);

/**
 * 轮询周期（ms）。
 *
 * 【2026-10-31 性能收口（docs/322）】旧值是 1000ms，且**页面不可见时照跑**：
 * 设置面板关掉后组件不一定马上卸载（分区内容被官方缓存在 DOM 里），
 * 于是后台每秒仍跨一次 ArkWeb 边界 + 触发一次原生状态拼接。
 *
 * 现在两档：
 *   · 可见（`document.visibilityState !== 'hidden'` 且分区在视口内）→ `POLL_MS`；
 *   · 不可见 → **停摆**（`visibilitychange` / 组件卸载时 clearInterval），
 *     重新可见时立刻补一拍（`tick()`），不会出现"切回来还是旧数"。
 * 与仓库既有垫片（侧栏 / 设置 / 引导）的"失焦停摆"是同一套纪律。
 */
const POLL_MS = 1500;

/**
 * 状态刷新最小间隔（原生侧统计节流的镜像，单位 ms）。
 *
 * 【为什么还要在插件侧限一次】原生 `cloudSyncState()` 每次调用都会顺手发起一次
 * RDB 统计查询（`refreshCloudStats`）；面板轮询再快也没用 —— 统计由原生侧节流，
 * 这里只是不再制造无谓的跨边界调用。
 */
const MIN_REFRESH_MS = 800;

/**
 * 安全取适配层。
 *
 * 【为什么每次现取】`__DSHM_COMPAT__` 由壳在文档开始时注入，
 * 与插件脚本的加载时机不保证同序（仓库既有插件的同一教训）。
 * 有它就不必自己探原始桥对象：能力名与降级口径只在适配层维护。
 */
function compatLayer() {
	try {
		const layer = globalThis.__DSHM_COMPAT__;
		return layer !== undefined && layer !== null && typeof layer.call === 'function' ? layer : null;
	} catch (e) {
		return null;
	}
}

/** 状态缺省值：桥不在时的诚实形态（`ready:false`）。 */
function emptyState() {
	return {
		ready: false,
		signedIn: false,
		maskedUnionId: '',
		/* docs/378：账号展示名（昵称 / 匿名手机号 / 匿名邮箱）；老壳无此字段时回退「已登录」 */
		accountLabel: '',
		displayName: t('account.defaultName'),
		cloudText: t('cloud.detecting'),
		cloudOk: false,
		cloudBadge: t('cloud.undetected'),
		enabled: false,
		lastSyncText: '',
		pendingSessions: 0,
		pendingBytes: 0,
		pluginCount: 0,
		plugins: [],
		units: {},
		busy: false,
		progress: null
	};
}

/** 读一次同步状态（同步桥，解析失败按未就绪处理）。 */
function readState() {
	const compat = compatLayer();
	if (compat === null) {
		return emptyState();
	}
	const result = compat.call('cloudSyncState');
	if (result.ok !== true || typeof result.value !== 'string' || result.value.length === 0) {
		return emptyState();
	}
	const raw = result.value;
	let parsed = null;
	try {
		parsed = JSON.parse(raw);
	} catch (e) {
		return emptyState();
	}
	if (parsed === null || typeof parsed !== 'object' || parsed.ready !== true) {
		return emptyState();
	}
	const base = emptyState();
	const pick = (key) => (parsed[key] === undefined || parsed[key] === null ? base[key] : parsed[key]);
	const progress = parsed.progress !== null && typeof parsed.progress === 'object'
		? {
			task: String(parsed.progress.task || ''),
			stage: String(parsed.progress.stage || ''),
			total: Number(parsed.progress.total) || 0,
			succeeded: Number(parsed.progress.succeeded) || 0,
			failed: Number(parsed.progress.failed) || 0,
			skipped: Number(parsed.progress.skipped) || 0,
			note: String(parsed.progress.note || ''),
			finished: parsed.progress.finished === true
		}
		: null;
	const plugins = Array.isArray(parsed.plugins)
		? parsed.plugins
			.filter((p) => p !== null && typeof p === 'object' && typeof p.name === 'string')
			.map((p) => ({
				name: p.name,
				spec: typeof p.spec === 'string' ? p.spec : '',
				kind: typeof p.kind === 'string' ? p.kind : 'npm'
			}))
		: [];
	const units = parsed.units !== null && typeof parsed.units === 'object' ? parsed.units : {};
	return {
		ready: true,
		signedIn: parsed.signedIn === true,
		authExpired: parsed.authExpired === true,
		restoreNote: typeof parsed.restoreNote === 'string' ? parsed.restoreNote : '',
		maskedUnionId: String(pick('maskedUnionId')),
		accountLabel: String(pick('accountLabel')),
		displayName: String(pick('displayName')),
		cloudText: String(pick('cloudText')),
		cloudOk: parsed.cloudOk === true,
		cloudBadge: String(pick('cloudBadge')),
		enabled: parsed.enabled === true,
		lastSyncText: String(pick('lastSyncText')),
		pendingSessions: Number(pick('pendingSessions')) || 0,
		pendingBytes: Number(pick('pendingBytes')) || 0,
		pluginCount: Number(pick('pluginCount')) || 0,
		plugins: plugins,
		units: units,
		busy: parsed.busy === true,
		supportsCancel: parsed.supportsCancel === true,
		retryAction: ['upload', 'pull'].includes(parsed.retryAction) ? parsed.retryAction : '',
		progress: progress
	};
}

/**
 * 发送一个动作。
 *
 * @param action `login` / `signout` / `enable` / `disable` / `upload` / `pull` / `restore`
 * @returns `{ok, message}`；桥不在 ⇒ `{ok:false, message:'原生桥未就绪'}`
 */
function sendAction(action) {
	const compat = compatLayer();
	if (compat === null) {
		return { ok: false, message: t('bridge.notReady') };
	}
	const result = compat.call('cloudSyncAction', action);
	if (result.ok !== true) {
		// threw = 桥在但调用失败；missing = 这台设备/这套壳没有该能力。
		return { ok: false, message: result.reason === 'threw' ? t('bridge.actionFailed') : t('bridge.notReady') };
	}
	const raw = result.value;
	if (typeof raw !== 'string' || raw.length === 0) {
		return { ok: false, message: t('bridge.noReply') };
	}
	try {
		const r = JSON.parse(raw);
		return { ok: r.ok === true, code: typeof r.code === 'string' ? r.code : '', message: typeof r.message === 'string' ? r.message : '' };
	} catch (e) {
		return { ok: false, message: t('bridge.badReply') };
	}
}

/** 字节数转可读文案（与原生侧同一口径：B / KB / MB / GB）。 */
function bytesText(bytes) {
	const n = typeof bytes === 'number' && isFinite(bytes) ? bytes : 0;
	if (n < 1024) {
		return n + ' B';
	}
	if (n < 1024 * 1024) {
		return (n / 1024).toFixed(1) + ' KB';
	}
	if (n < 1024 * 1024 * 1024) {
		return (n / (1024 * 1024)).toFixed(1) + ' MB';
	}
	return (n / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
}

/** 同步表里某一类内容的记录数（同步过多少；没有算过就显示"—"）。 */
function unitText(units, kind) {
	const u = units === null || units === undefined ? undefined : units[kind];
	if (u === undefined || u === null || typeof u.count !== 'number') {
		return '';
	}
	if (u.count === 0) {
		return t('unit.never');
	}
	return t('unit.synced', { count: u.count, size: bytesText(Number(u.bytes) || 0) });
}

/** 阶段码 → 用户能懂的词（与原生 `SyncProgressCard.stageText` 同一口径）。 */
const STAGE_KEY = {
	scan: 'task.phase.scan',
	stage_file: 'task.phase.stage_file',
	write_db: 'task.phase.write_db',
	cloud_sync: 'task.phase.cloud_sync',
	verify: 'task.phase.verify',
	discover: 'task.phase.discover',
	fetch_meta: 'task.phase.fetch_meta',
	fetch_asset: 'task.phase.fetch_asset',
	ready: 'task.phase.ready',
	map_workspace: 'task.phase.map_workspace',
	stage: 'task.phase.stage',
	commit: 'task.phase.commit',
	verify_usable: 'task.phase.verify_usable',
	done: 'task.phase.done',
	failed: 'task.phase.failed'
};

/** 任务码 → 进度条标题。 */
const TASK_KEY = { upload: 'task.title.upload', pull: 'task.title.pull', import: 'task.title.import', plugins: 'task.title.plugins' };

/** 进度比例：失败的也算"已处理"，不然进度条永远停在 99%。 */
function ratio(p) {
	if (p === null || p.total <= 0) {
		return 0;
	}
	const done = p.succeeded + p.failed + p.skipped;
	return Math.max(0, Math.min(1, done / p.total));
}

/* ── 样式：全部走官方设计 token（不写死颜色，主题切换自动跟随）────────── */
const CSS = [
	'.dshmCloud_group{display:flex;flex-direction:column;border-bottom:.5px solid var(--dsw-alias-border-l2);padding:16px 0}',
	'.dshmCloud_groupLast{border-bottom:0}',
	'.dshmCloud_title{margin:0 0 8px;color:var(--dsw-alias-label-primary);font-size:14px;font-weight:400;line-height:22px}',
	'.dshmCloud_row{display:flex;align-items:center;gap:16px;min-height:44px;padding:8px 0;box-sizing:border-box}',
	'.dshmCloud_rowMain{display:flex;flex-direction:column;gap:2px;flex:1 1 auto;min-width:0}',
	'.dshmCloud_label{color:var(--dsw-alias-label-primary);font-size:14px;line-height:22px}',
	'.dshmCloud_hint{margin:0;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px;overflow-wrap:anywhere}',
	'.dshmCloud_value{flex:none;font-size:14px;line-height:22px;color:var(--dsw-alias-label-secondary)}',
	'.dshmCloud_ok{color:var(--dsw-alias-state-success-primary)}',
	'.dshmCloud_warn{color:var(--dsw-alias-state-warn-primary)}',
	'.dshmCloud_bad{color:var(--dsw-alias-state-error-primary)}',
	'.dshmCloud_actions{display:flex;flex-wrap:wrap;gap:8px;padding:4px 0 0}',
	'.dshmCloud_btn{font:inherit;font-size:13px;line-height:20px;padding:7px 14px;border-radius:var(--dsw-radius-md);border:.5px solid var(--dsw-alias-border-l4);background:0 0;color:var(--dsw-alias-label-primary);cursor:pointer}',
	'.dshmCloud_btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}',
	'.dshmCloud_btn:disabled{opacity:.45;cursor:default}',
	'.dshmCloud_btnPrimary{border-color:transparent;background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-label-primary)}',
	'.dshmCloud_switch{display:flex;align-items:center;gap:8px;flex:none}',
	'.dshmCloud_track{position:relative;width:40px;height:22px;border-radius:11px;border:.5px solid var(--dsw-alias-border-l4);background:var(--dsw-alias-interactive-bg-hover);cursor:pointer;transition:background .15s}',
	'.dshmCloud_trackOn{background:var(--dsw-alias-state-success-primary);border-color:transparent}',
	'.dshmCloud_knob{position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;background:#fff;transition:left .15s}',
	'.dshmCloud_knobOn{left:20px}',
	'.dshmCloud_bar{position:relative;height:6px;border-radius:3px;background:var(--dsw-alias-interactive-bg-hover);overflow:hidden;margin:6px 0}',
	'.dshmCloud_barFill{position:absolute;left:0;top:0;bottom:0;background:var(--dsw-alias-state-success-primary);transition:width .2s}',
	'.dshmCloud_barWarn{background:var(--dsw-alias-state-warn-primary)}',
	'.dshmCloud_counts{display:flex;gap:12px;flex-wrap:wrap;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}',
	'.dshmCloud_notice{display:flex;gap:8px;align-items:flex-start;margin:0 0 12px;padding:10px 12px;border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-2);font-size:12px;line-height:18px}',
	'.dshmCloud_noticeErr{color:var(--dsw-alias-state-warn-label)}',
	'.dshmCloud_scope{display:flex;flex-wrap:wrap;gap:6px 18px;margin:8px 0 0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}',
	'.dshmCloud_scopeNo{color:var(--dsw-alias-label-tertiary)}'
].join('');

/* ── 行与分组（本插件自有实现：不依赖 primitives 的内部行语义）──────── */
function Row(props) {
	const { title, hint, value, valueClass } = props;
	const children = [
		jsx('div', {
			key: 'main',
			className: 'dshmCloud_rowMain',
			children: [
				jsx('div', { key: 't', className: 'dshmCloud_label', children: title }),
				hint === undefined || hint === null || hint === ''
					? null
					: jsx('p', { key: 'h', className: 'dshmCloud_hint', children: hint })
			]
		})
	];
	if (value !== undefined && value !== null && value !== '') {
		children.push(jsx('div', {
			key: 'v',
			className: 'dshmCloud_value' + (valueClass ? ' ' + valueClass : ''),
			children: value
		}));
	}
	return jsx('div', { className: 'dshmCloud_row', children: children });
}

function Group(props) {
	const { title, last, children } = props;
	const kids = [];
	if (title !== undefined && title !== null) {
		kids.push(jsx('div', { key: 'title', className: 'dshmCloud_title', children: title }));
	}
	/* children 可能是数组也可能是单个子节点（React 两种都允许）⇒ 一律摊平 */
	for (const child of [].concat(children === undefined ? [] : children)) {
		kids.push(child);
	}
	return jsx('div', {
		className: 'dshmCloud_group' + (last ? ' dshmCloud_groupLast' : ''),
		children: kids.length === 1 ? kids[0] : kids
	});
}

function Button(props) {
	const { label, onClick, disabled, primary } = props;
	return jsx('button', {
		type: 'button',
		className: 'dshmCloud_btn' + (primary ? ' dshmCloud_btnPrimary' : ''),
		disabled: disabled === true,
		onClick: onClick,
		children: label
	});
}

/** 开关（官方设置里同款：胶囊轨道 + 圆点；`role="switch"` 让无障碍读得出状态）。 */
function Switch(props) {
	const { checked, disabled, label, onChange } = props;
	return jsx('div', {
		className: 'dshmCloud_switch',
		children: jsx('div', {
			role: 'switch',
			tabIndex: disabled === true ? -1 : 0,
			'aria-checked': checked === true,
			'aria-label': label,
			'data-disabled': disabled === true,
			className: 'dshmCloud_track' + (checked === true ? ' dshmCloud_trackOn' : ''),
			onClick: () => {
				if (disabled === true) {
					return;
				}
				if (onChange) {
					onChange(!checked);
				}
			},
			children: jsx('div', { className: 'dshmCloud_knob' + (checked === true ? ' dshmCloud_knobOn' : '') })
		})
	});
}

/** 进度块：阶段名 + 进度条 + 成功/失败/跳过计数（三段任务各自的标题）。 */
function ProgressBlock(props) {
	const { p } = props;
	if (p === null) {
		return null;
	}
	const pct = Math.round(ratio(p) * 100);
	const stage = STAGE_KEY[p.stage] !== undefined ? t(STAGE_KEY[p.stage]) : (p.stage || '');
	const title = p.task === 'upload' && p.stage !== 'done'
		? t('task.title.uploadLocal')
		: (TASK_KEY[p.task] !== undefined ? t(TASK_KEY[p.task]) : t('task.title.fallback'));
	return jsx('div', {
		className: 'dshmCloud_rowMain',
		children: [
			jsx('div', {
				key: 'head',
				className: 'dshmCloud_row',
				children: [
					jsx('div', { key: 'm', className: 'dshmCloud_rowMain', children: jsx('div', { className: 'dshmCloud_label', children: title }) }),
					jsx('div', { key: 's', className: 'dshmCloud_value', children: stage })
				]
			}),
			jsx('div', {
				key: 'bar',
				className: 'dshmCloud_bar',
				children: jsx('div', {
					className: 'dshmCloud_barFill' + (p.failed > 0 ? ' dshmCloud_barWarn' : ''),
					style: { width: pct + '%' }
				})
			}),
			jsx('p', { key: 'note', className: 'dshmCloud_hint', children: p.note }),
			jsx('div', {
				key: 'counts',
				className: 'dshmCloud_counts',
				children: [
					jsx('span', { key: 'ok', children: p.task === 'upload' && p.stage !== 'done'
						? t('progress.prepared', { count: p.succeeded })
						: t('progress.success', { count: p.succeeded }) }),
					p.failed > 0 ? jsx('span', { key: 'fail', children: t('progress.failed', { count: p.failed }) }) : null,
					p.skipped > 0 ? jsx('span', { key: 'skip', children: t('progress.skipped', { count: p.skipped }) }) : null,
					jsx('span', { key: 'all', children: (p.succeeded + p.failed + p.skipped) + '/' + p.total })
				]
			})
		]
	});
}

/** 同步范围：正反两面都写清（用户要做的决定是"要不要把数据交给云端"）。 */
function ScopeList() {
	const yes = ['scope.yes.sessions', 'scope.yes.skills', 'scope.yes.plugins'];
	const no = ['scope.no.runtime', 'scope.no.credentials', 'scope.no.paths'];
	const kids = [];
	for (let i = 0; i < yes.length; i++) {
		kids.push(jsx('span', { key: 'y' + i, children: '✓ ' + t(yes[i]) }));
	}
	for (let i = 0; i < no.length; i++) {
		kids.push(jsx('span', { key: 'n' + i, className: 'dshmCloud_scopeNo', children: '✕ ' + t(no[i]) }));
	}
	return jsx('div', { className: 'dshmCloud_scope', children: kids });
}

/**
 * 云同步设置分区。
 *
 * 【刷新策略】桥是同步的，但状态会变（长任务在原生侧跑）。**1500ms** 轮询，
 * 且页面不可见时**停摆**（docs/322 性能收口；旧的"1s 轮询、不可见照跑"已废弃）；
 * 面板关闭后组件卸载、定时器在清理里停掉，不留悬挂。
 * 【本地提示】动作的被拒原因放组件自己的 notice，随下一次成功动作清掉 ——
 * 它是"刚才那一下怎么了"的一次性反馈，不该污染状态读数。
 */
function CloudSyncSection(ownerProps) {
	const [state, setState] = React.useState(readState);
	const [notice, setNotice] = React.useState({ text: '', error: false });
	/* 上一拍的时间戳（`MIN_REFRESH_MS` 的判据；放闭包里，不进 React 状态） */
	let lastRefreshAt = 0;
	React.useEffect(() => {
		let timer = 0;
		const visible = () => {
			try {
				return typeof document === 'undefined' || document.visibilityState !== 'hidden';
			} catch (e) {
				return true;
			}
		};
		const tick = () => {
			if (!visible()) {
				return;
			}
			const now = Date.now();
			if (now - lastRefreshAt < MIN_REFRESH_MS) {
				return;
			}
			lastRefreshAt = now;
			setState(readState());
		};
		const start = () => {
			if (timer !== 0) {
				return;
			}
			timer = setInterval(tick, POLL_MS);
		};
		const stop = () => {
			if (timer === 0) {
				return;
			}
			clearInterval(timer);
			timer = 0;
		};
		/* 失焦停摆：页面不可见时**零开销**，可见瞬间补一拍 */
		const onVisibility = () => {
			if (visible()) {
				tick();
				start();
			} else {
				stop();
			}
		};
		start();
		try {
			if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
				document.addEventListener('visibilitychange', onVisibility);
			}
		} catch (e) { /* 无 document：退化为纯定时器 */ }
		return () => {
			stop();
			try {
				if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
					document.removeEventListener('visibilitychange', onVisibility);
				}
			} catch (e) { /* 同上 */ }
		};
	}, []);

	const act = (action, okText) => {
		const r = sendAction(action);
		if (!r.ok) {
			setNotice({ text: r.message || t('action.notAccepted'), error: true });
			return;
		}
		setNotice({ text: r.message || okText, error: false });
		setState(readState());
	};

	const groups = [];

	/* ── ① 华为账号 ───────────────────────────────────────────────── */
	if (!state.signedIn) {
		groups.push(jsx(Group, {
			key: 'account',
			title: t('account.group'),
			children: [
				jsx(Row, {
					key: 'r',
					title: state.authExpired ? t('account.expired') : t('account.signedOut'),
					hint: state.restoreNote || t('account.signedOutHint')
				}),
				jsx('div', {
					key: 'a',
					className: 'dshmCloud_actions',
					children: [jsx(Button, { label: t('account.login'), primary: true, onClick: () => act('login', t('account.loginOk')) })]
				})
			]
		}));
	} else {
		groups.push(jsx(Group, {
			key: 'account',
			title: t('account.group'),
			children: [
				jsx(Row, {
					key: 'id',
				title: state.displayName,
				/* docs/378：不再用 ****abcd（脱敏 UnionID）冒充账号；老壳无该字段时说人话 */
				hint: t('account.label', { label: state.accountLabel || t('account.signedIn') }),
					value: state.cloudBadge,
					valueClass: state.cloudOk ? 'dshmCloud_ok' : 'dshmCloud_warn'
				}),
				jsx('div', {
					key: 'a',
					className: 'dshmCloud_actions',
					children: [jsx(Button, { label: t('account.logout'), onClick: () => act('signout', t('account.logoutOk')) })]
				})
			]
		}));
	}

	/* ── ② 云同步（开关 + 两个动作 + 当前任务）────────────────────── */
	if (state.signedIn) {
		const busy = state.busy;
		const children = [
			jsx(Row, {
				key: 'sw',
				title: t('sync.enable'),
				hint: state.enabled ? t('sync.onHint') : t('sync.offHint'),
				value: state.enabled ? t('sync.on') : t('sync.off'),
				valueClass: state.enabled ? 'dshmCloud_ok' : undefined
			}),
			jsx('div', {
				key: 'sa',
				className: 'dshmCloud_actions',
				children: jsx(Switch, {
					checked: state.enabled,
					disabled: busy,
					label: t('sync.enable'),
					onChange: (on) => act(on ? 'enable' : 'disable')
				})
			}),
			jsx(Row, {
				key: 'svc',
				title: t('cloud.service'),
				hint: state.cloudText,
				value: state.cloudBadge,
				valueClass: state.cloudOk ? 'dshmCloud_ok' : 'dshmCloud_warn'
			}),
			/*
			 * 上传与拉取**不是同一件事**：一个是往上备份、一个是往下取。
			 * 做成两个按钮而不是一个"同步"，用户才知道自己在做什么（docs/313 §4.2）。
			 */
			jsx('div', {
				key: 'acts',
				className: 'dshmCloud_actions',
				children: [
					jsx(Button, { key: 'up', label: busy ? t('action.busy') : t('action.upload'), primary: true, disabled: busy || !state.enabled, onClick: () => act('upload') }),
					jsx(Button, { key: 'pull', label: busy ? t('action.busy') : t('action.pull'), disabled: busy, onClick: () => act('pull') }),
					!busy && state.retryAction ? jsx(Button, { key: 'retry', label: t('action.retry'), disabled: state.retryAction === 'upload' && !state.enabled, onClick: () => act(state.retryAction) }) : null,
					busy && state.supportsCancel && !state.progress?.finished ? jsx(Button, { key: 'cancel', label: t('action.cancel'), onClick: () => act('cancel') }) : null
				]
			}),
			jsx('p', {
				key: 'last',
				className: 'dshmCloud_hint',
				children: state.lastSyncText.length > 0 ? t('sync.last', { time: state.lastSyncText }) : t('sync.never')
			}),
			(busy || (state.progress && state.progress.finished && state.progress.note)) ? jsx(ProgressBlock, { key: 'prog', p: state.progress }) : null
		];
		groups.push(jsx(Group, { key: 'sync', title: t('sync.group'), children: children }));
	}

	/* ── ③ 同步内容（真实计数：本机多少个 + 同步表里多少条）────────────── */
	if (state.signedIn) {
		const sessionSynced = unitText(state.units, 'session');
		const skillSynced = unitText(state.units, 'skill');
		const pluginSynced = unitText(state.units, 'plugin_manifest');
		const pluginHints = [];
		if (state.pluginCount === 0) {
			pluginHints.push(t('plugin.none'));
		} else {
			for (let i = 0; i < state.plugins.length; i++) {
				const item = state.plugins[i];
				/* 只给"装的是什么"：npm 版本号原样、GitHub 地址只留 owner/repo（不显示凭据型 URL） */
				pluginHints.push(item.name + (item.kind === 'git' ? t('plugin.gitSuffix') : ''));
			}
			if (state.pluginCount > state.plugins.length) {
				pluginHints.push(t('plugin.more', { count: state.pluginCount - state.plugins.length }));
			}
		}
		groups.push(jsx(Group, {
			key: 'content',
			title: t('content.group'),
			children: [
				jsx(Row, {
					key: 'sess',
					title: t('content.sessions'),
					hint: sessionSynced === '' ? t('content.sessionsHint') : sessionSynced,
					value: state.pendingSessions === 0 ? '—' : t('content.pending', { count: state.pendingSessions, size: bytesText(state.pendingBytes) })
				}),
				jsx(Row, {
					key: 'skill',
					title: t('content.skills'),
					hint: skillSynced === '' ? t('content.skillsHint') : skillSynced,
					value: ''
				}),
				jsx(Row, {
					key: 'plug',
					title: t('content.plugins'),
					hint: pluginHints.join(' · '),
					value: pluginSynced === '' ? (state.pluginCount === 0 ? t('content.notInstalled') : t('content.count', { count: state.pluginCount })) : pluginSynced
				}),
				jsx('div', {
					key: 'restore',
					className: 'dshmCloud_actions',
					children: jsx(Button, { label: t('action.restore'), onClick: () => act('restore', t('action.restoreOk')) })
				}),
				jsx(ScopeList, { key: 'scope' })
			]
		}));
	}

	if (!state.ready) {
		return jsx('div', {
			className: 'dshmCloud_hint',
			style: { padding: '16px 0' },
			children: t('section.notReady')
		});
	}

	const kids = [];
	if (notice.text.length > 0) {
		kids.push(jsx('div', {
			key: 'notice',
			className: 'dshmCloud_notice' + (notice.error ? ' dshmCloud_noticeErr' : ''),
			children: [
				jsx('span', { key: 'i', children: notice.error ? '⚠' : '✓' }),
				jsx('span', { key: 't', children: notice.text })
			]
		}));
	}
	for (const g of groups) {
		kids.push(g);
	}
	/* 未登录时也要让用户先看清"交出去的是什么"（隐私预期前置，docs/313 §4.1） */
	if (!state.signedIn) {
		kids.push(jsx('div', {
			key: 'scopeIntro',
			className: 'dshmCloud_scope',
			children: [
				jsx('span', { key: 'head', children: t('scope.head') }),
				jsx(ScopeList, { key: 'list' })
			]
		}));
	}
	/* 根容器同理：摊平（防止单组时 children 退化成单个对象） */
	/* 末组不画分隔线（分区底部跟着官方 options 的 padding 收尾） */
	if (kids.length > 1) {
		const last = kids[kids.length - 1];
		if (last !== null && last.props !== undefined) {
			last.props = { ...last.props, last: true };
		}
	}
	return jsx('div', { children: kids });
}

/**
 * 插件入口。
 *
 * 【只做注册】`apply()` 不碰 DOM、不做网络请求；
 * 注册包在 `ctx.effect` 里，由 cordis 在插件卸载时自动回收（仓库既有插件的同一纪律）。
 */
function apply(ctx) {
	/* 样式只注入一次（按本包名登记，卸载时由 dsh-client-modules 精确摘除） */
	if (typeof document !== 'undefined' && document.querySelector('style[data-plugin-css="' + CSS_TAG + '"]') === null) {
		const tag = document.createElement('style');
		tag.dataset.plugin = PKG;
		tag.dataset.pluginCss = CSS_TAG;
		tag.textContent = CSS;
		document.head.appendChild(tag);
	}
	/*
	 * 先登记字典、再拿绑定器（与 office-system-preview 同序）。
	 * 整段 try/catch：locale 服务不在时 `t` 保持 zh 默认实现，界面照旧可用，
	 * 只是不跟随语言切换 —— 不能因为取词失败就让整个分区消失。
	 */
	try {
		ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dshm-cloud-sync: dictionaries');
		const bound = ctx.locale.bind(NS);
		if (typeof bound === 'function') {
			t = (key, params) => {
				let text = '';
				try {
					text = bound(key);
				} catch (e) {
					text = '';
				}
				if (typeof text !== 'string' || text.length === 0) {
					text = zh[key] === undefined ? key : zh[key];
				}
				return fillParams(text, params);
			};
		}
	} catch (e) {
		/* locale 不可用：t 保持 zh 默认实现，功能照旧 */
	}
	ctx.effect(() => ctx.slots.inject('settings.section', () => ctx.slots.register({
		name: 'settings.section',
		id: 'dshm-cloud-sync',
		order: 50,
		label: () => t('section.title'),
		locale: NS
	}, CloudSyncSection)), 'dshm-cloud-sync: settings section');
}

/** 声明依赖的客户端服务（由 dsh 的 client 加载器注入）。 */
const inject = ['slots', 'locale'];

		/* ── 生成内容结束 ── */

		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	}
});
