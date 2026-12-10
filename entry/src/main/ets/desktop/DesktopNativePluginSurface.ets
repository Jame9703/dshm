import { webview } from '@kit.ArkWeb';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { url } from '@kit.ArkTS';
import { getArray, getBoolean, getString, parseJson } from 'connection';

/**
 * 原生设置里的「原始插件接口」宿主（DesktopNativePluginSurface）。
 *
 * 背景：随包 WebUI 的插件仍带自己的设置页。此前桌面设置面板只能显示原生重写的
 * 插件卡片；原版页面（例如 bundle 自带的 settings 分区）没有入口。这里补一个
 * **设置轨道上的显式分区**：轨道项由 IndexContent 注册，分区正文由本组件承担——
 * 原生底座（标题 / 分区选择器 / 失败与重试）加上与宿主同源的沙箱 ArkWeb。
 *
 * 约定（与 WebUI 伴生侧 `hostcore/plugins/dshm-native-plugin-surface` 一致）：
 *   · 文档开始就把 `globalThis.__DSHM_NATIVE_PLUGIN_SURFACE_MODE__` 写成 `"settings"`，
 *     页面据此切成"被原生设置的宿主"形态；
 *   · 页面暴露 `window.__DSHM_NATIVE_PLUGIN_SURFACE__`：
 *       snapshot(): { ready: boolean, sections: [{ id, label }], selected: string, closeRequested: boolean }
 *       select(id: string): boolean
 *   · 原生侧只在**挂载且文档就绪**时轮询 `snapshot()`；`select()` 也只在同源文档上执行。
 *
 * 安全边界：本组件**不注册任何 JavaScript 代理**、不开放文件 / 数据库 / 定位能力；
 * 主帧只允许与启动地址同源，外源主帧导航一律拒绝（`onLoadIntercept` 返回 true 即取消）。
 */

/** 该分区在设置轨道上的 id（IndexContent 注册、SettingsPane 取文案 / 图标）。 */
export const DESKTOP_NATIVE_PLUGIN_SECTION: string = 'settings.native-plugin-interfaces';

/** 内嵌页的四种宿主形态：设置分区、右侧坞面板、主区插件面板与会话头部浮层。 */
export const DESKTOP_NATIVE_PLUGIN_MODE_SETTINGS: string = 'settings';
export const DESKTOP_NATIVE_PLUGIN_MODE_RIGHT_DOCK: string = 'right-dock';
/** 主区插件面板：插件独立注册的 WebUI 主面板，嵌在原生工作台的内容区。 */
export const DESKTOP_NATIVE_PLUGIN_MODE_MAIN_PANEL: string = 'main-panel';
/**
 * 会话头部浮层：原生会话头部「插件工具」按需打开的**原版会话工具**页，
 * 锚在会话正文之上、原生会话本身不动（见 DesktopConversationPane 的浮层）。
 */
export const DESKTOP_NATIVE_PLUGIN_MODE_SESSION_HEADER: string = 'session-header';
/**
 * 工作台全局浮层：原生工作台之上、按需打开的**原版插件全局菜单**。
 *
 * 与 `session-header` 的区别：浮层盖住**整个工作台视口**（由 DesktopWorkspace 顶层 Stack 承担），
 * 页面自己铺透明底，原生只垫一层与页面共面的 ArkWeb（`backgroundColor(Color.Transparent)`，
 * 同 PetWeb 的既有做法），就绪态**不画**原生标题 / 分区 chips；加载与失败是一块有界、可关闭的卡片。
 * 会话归属沿用 `session-header` 的注入（精确会话 id），页面据此判断"当前本地会话的全局菜单"。
 */
export const DESKTOP_NATIVE_PLUGIN_MODE_SHELL_OVERLAY: string = 'shell-overlay';

const STATE_UNAVAILABLE: string = 'unavailable';
const STATE_LOADING: string = 'loading';
const STATE_READY: string = 'ready';
const STATE_FAILED: string = 'failed';

/** 一个上限：分区清单来自页面，异常页面不能让我们建出无限行。 */
const MAX_SECTIONS: number = 64;
/** 分区按钮文案的字符上限：页面给的 label 只作为按钮文字，超长一律截断。 */
const MAX_SECTION_LABEL_CHARS: number = 64;
/** 就绪文档的轮询周期：页面内点击与原生点击都会改 selected，需要跟手。 */
const POLL_MS: number = 900;
/** 文档已加载但桥一直不就绪的容忍上限：超时落到失败卡，给出重试。 */
const BRIDGE_TIMEOUT_MS: number = 12000;

/** 插件设置页的分区快照；`sections` 的顺序即页面给出的顺序。 */
export interface DesktopNativePluginSection {
  id: string;
  label: string;
}

/** `snapshot()` 的归一化结果（字段缺失时一律按"未就绪"处理）。 */
export interface DesktopNativePluginSnapshot {
  ready: boolean;
  sections: DesktopNativePluginSection[];
  selected: string;
  closeRequested: boolean;
}

export function emptyDesktopNativePluginSnapshot(): DesktopNativePluginSnapshot {
  return { ready: false, sections: [], selected: '', closeRequested: false };
}

