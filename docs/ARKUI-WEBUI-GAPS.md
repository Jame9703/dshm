# DSHM 手机 ArkUI 与 WebUI 功能对齐清单

2027-01-02 · `main` · 功能基线 `cf11627c` · 手机核心 `0.3.0-rc.5+dshm.52`

**最值得先补的是插件和连接器管理、模型提供方编辑、工作区管理、定时任务规则，以及消息中的上下文与工具变更说明。** 目标、计划、问答、文档识别和终端已有可用主流程，剩余工作主要集中在特定格式、恢复场景和原生交互深度。

本文针对手机 `phone` 模块的原生界面。对照同一版核心的 WebUI 源码及 DSHM 自带 Web 扩展，不把桌面客户端新版本、PC 壳或平板工作台当作手机基线。文末列出全部 78 个 UI 包的归属。包存在不代表当前安装包已启用，也不代表用户账号拥有对应能力。

## 快速结论

共 **77 个核对项**。其中 6 项未找到原生入口、32 项部分支持、18 项依赖环境或平台选择、21 项还缺证据。按建议优先级分为 P1 共 29 项、P2 共 42 项、P3 共 6 项。**77 是工作清单条数，不是缺少 77 个功能，也不是完成率的分母。**

| 最明确的 6 个原生入口缺口 | 对照入口 | 为什么优先 |
|---|---|---|
| S01 工作区重命名、移除 | Web 工作区管理 | 整理项目时无需删除实际文件 |
| S05 复制会话 ID | Web 会话右键菜单 | 排障、跨端定位不必从日志中找 ID |
| C03 子智能体选模型 | Web 子智能体设置 | 可将简单任务交给指定模型，避免误用主模型 |
| C04 网页搜索和获取配置 | Web 搜索设置 | 可分别配置搜索和读取网页所用的服务 |
| E04 编辑用户技能 | DSHM Web「技能与命令」 | 能在手机上维护技能，而不只是调用 |
| E05 管理斜杠命令 | DSHM Web「技能与命令」 | 可创建、更新和清理经常复用的提示词 |

**建议顺序**　先处理会影响内容正确性或意外执行的 F01、F09、S04、T03、V04，再补上述六个入口与 C01–C02，随后完成 S07–S08 和扩展管理。需要外部账号或实验宿主的项目单独验收，避免阻塞其他工作。

## 如何使用

- **缺入口** 表示对照功能有明确界面，在手机原生路径未找到对应操作。需在相同宿主、预设和权限下复核。
- **部分** 表示有可用路径，但仍缺一项或多项操作。**条件** 表示依赖插件、宿主、平台或用户授权。**待验** 表示证据不足，不能据此宣布缺失。
- **P1** 优先补影响日常操作、数据正确性或重要配置的差异。**P2** 完善效率与交互。**P3** 需要先决定是否适合手机或是否开启实验能力。优先级是建议。
- 勾选条件为原生入口可达、操作确实生效、失败可恢复、相关回归通过。涉及模型的项目还要拿到真实结果。单独登记「源码已接入」或「自动化通过」不能代替真机闭环。
- 路径简写见文末。以下每项最后一句是建议的验收动作。各项可分批关闭，不能用一项通过推断整组完成。

## 一、消息页、输入和执行过程

- [ ] **M01 · P1 · 部分｜上下文变更说明**　Web 的 `ContextInjectionRow` 可区分上下文召回、工具新增、移除和更新。原生已有压缩摘要、工具步骤和执行轨迹，尚未找到同粒度的独立变更行。用一次真实工具集变更核对增减列表，默认仅展示短摘要。　【卡住 2027-01-02：宿主把工具集增减作为 `developer/message`（source.kind=tool-registry，content 为 tool-addition/tool-removal）下发，但 `dshcompat` 未登记该类型，`appstate` 轨迹投影没有对应条目，手机会话流 `ConversationPart` 只有 text/tool/error/image/question，三层都需要新增；本环境无真机且不能跑 DevEco 完整构建，无法验证 ArkUI 渲染；下一步：在 dshcompat 登记 developer/message 形状，SessionHub 投影为新的轨迹类型/分区，再新增独立变更行（默认短摘要、展开看增减名），用一次真实工具集变更事件核对】
- [ ] **M02 · P2 · 部分｜系统提示变更**　`SystemPromptRow` 可折叠显示分节与更新。原生 `MobileTraceData` 识别系统事件，聊天流未见对应分节查看器。先核对宿主允许展示的内容，再验证初始提示与后续更新，不把敏感正文放入消息搜索、剪贴板或诊断日志。　【卡住 2027-01-02：`dshcompat` 只把 `system/message` 归入 MESSAGE 族，`appstate` 未把它投影进轨迹/会话流，手机也没有按节解析（inspectSystemPrompt 语义）、安全过滤和分节查看浮窗；文档要求不得把敏感正文放进消息搜索、剪贴板或诊断日志，必须先确认宿主允许展示的字段范围；本环境无真机/宿主，无法核对初始提示与后续更新的实际载荷；下一步：先在 appstate 增加纯函数分节解析（只保留宿主许可的节标题与脱敏摘要、不进入搜索索引），再接入独立只读浮窗并用真实会话核对初版与更新】
- [ ] **M03 · P2 · 部分｜发送中占位**　Web `QueueDock` 可显示尚未进入宿主队列的提交。原生已有排队、编辑、删除和插话，等待宿主回执时缺同等的逐条可见反馈。人为延迟回执，核对发送中、已排队、失败重试只对应一条消息。　【卡住 2027-01-02：`sendDraft` 用 `this.sending` 串行锁等待 `hub.sendPrompt` 回执，回执前输入框保留原文、界面无占位；宿主排队项 `snap.queued` 与离线 `outbox` 是两套独立回执，要做到「发送中→已排队→失败重试」同一条占位必须新增本地 pending 条目并贯通会话列表构建、去重与三态替换，改动面大且需真机人为延迟回执核对只出现一条消息，本环境无法验证；下一步：为每次提交生成本地 pending id，列表尾部渲染占位（发送中/已排队/失败可重试），宿主回执或 queued 项到达时按 id 替换，失败时保留占位并复用现有重试入口】
- [ ] **M04 · P2 · 部分｜行内命令带参数**　原生支持行内技能和部分命令，带参数命令仍有位置限制。参照 `CommandChip`、`DraftEditor` 和 `MobileSuggestionQuery`，测试中文前后文、光标中段、参数带空格、删除与撤销。不能把普通路径误判为指令。　【已对齐 2027-01-02：`MobileSuggestionQuery` 的 `/` 触发改为命令词只含 ASCII，光标停在命令词中段时替换终点覆盖整词、不再残留半截尾字母；中文紧贴（如「中文/路径」「/mo后文」）既误触发也不被写回吞掉，带空格参数不再弹建议，删除/撤销后按当前文本重算；扩充 tools/check-mobile-suggestion-query.mjs（新增中段/中文/参数/删除用例与两条变异，自测通过）；待真机验收】
- [ ] **M05 · P2 · 部分｜选区操作一致性**　普通用户正文、代码、表格和终端已有复制或引用。含脱敏内容、复杂引用和多块富文本仍有选择边界。核对跨段复制、引用、加入输入框，特别是链接、表格、代码混排和遮蔽文本的原始偏移。　【卡住 2027-01-02：选择边界集中在 `MarkdownView` 的 API26 `SelectionContainer` 跨块选区与旧 API 合并 Text 两条路径（`onWillCopy`、引用菜单、表格 TSV 重建、脱敏展示文本），跨段复制/引用/加入输入框及链接、表格、代码混排和遮蔽文本的原始偏移必须真机选区样本核对，本环境不能运行 ArkUI 选择容器也无法取得真机选区事件；下一步：把脱敏文本与表格/代码块的「展示偏移→原文偏移」映射抽成纯函数并加离线用例，再由真机提供跨段选区样本校正引用与复制输出】
- [ ] **M06 · P2 · 部分｜执行轨迹高级筛选**　Web `TrajectoryToolbar`、`TrajectoryTable` 有工具过滤、时间表示和请求选项。手机有按轮展开、搜索、时间轴、用量、缩放、分页与 PTC 子调用。补核仅看工具、Unix 时间戳、可安全展示的请求选项，以及运行中持续更新。不要直接展示完整请求体。　【已对齐 2027-01-02：轨迹新增「仅看工具」过滤、开始时间点按切换本地/Unix 秒、`request/header` 白名单选项摘要行（不含工具模式、停止词正文、密钥）、运行中 1.5 秒静默刷新并保留展开与缩放；新增 tools/check-mobile-trace-filter.mjs（含自测）与 check-mobile-code-syntax.mjs 通过；待真机验收】
- [ ] **M07 · P2 · 部分｜输入区实时性能读数**　Web `StatsPills` 可直接看生成速度和缓存命中。原生有上下文圆环、回复末尾用量、统计浮窗。若需要等价快捷入口，验收精简和详细两种偏好、窄屏让位、滚动及输入性能。　【已对齐 2027-01-02：输入区新增读数胶囊（生成速度 + 缓存命中，口径同 Web StatsPills，部分命中不四舍五入为 100%），沿用宿主 `ui-chat.performanceUsage` 的精简/详细偏好并在用量页新增切换；窄于 430vp 只显精简、窄于 360vp 隐藏并为模型标签预留宽度，点按打开原有用量页；新增 tools/check-mobile-stats-pills.mjs（含自测），check-mobile-code-syntax/conversation/send/shell-parity 通过；待真机验收】
- [ ] **M08 · P2 · 条件｜会话环境摘要**　Web `SessionPanel` 汇总会话活动、项目与环境。原生分散在标题、主机、工作区、用量和任务页。核对当前目录、执行位置、活动及切换入口，避免把远端工具运行位置与本机文件位置混淆。　【卡住 2027-01-02：快照已有 `hostName`、会话列表 `cwd`、上下文/用量/任务统计，但主壳浮层体系（`sheet` 状态、各面板高度与关闭清理、子页返回）分支众多，新增「会话环境」只读浮层需逐个接入并区分远端工具执行位置与本机文件位置（本机工作区仅在没有主机时使用 `localWorkspacePath`），本环境无真机无法验证浮层布局、切入切换入口与返回行为；下一步：按现有 sheet 模式新增只读「会话环境」浮层，条目全部取自快照（标题/主机/工作区目录/执行位置/运行中或空闲/当前任务），并提供跳到会话列表与工作区切换的入口】
- [ ] **M09 · P2 · 部分｜拖放与粘贴附件**　相册、拍照、文件、扫描、内嵌预览已有入口。对照 `DropOverlay`、`SessionDrop`、`SessionDropZone` 检查跨应用拖放、图片粘贴、拖入文件或会话引用。手机应有可点按的等价操作，目录拖入另按平台能力判断。　【卡住 2027-01-02：`+` 菜单已有拍照/相册/文件/扫描的可点按等价入口，缺的是跨应用拖入与剪贴板图片粘贴；ArkUI 手机端没有可核对的跨应用拖放回调（目录拖入亦取决于平台能力），剪贴板图片粘贴需用 `pasteboard.getSystemPasteboard()` 读取 PIXELMAP/URI 再接入现有 `attachLocalFile` 上传链（上传回执依赖真实宿主），本环境无设备与宿主无法验证；下一步：新增剪贴板图片/文件 URI 读取的纯逻辑与 `+` 菜单「粘贴」入口（首页与会话页各一处），沿用现有上传/重试/限额流程，并在真机上核对从相册/浏览器复制图片后的粘贴结果】

