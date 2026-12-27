#!/usr/bin/env node
/** Replay the phone's production turn meter. No Host data, accounts or network. */
import assert from 'node:assert/strict';
import { activitySource, compileActivity } from './lib/mobile-session-activity.mjs';

const a = { inputTokens: 11, outputTokens: 7, cacheReadTokens: 5, cacheWriteTokens: 1,
  reasoningTokens: 2, totalTokens: 24 };
const b = { inputTokens: 3, outputTokens: 4, cacheReadTokens: 2, cacheWriteTokens: 0, reasoningTokens: 1 };
const c = { inputTokens: 2, outputTokens: 3, cacheReadTokens: 1, cacheWriteTokens: 0, reasoningTokens: 1 };
const chunk = usage => ({ type: 'chunk', chunk: { type: 'usage', usage } });
const message = (provider, model) => ({
  content: [{ type: 'text', text: 'fixture text' }], source: { kind: 'model', provider, model }
});
const records = events => events.map(event => ({ type: 'event', event }));
const plain = value => JSON.parse(JSON.stringify(value));

function turn(groups, start = 1, turn = 1) {
  const events = [];
  const emit = (type, data = {}) => events.push({ seq: start + events.length, type, data: { turn, ...data } });
  emit('turn/start');
  groups.forEach(({ usage, stream, provider = 'p', model = 'model', attempt }, index) => {
    const step = index + 1;
    emit('step/start', { step });
    if (attempt) {
      emit('assistant/attempt', { step, ...attempt });
      emit('llm/retry', { step });
      emit('llm/retry-started', { step });
    }
    emit('assistant/message', { step, usage, stream, message: message(provider, model) });
    if (step < groups.length) {
      emit('tool/call', { step });
      emit('tool/result', { step });
    }
    emit('step/end', { step });
  });
  emit('turn/end', { reason: { kind: 'completed' } });
  return events;
}

