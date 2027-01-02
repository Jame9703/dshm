#!/usr/bin/env node
/**
 * 门禁：手机鸿蒙原生移动 UI 首期垂直线（2026-12-19）。
 *
 * 覆盖：界面风格偏好与默认策略、原生壳共享 SessionHub / 主机切换 / 会话与输入区、
 * WebApp 热切换与账号菜单入口、远端代理路径前缀与 Origin 兼容。
 * 用法：node tools/check-mobile-ui.mjs [--self-test]
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const problems = [];
const passed = [];
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const must = (cond, label) => { if (cond) passed.push(label); else problems.push(label); };
const has = (text, needle) => text.includes(needle);

function callArgs(compactText, callName) {
  const results = [];
  const prefix = callName + '(';
  let cursor = 0;
  while (cursor < compactText.length) {
    const start = compactText.indexOf(prefix, cursor);
    if (start < 0) break;
    let depth = 0;
    let end = start + prefix.length - 1;
    for (; end < compactText.length; end++) {
      const ch = compactText[end];
      if (ch === '(') depth++;
      else if (ch === ')') {
        depth--;
        if (depth === 0) break;
      }
    }
    if (end >= compactText.length) break;
    results.push(compactText.slice(start + prefix.length, end));
    cursor = end + 1;
  }
  return results;
}

function hasTopExtensionLayout(view) {
  const extensionValue = '${this.conversationTopExtension()}vp';
  const height = view.match(/\.height\(`calc\(([^`]*)\)`\)/);
  const heightOk = !!height && (height[1] === '100%+' + extensionValue || height[1] === extensionValue + '+100%');
  const offset = view.match(/\.offset\(\{([^}]*)\}\)/);
  const offsetParts = offset ? offset[1].split(',').filter(part => part.length > 0) : [];
  const offsetOk = offsetParts.length === 2 && offsetParts.includes('x:0')
    && offsetParts.includes('y:-this.conversationTopExtension()');
  const starts = callArgs(view, '.contentStartOffset');
  const startOk = starts.length === 1
    && (starts[0] === '68+this.conversationTopExtension()' || starts[0] === 'this.conversationTopExtension()+68');
  const fadeCalls = view.match(/\.fadingEdge\(/g) || [];
  const fadeOk = fadeCalls.length === 1
    && view.includes('.fadingEdge(true,{fadingEdgeLength:LengthMetrics.vp(this.conversationFadeLength())})');
  return heightOk && offsetOk && startOk && fadeOk;
}

function hasClippedViewport(view) {
  const clipCalls = view.match(/\.clip\([^)]*\)/g) || [];
  if (clipCalls.length !== 1 || !view.includes('.clip(true)')) return false;
  const clipAt = view.indexOf('.clip(true)');
  const listEndAt = view.indexOf('.onScrollIndex(');
  const overlayAt = view.indexOf('.hitTestBehavior(HitTestMode.Transparent)');
  if (!(clipAt > listEndAt && listEndAt >= 0 && clipAt < overlayAt)) return false;
  const closeAt = view.lastIndexOf('}', clipAt);
  const chain = closeAt >= 0 ? view.slice(closeAt + 1, clipAt) : '';
  return chain.includes(".width('100%')") && chain.includes(".height('100%')")
    && !chain.includes('{') && !chain.includes('}');
}

function hasNoManualTopMask(view) {
  return !/\.linearGradient\(|\.linearGradientBlur\(|\.radialGradient\(|\.overlay\(|\.mask\(|\.maskShape\(/.test(view)
    && !view.includes('HitTestMode.None')
    && (view.match(/\.hitTestBehavior\(HitTestMode\.Transparent\)/g) || []).length === 1;
}

const prefs = read('platform/src/main/ets/system/LocalPrefs.ets');
must(has(prefs, "export enum UiStyle") && has(prefs, "HARMONY = 'harmony'") && has(prefs, "DSH = 'dsh'"), 'LocalPrefs 定义 UiStyle 两档');
must(has(prefs, "export const KEY_UI_STYLE: string = 'dshMobileUiStyle'"), 'AppStorage 界面风格键单点定义');
must(has(prefs, "loadUiStyle") && has(prefs, "saveUiStyle") && has(prefs, "loadActiveHost") && has(prefs, "saveActiveHost"), '偏好持久化含界面风格与当前主机');
must(has(prefs, 'loadUiStyleSync') && has(prefs, 'saveUiStyleSync') && has(prefs, 'getPreferencesSync'), '界面风格支持建窗前同步读取/落盘（避免首帧误挂 ArkWeb）');
must(has(prefs, "PREF_KEY_UI_STYLE") && has(prefs, 'return undefined;'), '界面风格无记录返回 undefined（交给首次启动策略）');
must(!has(prefs, "const KEY_UI_STYLE: string = 'uiStyle'"), '内部偏好键与导出 AppStorage 键不重名');

const ability = read('phone/src/main/ets/entryability/EntryAbility.ets');
must(has(ability, 'KEY_UI_STYLE') && has(ability, 'KEY_UI_STYLE_NOTICE'), 'EntryAbility 启动发布界面风格与一次性提示');
must(has(ability, 'upgraded = bundle.updateTime > bundle.installTime + 1000'), '新装/升级用 installTime/updateTime 判定');
must((ability.split('style = UiStyle.DSH;').length - 1) === 2 && !has(ability, 'style = upgraded ? UiStyle.DSH : UiStyle.HARMONY'), '新装与升级均默认官方 DSH 原生界面');
must(has(prefs, 'PREF_KEY_UI_STYLE_POLICY') && has(prefs, 'UI_STYLE_POLICY_VERSION') && has(prefs, 'loadUiStylePolicyVersionSync') && has(prefs, 'saveUiStylePolicyVersionSync'), '界面风格默认策略版本支持同步读写');
must(has(ability, 'policy !== UI_STYLE_POLICY_VERSION') && has(ability, 'previous !== UiStyle.DSH'), '旧版自动落盘的鸿蒙原生偏好一次性归一为 DSH，之后保留用户手动选择');
must(has(ability, 'this.bootstrapUiStyleSync()') && has(ability, 'bootstrapUiStyleSync(): void'), 'EntryAbility 在 loadContent 前同步引导界面风格');
must(has(ability, "AppStorage.get<string>(KEY_UI_STYLE) === UiStyle.HARMONY") && has(ability, 'warmWebEngineOnce'), '原生界面启动不预热 ArkWeb 引擎');
must(has(ability, 'KEY_APP_FOREGROUND') && has(ability, 'fgTick + 1'), 'EntryAbility 回前台递增刷新信号');
must(has(ability, 'KEY_ACTIVE_HOST_ID') && has(ability, 'loadActiveHost'), '启动恢复上次当前主机');

const shellArg = process.argv.find(arg => arg.startsWith('--source=') || arg.startsWith('--shell='));
const shell = shellArg
  ? readFileSync(resolve(shellArg.slice(shellArg.indexOf('=') + 1)), 'utf8')
  : read('phone/src/main/ets/mobile/MobileShell.ets');
const helpers = read('phone/src/main/ets/mobile/MobileHelpers.ets');
const theme = read('phone/src/main/ets/mobile/MobileTheme.ets');
const controls = read('phone/src/main/ets/mobile/MobileControls.ets');
must(existsSync(join(ROOT, 'phone/src/main/ets/mobile/MobileHostClient.ets')), '存在移动端 Host 管理客户端');
const client = read('phone/src/main/ets/mobile/MobileHostClient.ets');
must(has(client, '/dshm-hosts/api/list') && has(client, '/dshm-hosts/api/connect') && has(client, 'AuthSession'), 'Host 客户端复用本机 cookie 鉴权调 hosts API');
must(has(shell, 'SessionHub.shared()') && has(shell, 'subscribe(this.listener)'), '原生壳复用共享 SessionHub');
must(has(shell, '/__dshm_remote/') && has(shell, 'connectUrlFor'), '远端主机经本机同源代理接入 SessionHub');
must(has(shell, 'selectHost') && has(shell, 'LOCAL_HOST_ID'), '主机切换使用非空哨兵规避 @Builder 空串实参问题');
must(has(shell, 'onActiveHostStorageChanged') && has(shell, 'startOrRefresh'), '主机选择经 AppStorage @Watch 触发重连');
must(has(shell, 'switchStyle') && has(shell, 'UiStyle.HARMONY') && has(shell, 'UiStyle.DSH'), '原生壳提供两档界面风格切换');
must(has(shell, 'quickSend') && has(shell, 'sendDraft') && has(shell, 'cancelTurn'), '首期输入区含快捷新建发送、会话发送与停止');
must(has(shell, 'decideApproval') && has(shell, 'answerQuestion'), '待处理审批/提问可处理');
must(has(shell, "startsWith('<system-reminder>')"), '会话区过滤系统注入的 system-reminder');
must(has(shell, 'conversationEntries()') && has(shell, 'AssistantTurnCard') && has(shell, 'InlineToolRow'), '同轮助手多段输出合并到一张卡并收纳工具与思考');
must(!has(shell, "Text('DSH 助手')"), '助手回答卡片不再显示「DSH 助手」角标');
must(has(shell, 'conversationEntryHasContent') && has(shell, 'toolTarget.tools.push(item)') && has(shell, 'toolTarget.parts.push(') && has(shell, "if (item.reasoning.length > 0)"), '空内容助手消息不单独成卡，工具并入同轮卡片');
// 限定在挂载的根页、详情目标页和对应列表中检查，避免其他控件或旧注释掩盖接线回归。
function conversationChecks(page) {
  const methods = new Map();
  // A file may contain other ArkUI components before or after MobileShell.
  // Only the navigation owner's build() is relevant to the root-page checks.
  const owner = page.match(/^export struct MobileShell \{[\s\S]*?^\}/m)?.[0] ?? '';
  for (const [body, name] of owner.matchAll(/^  (?:private )?(?:async )?(\w+)\([^\n]*\)[^{}\n]*\{[\s\S]*?^  \}/gm)) {
    methods.set(name, body.replace(/^\s*\/\/[^\n]*|\/\*[\s\S]*?\*\//gm, '').replace(/\s+/g, ''));
  }
  const get = name => methods.get(name) ?? '';
  const webGlyphReady = webIcon.includes("PLAN = 'plan'") && webIcon.includes("GOAL = 'goal'")
    && webIcon.includes('this.glyph === WebUiGlyph.PLAN') && webIcon.includes('this.glyph === WebUiGlyph.GOAL')
    && webIcon.includes("'M4.9375 5.90295H11.0625'") && webIcon.includes("'M8.00024 7.99976L11.2 4.80005'")
    && webIcon.includes('Path().commands(PLAN_LINE_ONE)') && webIcon.includes('Path().commands(GOAL_ARC_OUTER)');
  const root = get('build');
  const tabs = get('RootTabsStack');
  const route = get('onChromeLayoutChanged');
  const destination = get('ConversationDestination');
  const view = get('ConversationView');
  const title = get('detailTitleBarContent');
  const scroll = get('scrollConversationToBottom');
  const composer = get('ConversationComposer');
  const composerEditSink = get('composerEditSink');
  const editSessionFromEditor = get('editSessionFromEditor');
  const surface = get('ConversationBarSurface');
  const banner = get('ConversationGoalBanner');
  const tools = get('conversationTools');
  const answer = get('AssistantTurnCard');
  const row = get('ConversationEntryRow');
  const part = get('ConversationPartView');
  const reasoning = get('ConversationReasoning');
  const reasoningOpen = get('openReasoningPreview');
  const reasoningHistory = get('openConversationReasoning');
  const reasoningCurrent = get('reasoningPreviewCurrent');
  const reasoningClear = get('clearReasoningPreview');
  const reasoningCopy = get('copyReasoningPreview');
  const reasoningWindow = get('ReasoningPreviewContent');
  const featureSheet = get('FeatureSheetLayer');
  const featureCompactHeight = get('compactFeatureHeight');
  const sheetTitle = get('sheetTitle');
  const sheetSubtitle = get('sheetSubtitle');
  const resetSheet = get('resetSheetState');
  const snapshotGuard = get('applySnapshot');
  const hostSwitch = get('onActiveHostStorageChanged');
  const activity = get('InlineToolRow');
  const toolDetail = get('ToolDetailBody');
  const toolDetailRaw = get('ToolDetailRawContent');
  const detailSheet = get('ToolDetailSheetContent');
  const openDetailRaw = get('openToolDetailRaw');
  const closeDetailRaw = get('closeToolDetailRaw');
  const selections = get('selectComposer');
  const homeBlock = get('HomeComposerBlock');
  const homeDictation = get('HomeDictationButton');
  const conversationDictation = get('ConversationDictationButton');
  const homeMenu = get('homeTools');
  const conversationMenu = get('conversationTools');
  const composerChip = get('onComposerChip');
  const menuOptions = get('addMenuOptions');
  const sendStart = page.indexOf('struct ConversationSendButton {');
  const sendEnd = sendStart >= 0 ? page.indexOf('\n}', sendStart) : -1;
  const sendButton = (sendStart >= 0 && sendEnd > sendStart ? page.slice(sendStart, sendEnd) : '')
    .replace(/^\s*\/\/[^\n]*|\/\*[\s\S]*?\*\//gm, '').replace(/\s+/g, '');
  const bodyStart = row.indexOf('Text(entry.body)');
  const bodyEnd = bodyStart >= 0 ? row.indexOf('}', bodyStart) : -1;
  const bodyText = bodyStart >= 0 && bodyEnd > bodyStart ? row.slice(bodyStart, bodyEnd) : '';
  const contentOffsetCompensated = view.includes('.contentStartOffset(68+this.conversationTopExtension())')
    || view.includes('.contentStartOffset(this.conversationTopExtension()+68)');
  const topExtension = hasTopExtensionLayout(view);
  const clippedViewport = hasClippedViewport(view);
  const noManualTopMask = hasNoManualTopMask(view);
  const detailBodyAt = detailSheet.indexOf('this.ToolDetailBody(item)');
  const detailRawAt = detailSheet.indexOf('if(this.toolDetailRaw){this.ToolDetailRawContent(item)}');
  const detailDefaultLayer = detailBodyAt >= 0 && detailRawAt > detailBodyAt ? detailSheet.slice(detailBodyAt, detailRawAt) : '';
  const detailRawLayer = detailRawAt >= 0 ? detailSheet.slice(detailRawAt) : '';
  return [
    [root.includes('HdsNavigation(this.hdsStack){') && root.includes('.mode(NavigationMode.Stack)')
      && root.includes('.navDestination(this.ConversationDestination)') && root.includes('.hideTitleBar(true,false)')
      && root.includes('this.RootTabsStack(') && !root.includes('this.ConversationView()')
      && destination.includes('HdsNavDestination(){this.ConversationView()'),
    '四个主页隐藏根标题栏，详情通过 HDS 导航栈独立进出'],
    [/@Watch\('onChromeLayoutChanged'\)\s+private detailOpen:/.test(page)
      && /if\(this\.detailOpen\)\{if\(this\.hdsStack\.size\(\)===0\)\{this\.hdsStack\.pushPathByName\('conversation',this\.snap\.selectedSessionId,true\)/.test(route)
      && /else\{[^{}]*if\(this\.hdsStack\.size\(\)>0\)\{this\.hdsStack\.pop\(true\)/.test(route)
      && destination.includes('.onBackPressed(():boolean=>{this.onShellBackTick();returntrue;})'),
    '详情栈只进一层，系统返回沿用浮层优先的返回链'],
    [route.includes('this.syncRootKeyboardOpen();')
      && get('onComposerKeyboardChanged').includes('this.syncRootKeyboardOpen();')
      && get('syncRootKeyboardOpen').includes('this.rootKeyboardOpen=!this.detailOpen&&this.imeLayoutOpen();')
      && tabs.includes('.barHeight(this.rootKeyboardOpen?0:56)')
      && tabs.includes('.barFloatingStyle(this.rootKeyboardOpen?undefined:{')
      && tabs.includes('systemMaterialEffect:{materialType:hdsMaterial.MaterialType.IMMERSIVE'),
    '根页键盘展开时隐藏悬浮页签，详情输入不改变根页布局'],
    [root.includes('.bindToScrollable([this.homeScroller,this.sessionsScroller,this.tasksScroller,this.meScroller])')
      && destination.includes('.bindToScrollable([this.detailScroller])'),
    '根页和详情标题各自绑定滚动容器'],
    [destination.includes('.titleMode(HdsNavDestinationTitleMode.MINI)')
      && destination.includes('.titleBar({') && destination.includes('content:this.detailTitleBarContent()')
      && destination.includes('MaterialType.IMMERSIVE') && destination.includes('ScrollEffectType.IMMERSIVE_GRADIENT_BLUR')
      && destination.includes('maskExtraHeight:0') && destination.includes('BlurStrategy.ENABLE'),
    '详情使用 HDS 小标题、沉浸材质和无黑边的滚动渐变模糊'],
    [contentOffsetCompensated && !view.includes('this.detailGoalHeight')
      && destination.includes('thermoCtrl:true') && destination.includes('materialLevel:hdsMaterial.MaterialLevel.ADAPTIVE')
      && destination.split('systemMaterialEffect:').length === 2
      && !(view + destination + composer + surface).includes('.backdropBlur('),
    '消息滚到标题下方，顶部系统自适应材质只模糊一次'],
    [topExtension,
      '消息列表按顶部扩展量等长上移并负偏移，contentStartOffset 等量补偿，原生动态渐隐保持'],
    [clippedViewport,
      '消息列表外层内容容器以唯一 clip(true) 裁切顶部扩展区，位于列表之后与输入浮层之前'],
    [noManualTopMask,
      '顶部手动渐变遮罩已移除，不残留手工渐隐/蒙层或命中拦截，仅保留输入浮层滚动穿透'],
    [!view.includes('this.ConversationGoalBanner()') && /Column\(\)\{this\.ConversationGoalBanner\(\)Column\(\{[^}]*\}\)\{/.test(surface)
      && banner.includes('if(this.planEnabled())') && banner.includes('.enabled(this.canSwitchPlan()).onClick(this.planAction(false))')
      && banner.includes('Text(this.goalBarDetail())') && banner.includes('this.openSessionGoalEditor()')
      && get('goalBlockMessage').includes("this.snap.goalPhase!=='blocked'")
      && get('goalBlockMessage').includes('maskedDisplay(this.snap.goalBlockedReason)')
      && get('goalBarDetail').includes('this.goalBlockMessage()')
      && get('goalBarDetail').includes('returnreason||maskedDisplay(this.snap.goalText);')
      && get('openSessionGoalEditor').includes('this.homeGoalDraft=saved!==undefined?saved.text:this.snap.goalText')
      && get('planEnabled').includes('this.snap.planPending?!this.snap.planActive:this.snap.planActive')
      && get('togglePlan').includes("this.hub.executeCommand(wanted?'/plan':'/planoff')")
      && get('goalStripHeight').includes("(this.snap.goalText.length>0&&this.snap.goalPhase!=='complete')||this.planEnabled()")
      && get('conversationBarHeight').includes('this.goalStripHeight()') && composer.includes('this.goalStripHeight()')
      && get('detailComposerContentHeight').includes('this.conversationBarHeight()'),
    '目标和计划位于输入浮层上方，可查看完整目标，预留高度同步变化'],
    [view.includes('this.ConversationComposer()') && !view.includes('HdsTabs()')
      && composer.includes('HdsTabs(){TabContent(){}.tabBar(this.ConversationBarSurface())}')
      && /\.barBackgroundBlurStyle\(BlurStyle\.NONE\)(?:\.focusOnTouch\(false\))?TextArea\(\{text:this\.editorText\(this\.editorRevision\),placeholder:/.test(composer)
      && composer.includes('.id(COMPOSER_INPUT_ID_CONVERSATION)')
      && composer.includes('.enableKeyboardOnFocus(true)')
      && composer.includes('.onChange(this.composerEditSink(this.sessionInput,this.editorRevision))')
      && !composer.includes('this.editSessionInput(text)')
      && composerEditSink.includes('this.editSessionFromEditor(draft,revision,text)')
      && editSessionFromEditor.includes('if(draft!==this.sessionInput||revision!==this.editorRevision){return;}')
      && editSessionFromEditor.includes('constpreviousVersion:number=draft.version;')
      && editSessionFromEditor.includes('draft.edit(nextRaw)')
      && editSessionFromEditor.includes('if(draft.version!==previousVersion){')
      && editSessionFromEditor.includes('this.persistMobileDraft(draft)')
      && !composer.includes('TextInput(') && !composer.includes('this.sendDraft()')
      && !surface.includes('TextInput(') && !surface.includes('TextArea(') && get('editorText').includes('this.sessionInput.text')
      && !composer.includes('.onSubmit(') && composer.includes('.onChange('),
    '原生多行 TextArea 独立覆盖在 HDS 底栏上，保留编辑与键盘输入、回车换行而非提交'],
    [/\.height\(this\.[A-Za-z0-9_]+(?:\([^)]*\))?\)/.test(composer) && !composer.includes('.height(44)')
      && composer.includes('.height(this.conversationEditorHeight())') && composer.includes('.enterKeyType(EnterKeyType.NEW_LINE)')
      && get('conversationEditorHeight').includes('returnCOMPOSER_EDITOR_BASE_HEIGHT+this.conversationEditorExtraHeight();')
      && get('conversationEditorExtraHeight').includes('this.conversationEditorMaxExtraHeight()')
      && get('conversationEditorExtraHeight').includes('extra>maxExtra?maxExtra:extra')
      && get('measureConversationEditorHeight').includes('this.conversationEditorController.getTextContentLineCount()')
      && surface.includes('ConversationSendButton({')
      && surface.includes('submit:():void=>{this.sendDraft().catch((_err:Object)=>{});}')
      && !composer.includes('ConversationSendButton(')
      && composer.includes('.position({x:this.expandedComposer()?26:64,y:COMPOSER_SHADOW_TOP_ROOM+this.goalStripHeight()+6+this.conversationAttachmentStripExtra()})'),
    '多行输入框高度随原生行数增长，发送按钮保持独立并显式触发 sendDraft，输入框位置在展开/收起两态固定为 26/64'],
    [/\.bindPopup\(this\.chatToolsVisible,this\.addMenuOptions\(false\)\)/.test(surface)
      && surface.includes('ConversationSendButton({')
      && surface.includes('this.sendDraft()') && surface.includes(".systemMaterial(tintedMaterial('regular',false,")
      && surface.includes('this.ConversationDictationButton()') && ['model', 'permission'].every(k => surface.includes("this.onComposerChip('" + k + "')")) &&
      tools.includes('this.planAction(!this.planEnabled())') && ['attach', 'camera', 'image', 'goal', 'files', 'commands'].every(k => tools.includes("this.onComposerChip('" + k + "')")),
    '消息输入栏保留模型、权限、语音和发送，加号浮层提供附件等七项工具'],
    [surface.includes('if(this.snap.attachments.length>0){this.ConversationAttachmentStrip()}')
      && !surface.includes('if(this.expandedComposer()){')
      && (surface.match(/\.visibility\(this\.expandedComposer\(\)\?Visibility\.Visible:Visibility\.None\)/g) || []).length === 3
      && (surface.match(/\.hitTestBehavior\(this\.expandedComposer\(\)\?HitTestMode\.Default:HitTestMode\.None\)/g) || []).length === 2
      && surface.includes('.enabled(this.expandedComposer())')
      && surface.includes("Row().width('100%').height(this.conversationEditorHeight()).hitTestBehavior(HitTestMode.None).visibility(this.expandedComposer()?Visibility.Visible:Visibility.None)")
      && surface.includes('composerExpanded:this.expandedComposer(),')
      && sendButton.includes('.enabled(this.composerExpanded&&this.ready)')
      && sendButton.includes('.visibility(this.composerExpanded?Visibility.Visible:Visibility.None)')
      && sendButton.includes('.hitTestBehavior(this.composerExpanded?HitTestMode.Default:HitTestMode.None)'),
    '输入栏常驻控件收起仅隐藏并脱离命中，占位行不抢触摸、发送按钮随展开态显隐与禁用'],
    [row.includes('Text(entry.body)') && bodyText.includes('.fontSize(this.chatBodyFontSize)')
      && !bodyText.includes('.maxLines(')
      && row.includes(".backgroundColor(this.hasWallpaper()?wallpaperFill(this.nativeDark):(this.nativeDark?'#292929':'#F0F3F9'))")
      && row.includes('.gesture(LongPressGesture(') && row.includes('this.userMessageActions(entry)')
      && get('userMessageActions').includes('this.sessionInput!==draft')
      && get('userMessageActions').includes('copyMobileText(this.getUIContext(),entry.body)')
      && row.includes('this.AssistantTurnCard(entry)')
      && !row.includes('messageTime') && !row.includes('entry.at')
      && /export function messageTime\(at: number\): string \{\s*if \(at <= 0\) \{\s*return '';\s*\}/.test(helpers),
    '用户消息使用明暗中性底色，保留完整正文、字号和复制，禁止在用户消息下方显示时间'],
    [answer.includes('if(entry.reasoning.length>0){this.ConversationReasoning(entry)}')
      && answer.indexOf('this.ConversationReasoning(entry)') < answer.indexOf('this.WorkSteps(entry)')
      && answer.includes('this.turnIsFolded(entry)')
      && reasoning.includes("Text(entry.streaming&&entry.body.length===0?$r('app.string.chat_thinking'):$r('app.string.chat_thought'))")
      && reasoning.includes('.onClick(()=>{this.openConversationReasoning(entry);})')
      && reasoning.includes("accessibilityDescription($r('app.string.chat_expand'))")
      && !reasoning.includes('entry.reasoning') && !reasoning.includes('isReasoningExpanded') && !reasoning.includes('expandedReasons')
      && !page.includes('expandedReasons') && !page.includes('isReasoningExpanded') && !page.includes('toggleReasoning(')
      && reasoningHistory.includes("openConversationReasoning(entry:ConversationEntry):void{if(entry.role!=='assistant'||!this.cachedEntries.includes(entry)){return;}")
      && reasoningHistory.includes('this.openReasoningPreview(entry.reasoning,this.composerSession,this.liveHostKey());'),
    '思考独立置顶，历史与落盘思考点击按原条目校验原会话后打开沉浸浮窗，不再原地展开'],
    [page.includes("@State private reasoningPreviewText: string = '';")
      && page.includes('private reasoningPreviewTicket: number = 0;')
      && page.includes("private reasoningPreviewOwner: string = '';")
      && page.includes('private reasoningPreviewHostRevision: number = -1;')
      && page.includes("private reasoningPreviewSession: string = '';")
      && reasoningOpen.includes('if(!this.appForegroundActive||text.trim().length===0||session.length===0||hostKey.length===0){return;}')
      && reasoningOpen.includes('if(session!==this.snap.selectedSessionId||session!==this.hub.snapshot().selectedSessionId||session!==this.composerSession||hostKey!==this.liveHostKey()||!this.messageSessionCurrent(this.composerKey,this.connectGeneration)){return;}')
      && reasoningOpen.includes('this.reasoningPreviewSession=session;this.reasoningPreviewText=text;')
      && reasoningOpen.includes("this.showSheet('reasoningPreview');if(!this.reasoningPreviewCurrent(ticket)){this.closeSheet();}")
      && reasoningWindow.includes('Scroll(){Text(this.reasoningPreviewText)')
      && reasoningWindow.includes('.fontFamily(this.chatTextFamily).fontSize(this.chatBodyFontSize).lineHeight(this.chatBodyFontSize*1.55)')
      && reasoningWindow.includes('.copyOption(CopyOptions.LocalDevice)') && !reasoningWindow.includes('.maxLines(')
      && reasoningWindow.includes('.systemMaterial(actionButtonMaterial(accentTint(this.nativeDark)))')
      && reasoningWindow.includes('immersiveMaterialSupported()?Color.Transparent:Light.ACCENT')
      && reasoningWindow.includes("Button($r('app.string.mobile_reasoning_copy'))")
      && reasoningWindow.includes('.onClick(():void=>{this.copyReasoningPreview();})')
      && reasoningCopy.includes('if(!this.reasoningPreviewCurrent(this.reasoningPreviewTicket)){return;}')
      && reasoningCopy.includes('copyMobileText(this.getUIContext(),this.reasoningPreviewText)')
      && !reasoningCopy.includes('substring') && !reasoningCopy.includes('slice')
      && featureSheet.includes("elseif(this.sheet==='reasoningPreview'&&this.reasoningPreviewCurrent(this.reasoningPreviewTicket)){this.ReasoningPreviewContent()}")
      && sheetTitle.includes("if(this.sheet==='reasoningPreview'){returnlocalized(getContext(this),$r('app.string.mobile_reasoning_title'));}")
      && sheetSubtitle.includes("if(this.sheet==='reasoningPreview'){returnlocalized(getContext(this),$r('app.string.mobile_reasoning_subtitle'));}")
      && featureCompactHeight.includes("if(this.sheet==='reasoningPreview')")
      && featureCompactHeight.includes('constsize:number=this.chatBodyFontSize;')
      && featureCompactHeight.includes('this.sheetLines(this.reasoningPreviewText,size,40,17)')
      && featureCompactHeight.includes('Math.min(520,')
      && !/writeFile|writePreferences|putPreferences|savePreferences|AppStorage|Preferences|console\./.test(reasoningOpen + reasoningWindow + reasoningHistory + reasoningCopy),
    '思考过程浮窗为独立沉浸光感浮层，只读展示模型实际给出的完整思考文本并支持整段复制，不落盘不记录'],
    [reasoningCurrent.includes("returnthis.sheet==='reasoningPreview'&&ticket>0&&ticket===this.reasoningPreviewTicket")
      && reasoningCurrent.includes('this.reasoningPreviewText.length>0&&this.reasoningPreviewOwner.length>0')
      && reasoningCurrent.includes('this.messageSessionCurrent(this.reasoningPreviewOwner,this.reasoningPreviewGeneration)')
      && reasoningCurrent.includes('this.reasoningPreviewSession===this.snap.selectedSessionId&&this.reasoningPreviewSession===this.hub.snapshot().selectedSessionId&&this.reasoningPreviewSession===this.composerSession')
      && reasoningCurrent.includes('this.reasoningPreviewHost===this.activeHostId&&this.reasoningPreviewHost===this.composerHost')
      && reasoningCurrent.includes('this.reasoningPreviewHostRevision===this.snap.sessionActionHost&&this.reasoningPreviewHostRevision===this.hub.terminalHostRevision()')
      && reasoningCurrent.includes('this.snap.connected&&this.hub.snapshot().connected')
      && !reasoningCurrent.includes('cachedEntries') && !reasoningCurrent.includes('trajectory')
      && reasoningClear.includes("this.reasoningPreviewTicket++;this.reasoningPreviewText='';this.reasoningPreviewOwner='';this.reasoningPreviewGeneration=-1;this.reasoningPreviewHost='';this.reasoningPreviewHostRevision=-1;this.reasoningPreviewSession='';")
      && resetSheet.includes('this.clearReasoningPreview();')
      && hostSwitch.includes("if(this.sheet==='reasoningPreview'){this.closeSheet();}")
      && snapshotGuard.includes("if(this.sheet==='reasoningPreview'&&(selectionChanged||!snapshot.connected||(previous!==undefined&&previous.activeRetrySeq!==snapshot.activeRetrySeq&&snapshot.activeRetrySeq!==0))){this.closeSheet();}")
      && snapshotGuard.includes("if(this.sheet==='reasoningPreview'&&!this.reasoningPreviewCurrent(this.reasoningPreviewTicket)){this.closeSheet();}")
      && /private liveReasoningOpen: \(text: string, session: string, hostKey: string\) => void =\s*\(text: string, session: string, hostKey: string\): void => \{ this\.openReasoningPreview\(text, session, hostKey\); \};/.test(page),
    '思考浮窗绑定当前会话、宿主代际与连接态，迟到或旧节点回调丢弃，关闭切换时清理且不随落盘对象替换关闭'],
    [answer.includes('this.ConversationPartView(entry.parts[0])')
      && answer.includes('ForEach(entry.parts,(part:ConversationPart)=>{this.ConversationPartView(part)}')
      && answer.includes('ForEach(entry.parts.slice(this.workEnd(entry)),(part:ConversationPart)=>{this.ConversationPartView(part)}')
      && answer.includes('this.ExpandedWork(entry)')
      && get('ExpandedWork').includes('LazyForEach(this.expandedWorkRows(entry)')
      && get('ExpandedWork').split('this.ConversationPartView(row.part)').length === 3
      && get('ExpandedWork').includes('NestedScrollMode.SELF_FIRST')
      && get('ExpandedWork').includes('.constraintSize({maxHeight:')
      && get('WorkSteps').includes('this.chooseWorkDisplay(entry)')
      && part.includes("if(part.kind==='tool'){if(!this.isSubmittedPlan(part.item)){this.InlineToolRow(part.item)}elseif(this.showCodeWork){this.PlanReviewStep(part.item)}}")
      && get('PlanReviewStep').includes('this.openPlanPreview(item)')
      && get('PlanReviewStep').includes('this.activityLabel(item,false)')
      && !get('PlanReviewStep').includes('MobilePlanTile(')
      && get('WorkSteps').includes('entry.tools.length')
      && get('WorkSteps').includes('this.activityLabel(entry.tools[entry.tools.length-1],false)')
      && part.includes("if(part.kind==='error'){Text(part.text)") && part.includes('.fontColor(Light.DANGER)')
      && part.includes('this.AnswerText(part.text,part.item.streaming,part.item.id)') && !part.includes('.maxLines(')
      && answer.includes('if(this.turnPlans(entry).length>0){')
      && answer.includes('ForEach(this.turnPlans(entry),(plan:TrajectoryItem)=>{MobilePlanTile({')
      && answer.includes('onOpen:():void=>{this.openPlanPreview(plan);}')
      && get('AnswerText').includes('MarkdownView({text:this.cardBody(body,messageId,streaming),') && !get('AnswerText').includes('.maxLines('),
    '同轮正文、工具和错误按片段次序绘制，保留 Markdown、完整错误提示与已提交计划卡片'],
    [row.includes("if(entry.role==='item'){if(entry.deliverables.length>0){this.ConversationDeliverables(entry)}else{this.InlineToolRow(entry.item)}}")
      && activity.includes('if(this.isSubmittedPlan(item)){MobilePlanTile({')
      && activity.includes('if(isCommandTool(item)){WebUiIcon({glyph:WebUiGlyph.TERMINAL,')
      && get('activitySymbol').includes('sys.symbol.magnifyingglass')
      && get('activityColor').includes('item.toolState===ToolState.FAILED||item.toolState===ToolState.REJECTED')
      && get('activityColor').includes('returnLight.DANGER;')
      && get('activityLabel').includes('expanded?activityDetail(item,ctx):activitySummary(item,ctx)')
      && activity.includes('Text(this.activityLabel(item,false))') && activity.includes('.maxLines(1)')
      && activity.includes('sys.symbol.chevron_right') && !activity.includes('isToolExpanded(item.id)') && activity.includes('this.openToolDetail(item)')
      && activity.includes('WebUiGlyph.GOAL') && activity.includes('WebUiGlyph.LAYERS') && activity.includes('if(this.itemHasPreviewImage(item)){this.ToolImageGallery(item)}')
      && get('isToolExpanded').includes('this.expandedTools.indexOf(id)>=0') && selections.includes('this.expandedTools=[]')
      && toolDetail.includes('ToolDetailBody(item:TrajectoryItem){if(this.toolDetailOpen(item)){') && toolDetail.includes('this.locateToolFile(item)')
      && toolDetail.includes('MobileTerminalReceiptCard({rows:this.commandEntry(item)?.receipt')
      && toolDetail.includes("$r('app.string.mobile_tool_show_raw')")
      && !toolDetail.includes('mobile_tool_hide_raw') && !toolDetail.includes('toggleToolDetailRaw')
      && !toolDetail.includes('activityLabel(item,true)')
      && toolDetail.includes('if(this.toolDetailOpen(item)){this.openToolDetailRaw();}')
      && get('openToolDetail').includes('this.toolDetailRaw=false;')
      && detailSheet.includes('Stack({alignContent:Alignment.TopStart})')
      && detailBodyAt >= 0 && detailRawAt > detailBodyAt
      && detailDefaultLayer.includes(".translate({x:this.toolDetailRaw?'-28%':'0%'})")
      && detailDefaultLayer.includes('.opacity(this.toolDetailRaw?0:1)')
      && detailDefaultLayer.includes('.hitTestBehavior(this.toolDetailRaw?HitTestMode.BLOCK_DESCENDANTS:HitTestMode.Default)')
      && detailRawLayer.includes(".translate({x:this.toolDetailRaw?'0%':'28%'})")
      && detailRawLayer.includes('.opacity(this.toolDetailRaw?1:0)')
      && detailRawLayer.includes('.hitTestBehavior(this.toolDetailRaw?HitTestMode.Default:HitTestMode.BLOCK_DESCENDANTS)')
      && (detailSheet.match(/curves\.springMotion\(0\.34,0\.86\)/g) || []).length === 2
      && detailSheet.includes('this.ToolDetailBody(item)')
      && toolDetailRaw.includes('ToolDetailRawContent(item:TrajectoryItem){if(this.toolDetailOpen(item)&&this.toolDetailRaw){')
      && toolDetailRaw.includes('Text(this.activityLabel(item,true))')
      && toolDetailRaw.includes('.copyOption(CopyOptions.LocalDevice)') && !toolDetailRaw.includes('.maxLines(')
      && (page.match(/this\.ToolDetailRawContent\(/g)||[]).length===1
      && !root.includes('ToolDetailRawContent') && !tabs.includes('ToolDetailRawContent')
      && !root.includes('activityLabel(item,true)') && !tabs.includes('activityLabel(item,true)')
      && openDetailRaw.includes('if(!this.toolDetailCurrent(this.toolDetailTicket)||this.toolDetailRaw){return;}')
      && openDetailRaw.includes('this.toolDetailSummaryHeight=this.toolDetailBodyHeight;')
      && openDetailRaw.includes('this.toolDetailRaw=true;') && openDetailRaw.includes('this.toolDetailBodyHeight=0;')
      && closeDetailRaw.includes('if(!this.toolDetailCurrent(this.toolDetailTicket)||!this.toolDetailRaw){return;}')
      && closeDetailRaw.includes('this.toolDetailRaw=false;')
      && closeDetailRaw.includes('this.toolDetailBodyHeight=this.toolDetailSummaryHeight;')
      && get('sheetGoBack').includes("if(this.sheet==='toolDetail'&&this.toolDetailRaw){this.closeToolDetailRaw();return;}")
      && get('sheetCanGoBack').includes("if(this.sheet==='toolDetail'&&this.toolDetailRaw){returntrue;}")
      && get('sheetDismissHandled').includes("if(this.sheet==='toolDetail'&&this.toolDetailRaw){returntrue;}")
      && get('onShellBackTick').includes("if(this.sheet==='toolDetail'&&this.toolDetailRaw){this.closeToolDetailRaw();return;}")
      && page.includes("if (action.reason === DismissReason.PRESS_BACK && this.sheet === 'toolDetail' && this.toolDetailRaw) {"),
    '命令、工具与特殊事件使用一行摘要，点击在工具详情浮窗 ToolDetailBody 展示完整详情，原始输出仅经独立子页查看，主页不直接展开并保留目标、图标与图片专用入口'],
    [answer.includes('this.toggleReadAloud(entry)') && answer.includes('this.shareAssistantText(entry)') &&
      answer.includes('copyMobileText(this.getUIContext(),this.finalReply(entry))') &&
      ['chat_read', 'chat_read_stop', 'chat_share', 'chat_copy_reply'].every(id => answer.includes('app.string.' + id)),
    '精简消息卡保留朗读、停止和分享及读屏标签'],
    [title.includes('mainTitle:this.snap.subagentParentId&&this.activeChildTitle?maskedDisplay(this.activeChildTitle):this.snap.selectedTitle') && title.includes('subTitle:this.composerHint()')
      && title.includes('menu:{value:items') && title.includes('if(this.snap.running&&!this.snap.subagentReadOnly){items.push(')
      && title.includes("this.openTurnPanel('agentRoster')") && title.includes('this.returnToParent()')
      && title.includes('action:this.stopHandler()') && title.includes('this.archiveCurrentSession()')
      && !title.includes('stackBuilder:') && !title.includes('bottomBuilder:'),
    '详情标题、副标题和操作菜单由系统标题栏承载'],
    [destination.includes('.systemTransition(NavigationSystemTransitionType.DEFAULT)')
      && !/\.custom(?:NavContent)?Transition\(/.test(root + destination)
      && !/\.translate\(\{x:/.test(root + destination + view)
      && !/setTimeout\(|\.animateTo\(/.test(route + destination + title)
      && !/\b(?:detailShift|detailSlideOffset|detailTitleIn|detailBackIn|syncDetailTitleAnimation|detailTitleEnterToken)\b/.test(page),
    '标题与内容使用同一系统转场，移除手写分层位移和延时淡入'],
    [/List\(\{[^}]*initialIndex:this\.conversationRowSource\.totalCount\(\)/.test(view)
      && view.includes('scroller:this.detailScroller')
      && /LazyForEach\(this\.conversationRowSource,[\s\S]*?,\(row:ConversationRow\)=>row\.key\)ListItem\(\)\{Column\(\)\{MobileLiveAssistant\(\{[\s\S]*?\}\)Column\(\)\.width\('100%'\)\.height\(this\.detailComposerContentHeight\(\)\+12\)\}\.width\('100%'\)\}/.test(view),
    '会话从末尾输入浮层留白项开始排版，避免首屏先出现历史顶部'],
    [view.includes('MobileLiveAssistant({hub:this.hub,sessionId:this.snap.selectedSessionId,hostKey:`${this.activeHostId}:${this.connectGeneration}`,visible:this.active&&this.appForegroundActive&&this.detailOpen,')
      && view.includes('workspace:this.messageWorkspace,waiting:this.waitingForFirstResponse(),durableBody:this.liveDurableTailBody(),durableReasoning:this.liveDurableTailReasoning(),onGrow:this.liveAssistantGrow,onOpenReasoning:this.liveReasoningOpen})')
      && get('liveDurableTailBody').includes("if(entries[i].role==='user'||entries[i].role==='goalTrigger'){return'';}")
      && get('liveDurableTailBody').includes("if(entries[i].role==='assistant'){returnentries[i].body;}")
      && get('liveDurableTailReasoning').includes("if(entries[i].role==='user'||entries[i].role==='goalTrigger'){return'';}")
      && get('liveDurableTailReasoning').includes("if(entries[i].role==='assistant'){returnentries[i].reasoning;}")
      && get('onLiveAssistantGrow').includes('if(!this.detailOpen||!this.active||!this.appForegroundActive){return;}')
      && get('onLiveAssistantGrow').includes('if(!this.detailAtBottom||this.detailScrolling||this.historyTouch){return;}')
      && get('onLiveAssistantGrow').includes('if(!this.detailTailAtViewportEnd()){return;}')
      && get('onLiveAssistantGrow').includes('this.scrollConversationToBottom(true);')
      && get('detailTailAtViewportEnd').includes('this.detailScroller.getItemRect(total)')
      && get('detailTailAtViewportEnd').includes('rect.y+rect.height<=this.detailListViewport+2'),
    '尾部实时助手挂载在留白占位内并绑定当前会话与前后台可见态，增长仅在贴底未手势阅读时跟随'],
    [scroll.includes('this.detailScrollFrame=frame;this.getUIContext().postFrameCallback(frame)')
      && scroll.includes('this.detailScrollFrame!==undefined') && scroll.includes('this.detailScrollFrame!==frame')
      && scroll.includes('!this.detailAtBottom') && scroll.includes('sessionId!==this.snap.selectedSessionId')
      && scroll.includes('this.conversationRowSource.totalCount()')
      && scroll.includes('this.detailScroller.scrollToIndex(total,false,ScrollAlign.END)')
      && /\.onScrollStart\(\(\)=>\{[^{}]*this\.detailScrollFrame=undefined;/.test(view)
      && !scroll.includes('setTimeout(') && !view.includes('.onAppear(()=>{this.scrollConversationToBottom()'),
    '按帧合并滚动，贴底时跟随至对话及待答项尾部，阅读历史时保留位置'],
    [!homeBlock.includes('HomeDictationButton(')
      && (get('HomeTab').match(/this\.HomeDictationButton\(\)/g) || []).length === 1
      && get('HomeTab').includes('MobileVoiceDock({visible:this.active&&this.appForegroundActive&&this.tab===TAB_HOME&&!this.detailOpen,')
      && homeBlock.includes('this.editHomeInput(text)')
      && homeDictation.includes('this.homeDictationActive()')
      && homeDictation.includes('this.toggleHomeDictation()')
      && homeDictation.includes('.systemMaterial(actionButtonMaterial(')
      && homeDictation.includes('mobile_dictation_listening') && homeDictation.includes('mobile_dictation_start')
      && get('homeDictationActive').includes('this.dictationActive()&&this.dictationTargetHome')
      && get('toggleHomeDictation').includes('this.toggleDictationFor(true)'),
    '首页独立悬浮空心麦克风按钮，听写中切换停止且不误触'],
    [!page.includes('sys.symbol.mic_fill')
      && homeDictation.includes("SymbolGlyph($r('sys.symbol.mic'))")
      && conversationDictation.includes("SymbolGlyph($r('sys.symbol.mic'))")
      && homeDictation.includes("SymbolGlyph($r('sys.symbol.square_fill'))")
      && conversationDictation.includes("SymbolGlyph($r('sys.symbol.square_fill'))"),
    '首页与会话语音按钮统一使用空心麦克风图标，听写中显示停止'],
    [/\.onClick\(\(\)=>\{this\.homeToolsVisible=true;\}\)\.bindPopup\(this\.homeToolsVisible,this\.addMenuOptions\(true\)\)/.test(homeBlock)
      && /\.onClick\(\(\)=>\{this\.chatToolsVisible=true;\}\)\.bindPopup\(this\.chatToolsVisible,this\.addMenuOptions\(false\)\)/.test(surface)
      && !homeBlock.includes('this.openComposerSheet()')
      && !page.includes('.bindMenu(')
      && menuOptions.includes('builder:home?():void=>this.homeTools():():void=>this.conversationTools()')
      && menuOptions.includes('placement:Placement.TopLeft')
      && menuOptions.includes('enableArrow:false')
      && menuOptions.includes('focusable:false')
      && menuOptions.includes('keyboardAvoidMode:KeyboardAvoidMode.DEFAULT')
      && page.includes("keyboardAvoidMode: this.sheet === 'model' || this.sheet === 'permission'")
      && page.includes("? SheetKeyboardAvoidMode.NONE : this.sheet === 'messageSearch' || this.sheet === 'turnOutline' || this.sheet === 'sessionSchedule' || this.sheet === 'planPreview' ||\n              this.sheet === 'sentDocument' || this.sheet === 'files' || (this.sheet === 'terminal' && this.panelPage === 'terminalFind')\n              ? SheetKeyboardAvoidMode.RESIZE_ONLY")
      && page.includes("return (this.sheet === 'executionTrace' || this.sheet === 'messageSearch' || this.sheet === 'turnOutline' || this.sheet === 'historyImage') ? SheetSize.LARGE\n      : this.sheet === 'planPreview' ? this.planPreviewSheetHeight(notice)\n      : this.sheet === 'sentDocument' ? SheetSize.LARGE")
      && page.includes("this.sheet === 'terminal' || this.sheet === 'historyImage'")
      && page.includes("this.sheet === 'turnQueue' ? SheetKeyboardAvoidMode.RESIZE_ONLY")
      && page.includes('? SheetKeyboardAvoidMode.TRANSLATE_AND_RESIZE : SheetKeyboardAvoidMode.TRANSLATE_AND_SCROLL')
      && get('onFeatureSheetDisappear').includes('this.restoreComposerFocus();')
      && !get('onFeatureSheetDisappear').includes('this.scheduleComposerFocusRestore(')
      && menuOptions.includes('autoCancel:true')
      && menuOptions.includes('radius:22')
      && menuOptions.includes('targetSpace:6')
      && menuOptions.includes('systemMaterial:this.sheetSystemMaterial()')
      && menuOptions.includes('onStateChange:(event:PopupStateChangeParam):void=>{if(!event.isVisible){')
      && menuOptions.includes('if(home){this.homeToolsVisible=false;}else{this.chatToolsVisible=false;}')
      && menuOptions.includes('this.scheduleComposerFocusRestore(COMPOSER_FOCUS_RESTORE_DELAY_MS)')
      && menuOptions.includes('options.popupColor=Light.CARD_STRONG')
      && homeBlock.includes('.focusOnTouch(false)') && surface.includes('.focusOnTouch(false)'),
    '首页与会话加号改用 focusable:false 的浮层菜单保持键盘，保留系统材质并在收起时复位可见态与输入焦点'],
    [page.includes("from './MobileHistoryImage'") && page.includes('MobileHistoryImage({')
      && page.includes('source: this.historyImageUri,')
      && page.includes('onDecodeFailed: (): void => { this.onHistoryImageDecodeFailed(); }')
      && page.includes('if (file.previewable !== true) {') && page.includes('this.hub.loadSessionImage(file)')
      && page.includes("uri.indexOf('data:image/') === 0 ? uri : ''")
      && get('releaseHistoryImage').includes('this.historyImageTicket++;')
      && get('releaseHistoryImage').includes("this.historyImageUri='';"),
    '历史图片经原生预览组件展示，仅接受可预览附件的本机 data URL 并在释放时清理引用'],
    [['photo', 'image', 'file'].every(k => homeMenu.includes("this.pickHomeStaged('" + k + "')"))
      && homeMenu.includes('this.openHomeGoalEditor()')
      && homeMenu.includes('this.toggleHomePlanNext()')
      && !homeMenu.includes('this.openCommandsSheet()')
      && ["camera", "picture", "doc_text"].every(k => homeMenu.includes("$r('sys.symbol." + k + "')"))
      && homeMenu.includes("this.AddToolItem(WebUiGlyph.GOAL,$r('app.string.mobile_add_goal'),true,()=>{this.openHomeGoalEditor();})")
      && homeMenu.includes("this.AddToolItem(WebUiGlyph.PLAN,this.homeInput.plan?$r('app.string.mobile_plan_off'):$r('app.string.mobile_add_plan'),!this.sending,()=>{this.toggleHomePlanNext();})")
      && !homeMenu.includes("sys.symbol.scope") && !homeMenu.includes("sys.symbol.list_bullet")
      && webGlyphReady
      && (homeMenu.match(/this\.AddToolDivider\(\)/g) || []).length === 2
      && homeMenu.includes('this.openCaptureTools(true)'),
    '首页加号菜单分发拍照/图片/文件、扫描识别、目标与计划，未绑定会话时不提供斜杠命令'],
    [['attach', 'camera', 'image', 'goal', 'files', 'commands'].every(k => conversationMenu.includes("this.onComposerChip('" + k + "')"))
      && ["camera", "picture", "doc_text", "folder", "code"].every(k => conversationMenu.includes("$r('sys.symbol." + k + "')"))
      && conversationMenu.includes("this.AddToolItem(WebUiGlyph.GOAL,$r('app.string.mobile_add_goal'),true,()=>{this.onComposerChip('goal');})")
      && conversationMenu.includes("this.AddToolItem(WebUiGlyph.PLAN,this.planEnabled()?$r('app.string.mobile_plan_off'):$r('app.string.mobile_add_plan'),this.canSwitchPlan(),this.planAction(!this.planEnabled()))")
      && conversationMenu.includes("this.AddToolItem(WebUiGlyph.TERMINAL,this.terminalShelf.tabs.length>0?$r('app.string.mobile_terminal_resume'):$r('app.string.mobile_add_terminal'),")
      && !conversationMenu.includes("sys.symbol.scope") && !conversationMenu.includes("sys.symbol.list_bullet")
      && webGlyphReady
      && conversationMenu.includes("$r('app.string.mobile_add_workspace')")
      && (conversationMenu.match(/this\.AddToolDivider\(\)/g) || []).length === 3
      && conversationMenu.includes('this.openCaptureTools(false)') && conversationMenu.includes("this.onComposerChip('terminal')")
      && get('scanCurrent').includes('this.scanDraft===this.sessionInput')
      && ['document','sheet','recognize','ocr'].every(k => get('CaptureTools').includes("this.startMobileScan('" + k + "',home)")),
    '会话加号菜单分发相机/相册/文件、目标与计划、扫描识别、终端、工作区与命令'],
    [composerChip.includes("kind==='commands'){this.openCommandsSheet();")
      && composerChip.includes("kind==='files'){this.openFilesSheet();")
      && composerChip.includes("kind==='attach'){this.addAttachment().catch(")
      && composerChip.includes("kind==='camera'){this.addPhoto().catch(")
      && composerChip.includes("kind==='image'){this.addAttachment(true).catch(")
      && get('planAction').includes('this.togglePlan(wanted,owner,generation).catch(')
      && composerChip.includes("kind==='goal'){this.openSessionGoalEditor();")
      && get('submitSessionGoal').includes('this.hub.createGoal(objective,rounds)')
      && get('submitSessionGoal').includes('this.hub.editGoal(objective,id,revision,rounds)')
      && get('currentGoalEditor').includes('this.goalSession===this.hub.snapshot().selectedSessionId'),
    '会话工具按类型分发，相册走图片附件，目标在当前会话确认后提交'],
    [get('sendDraft').includes('if((!text&&!hasAttachments)||!sid||this.sending')
      && get('sendDraft').includes('constpendingAttachments:PendingAttachment[]=this.hub.snapshot().attachments.slice();')
      && get('sendDraft').includes('consthasAttachments:boolean=pendingAttachments.length>0;')
      && get('sendDraft').includes('if(text.length>0){constcommand:CommandCandidate|undefined=this.findCommandForText(text);')
      && get('sendDraft').includes("constpromptText:string=this.documentPrompt(text.length>0?text:'请查看附件',")
      && get('sendDraft').includes('this.hub.sendPrompt(promptText,')
      && surface.includes('ready:(this.sessionHasText||this.snap.attachments.length>0)&&!this.dictationActive()&&!this.sending&&!this.attachBusy&&!this.connectBusy&&!this.sessionMissingAttachments&&!this.planSwitchBusy')
      && get('homeCanSend').includes('return(this.homeInput.text.trim().length>0||this.homeInput.files.length>0||this.homeInput.goal.trim().length>0)&&!(this.dictation!==undefined&&this.dictationActive())&&!this.homeAttachBusy&&!this.connectBusy&&this.composerHost===this.activeHostId&&!this.sending&&this.snap.phase===HubPhase.LIVE;'),
    '消息允许仅附件无文字发送，听写、上传与发送中禁用']
  ];
}
function deliverablesChecks(componentSource, resourceSource, page) {
  const strip = text => text.replace(/^\s*\/\/[^\n]*|\/\*[\s\S]*?\*\//gm, '');
  const component = strip(componentSource).replace(/\s+/g, '');
  const methods = new Map();
  for (const [body, name] of page.matchAll(/^  (?:private )?(?:async )?(\w+)\([^\n]*\)[^{}\n]*\{[\s\S]*?^  \}/gm)) {
    methods.set(name, strip(body).replace(/\s+/g, ''));
  }
  const get = name => methods.get(name) ?? '';
  let resources = [];
  try {
    const parsed = JSON.parse(resourceSource);
    resources = Array.isArray(parsed.string) ? parsed.string : [];
  } catch {
    resources = [];
  }
  const values = new Map(resources.map(row => [row && row.name, row && row.value]));
  const referenced = [...componentSource.matchAll(/\$r\('app\.string\.(mobile_deliverables_[a-z_]+)'/g)].map(m => m[1]);
  const required = ['mobile_deliverables_file', 'mobile_deliverables_unlocatable', 'mobile_deliverables_locate_hint',
    'mobile_deliverables_copy_hint', 'mobile_deliverables_aria_separator', 'mobile_deliverables_expand',
    'mobile_deliverables_collapse', 'mobile_deliverables_expand_aria', 'mobile_deliverables_collapse_aria'];
  const resourcesOk = resources.length > 0
    && required.every(key => referenced.includes(key) && typeof values.get(key) === 'string' && values.get(key).trim().length > 0)
    && referenced.every(key => values.has(key))
    && (values.get('mobile_deliverables_expand').match(/%d/g) || []).length === 1
    && (values.get('mobile_deliverables_expand_aria').match(/%d/g) || []).length === 1;

  const card = component.includes('@ComponentexportstructMobileDeliverables{')
    && component.includes('@Propfiles:PresentedDocument[]=[];')
    && component.includes('constCOLLAPSED_LIMIT:number=3;')
    && component.includes('returnthis.files.slice(0,COLLAPSED_LIMIT);')
    && component.includes('constnext:boolean=!this.expanded;')
    && component.includes('this.onToggle(next);') && component.includes('this.expanded=next;')
    && component.includes('this.visibleFiles()') && component.includes('this.ToggleRow()')
    && component.includes('this.toggleExpanded();')
    && component.includes('Text(this.displayName(item.path))') && component.includes('Text(this.detailOf(item))')
    && !component.includes('Text(item.description') && !component.includes('Text(item.path');

  const sanitized = component.includes('briefDescription(item.description,item.path,name)')
    && component.includes('text.split(trimmedPath).join(name)')
    && component.includes('stripTrailingNote(text)')
    && component.includes('if(isAbsolutePathToken(token)){')
    && component.includes('parts.push(name);')
    && component.includes('text.substring(0,BRIEF_DESCRIPTION_LIMIT-1)')
    && component.includes('LongPressGesture({duration:460,repeat:false})')
    && component.includes('this.copyName(item.path);')
    && component.includes('copyMobileText(this.getUIContext(),name);')
    && component.includes('if(Date.now()-this.copiedAt<LONG_PRESS_CLICK_GUARD_MS){return;}')
    && component.includes('if(this.canLocate(item.path)){this.onLocate(item.path);return;}')
    && component.includes('message:$r(\'app.string.mobile_deliverables_unlocatable\')')
    && component.includes('accessibilityText(this.rowAria(item))')
    && !component.includes('Web({') && !component.includes('fetch(') && !component.includes('file://')
    && !/https?:\/\//.test(componentSource)
    && !/\b(?:any|unknown)\b/.test(strip(componentSource))
    && !/\bas\s+[A-Za-z_]/.test(strip(componentSource));

  const builder = get('ConversationDeliverables').includes('MobileDeliverables({files:entry.deliverables,canLocate:this.deliverableCanLocateAction(),onPreview:this.deliverableLocateAction(entry,true),onLocate:this.deliverableLocateAction(entry)')
    && (!component.includes('onToggle:') || get('ConversationDeliverables').includes('onToggle:this.deliverableToggleAction(entry)'));
  const assistant = get('AssistantTurnCard');
  const assistantSlot = assistant.indexOf('if(entry.deliverables.length>0){this.ConversationDeliverables(entry)}');
  const assistantOrder = assistantSlot > assistant.indexOf('this.ConversationPartView(part)')
    && assistantSlot > assistant.indexOf('this.turnPlans(entry)');
  const itemRow = get('ConversationEntryRow').includes("if(entry.role==='item'){if(entry.deliverables.length>0){this.ConversationDeliverables(entry)}else{this.InlineToolRow(entry.item)}}");
  const noDuplicateInSteps = !get('WorkSteps').includes('Deliverables');
  const merged = get('appendDeliverables');
  const mergeOk = merged.includes('documents===undefined')
    && merged.includes('doc.path.trim().length===0')
    && merged.includes('if(entry.deliverables[j].path===doc.path){found=j;break;}')
    && merged.includes('entry.deliverables[found]=next;') && merged.includes('entry.deliverables.push(next);');
  const canLocate = get('deliverableCanLocateAction').includes('this.deliverableSessionCurrent(key,generation,workspace)')
    && get('deliverableCanLocateAction').includes('workspaceFile(path,workspace,0)!==undefined');
  const locate = get('deliverableLocateAction').includes('this.deliverableSessionCurrent(key,generation,workspace)')
    && get('deliverableLocateAction').includes('if(!this.deliverablePathAllowed(entryId,path)){return;}')
    && get('deliverableLocateAction').includes('&&this.deliverablePathAllowed(entryId,path));')
    && component.includes('this.onPreview(item.path);')
    && get('deliverableLocateAction').includes('workspaceFile(path,workspace,0)')
    && get('deliverableLocateAction').includes('this.openFilesSheet(link)');
  const scoped = get('deliverableSessionCurrent').includes('workspace.length>0&&workspace===this.messageWorkspace&&this.messageSessionCurrent(key,generation)')
    && get('deliverablePathAllowed').includes('entries[i].id!==entryId')
    && get('deliverablePathAllowed').includes('files[j].path===path');
  const wired = page.includes("import { MobileDeliverables } from './MobileDeliverables';")
    && builder && assistantSlot >= 0 && assistantOrder && itemRow && noDuplicateInSteps;
  return [
    [resourcesOk, '交付物资源文案齐全且展开计数占位完整'],
    [card, 'MobileDeliverables 只展示文件名与简短说明，默认最多 3 件并按需展开/收起'],
    [sanitized, '交付物不加载远程内容且不泄露绝对路径，长按复制文件名、点按仅定位会话工作区文件'],
    [wired, '助手回合尾部与独立交付条目优先渲染交付物卡，折叠工作步骤不重复展示'],
    [mergeOk && canLocate && locate && scoped, '交付物按路径保序覆盖去重，定位校验会话、工作区与条目路径'],
  ];
}
function fixedMeRows(view, widgets) {
  const surface = widgets.match(/export struct PressSurface \{[\s\S]*?\n\}/)?.[0] ?? '';
  const rows = ['MeFeatureRow', 'MeIdentityCard'].map(name => {
    const start = view.indexOf('  ' + name + '(');
    return view.slice(start, view.indexOf('\n  }', start));
  });
  return rows.every(row => {
    const instances = [...row.matchAll(/PressSurface\(\{([\s\S]*?)onTap:/g)];
    return instances.length > 0 && instances.every(match => /highlightOnly:\s*true/.test(match[1]));
  }) && surface.includes('highlightOnly: boolean = false')
    && /\.clickEffect\(this\.highlightOnly\s*\?\s*null\s*:/.test(surface)
    && surface.includes('Light.PRESS_BG') && surface.includes('TouchType.Cancel')
    && surface.includes('TouchType.Move') && !surface.includes('.scale(');
}
function sheetRowsStable(view) {
  return ['HostRow', 'SystemRadioRow', 'ModelsHomeRowTabBar', 'ModelsProviderAddTabBar', 'PermissionOptionRow',
    'GeneralSettingRow', 'DiagnosticsHomeRow', 'PairingMethodRow', 'DeviceMethodRow', 'HarmonyMethodRow',
    'NewSessionOptionRow', 'NewSessionModelRow', 'WorkspaceOptionRow', 'WorkspaceDefaultRow'].every(name => {
    const start = view.indexOf('\n  ' + name + '(');
    const row = view.slice(start, view.indexOf('\n  }', start));
    return start >= 0 && row.includes('.stateStyles(') && !row.includes('PRESS_SCALE_ROW');
  });
}
must(['refreshProviderCatalog', 'refreshSkills', 'refreshAgentPresets'].every(action => shell.includes('this.hub.' + action + '()')),
  '模型提供方、技能和 Agent 预设读取对应目录');
must(sheetRowsStable(shell), '浮窗列表和子页行只使用原位按压反馈');
const meTab = shell.slice(shell.indexOf('  MeTab() {'), shell.indexOf('  private addMenuOptions('));
must(['ui-theme', 'ui-conversation'].every(key => meTab.includes('general:' + key) && shell.includes("group.title !== '" + key + "'")),
  '字体和会话设置按功能归组，避免与通用设置重复');
must(shell.includes("permissionWebGlyph(this.permissionCurrentFor('default'))"), '默认会话权限图标只取默认值');
const webIcon = read('phone/src/main/ets/mobile/WebUiIcon.ets');
for (const icon of ['agent_preset', 'skill', 'gauge', 'light', 'layers', 'remote_connection', 'link', 'terminal', 'info', 'question', 'sliders_two']) {
  const id = 'WebUiGlyph.' + icon.toUpperCase();
  must(shell.includes('this.MeWebIcon(' + id + ')') && webIcon.includes('this.glyph === ' + id), 'WebUI 图标 ' + id);
}
must(fixedMeRows(shell, controls), '我的页按下只改变背景，滚动和取消手势可清除高亮');
if (process.argv.includes('--self-test')) {
  must(!sheetRowsStable(shell.replaceAll('.stateStyles(', '.clickEffect(')), '检出浮窗行恢复缩放');
  must(!fixedMeRows(shell.replaceAll('highlightOnly: true', 'highlightOnly: false'), controls), '检出设置行恢复缩放');
  must(!fixedMeRows(shell, controls.replace('this.highlightOnly ? null :', '')), '检出按压组件无条件缩放');
  must(!fixedMeRows(shell, controls.replaceAll('TouchType.Cancel', 'TouchType.Up')), '检出滑动取消丢失');
}

const deliverablesSource = read('phone/src/main/ets/mobile/MobileDeliverables.ets');
const deliverablesResources = read('phone/src/main/resources/base/element/mobile_deliverables.json');
for (const [condition, message] of conversationChecks(shell)) must(condition, message);
{
  const reasoningResourcePath = 'phone/src/main/resources/base/element/mobile_reasoning.json';
  const reasoningResourceExists = existsSync(join(ROOT, reasoningResourcePath));
  const reasoningResource = reasoningResourceExists ? read(reasoningResourcePath) : '';
  const reasoningKeys = ['mobile_reasoning_title', 'mobile_reasoning_subtitle', 'mobile_reasoning_copy'];
  const reasoningValues = (text) => {
    const values = new Map();
    try {
      const parsed = JSON.parse(text);
      for (const row of Array.isArray(parsed.string) ? parsed.string : []) {
        if (row && typeof row.name === 'string' && typeof row.value === 'string') values.set(row.name, row.value);
      }
    } catch { /* 文案资源损坏按缺失处理 */ }
    return values;
  };
  const reasoningResourceOk = (text) => {
    const values = reasoningValues(text);
    return reasoningKeys.every(key => typeof values.get(key) === 'string' && values.get(key).trim().length > 0);
  };
  must(reasoningResourceExists && reasoningResourceOk(reasoningResource), '思考过程浮窗标题、副标题与复制按钮文案资源齐全');
  if (process.argv.includes('--self-test')) {
    const mutated = reasoningResource.replace(/("name"\s*:\s*"mobile_reasoning_copy"\s*,\s*"value"\s*:\s*)"[^"]*"/, '$1""');
    must(mutated !== reasoningResource && !reasoningResourceOk(mutated), '检出思考过程浮窗文案资源缺失');
  }
}
for (const [condition, message] of deliverablesChecks(deliverablesSource, deliverablesResources, shell)) must(condition, message);
if (process.argv.includes('--self-test')) {
  const deliverableRows = deliverablesChecks(deliverablesSource, deliverablesResources, shell);
  const detectDeliverable = (nextComponent, nextResources, nextShell, label) => {
    if (!deliverableRows.every(([ok]) => ok)) return;
    must(deliverablesChecks(nextComponent, nextResources, nextShell).some(([ok], index) => deliverableRows[index][0] && !ok), label);
  };
  let candidate = deliverablesSource.replace('const COLLAPSED_LIMIT: number = 3;', 'const COLLAPSED_LIMIT: number = 5;');
  if (candidate !== deliverablesSource) detectDeliverable(candidate, deliverablesResources, shell, '检出交付物默认收起阈值失效');
  candidate = deliverablesSource.replace('this.expanded = next;', 'this.expanded = false;');
  if (candidate !== deliverablesSource) detectDeliverable(candidate, deliverablesResources, shell, '检出交付物展开按钮失效');
  candidate = deliverablesSource.replace('this.files.slice(0, COLLAPSED_LIMIT)', 'this.files');
  if (candidate !== deliverablesSource) detectDeliverable(candidate, deliverablesResources, shell, '检出交付物超限未折叠');
  candidate = deliverablesSource.replace('Text(this.displayName(item.path))', 'Text(item.path)');
  if (candidate !== deliverablesSource) detectDeliverable(candidate, deliverablesResources, shell, '检出交付物裸展示完整路径');
  candidate = deliverablesSource.replace('copyMobileText(this.getUIContext(), name);', '');
  if (candidate !== deliverablesSource) detectDeliverable(candidate, deliverablesResources, shell, '检出交付物长按复制文件名失效');
  candidate = deliverablesSource.replace('this.onLocate(item.path);', '');
  if (candidate !== deliverablesSource) detectDeliverable(candidate, deliverablesResources, shell, '检出交付物点按定位失效');
  candidate = deliverablesSource.replace("message: $r('app.string.mobile_deliverables_unlocatable')", "message: item.path");
  if (candidate !== deliverablesSource) detectDeliverable(candidate, deliverablesResources, shell, '检出不可定位时泄露路径');
  candidate = deliverablesResources.replace('"value": "展开全部 %d 个文件"', '"value": "展开全部"');
  if (candidate !== deliverablesResources) detectDeliverable(deliverablesSource, candidate, shell, '检出交付物展开计数占位缺失');
  candidate = shell.replace("      if (entry.deliverables.length > 0) {\n        this.ConversationDeliverables(entry)\n      } else {\n        this.InlineToolRow(entry.item)", "      if (false) {\n        this.ConversationDeliverables(entry)\n      } else {\n        this.InlineToolRow(entry.item)");
  if (candidate !== shell) detectDeliverable(deliverablesSource, deliverablesResources, candidate, '检出独立交付条目未优先渲染交付物卡');
  candidate = shell.replace('if (!this.deliverablePathAllowed(entryId, path)) {', 'if (false) {');
  if (candidate !== shell) detectDeliverable(deliverablesSource, deliverablesResources, candidate, '检出交付物定位绕过条目路径校验');
  candidate = shell.replace('this.deliverablePathAllowed(entryId, path));', 'true);');
  detectDeliverable(deliverablesSource, deliverablesResources, candidate, '检出交付物预览丢失二次校验');
  candidate = deliverablesSource.replace('this.onPreview(item.path);', '');
  detectDeliverable(candidate, deliverablesResources, shell, '检出交付物预览按钮失效');
  candidate = shell.replace('doc.path.trim().length === 0', 'false');
  if (candidate !== shell) detectDeliverable(deliverablesSource, deliverablesResources, candidate, '检出交付物空白路径未过滤');
  candidate = shell.replace('entry.deliverables[found] = next;', 'entry.deliverables.push(next);');
  if (candidate !== shell) detectDeliverable(deliverablesSource, deliverablesResources, candidate, '检出交付物同路径未覆盖去重');
}
if (process.argv.includes('--self-test')) {
  const regressions = [
    ['HdsNavigation(this.hdsStack)', 'HdsNavigation()'],
    ['.navDestination(this.ConversationDestination)', ''],
    ['this.hdsStack.pop(true)', 'this.hdsStack.pop(false)'],
    ['.barHeight(this.rootKeyboardOpen', '.barHeight(this.keyboardOpen'],
    ['.bindToScrollable([this.detailScroller])', ''],
    ['.contentStartOffset(68 + this.conversationTopExtension())', '.contentStartOffset(0)'],
    ['.contentStartOffset(68 + this.conversationTopExtension())', '.contentStartOffset(68)'],
    ['.height(`calc(100% + ${this.conversationTopExtension()}vp)`)', ".height('100%')"],
    ['.height(`calc(100% + ${this.conversationTopExtension()}vp)`)', '.height(`calc(100% + ${this.conversationFadeLength()}vp)`)'],
    ['.offset({ x: 0, y: -this.conversationTopExtension() })', '.offset({ x: 0, y: this.conversationTopExtension() })'],
    ['y: -this.conversationTopExtension()', 'y: -this.conversationTopExtension() * 2'],
    ["      .width('100%')\n      .height('100%')\n      .clip(true)", "      .width('100%')\n      .height('100%')\n      .clip(false)"],
    ["      }\n      .width('100%')\n      .height('100%')\n      .clip(true)", "      Column().width('100%').height(80).linearGradient({ angle: 180, colors: [[Color.Transparent, 0], [Color.White, 1]] }).hitTestBehavior(HitTestMode.None)\n      }\n      .width('100%')\n      .height('100%')\n      .clip(true)"],
    ['.contentStartOffset(68 + this.conversationTopExtension())', '.contentStartOffset(68 + this.conversationTopExtension())\n        .overlay(Column().height(80))'],
    ['.contentStartOffset(68 + this.conversationTopExtension())', '.contentStartOffset(68 + this.conversationTopExtension())\n        .hitTestBehavior(HitTestMode.None)'],
    ['.stackFromEnd(this.detailStackFromEnd)', '.clip(true)\n        .stackFromEnd(this.detailStackFromEnd)'],
    ['this.ConversationGoalBanner()', ''],
    ['Text(this.goalBarDetail())', 'Text("")'],
    ['return maskedDisplay(this.snap.goalBlockedReason)', 'return this.snap.goalBlockedReason'],
    ['this.homeGoalDraft = saved !== undefined ? saved.text : this.snap.goalText;', 'this.homeGoalDraft = saved !== undefined ? saved.text : "";'],
    ["wanted ? '/plan' : '/plan off'", "'/plan'"],
    ["this.openCaptureTools(true)", "this.openCaptureTools(false)"],
    ["this.onComposerChip('terminal')", "this.onComposerChip('files')"],
    ["$r('app.string.mobile_terminal_resume')", "$r('app.string.mobile_add_terminal')"],
    ["this.scanDraft === this.sessionInput", "true"],
    ['      keyboardAvoidMode: KeyboardAvoidMode.DEFAULT,\n      autoCancel:', '      keyboardAvoidMode: KeyboardAvoidMode.NONE,\n      autoCancel:'],
    ["this.sheet === 'planPreview' ? this.planPreviewSheetHeight(notice)", "this.sheet === 'planPreview' ? SheetSize.LARGE"],
    ["(this.sheet === 'executionTrace' || this.sheet === 'messageSearch' || this.sheet === 'turnOutline' || this.sheet === 'historyImage') ? SheetSize.LARGE", "this.sheet === 'messageSearch' ? SheetSize.LARGE"],
    ["(this.sheet === 'executionTrace' || this.sheet === 'messageSearch' || this.sheet === 'turnOutline' || this.sheet === 'historyImage') ? SheetSize.LARGE", "(this.sheet === 'messageSearch' || this.sheet === 'historyImage') ? SheetSize.LARGE"],
    ["(this.sheet === 'executionTrace' || this.sheet === 'messageSearch' || this.sheet === 'turnOutline' || this.sheet === 'historyImage') ? SheetSize.LARGE", "(this.sheet === 'messageSearch' || this.sheet === 'turnOutline') ? SheetSize.LARGE"],
    [": this.sheet === 'sentDocument' ? SheetSize.LARGE", ": this.sheet === 'sentDocument' ? 620"],
    ['source: this.historyImageUri,', "source: ''"],
    ["uri.indexOf('data:image/') === 0 ? uri : ''", 'uri'],
    ['this.historyImageTicket++;', ''],
    ['? SheetKeyboardAvoidMode.NONE', '? SheetKeyboardAvoidMode.RESIZE_ONLY'],
    ["? SheetKeyboardAvoidMode.NONE : this.sheet === 'messageSearch' || this.sheet === 'turnOutline' || this.sheet === 'sessionSchedule' || this.sheet === 'planPreview' ||\n              this.sheet === 'sentDocument' || this.sheet === 'files' || (this.sheet === 'terminal' && this.panelPage === 'terminalFind')\n              ? SheetKeyboardAvoidMode.RESIZE_ONLY", "? SheetKeyboardAvoidMode.NONE : this.sheet === 'messageSearch' ? SheetKeyboardAvoidMode.RESIZE_ONLY"],
    ["? SheetKeyboardAvoidMode.NONE : this.sheet === 'messageSearch' || this.sheet === 'turnOutline' || this.sheet === 'sessionSchedule' || this.sheet === 'planPreview' ||\n              this.sheet === 'sentDocument' || this.sheet === 'files' || (this.sheet === 'terminal' && this.panelPage === 'terminalFind')\n              ? SheetKeyboardAvoidMode.RESIZE_ONLY", "? SheetKeyboardAvoidMode.NONE : this.sheet === 'turnOutline' ? SheetKeyboardAvoidMode.RESIZE_ONLY"],
    ["? SheetKeyboardAvoidMode.NONE : this.sheet === 'messageSearch' || this.sheet === 'turnOutline' || this.sheet === 'sessionSchedule' || this.sheet === 'planPreview' ||\n              this.sheet === 'sentDocument' || this.sheet === 'files' || (this.sheet === 'terminal' && this.panelPage === 'terminalFind')\n              ? SheetKeyboardAvoidMode.RESIZE_ONLY", "? SheetKeyboardAvoidMode.NONE : this.sheet === 'messageSearch' || this.sheet === 'turnOutline' || this.sheet === 'sessionSchedule'\n              ? SheetKeyboardAvoidMode.TRANSLATE_AND_SCROLL"],
    ['.bindPopup(this.homeToolsVisible, this.addMenuOptions(true))', '.bindMenu(this.homeToolsVisible, this.addMenuOptions(true))'],
    ['.bindPopup(this.chatToolsVisible, this.addMenuOptions(false))', '.bindPopup(this.chatToolsVisible, this.addMenuOptions(true))'],
    ['      builder: home ? (): void => this.homeTools() : (): void => this.conversationTools(),', '      builder: home ? (): void => this.homeTools() : (): void => this.homeTools(),'],
    ['      focusable: false,', '      focusable: true,'],
    ['if (!event.isVisible) {\n          if (home)', 'if (event.isVisible) {\n          if (home)'],
    ['      targetSpace: 6,\n      systemMaterial: this.sheetSystemMaterial(),\n      onStateChange:', '      targetSpace: 6,\n      systemMaterial: undefined,\n      onStateChange:'],
    ['if (!this.materialSupported) {\n      options.popupColor = Light.CARD_STRONG;', 'if (!this.materialSupported) {\n      options.backgroundColor = Light.CARD_STRONG;'],
    ['          this.scheduleComposerFocusRestore(COMPOSER_FOCUS_RESTORE_DELAY_MS);\n        }\n      }\n    };', '          this.scheduleComposerFocusRestore(0);\n        }\n      }\n    };'],
    ['ready: (this.sessionHasText || this.snap.attachments.length > 0) && !this.dictationActive()', 'ready: this.sessionHasText && !this.dictationActive()'],
    ['&& !this.connectBusy && !this.sessionMissingAttachments && !this.planSwitchBusy,', '&& !this.connectBusy,'],
    ['ready: (this.sessionHasText || this.snap.attachments.length > 0) && !this.dictationActive() && !this.sending && !this.attachBusy && !this.connectBusy && !this.sessionMissingAttachments && !this.planSwitchBusy,', 'ready: (this.sessionHasText || this.snap.attachments.length > 0) && !this.dictationActive() && !this.connectBusy && !this.sessionMissingAttachments && !this.planSwitchBusy,'],
    ["const promptText: string = this.documentPrompt(text.length > 0 ? text : '请查看附件',", 'const promptText: string = this.documentPrompt(text,'],
    ['this.homeInput.text.trim().length > 0 || this.homeInput.files.length > 0', 'this.homeInput.text.trim().length > 0'],
    ['this.homeInput.files.length > 0\n      || this.homeInput.goal.trim().length > 0)', 'this.homeInput.files.length > 0)'],
    ['&& !this.homeAttachBusy && !this.connectBusy && this.composerHost === this.activeHostId', '&& this.composerHost === this.activeHostId'],
    ['&& !this.sending && this.snap.phase === HubPhase.LIVE', '&& this.snap.phase === HubPhase.LIVE'],
    ['&& !(this.dictation !== undefined && this.dictationActive())\n      && !this.homeAttachBusy', '&& !this.homeAttachBusy'],
    ['this.hub.createGoal(objective, rounds)', 'this.hub.createGoal(other)'],
    ['this.goalStripHeight() + COMPOSER_SHADOW_TOP_ROOM', 'COMPOSER_SHADOW_TOP_ROOM'],
    ['.tabBar(this.ConversationBarSurface())', '.tabBar(this.ConversationComposer())'],
    ['TextArea({ text: this.editorText(this.editorRevision)', 'TextArea({ text: this.sessionInput.text', 'this.editorText(this.editorRevision)'],
    ['  ConversationBarSurface() {', '  ConversationBarSurface() {\n    TextInput({})'],
    ['  ConversationView() {', '  ConversationView() {\n    Column().backdropBlur(12)'],
    ["'#292929' : '#F0F3F9'", "'#0000FF' : '#0000FF'"],
    ['Text(entry.body)', 'Text(entry.body).maxLines(3)'],
    ['          MobileRecallDetails({ stats: entry.sessionRecallStats })\n        }',
      '          MobileRecallDetails({ stats: entry.sessionRecallStats })\n        }\n        if (entry.at > 0) {\n          Text(messageTime(entry.at))\n            .fontSize(11)\n            .lineHeight(15)\n            .fontColor(Light.TEXT_TERTIARY)\n            .maxLines(1)\n            .textAlign(TextAlign.End)\n        }'],
    ['this.ConversationReasoning(entry)', ''],
    ['copyMobileText(this.getUIContext(), this.finalReply(entry))', ''],
    ['.onClick(() => { this.openConversationReasoning(entry); })', '.onClick(() => { this.openConversationReasoning(entry.reasoning); })', '检出历史思考点击退化为旧文本形参'],
    ["if (entry.role !== 'assistant' || !this.cachedEntries.includes(entry)) { return; }", 'if (false) { return; }', '检出历史思考入口未校验原条目会话'],
    ['this.openReasoningPreview(entry.reasoning, this.composerSession, this.liveHostKey());', 'this.openReasoningPreview(entry.reasoning, this.snap.selectedSessionId, this.liveHostKey());', '检出历史思考未按原会话打开'],
    ['Text(this.reasoningPreviewText)', 'Text(this.reasoningPreviewText).maxLines(4)', '检出思考浮窗正文被截断'],
    ['session !== this.composerSession || hostKey !== this.liveHostKey()', 'false', '检出思考浮窗未校验会话与宿主'],
    ["Button($r('app.string.mobile_reasoning_copy'))\n          .width('100%')\n          .height(48)\n          .fontSize(15)\n          .fontWeight(600)\n          .fontColor(Color.White)\n          .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.ACCENT)\n          .systemMaterial(actionButtonMaterial(accentTint(this.nativeDark)))", "Button($r('app.string.mobile_reasoning_copy'))\n          .width('100%')\n          .height(48)\n          .fontSize(15)\n          .fontWeight(600)\n          .fontColor(Color.White)\n          .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.ACCENT)", '检出思考浮窗丢失沉浸材质'],
    ['copyMobileText(this.getUIContext(), this.reasoningPreviewText);', 'copyMobileText(this.getUIContext(), this.reasoningPreviewText.substring(0, 40));', '检出思考浮窗复制被截断'],
    ['this.reasoningPreviewSession = session;', "this.reasoningPreviewSession = '';", '检出思考浮窗未绑定来源会话'],
    ["if (this.sheet === 'reasoningPreview' && !this.reasoningPreviewCurrent(this.reasoningPreviewTicket)) {", 'if (false) {', '检出思考浮窗未在校验失效时关闭'],
    ["this.reasoningPreviewTicket++;\n    this.reasoningPreviewText = '';", 'this.reasoningPreviewTicket++;', '检出思考浮窗关闭未清理文本'],
    ["if (this.sheet === 'reasoningPreview') { this.closeSheet(); }\n    if (this.planSwitchBusy)", 'if (this.planSwitchBusy)', '检出切宿主未关闭思考浮窗'],
    ['onOpenReasoning: this.liveReasoningOpen', 'onOpenReasoning: (_text: string, _session: string, _hostKey: string): void => {}', '检出尾部实时思考未接外层浮窗'],
    ['this.ConversationPartView(entry.parts[0])', ''],
    ['this.ConversationPartView(part)', ''],
    ['this.ExpandedWork(entry)', ''],
    ['this.ConversationPartView(row.part)', ''],
    ['this.chooseWorkDisplay(entry)', ''],
    ['this.AnswerText(part.text, part.item.streaming, part.item.id)', 'this.AnswerText(part.text.slice(0, 100), part.item.streaming, part.item.id)'],
    ['this.InlineToolRow(entry.item)', ''],
    ['this.InlineToolRow(part.item)', ''],
    ['if (!this.isSubmittedPlan(part.item)) {', 'if (true) {'],
    ['this.PlanReviewStep(part.item)', ''],
    ['this.turnPlans(entry)', '[]'],
    ['this.openPlanPreview(plan);', ''],
    ['this.AddToolItem(WebUiGlyph.GOAL,', "this.AddToolItem($r('sys.symbol.scope'),"],
    ['this.AddToolItem(WebUiGlyph.PLAN,', "this.AddToolItem($r('sys.symbol.list_bullet'),"],
    ['this.AddToolItem(WebUiGlyph.TERMINAL,', "this.AddToolItem($r('sys.symbol.scope'),"],
    ['this.openToolDetail(item);', 'this.toggleTool(item.id);'],
    ['this.ToolDetailBody(item)', ''],
    ['if (this.toolDetailOpen(item)) {\n      if (item.kind === TrajectoryKind.GOAL) {', 'if (false) {\n      if (item.kind === TrajectoryKind.GOAL) {'],
    ['    this.toolDetailRaw = false;\n    this.toolDetailBodyHeight = 0;\n    this.toolDetailOwner = this.composerKey;', '    this.toolDetailRaw = true;\n    this.toolDetailBodyHeight = 0;\n    this.toolDetailOwner = this.composerKey;'],
    ['WebUiIcon({ glyph: WebUiGlyph.GOAL, iconSize: 15, color: this.activityColor(item), strokeWidth: 1.15 })', 'WebUiIcon({ glyph: WebUiGlyph.PLAN, iconSize: 15, color: this.activityColor(item), strokeWidth: 1.15 })'],
    ['WebUiIcon({ glyph: WebUiGlyph.LAYERS, iconSize: 15, color: this.activityColor(item) })', 'WebUiIcon({ glyph: WebUiGlyph.PLAN, iconSize: 15, color: this.activityColor(item) })'],
    ['      if (this.itemHasPreviewImage(item)) {\n        this.ToolImageGallery(item)\n      }', ''],
    ['if (this.isSubmittedPlan(item)) {', 'if (false) {'],
    ['item.toolState === ToolState.FAILED || item.toolState === ToolState.REJECTED', 'false'],
    ['Text(this.activityLabel(item, true))', 'Text(this.activityLabel(item, true)).maxLines(200)'],
    ['    if (this.expandedTools.length > 0) {\n      this.expandedTools = [];', '    if (this.expandedTools.length > 0) {'],
    ['thermoCtrl: true', 'thermoCtrl: false'],
    ["this.pickHomeStaged('file')", "this.pickHomeStaged('photo')"],
    ["this.onComposerChip('camera')", ''],
    ['app.string.chat_read_stop', 'app.string.chat_read'],
    ['HdsNavDestinationTitleMode.MINI', 'HdsNavDestinationTitleMode.FULL'],
    ['maskedDisplay(this.activeChildTitle)', 'this.activeChildTitle'],
    ["this.openTurnPanel('agentRoster')", 'this.returnToParent()'],
    ['subTitle: this.composerHint()', "subTitle: ''"],
    ['menu: { value: items', 'menu: { value: []'],
    ['NavigationSystemTransitionType.DEFAULT', 'NavigationSystemTransitionType.NONE'],
    ['  ConversationView() {', '  ConversationView() {\n    Row().translate({ x: 200 })'],
    ['  private onChromeLayoutChanged(): void {', '  private onChromeLayoutChanged(): void {\n    setTimeout(() => {}, 16);'],
    ['initialIndex: this.conversationRowSource.totalCount()', 'initialIndex: 0'],
    ['this.detailScrollFrame !== undefined', 'false'],
    ['    this.detailScrollFrame = frame;\n    this.getUIContext().postFrameCallback(frame);', '    this.detailScrollFrame = frame;\n    this.getUIContext().postDelayedFrameCallback(frame);'],
    ['this.HomeDictationButton()', ''],
    ["$r('sys.symbol.mic')", "$r('sys.symbol.mic_fill')"],
    ['this.toggleHomeDictation();', 'this.toggleDictation();'],
    ['if ((!text && !hasAttachments) || !sid || this.sending || this.attachBusy || this.connectBusy ||', 'if (!text || !sid || this.sending || this.attachBusy || this.connectBusy ||'],
    ["this.onComposerChip('image')", "this.onComposerChip('attach')"],
    ['() => { this.openHomeGoalEditor(); }', '() => { this.showGoalText(); }'],
    ['!this.sending, () => { this.toggleHomePlanNext(); })', "true, () => { this.notice = ''; })"],
    ["kind === 'goal'", "kind === 'goal-removed'"],
    ['        if (this.snap.attachments.length > 0) {\n          this.ConversationAttachmentStrip()', '        if (this.expandedComposer() && this.snap.attachments.length > 0) {\n          this.ConversationAttachmentStrip()'],
    ['          .height(this.conversationEditorHeight())\n          .hitTestBehavior(HitTestMode.None)\n          .visibility(this.expandedComposer() ? Visibility.Visible : Visibility.None)', '          .height(this.conversationEditorHeight())\n          .hitTestBehavior(HitTestMode.Default)\n          .visibility(this.expandedComposer() ? Visibility.Visible : Visibility.None)'],
    ['          .height(this.conversationEditorHeight())\n          .hitTestBehavior(HitTestMode.None)\n          .visibility(this.expandedComposer() ? Visibility.Visible : Visibility.None)', '          .height(44)\n          .hitTestBehavior(HitTestMode.None)\n          .visibility(this.expandedComposer() ? Visibility.Visible : Visibility.None)'],
    ['          .visibility(this.expandedComposer() ? Visibility.Visible : Visibility.None)\n        Row({ space: 5 }) {', '          .visibility(Visibility.Visible)\n        Row({ space: 5 }) {'],
    ['          .visibility(this.expandedComposer() ? Visibility.Visible : Visibility.None)\n          .hitTestBehavior(this.expandedComposer() ? HitTestMode.Default : HitTestMode.None)\n          .enabled(this.expandedComposer())', '          .visibility(this.expandedComposer() ? Visibility.Visible : Visibility.None)\n          .hitTestBehavior(HitTestMode.Default)\n          .enabled(this.expandedComposer())'],
    ['          .visibility(this.expandedComposer() ? Visibility.Visible : Visibility.None)\n          .hitTestBehavior(this.expandedComposer() ? HitTestMode.Default : HitTestMode.None)\n          .enabled(this.expandedComposer())', '          .visibility(Visibility.Visible)\n          .hitTestBehavior(this.expandedComposer() ? HitTestMode.Default : HitTestMode.None)\n          .enabled(this.expandedComposer())'],
    ['          .enabled(this.expandedComposer())', '          .enabled(true)'],
    ['          .hitTestBehavior(this.expandedComposer() ? HitTestMode.Default : HitTestMode.None)\n          .onTouch((event: TouchEvent): void => { this.onComposerControlTouch(false, event); })\n          .onClick(() => { this.onComposerChip(\'model\'); })', '          .hitTestBehavior(HitTestMode.Default)\n          .onTouch((event: TouchEvent): void => { this.onComposerControlTouch(false, event); })\n          .onClick(() => { this.onComposerChip(\'model\'); })'],
    ['composerExpanded: this.expandedComposer(),', 'composerExpanded: true,'],
    ['.enabled(this.composerExpanded && this.ready)', '.enabled(this.ready)'],
    ['.visibility(this.composerExpanded ? Visibility.Visible : Visibility.None)', '.visibility(Visibility.Visible)'],
    ['.hitTestBehavior(this.composerExpanded ? HitTestMode.Default : HitTestMode.None)', '.hitTestBehavior(HitTestMode.Default)'],
    ["TextArea({ text: this.editorText(this.editorRevision), placeholder: '给 DSH 发消息…',",
      "TextInput({ text: this.editorText(this.editorRevision), placeholder: '给 DSH 发消息…',"],
    ['        .onChange(this.composerEditSink(this.sessionInput, this.editorRevision))',
      '        .onChange(this.composerEditSink(this.sessionInput, this.editorRevision))\n        .onSubmit(() => { this.sendDraft().catch((_err: Object) => {}); })'],
    ['        .onChange(this.composerEditSink(this.sessionInput, this.editorRevision))',
      '        .onChange((text: string): void => { this.editSessionInput(text); })'],
    ['  private editSessionFromEditor(draft: MobileTextDraft, revision: number, displayText: string): void {\n    if (draft !== this.sessionInput || revision !== this.editorRevision) {',
      '  private editSessionFromEditor(draft: MobileTextDraft, revision: number, displayText: string): void {\n    if (false) {'],
    ['    if (draft.version !== previousVersion) {\n      let caretRaw: number = nextEditor.toWire(nextCaretDisplay);',
      '    if (true) {\n      let caretRaw: number = nextEditor.toWire(nextCaretDisplay);'],
    ['        .position({ x: this.expandedComposer() ? 26 : 64,',
      '        .position({ x: this.expandedComposer() ? 26 : (this.showRealtimeStart() ? 107 : 64),'],
    ['        .position({ x: this.expandedComposer() ? 26 : 64,',
      '        .height(44)\n        .position({ x: this.expandedComposer() ? 26 : 64,'],
    ['submit: (): void => { this.sendDraft().catch((_err: Object) => {}); }', 'submit: (): void => {}'],
    ['return extra < 0 ? 0 : extra > maxExtra ? maxExtra : extra;', 'return 0;'],
    ['          if (this.toolDetailRaw) {\n            this.ToolDetailRawContent(item)', '          if (true) {\n            this.ToolDetailRawContent(item)', '检出技术详情层未受子页态门控'],
    ['.opacity(this.toolDetailRaw ? 0 : 1)', '.opacity(1)', '检出详情原页未隐藏'],
    ['.hitTestBehavior(this.toolDetailRaw ? HitTestMode.BLOCK_DESCENDANTS : HitTestMode.Default)', '.hitTestBehavior(HitTestMode.Default)', '检出详情原页未阻止触摸'],
    ['.opacity(this.toolDetailRaw ? 1 : 0)', '.opacity(1)', '检出技术详情层隐藏时未隐藏'],
    ['.hitTestBehavior(this.toolDetailRaw ? HitTestMode.Default : HitTestMode.BLOCK_DESCENDANTS)', '.hitTestBehavior(HitTestMode.Default)', '检出技术详情层隐藏时未阻止触摸'],
    ['.animation({ duration: 380, curve: curves.springMotion(0.34, 0.86) })', '.animation({ duration: 380, curve: Curve.Linear })', '检出技术详情层缺少弹簧滑动'],
    ['if (this.toolDetailOpen(item) && this.toolDetailRaw) {', 'if (this.toolDetailOpen(item)) {', '检出原始数据子页未校验子页态'],
    ['if (this.toolDetailOpen(item) && this.toolDetailRaw) {', 'if (this.toolDetailRaw) {', '检出原始数据子页未校验当前条目'],
    ['if (this.toolDetailOpen(item)) { this.openToolDetailRaw(); }', 'if (this.toolDetailOpen(item)) { this.closeToolDetailRaw(); }', '检出原始数据按钮错误接线'],
    ['if (this.toolDetailOpen(item)) { this.openToolDetailRaw(); }', 'if (this.toolDetailOpen(item)) { this.toggleToolDetailRaw(); }', '检出原始数据按钮退回旧开关'],
    ['if (!this.toolDetailCurrent(this.toolDetailTicket) || this.toolDetailRaw) { return; }', 'if (this.toolDetailRaw) { return; }', '检出打开原始子页缺少当前性守卫'],
    ['if (!this.toolDetailCurrent(this.toolDetailTicket) || !this.toolDetailRaw) { return; }', 'if (!this.toolDetailRaw) { return; }', '检出关闭原始子页缺少当前性守卫'],
    ['if (!this.toolDetailCurrent(this.toolDetailTicket) || !this.toolDetailRaw) { return; }', 'if (!this.toolDetailCurrent(this.toolDetailTicket)) { return; }', '检出关闭原始子页缺少子页态守卫'],
    ['  private openToolDetailRaw(): void {\n    if (!this.toolDetailCurrent(this.toolDetailTicket) || this.toolDetailRaw) { return; }\n    this.toolDetailSummaryHeight = this.toolDetailBodyHeight;\n    this.toolDetailRaw = true;', '  private openToolDetailRaw(): void {\n    if (!this.toolDetailCurrent(this.toolDetailTicket) || this.toolDetailRaw) { return; }\n    this.toolDetailSummaryHeight = this.toolDetailBodyHeight;\n    this.toolDetailRaw = false;', '检出打开原始子页未置位'],
    ['  private closeToolDetailRaw(): void {\n    if (!this.toolDetailCurrent(this.toolDetailTicket) || !this.toolDetailRaw) { return; }\n    this.toolDetailRaw = false;\n    this.toolDetailBodyHeight = this.toolDetailSummaryHeight;', '  private closeToolDetailRaw(): void {\n    if (!this.toolDetailCurrent(this.toolDetailTicket) || !this.toolDetailRaw) { return; }\n    this.toolDetailRaw = false;\n    this.toolDetailBodyHeight = 0;', '检出关闭原始子页未恢复详情高度'],
    ['    this.toolDetailSummaryHeight = this.toolDetailBodyHeight;\n    this.toolDetailRaw = true;', '    this.toolDetailRaw = true;', '检出打开原始子页未保存详情高度'],
    ["    if (this.sheet === 'toolDetail' && this.toolDetailRaw) { this.closeToolDetailRaw(); return; }\n", '', '检出顶栏返回未退出原始子页'],
    ["  private sheetCanGoBack(): boolean {\n    if (this.panelPage.length > 0) { return true; }\n    if (this.sheet === 'toolDetail' && this.toolDetailRaw) { return true; }", "  private sheetCanGoBack(): boolean {\n    if (this.panelPage.length > 0) { return true; }", '检出顶栏返回钮未识别原始子页'],
    ["  private sheetDismissHandled(): boolean {\n    if (this.panelPage.length > 0) { return true; }\n    if (this.sheet === 'files' && this.documentTrail?.length) { return true; }\n    if (this.sheet === 'toolDetail' && this.toolDetailRaw) { return true; }", "  private sheetDismissHandled(): boolean {\n    if (this.panelPage.length > 0) { return true; }\n    if (this.sheet === 'files' && this.documentTrail?.length) { return true; }", '检出系统关闭未接管原始子页'],
    ["    if (this.sheet === 'toolDetail' && this.toolDetailRaw) {\n      this.closeToolDetailRaw();\n      return;\n    }\n", '', '检出系统返回键未退出原始子页'],
    ["action.reason === DismissReason.PRESS_BACK && this.sheet === 'toolDetail' && this.toolDetailRaw", 'action.reason === DismissReason.PRESS_BACK && false', '检出系统返回手势未退出原始子页'],
    ['this.RootTabsStack(dark)', 'this.ToolDetailRawContent(item)\n              this.RootTabsStack(dark)', '检出主页直接展开原始信息']
  ];
  for (const [before, after, name] of regressions) {
    const mutant = shell.replace(before, after);
    must(mutant !== shell && conversationChecks(mutant).some(([ok, label]) => !ok && passed.includes(label)),
      '检出会话回归 ' + (name ?? before));
  }
}
must(has(shell, "from '@kit.UIDesignKit'"), '原生壳使用 HDS / ArkUI API 26 能力');
must(has(shell, '@Watch(\'onAppForeground\')') && has(shell, 'resumeAfterForeground()'), '回前台补拉当前会话历史与运行态（补齐后台期间完成的消息）');
must(has(shell, 'bottomInset') && has(shell, 'align(Alignment.TopStart)'), '首期布局处理底部安全区与顶对齐');
must(has(shell, 'selectSessionModel') && has(shell, 'ModelSheetContent') && has(shell, 'modelPickEfforts'), '原生会话支持模型与推理强度选择');
must(has(shell, 'openPermissionSheet') && has(shell, 'PermissionSheetContent') && has(shell, 'refreshPermissionCatalog') && has(shell, 'setDefaultPermission'), '原生会话支持权限预设选择');
must(has(shell, 'executeCommand') && has(shell, 'CommandSheetContent') && has(shell, 'findCommandForText'), '原生输入区支持斜杠命令面板与直接执行');
must(has(shell, 'openWorkspace') && has(shell, 'toggleDirectory') && has(shell, 'openFile') && has(shell, 'FilesSheetContent'), '原生会话支持工作区文件树与文本预览');
must(has(shell, 'pickAttachments') && has(shell, 'collectAttachments') && has(shell, 'attachLocalFile') && has(shell, 'removeAttachment'), '原生输入区支持附件选择/上传/移除');
must(has(shell, 'steerQueuedItem') && has(shell, 'removeQueuedItem') && has(shell, 'editQueuedItem') &&
  has(shell, 'MobileQueuePanel') && has(shell, 'items: this.snap.queued') && !has(shell, 'queued.slice(0, 2)'),
  '原生会话提供完整队列，可编辑、插话或移除');