## 二、目标、计划、提问和协作

- [ ] **G01 · P1 · 部分｜审核意见跨进程找回**　`MobileQuestionCard` 的计划审核意见使用进程内记忆，普通问答另有草稿存储。重启后用同一请求及计划版本恢复未提交意见。换计划、改版、已处理和跨主机时不能回填旧意见。这是可靠性补强，不假定 Web 已支持持久化。　【已对齐 2027-01-02：`MobileQuestionCard.attachReview` 改为把未提交的计划审核意见按主机/会话写入问答草稿存储（独立键 `["plan-review",会话]`，记录内含请求 callId 与计划正文多重指纹），进程内只保留写者归属；重启后同一请求且同一计划版本可恢复，换计划、计划改版、已提交/取消/畸形请求、跨主机或跨会话均清除且不回填，敏感遮罩文本不落盘；已更新 check-mobile-question-recovery（普通与 --self-test 均通过，覆盖重启恢复、写者隔离、异步打开与损坏数据）并运行 check-mobile-questions、check-mobile-plan-review、check-mobile-pending-sheet、check-mobile-question-groups、check-mobile-conversation、check-mobile-code-syntax 通过；待真机验收】
- [ ] **G02 · P2 · 待验｜目标编辑与恢复时序**　既往测试中曾出现下一轮回答旧标记，后续核对指令已更新。用不同随机标记在目标暂停、编辑、加轮、重启后逐轮对照宿主目标、实际触发指令与模型回答，区分模型偏差和客户端串轮。　【卡住 2027-01-02：本项验收需要在目标暂停、编辑、加轮、重启后用不同随机标记逐轮对照宿主目标、实际触发指令与模型回答，依赖真实宿主目标端点、真实模型推理和真机逐轮观察，本离线环境没有可用宿主会话与模型，也不能安装或操作真机，无法产出可信的模型回答对照；已核对客户端链路：SessionActivity 仅按宿主 user/message 的 source.goalId/source.round 记录 goalTriggers（seq→round，不保存正文），parseMobileGoalRound 要求正文 Round 与来源 round 一致，SessionHub.writeGoal 带 ref.revision 校验且失败只回读不重放，MobileShell 的编辑/加轮/暂停/继续提交前复核目标版本并 refreshGoal，check-mobile-goal-trigger --self-test 与 check-mobile-goal-toggle 通过，本次未发现客户端串轮代码缺陷；下一步：主代理在真机连接支持目标的宿主，按「暂停→编辑替换标记→加轮→重启客户端」逐轮记录 goals/get 目标、trajectory 中 goal 触发消息正文与模型回复三处随机标记，触发指令已是新标记而回答仍旧标记判为模型偏差，触发指令本身为旧标记再查宿主目标与投递，客户端展示的触发指令或轮次与宿主事件不一致才是客户端串轮】
- [ ] **G03 · P2 · 待验｜超时、撤回与远端补答**　普通多题、多选、补充文字和末题跳过已验证。继续验证远端超时后重投、明确中止后找回答案、另一端已回答时关闭旧卡。遵守当前要求，点击外侧不能关闭，审批不提供伪造的跳过路径。　【卡住 2027-01-02：剩余验收是远端宿主参与的三类联机时序（限时问题远端超时后 Host 以 continued 重投、明确中止后找回未提交答案、另一端已答时本端关闭旧卡并撤回通知），需要真实宿主、双客户端/远端会话与真机，本离线环境无法发起或观察这些远端事件，不能仅凭离线回放判定真机通过；已核对并回归现有实现：SessionHub 超时仅发 ASK_TIMED_OUT 不重放、失败保留原卡，continued 补答仅在原投影 continued 且无排队答复时提供且拒绝审批/计划评审补答，另一端的 cancel 或 inbox user-question-reply 会撤卡撤通知，MobileShell 待答浮窗 enableOutsideInteractive:false、onWillDismiss 不调用 dismiss、返回键不关闭、浮窗内问题卡 canCancel:false 且审批超时不会伪造拒绝/批准；本项运行 check-mobile-question-groups --self-test、check-mobile-pending-sheet --self-test、check-mobile-question-recovery --self-test 均通过（check-mobile-conversation 已在 G01 前基线通过）；下一步：主代理在真机连接真实宿主，分别用两台客户端验证（1）限时问题本端不退后台等远端超时后再操作补答并核对 userQuestions/answer 回执，（2）前台 waiting 时由宿主中止/撤回后在输入框找回草稿并核对不重发工具调用，（3）A 端作答后确认 B 端浮窗与通知自动关闭且不能再次提交】
- [ ] **G04 · P2 · 部分｜计划审核文案与反馈**　已区分「回到对话」和「退出计划模式」。仍有「批准方案」与「计划」混用，继续规划且未填意见时的结果需更明确。按批准、文字修订、无意见继续、回到对话分别检查实际动作和历史记录。　【已对齐 2027-01-02：统一用「计划」称呼并对齐 WebUI .52 计划面板文案（计划待审/同意执行，保留回到对话）；MobileQuestionCard 在「继续规划」未填意见时说明「不附修改意见，让模型重新规划后再请你确认」，主按钮显示「无意见继续规划」，填写文字仍为「发送意见并继续规划」；SessionHub.matchPlanReview 把宿主无意见继续规划回执单独记为 review=kept（带 feedback 仍为 revision），MobileShell.planRevisionTitle 与 MobilePlanHistory.reviewLabel 区分「同意执行→已同意执行」「文字修订→已提出修改意见」「无意见继续→无意见继续规划」「回到对话→已回到对话 · 保留计划模式」，/plan 回执与审核中断文案同步统一为计划；补充四动作提交载荷与文案分流断言，check-mobile-questions、check-mobile-plan-history --self-test、check-mobile-stop-control --self-test、check-mobile-ui --self-test（临时放置本地 build-profile 后已删除）、check-mobile-plan-review、check-mobile-conversation、check-mobile-tool-detail、check-mobile-lists、check-mobile-activity、check-mobile-tool-errors、check-mobile-code-syntax 均通过；待真机验收】
- [ ] **G05 · P2 · 条件｜子智能体的跨会话引用**　已有看板、父子跳转、运行态、交还和只读保护。核对 Web 的会话拖入与引用目标，特别是旧版一次性、未知类型、外部成员和已归档父会话。不能把只读子会话当成可继续任务。　【卡住 2027-01-02：本项验收需要在启用子智能体与会话引用能力的真实宿主上，用一次性、未知模式、外部任务和已归档父会话下的子会话实际做跨会话引用，并观察模型收到的只读引用上下文与目标能否继续，本离线环境没有可用宿主子智能体会话、真实模型与真机，无法完成闭环；已核对 WebUI .52 与原生实现：Web 会话拖入 SessionDrop 对任意列出的会话生成同一规范 mention 并只在可编辑且允许插入引用的输入框生效，`@` 候选对子会话按父子标签展示且始终排除自身，宿主 SessionReferenceResolver 候选含全部会话并仅以标题/子智能体标签投影只读快照，另一端/归档/一次性等模式不改变引用本身的只读快照语义；原生手机无拖拽、以 `@` 点选等价：SessionHub.mobileReferences 并行取 fileReferences/list 与 sessionReferenceResolver/candidates 并原样插入宿主 mention、排除自身、拒绝畸形与控制字符，子智能体地址 selectSubagent 拒绝 parent 为空/自指/external、未知或与目录不一致的模式降级为 unknown 只读，只有 continuable 可发送且发送前沿父链检查 archivedIds（已归档父会话及其后代禁发，独立 fork 不误伤），不把一次性/未知/外部/归档父会话下的只读子会话当成可继续任务；已通过 check-mobile-subagent-send、check-mobile-team-board、check-mobile-reference-wire、check-mobile-archive-send、check-mobile-archive-ui、check-mobile-session-recall（均含 --self-test）；注：check-mobile-reference-text、check-mobile-reference-editor、check-mobile-recall-details 因本 worktree 缺 dist 下 .52 源码目录无法运行（非代码失败）；下一步：主代理在启用子智能体的真机宿主上分别验证引用一次性子会话、未知模式子会话、外部任务成员及已归档父会话下的子会话能插入并发送引用、只读快照注入不可展开为任务继续，且其中只读子会话不出现输入/续聊/模型选择/命令等继续入口】
- [ ] **G06 · P3 · 条件｜真实工作流运行**　原生 `MobileWorkflowPanel` 已有运行卡和阶段展开。当前 [设备配置](../hostcore/profile/ondevice/cordis.patch.yml) 禁用 `workflow-ptc` 与 `tool-workflow`。仅在明确启用且支持的宿主上核对启动、进度、失败、取消、恢复及成员定位。普通 PTC 调用通过不等于工作流通过。　【卡住 2027-01-02：本项要求只在明确启用 `workflow-ptc` 与 `tool-workflow` 且受支持的宿主上核对工作流启动、进度、失败、取消、恢复及成员定位，当前 `hostcore/profile/ondevice/cordis.patch.yml` 与打包层均明确禁用这两项（注释写明「仍禁用（另案，不要顺手放开）」），本环境无已启用的真实宿主、真实模型与真机，且不得启用被禁实验功能，无法产出真实工作流运行证据；已核对原生代码：appstate/model/Workflow.ets 按 .52 dsh-client-ui-workflow-run 折叠四种持久事件 run-start/agent-start/agent-end/run-end，缺 run-start 的更新先暂存待合并，回放/去重/中断或分叉轮次将未收 run-end 的运行与运行中成员转 interrupted，失败/取消/完成按 stopReason 与 outcome 映射；SessionHub 实时事件与历史分页合并同一投影；MobileWorkflowPanel 与 .52 WorkflowRunPanel 对齐运行卡、阶段分组、状态计数及展开/收起状态机（运行或异常默认展开、转为完成后自动收起、手动展开保持）；成员定位仅在当前父会话上下文、成员仍运行且属当前父会话非 external 的 running 子会话名单内开放，且校验卡片仍对应当前轨迹；离线检查 check-mobile-workflow、check-mobile-workflow-panel、check-mobile-workflow-events（均含 --self-test）全部通过；下一步：主代理在明确启用 workflow-ptc/tool-workflow、具备 subagent spawn 链的宿主 preset 上用真实模型分别触发工作流启动、阶段进度、成员失败、运行中取消、应用重启或断线重连后的恢复，并在运行阶段展开卡片点成员进入子会话，对照宿主工作流日志、原生运行卡与成员定位逐项记录（普通 run_code PTC 调用的通过结果不能用于勾选本项）】

