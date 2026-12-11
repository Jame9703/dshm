import { webview } from '@kit.ArkWeb';
import { window, display } from '@kit.ArkUI';
import { BusinessError } from '@kit.BasicServicesKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { common } from '@kit.AbilityKit';
import { url } from '@kit.ArkTS';
import { PetWindowHolder } from './PetWindowHolder';

const DOMAIN: number = 0xD004;
const TAG: string = 'entry/pet';
/** 与 dsh-pet preload.js 同名的桥；回调由 runJavaScript 调 __DSHM_PET_DELIVER__。 */
class PetBridge {
  controller: webview.WebviewController | undefined = undefined;
  private interactive: boolean = true;
  private pageActive: boolean = false;
  private busy: boolean = false;
  private touchableState: boolean = true;
  private pulseTimer: number = -1;
  private pulseRestoreTimer: number = -1;
  /** 最近一次成功下发的可触区域（窗口内 px，四元组）；空 = 未启用按区域可触。 */
  private lastArea: number[] = [];
  private lastAreaAt: number = 0;

  /**
   * 【2026-11-27 跟手度修复】
   *
   * 原实现每帧都同时调 `moveWindowTo` + `resize`，且不合并：
   *   · 拖动时尺寸根本不变，`resize` 是纯浪费（窗口系统一次矩形变更 ≈ 一次合成）；
   *   · 逐帧串行下发会让窗口系统排队，JS 已经移到新位置了，窗口还在补旧帧 ⇒
   *     "手感发飘 / 追不上手指"。
   *
   * 现在三件事：
   *   ① **合并帧**：上一次 move/resize 未 settle 时只记录最新参数，settle 后再应用
   *      最后一帧（中间帧直接丢弃，视觉上等价，窗口系统少排一队）；
   *   ② **尺寸/位置未变不发调用**（`Math.round` 后比较，避免亚像素抖动产生空操作）；
   *   ③ 触摸区域仍在 settle 后重设（SDK 要求，见原注释）。
   */
  private boundsBusy: boolean = false;
  private pendingBounds: number[] | undefined = undefined;
  private lastWinX: number = Number.NaN;
  private lastWinY: number = Number.NaN;
  private lastWinW: number = Number.NaN;
  private lastWinH: number = Number.NaN;

  setBounds(x: number, y: number, w: number, h: number, boxX: number, boxY: number,
    size: number, bottomPad: number, vx: number, vy: number, marginL: number, marginT: number): void {
    if (!this.pageActive) {
      return;
    }
    const sub: window.Window | undefined = PetWindowHolder.sub;
    if (sub === undefined) {
      return;
    }
    /* 包围盒必须每帧更新：setTouchableAreas 依赖它，且与窗口矩形解耦。 */
    PetWindowHolder.boxX = boxX;
    PetWindowHolder.boxY = boxY;
    PetWindowHolder.boxSize = size;
    if (this.boundsBusy) {
      this.pendingBounds = [x, y, w, h];
      return;
    }
    this.applyBounds(x, y, w, h);
  }

  /** 应用一帧窗口矩形；完成后取合并期间的最新一帧继续。 */
  private applyBounds(x: number, y: number, w: number, h: number): void {
    const sub: window.Window | undefined = PetWindowHolder.sub;
    if (sub === undefined) {
      return;
    }
    const nx: number = Math.round(x);
    const ny: number = Math.round(y);
    const nw: number = Math.round(w);
    const nh: number = Math.round(h);
    const needMove: boolean = nx !== this.lastWinX || ny !== this.lastWinY;
    const needResize: boolean = nw !== this.lastWinW || nh !== this.lastWinH;
    if (!needMove && !needResize) {
      this.applyTouchableAreas();
      return;
    }
    this.lastWinX = nx;
    this.lastWinY = ny;
    this.lastWinW = nw;
    this.lastWinH = nh;
    this.boundsBusy = true;
    const moved: Promise<void> = needMove
      ? sub.moveWindowTo(nx, ny).catch((e: BusinessError): void => {
        hilog.info(DOMAIN, TAG, 'setBounds move rejected: %{public}d', e.code);
      })
      : Promise.resolve();
    const resized: Promise<void> = needResize
      ? sub.resize(nw, nh).catch((e: BusinessError): void => {
        hilog.info(DOMAIN, TAG, 'setBounds resize rejected: %{public}d', e.code);
      })
      : Promise.resolve();
    Promise.all([moved, resized]).then((): void => {
      this.applyTouchableAreas();
      this.finishBounds();
    }).catch((_e: Error): void => {
      this.finishBounds();
    });
  }