must(has(shell, 'refreshGoal') && has(shell, 'goalText'), '原生会话读取并展示当前目标');
must(has(shell, 'togglePlan') && has(shell, 'planActive'), '原生会话支持计划模式切换');
must(has(shell, 'onComposerChip') && has(shell, 'FeatureSheetLayer'), '原生输入区工具条与功能 Sheet 已接入');
must(has(shell, 'SettingsSheetContent') && has(shell, 'SettingsModelsContent') && has(shell, 'SettingsCredentialsContent'), '原生设置中心含模型与凭据分区');
must(has(shell, 'SettingsPluginsContent') && has(shell, 'SettingsSkillsContent') && has(shell, 'SettingsPresetsContent'), '原生设置中心含插件、技能与预设分区');
must(has(shell, 'setDefaultModel') && has(shell, 'setCredential') && has(shell, 'unsetCredential') && has(shell, 'deleteAgentPreset'), '设置中心提供默认模型、凭据读写与预设删除');
must(has(shell, 'NewSessionSheetContent') && has(shell, 'confirmNewSession') && has(shell, 'ensureWorkspace'), '新建会话支持工作区与模型选择');
must(has(shell, 'sessionQuery') && has(shell, 'showArchived') && has(shell, 'archivedGroups') && has(shell, 'archiveSession'), '会话列表支持搜索与归档视图');
const appstateHub = read('appstate/src/main/ets/store/SessionHub.ets');
must(has(appstateHub, 'clearWorkspaceSelection()'), 'SessionHub 支持清除工作区选择以使用 Host 默认工作区');
must(has(appstateHub, 'resumeAfterForeground(): Promise<void>') && has(appstateHub, 'this.running = selectedRunning'), 'SessionHub 回前台刷新列表/轨迹并恢复运行态');
const materialKit = read('platform/src/main/ets/ui/ImmersiveMaterialKit.ets');
must(has(materialKit, 'export function tintedMaterial') && has(materialKit, 'uiMaterial.isImmersiveMaterialSupported'), '平台层提供 API 26 沉浸光感材质工厂与兼容保护');
must(has(shell, "from '@kit.UIDesignKit'") && has(shell, 'HdsNavigation') && has(shell, 'HdsTabs') && has(shell, 'hdsMaterial'), '移动原生壳采用官方 Demo 的 HDS 沉浸光感轨道');
must(has(shell, 'barOverlap(true)') && has(shell, 'vertical(false)') && has(shell, 'barPosition(BarPosition.End)'), '底部悬浮页签满足 HDS 材质生效三条件');
const phoneWebForShim = read('phone/src/main/ets/pages/WebApp.ets');
const tabletWebForShim = read('tablet/src/main/ets/pages/WebApp.ets');
must(phoneWebForShim.includes('dshm-extra-actions') && tabletWebForShim.includes('dshm-extra-actions') && phoneWebForShim.includes('shellKeyboardOpen'), 'DSH 原生 UI 的新增动作按钮统一收进输入卡片第二行（不挤占模型选择/第一行）');
must(has(shell, 'pickFolder') && has(shell, 'refreshWorkspaceRegistry') && has(shell, 'WorkspaceSheetContent'), '原生工作空间支持选择/创建并刷新注册表');
must(has(shell, 'permissionTarget') && has(shell, 'choosePermission') && has(shell, 'applyPermission') && has(shell, 'permissionNeedsConfirm') && has(shell, 'permissionConfirmOpen'), '权限弹层支持新会话默认权限选择与风险确认');
must(has(shell, 'this.mainRunningSessions()') && has(shell, 'buildSubagentRoster(mainRunning, this.snap.sessions,')
  && has(shell, 'this.subagentRoster()') && has(shell, 'this.subagentTrajectoryItems()')
  && has(shell, 'isSubagentSession(item)') && has(helpers, 'export function isSubagentSession(')
  && ['taskRunSource', 'taskSubSource', 'taskTrajSource'].every(source => has(shell, 'LazyForEach(this.' + source + ',')),
  '任务页展示运行中会话、子智能体名册与轨迹');