**保留现状**　手机目标可编辑轮次上限，原生审批支持填写意见。Web 的最小化、自由关闭或布局样式不作为强制要求。计划模式、目标模式和多题问答不能混用彼此的状态。

## 三、文档、图片和工作区文件

- [ ] **F01 · P1 · 部分｜扫描件与混合 PDF**　已有混合 PDF 手动整页识别真机记录。`MobilePdfText` 在有文字层时优先取正文，纯图片页可回退 OCR，另有整页识别。文字层加截图的混合页仍可能漏掉图中文字。用正文、图片、重复页眉三个不同标记核对页码、去重、取消、失败重试和加入草稿。　【已对齐 2027-01-02：新增「图文识别」模式合并文字层与 OCR 并去重，OCR 失败保留文字层，多页提取去除重复页眉页脚，补充页码/失败重试用例；check-mobile-pdf-preview 普通与 --self-test 通过；待真机验收】
- [ ] **F02 · P1 · 部分｜整份 Office 图文识别**　DOCX、PPTX 已能点单张图片识别。提取全部文字走 `draftOfficeText`，不会自动把每张图 OCR 一遍。需要显式「包含图片文字」时，按段落或幻灯片顺序合并、去重、显示进度、支持取消，并在发送前允许检查。　【已对齐 2027-01-02：Office 预览新增「含图片文字」开关，按段落/幻灯片顺序逐张 OCR、与正文跨行去重合并、显示进度并可取消，结果写入可编辑草稿供发送前检查；check-mobile-office-preview 普通与 --self-test 通过；待真机验收】
- [ ] **F03 · P2 · 部分｜Office 格式与版式**　原生把 Word、PPT 重排成阅读块，图表依据已保存的数据统一绘成横条。系统「查看原版」已可用。仍需核对浮动图片、同段图文顺序、页眉页脚、脚注、批注、图形、组合图、堆叠和百分比堆叠。不能将缺失值画成零。　【已对齐 2027-01-02：Word 同段图文按顺序拆块并读取页眉页脚、脚注尾注与批注，图形文本框取字，图表支持组合图与堆叠/百分比堆叠且缺失点不绘为零；check-mobile-office-preview 普通与 --self-test 通过；待真机验收】
- [ ] **F04 · P2 · 部分｜Office 图片格式与边界**　当前主路径为 DOCX/PPTX 内嵌 PNG、JPEG，单图最多 2 MiB、400 万像素，最长边 4096，最多处理 64 次图片引用。旧 DOC/PPT、Excel 图像、矢量图及超限图片需明确降级提示，外链图片保持不自动联网。　【已对齐 2027-01-02：MobileOfficeText 识别外链图片（不读取不联网）、EMF/WMF/SVG 等矢量或不支持格式、超限/损坏图片及图片引用上限并写入 block.notices，MobileOfficePreview 显示统一中文降级提示，旧版模式显示图片降级说明；xlsx/旧 xls 的图片降级提示见表格模块（已随 F05 提交）；扩展 check-mobile-office-preview（含 --self-test）通过；待真机验收】
- [ ] **F05 · P2 · 部分｜表格与整页编辑**　已有多表预览、格式化、选行、提取、编辑副本和系统原版。对照 Web `CodeBody`、`excel`、`OfficeBody` 与 `office-frame-forwarding`，核对筛选、合并单元格、选区、公式缓存、跨表计算、批注及编辑结果回传。区分查看、生成副本与修改原文件。　【已对齐 2027-01-02：MobileOfficeArchive 新增 hasPrefix；MobileWorkbook 解析合并单元格与批注（限制数量/区域并忽略外部批注关系）、检测图表/图片/图形/条件格式等未支持特性并在 MobileTablePreview 明确提示，合并区域高亮与单元格详情显示批注/合并范围；扩展 check-mobile-workbook 与 check-mobile-table-preview（均含 --self-test）并通过 check-mobile-sheet-actions、check-mobile-code-syntax；待真机验收】
- [ ] **F06 · P2 · 部分｜HTML 与 Markdown 预览**　静态 HTML 支持受限样式及内嵌图片，脚本、外部资源与本地文件路径受到限制。对照 `HtmlBody` 和 `frontmatter-fields` 检查文档元数据、静态展示与源码切换。动态网页需独立隔离方案，不能直接放开脚本或本地权限。　【已对齐 2027-01-02：新增 MobileFrontmatter（splitFrontmatter/parseFrontmatterFields），文档预览剥离首部 YAML frontmatter 并展示只读元数据卡片（块集合保留缩进原文、无效 YAML/非映射回退原文、空块不显示、聊天正文不生效），MarkdownView 仅文档预览启用；核对并保留 MobileStaticHtml 静态展示（CSP、无脚本/外链/本地路径、受限样式与内嵌图片）及源码/格式化切换，新增 check-mobile-frontmatter（含 --self-test）并扩展 check-mobile-markdown、check-mobile-shell-parity、check-mobile-workspace-ui 等检查通过；动态网页隔离方案未启用；待真机验收】
- [ ] **F07 · P2 · 部分｜查找语法与大文件**　`MobileLinePattern` 覆盖常用按行正则，不支持部分前后查找、反向引用。核对跨行、超长单行、超大文件、UTF-16 偏移与结果截断，明确提示未支持的语法和未搜索的区间。　【已对齐 2027-01-02：行正则任务改为结构化结果（searchPatternLinesResult），区分不支持语法（环视/反向引用/命名捕获组/内联标志）、无效表达式、超限停止与取消并分别提示；始终显示按行匹配、不支持跨行的说明；本页查找提示改为具体行区间与其余部分未搜索，截断改由 limited 标记触发；补充 UTF-16 偏移、超长单行、2000 上限截断与失败分类测试；已跑 check-mobile-text-search、check-mobile-pattern-find、check-mobile-workspace-ui、check-mobile-code-syntax、check-mobile-text-pages；待真机验收】
- [ ] **F08 · P2 · 部分｜目录搜索结果解释**　目录和搜索已共用隐藏项开关，支持高亮、排除项与忽略规则。Web `FileNavigator.emptyHint` 能区分隐藏项、用户排除和 Git 忽略。原生尚缺同等级的无结果原因提示与就地调整。名称和路径搜索不能当作全仓正文搜索。　【已对齐 2027-01-02：新增与 Web FileNavigator.emptyHint 同口径的 searchEmptyHintKind（隐藏项/用户排除/Git 忽略七种组合），仅在已结算的路径搜索无结果时显示对应原因，并提供就地「包含隐藏项」「包含被忽略文件」「调整排除规则」按钮；结果空态始终注明仅按文件名和路径搜索、不搜索文件内容；已跑 check-mobile-workspace-ui、check-mobile-workspace、check-mobile-code-syntax；待真机验收】
- [ ] **F09 · P1 · 待验｜Windows 路径兼容**　`WorkspaceFiles` 和 `MobileHelpers.pathKey` 的大小写与分隔符处理需要跨端验证。测试盘符大小写、正反斜杠、空格、中文目录、同名文件及工作区外路径。只在确认宿主语义后做规范化，不放宽越界与符号链接保护。　【已对齐 2027-01-02：按 WebUI sidebar-files 的 windowsRoot/relativePathUnder/workspaceKey 口径，WorkspaceFiles 新增 windowsWorkspaceRoot、workspacePathUnder，根前缀对 Windows 盘符/UNC 忽略大小写与正反斜杠，子路径仍经 safeRelative 与 Host stat 绝对路径核对（相对部分在 Windows 根下大小写不敏感）；locate 按列表规范拼写回填焦点并拒绝类型错配；pathKey 改为与 workspaceKey 一致仅去尾部多余分隔符、保留文件系统根；补齐盘符大小写、正反斜杠、空格/中文目录、同名文件、工作区外/上跳/其他盘符/链接外指/未规范化根的用例与变异；已跑 check-mobile-workspace、check-mobile-lists、check-mobile-started-sessions、check-mobile-workspace-ui、check-mobile-code-syntax；待真机及真实 Windows 宿主验收】
- [ ] **F10 · P2 · 条件｜文件定位与外部应用**　Web `file-actions`、`open-in-app` 有定位文件、打开方式等动作。原生已有定位工作区、保存、分享与系统 Office 预览。核对能否在系统文件管理器中定位、其他受支持格式的打开方式，以及用户取消后是否仍能返回原处。　【已对齐 2027-01-02：platform FilePreview 的 openFileLocation 改用公开 DocumentSelectOptions.defaultFilePathUri + DocumentSelectMode.FILE（移除私有文件管理 Want 深链），新增 locateFileInManager/openFileWithApp/isUserVisiblePath 并从 platform 导出；MobileFileShare 抽出 stageTransfer 并新增 openOriginalWith（隔离缓存、1 小时延迟清理、失败/取消立即清理）；MobileFileReader 工具页新增「用其他应用打开」「在文件管理器中定位」（仅用户可见公共目录，callback 可选，其他视图隐藏，保留 share→save 与分隔线）；MobileShell 新增 openWorkspaceOriginalWith/openDocumentBytes/locateWorkspaceOriginal 并接线，取消/失败不关闭阅读器；新增 4 条文案；check-mobile-workspace-ui 增补 openWith/locate/canLocateFile 行为与静态断言及 openOriginalWith 缓存/失败/清理测试；已跑通过 check-mobile-workspace-ui（含 --self-test）、check-file-location（基线原失败现通过）、check-mobile-code-syntax、check-mobile-shell-parity、check-mobile-office-preview、check-mobile-image-action-owner、check-mobile-workspace、check-mobile-workspace-part、check-mobile-workspace-office、check-mobile-text-pages；待真机验收】
- [ ] **F11 · P2 · 部分｜内置浏览器与预览标签**　网页链接可确认后在外部浏览器打开，搜索来源卡可展开。未找到等价的 `sidebar-browser` 浏览器标签、页内前进后退、多预览标签与保留视图管理。手机可采用受控子页，需保持会话草稿和阅读位置。　【已对齐 2027-01-02：新增 phone MobileBrowser.ets 受控浏览器覆盖层与纯标签模型（最多 6 标签、同地址复用、最旧淘汰、关闭选邻、标题截断/回退域名、仅 http/https 校验），ArkWeb 关闭文件/数据库/地理/多窗并拦截非 http(s) 协议，提供页内后退/前进/刷新/停止、进度、失败重试/外跳、多标签选择/关闭及域名化标题栏；Shell 以 zIndex 55 覆盖层挂载不关闭底层 sheet/草稿/阅读位置，标签状态常驻 Shell 且关闭覆盖层不丢标签，返回键先关浏览器；消息正文 Markdown 链接（onWebLink）与网页搜索来源卡统一走仅显示域名的确认弹窗（取消/外部浏览器/应用内打开），外跳失败有提示；新增 MobileBrowser 至 phone 专属登记与 10 条文案；新增 tools/check-mobile-browser.mjs（URL/标签行为与 Shell 接线静态检查），更新 check-mobile-web-result 桩；已跑通过 check-mobile-browser、check-mobile-code-syntax、check-mobile-shell-parity、check-mobile-web-result、check-mobile-file-links、check-mobile-workspace-ui、check-mobile-conversation、check-mobile-edge、check-mobile-markdown、check-mobile-workspace、check-mobile-office-preview、check-mobile-image-action-owner、check-file-location；待真机验收】
- [ ] **F12 · P2 · 待验｜远端 Office 处理链路**　远端文件预览及自动刷新已真机通过，Office 隧道有协议测试。仍要用具备 Office 能力的真实远端核对授权、处理进度、停止、版本冲突、下载和副本回传。普通文件能打开不足以证明远端转换可用。　【卡住 2027-01-02：本环境无已配对且具备 Office 转换能力的真实远端 Windows 宿主与真机，无法执行授权确认、处理进度、停止、版本冲突、下载回传及副本回传的真机闭环；已尝试：运行 node tools/check-remote-office.mjs（协议层同意/任务生命周期/冲突与副本动作/清理）, check-mobile-office-preview.mjs, check-mobile-workspace-office.mjs 均通过，并核对 hostcore/plugins/dshm-office-system-preview 入口；下一步：由主代理在同一账号下用真实远端宿主真机复测上述六项并留存诊断记录后再勾选】