  private finishBounds(): void {
    this.boundsBusy = false;
    const pending: number[] | undefined = this.pendingBounds;
    if (pending !== undefined) {
      this.pendingBounds = undefined;
      this.applyBounds(pending[0], pending[1], pending[2], pending[3]);
    }
  }

  setInteractive(v: boolean): void {
    if (!this.pageActive) {
      return;
    }
    this.interactive = v;
    // 窗口常态可触：窗口已由 shim 收紧到「宠物∪可见UI+20px」，透明区点击损失不可感知；
    // 换取 hover 稳定（不再依赖 300ms 脉冲碰运气，点按/拖动/右键即时生效）。
    this.stopPulse();
    this.applyTouchable(true);
  }

  setInputBusy(v: boolean): void {
    if (!this.pageActive) {
      return;
    }
    this.busy = v;
    this.stopPulse();
    this.applyTouchable(true);
  }

  setInputRegions(json: string): void {
    if (!this.pageActive) {
      return;
    }
    // 插件侧上报的可触区域统一以「宠物本体包围盒」为准（setBounds 已带 boxX/boxY/size），
    // 这里只作为触发点，不信任 json 的坐标系（插件可能传屏幕坐标或 DOM 坐标）。
    this.applyTouchableAreas();
  }

  requestKeyboardFocus(): void {
  }

  setPageActive(v: boolean): void {
    this.pageActive = v;
    this.stopPulse();
    this.applyTouchable(v, true);
  }

  openDshSite(url: string): void {
    if (!this.pageActive) {
      return;
    }
    try {
      const ctx = getContext() as common.UIAbilityContext;
      ctx.openLink(url, { appLinkingOnly: false }).catch((e: BusinessError): void => {
        hilog.warn(DOMAIN, TAG, 'openDshSite failed: %{public}d', e.code);
      });
    } catch (e) {
      hilog.warn(DOMAIN, TAG, 'openDshSite context failed');
    }
  }

  focusDshHost(): void {
  }

  deliverDisplays(): void {
    if (!this.pageActive) {
      return;
    }
    const c: webview.WebviewController | undefined = this.controller;
    if (c === undefined) {
      return;
    }
    try {
      const d: display.Display = display.getDefaultDisplaySync();
      const rect: string = `{"x":0,"y":0,"width":${d.width},"height":${d.height}}`;
      const geo: string = `{"hull":${rect},"areas":[${rect}],"workAreas":[${rect}],"panels":[${rect}],"primaryIndex":0,"topInsetRatio":0}`;
      c.runJavaScript(`window.__DSHM_PET_DELIVER__ && window.__DSHM_PET_DELIVER__('displays', ${geo})`)
        .catch((e: BusinessError): void => {
          hilog.info(DOMAIN, TAG, 'deliverDisplays failed: %{public}d', e.code);
        });
    } catch (e) {
      // 忽略：渲染页会用 window.screen 兜底
    }
  }

  private applyTouchable(v: boolean, force: boolean = false): void {
    if (!force && this.touchableState === v) {
      return;
    }
    this.touchableState = v;
    const sub: window.Window | undefined = PetWindowHolder.sub;
    if (sub !== undefined) {
      sub.setWindowTouchable(v).catch((e: BusinessError): void => {
        hilog.info(DOMAIN, TAG, 'setInteractive rejected: %{public}d', e.code);
      });
    }
  }

