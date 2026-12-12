import { webview } from '@kit.ArkWeb';
import { emitter } from '@kit.BasicServicesKit';
import { url } from '@kit.ArkTS';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { getBoolean, getString, parseJson, RpcCancellation } from 'connection';
import { DesktopHostActions, desktopHostItems } from './DesktopHostActions';
import { desktopNativePluginOrigin, desktopNativePluginTarget } from './DesktopNativePluginSurface';
import { DESKTOP_WORKSPACE_SKIN_IMAGE_CHARS, DESKTOP_WORKSPACE_SKIN_READ,
  DESKTOP_WORKSPACE_SKIN_STORAGE_EVENT, desktopWorkspaceSkinOrigin, desktopWorkspaceSkinStart } from './DesktopWorkspaceSkinScript';

/**
 * 原版 Maid Atelier 皮肤的原生绘制层。
 *
 * 原版皮肤的图形只存在于 WebUI 的插件运行时里。这里不改插件、不读文件路径，也不
 * 常驻浏览器：确认**任一款皮肤插件**（模块名带 `-skin-`）已启用后，临时挂一块
 * 1vp、不可见、不可命中、从辅助树隐藏的同源 ArkWeb，用与其它原生插件面相同的
 * `desktopNativePluginTarget/Origin` 在 document-start 注入原版皮肤脚本，等页面把
 * `{ state, backdrop, trim }` 收口成数据 URI 后立刻销毁 ArkWeb，再由原生 Stack / Image
 * 把背景与顶饰画出来。
 *
 * 安全边界：
 *   · 只接受 `data:image/(png|webp|jpeg);base64,...`，每张图有独立长度上限，不读路径；
 *   · 只加载与启动地址同源的主帧，外源主帧一律取消；
 *   · 不注册任何 JavaScript 代理，不注入会话 ID，不新增接口权限；
 *   · 整层 `HitTestMode.None` 且 `no-hide-descendants`，父 / 子都不接管原生输入与辅助树。
 */

/** 原版皮肤在同一份探针里顺带给出的侧栏顶饰图与输入框花边。 */
export interface DesktopOriginalSkinArtwork {
  swag: string;
  corner: string;
  composerLace: string;
}

/**
 * 皮肤插件识别段：只按模块名里的 `-skin-`，**不点名具体包**。
 *
 * 原生绘制只认**契约**——探针页读到的 `--maid-*` 图形变量；所以 maid、它的 fork、以及任何
 * 沿用同一变量契约的皮肤包都走同一条路。只声明 CSS/DOM、不提供这些变量的皮肤（例如
 * `@smalltailqwq/dsh-client-ui-skin-deep-whale-manager`）会让探针挂载、读不到图形、随即
 * 自行卸载，原生区域保持原样（2026-12-12 真机：原生三点像素与该皮肤开关前后逐位相同）。
 */
const SKIN_PLUGIN_SEGMENT: string = '-skin-';
const SKIN_DIAG_DOMAIN: number = 0xD50F;
const SKIN_DIAG_TAG: string = 'DshDesktopSkin';
const SKIN_IMAGE_DATA: RegExp = new RegExp('^data:image/(png|webp|jpeg);base64,[A-Za-z0-9+/]+={0,2}$');
/** 从挂载隐藏 ArkWeb 到必须收口的容忍上限。 */
const SKIN_TIMEOUT_MS: number = 9000;
/** 页面收口字段的轮询周期。 */
const SKIN_POLL_MS: number = 250;

function skinImage(value: string): string {
  return value.length <= DESKTOP_WORKSPACE_SKIN_IMAGE_CHARS && SKIN_IMAGE_DATA.test(value) ? value : '';
}

/** 是不是皮肤插件：只认模块名里的 `-skin-` 段，具体包由探针的图形契约决定画不画。 */
function isSkinPlugin(moduleName: string): boolean {
  return moduleName.includes(SKIN_PLUGIN_SEGMENT);
}

@Component
export struct DesktopOriginalSkin {
  @Prop @Watch('reload') launchUrl: string = '';
  @Prop @Watch('reload') appearance: string = '';
  @Prop @Watch('pluginManagerChanged') pluginManagerEpoch: number = 0;
  host?: DesktopHostActions;
  /** 背景收口成功时把同一代的实际侧栏顶饰与输入框花边交回宿主；默认空操作。 */
  onArtwork: (artwork: DesktopOriginalSkinArtwork) => void = (): void => {};

