#!/usr/bin/env node
/**
 * 门禁：手机端会话编辑器引用接线（MobileShell × MobileReferenceEditor）。
 * 覆盖：
 *   ① TextArea 只接收 display，onChange 经 draft/revision 守卫与旧选区换回 raw 草稿并防程序回流重复写；
 *   ② raw/display 边界统一于 editorText、光标恢复、选区、建议触发/查询/选中写回、听写预览；
 *   ③ 仅受信会话候选项写回规范 raw 引用，普通程序 editSessionInput 仍按 raw 处理；
 *   ④ 会话引用编辑器对同名异 id、局部解绑与坐标映射满足接线假设；
 *   ⑤ --self-test 内存变异确保检查能发现回退。
 * Usage: node tools/check-mobile-editor-wiring.mjs [--self-test]
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SHELL = 'phone/src/main/ets/mobile/MobileShell.ets';
const EDITOR = 'phone/src/main/ets/mobile/MobileReferenceEditor.ets';
const QUERY = 'phone/src/main/ets/mobile/MobileSuggestionQuery.ets';
const read = path => readFileSync(ROOT + '/' + path, 'utf8').replace(/\r/g, '');
const payload = id => Buffer.from(JSON.stringify(id)).toString('base64url');
const escapeLabel = label => label.replace(/[\\\]]/gu, ch => `\\${ch}`);
const mention = (label, id) => `@[${escapeLabel(label)}](dsh-session:${payload(id)})`;
const idsOf = wire => [...wire.matchAll(/@\[((?:\\.|[^\]\n])+)\]\(dsh-session:([A-Za-z0-9_-]+)\)/gu)]
  .map(match => JSON.parse(Buffer.from(match[2], 'base64url').toString('utf8')));
const plain = value => JSON.parse(JSON.stringify(value));

function compileEditor(source) {
  const js = stripTypeScriptTypes(source).replace(/^export /gm, '');
  return runInNewContext(js + '\n;({ MobileReferenceEditor })', {});
}

function takeMethod(source, name) {
  const match = source.match(new RegExp('^  (?:private )?(?:async )?' + name + '\\([\\s\\S]*?^  \\}', 'm'));
  assert.ok(match, 'missing shell method ' + name);
  return match[0];
}

function compileReferenceSuggestions(shell, querySource, nowMs) {
  const safe = querySource.match(/^export function mobileSuggestionSafeInsert\([\s\S]*?^\}/m);
  assert.ok(safe, 'missing mobileSuggestionSafeInsert');
  const source = [
    'const MOBILE_SUGGESTION_REFERENCE_LIMIT = 20;',
    "const MOBILE_SUGGESTION_SEPARATOR = '\\u0001';",
    safe[0].replace(/^export /, ''),
    'class ReferenceShell {',
    takeMethod(shell, 'referenceSuggestionItems'),
    '}',
    ';({ ReferenceShell })'
  ].join('\n');
  const RealDate = Date;
  class FixedDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(nowMs);
      else super(...args);
    }
    static now() { return nowMs; }
  }
  return runInNewContext(stripTypeScriptTypes(source), { Date: FixedDate }).ReferenceShell;
}

function verify(editorSource = read(EDITOR), shell = read(SHELL), querySource = read(QUERY)) {
  // 1) 引用编辑器契约与接线依赖的纯类行为。
  assert.match(editorSource, /export class MobileReferenceEditor\s*\{/);
  assert.match(editorSource, /readonly display: string;/);
  assert.match(editorSource, /constructor\(wire: string\)/);
  assert.match(editorSource, /toWire\(offset: number\): number/);
  assert.match(editorSource, /toDisplay\(offset: number\): number/);
  assert.match(editorSource, /edit\(next: string, start: number, end: number\): string/);
  assert.equal(/\bany\b|\bunknown\b|\bas\s+[A-Za-z{\[]/.test(editorSource), false, 'MobileReferenceEditor 必须遵守 ArkTS 严格子集');
  const api = compileEditor(editorSource);
  const Editor = api.MobileReferenceEditor;
  const A = mention('同名', 'id-a');
  const B = mention('同名', 'id-b');
  {
    const editor = new Editor('前' + A + '中' + B + '后');
    assert.equal(editor.display, '前@同名中@同名后');
    assert.equal(editor.toWire(0), 0);
    assert.equal(editor.toWire(editor.display.length), ('前' + A + '中' + B + '后').length);
    assert.equal(editor.toDisplay(('前' + A).length), '前@同名'.length, 'raw→display 终点映射');
    const caretBeforeB = ('前@同名中').length;
    assert.equal(editor.toWire(caretBeforeB), ('前' + A + '中').length, 'display→raw 普通边界映射');
    const dropA = editor.edit('前@同名后', 1, 5);
    assert.deepEqual(plain(idsOf(dropA)), ['id-b'], '已知选区只解绑被删引用，不误伤同名会话');
    const editA = editor.edit('前@同后@同名后', 2, 4);
    assert.deepEqual(plain(idsOf(editA)), ['id-b'], '编辑同名引用标签只解绑该实例');
    assert.equal(editA, '前@同后' + B + '后');
    assert.equal(editor.edit('前@同名中@同名后', -1, -1), '前' + A + '中' + B + '后', '未知选区不误改普通边界');
  }

  // 2) MobileShell 静态接线。
  assert.ok(shell.includes("import { MobileReferenceEditor, mobileQuoteDisplay } from './MobileReferenceEditor';"), '需导入编辑器与文档引用显示函数');
  assert.ok(shell.includes('this.quoteBody = maskedDisplay(mobileQuoteDisplay(body));'), '原文预览保留文档中的字面标记');
  assert.ok(shell.includes('maskedDisplay(officeCaption(mobileQuoteDisplay(body)))'), '标签保留原文字面标记并遮蔽敏感字段');
  assert.match(shell, /private composerEditorCacheRaw: string = '';/);
  assert.match(shell, /private composerEditorCache: MobileReferenceEditor \| undefined = undefined;/);
  assert.match(shell, /private composerSelectionStart: number = -1;/);
  assert.match(shell, /private composerSelectionEnd: number = -1;/);

  const editorForRaw = takeMethod(shell, 'editorForRaw');
  assert.ok(editorForRaw.includes('new MobileReferenceEditor(raw)'), '集中构造并缓存映射');
  assert.ok(editorForRaw.includes('this.composerEditorCacheRaw === raw'), '热路径复用缓存，不逐键重扫');
  assert.ok(editorForRaw.includes('this.composerEditorCache = editor'));

  const rawText = takeMethod(shell, 'composerRawText');
  assert.ok(rawText.includes('this.dictationPreview'), '听写预览保持 raw 源');
  assert.ok(rawText.includes('this.sessionInput.text'));

  const editorText = takeMethod(shell, 'editorText');
  assert.ok(editorText.includes('this.editorForRaw(this.dictationPreview).display'), '听写预览按引用显示层呈现');
  assert.ok(editorText.includes('this.editorForRaw(this.sessionInput.text).display'), 'TextArea 只呈现 display');

  const onChangeLine = shell.match(/\.onChange\((.*)\)\s*\n/);
  assert.ok(shell.includes('.onChange(this.composerEditSink(this.sessionInput, this.editorRevision))'), 'onChange 需绑定当前草稿与修订号');
  assert.equal(/\.onChange\(\(text: string\): void => \{ this\.editSessionInput\(text\); \}\)/.test(shell), false,
    'TextArea onChange 不得把 display 直接当 raw 写入');

  const editSink = takeMethod(shell, 'composerEditSink');
  assert.ok(editSink.includes('this.editSessionFromEditor(draft, revision, text)'));

  const editFromEditor = takeMethod(shell, 'editSessionFromEditor');
  assert.ok(editFromEditor.includes('if (draft !== this.sessionInput || revision !== this.editorRevision)'),
    '防串会话与过期回调');
  assert.ok(editFromEditor.includes('if (displayText === oldDisplay)'), '防程序回流重复写');
  assert.ok(editFromEditor.includes('editor.edit(displayText, this.composerSelectionStart, this.composerSelectionEnd)'),
    '使用编辑前保存的旧选区做 raw/display 换算');
  assert.ok(editFromEditor.includes('this.editorForRaw(nextRaw)'), '写回后刷新缓存');
  assert.ok(editFromEditor.includes('draft.edit(nextRaw)'), '草稿保存 raw 串');
  assert.ok(editFromEditor.includes('nextEditor.toWire(nextCaretDisplay)'), '光标按 raw UTF16 坐标保存');
  assert.ok(editFromEditor.includes('this.persistMobileDraft(draft)'), '持久化仍写 raw 草稿');
  assert.ok(editFromEditor.includes('this.composerSelectionStart = caretDisplay;'), '保存新可见选区');

  const editRaw = takeMethod(shell, 'editSessionInput');
  assert.ok(editRaw.includes('this.sessionInput.edit(text)'), '普通程序 editSessionInput 保持 raw 语义');
  for (const call of ['this.editSessionInput(draft.text + before + quote + \'\\n\\n\');',
    'let add = entry.body;', 'this.editSessionInput(draft.text + add);']) {
    assert.ok(shell.includes(call), '非 UI 程序写入仍传 raw：' + call);
  }

  const syncEditor = takeMethod(shell, 'syncEditor');
  assert.ok(syncEditor.includes('this.composerSelectionStart = -1;'), '程序同步清空旧选区');
  assert.ok(syncEditor.includes('this.composerSelectionEnd = -1;'));
  assert.ok(syncEditor.includes('this.editorRevision++'));

  const caretForEditor = takeMethod(shell, 'composerCaretForEditor');
  assert.ok(caretForEditor.includes('this.editorForRaw(this.composerRawText())'));
  assert.ok(caretForEditor.includes('this.composerDisplayCaret(editor)'));
  const displayCaret = takeMethod(shell, 'composerDisplayCaret');
  assert.ok(displayCaret.includes('editor.toDisplay(caret)'), 'raw 光标转显示坐标');

  const selection = takeMethod(shell, 'applyComposerSelection');
  assert.ok(selection.includes('this.editorForRaw(this.composerRawText())'));
  assert.ok(selection.includes('this.composerSelectionStart = displayStart;'), '保存编辑前可见选区起点');
  assert.ok(selection.includes('this.composerSelectionEnd = displayEnd;'), '保存编辑前可见选区终点');
  assert.ok(selection.includes('editor.toWire(displayEnd)'), '选区终点转 raw 光标');
  assert.ok(selection.includes('this.persistMobileDraft(draft)'));

  const refresh = takeMethod(shell, 'refreshSuggestionsOnDraft');
  assert.ok(refresh.includes('this.editorForRaw(this.sessionInput.text)'));
  assert.ok(refresh.includes('this.composerDisplayCaret(editor)'), '触发候选使用显示坐标');
  assert.ok(refresh.includes('this.displayRangeEditable(editor, trigger.start, trigger.end)'),
    '引用标签内部不得触发候选');
  const editable = takeMethod(shell, 'displayRangeEditable');
  assert.ok(editable.includes('editor.toWire(i + 1) !== editor.toWire(i) + 1'));

  for (const name of ['suggestionContextCurrent', 'slashSuggestionContextCurrent']) {
    const ctx = takeMethod(shell, name);
    assert.ok(ctx.includes('this.editorForRaw(draft.text).display'), '建议回包校验用 display 边界');
    assert.ok(ctx.includes('display.substring(start, end) !== this.suggestionRaw') || ctx.includes('slashDisplay.substring(start, end) !== this.suggestionRaw'));
  }

  const pick = takeMethod(shell, 'pickSuggestion');
  assert.ok(pick.includes('this.editorForRaw(draft.text)'));
  assert.ok(pick.includes('const text: string = editor.display;'));
  assert.ok(pick.includes("if (trigger === '@' && item.kind === 'session')"));
  assert.ok(pick.includes('new MobileReferenceEditor(insert)'), '受信会话 mention 需校验规范形态');
  assert.ok(pick.includes('editor.toWire(this.suggestionStart)') && pick.includes('editor.toWire(this.suggestionEnd)'));
  assert.ok(pick.includes('nextRaw = rawText.substring(0, wireStart) + spaced + rawText.substring(wireEnd);'),
    '仅受信会话候选构造 raw 引用绑定');
  assert.ok(pick.includes('nextRaw = editor.edit(edit.text, this.suggestionStart, this.suggestionEnd)'),
    '普通候选写回走引用编辑器');
  assert.ok(pick.includes('nextEditor.toWire(nextCaretDisplay)'));
  assert.ok(pick.includes('this.suggestionDismissed = this.suggestionIdentityAt(nextEditor.display, nextCaretDisplay, draft.version)'));

  const dictFinish = shell.slice(shell.indexOf('private onDictationFinished'), shell.indexOf('private expandedComposer'));
  assert.ok(dictFinish.includes('baseEditor.edit(baseDisplay + text, baseDisplay.length, baseDisplay.length)'),
    '听写完成统一 raw/display 边界');
  assert.ok(dictFinish.includes('currentEditor.edit(currentDisplay + text, currentDisplay.length, currentDisplay.length)'));
  assert.ok(dictFinish.includes('this.persistMobileDraft(this.sessionInput)'));

  // 6) 引用建议的展示层：仅调整 detail，保持原始 insert、label、@ 绑定、顺序和无障碍可区分性。
  {
    const nowMs = new Date(2026, 11, 29, 15, 30, 0).getTime();
    const RefShell = compileReferenceSuggestions(shell, querySource, nowMs);
    const suggestions = new RefShell();
    const sameDay = new Date(2026, 11, 29, 9, 5, 3).getTime();
    const priorDay = new Date(2026, 11, 28, 23, 59, 59).getTime();
    const session = (label, id, cwd, createdAt, sameWorkspace) => {
      const candidate = { kind: 'session', label, insert: mention(label, id), detail: cwd };
      if (createdAt !== undefined) candidate.createdAt = createdAt;
      if (sameWorkspace !== undefined) candidate.sameWorkspace = sameWorkspace;
      return candidate;
    };
    const rows = plain(suggestions.referenceSuggestionItems([
      { kind: 'file', label: 'src/main.ts', insert: '@src/main.ts', detail: '工作区文件' },
      session('同名', 'id-a', '/work/app', sameDay, true),
      session('同名', 'id-b', '/work/app', sameDay, true),
      session('同名', 'id-c', '/work/app', priorDay, true),
      session('同名', 'id-d', '/work/app', undefined, true),
      session('唯一', 'id-e', '/work/app', sameDay, true),
      session('跨目录', 'id-f', '/work/alpha/beta/', undefined, false),
      session('旧主机', 'id-g', 'C:\\work\\gamma\\', undefined, undefined),
      { kind: 'session', label: '坏插入', insert: 'bad\nmention', detail: '/x' }
    ]));
    assert.equal(rows.length, 8, '无效 insert 跳过，候选上限与既有过滤保持一致');
    assert.deepEqual(rows.map(row => row.title),
      ['src/main.ts', '同名', '同名', '同名', '同名', '唯一', '跨目录', '旧主机'], '保持 label 与顺序');
    assert.deepEqual(rows.map(row => row.insert), [
      '@src/main.ts',
      mention('同名', 'id-a'), mention('同名', 'id-b'), mention('同名', 'id-c'), mention('同名', 'id-d'),
      mention('唯一', 'id-e'), mention('跨目录', 'id-f'), mention('旧主机', 'id-g')
    ], '保持原始 insert 与 @ 引用绑定');
    assert.deepEqual(rows.map(row => row.detail), [
      '工作区文件',
      '09:05:03 #1', '09:05:03 #2', '12-28 23:59:59', '#1',
      '', 'beta', 'gamma'
    ], '同名用本地时间/序号消歧，同工作区隐藏 cwd，跨目录取末段');
    for (const row of rows.filter(item => item.kind === 'session')) {
      assert.equal(/\bid-[a-z]\b/.test(row.title + ' ' + row.detail), false, '可见文案不得输出会话 ID');
    }
    const visible = rows.map(row => row.title + ' ' + row.detail);
    assert.equal(new Set(visible).size, visible.length, '标题+副标题的无障碍朗读文本必须唯一可辨');
    const undated = plain(suggestions.referenceSuggestionItems([
      session('重名', 'u-1', '/work/same'),
      session('重名', 'u-2', '/work/same', 0),
      session('重名', 'u-3', '/work/same', Number.NaN)
    ]));
    assert.deepEqual(undated.map(row => row.detail), ['#1', '#2', '#3'], '无有效日期的同名按序号衬托');
    const capped = plain(suggestions.referenceSuggestionItems(
      Array.from({ length: 25 }, (_, i) => ({ kind: 'file', label: 'f' + i, insert: '@f' + i, detail: '工作区文件' }))));
    assert.equal(capped.length, 20, '候选上限保持 20');
  }
}

verify();

if (process.argv.includes('--self-test')) {
  const baseShell = read(SHELL);
  const baseEditor = read(EDITOR);
  const SHELL_MUTANTS = [
    ['文档引用预览丢失字面标记','maskedDisplay(mobileQuoteDisplay(body))','maskedDisplay(new MobileReferenceEditor(body).display)'],
    ['文档引用标签丢失字面标记','officeCaption(mobileQuoteDisplay(body))','officeCaption(new MobileReferenceEditor(body).display)'],
    ['onChange 直接写 raw', ".onChange(this.composerEditSink(this.sessionInput, this.editorRevision))",
      ".onChange((text: string): void => { this.editSessionInput(text); })"],
    ['缺少草稿/修订号守卫', 'if (draft !== this.sessionInput || revision !== this.editorRevision) {\n      return;\n    }',
      'if (false) {\n      return;\n    }'],
    ['缺少程序回流去重', 'if (displayText === oldDisplay) {\n      // 程序回流或无差异回调：不重复写草稿、不递增版本。\n      return;\n    }',
      'if (false) {\n      return;\n    }'],
    ['编辑不使用保存的旧选区', 'editor.edit(displayText, this.composerSelectionStart, this.composerSelectionEnd)',
      'editor.edit(displayText, -1, -1)'],
    ['草稿存 display 而非 raw', 'draft.edit(nextRaw);', 'draft.edit(displayText);'],
    ['光标未转 raw 坐标', 'draft.caret = nextEditor.toWire(nextCaretDisplay);\n    if (trigger === \'/\'',
      'draft.caret = nextCaretDisplay;\n    if (trigger === \'/\''],
    ['程序 editSessionInput 被改成 display', 'this.sessionInput.edit(text);', 'this.sessionInput.edit(this.editorForRaw(text).display);'],
    ['TextArea 显示 raw', 'return this.editorForRaw(this.sessionInput.text).display;', 'return this.sessionInput.text;'],
    ['选区内引用触发候选', 'if (trigger === undefined || !this.displayRangeEditable(editor, trigger.start, trigger.end)) {',
      'if (trigger === undefined) {'],
    ['选区未转 raw 光标', 'let caret: number = editor.toWire(displayEnd);', 'let caret: number = displayEnd;'],
    ['建议校验按 raw 切取', 'if (end > display.length || display.substring(start, end) !== this.suggestionRaw) {',
      'if (end > draft.text.length || draft.text.substring(start, end) !== this.suggestionRaw) {'],
    ['受信会话候选未写回 raw 绑定', 'nextRaw = rawText.substring(0, wireStart) + spaced + rawText.substring(wireEnd);',
      'nextRaw = editor.edit(edit.text, this.suggestionStart, this.suggestionEnd);'],
    ['建议写回未刷新光标映射', 'draft.caret = nextEditor.toWire(nextCaretDisplay);', 'draft.caret = nextCaretDisplay;'],
    ['听写完成退回 raw 直拼', 'targetDraft.edit(currentEditor.edit(currentDisplay + text, currentDisplay.length, currentDisplay.length));',
      'targetDraft.edit(targetDraft.text + text);'],
    ['缓存热路径失效', 'if (this.composerEditorCache !== undefined && this.composerEditorCacheRaw === raw) {',
      'if (false) {'],
    ['同工作区仍显示重复 cwd', "} else if (candidate.sameWorkspace === true) {\n          detail = '';",
      "} else if (false) {\n          detail = '';"],
    ['跨目录未取 cwd 末段', 'tail = tail.substring(slash + 1);', 'tail = candidate.detail;'],
    ['同名会话未消歧', 'const sameName: boolean = (sessionTitleCounts.get(title) ?? 0) > 1;',
      'const sameName: boolean = false;'],
    ['同秒未加序号', 'if ((timeCounts.get(timeKey) ?? 0) > 1) {', 'if (false) {'],
    ['无日期同名未加序号', 'detail = `#${ordinal}`;', "detail = '';"]
  ];
  for (const [name, from, to] of SHELL_MUTANTS) {
    assert.ok(baseShell.includes(from), '自测变异锚点缺失：' + name);
    const mutated = baseShell.replace(from, to);
    assert.notEqual(mutated, baseShell, '自测变异未生效：' + name);
    assert.throws(() => verify(baseEditor, mutated), '自测变异应被检查发现：' + name);
  }
  const EDITOR_MUTANTS = [
    ['引用可见文本丢失 @ 前缀', 'return `@${this.label}`;', 'return `#${this.label}`;'],
    ['display 终点映射漂移', 'return prevDisplay + (offset - prevWire);', 'return prevDisplay + (offset - prevWire) + 1;']
  ];
  for (const [name, from, to] of EDITOR_MUTANTS) {
    assert.ok(baseEditor.includes(from), '自测变异锚点缺失：' + name);
    const mutated = baseEditor.replace(from, to);
    assert.notEqual(mutated, baseEditor, '自测变异未生效：' + name);
    assert.throws(() => verify(mutated, baseShell), '自测变异应被检查发现：' + name);
  }
}

console.log(`PASS 手机编辑器引用接线：raw/display 边界、选区保存、建议与听写映射、程序回流守卫与同名会话隔离${process.argv.includes('--self-test') ? '（含自测变异）' : ''}`);