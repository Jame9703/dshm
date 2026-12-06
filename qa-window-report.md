# 会话子窗口 Web 路径调查（只读）

调查对象：`D:/Temp/dshm-native-web-menus`（鸿蒙 DSHM 客户端，ArkTS）
调查方式：仅读文件 + grep/glob，未修改任何源码、未执行 git、未构建。

## 0. 结论速览

1. 页面分叉**只有一个点**：`entry/src/main/ets/entryability/EntryAbility.ets:1809` 的 `loadContent(nativeWorkspace ? DESKTOP_WORKSPACE_PAGE : WEB_WORKSPACE_PAGE, ...)`。
2. **SESSION 分支已经存在且判定为原生**：`EntryAbility.ets:1781-1788`（`desktopForced && kind===SESSION && sessionId 非空 && desktopWorkspaceEnabled` ⇒ `pages/DesktopWorkspace`）。
3. **原生侧没有任何「开新窗口/在新窗口打开会话」的调用点**：`platform/src/main/ets/window/WindowRegistry.ets:99-105` 的 `openSessionWindow` 全仓零调用（只有定义 + `platform/Index.ets:183-184` 再导出）；`startAbility` 全仓只有 6 处，全部与会话窗无关（见 §1.7）。
4. 因此「会话子窗口仍走 Web」在当前源码里**不是**由原生代码构造出的窗口造成的，而是：会话子窗只能由**外部 want** 触发，而现有通知/快捷方式 WantAgent **不带 `dshWindow=session`**，于是这类入口要么落回主窗、要么在 `validateDesktopLaunch` 校验失败时落到 Web 页。
5. `docs/native-workbench.md:13` 仍写「显式创建的独立会话窗口使用 WebUI」，与 `EntryAbility.ets:1775-1788` 的现行实现不一致（且代码里根本没有创建会话窗的调用点）——**该行已过期**，应更新或删除。

## 1. 原生壳里的开窗 / 分屏 / 会话入口清单

| # | 入口 | 文件:行 | 最终渲染 |
|---|---|---|---|
| 1.1 | 冷启主窗 | `entry/src/main/ets/entryability/EntryAbility.ets:1771-1774`（判定）+ `:1809`（加载） | 原生 `DesktopWorkspace` / Web `WebApp` 二选一 |
| 1.2 | 冷启会话子窗 | `EntryAbility.ets:1781-1788`（判定 + pageStorage）+ `:1809` | 条件满足 ⇒ 原生 `DesktopWorkspace`；否则 `WebApp` |
| 1.3 | 实例键（多窗口隔离） | `entry/src/main/ets/abilitystage/AppAbilityStage.ets:208-224`，`:213` 会话键 | 不决定页面，只决定复用哪个实例 |
| 1.4 | 显式开窗 API（未被调用） | `platform/src/main/ets/window/WindowRegistry.ets:99-105` `openSessionWindow` / `:113-125` `openRoutedWindow` / `:128-131` `focusMainWindow` / `:135-153` `startSelf` | 若被调用 ⇒ 走 §1.2 的原生/Web 判定 |
| 1.5 | 宠物子窗（唯一真 `createSubWindow`） | `entry/src/main/ets/entryability/PetAbility.ets:205` → `loadContent(pages/PetHost)`（`:35`） | 原生 `PetHost`，与会话无关 |
| 1.6 | 托盘 | `entry/src/main/ets/system/StatusBarTray.ets:293-306`（拉起 `BackGroundAbility`）、`:334-347`（左键只唤回主窗） | 不新开会话窗 |
| 1.7 | 系统分屏 | `EntryAbility.ets:3056-3064` 注释：三键菜单/拖边缘是唯一入口，应用不自建 | 系统行为，与 Web 无关 |
| 1.8 | 桌面图标长按菜单 | `entry/src/main/resources/base/profile/shortcuts_config.json:3-19`，唯一项 `id_new_session`，`parameters {dshWindow:"main", dshAction:"new-session"}` | 主窗 + 原生 `newSession()` |
| 1.9 | 工作台内部打开会话（同窗切页） | `entry/src/main/ets/pages/DesktopWorkspace.ets:7573` `openSessionById(...)`，调用点 `1025/1689/3059/3154/3161/3216/4776/7533/7548/8890/10848` | 原生，永远不新开窗 |

