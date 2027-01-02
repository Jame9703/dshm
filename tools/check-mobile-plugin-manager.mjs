#!/usr/bin/env node
/**
 * 隔离 VM 回收：插件管理（E01/E02）的投影、中文文案、同步判定与界面接线锚点。
 * 不连接 Host、不访问设备。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const hub = read('appstate/src/main/ets/store/SessionHub.ets');
const shell = read('phone/src/main/ets/mobile/MobileShell.ets');
const model = read('appstate/src/main/ets/model/PluginManager.ets');
const json = read('connection/src/main/ets/protocol/JsonValue.ets');
const endpoints = read('dshcompat/src/main/ets/Endpoints.ets');
const aliases = read('dshcompat/src/main/ets/Aliases.ets');
const barrel = read('appstate/src/main/ets/Index.ets');

const plain = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));

function compile() {
  const code = [
    json,
    model.replace(/^import .*$/gm, ''),
    '({ projectManagedBundles, projectManagedPlugins, projectPluginChange, bundleErrorText, restartReasonText, changeNoticeText, pendingBuildsText, bundleSyncPending, visibleBundles, installSpecLooksValid, localizedField })'
  ].join('\n').replaceAll('export ', '');
  return runInNewContext(stripTypeScriptTypes(code), {});
}

const api = compile();

// 1. listBundles 投影：多语言标题、错误、行 id、安装来源。
const bundlesRaw = [
  {
    name: '@scope/user-plugin', official: false, availability: 'profile', version: '1.2.3',
    meta: { title: { zh: '用户插件', en: 'User Plugin' } }, description: '扩展描述',
    enabled: true, installed: true, removable: true, optional: false, listedByDefault: true,
    rows: [{ rowId: 'a', moduleName: 'm1', entryId: 'entry-a' }, { rowId: 'b', moduleName: 'm2' }, { rowId: 'c', moduleName: 'm3', entryId: 'entry-c' }],
    overrides: []
  },
  {
    name: '@deepseek-ai/official-opt', official: true, availability: 'missing', version: '',
    meta: { title: '官方可选' }, enabled: false, installed: false, removable: false, optional: true,
    listedByDefault: false, installTarget: { spec: '@deepseek-ai/official-opt@1.0.0', version: '1.0.0' },
    rows: [], overrides: [], readOnlyReason: 'management-required',
    error: { code: 'incompatible-version', diagnostic: '需要更高版本', incompatible: [{ name: 'x', version: '1.0.0', runtimeVersion: '0.4.0', requirements: { 'engines.dsh': '>=0.4' } }] }
  }
];
const bundles = api.projectManagedBundles(bundlesRaw);
assert.equal(bundles.length, 2);
assert.equal(bundles[0].title, '用户插件');
assert.equal(bundles[0].version, '1.2.3');
assert.deepEqual(plain(bundles[0].rowIds), ['entry-a', 'entry-c']);
assert.equal(bundles[0].installSpec, '');
assert.equal(bundles[1].title, '官方可选');
assert.equal(bundles[1].installSpec, '@deepseek-ai/official-opt@1.0.0');
assert.equal(bundles[1].errorCode, 'incompatible-version');
assert.equal(bundles[1].readOnlyReason, 'management-required');
assert.equal(bundles[1].listedByDefault, false);
assert.equal(api.projectManagedBundles({ not: 'array' }), undefined);
assert.equal(api.projectManagedBundles(undefined), undefined);

// 2. listPlugins 投影：fiberPhase null → 空串，diagnostic 保留。
const rows = api.projectManagedPlugins([
  { entryId: 'entry-a', moduleName: 'm1', enabled: true, fiberPhase: 'active', meta: { title: { zh: '条目甲' } }, patchId: 'p' },
  { entryId: 'entry-c', moduleName: 'm3', enabled: true, fiberPhase: 'failed', diagnostic: '启动失败原因', patchId: 'p' },
  { entryId: 'entry-x', moduleName: 'mx', enabled: false, fiberPhase: null, patchId: 'p' },
  { moduleName: 'no-id', enabled: true, fiberPhase: 'active' }
]);
assert.equal(rows.length, 3);
assert.equal(rows[0].title, '条目甲');
assert.equal(rows[2].phase, '');
assert.equal(rows[1].diagnostic, '启动失败原因');
assert.equal(api.projectManagedPlugins('bad'), undefined);

// 3. ChangeResult 投影与文案：已生效 / 需重启 / 被覆盖 / 失败回滚 / 已取消 / 无回执。
const applied = api.projectPluginChange({ changed: true, application: 'applied', stage: 'enable', target: 'x', enabled: true, bundle: 'x', version: '1.0.0' });
assert.equal(applied.received, true);
assert.equal(applied.application, 'applied');
assert.equal(api.changeNoticeText(applied), '');

const restart = api.projectPluginChange({ changed: true, application: 'restart-required', restartReason: 'no-hmr', stage: 'enable', target: 'x' });
assert.match(api.changeNoticeText(restart), /重启/);
assert.match(api.restartReasonText('no-hmr'), /热更新/);
assert.match(api.restartReasonText('package-moved'), /位置/);
assert.match(api.restartReasonText('something-new'), /重启/);

const failed = api.projectPluginChange({
  changed: false, application: 'failed', stage: 'install', target: 'spec',
  error: { code: 'operation-error', diagnostic: '内部诊断' },
  packageResult: { exitCode: 1, output: 'log output', truncated: false, logPath: '/tmp/x.log', kind: 'build-blocked' },
  pendingBuilds: ['esbuild', 'sharp'], approvedBuilds: []
});
assert.equal(failed.errorCode, 'operation-error');
assert.equal(failed.packageKind, 'build-blocked');
assert.equal(failed.exitCode, 1);
assert.deepEqual(plain(failed.pendingBuilds), ['esbuild', 'sharp']);
assert.match(api.changeNoticeText(failed), /改动已回滚/);
const refused = api.projectPluginChange({
  application: 'failed', stage: 'install', target: 'x',
  error: { code: 'incompatible-version', incompatible: [{ name: 'pkg', version: '2.0.0', runtimeVersion: '0.3.0', requirements: {} }] }
});
assert.match(api.changeNoticeText(refused), /现有配置未改动/, '拒绝类失败不冒充回滚');
assert.equal(api.changeNoticeText(refused).includes('回滚'), false, '未动手的失败不得写回滚');
const unexpected = api.projectPluginChange({ application: 'failed', stage: 'install', target: 'x', error: { code: 'unexpected-package' } });
assert.match(api.changeNoticeText(unexpected), /改动已回滚/);
assert.match(api.changeNoticeText(api.projectPluginChange({ application: 'cancelled', stage: 'install', target: 'x' })), /回滚/);
assert.match(api.changeNoticeText(api.projectPluginChange({ application: 'overridden', stage: 'enable', target: 'x' })), /覆盖/);
assert.match(api.changeNoticeText(api.projectPluginChange(undefined)), /未返回/);
assert.match(api.changeNoticeText(api.projectPluginChange({ application: 'mystery', stage: 'enable', target: 'x' })), /未给出可识别/);

const incompatible = api.projectPluginChange({
  application: 'failed', stage: 'install', target: 'x',
  error: { code: 'incompatible-version', incompatible: [{ name: 'pkg', version: '2.0.0', runtimeVersion: '0.3.0', requirements: {} }] }
});
assert.match(incompatible.incompatible, /pkg 2\.0\.0/);
assert.match(incompatible.incompatible, /0\.3\.0/);
assert.match(api.changeNoticeText(incompatible), /不兼容/);

// 失败码中文映射与未知码回落。
assert.match(api.bundleErrorText('stale-approval', ''), /批准/);
assert.match(api.bundleErrorText('management-required', ''), /插件管理/);
assert.match(api.bundleErrorText('unexpected-package', ''), /回滚/);
assert.equal(api.bundleErrorText('never-seen', '原始诊断'), '原始诊断');
assert.match(api.bundleErrorText('never-seen', ''), /never-seen/);
assert.match(api.bundleErrorText('', ''), /未完成/);

// 4. 构建待批准提示。
assert.equal(api.pendingBuildsText([]), '');
assert.match(api.pendingBuildsText(['esbuild']), /esbuild/);
assert.match(api.pendingBuildsText(['a', 'b']), /a、b/);

// 5. 服务器已启用但客户端未同步。
const bundle = bundles[0];
const activeC = { ...rows[1], phase: 'active', diagnostic: '' };
assert.equal(api.bundleSyncPending(bundle, [rows[0], activeC]), false, '两条 entry 均 active 视为已同步');
assert.equal(api.bundleSyncPending(bundle, [rows[0], rows[1]]), true, 'entry-c 不是 active');
assert.equal(api.bundleSyncPending(bundle, [rows[2], activeC]), true, 'entry-a 缺失');
assert.equal(api.bundleSyncPending(bundles[1], []), false, '未启用的包不提示同步');
assert.equal(api.bundleSyncPending({ ...bundle, rowIds: [] }, []), false, '无 entry 声明不误报');

// 6. 可见性与排序：用户安装在前，默认隐藏的未安装官方项不出现（可更新的除外）。
const visible = api.visibleBundles(bundles);
assert.deepEqual(plain(visible.map(b => b.name)), ['@scope/user-plugin', '@deepseek-ai/official-opt'], '可移除官方可选包保留');
const hiddenOfficial = { ...bundles[1], name: 'hidden', removable: false, optional: false, installSpec: '', update: '' };
assert.deepEqual(plain(api.visibleBundles([hiddenOfficial]).length), 0, 'listedByDefault=false 且未安装不可移除被隐藏');
const updatable = { ...hiddenOfficial, update: 'registry' };
assert.equal(api.visibleBundles([updatable]).length, 1);
const twoUsers = [
  { ...bundles[1], name: 'off', official: true, removable: false, installed: true, listedByDefault: true },
  { ...bundles[0], name: 'user-b' },
  { ...bundles[0], name: 'user-a' }
];
assert.deepEqual(plain(api.visibleBundles(twoUsers).map(b => b.name)), ['user-b', 'user-a', 'off'], '用户安装项排在官方项之前且保持相对顺序');

// 7. 安装来源本地预检。
assert.equal(api.installSpecLooksValid(''), false);
assert.equal(api.installSpecLooksValid('   '), false);
assert.equal(api.installSpecLooksValid('bad\nspec'), false);
assert.equal(api.installSpecLooksValid('x'.repeat(513)), false);
assert.equal(api.installSpecLooksValid('@scope/dsh-plugin@1.2.3'), true);

// 8. 静态锚点：端点常量与真实端点表一致；Hub 调用全部接线；界面具备操作与提示入口。
for (const id of [
  'pluginManager/listBundles', 'pluginManager/listPlugins', 'pluginManager/installBundle',
  'pluginManager/setBundleEnabled', 'pluginManager/setPluginEnabled', 'pluginManager/removeBundle'
]) {
  assert.ok(endpoints.includes(`id: '@deepseek-ai/dsh-plugin-manager#${id}'`) || endpoints.includes(`'${id}'`), `端点表缺少 ${id}`);
}
for (const name of [
  'PLUGIN_MANAGER_LIST_BUNDLES_ENDPOINT', 'PLUGIN_MANAGER_LIST_PLUGINS_ENDPOINT', 'PLUGIN_MANAGER_INSTALL_BUNDLE_ENDPOINT',
  'PLUGIN_MANAGER_SET_BUNDLE_ENABLED_ENDPOINT', 'PLUGIN_MANAGER_SET_PLUGIN_ENABLED_ENDPOINT', 'PLUGIN_MANAGER_REMOVE_BUNDLE_ENDPOINT'
]) {
  assert.ok(aliases.includes(`export const ${name}`), `Aliases 缺少 ${name}`);
}
assert.ok(barrel.includes('projectManagedBundles') && barrel.includes('visibleBundles'), 'appstate 入口未导出插件管理投影');
assert.ok(hub.includes('async refreshPluginManager(): Promise<void>'), 'Hub 缺少 refreshPluginManager');
assert.ok(hub.includes('async setPluginBundleEnabled(name: string, enabled: boolean)'), 'Hub 缺少 setPluginBundleEnabled');
assert.ok(hub.includes('async setPluginEntryEnabled(entryId: string, enabled: boolean)'), 'Hub 缺少 setPluginEntryEnabled');
assert.ok(hub.includes('async removePluginBundle(name: string)'), 'Hub 缺少 removePluginBundle');
assert.ok(hub.includes('async installPluginBundle(spec: string, approvedBuilds: string[], registry: string = \'\')'), 'Hub 缺少 installPluginBundle');
assert.ok(hub.includes('async retryPendingPluginChange(): Promise<void>'), 'Hub 缺少 retryPendingPluginChange');
assert.ok(hub.includes('this.conn.call(PLUGIN_MANAGER_LIST_BUNDLES_ENDPOINT, bundlesArgs)'), 'Hub 未调用 listBundles');
assert.ok(hub.includes('this.conn.call(PLUGIN_MANAGER_LIST_PLUGINS_ENDPOINT, pluginsArgs)'), 'Hub 未调用 listPlugins');
assert.ok(hub.includes("payload['id'] = entryId"), 'setPluginEnabled 参数名应为 id');
assert.ok(hub.includes("options['approvedBuilds'] = approved"), '安装未透传 approvedBuilds');
assert.ok(shell.includes('this.hub.refreshPluginManager()'), '界面进入插件页未刷新');
assert.ok(shell.includes('this.hub.installPluginBundle('), '界面缺少安装调用');
assert.ok(shell.includes('this.hub.setPluginBundleEnabled('), '界面缺少启停调用');
assert.ok(shell.includes('this.hub.removePluginBundle('), '界面缺少移除调用');
assert.ok(shell.includes('this.hub.retryPendingPluginChange()'), '界面缺少批准后重试');
assert.ok(shell.includes('this.snap.pluginPendingBuilds'), '界面缺少构建待批准提示');
assert.ok(shell.includes('this.snap.pluginSyncNote'), '界面缺少同步提示');
assert.ok(shell.includes('this.snap.pluginErrorCode'), '界面缺少失败提示');
assert.ok(shell.includes('v\' + bundle.version'), '界面未展示版本');
assert.ok(shell.includes("this.pluginRemoveTarget === bundle.name ? '确认移除'"), '界面缺少移除确认');

console.log('PASS Mobile plugin manager: projection, notices (build approval/sync/rollback), actions and UI anchors');