function verify(source) {
  const { SessionActivity } = compileActivity(source);
  const replay = events => {
    const s = new SessionActivity();
    s.history(records(events), false);
    return s;
  };
  const incomplete = events => {
    const s = replay(events);
    assert.equal(s.replyTokens.size, 0, 'incomplete or inconsistent total');
    assert.equal(s.replyUsage.size, 0, 'unverified breakdown');
  };
  const multi = turn([
    { usage: a, stream: [chunk(c)] },
    { provider: 'other', stream: [chunk(a), chunk(b), { type: 'other', chunk: chunk(c).chunk }] },
    { usage: c }
  ]);
  const closing = multi.findLast(e => e.type === 'assistant/message');
  const id = 'ev-' + closing.seq;
  const expected = {
    uncachedInputTokens: 16, outputTokens: 14, totalTokens: 39, cacheReadTokens: 8, cacheWriteTokens: 1,
    reasoningTokens: 4,
    routes: [
      { provider: 'p', model: 'model', uncachedInputTokens: 13, outputTokens: 10, totalTokens: 30,
        cacheReadTokens: 6, cacheWriteTokens: 1, reasoningTokens: 3 },
      { provider: 'other', model: 'model', uncachedInputTokens: 3, outputTokens: 4, totalTokens: 9,
        cacheReadTokens: 2, cacheWriteTokens: 0, reasoningTokens: 1 }
    ]
  };
  const s = replay(multi);
  assert.deepEqual(plain(s.replyUsage.get(id)), expected, 'mixed routes and exact buckets');
  assert.equal(s.replyUsage.size, 1, 'only the closing message owns turn usage');
  assert.equal(s.replyTokens.get(id), 39, 'preserve the existing scalar total');
  assert.equal(s.replyForkSeq.get(id), multi.at(-1).seq);
  assert.equal(JSON.stringify(plain(s.replyUsage.get(id))).includes('fixture text'), false);
  // An independent page must not reset, double-count or partially close a live turn.
  const live = new SessionActivity();
  live.history(records(multi.slice(0, 6)), true);
  live.history(records(multi.slice(2)), false);
  assert.equal(live.replyUsage.size, 0);
  for (const event of multi.slice(6)) {
    live.event(event);
    live.event(event);
  }
  assert.deepEqual(plain(live.replyUsage.get(id)), expected);
  live.history(records(multi), false);
  live.history(records(multi.slice(1)), true);
  assert.equal(live.replyUsage.size, 1);
  assert.deepEqual(plain(live.replyUsage.get(id)), expected);
  for (const event of turn([{ usage: b }], 100, 2)) live.event(event);
  assert.equal(live.replyUsage.get('ev-102').totalTokens, 9);
  assert.deepEqual(plain(live.replyUsage.get(id)), expected, 'later turns cannot mutate prior detail');
  const retried = turn([{ attempt: { stream: [chunk(c), chunk(a)] }, usage: b }]);
  const retry = replay(retried).replyUsage.get('ev-6');
  assert.equal(retry.totalTokens, 33);
  assert.equal(retry.reasoningTokens, 3);
  assert.equal(retry.routes, undefined, 'never assign an unattributed retry to the final model');
  const partial = [...replay(turn([{ usage: a }, { model: 'second', usage: {
    inputTokens: 1, outputTokens: 3, totalTokens: 11, cacheReadTokens: 0
  } }])).replyUsage.values()][0];
  assert.equal(partial.totalTokens, 35);
  assert.equal(partial.cacheReadTokens, 5);
  assert.equal(partial.cacheWriteTokens, undefined, 'missing buckets stay unknown');
  assert.equal(partial.reasoningTokens, undefined, 'reasoning is not guessed');
  assert.equal(partial.routes.length, 2, 'same provider may use multiple models');
  assert.equal(partial.routes[0].cacheWriteTokens, 1);
  assert.equal(partial.routes[1].cacheWriteTokens, undefined);
  assert.equal(partial.routes[1].cacheReadTokens, 0);
  assert.equal(replay(turn([{ usage: b, provider: '' }])).replyUsage.get('ev-3').routes, undefined);
  for (const events of [
    multi.slice(1), multi.slice(0, -1), multi.filter(e => e.seq !== 4),
    multi.map(e => e.type === 'turn/end' ? { ...e, data: { turn: 1, reason: { kind: 'interrupted' } } } : e),
    retried.filter(e => e.type !== 'llm/retry-started').map((e, i) => ({ ...e, seq: i + 1 })),
    turn([{ attempt: { usage: b }, usage: a }]), turn([{ usage: undefined }]),
    turn([{ usage: { inputTokens: 3, outputTokens: 1 } }]),
    turn([{ usage: { ...a, totalTokens: 23 } }]), turn([{ usage: { ...a, totalTokens: 25 } }]),
    turn([{ usage: { ...a, reasoningTokens: 8 } }]), turn([{ usage: { ...a, cacheReadTokens: '5' } }]),
    turn([{ usage: { ...a, cacheReadTokens: -1 } }]), turn([{ usage: { ...a, reasoningTokens: null } }]),
    turn([{ usage: { ...a, cacheWriteTokens: 1.5, cacheReadTokens: 4.5 } }]),
    turn([{ usage: { inputTokens: Number.MAX_SAFE_INTEGER, outputTokens: 0, totalTokens: Number.MAX_SAFE_INTEGER } },
      { usage: b }])
  ]) incomplete(events);
  // Usage failure must never strip an independently verified branch boundary.
  assert.equal(replay(turn([{ usage: { ...a, reasoningTokens: 8 } }])).replyForkSeq.get('ev-3'), 5);
}

verify(activitySource);
if (process.argv.includes('--self-test')) {
  for (const [before, after] of [
    ['r.provider === sample.provider && ', ''],
    ['this.usage.routes = undefined;', ''],
    ['(reasoning ?? 0) > output', 'false'],
    ['Number.isSafeInteger(this.sum)', 'true'],
    ['seq !== this.lastSeq + 1', 'false'],
    ['a + b : undefined;', 'a + b : 0;']
  ]) {
    const changed = activitySource.replace(before, after);
    assert.notEqual(changed, activitySource, before);
    assert.throws(() => verify(changed), assert.AssertionError, before);
  }
}
console.log('PASS exact turn usage, provider/model attribution, partial histories, retries and missing buckets');
