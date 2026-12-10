# 原生工作台入口对照

桌面档的 ArkUI 主工作台与官方 WebUI 可以连接同一个宿主。下表列出原生入口和仍由 ArkWeb 或系统浏览器处理的入口。实现见 [桌面工作台](../entry/src/main/ets/pages/DesktopWorkspace.ets)和[切换位置的映射](../entry/src/main/ets/desktop/DesktopWorkspaceHandoff.ets)。

| WebUI 入口 | 原生工作台入口 | 有意留在 Web / 当前边界 |
|---|---|---|
| 设置：通用、模型、Agent 预设、插件、账号、云同步 | 侧栏或左下角菜单的「设置」打开原生设置浮层；分区按 handoff 表对应：`general`→`settings.general`、`models`→`settings.models`、`agent-presets`→`settings.presets`、`plugins`→`settings.plugins`、`account`→`account`、`dshm-cloud-sync`→`dshm-cloud-sync` | 通用设置打开期间会跟随同一宿主的个性化推荐和会话日志变动。原生设置标题栏的「在 WebUI 打开」直达当前已映射分区。原生与 WebUI 互跳时保留当前分区。映射表之外的设置分区仍在 WebUI 兼容模式中使用 |
| 远程连接 | 设置中的原生远程连接分区提供地址、链接操作及可用的配对选项 | 应用内兼容 WebUI 采用桌面模式，远程连接入口保留在原生设置 |
| 账号：登录 / 退出、首次引导、余额与通知 | 左下角账号菜单直接登录或退出。退出前账号状态读取失败时提供重试与取消；原生引导、余额显示与账号通知 | 更多账号信息、用量与充值走系统浏览器；反馈问卷也由系统浏览器打开 |
| 插件与客户端槽位：列表、包、运行条目和市场 | 侧栏与设置里的「插件」进入原生管理页。运行条目可按模块或条目 ID 筛选，并显示宿主运行状态及启动诊断。运行条目和插件包的组件列表都显示运行状态，键盘切换开关后保留焦点；已支持的列表、详情与市场位置随切换保留。从安装列表的插件包或市场结果打开详情，再返回时恢复原滚动位置和入口焦点。从更多实验插件返回安装列表时，也会回到原来的「更多」按钮。市场详情的版本、兼容性和来源信息提供中英文案。取消市场列表里的安装确认后，焦点回到原「选择版本」按钮 | 插件清单、更多实验插件及包详情都可用「在 WebUI 打开」进入同一宿主的原版插件页，并保留当前位置。原版 WebUI 渲染插件注册的 React 界面 |
| 自动化任务 / 计划任务 | 原生任务页支持筛选、搜索、手动创建和查看投递记录。编辑器、规则及投递菜单提供中英资源 | 需要 Web 的任务界面通过 WebUI 兼容模式打开，筛选、查询、任务与记录位置随 handoff 保留 |
| 关于 / 开源组件声明 | 工作台菜单里的「开源组件声明」按需打开[随包声明面板](../entry/src/main/ets/view/AboutPanel.ets)；版本信息可在设置查看 | WebUI 顶栏的关于菜单保留版本和开源声明两个入口 |
| 独立会话子窗 | 带 `dshWindow=session` 的会话窗冷启动直接落原生工作台（页面判定见 `entryability/EntryAbility.ets` 的 sessionNativeWorkspace 分支），会话 id 由窗口参数给出；窗口内按同一宿主打开该会话，主工作台内的子智能体按父子会话地址打开，支持的切换可带上祖先链 | 原生侧目前只有通知与外部 want 会发起会话窗（`platform/src/main/ets/window/WindowRegistry.ets` 的 openSessionWindow / openRoutedWindow），应用内没有「在新窗口打开」入口，因为 WebUI 也没有该入口；缺少会话 id 或窗口不是 MAIN / SESSION 时仍保持既有 Web 兼容路径 |

## 第三方 WebUI 插件复核（2026-12-10）

在 MatePad Edge 的独立 DSHM 调试应用中，通过原生插件页安装并启用原版发布包。

| 插件 | 版本 | WebUI 兼容模式实测 |
|---|---|---|
| Better Sidebar | 0.33.0 | 从原生包详情进入 WebUI，保留 Better Sidebar 详情。打开原版设置中的「侧边卡片」，确认渲染说明和侧边栏工具开关。 |
| 深海女仆工坊（Maid Atelier） | 0.2.0-alpha.1 | WebUI 插件页显示原版的装饰边框、侧栏插图和按钮样式。 |

