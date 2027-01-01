#!/usr/bin/env node
/** 在隔离 VM 回放终端历史回执。不打开终端、不执行指令、不访问剪贴板或设备。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const mobile = name => read('phone/src/main/ets/mobile/' + name + '.ets');
const source = mobile('MobileTerminalReceipt');
const json = read('connection/src/main/ets/protocol/JsonValue.ets');
const mask = mobile('MobileSecretDisplay');

function compile(raw) {
  const code = [json, mask, raw, '({terminalReceipt,terminalFailureHint,maskedDisplay})'].join('\n')
    .replace(/^import .*;$/gm, '').replaceAll('export ', '');
  return runInNewContext(stripTypeScriptTypes(code), {
    ToolState: { SUCCESS: 'success', FAILED: 'failed', REJECTED: 'rejected' },
    TrajectoryKind: { TOOL: 'tool' }, $r: key => key
  });
}

const openArgs = { type: 'shell' };
const openText = 'started terminal session term-1 (main) [type: shell]\nWelcome\n$ ';
const make = (toolName = 'terminal_open', args = openArgs, toolOutput = openText) => ({
  id: 'ev-call-result', callId: 'result', kind: 'tool', toolName,
  toolArgs: JSON.stringify(args), toolOutput,
  cardCall: true, toolSingleText: true, toolCallTurn: 1, toolSuccessTurn: 1, toolState: 'success'
});

function verify(raw) {
  assert.doesNotMatch(raw, /@kit\.|fileIo|sendPrompt|copyMobileText|startTerminal|openExternal|console\./);
  const { terminalReceipt: result, terminalFailureHint: failureHint, maskedDisplay } = compile(raw);
  const plain = row => ({ id: row.id, name: row.name, kind: row.kind, status: row.status,
    pid: row.pid, exit: row.exit, signal: row.signal, output: row.output });
  const sample = make();
  const before = JSON.stringify(sample);
  const opened = result(sample);
  assert.ok(Array.isArray(opened));
  assert.equal(opened.length, 1);
  assert.deepEqual(plain(opened[0]), {
    id: 'term-1', name: 'main', kind: 'shell', status: 'started',
    pid: '', exit: '', signal: '', output: 'Welcome\n$ '
  });
  assert.equal(JSON.stringify(sample), before, '原始回执仍可查看');

  const unnamed = result(make('terminal_open', { type: 'pwsh' },
    'started terminal session term-2 [type: pwsh]\n(no startup output)'));
  assert.equal(unnamed.length, 1);
  assert.equal(unnamed[0].name, '');
  assert.equal(unnamed[0].kind, 'pwsh');
  assert.equal(unnamed[0].output, '', '不将协议占位符当作可复制的输出');

  for (const [text, output] of [
    ['started terminal session t (n) [type: shell]\n\x1b[31m红色\x1b[0m\x1b]0;title\x07\r\n', '红色\n'],
    ['started terminal session t [type: shell]\nA\x1b]8;;https://invalid.example\x1b\\B\x1b]8;;\x1b\\\r\n', 'AB\n']
  ]) {
    const row = result(make('terminal_open', openArgs, text));
    assert.equal(row[0].output, output);
  }
  const cleanHeader = result(make('terminal_open', openArgs,
    'started terminal session term-3 (ma\x1b[31min\x1b[0m) [type: she\x1b[32mll\x1b[0m]\nbody'));
  assert.equal(cleanHeader[0].name, 'main');
  assert.equal(cleanHeader[0].kind, 'shell');

  const secret = 'sk-' + 'A1'.repeat(14);
  const maskedOpen = result(make('terminal_open', { type: 'shell' },
    'started terminal session t (' + secret + ') [type: shell]\nvalue=' + secret));
  assert.equal(maskedOpen[0].name, maskedDisplay(secret));
  assert.equal(maskedOpen[0].output, maskedDisplay('value=' + secret));
  assert.ok(!JSON.stringify(maskedOpen).includes(secret));
  const embedded = secret.slice(0, 2) + '\x1b[31m' + secret.slice(2) + '\x1b[0m';
  const maskedBody = result(make('terminal_open', openArgs, 'started terminal session t [type: shell]\n' + embedded));
  assert.equal(maskedBody[0].output, maskedDisplay(secret));
  assert.ok(!JSON.stringify(maskedBody).includes(secret));

  for (const text of [
    'started terminal session t [type: shell]',
    'started terminal session t [type: shell]\nbody\n[output truncated]',
    'started terminal session t [type: shell]\n' + 'x'.repeat(16385),
    'started terminal session ' + 'x'.repeat(1024) + ' [type: shell]\nbody',
    'opened terminal session t [type: shell]\nbody'
  ]) assert.equal(result(make('terminal_open', openArgs, text)), undefined, text.slice(0, 80));
  const maxBody = result(make('terminal_open', openArgs,
    'started terminal session t [type: shell]\n' + 'x'.repeat(16384)));
  assert.equal(maxBody[0].output.length, 16384);

  assert.equal(result(make('terminal_list', {}, '(no terminal sessions)')).length, 0);
  const listText = [
    'term-1 (main) [shell] running pid=123 control=agent',
    'term-2 [pwsh] exited code=0 signal=null pid=456',
    'term-3 [shell] exited code=null signal=SIGTERM control=user'
  ].join('\n');
  const listed = result(make('terminal_list', {}, listText));
  assert.equal(listed.length, 3);
  assert.equal(listed[0].control, 'agent');
  assert.equal(listed[1].control, '');
  assert.equal(listed[2].control, 'user');
  assert.deepEqual(plain(listed[0]), {
    id: 'term-1', name: 'main', kind: 'shell', status: 'running',
    pid: '123', exit: '', signal: '', output: ''
  });
  assert.deepEqual(plain(listed[1]), {
    id: 'term-2', name: '', kind: 'pwsh', status: 'exited',
    pid: '456', exit: '0', signal: '', output: ''
  });
  assert.deepEqual(plain(listed[2]), {
    id: 'term-3', name: '', kind: 'shell', status: 'exited',
    pid: '', exit: 'null', signal: 'SIGTERM', output: ''
  });
  const maskedList = result(make('terminal_list', {},
    'term-1 (' + secret + ') [shell] running pid=9\nterm-2 [shell] running'));
  assert.equal(maskedList[0].name, maskedDisplay(secret));
  assert.ok(!JSON.stringify(maskedList).includes(secret));
  assert.equal(result(make('terminal_list', {},
    'term-1 (ma\x1b[31min) [shell] running\n')), undefined, '末尾空行非法');
  const cleanedLine = result(make('terminal_list', {}, 'term-1 (ma\x1b[31min) [sh\x1b[32mell] running'));
  assert.equal(cleanedLine[0].name, 'main');
  assert.equal(cleanedLine[0].kind, 'shell');

  for (const text of [
    '', '(no terminal sessions)\n', 'term-1 [shell] starting',
    'term-1 [shell] exited code=0', 'term-1 [shell] exited code=0 signal=null pid=x',
    'term-1 [shell] running control=other', 'term-1 [shell] running extra',
    listText + '\n[output truncated]'
  ]) assert.equal(result(make('terminal_list', {}, text)), undefined, JSON.stringify(text.slice(0, 60)));
  const pad = 1024 - 't () [shell] running'.length;
  const exact = 't (' + 'a'.repeat(pad) + ') [shell] running';
  assert.equal(exact.length, 1024);
  assert.equal(result(make('terminal_list', {}, exact)).length, 1);
  assert.equal(result(make('terminal_list', {}, 't (' + 'a'.repeat(pad + 1) + ') [shell] running')), undefined);
  const many = Array.from({ length: 64 }, (_, i) => 't' + i + ' [shell] running').join('\n');
  assert.equal(result(make('terminal_list', {}, many)).length, 64);
  assert.equal(result(make('terminal_list', {}, 'x [shell] running\n' + many)), undefined);

  const userUuid = '3f5c2a1e-1b2c-4d3e-8f40-123456789abc';
  assert.equal(result(make('user_terminal_list', {}, '(no user terminals)')).length, 0);
  const userText = [
    userUuid + ' · 部署服务 · /srv/private-app · command running: yes',
    '123e4567-e89b-42d3-a456-426614174000 · 日志 · /home/private-project · command running: no',
    'aaaaaaaa-bbbb-4ccc-9ddd-eeeeeeeeeeee · 构建 · C:\\secret · command running: unknown'
  ].join('\n');
  const users = result(make('user_terminal_list', {}, userText));
  assert.equal(users.length, 3);
  assert.deepEqual(plain(users[0]), {
    id: '', name: '部署服务', kind: '', status: 'busy',
    pid: '', exit: '', signal: '', output: ''
  });
  assert.deepEqual(plain(users[1]), {
    id: '', name: '日志', kind: '', status: 'idle',
    pid: '', exit: '', signal: '', output: ''
  });
  assert.deepEqual(plain(users[2]), {
    id: '', name: '构建', kind: '', status: 'unknown',
    pid: '', exit: '', signal: '', output: ''
  });
  const userJson = JSON.stringify(users);
  assert.ok(!userJson.includes(userUuid), '不回显 UUID');
  assert.ok(!userJson.includes('/srv/private-app'), '不回显目录');
  assert.ok(!userJson.includes('/home/private-project'), '不回显目录');
  assert.ok(!userJson.includes('command running'), '不回显原始命令状态行');
  const userMasked = result(make('user_terminal_list', {},
    userUuid + ' · ' + secret + ' · /tmp · command running: yes'));
  assert.equal(userMasked[0].name, maskedDisplay(secret));
  assert.ok(!JSON.stringify(userMasked).includes(secret));
  const userClean = result(make('user_terminal_list', {},
    userUuid + ' · ma\x1b[31min · /tmp · command running: yes'));
  assert.equal(userClean[0].name, 'main');
  for (const text of [
    '', '(no user terminals)\n', '(no user terminals)\n' + userText,
    'not-a-uuid · 名称 · /tmp · command running: yes',
    userUuid.toUpperCase() + ' · 名称 · /tmp · command running: yes',
    userUuid.replaceAll('-', '') + ' · 名称 · /tmp · command running: yes',
    userUuid + ' · 名称 · /tmp · command running: maybe',
    userUuid + ' · 名称 · /tmp · command running: yes extra',
    userUuid + ' · 名称 · /tmp · command running: yes\n',
    userUuid + ' · 名称 · /tmp',
    userUuid + ' · 名称 · /tmp · running: yes',
    userUuid + ' ·  · /tmp · command running: yes',
    userUuid + ' ·    · /tmp · command running: yes',
    userUuid + ' · ' + 'a'.repeat(121) + ' · /tmp · command running: yes',
    userUuid + ' · 名称 · ' + '/' + 'x'.repeat(1024) + ' · command running: yes',
    userUuid + ' · 名称 · /tmp · command running: yes\n[output truncated]'
  ]) assert.equal(result(make('user_terminal_list', {}, text)), undefined, JSON.stringify(text.slice(0, 70)));
  const maxUserTitle = result(make('user_terminal_list', {},
    userUuid + ' · ' + 'a'.repeat(120) + ' · /tmp · command running: yes'));
  assert.equal(maxUserTitle.length, 1);
  assert.equal(maxUserTitle[0].name.length, 120);
  const userBase = userUuid + ' · 名称 · /';
  const userTail = ' · command running: no';
  const exactUserLine = userBase + 'x'.repeat(1024 - userBase.length - userTail.length) + userTail;
  assert.equal(exactUserLine.length, 1024);
  assert.equal(result(make('user_terminal_list', {}, exactUserLine)).length, 1);
  const manyUsers = Array.from({ length: 64 }, (_, i) =>
    userUuid + ' · t' + i + ' · /tmp · command running: no').join('\n');
  assert.equal(result(make('user_terminal_list', {}, manyUsers)).length, 64);
  assert.equal(result(make('user_terminal_list', {}, manyUsers + '\n' + exactUserLine)), undefined);
  assert.equal(result({ ...make('user_terminal_list', {}, userText), cardCall: false }), undefined);
  assert.equal(result({ ...make('user_terminal_list', {}, userText), toolCallTurn: 2 }), undefined);
  assert.equal(result({ ...make('user_terminal_list', { id: userUuid }, userText), streaming: true }), undefined);

  const closed = result(make('terminal_close', { sessionId: 'term-1' }, 'closed terminal session term-1'));
  assert.deepEqual(plain(closed[0]), {
    id: 'term-1', name: '', kind: '', status: 'closed',
    pid: '', exit: '', signal: '', output: ''
  });
  const closing = result(make('terminal_close', { sessionId: 'term-1' },
    'terminal session term-1 was already closing'));
  assert.equal(closing[0].status, 'closing');
  assert.equal(result(make('terminal_close', {sessionId:'term-2'}, 'closed terminal session term-1')), undefined);
  const maskedClose = result(make('terminal_close', { sessionId: secret }, 'closed terminal session ' + secret));
  assert.equal(maskedClose[0].id, maskedDisplay(secret));
  assert.ok(!JSON.stringify(maskedClose).includes(secret));
  for (const text of ['', 'closed terminal session', 'closed terminal session t\n',
    'terminal session t was already closed', 'closed terminal session ' + 'x'.repeat(1025)]) {
    assert.equal(result(make('terminal_close', {}, text)), undefined, JSON.stringify(text.slice(0, 50)));
  }

  const signalArgs = { sessionId: 'term-9', signal: 'SIGINT' };
  assert.equal(result(make('terminal_signal', signalArgs, 'delivered SIGTERM to foreground process group 42')), undefined);
  const signaled = result(make('terminal_signal', signalArgs,
    'delivered SIGINT to foreground process group 42'));
  assert.deepEqual(plain(signaled[0]), {
    id: 'term-9', name: '', kind: '', status: 'signaled',
    pid: '42', exit: '', signal: 'SIGINT', output: ''
  });
  const maskedSignal = result(make('terminal_signal', { sessionId: secret, signal: 'SIGTERM' },
    'delivered SIGTERM to foreground process group 7'));
  assert.equal(maskedSignal[0].id, maskedDisplay(secret));
  assert.ok(!JSON.stringify(maskedSignal).includes(secret));
  for (const [args, text] of [
    [{}, 'delivered SIGINT to foreground process group 42'],
    [{ sessionId: '  ' }, 'delivered SIGINT to foreground process group 42'],
    [{ sessionId: 'x'.repeat(1025) }, 'delivered SIGINT to foreground process group 42'],
    [signalArgs, 'delivered SIGINT to process group 42'],
    [signalArgs, 'delivered SIGINT to foreground process group x'],
    [signalArgs, 'delivered SIGINT to foreground process group 42\n']
  ]) assert.equal(result(make('terminal_signal', args, text)), undefined, JSON.stringify(text));

  const failure = (toolName, terminalErrorCode) => ({
    ...make(toolName, openArgs, 'TerminalError: NO_SESSION\nterminal error NO_SANDBOX'),
    toolState: 'failed', terminalErrorCode
  });
  const terminalTools = ['terminal_open', 'terminal_read', 'terminal_send',
    'terminal_list', 'terminal_close', 'terminal_signal'];
  const failureCodes = ['NO_SESSION', 'SESSION_CLOSING', 'SESSION_EXITED', 'NO_SANDBOX',
    'STARTUP_EXITED', 'STARTUP_TIMEOUT', 'DUPLICATE_NAME', 'NO_BACKEND', 'SEND_ACTIVE',
    'FOREIGN_SESSION', 'OWNER_NOT_LIVE', 'CLEANUP_FAILED', 'SERVICE_DISPOSING', 'INIT_REJECTED'];
  const hintByCode = new Map();
  for (const code of failureCodes) {
    const hint = failureHint(failure('terminal_open', code));
    assert.ok(hint, code);
    assert.ok(!hintByCode.has(hint), '每个失败码使用独立提示 ' + code);
    hintByCode.set(hint, code);
    for (const tool of terminalTools) {
      assert.equal(failureHint(failure(tool, code)), hint, tool + ' 识别 ' + code);
    }
  }
  const failedSample = failure('terminal_open', 'NO_SESSION');
  const failedBefore = JSON.stringify(failedSample);
  assert.ok(failureHint(failedSample));
  assert.equal(JSON.stringify(failedSample), failedBefore, '失败提示不修改原始轨迹项');
  const successWithFakeBody = make('terminal_open', openArgs,
    'TerminalError: NO_SESSION\nNO_SANDBOX SESSION_EXITED STARTUP_TIMEOUT\n{"code":"NO_SESSION"}');
  assert.equal(failureHint(successWithFakeBody), undefined, '成功回执不按正文误报');
  assert.equal(failureHint({ ...successWithFakeBody, terminalErrorCode: 'NO_SESSION' }), undefined,
    '成功状态不给出失败提示');
  assert.equal(failureHint({ ...failure('terminal_open', undefined),
    toolOutput: 'TerminalError: NO_SESSION\nSEND_ACTIVE' }), undefined, '失败正文不参与识别');
  for (const code of [undefined, null, '', 0, true, {}, [], 'UNKNOWN', 'no_session', 'NO_SESSION ',
    ' NO_SESSION', 'NO_SESSION\n', 'A'.repeat(49)]) {
    assert.equal(failureHint(failure('terminal_open', code)), undefined, '未知失败码 ' + JSON.stringify(code));
  }
  assert.equal(failureHint({ ...failure('terminal_open', 'NO_SESSION'), toolState: 'rejected' }), undefined,
    '拒绝状态回退');
  assert.equal(failureHint({ ...failure('terminal_open', 'NO_SESSION'), toolState: 'success' }), undefined);
  assert.equal(failureHint({ ...failure('terminal_open', 'NO_SESSION'), toolState: 'running' }), undefined);
  for (const tool of ['bash', 'read', '', 'terminal', 'terminal_unknown', 'terminal_open_x']) {
    assert.equal(failureHint(failure(tool, 'NO_SESSION')), undefined, '非终端工具回退 ' + JSON.stringify(tool));
  }
  for (const patch of [
    { id: 'ev-call-other' }, { id: undefined }, { callId: '' }, { callId: undefined }, { kind: 'message' },
    { kind: 'reasoning' }, { toolState: 'pending' }, { streaming: true }, { toolDiffStatus: 'nested' }
  ]) {
    assert.equal(failureHint({ ...failure('terminal_open', 'NO_SESSION'), ...patch }), undefined,
      '失败提示门禁 ' + JSON.stringify(patch));
  }

  for (const patch of [
    { id: 'ev-call-other' }, { callId: 'missing' }, { kind: 'message' }, { toolName: 'unknown' },
    { cardCall: false }, { toolSingleText: false }, { toolSingleText: undefined }, { toolState: 'failed' },
    { toolState: 'running' }, { toolDiffStatus: 'nested' }, { toolCallTurn: 0, toolSuccessTurn: 0 },
    { streaming: true }, { toolCallTurn: -1, toolSuccessTurn: -1 }, { toolCallTurn: 1.5, toolSuccessTurn: 1.5 },
    { toolOutput: 'x'.repeat(262145) }, { toolArgs: JSON.stringify({ ...openArgs, type: 'x'.repeat(32769) }) },
    { toolCallTurn: 2 }, { toolSuccessTurn: undefined }, { toolArgs: '{broken' }, { toolArgs: '[]' }
  ]) assert.equal(result({ ...make(), ...patch }), undefined, JSON.stringify(patch));
}

verify(source);
if (process.argv.includes('--self-test')) {
  for (const [from, to] of [
    ['item.toolState !== ToolState.SUCCESS', 'false'],
    ["item.id !== 'ev-call-' + item.callId", 'false'],
    ['item.cardCall !== true', 'false'],
    ['item.toolSingleText !== true', 'false'],
    ['item.toolSuccessTurn !== item.toolCallTurn', 'false'],
    ["item.toolDiffStatus === 'nested'", 'false'],
    ['item.streaming ||', 'false ||'],
    ['item.toolArgs.length > 32768', 'false'],
    ['!isRecord(args)', 'false'],
    ['body.length > OUTPUT_LIMIT || body.endsWith(TRUNCATED_MARKER)', 'false'],
    ['lines.length > LIST_LIMIT', 'false'],
    ['line.length > LINE_LIMIT', 'false'],
    ['if (end < 0 || end > LINE_LIMIT) { return undefined; }', 'if (end < 0) { return undefined; }'],
    ['if (!head) { return undefined; }', 'if (!head) { return []; }'],
    ["status: 'started'", "status: 'running'"],
    ["status: 'signaled'", "status: 'running'"],
    ["closed ? 'closed' : 'closing'", "'closed'"],
    ["status: match[4] === 'running' ? 'running' : 'exited'", "status: 'exited'"],
    ["const signal = rawSignal !== undefined && rawSignal !== 'null' ? rawSignal : '';", "const signal = rawSignal ?? '';"],
    ['return maskedDisplay(value.replace', 'return (value.replace'],
    ['item.toolState !== ToolState.FAILED', 'false'],
    ['const code = item.terminalErrorCode;', 'const code = item.toolOutput;'],
    ["default: return undefined;", "default: return $r('app.string.failure_fallback');"],
    ["case 'SEND_ACTIVE': return", "case 'SEND_ACTIVE': return undefined; //"],
    ["name !== 'terminal_send' &&", "name !== 'terminal_never' &&"],
    ["if (!match || !USER_ID.test(match[1])) { return undefined; }", "if (!match) { return undefined; }"],
    ["if (!rawTitle || rawTitle.length > USER_TITLE_LIMIT || !rawTitle.trim()) { return undefined; }", "if (!rawTitle) { return undefined; }"],
    ["name: visibleText(rawTitle),", "name: rawTitle,"],
    ["status: running === 'yes' ? 'busy' : running === 'no' ? 'idle' : 'unknown',", "status: 'idle',"],
    ["if (name === 'user_terminal_list') { return userListRows(item.toolOutput); }", "if (name === 'user_terminal_list') { return []; }"]
  ]) {
    const mutant = source.replaceAll(from, to);
    assert.notEqual(mutant, source, from);
    assert.throws(() => verify(mutant), assert.AssertionError, from);
  }
}
console.log('PASS 手机终端回执：五类静态回执、同轮成功、截断超限、控制符、脱敏、失败提示和原始回退');