  @State private backdrop: string = '';
  @State private trim: string = '';
  @State private webMounted: boolean = false;

  private alive: boolean = false;
  private generation: number = 0;
  private origin: string = '';
  private target: string = '';
  private controller: webview.WebviewController = new webview.WebviewController();
  private controllerAttached: boolean = false;
  private documentEpoch: number = 0;
  private readyDoc: boolean = false;
  private busy: boolean = false;
  private timer: number = -1;
  private storageRefreshTimer: number = -1;
  private storageRevision: number = 0;
  private sampleStorageRevision: number = 0;
  private storageRetryRevision: number = -1;
  private storageDirty: boolean = false;
  private deadline: number = 0;
  private artworkSwag: string = '';
  private artworkCorner: string = '';
  private artworkComposerLace: string = '';
  private pluginManagerRead?: RpcCancellation;
  private knownEnabled?: boolean;
  private storageInvalidationCallback: ((data: emitter.GenericEventData<string>) => void) | undefined = undefined;

  aboutToAppear(): void {
    this.alive = true;
    this.storageInvalidationCallback = (data: emitter.GenericEventData<string>): void => {
      this.storageInvalidated(data.data ?? '');
    };
    emitter.on<string>(DESKTOP_WORKSPACE_SKIN_STORAGE_EVENT, this.storageInvalidationCallback);
    this.reload();
  }

  aboutToDisappear(): void {
    this.alive = false;
    this.generation += 1;
    if (this.storageRefreshTimer >= 0) {
      clearTimeout(this.storageRefreshTimer);
      this.storageRefreshTimer = -1;
    }
    const storageCallback: ((data: emitter.GenericEventData<string>) => void) | undefined =
      this.storageInvalidationCallback;
    this.storageInvalidationCallback = undefined;
    if (storageCallback !== undefined) {
      emitter.off<string>(DESKTOP_WORKSPACE_SKIN_STORAGE_EVENT, storageCallback);
    }
    this.pluginManagerRead?.cancel();
    this.pluginManagerRead = undefined;
    this.knownEnabled = undefined;
    this.storageDirty = false;
    this.storageRevision = 0;
    this.sampleStorageRevision = 0;
    this.storageRetryRevision = -1;
    this.stop();
    this.controllerAttached = false;
    this.readyDoc = false;
    this.busy = false;
    this.webMounted = false;
    this.backdrop = '';
    this.trim = '';
    this.emitArtwork('', '', '');
  }

  /** Storage events carry only an origin invalidation; current page and Host state are re-read locally. */
  private storageInvalidated(origin: string): void {
    const generation: number = this.generation;
    const host: DesktopHostActions | undefined = this.host;
    const launchUrl: string = this.launchUrl;
    const appearance: string = this.appearance;
    const originMatches: boolean = origin.length > 0 && origin === desktopWorkspaceSkinOrigin(launchUrl);
    if (!this.alive || host === undefined || !originMatches) {
      hilog.debug(SKIN_DIAG_DOMAIN, SKIN_DIAG_TAG,
        'storage invalidation rejected alive=%{public}s host=%{public}s originMatch=%{public}s',
        String(this.alive), String(host !== undefined), String(originMatches));
      return;
    }
    this.storageRevision++;
    this.storageDirty = true;
    hilog.debug(SKIN_DIAG_DOMAIN, SKIN_DIAG_TAG,
      'storage invalidation accepted enabledKnown=%{public}s revision=%{public}d samplerMounted=%{public}s',
      String(this.knownEnabled !== undefined), this.storageRevision, String(this.webMounted));
    if (this.webMounted) { return; }
    this.scheduleStorageRefresh(generation, host, launchUrl, appearance, 100);
  }

  private scheduleStorageRefresh(generation: number, host: DesktopHostActions, launchUrl: string,
    appearance: string, delayMs: number): void {
    if (this.storageRefreshTimer >= 0) { clearTimeout(this.storageRefreshTimer); }
    this.storageRefreshTimer = setTimeout((): void => {
      this.storageRefreshTimer = -1;
      if (!this.current(generation, host, launchUrl, appearance) ||
        !this.storageDirty || this.webMounted) { return; }
      hilog.debug(SKIN_DIAG_DOMAIN, SKIN_DIAG_TAG, 'storage resample loader-check generation=%{public}d', generation);
      this.checkPlugin(generation, host, launchUrl, appearance);
    }, delayMs);
  }

