#!/usr/bin/env node
/** 在内存中重放 .52 user-questions/request 和 continued 投影，不连接 Host。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import { compileActivity, activitySource } from './lib/mobile-session-activity.mjs';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const hub = read('appstate/src/main/ets/store/SessionHub.ets');
const group = read('appstate/src/main/ets/model/QuestionGroup.ets');
const wait = read('appstate/src/main/ets/store/QuestionWait.ets');
const wire = read('appstate/src/main/ets/model/Wire.ets');
const json = read('connection/src/main/ets/protocol/JsonValue.ets');
const aliases = read('dshcompat/src/main/ets/Aliases.ets');
const compat = read('dshcompat/src/main/ets/CompatIndex.ets');
const contract = read('dshcompat/src/main/ets/Endpoints.ets');
const events = read('dshcompat/src/main/ets/RemoteEvents.ets');

function extract(source, re) {
  const match = source.match(re);
  assert(match, '缺少 ' + re);
  return match[0];
}
const fn = (s, name) => extract(s, new RegExp('function ' + name + '\\([\\s\\S]*?^\\}', 'm'));
const method = (s, name) => extract(s, new RegExp('^  (?:private )?(?:async )?' + name + '\\([\\s\\S]*?^  \\}', 'm'));

function timerClock() {
  let now = 5000, serial = 0;
  const timers = new Map();
  return {
    Date: { now: () => now },
    setTimeout(fn, ms) { timers.set(++serial, { fn, at: now + ms }); return serial; },
    clearTimeout(id) { timers.delete(id); },
    size: () => timers.size,
    advance(ms) {
      now += ms;
      for (const [id, t] of [...timers]) {
        if (t.at <= now && timers.delete(id)) t.fn();
      }
    }
  };
}

function compile(service, helpers, clock, waiting) {
  assert.match(service, /pending: this\.pendingCards\(\)/);
  assert.match(method(service, 'bindMobileHost'), /this\.clearWaterfalls\(\)/);
  assert.match(method(service, 'connect'), /onReady:[\s\S]*?this\.clearWaterfalls\(\)/);
  assert.match(contract, /#userQuestions\/answer',\s*ns: 'userQuestions',\s*method: 'answer',\s*shape: ArgsShape.NAMED,\s*params: \['agentId', 'callId', 'answer'\]/);
  for (const [methodName, key, streamed] of [['attachWait','callId',true], ['watchTimeout','id',true], ['holdTimeout','id',false]]) {
    const endpoint = contract.split('#userQuestions/' + methodName + "'")[1]?.split('}')[0] ?? '';
    assert(endpoint.includes("params: ['agentId', '" + key + "']"));
    assert(endpoint.includes('shape: ArgsShape.NAMED') && endpoint.includes('stream: ' + streamed));
  }
  const code = [
    json, ...aliases.match(/^export const USER_QUESTIONS_\w+_ENDPOINT:.*;$/gm),
    waiting.slice(waiting.indexOf('interface WaitArgs')),
    extract(events, /^export const WATERFALL_QUESTION:.*;$/m), fn(compat, 'buildArgs'), fn(aliases, 'argsFor'),
    ...['projectAskUserQuestionRequest', 'readOptions', 'readIntent', 'readString', 'optionalString', 'optionalBoolean',
      'questionAnswerItem', 'questionAnswer', 'outcomeResult', 'outcomeRejected'].map(n => fn(wire, n)),
    helpers.replace(/^import .*;$/gm, ''), 'class Hub {',
    ...['handleForwardedEvent', 'handleWaterfall', 'addQuestionPending', 'questionCard', 'pendingCards',
      'answerQuestion', 'answerQuestionGroup', 'cancelQuestionGroup', 'submitQuestions', 'answerContinued',
      'watchQuestionWait', 'questionCurrent', 'expireQuestion', 'releaseQuestionWaits',
      'sendEventResult', 'declineToHandle', 'clearWaterfalls', 'upsertPending', 'resolvePending', 'resolvePendingById',
      'removePending'].map(n => method(service, n)), '}', 'Hub'
  ].join('\n').replaceAll('export ', '');
  return runInNewContext(stripTypeScriptTypes(code), {
    ...clock, ArgsShape: { NAMED: 'named' }, endpointOf: name =>
      /^userQuestions\/(answer|attachWait|watchTimeout|holdTimeout)$/.test(name) ? { shape: 'named' } : undefined,
    PendingKind: { QUESTION: 'question' }, RiskLevel: { NORMAL: 'normal' },
    RemoteEventFrameType: { WATERFALL: 'waterfall', CANCEL: 'cancel', READY: 'ready' },
    WATERFALL_APPROVAL: 'approval/request', EVENTS_RESULT_ENDPOINT: '$events/result',
    withdrawalKeysForPending: item => [item.id]
  });
}

const batch = [
  { id: 'first#id', header: '选择', question: '方向', detail: '说明',
    options: [{ label: '左 (Recommended)', description: '介绍' }, { label: '右' }] },
  { id: 'many', question: '多项', multiSelect: true, options: [
    { label: 'X（推荐）' }, { label: 'Y (推荐)' }, { label: 'Y' }, { label: 'Z（RECOMMENDED）' }
  ] },
  { id: 'free', question: '补充' }, { id: 'skip', question: '可略过' }
];
const replies = () => [
  { id: 'skip', selected: [] },
  { id: 'many', selected: ['X（推荐）', 'Y (推荐)', 'Z（RECOMMENDED）'], custom: ' 说明 ' },
  { id: 'first#id', selected: ['左 (Recommended)'] },
  { id: 'free', selected: [], custom: '  保持\n换行  ' }
];
const expected = { answers: [
  { id: 'first#id', selected: ['左'] },
  { id: 'many', selected: ['X', 'Y (推荐)', 'Z'], custom: '说明' },
  { id: 'free', selected: [], custom: '保持\n换行' }, { id: 'skip', selected: [] }
] };
const review = { id: 'plan-review', question: 'Review?', detail: 'plan',
  options: [{ label: 'Approve (Recommended)' }, { label: 'Keep planning' }],
  intent: { kind: 'plan-review', approve: 'Approve (Recommended)', callId: 'plan' } };
const success = { ok: true };
const projected = (state = 'continued', questions = batch) => ({
  active: [{ callId: 'timed', state, questions }], settled: []
});

function fixture(Hub, SessionActivity) {
  const calls = [], notices = [], withdrawn = [], logs = [], streams = [];
  const rpc = { client: 'stream-1', reply: success };
  const api = Object.assign(new Hub(), {
    hostRevision: 1, selectedSessionId: 's', selectedSubagentParentId: '', questionSerial: 0,
    activity: new SessionActivity(), mobileAttachmentScoped: true, unaryReady: true, eventsReady: true,
    waterfallEventIds: new Map(), questionDeliveries: new WeakMap(), pendingList: [], lastError: '',
    titleOf: () => '', record: text => logs.push(text), noteUnknown() {},
    publishPendingNotice: item => notices.push(item), notifyHooks: { onPendingResolved: ids => withdrawn.push(...ids) },
    notify() { this.pendingCards(); },
    conn: {
      getHostFactsClientId: () => rpc.client,
      openStream(name, args, sink) {
        const stream = { name, args: JSON.parse(JSON.stringify(args)), sink, closes: 0 };
        streams.push(stream);
        return () => { stream.closes++; };
      },
      async call(name, args, options) {
        calls.push({ name, args, retry: options.allowAuthRetry });
        if (rpc.reply instanceof Error) throw rpc.reply;
        return rpc.reply;
      }
    }
  });
  function ask(questions = batch, extra = {}, eventId = 'event#1') {
    api.handleForwardedEvent({type:'waterfall',event:'user-questions/request',eventId,agentId:'s',
      request:{ questions, ...extra }});
    return api.pendingCards()[0];
  }
  function update(seq, value, key = 'userQuestions') {
    api.activity.update({ seq, key, value });
    api.notify();
  }
  return { api, ask, calls, notices, withdrawn, logs, rpc, update, streams };
}

async function verifyWait(make, clock) {
  const flush = () => new Promise(resolve => setImmediate(resolve));
  const timed = { wait: { timed: true, callId: 'timed' } };
  const timeout = { timeout: { id: 'timeout-id' } };
  const approve = [{ id: 'cua', question: 'Allow?', detail: 'scope', options: [{label:'Yes'}, {label:'No'}],
    intent: { kind: 'approval', approve: 'Yes', reject: 'No' } }];
  function open(extra = timed, questions = batch) {
    const f = make(), states = [];
    const item = f.ask(questions, extra);
    const watch = () => f.api.watchQuestionWait(item, (state, seconds) => states.push([state, seconds]));
    const controller = watch();
    return { ...f, states, item, watch, controller, stream: f.streams[0] };
  }
  for (const extra of [{}, {timeout:3}, {wait:{callId:'no-limit'}}, {wait:{callId:'a',timed:1}},
    {wait:{timed:true}}, {wait:{timed:true,callId:' '}}, {timeout:{id:55}}, {...timed,...timeout}]) {
    const { streams, controller } = open(extra);
    assert.equal(streams.length, 0, '无明确计时标识时不得附加或推算时限');
    assert.equal(controller, undefined);
  }
  {
    const {stream, controller, states, calls, api, item, update} = open();
    assert.equal(stream.name, 'userQuestions/attachWait');
    assert.deepEqual(stream.args, {agentId:'s',callId:'timed'});
    assert.equal(states.length, 0);
    stream.sink.onItem({remainingMs: 2500});
    assert.deepEqual(states.at(-1), ['counting',3]);
    clock.advance(1200);
    controller.focus(true);
    assert.deepEqual(states.at(-1), ['focused',2]);
    clock.advance(25000);
    assert.equal(calls.length, 0);
    controller.focus(false);
    clock.advance(1299);
    assert.deepEqual(states.at(-1), ['counting',1]);
    clock.advance(1);
    assert.deepEqual(states.at(-1), ['expired',0]);
    assert.equal(await api.answerQuestionGroup(item, replies()), false);
    await flush();
    assert.equal(calls.length, 1);
    assert.deepEqual(JSON.parse(JSON.stringify(calls[0])), {name:'$events/result',retry:false,args:{
      clientId:'stream-1',eventId:'event#1',outcome:{kind:'rejected',error:{name:'UserQuestionError',
        code:'ASK_TIMED_OUT',message:'ask_user_question timed out before the user answered'}}}});
    assert.equal(stream.closes, 1);
    assert.equal(api.pendingCards().length, 0);
    update(1,projected());
    assert.equal(api.pendingCards()[0]?.questionContinued, true);
    assert.equal(api.watchQuestionWait(api.pendingCards()[0], () => {}), undefined);
  }
  for (const early of [true, false]) {
    const {stream, controller, states, calls, api, item} = open();
    if (early) controller.takeTime();
    stream.sink.onItem({remainingMs:100});
    controller.takeTime();
    controller.focus(false);
    clock.advance(5000);
    assert.deepEqual(states.at(-1), ['waiting',1]);
    assert.equal(calls.length,0);
    assert.equal(await api.answerQuestionGroup(item,replies()),true);
    assert.equal(calls.length,1);
    assert.equal(calls[0].args.outcome.kind,'result');
    assert.equal(stream.closes,1);
  }
  for (const mode of ['release','replace','cancel','reconnect','owner','stream','selected','end','error','noFrame','leave']) {
    const {stream, controller, watch, calls, api, rpc} = open();
    if (mode !== 'noFrame') stream.sink.onItem({remainingMs:10});
    if (mode === 'release') controller.dispose();
    if (mode === 'replace') watch().dispose();
    if (mode === 'cancel') api.handleForwardedEvent({type:'cancel',eventId:'event#1'});
    if (mode === 'reconnect') api.clearWaterfalls();
    if (mode === 'owner') api.hostRevision++;
    if (mode === 'stream') rpc.client = 'other-client';
    if (mode === 'selected') api.selectedSessionId = 'other';
    if (mode === 'leave') {
      controller.takeTime();
      api.selectedSessionId = 'other';
      api.releaseQuestionWaits();
    }
    if (mode === 'end') stream.sink.onEnd();
    if (mode === 'error') stream.sink.onError('FAILED','test');
    clock.advance(20000);
    stream.sink.onItem({remainingMs:0});
    await flush();
    assert.equal(stream.closes,1,mode);
    assert.equal(calls.length,0,mode);
    assert.equal(clock.size(),0,mode);
  }
  for (const remainingMs of [undefined,-1,NaN,'0',1.5,2147483648]) {
    const {stream,calls} = open();
    stream.sink.onItem({remainingMs});
    clock.advance(20000);
    assert.equal(calls.length,0);
    assert.equal(stream.closes,1);
  }
  {
    const {stream,calls,rpc,api,item} = open();
    rpc.reply = new Error('offline');
    stream.sink.onItem({remainingMs:0});
    await flush();
    clock.advance(10000);
    assert.equal(calls.length,1, '超时 RPC 失败禁止重放');
    assert.equal(stream.closes,1);
    assert.equal(api.pendingCards()[0],item, '未确认超时先保留原卡');
  }
  for (const held of ['frame','ack','failed','pending','stale']) {
    const {stream,states,controller,calls,rpc,api} = open(timeout,approve);
    assert.equal(stream.name,'userQuestions/watchTimeout');
    assert.deepEqual(stream.args,{agentId:'s',id:'timeout-id'});
    stream.sink.onItem({remainingMs:3500});
    controller.takeTime();
    controller.focus(true);
    assert.deepEqual(states.at(-1),['rejecting',4]);
    if (held === 'frame') {
      stream.sink.onItem({held:true});
      assert.equal(calls.length,0);
    } else {
      const reply = Promise.withResolvers();
      rpc.reply = reply.promise;
      const pending = controller.holdTimeout();
      await controller.holdTimeout();
      assert.equal(calls.length,1);
      assert.deepEqual(JSON.parse(JSON.stringify(calls[0])),
        {name:'userQuestions/holdTimeout',args:{agentId:'s',id:'timeout-id'},retry:false});
      clock.advance(1100);
      assert.deepEqual(states.at(-1),['rejecting',3]);
      if (held === 'stale') api.clearWaterfalls();
      reply.resolve({ok:true,value:held==='failed'?false:held==='pending'?undefined:true});
      await pending;
    }
    clock.advance(5000);
    assert.deepEqual(states.at(-1), held === 'frame' || held === 'ack' ? ['held',0] :
      held === 'stale' ? ['rejecting',3] : ['expired',0]);
    assert(!calls.some(c => c.name === '$events/result'), '审批超时不能模拟用户拒绝或批准');
    controller.dispose();
    assert.equal(stream.closes,1);
    assert.equal(clock.size(),0);
  }
}

async function verify(service = hub, helpers = group, activity = activitySource, waiting = wait) {
  const clock = timerClock();
  const Hub = compile(service, helpers, clock, waiting);
  const { SessionActivity } = compileActivity(activity);
  const make = () => fixture(Hub, SessionActivity);
  await verifyWait(make, clock);
  {
    const { api, ask, notices, withdrawn, rpc, calls, logs } = make();
    const item = ask();
    assert.equal(item.questions.length, 4);
    assert.equal(item.questions[0].header, '选择');
    assert.equal(item.questions[0].choices[0].detail, '介绍');
    assert.equal(item.questions[1].multiSelect, true);
    assert.equal(item.questions[2].allowFreeText, true);
    assert.equal(item.questions[3].canSkip, true);
    assert.equal(ask(), item, '同一投递只显示一次');
    assert.equal(notices.length, 1);
    assert.equal(await api.answerQuestion(item.id, ['右'], ''), false, '旧单问 API 不能提交残缺答案');
    const first = replies();
    for (const bad of [
      first.slice(1), [...first.slice(1), first[1]], [...first.slice(1), {id:'foreign',selected:[]}],
      [...first, first[0]], first.map(a => a.id === 'many' ? {...a, selected:['X（推荐）', 'X（推荐）']} : a),
      first.map(a => a.id === 'free' ? {...a, selected:['no']} : a),
      first.map(a => a.id === 'first#id' ? {...a, selected:['左 (Recommended)', '右']} : a)
    ]) assert.equal(await api.answerQuestionGroup(item, bad), false);
    assert.equal(calls.length, 0);
    const deferred = Promise.withResolvers();
    rpc.reply = deferred.promise;
    const pending = api.answerQuestionGroup(item, first);
    const duplicate = api.answerQuestionGroup(item, replies());
    const cancel = api.cancelQuestionGroup(item);
    assert.equal(calls.length, 1);
    first[1].selected[0] = 'changed';
    assert.deepEqual(JSON.parse(JSON.stringify(calls[0])), {
      name: '$events/result', args: { clientId: 'stream-1', eventId: 'event#1',
        outcome: { kind: 'result', value: expected } }, retry: false
    });
    deferred.resolve(success);
    assert.equal(await pending, true);
    assert.equal(await duplicate, false);
    assert.equal(await cancel, false);
    assert.equal(api.pendingCards().length, 0);
    assert.equal(api.waterfallEventIds.size, 0);
    assert.deepEqual(withdrawn, [item.id]);
    assert.equal(await api.answerQuestionGroup(item, replies()), false);
    assert(!logs.join('').includes('保持'));
  }
  {
    const {api, ask, calls, rpc} = make();
    const item = ask([batch[0]]);
    for (const failure of [{ ok: false, error: {code:'offline'} }, Error('timeout')]) {
      rpc.reply = failure;
      assert.equal(await api.answerQuestion(item.id, ['右'], ''), false);
      assert.equal(api.pendingCards()[0], item);
    }
    rpc.reply = success;
    assert.equal(await api.answerQuestion(item.id, ['右'], '  another  '), true);
    assert.deepEqual(JSON.parse(JSON.stringify(calls.at(-1).args.outcome.value)),
      { answers: [{id:'first#id', selected:[], custom:'another'}] });
  }
  {
    const {api, ask, calls} = make();
    const item = ask([review]);
    assert.equal(item.questions[0].planReview, true);
    assert.equal(item.questions[0].approveLabel, review.intent.approve);
    assert.equal(await api.answerQuestionGroup(item, [{id:review.id,selected:[]}]), false);
    assert.equal(await api.answerQuestion(item.id, [review.intent.approve], ''), true);
    assert.equal(calls[0].args.outcome.value.answers[0].selected[0], review.intent.approve);
    const next = ask([review]);
    assert.equal(await api.cancelQuestionGroup(next), true);
    assert.deepEqual(JSON.parse(JSON.stringify(calls[1].args.outcome)), {kind:'rejected', error:{
      name:'UserQuestionError', code:'ASK_CANCELLED', message:'the user cancelled ask_user_question'
    }});
  }
  for (const invalid of [[], [batch[0], batch[0]], [batch[0], {}], [{...review, multiSelect:true}],
    [{...review, options:[{label:'other'}]}], [{...batch[0], options:[{}]}]]) {
    const {api, ask, calls} = make();
    ask(invalid);
    assert.equal(api.pendingCards().length, 0);
    assert.equal(calls[0].args.outcome.kind, 'next');
  }
  {
    const {api, ask, rpc, calls} = make();
    const item = ask();
    api.selectedSessionId = 'B';
    assert.equal(await api.answerQuestionGroup(item, replies()), false);
    api.selectedSessionId = 's';
    rpc.client = 'stream-2';
    assert.equal(await api.cancelQuestionGroup(item), false);
    rpc.client = 'stream-1';
    api.hostRevision++;
    assert.equal(await api.answerQuestionGroup(item, replies()), false);
    assert.equal(calls.length, 0);
  }
  for (const replay of ['cancel', 'reconnect']) {
    const {api, ask, rpc, withdrawn} = make();
    const old = ask();
    const pending = Promise.withResolvers();
    rpc.reply = pending.promise;
    const late = api.answerQuestionGroup(old, replies());
    if (replay === 'cancel') api.handleForwardedEvent({type:'cancel',eventId:'event#1'});
    else { api.clearWaterfalls(); rpc.client = 'stream-2'; }
    const replacement = ask();
    assert.notEqual(old.id, replacement.id);
    pending.resolve(success);
    assert.equal(await late, false);
    assert.equal(api.pendingCards()[0], replacement);
    assert.deepEqual(withdrawn, [old.id]);
    assert.equal(await api.answerQuestion(old.id, ['右'], ''), false);
  }
  {
    const {api, ask, update, rpc, calls} = make();
    const live = ask(batch, { wait: { callId: 'timed', timed: true } });
    assert.equal(live.questionCanCancel, false);
    assert.equal(live.questionCallId, 'timed');
    const syntax = read('phone/src/main/ets/mobile/MobileSecretDisplay.ets') +
      '\n' + read('phone/src/main/ets/mobile/MobileQuestionCard.ets').split('@Component')[0];
    const draftFor = runInNewContext(stripTypeScriptTypes(syntax.replace(/^import .*$/gm, '')
      .replace('@Observed', '').replaceAll('export ', '')) + '\nquestionDraftFor', {});
    const rows = new Map();
    const store = {
      read: (host, session) => rows.get(JSON.stringify([host, session])),
      put: row => rows.set(JSON.stringify([row.host, row.session]), row)
    };
    const progress = draftFor(live).attach(live, 'local', store);
    progress.toggle('右');
    await progress.submit(() => assert.fail('第一页不提交整组'));
    progress.edit('补答草稿');
    assert.equal(await api.cancelQuestionGroup(live), false);
    update(1, projected('open'));
    update(2, projected());
    assert.equal(api.pendingCards().length, 1);
    assert.equal(api.pendingCards()[0], live);
    api.handleForwardedEvent({type:'cancel',eventId:'event#1'});
    const item = api.pendingCards()[0];
    assert(item, '前台等待撤回后要保留已经确定的补答通道');
    assert.equal(item.questionContinued, true);
    assert.equal(item.questionCallId, live.questionCallId);
    const recovered = draftFor(item).attach(item, 'local', store);
    assert.notEqual(recovered, progress);
    assert.equal(recovered.index, 1);
    assert.equal(recovered.preview(0), '右');
    assert.equal(recovered.custom, '补答草稿');
    assert.equal(await api.cancelQuestionGroup(item), false);
    assert.equal(await api.answerQuestionGroup(live, replies()), false);
    assert.equal(calls.length, 0);
    for (const bad of [{ok:true}, {ok:false}, Error('lost')]) {
      rpc.reply = bad;
      assert.equal(await api.answerQuestionGroup(item, replies()), false);
      assert.equal(api.pendingCards()[0], item);
    }
    rpc.reply = {ok:true,value:true};
    assert.equal(await api.answerQuestionGroup(item, replies()), true);
    assert.deepEqual(JSON.parse(JSON.stringify(calls.at(-1))), {name:'userQuestions/answer',
      args:{agentId:'s',callId:'timed',answer:expected}, retry:false});
    update(3, projected());
    assert.equal(api.pendingCards().length, 0);
    assert.equal(await api.answerQuestionGroup(item, replies()), false);
    assert.equal(calls.length, 4);
  }
  for (const lane of ['next-turn', 'next-step']) {
    const {api, update, calls, rpc} = make();
    api.activity.snapshot({asOfSeq:3,values:{userQuestions:projected()}});
    const item = api.pendingCards()[0];
    update(2, projected('open'));
    assert.equal(api.pendingCards()[0], item, '旧快照不得覆盖较新问题');
    update(5, {[lane]:[{source:{kind:'user-question-reply',callId:'timed'}}]}, 'inbox');
    assert.equal(api.pendingCards().length, 0);
    assert.equal(await api.answerQuestionGroup(item,replies()),false);
    assert.equal(calls.length,0);
    update(6, { 'next-step':[], 'next-turn':[] }, 'inbox');
    rpc.reply = {ok:true,value:false};
    assert.equal(await api.answerQuestionGroup(api.pendingCards()[0], replies()),false);
    assert.equal(api.pendingCards().length,0,'Host 确认已关闭时撤卡');
  }
  {
    const {api, update, calls, rpc} = make();
    update(1, projected('open'));
    assert.equal(api.pendingCards().length, 0);
    update(2, projected('continued', [review]));
    assert.equal(api.pendingCards().length, 0, '不能通过补答 RPC 审核计划');
    update(3, projected());
    const current = api.pendingCards()[0];
    const pending = Promise.withResolvers();
    rpc.reply = pending.promise;
    const late = api.answerQuestionGroup(current, replies());
    const duplicate = api.answerQuestionGroup(current, replies());
    assert.equal(calls.length,1);
    api.activity = new SessionActivity();
    update(1, projected());
    const fresh = api.pendingCards()[0];
    pending.resolve({ok:true,value:true});
    assert.equal(await late,false);
    assert.equal(await duplicate,false);
    assert.equal(api.pendingCards()[0],fresh);
    update(4,{active:[],settled:[{callId:'timed',answers:expected.answers}]});
    assert.equal(api.pendingCards().length,0);
    assert.equal(await api.answerQuestionGroup(fresh, replies()),false);
  }
}

await verify();
if (process.argv.includes('--self-test')) {
  for (const [index, before, after] of [
    [0, 'delivery.sending || item.kind', 'false || item.kind'],
    [0, 'this.hostRevision === delivery.hostRevision', 'true'],
    [0, 'selectedOnly && this.selectedSessionId !== delivery.sessionId', 'false'],
    [0, 'item.questionCanCancel !== true', 'false'],
    [0, 'owner.queuedQuestionCalls.has(call)', 'false'],
    [0, "result.ok && typeof result.value === 'boolean'", 'result.ok'],
    [1, 'custom && !question.multiSelect ? [] : selected', 'selected'],
    [1, 'seen.has(label)', 'false'],
    [1, 'label : stripped', 'stripped : stripped'],
    [1, 'if (question.approveLabel)', 'if (false)'],
    [2, "=== 'continued'", "=== 'open'"],
    [3, 'if (this.args.callId) { this.timeOut(); }', ''],
    [3, 'result.ok && result.value === true', 'result.ok'],
    [3, 'this.close?.();', ''],
    [3, 'this.deadline = Date.now() + this.pausedMs', 'this.deadline = Date.now()']
  ]) {
    const args = [hub, group, activitySource, wait];
    const start = index === 0 && before.includes('hostRevision') ? args[0].indexOf('  private async submitQuestions(') : 0;
    const at = args[index].indexOf(before, start);
    assert(at >= 0, '未命中变异 ' + before);
    args[index] = args[index].slice(0, at) + after + args[index].slice(at + before.length);
    await assert.rejects(verify(...args), assert.AssertionError, '未检出回归 ' + before);
  }
}
console.log('PASS 手机整组问答、计时暂停与到期、审批时限、计划审核、取消、补答、并发及失效隔离');
