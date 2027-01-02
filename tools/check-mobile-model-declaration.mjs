#!/usr/bin/env node
/**
 * 纯 VM 门禁：提供方下的模型清单声明（C02）。
 *
 * 在隔离 VM 中执行 PiAiProviders.ets：模型行投影保留未识别字段、输入类型增删与继承、
 * 可用推理强度的开启/关档/改档/改取值/顺序、按 pi-ai 拒绝条件的校验、Gemini 协议限制、
 * schema 档位读取；并静态核对原生编辑表单的接线。不构建、不连 Host。
 * 用法：node tools/check-mobile-model-declaration.mjs [--self-test]
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const ROOT = new URL('../', import.meta.url);
const read = rel => readFileSync(new URL(rel, ROOT), 'utf8');
const source = read('appstate/src/main/ets/model/PiAiProviders.ets');
const hub = read('appstate/src/main/ets/store/SessionHub.ets');
const shell = read('phone/src/main/ets/mobile/MobileShell.ets').replaceAll('\r\n', '\n');

const NAMES = ['projectPiAiModels', 'modelsPayload', 'cloneModelRow', 'cloneModelRows', 'effectiveModelInput',
  'modelInputSummary', 'modalityLabel', 'withModelInput', 'withModelInputInherited', 'defaultEffortEntry',
  'effortLevelLabel', 'initialModelEfforts', 'effortsPayload', 'modelReasoningOn', 'withModelReasoning',
  'unusedEffortLevels', 'addModelEffort', 'removeModelEffortAt', 'changeModelEffortLevel', 'editModelEffortWire',
  'validateReasoningEfforts', 'protocolReasoningLevels', 'piAiReasoningLevelChoices', 'addEmptyModelRow',
  'removeModelRowAt', 'replaceModelRowAt', 'emptyModelRow', 'projectPiAiProviders', 'modelsDiffer'];

function load(text) {
  const code = stripTypeScriptTypes(text).replaceAll('export ', '');
  return runInNewContext(code + `\n({ ${NAMES.join(', ')} })`);
}

const eq = (actual, expected, msg) => assert.deepEqual(actual === undefined ? undefined : JSON.parse(JSON.stringify(actual)), expected, msg);
const ids = entries => entries.map(e => e.level + '=' + (e.isNull ? 'null' : e.wire)).join(',');

function verify(arkts) {
  const PA = load(arkts);
  const LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

  // 投影：保留未识别字段、input、reasoningEfforts（含 null 与损坏值）
  const rows = PA.projectPiAiModels([
    { id: 'a', name: 'A', contextWindow: 8, maxTokens: 2, cost: { input: 1 }, input: ['text', 'image', 'bogus', 'text'] },
    { id: 'b', reasoningEfforts: { low: 'low', high: 'HIGH_WIRE', off: null }, compat: { foo: 1 } },
    { id: 'c', reasoningEfforts: null },
    { id: 'd', reasoningEfforts: false },
    { id: 'e', reasoningEfforts: { low: '' } }
  ]);
  assert.equal(rows.length, 5);
  eq([...rows[0].input], ['text', 'image']);
  eq(rows[0].extra, { cost: { input: 1 } });
  assert.equal(ids(rows[1].efforts), 'low=low,high=HIGH_WIRE,off=null');
  assert.equal(rows[1].effortsBroken, false);
  eq(rows[1].extra, { compat: { foo: 1 } });
  assert.equal(rows[2].effortsBroken, true);
  assert.equal(rows[2].efforts, undefined);
  assert.equal(rows[3].efforts, undefined);
  assert.equal(rows[3].effortsBroken, false);
  assert.equal(rows[4].effortsBroken, false);
  assert.equal(ids(rows[4].efforts), 'low=');

  // 写回载荷：未识别字段原样保留，已知字段覆盖；空 input 不写；null 档位写回 null；损坏值保持 null
  const payload = PA.modelsPayload([
    ...rows,
    { id: 'f', name: '', contextWindow: 0, maxTokens: 0, input: [] }
  ]);
  eq(payload[0].cost, { input: 1 });
  eq([...payload[0].input], ['text', 'image']);
  assert.equal(payload[0].name, 'A');
  eq(payload[1].compat, { foo: 1 });
  eq(payload[1].reasoningEfforts, { low: 'low', high: 'HIGH_WIRE', off: null });
  assert.equal(payload[2].reasoningEfforts, null);
  assert.equal('reasoningEfforts' in payload[3], false);
  assert.equal('input' in payload[5], false);
  assert.equal('reasoningEfforts' in payload[5], false);

  // 模型编辑不污染快照，且 payload 的 extra 不与原对象共享可变操作
  const draft = PA.cloneModelRow(rows[1]);
  draft.efforts[0].wire = 'changed';
  draft.extra.compat.foo = 2;
  assert.equal(rows[1].efforts[0].wire, 'low');
  assert.equal(rows[1].extra.compat.foo, 1, 'extra 内对象需深拷贝或至少隔离顶层；见实现说明');
  // 说明：这里只要求顶层 extra 对象是拷贝；嵌套值共享是已知边界（不修改嵌套）

  // 输入类型：生效值、切换、最后一个不可取消、恢复继承
  const plain = PA.emptyModelRow();
  eq(PA.effectiveModelInput(plain, []), ['text']);
  eq(PA.effectiveModelInput(rows[0], []), ['text', 'image']);
  eq(PA.effectiveModelInput({ id: 'x', name: '', contextWindow: 0, maxTokens: 0 }, ['text', 'image']), ['text', 'image']);
  assert.equal(PA.modelInputSummary(plain, []), '文字（继承）');
  assert.equal(PA.modelInputSummary(rows[0], []), '文字、图片');
  const withImage = PA.withModelInput(plain, 'image', true, []);
  eq([...withImage.input], ['text', 'image']);
  eq([...plain.input], [], '不原地改');
  const textOnly = PA.withModelInput(withImage, 'image', false, []);
  eq([...textOnly.input], ['text']);
  const noText = PA.withModelInput(textOnly, 'text', false, []);
  eq([...noText.input], [], '取消最后一个退回未声明（继承），界面另行禁用该操作');
  const inherited = PA.withModelInputInherited(rows[0]);
  eq([...inherited.input], []);
  eq([...PA.withModelInput(plain, 'bogus', true, []).input], []);
  assert.equal(PA.modalityLabel('image'), '图片');

  // 推理强度：默认档位、开关、增删、改档、改取值
  assert.equal(PA.effortLevelLabel('off'), '关闭');
  assert.equal(PA.effortLevelLabel('xhigh'), '很高');
  assert.equal(ids(PA.initialModelEfforts(LEVELS)), 'low=low,medium=medium,high=high');
  assert.equal(ids(PA.initialModelEfforts(['off', 'minimal', 'high'])), 'high=high');
  const offRow = PA.withModelReasoning(plain, false, LEVELS);
  assert.equal(PA.modelReasoningOn(offRow), false);
  const onRow = PA.withModelReasoning(plain, true, LEVELS);
  assert.equal(PA.modelReasoningOn(onRow), true);
  assert.equal(ids(onRow.efforts), 'low=low,medium=medium,high=high');
  // 重新打开已有的声明不重置自定义取值
  const custom = PA.withModelReasoning({ id: 'x', name: '', contextWindow: 0, maxTokens: 0, efforts: [{ level: 'high', wire: 'ultra', isNull: false }] }, true, LEVELS);
  assert.equal(ids(custom.efforts), 'high=ultra');
  // 修复损坏值：打开给出默认档位
  const fixed = PA.withModelReasoning({ ...rows[2] }, true, LEVELS);
  assert.equal(fixed.effortsBroken, false);
  assert.equal(ids(fixed.efforts), 'low=low,medium=medium,high=high');
  // 新增档位：从当前最高档之后找
  const added = PA.addModelEffort({ id: 'x', name: '', contextWindow: 0, maxTokens: 0, efforts: PA.initialModelEfforts(LEVELS) }, LEVELS);
  assert.equal(ids(added.efforts), 'low=low,medium=medium,high=high,xhigh=xhigh');
  const addedOff = PA.addModelEffort({ id: 'x', name: '', contextWindow: 0, maxTokens: 0, efforts: [{ level: 'off', wire: '', isNull: true }] }, LEVELS);
  assert.equal(ids(addedOff.efforts), 'off=null,minimal=minimal', '最高档 -1，取第一个未用档位');
  eq([...PA.unusedEffortLevels(onRow, LEVELS)], ['off', 'minimal', 'xhigh', 'max']);
  // 删档
  const removed = PA.removeModelEffortAt(onRow, 1);
  assert.equal(ids(removed.efforts), 'low=low,high=high');
  assert.equal(ids(PA.removeModelEffortAt(onRow, 9).efforts), 'low=low,medium=medium,high=high');
  // 改档：自定义取值在思考档之间保留；跨到/离开 off 重置；levelsOnly 时不保留
  assert.equal(ids(PA.changeModelEffortLevel(custom, 0, 'low', false).efforts), 'low=ultra');
  assert.equal(ids(PA.changeModelEffortLevel(custom, 0, 'off', false).efforts), 'off=null');
  assert.equal(ids(PA.changeModelEffortLevel(custom, 0, 'low', true).efforts), 'low=low');
  assert.equal(ids(PA.changeModelEffortLevel(onRow, 0, 'high', false).efforts), 'high=high,medium=medium,high=high');
  // 改取值：空文本回默认；off 留空是 null
  assert.equal(ids(PA.editModelEffortWire(onRow, 0, ' LOW_CUSTOM ').efforts), 'low=LOW_CUSTOM,medium=medium,high=high');
  assert.equal(ids(PA.editModelEffortWire(onRow, 0, '   ').efforts), 'low=low,medium=medium,high=high');
  const offEntry = { id: 'x', name: '', contextWindow: 0, maxTokens: 0, efforts: [{ level: 'off', wire: '', isNull: true }, { level: 'low', wire: 'l', isNull: false }] };
  assert.equal(ids(PA.editModelEffortWire(offEntry, 0, 'none').efforts), 'off=none,low=l');
  assert.equal(ids(PA.editModelEffortWire(offEntry, 0, '').efforts), 'off=null,low=l');

  // 校验：按 pi-ai 拒绝条件
  const okRows = [{ id: 'ok', name: '', contextWindow: 0, maxTokens: 0, efforts: [{ level: 'off', wire: '', isNull: true }, { level: 'high', wire: 'ultra', isNull: false }] }];
  assert.equal(PA.validateReasoningEfforts(okRows, LEVELS, false), undefined);
  assert.equal(PA.validateReasoningEfforts([plain], LEVELS, false), undefined, '未声明不报错');
  const fail = (row, levels = LEVELS, only = false) => {
    const result = PA.validateReasoningEfforts([{ id: 'm', name: '', contextWindow: 0, maxTokens: 0, ...row }], levels, only);
    assert.ok(result !== undefined, '应当校验失败');
    return result;
  };
  assert.equal(fail({ effortsBroken: true }).code, 'broken');
  assert.equal(fail({ efforts: [] }).code, 'empty');
  assert.equal(fail({ efforts: [{ level: 'off', wire: '', isNull: true }] }).code, 'needs-level');
  assert.equal(fail({ efforts: [{ level: 'low', wire: '', isNull: true }, { level: 'high', wire: 'high', isNull: false }] }).code, 'value-required');
  assert.equal(fail({ efforts: [{ level: 'low', wire: '', isNull: false }, { level: 'high', wire: 'high', isNull: false }] }).code, 'value-required');
  assert.equal(fail({ efforts: [{ level: 'ultra', wire: 'x', isNull: false }] }).code, 'level');
  assert.equal(fail({ efforts: [{ level: 'high', wire: 'ultra', isNull: false }] }, ['low', 'medium', 'high', 'xhigh'], true).code, 'levels-only');
  assert.equal(PA.validateReasoningEfforts([{ id: 'm', name: '', contextWindow: 0, maxTokens: 0, efforts: [{ level: 'low', wire: 'low', isNull: false }] }], ['low', 'high'], true), undefined);
  assert.ok(fail({ efforts: [] }).message.includes('「m」'));

  // 协议限制：Gemini 固定档位，其余协议原样
  eq(PA.protocolReasoningLevels('openai-completions', LEVELS), { levels: LEVELS, levelsOnly: false });
  const gemini = PA.protocolReasoningLevels('google-generative-ai', LEVELS);
  eq([...gemini.levels], ['minimal', 'low', 'medium', 'high', 'xhigh']);
  assert.equal(gemini.levelsOnly, true);

  // schema 档位读取：root → providers(inner) → models(inner) → reasoningEfforts union → dict 分支 sKey.list
  const REFS = {
    '1': { type: 'object', dict: { providers: 2 } },
    '2': { type: 'dict', inner: 3 },
    '3': { type: 'object', dict: { models: 4 } },
    '4': { type: 'array', inner: 5 },
    '5': { type: 'object', dict: { reasoningEfforts: 6 } },
    '6': { type: 'union', list: [
      { type: 'const', value: false },
      { type: 'dict', sKey: { list: [{ type: 'const', value: 'off' }, { type: 'const', value: 'low' }, { type: 'const', value: 'high' }] } }
    ] }
  };
  assert.equal(PA.piAiReasoningLevelChoices(REFS, 1).join(','), 'off,low,high');
  assert.equal(PA.piAiReasoningLevelChoices(REFS, 99).length, 0);
  assert.equal(PA.piAiReasoningLevelChoices(undefined, 1).length, 0);
  const broken = JSON.parse(JSON.stringify(REFS));
  broken['6'].list = [{ type: 'const', value: false }];
  assert.equal(PA.piAiReasoningLevelChoices(broken, 1).length, 0);

  // 清单级操作返回新数组
  const list = PA.cloneModelRows([plain]);
  const two = PA.addEmptyModelRow(list);
  assert.equal(two.length, 2);
  assert.equal(list.length, 1);
  assert.equal(PA.removeModelRowAt(two, 0).length, 1);
  const replaced = PA.replaceModelRowAt(two, 1, { id: 'z', name: 'Z', contextWindow: 0, maxTokens: 0 });
  assert.equal(replaced[1].id, 'z');
  assert.equal(two[1].id, '');
  // 差异比较看规范化载荷（含 input 与推理强度）
  assert.equal(PA.modelsDiffer([plain], [plain]), false);
  assert.equal(PA.modelsDiffer([plain], [{ ...plain, input: ['text', 'image'] }]), true);
  assert.equal(PA.modelsDiffer([plain], [{ ...plain, efforts: [{ level: 'low', wire: 'low', isNull: false }] }]), true);
}

function verifyShell(text) {
  const need = [
    "modelsChanged: boolean = modelsDiffer(before.models, this.addModelModels)",
    'validateReasoningEfforts(this.addModelModels, levels.levels, levels.levelsOnly)',
    'modelsPayload(this.addModelModels) as Object',
    'this.addModelModels = replaceModelRowAt(this.addModelModels, index, row)',
    'this.addModelModels = addEmptyModelRow(this.addModelModels)',
    'this.addModelModels = removeModelRowAt(this.addModelModels, index)',
    'withModelInput(this.addModelModels[index], modality, on, [])',
    'withModelInputInherited(this.addModelModels[index])',
    'withModelReasoning(row, !modelReasoningOn(row), this.addModelLevelChoices())',
    'addModelEffort(this.addModelModels[index], this.addModelLevelChoices())',
    'removeModelEffortAt(this.addModelModels[index], entryIndex)',
    'changeModelEffortLevel(this.addModelModels[index], entryIndex, level,',
    'editModelEffortWire(this.addModelModels[index], entryIndex, text)',
    'protocolReasoningLevels(this.addModelApi, this.snap.piAiReasoningLevels)',
    'this.ModelRowsEditorCard()',
    'this.ModelRowEditor(row, index)',
    'this.ModelEffortEditor(index, entry, e)',
    "Text('添加模型')",
    'this.addModelModels = view.models.length > 0 ? cloneModelRows(view.models) : addEmptyModelRow([]);'
  ];
  for (const item of need) {
    assert.ok(text.includes(item), '缺少接线：' + item);
  }
  const hubNeed = [
    'piAiReasoningLevels: string[];',
    'piAiReasoningLevels: this.piAiReasoningLevelList,',
    'private piAiReasoningLevelList: string[] = [];',
    'piAiReasoningLevelChoices(fieldOf(schema, \'refs\'), getNumber(schema, \'uid\') ?? 0)'
  ];
  for (const item of hubNeed) {
    assert.ok(hub.includes(item), 'SessionHub 缺少：' + item);
  }
}

verify(source);
verifyShell(shell);
if (process.argv.includes('--self-test')) {
  const mutations = [
    ["if (MODEL_KNOWN_FIELDS.indexOf(key) < 0) {\n      out[key] = source[key];\n    }", ''],
    ['item[extraKeys[k]] = extra[extraKeys[k]];', ''],
    ["if (row.effortsBroken === true) {\n      item['reasoningEfforts'] = null;\n    } else if", "if"],
    ['const selected: boolean = item === modality ? on : current.indexOf(item) >= 0;', 'const selected: boolean = current.indexOf(item) >= 0;'],
    ["return { level: level, wire: level === 'off' ? '' : level, isNull: level === 'off' };", "return { level: level, wire: level, isNull: false };"],
    ['const carried: boolean = !levelsOnly && !from.isNull', 'const carried: boolean = !from.isNull'],
    ["return { index: i, code: 'needs-level', level: '', message: `模型「${row.id.trim()}」只声明了 off：至少再声明一个思考档位，或关闭推理声明。` };", ''],
    ["if (protocol !== 'google-generative-ai') {\n    return { levels: levels.slice(), levelsOnly: false };\n  }", ''],
    ["typeof value === 'string' && value.length > 0 && out.indexOf(value) < 0) {\n        out.push(value);", "typeof value === 'string' && value.length > 0 && out.indexOf(value) < 0) {\n        void value;"],
    ['if (i > highest && used.indexOf(levels[i]) < 0) {', 'if (used.indexOf(levels[i]) < 0) {'],
    ['else if (typeof raw === \'string\') {\n      out.push({ level: level, wire: raw, isNull: false });', "else if (typeof raw === 'string') {\n      out.push({ level: level, wire: '', isNull: false });"]
  ];
  for (const [before, after] of mutations) {
    const mutated = source.replaceAll('\r\n', '\n').replace(before, after);
    assert.notEqual(mutated, source.replaceAll('\r\n', '\n'), '变异失效 ' + before);
    assert.throws(() => verify(mutated), assert.AssertionError, '未检出回归 ' + before);
  }
  console.log('PASS 模型清单声明自检，全部 ' + mutations.length + ' 项变异均已检出');
} else {
  console.log('PASS 模型清单投影/载荷/输入类型/推理强度/校验/schema 档位与原生接线');
}