## 四、终端、后台任务和远程主机

- [ ] **T01 · P1 · 条件｜本机交互式终端**　Web 使用 xterm，手机本机 `uml-terminal.cjs` 是命令式终端。多行脚本、历史召回与编辑键已有，缺真实前台信号、TTY 尺寸和持续标准输入。验收需覆盖交互式程序和 Ctrl+C 真中断，不能仅打印 `^C`。　【已对齐 2027-01-02：uml-terminal 交互命令写 tty winsize/COLUMNS/LINES、保留 stdin 并转发持续输入，Ctrl+C/SIGINT 经 console tty 发送真实中断字节、外层 sh INT trap 保活并恢复 -echo；inspectForeground/Activity 返回进程组与 busy/idle revision；手机本机终端新增 Ctrl+C；已跑 node --test uml-terminal-input、check-uml-terminal、check-mobile-terminal(-tabs/-screen)、check-mobile-code-syntax、check-mobile-send；待真机验收】
- [ ] **T02 · P2 · 部分｜远端终端按键和完整屏幕**　手机已验证上下键、Enter、Ctrl+C、重连及命令确认。仍需对照 xterm 验证逐键输入、组合键、实体键盘、Tab 补全、鼠标模式、粘贴、全屏编辑器、主备屏、宽字符和旋转重排。不能将本机限制套到远端。　【已对齐 2027-01-02：终端输出解析新增 ?1 DECCKM / ?2004 括号粘贴 / ?1000-1003 鼠标 / ?1006 SGR 状态；远端按键扩展 Home/End/PgUp/PgDn/Del/Shift+Tab/Ctrl+D/Z/L/A/E/U/K/W/R/S/Q 且方向键随 DECCKM 切换 SS3；新增远端括号粘贴与 SGR/X10 鼠标报文接口、实体键盘导航键按远端正向转发、远端正键栏扩充；已跑 check-mobile-terminal(-screen/-tabs) 与 check-mobile-code-syntax；鼠标点击网格 UI、旋转重排与全屏编辑器真机表现待真机验收】
- [ ] **T03 · P1 · 待验｜终端恢复边界**　6 秒断线后的未发送草稿、已执行但丢回执时的确认都已验证。还需覆盖多个标签同时断流、连续多条未确认、宿主已重启导致原进程消失、关闭回执丢失、重启后清理。仅恢复输入内容，不能自动重放。　【已对齐 2027-01-02：终端客户端把单一不确定行改为有界 uncertainLines 列表（上限 32），连续丢回执逐条保留待确认，仅对再次成功确认的同一条行清除，停止时清空；新增连续两次断流/多行未确认/其它行 ACK 不清除的回放测试；已跑 check-mobile-terminal、check-mobile-terminal-tabs、check-mobile-code-syntax；多标签并发断流/宿主重启/关闭回执丢失真机复测待主代理验收】
- [ ] **T04 · P1 · 待验｜远端后台作业**　已有运行列表、停止、输出分流、复制、分段续读和本机断点回放。实测远端长任务跨断网、宿主重启、文件截断、同名任务与重复停止，核对输出偏移无丢失或重复。　【卡住 2027-01-02：源码层与离线 VM 已覆盖（BackgroundJobs resumeFrom 的 opened.from===expected、UTF-8 outputBytes 偏移、append gap/lossy/truncate 处理、同任务锚点 id/kind/owner/startedAt/jobScope 匹配、重复 stop 返回 stale、宿主重启或锚点变化即 closeOutput(false)，check-mobile-background-jobs 已有对应 VM 断言）；缺少真实远端长任务跨断网、宿主重启、文件截断、同名任务与重复停止的端到端实测环境，无法核对真实输出偏移无丢失或重复；下一步由主代理在真实远端执行长任务并做断网、宿主重启、截断与重复停止演练复核偏移】
- [ ] **T05 · P2 · 条件｜独立执行主机选择**　`exec-host` 可指定工具执行环境，和手机「切换整个会话宿主」语义不同。核对宿主支持时能否单独切换执行位置，明确工作区、差异、终端和工具分别在哪一端。　【已对齐 2027-01-02：新增会话级 MobileExecHostOption（嵌入 MobileSessionActions）与 appstate ExecHost 模型，接入 execHostOption/state、listDirectories、setSelection、clearSelection；state 返回 hosts 为空或端点不可用时整体隐藏，仅列出远端宿主加「本机」，目录浏览含面包屑/隐藏目录/截断提示，选择仅改变后续工具调用执行主机与 cwd，界面明确工作区、差异、终端仍留在当前会话宿主，不触碰切换会话宿主逻辑，畸形响应与 unknown-host/not-a-directory/unavailable/refused 错误码失败不落盘；check-mobile-session-actions 增补投影校验与静态断言；已跑 check-mobile-session-actions、check-mobile-code-syntax、check-mobile-send；需真实支持 tool-exec-hosts 的宿主做界面验收】
- [ ] **T06 · P1 · 待验｜远端真实模型闭环**　已用独立 Windows 宿主测试配对、真实终端和目录，未使用用户的远端凭据。在具备可用模型且获授权的远端跑目标、计划、多题提问、传文件、工具调用和用量统计，切换回本机后核对历史与权限。　【卡住 2027-01-02：本环境没有可用模型且获授权的远端主机与远端模型凭据，无法端到端执行目标、计划、多题提问、传文件、工具调用与用量统计并在切回本机后核对历史和权限；现有配对、目标/计划/提问/附件/工具/用量协议由既有手机端检查覆盖，未发现可离线补齐的代码缺口；下一步由主代理在获授权的远端模型宿主上跑完整闭环并切回本机核对历史与权限】
- [ ] **T07 · P2 · 待验｜远端版本与网络矩阵**　修复后验证的是 Windows `0.3.0-rc.5` 和回环转发。需补测桌面 `0.4.0-rc.2`、局域网、不同网络、长时间后台与真实设备换网。已有 20 秒隧道断开恢复证据，未覆盖所有网络环境。　【卡住 2027-01-02：本环境缺少桌面 `0.4.0-rc.2` 宿主、局域网/跨网络拓扑、真实手机换网与长时间后台条件，仅有 Windows `0.3.0-rc.5` 回环转发和既有 20 秒隧道断开恢复证据，无法验证版本与网络矩阵；未发现仅靠离线代码可补齐的缺口；下一步由主代理准备 `0.4.0-rc.2` 桌面宿主与局域网/跨网/真机换网/长后台场景逐格复测】
- [ ] **T08 · P2 · 待验｜远端目录与文档的长期恢复**　展开子目录、监听故障、断线期间补读已验证。需覆盖大量展开目录并发变化、断网时正在编辑或查找、路径被替换、远端拒绝监听后手动刷新。验证关闭窗口后无多余订阅。　【卡住 2027-01-02：源码层 WorkspaceFiles 已按展开目录逐路径订阅、仅保留可见目录并取消移出/销毁订阅、失败退避重试、watch-unsupported/outside-workspace/permission-denied 不再重试、断线重连 resumeDirectoryWatches 重建监听并保留树/预览/焦点；已跑 check-mobile-workspace、check-mobile-workspace-ui、check-mobile-workspace-part 通过（含订阅、乱序隔离、UTF-8、定位与重试）；缺少真实远端大量展开目录并发变化、断网时正在编辑或查找、路径被替换、远端拒绝监听后手动刷新以及关闭窗口后宿主侧无遗留订阅的长期实测；下一步由主代理在真实远端宿主与真机上做长时间目录/文档恢复演练并核对宿主订阅数】

