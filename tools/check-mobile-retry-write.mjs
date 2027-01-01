#!/usr/bin/env node
/** 离线回放 SessionHub 重试策略写入：不联网、不构建、不读真实设置或设备数据。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const HUB = new URL('../appstate/src/main/ets/store/SessionHub.ets', import.meta.url);
const target = () => ({
  ns: 'llm-pi-ai', path: ['providers', 'relay', 'retryPolicy'], label: 'Relay',
  revision: 11, writable: true, applies: 'live',
  base: { mode: 'normal', maxRetries: 5 }, user: { mode: 'normal' },
  current: { mode: 'normal', maxRetries: 5 }
});
const copy = value => {
  if (Array.isArray(value)) {
    const out = [];
    for (let i = 0; i < value.length; i++) out.push(copy(value[i]));
    return out;
  }
  if (value !== null && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value)) out[key] = copy(value[key]);
    return out;
  }
  return value;
};

function extract(source, pattern, name) {
  const match = source.match(pattern);
  assert.ok(match, 'missing source ' + name);
  return match[0];
}
const method = (source, name) => extract(source,
  new RegExp('^  (?:private )?(?:async )?' + name + '\\([\\s\\S]*?^  \\}', 'm'), name);

function compile(source) {
  const helper = ['retryPolicyPayload', 'sameRetryPolicy', 'findRetryTarget']
    .map(name => extract(source, new RegExp('^function ' + name + '\\([\\s\\S]*?^\\}', 'm'), name))
    .join('\n');
  const methods = ['retryTargets', 'writeRetryPolicy', 'namespaceState', 'conflictActualRevision']
    .map(name => method(source, name)).join('\n');
  assert.doesNotMatch(helper + methods, /\sas\s|:\s*(?:any|unknown)\b|<\s*(?:any|unknown)\s*>|Record\s*<\s*(?:any|unknown)/,
    '重试策略逻辑保持 ArkTS 严格子集：无 as/any/unknown');
  const code = stripTypeScriptTypes([helper, 'class Hub {', methods, '}', 'Hub'].join('\n'));
  return runInNewContext(code, {
    SettingsWriteOutcome: { OK: 'ok', CONFLICT: 'conflict', REJECTED: 'rejected', FAILED: 'failed' },
    SETTINGS_MUTATE_ENDPOINT: 'settings/mutate',
    SETTINGS_CONFLICT: 'SETTINGS_CONFLICT',
    SETTINGS_REJECTED: 'SETTINGS_REJECTED',
    friendlyFailure: (code, message) => message ? code + ' ' + message : code,
    getNumber: (record, key) => record === undefined ? undefined : record[key],
    validRetryPolicy: (policy, base) => validHook(policy, base)
  });
}

let validHook = () => true;
function fixture(Hub, setup) {
  const state = new Hub();
  const calls = [];
  const pending = [];
  state.retryTargetList = [target()];
  state.namespaceStates = [{ ns: 'llm-pi-ai', revision: 11, writable: true, applies: 'live' }];
  state.unaryReady = true;
  state.hostRevision = 4;
  state.records = [];
  state.notifications = 0;
  state.refreshCalls = 0;
  state.settingsAppliedCount = 0;
  state.record = line => state.records.push(line);
  state.notify = () => { state.notifications++; };
  state.refreshSettings = async () => { state.refreshCalls++; };
  state.conn = {
    call(name, args) {
      calls.push({ name, args: copy(args) });
      const deferred = pending.shift();
      if (deferred === undefined) throw new Error('unexpected RPC ' + name + ' ' + JSON.stringify(args));
      return deferred.promise;
    }
  };
  if (setup) setup(state, calls, pending);
  return { state, calls, pending };
}
const deferred = () => {
  const box = Promise.withResolvers();
  box.promise.catch(() => {});
  return box;
};
const success = { ok: true, value: { ok: true } };

function verifySource(source) {
  assert.ok(source.includes("import { projectRetryTargets, validRetryPolicy } from '../model/ModelRetry';"),
    '统一契约必须从 ../model/ModelRetry 导入');
  assert.ok(source.includes("import type { RetryBackoff, RetryPolicy, RetryTarget } from '../model/ModelRetry';"));
  assert.match(source, /private retryTargetList: RetryTarget\[\] = \[\];/);
  const apply = method(source, 'applySettingsDescribe');
  assert.ok(apply.includes('this.namespaceStates = states;\n    // 重试策略目标随同一次 describe 更新，只保留当前主机的投影。\n    this.retryTargetList = projectRetryTargets(value);'),
    'applySettingsDescribe 必须刷新专用投影');
  assert.ok(apply.indexOf('this.retryTargetList = projectRetryTargets(value);') > apply.indexOf('this.namespaceStates = states;'));
  const bind = method(source, 'bindMobileHost');
  assert.ok(bind.includes('this.namespaceStates = [];\n    this.retryTargetList = [];'),
    '宿主切换必须清空重试策略投影');
  const writer = method(source, 'writeRetryPolicy');
  assert.equal((writer.match(/SETTINGS_MUTATE_ENDPOINT/g) || []).length, 1, '每次写入只发一个原子 mutate');
  assert.ok(!writer.includes('writeSettingPath(') && !writer.includes('unsetSettingPath('),
    '不得用分步写路径或整提供方写入绕过单次原子 mutate');
  assert.ok(writer.includes("target.path[target.path.length - 1] === 'retryPolicy'"),
    '只允许写 retryPolicy 子树');
  assert.ok(apply.includes('this.settingsAppliedCount++;'), 'describe 应用时必须推进回读计数');
  assert.ok(writer.includes('if (this.settingsAppliedCount <= appliedBefore) {'),
    '写成功后必须先确认回读确实刷新，不能静默接受旧回包');
  assert.ok(writer.includes('findRetryTarget(this.retryTargetList, actual.ns, actual.path)'),
    '写成功后必须从最新投影中查找实际目标');
  assert.ok(writer.includes('sameRetryPolicy(actual.user, policy)') &&
    writer.includes('sameRetryPolicy(refreshed.user, policy)'),
    '必须按字段比较用户层策略而非 JSON 字符串');
  assert.ok(writer.includes('refreshed.revision !== refreshedState.revision'),
    '必须核对回读目标版本与命名空间版本一致');
  assert.ok(method(source, 'retryTargets').includes('this.retryTargetList.slice()'), 'retryTargets 必须返回副本');
  return compile(source);
}

async function verifyBehavior(Hub) {
  validHook = () => true;
  // 基础校验：未连接 / 非法目标 / 伪造路径 / 非法字段 / 只读 / 不存在命名空间，都不能发 RPC。
  for (const scenario of [
    state => { state.unaryReady = false; },
    state => { state.retryTargetList = []; },
    state => { state.namespaceStates = []; },
    state => { state.retryTargetList[0].writable = false; },
    state => { state.namespaceStates[0].writable = false; },
    state => { state.namespaceStates[0].revision = 12; }
  ]) {
    const { state, calls } = fixture(Hub, scenario);
    const result = await state.writeRetryPolicy(target(), { mode: 'normal' });
    assert.notEqual(result.outcome, 'ok');
    assert.equal(calls.length, 0, '校验失败不得发 RPC');
  }
  for (const bad of [
    { ...target(), ns: '' },
    { ...target(), path: [] },
    { ...target(), path: ['retryPolicy', ''] },
    { ...target(), path: ['providers', 'relay'] },
    { ...target(), ns: 'llm-deepseek' },
    { ...target(), path: ['providers', 'other', 'retryPolicy'] }
  ]) {
    const { state, calls } = fixture(Hub);
    const result = await state.writeRetryPolicy(bad, { mode: 'normal' });
    assert.notEqual(result.outcome, 'ok');
    assert.equal(calls.length, 0);
    if (bad.path[bad.path.length - 1] !== 'retryPolicy' && bad.ns === 'llm-pi-ai' && bad.path.length > 0) {
      assert.match(result.message, /retryPolicy/, '必须先校验路径指向 retryPolicy');
    }
  }
  {
    const { state, calls } = fixture(Hub);
    validHook = () => false;
    let seenPolicy, seenBase;
    validHook = (policy, base) => { seenPolicy = policy; seenBase = base; return false; };
    const policy = { mode: 'always' };
    const result = await state.writeRetryPolicy(target(), policy);
    assert.equal(result.outcome, 'rejected');
    assert.equal(seenPolicy, policy, '合法字段校验必须使用传入策略');
    assert.deepEqual(seenBase, target().base, '必须以目标继承基线作为校验依据');
    assert.equal(calls.length, 0);
    validHook = () => true;
  }
  {
    const { state, calls } = fixture(Hub, (state, calls, pending) => {
      state.namespaceStates[0].revision = 10;
    });
    const result = await state.writeRetryPolicy(target(), { mode: 'always' });
    assert.equal(result.outcome, 'conflict');
    assert.equal(result.actualRevision, 11);
    assert.equal(calls.length, 0, '目标版本过期不得发 RPC');
  }
  {
    const { state, calls } = fixture(Hub);
    const stale = { ...target(), revision: 10 };
    const result = await state.writeRetryPolicy(stale, { mode: 'always' });
    assert.equal(result.outcome, 'conflict');
    assert.equal(result.actualRevision, 11);
    assert.equal(calls.length, 0, '界面旧 revision 必须被拒绝');
  }
  {
    const { state, calls } = fixture(Hub);
    const staleWritable = { ...target(), writable: false };
    const result = await state.writeRetryPolicy(staleWritable, { mode: 'always' });
    assert.equal(result.outcome, 'conflict');
    assert.equal(calls.length, 0);
  }

  // 写入：只改 retryPolicy 子树，字段串为单次原子 mutate。
  {
    const pending = deferred();
    const { state, calls } = fixture(Hub, (state, calls, queue) => {
      queue.push(pending);
      state.refreshSettings = async () => {
        state.refreshCalls++;
        state.settingsAppliedCount++;
        state.namespaceStates[0].revision = 12;
        const refreshed = state.retryTargetList[0];
        refreshed.revision = 12;
        refreshed.user = {
          mode: 'normal', maxRetries: 9, retryableCodes: ['RATE_LIMIT', 'TIMEOUT'],
          backoff: { initialDelayMs: 250, maxDelayMs: 4000, jitterRatio: 0.2 }
        };
        refreshed.current = {
          mode: 'normal', maxRetries: 9, retryableCodes: ['RATE_LIMIT', 'TIMEOUT'],
          backoff: { initialDelayMs: 250, maxDelayMs: 4000, jitterRatio: 0.2 }
        };
      };
    });
    const policy = {
      mode: 'normal', maxRetries: 9, retryableCodes: ['RATE_LIMIT', 'TIMEOUT'],
      backoff: { initialDelayMs: 250, maxDelayMs: 4000, jitterRatio: 0.2 }
    };
    const task = state.writeRetryPolicy(target(), policy);
    assert.equal(calls.length, 1, '写入前不得先发别的请求');
    assert.deepEqual(calls[0], {
      name: 'settings/mutate',
      args: {
        ns: 'llm-pi-ai',
        ops: [{ op: 'set', path: ['providers', 'relay', 'retryPolicy'], value: {
          mode: 'normal', maxRetries: 9, retryableCodes: ['RATE_LIMIT', 'TIMEOUT'],
          backoff: { initialDelayMs: 250, maxDelayMs: 4000, jitterRatio: 0.2 }
        } }],
        expectedRevision: 11
      }
    });
    pending.resolve(success);
    const result = await task;
    assert.equal(result.outcome, 'ok');
    assert.equal(result.actualRevision, 12, '成功 revision 取自刷新后的命名空间');
    assert.equal(state.refreshCalls, 1);
    assert.equal(state.notifications, 1);
    assert.equal(state.records.length, 1);
  }
  {
    const pending = deferred();
    const { state, calls } = fixture(Hub, (state, calls, queue) => {
      queue.push(pending);
      state.refreshSettings = async () => {
        state.refreshCalls++;
        state.settingsAppliedCount++;
        state.namespaceStates[0].revision = 12;
        const refreshed = state.retryTargetList[0];
        refreshed.revision = 12;
        refreshed.user = { mode: 'always', backoff: { initialDelayMs: 100 } };
        refreshed.current = { mode: 'always', maxRetries: 5, backoff: { initialDelayMs: 100 } };
      };
    });
    const task = state.writeRetryPolicy(target(), { mode: 'always', backoff: { initialDelayMs: 100 } });
    const value = calls[0].args.ops[0].value;
    assert.deepEqual(value, { mode: 'always', backoff: { initialDelayMs: 100 } });
    assert.ok(!('maxRetries' in value) && !('retryableCodes' in value), '未给出的字段必须保持继承');
    assert.ok(!('maxDelayMs' in value.backoff) && !('jitterRatio' in value.backoff));
    pending.resolve(success);
    assert.equal((await task).outcome, 'ok');
  }
  {
    const pending = deferred();
    const { state, calls } = fixture(Hub, (state, calls, queue) => {
      queue.push(pending);
      state.refreshSettings = async () => {
        state.refreshCalls++;
        state.settingsAppliedCount++;
        state.namespaceStates[0].revision = 12;
        const refreshed = state.retryTargetList[0];
        refreshed.revision = 12;
        delete refreshed.user;
        refreshed.current = copy(refreshed.base);
      };
    });
    const task = state.writeRetryPolicy(target(), undefined);
    assert.deepEqual(calls[0].args, {
      ns: 'llm-pi-ai',
      ops: [{ op: 'unset', path: ['providers', 'relay', 'retryPolicy'] }],
      expectedRevision: 11
    });
    assert.ok(!Object.hasOwn(calls[0].args.ops[0], 'value'), '恢复继承不能写成 set null');
    pending.resolve(success);
    const result = await task;
    assert.equal(result.outcome, 'ok');
    assert.match(result.message, /继承/);
  }

  // 冲突 / 拒绝 / 其它失败 / 跨宿主迟到结果。
  {
    const pending = deferred();
    const { state, calls } = fixture(Hub, (state, calls, queue) => { queue.push(pending); });
    const task = state.writeRetryPolicy(target(), { mode: 'always' });
    pending.resolve({ ok: false, error: { code: 'SETTINGS_CONFLICT', details: { actual: 15 } } });
    const result = await task;
    assert.equal(result.outcome, 'conflict');
    assert.equal(result.actualRevision, 15);
    assert.equal(state.refreshCalls, 1, '冲突后应重新读取');
    assert.equal(calls.length, 1);
  }
  {
    const pending = deferred();
    const { state } = fixture(Hub, (state, calls, queue) => { queue.push(pending); });
    const task = state.writeRetryPolicy(target(), { mode: 'always' });
    pending.resolve({ ok: false, error: { code: 'SETTINGS_REJECTED' } });
    const result = await task;
    assert.equal(result.outcome, 'rejected');
    assert.equal(result.actualRevision, 11);
    assert.equal(state.refreshCalls, 1);
  }
  {
    const pending = deferred();
    const { state } = fixture(Hub, (state, calls, queue) => { queue.push(pending); });
    const task = state.writeRetryPolicy(target(), { mode: 'always' });
    pending.resolve({ ok: false, error: { code: 'gateway/internal', message: 'boom' } });
    const result = await task;
    assert.equal(result.outcome, 'failed');
    assert.equal(result.actualRevision, 11);
    assert.match(result.message, /boom/);
    assert.equal(state.refreshCalls, 0);
  }
  {
    const pending = deferred();
    const { state } = fixture(Hub, (state, calls, queue) => { queue.push(pending); });
    const task = state.writeRetryPolicy(target(), { mode: 'always' });
    const beforeCalls = state.conn.call;
    assert.ok(beforeCalls);
    state.hostRevision++;
    state.retryTargetList = [];
    state.namespaceStates = [];
    pending.resolve(success);
    const result = await task;
    assert.equal(result.outcome, 'failed');
    assert.equal(state.refreshCalls, 0, '切宿主后不得刷新或采用旧回包');
    assert.equal(state.notifications, 0);
    assert.equal(state.records.length, 0);
  }
  {
    const pending = deferred();
    const { state } = fixture(Hub, (state, calls, queue) => {
      queue.push(pending);
      state.refreshSettings = async () => {
        state.refreshCalls++;
        state.hostRevision++;
        state.retryTargetList = [];
        state.namespaceStates = [];
      };
    });
    const task = state.writeRetryPolicy(target(), { mode: 'always' });
    pending.resolve(success);
    const result = await task;
    assert.equal(result.outcome, 'failed');
    assert.equal(state.refreshCalls, 1);
    assert.equal(state.notifications, 0, '刷新途中切宿主也不得发布旧结果');
    assert.equal(state.records.length, 0);
  }

  // 并发的同版本写入：各自只发一次，旧目标在成功刷新后被拒绝。
  {
    const first = deferred();
    const second = deferred();
    const { state, calls } = fixture(Hub, (state, calls, queue) => {
      queue.push(first, second);
      state.refreshSettings = async () => {
        state.refreshCalls++;
        state.settingsAppliedCount++;
        state.namespaceStates[0].revision = 12;
        const refreshed = state.retryTargetList[0];
        refreshed.revision = 12;
        refreshed.user = { mode: 'normal', maxRetries: 8 };
        refreshed.current = { mode: 'normal', maxRetries: 8 };
      };
    });
    const stale = target();
    const one = state.writeRetryPolicy(stale, { mode: 'normal', maxRetries: 8 });
    const two = state.writeRetryPolicy(stale, { mode: 'always' });
    assert.equal(calls.length, 2);
    assert.equal(calls[0].args.expectedRevision, 11);
    assert.equal(calls[1].args.expectedRevision, 11);
    first.resolve(success);
    second.resolve({ ok: false, error: { code: 'SETTINGS_CONFLICT', details: { actual: 12 } } });
    const [r1, r2] = await Promise.all([one, two]);
    assert.equal(r1.outcome, 'ok');
    assert.equal(r2.outcome, 'conflict');
    assert.equal(r2.actualRevision, 12);
    assert.equal(calls.length, 2, '失败不得自动重发写入');
    const before = calls.length;
    const rejected = await state.writeRetryPolicy(stale, { mode: 'always' });
    assert.equal(rejected.outcome, 'conflict');
    assert.equal(calls.length, before, '刷新后旧版本界面必须被本地拦截');
  }

  // 写成功后回读必须真实刷新、目标存在、字段与版本符合预期，否则不能返回 OK。
  {
    const pending = deferred();
    const { state } = fixture(Hub, (state, calls, queue) => {
      queue.push(pending);
      state.refreshSettings = async () => {
        state.refreshCalls++;
        state.settingsAppliedCount++;
        state.namespaceStates[0].revision = 12;
        const refreshed = state.retryTargetList[0];
        refreshed.revision = 12;
        refreshed.user = {
          backoff: { jitterRatio: 0.2, maxDelayMs: 4000, initialDelayMs: 250 },
          retryableCodes: ['RATE_LIMIT', 'TIMEOUT'], maxRetries: 9, mode: 'normal'
        };
        refreshed.current = copy(refreshed.user);
      };
    });
    const task = state.writeRetryPolicy(target(), {
      mode: 'normal', maxRetries: 9, retryableCodes: ['RATE_LIMIT', 'TIMEOUT'],
      backoff: { initialDelayMs: 250, maxDelayMs: 4000, jitterRatio: 0.2 }
    });
    pending.resolve(success);
    const result = await task;
    assert.equal(result.outcome, 'ok', '实际 Host 返回的 user 层字段相同但键顺序不同仍应成功');
    assert.equal(result.actualRevision, 12);
  }
  {
    const pending = deferred();
    const { state } = fixture(Hub, (state, calls, queue) => {
      queue.push(pending);
      state.refreshSettings = async () => { state.refreshCalls++; };
    });
    const task = state.writeRetryPolicy(target(), { mode: 'always' });
    pending.resolve(success);
    const result = await task;
    assert.equal(result.outcome, 'failed', '写成功后 refreshSettings 未刷新不得返回 OK');
    assert.equal(state.refreshCalls, 1);
    assert.equal(state.notifications, 0);
    assert.equal(state.records.length, 1);
    assert.match(state.records[0], /回读未刷新/);
  }
  {
    const pending = deferred();
    const { state } = fixture(Hub, (state, calls, queue) => {
      queue.push(pending);
      state.refreshSettings = async () => {
        state.refreshCalls++;
        state.namespaceStates[0].revision = 12;
        const refreshed = state.retryTargetList[0];
        refreshed.revision = 12;
        refreshed.user = { mode: 'always' };
      };
    });
    const task = state.writeRetryPolicy(target(), { mode: 'always' });
    pending.resolve(success);
    const result = await task;
    assert.equal(result.outcome, 'failed', '即使状态被改动，没有应用 describe 计数也属于旧回包');
    assert.equal(state.notifications, 0);
  }
  {
    const pending = deferred();
    const { state } = fixture(Hub, (state, calls, queue) => {
      queue.push(pending);
      state.refreshSettings = async () => {
        state.refreshCalls++;
        state.settingsAppliedCount++;
        state.namespaceStates[0].revision = 12;
        state.retryTargetList[0].revision = 12;
      };
    });
    const task = state.writeRetryPolicy(target(), { mode: 'always' });
    pending.resolve(success);
    const result = await task;
    assert.equal(result.outcome, 'conflict', '回读仍为旧值不得返回 OK');
    assert.equal(result.actualRevision, 12);
    assert.equal(state.notifications, 0);
    assert.equal(state.records.length, 1);
    assert.match(state.records[0], /回读不一致/);
  }
  {
    const pending = deferred();
    const { state } = fixture(Hub, (state, calls, queue) => {
      queue.push(pending);
      state.refreshSettings = async () => {
        state.refreshCalls++;
        state.settingsAppliedCount++;
        state.namespaceStates[0].revision = 12;
        state.retryTargetList = [];
      };
    });
    const task = state.writeRetryPolicy(target(), { mode: 'always' });
    pending.resolve(success);
    const result = await task;
    assert.equal(result.outcome, 'conflict', '回读找不到目标不得返回 OK');
    assert.equal(result.actualRevision, 12);
    assert.equal(state.notifications, 0);
    assert.match(result.message, /找不到/);
  }
  {
    const pending = deferred();
    const { state } = fixture(Hub, (state, calls, queue) => {
      queue.push(pending);
      state.refreshSettings = async () => {
        state.refreshCalls++;
        state.settingsAppliedCount++;
        state.namespaceStates = [];
        state.retryTargetList = [];
      };
    });
    const task = state.writeRetryPolicy(target(), { mode: 'always' });
    pending.resolve(success);
    const result = await task;
    assert.equal(result.outcome, 'failed', '回读缺少命名空间不得返回 OK');
    assert.equal(result.actualRevision, -1);
    assert.equal(state.notifications, 0);
  }
  {
    const pending = deferred();
    const { state } = fixture(Hub, (state, calls, queue) => {
      queue.push(pending);
      state.refreshSettings = async () => {
        state.refreshCalls++;
        state.settingsAppliedCount++;
        state.namespaceStates[0].revision = 12;
        const refreshed = state.retryTargetList[0];
        refreshed.revision = 13;
        refreshed.user = { mode: 'always' };
      };
    });
    const task = state.writeRetryPolicy(target(), { mode: 'always' });
    pending.resolve(success);
    const result = await task;
    assert.equal(result.outcome, 'failed', '目标版本与命名空间版本不一致不得返回 OK');
    assert.equal(result.actualRevision, 13);
    assert.equal(state.notifications, 0);
  }
  {
    const pending = deferred();
    const { state } = fixture(Hub, (state, calls, queue) => {
      queue.push(pending);
      state.refreshSettings = async () => {
        state.refreshCalls++;
        state.settingsAppliedCount++;
        state.namespaceStates[0].revision = 11;
        state.retryTargetList = [{ ...target(), revision: 11, user: { mode: 'always' } }];
      };
    });
    const task = state.writeRetryPolicy(target(), { mode: 'always' });
    pending.resolve(success);
    const result = await task;
    assert.equal(result.outcome, 'conflict', '策略已变化但版本未递增必须视为冲突');
    assert.equal(result.actualRevision, 11);
    assert.equal(state.notifications, 0);
  }
  {
    const pending = deferred();
    const { state } = fixture(Hub, (state, calls, queue) => {
      queue.push(pending);
      state.refreshSettings = async () => {
        state.refreshCalls++;
        state.settingsAppliedCount++;
        state.namespaceStates[0].revision = 12;
        const refreshed = state.retryTargetList[0];
        refreshed.revision = 12;
      };
    });
    const task = state.writeRetryPolicy(target(), undefined);
    pending.resolve(success);
    const result = await task;
    assert.equal(result.outcome, 'conflict', 'unset 后回读仍存在用户层不得返回 OK');
    assert.equal(result.actualRevision, 12);
    assert.equal(state.notifications, 0);
  }
  {
    const pending = deferred();
    const { state } = fixture(Hub, (state, calls, queue) => {
      queue.push(pending);
      state.refreshSettings = async () => {
        state.refreshCalls++;
        state.settingsAppliedCount++;
        state.namespaceStates[0].revision = 11;
        const next = { ...target(), revision: 11 };
        delete next.user;
        state.retryTargetList = [next];
      };
    });
    const task = state.writeRetryPolicy(target(), undefined);
    pending.resolve(success);
    const result = await task;
    assert.equal(result.outcome, 'conflict', 'unset 生效但版本未递增必须视为冲突');
    assert.equal(result.actualRevision, 11);
    assert.equal(state.notifications, 0);
  }

  {
    const pending = deferred();
    const { state } = fixture(Hub, (state, calls, queue) => {
      queue.push(pending);
      state.refreshSettings = async () => {
        state.refreshCalls++;
        state.settingsAppliedCount++;
        state.namespaceStates[0].revision = 12;
        const refreshed = state.retryTargetList[0];
        refreshed.revision = 12;
        refreshed.user = { mode: 'always', backoff: { initialDelayMs: 200, maxDelayMs: 500 } };
      };
    });
    const task = state.writeRetryPolicy(target(), {
      mode: 'always', backoff: { initialDelayMs: 100, maxDelayMs: 500 }
    });
    pending.resolve(success);
    const result = await task;
    assert.equal(result.outcome, 'conflict', '回读 user 层嵌套字段不一致不得返回 OK');
    assert.equal(result.actualRevision, 12);
    assert.equal(state.notifications, 0);
  }

  // 返回数组副本：调用方增删列表不能污染中枢投影。
  {
    const { state } = fixture(Hub);
    const copyTargets = state.retryTargets();
    assert.equal(copyTargets.length, 1);
    copyTargets.push(target());
    copyTargets.pop();
    copyTargets.pop();
    assert.equal(state.retryTargets().length, 1);
    assert.equal(state.retryTargets()[0].revision, 11);
  }
}

async function verify(source) {
  const Hub = verifySource(source);
  await verifyBehavior(Hub);
}

const source = readFileSync(HUB, 'utf8').replaceAll('\r\n', '\n');
await verify(source);
console.log('PASS mobile retry write: projection, host switch, revision checks, atomic retryPolicy mutate, readback verification');

if (process.argv.includes('--self-test')) {
  const mutations = [
    ["import { projectRetryTargets, validRetryPolicy } from '../model/ModelRetry';",
      "import { projectRetryTargets, validRetryPolicy } from '../model/ModelRetryX';"],
    ['this.retryTargetList = projectRetryTargets(value);', 'this.retryTargetList = [];'],
    ['this.namespaceStates = [];\n    this.retryTargetList = [];\n    if (this.outboxList.length > 0) {',
      'this.namespaceStates = [];\n    if (this.outboxList.length > 0) {'],
    ['  retryTargets(): RetryTarget[] {\n    return this.retryTargetList.slice();\n  }',
      '  retryTargets(): RetryTarget[] {\n    return this.retryTargetList;\n  }'],
    ['if (!this.unaryReady) {\n      return {\n        outcome: SettingsWriteOutcome.FAILED, actualRevision: -1,\n        message: \'尚未连接 Host，重试策略没有生效。请先完成连接后重试。\'',
      'if (false) {\n      return {\n        outcome: SettingsWriteOutcome.FAILED, actualRevision: -1,\n        message: \'尚未连接 Host，重试策略没有生效。请先完成连接后重试。\''],
    ["let pathValid: boolean = target.path[target.path.length - 1] === 'retryPolicy';", 'let pathValid: boolean = true;'],
    ['if (policy !== undefined && !validRetryPolicy(policy, actual.base)) {', 'if (false) {'],
    ['if (!actual.writable || !state.writable) {', 'if (false) {'],
    ['if (target.revision !== actual.revision || state.revision !== actual.revision ||\n      target.writable !== actual.writable) {',
      'if (false) {'],
    [': { op: \'set\', path: actual.path, value: retryPolicyPayload(policy) };',
      ': { op: \'set\', path: actual.path.slice(0, actual.path.length - 1), value: retryPolicyPayload(policy) };'],
    ['const result: RpcResult = await this.conn.call(SETTINGS_MUTATE_ENDPOINT, args);\n    if (host !== this.hostRevision) {',
      'const result: RpcResult = await this.conn.call(SETTINGS_MUTATE_ENDPOINT, args);\n    if (false) {'],
    ['? { op: \'unset\', path: actual.path }', "? { op: 'set', path: actual.path }"],
    ['if (policy.maxRetries !== undefined) { out.maxRetries = policy.maxRetries; }', 'out.maxRetries = policy.maxRetries;'],
    ['    this.settingsAppliedCount++;\n', ''],
    ['if (this.settingsAppliedCount <= appliedBefore) {', 'if (false) {'],
    ['if (refreshed.revision !== refreshedState.revision) {', 'if (false) {'],
    ['if (refreshed === undefined) {', 'if (false) {'],
    ['if (!reflected || refreshed.revision < revision || (!unchanged && refreshed.revision === revision)) {', 'if (false) {'],
    ['|| (!unchanged && refreshed.revision === revision)', ''],
    [': sameRetryPolicy(refreshed.user, policy);', ': refreshed.user !== undefined;'],
    ['? refreshed.user === undefined', '? true'],
    ['if (actual.mode !== expected.mode || actual.maxRetries !== expected.maxRetries) { return false; }', 'if (false) { return false; }'],
    ['actualBackoff.initialDelayMs === expectedBackoff.initialDelayMs &&', 'true &&']
  ];
  for (const [from, to] of mutations) {
    assert.ok(source.includes(from), '自检替换未命中: ' + from.slice(0, 60));
    const mutant = source.replace(from, to);
    assert.notEqual(mutant, source);
    await assert.rejects(() => verify(mutant), '变异必须被门禁拒绝: ' + from.slice(0, 60));
  }
  console.log('PASS self-test: ' + mutations.length + ' retry-write mutations rejected');
}