  private scheduleDirtyRetry(): void {
    const host: DesktopHostActions | undefined = this.host;
    const launchUrl: string = this.launchUrl;
    const appearance: string = this.appearance;
    const generation: number = this.generation;
    if (!this.alive || !this.storageDirty || this.knownEnabled !== true || host === undefined ||
      this.storageRetryRevision === this.storageRevision) { return; }
    this.storageRetryRevision = this.storageRevision;
    this.scheduleStorageRefresh(generation, host, launchUrl, appearance, SKIN_POLL_MS);
  }

  /** 换宿主 / 换地址 / 换外观都从零开始：旧代次立刻作废，旧图先清掉。 */
  private reload(): void {
    this.stop();
    if (this.storageRefreshTimer >= 0) {
      clearTimeout(this.storageRefreshTimer);
      this.storageRefreshTimer = -1;
    }
    this.pluginManagerRead?.cancel();
    this.pluginManagerRead = undefined;
    this.knownEnabled = undefined;
    this.storageDirty = false;
    this.storageRevision = 0;
    this.sampleStorageRevision = 0;
    this.storageRetryRevision = -1;
    this.generation += 1;
    this.documentEpoch += 1;
    this.controllerAttached = false;
    this.readyDoc = false;
    this.busy = false;
    this.origin = '';
    this.target = '';
    this.deadline = 0;
    this.webMounted = false;
    this.backdrop = '';
    this.trim = '';
    this.emitArtwork('', '', '');
    const generation: number = this.generation;
    const host: DesktopHostActions | undefined = this.host;
    const launchUrl: string = this.launchUrl;
    const appearance: string = this.appearance;
    if (!this.alive || host === undefined || launchUrl.length === 0) {
      return;
    }
    setTimeout((): void => { this.checkPlugin(generation, host, launchUrl, appearance); }, 0);
  }

  /** Host 重连或插件管理器事件都先比较真实启用位，重复事件不重采。 */
  private pluginManagerChanged(): void {
    const generation: number = this.generation;
    const host: DesktopHostActions | undefined = this.host;
    const launchUrl: string = this.launchUrl;
    const appearance: string = this.appearance;
    if (!this.alive || host === undefined || launchUrl.length === 0) { return; }
    this.checkPlugin(generation, host, launchUrl, appearance);
  }

  private checkPlugin(generation: number, host: DesktopHostActions, launchUrl: string, appearance: string): void {
    if (!this.current(generation, host, launchUrl, appearance)) { return; }
    this.pluginManagerRead?.cancel();
    const cancellation: RpcCancellation = new RpcCancellation();
    this.pluginManagerRead = cancellation;
    this.probe(generation, host, launchUrl, appearance, cancellation).catch((): void => {});
  }

  private current(generation: number, host: DesktopHostActions, launchUrl: string, appearance: string): boolean {
    return this.alive && generation === this.generation && this.host === host &&
      this.launchUrl === launchUrl && this.appearance === appearance;
  }

  /** 只在实际值变化时回调，重复读数不触发宿主更新。 */
  private emitArtwork(swag: string, corner: string, composerLace: string): void {
    if (swag === this.artworkSwag && corner === this.artworkCorner &&
      composerLace === this.artworkComposerLace) {
      return;
    }
    this.artworkSwag = swag;
    this.artworkCorner = corner;
    this.artworkComposerLace = composerLace;
    this.onArtwork({ swag: swag, corner: corner, composerLace: composerLace });
  }