/**
 * 宿主形态归一化：只放行四个显式取值，其余（含空串 / 未知值）一律按设置分区处理。
 *
 * 【为什么不让未知值透传】模式字符串会在文档开始写进页面全局，页面据此切形态；
 * 透传任意字符串等于把"宿主长什么样"交给外部输入。
 */
export function desktopNativePluginSurfaceMode(value: string): string {
  if (value === DESKTOP_NATIVE_PLUGIN_MODE_RIGHT_DOCK) {
    return DESKTOP_NATIVE_PLUGIN_MODE_RIGHT_DOCK;
  }
  if (value === DESKTOP_NATIVE_PLUGIN_MODE_MAIN_PANEL) {
    return DESKTOP_NATIVE_PLUGIN_MODE_MAIN_PANEL;
  }
  if (value === DESKTOP_NATIVE_PLUGIN_MODE_SESSION_HEADER) {
    return DESKTOP_NATIVE_PLUGIN_MODE_SESSION_HEADER;
  }
  if (value === DESKTOP_NATIVE_PLUGIN_MODE_SHELL_OVERLAY) {
    return DESKTOP_NATIVE_PLUGIN_MODE_SHELL_OVERLAY;
  }
  return DESKTOP_NATIVE_PLUGIN_MODE_SETTINGS;
}

/**
 * 页面给出的分区名 → 可安全显示的按钮文案。
 *
 * 【为什么必须净化】label 是页面（含第三方插件）可控的字符串，会直接进原生外壳。
 * 这里去掉控制字符、合并首尾空白并截断长度，空则退回 id；**标题栏本身**不用它，
 * 只用原生常量（见标题资源），避免页面伪造原生标题。
 */
export function safeDesktopNativePluginLabel(label: string, fallback: string): string {
  let out: string = '';
  for (let i = 0; i < label.length && out.length < MAX_SECTION_LABEL_CHARS; i++) {
    const code: number = label.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      continue;
    }
    out += label.charAt(i);
  }
  const trimmed: string = out.trim();
  return trimmed.length > 0 ? trimmed : fallback;
}

/**
 * 启动地址 → 可加载的目标地址。只接受不带凭据的 http(s)。
 *
 * 与 `DesktopLocaleProvider.resolveTarget()` 同一套规则：宿主启动链接里带 token，
 * 但**不允许**出现内嵌用户名 / 密码；其它 scheme（file/data/…）一律拒绝。
 */
export function desktopNativePluginTarget(launchUrl: string): string {
  const raw: string = launchUrl.trim();
  if (raw.length === 0 || raw.length > 16384) {
    return '';
  }
  try {
    const parsed = url.URL.parseURL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return '';
    }
    if (!parsed.hostname || parsed.username || parsed.password) {
      return '';
    }
    return parsed.href;
  } catch (_) {
    return '';
  }
}

/** 启动地址 → origin（用于同源判定与页面脚本闸门）。 */
export function desktopNativePluginOrigin(launchUrl: string): string {
  const target: string = desktopNativePluginTarget(launchUrl);
  if (target.length === 0) {
    return '';
  }
  try {
    return url.URL.parseURL(target).origin;
  } catch (_) {
    return '';
  }
}

/** 两份分区清单是否相同（内容与顺序都一致）。 */
export function sameDesktopNativePluginSections(left: DesktopNativePluginSection[],
  right: DesktopNativePluginSection[]): boolean {
  if (left.length !== right.length) {
    return false;
  }
  for (let i = 0; i < left.length; i++) {
    if (left[i].id !== right[i].id || left[i].label !== right[i].label) {
      return false;
    }
  }
  return true;
}

/**
 * 解析 `snapshot()` 的返回文本。
 *
 * 页面可能返回一个对象、也可能被序列化成字符串（不同页面实现）；两种都按 JSON 读。
 * 形状不认识时返回"未就绪"，**绝不**抛异常——探针不能让设置页跟着崩。
 */
export function parseDesktopNativePluginSnapshot(text: string): DesktopNativePluginSnapshot {
  const parsed: Object | undefined = parseJson(text);
  const root: Object | undefined = typeof parsed === 'string' ? parseJson(parsed) : parsed;
  if (root === undefined) {
    return emptyDesktopNativePluginSnapshot();
  }
  const ready: boolean = getBoolean(root, 'ready') ?? false;
  const selected: string = getString(root, 'selected') ?? '';
  const closeRequested: boolean = getBoolean(root, 'closeRequested') ?? false;
  const rows: Object[] = getArray(root, 'sections') ?? [];
  const sections: DesktopNativePluginSection[] = [];
  for (let i = 0; i < rows.length && sections.length < MAX_SECTIONS; i++) {
    const id: string = getString(rows[i], 'id') ?? '';
    if (id.length === 0) {
      continue;
    }
    if (sections.some((row: DesktopNativePluginSection): boolean => row.id === id)) {
      continue;
    }
    const section: DesktopNativePluginSection = { id: id, label: getString(rows[i], 'label') ?? '' };
    sections.push(section);
  }
  return { ready: ready, sections: sections, selected: selected, closeRequested: closeRequested };
}

