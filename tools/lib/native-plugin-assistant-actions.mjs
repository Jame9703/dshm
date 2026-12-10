import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

/**
 * 原生助手消息操作面（mode `assistant-actions`）的最小构建垫片。
 *
 * ── 真实链路（不新注册槽位、不重写插件）────────────────────────────────
 *
 *   ChatView
 *     → renderSlot(`conversation.chat.flow`, { entries })
 *       → ChatNodeSeat（data-chat-node-key / data-chat-flow-kind / data-chat-turn）
 *         → stock TurnTailNodeView
 *           → renderSlot(`conversation.chat.assistant-actions`, { messageId })
 *
 * 本文件只改一份钉住的编译产物
 * `@deepseek-ai/dsh-client-ui-chat/lib/client.js`，三处窄锚点：
 *
 *   ① ChatView 前插一枚**模块级纯函数** `__dshmNativeAssistantSelection`：
 *      只读 `locations.getTurn(turn)`、`nodes`、`order`，返回
 *      `{state, entries, needsOlder, firstSeq, lastSeq}`，不调用 React、不写 DOM。
 *      另有两枚纯函数：`__dshmNativeAssistantActionsStatus`（调用伴生侧声明的全局状态
 *      协议）与 `__dshmNativeAssistantActionsError`（把选择结果映射成协议错误串）。
 *
 *   ② ChatView 的 entries 定义处插入**无条件** `useChat`、`useSession`、一次 `useMemo`
 *      与两枚 `useEffect`（Rules of Hooks：hook 调用本身不按模式分支，模式门只在 selector /
 *      回调内部）：
 *        · `useChat` selector 只在 mode 精确为 `assistant-actions`、页面会话 id 与注入会话
 *          逐字相等、目标对象形状合法时返回快照本身（不构造新对象）；其它 mode 返回 null；
 *          纯函数在稳定的 `dshmSnapshot` 上用**无条件** `useMemo` 计算；
 *        · `useSession` selector 同样只在 mode 与注入会话逐字匹配时返回会话对象；
 *          翻页门读会话自身的 `openState` / `hasMore` / `loadingOlder`，
 *          不再依赖推断的 ChatNode `firstSeq`，也不再把 `needsOlder` 当前置条件；
 *        · `entries` 在目标可信时**只给一条** `{kind:'node', key}`，不构建其它 chat 行；
 *        · `turnNavigationItems` 在同一模式清空，并改用模块级常量空数组，
 *          避免长会话每次都派生出新的空值身份；`railItems` 的 `useMemo` **无条件保留**，
 *          仅回调与依赖加 `dshmAssistant!==null` 布尔门，绝不条件式跳过 hook；
 *        · 原版 `loadThrough(seq)` 只在注入会话 `openState==='open'` 且 `hasMore` 为真且
 *          `loadingOlder` 为假时，每 mount 至多调用**一次**；一次调用不等于常数开销；
 *          会话到头仍缺目标、或缺页读取后新快照仍缺 → `assistant-actions-stale`；
 *          历史加载失败 → `assistant-actions-history-failed`（优先）。
 *
 *   ③ stock TurnTailNodeView 的唯一签名锚点先解构标准 props 里的 `sessionId`，
 *      再在 closing 空值守卫**之前**插入单模式分支：仅当页面会话与注入会话逐字相等、
 *      `data.closing.finalNode.messageId` 命中目标时，返回
 *      `<div data-dshm-native-assistant-actions={messageId}
 *        data-dshm-assistant-session-id={sessionId}>{renderSlot(
 *        `conversation.chat.assistant-actions`, { messageId })}</div>`。
 *      `data-dshm-native-assistant-actions` 是真实目标的正向证据；
 *      `data-dshm-assistant-session-id` 是目标会话的正向证据；slot 内容为空由
 *      伴生侧自行判定（本垫片不伪造 `assistant-actions-empty`）。
 *
 * ── 状态协议 ─────────────────────────────────────────────────────────────
 *
 * 伴生侧（`dshm-native-plugin-surface`）**唯一声明**
 * `globalThis.__DSHM_NATIVE_ASSISTANT_ACTIONS_STATUS__(sessionId, messageId, error)`；
 * 本文件只调用，不定义、不注册、不覆盖。`error` 为空串表示「还不是失败结论」；
 * `assistant-actions-stale` / `assistant-actions-history-failed` 由原生侧的失败卡消费。
 *
 * ── 已知限制（不要当成已验证事实）──────────────────────────────────────
 *
 * · 历史翻页的**循环次数 / 总开销**是独立待测项：本文件只保证「会话 open 之后
 *   每 mount 至多一次 `loadThrough(seq)`」，不声称它常数时间完成，也不保证一次就覆盖目标。
 * · 常规模式只多一次 `useChat`、一次 `useSession` 订阅（两个 selector 都立即返回 null）、
 *   一次 `useMemo`（依赖稳定的 `null`）与三个模块级纯函数，
 *   不改任何输出；对性能的影响未在真机量化。
 * · 本文件只清空已核对的 `turnNavigationItems` 与 `railItems`；`turnOutline` 本身
 *   没有逐字锚点，未单独门控。原生页最终只露 `[data-dshm-native-assistant-actions]`
 *   仍需要伴生侧 CSS（另一会话）配合，本垫片不声称已经完成像素级隐藏。
 * · 锚点逐字来自 0.2.3-alpha.3+dshm.28 的编译产物。ChatView 的函数签名、
 *   entries 行、navigation 行已经核对；TurnTailNodeView 的标准 props 签名与
 *   closing 守卫来自同版本 stock 源码，由 `--self-test` 的 pinned core 分支
 *   对真实唯一锚点复核。锚点不唯一 / 不在所属函数里即 fail-loud，绝不猜。
 *
 * 自检：
 *   node tools/lib/native-plugin-assistant-actions.mjs --self-test
 */

const BT = String.fromCharCode(96); // 编译产物里的模板字符串定界符
const q = (value) => BT + value + BT;

const HELPER_MARKER = '/* DSHM_NATIVE_ASSISTANT_ACTIONS_HELPER */';
const VIEW_MARKER = '/* DSHM_NATIVE_ASSISTANT_ACTIONS_VIEW_HOOK */';
const NAV_MARKER = '/* DSHM_NATIVE_ASSISTANT_ACTIONS_NAV_HOOK */';
const RAIL_MARKER = '/* DSHM_NATIVE_ASSISTANT_ACTIONS_RAIL_HOOK */';
const TAIL_MARKER = '/* DSHM_NATIVE_ASSISTANT_ACTIONS_TAIL_HOOK */';
const TAIL_SESSION_MARKER = '/* DSHM_NATIVE_ASSISTANT_ACTIONS_TAIL_SESSION */';

export const nativePluginAssistantActionsFile =
  'node_modules/@deepseek-ai/dsh-client-ui-chat/lib/client.js';

// ── ① ChatView 定义：整段签名唯一，插在它前面不改变任何函数体字节 ──────────
const CHATVIEW_ANCHOR = 'function ChatView({useSession,useChat,useConversation,useSessions,renderSlot,sessionId,'
  + 'openFile,openExternalLink,resolveFilePath,useContextMenu,loadOlder,consumeOlder,loadThrough,'
  + 'loadImage,inspectCall,inspectRequest,chatScroll,forkAt,usePresentation,useProjection,'
  + 'useInteractionIds,dispatchInteraction,t,fileDrag}){';

