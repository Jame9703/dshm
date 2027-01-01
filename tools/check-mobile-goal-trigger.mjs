#!/usr/bin/env node
/**
 * 离线回放 .52 自动目标唤醒判定：按 conversation-nodes/{message,inbox}.ts 的
 * 批次 claim 与 waking 规则，验证实时、重放、补页、取消、漏页与负例。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import { SessionActivity, activitySource, compileActivity } from './lib/mobile-session-activity.mjs';

const hub = readFileSync(new URL('../appstate/src/main/ets/store/SessionHub.ets', import.meta.url), 'utf8');
const goalRound = readFileSync(new URL('../phone/src/main/ets/mobile/MobileGoalRound.ets', import.meta.url), 'utf8');
const plain = map => map === undefined ? undefined
  : JSON.parse(JSON.stringify([...map.entries()].map(([seq, round]) => [seq, round]).sort((a, b) => a[0] - b[0])));

const ev = (seq, type, data = {}, extra = {}) => ({ seq, time: 1000 + seq, type, data, ...extra });
const records = events => events.map(event => ({ type: 'event', event }));
const body = id => [{ type: 'text', text: '<goal_round>\nObjective: "secret body ' + id + '"\nRound: 1/5\n</goal_round>' }];
const goalMsg = (id, round = 1, extra = {}) => ({
  id, role: 'user', source: { kind: 'goal', goalId: 'goal-1', revision: 1, round, ...extra }, content: body(id)
});
const humanMsg = (id, text = '手写 <goal_round>Objective: "x"</goal_round>') => ({
  id, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }]
});
const insert = (seq, target, start, inserted = []) =>
  ev(seq, 'agent/inbox/spliced', { target, start, inserted });
const claim = (seq, target, removedCount = 1, start = 0) =>
  ev(seq, 'agent/inbox/spliced', { target, start, removedCount, inserted: [] });
const cancel = (seq, target, removedCount, start = 0, inserted = []) =>
  ev(seq, 'agent/inbox/spliced', { target, start, removedCount, inserted, outcome: 'canceled' });
const turnStart = (seq, turn = 1) => ev(seq, 'turn/start', { turn });
const stepStart = (seq, turn = 1, step = 1) => ev(seq, 'step/start', { turn, step });
const goalEvent = (seq, msg, extra = {}) =>
  ev(seq, 'user/message', { id: msg.id, source: msg.source, content: msg.content }, { surfaceOp: 'append', ...extra });
const live = (events, Session) => {
  const activity = new Session();
  for (const event of events) activity.event(event);
  return activity;
};
const fromHistory = (events, Session, follow = true) => {
  const activity = new Session();
  activity.history(records(events), follow);
  return activity;
};

function verifySource(hubSource, activitySrc) {
  assert.match(hubSource, /goalTriggers\?: Map<number, number>;/, 'HubSnapshot 缺少 goalTriggers 可选字段');
  assert.match(hubSource, /goalTriggers: this\.activity\.goalTriggers,/, 'snapshot 未透传不可变 goalTriggers 引用');
  assert.match(hubSource, /origin === 'goal' && getString\(source, 'goalId'\) && \(getNumber\(source, 'round'\) \?\? 0\) > 0/,
    'goal 消息仍须保持 internal');
  assert.match(hubSource, /this\.activity\.resetGoalTriggers\(\);/, '清理本地缓存须丢弃目标唤醒索引');
  const parse = activitySrc.match(/private parseGoalTrackEvent\([\s\S]*?\n  \}/m);
  assert.ok(parse, '缺少 parseGoalTrackEvent');
  assert.ok(!/'content'|'text'|content|\.text\b/.test(parse[0]), '唤醒判定不得读取或保存正文');
}

function verifyBehavior(Session) {
  // 1. 正常 next-turn claim 唤醒：实时、重放、重复投递与引用稳定性。
  const round1 = [
    insert(1, 'next-turn', 0, [goalMsg('m1', 1)]),
    turnStart(2, 1),
    claim(3, 'next-turn', 1),
    stepStart(4, 1, 1),
    goalEvent(5, goalMsg('m1', 1))
  ];
  const oversized = [...round1.slice(0, 3),claim(4, 'next-turn', 1, Number.MAX_SAFE_INTEGER),round1[4]];
  assert.equal(live(oversized, Session).goalTriggers,undefined, '无效队列坐标必须使旧领取失效');
  const first = live(round1, Session);
  assert.deepEqual(plain(first.goalTriggers), [[5, 1]]);
  const ref1 = first.goalTriggers;
  first.event(round1[4]);
  first.history(records(round1), true);
  assert.equal(first.goalTriggers, ref1, '重复帧与重叠快照不得替换 map 引用');
  assert.deepEqual(plain(first.goalTriggers), [[5, 1]]);

  assert.deepEqual(plain(fromHistory(round1, Session).goalTriggers), [[5, 1]], '整页重放');
  const paged = new Session();
  paged.history(records(round1.slice(0, 3)), true);
  assert.equal(paged.goalTriggers, undefined, '半轮尚未到 goal 消息');
  paged.history(records(round1.slice(3)), true);
  assert.deepEqual(plain(paged.goalTriggers), [[5, 1]], '前后两页实时重放');
  const headFirst = new Session();
  headFirst.history(records(round1.slice(0, 3)), false);
  headFirst.history(records(round1.slice(3)), true);
  assert.deepEqual(plain(headFirst.goalTriggers), [[5, 1]], '旧页先到、新页 follow 补齐');

  // 第二轮触发必须产生新 Map 引用，旧快照引用保持不可变。
  const round2 = [
    ev(6, 'turn/end', { turn: 1, reason: { kind: 'completed' } }),
    insert(7, 'next-turn', 0, [goalMsg('m2', 2)]),
    turnStart(8, 2),
    claim(9, 'next-turn', 1),
    stepStart(10, 2, 1),
    goalEvent(11, goalMsg('m2', 2))
  ];
  for (const event of round2) first.event(event);
  assert.deepEqual(plain(ref1), [[5, 1]], '旧引用不得被修改');
  assert.notEqual(first.goalTriggers, ref1);
  assert.deepEqual(plain(first.goalTriggers), [[5, 1], [11, 2]]);

  // 2. 空闲插话：step 1 由 next-step claim 打开，且 next-turn claimSeq < turnStart。
  const idleSteer = [
    insert(1, 'next-step', 0, [goalMsg('idle', 2)]),
    turnStart(2, 1),
    claim(3, 'next-step', 1),
    stepStart(4, 1, 1),
    goalEvent(5, goalMsg('idle', 2))
  ];
  assert.deepEqual(plain(live(idleSteer, Session).goalTriggers), [[5, 2]], 'idleSteer 唤醒');
  assert.deepEqual(plain(fromHistory(idleSteer, Session).goalTriggers), [[5, 2]], 'idleSteer 重放');

  // 同一 next-step 批次含真人时：首条真人在前，不得把 goal 当空闲唤醒。
  const mixedHuman = [
    insert(1, 'next-step', 0, [humanMsg('h1'), goalMsg('hgoal', 1)]),
    turnStart(2, 1),
    claim(3, 'next-step', 2),
    stepStart(4, 1, 1),
    ev(5, 'user/message', { id: 'h1', source: { kind: 'user' }, content: [{ type: 'text', text: 'hi' }] }, { surfaceOp: 'append' }),
    goalEvent(6, goalMsg('hgoal', 1))
  ];
  assert.equal(live(mixedHuman, Session).goalTriggers, undefined, '真人首条的 next-step 批次不是空闲唤醒');

  // 运行中 step 2 的 next-step steering 不是唤醒。
  const runningSteer = [
    turnStart(1, 1),
    stepStart(2, 1, 1),
    ev(3, 'step/end', { turn: 1, step: 1 }),
    insert(4, 'next-step', 0, [goalMsg('steer', 1)]),
    claim(5, 'next-step', 1),
    stepStart(6, 1, 2),
    goalEvent(7, goalMsg('steer', 1))
  ];
  assert.equal(live(runningSteer, Session).goalTriggers, undefined, '后续 step 的 steering 不唤醒');

  // 同一 step 中 human next-turn 与 goal next-step 同时 claim：nextTurn.claimSeq > turnStart，非空闲。
  const bothClaims = [
    insert(1, 'next-step', 0, [goalMsg('g-step', 1)]),
    insert(2, 'next-turn', 0, [humanMsg('h-turn')]),
    turnStart(3, 1),
    claim(4, 'next-step', 1),
    claim(5, 'next-turn', 1),
    stepStart(6, 1, 1),
    goalEvent(7, goalMsg('g-step', 1))
  ];
  assert.equal(live(bothClaims, Session).goalTriggers, undefined, 'next-turn 也已 claim 时不算空闲');

  // next-step claim 早于本轮 turn/start 同样不是空闲唤醒（claimSeq 必须大于 turnStart）。
  const oldStepClaim = [
    insert(1, 'next-step', 0, [goalMsg('old-step', 1)]),
    claim(2, 'next-step', 1),
    turnStart(3, 1),
    stepStart(4, 1, 1),
    goalEvent(5, goalMsg('old-step', 1))
  ];
  assert.equal(live(oldStepClaim, Session).goalTriggers, undefined, 'claim 早于 turn/start 不唤醒');

  // 3. 取消：canceled 移除不产生 currentClaimed；取消重排插入时移除已 claim 身份。
  const canceled = [
    insert(1, 'next-step', 0, [goalMsg('c1', 1)]),
    turnStart(2, 1),
    cancel(3, 'next-step', 1),
    stepStart(4, 1, 1),
    goalEvent(5, goalMsg('c1', 1))
  ];
  assert.equal(live(canceled, Session).goalTriggers, undefined, '取消的批次不得唤醒');

  const reinserted = [
    insert(1, 'next-step', 0, [goalMsg('c2', 1)]),
    turnStart(2, 1),
    claim(3, 'next-step', 1),
    insert(4, 'next-step', 0, [goalMsg('c2', 1)]),
    stepStart(5, 1, 1),
    goalEvent(6, goalMsg('c2', 1))
  ];
  assert.equal(live(reinserted, Session).goalTriggers, undefined, '重新进入 pending 后不再属于当前 claim');

  // 4. 漏页：窗口从 claim 开始，缺少 insertion/turn start；未知占位不得误认身份。
  const tailOnly = new Session();
  tailOnly.history(records(round1.slice(2)), true);
  assert.equal(tailOnly.goalTriggers, undefined, '缺少前页时不得把未知移除项当成 goal');
  assert.equal(JSON.stringify(tailOnly).includes('secret body'), false, '不得持有正文');
  tailOnly.history(records(round1.slice(0, 2)), false);
  assert.deepEqual(plain(tailOnly.goalTriggers), [[5, 1]], '补页后重算发现真实唤醒');

  // 缺 insertion 但 claim 位置揭示未知队列：goal 插入在未知项之后，claim 2 真的包含 goal。
  const positioned = [
    insert(1, 'next-turn', 1, [goalMsg('pos', 1)]),
    turnStart(2, 1),
    claim(3, 'next-turn', 2),
    stepStart(4, 1, 1),
    goalEvent(5, goalMsg('pos', 1))
  ];
  assert.deepEqual(plain(fromHistory(positioned, Session).goalTriggers), [[5, 1]],
    '按 splice start/removedCount 对齐未知前缀，claim 包含 goal 才唤醒');

  // claim 未移除 goal（只移除了前面的未知项）：不得唤醒。
  const shifted = [
    insert(1, 'next-turn', 1, [goalMsg('shift', 1)]),
    turnStart(2, 1),
    claim(3, 'next-turn', 1),
    stepStart(4, 1, 1),
    goalEvent(5, goalMsg('shift', 1))
  ];
  assert.equal(fromHistory(shifted, Session).goalTriggers, undefined, '仍排在未知项后的 goal 未被 claim');

  // 缺口页（不连续）不得并入，也不得跨缺口误触发。
  const gap = new Session();
  const claimOnly = [
    insert(1, 'next-step', 0, [goalMsg('gap1', 1)]),
    claim(2, 'next-step', 1),
    stepStart(4, 1, 1),
    goalEvent(5, goalMsg('gap1', 1))
  ];
  gap.history(records(claimOnly), true);
  assert.equal(gap.goalTriggers, undefined, '窗口内缺 turn/start 时不触发 idleSteer');
  gap.history(records([turnStart(3, 1)]), false);
  assert.equal(gap.goalTriggers, undefined, '不连续补页不能补齐缺口');
  gap.history(records([insert(1, 'next-step', 0, [goalMsg('gap1', 1)])]), false);
  assert.equal(gap.goalTriggers, undefined, '缺口仍未闭合');
  // 完整桥接页 [1..5] 与当前覆盖 [1?] 重叠，重新补全后可以触发。
  const bridged = new Session();
  bridged.history(records([
    insert(1, 'next-step', 0, [goalMsg('idle2', 1)]),
    turnStart(2, 1),
    claim(3, 'next-step', 1),
    stepStart(4, 1, 1),
    goalEvent(5, goalMsg('idle2', 1))
  ]), true);
  assert.deepEqual(plain(bridged.goalTriggers), [[5, 1]]);

  // 中间重叠且向两侧扩展的快照：左侧补页 + 右侧实时续接都应正确评估。
  const middleFirst = new Session();
  middleFirst.history(records(round1.slice(2, 4)), true);
  assert.equal(middleFirst.goalTriggers, undefined);
  middleFirst.history(records(round1), true);
  assert.deepEqual(plain(middleFirst.goalTriggers), [[5, 1]], '双向扩展窗口');

  // 5. 手写同名、非法来源与替换表面不得触发。
  const handwrittenFlow = [
    insert(1, 'next-turn', 0, [humanMsg('h-write', '<goal_round>\nRound: 1/5\n</goal_round>')]),
    turnStart(2, 1),
    claim(3, 'next-turn', 1),
    stepStart(4, 1, 1),
    ev(5, 'user/message', { id: 'h-write', source: { kind: 'user' }, content: [{ type: 'text', text: '<goal_round>\nRound: 1/5\n</goal_round>' }] }, { surfaceOp: 'append' })
  ];
  assert.equal(live(handwrittenFlow, Session).goalTriggers, undefined, '手写同名 XML 不是目标唤醒');
  const fakeSource = [
    insert(1, 'next-turn', 0, [humanMsg('h-fake')]),
    turnStart(2, 1),
    claim(3, 'next-turn', 1),
    stepStart(4, 1, 1),
    ev(5, 'user/message', { id: 'h-fake', source: { kind: 'user', goalId: 'goal-1', round: 1 }, content: body('h-fake') }, { surfaceOp: 'append' })
  ];
  assert.equal(live(fakeSource, Session).goalTriggers, undefined, 'source.kind=user 即使带同名字段也不触发');

  const invalidGoalSources = [
    { kind: 'goal', goalId: 'g', round: 0 },
    { kind: 'goal', goalId: 'g', round: -1 },
    { kind: 'goal', goalId: 'g', round: 1.5 },
    { kind: 'goal', goalId: 'g', round: '1' },
    { kind: 'goal', goalId: 'g' },
    { kind: 'goal', round: 1 },
    { kind: 'tool-goal', form: 'notice', goalId: 'g', round: 1 }
  ];
  for (let index = 0; index < invalidGoalSources.length; index++) {
    const source = invalidGoalSources[index];
    const id = 'bad-' + index;
    const flow = [
      insert(1, 'next-turn', 0, [goalMsg(id, 1)]),
      turnStart(2, 1),
      claim(3, 'next-turn', 1),
      stepStart(4, 1, 1),
      ev(5, 'user/message', { id, source, content: body(id) }, { surfaceOp: 'append' })
    ];
    assert.equal(live(flow, Session).goalTriggers, undefined, '非法 goal source 不触发 ' + JSON.stringify(source));
  }
  const replaced = round1.map(event => event.type === 'user/message' ? { ...event, surfaceOp: { op: 'replace' } } : event);
  assert.equal(live(replaced, Session).goalTriggers, undefined, '替换型表面事件不触发');
  const missingId = round1.map(event => event.type === 'user/message' ? { ...event, data: { ...event.data, id: 'other' } } : event);
  assert.equal(live(missingId, Session).goalTriggers, undefined, '消息 id 不匹配 claim 身份时不触发');
  const unclaimed = [
    turnStart(1, 1),
    stepStart(2, 1, 1),
    goalEvent(3, goalMsg('free', 1))
  ];
  assert.equal(live(unclaimed, Session).goalTriggers, undefined, '未经 claim 的 goal 消息不触发');

  // 6. 会话隔离、清空与空态不分配。
  const other = new Session();
  const roundOther = [
    insert(1, 'next-turn', 0, [goalMsg('other-msg', 3)]),
    turnStart(2, 1),
    claim(3, 'next-turn', 1),
    stepStart(4, 1, 1),
    goalEvent(5, goalMsg('other-msg', 3))
  ];
  for (const event of roundOther) other.event(event);
  assert.deepEqual(plain(other.goalTriggers), [[5, 3]]);
  assert.deepEqual(plain(first.goalTriggers), [[5, 1], [11, 2]], '不同会话互不污染');
  assert.equal(new Session().goalTriggers, undefined, '空态不分配目标映射');
  const reset = live(round1, Session);
  assert.ok(reset.goalTriggers);
  reset.resetGoalTriggers();
  assert.equal(reset.goalTriggers, undefined, '清空本地缓存后丢弃旧映射');
  const again = live(round1, Session);
  assert.deepEqual(plain(again.goalTriggers), [[5, 1]], '重置后重新回放仍可识别');
  for (const event of round1) reset.event(event);
  assert.deepEqual(plain(reset.goalTriggers), [[5, 1]], '重置不残留旧覆盖状态');

  // 普通上下文/注入消息不触发。
  const contextFlow = [
    insert(1, 'next-turn', 0, [{ id: 'ctx', source: { kind: 'runtime-context' }, content: [] }]),
    turnStart(2, 1),
    claim(3, 'next-turn', 1),
    stepStart(4, 1, 1),
    ev(5, 'user/message', { id: 'ctx', source: { kind: 'runtime-context' }, content: body('ctx') }, { surfaceOp: 'append' })
  ];
  assert.equal(live(contextFlow, Session).goalTriggers, undefined, '非 goal 上下文唤醒不触发');
}

function compileGoalRound(source = goalRound) {
  const code = stripTypeScriptTypes(source.replaceAll('export ', '')) + '\n;({ parseMobileGoalRound })';
  return runInNewContext(code, {});
}

const GOAL_ROUND_TAIL_TEXT = 'Continue working toward the objective in this same session. Treat the current workspace, tool results, and durable session state as authoritative; inspect them instead of assuming earlier narration is still current. Make concrete progress and verify the result. Before claiming completion, gather evidence that the whole objective is achieved, read the current goal, and mark it complete. If work remains, leave the goal active for the next round. Follow the configured goal-tool policy before reporting a blocker.';
const goalRoundBody = (objective, round = 1, limit = 5, tail = GOAL_ROUND_TAIL_TEXT) =>
  '<goal_round>\nObjective: ' + JSON.stringify(objective) + '\nRound: ' + String(round) + '/' + String(limit) +
  '\n\n' + tail + '\n</goal_round>';

function verifyGoalRound(source) {
  assert.match(source, /export interface MobileGoalRound \{[\s\S]*?objective: string;[\s\S]*?round: number;[\s\S]*?limit: number;[\s\S]*?\}/,
    '缺少 MobileGoalRound 接口');
  assert.match(source, /export function parseMobileGoalRound\(body: string, round: number\): MobileGoalRound \| undefined \{/,
    '缺少目标轮次解析函数签名');
  assert.doesNotMatch(source, /^\s*import\s/m, '解析函数必须无导入');
  assert.doesNotMatch(source, /console\.|hilog|maskedDisplay/, '解析函数不得输出日志或处理遮罩');
  assert.doesNotMatch(source, /Continue working toward|Treat the current workspace/, '不得依赖底部英文逐字硬编码');
  const parse = compileGoalRound(source).parseMobileGoalRound;
  assert.equal(typeof parse, 'function');
  const parsePlain = (body, round) => {
    const value = parse(body, round);
    return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
  };

  const multiline = '第一行\n第二行\t"引号" \\ 路径\r\n第三行 🙂';
  const encoded = goalRoundBody(multiline, 2, 7);
  assert.ok(encoded.includes('\\n') && !encoded.includes('第一行\n第二行'), '目标应保持单行 JSON 字段');
  assert.deepEqual(parsePlain(encoded, 2), { objective: multiline, round: 2, limit: 7 }, '多行/引号/反斜杠转义必须正确解码');
  const unicodeEscaped = '<goal_round>\nObjective: "\\u4e2d\\u6587\\ud83d\\ude00"\nRound: 1/1\n\n' +
    GOAL_ROUND_TAIL_TEXT + '\n</goal_round>';
  assert.deepEqual(parsePlain(unicodeEscaped, 1), { objective: '中文😀', round: 1, limit: 1 }, 'JSON unicode/surrogate 转义');
  const sample = parsePlain(goalRoundBody('完成目标 A/B/C', 1, 256), 1);
  assert.deepEqual(sample, { objective: '完成目标 A/B/C', round: 1, limit: 256 });
  assert.deepEqual(Object.keys(sample), ['objective', 'round', 'limit'], '不得返回模板或其他字段');
  assert.equal(JSON.stringify(sample).includes('<goal_round>'), false, '不得泄漏模板');
  assert.equal(parse(goalRoundBody('目标', 3, 3), 3)?.limit, 3, '上限等于轮次合法');
  assert.equal(parse(goalRoundBody('长'.repeat(8192), 1, 5), 1)?.objective.length, 8192, '长度上限内目标合法');

  assert.equal(parse(goalRoundBody('目标', 1, Number.MAX_SAFE_INTEGER), 1).limit, Number.MAX_SAFE_INTEGER);
  const valid = goalRoundBody('目标', 1, 5);
  const badBodies = [
    '', 'x', ' ' + valid, 'prefix\n' + valid, valid + '\n', valid + 'x',
    valid.replace('<goal_round>\n', '<goal_round>\r\n'),
    valid.replace('Objective: ', 'objective: '),
    valid.replace('\nRound: ', '\nround: '),
    valid.replace('\n</goal_round>', ''),
    valid.replace('\n</goal_round>', '\n</goal_rounX>'),
    valid.replace('\n</goal_round>', '\n</goal_round> '),
    valid.replace('\n\n' + GOAL_ROUND_TAIL_TEXT, '\n' + GOAL_ROUND_TAIL_TEXT),
    valid.replace('\n\n' + GOAL_ROUND_TAIL_TEXT, '\n\n\n</goal_round>'),
    valid.replace(GOAL_ROUND_TAIL_TEXT, '<goal_round>' + GOAL_ROUND_TAIL_TEXT),
    valid.replace(GOAL_ROUND_TAIL_TEXT, GOAL_ROUND_TAIL_TEXT.slice(0, -1)),
    valid.replace(GOAL_ROUND_TAIL_TEXT, GOAL_ROUND_TAIL_TEXT + '\nmore'),
    valid.replace(GOAL_ROUND_TAIL_TEXT, GOAL_ROUND_TAIL_TEXT.slice(0, 40)),
    valid.replace(GOAL_ROUND_TAIL_TEXT, 'A'.repeat(20) + '.'),
    valid.replace(GOAL_ROUND_TAIL_TEXT, 'A'.repeat(4097) + '.'),
    valid.replace('Objective: "目标"', 'Objective: 目标'),
    valid.replace('Objective: "目标"', 'Objective: "目标"x'),
    valid.replace('Objective: "目标"', 'Objective: "目标\\q"'),
    valid.replace('Objective: "目标"', 'Objective: "目标\n换行"'),
    valid.replace('Round: 1/5', 'Round: 1/5/6'),
    valid.replace('Round: 1/5', 'Round: 1/5 extra'),
    valid.replace('Round: 1/5', 'Round: 01/5'),
    valid.replace('Round: 1/5', 'Round: 1/05'),
    valid.replace('Round: 1/5', 'Round: 1/1.5'),
    valid.replace('Round: 1/5', 'Round: 1/0'),
    valid.replace('Round: 1/5', 'Round: 1/-5'),
    valid.replace('Round: 1/5', 'Round: 0/5'),
    valid.replace('Round: 1/5', 'Round: 1/' + '9'.repeat(20)),
    valid.replace('Round: 1/5', 'Round: 1/' + String(Number.MAX_SAFE_INTEGER + 1)),
    valid.replace('Round: 1/5', 'Round: 2/5')
  ];
  for (let i = 0; i < badBodies.length; i++) {
    assert.equal(parse(badBodies[i], 1), undefined, '伪造/残缺格式必须拒绝 #' + i);
  }
  const mismatched = goalRoundBody('目标', 2, 5);
  assert.equal(parse(mismatched, 1), undefined, 'round 必须与来源一致');
  for (const badRound of [0, -1, 1.5, NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER + 1, '2', null, undefined]) {
    assert.equal(parse(mismatched, badRound), undefined, '非法 round 必须拒绝: ' + String(badRound));
  }
  for (const badBody of [null, undefined, 1, {}, [], 'x'.repeat(32769), goalRoundBody('目标', 1, 5).repeat(30)]) {
    assert.equal(parse(badBody, 1), undefined, '非法正文必须拒绝');
  }
  assert.equal(parse(goalRoundBody('目标', 3, 2), 3), undefined, '上限不得小于轮次');
  const badObjectives = [
    '', '   ', ' 前导', '尾随 ', '\u0000', '\u001b', '\u007f', '\u0085', '\u000b',
    '\u202e', '\u200b', '\ufeff', '<goal_round>', '</goal_round>', '<GOAL_ROUND>',
    'x\nRound: 2/5', 'x\r\nObjective: evil', 'x\n  round: 2/5', 'x'.repeat(8193)
  ];
  for (const objective of badObjectives) {
    assert.equal(parse(goalRoundBody(objective, 1, 5), 1), undefined,
      '非法目标必须拒绝: ' + JSON.stringify(objective).slice(0, 40));
  }
}

function verify(activitySrc = activitySource, hubSrc = hub, goalRoundSrc = goalRound) {
  verifySource(hubSrc, activitySrc);
  const { SessionActivity: Session } = compileActivity(activitySrc);
  verifyBehavior(Session);
  verifyGoalRound(goalRoundSrc);
}

function verifyRoundSheet() {
  const read = file => readFileSync(new URL('../phone/src/main/ets/mobile/' + file + '.ets', import.meta.url), 'utf8');
  const shell = read('MobileShell');
  const methods = ['messageSessionCurrent','goalRoundEntryLive','openGoalRoundPreview','goalRoundCurrent'].map(name =>
    shell.match(new RegExp('^  private ' + name + '\\([\\s\\S]*?^  }','m'))[0]);
  const parse = compileGoalRound().parseMobileGoalRound;
  let reads = 0;
  const View = runInNewContext(stripTypeScriptTypes([read('MobileSecretDisplay').replaceAll('export ', ''),
    'class View {', ...methods, '} View'].join('\n')), {
    TrajectoryKind:{ MESSAGE:'message' }, Speaker:{ USER:'user' }, $r:id=>id,
    parseMobileGoalRound:(...args)=>{ reads++; return parse(...args); }
  });
  const item = { kind:'message', speaker:'user', internal:true, wireSeq:9,
    body:goalRoundBody('Visit https://guest:example@example.invalid',2,3) };
  const row = { id:'goalTrigger:9',role:'goalTrigger',body:'2',item };
  const snap = { selectedSessionId:'s', trajectory:[item], sessionActionHost:3,
    goalText:'changed since then',goalTriggers:new Map([[9,2]]),connected:true };
  const live = {...snap};
  const ui = Object.assign(new View(), {active:true,detailOpen:true,appForegroundActive:true,sheet:'',
    entriesReady:true,cachedEntries:[row],composerKey:'h:s',composerHost:'h',activeHostId:'h',
    composerSession:'s',connectGeneration:4,snap,hub:{snapshot:()=>live,terminalHostRevision:()=>3},
    cancelComposerFocusRestore(){},getUIContext:()=>({getFocusController:()=>({clearFocus(){}})}),
    showSheet(name){this.sheet=name;}});
  for(const [target,patch] of [[item,{internal:false}],[item,{humanPrompt:true}],[item,{speaker:'assistant'}],
    [row,{role:'user'}],[row,{id:'goalTrigger:8'}],[row,{body:'1'}],[live,{selectedSessionId:'t'}],
    [live,{trajectory:[]}],[live,{goalTriggers:new Map([[9,1]])}],[ui,{cachedEntries:[]}],[ui,{pendingSheetVisible:true}],
    [ui,{sheet:'permission'}],[snap,{sessionActionHost:6}]]){
    const previous=Object.fromEntries(Object.keys(patch).map(k=>[k,target[k]]));
    Object.assign(target,patch);
    ui.openGoalRoundPreview(row);
    assert.equal(reads,0,'unverified trigger cannot read body');
    Object.assign(target,previous);
  }
  ui.openGoalRoundPreview(row);
  assert.equal(reads,1);
  assert.equal(ui.sheet,'goalRound');
  assert.equal(ui.goalRoundText,'Visit https://guest:*******@example.invalid');
  assert.equal(ui.goalRoundNumber,2);
  assert.equal(ui.goalRoundLimit,3);
  assert.equal(ui.goalRoundCurrent(),true);
  live.trajectory=[];
  assert.equal(ui.goalRoundCurrent(),false);
  live.trajectory=[item];
  ui.connectGeneration++;
  assert.equal(ui.goalRoundCurrent(),false);
}
verifyRoundSheet();

verify();
if (process.argv.includes('--self-test')) {
  const mutations = [
    ['activity', 'if (event.spliceTarget === 1) {', 'if (event.spliceTarget === 9) {'],
    ['activity', 'if (this.nextTurn.claimed.has(messageId)) { return true; }', 'if (this.nextTurn.claimed.has(messageId)) { return false; }'],
    ['activity', 'if (this.locationStep !== 1 || turnStart < 0) { return false; }', 'if (false) { return false; }'],
    ['activity', 'if (this.nextStep.firstHumanDefined) { return false; }', 'if (false) { return false; }'],
    ['activity', 'if (removedCount > 0 && !event.spliceCanceled) {', 'if (removedCount > 0) {'],
    ['activity', 'while (lane.pending.length < length) {', 'while (false) {'],
    ['activity', 'if (this.goalFirst > 0) {', 'if (false) {'],
    ['activity', 'if (goalId.length > 0 && id.length > 0 && round !== undefined &&', 'if (id.length > 0 && round !== undefined &&'],
    ['activity', "const appendSurface: boolean = surface === undefined || surfaceKind === 'append';", 'const appendSurface: boolean = true;'],
    ['hub', 'goalTriggers: this.activity.goalTriggers,', 'goalTriggers: undefined,'],
    ['hub', 'this.activity.resetGoalTriggers();', ''],
    ['round', 'if (!body.startsWith(GOAL_ROUND_HEAD)) { return undefined; }', 'if (false) { return undefined; }'],
    ['round', 'if (!body.startsWith(GOAL_ROUND_ROUND, roundMarker)) { return undefined; }', 'if (false) { return undefined; }'],
    ['round', 'if (roundDigits !== String(round)) { return undefined; }', 'if (false) { return undefined; }'],
    ['round', 'if (!Number.isSafeInteger(limit) || limit < round) { return undefined; }',
      'if (!Number.isSafeInteger(limit) || limit < 0) { return undefined; }'],
    ['round', 'if (!Number.isSafeInteger(limit) || limit < round) { return undefined; }',
      'if (limit < round) { return undefined; }'],
    ['round', 'if (!rest.endsWith(GOAL_ROUND_TAIL)) { return undefined; }', 'if (false) { return undefined; }'],
    ['round', 'if (instruction.length < MIN_INSTRUCTION_LENGTH || instruction.length > MAX_INSTRUCTION_LENGTH) {',
      'if (instruction.length > MAX_INSTRUCTION_LENGTH) {'],
    ['round', 'if (instruction.length < MIN_INSTRUCTION_LENGTH || instruction.length > MAX_INSTRUCTION_LENGTH) {',
      'if (instruction.length < MIN_INSTRUCTION_LENGTH) {'],
    ['round', "if (instruction.trim() !== instruction || !instruction.endsWith('.') ||\n    !PRINTABLE_INSTRUCTION.test(instruction) || instruction.indexOf('<') >= 0 || instruction.indexOf('>') >= 0) {\n    return undefined;\n  }",
      "if (instruction.trim() !== instruction) {\n    return undefined;\n  }"],
    ['round', 'if (objective.trim() !== objective) { return undefined; }', 'if (false) { return undefined; }'],
    ['round', 'if (CONTROL_PATTERN.test(objective)) { return undefined; }', 'if (false) { return undefined; }'],
    ['round', 'if (PSEUDO_TAG_PATTERN.test(objective) || PSEUDO_LINE_PATTERN.test(objective)) { return undefined; }',
      'if (false) { return undefined; }'],
    ['round', 'if (objective.length === 0 || objective.length > MAX_OBJECTIVE_LENGTH) { return undefined; }',
      'if (objective.length === 0) { return undefined; }']
  ];
  const originals = { activity: activitySource, hub, round: goalRound };
  for (const [target, before, after] of mutations) {
    const original = originals[target];
    assert.ok(original !== undefined, '未知变异目标: ' + target);
    const mutant = original.replace(before, after);
    assert.notEqual(mutant, original, '变异未命中: ' + before);
    assert.throws(
      () => {
        if (target === 'activity') { verify(mutant, hub, goalRound); }
        else if (target === 'hub') { verify(activitySource, mutant, goalRound); }
        else { verify(activitySource, hub, mutant); }
      },
      assert.AssertionError, '漏检回归: ' + before);
  }
}
console.log('PASS goal-trigger: 实时/重放/双向补页 claim、idleSteer、取消、漏页、手写同名、非法来源、会话隔离与目标轮次正文解析');