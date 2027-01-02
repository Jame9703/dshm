#!/usr/bin/env node
/** F11 手机应用内受控浏览器：标签模型、Web 安全边界、确认入口与返回路径静态/行为检查。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const browser = read('phone/src/main/ets/mobile/MobileBrowser.ets');
const shell = read('phone/src/main/ets/mobile/MobileShell.ets');
const strings = read('phone/src/main/resources/base/element/mobile_workspace.json');

const pure = browser.slice(0, browser.indexOf('@Component'));
const api = runInNewContext(stripTypeScriptTypes(pure.replace(/^import .*$/gm, '').replaceAll('export ', '') +
  '\n({ MAX_BROWSER_TABS, BROWSER_TAB_TITLE_LIMIT, browserDomain, isBrowserUrl, normalizeBrowserUrl, browserTabTitle, browserTabsAfterOpen, browserTabsAfterClose, browserTabsAfterNavigate, browserTabUrl })'), {});

assert.equal(api.browserDomain('https://Example.COM:8443/a?x=1#h'), 'example.com');
assert.equal(api.browserDomain('http://user:pw@host.test/path'), 'host.test');
assert.equal(api.browserDomain('https://[2001:db8::1]:443/x'), '[2001:db8::1]');
for (const bad of ['', 'file:///data/a', 'javascript:alert(1)', 'data:text/html,x', 'https://', 'https:///x',
  'https://a b/x', 'https://..', 'ftp://host/x', 'https://x\\y']) {
  assert.equal(api.browserDomain(bad), '', bad);
}
for (const bad of ['', 'file:///a', 'javascript:void(0)', 'ftp://host/a', 'https://a b/c', 'https://..', 'http://']) {
  assert.equal(api.isBrowserUrl(bad), false, bad);
  assert.equal(api.normalizeBrowserUrl(bad), '', bad);
}
assert.equal(api.isBrowserUrl('https://example.com/path?q=1'), true);
assert.equal(api.normalizeBrowserUrl('  https://example.com/path  '), 'https://example.com/path');
assert.equal(api.browserTabTitle('  A\n  title  ', 'https://a.test/x'), 'A title');
assert.equal(api.browserTabTitle('', 'https://a.test/x'), 'a.test');
assert.equal(api.browserTabTitle('x'.repeat(api.BROWSER_TAB_TITLE_LIMIT + 10), 'https://a.test').length,
  api.BROWSER_TAB_TITLE_LIMIT);

const urlA = 'https://a.test/page', urlB = 'https://b.test/doc', urlC = 'https://c.test/';
let state = api.browserTabsAfterOpen([], urlA, 1);
assert.equal(state.added, true);
assert.equal(state.activeId, 1);
assert.equal(state.nextId, 2);
assert.deepEqual(JSON.parse(JSON.stringify(state.tabs)), [{ id: 1, url: urlA, title: 'a.test' }]);
const reused = api.browserTabsAfterOpen(state.tabs, urlA, state.nextId);
assert.equal(reused.added, false);
assert.equal(reused.activeId, 1);
assert.equal(reused.nextId, 2, 'reuse does not consume an id');
state = api.browserTabsAfterOpen(state.tabs, urlB, state.nextId);
assert.equal(state.activeId, 2);
state = api.browserTabsAfterOpen(state.tabs, urlC, state.nextId);
assert.equal(state.activeId, 3);
assert.equal(state.nextId, 4);
const invalidOpen = api.browserTabsAfterOpen(state.tabs, 'javascript:alert(1)', 9);
assert.equal(invalidOpen.added, false);
assert.equal(invalidOpen.tabs.length, 3);
assert.equal(invalidOpen.nextId, 9);
assert.equal(api.browserTabsAfterOpen(state.tabs, urlA, 0).added, false, 'invalid id rejected');
assert.equal(api.browserTabsAfterOpen(state.tabs, urlA, 0).nextId, 0);

// 上限：超过 MAX 时移除最旧标签，保留最新的 MAX 个。
let many = [];
let nextId = 1;
for (let i = 0; i < api.MAX_BROWSER_TABS + 2; i++) {
  const s = api.browserTabsAfterOpen(many, 'https://site' + i + '.test/', nextId);
  many = s.tabs; nextId = s.nextId;
}
assert.equal(many.length, api.MAX_BROWSER_TABS);
assert.equal(many[0].url, 'https://site2.test/');
assert.equal(many[many.length - 1].url, 'https://site' + (api.MAX_BROWSER_TABS + 1) + '.test/');

// 关闭：关闭当前选右边，最右选左边，非当前不改活动，未知 id 无副作用，全关 activeId 归零。
const tabs3 = [{ id: 1, url: urlA, title: 'A' }, { id: 2, url: urlB, title: 'B' }, { id: 3, url: urlC, title: 'C' }];
let closed = api.browserTabsAfterClose(tabs3, 2, 2);
assert.equal(closed.activeId, 3, 'closing active picks right neighbor');
closed = api.browserTabsAfterClose(tabs3, 3, 3);
assert.equal(closed.activeId, 2, 'closing last active picks left neighbor');
closed = api.browserTabsAfterClose(tabs3, 2, 1);
assert.equal(closed.activeId, 2, 'closing inactive keeps active');
assert.equal(closed.tabs.length, 2);
const untouched = api.browserTabsAfterClose(tabs3, 1, 99);
assert.equal(untouched.tabs.length, 3);
assert.equal(untouched.activeId, 1);
let empty = api.browserTabsAfterClose([tabs3[0]], 1, 1);
assert.deepEqual(JSON.parse(JSON.stringify(empty.tabs)), []);
assert.equal(empty.activeId, 0);

// 导航回写：只接受 http/https；标题回落到域名并截断。
const moved = api.browserTabsAfterNavigate(tabs3, 1, 'https://a.test/next', '  Next  Page ');
assert.deepEqual(JSON.parse(JSON.stringify(moved[0])), { id: 1, url: 'https://a.test/next', title: 'Next Page' });
assert.equal(moved[1], tabs3[1], 'other tabs keep identity');
assert.deepEqual(JSON.parse(JSON.stringify(api.browserTabsAfterNavigate(tabs3, 1, 'file:///etc/passwd', 'bad'))), tabs3);
assert.equal(api.browserTabsAfterNavigate(tabs3, 1, 'https://a.test/no-title', '')[0].url, 'https://a.test/no-title');
assert.equal(api.browserTabsAfterNavigate(tabs3, 1, 'https://a.test/no-title', '')[0].title, 'a.test');
assert.equal(api.browserTabUrl(tabs3, 2), urlB);
assert.equal(api.browserTabUrl(tabs3, 9), '');

// 组件：只放行 http/https、关闭文件/数据库/地理/多窗、页内后退前进刷新与外跳兜底。
for (const line of [
  '.javaScriptAccess(true)',
  '.domStorageAccess(true)',
  '.fileAccess(false)',
  '.databaseAccess(false)',
  '.geolocationAccess(false)',
  '.multiWindowAccess(false)',
  '.mixedMode(MixedMode.None)',
  'return !isBrowserUrl(next);',
  'this.controller.accessBackward()',
  'this.controller.accessForward()',
  'this.controller.backward()',
  'this.controller.forward()',
  'this.controller.refresh()',
  'this.controller.stop()',
  'this.controller.loadUrl(url)',
  'this.onExternal(target);',
  'this.onNavigate(this.activeId, next, this.title);',
  'this.controller.loadUrl(url)',
]) {
  assert.ok(browser.includes(line), 'MobileBrowser missing ' + line);
}
assert.ok(browser.includes("Text(this.displayTitle())") && browser.includes("Text(this.displayDomain())"),
  'top bar shows title and domain instead of full query URL');
assert.ok(!browser.includes('Text(this.currentUrl)'), 'full URL is not rendered in the header');
assert.ok(browser.includes('this.tabs.length > 1') && browser.includes('this.onSelect(tab.id)') &&
  browser.includes('this.onCloseTab(tab.id)'), 'multi-tab strip keeps select and close actions');
assert.ok(browser.includes('onControllerAttached') && browser.includes('onErrorReceive') &&
  browser.includes('this.FailedLayer()'), 'load failure offers retry and external fallback');
assert.ok(browser.includes("import { Light } from './MobileTheme';"));
for (const name of ['mobile_browser_open_in_app', 'mobile_browser_close', 'mobile_browser_back',
  'mobile_browser_forward', 'mobile_browser_reload', 'mobile_browser_stop', 'mobile_browser_external',
  'mobile_browser_failed', 'mobile_browser_retry', 'mobile_browser_tab_close']) {
  assert.ok(strings.includes('"name": "' + name + '"'), 'missing resource ' + name);
}

// Shell：确认入口、覆盖层、返回优先关闭浏览器、保留底层会话与标签、外跳兜底。
for (const line of [
  "@State private browserOpen: boolean = false;",
  "@State private browserTabs: BrowserTab[] = [];",
  "from './MobileBrowser';",
  "this.openBrowserLink(address);",
  "onWebLink: this.browserLinkAction(),",
  "if (this.browserOpen) {\n      this.closeBrowserLayer();\n      return;\n    }",
  "MobileBrowser({",
  "tabs: this.browserTabs,",
  "activeId: this.browserActiveId,",
  "activeUrl: this.browserActiveUrl,",
  ".zIndex(55)",
  "value: $r('app.string.mobile_browser_open_in_app')",
]) {
  assert.ok(shell.includes(line), 'MobileShell missing ' + line);
}
const openStart = shell.indexOf('  private openBrowserLayer(url: string): void {');
const selectStart = shell.indexOf('  private selectBrowserTab(id: number): void {');
const dialogStart = shell.indexOf('  private openBrowserLink(url: string): void {');
const headerStart = shell.indexOf('  private sheetHasHeader(): boolean {');
assert.ok(openStart > 0 && selectStart > openStart && dialogStart > selectStart && headerStart > dialogStart, 'browser methods present');
const openBody = shell.slice(openStart, selectStart);
assert.ok(openBody.includes('browserTabsAfterOpen(this.browserTabs, target, this.browserTabNextId)'));
assert.ok(!openBody.includes('this.browserOpen = false;') && !openBody.includes('closeSheet'),
  'opening the browser does not dismiss the underlying sheet or draft');
const closeBody = shell.slice(shell.indexOf('  private closeBrowserLayer(): void {'),
  shell.indexOf('  private openExternalBrowser(target: string): void {'));
assert.ok(closeBody.includes('this.browserOpen = false;') && !closeBody.includes('this.browserTabs = []'),
  'closing the overlay retains tabs');
const tabCloseBody = shell.slice(shell.indexOf('  private closeBrowserTab(id: number): void {'),
  shell.indexOf('  private browserNavigate(id: number, url: string, title: string): void {'));
assert.ok(tabCloseBody.includes('browserTabsAfterClose(this.browserTabs, this.browserActiveId, id)'));
assert.ok(tabCloseBody.includes('this.browserOpen = false;') && tabCloseBody.includes("this.browserActiveUrl = '';"));
const dialogBody = shell.slice(dialogStart, headerStart);
assert.ok(dialogBody.includes("title: $r('app.string.chat_link_open_title')"));
assert.ok(dialogBody.includes('message: domain') && !dialogBody.includes('message: target'),
  'confirmation only exposes the domain');
assert.ok(dialogBody.includes("this.openExternalBrowser(target)") && dialogBody.includes('this.openBrowserLayer(target)'));
assert.ok(dialogBody.includes('private openBrowserLayer') === false);
const backStart = shell.indexOf('  private onShellBackTick(): void {');
const backBody = shell.slice(backStart, shell.indexOf("if (this.sheet === 'backgroundJobs' && this.snap.jobOutput !== undefined)", backStart));
assert.ok(backStart > 0 && backBody.includes("if (this.browserOpen) {\n      this.closeBrowserLayer();\n      return;\n    }"),
  'browser back closes the overlay before sheets');
assert.ok(shell.includes('if (!ok && this.active) {\n        this.notice ='), 'external browser failure is reported');
assert.ok(shell.includes('private openExternalBrowser(target: string): void {\n    if (!isBrowserUrl(target)) { return; }'),
  'external handoff revalidates the scheme');
const overlayAt = shell.indexOf('// F11 应用内受控浏览器');
const overlayEnd = shell.indexOf('\n      }', overlayAt);
assert.ok(overlayAt > 0 && overlayEnd > overlayAt);
const overlay = shell.slice(overlayAt, overlayEnd);
assert.ok(!overlay.includes('closeSheet') && !overlay.includes('dismiss'), 'overlay never closes underlying workspace sheet');

console.log('PASS mobile in-app browser tabs, URL guard, back/forward and overlay wiring');
