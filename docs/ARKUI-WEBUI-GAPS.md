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

- [ ] **M01 · P1 · 部分｜上下文变更说明**　Web 的 `ContextInjectionRow` 可区分上下文召回、工具新增、移除和更新。原生已有压缩摘要、工具步骤和执行轨迹，尚未找到同粒度的独立变更行。用一次真实工具集变更核对增减列表，默认仅展示短摘要。
- [ ] **M02 · P2 · 部分｜系统提示变更**　`SystemPromptRow` 可折叠显示分节与更新。原生 `MobileTraceData` 识别系统事件，聊天流未见对应分节查看器。先核对宿主允许展示的内容，再验证初始提示与后续更新，不把敏感正文放入消息搜索、剪贴板或诊断日志。
- [ ] **M03 · P2 · 部分｜发送中占位**　Web `QueueDock` 可显示尚未进入宿主队列的提交。原生已有排队、编辑、删除和插话，等待宿主回执时缺同等的逐条可见反馈。人为延迟回执，核对发送中、已排队、失败重试只对应一条消息。
- [ ] **M04 · P2 · 部分｜行内命令带参数**　原生支持行内技能和部分命令，带参数命令仍有位置限制。参照 `CommandChip`、`DraftEditor` 和 `MobileSuggestionQuery`，测试中文前后文、光标中段、参数带空格、删除与撤销。不能把普通路径误判为指令。
- [ ] **M05 · P2 · 部分｜选区操作一致性**　普通用户正文、代码、表格和终端已有复制或引用。含脱敏内容、复杂引用和多块富文本仍有选择边界。核对跨段复制、引用、加入输入框，特别是链接、表格、代码混排和遮蔽文本的原始偏移。
- [ ] **M06 · P2 · 部分｜执行轨迹高级筛选**　Web `TrajectoryToolbar`、`TrajectoryTable` 有工具过滤、时间表示和请求选项。手机有按轮展开、搜索、时间轴、用量、缩放、分页与 PTC 子调用。补核仅看工具、Unix 时间戳、可安全展示的请求选项，以及运行中持续更新。不要直接展示完整请求体。
- [ ] **M07 · P2 · 部分｜输入区实时性能读数**　Web `StatsPills` 可直接看生成速度和缓存命中。原生有上下文圆环、回复末尾用量、统计浮窗。若需要等价快捷入口，验收精简和详细两种偏好、窄屏让位、滚动及输入性能。
- [ ] **M08 · P2 · 条件｜会话环境摘要**　Web `SessionPanel` 汇总会话活动、项目与环境。原生分散在标题、主机、工作区、用量和任务页。核对当前目录、执行位置、活动及切换入口，避免把远端工具运行位置与本机文件位置混淆。
- [ ] **M09 · P2 · 部分｜拖放与粘贴附件**　相册、拍照、文件、扫描、内嵌预览已有入口。对照 `DropOverlay`、`SessionDrop`、`SessionDropZone` 检查跨应用拖放、图片粘贴、拖入文件或会话引用。手机应有可点按的等价操作，目录拖入另按平台能力判断。

## 二、目标、计划、提问和协作

