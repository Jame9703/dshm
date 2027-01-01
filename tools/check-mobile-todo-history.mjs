#!/usr/bin/env node
/** 回放手机待办历史的纯函数与卡片契约；不连接主机、不读写用户数据。 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8').replaceAll('\r', '');
const modelPath = 'phone/src/main/ets/mobile/MobileTodoHistory.ets';
const model = read(modelPath);
const cardPath = 'phone/src/main/ets/mobile/MobileTodoHistoryCard.ets';
let card = '';
try { card = read(cardPath); } catch (error) { card = ''; }
const secret = read('phone/src/main/ets/mobile/MobileSecretDisplay.ets');
const json = read('connection/src/main/ets/protocol/JsonValue.ets');
const ToolState = { PENDING: 'pending', RUNNING: 'running', SUCCESS: 'success', FAILED: 'failed', REJECTED: 'rejected' };
const TrajectoryKind = {
  MESSAGE: 'message', REASONING: 'reasoning', TOOL: 'tool', SUBAGENT: 'subagent', DELIVERABLE: 'deliverable',
  GOAL: 'goal', JOB: 'job', ERROR: 'error', COMPACTION: 'compaction', WORKFLOW: 'workflow'
};

function compile(text) {
  const code = [json, secret, text].join('\n')
    .replace(/^import .*$/gm, '').replace(/^export /gm, '');
  return runInNewContext(
    stripTypeScriptTypes(code + '\n({ todoHistory, pairedTodoCall, statusSymbol })'),
    { ToolState, TrajectoryKind });
}

const todo = (content, status) => ({ content, status });
const itemBase = (id, kind) => ({
  id, kind, at: 0, body: '', reasoning: '', speaker: 'assistant', model: '', elapsedMs: 0, toolName: '',
  callId: '', toolArgs: '', toolState: 'pending', toolOutput: '', subagentName: '', fileName: '', fileSize: 0,
  title: '', progress: '', percent: -1, streaming: false, expanded: false, internal: false
});
const job = (id, snapshot) => ({ ...itemBase(id, TrajectoryKind.JOB), todoSnapshot: snapshot });
const tool = (todos, extra = {}) => ({
  ...itemBase('ev-call-' + (extra.callId ?? 'call-1'), TrajectoryKind.TOOL),
  toolName: 'todo_write', callId: 'call-1', toolArgs: typeof todos === 'string' ? todos : JSON.stringify({ todos }),
  toolState: 'success', toolCallTurn: 2, toolSuccessTurn: 2, ...extra
});
const message = id => ({ ...itemBase(id, TrajectoryKind.MESSAGE) });

function resources() {
  const dir = 'phone/src/main/resources/base/element/';
  const names = new Map();
  for (const file of readdirSync(new URL('../' + dir, import.meta.url))) {
    if (!file.endsWith('.json')) { continue; }
    const parsed = JSON.parse(read(dir + file));
    for (const row of parsed.string ?? []) { names.set(row.name, row.value); }
  }
  return names;
}
const resourceMap = resources();
const plain = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
const same = (actual, expected, message) => assert.deepEqual(plain(actual), expected, message);

function verify(text) {
  const { todoHistory, pairedTodoCall, statusSymbol } = compile(text);

  // 主输入：持久 JOB 快照，按已加载的上一条快照对照。
  const A = [todo('甲', 'completed'), todo('乙', 'in_progress'), todo('丙', 'pending')];
  const B = [todo('乙', 'completed'), todo('甲', 'completed'), todo('丁', 'pending')];
  const j0 = job('j0', A), j1 = job('j1', B), j2 = job('j2', B);
  const h0 = todoHistory(j0, [j0], false);
  same(h0, {
    rows: [
      { content: '甲', status: 'completed', previous: '', change: 'added' },
      { content: '乙', status: 'in_progress', previous: '', change: 'added' },
      { content: '丙', status: 'pending', previous: '', change: 'added' }
    ],
    unchanged: [], ordered: [
      { content: '甲', status: 'completed', previous: '', change: '' },
      { content: '乙', status: 'in_progress', previous: '', change: '' },
      { content: '丙', status: 'pending', previous: '', change: '' }
    ],
    total: 3, done: 1, baseline: 'initial', copy: '1/3\n✓ 甲\n▸ 乙\n· 丙',
    currentCopy: '1/3\n✓ 甲\n▸ 乙\n· 丙'
  });
  const h1 = todoHistory(j1, [j0, j1], true);
  same(h1.rows, [
    { content: '乙', status: 'completed', previous: 'in_progress', change: 'updated' },
    { content: '甲', status: 'completed', previous: 'completed', change: 'moved', fromIndex: 1, toIndex: 2 },
    { content: '丁', status: 'pending', previous: '', change: 'added' },
    { content: '丙', status: 'pending', previous: 'pending', change: 'removed' }
  ]);
  same(h1.unchanged, []);
  assert.equal(h1.baseline, 'previous');
  assert.equal(h1.total, 3);
  assert.equal(h1.done, 2);
  assert.equal(h1.copy, '2/3\n✓ 乙\n✓ 甲\n· 丁\n− · 丙');
  same(h1.ordered, [
    { content: '乙', status: 'completed', previous: '', change: '' },
    { content: '甲', status: 'completed', previous: '', change: '' },
    { content: '丁', status: 'pending', previous: '', change: '' }
  ]);
  assert.equal(h1.currentCopy, '2/3\n✓ 乙\n✓ 甲\n· 丁');
  const h2 = todoHistory(j2, [j0, j1, j2], true);
  assert.equal(h2.baseline, 'previous');
  assert.equal(h2.rows.length, 0);
  same(h2.unchanged.map(row => [row.content, row.change, row.previous]), [
    ['乙', 'unchanged', 'completed'], ['甲', 'unchanged', 'completed'], ['丁', 'unchanged', 'pending']
  ]);
  assert.equal(h2.copy, '2/3\n✓ 乙\n✓ 甲\n· 丁');

  // 仅对照前一份已加载快照：不读当前项或后项，换位置不改结果。
  const later = job('later', [todo('后项', 'completed')]);
  const firstWithLaterFalse = todoHistory(j0, [j0, later], false);
  assert.equal(firstWithLaterFalse.baseline, 'initial');
  assert.equal(firstWithLaterFalse.rows.length, 3);
  assert.ok(firstWithLaterFalse.rows.every(row => row.change === 'added'));
  const firstWithLaterTrue = todoHistory(j0, [j0, later], true);
  assert.equal(firstWithLaterTrue.baseline, 'unavailable');
  assert.ok(firstWithLaterTrue.rows.every(row => row.change === '' && row.previous === ''));
  assert.equal(firstWithLaterTrue.unchanged.length, 0);
  assert.equal(firstWithLaterTrue.copy, '1/3\n✓ 甲\n▸ 乙\n· 丙');
  const reversed = todoHistory(j0, [later, j0], true);
  assert.equal(reversed.baseline, 'previous', '只有排列在前的已加载快照才作基线');
  assert.deepEqual(plain(reversed.rows.map(row => [row.content, row.change, row.previous])), [
    ['甲', 'added', ''], ['乙', 'added', ''], ['丙', 'added', ''], ['后项', 'removed', 'completed']
  ]);

  // 缺页不推断新增；已有前一份快照时正常对照。
  const lone = job('lone', B);
  const hu = todoHistory(lone, [lone], true);
  assert.equal(hu.baseline, 'unavailable');
  same(hu.rows.map(row => [row.content, row.status, row.previous, row.change]), [
    ['乙', 'completed', '', ''], ['甲', 'completed', '', ''], ['丁', 'pending', '', '']
  ]);
  same(hu.unchanged, []);
  assert.equal(hu.total, 3);
  assert.equal(hu.done, 2);
  assert.equal(hu.copy, '2/3\n✓ 乙\n✓ 甲\n· 丁');
  assert.equal(todoHistory(j1, [j0, j1], true).baseline, 'previous');

  // 仅状态变化、顺序不变。
  const px = job('px', [todo('一', 'pending'), todo('二', 'pending')]);
  const cx = job('cx', [todo('一', 'in_progress'), todo('二', 'pending')]);
  const hx = todoHistory(cx, [px, cx], false);
  same(hx.rows, [{ content: '一', status: 'in_progress', previous: 'pending', change: 'updated' }]);
  same(hx.unchanged, [{ content: '二', status: 'pending', previous: 'pending', change: 'unchanged' }]);

  // 空清单：首项空、清空、对照空基线。
  const empty = job('empty', []);
  const he = todoHistory(empty, [empty], false);
  same(he, { rows: [], unchanged: [], ordered: [], total: 0, done: 0, baseline: 'initial', copy: '0/0', currentCopy: '0/0' });
  const cleared = job('cleared', []);
  const hc = todoHistory(cleared, [j0, cleared], false);
  assert.equal(hc.baseline, 'previous');
  same(hc.rows.map(row => [row.content, row.status, row.previous, row.change]), [
    ['甲', 'completed', 'completed', 'removed'],
    ['乙', 'in_progress', 'in_progress', 'removed'],
    ['丙', 'pending', 'pending', 'removed']
  ]);
  assert.equal(hc.copy, '0/0\n− ✓ 甲\n− ▸ 乙\n− · 丙');
  same(hc.ordered, []);
  assert.equal(hc.currentCopy, '0/0');
  const created = job('created', [todo('新', 'pending')]);
  const hnew = todoHistory(created, [empty, created], true);
  assert.equal(hnew.baseline, 'previous');
  same(hnew.rows, [{ content: '新', status: 'pending', previous: '', change: 'added' }]);

  // 畸形/重复快照：拒绝或按边界 unavailable，绝不跳过它误用更早快照。
  const good = job('good', A);
  const bad = job('bad', [{ content: '   ', status: 'pending' }]);
  const afterBad = job('afterBad', B);
  const hbad = todoHistory(afterBad, [good, bad, afterBad], false);
  assert.equal(hbad.baseline, 'unavailable');
  assert.ok(hbad.rows.every(row => row.change === ''));
  const dup = job('dup', [todo('x', 'pending'), todo(' x ', 'completed')]);
  assert.equal(todoHistory(dup, [dup], false), undefined);
  const badStatus = job('badStatus', [todo('x', 'done')]);
  assert.equal(todoHistory(badStatus, [badStatus], false), undefined);
  const plainJob = { ...itemBase('plain', TrajectoryKind.JOB) };
  assert.equal(todoHistory(plainJob, [plainJob], false), undefined);

  // 定位失败：不越界、不把未知位置当首次，也不读别处快照。
  const orphan = job('orphan', B);
  const ho = todoHistory(orphan, [good, later], false);
  assert.equal(ho.baseline, 'unavailable');
  assert.ok(ho.rows.every(row => row.change === ''));

  // 独立、未配对、同轮成功的 todo_write 从安全参数解析。
  const callA = tool(A);
  const ht = todoHistory(callA, [callA], false);
  assert.equal(ht.baseline, 'initial');
  assert.equal(ht.done, 1);
  same(ht.rows.map(row => [row.content, row.change]), [['甲', 'added'], ['乙', 'added'], ['丙', 'added']]);
  const htu = todoHistory(tool(B), [tool(B)], true);
  // 注意：上面两项是不同对象，工具项不在 trajectory 中，应返回 undefined。
  assert.equal(htu, undefined);
  const callB = tool(B);
  const htb = todoHistory(callB, [j0, callB], true);
  assert.equal(htb.baseline, 'previous');
  same(htb.rows.map(row => [row.content, row.change, row.previous]), [
    ['乙', 'updated', 'in_progress'], ['甲', 'moved', 'completed'], ['丁', 'added', ''], ['丙', 'removed', 'pending']
  ]);
  const spaced = tool([todo(' 甲 ', 'completed')], { toolArgs: JSON.stringify({ todos: [{ content: ' 甲 ', status: 'completed' }] }) });
  const hspaced = todoHistory(spaced, [job('p', [todo('甲', 'pending')]), spaced], false);
  assert.equal(hspaced.baseline, 'previous');
  same(hspaced.rows, [{ content: '甲', status: 'completed', previous: 'pending', change: 'updated' }]);
  const emptyTool = tool([]);
  same(todoHistory(emptyTool, [emptyTool], false),
    { rows: [], unchanged: [], ordered: [], total: 0, done: 0, baseline: 'initial', copy: '0/0', currentCopy: '0/0' });
  const orphanTool = tool(A);
  assert.equal(todoHistory(orphanTool, [good], false), undefined);

  const validPairCall = tool(B);
  const validPairJob = job('pair-job', B);
  const invalidCalls = [
    tool(B, { toolName: 'write' }), tool(B, { toolState: 'running' }), tool(B, { toolState: 'failed' }),
    tool(B, { toolState: 'rejected' }), tool(B, { toolState: 'pending' }), tool(B, { toolDiffStatus: 'nested' }),
    tool(B, { toolCallTurn: 0 }), tool(B, { toolCallTurn: undefined }), tool(B, { toolCallTurn: 1.5 }),
    tool(B, { toolCallTurn: NaN }), tool(B, { toolSuccessTurn: undefined }), tool(B, { toolSuccessTurn: 0 }),
    tool(B, { toolSuccessTurn: 3 }), tool(B, { toolSuccessTurn: 1.5 }), tool(B, { callId: '' }),
    tool(B, { callId: 'x'.repeat(257) }), { ...tool(B), kind: TrajectoryKind.MESSAGE }
  ];
  for (const call of invalidCalls) {
    assert.equal(pairedTodoCall(call, validPairJob), false);
    assert.equal(todoHistory(call, [call, validPairJob], false), undefined);
  }
  assert.equal(pairedTodoCall(validPairCall, validPairJob), true);
  assert.equal(todoHistory(validPairCall, [validPairCall, validPairJob], false), undefined);
  const jobHist = todoHistory(validPairJob, [validPairCall, validPairJob], false);
  assert.equal(jobHist.baseline, 'initial');
  assert.equal(jobHist.total, 3);

  const badArgs = [
    '', '{', '[]', '{}', JSON.stringify({ todos: {} }), JSON.stringify({ todos: [1] }),
    JSON.stringify({ todos: [{ content: 'x' }] }), JSON.stringify({ todos: [{ status: 'pending' }] }),
    JSON.stringify({ todos: [{ content: 'x', status: 'done' }] }),
    JSON.stringify({ todos: [{ content: '   ', status: 'pending' }] }),
    JSON.stringify({ todos: [{ content: 'x', status: 'pending' }, { content: ' x ', status: 'completed' }] }),
    JSON.stringify({ todos: [{ content: 'x'.repeat(1025), status: 'pending' }] }),
    JSON.stringify({ todos: Array.from({ length: 257 }, (_, i) => todo('t' + i, 'pending')) }),
    ' '.repeat(65537)
  ];
  for (const args of badArgs) {
    const call = tool('x', { toolArgs: args });
    assert.equal(todoHistory(call, [call], false), undefined, 'reject ' + args.slice(0, 40));
    assert.equal(pairedTodoCall(call, job('same', [{ content: 'x', status: 'pending' }])), false);
  }

  // 配对仅限紧邻后项为已落盘 JOB 快照且逐条一致。
  assert.equal(pairedTodoCall(validPairCall, undefined), false);
  assert.equal(pairedTodoCall(validPairCall, validPairCall), false);
  assert.equal(pairedTodoCall(validPairCall, { ...itemBase('no-snap', TrajectoryKind.JOB) }), false);
  assert.equal(pairedTodoCall(validPairCall, { ...validPairJob, kind: TrajectoryKind.TOOL }), false);
  assert.equal(pairedTodoCall(validPairCall, { ...validPairJob, kind: TrajectoryKind.MESSAGE }), false);
  for (const snapshot of [
    [todo('乙', 'in_progress'), todo('甲', 'completed'), todo('丁', 'pending')],
    [todo('乙', 'completed'), todo('甲', 'pending'), todo('丁', 'pending')],
    [todo('甲', 'completed'), todo('乙', 'completed'), todo('丁', 'pending')],
    [todo('乙', 'completed'), todo('甲', 'completed'), todo('丁', 'pending'), todo('戊', 'pending')],
    [todo('乙', 'completed'), todo('甲', 'completed')],
    [{ content: '乙', status: 'completed' }, { content: '乙', status: 'completed' }],
    undefined
  ]) {
    const next = { ...itemBase('mismatch', TrajectoryKind.JOB) };
    if (snapshot !== undefined) { next.todoSnapshot = snapshot; }
    else { next.todoSnapshot = undefined; }
    assert.equal(pairedTodoCall(validPairCall, next), false);
    const hist = todoHistory(validPairCall, [validPairCall, next], false);
    assert.ok(hist, '未配对应回退到调用参数');
    assert.equal(hist.baseline, 'initial');
    assert.equal(hist.total, 3);
  }
  const between = message('between');
  const nonAdjacent = todoHistory(validPairCall, [validPairCall, between, validPairJob], false);
  assert.ok(nonAdjacent, '中间隔项时不得误配对隐藏调用');
  assert.equal(nonAdjacent.baseline, 'initial');
  const tailCall = todoHistory(validPairCall, [validPairCall], false);
  assert.ok(tailCall);
  assert.equal(tailCall.baseline, 'initial');
  const trimmedPair = tool([todo(' 甲 ', 'completed')], {
    toolArgs: JSON.stringify({ todos: [{ content: ' 甲 ', status: 'completed' }] })
  });
  assert.equal(pairedTodoCall(trimmedPair, job('trimmed', [todo('甲', 'completed')])), true);

  // 标题已脱敏：rows/unchanged/copy 均不得泄露原文，copy 使用 ✓▸· 符号。
  const secretText = 'sk-' + '1234567890'.repeat(3);
  const ms = job('ms', [todo(secretText, 'pending')]);
  const mc = job('mc', [todo(secretText, 'completed'), todo('普通', 'in_progress')]);
  const hm = todoHistory(mc, [ms, mc], false);
  assert.equal(hm.rows[0].change, 'updated');
  assert.notEqual(hm.rows[0].content, secretText);
  assert.match(hm.rows[0].content, /\*/);
  assert.doesNotMatch(hm.rows[0].content, /1234567890/);
  assert.doesNotMatch(hm.copy, /1234567890/);
  assert.match(hm.copy, /\*/);
  assert.match(hm.copy, /✓/);
  assert.match(hm.copy, /▸/);
  assert.doesNotMatch(JSON.stringify(hm), /1234567890/, '结果对象不得含未脱敏标题');
  const mu0 = job('mu0', [todo(secretText, 'pending')]);
  const mu1 = job('mu1', [todo(secretText, 'pending')]);
  const hmu = todoHistory(mu1, [mu0, mu1], false);
  assert.equal(hmu.rows.length, 0);
  assert.match(hmu.unchanged[0].content, /\*/);
  assert.doesNotMatch(hmu.unchanged[0].content, /1234567890/);
  assert.doesNotMatch(JSON.stringify(hmu), /1234567890/);
  assert.equal(statusSymbol('pending'), '·');
  assert.equal(statusSymbol('in_progress'), '▸');
  assert.equal(statusSymbol('completed'), '✓');

  // 未变项夹在两项之间：ordered 按当前真实顺序，currentCopy 不含移除部分。
  const sp = job('sp', [todo('前', 'pending'), todo('中', 'pending'), todo('后', 'in_progress')]);
  const sc = job('sc', [todo('前', 'completed'), todo('中', 'pending'), todo('后', 'completed')]);
  const hs = todoHistory(sc, [sp, sc], false);
  same(hs.rows, [
    { content: '前', status: 'completed', previous: 'pending', change: 'updated' },
    { content: '后', status: 'completed', previous: 'in_progress', change: 'updated' }
  ]);
  same(hs.unchanged, [{ content: '中', status: 'pending', previous: 'pending', change: 'unchanged' }]);
  same(hs.ordered, [
    { content: '前', status: 'completed', previous: '', change: '' },
    { content: '中', status: 'pending', previous: '', change: '' },
    { content: '后', status: 'completed', previous: '', change: '' }
  ]);
  assert.equal(hs.currentCopy, '2/3\n✓ 前\n· 中\n✓ 后');
  assert.equal(hs.copy, hs.currentCopy);

  // 纯调序：仅真正移动的行带 fromIndex/toIndex（完整清单 1 起始位置）。
  const ro = job('ro', [todo('一', 'pending'), todo('二', 'pending'), todo('三', 'pending'), todo('四', 'pending')]);
  const rn = job('rn', [todo('一', 'pending'), todo('二', 'pending'), todo('四', 'pending'), todo('三', 'pending')]);
  const hr = todoHistory(rn, [ro, rn], false);
  same(hr.rows, [
    { content: '四', status: 'pending', previous: 'pending', change: 'moved', fromIndex: 4, toIndex: 3 },
    { content: '三', status: 'pending', previous: 'pending', change: 'moved', fromIndex: 3, toIndex: 4 }
  ]);
  same(hr.unchanged.map(row => [row.content, row.change]), [['一', 'unchanged'], ['二', 'unchanged']]);
  same(hr.ordered.map(row => [row.content, row.change, row.previous]), [
    ['一', '', ''], ['二', '', ''], ['四', '', ''], ['三', '', '']
  ]);
  assert.equal(hr.currentCopy, '0/4\n· 一\n· 二\n· 四\n· 三');

  // 仅增删不误判移动：完整位置变化但相对保留序不变的行仍是 unchanged，且不带索引。
  const ao = job('ao', [todo('一', 'pending'), todo('二', 'pending'), todo('三', 'pending')]);
  const an = job('an', [todo('零', 'pending'), todo('一', 'pending'), todo('二', 'pending')]);
  const ha = todoHistory(an, [ao, an], false);
  same(ha.rows.map(row => [row.content, row.change]), [['零', 'added'], ['三', 'removed']]);
  assert.ok(ha.rows.every(row => row.change !== 'moved'), '仅增删不得判为移动');
  same(ha.unchanged.map(row => [row.content, row.change, row.previous]), [
    ['一', 'unchanged', 'pending'], ['二', 'unchanged', 'pending']
  ]);
  assert.equal('fromIndex' in ha.rows[0], false);
  assert.equal('toIndex' in ha.rows[0], false);
  assert.equal('fromIndex' in ha.unchanged[0], false);
  same(ha.ordered.map(row => row.content), ['零', '一', '二']);
  assert.equal(ha.currentCopy, '0/3\n· 零\n· 一\n· 二');
  const rmn = job('rmn', [todo('二', 'pending')]);
  const hrmn = todoHistory(rmn, [ao, rmn], false);
  same(hrmn.rows.map(row => [row.content, row.status, row.change]), [
    ['一', 'pending', 'removed'], ['三', 'pending', 'removed']
  ]);
  same(hrmn.unchanged.map(row => [row.content, row.change]), [['二', 'unchanged']]);
  assert.equal('fromIndex' in hrmn.unchanged[0], false);
  assert.equal(hrmn.currentCopy, '0/1\n· 二');
  assert.equal(hrmn.copy, '0/1\n· 二\n− · 一\n− · 三');

  // 脱敏冲突：原始文本不同但脱敏后完全相同，必须按原始文本区分。
  const secretA = 'sk-' + '1234567' + 'aaaaaaaaaa' + '1234567890';
  const secretB = 'sk-' + '1234567' + 'bbbbbbbbbb' + '9876543210';
  const mpa = job('mpa', [todo(secretA, 'pending'), todo('甲', 'pending')]);
  const mpb = job('mpb', [todo(secretB, 'pending'), todo('甲', 'pending')]);
  const hcol = todoHistory(mpb, [mpa, mpb], false);
  assert.equal(hcol.rows.length, 2);
  assert.equal(hcol.rows[0].content, hcol.rows[1].content, '脱敏文本碰撞');
  same(hcol.rows.map(row => [row.change, row.status, row.previous]), [
    ['added', 'pending', ''], ['removed', 'pending', 'pending']
  ]);
  same(hcol.unchanged.map(row => [row.content, row.change]), [['甲', 'unchanged']]);
  assert.equal(hcol.ordered.length, 2);
  assert.equal(hcol.ordered[0].content, hcol.rows[0].content);
  assert.equal(hcol.ordered[1].content, '甲');
  assert.equal(hcol.ordered[0].change, '');
  assert.equal(hcol.ordered[0].previous, '');
  assert.doesNotMatch(JSON.stringify(hcol), /aaaaaaaaaa|bbbbbbbbbb|1234567890/);
  assert.equal(hcol.currentCopy, '0/2\n· ' + hcol.ordered[0].content + '\n· 甲');
  assert.equal(hcol.copy, hcol.currentCopy + '\n− · ' + hcol.ordered[0].content);

  // 纯函数导出契约、严格子集；卡片只呈现已脱敏的行，不扫描历史且只用资源文案。
  assert.match(text, /export interface TodoHistory \{[\s\S]*?rows: TodoHistoryRow\[\];[\s\S]*?unchanged: TodoHistoryRow\[\];[\s\S]*?ordered: TodoHistoryRow\[\];[\s\S]*?total: number;[\s\S]*?done: number;[\s\S]*?baseline: string;[\s\S]*?copy: string;[\s\S]*?currentCopy: string;[\s\S]*?\}/);
  assert.match(text, /export interface TodoHistoryRow \{\s*content: string;\s*status: string;\s*previous: string;\s*change: string;\s*fromIndex\?: number;\s*toIndex\?: number;\s*\}/);
  assert.match(text, /export function todoHistory\(item: TrajectoryItem, trajectory: TrajectoryItem\[\], hasMore: boolean\): TodoHistory \| undefined/);
  assert.match(text, /export function pairedTodoCall\(call: TrajectoryItem, next: TrajectoryItem \| undefined\): boolean/);
  assert.doesNotMatch(text, /@Component|\$r\('/, '模型文件保持纯函数，不承载视图');
  assert.doesNotMatch(text, /\.todos\b/, '绝不读取当前 snap.todos');
  assert.doesNotMatch(text, /'[^'\n]*[\u4e00-\u9fff][^'\n]*'/, '不写死中文文案');
  assert.doesNotMatch(text, /\bany\b|\bunknown\b|\bas\s+[A-Z]/, '严格 ArkTS 子集');
  assert.ok(card.length > 0, '缺少 MobileTodoHistoryCard.ets');
  const cardCode = card.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  assert.match(cardCode, /import type \{ TodoHistory, TodoHistoryRow \} from '\.\/MobileTodoHistory'/);
  assert.match(cardCode, /export struct MobileTodoHistoryCard \{/);
  assert.match(cardCode, /@Prop value: TodoHistory/);
  assert.doesNotMatch(cardCode, /\btrajectory\b|\btodoHistory\(|\bsnap\b/, '折叠/卡片展示不得扫描完整历史');
  assert.doesNotMatch(cardCode, /'[^'\n]*[\u4e00-\u9fff][^'\n]*'/, '卡片只用资源文案');
  for (const [, key] of cardCode.matchAll(/\$r\('app\.string\.(\w+)'\)/g)) {
    assert.ok((resourceMap.get(key) ?? '').trim().length > 0, '缺失资源文案 ' + key);
  }
}

verify(model);
let checked = 0;
if (process.argv.includes('--self-test')) {
  const mutants = [
    ['for (let i = index - 1; i >= 0; i--)', 'for (let i = index; i >= 0; i--)'],
    ['for (let i = index - 1; i >= 0; i--)', 'for (let i = trajectory.length - 1; i >= 0; i--)'],
    ["hasMore ? '' : 'added'", "'added'"],
    ["if (item.toolDiffStatus === 'nested' || item.toolState !== ToolState.SUCCESS) {",
      'if (item.toolState !== ToolState.SUCCESS) {'],
    ['return callTurn >= 1 && callTurn === successTurn;', 'return callTurn >= 1;'],
    ['current[i].content !== persisted[i].content || current[i].status !== persisted[i].status', 'false'],
    ['if (pairedTodoCall(item, next)) {\n    return undefined;\n  }', 'if (false) {\n    return undefined;\n  }'],
    ["return status === 'completed' || status === 'in_progress' || status === 'pending';", 'return status.length > 0;'],
    ['if (seen.has(content)) {\n      return undefined;\n    }', 'if (false) {\n      return undefined;\n    }'],
    ["if (item.kind !== TrajectoryKind.TOOL || item.toolName !== 'todo_write') {", 'if (item.kind !== TrajectoryKind.TOOL) {'],
    ["lines.push(statusSymbol(current[i].status) + ' ' + maskedDisplay(current[i].content));",
      "lines.push(statusSymbol(current[i].status) + ' ' + current[i].content);"],
    ["if (status === 'in_progress') {\n    return '▸';\n  }", "if (status === 'in_progress') {\n    return '·';\n  }"],
    ['const moved: boolean = position !== undefined && position !== retainedIndex;', 'const moved: boolean = false;'],
    ['if (index < 0) {\n      return buildHistory(current, undefined, true);\n    }',
      'if (index < 0) {\n      return buildHistory(current, undefined, hasMore);\n    }'],
    ['if (item.kind !== TrajectoryKind.JOB || item.todoSnapshot === undefined) {\n      continue;\n    }',
      'if (item.kind !== TrajectoryKind.JOB || item.todoSnapshot === undefined || snapshotEntries(item.todoSnapshot) === undefined) {\n      continue;\n    }'],
    ['index + 1 < trajectory.length ? trajectory[index + 1] : undefined',
      'trajectory.find((other: TrajectoryItem): boolean => other !== item && other.kind === TrajectoryKind.JOB && other.todoSnapshot !== undefined)'],
    ['return { content: maskedDisplay(content), status: status, previous: previous, change: change };',
      'return { content: content, status: status, previous: previous, change: change };'],
    ['movedRow.toIndex = i + 1;', 'movedRow.toIndex = i;'],
    ['result.ordered.push(makeRow(current[i].content, current[i].status, \'\', \'\'));',
      'result.ordered.push(makeRow(current[i].content, current[i].status, \'\', \'added\'));'],
    ["result.currentCopy = lines.join('\\n');", "result.currentCopy = result.copy;"]
  ];
  for (const [from, to] of mutants) {
    const mutant = model.replace(from, to);
    assert.notEqual(mutant, model, from);
    assert.throws(() => verify(mutant), assert.AssertionError, from);
    checked++;
  }
}
console.log('PASS 手机待办历史：快照对照、缺页不推断、配对去重、脱敏复制与资源文案' +
  (checked ? '，检出 ' + checked + ' 项变异' : ''));