## 五、会话、工作区和定时任务

- [ ] **S01 · P1 · 缺入口｜工作区重命名和移除**　Web `WorkspaceDialogs`、`workspace/locales` 有两项操作。原生可选目录和创建登记。移除时应只删除登记，保留磁盘文件与会话，验证会话回到未分组。　【已对齐 2027-01-02：新增 workspace/rename 端点与 SessionHub.renameWorkspace（空白拒绝、重名转达 Host workspace/name-conflict、只更新登记投影）；手机工作区列表每行新增管理菜单，支持重命名（内联输入+保存）与移除登记（二次确认，说明只删登记不删文件与会话；若当前选择则清空选择并刷新注册表/会话，会话回落未分组）；已跑 check-mobile-code-syntax/check-mobile-session-actions/check-mobile-lists/check-mobile-started-sessions 通过（check-mobile-ui 因本 worktree 无 build-profile.json5 无法运行）；待真机验收】
- [ ] **S02 · P2 · 部分｜会话视图与排序**　Web 有工作区分组、工作区树、单列表、手动排序和最近更新。手机已有分组、折叠和置顶。补等价视图切换和排序持久化，真机检查大列表滚动不回退。　【已对齐 2027-01-02：会话页长按顶部分段控件打开“视图与排序”菜单，支持分组方式（按工作区/按工作区树：按路径嵌套深度缩进并父先子后排列/单列表）与排序方式（最近更新=Host updatedAt 倒序；手动排序=按 Host 工作区登记 sessionIds 顺序重排，未登记会话保持相对顺序）；WorkspaceRow 新增 sessionIds 投影；视图偏好经 LocalPrefs 新键 mobileSessionViewPrefs 持久化并在启动时恢复，分组重建键包含视图避免缓存不刷新；已跑 check-mobile-code-syntax/check-mobile-lists/check-mobile-started-sessions/check-mobile-archive-ui/check-mobile-conversation 通过；说明：手机端未加入拖拽改序入口（手动顺序取自 Host 登记），大列表滚动待真机验收】
- [ ] **S03 · P2 · 部分｜归档筛选和批量操作**　手机有普通列表、归档列表、恢复和撤销。对照 Web 的隐藏归档、全部、仅归档和「归档整个工作区的会话」。验证部分失败、撤销范围及只读行为。　【已对齐 2027-01-02：会话页筛选改为三段（会话/全部/归档，保留既有悬浮分段样式），全部模式在会话分组后追加“已归档”分组并禁止对其滑动归档；SessionHub 新增 archiveWorkspaceSessions 对接 workspace/archiveAllSessions，被 workspace/sessions-active 整体拒绝时解析 details.sessions（含各自 activity）弹窗列出运行中会话且不写任何状态，成功时只把 newlyArchivedSessionIds 标为待归档并在 5 秒撤销条中仅撤销本批新增（逐条 unarchiveSession，失败回退）；分组标题右侧新增管理菜单“归档整个工作区的会话”（仅已登记工作区、先确认再请求），已归档会话保持只读；已跑 check-mobile-code-syntax/check-mobile-lists/check-mobile-started-sessions/check-mobile-archive-ui/check-mobile-conversation 通过；待真机验收】
- [ ] **S04 · P1 · 部分｜运行中归档确认**　Web 有将被停止的回合、作业和子智能体清单。手机 `archiveCurrentSession` 等路径直接请求归档，需核实宿主实际拒绝还是停止，并在有影响时先列出对象、获取确认。取消不得修改状态。　【已对齐 2027-01-02：SessionHub 新增 archiveSessionAttempt(sessionId, stopActivity)，不停止运行中工作被 Host 以 workspace/session-active 拒绝时解析 details.activity（turn/job/subagent/schedule 及条目）且不改本地归档集；确认后带 stopActivity:true 重新归档（Host 先归档再请求停止）。手机当前会话归档与列表滑动归档均先探测，存在运行中活动时弹确认框列出对象，取消零请求零状态变更，并移除列表滑动归档的提前乐观隐藏；已跑 check-mobile-code-syntax/check-mobile-session-actions/check-mobile-lists/check-mobile-started-sessions/check-mobile-archive-ui/check-mobile-archive-send/check-mobile-conversation 通过；待真机验收】
- [ ] **S05 · P2 · 缺入口｜复制会话 ID**　Web 会话菜单有独立操作。手机已支持复制回复、引用、重命名、导出和继承，未找到同级复制会话 ID 操作。核对父子会话、归档和远端复制的 ID 正确。　【已对齐 2027-01-02：会话操作面板新增「复制会话 ID」入口，直接复制当前会话原始 id（不读写宿主状态，父子/远端会话 id 原样复制）；已跑 check-mobile-code-syntax、check-mobile-sheet-actions、check-mobile-lists、check-mobile-fork、check-mobile-session-actions 均通过；待真机验收】
- [ ] **S06 · P1 · 部分｜工作区选择的远端语义**　手机 `pickFolder` 走系统目录选择器。对照 Web `DirectoryBrowser` 的远端目录浏览。实测选 Windows 或 Linux 目录、返回上级、创建工作区，不能把手机本地 URI 传给远端。　【已对齐 2027-01-02：SessionHub 新增 listRemoteDirectory/createRemoteDirectory/pickRemoteDirectory（directoryPicker/list、createDirectory、pick，路径全部由 Host 返回与解析，支持 Windows/Linux 绝对路径、crumbs/home/entries/truncated）；手机工作区面板在远端主机（activeHostId 非空）时不再调用本机 pickFolder，改为打开远端目录浏览器：上级、主目录、进入子目录、新建文件夹（单目录名校验，创建后跳转）、选择当前目录（ensureWorkspace 注册并选中），仅在远端仅提供原生选择器时回退 Host 侧 pick；本机仍用系统目录选择器；已跑 check-mobile-code-syntax/check-mobile-session-actions/check-mobile-lists/check-mobile-started-sessions/check-mobile-workspace-ui/check-mobile-shell-parity 通过；待真机+真实远端验收】
- [ ] **S07 · P1 · 部分｜定时执行规则**　`MobileScheduleClient.create` 支持分钟延迟与固定间隔，能解析部分已有规则。Web 有日历、时钟和星期选项。补指定日期时刻、按星期、时区与下一次运行预览，检查编辑已有复杂规则时不丢字段。　【已对齐 2027-01-02：MobileScheduleClient 扩展时间模型（timeZone/clock/weekdays/expression/rrule/everySeconds/afterSeconds 等）并新增 createTimed/editTimed，支持指定日期时刻（at：date+time+IANA 时区）、每天、每周（周一至周日多选）、固定间隔及 cron/rrule 原样保留；编辑页新增指定时刻/每天/每周选项、时区输入与本地/UTC 快捷按钮、下一次运行预览（本地时区精确计算，远端时区显示墙钟+时区，保存后以 Host 返回 scheduledAt 为准）；编辑已有复杂规则默认“保持原规则”，keep 不发送 timing 字段不丢规则；旧 create/edit 请求形状与校验保持不变。已跑 check-mobile-session-schedule（含 --self-test）、check-mobile-code-syntax、check-mobile-sheet-height、check-mobile-turn-panels、check-mobile-shell-parity、check-mobile-lists、check-mobile-started-sessions、check-mobile-workspace-ui、check-mobile-session-actions 通过；待真机验收】
- [ ] **S08 · P1 · 部分｜定时任务目标与全局管理**　原生创建目标固定为当前会话。核对 Web `TaskManagerPage`、`NewSessionLimit` 和 `DeliveryHistory` 的跨会话列表、投递到新会话、运行限制和从投递记录跳转能力。已有暂停、恢复、删除与历史不重复开发。　【已对齐 2027-01-02：核对 Web TaskManagerPage/NewSessionLimit/DeliveryHistory 与 Host schedule 协议；MobileScheduleClient 新增 listAll（schedule/list，按 all/active/inactive 过滤，limit 200）、historyAll（schedule/history 跨会话投递记录，含 targetSessionId）、run（schedule/run，区分 queued/pending/missing/failed）、loadDeliveryLimits（schedule/deliveryLimits，读取新会话投递最短间隔）、deleteInactive（schedule/deleteInactive），并新增 taskForManager 接受 session/new_once/new 全部目标类型；手机任务面板新增“当前会话/全部任务”切换、全部/运行中/已暂停和已结束筛选、清理已结束任务（确认后删除并提示数量）、列表目标类型标签、详情页投递目标与新建会话最短间隔显示、立即运行与目标会话跳转，新建任务在全局视图可选当前会话/首次投递新建会话/每次投递新建会话；投递记录展示跨会话目标并可跳转（Shell openScheduleTargetSession 复用已加载会话或直接 selectSession）；已有暂停、恢复、删除与历史沿用；旧 taskForSession 仅接受当前会话 session 目标、旧 create/edit/change 请求形状保持不变。已跑 check-mobile-session-schedule（含 --self-test）、check-mobile-code-syntax、check-mobile-sheet-height、check-mobile-turn-panels、check-mobile-shell-parity、check-mobile-lists、check-mobile-started-sessions、check-mobile-workspace-ui、check-mobile-session-actions 通过；待真机验收】
- [ ] **S09 · P2 · 条件｜定时任务推荐和撤销**　核对 `ScheduleRecommendations`、`ScheduleCreateCard`、`DeleteToast` 在当前部署是否启用。可用时补从推荐生成可编辑草稿、删除撤销与过期处理，避免重复创建。　【已对齐 2027-01-02：核对当前部署 Web 源码：schedule/catalog 可访问时 TaskManagerPage 在任务目录为空且无搜索时直接渲染 ScheduleRecommendations（无额外配置开关）；ScheduleCreateCard 属 ScheduleTurnCard 对话 turnTail 常驻；ScheduleDeleteToast 注册于 shell.overlay，删除/清理结束任务结果始终提示，三者在当前部署均启用；手机端在“全部任务-全部”空列表展示 8 个内置推荐（标题/说明/建议时间/提示文案对齐 Web 中文），点击仅将名称、提示词、每天或每周时刻与星期预填为可编辑草稿，需用户在新建页保存确认后才发起创建，避免重复；删除成功后显示 8 秒撤销条（按原 kind/timeZone/clock/weekdays/cron/rrule/目标类型重建并恢复暂停状态，防止重复触发；超时、关闭按钮或离开面板即清理），清理已结束任务结果沿用结果 toast；MobileScheduleReceipt 等已有 schedule_create 回执保持不变。已跑 check-mobile-session-schedule（含 --self-test）、check-mobile-code-syntax、check-mobile-sheet-height、check-mobile-turn-panels、check-mobile-shell-parity、check-mobile-lists、check-mobile-started-sessions、check-mobile-workspace-ui、check-mobile-session-actions 通过；待真机验收】

