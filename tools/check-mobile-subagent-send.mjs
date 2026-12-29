#!/usr/bin/env node
/** 只在离线 VM 中测试子会话路由、确认与取消；不运行模型或打开网络连接。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const hub = read('appstate/src/main/ets/store/SessionHub.ets');
const wire = read('appstate/src/main/ets/model/Wire.ets');
const aliases = read('dshcompat/src/main/ets/Aliases.ets');
const descriptor = read('dshcompat/src/main/ets/Endpoints.ets');
const compat = read('dshcompat/src/main/ets/CompatIndex.ets');
const json = read('connection/src/main/ets/protocol/JsonValue.ets');

function code(text, name, member = false) {
  const start = member ? '^  (?:private )?(?:async )?' : 'function ';
  const found = text.match(new RegExp(start + name + '\\([\\s\\S]*?^' + (member ? '  ' : '') + '\\}', 'm'));
  assert.ok(found, '找不到方法 ' + name);
  return found[0];
}
function create(service, protocol) {
  const fields = code(service, 'snapshot', true).match(/^      subagent(?:ParentId|Mode|ReadOnly):[^\n]+/gm);
  assert.equal(fields.length, 3);
  const src = [
    ...aliases.match(/^export const (?:SESSION_PROMPT|SESSION_CANCEL|SUBAGENT_INTERRUPT|SUBAGENT_PROMPT)_ENDPOINT:.*$/gm),
    code(aliases, 'argsFor'), code(compat, 'buildArgs'), json,
    ...['subagentPromptPayload', 'subagentPromptAccepted', 'subagentInterruptPayload', 'followSubagentAddress',
      'textPart', 'filePart', 'promptPayload', 'projectSessionPrompt', 'readBoolean'].map(n => code(protocol, n)),
    'new class { snapshot() { return {', ...fields, '}; }',
    ...['selectSession', 'selectSubagent', 'sendPrompt', 'archiveBlocksSend', 'sendSubagentPrompt', 'sendPromptNow', 'sendPreparedPrompt',
      'cancelTurn', 'attachLocalFile', 'executeCommand'].map(n => code(service, n, true)), '}'
  ].join('\n').replaceAll('export ', '');
  const api = runInNewContext(stripTypeScriptTypes(src), {
    PromptMode: { QUEUE: 'queue', STEER: 'steer' }, ArgsShape: { REQUEST: 'REQUEST', NAMED: 'NAMED' },
    endpointOf(endpoint) {
      const row = descriptor.split('  },').find(s => s.includes('#' + endpoint + "'"));
      return { shape: row.match(/shape: ArgsShape\.(\w+)/)[1] };
    },
    mintRequestId: () => 'minted', friendlyFailure: code => code, notice: code => ({ code })
  });
  const calls = [], replies = [], addresses = [];
  const parent = { id: 'parent', origin: '', parentSessionId: '',
    subagentCatalog: [{ id: 'child', mode: 'continuable' }, { id: 'done', mode: 'one-shot' },
      { id: 'external', mode: 'external' }] };
  Object.assign(api, {
    selectedSessionId: 'parent', selectedSubagentParentId: '', selectedSubagentMode: '', hostRevision: 1,
    mobileHostId: 'local', followEpoch: 1, followLastSeq: 3, unaryReady: true, running: false,
    lastError: '', attachmentList: [], outboxList: [], mobileAttachmentScoped: true,
    sessions: [parent, { id: 'child', origin: 'subagent', parentSessionId: 'parent' }],
    notify() {}, record() {}, stopRunWatch() {}, captureRunStart() {}, startRunWatch() {},
    scheduleSessionRefresh() {}, refreshPageSoon() {}, cancelFollow() { this.followEpoch++; },
    async openFollowSession(id, address) {
      addresses.push(address && JSON.parse(JSON.stringify(address)));
      this.selectedSessionId = id;
      this.followEpoch++;
      this.running = false;
    },
    conn: { async call(name, args) {
      calls.push([name, JSON.parse(JSON.stringify(args))]);
      assert.ok(replies.length, '意外发出的 RPC ' + name);
      return replies.shift();
    } }
  });
  return { api, calls, replies, addresses };
}

const ok = value => ({ ok: true, value });
const accepted = ok({ messageId: 'msg-id' });
const failed = { ok: false, error: { code: 'not-available', message: 'declined' } };

async function verify(service, protocol) {
  const { api, calls, replies, addresses } = create(service, protocol);
  await api.selectSubagent('parent', 'external', 'external');
  await api.selectSubagent('parent', 'external', 'continuable');
  await api.selectSubagent('different', 'child', 'continuable');
  assert.equal(addresses.length, 0, '外部或父地址不符的子会话不应被打开');
  for (const mode of ['one-shot', 'unknown', 'unsupported']) {
    await api.selectSubagent('parent', mode === 'one-shot' ? 'done' : 'other', mode);
    assert.equal(api.snapshot().subagentMode, mode === 'one-shot' ? mode : 'unknown');
    assert.equal(api.snapshot().subagentReadOnly, true);
    assert.equal(await api.sendPrompt('text'), false);
    assert.equal(await api.cancelTurn(), false);
    assert.equal((await api.attachLocalFile('a', 'YQ==', 1, 'text/plain')).ok, false);
    assert.notEqual((await api.executeCommand('/plan')).code, 'command.executed');
  }
  await api.selectSession('child');
  assert.deepEqual(addresses.at(-1), {
    kind: 'subagent', parentSessionId: 'parent', childSessionId: 'child', mode: 'continuable'
  });
  assert.equal(api.snapshot().subagentReadOnly, false);
  assert.equal(api.snapshot().subagentParentId, 'parent');
  api.unaryReady = false;
  assert.equal(await api.sendPrompt('keep'), false);
  assert.equal(api.promptQueuedOffline, false);
  assert.equal(api.outboxList.length, 0, '不能用主会话补发协议投递子会话');
  api.unaryReady = true;
  api.attachmentList = [{ receiptId: 'keep' }];
  assert.equal(await api.sendPrompt('do not drop attachment'), false);
  assert.equal(await api.sendPreparedPrompt('child', 'wrong', [], 'prepared'), false);
  assert.equal(api.attachmentList.length, 1);
  assert.equal(calls.length, 0);
  api.attachmentList = [];
  for (const reply of [ok({ accepted: true }), ok({ messageId: ' ' }), ok({ messageId: 7 }), failed]) {
    replies.push(reply);
    assert.equal(await api.sendPrompt('child text', false, 'stable'), false, '未确认不能清草稿');
    assert.equal(api.running, false);
  }
  replies.push(accepted);
  assert.equal(await api.sendPrompt('child text', true, 'stable'), true);
  assert.deepEqual(calls.at(-1), ['subagents/prompt', { request: {
    requestId: 'stable', childSessionId: 'child', delivery: 'queue', content: [{ type: 'text', text: 'child text' }]
  } }]);
  assert.ok(api.running);
  replies.push(accepted);
  assert.ok(await api.sendPrompt('继续', true));
  assert.equal(calls.at(-1)[1].request.delivery, 'steer');
  assert.equal(calls.at(-1)[1].request.requestId, 'minted');
  for (const reply of [ok({}), ok({ accepted: false }), failed]) {
    replies.push(reply);
    assert.equal(await api.cancelTurn(), false);
  }
  replies.push(ok({ accepted: true }));
  assert.ok(await api.cancelTurn());
  assert.deepEqual(calls.at(-1), ['subagents/interruptByUser', { childSessionId: 'child' }]);
  assert.equal(api.running, true, '中断回执不是已结束通知');

  for (const reply of [accepted, failed]) {
    const deferred = Promise.withResolvers();
    replies.push(deferred.promise);
    const sent = api.sendPrompt('before switch');
    await api.selectSession('parent');
    api.lastError = 'parent error';
    deferred.resolve(reply);
    assert.equal(await sent, reply.ok);
    assert.equal(api.running, false);
    assert.equal(api.lastError, 'parent error');
    await api.selectSession('child');
  }
  for (const field of ['hostRevision', 'followEpoch', 'followLastSeq']) {
    const pending = Promise.withResolvers();
    replies.push(pending.promise);
    const sent = api.sendPrompt('before close');
    api[field]++;
    pending.resolve(accepted);
    assert.equal(await sent, true);
    assert.equal(api.running, false, '过期确认不得重启运行态 ' + field);
  }
  await api.selectSession('parent');
  assert.equal(api.snapshot().subagentParentId, '');
  replies.push(ok({ accepted: true }));
  assert.ok(await api.sendPrompt('main', false, 'parent-message'));
  assert.deepEqual(calls.at(-1), ['session/prompt', { request: {
    requestId: 'parent-message', sessionId: 'parent', mode: 'queue', content: [{ type: 'text', text: 'main' }]
  } }]);
  replies.push(ok({ accepted: true }));
  assert.ok(await api.cancelTurn());
  assert.deepEqual(calls.at(-1), ['session/cancel', { request: { sessionId: 'parent' } }]);
  assert.equal(api.running, true, '确认收到中断请求不能提前清掉运行态');
  for (const result of [ok({}), ok({ accepted:false }), failed]) {
    replies.push(result);
    assert.equal(await api.cancelTurn(), false);
    assert.equal(api.running, true);
  }
}

await verify(hub, wire);
if (process.argv.includes('--self-test')) {
  for (const [input, original, replacement] of [
    [wire, "getString(value, 'messageId')", "getString(value, 'accepted')"],
    [wire, "delivery: mode === PromptMode.STEER ? 'steer' : 'queue'", "delivery: 'queue'"],
    [hub, 'host !== this.hostRevision || epoch !== this.followEpoch', 'epoch !== this.followEpoch'],
    [hub, 'this.followLastSeq === seq', 'true'],
    [hub, "childId !== this.selectedSessionId || this.selectedSubagentMode !== 'continuable'", "childId !== this.selectedSessionId"],
    [hub, "getBoolean(result.value, 'accepted') === true", 'true'],
    [hub, 'if (known?.mode === \'external\') { return; }', '']
  ]) {
    const mutant = input.replaceAll(original, replacement);
    assert.ok(mutant !== input, original);
    await assert.rejects(verify(input === hub ? mutant : hub, input === wire ? mutant : wire), assert.AssertionError, original);
  }
}
console.log('PASS 子会话只读边界、续聊和中断、请求回执、切换隔离与主会话回归');
