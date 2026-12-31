#!/usr/bin/env node
/** 校验手机端动作卡投影：两种卡片解析、同轮最低 cardId、误配 decision、跨会话与旧帧拒绝。 */
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { activitySource, compileActivity } from './lib/mobile-session-activity.mjs';

const PAGE_ACTION = 'create_personalized_page';
const PLUGIN_ACTION = 'enable_official_plugin';
const PAGE_ID = 'msg-page-1';
const PLUGIN_ID = 'msg-plugin-2';
const clone = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));

function compile(source) { return compileActivity(source).SessionActivity; }

const pageProposal = (cardId = PAGE_ID, turn = 1, overrides = {}) => ({
  cardId, turn, action: PAGE_ACTION,
  title: '创建日历页面', brief: '生成一个可随时移除的日历页面',
  details: { slot: 'sidebar-right', initialContent: '# 日历\n- 周一' },
  ...overrides
});

const pluginProposal = (cardId = PLUGIN_ID, turn = 2) => ({
  cardId, turn, action: PLUGIN_ACTION,
  title: '启用官方插件', brief: '启用日历同步官方插件',
  details: { name: '@deepseek-ai/official-calendar' }
});

function expectedPage(extra = {}) {
  return {
    cardId: PAGE_ID, turn: 1, action: PAGE_ACTION,
    title: '创建日历页面', brief: '生成一个可随时移除的日历页面',
    slot: 'sidebar-right', initialContent: '# 日历\n- 周一',
    name: '', phase: '', application: '', pendingBuilds: [], customLocation: '',
    ...extra
  };
}

function expectedPlugin(extra = {}) {
  return {
    cardId: PLUGIN_ID, turn: 2, action: PLUGIN_ACTION,
    title: '启用官方插件', brief: '启用日历同步官方插件',
    slot: '', initialContent: '', name: '@deepseek-ai/official-calendar',
    phase: '', application: '', pendingBuilds: [], customLocation: '',
    ...extra
  };
}

const PAGE_OPEN = ['', 'cancelled', 'failed', 'interrupted', 'unconfirmed'];
const PLUGIN_OPEN = ['', 'failed', 'unconfirmed'];

/** 与上游 Card.tsx 的 proposalOf 一致：卡片可操作阶段 = 未决或所属种类的开放阶段。 */
function actionable(card) {
  if (!card) { return false; }
  if (card.action === PAGE_ACTION) { return PAGE_OPEN.includes(card.phase); }
  if (card.action === PLUGIN_ACTION) { return PLUGIN_OPEN.includes(card.phase); }
  return false;
}

/** 与上游一致：同一轮有多个提案时展示 cardId 最小的一张。 */
function cardForTurn(cards, turn) {
  let found;
  for (const card of cards.values()) {
    if (card.turn === turn && (found === undefined || card.cardId < found.cardId)) { found = card; }
  }
  return found;
}

function entries(activity) {
  return [...activity.actionCards.entries()].map(([key, card]) => [key, clone(card)]);
}

