#!/usr/bin/env node
/** 离线运行模型投影与选择逻辑，覆盖目录默认值、会话覆盖和切换期间的乱序响应。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import { activitySource, compileActivity } from './lib/mobile-session-activity.mjs';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const hub = read('appstate/src/main/ets/store/SessionHub.ets');
const wire = read('appstate/src/main/ets/model/Wire.ets');
const settings = read('appstate/src/main/ets/model/Settings.ets');
const aliases = read('dshcompat/src/main/ets/Aliases.ets');
const registry = read('dshcompat/src/main/ets/Endpoints.ets');
const json = read('connection/src/main/ets/protocol/JsonValue.ets');
const route = (model, reasoningEffort) => ({
  provider: 'fixture', model, ...(reasoningEffort ? { reasoningEffort } : {})
});
const catalogue = route('DevEco Code');
const existing = route('earlier', 'low');
const next = route('active', 'high');
const ok = selected => ({ ok: true, value: { selected } });
const copy = obj => JSON.parse(JSON.stringify(obj));

function verifyProjection(source) {
  const { SessionActivity } = compileActivity(source);
  const activity = new SessionActivity();
  const emit = (seq, val) => activity.update({ seq, changes: [{ key: 'modelSelection', val }] });
  const snapshot = (asOfSeq, selection) => activity.snapshot({ asOfSeq, values: { modelSelection: selection } });
  assert.equal(activity.sessionSelection, undefined);
  snapshot(3, { next: null, lastUsed: null });
  assert.equal(activity.sessionSelection, undefined);
  assert.ok(emit(5, { lastUsed: existing, next }));
  assert.deepEqual(copy(activity.sessionSelection), { provider: 'fixture', modelId: 'active', effort: 'high' });
  snapshot(4, { next: existing });
  assert.equal(emit(5, { next: null }), false);
  for (const malformed of [{}, { lastUsed: existing }, { next: {} }, { next: { model: 'unknown' } },
    { next: { ...existing, reasoningEffort: false } }]) {
    assert.equal(emit(10, malformed), false);
  }
  assert.equal(emit(Infinity, { next: null }), false);
  assert.equal(activity.sessionSelection.modelId, 'active');
  assert.ok(emit(6, { next: catalogue }));
  assert.equal(activity.sessionSelection.effort, '', '省略强度时不能沿用上个模型的强度');
  snapshot(7, { next: null, lastUsed: null });
  assert.equal(activity.sessionSelection, undefined, '仅 next=null 撤销覆盖');
  assert.equal(emit(6, { next: existing }), false);
  assert.equal(activity.sessionSelection, undefined);
  assert.ok(emit(8, { next: existing }));
  assert.equal(new SessionActivity().sessionSelection, undefined);
}

function method(source, name, member = false) {
  const prefix = member ? '^  (?:private )?(?:async )?' : 'function ';
  const match = source.match(new RegExp(prefix + name + '\\([\\s\\S]*?^' + (member ? '  ' : '') + '\\}', 'm'));
  assert.ok(match, '未找到 ' + name);
  return match[0];
}
function compileHub(service) {
  const fields = method(service, 'snapshot', true).match(
    /^      (?:defaultSelection|sessionSelection|sessionModelSelectable|sessionModelUsesDefault):[^\n]+/gm);
  assert.equal(fields?.length, 4);
  const source = [
    ...aliases.match(/^export const (?:SESSION_SELECT_MODEL|SUBAGENT_SELECT_MODEL|MODEL_CATALOG|LEGACY_MODEL_CATALOG)_ENDPOINT:.*$/gm),
    json, method(activitySource, 'sessionModelSelection'), method(settings, 'projectDefaultSelection'),
    method(wire, 'sessionSelectModelPayload'), method(wire, 'sessionSelectModelEndpoint'),
    method(service, 'notice'), method(service, 'noticeWith'),
    'new class { snapshot() { return {', ...fields, '}; }',
    method(service, 'selectSessionModel', true), method(service, 'loadHostFacts', true), '}'
  ].join('\n').replaceAll('export ', '');
  return runInNewContext(stripTypeScriptTypes(source), {
    argsFor: (key, payload) => {
      const row = registry.split('  },').find(entry => entry.includes('#' + key + "'"));
      if (key === 'models/catalog') {
        assert.match(row, /shape: ArgsShape.NONE/);
        return {};
      }
      assert.match(row, /shape: ArgsShape.REQUEST/);
      return { request: payload };
    },
    projectModelCatalog: value => value.groups, friendlyFailure: code => code
  });
}

async function verifyHub(source) {
  const { SessionActivity } = compileActivity();
  const calls = [], replies = [];
  const api = Object.assign(compileHub(source), {
    activity: new SessionActivity(), unaryReady: true, hostRevision: 1, followEpoch: 2,
    selectedSessionId: 'one', selectedSubagentParentId: '', selectedSubagentMode: '',
    record() {}, notify() {}, async refreshSessions() {},
    conn: { async call(name, args) {
      calls.push([name, copy(args)]);
      assert.ok(replies.length, '意外的模型写入或目录请求');
      return replies.shift();
    } }
  });
  const catalogReply = value => ({ ok: true, value: { default: value, groups: [] } });
  const deferred = Promise.withResolvers();
  replies.push(deferred.promise, catalogReply(catalogue));
  const old = api.loadHostFacts(true);
  assert.equal(api.modelCatalogState,'loading');
  await api.loadHostFacts(true);
  deferred.resolve(catalogReply(existing));
  await old;
  assert.equal(api.modelCatalogState,'ready');
  replies.push({ok:false,error:{code:'offline'}});
  await api.loadHostFacts(true);
  assert.equal(api.modelCatalogState,'failed');
  const defaultSelection = api.snapshot().defaultSelection;
  assert.equal(defaultSelection.modelId, 'DevEco Code', '旧目录回包不能覆盖更新的默认选择');
  assert.equal(api.snapshot().sessionSelection, undefined);
  assert.equal(api.snapshot().sessionModelUsesDefault, true);
  api.activity.snapshot({ asOfSeq: 4, values: { modelSelection: { next: existing } } });
  const ack = Promise.withResolvers();
  replies.push(ack.promise);
  const pending = api.selectSessionModel('fixture', 'active', 'high');
  assert.deepEqual(calls.at(-1), ['session/selectModel', { request: { sessionId: 'one', ...next } }]);
  api.activity.update({ seq: 8, changes: [{ key: 'modelSelection', val: { next: route('newer') } }] });
  ack.resolve(ok(next));
  assert.equal((await pending).code, 'model.selected');
  assert.equal(api.snapshot().sessionSelection.modelId, 'newer', '回执不能覆盖较新投影');
  assert.equal(api.snapshot().defaultSelection, defaultSelection, '会话选择成功不能当作默认模型持久化成功');
  for (const reply of [ok(undefined), ok(route('other', 'low')), ok(route('earlier', 'high')),
    { ok: false, error: { code: 'denied' } }]) {
    replies.push(reply);
    assert.equal((await api.selectSessionModel('fixture', 'earlier', 'low')).code, 'model.select.failed');
    assert.equal(api.snapshot().sessionSelection.modelId, 'newer');
  }

  const late = Promise.withResolvers();
  replies.push(late.promise, ok(catalogue));
  const first = api.selectSessionModel('fixture', 'active', 'high');
  assert.equal((await api.selectSessionModel('fixture', 'DevEco Code', '')).code, 'model.selected');
  late.resolve(ok(next));
  assert.notEqual((await first).code, 'model.selected', '早先请求晚到不能覆盖最后选择');
  for (const key of ['activity', 'hostRevision', 'followEpoch', 'selectedSessionId']) {
    const request = Promise.withResolvers();
    replies.push(request.promise);
    const result = api.selectSessionModel('fixture', 'active', 'high');
    api[key] = key === 'activity' ? new SessionActivity() : key === 'selectedSessionId' ? 'two' : api[key] + 1;
    request.resolve(ok(next));
    assert.notEqual((await result).code, 'model.selected', '未拦截切换后的迟到选择 ' + key);
  }
  const switched = Promise.withResolvers();
  replies.push(switched.promise);
  const reading = api.loadHostFacts(true);
  api.hostRevision++;
  api.defaultSelection = undefined;
  switched.resolve(catalogReply(existing));
  await reading;
  assert.equal(api.snapshot().defaultSelection, undefined, '切换主机后不采用原主机的目录');
  api.selectedSubagentParentId = 'parent';
  api.selectedSubagentMode = 'one-shot';
  assert.equal(api.snapshot().sessionModelUsesDefault, false);
  assert.equal(api.snapshot().sessionModelSelectable, false);
  const before = calls.length;
  assert.notEqual((await api.selectSessionModel('fixture', 'active', 'high')).code, 'model.selected');
  assert.equal(calls.length, before);
  api.selectedSubagentMode = 'continuable';
  assert.equal(api.snapshot().sessionModelSelectable, true);
  replies.push(ok(catalogue));
  assert.equal((await api.selectSessionModel('fixture', 'DevEco Code', '')).code, 'model.selected');
  assert.deepEqual(calls.at(-1), ['subagents/selectModelByUser', { request: { childSessionId: 'two', ...catalogue } }]);
}

verifyProjection(activitySource);
await verifyHub(hub);
if (process.argv.includes('--self-test')) {
  for (const [from, to] of [
    ["getField(value, 'next')", "getField(value, 'lastUsed')"],
    ['this.sessionSelection = selection;', 'if (selection) this.sessionSelection = selection;'],
    ['seq <= (this.revisions.get(key) ?? -1)', 'false'],
    ['Number.isSafeInteger(seq)) {', 'true) {']
  ]) {
    const mutant = activitySource.replaceAll(from, to);
    assert.notEqual(mutant, activitySource);
    assert.throws(() => verifyProjection(mutant), assert.AssertionError, from);
  }
  for (const [from, to] of [
    ['this.catalogRequest === catalogArgs && result.ok', 'result.ok'],
    ['request !== owner.modelWriteId', 'false'],
    ["child && this.selectedSubagentMode !== 'continuable'", 'false'],
    ['this.record(\'session/selectModel ok \'', "this.defaultSelection = selected; this.record('session/selectModel ok '"],
    ['selected.modelId !== model', 'false']
  ]) {
    const mutant = hub.replace(from, to);
    assert.notEqual(mutant, hub);
    await assert.rejects(verifyHub(mutant), assert.AssertionError, from);
  }
}
console.log('PASS 会话模型与默认模型来源隔离、空值回退、投影时序、异步切换与子智能体路由');