must(has(shell, 'SettingsGeneralContent') && has(shell, 'SettingsPermissionsContent') && has(shell, 'SettingsUsageContent') && has(shell, 'SettingsDiagnosticsContent'), '设置中心接入通用设置、权限、用量与诊断');
const header = shell.slice(shell.indexOf('  SessionsHeaderRow() {'), shell.indexOf('  SessionsHeaderTabBar() {'));
must(has(shell, '.tabBar(this.SessionsHeaderTabBar())') && has(shell, 'this.SessionsHeaderRow()')
  && has(header, 'TextInput({ text: this.sessionQuery') && has(header, 'SessionAddButton({')
  && has(header, ".accessibilityText(this.sessionSearchOpen ? '关闭搜索' : '搜索会话')"), '会话页独立承载搜索和新建控件');
const invalidMaterialUses = shell.split('\n').filter((line) => line.includes('.systemMaterial(this.')
  && !line.includes('modelDefaultDone') && !line.includes('permissionDone'));
must(invalidMaterialUses.length === 0, '内容区普通组件不再误挂无效 systemMaterial（仅 Sheet 主按钮条件材质例外）');
must(has(shell, '.bindSheet($$this.hostPickerOpen') && has(shell, '.bindSheet(this.featureSheetVisible'), '主机选择与功能面板改为系统原生 bindSheet');
must(has(shell, 'systemMaterial: this.sheetSystemMaterial()') && has(materialKit, 'export function adaptiveMaterial')
  && has(shell, 'this.sheetMaterialDark !== this.nativeDark') && has(shell, 'adaptiveMaterial(false, Light.GLASS_SHADE)')
  && has(theme, 'static get GLASS_SHADE(): string { return nativeDarkValue ?'), '原生抽屉浮层使用随明暗主题变化的系统自适应沉浸材质');
