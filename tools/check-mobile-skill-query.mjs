#!/usr/bin/env node
/**
 * 门禁：手机消息页 `/` 技能目录按需查询（mobileSkills）与 .52 协议投影。
 * 覆盖：
 *   ① 上游 .52 `skills/list` 契约：会话范围请求 `{sessionId}`、宿主按 isUserInvocable 过滤、
 *      回复 `{skills:[{name,description,whenToUse?,modelInvocable}]}`，以及现有 skillsFromReply 兼容；
 *   ② VM 中运行真实 dshcompat argsFor 与 SessionHub 方法：只读当前选中会话、不写设置页快照、
 *      不 notify；只认 .52 `{skills}`，显式禁用项不给建议，保留仅用户可调用的 modelInvocable:false；
 *   ③ 同主机同会话短缓存与并发合并；主机世代、手机主机、活动、会话、连接态变化时迟到回包作废且不污染缓存；
 *   ④ RPC 失败、非法错误码脱敏、异常、未知形状均安全返回空且不缓存、不误报旧缓存。
 * 用法：node tools/check-mobile-skill-query.mjs [--self-test]
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const read = path => readFileSync(ROOT + '/' + path, 'utf8').replace(/\r/g, '');
const UPSTREAM = 'dist/core/work/dsh-core-0.3.0-rc.5+dshm.52/node_modules/@deepseek-ai/';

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
  return source.replace(/^import [\s\S]*?;\n/gm, '');
}

function compile(hub) {
  const types = read('dshcompat/src/main/ets/CompatTypes.ets')
    .replace(/export enum ArgsShape \{[\s\S]*?\n\}/,
      "const ArgsShape = { NONE: 'none', REQUEST: 'request', UNDERSCORE_REQUEST: '_request', NAMED: 'named' }")
    .replace(/export enum \w+ \{[\s\S]*?\n\}/g, 'var __unused_enum = {};');
  const endpoints = read('dshcompat/src/main/ets/Endpoints.ets');
  const compatIndex = read('dshcompat/src/main/ets/CompatIndex.ets')
    .replace(/export enum \w+ \{[\s\S]*?\n\}/g, 'var __unused_enum = {};');
  const aliases = read('dshcompat/src/main/ets/Aliases.ets');
  const compatCode = [types, endpoints, compatIndex, aliases].map(stripImports).join('\n')
    .replace(/^export /gm, '').replace(/\bexport /g, '');
  const jsonSource = read('connection/src/main/ets/protocol/JsonValue.ets');
  const jsonCode = ['isRecord', 'getField', 'getString', 'getBoolean', 'getArray']
    .map(name => takeFunction(jsonSource, name)).join('\n').replace(/^export /gm, '');
  const hubTop = [
    takeConst(hub, 'MOBILE_SKILL_CACHE_MS'),
    takeFunction(hub, 'mobileSkillsFromReply'),
    takeFunction(hub, 'skillsFromReply')
  ].join('\n');
  const hubMethods = [
    takeMethod(hub, 'mobileSkills'),
    takeMethod(hub, 'loadMobileSkills')
  ].join('\n');
  const code = [compatCode, jsonCode, hubTop, 'class Hub {',
    "  mobileSkillCacheKey = '';",
    '  mobileSkillCacheRows = [];',
    '  mobileSkillCacheAt = 0;',
    '  mobileSkillPending = new Map();',
    hubMethods,
    '}',
    '({ argsFor, SKILLS_LIST_ENDPOINT, MOBILE_SKILL_CACHE_MS, mobileSkillsFromReply, skillsFromReply, Hub })'
  ].join('\n');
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
  const state = { notifyCount: 0 };
  const queues = new Map();
  const hub = new api.Hub();
  Object.assign(hub, {
    selectedSessionId: 'S1', hostRevision: 2, activity: { id: 'act-1' }, mobileHostId: 'host-1',
    unaryReady: true, skillRows: [], skillNote: '',
    record(message) { logs.push(String(message)); },
    notify() { state.notifyCount++; },
    conn: {
      call(endpoint, args) {
        calls.push({ endpoint, args: JSON.parse(JSON.stringify(args)) });
        const queue = queues.get(endpoint);
        if (queue !== undefined && queue.length > 0) {
          return queue.shift()(args);
        }
        return Promise.resolve({ ok: true, value: { skills: [] } });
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
const fail = (code, message = 'SECRET_MESSAGE') => ({ ok: false, error: { code, message } });
const plain = value => JSON.parse(JSON.stringify(value));
const SKILLS_EP = 'skills/list';
const V52_SKILLS = [
  { name: 'pdf', path: '/skills/pdf/SKILL.md', description: '处理 PDF', whenToUse: '阅读或编辑 PDF 时', modelInvocable: true },
  { name: 'only-user', description: '仅用户可调用', modelInvocable: false }
];

function verifyProtocol(api) {
  const types = read(UPSTREAM + 'dsh-api-session-controller/src/types.ts');
  const catalog = read(UPSTREAM + 'dsh-api-session-controller/src/skill-catalog.ts');
  const uiSkill = read(UPSTREAM + 'dsh-client-ui-skill/src/client/index.ts');
  const endpoints = read('dshcompat/src/main/ets/Endpoints.ets');
  const aliases = read('dshcompat/src/main/ets/Aliases.ets');
  assert.match(types, /export interface SkillListRequest \{\n  readonly sessionId: SessionId\n\}/);
  assert.match(types, /export interface SkillEntry \{[\s\S]*?readonly path\?: string[\s\S]*?readonly name: string[\s\S]*?readonly description: string[\s\S]*?readonly whenToUse\?: string[\s\S]*?readonly modelInvocable: boolean[\s\S]*?\n\}/);
  assert.match(types, /export interface SkillListValue \{\n  readonly skills: readonly SkillEntry\[\]\n\}/);
  assert.match(catalog, /const \{ sessionId \} = request/);
  assert.match(catalog, /\.filter\(isUserInvocable\)/);
  assert.match(catalog, /return \{\n        skills: skills\.map\(skill => \(\{[\s\S]*?name: skill\.name[\s\S]*?description: skill\.description[\s\S]*?whenToUse: skill\.whenToUse[\s\S]*?modelInvocable: skill\.invocation\.modelInvocable/);
  assert.ok(uiSkill.includes('skills.list({ sessionId }'), '上游客户端按 sessionId 查询技能目录');
  assert.ok(uiSkill.includes('disable-model-invocation'), '仅用户可调用的技能仍应进入 / 建议');
  assert.match(aliases, /export const SKILLS_LIST_ENDPOINT: string = 'skills\/list';/);
  const at = endpoints.indexOf("id: '@deepseek-ai/dsh-api-session-controller#skills/list'");
  assert.ok(at > 0, '缺少 skills/list 端点描述');
  const block = endpoints.slice(at, at + 420);
  assert.match(block, /ns: 'skills'/);
  assert.match(block, /method: 'list'/);
  assert.match(block, /shape: ArgsShape\.REQUEST/);
  assert.match(block, /params: \['request'\]/);
  assert.equal(api.SKILLS_LIST_ENDPOINT, SKILLS_EP);
  assert.deepEqual(plain(api.argsFor(api.SKILLS_LIST_ENDPOINT, { sessionId: 'S1' })), { request: { sessionId: 'S1' } });

  // 现有设置页解析器继续兼容 .52 的 {skills} 形状，不改变设置页意图。
  const settingsRows = api.skillsFromReply({
    skills: [{ name: 'pdf', description: '处理 PDF', whenToUse: '编辑 PDF 时', provider: 'local', modelInvocable: true },
      { name: 'only-user', description: '仅用户', modelInvocable: false }]
  });
  assert.deepEqual(plain(settingsRows), [
    { name: 'pdf', description: '处理 PDF', whenToUse: '编辑 PDF 时', provider: 'local' },
    { name: 'only-user', description: '仅用户', whenToUse: '', provider: '' }
  ]);
  assert.equal(api.skillsFromReply({ items: [{ name: 'legacy', description: '旧形状' }] })[0].name, 'legacy');
}

function verifyParser(api) {
  const parsed = api.mobileSkillsFromReply({
    skills: [
      { name: 'pdf', path: '/skills/pdf/SKILL.md', description: '处理 PDF', whenToUse: '编辑 PDF 时', modelInvocable: true },
      { name: 'only-user', description: '仅用户可调用', modelInvocable: false },
      { name: 'off-disabled', description: '禁用项', disabled: true, modelInvocable: true },
      { name: 'off-enabled', description: '禁用项', enabled: false, modelInvocable: true },
      { name: 'off-user', description: '非用户可调用', userInvocable: false, modelInvocable: true },
      { name: '', description: '空名' },
      { name: '   ', description: '空白名' },
      { name: 'pdf', description: '重复项' },
      { description: '缺名' },
      'not-object', null, 7
    ]
  });
  assert.deepEqual(plain(parsed), [
    { name: 'pdf', description: '处理 PDF', whenToUse: '编辑 PDF 时', provider: '' },
    { name: 'only-user', description: '仅用户可调用', whenToUse: '', provider: '' }
  ]);
  assert.deepEqual(plain(api.mobileSkillsFromReply({ skills: [] })), []);
  assert.equal(api.mobileSkillsFromReply({ items: [{ name: 'x', description: '' }] }), undefined, '手机投影只认 .52 skills 键');
  assert.equal(api.mobileSkillsFromReply([{ name: 'x', description: '' }]), undefined);
  assert.equal(api.mobileSkillsFromReply({ skills: 'nope' }), undefined);
  assert.equal(api.mobileSkillsFromReply({}), undefined);
  const loose = api.mobileSkillsFromReply({ skills: [{ name: ' ok ', description: 1, whenToUse: false, provider: 7 }] });
  assert.deepEqual(plain(loose), [{ name: 'ok', description: '', whenToUse: '', provider: '' }]);
}

function verifySource() {
  const hub = hubSource;
  const refresh = takeMethod(hub, 'refreshSkills');
  assert.ok(refresh.includes('this.skillRows = rows;') && refresh.includes('this.notify();'),
    '设置页 refreshSkills 仍写全局快照并 notify');
  assert.ok(hub.includes('async refreshSkills(): Promise<void> {'));
  const mobile = takeMethod(hub, 'mobileSkills');
  const load = takeMethod(hub, 'loadMobileSkills');
  for (const [name, body] of [['mobileSkills', mobile], ['loadMobileSkills', load]]) {
    assert.equal(body.includes('this.notify('), false, name + ' 不得触发全局 notify');
    assert.equal(/this\.skillRows\s*=/.test(body), false, name + ' 不得写设置页 skillRows');
    assert.equal(/this\.skillNote\s*=/.test(body), false, name + ' 不得写设置页 skillNote');
    assert.equal(body.includes('refreshSkills('), false, name + ' 不得改变设置页读取流程');
  }
  assert.ok(hub.includes('private mobileSkillPending: Map<string, Promise<SkillRow[]>>'));
  assert.ok(hub.includes('private mobileSkillCacheKey: string'));
}

async function verify(hub = hubSource) {
  const api = compile(hub);
  if (hub === hubSource) {
    verifyProtocol(api);
    verifySource();
  }
  verifyParser(api);

  // 1) 基本查询：真实 argsFor 包装为 {request:{sessionId}}，只读快照，不 notify。
  {
    const f = createFixture(api);
    f.reply(SKILLS_EP, () => Promise.resolve(ok({ skills: V52_SKILLS })));
    const rows = await f.hub.mobileSkills();
    assert.deepEqual(plain(rows.map(r => r.name)), ['pdf', 'only-user']);
    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0].endpoint, SKILLS_EP);
    assert.deepEqual(f.calls[0].args, { request: { sessionId: 'S1' } });
    assert.equal(f.state.notifyCount, 0, 'mobileSkills 不得 notify');
    assert.deepEqual(plain(f.hub.skillRows), [], '不得写设置页快照');
    assert.equal(f.hub.skillNote, '', '不得写设置页提示');
    assert.equal(f.hub.mobileSkillPending.size, 0, '在途请求完成后必须清理');
  }

  // 2) 无选中会话 / 未就绪不发包，也不返回旧缓存。
  {
    const f = createFixture(api);
    f.hub.selectedSessionId = '';
    assert.deepEqual(plain(await f.hub.mobileSkills()), []);
    assert.equal(f.calls.length, 0, '无选中会话不得发 skills/list');
    f.hub.selectedSessionId = 'S1';
    f.hub.unaryReady = false;
    assert.deepEqual(plain(await f.hub.mobileSkills()), []);
    assert.equal(f.calls.length, 0, '连接未就绪不得发 skills/list');
    f.reply(SKILLS_EP, () => Promise.resolve(ok({ skills: V52_SKILLS })));
    f.hub.unaryReady = true;
    assert.equal((await f.hub.mobileSkills()).length, 2);
    f.hub.unaryReady = false;
    assert.deepEqual(plain(await f.hub.mobileSkills()), [], '离线时不得返回缓存');
    assert.equal(f.calls.length, 1);
  }

  // 3) 同主机同会话短缓存、过期重查、主机世代/手机主机/会话隔离。
  {
    const f = createFixture(api);
    let version = 1;
    const replyVersion = () => f.reply(SKILLS_EP, () => Promise.resolve(ok({
      skills: [{ name: 'v' + version, description: 'd', modelInvocable: true }]
    })));
    replyVersion();
    const first = await f.hub.mobileSkills();
    const second = await f.hub.mobileSkills();
    assert.equal(f.calls.length, 1, '同主机同会话短时缓存命中');
    assert.deepEqual(plain(second.map(r => r.name)), ['v1']);
    assert.notEqual(first, second, '应返回副本避免调用方污染缓存');
    first.push({ name: 'mutated', description: '', whenToUse: '', provider: '' });
    assert.equal((await f.hub.mobileSkills()).length, 1, '缓存不得被调用方修改污染');
    version = 2;
    replyVersion();
    f.hub.mobileSkillCacheAt = Date.now() - api.MOBILE_SKILL_CACHE_MS - 1;
    assert.deepEqual(plain((await f.hub.mobileSkills()).map(r => r.name)), ['v2'], '缓存过期后重查');
    assert.equal(f.calls.length, 2);

    f.reply(SKILLS_EP, () => Promise.resolve(ok({ skills: [{ name: 'host2', description: '', modelInvocable: true }] })));
    f.hub.mobileHostId = 'host-2';
    assert.deepEqual(plain((await f.hub.mobileSkills()).map(r => r.name)), ['host2'], '手机主机变化不得命中旧缓存');
    assert.equal(f.calls.length, 3);

    f.reply(SKILLS_EP, () => Promise.resolve(ok({ skills: [{ name: 'host2-rev', description: '', modelInvocable: true }] })));
    f.hub.hostRevision++;
    assert.deepEqual(plain((await f.hub.mobileSkills()).map(r => r.name)), ['host2-rev'], '主机世代变化不得命中旧缓存');
    assert.equal(f.calls.length, 4);

    f.reply(SKILLS_EP, () => Promise.resolve(ok({ skills: [{ name: 'session2', description: '', modelInvocable: true }] })));
    f.hub.selectedSessionId = 'S2';
    assert.deepEqual(plain((await f.hub.mobileSkills()).map(r => r.name)), ['session2'], '会话变化不得命中旧缓存');
    assert.equal(f.calls.length, 5);
    assert.deepEqual(f.calls[4].args, { request: { sessionId: 'S2' } });
    assert.equal(f.state.notifyCount, 0);
  }

  // 4) 并发合并：同键共享一次 RPC，完成后清理在途表并进入缓存。
  {
    const f = createFixture(api);
    const gate = f.defer(SKILLS_EP);
    const p1 = f.hub.mobileSkills();
    const p2 = f.hub.mobileSkills();
    assert.equal(f.calls.length, 1, '同主机同会话并发必须合并');
    assert.equal(f.hub.mobileSkillPending.size, 1);
    gate.resolve(ok({ skills: V52_SKILLS }));
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.deepEqual(plain(r1.map(x => x.name)), ['pdf', 'only-user']);
    assert.deepEqual(plain(r2.map(x => x.name)), ['pdf', 'only-user']);
    assert.equal(f.hub.mobileSkillPending.size, 0);
    assert.equal((await f.hub.mobileSkills()).length, 2);
    assert.equal(f.calls.length, 1, '完成后短时缓存命中');
    assert.equal(f.state.notifyCount, 0);
  }

  // 5) 过期回包：主机世代/活动/手机主机/会话/连接态变化后一律丢弃。
  const staleMutations = [
    ['hostRevision', h => { h.hostRevision++; }],
    ['activity', h => { h.activity = { id: 'act-next' }; }],
    ['mobileHostId', h => { h.mobileHostId = 'host-2'; }],
    ['session', h => { h.selectedSessionId = 'S2'; }],
    ['unaryReady', h => { h.unaryReady = false; }]
  ];
  for (const [name, mutate] of staleMutations) {
    const f = createFixture(api);
    const gate = f.defer(SKILLS_EP);
    const pending = f.hub.mobileSkills();
    mutate(f.hub);
    gate.resolve(ok({ skills: [{ name: 'late-' + name, description: '', modelInvocable: true }] }));
    assert.deepEqual(plain(await pending), [], name + ' 变化后迟到回包必须丢弃');
    assert.equal(f.hub.mobileSkillPending.size, 0, name + ' 变化后在途表应清理');
    assert.equal(f.hub.mobileSkillCacheKey, '', name + ' 变化后不得写入缓存');
    assert.equal(f.state.notifyCount, 0);
  }

  // 6) 旧主机迟到结果不得泄露或覆盖新主机缓存。
  {
    const f = createFixture(api);
    const oldGate = f.defer(SKILLS_EP);
    const old = f.hub.mobileSkills();
    f.hub.mobileHostId = 'host-2';
    f.hub.hostRevision++;
    f.reply(SKILLS_EP, () => Promise.resolve(ok({ skills: [{ name: 'new-host', description: '', modelInvocable: true }] })));
    assert.deepEqual(plain((await f.hub.mobileSkills()).map(r => r.name)), ['new-host']);
    assert.equal(f.calls.length, 2, '新主机必须重新请求');
    assert.deepEqual(f.calls[1].args, { request: { sessionId: 'S1' } });
    oldGate.resolve(ok({ skills: [{ name: 'old-host', description: '', modelInvocable: true }] }));
    assert.deepEqual(plain(await old), [], '旧主机迟到回包必须丢弃');
    assert.deepEqual(plain((await f.hub.mobileSkills()).map(r => r.name)), ['new-host'], '旧主机结果不得覆盖新主机缓存');
    assert.equal(f.calls.length, 2);
  }
  {
    const f = createFixture(api);
    const gateA = f.defer(SKILLS_EP);
    const old = f.hub.mobileSkills();
    f.hub.selectedSessionId = 'S2';
    f.reply(SKILLS_EP, () => Promise.resolve(ok({ skills: [{ name: 'B', description: '', modelInvocable: true }] })));
    assert.deepEqual(plain((await f.hub.mobileSkills()).map(r => r.name)), ['B']);
    gateA.resolve(ok({ skills: [{ name: 'A', description: '', modelInvocable: true }] }));
    assert.deepEqual(plain(await old), [], '旧会话迟到回包必须丢弃');
    assert.deepEqual(plain((await f.hub.mobileSkills()).map(r => r.name)), ['B']);
    assert.equal(f.calls.length, 2);
  }

  // 7) RPC 失败/异常/未知形状：返回空、不 notify、不缓存、不返回旧缓存、日志脱敏。
  {
    const f = createFixture(api);
    const secret = 'SECRET_SESSION_ID';
    f.hub.selectedSessionId = secret;
    f.reply(SKILLS_EP, () => Promise.resolve(fail('gateway/internal')));
    assert.deepEqual(plain(await f.hub.mobileSkills()), []);
    assert.equal(f.state.notifyCount, 0);
    assert.ok(f.logs.includes('mobile skills/list fail gateway/internal'));
    assert.equal(f.logs.join('\n').includes('SECRET_MESSAGE'), false, '日志不得包含原始错误消息');
    assert.equal(f.logs.join('\n').includes(secret), false, '日志不得包含会话 id');
    assert.equal(f.hub.mobileSkillCacheKey, '', '失败不得写缓存');
    f.reply(SKILLS_EP, () => Promise.resolve(ok({ skills: V52_SKILLS })));
    assert.equal((await f.hub.mobileSkills()).length, 2, '失败后下一次可重试');
    assert.equal(f.calls.length, 2, '失败不得被缓存吞掉重试');
  }
  {
    const f = createFixture(api);
    f.reply(SKILLS_EP, () => Promise.resolve(fail('bad code SECRET', 'msg secret')));
    assert.deepEqual(plain(await f.hub.mobileSkills()), []);
    assert.ok(f.logs.includes('mobile skills/list fail unknown'), '非法错误码必须脱敏为 unknown');
    assert.equal(f.logs.join('\n').includes('SECRET'), false);
    assert.equal(f.hub.mobileSkillPending.size, 0);
  }
  {
    const f = createFixture(api);
    f.reply(SKILLS_EP, () => Promise.reject(new Error('boom SECRET')));
    assert.deepEqual(plain(await f.hub.mobileSkills()), [], '调用异常不得向 UI 抛出');
    assert.ok(f.logs.includes('mobile skills/list exception'));
    assert.equal(f.logs.join('\n').includes('SECRET'), false);
    assert.equal(f.hub.mobileSkillCacheKey, '');
    assert.equal(f.hub.mobileSkillPending.size, 0);
    assert.equal(f.state.notifyCount, 0);
  }
  {
    const f = createFixture(api);
    f.reply(SKILLS_EP, () => Promise.resolve(ok({ items: [{ name: 'legacy', description: '' }] })));
    assert.deepEqual(plain(await f.hub.mobileSkills()), [], '未知形状不得误报技能');
    assert.ok(f.logs.includes('mobile skills/list shape unknown'));
    assert.equal(f.hub.mobileSkillCacheKey, '');
    f.reply(SKILLS_EP, () => Promise.resolve({ ok: true }));
    assert.deepEqual(plain(await f.hub.mobileSkills()), [], '空回复不得误报技能');
    assert.equal(f.calls.length, 2, '未知形状不得缓存');
    assert.equal(f.hub.mobileSkillPending.size, 0);
  }
  {
    const f = createFixture(api);
    f.reply(SKILLS_EP, () => Promise.resolve(ok({ skills: [{ name: 'old-cache', description: '', modelInvocable: true }] })));
    assert.equal((await f.hub.mobileSkills()).length, 1);
    f.hub.mobileSkillCacheAt = Date.now() - api.MOBILE_SKILL_CACHE_MS - 1;
    f.reply(SKILLS_EP, () => Promise.resolve(fail('gateway/internal')));
    assert.deepEqual(plain(await f.hub.mobileSkills()), [], '过期后失败不得返回旧缓存');
    assert.equal(f.calls.length, 2);
    f.reply(SKILLS_EP, () => Promise.resolve(ok({ skills: [{ name: 'fresh', description: '', modelInvocable: true }] })));
    assert.deepEqual(plain((await f.hub.mobileSkills()).map(r => r.name)), ['fresh']);
    assert.equal(f.calls.length, 3, '失败后再次调用必须重试');
  }
}

const hubSource = read('appstate/src/main/ets/store/SessionHub.ets');
await verify();

if (process.argv.includes('--self-test')) {
  const HUB_MUTANTS = [
    ['缓存忽略过期', 'age >= 0 && age < MOBILE_SKILL_CACHE_MS', 'age >= 0'],
    ['缓存永不命中', 'if (this.mobileSkillCacheKey === key && age >= 0 && age < MOBILE_SKILL_CACHE_MS) {', 'if (false) {'],
    ['并发未合并', 'const pending: Promise<SkillRow[]> | undefined = this.mobileSkillPending.get(key);\n    if (pending !== undefined) {\n      return pending;\n    }',
      'const pending: Promise<SkillRow[]> | undefined = undefined;\n    if (pending !== undefined) {\n      return pending;\n    }'],
    ['缓存键忽略会话', "const key: string = host + ':' + hostId + ':' + agentId;", "const key: string = host + ':' + hostId;"],
    ['缓存键忽略手机主机', "const key: string = host + ':' + hostId + ':' + agentId;", "const key: string = host + ':' + agentId;"],
    ['缓存键忽略主机世代', "const key: string = host + ':' + hostId + ':' + agentId;", "const key: string = hostId + ':' + agentId;"],
    ['主机世代防过期失效', 'this.selectedSessionId !== agentId || this.hostRevision !== host\n        || this.mobileHostId !== hostId', 'this.selectedSessionId !== agentId\n        || this.mobileHostId !== hostId'],
    ['手机主机防过期失效', '|| this.mobileHostId !== hostId || this.activity !== owner) {', '|| this.activity !== owner) {'],
    ['会话防过期失效', 'async mobileSkills(): Promise<SkillRow[]> {\n    const agentId: string = this.selectedSessionId;\n    if (!this.unaryReady || agentId.length === 0) {\n      return [];\n    }',
      'async mobileSkills(): Promise<SkillRow[]> {\n    const agentId: string = this.selectedSessionId;\n    if (!this.unaryReady) {\n      return [];\n    }'],
    ['离线防过期失效', 'async mobileSkills(): Promise<SkillRow[]> {\n    const agentId: string = this.selectedSessionId;\n    if (!this.unaryReady || agentId.length === 0) {\n      return [];\n    }',
      'async mobileSkills(): Promise<SkillRow[]> {\n    const agentId: string = this.selectedSessionId;\n    if (agentId.length === 0) {\n      return [];\n    }'],
    ['活动防过期失效', '|| this.mobileHostId !== hostId || this.activity !== owner) {', '|| this.mobileHostId !== hostId) {'],
    ['连接态防过期失效', 'if (!this.unaryReady || this.selectedSessionId !== agentId || this.hostRevision !== host', 'if (this.selectedSessionId !== agentId || this.hostRevision !== host'],
    ['解析接受 items 误报', "const raw: Object[] | undefined = getArray(value, 'skills');\n  if (raw === undefined) {\n    return undefined;\n  }",
      "let raw: Object[] | undefined = getArray(value, 'skills');\n  if (raw === undefined) {\n    raw = getArray(value, 'items');\n  }\n  if (raw === undefined) {\n    return undefined;\n  }"],
    ['禁用项仍给建议', "if (getBoolean(one, 'disabled') === true || getBoolean(one, 'enabled') === false\n      || getBoolean(one, 'userInvocable') === false) {", 'if (false) {'],
    ['误过滤仅用户可调用技能', "|| getBoolean(one, 'userInvocable') === false) {", "|| getBoolean(one, 'userInvocable') === false || getBoolean(one, 'modelInvocable') === false) {"],
    ['重复技能未去重', 'if (name.length === 0 || seen.has(name)) {', 'if (name.length === 0) {'],
    ['未知形状误当成功', 'const rows: SkillRow[] | undefined = value === undefined ? undefined : mobileSkillsFromReply(value);', 'const rows: SkillRow[] | undefined = value === undefined ? [] : (mobileSkillsFromReply(value) ?? []);'],
    ['失败日志泄露原始码', "const code: string = /^[A-Za-z0-9_./-]{1,64}$/.test(raw) ? raw : 'unknown';", 'const code: string = raw;'],
    ['失败返回旧缓存', "this.record('mobile skills/list fail ' + code);\n        return [];\n      }", "this.record('mobile skills/list fail ' + code);\n        return this.mobileSkillCacheRows;\n      }"],
    ['调用异常向上抛出', "this.record('mobile skills/list exception');\n      return [];", "this.record('mobile skills/list exception');\n      throw err;"],
    ['写入设置页快照', 'this.mobileSkillCacheKey = key;\n      this.mobileSkillCacheRows = rows;', 'this.mobileSkillCacheKey = key;\n      this.mobileSkillCacheRows = rows;\n      this.skillRows = rows;'],
    ['触发全局 notify', 'this.mobileSkillCacheKey = key;\n      this.mobileSkillCacheRows = rows;', 'this.mobileSkillCacheKey = key;\n      this.mobileSkillCacheRows = rows;\n      this.notify();'],
    ['在途请求未清理', 'if (this.mobileSkillPending.get(key) === work) {\n        this.mobileSkillPending.delete(key);\n      }\n    }, (_err: Object): void => {', 'if (false) {\n        this.mobileSkillPending.delete(key);\n      }\n    }, (_err: Object): void => {']
  ];
  for (const [name, from, to] of HUB_MUTANTS) {
    assert.ok(hubSource.includes(from), '自测变异锚点缺失：' + name);
    const scope = from.includes('this.selectedSessionId !== agentId || this.hostRevision !== host') || from.startsWith('const code: string =')
      ? hubSource.indexOf('const result: RpcResult = await this.conn.call(SKILLS_LIST_ENDPOINT, args);') : 0;
    assert.ok(scope >= 0, '缺少技能读取逻辑');
    const mutated = hubSource.slice(0, scope) + hubSource.slice(scope).replace(from, to);
    assert.notEqual(mutated, hubSource, '自测变异未生效：' + name);
    await assert.rejects(() => verify(mutated), '自测变异应被检查发现：' + name);
  }
  console.log('✅ 自测通过：手机技能目录 VM 投影、过期与错误用例变异体全部判红');
} else {
  console.log('PASS 手机技能目录：.52 skills/list 会话范围投影、短缓存合并、主机/会话隔离、失败降级与不 notify 通过');
}