  /**
   * 按宠物本体包围盒下发「窗口可触区域」：区域外点击穿透到桌面 / 下层应用。
   *
   * 背景（2026-11-23 用户反馈）：桌宠窗口 620×620，宠物本体只占中间一块，
   * 透明区域此前也整窗 `setWindowTouchable(true)` ⇒ 点在宠物旁边什么都不会发生。
   * 官方按区域方案是 `setTouchableAreas`，但它要求 `ohos.permission.SET_WINDOW_TOUCH_AREAS`
   * （system_basic，需 ACL）且 @since 26；拿不到权限时返回 201 —— 这时降级为整窗可触，
   * 保证宠物本身仍然可点，只是透明区继续吃点击。
   *
   * 注意：SDK 明文「窗口矩形变化后设置失效」，所以每次 move/resize 落地都要重设；
   * 用 2px 容差 + 120ms 节流，避免动画每帧都调。
   */
  private applyTouchableAreas(): void {
    const sub: window.Window | undefined = PetWindowHolder.sub;
    if (sub === undefined) {
      return;
    }
    const size: number = PetWindowHolder.boxSize;
    const bx: number = PetWindowHolder.boxX;
    const by: number = PetWindowHolder.boxY;
    if (!(size > 0) || bx < 0 || by < 0) {
      this.applyTouchable(true, true);
      return;
    }
    let rect: window.Rect;
    try {
      const r: window.Rect = sub.getWindowProperties().windowRect;
      const pad: number = 10;
      const l: number = Math.max(0, Math.round(bx - r.left - pad));
      const t: number = Math.max(0, Math.round(by - r.top - pad));
      const rr: number = Math.min(r.width, Math.round(bx - r.left + size + pad));
      const bb: number = Math.min(r.height, Math.round(by - r.top + size + pad));
      if (rr <= l || bb <= t) {
        this.applyTouchable(true, true);
        return;
      }
      rect = { left: l, top: t, width: rr - l, height: bb - t };
    } catch (e) {
      this.applyTouchable(true, true);
      return;
    }
    const now: number = Date.now();
    const prev: number[] = this.lastArea;
    const same: boolean = prev.length === 4
      && Math.abs(prev[0] - rect.left) <= 2 && Math.abs(prev[1] - rect.top) <= 2
      && Math.abs(prev[2] - rect.width) <= 2 && Math.abs(prev[3] - rect.height) <= 2;
    if (same && now - this.lastAreaAt < 120) {
      return;
    }
    this.lastArea = [rect.left, rect.top, rect.width, rect.height];
    this.lastAreaAt = now;
    try {
      sub.setTouchableAreas([rect]).catch((e: BusinessError): void => {
        // 201 = 缺 SET_WINDOW_TOUCH_AREAS（system_basic，需 ACL）；801 = 设备不支持
        hilog.info(DOMAIN, TAG, 'setTouchableAreas rejected: %{public}d，降级整窗可触', e.code);
        this.lastArea = [];
        this.applyTouchable(true, true);
      });
    } catch (e) {
      this.applyTouchable(true, true);
    }
  }

  private stopPulse(): void {
    if (this.pulseTimer >= 0) {
      clearInterval(this.pulseTimer);
      this.pulseTimer = -1;
    }
    if (this.pulseRestoreTimer >= 0) {
      clearTimeout(this.pulseRestoreTimer);
      this.pulseRestoreTimer = -1;
    }
  }

  /** 页面就绪后补一次：首帧时 setBounds 可能还没到，窗口矩形却已定。 */
  refreshTouchableAreas(): void {
    this.applyTouchableAreas();
  }
}

@Entry
@Component
struct PetWeb {
  @StorageProp('dshPetUrl') private url: string = '';
  @State private helperMounted: boolean = false;
  private bootstrapUrl: string = '';
  private origin: string = '';
  private authController: webview.WebviewController = new webview.WebviewController();
  private helperController: webview.WebviewController = new webview.WebviewController();
  private bridge: PetBridge = new PetBridge();
  private authAttached: boolean = false;
  private authGeneration: number = 0;
  private alive: boolean = false;
  private helperAttached: boolean = false;
  private helperLoaded: boolean = false;
  private helperEpoch: number = 0;
  private readyTimer: number = -1;
  private readyDeadline: number = 0;
  private readyBusy: boolean = false;