@Component
export struct DesktopNativePluginSurface {
  /** 宿主启动链接（**已认证**，由 DesktopWorkspace 经设置面板传入）。 */
  @Prop @Watch('launchChanged') launchUrl: string = '';
  /** 宿主形态：`settings`（设置分区）或 `right-dock`（右侧坞）。 */
  @Prop @Watch('modeChanged') mode: string = DESKTOP_NATIVE_PLUGIN_MODE_SETTINGS;
  /** 右侧坞形态归属的原生会话；由宿主按**当前**会话传入，切会话即重载，不沿用旧值。 */
  @Prop @Watch('sessionChanged') sessionId: string = '';
  /** 页面请求关闭（closeRequested）时调用；由宿主决定退回哪个分区。 */
  onClose: () => void = (): void => {};
  @Prop compact: boolean = false;

  @State private surfaceState: string = STATE_UNAVAILABLE;
  @State private sections: DesktopNativePluginSection[] = [];
  @State private selected: string = '';
  /** 页面是否已经给出**可用**快照（ready=true）。未就绪时不显示"没有分区"的结论。 */
  @State private catalogReady: boolean = false;
  /** 选择被页面拒绝时的提示；加载失败另有整块失败卡。 */
  @State private notice: string = '';
  private shellUrl: string = 'about:blank';
  private controllerAttached: boolean = false;

  private readonly controller: webview.WebviewController = new webview.WebviewController();
  private alive: boolean = false;
  private hostVisible: boolean = true;
  /** 整轮重启（换宿主 / 换地址 / 重试）的世代号。 */
  private revision: number = 0;
  /** 每份主文档的世代号：旧文档的异步读数在此作废。 */
  private documentEpoch: number = 0;
  private origin: string = '';
  private readyDoc: boolean = false;
  private busy: boolean = false;
  private timer: number = -1;
  private closedOnce: boolean = false;
  private bridgeDeadline: number = 0;

  aboutToAppear(): void {
    this.alive = true;
    this.restart();
  }

  aboutToDisappear(): void {
    this.alive = false;
    this.controllerAttached = false;
    this.stop();
    // 双世代同时作废：此刻可能还有一次 runJavaScript 在飞。
    this.documentEpoch++;
    this.revision++;
    this.busy = false;
  }

  private launchChanged(): void {
    this.restart();
  }

  private modeChanged(): void {
    this.restart();
  }

  private sessionChanged(): void {
    this.restart();
  }

  private restart(): void {
    this.stop();
    this.documentEpoch++;
    this.revision++;
    this.busy = false;
    this.readyDoc = false;
    this.closedOnce = false;
    this.catalogReady = false;
    this.bridgeDeadline = 0;
    this.sections = [];
    this.selected = '';
    this.notice = '';
    if (!this.alive) {
      this.origin = '';
      this.surfaceState = STATE_UNAVAILABLE;
      return;
    }
    const target: string = desktopNativePluginTarget(this.launchUrl);
    const origin: string = desktopNativePluginOrigin(this.launchUrl);
    if (target.length === 0 || origin.length === 0) {
      this.origin = '';
      this.shellUrl = 'about:blank';
      this.controllerAttached = false;
      this.surfaceState = STATE_UNAVAILABLE;
      return;
    }
    this.origin = origin;
    this.surfaceState = STATE_LOADING;
    this.shellUrl = target;
    this.loadSurface();
  }

  /** 宿主形态是否属于"整页宿主"（右侧坞 / 主区插件面板 / 会话头部浮层 / 全局浮层）：这类页面的首帧比设置分区慢。 */
  private pageHost(): boolean {
    const mode: string = desktopNativePluginSurfaceMode(this.mode);
    return mode === DESKTOP_NATIVE_PLUGIN_MODE_RIGHT_DOCK || mode === DESKTOP_NATIVE_PLUGIN_MODE_MAIN_PANEL ||
      mode === DESKTOP_NATIVE_PLUGIN_MODE_SESSION_HEADER || mode === DESKTOP_NATIVE_PLUGIN_MODE_SHELL_OVERLAY;
  }

  /** 工作台全局浮层：透明底、无原生标题 / 分区 chips，加载与失败走有界可关闭卡片。 */
  private shellOverlayMode(): boolean {
    return desktopNativePluginSurfaceMode(this.mode) === DESKTOP_NATIVE_PLUGIN_MODE_SHELL_OVERLAY;
  }

  private navigationTimeout(): number {
    return this.pageHost() ? 20000 : 15000;
  }

  private loadSurface(): void {
    if (!this.alive || !this.controllerAttached || this.surfaceState === STATE_UNAVAILABLE) { return; }
    const revision = this.revision;
    // Wait for the Web node to apply its document-start attributes before navigation.
    setTimeout((): void => {
      if (!this.alive || !this.controllerAttached || revision !== this.revision) { return; }
      try {
        this.controller.loadUrl(this.shellUrl);
      } catch (_) {
        this.fail();
      }
    }, 50);
    setTimeout((): void => {
      if (this.alive && revision === this.revision && this.surfaceState === STATE_LOADING) {
        hilog.warn(0x0D5A, 'DshNativePlugin', 'Embedded plugin settings did not become ready');
        this.fail();
      }
    }, this.navigationTimeout());
  }