- [ ] **G01 · P1 · 部分｜审核意见跨进程找回**　`MobileQuestionCard` 的计划审核意见使用进程内记忆，普通问答另有草稿存储。重启后用同一请求及计划版本恢复未提交意见。换计划、改版、已处理和跨主机时不能回填旧意见。这是可靠性补强，不假定 Web 已支持持久化。
- [ ] **G02 · P2 · 待验｜目标编辑与恢复时序**　既往测试中曾出现下一轮回答旧标记，后续核对指令已更新。用不同随机标记在目标暂停、编辑、加轮、重启后逐轮对照宿主目标、实际触发指令与模型回答，区分模型偏差和客户端串轮。
- [ ] **G03 · P2 · 待验｜超时、撤回与远端补答**　普通多题、多选、补充文字和末题跳过已验证。继续验证远端超时后重投、明确中止后找回答案、另一端已回答时关闭旧卡。遵守当前要求，点击外侧不能关闭，审批不提供伪造的跳过路径。
- [ ] **G04 · P2 · 部分｜计划审核文案与反馈**　已区分「回到对话」和「退出计划模式」。仍有「批准方案」与「计划」混用，继续规划且未填意见时的结果需更明确。按批准、文字修订、无意见继续、回到对话分别检查实际动作和历史记录。
- [ ] **G05 · P2 · 条件｜子智能体的跨会话引用**　已有看板、父子跳转、运行态、交还和只读保护。核对 Web 的会话拖入与引用目标，特别是旧版一次性、未知类型、外部成员和已归档父会话。不能把只读子会话当成可继续任务。
- [ ] **G06 · P3 · 条件｜真实工作流运行**　原生 `MobileWorkflowPanel` 已有运行卡和阶段展开。当前 [设备配置](../hostcore/profile/ondevice/cordis.patch.yml) 禁用 `workflow-ptc` 与 `tool-workflow`。仅在明确启用且支持的宿主上核对启动、进度、失败、取消、恢复及成员定位。普通 PTC 调用通过不等于工作流通过。

**保留现状**　手机目标可编辑轮次上限，原生审批支持填写意见。Web 的最小化、自由关闭或布局样式不作为强制要求。计划模式、目标模式和多题问答不能混用彼此的状态。

## 三、文档、图片和工作区文件

- [ ] **F01 · P1 · 部分｜扫描件与混合 PDF**　已有混合 PDF 手动整页识别真机记录。`MobilePdfText` 在有文字层时优先取正文，纯图片页可回退 OCR，另有整页识别。文字层加截图的混合页仍可能漏掉图中文字。用正文、图片、重复页眉三个不同标记核对页码、去重、取消、失败重试和加入草稿。
- [ ] **F02 · P1 · 部分｜整份 Office 图文识别**　DOCX、PPTX 已能点单张图片识别。提取全部文字走 `draftOfficeText`，不会自动把每张图 OCR 一遍。需要显式「包含图片文字」时，按段落或幻灯片顺序合并、去重、显示进度、支持取消，并在发送前允许检查。
- [ ] **F03 · P2 · 部分｜Office 格式与版式**　原生把 Word、PPT 重排成阅读块，图表依据已保存的数据统一绘成横条。系统「查看原版」已可用。仍需核对浮动图片、同段图文顺序、页眉页脚、脚注、批注、图形、组合图、堆叠和百分比堆叠。不能将缺失值画成零。
- [ ] **F04 · P2 · 部分｜Office 图片格式与边界**　当前主路径为 DOCX/PPTX 内嵌 PNG、JPEG，单图最多 2 MiB、400 万像素，最长边 4096，最多处理 64 次图片引用。旧 DOC/PPT、Excel 图像、矢量图及超限图片需明确降级提示，外链图片保持不自动联网。
- [ ] **F05 · P2 · 部分｜表格与整页编辑**　已有多表预览、格式化、选行、提取、编辑副本和系统原版。对照 Web `CodeBody`、`excel`、`OfficeBody` 与 `office-frame-forwarding`，核对筛选、合并单元格、选区、公式缓存、跨表计算、批注及编辑结果回传。区分查看、生成副本与修改原文件。
- [ ] **F06 · P2 · 部分｜HTML 与 Markdown 预览**　静态 HTML 支持受限样式及内嵌图片，脚本、外部资源与本地文件路径受到限制。对照 `HtmlBody` 和 `frontmatter-fields` 检查文档元数据、静态展示与源码切换。动态网页需独立隔离方案，不能直接放开脚本或本地权限。
- [ ] **F07 · P2 · 部分｜查找语法与大文件**　`MobileLinePattern` 覆盖常用按行正则，不支持部分前后查找、反向引用。核对跨行、超长单行、超大文件、UTF-16 偏移与结果截断，明确提示未支持的语法和未搜索的区间。
- [ ] **F08 · P2 · 部分｜目录搜索结果解释**　目录和搜索已共用隐藏项开关，支持高亮、排除项与忽略规则。Web `FileNavigator.emptyHint` 能区分隐藏项、用户排除和 Git 忽略。原生尚缺同等级的无结果原因提示与就地调整。名称和路径搜索不能当作全仓正文搜索。
- [ ] **F09 · P1 · 待验｜Windows 路径兼容**　`WorkspaceFiles` 和 `MobileHelpers.pathKey` 的大小写与分隔符处理需要跨端验证。测试盘符大小写、正反斜杠、空格、中文目录、同名文件及工作区外路径。只在确认宿主语义后做规范化，不放宽越界与符号链接保护。
- [ ] **F10 · P2 · 条件｜文件定位与外部应用**　Web `file-actions`、`open-in-app` 有定位文件、打开方式等动作。原生已有定位工作区、保存、分享与系统 Office 预览。核对能否在系统文件管理器中定位、其他受支持格式的打开方式，以及用户取消后是否仍能返回原处。
- [ ] **F11 · P2 · 部分｜内置浏览器与预览标签**　网页链接可确认后在外部浏览器打开，搜索来源卡可展开。未找到等价的 `sidebar-browser` 浏览器标签、页内前进后退、多预览标签与保留视图管理。手机可采用受控子页，需保持会话草稿和阅读位置。
- [ ] **F12 · P2 · 待验｜远端 Office 处理链路**　远端文件预览及自动刷新已真机通过，Office 隧道有协议测试。仍要用具备 Office 能力的真实远端核对授权、处理进度、停止、版本冲突、下载和副本回传。普通文件能打开不足以证明远端转换可用。

