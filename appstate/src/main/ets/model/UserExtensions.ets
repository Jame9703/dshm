/**
 * 用户技能与用户斜杠命令管理的呈现层契约（E04/E05）。
 *
 * 数据来自本机 Host 的 `/dshm-ext/list` 回复：
 *   { ok, home, skillsDir, commandsDir,
 *     skills:   [{ name, description, whenToUse, source: 'builtin'|'user', updatedAt, size, content, body, error }],
 *     commands: [{ name, description, updatedAt, size, content, body, error }] }
 *
 * 保存/删除由宿主 `dshm-extensions.cjs` 负责落盘与最终校验；本文件只做：
 *   1) 回复投影与形状识别；2) 在提交前本地拦截明显无效的名称/正文，避免无谓请求；
 *   3) 生成与宿主一致的 save-skill / save-command 请求体字段。
 * 内置技能保持只读（source === 'builtin' 或命中内置只读名单时不可编辑/删除）。
 */

import { getArray, getBoolean, getNumber, getString, isRecord } from 'connection';

export interface UserSkillRow {
  name: string;
  description: string;
  whenToUse: string;
  source: string;
  updatedAt: number;
  size: number;
  content: string;
  body: string;
  error: string;
}

export interface UserCommandRow {
  name: string;
  description: string;
  updatedAt: number;
  size: number;
  content: string;
  body: string;
  error: string;
}

export interface UserExtensionsSnapshot {
  known: boolean;
  home: string;
  skillsDir: string;
  commandsDir: string;
  skills: UserSkillRow[];
  commands: UserCommandRow[];
}

/** 与宿主 dshm-extensions.cjs 一致的名称规则：小写字母开头，a-z0-9_-，≤64。 */
export const EXTENSION_NAME_PATTERN: string = '^[a-z][a-z0-9_-]{0,63}$';
/** 宿主保留的命令名（不可新建/删除，避免覆盖内置 /goal 等）。 */
export const RESERVED_COMMAND_NAMES: string[] = ['goal', 'compact', 'feedback', 'record'];
/** 命令提示词参数占位符。 */
export const COMMAND_ARGUMENTS_TOKEN: string = '$ARGUMENTS';

export function extensionNameValid(name: string): boolean {
  if (name.length === 0 || name.length > 64) {
    return false;
  }
  const first: string = name.charAt(0);
  if (first < 'a' || first > 'z') {
    return false;
  }
  for (let i = 1; i < name.length; i++) {
    const ch: string = name.charAt(i);
    const lower: boolean = ch >= 'a' && ch <= 'z';
    const digit: boolean = ch >= '0' && ch <= '9';
    if (!lower && !digit && ch !== '_' && ch !== '-') {
      return false;
    }
  }
  return true;
}

export function commandNameReserved(name: string): boolean {
  return RESERVED_COMMAND_NAMES.indexOf(name) >= 0;
}

/** 名称预检：返回中文错误，空串代表通过。保留命令只对命令生效。 */
export function extensionNameError(name: string, isCommand: boolean): string {
  if (name.length === 0) {
    return isCommand ? '请填写命令名称。' : '请填写技能名称。';
  }
  if (!extensionNameValid(name)) {
    return isCommand
      ? '命令名称必须是小写字母开头，仅含小写字母、数字、下划线或连字符，且不超过 64 个字符。'
      : '技能名称必须是小写字母开头，仅含小写字母、数字、下划线或连字符，且不超过 64 个字符。';
  }
  if (isCommand && commandNameReserved(name)) {
    return `/${name} 是内置命令名，请换一个名字。`;
  }
  return '';
}

/** 投影 `/dshm-ext/list` 回复；skills/commands 任一不是数组时 known=false。 */
export function parseUserExtensions(value: Object | undefined): UserExtensionsSnapshot {
  const empty: UserExtensionsSnapshot = {
    known: false, home: '', skillsDir: '', commandsDir: '', skills: [], commands: []
  };
  if (value === undefined || !isRecord(value) || getBoolean(value, 'ok') !== true) {
    return empty;
  }
  const rawSkills: Object[] | undefined = getArray(value, 'skills');
  const rawCommands: Object[] | undefined = getArray(value, 'commands');
  if (rawSkills === undefined || rawCommands === undefined) {
    return empty;
  }
  const skills: UserSkillRow[] = [];
  for (let i = 0; i < rawSkills.length; i++) {
    const one: Object = rawSkills[i];
    const name: string = getString(one, 'name') ?? '';
    if (name.length === 0) {
      continue;
    }
    skills.push({
      name: name,
      description: getString(one, 'description') ?? '',
      whenToUse: getString(one, 'whenToUse') ?? '',
      source: getString(one, 'source') ?? 'user',
      updatedAt: getNumber(one, 'updatedAt') ?? 0,
      size: getNumber(one, 'size') ?? 0,
      content: getString(one, 'content') ?? '',
      body: getString(one, 'body') ?? '',
      error: getString(one, 'error') ?? ''
    });
  }
  const commands: UserCommandRow[] = [];
  for (let i = 0; i < rawCommands.length; i++) {
    const one: Object = rawCommands[i];
    const name: string = getString(one, 'name') ?? '';
    if (name.length === 0) {
      continue;
    }
    commands.push({
      name: name,
      description: getString(one, 'description') ?? '',
      updatedAt: getNumber(one, 'updatedAt') ?? 0,
      size: getNumber(one, 'size') ?? 0,
      content: getString(one, 'content') ?? '',
      body: getString(one, 'body') ?? '',
      error: getString(one, 'error') ?? ''
    });
  }
  return {
    known: true,
    home: getString(value, 'home') ?? '',
    skillsDir: getString(value, 'skillsDir') ?? '',
    commandsDir: getString(value, 'commandsDir') ?? '',
    skills: skills,
    commands: commands
  };
}

