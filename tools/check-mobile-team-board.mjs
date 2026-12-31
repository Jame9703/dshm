#!/usr/bin/env node
/** 校验手机端协作任务板投影：agentTeam 快照/增量、过期拒绝、依赖状态与非法载荷隔离。 */
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { activitySource, compileActivity } from './lib/mobile-session-activity.mjs';

const compile = compileActivity;

const clone = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));

const board1 = {
  enabled: true,
  tasks: [
    { id: 'task-1', revision: 1, subject: '实现任务板', description: '解析 agentTeam 投影', status: 'in_progress',
      blockedBy: [], ownerId: 'session-a', ownerName: '甲', ready: false, writeScopes: ['src'],
      writeScopeWarnings: ['write scopes overlap with task-2'] },
    { id: 'task-2', revision: 1, subject: '实现子面板', description: '关联视图', status: 'in_progress',
      blockedBy: [], ownerId: 'session-b', ownerName: '乙', ready: false, writeScopes: ['src/ui'],
      writeScopeWarnings: ['write scopes overlap with task-1'] },
    { id: 'task-3', revision: 1, subject: '整理文档', description: '等待前两项', status: 'pending',
      blockedBy: ['task-1', 'task-2'], ready: false, writeScopes: ['docs'], writeScopeWarnings: [] },
    { id: 'task-4', revision: 1, subject: '建立脚手架', description: '已完成', status: 'completed',
      blockedBy: [], ownerId: 'session-d', ownerName: '丁', ready: false, writeScopes: ['src'],
      writeScopeWarnings: [] },
    { id: 'task-5', revision: 1, subject: '补充测试', description: '依赖已完成任务', status: 'pending',
      blockedBy: ['task-4'], ownerId: 'session-e', ownerName: '戊', ready: true, writeScopes: ['tests'],
      writeScopeWarnings: [] },
    { id: 'task-6', revision: 1, subject: '联合测试', description: '仍被阻塞', status: 'pending',
      blockedBy: ['task-4', 'task-1'], ownerId: 'session-f', ownerName: '己', ready: false,
      writeScopes: ['tests/unit'], writeScopeWarnings: [] }
  ]
};

const board2 = {
  enabled: false,
  tasks: [
    { id: 'task-1', revision: 2, subject: '实现任务板', description: '解析 agentTeam 投影', status: 'completed',
      blockedBy: [], ownerId: 'session-a', ownerName: '甲', ready: false, writeScopes: ['src'],
      writeScopeWarnings: [] },
    { id: 'task-2', revision: 2, subject: '实现子面板', description: '关联视图', status: 'in_progress',
      blockedBy: [], ownerId: 'session-b', ownerName: '乙', ready: false, writeScopes: ['src/ui'],
      writeScopeWarnings: [] }
  ],
  failure: 'team task "task-9" revision is not contiguous'
};

const board3 = { enabled: false, tasks: [], failure: '' };

const board4 = {
  enabled: true,
  tasks: [
    { id: 'task-1', revision: 2, subject: '实现任务板', description: '解析 agentTeam 投影', status: 'completed',
      blockedBy: [], ownerId: 'session-a', ownerName: '甲', ready: false, writeScopes: ['src'],
      writeScopeWarnings: [] },
    { id: 'task-3', revision: 2, subject: '整理文档', description: '解除阻塞', status: 'pending',
      blockedBy: ['task-1'], ready: true, writeScopes: ['docs'], writeScopeWarnings: [] },
    { id: 'task-4', revision: 1, subject: '建立脚手架', description: '已完成', status: 'completed',
      blockedBy: [], ownerId: 'session-d', ownerName: '丁', ready: false, writeScopes: ['src'],
      writeScopeWarnings: [] }
  ]
};

function expectedBoard(board) {
  return {
    enabled: board.enabled,
    tasks: board.tasks.map(task => ({
      id: task.id, revision: task.revision, subject: task.subject, description: task.description,
      status: task.status, blockedBy: [...task.blockedBy], ownerName: task.ownerName ?? '',
      ownerId: task.ownerId ?? '', ready: task.ready, writeScopes: [...task.writeScopes],
      writeScopeWarnings: [...task.writeScopeWarnings]
    })),
    failure: board.failure ?? ''
  };
}

function badBoard(mutate) {
  const board = clone(board1);
  mutate(board);
  return board;
}