插件继续使用原版 WebUI 的 React 和 DOM。原生工作台负责插件管理和跳转。

### ArkTS 设置中的原版插件页面（2026-12-10）

在「设置」中选择「插件界面」，然后选择插件注册的设置分区。分区名称与选择控件由 ArkTS 设置面板呈现。右侧嵌入同一宿主的原版运行时，使用官方的 `settings.section.view` 工厂渲染插件组件。

MatePad Edge 的隔离 QA 包已验证原版 Better Sidebar 0.33.0 的「侧边卡片」出现在原生设置内。宿主自己的预览版说明在嵌入视图中跳过，普通 WebUI 沿用引导。辅助功能树验证了原生设置容器和插件正文同时存在，并且启动授权参数未出现在其中。

当前嵌入范围为设置分区。会话右侧栏、插件主页面和影响整页 DOM 的皮肤仍需分别接入和复核。

## 窗口三键

右上角最大化/最小化/关闭由系统装饰绘制，配色必须跟随当前外观。EntryAbility 的配置更新回调在收到外观变化后重放窗口外观（窗口底色、状态栏与三键配色）；实时深↔浅切换后三键分别变白/深，浅色标题栏上可见（2026-12-08 真机）。

## 设置页

从侧栏 / 菜单 / 快捷键无显式分区打开设置时，一律落在第一项「账号与余额」；账号状态未确认或未登录时先显示「通用设置」，确认已登录后再切到账号页。显式入口（账号通知、模型、插件详情等）仍然直达对应分区。

每次打开设置浮层都会在打开动作开始时预取第一项「账号与余额」（`account/getProfile` 与 `account/getBalance` 并发），与弹窗动画并行，不排在弹层完全展开之后，打开失败也不丢这次加载。飞行中的请求会复用；结果与当前快照一致时不再发布，设置卡片与侧栏账号入口不会因此重绘。开设置不再强制立刻读一次账号通知，通知沿用宿主给出的 `nextPollAfterSeconds` 调度，只在轮询链未运行时补启动。

## 原生控件材质

entry 里全部 17 个 `Toggle({ type: ToggleType.Switch })` 声明点显式挂 `systemMaterial(controlMaterial())`
（API < 26 时 `controlMaterial()` 返回 undefined，等于走组件默认效果）。官方口径：`ToggleType.Switch` 传入的材质参数
只作开启标记，实际视觉由组件内部预设（滑块大小 / 样式 / 阴影），随设备算力档位变化；`ToggleType.Checkbox` 未适配；
`Button` / `ChipGroup` / `SegmentButton` 的材质只在 Navigation 标题栏或横向 Tabs 底部 TabBar 生效，内容区设置不生效。
真机（MateBook 14 2in1，API 26）实测 `uiMaterial.isImmersiveMaterialSupported()=false`、`getMaterialInfo().state=DEFAULT`、
`getGlobalMaterialLevel()=SMOOTH`，该机当前不出任何沉浸材质（现有弹窗 / 菜单 / 输入卡同样无材质），因此开关外观无变化。

浮层材质已补齐到四类声明点：自定义弹窗（`openCustomDialog` / `showAlertDialog`）、半模态（`bindSheet`，含
`harmonySheetOptions` 助手）、气泡（`bindPopup`）、悬浮提示（`bindTips`）全部带 `systemMaterial`
（弹窗 / 半模态 / 气泡 / 提示用 `dialogMaterial()`；菜单类沿用 `desktopMenuOptions(...).systemMaterial`）。
弹窗的底部按钮与关闭按钮坐在材质面上；bindSheet 的系统关闭按钮跟随 sheet 材质。官方口径下普通 `Button`
自身挂 `systemMaterial` 只在标题栏 / 底部 TabBar 生效，弹窗内容区里的按钮不生效（超出范围时日志会打
`Material inactive: out of scope`）。

## 会话输入卡

支持系统沉浸材质的设备上，已有会话的输入卡和目标、待办、时间线、队列停靠条位于横向底部 TabBar。卡片使用 ArkUI 厚材质，输入卡的圆角边界由独立外阴影勾勒。交互形变用于加号、可用的发送主键和返回最新按钮。发送主键以灰色呈现禁用态，以品牌蓝呈现可用态和发送进度。正文列表在 TabBar 外，可以滚到卡片下方，并按底栏实测高度预留末尾空间。审核、修复和发送提示为正文单独留位。工作台使用应用级深浅色配置。

## 交互菜单

