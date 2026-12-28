#!/usr/bin/env node
/** Replay .52 tool/call + tool/result through the actual ArkTS projection and phone diff renderer. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const hub = read('appstate/src/main/ets/store/SessionHub.ets');
const model = read('appstate/src/main/ets/model/Trajectory.ets');
const replies = read('appstate/src/main/ets/model/QuestionReply.ets');
const diff = read('appstate/src/main/ets/model/ToolDiff.ets');
const card = read('phone/src/main/ets/mobile/MobileToolDiff.ets');
const shapes = read('dshcompat/src/main/ets/EventShape.ets');
const json = read('connection/src/main/ets/protocol/JsonValue.ets');
const strings = JSON.parse(read('phone/src/main/resources/base/element/mobile_tool_diff.json')).string;
const plain = obj => obj === undefined ? undefined : JSON.parse(JSON.stringify(obj));

function extract(source, name, member = false) {
  const start = member ? '^  (?:private )?' : 'function ';
  const found = source.match(new RegExp(start + name + '\\([\\s\\S]*?^' + (member ? '  ' : '') + '\\}', 'm'));
  assert.ok(found, name);
  return found[0];
}
function enumOf(source, name) {
  const block = source.match(new RegExp('export enum ' + name + ' \\{[\\s\\S]*?^\\}', 'm'))[0];
  return Object.fromEntries([...block.matchAll(/(\w+)\s*=\s*'([^']+)'/g)].map(m => [m[1], m[2]]));
}
function compile(service, trajectory, view) {
  const code = [
    json, replies.replace(/^import .*$/gm, ''), shapes.match(/export const SESSION_EVENT_SHAPES:[\s\S]*?^\];/m)[0], extract(shapes, 'slotBinding'),
    'const eventShapeOf = type => SESSION_EVENT_SHAPES.find(row => row.type === type);',
    ...['makeItem', 'mergeTrajectoryItem'].map(name => extract(trajectory, name)),
    ...['projectWireRecord', 'resolveSlot', 'splitBlocks', 'isToolCallBlock', 'isReasoningBlock',
      'submittedPlanOf', 'boolSlot', 'applyToolSlots', 'projectToolDiffs', 'textFromBlocks', 'asText'].map(name => extract(service, name)),
    diff.replace(/export enum DiffLineKind \{[\s\S]*?^\}/m, ''),
    view.slice(view.indexOf('const PAGE_ROWS'), view.indexOf('@Component')),
    'class Card {', ...['aboutToAppear', 'reset', 'openHunk', 'caption', 'move'].map(n => extract(view, n, true)), '}',
    '({ projectWireRecord, mergeTrajectoryItem, hasMobileToolDiff, buildDiff, Card })'
  ].join('\n').replaceAll('export ', '');
  return runInNewContext(stripTypeScriptTypes(code), {
    ContentSlot: enumOf(shapes, 'ContentSlot'), TrajectoryKind: enumOf(trajectory, 'TrajectoryKind'),
    ToolState: enumOf(trajectory, 'ToolState'), Speaker: enumOf(trajectory, 'Speaker'), DiffLineKind: enumOf(diff, 'DiffLineKind'),
    isAuditEventType: () => false, isUserAuthoredEvent: () => false, isSystemAuthoredEvent: () => false,
    isConversationVisibleEvent: () => true, classifyEventType: () => 'tool', familyKind: kind => kind, $r: key => key
  });
}

function verify(service, trajectory, view) {
  const { projectWireRecord, mergeTrajectoryItem: merge, hasMobileToolDiff: show, buildDiff, Card } =
    compile(service, trajectory, view);
  const frame = (type, data) => projectWireRecord({ type: 'event', event: { type, seq: 91, surfaceOp: 'append', data } });
  const callId = 'qa-call';
  const proposed = { file_path: 'proposal.txt', old_string: 'old request', new_string: 'new request' };
  const start = (name = 'edit', args = proposed) => frame('tool/call', { name, callId, arguments: JSON.stringify(args) });
  const result = (meta, flags = {}, extra = {}) => frame('tool/result', {
    message: { role: 'tool', source: { kind: 'tool', callId }, toolCallId: callId, isError: false,
      content: [{ type: 'text', text: 'actual output' }], ...flags }, meta, ...extra
  });
  const hunk = { path: 'actual.txt', oldText: 'first\nremove\nlast', newText: 'first\ninsert\nagain\nlast' };
  const next = { path: 'other.txt', oldText: null, newText: 'alpha\nbeta' };
  const meta = { diffs: [{ ...hunk, hidden: 'private-marker' }, next], secret: 'private-marker' };
  const call = start();
  assert.ok(show(call));
  assert.equal(show(start('bash')), false);
  assert.equal(show(start('str_replace_editor', { command: 'view', path: 'x' })), false);
  assert.equal(buildDiff(call, 0).status, 'preview');
  assert.equal(buildDiff(call, 0).path, 'proposal.txt');
  const settled = result(meta);
  assert.deepEqual(plain(settled.toolDiffs), [hunk, next], 'only the three hunk fields are retained');
  assert.doesNotMatch(JSON.stringify(settled), /private-marker/);
  for (const merged of [merge(call, settled), merge(settled, call)]) {
    assert.equal(merged.toolState, 'success');
    assert.equal(merged.toolArgs, JSON.stringify(proposed));
    assert.equal(merged.toolOutput, 'actual output');
    assert.equal(merged.toolDiffStatus, 'applied', 'call order does not change applied diffs');
    const first = buildDiff(merged, 0);
    assert.equal(first.path, hunk.path, 'metadata must supersede the proposal');
    assert.equal(first.status, 'applied');
    assert.equal(first.count, 2);
    assert.equal(first.added, 2);
    assert.equal(first.removed, 1);
    assert.deepEqual(plain(first.rows), [
      { before: '1', after: '1', sign: '', text: 'first' },
      { before: '2', after: '', sign: '−', text: 'remove' },
      { before: '', after: '2', sign: '+', text: 'insert' },
      { before: '', after: '3', sign: '+', text: 'again' },
      { before: '3', after: '4', sign: '', text: 'last' }
    ]);
    const second = buildDiff(merged, 1);
    assert.equal(second.path, next.path);
    assert.equal(second.rows[0].after, '1', 'numbering is local to this hunk');
    assert.equal(second.rows[0].before, '');
    assert.equal(buildDiff(merged, 2).status, 'invalid');
  }

  const patch = start('apply_patch', { patch: 'not rendered as an applied result' });
  const partial = merge(patch, result({ ...meta, stopped: true }));
  assert.equal(buildDiff(partial, 0).status, 'partial');
  assert.equal(buildDiff(partial, 1).added, 2);
  const nested = result(meta, {}, { parentCallId: 'parent' });
  assert.equal(show(merge(call, nested)), false);
  assert.equal(show(merge(nested, call)), false);
  const write = start('write', { file_path: 'new.txt', content: 'proposed only' });
  assert.equal(buildDiff(write, 0).status, 'preview');
  assert.equal(buildDiff(merge(write, result({ operation: 'create', diffs: [] })), 0).status, 'empty');
  assert.equal(buildDiff(merge(write, result(undefined, { meta })), 0).status, 'empty');
  const failed = result(meta, { isError: true });
  assert.equal(failed.toolDiffs, undefined);
  for (const merged of [merge(call, failed), merge(failed, call), merge(settled, failed),
    merge(call, result(meta, {}, { error: { code: 'failure' } }))]) {
    assert.equal(buildDiff(merged, 0).status, 'failed');
    assert.equal(merged.toolDiffs, undefined, 'failed result must not keep reported or stale applied hunks');
  }
  assert.equal(result(meta, { isError: 'false' }).toolDiffStatus, 'invalid');
  assert.equal(result(meta, { source: {} }).toolDiffStatus, 'invalid');
  for (const [status, data] of [
    ['empty', { diffs: [] }], ['stopped', { diffs: [], stopped: true }],
    ['invalid', { diffs: {} }], ['invalid', { diffs: [hunk, { path: 'bad', newText: 'a' }] }],
    ['invalid', { diffs: [{ ...hunk, oldText: 0 }] }], ['invalid', { diffs: [{ ...hunk, newText: null }] }],
    ['invalid', { diffs: [{ ...hunk, path: '   ' }] }], ['invalid', { diffs: [{ ...hunk, path: 'a\u202eb' }] }],
    ['binary', { diffs: [{ ...hunk, oldText: '\0' }] }], ['binary', { diffs: [{ ...hunk, isBinary: true }] }],
    ['truncated', { ...meta, truncated: true }], ['truncated', { diffs: [hunk, { ...next, truncated: true }] }],
    ['large', { diffs: Array(25).fill(hunk) }], ['large', { diffs: [{ ...next, newText: 'x'.repeat(65536) }] }]
  ]) {
    const item = merge(merge(call, settled), result(data));
    assert.equal(item.toolDiffs, undefined);
    assert.equal(buildDiff(item, 0).status, status);
    assert.equal(buildDiff(item, 0).rows.length, 0);
  }
  const render = changes => buildDiff(merge(call, result({ diffs: [{ ...hunk, ...changes }] })), 0);
  assert.equal(render({ oldText: 'x\n'.repeat(251), newText: 'y\n'.repeat(251) }).status, 'large');
  assert.equal(render({ oldText: null, newText: '\n'.repeat(4000) }).status, 'large');
  assert.equal(render({ oldText: 'same', newText: 'same' }).status, 'empty');
  const clipped = render({ oldText: null, newText: 'x'.repeat(319) + '🌈' });
  assert.equal(clipped.clipped, true);
  assert.ok(clipped.rows[0].text.isWellFormed());
  assert.equal(render({ oldText: null, newText: 'x\u202ey' }).rows[0].text, 'x\\u202ey');
  assert.equal(render({ oldText: 'one\ntwo', newText: '' }).removed, 2);
  const panel = Object.assign(new Card(), { item: merge(patch, result({
    diffs: [{ ...next, newText: 'row\n'.repeat(40) + 'last' }, hunk]
  })) });
  panel.aboutToAppear();
  assert.equal(panel.caption(), 'app.string.mobile_diff_applied');
  panel.move(false, 1);
  assert.equal(panel.page, 1);
  panel.move(true, 1);
  assert.equal(panel.page, 0);
  assert.equal(panel.view.path, hunk.path);
  panel.item = failed;
  panel.reset();
  assert.equal(panel.view.rows.length, 0);
  assert.equal(panel.caption(), 'app.string.mobile_diff_failed');
}

verify(hub, model, card);
assert.match(card, /ForEach\(this\.view\.rows\.slice\(this\.page \* PAGE_ROWS,/);
assert.match(card, /@Watch\('reset'\) item: TrajectoryItem/);
const names = new Set(strings.filter(row => row.value.trim()).map(row => row.name));
for (const [, key] of card.matchAll(/\$r\('app\.string\.(\w+)'\)/g)) { assert.ok(names.has(key), '缺失文案 ' + key); }
if (process.argv.includes('--self-test')) {
  for (const [source, before, after] of [
    [hub, "getRecord(data, 'meta')", 'undefined'],
    [hub, 'item.toolState !== ToolState.SUCCESS || getRecord', 'false || getRecord'],
    [hub, "getField(part, 'oldText') === null", 'false'],
    [hub, 'if (parts.length > 24)', 'if (false)'],
    [model, 'merged.toolDiffs = result.toolDiffs;', 'merged.toolDiffs = next.toolDiffs;'],
    [card, "view.status = 'preview';", "view.status = 'applied';"],
    [card, 'else { before++; }', 'else { before += 2; }'],
    [card, 'oldLines * newLines > 250 * 250', 'false']
  ]) {
    const mutant = source.replaceAll(before, after);
    assert.notEqual(source, mutant, before);
    assert.throws(() => verify(source === hub ? mutant : hub, source === model ? mutant : model,
      source === card ? mutant : card), assert.AssertionError, before);
  }
}
console.log('PASS 手机工具差异：真实片段、意图隔离、乱序、失败、二进制、行号、分页和大小上限');
