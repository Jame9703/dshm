#!/usr/bin/env node
// Exercise production stream methods and the mobile terminal client against an
// in-memory, synthetic Host. No device, socket, shell or real command is used.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import { setImmediate as settle } from 'node:timers/promises';

const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8');
const mobile = 'phone/src/main/ets/mobile/';
const connection = 'connection/src/main/ets/protocol/';
const client = read(mobile + 'MobileTerminalClient.ets');
const ansi = read(mobile + 'MobileAnsi.ets');
const panel = read(mobile + 'MobileTerminalPanel.ets');
const resources = JSON.parse(read('phone/src/main/resources/base/element/mobile_terminal.json')).string.concat(
  JSON.parse(read('phone/src/main/resources/base/element/mobile_turn.json')).string.filter(row => row.name === 'chat_quote'),
  JSON.parse(read('phone/src/main/resources/base/element/chat_activity.json')).string.filter(row => row.name.startsWith('chat_link_open_')));
const table = read('dshcompat/src/main/ets/Endpoints.ets');
const transport = read(connection + 'Connection.ets');
const mux = read(connection + 'RemoteMux.ets');
const method = (text, name) => {
  const match = text.match(new RegExp('^  (?:async )?' + name + '\\([\\s\\S]*?^  \\}', 'm'));
  assert.ok(match, 'missing ' + name);
  return match[0];
};

function source(clientSource, muxSource) {
  const methods = ['open', 'sendItem', 'cancel'].map(n => method(muxSource, n));
  const stream = ['openStream', 'openDuplexStream'].map(n => method(transport, n));
  const ansiSource = ansi.replace(/^[ \t]*import\b.*$/gm, '').replace(/^[ \t]*export\s+/gm, '');
  const helper = clientSource.indexOf('function validSandboxMode');
  const helperEnd = clientSource.indexOf('export class AgentTerminalSource', helper);
  const helperSource = helper >= 0 && helperEnd > helper ? clientSource.slice(helper, helperEnd) : '';
  const code = [
    'class Mux {', ...methods, '}',
    'class Link {', ...stream, '}',
    read(mobile+'MobileSecretDisplay.ets').replaceAll('export ', ''),
    ansiSource,
    helperSource,
    clientSource.slice(clientSource.indexOf('const OUTPUT_LIMIT:')).replace('export class ', 'class '),
    '({ Mux, Link, MobileTerminalClient })'
  ].join('\n');
  return stripTypeScriptTypes(code);
}

function mock(code, firstId = 'new-terminal') {
  const timers = new Map(), messages = [], calls = [];
  let serial = 0;
  let nextUuid = firstId;
  const uuids = new Set();
  const observed = new Set();
  const state = { revision: 1, session: 'S', host: 'host', online: true, closeFails: false, renameFails: false };
  const order = [];
  const cleanupEntries = new Map(), cleanupActive = new Set(), cleanupCalls = { begin: [], finish: [], retry: [] };
  const cleanup = {
    open() {},
    subscribe() { return () => {}; },
    count(host, session) {
      let n = 0;
      for (const entry of cleanupEntries.values()) {
        if (entry.host === host && entry.session === session && !cleanupActive.has(entry.key)) n++;
      }
      return n;
    },
    begin(host, session, id) {
      const key = host + '\u0000' + session + '\u0000' + id;
      order.push('begin');
      cleanupCalls.begin.push({ host, session, id });
      cleanupEntries.set(key, { key, host, session, id });
      cleanupActive.add(key);
    },
    finish(host, session, id, done) {
      const key = host + '\u0000' + session + '\u0000' + id;
      order.push('finish');
      cleanupCalls.finish.push({ host, session, id, done });
      cleanupActive.delete(key);
      if (done) cleanupEntries.delete(key);
    },
    async retry(host, session, send) {
      cleanupCalls.retry.push({ host, session });
      const ids = [...cleanupEntries.values()].filter(entry => entry.host === host && entry.session === session);
      for (const entry of ids) {
        if (cleanupActive.has(entry.key)) continue;
        cleanupActive.add(entry.key);
        let done = false;
        try { done = await send(entry.id); } catch { done = false; }
        cleanupActive.delete(entry.key);
        if (done) cleanupEntries.delete(entry.key);
      }
    }
  };
  const hub = {
    terminalConnection: () => state.connection ?? link, terminalHostRevision: () => state.revision,
    snapshot: () => ({ connected: state.online, selectedSessionId: state.session })
  };
  const field = (obj, key) => obj?.[key];
  const { Mux, Link, MobileTerminalClient } = runInNewContext(code, {
    stringifyJson: JSON.stringify, parseJson: JSON.parse,
    getString: field, getBoolean: field, getNumber: field, getRecord: field,
    terminalCleanup: cleanup,
    randomId: () => 'stream-' + ++serial,
    randomUuid: () => { uuids.add(nextUuid); return nextUuid; },
    SessionHub: { shared: () => hub }, MuxState: { OPEN: 'open' },
    KEY_ACTIVE_HOST_ID: 'host', AppStorage: { get: () => state.host },
    util: { TextEncoder: class { encodeInto(s) { return Buffer.from(s); } } },
    setTimeout(fn, ms) { timers.set(++serial, { fn, ms }); return serial; },
    clearTimeout(id) { timers.delete(id); },
    buildArgs(endpoint, args) {
      const contract = table.split('#' + endpoint + "'")[1]?.split('}')[0];
      assert.ok(contract?.includes('shape: ArgsShape.NAMED'), endpoint);
      const params = contract.match(/params: \[([^\]]*)\]/)[1].replaceAll("'", '').split(', ');
      assert.deepEqual(Object.keys(args).sort(), params.sort());
      return args;
    }
  });
  const socket = { async send(text) { messages.push(JSON.parse(text)); return true; } };
  const carrier = Object.assign(new Mux(), { socket, state: 'open', streams: new Map(), isOpen: () => true });
  const infoFor = (id, extra = {}) => ({ id, state: 'running', origin: 'user', cwd: '/example', ...extra });
  const info = infoFor(firstId);
  const link = Object.assign(new Link(), {
    mux: carrier,
    async call(endpoint, args, options) {
      calls.push({ endpoint, args, options });
      assert.equal(options.allowAuthRetry, false);
      assert.equal(args.agentId, 'S');
      if (endpoint === 'terminal/shells') return { ok: true, value: state.shells };
      if (endpoint === 'terminal/environment') return { ok: true, value: { cwd: '/example',
        maxInputBytes: state.maxInputBytes ?? 48, maxBufferedBytes: 4096, maxCols: 70, maxRows: 20,
        ...(state.scrollback === undefined ? {} : { scrollback: state.scrollback }) } };
      if (endpoint === 'terminal/create') {
        assert.ok(uuids.has(args.request.id), 'create must use a client-generated terminal id');
        assert.deepEqual(JSON.parse(JSON.stringify(args.request)), { id: args.request.id, cols: 70, rows: 20, ...state.grid, ...(state.path ? {shellPath: state.path} : {}) });
        return state.creation ?? { ok: true, value: infoFor(args.request.id) };
      }
      if (endpoint === 'terminal/rename') {
        assert.ok(uuids.has(args.id) || observed.has(args.id), 'rename must target a known terminal');
        assert.equal(typeof args.title, 'string');
        if (state.renameBefore) await state.renameBefore(args);
        if (state.renameThrows) throw new Error('rename rejected');
        return { ok: !state.renameFails };
      }
      if (endpoint === 'terminal/handBack') {
        assert.equal(typeof args.confirmed, 'boolean', 'handBack requires explicit boolean confirmation');
        if (state.handBackBefore) await state.handBackBefore(args);
        if (state.handBackThrows) throw new Error('handBack rejected');
        return state.handBackResult ?? { ok: true, value: 'returned' };
      }
      assert.equal(endpoint, 'terminal/close');
      assert.ok(uuids.has(args.id), 'close must target a created terminal');
      order.push('close');
      if (state.closeNotFound) return { ok: false, error: { code: 'session/not-found' } };
      if (state.closeFailIds?.has(args.id)) return { ok: false };
      return { ok: !state.closeFails };
    }
  });
  const createClient = (id, sessionId = 'S') => {
    nextUuid = id;
    return new MobileTerminalClient(sessionId, 'host', () => {});
  };
  const terminal = createClient(firstId);
  const observe = (agentId, sessionId = 'S', hostId = 'host') => {
    observed.add(agentId);
    return new MobileTerminalClient(sessionId, hostId, () => {}, agentId);
  };
  const spawn = (id, sessionId = 'S') => createClient(id, sessionId);
  const inputs = () => messages.filter(m => m.type === 'item');
  const closes = () => calls.filter(c => c.endpoint === 'terminal/close');
  const renames = () => calls.filter(c => c.endpoint === 'terminal/rename');
  const handBacks = () => calls.filter(c => c.endpoint === 'terminal/handBack');
  const creates = () => calls.filter(c => c.endpoint === 'terminal/create');
  const openTerminal = async (target, terminalInfo, shell) => {
    const before = messages.length;
    await target.open(shell);
    assert.equal(messages.length, before + 1);
    const holdFrame = messages[before];
    assert.equal(holdFrame.endpoint, 'terminal/retain');
    assert.deepEqual(holdFrame.payload.args, { sessionId: 'S', id: terminalInfo.id });
    const hold = carrier.streams.get(holdFrame.streamId).sink;
    hold.onItem({ type: 'retained' });
    assert.equal(messages.length, before + 2);
    const attachFrame = messages[before + 1];
    assert.equal(attachFrame.endpoint, 'terminal/attach');
    assert.deepEqual(attachFrame.payload.args, { agentId: 'S', id: terminalInfo.id });
    return { sink: carrier.streams.get(attachFrame.streamId).sink, holdId: holdFrame.streamId,
      attachId: attachFrame.streamId };
  };
  const open = async () => {
    assert.equal(calls.length + messages.length, 0, 'no automatic opening');
    const opened = await openTerminal(terminal, info);
    assert.equal(inputs().length, 0, 'opening never sends shell input');
    return opened.sink;
  };
  const baseline = { type: 'snapshot', sequence: 40, screen: '$ ', writable: true, info };
  return { terminal, spawn, observe, open, openTerminal, baseline, info, infoFor, state, carrier, messages, inputs, closes,
    renames, handBacks, creates, calls, timers, order, cleanup, cleanupCalls, MobileTerminalClient };
}

