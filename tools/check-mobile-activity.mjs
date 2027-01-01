#!/usr/bin/env node
/** 执行手机活动标题和详情的生产函数。输入仅为合成事件，不运行任何工具或命令。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const helpers = read('phone/src/main/ets/mobile/MobileHelpers.ets');
const trajectory = read('appstate/src/main/ets/model/Trajectory.ets');
const tools = read('appstate/src/main/ets/model/ToolPresentation.ets');
const present = read('appstate/src/main/ets/model/Present.ets');
const json = read('connection/src/main/ets/protocol/JsonValue.ets');
const strings = ['chat_activity','mobile_add_menu','mobile_goal_toggle'].flatMap(name=>JSON.parse(read('phone/src/main/resources/base/element/'+name+'.json')).string);
const labels = new Map(strings.map(({ name, value }) => ['app.string.' + name, value]));
assert.equal(labels.size, strings.length, '活动文案标识不得重名');

function functions(source, names) {
  return names.map(name => {
    const start = source.indexOf('function ' + name + '(');
    const end = source.indexOf('\n}', start);
    assert(start >= 0 && end > start, '找不到函数 ' + name);
    return source.slice(start, end + 2);
  }).join('\n');
}
function enumOf(source, name) {
  const start = source.indexOf('export enum ' + name + ' {');
  const block = source.slice(start, source.indexOf('\n}', start));
  return Object.fromEntries([...block.matchAll(/(\w+)\s*=\s*'([^']+)'/g)].map(m => [m[1], m[2]]));
}
const deps = [
  functions(trajectory, ['makeItem']),
  functions(tools, ['toolKindOf']),
  functions(present, ['formatBytes', 'formatDuration', 'toolStateLabel']),
  functions(json, ['parseJson', 'getString', 'getArray', 'getField', 'isRecord', 'isStringArray', 'toStringArray'])
].join('\n');
function verify(source) {
  const activity = functions(source, ['isCommandTool', 'activityLine', 'normalizedToolName', 'activitySubject',
    'activityFileName', 'activityArgs', 'withActivitySubject', 'activityDescription', 'withActivitySubjects',
    'toolActionTitle', 'activitySummary', 'repeatedCommandOutput', 'activityDetail']);
  const { makeItem, isCommandTool, activitySummary, activityDetail } = runInNewContext(
    stripTypeScriptTypes(deps + '\n' + activity) + '\n({ makeItem, isCommandTool, activitySummary, activityDetail })', {
      ToolKind: enumOf(tools, 'ToolKind'), ToolState: enumOf(trajectory, 'ToolState'),
      TrajectoryKind: enumOf(trajectory, 'TrajectoryKind'), Speaker: enumOf(trajectory, 'Speaker'),
      $r: key => key, localized: (_, key) => {
        assert.ok(labels.get(key), '缺失文案 ' + key);
        return labels.get(key);
      }
    });
  const tool = args => ({ ...makeItem('t', 'tool', 0), toolName: 'Bash', toolState: 'success', toolArgs: args });
  const summary = (toolName,args,state='success') => activitySummary({
    ...tool(JSON.stringify(args)), toolName, toolState:state
  });
  const raw = (toolName,args,state='success') => activitySummary({
    ...tool(args), toolName, toolState:state
  });
  const hidden = (text, secrets, label) => {
    for (const secret of secrets) {
      assert.ok(!text.includes(secret), label + ' 泄露 ' + secret + '：' + text);
    }
  };
  const detailTitle = item => activityDetail(item).split('\n')[0];

  // 命令类：只显示中文动作；命令、内部名称与原始 JSON 不进入摘要。
  for (const [args, title] of [
    ['pwd', '运行命令'], ['{"command":"echo \\"ok\\"","extra":true}', '运行命令'],
    ['{"description":"Delete everything","command":"rm -rf /secret"}', '运行命令'],
    ['{"description":"列出文件","command":"ls"}', '运行命令 · 列出文件'],
    ['   {"command":', '运行命令'], ['["raw"]', '运行命令'], ['{"cmd":"' + 'x'.repeat(9000) + '"}', '运行命令']
  ]) {
    assert.equal(raw('bash', args), title);
  }
  hidden(raw('bash', '{"description":"Delete everything","command":"rm -rf /secret"}'),
    ['bash', 'Delete', 'rm -rf', '/secret', '{', '}'], '命令摘要');
  hidden(raw('Bash', '{"description":"列出文件","command":"ls"}'),
    ['Bash', 'bash', 'command', 'ls', 'extra', '{', '}'], '命令描述摘要');
  assert.equal(raw('Bash', '{"command":"echo test"}', 'pending'), '等待 · 运行命令');
  assert.equal(raw('pwsh', '{"command":"dir"}', 'running'), '运行中 · 运行命令');
  assert.equal(raw('powershell', '{"command":"dir"}', 'failed'), '失败 · 运行命令');
  assert.equal(raw('run_command', '{"cmd":"pwd"}', 'rejected'), '被拒 · 运行命令');
  for (const state of ['pending', 'running', 'failed', 'rejected']) {
    const item = { ...tool('{"cmd":"pwd"}'), toolName: 'run_command', toolState: state };
    assert.ok(isCommandTool(item));
    assert.ok(activitySummary(item).endsWith('运行命令'));
    assert.ok(activityDetail(item).includes('参数\n{"cmd":"pwd"}'), '详情保留原始参数');
  }

  // 后台任务：不展示 job_id 等随机标识与 reason。
  assert.equal(summary('job_list',{}),'查看后台任务');
  assert.equal(summary('job_list',{limit:5},'running'),'运行中 · 查看后台任务');
  assert.equal(summary('job_output',{job_id:'bash-1'}),'查看后台任务输出');
  assert.equal(summary('job_kill',{job_id:'bash-2',reason:'private'}),'停止后台任务');
  assert.equal(summary('JOB_OUTPUT',{job_id:'bash-3'},'failed'),'失败 · 查看后台任务输出');
  hidden(summary('job_output',{job_id:'bash-1'}), ['job_output','bash-1','job_id','{'], '任务输出摘要');
  hidden(summary('job_kill',{job_id:'bash-2',reason:'private'}), ['job_kill','bash-2','private','reason'], '停止任务摘要');

  for (const [name,title] of Object.entries({
    subagent_fork:'创建分支子代理', session_send_message:'给会话发消息', spawn_teammate:'创建协作队友',
    schedule_delete:'删除定时任务', schedule_update:'更新定时任务', cordis_inspect:'查看插件与提供者',
    cordis_inspect_list:'查看插件与提供者', cordis_inspect_query:'查询运行时状态',
    cordis_inspect_self:'查看已加载插件', lsp:'分析代码'
  })) assert.equal(summary(name, {message:'private', query:'secret',name:'hidden'}),title,name);

  // 终端：不展示 sessionId、name 或输入内容。
  assert.equal(summary('terminal_open',{name:'Juniper',type:'shell'}),'打开终端');
  assert.equal(summary('terminal_send',{sessionId:'pty-1',text:'private input'}),'向终端输入内容');
  assert.equal(summary('terminal_read',{sessionId:'pty-2'},'running'),'运行中 · 查看终端输出');
  assert.equal(summary('terminal_close',{sessionId:'pty-2'},'failed'),'失败 · 关闭终端');
  assert.equal(summary('terminal_signal',{sessionId:'pty-2'},'rejected'),'被拒 · 中断终端程序');
  assert.equal(summary('terminal_list',{}),'查看终端列表');
  hidden(summary('terminal_open',{name:'Juniper',type:'shell'}), ['terminal_open','Juniper','shell','{'], '终端摘要');
  hidden(summary('terminal_send',{sessionId:'pty-1',text:'private input'}), ['terminal_send','pty-1','private input'], '终端输入摘要');

  // 文件与搜索：保留文件名、搜索词与状态。
  assert.equal(summary('read',{file_path:'D:\\work\\中文.txt'}),'读取文件 · 中文.txt');
  assert.equal(summary('Read',{path:'/data/说明.md'}),'读取文件 · 说明.md');
  assert.equal(summary('edit',{file_path:'/data/a.txt',new_string:'hidden'}),'编辑文件 · a.txt');
  assert.equal(summary('write',{file_path:'/data/b.txt',content:'hello'}),'写入文件 · b.txt');
  assert.equal(summary('write',{file_path:'/data/b.txt',content:'x'.repeat(9000)}),'写入文件');
  assert.equal(summary('read_image',{path:'/pictures/m.jpg'}),'查看图片 · m.jpg');
  assert.equal(summary('grep',{pattern:'abc\u202e123'}),'搜索文件内容 · abc 123');
  assert.equal(summary('grep',{pattern:'{"secret":"x"}'}),'搜索文件内容');
  assert.equal(summary('grep',{pattern:'[a-z]+'}),'搜索文件内容 · [a-z]+');
  assert.equal(summary('glob',{pattern:'**/*.md'}),'查找文件 · **/*.md');
  hidden(summary('edit',{file_path:'/data/a.txt',new_string:'hidden'}), ['edit','/data','hidden','new_string'], '编辑摘要');
  hidden(summary('grep',{pattern:'{"secret":"x"}'}), ['secret','{'], '搜索摘要');

  // 网页搜索与阅读：保留搜索词/域名，隐藏完整 URL 与参数。
  assert.equal(summary('web_search',{queries:['A','B']}),'搜索网页 · A、B');
  assert.equal(summary('web_search',{queries:Array.from({length:11},()=> 'q')}),'搜索网页');
  assert.equal(summary('web_fetch',{url:'https://example.com/a?token=private'}),'读取网页 · example.com');
  assert.equal(summary('web_fetch',{url:'https://fake.com@other.com/'}),'读取网页');
  hidden(summary('web_fetch',{url:'https://example.com/a?token=private'}), ['token','private','/a','web_fetch'], '网页摘要');

  // 文档工具：保留文档名与查询词，不展示 doc_* 内部名称、锚点或引文。
  assert.equal(summary('doc_outline',{path:'/work/合同.docx'}),'查看文档目录 · 合同.docx');
  assert.equal(summary('doc_read',{path:'/work/合同.docx'}),'阅读文档内容 · 合同.docx');
  assert.equal(summary('doc_read',{path:'/work/合同.docx',query:'付款'}),'阅读文档内容 · 合同.docx · 付款');
  assert.equal(summary('doc_search',{path:'/work/合同.docx',query:'付款'}),'搜索文档内容 · 合同.docx · 付款');
  assert.equal(summary('doc_reveal',{path:'/work/合同.docx',anchor:'docx:p:3',quote:'secret quote'}),'打开文档原文 · 合同.docx');
  assert.equal(summary('document_convert',{path:'/work/a.xlsx',to:'pdf'}),'转换文档 · a.xlsx');
  assert.equal(summary('document_render',{path:'/work/a.pptx'}),'预览文档 · a.pptx');
  hidden(summary('doc_reveal',{path:'/work/合同.docx',anchor:'docx:p:3',quote:'secret quote'}),
    ['doc_reveal','anchor','docx:p:3','secret quote'], '文档摘要');

  // 提问：不展示问题 ID、题干或选项 JSON。
  assert.equal(summary('ask_user_question',{questions:[{id:'q-1',question:'你选哪个',options:[{label:'A'}]}]}),'向你提问');
  hidden(summary('ask_user_question',{questions:[{id:'q-1',question:'你选哪个'}]}),
    ['ask_user_question','q-1','你选哪个','{'], '提问摘要');

  // 子代理：只展示中文任务描述，不展示代理名、提示词或工具名。
  assert.equal(summary('subagent',{name:'agent-1',description:'调查日志',prompt:'secret prompt'}),'交给子代理处理 · 调查日志');
  assert.equal(summary('subagent',{name:'agent-1',description:'Investigate logs',prompt:'secret prompt'}),'交给子代理处理');
  assert.equal(summary('send_message',{to:'agent-1',message:'secret'}),'给子代理发消息');
  for (const field of ['agent', 'agent_id', 'target']) {
    assert.equal(summary('send_message',{[field]:'lead',message:'secret'}),'给主代理发消息');
    assert.equal(summary('interrupt_agent',{[field]:'lead'}),'停止主代理');
  }
  assert.equal(summary('send_message',{agent:'other',target:'lead',message:'lead'}),'给子代理发消息');
  assert.equal(summary('wait_agent',{to:'agent-1'}),'等待子代理处理');
  assert.equal(summary('interrupt_agent',{to:'agent-1'}),'停止子代理');
  assert.equal(summary('list_agents',{}),'查看子代理列表');
  assert.equal(summary('list_subagent_models',{}),'查看模型服务');
  assert.equal(summary('list_subagent_models',{provider:'a'}),'查看子代理模型');
  assert.equal(summary('list_subagent_models',{provider:'a',model:'b'}),'查看思考强度');
  hidden(summary('subagent',{name:'agent-1',description:'调查日志',prompt:'secret prompt'}),
    ['subagent','agent-1','secret prompt','prompt'], '子代理摘要');

  // 计划、目标与待办：只展示中文动作与状态。
  assert.equal(summary('create_goal',{objective:'secret goal'}),'设定目标');
  assert.equal(summary('get_goal',{}),'查看当前目标');
  assert.equal(summary('update_goal',{rounds:5}),'调整目标');
  assert.equal(summary('exit_plan_mode',{plan:'# secret plan'}),'提交计划');
  assert.equal(summary('exit_plan_mode',{plan:'x'},'running'),'运行中 · 提交计划');
  assert.equal(summary('todo_write',{todos:[{content:'secret todo',status:'pending'}]}),'更新待办清单');
  hidden(summary('exit_plan_mode',{plan:'# secret plan'}), ['exit_plan_mode','secret plan','#'], '计划摘要');
  hidden(summary('todo_write',{todos:[{content:'secret todo'}]}), ['todo_write','secret todo','{'], '待办摘要');

  // 其他已知工具与未知工具：统一中文标题，未知工具绝不回显内部名称或参数。
  assert.equal(summary('present',{files:['/a']}),'展示结果');
  assert.equal(summary('schedule_create',{name:'x'}),'创建定时任务');
  assert.equal(summary('skill',{name:'x'}),'使用技能');
  assert.equal(summary('python',{code:'print(1)'}),'运行代码');
  assert.equal(summary('browser_navigate',{url:'https://example.com'}),'操作浏览器');
  assert.equal(summary('device_tap',{x:1}),'操作设备');
  assert.equal(summary('team_task_list',{}),'处理协作任务');
  assert.equal(summary('session_search',{query:'x'}),'查询对话记录');
  assert.equal(summary('workflow',{name:'x'}),'运行工作流');
  assert.equal(summary('remove',{path:'/a/b.txt'}),'删除文件 · b.txt');
  assert.equal(raw('mystery_tool','{"secret":"value"}'),'执行操作');
  assert.equal(raw('mystery_tool','{"secret":"value"}','failed'),'失败 · 执行操作');
  assert.equal(raw('mcp__vendor__secret','{"a":1}'),'执行操作');
  assert.equal(raw('',''), '执行操作');
  hidden(raw('mystery_tool','{"secret":"value"}'), ['mystery_tool','secret','value','{','}', '已调用'], '未知工具摘要');

  const long = summary('grep', { pattern: 'a'.repeat(127) + '🌈' + 'b'.repeat(1000) });
  assert.ok(long.length <= 140 && long.startsWith('搜索文件内容 · ') && long.endsWith('…') && long.isWellFormed());

  // 详情：中文标题 + 状态，原始参数与完整输出保留给高级用户展开。
  const rawArgs = '{"command":"echo test","args":[1,2]}';
  const output = 'x\n'.repeat(240) + '末行';
  const item = { ...tool(rawArgs), toolOutput: output, body: output, elapsedMs: 1500 };
  const detail = activityDetail(item);
  assert.equal(detailTitle(item), '运行命令 · 成功');
  assert.ok(detail.includes('参数\n' + rawArgs) && detail.includes('输出\n' + output));
  assert.equal(detail.split(output).length, 2, '重复投影的输出只出现一次');
  assert.ok(detail.includes('1.5 s'));
  const csv = 'code,units,price\r\n0017,31,67\r\n0032,43,51\r\n';
  const both = csv + '[stderr]\n' + csv;
  const repeated = { ...item, body: both, toolOutput: both };
  assert.equal(activityDetail(repeated, null, true).split(csv).length, 2);
  assert.ok(activityDetail(repeated).includes(both));
  for (const patch of [{toolState:'failed'}, {toolState:'running'}, {toolName:'read_file'},
    {toolOutput:both.replace('0017','0018')}, {toolOutput:both+'!'}, {toolOutput:both.replace('[stderr]','[stdout]')}]) {
    const other = {...repeated,...patch};
    assert.ok(activityDetail(other, null, true).includes('输出\n'+other.toolOutput));
  }
  const jobItem = { ...tool(JSON.stringify({job_id:'bash-9',reason:'private'})), toolName:'job_output',
    toolOutput:'job output' };
  assert.equal(detailTitle(jobItem), '查看后台任务输出 · 成功');
  hidden(detailTitle(jobItem), ['job_output','bash-9','private'], '任务详情标题');
  assert.ok(activityDetail(jobItem).includes('参数\n{"job_id":"bash-9","reason":"private"}'), '详情保留任务原始参数');
  const failedRead = { ...tool(JSON.stringify({file_path:'/data/中文.txt',content:'hidden'})), toolName:'read',
    toolState:'failed', toolOutput:'permission denied' };
  assert.equal(detailTitle(failedRead), '读取文件 · 中文.txt · 失败');
  const unknownDetail = activityDetail({ ...tool('{"x":1}'), toolName:'weird_tool' });
  assert.equal(unknownDetail.split('\n')[0], '执行操作 · 成功');
  assert.ok(unknownDetail.includes('参数\n{"x":1}'));
  const collapsed = { ...tool('{"cmd":"pwd"}') };
  for (const field of ['body', 'toolOutput']) {
    Object.defineProperty(collapsed, field, { get() { assert.fail('折叠摘要读取了 ' + field); } });
  }
  assert.equal(activitySummary(collapsed), '运行命令');

  // 非工具条目保持既有展示。
  const agent = { ...makeItem('1', 'subagent', 0), title: '调查', subagentName: '分析员', progress: '完成' };
  assert.equal(activitySummary(agent), '智能体已更新 · 调查');
  assert.equal(activityDetail(agent), '调查\n\n分析员\n\n完成');
  const job = { ...makeItem('2', 'job', 0), title: '任务清单', progress: '任务清单', body: '甲\n乙', percent: 50 };
  assert.equal(activitySummary(job), '任务清单');
  assert.equal(activitySummary({ ...job, title: '[完成] 校验' }), '[完成] 校验');
  assert.equal(activityDetail(job), '任务清单\n\n甲\n乙\n\n50%');
  const file = { ...makeItem('3', 'deliverable', 0), fileName: '/test/file', fileSize: 2048, progress: '说明' };
  assert.equal(activitySummary(file), '/test/file');
  assert.equal(activityDetail(file), '/test/file\n\n说明\n\n2.0 KB');
  const goal = { ...makeItem('4', 'goal', 0), title: '目标\n名称', progress: '执行中' };
  const blocked={...goal,goalProgress:'1/1',goalOperation:'block',goalReason:'round-limit'};
  assert.equal(activitySummary(blocked),'已达上限 · 1/1');
  assert.ok(activityDetail(blocked).includes('调高上限'));
  assert.equal(activitySummary({...blocked,goalProgress:'1/2',goalOperation:'edit'}),'目标已更新 · 1/2');
  assert.equal(activitySummary({...goal,goalProgress:'1/2',goalOperation:'resume'}),'目标已继续 · 1/2');
  assert.equal(activitySummary(goal), '目标已更新 · 目标 名称');
  assert.ok(activityDetail(goal).includes('目标\n名称'));
}
verify(helpers);
if (process.argv.includes('--self-test')) {
  for (const [from, replacement] of [
    ["key === 'bash'", "key === 'bash_missing'"],
    ['if (!/[\\u3400-\\u9fff]/.test(text)) {', 'if (false) {'],
    ["if (key === 'job_output') { return localized(context, $r('app.string.chat_job_output')); }",
      "if (key === 'job_output') { return localized(context, $r('app.string.chat_job_output')) + ' · ' + (getString(activityArgs(item), 'job_id') || ''); }"],
    ["if (key === 'terminal_open') { return localized(context, $r('app.string.chat_step_open')); }",
      "if (key === 'terminal_open') { return localized(context, $r('app.string.chat_step_open')) + ' · ' + (getString(activityArgs(item), 'name') || ''); }"],
    ["activitySubject(getString(activityArgs(item), 'pattern') || ''));", "activitySubject(''));"],
    ['trimmed.length > 8192 || parseJson(trimmed) !== undefined', 'false'],
    ["const cleaned: string = text.replace(/[\\x00-\\x1f\\x7f-\\x9f\\u202a-\\u202e\\u2066-\\u2069]/g, ' ');", 'const cleaned: string = text;'],
    ['return activitySubject(trimmed.substring(cut + 1));', 'return activitySubject(trimmed);'],
    ['return toolStateLabel(item.toolState) + \' · \' + title;', 'return title;'],
    ['return localized(context, $r(\'app.string.chat_activity_generic\'));',
      'return item.toolName || localized(context, $r(\'app.string.chat_activity_generic\'));'],
    ['lines.push(toolActionTitle(item, context) + \' · \' + toolStateLabel(item.toolState));',
      'lines.push(item.toolName + \' · \' + toolStateLabel(item.toolState));'],
    ['if (item.toolArgs.length > 0) {', 'if (false) {'],
    ['if (item.toolOutput.length > 0) {', 'if (false) {'],
    ['first === text.slice(pos + marker.length)', 'true'],
    ['if (item.toolArgs.length === 0 || item.toolArgs.length > 8192) {', 'if (item.toolArgs.length === 0) {'],
    ["return withActivitySubject(localized(context, $r('app.string.chat_step_subagent')),\n      activityDescription(activityArgs(item)));",
      "return withActivitySubject(localized(context, $r('app.string.chat_step_subagent')),\n      activitySubject(getString(activityArgs(item), 'prompt') || ''));"]
  ]) {
    const mutant = helpers.replace(from, replacement);
    assert.notEqual(mutant, helpers, '变异未命中 ' + from);
    assert.throws(() => verify(mutant), assert.AssertionError, '漏检回归 ' + from);
  }
}
console.log('PASS 手机活动摘要与详情标题：通俗中文、脱敏、文件名/搜索词/状态保留、原始参数与输出可展开、回归与自检');