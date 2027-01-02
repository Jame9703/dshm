const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createUmlTerminal } = require('../lib/uml-terminal.cjs');
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

test('first wire carries the user command and terminal displays payload before END', async () => {
  const { UmlSession } = require('../lib/uml-session.cjs');
  let emit, wire;
  const s = new UmlSession({ timeoutMs: 0, channel: {
    write(text) { wire = text; }, onData(cb) { emit = cb; },
  } });
  const term = await createUmlTerminal({ argv: ['sh'], cwd: '/allowed' }, async () => s);
  let output = '';
  term.output.on('data', chunk => { output += chunk; });
  await term.write('my-command\r');
  await new Promise(setImmediate);
  assert.match(wire, /my-command/);
  assert.match(wire, /\/allowed/);
  const nonce = /GIN_([0-9a-f]{8})/.exec(wire)[1];
  const marker = `__DSHM_END_${nonce}__`;
  for (const byte of Buffer.from(`noise\n__DSHM_BEGIN_${nonce}__\n中文\r\nprogress${marker}7`)) emit(Buffer.from([byte]));
  assert.equal(output, '$ my-command\r\n中文\r\nprogress');
  assert.equal(s.state, 'busy');
  emit('\n');
  await new Promise(setImmediate);
  assert.equal(output, '$ my-command\r\n中文\r\nprogress\r\n[exit 7]\r\n$ ');
  await term.terminate();
});

test('Input is acknowledged before the guest command completes, with serial execution', async () => {
  const commands = [];
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const terminal = await createUmlTerminal({ argv: ['/bin/sh'] }, async () => ({
    exec: async (cmd) => {
      if (cmd.startsWith('stty')) return { stdout: '', code: 0 };
      commands.push(cmd);
      if (commands.length === 1) await gate;
      return { stdout: String(commands.length), code: 0 };
    },
  }));
  let output = '';
  terminal.output.on('data', (data) => { output += data; });
  await terminal.write('first\r\nsecond\r');
  await flush();
  await new Promise(setImmediate);
  assert.equal(commands.length, 1);
  assert.ok(output.includes('first\r\nsecond\r\n'));
  release();
  await flush();
  assert.equal(commands.length, 2);
  assert.match(commands[0], /first/);
  assert.match(commands[1], /second/);
  await terminal.terminate();
  assert.equal((await terminal.done).signal, 'SIGTERM');
});

test('Input memory is bounded and closed terminals reject new writes', async () => {
  const terminal = await createUmlTerminal({ argv: ['/bin/sh'] }, async () => ({ exec: async () => ({ stdout: '', code: 0 }) }));
  await assert.rejects(terminal.write('x'.repeat(262145)), /队列已满/);
  await terminal.terminate();
  await assert.rejects(terminal.write('echo late\r'), /已结束/);
});

test('Interactive terminal forwards continuous stdin and Ctrl+C as a real tty interrupt', async () => {
  const { UmlSession } = require('../lib/uml-session.cjs');
  const writes = [];
  let emit;
  const s = new UmlSession({ timeoutMs: 0, channel: {
    write(text) { writes.push(text); }, onData(cb) { emit = cb; },
  } });
  const term = await createUmlTerminal({ argv: ['/bin/sh'], cwd: '/allowed', cols: 100, rows: 30 }, async () => s);
  let output = '';
  term.output.on('data', (chunk) => { output += chunk; });
  assert.equal(term.pid, 1, 'terminal reports a stable pseudo pid');
  let revision = (await term.inspectActivity()).revision;
  await term.write('cat\r');
  await new Promise(setImmediate);
  const wire = writes.at(-1);
  assert.match(wire, /stty rows 30 cols 100 echo/, 'tty size is applied per interactive command');
  assert.match(wire, /COLUMNS=100; LINES=30; export COLUMNS LINES/);
  assert.match(wire, /trap ':' INT/);
  assert.equal(/\) 2>&1 <\/dev\/null;/.test(wire), false, 'interactive command keeps console stdin open');
  assert.equal((await term.inspectActivity()).state, 'busy');
  assert.ok((await term.inspectActivity()).revision > revision, 'starting a command bumps the observation revision');
  assert.deepEqual(await term.inspectForeground(), { processGroupId: 2, inputWaiting: false });
  const nonce = /GIN_([0-9a-f]{8})/.exec(wire)[1];
  await term.write('hello');
  await term.write('\u0003');
  assert.equal(writes.at(-2), 'hello', 'running command receives raw stdin');
  assert.equal(writes.at(-1), '\u0003', 'Ctrl+C is delivered as a tty interrupt byte');
  const before = revision;
  await term.resize(120, 40);
  const activity = await term.inspectActivity();
  assert.ok(activity.revision > before, 'resize bumps the observation revision');
  emit(`\n__DSHM_BEGIN_${nonce}__\n^C\r\n__DSHM_END_${nonce}__130\n`);
  await new Promise(setImmediate);
  assert.ok(output.includes('[exit 130]'), 'signal exit code is shown from the real marker');
  assert.ok(output.includes('$ '), 'prompt returns after interrupt');
  assert.equal((await term.inspectActivity()).state, 'idle');
  assert.deepEqual(await term.inspectForeground(), { processGroupId: 1, inputWaiting: true });
  revision = (await term.inspectActivity()).revision;
  await term.write('pwd\r');
  await new Promise(setImmediate);
  assert.match(writes.at(-1), /stty rows 40 cols 120 echo/, 'resize applies to the next interactive command');
  await assert.rejects(term.signalForeground('SIGKILL'), /仅支持 SIGINT/);
  assert.equal(await term.signalForeground('SIGINT'), 2);
  assert.equal(writes.at(-1), '\u0003', 'signalForeground SIGINT hits the foreground process group');
  const nextNonce = /GIN_([0-9a-f]{8})/.exec(writes.find((w) => /stty rows 40 cols 120/.test(w)))[1];
  emit(`__DSHM_BEGIN_${nextNonce}__\n\x03\r\n__DSHM_END_${nextNonce}__130\n`);
  await new Promise(setImmediate);
  await term.terminate();
});