  /** 主文档只认「与启动地址同源、且不是空页 / srcdoc」。 */
  private acceptDocument(href: string): boolean {
    if (this.origin.length === 0 || href.length === 0 || href === 'about:blank' || href === 'about:srcdoc') {
      return false;
    }
    try {
      return url.URL.parseURL(href).origin === this.origin;
    } catch (_) {
      return false;
    }
  }

  /** 导航闸门：**外源主帧**一律拒绝；子帧保持页面自己的需要。 */
  private intercept(event: OnLoadInterceptEvent): boolean {
    const href: string = event.data.getRequestUrl();
    if (href === 'about:blank' || href === 'about:srcdoc') {
      return false;
    }
    if (!event.data.isMainFrame()) {
      return false;
    }
    if (this.origin.length === 0) {
      return true;
    }
    try {
      return url.URL.parseURL(href).origin !== this.origin;
    } catch (_) {
      return true;
    }
  }

  /**
   * 文档开始注入：
   *   1) 模式写成字符串（settings / right-dock / main-panel / session-header），页面据此切形态；
   *   2) 会话归属形态（右侧坞、会话头部浮层）额外写入**精确**会话 id，页面用它对上当前本地会话；
   *   3) 只对顶层文档生效，跨源文档 / 子帧不注入任何东西。
   */
  private startScripts(): Array<ScriptItem> {
    const mode: string = JSON.stringify(desktopNativePluginSurfaceMode(this.mode));
    const session: string = JSON.stringify(this.sessionId);
    const hostMode: string = desktopNativePluginSurfaceMode(this.mode);
    const sessionAssignment: string = hostMode === DESKTOP_NATIVE_PLUGIN_MODE_RIGHT_DOCK ||
      hostMode === DESKTOP_NATIVE_PLUGIN_MODE_SESSION_HEADER ||
      hostMode === DESKTOP_NATIVE_PLUGIN_MODE_SHELL_OVERLAY ?
      `globalThis.__DSHM_NATIVE_PLUGIN_SURFACE_SESSION_ID__ = ${session};` : '';
    const script: string = `if (window === window.top) { try {
      globalThis.__DSHM_NATIVE_PLUGIN_SURFACE_MODE__ = ${mode};
      ${sessionAssignment}
    } catch (err) {} }`;
    const item: ScriptItem = { script: script, scriptRules: ['*'] };
    return [item];
  }

  private snapshotScript(): string {
    const origin: string = JSON.stringify(this.origin);
    return `(function () {
      try {
        if (window.location.origin !== ${origin}) {
          return JSON.stringify({ ready: false, sections: [], selected: "", closeRequested: false });
        }
        var api = globalThis.__DSHM_NATIVE_PLUGIN_SURFACE__;
        if (!api || typeof api.snapshot !== "function") {
          return JSON.stringify({ ready: false, sections: [], selected: "", closeRequested: false });
        }
        var value = api.snapshot();
        if (!value || typeof value !== "object") {
          return JSON.stringify({ ready: false, sections: [], selected: "", closeRequested: false });
        }
        var list = Array.isArray(value.sections) ? value.sections : [];
        var sections = [];
        for (var i = 0; i < list.length && sections.length < ${MAX_SECTIONS}; i++) {
          var row = list[i];
          if (!row || typeof row !== "object") { continue; }
          var id = typeof row.id === "string" ? row.id : "";
          if (!id) { continue; }
          sections.push({ id: id, label: typeof row.label === "string" ? row.label : "" });
        }
        return JSON.stringify({
          ready: value.ready === true,
          sections: sections,
          selected: typeof value.selected === "string" ? value.selected : "",
          closeRequested: value.closeRequested === true
        });
      } catch (err) {
        return JSON.stringify({ ready: false, sections: [], selected: "", closeRequested: false });
      }
    })()`;
  }

  private selectScript(id: string): string {
    const origin: string = JSON.stringify(this.origin);
    return `(function () {
      try {
        if (window.location.origin !== ${origin}) { return false; }
        var api = globalThis.__DSHM_NATIVE_PLUGIN_SURFACE__;
        if (!api || typeof api.select !== "function") { return false; }
        return api.select(${JSON.stringify(id)}) === true;
      } catch (err) {
        return false;
      }
    })()`;
  }

  private current(run: number, epoch: number): boolean {
    return this.alive && run === this.revision && epoch === this.documentEpoch;
  }

  private stop(): void {
    if (this.timer >= 0) {
      clearInterval(this.timer);
      this.timer = -1;
    }
  }

  /** 只在挂载 + 可见 + 文档就绪时排表。 */
  private startPolling(): void {
    this.stop();
    if (!this.alive || !this.hostVisible || !this.readyDoc) {
      return;
    }
    this.timer = setInterval((): void => {
      this.poll().catch((): void => {});
    }, POLL_MS);
  }

