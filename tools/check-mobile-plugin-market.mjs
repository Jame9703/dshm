#!/usr/bin/env node
/** 隔离 VM 回收：插件市场（E03）的索引/搜索/详情投影、安装判定与“仅市场启用时显示”接线。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const hub = read('appstate/src/main/ets/store/SessionHub.ets');
const shell = read('phone/src/main/ets/mobile/MobileShell.ets');
const model = read('appstate/src/main/ets/model/PluginManager.ets');
const market = read('appstate/src/main/ets/model/PluginMarket.ets');
const json = read('connection/src/main/ets/protocol/JsonValue.ets');
const endpoints = read('dshcompat/src/main/ets/Endpoints.ets');
const aliases = read('dshcompat/src/main/ets/Aliases.ets');

const plain = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));

function compile() {
  const code = [
    json,
    model.replace(/^import .*$/gm, ''),
    market.replace(/^import .*$/gm, ''),
    '({ projectMarketIndexes, projectMarketSearch, projectMarketDetail, marketEntryStatus, marketEntryInstallable, marketIndexLabel, marketExcerpt, marketSourceLooksValid })'
  ].join('\n').replaceAll('export ', '');
  return runInNewContext(stripTypeScriptTypes(code), {});
}
const api = compile();

// 1. 索引源投影。
const indexes = api.projectMarketIndexes([
  { url: 'https://market.example/index.json', title: { zh: '示例市场' }, description: { zh: '描述' }, updateInterval: 30 },
  { url: 'https://broken.example/index.json', error: '读取失败' }
]);
assert.equal(indexes.length, 2);
assert.equal(indexes[0].title, '示例市场');
assert.equal(indexes[0].description, '描述');
assert.equal(indexes[1].title, '');
assert.equal(indexes[1].error, '读取失败');
assert.equal(api.projectMarketIndexes({}), undefined);
assert.equal(api.marketIndexLabel(indexes[0]), '示例市场');
assert.equal(api.marketIndexLabel(indexes[1]), 'broken.example');
assert.equal(api.marketIndexLabel({ url: 'not a url', title: '', description: '', error: '' }), 'not a url');

// 2. 搜索结果投影：默认版本、来源、兼容性与安装状态。
const page = api.projectMarketSearch({
  url: 'https://market.example/index.json', title: { zh: '示例市场' }, fetchedAt: 1700000000, total: 3, nextOffset: 50,
  entries: [
    {
      name: '@scope/alpha', title: { zh: '阿尔法' }, description: { zh: '描述甲' }, defaultVersion: '1.2.0',
      versions: [
        { version: '1.0.0', install: { spec: '@scope/alpha@1.0.0', registry: 'https://r.example' }, compatibility: { compatible: true } },
        { version: '1.2.0', install: { spec: '@scope/alpha@1.2.0' }, compatibility: { compatible: true }, update: true }
      ],
      installation: { status: 'update-available', installedVersion: '1.0.0' }, author: '作者'
    },
    {
      name: 'beta', versions: [{ version: '0.1.0', install: { spec: 'beta@0.1.0' }, compatibility: { compatible: false } }],
      installation: { status: 'not-installed' }
    },
    { name: 'gamma', versions: [], installation: { status: 'provided' } }
  ]
});
assert.equal(page.known, true);
assert.equal(page.total, 3);
assert.equal(page.nextOffset, 50);
assert.equal(page.entries.length, 3);
const alpha = page.entries[0];
assert.equal(alpha.title, '阿尔法');
assert.equal(alpha.version, '1.2.0', '优先 defaultVersion');
assert.equal(alpha.spec, '@scope/alpha@1.2.0');
assert.equal(alpha.registry, '');
assert.equal(alpha.versions, 2);
assert.equal(alpha.compatible, true);
assert.equal(alpha.installation, 'update-available');
assert.equal(alpha.installedVersion, '1.0.0');
assert.equal(alpha.update, true);
const beta = page.entries[1];
assert.equal(beta.version, '0.1.0', '无 defaultVersion 取第一个版本');
assert.equal(beta.compatible, false);
assert.equal(beta.spec, 'beta@0.1.0');
const gamma = page.entries[2];
assert.equal(gamma.version, '');
assert.equal(gamma.compatible, true);
assert.equal(api.projectMarketSearch({ url: 'u', entries: 'bad' }).known, false);
assert.equal(api.projectMarketSearch(undefined), undefined);

// 3. 安装状态与可安装判定。
assert.equal(api.marketEntryStatus(alpha), '可更新（已装 v1.0.0）');
assert.equal(api.marketEntryInstallable(alpha), true);
assert.equal(api.marketEntryInstallable(beta), false, '不兼容不可安装');
assert.equal(api.marketEntryInstallable(gamma), false, '无版本不可安装');
assert.equal(api.marketEntryStatus(beta), '与当前宿主不兼容');
assert.equal(api.marketEntryStatus(gamma), '由宿主提供');
assert.equal(api.marketEntryStatus({ ...alpha, installation: 'installed', installedVersion: '1.2.0' }), '已安装 v1.2.0');
assert.equal(api.marketEntryInstallable({ ...alpha, installation: 'installed', installedVersion: '1.2.0' }), false);
assert.equal(api.marketEntryInstallable({ ...alpha, installation: 'different-version', installedVersion: '1.0.0' }), true);
assert.equal(api.marketEntryInstallable({ ...alpha, installation: 'provided' }), false);
assert.equal(api.marketEntryInstallable({ ...alpha, installation: '', spec: '' }), true, '安装判定不看 spec，缺 spec 由 Hub 拒绝');

// 4. 详情投影：found 截断、none。
const detail = api.projectMarketDetail({ status: 'found', origin: 'readme', markdown: 'x'.repeat(7000), document: 'doc' });
assert.equal(detail.status, 'found');
assert.equal(detail.origin, 'readme');
assert.ok(detail.markdown.length < 6100, 'markdown 限长');
assert.match(detail.markdown, /已截断/);
const none = api.projectMarketDetail({ status: 'none' });
assert.equal(none.status, 'none');
assert.equal(none.markdown, '');
assert.equal(api.projectMarketDetail(undefined).status, 'none');

// 5. 摘要与来源预检。
const excerpt = api.marketExcerpt('# 标题\n\n```js\ncode\n```\n正文一二三四五', 6);
assert.equal(excerpt.indexOf('#'), -1);
assert.equal(excerpt.indexOf('```'), -1);
assert.match(excerpt, /^标题/);
assert.ok(excerpt.length <= 8);
assert.equal(api.marketSourceLooksValid('https://market.example/index.json'), true);
assert.equal(api.marketSourceLooksValid('ftp://x'), false);
assert.equal(api.marketSourceLooksValid(''), false);
assert.equal(api.marketSourceLooksValid('https://' + 'x'.repeat(1100)), false);

// 6. 接线锚点：真实端点 id、Hub 方法、界面仅在市场可用时渲染。
for (const id of ['pluginMarket/listIndexes', 'pluginMarket/setIndexes', 'pluginMarket/search', 'pluginMarket/readEntryDetail']) {
  assert.ok(endpoints.includes(`#${id}'`), `端点表缺少 ${id}`);
  assert.ok(aliases.includes(`'${id}'`), `Aliases 缺少 ${id}`);
}
for (const sig of [
  'async refreshPluginMarket(): Promise<void>',
  'async selectPluginMarketIndex(url: string): Promise<void>',
  'async searchPluginMarket(text: string): Promise<void>',
  'async morePluginMarket(): Promise<void>',
  'async readPluginMarketDetail(name: string): Promise<void>',
  'async installPluginMarketEntry(name: string): Promise<void>',
  'async addPluginMarketSource(url: string): Promise<void>',
  'async removePluginMarketSource(url: string): Promise<void>'
]) {
  assert.ok(hub.includes(sig), `Hub 缺少 ${sig}`);
}
assert.ok(hub.includes("sort['kind'] = trimmed.length === 0 ? 'index' : 'relevance'"), '搜索排序未按空/非空文本区分');
assert.ok(hub.includes("options['urls'] = urls"), 'setIndexes 参数应为 urls');
assert.ok(hub.includes("payload['language'] = 'zh-CN'"), '详情请求缺少 language');
assert.ok(hub.includes('this.marketAvailable = false;') && hub.includes('this.marketAvailable = true;'), 'Hub 未按端点成败维护市场可用态');
assert.ok(shell.includes('if (this.snap.marketAvailable) {\n          this.PluginMarketSection()\n        }'), '市场区未按 marketAvailable 门控');
assert.ok(shell.includes('this.hub.refreshPluginMarket()'), '进入插件页未探测市场');
assert.ok(shell.includes('this.hub.searchPluginMarket('), '界面缺少搜索调用');
assert.ok(shell.includes('this.hub.installPluginMarketEntry('), '界面缺少市场安装调用');
assert.ok(shell.includes('this.hub.readPluginMarketDetail('), '界面缺少详情调用');
assert.ok(shell.includes('this.hub.addPluginMarketSource(') && shell.includes('this.hub.removePluginMarketSource('), '界面缺少索引源管理');
const sectionStart = shell.indexOf('  PluginMarketSection() {');
const sectionEnd = shell.indexOf('  SettingsPluginsContent() {', sectionStart);
assert.ok(sectionStart > 0 && sectionEnd > sectionStart, '找不到 PluginMarketSection');
const section = shell.slice(sectionStart, sectionEnd);
assert.equal(section.includes('experimentalPluginModules'), false, '市场区不得用实验插件清单冒充');
assert.equal(section.includes('snap.plugins'), false, '市场区不得读取实验插件库存');

console.log('PASS Mobile plugin market: index/search/detail projection, install gate and availability-gated UI');
