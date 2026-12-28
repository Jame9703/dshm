import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const mobile = name => read('phone/src/main/ets/mobile/Mobile' + name + '.ets');
const shell = mobile('Shell');
const panel = mobile('SchedulePanel');
const client = mobile('ScheduleClient');
const aliases = read('dshcompat/src/main/ets/Aliases.ets').match(/^export const SCHEDULE_.*$/gm).join('\n');
const endpoints = read('dshcompat/src/main/ets/Endpoints.ets');
for (const method of ['catalog', 'create', 'edit', 'history']) {
  const entry = endpoints.split('#schedule/' + method + "'")[1].split('source:')[0];
  assert.ok(entry.includes('shape: ArgsShape.' + (method === 'catalog' ? 'NONE' : 'REQUEST')));
}
const labels = JSON.parse(read('phone/src/main/resources/base/element/mobile_schedule_panel.json')).string;
function verify(ui, body) {
  for (const part of ["this.openTurnPanel('sessionSchedule')", 'MobileSchedulePanel({', 'valid: this.scheduleGuard()',
    "this.sheet === 'sessionSchedule' ? SheetSize.LARGE", 'this.hub.terminalHostRevision() === host',
    'this.messageSessionCurrent(key, generation)']) assert.ok(ui.includes(part), part);
  for (const part of ["this.confirm('create')", "this.confirm('delete', task)", "this.confirm('resume', task)",
    'if (this.current(token))', 'maskedDisplay(task.prompt)', 'maskedDisplay(task.title)',
    ".width('100%').layoutWeight(1).padding(", '.systemMaterial(actionButtonMaterial(accentTint()))']) {
    assert.ok(body.includes(part), part);
  }
  for (const [key] of (body + ui).matchAll(/mobile_schedule_\w+/g)) {
    assert.ok(labels.some(label => label.name === key && label.value.trim()), key);
  }
}
verify(shell, panel);
const ts = [read('connection/src/main/ets/protocol/JsonValue.ets'), aliases, client].join('\n')
  .replace(/^import .*$/gm, '').replaceAll('export ', '');
const store = read('appstate/src/main/ets/store/SessionHub.ets');
assert.match(store, /eventType === 'user\/message' && attribution === 'schedule' && !split.userAttachments\) \{\s*item.relayKind = 'schedule'/);
assert.ok(shell.includes("entry.item.relayKind === 'schedule' ? maskedDisplay(scheduleNotice(entry.body))"));
const decode = runInNewContext(stripTypeScriptTypes(ts) + '\nscheduleNotice');
const example = '[SCHEDULE REMINDER]\nframing\nschedule_id_json: "id"\noccurrence_at: time\nreminder_prompt_json: "hello\\nthere"';
assert.equal(decode(example), 'hello\nthere');
assert.equal(decode('[SCHEDULE CHANGE]\nnotice\npolicy\nchange: created\nschedule_id_json: "id"\nschedule_title_json: "title"'), 'title');
assert.equal(decode('[SCHEDULE REMINDER BATCH]\nframing\nreminders_json: [{"reminder_prompt":"first"},{"reminder_prompt":"second"}]'), 'first\n\nsecond');
for (const invalid of [example.slice(0, -1), example + '\nextra', 'ordinary prompt', 'reminder_prompt_json: "hello"']) {
  assert.equal(decode(invalid), invalid);
}
const now = '2026-01-01T12:00:00.000Z';
const task = { id: 'T', title: 'test', kind: 'after', prompt: 'hello', status: 'active',
  scheduledAt: now, updatedAt: now, target: { kind: 'session', sessionId: 'S' } };