菜单统一走 `desktopMenuOptions`：THICK 系统沉浸材质 + WebUI 的 `--dsw-radius-md`（12px）外框。
命令面板和模型选择弹层用 `CustomPopupOptions.radius = 12`；右键、选区、附件、文件与终端菜单补齐 `borderRadius: 12`。
使用量/上下文统计弹层按 WebUI stat-dialog 用 `--dsw-radius-lg`（16px）；统计弹层显式清掉默认 `popupColor`，深色下由系统材质呈现玻璃底色，不再被默认白底盖住。
真机核过输入卡加号命令菜单、会话「更多」菜单、会话标题长按菜单（12）、上下文 1% 弹层（16）与 203 tok/s 会话统计弹层（16）的材质和圆角。
compact 用量胶囊原先把点击降级为提示，现改为可点击打开同一详情弹层；真机已取证「会话统计 / 203 tok/s」。

## 长会话性能（2026-12-08 本轮）

把 818 事件的长会话夹具作为裸 `session.v4.jsonl` 放进 `dsh/home/sessions/<project>/<id>/` 后，工作区能扫到该目录，
但宿主会话索引不接受这条无索引记录，工作区列表连接断连。改用夹具自带的 `session.v4.jsonl.zstd`（1 MB）后，
会话被索引并可在原生工作台打开（末尾为「V25 MatePad cold-read tail reply」），事件量仍为 818。
结论：长会话测试数据要落压缩代；裸 JSONL 会拖坏列表。该会话留在设备上供后续性能对照。

分段计时（真机 hilog，三次冷启动）：客户端 `desktopTranscriptRows` 为 0–1ms（只有 6 个可见行），
打开会话时出现两次相同的投影 RPC（冷 147ms + 32ms，约 180ms 的宿主往返）。`DesktopConversation.loadSelection`
增加按 endpoint+args 的并发单飞后，两次调用合并到同一 Promise，真机日志显示 `shared=1`、两者同一时刻完成，
一次 RPC 冷约 155ms（等待方 54–63ms），宿主投影工作量减半。Native C++ 在这条路径上没有收益：重活在宿主投影，客户端投影不到 1ms。

优化前后各 5 次冷启动（同一 818 会话、同签名包、右侧停靠打开）：尾回复首帧基线 164/166/167/172/165ms（中位 166ms），
单飞版 169/170/169/170/170ms（中位 170ms）；首帧由原生缓存先绘，差异在宿主投影：双订阅时基线出现两次 RPC（49+141ms），
单飞版合并为一次（`shared=1`，约 141ms），省掉一次宿主往返、投影工作量减半，首帧无回退。

### 400 轮会话的真机滚动帧率（2026-12-10）

以 [会话夹具生成工具](../tools/perf/generate-device-session.mjs) 生成 400 轮、20,000 个执行步骤、61,200 条事件。Zstd 文件按独立的头部帧及每轮一帧写入，由原版宿主识别。原生工作台打开该会话并显示第 400 轮第 50 步的合成正文。

MatePad Edge 的屏幕模式为 120 Hz。使用 [帧率分析工具](../tools/perf/measure-harmony-scroll-frames.mjs) 读取 RenderService 上屏栅栏完成事件，采样范围为会话正文内手指按下至松开。三次滚动的整段帧率为 113.53、115.19、114.09 FPS。帧间隔 P95 为 8.77–8.82 ms，三次各有一个达到 16.67 ms 的间隔。采样覆盖最近一页的滚动，未纳入向旧页加载及流式生成。


## 切换与草稿（当前行为）

- 从工作台切到 WebUI 时，若当前会话有草稿文字、引用、附件或正在等待的发送，先弹确认「切换到 WebUI？」：草稿不会带入 WebUI；已保存的草稿可回原生工作台继续；未保存的内容可能丢失，附件可能需要重新添加；仍在等待的发送会在切换后取消。
- 选「留在原生工作台」取消切换，选「继续切换」才导航；页面、宿主或会话在确认期间发生变化时也会放弃切换。
- 从 WebUI 回工作台时，当前编辑器有文字、结构化引用或待发送附件时先提示。选择「留在 WebUI」可以继续编辑，选择「继续切换」才导航。会话、子会话地址、插件、任务和设置位置仍随切换恢复。草稿按各界面的会话分别保存。

## 范围说明

- 普通平板、手机和折叠设备沿用各自的 WebUI。
- 工作台内置浏览器用于浏览网页，网页权限请求默认拒绝。
- 视觉与交互验收按实际设备、窗口和页面分别记录。