## 四、终端、后台任务和远程主机

- [ ] **T01 · P1 · 条件｜本机交互式终端**　Web 使用 xterm，手机本机 `uml-terminal.cjs` 是命令式终端。多行脚本、历史召回与编辑键已有，缺真实前台信号、TTY 尺寸和持续标准输入。验收需覆盖交互式程序和 Ctrl+C 真中断，不能仅打印 `^C`。
- [ ] **T02 · P2 · 部分｜远端终端按键和完整屏幕**　手机已验证上下键、Enter、Ctrl+C、重连及命令确认。仍需对照 xterm 验证逐键输入、组合键、实体键盘、Tab 补全、鼠标模式、粘贴、全屏编辑器、主备屏、宽字符和旋转重排。不能将本机限制套到远端。
- [ ] **T03 · P1 · 待验｜终端恢复边界**　6 秒断线后的未发送草稿、已执行但丢回执时的确认都已验证。还需覆盖多个标签同时断流、连续多条未确认、宿主已重启导致原进程消失、关闭回执丢失、重启后清理。仅恢复输入内容，不能自动重放。
- [ ] **T04 · P1 · 待验｜远端后台作业**　已有运行列表、停止、输出分流、复制、分段续读和本机断点回放。实测远端长任务跨断网、宿主重启、文件截断、同名任务与重复停止，核对输出偏移无丢失或重复。
- [ ] **T05 · P2 · 条件｜独立执行主机选择**　`exec-host` 可指定工具执行环境，和手机「切换整个会话宿主」语义不同。核对宿主支持时能否单独切换执行位置，明确工作区、差异、终端和工具分别在哪一端。
- [ ] **T06 · P1 · 待验｜远端真实模型闭环**　已用独立 Windows 宿主测试配对、真实终端和目录，未使用用户的远端凭据。在具备可用模型且获授权的远端跑目标、计划、多题提问、传文件、工具调用和用量统计，切换回本机后核对历史与权限。
- [ ] **T07 · P2 · 待验｜远端版本与网络矩阵**　修复后验证的是 Windows `0.3.0-rc.5` 和回环转发。需补测桌面 `0.4.0-rc.2`、局域网、不同网络、长时间后台与真实设备换网。已有 20 秒隧道断开恢复证据，未覆盖所有网络环境。
- [ ] **T08 · P2 · 待验｜远端目录与文档的长期恢复**　展开子目录、监听故障、断线期间补读已验证。需覆盖大量展开目录并发变化、断网时正在编辑或查找、路径被替换、远端拒绝监听后手动刷新。验证关闭窗口后无多余订阅。

