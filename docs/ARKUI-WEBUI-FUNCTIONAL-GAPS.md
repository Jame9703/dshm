# ArkUI 工作台与 WebUI 功能差异清单

2026-12-30 · 原生工作台 `entry` · 已推送基线 `codex/arkts-ui@04a4ee88` · 随包 WebUI `0.3.0-rc.4+dshm.51`

本文只比较内置功能。以用户能否完成操作、结果写到哪里、切换页面后能恢复什么为准。排除第三方插件、纯视觉、材质、动画与性能差异。R811、R812 已随上述基线交付；其余各项按状态单独标注。

## 结论与顺序

最值得先处理的是**自动化任务切换项目后的预设继承**和**跨界面切换时的草稿保全**。前者可能改变任务使用的配置，后者关系到用户已经输入的内容。其次是外部文件投放范围和远程目录选择。投屏涉及端侧能力，需要单独安排。

| 顺序 | 操作 | 当前结论 | 对用户的影响 |
| --- | --- | --- | --- |
| 1 | 自动化任务从项目 A 改到 B | R812 已修正（行为门禁通过，真机待验） | 切到新项目不再携带旧预设，切回原项目恢复 |
| 2 | 带引用、附件或待发送内容切换界面 | R812 已交付（纯函数门禁与源码检查通过，真机待验） | 可识别引用保持可点击，附件/待发送回原生恢复，无法识别的引用降级为文字 |
| 3 | 从应用外拖文件到会话正文 | R812 已修正（拖放门禁通过，真机待验） | 正文、输入卡和编辑器都可松手投放；模态期与模态框内不投放 |
| 4 | 浏览宿主上的目录并返回发起页 | 受宿主能力与槽位契约阻塞 | 系统选目录、选择已有工作区和浏览远端文件树是三种不同操作 |
| 5 | 观看投屏并在画面上操作 | 原版承接，端侧依赖未齐 | 原生工作台缺少视频与叠加操作层 |
| 6 | 切换界面后仍停在远程连接设置 | 已闭环：WebUI 桌面载体不注册该分区 | 原生可管理连接，切换入口不会误切到不存在的分区 |
| 7 | 选择模型时直接输入搜索、在两栏之间返回 | R811 已交付并真机验证 | 鼠标、触屏与键盘进入后的第一步已按各自方式区分 |

## 一、会改变操作结果的差异

### 1. 自动化任务的执行目标与预设

| 场景 | 随包 WebUI | ArkUI 工作台 |
| --- | --- | --- |
| 目标为已有会话 | 编辑器提供沿用当前会话的选项，受当前会话是否存在约束 | 可从工作台提供的候选会话中选取，能指定其他会话 |
| 目标为创建会话 | 编辑器提供项目选择，已有预设随原项目保留 | 另提供预设字段。当前调用方未传预设名单，实际显示文本输入 |
| 修改已有任务的项目 | `draftTarget` 仅在原目录与新目录相同时携带原 `agentPreset` | R812 后 `chooseTargetWorkspace` 切到新目录清空预设，切回原目录恢复原预设，同目录重选不覆盖当前输入；`target()` 仅在当前预设非空时提交 |

**复现与验收**　准备一个项目 A、预设 P 的任务，改到项目 B，保持其他字段不变。对比保存请求中的 `target.create` 及重新打开后的值。再验证不换项目只改标题时原预设仍保留。行为门禁 `check-schedule-columns-r23.mjs` 已覆盖切换/切回/同目录/新建规则；尚未在真机真实项目上执行任务保存对比。保留可选其他会话的入口与修正预设继承可以分别决定。

依据为 [工作台传入的候选项](../entry/src/main/ets/pages/DesktopWorkspace.ets)、[原生任务编辑器](../entry/src/main/ets/desktop/DesktopSchedulePane.ets) 的 `desktopScheduleSessionPicker`、`desktopSchedulePresetInput`、`chooseTargetWorkspace`、`target`，以及随包 `dsh-client-ui-schedule/src/client/TaskEditorFields.tsx` 的 `draftTarget`。

### 2. 草稿、引用、附件与滚动位置

- 同一会话可以交接文字草稿与可识别引用。交接解析器只接收去除首尾空白后仍有内容、原字符串长度不超过 200,000 的文字。
- 原生→WebUI：文件、目录、会话引用、引用块和行首命令按 WebUI 校验规则映射存入 `dsh.conversation.<session>` 的持久草稿（`references`/`quotes`/`command`）；技能引用在 WebUI 中保持纯文字，文本未改时返回原生会保留原技能引用。无法映射的引用不写入 WebUI，并计入切换前确认提示；附件和等待发送不进入 WebUI。
- 原生页销毁前把可见会话的附件（含图片回执）与等待发送的冻结草稿暂存到窗口共享 LocalStorage（`dshDesktopHandoffPark`）；回到原生且 WebUI 返回同一会话、草稿文字未变时恢复。WebUI 已发送/清空或改了草稿时不恢复等待发送，避免重复发送；暂存超限/失败时退回原有提示与取消路径。
- WebUI→原生：只带回能映射回原生模型的引用、引用块与行首命令；WebUI 附件只在页面内存中保存，与无法识别的引用、畸形范围一起不写入原生草稿，并触发切换前确认。带回草稿与原生已有草稿文字一致时合并保留原生非重叠引用，避免清空技能引用。
- 滚动位置通过相对比例恢复。历史分页或消息高度变化后，返回位置可能落在另一条消息上。