## 六、模型、权限和偏好设置

- [ ] **C01 · P1 · 部分｜已配置提供方管理**　原生支持新增、查看、凭据写入和清除、重试策略。Web `ProviderEditor` 与 `ModelsSection` 可修改已存在的提供方、删除配置。补名称、接口协议、端点修改和删除确认，明确是否影响共享密钥。
- [ ] **C02 · P1 · 部分｜提供方下的模型清单**　Web `ModelListEditor`、`ModelInputTypes`、`ModelReasoningEfforts` 可管理声明。手机已有模型选择和强度滑杆，仍需补列表内增删、显示名、支持的输入类型与可用强度设置。验证保存后附件能力及档位即时更新。
- [ ] **C03 · P1 · 缺入口｜子智能体模型策略**　原生有层数和并发数，未见 `SubagentModelSelectionFields` 对应的允许自主选模型、候选白名单和默认模型。用真实委派分别验证继承、指定和无权路由。
- [ ] **C04 · P1 · 缺入口｜网页搜索与获取设置**　Web `WebSearchCard` 涉及 `web`、`web-deepseek-api`、`web-search-deepseek`。原生能展示来源，尚缺等价的搜索与获取提供方、结果数量、密钥引用和兼容端点配置。保存后用真实搜索与网页获取分别验证。
- [ ] **C05 · P2 · 部分｜朗读服务选项**　原生有朗读和停止。对照 `ReadAloudSettings` 与 DSHM 端侧朗读扩展，核对音色、试听、语言、不可用状态与偏好存储。系统语音与云语音需明确区分，未经授权不做收音或外放测试。
- [ ] **C06 · P2 · 条件｜账号、引导和额度通知**　核对 `AccountSection`、`AccountNotifications`、`QuotaNoticeHost` 的登录状态、授权失效、用量刷新、账号切换和额度提示。DevEco Code 插件额度、模型提供方额度和华为云备份属于不同服务，不能相互代替。
- [ ] **C07 · P2 · 部分｜语言、主题和插件偏好**　`generalSettingVisible` 显式过滤 `locale.*`，部分 `ui-theme.*`、`ui-chat.*` 和 `ui-conversation.*` 只展示白名单。保留原生主题、字体、背景与模糊。逐项确认剩余字段的作用域，只补影响原生使用的项目。
- [ ] **C08 · P2 · 待验｜设置双向同步**　已实测执行限制和一部分重试策略。继续对照 Web 写入、原生回读、原生写入、Web 回读，以及并发冲突、恢复继承、跨主机重启。优先检查默认预设、默认权限、模型、工作区、繁忙时发送和折叠设置。
- [ ] **C09 · P2 · 待验｜日志和反馈的真实写入**　会话日志开关已做真机读取与模拟写入，评价已有交互。未授权真实日志或反馈上传。获准后仅使用合成会话验证服务端结果并恢复开关，不把 UI 响应算作上传成功。
- [ ] **C10 · P2 · 待验｜故障帮助与重试边界**　在限流、服务繁忙、凭据失效、网络超时、额度耗尽之间核验错误分类。实测继承与自定义重试次数、取消、切换模型回退和未送达草稿，不以推测宣告额度用尽。
- [ ] **C11 · P3 · 条件｜快捷键配置**　Web `shortcuts/Editor` 有参考、冲突检测、修改和恢复。手机已有部分实体键盘行为，仍需确定折叠屏和外接键盘场景的快捷键范围，并验证不拦截中文输入法。