## 五、会话、工作区和定时任务

- [ ] **S01 · P1 · 缺入口｜工作区重命名和移除**　Web `WorkspaceDialogs`、`workspace/locales` 有两项操作。原生可选目录和创建登记。移除时应只删除登记，保留磁盘文件与会话，验证会话回到未分组。
- [ ] **S02 · P2 · 部分｜会话视图与排序**　Web 有工作区分组、工作区树、单列表、手动排序和最近更新。手机已有分组、折叠和置顶。补等价视图切换和排序持久化，真机检查大列表滚动不回退。
- [ ] **S03 · P2 · 部分｜归档筛选和批量操作**　手机有普通列表、归档列表、恢复和撤销。对照 Web 的隐藏归档、全部、仅归档和「归档整个工作区的会话」。验证部分失败、撤销范围及只读行为。
- [ ] **S04 · P1 · 部分｜运行中归档确认**　Web 有将被停止的回合、作业和子智能体清单。手机 `archiveCurrentSession` 等路径直接请求归档，需核实宿主实际拒绝还是停止，并在有影响时先列出对象、获取确认。取消不得修改状态。
- [ ] **S05 · P2 · 缺入口｜复制会话 ID**　Web 会话菜单有独立操作。手机已支持复制回复、引用、重命名、导出和继承，未找到同级复制会话 ID 操作。核对父子会话、归档和远端复制的 ID 正确。
- [ ] **S06 · P1 · 部分｜工作区选择的远端语义**　手机 `pickFolder` 走系统目录选择器。对照 Web `DirectoryBrowser` 的远端目录浏览。实测选 Windows 或 Linux 目录、返回上级、创建工作区，不能把手机本地 URI 传给远端。
- [ ] **S07 · P1 · 部分｜定时执行规则**　`MobileScheduleClient.create` 支持分钟延迟与固定间隔，能解析部分已有规则。Web 有日历、时钟和星期选项。补指定日期时刻、按星期、时区与下一次运行预览，检查编辑已有复杂规则时不丢字段。
- [ ] **S08 · P1 · 部分｜定时任务目标与全局管理**　原生创建目标固定为当前会话。核对 Web `TaskManagerPage`、`NewSessionLimit` 和 `DeliveryHistory` 的跨会话列表、投递到新会话、运行限制和从投递记录跳转能力。已有暂停、恢复、删除与历史不重复开发。
- [ ] **S09 · P2 · 条件｜定时任务推荐和撤销**　核对 `ScheduleRecommendations`、`ScheduleCreateCard`、`DeleteToast` 在当前部署是否启用。可用时补从推荐生成可编辑草稿、删除撤销与过期处理，避免重复创建。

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

