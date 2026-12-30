#!/usr/bin/env node
/** 在隔离 VM 中验证手机助手最终回复行内文件引用索引：只读同轮已投影交付物与成功根级写改回执。不读写设备、网络或宿主文件。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const replySource = read('phone/src/main/ets/mobile/MobileReplyFiles.ets');
const linkSource = read('phone/src/main/ets/mobile/MobileFileLink.ets');
const jsonSource = read('connection/src/main/ets/protocol/JsonValue.ets');

const Speaker = { USER: 'user', ASSISTANT: 'assistant', SYSTEM: 'system' };
const ToolState = { PENDING: 'pending', RUNNING: 'running', SUCCESS: 'success', FAILED: 'failed', REJECTED: 'rejected' };
const TrajectoryKind = {
  MESSAGE: 'message', REASONING: 'reasoning', TOOL: 'tool', SUBAGENT: 'subagent', DELIVERABLE: 'deliverable',
  GOAL: 'goal', JOB: 'job', ERROR: 'error', COMPACTION: 'compaction', WORKFLOW: 'workflow'
};

function compile(reply) {
  const code = [jsonSource, linkSource, reply, '({ replyFileIndex })'].join('\n')
    .replace(/^import .*;\s*$/gm, '')
    .replaceAll('export ', '');
  return runInNewContext(stripTypeScriptTypes(code), { Speaker, ToolState, TrajectoryKind });
}

const message = (id, turn, seq, patch = {}) => ({
  id, kind: TrajectoryKind.MESSAGE, speaker: Speaker.ASSISTANT, internal: false, streaming: false,
  artifactTurn: turn, wireSeq: seq, body: '', ...patch
});

const presented = (turn, seq, paths, patch = {}) => ({
  id: 'ev-presented-' + turn + '-' + seq, kind: TrajectoryKind.DELIVERABLE, speaker: Speaker.ASSISTANT,
  internal: false, streaming: false, wireSeq: seq, presentedTurn: turn,
  presentedDocuments: paths.map(path => typeof path === 'string' ? { path, description: '' } : path),
  ...patch
});

function tool(options = {}) {
  const name = options.name ?? 'write';
  const callId = options.callId ?? 'call-1';
  const turn = options.turn ?? 1;
  const seq = options.seq ?? 5;
  const changeSeq = options.changeSeq ?? 6;
  const rawPath = options.rawPath ?? '/data/我的 工作区/src/a.ts';
  const argumentPath = options.argumentPath ?? 'src/a.ts';
  const operation = options.operation ?? (name === 'edit' ? 'edit' : (name === 'write' && options.update ? 'update' : 'create'));
  const argsValue = options.args !== undefined ? options.args
    : name === 'edit'
      ? { file_path: argumentPath, old_string: 'old', new_string: 'new' }
      : { file_path: argumentPath, content: 'body' };
  const diffs = operation === 'create' ? [] : [{ path: rawPath, oldText: 'old', newText: 'new' }];
  const base = {
    id: 'ev-call-' + callId, kind: TrajectoryKind.TOOL, speaker: Speaker.ASSISTANT,
    internal: false, streaming: false, toolName: name, callId, toolState: ToolState.SUCCESS,
    toolCallTurn: turn, toolSuccessTurn: turn,
    toolChangeSeq: changeSeq, toolChangeTurn: turn,
    toolChange: { seq: changeSeq, turn, callId, operation, path: rawPath, diffs },
    toolArgs: typeof argsValue === 'string' ? argsValue : JSON.stringify(argsValue),
    toolDiffStatus: operation === 'create' ? 'empty' : 'applied',
    wireSeq: seq
  };
  return Object.assign(base, options.patch ?? {});
}

function callIndex(api, trajectory, completed, workspace) {
  const result = api.replyFileIndex(trajectory, completed, workspace);
  assert.equal(typeof result.get, 'function', 'replyFileIndex 必须返回 Map');
  assert.equal(typeof result.size, 'number', 'replyFileIndex 必须返回 Map');
  const out = {};
  for (const entry of result.entries()) {
    const id = entry[0];
    const files = entry[1];
    assert.equal(typeof id, 'string', '外层键必须是消息 ID');
    assert.equal(typeof files.get, 'function', '内层值必须是 Map');
    assert.equal(typeof files.size, 'number', '内层值必须是 Map');
    const inner = {};
    for (const pair of files.entries()) {
      assert.equal(typeof pair[0], 'string', '内层键必须是字符串');
      assert.equal(typeof pair[1], 'string', '内层值必须是相对路径');
      inner[pair[0]] = pair[1];
    }
    out[id] = inner;
  }
  return out;
}

function verify(reply) {
  assert.doesNotMatch(reply, /@kit\.|fileIo|fetch\(|WebSocket|console\.|sendPrompt|copyMobileText|openExternal/);
  const api = compile(reply);
  const ws = '/data/我的 工作区';
  const single = (items, entries, workspace = ws) =>
    callIndex(api, Array.isArray(items) ? items : [items], new Map(entries), workspace);
  const onlyTurn = (items, end = 21, workspace = ws) =>
    single([...(Array.isArray(items) ? items : [items]), message('ev-20', 1, 20)], [['ev-20', end]], workspace);
  const expectEmpty = (items, label, end, workspace) => {
    assert.deepEqual(onlyTurn(items, end, workspace), {}, label);
  };

  // 交付物呈现路径：原始路径、工作区相对路径与唯一 basename 均指向安全相对路径。
  {
    const trajectory = [presented(1, 10, ['docs/报告.md']), message('ev-20', 1, 20)];
    const completed = new Map([['ev-20', 21]]);
    const beforeTrajectory = JSON.stringify(trajectory);
    const beforeCompleted = JSON.stringify(Array.from(completed));
    const result = callIndex(api, trajectory, completed, ws);
    assert.deepEqual(result, { 'ev-20': { 'docs/报告.md': 'docs/报告.md', '报告.md': 'docs/报告.md' } });
    assert.equal(JSON.stringify(trajectory), beforeTrajectory, '不得修改轨迹');
    assert.equal(JSON.stringify(Array.from(completed)), beforeCompleted, '不得修改完成表');
  }
  {
    const raw = ws + '/docs/报告.md';
    assert.deepEqual(onlyTurn(presented(1, 10, [raw])), {
      'ev-20': { [raw]: 'docs/报告.md', 'docs/报告.md': 'docs/报告.md', '报告.md': 'docs/报告.md' }
    });
  }
  {
    const raw = '/ws/Docs/ReadMe.MD';
    const result = onlyTurn(presented(1, 10, [raw]), 21, '/ws');
    assert.deepEqual(result['ev-20'], { [raw]: 'Docs/ReadMe.MD', 'Docs/ReadMe.MD': 'Docs/ReadMe.MD', 'ReadMe.MD': 'Docs/ReadMe.MD' });
    assert.equal(result['ev-20']['docs/readme.md'], undefined, '路径键按字面量保留大小写');
  }
  {
    const raw = 'D:\\work\\src\\a.ts';
    const result = onlyTurn(tool({ rawPath: raw, argumentPath: './src/a.ts' }), 21, 'D:\\work');
    assert.deepEqual(result['ev-20'], {
      [raw]: 'src/a.ts', 'src/a.ts': 'src/a.ts', 'a.ts': 'src/a.ts', './src/a.ts': 'src/a.ts'
    });
  }

  // 成功根级 write / edit 回执：toolChange 校验后提供原始路径、相对路径、basename 与严格校验的写入参数路径。
  {
    const raw = ws + '/src/new.ts';
    const result = onlyTurn(tool({
      callId: 'w1', rawPath: raw, argumentPath: './src/new.ts',
      args: { file_path: './src/new.ts', content: 'hello' }
    }));
    assert.deepEqual(result['ev-20'], {
      [raw]: 'src/new.ts', 'src/new.ts': 'src/new.ts', 'new.ts': 'src/new.ts', './src/new.ts': 'src/new.ts'
    });
  }
  {
    const raw = ws + '/src/edit.ts';
    const result = onlyTurn(tool({
      name: 'edit', callId: 'e1', rawPath: raw, argumentPath: './src/edit.ts',
      args: { file_path: './src/edit.ts', old_string: 'old', new_string: 'new', replace_all: true }
    }));
    assert.deepEqual(result['ev-20'], {
      [raw]: 'src/edit.ts', 'src/edit.ts': 'src/edit.ts', 'edit.ts': 'src/edit.ts', './src/edit.ts': 'src/edit.ts'
    });
  }
  {
    const raw = ws + '/src/upd.ts';
    const result = onlyTurn(tool({
      callId: 'w2', update: true, rawPath: raw, argumentPath: './src/upd.ts',
      args: { file_path: './src/upd.ts', content: 'next' }
    }));
    assert.deepEqual(result['ev-20'], {
      [raw]: 'src/upd.ts', 'src/upd.ts': 'src/upd.ts', 'upd.ts': 'src/upd.ts', './src/upd.ts': 'src/upd.ts'
    });
  }
  {
    const raw = ws + '/docs/x.md';
    const result = onlyTurn([
      presented(1, 8, [raw]),
      tool({ callId: 'dup', rawPath: raw, argumentPath: 'docs/x.md', args: { file_path: 'docs/x.md', content: 'x' } })
    ]);
    assert.deepEqual(result['ev-20'], {
      [raw]: 'docs/x.md', 'docs/x.md': 'docs/x.md', 'x.md': 'docs/x.md'
    });
  }

  // 冲突键整体省略；同一键（含完整相对路径）指向多个目标时不返回。
  {
    const result = onlyTurn(presented(1, 10, ['a/report.md', 'b/report.md']));
    assert.deepEqual(result['ev-20'], { 'a/report.md': 'a/report.md', 'b/report.md': 'b/report.md' });
    assert.equal(Object.prototype.hasOwnProperty.call(result['ev-20'], 'report.md'), false, '同名不同目标不得返回 basename 键');
  }
  {
    const result = onlyTurn(presented(1, 10, ['x', 'dir/x']));
    assert.deepEqual(result['ev-20'], { 'dir/x': 'dir/x' });
    assert.equal(Object.prototype.hasOwnProperty.call(result['ev-20'], 'x'), false,
      '完整相对路径 x 与 dir/x 的 basename 冲突时也应省略');
  }
  {
    const raw = ws + '/src/a.md';
    const result = onlyTurn([
      presented(1, 8, ['docs/a.md']),
      tool({ callId: 'c', rawPath: raw, argumentPath: './src/a.md', args: { file_path: './src/a.md', content: 'x' } })
    ]);
    assert.deepEqual(result['ev-20'], {
      'docs/a.md': 'docs/a.md', [raw]: 'src/a.md', 'src/a.md': 'src/a.md', './src/a.md': 'src/a.md'
    });
    assert.equal(Object.prototype.hasOwnProperty.call(result['ev-20'], 'a.md'), false, '跨来源 basename 冲突不得返回');
  }

  // 收尾助手消息的外层筛选。
  {
    const trajectory = [
      presented(0, 5, ['docs/zero.md']),
      presented(1, 10, ['docs/keep.md']),
      message('ev-ok', 1, 20),
      message('', 1, 20),
      message('ev-user', 1, 20, { speaker: Speaker.USER }),
      message('ev-system', 1, 20, { speaker: Speaker.SYSTEM }),
      message('ev-reasoning', 1, 20, { kind: TrajectoryKind.REASONING }),
      message('ev-internal', 1, 20, { internal: true }),
      message('ev-streaming', 1, 20, { streaming: true }),
      message('ev-no-turn', 1, 20, { artifactTurn: undefined }),
      message('ev-zero-turn', 0, 20),
      message('ev-negative-turn', -1, 20),
      message('ev-float-turn', 1.5, 20),
      message('ev-no-seq', 1, 20, { wireSeq: undefined }),
      message('ev-nan-seq', 1, 20, { wireSeq: Number.NaN }),
      message('ev-equal-seq', 1, 21),
      message('ev-late-seq', 1, 22)
    ];
    const completed = new Map([
      ['ev-ok', 21], ['', 21], ['ev-user', 21], ['ev-system', 21], ['ev-reasoning', 21],
      ['ev-internal', 21], ['ev-streaming', 21], ['ev-no-turn', 21], ['ev-zero-turn', 21],
      ['ev-negative-turn', 21], ['ev-float-turn', 21], ['ev-no-seq', 21], ['ev-nan-seq', 21],
      ['ev-equal-seq', 21], ['ev-late-seq', 21]
    ]);
    const result = callIndex(api, trajectory, completed, ws);
    assert.deepEqual(Object.keys(result), ['ev-ok']);
    assert.deepEqual(result['ev-ok'], { 'docs/keep.md': 'docs/keep.md', 'keep.md': 'docs/keep.md' });
  }
  {
    assert.deepEqual(single(message('ev-missing', 1, 20), [['ev-other', 21]]), {}, '未命中完成表不返回');
    assert.deepEqual(onlyTurn([]), {}, '无候选消息不放入返回表');
  }
  {
    const result = single([
      presented(1, 22, ['docs/mid.md']),
      message('ev-early', 1, 18),
      message('ev-late', 1, 20)
    ], [['ev-early', 19], ['ev-late', 25]]);
    assert.deepEqual(Object.keys(result), ['ev-late'], '同一轮按各自完成序号截断');
    assert.deepEqual(result['ev-late'], { 'docs/mid.md': 'docs/mid.md', 'mid.md': 'docs/mid.md' });
  }
  {
    const result = onlyTurn(presented(1, 21, ['docs/edge.md']));
    assert.equal(result['ev-20']['docs/edge.md'], 'docs/edge.md', 'wireSeq 等于完成序号应可用于交付物');
  }

  // 按轮隔离，不跨轮取文件。
  {
    const result = single([
      presented(1, 10, ['docs/one.md']),
      presented(2, 30, ['docs/two.md']),
      tool({ callId: 't1', turn: 1, seq: 5, changeSeq: 6, rawPath: ws + '/src/one.ts', argumentPath: 'src/one.ts' }),
      tool({ callId: 't2', turn: 2, seq: 35, changeSeq: 36, rawPath: ws + '/src/two.ts', argumentPath: 'src/two.ts' }),
      tool({ callId: 't3', turn: 3, seq: 25, changeSeq: 26, rawPath: ws + '/src/cross.ts', argumentPath: 'src/cross.ts' }),
      presented(3, 25, ['docs/cross.md']),
      message('ev-20', 1, 20),
      message('ev-40', 2, 40)
    ], [['ev-20', 21], ['ev-40', 41]]);
    assert.deepEqual(Object.keys(result).sort(), ['ev-20', 'ev-40']);
    assert.deepEqual(result['ev-20'], {
      'docs/one.md': 'docs/one.md', 'one.md': 'docs/one.md',
      [ws + '/src/one.ts']: 'src/one.ts', 'src/one.ts': 'src/one.ts', 'one.ts': 'src/one.ts'
    });
    assert.deepEqual(result['ev-40'], {
      'docs/two.md': 'docs/two.md', 'two.md': 'docs/two.md',
      [ws + '/src/two.ts']: 'src/two.ts', 'src/two.ts': 'src/two.ts', 'two.ts': 'src/two.ts'
    });
  }

  // 交付物候选过滤。
  {
    const invalid = [
      [presented(1, 10, ['docs/a.md'], { internal: true }), '内部交付物'],
      [presented(1, 10, ['docs/a.md'], { streaming: true }), '流式交付物'],
      [presented(1, 10, ['docs/a.md'], { presentedTurn: undefined }), '缺少轮次'],
      [presented(1, 10, ['docs/a.md'], { wireSeq: undefined }), '缺少序号'],
      [presented(1, 10, ['docs/a.md'], { wireSeq: 1.5 }), '小数序号'],
      [presented(1, 22, ['docs/a.md']), '晚于完成序号'],
      [presented(2, 10, ['docs/a.md']), '其他轮交付物'],
      [presented(1, 10, []), '空交付列表'],
      [presented(1, 10, ['docs/a.md'], { presentedDocuments: undefined }), '缺少交付列表']
    ];
    for (const [item, label] of invalid) {
      expectEmpty(item, label);
    }
    const rejected = [
      '', '../a.md', '/other/a.md', '~/a.md', 'a%2f..%2fb.md', 'a/\u0000b.md',
      'a/', ' a.md', 'a//b.md', 'a/../b.md', 'file:///a.md', 'C:/other/a.md', '\\\\host\\a.md'
    ];
    for (const path of rejected) {
      expectEmpty(presented(1, 10, [path]), '非法交付路径 ' + JSON.stringify(path));
    }
    const longPath = 'a'.repeat(5000);
    expectEmpty(presented(1, 10, [longPath]), '过长交付路径');
  }

  // 工具候选过滤：读取类、失败、嵌套、内部、流式、仅有参数、跨轮或字段不匹配均不采信。
  {
    const raw = ws + '/src/a.ts';
    const base = tool({ callId: 'base', rawPath: raw, argumentPath: './src/a.ts', args: { file_path: './src/a.ts', content: 'body' } });
    assert.deepEqual(onlyTurn(base)['ev-20'], {
      [raw]: 'src/a.ts', 'src/a.ts': 'src/a.ts', 'a.ts': 'src/a.ts', './src/a.ts': 'src/a.ts'
    });
    expectEmpty(tool({ name: 'read', callId: 'r', rawPath: raw, args: { file_path: raw } }), '读取类工具');
    for (const state of [ToolState.FAILED, ToolState.REJECTED, ToolState.PENDING, ToolState.RUNNING]) {
      expectEmpty(tool({ callId: 's', rawPath: raw, patch: { toolState: state } }), '非成功工具 ' + state);
    }
    expectEmpty(tool({ callId: 'n', rawPath: raw, patch: { toolDiffStatus: 'nested' } }), '嵌套工具');
    expectEmpty(tool({ callId: 'i', rawPath: raw, patch: { internal: true } }), '内部工具');
    expectEmpty(tool({ callId: 'st', rawPath: raw, patch: { streaming: true } }), '流式工具');
    const callOnly = tool({ callId: 'argonly', rawPath: raw, patch: { toolChange: undefined, toolChangeSeq: undefined, toolChangeTurn: undefined } });
    expectEmpty(callOnly, '仅有工具调用与参数');
    const candidateOnly = tool({ callId: 'cand', rawPath: raw, patch: { toolChange: undefined, toolChangeSeq: undefined, toolChangeTurn: undefined, toolChangeCandidate: { seq: 6, turn: 1, callId: 'cand', operation: 'create', path: raw, diffs: [] } } });
    expectEmpty(candidateOnly, '仅有候选回执');
    expectEmpty(tool({ callId: '', rawPath: raw, patch: { id: 'ev-call-' } }), '空调用 ID');
    expectEmpty(tool({ callId: 'idbad', rawPath: raw, patch: { id: 'ev-call-other' } }), '调用 ID 不匹配');
    expectEmpty(tool({ callId: 'turn0', turn: 0, rawPath: raw }), '轮次 0');
    expectEmpty(tool({ callId: 'turnneg', turn: -1, rawPath: raw }), '轮次负数');
    expectEmpty(tool({ callId: 'turnfloat', turn: 1.5, rawPath: raw }), '轮次小数');
    expectEmpty(tool({ callId: 'turnmiss', rawPath: raw, patch: { toolCallTurn: undefined, toolChangeTurn: undefined } }), '缺少调用轮次');
    expectEmpty(tool({ callId: 'crossturn', turn: 2, seq: 5, changeSeq: 6, rawPath: raw }), '跨轮工具');
    expectEmpty(tool({ callId: 'succ', rawPath: raw, patch: { toolSuccessTurn: 2 } }), '成功轮次不匹配');
    expectEmpty(tool({ callId: 'ct', rawPath: raw, patch: { toolChange: { seq: 6, turn: 2, callId: 'ct', operation: 'create', path: raw, diffs: [] } } }), '回执轮次不匹配');
    expectEmpty(tool({ callId: 'cc', rawPath: raw, patch: { toolChange: { seq: 6, turn: 1, callId: 'other', operation: 'create', path: raw, diffs: [] } } }), '回执调用 ID 不匹配');
    expectEmpty(tool({ callId: 'cseq', rawPath: raw, patch: { toolChangeSeq: 99 } }), '回执序号坐标不匹配');
    expectEmpty(tool({ callId: 'cturn', rawPath: raw, patch: { toolChangeTurn: 2 } }), '回执轮次坐标不匹配');
    expectEmpty(tool({ callId: 'cseq0', changeSeq: 0, rawPath: raw }), '回执序号 0');
    expectEmpty(tool({ callId: 'cseqf', changeSeq: 1.5, rawPath: raw }), '回执序号小数');
    expectEmpty(tool({ name: 'edit', callId: 'op1', operation: 'create', rawPath: raw, argumentPath: './src/a.ts', args: { file_path: './src/a.ts', old_string: 'old', new_string: 'new' } }), 'edit 操作类型不匹配');
    expectEmpty(tool({ name: 'write', callId: 'op2', operation: 'edit', rawPath: raw, argumentPath: './src/a.ts', args: { file_path: './src/a.ts', content: 'x' } }), 'write 操作类型不匹配');
    expectEmpty(tool({ callId: 'outside', rawPath: '/other/a.ts', argumentPath: 'a.ts' }), '工作区外工具路径');
    expectEmpty(tool({ callId: 'escape', rawPath: ws + '/../a.ts', argumentPath: 'a.ts' }), '上跳工具路径');
    expectEmpty(tool({ callId: 'late', seq: 22, changeSeq: 22, rawPath: raw }), '晚于完成序号的工具');
    const edge = onlyTurn(tool({ callId: 'edge', seq: 21, changeSeq: 21, rawPath: raw }));
    assert.equal(edge['ev-20']['a.ts'], 'src/a.ts', 'wireSeq 等于完成序号应可用于工具回执');

    const noArgumentKeys = new Set([raw, 'src/a.ts', 'a.ts']);
    const withoutArgument = [
      [tool({ callId: 'badjson', rawPath: raw, args: 'not-json' }), '非法 JSON 参数'],
      [tool({ callId: 'badtype', rawPath: raw, args: { file_path: 7, content: 'x' } }), '非字符串参数路径'],
      [tool({ callId: 'nofield', rawPath: raw, args: { content: 'x' } }), '缺少参数路径'],
      [tool({ callId: 'mismatch', rawPath: raw, args: { file_path: './b.ts', content: 'x' } }), '参数路径指向其他目标'],
      [tool({ callId: 'escapearg', rawPath: raw, args: { file_path: '../escape.ts', content: 'x' } }), '参数路径越界']
    ];
    for (const [item, label] of withoutArgument) {
      const inner = onlyTurn(item)['ev-20'];
      assert.deepEqual(Object.keys(inner).sort(), Array.from(noArgumentKeys).sort(), label);
    }
    const emptyArgument = onlyTurn(tool({ callId: 'emptyarg', rawPath: raw, args: { file_path: '', content: 'x' } }))['ev-20'];
    assert.deepEqual(Object.keys(emptyArgument).sort(), Array.from(noArgumentKeys).sort(), '空参数路径不返回别名');
    const hugeArgs = tool({
      callId: 'huge', rawPath: raw, argumentPath: './src/a.ts',
      args: { file_path: './src/a.ts', content: 'x'.repeat(70000) }
    });
    const huge = onlyTurn(hugeArgs)['ev-20'];
    assert.equal(huge[raw], 'src/a.ts');
    assert.equal(huge['src/a.ts'], 'src/a.ts');
    assert.equal(huge['a.ts'], 'src/a.ts');
  }

  // 按轮建表：多轮同名 basename 互不冲突，结果只关联各自收尾消息。
  {
    const trajectory = [];
    const completed = new Map();
    const count = 60;
    for (let t = 1; t <= count; t++) {
      const seq = 1000 + t * 10;
      trajectory.push(presented(t, seq - 2, ['dir' + t + '/same.txt']));
      trajectory.push(tool({
        callId: 'multi' + t, turn: t, seq: seq - 4, changeSeq: seq - 3,
        rawPath: ws + '/src/t' + t + '.ts', argumentPath: 'src/t' + t + '.ts',
        args: { file_path: 'src/t' + t + '.ts', content: 'x' }
      }));
      trajectory.push(message('ev-close-' + t, t, seq));
      completed.set('ev-close-' + t, seq + 1);
    }
    const result = callIndex(api, trajectory, completed, ws);
    assert.equal(Object.keys(result).length, count);
    for (let t = 1; t <= count; t++) {
      const inner = result['ev-close-' + t];
      assert.ok(inner, '缺少轮次 ' + t);
      assert.equal(inner['same.txt'], 'dir' + t + '/same.txt');
      assert.equal(inner['dir' + t + '/same.txt'], 'dir' + t + '/same.txt');
      assert.equal(inner['src/t' + t + '.ts'], 'src/t' + t + '.ts');
      assert.equal(inner['t' + t + '.ts'], 'src/t' + t + '.ts');
    }
  }
  return true;
}


// Replay the real Markdown and sheet callbacks. Verify both immediate clicks and delayed reads.
function verifyOpen(shell, markdown) {
  const methods = (source, names) => names.map(name => {
    const m = source.match(new RegExp('^  private '+name+'\\([\\s\\S]*?^  }','m'));
    assert.ok(m, name);
    return m[0];
  }).join('\n');
  const program=[jsonSource,linkSource,replySource,'class Shell {',
    methods(shell,['replyMentions','replyMentionAction','deliverableSessionCurrent','messageSessionCurrent']),
    '} class Markdown {', methods(markdown,['mentionPath','openMention']),'} ({ Shell, Markdown })'].join('\n')
    .replace(/^import .*;\s*$/gm,'').replaceAll('export ','');
  const {Shell, Markdown}=runInNewContext(stripTypeScriptTypes(program),{Speaker,ToolState,TrajectoryKind});
  const root='/work', body='view '+String.fromCharCode(96)+'report.md'+String.fromCharCode(96);
  const make=()=>{
    const row=message('ev-12',1,12,{body});
    const snap={trajectory:[presented(1,8,['dir/report.md']),row],completedReplySeq:new Map([['ev-12',13]]),
      selectedSessionId:'A',sessions:[{id:'A',cwd:root}],connected:true};
    const opened=[];
    const ui=Object.assign(new Shell(),{active:true,detailOpen:true,composerKey:'K',composerSession:'A',
      connectGeneration:2,messageWorkspace:root,activeHostId:'H',composerHost:'H',appForegroundActive:true,
      snap,revision:3,hub:{snapshot:()=>snap,terminalHostRevision:()=>ui.revision},
      openFilesSheet:(link,valid)=>opened.push({link,valid})});
    const action=ui.replyMentionAction(row.id,body);
    const files=ui.replyMentions(row.id,body,false);
    const view=Object.assign(new Markdown(),{fileMentions:files,onMentionFile:action});
    return {row,snap,opened,ui,action,view};
  };
  const f=make();
  assert.equal(f.ui.replyMentions('ev-12',body,false),f.view.fileMentions);
  assert.equal(f.ui.replyMentions('ev-12',body,true),undefined);
  assert.equal(f.view.mentionPath(false,'','report.md'),'');
  assert.equal(f.view.mentionPath(true,'https://example.org','report.md'),'');
  assert.equal(f.view.mentionPath(true,'','missing.md'),'');
  f.view.streaming=true; f.view.openMention('report.md');
  assert.equal(f.opened.length,0);
  f.view.streaming=false; f.view.openMention('report.md');
  assert.equal(f.opened[0].link.path,'dir/report.md');
  assert.equal(f.opened[0].link.line,0);
  assert.equal(f.opened[0].valid(),true);
  for(const change of [
    ({ui})=>ui.connectGeneration++, ({ui})=>ui.revision++, ({ui})=>ui.composerKey='B',
    ({snap})=>snap.selectedSessionId='B', ({snap})=>snap.sessions[0].cwd='/moved',
    ({snap})=>snap.connected=false, ({row})=>row.body='edited', ({row})=>row.streaming=true,
    ({snap})=>snap.completedReplySeq.clear(), ({snap})=>snap.trajectory.push(presented(1,11,['other/report.md']))
  ]){
    const v=make();
    v.view.openMention('report.md');
    change(v);
    assert.equal(v.opened[0].valid(),false,String(change));
    v.view.openMention('report.md');
    assert.equal(v.opened.length,1,String(change));
  }
  assert.match(shell,/fileMentions: this\.replyMentions\(messageId, body, streaming\)/);
  for (const span of ['sp','span']){
    assert.ok(markdown.includes('this.mentionPath('+span+'.code, '+span+'.href, '+span+'.text)'));
    assert.ok(markdown.includes('this.openMention('+span+'.text)'));
  }
}
const shell=read('phone/src/main/ets/mobile/MobileShell.ets');
const markdown=read('phone/src/main/ets/mobile/MarkdownView.ets');
verifyOpen(shell,markdown);
if(process.argv.includes('--self-test')){
  assert.throws(()=>verifyOpen(shell.replace('session.id === live.selectedSessionId && session.cwd === root','true'),markdown),assert.AssertionError);
  assert.throws(()=>verifyOpen(shell,markdown.replace('!code || href || this.streaming','!code || href')),assert.AssertionError);
}

verify(replySource);
if (process.argv.includes('--self-test')) {
  const mutations = [
    ['内部或流式消息', 'item.internal || item.streaming', 'false'],
    ['轮次必须正整数', 'turn < 1', 'turn < 0'],
    ['完成序号必须严格晚于消息', 'seq >= end', 'seq > end'],
    ['按完成序号截断候选', 'if (entry.seq > closing.end) { continue; }', 'if (false) { continue; }'],
    ['冲突键删除', 'existing !== target', 'false'],
    ['失败工具过滤', 'item.toolState !== ToolState.SUCCESS', 'false'],
    ['嵌套工具过滤', "item.toolDiffStatus === 'nested'", 'false'],
    ['读取类工具过滤', "(item.toolName !== 'write' && item.toolName !== 'edit')", 'false'],
    ['回执调用 ID 匹配', 'change.callId !== callId', 'false'],
    ['回执轮次匹配', 'change.turn !== callTurn', 'false'],
    ['成功轮次匹配', 'item.toolSuccessTurn !== callTurn', 'false'],
    ['调用条目 ID 匹配', "item.id !== 'ev-call-' + callId", 'false'],
    ['路径解析校验', 'const link = workspaceFile(raw, workspace, 0);', 'const link = { path: raw, line: 0 };'],
    ['参数路径必须同目标', 'if (argLink !== undefined && argLink.path === link.path)', 'if (argLink !== undefined)']
  ];
  for (const [label, before, after] of mutations) {
    const at = replySource.indexOf(before);
    assert.notEqual(at, -1, '缺少变异锚点: ' + label);
    assert.equal(replySource.indexOf(before, at + before.length), -1, '变异锚点不唯一: ' + label);
    const mutant = replySource.slice(0, at) + after + replySource.slice(at + before.length);
    assert.throws(() => verify(mutant), assert.AssertionError, '未能检测回归: ' + label);
  }
}
console.log('PASS 手机助手最终回复行内文件引用：同轮交付物/成功写改回执、路径与冲突键、严格过滤');