  /**
   * 单飞读数：`busy` 保证同一时刻最多一次 runJavaScript 在飞。
   * 双世代在 await 前后各比一次；任何一条不成立都丢弃这次结果。
   */
  private async poll(): Promise<void> {
    if (!this.alive || !this.hostVisible || !this.readyDoc || this.busy) {
      return;
    }
    const run: number = this.revision;
    const epoch: number = this.documentEpoch;
    this.busy = true;
    try {
      if (!this.acceptDocument(this.controller.getUrl())) {
        return;
      }
      const text: string = await this.controller.runJavaScript(this.snapshotScript());
      if (!this.current(run, epoch)) {
        return;
      }
      this.consume(text);
      if (this.surfaceState === STATE_LOADING && Date.now() >= this.bridgeDeadline) {
        this.fail();
      }
    } catch (_) {
      // 探针失败不改页面状态：多半是 api 还没挂上，下一拍再读。
      // 但"一直读不到"要有上限：超过桥接期限就落到失败卡，给出重试入口。
      if (this.current(run, epoch) && this.surfaceState === STATE_LOADING && Date.now() >= this.bridgeDeadline) {
        this.fail();
      }
    } finally {
      this.busy = false;
    }
  }

  private consume(text: string): void {
    const snapshot: DesktopNativePluginSnapshot = parseDesktopNativePluginSnapshot(text);
    // 全局菜单退出后会上报 ready=false 和 closeRequested=true。先释放浮层，恢复原生工作台的输入。
    if (snapshot.closeRequested && (snapshot.ready || this.shellOverlayMode())) {
      if (!this.closedOnce) {
        this.closedOnce = true;
        this.onClose();
      }
      return;
    }
    if (!snapshot.ready) {
      return;
    }
    this.catalogReady = true;
    this.surfaceState = STATE_READY;
    if (!sameDesktopNativePluginSections(this.sections, snapshot.sections)) {
      this.sections = snapshot.sections;
    }
    const moved: boolean = this.selected !== snapshot.selected;
    if (moved) {
      this.selected = snapshot.selected;
      // 页面确认了新的选中 ⇒ 之前"被拒绝"的提示已过期。
      this.notice = '';
    }
  }

  private choose(id: string): void {
    if (!this.alive || !this.readyDoc || id.length === 0 || id === this.selected) {
      return;
    }
    const run: number = this.revision;
    const epoch: number = this.documentEpoch;
    this.controller.runJavaScript(this.selectScript(id)).then((result: string): void => {
      if (!this.current(run, epoch)) {
        return;
      }
      if (result !== 'true') {
        this.notice = this.text($r('app.string.desktop_native_plugin_surface_select_failed'));
      } else {
        this.notice = '';
        this.selected = id;
      }
    }).catch((): void => {
      if (!this.current(run, epoch)) {
        return;
      }
      this.notice = this.text($r('app.string.desktop_native_plugin_surface_select_failed'));
    });
  }

  /**
   * 重试使用控制器重新加载当前宿主。
   */
  private reload(): void {
    this.restart();
  }

  private fail(): void {
    this.stop();
    this.documentEpoch++;
    this.revision++;
    this.busy = false;
    this.readyDoc = false;
    this.origin = '';
    this.shellUrl = 'about:blank';
    this.catalogReady = false;
    this.bridgeDeadline = 0;
    this.sections = [];
    this.selected = '';
    this.surfaceState = STATE_FAILED;
  }

  private text(res: Resource): string {
    return this.getUIContext().getHostContext()?.resourceManager.getStringSync(res.id) ?? '';
  }

  /**
   * 标题栏文案：**只用原生常量**。
   *
   * 【为什么主区面板不复用页面 label】页面（尤其第三方插件）能改 label，若把它当标题，
   * 就等于允许页面伪造原生外壳的标题。分区按钮用净化后的 label，标题始终由宿主决定。
   */
  private headerRes(): Resource {
    const mode: string = desktopNativePluginSurfaceMode(this.mode);
    if (mode === DESKTOP_NATIVE_PLUGIN_MODE_RIGHT_DOCK) {
      return $r('app.string.desktop_native_plugin_dock_title');
    }
    if (mode === DESKTOP_NATIVE_PLUGIN_MODE_MAIN_PANEL) {
      return $r('app.string.desktop_native_plugin_main_title');
    }
    if (mode === DESKTOP_NATIVE_PLUGIN_MODE_SESSION_HEADER) {
      return $r('app.string.desktop_native_plugin_session_title');
    }
    if (mode === DESKTOP_NATIVE_PLUGIN_MODE_SHELL_OVERLAY) {
      return $r('app.string.desktop_native_plugin_shell_title');
    }
    return $r('app.string.desktop_native_plugin_surface_title');
  }

  private loadingRes(): Resource {
    const mode: string = desktopNativePluginSurfaceMode(this.mode);
    if (mode === DESKTOP_NATIVE_PLUGIN_MODE_MAIN_PANEL) {
      return $r('app.string.desktop_native_plugin_main_loading');
    }
    if (mode === DESKTOP_NATIVE_PLUGIN_MODE_SESSION_HEADER) {
      return $r('app.string.desktop_native_plugin_session_loading');
    }
    if (mode === DESKTOP_NATIVE_PLUGIN_MODE_SHELL_OVERLAY) {
      return $r('app.string.desktop_native_plugin_shell_loading');
    }
    return $r('app.string.desktop_native_plugin_surface_loading');
  }

