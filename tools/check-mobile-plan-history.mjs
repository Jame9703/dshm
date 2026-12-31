#!/usr/bin/env node
/** Replay SessionHub.readPlanPage plan-history paging contract in a Node VM; no build, network or device. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const hub = read('appstate/src/main/ets/store/SessionHub.ets');
const wire = read('appstate/src/main/ets/model/Wire.ets');
const compaction = read('appstate/src/main/ets/model/Compaction.ets');
const json = read('connection/src/main/ets/protocol/JsonValue.ets');
const entry = read('appstate/src/main/ets/Index.ets');
const plain = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));

function extractMethod(source, name) {
  const found = source.match(new RegExp('^  (?:private |public )?(?:async )?' + name + '\\([\\s\\S]*?^  \\}', 'm'));
  assert.ok(found, 'missing method ' + name);
  return found[0];
}
function topFunctions(source) {
  const map = new Map();
  for (const match of source.matchAll(/^(?:export )?function (\w+)\([\s\S]*?^\}/gm)) {
    if (!map.has(match[1])) { map.set(match[1], match[0]); }
  }
  return map;
}
function topConstants(source) {
  const map = new Map();
  for (const match of source.matchAll(/^(?:export )?const (\w+)(?:: [^=\n]+)? = (?:'[^'\n]*'|\d+|true|false);/gm)) {
    if (!map.has(match[1])) { map.set(match[1], match[0]); }
  }
  return map;
}
function classMethods(source) {
  const map = new Map();
  for (const match of source.matchAll(/^  (?:private |public )?(?:static )?(?:async )?(\w+)\([\s\S]*?^  \}/gm)) {
    if (!map.has(match[1])) { map.set(match[1], match[0]); }
  }
  return map;
}

function compile(service, wireSource, compactionSource, jsonSource) {
  const method = extractMethod(service, 'readPlanPage');
  const declarations = new Map();
  for (const source of [service, wireSource, compactionSource, jsonSource]) {
    for (const [name, code] of topFunctions(source)) {
      if (!declarations.has(name)) { declarations.set(name, code); }
    }
    for (const [name, code] of topConstants(source)) {
      if (!declarations.has(name)) { declarations.set(name, code); }
    }
  }
  const methods = classMethods(service);
  const helpers = [];
  const classExtras = [];
  const used = new Set();
  let frontier = method;
  while (frontier.length > 0) {
    const names = new Set(frontier.match(/\b[A-Za-z_$][\w$]*\b/g) ?? []);
    const next = [];
    for (const name of names) {
      if (name === 'readPlanPage') { continue; }
      if (declarations.has(name) && !used.has(name)) {
        used.add(name);
        const code = declarations.get(name);
        helpers.push(code);
        next.push(code);
      }
    }
    for (const match of frontier.matchAll(/this\.(\w+)\s*\(/g)) {
      const name = match[1];
      if (methods.has(name) && !used.has('method:' + name)) {
        used.add('method:' + name);
        const code = methods.get(name);
        classExtras.push(code);
        next.push(code);
      }
    }
    frontier = next.join('\n');
  }
  const code = [
    ...helpers,
    'class Hub {',
    method,
    ...classExtras,
    '}',
    '({ Hub })'
  ].join('\n');
  return runInNewContext(stripTypeScriptTypes(code.replaceAll('export ', '')), {
    SESSION_PAGE_ENDPOINT: 'session/page',
    SESSION_EVENTS_ENDPOINT: 'session/events',
    SESSION_LIST_ENDPOINT: 'session/list',
    argsFor: (endpoint, body) => ({ endpoint, request: body }),
    Map, Set
  });
}

const T0 = 1700000000000;
const SESSION = 'S';
const HOST = 3;
const HOST_ID = 'H';
const ev = (seq, type, data, extra = {}) => ({
  type: 'event',
  event: { seq, time: T0 + seq, type, data, ...extra }
});
const userEv = seq => ev(seq, 'user/message', {
  role: 'user', content: [{ type: 'text', text: 'm' + seq }], source: { kind: 'user' }
});
const planCall = (seq, callId, markdown) => ev(seq, 'tool/call', {
  name: 'exit_plan_mode', callId, arguments: JSON.stringify({ plan: markdown })
});
const ptcStart = (seq, subCallId, markdown) => ev(seq, 'tool/ptc-dispatch-start', {
  rootCallId: 'parent', parentCallId: 'parent', subCallId,
  name: 'exit_plan_mode', arguments: { plan: markdown }
});
const ptcFinish = (seq, subCallId, markdown) => ev(seq, 'tool/ptc-dispatch', {
  rootCallId: 'parent', parentCallId: 'parent', subCallId, isError: false,
  name: 'exit_plan_mode', arguments: { plan: markdown }, content: [{ type: 'text', text: 'accepted' }]
});

const OLD_MD = '# 同名计划\n\n旧正文';
const NEW_MD = '# 同名计划\n\n新正文';
const PTC_MD = '# PTC 计划\n\nPTC 正文';
const PAGE2_MD = '# 第二页计划\n\n第二页正文';
const PAGE2_OLD_MD = '# 第二页旧计划\n\n第二页旧正文';

const page1Records = [];
for (let seq = 71; seq <= 100; seq++) {
  if (seq === 80) {
    page1Records.push(planCall(seq, 'call-old', OLD_MD));
  } else if (seq === 82) {
    page1Records.push(planCall(seq, 'call-new', NEW_MD));
  } else if (seq === 85) {
    page1Records.push(planCall(seq, 'call-new', NEW_MD));
  } else if (seq === 86) {
    page1Records.push(ptcStart(seq, 'parent:ptc:0', PTC_MD));
  } else if (seq === 87) {
    page1Records.push(ev(seq, 'tool/ptc-dispatch-start', {
      rootCallId: 'parent', parentCallId: 'parent', subCallId: 'parent:ptc:bad',
      name: 'exit_plan_mode', arguments: JSON.stringify({ plan: OLD_MD })
    }));
  } else if (seq === 90) {
    page1Records.push(ptcFinish(seq, 'parent:ptc:0', PTC_MD));
  } else if (seq === 95) {
    page1Records.push(ev(seq, 'tool/call', {
      name: 'bash', callId: 'call-bash', arguments: JSON.stringify({ plan: OLD_MD })
    }));
  } else if (seq === 97) {
    page1Records.push(planCall(seq, 'call-bad', '## 二级标题\n正文'));
  } else {
    page1Records.push(userEv(seq));
  }
}
const page2Records = [];
for (let seq = 41; seq <= 70; seq++) {
  if (seq === 45) {
    page2Records.push(planCall(seq, 'call-p2-old', PAGE2_OLD_MD));
  } else if (seq === 55) {
    page2Records.push(planCall(seq, 'call-p2-bad', '没有标题'));
  } else if (seq === 60) {
    page2Records.push(planCall(seq, 'call-p2', PAGE2_MD));
  } else {
    page2Records.push(userEv(seq));
  }
}
const expectedPage1 = {
  plans: [
    { callId: 'parent:ptc:0', title: 'PTC 计划', markdown: PTC_MD, seq: 90, time: T0 + 90 },
    { callId: 'call-new', title: '同名计划', markdown: NEW_MD, seq: 85, time: T0 + 85 },
    { callId: 'call-old', title: '同名计划', markdown: OLD_MD, seq: 80, time: T0 + 80 }
  ],
  throughSeq: 100,
  beforeSeq: 71,
  hasMore: true
};
const expectedPage2 = {
  plans: [
    { callId: 'call-p2', title: '第二页计划', markdown: PAGE2_MD, seq: 60, time: T0 + 60 },
    { callId: 'call-p2-old', title: '第二页旧计划', markdown: PAGE2_OLD_MD, seq: 45, time: T0 + 45 }
  ],
  throughSeq: 100,
  beforeSeq: 41,
  hasMore: false
};
const okValue = (records, cursor, hasMore) => ({
  ok: true, value: { records, cursor, hasMore }
});

function makeHub(Hub) {
  const api = new Hub();
  Object.assign(api, {
    unaryReady: true,
    selectedSessionId: SESSION,
    selectedSubagentParentId: '',
    selectedSubagentMode: '',
    hostRevision: HOST,
    mobileHostId: HOST_ID,
    activity: { tag: 'owner' },
    followEpoch: 9,
    trajectoryList: [],
    conn: undefined,
    record() { throw new Error('readPlanPage must not record'); },
    notify() { throw new Error('readPlanPage must not notify'); }
  });
  return api;
}
function autoFixture(Hub, responder) {
  const calls = [];
  const api = makeHub(Hub);
  api.conn = {
    call(endpoint, args) {
      calls.push({ endpoint, args });
      return Promise.resolve().then(() => responder(endpoint, args, calls.length));
    }
  };
  return { api, calls };
}
function deferredFixture(Hub) {
  const calls = [];
  const api = makeHub(Hub);
  api.conn = {
    call(endpoint, args) {
      const deferred = Promise.withResolvers();
      calls.push({ endpoint, args, resolve: deferred.resolve, reject: deferred.reject });
      return deferred.promise;
    }
  };
  return { api, calls };
}

async function verify(service = hub, wireSource = wire, compactionSource = compaction,
  jsonSource = json, indexSource = entry) {
  const method = extractMethod(service, 'readPlanPage');
  assert.match(method, /async readPlanPage\(sessionId: string, host: number, throughSeq: number = -1,[\s\S]*?beforeSeq: number = -1\): Promise<SessionPlanPage \| undefined>/);
  assert.doesNotMatch(method, /record\(|notify\(|trajectoryList\s*=/);
  assert.match(indexSource, /export type \{[^}]*\bSessionPlanEntry\b[^}]*\} from '\.\/store\/SessionHub';/);
  assert.match(indexSource, /export type \{[^}]*\bSessionPlanPage\b[^}]*\} from '\.\/store\/SessionHub';/);
  const entryBlock = service.match(/export interface SessionPlanEntry \{[\s\S]*?^\}/m);
  const pageBlock = service.match(/export interface SessionPlanPage \{[\s\S]*?^\}/m);
  assert.ok(entryBlock, 'missing SessionPlanEntry interface');
  assert.ok(pageBlock, 'missing SessionPlanPage interface');
  for (const field of ['callId: string;', 'title: string;', 'markdown: string;', 'seq: number;', 'time: number;']) {
    assert.ok(entryBlock[0].includes(field), 'SessionPlanEntry missing ' + field);
  }
  for (const field of ['plans: SessionPlanEntry[];', 'throughSeq: number;', 'beforeSeq: number;', 'hasMore: boolean;']) {
    assert.ok(pageBlock[0].includes(field), 'SessionPlanPage missing ' + field);
  }
  const { Hub } = compile(service, wireSource, compactionSource, jsonSource);

  // Two pages: first via session/events cursor, second via fixed session/page throughSeq + beforeSeq.
  {
    const { api, calls } = autoFixture(Hub, (endpoint, args) => {
      if (endpoint === 'session/events') {
        return okValue(page1Records, 100, true);
      }
      if (endpoint === 'session/page') {
        return okValue(page2Records, 100, false);
      }
      return { ok: false, error: { code: 'unexpected' } };
    });
    const first = await api.readPlanPage(SESSION, HOST);
    assert.equal(calls.length, 1, 'first page must use one session/events request');
    assert.equal(calls[0].endpoint, 'session/events', 'first page must go through session/events');
    assert.deepEqual(plain(calls[0].args.request.address), { kind: 'session', sessionId: SESSION });
    assert.equal(calls[0].args.request.maxMessages, 30, 'first page maxMessages must be 30');
    assert.equal(calls[0].args.request.throughSeq, undefined);
    assert.equal(calls[0].args.request.beforeSeq, undefined);
    assert.deepEqual(plain(first), expectedPage1,
      'first page: newest-to-oldest, same title different callId kept, PTC deduped by callId');
    const second = await api.readPlanPage(SESSION, HOST, first.throughSeq, first.beforeSeq);
    assert.equal(calls.length, 2);
    assert.equal(calls[1].endpoint, 'session/page', 'next page must use session/page');
    assert.deepEqual(plain(calls[1].args.request.address), { kind: 'session', sessionId: SESSION });
    assert.equal(calls[1].args.request.throughSeq, 100, 'throughSeq must stay fixed to first cursor');
    assert.equal(calls[1].args.request.beforeSeq, 71, 'beforeSeq must be previous page min seq');
    assert.equal(calls[1].args.request.maxMessages, 30, 'next page maxMessages must be 30');
    assert.deepEqual(plain(second), expectedPage2);
  }

  // Valid empty tail page is a normal result, not undefined.
  {
    const { api, calls } = autoFixture(Hub, () => okValue([], 100, false));
    assert.deepEqual(plain(await api.readPlanPage(SESSION, HOST)), {
      plans: [], throughSeq: 100, beforeSeq: -1, hasMore: false
    });
    assert.equal(calls.length, 1);
  }

  // Invalid arguments / stale initial ownership never issue a request.
  for (const [sessionId, host, throughSeq, beforeSeq] of [
    ['', HOST, -1, -1], ['bad id', HOST, -1, -1], [SESSION, HOST + 1, -1, -1],
    [SESSION, HOST, -1, 5], [SESSION, HOST, -2, -1], [SESSION, HOST, 100.5, 10],
    [SESSION, HOST, 100, 101], [SESSION, HOST, 100, -2], [SESSION, HOST, 100, 1.5]
  ]) {
    const { api, calls } = autoFixture(Hub, () => {
      throw new Error('invalid input must not call');
    });
    assert.equal(await api.readPlanPage(sessionId, host, throughSeq, beforeSeq), undefined,
      'invalid input must return undefined: ' + JSON.stringify([sessionId, host, throughSeq, beforeSeq]));
    assert.equal(calls.length, 0);
  }
  for (const mutate of [
    api => { api.unaryReady = false; },
    api => { api.selectedSessionId = 'T'; },
    api => { api.hostRevision++; }
  ]) {
    const { api, calls } = autoFixture(Hub, () => {
      throw new Error('stale context must not call');
    });
    mutate(api);
    assert.equal(await api.readPlanPage(SESSION, HOST), undefined);
    assert.equal(calls.length, 0);
  }

  // Stale in-flight reply: session/host/connection/epoch changes must drop both fresh and older pages.
  const staleMutations = [
    ['host revision', api => { api.hostRevision++; }],
    ['mobile host id', api => { api.mobileHostId = 'H2'; }],
    ['session switch', api => { api.selectedSessionId = 'T'; }],
    ['subagent parent', api => { api.selectedSubagentParentId = 'P'; }],
    ['subagent mode', api => { api.selectedSubagentMode = 'continuable'; }],
    ['activity owner', api => { api.activity = { tag: 'other' }; }],
    ['connection swap', api => { api.conn = { call() { throw new Error('replaced'); } }; }],
    ['follow epoch', api => { api.followEpoch++; }],
    ['unary down', api => { api.unaryReady = false; }]
  ];
  for (const [name, mutate] of staleMutations) {
    for (const mode of ['fresh', 'older']) {
      const { api, calls } = deferredFixture(Hub);
      const pending = mode === 'fresh'
        ? api.readPlanPage(SESSION, HOST)
        : api.readPlanPage(SESSION, HOST, 100, 71);
      assert.equal(calls.length, 1, name + ' ' + mode);
      mutate(api);
      calls[0].resolve(mode === 'fresh'
        ? okValue(page1Records, 100, true)
        : okValue(page2Records, 100, false));
      assert.equal(await pending, undefined, 'stale ' + mode + ' must drop: ' + name);
    }
  }

  // Transport failures resolve to undefined.
  {
    const { api, calls } = autoFixture(Hub, () => {
      throw new Error('offline');
    });
    assert.equal(await api.readPlanPage(SESSION, HOST), undefined);
    assert.equal(calls.length, 1);
  }
  {
    const { api, calls } = autoFixture(Hub, () => ({ ok: false, error: { code: 'gateway/bad-request' } }));
    assert.equal(await api.readPlanPage(SESSION, HOST), undefined);
    assert.equal(calls.length, 1);
  }

  // Malformed first pages (异常页) reject the whole page instead of returning partial plans.
  const freshBad = [
    undefined,
    null,
    { ok: true },
    { ok: true, value: undefined },
    { ok: true, value: { records: page1Records, cursor: 100 } },
    { ok: true, value: { records: page1Records, hasMore: true } },
    { ok: true, value: { cursor: 100, hasMore: true } },
    { ok: true, value: { records: 'not-array', cursor: 100, hasMore: true } },
    okValue(page1Records, -1, true),
    okValue(page1Records, 1.5, true),
    okValue(page1Records, '100', true),
    okValue([{ type: 'snapshot', event: { seq: 71, time: T0 + 71, type: 'user/message', data: {} } }], 100, true),
    okValue([{ type: 'event' }], 100, true),
    okValue([{ type: 'event', event: { seq: 71, time: T0 + 71, data: {} } }], 100, true),
    okValue([ev(101, 'user/message', {})], 100, false),
    okValue([ev(100, 'user/message', {}), ev(99, 'user/message', {})], 100, false),
    okValue([ev(71, 'user/message', {}), ev(71, 'user/message', {})], 100, true),
    okValue([ev(0, 'user/message', {})], 100, true),
    okValue([{ type: 'event', event: { seq: 71, time: -1, type: 'user/message', data: {} } }], 100, true),
    okValue([null], 100, true)
  ];
  for (const response of freshBad) {
    const { api, calls } = autoFixture(Hub, () => response);
    assert.equal(await api.readPlanPage(SESSION, HOST), undefined,
      'malformed first page must return undefined: ' + JSON.stringify(response));
    assert.equal(calls.length, 1);
  }

  // Malformed subsequent pages: cursor drift, overlapping/out-of-range seq, bad shape.
  const olderBad = [
    okValue(page2Records, 99, false),
    okValue(page2Records, 101, false),
    okValue([ev(70, 'user/message', {}), ev(71, 'user/message', {})], 100, false),
    okValue([ev(71, 'user/message', {})], 100, true),
    okValue([], 100, true),
    { ok: true, value: { records: page2Records, cursor: 100 } },
    { ok: true, value: { records: page2Records, hasMore: false } },
    okValue([{ type: 'snapshot', event: { seq: 70, time: T0 + 70, type: 'user/message', data: {} } }], 100, false),
    okValue([{ type: 'event', event: { seq: 70, time: T0 + 70, type: 'user/message', data: {} } },
      { type: 'event', event: { seq: 69, time: T0 + 69, type: 'user/message', data: {} } }], 100, false)
  ];
  for (const response of olderBad) {
    const { api, calls } = autoFixture(Hub, () => response);
    assert.equal(await api.readPlanPage(SESSION, HOST, 100, 71), undefined,
      'malformed older page must return undefined: ' + JSON.stringify(response));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].endpoint, 'session/page');
  }
}

assert.equal(hub.match(/^  async readPlanPage\(/gm)?.length, 1);
for (const name of ['SessionPlanEntry', 'SessionPlanPage']) {
  assert.equal(hub.match(new RegExp('^export interface ' + name + ' ', 'gm'))?.length, 1);
  assert.equal(entry.split(name).length, 2);
}
// Exercise the same paging loop the phone uses, including empty spans and late responses.
async function verifyPlanList() {
  const component = read('phone/src/main/ets/mobile/MobilePlanHistory.ets');
  const body = component.slice(component.indexOf('const PLAN_EMPTY_SKIP_LIMIT'), component.indexOf('  @Builder'))
    .replace('@Component','').replace('export struct','class')
    .replace(/@(?:Link|Prop|State|Watch\('[^']+'\)) /g,'');
  const calls = [];
  const responses = [];
  const client = {
    snapshot: () => ({ selectedSessionId: SESSION, trajectory: [
      {callId:'b',toolName:'exit_plan_mode',submittedPlanTitle:'同名',submittedPlanMarkdown:'正文92',status:'已批准'},
      {callId:'a',toolName:'exit_plan_mode',submittedPlanTitle:'同名',submittedPlanMarkdown:'正文55',status:'已修改'},
      {callId:'a',toolName:'exit_plan_mode',submittedPlanTitle:'同名',submittedPlanMarkdown:'正文92',status:'错配'},
      {callId:'a',toolName:'exit_plan_mode',internal:true,submittedPlanTitle:'同名',submittedPlanMarkdown:'正文55',status:'内部'}
    ] }),
    terminalHostRevision: () => HOST,
    readPlanPage(...args) { calls.push(args); return responses.shift(); }
  };
  const ui = runInNewContext(stripTypeScriptTypes(body+'} new MobilePlanHistory()'), {
    SessionHub: { shared: () => client }, formatDate:()=> 'date', formatClock:()=> 'time'
  });
  const plan = (callId,seq) => ({callId, title:'同名', markdown:'正文'+seq, seq,time:seq});
  const page = (beforeSeq,plans=[],hasMore=true) => ({throughSeq:100,beforeSeq,plans,hasMore});
  Object.assign(ui,{active:true,mounted:true,host:HOST,sessionId:SESSION,page:''});
  ui.planStatus = item=>item.status;
  responses.push(page(90,[plan('b',92)]),page(80),page(70),page(60),undefined,
    page(50,[plan('b',59),plan('a',55)]),page(41,[],false));
  await ui.loadMore();
  assert.equal(calls.length,1);
  await ui.loadMore();
  assert.equal(calls.length,4);
  assert.equal(ui.skipped,true);
  await ui.loadMore();
  assert.equal(ui.failed,true);
  assert.equal(ui.plans.length,1);
  await ui.loadMore();
  assert.deepEqual(calls.at(-1),[SESSION,HOST,100,60]);
  assert.deepEqual(plain(ui.plans).map(x=>x.markdown),['正文92','正文55']);
  await ui.loadMore();
  assert.equal(ui.hasMore,false);
  assert.equal(ui.dateLabel(ui.plans[0]),'已批准  ·  date  time');
  assert.equal(ui.dateLabel(ui.plans[1]),'已修改  ·  date  time');
  assert.equal(ui.dateLabel(plan('unknown',12)),'date  time');
  ui.openPlan(ui.plans[1]);
  assert.equal(ui.page,'planDocument');
  assert.equal(ui.selected.markdown,'正文55');
  const late=Promise.withResolvers();
  ui.hasMore=true;
  responses.push(late.promise);
  const pending=ui.loadMore();
  ui.aboutToDisappear();
  late.resolve(page(30,[plan('old',35)]));
  await pending;
  assert.equal(ui.plans.length,2);
}
await verifyPlanList();
await verify();

if (process.argv.includes('--self-test')) {
  const mutations = [
    ['plan page maxMessages changed', 'hub', "'maxMessages': 30", "'maxMessages': 31"],
    ['fresh page skips session/events cursor endpoint', 'hub',
      '? compactionSummaryEndpoint(sessionPageEndpoint()) : sessionPageEndpoint();',
      '? sessionPageEndpoint() : sessionPageEndpoint();'],
    ['older page throughSeq not fixed', 'hub',
      "request['throughSeq'] = throughSeq;", "request['throughSeq'] = -1;"],
    ['older page beforeSeq sent wrong', 'hub',
      "request['beforeSeq'] = beforeSeq;", "request['beforeSeq'] = throughSeq;"],
    ['plan callId dedupe removed', 'hub',
      'if (seen.has(entry.callId)) {\n          continue;\n        }',
      'if (false) {\n          continue;\n        }'],
    ['plans no longer newest first', 'hub',
      'for (let i = collected.length - 1; i >= 0; i--) {',
      'for (let i = 0; i < collected.length; i++) {'],
    ['host precheck dropped', 'hub',
      'if (this.unaryReady !== true || this.hostRevision !== host ||',
      'if (this.unaryReady !== true || false ||'],
    ['stale post-await guard dropped', 'hub',
      'this.selectedSessionId !== sessionId || this.hostRevision !== host ||\n        this.mobileHostId !== hostId',
      'false || false ||\n        false'],
    ['older page cursor drift accepted', 'hub',
      'if (!fresh && cursor !== throughSeq) {\n        return undefined;\n      }',
      'if (false) {\n        return undefined;\n      }'],
    ['older page overlap accepted', 'hub',
      'if (!fresh && beforeSeq >= 0 && seq >= beforeSeq) {\n          return undefined;\n        }',
      'if (false) {\n          return undefined;\n        }'],
    ['non-event record accepted', 'hub',
      "if (getString(record, 'type') !== 'event') {\n          return undefined;\n        }",
      'if (false) {\n          return undefined;\n        }'],
    ['submittedPlanOf data dropped', 'hub',
      "submittedPlanOf(eventType, getRecord(event, 'data'))",
      'submittedPlanOf(eventType, undefined)'],
    ['hasMore zero oldest guard dropped', 'hub',
      'if (hasMore && oldestSeq <= 0) {\n        return undefined;\n      }',
      'if (false) {\n        return undefined;\n      }'],
    ['appstate type export dropped', 'entry',
      "export type { SessionPlanEntry, SessionPlanPage } from './store/SessionHub';",
      "export type { SessionPlanEntry } from './store/SessionHub';"],
    ['SessionPlanEntry markdown contract changed', 'hub',
      '  markdown: string;\n  seq: number;\n  time: number;\n}\n\n/** 只读历史计划分页：当前页计划',
      '  markdown?: string;\n  seq: number;\n  time: number;\n}\n\n/** 只读历史计划分页：当前页计划']
  ];
  for (const [name, target, from, to] of mutations) {
    const source = target === 'hub' ? hub : entry;
    assert.ok(source.includes(from), 'mutation anchor missing: ' + name);
    const mutated = source.replace(from, to);
    assert.notEqual(mutated, source, 'mutation no-op: ' + name);
    const args = target === 'hub'
      ? [mutated, wire, compaction, json, entry]
      : [hub, wire, compaction, json, mutated];
    await assert.rejects(verify(...args), { name: 'AssertionError' }, name);
  }
  console.log('plan-history self-test ok (' + mutations.length + ' mutations)');
}
console.log('mobile plan history replay ok');