  /** 只认已启用、同代次的皮肤插件；插件不在就什么都不挂。 */
  private async probe(generation: number, host: DesktopHostActions, launchUrl: string,
    appearance: string, cancellation: RpcCancellation): Promise<void> {
    try {
      const result = await host.call('pluginManager/listPlugins', {}, SKIN_TIMEOUT_MS, undefined, undefined, cancellation);
      if (!this.current(generation, host, launchUrl, appearance) || cancellation.cancelled || !result.ok) {
        return;
      }
      const enabled: boolean = desktopHostItems(result).some((row: Object): boolean =>
        isSkinPlugin(getString(row, 'moduleName') ?? '') && getBoolean(row, 'enabled') === true);
      const previousEnabled: boolean | undefined = this.knownEnabled;
      const changed: boolean = previousEnabled !== undefined && previousEnabled !== enabled;
      this.knownEnabled = enabled;
      hilog.debug(SKIN_DIAG_DOMAIN, SKIN_DIAG_TAG,
        'loader enabled=%{public}s prior=%{public}s changed=%{public}s dirty=%{public}s mounted=%{public}s',
        String(enabled), String(previousEnabled === true), String(changed), String(this.storageDirty), String(this.webMounted));
      if (previousEnabled !== undefined && !changed && this.webMounted) { return; }
      if (previousEnabled !== undefined && !changed && !this.storageDirty) { return; }
      if (!enabled) {
        this.stop();
        this.generation += 1;
        this.documentEpoch += 1;
        this.webMounted = false;
        this.controllerAttached = false;
        this.readyDoc = false;
        this.busy = false;
        this.origin = '';
        this.target = '';
        this.storageDirty = false;
        this.storageRetryRevision = -1;
        this.backdrop = '';
        this.trim = '';
        this.emitArtwork('', '', '');
        return;
      }
      this.mountProbe(generation, launchUrl);
    } catch (_) {
      // 插件清单读不到时保留原生背景，不弹任何额外 UI。
    }
  }

  private mountProbe(generation: number, launchUrl: string): void {
    if (!this.alive || generation !== this.generation || this.knownEnabled !== true) { return; }
    const target: string = desktopNativePluginTarget(launchUrl);
    const origin: string = desktopNativePluginOrigin(launchUrl);
    if (target.length === 0 || origin.length === 0) { return; }
    this.origin = origin;
    this.target = target;
    this.controller = new webview.WebviewController();
    this.deadline = Date.now() + SKIN_TIMEOUT_MS;
    this.sampleStorageRevision = this.storageRevision;
    this.webMounted = true;
    hilog.debug(SKIN_DIAG_DOMAIN, SKIN_DIAG_TAG,
      'sampler started generation=%{public}d dirty=%{public}s clearMissing=%{public}s',
      generation, String(this.storageDirty), String(this.storageDirty));
    this.startTimer();
  }

  private stop(): void {
    if (this.timer >= 0) {
      clearInterval(this.timer);
      this.timer = -1;
    }
  }

  private startTimer(): void {
    this.stop();
    this.timer = setInterval((): void => {
      this.tick();
    }, SKIN_POLL_MS);
  }

  private tick(): void {
    if (!this.alive || !this.webMounted) {
      this.stop();
      return;
    }
    if (Date.now() >= this.deadline) {
      hilog.debug(SKIN_DIAG_DOMAIN, SKIN_DIAG_TAG,
        'sampler deadline ready=%{public}s dirty=%{public}s', String(this.readyDoc), String(this.storageDirty));
      this.discard();
      return;
    }
    if (this.controllerAttached && this.readyDoc) {
      this.poll().catch((): void => {});
    }
  }

  private discard(): void {
    this.stop();
    this.webMounted = false;
    this.controllerAttached = false;
    this.readyDoc = false;
    this.busy = false;
    this.origin = '';
    this.target = '';
    this.scheduleDirtyRetry();
  }

  private retryStorageSample(): void {
    const host: DesktopHostActions | undefined = this.host;
    if (host === undefined || !this.storageDirty) { return; }
    this.stop();
    this.webMounted = false;
    this.controllerAttached = false;
    this.readyDoc = false;
    this.busy = false;
    this.origin = '';
    this.target = '';
    this.scheduleStorageRefresh(this.generation, host, this.launchUrl, this.appearance, 100);
  }

  /** Callback lease: stale ArkWeb instances may finish after the active probe was replaced. */
  private probeCurrent(controller: webview.WebviewController, generation: number): boolean {
    return this.alive && this.webMounted && controller === this.controller && generation === this.generation;
  }

  private probeAttached(controller: webview.WebviewController, generation: number): void {
    if (!this.probeCurrent(controller, generation)) { return; }
    this.controllerAttached = true;
    this.load();
  }