  private unavailableRes(): Resource {
    const mode: string = desktopNativePluginSurfaceMode(this.mode);
    if (mode === DESKTOP_NATIVE_PLUGIN_MODE_MAIN_PANEL) {
      return $r('app.string.desktop_native_plugin_main_unavailable');
    }
    if (mode === DESKTOP_NATIVE_PLUGIN_MODE_SESSION_HEADER) {
      return $r('app.string.desktop_native_plugin_session_unavailable');
    }
    if (mode === DESKTOP_NATIVE_PLUGIN_MODE_SHELL_OVERLAY) {
      return $r('app.string.desktop_native_plugin_shell_unavailable');
    }
    return $r('app.string.desktop_native_plugin_surface_unavailable');
  }

  private failedRes(): Resource {
    const mode: string = desktopNativePluginSurfaceMode(this.mode);
    if (mode === DESKTOP_NATIVE_PLUGIN_MODE_MAIN_PANEL) {
      return $r('app.string.desktop_native_plugin_main_failed');
    }
    if (mode === DESKTOP_NATIVE_PLUGIN_MODE_SESSION_HEADER) {
      return $r('app.string.desktop_native_plugin_session_failed');
    }
    if (mode === DESKTOP_NATIVE_PLUGIN_MODE_SHELL_OVERLAY) {
      return $r('app.string.desktop_native_plugin_shell_failed');
    }
    return $r('app.string.desktop_native_plugin_surface_failed');
  }

  private emptyRes(): Resource {
    return desktopNativePluginSurfaceMode(this.mode) === DESKTOP_NATIVE_PLUGIN_MODE_MAIN_PANEL ?
      $r('app.string.desktop_native_plugin_main_empty') : $r('app.string.desktop_native_plugin_surface_empty');
  }

  /**
   * 全局浮层的加载 / 失败态：一块有界、可关闭的卡片，四周留空让原生工作台照常接收点击。
   * 卡片外层的 100% 容器用 `HitTestMode.Transparent`（子节点照常响应，不阻塞下层兄弟）。
   */
  @Builder
  private shellStateCard() {
    if (this.surfaceState !== STATE_READY) {
      Column() {
        Column({ space: 10 }) {
          if (this.surfaceState === STATE_LOADING) {
            Progress({ value: 25, total: 100, type: ProgressType.Linear }).width(140)
          }
          Text(this.surfaceState === STATE_UNAVAILABLE ? this.unavailableRes() :
            this.surfaceState === STATE_FAILED ? this.failedRes() : this.loadingRes())
            .fontSize(13).fontColor($r('sys.color.font_secondary')).textAlign(TextAlign.Center)
          if (this.surfaceState === STATE_UNAVAILABLE) {
            Text($r('app.string.desktop_native_plugin_surface_origin'))
              .fontSize(11).fontColor($r('sys.color.font_tertiary')).textAlign(TextAlign.Center)
          }
          Row({ space: 8 }) {
            if (this.surfaceState === STATE_FAILED) {
              Button($r('app.string.desktop_native_plugin_surface_retry'), { buttonStyle: ButtonStyleMode.NORMAL })
                .key('desktopNativePluginShellRetry').height(32).fontSize(12).focusOnTouch(false)
                .constraintSize({ minWidth: 64 }).padding({ left: 12, right: 12 }).borderRadius(8)
                .backgroundColor(Color.Transparent).border({ width: 0.5, color: $r('app.color.workspace_border') })
                .fontColor($r('sys.color.font_primary')).onClick((): void => { this.reload(); })
            }
            Button($r('app.string.desktop_native_plugin_shell_close'), { buttonStyle: ButtonStyleMode.NORMAL })
              .key('desktopNativePluginShellClose').height(32).fontSize(12).focusOnTouch(false)
              .constraintSize({ minWidth: 64 }).padding({ left: 12, right: 12 }).borderRadius(8)
              .backgroundColor(Color.Transparent).border({ width: 0.5, color: $r('app.color.workspace_border') })
              .fontColor($r('sys.color.font_primary')).onClick((): void => { this.onClose(); })
          }
        }
        .width('86%').constraintSize({ minWidth: 220, maxWidth: 320 })
        .padding({ left: 16, right: 16, top: 16, bottom: 16 }).borderRadius(16)
        .backgroundColor($r('app.color.workspace_panel'))
        .border({ width: 0.5, color: $r('app.color.workspace_border') })
        .shadow({ radius: 20, offsetX: 0, offsetY: 3, color: '#17000000' })
        .accessibilityDescription(this.headerRes())
      }
      .width('100%').height('100%').justifyContent(FlexAlign.Center).alignItems(HorizontalAlign.Center)
      .hitTestBehavior(HitTestMode.Transparent)
    }
  }