  aboutToAppear(): void {
    this.alive = true;
    this.origin = PetWindowHolder.origin;
    this.bootstrapUrl = PetWindowHolder.bootstrapUrl;
    this.helperMounted = this.bootstrapUrl.length === 0;
    this.bridge.controller = this.helperController;
    this.bridge.setPageActive(false);
  }

  aboutToDisappear(): void {
    this.alive = false;
    this.authGeneration++;
    this.bridge.setPageActive(false);
    this.stopReadyProbe();
  }

  private isCleanRoot(href: string): boolean {
    if (this.origin.length === 0) { return false; }
    try { const target: url.URL = url.URL.parseURL(href); return target.origin === url.URL.parseURL(this.origin).origin && target.pathname === '/' && target.search.length === 0; }
    catch (e) { return false; }
  }
  private sameOrigin(href: string): boolean {
    try { return url.URL.parseURL(href).origin === url.URL.parseURL(this.origin).origin; }
    catch (e) { return false; }
  }
  private isHelperUrl(href: string): boolean {
    if (this.origin.length === 0) { return false; }
    try { const target: url.URL = url.URL.parseURL(href); return target.origin === url.URL.parseURL(this.origin).origin && target.pathname.startsWith('/dsh-pet-native/'); }
    catch (e) { return false; }
  }
  private interceptAuth(event: OnLoadInterceptEvent): boolean {
    const href: string = event.data.getRequestUrl();
    if (href === 'about:blank' || href === 'about:srcdoc') { return false; }
    if (!this.sameOrigin(href)) { return true; }
    if (!event.data.isMainFrame()) { return false; }
    return href !== this.bootstrapUrl && !this.isCleanRoot(href);
  }
  private interceptHelper(event: OnLoadInterceptEvent): boolean {
    const href: string = event.data.getRequestUrl();
    if (href === 'about:blank' || href === 'about:srcdoc') { return false; }
    if (!this.sameOrigin(href)) { return true; }
    if (!event.data.isMainFrame()) { return false; }
    return !this.isHelperUrl(href);
  }
  private beginAuth(): void {
    if (!this.alive || !this.authAttached || this.helperMounted || this.bootstrapUrl.length === 0) { return; }
    const generation: number = this.authGeneration + 1;
    this.authGeneration = generation;
    setTimeout((): void => {
      if (!this.alive || !this.authAttached || this.helperMounted || generation !== this.authGeneration) { return; }
      try { this.authController.loadUrl(this.bootstrapUrl); }
      catch (e) { PetWindowHolder.pageFailed = true; hilog.warn(DOMAIN, TAG, 'pet auth navigation failed'); }
    }, 50);
  }
  private authPageEnd(href: string): void {
    if (!this.alive || this.helperMounted || !this.authAttached || !this.isCleanRoot(href)) { return; }
    this.authGeneration++;
    this.bootstrapUrl = '';
    PetWindowHolder.bootstrapUrl = '';
    AppStorage.setOrCreate<string>('dshLastHostToken', '');
    try { this.authController.clearHistory(); } catch (e) { /* no history is harmless */ }
    this.authAttached = false;
    this.helperMounted = true;
  }
  private helperPageBegin(): void {
    this.helperEpoch++;
    this.helperLoaded = false;
    this.readyBusy = false;
    this.stopReadyProbe();
    PetWindowHolder.pageReady = false;
  }
  private helperPageEnd(href: string): void {
    if (!this.alive || !this.isHelperUrl(href)) { return; }
    this.helperLoaded = true;
    this.readyDeadline = Date.now() + 8000;
    this.checkHelperRoot();
  }
  private checkHelperRoot(): void {
    if (!this.helperAttached || !this.helperLoaded || this.readyBusy) { return; }
    const epoch: number = this.helperEpoch;
    this.readyBusy = true;
    const script: string = "(function(){return location.pathname.indexOf('/dsh-pet-native/')===0&&!!document.getElementById('root')&&!!document.querySelector('script[src$=\"renderer.js\"]')?'1':'0'})()";
    this.helperController.runJavaScript(script).then((value: string): void => {
      this.readyBusy = false;
      if (epoch !== this.helperEpoch || !this.helperLoaded) { return; }
      if ((value === '1' || value === '"1"')) {
        PetWindowHolder.pageReady = true;
        this.bridge.setPageActive(true);
        this.bridge.deliverDisplays();
        this.bridge.refreshTouchableAreas();
        return;
      }
      if (Date.now() >= this.readyDeadline) { PetWindowHolder.pageFailed = true; hilog.warn(DOMAIN, TAG, 'pet helper root readiness timeout'); }
      else { this.scheduleRootCheck(epoch); }
    }).catch((_e: BusinessError): void => {
      this.readyBusy = false;
      if (epoch !== this.helperEpoch || !this.helperLoaded) { return; }
      if (Date.now() >= this.readyDeadline) { PetWindowHolder.pageFailed = true; hilog.warn(DOMAIN, TAG, 'pet helper root readiness unavailable'); }
      else { this.scheduleRootCheck(epoch); }
    });
  }
  private scheduleRootCheck(epoch: number): void {
    this.readyTimer = setTimeout((): void => { this.readyTimer = -1; if (epoch === this.helperEpoch) { this.checkHelperRoot(); } }, 250);
  }
  private stopReadyProbe(): void { if (this.readyTimer >= 0) { clearTimeout(this.readyTimer); this.readyTimer = -1; } }