**复现与验收**　分别准备纯文字、只有引用、文字加图片和待发送草稿。双向切换并分别执行取消、确认，检查目标会话、引用是否仍可点击、附件是否重复和是否误发；带技能引用与引用块时检查返回原生后引用是否保留；待发送仅在返回同一会话且草稿未改时恢复。长会话追加记录后，核对返回时最上方的消息。

依据为 [交接协议](../entry/src/main/ets/desktop/DesktopWorkspaceHandoff.ets) 的 `buildDesktopHandoffWebDraft`、`readDesktopHandoffDraftTransfer`、`buildDesktopConversationDraftScript`、`encodeDesktopHandoffPark`、`readDesktopHandoffPark`、`scrollRatio` 和 [工作台](../entry/src/main/ets/pages/DesktopWorkspace.ets) 的 `parkHandoffState`、`restoreHandoffPark`、`webSwitchConfirming`。本轮已完成纯函数门禁、源码检查与平板 DevEco 构建；真机双向切换验收尚未完成。

### 3. 拖入外部文件

WebUI 在文档级监听外部文件拖放，允许接收且没有模态框拦截时会调用添加文件。应用内文件拖动另有输入卡范围限制。ArkUI 原先将外部拖入提示铺到整窗，但实际添加文件的回调只绑定在输入卡与编辑器上；R812 会在会话正文根容器补一个仅接收外部文件拖动的投放目标，与输入卡/编辑器共享同一份 `DesktopAttachmentDrag`（按 `body`/`card`/`editor` 面区分离开清理，`take()` 仍单次消费）；应用内拖动在正文一律拒绝，模态期、页面不可见、许可不可用沿用现有门槛，主栏与右坞按各自面板归属。

**复现与验收**　同一个外部文件分别放在会话正文、输入卡、编辑器和模态框上。检查正确会话只收到一份附件，取消拖动后提示消失。主栏与右坞并排时需验证归属，不能用放宽文件权限来扩大投放区。拖放门禁 `check-composer-attachments.mjs` 已覆盖投放面、模态、拒投递、离开隔离、右坞归属与重复投放；真机拖拽验收尚未完成。

依据为 [原生会话输入区](../entry/src/main/ets/desktop/DesktopConversationPane.ets) 的 `dropAttachments`、[整窗提示](../entry/src/main/ets/pages/DesktopWorkspace.ets) 的 `DesktopDropOverlay` 和随包 `dsh-client-ui-attachment/src/client/drop-events.ts` 的 `installDocumentDropEvents`。

## 二、依赖原版或宿主能力的功能

### 4. 远程目录浏览与回填

原生已有系统文件夹选择器、远程工作区选择和相应调用路径。WebUI 的 `directory.browser.web` 还要求宿主明确提供 `browse` 能力。当前端侧配置没有提供该能力，切换 WebUI 也无法凭空获得远端访问权限。

- **前置条件**　真实的目录浏览服务、已授权的宿主和目录范围，以及每次选取操作独立的发起方标识和结果回调。
- **验收**　分别从首页、侧栏已有工作区和导入目标启动。选择后只回填到原入口；取消、撤权、切换会话或宿主后，拒绝旧请求的迟到结果。

### 5. 投屏视频和画面操作

WebUI 的 `app-cast.overlay` 依附实际投屏画面，处于视频上方和控制栏下方。原生工作台没有对应视频层，保留原版入口。当前端侧缺少可用的帧转发链路，仅打开页面不能证明投屏可用。

- **前置条件**　真实帧源、转发服务、接收器、绑定正确宿主和会话的视频层，以及与画面对应的坐标与输入处理。
- **验收**　核对首帧、缩放后的命中位置、控制栏与覆盖层的事件归属、断流重连和退出清理。切换会话后旧画面与控制事件不能串入新会话。

以上两项见 [能力登记](../tools/lib/webui-slot-contract.json) 与 [回退检查](../tools/check-fallback-slots.mjs)。本次复查确认：#4 的 `directory.browser.web` 在契约中固定为 `webui-fallback`，端侧未注入 `__DSH_DIRECTORY_PICKER_BACKEND__` 也没有宿主 `browse` 广告，且门禁禁止借用 native 权限或挂载点，当前范围阻塞；原生侧已有系统选择器与 `DesktopRemoteWorkspacePicker` 的发起方/取消/迟到拒绝能力，可作为后续原生入口补全基础。

