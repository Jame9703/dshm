#!/usr/bin/env node
/** Automated VM assertions for mobile auth failure feedback, with no Host, credentials or device access. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const authPath = 'connection/src/main/ets/protocol/AuthSession.ets';
const hubPath = 'appstate/src/main/ets/store/SessionHub.ets';

function block(source, name, member = false) {
  const start = member ? '^  (?:private )?(?:async )?' : 'function ';
  const found = source.match(new RegExp(start + name + '\\([\\s\\S]*?^' + (member ? '  ' : '') + '\\}', 'm'));
  assert.ok(found, name);
  return found[0];
}

async function verifyAuth(source) {
  assert.match(source, /interface AuthOutcome\s*\{[\s\S]*?transportFailure\?\s*:\s*boolean\s*;?[\s\S]*?\}/,
    'AuthOutcome.transportFailure optional boolean');
  const exchange = block(source, 'exchange', true);
  const AuthSession = runInNewContext(stripTypeScriptTypes(['class AuthSession {', exchange, '}', 'AuthSession'].join('\n')), {});
  const make = (reply, hasCookie = false) => {
    const calls = [];
    const session = Object.assign(new AuthSession(), {
      token: 'old',
      address: { origin: 'http://127.0.0.1:3000', authority: '127.0.0.1:3000' },
      jar: { hasFor: authority => authority === '127.0.0.1:3000' && hasCookie },
      http: { send: (...args) => { calls.push(args); return Promise.resolve(reply); } }
    });
    return { session, calls };
  };
  {
    const { session, calls } = make({ responded: false, transportError: 'ECONNREFUSED' });
    const outcome = await session.exchange('token');
    assert.equal(outcome.ok, false, 'no HTTP response fails');
    assert.equal(outcome.status, 0, 'no HTTP response status 0');
    assert.equal(outcome.transportFailure, true, 'no HTTP response transportFailure true');
    assert.equal(calls.length, 1, 'no HTTP response one exchange request');
  }
  {
    const { session } = make({ responded: false });
    const outcome = await session.exchange('token');
    assert.equal(outcome.transportFailure, true, 'no HTTP response without transportError transportFailure true');
  }
  for (const status of [401, 403, 200, 204, 500]) {
    const { session } = make({ responded: true, status });
    const outcome = await session.exchange('token');
    assert.equal(outcome.ok, false, `HTTP ${status} without cookie fails`);
    assert.equal(outcome.status, status, `HTTP ${status} without cookie status`);
    assert.notEqual(outcome.transportFailure, true, `HTTP ${status} is not transport failure`);
  }
  for (const status of [200, 303]) {
    const { session } = make({ responded: true, status }, true);
    const outcome = await session.exchange('token');
    assert.equal(outcome.ok, true, `HTTP ${status} with cookie success`);
    assert.equal(outcome.status, status, `HTTP ${status} with cookie status`);
    assert.notEqual(outcome.transportFailure, true, `HTTP ${status} success is not transport failure`);
    assert.equal(session.token, 'token', `HTTP ${status} success records token`);
  }
}

async function verifyHub(source) {
  assert.match(source, /async connect\(\s*onAuthFailure\?\s*:\s*\(\s*transport\s*:\s*boolean\s*\)\s*=>\s*void/,
    'connect optional onAuthFailure callback');
  const connect = block(source, 'connect', true);
  const advice = block(source, 'authAdvice');
  const compiled = [
    advice,
    'class Hub {',
    connect,
    '}',
    'Hub'
  ].join('\n').replaceAll('export ', '');
  const Hub = runInNewContext(stripTypeScriptTypes(compiled), {
    HubPhase: { IDLE: 'idle', CONNECTING: 'connecting', LIVE: 'live', DEGRADED: 'degraded' }
  });
  const make = (auth, start = true) => {
    const seen = { auth: 0, start: 0, callbacks: [] };
    const state = Object.assign(new Hub(), {
      phase: 'idle', connecting: false, connectionEpoch: 0, hostRevision: 7, lastError: '',
      eventsReady: false, everLive: false, unaryReady: false,
      degraded: [], trace: [], notifies: 0,
      conn: {
        async authenticate() { seen.auth++; return typeof auth === 'function' ? auth(state) : auth; },
        async start(sink) { seen.start++; return typeof start === 'function' ? start(state, sink) : start; },
        getLastError() { return '握手失败'; }
      },
      enterDegradedOrGrace(message) { this.degraded.push(message); this.phase = 'degraded'; this.lastError = message; },
      record(message) { this.trace.push(message); },
      notify() { this.notifies++; },
      clearGrace() {},
      openControlStream() {},
      openWorkspaceStream() {},
      openSessionReadingStream() {},
      async refreshSessions() {},
      async loadStaticFacts() {},
      flushOutbox() {},
      clearWaterfalls() {},
      releaseQuestionWaits() {},
      handleForwardedEvent() {}
    });
    return { state, seen };
  };
  const attempt = async (auth, options = {}) => {
    const { state, seen } = make(auth, options.start ?? true);
    const send = options.callback === false ? undefined : value => seen.callbacks.push(value);
    const result = await state.connect(send);
    return { state, seen, result };
  };

  {
    let stream;
    const {state} = await attempt({ok:true}, {start: (_state,sink) => {stream=sink;return false;}});
    const calls = [];
    for (const name of ['openControlStream','openWorkspaceStream','openSessionReadingStream','flushOutbox']) {
      state[name] = () => calls.push(name);
    }
    assert.equal(state.unaryReady,false);
    const ready = () => stream.onReady({clientId:'example',home:'/'});
    ready(); await new Promise(setImmediate);
    assert.equal(state.phase,'live');
    assert.equal(state.unaryReady,true);
    assert.equal(state.lastError,'');
    stream.onEnd('lost');
    assert.equal(state.phase,'degraded');
    ready(); await new Promise(setImmediate);
    assert.equal(state.phase,'live');
    assert.deepEqual(calls,['openControlStream','openWorkspaceStream','openSessionReadingStream','flushOutbox']);
    state.connectionEpoch++;
    stream.onEnd('stale');
    assert.equal(state.phase,'live');
  }
  const rejected = [
    ['HTTP 401', { ok: false, status: 401, reason: 'token 无效或已过期' }],
    ['HTTP 403', { ok: false, status: 403, reason: 'Host 拒绝了该请求（信任栅栏）' }],
    ['missing credentials', { ok: false, status: 0, reason: '未提供 token' }],
    ['missing host credentials', { ok: false, status: 0, reason: '未配置 Host 地址' }],
    ['explicit non-transport zero', { ok: false, status: 0, reason: '无响应但非传输', transportFailure: false }]
  ];
  for (const [label, auth] of rejected) {
    const { state, seen, result } = await attempt(auth);
    assert.equal(result, false, `${label} auth failure returns false`);
    assert.deepEqual(seen.callbacks, [false], `${label} callback false once`);
    assert.equal(state.connecting, false, `${label} clears connecting`);
  }
  {
    const { state, seen, result } = await attempt({ ok: false, status: 0, reason: '无法连接', transportFailure: true });
    assert.equal(result, false, 'network down auth failure returns false');
    assert.deepEqual(seen.callbacks, [true], 'network down callback true once');
    assert.equal(state.connecting, false, 'network down clears connecting');
  }
  {
    const { state, seen, result } = await attempt({ ok: true, status: 200 }, { start: false });
    assert.equal(result, false, 'handshake failure returns false');
    assert.equal(seen.callbacks.length, 0, 'handshake failure no auth callback');
    assert.equal(state.connecting, false, 'handshake failure clears connecting');
  }
  {
    const { state, seen, result } = await attempt({ ok: true, status: 200 }, { start: true });
    assert.equal(result, true, 'successful connect returns true');
    assert.equal(seen.callbacks.length, 0, 'successful connect no auth callback');
    assert.equal(state.phase, 'live', 'successful connect live');
  }
  for (const auth of [
    { ok: false, status: 0, reason: '无法连接', transportFailure: true },
    { ok: false, status: 401, reason: 'token 无效或已过期' }
  ]) {
    const { seen, result } = await attempt(state => {
      state.hostRevision++;
      return auth;
    });
    assert.equal(result, false, 'stale host auth result returns false');
    assert.equal(seen.callbacks.length, 0, 'stale host auth result not notified');
  }
  {
    const { result } = await attempt({ ok: false, status: 401 }, { callback: false });
    assert.equal(result, false, 'missing callback still returns false');
  }
}

function mutateTransport(connect, replacement) {
  const patterns = [
    new RegExp('(?:auth\\.)?transportFailure\\s*===\\s*true', 'g'),
    new RegExp('Boolean\\((?:auth\\.)?transportFailure\\)', 'g'),
    new RegExp('!!(?:auth\\.)?transportFailure', 'g'),
    new RegExp('(?:auth\\.)?transportFailure\\s*\\?\\?\\s*false', 'g')
  ];
  for (const pattern of patterns) {
    const next = connect.replace(pattern, replacement);
    if (next !== connect) { return next; }
  }
  assert.fail('connect transportFailure expression mutation did not apply');
}

const shellSource = read('phone/src/main/ets/mobile/MobileShell.ets');
async function verifyShell(source) {
  const methods = ['cancelHostRetry','scheduleHostRetry','retryHostCurrent','retryInitialHost',
    'connectConfiguredHost','hostIssueLabel'].map(name => block(source,name,true));
  const timers = new Map();
  let serial = 0;
  const Shell = runInNewContext(stripTypeScriptTypes(['class Shell {',...methods,'}', 'Shell'].join('\n')), {
    setTimeout(fn,ms) { timers.set(++serial, {fn,ms}); return serial; },
    clearTimeout(id) { timers.delete(id); }, localized:(_,x)=>x, getContext:()=>({}), $r:id=>id
  });
  function make(replies) {
    const events = [];
    const hub = {
      snapshot: () => ({connected:false}),
      async connect(onFailure) {
        const next = replies.shift();
        events.push(next);
        if (next === 'down' || next === 'denied') onFailure(next==='down');
        return next === 'ok';
      }
    };
    const shell = Object.assign(new Shell(), { hub, active:true, appForegroundActive:true,
      hostRetryMounted:true, connectGeneration:7, activeHostId:'', launchUrl:'local', connectedKey:'local|',
      hostRetryTimer:-1, hostRetryTicket:0, hostRetryCount:0, hostIssue:'', connectBusy:true,
      syncPendingSheet(){}, resolveNativeLaunch(){events.push('ready');}, refreshAccountHeader(){},
      localWorkspacePath:()=>'', selectedWorkspacePath:'', loadHosts: async()=>{},
      sessionInput:{text:'saved', files:['photo']}, homeInput:{text:'saved home'},
      submitHome(){events.push('unexpected send');}, sendDraft(){events.push('unexpected send');} });
    return {shell,events};
  }
  const fire = async () => {
    assert.equal(timers.size,1);
    const [id,timer] = timers.entries().next().value;
    timers.delete(id); timer.fn(); await new Promise(setImmediate);
  };
  {
    const {shell:s,events} = make(['down','down','down','ok']);
    await s.connectConfiguredHost(7,'');
    assert.equal(s.hostIssue,'waiting');
    s.scheduleHostRetry();
    await fire(); await fire();
    assert.equal(timers.size,0,'bounded local retry');
    assert.equal(s.hostIssue,'offline');
    s.retryInitialHost(true); s.retryInitialHost(true);
    await new Promise(setImmediate);
    assert.deepEqual(events,['down','down','down','ok','ready']);
    assert.equal(s.hostIssue,'');
    assert.equal(s.connectBusy,false);
    assert.equal(s.connectGeneration,7);
    assert.deepEqual(s.sessionInput,{text:'saved',files:['photo']});
    assert.equal(s.homeInput.text,'saved home');
  }
  {
    const {shell:s,events} = make(['down','ok']);
    s.appForegroundActive = false;
    await s.connectConfiguredHost(7,'');
    assert.equal(timers.size,0);
    s.appForegroundActive = true; s.scheduleHostRetry();
    await fire();
    assert.deepEqual(events,['down','ok','ready']);
  }
  for(const [reply,host,issue] of [['denied','','auth'],['down','remote','offline'],['socket','','link']]) {
    const {shell:s} = make([reply]);
    s.activeHostId = host; s.connectedKey = 'local|'+host;
    await s.connectConfiguredHost(7,host);
    assert.equal(s.hostIssue,issue);
    assert.equal(timers.size,0);
  }
  for(const change of [{connectGeneration:8},{activeHostId:'remote'},{launchUrl:'changed'},
    {hostRetryMounted:false},{active:false},{connectBusy:true},{appForegroundActive:false}]) {
    const {shell:s,events}=make(['down','ok']);
    await s.connectConfiguredHost(7,'');
    Object.assign(s,change);
    await fire(); assert.deepEqual(events,['down'],'stale retry');
  }
  assert.ok(block(source,'onForegroundActiveChanged',true).includes('this.scheduleHostRetry()'));
  assert.ok(block(source,'SessionsTab',true).includes('this.StatusHint()'));
  assert.ok(block(source,'HostRecovery',true).includes('this.retryInitialHost(true)'));
  assert.ok(!block(source,'SessionsEmptyCard',true).includes('lastError'));
}
await verifyShell(shellSource);

const authSource = read(authPath);
const hubSource = read(hubPath);
await verifyAuth(authSource);
await verifyHub(hubSource);

if (process.argv.includes('--self-test')) {
  await assert.rejects(verifyShell(shellSource.replace('this.hostRetryCount < 2', 'true')), assert.AssertionError);
  await assert.rejects(verifyShell(shellSource.replace('this.hostRetryMounted && this.active','this.active')), assert.AssertionError);
  await assert.rejects(verifyHub(hubSource.replace('awaitingRecovery = true;', 'awaitingRecovery = false;')), assert.AssertionError);
  {
    const mutated = authSource.replace(/transportFailure\?\s*:\s*boolean\s*;?/, '');
    assert.notEqual(mutated, authSource, 'interface mutation applies');
    await assert.rejects(verifyAuth(mutated), /AuthOutcome\.transportFailure/);
  }
  {
    const candidates = [
      { re: /transportFailure\s*:\s*true/g, to: 'transportFailure: false' },
      { re: /transportFailure\s*:\s*!outcome\.responded/g, to: 'transportFailure: false' },
      { re: /transportFailure\s*:\s*!responded/g, to: 'transportFailure: false' }
    ];
    let mutated;
    for (const candidate of candidates) {
      const next = authSource.replace(candidate.re, candidate.to);
      if (next !== authSource) { mutated = next; break; }
    }
    assert.ok(mutated, 'exchange transportFailure mutation applies');
    await assert.rejects(verifyAuth(mutated), /no HTTP response transportFailure true/);
  }
  {
    const mutated = authSource.replace(/(status:\s*401,\s*)/, '$1transportFailure: true, ');
    assert.notEqual(mutated, authSource, '401 branch mutation applies');
    await assert.rejects(verifyAuth(mutated), /HTTP 401 is not transport failure/);
  }
  {
    const mutated = hubSource.replace(/onAuthFailure\?/, 'onAuthFailure');
    assert.notEqual(mutated, hubSource, 'callback signature mutation applies');
    await assert.rejects(verifyHub(mutated), /onAuthFailure/);
  }
  const connect = block(hubSource, 'connect', true);
  {
    const mutatedConnect = mutateTransport(connect, 'true');
    await assert.rejects(verifyHub(hubSource.replace(connect, mutatedConnect)), /HTTP 401/);
  }
  {
    const mutatedConnect = mutateTransport(connect, 'false');
    await assert.rejects(verifyHub(hubSource.replace(connect, mutatedConnect)), /network down/);
  }
  {
    const callPattern = /onAuthFailure(?:\?\.)?\([^;]*?\)/;
    assert.match(connect, callPattern, 'auth callback call present');
    const mutatedConnect = connect.replace(callPattern, match => `${match}; ${match}`);
    assert.notEqual(mutatedConnect, connect, 'duplicate callback mutation applies');
    await assert.rejects(verifyHub(hubSource.replace(connect, mutatedConnect)), /callback false once/);
  }
  {
    const startedPattern = /if\s*\(\s*!started\s*\)\s*\{/;
    assert.match(connect, startedPattern, 'handshake branch present');
    const mutatedConnect = connect.replace(startedPattern,
      match => `${match} if (onAuthFailure !== undefined) { onAuthFailure(false); }`);
    assert.notEqual(mutatedConnect, connect, 'handshake mutation applies');
    await assert.rejects(verifyHub(hubSource.replace(connect, mutatedConnect)), /handshake failure/);
  }
  {
    const stalePattern = /if\s*\(\s*!current\(\)\s*\)\s*\{\s*return false;\s*\}/;
    assert.match(connect, stalePattern, 'stale host guard present');
    const mutatedConnect = connect.replace(stalePattern, 'if (false) { return false; }');
    assert.notEqual(mutatedConnect, connect, 'stale host mutation applies');
    await assert.rejects(verifyHub(hubSource.replace(connect, mutatedConnect)), /stale host/);
  }
}
console.log('PASS auth recovery: exchange transportFailure only without HTTP response; connect auth callback once/type/stale isolation');
