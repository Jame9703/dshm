#!/usr/bin/env node
/** Replay SessionHub.readPlanPage plan-history paging contract in a Node VM; no build, network or device. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const hub = read('appstate/src/main/ets/store/SessionHub.ets');
const shell = read('phone/src/main/ets/mobile/MobileShell.ets');
const searchPanel = read('phone/src/main/ets/mobile/MobileMessageSearch.ets');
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

function tryMemberMethod(source, name) {
  const lines = source.split('\n');
  const head = new RegExp('^  (?:private |public )?(?:async )?' + name + '\\(');
  const start = lines.findIndex(line => head.test(line));
  if (start < 0) { return undefined; }
  if (lines[start].includes('{') && lines[start].trimEnd().endsWith('}')) { return lines[start]; }
  let end = start + 1;
  while (end < lines.length && lines[end] !== '  }') { end++; }
  if (end >= lines.length) { return undefined; }
  return lines.slice(start, end + 1).join('\n');
}

function memberMethod(source, name) {
  const found = tryMemberMethod(source, name);
  assert.ok(found, 'missing method ' + name);
  return found;
}

function compileClassMethods(source, roots) {
  const codes = new Map();
  const queue = roots.map(name => ({ name, required: true }));
  while (queue.length > 0) {
    const item = queue.shift();
    if (codes.has(item.name)) { continue; }
    const code = tryMemberMethod(source, item.name);
    if (!code) {
      if (item.required) { assert.fail('missing method ' + item.name); }
      continue;
    }
    codes.set(item.name, code);
    for (const match of code.matchAll(/this\.([A-Za-z_$][\w$]*)\s*\(/g)) {
      if (!codes.has(match[1])) { queue.push({ name: match[1], required: false }); }
    }
  }
  return runInNewContext(stripTypeScriptTypes('class Component {\n' + [...codes.values()].join('\n') +
    '\n}\nComponent'), { clearTimeout() {} });
}

function guardBefore(text, marker) {
  const index = text.indexOf(marker);
  assert.ok(index >= 0, 'missing marker ' + marker);
  const pattern = /\bif\s*\(/g;
  let last = -1, match;
  while ((match = pattern.exec(text)) !== null && match.index < index) {
    last = match.index + match[0].lastIndexOf('(');
  }
  assert.ok(last >= 0, 'missing guard before ' + marker);
  let depth = 0, quote = '', end = -1;
  for (let i = last; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\') { i++; continue; }
      if (ch === quote) { quote = ''; }
      continue;
    }
    if (ch === "'" || ch === '"') { quote = ch; continue; }
    if (ch === '(') { depth++; }
    else if (ch === ')') {
      depth--;
      if (depth === 0) { end = i; break; }
    }
  }
  assert.ok(end > last, 'unterminated guard before ' + marker);
  assert.match(text.slice(end + 1), /^\s*\{/, 'guard must open a block before ' + marker);
  return text.slice(last + 1, end).trim();
}

function verifyPlanHistoryMenu(shellSource = shell, panelSource = searchPanel) {
  assert.match(panelSource, /@Prop(?:\s+@Watch\([^)]*\))?\s+historyOnly\s*:\s*boolean\s*=\s*false;/,
    'MobileMessageSearch 应声明 historyOnly Prop');
  const menu = memberMethod(shellSource, 'detailTitleBarContent');
  const entryAt = menu.indexOf('this.openMessageSearch(true)');
  assert.ok(entryAt >= 0, '右上更多菜单历史计划入口应调用 openMessageSearch(true)');
  assert.equal(menu.match(/this\.openMessageSearch\(true\)/g).length, 1, '历史计划菜单入口应唯一');
  const entryLead = menu.slice(Math.max(0, entryAt - 600), entryAt);
  assert.match(entryLead, /label:\s*\$r\([^)]+\),[\s\S]*action:\s*\(\):\s*void\s*=>\s*\{[\s\S]*$/,
    '历史计划入口应作为带标签的菜单项动作打开搜索');
  const callAt = shellSource.indexOf('MobileMessageSearch({');
  assert.ok(callAt >= 0, '找不到 MobileMessageSearch 渲染调用');
  const wiring = shellSource.slice(callAt, callAt + 3500);
  const historyProp = wiring.match(/\bhistoryOnly:\s*([^\n,]+)/);
  assert.ok(historyProp, 'MobileShell 应传入 MobileMessageSearch 的 historyOnly Prop');
  assert.match(historyProp[1], /this\.searchPlansOnly/, 'historyOnly 应绑定 searchPlansOnly');

  const openSearch = memberMethod(shellSource, 'openMessageSearch');
  const Shell = runInNewContext(stripTypeScriptTypes('class Shell {\n' + openSearch + '\n}\nShell'), {});
  const ui = Object.assign(new Shell(), {
    connectBusy: false, activeHostId: 'H', composerHost: 'H', sending: false, attachBusy: false,
    detailOpen: true, notice: '旧提示', searchPlansOnly: false,
    composerKey: 'S|H|1', connectGeneration: 2, composerSession: 'S', sessionCurrent: true,
    cancelled: 0, sheets: [],
    cancelSessionSearchTimers() { this.cancelled++; },
    messageSessionCurrent() { return this.sessionCurrent; },
    showSheet(name) { this.sheets.push(name); }
  });
  ui.sessionCurrent = false;
  ui.openMessageSearch(true);
  assert.equal(ui.sheets.length, 0, '非当前会话时不得打开独立历史计划');
  assert.equal(ui.searchPlansOnly, false);
  assert.equal(ui.cancelled, 0);
  ui.sessionCurrent = true;
  ui.openMessageSearch(true);
  assert.equal(ui.searchPlansOnly, true, '历史计划入口应启用 searchPlansOnly');
  assert.equal(ui.notice, '');
  assert.equal(ui.cancelled, 1);
  assert.deepEqual(ui.sheets, ['messageSearch']);
  ui.openMessageSearch();
  assert.equal(ui.searchPlansOnly, false, '普通搜索入口应退出独立历史计划模式');
  assert.equal(ui.sheets.length, 2);
  ui.openMessageSearch(false);
  assert.equal(ui.searchPlansOnly, false);
  ui.connectBusy = true;
  ui.openMessageSearch(true);
  assert.equal(ui.sheets.length, 3, '不可交互时不得打开搜索浮窗');

  const buildAt = panelSource.indexOf('  build()');
  assert.ok(buildAt >= 0, '找不到 MobileMessageSearch build');
  const buildText = panelSource.slice(buildAt);
  const historyCondition = guardBefore(buildText, 'MobilePlanHistory({');
  const tabsCondition = guardBefore(buildText, 'this.ScopeTab(');
  const conditionRoots = new Set();
  for (const condition of [historyCondition, tabsCondition]) {
    for (const match of condition.matchAll(/this\.([A-Za-z_$][\w$]*)\s*\(/g)) { conditionRoots.add(match[1]); }
  }
  const Search = compileClassMethods(panelSource, ['reset', 'showPlans', 'setScope', ...conditionRoots]);
  const passed = (condition, context) =>
    runInNewContext('(function(){ return (' + condition + '); })', {}).call(context);
  const resetSearch = (currentConversation, historyOnly) => {
    let focused = 0;
    const instance = Object.assign(new Search(), {
      currentConversation, historyOnly, page: '',
      owner: 'O', active: true, archivedOnly: false, seedQuery: '',
      planTitle: '旧标题', planHeight: 88, plans: false, localOnly: false, noIndex: false,
      query: '旧查询', hits: [{ id: 'old' }], more: true, phase: 'ready',
      pageStartIndex: 1, pageStartOffset: 2, nextIndex: 3, nextOffset: 4,
      pageStack: [{ index: 0, offset: 0 }], cacheIndex: 0, cacheId: 'a', cacheSource: 'b', cacheMasked: 'c',
      generation: 4, timer: -1, mounted: true, host: 7, selected: 'S',
      hub: { terminalHostRevision: () => 7, snapshot: () => ({ selectedSessionId: 'S' }) },
      getUIContext: () => ({ getFocusController: () => ({ clearFocus() { focused++; } }) })
    });
    instance.reset();
    instance.focused = () => focused;
    return instance;
  };

  const historyInChat = resetSearch(true, true);
  assert.equal(passed(historyCondition, historyInChat), true, '独立历史计划模式在对话内应直接显示历史计划');
  assert.equal(passed(tabsCondition, historyInChat), false, '独立历史计划模式应隐藏 ScopeTab');
  assert.equal(historyInChat.query, '');
  assert.equal(historyInChat.hits.length, 0);
  assert.equal(historyInChat.page, '');
  assert.equal(historyInChat.planTitle, '');
  assert.equal(historyInChat.planHeight, 0);
  historyInChat.showPlans();
  assert.equal(historyInChat.plans, true);
  historyInChat.setScope(false);
  assert.equal(historyInChat.plans, true, '独立历史计划模式不能切回消息搜索');
  assert.equal(historyInChat.localOnly, true, '独立历史计划模式不能切换搜索范围');

  const normalInChat = resetSearch(true, false);
  assert.equal(passed(historyCondition, normalInChat), false, '普通搜索模式不得自动进入历史计划');
  assert.equal(passed(tabsCondition, normalInChat), true, '普通对话搜索应保留 ScopeTab');
  normalInChat.showPlans();
  assert.equal(passed(historyCondition, normalInChat), true, '普通模式仍可手动切换到计划标签');
  assert.equal(normalInChat.plans, true);
  normalInChat.setScope(true);
  assert.equal(normalInChat.plans, false, '普通模式可从计划标签切回对话搜索');
  normalInChat.page = 'planDocument';
  assert.equal(passed(tabsCondition, normalInChat), false, '计划文档页应隐藏 ScopeTab');

  const historyOutside = resetSearch(false, true);
  assert.equal(passed(historyCondition, historyOutside), false, '独立历史计划模式只在对话内生效');
  assert.equal(passed(tabsCondition, historyOutside), false, '对话外不应显示 ScopeTab');
  assert.equal(historyOutside.localOnly, false);

  historyInChat.historyOnly = false;
  historyInChat.reset();
  assert.equal(passed(historyCondition, historyInChat), false, '退出独立历史计划模式后恢复普通搜索');
  assert.equal(passed(tabsCondition, historyInChat), true, '退出独立历史计划模式后恢复 ScopeTab');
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
    WeakMap, Map, Set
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
const APPROVED_TEXT = 'Plan approved — plan mode exited; carry out the plan starting with your next step.';
const DISMISSED_TEXT = 'The user dismissed the plan review to reply in their own words; plan mode remains active.';
const REVISION_TEXT = 'The user chose to keep planning; revise the plan and present it again.';
const planTurnCall = (seq, callId, markdown, turn, extra = {}) => ev(seq, 'tool/call', {
  name: 'exit_plan_mode', callId, arguments: JSON.stringify({ plan: markdown }), turn, ...extra
});
const planResult = (seq, callId, text, options = {}) => {
  const {
    turn = 1,
    omitTurn = false,
    role = 'tool',
    kind = 'tool',
    sourceCallId = callId,
    includeSourceCallId = true,
    includeToolCallId = true,
    toolCallId = callId,
    includeIsError = true,
    isError = false,
    content = [{ type: 'text', text }],
    omitContent = false,
    messageExtra = {},
    dataExtra = {}
  } = options;
  const source = { kind };
  if (includeSourceCallId) { source.callId = sourceCallId; }
  const message = { role, source, ...messageExtra };
  if (!omitContent) { message.content = content; }
  if (includeToolCallId) { message.toolCallId = toolCallId; }
  if (includeIsError) { message.isError = isError; }
  const data = { message, ...dataExtra };
  if (!omitTurn) { data.turn = turn; }
  return ev(seq, 'tool/result', data);
};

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
  assert.match(method, /async readPlanPage\(sessionId: string, host: number, throughSeq: number = -1,[\s\S]*?beforeSeq: number = -1, newer\?: SessionPlanPage, onFailure\?: \(reason: string\) => void\): Promise<SessionPlanPage \| undefined>/);
  assert.doesNotMatch(method, /record\(|notify\(|trajectoryList\s*=/);
  assert.match(indexSource, /export type \{[^}]*\bSessionPlanEntry\b[^}]*\} from '\.\/store\/SessionHub';/);
  assert.match(indexSource, /export type \{[^}]*\bSessionPlanPage\b[^}]*\} from '\.\/store\/SessionHub';/);
  const entryBlock = service.match(/export interface SessionPlanEntry \{[\s\S]*?^\}/m);
  const pageBlock = service.match(/export interface SessionPlanPage \{[\s\S]*?^\}/m);
  assert.ok(entryBlock, 'missing SessionPlanEntry interface');
  assert.ok(pageBlock, 'missing SessionPlanPage interface');
  for (const field of ['review?: string;', 'callId: string;', 'title: string;', 'markdown: string;', 'seq: number;', 'time: number;']) {
    assert.ok(entryBlock[0].includes(field), 'SessionPlanEntry missing ' + field);
  }
  for (const field of ['plans: SessionPlanEntry[];', 'throughSeq: number;', 'beforeSeq: number;', 'hasMore: boolean;']) {
    assert.ok(pageBlock[0].includes(field), 'SessionPlanPage missing ' + field);
  }
  const { Hub } = compile(service, wireSource, compactionSource, jsonSource);

  for (const [code,expected] of [['session/not-found','missing'],['gateway/carrier-lost','offline'],
    ['gateway/peer-disposed','offline'],['gateway/method-unavailable','unsupported'],['unrecognized','failed']]) {
    const {api}=autoFixture(Hub,()=>({ok:false,error:{code,message:'do not expose internal diagnostics'}}));
    const reasons=[];
    assert.equal(await api.readPlanPage(SESSION,HOST,-1,-1,undefined,r=>reasons.push(r)),undefined);
    assert.deepEqual(reasons,[expected]);
  }
  {
    const {api,calls}=autoFixture(Hub,()=>okValue(page1Records,100,true));
    const p=await api.readPlanPage(SESSION,HOST);
    api.followEpoch++;
    let actual='';
    assert.equal(await api.readPlanPage(SESSION,HOST,p.throughSeq,p.beforeSeq,p,r=>actual=r),undefined);
    assert.equal(actual,'expired');
    assert.equal(calls.length,1);
    api.unaryReady=false;
    assert.equal(await api.readPlanPage(SESSION,HOST,-1,-1,undefined,r=>actual=r),undefined);
    assert.equal(actual,'offline');
    assert.equal(await api.readPlanPage('',HOST,-1,-1,undefined,r=>actual=r),undefined);
    assert.equal(actual,'invalid');
  }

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

  // In-page plan review: only a same-page earlier top-level tool/call exit_plan_mode
  // with callId + positive integer turn and a following strictly matching tool/result.
  const readPlanRecords = async records => {
    const cursor = records.reduce((max, record) => Math.max(max, record.event.seq), 0);
    const { api } = autoFixture(Hub, () => okValue(records, cursor, false));
    const page = await api.readPlanPage(SESSION, HOST);
    assert.ok(page, 'review fixture page must load');
    return page;
  };
  const reviewOf = (page, callId) => {
    const entry = page.plans.find(plan => plan.callId === callId);
    assert.ok(entry, 'missing plan entry ' + callId);
    return entry.review;
  };

  // Same-title versions keep separate callId-bound reviews; approved/revision/discussed/undefined.
  {
    const page = await readPlanRecords([
      planTurnCall(1, 'rev-approved', '# 同名计划\n\n批准版本', 1),
      planResult(2, 'rev-approved', APPROVED_TEXT, { turn: 1 }),
      planTurnCall(3, 'rev-discussed', '# 同名计划\n\n结束版本', 1),
      planResult(4, 'rev-discussed', DISMISSED_TEXT, { turn: 1, includeToolCallId: false }),
      planTurnCall(5, 'rev-revision', '# 同名计划\n\n修改版本', 2),
      planResult(6, 'rev-revision', 'Error: ' + REVISION_TEXT, { turn: 2, isError: true }),
      planTurnCall(7, 'rev-feedback', '# 同名计划\n\n反馈版本', 2),
      planResult(8, 'rev-feedback', 'The user chose to keep planning; their feedback: 调整步骤',
        { turn: 2, isError: true }),
      planTurnCall(9, 'rev-missing', '# 同名计划\n\n缺结果版本', 3)
    ]);
    assert.equal(page.plans.length, 5);
    assert.deepEqual(Array.from(page.plans, plan => [plan.callId, plan.review]), [
      ['rev-missing', undefined],
      ['rev-feedback', 'revision'],
      ['rev-revision', 'kept'],
      ['rev-discussed', 'discussed'],
      ['rev-approved', 'approved']
    ]);
    assert.equal(new Set(page.plans.map(plan => plan.title)).size, 1, '同名版本都保留标题');
    assert.equal(new Set(page.plans.map(plan => plan.markdown)).size, 5, '同名版本不得串审核');
  }

  // Cross-turn and cross-call results must not backfill another call.
  {
    const crossTurn = await readPlanRecords([
      planTurnCall(11, 'cross-turn', '# 跨轮', 1),
      planResult(12, 'cross-turn', APPROVED_TEXT, { turn: 2 })
    ]);
    assert.equal(reviewOf(crossTurn, 'cross-turn'), undefined, 'cross-turn result must not backfill');
    const crossCall = await readPlanRecords([
      planTurnCall(21, 'cross-a', '# 跨调用 A', 1),
      planTurnCall(22, 'cross-b', '# 跨调用 B', 1),
      planResult(23, 'cross-b', APPROVED_TEXT, { turn: 1 }),
      planTurnCall(24, 'cross-c', '# 跨调用 C', 1),
      planResult(25, 'cross-c', APPROVED_TEXT, { turn: 1, sourceCallId: 'call-other' }),
      planTurnCall(26, 'cross-d', '# 跨调用 D', 1),
      planResult(27, 'cross-d', APPROVED_TEXT, { turn: 1, toolCallId: 'call-other' })
    ]);
    assert.equal(reviewOf(crossCall, 'cross-a'), undefined, '相邻调用不得吞别调用结果');
    assert.equal(reviewOf(crossCall, 'cross-b'), 'approved');
    assert.equal(reviewOf(crossCall, 'cross-c'), undefined, '未知 source.callId 不得回填');
    assert.equal(reviewOf(crossCall, 'cross-d'), undefined, 'toolCallId 不一致不得回填');
  }

  // Out-of-order result before call and missing result stay undefined.
  {
    const page = await readPlanRecords([
      planResult(31, 'out-of-order', APPROVED_TEXT, { turn: 1 }),
      planTurnCall(32, 'out-of-order', '# 乱序', 1),
      planTurnCall(33, 'no-result', '# 缺结果', 1)
    ]);
    assert.equal(reviewOf(page, 'out-of-order'), undefined, '先到的结果不得回填');
    assert.equal(reviewOf(page, 'no-result'), undefined, '缺结果保持 undefined');
  }

  // Nested calls, nested results and PTC dispatch plans are not top-level tool/call.
  {
    const page = await readPlanRecords([
      planTurnCall(41, 'nested-call', '# 嵌套调用', 1, { parentCallId: 'parent' }),
      planResult(42, 'nested-call', APPROVED_TEXT, { turn: 1 }),
      planTurnCall(43, 'nested-result', '# 嵌套结果', 1),
      planResult(44, 'nested-result', APPROVED_TEXT, { turn: 1, dataExtra: { parentCallId: 'parent' } }),
      ptcStart(45, 'ptc-plan', '# PTC 审核计划'),
      planResult(46, 'ptc-plan', APPROVED_TEXT, { turn: 1 }),
      planTurnCall(47, 'top-level', '# 顶级', 1),
      planResult(48, 'top-level', APPROVED_TEXT, { turn: 1 })
    ]);
    assert.equal(reviewOf(page, 'nested-call'), undefined, '嵌套调用不得参与页内审核');
    assert.equal(reviewOf(page, 'nested-result'), undefined, '嵌套结果不得回填');
    assert.equal(reviewOf(page, 'ptc-plan'), undefined, 'PTC 计划不得参与顶级审核');
    assert.equal(reviewOf(page, 'top-level'), 'approved', '顶级配对仍应回填');
  }

  // Failed/success-mismatched/fake approvals and non-standard revision text stay undefined.
  {
    const page = await readPlanRecords([
      planTurnCall(45, 'conflicting', '# 结果与错误码冲突', 1),
      planResult(46, 'conflicting', REVISION_TEXT,
        { turn: 1, isError: true, dataExtra: { error: {code:'PLAN_REVIEW_INTERRUPTED'} } }),
      planTurnCall(47, 'confirmed', '# 有错误码的修改意见', 1),
      planResult(48, 'confirmed', REVISION_TEXT,
        { turn: 1, isError: true, dataExtra: { error: {code:'PLAN_REVISION_REQUESTED'} } }),
      planTurnCall(51, 'failed-approved', '# 失败伪批准', 1),
      planResult(52, 'failed-approved', APPROVED_TEXT, { turn: 1, isError: true }),
      planTurnCall(53, 'failed-discussed', '# 失败伪结束', 1),
      planResult(54, 'failed-discussed', DISMISSED_TEXT, { turn: 1, isError: true }),
      planTurnCall(55, 'missing-flag', '# 缺少失败标志', 1),
      planResult(56, 'missing-flag', APPROVED_TEXT, { turn: 1, includeIsError: false }),
      planTurnCall(57, 'error-meta', '# 错误元数据', 1),
      planResult(58, 'error-meta', APPROVED_TEXT,
        { turn: 1, isError: false, dataExtra: { error: { code: 'PLAN_REVIEW_INTERRUPTED' } } }),
      planTurnCall(59, 'failed-revision', '# 失败修改', 1),
      planResult(60, 'failed-revision', REVISION_TEXT, { turn: 1, isError: true }),
      planTurnCall(61, 'success-revision', '# 成功伪修改', 1),
      planResult(62, 'success-revision', REVISION_TEXT, { turn: 1, isError: false }),
      planTurnCall(63, 'short-revision', '# 非标准修改', 1),
      planResult(64, 'short-revision', 'Error: The user chose to keep planning.', { turn: 1, isError: true })
    ]);
    for (const callId of ['failed-approved', 'failed-discussed', 'missing-flag', 'error-meta',
      'success-revision', 'short-revision']) {
      assert.equal(reviewOf(page, callId), undefined, '失败或非标准结果不得回填: ' + callId);
    }
    assert.equal(reviewOf(page, 'failed-revision'), 'kept');
    assert.equal(reviewOf(page, 'confirmed'), 'kept');
    assert.equal(reviewOf(page, 'conflicting'), undefined);
  }

  // Call turn must be a positive safe integer and result turn must match it.
  {
    const page = await readPlanRecords([
      planTurnCall(71, 'turn-zero', '# 零轮', 0),
      planResult(72, 'turn-zero', APPROVED_TEXT, { turn: 0 }),
      planTurnCall(73, 'turn-negative', '# 负轮', -1),
      planResult(74, 'turn-negative', APPROVED_TEXT, { turn: -1 }),
      planTurnCall(75, 'turn-fraction', '# 小数轮', 1.5),
      planResult(76, 'turn-fraction', APPROVED_TEXT, { turn: 1.5 }),
      ev(77, 'tool/call', {
        name: 'exit_plan_mode', callId: 'turn-missing', arguments: JSON.stringify({ plan: '# 缺轮' })
      }),
      planResult(78, 'turn-missing', APPROVED_TEXT, { turn: 1 }),
      ev(79, 'tool/call', {
        name: 'exit_plan_mode', callId: 'turn-string', arguments: JSON.stringify({ plan: '# 字符串轮' }),
        turn: '1'
      }),
      planResult(80, 'turn-string', APPROVED_TEXT, { turn: 1 }),
      planTurnCall(81, 'ok-after-bad-turn', '# 正常轮', 1),
      planResult(82, 'ok-after-bad-turn', APPROVED_TEXT, { turn: 1 })
    ]);
    for (const callId of ['turn-zero', 'turn-negative', 'turn-fraction', 'turn-missing', 'turn-string']) {
      assert.equal(reviewOf(page, callId), undefined, '非法调用轮次不得回填: ' + callId);
    }
    assert.equal(reviewOf(page, 'ok-after-bad-turn'), 'approved');
  }

  // Message role/source/toolCallId/content must match the strict result shape.
  {
    const page = await readPlanRecords([
      planTurnCall(91, 'bad-role', '# 角色错误', 1),
      planResult(92, 'bad-role', APPROVED_TEXT, { turn: 1, role: 'assistant' }),
      planTurnCall(93, 'bad-kind', '# 来源错误', 1),
      planResult(94, 'bad-kind', APPROVED_TEXT, { turn: 1, kind: 'user' }),
      planTurnCall(95, 'missing-source-id', '# 缺来源ID', 1),
      planResult(96, 'missing-source-id', APPROVED_TEXT, { turn: 1, includeSourceCallId: false }),
      planTurnCall(97, 'missing-content', '# 缺内容', 1),
      planResult(98, 'missing-content', '', { turn: 1, omitContent: true }),
      planTurnCall(99, 'empty-content', '# 空内容', 1),
      planResult(100, 'empty-content', '', { turn: 1, content: [] }),
      planTurnCall(101, 'two-blocks', '# 双文本块', 1),
      planResult(102, 'two-blocks', '', {
        turn: 1, content: [{ type: 'text', text: APPROVED_TEXT }, { type: 'text', text: 'extra' }]
      }),
      planTurnCall(103, 'non-text', '# 非文本块', 1),
      planResult(104, 'non-text', '', { turn: 1, content: [{ type: 'json', text: APPROVED_TEXT }] }),
      planTurnCall(105, 'padded-text', '# 多余空白', 1),
      planResult(106, 'padded-text', APPROVED_TEXT + '\n', { turn: 1 }),
      planTurnCall(107, 'wrong-text', '# 错误文案', 1),
      planResult(108, 'wrong-text', 'Plan approved', { turn: 1 }),
      planTurnCall(109, 'data-call-mismatch', '# 回执调用ID错', 1),
      planResult(110, 'data-call-mismatch', APPROVED_TEXT, { turn: 1, dataExtra: { callId: 'other' } }),
      planTurnCall(111, 'missing-turn-result', '# 缺结果轮', 1),
      planResult(112, 'missing-turn-result', APPROVED_TEXT, { turn: 1, omitTurn: true }),
      planTurnCall(113, 'valid-after-bad', '# 后续正常', 1),
      planResult(114, 'valid-after-bad', APPROVED_TEXT, { turn: 1 })
    ]);
    for (const callId of ['bad-role', 'bad-kind', 'missing-source-id', 'missing-content',
      'empty-content', 'two-blocks', 'non-text', 'padded-text', 'wrong-text',
      'data-call-mismatch', 'missing-turn-result']) {
      assert.equal(reviewOf(page, callId), undefined, '畸形回执不得回填: ' + callId);
    }
    assert.equal(reviewOf(page, 'valid-after-bad'), 'approved');
  }

  // Same-page only: a result on a newer page must not backfill a call on an older page.
  {
    const olderRecords = [
      planTurnCall(11, 'cross-page', '# 跨页计划', 1)
    ];
    const newerRecords = [
      planResult(21, 'cross-page', APPROVED_TEXT, { turn: 1 })
    ];
    const { api, calls } = autoFixture(Hub, (endpoint) => {
      if (endpoint === 'session/events') {
        return okValue(newerRecords, 30, true);
      }
      return okValue(olderRecords, 30, false);
    });
    const first = await api.readPlanPage(SESSION, HOST);
    assert.ok(first);
    assert.equal(first.plans.length, 0, '结果页没有计划调用');
    const second = await api.readPlanPage(SESSION, HOST, first.throughSeq, first.beforeSeq);
    assert.ok(second);
    assert.equal(reviewOf(second, 'cross-page'), undefined, '跨页回执不得回填');
    assert.equal(calls.length, 2);
  }

  // Adjacent pages: fifth argument must be the exact previous page object; four args never backfill.
  {
    const newerRecords = [userEv(71), planResult(80, 'boundary', APPROVED_TEXT, { turn: 1 })];
    const olderRecords = [planTurnCall(60, 'boundary', '# 边界计划', 1)];
    const setup = () => autoFixture(Hub, (endpoint) => endpoint === 'session/events'
      ? okValue(newerRecords, 100, true) : okValue(olderRecords, 100, false));
    {
      const { api } = setup();
      const first = await api.readPlanPage(SESSION, HOST);
      assert.ok(first);
      const second = await api.readPlanPage(SESSION, HOST, first.throughSeq, first.beforeSeq);
      assert.ok(second);
      assert.equal(reviewOf(second, 'boundary'), undefined, 'four args must not backfill across pages');
    }
    {
      const { api, calls } = setup();
      const first = await api.readPlanPage(SESSION, HOST);
      assert.ok(first);
      const second = await api.readPlanPage(SESSION, HOST, first.throughSeq, first.beforeSeq, first);
      assert.ok(second);
      assert.equal(reviewOf(second, 'boundary'), 'approved', 'adjacent page review must pair');
      assert.equal(calls.length, 2);
    }
  }

  // Multi-page chain: middle page can pair its call and still keep its own unpaired receipt for the next page.
  {
    const page1Records = [userEv(71), planResult(80, 'mid', APPROVED_TEXT, { turn: 1 })];
    const page2Records = [
      planResult(50, 'deep', 'Error: ' + REVISION_TEXT, { turn: 2, isError: true }),
      planTurnCall(60, 'mid', '# 中间页计划', 1)
    ];
    const page3Records = [planTurnCall(40, 'deep', '# 最旧计划', 2)];
    const { api } = autoFixture(Hub, (endpoint, args) => {
      if (endpoint === 'session/events') { return okValue(page1Records, 100, true); }
      if (args.request.beforeSeq === 71) { return okValue(page2Records, 100, true); }
      if (args.request.beforeSeq === 50) { return okValue(page3Records, 100, false); }
      return { ok: false, error: { code: 'unexpected' } };
    });
    const first = await api.readPlanPage(SESSION, HOST);
    assert.ok(first);
    const second = await api.readPlanPage(SESSION, HOST, first.throughSeq, first.beforeSeq, first);
    assert.ok(second);
    assert.equal(reviewOf(second, 'mid'), 'approved');
    assert.equal(await api.readPlanPage(SESSION, HOST, 100, 50, first), undefined,
      'non-adjacent newer page must reject');
    const third = await api.readPlanPage(SESSION, HOST, second.throughSeq, second.beforeSeq, second);
    assert.ok(third);
    assert.equal(reviewOf(third, 'deep'), 'kept');
  }

  // Newer page identity/context/continuity strict checks reject before any request.
  {
    const newerRecords = [userEv(71), planResult(80, 'x', APPROVED_TEXT, { turn: 1 })];
    const olderRecords = [planTurnCall(60, 'x', '# 计划', 1)];
    const setup = () => autoFixture(Hub, (endpoint) => endpoint === 'session/events'
      ? okValue(newerRecords, 100, true) : okValue(olderRecords, 100, false));
    {
      const { api, calls } = setup();
      const first = await api.readPlanPage(SESSION, HOST);
      assert.ok(first);
      assert.equal(await api.readPlanPage(SESSION, HOST, first.throughSeq, first.beforeSeq, { ...first }), undefined,
        'forged page object must reject');
      assert.equal(await api.readPlanPage(SESSION, HOST, first.throughSeq, first.beforeSeq - 1, first), undefined,
        'beforeSeq continuity must reject');
      assert.equal(await api.readPlanPage(SESSION, HOST, first.throughSeq - 1, first.beforeSeq, first), undefined,
        'throughSeq continuity must reject');
      assert.equal(await api.readPlanPage(SESSION, HOST, -1, -1, first), undefined,
        'fresh page must reject newer context');
      assert.equal(calls.length, 1, 'rejected newer context must not request');
    }
    for (const mutate of [
      api => { api.mobileHostId = 'H2'; },
      api => { api.activity = { tag: 'other' }; },
      api => { api.conn = { call() { throw new Error('replaced'); } }; },
      api => { api.followEpoch++; },
      api => { api.selectedSubagentParentId = 'P'; },
      api => { api.selectedSubagentMode = 'continuable'; }
    ]) {
      const { api, calls } = setup();
      const first = await api.readPlanPage(SESSION, HOST);
      assert.ok(first);
      mutate(api);
      assert.equal(await api.readPlanPage(SESSION, HOST, first.throughSeq, first.beforeSeq, first), undefined,
        'stale newer context must reject');
      assert.equal(calls.length, 1);
    }
    {
      const { api, calls } = autoFixture(Hub, (endpoint) => endpoint === 'session/events'
        ? okValue(newerRecords, 100, false) : okValue(olderRecords, 100, false));
      const first = await api.readPlanPage(SESSION, HOST);
      assert.ok(first);
      assert.equal(await api.readPlanPage(SESSION, HOST, first.throughSeq, first.beforeSeq, first), undefined,
        'exhausted newer page must reject');
      assert.equal(calls.length, 1);
    }
  }

  // Cross-page receipts: strict shape, callId/turn/seq, duplicate/conflict/malformed rejection.
  {
    const cross = async (newerTail, olderRecords) => {
      const newerRecords = [userEv(71), ...newerTail];
      const { api } = autoFixture(Hub, (endpoint) => endpoint === 'session/events'
        ? okValue(newerRecords, 100, true) : okValue(olderRecords, 100, false));
      const first = await api.readPlanPage(SESSION, HOST);
      assert.ok(first);
      const second = await api.readPlanPage(SESSION, HOST, first.throughSeq, first.beforeSeq, first);
      assert.ok(second, 'older page must still load');
      return reviewOf(second, 'x');
    };
    const older = [planTurnCall(60, 'x', '# 边界', 1)];
    const bad = [
      planResult(80, 'x', APPROVED_TEXT, { turn: 1, role: 'assistant' }),
      planResult(80, 'x', APPROVED_TEXT, { turn: 1, kind: 'user' }),
      planResult(80, 'x', APPROVED_TEXT, { turn: 1, toolCallId: 'other' }),
      planResult(80, 'x', APPROVED_TEXT, { turn: 1, content: [
        { type: 'text', text: APPROVED_TEXT }, { type: 'text', text: 'extra' }
      ] }),
      planResult(80, 'x', APPROVED_TEXT, { turn: 1, isError: true }),
      planResult(80, 'x', APPROVED_TEXT, { turn: 1, dataExtra: { error: { code: 'X' } } }),
      planResult(80, 'x', APPROVED_TEXT, { turn: 1, dataExtra: { parentCallId: 'p' } }),
      planResult(80, 'x', APPROVED_TEXT, { turn: 2 }),
      planResult(80, 'other', APPROVED_TEXT, { turn: 1 })
    ];
    for (const record of bad) {
      assert.equal(await cross([record], older), undefined, 'malformed/conflicting cross-page receipt must reject');
    }
    assert.equal(await cross([
      planResult(80, 'x', APPROVED_TEXT, { turn: 1 }),
      planResult(81, 'x', APPROVED_TEXT, { turn: 1 })
    ], older), undefined, 'duplicate cross-page receipts must reject');
    assert.equal(await cross([
      planResult(80, 'x', APPROVED_TEXT, { turn: 1 }),
      planResult(81, 'x', REVISION_TEXT, { turn: 1, isError: true })
    ], older), undefined, 'conflicting cross-page receipts must reject');
    assert.equal(await cross([
      planResult(80, 'x', APPROVED_TEXT, { turn: 1 }),
      planTurnCall(85, 'x', '# 新页同名', 2)
    ], older), undefined, 'receipt conflicting with newer page call must reject');
    assert.equal(await cross([planResult(80, 'x', APPROVED_TEXT, { turn: 1 })], [
      planTurnCall(60, 'x', '# 重复一', 1),
      planTurnCall(65, 'x', '# 重复二', 1)
    ]), undefined, 'duplicate old page calls must reject');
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
    unsubscribe(callback) { assert.equal(callback,ui.onProgress); },
    readPlanPage(...args) {
      calls.push(args);
      const next=responses.shift();
      if(typeof next==='string'){args[5](next);return undefined;}
      return next;
    }
  };
  const timers=[];
  const ui = runInNewContext(stripTypeScriptTypes(body+'} new MobilePlanHistory()'), {
    setTimeout:fn=>timers.push(fn),clearTimeout:()=>{},
    maskedDisplay:s=>s,ToolState: {RUNNING:'running',PENDING:'pending'}, SessionHub: { shared: () => client }, getContext:()=>({}), $r:key=>key, localized:(_,id)=>id, formatDate:()=> 'date', formatClock:()=> 'time'
  });
  const plan = (callId,seq) => ({callId, title:'同名', markdown:'正文'+seq, seq,time:seq});
  const page = (beforeSeq,plans=[],hasMore=true) => ({throughSeq:100,beforeSeq,plans,hasMore});
  const page90 = page(90,[plan('b',92)]);
  const page80 = page(80);
  const page70 = page(70);
  const page60 = page(60);
  const page50 = page(50,[plan('b',59),plan('a',55)]);
  const page41 = page(41,[],false);
  const expectCall = (index, throughSeq, beforeSeq, previous) => {
    const call = calls[index];
    assert.equal(call.length,6);
    assert.equal(typeof call[5],'function');
    assert.deepEqual(call.slice(0,4),[SESSION,HOST,throughSeq,beforeSeq]);
    assert.equal(call[4], previous,'only the exact previous page may be used, including retry');
  };
  Object.assign(ui,{active:true,mounted:true,host:HOST,sessionId:SESSION,page:''});
  ui.planStatus = item=>item.status;
  responses.push(page90,page80,page70,page60,undefined,page50,page41);
  await ui.loadMore();
  assert.equal(calls.length,1);
  expectCall(0,-1,-1,undefined);
  await ui.loadMore();
  assert.equal(calls.length,4);
  assert.equal(ui.skipped,true);
  expectCall(1,100,90,page90);
  expectCall(2,100,80,page80);
  expectCall(3,100,70,page70);
  await ui.loadMore();
  assert.equal(ui.failed,true);
  assert.equal(ui.plans.length,1);
  expectCall(4,100,60,page60);
  await ui.loadMore();
  expectCall(5,100,60,page60);
  assert.deepEqual(plain(ui.plans).map(x=>x.markdown),['正文92','正文55']);
  await ui.loadMore();
  expectCall(6,100,50,page50);
  assert.equal(ui.hasMore,false);
  assert.equal(ui.dateLabel(ui.plans[0]),'已批准  ·  date  time');
  assert.equal(ui.dateLabel(ui.plans[1]),'已修改  ·  date  time');
  assert.equal(ui.dateLabel(plan('unknown',12)),'date  time');
  assert.equal(ui.dateLabel({...plan('deep',9),review:'approved'}),'app.string.mobile_plan_approved  ·  date  time');
  assert.equal(ui.dateLabel({...plan('deep',9),review:'revision'}),'app.string.mobile_revision_requested  ·  date  time');
  assert.equal(ui.dateLabel({...plan('deep',9),review:'kept'}),'app.string.mobile_plan_kept  ·  date  time');
  assert.equal(ui.dateLabel({...ui.plans[0],review:'revision'}),'已批准  ·  date  time');
  ui.syncHeight();
  assert.equal(ui.newer,undefined);
  ui.filterPlans('正文92',false);
  ui.filterPlans('正文55',false);
  timers[1]();timers[0]();
  assert.equal(ui.filter,'正文55','late timer ignored');
  assert.deepEqual(plain(ui.shownPlans()).map(p=>p.callId),['a']);
  ui.openPlan(ui.plans[0]);
  assert.equal(ui.page,'','stale filtered row cannot open a plan');
  ui.filterPlans(' 正文55 ',true);
  assert.deepEqual(plain(ui.shownPlans()).map(p=>p.callId),['a']);
  ui.filterPlans('not in list',true);
  assert.equal(ui.shownPlans().length,0);
  assert.equal(ui.emptyLabel(),'app.string.mobile_plan_history_nomatch');
  ui.filterPlans('',true);
  assert.equal(ui.shownPlans().length,2);
  const waiting=plan('live',42);
  const item={toolName:'exit_plan_mode',callId:'live',submittedPlanTitle:waiting.title,
    submittedPlanMarkdown:waiting.markdown,status:'等待',toolState:'running'};
  ui.updateOutcomes([item],new Map([['live',{...waiting,review:'approved'}]]));
  assert.equal(ui.pendingPlans.size,0);
  ui.updateOutcomes([item],new Map([['live',waiting]]));
  assert.equal(ui.dateLabel(waiting),'等待  ·  date  time');
  const finished={...item,status:'已批准',toolState:'success'};
  ui.onProgress({selectedSessionId:'other',trajectory:[finished]});
  assert.equal(ui.dateLabel(waiting),'等待  ·  date  time');
  ui.onProgress({selectedSessionId:SESSION,trajectory:[finished]});
  assert.equal(ui.dateLabel(waiting),'已批准  ·  date  time');
  assert.equal(ui.pendingPlans.size,0);
  ui.measuredRowHeight(60.2);
  assert.equal(ui.rowsHeight(2),128);
  const withTabs = ui.planHeight;
  ui.historyOnly = true;
  ui.syncHeight();
  assert.ok(ui.planHeight > 0 && ui.planHeight < withTabs);
  ui.openPlan(ui.plans[1]);
  assert.equal(ui.page,'planDocument');
  assert.equal(ui.selected.markdown,'正文55');
  ui.page='';
  ui.hasMore=true;
  ui.newer=page50;
  ui.beforeSeq=50;
  ui.filterPlans('正文',true);
  const original=ui.plans;
  responses.push('expired','offline',page(93,[plan('fresh',95)]),page(80,[plan('next',85)],false));
  await ui.loadMore();
  assert.equal(ui.restart,true);
  assert.equal(ui.errorLabel(),'app.string.mobile_plan_history_expired');
  assert.equal(ui.plans,original);
  await ui.loadMore();
  expectCall(8,-1,-1,undefined);
  assert.equal(ui.plans,original);
  assert.equal(ui.failure,'offline');
  await ui.loadMore();
  expectCall(9,-1,-1,undefined);
  assert.equal(ui.restart,false);
  assert.deepEqual(plain(ui.shownPlans()).map(p=>p.callId),['fresh']);
  await ui.loadMore();
  assert.deepEqual(plain(ui.shownPlans()).map(p=>p.callId),['fresh','next']);
  assert.equal(ui.filter,'正文');
  ui.filterPlans('正文33',true);
  ui.hasMore=true;
  responses.push(page(70,[plan('another',72)]),page(60,[]),page(50,[plan('more',56)]),page(30,[plan('match',33)],false));
  const beforeSearch=calls.length;
  await ui.loadMore();
  assert.equal(calls.length-beforeSearch,3,'one request gesture scans at most three pages');
  assert.equal(ui.shownPlans().length,0);
  assert.equal(ui.emptyLabel(),'app.string.mobile_plan_history_more_matches');
  await ui.loadMore();
  assert.deepEqual(plain(ui.shownPlans()).map(p=>p.callId),['match']);
  assert.equal(ui.plans.length,5);
  ui.filterPlans('late',false);
  const late=Promise.withResolvers();
  ui.hasMore=true;
  responses.push(late.promise);
  const pending=ui.loadMore();
  ui.aboutToDisappear();
  late.resolve(page(30,[plan('old',35)]));
  await pending;
  timers.at(-1)();
  assert.equal(ui.filter,'正文33');
  assert.equal(ui.plans.length,5);
}
await verifyPlanList();
await verify();
verifyPlanHistoryMenu();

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
      "if (!fresh && cursor !== throughSeq) {\n        onFailure?.('expired');\n        return undefined;\n      }",
      'if (false) {\n        return undefined;\n      }'],
    ['older page overlap accepted', 'hub',
      'if (!fresh && beforeSeq >= 0 && seq >= beforeSeq) {\n          return undefined;\n        }',
      'if (false) {\n          return undefined;\n        }'],
    ['non-event record accepted', 'hub',
      "if (getString(record, 'type') !== 'event') {\n          return undefined;\n        }",
      'if (false) {\n          return undefined;\n        }'],
    ['submittedPlanOf data dropped', 'hub',
      'submittedPlanOf(eventType, data)',
      'submittedPlanOf(eventType, undefined)'],
    ['hasMore zero oldest guard dropped', 'hub',
      'if (hasMore && oldestSeq <= 0) {\n        return undefined;\n      }',
      'if (false) {\n        return undefined;\n      }'],
    ['appstate type export dropped', 'entry',
      "export type { SessionPlanEntry, SessionPlanPage, TracePageCursor } from './store/SessionHub';",
      "export type { SessionPlanEntry, TracePageCursor } from './store/SessionHub';"],
    ['SessionPlanEntry markdown contract changed', 'hub',
      '  markdown: string;\n  seq: number;\n  time: number;\n}\n\n/** 只读历史计划分页：当前页计划',
      '  markdown?: string;\n  seq: number;\n  time: number;\n}\n\n/** 只读历史计划分页：当前页计划'],
    ['legacy readPlanPage without page review rejected', 'hub',
      "          if (pendingPlans.size > 0) {\n            matchPlanReview(pendingPlans, data);\n          }",
      "          if (false) {\n            matchPlanReview(pendingPlans, data);\n          }"],
    ['SessionPlanEntry review contract changed', 'hub',
      '  review?: string;\n  callId: string;',
      '  callId: string;'],
    ['top-level plan call guard dropped', 'hub',
      "eventType === 'tool/call' && getField(data, 'parentCallId') === undefined &&",
      "eventType === 'tool/call' &&"],
    ['positive integer call turn check dropped', 'hub',
      'turn !== undefined && Number.isSafeInteger(turn) && turn > 0) {',
      'turn !== undefined) {'],
    ['result turn must match call turn', 'hub',
      "if (!call || getNumber(data, 'turn') !== call.turn || getField(data, 'parentCallId') !== undefined ||",
      "if (!call || getField(data, 'parentCallId') !== undefined ||"],
    ['nested result parent guard dropped', 'hub',
      "getNumber(data, 'turn') !== call.turn || getField(data, 'parentCallId') !== undefined ||",
      "getNumber(data, 'turn') !== call.turn ||"],
    ['tool source kind guard dropped', 'hub',
      "getString(source, 'kind') !== 'tool' ||",
      'false ||'],
    ['tool message role guard dropped', 'hub',
      "getString(message, 'role') !== 'tool' ||",
      'false ||'],
    ['result toolCallId mismatch accepted', 'hub',
      "(getField(message, 'toolCallId') !== undefined && getString(message, 'toolCallId') !== callId) ||",
      'false ||'],
    ['result matched to wrong pending call', 'hub',
      'const call = calls.get(callId);',
      'const call = calls.values().next().value;'],
    ['single text content block guard dropped', 'hub',
      "if (!blocks || blocks.length !== 1 || getString(blocks[0], 'type') !== 'text') { return; }",
      "if (!blocks || blocks.length < 1 || getString(blocks[0], 'type') !== 'text') { return; }"],
    ['content text type guard dropped', 'hub',
      "getString(blocks[0], 'type') !== 'text'",
      'false'],
    ['isError guard ignored', 'hub',
      "const failed = getBoolean(message, 'isError');",
      'const failed = false;'],
    ['result error metadata guard dropped', 'hub',
      "} else if (failed === false && getField(data, 'error') === undefined) {",
      '} else if (failed === false) {'],
    ['failed revision prefix guard accepts any failure', 'hub',
      'if (failed === true && /^(?:Error: )?The user chose to keep planning;/.test(text)) {',
      'if (failed === true) {'],
    ['approved result text exact match weakened', 'hub',
      "if (text === 'Plan approved — plan mode exited; carry out the plan starting with your next step.') {",
      "if (text.includes('Plan approved')) {"],
    ['approved review mapping changed', 'hub',
      "call.plan.review = 'approved';",
      "call.plan.review = 'discussed';"],
    ['discussed review mapping changed', 'hub',
      "call.plan.review = 'discussed';",
      "call.plan.review = 'approved';"],
    ['revision review mapping changed', 'hub',
      "call.plan.review = text.includes('their feedback:') ? 'revision'\n      : text.includes('revise the plan and present it again.') ? 'kept' : 'revision';",
      "call.plan.review = 'approved';"],
    ['feedback review mapped to kept', 'hub',
      "call.plan.review = text.includes('their feedback:') ? 'revision'",
      "call.plan.review = text.includes('their feedback:') ? 'kept'"],
    ['no-feedback kept review mapped to revision', 'hub',
      "text.includes('revise the plan and present it again.') ? 'kept'",
      "text.includes('revise the plan and present it again.') ? 'revision'"],
    ['cross-page fifth page context ignored', 'hub',
      'if (newer !== undefined) {\n        const tokens: WeakMap<SessionPlanPage, PlanPageToken> | undefined = this.planPageTokens;',
      'if (false) {\n        const tokens: WeakMap<SessionPlanPage, PlanPageToken> | undefined = this.planPageTokens;'],
    ['cross-page token scope ignored', 'hub',
      'if (token === undefined || token.sessionId !== sessionId || token.host !== host ||\n          token.hostId !== hostId || token.owner !== owner || token.conn !== conn ||\n          token.epoch !== epoch || token.parentId !== parentId || token.mode !== mode ||',
      'if (token === undefined ||'],
    ['cross-page page continuity ignored', 'hub',
      'token.throughSeq !== throughSeq || token.beforeSeq !== beforeSeq || token.hasMore !== true ||\n          newer.throughSeq !== token.throughSeq || newer.beforeSeq !== token.beforeSeq ||\n          newer.hasMore !== token.hasMore) {',
      'false) {'],
    ['cross-page duplicate receipts accepted', 'hub',
      'if (count !== 1 || matched === undefined) { return; }',
      'if (matched === undefined) { return; }'],
    ['cross-page turn mismatch accepted', 'hub',
      'if (matched.callId !== callId || matched.turn !== call.turn ||',
      'if (matched.callId !== callId ||'],
    ['cross-page malformed receipt accepted', 'hub',
      "if (review !== 'approved' && review !== 'revision' && review !== 'discussed' && review !== 'kept') { return; }",
      'if (false) { return; }'],
    ['cross-page duplicate old calls accepted', 'hub',
      'if (duplicateCallIds.has(callId) || resultCallIds.has(callId)) { return; }',
      'if (resultCallIds.has(callId)) { return; }'],
    ['cross-page receipt conflicting with newer call accepted', 'hub',
      'if (!planCallIds.has(receipts[i].callId)) {',
      'if (true) {'],
    ['cross-page receipt extraction bypasses matchPlanReview', 'hub',
      'matchPlanReview(probe, data);',
      "plan.review = 'approved';"],
    ['cross-page page token not stored', 'hub',
      'this.planPageTokens.set(page, {',
      'if (false) this.planPageTokens.set(page, {']
  ];
  {
    const menuAnchor = 'this.openMessageSearch(true)';
    assert.ok(shell.includes(menuAnchor), 'mutation anchor missing: plan history menu');
    assert.throws(() => verifyPlanHistoryMenu(shell.replace(menuAnchor, 'this.openMessageSearch(false)')),
      { name: 'AssertionError' }, 'plan history menu entry');
    const buildAt = searchPanel.indexOf('  build()');
    const tabsCondition = guardBefore(searchPanel.slice(buildAt), 'this.ScopeTab(');
    const at = searchPanel.indexOf(tabsCondition, buildAt);
    assert.ok(at >= 0, 'mutation anchor missing: scope tab guard');
    const mutatedPanel = searchPanel.slice(0, at) + 'true' + searchPanel.slice(at + tabsCondition.length);
    assert.throws(() => verifyPlanHistoryMenu(shell, mutatedPanel),
      { name: 'AssertionError' }, 'history-only scope tabs');
  }
  for (const [name, target, from, to] of mutations) {
    const source = target === 'hub' ? hub : entry;
    assert.ok(source.includes(from), 'mutation anchor missing: ' + name);
    // Session trace reads share the paging protocol. Mutate the plan reader when the anchor is in it.
    const reader = target === 'hub' ? extractMethod(source, 'readPlanPage') : '';
    const mutated = reader.includes(from)
      ? source.replace(reader, () => reader.replace(from, to))
      : source.replace(from, to);
    assert.notEqual(mutated, source, 'mutation no-op: ' + name);
    const args = target === 'hub'
      ? [mutated, wire, compaction, json, entry]
      : [hub, wire, compaction, json, mutated];
    await assert.rejects(verify(...args), { name: 'AssertionError' }, name);
  }
  console.log('plan-history self-test ok (' + mutations.length + ' mutations)');
}
console.log('mobile plan history replay ok');
