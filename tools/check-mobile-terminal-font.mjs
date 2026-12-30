#!/usr/bin/env node
/**
 * 门禁：手机终端字号/字体（.52 ui-theme.terminalFontSize / ui-theme.terminalFontFamily）与用户气泡时间。
 *
 * 上游 .52 事实（已按源码核实，运行时不读取 dist，不依赖 dist 存在）：
 *   dsh-client-ui-theme/src/theme-settings.ts
 *     FONT_SIZE_SPECS.terminal = { field: 'terminalFontSize', variable: '--dsh-terminal-font-size',
 *       min: 10, max: 20, default: 13 }（整数 px）
 *     FONT_FAMILY_FIELDS.terminal = 'terminalFontFamily'，默认 ''
 *   dsh-client-ui-sidebar-terminal/src/client/terminal.tsx
 *     TERMINAL_FONT_STACK = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'
 *     terminalFontFamily('') 使用内置栈，非空时前置用户列表。
 *
 * 覆盖：
 *   1) MobileSettingsCopy.ets 导出 terminalFontSize(raw:string):number，范围/默认值与 .52 一致；
 *      nativeFontList(value, true) 保留终端等宽回退；
 *   2) MobileTerminalPanel.ets 接受 @Prop terminalSize / terminalFamily，输出 transcript 与输入 TextInput 均生效；
 *   3) MobileShell.ets 绑定两项设置并传入 MobileTerminalPanel，用户气泡禁止显示时间，
 *      助手卡片末尾保留 messageTime(entry.at)；
 *   4) 真实源码函数在 VM 中回放（含 messageTime 格式与边界）；
 *   5) --self-test 对内存副本注入变异并确认全部判红。
 *
 * 用法：node tools/check-mobile-terminal-font.mjs [--self-test]
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const FILES = {
  settings: 'phone/src/main/ets/mobile/MobileSettingsCopy.ets',
  panel: 'phone/src/main/ets/mobile/MobileTerminalPanel.ets',
  shell: 'phone/src/main/ets/mobile/MobileShell.ets',
  helpers: 'phone/src/main/ets/mobile/MobileHelpers.ets'
};
const read = rel => readFileSync(ROOT + '/' + rel, 'utf8').replace(/\r\n?/g, '\n');
const must = (cond, message) => { if (!cond) throw new Error(message); };
const escapeRegExp = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function readSources() {
  return {
    settings: read(FILES.settings),
    panel: read(FILES.panel),
    shell: read(FILES.shell),
    helpers: read(FILES.helpers)
  };
}

function skipQuoted(text, index) {
  const quote = text[index];
  let i = index + 1;
  while (i < text.length) {
    if (text[i] === '\\') { i += 2; continue; }
    if (text[i] === quote) return i + 1;
    i++;
  }
  return i;
}

function balancedEnd(text, openIndex) {
  const pairs = { '(': ')', '{': '}', '[': ']' };
  const open = text[openIndex];
  const close = pairs[open];
  if (!close) return -1;
  let depth = 0;
  for (let i = openIndex; i < text.length; i++) {
    const ch = text[i];
    if (ch === "'" || ch === '"' || ch === '`') { i = skipQuoted(text, i) - 1; continue; }
    if (ch === '/' && text[i + 1] === '/') {
      const nl = text.indexOf('\n', i);
      if (nl < 0) return -1;
      i = nl;
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      if (end < 0) return -1;
      i = end + 1;
      continue;
    }
    if (ch === open) depth++;
    else if (ch === close) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

const transcriptToken = 'Text() {\n                if (this.runs.length > 0)';

function extractChain(source, start) {
  const open = source.indexOf('(', start);
  if (open < 0) return null;
  const close = balancedEnd(source, open);
  if (close < 0) return null;
  let cursor = close + 1;
  const body = /^\s*\{/.exec(source.slice(cursor));
  if (body) {
    cursor = balancedEnd(source, cursor + body[0].length - 1) + 1;
    if (!cursor) return null;
  }
  while (cursor < source.length) {
    let i = cursor;
    while (i < source.length && /\s/.test(source[i])) i++;
    if (source[i] !== '.') break;
    i++;
    while (i < source.length && /[A-Za-z0-9_$]/.test(source[i])) i++;
    if (source[i] === '(') {
      const end = balancedEnd(source, i);
      if (end < 0) break;
      i = end + 1;
    }
    cursor = i;
  }
  return { start, end: cursor, text: source.slice(start, cursor) };
}

function findFunction(source, name) {
  const re = new RegExp('(?:^|\\n)((export\\s+)?function\\s+' + escapeRegExp(name) + '\\s*\\([^)]*\\)[^{\\n]*\\{[\\s\\S]*?\\n\\})', 'm');
  const match = re.exec(source);
  if (!match) return null;
  const index = match.index + (match[0].length - match[1].length);
  return { index, text: match[1] };
}

function findCall(source, name) {
  const re = new RegExp('\\b' + escapeRegExp(name) + '\\s*\\(', 'g');
  let match;
  while ((match = re.exec(source))) {
    const open = source.indexOf('(', match.index);
    const close = balancedEnd(source, open);
    if (close >= 0) {
      return {
        start: match.index,
        open,
        close,
        content: source.slice(open + 1, close)
      };
    }
  }
  return null;
}

function splitTopLevel(text) {
  const parts = [];
  let start = 0;
  let depth = 0;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "'" || ch === '"' || ch === '`') { i = skipQuoted(text, i); continue; }
    if (ch === '/' && text[i + 1] === '/') {
      const nl = text.indexOf('\n', i);
      i = nl < 0 ? text.length : nl;
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end < 0 ? text.length : end + 2;
      continue;
    }
    if (ch === '(' || ch === '{' || ch === '[') depth++;
    else if (ch === ')' || ch === '}' || ch === ']') depth--;
    else if (ch === ',' && depth === 0) {
      parts.push(text.slice(start, i).trim());
      start = i + 1;
    }
    i++;
  }
  parts.push(text.slice(start).trim());
  return parts.filter(part => part.length > 0);
}

function indexOfTopLevel(text, target) {
  let depth = 0;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "'" || ch === '"' || ch === '`') { i = skipQuoted(text, i); continue; }
    if (ch === '/' && text[i + 1] === '/') {
      const nl = text.indexOf('\n', i);
      i = nl < 0 ? text.length : nl;
      continue;
    }
    if (ch === '(' || ch === '{' || ch === '[') depth++;
    else if (ch === ')' || ch === '}' || ch === ']') depth--;
    else if (ch === target && depth === 0) return i;
    i++;
  }
  return -1;
}

function parseObjectProps(objectText) {
  const props = new Map();
  for (const part of splitTopLevel(objectText)) {
    const colon = indexOfTopLevel(part, ':');
    if (colon < 0) continue;
    const key = part.slice(0, colon).trim();
    props.set(key, part.slice(colon + 1).trim());
  }
  return props;
}

function objectPropsFromCall(callContent) {
  const open = callContent.indexOf('{');
  must(open >= 0, 'MobileTerminalPanel 调用缺少对象参数');
  const close = balancedEnd(callContent, open);
  must(close > open, 'MobileTerminalPanel 调用对象参数未闭合');
  return parseObjectProps(callContent.slice(open + 1, close));
}

function namedImports(source) {
  const imports = new Map();
  const re = /import\s*(?:type\s+)?\{([\s\S]*?)\}\s*from\s*['"]([^'"]+)['"]\s*;/g;
  let match;
  while ((match = re.exec(source))) {
    const names = match[1].split(',')
      .map(part => part.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0].trim())
      .filter(Boolean);
    const key = match[2];
    imports.set(key, [...(imports.get(key) || []), ...names]);
  }
  return imports;
}

function importIncludes(imports, suffix, name) {
  for (const [specifier, names] of imports) {
    if ((specifier === suffix || specifier.endsWith('/' + suffix) || specifier.endsWith(suffix)) && names.includes(name)) {
      return true;
    }
  }
  return false;
}

const NON_VARIABLES = new Set([
  'this', 'true', 'false', 'null', 'undefined', 'number', 'string', 'boolean', 'void',
  'const', 'let', 'var', 'if', 'else', 'return', 'Math', 'Number', 'String', 'Object', 'Array',
  'JSON', 'new', 'typeof', 'terminalFontSize', 'nativeFontList', 'settingTextValue', 'findSettingItem'
]);

function resolveLocalExpressions(expr, source, beforeIndex) {
  let combined = expr;
  const seen = new Set();
  for (let depth = 0; depth < 2; depth++) {
    const ids = [];
    const reId = /(^|[^.\w$])([A-Za-z_$][\w$]*)/g;
    let match;
    while ((match = reId.exec(combined))) {
      const id = match[2];
      if (!NON_VARIABLES.has(id) && !seen.has(id)) ids.push(id);
    }
    for (const id of ids) {
      seen.add(id);
      const reDecl = new RegExp(
        '(?:^|[\\n;{}\\s])(?:(?:const|let|var)\\s+)?' + escapeRegExp(id) +
        '\\s*(?::\\s*[A-Za-z0-9_$<>\\[\\]| ]+\\s*)?=\\s*([^;]+);', 'g');
      let decl;
      let best = null;
      while ((decl = reDecl.exec(source))) {
        if (decl.index < beforeIndex) best = decl[1].trim();
      }
      if (best !== null) combined += '\n' + best;
    }
  }
  return combined;
}

function satisfiesSetting(combined, kind) {
  const readsSetting = combined.includes('settingTextValue') || combined.includes('findSettingItem');
  if (kind === 'size') {
    return /terminalFontSize\s*\(/.test(combined) && /['"]ui-theme\.terminalFontSize['"]/.test(combined) && readsSetting;
  }
  return /nativeFontList\s*\(/.test(combined) &&
    /['"]ui-theme\.terminalFontFamily['"]/.test(combined) &&
    /,\s*true\s*\)/.test(combined) && readsSetting;
}

function checkStateBinding(shell, varName, kind) {
  const type = kind === 'size' ? 'number' : 'string';
  const declRe = new RegExp('@State\\s+(?:private\\s+)?' + escapeRegExp(varName) + '\\s*:\\s*' + type + '\\s*=\\s*([^;\\n]+);');
  must(declRe.test(shell), 'MobileShell 缺少 @State ' + varName + ': ' + type);
  const reAssign = new RegExp('this\\.' + escapeRegExp(varName) + '\\s*=\\s*([^;]+);', 'g');
  let match;
  const assignments = [];
  while ((match = reAssign.exec(shell))) {
    assignments.push({ index: match.index, expr: match[1].trim() });
  }
  must(assignments.length > 0, 'MobileShell 未给 ' + varName + ' 绑定设置');
  const ok = assignments.some(item => satisfiesSetting(resolveLocalExpressions(item.expr, shell, item.index), kind));
  must(ok, 'MobileShell 的 ' + varName + ' 未从 ' + (kind === 'size'
    ? 'ui-theme.terminalFontSize 经 terminalFontSize 换算'
    : 'ui-theme.terminalFontFamily 经 nativeFontList(..., true) 归一') + ' 赋值');
}

function checkBindingExpression(shell, expr, kind, atIndex, label) {
  const trimmed = expr.trim();
  const state = /^this\.([A-Za-z_$][\w$]*)$/.exec(trimmed);
  if (state) {
    checkStateBinding(shell, state[1], kind);
    return;
  }
  must(satisfiesSetting(trimmed, kind), label + ' 未从对应 Host 设置派生');
  const combined = resolveLocalExpressions(trimmed, shell, atIndex);
  must(satisfiesSetting(combined, kind), label + ' 的本地变量未从对应 Host 设置派生');
}

function findEntryRow(source) {
  const match = /^  ConversationEntryRow\(entry: ConversationEntry\) \{[\s\S]*?^  \}/m.exec(source);
  return match ? { index: match.index, text: match[0] } : null;
}

function userBranchRange(rowText) {
  const marker = rowText.indexOf("entry.role === 'user'");
  if (marker < 0) return null;
  const next = rowText.indexOf("entry.role === 'item'", marker);
  if (next < 0) return null;
  return { start: marker, end: next };
}

function findAssistantCard(source) {
  const match = /^  AssistantTurnCard\(entry: ConversationEntry\) \{[\s\S]*?^  \}/m.exec(source);
  return match ? { index: match.index, text: match[0] } : null;
}

function assistantTimeBlockPattern() {
  return /if \(entry\.at > 0\) \{\n\s+Text\(messageTime\(entry\.at\)\)\n(?:[^\n]*\n)*?\s+\}\n/;
}

function loadSettingsApi(settingsSource) {
  const cleaned = settingsSource.replace(/^export\s+/gm, '');
  const code = stripTypeScriptTypes(
    cleaned + '\n;({ terminalFontSize, nativeFontList, generalSettingVisible, generalItemLabel, generalItemHint, generalSettingValueText })');
  return runInNewContext(code, {});
}

function verifyRuntime(sources) {
  const api = loadSettingsApi(sources.settings);
  must(typeof api.terminalFontSize === 'function', 'VM 中 terminalFontSize 不可调用');
  must(typeof api.nativeFontList === 'function', 'VM 中 nativeFontList 不可调用');
  assert.equal(api.generalSettingVisible('ui-theme.terminalFontSize'), true,
    '手机通用设置必须展示 ui-theme.terminalFontSize');
  assert.equal(api.generalSettingVisible('ui-theme.terminalFontFamily'), true,
    '手机通用设置必须展示 ui-theme.terminalFontFamily');
  assert.equal(api.generalItemLabel('ui-theme.terminalFontSize', ''), '终端字号', '终端字号文案需对照 .52 zh 字典');
  assert.equal(api.generalItemLabel('ui-theme.terminalFontFamily', ''), '终端字体', '终端字体文案需对照 .52 zh 字典');
  assert.equal(api.generalSettingValueText('ui-theme.terminalFontSize', '17'), '17 px',
    '终端字号展示需带 px 单位');
  assert.match(api.generalItemHint('ui-theme.terminalFontSize', ''), /10.*20/, '终端字号提示需包含 10 到 20 范围');

  const exact = [
    ['', 13], ['   ', 13], ['13', 13], ['10', 10], ['20', 20], ['17', 17],
    [' 16 ', 16], ['5', 10], ['25', 20], ['abc', 13], ['NaN', 13]
  ];
  for (const [raw, expected] of exact) {
    const actual = api.terminalFontSize(raw);
    assert.equal(actual, expected, `terminalFontSize(${JSON.stringify(raw)}) 期望 ${expected}，实际 ${actual}`);
  }
  for (const raw of ['0', '-3', '10.2', '13.7', '19.9']) {
    const actual = api.terminalFontSize(raw);
    assert.ok(Number.isInteger(actual) && actual >= 10 && actual <= 20,
      `terminalFontSize(${JSON.stringify(raw)}) 必须是 10..20 整数，实际 ${actual}`);
  }

  // 终端字体：空值回落等宽，非空去引号/去重并在缺少时补 monospace。
  assert.equal(api.nativeFontList('', true), 'monospace', '终端字族留空必须回落 monospace');
  assert.equal(api.nativeFontList('"JetBrains Mono", Menlo', true),
    'JetBrains Mono,Menlo,monospace', '终端字族归一错误');
  assert.equal(api.nativeFontList('monospace, Menlo', true), 'monospace,Menlo', '不得重复追加 monospace');
  assert.equal(api.nativeFontList('Menlo, Menlo', true), 'Menlo,monospace', '终端字族应去重并回退等宽');

  const timeFn = findFunction(sources.helpers, 'messageTime');
  must(timeFn, 'MobileHelpers.ets 缺少 messageTime');
  const messageTime = runInNewContext(
    stripTypeScriptTypes(timeFn.text.replace(/^export\s+/, '') + '\n;messageTime'), {});
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 9, 5, 0).getTime();
  assert.equal(messageTime(today), '今天 09:05', 'messageTime 今日格式错误');
  const other = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 2, 8, 7, 0);
  const expectedOther = `${other.getMonth() + 1}/${other.getDate()} 08:07`;
  assert.equal(messageTime(other.getTime()), expectedOther, 'messageTime 跨日格式错误');
  assert.equal(messageTime(0), '', 'messageTime(0) 应为空串');
}

function verifySettingsSource(sources) {
  const fn = findFunction(sources.settings, 'terminalFontSize');
  must(fn, 'MobileSettingsCopy.ets 缺少 terminalFontSize');
  must(/^export\s+function\s+terminalFontSize\s*\(\s*[A-Za-z_$][\w$]*\s*:\s*string\s*\)\s*:\s*number\s*\{/.test(fn.text),
    'MobileSettingsCopy.ets 必须导出 terminalFontSize(raw: string): number');
}

function modifierArg(chainText, modifier) {
  const idx = chainText.indexOf('.' + modifier + '(');
  if (idx < 0) return null;
  const open = chainText.indexOf('(', idx);
  const close = balancedEnd(chainText, open);
  if (close < 0) return null;
  return chainText.slice(open + 1, close).trim();
}

function panelExprBindsProp(panel, expr, prop) {
  const trimmed = expr.trim();
  if (new RegExp('\\bthis\\.' + escapeRegExp(prop) + '\\b').test(trimmed)) return true;
  const methodCalls = [...trimmed.matchAll(/this\.([A-Za-z_$][\w$]*)\s*\(/g)].map(match => match[1]);
  return methodCalls.some(name => {
    const re = new RegExp('^  (?:private\\s+)?' + escapeRegExp(name) + '\\s*\\([^)]*\\)[^{\\n]*\\{[\\s\\S]*?^  \\}', 'm');
    const found = re.exec(panel);
    return found !== null && new RegExp('\\bthis\\.' + escapeRegExp(prop) + '\\b').test(found[0]);
  });
}

function verifyPanelTextChain(panel, token, label) {
  const index = panel.indexOf(token);
  must(index >= 0, 'MobileTerminalPanel 缺少' + label);
  const chain = extractChain(panel, index);
  must(chain, '无法解析' + label + '属性链');
  const sizeArg = modifierArg(chain.text, 'fontSize');
  must(sizeArg !== null, label + '未设置字号');
  must(panelExprBindsProp(panel, sizeArg, 'terminalSize'), label + '未使用 terminalSize');
  const familyArg = modifierArg(chain.text, 'fontFamily');
  must(familyArg !== null, label + '未设置字体');
  must(panelExprBindsProp(panel, familyArg, 'terminalFamily'), label + '未使用 terminalFamily');
}

function verifyPanelSource(sources) {
  const panel = sources.panel;
  must(/@Prop[^\n;]*\bterminalSize\s*:\s*number\s*=\s*13\s*;/.test(panel),
    'MobileTerminalPanel 缺少 @Prop terminalSize: number = 13');
  const family = /@Prop[^\n;]*\bterminalFamily\s*:\s*string\s*=\s*(['"])([^'"]*)\1\s*;/.exec(panel);
  must(family, 'MobileTerminalPanel 缺少 @Prop terminalFamily: string 默认值');
  const familyDefault = family[2].trim();
  must(familyDefault === '' || familyDefault.toLowerCase().includes('monospace'),
    'MobileTerminalPanel 的 terminalFamily 默认值必须为空或包含 monospace');

  must(panel.includes('Span(this.transcript)') && panel.includes('Span(run.text)'), '终端缺少文本或样式片段');
  verifyPanelTextChain(panel, transcriptToken, '终端输出');
  verifyPanelTextChain(panel, 'TextInput(', '终端输入');
}

function verifyShellSource(sources) {
  const shell = sources.shell;
  const imports = namedImports(shell);
  must(importIncludes(imports, 'MobileSettingsCopy', 'terminalFontSize'),
    'MobileShell 未从 MobileSettingsCopy 导入 terminalFontSize');
  must(importIncludes(imports, 'MobileHelpers', 'messageTime'),
    'MobileShell 未从 MobileHelpers 导入 messageTime');
  must(/['"]ui-theme\.terminalFontSize['"]/.test(shell), 'MobileShell 未绑定 ui-theme.terminalFontSize');
  must(/['"]ui-theme\.terminalFontFamily['"]/.test(shell), 'MobileShell 未绑定 ui-theme.terminalFontFamily');

  const call = findCall(shell, 'MobileTerminalPanel');
  must(call, 'MobileShell 未挂载 MobileTerminalPanel');
  const props = objectPropsFromCall(call.content);
  must(props.has('terminalSize'), 'MobileTerminalPanel 未传入 terminalSize');
  must(props.has('terminalFamily'), 'MobileTerminalPanel 未传入 terminalFamily');
  checkBindingExpression(shell, props.get('terminalSize'), 'size', call.start, 'terminalSize 传参');
  checkBindingExpression(shell, props.get('terminalFamily'), 'family', call.start, 'terminalFamily 传参');

  const row = findEntryRow(shell);
  must(row, 'MobileShell 缺少 ConversationEntryRow');
  const range = userBranchRange(row.text);
  must(range, 'ConversationEntryRow 缺少用户消息分支');
  const branch = row.text.slice(range.start, range.end);
  must(!/messageTime\s*\(/.test(branch), '用户气泡禁止显示 messageTime 时间');
  must(!/\bentry\.at\b/.test(branch), '用户气泡分支禁止引用 entry.at');

  const card = findAssistantCard(shell);
  must(card, 'MobileShell 缺少 AssistantTurnCard');
  const assistantGuard = card.text.search(/if \(entry\.at > 0\) \{\s*Text\(messageTime\(entry\.at\)\)/);
  must(assistantGuard >= 0, '助手卡片末尾必须保留 entry.at > 0 守卫的 messageTime(entry.at)');
  const timeIndex = card.text.indexOf('messageTime(entry.at)');
  const nextTime = card.text.indexOf('messageTime(', timeIndex + 1);
  must(nextTime < 0, '助手卡片时间必须位于末尾，其后不得再出现 messageTime 调用');
  const actionsIndex = card.text.indexOf('chat_copy_reply');
  must(actionsIndex >= 0, '助手卡片缺少回复操作区，无法确认时间位于末尾');
  must(timeIndex > actionsIndex, '助手时间必须位于回复操作区之后的卡片末尾');
}

function verify(sources) {
  verifySettingsSource(sources);
  verifyPanelSource(sources);
  verifyShellSource(sources);
  verifyRuntime(sources);
}

function editFunction(source, name, edit) {
  const found = findFunction(source, name);
  if (!found) return null;
  const changed = edit(found.text);
  if (changed === found.text) return null;
  return source.slice(0, found.index) + changed + source.slice(found.index + found.text.length);
}

function editChainModifier(source, token, modifier, replacement) {
  const index = source.indexOf(token);
  if (index < 0) return null;
  const chain = extractChain(source, index);
  if (!chain) return null;
  const at = chain.text.indexOf('.' + modifier + '(');
  if (at < 0) return null;
  const open = chain.text.indexOf('(', at);
  const close = balancedEnd(chain.text, open);
  if (close < 0) return null;
  const changed = chain.text.slice(0, at) + replacement + chain.text.slice(close + 1);
  if (changed === chain.text) return null;
  return source.slice(0, chain.start) + changed + source.slice(chain.end);
}

function editPanelCall(source, edit) {
  const call = findCall(source, 'MobileTerminalPanel');
  if (!call) return null;
  const changed = edit(call.content);
  if (changed === call.content) return null;
  return source.slice(0, call.open + 1) + changed + source.slice(call.close);
}

function editUserBranch(source, edit) {
  const row = findEntryRow(source);
  if (!row) return null;
  const range = userBranchRange(row.text);
  if (!range) return null;
  const branch = row.text.slice(range.start, range.end);
  const changed = edit(branch);
  if (changed === branch) return null;
  return source.slice(0, row.index + range.start) + changed + source.slice(row.index + range.end);
}

function editAssistantCard(source, edit) {
  const card = findAssistantCard(source);
  if (!card) return null;
  const changed = edit(card.text);
  if (changed === card.text) return null;
  return source.slice(0, card.index) + changed + source.slice(card.index + card.text.length);
}

const MUTANTS = [
  ['terminalFontSize 未导出', s => {
    const out = s.settings.replace(/^export(\s+function\s+terminalFontSize\b)/m, '$1');
    return out === s.settings ? null : { ...s, settings: out };
  }],
  ['terminalFontSize 默认值 13 被改为 14', s => {
    const out = editFunction(s.settings, 'terminalFontSize', fn => fn.replace(/\b13\b/, '14'));
    return out ? { ...s, settings: out } : null;
  }],
  ['terminalFontSize 最小边界 10 被改为 9', s => {
    const out = editFunction(s.settings, 'terminalFontSize', fn => fn.replace(/\b10\b/g, '9'));
    return out ? { ...s, settings: out } : null;
  }],
  ['terminalFontSize 最大边界 20 被改为 21', s => {
    const out = editFunction(s.settings, 'terminalFontSize', fn => fn.replace(/\b20\b/g, '21'));
    return out ? { ...s, settings: out } : null;
  }],
  ['terminalFontSize 退化为固定 13', s => {
    const out = editFunction(s.settings, 'terminalFontSize', fn => fn.replace(/\{[\s\S]*\}$/, '{ return 13; }'));
    return out ? { ...s, settings: out } : null;
  }],
  ['nativeFontList 去掉 monospace 回退', s => {
    const out = s.settings.replace("names.push('monospace');", '/* removed */;');
    return out === s.settings ? null : { ...s, settings: out };
  }],
  ['手机通用设置隐藏终端字号/字体', s => {
    const out = s.settings.replace(
      /key === 'ui-theme\.terminalFontSize' \|\| key === 'ui-theme\.terminalFontFamily'/,
      'false');
    return out === s.settings ? null : { ...s, settings: out };
  }],
  ['MobileTerminalPanel 去掉 @Prop terminalSize', s => {
    const out = s.panel.replace(/(@Prop[^\n;]*\bterminalSize\s*:\s*number)/,
      match => match.replace('@Prop', 'private'));
    return out === s.panel ? null : { ...s, panel: out };
  }],
  ['MobileTerminalPanel terminalSize 默认值改为 12', s => {
    const out = s.panel.replace(/(@Prop[^\n;]*\bterminalSize\s*:\s*number\s*=\s*)13(\s*;)/,
      (_match, before, after) => before + '12' + after);
    return out === s.panel ? null : { ...s, panel: out };
  }],
  ['MobileTerminalPanel terminalFamily 默认值改为 serif', s => {
    const out = s.panel.replace(/(@Prop[^\n;]*\bterminalFamily\s*:\s*string\s*=\s*)(['"])([^'"]*)\2(\s*;)/,
      (_match, before, _quote, _value, after) => before + "'serif'" + after);
    return out === s.panel ? null : { ...s, panel: out };
  }],
  ['终端输出字号仍硬编码', s => {
    const out = editChainModifier(s.panel, transcriptToken, 'fontSize', '.fontSize(13)');
    return out ? { ...s, panel: out } : null;
  }],
  ['终端输出字体仍硬编码', s => {
    const out = editChainModifier(s.panel, transcriptToken, 'fontFamily', ".fontFamily('monospace')");
    return out ? { ...s, panel: out } : null;
  }],
  ['终端输出字号脱离 terminalSize 属性', s => {
    const out = editChainModifier(s.panel, transcriptToken, 'fontSize', '.fontSize(this.terminalLineHeight())');
    return out ? { ...s, panel: out } : null;
  }],
  ['终端输入未使用 terminalSize', s => {
    const out = editChainModifier(s.panel, 'TextInput(', 'fontSize', '');
    return out ? { ...s, panel: out } : null;
  }],
  ['终端输入未使用 terminalFamily', s => {
    const out = editChainModifier(s.panel, 'TextInput(', 'fontFamily', '');
    return out ? { ...s, panel: out } : null;
  }],
  ['MobileShell 未传 terminalSize', s => {
    const out = editPanelCall(s.shell, content => content.replace(/\bterminalSize\s*:/, 'terminalSizeRemoved:'));
    return out ? { ...s, shell: out } : null;
  }],
  ['MobileShell 未传 terminalFamily', s => {
    const out = editPanelCall(s.shell, content => content.replace(/\bterminalFamily\s*:/, 'terminalFamilyRemoved:'));
    return out ? { ...s, shell: out } : null;
  }],
  ['MobileShell 终端字号写死为 13', s => {
    const out = editPanelCall(s.shell, content => {
      if (/\bterminalSize\s*:\s*this\.[A-Za-z_$][\w$]*/.test(content)) {
        return content.replace(/\bterminalSize\s*:\s*this\.[A-Za-z_$][\w$]*/, 'terminalSize: 13');
      }
      return content.replace(/\bterminalSize\s*:\s*[^,}\n]+/, 'terminalSize: 13');
    });
    return out ? { ...s, shell: out } : null;
  }],
  ['MobileShell 终端字体写死为 monospace', s => {
    const out = editPanelCall(s.shell, content => {
      if (/\bterminalFamily\s*:\s*this\.[A-Za-z_$][\w$]*/.test(content)) {
        return content.replace(/\bterminalFamily\s*:\s*this\.[A-Za-z_$][\w$]*/, "terminalFamily: 'monospace'");
      }
      return content.replace(/\bterminalFamily\s*:\s*[^,}\n]+/, "terminalFamily: 'monospace'");
    });
    return out ? { ...s, shell: out } : null;
  }],
  ['MobileShell 绑定了错误的字号键', s => {
    const out = s.shell.replace(/['"]ui-theme\.terminalFontSize['"]/g, "'ui-theme.fontSize'");
    return out === s.shell ? null : { ...s, shell: out };
  }],
  ['MobileShell 绑定了错误的字体键', s => {
    const out = s.shell.replace(/['"]ui-theme\.terminalFontFamily['"]/g, "'ui-theme.codeFontFamily'");
    return out === s.shell ? null : { ...s, shell: out };
  }],
  ['MobileShell 终端字体未强制等宽回退', s => {
    const out = s.shell.replace(
      /(nativeFontList\([^;\n]*ui-theme\.terminalFontFamily[^;\n]*?),\s*true(\s*\))/,
      '$1, false$2');
    return out === s.shell ? null : { ...s, shell: out };
  }],
  ['MobileShell 不再调用 terminalFontSize', s => {
    const out = s.shell.replace(/\bterminalFontSize\s*\(/, 'Number(');
    return out === s.shell ? null : { ...s, shell: out };
  }],
  ['用户气泡仍显示 messageTime(entry.at)', s => {
    const out = editUserBranch(s.shell, branch => {
      const anchor = /(\n      \}\n      \.width\('100%'\)\n      \.alignItems\(HorizontalAlign\.End\))/;
      if (!anchor.test(branch)) return branch;
      return branch.replace(anchor,
        "\n        if (entry.at > 0) {\n          Text(messageTime(entry.at))\n        }\n      }\n      .width('100%')\n      .alignItems(HorizontalAlign.End)");
    });
    return out ? { ...s, shell: out } : null;
  }],
  ['用户气泡仍引用 entry.at 渲染时间', s => {
    const out = editUserBranch(s.shell, branch => branch.replace(
      /(\n      \}\n      \.width\('100%'\)\n      \.alignItems\(HorizontalAlign\.End\))/,
      "\n        if (entry.at > 0) {\n          Text('')\n        }\n      }\n      .width('100%')\n      .alignItems(HorizontalAlign.End)"));
    return out ? { ...s, shell: out } : null;
  }],
  ['助手末尾时间被移除', s => {
    const out = editAssistantCard(s.shell, card => card.replace('Text(messageTime(entry.at))', "Text('')"));
    return out ? { ...s, shell: out } : null;
  }],
  ['助手末尾时间误用 entry.id', s => {
    const out = editAssistantCard(s.shell, card => card.replace('messageTime(entry.at)', 'messageTime(entry.id)'));
    return out ? { ...s, shell: out } : null;
  }],
  ['助手末尾时间移除 entry.at > 0 守卫', s => {
    const out = editAssistantCard(s.shell, card => card.replace(/\bentry\.at\s*>\s*0\b/, 'entry.at >= 0'));
    return out ? { ...s, shell: out } : null;
  }],
  ['助手时间前移出卡片末尾', s => {
    const out = editAssistantCard(s.shell, card => {
      const pattern = assistantTimeBlockPattern();
      if (!pattern.test(card)) return card;
      const removed = card.replace(pattern, '');
      if (removed === card) return card;
      return removed.replace('Column({ space: 6 }) {',
        'Column({ space: 6 }) {\n      if (entry.at > 0) {\n        Text(messageTime(entry.at))\n      }');
    });
    return out ? { ...s, shell: out } : null;
  }]
];

function selfTest(sources) {
  let failures = 0;
  for (const [name, mutate] of MUTANTS) {
    const mutated = mutate(sources);
    if (mutated === null) {
      failures++;
      console.error(`  ✗ ${name}：变异未生效（锚点漂移）`);
      continue;
    }
    let reason = '';
    let rejected = false;
    try {
      verify(mutated);
    } catch (error) {
      rejected = true;
      reason = error instanceof Error ? error.message : String(error);
    }
    if (rejected) {
      console.log(`  ✓ ${name} ⇒ 判红（${reason}）`);
    } else {
      failures++;
      console.error(`  ✗ ${name}：判据没有判红`);
    }
  }
  return failures;
}

const selfTestFlag = process.argv.includes('--self-test');
const sources = readSources();
try {
  verify(sources);
} catch (error) {
  console.error(`❌ 手机终端字体/用户时间门禁未通过：${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
if (selfTestFlag) {
  console.log('--self-test：变异体必须判红 --');
  const failures = selfTest(sources);
  if (failures > 0) {
    console.error(`❌ 自检失败（${failures}）`);
    process.exit(1);
  }
}
console.log(`PASS 手机终端字号/字体（.52 范围 10..20 默认 13、终端字体回退 monospace）与时间显示（用户气泡禁止时间、助手卡片末尾保留时间，${selfTestFlag ? MUTANTS.length + ' 项自测变异' : '基础验证'}）`);