#!/usr/bin/env node
/** 隔离 VM 回收：用户技能/斜杠命令管理（E04/E05）的投影、校验、载荷与接线锚点。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const hub = read('appstate/src/main/ets/store/SessionHub.ets');
const shell = read('phone/src/main/ets/mobile/MobileShell.ets');
const model = read('appstate/src/main/ets/model/UserExtensions.ets');
const json = read('connection/src/main/ets/protocol/JsonValue.ets');
const apiSrc = read('connection/src/main/ets/protocol/ExtensionsApi.ets');
const conn = read('connection/src/main/ets/protocol/Connection.ets');
const host = read('hostcore/app/dshm-extensions.cjs');
const barrel = read('appstate/src/main/ets/Index.ets');

const plain = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
const code = [
  json,
  model.replace(/^import .*$/gm, ''),
  '({ parseUserExtensions, extensionNameValid, extensionNameError, commandNameReserved, skillReadOnly, validateSkillDraft, validateCommandDraft, commandUsesArguments, buildSaveSkillPayload, buildSaveCommandPayload, extensionSavedNotice, extensionDeletedNotice, extensionFailureText, RESERVED_COMMAND_NAMES, COMMAND_ARGUMENTS_TOKEN })'
].join('\n').replaceAll('export ', '');
const api = runInNewContext(stripTypeScriptTypes(code), {});

// 1. list 回复投影与形状识别。
const snapshot = api.parseUserExtensions({
  ok: true, home: '/home/u', skillsDir: '/home/u/skills', commandsDir: '/home/u/commands',
  skills: [
    { name: 'code-review', description: '审查代码', whenToUse: '提交前', source: 'user', updatedAt: 10, size: 20, content: '---\n---', body: '正文', error: '' },
    { name: 'builtin-x', description: '内置', source: 'builtin', updatedAt: 0, size: 1, content: 'c', body: 'b', error: '' },
    { description: '缺名', source: 'user' }
  ],
  commands: [
    { name: 'fix', description: '修复', updatedAt: 5, size: 9, content: 'c', body: '修 $ARGUMENTS', error: '' },
    { name: 'broken', description: '', updatedAt: 0, size: 0, content: '', body: '', error: 'frontmatter 未闭合' }
  ]
});
assert.equal(snapshot.known, true);
assert.equal(snapshot.skills.length, 2);
assert.equal(snapshot.skills[0].whenToUse, '提交前');
assert.equal(snapshot.skills[1].source, 'builtin');
assert.equal(snapshot.commands.length, 2);
assert.equal(snapshot.commands[1].error, 'frontmatter 未闭合');
assert.equal(api.parseUserExtensions({ ok: true, skills: [] }).known, false, '缺 commands 数组视为形状未识别');
assert.equal(api.parseUserExtensions({ ok: false, error: 'x' }).known, false);
assert.equal(api.parseUserExtensions(undefined).known, false);

// 2. 名称规则 + 内置只读 + 保留命令。
assert.equal(api.extensionNameValid('code-review_2'), true);
assert.equal(api.extensionNameValid('a'), true);
assert.equal(api.extensionNameValid(''), false);
assert.equal(api.extensionNameValid('Upper'), false);
assert.equal(api.extensionNameValid('1abc'), false);
assert.equal(api.extensionNameValid('bad name'), false);
assert.equal(api.extensionNameValid('a'.repeat(64)), true);
assert.equal(api.extensionNameValid('a'.repeat(65)), false);
assert.equal(api.extensionNameValid('中文'), false);
assert.match(api.extensionNameError('', false), /技能名称/);
assert.match(api.extensionNameError('Bad', true), /命令名称/);
assert.equal(api.extensionNameError('goal', true), '/goal 是内置命令名，请换一个名字。');
assert.equal(api.extensionNameError('goal', false), '', '保留名只限制命令');
assert.deepEqual(plain(api.RESERVED_COMMAND_NAMES), ['goal', 'compact', 'feedback', 'record']);
assert.equal(api.COMMAND_ARGUMENTS_TOKEN, '$ARGUMENTS');
assert.equal(api.skillReadOnly({ source: 'builtin' }), true);
assert.equal(api.skillReadOnly({ source: 'user' }), false);

// 3. 技能草稿预检。
const skills = snapshot.skills;
assert.match(api.validateSkillDraft('code-review', '说明', '正文', '', skills), /已存在同名用户技能/, '新建重名拦截');
assert.match(api.validateSkillDraft('builtin-x', '说明', '正文', '', skills), /内置技能 .* 只读/);
assert.match(api.validateSkillDraft('builtin-x', '说明', '正文', '', skills), /只读/);
assert.equal(api.validateSkillDraft('code-review', '新说明', '新正文', 'code-review', skills), '', '编辑自身允许同名');
assert.equal(api.validateSkillDraft('code-review-2', '说明', '正文', 'code-review', skills), '', '重命名允许');
assert.match(api.validateSkillDraft('Bad Name', '说明', '正文', '', skills), /小写字母开头/);
assert.match(api.validateSkillDraft('new-skill', '   ', '正文', '', skills), /description/);
assert.match(api.validateSkillDraft('new-skill', '说明', '   ', '', skills), /正文不能为空/);
assert.match(api.validateSkillDraft('new-skill', 'x'.repeat(120001), '正文', '', skills), /过长/);
assert.equal(api.validateSkillDraft('new-skill', '说明', '正文', '', skills), '');

// 4. 命令草稿预检：重名、保留名、必填。
const commands = snapshot.commands;
assert.match(api.validateCommandDraft('goal', '说明', '正文', '', commands), /内置命令名/);
assert.match(api.validateCommandDraft('fix', '说明', '正文', '', commands), /已存在同名命令/);
assert.equal(api.validateCommandDraft('fix', '新说明', '新 $ARGUMENTS', 'fix', commands), '', '编辑自身允许');
assert.equal(api.validateCommandDraft('fix2', '说明', '正文', 'fix', commands), '', '重命名为未占用名称允许');
assert.match(api.validateCommandDraft('broken', '说明', '正文', 'fix', commands), /重命名会覆盖/, '重命名覆盖其他已有命令需拦截');
assert.match(api.validateCommandDraft('new-cmd', '', '正文', '', commands), /description/);
assert.match(api.validateCommandDraft('new-cmd', '说明', '  ', '', commands), /提示词不能为空/);
assert.equal(api.validateCommandDraft('new-cmd', '说明', '按 $ARGUMENTS 修复', '', commands), '');
assert.equal(api.commandUsesArguments('按 $ARGUMENTS 修复'), true);
assert.equal(api.commandUsesArguments('固定提示词'), false);

// 5. 请求体与提示文案。
const skillPayload = api.buildSaveSkillPayload('new-skill', '说明', '时机', '正文', 'old-skill');
assert.deepEqual(plain(Object.keys(skillPayload)).sort(), ['body', 'description', 'name', 'originalName', 'whenToUse']);
const commandPayload = api.buildSaveCommandPayload('new-cmd', '说明', '正文 $ARGUMENTS', '');
assert.deepEqual(plain(Object.keys(commandPayload)).sort(), ['body', 'description', 'name']);
assert.match(api.extensionSavedNotice('skill', 's', true), /已创建技能 s/);
assert.match(api.extensionSavedNotice('command', 'c', false), /已保存命令 \/c/);
assert.match(api.extensionDeletedNotice('skill', 's'), /已删除技能 s/);
assert.match(api.extensionDeletedNotice('command', 'c'), /已删除命令 \/c/);
assert.equal(api.extensionFailureText(' 宿主原因 '), '宿主原因');
assert.match(api.extensionFailureText(''), /未完成/);

// 6. 宿主校验规则一致性（静态对照）：名称正则、保留命令、路由、参数占位符。
assert.ok(host.includes("const NAME_RE = /^[a-z][a-z0-9_-]{0,63}$/"), '宿主名称正则已变化，需要同步客户端规则');
assert.ok(host.includes("new Set(['goal', 'compact', 'feedback', 'record'])"), '宿主保留命令已变化，需要同步客户端');
for (const route of ['/dshm-ext/list', '/dshm-ext/save-skill', '/dshm-ext/delete-skill', '/dshm-ext/save-command', '/dshm-ext/delete-command']) {
  assert.ok(host.includes(route), `宿主缺少路由 ${route}`);
  assert.ok(apiSrc.includes(route), `客户端缺少路由 ${route}`);
}
for (const fn of ['listUserExtensions', 'saveUserSkill', 'deleteUserSkill', 'saveUserCommand', 'deleteUserCommand']) {
  assert.ok(apiSrc.includes(`export async function ${fn}(`), `ExtensionsApi 缺少 ${fn}`);
  assert.ok(conn.includes(`async ${fn}(`), `Connection 缺少 ${fn}`);
}
assert.ok(apiSrc.includes("'origin': address.origin") && apiSrc.includes("header['content-type'] = 'application/json'"), '同源/JSON 头缺失');
assert.ok(apiSrc.includes('extensionsHostAvailable') && apiSrc.includes('/^127\\.0\\.0\\.1:\\d{1,5}$/.test(address.authority)'), '必须限制本机回环 Host');
assert.ok(conn.includes('extensionsAvailable(): boolean'), 'Connection 缺少 extensionsAvailable');
assert.ok(conn.includes('this.address === address && this.mux === mux && this.jar === jar'), '连接变化后的过期回复校验缺失');

// 7. Hub 接线与界面入口锚点。
for (const sig of [
  'async refreshUserExtensions(): Promise<void>',
  'async saveUserSkillDraft(name: string, description: string, whenToUse: string, body: string,',
  'async deleteUserSkillByName(name: string): Promise<boolean>',
  'async saveUserCommandDraft(name: string, description: string, body: string, originalName: string): Promise<boolean>',
  'async deleteUserCommandByName(name: string): Promise<boolean>'
]) {
  assert.ok(hub.includes(sig), `Hub 缺少 ${sig}`);
}
assert.ok(hub.includes('await this.refreshSkills();') && hub.includes('await this.refreshCommands();'), '保存/删除后未刷新技能与命令清单');
assert.ok(shell.includes('this.hub.refreshUserExtensions()'), '进入技能页未刷新用户扩展');
assert.ok(shell.includes('this.hub.saveUserSkillDraft('), '界面缺少保存技能调用');
assert.ok(shell.includes('this.hub.saveUserCommandDraft('), '界面缺少保存命令调用');
assert.ok(shell.includes('this.hub.deleteUserSkillByName('), '界面缺少删除技能调用');
assert.ok(shell.includes('this.hub.deleteUserCommandByName('), '界面缺少删除命令调用');
assert.ok(shell.includes('this.UserExtensionsManager()'), '技能页未挂载用户扩展管理');
assert.ok(shell.includes("'命令提示词，可用 $ARGUMENTS 接收参数'"), '命令编辑器缺少 $ARGUMENTS 说明');
assert.ok(shell.includes('skillReadOnly(skill)'), '界面未区分内置只读技能');
assert.ok(shell.includes('commandNameReserved(command.name)'), '界面未禁用保留命令的编辑/删除');
assert.ok(shell.includes('确认删除'), '界面缺少删除确认');
assert.ok(shell.includes('查看全文'), '界面缺少完整说明查看');
assert.ok(barrel.includes('parseUserExtensions') && barrel.includes('validateCommandDraft'), 'appstate 入口未导出扩展模型');

console.log('PASS Mobile user extensions: skill/command validation, payloads, host parity and UI anchors');