async function verify(clientSource, muxSource) {
  const code = source(clientSource, muxSource);
  const phaseOf = client => client.phase ?? client.status;
  const unpackScript = (data, shell) => {
    assert.ok(data.endsWith('\r'), 'script write ends with one CR');
    const body = data.slice(0, -1);
    assert.equal(/[\x00-\x1f\x7f]/.test(body), false, 'packed script is one line');
    const prefix = '/bin/' + shell + " -c $'";
    assert.ok(body.startsWith(prefix), 'ANSI-C shell wrapper');
    assert.ok(body.endsWith("'"), 'script is one quoted argument');
    const inner = body.slice(prefix.length, -1);
    let text = '';
    for (let i = 0; i < inner.length; i++) {
      const ch = inner.charAt(i);
      assert.notEqual(ch, "'", 'unescaped single quote splits the script argument');
      if (ch !== '\\') { text += ch; continue; }
      const next = inner.charAt(++i);
      assert.ok(next.length > 0, 'dangling ANSI-C escape');
      if (next === 'n') text += '\n';
      else if (next === 'r') text += '\r';
      else if (next === 't') text += '\t';
      else if (next === '\\') text += '\\';
      else if (next === "'") text += "'";
      else if (next === '"') text += '"';
      else assert.fail('unexpected ANSI-C escape');
    }
    return text;
  };
  {
    const { terminal, carrier, messages, inputs, closes, open, baseline, timers } = mock(code);
    const sink = await open();
    sink.onItem(baseline);
    assert.equal(terminal.writable, true);
    await terminal.send('dummy');
    await terminal.send('second');
    assert.deepEqual(inputs(), [{ type: 'item', streamId: messages[1].streamId,
      value: { type: 'write', sequence: 1, data: 'dummy\r', typed: true } }], 'input wire or outstanding ACK');
    sink.onItem({ type: 'ack', sequence: 1 });
    assert.equal(terminal.acknowledged, 1);
    sink.onItem({ type: 'output', sequence: 41, data: 'dummy\r\n\x1b[3' });
    sink.onItem({ type: 'output', sequence: 42, data: '2m第一行\x1b[0m\r\n第二行\x1b]8;;hidden' });
    sink.onItem({ type: 'output', sequence: 43, data: '\x07\n$ ' });
    assert.equal(terminal.transcript(), '$ dummy\n第一行\n第二行\n$ ');
    await terminal.send('one\ntwo');
    await terminal.send('中'.repeat(17));
    assert.equal(inputs().length, 1, 'reject control characters and oversize UTF-8');
    await terminal.send('more');
    assert.equal(inputs()[1].value.sequence, 2);
    sink.onItem({ type: 'ack', sequence: 2, refusal: 'read-only' });
    assert.equal(terminal.writable, false);
    assert.equal(terminal.acknowledged, 1);
    await terminal.send('refused');
    assert.equal(inputs().length, 2);
    const stream = terminal.stream;
    await terminal.stop();
    await terminal.stop();
    assert.equal(closes().length, 1, 'close once');
    assert.equal(messages.filter(m => m.type === 'cancel').length, 2);
    assert.equal(carrier.streams.size + timers.size, 0);
    assert.equal(await stream.send({}), false, 'no writes on closed stream');
  }
  for (const change of ['session', 'revision', 'host']) {
    const { terminal, state, open, baseline, inputs, closes } = mock(code);
    const sink = await open();
    sink.onItem(baseline);
    state[change] = change === 'revision' ? 2 : 'other';
    await terminal.send('stale');
    assert.equal(inputs().length, 0, 'stale target');
    sink.onItem({ type: 'output', sequence: 41, data: 'late' });
    await settle();
    assert.equal(terminal.transcript(), '$ ', 'stale output');
    assert.equal(closes().length, change === 'session' ? 1 : 0, 'do not close across hosts');
  }
  {
    // Consecutive lost receipts stay individually confirmed; only an explicit confirmed resend clears one.
    const { terminal, open, baseline, inputs, carrier } = mock(code);
    let sink = await open();
    sink.onItem(baseline);
    await terminal.send('one');
    sink.onError('carrier/closed', 'drop-1');
    await settle();
    assert.equal(terminal.status, 'unconfirmed');
    assert.ok(terminal.needsResendConfirmation('one'));
    terminal.reconnect();
    let attach = [...carrier.streams.values()].at(-1).sink;
    attach.onItem({ ...baseline, sequence: 81, screen: '$ ' });
    assert.equal(inputs().length, 1, 'reconnect does not replay');
    await terminal.send('three');
    assert.equal(inputs().length, 2);
    attach.onError('carrier/closed', 'drop-2');
    await settle();
    assert.equal(terminal.status, 'unconfirmed');
    assert.ok(terminal.needsResendConfirmation('one'), 'first lost receipt survives a later loss');
    assert.ok(terminal.needsResendConfirmation('three'), 'latest lost receipt recorded too');
    assert.ok(!terminal.needsResendConfirmation('two'));
    terminal.reconnect();
    attach = [...carrier.streams.values()].at(-1).sink;
    attach.onItem({ ...baseline, sequence: 121, screen: '$ ' });
    assert.equal(inputs().length, 2, 'still no automatic replay');
    await terminal.send('two');
    attach.onItem({ type: 'ack', sequence: 1 });
    assert.ok(terminal.needsResendConfirmation('one') && terminal.needsResendConfirmation('three'),
      'ack of another line clears nothing');
    await terminal.send('one');
    attach.onItem({ type: 'ack', sequence: 2 });
    assert.equal(terminal.needsResendConfirmation('one'), false);
    assert.ok(terminal.needsResendConfirmation('three'), 'confirming one line keeps the others');
    await terminal.send('three');
    attach.onItem({ type: 'ack', sequence: 3 });
    assert.equal(terminal.needsResendConfirmation('three'), false);
    assert.equal(terminal.needsResendConfirmation('one'), false);
    await terminal.send('four');
    attach.onError('carrier/closed', 'drop-3');
    await settle();
    assert.ok(terminal.needsResendConfirmation('four'));
    await terminal.stop();
    assert.equal(terminal.needsResendConfirmation('four'), false, 'stop clears uncertain receipts');
    assert.equal(inputs().length, 6);
  }
  {
    const { terminal, state, open, baseline, inputs, closes } = mock(code);
    const sink = await open();
    sink.onItem({ ...baseline, inputWindow: { maxBytes: 64, frameOverheadBytes: 32 } });
    await terminal.send('one');
    assert.equal(inputs().length, 0, 'respect encoded frame limit including carrier overhead');
    sink.onItem({ type: 'output', sequence: 41, data: 'x'.repeat(30000) + 'end' });
    assert.ok(terminal.transcript().length < 30000 && terminal.transcript().endsWith('end'));
    state.closeFails = true;
    await terminal.stop();
    assert.equal(terminal.status, 'closeFailed');
    state.closeFails = false;
    await terminal.stop();
    assert.equal(terminal.status, 'closed');
    assert.equal(closes().length, 2);
  }
  {
    const { terminal, state, open, baseline, closes, cleanup, cleanupCalls, order, info, MobileTerminalClient } = mock(code);
    const sink = await open();
    sink.onItem(baseline);
    state.closeFails = true;
    await terminal.stop();
    assert.equal(terminal.status, 'closeFailed');
    assert.equal(closes().length, 1);
    assert.deepEqual(JSON.parse(JSON.stringify(cleanupCalls.begin.at(-1))), { host: 'host', session: 'S', id: info.id });
    assert.deepEqual(cleanupCalls.finish.map(c => c.done), [false], 'failed close remains pending');
    assert.deepEqual(order, ['begin', 'close', 'finish'], 'register before close, finish after');
    assert.equal(cleanup.count('host', 'S'), 1, 'failed close stays retryable');
    state.closeFails = false;
    await terminal.stop();
    assert.equal(terminal.status, 'closed');
    assert.equal(closes().length, 2);
    assert.equal(cleanupCalls.finish.at(-1).done, true);
    assert.equal(cleanup.count('host', 'S'), 0, 'confirmed close clears cleanup');
    await MobileTerminalClient.retryClosures('host', 'S');
    assert.equal(closes().length, 2, 'cleared cleanup sends nothing');
    assert.equal(cleanupCalls.retry.at(-1).host, 'host');
    assert.equal(cleanupCalls.retry.at(-1).session, 'S');
  }
  {
    const { terminal, state, open, baseline, closes, cleanup, calls, info, MobileTerminalClient } = mock(code);
    const sink = await open();
    sink.onItem(baseline);
    state.closeFails = true;
    await terminal.stop();
    assert.equal(cleanup.count('host', 'S'), 1);
    state.closeFails = false;
    const beforeCalls = calls.length;
    const beforeCloses = closes().length;
    await MobileTerminalClient.retryClosures('host', 'S');
    assert.equal(closes().length, beforeCloses + 1, 'retry resends close for pending manual terminal');
    assert.deepEqual(JSON.parse(JSON.stringify(closes().at(-1).args)), { agentId: 'S', id: info.id });
    assert.deepEqual(calls.slice(beforeCalls).map(c => c.endpoint), ['terminal/close'], 'retry sends only close');
    assert.equal(cleanup.count('host', 'S'), 0, 'confirmed retry clears cleanup');
  }
  {
    const { terminal, state, open, baseline, closes, cleanup, cleanupCalls, info } = mock(code);
    const sink = await open();
    sink.onItem(baseline);
    state.closeNotFound = true;
    await terminal.stop();
    assert.equal(terminal.status, 'closed', 'session/not-found confirms close');
    assert.equal(terminal.allocated, false);
    assert.equal(closes().length, 1);
    assert.equal(cleanupCalls.finish.at(-1).done, true);
    assert.equal(cleanupCalls.begin.at(-1).id, info.id);
    assert.equal(cleanup.count('host', 'S'), 0);
  }
  {
    const { terminal, state, open, baseline, closes, cleanup, info, MobileTerminalClient } = mock(code);
    const sink = await open();
    sink.onItem(baseline);
    state.closeFails = true;
    await terminal.stop();
    assert.equal(cleanup.count('host', 'S'), 1);
    state.closeFails = false;
    state.closeNotFound = true;
    const before = closes().length;
    await MobileTerminalClient.retryClosures('host', 'S');
    assert.equal(closes().length, before + 1);
    assert.deepEqual(JSON.parse(JSON.stringify(closes().at(-1).args)), { agentId: 'S', id: info.id });
    assert.equal(cleanup.count('host', 'S'), 0, 'session/not-found completes retry cleanup');
  }
  for (const change of ['host', 'session', 'online']) {
    const { terminal, state, open, baseline, closes, cleanup, MobileTerminalClient } = mock(code);
    const sink = await open();
    sink.onItem(baseline);
    state.closeFails = true;
    await terminal.stop();
    const before = closes().length;
    state.closeFails = false;
    state[change] = change === 'online' ? false : 'other';
    await MobileTerminalClient.retryClosures('host', 'S');
    assert.equal(closes().length, before, 'retry guard blocks ' + change);
    assert.equal(cleanup.count('host', 'S'), 1, 'retry guard keeps pending cleanup: ' + change);
  }
  for (const change of ['host', 'session', 'online', 'revision', 'connection']) {
    const { terminal, state, open, baseline, closes, cleanup, info, MobileTerminalClient } = mock(code);
    const sink = await open();
    sink.onItem(baseline);
    state.closeFails = true;
    await terminal.stop();
    const before = closes().length;
    state.closeFails = false;
    let send;
    cleanup.retry = async (host, session, sender) => { send = sender; };
    await MobileTerminalClient.retryClosures('host', 'S');
    assert.equal(typeof send, 'function', 'retryClosures supplies sender');
    if (change === 'host') state.host = 'other';
    if (change === 'session') state.session = 'other';
    if (change === 'online') state.online = false;
    if (change === 'revision') state.revision = 2;
    if (change === 'connection') state.connection = { call() { throw new Error('stale connection'); } };
    assert.equal(await send(info.id), false, 'live guard rejects stale retry: ' + change);
    assert.equal(closes().length, before, 'live guard sends no close: ' + change);
    assert.equal(cleanup.count('host', 'S'), 1, 'live guard retains cleanup: ' + change);
  }
  {
    const { observe, openTerminal, infoFor, closes, cleanupCalls } = mock(code);
    const agentId = 'agent-cleanup';
    const agent = observe(agentId);
    const agentInfo = infoFor(agentId, { origin: 'agent', control: 'agent' });
    await openTerminal(agent, agentInfo);
    await agent.stop();
    assert.equal(closes().length, 0, 'agent terminal stop never closes');
    assert.equal(cleanupCalls.begin.length, 0, 'agent terminal never registered');
    assert.equal(cleanupCalls.finish.length, 0, 'agent terminal never finished cleanup');
  }
  {
    const { terminal, state, calls, closes, messages, info } = mock(code);
    const pending = Promise.withResolvers();
    state.creation = pending.promise;
    const opening = terminal.open();
    await settle();
    assert.equal(calls.at(-1).endpoint, 'terminal/create');
    await terminal.stop();
    pending.resolve({ ok: true, value: info });
    await opening;
    assert.equal(closes().length, 1, 'release pending creation');
    assert.equal(messages.length, 0);
  }
  for (const fault of ['sequence', 'deadline', 'disconnect', 'readonly', 'ownership']) {
    const { terminal, open, baseline, inputs, closes, timers, carrier } = mock(code);
    const sink = await open();
    if (fault === 'ownership') {
      sink.onItem({ ...baseline, info: { ...baseline.info, origin: 'agent' } });
    } else {
      sink.onItem({ ...baseline, writable: fault !== 'readonly' });
    }
    await terminal.send('one');
    if (fault === 'sequence') sink.onItem({ type: 'output', sequence: 42, data: 'gap' });
    if (fault === 'disconnect') sink.onError('carrier/closed', 'ignored');
    if (fault === 'deadline') [...timers.values()].find(t => t.ms === 15000).fn();
    if (fault === 'readonly') await terminal.stop();
    await settle();
    assert.equal(inputs().length, ['readonly', 'ownership'].includes(fault) ? 0 : 1, 'no unsafe write or replay');
    assert.notEqual(phaseOf(terminal), 'exited', 'fault is not a natural exit: ' + fault);
    assert.equal(terminal.exitCode, undefined, 'fault carries no exit code: ' + fault);
    if (['sequence','deadline','disconnect'].includes(fault)) {
      assert.equal(terminal.status,'unconfirmed','pending input remains uncertain');
      assert.equal(closes().length,0,'stream loss must not kill the PTY');
      assert.equal(terminal.transcript(), '$ ');
      assert.equal(terminal.historyCount(), 0, 'not recorded before ack');
      terminal.reconnect();
      const attach = [...carrier.streams.values()].at(-1).sink;
      sink.onItem({type:'ack',sequence:1});
      sink.onEnd();
      assert.equal(terminal.acknowledged,0);
      attach.onItem({...baseline,sequence:81,screen:'$ one done\n$ '});
      assert.equal(terminal.transcript(),'$ one done\n$ ','replace baseline without duplication');
      assert.equal(inputs().length,1,'reconnect never resends');
      assert.ok(terminal.needsResendConfirmation('one'));
      assert.ok(!terminal.needsResendConfirmation('two'));
      await terminal.send('two');
      assert.equal(inputs().length,2);
      attach.onItem({type:'ack',sequence:1});
      assert.equal(terminal.status,'ready');
      assert.equal(terminal.historyUp(''),'two');
      assert.ok(terminal.needsResendConfirmation('one'));
      await terminal.send('one');
      attach.onItem({type:'ack',sequence:2});
      assert.equal(terminal.needsResendConfirmation('one'),false);
      await terminal.stop();
    }
    assert.equal(closes().length, 1);
    assert.equal(carrier.streams.size, 0);
  }
  {
    const {terminal,open,baseline,messages,carrier,inputs}=mock(code);
    const old=await open();
    old.onItem({...baseline,writable:false,screen:'obsolete'});
    assert.equal(terminal.matchesTerminal(baseline.info.id),true);
    assert.equal(terminal.matchesTerminal('other'),false);
    const previous=terminal.screenVersion;
    terminal.reconnect();
    const fresh=carrier.streams.get(messages.at(-1).streamId).sink;
    // Snapshot shape emitted by xterm-addon-serialize with both buffers active.
    fresh.onItem({...baseline,screen:'normal123\x1b[?1049h\x1b[H\x1b[31mRED\r\n\x1b[0mSECOND'});
    assert.equal(terminal.transcript(),'RED\nSECOND');
    assert.ok(terminal.screenVersion>previous);
    const alternate=terminal.screenVersion;
    old.onItem({type:'output',sequence:41,data:'stale'});
    fresh.onItem({type:'output',sequence:41,data:'\x1b[?10'});
    fresh.onItem({type:'output',sequence:42,data:'49l!'});
    assert.equal(terminal.transcript(),'normal123!');
    assert.ok(terminal.screenVersion>alternate);
    assert.equal(inputs().length,0);
    await terminal.stop();
  }
  {
    const {terminal,open,baseline,messages,carrier,creates,closes,inputs,state}=mock(code);
    const old=await open();
    old.onItem({...baseline,writable:false});
    const originalHold=carrier.streams.get(messages[0].streamId).sink;
    terminal.reconnect();
    terminal.reconnect();
    assert.equal(messages.filter(m=>m.endpoint==='terminal/attach').length,2,'one attach per click');
    const attach=messages.at(-1);
    assert.deepEqual(attach.payload.args,{agentId:'S',id:baseline.info.id});
    const fresh=carrier.streams.get(attach.streamId).sink;
    fresh.onItem({...baseline,screen:'restored'});
    old.onError('stale','ignored');
    assert.equal(terminal.writable,true);
    await terminal.send('new');
    terminal.reconnect();
    assert.equal(terminal.pending,true);
    fresh.onItem({type:'ack',sequence:1});
    originalHold.onEnd();
    assert.equal(terminal.status,'disconnected');
    assert.equal(terminal.transcript(),'restored');
    assert.equal(closes().length,0);
    const count=messages.length;
    state.session='other';
    terminal.reconnect();
    assert.equal(messages.length,count);
    state.session='S';
    terminal.reconnect();
    assert.equal(messages.at(-1).endpoint,'terminal/retain');
    carrier.streams.get(messages.at(-1).streamId).sink.onItem({type:'retained'});
    assert.equal(messages.at(-1).endpoint,'terminal/attach');
    const again=carrier.streams.get(messages.at(-1).streamId).sink;
    again.onItem(baseline);
    originalHold.onEnd();
    await terminal.send('next');
    again.onItem({type:'ack',sequence:1});
    assert.equal(terminal.acknowledged,2,'ack changes across sequence restart');
    assert.equal(inputs().length,2);
    assert.equal(creates().length,1,'must not create a new shell on reconnect');
    await terminal.stop();
    assert.equal(closes().length,1);
  }
  {
    const { terminal, messages, inputs, open, baseline } = mock(code);
    const sink = await open();
    sink.onItem(baseline);
    let outSeq = 40;
    const output = data => sink.onItem({ type: 'output', sequence: ++outSeq, data });
    const sent = async line => {
      const before = inputs().length;
      await terminal.send(line);
      assert.equal(inputs().length, before + 1);
      sink.onItem({ type: 'ack', sequence: terminal.inputSequence });
      assert.equal(terminal.pending, false);
    };
    await sent('ls');
    assert.equal(terminal.historyCount(), 1, 'record accepted command after ack');
    await sent('ls');
    assert.equal(terminal.historyCount(), 1, 'dedupe consecutive duplicate');
    await sent('pwd');
    assert.equal(terminal.historyCount(), 2);
    await terminal.send('unacked');
    assert.equal(terminal.historyCount(), 2, 'not recorded before ack');
    sink.onItem({ type: 'ack', sequence: terminal.inputSequence });
    assert.equal(terminal.historyCount(), 3);
    const sentBefore = inputs().length;
    assert.equal(terminal.browsingHistory(), false);
    assert.equal(terminal.historyUp('draft'), 'unacked');
    assert.equal(terminal.historyUp('ignored'), 'pwd');
    assert.equal(terminal.historyUp(''), 'ls');
    assert.equal(terminal.historyUp(''), undefined, 'stay at oldest');
    assert.equal(terminal.historyDown(), 'pwd');
    assert.equal(terminal.historyDown(), 'unacked');
    assert.equal(terminal.browsingHistory(), true);
    assert.equal(terminal.historyDown(), 'draft', 'restore unsent draft at end');
    assert.equal(terminal.browsingHistory(), false);
    assert.equal(terminal.historyDown(), undefined, 'no downward beyond newest');
    assert.equal(inputs().length, sentBefore, 'history navigation never sends');
    output('hello\r\n');
    assert.equal(terminal.transcript(), '$ hello\n');
    const wireBefore = messages.length;
    const ackBefore = terminal.acknowledged;
    assert.equal(terminal.historyUp('keep'), 'unacked');
    terminal.clearScreen();
    assert.equal(terminal.transcript(), '', 'clear only local display buffer');
    assert.equal(messages.length, wireBefore, 'clear sends nothing');
    assert.equal(terminal.historyCount(), 3);
    assert.equal(terminal.acknowledged, ackBefore);
    assert.equal(terminal.browsingHistory(), true, 'clear keeps navigation state');
    assert.equal(terminal.historyDown(), 'keep', 'clear keeps current input and draft');
    output('again\n');
    assert.equal(terminal.transcript(), 'again\n', 'output continues after clear');
    for (let i = 0; i < 25; i++) await sent('cmd-' + i);
    assert.equal(terminal.historyCount(), 20, 'history cap');
    const walked = [];
    for (let item = terminal.historyUp(''); item !== undefined; item = terminal.historyUp('')) walked.push(item);
    assert.equal(walked.length, 20);
    assert.equal(walked[0], 'cmd-24');
    assert.equal(walked.at(-1), 'cmd-5');
    for (let i = 0; i < 25; i++) terminal.historyDown();
    assert.equal(terminal.browsingHistory(), false);
    await terminal.send('nope');
    sink.onItem({ type: 'ack', sequence: terminal.inputSequence, refusal: 'read-only' });
    assert.equal(terminal.historyCount(), 20, 'refusal not recorded');
    await terminal.stop();
    assert.equal(terminal.historyCount(), 0, 'stop clears history');
    assert.equal(terminal.browsingHistory(), false);
    assert.equal(terminal.historyUp('x'), undefined, 'no history after close');
  }
  {
    const { terminal, state, open, baseline } = mock(code);
    const sink = await open();
    sink.onItem(baseline);
    await terminal.send('remembered');
    sink.onItem({ type: 'ack', sequence: 1 });
    assert.equal(terminal.historyCount(), 1);
    state.session = 'other';
    sink.onItem({ type: 'output', sequence: 41, data: 'late' });
    await settle();
    assert.equal(terminal.historyCount(), 0, 'target change clears history');
  }
  {
    const { terminal, carrier, messages, inputs, calls, renames, open, baseline, state, info } = mock(code);
    assert.equal(await terminal.rename('before-open'), false, 'rename before create rejected');
    assert.equal(renames().length, 0, 'uncreated terminal sends no rename');
    const sink = await open();
    sink.onItem(baseline);
    assert.equal(terminal.writable, true);
    const callsBefore = calls.length;
    const messagesBefore = messages.length;
    assert.equal(await terminal.rename(''), false, 'blank title rejected');
    assert.equal(await terminal.rename('   '), false, 'whitespace title rejected');
    assert.equal(await terminal.rename('x'.repeat(121)), false, 'oversize title rejected');
    assert.equal(renames().length, 0, 'invalid title sends nothing');
    assert.equal(await terminal.rename('  build shell  '), true);
    assert.deepEqual(JSON.parse(JSON.stringify(renames().map(c => ({ endpoint: c.endpoint, args: c.args })))),
      [{ endpoint: 'terminal/rename', args: { agentId: 'S', id: info.id, title: 'build shell' } }]);
    assert.equal(calls.length, callsBefore + 1, 'rename is one RPC');
    assert.equal(messages.length, messagesBefore, 'rename never touches streams or input');
    assert.equal(terminal.writable, true, 'rename keeps terminal ready');
    assert.equal(terminal.transcript(), '$ ');
    assert.equal(await terminal.rename('x'.repeat(120)), true, 'title limit inclusive');
    assert.equal(renames().at(-1).args.title, 'x'.repeat(120));
    state.renameFails = true;
    assert.equal(await terminal.rename('rejected'), false, 'host rejection is not optimistic');
    state.renameFails = false;
    state.renameThrows = true;
    assert.equal(await terminal.rename('throws'), false, 'transport error is not success');
    state.renameThrows = false;
    assert.equal(terminal.writable, true, 'failed rename keeps live shell');
    await terminal.send('after');
    assert.equal(inputs().length, 1, 'shell input works after rename');
    assert.equal(messages.length, messagesBefore + 1);
    await terminal.stop();
    const afterStop = renames().length;
    assert.equal(await terminal.rename('closed'), false, 'rename after close rejected');
    assert.equal(renames().length, afterStop, 'closed terminal sends no rename');
    assert.equal(carrier.streams.size, 0);
  }
  for (const change of ['session', 'revision', 'host', 'offline']) {
    const { terminal, state, open, baseline, renames } = mock(code);
    const sink = await open();
    sink.onItem(baseline);
    if (change === 'offline') state.online = false;
    else state[change] = change === 'revision' ? 2 : 'other';
    assert.equal(await terminal.rename('stale'), false, 'stale target rename ' + change);
    assert.equal(renames().length, 0, 'stale target sends no rename ' + change);
  }
  for (const change of ['session', 'revision', 'host', 'offline']) {
    const { terminal, state, open, baseline, renames } = mock(code);
    const sink = await open();
    sink.onItem(baseline);
    const gate = Promise.withResolvers();
    state.renameBefore = () => gate.promise;
    const renaming = terminal.rename('late');
    await settle();
    assert.equal(renames().length, 1);
    if (change === 'offline') state.online = false;
    else state[change] = change === 'revision' ? 2 : 'other';
    gate.resolve();
    assert.equal(await renaming, false, 'late rename result ignored for ' + change);
  }
  {
    const { terminal, state, open, baseline, renames, inputs, messages } = mock(code);
    const sink = await open();
    sink.onItem(baseline);
    const gate = Promise.withResolvers();
    state.renameBefore = () => gate.promise;
    const first = terminal.rename('first');
    await settle();
    assert.equal(renames().length, 1);
    const secondAttempt = terminal.rename('second');
    let secondResult = 'pending';
    secondAttempt.then(value => { secondResult = value; });
    await settle();
    assert.equal(secondResult, false, 'concurrent rename rejected');
    assert.equal(renames().length, 1, 'concurrent rename not sent');
    gate.resolve();
    assert.equal(await first, true);
    assert.equal(await secondAttempt, false, 'concurrent rename stays rejected');
    state.renameBefore = undefined;
    assert.equal(await terminal.rename('third'), true, 'rename available after settle');
    assert.deepEqual(renames().map(c => c.args.title), ['first', 'third']);
    assert.equal(inputs().length, 0);
    assert.equal(messages.length, 2);
  }
  {
    const { terminal, state, open, baseline, renames, closes, carrier, timers } = mock(code);
    const sink = await open();
    sink.onItem(baseline);
    const gate = Promise.withResolvers();
    state.renameBefore = () => gate.promise;
    const renaming = terminal.rename('late-after-stop');
    await settle();
    assert.equal(renames().length, 1);
    await terminal.stop();
    assert.equal(closes().length, 1, 'close still releases while rename pending');
    gate.resolve();
    assert.equal(await renaming, false, 'rename late after stop rejected');
    assert.equal(await terminal.rename('again'), false);
    assert.equal(renames().length, 1, 'stopped client never renames');
    assert.equal(carrier.streams.size + timers.size, 0);
  }
  {
    const { terminal, state, open, baseline, renames, closes, info } = mock(code);
    state.creation = { ok: true, value: { ...info, origin: 'agent' } };
    await terminal.open();
    await settle();
    assert.equal(terminal.status, 'failed', 'agent-origin creation rejected');
    assert.equal(await terminal.rename('agent'), false, 'cannot rename agent terminal');
    assert.equal(renames().length, 0);
    assert.equal(closes().length, 1, 'rejected agent create still released');
  }
  {
    const { terminal, open, baseline, renames, closes } = mock(code);
    const sink = await open();
    sink.onItem(baseline);
    sink.onItem({ type: 'state', info: { ...baseline.info, origin: 'agent' }, writable: true });
    await settle();
    assert.equal(terminal.status, 'failed', 'agent ownership change closes user terminal');
    assert.equal(await terminal.rename('agent-state'), false);
    assert.equal(renames().length, 0);
    assert.equal(closes().length, 1);
  }
  {
    const { terminal, spawn, openTerminal, baseline, info, infoFor, state, carrier, messages, inputs,
      closes, renames, calls, timers } = mock(code);
    const second = spawn('second-terminal');
    assert.notEqual(second, terminal);
    const openedFirst = await openTerminal(terminal, info);
    assert.equal(inputs().length, 0, 'opening first terminal sends no input');
    const info2 = infoFor('second-terminal');
    const openedSecond = await openTerminal(second, info2);
    assert.equal(inputs().length, 0, 'opening second terminal sends no input');
    assert.notEqual(openedFirst.attachId, openedSecond.attachId);
    assert.notEqual(openedFirst.holdId, openedSecond.holdId);
    assert.equal(carrier.streams.size, 4, 'two holds and two attachments stay isolated');
    const baseline2 = { type: 'snapshot', sequence: 10, screen: '> ', writable: true, info: info2 };
    openedFirst.sink.onItem(baseline);
    openedSecond.sink.onItem(baseline2);
    assert.equal(terminal.directory, '/example');
    assert.equal(second.directory, '/example');
    await terminal.send('first-cmd');
    await second.send('second-cmd');
    const items = inputs();
    assert.equal(items.length, 2);
    assert.equal(items[0].streamId, openedFirst.attachId);
    assert.equal(items[1].streamId, openedSecond.attachId);
    assert.equal(items[0].value.sequence, 1);
    assert.equal(items[1].value.sequence, 1, 'input sequences independent');
    openedFirst.sink.onItem({ type: 'ack', sequence: 1 });
    openedSecond.sink.onItem({ type: 'ack', sequence: 1 });
    assert.equal(terminal.acknowledged, 1);
    assert.equal(second.acknowledged, 1);
    openedFirst.sink.onItem({ type: 'output', sequence: 41, data: 'one\r\n' });
    openedSecond.sink.onItem({ type: 'output', sequence: 11, data: 'two\r\n' });
    assert.equal(terminal.transcript(), '$ one\n');
    assert.equal(second.transcript(), '> two\n');
    assert.equal(await terminal.rename('Shell A'), true);
    assert.equal(await second.rename('Shell B'), true);
    assert.deepEqual(renames().map(c => ({ id: c.args.id, title: c.args.title })), [
      { id: info.id, title: 'Shell A' }, { id: info2.id, title: 'Shell B' }
    ]);
    assert.equal(calls.filter(c => c.endpoint === 'terminal/create').length, 2);
    const cancelsBefore = messages.filter(m => m.type === 'cancel').length;
    await terminal.stop();
    const cancels = messages.filter(m => m.type === 'cancel').slice(cancelsBefore).map(m => m.streamId);
    assert.equal(cancels.length, 2, 'closing first terminal cancels its two streams only');
    assert.deepEqual(new Set(cancels), new Set([openedFirst.holdId, openedFirst.attachId]));
    assert.deepEqual(closes().map(c => c.args.id), [info.id]);
    assert.equal(carrier.streams.has(openedSecond.holdId), true);
    assert.equal(carrier.streams.has(openedSecond.attachId), true);
    assert.equal(second.writable, true, 'second terminal survives first close');
    assert.equal(second.transcript(), '> two\n');
    assert.equal(await second.rename('Shell B2'), true, 'rename second after first close');
    assert.equal(renames().at(-1).args.id, info2.id);
    await second.send('still-alive');
    assert.equal(inputs().at(-1).streamId, openedSecond.attachId);
    openedSecond.sink.onItem({ type: 'ack', sequence: 2 });
    assert.equal(second.acknowledged, 2);
    state.closeFailIds = new Set([info2.id]);
    await second.stop();
    assert.equal(second.status, 'closeFailed');
    assert.equal(await second.rename('close-failed'), false, 'close-failed terminal cannot rename');
    assert.equal(carrier.streams.size, 0, 'both stream pairs released');
    state.closeFailIds = undefined;
    await second.stop();
    assert.equal(second.status, 'closed');
    assert.equal(closes().length, 3);
    assert.deepEqual(new Set(closes().map(c => c.args.id)), new Set([info.id, info2.id]));
    assert.equal(carrier.streams.size, 0, 'closing every floating terminal releases all streams');
    assert.equal(timers.size, 0);
  }
  {
    const {terminal, state, open, baseline, inputs} = mock(code);
    const sink = await open();
    sink.onItem(baseline);
    await terminal.send('pwd');
    sink.onItem({type:'ack', sequence:1});
    terminal.historyUp('draft');
    let seq = 1;
    for (const [key,data] of [['Ctrl+C','\x03'], ['Tab','\t'], ['Esc','\x1b'], ['Enter','\r'],
      ['↑','\x1b[A'], ['↓','\x1b[B'], ['→','\x1b[C'], ['←','\x1b[D'], ['⌫','\x7f']]) {
      await terminal.sendKey(key);
      await terminal.sendKey('Enter');
      assert.equal(inputs().length,++seq,'only one unacknowledged input');
      assert.deepEqual(inputs().at(-1).value,{type:'write',sequence:seq,typed:true,data},'key bytes');
      sink.onItem({type:'ack',sequence:seq});
    }
    assert.equal(terminal.historyCount(),1);
    assert.equal(terminal.historyDown(),'draft','key must not exit history browsing');
    await terminal.sendKey('echo unsafe');
    await terminal.sendKey('\x03');
    await terminal.send('line\rsecond');
    assert.equal(inputs().length,seq);
    state.host = terminal.hostId = '';
    await terminal.sendKey('Esc');
    await terminal.sendKey('Tab');
    await terminal.sendKey('echo unsafe');
    assert.equal(inputs().length,seq,'non-interrupt keys still do not reach the local line shell');
    await terminal.sendKey('Ctrl+C');
    assert.equal(inputs().length,++seq,'local Ctrl+C sends one raw interrupt write');
    assert.deepEqual(inputs().at(-1).value,{type:'write',sequence:seq,typed:true,data:'\x03'},'local tty interrupt byte');
    sink.onItem({type:'ack',sequence:seq});
    state.host = terminal.hostId = 'host';
    state.session = 'other';
    await terminal.sendKey('↑');
    assert.equal(inputs().length,seq,'stale target');
    state.session = 'S';
    await terminal.stop();
  }
  {
    const { terminal, open, baseline, inputs, state } = mock(code);
    const sink = await open();
    sink.onItem(baseline);
    // Program enables DECCKM, bracketed paste and SGR mouse tracking.
    sink.onItem({ type: 'output', sequence: 41, data: '\x1b[?1h\x1b[?2004h\x1b[?1000h\x1b[?1006h' });
    let seq = 0;
    const ack = (expected) => {
      seq++;
      assert.equal(inputs().length, seq, 'one unacknowledged input at a time');
      assert.deepEqual(inputs().at(-1).value, { type: 'write', sequence: seq, typed: true, data: expected });
      sink.onItem({ type: 'ack', sequence: seq });
    };
    for (const [key, data] of [['↑', '\x1bOA'], ['↓', '\x1bOB'], ['→', '\x1bOC'], ['←', '\x1bOD'],
      ['Home', '\x1bOH'], ['End', '\x1bOF'], ['PgUp', '\x1b[5~'], ['PgDn', '\x1b[6~'], ['Del', '\x1b[3~'],
      ['Shift+Tab', '\x1b[Z'], ['Ctrl+D', '\x04'], ['Ctrl+Z', '\x1a'], ['Ctrl+L', '\x0c'], ['Ctrl+A', '\x01'],
      ['Ctrl+E', '\x05'], ['Ctrl+U', '\x15'], ['Ctrl+K', '\x0b'], ['Ctrl+W', '\x17'], ['Ctrl+R', '\x12']]) {
      await terminal.sendKey(key);
      ack(data);
    }
    await terminal.sendPaste('echo one\r\necho two\x00');
    ack('\x1b[200~echo one\necho two\x1b[201~');
    await terminal.sendMouse('press', 3, 4, 0);
    ack('\x1b[<0;3;4M');
    await terminal.sendMouse('release', 3, 4, 0);
    ack('\x1b[<0;3;4m');
    await terminal.sendMouse('move', 5, 6, 0);
    assert.equal(inputs().length, seq, 'move is ignored unless drag tracking ?1002/?1003 is active');
    sink.onItem({ type: 'output', sequence: 42, data: '\x1b[?1002h' });
    await terminal.sendMouse('move', 5, 6, 0);
    ack('\x1b[<32;5;6M');
    await terminal.sendMouse('press', 2, 2, 64);
    ack('\x1b[<64;2;2M');
    await terminal.sendMouse('wheel', 2, 2, 65);
    ack('\x1b[<65;2;2M');
    await terminal.sendMouse('press', 2, 2, 99);
    assert.equal(inputs().length, seq, 'out-of-range button rejected');
    await terminal.sendPaste('');
    assert.equal(inputs().length, seq, 'empty paste sends nothing');
    // Program leaves bracketed paste, mouse tracking and application cursor mode.
    sink.onItem({ type: 'output', sequence: 43, data: '\x1b[?2004l\x1b[?1000l\x1b[?1006l\x1b[?1l' });
    assert.equal(terminal.output.mouseMode, '1002', '?1000l does not turn off ?1002 tracking');
    await terminal.sendPaste('raw');
    ack('raw');
    sink.onItem({ type: 'output', sequence: 44, data: '\x1b[?1002l' });
    await terminal.sendMouse('press', 1, 1, 0);
    assert.equal(inputs().length, seq, 'no mouse reports after tracking is off');
    await terminal.sendKey('↑');
    ack('\x1b[A');
    // Legacy X10 mouse encoding when ?1006 is off.
    sink.onItem({ type: 'output', sequence: 45, data: '\x1b[?1000h' });
    await terminal.sendMouse('press', 2, 5, 0);
    ack('\x1b[M' + String.fromCharCode(32, 34, 37));
    await terminal.sendMouse('release', 2, 5, 0);
    ack('\x1b[M' + String.fromCharCode(35, 34, 37));
    assert.equal(inputs().length, seq, 'release of a button is valid legacy');
    state.host = terminal.hostId = '';
    await terminal.sendPaste('local');
    await terminal.sendMouse('press', 1, 1, 0);
    assert.equal(inputs().length, seq, 'paste/mouse reports stay remote-only');
    state.host = terminal.hostId = 'host';
    await terminal.stop();
  }
  {
    const { terminal, state, calls, openTerminal, info } = mock(code);
    state.path = '/bin/zsh';
    state.shells = [{ name:'zsh', path:state.path }, { name:'dup', path:state.path }, {name:'bad', path:'x\ny'}, {}];
    const list = await terminal.shells();
    assert.equal(list.length, 1);
    assert.equal(calls.length, 1);
    await openTerminal(terminal, info, list[0].path);
    await terminal.stop();
  }
  {
    const { terminal, state, calls, openTerminal, info, inputs, baseline } = mock(code);
    state.host = terminal.hostId = '';
    const list = await terminal.shells();
    assert.equal(calls.length, 0);
    const {sink} = await openTerminal(terminal, info, list.find(x => x.name === 'sh').path);
    sink.onItem(baseline);
    const line = "echo 'hello world'";
    await terminal.send(line);
    assert.equal(inputs()[0].value.data, "/bin/sh -c 'echo '\\''hello world'\\'''\r");
    sink.onItem({type:'ack',sequence:1});
    assert.equal(terminal.historyUp(''),line);
    await terminal.send('x'.repeat(40));
    await terminal.send('x\ny');
    assert.equal(inputs().length, 1);
    await terminal.stop();
  }
  {
    const AGENT = 'agent-terminal';
    const { observe, state, messages, inputs, closes, handBacks, creates, carrier, timers, infoFor,
      openTerminal } = mock(code);
    const agent = observe(AGENT);
    const agentInfo = infoFor(AGENT, { origin: 'agent', control: 'user' });
    assert.equal(messages.length + creates().length, 0, 'no automatic opening for agent terminal');
    const opened = await openTerminal(agent, agentInfo);
    assert.equal(creates().length, 0, 'agent terminal opens without create');
    assert.equal(closes().length, 0, 'agent terminal never closes');
    opened.sink.onItem({ type: 'snapshot', sequence: 40, screen: '$ ', writable: true, info: agentInfo });
    assert.equal(agent.control, 'user', 'agent terminal control');
    assert.equal(agent.canReturn, true, 'user control may return after explicit confirmation');
    assert.equal(agent.writable, true);
    assert.equal(agent.status, 'ready');
    assert.equal(agent.directory, '/example');
    await agent.send('echo hi');
    assert.deepEqual(inputs(), [{ type: 'item', streamId: opened.attachId,
      value: { type: 'write', sequence: 1, data: 'echo hi\r', typed: true } }], 'typed agent write');
    assert.equal(await agent.handBack(true), 'unavailable', 'handBack waits for pending write');
    assert.equal(handBacks().length, 0);
    opened.sink.onItem({ type: 'ack', sequence: 1 });
    assert.equal(agent.acknowledged, 1);
    state.handBackResult = { ok: true, value: 'needs-confirmation' };
    assert.equal(await agent.handBack(false), 'needs-confirmation');
    assert.deepEqual(handBacks().map(c => c.args.confirmed), [false], 'explicit handBack confirmation forwarded');
    const gate = Promise.withResolvers();
    state.handBackBefore = () => gate.promise;
    state.handBackResult = { ok: true, value: 'returned' };
    const pendingReturn = agent.handBack(true);
    await settle();
    assert.equal(handBacks().length, 2);
    assert.deepEqual(JSON.parse(JSON.stringify(handBacks().at(-1).args)),
      { agentId: 'S', id: AGENT, confirmed: true });
    const duplicateReturn = agent.handBack(true);
    let duplicateResult = 'pending';
    duplicateReturn.then(value => { duplicateResult = value; });
    await settle();
    assert.equal(duplicateResult, 'unavailable', 'duplicate handBack confirmation rejected while pending');
    assert.equal(handBacks().length, 2);
    const beforeReturnWrite = inputs().length;
    await agent.send('blocked-while-returning');
    assert.equal(inputs().length, beforeReturnWrite, 'no write while handBack pending');
    gate.resolve();
    assert.equal(await pendingReturn, 'returned');
    opened.sink.onItem({ type: 'state', info: { ...agentInfo, control: 'agent' }, writable: false });
    assert.equal(agent.control, 'agent');
    assert.equal(agent.canReturn, false);
    assert.equal(agent.writable, false);
    assert.equal(agent.status, 'readonly');
    assert.equal(await agent.handBack(true), 'unavailable', 'no duplicate handBack after control returned');
    assert.equal(handBacks().length, 2);
    await agent.send('after-return');
    assert.equal(inputs().length, beforeReturnWrite, 'no write after control invalidation');
    agent.reconnect();
    const reclaim = messages.at(-1);
    assert.equal(reclaim.endpoint, 'terminal/attach');
    assert.deepEqual(reclaim.payload.args, {agentId:'S',id:AGENT});
    carrier.streams.get(reclaim.streamId).sink.onItem({type:'snapshot', sequence:0, screen:'restored',
      info:{...agentInfo,control:'agent'}, writable:true});
    assert.equal(agent.writable,true);
    assert.equal(agent.control,'agent','reclaiming writable view sends no keystrokes');
    assert.equal(inputs().length,beforeReturnWrite);
    opened.sink.onEnd();
    assert.equal(agent.status,'ready');
    await agent.stop();
    assert.equal(closes().length, 0, 'agent terminal stop never closes');
    assert.equal(creates().length, 0, 'agent terminal never creates');
    assert.equal(carrier.streams.size + timers.size, 0);
  }
  for (const [label, extra] of [
    ['id', { id: 'other-terminal' }],
    ['origin', { origin: 'user' }],
    ['control', { control: 'shell' }]
  ]) {
    const AGENT = 'agent-' + label;
    const { observe, inputs, closes, handBacks, creates, carrier, timers, infoFor, openTerminal } = mock(code);
    const agent = observe(AGENT);
    const agentInfo = infoFor(AGENT, { origin: 'agent', control: 'user' });
    const opened = await openTerminal(agent, agentInfo);
    opened.sink.onItem({ type: 'snapshot', sequence: 40, screen: '$ ', writable: true,
      info: { ...agentInfo, ...extra } });
    await settle();
    assert.equal(agent.status, 'failed', 'reject agent snapshot ' + label);
    assert.equal(agent.writable, false);
    assert.equal(await agent.handBack(true), 'unavailable');
    assert.equal(handBacks().length, 0);
    const before = inputs().length;
    await agent.send('nope');
    assert.equal(inputs().length, before);
    assert.equal(creates().length, 0);
    assert.equal(closes().length, 0, 'rejected agent snapshot never closes');
    assert.equal(carrier.streams.size + timers.size, 0);
  }
  for (const [control, released] of [['agent', false], ['user', true]]) {
    const AGENT = 'agent-control-' + control;
    const { observe, handBacks, creates, closes, carrier, timers, infoFor, openTerminal } = mock(code);
    const agent = observe(AGENT);
    const agentInfo = infoFor(AGENT, { origin: 'agent', control });
    const opened = await openTerminal(agent, agentInfo);
    opened.sink.onItem({ type: 'snapshot', sequence: 40, screen: '$ ', writable: true,
      info: { ...agentInfo, ...(released ? { agentReleased: true } : {}) } });
    assert.equal(agent.control, control);
    assert.equal(agent.canReturn, false, 'control cannot return without live ownership');
    assert.equal(await agent.handBack(true), 'unavailable');
    assert.equal(handBacks().length, 0);
    assert.equal(creates().length, 0);
    assert.equal(closes().length, 0);
    await agent.stop();
    assert.equal(closes().length, 0);
    assert.equal(carrier.streams.size + timers.size, 0);
  }
  {
    const AGENT = 'agent-stale';
    const { observe, state, inputs, closes, handBacks, creates, carrier, timers, infoFor, openTerminal } = mock(code);
    const agent = observe(AGENT);
    const agentInfo = infoFor(AGENT, { origin: 'agent', control: 'user' });
    const opened = await openTerminal(agent, agentInfo);
    opened.sink.onItem({ type: 'snapshot', sequence: 40, screen: '$ ', writable: true, info: agentInfo });
    state.session = 'other';
    await agent.send('stale-agent');
    assert.equal(inputs().length, 0, 'stale agent target cannot write');
    assert.equal(await agent.handBack(true), 'unavailable', 'stale agent target cannot hand back');
    assert.equal(handBacks().length, 0);
    assert.equal(closes().length, 0);
    assert.equal(creates().length, 0);
    await agent.stop();
    assert.equal(carrier.streams.size + timers.size, 0);
  }
  {
    const { terminal, open, baseline, handBacks } = mock(code);
    const sink = await open();
    sink.onItem(baseline);
    assert.equal(await terminal.handBack(true), 'unavailable', 'user terminal cannot hand back agent control');
    assert.equal(handBacks().length, 0);
    await terminal.stop();
  }
  for (const mode of ['read-only', 'workspace-write', 'danger-full-access']) {
    const AGENT = 'agent-sandbox-' + mode;
    const { observe, infoFor, openTerminal, closes, creates, carrier, timers } = mock(code);
    const agent = observe(AGENT);
    const agentInfo = infoFor(AGENT, { origin: 'agent', control: 'user', sandboxMode: mode });
    const opened = await openTerminal(agent, agentInfo);
    opened.sink.onItem({ type: 'snapshot', sequence: 40, screen: '$ ', writable: true, info: agentInfo });
    assert.equal(agent.sandboxMode, mode, 'agent snapshot exposes sandbox mode ' + mode);
    assert.equal(agent.control, 'user', 'sandbox mode does not change control ' + mode);
    assert.equal(agent.canReturn, true, 'sandbox mode keeps handBack available ' + mode);
    assert.equal(agent.writable, true);
    assert.equal(agent.status, 'ready');
    await agent.stop();
    assert.equal(closes().length, 0);
    assert.equal(creates().length, 0);
    assert.equal(carrier.streams.size + timers.size, 0);
  }
  for (const [label, extra] of [
    ['missing', {}],
    ['empty', { sandboxMode: '' }],
    ['unknown', { sandboxMode: 'system-user' }],
    ['case', { sandboxMode: 'READ-ONLY' }],
    ['padded', { sandboxMode: ' workspace-write ' }],
    ['number', { sandboxMode: 1 }],
    ['null', { sandboxMode: null }]
  ]) {
    const AGENT = 'agent-sandbox-invalid-' + label;
    const { observe, infoFor, openTerminal, closes, creates, handBacks, carrier, timers, state } = mock(code);
    const agent = observe(AGENT);
    const agentInfo = infoFor(AGENT, { origin: 'agent', control: 'user', ...extra });
    const opened = await openTerminal(agent, agentInfo);
    opened.sink.onItem({ type: 'snapshot', sequence: 40, screen: '$ ', writable: true, info: agentInfo });
    assert.equal(agent.sandboxMode, '', 'agent sandbox mode empty for ' + label);
    assert.equal(agent.status, 'ready', 'invalid sandbox mode is not fatal: ' + label);
    assert.equal(agent.control, 'user', 'invalid sandbox keeps control: ' + label);
    assert.equal(agent.canReturn, true, 'invalid sandbox keeps handBack: ' + label);
    state.handBackResult = { ok: true, value: 'needs-confirmation' };
    assert.equal(await agent.handBack(false), 'needs-confirmation',
      'handBack works with invalid sandbox: ' + label);
    assert.equal(handBacks().length, 1);
    assert.equal(agent.sandboxMode, '', 'handBack keeps sandbox empty for ' + label);
    await agent.stop();
    assert.equal(closes().length, 0);
    assert.equal(creates().length, 0);
    assert.equal(carrier.streams.size + timers.size, 0);
  }
  for (const [label, infoExtra] of [
    ['missing', {}],
    ['valid', { sandboxMode: 'read-only' }],
    ['invalid', { sandboxMode: 'root' }]
  ]) {
    const { terminal, open, baseline, closes, carrier, timers } = mock(code);
    assert.equal(terminal.sandboxMode, '', 'manual terminal starts without sandbox mode');
    const sink = await open();
    sink.onItem({ ...baseline, info: { ...baseline.info, ...infoExtra } });
    assert.equal(terminal.sandboxMode, '', 'manual terminal snapshot sandbox empty for ' + label);
    sink.onItem({ type: 'state', info: { ...baseline.info, sandboxMode: 'read-only' }, writable: true });
    assert.equal(terminal.sandboxMode, '', 'manual terminal ignores sandbox mode for ' + label);
    assert.equal(terminal.writable, true);
    assert.equal(terminal.control, '');
    await terminal.stop();
    assert.equal(closes().length, 1);
    assert.equal(carrier.streams.size + timers.size, 0);
  }
  {
    const AGENT = 'agent-sandbox-lifecycle';
    const { observe, infoFor, openTerminal, messages, carrier, closes, creates, timers, state,
      handBacks, inputs } = mock(code);
    const agent = observe(AGENT);
    const agentInfo = infoFor(AGENT, { origin: 'agent', control: 'user', sandboxMode: 'read-only' });
    const opened = await openTerminal(agent, agentInfo);
    opened.sink.onItem({ type: 'snapshot', sequence: 40, screen: '$ ', writable: true, info: agentInfo });
    assert.equal(agent.sandboxMode, 'read-only');
    assert.equal(agent.control, 'user');
    assert.equal(agent.canReturn, true);
    state.handBackResult = { ok: true, value: 'returned' };
    assert.equal(await agent.handBack(true), 'returned', 'handBack still works with sandbox mode');
    assert.equal(handBacks().length, 1);
    assert.equal(agent.sandboxMode, 'read-only', 'handBack keeps sandbox mode');
    assert.equal(agent.control, 'user', 'handBack result does not rewrite control');
    assert.equal(agent.canReturn, true);
    opened.sink.onItem({ type: 'state', info: { ...agentInfo, control: 'agent' }, writable: false });
    assert.equal(agent.sandboxMode, 'read-only', 'state update keeps sandbox mode');
    assert.equal(agent.control, 'agent', 'control still comes from info');
    assert.equal(agent.canReturn, false, 'control ownership is independent of sandbox mode');
    assert.equal(await agent.handBack(true), 'unavailable', 'sandbox mode does not grant handBack');
    assert.equal(handBacks().length, 1);
    agent.reconnect();
    const reconnect = messages.at(-1);
    assert.equal(reconnect.endpoint, 'terminal/attach');
    const fresh = carrier.streams.get(reconnect.streamId).sink;
    fresh.onItem({ type: 'snapshot', sequence: 0, screen: 'restored', writable: true,
      info: { ...agentInfo, control: 'agent', sandboxMode: 'danger-full-access' } });
    assert.equal(agent.sandboxMode, 'danger-full-access', 'reconnect snapshot updates sandbox mode');
    assert.equal(agent.control, 'agent', 'sandbox mode does not change control on reconnect');
    assert.equal(agent.canReturn, false, 'reconnect keeps control ownership rules');
    agent.reconnect();
    const missing = messages.at(-1);
    assert.equal(missing.endpoint, 'terminal/attach');
    const reset = carrier.streams.get(missing.streamId).sink;
    const bareInfo = infoFor(AGENT, { origin: 'agent', control: 'agent' });
    reset.onItem({ type: 'snapshot', sequence: 0, screen: 'again', writable: true, info: bareInfo });
    assert.equal(agent.sandboxMode, '', 'reconnect missing sandbox clears mode');
    assert.equal(agent.control, 'agent');
    assert.equal(agent.canReturn, false);
    agent.reconnect();
    const invalid = messages.at(-1);
    assert.equal(invalid.endpoint, 'terminal/attach');
    const invalidSink = carrier.streams.get(invalid.streamId).sink;
    invalidSink.onItem({ type: 'snapshot', sequence: 0, screen: 'invalid', writable: true,
      info: { ...bareInfo, sandboxMode: 'root' } });
    assert.equal(agent.sandboxMode, '', 'reconnect invalid sandbox clears mode');
    const before = inputs().length;
    await agent.send('sandbox-free');
    assert.equal(inputs().length, before + 1, 'control with cleared sandbox still types');
    await agent.stop();
    assert.equal(closes().length, 0);
    assert.equal(creates().length, 0);
    assert.equal(carrier.streams.size + timers.size, 0);
  }

  {
    const { terminal, open, baseline, messages, inputs, closes, state } = mock(code);
    assert.equal(terminal.writable, false);
    state.grid = { cols: 40, rows: 12 };
    terminal.fitViewport(40, 12);
    assert.equal(inputs().length, 0, 'no resize before terminal is writable');
    const sink = await open();
    assert.equal(inputs().length, 0, 'opening keeps initial create size and sends no resize');
    sink.onItem({ ...baseline, info: { ...baseline.info, ...state.grid } });
    assert.equal(terminal.screenSize, '40×12');
    await terminal.send('ls');
    assert.equal(inputs().length, 1);
    assert.deepEqual(inputs()[0].value, { type: 'write', sequence: 1, data: 'ls\r', typed: true });
    terminal.fitViewport(42, 14);
    terminal.fitViewport(45, 16);
    assert.equal(inputs().length, 1);
    sink.onItem({ type: 'ack', sequence: 1 });
    terminal.fitViewport(45, 16);
    assert.equal(inputs().length, 2, 'resize after writable snapshot');
    assert.deepEqual(inputs()[1], { type: 'item', streamId: messages[1].streamId,
      value: { type: 'resize', sequence: 2, cols: 45, rows: 16 } });
    terminal.fitViewport(45, 16);
    assert.equal(inputs().length, 2, 'identical viewport is deduplicated');
    sink.onItem({ type: 'ack', sequence: 2 });
    assert.equal(terminal.pending, false);
    assert.equal(terminal.writable, true);
    assert.equal(terminal.status, 'ready');
    terminal.fitViewport(30, 10);
    assert.equal(inputs().length, 3, 'changed viewport sends resize');
    assert.deepEqual(inputs()[2].value, { type: 'resize', sequence: 3, cols: 30, rows: 10 });
    await terminal.send('pwd');
    sink.onItem({ type: 'ack', sequence: 3 });
    assert.equal(terminal.pending, true);
    assert.equal(terminal.acknowledged, 1);
    assert.equal(inputs().length, 4);
    assert.deepEqual(inputs()[3].value, { type: 'write', sequence: 4, data: 'pwd\r', typed: true });
    sink.onItem({ type: 'ack', sequence: 4 });
    assert.equal(terminal.acknowledged, 2, 'write acknowledgement continues after resize');
    assert.equal(terminal.pending, false);
    assert.equal(terminal.historyCount(), 2);
    assert.equal(terminal.transcript(), '$ ');
    await terminal.stop();
    assert.equal(closes().length, 1);
  }
  {
    const { terminal, open, baseline, inputs, closes } = mock(code);
    const sink = await open();
    sink.onItem({ ...baseline, writable: false });
    assert.equal(terminal.writable, false);
    terminal.fitViewport(40, 12);
    assert.equal(inputs().length, 0, 'read-only terminal never resizes');
    assert.equal(terminal.status, 'readonly');
    sink.onItem({ type: 'output', sequence: 41, data: 'x' });
    await settle();
    assert.equal(terminal.transcript(), '$ x');
    await terminal.stop();
    assert.equal(closes().length, 1);
  }
  {
    const { terminal, open, baseline, inputs, messages, carrier } = mock(code);
    const old = await open();
    old.onItem({ ...baseline, info: { ...baseline.info, cols: 70, rows: 20 } });
    for (const size of [[0, 2], [10, -1], [NaN, 1], [300, 200]]) terminal.fitViewport(...size);
    assert.equal(inputs().length, 0, 'invalid or already clamped sizes do not send');
    terminal.fitViewport(25, 8);
    assert.equal(inputs().length, 1);
    terminal.reconnect();
    const fresh = carrier.streams.get(messages.at(-1).streamId).sink;
    fresh.onItem({ ...baseline, info: { ...baseline.info, cols: 70, rows: 20 } });
    assert.deepEqual(inputs().at(-1).value, { type: 'resize', sequence: 1, cols: 25, rows: 8 });
    old.onItem({ type: 'ack', sequence: 1, refusal: 'stale' });
    assert.equal(terminal.writable, true);
    terminal.fitViewport(300, 200);
    fresh.onItem({ type: 'ack', sequence: 1 });
    assert.deepEqual(inputs().at(-1).value, { type: 'resize', sequence: 2, cols: 70, rows: 20 });
    fresh.onItem({ type: 'ack', sequence: 2 });
    assert.equal(terminal.acknowledged, 0);
    await terminal.stop();
  }
  {
    const AGENT = 'agent-fit';
    const { observe, openTerminal, infoFor, inputs, closes, creates, carrier, timers } = mock(code);
    const agent = observe(AGENT);
    const agentInfo = infoFor(AGENT, { origin: 'agent', control: 'user' });
    const opened = await openTerminal(agent, agentInfo);
    opened.sink.onItem({ type: 'snapshot', sequence: 40, screen: '$ ', writable: true, info: agentInfo });
    assert.equal(agent.writable, true);
    agent.fitViewport(40, 12);
    assert.equal(inputs().length, 0, 'agent terminal never resizes to steal control');
    assert.equal(agent.status, 'ready');
    assert.equal(agent.control, 'user');
    await agent.stop();
    assert.equal(closes().length, 0);
    assert.equal(creates().length, 0);
    assert.equal(carrier.streams.size + timers.size, 0);
  }

  const terminalAt = async (screen = '$ ') => {
    const { terminal, open, baseline } = mock(code);
    const sink = await open();
    sink.onItem({ ...baseline, screen });
    let sequence = baseline.sequence;
    return { terminal, write: data => sink.onItem({ type: 'output', sequence: ++sequence, data }) };
  };
  const expectRuns = (terminal, expected, message) => {
    const runs = terminal.transcriptRuns();
    assert.ok(Array.isArray(runs), message + ': runs array');
    for (const run of runs) {
      assert.equal(typeof run.text, 'string', message + ': run text');
      assert.ok(Number.isInteger(run.color) && run.color >= 0, message + ': run color');
      assert.equal(typeof run.bold, 'boolean', message + ': run bold');
    }
    if (expected.length === 0) {
      assert.equal(runs.length, 0, message + ': unstyled returns empty');
      return;
    }
    assert.equal(runs.map(run => run.text).join(''), terminal.transcript(),
      message + ': runs concatenate to transcript');
    const actual = [];
    for (const run of runs) {
      if (!run.text) continue;
      const last = actual[actual.length - 1];
      if (last && last[1] === run.color && last[2] === run.bold) last[0] += run.text;
      else actual.push([run.text, run.color, run.bold]);
    }
    const wanted = [];
    for (const [text, color, bold] of expected) {
      if (!text) continue;
      const last = wanted[wanted.length - 1];
      if (last && last[1] === color && last[2] === bold) last[0] += text;
      else wanted.push([text, color, bold]);
    }
    assert.deepEqual(actual, wanted, message + ': runs');
  };
  {
    const h = await terminalAt();
    expectRuns(h.terminal, [], 'plain snapshot');
    h.write('plain\r\nsecond');
    assert.equal(h.terminal.transcript(), '$ plain\nsecond');
    expectRuns(h.terminal, [], 'plain output');
    h.write('\x1b[0mstill\x1b[39m plain');
    assert.equal(h.terminal.transcript(), '$ plain\nsecondstill plain');
    expectRuns(h.terminal, [], 'reset-only output');
    await h.terminal.stop();
  }
  {
    const h = await terminalAt();
    h.write('\x1b[3');
    h.write('1mRed');
    h.write('\x1b[1mBold');
    h.write('\x1b[22mNormal');
    h.write('\x1b[39mDefault ');
    h.write('\x1b');
    h.write('[1;32mGreen\x1b[0m Done\n');
    h.write('\x1b[91mBright\x1b[0m');
    assert.equal(h.terminal.transcript(), '$ RedBoldNormalDefault Green Done\nBright');
    expectRuns(h.terminal, [
      ['$ ', 0, false],
      ['Red', 31, false],
      ['Bold', 31, true],
      ['Normal', 31, false],
      ['Default ', 0, false],
      ['Green', 32, true],
      [' Done\n', 0, false],
      ['Bright', 91, false]
    ], 'basic SGR across chunks and resets');
    await h.terminal.stop();
  }
  {
    const h = await terminalAt();
    h.write('\x1b[38;5;1mA\x1b[38;5;8mB\x1b[38;5;196mC\x1b[38;5;244mD\x1b[38;2;18;');
    h.write('52;86mE\x1b[48;5;196;1;34mF\x1b[0mG\x1b[38;2;0;0;0mH\x1b[38;5;250mI');
    assert.equal(h.terminal.transcript(), '$ ABCDEFGHI');
    expectRuns(h.terminal, [
      ['$ ', 0, false],
      ['A', 31, false],
      ['B', 90, false],
      ['C', 0x1ff0000, false],
      ['D', 0x1808080, false],
      ['E', 0x1123456, false],
      ['F', 34, true],
      ['G', 0, false],
      ['H', 0x1000000, false],
      ['I', 0x1bcbcbc, false]
    ], '256 color and truecolor');
    await h.terminal.stop();
  }
  {
    const h = await terminalAt();
    h.write('\x1b[31mold');
    h.write('\r\x1b[32mnewer');
    assert.equal(h.terminal.transcript(), 'newer');
    expectRuns(h.terminal, [['newer', 32, false]], 'carriage return overwrite');
    h.write('\x1b[0m\n');
    h.write('\x1b[1;33mfirst');
    expectRuns(h.terminal, [['newer', 32, false], ['\n', 0, false], ['first', 33, true]],
      'before carriage return overwrite');
    h.write('\rsecond');
    assert.equal(h.terminal.transcript(), 'newer\nsecond');
    expectRuns(h.terminal, [['newer', 32, false], ['\n', 0, false], ['second', 33, true]],
      'carriage return keeps style and earlier lines');
    await h.terminal.stop();
  }
  {
    const h = await terminalAt();
    h.write('\x1b[31mabc\b\x1b[32mX');
    assert.equal(h.terminal.transcript(), '$ abX');
    expectRuns(h.terminal, [['$ ', 0, false], ['ab', 31, false], ['X', 32, false]], 'backspace removes styled char');
    await h.terminal.stop();
  }
  {
    const h = await terminalAt();
    h.write('\x1b[31mred');
    expectRuns(h.terminal, [['$ ', 0, false], ['red', 31, false]], 'before clear');
    h.terminal.clearScreen();
    assert.equal(h.terminal.transcript(), '');
    expectRuns(h.terminal, [], 'clear removes runs');
    h.write('\x1b[0mplain');
    assert.equal(h.terminal.transcript(), 'plain');
    expectRuns(h.terminal, [], 'plain after clear');
    h.write('\x1b[1;34mblue');
    assert.equal(h.terminal.transcript(), 'plainblue');
    expectRuns(h.terminal, [['plain', 0, false], ['blue', 34, true]], 'styling after clear');
    await h.terminal.stop();
  }
  {
    const h = await terminalAt();
    h.write('\x1b[32mG\x1b]0;ti');
    h.write('\x1b[31mtle\x07T');
    h.write('\x1b]8;;https://x\x1b\\Link\x1b]8;;\x1b\\!');
    assert.equal(h.terminal.transcript(), '$ GTLink!');
    expectRuns(h.terminal, [['$ ', 0, false], ['GTLink!', 32, false]], 'OSC bytes excluded across chunks');
    assert.equal(h.terminal.transcriptRuns().find(run => run.text === 'Link')?.href, 'https://x');
    assert.ok(!h.terminal.transcriptRuns().at(-1).href);
    await h.terminal.stop();
  }
  {
    const h = await terminalAt('');
    const limit = 24576;
    const red = 'a'.repeat(limit);
    h.write('\x1b[31m' + red);
    assert.equal(h.terminal.transcript(), red);
    expectRuns(h.terminal, [[red, 31, false]], 'styled text at output limit');
    h.write('\x1b[0mb');
    assert.equal(h.terminal.transcript(), 'a'.repeat(limit - 1) + 'b');
    expectRuns(h.terminal, [['a'.repeat(limit - 1), 31, false], ['b', 0, false]], 'truncation trims front of run');
    await h.terminal.stop();
  }
  {
    const h = await terminalAt('');
    const limit = 24576;
    h.write('p'.repeat(limit));
    assert.equal(h.terminal.transcript().length, limit);
    expectRuns(h.terminal, [], 'plain text at output limit');
    h.write('\x1b[32mZ');
    assert.equal(h.terminal.transcript(), 'p'.repeat(limit - 1) + 'Z');
    expectRuns(h.terminal, [['p'.repeat(limit - 1), 0, false], ['Z', 32, false]], 'styled tail at output limit');
    await h.terminal.stop();
  }
  {
    const h = await terminalAt('');
    h.write('\x1b[31mX' + 'q'.repeat(24576));
    assert.equal(h.terminal.transcript(), 'q'.repeat(24576));
    expectRuns(h.terminal, [['q'.repeat(24576), 31, false]], 'SGR persists until reset even if prefix leaves scrollback');
    h.write('\x1b[0m' + 'z'.repeat(24576));
    assert.equal(h.terminal.transcript(), 'z'.repeat(24576));
    expectRuns(h.terminal, [], 'reset before the retained plain suffix clears the style');
    await h.terminal.stop();
  }
  {
    const h = await terminalAt('');
    const job = 'task-20270101-0123456789abcdef';
    h.write(job + ' sk-dum');
    h.write('\x1b[31mmy1234567890NOTAREALKEY\x1b[0m');
    const expected = job + ' sk-dummy' + '*'.repeat('1234567890NOTAREALKEY'.length);
    assert.equal(h.terminal.transcript(),expected);
    assert.equal(h.terminal.transcriptRuns().map(r=>r.text).join(''),expected);
    h.write('\rnew line');
    assert.equal(h.terminal.transcript(),'new line'+expected.slice(8));
    // Writing over the prefix of an already masked token cannot expose its tail.
    h.write('\r'+'.'.repeat(job.length + 9));
    assert.ok(h.terminal.transcript().endsWith('*'.repeat('1234567890NOTAREALKEY'.length)));
    h.write('\rnew line\x1b[K');
    assert.equal(h.terminal.transcript(),'new line');
    await h.terminal.stop();
  }
  {
    const h = await terminalAt('');
    const token = 'sk-dummy1234567890NOTAREALKEY';
    h.write('\x1b[31m'+token+' '+ 'a'.repeat(24576-token.length+7));
    assert.ok(h.terminal.transcript().startsWith('*'.repeat(token.length-8)+' '),'clip after masking a partially retained token');
    assert.equal(h.terminal.transcriptRuns().map(r=>r.text).join(''),h.terminal.transcript());
    await h.terminal.stop();
  }
  {
    const {terminal,open,baseline} = mock(code);
    const sink=await open();
    sink.onItem({...baseline,screen:'',info:{...baseline.info,cols:10,rows:8}});
    const tail='1234567890NOTAREALKEY';
    sink.onItem({type:'output',sequence:41,data:'sk-dummy\x1b[31m'+tail});
    assert.equal(terminal.transcript(),'sk-dummy'+'*'.repeat(tail.length));
    sink.onItem({type:'output',sequence:42,data:'\x1b[2Fupdated:'});
    const masked='updated:'+'*'.repeat(tail.length);
    assert.equal(terminal.transcript(),masked,'mask survives soft wrap and overwrite of the secret prefix');
    assert.equal(terminal.transcriptRuns().map(r=>r.text).join(''),masked);
    await terminal.stop();
  }
  // 环境 scrollback 控制回放缓冲：0 与正整数按 scrollback + 屏幕行数限量，未提供沿用 24576 字符。
  const scrollbackLine = (prefix, index, width = 60) =>
    (prefix + String(index).padStart(4, '0') + ':').padEnd(width, 'x');
  const scrollbackClient = async (scrollback, screen = '') => {
    const { terminal, state, open, baseline } = mock(code);
    if (scrollback !== undefined) state.scrollback = scrollback;
    terminal.fitViewport(70, 20);
    const sink = await open();
    sink.onItem({ ...baseline, screen, info: { ...baseline.info, cols: 70, rows: 20 } });
    return { terminal, sink };
  };
  {
    const lines = Array.from({ length: 600 }, (_, i) => scrollbackLine('P', i));
    const body = lines.join('\r\n');
    assert.ok(body.length > 24576, 'scrollback fixture exceeds legacy character limit');
    const { terminal, sink } = await scrollbackClient(600);
    sink.onItem({ type: 'output', sequence: 41, data: body });
    assert.equal(terminal.transcript(), lines.join('\n'),
      'positive scrollback retains all 600 lines within scrollback plus screen rows');
    assert.ok(terminal.transcript().length > 24576,
      'positive scrollback keeps more than the legacy 24576 characters');
    expectRuns(terminal, [], 'plain scrollback output stays unstyled');
    await terminal.stop();
  }
  for (const [label, scrollback, retained] of [['zero', 0, 20], ['positive', 100, 120]]) {
    const lines = Array.from({ length: 150 }, (_, i) => scrollbackLine('B', i));
    const { terminal, sink } = await scrollbackClient(scrollback);
    sink.onItem({ type: 'output', sequence: 41, data: lines.join('\r\n') });
    const expected = lines.slice(-retained).join('\n');
    assert.equal(terminal.transcript(), expected,
      'scrollback ' + label + ' retains only scrollback plus screen rows');
    assert.equal(terminal.transcript().split('\n').length, retained,
      'scrollback ' + label + ' line count is bounded');
    assert.ok(!terminal.transcript().includes(lines[150 - retained - 1]),
      'scrollback ' + label + ' drops lines before the retained window');
    await terminal.stop();
  }
  {
    const body = 'abcdefghij'.repeat(3000);
    assert.equal(body.length, 30000);
    const { terminal, sink } = await scrollbackClient(undefined);
    sink.onItem({ type: 'output', sequence: 41, data: body });
    assert.equal(terminal.transcript().length, 24576,
      'missing environment scrollback keeps the legacy 24576 character limit');
    assert.equal(terminal.transcript(), body.slice(-24576),
      'missing environment scrollback keeps the newest characters');
    await terminal.stop();
  }
  {
    const lines = Array.from({ length: 130 }, (_, i) => scrollbackLine('C', i));
    const color = index => index % 2 === 0 ? 31 : 32;
    let stream = '';
    for (let i = 0; i < lines.length; i++) {
      stream += '\x1b[' + color(i) + 'm' + lines[i] + (i + 1 < lines.length ? '\r\n' : '');
    }
    const { terminal, sink } = await scrollbackClient(100);
    sink.onItem({ type: 'output', sequence: 41, data: stream });
    const kept = lines.slice(-120);
    assert.equal(terminal.transcript(), kept.join('\n'),
      'styled scrollback trims to scrollback plus screen rows');
    expectRuns(terminal, kept.map((text, i) => [
      text + (i + 1 < kept.length ? '\n' : ''), color(i + 10), false
    ]), 'first retained line keeps its own color after line trimming');
    await terminal.stop();
  }
  {
    const lines = Array.from({ length: 130 }, (_, i) => scrollbackLine('S', i));
    const { terminal, sink } = await scrollbackClient(100);
    sink.onItem({ type: 'output', sequence: 41, data: '\x1b[35m' + lines.join('\r\n') });
    const expected = lines.slice(-120).join('\n');
    assert.equal(terminal.transcript(), expected,
      'persistent SGR output trims only by whole lines');
    expectRuns(terminal, [[expected, 35, false]],
      'first retained line keeps coloring that began before trimmed scrollback');
    await terminal.stop();
  }
  {
    const { terminal, sink } = await scrollbackClient(0);
    const rows = Array.from({ length: 20 }, (_, i) => String(i));
    sink.onItem({ type: 'output', sequence: 41, data: rows.join('\n') });
    terminal.fitViewport(60, 12);
    assert.equal(terminal.transcript(), rows.join('\n'), 'pending resize preserves output');
    sink.onItem({ type: 'ack', sequence: 1 });
    assert.equal(terminal.transcript(), rows.slice(-12).join('\n'), 'accepted resize applies new screen height');
    sink.onItem({ type: 'output', sequence: 42, data: '\rnext\r\n' });
    assert.equal(terminal.transcript(), rows.slice(-11, -1).concat('next', '').join('\n'));
    await terminal.stop();
  }
  // 自然退出保留终态输出与退出码，不再输入、调整尺寸或重连；显式释放仍关闭终端。
  {
    const { terminal, open, baseline, messages, inputs, closes, carrier, timers } = mock(code);
    const sink = await open();
    sink.onItem(baseline);
    await terminal.send('echo bye');
    sink.onItem({ type: 'ack', sequence: 1 });
    sink.onItem({ type: 'output', sequence: 41, data: 'bye\r\n' });
    const finalOutput = terminal.transcript();
    assert.equal(finalOutput, '$ bye\n');
    sink.onItem({ type: 'state', info: { ...baseline.info, state: 'exited', exitCode: 7 }, writable: false });
    await settle();
    assert.equal(phaseOf(terminal), 'exited', 'natural exit sets client phase');
    assert.equal(terminal.exitCode, 7, 'natural exit keeps numeric exit code');
    assert.equal(terminal.writable, false, 'exited terminal is not writable');
    assert.equal(terminal.transcript(), finalOutput, 'natural exit keeps final output');
    assert.equal(closes().length, 0, 'natural exit does not close the shell');

    const inputsBefore = inputs().length;
    await terminal.send('after-exit');
    await terminal.sendKey('Enter');
    terminal.fitViewport(30, 10);
    assert.equal(inputs().length, inputsBefore, 'exited terminal accepts no input or resize');
    const wireBefore = messages.length;
    terminal.reconnect();
    terminal.reconnect();
    assert.equal(messages.length, wireBefore, 'exited terminal never reconnects');
    assert.equal(phaseOf(terminal), 'exited');
    assert.equal(terminal.exitCode, 7);
    assert.equal(terminal.transcript(), finalOutput);

    sink.onError('carrier/closed', 'ignored');
    sink.onEnd();
    await settle();
    assert.equal(phaseOf(terminal), 'exited', 'stream end after exit is not a disconnect');
    assert.equal(terminal.exitCode, 7, 'stream end after exit keeps exit code');
    assert.equal(terminal.transcript(), finalOutput, 'stream end after exit keeps output');
    assert.equal(closes().length, 0, 'stream end after exit does not close the shell');

    await terminal.stop();
    assert.equal(closes().length, 1, 'explicit release closes an exited terminal');
    assert.equal(closes()[0].args.id, baseline.info.id);
    assert.equal(terminal.status, 'closed');
    await terminal.stop();
    assert.equal(closes().length, 1, 'explicit release closes an exited terminal once');
    assert.equal(carrier.streams.size + timers.size, 0, 'explicit release clears exited streams and timers');
  }
  {
    const { terminal, openTerminal, info, baseline, messages, inputs, closes, carrier, timers } = mock(code);
    const { sink } = await openTerminal(terminal, info);
    sink.onItem({ ...baseline, screen: '$ echo done\r\ndone\r\n', writable: false,
      info: { ...info, state: 'exited', exitCode: 0 } });
    await settle();
    assert.equal(phaseOf(terminal), 'exited', 'exited snapshot sets client phase');
    assert.equal(terminal.exitCode, 0, 'zero exit code is preserved');
    assert.equal(terminal.writable, false);
    assert.equal(terminal.transcript(), '$ echo done\ndone\n', 'exited snapshot keeps final screen');
    assert.equal(closes().length, 0, 'exited snapshot does not close the shell');
    await terminal.send('x');
    terminal.fitViewport(30, 10);
    assert.equal(inputs().length, 0, 'exited snapshot accepts no input');
    const wireBefore = messages.length;
    terminal.reconnect();
    assert.equal(messages.length, wireBefore, 'exited snapshot never reconnects');
    await terminal.stop();
    assert.equal(closes().length, 1);
    assert.equal(carrier.streams.size + timers.size, 0);
  }
  {
    const { terminal, open, baseline, closes } = mock(code);
    const sink = await open();
    sink.onItem(baseline);
    sink.onItem({ type: 'state', info: { ...baseline.info, state: 'exited' }, writable: false });
    await settle();
    assert.equal(phaseOf(terminal), 'exited', 'exit without code still enters exited');
    assert.equal(terminal.exitCode, undefined, 'missing exit code stays undefined');
    assert.equal(terminal.writable, false);
    assert.equal(terminal.transcript(), '$ ');
    await terminal.stop();
    assert.equal(closes().length, 1);
  }
  {
    const AGENT = 'agent-exit';
    const { observe, openTerminal, infoFor, baseline, messages, inputs, closes, creates, carrier, timers } = mock(code);
    const agent = observe(AGENT);
    const agentInfo = infoFor(AGENT, { origin: 'agent', control: 'user' });
    const opened = await openTerminal(agent, agentInfo);
    opened.sink.onItem({ ...baseline, screen: '$ ', writable: true, info: agentInfo });
    opened.sink.onItem({ type: 'output', sequence: 41, data: 'agent done\r\n' });
    opened.sink.onItem({ type: 'state', info: { ...agentInfo, state: 'exited', exitCode: 3 }, writable: false });
    await settle();
    assert.equal(phaseOf(agent), 'exited', 'agent terminal exits naturally');
    assert.equal(agent.exitCode, 3);
    assert.equal(agent.writable, false);
    assert.equal(agent.transcript(), '$ agent done\n');
    assert.equal(await agent.handBack(true), 'unavailable', 'exited agent terminal cannot hand back');
    const wireBefore = messages.length;
    agent.reconnect();
    assert.equal(messages.length, wireBefore, 'exited agent terminal never reconnects');
    await agent.send('after-exit');
    await agent.sendKey('Enter');
    assert.equal(inputs().length, 0, 'exited agent terminal rejects input');
    await agent.stop();
    assert.equal(closes().length, 0, 'agent terminal never closes');
    assert.equal(creates().length, 0);
    assert.equal(carrier.streams.size + timers.size, 0);
  }
  // 断连、失败和切换会话都不是自然退出。
  {
    const { terminal, state, open, baseline, closes } = mock(code);
    const sink = await open();
    sink.onItem(baseline);
    state.session = 'other';
    sink.onItem({ type: 'state', info: { ...baseline.info, state: 'exited', exitCode: 9 }, writable: false });
    await settle();
    assert.notEqual(phaseOf(terminal), 'exited', 'stale session exit is not applied');
    assert.equal(terminal.exitCode, undefined, 'stale session exit code is ignored');
    assert.equal(closes().length, 1, 'session switch releases owned terminal');
  }
  {
    const { terminal, open, baseline, closes } = mock(code);
    const sink = await open();
    sink.onItem(baseline);
    sink.onItem({ type: 'state', info: { ...baseline.info, state: 'failed' }, writable: false });
    await settle();
    assert.notEqual(phaseOf(terminal), 'exited', 'host failure is not a natural exit');
    assert.equal(terminal.exitCode, undefined, 'host failure carries no exit code');
    await terminal.stop();
    assert.ok(closes().length >= 1);
  }
  // 多行脚本仅限本机用户终端，按 ANSI-C 单参数打包为一次尾 CR 写入。
  {
    const { terminal, state, open, baseline, inputs } = mock(code);
    state.maxInputBytes = 1024;
    state.host = terminal.hostId = '';
    const sink = await open();
    sink.onItem(baseline);
    const script = ["echo 'single' \"$HOME\" \\n $x", 'echo "two"'].join('\n');
    await terminal.sendScript(script);
    assert.equal(inputs().length, 1, 'script is exactly one write');
    assert.deepEqual(JSON.parse(JSON.stringify(inputs()[0].value)),
      { type: 'write', sequence: 1, typed: true, data: inputs()[0].value.data });
    assert.equal(unpackScript(inputs()[0].value.data, 'bash'), script, 'round-trip quotes, backslash, variables and newline');
    await terminal.sendScript('echo blocked\necho again');
    assert.equal(inputs().length, 1, 'no resend before ACK');
    assert.equal(terminal.pending, true);
    sink.onItem({ type: 'ack', sequence: 1 });
    assert.equal(terminal.pending, false);
    assert.equal(terminal.historyCount(), 1);
    assert.equal(terminal.historyUp(''), script, 'history keeps raw script, not packed command');
    assert.equal(terminal.historyDown(), '');
    await terminal.sendScript('echo one\r\necho two\r\n');
    assert.equal(inputs().length, 2);
    assert.equal(unpackScript(inputs()[1].value.data, 'bash'), 'echo one\necho two\n', 'CRLF normalized to LF');
    sink.onItem({ type: 'ack', sequence: 2 });
    await terminal.sendScript('echo denied\necho again');
    assert.equal(inputs().length, 3);
    sink.onItem({ type: 'ack', sequence: 3, refusal: 'read-only' });
    assert.equal(terminal.writable, false, 'remote refusal stops script input');
    assert.equal(terminal.historyCount(), 2, 'refused script not recorded');
    await terminal.sendScript('echo after-refusal\n');
    assert.equal(inputs().length, 3, 'no script after refusal');
    await terminal.stop();
  }
  {
    const { terminal, state, open, baseline, inputs } = mock(code);
    state.maxInputBytes = 1024;
    state.host = terminal.hostId = '';
    const sink = await open();
    sink.onItem(baseline);
    for (const bad of ['echo no newline', '', 'echo a\recho b\n', 'echo a\rb\n',
      'echo a\tb\n', 'echo a\x1bb\n', 'echo a\x00b\n', 'echo a\x7fb\n', 'echo a\x07b\n']) {
      await terminal.sendScript(bad);
      assert.equal(inputs().length, 0, 'reject invalid script: ' + JSON.stringify(bad));
      assert.equal(terminal.pending, false);
    }
    await terminal.stop();
  }
  {
    const { terminal, state, openTerminal, inputs, baseline, info } = mock(code);
    state.maxInputBytes = 1024;
    state.host = terminal.hostId = '';
    const { sink } = await openTerminal(terminal, info, '/bin/sh');
    sink.onItem(baseline);
    await terminal.sendScript('echo one\necho two');
    assert.equal(inputs().length, 1);
    assert.equal(unpackScript(inputs()[0].value.data, 'sh'), 'echo one\necho two', '/bin/sh local wrapper');
    sink.onItem({ type: 'ack', sequence: 1 });
    await terminal.send('echo ok');
    assert.equal(inputs().length, 2);
    assert.equal(inputs()[1].value.data, "/bin/sh -c 'echo ok'\r", 'single-line send unchanged');
    sink.onItem({ type: 'ack', sequence: 2 });
    await terminal.send('one\ntwo');
    assert.equal(inputs().length, 2, 'single-line send still rejects multiline');
    await terminal.stop();
  }
  {
    const { terminal, open, baseline, inputs } = mock(code);
    const sink = await open();
    sink.onItem(baseline);
    await terminal.sendScript('echo remote\necho denied');
    assert.equal(inputs().length, 0, 'remote terminal rejects scripts');
    await terminal.stop();
  }
  {
    const { observe, state, openTerminal, infoFor, inputs, baseline } = mock(code);
    state.host = '';
    const agent = observe('agent-local-script', 'S', '');
    const agentInfo = infoFor('agent-local-script', { origin: 'agent', control: 'user' });
    const { sink } = await openTerminal(agent, agentInfo);
    sink.onItem({ ...baseline, info: agentInfo });
    await agent.sendScript('echo agent\necho denied');
    assert.equal(inputs().length, 0, 'agent terminal rejects scripts');
    await agent.stop();
  }
  {
    const { terminal, state, open, baseline, inputs } = mock(code);
    state.host = terminal.hostId = '';
    const sink = await open();
    sink.onItem(baseline);
    await terminal.sendScript('echo ' + 'x'.repeat(600) + '\necho end');
    assert.equal(inputs().length, 0, 'oversize script rejected');
    assert.equal(terminal.pending, false);
    await terminal.sendScript('echo ok\necho end');
    assert.equal(inputs().length, 1, 'script within input limit accepted');
    await terminal.stop();
  }
  {
    for (const writable of [false,true]) {
      const f = mock(code);
      const id = 'model-rename';
      const client = f.observe(id);
      const info = f.infoFor(id, {origin:'agent',control:'agent'});
      const {sink} = await f.openTerminal(client,info);
      assert.equal(await client.rename('early'),false,'require validated Agent snapshot');
      assert.equal(f.renames().length,0);
      sink.onItem({type:'snapshot',sequence:5,screen:'banner',writable,info});
      const before = f.messages.length;
      assert.equal(await client.rename('  Preview  '),true,'observed Agent rename');
      assert.deepEqual({...f.renames()[0].args},{agentId:'S',id,title:'Preview'});
      assert.equal(client.control,'agent');
      assert.equal(client.writable,writable);
      assert.equal(client.canReturn,false);
      assert.equal(f.messages.length,before);
      assert.equal(f.inputs().length + f.handBacks().length + f.creates().length,0);
      f.state.renameFails=true;
      assert.equal(await client.rename('rejected'),false);
      f.state.session='other';
      assert.equal(await client.rename('stale'),false);
      assert.equal(f.renames().length,2);
      await client.stop();
      assert.equal(f.closes().length,0);
    }
  }
}