  @Builder
  private statusOverlay() {
    if (this.shellOverlayMode()) {
      this.shellStateCard()
    } else if (this.surfaceState === STATE_LOADING) {
      Column({ space: 10 }) {
        Progress({ value: 25, total: 100, type: ProgressType.Linear }).width(160)
        Text(this.loadingRes())
          .fontSize(13).fontColor($r('sys.color.font_secondary')).textAlign(TextAlign.Center)
          .padding({ left: 24, right: 24 })
      }.width('100%').height('100%').justifyContent(FlexAlign.Center)
      .hitTestBehavior(HitTestMode.None)
    } else if (this.surfaceState === STATE_UNAVAILABLE || this.surfaceState === STATE_FAILED) {
      Column({ space: 12 }) {
        Text(this.surfaceState === STATE_UNAVAILABLE ? this.unavailableRes() : this.failedRes())
          .fontSize(13).fontColor($r('sys.color.font_secondary')).textAlign(TextAlign.Center)
          .padding({ left: 24, right: 24 })
        if (this.surfaceState === STATE_UNAVAILABLE) {
          Text($r('app.string.desktop_native_plugin_surface_origin'))
            .fontSize(11).fontColor($r('sys.color.font_tertiary')).textAlign(TextAlign.Center)
            .padding({ left: 24, right: 24 })
        }
        if (this.surfaceState === STATE_FAILED) {
          Button($r('app.string.desktop_native_plugin_surface_retry'), { buttonStyle: ButtonStyleMode.NORMAL })
            .key('desktopNativePluginSurfaceRetry').height(36).fontSize(13)
            .constraintSize({ minWidth: 72 }).padding({ left: 14, right: 14 }).borderRadius(10)
            .backgroundColor(Color.Transparent).border({ width: 0.5, color: $r('app.color.workspace_border') })
            .fontColor($r('sys.color.font_primary'))
            .onClick((): void => { this.reload(); })
        }
      }.width('100%').height('100%').justifyContent(FlexAlign.Center)
    }
  }

