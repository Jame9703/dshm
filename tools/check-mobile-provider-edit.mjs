#!/usr/bin/env node
/**
 * 纯 VM 门禁：手机已配置模型提供方的编辑与删除（C01）。
 *
 * 在隔离 VM 中执行 PiAiProviders.ets 的纯逻辑：编辑校验只检查改动字段、
 * 删除确认文案区分共享密钥与独占密钥、编辑视图与快照隔离；并静态核对
 * MobileShell 的编辑入口、删除确认与 unset 调用确实接线。不构建、不连 Host。
 * 用法：node tools/check-mobile-provider-edit.mjs [--self-test]
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const ROOT = new URL('../', import.meta.url);
const read = rel => readFileSync(new URL(rel, ROOT), 'utf8');
const source = read('appstate/src/main/ets/model/PiAiProviders.ets');
const index = read('appstate/src/main/ets/Index.ets');
const shell = read('phone/src/main/ets/mobile/MobileShell.ets').replaceAll('\r\n', '\n');

function load(text) {
  const code = stripTypeScriptTypes(text).replaceAll('export ', '');
  return runInNewContext(code + '\n({ providerKeyRef, sharedKeyRoutes, deleteProviderConfirm, cloneProviderView, checkProviderEdit, editKeyRef })');
}

function view(route, extra = {}) {
  return {
    route, displayName: extra.displayName ?? '', baseURL: extra.baseURL ?? `https://${route}.example/v1`,
    api: extra.api ?? 'openai-completions', apiKeyEnv: extra.apiKeyEnv ?? '',
    models: extra.models ?? [{ id: 'm1', name: 'M1', contextWindow: 0, maxTokens: 0 }]
  };
}

function verify(arkts) {
  const PA = load(arkts);
  const a = view('alpha', { displayName: '阿尔法', apiKeyEnv: 'CUSTOM_ALPHA_KEY' });
  const b = view('beta', { apiKeyEnv: 'CUSTOM_ALPHA_KEY' });
  const c = view('gamma');
  const all = [a, b, c];

  // 凭据引用：profile 记录优先，否则官方派生规则
  assert.equal(PA.providerKeyRef(a), 'CUSTOM_ALPHA_KEY');
  assert.equal(PA.providerKeyRef(c), 'GAMMA_API_KEY');
  assert.equal(PA.editKeyRef(a), 'CUSTOM_ALPHA_KEY');
  assert.equal(PA.editKeyRef(c), 'GAMMA_API_KEY');

  // 共享密钥识别：排除自身，只看引用同一凭据的其他路由
  assert.deepEqual([...PA.sharedKeyRoutes('alpha', 'CUSTOM_ALPHA_KEY', all)], ['beta']);
  assert.deepEqual([...PA.sharedKeyRoutes('gamma', '', all)], []);
  const derived = [view('delta'), view('delta2', { apiKeyEnv: 'DELTA_API_KEY' })];
  assert.deepEqual([...PA.sharedKeyRoutes('delta', '', derived)], ['delta2']);

  // 删除确认：说明模型数量，并明确共享密钥不受删除影响 / 独占密钥也不自动清除
  const sharedText = PA.deleteProviderConfirm(a, all);
  assert.ok(sharedText.includes('阿尔法') && sharedText.includes('1 个模型'), sharedText);
  assert.ok(sharedText.includes('CUSTOM_ALPHA_KEY') && sharedText.includes('beta'), sharedText);
  assert.ok(sharedText.includes('不会清除') && sharedText.includes('共享密钥'), sharedText);
  const ownText = PA.deleteProviderConfirm(c, all);
  assert.ok(ownText.includes('GAMMA_API_KEY') && ownText.includes('不会清除'), ownText);
  assert.ok(ownText.includes('凭据页'), ownText);
  const bare = PA.deleteProviderConfirm(view('bare', { apiKeyEnv: '', displayName: '' }), []);
  assert.ok(bare.includes('「bare」') && bare.includes('BARE_API_KEY') && bare.includes('不会清除'), bare);

  // 编辑视图与快照隔离：改表单不污染 Host 投影
  const copy = PA.cloneProviderView(a);
  copy.displayName = '改过';
  copy.models[0].id = 'changed';
  assert.equal(a.displayName, '阿尔法');
  assert.equal(a.models[0].id, 'm1');
  assert.equal(copy.route, 'alpha');

  // 编辑校验：只校验改动字段
  const same = view('alpha', { displayName: '新名字', apiKeyEnv: 'CUSTOM_ALPHA_KEY' });
  assert.equal(PA.checkProviderEdit(a, same, []).ok, true, '只改显示名不依赖协议候选');
  const badUrl = view('alpha', { baseURL: 'ftp://x', apiKeyEnv: 'CUSTOM_ALPHA_KEY' });
  assert.equal(PA.checkProviderEdit(a, badUrl, []).ok, false);
  const badApi = view('alpha', { api: 'unknown-proto', apiKeyEnv: 'CUSTOM_ALPHA_KEY' });
  assert.equal(PA.checkProviderEdit(a, badApi, ['openai-completions']).ok, false);
  assert.equal(PA.checkProviderEdit(a, badApi, ['unknown-proto', 'openai-completions']).ok, true);
  const trimmed = view('alpha', { baseURL: '  https://alpha.example/v1  ', apiKeyEnv: 'CUSTOM_ALPHA_KEY' });
  assert.equal(PA.checkProviderEdit(a, trimmed, []).ok, true, '仅首尾空白不算改动');
}

function verifyShell(text) {
  const need = [
    'private openEditModelSheet(provider: PiAiProviderView): void',
    'private editingKeyNote(): string',
    'private requestDeleteEditingProvider(): void',
    'private async submitEditModel(): Promise<void>',
    'private confirmDeleteProvider(provider: PiAiProviderView): void',
    'private async deleteProvider(route: string): Promise<void>',
    'this.hub.unsetSettingPath(PIAI_SETTINGS_NS, piAiRoutePath(route))',
    'deleteProviderConfirm(provider, this.snap.piAiProviders)',
    'changedScalarFields(before, after)',
    'this.hub.writeSettingPath(PIAI_SETTINGS_NS, piAiFieldPath(route, field),',
    'scalarFieldValue(after, field)',
    'editKeyRef(before)',
    'sharedKeyRoutes(provider.route, provider.apiKeyEnv, this.snap.piAiProviders)',
    "this.addModelEditing.length > 0 ? '编辑模型提供方' : '添加模型提供方'",
    ".enabled(this.addModelEditing.length === 0)",
    'this.openEditModelSheet(provider);',
    "value: '删除',",
    "title: '删除这个模型提供方？',"
  ];
  for (const item of need) {
    assert.ok(text.includes(item), '缺少接线：' + item);
  }
  // 编辑保存只在模型清单确实变化时才写 models（未变不整段覆盖）
  const editBody = text.slice(text.indexOf('private async submitEditModel'), text.indexOf('private confirmDeleteProvider'));
  assert.ok(editBody.length > 0);
  assert.ok(editBody.includes('modelsDiffer(before.models, this.addModelModels)'));
  assert.ok(editBody.includes("piAiModelsPath(route)"));
  assert.ok(editBody.indexOf('if (modelsChanged)') > 0);
  // 新建分支保持在 submitAddModel 内：有编辑路由时先转编辑保存
  const addBody = text.slice(text.indexOf('private async submitAddModel'), text.indexOf('private async submitAddModel') + 700);
  assert.ok(addBody.includes('if (this.addModelEditing.length > 0) {\n      await this.submitEditModel();\n      return;\n    }'));
  // 编辑入口打开时清空上一次编辑路由；新建入口重置编辑态
  assert.ok(text.includes("this.addModelEditing = '';\n    this.addModelModels = [];\n    this.addModelRoute = '';"));
}

verify(source);
verifyShell(shell);
for (const name of ['providerKeyRef', 'sharedKeyRoutes', 'deleteProviderConfirm', 'cloneProviderView', 'checkProviderEdit', 'editKeyRef']) {
  assert.ok(new RegExp('\\b' + name + ',?\\s*$|\\b' + name + ',\\r?\\n', 'm').test(index), 'Index 未导出 ' + name);
}
if (process.argv.includes('--self-test')) {
  const mutations = [
    ['if (all[i].route === route) {\n      continue;\n    }', ''],
    ['text += `\\n密钥 ${keyRef} 同时被 ${shared.join(\'、\')} 引用：删除提供方不会清除这把共享密钥，其他提供方继续可用。`;', ''],
    ['models.push(cloneModelRow(view.models[i]));', 'models.push(view.models[i]);'],
    ['if (before.api !== after.api) {\n    return checkProtocol(after.api, choices);\n  }', ''],
    ['if (before.baseURL !== after.baseURL.trim()) {\n    const url: PiAiFieldCheck = checkBaseURL(after.baseURL);', 'if (false) {\n    const url: PiAiFieldCheck = checkBaseURL(after.baseURL);'],
    ['return before.apiKeyEnv.length > 0 ? before.apiKeyEnv : deriveKeyRef(before.route);', 'return deriveKeyRef(before.route);']
  ];
  for (const [before, after] of mutations) {
    const mutated = source.replaceAll('\r\n', '\n').replace(before, after);
    assert.notEqual(mutated, source.replaceAll('\r\n', '\n'), '变异失效 ' + before);
    assert.throws(() => verify(mutated), assert.AssertionError, '未检出回归 ' + before);
  }
  for (const [before, after] of [
    ['this.hub.unsetSettingPath(PIAI_SETTINGS_NS, piAiRoutePath(route))', 'this.hub.unsetSettingPath(PIAI_SETTINGS_NS, [])'],
    ["this.addModelEditing = '';\n    this.addModelModels = [];\n    this.addModelRoute = '';", "this.addModelModels = [];\n    this.addModelRoute = '';"]
  ]) {
    const mutated = shell.replace(before, after);
    assert.notEqual(mutated, shell, '变异失效 ' + before);
    assert.throws(() => verifyShell(mutated), assert.AssertionError, '未检出回归 ' + before);
  }
  console.log('PASS 提供方编辑/删除自检，全部 8 项变异均已检出');
} else {
  console.log('PASS 提供方编辑校验、共享密钥提示、删除确认与原生接线');
}