function verify(source = activitySource) {
  const SessionActivity = compile(source);

  const blank = new SessionActivity();
  assert.equal(Object.prototype.toString.call(blank.actionCards), '[object Map]',
    '初始 actionCards 必须是 Map');
  assert.equal(blank.actionCards.size, 0, '初始 actionCards 必须为空 Map');

  const view1 = {
    proposals: { [PAGE_ID]: pageProposal(), [PLUGIN_ID]: pluginProposal() },
    decisions: {}
  };
  const activity = new SessionActivity();
  activity.snapshot({ asOfSeq: 5, values: { actionCards: clone(view1) } });
  assert.equal(activity.actionCards.size, 2, '快照必须投影两张动作卡');
  assert.ok(activity.actionCards.has(PAGE_ID) && activity.actionCards.has(PLUGIN_ID),
    'actionCards 必须以 cardId 为键');
  assert.deepEqual(clone(activity.actionCards.get(PAGE_ID)), expectedPage(),
    '个性化页面卡必须解析提案字段且未决 phase 为空串');
  assert.deepEqual(clone(activity.actionCards.get(PLUGIN_ID)), expectedPlugin(),
    '官方插件卡必须解析提案字段且未决 phase 为空串');
  assert.notEqual(activity.actionCards.get(PAGE_ID).pendingBuilds,
    activity.actionCards.get(PLUGIN_ID).pendingBuilds, '卡片默认数组不得共享引用');

  // 单键增量：recorded decision 覆盖 phase 与种类专属字段。
  const pageFailed = {
    cardId: PAGE_ID, action: PAGE_ACTION, phase: 'failed',
    data: { customLocation: '放在左侧栏', application: 'restart-required' }
  };
  const pluginFailed = {
    cardId: PLUGIN_ID, action: PLUGIN_ACTION, phase: 'failed',
    data: { pendingBuilds: ['esbuild@0.25.0', 'sharp'], errorCode: 'build-blocked' }
  };
  const view2 = {
    proposals: { [PAGE_ID]: pageProposal(), [PLUGIN_ID]: pluginProposal() },
    decisions: { [PAGE_ID]: pageFailed, [PLUGIN_ID]: pluginFailed }
  };
  assert.equal(activity.update({ seq: 6, key: 'actionCards', value: clone(view2) }), true,
    '单键增量必须更新动作卡');
  assert.deepEqual(clone(activity.actionCards.get(PAGE_ID)), expectedPage({
    phase: 'failed', customLocation: '放在左侧栏', application: 'restart-required'
  }), '页面卡必须保留提案 slot 并合入 decision 字段');
  assert.deepEqual(clone(activity.actionCards.get(PLUGIN_ID)), expectedPlugin({
    phase: 'failed', pendingBuilds: ['esbuild@0.25.0', 'sharp']
  }), '插件卡必须投影 pendingBuilds 且默认 application 为空串');

  // changes 增量：最新 decision 替换旧字段，不得残留 pendingBuilds。
  const view3 = {
    proposals: { [PAGE_ID]: pageProposal(), [PLUGIN_ID]: pluginProposal() },
    decisions: {
      [PAGE_ID]: pageFailed,
      [PLUGIN_ID]: { cardId: PLUGIN_ID, action: PLUGIN_ACTION, phase: 'enabled', data: { application: 'restart-required' } }
    }
  };
  assert.equal(activity.update({ seq: 7, changes: [{ key: 'actionCards', val: clone(view3) }] }), true,
    'changes 增量必须更新动作卡');
  assert.deepEqual(clone(activity.actionCards.get(PLUGIN_ID)), expectedPlugin({
    phase: 'enabled', application: 'restart-required', pendingBuilds: []
  }), '最新 decision 必须重置旧的 pendingBuilds');
  assert.deepEqual(clone(activity.actionCards.get(PAGE_ID)), expectedPage({
    phase: 'failed', customLocation: '放在左侧栏', application: 'restart-required'
  }), '仅更新插件卡时页面卡必须保持不变');
  const stable = entries(activity);

  // 旧帧：较旧或相同序号的快照/增量都必须被忽略。
  assert.equal(activity.update({ seq: 7, key: 'actionCards', value: clone(view1) }), false,
    '同序号单键增量必须忽略');
  assert.equal(activity.update({ seq: 6, changes: [{ key: 'actionCards', val: clone(view1) }] }), false,
    '过期 changes 增量必须忽略');
  activity.snapshot({ asOfSeq: 7, values: { actionCards: clone(view1) } });
  activity.snapshot({ asOfSeq: 6, values: { actionCards: clone(view1) } });
  assert.deepEqual(entries(activity), stable, '旧快照与旧增量不得回滚动作卡');

  // 新快照完整替换提案集合；缺少 actionCards 的快照不得清空已有状态。
  const view4 = {
    proposals: { [PLUGIN_ID]: pluginProposal() },
    decisions: {
      [PLUGIN_ID]: { cardId: PLUGIN_ID, action: PLUGIN_ACTION, phase: 'enabled', data: { application: 'restart-required' } }
    }
  };
  activity.snapshot({ asOfSeq: 8, values: { actionCards: clone(view4) } });
  assert.equal(activity.actionCards.size, 1, '新快照必须完整替换动作卡集合');
  assert.ok(activity.actionCards.has(PLUGIN_ID) && !activity.actionCards.has(PAGE_ID),
    '已被新快照移除的提案不得残留');
  assert.deepEqual(clone(activity.actionCards.get(PLUGIN_ID)), expectedPlugin({
    phase: 'enabled', application: 'restart-required', pendingBuilds: []
  }), '新快照必须投影最新插件卡字段');
  const afterView4 = entries(activity);
  activity.snapshot({ asOfSeq: 9, values: { todos: [{ content: '核对动作卡', status: 'pending' }] } });
  assert.deepEqual(entries(activity), afterView4, '缺少 actionCards 的快照不得清空卡片');
  activity.snapshot({ asOfSeq: 7, values: { actionCards: clone(view1) } });
  assert.deepEqual(entries(activity), afterView4, '较新快照之后的旧快照仍须忽略');

  // 同轮多个提案：cardId 最小者被选中，且最低 id 卡片必须存在。
  const sameTurn = new SessionActivity();
  const highId = 'msg-b-turn4';
  const lowId = 'msg-a-turn4';
  sameTurn.snapshot({
    asOfSeq: 2,
    values: {
      actionCards: {
        proposals: {
          [highId]: pageProposal(highId, 4, { title: '较晚卡片', details: { slot: 'page' } }),
          [lowId]: pageProposal(lowId, 4, { title: '最早卡片', details: { slot: 'sidebar-left', initialContent: '初始内容' } }),
          'msg-c-turn5': pluginProposal('msg-c-turn5', 5)
        },
        decisions: {}
      }
    }
  });
  assert.ok(sameTurn.actionCards.has(lowId), '同轮多个提案必须保留最低 id 卡片');
  assert.ok(!sameTurn.actionCards.has(highId), '同轮较高 id 的提案不得进入可展示卡片');
  const turn4 = [...sameTurn.actionCards.values()].filter(card => card.turn === 4);
  assert.equal(turn4.length, 1, '同一轮只能保留一张动作卡');
  const chosen = cardForTurn(sameTurn.actionCards, 4);
  assert.ok(chosen, '同轮必须能选出一张卡片');
  assert.equal(chosen.cardId, lowId, '同一轮必须选取 cardId 最小的卡片');
  assert.equal(chosen.title, '最早卡片', '同轮选中卡片必须对应最低 cardId');
  assert.equal(chosen.slot, 'sidebar-left');
  assert.equal(chosen.initialContent, '初始内容');
  assert.equal(cardForTurn(sameTurn.actionCards, 5)?.cardId, 'msg-c-turn5', '其他轮次卡片不受影响');

  // 误配 decision：action 与提案不一致时，不得让卡片变为可操作状态。
  const mismatchId = 'msg-mismatch-6';
  const pageMismatch = {
    proposals: { [mismatchId]: pageProposal(mismatchId, 6, { details: { slot: 'page' } }) },
    decisions: {
      [mismatchId]: { cardId: mismatchId, action: PLUGIN_ACTION, phase: 'failed', data: { pendingBuilds: ['esbuild'] } }
    }
  };
  const freshMismatch = new SessionActivity();
  freshMismatch.snapshot({ asOfSeq: 1, values: { actionCards: clone(pageMismatch) } });
  const freshCard = freshMismatch.actionCards.get(mismatchId);
  assert.ok(!actionable(freshCard), '新建实例中的误配 decision 不得使卡片可操作');
  if (freshCard) {
    assert.notEqual(freshCard.action, PLUGIN_ACTION, '误配 decision 不得篡改提案 action');
    assert.notEqual(freshCard.phase, 'failed', '误配 decision 的 phase 不得泄漏到卡片');
  }

  const dismissedView = {
    proposals: { [mismatchId]: pageProposal(mismatchId, 6, { details: { slot: 'page' } }) },
    decisions: {
      [mismatchId]: { cardId: mismatchId, action: PAGE_ACTION, phase: 'dismissed', data: { slot: 'page' } }
    }
  };
  const persistent = new SessionActivity();
  persistent.snapshot({ asOfSeq: 3, values: { actionCards: clone(dismissedView) } });
  assert.equal(persistent.actionCards.get(mismatchId)?.phase, 'dismissed', '有效 decision 必须生效');
  assert.equal(actionable(persistent.actionCards.get(mismatchId)), false, '已忽略卡片不可操作');
  const badUpdate = {
    proposals: { [mismatchId]: pageProposal(mismatchId, 6, { details: { slot: 'page' } }) },
    decisions: {
      [mismatchId]: { cardId: mismatchId, action: PLUGIN_ACTION, phase: 'failed', data: { pendingBuilds: ['esbuild'] } }
    }
  };
  persistent.update({ seq: 4, key: 'actionCards', value: clone(badUpdate) });
  assert.ok(!actionable(persistent.actionCards.get(mismatchId)),
    '误配 decision 不得把已忽略卡片变为可操作');
  const dismissedAfter = persistent.actionCards.get(mismatchId);
  if (dismissedAfter) {
    assert.equal(dismissedAfter.phase, 'dismissed', '误配更新不得覆盖已有有效 decision');
    assert.equal(dismissedAfter.action, PAGE_ACTION);
    assert.deepEqual(dismissedAfter.pendingBuilds, [], '误配 decision 的 pendingBuilds 不得泄漏');
  }

  const pluginMismatch = {
    proposals: { [mismatchId]: pluginProposal(mismatchId, 7) },
    decisions: {
      [mismatchId]: { cardId: mismatchId, action: PAGE_ACTION, phase: 'cancelled', data: { slot: 'page', customLocation: '隐藏位置' } }
    }
  };
  const reverseMismatch = new SessionActivity();
  reverseMismatch.update({ seq: 1, key: 'actionCards', value: clone(pluginMismatch) });
  const reverseCard = reverseMismatch.actionCards.get(mismatchId);
  assert.ok(!actionable(reverseCard), '插件提案搭配页面 decision 不得变为可操作');
  if (reverseCard) {
    assert.notEqual(reverseCard.phase, 'cancelled', '误配 decision 的 phase 不得泄漏到插件卡');
    assert.equal(reverseCard.customLocation, '', '页面专属 decision 字段不得泄漏到插件卡');
  }

  // 跨会话：不同 SessionActivity 实例的卡片与增量互不影响。
  const first = new SessionActivity();
  const second = new SessionActivity();
  first.snapshot({ asOfSeq: 1, values: { actionCards: clone(view1) } });
  const otherId = 'msg-other-9';
  second.snapshot({
    asOfSeq: 1,
    values: {
      actionCards: {
        proposals: { [otherId]: pluginProposal(otherId, 9) },
        decisions: {
          [otherId]: { cardId: otherId, action: PLUGIN_ACTION, phase: 'failed', data: { pendingBuilds: ['only-second'] } }
        }
      }
    }
  });
  assert.notEqual(first.actionCards, second.actionCards, '不同会话不得共享 actionCards 实例');
  assert.equal(first.actionCards.size, 2, '另一会话不得污染当前会话卡片');
  assert.ok(!first.actionCards.has(otherId), '当前会话不得出现其他会话的卡片');
  assert.equal(second.actionCards.size, 1, '新会话只包含自己的卡片');
  assert.ok(!second.actionCards.has(PAGE_ID), '其他会话不得看到当前会话卡片');
  assert.deepEqual(clone(second.actionCards.get(otherId)), expectedPlugin({
    cardId: otherId, turn: 9, phase: 'failed', pendingBuilds: ['only-second']
  }), '跨会话卡片字段必须独立投影');
  first.update({ seq: 2, key: 'actionCards', value: clone(view3) });
  assert.equal(second.actionCards.get(otherId)?.phase, 'failed', '一方的增量不得影响另一方');
  assert.equal(first.actionCards.get(PAGE_ID)?.phase, 'failed');
  assert.deepEqual(clone(first.actionCards.get(PLUGIN_ID)), expectedPlugin({
    phase: 'enabled', application: 'restart-required', pendingBuilds: []
  }));
  assert.equal(second.actionCards.get(otherId)?.application, '');
}