## 七、插件、技能、连接器和实验能力

- [ ] **E01 · P1 · 部分｜插件管理**　手机 `SettingsPluginsContent` 主要展示名称、启用状态与阶段。Web `PluginManagerPage` 提供添加、启停与管理。补用户插件安装、停用、移除、版本与失败重试，操作后验证实际生效和重启恢复。
- [ ] **E02 · P1 · 条件｜构建审批和同步恢复**　对照 `BuildApproval`、`ClientSyncNotice`、`FailureNotice`、`CordisPanel`。需要区分构建待批准、服务器已启用但客户端未同步、配置失败和回滚。推荐卡能启用单个官方插件不等于插件管理已完成。
- [ ] **E03 · P2 · 条件｜插件市场**　核对 `DiscoverSection` 与 `PluginDetailSection` 的索引源、刷新、详情和安装。仅在市场已启用时显示，不把实验插件清单当作市场。
- [ ] **E04 · P1 · 缺入口｜自定义技能编辑**　DSHM Web 扩展有技能新建与保存修改。原生有技能清单、行内调用和结果。补查看完整说明、创建、编辑、删除及刷新，内置技能保持只读。
- [ ] **E05 · P1 · 缺入口｜用户斜杠命令管理**　Web 扩展支持设置名称和带 `$ARGUMENTS` 的命令正文。原生可调用命令，未见完整维护页。验证重名、无效名称、编辑、删除、参数传递和新会话可见性。
- [ ] **E06 · P1 · 条件｜官方连接器**　Web 有 `ConnectorsTab`、`ConnectorPage` 和账号连接流程。原生未见等价管理页。确认宿主开放后再验安装、登录、授权撤销和调用状态。
- [ ] **E07 · P1 · 条件｜自定义 MCP 服务**　对照 `CustomServersSection`、`ImportServersDialog`、`ServerDetail`，核对新增、导入预览、编辑、开关、移除、错误状态和工具可见性。保护密钥，远端不可用时明确提示。
- [ ] **E08 · P1 · 部分｜第三方界面扩展**　原生有少数已登记操作卡，未见通用挂载 Web 插槽的机制。分别盘点输入区、消息行、设置页、会话视图、侧栏与自定义页面。至少用两个互不依赖的真实插件测试共存、卸载和升级后恢复。
- [ ] **E09 · P2 · 条件｜个性化页面与创建插件**　Web `EntryMenuContent`、`CreatePluginMenuItem` 有创建入口，原生已有卡片位置选择、忽略与确认。需在隔离环境验证创建、打开、重新进入、删除和构建失败，不能把仅选择位置当作创建成功。
- [ ] **E10 · P3 · 条件｜Forge 与代码托管**　实验包含分支选取、变更请求、提交与文件差异视图。手机现有按轮改动审阅不覆盖整套代码托管流程。先判定 GitHub、GitLab 与工作树能力是否在当前宿主启用，读操作与写操作分别验收。
- [ ] **E11 · P3 · 条件｜思考翻译与聚合统计**　实验包 `cot-translation`、`stats` 有翻译和统计页。原生思考过程、单轮与会话统计已有，跨会话汇总和翻译入口需独立核对。不得默认向外部服务传递推理正文。
- [ ] **E12 · P3 · 条件｜语音配置和协作扩展**　实验语音输入含麦克风选择、准备状态和波形，手机已有端侧听写与 MOSS。另核对 LiveShare、工作树、自动审查等宿主扩展是否实际暴露用户入口，未确认前不列为默认必装项。
- [ ] **E13 · P3 · 条件｜开发者工具**　Web 的 `slot-inspector`、Cordis 调试与页面挂载诊断不等同于手机「诊断与日志」。如有需要，仅在开发或 QA 条件下提供，注意脱敏和隐藏内部字段。

## 八、仍需补证的真机场景

这些是验收缺口。没有对应证据，不表示这些路径目前一定有问题。

- [ ] **V01 · P1 · 待验｜插图 OCR 的其他入口**　工作区 DOCX 已验证。用同图验证 PPTX、待发附件、已发附件、首页和会话页，返回时保持选区与放大状态，归档只能查看。换图、关闭、切会话后旧 OCR 不得写入新草稿。
- [ ] **V02 · P1 · 待验｜模型识别盲测**　用独立生成的随机图文标记、扫描页和表格，新开无上下文会话，提示中不泄露答案。分别验证只发原件、只发识别文字和混合发送，记录模型实际读到的内容，区分文件工具、端侧 OCR 和模型视觉能力。
- [ ] **V03 · P1 · 待验｜远端附件与引用**　检查远端工作区附件的待发预览、已发重开、图片与文档混发、失效后重试和同名文件。测试同一会话 ID 在不同主机之间不能共享附件、提示或临时授权。
- [ ] **V04 · P1 · 待验｜发送与断线交叉**　已验证终端回执丢失和目录恢复。仍需对普通消息、排队、插话、暂停、审批分别验证服务端已收但回执丢失、断网重连、进程被回收。按请求 ID 核对不重复提交，保留离线编辑。
- [ ] **V05 · P2 · 待验｜图片和文件的系统动作**　已有进入系统保存、分享面板和取消的记录。补验授权后的实际保存、重名、相册回读、大文件和失败重试。外部分享只有在明确授权并指定接收方后才可执行。
- [ ] **V06 · P2 · 待验｜真实权限与多方审批**　检查只读、工作区内修改、完全权限和子智能体不同身份。并行待答、改权限、批准一次、记住选择、超时和撤回必须落在原请求，工具实际执行结果与 UI 相符。
- [ ] **V07 · P2 · 待验｜语音与后台行为**　MOSS、听写、朗读、实时操控分别检查打断、返回、换会话、通话占用、权限撤回和后台收音停止。完整有声流程需要单独明确授权。后台闪控球的握姿切换也需单独复核，不能用首页语音按钮的结果代替。
- [ ] **V08 · P2 · 待验｜极简界面和流畅度**　用同一长会话复测冷启动、进入首帧、快速滚动、键盘开合、模型浮窗关闭后再次操作、连续流式输出。区分触摸注入、应用线程、系统合成和动态刷新率。核对浅色、深色、背景图片、字体放大、窄屏、横屏和折叠屏。不能只报平均帧率。
- [ ] **V09 · P2 · 待验｜跨设备环境**　手机与普通平板构建通过并不证明两端交互一致。PC 默认构建目前另有 SDK 对 `LOCAL_DEBUG_OTHER_APPS` 的既有识别错误。它影响 PC 复核，不计作手机 WebUI 功能缺失。

## 九、已有能力与验收边界

以下按代表性路径归并，避免把已实现功能再列为缺失。括号中的名称是本机证据目录短名，来源说明见后文。