function verify(source = activitySource) {
  const { SessionActivity } = compile(source);
  const blank = new SessionActivity();
  assert.equal(blank.teamBoard, undefined, '初始 teamBoard 必须为 undefined');

  const activity = new SessionActivity();
  activity.snapshot({ asOfSeq: 5, values: { agentTeam: clone(board1) } });
  assert.deepEqual(clone(activity.teamBoard), expectedBoard(board1), 'snapshot 必须投影完整任务板');

  activity.snapshot({ asOfSeq: 4, values: { agentTeam: clone(board2) } });
  assert.deepEqual(clone(activity.teamBoard), expectedBoard(board1), '旧快照不得回滚任务板');
  activity.snapshot({ asOfSeq: 5, values: { agentTeam: clone(board2) } });
  assert.deepEqual(clone(activity.teamBoard), expectedBoard(board1), '同序号快照不得覆盖任务板');

  assert.equal(activity.update({ seq: 5, key: 'agentTeam', value: clone(board2) }), false,
    '同序号单键增量必须忽略');
  assert.deepEqual(clone(activity.teamBoard), expectedBoard(board1));
  assert.equal(activity.update({ seq: 6, key: 'agentTeam', value: clone(board2) }), true,
    '单键增量必须更新任务板');
  assert.deepEqual(clone(activity.teamBoard), expectedBoard(board2), '更新后的状态与失败原因必须完整保留');
  assert.equal(activity.update({ seq: 5, key: 'agentTeam', value: clone(board1) }), false,
    '过期单键增量必须忽略');
  assert.deepEqual(clone(activity.teamBoard), expectedBoard(board2));

  assert.equal(activity.update({ seq: 7, changes: [{ key: 'agentTeam', val: clone(board3) }] }), true,
    'changes 增量必须更新任务板');
  assert.deepEqual(clone(activity.teamBoard), expectedBoard(board3), '空任务板与缺省 failure 必须归一为空串');
  assert.equal(activity.update({ seq: 6, changes: [{ key: 'agentTeam', val: clone(board1) }] }), false,
    '过期 changes 增量必须忽略');
  assert.deepEqual(clone(activity.teamBoard), expectedBoard(board3));
  assert.equal(activity.update({ seq: 7, changes: [{ key: 'agentTeam', val: clone(board1) }] }), false,
    '同序号 changes 增量必须忽略');
  assert.deepEqual(clone(activity.teamBoard), expectedBoard(board3));

  activity.snapshot({ asOfSeq: 8, values: {} });
  assert.deepEqual(clone(activity.teamBoard), expectedBoard(board3), '缺少 agentTeam 的新快照不得清空任务板');

  const malformed = [
    {},
    { enabled: true },
    { enabled: 'yes', tasks: [] },
    { enabled: true, tasks: {} },
    { enabled: true, tasks: [null] },
    { enabled: true, tasks: ['task-1'] },
    { ...clone(board1), failure: 7 },
    badBoard(board => { delete board.tasks[0].id; }),
    badBoard(board => { board.tasks[0].id = ''; }),
    badBoard(board => { board.tasks[0].id = 7; }),
    badBoard(board => { delete board.tasks[0].revision; }),
    badBoard(board => { board.tasks[0].revision = 0; }),
    badBoard(board => { board.tasks[0].revision = 1.5; }),
    badBoard(board => { board.tasks[0].revision = '1'; }),
    badBoard(board => { board.tasks[0].subject = 5; }),
    badBoard(board => { board.tasks[0].description = false; }),
    badBoard(board => { board.tasks[0].status = 5; }),
    badBoard(board => { board.tasks[0].blockedBy = 'task-2'; }),
    badBoard(board => { board.tasks[0].blockedBy = ['task-2', 2]; }),
    badBoard(board => { delete board.tasks[0].blockedBy; }),
    badBoard(board => { board.tasks[0].ownerId = 5; }),
    badBoard(board => { board.tasks[0].ownerName = 5; }),
    badBoard(board => { board.tasks[0].ready = 'true'; }),
    badBoard(board => { delete board.tasks[0].ready; }),
    badBoard(board => { board.tasks[0].writeScopes = 'src'; }),
    badBoard(board => { board.tasks[0].writeScopes = ['src', null]; }),
    badBoard(board => { delete board.tasks[0].writeScopes; }),
    badBoard(board => { board.tasks[0].writeScopeWarnings = 'x'; }),
    badBoard(board => { board.tasks[0].writeScopeWarnings = [1]; }),
    badBoard(board => { delete board.tasks[0].writeScopeWarnings; }),
    badBoard(board => { board.tasks[1].ready = 'yes'; })
  ];
  let seq = 10;
  for (const payload of malformed) {
    assert.equal(activity.update({ seq: seq++, key: 'agentTeam', value: payload }), false,
      '非法任务板必须拒绝：' + JSON.stringify(payload));
    assert.deepEqual(clone(activity.teamBoard), expectedBoard(board3), '非法任务板不得破坏已有状态');
  }

  const invalidForMixed = badBoard(board => { board.tasks[0].revision = '1'; });
  assert.equal(activity.update({
    seq: 40,
    changes: [
      { key: 'agentTeam', val: clone(invalidForMixed) },
      { key: 'todos', val: [{ content: '核对任务板', status: 'pending' }] }
    ]
  }), true, '同帧非法任务板不得阻止其他投影更新');
  assert.deepEqual(clone(activity.teamBoard), expectedBoard(board3), '同帧非法任务板仍须隔离');
  assert.deepEqual(clone(activity.todos), [{ content: '核对任务板', status: 'pending' }],
    '其他投影必须正常应用');

  assert.equal(activity.update({ seq: 9, key: 'agentTeam', value: clone(board4) }), true,
    '被拒的非法投影不得推进序号或污染其他投影的序号');
  assert.deepEqual(clone(activity.teamBoard), expectedBoard(board4), '合法更新必须恢复投影');
  assert.deepEqual(clone(activity.todos), [{ content: '核对任务板', status: 'pending' }]);
  assert.equal(activity.update({ seq: 8, key: 'agentTeam', value: clone(board1) }), false,
    '恢复后的过期更新仍须忽略');
  assert.equal(activity.update({ seq: 9, changes: [{ key: 'agentTeam', val: clone(board1) }] }), false,
    '恢复后的同序号 changes 仍须忽略');
  assert.deepEqual(clone(activity.teamBoard), expectedBoard(board4));

  activity.snapshot({ asOfSeq: 12, values: { agentTeam: clone(board2) } });
  assert.deepEqual(clone(activity.teamBoard), expectedBoard(board2), '较新快照可以推进任务板序号');
  activity.snapshot({ asOfSeq: 11, values: { agentTeam: clone(board4) } });
  assert.deepEqual(clone(activity.teamBoard), expectedBoard(board2), '较新快照之后旧快照仍须忽略');

  const other = new SessionActivity();
  assert.equal(other.teamBoard, undefined, '新实例默认无任务板');
  other.snapshot({ asOfSeq: 1, values: { agentTeam: clone(board4) } });
  assert.deepEqual(clone(other.teamBoard), expectedBoard(board4));
  assert.deepEqual(clone(activity.teamBoard), expectedBoard(board2), '不同会话实例互不污染');
  assert.equal(blank.teamBoard, undefined, '空实例始终保持初始 undefined');
}

