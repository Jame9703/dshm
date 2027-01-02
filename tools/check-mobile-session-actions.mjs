#!/usr/bin/env node
/** Replay the .52 session list and workspace feed against in-memory rename and pin acknowledgements. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const hub = read('appstate/src/main/ets/store/SessionHub.ets');
const json = read('connection/src/main/ets/protocol/JsonValue.ets');
const compat = file => read('dshcompat/src/main/ets/' + file + '.ets');
const aliases = compat('Aliases'), endpoints = compat('Endpoints');
const plain = obj => JSON.parse(JSON.stringify(obj));
const ok = value => ({ ok: true, value });
const pins = (...ids) => ({ pinnedSessionIds: ids });
const archived = (...ids) => ({ archivedSessionIds: ids });
const row = (id, title = 'before ' + id, seq = 3) => ({
  id, title, cwd: '/fixture', parentSessionId: '', origin: '', running: false, blank: false,
  raw: { projections: { asOfSeq: seq, values: { title } } }
});

function extract(source, name, member = false) {
  const start = member ? '^  (?:private )?(?:async )?' : 'function ';
  const found = source.match(new RegExp(start + name + '\\([\\s\\S]*?^' + (member ? '  ' : '') + '\\}', 'm'));
  assert.ok(found, name);
  return found[0];
}
function compile(source) {
  const methods = ['bindMobileHost', 'stopWorkspaceStream', 'openWorkspaceStream', 'refreshWorkspaceRegistry',
    'handleWorkspaceFrame', 'registrySessionIds', 'acceptArchiveSet', 'archiveSession', 'unarchiveSession',
    'renameSession', 'setSessionPinned', 'actionSession', 'reconcileSessionTitles', 'updateSessionTitle',
    'titleOf', 'applySessionProjections', 'refreshSessions'];
  const fields = extract(source, 'snapshot', true).match(
    /^      (?:pinnedSessionIds|archivedSessionIds|sessionPinReady|sessionActionHost|selectedTitle):[^\n]+/gm);
  assert.equal(fields?.length, 5);
  const parts = [
    json, ...aliases.match(/^export const (?:SESSION_LIST|SESSION_RENAME|WORKSPACE_\w+)_ENDPOINT:.*$/gm),
    ...compat('RemoteEvents').match(/^export const PROJECTION_(?:TITLE|PERMISSIONS):.*$/gm),
    extract(aliases, 'argsFor'), extract(compat('CompatIndex'), 'buildArgs'),
    ...['notice', 'noticeWith', 'projectWorkspaceRows', 'projectWorkspaceRow', 'getStringArray'].map(n => extract(source, n)),
    'class Hub { snapshot() { return {', ...fields, '}; }',
    ...methods.map(n => extract(source, n, true)), '}', 'Hub'
  ];
  const shapes = new Map(Array.from(endpoints.matchAll(
    /ns: '(workspace|session)',\s+method: '(\w+)',\s+shape: ArgsShape\.(\w+),/g),
  m => [m[1] + '/' + m[2], { shape: m[3] }]));
  return runInNewContext(stripTypeScriptTypes(parts.join('\n').replaceAll('export ', '')), {
    ArgsShape: { REQUEST: 'REQUEST', UNDERSCORE_REQUEST: 'UNDERSCORE_REQUEST', NONE: 'NONE' },
    endpointOf: key => shapes.get(key), projectSessionList: value => value, friendlyFailure: () => 'failed',
    SessionActivity: class { snapshot() {} }
  });
}

function fixture(Hub) {
  const calls = [], streams = [], logs = [];
  const api = Object.assign(new Hub(), {
    mobileHostId: 'first', hostRevision: 1, workspaceEpoch: 0, unaryReady: true, followEpoch: 0,
    workspaceRows: [], archivedIds: [], pendingArchiveIds: [], pinnedIds: [], pinRevision: 0, archiveRevision: 0, sessionPinReady: false,
    activity: { snapshot() {} }, selectedSessionId: 'A', selectedSubagentParentId: '', sessions: [row('A'), row('B')],
    outboxList: [], parkedOutboxes: new Map(), attachmentList: [], lastError: '', confirmedTitles: new Map(),
    stopRunWatch() {}, notify() {}, record(line) { logs.push(line); },
    conn: {
      openStream(endpoint, args, sink) {
        assert.equal(endpoint, 'workspace/follow');
        streams.push(sink);
        return () => {};
      },
      call(endpoint, args, options) {
        const deferred = Promise.withResolvers();
        calls.push({ endpoint, args, options, ...deferred });
        return deferred.promise;
      }
    }
  });
  api.refreshWorkspaceRegistry();
  const emit = (type, data) => streams.at(-1).onItem({ type, ...data });
  const baseline = (...ids) => emit('baseline', { value: { items: [], ...archived(), ...pins(...ids) } });
  const target = (id = 'A') => plain(api.sessions.find(item => item.id === id));
  const rename = (item = target(), host = 1) => api.renameSession(item, '   private-marker   title  ', host);
  const pin = (item = target(), value = true, host = 1) => api.setSessionPinned(item, value, host);
  async function blocked(action, code = 'session.action-unavailable') {
    const count = calls.length;
    const pending = action();
    assert.equal(calls.length, count, 'no RPC for stale, busy or unsupported targets');
    assert.equal((await pending).code, code);
  }
  function request(action, endpoint, body) {
    const index = calls.length;
    const pending = action();
    assert.equal(calls.length, index + 1);
    const call = calls[index];
    assert.equal(call.endpoint, endpoint);
    if (body) { assert.deepEqual(plain(call.args), { request: body }); }
    if (['session/rename', 'workspace/pinSession', 'workspace/unpinSession'].includes(endpoint)) {
      assert.equal(call.options.allowAuthRetry, false);
    }
    return async (result, code) => {
      const before = calls.length;
      if (result instanceof Error) { call.reject(result); } else { call.resolve(result); }
      const receipt = await pending;
      if (code !== undefined) { assert.equal(receipt.code, code); }
      assert.equal(calls.length, before, 'acknowledgements must never replay the action');
      assert.doesNotMatch(logs.join('') + api.lastError, /private-marker/);
      return receipt;
    };
  }
  const sendRename = () => request(rename, 'session/rename', { sessionId: 'A', title: 'private-marker   title' });
  const sendPin = () => request(pin, 'workspace/pinSession', { sessionId: 'A' });
  const refresh = () => request(() => api.refreshSessions(), 'session/list');
  return { api, calls, streams, baseline, emit, target, rename, pin, blocked, request, sendRename, sendPin, refresh };
}

async function verify(source) {
  const Hub = compile(source);
  const make = () => fixture(Hub);
  {
    const { api, calls, baseline, emit, target, blocked, pin, rename } = make();
    assert.equal(api.snapshot().sessionActionHost, 1);
    await blocked(pin);
    baseline('B');
    assert.equal(api.snapshot().sessionPinReady, true);
    assert.deepEqual(plain(api.snapshot().pinnedSessionIds), ['B']);
    await blocked(() => api.renameSession(target(), '  ', 1), 'session.title-invalid');
    await blocked(() => pin(target('B')));
    await blocked(() => pin(target(), false));
    for (const patch of [{ id: 'missing' }, { parentSessionId: 'root' }, { origin: 'subagent' },
      { origin: 'side' }, { title: 'stale' }, { cwd: '/foreign' }]) {
      const bad = { ...target(), ...patch };
      await blocked(() => rename(bad));
      await blocked(() => pin(bad));
    }
    api.unaryReady = false;
    await blocked(pin);
    await blocked(rename);
    api.unaryReady = true;
    emit('archived', archived('A'));
    await blocked(pin);
    await blocked(rename);
    emit('replace', { value: { items: [], ...pins('A', 'B'), ...archived('B') } });
    assert.deepEqual(plain(api.snapshot().pinnedSessionIds), ['A']);
    emit('pinned', pins('A', 'A'));
    assert.equal(api.snapshot().sessionPinReady, false);
    assert.equal(calls.length, 0, 'a workspace frame never initiates mutations');
  }
  {
    const { api, target, sendRename, blocked, rename, refresh } = make();
    const previous = target();
    const delayed = refresh();
    const complete = sendRename();
    await blocked(rename);
    assert.equal(api.snapshot().selectedTitle, previous.title, 'do not invent a title while waiting for Host');
    api.selectedSessionId = 'B';
    const receipt = await complete(ok({ title: 'private-marker title', seq: 9 }), 'session.renamed');
    assert.equal(receipt.params.title, 'private-marker title');
    assert.equal(target().title, receipt.params.title);
    assert.equal(api.snapshot().selectedTitle, 'before B');
    await blocked(() => rename(previous));
    await delayed(ok({ items: [row('A', 'late', 4), row('B')] }));
    assert.equal(target().title, receipt.params.title);
    api.selectedSessionId = 'A';
    api.applySessionProjections({ projections: { asOfSeq: 8, values: { title: 'old follow' } } });
    assert.equal(api.snapshot().selectedTitle, receipt.params.title);
    await refresh()(ok({ items: [row('A', 'elsewhere', 10), row('B')] }));
    assert.equal(target().title, 'elsewhere');
    const racing = sendRename();
    api.applySessionProjections({ projections: { asOfSeq: 12, values: { title: 'latest' } } });
    await racing(ok({ title: 'outdated', seq: 11 }), 'session.action-unavailable');
    assert.equal(target().title, 'latest');
  }
  {
    const { api, baseline, sendRename, sendPin, target } = make();
    baseline('B');
    for (const reply of [ok({}), ok({ title: '', seq: 6 }), ok({ title: 'x' }), ok({ title: 'x', seq: -1 }),
      { ok: false, error: { message: 'private-marker' } }, new Error('private-marker')]) {
      await sendRename()(reply, 'session.action-failed');
      assert.equal(target().title, 'before A');
    }
    for (const reply of [ok({}), ok(pins('B')), ok(pins('A', 'A')), ok(pins('A', 0)), ok(pins('A', '')),
      { ok: false }, new Error('private-marker')]) {
      await sendPin()(reply, 'session.action-failed');
      assert.deepEqual(plain(api.snapshot().pinnedSessionIds), ['B']);
    }
  }
  {
    const { api, emit, baseline, pin, blocked, target, sendPin, request } = make();
    baseline('B');
    const commit = sendPin();
    await blocked(pin);
    assert.deepEqual(plain(api.snapshot().pinnedSessionIds), ['B']);
    api.selectedSessionId = 'B';
    emit('pinned', pins('B', 'A'));
    await commit(ok(pins('A', 'B')), 'session.pinned');
    assert.deepEqual(plain(api.snapshot().pinnedSessionIds), ['B', 'A'], 'later stream order wins over an old acknowledgement');
    const remove = () => request(() => pin(target(), false), 'workspace/unpinSession', { sessionId: 'A' });
    await remove()(ok(pins('B')), 'session.unpinned');
    const lost = sendPin();
    emit('pinned', pins());
    await lost(ok(pins('A')), 'session.action-unavailable');
    await sendPin()(ok(pins('A', 'B')), 'session.pinned');
    const archive = () => request(() => api.archiveSession('A'), 'workspace/archiveSession', { sessionId: 'A' });
    const pendingArchive = archive();
    await blocked(() => api.archiveSession('A'), 'archive.failed');
    await pendingArchive(ok(archived('A')), 'session.archived');
    assert.deepEqual(plain(api.pendingArchiveIds), []);
    assert.deepEqual(plain(api.snapshot().pinnedSessionIds), ['B']);
    emit('archived', archived());
    const stale = archive();
    emit('archived', archived('A'));
    emit('archived', archived());
    await stale(ok(archived('A')), 'archive.failed');
    assert.deepEqual(plain(api.snapshot().archivedSessionIds), []);
    assert.equal(api.selectedSessionId, 'B');
  }
  for (const operation of ['rename', 'pin']) {
    const { api, streams, baseline, target, pin, rename, blocked, sendPin, sendRename, request } = make();
    baseline('B');
    const prior = target();
    const delayed = operation === 'rename' ? sendRename() : sendPin();
    api.bindMobileHost('second');
    api.sessions = [row('A'), row('B')];
    api.refreshWorkspaceRegistry();
    baseline();
    streams[0].onItem({ type: 'pinned', ...pins('A') });
    await blocked(() => rename(prior));
    await blocked(() => pin(prior));
    const newer = request(() => api.renameSession(target(), 'second', api.snapshot().sessionActionHost),
      'session/rename', { sessionId: 'A', title: 'second' });
    await delayed(ok(operation === 'rename' ? { title: 'stale', seq: 9 } : pins('A')), 'session.action-unavailable');
    assert.equal(target().title, 'before A');
    assert.deepEqual(plain(api.snapshot().pinnedSessionIds), []);
    await blocked(() => pin(target(), true, 2));
    await newer(ok({ title: 'second', seq: 8 }), 'session.renamed');
    assert.equal(target().title, 'second');
  }
}

await verify(hub);
if (process.argv.includes('--self-test')) {
  for (const [from, to] of [
    ['host !== this.hostRevision || !item.id', 'false || !item.id'],
    ['target.title !== item.title', 'false'],
    ['if (this.confirmedTitles?.size)', 'if (false)'],
    ['if (seq < known.seq ||', 'if (false ||'],
    ['seq <= state.seq && accepted', 'false && accepted'],
    ['new Set<string>(ids).size !== ids.length', 'false'],
    ['if (this.pinRevision === revision)', 'if (true)'],
    ['if (this.pendingArchiveIds.includes(sessionId))', 'if (false)'],
    ['if (this.archiveRevision === archiveRevision)', 'if (true)'],
    ['if (this.sessionActionWriter === args)', 'if (true)']
  ]) {
    assert.ok(hub.includes(from), from);
    await assert.rejects(verify(hub.replaceAll(from, to)), { name: 'AssertionError' }, from);
  }
}
function verifyExecHost() {
  const source = read('appstate/src/main/ets/model/ExecHost.ets');
  const code = [json, source].join('\n').replace(/^import[^\n]*\n/gm, '').replaceAll('export ', '');
  const model = runInNewContext(stripTypeScriptTypes(code + '\n({ parseExecHostState, parseExecHostSelection, parseExecHostListing, execHostFailure });'), {});
  const hosts = [
    { handle: 'h1', displayName: 'Build' },
    { handle: 'h2', displayName: 'GPU box' }
  ];
  const state = model.parseExecHostState({ hosts, selection: { host: 'h2', cwd: '/srv/work' } });
  assert.deepEqual(plain(state), {
    hosts: [{ handle: 'h1', name: 'Build' }, { handle: 'h2', name: 'GPU box' }],
    selection: { host: 'h2', cwd: '/srv/work' }
  });
  assert.equal(model.parseExecHostState({ hosts, selection: null }).selection, undefined);
  assert.deepEqual(plain(model.parseExecHostState({ hosts: [] }).hosts), []);
  assert.equal(model.parseExecHostState({ hosts: [{ handle: '', displayName: 'x' }] }), undefined);
  assert.equal(model.parseExecHostState({ hosts: [{ handle: 'a', displayName: 'x' }, { handle: 'a', displayName: 'y' }] }), undefined);
  assert.equal(model.parseExecHostState({ hosts: [{ handle: 'a', displayName: 'x' }], selection: { host: 'a', cwd: '' } }), undefined);
  assert.equal(model.parseExecHostState(null), undefined);
  assert.equal(model.parseExecHostState({ hosts: 'bad' }), undefined);
  assert.equal(model.parseExecHostState({ hosts: [{ handle: 'a\nb', displayName: 'x' }] }), undefined);
  const listing = model.parseExecHostListing({
    path: '/srv/work/src', root: '/', home: '/root',
    crumbs: [{ name: '/', path: '/', hidden: false }, { name: 'work', path: '/srv/work', hidden: false },
      { name: 'src', path: '/srv/work/src', hidden: false }],
    directories: [{ name: 'lib', path: '/srv/work/src/lib', hidden: false }, { name: '.git', path: '/srv/work/src/.git', hidden: true }],
    truncated: true
  });
  assert.equal(listing.path, '/srv/work/src');
  assert.equal(listing.dirs.length, 2);
  assert.equal(listing.truncated, true);
  assert.equal(model.parseExecHostListing({
    path: '/srv/work', root: '/', home: '/root', crumbs: [{ name: 'src', path: '/srv/work/src', hidden: false }],
    directories: [], truncated: false
  }), undefined, 'crumbs must end at listed path');
  assert.equal(model.parseExecHostListing({
    path: '/x', root: '/', home: '/root', crumbs: [{ name: 'x', path: '/x', hidden: false }],
    directories: [{ name: 'a', path: '/x/a' }], truncated: false
  }), undefined, 'hidden flag is required');
  assert.equal(model.parseExecHostListing({
    path: '/x', root: '/', home: '/root', crumbs: [], directories: [], truncated: false
  }), undefined);
  assert.equal(model.execHostFailure('execHostOption/unknown-host'), 'unknown-host');
  assert.equal(model.execHostFailure('execHostOption/not-a-directory'), 'not-directory');
  assert.equal(model.execHostFailure('execHostOption/unavailable'), 'unavailable');
  assert.equal(model.execHostFailure('execHostOption/refused'), 'refused');
  assert.equal(model.execHostFailure('other/error'), 'failed');
  const actions = read('phone/src/main/ets/mobile/MobileSessionActions.ets');
  const option = read('phone/src/main/ets/mobile/MobileExecHostOption.ets');
  assert.ok(actions.includes("import { MobileExecHostOption } from './MobileExecHostOption'"));
  assert.ok(actions.includes('MobileExecHostOption({ sessionId: this.item.id })'));
  for (const method of ['execHostOption/state', 'execHostOption/listDirectories', 'execHostOption/setSelection', 'execHostOption/clearSelection']) {
    assert.ok(option.includes("'" + method + "'"), method);
  }
  assert.ok(option.includes('state.hosts.length === 0'), 'option hidden without remote exec hosts');
  assert.doesNotMatch(option, /setSessionHost|switchHost|host\/switch|selectHost\(/, 'exec host must not switch the session host');
  assert.ok(option.includes('mobile_exec_host_hint'));
  const res = JSON.parse(read('phone/src/main/resources/base/element/mobile_exec_host.json'));
  for (const name of ['mobile_exec_host_title', 'mobile_exec_host_local', 'mobile_exec_host_hint',
    'mobile_exec_host_cancel', 'mobile_exec_host_here', 'mobile_exec_host_failed']) {
    assert.ok(res.string.some(item => item.name === name), name);
  }
}

verifyExecHost();
console.log('PASS 会话重命名、置顶和归档状态联动，.52 响应校验、流顺序、主机与会话隔离，执行主机选项投影');
