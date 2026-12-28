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
const panel = read(mobile + 'MobileTerminalPanel.ets');
const resources = JSON.parse(read('phone/src/main/resources/base/element/mobile_terminal.json')).string;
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
  const code = [
    'class Mux {', ...methods, '}',
    'class Link {', ...stream, '}',
    clientSource.slice(clientSource.indexOf('const OUTPUT_LIMIT:')).replace('export class ', 'class '),
    '({ Mux, Link, MobileTerminalClient })'
  ].join('\n');
  return stripTypeScriptTypes(code);
}

function mock(code) {
  const timers = new Map(), messages = [], calls = [];
  let serial = 0;
  const state = { revision: 1, session: 'S', host: 'host', online: true };
  const hub = {
    terminalConnection: () => link, terminalHostRevision: () => state.revision,
    snapshot: () => ({ connected: state.online, selectedSessionId: state.session })
  };
  const field = (obj, key) => obj?.[key];
  const { Mux, Link, MobileTerminalClient } = runInNewContext(code, {
    stringifyJson: JSON.stringify, parseJson: JSON.parse,
    getString: field, getBoolean: field, getNumber: field, getRecord: field,
    randomId: () => 'stream-' + ++serial, randomUuid: () => 'new-terminal',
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
  const info = { id: 'new-terminal', state: 'running', origin: 'user', cwd: '/example' };
  const link = Object.assign(new Link(), {
    mux: carrier,
    async call(endpoint, args, options) {
      calls.push({ endpoint, args, options });
      assert.equal(options.allowAuthRetry, false);
      assert.equal(args.agentId, 'S');
      if (endpoint === 'terminal/environment') return { ok: true, value: { cwd: '/example',
        maxInputBytes: 48, maxBufferedBytes: 4096, maxCols: 70, maxRows: 20 } };
      if (endpoint === 'terminal/create') {
        assert.deepEqual(JSON.parse(JSON.stringify(args.request)), { id: info.id, cols: 70, rows: 20 });
        return state.creation ?? { ok: true, value: info };
      }
      assert.equal(endpoint, 'terminal/close');
      assert.equal(args.id, info.id);
      return { ok: !state.closeFails };
    }
  });
  const terminal = new MobileTerminalClient('S', 'host', () => {});
  const inputs = () => messages.filter(m => m.type === 'item');
  const closes = () => calls.filter(c => c.endpoint === 'terminal/close');
  const open = async () => {
    assert.equal(calls.length + messages.length, 0, 'no automatic opening');
    await terminal.open();
    assert.equal(messages.length, 1);
    assert.equal(messages[0].endpoint, 'terminal/retain');
    assert.deepEqual(messages[0].payload.args, { sessionId: 'S', id: info.id });
    const hold = carrier.streams.get(messages[0].streamId).sink;
    hold.onItem({ type: 'retained' });
    assert.equal(messages[1].endpoint, 'terminal/attach');
    assert.deepEqual(messages[1].payload.args, { agentId: 'S', id: info.id });
    assert.equal(inputs().length, 0, 'opening never sends shell input');
    return carrier.streams.get(messages[1].streamId).sink;
  };
  const baseline = { type: 'snapshot', sequence: 40, screen: '$ ', writable: true, info };
  return { terminal, carrier, messages, inputs, closes, calls, open, baseline, state, info, timers };
}

async function verify(clientSource, muxSource) {
  const code = source(clientSource, muxSource);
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
    assert.equal(closes().length, 1);
    assert.equal(carrier.streams.size, 0);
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
}

for (const ref of panel.matchAll(/\$r\('app\.string\.([^']+)'\)/g)) {
  assert.ok(resources.some(row => row.name === ref[1] && row.value), ref[1]);
}
assert.match(panel, /aboutToDisappear\(\): void \{\s*this\.release\(\)/);
assert.match(panel, /@Watch\('onTargetChanged'\) sessionId/);
assert.match(panel, /@Watch\('onTargetChanged'\) hostId/);
assert.match(panel, /copyOption\(CopyOptions\.LocalDevice\)/, 'copy support retained');
for (const name of ['prev', 'next', 'clear']) {
  assert.ok(resources.some(row => row.name === 'mobile_terminal_' + name && row.value), name);
  assert.ok(resources.some(row => row.name === 'mobile_terminal_' + name + '_accessibility' && row.value), name);
  assert.match(panel, new RegExp("accessibilityText\\(\\$r\\('app\\.string\\.mobile_terminal_" + name + "_accessibility'\\)\\)"));
}
const recallBodies = [...panel.matchAll(/private (recallPrevious|recallNext|clearDisplay)\(\): void \{([\s\S]*?)\n  \}/g)];
assert.equal(recallBodies.length, 3);
for (const [, name, body] of recallBodies) {
  assert.ok(!/\.send\(|stream|terminal\//.test(body), name + ' must stay local');
}
assert.match(panel, /private recallPrevious\(\): void \{[\s\S]*?historyUp\(this\.line\)[\s\S]*?\n  \}/);
assert.match(panel, /private recallNext\(\): void \{[\s\S]*?historyDown\(\)[\s\S]*?\n  \}/);
assert.match(panel, /private clearDisplay\(\): void \{[\s\S]*?clearScreen\(\)[\s\S]*?\n  \}/);
assert.match(panel, /systemMaterial\(actionButtonMaterial\(this\.canStart\(\) \? accentTint\(\) : dangerTint\(\)\)\)/,
  'bottom immersive button retained');
assert.match(panel, /systemMaterial\(actionButtonMaterial\(accentTint\(\)\)\)/, 'run button retained');
await verify(client, mux);
if (process.argv.includes('--self-test')) {
  await assert.rejects(verify(client, mux.replace("'type': 'item'", "'type': 'write'")), /input wire/);
  await assert.rejects(verify(client.replace('this.revision === this.hub.terminalHostRevision()', 'true'), mux),
    /stale target/);
  await assert.rejects(verify(client.replace('sequence !== this.outputSequence + 1', 'false'), mux));
  await assert.rejects(verify(client.replace('HISTORY_LIMIT: number = 20', 'HISTORY_LIMIT: number = 99'), mux),
    /history cap/);
  await assert.rejects(verify(client.replace('this.history[this.history.length - 1] === line', 'false'), mux),
    /duplicate/);
  await assert.rejects(verify(client.replace("this.inflight = '';\n    this.history = [];", "this.inflight = '';"), mux),
    /stop clears history/);
  await assert.rejects(verify(client.replace('this.output.clear();', 'this.output.text = this.output.text;'), mux),
    /clear only local display buffer/);
  await assert.rejects(verify(client.replace('this.inflight = line;', 'this.inflight = line;\n    this.remember(line);'), mux),
    /not recorded before ack/);
}
console.log('PASS mobile terminal: create, hold, duplex input, output, acknowledgement, history and clear');
