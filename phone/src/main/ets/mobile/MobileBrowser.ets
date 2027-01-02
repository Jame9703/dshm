/**
 * 应用内受控浏览器子页（对应 Web 侧栏 sidebar-browser 的手机落点）。
 *
 * 设计边界：
 * · 只接受 http/https 地址；其他 scheme 一律不加载（防止自定义 scheme 或 file URL 逃逸）。
 * · 页面状态（标签列表、活动标签、地址与标题）由 Shell 持有；本组件只负责当前标签的
 *   ArkWeb 视图与页内后退/前进/刷新，关闭子页后仍保留标签清单，重开同一链接复用原标签。
 * · 顶部只展示页面标题与域名，不把带查询参数的完整地址直接铺在界面上；外跳使用真实地址。
 * · 关闭、取消、加载失败都保留底层会话草稿与阅读位置（Shell 以覆盖层挂载，不销毁原页面）。
 */
import { webview } from '@kit.ArkWeb';
import { Light } from './MobileTheme';

export const MAX_BROWSER_TABS: number = 6;
export const BROWSER_TAB_TITLE_LIMIT: number = 80;

export interface BrowserTab {
  id: number;
  url: string;
  title: string;
}

/** 标签列表变更结果；added 表示新建了标签而非复用已有地址。 */
export interface BrowserTabState {
  tabs: BrowserTab[];
  activeId: number;
  nextId: number;
  added: boolean;
}

