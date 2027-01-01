#!/usr/bin/env node
/** 离线运行真实的面板状态机、Hub 查询和 HTTP 脱敏逻辑，不接触历史记录或设备。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const phone = 'phone/src/main/ets/mobile/';
const protocol = 'connection/src/main/ets/protocol/';
const compat = 'dshcompat/src/main/ets/';
const panel = read(phone + 'MobileMessageSearch.ets');
const hub = read('appstate/src/main/ets/store/SessionHub.ets');
const http = read(protocol + 'HttpClient.ets');
const connection = read(protocol + 'Connection.ets');
const aliases = read(compat + 'Aliases.ets');
const descriptor = read(compat + 'Endpoints.ets');
const names = read(compat + 'Index.ets');
const resources = ['mobile_message_search', 'mobile_plan_history'].flatMap(name =>
  JSON.parse(read('phone/src/main/resources/base/element/' + name + '.json')).string);
const noLogs = /\b(?:console|hilog)\s*\.|this\.(?:record|notify)\(|this\.lastError\s*=/;
const clone = value => JSON.parse(JSON.stringify(value));
const flush = () => new Promise(resolve => setImmediate(resolve));

function code(text, name, member = false) {
  const start = member ? '^  (?:private )?(?:async )?' : 'function ';
  const found = text.match(new RegExp(start + name + '\\([\\s\\S]*?^' + (member ? '  ' : '') + '\\}', 'm'));
  assert.ok(found, '找不到方法 ' + name);
  return found[0];
}

function verifyPrivacy(client, transport) {
  const log = client.match(/const safeUrl:[\s\S]+?\+\s*bodyForLog\);/);
  assert.ok(log);
  // 直接拦截实际请求日志。即使后续更换参数名，搜索端点也要整包脱敏。
  for (const [url, body] of [
    ['/api/session/search', '{"request":{"q":"private-test"}}'],
    ['/remote/api/session/search?other=1', '{"q":"private-test"}'],
    ['/api/other', '{"args":{"request":{"query":"private-test"}}}'],
    ['/api/other?query=private-test', undefined],
    ['/api/other', '{"token":"private-test"}'],
    ['/api/other', '{"value":"private-test"}']
  ]) {
    const lines = [];
    runInNewContext(stripTypeScriptTypes(log[0]), {
      url, body, post: true, header: {}, cookie: undefined, console: { info: line => lines.push(line) }
    });
    assert.equal(lines.length, 1);
    assert.doesNotMatch(lines[0], /private-test/);
    if (body) assert.match(lines[0], /body=\[redacted\]/);
  }
  // 响应路径不能记录原始正文，包括非 200 响应的错误文本。
  for (const text of [client.slice(log.index + log[0].length), code(transport, 'call', true),
    code(transport, 'callOnce', true), read(protocol + 'Envelope.ets')]) {
    assert.doesNotMatch(text, noLogs);
  }
}

const root = { id: 'root', origin: '', cwd: '/project', title: '测试会话' };
const rewind = { ...root, id: 'rewind', origin: 'rewind', title: '另一会话' };
const side = { ...root, id: 'side', origin: 'side' };
const child = { ...root, id: 'child', origin: 'subagent' };
const hidden = { ...root, id: 'hidden', cwd: '' };
const hit = (sessionId = root.id, snippet = '示例正文') => ({ sessionId, snippet });
const ok = (items = [hit()], hasMore = false) => ({ ok: true, value: { items, hasMore } });

function fixture(source, service, currentConversation = false, seedQuery = '', protocolAliases = aliases) {
  const method = code(service, 'searchSessionMessages', true);
  assert.doesNotMatch(source + method, noLogs);
  assert.doesNotMatch(source + method, /sendPrompt|openSession|selectSession|readFile|\.raw\b|session\/(?:page|follow)|AppStorage|PersistentStorage|preferences|loadOlder/);
  assert.match(source, /@Prop @Watch\('reset'\) owner:/);
  assert.match(source, /@Prop @Watch\('reset'\) active:/);
  assert.match(source, /onChange\([^\n]+this\.change\(text, false\)/);
  assert.match(source, /onSubmit\([^\n]+this\.change\(text, true\)/);
  assert.match(source, /onClick\([^\n]+this\.choose\(hit\)/);
  assert.match(source, /interface MessageHit\s*\{[\s\S]*?\boffset\s*\?\s*:\s*number\b/);
  assert.match(source, /onLocate:\s*\(\s*sessionId\s*:\s*string\s*,\s*messageId\s*:\s*string\s*,\s*offset\s*:\s*number\s*\)\s*=>\s*void/);
  assert.match(source, /private\s+(?:async\s+)?turnPage\s*\(\s*delta\s*:\s*number\s*\)/);
  assert.match(source, /this\.onLocate\(\s*[^,\n]+,\s*(?:hit\.messageId|messageId)\s*,\s*[^\n]+\)/);
  assert.match(source, /hit\.snippet/);
  assert.match(source, /Span\(|RichText|highlight/i);
  const listAt = source.search(/ForEach\(\s*this\.hits/);
  assert.ok(listAt >= 0, '找不到消息命中列表');
  const listSource = source.slice(listAt);
  const keyAt = listSource.search(/\},\s*\([^)]*\)\s*(?::\s*string\s*)?=>/);
  assert.ok(keyAt >= 0, '找不到消息结果键生成器');
  const keyExpr = listSource.slice(keyAt).match(/=>\s*([^\n]+)/);
  assert.ok(keyExpr, '找不到消息结果键');
  assert.match(keyExpr[1], /offset|\b(?:index|idx|seq|ordinal|i)\b/);
  assert.match(source, /@Prop @Watch\('reset'\) currentConversation:/);
  assert.match(source, /this\.setScope\(false\)/);
  assert.match(source, /this\.setScope\(true\)/);
  const script = [
    read(phone + 'MobileSecretDisplay.ets').replaceAll('export ', ''),
    aliases.match(/^export const SESSION_SEARCH_ENDPOINT:.*$/m)[0],
    code(aliases, 'argsFor'), code(protocolAliases, 'sessionSearchUnavailable'),
    code(read(compat + 'CompatIndex.ets'), 'buildArgs'), read(protocol + 'JsonValue.ets'),
    code(read(phone + 'MobileHelpers.ets'), 'sessionTitle'), code(read(phone + 'MobileHelpers.ets'), 'sessionCwdLabel'),
    'const hub = new class {', method, '}; const SessionHub = {shared() {return hub;}};',
    source.slice(source.indexOf('interface MessageHit'), source.indexOf('  build()'))
      .replace('@Component', '').replace('export struct', 'class').replaceAll('@State ', '')
      .replaceAll("@Prop @Watch('reset') ", '').replaceAll('@Prop ', '').replaceAll('@Link ', ''),
    '} ({ui: new MobileMessageSearch(), hub: hub})'
  ].join('\n').replaceAll('export ', '');
  const tasks = new Map(), calls = [], opened = [], located = [];
  let next = 0;
  const { ui, hub: api } = runInNewContext(stripTypeScriptTypes(script), {
    ArgsShape: { REQUEST: 'REQUEST' },
    TrajectoryKind: { MESSAGE: 'message' }, Speaker: { USER: 'user', ASSISTANT: 'assistant' },
    endpointOf(key) {
      const row = descriptor.split('  },').find(s => s.includes('#' + key + "'"));
      return { shape: row.match(/shape: ArgsShape\.(\w+)/)[1] };
    },
    setTimeout(fn, ms) { assert.ok(ms >= 150 && ms <= 500); tasks.set(++next, fn); return next; },
    clearTimeout(id) { tasks.delete(id); }
  });
  Object.assign(api, {
    hostRevision: 1, activity: {}, selectedSessionId: root.id, selectedTitle: root.title,
    subagentParentId: '', subagentMode: '', unaryReady: true,
    sessions: [root, rewind, hidden, side, child],
    trajectory: [], workspaceRows: [], archivedSessionIds: [],
    snapshot() { return { connected: this.unaryReady, selectedSessionId: this.selectedSessionId,
      selectedTitle: this.selectedTitle, subagentParentId: this.subagentParentId, subagentMode: this.subagentMode,
      sessions: this.sessions, trajectory: this.trajectory, workspaceRows: this.workspaceRows,
      archivedSessionIds: this.archivedSessionIds }; },
    terminalHostRevision() { return this.hostRevision; },
    conn: { call(endpoint, args, options) {
      const pending = Promise.withResolvers();
      calls.push({ endpoint, args: clone(args), options: clone(options), ...pending });
      return pending.promise;
    } }
  });
  Object.assign(ui, { active: true, owner: 'owner', currentConversation, seedQuery,
    onOpen: item => opened.push(item), onLocate: (sessionId, id, offset) => located.push([sessionId, id, offset]) });
  ui.aboutToAppear();
  return { ui, api, tasks, calls, opened, located, tick() {
    assert.equal(tasks.size, 1);
    for (const [key, fn] of tasks) { tasks.delete(key); fn(); }
  } };
}

async function verify(source, service) {
  const start = () => fixture(source, service);
  // Match WebUI search scope even when the host content index is available.
  {
    const f = start();
    f.api.sessions = [root,rewind,{...root,id:'blank',blank:true},{...root,id:'saved'},child,side];
    f.api.archivedSessionIds=['saved'];
    f.ui.change('测试会话',true);
    f.calls[0].resolve(ok([hit('saved'),hit('rewind'),hit('blank'),hit('child'),hit('side'),hit('root','补充正文'),hit('root','重复')]));
    await flush();
    assert.deepEqual(clone(f.ui.hits.map(row=>row.id)),['root','rewind']);
    assert.equal(f.ui.hits[0].snippet,'补充正文');
    f.api.archivedSessionIds.push('root');
    f.ui.choose(f.ui.hits[0]);
    assert.equal(f.opened.length,0,'归档范围变化不再允许打开旧卡');
    f.ui.archivedOnly=true;
    f.ui.reset();
    f.ui.change('测试会话',true);
    f.calls[1].resolve(ok([hit('rewind')]));
    await flush();
    assert.deepEqual(clone(f.ui.hits.map(row=>row.id)),['root','saved']);
  }
  const { ui, api, tasks, calls, opened } = start();
  for (const invalid of ['   ', 'a\u0000b', '😀'.repeat(251)]) {
    ui.change(invalid, true);
    assert.equal(await api.searchSessionMessages(invalid), undefined);
    assert.equal(ui.phase, invalid.trim() ? 'invalid' : 'idle');
  }
  for (const text of ['a', 'ab', ' abc ']) ui.change(text, false);
  assert.equal(tasks.size, 1);
  assert.equal(calls.length, 0);
  ui.change(' abc ', true);
  ui.change(' abc ', true);
  assert.equal(tasks.size, 0);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].endpoint, 'session/search');
  assert.deepEqual(calls[0].args, { request: { query: 'abc' } });
  assert.equal(calls[0].options.allowAuthRetry, false);
  ui.change('😀'.repeat(250), true);
  const snippet = '😀'.repeat(240);
  calls[1].resolve(ok([hit('rewind', snippet), hit('root'), hit('missing'), hit('root'), hit('child'),
    hit('side'), hit('hidden')], true));
  await flush();
  assert.equal(ui.phase, 'ready');
  assert.equal(ui.more, true);
  assert.deepEqual(clone(ui.hits.map(row => row.id)), ['rewind', 'root']);
  assert.equal(ui.hits[0].snippet, snippet);
  calls[0].resolve(ok([]));
  await flush();
  assert.equal(ui.phase, 'ready', '旧查询晚到不覆盖新结果');
  assert.equal(opened.length, 0);
  const previous = ui.hits[0];
  ui.change('另一次查询', true);
  calls[2].resolve(ok());
  await flush();
  ui.choose(previous);
  assert.equal(opened.length, 0);
  const chosen = ui.hits[0];
  ui.choose(chosen);
  ui.choose(chosen);
  assert.deepEqual(opened, [root]);
  assert.equal(ui.query, '');
  assert.equal(ui.hits.length, 0);

  for (const [response, phase] of [
    [ok([]), 'empty'], [ok([hit('missing')]), 'unlisted'], [ok([hit('root', 42)]), 'failed'],
    [ok(Array(21).fill(hit())), 'failed'], [{ ok: true, value: { items: [] } }, 'failed'],
    [{ ok: false, error: { httpStatus: 404 } }, 'unsupported'],
    [{ ok: false, error: { code: 'gateway/invocation-unavailable' } }, 'unsupported'],
    [{ ok: false, error: { code: 'gateway/lookup-failed' } }, 'failed'],
    [{ ok: false, error: { code: 'gateway/internal', message: 'session search is unavailable: test' } }, 'unsupported'],
    [{ ok: false, error: { code: 'gateway/internal', message: 'private-test' } }, 'failed']
  ]) {
    const test = start();
    test.ui.change('hello', true);
    test.calls.at(-1).resolve(response);
    await flush();
    assert.equal(test.ui.phase, phase);
    assert.equal(test.ui.hits.length, 0);
  }
  ui.change('hello', true);
  calls.at(-1).reject(new Error('private-test'));
  await flush();
  assert.equal(ui.phase, 'failed');
  assert.equal(ui.query, 'hello');
  const removed = start();
  removed.ui.change('test', true);
  removed.calls[0].resolve(ok());
  await flush();
  removed.api.sessions = [rewind];
  removed.ui.choose(removed.ui.hits[0]);
  assert.equal(removed.opened.length, 0, '会话列表刷新后不能把结果指向其他会话');
  assert.equal(removed.ui.phase, 'unlisted');
  assert.equal(removed.ui.query, 'test');
  for (const sessions of [[], [side, hidden, child]]) {
    const inst = start();
    inst.api.sessions = sessions;
    inst.ui.change('test', true);
    assert.equal(inst.ui.phase, 'unlisted');
    assert.equal(inst.calls.length, 0);
  }

  for (const change of [
    f => { f.api.hostRevision++; },
    f => { f.api.selectedSessionId = 'other'; },
    f => { f.api.unaryReady = false; },
    f => { f.api.sessions = []; },
    f => { f.ui.active = false; },
    f => { f.ui.aboutToDisappear(); },
    f => { f.ui.owner = 'other'; f.ui.reset(); }
  ]) {
    const delayed = start();
    delayed.ui.change('test', false);
    change(delayed);
    if (delayed.tasks.size) delayed.tick();
    assert.equal(delayed.calls.length, 0, '等待防抖时上下文已失效');
    const pending = start();
    pending.ui.change('test', false);
    pending.tick();
    change(pending);
    pending.calls[0].resolve(ok());
    await flush();
    assert.equal(pending.ui.hits.length, 0, '不能渲染失效的搜索响应');
    const finished = start();
    finished.ui.change('test', true);
    finished.calls[0].resolve(ok());
    await flush();
    const stale = finished.ui.hits[0];
    change(finished);
    finished.ui.choose(stale);
    assert.equal(finished.opened.length, 0, '不能打开旧卡片');
  }

  for (const change of [
    api => { api.hostRevision++; }, api => { api.selectedSessionId = 'other'; },
    api => { api.activity = {}; }, api => { api.unaryReady = false; }
  ]) {
    const f = start();
    const result = f.api.searchSessionMessages('test');
    change(f.api);
    f.calls[0].resolve(ok());
    assert.equal(await result, undefined, 'Hub 只返回同一主机与会话的结果');
  }
}

const disabled = { ok: false, error: { code: 'gateway/internal',
  message: 'session search failed: SessionQueryError: session search is disabled: '
    + 'this deployment configures the session-query index with openAt "never"' } };
const message = (id, fields = {}) => ({ id, kind: 'message', speaker: 'user', internal: false,
  body: '正文 [A.*] 片段', ...fields });

async function verifyLocal(source, endpoint = aliases) {
  const local = () => fixture(source, hub, true);
  const openSubagent = (mode, sessions) => {
    const f = local();
    f.api.selectedSessionId = child.id;
    f.api.selectedTitle = '子代理';
    f.api.subagentParentId = root.id;
    f.api.subagentMode = mode;
    f.api.sessions = sessions;
    f.ui.reset();
    return f;
  };
  const f = local();
  const { ui, api, located, calls } = f;
  api.trajectory = [
    message('earlier', { body: '[file]', userText: '正文 [A.*] 片段' }),
    message('later', { speaker: 'assistant' }), message('duplicate'),
    message('hidden', { internal: true }), message('tool', { kind: 'tool' }),
    message('agent', { relayKind: 'agent-message' }), message('system', { speaker: 'system' }),
    message('reason', { kind: 'reasoning' }), message('error', { kind: 'error' }),
    message('attachment', { userText: '' }), message('aside', { body: '  <system-reminder>[A.*]' }),
    message('attachment-note', { userText: '<system-reminder>[A.*]' }),
    message('unrelated', { body: 'AA', reasoning: '[A.*]', userAttachments: [{ name: '[A.*]' }] })
  ];
  ui.change('[a.*]', false);
  f.tick();
  assert.equal(calls.length, 0);
  assert.deepEqual(clone(ui.hits.map(item => item.messageId)), ['duplicate', 'later', 'earlier']);
  assert.deepEqual(clone(ui.hits.map(item => item.offset)), [3, 3, 3]);
  assert.equal(ui.more, false);
  const target = ui.hits[1];
  ui.choose(target);
  ui.choose(target);
  assert.deepEqual(located, [[root.id, 'later', 3]]);
  assert.equal(f.opened.length, 0);
  api.trajectory = [message('masked', { body: 'https://guest:FICTIONAL421@example.invalid/test' })];
  ui.change('guest', true);
  assert.equal(ui.hits.length, 1);
  assert.equal(ui.hits[0].offset, 8);
  assert.equal(ui.hits[0].snippet, 'https://guest:************@example.invalid/test');
  ui.change('FICTIONAL421', true);
  assert.equal(ui.phase, 'empty', '搜索前先遮蔽敏感文字，不能命中被遮蔽内容');
  assert.equal(ui.hits.length, 0);
  api.trajectory = [message('masked-context', { body: 'abc https://guest:FICTIONAL421@example.invalid/test abc' })];
  ui.change('abc', true);
  const maskedBody = api.trajectory[0].body;
  assert.deepEqual(clone(ui.hits.map(item => item.offset)), [0, maskedBody.lastIndexOf('abc')]);
  assert.ok(ui.hits.every(item => item.snippet.includes('***') && !item.snippet.includes('FICTIONAL421')));
  {
    const f = local();
    const body = 'The number on line 4 of `Meter2037.txt` (linked from `Valley2037.md`) is **748**.';
    f.api.trajectory = [message('answer', { speaker: 'assistant', body })];
    f.ui.change('748', true);
    const answer = f.ui.hits[0];
    assert.equal(answer.snippet,
      'The number on line 4 of Meter2037.txt (linked from Valley2037.md) is 748.');
    assert.equal(answer.snippet.substring(answer.highlightStart,
      answer.highlightStart + answer.highlightLength), '748');
    assert.equal(answer.offset, body.indexOf('748'));
    f.ui.choose(answer);
    assert.deepEqual(f.located, [[root.id, 'answer', body.indexOf('748')]]);
    f.ui.change('Meter2037.txt', true);
    const code = f.ui.hits[0];
    assert.equal(code.snippet, answer.snippet);
    assert.equal(code.snippet.substring(code.highlightStart,
      code.highlightStart + code.highlightLength), 'Meter2037.txt');
    assert.equal(code.offset, body.indexOf('Meter2037.txt'));
  }
  {
    const f = local();
    const body = 'The number of `Meter2037.txt` is **748**.';
    f.api.trajectory = [message('user', { body })];
    f.ui.change('748', true);
    assert.equal(f.ui.hits[0].snippet, body);
    assert.equal(f.ui.hits[0].snippet.substring(f.ui.hits[0].highlightStart,
      f.ui.hits[0].highlightStart + f.ui.hits[0].highlightLength), '748');
  }
  {
    const f = local();
    const body = 'plain `a**b` and **bold** then https://guest:ab@example.invalid/x https://guest:cd@example.invalid/y';
    f.api.trajectory = [message('mixed', { speaker: 'assistant', body })];
    f.ui.change('plain', true);
    assert.equal(f.ui.hits[0].snippet,
      'plain a**b and bold then https://guest:**@example.invalid/x https://guest:**@example.invalid/y');
    assert.equal(f.ui.hits[0].highlightStart, 0);
    assert.equal(f.ui.hits[0].highlightLength, 5);
    f.ui.change('`a**b`', true);
    const query = f.ui.hits[0];
    assert.equal(query.snippet,
      'plain `a**b` and bold then https://guest:**@example.invalid/x https://guest:**@example.invalid/y');
    assert.equal(query.snippet.substring(query.highlightStart,
      query.highlightStart + query.highlightLength), '`a**b`');
    f.ui.change('**bold**', true);
    const bold = f.ui.hits[0];
    assert.equal(bold.snippet,
      'plain a**b and **bold** then https://guest:**@example.invalid/x https://guest:**@example.invalid/y');
    assert.equal(bold.snippet.substring(bold.highlightStart,
      bold.highlightStart + bold.highlightLength), '**bold**');
  }
  {
    const f = local();
    const body = 'unpaired ` and **open, escaped \\`literal\\` and \\**star\\**, keep *single* raw';
    f.api.trajectory = [message('literal', { speaker: 'assistant', body })];
    f.ui.change('unpaired', true);
    assert.equal(f.ui.hits[0].snippet, body);
  }
  api.trajectory = [];
  ui.change('未匹配', true);
  assert.equal(ui.phase, 'empty');
  api.trajectory = Array.from({ length: 21 }, (_, i) => message('m' + i, { body: '😀'.repeat(80) + 'a' + '😀'.repeat(180) }));
  ui.change('a', true);
  assert.equal(ui.hits.length, 20);
  assert.equal(ui.more, true);
  assert.ok(ui.hits.every(row => row.offset === 160 && row.snippet.length <= 236
    && row.snippet.isWellFormed() && row.snippet.includes('a')));
  const stale = ui.hits[0];
  api.trajectory = [];
  ui.choose(stale);
  assert.equal(ui.phase, 'empty');
  assert.equal(located.length, 1);
  ui.getUIContext = () => ({ getFocusController: () => ({ clearFocus() {} }) });
  ui.change('只在本机查找', false);
  ui.showPlans();
  assert.equal(ui.plans, true);
  assert.ok(ui.scopeSelected('plan') && !ui.scopeSelected('current') && !ui.scopeSelected('all'));
  assert.equal(f.tasks.size, 0);
  ui.change('切页后迟到输入', true);
  assert.equal(ui.query, '只在本机查找');
  ui.setScope(false);
  assert.equal(ui.plans, false);
  assert.ok(!ui.scopeSelected('plan') && ui.scopeSelected('all'));
  assert.equal(ui.query, '', '切到主机搜索不能自动外传本机搜索词');
  assert.equal(calls.length, 0);
  assert.equal(f.tasks.size, 0);
  ui.change('全局', true);
  assert.equal(calls.length, 1);
  ui.setScope(true);
  calls[0].resolve(ok());
  await flush();
  f.tick();
  assert.equal(ui.phase, 'empty', '主机迟到响应不能覆盖本地结果');
  assert.equal(calls.length, 1);

  for (const change of [
    api => { api.hostRevision++; }, api => { api.selectedSessionId = rewind.id; },
    api => { api.trajectory[0].internal = true; }, api => { api.trajectory[0].body = '不同的内容'; },
    api => { api.trajectory[0].body = '  正文'; }, api => { api.trajectory[0].speaker = 'assistant'; }
  ]) {
    const item = local();
    item.api.trajectory = [message('same')];
    item.ui.change('正文', true);
    const old = item.ui.hits[0];
    change(item.api);
    item.ui.choose(old);
    assert.equal(item.located.length, 0);
    assert.equal(item.calls.length, 0);
  }

  {
    const f = local();
    const body = 'x'.repeat(240) + 'ALPHA foo ' + 'y'.repeat(240) + '\n'
      + 'z'.repeat(240) + 'BETA foo';
    const first = body.indexOf('foo');
    const second = body.indexOf('foo', first + 3);
    f.api.trajectory = [message('old', { body: 'foo old' }), message('multi', { body })];
    f.ui.change('foo', true);
    assert.equal(f.calls.length, 0);
    assert.equal(f.ui.more, false);
    assert.deepEqual(clone(f.ui.hits.map(row => [row.messageId, row.offset])),
      [['multi', first], ['multi', second], ['old', 0]]);
    const firstHit = f.ui.hits[0];
    const secondHit = f.ui.hits[1];
    assert.ok(firstHit.snippet.includes('ALPHA') && firstHit.snippet.includes('foo'));
    assert.ok(!firstHit.snippet.includes('BETA'));
    assert.ok(secondHit.snippet.includes('BETA') && secondHit.snippet.includes('foo'));
    assert.ok(!secondHit.snippet.includes('ALPHA'));
    assert.notEqual(firstHit.snippet, secondHit.snippet);
    assert.ok(f.ui.hits.every(row => row.snippet.isWellFormed() && row.snippet.includes('foo')));
    f.ui.choose(secondHit);
    assert.deepEqual(f.located, [[root.id, 'multi', second]]);

    const firstChoice = local();
    firstChoice.api.trajectory = [message('multi', { body })];
    firstChoice.ui.change('foo', true);
    assert.equal(firstChoice.ui.hits[0].offset, first);
    firstChoice.ui.choose(firstChoice.ui.hits[0]);
    assert.deepEqual(firstChoice.located, [[root.id, 'multi', first]]);
  }
  {
    const f = local();
    f.api.trajectory = [message('emoji', { body: '😀foo😀foo' })];
    f.ui.change('foo', true);
    assert.deepEqual(clone(f.ui.hits.map(row => row.offset)), [2, 7]);
    assert.ok(f.ui.hits.every(row => row.snippet.isWellFormed() && row.snippet.includes('foo')));
    f.ui.choose(f.ui.hits[1]);
    assert.deepEqual(f.located, [[root.id, 'emoji', 7]]);
  }
  {
    const f = local();
    const body = 'xy' + '😀'.repeat(80) + 'a' + '😀'.repeat(180);
    f.api.trajectory = [message('split', { body })];
    f.ui.change('a', true);
    assert.equal(f.ui.hits.length, 1);
    assert.equal(f.ui.hits[0].offset, 162);
    assert.ok(f.ui.hits[0].snippet.length <= 236);
    assert.ok(f.ui.hits[0].snippet.isWellFormed());
    assert.ok(f.ui.hits[0].snippet.includes('a'));
  }
  {
    const f = local();
    const query = '😀'.repeat(250);
    assert.equal(query.length, 500);
    f.api.trajectory = [message('long', { body: 'x' + query + 'y' })];
    f.ui.change(query, true);
    assert.equal(f.ui.phase, 'ready');
    assert.equal(f.ui.hits.length, 1);
    assert.equal(f.ui.hits[0].offset, 1);
    assert.ok(f.ui.hits[0].snippet.includes(query), '片段完整显示 500 字符查询词');
    assert.ok(f.ui.hits[0].snippet.isWellFormed());
  }
  {
    const f = local();
    f.api.trajectory = Array.from({ length: 21 }, (_, i) => message('p' + i, { body: 'a ' + i }));
    f.ui.change('a', true);
    assert.equal(f.calls.length, 0);
    assert.equal(f.ui.hits.length, 20);
    assert.equal(f.ui.more, true);
    assert.deepEqual(clone(f.ui.hits.map(row => row.messageId)),
      Array.from({ length: 20 }, (_, i) => 'p' + (20 - i)));
    await f.ui.turnPage(1);
    assert.equal(f.calls.length, 0, '翻页不请求 Host');
    assert.equal(f.ui.hits.length, 1);
    assert.equal(f.ui.more, false);
    assert.deepEqual(clone(f.ui.hits.map(row => row.messageId)), ['p0']);
    await f.ui.turnPage(1);
    assert.equal(f.ui.hits.length, 1);
    assert.equal(f.ui.more, false);
    await f.ui.turnPage(-1);
    assert.equal(f.ui.hits.length, 20);
    assert.equal(f.ui.more, true);
    assert.equal(f.ui.hits[0].messageId, 'p20');
    assert.equal(f.ui.hits[19].messageId, 'p1');
    await f.ui.turnPage(-1);
    assert.equal(f.ui.hits.length, 20);
    assert.equal(f.ui.more, true);
    assert.equal(f.ui.hits[0].messageId, 'p20');
    assert.equal(f.ui.hits[19].messageId, 'p1');
    assert.equal(f.calls.length, 0);
  }
  {
    const f = local();
    f.api.trajectory = Array.from({ length: 21 }, (_, i) => message('q' + i, { body: 'hit ' + i }));
    f.ui.change('hit', true);
    await f.ui.turnPage(1);
    assert.equal(f.ui.hits.length, 1);
    const hit = f.ui.hits[0];
    assert.equal(hit.messageId, 'q0');
    assert.equal(hit.offset, 0);
    f.ui.choose(hit);
    assert.deepEqual(f.located, [[root.id, 'q0', 0]]);
  }
  {
    const f = local();
    f.api.trajectory = [message('old', { body: 'hit old' }), message('newest', { body: 'hit '.repeat(22) })];
    f.ui.change('hit', true);
    assert.equal(f.ui.hits.length, 20);
    assert.equal(f.ui.more, true);
    assert.ok(f.ui.hits.every(row => row.messageId === 'newest'));
    assert.deepEqual(clone(f.ui.hits.map(row => row.offset)),
      Array.from({ length: 20 }, (_, i) => i * 4));
    await f.ui.turnPage(1);
    assert.equal(f.calls.length, 0);
    assert.equal(f.ui.hits.length, 3);
    assert.equal(f.ui.more, false);
    assert.deepEqual(clone(f.ui.hits.map(row => [row.messageId, row.offset])),
      [['newest', 80], ['newest', 84], ['old', 0]]);
  }
  {
    const f = local();
    f.api.trajectory = Array.from({ length: 21 }, (_, i) => message('r' + i, { body: 'a b ' + i }));
    f.ui.change('a', true);
    await f.ui.turnPage(1);
    assert.equal(f.ui.hits.length, 1);
    assert.equal(f.ui.more, false);
    f.ui.change('b', true);
    assert.equal(f.ui.hits.length, 20);
    assert.equal(f.ui.more, true);
    assert.equal(f.ui.hits[0].messageId, 'r20');
    assert.equal(f.calls.length, 0);
    await f.ui.turnPage(1);
    assert.equal(f.ui.hits.length, 1);
    f.ui.change('', true);
    assert.equal(f.ui.phase, 'idle');
    assert.equal(f.ui.hits.length, 0);
    assert.equal(f.ui.more, false);
    await f.ui.turnPage(1);
    assert.equal(f.ui.hits.length, 0);
    f.ui.change('a', true);
    assert.equal(f.ui.hits.length, 20);
    assert.equal(f.ui.more, true);
    assert.equal(f.ui.hits[0].messageId, 'r20');
  }
  {
    const f = local();
    f.api.trajectory = Array.from({ length: 21 }, (_, i) => message('s' + i, { body: 'foo ' + i }));
    f.ui.change('foo', true);
    const oldPage = f.ui.hits[0];
    assert.equal(oldPage.messageId, 's20');
    await f.ui.turnPage(1);
    assert.equal(f.ui.hits.length, 1);
    f.ui.choose(oldPage);
    assert.equal(f.located.length, 0, '旧页结果不能定位');
    assert.equal(f.opened.length, 0);
    assert.equal(f.calls.length, 0);
  }
  for (const mutate of [
    row => { row.offset = row.offset + 1; },
    row => { row.offset = undefined; }
  ]) {
    const f = local();
    f.api.trajectory = [message('bad-offset', { body: 'abc foo tail' })];
    f.ui.change('foo', true);
    assert.equal(f.ui.hits[0].offset, 4);
    mutate(f.ui.hits[0]);
    f.ui.choose(f.ui.hits[0]);
    assert.equal(f.located.length, 0, '偏移不再命中原文时不能定位');
  }
  {
    const f = local();
    f.api.trajectory = [message('same', { body: 'foo foo' })];
    f.ui.change('foo', true);
    const old = f.ui.hits[1];
    f.ui.change('bar', true);
    f.ui.choose(old);
    assert.equal(f.located.length, 0, '换词后的旧结果不能定位');
    assert.equal(f.calls.length, 0);
  }
  {
    const f = local();
    f.api.trajectory = Array.from({ length: 21 }, (_, i) => message('t' + i, { body: 'topic ' + i }));
    f.ui.change('topic', true);
    await f.ui.turnPage(1);
    assert.equal(f.ui.hits.length, 1);
    f.api.selectedSessionId = rewind.id;
    f.ui.choose(f.ui.hits[0]);
    assert.equal(f.located.length, 0, '切会话后的旧页结果不能定位');
    f.ui.reset();
    assert.equal(f.ui.query, '');
    assert.equal(f.ui.hits.length, 0);
    assert.equal(f.ui.more, false);
    assert.equal(f.ui.phase, 'idle');
    await f.ui.turnPage(1);
    assert.equal(f.ui.hits.length, 0);
    assert.equal(f.calls.length, 0);
  }
  {
    const f = local();
    f.api.trajectory = Array.from({ length: 21 }, (_, i) => message('u' + i, { body: 'topic ' + i }));
    f.ui.change('topic', true);
    await f.ui.turnPage(1);
    assert.equal(f.ui.hits.length, 1);
    f.ui.active = false;
    f.ui.reset();
    assert.equal(f.ui.query, '');
    assert.equal(f.ui.hits.length, 0);
    assert.equal(f.ui.more, false);
    assert.equal(f.ui.phase, 'idle');
    await f.ui.turnPage(1);
    assert.equal(f.ui.hits.length, 0);
    assert.equal(f.calls.length, 0);
  }
  for (const mode of ['one-shot', 'continuable', 'unknown']) {
    for (const sessions of [[root, rewind, hidden, side], []]) {
      const f = openSubagent(mode, sessions);
      f.api.trajectory = Array.from({ length: 21 }, (_, i) => message('sub' + i, { body: '正文 ' + i }));
      f.ui.change('正文', true);
      assert.equal(f.calls.length, 0, '已打开子代理本机查找不向全局发请求');
      assert.equal(f.ui.phase, 'ready');
      assert.equal(f.ui.hits.length, 20);
      assert.equal(f.ui.more, true);
      assert.deepEqual(clone(f.ui.hits.map(row => row.messageId)),
        Array.from({ length: 20 }, (_, i) => 'sub' + (20 - i)));
      assert.ok(f.ui.hits.every(row => row.id === child.id && row.offset === 0));
      await f.ui.turnPage(1);
      assert.equal(f.calls.length, 0, '子代理上下翻页不请求主机');
      assert.equal(f.ui.hits.length, 1);
      assert.equal(f.ui.more, false);
      assert.equal(f.ui.hits[0].messageId, 'sub0');
      await f.ui.turnPage(-1);
      assert.equal(f.calls.length, 0);
      assert.equal(f.ui.hits.length, 20);
      assert.equal(f.ui.more, true);
      assert.equal(f.ui.hits[0].messageId, 'sub20');
      const picked = f.ui.hits[0];
      f.ui.choose(picked);
      assert.deepEqual(f.located, [[child.id, 'sub20', 0]]);
      assert.equal(f.opened.length, 0);
      assert.equal(f.calls.length, 0, '子代理定位不向全局发请求');
    }
  }
  {
    const f = openSubagent('one-shot', [root]);
    f.ui.change('正文', true);
    assert.equal(f.ui.phase, 'empty', '已打开子代理只查已加载正文');
    assert.equal(f.ui.hits.length, 0);
    assert.equal(f.calls.length, 0);
  }
  for (const sessions of [[root, rewind, hidden, side], []]) {
    const f = openSubagent('', sessions);
    f.api.trajectory = [message('closed-child', { body: '子代理正文' })];
    f.ui.change('正文', true);
    assert.equal(f.ui.phase, 'unlisted', '缺少真实 subagentMode 时不能按已打开子代理查找');
    assert.equal(f.ui.hits.length, 0);
    assert.equal(f.calls.length, 0);
    await f.ui.turnPage(1);
    assert.equal(f.ui.hits.length, 0);
    assert.equal(f.calls.length, 0);
  }
  {
    const f = openSubagent('one-shot', [root]);
    f.api.trajectory = Array.from({ length: 21 }, (_, i) => message('subpage' + i, { body: '子代理正文 ' + i }));
    f.ui.change('正文', true);
    const oldPage = f.ui.hits[0];
    await f.ui.turnPage(1);
    assert.equal(f.ui.hits.length, 1);
    f.ui.choose(oldPage);
    assert.equal(f.located.length, 0, '子代理旧页结果不能定位');
    assert.equal(f.opened.length, 0);
    assert.equal(f.calls.length, 0);
  }
  for (const change of [
    api => { api.hostRevision++; },
    api => { api.selectedSessionId = rewind.id; api.selectedTitle = rewind.title; api.subagentParentId = ''; api.subagentMode = ''; },
    api => { api.selectedSessionId = 'other-child'; api.subagentParentId = root.id; }
  ]) {
    const f = openSubagent('continuable', [root, rewind]);
    f.api.trajectory = Array.from({ length: 21 }, (_, i) => message('loc' + i, { body: '子代理正文 ' + i }));
    f.ui.change('正文', true);
    const stale = f.ui.hits[0];
    change(f.api);
    f.ui.choose(stale);
    assert.equal(f.located.length, 0, '跨主机或换会话后的子代理旧点击不能定位');
    assert.equal(f.opened.length, 0);
    assert.equal(f.calls.length, 0, '阻断旧点击时不能向全局发请求');
    await f.ui.turnPage(1);
    assert.equal(f.calls.length, 0);
  }

  for (const response of [disabled, { ok: false, error: { code: 'SESSION_QUERY_SEARCH_DISABLED' } }]) {
    const item = fixture(source, hub, false, '测试', endpoint);
    item.api.trajectory = [message('background')];
    item.api.sessions.push({ ...root, id: 'empty', blank: true }, { ...root, id: 'archived' });
    item.api.archivedSessionIds = ['archived'];
    item.api.workspaceRows = [{ path: '/project', title: 'Research' }];
    assert.deepEqual(item.calls[0].args, { request: { query: '测试' } });
    item.calls[0].resolve(response);
    await flush();
    assert.equal(item.ui.phase, 'ready');
    assert.equal(item.ui.noIndex, true);
    assert.deepEqual(clone(item.ui.hits.map(row => row.id)), [root.id]);
    assert.equal(item.ui.hits[0].snippet, 'Research');
    item.ui.change('正文', true);
    assert.equal(item.ui.phase, 'unsupported', '列表不应查找后台的会话正文');
    item.ui.change('reSEARch', true);
    assert.deepEqual(clone(item.ui.hits.map(row => row.id)), ['root', 'rewind']);
    assert.equal(item.calls.length, 1, '本次搜索面板中禁用索引后仅匹配本地目录');
    assert.equal(item.ui.hits.every(row => row.offset === undefined), true);
    item.ui.choose(item.ui.hits[1]);
    assert.deepEqual(item.opened, [rewind]);
    assert.equal(item.located.length, 0);
    item.ui.archivedOnly = true;
    item.ui.reset();
    item.ui.change('archived', true);
    item.calls[1].resolve(disabled);
    await flush();
    assert.deepEqual(clone(item.ui.hits.map(row => row.id)), ['archived']);
  }
  const unrelated = fixture(source, hub, false, '测试', endpoint);
  unrelated.calls[0].resolve({ ok: false, error: { code: 'gateway/internal', message: 'unrelated search is disabled' } });
  await flush();
  assert.equal(unrelated.ui.phase, 'failed', '不能把无关内部异常当成禁用索引');
}

async function verifyRegistry(service) {
  const registry = ['bindMobileHost', 'refreshWorkspaceRegistry', 'openWorkspaceStream', 'stopWorkspaceStream',
    'handleWorkspaceFrame', 'ensureWorkspace', 'deleteWorkspace', 'archiveSession', 'unarchiveSession'];
  const src = [
    ...aliases.match(/^export const WORKSPACE_\w+_ENDPOINT:.*$/gm),
    read(protocol + 'JsonValue.ets'), ...['projectWorkspaceRows', 'projectWorkspaceRow', 'getStringArray']
      .map(name => code(service, name)),
    'new class {', ...registry.map(name => code(service, name, true)), '}'
  ].join('\n').replaceAll('export ', '');
  const api = runInNewContext(stripTypeScriptTypes(src), {
    argsFor: (_name, args) => args, SessionActivity: class {},
    notice: code => ({ code }), noticeWith: code => ({ code }), friendlyFailure: code => code
  });
  const streams = [], calls = [];
  let reopen = false;
  Object.assign(api, {
    mobileHostId: 'first', hostRevision: 1, workspaceEpoch: 0, workspaceSelectionEpoch: 0, unaryReady: true, followEpoch: 0,
    workspaceRows: [], archivedIds: [], pendingArchiveIds: [], workspaceId: 'selected', workspacePath: '/selected', defaultWorkspace: '/default',
    outboxList: [], selectedSessionId: '', parkedOutboxes: new Map(), attachmentList: [], lastError: '',
    stopRunWatch() {}, notify() {}, record() {},
    conn: {
      openStream(_endpoint, _args, sink) {
        const stream = { sink, stopped: 0 };
        streams.push(stream);
        if (reopen) {
          reopen = false;
          api.refreshWorkspaceRegistry();
        }
        return () => { stream.stopped++; sink.onError('stopped', 'stale'); };
      },
      call() {
        const pending = Promise.withResolvers();
        calls.push(pending);
        return pending.promise;
      }
    }
  });
  const baseline = id => ({ type: 'baseline', value: {
    items: [{ workspaceId: 'same', path: '/project', title: id }], archivedSessionIds: [id] } });
  api.refreshWorkspaceRegistry();
  streams[0].sink.onItem(baseline('first'));
  api.bindMobileHost('first');
  assert.equal(api.workspaceRows[0].title, 'first');
  const late = [api.ensureWorkspace('/other'), api.deleteWorkspace('same'), api.archiveSession('same'),
    api.unarchiveSession('same')];
  api.bindMobileHost('second');
  assert.equal(api.workspaceRows.length, 0);
  assert.equal(api.archivedIds.length, 0);
  assert.equal(streams[0].stopped, 1);
  assert.deepEqual([api.workspaceId, api.workspacePath, api.defaultWorkspace], ['', '', '/default'],
    '切换主机清除旧工作区选择但保留默认工作区');
  api.refreshWorkspaceRegistry();
  streams[1].sink.onItem(baseline('second'));
  streams[0].sink.onItem(baseline('stale'));
  streams[0].sink.onError('closed', 'old');
  for (const call of calls) call.resolve({ ok: true, value: { archivedSessionIds: ['stale'], workspace: { workspaceId: 'stale' } } });
  await Promise.all(late);
  assert.equal(await late[0], '', '旧主机的 ensureWorkspace 回包必须丢弃');
  for (const result of await Promise.all(late.slice(1))) {
    assert.equal(result.code, 'offline', '旧主机的写回包不能落到新主机');
  }
  assert.equal(api.workspaceRows[0]?.title, 'second');
  assert.deepEqual(clone(api.archivedIds), ['second']);
  assert.deepEqual([api.workspaceId, api.workspacePath, api.defaultWorkspace], ['', '', '/default'],
    '过期回包不能污染新主机工作区或默认工作区');
  assert.equal(api.lastError, '');
  const fresh = api.ensureWorkspace('/fresh');
  calls.at(-1).resolve({ ok: true, value: { created: true, workspace: { workspaceId: 'fresh' } } });
  assert.equal(await fresh, '工作区已注册：/fresh');
  assert.deepEqual([api.workspaceId, api.workspacePath, api.defaultWorkspace], ['fresh', '/fresh', '/default']);
  api.bindMobileHost('second');
  assert.deepEqual([api.workspaceId, api.workspacePath, api.defaultWorkspace], ['fresh', '/fresh', '/default'],
    '同一主机重连保留已选工作区和默认工作区');
  assert.equal(streams[1].stopped, 0);
  reopen = true;
  api.refreshWorkspaceRegistry();
  assert.equal(streams[1].stopped, 1);
  assert.equal(streams[2].stopped, 1, '旧的 openStream 返回不能覆盖刚装上的新取消函数');
  assert.equal(streams[3].stopped, 0);
  streams[3].sink.onItem(baseline('latest'));
  streams[1].sink.onItem(baseline('stale'));
  streams[2].sink.onError('closed', 'stale');
  assert.equal(api.workspaceRows[0]?.title, 'latest');
  assert.equal(api.lastError, '');
  api.stopWorkspaceStream();
  assert.equal(streams[3].stopped, 1);
}

assert.match(names, /\bSESSION_SEARCH_ENDPOINT,/);
assert.match(names, /\bsessionSearchUnavailable,/);
for (const label of ['mobile_message_search_title', ...Array.from(panel.matchAll(/app\.string\.(\w+)/g), m => m[1])]) {
  assert.ok(resources.some(resource => resource.name === label && resource.value.trim()), '缺少界面资源 ' + label);
}
verifyPrivacy(http, connection);
await verify(panel, hub);
await verifyLocal(panel);
await verifyRegistry(hub);

if (process.argv.includes('--self-test')) {
  for (const [source, service] of [
    [panel.replace('generation !== this.generation', 'false'), hub],
    [panel.replace('this.host !== this.hub.terminalHostRevision()', 'false'), hub],
    [panel.replace('entry.id === hit.id', 'true'), hub],
    [panel.replace('clearTimeout(this.timer)', 'void 0'), hub],
    [panel, hub.replace('this.activity === owner && this.selectedSessionId === selected', 'this.selectedSessionId === selected')],
    [panel, hub.replace("const body: Record<string, string> = { 'query': text }", "const body = { 'text': text }")]
  ]) {
    assert.ok(source !== panel || service !== hub);
    await assert.rejects(verify(source, service), assert.AssertionError);
  }
  for (const [client, transport] of [
    [http.replace('uri|query', 'uri'), connection],
    [http.replace('/\\/search(?:[?#]|$)/i.test(url)', 'false'), connection],
    [http, connection.replace('if (!outcome.responded) {', 'console.info(outcome.body); if (!outcome.responded) {')]
  ]) {
    assert.ok(client !== http || transport !== connection);
    assert.throws(() => verifyPrivacy(client, transport), assert.AssertionError);
  }
  for (const source of [
    panel.replace('|| item.internal', ''), panel.replace('|| item.relayKind', ''),
    panel.replace('item.userText ?? item.body', 'item.body'),
    panel.replace("local ? this.query : ''", 'this.query'),
    panel.replace('this.localOnly = this.currentConversation', 'this.localOnly = false'),
    panel.replace('this.onLocate(', 'this.onLocate(0 && '),
    panel.replace('if (!assistant) { return part; }', 'if (false) { return part; }')
  ]) {
    assert.notEqual(source, panel);
    await assert.rejects(verifyLocal(source), assert.AssertionError);
  }
  await assert.rejects(verifyLocal(panel, aliases.replace('session search failed: SessionQueryError:', 'other:')),
    assert.AssertionError);
  for (const source of [
    hub.replace('this.workspaceRows = [];', ''), hub.replace('this.archivedIds = [];', ''),
    hub.replace("this.workspaceId = '';", ''), hub.replace("this.workspacePath = '';", ''),
    hub.replace("if (host !== this.hostRevision || selection !== this.workspaceSelectionEpoch) { return ''; }",
      "if (false) { return ''; }"),
    hub.replace('if (current()) { this.handleWorkspaceFrame(value); }', 'this.handleWorkspaceFrame(value);'),
    hub.replace('this.workspaceEpoch === epoch', 'true')
  ]) {
    assert.notEqual(source, hub);
    await assert.rejects(verifyRegistry(source), assert.AssertionError);
  }
  console.log('PASS 消息搜索自测检出 24 项回归');
}
console.log('PASS 消息搜索协议、查询防抖、响应乱序、上下文隔离、降级及日志脱敏');
