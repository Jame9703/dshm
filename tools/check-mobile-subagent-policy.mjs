#!/usr/bin/env node
/**
 * 纯 VM 门禁：子智能体模型策略（C03，对齐 WebUI SubagentModelSelectionFields）。
 *
 * 隔离 VM 执行 SubagentModelPolicy.ets：命名空间投影、白名单去重/切换、候选=目录∪已存路由、
 * 保存校验（开启必须至少一个白名单）、默认路由 set/unset 操作生成与 revision 合并；
 * 静态核对 SessionHub.mutateSettingOps 与原生子页接线。不构建、不连 Host。
 * 用法：node tools/check-mobile-subagent-policy.mjs [--self-test]
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const ROOT = new URL('../', import.meta.url);
const read = rel => readFileSync(new URL(rel, ROOT), 'utf8');
const source = read('appstate/src/main/ets/model/SubagentModelPolicy.ets');
const hub = read('appstate/src/main/ets/store/SessionHub.ets');
const shell = read('phone/src/main/ets/mobile/MobileShell.ets').replaceAll('\r\n', '\n');
const page = read('phone/src/main/ets/mobile/MobileSubagentPolicy.ets').replaceAll('\r\n', '\n');

const NAMES = ['SUBAGENT_MODEL_SELECTION_NS', 'subagentRouteKey', 'subagentRouteOf', 'projectSubagentPolicy',
  'subagentRoutesPayload', 'subagentRoutePayload', 'subagentPolicyProblem', 'subagentRoutesEqual',
  'subagentPolicyMatches', 'subagentPolicyOps', 'subagentPolicyCandidates', 'toggleSubagentRoute',
  'subagentRoutesCopy', 'subagentPolicySummary'];

function load(text) {
  const code = stripTypeScriptTypes(text).replaceAll('export ', '')
    .replace(/^\s*import type[^\n]*\n/gm, '');
  return runInNewContext(code + `\n({ ${NAMES.join(', ')} })`, { console });
}

const eq = (actual, expected, msg) => assert.deepEqual(
  actual === undefined ? undefined : JSON.parse(JSON.stringify(actual)),
  expected === undefined ? undefined : JSON.parse(JSON.stringify(expected)), msg);
const plain = value => JSON.parse(JSON.stringify(value));
const ids = ops => ops.map(op => `${op.op}:${op.path.join('.')}` + ('value' in op ? '=' + JSON.stringify(op.value) : '')).join(' | ');

function verify(arkts) {
  const P = load(arkts);
  assert.equal(P.SUBAGENT_MODEL_SELECTION_NS, 'subagent-model-selection-settings');

  // 路由与 key：不解析 key，只做精确查找；provider/model 必须是非空字符串
  assert.equal(P.subagentRouteKey('p', 'm'), 'p\u0000m');
  eq(P.subagentRouteOf({ provider: 'p', model: 'm', extra: 1 }), { provider: 'p', model: 'm' });
  assert.equal(P.subagentRouteOf({ provider: '', model: 'm' }), undefined);
  assert.equal(P.subagentRouteOf({ provider: 'p' }), undefined);
  assert.equal(P.subagentRouteOf(null), undefined);
  assert.equal(P.subagentRouteOf(['p', 'm']), undefined);

  // 投影：缺省全关；非法/重复白名单项丢弃；defaultModel 非法按未指定（继承）
  eq(P.projectSubagentPolicy(undefined), { enabled: false, allowedModels: [], defaultModel: undefined });
  eq(P.projectSubagentPolicy({}), { enabled: false, allowedModels: [], defaultModel: undefined });
  const view = P.projectSubagentPolicy({
    enabled: true,
    allowedModels: [{ provider: 'p1', model: 'm1' }, { provider: 'p1', model: 'm1' }, { provider: '', model: 'x' }, { provider: 'p2', model: 'm2' }, 'bad'],
    defaultModel: { provider: 'p3', model: 'm3' }
  });
  eq(view, { enabled: true, allowedModels: [{ provider: 'p1', model: 'm1' }, { provider: 'p2', model: 'm2' }], defaultModel: { provider: 'p3', model: 'm3' } });
  assert.equal(P.projectSubagentPolicy({ enabled: 'yes' }).enabled, false, '只有严格 true 才算开启');
  assert.equal(P.projectSubagentPolicy({ defaultModel: { provider: 'p3', model: '' } }).defaultModel, undefined);

  // 白名单载荷：去掉重复与空值
  eq(P.subagentRoutesPayload([{ provider: 'b', model: '2' }, { provider: 'a', model: '1' }, { provider: 'a', model: '1' }, { provider: '', model: 'z' }]),
    [{ provider: 'b', model: '2' }, { provider: 'a', model: '1' }]);

  // 校验：开启且白名单为空不可保存；关闭时无白名单可保存；仅有空路由不可保存
  assert.ok(P.subagentPolicyProblem({ enabled: true, allowedModels: [], defaultModel: undefined }).includes('至少勾选一个'));
  assert.equal(P.subagentPolicyProblem({ enabled: false, allowedModels: [], defaultModel: undefined }), '');
  assert.ok(P.subagentPolicyProblem({ enabled: true, allowedModels: [{ provider: '', model: 'x' }], defaultModel: undefined }).length > 0);
  assert.equal(P.subagentPolicyProblem({ enabled: true, allowedModels: [{ provider: 'p', model: 'm' }], defaultModel: undefined }), '');

  // 操作生成：与 WebUI save 一致（set enabled、set allowedModels、仅默认路由变化时 set/unset）
  const off = { enabled: false, allowedModels: [], defaultModel: undefined };
  const on = { enabled: true, allowedModels: [{ provider: 'p', model: 'm' }], defaultModel: undefined };
  eq(P.subagentPolicyOps(off, { ...off }), [], '一致时不写');
  eq(P.subagentPolicyOps(off, { enabled: true, allowedModels: [], defaultModel: undefined }), [], '开启但无白名单不生成操作');
  const opsOn = P.subagentPolicyOps(off, on);
  assert.equal(ids(opsOn), 'set:enabled=true | set:allowedModels=[{"provider":"p","model":"m"}]');
  assert.equal(opsOn[0].value, true);
  const withDefault = P.subagentPolicyOps(off, { enabled: true, allowedModels: [{ provider: 'p', model: 'm' }], defaultModel: { provider: 'd', model: 'dm' } });
  assert.equal(ids(withDefault), 'set:enabled=true | set:allowedModels=[{"provider":"p","model":"m"}] | set:defaultModel={"provider":"d","model":"dm"}');
  // 只改默认模型：仍带 enabled/allowedModels（原子提交），并追加 defaultModel
  const hostDefault = { enabled: true, allowedModels: [{ provider: 'p', model: 'm' }], defaultModel: { provider: 'd', model: 'dm' } };
  const inheritBack = P.subagentPolicyOps(hostDefault, { enabled: true, allowedModels: [{ provider: 'p', model: 'm' }], defaultModel: undefined });
  assert.equal(ids(inheritBack), 'set:enabled=true | set:allowedModels=[{"provider":"p","model":"m"}] | unset:defaultModel');
  // 白名单顺序无关：同一集合不算改动
  const hostA = { enabled: false, allowedModels: [{ provider: 'a', model: '1' }, { provider: 'b', model: '2' }], defaultModel: undefined };
  const draftA = { enabled: false, allowedModels: [{ provider: 'b', model: '2' }, { provider: 'a', model: '1' }], defaultModel: undefined };
  assert.equal(P.subagentPolicyMatches(hostA, draftA), true);
  eq(P.subagentPolicyOps(hostA, draftA), []);
  assert.equal(P.subagentPolicyMatches(off, on), false);
  assert.equal(P.subagentRoutesEqual([{ provider: 'a', model: '1' }], [{ provider: 'a', model: '1' }, { provider: 'b', model: '2' }]), false);

  // 候选：目录顺序在前往后，已存/已下线路由保留在后；选中态按草稿 key；不原地改入参
  const catalog = [
    { provider: 'ds', providerName: 'DeepSeek', modelId: 'chat', modelName: 'DeepSeek Chat', description: '', efforts: [], defaultEffort: '' },
    { provider: 'ds', providerName: 'DeepSeek', modelId: 'reasoner', modelName: 'DeepSeek Reasoner', description: '', efforts: [], defaultEffort: '' },
    { provider: 'ds', providerName: 'DeepSeek', modelId: 'chat', modelName: '重复', description: '', efforts: [], defaultEffort: '' },
    { provider: 'off', providerName: '', modelId: 'old', modelName: '', description: '', efforts: [], defaultEffort: '' }
  ];
  const retained = [{ provider: 'gone', model: 'ghost' }, { provider: 'ds', model: 'chat' }];
  const candidates = P.subagentPolicyCandidates(catalog, retained, [P.subagentRouteKey('ds', 'chat'), P.subagentRouteKey('gone', 'ghost')]);
  eq(candidates.map(c => c.key), ['ds\u0000chat', 'ds\u0000reasoner', 'off\u0000old', 'gone\u0000ghost']);
  eq(candidates.map(c => c.available), [true, true, true, false]);
  eq(candidates.map(c => c.selected), [true, false, false, true]);
  assert.equal(candidates[2].providerName, 'off', '缺省显示名回退到 id');
  assert.equal(candidates[2].modelName, 'old');
  assert.equal(candidates[3].providerName, 'gone');

  // 白名单增删：不改入参；重复添加无效
  const before = [{ provider: 'p1', model: 'm1' }];
  const added = P.toggleSubagentRoute(before, 'p2', 'm2');
  eq(added, [{ provider: 'p1', model: 'm1' }, { provider: 'p2', model: 'm2' }]);
  eq(before, [{ provider: 'p1', model: 'm1' }], '不原地改');
  eq(P.toggleSubagentRoute(added, 'p1', 'm1'), [{ provider: 'p2', model: 'm2' }]);
  eq(P.toggleSubagentRoute(added, '', 'm'), added);
  eq(P.toggleSubagentRoute(added, 'p', ''), added);

  // 摘要
  assert.ok(P.subagentPolicySummary(off).includes('继承父会话'));
  assert.ok(P.subagentPolicySummary({ enabled: false, allowedModels: [], defaultModel: { provider: 'd', model: 'dm' } }).includes('d/dm'));
  assert.equal(P.subagentPolicySummary(on), '已允许自主选模型 · 1 个候选');
}

function verifyWiring(text = shell) {
  const shellText = text;
  const hubNeed = [
    'async mutateSettingOps(ns: string, ops: SettingOp[]): Promise<SettingsWriteResult>',
    "args['ops'] = ops as Object;",
    "args['expectedRevision'] = state.revision;",
    'const result: RpcResult = await this.conn.call(SETTINGS_MUTATE_ENDPOINT, args as Object);',
    'if (code === SETTINGS_CONFLICT) {'
  ];
  for (const item of hubNeed) {
    assert.ok(hub.includes(item), 'SessionHub 缺少：' + item);
  }
  const hubMutate = hub.slice(hub.indexOf('async mutateSettingOps'), hub.indexOf('async unsetSettingPath'));
  assert.ok(hubMutate.includes('await this.refreshSettings();') && hubMutate.includes('this.notify();'));
  assert.ok(hubMutate.includes('SettingsWriteOutcome.CONFLICT') && hubMutate.includes('SettingsWriteOutcome.REJECTED'));
  const hubPolicy = [
    "  SUBAGENT_MODEL_SELECTION_NS,\n  projectSubagentPolicy\n} from '../model/SubagentModelPolicy'",
    'subagentPolicy: SubagentPolicyView;',
    'private subagentPolicyState: SubagentPolicyView',
    'subagentPolicy: this.subagentPolicyState,',
    'this.applySubagentPolicyDescribe(value);',
    'getString(namespaces[i], \'ns\') === SUBAGENT_MODEL_SELECTION_NS'
  ];
  for (const item of hubPolicy) {
    assert.ok(hub.includes(item), 'SessionHub 策略投影缺少：' + item);
  }
  const shellNeed = [
    "import { MobileSubagentPolicy } from './MobileSubagentPolicy';",
    'private async saveSubagentPolicy(draft: SubagentPolicyView): Promise<string>',
    'const ops = subagentPolicyOps(this.snap.subagentPolicy, draft);',
    'const res = await this.hub.mutateSettingOps(SUBAGENT_MODEL_SELECTION_NS, ops);',
    "this.ModelsHomeRow('子智能体', this.subagentPolicySummaryText(), 'subagentpolicy', false)",
    "if (this.modelsPage === 'subagentpolicy') {\n      return 7;\n    }",
    "MobileSubagentPolicy({\n            hostPolicy: this.snap.subagentPolicy,\n            catalog: this.snap.models,",
    "return '子智能体';",
    'save: (draft: SubagentPolicyView): Promise<string> => this.saveSubagentPolicy(draft)',
    "this.modelsPage === 'subagentpolicy') {\n      this.modelsPage = '';\n      return;\n    }"
  ];
  for (const item of shellNeed) {
    assert.ok(shellText.includes(item), 'MobileShell 缺少：' + item);
  }
  const saveBody = shellText.slice(shellText.indexOf('private async saveSubagentPolicy'), shellText.indexOf('private async saveSubagentPolicy') + 900);
  assert.ok(saveBody.includes('if (res.outcome !== SettingsWriteOutcome.OK) {\n      return res.message;\n    }'), '保存失败必须回传可读原因');
  const pageNeed = [
    'export struct MobileSubagentPolicy',
    'subagentPolicyCandidates(this.catalog, retained, keys)',
    'subagentPolicyCandidates(this.catalog, retained, keys)',
    'toggleSubagentRoute(this.allowed, provider, model)',
    'subagentPolicyProblem(draft)',
    'subagentPolicyOps(this.hostView(), this.draftView())',
    "Text('允许子智能体自主选模型')",
    "'继承父会话模型'",
    "Text('子会话默认模型')",
    'this.pickDefault(key)',
    'this.toggleCandidate(provider, model)',
    'this.busy = true;',
    'serial !== this.opSerial'
  ];
  for (const item of pageNeed) {
    assert.ok(page.includes(item), 'MobileSubagentPolicy 缺少：' + item);
  }
  assert.ok(!/\bany\b/.test(page), '子页不得使用 any');
  assert.ok(!page.includes('this.hub') && !page.includes('SessionHub'), '子页不直接接触连接');
}

verify(source);
verifyWiring();
if (process.argv.includes('--self-test')) {
  const mutations = [
    ["return { provider: provider, model: model };", 'return { provider: provider, model: model.toUpperCase() };'],
    ['if (seen.indexOf(key) >= 0) {\n        continue;\n      }\n      seen.push(key);\n      allowed.push(route);', 'allowed.push(route);'],
    ["const enabled: boolean = recOf(value, 'enabled') === true;", "const enabled: boolean = recOf(value, 'enabled') !== false;"],
    ['if (view.enabled && subagentRoutesPayload(view.allowedModels).length === 0) {', 'if (false) {'],
    ["ops.push({ op: 'unset', path: ['defaultModel'] });", "ops.push({ op: 'set', path: ['defaultModel'], value: null });"],
    ['return { enabled: host.enabled, allowedModels: subagentRoutesCopy(host.allowedModels)', 'x'],
  ].slice(0, 5);
  for (const [before, after] of mutations) {
    const mutated = source.replaceAll('\r\n', '\n').replace(before, after);
    assert.notEqual(mutated, source.replaceAll('\r\n', '\n'), '变异失效 ' + before);
    assert.throws(() => verify(mutated), assert.AssertionError, '未检出回归 ' + before);
  }
  const shellMutations = [
    ['if (res.outcome !== SettingsWriteOutcome.OK) {\n      return res.message;\n    }\n    this.hub.loadStaticFacts()', 'if (false) {\n      return res.message;\n    }\n    this.hub.loadStaticFacts()']
  ];
  for (const [before, after] of shellMutations) {
    const mutated = shell.replace(before, after);
    assert.notEqual(mutated, shell, '变异失效 ' + before);
    assert.throws(() => verifyWiring(mutated), assert.AssertionError, '未检出回归 ' + before);
  }
  console.log('PASS 子智能体模型策略自检，全部 ' + (mutations.length + shellMutations.length) + ' 项变异均已检出');
} else {
  console.log('PASS 子智能体模型策略投影/候选/校验/操作生成、revision 合并提交与原生接线');
}
