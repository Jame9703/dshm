#!/usr/bin/env node
/**
 * 纯 VM 门禁：网页搜索与获取设置（C04，对齐 WebUI WebSearchCard）。
 *
 * 隔离 VM 执行 WebSearchSettings.ets：三个命名空间（web / web-deepseek-api / web-search-deepseek）
 * 的投影、缺省默认、校验（数量范围/整数、凭据方式枚举、端点与密钥引用格式）与按命名空间分组的
 * set/unset 操作生成；静态核对 SessionHub 投影与原生子页接线。不构建、不连 Host。
 * 用法：node tools/check-mobile-web-search-settings.mjs [--self-test]
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const ROOT = new URL('../', import.meta.url);
const read = rel => readFileSync(new URL(rel, ROOT), 'utf8');
const source = read('appstate/src/main/ets/model/WebSearchSettings.ets').replaceAll('\r\n', '\n');
const hub = read('appstate/src/main/ets/store/SessionHub.ets').replaceAll('\r\n', '\n');
const shell = read('phone/src/main/ets/mobile/MobileShell.ets').replaceAll('\r\n', '\n');
const page = read('phone/src/main/ets/mobile/MobileWebSearchSettings.ets').replaceAll('\r\n', '\n');

const NAMES = ['WEB_NS', 'WEB_API_NS', 'WEB_SEARCH_NS', 'WEB_BILLINGS', 'WEB_OFFICIAL_SEARCH_PROVIDERS',
  'WEB_OFFICIAL_FETCH_PROVIDERS', 'WEB_COUNT_MIN', 'WEB_COUNT_MAX', 'WEB_COUNT_DEFAULT', 'WEB_MAX_USES_MIN',
  'WEB_MAX_USES_DEFAULT', 'WEB_DEFAULT_API_KEY_REF', 'projectWebSettings', 'webSettingsProblem',
  'webSettingsPlan', 'webSettingsPlanCount', 'webSettingsSummary', 'webBillingLabel', 'copyWebSettings',
  'parseWebInt'];

function load(text) {
  const code = stripTypeScriptTypes(text).replaceAll('export ', '')
    .replace(/^\s*import type[^\n]*\n/gm, '');
  return runInNewContext(code + `\n({ ${NAMES.join(', ')} })`, { console });
}

const eq = (actual, expected, msg) => assert.deepEqual(
  actual === undefined ? undefined : JSON.parse(JSON.stringify(actual)),
  expected === undefined ? undefined : JSON.parse(JSON.stringify(expected)), msg);
const ids = ops => ops.map(op => `${op.op}:${op.path.join('.')}` + ('value' in op ? '=' + JSON.stringify(op.value) : '')).join(' | ');

function verify(arkts) {
  const P = load(arkts);
  assert.equal(P.WEB_NS, 'web');
  assert.equal(P.WEB_API_NS, 'web-deepseek-api');
  assert.equal(P.WEB_SEARCH_NS, 'web-search-deepseek');
  eq(P.WEB_BILLINGS, ['auto', 'account', 'api-key']);
  eq(P.WEB_OFFICIAL_SEARCH_PROVIDERS, ['deepseek-search-api', 'deepseek-official']);
  eq(P.WEB_OFFICIAL_FETCH_PROVIDERS, ['http', 'deepseek-fetch-api']);

  // 缺省投影 = Host 默认：自动选择提供方、10 条结果、auto 凭据、旧版默认密钥引用、maxUses=5
  eq(P.projectWebSettings(undefined, undefined, undefined), {
    searchProvider: '', fetchProvider: '', count: 10, searchBilling: 'auto', fetchBilling: 'auto',
    searchBaseURL: '', searchApiKeyEnv: '', fetchBaseURL: '', fetchApiKeyEnv: '',
    legacyApiKeyEnv: 'DEEPSEEK_API_KEY', legacyBaseURL: '', maxUses: 5
  });

  // 完整投影
  eq(P.projectWebSettings(
    { searchProvider: 'deepseek-search-api', fetchProvider: 'http' },
    { count: 25, searchBilling: 'account', fetchBilling: 'api-key', searchBaseURL: 'https://search.example/v1',
      searchApiKeyEnv: 'SR_KEY', fetchBaseURL: 'https://fetch.example', fetchApiKeyEnv: 'FT_KEY' },
    { apiKeyEnv: 'MY_SEARCH_KEY', baseURL: 'https://legacy.example', maxUses: 7 }),
    { searchProvider: 'deepseek-search-api', fetchProvider: 'http', count: 25, searchBilling: 'account',
      fetchBilling: 'api-key', searchBaseURL: 'https://search.example/v1', searchApiKeyEnv: 'SR_KEY',
      fetchBaseURL: 'https://fetch.example', fetchApiKeyEnv: 'FT_KEY', legacyApiKeyEnv: 'MY_SEARCH_KEY',
      legacyBaseURL: 'https://legacy.example', maxUses: 7 });
  // 非法类型/未知枚举回退默认
  const bad = P.projectWebSettings({ searchProvider: 3 }, { count: 'many', searchBilling: 'weird' }, { maxUses: -1, apiKeyEnv: '' });
  assert.equal(bad.searchProvider, '');
  assert.equal(bad.count, 10);
  assert.equal(bad.searchBilling, 'auto');
  assert.equal(bad.legacyApiKeyEnv, 'DEEPSEEK_API_KEY');
  assert.equal(bad.maxUses, -1, '数值投影保留原值，交给校验拦截');

  const base = P.projectWebSettings(undefined, undefined, undefined);
  assert.equal(P.webSettingsProblem(base), '', '缺省视图合法');
  // 数量：整数 1..50
  assert.ok(P.webSettingsProblem({ ...base, count: 0 }).includes('1–50'));
  assert.ok(P.webSettingsProblem({ ...base, count: 51 }).includes('1–50'));
  assert.ok(P.webSettingsProblem({ ...base, count: 2.5 }).includes('整数'));
  assert.ok(P.webSettingsProblem({ ...base, count: NaN }).includes('整数'));
  assert.equal(P.webSettingsProblem({ ...base, count: 1 }), '');
  assert.equal(P.webSettingsProblem({ ...base, count: 50 }), '');
  // maxUses：>= 1 的整数
  assert.ok(P.webSettingsProblem({ ...base, maxUses: 0 }).includes('maxUses'.length ? '最大使用次数' : ''));
  assert.ok(P.webSettingsProblem({ ...base, maxUses: 1.5 }).includes('最大使用次数'));
  assert.equal(P.webSettingsProblem({ ...base, maxUses: 1 }), '');
  // 凭据方式枚举
  assert.ok(P.webSettingsProblem({ ...base, searchBilling: 'bad' }).includes('搜索 API 凭据方式'));
  assert.ok(P.webSettingsProblem({ ...base, fetchBilling: 'bad' }).includes('获取 API 凭据方式'));
  // 提供方 ID 与密钥引用不得含空白
  assert.ok(P.webSettingsProblem({ ...base, searchProvider: 'deep seek' }).includes('搜索提供方 ID'));
  assert.ok(P.webSettingsProblem({ ...base, fetchProvider: 'a b' }).includes('获取提供方 ID'));
  assert.ok(P.webSettingsProblem({ ...base, searchApiKeyEnv: 'A B' }).includes('Search API 密钥引用'));
  assert.ok(P.webSettingsProblem({ ...base, fetchApiKeyEnv: 'A\tB' }).includes('Fetch API 密钥引用'));
  assert.ok(P.webSettingsProblem({ ...base, legacyApiKeyEnv: 'A B' }).includes('旧版搜索密钥引用'));
  // 端点：空合法；非空必须 http/https 且不含空白
  assert.ok(P.webSettingsProblem({ ...base, searchBaseURL: 'ftp://x' }).includes('Search API 兼容端点'));
  assert.ok(P.webSettingsProblem({ ...base, fetchBaseURL: 'https://' }).includes('Fetch API 兼容端点'));
  assert.ok(P.webSettingsProblem({ ...base, fetchBaseURL: 'https://a b' }).includes('Fetch API 兼容端点'));
  assert.ok(P.webSettingsProblem({ ...base, legacyBaseURL: 'legacy.example' }).includes('旧版 Messages 端点'));
  const good = { ...base, searchProvider: 'deepseek-search-api', fetchProvider: 'http', count: 20,
    searchBilling: 'api-key', fetchBilling: 'account', searchBaseURL: 'https://search.example/v1',
    searchApiKeyEnv: 'SR_KEY', fetchBaseURL: 'http://127.0.0.1:8080', fetchApiKeyEnv: 'FT_KEY',
    legacyApiKeyEnv: '', legacyBaseURL: 'https://legacy.example', maxUses: 3 };
  assert.equal(P.webSettingsProblem(good), '', '旧版密钥引用留空 = 恢复默认，合法');

  // 一致无操作
  const emptyPlan = P.webSettingsPlan(base, { ...base });
  eq(emptyPlan, { web: [], api: [], legacy: [] });
  assert.equal(P.webSettingsPlanCount(emptyPlan), 0);
  // 非法草稿不产生任何操作
  eq(P.webSettingsPlan(base, { ...base, count: 0, searchProvider: 'x' }), { web: [], api: [], legacy: [] });
  // 全量改动：按命名空间分组、只写差异字段
  const plan = P.webSettingsPlan(base, good);
  assert.equal(ids(plan.web), 'set:searchProvider="deepseek-search-api" | set:fetchProvider="http"');
  assert.equal(ids(plan.api), 'set:count=20 | set:searchBilling="api-key" | set:fetchBilling="account" | '
    + 'set:searchBaseURL="https://search.example/v1" | set:searchApiKeyEnv="SR_KEY" | '
    + 'set:fetchBaseURL="http://127.0.0.1:8080" | set:fetchApiKeyEnv="FT_KEY"');
  assert.equal(ids(plan.legacy), 'unset:apiKeyEnv | set:baseURL="https://legacy.example" | set:maxUses=3',
    '旧版密钥引用留空 → unset 恢复默认');
  assert.equal(P.webSettingsPlanCount(plan), 12);
  // 清空覆盖字段 → unset；显式选 10/auto/5 与默认一致不写
  const stored = P.projectWebSettings({ searchProvider: 'deepseek-official', fetchProvider: 'deepseek-fetch-api' },
    { count: 30, searchBilling: 'account', searchBaseURL: 'https://s.example', searchApiKeyEnv: 'K' },
    { apiKeyEnv: 'LEGACY_KEY', baseURL: 'https://l.example', maxUses: 9 });
  const cleared = { ...base, legacyApiKeyEnv: '' };
  const clearPlan = P.webSettingsPlan(stored, cleared);
  assert.equal(ids(clearPlan.web), 'unset:searchProvider | unset:fetchProvider');
  assert.equal(ids(clearPlan.api), 'set:count=10 | set:searchBilling="auto" | unset:searchBaseURL | unset:searchApiKeyEnv');
  assert.equal(ids(clearPlan.legacy), 'unset:apiKeyEnv | unset:baseURL | set:maxUses=5');
  // 只改 legacy.maxUses：其他命名空间为空
  const onlyMax = P.webSettingsPlan(stored, { ...stored, maxUses: 6 });
  eq(onlyMax.web, []);
  eq(onlyMax.api, []);
  assert.equal(ids(onlyMax.legacy), 'set:maxUses=6');

  // 摘要与标签
  assert.equal(P.webSettingsSummary(base), '搜索 自动选择 · 获取 自动选择');
  assert.equal(P.webSettingsSummary(stored), '搜索 deepseek-official · 获取 deepseek-fetch-api');
  assert.equal(P.webBillingLabel('auto'), '自动');
  assert.equal(P.webBillingLabel('account'), '账号');
  assert.equal(P.webBillingLabel('api-key'), 'API Key');
  assert.equal(P.webBillingLabel('other'), '自动');

  // 拷贝隔离
  const copied = P.copyWebSettings(good);
  copied.searchProvider = 'changed';
  assert.equal(good.searchProvider, 'deepseek-search-api', '拷贝不共享引用');
  eq(P.copyWebSettings(good), good);

  // 整数文本解析
  assert.equal(P.parseWebInt('12'), 12);
  assert.equal(P.parseWebInt(' 7 '), 7);
  assert.ok(Number.isNaN(P.parseWebInt('')));
  assert.ok(Number.isNaN(P.parseWebInt('1.5')));
  assert.ok(Number.isNaN(P.parseWebInt('-3')));
  assert.ok(Number.isNaN(P.parseWebInt('7a')));
  assert.ok(Number.isNaN(P.parseWebInt('1e3')));
}

function verifyWiring(text = shell, hubText = hub) {
  const shellText = text;
  const hubNeed = [
    "import {\n  WEB_NS,\n  WEB_API_NS,\n  WEB_SEARCH_NS,\n  projectWebSettings\n} from '../model/WebSearchSettings';",
    'webSettings: WebSettingsView;',
    'private webSettingsState: WebSettingsView = projectWebSettings(undefined, undefined, undefined);',
    'webSettings: this.webSettingsState,',
    'this.applyWebSettingsDescribe(value);',
    'if (name === WEB_NS) {',
    '} else if (name === WEB_API_NS) {',
    '} else if (name === WEB_SEARCH_NS) {',
    'this.webSettingsState = projectWebSettings('
  ];
  for (const item of hubNeed) {
    assert.ok(hubText.includes(item), 'SessionHub 网页搜索投影缺少：' + item);
  }
  const shellNeed = [
    "import { MobileWebSearchSettings } from './MobileWebSearchSettings';",
    'private async saveWebSettings(draft: WebSettingsView): Promise<string>',
    'const plan: WebSettingsPlan = webSettingsPlan(this.snap.webSettings, draft);',
    'await this.hub.mutateSettingOps(WEB_NS, plan.web)',
    'await this.hub.mutateSettingOps(WEB_API_NS, plan.api)',
    'await this.hub.mutateSettingOps(WEB_SEARCH_NS, plan.legacy)',
    "this.ModelsHomeRow('网页搜索与获取', this.webSettingsSummaryText(), 'websearch', false)",
    "if (this.modelsPage === 'websearch') {\n      return 8;\n    }",
    "return '网页搜索与获取';",
    "return '搜索与获取提供方、结果数量、密钥引用与兼容端点';",
    "if (this.sheet === 'modelsettings' && this.modelsPage === 'websearch') {\n      this.modelsPage = '';\n      return;\n    }",
    "if (this.sheet === 'modelsettings' && this.modelsPage === 'websearch') {\n      return 640;\n    }",
    "MobileWebSearchSettings({\n            hostSettings: this.snap.webSettings,",
    'save: (draft: WebSettingsView): Promise<string> => this.saveWebSettings(draft)',
    'this.modelsLayerOffset(8)',
    "this.modelsSubActive('websearch')",
    'return this.sheetFrameHeight(this.modelsAddBottomActive()) + 5 * 64 + 30 + 12 + 38 +'
  ];
  for (const item of shellNeed) {
    assert.ok(shellText.includes(item), 'MobileShell 缺少：' + item);
  }
  const saveBody = shellText.slice(shellText.indexOf('private async saveWebSettings'), shellText.indexOf('private async saveWebSettings') + 1500);
  assert.ok(saveBody.includes('if (webRes.outcome !== SettingsWriteOutcome.OK) {\n        return `搜索/获取提供方未保存：${webRes.message}`;\n      }'), 'web 提供方保存失败必须回传原因');
  assert.ok(saveBody.includes('if (apiRes.outcome !== SettingsWriteOutcome.OK) {\n        return `DeepSeek Search/Fetch API 设置未保存：${apiRes.message}`;\n      }'), 'API 设置保存失败必须回传原因');
  assert.ok(saveBody.includes('if (legacyRes.outcome !== SettingsWriteOutcome.OK) {\n        return `旧版 Messages 搜索设置未保存：${legacyRes.message}`;\n      }'), '旧版搜索保存失败必须回传原因');
  assert.ok(saveBody.includes('if (webSettingsPlanCount(plan) === 0) {\n      return \'\';\n    }'), '无改动不发起写入');
  const pageNeed = [
    'export struct MobileWebSearchSettings',
    'webSettingsPlanCount(webSettingsPlan(this.hostView(), this.draftView()))',
    'webSettingsProblem(draft)',
    "this.SectionTitle('搜索与获取提供方（web）')",
    "this.SectionTitle('DeepSeek Search / Fetch API（web-deepseek-api）')",
    "this.SectionTitle('旧版 Messages 搜索（web-search-deepseek）')",
    "this.Field('搜索提供方'",
    "this.Field('获取提供方'",
    "this.Field('每次搜索返回结果数量'",
    "this.Field('Search API 兼容端点（覆盖默认）'",
    "this.Field('Search API 密钥引用'",
    "this.Field('Fetch API 兼容端点（覆盖默认）'",
    "this.Field('Fetch API 密钥引用'",
    "this.Field('密钥引用'",
    "this.Field('Messages 兼容端点'",
    "this.Field('最大使用次数（maxUses）'",
    'this.BillingRow(',
    'parseWebInt(this.countText)',
    'parseWebInt(this.maxUsesText)',
    'this.busy = true;',
    'serial !== this.opSerial',
    'this.resetDraft();'
  ];
  for (const item of pageNeed) {
    assert.ok(page.includes(item), 'MobileWebSearchSettings 缺少：' + item);
  }
  assert.ok(!/\bany\b/.test(page), '子页不得使用 any');
  assert.ok(!page.includes('this.hub') && !page.includes('SessionHub'), '子页不直接接触连接');
  assert.ok(!page.includes('credentials/') && !page.includes('credentialsWrite'), '子页只写密钥引用名，不直接写密钥');
}

verify(source);
verifyWiring();
if (process.argv.includes('--self-test')) {
  const mutations = [
    ['count: isFinite(countRaw) ? countRaw : WEB_COUNT_DEFAULT,', 'count: isFinite(countRaw) ? countRaw : 0,'],
    ["return WEB_BILLINGS.indexOf(raw) >= 0 ? raw : 'auto';", "return 'auto';"],
    ['|| view.count < WEB_COUNT_MIN || view.count > WEB_COUNT_MAX) {', '|| view.count < WEB_COUNT_MIN || view.count > 999) {'],
    ["if (draftValue.length === 0) {\n    ops.push({ op: 'unset', path: [path] });", "if (draftValue.length === 0) {\n    ops.push({ op: 'set', path: [path], value: '' });"],
    ['return plan.web.length + plan.api.length + plan.legacy.length;', 'return plan.web.length + plan.api.length;'],
    ['if (trimmed.length === 0) {\n    return NaN;', 'if (trimmed.length === 0) {\n    return 0;']
  ];
  for (const [before, after] of mutations) {
    const mutated = source.replace(before, after);
    assert.notEqual(mutated, source, '变异失效 ' + before);
    assert.throws(() => verify(mutated), assert.AssertionError, '未检出回归 ' + before);
  }
  const shellMutations = [
    ['if (webRes.outcome !== SettingsWriteOutcome.OK) {\n        return `搜索/获取提供方未保存：${webRes.message}`;\n      }', 'if (false) {\n        return `搜索/获取提供方未保存：${webRes.message}`;\n      }'],
    ['if (webSettingsPlanCount(plan) === 0) {\n      return \'\';\n    }', 'if (false) {\n      return \'\';\n    }']
  ];
  for (const [before, after] of shellMutations) {
    const mutated = shell.replace(before, after);
    assert.notEqual(mutated, shell, '变异失效 ' + before);
    assert.throws(() => verifyWiring(mutated), assert.AssertionError, '未检出回归 ' + before);
  }
  const hubMutations = [
    ['this.applyWebSettingsDescribe(value);\n    this.describeWritable', 'this.describeWritable']
  ];
  for (const [before, after] of hubMutations) {
    const mutated = hub.replace(before, after);
    assert.notEqual(mutated, hub, '变异失效 ' + before);
    assert.throws(() => verifyWiring(shell, mutated), assert.AssertionError, '未检出回归 ' + before);
  }
  console.log('PASS 网页搜索与获取设置自检，全部 ' + (mutations.length + shellMutations.length + hubMutations.length) + ' 项变异均已检出');
} else {
  console.log('PASS 网页搜索与获取设置投影/校验/操作生成、三命名空间提交与原生接线');
}
