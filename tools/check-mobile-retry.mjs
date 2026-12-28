#!/usr/bin/env node
/** Manual failed-generation continuation, with no external Host, feedback or model calls. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import { activitySource, compileActivity } from './lib/mobile-session-activity.mjs';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const hub = read('appstate/src/main/ets/store/SessionHub.ets');
const wire = read('appstate/src/main/ets/model/Wire.ets');
const aliases = read('dshcompat/src/main/ets/Aliases.ets');
const compat = read('dshcompat/src/main/ets/CompatIndex.ets');
const registry = read('dshcompat/src/main/ets/Endpoints.ets');
const json = read('connection/src/main/ets/protocol/JsonValue.ets');
const endpoint = aliases.match(/export const SESSION_PROMPT_ENDPOINT: string = '([^']+)'/)[1];
assert.equal(endpoint, 'session/prompt');
assert.match(registry.split('#session/prompt')[1].split('}')[0], /shape: ArgsShape\.REQUEST/);

function block(source, name, member = false) {
  const start = member ? '^  (?:private )?(?:async )?' : 'function ';
  const found = source.match(new RegExp(start + name + '\\([\\s\\S]*?^' + (member ? '  ' : '') + '\\}', 'm'));
  assert.ok(found, name);
  return found[0];
}

function fixture(service, activity) {
  const { SessionActivity } = compileActivity(activity);
  const source = [json, block(aliases, 'argsFor'), block(compat, 'buildArgs'),
    block(wire, 'readBoolean'), block(wire, 'projectSessionPrompt'), block(wire, 'promptPayload'),
    'class Hub {', block(service, 'archiveBlocksSend', true), block(service, 'retryableFailure', true),
    block(service, 'retryGeneration', true), '}', 'Hub']
    .join('\n').replaceAll('export ', '');
  const Hub = runInNewContext(stripTypeScriptTypes(source), {
    ArgsShape: { REQUEST: 'request' }, HubPhase: { LIVE: 'live' },
    SESSION_PROMPT_ENDPOINT: endpoint, PromptMode: { QUEUE: 'queue', STEER: 'steer' },
    endpointOf: name => name === endpoint ? { shape: 'request' } : undefined
  });
  return () => {
    const calls = [];
    let sequence = 0;
    const state = Object.assign(new Hub(), {
      hostRevision: 1, followEpoch: 1, selectedSessionId: 'A', selectedSubagentParentId: '',
      phase: 'live', unaryReady: true, controlReady: true, historyLoading: false, running: false,
      sessions: [{ id: 'A', running: false, origin: '' }], archivedIds: [], pendingArchiveIds: [], attachmentList: [],
      pendingList: [], outboxList: [], activity: new SessionActivity(), watched: 0, lastError: '',
      notify() {}, startRunWatch() { this.watched++; }, captureRunStart() {},
      newPromptId: () => 'manual-' + ++sequence,
      conn: {
        async call(method, args, options) {
          const reply = Promise.withResolvers();
          calls.push({ method, args, options, ...reply });
          return reply.promise;
        }
      }
    });
    const inbox = { 'next-turn': [], 'next-step': [] };
    const seed = (failure = 5) => state.activity.snapshot({
      asOfSeq: 8, values: { conversationContinuation: failure, inbox }
    });
    const update = (seq, val, key = 'conversationContinuation') =>
      state.activity.update({ seq, changes: [{ key, val }] });
    return { state, calls, seed, update, SessionActivity };
  };
}

const accepted = { ok: true, value: { accepted: true } };

async function verify(service, activity) {
  assert.match(service, /retryFailureSeq: this\.retryableFailure\(\)/);
  const make = fixture(service, activity);
  {
    const { state, seed, update } = make();
    assert.equal(state.retryableFailure(), -1);
    state.activity.event({ seq: 5, type: 'turn/end', data: { reason: { kind: 'error', error: { code: 'SERVER' } } } });
    assert.equal(state.retryableFailure(), -1, 'no local eligibility inference');
    seed(0);
    assert.equal(state.retryableFailure(), 0, 'zero is a valid sequence');
    update(9, null);
    assert.equal(state.retryableFailure(), -1);
    seed(5);
    assert.equal(state.retryableFailure(), -1, 'older seed cannot reactivate retry');
    update(10, 10);
    assert.equal(state.retryableFailure(), 10);
    state.activity.event({ type: 'turn/start', seq: 11, data: { turn: 2 } });
    update(12, 10);
    assert.equal(state.retryableFailure(), -1, 'late change after newer turn/start');
    update(13, 13);
    assert.equal(state.retryableFailure(), 13);
  }
  for (const value of [null, -1, 2.5, 9, true, '5', { ending: 5 }]) {
    const { state, seed } = make();
    seed(value);
    assert.equal(state.retryableFailure(), -1, 'invalid or future failure sequence');
  }
  for (const patch of [
    { unaryReady: false }, { phase: 'degraded' }, { controlReady: false }, { historyLoading: true },
    { sessions: [] }, { running: true }, { sessions: [{ id: 'A', running: true }] },
    { selectedSubagentParentId: 'parent' }, { sessions: [{ id: 'A', origin: 'subagent' }] },
    { archivedIds: ['A'] }, { pendingArchiveIds: ['A'] },
    { pendingList: [{ sessionId: 'A' }] }, { pendingList: [{ sessionId: '' }] },
    { attachmentList: [{ receiptId: 'keep' }] }, { outboxList: [{ text: 'keep' }] }
  ]) {
    const { state, calls, seed } = make();
    seed();
    Object.assign(state, patch);
    assert.equal(state.retryableFailure(), -1, 'archived or archive pending');
    assert.equal(await state.retryGeneration('A', 5, true), false);
    assert.equal(calls.length, 0);
  }
  {
    const { state, seed, update } = make();
    seed();
    const user = { id: 'u', source: { kind: 'user' } };
    const system = { id: 's', source: { kind: 'context' } };
    update(9, { 'next-turn': [system], 'next-step': [] }, 'inbox');
    assert.equal(state.activity.queued.length, 0);
    assert.equal(state.retryableFailure(), -1, 'next-turn system message is still a pending submission');
    update(10, { 'next-turn': [], 'next-step': [user] }, 'inbox');
    assert.equal(state.retryableFailure(), -1);
    update(11, { 'next-turn': [], 'next-step': [system] }, 'inbox');
    assert.equal(state.retryableFailure(), 5);
    update(12, { 'next-turn': [] }, 'inbox');
    assert.equal(state.retryableFailure(), -1, 'incomplete inbox');
  }
  {
    const { state, calls, seed, update } = make();
    seed();
    assert.equal(calls.length, 0, 'never retry automatically');
    assert.equal(await state.retryGeneration('B', 5, true), false);
    assert.equal(await state.retryGeneration('A', 4, true), false);
    assert.equal(await state.retryGeneration('A', 5, false), false);
    assert.equal(calls.length, 0, 'stale action or pending draft');
    const first = state.retryGeneration('A', 5, true);
    assert.equal(state.retryableFailure(), -1);
    assert.equal(await state.retryGeneration('A', 5, true), false);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, 'session/prompt');
    assert.equal(calls[0].options.allowAuthRetry, false, 'automatic replay');
    assert.deepEqual(JSON.parse(JSON.stringify(calls[0].args)), {
      request: { requestId: 'manual-1', sessionId: 'A', mode: 'queue', content: [] }
    }, 'continuation must have empty content, no text or attachment');
    calls[0].reject(new Error('connection lost'));
    assert.equal(await first, false);
    assert.equal(state.retryableFailure(), 5);
    assert.equal(state.outboxList.length, 0);
    assert.equal(state.watched, 0);
    assert.equal(calls.length, 1, 'do not auto-submit on failure');
    const retry = state.retryGeneration('A', 5, true);
    assert.equal(calls[1].args.request.requestId, 'manual-1', 'idempotent retry');
    calls[1].resolve(accepted);
    assert.equal(await retry, true);
    assert.equal(state.watched, 1);
    state.running = false;
    update(11, 5);
    assert.equal(state.retryableFailure(), -1, 'late projection for accepted continuation');
    update(12, 12);
    const later = state.retryGeneration('A', 12, true);
    assert.equal(calls[2].args.request.requestId, 'manual-2');
    calls[2].resolve({ ok: false, error: { code: 'session/agent-busy' } });
    assert.equal(await later, false);
    assert.equal(state.running, false);
  }
  for (const scope of ['host', 'stream', 'session', 'owner']) {
    const { state, calls, seed, SessionActivity } = make();
    seed();
    const call = state.retryGeneration('A', 5, true);
    if (scope === 'host') state.hostRevision++;
    if (scope === 'stream') state.followEpoch++;
    if (scope === 'session') state.selectedSessionId = 'B';
    if (scope === 'owner') state.activity = new SessionActivity();
    calls[0].resolve(accepted);
    assert.equal(await call, false, 'stale ' + scope + ' response');
    assert.equal(state.running, false);
    assert.equal(state.watched, 0);
  }
  {
    const { state, calls, seed, update } = make();
    seed();
    const request = state.retryGeneration('A', 5, true);
    update(10, null);
    update(20, 20);
    calls[0].resolve(accepted);
    assert.equal(await request, true);
    assert.equal(state.retryableFailure(), 20, 'newer failure must survive old acknowledgement');
    assert.equal(state.running, false);
  }
}

await verify(hub, activitySource);
if (process.argv.includes('--self-test')) {
  for (const [from, to, expected] of [
    ['host !== this.hostRevision || epoch !== this.followEpoch || owner !== this.activity',
      'epoch !== this.followEpoch || owner !== this.activity', /stale host/],
    ['PromptMode.QUEUE, empty', 'PromptMode.STEER, empty', /empty content/],
    ['allowAuthRetry: false', 'allowAuthRetry: true', /automatic replay/]
  ]) {
    const method = block(hub, 'retryGeneration', true);
    const mutated = method.replace(from, to);
    assert.notEqual(method, mutated);
    await assert.rejects(verify(hub.replace(method, mutated), activitySource), expected);
  }
  const retryable = block(hub, 'retryableFailure', true);
  const mutatedRetryable = retryable.replace('this.pendingArchiveIds?.includes(sessionId) === true ||', 'false ||');
  assert.notEqual(retryable, mutatedRetryable);
  await assert.rejects(verify(hub.replace(retryable, mutatedRetryable), activitySource), /archived or archive pending/);
  await assert.rejects(verify(hub, activitySource.replace('turns.length === 0', 'true')), /next-turn system/);
}
console.log('PASS manual continuation: Host projection, empty queue request, no replay and stale reply isolation');