### 1.1 关键代码原文（页面分叉）

```ts
// EntryAbility.ets:1781-1788
sessionNativeWorkspace = readDeviceFacts().desktopForced
  && this.launchParams.kind === WindowKind.SESSION
  && this.launchParams.sessionId.length > 0
  && desktopWorkspaceEnabled(this.context);
const nativeWorkspace: boolean = mainNativeWorkspace || sessionNativeWorkspace;
pageStorage.setOrCreate<boolean>("dshStartupMainWindow", false);
pageStorage.setOrCreate<string>("dshDesktopSessionId", this.launchParams.sessionId);
pageStorage.setOrCreate<boolean>("dshDesktopWorkspaceActive", true);

// EntryAbility.ets:1809
windowStage.loadContent(nativeWorkspace ? DESKTOP_WORKSPACE_PAGE : WEB_WORKSPACE_PAGE, pageStorage, ...);
```

注释原文（`EntryAbility.ets:1775-1780`）：会话子窗（通知 / 多窗口打开）一律走原生工作台；过去以「host URL 是否发布」为条件，未发布时整窗落到 Web。

### 1.2 全仓 `startAbility` 清单（证明没有会话开窗调用）

- `EntryAbility.ets:1948` —— superagent 拉起
- `EntryAbility.ets:2745` —— 宠物子窗
- `platform/.../WindowRegistry.ets:143` —— `startSelf`（`openSessionWindow` / `openRoutedWindow` 共用，但两个入口零调用）
- `StatusBarTray.ets:298` —— 后台常驻 ability
- `DesktopReferenceActions.ets:47` —— 打开外部文件
- `OpenLinkBridge.ets:245` —— 浏览器

结论：**原生代码不会创建会话子窗**。会话窗只能由系统/通知/快捷方式等外部 want 触发，而进入后是否原生由 `EntryAbility.ets:1781` 判定。

## 2. 会回退到 Web 的条件（逐条 + 行号）

| # | 条件 | 位置 | 结果 |
|---|---|---|---|
| W1 | `kind=MAIN` 且 `action`/`route` 非空，但 `validateDesktopLaunch` 返回 `undefined`（未知 `dshAction`；`dshRoute.page` 不在 `sessions/pending/diagnostics`；`sessions`/`pending` 缺 `sessionId`） | `EntryAbility.ets:1771-1774` + `:1809`；白名单见 `entry/src/main/ets/desktop/DesktopLaunchRoute.ets:47-75`、`:82-102` | 主窗落 `WebApp` |
| W2 | `kind=SESSION` 但 `sessionId` 为空 | `EntryAbility.ets:1781-1783` | 落 `WebApp`（且 `AppAbilityStage.ets:213` 会把该 want 归到 main 实例） |
| W3 | 原生工作台开关关闭 | `entry/src/main/ets/desktop/DesktopWorkspacePreference.ets:45-51`（`dshm_desktop_workspace/enabled`，默认 `false`） | **全应用**落 `WebApp` |
| W4 | 非桌面强制设备（平板 / 手机 / 折叠） | `docs/native-workbench.md:23`；判定在 `readDeviceFacts().desktopForced` | 设计如此，全部 Web |
| W5 | 原生工作台内主动 `openWeb(...)` | `DesktopWorkspace.ets:8105`（定义）、`:8185` `replaceUrl(WEB_WORKSPACE_PAGE)`；调用点 `7511/8041/8042/9284/9461/10137/10244/10834/10851` | 同窗切到 Web |
| W6 | 「退出原生实验」 | `DesktopWorkspace.ets:8179` `setDesktopWorkspaceEnabled(context,false)`，`:8188` 失败回滚 `true` | 之后所有窗口（含会话窗）都走 Web |
| W7 | 通知 WantAgent 不带 `dshWindow` | `platform/src/main/ets/notify/NotificationCenter.ets:518-541`（只写 `params[dshRoute]`） | 冷启恒为 `kind=MAIN`；`settings`/`workspace` 类 route 被白名单拒 ⇒ W1 ⇒ Web |
| W8 | `parseNotifyRoute` 白名单只到 3 页 | `appstate/src/main/ets/model/Notify.ets:464` `NOTIFY_PAGES=["sessions","pending","diagnostics"]`；`:476-502`（`settings`/`workspace`/`session` 返回 `undefined`） | 深链落到 Web 页；注意 `platform/.../NotifyTypes.ets:36-45` 注释与此不一致 |
| W9 | 快捷方式 / 意图 / A2A 的 `dshLaunchAction` 只有 Web 消费点 | 写入 `entry/src/main/ets/insightintents/StartNewSessionImpl.ets:72`、`entry/src/main/ets/agentextability/AgentExtAbility.ets:98`；消费仅 `entry/src/main/ets/pages/WebApp.ets:3941/4333`（`@StorageProp` + `@Watch onLaunchActionChanged` → DOM 点「新建会话」）；`DesktopWorkspace` 零消费 | 在原生工作台已挂载时该通道等于无效（不会开窗，也不会落 Web） |