for (const ref of panel.matchAll(/\$r\('app\.string\.([^']+)'\)/g)) {
  assert.ok(resources.some(row => row.name === ref[1] && row.value), ref[1]);
}
const teardown = method(panel, 'aboutToDisappear');
assert.match(teardown, /shelf\.parkForReturn === this\.parkHandler\) \{\s*shelf\.parkForReturn = undefined;/);
assert.match(teardown, /this\.parkHandler = undefined;\s*this\.release\(\);\s*\}$/, 'unregister before releasing remaining terminals');
assert.doesNotMatch(teardown, /\breturn\b/, 'terminal teardown must not skip release');
assert.match(panel, /@Watch\('onTargetChanged'\) sessionId/);
assert.match(panel, /@Watch\('onTargetChanged'\) hostId/);
assert.match(panel, /copyOption\(CopyOptions\.LocalDevice\)/, 'copy support retained');
for (const name of ['prev', 'next', 'clear']) {
  assert.ok(resources.some(row => row.name === 'mobile_terminal_' + name && row.value), name);
  assert.ok(resources.some(row => row.name === 'mobile_terminal_' + name + '_accessibility' && row.value), name);
  assert.match(panel, new RegExp("accessibilityText\\(\\$r\\('app\\.string\\.mobile_terminal_" + name + "_accessibility'\\)\\)"));
}
const recallBodies = [...panel.matchAll(/private (recallPrevious|recallNext|clearDisplay)\((?:tabId\?: string)?\): void \{([\s\S]*?)\n  \}/g)];
assert.equal(recallBodies.length, 3);
for (const [, name, body] of recallBodies) {
  assert.ok(!/\.send\(|stream|terminal\//.test(body), name + ' must stay local');
}
assert.match(panel, /private recallPrevious\(tabId\?: string\): void \{[\s\S]*?historyUp\(this\.line\)[\s\S]*?\n  \}/);
assert.match(panel, /private recallNext\(tabId\?: string\): void \{[\s\S]*?historyDown\(\)[\s\S]*?\n  \}/);
assert.match(panel, /private clearDisplay\(\): void \{[\s\S]*?clearScreen\(\)[\s\S]*?\n  \}/);
assert.match(panel, /systemMaterial\(actionButtonMaterial\(this\.canStart\(\) \? accentTint\(\) : dangerTint\(\)\)\)/,
  'bottom immersive button retained');
assert.match(panel, /systemMaterial\(actionButtonMaterial\(accentTint\(\)\)\)/, 'run button retained');

// Terminal find renders a read-only MobileFileReader over an open-time transcript snapshot.
// It is optional on older baselines so the original terminal replay stays intact.
function panelMethod(text, name) {
  const found = text.match(new RegExp('^  (?:private\\s+)?(?:async\\s+)?' + name + '\\([\\s\\S]*?^  \\}', 'm'));
  return found ? found[0] : '';
}

function verifyTerminalFind(panelSource, resourceRows) {
  const readerSource = read(mobile + 'MobileWorkspace.ets');
  assert.match(panelSource, /import\s*\{[^}]*\bMobileFileReader\b[^}]*\}\s*from\s*'\.\/MobileWorkspace'/,
    'terminal find reuses MobileFileReader');
  assert.match(panelSource,
    /^\s*(?:@\w+(?:\([^)]*\))?\s+)*(?:private\s+)?findPage\??:\s*(?:FilePreview(?:\s*\|\s*undefined)?|undefined\s*\|\s*FilePreview)\b/m,
    'terminal find keeps a FilePreview snapshot');
  const openBody = panelMethod(panelSource, 'openFind');
  const closeBody = panelMethod(panelSource, 'closeFind');
  const refreshBody = panelMethod(panelSource, 'refreshFind');
  assert.match(openBody, /^\s*(?:private\s+)?openFind\(\): void \{/, 'terminal find needs openFind(): void');
  assert.match(closeBody, /^\s*(?:private\s+)?closeFind\(\): void \{/, 'terminal find needs closeFind(): void');
  assert.match(openBody, /this\.page\s*=\s*'terminalFind'/, 'openFind enters terminalFind');
  assert.match(closeBody, /this\.page\s*=\s*''/, 'closeFind returns to the terminal');
  assert.match(panelSource, /^\s*@State\s+(?:private\s+)?findNewer\s*:\s*boolean\b[^;\n]*;/m,
    'terminal find tracks findNewer state');
  assert.match(panelSource, /^\s*private\s+findTab\s*:\s*string\b[^;\n]*;/m,
    'terminal find records the searched tab');
  assert.match(refreshBody, /^\s*private\s+refreshFind\(\): void \{/, 'terminal find needs private refreshFind(): void');
  assert.match(openBody, /this\.findTab\s*=\s*this\.activeId\s*;/, 'openFind records activeId');
  assert.match(refreshBody, /this\.alive\b/, 'refreshFind checks alive');
  assert.match(refreshBody, /this\.findOpen\s*\(\s*\)/, 'refreshFind checks findOpen');
  assert.match(refreshBody, /this\.findTab\b[\s\S]*this\.activeId\b|this\.activeId\b[\s\S]*this\.findTab\b/,
    'refreshFind checks the searched tab is still active');
  assert.match(refreshBody, /this\.activeTab\s*\(\s*\)/, 'refreshFind resolves activeTab');
  assert.match(refreshBody, /\.client\b/, 'refreshFind checks activeTab().client');
  assert.match(refreshBody, /\.transcript\s*\(\s*\)/, 'refreshFind reads client transcript');
  assert.match(refreshBody, /this\.findPage\s*=/, 'refreshFind replaces findPage');
  assert.match(refreshBody, /this\.findNewer\s*=\s*false\s*;/, 'refreshFind clears findNewer');

  const start = panelSource.indexOf('MobileFileReader({');
  assert.ok(start >= 0, 'terminal find must render MobileFileReader');
  let depth = 0, quote = '', escaped = false, end = -1;
  for (let i = panelSource.indexOf('{', start); i < panelSource.length; i++) {
    const ch = panelSource[i];
    if (quote) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue; }
    if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) { end = i + 1; break; }
  }
  assert.ok(end > start, 'unterminated MobileFileReader call');
  const readerCall = panelSource.slice(start, end);
  assert.match(readerCall, /\bpage\s*:\s*(?:this\.findPage\b|this\.[A-Za-z_$][A-Za-z0-9_$]*\s*\(\s*\))/,
    'reader receives the snapshot page');
  assert.match(readerCall, /\bsearchOnly\s*:\s*true\b/, 'terminal find is searchOnly');
  assert.match(readerCall, /\bterminalSearch\s*:\s*true\b/, 'terminal find enables terminalSearch');
  assert.match(readerCall, /\breadOnly\s*:\s*true\b/, 'terminal find is readOnly');
  assert.match(readerCall, /onCloseSearch\s*:\s*[\s\S]{0,140}?\bcloseFind\s*\(/,
    'reader close returns to the terminal');
  const findBodies = [openBody, closeBody, refreshBody, readerCall].join('\n');
  assert.doesNotMatch(findBodies,
    /\.send\s*\(|\.sendItem\s*\(|\.sendKey\s*\(|\.write\s*\(|\.stop\s*\(|\.reconnect\s*\(|\.clearScreen\s*\(|\.fitViewport\s*\(|terminal\//,
    'terminal find never writes to the terminal');
  assert.doesNotMatch(refreshBody,
    /\b(?:selectTab|viewAgent|startTerminal|restartActive|removeTab|closeActive|switchTab|changeTab|activateTab|resumeOutput|revealTab|positionTranscript)\s*\(|this\.tabs\s*=|this\.activeId\s*=|this\.transcriptScroller\b|this\.tabScroller\b|\.scroll(?:Edge|To|ToIndex|By)?\s*\(|Scroller\b/,
    'terminal find refresh never switches tabs or scrolls');

  const withoutOpen = panelSource.replace(openBody, '');
  assert.match(withoutOpen, /this\.openFind\(\)/, 'terminal find needs a UI entry');
  const outsideFind = withoutOpen.replace(closeBody, '');
  assert.match(outsideFind, /this\.page\s*===\s*'terminalFind'|'terminalFind'\s*===\s*this\.page/,
    'terminal find gates on terminalFind page');
  assert.ok(resourceRows.some(row => row.name === 'mobile_terminal_find' && row.value),
    'mobile_terminal_find label');
  assert.ok(resourceRows.some(row => row.name === 'mobile_terminal_find_hint' && row.value),
    'mobile_terminal_find_hint placeholder');
  assert.match(readerSource, /@Prop\s+terminalSearch\s*:\s*boolean\s*=\s*false;/, 'reader supports terminalSearch');
  assert.match(readerSource, /this\.terminalSearch\s*\?\s*\$r\('app\.string\.mobile_terminal_find_hint'\)/,
    'terminal search uses its own hint');
  assert.match(readerSource, /if \(this\.searchOnly\) this\.openFind\(\);/, 'searchOnly opens reader find');
  assert.match(readerSource, /if \(this\.searchOnly\) this\.onCloseSearch\(\);/, 'searchOnly closes via host');

  const pending = ['openFind', 'closeFind', 'refreshFind'];
  const seen = new Set();
  const methods = [];
  while (pending.length) {
    const name = pending.pop();
    if (seen.has(name)) continue;
    seen.add(name);
    const body = panelMethod(panelSource, name);
    if (!body) {
      if (name === 'openFind' || name === 'closeFind' || name === 'refreshFind') {
        assert.fail('missing terminal find method ' + name);
      }
      continue;
    }
    methods.push(body);
    for (const match of body.matchAll(/this\.([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/g)) {
      if (!seen.has(match[1])) pending.push(match[1]);
    }
  }
  let Panel;
  try {
    ({ Panel } = runInNewContext(stripTypeScriptTypes('class Panel {\n' + methods.join('\n') + '\n}\n({ Panel })'), {
      PreviewKind: { TEXT: 'text', MARKDOWN: 'markdown', CODE: 'code', IMAGE: 'image', BINARY: 'binary', TOO_LARGE: 'too_large' },
      TERMINAL_FIT_DEBOUNCE_MS: 160,
      $r: key => key, getContext: () => ({}), localized: (_ctx, value) => String(value),
      localizedOr: (_ctx, value) => String(value), formatBytes: value => String(value),
      setTimeout: () => 0, clearTimeout: () => {}
    }));
  } catch (err) {
    assert.fail('terminal find replay compile failed: ' + (err && err.message ? err.message : err));
  }
  const events = [];
  const blocked = name => (..._args) => { events.push(name); throw new Error('terminal find must not ' + name); };
  const tab = { id: 'terminal-1', title: '构建', transcript: '', phase: 'ready',
    client: { send: blocked('send'), sendKey: blocked('sendKey'), stop: blocked('stop'),
      reconnect: blocked('reconnect'), clearScreen: blocked('clearScreen'), fitViewport: blocked('fitViewport') } };
  const host = Object.assign(new Panel(), {
    tabs: [], activeId: '', transcript: '', page: '', phase: 'ready', findPage: undefined,
    renaming: false, editingId: '', alive: false, fitTimer: -1, fitToken: 0,
    getUIContext: () => ({ getFocusController: () => ({ clearFocus() {} }),
      getPromptAction: () => ({ showToast() {} }) })
  });
  host.openFind();
  assert.notEqual(host.page, 'terminalFind', 'terminal find requires an active tab');
  assert.equal(host.findPage, undefined);
  host.tabs = [tab];
  host.activeId = tab.id;
  host.openFind();
  assert.notEqual(host.page, 'terminalFind', 'terminal find requires current output');
  assert.equal(host.findPage, undefined);
  tab.transcript = '$ ls\r\nfile\r\n';
  host.transcript = tab.transcript;
  host.openFind();
  assert.equal(host.page, 'terminalFind', 'openFind opens terminalFind');
  const snapshot = host.findPage;
  assert.ok(snapshot && typeof snapshot === 'object', 'openFind saves a FilePreview snapshot');
  assert.equal(snapshot.text, tab.transcript, 'terminal snapshot contains current output');
  assert.equal(snapshot.kind, 'text', 'terminal snapshot is a plain text page');
  assert.ok(typeof snapshot.path === 'string' && snapshot.path.length > 0, 'terminal snapshot path');
  assert.ok(typeof snapshot.name === 'string' && snapshot.name.length > 0, 'terminal snapshot name');
  assert.equal(snapshot.truncated, false, 'terminal snapshot is complete');
  assert.equal(typeof snapshot.size, 'number', 'terminal snapshot size');
  tab.transcript = 'later output';
  assert.equal(host.findPage.text, '$ ls\r\nfile\r\n', 'find searches the open-time snapshot');
  host.closeFind();
  assert.equal(host.page, '', 'closeFind returns to the terminal');
  host.transcript = tab.transcript;
  host.openFind();
  assert.equal(host.page, 'terminalFind', 'reopening enters terminalFind');
  assert.equal(host.findPage.text, 'later output', 'reopening snapshots current output');
  host.closeFind();
  assert.equal(host.page, '', 'closeFind returns again');
  assert.equal(events.length, 0, 'terminal find never writes to the shell');

  // Refresh replaces only the find snapshot with the active client's newest transcript.
  const refreshEvents = [];
  let transcriptReads = 0;
  let liveTranscript = '$ ls\r\nold output\r\n';
  const refuse = name => (..._args) => {
    refreshEvents.push(name);
    throw new Error('terminal find refresh must not ' + name);
  };
  const refreshClient = () => ({
    send: refuse('send'), sendKey: refuse('sendKey'), stop: refuse('stop'),
    reconnect: refuse('reconnect'), clearScreen: refuse('clearScreen'), fitViewport: refuse('fitViewport'),
    transcript: () => { transcriptReads++; return liveTranscript; }
  });
  const first = { id: 'terminal-1', title: '构建', transcript: '$ ls\r\nold output\r\n', phase: 'ready',
    client: refreshClient() };
  const second = { id: 'terminal-2', title: '日志', transcript: '$ other\r\n', phase: 'ready',
    client: refreshClient() };
  const scroller = {
    scrollEdge: refuse('scrollEdge'), scrollTo: refuse('scrollTo'), scrollBy: refuse('scrollBy'),
    scrollToIndex: refuse('scrollToIndex')
  };
  const refreshHost = Object.assign(new Panel(), {
    tabs: [first, second], activeId: first.id, transcript: first.transcript, page: '', phase: 'ready',
    findPage: undefined, findTab: '', findNewer: false, newer: false,
    renaming: false, editingId: '', alive: true, fitTimer: -1, fitToken: 0,
    transcriptScroller: scroller, tabScroller: scroller,
    selectTab: refuse('selectTab'), switchTab: refuse('switchTab'), startTerminal: refuse('startTerminal'),
    resumeOutput: refuse('resumeOutput'), revealTab: refuse('revealTab'),
    positionTranscript: refuse('positionTranscript'),
    getUIContext: () => ({ getFocusController: () => ({ clearFocus() {} }),
      getPromptAction: () => ({ showToast() {} }),
      postFrameCallback: refuse('postFrameCallback') })
  });
  refreshHost.openFind();
  assert.equal(refreshHost.page, 'terminalFind', 'refresh fixture opens terminalFind');
  assert.equal(refreshHost.findTab, first.id, 'openFind records activeId for refresh');
  const initialSnapshot = refreshHost.findPage;
  assert.equal(initialSnapshot.text, liveTranscript);
  transcriptReads = 0;
  liveTranscript = '$ ls\r\nold output\r\nnew line\r\n';
  refreshHost.findNewer = true;
  refreshHost.refreshFind();
  assert.equal(refreshHost.page, 'terminalFind', 'refresh stays on terminalFind');
  assert.equal(refreshHost.findNewer, false, 'refresh clears findNewer');
  assert.notEqual(refreshHost.findPage, initialSnapshot, 'refresh replaces the old snapshot');
  assert.equal(initialSnapshot.text, '$ ls\r\nold output\r\n', 'refresh does not mutate the old snapshot');
  assert.equal(refreshHost.findPage.text, liveTranscript, 'refresh reads newest client transcript');
  assert.equal(refreshHost.findPage.kind, 'text');
  assert.ok(typeof refreshHost.findPage.path === 'string' && refreshHost.findPage.path.length > 0);
  assert.ok(typeof refreshHost.findPage.name === 'string' && refreshHost.findPage.name.length > 0);
  assert.equal(refreshHost.findPage.truncated, false);
  assert.equal(typeof refreshHost.findPage.size, 'number');
  assert.equal(transcriptReads, 1, 'refresh reads client transcript once');
  refreshHost.findNewer = true;
  refreshHost.refreshFind();
  assert.equal(refreshHost.findNewer, false, 'refresh clears findNewer for unchanged output');
  assert.equal(refreshHost.findPage.text, liveTranscript, 'unchanged output keeps current snapshot');

  refreshHost.findNewer = true;
  refreshHost.alive = false;
  let readsBefore = transcriptReads;
  refreshHost.refreshFind();
  assert.equal(refreshHost.findPage.text, liveTranscript, 'refresh is ignored when panel is not alive');
  assert.equal(refreshHost.findNewer, true, 'ignored refresh leaves findNewer');
  assert.equal(transcriptReads, readsBefore, 'not alive never reads transcript');
  refreshHost.alive = true;

  refreshHost.findNewer = true;
  refreshHost.page = '';
  readsBefore = transcriptReads;
  refreshHost.refreshFind();
  assert.equal(refreshHost.page, '', 'refresh never reopens terminalFind');
  assert.equal(refreshHost.findPage.text, liveTranscript, 'refresh outside find leaves snapshot');
  assert.equal(refreshHost.findNewer, true, 'refresh outside find leaves findNewer');
  assert.equal(transcriptReads, readsBefore, 'refresh outside find never reads transcript');
  refreshHost.page = 'terminalFind';

  refreshHost.findNewer = true;
  const beforeSwitch = refreshHost.findPage.text;
  refreshHost.activeId = second.id;
  readsBefore = transcriptReads;
  refreshHost.refreshFind();
  assert.equal(refreshHost.findPage.text, beforeSwitch, 'old tab cannot refresh find snapshot');
  assert.equal(refreshHost.findNewer, true, 'old tab leaves findNewer');
  assert.equal(transcriptReads, readsBefore, 'old tab refresh never reads newer tab transcript');
  refreshHost.activeId = first.id;

  refreshHost.findNewer = true;
  const savedClient = first.client;
  const savedTabs = refreshHost.tabs;
  first.client = undefined;
  readsBefore = transcriptReads;
  refreshHost.refreshFind();
  assert.equal(refreshHost.findPage.text, beforeSwitch, 'missing client cannot refresh');
  assert.equal(refreshHost.findNewer, true, 'missing client leaves findNewer');
  assert.equal(transcriptReads, readsBefore, 'missing client never reads transcript');
  first.client = savedClient;

  refreshHost.tabs = [second];
  refreshHost.findNewer = true;
  readsBefore = transcriptReads;
  refreshHost.refreshFind();
  assert.equal(refreshHost.findPage.text, beforeSwitch, 'missing active tab cannot refresh');
  assert.equal(refreshHost.findNewer, true, 'missing active tab leaves findNewer');
  assert.equal(transcriptReads, readsBefore, 'missing active tab never reads transcript');
  refreshHost.tabs = savedTabs;

  refreshHost.closeFind();
  assert.equal(refreshHost.page, '', 'closeFind leaves terminalFind before refresh check');
  assert.equal(refreshHost.findPage, undefined, 'closeFind clears find snapshot');
  refreshHost.findNewer = true;
  refreshHost.refreshFind();
  assert.equal(refreshHost.page, '', 'closed find cannot refresh');
  assert.equal(refreshHost.findPage, undefined, 'closed find stays dismissed after refresh');
  assert.equal(refreshHost.findNewer, true, 'closed find guard happens before clearing findNewer');
  assert.equal(transcriptReads, readsBefore, 'closed find never reads transcript');
  assert.equal(refreshEvents.length, 0, 'terminal find refresh never sends, switches or scrolls');
}

const findFootprint = /private\s+openFind\s*\(|private\s+closeFind\s*\(|terminalFind|findPage\b/.test(panel);
if (findFootprint) verifyTerminalFind(panel, resources);
else console.log('SKIP mobile terminal find: not present in MobileTerminalPanel on this baseline');

// Feed actual wire envelopes through RemoteMux so a dropped array cannot look like an idle roster.
function verifyRoster(muxSource) {
  const code = [
    read(connection + 'JsonValue.ets').replaceAll('export ', ''),
    'class Mux {', ...['open','cancel','handleFrame'].map(n => method(muxSource.replace('private handleFrame','handleFrame'),n)), '}',
    client.slice(client.indexOf('const TERMINAL_BUNDLE:'),client.indexOf('const OUTPUT_LIMIT:')).replaceAll('export ', ''),
    '({Mux, AgentTerminalSource})'
  ].join('\n');
  let number=0;
  const messages=[], result=[];
  const hub = {snapshot:()=>({selectedSessionId:'S'}),terminalConnection:()=>link};
  const {Mux, AgentTerminalSource}=runInNewContext(stripTypeScriptTypes(code),{
    MuxState:{OPEN:'open'},SessionHub:{shared:()=>hub}, randomId:()=>String(++number),buildArgs:(_,value)=>value
  });
  const transport=Object.assign(new Mux(),{streams:new Map(),isOpen:()=>true,socket:{async send(text){messages.push(JSON.parse(text))}}});
  const link={openStream(endpoint,args,sink){
    const id=transport.open(endpoint,JSON.stringify({args}),sink);
    return ()=>transport.cancel(id);
  }};
  const roster=new AgentTerminalSource();
  assert.equal(roster.watch('wrong',()=>{}),undefined);
  const cancel=roster.watch('S',items=>result.push(items));
  assert.equal(messages[0].endpoint,'terminal/watch');
  assert.deepEqual(messages[0].payload.args,{sessionId:'S'});
  const row={id:'term-1',origin:'agent',state:'running',control:'agent',title:'agent shell'};
  const emit=(value,streamId=messages[0].streamId)=>transport.handleFrame(JSON.stringify({type:'item',streamId,value}));
  emit([row,row,{...row,id:'other',origin:'user'},{...row,id:'done',state:'exited'}]);
  assert.deepEqual(JSON.parse(JSON.stringify(result)),[[{id:'term-1',title:'agent shell',control:'agent'}]]);
  emit([]); assert.equal(result[1].length,0);
  const second=transport.open('session/follow','{}',{onItem:v=>result.push(v)});
  emit([row],second); assert.equal(result.length,2);
  emit({kind:'update'},second); assert.equal(result[2].kind,'update');
  emit([
    {...row,id:'sandbox-readonly',sandboxMode:'read-only'},
    {...row,id:'sandbox-workspace',sandboxMode:'workspace-write'},
    {...row,id:'sandbox-full',sandboxMode:'danger-full-access'}
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(result.at(-1))), [
    {id:'sandbox-readonly',title:'agent shell',control:'agent',sandboxMode:'read-only'},
    {id:'sandbox-workspace',title:'agent shell',control:'agent',sandboxMode:'workspace-write'},
    {id:'sandbox-full',title:'agent shell',control:'agent',sandboxMode:'danger-full-access'}
  ], 'watch carries valid sandbox modes');
  emit([
    {...row,id:'sandbox-missing'},
    {...row,id:'sandbox-empty',sandboxMode:''},
    {...row,id:'sandbox-unknown',sandboxMode:'root'},
    {...row,id:'sandbox-case',sandboxMode:'DANGER-FULL-ACCESS'},
    {...row,id:'sandbox-padded',sandboxMode:' read-only '},
    {...row,id:'sandbox-number',sandboxMode:1},
    {...row,id:'sandbox-null',sandboxMode:null}
  ]);
  const sanitized=result.at(-1);
  assert.deepEqual(JSON.parse(JSON.stringify(sanitized)).map(item=>item.id),
    ['sandbox-missing','sandbox-empty','sandbox-unknown','sandbox-case','sandbox-padded','sandbox-number','sandbox-null'],
    'rows with invalid sandbox modes keep valid identities');
  for (const item of sanitized) {
    assert.equal(Object.prototype.hasOwnProperty.call(item,'sandboxMode'),false,'invalid sandbox mode omitted: '+item.id);
    assert.equal(item.title,'agent shell');
    assert.equal(item.control,'agent');
  }
  cancel();const total=result.length;emit([row]);assert.equal(result.length,total);assert.equal(result.at(-1).length,0);
}
verifyRoster(mux);
assert.throws(()=>verifyRoster(mux.replace("terminalRoster: endpoint === 'terminal/watch'",'terminalRoster: false')),assert.AssertionError);
await verify(client, mux);
if (process.argv.includes('--self-test')) {
  await assert.rejects(verify(client.replace('this.output.setRows(this.gridRows);', ''), mux), /accepted resize/);
  await assert.rejects(verify(client.replace('this.acknowledged++;','this.acknowledged = sequence;'), mux),
    /ack changes across sequence restart/);
  await assert.rejects(verify(client.replace('if (token === this.linkEpoch) { this.interrupted(); }','this.interrupted();'), mux));

  await assert.rejects(verify(client.replace('if (!this.hostId) return;', ''), mux), /no control input/);
  await assert.rejects(verify(client, mux.replace("'type': 'item'", "'type': 'write'")), /input wire/);
  await assert.rejects(verify(client.replace('this.revision === this.hub.terminalHostRevision()', 'true'), mux),
    /stale target/);
  await assert.rejects(verify(client.replace('sequence !== this.outputSequence + 1', 'false'), mux));
  await assert.rejects(verify(client.replace('HISTORY_LIMIT: number = 20', 'HISTORY_LIMIT: number = 99'), mux),
    /history cap/);
  await assert.rejects(verify(client.replace('this.history[this.history.length - 1] === line', 'false'), mux),
    /duplicate/);
  await assert.rejects(verify(client.replace('this.history = [];', ''), mux),
    /stop clears history/);
  await assert.rejects(verify(client.replace("this.observing || !this.writable || this.pending || this.returning || this.resizePending",
    "!this.writable || this.pending || this.returning || this.resizePending"), mux), /agent terminal never resizes/);
  await assert.rejects(verify(client.replace("this.resizeSequence = sequence;", "this.resizeSequence = 0;"), mux));
  await assert.rejects(verify(client.replace("this.acknowledged++;", "this.acknowledged += 2;"), mux));
  await assert.rejects(verify(client.replace('this.output.clear();', 'this.output.text = this.output.text;'), mux),
    /clear only local display buffer/);
  await assert.rejects(verify(client.replace('this.inflight = line;', 'this.inflight = line;\n    this.remember(line);'), mux),
    /not recorded before ack/);
  await assert.rejects(verify(client.replace(
    'if (this.renamePending || !this.canRename()) return false;',
    'if (!this.canRename()) return false;'), mux), /concurrent rename rejected/);
  await assert.rejects(verify(client.replace(
    'if (title.length === 0 || value.length > 120) return false;',
    'if (title.length === 0) return false;'), mux), /oversize title rejected|invalid title sends nothing/);
  await assert.rejects(verify(client.replace(
    'return (this.owned || observed) && this.current() && this.hub.snapshot().connected;',
    'return this.current() && this.hub.snapshot().connected;'), mux), /rename before create rejected/);
  await assert.rejects(verify(client.replace('this.owned || observed','this.owned'),mux),/observed Agent rename/);
  await assert.rejects(verify(client.replace(
    'return renamed?.ok === true && this.canRename();',
    'return renamed?.ok === true;'), mux), /late rename result ignored/);
  await assert.rejects(verify(client.replace(
    'return renamed?.ok === true && this.canRename();',
    'return this.canRename();'), mux), /host rejection is not optimistic/);
  await assert.rejects(verify(client.replace(
    'if (this.observing) {\n      this.retain();\n      return;\n    }', ''), mux),
    /0 !== 1|create must use|agent terminal opens without create/);
  await assert.rejects(verify(client.replace(
    "getString(info, 'origin') !== (this.observing ? 'agent' : 'user')",
    "getString(info, 'origin') !== 'user'"), mux), /agent terminal control/);
  await assert.rejects(verify(client.replace(
    "getString(info, 'id') !== this.id || ", ''), mux), /reject agent snapshot id/);
  await assert.rejects(verify(client.replace(
    "if (this.control !== 'agent' && this.control !== 'user') { this.fail(); return; }", ''), mux),
    /reject agent snapshot control/);
  await assert.rejects(verify(client.replace("'confirmed': confirmed", "'confirmed': true"), mux),
    /explicit handBack confirmation forwarded/);
  await assert.rejects(verify(client.replace(
    'this.pending || this.returning || !this.hub.snapshot().connected',
    'this.pending || !this.hub.snapshot().connected'), mux), /duplicate handBack confirmation rejected/);
  await assert.rejects(verify(client.replace(
    'const singleLine: RegExp = /[\\x00-\\x1f\\x7f]/;', 'const singleLine: RegExp = /$^/;'), mux),
    /reject control characters|single-line send still rejects multiline/);
  const rawScript = client.replace(method(client, 'sendScript'),
    '  async sendScript(script: string): Promise<void> {\n    await this.writeInput(script + \'\\r\', \'\');\n  }');
  await assert.rejects(verify(rawScript, mux), /packed script is one line/);
  const noScript = client.replace(method(client, 'sendScript'),
    '  async sendScript(_script: string): Promise<void> {}');
  await assert.rejects(verify(noScript, mux), /script is exactly one write/);
  await assert.rejects(verify(client.replace(
    '    if (this.allocated) {\n      this.status = \'stopping\';',
    '    if (this.allocated || this.observing) {\n      this.status = \'stopping\';'), mux),
    /close must target|agent terminal stop never closes|agent terminal never closes/);
}
console.log('PASS mobile terminal: create, hold, duplex input, output, acknowledgement, history and clear');
