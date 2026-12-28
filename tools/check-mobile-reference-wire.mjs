#!/usr/bin/env node
/**
 * 门禁：手机端 `@` 引用按需查询（mobileReferences）与 Wire 投影。
 *
 * 覆盖：
 *   ① 真实加载 dshcompat Aliases/CompatIndex/Endpoints 与 Wire 投影函数，
 *      核对 fileReferences/list / sessionReferenceResolver/candidates 的 NAMED 参数
 *      `agentId + query`、文件 mention 引号与目录语法、越界/畸形过滤、结果上限；
 *   ② 手机 hub.mobileReferences 并行取文件与会话、递增票号 + 主机/活动/会话隔离防过期，
 *      不写全局快照不 notify，不记录 query，服务端失败/抛错安全降级；
 *   ③ 手机进入会话 refreshSessionScoped 不再发空查询，旧非手机 refreshReferences 保持兼容。
 * Usage: node tools/check-mobile-reference-wire.mjs [--self-test]
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const read = path => readFileSync(ROOT + '/' + path, 'utf8').replace(/\r/g, '');
const hubSource = read('appstate/src/main/ets/store/SessionHub.ets');
const wireSource = read('appstate/src/main/ets/model/Wire.ets');
const aliasesSource = read('dshcompat/src/main/ets/Aliases.ets');
const endpointsSource = read('dshcompat/src/main/ets/Endpoints.ets');
const jsonSource = read('connection/src/main/ets/protocol/JsonValue.ets');

function takeFunction(source, name) {
  const match = source.match(new RegExp('(?:^|\\n)(?:export )?function ' + name + '\\([\\s\\S]*?\\n\\}'));
  assert.ok(match, 'missing function ' + name);
  return match[0];
}
function takeConst(source, name) {
  const match = source.match(new RegExp('^const ' + name + '.*$', 'm'));
  assert.ok(match, 'missing const ' + name);
  return match[0];
}
function takeMethod(source, name) {
  const match = source.match(new RegExp('^  (?:private )?(?:async )?' + name + '\\([\\s\\S]*?^  \\}', 'm'));
  assert.ok(match, 'missing method ' + name);
  return match[0];
}
function stripImports(source) {
  return source.replace(/^import [\s\S]*?;\r?\n/gm, '');
}

function compile(hub, wire) {
  const compatTypes = read('dshcompat/src/main/ets/CompatTypes.ets')
    .replace(/export enum ArgsShape \{[\s\S]*?\n\}/,
      "const ArgsShape = { NONE: 'none', REQUEST: 'request', UNDERSCORE_REQUEST: '_request', NAMED: 'named' }")
    .replace(/export enum \w+ \{[\s\S]*?\n\}/g, 'var __unused_enum = {};');
  const endpoints = read('dshcompat/src/main/ets/Endpoints.ets');
  const compatIndex = read('dshcompat/src/main/ets/CompatIndex.ets')
    .replace(/export enum \w+ \{[\s\S]*?\n\}/g, 'var __unused_enum = {};');
  const compatCode = [compatTypes, endpoints, compatIndex, aliasesSource].map(stripImports).join('\n')
    .replace(/^export /gm, '').replace(/\bexport /g, '');
  const jsonCode = ['isRecord', 'getField', 'getString', 'getArray']
    .map(n => takeFunction(jsonSource, n)).join('\n').replace(/^export /gm, '');
  const wireNames = ['referenceQueryBody', 'referenceCandidateList', 'safeFileReferencePath',
    'formatFileReferenceMention', 'sanitizeReferenceText', 'safeSessionReferenceMention',
    'fileReferencesPayload', 'fileReferencesEndpoint', 'sessionReferencesPayload', 'sessionReferencesEndpoint',
    'projectFileReferences', 'projectSessionReferences', 'safeSessionCreatedAt'];
  const wireCode = [
    ...['REFERENCE_CONTROL_PATTERN', 'MAX_FILE_REFERENCE_CANDIDATES', 'MAX_SESSION_REFERENCE_CANDIDATES',
      'MAX_SESSION_CREATED_AT']
      .map(n => takeConst(wire, n)),
    ...wireNames.map(n => takeFunction(wire, n)),
    takeFunction(wire, 'readString')
  ].join('\n').replace(/^export /gm, '');
  const hubCode = ['mobileReferences', 'mobileReferenceCall', 'refreshSessionScoped', 'refreshReferences']
    .map(n => takeMethod(hub, n)).join('\n');
  const code = [compatCode, jsonCode, wireCode, 'class Hub {', hubCode, '}',
    '({ argsFor, FILE_REFERENCES_LIST_ENDPOINT, SESSION_REFERENCE_CANDIDATES_ENDPOINT, DSH_ENDPOINTS, ArgsShape,',
    '  fileReferencesPayload, fileReferencesEndpoint, sessionReferencesPayload, sessionReferencesEndpoint,',
    '  projectFileReferences, projectSessionReferences, Hub })'].join('\n');
  return runInNewContext(stripTypeScriptTypes(code), {});
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function createFixture(api) {
  const calls = [];
  const logs = [];
  const state = { notifyCount: 0, commands: 0, workspaces: 0 };
  const queues = new Map();
  const hub = new api.Hub();
  Object.assign(hub, {
    selectedSessionId: 'A', hostRevision: 3, activity: { id: 'act-A' }, mobileHostId: 'host-1',
    mobileAttachmentScoped: true, unaryReady: true, mobileReferenceTicket: 0,
    references: [], referencesFor: '',
    record(message) { logs.push(String(message)); },
    notify() { state.notifyCount++; },
    refreshCommands() { state.commands++; },
    openWorkspace() { state.workspaces++; },
    conn: {
      call(endpoint, args) {
        calls.push({ endpoint, args: JSON.parse(JSON.stringify(args)) });
        const queue = queues.get(endpoint);
        if (queue !== undefined && queue.length > 0) {
          return queue.shift()(args);
        }
        return Promise.resolve({ ok: true, value: [] });
      }
    }
  });
  return {
    hub, calls, logs, state,
    defer(endpoint) {
      const d = deferred();
      const list = queues.get(endpoint) ?? [];
      list.push(() => d.promise);
      queues.set(endpoint, list);
      return d;
    },
    reply(endpoint, handler) {
      const list = queues.get(endpoint) ?? [];
      list.push(handler);
      queues.set(endpoint, list);
    }
  };
}

const ok = value => ({ ok: true, value });
const fail = code => ({ ok: false, error: { code, message: 'SECRET_MESSAGE' } });
const plain = value => JSON.parse(JSON.stringify(value));
const FILE_EP = 'fileReferences/list';
const SESSION_EP = 'sessionReferenceResolver/candidates';
const mention = (label, id) => `@[${label}](dsh-session:${Buffer.from(JSON.stringify(id)).toString('base64url')})`;

async function verify(hub = hubSource, wire = wireSource) {
  assert.match(aliasesSource, /export const FILE_REFERENCES_LIST_ENDPOINT: string = 'fileReferences\/list';/);
  assert.match(aliasesSource, /export const SESSION_REFERENCE_CANDIDATES_ENDPOINT: string = 'sessionReferenceResolver\/candidates';/);
  for (const [id, ns, method] of [
    ['@deepseek-ai/dsh-file-reference#fileReferences/list', 'fileReferences', 'list'],
    ['@deepseek-ai/dsh-session-reference#sessionReferenceResolver/candidates', 'sessionReferenceResolver', 'candidates']
  ]) {
    const at = endpointsSource.indexOf("id: '" + id + "'");
    assert.ok(at > 0, 'endpoint descriptor missing ' + id);
    const block = endpointsSource.slice(at, at + 400);
    assert.match(block, new RegExp("ns: '" + ns + "'"));
    assert.match(block, new RegExp("method: '" + method + "'"));
    assert.match(block, /shape: ArgsShape\.NAMED/);
    assert.match(block, /params: \['agentId', 'query'\]/);
  }
  assert.ok(hub.includes('  async mobileReferences(query: string): Promise<ReferenceCandidate[]> {'));
  assert.equal(/private\s+(?:async\s+)?mobileReferences\(/.test(hub), false);
  assert.match(hub, /if \(this\.mobileAttachmentScoped !== true\) \{\n      this\.refreshReferences\(''\);\n    \}/);

  const api = compile(hub, wire);

  // 1) 真实 argsFor + Wire 载荷：NAMED 具名参数直接平铺，非法 query 不发包。
  assert.equal(api.fileReferencesEndpoint(), FILE_EP);
  assert.equal(api.sessionReferencesEndpoint(), SESSION_EP);
  assert.deepEqual(JSON.parse(JSON.stringify(api.fileReferencesPayload('S1', 'docs/read'))),
    { agentId: 'S1', query: 'docs/read' });
  assert.deepEqual(JSON.parse(JSON.stringify(api.sessionReferencesPayload('S1', '规划'))),
    { agentId: 'S1', query: '规划' });
  assert.equal(api.fileReferencesPayload('', 'x'), undefined);
  assert.equal(api.sessionReferencesPayload('S1', 'bad\nquery'), undefined);
  assert.equal(api.fileReferencesPayload('S1', 'x'.repeat(1025)), undefined);

  // 2) 文件投影：上游 formatFileMention 语法 + 越界/畸形过滤 + 有界输出。
  const files = api.projectFileReferences([
    { path: 'src/main.ts', kind: 'file' },
    { path: 'my dir/read me.md', kind: 'file' },
    { path: 'my dir', kind: 'directory' },
    { path: 'src', kind: 'directory' },
    { path: '/etc/passwd', kind: 'file' },
    { path: 'C:\\secret.txt', kind: 'file' },
    { path: '../other/x', kind: 'file' },
    { path: 'a/../b', kind: 'file' },
    { path: '~/secret', kind: 'file' },
    { path: 'bad"name', kind: 'file' },
    { path: 'bad\nname', kind: 'file' },
    { path: 'weird', kind: 'symlink' },
    { path: '', kind: 'file' }
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(files)), [
    { kind: 'file', label: 'src/main.ts', insert: '@src/main.ts', detail: '工作区文件' },
    { kind: 'file', label: 'my dir/read me.md', insert: '@"my dir/read me.md"', detail: '工作区文件' },
    { kind: 'directory', label: 'my dir', insert: '@"my dir/', detail: '工作区文件' },
    { kind: 'directory', label: 'src', insert: '@src/', detail: '工作区文件' }
  ]);
  assert.equal(api.projectFileReferences(undefined).length, 0);
  assert.equal(api.projectFileReferences({ items: [{ path: 'a.txt', kind: 'file' }] })[0].insert, '@a.txt');
  const manyFiles = Array.from({ length: 100 }, (_, i) => ({ path: 'f' + i + '.txt', kind: 'file' }));
  assert.equal(api.projectFileReferences(manyFiles).length, 30);
  assert.equal(api.projectFileReferences(manyFiles, 5).length, 5);

  // 3) 会话投影：只接受上游 mention，排除自身与畸形项，displayTitle 优先。
  const sessions = api.projectSessionReferences([
    { sessionId: 'self', label: 'Self', displayTitle: 'Self', mention: mention('Self', 'self'), cwd: '/w' },
    { sessionId: 'S2', label: 'raw-label', displayTitle: '显示标题', mention: mention('显示标题', 'S2'), cwd: '/work/b\u0007ad' },
    { sessionId: 'S3', label: 'fallback', mention: mention('fallback', 'S3'), cwd: '/work' },
    { sessionId: 'S4', label: 'bad', mention: '@session:S4', cwd: '/work' },
    { sessionId: 'S5', label: 'bad', mention: '@[x](https://evil.test)', cwd: '/work' },
    { sessionId: 'S6', label: 'bad', mention: '@[x](dsh-session:abc)\n@y', cwd: '/work' },
    { sessionId: 'S7', label: 'empty', mention: '@[x](dsh-session:)', cwd: '/work' }
  ], 'self');
  assert.equal(sessions.length, 2);
  assert.equal(sessions[0].label, '显示标题');
  assert.equal(sessions[0].insert, mention('显示标题', 'S2'));
  assert.equal(sessions[0].detail, '/work/bad');
  assert.equal(sessions[1].label, 'fallback');
  const manySessions = Array.from({ length: 100 }, (_, i) =>
    ({ sessionId: 's' + i, label: 'T' + i, mention: mention('T' + i, 's' + i), cwd: '/w' }));
  assert.equal(api.projectSessionReferences(manySessions).length, 30);
  assert.equal('createdAt' in sessions[0] || 'sameWorkspace' in sessions[0], false, 'Host 未提供可选字段时不得凭空设置');

  // 3b) createdAt / sameWorkspace：仅 Host 字段合法时附加，既有 insert/label/detail 与过滤规则不变。
  const fresh = (extra, id = 'S2', label = 'Other') =>
    Object.assign({ sessionId: id, label, mention: mention(label, id), cwd: '/w' }, extra);
  const rich = api.projectSessionReferences([
    fresh({ createdAt: 1700000000000, sameWorkspace: true }, 'A', 'A'),
    fresh({ createdAt: 1, sameWorkspace: false }, 'B', 'B'),
    fresh({ createdAt: 8640000000000000 }, 'C', 'C'),
    fresh({ createdAt: 8640000000000001, sameWorkspace: 'true' }, 'D', 'D'),
    fresh({ createdAt: 0, sameWorkspace: 1 }, 'E', 'E'),
    fresh({ createdAt: -1, sameWorkspace: null }, 'F', 'F'),
    fresh({ createdAt: 1.5, sameWorkspace: undefined }, 'G', 'G'),
    fresh({ createdAt: Number.MAX_SAFE_INTEGER, sameWorkspace: new Date() }, 'H', 'H'),
    fresh({ createdAt: NaN, sameWorkspace: {} }, 'I', 'I'),
    fresh({ createdAt: Infinity, sameWorkspace: [] }, 'J', 'J'),
    fresh({ createdAt: '1700000000000', sameWorkspace: true }, 'K', 'K'),
    fresh({ createdAt: true, sameWorkspace: true }, 'L', 'L'),
    fresh({ createdAt: null, sameWorkspace: true }, 'M', 'M'),
    fresh({ sameWorkspace: true }, 'N', 'N'),
    fresh({ createdAt: 1700000000000 }, 'O', 'O')
  ]);
  assert.deepEqual(plain(rich.map(x => [x.label, x.insert, x.detail])),
    'ABCDEFGHIJKLMNO'.split('').map(c => [c, mention(c, c), '/w']));
  assert.deepEqual(plain(rich[0]).createdAt, 1700000000000);
  assert.equal(rich[0].sameWorkspace, true);
  assert.equal(rich[1].createdAt, 1);
  assert.equal(rich[1].sameWorkspace, false);
  assert.equal(rich[2].createdAt, 8640000000000000, 'Date 可表示的最大毫秒仍合法');
  assert.equal('sameWorkspace' in rich[2], false);
  for (let i = 3; i <= 11; i++) {
    assert.equal('createdAt' in rich[i], false, '非法 createdAt 不得设置：' + rich[i].label);
  }
  for (const i of [3, 4, 5, 6, 7, 8, 9]) {
    assert.equal('sameWorkspace' in rich[i], false, '非法 sameWorkspace 不得设置：' + rich[i].label);
  }
  assert.equal(rich[10].sameWorkspace, true);
  assert.equal(rich[11].sameWorkspace, true);
  assert.equal('createdAt' in rich[12], false);
  assert.equal(rich[12].sameWorkspace, true);
  assert.equal('createdAt' in rich[13], false, '缺失 createdAt 不得默认 0');
  assert.equal(rich[13].sameWorkspace, true);
  assert.equal(rich[14].createdAt, 1700000000000);
  assert.equal('sameWorkspace' in rich[14], false, '缺失 sameWorkspace 不得默认 false');
  const projectedFiles = files.find(x => x.label === 'src/main.ts');
  assert.equal('createdAt' in projectedFiles || 'sameWorkspace' in projectedFiles, false);
  const rejected = api.projectSessionReferences([
    fresh({ createdAt: 1700000000000, sameWorkspace: true }, 'self', 'Self'),
    fresh({ createdAt: 1700000000000, sameWorkspace: true }, 'X', 'bad')
  ].map(x => x.sessionId === 'X' ? Object.assign({}, x, { mention: '@session:X' }) : x), 'self');
  assert.equal(rejected.length, 0);
  assert.equal(api.projectSessionReferences(manySessions.map(x => Object.assign({}, x, {
    createdAt: 1700000000000, sameWorkspace: true
  }))).length, 30, '附加字段不改变上限');

  // 4) 手机按需并行、直接返回、不更新全局快照、不 notify、不记录 query。
  {
    const f = createFixture(api);
    const secret = 'QUERY_SECRET_77';
    const fileGate = f.defer(FILE_EP);
    const sessionGate = f.defer(SESSION_EP);
    const pending = f.hub.mobileReferences(secret);
    assert.equal(f.calls.length, 2, '文件和会话必须同时发起');
    assert.ok(f.calls.some(c => c.endpoint === FILE_EP && c.args.agentId === 'A' && c.args.query === secret));
    assert.ok(f.calls.some(c => c.endpoint === SESSION_EP && c.args.agentId === 'A' && c.args.query === secret));
    fileGate.resolve(ok([{ path: 'a b.txt', kind: 'file' }]));
    sessionGate.resolve(ok([{ sessionId: 'S2', label: 'Other', mention: mention('Other', 'S2'), cwd: '/w' }]));
    const got = await pending;
    assert.deepEqual(plain(got.map(x => x.kind)), ['file', 'session']);
    assert.equal(got[0].insert, '@"a b.txt"');
    assert.equal(got[1].insert, mention('Other', 'S2'));
    assert.deepEqual(plain(f.hub.references), []);
    assert.equal(f.hub.referencesFor, '');
    assert.equal(f.state.notifyCount, 0, 'mobileReferences 不得刷新快照');
    assert.equal(f.logs.some(line => line.includes(secret)), false, '日志不得记录 query');
  }

  // 5) 递增票号 + 乱序回包：先完成新查询，旧查询迟到回包必须被丢弃。
  {
    const f = createFixture(api);
    const gates = new Map([[FILE_EP, []], [SESSION_EP, []]]);
    f.hub.conn.call = (endpoint, args) => {
      f.calls.push({ endpoint, args: JSON.parse(JSON.stringify(args)) });
      const d = deferred();
      gates.get(endpoint).push({ args, d });
      return d.promise;
    };
    const older = f.hub.mobileReferences('old');
    const newer = f.hub.mobileReferences('new');
    assert.equal(gates.get(FILE_EP).length, 2);
    for (const endpoint of [FILE_EP, SESSION_EP]) {
      const item = gates.get(endpoint)[1];
      item.d.resolve(ok(endpoint === FILE_EP ? [{ path: 'new.txt', kind: 'file' }]
        : [{ sessionId: 'N', label: 'New', mention: mention('New', 'N'), cwd: '/w' }]));
    }
    const newest = await newer;
    assert.deepEqual(plain(newest.map(x => x.label)), ['new.txt', 'New']);
    for (const endpoint of [FILE_EP, SESSION_EP]) {
      const item = gates.get(endpoint)[0];
      item.d.resolve(ok(endpoint === FILE_EP ? [{ path: 'old.txt', kind: 'file' }]
        : [{ sessionId: 'O', label: 'Old', mention: mention('Old', 'O'), cwd: '/w' }]));
    }
    assert.deepEqual(plain(await older), []);
  }

  // 6) hostRevision / activity / 会话 / 手机主机 / 连接态变化都让在途回包作废。
  for (const mutate of [
    h => { h.hostRevision++; },
    h => { h.activity = { id: 'act-next' }; },
    h => { h.mobileHostId = 'host-2'; },
    h => { h.selectedSessionId = 'B'; },
    h => { h.unaryReady = false; }
  ]) {
    const f = createFixture(api);
    const fileGate = f.defer(FILE_EP);
    const sessionGate = f.defer(SESSION_EP);
    const pending = f.hub.mobileReferences('q');
    mutate(f.hub);
    fileGate.resolve(ok([{ path: 'a.txt', kind: 'file' }]));
    sessionGate.resolve(ok([{ sessionId: 'S2', label: 'Other', mention: mention('Other', 'S2'), cwd: '/w' }]));
    assert.deepEqual(plain(await pending), [], '作用域变化后迟到回包必须丢弃');
  }
  {
    const f = createFixture(api);
    f.reply(FILE_EP, args => Promise.resolve(ok([{ path: args.agentId + '.txt', kind: 'file' }])));
    f.reply(SESSION_EP, args => Promise.resolve(ok([
      { sessionId: 'other', label: 'O', mention: mention('O', 'other'), cwd: '/w' },
      { sessionId: args.agentId, label: 'Self', mention: mention('Self', args.agentId), cwd: '/w' }
    ])));
    assert.deepEqual(plain((await f.hub.mobileReferences('x')).map(x => x.label)), ['A.txt', 'O']);
    f.hub.selectedSessionId = 'B';
    f.reply(FILE_EP, args => Promise.resolve(ok([{ path: args.agentId + '.txt', kind: 'file' }])));
    f.reply(SESSION_EP, args => Promise.resolve(ok([
      { sessionId: 'other', label: 'O', mention: mention('O', 'other'), cwd: '/w' },
      { sessionId: args.agentId, label: 'Self', mention: mention('Self', args.agentId), cwd: '/w' }
    ])));
    assert.deepEqual(plain((await f.hub.mobileReferences('y')).map(x => x.label)), ['B.txt', 'O']);
    assert.deepEqual(f.calls.map(c => c.args.agentId), ['A', 'A', 'B', 'B']);
    assert.deepEqual(plain(f.hub.references), []);
    assert.equal(f.state.notifyCount, 0);
  }

  // 7) 服务端错误安全降级：单边失败保留另一边；双边失败/抛错返回空；日志不含 query/原始错误。
  {
    const f = createFixture(api);
    const secret = 'ERR_QUERY_SECRET';
    f.reply(FILE_EP, () => Promise.resolve(fail('gateway/internal')));
    f.reply(SESSION_EP, () => Promise.resolve(ok([
      { sessionId: 'S2', label: 'Other', mention: mention('Other', 'S2'), cwd: '/w' }
    ])));
    const got = await f.hub.mobileReferences(secret);
    assert.deepEqual(plain(got.map(x => x.kind)), ['session']);
    assert.equal(f.logs.join('\n').includes(secret), false);
    assert.equal(f.logs.join('\n').includes('SECRET_MESSAGE'), false);
    assert.ok(f.logs.some(line => line === 'refs(file) fail gateway/internal'));

    f.reply(FILE_EP, () => Promise.resolve(fail('bad code SECRET')));
    f.reply(SESSION_EP, () => Promise.resolve(fail('gateway/internal')));
    assert.deepEqual(plain(await f.hub.mobileReferences(secret)), []);
    assert.ok(f.logs.includes('refs(file) fail unknown'), '非法错误码必须脱敏为 unknown');

    f.reply(FILE_EP, () => Promise.reject(new Error('boom ' + secret)));
    f.reply(SESSION_EP, () => Promise.resolve(ok([])));
    assert.deepEqual(plain(await f.hub.mobileReferences(secret)), []);
    assert.ok(f.logs.includes('refs(file) fail exception'));
    assert.equal(f.logs.join('\n').includes(secret), false);
  }

  // 8) 手机进入会话不发空查询；旧非手机 refreshReferences 保持兼容并更新快照。
  {
    const f = createFixture(api);
    f.hub.mobileAttachmentScoped = true;
    f.hub.refreshSessionScoped();
    await nextTurn();
    assert.equal(f.calls.length, 0, '手机端进入会话不得发空引用查询');
    assert.deepEqual([f.state.commands, f.state.workspaces], [1, 1]);

    f.hub.mobileAttachmentScoped = false;
    f.reply(FILE_EP, () => Promise.resolve(ok([{ path: 'legacy.txt', kind: 'file' }])));
    f.reply(SESSION_EP, () => Promise.resolve(ok([
      { sessionId: 'S2', label: 'Legacy', mention: mention('Legacy', 'S2'), cwd: '/w' }
    ])));
    f.hub.refreshSessionScoped();
    await nextTurn();
    await nextTurn();
    assert.equal(f.calls.length, 2);
    assert.ok(f.calls.every(c => c.args.query === '' && c.args.agentId === 'A'));
    assert.deepEqual(plain(f.hub.references.map(x => x.label)), ['legacy.txt', 'Legacy']);
    assert.equal(f.hub.referencesFor, '');
    assert.equal(f.state.notifyCount, 1);
  }
}

await verify();

if (process.argv.includes('--self-test')) {
  const HUB_MUTANTS = [
    ['票号防过期失效', 'ticket !== this.mobileReferenceTicket || host !== this.hostRevision || owner !== this.activity',
      'host !== this.hostRevision || owner !== this.activity', 'mobileReferences'],
    ['hostRevision 防过期失效', 'host !== this.hostRevision || owner !== this.activity',
      'owner !== this.activity', 'mobileReferences'],
    ['activity 防过期失效', 'owner !== this.activity\n      || hostId !== this.mobileHostId',
      'hostId !== this.mobileHostId', 'mobileReferences'],
    ['会话隔离防过期失效', '|| agentId !== this.selectedSessionId) {', ') {', 'mobileReferences'],
    ['手机主机隔离防过期失效', '|| hostId !== this.mobileHostId ||', '||', 'mobileReferences'],
    ['连接态防过期失效', '|| hostId !== this.mobileHostId || !this.unaryReady || agentId !== this.selectedSessionId) {',
      '|| hostId !== this.mobileHostId || agentId !== this.selectedSessionId) {', 'mobileReferences'],
    ['手机进入会话仍空查', "if (this.mobileAttachmentScoped !== true) {\n      this.refreshReferences('');\n    }",
      "if (true) {\n      this.refreshReferences('');\n    }", 'refreshSessionScoped'],
    ['mobileReferences 写入全局快照', '    return merged;',
      '    this.references = merged;\n    return merged;', 'mobileReferences'],
    ['失败日志泄露原始错误码', "const code: string = /^[A-Za-z0-9_./-]{1,64}$/.test(raw) ? raw : 'unknown';",
      "const code: string = 'unknown ' + raw;", 'mobileReferenceCall'],
    ['调用异常向上抛出', "} catch (err) {\n      this.record(`refs(${scope}) fail exception`);\n      return undefined;\n    }",
      "} catch (err) {\n      this.record(`refs(${scope}) fail exception`);\n      throw err;\n    }", 'mobileReferenceCall']
  ];
  for (const [name, from, to, scope] of HUB_MUTANTS) {
    let mutated;
    if (scope !== undefined) {
      const body = takeMethod(hubSource, scope);
      assert.ok(body.includes(from), '自测变异锚点缺失：' + name);
      const mutatedBody = body.replace(from, to);
      assert.notEqual(mutatedBody, body, '自测变异未生效：' + name);
      mutated = hubSource.replace(body, mutatedBody);
    } else {
      mutated = hubSource.replace(from, to);
    }
    assert.notEqual(mutated, hubSource, '自测变异未生效：' + name);
    await assert.rejects(() => verify(mutated, wireSource), '自测变异应被检查发现：' + name);
  }
  const WIRE_MUTANTS = [
    ['空白路径未加引号', 'const quoted: boolean = /\\s/.test(mentionPath);', 'const quoted: boolean = false;'],
    ['目录 mention 缺尾部斜杠', "const mentionPath: string = isDirectory ? path + '/' : path;",
      'const mentionPath: string = path;'],
    ['越界 .. 路径未过滤', 'if (/(^|[\\\\/])\\.\\.([\\\\/]|$)/.test(path) || /(^|[\\\\/])\\.([\\\\/]|$)/.test(path)) {',
      'if (false) {'],
    ['绝对路径未过滤', "if (path.startsWith('/') || path.startsWith('\\\\') || path.endsWith('/') || path.endsWith('\\\\')) {",
      'if (false) {'],
    ['非法 kind 未过滤', "if ((kind !== 'file' && kind !== 'directory') || !safeFileReferencePath(path)) {",
      'if (!safeFileReferencePath(path)) {'],
    ['当前会话自身未排除', 'if (sessionId.length > 0 && selfSessionId.length > 0 && sessionId === selfSessionId) {',
      'if (false) {'],
    ['畸形 mention 未过滤', 'if (!safeSessionReferenceMention(mention)) {', 'if (false) {'],
    ['文件候选数量无上限', 'for (let i = 0; i < list.length && out.length < limit; i++) {',
      'for (let i = 0; i < list.length; i++) {'],
    ['query 控制字符未拦截', 'if (agentId.length === 0 || query.length > 1024 || REFERENCE_CONTROL_PATTERN.test(query)) {',
      'if (agentId.length === 0) {'],
    ['createdAt 非正数未过滤', '!Number.isSafeInteger(value) || value <= 0 ||',
      '!Number.isSafeInteger(value) ||'],
    ['createdAt 超 Date 范围未过滤',
      'value > MAX_SESSION_CREATED_AT) {\n    return undefined;\n  }\n  const date: Date = new Date(value);\n  return date.getTime() === value ? value : undefined;',
      'false) {\n    return undefined;\n  }\n  return value;'],
    ['sameWorkspace 非布尔未过滤', "if (typeof sameWorkspace === 'boolean') {", 'if (typeof sameWorkspace !== \'undefined\') {'],
    ['可选字段缺失时默认填充', 'if (createdAt !== undefined) {', 'if (true) {']
  ];
  for (const [name, from, to] of WIRE_MUTANTS) {
    assert.ok(wireSource.includes(from), '自测变异锚点缺失：' + name);
    const mutated = wireSource.replace(from, to);
    assert.notEqual(mutated, wireSource, '自测变异未生效：' + name);
    await assert.rejects(() => verify(hubSource, mutated), '自测变异应被检查发现：' + name);
  }
}

console.log(`PASS 手机引用按需查询：真实 endpoint/投影、并行与票号防过期、会话隔离与安全降级${process.argv.includes('--self-test') ? '（含自测变异）' : ''}`);