### 2.1 热路径（已挂载窗口收到新 want）

`EntryAbility.ets:1556-1579` `deliverNativeDesktopMainLaunch()`：要求 `storage["dshDesktopWorkspaceActive"]===true`、`desktopForced`、`desktopWorkspaceEnabled`、`validateDesktopLaunch` 通过，否则 `:1575` 只 warn 并**保持原界面**（不再 eject 到 Web）。由 `onNewWant(:1587-1596)` 调用。
消费端：`DesktopWorkspace.ets:507` `pendingDesktopLaunch` → `:989` 接收 → `:997-1003` `dispatchPendingDesktopLaunch` → `:1006-1026` `dispatchDesktopLaunch`（`new-session`→`newSession()`；`open-diagnostics`→`openDiagnosticsSurface()`；`open-session`/`open-pending`→`openSessionById(sessionId)`）。

### 2.2 拖拽分享

`entry/src/main/ets/system/KnockShareReceiver.ets:75`（class）、`:153` `bootstrap(ctx, windowId)` 是**逐窗口**文件接收，只回调 `onFiles`，不做页面跳转 —— 不构成 Web 分支。

### 2.3 反向（Web → 原生）

`entry/src/main/ets/pages/WebApp.ets:7951` `replaceUrl(DESKTOP_WORKSPACE_PAGE)`、`:7947` `setDesktopWorkspaceEnabled(context,true,appearance)`。全仓 `replaceUrl`/`pushUrl` 仅这 2 处反向 + `DesktopWorkspace.ets:8185` 正向（另 `EntryAbility.ets:1550` 注释、`IndexContent` 的 Poc1）。

## 3. 改成原生会话页的方案（按改动量从小到大）

现成可复用件：
- `DesktopWorkspace.ets:1006` `dispatchDesktopLaunch` / `:997` `dispatchPendingDesktopLaunch` / `:7573` `openSessionById`
- `DesktopLaunchRoute.ets:45` `validateDesktopLaunch` / `:78` `encode` / `:82` `decode`
- `EntryAbility.ets:1781-1788` SESSION 原生分支（已就绪）
- `AppAbilityStage.ets:208-224` 实例键策略（已就绪）
- `WindowRegistry.ets:99-105` `openSessionWindow`（**现成但无人调用**）

### 方案 A（最小，1-2 个文件）：加「在新窗口打开会话」入口

- 位置：`DesktopWorkspace.ets` 会话面板项的长按/右键菜单（参考 `:7573` 附近的会话项渲染），新动作调用 `WindowRegistry.openSessionWindow(hostContext, sessionId, title)`。
- 页面无需改动：want 带 `dshWindow=session` + `dshSessionId` ⇒ `EntryAbility.ets:1781` 判原生 ⇒ 同一份 `DesktopWorkspace` 渲染该会话。
- 风险：(a) 页面里取 `UIAbilityContext`：`this.getUIContext().getHostContext()`；若拿不到需经 `platform` 暴露一个 context Provider。(b) 重复打开同一会话由 `AppAbilityStage.ets:213` 的 `session:<id>` 键复用实例，需确认「复用而非新建」是期望行为。(c) 新窗口要复刻 pageStorage 里的会话上下文，`EntryAbility.ets:1784-1788` 已处理。

### 方案 B（中，3 个模块）：把 `dshLaunchAction` 与通知路由整体改为原生优先