| 模块 | 已有证据 | 仍看哪些项 |
|---|---|---|
| 目标 | 创建、暂停、继续、受阻后补充数据、轮次上限、加轮、逐轮指令查看、归档只读（goal-blocked、goal-round、goal-draft） | G02 |
| 计划与问答 | 历史搜索、修订、审批、引用文件、全文返回、计划与目标叠加。真实模型多轮三题、跨题修改、多选补充、末题跳过并提交（question-review、plan-search、plan-reference） | G01、G03、G04 |
| 消息操作 | 多行输入、引用、复制、代码块、执行中暂停、队列、插话、回复继承、分支、消息搜索、上下轮导航、反馈入口 | M03–M05、C09、V04 |
| 过程与用量 | 工作步骤展开收起，真实 PTC 嵌套调用；轨迹分页与时间轴缩放；单轮、会话用量、缓存、小数速度和上下文分项（real-ptc、trace-zoom、session-stats、context-meter） | M01、M02、M06、M07 |
| 预设与协作 | 默认与单会话预设、团队启停、任务看板、父子会话定位与回复。工作流卡片已有回放（agent-focus、workflow-check） | G05、G06、C03 |
| 文档 | DOCX、PPTX 内嵌插图和图表，Word 百分比，Word、PPT、Excel 系统原版真机，Word 插图放大及 OCR 插入草稿后显式发送（office-pictures、office-charts、word-rates、office-roundtrip、office-ocr） | F01–F05、V01、V02 |
| PDF 和表格 | 混合 PDF 选页与整页识别，单次最多 20 页和 32,000 字符。表格多页签、行列选择与隐藏内容保护；旧版 DOC、PPT 读取和编辑副本已有记录 | F01、F04、F05 |
| 工作区 | 目录展开、搜索高亮、同名定位、隐藏项、自动刷新和位置恢复。Windows 远端文档刷新、监听中断补读及 20 秒隧道中断恢复（remote-files、watch-recovery、tunnel-recovery） | F08–F12、T08 |
| 终端 | 多标签、本机脚本与历史、远端真实 Windows PTY、Ctrl+C、上下键、Enter、接管交还、引用、终端定位、链接确认、未确认命令重发保护（remote-pty、conpty-recall、tunnel-recovery） | T01–T04、T07 |
| 模型与主机 | 模型选择、强度、默认项、重试配置、执行限制、凭据、配对改名移除、主机隔离、空目录阻止发送。两次切换后本机实际发送成功（host-actions、host-defaults、execution-settings、retry-sync） | C01–C04、C08、C10、T06 |

**测试解释**　Word 插图样本是模型自己创建的。手机端确实识别出 `CODE 8624`，插入后补充加 93，模型返回 `8717`。这能证明识别、插入和发送链路，不能证明模型在不知道内容时独立识别原文件。远端回环测试使用真实 Windows 宿主，未借用用户的远端账号。

## 十、源码与覆盖索引

### 主要入口

| 核对内容 | 当前仓库入口 |
|---|---|
| 版本、设备插件及禁用项 | [核心配方](../hostcore/core-recipe.json) · [设备配置](../hostcore/profile/ondevice/cordis.patch.yml) · [DSHM 自带扩展](../hostcore/plugins/) |
| 原生导航、浮窗与消息 | [MobileShell](../phone/src/main/ets/mobile/MobileShell.ets) · [原生组件目录](../phone/src/main/ets/mobile/) · [Web 壳](../phone/src/main/ets/pages/WebApp.ets) |
| 会话与宿主事实 | [SessionHub](../appstate/src/main/ets/store/SessionHub.ets) · [SessionActivity](../appstate/src/main/ets/model/SessionActivity.ets) · [工作区读写](../appstate/src/main/ets/store/WorkspaceFiles.ets) |
| 目标、计划与问答 | [目标轮次](../phone/src/main/ets/mobile/MobileGoalRound.ets) · [审核与提问](../phone/src/main/ets/mobile/MobileQuestionCard.ets) · [计划历史](../phone/src/main/ets/mobile/MobilePlanHistory.ets) |
| 文件和识别 | [文件浏览](../phone/src/main/ets/mobile/MobileWorkspace.ets) · [Office 解析](../phone/src/main/ets/mobile/MobileOfficeText.ets) · [PDF 提取](../phone/src/main/ets/mobile/MobilePdfText.ets) · [图片识别](../phone/src/main/ets/mobile/MobileHistoryImage.ets) |
| 终端与远端 | [命令式终端](../hostcore/plugins/dshm-vm-bash/lib/uml-terminal.cjs) · [终端客户端](../phone/src/main/ets/mobile/MobileTerminalClient.ets) · [交互面板](../phone/src/main/ets/mobile/MobileTerminalPanel.ets) · [Hostkit](../hostkit/src/) |
| 设置与扩展 | [设置分区](../appstate/src/main/ets/model/SettingsDomains.ets) · [手机设置筛选](../phone/src/main/ets/mobile/MobileSettingsCopy.ets) · [Web 技能与命令](../hostcore/plugins/dshm-user-extensions/lib/client.js) · [推荐卡片](../phone/src/main/ets/mobile/MobileActionCard.ets) |
| 定时、任务和轨迹 | [定时任务](../phone/src/main/ets/mobile/MobileScheduleClient.ets) · [后台作业](../phone/src/main/ets/mobile/MobileBackgroundJobs.ets) · [原生轨迹](../phone/src/main/ets/mobile/MobileExecutionTrace.ets) |

### WebUI 包逐组核对

同版核心展开后的目录为 `dist/core/work/dsh-core-0.3.0-rc.5+dshm.52/node_modules/@deepseek-ai/`。下表普通包省略 `dsh-client-ui-` 前缀，实验包省略 `dsh-experimental-client-ui-`。以包的 `src` 注册点、实际宿主配置和当前可见入口共同判断。框架依赖只记覆盖范围，不计算为一项待开发功能。

| 功能组 | 包名 | 对应范围 |
|---|---|---|
| 消息与输入 | `chat`、`conversation`、`commands`、`input-trigger`、`reference`、`attachment`、`context-menu` | M01–M09、V03–V04 |
| 目标与待答 | `goal`、`plan`、`user-questions`、`approval` | G01–G04、V06 |
| 预设与协作 | `agent-preset`、`agent-team`、`subagent`、`workflow-run` | G05–G06、C03、E09 |
| 轨迹、工具、任务与交付 | `trajectory`、`tool`、`jobs`、`deliverables`、`message-feedback` | M06、T04、F10、C09 |
| 语音与保密 | `read-aloud`、`secret-mask` | C05、M05、V07 |
| 会话与工作区 | `session`、`session-panel`、`session-status`、`workspace`、`schedule` | M08、S01–S09 |
| 文件与打开方式 | `directory-picker-browse`、`directory-picker-native`、`file-actions`、`file-drag`、`open-in-app`、`sidebar-files`、`sidebar-documentpreview`、`office-frame-forwarding` | F01–F12、S06、V01–V05 |
| 终端、浏览与执行环境 | `sidebar-terminal`、`sidebar-browser`、`exec-host` | T01–T08、F11 |
| 模型、权限和服务 | `model-selection`、`permission-presets`、`settings-models`、`settings-agent-loop`、`settings-shell`、`settings-subagent`、`settings-web-search` | C01–C04、C08、C10、V06 |
| 偏好和账号 | `settings`、`settings-general`、`settings-account`、`settings-session-log`、`theme`、`shortcuts`、`account-notifications` | C06–C11、V08 |
| 插件、技能与推荐 | `plugin-manager`、`plugin-market`、`plugin-recommendations`、`creation-recommendations`、`action-cards`、`skill`、`cordis`、`entry-customization` | E01–E05、E08–E09、E13 |
| 连接器 | `connector-account`、`connectors` | E06–E07 |
| 视图和侧栏 | `sidebar`、`sidebar-right`、`dockkit`、`layout`、`responsive` | M08、F11、V08。桌面多窗布局按手机场景取舍 |
| 渲染和扩展基础 | `brand-official`、`device-info`、`primitives`、`react`、`renderer`、`slot-inspector`、`slots` | E08、E13。品牌、设备信息和渲染底座不单列功能缺失 |
| 实验包 | `cot-translation`、`forge`、`stats`、`voice-input` | E10–E12 |

### 证据和复测方法

- 仓库内测试脚本在 [tools](../tools/) 下。可从 `check-mobile-send.mjs`、`check-mobile-plan-review.mjs`、`check-mobile-session-model.mjs`、`check-mobile-office-preview.mjs`、`check-mobile-workspace.mjs`、`check-mobile-terminal.mjs` 和 `check-mobile-terminal-tabs.mjs` 开始。分别运行普通模式和 `--self-test`，再核对真实操作。
- 本机证据短名对应 `dist/acceptance/20270102-mobile-<短名>/roundtrip/`，较早的记录在 `20270101-mobile-<短名>` 和 `202612*-mobile-<短名>` 下。优先阅读目录内的 `accepted.md` 或对应专项报告。旧索引为 `dist/acceptance/20270101-mobile-diff-copy/roundtrip/coverage.html`。本清单已用后续报告更新远端、Office 和统计结论。验收截图和日志不随仓库提交。
- 记录每次验收所用提交、设备形态、宿主版本、插件状态、模型实际路由、旧值与恢复结果。使用合成数据和独立会话，对比同一轮 WebUI 与 ArkUI 的结果、存储与重启回读。会产生外部影响的操作单独确认。
- 手机设计沿用简洁浮窗、系统沉浸光感、底部操作和逐级返回。优先保证同一件事能完成、结果一致、出错可恢复。桌面多窗、系统更新通道、开发者检查器和仅浏览器生效的偏好按平台单列，不为追求视觉相同而硬搬。
- **本清单的边界**　已核对本地核心目录的包名集合。动态注册的第三方插件、远端版本新增能力、用户私有配置和服务端灰度无法靠这份源码穷举。新增插件或更换核心后应重新核对实际注册项。未将主动禁用的功能改为启用，也没有把空白记录视为通过。
