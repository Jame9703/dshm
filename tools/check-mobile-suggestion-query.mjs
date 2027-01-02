#!/usr/bin/env node
/**
 * 手机已选会话输入框 @ 引用 / 命令技能建议的纯函数与接线门禁。
 * 覆盖：@ 边界、邮箱/代码误触发、/ 开头、中间光标写回保留后文、
 * 命令+技能过滤去重、写回清理、光标修正，以及 MobileShell 显式清除与防抖接线。
 * 用法：node tools/check-mobile-suggestion-query.mjs [--self-test]
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const purePath = 'phone/src/main/ets/mobile/MobileSuggestionQuery.ets';
const pureSource = read(purePath);
const shellSource = read(phonePath());

function phonePath() {
  return 'phone/src/main/ets/mobile/MobileShell.ets';
}

function loadPure(code) {
  const stripped = stripTypeScriptTypes(code.replace(/^export /gm, ''));
  return runInNewContext(stripped + '\n;({ detectMobileSuggestion, applyMobileSuggestionEdit, adjustMobileCaretAfterEdit,'
    + ' filterMobileSuggestionOptions, mobileSuggestionSafeInsert, mobileSuggestionInsertFor, mobileSuggestionInCode });', {});
}

function method(source, name) {
  const match = source.match(new RegExp('^  (?:private )?(?:async )?' + name + '\\([\\s\\S]*?^  \\}', 'm'));
  assert.ok(match, 'missing method ' + name);
  return match[0];
}

function testPure(api) {
  const { detectMobileSuggestion, applyMobileSuggestionEdit, adjustMobileCaretAfterEdit,
    filterMobileSuggestionOptions, mobileSuggestionSafeInsert, mobileSuggestionInsertFor } = api;

  // 普通输入不触发。
  assert.equal(detectMobileSuggestion('hello world', 5), undefined);
  assert.equal(detectMobileSuggestion('随便写点普通中文', 4), undefined);
  assert.equal(detectMobileSuggestion('', 0), undefined);
  assert.equal(detectMobileSuggestion('abc', 99), undefined);

  // @ 触发与查询词（不含 @），入口可在开头或空白之后。
  let hit = detectMobileSuggestion('@', 1);
  assert.equal(hit.trigger, '@');
  assert.equal(hit.start, 0);
  assert.equal(hit.end, 1);
  assert.equal(hit.query, '');
  assert.equal(hit.quoted, false);
  hit = detectMobileSuggestion('@fi', 3);
  assert.equal(hit.trigger, '@');
  assert.equal(hit.query, 'fi');
  assert.equal(hit.start, 0);
  assert.equal(hit.end, 3);
  hit = detectMobileSuggestion('前文 @fi 后文', 6);
  assert.equal(hit.trigger, '@');
  assert.equal(hit.query, 'fi');
  assert.equal(hit.start, 3);
  assert.equal(hit.end, 6, '替换终点必须停在光标处，保留后文');
  hit = detectMobileSuggestion('前文 @fi后文', 6);
  assert.equal(hit.end, 6);

  // 邮箱、单词内 @、双 @ 不触发。
  assert.equal(detectMobileSuggestion('foo@bar', 7), undefined);
  assert.equal(detectMobileSuggestion('foo@bar.com', 11), undefined);
  assert.equal(detectMobileSuggestion('foo@', 4), undefined);
  assert.equal(detectMobileSuggestion('a@b @c', 4), undefined);
  assert.equal(detectMobileSuggestion('@foo@bar', 8), undefined);
  assert.equal(detectMobileSuggestion('a@b.com 后文', 11), undefined);

  // Markdown 行内代码与围栏代码内不触发，出代码段后恢复。
  assert.equal(detectMobileSuggestion('`@fi', 4), undefined);
  assert.equal(detectMobileSuggestion('`aa @fi', 7), undefined);
  assert.equal(detectMobileSuggestion('前文 `@fi`', 7), undefined);
  assert.equal(detectMobileSuggestion('```\n@fi', 7), undefined);
  assert.equal(detectMobileSuggestion('```ts\nfoo\n@bar', 14), undefined);
  hit = detectMobileSuggestion('```ts\nfoo\n```\n@bar', 18);
  assert.ok(hit && hit.trigger === '@' && hit.query === 'bar', '闭合围栏后 @ 应恢复触发');
  assert.equal(detectMobileSuggestion('```\n@fi', 7), undefined);
  assert.equal(detectMobileSuggestion('普通 @fi', 6).query, 'fi');

  // 引号 @ 路径支持空格查询。
  hit = detectMobileSuggestion('看 @"my fi', 9);
  assert.ok(hit && hit.trigger === '@' && hit.quoted === true && hit.query === 'my fi');
  assert.equal(detectMobileSuggestion('看 @"a" 后', 8), undefined);
  hit = detectMobileSuggestion('前文 @"a b 后文', 11);
  assert.ok(hit && hit.quoted && hit.query === 'a b 后文');

  // 命令和技能可在行内触发，排除代码、网址和路径。
  hit = detectMobileSuggestion('/', 1);
  assert.equal(hit.trigger, '/');
  assert.equal(hit.start, 0);
  assert.equal(hit.end, 1);
  assert.equal(hit.query, '');
  assert.equal(hit.quoted, false);
  hit = detectMobileSuggestion('/pl', 3);
  assert.ok(hit && hit.trigger === '/' && hit.start === 0 && hit.query === 'pl' && hit.end === 3);
  hit = detectMobileSuggestion('  /model', 8);
  assert.ok(hit && hit.trigger === '/' && hit.start === 2 && hit.query === 'model');
  for (const text of ['abc /mo','看看：/mo','请用，/mo','第一行\n/mo']) {
    const inline = detectMobileSuggestion(text,text.length);
    assert.equal(inline?.trigger,'/');
    assert.equal(inline.start,text.length-3);
    assert.equal(inline.query,'mo');
  }
  for (const text of ['https:/','https://','https://docs.example/a','https://host?/mo','//','a/b',
    'C:/docs','[doc](/model','a@example.com','\x60see /mod','\x60\x60\x60ts\n/mod','@abc@def']) {
    assert.equal(detectMobileSuggestion(text,text.length),undefined,text);
  }
  assert.equal(detectMobileSuggestion('see @folder/file',16)?.trigger,'@');
  assert.equal(detectMobileSuggestion('@"a b /mo',9)?.trigger,'@');
  assert.equal(detectMobileSuggestion('/model arg', 8), undefined);
  assert.equal(detectMobileSuggestion('/usr/bin', 8), undefined);
  assert.equal(detectMobileSuggestion('/model', 0), undefined);
  hit = detectMobileSuggestion('/mo 后文', 3);
  assert.ok(hit && hit.query === 'mo' && hit.end === 3);

  // M04：光标中段选取整词，中文前后文与带空格参数不误判，删除/撤销后重新计算一致。
  hit = detectMobileSuggestion('/model', 3);
  assert.ok(hit && hit.trigger === '/' && hit.query === 'mo' && hit.start === 0 && hit.end === 6,
    '光标在命令词中间时替换终点覆盖整个命令词');
  let midEdit = applyMobileSuggestionEdit('/model 后文', 0, detectMobileSuggestion('/model 后文', 2).end, '/model');
  assert.equal(midEdit.text, '/model 后文');
  assert.equal(midEdit.caret, 6);
  midEdit = applyMobileSuggestionEdit('/mdl', 0, detectMobileSuggestion('/mdl', 2).end, '/model');
  assert.equal(midEdit.text, '/model ');
  assert.equal(midEdit.caret, 7);
  hit = detectMobileSuggestion('请帮我看看，/pl 参数 带 空格', 9);
  assert.ok(hit && hit.trigger === '/' && hit.query === 'pl' && hit.start === 6 && hit.end === 9,
    '中文标点后触发，带空格参数不影响命令词区间');
  hit = detectMobileSuggestion('请帮我看看，/pl 参数 带 空格', 8);
  assert.ok(hit && hit.query === 'p' && hit.start === 6 && hit.end === 9, '光标在命令词中段仍覆盖整词');
  assert.equal(detectMobileSuggestion('请帮我看看，/pl 参数 带 空格', 12), undefined, '参数区不再弹出建议');
  assert.equal(detectMobileSuggestion('请用/pl', 5), undefined, '中文紧贴斜杠不触发');
  assert.equal(detectMobileSuggestion('中文/路径', 5), undefined);
  hit = detectMobileSuggestion('/mo后文', 3);
  assert.ok(hit && hit.query === 'mo' && hit.end === 3, '中文紧贴命令词不并入替换区间');
  midEdit = applyMobileSuggestionEdit('/mo后文', 0, hit.end, '/model');
  assert.equal(midEdit.text, '/model 后文');
  assert.equal(midEdit.text.includes('后文'), true, '写回不能吞掉后面紧贴的中文');
  hit = detectMobileSuggestion('/goal 增加 一个 目标', 5);
  assert.ok(hit && hit.query === 'goal' && hit.end === 5);
  assert.equal(applyMobileSuggestionEdit('/goal 增加 一个 目标', 0, hit.end, '/goal').text, '/goal 增加 一个 目标',
    '命令后已有参数与空格时不重复补空格');
  // 删除后回退：先输错再删掉尾字母，再撤销恢复，触发查询词随当前文本确定。
  assert.equal(detectMobileSuggestion('/mode', 5).query, 'mode');
  assert.equal(detectMobileSuggestion('/mod', 4).query, 'mod');
  assert.equal(detectMobileSuggestion('/mode', 5).query, 'mode');
  assert.equal(detectMobileSuggestion('/pl', 3).end, 3);

  // 中间光标替换保留后文，不产生双空格，标点前不硬塞空格。
  let edit = applyMobileSuggestionEdit('前文 @fi 后文', 3, 6, '@file.md');
  assert.equal(edit.text, '前文 @file.md 后文');
  assert.equal(edit.caret, 11);
  edit = applyMobileSuggestionEdit('前文 @fi后文', 3, 6, '@file.md');
  assert.equal(edit.text, '前文 @file.md 后文');
  assert.equal(edit.caret, 12);
  edit = applyMobileSuggestionEdit('请看 @fi，谢谢', 3, 6, '@file.md');
  assert.equal(edit.text, '请看 @file.md，谢谢');
  assert.equal(edit.caret, 11);
  edit = applyMobileSuggestionEdit('/mo 后文', 0, 3, '/model');
  assert.equal(edit.text, '/model 后文');
  assert.equal(edit.caret, 6);
  edit = applyMobileSuggestionEdit('/mo后文', 0, 3, '/model');
  assert.equal(edit.text, '/model 后文');
  assert.equal(edit.caret, 7);
  edit = applyMobileSuggestionEdit('@fi', 0, 3, '@doc.md');
  assert.equal(edit.text, '@doc.md ');
  assert.equal(edit.caret, 8);

  // 清理与 / 写入补齐。
  assert.equal(mobileSuggestionSafeInsert('@a\nb'), '');
  assert.equal(mobileSuggestionSafeInsert('  @ok  '), '@ok');
  assert.equal(mobileSuggestionSafeInsert('   '), '');
  assert.equal(mobileSuggestionInsertFor('/', 'model'), '/model');
  assert.equal(mobileSuggestionInsertFor('/', '/model'), '/model');
  assert.equal(mobileSuggestionInsertFor('@', '@file.md'), '@file.md', '@ 引用不自行拼装前缀');
  assert.equal(mobileSuggestionInsertFor('@', 'file.md'), 'file.md');

  // 过滤：前缀优先于包含、忽略大小写与前导 /、同名去重命令优先。
  const options = [
    { kind: 'command', title: '/model', detail: '模型', insert: '/model' },
    { kind: 'command', title: '/file', detail: '文件', insert: '/file' },
    { kind: 'skill', title: '/files-helper', detail: '批量文件', insert: '/files-helper' },
    { kind: 'skill', title: '/pdf', detail: 'PDF', insert: '/pdf' },
    { kind: 'skill', title: '/file', detail: '同名技能', insert: '/file' }
  ];
  let filtered = filterMobileSuggestionOptions('', options);
  assert.equal(filtered.map(o => o.title).join('|'), '/model|/file|/files-helper|/pdf');
  filtered = filterMobileSuggestionOptions('fi', options);
  assert.equal(filtered.map(o => o.title).join('|'), '/file|/files-helper');
  assert.equal(filtered[0].kind, 'command', '同名技能不能覆盖命令');
  filtered = filterMobileSuggestionOptions('/PDF', options);
  assert.equal(filtered.map(o => o.title).join('|'), '/pdf');
  filtered = filterMobileSuggestionOptions('le', options);
  assert.equal(filtered.map(o => o.title).join('|'), '/file|/files-helper');
  assert.equal(filterMobileSuggestionOptions('zzz', options).length, 0);

  // 光标修正。
  assert.equal(adjustMobileCaretAfterEdit('', '@', -1), 1);
  assert.equal(adjustMobileCaretAfterEdit('@', '@a', 1), 2);
  assert.equal(adjustMobileCaretAfterEdit('@ab', '@a', 3), 2);
  assert.equal(adjustMobileCaretAfterEdit('abc', 'abXc', 2), 3);
  assert.equal(adjustMobileCaretAfterEdit('abc', 'ac', 2), 1);
}

function testShellWiring() {
  assert.match(shellSource, /import \{ MobileSuggestions, MobileSuggestion \} from '\.\/MobileSuggestions';/);
  assert.match(shellSource, /from '\.\/MobileSuggestionQuery';/);
  assert.ok(shellSource.includes('this.hub.mobileReferences(query)'), '主机引用查询必须走 hub.mobileReferences');
  assert.ok(shellSource.includes('MOBILE_SUGGESTION_DEBOUNCE_MS'), '引用查询必须防抖');
  assert.ok(shellSource.includes('items: this.suggestions,'), '建议组件必须接收 this.suggestions');
  assert.ok(shellSource.includes('onPick: (item: MobileSuggestion)') && shellSource.includes('onClose: ()'), '建议组件回调接线');
  const shellStruct = shellSource.slice(shellSource.indexOf('export struct MobileShell'));
  assert.ok(!/@State[^\n]*suggestion/i.test(shellStruct), '建议状态不得写成 MobileShell @State，避免逐键整页重建');

  const select = method(shellSource, 'selectComposer');
  const bind = method(shellSource, 'bindComposerHost');
  const send = method(shellSource, 'sendDraft');
  const edit = method(shellSource, 'editSessionInput');
  const refresh = method(shellSource, 'refreshSuggestionsOnDraft');
  const pick = method(shellSource, 'pickSuggestion');
  const clear = method(shellSource, 'clearSuggestions');
  const close = method(shellSource, 'onSuggestionClose');
  const showSheet = method(shellSource, 'showSheet');
  const resetSheet = method(shellSource, 'resetSheetState');
  const closeDetail = method(shellSource, 'closeDetail');
  assert.ok(select.includes('clearSuggestions()'), '切换会话必须清建议');
  assert.ok(bind.includes('clearSuggestions()'), '切换主机必须清建议');
  assert.ok(send.includes('clearSuggestions()'), '发送必须清建议');
  assert.ok(showSheet.includes('clearSuggestions()') && resetSheet.includes('clearSuggestions()'), '开合浮层必须清建议');
  assert.ok(closeDetail.includes('clearSuggestions()'), '关闭会话详情必须清建议');
  assert.ok(edit.includes('refreshSuggestionsOnDraft()') && edit.includes('adjustMobileCaretAfterEdit('), '逐键只保存草稿并增量计算建议');
  assert.ok(refresh.includes('detectMobileSuggestion(text, caret)'));
  assert.ok(refresh.includes('trigger === undefined') && refresh.includes('this.clearSuggestions();\n      return;'),
    '普通正文无触发时必须直接清除且不进入 RPC');
  assert.ok(refresh.includes('setTimeout(') && refresh.includes('MOBILE_SUGGESTION_DEBOUNCE_MS'), '@ 查询必须防抖');
  assert.ok(clear.includes('clearTimeout(') && clear.includes('suggestionTicket++'), '清除必须取消防抖并作废票号');
  assert.ok(close.includes('suggestionDismissed') && close.includes('clearSuggestions()'), '关闭建议必须记住显式关闭并清状态');
  assert.ok(pick.includes('applyMobileSuggestionEdit(') && pick.includes('mobileSuggestionInsertFor('));
  assert.ok(pick.includes('suggestionDraftVersion !== draft.version') && pick.includes('substring(this.suggestionStart, this.suggestionEnd)'),
    '点击写回前必须校验票号上下文与草稿版本');
  assert.ok(!pick.includes('sendDraft()') && !pick.includes('sendPrompt('), '点击建议只能写回，不能自动发送');
  const composerStart = shellSource.indexOf('  ConversationComposer() {');
  const composerEnd = shellSource.indexOf('\n  @Builder', composerStart);
  const composer = composerEnd > composerStart ? shellSource.slice(composerStart, composerEnd) : shellSource.slice(composerStart);
  assert.ok(composer.includes('.onTextSelectionChange(('), '输入框必须监听光标位置');
  const caretSchedule = method(shellSource, 'scheduleConversationEditorCaret');
  assert.ok(caretSchedule.includes('this.conversationEditorController.caretPosition(this.composerCaretForEditor(revision))')
    && caretSchedule.includes('revision !== this.editorRevision'),
    '写回后必须通过文本域控制器保持中间光标并校验版本');
  assert.ok(composer.includes('controller: this.conversationEditorController'), 'TextArea 必须绑定文本域控制器以恢复光标');
  assert.ok(composer.includes('.onBlur((): void => {') && composer.includes('this.clearSuggestions();'), '失焦必须清建议');
  assert.ok(composer.includes("TextArea({ text: this.editorText(this.editorRevision), placeholder: '给 DSH 发消息…',\n        controller: this.conversationEditorController })"),
    '会话输入框必须为实际 TextArea 多行绑定');
  assert.ok(composer.includes('.enterKeyType(EnterKeyType.NEW_LINE)'), '回车必须换行');
  assert.ok(!composer.includes('TextInput('), '会话输入框不得退回单行 TextInput');
  const inputChain = composer.slice(composer.indexOf('TextArea('), composer.indexOf('\n    }', composer.indexOf('TextArea(')));
  const inputHeight = inputChain.match(/\.height\(([^()]*(?:\([^()]*\)[^()]*)*)\)/);
  assert.ok(inputHeight && /this\.[A-Za-z0-9_]+\(/.test(inputHeight[1]) && !/^44$/.test(inputHeight[1].trim()),
    '输入框高度必须随内容动态计算，不能写死 44vp');
  assert.ok(!composer.includes('.onSubmit('), '回车必须换行，不得保留 onSubmit 发送');
  const surface = shellSource.slice(shellSource.indexOf('  ConversationBarSurface() {'));
  assert.ok(surface.includes('ConversationSendButton({') && surface.includes('submit: (): void => { this.sendDraft().catch((_err: Object) => {}); }'),
    '发送按钮必须独立于输入框并单独触发 sendDraft');
  assert.ok(shellSource.includes('mobileReferences(query: string)') || shellSource.includes('this.hub.mobileReferences(query)'));
  assert.ok(shellSource.includes('skillPrompt') && shellSource.includes('isAvailableSkillToken(text)'),
    '发送时不能把可用技能误当错误命令');
}

function selfTest() {
  const expectRed = (name, snippet, replacement, check) => {
    const mutated = pureSource.replace(snippet, replacement);
    assert.notEqual(mutated, pureSource, '变异锚点漂移：' + name);
    const api = loadPure(mutated);
    assert.throws(() => check(api), assert.AssertionError, '自测变异未判红：' + name);
  };
  expectRed('破坏邮箱/双@边界', "if (query.indexOf('@') >= 0 || query.indexOf('\"') >= 0 || query.indexOf('\\n') >= 0 || query.indexOf('\\r') >= 0) {",
    "if (query.indexOf('\"') >= 0 || query.indexOf('\\n') >= 0 || query.indexOf('\\r') >= 0) {",
    api => assert.equal(api.detectMobileSuggestion('x @foo@bar', 10), undefined));
  expectRed('移除行内代码保护', 'return ticks % 2 === 1;', 'return false;',
    api => assert.equal(api.detectMobileSuggestion('`aa @fi', 7), undefined));
  expectRed('写回丢失后文', 'const after: string = text.substring(safeEnd);', "const after: string = '';",
    api => assert.equal(api.applyMobileSuggestionEdit('前文 @fi 后文', 3, 6, '@file.md').text, '前文 @file.md 后文'));
  expectRed('过滤失效', 'const needle: string = normalizeSuggestionName(query);', "const needle: string = '';",
    api => assert.equal(api.filterMobileSuggestionOptions('fi', [{ kind: 'command', title: '/file', detail: '', insert: '/file' },
      { kind: 'command', title: '/model', detail: '', insert: '/model' }]).length, 1));
  expectRed('光标跳到末尾', 'caret = previousCaret + (nextText.length - previousText.length);', 'caret = nextText.length;',
    api => assert.equal(api.adjustMobileCaretAfterEdit('abc', 'abXc', 2), 3));
  expectRed('光标中段的替换终点退回光标处', 'end: tokenEnd, query: query, quoted: false', 'end: caret, query: query, quoted: false',
    api => assert.equal(api.detectMobileSuggestion('/model', 3).end, 6));
  expectRed('中文被并入命令词', 'if (text.charCodeAt(tokenEnd) >= 128) {', 'if (text.charCodeAt(tokenEnd) >= 128 && false) {',
    api => assert.equal(api.detectMobileSuggestion('/mo后文', 3).end, 3));
}

const api = loadPure(pureSource);
testPure(api);
testShellWiring();

if (process.argv.includes('--self-test')) {
  selfTest();
  console.log('✅ 自测通过：建议纯函数变异体全部判红');
} else {
  console.log('PASS 手机输入建议：@ 引用与 / 命令技能触发、过滤、写回、光标、防抖与显式清除接线通过');
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  process.exit(0);
}