  @Builder
  private authSurface() {
    Column() {
      Web({ src: 'about:blank', controller: this.authController, incognitoMode: false })
        .javaScriptAccess(true).domStorageAccess(true).fileAccess(false).backgroundColor(Color.Transparent)
        .opacity(0).hitTestBehavior(HitTestMode.None).focusable(false)
        .onControllerAttached((): void => {
          this.authAttached = true;
          this.beginAuth();
        })
        .onPageEnd((event: OnPageEndEvent): void => { this.authPageEnd(event.url); })
        .onLoadIntercept((event: OnLoadInterceptEvent): boolean => this.interceptAuth(event))
        .onHttpErrorReceive((event: OnHttpErrorReceiveEvent): void => {
          if (event.request.isMainFrame() && event.response.getResponseCode() >= 400) { PetWindowHolder.pageFailed = true; }
        })
        .width('100%').height('100%')
    }
    .width('100%').height('100%')
  }
  @Builder
  private helperSurface() {
    Stack() {
      Web({ src: this.url, controller: this.helperController, incognitoMode: false })
        .javaScriptAccess(true).domStorageAccess(true).fileAccess(false).backgroundColor(Color.Transparent)
        .javaScriptProxy({ object: this.bridge, name: '__DSHM_PET_BRIDGE__',
          methodList: ['setBounds', 'setInteractive', 'setInputBusy', 'setInputRegions', 'requestKeyboardFocus', 'openDshSite', 'focusDshHost'],
          controller: this.helperController })
        .onControllerAttached((): void => {
          this.helperAttached = true;
          if (this.helperLoaded) { this.checkHelperRoot(); }
        })
        .onPageBegin((_event: OnPageBeginEvent): void => { this.helperPageBegin(); })
        .onPageEnd((event: OnPageEndEvent): void => { this.helperPageEnd(event.url); })
        .onLoadIntercept((event: OnLoadInterceptEvent): boolean => this.interceptHelper(event))
        .onErrorReceive((event: OnErrorReceiveEvent): void => { if (event.request.isMainFrame()) { this.helperPageBegin(); PetWindowHolder.pageFailed = true; } })
        .onHttpErrorReceive((event: OnHttpErrorReceiveEvent): void => {
          if (event.request.isMainFrame() && event.response.getResponseCode() >= 400) { this.helperPageBegin(); PetWindowHolder.pageFailed = true; }
        })
        .onRenderExited((_event: OnRenderExitedEvent): void => { this.helperPageBegin(); PetWindowHolder.pageFailed = true; })
        .width('100%').height('100%')
    }
    .width('100%').height('100%')
  }
  build() {
    Stack() {
      if (this.helperMounted) { this.helperSurface() } else { this.authSurface() }
    }
    .width('100%').height('100%').backgroundColor(Color.Transparent)
  }
}