verify(activitySource);
const hubSource = readFileSync(new URL('../appstate/src/main/ets/store/SessionHub.ets',import.meta.url),'utf8');
const method = hubSource.match(/^  async setTeamEnabled\([\s\S]+?^  \}/m)[0];
const agent = runInNewContext(stripTypeScriptTypes('new class {\n' + method + '\n}'),{
  argsFor: (name,body)=>body
});
const writes=[];
Object.assign(agent,{selectedSessionId:'qa',unaryReady:true,sessions:[],selectedSubagentParentId:'',
  hostRevision:1,followEpoch:5,activity:{teamBoard:{enabled:false}},
  conn:{async call(...params){ writes.push(clone(params)); return {ok:true}; }}});
assert.equal(await agent.setTeamEnabled('wrong',true),false);
agent.selectedSubagentParentId='parent';
assert.equal(await agent.setTeamEnabled('qa',true),false);
agent.selectedSubagentParentId='';
agent.running=true;
assert.equal(await agent.setTeamEnabled('qa',true),false);
agent.running=false;
assert.equal(await agent.setTeamEnabled('qa',false),true);
assert.equal(writes.length,0);
assert.equal(await agent.setTeamEnabled('qa',true),true);
assert.deepEqual(writes,[['agentTeams/setEnabled',{agentId:'qa',enabled:true},{allowAuthRetry:false}]]);
assert.equal(agent.activity.teamBoard.enabled,false,'不乐观写入投影');
const pending=agent.setTeamEnabled('qa',true);
agent.followEpoch++;
assert.equal(await pending,false,'切换后拒绝迟到确认');
if (process.argv.includes('--self-test')) {
  const mutations = [
    ['if (value === undefined || seq <= (this.revisions.get(key) ?? -1)) { return false; }',
      'if (value === undefined) { return false; }'],
    ['this.revisions.set(key, seq);', ''],
    ["return this.apply(getString(frame, 'key') ?? '', getField(frame, 'value'), seq);",
      "return this.apply(getString(frame, 'key') ?? '', undefined, seq);"],
    ["getField(item, 'val')", 'undefined'],
    ['this.apply(key, getField(values, key), seq);', 'this.apply(key, undefined, seq);']
  ];
  for (const [before, after] of mutations) {
    const mutant = activitySource.replace(before, after);
    assert.notEqual(mutant, activitySource, '变异未命中：' + before);
    assert.throws(() => verify(mutant), assert.AssertionError, '漏检回归：' + before);
  }
  const dropped = activitySource.replace(/this\.teamBoard\s*=\s*(?!undefined\b)[\s\S]*?;/g, 'this.teamBoard = undefined;');
  assert.notEqual(dropped, activitySource, '变异未命中 teamBoard 赋值');
  assert.throws(() => verify(dropped), assert.AssertionError, '漏检回归 teamBoard 赋值');
}
console.log('PASS 手机任务板：agentTeam 快照与增量、过期更新拒绝、多任务依赖状态、失效与投影隔离、自检');