verify(activitySource);

const sourceOf = path => readFileSync(new URL('../'+path,import.meta.url),'utf8');
const hub = sourceOf('appstate/src/main/ets/store/SessionHub.ets');
const shell = sourceOf('phone/src/main/ets/mobile/MobileShell.ets');
const getMethod = (src,name) => src.match(new RegExp('^  (?:private )?(?:async )?'+name+'\\([\\s\\S]*?^  \\}', 'm'))[0];
const api=runInNewContext(stripTypeScriptTypes('new class {\n'+[
  getMethod(hub,'describeCardPlugin'),getMethod(hub,'actOnCard'),getMethod(shell,'cardBody'),getMethod(shell,'replyCards')
].join('\n')+'\n}'),{argsFor:(_,x)=>x,getString:(o,k)=>o?.[k],getBoolean:(o,k)=>o?.[k]});
const page=expectedPage(), plugin=expectedPlugin(), calls=[];
const actionCards=new Map([[PAGE_ID,page],[PLUGIN_ID,plugin]]);
const item={id:'ev-9',artifactTurn:1,feedbackMessageId:PAGE_ID};
const entry={parts:[{kind:'text',item}]};
Object.assign(api,{activeWork:e=>!!e.streaming,snap:{actionCards,trajectory:[item]},activity:{actionCards},
  current:true, hostRevision:1, followEpoch:4, selectedSessionId:'s',unaryReady:true,
  archivedIds:[], pendingCardActions:new Set(), conn:{async call(endpoint,body,options){
    calls.push(clone({endpoint,body,options}));
    return {ok:true,value:{status:endpoint==='actionCards/act'?'settled':'refused'}};
  }}});