  private probePageBegin(controller: webview.WebviewController, generation: number): void {
    if (!this.probeCurrent(controller, generation)) { return; }
    this.documentEpoch += 1;
    this.readyDoc = false;
    this.busy = false;
    this.deadline = Date.now() + SKIN_TIMEOUT_MS;
  }

  private probePageEnd(controller: webview.WebviewController, generation: number, event: OnPageEndEvent): void {
    if (!this.probeCurrent(controller, generation) || !this.acceptDocument(event.url)) { return; }
    hilog.debug(SKIN_DIAG_DOMAIN, SKIN_DIAG_TAG, 'sampler document ready generation=%{public}d', generation);
    this.readyDoc = true;
    this.deadline = Date.now() + SKIN_TIMEOUT_MS;
    this.poll().catch((): void => {});
  }

  private probeFailed(controller: webview.WebviewController, generation: number): void {
    if (this.probeCurrent(controller, generation)) { this.discard(); }
  }

  private probeIntercept(controller: webview.WebviewController, generation: number,
    event: OnLoadInterceptEvent): boolean {
    return this.probeCurrent(controller, generation) ? this.intercept(event) : true;
  }

  private load(): void {
    if (!this.alive || !this.controllerAttached || !this.webMounted || this.target.length === 0) {
      return;
    }
    const generation: number = this.generation;
    setTimeout((): void => {
      if (!this.alive || generation !== this.generation || !this.controllerAttached || !this.webMounted) {
        return;
      }
      try {
        this.controller.loadUrl(this.target);
      } catch (_) {
        this.discard();
      }
    }, 50);
  }

  /** 单飞读数：同一时刻最多一次 runJavaScript 在飞，代次或文档一换就丢结果。 */
  private async poll(): Promise<void> {
    if (!this.alive || !this.controllerAttached || !this.readyDoc || this.busy || !this.webMounted) {
      return;
    }
    const generation: number = this.generation;
    const epoch: number = this.documentEpoch;
    this.busy = true;
    try {
      if (!this.acceptDocument(this.controller.getUrl())) {
        return;
      }
      const text: string = await this.controller.runJavaScript(DESKTOP_WORKSPACE_SKIN_READ);
      if (!this.alive || generation !== this.generation || epoch !== this.documentEpoch) {
        return;
      }
      this.consume(text);
    } catch (_) {
      // 页面还没收口时继续等下一拍，超时由 deadline 兜底。
    } finally {
      if (generation === this.generation && epoch === this.documentEpoch) {
        this.busy = false;
      }
    }
  }

  private consume(text: string): void {
    const parsed: Object | undefined = parseJson(text);
    const value: Object | undefined = typeof parsed === 'string' ? parseJson(parsed) : parsed;
    const state: string = getString(value, 'state') ?? '';
    if (state === 'failed') {
      this.discard();
      return;
    }
    if (state === 'none') {
      hilog.debug(SKIN_DIAG_DOMAIN, SKIN_DIAG_TAG,
        'sampler result none storageRevision=%{public}d sampleRevision=%{public}d',
        this.storageRevision, this.sampleStorageRevision);
      if (this.storageRevision !== this.sampleStorageRevision) {
        this.storageDirty = true;
        this.retryStorageSample();
        return;
      }
      this.storageDirty = false;
      this.storageRetryRevision = -1;
      this.backdrop = '';
      this.trim = '';
      this.emitArtwork('', '', '');
      return;
    }
    if (state !== 'ready') {
      return;
    }
    const backdrop: string = skinImage(getString(value, 'backdrop') ?? '');
    const trim: string = skinImage(getString(value, 'trim') ?? '');
    const swag: string = skinImage(getString(value, 'sidebarSwag') ?? '');
    const corner: string = skinImage(getString(value, 'sidebarCorner') ?? '');
    const composerLace: string = skinImage(getString(value, 'composerLace') ?? '');
    if (backdrop.length === 0) {
      this.discard();
      return;
    }
    if (this.storageRevision !== this.sampleStorageRevision) {
      this.storageDirty = true;
      this.retryStorageSample();
      return;
    }
    // 成功收图后不再保留浏览器：隐藏 ArkWeb 立即从树里移除。
    this.stop();
    this.webMounted = false;
    this.controllerAttached = false;
    this.readyDoc = false;
    this.origin = '';
    this.target = '';
    this.backdrop = backdrop;
    this.trim = trim;
    this.emitArtwork(swag, corner, composerLace);
    this.storageDirty = false;
    this.storageRetryRevision = -1;
    hilog.debug(SKIN_DIAG_DOMAIN, SKIN_DIAG_TAG,
      'sampler result ready backdrop=%{public}s trim=%{public}s swag=%{public}s lace=%{public}s',
      String(backdrop.length > 0), String(trim.length > 0), String(swag.length > 0), String(composerLace.length > 0));
  }