### 6. 远程连接设置的跨界面定位

ArkUI 已有地址、邀请链接、二维码和配对请求管理。桌面环境下原版可能省略远程连接分区，所以交接逻辑特意排除了 `remote-connection` 的直接定位。本次复查确认：随包 WebUI 在桌面载体（存在 `dshDesktop`）时直接不注册该分区，本应用作为 WebUI 壳时始终注入该全局；原生交接映射对 native→web 丢弃该分区，web→native 方向仍接受；切换入口在兼容分区为空时不显示入口且不会误切，原生分区自身可用。因此该项已闭环，无需映射到 WebUI。

依据为 [远程连接面板](../entry/src/main/ets/desktop/DesktopRemoteConnection.ets) 与 [设置交接映射](../entry/src/main/ets/desktop/DesktopWorkspaceHandoff.ets) 的 `desktopCompatibilitySettingsSection`。

## 三、交互差异与平台取舍

| 场景 | 功能判断 |
| --- | --- |
| 模型搜索焦点 | R809 同条件滚底对照中，桌面 WebUI 搜索框持有焦点，平板层级显示未聚焦。R811 已在平板完成键盘、触摸、鼠标三种进入方式的验证：键盘进入列表聚焦搜索框，Esc 逐级返回入口并回焦触发器，根菜单方向键与 Tab 可轮转；鼠标进入直接聚焦搜索框且不自动弹出输入法；触摸进入聚焦已选行，显式点搜索框才聚焦并唤起输入法。真机夹具与布局证据见本地 `dist/acceptance/r811-focus-device/`，验收后已覆盖恢复普通 QA 包并核对无夹具标记（`r811-restore/`）。不能把触屏不自动弹键盘视为搜索缺失。 |
| 模型选择后的回焦 | R810 已在平板双栏合成会话验证，主栏和嵌入栏各自收到选择结果并回到本栏按钮。真实业务右坞、账号目录和异步失败还需要独立验证。 |
| 时间线 | ArkUI 多一个切换到 WebUI 的入口。属于额外操作，保留与否由产品决定。见 [时间线面板](../entry/src/main/ets/desktop/DesktopTimelinePane.ets) 的 `desktopTimelineOpenWeb`。 |
| 内置浏览器 | ArkUI 使用 ArkWeb 页面，没有网页 iframe 的沙箱切换控件，当前拒绝网页权限申请。依赖网页授权的功能受到限制，不能据此认定所有 WebUI 宿主都会允许这些请求。见 [浏览器实现](../entry/src/main/ets/desktop/DesktopBrowserPane.ets) 和 [浏览器边界说明](parity-dock-20261209.md)。 |

## 四、还缺对照证据的功能

以下项目已有实现或局部测试。它们是验收清单，不能据此统计为缺失功能。

| 区域 | 需要验证的操作和结果 |
| --- | --- |
| 首页、账号、连接 | 从离线重连、切换账号、退出后再进入，核对工作区、通知和当前会话，不复用上一账号内容。 |
| 侧栏、工作区、多窗 | 搜索后切换、置顶、未读、归档及恢复，核对另一窗口同步和隐藏页面的焦点隔离。 |
| 输入、命令与权限 | 中文组字时按 Enter 不误发。逐项执行文件、目标、计划和权限动作，验证取消、拒绝与重试后的草稿及状态。 |
| 会话历史与工具 | 长历史分页、断线续传、并发工具、审批、停止与重试，检查事件顺序、重复消息和恢复位置。 |
| 附件、文件和预览 | 粘贴、上传失败重试、下载、PDF、Office、Markdown 和大文件滚动，核对导出内容与原文件是否一致。 |
| 右坞、终端、浏览器 | 不同会话分栏、切页签、收起再展开、重启恢复，核对输入焦点、草稿隔离、终端连接和页面返回栈。 |
| 设置、语音、无障碍 | 无效设置的保存与撤销、语音取消后输入区恢复、实体键盘导航和读屏动态播报。 |

## 核查范围与复查入口

- 本文是功能基线审计。未进行全功能真机遍历，未对手机壳层作同等覆盖。没有依据给出全局完成百分比。
- 原版源码位置均相对本地随包目录 `dist/core/work/dsh-core-0.3.0-rc.4+dshm.51/node_modules/@deepseek-ai/`。原生可追溯到本仓库 `entry/src/main/ets/`。
- 本地对照材料包括 `dist/acceptance/r809-match/summary.md`、`r810-device/focus-proof.json`、`r811-picker/measurements.json`、`r811-focus-device/`（设备布局、截图与构建校验）、`r811-restore/`（普通包恢复校验）和 `r812-merge/`（R812 平板构建日志与产物校验），除首项外同在 `dist/acceptance/` 下。材料不随仓库发布。
