#!/usr/bin/env node
/**
 * 离线校验手机消息页 .52 轮次导航状态层：
 *   · dshcompat 注册/导出 session/projections，argsFor 按 REQUEST 包裹 {sessionId}；
 *   · TurnOutline 对 kind=sequenced 的 values.turnOutline 做顺序/seq/turn/预览上限严格校验；
 *   · SessionHub.readTurnOutline 按需读取并在过期/非当前/折叠子代理时拒绝，且不记录正文；
 *   · SessionHub.turnWindowStart 直接读取已有 historyWindow.first；
 *   · 不改既有上下轮快捷键，不在首帧自动读取。
 * 只读仓内源码，不访问网络、设备、构建产物或用户数据。
 * 用法：node tools/check-mobile-turn-outline.mjs [--self-test]
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const plain = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));

const sources = () => ({
  aliases: read('dshcompat/src/main/ets/Aliases.ets'),
  compatIndex: read('dshcompat/src/main/ets/CompatIndex.ets'),
  compatIndexFile: read('dshcompat/src/main/ets/Index.ets'),
  endpoints: read('dshcompat/src/main/ets/Endpoints.ets'),
  jsonValue: read('connection/src/main/ets/protocol/JsonValue.ets'),
  model: read('appstate/src/main/ets/model/TurnOutline.ets'),
  appIndex: read('appstate/src/main/ets/Index.ets'),
  hub: read('appstate/src/main/ets/store/SessionHub.ets'),
  shell: read('phone/src/main/ets/mobile/MobileShell.ets')
});

function method(text, name) {
  const found = text.match(new RegExp('^  (?:private )?(?:async )?' + name + '\\([\\s\\S]*?^  \\}', 'm'));
  assert.ok(found, '缺少方法 ' + name);
  return found[0];
}

function functionOf(text, name) {
  const found = text.match(new RegExp('^export function ' + name + '\\([\\s\\S]*?^\\}', 'm'));
  assert.ok(found, '缺少函数 ' + name);
  return found[0];
}

function strip(text) {
  return stripTypeScriptTypes(text.replace(/^import[^\n]*\n/gm, '').replace(/^export /gm, ''), { mode: 'transform' });
}

function staticChecks(files) {
  assert.match(files.aliases,
    /export const SESSION_PROJECTIONS_ENDPOINT: string = 'session\/projections';/);
  assert.match(files.compatIndexFile, /SESSION_PROJECTIONS_ENDPOINT/);
  const block = files.endpoints.match(
    /\{\s*id: '@deepseek-ai\/dsh-api-session-controller#session\/projections',[\s\S]*?\n  \}/);
  assert.ok(block, 'Endpoints.ets 未注册 session/projections');
  assert.match(block[0], /shape: ArgsShape\.REQUEST/);
  assert.match(block[0], /params: \['request'\]/);
  assert.match(block[0], /stream: false/);

  assert.match(files.appIndex, /export \{ projectTurnOutline,[^\n]*\} from '\.\/model\/TurnOutline';/);
  assert.match(files.appIndex, /export type \{ MobileTurnMark \} from '\.\/model\/TurnOutline';/);

  assert.match(files.hub, /import \{ projectTurnOutline \} from '\.\.\/model\/TurnOutline';/);
  assert.match(files.hub, /import type \{ MobileTurnMark \} from '\.\.\/model\/TurnOutline';/);
  assert.match(files.hub, /SESSION_PROJECTIONS_ENDPOINT/);
  assert.equal((files.hub.match(/\breadTurnOutline\b/g) || []).length, 1, 'readTurnOutline 只能在进入导航时按需调用');
  assert.equal((files.hub.match(/\bturnWindowStart\b/g) || []).length, 1);
  assert.equal((files.hub.match(/argsFor\(SESSION_PROJECTIONS_ENDPOINT, request\)/g) || []).length, 1);
  assert.equal((files.hub.match(/this\.conn\.call\(SESSION_PROJECTIONS_ENDPOINT, args\)/g) || []).length, 1);

  const outline = method(files.hub, 'readTurnOutline');
  const start = method(files.hub, 'turnWindowStart');
  for (const part of [outline, start, files.model]) {
    assert.doesNotMatch(part, /:\s*(?:any|unknown)\b/);
    assert.doesNotMatch(part, /\bas\s+[A-Za-z]/);
  }
  assert.doesNotMatch(outline, /selectSession|openFollowSession|session\/page|loadOlder|loadThrough|sendPrompt/);
  assert.doesNotMatch(outline, /console\.|hilog\./);
  const records = outline.match(/this\.record\([^;]*\);/g) || [];
  assert.ok(records.length >= 3);
  for (const line of records) {
    assert.doesNotMatch(line, /prompt|response|mark|JSON\.stringify/);
  }
  assert.match(outline, /this\.selectedSessionId !== agentId/);
  assert.match(outline, /this\.hostRevision !== host/);
  assert.match(outline, /this\.mobileHostId !== hostId/);
  assert.match(outline, /this\.activity !== owner/);
  assert.match(outline, /this\.followEpoch !== epoch/);
  assert.match(outline, /this\.selectedSubagentParentId/);
  assert.match(outline, /origin === 'subagent'/);
  assert.match(outline, /projectTurnOutline\(result\.value\)/);

  assert.match(start, /this\.historyWindow/);
  assert.match(start, /window\.first/);
  assert.doesNotMatch(start, /conn\.|this\.record|this\.notify|selectedSessionId/);

  assert.match(files.shell, /private jumpChatTurn\(direction: number\): void/);
  assert.match(files.shell, /chat_prev_turn/);
  assert.match(files.shell, /chat_next_turn/);
}

function compileApi(files, endpointState) {
  const context = {
    ArgsShape: { NONE: 'none', REQUEST: 'request', UNDERSCORE_REQUEST: '_request', NAMED: 'named' },
    endpointOf: key => {
      if (!endpointState.available || key !== 'session/projections') return undefined;
      return { shape: 'request', params: ['request'] };
    }
  };
  const buildArgs = functionOf(files.compatIndex, 'buildArgs');
  const argsFor = functionOf(files.aliases, 'argsFor');
  const hubMethods = method(files.hub, 'turnWindowStart') + '\n' + method(files.hub, 'readTurnOutline');
  const js = [
    strip(files.jsonValue),
    strip(files.model),
    strip(buildArgs),
    strip(argsFor),
    'const SESSION_PROJECTIONS_ENDPOINT = ' + JSON.stringify('session/projections') + ';',
    stripTypeScriptTypes('class Hub {\n' + hubMethods + '\n}', { mode: 'transform' }),
    'this.api = { Hub, projectTurnOutline, TURN_PROMPT_PREVIEW_LIMIT, TURN_RESPONSE_PREVIEW_LIMIT, argsFor };'
  ].join('\n');
  runInNewContext(js, context);
  return context.api;
}

async function verify(over = {}) {
  const files = { ...sources(), ...over };
  staticChecks(files);

  const endpointState = { available: true };
  const api = compileApi(files, endpointState);

  // ── argsFor 按 REQUEST 形态包裹 ──
  assert.deepEqual(plain(api.argsFor('session/projections', { sessionId: 's1' })),
    { request: { sessionId: 's1' } });
  endpointState.available = false;
  assert.equal(api.argsFor('session/projections', { sessionId: 's1' }), undefined);
  endpointState.available = true;
  assert.equal(api.argsFor('unknown/endpoint', { sessionId: 's1' }), undefined);

  // ── TurnOutline 严格解析 ──
  const marks = [
    { turn: 0, seq: 1, prompt: '第一问', response: '已处理' },
    { turn: 2, seq: 9, prompt: '第二问', response: 'SECRET_RESPONSE_TEXT' }
  ];
  const reply = (list = marks, kind = 'sequenced') =>
    ({ kind, asOfSeq: 12, values: { turnOutline: list, title: '保留其他投影' } });
  assert.deepEqual(plain(api.projectTurnOutline(reply())), marks);
  assert.deepEqual(plain(api.projectTurnOutline({ kind: 'sequenced', asOfSeq: 0, values: { turnOutline: [] } })), []);
  assert.equal(reply().values.title, '保留其他投影');

  assert.deepEqual(plain(api.projectTurnOutline({
    kind: 'sequenced', asOfSeq: 3,
    values: { turnOutline: [{ turn: 0, seq: 0, prompt: 'p'.repeat(50), response: 'r'.repeat(120) }] }
  })), [{ turn: 0, seq: 0, prompt: 'p'.repeat(50), response: 'r'.repeat(120) }]);

  for (const bad of [
    undefined, null, {}, { kind: 'migration-required', values: { turnOutline: marks } },
    { kind: 'cached', values: { turnOutline: marks } }, { kind: 'sequenced' },
    { kind: 'sequenced', values: null }, { kind: 'sequenced', values: {} },
    { kind: 'sequenced', values: { turnOutline: null } },
    { kind: 'sequenced', values: { turnOutline: {} } },
    { kind: 'sequenced', values: { turnOutline: [null] } },
    { kind: 'sequenced', values: { turnOutline: [[]] } },
    reply([{ turn: 0, seq: 1, prompt: 'a', response: 'b' }, { turn: 0, seq: 2, prompt: 'c', response: 'd' }]),
    reply([{ turn: 2, seq: 1, prompt: 'a', response: 'b' }, { turn: 1, seq: 2, prompt: 'c', response: 'd' }]),
    reply([{ turn: 0, seq: 2, prompt: 'a', response: 'b' }, { turn: 1, seq: 2, prompt: 'c', response: 'd' }]),
    reply([{ turn: 0, seq: 2, prompt: 'a', response: 'b' }, { turn: 1, seq: 1, prompt: 'c', response: 'd' }]),
    reply([{ turn: -1, seq: 1, prompt: 'a', response: 'b' }]),
    reply([{ turn: 0, seq: -1, prompt: 'a', response: 'b' }]),
    reply([{ turn: 0, seq: -0, prompt: 'a', response: 'b' }]),
    reply([{ turn: -0, seq: 1, prompt: 'a', response: 'b' }]),
    reply([{ turn: 0.5, seq: 1, prompt: 'a', response: 'b' }]),
    reply([{ turn: 0, seq: 1.5, prompt: 'a', response: 'b' }]),
    reply([{ turn: 0, seq: Number.MAX_SAFE_INTEGER + 1, prompt: 'a', response: 'b' }]),
    reply([{ turn: '0', seq: 1, prompt: 'a', response: 'b' }]),
    reply([{ turn: 0, seq: 1, prompt: 7, response: 'b' }]),
    reply([{ turn: 0, seq: 1, prompt: 'a', response: null }]),
    reply([{ turn: 0, seq: 1, prompt: 'a' }]),
    reply([{ turn: 0, seq: 1, prompt: 'a', response: 'b', extra: 1 }]),
    reply([{ turn: 0, seq: 1, prompt: 'p'.repeat(51), response: 'r' }]),
    reply([{ turn: 0, seq: 1, prompt: 'p', response: 'r'.repeat(121) }])
  ]) {
    assert.deepEqual(plain(api.projectTurnOutline(bad)), [], '不可信/不可用应返回空数组: ' + JSON.stringify(bad));
  }

  // ── SessionHub.turnWindowStart 直接读 historyWindow.first ──
  const startHub = new api.Hub();
  assert.equal(startHub.turnWindowStart(), -1);
  const window = { first: 42, last: 50, hasMore: true, loading: false, failed: false };
  startHub.historyWindow = window;
  assert.equal(startHub.turnWindowStart(), 42);
  assert.deepEqual(plain(startHub.historyWindow), { first: 42, last: 50, hasMore: true, loading: false, failed: false });
  startHub.historyWindow = { first: 0, last: 0, hasMore: false, loading: false, failed: false };
  assert.equal(startHub.turnWindowStart(), 0);

  // ── SessionHub.readTurnOutline 按需读取与安全过滤 ──
  function makeHub(overrides = {}) {
    const calls = [];
    const logs = [];
    const hub = new api.Hub();
    Object.assign(hub, {
      unaryReady: true,
      selectedSessionId: 's1',
      selectedSubagentParentId: '',
      hostRevision: 7,
      mobileHostId: 'h1',
      activity: { owner: 1 },
      followEpoch: 3,
      sessions: [{ id: 's1', origin: '', parentSessionId: '' }],
      conn: {
        call: async (endpoint, args) => {
          calls.push([endpoint, args]);
          return { ok: true, value: reply() };
        }
      },
      record(message) { logs.push(message); }
    }, overrides);
    return { hub, calls, logs };
  }

  {
    const { hub, calls, logs } = makeHub();
    const result = plain(await hub.readTurnOutline());
    assert.deepEqual(result, marks);
    assert.deepEqual(plain(calls), [['session/projections', { request: { sessionId: 's1' } }]]);
    const joined = logs.join('\n');
    assert.doesNotMatch(joined, /SECRET_RESPONSE_TEXT|第一问|第二问/);
  }
  {
    const { hub, calls } = makeHub();
    hub.conn = { call: async (endpoint, args) => { calls.push([endpoint, args]); return { ok: true, value: null }; } };
    assert.deepEqual(plain(await hub.readTurnOutline()), []);
    assert.equal(calls.length, 1);
  }
  {
    const { hub, logs } = makeHub();
    hub.conn = { call: async () => ({ ok: true, value: { kind: 'migration-required', values: { turnOutline: marks } } }) };
    assert.deepEqual(plain(await hub.readTurnOutline()), []);
  }
  {
    const { hub, logs } = makeHub();
    hub.conn = {
      call: async () => ({ ok: false, error: { code: 'session/projections-unavailable' }, value: reply() })
    };
    assert.deepEqual(plain(await hub.readTurnOutline()), []);
    assert.match(logs.join('\n'), /session\/projections-unavailable/);
    assert.doesNotMatch(logs.join('\n'), /SECRET_RESPONSE_TEXT|第一问|第二问/);
  }
  {
    const { hub, logs } = makeHub();
    hub.conn = { call: async () => { throw new Error('boom SECRET_RESPONSE_TEXT'); } };
    assert.deepEqual(plain(await hub.readTurnOutline()), []);
    assert.doesNotMatch(logs.join('\n'), /SECRET_RESPONSE_TEXT/);
    assert.match(logs.join('\n'), /turn outline exception/);
  }
  {
    const { hub, calls, logs } = makeHub();
    endpointState.available = false;
    assert.deepEqual(plain(await hub.readTurnOutline()), []);
    assert.equal(calls.length, 0);
    assert.match(logs.join('\n'), /args unavailable/);
    endpointState.available = true;
  }
  for (const [label, overrides, callsExpected] of [
    ['未就绪', { unaryReady: false }, 0],
    ['无当前会话', { selectedSessionId: '' }, 0],
    ['折叠子代理', { selectedSubagentParentId: 'parent' }, 0],
    ['子代理列表行', { sessions: [{ id: 's1', origin: 'subagent', parentSessionId: 'p' }] }, 0]
  ]) {
    const { hub, calls } = makeHub(overrides);
    assert.deepEqual(plain(await hub.readTurnOutline()), [], label);
    assert.equal(calls.length, callsExpected, label);
  }
  {
    // 回包在途时切会话/切主机/重开流/进入子代理/退出选中/进入子代理列表，一律丢弃。
    const changes = [
      ['切会话', hub => { hub.selectedSessionId = 's2'; }],
      ['切主机世代', hub => { hub.hostRevision = 8; }],
      ['切主机 id', hub => { hub.mobileHostId = 'h2'; }],
      ['活动实例变化', hub => { hub.activity = { owner: 2 }; }],
      ['重开 follow', hub => { hub.followEpoch = 4; }],
      ['进入折叠子代理', hub => { hub.selectedSubagentParentId = 'parent'; }],
      ['断开', hub => { hub.unaryReady = false; }],
      ['列表行变子代理', hub => { hub.sessions[0].origin = 'subagent'; }]
    ];
    for (const [label, mutate] of changes) {
      const { hub, calls, logs } = makeHub();
      let release;
      hub.conn = {
        call: (endpoint, args) => {
          calls.push([endpoint, args]);
          return new Promise(resolve => { release = resolve; });
        }
      };
      const pending = hub.readTurnOutline();
      mutate(hub);
      release({ ok: true, value: reply() });
      assert.deepEqual(plain(await pending), [], label);
      assert.equal(calls.length, 1, label);
      assert.doesNotMatch(logs.join('\n'), /SECRET_RESPONSE_TEXT|第一问|第二问/, label);
    }
  }
}

await verify();
console.log('PASS 轮次导航状态层（session/projections、严格大纲校验、按需读取、过期与折叠子代理过滤）');

if (process.argv.includes('--self-test')) {
  const mutations = [
    ['endpoint 字面量', 'aliases',
      "export const SESSION_PROJECTIONS_ENDPOINT: string = 'session/projections';",
      "export const SESSION_PROJECTIONS_ENDPOINT: string = 'session/projection';"],
    ['允许重复轮次', 'model',
      'if (turn <= previousTurn || seq <= previousSeq) {',
      'if (turn < previousTurn || seq < previousSeq) {'],
    ['忽略 seq 顺序', 'model',
      'if (turn <= previousTurn || seq <= previousSeq) {',
      'if (turn <= previousTurn) {'],
    ['放宽预览上限', 'model',
      '|| prompt.length > TURN_PROMPT_PREVIEW_LIMIT || response.length > TURN_RESPONSE_PREVIEW_LIMIT) {',
      ') {'],
    ['接受非 sequenced', 'model',
      "if (getString(reply, 'kind') !== 'sequenced') {",
      'if (false) {'],
    ['忽略额外字段', 'model',
      'if (!isRecord(item) || !hasOnlyMarkKeys(item)) {',
      'if (!isRecord(item)) {'],
    ['接受 -0/小数', 'model',
      'return Number.isSafeInteger(value) && value >= 0 && (value !== 0 || 1 / value > 0);',
      'return Number.isFinite(value) && value >= 0;'],
    ['忽略过期会话', 'hub',
      'if (!this.unaryReady || this.selectedSessionId !== agentId || this.hostRevision !== host',
      'if (!this.unaryReady || this.hostRevision !== host'],
    ['忽略主机世代', 'hub',
      '|| this.hostRevision !== host\n        || this.mobileHostId !== hostId',
      '|| false\n        || this.mobileHostId !== hostId'],
    ['忽略 follow 世代', 'hub',
      '|| this.followEpoch !== epoch',
      '|| false'],
    ['放行折叠子代理', 'hub',
      'if (!this.unaryReady || agentId.length === 0 || this.selectedSubagentParentId.length > 0) {',
      'if (!this.unaryReady || agentId.length === 0) {'],
    ['放行子代理行预检', 'hub',
      "if (selected !== undefined && selected.origin === 'subagent') {\n      return [];\n    }",
      'if (false) {\n      return [];\n    }'],
    ['放行回包后的子代理行', 'hub',
      "if (current !== undefined && current.origin === 'subagent') {\n        return [];\n      }",
      'if (false) {\n        return [];\n      }'],
    ['记录回包正文', 'hub',
      "this.record('turn outline fail ' + code);",
      "this.record('turn outline fail ' + JSON.stringify(result));"],
    ['窗口起点返回常量', 'hub',
      'return window === undefined ? -1 : window.first;',
      'return -1;'],
    ['首帧自动读取', 'hub',
      'export class SessionHub {',
      'export class SessionHub {\n  autoOutline(): void { this.readTurnOutline(); }']
  ];
  const base = sources();
  for (const [name, key, from, to] of mutations) {
    assert.ok(base[key].includes(from), 'mutation anchor missing: ' + name);
    const mutated = base[key].replace(from, to);
    assert.notEqual(mutated, base[key], 'mutation no-op: ' + name);
    await assert.rejects(() => verify({ [key]: mutated }), { name: 'AssertionError' }, name);
  }
  console.log('轮次导航状态层自测通过（' + mutations.length + ' 个变异）');
}