- [ ] **E01 · P1 · 部分｜插件管理**　手机 `SettingsPluginsContent` 主要展示名称、启用状态与阶段。Web `PluginManagerPage` 提供添加、启停与管理。补用户插件安装、停用、移除、版本与失败重试，操作后验证实际生效和重启恢复。　【已对齐 2027-01-02：新增 appstate/model/PluginManager.ets 投影与中文文案，SessionHub 接线 pluginManager/listBundles、listPlugins、installBundle、setBundleEnabled、setPluginEnabled、removeBundle（重读核对生效、待批准构建重试、失败/重启/回滚提示）；重写 SettingsPluginsContent 支持安装来源、启停、移除确认、版本与条目标识、刷新；新增 tools/check-mobile-plugin-manager.mjs，已跑 check-mobile-plugin-manager、check-mobile-code-syntax、check-mobile-ui 通过；待真机验收】
- [ ] **E02 · P1 · 条件｜构建审批和同步恢复**　对照 `BuildApproval`、`ClientSyncNotice`、`FailureNotice`、`CordisPanel`。需要区分构建待批准、服务器已启用但客户端未同步、配置失败和回滚。推荐卡能启用单个官方插件不等于插件管理已完成。　【已对齐 2027-01-02：插件管理页区分构建脚本待批准（pendingBuilds 列表+批准并重试/取消）、已应用但 Loader 条目未 active 的未同步提示（bundleSyncPending+刷新重读）、失败未改动与失败回滚（failureRolledBack/changeNoticeText，拒绝类与回滚类文案分离）、需重启原因提示与重试；新增投影单测 VM 用例，已跑 check-mobile-plugin-manager、check-mobile-code-syntax、check-mobile-ui 通过；原生无 Web 客户端模块图，同步按宿主启用态与本端 Loader 条目核对，动态 Cordis 面板归 E09/E13 范围；待真机验收】
- [ ] **E03 · P2 · 条件｜插件市场**　核对 `DiscoverSection` 与 `PluginDetailSection` 的索引源、刷新、详情和安装。仅在市场已启用时显示，不把实验插件清单当作市场。　【已对齐 2027-01-02：新增 appstate/model/PluginMarket.ets（listIndexes/setIndexes/search/readEntryDetail 投影、默认版本与来源、安装状态与兼容判定、详情摘要限长）；SessionHub 增加市场探测与刷新、索引源增删选用、搜索/翻页（fetchedAt 固定索引防拼页）、详情读取、按 install.spec+registry 安装；插件页仅在 pluginMarket 端点可用（marketAvailable）时渲染市场区，不读取实验插件清单；新增 tools/check-mobile-plugin-market.mjs，已跑 check-mobile-plugin-market、check-mobile-code-syntax、check-mobile-ui 通过；待真机验收（需宿主启用市场扩展）】
- [ ] **E04 · P1 · 缺入口｜自定义技能编辑**　DSHM Web 扩展有技能新建与保存修改。原生有技能清单、行内调用和结果。补查看完整说明、创建、编辑、删除及刷新，内置技能保持只读。　【已对齐 2027-01-02：新增 connection/protocol/ExtensionsApi.ets 与 Connection 封装（仅本机 127.0.0.1 Host，带 Origin/Cookie/JSON 调用 /dshm-ext/list|save-skill|delete-skill|save-command|delete-command，连接变化丢弃旧回包）；新增 appstate/model/UserExtensions.ets 投影/名称校验/内置只读/草稿与请求体构造；SessionHub 增加 refreshUserExtensions、saveUserSkillDraft、deleteUserSkillByName（保存删除后重读清单并刷新 skills/commands）；技能页新增「用户技能与命令管理」区，支持刷新、查看完整说明（可复制）、新建、编辑、删除确认，内置技能只读；新增 tools/check-mobile-user-extensions.mjs，已跑 check-mobile-user-extensions、check-mobile-code-syntax、check-mobile-ui 通过；远端主机明确提示不可用；待真机验收】
- [ ] **E05 · P1 · 缺入口｜用户斜杠命令管理**　Web 扩展支持设置名称和带 `$ARGUMENTS` 的命令正文。原生可调用命令，未见完整维护页。验证重名、无效名称、编辑、删除、参数传递和新会话可见性。　【已对齐 2027-01-02：复用 E04 的 ExtensionsApi/UserExtensions/SessionHub 通道（/dshm-ext/save-command|delete-command），技能页管理区新增斜杠命令列表、新建/编辑/删除确认、名称规则与宿主保留名（goal/compact/feedback/record）拦截、新建或重命名重名拦截、$ARGUMENTS 占位符提示与含占位符标记，保存/删除后重读清单并刷新 commands 供新会话与调用可见；tools/check-mobile-user-extensions.mjs 覆盖命令校验/载荷/锚点，已跑 check-mobile-user-extensions、check-mobile-code-syntax、check-mobile-ui 通过；真实命令参数传递与新会话可见性待真机验收】
- [ ] **E06 · P1 · 条件｜官方连接器**　Web 有 `ConnectorsTab`、`ConnectorPage` 和账号连接流程。原生未见等价管理页。确认宿主开放后再验安装、登录、授权撤销和调用状态。　【卡住 2027-01-02：已核对 dshcompat/Endpoints.ets 存在 connectors/watchServers|saveServer|removeServer|setServerEnabled|scanImports|importServers 及 connectorAccounts/watch|start|cancel 契约，但 phone/MobileShell.ets 与 appstate/SessionHub.ets 均无任何 connectors/connectorAccounts 接线（计数为 0）；端侧 profile hostcore/profile/ondevice/cordis.patch.yml 未配置连接器/账号插件，离线环境无真实宿主与外部账号，无法确认宿主是否开放、无法验证安装/登录/授权撤销/调用状态。下一步：先在真机确认宿主开放 connectors 与 connectorAccounts 流，再按其 watchServers/connectorAccounts 基线+增量帧形状在 SessionHub 增加订阅与账号登录入口并真机验收。】
- [ ] **E07 · P1 · 条件｜自定义 MCP 服务**　对照 `CustomServersSection`、`ImportServersDialog`、`ServerDetail`，核对新增、导入预览、编辑、开关、移除、错误状态和工具可见性。保护密钥，远端不可用时明确提示。　【卡住 2027-01-02：已核对 dshcompat/Endpoints.ets 存在 mcpManager/watch|probe|restart 与 connectors/scanImports|importServers|saveServer|removeServer|setServerEnabled 契约，但 phone/MobileShell.ets 与 appstate/SessionHub.ets 均无 mcpManager/connectors 接线；端侧 profile hostcore/profile/ondevice/cordis.patch.yml 未配置 MCP/连接器插件，本环境无真实宿主与远端 MCP 服务，无法验证新增/导入预览/编辑/开关/移除/错误态/工具可见性，也无法验证密钥脱敏与远端不可用提示。下一步：真机确认宿主开放 mcpManager/watch 与 connectors 导入接口后，再实现带 revision 校验的表单、密钥只写不回显与工具清单展示并验收。】
- [ ] **E08 · P1 · 部分｜第三方界面扩展**　原生有少数已登记操作卡，未见通用挂载 Web 插槽的机制。分别盘点输入区、消息行、设置页、会话视图、侧栏与自定义页面。至少用两个互不依赖的真实插件测试共存、卸载和升级后恢复。　【卡住 2027-01-02：手机端为纯 ArkUI 原生壳（phone/src/main/ets/mobile，无 WebView/DOM 插槽宿主），第三方 Web 插件的客户端插槽（输入区/消息行/设置页/会话视图/侧栏/自定义页面）由 Web 客户端模块与 slots 机制挂载，原生仅内置少量固定操作卡，无通用挂载契约；本环境无真实第三方插件包、无真机，无法用两个互不依赖真实插件验证共存、卸载与升级恢复。下一步：先盘点原生已登记操作卡与六大插槽的缺口清单，设计插件清单到原生扩展点的受控映射（或内嵌 Web 客户端视图方案）再真机验收。】
- [ ] **E09 · P2 · 条件｜个性化页面与创建插件**　Web `EntryMenuContent`、`CreatePluginMenuItem` 有创建入口，原生已有卡片位置选择、忽略与确认。需在隔离环境验证创建、打开、重新进入、删除和构建失败，不能把仅选择位置当作创建成功。　【卡住 2027-01-02：dshcompat/Endpoints.ets 仅有 dynamicCordisRunner/inventory|runHostHalf|invoke|settleUserRun|stopFromPanel|undefineFromPanel 等契约，phone/MobileShell.ets 与 appstate/SessionHub.ets 均无 dynamicCordisRunner 接线与创建插件入口；原生现有卡片位置选择/忽略/确认只属于入口卡片偏好，不等于插件创建。创建需真实模型代理与隔离宿主环境验证创建/打开/重新进入/删除/构建失败，本环境无隔离宿主与真机，无法完成，故不冒充创建成功。下一步：在隔离真机环境接通 dynamicCordisRunner 并验证全生命周期后再纳入。】
- [ ] **E10 · P3 · 条件｜Forge 与代码托管**　实验包含分支选取、变更请求、提交与文件差异视图。手机现有按轮改动审阅不覆盖整套代码托管流程。先判定 GitHub、GitLab 与工作树能力是否在当前宿主启用，读操作与写操作分别验收。　【卡住 2027-01-02：dshcompat/Endpoints.ets 含 forgePanel/* 65 处契约（含 hostReadiness、worktreeBases、changeRequest*、localCommits/localDiff、merge 等），但 phone/MobileShell.ets 与 appstate/SessionHub.ets 无任何 forgePanel 接线；端侧 profile hostcore/profile/ondevice/cordis.patch.yml 未配置 forge/代码托管/工作树扩展，本环境无 GitHub/GitLab 账号与真实宿主，无法判定宿主是否启用，也无法分别验收读操作与写操作。按实验功能默认不启用处理；下一步先在真机调用 forgePanel/hostReadiness 判定宿主与托管平台能力，再决定是否提供受控入口。】
- [ ] **E11 · P3 · 条件｜思考翻译与聚合统计**　实验包 `cot-translation`、`stats` 有翻译和统计页。原生思考过程、单轮与会话统计已有，跨会话汇总和翻译入口需独立核对。不得默认向外部服务传递推理正文。　【卡住 2027-01-02：dshcompat/Endpoints.ets 仅有 cotTranslation/limits|translate 契约，phone/MobileShell.ets 与 appstate/SessionHub.ets 无 cotTranslation 接线，端侧 profile hostcore/profile/ondevice/cordis.patch.yml 未配置 cot-translation/stats 扩展；原生已有思考过程查看与单轮/会话对话统计，但跨会话汇总与翻译入口需宿主开放后逐项核对。在未取得用户明确同意前不得默认调用 cotTranslation/translate 向外部服务传递推理正文；本环境无真实宿主与外部服务，故保持默认关闭并标注卡住。下一步：真机确认宿主启用 stats 后补跨会话汇总（仅本地聚合），翻译入口需单独同意与脱敏设计。】
- [ ] **E12 · P3 · 条件｜语音配置和协作扩展**　实验语音输入含麦克风选择、准备状态和波形，手机已有端侧听写与 MOSS。另核对 LiveShare、工作树、自动审查等宿主扩展是否实际暴露用户入口，未确认前不列为默认必装项。　【卡住 2027-01-02：端侧 profile hostcore/profile/ondevice/cordis.patch.yml 已启用 speech-to-text、speech-to-text-sensevoice（由 hostcore/speech-provider 改为 HMS 系统语音队列桥）、api-speech-to-text、ui-voice-input，但手机端已有端侧听写与 MOSS，不接入 Web 语音输入配置（麦克风选择/准备状态/波形）；dshcompat/Endpoints.ets 含 liveshareShares/* 16 处等契约，phone/MobileShell.ets 与 appstate/SessionHub.ets 无任何接线，profile 亦未配置 liveshare/worktree/auto-review，无法确认宿主是否暴露用户入口。未确认前不列为默认必装。下一步：真机核对宿主语音配置页与 LiveShare/工作树/自动审查入口后再决定是否提供原生入口并验收。】
- [ ] **E13 · P3 · 条件｜开发者工具**　Web 的 `slot-inspector`、Cordis 调试与页面挂载诊断不等同于手机「诊断与日志」。如有需要，仅在开发或 QA 条件下提供，注意脱敏和隐藏内部字段。　【卡住 2027-01-02：slot-inspector、Cordis 调试与页面挂载诊断属于 Web 客户端/实验 inspects 资源（core-recipe.json 的 prune 说明记录了 dsh-experimental-inspector/devtools 面板资源），dshcompat/Endpoints.ets 有 dynamicCordisRunner/* 契约但 phone/MobileShell.ets 与 appstate/SessionHub.ets 无接线，端侧 profile 未配置 cordis-host-runner/slot-inspector；手机「诊断与日志」是用户侧日志与连接诊断，不等价。本环境无法做真机诊断页面验证，且按条件仅在开发/QA 条件下提供并脱敏隐藏内部字段，默认不向普通用户暴露。下一步：如需 QA 版，单独以构建开关隔离并提供字段脱敏白名单后再验收。】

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