must(has(shell, "SectionTitle('外观与个性化'") && has(shell, 'this.ThemeSheetContent()') && has(shell, 'this.StyleSheetContent()')
  && has(shell, 'this.openAboutFromSettings()') && has(shell, '.bindSheet($$this.aboutOpen, this.ProjectAboutSheet()')
  && has(shell, 'AboutPanel({'), '设置中心含外观与个性化分类与独立关于页');
const modelStack = shell.match(/  ModelsSettingsStack\(\) \{[\s\S]*?\n  \}/)?.[0] ?? '';
must(has(shell, "MeFeatureRow('appearance'") && has(shell, "MeFeatureRow('presets'") && has(shell, "MeFeatureRow('model'")
  && /this\.ModelsHomeRow\([^\n]*'credentials',/.test(shell) && has(shell, 'this.openModelsPage(action)')
  && has(modelStack, 'this.SettingsCredentialsContent()') && has(modelStack, ".hitTestBehavior(this.modelsSubActive('credentials')")
  && has(shell, "MeFeatureRow('about'") && !has(shell, 'SettingsHubContent'), '设置项整合在我的页，凭据从模型设置进入，无抽屉里的设置中心首页');
must(has(shell, "from './MobileTheme'") && has(shell, 'setNativeDark(this.nativeDark)')
  && ['BG', 'GRAD_1'].every(name => has(theme, 'static get ' + name + "(): string { return nativeDarkValue ? '#000000'"))
  && has(theme, "static get SURFACE(): string { return nativeDarkValue ? '#14151A'"), '原生暗黑主题使用纯黑 OLED 背景与中性深灰表面');
must(has(shell, 'this.materialSupported') && has(shell, '.systemMaterial(tintedMaterial(') && has(shell, 'TopGlassOverlay') && has(shell, 'immersiveMaterialSupported'), '全局沉浸光感：顶栏/输入区/会话面板接入 API 26 systemMaterial 并有兼容兜底');
must(has(shell, 'linearGradient') && has(shell, 'radialGradient'), '背景氛围层为悬浮页签与顶部玻璃提供可透视色层');
must(has(shell, 'detectHosts') && has(shell, 'hostsChecking') && has(shell, '检测在线并连接'), '远端主机支持在线检测并自动连接');
must(has(shell, 'visiblePlugins') && has(shell, 'experimentalPluginModules') && has(shell, '用户自行安装'), '插件列表只显示官方实验性插件与用户自行安装插件');
const homeComposer = shell.slice(shell.indexOf('  HomeComposerBlock() {'), shell.indexOf('  HomeComposerTabBar() {'));
const addButton = controls.slice(controls.indexOf('export struct SessionAddButton'), controls.indexOf('export struct HomeSendButton'));
must([homeComposer, addButton].every(source => has(source, "SymbolGlyph($r('sys.symbol.plus'))"))
  && has(shell, "from './MobileControls'") && has(addButton, ".accessibilityText('新建会话')")
  && has(shell, "this.MeWebIcon(WebUiGlyph.LINK)") && has(shell, "MeFeatureRow('pair', '新增主机'"),
  '首页附件和会话页新建按钮使用纯加号，主机配对用 WebUI 链接图标');

must(has(shell, "from './WebUiIcon'") && has(shell, 'WebUiGlyph.MODEL') && has(shell, 'WebUiGlyph.PLUGIN') && has(shell, 'WebUiGlyph.SETTINGS') && has(shell, 'permissionWebGlyph(') && has(shell, 'app.media.webui_plugin_row') && has(webIcon, 'plugin-pinwheel-outline') && has(webIcon, 'data-outline') && has(webIcon, 'settings-outline') && has(webIcon, 'PermissionIcon.tsx') && existsSync(join(ROOT, 'phone/src/main/resources/base/media/webui_plugin_row.svg')), '模型/会话模式/插件/设置使用 WebUI 原始自定义图标路径（非系统符号）');
must(!has(shell, 'sys.symbol.AI_model') && !has(shell, 'sys.symbol.checkmark_shield') && !has(shell, 'sys.symbol.puzzle') && !has(shell, 'sys.symbol.gearshape'), '已移除对应的系统图标近似替代');
must(has(shell, "from './MobileHelpers'") && has(shell, 'experimentalPluginModules()')
  && has(helpers, "'@deepseek-ai/dsh-experimental-session-inspector'") && has(helpers, "'@deepseek-ai/dsh-terminal-panel'")
  && !has(helpers + shell, 'dsh-experimental-terminal-bundle'), '官方实验性插件按实际模块名匹配（非 bundle 别名）');
must(has(shell, 'const enabled: boolean | undefined = getBoolean(body, \'enabled\')') && has(shell, 'const phase: string | undefined = getString(body, \'state\')'), '悬浮球设置回包按字段局部更新，不覆盖运行态');
must(has(shell, 'PairingSheetContent') && has(shell, 'scanBarcode') && has(shell, 'QRCode(this.hostPairUri)') && has(shell, 'connectRemote'), '新增主机支持扫码配对与本机配对码');
must(has(shell, 'DeviceControlSheetContent') && has(shell, 'deviceAuthorize') && has(shell, 'deviceControlState'), '设备控制接入无线调试授权');
must(has(shell, 'discoverDevicePort') && has(client, 'deviceDiscover()') && has(client, '/dshm-device-control/discover'), '设备控制支持自动发现无线调试端口');
const deviceHost = read('hostcore/app/dshm-device-control.cjs');
must(has(deviceHost, 'normalized(node.label)') && has(deviceHost, 'haystack.toLowerCase().includes(wantedLower)'), '设备点击同时匹配 text/label（修复“知道了”按钮找不到）');
must(has(shell, 'HarmonySheetContent') && has(shell, 'floatingSave') && has(shell, 'openNativeCloudSync'), '鸿蒙特性接入云同步与悬浮球');
must(has(shell, "getString(body, 'sessionTitle')") && has(shell, "getString(body, 'content')") && has(shell, 'floatingContent') && has(shell, 'floatingPollTimer'), '手机原生面板按 Host 两行口径同步会话标题/任务状态并轮询刷新');
must(has(shell, "Text('后台继续任务')") && has(shell, 'BackgroundTransfer.confirm(isOn)') && has(shell, 'backgroundTransferEnabled'), '鸿蒙特性提供后台继续任务开关并写入后台保活偏好');
must(has(shell, 'AddModelSheetContent') && has(shell, 'submitAddModel') && has(shell, 'writeSettingPath') && has(shell, 'setCredential'), '模型设置支持新增自定义模型提供方与模型');
must(has(shell, 'setNativeTheme') && has(shell, 'KEY_NATIVE_DARK') && has(shell, '跟随系统') && has(shell, '浅色') && has(shell, '深色'), '主题支持明暗两套与跟随系统');
// DevEco 会将配置写成单引号和裸键。只归一化工程所用 JSON5 子集，保留字符串中的注释符号。
function parseProjectConfig(text) {
  const normalized = text.replace(/^\uFEFF/, '').replace(
    /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|[\w$]+(?=\s*:)/g, token => {
      if (token.startsWith('/')) return ' ';
      if (token.startsWith('"')) return token;
      if (token.startsWith("'")) {
        return '"' + token.slice(1, -1).replace(/\\.|"/g, part =>
          part === "\\'" ? "'" : (part === '"' ? '\\"' : part)) + '"';
      }
      return JSON.stringify(token);
    }).replace(/"(?:\\.|[^"\\])*"|,(?=\s*[}\]])/g, token => token === ',' ? '' : token);
  try {
    return JSON.parse(normalized);
  } catch {
    // 不在异常中回显本机配置片段。
    throw new Error('工程 JSON5 解析失败，请检查模块和产品配置');
  }
}
const phoneModule = parseProjectConfig(read('phone/src/main/module.json5')).module;
must(phoneModule.metadata?.some(item => item.name === 'ohos.arkui.UIMaterial.state' && item.value === 'enable'),
  '手机模块开启应用级沉浸光感开关');
