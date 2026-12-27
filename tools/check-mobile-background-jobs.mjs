#!/usr/bin/env node
/** 离线运行真实的 job/list、job/follow 解析和授权状态机。仅使用合成帧，不访问主机或任务日志。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const model = read('appstate/src/main/ets/store/BackgroundJobs.ets');
const service = read('appstate/src/main/ets/store/SessionHub.ets');
const protocol = 'dshcompat/src/main/ets/';
const aliases = read(protocol + 'Aliases.ets');
const descriptors = read(protocol + 'Endpoints.ets');
const clone = value => JSON.parse(JSON.stringify(value));

function block(source, name, method = false) {
  const pattern = (method ? '^  (?:private )?(?:async )?' : 'function ') + name +
    '\\([\\s\\S]*?^' + (method ? '  ' : '') + '\\}';
  const found = source.match(new RegExp(pattern, 'm'));
  assert.ok(found, 'Missing ' + name);
  return found[0];
}

function descriptor(endpoint) {
  const row = descriptors.split('  },').find(text => text.includes('#' + endpoint + "'"));
  assert.ok(row, '未登记 ' + endpoint);
  const shape = row.match(/shape: ArgsShape\.(\w+)/)[1];
  const stream = row.match(/stream: (\w+)/)[1] === 'true';
  return { shape, stream };
}

function fixture(source, hub) {
  const methods = ['watchBackgroundJobs', 'unwatchBackgroundJobs', 'openJobOutput', 'closeJobOutput', 'stopBackgroundJob'];
  const members = methods.map(name => block(hub, name, true));
  const fields = block(hub, 'snapshot', true).match(/^      (?:jobs|jobsLoading|jobsError|jobOutput|jobStoppingId):.*$/gm);
  assert.equal(fields.length, 5);
  const imports = aliases.match(/^export const (?:JOB_LIST|JOB_FOLLOW|JOB_KILL|REMOTE_ACCESS_FOLLOW)_ENDPOINT:.*$/gm);
  assert.equal(imports.length, 4);
  const code = [
    ...imports, block(aliases, 'argsFor'), block(read(protocol + 'CompatIndex.ets'), 'buildArgs'),
    read('connection/src/main/ets/protocol/JsonValue.ets'), source.slice(source.indexOf('let nextScope:')),
    'new class { snapshot() { return {', ...fields, '}; }', ...members, '}'
  ].join('\n').replaceAll('export ', '');
  const api = runInNewContext(stripTypeScriptTypes(code), {
    endpointOf: descriptor, ArgsShape: { REQUEST: 'REQUEST', NONE: 'NONE' }
  });
  const streams = [], calls = [];
  Object.assign(api, {
    selectedSessionId: 'test', selectedSubagentMode: '', activity: {}, unaryReady: true,
    hostRevision: 1, jobs: [], notify() {},
    conn: {
      openStream(name, args, sink) {
        assert.equal(descriptor(name).stream, true);
        const stream = { name, args: clone(args), sink, closed: 0 };
        streams.push(stream);
        return () => { stream.closed++; sink.onEnd(); };
      },
      call(name, args, options) {
        assert.equal(descriptor(name).stream, false);
        const pending = Promise.withResolvers();
        calls.push({ name, args: clone(args), options: clone(options), ...pending });
        // 变异实现若误发请求，也必须结束本次模拟调用以检查错误回执。
        setImmediate(() => pending.resolve({ ok: false }));
        return pending.promise;
      }
    }
  });
  return { api, calls, streams, snap: () => api.snapshot(), stream: name => streams.findLast(s => s.name === name) };
}

const row = (id, fields = {}) => ({
  id, label: 'synthetic job', kind: 'bash', owner: 'test', progress: '1/3', startedAt: 1234,
  status: 'running', output: { earliest: 0, total: 0, spillPaths: ['must-not-be-exposed'] }, ...fields
});
const live = row('job-1');
const shared = row('job-2', { owner: undefined });
const foreign = row('job-3', { owner: 'different-session' });
const settled = row(live.id, { status: 'completed', finishedAt: 2010, exitCode: 3, detail: 'exit code 3',
  progress: undefined, output: { total: 8, earliest: 0 } });
const rows = (...jobs) => ({ type: 'rows', jobs });
const anchor = (job = live, from = 0) => ({ type: 'opened', job, from });
const output = (text, at, next, extra = {}) => ({ type: 'output', chunks: [{ text, at, channel: 'stdout' }], next, ...extra });
const owner = { type: 'baseline', owner: true };
const grant = (id, actions) => ({ resource: { kind: 'session', id }, actions });
const access = 'remoteAccess/follow';

function watch(source, hub, authorized = true) {
  const f = fixture(source, hub);
  f.api.watchBackgroundJobs('test');
  f.stream('job/list').sink.onItem(rows(live, shared));
  if (authorized) f.stream(access).sink.onItem(owner);
  return f;
}

async function verify(source, hub) {
  assert.doesNotMatch(source, /console\.|hilog\.|\.record\(|\.readFile|spillPaths|job_output|job_kill|session\/prompt/);
  for (const name of ['bindMobileHost', 'disconnect', 'openFollowSession']) {
    const method = block(hub, name, true);
    assert.match(method, /this\.backgroundJobs\?\.dispose\(\)/);
    assert.match(method, /this\.backgroundJobs = undefined/);
  }
  assert.match(block(hub, 'handleConnectionState', true), /this\.watchBackgroundJobs\(this.selectedSessionId, true\)/);
  const f = fixture(source, hub);
  for (const [secondChannel, data, folded] of [['stderr','same',true],['stdout','same',false],
    ['log','same',false],['stderr','next',false]]) {
    const pair = watch(source, hub);
    assert.ok(pair.api.openJobOutput(pair.snap().jobs[0]));
    const follow = pair.stream('job/follow').sink;
    follow.onItem(anchor());
    follow.onItem(output('same', 0, 4));
    follow.onItem({ type: 'output', chunks: [{ at: 4, text: data, channel: secondChannel }], next: 8 });
    assert.equal(pair.snap().jobOutput.duplicateChannel, undefined);
    follow.onItem({ type: 'status', job: settled });
    assert.equal(!!pair.snap().jobOutput.duplicateChannel, folded);
    assert.equal(pair.snap().jobOutput.text, 'same' + data);
  }
  const { api, calls, streams, snap, stream } = f;
  api.watchBackgroundJobs('other');
  api.watchBackgroundJobs('');
  assert.equal(streams.length, 0);
  api.watchBackgroundJobs('test');
  api.watchBackgroundJobs('test');
  assert.equal(streams.length, 1);
  assert.equal(snap().jobsLoading, true);
  const roster = stream('job/list');
  assert.deepEqual(roster.args, { request: { sessionId: 'test' } });
  roster.sink.onItem(rows());
  assert.equal(snap().jobsLoading, false);
  assert.equal(streams.length, 1);
  roster.sink.onItem(rows(live, foreign, shared, row('done', { status: 'completed', finishedAt: 2000 })));
  assert.deepEqual(clone(snap().jobs.map(item => item.id)), ['job-1', 'job-2', 'done']);
  assert.equal(snap().jobs[0].progress, '1/3');
  assert.equal(snap().jobs[0].canStop, false);
  assert.equal(snap().jobs[2].canObserve, false);
  assert.equal(api.openJobOutput(snap().jobs[2]), false);
  assert.equal(stream('job/follow'), undefined);
  assert.doesNotMatch(JSON.stringify(snap()), /must-not-be-exposed/);
  const permission = stream(access);
  assert.deepEqual(permission.args, {});
  permission.sink.onItem({ type: 'baseline', owner: false, grants: [grant('other', ['job/kill'])] });
  assert.equal(await api.stopBackgroundJob(snap().jobs[0], true), 'denied');
  permission.sink.onItem({ type: 'upsert', grant: grant('test', ['job/kill']) });
  const first = snap().jobs[0];
  assert.equal(first.canStop, true);
  permission.sink.onItem({ type: 'remove', resource: grant('test', []).resource });
  assert.equal(await api.stopBackgroundJob(first, true), 'denied');
  permission.sink.onItem(owner);
  assert.equal(await api.stopBackgroundJob(first, false), 'stale');
  assert.equal(calls.length, 0);
  assert.ok(api.openJobOutput(first));
  assert.ok(api.openJobOutput(first));
  assert.equal(streams.length, 3);
  const follow = stream('job/follow');
  assert.deepEqual(follow.args, { request: { sessionId: 'test', jobId: live.id } });
  assert.equal(snap().jobOutput.loading, true);
  follow.sink.onItem(anchor());
  follow.sink.onItem({ type: 'output', chunks: [
    { at: 0, text: '你', channel: 'stdout' }, { at: 3, text: '😀', channel: 'stderr' },
    { at: 7, text: '!', channel: 'log' }
  ], next: 8 });
  assert.equal(snap().jobOutput.text, '你😀!');
  assert.equal(snap().jobOutput.done, false);
  follow.sink.onItem({ type: 'status', job: settled });
  assert.equal(snap().jobOutput.done, true);
  assert.equal(snap().jobOutput.error, '');
  assert.equal(snap().jobOutput.truncated, false);
  follow.sink.onItem(output('stale', 8, 13));
  assert.equal(snap().jobOutput.text, '你😀!');
  roster.sink.onItem(rows(settled, shared));
  assert.equal(snap().jobs[0].status, 'failed');
  assert.equal(snap().jobs[0].exitCode, 3);
  assert.equal(snap().jobs[0].canObserve, true);
  assert.equal(snap().jobs[0].canStop, false);
  assert.equal(await api.stopBackgroundJob(first, true), 'already-finished');
  assert.ok(api.openJobOutput(snap().jobs[1]));
  const later = stream('job/follow');
  later.sink.onItem(anchor(shared));
  later.sink.onItem(output('ok', 0, 2));
  later.sink.onItem(output('bad', 1, 4));
  assert.equal(snap().jobOutput.error, 'failed');
  assert.equal(snap().jobOutput.text, 'ok');
  api.closeJobOutput();
  assert.equal(snap().jobOutput, undefined);
  assert.equal(calls.length, 0, '折叠输出绝不能发出终止请求');
  assert.ok(api.openJobOutput(snap().jobs[1]));
  stream('job/follow').sink.onItem(anchor(live));
  assert.equal(snap().jobOutput.error, 'failed', '输出开帧的任务必须匹配');
  roster.sink.onItem(rows());
  assert.equal(snap().jobOutput, undefined);
  assert.equal(snap().jobs.length, 0);
  api.unwatchBackgroundJobs();
  assert.equal(roster.closed, 1);
  assert.equal(permission.closed, 1);
  assert.equal(calls.length, 0);
  assert.equal(streams.every(s => s.closed === 1), true);
  roster.sink.onItem(rows(live));
  assert.equal(snap().jobs.length, 0);

  const ring = watch(source, hub);
  ring.api.openJobOutput(ring.snap().jobs[0]);
  const receive = ring.stream('job/follow').sink.onItem;
  receive(anchor(row(live.id, { output: { earliest: 42, total: 42 } }), 42));
  assert.equal(ring.snap().jobOutput.truncated, true);
  receive(output('lost', 53, 57, { lossy: true }));
  assert.equal(ring.snap().jobOutput.text, 'lost');
  ring.api.closeJobOutput();
  ring.api.openJobOutput(ring.snap().jobs[0]);
  const second = ring.stream('job/follow').sink;
  second.onItem(anchor());
  const long = '😀' + 'a'.repeat(32767);
  second.onItem(output(long, 0, Buffer.byteLength(long)));
  assert.equal(ring.snap().jobOutput.truncated, true);
  assert.equal(ring.snap().jobOutput.text.length, 32767);
  assert.equal(ring.snap().jobOutput.text.isWellFormed(), true);
  receive(output('stale', 57, 62));
  assert.equal(ring.snap().jobOutput.text.endsWith('a'), true);
  second.onEnd();
  assert.equal(ring.snap().jobOutput.error, 'failed', '没有 status 的断流不能当成读完');
  ring.api.openJobOutput(ring.snap().jobs[0]);
  ring.stream('job/follow').sink.onItem(anchor());
  ring.stream('job/follow').sink.onItem({ type: 'output', chunks: [{ at: 0, text: 'foo', gapBefore: true }], next: 3 });
  assert.equal(ring.snap().jobOutput.truncated, true);
  ring.stream('job/follow').sink.onError('job/not-found', 'must-not-be-exposed');
  assert.equal(ring.snap().jobOutput.error, 'not-found');
  assert.doesNotMatch(JSON.stringify(ring.snap()), /must-not-be-exposed/);

  for (const [result, expected] of [
    [{ ok: true, value: { outcome: 'requested' } }, 'requested'],
    [{ ok: true, value: { outcome: 'already-finished' } }, 'already-finished'],
    [{ ok: true, value: { outcome: 'ok' } }, 'failed'],
    [{ ok: false, error: { code: 'job/not-found' } }, 'not-found'],
    [{ ok: false, error: { code: 'remote-access/denied' } }, 'denied']
  ]) {
    const kill = watch(source, hub);
    const item = kill.snap().jobs[0];
    const pending = kill.api.stopBackgroundJob(item, true);
    assert.equal(kill.snap().jobStoppingId, item.id);
    assert.equal(await kill.api.stopBackgroundJob(item, true), 'stale');
    assert.equal(kill.calls.length, 1);
    const request = kill.calls[0];
    assert.equal(request.name, 'job/kill');
    assert.deepEqual(request.args, { request: { sessionId: 'test', jobId: item.id } });
    assert.equal(request.options.allowAuthRetry, false);
    request.resolve(result);
    assert.equal(await pending, expected);
    assert.equal(kill.snap().jobs[0].status, 'running');
    if (expected !== 'requested' && expected !== 'already-finished') assert.equal(kill.snap().jobStoppingId, '');
    kill.stream('job/list').sink.onItem(rows(row(item.id, { status: 'stopping' })));
    assert.equal(kill.snap().jobStoppingId, '');
    assert.equal(kill.snap().jobs[0].canStop, false);
  }

  for (const invalidate of [
    api => { api.hostRevision++; }, api => { api.selectedSessionId = 'different'; },
    api => { api.activity = {}; }, api => { api.unaryReady = false; }
  ]) {
    const stale = watch(source, hub);
    const item = stale.snap().jobs[0];
    stale.api.openJobOutput(item);
    const pending = stale.api.stopBackgroundJob(item, true);
    invalidate(stale.api);
    stale.stream('job/list').sink.onItem(rows());
    stale.stream('job/follow').sink.onItem(anchor());
    stale.calls[0].resolve({ ok: true, value: { outcome: 'requested' } });
    assert.equal(await pending, 'stale');
    assert.equal(stale.snap().jobs.length, 2);
    assert.equal(stale.snap().jobOutput.loading, true);
    assert.equal(stale.api.openJobOutput(item), false);
    assert.equal(await stale.api.stopBackgroundJob(item, true), 'stale');
    assert.equal(stale.calls.length, 1);
  }
  const refresh = watch(source, hub);
  const previous = refresh.snap().jobs[0];
  const oldRoster = refresh.stream('job/list');
  refresh.api.watchBackgroundJobs('test', true);
  refresh.stream('job/list').sink.onItem(rows(live));
  refresh.stream(access).sink.onItem(owner);
  oldRoster.sink.onItem(rows());
  assert.equal(refresh.snap().jobs.length, 1);
  assert.equal(refresh.api.openJobOutput(previous), false);
  assert.equal(await refresh.api.stopBackgroundJob(previous, true), 'stale');
  refresh.stream(access).sink.onEnd();
  assert.equal(refresh.snap().jobs[0].canStop, false);
  refresh.stream('job/list').sink.onError('gateway/invocation-unavailable', 'must-not-be-exposed');
  assert.equal(refresh.snap().jobsError, 'unsupported');
  assert.equal(refresh.snap().jobsLoading, false);
  assert.doesNotMatch(JSON.stringify(refresh.snap()), /must-not-be-exposed/);
}

await verify(model, service);
if (process.argv.includes('--self-test')) {
  for (const [from, to] of [
    ['row.owner !== this.sessionId', 'false'], ['jobScope === right.jobScope', 'id === right.id'],
    ['this.stderrStart * 2 === next.text.length', 'false'],
    ['confirmed !== true', 'false'], ['allowAuthRetry: false', 'allowAuthRetry: true'],
    ['cursor = at + outputBytes(data)', 'cursor = at + data.length'],
    ['OUTPUT_LIMIT: number = 32768', 'OUTPUT_LIMIT: number = 131072'],
    ['getBoolean(chunk, \'gapBefore\') === true', 'false'],
    ["'job/not-found'", "'other'"], ['exitCode !== 0', 'false'],
    ['if (!this.permitted || !row.canStop || !job.canStop)', 'if (!job.canStop)']
  ]) {
    const broken = model.replace(from, to);
    assert.notEqual(broken, model, from);
    await assert.rejects(verify(broken, service), assert.AssertionError, from);
  }
  for (const target of ['host === this.hostRevision', 'activity === this.activity', 'this.selectedSessionId === sessionId']) {
    const member = block(service, 'watchBackgroundJobs', true);
    const broken = service.replace(member, member.replace(target, 'true'));
    assert.notEqual(broken, service, target);
    await assert.rejects(verify(model, broken), assert.AssertionError, target);
  }
  console.log('PASS 14 项后台任务变异检查');
}
console.log('PASS 任务授权、列表替换、只读输出、字节游标、截断、停止回执、跨主机和会话隔离');
