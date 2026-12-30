#!/usr/bin/env node
/** 在隔离 VM 中回放 .52 真实事件形状、投影、乱序合并及历史分页，不连接 Host。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const hub = read('appstate/src/main/ets/store/SessionHub.ets');
const model = read('appstate/src/main/ets/model/Trajectory.ets');
const shapes = read('dshcompat/src/main/ets/EventShape.ets');
const replies = read('appstate/src/main/ets/model/QuestionReply.ets');
const json = read('connection/src/main/ets/protocol/JsonValue.ets');
const plain = obj => JSON.parse(JSON.stringify(obj));

function fn(source, name) {
  const body = source.match(new RegExp('function ' + name + '\\([\\s\\S]*?^\\}', 'm'));
  assert.ok(body, name);
  return body[0];
}
function enumeration(source, name) {
  const body = source.match(new RegExp('export enum ' + name + ' \\{[\\s\\S]*?^\\}', 'm'))[0];
  return Object.fromEntries([...body.matchAll(/(\w+)\s*=\s*'([^']+)'/g)].map(m => [m[1], m[2]]));
}

function compile(service, trajectory) {
  const code = [
    json, replies.replace(/^import .*$/gm, ''),
    shapes.match(/export const SESSION_EVENT_SHAPES:[\s\S]*?^\];/m)[0], fn(shapes, 'slotBinding'),
    'const eventShapeOf = type => SESSION_EVENT_SHAPES.find(row => row.type === type);',
    ...['makeItem', 'indexOfItem', 'mergeTrajectoryItem'].map(name => fn(trajectory, name)),
    ...['cardPathValid', 'fileCardMeta', 'projectWireRecord', 'projectWireRecords', 'toolItemsOfRecord',
      'firstStringOf', 'submittedPlanOf', 'resolveSlot', 'splitBlocks', 'isToolCallBlock', 'isReasoningBlock',
      'boolSlot', 'applyToolSlots', 'projectToolDiffs', 'textFromBlocks', 'asText', 'attachmentLeaf',
      'messageAttachment', 'projectHistory', 'historyWithPrefix', 'appendOrMerge'].map(name => fn(service, name)),
    '({projectWireRecord, mergeTrajectoryItem, projectHistory, historyWithPrefix, appendOrMerge})'
  ].join('\n').replaceAll('export ', '');
  return runInNewContext(stripTypeScriptTypes(code), {
    ContentSlot: enumeration(shapes, 'ContentSlot'), TrajectoryKind: enumeration(trajectory, 'TrajectoryKind'),
    ToolState: enumeration(trajectory, 'ToolState'), Speaker: enumeration(trajectory, 'Speaker'),
    isAuditEventType: () => false, isUserAuthoredEvent: () => false, isSystemAuthoredEvent: () => false,
    isConversationVisibleEvent: () => true, classifyEventType: () => 'tool', familyKind: family => family
  });
}

function verify(service, trajectory) {
  const { projectWireRecord: project, mergeTrajectoryItem: merge, projectHistory: history,
    historyWithPrefix: prefix, appendOrMerge } = compile(service, trajectory);
  const callId = 'qa-3';
  const ev = (seq, type, data) => ({ type: 'event', event: { seq, type, time: seq, surfaceOp: 'append', data } });
  const call = (name, extra = {}) => ev(13, 'tool/call', {
    name, callId, turn: 2, arguments: JSON.stringify(name === 'read' ? { file_path: 'a.ts', offset: 7 } :
      name === 'grep' || name === 'glob' ? { pattern: 'test' } :
      name === 'web_search' ? { queries: ['qa'] } :
      name === 'web_fetch' ? { url: 'https://qa.example/a' } : { command: 'demo' }), ...extra
  });
  const text = value => ({ type: 'text', text: value });
  const result = (meta, message = {}, extra = {}) => ev(14, 'tool/result', {
    turn: 2, meta, message: { role: 'tool', source: { kind: 'tool', callId }, toolCallId: callId,
      content: [text('raw')], isError: false, ...message }, ...extra
  });
  const readMeta = { path: '/qa/a.ts', offset: 7, totalLines: 19, lang: 'ts',
    lines: [{ number: 7, text: 'line' }, { number: 8, text: '' }] };
  const grep = { shape: 'matches', total: 5, truncated: true,
    files: [{ path: 'src/a.ts', matches: [{ lineNumber: 15, line: 'hit' }] }] };
  const glob = { shape: 'paths', total: 2, truncated: false, paths: ['src/a.ts', 'lib/a.ts'] };
  const withLine = line => ({shape:'matches',total:1,truncated:false,
    files:[{path:'QA1544.txt',matches:[{lineNumber:1,line}]}]});
  const crlf = withLine('Canary1544 Amber fox\r');
  const rawReceipt = result(crlf);
  const streamed = [];
  appendOrMerge(streamed,project(call('grep')));
  appendOrMerge(streamed,project(rawReceipt));
  for (const row of [streamed[0],history([call('grep'),rawReceipt])[0]]) {
    assert.ok(row.fileResultMeta);
    assert.deepEqual(plain(row.fileResultMeta),withLine('Canary1544 Amber fox'));
  }
  assert.equal(crlf.files[0].matches[0].line,'Canary1544 Amber fox\r');
  for (const invalid of ['a\rb','a\r\r','a\nb','a\r\n','a\0b']) {
    assert.equal(history([call('grep'),result(withLine(invalid))])[0].fileResultMeta,undefined);
  }
  const metas = { read: readMeta, grep, glob };
  const empty = item => {
    assert.equal(item.fileResultMeta, undefined);
    assert.equal(item.terminalCwd, undefined);
    assert.equal(item.toolSingleText, undefined);
  };
  for (const [name, meta] of Object.entries(metas)) {
    const head = call(name);
    const output = name === 'read' ? '<path>/qa/a.ts</path>\n<type>file</type>\n<content>\n7: line\n8: \n</content>' : 'raw';
    const tail = result({ ...meta, cwd: '/private', unrelated: 'discard' }, { content: [text(output)] });
    const a = project(head), b = project(tail);
    empty(a);
    empty(b);
    const live = [];
    appendOrMerge(live, a);
    appendOrMerge(live, b);
    const page = history([head, tail]);
    assert.equal(page.length, 1);
    for (const item of [merge(a, b), merge(b, a), live[0], page[0], history([tail, head])[0],
      prefix(history([head]), history([tail]))[0], prefix(page, history([head, tail]))[0]]) {
      assert.deepEqual(plain(item.fileResultMeta), meta, '按原顺序保留白名单字段 ' + name);
      assert.equal(item.cardCandidate, undefined);
      assert.equal(item.toolSingleText, true);
      assert.equal(item.terminalCwd, undefined);
      assert.equal(item.toolOutput, output);
      assert.equal(item.toolArgs, head.event.data.arguments);
      assert.equal(item.toolCallTurn, 2);
      assert.equal(item.toolSuccessTurn, 2);
    }
    const good = merge(a, b);
    for (const patch of [{ turn: 3 }, { turn: 0 }, { turn: 2.5 }, { turn: undefined },
      { parentCallId: 'parent' }, { arguments: '[]' }, { arguments: 'bad' }, { callId: 'different' }]) {
      empty(merge(project(call(name, patch)), b));
    }
    for (const invalid of [result(meta, { isError: true }), result(meta, { isError: undefined }),
      result(meta, { toolCallId: 'wrong' }), result(meta, { role: 'assistant' }),
      result(meta, { source: { kind: 'other', callId } }), result(meta, {}, { parentCallId: 'parent' }),
      result(meta, {}, { error: {} }), result(meta, {}, { turn: 3 }),
      result(meta, {}, { turn: 0 }), result(meta, {}, { callId: 'wrong' }),
      result({ ...meta, stopped: true }), result({ ...meta, binary: true })]) {
      const row = project(invalid);
      empty(merge(a, row));
      empty(merge(row, a));
      empty(merge(good, row));
    }
    empty(merge(good, a));
    empty(merge(a, { ...b, callId: 'other' }));
    empty(merge({ ...a, callId: 'other' }, b));
    empty(merge(a, { ...b, id: 'other' }));
    assert.equal(merge(good, project(result(undefined))).fileResultMeta, undefined);
    assert.equal(merge(good, project(result({}))).fileResultMeta, undefined);
    assert.equal(merge(project(call('bash')), b).fileResultMeta, undefined);
    empty(merge(project(call('unrelated')), b));
    for (const other of Object.keys(metas)) {
      if (other !== name) assert.equal(merge(project(call(other)), b).fileResultMeta, undefined);
    }
  }
  const projected = (name, meta) => merge(project(call(name)), project(result(meta))).fileResultMeta;
  const lines = n => Array.from({ length: n }, (_, i) => ({ number: i + 7, text: 'x' }));
  const matches = n => Array.from({ length: n }, (_, i) => ({ lineNumber: i + 1, line: 'x' }));
  const names = n => Array.from({ length: n }, (_, i) => 'd/' + i);
  for (const patch of [{ offset: 0 }, { totalLines: 7 }, { lines: null }, { lang: 1 }, { truncated: true },
    { lines: [{ number: 7, text: 'x' }, { number: 7, text: 'y' }] },
    { lines: [{ number: 7, text: 'a\nb' }] }, { lines: [{ number: 7, text: 'x'.repeat(2049) }] },
    { lines: lines(2001), totalLines: 3000 }, { lines: lines(40).map(x => ({ ...x, text: 'x'.repeat(2048) })), totalLines: 50 }]) {
    assert.equal(projected('read', { ...readMeta, ...patch }), undefined);
  }
  assert.equal(projected('read', { ...readMeta, lines: lines(2000), totalLines: 2006 }).lines.length, 2000);
  assert.equal(projected('glob', { ...glob, paths: names(100), total: 100 }).paths.length, 100);
  for (const patch of [{ paths: names(101), total: 101 }, { paths: ['ok', 42] }, { total: 3 },
    { total: 1, truncated: true }, { truncated: null }, { paths: ['../bad', 'valid'] }]) {
    assert.equal(projected('glob', { ...glob, ...patch }), undefined);
  }
  const file = { path: 'a.ts', matches: matches(250) };
  assert.equal(projected('grep', { ...grep, total: 250, files: [file] }).files[0].matches.length, 250);
  for (const patch of [{ total: 0 }, { truncated: false }, { total: 1.5 }, { files: null },
    { files: [file, ...grep.files], total: 251 }, { files: [{ ...file, matches: [] }] },
    { files: [{ ...file, matches: [{ lineNumber: 0, line: 'x' }] }] },
    { files: [{ ...file, matches: [{ lineNumber: 1, line: 1 }] }] }]) {
    assert.equal(projected('grep', { ...grep, ...patch }), undefined);
  }
  const extra = { toJSON() { assert.fail('禁止序列化整个工具 meta'); } };
  const noisy = { ...grep, extra, files: [{ ...grep.files[0], extra,
    matches: [{ ...grep.files[0].matches[0], extra }] }] };
  const clean = projected('grep', noisy);
  noisy.files[0].matches[0].line = 'changed';
  assert.deepEqual(plain(clean), grep);
  const searchMeta = { sources: [
    { url: 'https://a.example/1', title: 'A', snippet: 'snip', publishedAt: '2026-01-01' },
    { url: 'https://b.example/2' }
  ], truncated: false, answer: 'answer' };
  const fetchMeta = { url: 'https://example.com/page', statusCode: 200, truncated: true };
  const webMetas = { web_search: searchMeta, web_fetch: fetchMeta };
  const must = value => { assert.ok(value); return value; };
  const webEmpty = row => {
    assert.equal(row.webResultMeta, undefined);
    assert.equal(row.fileResultMeta, undefined);
    assert.equal(row.terminalCwd, undefined);
  };
  for (const [name, meta] of Object.entries(webMetas)) {
    const head = call(name);
    const output = name === 'web_search' ? 'search raw' : 'fetch raw';
    const tail = result(meta, { content: [text(output)] });
    const a = project(head), b = project(tail);
    webEmpty(a); webEmpty(b);
    assert.equal(a.cardCandidate, undefined);
    assert.equal(b.cardCandidate.webTool, name);
    const live = [];
    appendOrMerge(live, a);
    appendOrMerge(live, b);
    const page = history([head, tail]);
    assert.equal(page.length, 1);
    for (const row of [merge(a, b), merge(b, a), live[0], page[0], history([tail, head])[0],
      prefix(history([head]), history([tail]))[0], prefix(page, history([head, tail]))[0]]) {
      assert.deepEqual(plain(must(row.webResultMeta)), meta, '按原顺序保留白名单字段 ' + name);
      assert.equal(row.cardCandidate, undefined);
      assert.equal(row.toolSingleText, true);
      assert.equal(row.fileResultMeta, undefined);
      assert.equal(row.terminalCwd, undefined);
      assert.equal(row.toolOutput, output);
      assert.equal(row.toolArgs, head.event.data.arguments);
      assert.equal(row.toolCallTurn, 2);
      assert.equal(row.toolSuccessTurn, 2);
    }
    const replay = [];
    appendOrMerge(replay, a);
    appendOrMerge(replay, b);
    appendOrMerge(replay, project(tail));
    assert.equal(replay.length, 1);
    assert.deepEqual(plain(must(replay[0].webResultMeta)), meta, '重放保持 ' + name);
    const good = merge(a, b);
    for (const patch of [{ turn: 3 }, { turn: 0 }, { turn: 2.5 }, { turn: undefined },
      { parentCallId: 'parent' }, { arguments: '[]' }, { arguments: 'bad' }, { callId: 'different' }]) {
      webEmpty(merge(project(call(name, patch)), b));
    }
    for (const invalid of [result(meta, { isError: true }), result(meta, { isError: undefined }),
      result(meta, { toolCallId: 'wrong' }), result(meta, { role: 'assistant' }),
      result(meta, { source: { kind: 'other', callId } }), result(meta, {}, { parentCallId: 'parent' }),
      result(meta, {}, { error: {} }), result(meta, {}, { turn: 3 }),
      result(meta, {}, { turn: 0 }), result(meta, {}, { callId: 'wrong' }),
      result(meta, { content: [] }), result(meta, { content: [text('a'), text('b')] }),
      result(meta, { content: [text('a'), { type: 'image' }] }),
      result({ ...meta, stopped: true }), result({ ...meta, binary: true }),
      result({ ...meta, isBinary: true }), result({ ...meta, diffs: [] })]) {
      const row = project(invalid);
      webEmpty(merge(a, row));
      webEmpty(merge(row, a));
      webEmpty(merge(good, row));
    }
    webEmpty(merge(good, a));
    webEmpty(merge(a, { ...b, callId: 'other' }));
    webEmpty(merge({ ...a, callId: 'other' }, b));
    webEmpty(merge(a, { ...b, id: 'other' }));
    webEmpty(merge(good, project(result(undefined))));
    webEmpty(merge(good, project(result({}))));
    webEmpty(merge(project(call('bash')), b));
    for (const other of ['bash', 'grep', 'glob', 'read', 'pwsh', 'web_search', 'web_fetch']) {
      if (other !== name) webEmpty(merge(project(call(other)), b));
    }
  }
  const projectedWeb = (name, meta) => merge(project(call(name)), project(result(meta))).webResultMeta;
  for (const patch of [
    { truncated: undefined }, { truncated: 'false' }, { truncated: null },
    { sources: undefined }, { sources: {} }, { sources: 'x' },
    { sources: [null] }, { sources: [[]] }, { sources: ['https://x'] },
    { sources: [{}] }, { sources: [{ url: 1 }] }, { sources: [{ url: null }] },
    { sources: [{ url: 'https://x', title: 1 }] },
    { sources: [{ url: 'https://x', title: null }] },
    { sources: [{ url: 'https://x', snippet: {} }] },
    { sources: [{ url: 'https://x', publishedAt: false }] },
    { answer: 1 }, { answer: null }, { answer: {} }]) {
    assert.equal(projectedWeb('web_search', { ...searchMeta, ...patch }), undefined, JSON.stringify(patch));
  }
  for (const patch of [
    { url: 1 }, { url: null }, { url: {} }, { url: undefined },
    { statusCode: '200' }, { statusCode: 200.5 }, { statusCode: null },
    { statusCode: NaN }, { statusCode: Infinity },
    { truncated: undefined }, { truncated: 'true' }]) {
    assert.equal(projectedWeb('web_fetch', { ...fetchMeta, ...patch }), undefined, JSON.stringify(patch));
  }
  assert.equal(must(projectedWeb('web_fetch', { ...fetchMeta, statusCode: 404 })).statusCode, 404);
  assert.deepEqual(plain(must(projectedWeb('web_search', {
    sources: [{ url: 'https://x', title: '', snippet: '', publishedAt: '', ignore: 1 }],
    truncated: true, answer: '', unrelated: { bad: true }
  }))), { sources: [{ url: 'https://x', title: '', snippet: '', publishedAt: '' }], truncated: true, answer: '' });
  assert.deepEqual(plain(must(projectedWeb('web_fetch', { ...fetchMeta, unrelated: 'drop' }))), fetchMeta);
  const webExtra = { toJSON() { assert.fail('禁止序列化整个网页 meta'); } };
  const noisyWeb = { ...searchMeta, extra: webExtra,
    sources: searchMeta.sources.map((source, i) => i === 0 ? { ...source, extra: webExtra } : source) };
  const cleanWeb = projectedWeb('web_search', noisyWeb);
  noisyWeb.sources[0].title = 'changed';
  assert.deepEqual(plain(must(cleanWeb)), searchMeta);
  const repeat = (value, n) => Array.from({ length: n }, () => value);
  const sourceOf = url => ({ url });
  const longUrl = n => 'h'.repeat(n);
  assert.equal(plain(must(projectedWeb('web_search', { sources: repeat({ url: 'h' }, 32), truncated: false }))).sources.length, 32);
  assert.equal(projectedWeb('web_search', { sources: repeat({ url: 'h' }, 33), truncated: false }), undefined);
  assert.equal(plain(must(projectedWeb('web_search', { sources: [sourceOf(longUrl(4096))], truncated: false }))).sources[0].url.length, 4096);
  assert.equal(projectedWeb('web_search', { sources: [sourceOf(longUrl(4097))], truncated: false }), undefined);
  assert.equal(must(projectedWeb('web_fetch', { ...fetchMeta, url: longUrl(4096) })).url.length, 4096);
  assert.equal(projectedWeb('web_fetch', { ...fetchMeta, url: longUrl(4097) }), undefined);
  assert.equal(plain(must(projectedWeb('web_search', { ...searchMeta, answer: longUrl(16384) }))).answer.length, 16384);
  assert.equal(projectedWeb('web_search', { ...searchMeta, answer: longUrl(16385) }), undefined);
  const bigSearch = count => ({ sources: Array.from({ length: count }, () => sourceOf(longUrl(4096))), truncated: false });
  assert.equal(plain(must(projectedWeb('web_search', bigSearch(16)))).sources.length, 16);
  assert.equal(projectedWeb('web_search', bigSearch(17)), undefined);
  assert.equal(projectedWeb('web_search', { ...bigSearch(16), answer: 'x' }), undefined);
  const exactBudget = { sources: Array.from({ length: 15 }, () => sourceOf(longUrl(4096)))
    .concat([{ url: longUrl(1), title: longUrl(4095) }]), truncated: false };
  assert.equal(must(projectedWeb('web_search', exactBudget)).sources.length, 16);
  assert.equal(projectedWeb('web_search', { ...exactBudget,
    sources: exactBudget.sources.slice(0, 15).concat([{ url: longUrl(1), title: longUrl(4096) }]) }), undefined);
  const answerBudget = { sources: Array.from({ length: 12 }, () => sourceOf(longUrl(4096))),
    truncated: false, answer: longUrl(16384) };
  assert.equal(must(projectedWeb('web_search', answerBudget)).sources.length, 12);
  assert.equal(projectedWeb('web_search', { ...answerBudget,
    sources: Array.from({ length: 13 }, () => sourceOf(longUrl(4096))) }), undefined);
  assert.equal(merge(project(call('web_search')), project(result(grep))).webResultMeta, undefined);
  assert.equal(merge(project(call('grep')), project(result(fetchMeta))).fileResultMeta, undefined);
  assert.equal(merge(project(call('web_search')), project(result(fetchMeta))).webResultMeta, undefined);
  assert.equal(merge(project(call('web_fetch')), project(result(searchMeta))).webResultMeta, undefined);
  assert.equal(must(merge(project(call('web_fetch')), project(result(fetchMeta))).webResultMeta).statusCode, 200);
  const updated = merge(merge(project(call('web_fetch')), project(result(fetchMeta))),
    project(result({ ...fetchMeta, truncated: false })));
  assert.equal(must(updated.webResultMeta).truncated, false);
  assert.equal(merge(merge(project(call('web_fetch')), project(result(fetchMeta))),
    project(result({ ...fetchMeta, statusCode: 200.5 }))).webResultMeta, undefined);
  for (const name of ['terminal_open','terminal_list','terminal_signal','terminal_close','job_list','job_output','job_kill',
    'list_agents','list_subagent_models','wait_agent','interrupt_agent','send_message',
    'schedule_create','schedule_view','schedule_list','schedule_edit']) {
    const request=call(name,{arguments:'{}'});
    const response=result({cwd:'/qa'});
    const live=[];
    appendOrMerge(live,project(request));
    appendOrMerge(live,project(response));
    for (const row of [live[0],history([request,response])[0],history([response,request])[0]]) {
      assert.equal(row.cardCall,true,name);
      assert.equal(row.toolSingleText,true,name);
      assert.equal(row.terminalCwd,undefined);
      assert.equal(row.fileResultMeta,undefined);
    }
    empty(history([request,result({}, {}, {turn:3})])[0]);
  }
  for (const name of ['bash', 'pwsh', 'terminal_send', 'terminal_read']) {
    const head = project(call(name));
    const terminal = (cwd, content = [text('body')]) => project(result({ cwd }, { content }));
    const done = merge(head, terminal('/qa'));
    assert.equal(done.toolSingleText, true);
    assert.equal(done.terminalCwd, '/qa');
    assert.equal(merge(terminal('C:\\qa'), head).terminalCwd, 'C:\\qa');
    assert.equal(merge(done, terminal(undefined)).terminalCwd, undefined);
    assert.equal(merge(done, terminal('/qa', [text('')])).toolOutput, '');
    empty(merge(done, head));
    empty(merge(done, project(result({ cwd: '/qa' }, { isError: true }))));
    for (const cwd of ['relative', 'file:///tmp', '//bad', '/qa/../p', '/x/./y', 'C:relative', '/a\u202eb',
      '/a\0b', '/a\nb', '/' + 'x'.repeat(4096), true]) {
      assert.equal(merge(head, terminal(cwd)).terminalCwd, undefined);
    }
    for (const content of [[text('a'), text('b')], [text('a'), { type: 'image' }],
      [{ type: 'tool-result', content: [text('text')] }], [{ type: 'text', text: 42 }], []]) {
      empty(merge(done, terminal('/qa', content)));
    }
  }
}

verify(hub, model);
if (process.argv.includes('--self-test')) {
  const mutations = [
    [hub, 'offset < 1', 'false'],
    [hub, 'lineNo <= previous', 'false'],
    [hub, 'lineNo > totalLines', 'false'],
    [hub, 'lines.length > 2000', 'false'],
    [hub, 'text.length > 2048', 'false'],
    [hub, 'budget -= text.length;', ''],
    [hub, 'paths.length > 100', 'false'],
    [hub, 'paths.length > total', 'false'],
    [hub, 'rawLine.slice(0, -1)', 'rawLine'],
    [hub, 'count + matches.length > 250', 'false'],
    [hub, 'lineNumber < 1 || line === undefined', 'line === undefined'],
    [hub, 'count > total || (!truncated && count !== total)', 'count > total'],
    [hub, 'isRecord(parseJson(item.toolArgs))', 'true'],
    [hub, "name === 'job_output'", 'false'],
    [hub, "name === 'terminal_open' || name === 'terminal_list'", 'false'],
    [hub, "name === 'list_agents' || name === 'list_subagent_models'", 'false'],
    [hub, "name === 'interrupt_agent' || name === 'send_message'", 'false'],
    [hub, "name === 'schedule_create' || name === 'schedule_view'", 'false'],
    [hub, "name === 'terminal_read') &&", 'false) &&'],
    [hub, "getString(resultMessage, 'toolCallId') === item.callId", 'true'],
    [hub, "getString(data, 'callId') === item.callId) &&", 'true) &&'],
    [hub, 'const singleText = textOnly && blocks.length === 1;', 'const singleText = textOnly;'],
    [hub, 'cwd && cardPathValid(cwd, true)', 'cwd'],
    [model, 'previous.id === next.id && previous.callId === next.callId', 'previous.callId === next.callId'],
    [model, 'previous.id === next.id && previous.callId === next.callId', 'previous.id === next.id'],
    [model, 'receipt.toolSuccessTurn === call.toolCallTurn', 'true'],
    [model, 'lateCall && !previous.toolName', 'lateCall'],
    [model, 'candidate?.file ?? receipt.fileResultMeta', 'candidate?.file ?? receipt.fileResultMeta ?? previous.fileResultMeta'],
    [model, "name === 'grep' && shape === 'matches'", "name === 'grep'"],
    [model, "name === 'glob' && shape === 'paths'", "name === 'glob'"],
    [model, "name === 'terminal_read'))", 'false))'],
    [model, 'merged.toolOutput = receipt.toolOutput;', ''],
    [hub, 'rawSources.length <= 32', 'true'],
    [hub, 'url.length > 4096 ||', ''],
    [hub, '(titleField !== undefined && title === undefined) ||', ''],
    [hub, '(answerField === undefined || answer !== undefined) &&', ''],
    [hub, 'answer.length <= 16384', 'true'],
    [hub, 'cost > 65536 - total', 'false'],
    [hub, 'Number.isInteger(statusCode)', 'true'],
    [hub, 'if (textOnly && resultMeta !== undefined) {', 'if (false) {'],
    [model, 'if (single && webMeta !== undefined)', 'if (webMeta !== undefined)'],
    [model, "name === 'web_search' && searchOk", 'searchOk'],
    [model, "name === 'web_fetch' && fetchOk", 'fetchOk'],
    [model, 'merged.webResultMeta = webMeta;', '']
  ];
  for (const [source, before, after] of mutations) {
    const changed = source.replace(before, after);
    assert.notEqual(changed, source, '无效变异 ' + before);
    assert.throws(() => verify(source === hub ? changed : hub, source === model ? changed : model),
      assert.AssertionError, '未能检出回归 ' + before);
  }
  console.log('PASS 文件与终端回执投影自检，全部 ' + mutations.length + ' 项变异均已检出');
} else {
  console.log('PASS 文件与终端回执投影、同轮配对、分页重放、覆盖失效及大小上限');
}