const buildProfile = parseProjectConfig(read('build-profile.json5'));
/* 本仓正式 build-profile 使用单一 default product（三端共用该 targetSdkVersion）；
   若本机/后继配置拆出 phone product 则优先核对该项。 */
const phoneProduct = buildProfile.app.products.find(product => product.name === 'phone')
  ?? buildProfile.app.products.find(product => product.name === 'default');
must(phoneProduct?.targetSdkVersion === '26.0.0', 'phone 产品 targetSdkVersion 为 26.0.0（ArkUI 沉浸光感硬前提）');

const web = read('phone/src/main/ets/pages/WebApp.ets');
must(has(web, "import { MobileShell } from '../mobile/MobileShell'"), 'WebApp 挂载移动原生壳');
must(has(web, '@StorageProp(KEY_UI_STYLE)') && has(web, 'applyUiStyle'), 'WebApp 订阅并热切换界面风格');
must(has(web, 'openUiStyleSwitch') && has(web, "'platformActiveHost'") && has(web, "'platformSetActiveHost'"), 'Web 桥暴露风格入口与当前主机同步');
must(has(web, "methodList: ['startPick'") && has(web, "'openUiStyleSwitch', 'platformActiveHost', 'platformActiveHostName', 'platformSetActiveHost'"), '新桥方法已登记 methodList');
must(has(web, "'setHorizontalGesture': (blocked: string)") && has(web, "'setHorizontalGesture'"), 'Web 桥暴露横向内容手势阻塞标记');
must(has(web, 'isHorizontalScrollTarget') && has(web, 'horizontalDragging') && has(web, 'overflowX'), 'Web 垫片识别表格/代码块/横向滚动容器并阻止误触侧栏');
must(has(web, 'if (dx > 0 && adx >= 72') && has(web, 'this.runSwipeShim(-1)') && has(web, "return 'noop';"), '手机侧栏手势只保留左滑（右滑不再打开右侧栏）');
must(has(web, "if (this.uiStyle === 'harmony')") && has(web, 'return;'), '原生激活时忽略隐藏 WebView 的主机回写');
must(has(web, 'syncWebActiveHost') && has(web, "sessionStorage.setItem('dshm.activeHostId'"), '切回 Web 时同步当前主机到 sessionStorage 并重载');
must(has(web, 'UiStyleSheet') && has(web, '界面风格'), '账号菜单原生 Sheet 提供风格卡片');
must(has(web, 'visibility(this.uiStyle === \'harmony\' ? Visibility.Visible : Visibility.None)'), '原生壳隐藏时保留状态（热切换不销毁）');
must(has(web, "if (this.uiStyle !== 'harmony' &&\n        (this.phase !== WebPhase.BOOTING || this.startupWebPrepared))"), '鸿蒙原生界面不挂载主 ArkWeb（不孵化 render 进程）');
must(has(web, 'releaseWebViewForNative()') && has(web, 'prepareWebViewForDsh()'), '原生模式卸载 Web 状态，切回 DSH 时重建并重新加载');
must(has(web, 'this.startupWebPrepared = false;') && has(web, 'this.startupControllerAttached = false;'), '重建 Web 时清理预挂状态避免停在 about:blank');
const httpClient = read('connection/src/main/ets/protocol/HttpClient.ets');
must(has(httpClient, 'body=[redacted]') && has(httpClient, 'const safeUrl'), 'HTTP 请求日志对配对/令牌/凭据体脱敏');