// ── ② entries 行：order / groupedEntries / entries 三句必须首尾相接 ────────
const ENTRIES_HEAD = 'const order=useChat(s=>s.order);'
  + `const groupedEntries=useConversation(snapshot=>snapshot.views.grouped(${q('chat')})?.entries);`
  + 'const entries=(0,react.useMemo)(()=>groupedEntries??order.map(key=>({kind:'
  + q('node') + ',key})),[groupedEntries,order]);';

// ── ② navigation 行：只改这一句，其它导航/轨道代码不动 ─────────────────────
const NAV_ANCHOR = 'const turnNavigationItems=useChat(s=>s.navigation.items());';

// ── ② rail 行：useMemo 无条件保留，仅回调与依赖加同一布尔门 ────────────────
const RAIL_ANCHOR = 'const railItems=(0,react.useMemo)('
  + '()=>mergeTurnRailItems(turnNavigationItems,turnOutline),[turnNavigationItems,turnOutline]);';
const RAIL_PATCHED = RAIL_MARKER
  + 'const railItems=(0,react.useMemo)('
  + '()=>dshmAssistant!==null?[]:mergeTurnRailItems(turnNavigationItems,turnOutline),'
  + '[turnNavigationItems,turnOutline,dshmAssistant!==null]);';

// ── ③ TurnTailNodeView 唯一签名：把标准 props 里的 sessionId 解构出来 ──────
const TURNTAIL_PROPS = '{node,openFile,forkAt,renderSlot,t,useAccess,useChat,usePerformanceUsage}';
const TURNTAIL_SIGNATURE_ANCHOR = `function TurnTailNodeView(${TURNTAIL_PROPS}){`;
const TURNTAIL_SESSION_PATCHED = TAIL_SESSION_MARKER
  + 'function TurnTailNodeView({node,openFile,forkAt,renderSlot,t,useAccess,useChat,usePerformanceUsage,sessionId}){';

// ── ③ TurnTailNodeView 的 closing 空值守卫：插在它之前 = 所有 hook 之后 ────
const TURNTAIL_GUARD_ANCHOR = 'if(closing===null)return tail===null?null:';

// ── 纯函数（模块级、无 React、无 DOM）──────────────────────────────────────
const HELPER_BODY = 'function __dshmNativeAssistantSelection(snapshot,target){'
  + 'const result={state:' + q('pending') + ',target,entries:[],needsOlder:false,'
  + 'firstSeq:void 0,lastSeq:void 0,valid:false,reason:' + q('') + '};'
  + 'if(!target||typeof target!==' + q('object') + ')return result;'
  + 'if(typeof target.messageId!==' + q('string') + '||target.messageId.length===0'
  + '||typeof target.turn!==' + q('number') + '||target.turn<0||Math.floor(target.turn)!==target.turn'
  + '||typeof target.seq!==' + q('number') + '||target.seq<0||Math.floor(target.seq)!==target.seq)return result;'
  + 'if(!snapshot||!snapshot.locations||typeof snapshot.locations.getTurn!==' + q('function') + ')return result;'
  + 'if(!snapshot.nodes||typeof snapshot.nodes.get!==' + q('function') + ')return result;'
  + 'result.valid=true;'
  + 'let keys;'
  + 'try{keys=snapshot.locations.getTurn(target.turn)}catch(_dshm){return result}'
  + 'const order=Array.isArray(snapshot.order)?snapshot.order:[];'
  + 'const firstNode=order.length>0?snapshot.nodes.get(order[0]):void 0;'
  + 'const lastNode=order.length>0?snapshot.nodes.get(order[order.length-1]):void 0;'
  + 'if(firstNode&&typeof firstNode.anchorSeq===' + q('number') + ')result.firstSeq=firstNode.anchorSeq;'
  + 'if(lastNode&&typeof lastNode.anchorSeq===' + q('number') + ')result.lastSeq=lastNode.anchorSeq;'
  + 'if(!Array.isArray(keys))return result;'
  + 'const tails=[];'
  + 'for(const key of keys){const node=snapshot.nodes.get(key);'
  + 'if(node&&node.kind===' + q('turn-tail') + ')tails.push([key,node])}'
  + 'if(tails.length>1)return{...result,state:' + q('stale') + ',reason:' + q('tail') + '};'
  + 'if(tails.length===1){'
  + 'const tailKey=tails[0][0];const node=tails[0][1];const data=node.data??{};'
  + 'const closing=data.closing??null;const finalNode=closing===null?void 0:closing.finalNode;'
  + 'const nodeSeq=typeof data.seq===' + q('number') + '?data.seq:void 0;'
  + 'const endSeq=finalNode&&typeof finalNode.seq===' + q('number') + '?finalNode.seq:void 0;'
  + 'if(finalNode&&finalNode.messageId===target.messageId'
  + '&&(nodeSeq===target.seq||endSeq===target.seq))'
  + 'return{...result,state:' + q('ok') + ',entries:[{kind:' + q('node') + ',key:tailKey}],tailKey};'
  + 'return{...result,state:' + q('stale') + ',reason:' + q('tail') + '};'
  + '}'
  + 'if(result.firstSeq!==void 0&&target.seq<result.firstSeq)'
  + 'return{...result,state:' + q('pending') + ',needsOlder:true};'
  + 'if(result.firstSeq!==void 0&&result.lastSeq!==void 0'
  + '&&target.seq>=result.firstSeq&&target.seq<=result.lastSeq)'
  + 'return{...result,state:' + q('stale') + ',reason:' + q('window') + '};'
  + 'return result;'
  + '}';

const STATUS_BODY = 'function __dshmNativeAssistantActionsStatus(sessionId,messageId,error){'
  + 'try{const report=globalThis.__DSHM_NATIVE_ASSISTANT_ACTIONS_STATUS__;'
  + 'if(typeof report===' + q('function') + ')report(sessionId,messageId,error)}catch(_dshm){}}';

const ERROR_BODY = 'function __dshmNativeAssistantActionsError(selection,history,confirmed){'
  + 'if(!selection||selection.valid!==true)return' + q('') + ';'
  + 'if(history&&history.failed===true)return' + q('assistant-actions-history-failed') + ';'
  + 'if(selection.reason===' + q('tail') + ')return' + q('assistant-actions-stale') + ';'
  + 'if(confirmed!==true)return' + q('') + ';'
  + 'if(selection.state!==' + q('ok') + ')return' + q('assistant-actions-stale') + ';'
  + 'return' + q('') + ';'
  + '}';

const MODE_BODY = 'function __dshmNativeAssistantSurfaceMode(){'
  + 'const mode=globalThis.__DSHM_NATIVE_PLUGIN_SURFACE_MODE__;'
  + 'return mode===' + q('assistant-actions') + '||mode===' + q('action-card') + '?mode:null}';

const EMPTY_NAV_BODY = 'const __DSHM_NATIVE_ASSISTANT_EMPTY_NAV=[];';
const HELPER_BLOCK = HELPER_MARKER + MODE_BODY + HELPER_BODY + STATUS_BODY + ERROR_BODY + EMPTY_NAV_BODY;
// 上一版（只有 assistant-actions、尚无 action-card）的 helper：标记之后直接是选择/状态/错误体。
const HELPER_LEGACY_REST = HELPER_BODY + STATUS_BODY + ERROR_BODY + EMPTY_NAV_BODY;
const HELPER_LEGACY = HELPER_MARKER + HELPER_LEGACY_REST;
const SURFACE_MODE_GLOBAL = 'globalThis.__DSHM_NATIVE_PLUGIN_SURFACE_MODE__';
const VIEW_MODE_CHECK = 'if(__dshmNativeAssistantSurfaceMode()===null)return null;';
const LEGACY_VIEW_MODE_CHECK = 'if(' + SURFACE_MODE_GLOBAL + '!==' + q('assistant-actions') + ')return null;';