/** 取 http/https 地址的主机名（小写、去端口与 userinfo）；非法地址返回空串。 */
export function browserDomain(url: string): string {
  const target: string = typeof url === 'string' ? url.trim() : '';
  if (/\s/.test(target)) { return ''; }
  const match: RegExpExecArray | null = /^https?:\/\/([^/?#\s]+)/i.exec(target);
  if (match === null) { return ''; }
  let host: string = match[1].toLowerCase();
  const at: number = host.lastIndexOf('@');
  if (at >= 0) { host = host.substring(at + 1); }
  const colon: number = host.lastIndexOf(':');
  if (colon >= 0 && host.indexOf(']') < colon) { host = host.substring(0, colon); }
  host = host.replace(/^\.+|\.+$/g, '');
  if (host.length === 0 || host.indexOf('\\') >= 0) { return ''; }
  return host;
}

/** 是否为可交给内置浏览器加载的 http/https 地址。 */
export function isBrowserUrl(url: string): boolean {
  if (typeof url !== 'string') { return false; }
  const target: string = url.trim();
  if (!/^https?:\/\/[^\s]+$/i.test(target)) { return false; }
  return browserDomain(target).length > 0;
}

/** 校验并修剪地址；非法地址返回空串（不猜测补全 scheme）。 */
export function normalizeBrowserUrl(url: string): string {
  const target: string = typeof url === 'string' ? url.trim() : '';
  return isBrowserUrl(target) ? target : '';
}

/** 页面标题超过上限时截断，空标题回落为域名。 */
export function browserTabTitle(title: string, url: string): string {
  const clean: string = typeof title === 'string' ? title.replace(/\s+/g, ' ').trim() : '';
  if (clean.length === 0) { return browserDomain(url); }
  return clean.length > BROWSER_TAB_TITLE_LIMIT ? clean.substring(0, BROWSER_TAB_TITLE_LIMIT - 1) + '…' : clean;
}

/**
 * 打开链接：已有同地址标签则复用并置为活动；否则追加新标签；超过上限时移除最旧标签。
 * 非法地址或不合法序号不改变任何状态。
 */
export function browserTabsAfterOpen(tabs: BrowserTab[], url: string, nextId: number): BrowserTabState {
  const target: string = normalizeBrowserUrl(url);
  const copy: BrowserTab[] = tabs.slice();
  if (target.length === 0 || !Number.isSafeInteger(nextId) || nextId <= 0) {
    return { tabs: copy, activeId: tabs.length > 0 ? tabs[tabs.length - 1].id : 0, nextId: nextId, added: false };
  }
  for (let i = 0; i < tabs.length; i++) {
    if (tabs[i].url === target) {
      return { tabs: copy, activeId: tabs[i].id, nextId: nextId, added: false };
    }
  }
  let list: BrowserTab[] = copy;
  if (list.length >= MAX_BROWSER_TABS) {
    list = list.slice(list.length - MAX_BROWSER_TABS + 1);
  }
  list.push({ id: nextId, url: target, title: browserDomain(target) });
  return { tabs: list, activeId: nextId, nextId: nextId + 1, added: true };
}

/** 关闭标签：关闭当前标签时优先选其右侧邻居，其次左侧；全部关闭返回空列表与 activeId 0。 */
export function browserTabsAfterClose(tabs: BrowserTab[], activeId: number, closeId: number): BrowserTabState {
  const index: number = tabs.findIndex((tab: BrowserTab): boolean => tab.id === closeId);
  if (index < 0) {
    return { tabs: tabs.slice(), activeId: activeId, nextId: 0, added: false };
  }
  const list: BrowserTab[] = tabs.slice();
  list.splice(index, 1);
  let nextActive: number = activeId;
  if (closeId === activeId) {
    nextActive = list.length === 0 ? 0 : list[Math.min(index, list.length - 1)].id;
  }
  return { tabs: list, activeId: nextActive, nextId: 0, added: false };
}

/** 页面跳转/改标题后回写标签；非 http/https 地址不改写。 */
export function browserTabsAfterNavigate(tabs: BrowserTab[], id: number, url: string, title: string): BrowserTab[] {
  if (!isBrowserUrl(url)) { return tabs.slice(); }
  const target: string = url.trim();
  const nextTitle: string = browserTabTitle(title, target);
  return tabs.map((tab: BrowserTab): BrowserTab => {
    if (tab.id !== id) { return tab; }
    return { id: tab.id, url: target, title: nextTitle };
  });
}

/** 标签清单中按 id 找地址；找不到返回空串。 */
export function browserTabUrl(tabs: BrowserTab[], id: number): string {
  for (let i = 0; i < tabs.length; i++) {
    if (tabs[i].id === id) { return tabs[i].url; }
  }
  return '';
}

@Component
export struct MobileBrowser {
  @Prop tabs: BrowserTab[] = [];
  @Prop activeId: number = 0;
  @Prop @Watch('onActiveUrlChanged') activeUrl: string = '';
  onSelect: (id: number) => void = (_id: number): void => {};
  onCloseTab: (id: number) => void = (_id: number): void => {};
  onNavigate: (id: number, url: string, title: string) => void = (_id: number, _url: string, _title: string): void => {};
  onExternal: (url: string) => void = (_url: string): void => {};
  onClose: () => void = (): void => {};
  @State private currentUrl: string = '';
  @State private title: string = '';
  @State private loading: boolean = false;
  @State private progress: number = 0;
  @State private failed: boolean = false;
  @State private canBack: boolean = false;
  @State private canForward: boolean = false;
  private controller: webview.WebviewController = new webview.WebviewController();
  private initialSrc: string = '';
  private attached: boolean = false;
  private live: boolean = false;

  aboutToAppear(): void {
    this.live = true;
    this.initialSrc = normalizeBrowserUrl(this.activeUrl);
    this.currentUrl = this.initialSrc;
    this.title = browserTabTitle('', this.initialSrc);
  }

  aboutToDisappear(): void {
    this.live = false;
    this.attached = false;
  }

  private activeTitle(): string {
    for (let i = 0; i < this.tabs.length; i++) {
      if (this.tabs[i].id === this.activeId) { return this.tabs[i].title; }
    }
    return '';
  }

  onActiveUrlChanged(): void {
    const next: string = normalizeBrowserUrl(this.activeUrl);
    if (next.length === 0 || next === this.currentUrl) { return; }
    this.currentUrl = next;
    this.title = browserTabTitle(this.activeTitle(), next);
    this.failed = false;
    this.progress = 0;
    this.load(next);
  }

  private load(url: string): void {
    if (!this.attached) { return; }
    try {
      this.controller.loadUrl(url);
    } catch (_err) {
      this.failed = true;
      this.loading = false;
    }
  }

  private reload(): void {
    if (!this.attached) { return; }
    this.failed = false;
    try {
      this.controller.refresh();
    } catch (_err) {
      this.failed = true;
    }
  }

  private stop(): void {
    if (!this.attached) { return; }
    try { this.controller.stop(); } catch (_err) { /* already stopped */ }
    this.loading = false;
  }

  private syncHistory(): void {
    if (!this.attached) {
      this.canBack = false;
      this.canForward = false;
      return;
    }
    try {
      this.canBack = this.controller.accessBackward();
      this.canForward = this.controller.accessForward();
    } catch (_err) {
      this.canBack = false;
      this.canForward = false;
    }
  }

  private goBack(): void {
    if (!this.attached || !this.canBack) { return; }
    try { this.controller.backward(); } catch (_err) { this.syncHistory(); }
  }

  private goForward(): void {
    if (!this.attached || !this.canForward) { return; }
    try { this.controller.forward(); } catch (_err) { this.syncHistory(); }
  }

  private openExternal(): void {
    const target: string = normalizeBrowserUrl(this.currentUrl);
    if (target.length === 0) { return; }
    this.onExternal(target);
  }

  private acceptUrl(url: string): void {
    const next: string = normalizeBrowserUrl(url);
    if (next.length === 0 || !this.live) { return; }
    if (next !== this.currentUrl) {
      this.currentUrl = next;
      this.progress = 0;
      this.failed = false;
      this.onNavigate(this.activeId, next, this.title);
    }
    this.syncHistory();
  }

  private acceptTitle(title: string): void {
    if (!this.live) { return; }
    const next: string = browserTabTitle(title, this.currentUrl);
    if (next === this.title) { return; }
    this.title = next;
    this.onNavigate(this.activeId, this.currentUrl, next);
  }

  private displayTitle(): string {
    return browserTabTitle(this.title, this.currentUrl);
  }

  private displayDomain(): string {
    return browserDomain(this.currentUrl);
  }

  private tabLabel(tab: BrowserTab): string {
    return browserTabTitle(tab.title, tab.url);
  }

  @Builder
  BrowserBarButton(label: Resource, symbol: Resource, enabled: boolean, action: () => void) {
    Button({ type: ButtonType.Circle }) {
      SymbolGlyph(symbol).fontSize(19).fontColor([enabled ? Light.TEXT : Light.TEXT_TERTIARY])
    }
    .width(42).height(42)
    .backgroundColor(Color.Transparent)
    .accessibilityText(label)
    .enabled(enabled)
    .onClick(action)
  }

  @Builder
  BrowserTabsRow() {
    Scroll() {
      Row({ space: 6 }) {
        ForEach(this.tabs, (tab: BrowserTab) => {
          Row({ space: 4 }) {
            Text(this.tabLabel(tab))
              .fontSize(12)
              .fontColor(tab.id === this.activeId ? Light.TEXT : Light.TEXT_SECONDARY)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .layoutWeight(1)
            SymbolGlyph($r('sys.symbol.xmark'))
              .fontSize(11)
              .fontColor([Light.TEXT_SECONDARY])
              .padding(4)
              .accessibilityText($r('app.string.mobile_browser_tab_close'))
              .onClick((): void => { this.onCloseTab(tab.id); })
          }
          .height(32)
          .constraintSize({ maxWidth: 180 })
          .padding({ left: 10, right: 4 })
          .borderRadius(10)
          .backgroundColor(tab.id === this.activeId ? Light.SURFACE_ELEVATED : Light.SURFACE_ALT)
          .onClick((): void => { this.onSelect(tab.id); })
        }, (tab: BrowserTab): string => tab.id.toString())
      }
      .padding({ left: 12, right: 12, bottom: 6 })
    }
    .scrollable(ScrollDirection.Horizontal)
    .scrollBar(BarState.Off)
    .width('100%')
  }

  @Builder
  BrowserControls() {
    Row({ space: 2 }) {
      this.BrowserBarButton($r('app.string.mobile_browser_back'), $r('sys.symbol.chevron_left'),
        this.canBack, (): void => { this.goBack(); })
      this.BrowserBarButton($r('app.string.mobile_browser_forward'), $r('sys.symbol.chevron_right'),
        this.canForward, (): void => { this.goForward(); })
      if (this.loading) {
        this.BrowserBarButton($r('app.string.mobile_browser_stop'), $r('sys.symbol.xmark'),
          true, (): void => { this.stop(); })
      } else {
        this.BrowserBarButton($r('app.string.mobile_browser_reload'), $r('sys.symbol.arrow_clockwise'),
          true, (): void => { this.reload(); })
      }
      Blank()
      this.BrowserBarButton($r('app.string.mobile_browser_external'), $r('sys.symbol.arrow_up_right'),
        normalizeBrowserUrl(this.currentUrl).length > 0, (): void => { this.openExternal(); })
    }
    .width('100%')
    .height(54)
    .padding({ left: 8, right: 8 })
    .alignItems(VerticalAlign.Center)
  }

  @Builder
  FailedLayer() {
    Column({ space: 14 }) {
      Text($r('app.string.mobile_browser_failed'))
        .fontSize(14)
        .fontColor(Light.TEXT_SECONDARY)
        .textAlign(TextAlign.Center)
        .padding({ left: 24, right: 24 })
      Row({ space: 10 }) {
        Button($r('app.string.mobile_browser_retry'))
          .fontSize(14)
          .fontColor(Light.ACCENT)
          .backgroundColor(Light.SURFACE_ALT)
          .onClick((): void => { this.reload(); })
        Button($r('app.string.mobile_browser_external'))
          .fontSize(14)
          .fontColor(Light.ACCENT)
          .backgroundColor(Light.SURFACE_ALT)
          .onClick((): void => { this.openExternal(); })
      }
    }
    .width('100%')
    .height('100%')
    .justifyContent(FlexAlign.Center)
    .backgroundColor(Light.SURFACE)
  }

  build() {
    Column() {
      Row({ space: 8 }) {
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.xmark')).fontSize(18).fontColor([Light.TEXT])
        }
        .width(40).height(40)
        .backgroundColor(Color.Transparent)
        .accessibilityText($r('app.string.mobile_browser_close'))
        .onClick((): void => { this.onClose(); })
        Column({ space: 1 }) {
          Text(this.displayTitle())
            .fontSize(15)
            .fontWeight(FontWeight.Medium)
            .fontColor(Light.TEXT)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .width('100%')
          Text(this.displayDomain())
            .fontSize(11)
            .fontColor(Light.TEXT_SECONDARY)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .width('100%')
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start)
      }
      .width('100%')
      .height(54)
      .padding({ left: 10, right: 14 })
      .alignItems(VerticalAlign.Center)

      if (this.tabs.length > 1) {
        this.BrowserTabsRow()
      }

      Stack({ alignContent: Alignment.Top }) {
        Web({ src: this.initialSrc, controller: this.controller })
          .width('100%')
          .height('100%')
          .javaScriptAccess(true)
          .domStorageAccess(true)
          .fileAccess(false)
          .databaseAccess(false)
          .geolocationAccess(false)
          .multiWindowAccess(false)
          .mixedMode(MixedMode.None)
          .darkMode(WebDarkMode.Auto)
          .backgroundColor(Light.SURFACE)
          .onControllerAttached((): void => {
            this.attached = true;
            this.syncHistory();
            if (this.currentUrl.length > 0 && this.currentUrl !== this.initialSrc) {
              this.load(this.currentUrl);
            }
          })
          .onPageBegin((event: OnPageBeginEvent): void => {
            this.loading = true;
            this.failed = false;
            this.progress = 0;
            if (event && typeof event.url === 'string') {
              this.acceptUrl(event.url);
            }
          })
          .onPageEnd((event: OnPageEndEvent): void => {
            this.loading = false;
            this.progress = 100;
            if (event && typeof event.url === 'string') {
              this.acceptUrl(event.url);
            }
            this.syncHistory();
          })
          .onProgressChange((event: OnProgressChangeEvent): void => {
            if (event && typeof event.newProgress === 'number') {
              this.progress = event.newProgress;
            }
          })
          .onTitleReceive((event: OnTitleReceiveEvent): void => {
            if (event && typeof event.title === 'string') {
              this.acceptTitle(event.title);
            }
          })
          .onErrorReceive((_event: OnErrorReceiveEvent): void => {
            this.loading = false;
            this.failed = true;
            this.syncHistory();
          })
          .onOverrideUrlLoading((request: WebResourceRequest): boolean => {
            const next: string = request.getRequestUrl();
            // 只放行 http/https；其余 scheme 与文件地址不交给 WebView 处理。
            return !isBrowserUrl(next);
          })
        if (this.loading && this.progress > 0 && this.progress < 100) {
          Progress({ value: this.progress, total: 100, type: ProgressType.Linear })
            .width('100%')
            .height(2)
            .color(Light.ACCENT)
            .backgroundColor(Color.Transparent)
            .hitTestBehavior(HitTestMode.None)
        }
        if (this.failed) {
          this.FailedLayer()
        }
      }
      .width('100%')
      .layoutWeight(1)
      .backgroundColor(Light.SURFACE)

      this.BrowserControls()
    }
    .width('100%')
    .height('100%')
    .backgroundColor(Light.SURFACE)
    .onAppear((): void => { this.live = true; })
  }
}