const menu = read('dshcompat/src/main/ets/WebAccountMenu.ets');
must(has(menu, 'function addUiStyle') && has(menu, "typeof b.openUiStyleSwitch !== 'function'"), '账号菜单按桥方法能力追加界面风格项');
must(has(menu, "label.textContent = '界面风格'") && has(menu, 'b.openUiStyleSwitch()'), '界面风格菜单项调用原生入口');
must(has(menu, "button[data-collapsed][aria-haspopup=\"menu\"]") && !has(menu, "button[data-signed-out][data-collapsed]"), '账号菜单触发匹配同时覆盖已登录/未登录态');
must(has(menu, 'items.length < 2 || items.length > 8') && has(menu, 'looksAccount'), '账号菜单项数量不写死并校验账号语义');
const remotePlugin = read('hostcore/plugins/dshm-remote-pc-entry/lib/client.js');
must(has(remotePlugin, "UI_STYLE_PANEL_ID = 'dshm-ui-style'") && has(remotePlugin, 'function UiStylePanel'), 'DSH 侧栏插件提供界面风格面板');
must(has(remotePlugin, "label: () => '界面风格'") && has(remotePlugin, 'openUiStyleSwitch'), 'DSH 侧栏界面可直达原生风格切换');
must(has(remotePlugin, 'if (!uiStyleBridgeAvailable()) return;'), '界面风格侧栏项仅手机桥可用时注册');

const proxy = read('hostcore/app/dshm-host-proxy.cjs');
must(has(proxy, "split(',')") && has(proxy, '.some((item) => item === allowed)'), '远端代理接受 ArkTS 追加的逗号 Origin 列表');
must(has(proxy, "origins.length === 0 || !origins.some"), '远端代理仍拒绝无同源项的 Origin');

const addr = read('connection/src/main/ets/protocol/HostAddress.ets');
must(has(addr, 'origin: string;') && has(addr, 'pathPrefix: string;'), 'HostAddress 支持 origin/pathPrefix');
must(has(addr, 'const baseUrl: string = `${origin}${pathPrefix}`;') && has(addr, '`${wsScheme}://${authority}${pathPrefix}`'), 'HTTP/WS 基址都携带路径前缀');
const auth = read('connection/src/main/ets/protocol/AuthSession.ets');
must(has(auth, '${this.address.origin}/?token='), '认证交换仍打在站点根路径');
const mux = read('connection/src/main/ets/protocol/RemoteMux.ets');
must(has(mux, "this.origin.startsWith('http://')") && has(mux, "header['origin'] = this.origin"), 'RemoteMux 支持 http(s) 站点根的 Origin');
must(has(mux, 'Promise.race') && has(mux, '1200'), 'mux.close 有超时上限，主机切换不悬挂');
const conn = read('connection/src/main/ets/protocol/Connection.ets');
must(has(conn, 'new RemoteMux(base, () => this.jar.headerFor(authority), this.surface, origin)'), 'Connection 向 RemoteMux 传入站点根 Origin');
must(has(conn, '${address.origin}/'), '可达性探测使用站点根');

const plugin = read('hostcore/plugins/dshm-host-switch/lib/client.js');
must(has(plugin, 'platformActiveHost') && has(plugin, 'platformActiveHostName'), 'Web 主机插件可回退读取原生当前主机');
must(has(plugin, 'platformSetActiveHost'), 'Web 主机插件切换后同步原生当前主机');
const transport = read('phone/src/main/ets/pages/WebApp.ets');
must(has(transport, 'hb.platformActiveHost') && has(transport, 'sessionStorage.setItem(\'dshm.activeHostId\', id)'), '传输垫片在首次加载时采用原生当前主机');