  /** 主文档只认同源，且不是空页 / srcdoc。 */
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

  /** 外源主帧一律取消；子帧保持页面自己的需要。 */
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

  private startScripts(): Array<ScriptItem> {
    if (this.origin.length === 0) {
      return [];
    }
    try {
    const script: string = desktopWorkspaceSkinStart(this.origin, this.appearance, this.storageDirty);
      if (script.length === 0) {
        return [];
      }
      const item: ScriptItem = { script: script, scriptRules: ['*'] };
      return [item];
    } catch (_) {
      return [];
    }
  }

  /** 隐藏的 1vp 采集器：不可见、不可命中、从辅助树隐藏，也不参与布局。 */
  @Builder
  private probeWeb(controller: webview.WebviewController, generation: number) {
    Web({ src: 'about:blank', controller: controller, incognitoMode: false })
      .width('100%')
      .height(1)
      .opacity(0)
      .position({ x: 0, y: 0 })
      .hitTestBehavior(HitTestMode.None)
      .accessibilityLevel('no-hide-descendants')
      .javaScriptAccess(true)
      .domStorageAccess(true)
      .databaseAccess(false)
      .fileAccess(false)
      .geolocationAccess(false)
      .darkMode(WebDarkMode.Auto)
      .forceDarkAccess(false)
      .mixedMode(MixedMode.None)
      .allowWindowOpenMethod(false)
      .multiWindowAccess(false)
      .runJavaScriptOnDocumentStart(this.startScripts())
      .onControllerAttached((): void => {
        this.probeAttached(controller, generation);
      })
      .onPageBegin((_event: OnPageBeginEvent): void => {
        this.probePageBegin(controller, generation);
      })
      .onPageEnd((event: OnPageEndEvent): void => {
        this.probePageEnd(controller, generation, event);
      })
      .onErrorReceive((event: OnErrorReceiveEvent): void => {
        if (event.request.isMainFrame()) { this.probeFailed(controller, generation); }
      })
      .onHttpErrorReceive((event: OnHttpErrorReceiveEvent): void => {
        if (event.request.isMainFrame() && event.response.getResponseCode() >= 400) {
          this.probeFailed(controller, generation);
        }
      })
      .onRenderExited((_event: OnRenderExitedEvent): void => {
        this.probeFailed(controller, generation);
      })
      .onLoadIntercept((event: OnLoadInterceptEvent): boolean => this.probeIntercept(controller, generation, event))
      .onPermissionRequest((event: OnPermissionRequestEvent): void => {
        event.request.deny();
      })
  }

  build() {
    Stack({ alignContent: Alignment.Top }) {
      if (this.backdrop.length > 0) {
        // 原版背景铺满，降低不透明度保证上方原生文字仍然耐读。
        Image(this.backdrop)
          .width('100%')
          .height('100%')
          .objectFit(ImageFit.Cover)
          .opacity(0.36)
          .draggable(false)
          .hitTestBehavior(HitTestMode.None)
          .accessibilityLevel('no-hide-descendants')
      }
      if (this.trim.length > 0) {
        // 复用插件的横向平铺方式，把装饰限定在原生会话标题区内。
        Column()
          .width('100%')
          .height(36)
          .backgroundImage(this.trim, ImageRepeat.X)
          .backgroundImageSize({ height: 149 })
          .backgroundImagePosition({ x: 0, y: -4 })
          .clip(true)
          .opacity(0.42)
          .hitTestBehavior(HitTestMode.None)
          .accessibilityLevel('no-hide-descendants')
      }
      if (this.webMounted) {
        this.probeWeb(this.controller, this.generation)
      }
    }
    .width('100%')
    .height('100%')
    .hitTestBehavior(HitTestMode.None)
    .accessibilityLevel('no-hide-descendants')
  }
}
