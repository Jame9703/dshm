#!/usr/bin/env node
/**
 * 消息内嵌图片缩略图接线门禁：静态核对 MobileShell.ets 的 MobileThumbnail 接线、对象身份键、
 * 原始附件透传、普通附件保底、折叠工作步骤直显与工具定位按钮，并在隔离 VM 中执行真实方法验证。
 * 纯内存桩，不访问设备、网络、日志或真实图片。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = (rel) => readFileSync(new URL('../' + rel, import.meta.url), 'utf8');
const shellSource = read('phone/src/main/ets/mobile/MobileShell.ets');

function method(source, name) {
  const match = source.match(new RegExp('^  (?:private )?(?:async )?' + name + '\\([\\s\\S]*?^  \\}', 'm'));
  assert.ok(match, '未找到方法 ' + name);
  return match[0];
}

const LAYOUT_CONSTANTS = [
  ['MESSAGE_SINGLE_IMAGE_WIDTH_VP', 190, '用户单张图片最大宽度'],
  ['MESSAGE_SINGLE_IMAGE_HEIGHT_VP', 170, '用户单张图片最大高度'],
  ['MESSAGE_THUMBNAIL_WIDTH_VP', 96, '用户多张图片单格最大宽度'],
  ['MESSAGE_THUMBNAIL_HEIGHT_VP', 108, '用户多张图片单格最大高度'],
  ['MESSAGE_THUMBNAIL_GAP_VP', 6, '用户多图间距'],
  ['TOOL_THUMBNAIL_WIDTH_VP', 200, '工具图片最大宽度'],
  ['TOOL_THUMBNAIL_HEIGHT_VP', 148, '工具图片最大高度'],
  ['MESSAGE_LIST_SIDE_PADDING_VP', 32, '列表两侧内边距'],
  ['MESSAGE_BUBBLE_PADDING_VP', 30, '气泡左右内边距'],
  ['MESSAGE_BUBBLE_MAX_WIDTH_RATIO', 0.82, '气泡最大行宽占比'],
  ['MESSAGE_IMAGE_MIN_WIDTH_VP', 40, '缩略图最小宽度'],
  ['FALLBACK_SHELL_WIDTH_VP', 440, '默认屏宽']
];

function constantsCode(source) {
  return LAYOUT_CONSTANTS.map(([name, value, label]) => {
    const pattern = new RegExp('^const ' + name + ': number = ' + String(value).replace('.', '\\.') + ';$', 'm');
    const match = pattern.exec(source);
    assert.ok(match, '缺少或偏离约定常量 ' + name + '：' + label + ' 应为 ' + value);
    return match[0];
  }).join('\n');
}

function builder(source, name) {
  const at = source.indexOf('\n  ' + name + '(');
  assert.ok(at >= 0, '未找到构建器 ' + name);
  const next = source.indexOf('\n  @Builder', at + 1);
  return source.slice(at, next < 0 ? undefined : next);
}

function verifyStatic(source) {
  constantsCode(source);
  assert.match(source, /import\s*\{\s*MobileThumbnail\s*\}\s*from\s*'\.\/MobileThumbnail';/);
  assert.match(source, /WeakMap<MessageAttachment, number>\s*=\s*new WeakMap<MessageAttachment, number>\(\)/);

  const previewable = method(source, 'previewableImage');
  assert.ok(previewable.includes('file.previewable === true && file.kind === \'image\''),
    '缩略图必须同时要求 previewable 与 image 类型');

  const identity = method(source, 'thumbnailIdentityOf');
  for (const part of ['this.thumbnailIdentities.get(file)', 'this.thumbnailIdentitySeq++',
    'this.thumbnailIdentities.set(file, id)', "return 'thumb-' + id;"]) {
    assert.ok(identity.includes(part), '对象身份分配缺少 ' + part);
  }

  const imageKey = method(source, 'imageForEachKey');
  assert.match(imageKey, /if \(this\.previewableImage\(file\)\) \{\s*return index \+ ':thumb:' \+ this\.thumbnailIdentityOf\(file\);/);
  assert.ok(imageKey.includes('return index + \':\' + file.name + \':\' + file.bytes + \':\' + file.mediaType;'),
    '普通附件必须保留原键');

  const toolKey = method(source, 'toolImageItemKey');
  assert.ok(toolKey.includes('let key: string = item.id;'));
  assert.ok(toolKey.includes("key += '|' + this.thumbnailIdentityOf(files[i]);"), '工具折叠列表键必须包含图片对象标识');

  const context = method(source, 'thumbnailContextCurrent');
  for (const part of ['owner.length === 0', 'session.length === 0', 'host !== this.composerHost',
    'host !== this.activeHostId', 'generation !== this.connectGeneration', 'session !== this.composerSession',
    'this.messageSessionCurrent(owner, generation)', 'this.hub.snapshot().selectedSessionId === session']) {
    assert.ok(context.includes(part), '缩略图上下文守卫缺少 ' + part);
  }
  assert.doesNotMatch(context, /sheet|featureSheetVisible|historyImage/i, '预览浮窗状态不得使缩略图失效');

  const loader = method(source, 'thumbnailLoader');
  for (const part of ['const owner: string = this.composerKey;', 'const generation: number = this.connectGeneration;',
    'const host: string = this.composerHost;', 'const session: string = this.composerSession;',
    'return this.loadThumbnailImage(file, owner, generation, host, session);']) {
    assert.ok(loader.includes(part), '缩略图加载闭包缺少 ' + part);
  }
  assert.doesNotMatch(loader, /sheet|historyImage|sessionInput/, '缩略图加载闭包不得绑定浮窗或草稿状态');

  const peek = method(source, 'thumbnailPeek');
  for (const part of ['const owner: string = this.composerKey;', 'const generation: number = this.connectGeneration;',
    'const host: string = this.composerHost;', 'const session: string = this.composerSession;',
    'if (!this.previewableImage(file) || !this.thumbnailContextCurrent(owner, generation, host, session)) {',
    'const uri: string = this.hub.peekSessionThumbnail(file);', "if (uri.indexOf('data:image/') !== 0) {"]) {
    assert.ok(peek.includes(part), '缩略图同步命中闭包缺少 ' + part);
  }
  assert.ok(peek.indexOf('this.thumbnailContextCurrent(owner, generation, host, session)')
    < peek.indexOf('this.hub.peekSessionThumbnail(file)'), '同步命中必须先校验上下文再调用 Hub');
  assert.ok(peek.indexOf('this.previewableImage(file)') < peek.indexOf('this.hub.peekSessionThumbnail(file)'),
    '同步命中必须先校验可预览性再调用 Hub');
  assert.ok(peek.indexOf("uri.indexOf('data:image/') !== 0") > peek.indexOf('this.hub.peekSessionThumbnail(file)'),
    '同步命中必须过滤非受信 data:image 结果');
  assert.doesNotMatch(peek, /loadThumbnailImage|loadSessionImage|sheet|historyImage|sessionInput|hilog|console\.|writeFile|fetch\(|http:\/\/|https:\/\//,
    '同步命中不得触发异步加载、绑定浮窗或日志/网络/写盘');
  const peekCalls = [...source.matchAll(/\.peekSessionThumbnail\(/g)];
  assert.equal(peekCalls.length, 1, '仅缩略图同步命中可读取缓存');

  const load = method(source, 'loadThumbnailImage');
  assert.ok(load.includes('if (!this.previewableImage(file) || !this.thumbnailContextCurrent(owner, generation, host, session)) {'),
    '调用 Hub 前必须校验可预览性与当前上下文');
  assert.ok(load.includes('return this.hub.loadSessionImage(file, true).then((uri: string): string => {'),
    '必须将原始 file 对象交给 Hub 并显式请求缩略图');
  assert.ok(load.includes('if (!this.previewableImage(file) || !this.thumbnailContextCurrent(owner, generation, host, session)'),
    '迟到结果返回前必须再次校验上下文');
  assert.ok(load.includes("|| uri.indexOf('data:image/') !== 0"), '只接受受信 data:image URL');
  assert.ok(load.includes('.catch((_err: Object): string => {'), '加载异常必须收敛为空串');
  for (const bad of ['hilog', 'console.', 'writeFile', 'appendFile', 'fs.', 'fetch(', 'upload', 'http://', 'https://',
    'sheet', 'historyImage']) {
    assert.ok(!load.includes(bad), '缩略图加载禁止日志/网络/写盘或绑定浮窗：' + bad);
  }
  const preview = method(source, 'requestHistoryImage');
  assert.ok(preview.includes('this.hub.loadSessionImage(file).then((uri: string): void => {'),
    '完整预览必须按默认 file 参数请求原图');
  assert.ok(!preview.includes('loadSessionImage(file, true)'), '完整预览不得复用缩略图请求');
  const imageLoads = [...source.matchAll(/this\.hub\.loadSessionImage\(([^)]*)\)/g)].map((match) => match[1].trim()).sort();
  assert.deepEqual(imageLoads, ['file', 'file, true'],
    '仅缩略图接线传 thumbnail=true，完整预览保持默认 file 参数');

  const wires = [...source.matchAll(/MobileThumbnail\(\{[\s\S]*?\}\)/g)].map((match) => match[0]);
  assert.equal(wires.length, 3, '缺少用户与工具缩略图接线');
  for (const wire of wires) {
    for (const part of ['identity: this.thumbnailIdentityOf(file),', 'label: this.toolImageName(file.name),',
      'aspect: file.imageAspect ?? 1,', 'load: this.thumbnailLoader(file),', 'cached: this.thumbnailPeek(file),']) {
      assert.ok(wire.includes(part), 'MobileThumbnail 接线缺少 ' + part);
    }
    assert.ok(wire.includes('onOpen: (): void => { this.openHistoryImage(file); }')
      || wire.includes('onOpen: (): void => { this.openToolImage(item); }'), '缩略图点击必须打开完整预览/OCR');
  }
  const messageWire = wires.find((wire) => wire.includes('widthVp: this.messageThumbnailWidthVp(single),'));
  assert.ok(messageWire, '用户消息缩略图必须按单张/多张与屏宽自适应宽度');
  assert.ok(messageWire.includes('heightVp: single ? MESSAGE_SINGLE_IMAGE_HEIGHT_VP : MESSAGE_THUMBNAIL_HEIGHT_VP,'),
    '用户消息缩略图高度框必须区分单张与多张');
  assert.ok(messageWire.includes('onOpen: (): void => { this.openHistoryImage(file); }'));
  const toolWires = wires.filter((wire) => wire.includes('widthVp: TOOL_THUMBNAIL_WIDTH_VP,'));
  assert.equal(toolWires.length, 2, '工具图片入口与单图行都必须使用工具尺寸框');
  for (const wire of toolWires) {
    assert.ok(wire.includes('heightVp: TOOL_THUMBNAIL_HEIGHT_VP,'), '工具缩略图高度框不符');
  }
  assert.ok(toolWires.some((wire) => wire.includes('onOpen: (): void => { this.openToolImage(item); }')));
  assert.ok(toolWires.some((wire) => wire.includes('onOpen: (): void => { this.openHistoryImage(file); }')));

  const msgBuilder = builder(source, 'MessageThumbnail');
  assert.ok(msgBuilder.includes('MessageThumbnail(file: MessageAttachment, single: boolean)'),
    '用户缩略图构建器必须接收单张标记');
  const single = method(source, 'userMessageSingleImage');
  for (const part of ['entry.item.userAttachments', 'this.previewableImage(files[i])', 'if (count > 1)',
    'return count === 1;']) {
    assert.ok(single.includes(part), '单张图片判定缺少 ' + part);
  }
  const available = method(source, 'userImageAvailableWidth');
  for (const part of ['this.shellWidth > 0 ? this.shellWidth : FALLBACK_SHELL_WIDTH_VP',
    'MESSAGE_LIST_SIDE_PADDING_VP', 'MESSAGE_BUBBLE_MAX_WIDTH_RATIO', 'MESSAGE_BUBBLE_PADDING_VP',
    'Math.max(0, Math.floor(']) {
    assert.ok(available.includes(part), '小屏可用宽度计算缺少 ' + part);
  }
  const widthVp = method(source, 'messageThumbnailWidthVp');
  for (const part of ['if (single)', 'Math.min(MESSAGE_SINGLE_IMAGE_WIDTH_VP, available)',
    'MESSAGE_THUMBNAIL_GAP_VP', 'Math.min(MESSAGE_THUMBNAIL_WIDTH_VP, Math.max(MESSAGE_IMAGE_MIN_WIDTH_VP, half))']) {
    assert.ok(widthVp.includes(part), '缩略图自适应宽度缺少 ' + part);
  }

  const inline = builder(source, 'InlineToolRow');
  assert.ok(inline.includes('if (this.itemHasPreviewImage(item)) {\n        this.ToolImageGallery(item)\n      }'),
    '工具图片缩略图必须直接显示在工具行，不依赖展开区或详情浮窗');
  assert.ok(!inline.includes('isToolExpanded(item.id)') && !inline.includes('ToolDetailBody(') && !inline.includes('expandedFileResult('),
    '工具行原地展开已移除，详情不再渲染在工具行内');
  assert.ok(inline.includes('this.openToolDetail(item);'), '普通工具行点击打开沉浸光感详情浮窗');
  assert.ok(inline.includes('WebUiGlyph.GOAL') && inline.includes('WebUiGlyph.LAYERS'), '目标与后台任务图标保留在工具行');
  const detail = builder(source, 'ToolDetailBody');
  assert.ok(detail.includes('ToolDetailBody(item: TrajectoryItem) {\n    if (this.toolDetailOpen(item)) {'),
    '工具详情内容迁移到 ToolDetailBody，仅在浮窗当前打开时渲染');
  assert.match(detail, /if \(this\.expandedFileResult\(item\) === undefined &&\s+this\.toolFileTarget\(item\) !== undefined && !this\.itemHasPreviewImage\(item\)\) \{/,
    '非图片工具在 ToolDetailBody 保留原文件定位入口且图片工具不重复定位卡');
  assert.ok(detail.includes('this.locateToolFile(item)'), '非图片工具详情展开态必须保留原定位按钮');

  const gallery = builder(source, 'ToolImageGallery');
  assert.ok(gallery.includes('if (this.singleToolImage(item) !== undefined) {'), '单图与多图分支必须互斥');
  assert.ok(gallery.includes('this.ToolImageRow(item, file)') && gallery.includes('this.ToolImageEntry(file)'));
  assert.ok(gallery.includes('this.imageForEachKey(file, index)'), '工具图片 ForEach 必须使用对象身份键');
  assert.ok(gallery.includes('this.ToolFileLocate(item)'), '多图工具保留原文件定位按钮');

  const row = builder(source, 'ToolImageRow');
  assert.ok(row.includes('onClick((): void => { this.locateToolFile(item); })'), '单图定位按钮必须保留');
  assert.ok(row.includes('this.toolImageLocateDescription(file.name)'));
  assert.ok(row.includes('this.toolFileTarget(item) !== undefined'));
  assert.ok(/\bRow\(\{\s*space:\s*8\s*\}\)/.test(row), '单图行缩略图与定位按钮必须紧邻并排');
  assert.ok(!row.includes('Blank()'), '单图行不得用 Blank 推远定位按钮留下右侧空白背景');
  assert.ok(!row.includes(".width('100%')"), '单图行背景必须随内容收口，不得撑满整行');
  assert.ok(row.includes(".constraintSize({ maxWidth: '100%' })"), '单图行必须限制最大宽度不超过容器');

  const locate = builder(source, 'ToolFileLocate');
  assert.ok(locate.includes('this.locateToolFile(item);') && locate.includes('this.toolFileTarget(item)?.path ?? \'\''));
  assert.ok(source.includes('this.ToolFileLocate(item)'), '定位卡必须被复用');

  const folded = builder(source, 'FoldedToolImages');
  assert.ok(folded.includes('ForEach(entry.tools,'));
  assert.ok(folded.includes('this.ToolImageGallery(item)'));
  assert.ok(folded.includes('this.toolImageItemKey(item)'), '折叠工具图片 ForEach 必须使用对象身份键');

  const turn = builder(source, 'AssistantTurnCard');
  assert.ok(turn.includes('if (this.turnIsFolded(entry)) {\n        if (this.hasTurnToolImages(entry)) {\n          this.FoldedToolImages(entry)\n        }'),
    '工作步骤折叠时必须直接显示工具图片缩略图，且纯文本不增加额外折叠判断');

  const userStart = source.indexOf('if (entry.item.userAttachments !== undefined) {');
  assert.ok(userStart >= 0);
  const userBlock = source.slice(userStart, source.indexOf('if (entry.body.length > 0) {', userStart));
  assert.ok(userBlock.includes('Flex({ wrap: FlexWrap.Wrap'));
  assert.ok(userBlock.includes('Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(6), cross: LengthMetrics.vp(6) } })'),
    '用户多图必须保持 6vp 紧凑换行间距');
  assert.ok(userBlock.includes('ForEach(entry.item.userAttachments, (file: MessageAttachment) => {\n                  if (this.previewableImage(file)) {\n                    this.MessageThumbnail(file, this.userMessageSingleImage(entry))\n                  } else {\n                    this.SentAttachment(file)\n                  }'));
  assert.ok(userBlock.includes('this.imageForEachKey(file, index)'), '用户图片 ForEach 必须使用对象身份键');

  // 助手消息正文图片块：仅正规 assistantImages 可预览项，复用 MessageThumbnail 与对象身份键，不解析 Markdown 网络图片。
  const hasAssistant = method(source, 'hasAssistantImages');
  for (const part of ['item.assistantImages', 'this.previewableImage(files[i])', 'return true;']) {
    assert.ok(hasAssistant.includes(part), '助手图片判定缺少 ' + part);
  }
  assert.doesNotMatch(hasAssistant, /https?:|file:\/\/|fetch\(/, '助手图片判定不得接触网络或本地 URI');
  const assistantSingle = method(source, 'assistantMessageSingleImage');
  for (const part of ['item.assistantImages', 'this.previewableImage(files[i])', 'if (count > 1)',
    'return count === 1;']) {
    assert.ok(assistantSingle.includes(part), '助手单张图片判定缺少 ' + part);
  }
  const entryBuilder = method(source, 'conversationEntries');
  for (const part of [
    'let hasImageContent: boolean = false;',
    'if (item.assistantImages !== undefined && item.assistantImages.length > 0) {',
    'if (assistantImage.previewable === true && assistantImage.kind === \'image\') {',
    'current.parts.push({ id: `text:${item.id}`, kind: \'text\', text: item.body, item: item });',
    '} else if (hasImageContent) {',
    'current.parts.push({ id: `image:${item.id}`, kind: \'image\', text: \'\', item: item });'
  ]) {
    assert.ok(entryBuilder.includes(part), '助手图片片段投影缺少 ' + part);
  }
  const foldable = method(source, 'foldableTurn');
  assert.ok(foldable.includes("?.kind !== 'image'"), '纯图助手回复也要允许折叠工作步骤');
  assert.ok(foldable.includes("?.kind !== 'text' && entry.parts[entry.parts.length - 1]?.kind !== 'image'"),
    '折叠末段必须同时接受正文与纯图图片片段');

  const partView = builder(source, 'ConversationPartView');
  assert.ok(partView.includes('this.AnswerText(part.text, part.item.streaming, part.item.id)'));
  for (const part of [
    "if (part.kind === 'text') {",
    'if (this.hasAssistantImages(part.item)) {',
    'this.AssistantImageGallery(part.item, this.assistantMessageSingleImage(part.item))',
    "} else if (part.kind === 'image') {"
  ]) {
    assert.ok(partView.includes(part), '助手图片片段渲染缺少 ' + part);
  }

  const assistantTurn = builder(source, 'AssistantTurnCard');
  assert.ok(assistantTurn.includes('this.FoldedToolImages(entry)\n        }\n        if (this.chatFinalOnly && this.showCodeWork && !this.activeWork(entry)) {'),
    '助手折叠分支必须保留工具图片直显与仅最终回复');
  assert.ok(assistantTurn.includes("if (entry.parts[entry.parts.length - 1].kind === 'image') {"),
    '仅最终回复为纯图时必须保留图片片段');
  assert.ok(assistantTurn.includes('this.AssistantImageGallery(entry.parts[entry.parts.length - 1].item,'),
    '仅最终回复必须展示最终消息的图片');
  assert.ok(assistantTurn.includes("if (part.kind === 'text') {\n              this.AnswerText(part.text, part.item.streaming, part.item.id)\n              if (this.hasAssistantImages(part.item)) {"),
    '折叠全部回复时必须展示正文附带图片');
  assert.ok(assistantTurn.includes("} else if (part.kind === 'image') {\n              if (this.hasAssistantImages(part.item)) {"),
    '折叠全部回复时必须展示纯图片片段');

  const assistantGallery = builder(source, 'AssistantImageGallery');
  for (const part of [
    'AssistantImageGallery(item: TrajectoryItem, single: boolean)',
    'if (item.assistantImages !== undefined) {',
    'Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(6), cross: LengthMetrics.vp(6) } })',
    'ForEach(item.assistantImages, (file: MessageAttachment) => {',
    'if (this.previewableImage(file)) {',
    'this.MessageThumbnail(file, single)',
    'this.imageForEachKey(file, index)',
    ".constraintSize({ maxWidth: '100%' })"
  ]) {
    assert.ok(assistantGallery.includes(part), '助手图片画廊缺少 ' + part);
  }
  for (const bad of ['Markdown', 'http://', 'https://', 'file://', 'fetch(', 'openHistoryImage(file)']) {
    assert.ok(!assistantGallery.includes(bad), '助手图片画廊不得解析网络 Markdown 或另开预览路径：' + bad);
  }
  assert.doesNotMatch(assistantGallery, /\bImage\(/, '助手图片画廊不得另建脱离缩略图对象身份的 Image 加载');

  // 历史图片 OCR 浮窗与终端共用键盘避让；插回草稿返回会话后重测既有 TextArea 原生行数。
  assert.ok(source.includes(": this.sheet === 'terminal' || this.sheet === 'historyImage'\n              ? SheetKeyboardAvoidMode.TRANSLATE_AND_RESIZE : SheetKeyboardAvoidMode.TRANSLATE_AND_SCROLL,"),
    'historyImage 浮窗必须与 terminal 相同使用 TRANSLATE_AND_RESIZE');
  assert.ok(source.includes("this.sheet === 'sentDocument' || this.sheet === 'files' || (this.sheet === 'terminal' && this.panelPage === 'terminalFind')\n              ? SheetKeyboardAvoidMode.RESIZE_ONLY"),
    '顶部搜索时文件和附件预览均需为底栏保留键盘上方空间');
  const insert = method(source, 'insertHistoryImageText');
  assert.match(insert,
    /      this\.syncEditor\(\);\n      if \(this\.mobileDraftStore !== undefined\) \{\n        this\.persistMobileDraft\(draft\);\n      \}\n      this\.sheetDraftInserted = true;\n    \} finally \{\n      this\.historyImageInserting = false;\n    \}/,
    'OCR 草稿插入成功后必须同步输入框、写入草稿缓存并记录待重测标记');
  assert.ok(insert.indexOf('this.syncEditor();') < insert.indexOf('this.persistMobileDraft(draft);')
    && insert.indexOf('this.persistMobileDraft(draft);') < insert.indexOf('this.sheetDraftInserted = true;')
    && insert.indexOf('this.sheetDraftInserted = true;') < insert.indexOf('this.dismissHistoryImage();'),
    'OCR 待重测标记必须在同步输入框并写入草稿缓存之后、关闭浮窗之前设置');
  const disappear = method(source, 'onFeatureSheetDisappear');
  for (const part of [
    'this.restoreComposerFocus();',
    'if (this.sheetDraftInserted) {',
    'this.sheetDraftInserted = false;',
    'this.scheduleConversationEditorMeasure();',
    'this.onImeUnderlaySheetClosed();'
  ]) {
    assert.ok(disappear.includes(part), 'OCR 浮窗退场重测缺少 ' + part);
  }
  assert.ok(disappear.indexOf('this.restoreComposerFocus();') < disappear.indexOf('this.scheduleConversationEditorMeasure();')
    && disappear.indexOf('this.scheduleConversationEditorMeasure();') < disappear.indexOf('this.onImeUnderlaySheetClosed();'),
    'OCR 浮窗退场后必须在恢复焦点之后重测正文行数');
  assert.ok(source.includes('private sheetDraftInserted: boolean = false;'),
    'OCR 待重测标记必须显式声明');
}

class FakeDraft {
  constructor() {
    this.text = '';
  }
}

function compile(source) {
  const names = ['previewableImage', 'itemHasPreviewImage', 'hasTurnToolImages',
    'thumbnailIdentityOf', 'imageForEachKey', 'toolImageItemKey', 'thumbnailContextCurrent', 'thumbnailLoader',
    'thumbnailPeek', 'loadThumbnailImage', 'messageSessionCurrent', 'userMessageSingleImage', 'userImageAvailableWidth',
    'messageThumbnailWidthVp', 'hasAssistantImages', 'assistantMessageSingleImage'];
  const code = [constantsCode(source), 'class Shell {', ...names.map((name) => method(source, name)), '}', 'Shell'].join('\n');
  return runInNewContext(stripTypeScriptTypes(code), { Promise });
}

function fixture(Shell) {
  const ui = new Shell();
  const calls = { images: [], thumbnailFlags: [], peeks: [], snapshots: 0 };
  const hub = {
    selectedSessionId: 'sess-a',
    hasLocalDocument: file => file.localDoc === true,
    snapshot() {
      calls.snapshots++;
      return { selectedSessionId: this.selectedSessionId };
    },
    peekSessionThumbnail(file) {
      calls.peeks.push(file);
      if (typeof ui.nextPeek === 'function') {
        return ui.nextPeek(file);
      }
      return ui.peekUri;
    },
    loadSessionImage(file, thumbnail) {
      calls.images.push(file);
      calls.thumbnailFlags.push(thumbnail);
      if (typeof ui.nextImage === 'function') {
        return ui.nextImage(file);
      }
      return Promise.resolve('data:image/png;base64,AAAA');
    }
  };
  Object.assign(ui, {
    hub,
    calls,
    nextImage: undefined,
    nextPeek: undefined,
    peekUri: '',
    active: true,
    detailOpen: true,
    activeHostId: 'host-a',
    composerHost: 'host-a',
    composerKey: '5:host-a:sess-a',
    composerSession: 'sess-a',
    connectGeneration: 7,
    connectBusy: false,
    shellWidth: 440,
    snap: { selectedSessionId: 'sess-a' },
    thumbnailIdentities: new WeakMap(),
    thumbnailIdentitySeq: 0,
    sheet: '',
    featureSheetVisible: false,
    historyImageFile: undefined,
    historyImageOwner: '',
    historyImageGeneration: -1,
    historyImageTicket: 0,
    historyImageUri: '',
    historyImageLoading: false,
    historyImageFailed: false,
    isSubmittedPlan(item) { return item.submittedPlan === true; }
  });
  return ui;
}

async function verifyBehavior(source) {
  const Shell = compile(source);
  const fileA = { kind: 'image', name: 'same.png', bytes: 12, mediaType: 'image/png', previewable: true };
  const fileB = { ...fileA };
  const plainImg = { kind: 'image', name: 'same.png', bytes: 12, mediaType: 'image/png' };
  const plainText = { kind: 'file', name: 'same.png', bytes: 12, mediaType: 'text/plain' };
  const wrongKind = { ...fileA, kind: 'file' };

  // 可预览判定、对象身份与同名多图键：新对象必换键，旧对象重投影保持稳定，普通附件不分配标识。
  {
    const ui = fixture(Shell);
    assert.equal(ui.previewableImage(fileA), true);
    assert.equal(ui.previewableImage(plainImg), false);
    assert.equal(ui.previewableImage(wrongKind), false);
    assert.equal(ui.itemHasPreviewImage({ id: 't', toolImages: [fileA] }), true);
    assert.equal(ui.itemHasPreviewImage({ id: 't', toolImages: [plainImg] }), false);
    assert.equal(ui.itemHasPreviewImage({ id: 't', toolImages: [plainText] }), false);

    const idA = ui.thumbnailIdentityOf(fileA);
    assert.match(idA, /^thumb-\d+$/);
    assert.equal(ui.thumbnailIdentityOf(fileA), idA);
    const idB = ui.thumbnailIdentityOf(fileB);
    assert.notEqual(idA, idB, '同名同尺寸新对象必须获得不同标识');
    assert.equal(ui.thumbnailIdentitySeq, 2);
    const seq = ui.thumbnailIdentitySeq;
    const plainKey = ui.imageForEachKey(plainImg, 0);
    assert.equal(ui.thumbnailIdentitySeq, seq, '普通附件取值不得分配图片标识');
    assert.equal(plainKey, '0:same.png:12:image/png');
    assert.equal(ui.imageForEachKey(plainText, 1), '1:same.png:12:text/plain');

    const doc = { ...plainText, name: 'same.doc', localDoc: true };
    const docKey = ui.imageForEachKey(doc, 1);
    assert.equal(ui.imageForEachKey(doc, 1), docKey);
    assert.notEqual(ui.imageForEachKey({ ...doc }, 1), docKey, 'document replay must replace the nested click closure');
    const keyA = ui.imageForEachKey(fileA, 0);
    assert.equal(ui.imageForEachKey(fileA, 0), keyA);
    const keyB = ui.imageForEachKey(fileB, 0);
    assert.notEqual(keyB, keyA, '重投影图片对象必须换 ForEach 键');
    assert.ok(keyA.includes(idA) && keyB.includes(idB));
    assert.notEqual(ui.imageForEachKey(fileA, 1), keyA, '多图同对象不同位置键必须不同');

    const toolA = { id: 't1', toolImages: [fileA, fileB] };
    const toolB = { id: 't1', toolImages: [fileB, fileA] };
    const toolC = { id: 't1', toolImages: [{ ...fileA }, fileB] };
    assert.notEqual(ui.toolImageItemKey(toolA), ui.toolImageItemKey(toolB));
    assert.notEqual(ui.toolImageItemKey(toolA), ui.toolImageItemKey(toolC));
    assert.equal(ui.toolImageItemKey(toolA), ui.toolImageItemKey({ id: 't1', toolImages: [fileA, fileB] }));

    assert.equal(ui.hasTurnToolImages({ tools: [] }), false);
    assert.equal(ui.hasTurnToolImages({ tools: [{ id: 't', toolImages: [plainImg] }] }), false);
    assert.equal(ui.hasTurnToolImages({ tools: [{ id: 't', toolImages: [fileA] }] }), true);
    assert.equal(ui.hasTurnToolImages({ tools: [{ id: 't', submittedPlan: true, toolImages: [fileA] }] }), false);
  }

  // 用户图片单张/多张判定与按屏宽收敛的缩略图最大宽度框（实际宽高由 MobileThumbnail 按比例计算）。
  {
    const ui = fixture(Shell);
    const img = (extra = {}) => ({ ...fileA, imageAspect: 0.5, ...extra });
    assert.equal(ui.userMessageSingleImage({ item: { userAttachments: [img()] } }), true, '单张图片使用大图框');
    assert.equal(ui.userMessageSingleImage({ item: { userAttachments: [img(), plainText] } }), true,
      '单图加普通附件仍按单张图片');
    assert.equal(ui.userMessageSingleImage({ item: { userAttachments: [img(), img()] } }), false,
      '多张图片使用紧凑网格框');
    assert.equal(ui.userMessageSingleImage({ item: { userAttachments: [plainImg] } }), false,
      '非 previewable 图片不按缩略图计数');
    assert.equal(ui.userMessageSingleImage({ item: {} }), false, '无附件不得判为单张图片');

    ui.shellWidth = 440;
    assert.equal(ui.messageThumbnailWidthVp(true), 190);
    assert.equal(ui.messageThumbnailWidthVp(false), 96);
    ui.shellWidth = 360;
    assert.equal(ui.messageThumbnailWidthVp(true), 190);
    assert.equal(ui.messageThumbnailWidthVp(false), 96);
    ui.shellWidth = 320;
    assert.equal(ui.messageThumbnailWidthVp(true), 190);
    assert.equal(ui.messageThumbnailWidthVp(false), 96, '320 屏仍可保持两列 96');
    ui.shellWidth = 300;
    assert.equal(ui.messageThumbnailWidthVp(true), 189, '300 屏单图不得超出气泡可用宽度');
    assert.equal(ui.messageThumbnailWidthVp(false), 91, '300 屏多图两列必须按可用宽度夹紧');
    ui.shellWidth = 280;
    assert.equal(ui.messageThumbnailWidthVp(true), 173);
    assert.equal(ui.messageThumbnailWidthVp(false), 83);
    ui.shellWidth = 0;
    assert.equal(ui.messageThumbnailWidthVp(true), 190, '未知屏宽回退默认宽度');
    assert.equal(ui.messageThumbnailWidthVp(false), 96);
    for (const width of [240, 260, 280, 300, 320, 360, 440]) {
      ui.shellWidth = width;
      const available = ui.userImageAvailableWidth();
      const single = ui.messageThumbnailWidthVp(true);
      const multi = ui.messageThumbnailWidthVp(false);
      assert.ok(single >= 40 && single <= 190, width + ' 屏单图宽度框越界');
      assert.ok(multi >= 40 && multi <= 96, width + ' 屏多图宽度框越界');
      if (width >= 320) {
        assert.equal(multi, 96, width + ' 屏应保持最大 96');
      } else {
        assert.ok(multi * 2 + 6 <= available, width + ' 屏两列多图总宽不得溢出气泡');
      }
    }
  }

  // 助手消息图片：仅统计 previewable 本地图片，拒绝旧式 file/外链；单张与多图框判定互斥且不触发 Hub。
  {
    const ui = fixture(Shell);
    assert.equal(ui.hasAssistantImages({ id: 'a1' }), false, '普通无图助手消息不得触发任何扫描');
    assert.equal(ui.hasAssistantImages({ id: 'a2', assistantImages: [] }), false);
    assert.equal(ui.hasAssistantImages({ id: 'a3', assistantImages: [plainImg] }), false);
    assert.equal(ui.hasAssistantImages({ id: 'a4', assistantImages: [wrongKind, plainText] }), false);
    assert.equal(ui.hasAssistantImages({ id: 'a5', assistantImages: [fileA] }), true);
    assert.equal(ui.hasAssistantImages({ id: 'a6', assistantImages: [plainImg, fileA] }), true);
    assert.equal(ui.assistantMessageSingleImage({ id: 'a1' }), false);
    assert.equal(ui.assistantMessageSingleImage({ id: 'a2', assistantImages: [] }), false);
    assert.equal(ui.assistantMessageSingleImage({ id: 'a3', assistantImages: [plainImg] }), false);
    assert.equal(ui.assistantMessageSingleImage({ id: 'a4', assistantImages: [plainImg, fileA] }), true,
      '单张可预览图片加普通附件仍按单张大图框');
    assert.equal(ui.assistantMessageSingleImage({ id: 'a5', assistantImages: [fileA, fileB] }), false,
      '多张可预览图片使用紧凑网格框');
    assert.equal(ui.calls.images.length, 0, '判定图片展示框不得提前请求 Hub');
  }

  // 加载闭包捕获原始 file 对象并以 thumbnail=true 请求 Hub 受信 data URL。
  {
    const ui = fixture(Shell);
    const load = ui.thumbnailLoader(fileA);
    assert.equal(typeof load, 'function');
    assert.equal(await load(), 'data:image/png;base64,AAAA');
    assert.equal(ui.calls.images.length, 1);
    assert.equal(ui.calls.images[0], fileA, '必须传原始 file 对象');
    assert.deepEqual(ui.calls.thumbnailFlags, [true], '缩略图加载必须显式传 thumbnail=true');
  }

  // 同步命中缓存：构造闭包不探测；命中立即返回受信 data URL 且不触发异步加载，未命中返回空串交给既有加载。
  {
    const ui = fixture(Shell);
    ui.peekUri = 'data:image/png;base64,AAAA';
    const peek = ui.thumbnailPeek(fileA);
    assert.equal(typeof peek, 'function', 'cached 必须是可按需调用的函数');
    assert.equal(ui.calls.peeks.length, 0, '构造 cached 闭包不得提前探测缓存');
    assert.equal(peek(), 'data:image/png;base64,AAAA');
    assert.equal(ui.calls.peeks.length, 1);
    assert.equal(ui.calls.peeks[0], fileA, '必须传原始 file 对象探测缓存');
    assert.equal(ui.calls.images.length, 0, '同步命中不得再触发异步加载');
    assert.ok(ui.calls.snapshots >= 1, '同步命中必须执行既有上下文校验');
    assert.equal(peek(), 'data:image/png;base64,AAAA', '重复命中保持同一受信结果');
    assert.equal(ui.calls.peeks.length, 2);
    assert.equal(ui.calls.images.length, 0);

    ui.peekUri = '';
    assert.equal(peek(), '', '未命中返回空串交由异步加载');
    assert.equal(ui.calls.images.length, 0, '未命中不得在 cached 内触发异步加载');
  }

  // 同步命中只接受受信 data:image；非预览对象与非受信/空结果一律返回空串。
  {
    for (const file of [plainImg, wrongKind, plainText, { ...fileA, previewable: false }]) {
      const ui = fixture(Shell);
      ui.peekUri = 'data:image/png;base64,AAAA';
      assert.equal(ui.thumbnailPeek(file)(), '', '非 previewable 不得命中缓存');
      assert.equal(ui.calls.peeks.length, 0, '非 previewable 不得调用 Hub 探测');
    }
    for (const [label, uri] of [
      ['external', 'https://example.test/a.png'],
      ['non-image data', 'data:text/html;base64,AAAA'],
      ['empty', '']
    ]) {
      const ui = fixture(Shell);
      ui.peekUri = uri;
      assert.equal(ui.thumbnailPeek(fileA)(), '', label + ' 不得作为缓存命中返回');
      assert.equal(ui.calls.peeks.length, 1);
      assert.equal(ui.calls.images.length, 0);
    }
  }

  // 同步命中沿用加载闭包的上下文快照：捕获后任一会话/代际/主机/选中态变化即拒绝且不得探测 Hub。
  {
    const guards = [
      ['composerKey', (ui) => { ui.composerKey = '5:host-a:sess-b'; }],
      ['composerSession', (ui) => { ui.composerSession = 'sess-b'; }],
      ['connectGeneration', (ui) => { ui.connectGeneration++; }],
      ['composerHost', (ui) => { ui.composerHost = 'host-b'; }],
      ['activeHostId', (ui) => { ui.activeHostId = 'host-b'; }],
      ['host and session switched', (ui) => {
        ui.composerHost = 'host-b'; ui.activeHostId = 'host-b'; ui.composerSession = 'sess-b';
        ui.composerKey = '5:host-b:sess-b'; ui.hub.selectedSessionId = 'sess-b'; ui.snap.selectedSessionId = 'sess-b';
      }],
      ['hub selectedSessionId', (ui) => { ui.hub.selectedSessionId = 'sess-b'; }],
      ['snap selectedSessionId', (ui) => { ui.snap.selectedSessionId = 'sess-b'; }],
      ['active', (ui) => { ui.active = false; }],
      ['detailOpen', (ui) => { ui.detailOpen = false; }],
      ['connectBusy', (ui) => { ui.connectBusy = true; }],
      ['empty session', (ui) => { ui.composerSession = ''; }]
    ];
    for (const [label, mutate] of guards) {
      const ui = fixture(Shell);
      ui.peekUri = 'data:image/png;base64,AAAA';
      const peek = ui.thumbnailPeek(fileA);
      mutate(ui);
      assert.equal(peek(), '', label + ' 变化后同步命中必须拒绝');
      assert.equal(ui.calls.peeks.length, 0, label + ' 变化后不得探测 Hub');
      assert.equal(ui.calls.images.length, 0, label + ' 变化后不得回退异步加载');
    }
  }

  // 展开完整预览/OCR 浮窗不能使既有缩略图加载失效；关闭释放历史图状态也不清对象标识。
  {
    const ui = fixture(Shell);
    const load = ui.thumbnailLoader(fileA);
    const id = ui.thumbnailIdentityOf(fileA);
    assert.equal(await load(), 'data:image/png;base64,AAAA');
    ui.sheet = 'historyImage';
    ui.featureSheetVisible = true;
    ui.notice = '';
    ui.historyImageFile = fileA;
    ui.historyImageOwner = ui.composerKey;
    ui.historyImageGeneration = ui.connectGeneration;
    ui.historyImageTicket++;
    ui.historyImageUri = 'data:image/png;base64,BBBB';
    assert.equal(await load(), 'data:image/png;base64,AAAA');
    assert.equal(ui.calls.images.length, 2);
    assert.equal(ui.calls.images[1], fileA);
    assert.deepEqual(ui.calls.thumbnailFlags, [true, true], '预览浮窗开合不改变缩略图请求标记');
    ui.historyImageTicket++;
    ui.historyImageFile = undefined;
    ui.historyImageUri = '';
    assert.equal(ui.thumbnailIdentityOf(fileA), id);
  }

  // 非 previewable（含普通图片附件与非图片类型）不得调用 Hub。
  {
    const ui = fixture(Shell);
    for (const file of [plainImg, wrongKind, plainText, { ...fileA, previewable: false }]) {
      assert.equal(await ui.thumbnailLoader(file)(), '');
    }
    assert.equal(ui.calls.images.length, 0);
  }

  // 会话、连接代际、主机或选中态任一变化即拒绝，且不请求 Hub。
  {
    const guards = [
      ['composerKey', (ui) => { ui.composerKey = '5:host-a:sess-b'; }],
      ['composerSession', (ui) => { ui.composerSession = 'sess-b'; }],
      ['connectGeneration', (ui) => { ui.connectGeneration++; }],
      ['composerHost', (ui) => { ui.composerHost = 'host-b'; }],
      ['activeHostId', (ui) => { ui.activeHostId = 'host-b'; }],
      ['host and session switched', (ui) => {
        ui.composerHost = 'host-b'; ui.activeHostId = 'host-b'; ui.composerSession = 'sess-b';
        ui.composerKey = '5:host-b:sess-b'; ui.hub.selectedSessionId = 'sess-b'; ui.snap.selectedSessionId = 'sess-b';
      }],
      ['hub selectedSessionId', (ui) => { ui.hub.selectedSessionId = 'sess-b'; }],
      ['snap selectedSessionId', (ui) => { ui.snap.selectedSessionId = 'sess-b'; }],
      ['active', (ui) => { ui.active = false; }],
      ['detailOpen', (ui) => { ui.detailOpen = false; }],
      ['connectBusy', (ui) => { ui.connectBusy = true; }],
      ['empty session', (ui) => { ui.composerSession = ''; }]
    ];
    for (const [label, mutate] of guards) {
      const ui = fixture(Shell);
      const load = ui.thumbnailLoader(fileA);
      mutate(ui);
      assert.equal(await load(), '', label + ' 应拒绝返回图片');
      assert.equal(ui.calls.images.length, 0, label + ' 不得调用 Hub');
      assert.equal(ui.calls.thumbnailFlags.length, 0, label + ' 不应留下缩略图请求标记');
    }
  }

  // 迟到回包：Hub 返回前上下文失效必须丢弃，不把旧会话/旧主机/旧连接代际的图片交给当前界面。
  {
    const staleChecks = [
      ['connectGeneration', (ui) => { ui.connectGeneration++; }],
      ['composerHost', (ui) => { ui.composerHost = 'host-b'; }],
      ['activeHostId', (ui) => { ui.activeHostId = 'host-b'; }],
      ['composerKey', (ui) => { ui.composerKey = '5:host-a:sess-b'; }],
      ['composerSession', (ui) => { ui.composerSession = 'sess-b'; }],
      ['host and session switched', (ui) => {
        ui.composerHost = 'host-b'; ui.activeHostId = 'host-b'; ui.composerSession = 'sess-b';
        ui.composerKey = '5:host-b:sess-b'; ui.hub.selectedSessionId = 'sess-b'; ui.snap.selectedSessionId = 'sess-b';
      }],
      ['hub selectedSessionId', (ui) => { ui.hub.selectedSessionId = 'sess-b'; }]
    ];
    for (const [label, mutate] of staleChecks) {
      const ui = fixture(Shell);
      let resolveImage;
      ui.nextImage = () => new Promise((resolve) => { resolveImage = resolve; });
      const pending = ui.thumbnailLoader(fileA)();
      assert.equal(ui.calls.images.length, 1);
      assert.equal(ui.calls.images[0], fileA);
      assert.deepEqual(ui.calls.thumbnailFlags, [true], label + ' 请求必须带 thumbnail=true');
      mutate(ui);
      resolveImage('data:image/png;base64,AAAA');
      assert.equal(await pending, '', label + ' 迟到结果必须丢弃');
    }
  }

  // 非受信 URL、空串与 Hub 抛错统一收敛为空串，不向界面透出外链。
  {
    const ui = fixture(Shell);
    for (const [label, next] of [
      ['external', () => Promise.resolve('https://example.test/a.png')],
      ['non-image data', () => Promise.resolve('data:text/html;base64,AAAA')],
      ['empty', () => Promise.resolve('')],
      ['reject', () => Promise.reject(new Error('denied'))]
    ]) {
      ui.nextImage = next;
      assert.equal(await ui.thumbnailLoader(fileA)(), '', label + ' 必须收敛为空串');
    }
  }
}

async function verify(source) {
  verifyStatic(source);
  await verifyBehavior(source);
}

await verify(shellSource);

if (process.argv.includes('--self-test')) {
  const methodMutations = [
    ['previewableImage', "return file.previewable === true && file.kind === 'image';", 'return true;'],
    ['thumbnailIdentityOf', 'this.thumbnailIdentitySeq++;', 'this.thumbnailIdentitySeq += 0;'],
    ['imageForEachKey', "return index + ':thumb:' + this.thumbnailIdentityOf(file);", "return index + ':' + file.name;"],
    ['thumbnailLoader', 'const generation: number = this.connectGeneration;', 'const generation: number = 0;'],
    ['thumbnailPeek', 'const owner: string = this.composerKey;', "const owner: string = '';"],
    ['thumbnailPeek', 'const generation: number = this.connectGeneration;', 'const generation: number = 0;'],
    ['thumbnailPeek', 'const host: string = this.composerHost;', "const host: string = '';"],
    ['thumbnailPeek', 'const session: string = this.composerSession;', "const session: string = '';"],
    ['thumbnailPeek', 'if (!this.previewableImage(file) || !this.thumbnailContextCurrent(owner, generation, host, session)) {',
      'if (false) {'],
    ['thumbnailPeek', "if (uri.indexOf('data:image/') !== 0) {", 'if (false) {'],
    ['thumbnailPeek', 'const uri: string = this.hub.peekSessionThumbnail(file);',
      "const uri: string = 'data:image/png;base64,AAAA';"],
    ['thumbnailContextCurrent', '|| host !== this.activeHostId', '|| false'],
    ['thumbnailContextCurrent', '|| session !== this.composerSession', '|| false'],
    ['loadThumbnailImage', 'if (!this.previewableImage(file) || !this.thumbnailContextCurrent(owner, generation, host, session)) {',
      'if (!this.thumbnailContextCurrent(owner, generation, host, session)) {'],
    ['loadThumbnailImage', "return this.hub.loadSessionImage(file, true).then((uri: string): string => {",
      "return this.hub.loadSessionImage(file).then((uri: string): string => {"],
    ['requestHistoryImage', "this.hub.loadSessionImage(file).then((uri: string): void => {",
      "this.hub.loadSessionImage(file, true).then((uri: string): void => {"],
    ['loadThumbnailImage', 'if (!this.previewableImage(file) || !this.thumbnailContextCurrent(owner, generation, host, session)\n        || uri.indexOf(\'data:image/\') !== 0) {',
      'if (uri.indexOf(\'data:image/\') !== 0) {'],
    ['loadThumbnailImage', "|| uri.indexOf('data:image/') !== 0", '|| false'],
    ['toolImageItemKey', "key += '|' + this.thumbnailIdentityOf(files[i]);", 'key += \'|\' + files[i].name;'],
    ['userMessageSingleImage', 'if (count > 1) {\n          return false;\n        }', 'if (count > 1) {\n          return true;\n        }'],
    ['userImageAvailableWidth', 'this.shellWidth > 0 ? this.shellWidth : FALLBACK_SHELL_WIDTH_VP', 'FALLBACK_SHELL_WIDTH_VP'],
    ['messageThumbnailWidthVp', 'Math.min(MESSAGE_SINGLE_IMAGE_WIDTH_VP, available)', 'MESSAGE_SINGLE_IMAGE_WIDTH_VP'],
    ['messageThumbnailWidthVp', 'return Math.min(MESSAGE_THUMBNAIL_WIDTH_VP, Math.max(MESSAGE_IMAGE_MIN_WIDTH_VP, half));',
      'return MESSAGE_THUMBNAIL_WIDTH_VP;'],
    ['hasAssistantImages', 'if (this.previewableImage(files[i])) {', 'if (files[i] !== undefined) {'],
    ['assistantMessageSingleImage', 'if (count > 1) {\n          return false;\n        }',
      'if (count > 1) {\n          return true;\n        }']
  ];
  for (const [target, from, to] of methodMutations) {
    const original = method(shellSource, target);
    assert.ok(original.includes(from), '变异未命中方法 ' + target + '：' + from);
    const changed = original.replace(from, to);
    assert.notEqual(changed, original);
    const mutant = shellSource.replace(original, changed);
    assert.notEqual(mutant, shellSource);
    await assert.rejects(() => verify(mutant), /AssertionError|Error/, '未捕获变异：' + target + ' / ' + from);
  }
  const sourceMutations = [
    ['load: this.thumbnailLoader(file),', "load: (): Promise<string> => Promise.resolve(''),"],
    ['cached: this.thumbnailPeek(file),', "cached: (): string => '',"],
    ['if (this.hasTurnToolImages(entry)) {\n          this.FoldedToolImages(entry)\n        }', 'if (false) {\n          this.FoldedToolImages(entry)\n        }'],
    ['      if (this.itemHasPreviewImage(item)) {\n        this.ToolImageGallery(item)\n      }', ''],
    ['this.openToolDetail(item);', 'this.toggleTool(item.id);'],
    ['ToolDetailBody(item: TrajectoryItem) {\n    if (this.toolDetailOpen(item)) {', 'ToolDetailBody(item: TrajectoryItem) {\n    if (false) {'],
    ['if (this.previewableImage(file)) {\n                    this.MessageThumbnail(file, this.userMessageSingleImage(entry))\n                  } else {\n                    this.SentAttachment(file)',
      'if (true) {\n                    this.MessageThumbnail(file, this.userMessageSingleImage(entry))\n                  } else {\n                    this.SentAttachment(file)'],
    ['aspect: file.imageAspect ?? 1,', 'aspect: 1,'],
    ['this.MessageThumbnail(file, this.userMessageSingleImage(entry))', 'this.MessageThumbnail(file, true)'],
    ['heightVp: single ? MESSAGE_SINGLE_IMAGE_HEIGHT_VP : MESSAGE_THUMBNAIL_HEIGHT_VP,',
      'heightVp: single ? MESSAGE_THUMBNAIL_HEIGHT_VP : MESSAGE_SINGLE_IMAGE_HEIGHT_VP,'],
    ['    .constraintSize({ maxWidth: \'100%\' })\n    .accessibilityGroup(false)',
      '    .width(\'100%\')\n    .accessibilityGroup(false)'],
    ['if (this.previewableImage(file)) {\n            this.MessageThumbnail(file, single)',
      'if (true) {\n            this.MessageThumbnail(file, single)'],
    ['} else if (hasImageContent) {', '} else if (false) {'],
    ["|| this.sheet === 'historyImage'\n              ? SheetKeyboardAvoidMode.TRANSLATE_AND_RESIZE", "\n              ? SheetKeyboardAvoidMode.TRANSLATE_AND_RESIZE"],
    ["this.sheet === 'sentDocument' || this.sheet === 'files' || (this.sheet === 'terminal' && this.panelPage === 'terminalFind')\n              ? SheetKeyboardAvoidMode.RESIZE_ONLY", "this.sheet === 'sentDocument'\n              ? SheetKeyboardAvoidMode.RESIZE_ONLY"],
    ['if (this.sheetDraftInserted) {\n      this.sheetDraftInserted = false;\n      this.scheduleConversationEditorMeasure();\n    }', '']
  ];
  for (const [from, to] of sourceMutations) {
    const mutant = shellSource.replaceAll(from, to);
    assert.notEqual(mutant, shellSource, '源变异未命中：' + from);
    await assert.rejects(() => verify(mutant), /AssertionError|Error/, '未捕获源变异：' + from);
  }
}

console.log('PASS 消息图片缩略图接线：aspect 比例透传、单张 190x170/多张 96x108/工具 200x148、小屏收敛、原始 file 透传、缩略图 thumbnail=true 与完整预览默认参数分离、三处 cached 同步命中闭包捕获会话/代际/主机/选中态且命中不触发异步加载、未命中交回既有加载、WeakMap 对象身份键、预览浮窗不影响、会话/代际/主机守卫、普通附件/多图/定位并排与折叠直显；助手 assistantImages 纯图/图文/折叠/仅最终回复复用缩略图，historyImage 键盘避让与 OCR 返回重测');