const raw='Hello\n\n~~~action-card\n{}\n~~~';
assert.equal(api.cardBody(raw,item.id,false),'Hello');
assert.equal(api.cardBody(raw,'old',false),raw);
assert.equal(api.cardBody(raw,item.id,true),raw);
assert.equal(api.replyCards(entry)[0],page);
assert.equal(api.replyCards({...entry,streaming:true}).length,0);
assert.equal(await api.actOnCard('other',page,'dismiss','',''),false);
assert.equal(await api.actOnCard('s',plugin,'approve','',''),false);
assert.equal(await api.actOnCard('s',page,'create','bad',''),false);
assert.equal(await api.actOnCard('s',{...page,title:'stale'},'dismiss','',''),false);
assert.equal(calls.length,0);
assert.equal(await api.actOnCard('s',plugin,'enable','',''),false);
assert.equal(calls.pop().endpoint,'pluginRecommendations/describe');
assert.equal(calls.length,0);
const first=api.actOnCard('s',page,'create','page','');
assert.equal(await api.actOnCard('s',page,'create','page',''),false);
assert.equal(await first,true);
assert.deepEqual(calls.pop(),{endpoint:'actionCards/act',body:{agentId:'s',cardId:PAGE_ID,verb:'create',payload:{slot:'page'}},options:{allowAuthRetry:false}});
const stale=api.actOnCard('s',page,'dismiss','page','');
api.followEpoch++;
assert.equal(await stale,false);


if (process.argv.includes('--self-test')) {
  const mutations = [
    ['if (value === undefined || seq <= (this.revisions.get(key) ?? -1)) { return false; }',
      'if (value === undefined) { return false; }'],
    ['this.revisions.set(key, seq);', ''],
    ['this.apply(key, getField(values, key), seq);', 'this.apply(key, undefined, seq);'],
    ["getField(item, 'val')", 'undefined'],
    ["getField(frame, 'value')", 'undefined']
  ];
  for (const [before, after] of mutations) {
    const mutant = activitySource.replace(before, after);
    assert.notEqual(mutant, activitySource, '变异未命中：' + before);
    assert.throws(() => verify(mutant), assert.AssertionError, '漏检回归：' + before);
  }
}

console.log('PASS 手机动作卡：两种卡片投影、同轮最低 id、误配 decision、跨会话隔离、旧帧拒绝与自检');