// 无条件 hook：模式门只在 selector / 回调内部；两个 effect 只依赖本组件已有变量。
const VIEW_HOOK = VIEW_MARKER
  + 'const dshmSnapshot=useChat(snapshot=>{'
  + 'if(__dshmNativeAssistantSurfaceMode()===null)return null;'
  + 'const target=globalThis.__DSHM_NATIVE_PLUGIN_ASSISTANT_TARGET__;'
  + 'if(!target||typeof target!==' + q('object') + ')return null;'
  + 'if(typeof sessionId!==' + q('string') + '||sessionId.length===0'
  + '||sessionId!==globalThis.__DSHM_NATIVE_PLUGIN_SURFACE_SESSION_ID__)return null;'
  + 'return snapshot});'
  + 'const dshmSession=useSession(s=>{'
  + 'if(__dshmNativeAssistantSurfaceMode()===null)return null;'
  + 'if(typeof sessionId!==' + q('string') + '||sessionId.length===0'
  + '||sessionId!==globalThis.__DSHM_NATIVE_PLUGIN_SURFACE_SESSION_ID__)return null;'
  + 'return s});'
  + 'const dshmAssistant=(0,react.useMemo)('
  + '()=>dshmSnapshot===null?null:__dshmNativeAssistantSelection(dshmSnapshot,'
  + 'globalThis.__DSHM_NATIVE_PLUGIN_ASSISTANT_TARGET__),'
  + '[dshmSnapshot]);'
  + 'const dshmHistory=(0,react.useRef)({started:false,failed:false,startedAt:null});'
  + 'const dshmOpen=dshmSession!==null&&dshmSession.openState===' + q('open') + ';'
  + 'const dshmExhausted=dshmOpen&&dshmSession.hasMore===false;'
  + 'const dshmStable=dshmOpen&&dshmHistory.current.started===true'
  + '&&dshmSession.loadingOlder!==true'
  + '&&dshmHistory.current.startedAt!==null'
  + '&&dshmHistory.current.startedAt!==dshmSnapshot;'
  + 'const dshmConfirmed=dshmExhausted||dshmStable;'
  + '(0,react.useEffect)(()=>{'
  + 'if(dshmAssistant===null)return;'
  + 'const id=dshmAssistant.target&&typeof dshmAssistant.target.messageId===' + q('string')
  + '?dshmAssistant.target.messageId:' + q('') + ';'
  + '__dshmNativeAssistantActionsStatus(sessionId,id,'
  + '__dshmNativeAssistantActionsError(dshmAssistant,dshmHistory.current,dshmConfirmed))'
  + '},[dshmAssistant,dshmSession,dshmSnapshot,sessionId,dshmConfirmed]);'
  + '(0,react.useEffect)(()=>{'
  + 'if(dshmAssistant===null||dshmAssistant.valid!==true)return;'
  + 'if(dshmAssistant.state!==' + q('pending') + ')return;'
  + 'if(!dshmOpen||dshmSession.hasMore!==true||dshmSession.loadingOlder===true)return;'
  + 'if(dshmHistory.current.started)return;'
  + 'dshmHistory.current.started=true;dshmHistory.current.startedAt=dshmSnapshot;'
  + 'const id=dshmAssistant.target.messageId;'
  + 'const fail=()=>{dshmHistory.current.failed=true;'
  + '__dshmNativeAssistantActionsStatus(sessionId,id,' + q('assistant-actions-history-failed') + ')};'
  + 'try{Promise.resolve(loadThrough(dshmAssistant.target.seq)).then(null,fail)}catch(_dshm){fail()}'
  + '},[dshmAssistant,dshmSession,dshmSnapshot,loadThrough,sessionId]);';

// 上一版 VIEW_HOOK 的唯一差异：两处模式门直接读全局，只认 assistant-actions（无 action-card）。
const LEGACY_VIEW_HOOK = VIEW_HOOK.replaceAll(VIEW_MODE_CHECK, LEGACY_VIEW_MODE_CHECK);

const ENTRIES_TAIL = 'const entries=(0,react.useMemo)('
  + '()=>dshmAssistant!==null?dshmAssistant.entries:'
  + '(groupedEntries??order.map(key=>({kind:' + q('node') + ',key}))),'
  + '[groupedEntries,order,dshmAssistant]);';
const ENTRIES_PATCHED = 'const order=useChat(s=>s.order);'
  + `const groupedEntries=useConversation(snapshot=>snapshot.views.grouped(${q('chat')})?.entries);`
  + VIEW_HOOK
  + ENTRIES_TAIL;

const NAV_PATCHED = NAV_MARKER
  + 'const turnNavigationItems=useChat(s=>dshmAssistant!==null?__DSHM_NATIVE_ASSISTANT_EMPTY_NAV:s.navigation.items());';

// 单模式分支：先过会话门，再只输出原版已绑定的 assistantActions ReactNode 容器。
const TAIL_HOOK = TAIL_MARKER
  + 'const dshmMode=__dshmNativeAssistantSurfaceMode();'
  + 'const dshmTarget=globalThis.__DSHM_NATIVE_PLUGIN_ASSISTANT_TARGET__;'
  + 'if(dshmMode===' + q('action-card')
  + '&&dshmTarget!==null&&typeof dshmTarget===' + q('object')
  + '&&typeof sessionId===' + q('string') + '&&sessionId.length>0'
  + '&&sessionId===globalThis.__DSHM_NATIVE_PLUGIN_SURFACE_SESSION_ID__'
  + '&&data.closing!==null&&data.closing!==void 0'
  + '&&data.closing.finalNode!==null&&data.closing.finalNode!==void 0'
  + '&&data.closing.finalNode.messageId===dshmTarget.messageId'
  + '&&data.turn===dshmTarget.turn'
  + '&&data.seq===dshmTarget.seq){'
  + 'const dshmCardId=globalThis.__DSHM_NATIVE_PLUGIN_ACTION_CARD_ID__;'
  + 'if(typeof dshmCardId!==' + q('string') + '||dshmCardId.length===0)return null;'
  + 'return (0,react_jsx_runtime.jsx)(' + q('section')
  + ',{"data-dshm-native-action-card-turn":dshmCardId,'
  + '"data-dshm-native-plugin-session":sessionId,'
  + 'children:tail})'
  + '}'
  + 'if(dshmMode===' + q('action-card') + ')return null;'
  + 'if(dshmMode===' + q('assistant-actions')
  + '&&dshmTarget!==null&&typeof dshmTarget===' + q('object')
  + '&&typeof sessionId===' + q('string') + '&&sessionId.length>0'
  + '&&sessionId===globalThis.__DSHM_NATIVE_PLUGIN_SURFACE_SESSION_ID__'
  + '&&data.closing!==null&&data.closing!==void 0'
  + '&&data.closing.finalNode!==null&&data.closing.finalNode!==void 0'
  + '&&data.closing.finalNode.messageId===dshmTarget.messageId){'
  + 'const dshmId=data.closing.finalNode.messageId;'
  + 'return (0,react_jsx_runtime.jsx)(' + q('div')
  + ',{"data-dshm-native-assistant-actions":dshmId,'
  + '"data-dshm-assistant-session-id":sessionId,'
  + 'children:renderSlot(' + q('conversation.chat.assistant-actions')
  + ',{messageId:dshmId})})'
  + '}';