/** 内置技能只读，不允许编辑或删除。 */
export function skillReadOnly(skill: UserSkillRow): boolean {
  return skill.source === 'builtin';
}

/** 技能保存预检：名称规则、内置只读、新建时与已有用户技能重名、必填项与长度。 */
export function validateSkillDraft(name: string, description: string, body: string,
  originalName: string, existing: UserSkillRow[]): string {
  const nameError: string = extensionNameError(name, false);
  if (nameError.length > 0) {
    return nameError;
  }
  for (let i = 0; i < existing.length; i++) {
    if (existing[i].name === name) {
      if (skillReadOnly(existing[i])) {
        return `内置技能 ${name} 只读，请换一个名字。`;
      }
      if (originalName.length === 0) {
        return `已存在同名用户技能 ${name}；请直接编辑它，或换一个名字。`;
      }
    }
  }
  if (originalName.length > 0 && originalName !== name) {
    for (let i = 0; i < existing.length; i++) {
      if (existing[i].name === originalName && skillReadOnly(existing[i])) {
        return '内置技能不可重命名。';
      }
    }
  }
  if (description.trim().length === 0) {
    return '请填写技能说明（description）。';
  }
  if (body.trim().length === 0) {
    return '技能正文不能为空。';
  }
  if (description.length + body.length > 120000) {
    return '技能内容过长（上限约 200 KiB）。';
  }
  return '';
}

/** 命令保存预检：名称规则、保留名、新建时与已有命令重名、必填项与长度。 */
export function validateCommandDraft(name: string, description: string, body: string,
  originalName: string, existing: UserCommandRow[]): string {
  const nameError: string = extensionNameError(name, true);
  if (nameError.length > 0) {
    return nameError;
  }
  if (originalName === '' || originalName !== name) {
    for (let i = 0; i < existing.length; i++) {
      if (existing[i].name === name) {
        if (originalName === '') {
          return `已存在同名命令 /${name}；请直接编辑它，或换一个名字。`;
        }
        return `已存在同名命令 /${name}，重命名会覆盖它，请换一个名字。`;
      }
    }
  }
  if (originalName.length > 0 && originalName !== name && commandNameReserved(originalName)) {
    return '内置命令不可重命名。';
  }
  if (description.trim().length === 0) {
    return '请填写命令说明（description）。';
  }
  if (body.trim().length === 0) {
    return '命令提示词不能为空。';
  }
  if (description.length + body.length > 120000) {
    return '命令内容过长（上限约 200 KiB）。';
  }
  return '';
}

/** 命令正文是否使用 $ARGUMENTS 占位符（用于界面提示参数传递方式）。 */
export function commandUsesArguments(body: string): boolean {
  return body.indexOf(COMMAND_ARGUMENTS_TOKEN) >= 0;
}

/** 组装 save-skill 请求体（字段名与宿主 normalizeSkillInput 对齐）。 */
export function buildSaveSkillPayload(name: string, description: string, whenToUse: string,
  body: string, originalName: string): Record<string, Object> {
  const payload: Record<string, Object> = {};
  payload['name'] = name;
  payload['description'] = description;
  payload['whenToUse'] = whenToUse;
  payload['body'] = body;
  if (originalName.length > 0) {
    payload['originalName'] = originalName;
  }
  return payload;
}

/** 组装 save-command 请求体（字段名与宿主 normalizeCommandInput 对齐）。 */
export function buildSaveCommandPayload(name: string, description: string, body: string,
  originalName: string): Record<string, Object> {
  const payload: Record<string, Object> = {};
  payload['name'] = name;
  payload['description'] = description;
  payload['body'] = body;
  if (originalName.length > 0) {
    payload['originalName'] = originalName;
  }
  return payload;
}

/** 宿主回复错误补全：宿主已给出中文原因时原样展示。 */
export function extensionFailureText(error: string): string {
  const trimmed: string = error.trim();
  return trimmed.length > 0 ? trimmed : '操作未完成，请重试。';
}

/** 保存成功后的生效说明：清单已刷新，新会话使用最新技能/命令。 */
export function extensionSavedNotice(kind: string, name: string, isNew: boolean): string {
  if (kind === 'skill') {
    return isNew ? `已创建技能 ${name}。刷新后的技能清单与新会话将使用它。` : `已保存技能 ${name} 的修改。`;
  }
  return isNew ? `已创建命令 /${name}。新会话中可用 /${name} 调用。` : `已保存命令 /${name} 的修改。`;
}

/** 删除成功后的说明。 */
export function extensionDeletedNotice(kind: string, name: string): string {
  return kind === 'skill' ? `已删除技能 ${name}。` : `已删除命令 /${name}。`;
}