- `DesktopWorkspace.ets`：新增 `@StorageProp("dshLaunchAction")` + `@Watch`，映射到 `dispatchDesktopLaunch`（复用 `:1006`）。
- `DesktopLaunchRoute.ets:51-75`：`validateDesktopLaunch` 增加 `settings`/`workspace`/`session` 页映射；`:82-102` decode 白名单同步。
- `appstate/src/main/ets/model/Notify.ets:464`：`NOTIFY_PAGES` 扩展，与 `NotifyTypes.ets:36-45` 注释对齐。
- 风险：跨 `entry` + `appstate` + `platform` 三个模块；`phone` 壳有同构点，改后需跑 `check-dual-shell-parity`；`webSection` 兜底（`DesktopWorkspace.ets:7511`）要保留以免设置项无法原生承载。

### 方案 C（大，通知链）：让通知直接开原生会话窗

- `NotificationCenter.ets:518-541`：`buildRouteAgent` 增加 `params["dshWindow"]="session"` + `params["dshSessionId"]`（当 `page==="sessions"` 且 route 带 sessionId 时）。
- 依赖已就绪：`AppAbilityStage.ets:213`（会话实例键）、`EntryAbility.ets:1781`（原生判定）。
- 风险：通知是全局链路；冷启时宿主可能尚未起，`sessions` 路由的 `sessionId` 需由宿主侧保证存在；`KeepAlive.ets:435-444` 的 START_ABILITY 不带 parameters，若与长时任务通知共用需分开判断；改后必须验证「通知点击 → 会话窗 → 宿主未就绪」的时序（现有 `scheduleHostStartAfterFirstFrame` 之类兜底需复核）。

## 4. 无法原生承载的确切理由

| 类别 | 理由 | 证据 |
|---|---|---|
| 插件包 / 运行条目 / Cordis 组件页 | 内容由**插件包 JS 在 Web 运行时动态渲染成 DOM**，原生侧只有宿主 HTTP 契约，没有稳定的数据模型可映射 | `DesktopWorkspace.ets:9284/9461/10137/10834` 走 `openWeb`；`docs/native-workbench.md:10` |
| 自动化任务编辑器 | 任务表单由 Web 侧 UI 提供，原生无等价编辑面 | `docs/native-workbench.md:11`；代码 `DesktopWorkspace.ets:10851` |
| 部分设置分区 | 原生只映射 `general/models/agent-presets` 等，其余分区用 Web 兜底 | `DesktopWorkspace.ets:7511`（`webSection`）；`docs/native-workbench.md:7` |
| 账号更多信息 / 用量 / 充值 / 反馈问卷 | 有意走**系统浏览器**，不属于 Web 壳 | `docs/native-workbench.md:9` |
| 官方 WebUI 本体 | 宿主自带的 WebUI 页面无原生等价物 | `WebApp.ets` 整体 |

**注意**：以上都不构成「会话页不能原生」的理由 —— 会话页/会话列表在 `EntryAbility.ets:1781` 已判定为可原生，`DesktopWorkspace.ets:7573` 就是原生会话渲染入口。

## 5. 文档与代码的不一致（需同步）

1. `docs/native-workbench.md:13`：「显式创建的独立会话窗口使用 WebUI」—— 与 `EntryAbility.ets:1775-1788` 冲突，且原生侧**没有**创建会话窗的调用点；该行已过期。
2. `platform/src/main/ets/notify/NotifyTypes.ets:36-45` 注释列了 `pending/session/diagnostics/settings/workspace`，而 `appstate/.../Notify.ets:464` 只接受 3 个；`settings`/`workspace`/`session` 实际返回 `undefined` ⇒ 落 Web。
3. `EntryAbility.ets:1736-1756` 仍保留「主界面 = Web 壳页」的旧注释，与 `:1809` 现行实现不符（仅注释层面）。

## 6. 复现/验证建议（只读结论，不改代码）

- 直接证据：全仓 `grep -n "openSessionWindow"` 只有 `WindowRegistry.ets:99` 定义与 `platform/Index.ets:183-184` 导出。
- 观察点：任意会话窗启动时，在 `EntryAbility.ets:1809` 打点 `nativeWorkspace` 与 `launchParams.kind/sessionId`，即可确认该窗落 Web 的具体原因（W1/W2/W3）。
- 通知链路：`NotificationCenter.ets:518-541` 的 want 参数里没有 `dshWindow`，是 W7 的根因。