// 上一版 tail 注入以「直接读全局模式」开头；没有 action-card 分支。
const LEGACY_TAIL_PREFIXES = [
  TAIL_MARKER + 'const dshmMode=' + SURFACE_MODE_GLOBAL + ';',
  TAIL_MARKER + 'if(' + SURFACE_MODE_GLOBAL + '===' + q('assistant-actions'),
];

function countHits(source, anchor) {
  return source.split(anchor).length - 1;
}

/** 锚点所在的最近一个 `function Name(`；用于证明插入点确实在目标组件里。 */
function enclosingFunction(source, index) {
  const pattern = /function\s+([A-Za-z_$][\w$]*)\s*\(/g;
  const before = source.slice(0, index);
  let match;
  let name = null;
  while ((match = pattern.exec(before)) !== null) name = match[1];
  return name;
}

function patchOnce(source, marker, anchor, replacement, label, owner) {
  if (source.includes(marker)) return source;
  const hits = countHits(source, anchor);
  if (hits !== 1) {
    throw new Error(`[pack-core] Native plugin assistant-actions ${label} anchor changed: hits=${hits}, expected 1`);
  }
  if (owner) {
    const actual = enclosingFunction(source, source.indexOf(anchor));
    if (actual !== owner) {
      throw new Error(`[pack-core] Native plugin assistant-actions ${label} anchor is not inside ${owner} (owner=${actual ?? 'none'})`);
    }
  }
  return source.replace(anchor, () => replacement);
}

/**
 * 已打过标记的暂存树：只做「精确旧片段 → 当前片段」整段替换。
 * 当前片段在场即 no-op；旧片段必须唯一且在所属函数里；两者都不是一律 fail-loud。
 */
function upgradeExact(source, marker, current, legacy, label, owner) {
  const hits = countHits(source, marker);
  if (hits === 0) return null;
  if (hits !== 1) {
    throw new Error(`[pack-core] Native plugin assistant-actions ${label} marker changed: hits=${hits}, expected 1`);
  }
  const markerIndex = source.indexOf(marker);
  if (owner && enclosingFunction(source, markerIndex) !== owner) {
    throw new Error(`[pack-core] Native plugin assistant-actions ${label} marker is not inside ${owner}`);
  }
  const currentHits = countHits(source, current);
  const legacyHits = countHits(source, legacy);
  if (currentHits === 1 && legacyHits === 0) return source;
  if (currentHits === 0 && legacyHits === 1) {
    if (owner && enclosingFunction(source, source.indexOf(legacy)) !== owner) {
      throw new Error(`[pack-core] Native plugin assistant-actions ${label} previous snippet is not inside ${owner}`);
    }
    return source.replace(legacy, () => current);
  }
  throw new Error(`[pack-core] Native plugin assistant-actions ${label} previous snippet changed (current=${currentHits}, legacy=${legacyHits})`);
}

function migrateViewHelper(source) {
  const upgraded = upgradeExact(source, HELPER_MARKER, HELPER_BLOCK, HELPER_LEGACY, 'ChatView helper');
  return upgraded ?? patchOnce(
    source, HELPER_MARKER, CHATVIEW_ANCHOR, HELPER_BLOCK + CHATVIEW_ANCHOR, 'ChatView helper',
  );
}

function migrateViewEntries(source) {
  const upgraded = upgradeExact(
    source, VIEW_MARKER, VIEW_HOOK, LEGACY_VIEW_HOOK, 'ChatView entries', 'ChatView',
  );
  return upgraded ?? patchOnce(
    source, VIEW_MARKER, ENTRIES_HEAD, ENTRIES_PATCHED, 'ChatView entries', 'ChatView',
  );
}

/**
 * 上一版 tail 注入以直接读全局模式开头、只含 assistant-actions、没有 action-card；
 * 精确旧文本未见，保留「标记 → closing 守卫」的紧凑区间校验。
 */
function migrateTailContainer(source) {
  if (countHits(source, TAIL_MARKER) === 0) {
    return patchOnce(
      source, TAIL_MARKER, TURNTAIL_GUARD_ANCHOR, TAIL_HOOK + TURNTAIL_GUARD_ANCHOR,
      'TurnTailNodeView container', 'TurnTailNodeView',
    );
  }
  const markerHits = countHits(source, TAIL_MARKER);
  if (markerHits !== 1) {
    throw new Error(`[pack-core] Native plugin assistant-actions TurnTail marker changed: hits=${markerHits}, expected 1`);
  }
  const markerIndex = source.indexOf(TAIL_MARKER);
  if (enclosingFunction(source, markerIndex) !== 'TurnTailNodeView') {
    throw new Error('[pack-core] Native plugin assistant-actions TurnTail marker is not inside TurnTailNodeView');
  }
  const guardHits = countHits(source, TURNTAIL_GUARD_ANCHOR);
  if (guardHits !== 1) {
    throw new Error(`[pack-core] Native plugin assistant-actions TurnTail closing guard changed: hits=${guardHits}, expected 1`);
  }
  const guardIndex = source.indexOf(TURNTAIL_GUARD_ANCHOR);
  if (guardIndex < markerIndex) {
    throw new Error('[pack-core] Native plugin assistant-actions TurnTail closing guard precedes the marker');
  }
  const span = source.slice(markerIndex, guardIndex);
  if (span === TAIL_HOOK) return source;
  const legacy = LEGACY_TAIL_PREFIXES.some((prefix) => span.startsWith(prefix))
    && countHits(span, 'action-card') === 0
    && countHits(span, q('assistant-actions')) === 1
    && countHits(span, '"data-dshm-native-assistant-actions"') === 1;
  if (!legacy) {
    throw new Error('[pack-core] Native plugin assistant-actions TurnTail previous snippet changed; refusing to replace');
  }
  return source.slice(0, markerIndex) + TAIL_HOOK + source.slice(guardIndex);
}

export function nativePluginAssistantActionsViewSource(source) {
  const withHelper = migrateViewHelper(source);
  const withEntries = migrateViewEntries(withHelper);
  const withNav = patchOnce(
    withEntries,
    NAV_MARKER,
    NAV_ANCHOR,
    NAV_PATCHED,
    'ChatView navigation',
    'ChatView',
  );
  return patchOnce(
    withNav,
    RAIL_MARKER,
    RAIL_ANCHOR,
    RAIL_PATCHED,
    'ChatView rail',
    'ChatView',
  );
}

export function nativePluginAssistantActionsTailSource(source) {
  const withContainer = migrateTailContainer(source);
  return patchOnce(
    withContainer,
    TAIL_SESSION_MARKER,
    TURNTAIL_SIGNATURE_ANCHOR,
    TURNTAIL_SESSION_PATCHED,
    'TurnTailNodeView sessionId',
  );
}

export function nativePluginAssistantActionsSource(source) {
  // 先 View 后 Tail；两处都只做内存变换，任何一步失败都不会落盘。
  return nativePluginAssistantActionsTailSource(nativePluginAssistantActionsViewSource(source));
}

export function patchNativePluginAssistantActions(stage, log = () => {}) {
  const file = join(stage, nativePluginAssistantActionsFile);
  if (!existsSync(file)) {
    throw new Error(`[pack-core] Native plugin assistant-actions: missing ${file}`);
  }
  const source = readFileSync(file, 'utf8');
  const patched = nativePluginAssistantActionsSource(source);
  if (patched === source) return false;
  writeFileSync(file, patched, 'utf8');
  log('[pack-core] Native plugin assistant-actions hook: selection + single flow entry + stock actions container');
  return true;
}

// ── 离线夹具与自检 ─────────────────────────────────────────────────────────
function makeSnapshot({ turn = 3, tails = [], firstSeq = 1, lastSeq = 10 } = {}) {
  const order = [];
  const keys = [];
  const nodes = new Map();
  const push = (key, node) => {
    order.push(key);
    nodes.set(key, node);
  };
  push('head', { kind: 'message', anchorSeq: firstSeq });
  push('last', { kind: 'message', anchorSeq: lastSeq });
  for (const [index, tail] of tails.entries()) {
    const key = `tail-${index}`;
    keys.push(key);
    nodes.set(key, tail);
  }
  return {
    order,
    nodes,
    locations: { getTurn: (value) => (value === turn ? keys : []) },
  };
}

const tailNode = ({ messageId = 'msg-1', nodeSeq = 9, endSeq = 9, turn = 3 } = {}) => ({
  kind: 'turn-tail',
  data: { turn, seq: nodeSeq, closing: { finalNode: { messageId, seq: endSeq } } },
});

function selfTest() {
  const viewFixture = `${CHATVIEW_ANCHOR}${ENTRIES_HEAD}${NAV_ANCHOR}${RAIL_ANCHOR}return null}`;
  const tailFixture = `${TURNTAIL_SIGNATURE_ANCHOR}`
    + 'const data=node.data;const tail=null;const closing=null;'
    + `${TURNTAIL_GUARD_ANCHOR}null}`;

  // ── ① View：三处标记、原导航紧跟替换、幂等、fail-loud、所属函数 ─────────
  const viewOnce = nativePluginAssistantActionsViewSource(viewFixture);
  assert.notEqual(viewOnce, viewFixture, 'view anchors must be rewritten');
  assert.ok(viewOnce.includes(HELPER_MARKER), 'helper marker must be present');
  assert.ok(viewOnce.includes(VIEW_MARKER), 'view marker must be present');
  assert.ok(viewOnce.includes(NAV_MARKER), 'navigation marker must be present');
  assert.equal(viewOnce.split(HELPER_MARKER).length - 1, 1, 'helper must be declared exactly once');
  assert.equal(viewOnce.split(VIEW_MARKER).length - 1, 1, 'view hook must be declared exactly once');
  assert.equal(viewOnce.split(NAV_MARKER).length - 1, 1, 'navigation hook must be declared exactly once');
  assert.ok(viewOnce.includes(RAIL_MARKER), 'rail marker must be present');
  assert.equal(viewOnce.split(RAIL_MARKER).length - 1, 1, 'rail hook must be declared exactly once');
  assert.ok(viewOnce.includes('const railItems=(0,react.useMemo)('), 'rail must stay an unconditional memo');
  assert.ok(viewOnce.includes('()=>dshmAssistant!==null?[]:mergeTurnRailItems(turnNavigationItems,turnOutline)'),
    'mode must only blank the rail callback');
  assert.ok(viewOnce.includes('[turnNavigationItems,turnOutline,dshmAssistant!==null]'),
    'rail deps must gate the same boolean');
  assert.ok(viewOnce.includes('const groupedEntries=useConversation('), 'grouped entries must stay byte-identical');
  assert.ok(viewOnce.includes('const entries=(0,react.useMemo)('), 'entries must stay a memo');
  assert.ok(viewOnce.includes('dshmAssistant!==null?dshmAssistant.entries:'), 'mode must swap in the single entry');
  assert.ok(viewOnce.includes('dshmAssistant!==null?__DSHM_NATIVE_ASSISTANT_EMPTY_NAV:s.navigation.items()'), 'mode must clear navigation');
  assert.ok(viewOnce.includes('[groupedEntries,order,dshmAssistant]'), 'entries deps must include the mode selection');
  assert.equal(nativePluginAssistantActionsViewSource(viewOnce), viewOnce, 'view patch must be idempotent');

  // 上一版（helper 无 MODE_BODY、view hook 直接读全局）必须原位升级到当前片段。
  const legacyViewOnce = viewOnce
    .replace(HELPER_BLOCK, () => HELPER_LEGACY)
    .replace(VIEW_HOOK, () => LEGACY_VIEW_HOOK);
  assert.notEqual(legacyViewOnce, viewOnce, 'legacy view fixture must differ from the current tree');
  assert.equal(nativePluginAssistantActionsViewSource(legacyViewOnce), viewOnce,
    'previous helper + view hook must upgrade in place');
  assert.throws(
    () => nativePluginAssistantActionsViewSource(`${HELPER_MARKER}function OtherView(){${ENTRIES_HEAD}${NAV_ANCHOR}}`),
    /previous snippet changed/, 'unknown helper layout must fail loud',
  );
  assert.throws(
    () => nativePluginAssistantActionsViewSource(viewOnce.replace(VIEW_MODE_CHECK, 'if(false)return null;')),
    /previous snippet changed/, 'unknown view hook must fail loud',
  );
  assert.throws(
    () => nativePluginAssistantActionsViewSource(`${HELPER_BLOCK}function OtherView(){${LEGACY_VIEW_HOOK}}`),
    /not inside ChatView/, 'previous view hook outside ChatView must fail loud',
  );
  assert.throws(
    () => nativePluginAssistantActionsViewSource(`${viewOnce}${VIEW_HOOK}`),
    /hits=2/, 'duplicate current view hook must fail loud',
  );

  assert.throws(
    () => nativePluginAssistantActionsViewSource(viewFixture.replace('grouped(`chat`)', 'grouped(`other`)')),
    /hits=0/, 'changed entries anchor must fail loud',
  );
  assert.throws(
    () => nativePluginAssistantActionsViewSource(viewFixture + viewFixture),
    /hits=2/, 'duplicate ChatView anchor must fail loud',
  );
  assert.throws(
    () => nativePluginAssistantActionsViewSource(
      viewFixture.replace('mergeTurnRailItems(turnNavigationItems,turnOutline)', 'mergeRail(turnNavigationItems,turnOutline)'),
    ),
    /hits=0/, 'changed rail anchor must fail loud',
  );
  assert.throws(
    () => nativePluginAssistantActionsViewSource(
      `${HELPER_BLOCK}function OtherView(){${ENTRIES_HEAD}${NAV_ANCHOR}}`,
    ),
    /not inside ChatView/, 'entries anchor outside ChatView must fail loud',
  );

  // ── ② Tail：只加单模式分支、常规守卫逐字保留、幂等、fail-loud ─────────────
  const tailOnce = nativePluginAssistantActionsTailSource(tailFixture);
  assert.notEqual(tailOnce, tailFixture, 'tail anchor must be rewritten');
  assert.ok(tailOnce.includes(TAIL_MARKER), 'tail marker must be present');
  assert.equal(tailOnce.split(TAIL_MARKER).length - 1, 1, 'tail branch must be declared exactly once');
  assert.ok(tailOnce.includes('"data-dshm-native-assistant-actions":dshmId'), 'real message id must be the only attribute source');
  assert.ok(tailOnce.includes('"data-dshm-assistant-session-id":sessionId'), 'target session must be the second attribute');
  assert.ok(tailOnce.includes('sessionId===globalThis.__DSHM_NATIVE_PLUGIN_SURFACE_SESSION_ID__'), 'wrong session must be rejected');
  assert.ok(tailOnce.includes('usePerformanceUsage,sessionId}){'), 'standard props must gain sessionId at the unique signature');
  assert.equal(tailOnce.split(TAIL_SESSION_MARKER).length - 1, 1, 'session marker must be declared exactly once');
  assert.equal(tailOnce.split('usePerformanceUsage,sessionId}){').length - 1, 1, 'sessionId must be destructured once');
  assert.ok(tailOnce.includes(TURNTAIL_GUARD_ANCHOR), 'stock closing guard must stay byte-identical');
  assert.ok(tailOnce.indexOf(TAIL_MARKER) < tailOnce.indexOf(TURNTAIL_GUARD_ANCHOR), 'mode branch must run before the stock guard');
  assert.equal(nativePluginAssistantActionsTailSource(tailOnce), tailOnce, 'tail patch must be idempotent');

  // 上一版 tail 只认 assistant-actions、直接读全局模式；仍须原位升级到当前 TAIL_HOOK。
  const legacyTailHook = TAIL_MARKER + 'const dshmMode=' + SURFACE_MODE_GLOBAL + ';'
    + 'if(dshmMode===' + q('assistant-actions')
    + '&&sessionId===globalThis.__DSHM_NATIVE_PLUGIN_SURFACE_SESSION_ID__){'
    + 'return (0,react_jsx_runtime.jsx)(' + q('div')
    + ',{"data-dshm-native-assistant-actions":dshmId,'
    + '"data-dshm-assistant-session-id":sessionId,'
    + 'children:renderSlot(' + q('conversation.chat.assistant-actions') + ',{messageId:dshmId})})'
    + '}';
  const legacyTailFixture = tailFixture.replace(
    TURNTAIL_GUARD_ANCHOR, () => legacyTailHook + TURNTAIL_GUARD_ANCHOR,
  );
  assert.equal(nativePluginAssistantActionsTailSource(legacyTailFixture), tailOnce,
    'previous assistant-actions-only tail must upgrade in place');
  assert.throws(
    () => nativePluginAssistantActionsTailSource(
      tailFixture.replace(TURNTAIL_GUARD_ANCHOR, () => `${TAIL_MARKER}unknown${TURNTAIL_GUARD_ANCHOR}`),
    ),
    /previous snippet changed/, 'unknown tail injection must fail loud',
  );
  assert.throws(
    () => nativePluginAssistantActionsTailSource(tailFixture.replace('if(closing===null)', 'if(closing!==null)')),
    /hits=0/, 'changed tail anchor must fail loud',
  );
  assert.throws(
    () => nativePluginAssistantActionsTailSource(tailFixture.replace('usePerformanceUsage', 'usePermission')),
    /hits=0/, 'changed TurnTailNodeView signature must fail loud',
  );
  assert.throws(
    () => nativePluginAssistantActionsTailSource(tailFixture + tailFixture),
    /hits=2/, 'duplicate tail anchor must fail loud',
  );
  assert.throws(
    () => nativePluginAssistantActionsTailSource(`function OtherNodeView(){${TURNTAIL_GUARD_ANCHOR}null}`),
    /not inside TurnTailNodeView/, 'tail anchor outside TurnTailNodeView must fail loud',
  );

  // 一处失败不得留下另一处已改但未写盘的半成品：整棵 transform 抛错即全丢。
  assert.throws(
    () => nativePluginAssistantActionsSource(tailFixture + viewFixture.replace('grouped(`chat`)', 'grouped(`other`)')),
    /hits=0/, 'combined transform must surface partial failure',
  );

  // ── ③ 选择纯函数：唯一 tail、messageId / seq 精确、窗口边界 ───────────────
  const runtime = new Function(`${HELPER_BODY}${STATUS_BODY}${ERROR_BODY}
    return { select: __dshmNativeAssistantSelection, status: __dshmNativeAssistantActionsStatus,
      error: __dshmNativeAssistantActionsError };`)();
  const target = { messageId: 'msg-1', turn: 3, seq: 9 };

  let selected = runtime.select(makeSnapshot({ tails: [tailNode()] }), target);
  assert.equal(selected.state, 'ok', 'exact messageId + node seq must be selected');
  assert.equal(selected.valid, true, 'a well-formed target must be marked valid');
  assert.deepEqual(selected.entries, [{ kind: 'node', key: 'tail-0' }], 'selection must yield exactly one flow entry');

  selected = runtime.select(makeSnapshot({ tails: [tailNode({ nodeSeq: 8, endSeq: 9 })] }), target);
  assert.equal(selected.state, 'ok', 'actual end seq must also be accepted');

  selected = runtime.select(makeSnapshot({ tails: [tailNode({ messageId: 'msg-2' })] }), target);
  assert.equal(selected.state, 'stale', 'wrong messageId must be stale');
  assert.equal(selected.reason, 'tail', 'a mismatched turn tail must be a tail miss');

  selected = runtime.select(makeSnapshot({ tails: [tailNode({ nodeSeq: 8, endSeq: 8 })] }), target);
  assert.equal(selected.state, 'stale', 'wrong node and end seq must be stale');

  selected = runtime.select(makeSnapshot({ tails: [tailNode(), tailNode()] }), target);
  assert.equal(selected.state, 'stale', 'duplicate turn-tails must be stale');
  assert.equal(selected.reason, 'tail', 'duplicate tails must be a tail miss');

  selected = runtime.select(makeSnapshot({ tails: [], firstSeq: 20, lastSeq: 30 }), target);
  assert.equal(selected.state, 'pending', 'target before the loaded window must stay pending');
  assert.equal(selected.needsOlder, true, 'pending must advertise the older window');
  assert.equal(selected.reason, '', 'pending is not a conclusion yet');

  selected = runtime.select(makeSnapshot({ tails: [], firstSeq: 1, lastSeq: 10 }), target);
  assert.equal(selected.state, 'stale', 'target inside the loaded window but absent must be stale');
  assert.equal(selected.reason, 'window', 'a window miss must wait for confirmation before reporting');

  selected = runtime.select(makeSnapshot({ tails: [] }), { messageId: '', turn: 3, seq: 9 });
  assert.equal(selected.state, 'pending', 'invalid target must never resolve');
  assert.equal(selected.valid, false, 'invalid target must not be marked valid');
  assert.deepEqual(selected.entries, [], 'invalid target must never yield entries');

  // ── ④ 错误映射：只在会话确认后判 stale；tail 不符与 history 失败各自优先 ────
  const okSel = { state: 'ok', valid: true, reason: '' };
  const pendingSel = { state: 'pending', valid: true, needsOlder: true, reason: '' };
  const windowSel = { state: 'stale', valid: true, needsOlder: false, reason: 'window' };
  const tailSel = { state: 'stale', valid: true, needsOlder: false, reason: 'tail' };

  assert.equal(runtime.error(okSel, {}), '', 'ok must report no error');
  assert.equal(runtime.error(pendingSel, { started: true, failed: false }, false),
    '', 'an unconfirmed miss must not fail yet');
  assert.equal(runtime.error(pendingSel, { started: true, failed: false }, true),
    'assistant-actions-stale', 'a confirmed miss after the page read must be stale');
  assert.equal(runtime.error(windowSel, { started: true }, false),
    '', 'a window miss before confirmation must not be stale yet');
  assert.equal(runtime.error(windowSel, { started: true }, true), 'assistant-actions-stale',
    'a confirmed window miss must be stale');
  assert.equal(runtime.error(tailSel, {}, false), 'assistant-actions-stale',
    'a mismatched turn tail is stale without any further paging');
  assert.equal(runtime.error(okSel, { failed: true }, true),
    'assistant-actions-history-failed', 'history failure must win');
  assert.equal(runtime.error({ state: 'pending', valid: false }, { failed: true }, true),
    '', 'an invalid target must never report, even after a failure');

  const savedStatus = globalThis.__DSHM_NATIVE_ASSISTANT_ACTIONS_STATUS__;
  try {
    let seen = null;
    globalThis.__DSHM_NATIVE_ASSISTANT_ACTIONS_STATUS__ = (...args) => { seen = args; };
    runtime.status('session-1', 'msg-1', 'assistant-actions-stale');
    assert.deepEqual(seen, ['session-1', 'msg-1', 'assistant-actions-stale'], 'status must be forwarded verbatim');
    globalThis.__DSHM_NATIVE_ASSISTANT_ACTIONS_STATUS__ = () => { throw new Error('boom'); };
    assert.doesNotThrow(() => runtime.status('session-1', 'msg-1', ''), 'throwing status must be swallowed');
    delete globalThis.__DSHM_NATIVE_ASSISTANT_ACTIONS_STATUS__;
    assert.doesNotThrow(() => runtime.status('session-1', 'msg-1', ''), 'missing status must be a no-op');
  } finally {
    if (savedStatus === undefined) delete globalThis.__DSHM_NATIVE_ASSISTANT_ACTIONS_STATUS__;
    else globalThis.__DSHM_NATIVE_ASSISTANT_ACTIONS_STATUS__ = savedStatus;
  }

  // ── ⑤ TurnTail 运行分支：只输出一个容器，session 与 slot 参数逐字精确 ──────
  const savedMode = globalThis.__DSHM_NATIVE_PLUGIN_SURFACE_MODE__;
  const savedTarget = globalThis.__DSHM_NATIVE_PLUGIN_ASSISTANT_TARGET__;
  const savedSession = globalThis.__DSHM_NATIVE_PLUGIN_SURFACE_SESSION_ID__;
  const savedCard = globalThis.__DSHM_NATIVE_PLUGIN_ACTION_CARD_ID__;
  try {
    const calls = [];
    const jsx = (tag, props) => ({ tag, props });
    const renderSlot = (...args) => { calls.push(args); return 'stock-actions'; };
    const run = new Function('data', 'sessionId', 'renderSlot', 'react_jsx_runtime',
      `${MODE_BODY}return ()=>{${TAIL_HOOK}return 'fallthrough'};`);

    globalThis.__DSHM_NATIVE_PLUGIN_SURFACE_MODE__ = 'assistant-actions';
    globalThis.__DSHM_NATIVE_PLUGIN_ASSISTANT_TARGET__ = target;
    globalThis.__DSHM_NATIVE_PLUGIN_SURFACE_SESSION_ID__ = 'session-1';
    const node = tailNode();
    const rendered = run(node.data, 'session-1', renderSlot, { jsx })();
    assert.deepEqual(rendered, {
      tag: 'div',
      props: {
        'data-dshm-native-assistant-actions': 'msg-1',
        'data-dshm-assistant-session-id': 'session-1',
        children: 'stock-actions',
      },
    }, 'mode must output only the stock-bound actions container');
    assert.deepEqual(calls, [['conversation.chat.assistant-actions', { messageId: 'msg-1' }]],
      'stock slot must receive the exact name and messageId');

    globalThis.__DSHM_NATIVE_PLUGIN_SURFACE_MODE__ = 'settings';
    assert.equal(run(node.data, 'session-1', renderSlot, { jsx })(), 'fallthrough', 'ordinary mode must keep the stock subtree');
    globalThis.__DSHM_NATIVE_PLUGIN_SURFACE_MODE__ = 'assistant-actions';
    assert.equal(run(node.data, 'session-2', renderSlot, { jsx })(), 'fallthrough', 'other session must keep the stock subtree');
    assert.equal(run(node.data, undefined, renderSlot, { jsx })(), 'fallthrough', 'missing session must keep the stock subtree');
    globalThis.__DSHM_NATIVE_PLUGIN_ASSISTANT_TARGET__ = { messageId: 'other', turn: 3, seq: 9 };
    assert.equal(run(node.data, 'session-1', renderSlot, { jsx })(), 'fallthrough', 'other message must keep the stock subtree');

    const runCard = new Function('data', 'sessionId', 'renderSlot', 'react_jsx_runtime',
      `${MODE_BODY}return ()=>{const tail='stock-tail';${TAIL_HOOK}return 'fallthrough'};`);
    globalThis.__DSHM_NATIVE_PLUGIN_SURFACE_MODE__ = 'action-card';
    globalThis.__DSHM_NATIVE_PLUGIN_ASSISTANT_TARGET__ = target;
    globalThis.__DSHM_NATIVE_PLUGIN_SURFACE_SESSION_ID__ = 'session-1';
    globalThis.__DSHM_NATIVE_PLUGIN_ACTION_CARD_ID__ = 'card-1';
    assert.deepEqual(runCard(node.data, 'session-1', renderSlot, { jsx })(), {
      tag: 'section',
      props: {
        'data-dshm-native-action-card-turn': 'card-1',
        'data-dshm-native-plugin-session': 'session-1',
        children: 'stock-tail',
      },
    }, 'action-card mode must wrap the exact target tail');
    assert.equal(runCard({ ...node.data, turn: 4 }, 'session-1', renderSlot, { jsx })(), null,
      'action-card mode must reject another turn');
    assert.equal(runCard({ ...node.data, seq: 8 }, 'session-1', renderSlot, { jsx })(), null,
      'action-card mode must reject another seq');
    assert.equal(runCard(node.data, 'session-2', renderSlot, { jsx })(), null,
      'action-card mode must reject another session');
    delete globalThis.__DSHM_NATIVE_PLUGIN_ACTION_CARD_ID__;
    assert.equal(runCard(node.data, 'session-1', renderSlot, { jsx })(), null,
      'action-card mode must refuse to render without a card id');
  } finally {
    if (savedMode === undefined) delete globalThis.__DSHM_NATIVE_PLUGIN_SURFACE_MODE__;
    else globalThis.__DSHM_NATIVE_PLUGIN_SURFACE_MODE__ = savedMode;
    if (savedTarget === undefined) delete globalThis.__DSHM_NATIVE_PLUGIN_ASSISTANT_TARGET__;
    else globalThis.__DSHM_NATIVE_PLUGIN_ASSISTANT_TARGET__ = savedTarget;
    if (savedSession === undefined) delete globalThis.__DSHM_NATIVE_PLUGIN_SURFACE_SESSION_ID__;
    else globalThis.__DSHM_NATIVE_PLUGIN_SURFACE_SESSION_ID__ = savedSession;
    if (savedCard === undefined) delete globalThis.__DSHM_NATIVE_PLUGIN_ACTION_CARD_ID__;
    else globalThis.__DSHM_NATIVE_PLUGIN_ACTION_CARD_ID__ = savedCard;
  }

  // ── ⑥ View 契约：会话门 + 常量空导航 ─────────────────────────────────────
  assert.ok(viewOnce.includes('const dshmSession=useSession(s=>'),
    'view must subscribe to the session unconditionally');
  assert.ok(viewOnce.includes('openState===`open`'), 'paging must wait for an open session');
  assert.ok(viewOnce.includes('hasMore!==true'), 'paging must wait for hasMore');
  assert.ok(viewOnce.includes('loadingOlder===true'), 'paging must wait for the older read to settle');
  assert.ok(viewOnce.includes('__DSHM_NATIVE_ASSISTANT_EMPTY_NAV'),
    'navigation must reuse the constant empty array');
  assert.ok(!viewOnce.includes('?[]:s.navigation.items()'),
    'navigation must not allocate a new empty array per read');

  // ── ⑦ 装载门：closed 不翻页、open 每 mount 至多一次、确认后 stale ───────────
  const savedLoadMode = globalThis.__DSHM_NATIVE_PLUGIN_SURFACE_MODE__;
  const savedLoadTarget = globalThis.__DSHM_NATIVE_PLUGIN_ASSISTANT_TARGET__;
  const savedLoadSession = globalThis.__DSHM_NATIVE_PLUGIN_SURFACE_SESSION_ID__;
  const savedLoadStatus = globalThis.__DSHM_NATIVE_ASSISTANT_ACTIONS_STATUS__;
  try {
    const makeDriver = () => {
      const refs = [];
      const loads = [];
      const statuses = [];
      const render = (snapshot, session, loader) => {
        let refIndex = 0;
        const effects = [];
        const fakeReact = {
          useMemo: (factory) => factory(),
          useRef: (value) => {
            if (refIndex === refs.length) refs.push({ current: value });
            return refs[refIndex++];
          },
          useEffect: (fn) => { effects.push(fn); },
        };
        const loadThrough = loader ?? ((seq) => { loads.push(seq); return Promise.resolve(); });
        const run = new Function('useChat', 'useSession', 'react', 'loadThrough', 'sessionId',
          `${MODE_BODY}${HELPER_BODY}${STATUS_BODY}${ERROR_BODY}${VIEW_HOOK}return null;`);
        run((selector) => selector(snapshot), (selector) => selector(session),
          fakeReact, loadThrough, 'session-1');
        for (const effect of effects) effect();
      };
      return { render, loads, statuses };
    };
    const lastStatus = (driver) => (driver.statuses.length === 0
      ? undefined : driver.statuses[driver.statuses.length - 1][2]);
    const early = makeSnapshot({ tails: [], firstSeq: 20, lastSeq: 30 });
    const open = { openState: 'open', hasMore: true, loadingOlder: false };

    globalThis.__DSHM_NATIVE_PLUGIN_SURFACE_MODE__ = 'assistant-actions';
    globalThis.__DSHM_NATIVE_PLUGIN_ASSISTANT_TARGET__ = target;
    globalThis.__DSHM_NATIVE_PLUGIN_SURFACE_SESSION_ID__ = 'session-1';

    const closedDriver = makeDriver();
    globalThis.__DSHM_NATIVE_ASSISTANT_ACTIONS_STATUS__ = (...args) => closedDriver.statuses.push(args);
    closedDriver.render(early, { openState: 'closed', hasMore: true, loadingOlder: false });
    assert.equal(closedDriver.loads.length, 0, 'a closed session must not page');
    closedDriver.render(early, open);
    assert.deepEqual(closedDriver.loads, [9], 'an open session must page once at the target seq');
    closedDriver.render(early, open);
    assert.equal(closedDriver.loads.length, 1, 'one page request per mount');

    const exhaustedDriver = makeDriver();
    globalThis.__DSHM_NATIVE_ASSISTANT_ACTIONS_STATUS__ = (...args) => exhaustedDriver.statuses.push(args);
    exhaustedDriver.render(early, { openState: 'open', hasMore: false, loadingOlder: false });
    assert.equal(exhaustedDriver.loads.length, 0, 'no paging is possible without hasMore');
    assert.equal(lastStatus(exhaustedDriver), 'assistant-actions-stale',
      'a miss at the end of history must report stale');

    const mismatchDriver = makeDriver();
    globalThis.__DSHM_NATIVE_ASSISTANT_ACTIONS_STATUS__ = (...args) => mismatchDriver.statuses.push(args);
    mismatchDriver.render(makeSnapshot({ tails: [tailNode({ messageId: 'other' })] }), open);
    assert.equal(mismatchDriver.loads.length, 0, 'a mismatched tail must not page');
    assert.equal(lastStatus(mismatchDriver), 'assistant-actions-stale',
      'a mismatched tail must report stale');

    const settledDriver = makeDriver();
    globalThis.__DSHM_NATIVE_ASSISTANT_ACTIONS_STATUS__ = (...args) => settledDriver.statuses.push(args);
    settledDriver.render(early, open);
    settledDriver.render(early, { ...open, loadingOlder: true });
    settledDriver.render(makeSnapshot({ tails: [], firstSeq: 5, lastSeq: 30 }), open);
    assert.equal(settledDriver.loads.length, 1, 'a settled reload must not page twice');
    assert.equal(lastStatus(settledDriver), 'assistant-actions-stale',
      'a fresh snapshot after the read that still misses must report stale');

    const failedDriver = makeDriver();
    globalThis.__DSHM_NATIVE_ASSISTANT_ACTIONS_STATUS__ = (...args) => failedDriver.statuses.push(args);
    failedDriver.render(early, open, () => { throw new Error('boom'); });
    assert.equal(lastStatus(failedDriver), 'assistant-actions-history-failed',
      'a throwing page read must keep the history failure');
  } finally {
    const restore = (key, value) => {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    };
    restore('__DSHM_NATIVE_PLUGIN_SURFACE_MODE__', savedLoadMode);
    restore('__DSHM_NATIVE_PLUGIN_ASSISTANT_TARGET__', savedLoadTarget);
    restore('__DSHM_NATIVE_PLUGIN_SURFACE_SESSION_ID__', savedLoadSession);
    restore('__DSHM_NATIVE_ASSISTANT_ACTIONS_STATUS__', savedLoadStatus);
  }

  // ── ⑧ 钉住的树在场时只读核对（dist 被 gitignore，缺失即跳过）──────────────
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const recipe = join(root, 'hostcore', 'core-recipe.json');
  if (existsSync(recipe)) {
    const version = JSON.parse(readFileSync(recipe, 'utf8')).coreVersion;
    const pinned = join(root, 'dist', 'core', 'work', `dsh-core-${version}`, nativePluginAssistantActionsFile);
    if (!existsSync(pinned)) {
      console.log('pinned assistant-actions: core tree absent (skipped)');
    } else {
      const source = readFileSync(pinned, 'utf8');
      const legacy = source.includes(HELPER_LEGACY)
        || source.includes(LEGACY_VIEW_HOOK)
        || (source.includes(TAIL_MARKER) && !source.includes(TAIL_HOOK));
      const patched = nativePluginAssistantActionsSource(source);
      if (legacy) {
        assert.notEqual(patched, source, 'pinned old tree must be upgraded in place');
        assert.ok(!patched.includes(HELPER_LEGACY), 'pinned previous helper must be gone');
        assert.ok(!patched.includes(LEGACY_VIEW_HOOK), 'pinned previous view hook must be gone');
      }
      assert.ok(patched.includes(HELPER_BLOCK), 'pinned helper must be current');
      assert.ok(patched.includes(VIEW_HOOK), 'pinned view hook must be current');
      assert.ok(patched.includes(TAIL_HOOK), 'pinned tail must be current');
      for (const marker of [HELPER_MARKER, VIEW_MARKER, NAV_MARKER, TAIL_MARKER, TAIL_SESSION_MARKER]) {
        assert.equal(patched.split(marker).length - 1, 1, `pinned assistant-actions: ${marker} must appear once`);
      }
      assert.equal(nativePluginAssistantActionsSource(patched), patched, 'pinned transform must be idempotent');
      console.log('pinned assistant-actions: anchors unique, old tree upgraded, transform idempotent');
    }
  }

  console.log('self-test: view selection + single entry + navigation + stock container + status protocol passed');
}

const invokedDirectly = process.argv[1] !== undefined
  && pathToFileURL(process.argv[1]).href === import.meta.url;
if (invokedDirectly) {
  if (process.argv.includes('--self-test')) {
    selfTest();
  } else {
    console.error('usage: node tools/lib/native-plugin-assistant-actions.mjs --self-test');
    process.exitCode = 2;
  }
}