// 输入建议必须挂在原生消息页，并按当前输入卡高度避让。
{
  const suggestionSource = read('phone/src/main/ets/mobile/MobileSuggestions.ets');
  const suggestionQuery = read('phone/src/main/ets/mobile/MobileSuggestionQuery.ets');
  const stripComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/[^\n]*/gm, '');
  const suggestionCode = stripComments(suggestionSource + '\n' + suggestionQuery);
  const suggestionCombined = stripComments(shell) + '\n' + suggestionCode;
  const suggestionShellCode = [...shell.matchAll(/^  (?:private )?(?:async )?(\w+)\([^\n]*\)[^{}\n]*\{[\s\S]*?^  \}/gm)]
    .filter(match => /suggest|reference|mention|trigger/i.test(match[1]) || /suggest|reference|mention|trigger/i.test(match[0]))
    .map(match => match[0]).join('\n');
  must(/\bMobileSuggestions\s*\(/.test(shell), '@ 建议组件已接入手机原生壳入口');
  must(/(["'`]@|@["'`]|\/@|@\$\{)/.test(stripComments(suggestionShellCode) + '\n' + suggestionCode)
    && suggestionCombined.includes('await this.hub.mobileReferences(query)')
    && suggestionCombined.includes('this.suggestionContextCurrent(ticket, draft, version')
    && suggestionCombined.includes('@Prop lift: number')
    && suggestionCombined.includes('this.detailComposerContentHeight() + COMPOSER_SHADOW_TOP_ROOM'),
    '引用按需加载、过期回包隔离及输入卡高度避让');
  const suggestionStealsFocus = /\.focusable\(\s*true\s*\)|\.defaultFocus\(\s*true\s*\)|\.focusOnTouch\(\s*true\s*\)/.test(suggestionCode);
  const suggestionFocusGuard = /\.focusOnTouch\(\s*false\s*\)|\.focusable\(\s*false\s*\)|PressSurface\s*\(/.test(suggestionCode);
  const suggestionRestoresFocus = /requestFocus\s*\(\s*(?:COMPOSER_INPUT_ID_|'mobile(?:Home|Conversation)ComposerInput')|restoreComposerFocus\s*\(|scheduleComposerFocusRestore\s*\(/.test(suggestionCode + '\n' + suggestionShellCode);
  must(!suggestionStealsFocus && (suggestionFocusGuard || suggestionRestoresFocus),
    '@ 建议入口保留输入框键盘焦点（建议项不抢焦点，选中后可恢复焦点）');
}

// 计划预览组件与消息页入口：去除注释后校验实际代码，避免占位注释混过门禁。
{
  const previewPath = 'phone/src/main/ets/mobile/MobilePlanPreview.ets';
  const panelsPath = 'phone/src/main/ets/mobile/MobileTurnPanels.ets';
  const questionPath = 'phone/src/main/ets/mobile/MobileQuestionCard.ets';
  const previewExists = existsSync(join(ROOT, previewPath));
  const previewSource = previewExists ? read(previewPath) : '';
  const panelsSource = existsSync(join(ROOT, panelsPath)) ? read(panelsPath) : '';
  const questionSource = read(questionPath);
  const stripCodeComments = (source) => {
    let out = '';
    let i = 0;
    while (i < source.length) {
      const ch = source[i];
      const next = source[i + 1];
      if (ch === '"' || ch === "'" || ch === '`') {
        const quote = ch;
        out += ch;
        i++;
        while (i < source.length) {
          const c = source[i];
          out += c;
          if (c === '\\' && i + 1 < source.length) {
            out += source[i + 1];
            i += 2;
            continue;
          }
          i++;
          if (c === quote) break;
        }
        continue;
      }
      if (ch === '/' && next === '/') {
        while (i < source.length && source[i] !== '\n') i++;
        continue;
      }
      if (ch === '/' && next === '*') {
        i += 2;
        while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) i++;
        i += 2;
        continue;
      }
      out += ch;
      i++;
    }
    return out;
  };
  const planPreviewChecks = (previewRaw, shellRaw, panelsRaw, questionRaw) => {
    const preview = stripCodeComments(previewRaw);
    const shellCode = stripCodeComments(shellRaw);
    const panelsCode = stripCodeComments(panelsRaw);
    const question = stripCodeComments(questionRaw);
    const platformImport = (preview.match(/import\s*\{([^}]*)\}\s*from\s*'platform'/) || ['', ''])[1];
    const markdownImport = (preview.match(/import\s*\{([^}]*)\}\s*from\s*'\.\/MarkdownView'/) || ['', ''])[1];
    const immersiveButton = /\b(?:actionButtonMaterial|tintedMaterial)\b/.test(platformImport)
      && /\.systemMaterial\(\s*(?:actionButtonMaterial|tintedMaterial)\(/.test(preview)
      && /immersiveMaterialSupported\(\)\s*\?/.test(preview);
    const markdownReuse = /\bMarkdownView\b/.test(markdownImport)
      && /MarkdownView\s*\(\s*\{[\s\S]{0,200}?\btext\s*:/.test(preview)
      && /if\s*\(\s*this\.markdown\.length\s*>\s*0\s*\)\s*\{[\s\S]*?MarkdownView\s*\(\s*\{/.test(preview);
    const tileStart = preview.indexOf('export struct MobilePlanTile');
    const previewStart = preview.indexOf('export struct MobilePlanPreview');
    const tileCode = tileStart >= 0 && previewStart > tileStart ? preview.slice(tileStart, previewStart) : '';
    const previewCode = previewStart >= 0 ? preview.slice(previewStart) : '';
    const rawToggle = /@State\s+(?:private\s+)?(\w+)\s*:\s*boolean\s*=\s*false\b/.exec(previewCode);
    const rawName = rawToggle ? rawToggle[1] : '';
    const onDemandExpand = tileCode.includes("Image(fileArtwork('plan.md'))")
      && tileCode.includes('app.string.mobile_plan_document') && tileCode.includes('app.string.mobile_plan_open')
      && tileCode.includes('this.onOpen()') && tileCode.includes('.onClick(')
      && !tileCode.includes('MarkdownView(')
      && rawName.length > 0
      && new RegExp('this\\.' + rawName + '\\s*=\\s*!\\s*this\\.' + rawName).test(previewCode)
      && new RegExp('if\\s*\\(\\s*this\\.' + rawName + '\\s*\\)').test(previewCode)
      && previewCode.includes('.onClick(');
    const entryWired = [shellCode, panelsCode].some(code =>
      /import\s*\{[^}]*\b(?:MobilePlanTile|MobilePlanPreview)\b[^}]*\}\s*from\s*'\.\/MobilePlanPreview'/.test(code)
      && /\b(?:MobilePlanTile|MobilePlanPreview)\s*\(/.test(code));
    const approvalSemantics = [
      "planReview: item.id.endsWith('#plan-review'), approveLabel: 'Approve', canSkip: false",
      "if (this.draft.current().canSkip && !this.draft.current().planReview)",
      'if (!this.current().canSkip || this.current().planReview) { return; }',
      "if (choice.label === current.approveLabel) { return $r('app.string.mobile_plan_approve'); }",
      "if (choice.label === 'Keep planning') { return $r('app.string.mobile_plan_keep'); }",
      "this.draft.current().planReview && this.draft.custom.trim().length > 0 ? $r('app.string.mobile_plan_send_feedback')",
      "this.draft.current().planReview ? $r('app.string.mobile_plan_review')",
      "this.draft.current().planReview ? $r('app.string.mobile_plan_question')",
    ].every(needle => question.includes(needle))
      && shellCode.includes('this.hub.decideApproval(') && shellCode.includes('this.hub.answerQuestionGroup(')
      && /MobileQuestionCard\s*\(\s*\{/.test(shellCode);
    return [
      [/@Component[\s\S]*?export\s+struct\s+MobilePlanTile\b/.test(preview)
        && /@Component[\s\S]*?export\s+struct\s+MobilePlanPreview\b/.test(preview),
      '计划预览组件导出 MobilePlanTile 与 MobilePlanPreview'],
      [immersiveButton, '计划预览组件主按钮使用 API 26 沉浸材质并保留不支持时的纯色兜底'],
      [markdownReuse, '计划预览组件复用 MarkdownView 渲染完整计划正文'],
      [onDemandExpand, '计划卡片点击回调按需打开预览，Markdown 正文仅在存在计划时渲染且默认格式化可切换原文'],
      [entryWired, '独立消息页接入 MobilePlanPreview 导出的计划预览入口'],
      [approvalSemantics, '计划审批仍由旧有提问卡片承载：Approve/Keep planning 文案、不可跳过和续规划反馈语义不变'],
    ];
  };
  const rows = planPreviewChecks(previewSource, shell, panelsSource, questionSource);
  must(previewExists && rows[0][0], '计划预览组件 ' + previewPath + ' 已落地并导出 MobilePlanTile 与 MobilePlanPreview');
  for (const [condition, label] of rows.slice(1)) must(previewExists && condition, label);
  if (process.argv.includes('--self-test')) {
    const baseline = planPreviewChecks(previewSource, shell, panelsSource, questionSource);
    if (previewExists) {
      const mutated = [
        [previewSource.replace(/export\s+struct\s+MobilePlanTile\b/, '// export struct MobilePlanTile'), '检出注释替代 MobilePlanTile 导出'],
        [previewSource.replace(/\.systemMaterial\(\s*(?:actionButtonMaterial|tintedMaterial)\(/g, '.shadow(('), '检出沉浸按钮材质缺失'],
        [previewSource.replaceAll('MarkdownView({', 'Text({'), '检出 MarkdownView 复用缺失'],
        [previewSource.replace(/(@State\s+(?:private\s+)?\w+\s*:\s*boolean\s*=\s*)false/, '$1true'), '检出计划预览默认视图状态回归'],
        [previewSource.replace('this.onOpen();', ''), '检出计划卡片点击回调缺失'],
      ];
      for (const [source, label] of mutated) {
        const rowsAfter = planPreviewChecks(source, shell, panelsSource, questionSource);
        must(baseline.some(([ok], index) => ok && !rowsAfter[index][0]), label);
      }
    }
    const questionMutant = questionSource.replace('canSkip: false', 'canSkip: true');
    const rowsMutant = planPreviewChecks(previewSource, shell, panelsSource, questionMutant);
    must(baseline.some(([ok], index) => ok && !rowsMutant[index][0]), '检出计划审批可跳过语义回归');
  }
}

// 历史已答题只读回执：摘要点击经 onOpen 打开原生详情浮窗，详情内只读渲染（题干/回答/跳过/复制）与消息页接入，并保留审批/计划入口。
{
  const replyPath = 'phone/src/main/ets/mobile/MobileQuestionReply.ets';
  const replyExists = existsSync(join(ROOT, replyPath));
  const replySource = replyExists ? read(replyPath) : '';
  const trajectorySource = read('appstate/src/main/ets/model/Trajectory.ets');
  const appIndexSource = read('appstate/src/main/ets/Index.ets');
  const shellSource = read('phone/src/main/ets/mobile/MobileShell.ets');
  const panelsSource = read('phone/src/main/ets/mobile/MobileTurnPanels.ets');
  const questionSource = read('phone/src/main/ets/mobile/MobileQuestionCard.ets');
  const planSource = read('phone/src/main/ets/mobile/MobilePlanPreview.ets');
  const stripComments2 = (source) => {
    let out = '';
    let i = 0;
    while (i < source.length) {
      const ch = source[i];
      const next = source[i + 1];
      if (ch === '"' || ch === "'" || ch === '`') {
        const quote = ch;
        out += ch;
        i++;
        while (i < source.length) {
          const c = source[i];
          out += c;
          if (c === '\\' && i + 1 < source.length) {
            out += source[i + 1];
            i += 2;
            continue;
          }
          i++;
          if (c === quote) break;
        }
        continue;
      }
      if (ch === '/' && next === '/') {
        while (i < source.length && source[i] !== '\n') i++;
        continue;
      }
      if (ch === '/' && next === '*') {
        i += 2;
        while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) i++;
        i += 2;
        continue;
      }
      out += ch;
      i++;
    }
    return out;
  };
  const stripStrings2 = (code) => code.replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/g, "''");
  const resourceDir = join(ROOT, 'phone/src/main/resources/base/element');
  const mobileStrings = new Map();
  if (existsSync(resourceDir)) {
    for (const name of readdirSync(resourceDir)) {
      if (!name.endsWith('.json')) continue;
      try {
        const data = JSON.parse(readFileSync(join(resourceDir, name), 'utf8'));
        for (const entry of Array.isArray(data.string) ? data.string : []) {
          if (entry && typeof entry.name === 'string' && typeof entry.value === 'string') {
            mobileStrings.set(entry.name, entry.value);
          }
        }
      } catch { /* 非文案资源不影响本块判定。 */ }
    }
  }
  const appTexts = [];
  const appRoot = join(ROOT, 'appstate/src/main/ets');
  const collectApp = (dir) => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) collectApp(full);
      else if (entry.isFile() && full.endsWith('.ets')) {
        appTexts.push({ rel: full.slice(appRoot.length + 1).split(sep).join('/'), text: stripComments2(readFileSync(full, 'utf8')) });
      }
    }
  };
  collectApp(appRoot);
  const methodsOf = (code) => {
    const map = new Map();
    for (const [body, name] of code.matchAll(/^  (?:private )?(?:async )?(\w+)\([^\n]*\)[^{}\n]*\{[\s\S]*?^  \}/gm)) {
      map.set(name, body);
    }
    return map;
  };
  const nearSkipCondition = (text, index) => {
    const window = text.slice(Math.max(0, index - 900), index + 900);
    return /length\s*(?:===|==|!==|!=|>|<)\s*0|length\s*$|\.length\s*>\s*0|skipped|empty|!\s*[\w.]+\.length/i.test(window);
  };
  const replyViewChecks = (input) => {
    const reply = stripComments2(input.reply);
    const shellCode = stripComments2(input.shell);
    const panelsCode = stripComments2(input.panels);
    const trajectory = stripComments2(input.trajectory);
    const appIndex = stripComments2(input.index);
    const questionCode = stripComments2(input.question);
    const planCode = stripComments2(input.plan);
    const appTextsNow = input.appTexts;
    const replyCodeOnly = stripStrings2(reply);

    const trajectoryBody = trajectory.match(/function mergeTrajectoryItem\([\s\S]*?^}/m)?.[0] ?? '';
    const answeredInterface = appTextsNow.map(file => {
      const match = file.text.match(/export\s+interface\s+AnsweredQuestion\b[^{]*\{([\s\S]*?)\n\}/);
      if (!match) return undefined;
      const fields = [...match[1].matchAll(/^\s*(\w+)\??\s*:/gm)].map(item => item[1]);
      return { rel: file.rel, fields };
    }).find(item => item !== undefined);
    const answeredFields = answeredInterface?.fields ?? [];
    const questionField = answeredFields.includes('question') ? 'question' : answeredFields.includes('title') ? 'title' : '';
    const answerFields = ['answers', 'answer', 'answerText', 'selected', 'custom', 'values', 'skipped', 'reply', 'text'];
    const presentAnswerFields = answerFields.filter(field => answeredFields.includes(field));
    const trajectoryContract = /questionReply\s*\?\s*:\s*AnsweredQuestion\[\]\s*;/.test(trajectory)
      && answeredInterface !== undefined
      && /\bAnsweredQuestion\b/.test(appIndex)
      && questionField.length > 0
      && presentAnswerFields.length > 0
      && /merged\.questionReply\s*=/.test(trajectoryBody)
      && trajectoryBody.includes('questionReply');

    const projectionText = appTextsNow.filter(file => file.rel !== 'model/Trajectory.ets').map(file => file.text).join('\n');
    const projectionWritten = /(?:\.questionReply\s*=|questionReply\s*:)/.test(projectionText)
      && /(?:user-question-reply|question-reply|answered-user-question)/.test(projectionText);
    const readOnlyForbidden = /\b(?:answerQuestionGroup|answerQuestion|cancelQuestionGroup|decideApproval|questionDraftFor|sendAnswer|PendingQuestion|MobileQuestionCard|MobilePlanPreview|TextInput|TextArea|Checkbox|Radio|Toggle)\b/.test(reply)
      || /\bhub\s*\./.test(reply)
      || /@ts-ignore/.test(reply);
    const strictArkTs = !/:\s*any\b|\bas\s+any\b|\bunknown\b|\bas\s+[A-Za-z_$]/.test(replyCodeOnly)
      && !/\b(?:const|let|var)\s*[\{\[]/.test(replyCodeOnly);
    const componentContract = /@Component[\s\S]{0,200}?export\s+struct\s+MobileQuestionReply\b/.test(reply)
      && /import\s+(?:type\s+)?\{([^}]*)\}\s*from\s*'appstate'/.test(reply)
      && /\bAnsweredQuestion\b/.test((reply.match(/import\s+(?:type\s+)?\{([^}]*)\}\s*from\s*'appstate'/) || ['', ''])[1])
      && /@Prop\s+(?:private\s+)?questions\s*:\s*AnsweredQuestion\[\]/.test(reply)
      && /@Prop\s+(?:private\s+)?at\s*:\s*number/.test(reply);

    const eachQuestion = reply.match(/ForEach\s*\(\s*this\.questions\s*,\s*\(\s*(\w+)\s*:\s*AnsweredQuestion\b/);
    const questionVar = eachQuestion ? eachQuestion[1] : '';
    const questionRendered = questionVar.length > 0
      && new RegExp('\\b' + questionVar + '\\.' + questionField + '\\b').test(reply);
    const headerRendered = !answeredFields.includes('header')
      || (questionVar.length > 0 && new RegExp('\\b' + questionVar + '\\.header\\b').test(reply));
    const answerRendered = presentAnswerFields.some(field => new RegExp('\\.' + field + '\\b').test(reply));
    const referencedKeys = [...new Set([...reply.matchAll(/\$r\('app\.string\.(\w+)'\)/g)].map(match => match[1]))];
    const resourcesComplete = referencedKeys.every(key => mobileStrings.has(key));
    const skipKeys = referencedKeys.filter(key => /skip|跳过/i.test(key + ' ' + (mobileStrings.get(key) ?? '')));
    let skipMarked = false;
    for (const key of skipKeys) {
      const needle = "$r('app.string." + key + "')";
      let cursor = 0;
      while ((cursor = reply.indexOf(needle, cursor)) >= 0) {
        if (nearSkipCondition(reply, cursor)) skipMarked = true;
        cursor += needle.length;
      }
    }
    if (!skipMarked) {
      const literalSkip = /(['"])\s*(?:已跳过|跳过)\s*\1/g;
      for (const match of reply.matchAll(literalSkip)) {
        if (nearSkipCondition(reply, match.index ?? 0)) skipMarked = true;
      }
    }
    const renderOk = questionRendered && headerRendered && answerRendered && resourcesComplete && skipMarked;

    const summaryStart = reply.indexOf('SummaryRow() {');
    const summaryEnd = summaryStart >= 0 ? reply.indexOf('@Builder', summaryStart) : -1;
    const summaryBuilder = summaryStart >= 0 && summaryEnd > summaryStart ? reply.slice(summaryStart, summaryEnd) : '';
    const detailPropDefault = /@Prop\s+(?:private\s+)?detail\s*:\s*boolean\s*=\s*false\b/.test(reply);
    const openCallback = /onOpen\s*:\s*\(\s*\)\s*=>\s*void\s*=\s*\(\s*\)\s*:\s*void\s*=>\s*\{\s*\}\s*;/.test(reply);
    const noExpandState = !/@State\b/.test(reply) && !/\.expanded\b|toggleExpanded/.test(reply);
    const summaryClickOk = detailPropDefault && openCallback && noExpandState
      && /\.onClick\s*\(\(\)\s*:\s*void\s*=>\s*\{\s*this\.onOpen\(\)\s*;\s*\}\s*\)/.test(summaryBuilder)
      && !/this\.DetailBody\(\)/.test(summaryBuilder);
    const detailDefaultOk = detailPropDefault && openCallback
      && /build\s*\(\s*\)\s*\{[\s\S]*?if\s*\(\s*this\.detail\s*\)\s*\{\s*this\.DetailBody\(\)\s*\}[\s\S]*?this\.SummaryRow\(\)/.test(reply)
      && !/if\s*\(\s*this\.detail\s*\)\s*\{\s*this\.DetailBody\(\)/.test(summaryBuilder);
    const detailStart = reply.indexOf('DetailBody() {');
    const detailBuilder = detailStart >= 0 ? reply.slice(detailStart, reply.indexOf('build() {', detailStart)) : '';
    const questionBlockStart = reply.indexOf('QuestionBlock(item: AnsweredQuestion');
    const answerListStart = reply.indexOf('AnswerList(item: AnsweredQuestion');
    const questionBlock = questionBlockStart >= 0 ? reply.slice(questionBlockStart, detailStart > questionBlockStart ? detailStart : reply.length) : '';
    const answerList = answerListStart >= 0 ? reply.slice(answerListStart, questionBlockStart > answerListStart ? questionBlockStart : reply.length) : '';
    const detailBodyOk = detailBuilder.includes('ForEach(this.questions')
      && detailBuilder.includes('this.QuestionBlock(item, this.multi())')
      && detailBuilder.includes("$r('app.string.mobile_question_reply_empty')")
      && questionBlock.includes('Text(item.header)') && questionBlock.includes('Text(item.question)')
      && questionBlock.includes('this.CopyItemButton(item)') && questionBlock.includes('this.AnswerList(item)')
      && answerList.includes("$r('app.string.mobile_question_reply_skipped')")
      && answerList.includes('copyOption(CopyOptions.LocalDevice)')
      && /answerValues\(item\)\.length\s*===\s*0/.test(answerList);
    const copyItemStart = reply.indexOf('CopyItemButton(item: AnsweredQuestion');
    const copyItemBuilder = copyItemStart >= 0 ? reply.slice(copyItemStart, summaryStart > copyItemStart ? summaryStart : reply.length) : '';
    const shellMethods = new Map([...methodsOf(shellCode), ...methodsOf(panelsCode)]);
    const detailSheet = shellMethods.get('ToolDetailSheetContent') ?? '';
    const detailSheetReply = callArgs(detailSheet, 'MobileQuestionReply').some(arg =>
      /\bquestions\s*:\s*item\.questionReply\b/.test(arg) && /\bdetail\s*:\s*true\b/.test(arg));
    const shellImportsCopyText = /import\s*\{[^}]*\breplyCopyText\b[^}]*\}\s*from\s*'\.\/MobileQuestionReply'/.test(shellCode);
    const detailCopyMethod = shellMethods.get('toolDetailCopyText') ?? '';
    const copyTab = shellMethods.get('ToolDetailCopyTabBar') ?? '';
    const detailCopyOk = /export\s+function\s+replyCopyText\s*\(\s*questions\s*:\s*AnsweredQuestion\[\]\s*,\s*skipped\s*:\s*string\s*\)\s*:\s*string\s*\{[\s\S]*?join\s*\(\s*'\\n\\n'\s*\)/.test(reply)
      && /replyCopyText\(\s*\[item\]\s*,\s*this\.skippedLabel\(\)\s*\)/.test(copyItemBuilder)
      && /copyMobileText\(/.test(copyItemBuilder)
      && shellImportsCopyText
      && /if\s*\(\s*item\.questionReply\s*!==\s*undefined\s*&&\s*item\.questionReply\.length\s*>\s*0\s*\)\s*\{\s*return\s+replyCopyText\(\s*item\.questionReply\s*,\s*this\.questionReplySkippedLabel\(\)\s*\)\s*;\s*\}/.test(detailCopyMethod)
      && /\$r\('app\.string\.mobile_question_reply_skipped'\)/.test(shellMethods.get('questionReplySkippedLabel') ?? '')
      && /copyMobileText\(this\.getUIContext\(\),\s*text\)/.test(shellMethods.get('copyToolDetailResult') ?? '')
      && copyTab.includes('this.hasQuestionReceipt(item)')
      && copyTab.includes('app.string.mobile_tool_copy_all')
      && copyTab.includes('this.toolDetailCopyAvailable(item)')
      && copyTab.includes('this.copyToolDetailResult(item)');

    const copyImport = reply.match(/import\s*\{([^}]*)\}\s*from\s*'\.\/MarkdownView'/);
    const copyImportOk = copyImport !== undefined && /\bcopyMobileText\b/.test(copyImport[1]);
    const replyMethods = methodsOf(reply);
    let copyCallOk = false;
    let copyContentOk = false;
    for (const arg of callArgs(reply, 'copyMobileText')) {
      const value = arg.match(/^\s*this\.getUIContext\(\)\s*,\s*([\s\S]+?)\s*$/);
      if (!value) continue;
      const expression = value[1];
      if (/^(?:''|""|``)$/.test(expression)) continue;
      copyCallOk = true;
      const helper = expression.match(/^this\.(\w+)\(/);
      const copyBody = helper && replyMethods.has(helper[1]) ? replyMethods.get(helper[1]) : reply;
      if (/question|header|title|answer|skipped/i.test(copyBody) && /join\s*\(|\\n/.test(copyBody)) {
        copyContentOk = true;
      }
    }
    const copyOk = copyImportOk && copyCallOk && copyContentOk && /\.onClick\s*\(/.test(reply);

    const importedReply = [shellCode, panelsCode].some(code =>
      /import\s*\{[^}]*\bMobileQuestionReply\b[^}]*\}\s*from\s*'\.\/MobileQuestionReply'/.test(code));
    const conversationRow = shellMethods.get('ConversationEntryRow') ?? '';
    const assistantCard = shellMethods.get('AssistantTurnCard') ?? '';
    const questionPartsMethod = shellMethods.get('questionParts') ?? '';
    const appendReceipt = shellCode.match(/^  (?:private )?(?:async )?appendQuestionReceipt\([\s\S]*?^  \}/m)?.[0] ?? '';
    const hasReceipt = shellMethods.get('hasQuestionReceipt') ?? '';
    const entriesBuilder = shellMethods.get('conversationEntries') ?? '';
    const replyCalls = callArgs(assistantCard, 'MobileQuestionReply');
    const replyCallOk = replyCalls.length > 0 && replyCalls.some(arg =>
      /\bquestions\s*:/.test(arg) && /\bat\s*:/.test(arg) && /\bquestionReply\b/.test(arg)
      && /\bonOpen\s*:\s*\(\s*\)\s*:\s*void\s*=>\s*\{\s*this\.openToolDetail\(part\.item\)\s*;\s*\}/.test(arg)
      && !/\bdetail\s*:/.test(arg)
      && !/\bquestions\s*:\s*\[\s*\]/.test(arg) && !/\bat\s*:\s*0\b/.test(arg));
    const openDetailMethod = shellMethods.get('openToolDetail') ?? '';
    const openDetailOk = /this\.toolDetailItem\s*=\s*item\s*;/.test(openDetailMethod)
      && /this\.showSheet\(\s*'toolDetail'\s*\)/.test(openDetailMethod)
      && shellCode.includes("this.sheet === 'toolDetail'");
    const questionCardGuard = /if\s*\(\s*this\.questionParts\(entry\)\.length\s*>\s*0\s*\)/.test(assistantCard)
      && /ForEach\s*\(\s*this\.questionParts\(entry\)\s*,\s*\(\s*part\s*:\s*ConversationPart\s*\)/.test(assistantCard)
      && assistantCard.indexOf('MobileQuestionReply(') > assistantCard.indexOf('this.questionParts(entry)');
    const receiptFlow = /entry\.parts\[i\]\.kind\s*===\s*'question'/.test(questionPartsMethod)
      && /questionReply/.test(hasReceipt)
      && /questionReply/.test(appendReceipt)
      && /kind\s*:\s*'question'/.test(appendReceipt)
      && /entry\.parts\.splice\(/.test(appendReceipt)
      && /questionReceiptCarrier\(/.test(entriesBuilder)
      && /appendQuestionReceipt\(/.test(entriesBuilder)
      && /hasQuestionReceipt\(/.test(entriesBuilder)
      && /pendingReceipts/.test(entriesBuilder);
    const ordinaryUserBubble = /entry\.role\s*===\s*'user'/.test(conversationRow)
      && /Text\(entry\.body\)/.test(conversationRow)
      && /this\.AssistantTurnCard\(entry\)/.test(conversationRow);
    const historyWired = importedReply && replyCallOk && questionCardGuard && receiptFlow && ordinaryUserBubble;
    const summaryPopupOk = summaryClickOk && historyWired && openDetailOk;
    const planWired = [shellCode, panelsCode].some(code =>
      /import\s*\{[^}]*\b(?:MobilePlanTile|MobilePlanPreview)\b[^}]*\}\s*from\s*'\.\/MobilePlanPreview'/.test(code)
      && /\b(?:MobilePlanTile|MobilePlanPreview)\s*\(/.test(code));
    const approvalPlanPreserved = shellCode.includes('decideApproval(')
      && shellCode.includes('answerQuestionGroup(')
      && /MobileQuestionCard\s*\(\s*\{/.test(shellCode)
      && /ForEach\(this\.pendingSheetItems\(\)/.test(shellCode)
      && /this\.PendingCard\(item\)/.test(shellCode)
      && /enableOutsideInteractive:\s*false/.test(shellCode)
      && /canCancel:\s*false/.test(shellCode)
      && questionCode.includes("planReview: item.id.endsWith('#plan-review'), approveLabel: 'Approve', canSkip: false")
      && questionCode.includes('if (this.draft.current().canSkip && !this.draft.current().planReview)')
      && planWired
      && /@Component[\s\S]*?export\s+struct\s+MobilePlanTile\b/.test(planCode)
      && /@Component[\s\S]*?export\s+struct\s+MobilePlanPreview\b/.test(planCode);

    return [
      [trajectoryContract, '已答题历史字段：TrajectoryItem.questionReply?: AnsweredQuestion[] 已导出且合并保留'],
      [projectionWritten, '历史提问投影：appstate 写入 questionReply 并识别 question-reply/user-question-reply'],
      [componentContract, 'MobileQuestionReply 按约定导出并接收 questions: AnsweredQuestion[] 与 at: number'],
      [!readOnlyForbidden && strictArkTs, 'MobileQuestionReply 只读且符合严格 ArkTS 子集（无 any/unknown/as、无提交/输入控件）'],
      [renderOk, '已答题卡片逐题展示题目与答案，缺失答案标记跳过且文案资源齐全'],
      [summaryPopupOk, '已答题摘要点击 onOpen 经 Shell 打开原生详情浮窗，不再原地展开'],
      [detailDefaultOk, '已答题卡片默认 detail 为 false 仅显示摘要，历史入口不传详情开关'],
      [detailBodyOk && detailSheetReply, '详情浮窗以 detail: true 逐题渲染题头、题干、回答与跳过状态'],
      [detailCopyOk, '已答题卡片与详情浮窗复制入口复用 replyCopyText 完整复制问答文本'],
      [copyOk, '已答题卡片复制完整题目与答案文本'],
      [importedReply && historyWired, '手机壳接入 MobileQuestionReply({questions,at,onOpen})，历史已答分支先于普通用户气泡'],
      [approvalPlanPreserved, '保留待处理审批/提问与计划预览原有链路'],
    ];
  };
  const baseInput = {
    reply: replySource, shell: shellSource, panels: panelsSource, trajectory: trajectorySource,
    index: appIndexSource, question: questionSource, plan: planSource, appTexts,
  };
  const rows = replyViewChecks(baseInput);
  must(replyExists && rows[0][0], '已答题历史字段：TrajectoryItem.questionReply?: AnsweredQuestion[] 已导出且合并保留');
  for (const [condition, label] of rows.slice(1)) must(replyExists && condition, label);
  if (process.argv.includes('--self-test') && replyExists && rows.every(([ok]) => ok)) {
    const mutants = [];
    const addMutant = (input, label) => {
      const after = replyViewChecks(input);
      must(rows.some(([ok], index) => ok && !after[index][0]), label);
    };
    const mutatedReply = (source) => source !== replySource;
    let candidate = replySource.replace(/export\s+struct\s+MobileQuestionReply\b/, '// export struct MobileQuestionReply');
    if (mutatedReply(candidate)) addMutant({ ...baseInput, reply: candidate }, '检出 MobileQuestionReply 导出缺失');
    candidate = replySource.replace(/questions\s*:\s*AnsweredQuestion\[\]/, 'questions: string[]');
    if (mutatedReply(candidate)) addMutant({ ...baseInput, reply: candidate }, '检出 MobileQuestionReply questions 契约漂移');
    candidate = replySource.replace(/build\s*\(\s*\)\s*\{/, 'build() {\n    this.hub.answerQuestionGroup();');
    if (mutatedReply(candidate)) addMutant({ ...baseInput, reply: candidate }, '检出已答题卡片写操作/非只读回归');
    candidate = replySource.replace('@Component', 'const leaked: any = 1;\n@Component');
    if (mutatedReply(candidate)) addMutant({ ...baseInput, reply: candidate }, '检出严格 ArkTS 子集回归');
    candidate = replySource.replace('this.onOpen();', '');
    if (mutatedReply(candidate)) addMutant({ ...baseInput, reply: candidate }, '检出已答题摘要点击打开详情缺失');
    candidate = replySource.replace('@Prop detail: boolean = false;', '@Prop detail: boolean = true;');
    if (mutatedReply(candidate)) addMutant({ ...baseInput, reply: candidate }, '检出已答题卡片默认显示详情回归');
    candidate = replySource.replace('this.QuestionBlock(item, this.multi())', "Text('')");
    if (mutatedReply(candidate)) addMutant({ ...baseInput, reply: candidate }, '检出详情逐题渲染缺失');
    candidate = replySource.replace('this.CopyItemButton(item)', '');
    if (mutatedReply(candidate)) addMutant({ ...baseInput, reply: candidate }, '检出详情复制按钮缺失');
    candidate = replySource.replaceAll('copyMobileText(', 'noCopy(');
    if (mutatedReply(candidate)) addMutant({ ...baseInput, reply: candidate }, '检出复制入口缺失');
    candidate = replySource.replace(/\$r\('app\.string\.[^']*skip[^']*'\)/gi, "$r('app.string.mobile_questions_expand')")
      .replace(/(['"])\s*(?:已跳过|跳过)\s*\1/g, "$1—$1");
    if (mutatedReply(candidate)) addMutant({ ...baseInput, reply: candidate }, '检出跳过标记缺失');
    candidate = trajectorySource.replace(/questionReply\s*\?\s*:\s*AnsweredQuestion\[\]\s*;/, 'legacyReply?: AnsweredQuestion[];');
    if (candidate !== trajectorySource) addMutant({ ...baseInput, trajectory: candidate }, '检出 TrajectoryItem.questionReply 字段缺失');
    candidate = trajectorySource.replace(/(function mergeTrajectoryItem\([\s\S]*?^})/m, body => body.replaceAll('questionReply', 'legacyReply'));
    if (candidate !== trajectorySource) addMutant({ ...baseInput, trajectory: candidate }, '检出合并轨迹丢失 questionReply');
    const brokenProjection = appTexts.map(file => file.rel === 'model/Trajectory.ets'
      ? file : { ...file, text: file.text.replaceAll('questionReply', 'legacyReply') });
    if (brokenProjection.some((file, i) => file.text !== appTexts[i].text)) {
      addMutant({ ...baseInput, appTexts: brokenProjection }, '检出历史已答题投影缺失');
    }
    candidate = shellSource.replaceAll('MobileQuestionReply(', 'LegacyReply(');
    if (candidate !== shellSource) addMutant({ ...baseInput, shell: candidate }, '检出 MobileQuestionReply 接线缺失');
    candidate = shellSource.replace('onOpen: (): void => { this.openToolDetail(part.item); }', '');
    if (candidate !== shellSource) addMutant({ ...baseInput, shell: candidate }, '检出已答题摘要点击原生详情浮窗接线缺失');
    candidate = shellSource.replace('questions: item.questionReply ?? [],\n              detail: true',
      'questions: item.questionReply ?? [],\n              detail: false');
    if (candidate !== shellSource) addMutant({ ...baseInput, shell: candidate }, '检出详情浮窗 detail 开关缺失');
    candidate = shellSource.replace('return replyCopyText(item.questionReply, this.questionReplySkippedLabel());', "return '';");
    if (candidate !== shellSource) addMutant({ ...baseInput, shell: candidate }, '检出详情浮窗复制问答文本缺失');
    candidate = shellSource.replace("kind: 'question'", "kind: 'tool'");
    if (candidate !== shellSource) addMutant({ ...baseInput, shell: candidate }, '检出已答题回执部件未进入只读卡片链路');
    candidate = shellSource.replace('if (this.questionParts(entry).length > 0) {', 'if (false) {');
    if (candidate !== shellSource) addMutant({ ...baseInput, shell: candidate }, '检出已答题卡片渲染条件缺失');
    candidate = shellSource.replaceAll('decideApproval(', 'legacyApproval(');
    if (candidate !== shellSource) addMutant({ ...baseInput, shell: candidate }, '检出原有审批入口回归');
    candidate = shellSource.replace('ForEach(this.pendingSheetItems()', 'ForEach(this.pendingForSelected()');
    if (candidate !== shellSource) addMutant({ ...baseInput, shell: candidate }, '检出待答浮窗挂载回归');
    candidate = shellSource.replace('enableOutsideInteractive: false,\n          systemMaterial: this.sheetSystemMaterial(),\n          keyboardAvoidMode',
      'enableOutsideInteractive: true,\n          systemMaterial: this.sheetSystemMaterial(),\n          keyboardAvoidMode');
    if (candidate !== shellSource) addMutant({ ...baseInput, shell: candidate }, '检出待答浮窗外侧透传回归');
    candidate = shellSource.replace('canCancel: false,', 'canCancel: true,');
    if (candidate !== shellSource) addMutant({ ...baseInput, shell: candidate }, '检出待答问题卡可放弃回归');
    candidate = shellSource.replaceAll("from './MobilePlanPreview'", "from './LegacyPlanPreview'");
    if (candidate !== shellSource) addMutant({ ...baseInput, shell: candidate }, '检出原有计划预览入口回归');
  }
}

// 会话尾部实时助手占位（MobileLiveAssistant）：真实代码挂载、当前会话绑定、流式展示、正式落盘交接与旧占位高度保护。
{
  const livePath = 'phone/src/main/ets/mobile/MobileLiveAssistant.ets';
  const liveExists = existsSync(join(ROOT, livePath));
  const liveSource = liveExists ? read(livePath) : '';
  const shellSource = read('phone/src/main/ets/mobile/MobileShell.ets');
  const stripLiveComments = (source) => {
    let out = '';
    let i = 0;
    while (i < source.length) {
      const ch = source[i];
      const next = source[i + 1];
      if (ch === '"' || ch === "'" || ch === '`') {
        const quote = ch;
        out += ch;
        i++;
        while (i < source.length) {
          const c = source[i];
          out += c;
          if (c === '\\' && i + 1 < source.length) {
            out += source[i + 1];
            i += 2;
            continue;
          }
          i++;
          if (c === quote) break;
        }
        continue;
      }
      if (ch === '/' && next === '/') {
        while (i < source.length && source[i] !== '\n') i++;
        continue;
      }
      if (ch === '/' && next === '*') {
        i += 2;
        while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) i++;
        i += 2;
        continue;
      }
      out += ch;
      i++;
    }
    return out;
  };
  const liveChecks = (shellRaw, liveRaw) => {
    const shellCode = stripLiveComments(shellRaw);
    const live = stripLiveComments(liveRaw);
    const compactLive = live.replace(/\s+/g, '');
    const compactShell = shellCode.replace(/\s+/g, '');
    const viewStart = shellCode.indexOf('  ConversationView() {');
    const viewEnd = viewStart >= 0 ? shellCode.indexOf('\n  }', viewStart) : -1;
    const view = viewStart >= 0 && viewEnd > viewStart
      ? shellCode.slice(viewStart, viewEnd).replace(/\s+/g, '')
      : '';
    const tailWired = shellCode.includes("import { MobileLiveAssistant } from './MobileLiveAssistant';")
      && shellCode.includes('private liveAssistantGrow: () => void = (): void => { this.onLiveAssistantGrow(); };')
      && /private\s+liveReasoningOpen:\s*\(text: string, session: string, hostKey: string\) => void =\s*\(text: string, session: string, hostKey: string\): void => \{ this\.openReasoningPreview\(text, session, hostKey\); \};/.test(shellCode)
      && view.includes('MobileLiveAssistant({hub:this.hub,sessionId:this.snap.selectedSessionId,hostKey:`${this.activeHostId}:${this.connectGeneration}`,visible:this.active&&this.appForegroundActive&&this.detailOpen,')
      && view.includes('bodyFamily:this.chatTextFamily,codeFamily:this.chatCodeFamily,bodySize:this.chatBodyFontSize,codeSize:this.chatCodeFontSize,workspace:this.messageWorkspace,waiting:this.waitingForFirstResponse(),durableBody:this.liveDurableTailBody(),durableReasoning:this.liveDurableTailReasoning(),onGrow:this.liveAssistantGrow,onOpenReasoning:this.liveReasoningOpen})')
      && /ListItem\(\)\{Column\(\)\{MobileLiveAssistant\(\{[\s\S]*?\}\)Column\(\)\.width\('100%'\)\.height\(this\.detailComposerContentHeight\(\)\+12\)\}\.width\('100%'\)\}/.test(view)
      && /initialIndex:this\.conversationRowSource\.totalCount\(\)/.test(view);
    const componentWired = /@Component[\s\S]*?export\s+struct\s+MobileLiveAssistant\b/.test(live)
      && /import\s*\{\s*SessionHub\s*\}\s*from\s*'appstate'/.test(live)
      && /import\s+type\s*\{\s*LiveAssistantView\s*\}\s*from\s*'appstate'/.test(live)
      && /import\s*\{\s*MarkdownView\s*\}\s*from\s*'\.\/MarkdownView'/.test(live);
    const sessionBound = /@Prop\s+@Watch\('onContextChanged'\)\s+private\s+sessionId:\s*string\s*=\s*'';/.test(live)
      && /@Prop\s+@Watch\('onContextChanged'\)\s+private\s+hostKey:\s*string\s*=\s*'';/.test(live)
      && /@Prop\s+@Watch\('onContextChanged'\)\s+private\s+visible:\s*boolean\s*=\s*false;/.test(live)
      && live.includes('aboutToAppear(): void {\n    this.syncWatch();')
      && live.includes('aboutToDisappear(): void {\n    this.stopWatch(true);')
      && live.includes('this.disposeWatch = this.hub.watchLiveAssistant((view: LiveAssistantView | undefined): void => {')
      && live.includes('if (token !== this.watchToken || !this.visible || this.boundSession !== this.sessionId) {')
      && live.includes('this.boundSession = this.sessionId;')
      && live.includes('this.boundHost = this.hostKey;')
      && live.includes('if (view.sessionId !== this.sessionId) {')
      && live.includes('this.disposeWatch = undefined;')
      && live.includes('stop();')
      && live.includes('clearTimeout(this.graceTimer);');
    const paceConstants = /const\s+STREAM_PACE_FRAME_MS:\s*number\s*=\s*16;/.test(live)
      && /const\s+STREAM_PACE_MAX_FRAMES:\s*number\s*=\s*4;/.test(live)
      && /const\s+STREAM_PACE_IMMEDIATE_CHARS:\s*number\s*=\s*8;/.test(live)
      && /const\s+STREAM_PACE_LONG_BACKFILL:\s*number\s*=\s*192;/.test(live);
    const pacedBody = live.includes('if (this.liveBody !== body) {')
      && live.includes('if (this.applyStreamBody(body, priorTarget, attemptChanged)) {')
      && /private\s+applyStreamBody\(nextBody:\s*string,\s*priorTarget:\s*string,\s*attemptChanged:\s*boolean\):\s*boolean\s*\{/.test(live)
      && live.includes('this.liveBody = nextBody;')
      && live.includes('return this.advancePaceFrame();')
      && /private\s+advancePaceFrame\(\):\s*boolean\s*\{/.test(live)
      && live.includes('const cut: number = this.safeStreamCut(target, current.length, current.length + stepRaw);')
      && live.includes('this.liveBody = target.substring(0, cut);')
      && live.includes('this.paceFramesLeft = STREAM_PACE_MAX_FRAMES;')
      && live.includes('this.paceFramesLeft = frames - 1;')
      && live.includes('this.schedulePaceTimer();')
      && /private\s+schedulePaceTimer\(\):\s*void\s*\{\s*if\s*\(this\.paceTimer\s*>=\s*0\)\s*\{\s*return;\s*\}/.test(live)
      && /this\.paceTimer = setTimeout\(\(\):\s*void\s*=>\s*\{[\s\S]*?if\s*\(token !== this\.paceToken \|\| !this\.visible\)\s*\{\s*return;\s*\}[\s\S]*?if\s*\(this\.advancePaceFrame\(\)\)\s*\{[\s\S]*?this\.onGrow\(\);[\s\S]*?\},\s*STREAM_PACE_FRAME_MS\);/.test(live)
      && /private\s+cancelPacing\(\):\s*void\s*\{[\s\S]*?this\.paceToken\+\+;[\s\S]*?clearTimeout\(this\.paceTimer\);[\s\S]*?this\.paceTimer = -1;[\s\S]*?this\.paceFramesLeft = 0;/.test(live)
      && live.includes('this.clearGraceTimer();\n    this.cancelPacing();')
      && live.includes('private convergePacedBody(): boolean {')
      && /private\s+convergePacedBody\(\):\s*boolean\s*\{[\s\S]*?this\.cancelPacing\(\);[\s\S]*?const target:\s*string = this\.pendingBody;[\s\S]*?this\.liveBody = target;/.test(live)
      && live.includes('if (this.convergePacedBody()) {');
    const streamingLive = /@State\s+private\s+liveBody:\s*string\s*=\s*'';/.test(live)
      && /@State\s+private\s+liveReasoning:\s*string\s*=\s*'';/.test(live)
      && /@State\s+private\s+hasReasoning:\s*boolean\s*=\s*false;/.test(live)
      && paceConstants
      && pacedBody
      && live.includes('this.liveReasoning = reasoning;')
      && live.includes('this.onGrow();')
      && live.includes('if (!this.visible) {\n      return;\n    }')
      && /if\s*\(\s*this\.showsLive\(\)\s*\)\s*\{/.test(live)
      && /MarkdownView\(\{[\s\S]*?text:\s*this\.liveBody,[\s\S]*?streaming:\s*true,/.test(live)
      && /if\s*\(this\.liveBody\.length\s*>\s*0\)\s*\{/.test(live)
      && live.includes('Text(this.liveReasoning)')
      && /private\s+showsLive\(\):\s*boolean\s*\{[\s\S]*?if\s*\(!this\.visible\)\s*\{\s*return\s+false;\s*\}[\s\S]*?this\.liveBody\.length === 0 && !this\.hasReasoning/.test(live);
    const handoff = /@Prop\s+@Watch\('onDurableChanged'\)\s+private\s+durableBody:\s*string\s*=\s*'';/.test(live)
      && /@Prop\s+@Watch\('onDurableChanged'\)\s+private\s+durableReasoning:\s*string\s*=\s*'';/.test(live)
      && /private\s+officialCoversLive\([^)]*\):\s*boolean\s*\{/.test(live)
      && live.includes('if (this.officialCoversLive()) {')
      && live.includes('this.scheduleGraceClear();')
      && live.includes('const LIVE_HANDOFF_GRACE_MS: number = 400;')
      && live.includes('this.durableBody === this.baselineDurableBody')
      && live.includes('this.durableReasoning === this.baselineDurableReasoning');
    const helpersWired = shellCode.includes('private liveDurableTailBody(): string {')
      && shellCode.includes('private liveDurableTailReasoning(): string {')
      && shellCode.includes('private detailTailAtViewportEnd(): boolean {')
      && shellCode.includes('private onLiveAssistantGrow(): void {')
      && compactShell.includes("if(entries[i].role==='user'||entries[i].role==='goalTrigger'){return'';}")
      && compactShell.includes("if(entries[i].role==='assistant'){returnentries[i].body;}")
      && compactShell.includes("if(entries[i].role==='assistant'){returnentries[i].reasoning;}")
      && compactShell.includes('if(!this.detailOpen||!this.active||!this.appForegroundActive){return;}')
      && compactShell.includes('if(!this.detailAtBottom||this.detailScrolling||this.historyTouch){return;}')
      && compactShell.includes('if(!this.detailTailAtViewportEnd()){return;}')
      && compactShell.includes('this.scrollConversationToBottom(true);')
      && compactShell.includes('this.detailScroller.getItemRect(total)')
      && compactShell.includes('rect.y+rect.height<=this.detailListViewport+2');
    const liveMethods = new Map();
    for (const [body, name] of live.matchAll(/^  (?:private )?(?:async )?(\w+)\([^\n]*\)[^{}\n]*\{[\s\S]*?^  \}/gm)) {
      liveMethods.set(name, body.replace(/\s+/g, ''));
    }
    const liveMethod = name => liveMethods.get(name) ?? '';
    const collapse = liveMethod('collapseReasonPreview');
    const finishCollapse = liveMethod('finishReasonCollapse');
    const cancelCollapse = liveMethod('cancelReasonCollapse');
    const previewHeight = liveMethod('reasonPreviewHeight');
    const previewOpacity = liveMethod('reasonPreviewOpacity');
    const toggleReasoning = liveMethod('toggleReasoning');
    const onLiveView = liveMethod('onLiveView');
    const stopWatch = liveMethod('stopWatch');
    const resetLiveState = liveMethod('resetLiveState');
    const collapseAnimation = /const\s+REASON_COLLAPSE_MS:\s*number\s*=\s*240;/.test(live)
      && /@State\s+private\s+reasonCollapseActive:\s*boolean\s*=\s*false;/.test(live)
      && /@State\s+private\s+reasonCollapseScale:\s*number\s*=\s*1;/.test(live)
      && collapse.includes('if(!this.liveReasonOpen){return;}')
      && collapse.includes('this.liveReasonOpen=false;this.liveReasonFull=false;this.liveReasonFollow=true;this.cancelReasonCollapse();')
      && collapse.includes('if(this.liveReasoning.length===0){return;}')
      && collapse.includes('this.reasonCollapseActive=true;this.reasonCollapseScale=1;')
      && collapse.includes('consttoken:number=++this.reasonCollapseToken;')
      && collapse.includes('ui.animateTo({duration:REASON_COLLAPSE_MS,curve:Curve.EaseOut,onFinish:():void=>{this.finishReasonCollapse(token);}},():void=>{this.reasonCollapseScale=0;})')
      && finishCollapse.includes('if(token!==this.reasonCollapseToken||!this.reasonCollapseActive){return;}')
      && finishCollapse.includes('this.reasonCollapseActive=false;this.reasonCollapseScale=1;')
      && finishCollapse.includes("if(!this.liveReasonOpen&&this.liveReasoning.length>0){this.liveReasoning='';}")
      && cancelCollapse.includes('this.reasonCollapseToken++;')
      && cancelCollapse.includes('this.reasonCollapseActive=false;')
      && cancelCollapse.includes('this.reasonCollapseScale=1;')
      && previewHeight.includes('if(!this.reasonCollapseActive){returnbase;}returnbase*this.reasonPreviewOpacity();')
      && previewOpacity.includes('if(!this.reasonCollapseActive){return1;}')
      && previewOpacity.includes('if(scale<=0){return0;}')
      && onLiveView.includes('if(this.hasReasoning===true){this.reasoningActive=false;this.reasoningAutoCollapsed=true;if(this.liveReasonOpen){this.collapseReasonPreview();}}')
      && onLiveView.includes('constbodyBegan:boolean=hadReasoning&&reasoningPresence&&previousBodyLength===0&&body.length>0&&!this.reasoningAutoCollapsed;')
      && onLiveView.includes('if(collapseAfterBody){this.collapseReasonPreview();}')
      && onLiveView.indexOf('if(collapseAfterBody){this.collapseReasonPreview();}') > onLiveView.indexOf('this.applyStreamBody(body,priorTarget,attemptChanged)')
      && onLiveView.includes('if(activeChanged&&!active&&!this.reasoningAutoCollapsed){this.reasoningAutoCollapsed=true;if(this.liveReasonOpen){this.collapseReasonPreview();')
      && stopWatch.includes('this.cancelReasonCollapse();')
      && resetLiveState.includes('this.cancelReasonCollapse();')
      && !collapse.includes('liveBody')
      && live.includes('if (this.liveReasonOpen || this.reasonCollapseActive) {')
      && live.includes('.height(this.reasonPreviewHeight())')
      && live.includes('.opacity(this.reasonPreviewOpacity())');
    const externalReasoning = /onOpenReasoning:\s*\(text: string, session: string, hostKey: string\) => void =\s*\(_text: string, _session: string, _hostKey: string\): void => \{\};/.test(live)
      && live.includes('.onClick((): void => { this.toggleReasoning(); })')
      && toggleReasoning.includes("if(!this.reasoningActive){constfull:string=this.latestReasoning;if(full.length>0){this.onOpenReasoning(full,this.sessionId,this.hostKey);}return;}")
      && toggleReasoning.includes('constnext:boolean=!this.liveReasonOpen;')
      && toggleReasoning.includes("this.liveReasonOpen=next;this.liveReasonFull=next;this.liveReasoning=next?this.latestReasoning:'';")
      && !toggleReasoning.slice(0, toggleReasoning.indexOf('constnext:boolean=!this.liveReasonOpen;')).includes('liveReasonOpen=')
      && !toggleReasoning.includes('this.liveBody') && !toggleReasoning.includes('entry.body')
      && !/writeFile|writePreferences|putPreferences|savePreferences|AppStorage|Preferences|console\./.test(toggleReasoning);
    const previewPreserved = /const\s+REASON_VIEWPORT_LINES:\s*number\s*=\s*4;/.test(live)
      && /private\s+reasoningFontSize\(\):\s*number\s*\{\s*const size:\s*number = this\.bodySize - 3;\s*return size < 11 \? 11 : size;\s*\}/.test(live)
      && live.includes('return this.reasoningFontSize() + 6;')
      && live.includes('return this.reasoningLineHeight() * REASON_VIEWPORT_LINES + 6;')
      && compactLive.includes('Scroll(this.reasonScroller){Text(this.liveReasoning)')
      && compactLive.includes('.fontFamily(this.bodyFamily).fontSize(this.reasoningFontSize()).lineHeight(this.reasoningLineHeight())')
      && compactLive.includes('.copyOption(CopyOptions.LocalDevice)')
      && compactLive.includes('.constraintSize({maxHeight:this.reasoningViewportHeight()})')
      && compactLive.includes('.nestedScroll({scrollForward:NestedScrollMode.SELF_FIRST,scrollBackward:NestedScrollMode.SELF_FIRST})')
      && compactLive.includes('.onScroll((_xOffset:number,_yOffset:number):void=>{this.onReasoningScroll();})')
      && compactLive.includes('.onAreaChange((_oldArea:Area,_newArea:Area):void=>{this.onReasoningAreaChanged();})')
      && /private\s+onReasoningScroll\(\):\s*void\s*\{[\s\S]*?const atBottom:\s*boolean = this\.reasoningAtBottom\(\);[\s\S]*?this\.liveReasonFollow = atBottom;/.test(live)
      && live.includes('this.reasonScroller.scrollEdge(Edge.Bottom);');
    return [
      [tailWired, '会话尾部留白占位挂载 MobileLiveAssistant 并保留完整 detailComposerContentHeight() + 12 高度'],
      [componentWired && sessionBound, 'MobileLiveAssistant 独立订阅 Hub 实时视图，绑定当前会话与宿主并随消失释放'],
      [streamingLive, 'MobileLiveAssistant 流式正文与思考随帧局部刷新并复用 MarkdownView 流式渲染'],
      [handoff, 'MobileLiveAssistant 以正式落盘内容交接让位并设宽限清理，避免重复展示'],
      [helpersWired, '手机壳尾部实时占位仅在贴底未手势阅读且尾端在视口内时跟随增长'],
      [collapseAnimation, '思考结束时正在显示的四行预览以原生缓出动画自然收起高度与透明度，正文先落节点且取消清理不残留旧回调'],
      [externalReasoning, '思考结束后点击思考入口经受控 onOpenReasoning 交由外层浮窗展示模型实际完整思考，不原地展开'],
      [previewPreserved, '思考中保留按正文字号派生的四行预览、内部滚动跟随、手势与复制'],
    ];
  };
  const rows = liveChecks(shellSource, liveSource);
  for (const [condition, label] of rows) must(liveExists && condition, label);
  if (process.argv.includes('--self-test') && liveExists && rows.every(([ok]) => ok)) {
    const detect = (nextShell, nextLive, label) => {
      const after = liveChecks(nextShell, nextLive);
      must(after.some(([ok], index) => rows[index][0] && !ok), label);
    };
    let candidate = liveSource.replace('this.hub.watchLiveAssistant((view: LiveAssistantView | undefined): void => {', '((view: LiveAssistantView | undefined): void => {');
    if (candidate !== liveSource) detect(shellSource, candidate, '检出 MobileLiveAssistant 未订阅实时视图');
    candidate = liveSource.replace('if (view.sessionId !== this.sessionId) {', 'if (false) {');
    if (candidate !== liveSource) detect(shellSource, candidate, '检出 MobileLiveAssistant 会话过滤缺失');
    candidate = liveSource.replace('streaming: true,', 'streaming: false,');
    if (candidate !== liveSource) detect(shellSource, candidate, '检出 MobileLiveAssistant 关闭流式渲染');
    candidate = liveSource.replace('if (this.applyStreamBody(body, priorTarget, attemptChanged)) {', 'if (false) {');
    if (candidate !== liveSource) detect(shellSource, candidate, '检出 MobileLiveAssistant 流式正文不刷新');
    candidate = liveSource.replaceAll('this.schedulePaceTimer();', '');
    if (candidate !== liveSource) detect(shellSource, candidate, '检出 MobileLiveAssistant 逐帧推进链断裂');
    candidate = liveSource.replace('const STREAM_PACE_MAX_FRAMES: number = 4;', 'const STREAM_PACE_MAX_FRAMES: number = 400;');
    if (candidate !== liveSource) detect(shellSource, candidate, '检出 MobileLiveAssistant 逐帧推进预算失界');
    candidate = liveSource.replace('clearTimeout(this.paceTimer);', '');
    if (candidate !== liveSource) detect(shellSource, candidate, '检出 MobileLiveAssistant 逐帧链定时器未释放');
    candidate = liveSource.replace('if (this.convergePacedBody()) {', 'if (false) {');
    if (candidate !== liveSource) detect(shellSource, candidate, '检出 MobileLiveAssistant 结束未收敛完整正文');
    candidate = liveSource.replace('this.liveReasoning = reasoning;', "this.liveReasoning = '';");
    if (candidate !== liveSource) detect(shellSource, candidate, '检出 MobileLiveAssistant 流式思考不刷新');
    candidate = liveSource.replaceAll('this.onGrow();', '');
    if (candidate !== liveSource) detect(shellSource, candidate, '检出 MobileLiveAssistant 增长回调丢失');
    candidate = liveSource.replace('this.disposeWatch = this.hub.watchLiveAssistant(', 'this.hub.watchLiveAssistant(');
    if (candidate !== liveSource) detect(shellSource, candidate, '检出 MobileLiveAssistant 订阅释放句柄丢失');
    candidate = liveSource.replace('clearTimeout(this.graceTimer);', '');
    if (candidate !== liveSource) detect(shellSource, candidate, '检出 MobileLiveAssistant 宽限清理定时器未释放');
    candidate = liveSource.replace('  aboutToDisappear(): void {\n    this.stopWatch(true);\n  }', '  aboutToDisappear(): void {\n    this.stopWatch(false);\n  }');
    if (candidate !== liveSource) detect(shellSource, candidate, '检出 MobileLiveAssistant 离场未清理流式状态');
    candidate = liveSource.replace('this.durableBody === this.baselineDurableBody', 'false');
    if (candidate !== liveSource) detect(shellSource, candidate, '检出 MobileLiveAssistant 重复回复基线保护丢失');
    candidate = shellSource.replace('MobileLiveAssistant({', 'Column({');
    if (candidate !== shellSource) detect(candidate, liveSource, '检出尾部实时助手未挂载');
    candidate = shellSource.replace('                hub: this.hub,\n                sessionId: this.snap.selectedSessionId,', "                hub: this.hub,\n                sessionId: '',");
    if (candidate !== shellSource) detect(candidate, liveSource, '检出尾部实时助手未绑定当前会话');
    candidate = shellSource.replace('visible: this.active && this.appForegroundActive && this.detailOpen,', 'visible: false,');
    if (candidate !== shellSource) detect(candidate, liveSource, '检出尾部实时助手脱离可见态');
    candidate = shellSource.replace('onGrow: this.liveAssistantGrow', 'onGrow: (): void => {}');
    if (candidate !== shellSource) detect(candidate, liveSource, '检出尾部实时助手增长回调未接线');
    candidate = shellSource.replace('.height(this.detailComposerContentHeight() + 12)', '.height(this.detailComposerContentHeight())');
    if (candidate !== shellSource) detect(candidate, liveSource, '检出尾部占位高度被缩短');
    candidate = shellSource.replace('durableBody: this.liveDurableTailBody(),', "durableBody: '',");
    if (candidate !== shellSource) detect(candidate, liveSource, '检出尾部实时占位未接收正式落盘正文');
    candidate = shellSource.replace('durableReasoning: this.liveDurableTailReasoning(),', "durableReasoning: '',");
    if (candidate !== shellSource) detect(candidate, liveSource, '检出尾部实时占位未接收正式落盘思考');
    candidate = shellSource.replace('if (!this.detailTailAtViewportEnd()) {', 'if (false) {');
    if (candidate !== shellSource) detect(candidate, liveSource, '检出尾部实时占位丢失尾端贴底复核');
    candidate = liveSource.replace('const REASON_COLLAPSE_MS: number = 240;', 'const REASON_COLLAPSE_MS: number = 0;');
    if (candidate !== liveSource) detect(shellSource, candidate, '检出思考收起动画时长归零');
    candidate = liveSource.replace('curve: Curve.EaseOut,', 'curve: Curve.Linear,');
    if (candidate !== liveSource) detect(shellSource, candidate, '检出思考收起动画非缓出曲线');
    candidate = liveSource.replace('this.reasonCollapseActive = true;\n    this.reasonCollapseScale = 1;', 'this.reasonCollapseActive = false;\n    this.reasonCollapseScale = 1;');
    if (candidate !== liveSource) detect(shellSource, candidate, '检出思考收起动画未启动');
    candidate = liveSource.replace('this.finishReasonCollapse(token);', 'this.finishReasonCollapse(token + 1);');
    if (candidate !== liveSource) detect(shellSource, candidate, '检出思考收起结束回调令牌错配');
    candidate = liveSource.replace('if (token !== this.reasonCollapseToken || !this.reasonCollapseActive) {', 'if (false) {');
    if (candidate !== liveSource) detect(shellSource, candidate, '检出思考收起旧回调未拦截');
    candidate = liveSource.replace('if (!this.liveReasonOpen && this.liveReasoning.length > 0) {\n      this.liveReasoning = \'\';\n    }', 'if (false) {\n      this.liveReasoning = \'\';\n    }');
    if (candidate !== liveSource) detect(shellSource, candidate, '检出思考收起结束未清理预览文本');
    candidate = liveSource.replace('if (this.liveReasonOpen || this.reasonCollapseActive) {', 'if (this.liveReasonOpen) {');
    if (candidate !== liveSource) detect(shellSource, candidate, '检出思考收起动画节点提前卸载');
    candidate = liveSource.replace('.height(this.reasonPreviewHeight())', '.height(this.reasoningViewportHeight())');
    if (candidate !== liveSource) detect(shellSource, candidate, '检出思考预览高度不随动画收起');
    candidate = liveSource.replace('.opacity(this.reasonPreviewOpacity())', '.opacity(1)');
    if (candidate !== liveSource) detect(shellSource, candidate, '检出思考预览透明度不随动画收起');
    candidate = liveSource.replace('      if (this.hasReasoning === true) {\n        this.reasoningActive = false;\n        this.reasoningAutoCollapsed = true;\n        if (this.liveReasonOpen) {\n          this.collapseReasonPreview();\n        }\n      }',
      '      if (this.hasReasoning === true) {\n        this.reasoningActive = false;\n        this.reasoningAutoCollapsed = true;\n        if (this.liveReasonOpen) {\n          this.liveReasoning = \'\';\n        }\n      }');
    if (candidate !== liveSource) detect(shellSource, candidate, '检出思考流结束未触发收起动画');
    candidate = liveSource.replace('if (collapseAfterBody) {\n        this.collapseReasonPreview();\n      }', 'if (collapseAfterBody) {\n        this.liveReasoning = \'\';\n      }');
    if (candidate !== liveSource) detect(shellSource, candidate, '检出正文开始未触发思考预览收起动画');
    candidate = liveSource.replace('this.watching = false;\n    this.cancelReasonCollapse();', 'this.watching = false;');
    if (candidate !== liveSource) detect(shellSource, candidate, '检出离场未取消思考收起动画');
    candidate = liveSource.replace('onOpenReasoning: (text: string, session: string, hostKey: string) => void =\n    (_text: string, _session: string, _hostKey: string): void => {};',
      'onOpenReasoning: (text: string, session: string, hostKey: string) => void = (): void => {};');
    if (candidate !== liveSource) detect(shellSource, candidate, '检出 onOpenReasoning 默认空函数接口漂移');
    candidate = liveSource.replace('if (!this.reasoningActive) {\n      // 思考已结束', 'if (false) {\n      // 思考已结束');
    if (candidate !== liveSource) detect(shellSource, candidate, '检出思考结束后仍原地展开');
    candidate = liveSource.replace('this.onOpenReasoning(full, this.sessionId, this.hostKey);', "this.onOpenReasoning(full, this.sessionId, '');");
    if (candidate !== liveSource) detect(shellSource, candidate, '检出思考浮窗回调未携带宿主代际');
    candidate = liveSource.replace('this.onOpenReasoning(full, this.sessionId, this.hostKey);', "this.onOpenReasoning('', this.sessionId, this.hostKey);");
    if (candidate !== liveSource) detect(shellSource, candidate, '检出思考浮窗未传模型实际思考文本');
    candidate = liveSource.replace('const REASON_VIEWPORT_LINES: number = 4;', 'const REASON_VIEWPORT_LINES: number = 3;');
    if (candidate !== liveSource) detect(shellSource, candidate, '检出思考预览四行约束丢失');
    candidate = liveSource.replace('.fontSize(this.reasoningFontSize())', '.fontSize(14)');
    if (candidate !== liveSource) detect(shellSource, candidate, '检出思考预览不随正文字号派生');
    candidate = liveSource.replace('scrollBackward: NestedScrollMode.SELF_FIRST', 'scrollBackward: NestedScrollMode.SELF_ONLY');
    if (candidate !== liveSource) detect(shellSource, candidate, '检出思考预览嵌套滚动手势回归');
    candidate = liveSource.replace('this.onReasoningScroll();', '');
    if (candidate !== liveSource) detect(shellSource, candidate, '检出思考预览滚动跟随接线丢失');
    candidate = shellSource.replace('onOpenReasoning: this.liveReasoningOpen', 'onOpenReasoning: (_text: string, _session: string, _hostKey: string): void => {}');
    if (candidate !== shellSource) detect(candidate, liveSource, '检出尾部实时思考未接外层浮窗');
    candidate = shellSource.replace('(text: string, session: string, hostKey: string): void => { this.openReasoningPreview(text, session, hostKey); };', '(): void => {};');
    if (candidate !== shellSource) detect(candidate, liveSource, '检出实时思考外层浮窗桥接丢失');
  }
}

if (problems.length === 0) {
  console.log(`# 门禁：手机鸿蒙原生移动 UI\nPASS ${passed.length} 项：风格/默认策略、原生壳、热切换、主机切换、代理路径前缀与 Origin 兼容。`);
  process.exit(0);
}
console.error(`# 门禁：手机鸿蒙原生移动 UI\n❌ ${problems.length} 项缺失：`);
for (const p of problems) console.error(`   - ${p}`);
process.exit(1);