  @Builder
  private selectorRow() {
    Column({ space: 8 }) {
      Row({ space: 12 }) {
        Text(this.headerRes())
          .fontSize(14).fontWeight(FontWeight.Medium).fontColor($r('sys.color.font_primary'))
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
        Button($r('app.string.desktop_native_plugin_surface_reload'), { buttonStyle: ButtonStyleMode.TEXTUAL })
          .key('desktopNativePluginSurfaceReload').height(32).fontSize(12)
          .padding({ left: 8, right: 8 }).borderRadius(8)
          .focusOnTouch(false)
          .onClick((): void => { this.reload(); })
        if (desktopNativePluginSurfaceMode(this.mode) === DESKTOP_NATIVE_PLUGIN_MODE_MAIN_PANEL ||
          desktopNativePluginSurfaceMode(this.mode) === DESKTOP_NATIVE_PLUGIN_MODE_SESSION_HEADER) {
          Button($r('app.string.desktop_native_plugin_main_close'), { buttonStyle: ButtonStyleMode.TEXTUAL })
            .key(desktopNativePluginSurfaceMode(this.mode) === DESKTOP_NATIVE_PLUGIN_MODE_SESSION_HEADER ?
              'desktopNativePluginSessionClose' : 'desktopNativePluginMainClose').height(32).fontSize(12)
            .padding({ left: 8, right: 8 }).borderRadius(8)
            .focusOnTouch(false)
            .onClick((): void => { this.onClose(); })
        }
      }.width('100%').alignItems(VerticalAlign.Center)
      if (this.sections.length > 0) {
        Flex({ direction: FlexDirection.Row, wrap: FlexWrap.Wrap, justifyContent: FlexAlign.Start }) {
          ForEach(this.sections, (row: DesktopNativePluginSection): void => {
            Button(safeDesktopNativePluginLabel(row.label, row.id), { buttonStyle: ButtonStyleMode.NORMAL })
              .key('desktopNativePluginSurfaceSection-' + row.id)
              .height(32).fontSize(12).fontWeight(this.selected === row.id ? FontWeight.Medium : FontWeight.Normal)
              .constraintSize({ minWidth: 64, maxWidth: 220 })
              .padding({ left: 12, right: 12 }).borderRadius(8)
              .backgroundColor(this.selected === row.id ? $r('sys.color.brand') : Color.Transparent)
              .border({ width: this.selected === row.id ? 0 : 0.5, color: $r('app.color.workspace_border') })
              .fontColor(this.selected === row.id ? Color.White : $r('sys.color.font_primary'))
              .accessibilitySelected(this.selected === row.id)
              .accessibilityText(safeDesktopNativePluginLabel(row.label, row.id))
              .onClick((): void => { this.choose(row.id); })
          }, (row: DesktopNativePluginSection): string => row.id)
        }.width('100%')
      } else if (this.catalogReady &&
        desktopNativePluginSurfaceMode(this.mode) !== DESKTOP_NATIVE_PLUGIN_MODE_SESSION_HEADER) {
        // 会话工具页的可切换分区是可选项：页面 ready 而没有分区就只是"没有可切换项"，
        // 不能把一句"尚未提供分区"盖在原版工具页上（会话头部浮层因此不显示这行）。
        Text(this.emptyRes())
          .fontSize(12).fontColor($r('sys.color.font_tertiary')).width('100%')
      }
      if (this.notice.length > 0) {
        Text(this.notice).fontSize(11).fontColor($r('app.color.workspace_status_error')).width('100%')
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
    .padding({ left: this.compact ? 16 : 20, right: this.compact ? 16 : 20, top: 12, bottom: 12 })
  }

  /** 页面底色：全局浮层透明（露出原生工作台），其余形态沿用设置面板 / 主区画布底色。 */
  private pageBackground(): ResourceColor {
    if (this.shellOverlayMode()) {
      return Color.Transparent;
    }
    return desktopNativePluginSurfaceMode(this.mode) === DESKTOP_NATIVE_PLUGIN_MODE_MAIN_PANEL ?
      $r('app.color.workspace_canvas') : $r('app.color.desktop_settings_panel');
  }

  @Builder
  private pageWeb() {
    Web({ src: 'about:blank', controller: this.controller, incognitoMode: true })
      .key('desktopNativePluginSurfacePage')
      .darkMode(WebDarkMode.Auto)
      .forceDarkAccess(false)
      .accessibilityText(this.headerRes())
      .width('100%').height('100%')
      .backgroundColor(this.pageBackground())
      .opacity(this.surfaceState === STATE_READY ? 1 : 0)
      .hitTestBehavior(this.surfaceState === STATE_READY ? HitTestMode.Default : HitTestMode.None)
      .accessibilityLevel(this.surfaceState === STATE_READY ? 'auto' : 'no-hide-descendants')
      .javaScriptAccess(true)
      .domStorageAccess(true)
      .databaseAccess(false)
      .fileAccess(false)
      .geolocationAccess(false)
      .mixedMode(MixedMode.None)
      .allowWindowOpenMethod(false)
      .multiWindowAccess(false)
      .runJavaScriptOnDocumentStart(this.startScripts())
      .onControllerAttached((): void => {
        this.controllerAttached = true;
        this.loadSurface();
      })
      .onPageBegin((event: OnPageBeginEvent): void => {
        // 失败时会把 src 退回 about:blank；那次 begin 不能把失败卡改回"加载中"。
        if (event.url === 'about:blank') {
          return;
        }
        this.stop();
        this.documentEpoch++;
        this.busy = false;
        this.readyDoc = false;
        this.surfaceState = STATE_LOADING;
      })
      .onPageEnd((event: OnPageEndEvent): void => {
        if (!this.alive || !this.acceptDocument(event.url)) {
          return;
        }
        this.readyDoc = true;
        this.bridgeDeadline = Date.now() + (this.pageHost() ?
          this.navigationTimeout() : BRIDGE_TIMEOUT_MS);
        this.startPolling();
        this.poll().catch((): void => {});
      })
      .onErrorReceive((event: OnErrorReceiveEvent): void => {
        if (this.alive && event.request.isMainFrame()) {
          this.fail();
        }
      })
      .onHttpErrorReceive((event: OnHttpErrorReceiveEvent): void => {
        if (this.alive && event.request.isMainFrame() && event.response.getResponseCode() >= 400) {
          this.fail();
        }
      })
      .onRenderExited((_event: OnRenderExitedEvent): void => {
        if (this.alive) {
          this.fail();
        }
      })
      .onLoadIntercept((event: OnLoadInterceptEvent): boolean => this.intercept(event))
      .onPermissionRequest((event: OnPermissionRequestEvent): void => { event.request.deny(); })
      .onShowFileSelector((event: OnShowFileSelectorEvent): boolean => {
        event.result.handleFileList([]);
        return true;
      })
      .onAlert((event: OnAlertEvent): boolean => { event.result.handleCancel(); return true; })
      .onConfirm((event: OnConfirmEvent): boolean => { event.result.handleCancel(); return true; })
      .onPrompt((event: OnPromptEvent): boolean => { event.result.handleCancel(); return true; })
  }

  build() {
    Column({ space: 0 }) {
      if (!this.shellOverlayMode()) {
        this.selectorRow()
        Divider().color($r('sys.color.comp_divider'))
      }
      Stack({ alignContent: Alignment.TopStart }) {
        if (this.surfaceState !== STATE_UNAVAILABLE) {
          this.pageWeb()
        }
        this.statusOverlay()
      }.width('100%').layoutWeight(1)
    }
    .width('100%').height('100%')
    .backgroundColor(this.pageBackground())
    // 全局浮层：就绪前整块不拦点击（下层原生工作台照常可用），就绪后由页面接管这一层。
    .hitTestBehavior(this.shellOverlayMode() && this.surfaceState !== STATE_READY ?
      HitTestMode.Transparent : HitTestMode.Default)
    .onVisibleAreaChange([0.0, 1.0], (isVisible: boolean, ratio: number): void => {
      this.hostVisible = isVisible || ratio > 0;
      if (this.hostVisible) {
        this.startPolling();
        this.poll().catch((): void => {});
      } else {
        this.stop();
      }
    })
  }
}