async function test(source) {
  const snap = { connected: true, selectedSessionId: 'S', archivedSessionIds: [] };
  let host = 1, valid = true, next;
  const requests = [];
  const conn = { async call(method, args, options) {
    assert.equal(options.allowAuthRetry, false);
    requests.push([method, structuredClone(args)]);
    return { ok: true, value: await next };
  } };
  const hub = { snapshot: () => snap, terminalHostRevision: () => host, terminalConnection: () => conn };
  const Client = runInNewContext(stripTypeScriptTypes(source) + '\nMobileScheduleClient', {
    SessionHub: { shared: () => hub }, argsFor: (_, args) => args
  });
  const api = new Client('S', 1, () => valid);
  next = [null, {}, { ...task, id: 'foreign', target: { kind: 'session', sessionId: 'B' } },
    { ...task, id: 'new', target: { kind: 'new', sessionId: 'S' } }, task, task];
  const rows = await api.list();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, 'T');
  assert.deepEqual(requests.pop(), ['schedule/catalog', {}]);
  assert.equal(await api.change({ ...rows[0] }, 'delete'), false);
  assert.equal(await api.change(rows[0], 'resume'), false);
  assert.equal(await api.create('a', 'b', 0), false);
  assert.equal(requests.length, 0);
  next = task;
  const creation = api.create(' test ', ' hello ', 2);
  assert.equal(await api.create('test', 'hello', 2), false);
  assert.equal(await creation, true);
  assert.deepEqual(requests.pop(), ['schedule/create', { title: 'test', prompt: 'hello',
    timing: { kind: 'after', after_seconds: 120 }, target: task.target }]);
  next = { id: 'T', records: ['S', 'B'].map(targetSessionId => ({ targetSessionId, scheduledAt: now, deliveredAt: now })) };
  assert.equal((await api.history(rows[0])).length, 1);
  assert.deepEqual(requests.pop(), ['schedule/history', { id: 'T', limit: 20 }]);
  const paused = { ...task, status: 'paused' };
  for (const [from, action, to] of [[task, 'pause', paused], [paused, 'resume', task], [task, 'delete', { id: 'T', deleted: true }]]) {
    next = [from];
    const [row] = await api.list();
    next = to;
    assert.equal(await api.change(row, action), true);
    assert.deepEqual(requests.pop(), ['schedule/edit', { id: 'T', expectedUpdatedAt: now,
      ...(action === 'delete' ? { action } : { action: 'update', patch: { active: action === 'resume' } }) }]);
    assert.equal(await api.change(row, action), false);
  }
  next = [{ ...task, executionActive: true }];
  assert.equal(await api.change((await api.list())[0], 'delete'), false);
  next = [task];
  const [stale] = await api.list();
  next = undefined;
  assert.equal(await api.list(), undefined);
  assert.equal(await api.change(stale, 'delete'), false);
  next = [task];
  const [conflict] = await api.list();
  next = { error: 'conflict' };
  const count = requests.length;
  assert.equal(await api.change(conflict, 'pause'), false);
  assert.equal(requests.length, count + 1);
  next = [task];
  const late = api.list();
  host++;
  assert.equal(await late, undefined);
  host--;
  for (const patch of [{ connected: false }, { archivedSessionIds: ['S'] }, { subagentReadOnly: true },
    { subagentParentId: 'P' }, { selectedSessionId: 'B' }]) {
    const before = { ...snap };
    Object.assign(snap, patch);
    assert.equal(await api.list(), undefined);
    Object.assign(snap, before);
    delete snap.subagentReadOnly;
    delete snap.subagentParentId;
  }
  valid = false;
  assert.equal(await api.list(), undefined);
}
await test(ts);
if (process.argv.includes('--self-test')) {
  assert.throws(() => verify(shell.replace('MobileSchedulePanel({', ''), panel));
  assert.throws(() => verify(shell, panel.replace("this.confirm('delete', task)", '')));
  for (const [part, replacement] of [["getString(target, 'sessionId') !== session", 'false'],
    ['minutes * 60', 'minutes'], ["'expectedUpdatedAt': task.updatedAt", "'expectedUpdatedAt': ''"],
    ['this.hub.terminalHostRevision() !== this.host', 'false']]) {
    await assert.rejects(() => test(ts.replace(part, replacement)), assert.AssertionError);
  }
}
console.log('Mobile session schedule OK');
