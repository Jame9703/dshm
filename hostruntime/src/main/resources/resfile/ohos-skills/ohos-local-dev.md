---
name: ohos-local-dev
description: 在鸿蒙 PC 或具备原生开发工具链的鸿蒙平板上完成应用开发，涵盖 DevEco 环境、ArkTS、构建、调试签名和本机安装验证。
---

# 鸿蒙本机开发

按用户当前需要进入对应阶段。只配置或检查开发环境时，先确认工具和设备可用，空工作区也能完成这一步。开始编写、构建或部署具体工程时，再按需读取项目约定，确认路径、product、模块、包名和设备。

## 环境与安装

- 分别核对 DevEco Studio、DevEco CLI 和 Command Line Tools。Studio 状态以设备应用列表或用户已确认的信息为准。检查 CLI 要用实际构建所在的原生终端，例如 HiShell。在同一终端用 `command -v devecocli`、`devecocli --version` 和 `devecocli device list` 区分命令可用、工具链可用和设备已连接。
- DSHM 的应用沙箱、guest 和系统终端各有 PATH 与权限。前两者返回 `not found` 或 `EPERM` 时只说明当前执行环境不可见；`openharmony/arm64` 也不足以证明正在使用系统终端。用户说系统 CLI 已保留时，先查系统终端中的实际命令或 npm 用户前缀。当前设备技能无法执行或读回原生终端输出时，只请用户提供上述只读结果，CLI 装机状态记为待核验。
- 原生 CLI 可执行且报告 `No toolchain found` 时，查现有官方 Command Line Tools。若工具链根可读且有 SDK 和 HDC，先对单条命令设置 `COMMAND_LINE_TOOL_PATH="<工具链根>"` 并重试设备查询。仅在用户要求配置环境且验证通过后保存到原生终端配置，避免覆盖已有有效值。Studio 卸载后也可走这条路径。
- 只有确认任务所需组件缺失时，才列明缺项、用途和来源并**先问用户是否安装**。用户需要 IDE 时，从「应用市场 → 我的 → 应用尝鲜」找鸿蒙电脑版 DevEco Studio 公测版，平板入口以设备上实际显示为准。CLI 可按华为说明安装 `npm install -g @deveco/deveco-cli@stable`，原生版本选择见下一条。安装后在同一原生终端复查版本、工具链和设备。
- 安装说明随版本变化。需要装机时核对[华为 DevEco Studio 和 CLI 页面](https://developer.huawei.com/consumer/cn/deveco-studio/)与[DevEco CLI 命令指南](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/ide-deveco-cli-options/)。
- 在鸿蒙原生终端用 `node -p process.platform` 核对平台。若已装的稳定版 CLI 找不到实际存在的 Studio 或拒绝系统自带的 Command Line Tools，检查华为官方 npm 发行版是否含 OpenHarmony 原生子包。在具备该子包的设备上可用 `npm install -g @deveco/deveco-cli@latest` 安装官方尝鲜版。核对实际执行的 `devecocli --version` 并重试同一个构建。

## 编写代码与查资料

- 优先从 DevEco CLI 提供的技能找答案。`devecocli skills list` 看名字，`devecocli skills find <关键词>` 定向找摘要。写或改 `.ets` 前查阅 `hmos-arkui-develop-skill`，再按问题挑一个相关技能。已在本机时直接读所需入口。需要取回时，先核对 CLI 帮助。对标为 `[built-in]` 的技能，用 `devecocli init --skill --path <任务临时目录>` 解出 CLI 随附技能。对目录中其他选定技能，用 `devecocli skills add --skill <name> --path <任务临时目录>`。只读该技能入口和它指向的相关资料，临时目录放在模型的技能目录之外。
- 技能不覆盖的问题，按工程的 SDK/API 档位查官方资料。先用 `devecocli docs search --limit 5 <关键词>`，选相关结果用 `devecocli docs read <documentId>`。本地知识库不可用时查华为开发者联盟官方文档。源码和本地 SDK 用来核对实际声明、导入和设备兼容性。

## 构建和调试签名

- 在工程根按项目要求运行 `devecocli build --product <product> --build-mode debug`，让 CLI 调用 OHPM、Hvigor 和 SDK。保留原始构建结果，处理首个有因果关系的报错，核对模块、文件、行号和错误码。用项目要求的静态检查，再构建同一 product。记录本次生成的模块产物。
- CLI 尚不可用时，检查 Studio 集成终端实际提供的 `ohpm`、`hvigorw`、SDK 和 `hdc`。这些已有工具可以先按项目约定验证本机构建。若 ArkTS 编译报 `EACCES`，且错误指向工程所在沙箱临时目录的上级，把可移植的测试工程移到已获授权的开发目录后重试。先核对来自工具链还是源码的错误，避免通过修改系统目录权限来构建。
- 构建完成后核对 HAP/HSP 的包名、模块、版本、设备类型和签名状态。日志若显示 `Will skip sign`，即使 `SignHap` 任务已结束也要继续处理签名。当前签名有效且匹配目标设备时直接用。只有本轮需要申请或更新调试签名时才检查 `devecocli auth status`。未登录时请用户本人通过 `devecocli auth login` 的授权页面登录，之后复查。
- 用 `devecocli signature generate --product <product>` 为目标 product 配置调试签名。用户有签名约定时按约定操作，保留原签名配置及物料，核对生成的配置绑定了正确的 product、应用身份和设备。用同一 product 重新构建并验签，必要时使用 SDK 的 `hap-sign-tool verify-app`。签名或版本冲突时查看设备与包的实际身份，再选兼容签名和包；保留设备上已有数据。
- 鸿蒙原生 CLI 登录时可能只在终端打印授权链接。请用户在同一设备的浏览器打开链接，并保留终端等待回调。CLI 和 Studio 的登录状态分别核对。用户暂时无法登录时，可复用同一包名、product 和目标设备已有的有效调试配置，并明确本次验证的是重新签包。
- CLI 暂不可用时，可用设备技能打开目标工程的 DevEco Studio「项目结构」，选择目标 product，再进入「签名配置 → 生成签名文件」。已有开发者登录时可复用，遇到登录或授权页面时由用户本人处理。配置后回到该工程的集成终端重新构建，并核对实际签名产物。

## 安装、调出和验证

- 进入本步骤时才加载设备操作技能，签名阶段已加载的可以继续用。在 DSHM 用 `skill` 加载 `ohos-device-control`，完成「设备与连接」和当前会话授权后使用 `device_launch`、`device_observe` 等。在 Codex 可用 `hdc-ui`。在授权宿主终端执行部署，通过设备技能确认目标、调出应用、操作与验证。
- 用 `devecocli device list` 或 `hdc list targets` 核对本机调试目标。取本机当前已授权的设备编号，多个目标时显式指定。使用本次已签名的模块产物，项目若有安装规约则按其顺序安装；例如 DSHM 先装 HSP，再装相应 HAP。按当前 CLI 帮助可用 `devecocli run --skip-build --product <product> --device <device>` 部署，或按项目规约用 `hdc -t <device> install -r <signed-module>`。安装回读需匹配包、模块和版本。
- 用产物的包名与入口 Ability 调出应用，核对窗口和可见页面，再操作并验证用户要求的状态变化。报错用项目日志或针对该设备、应用的 `devecocli log` / `hilog`。以实测结果分别汇报构建、签名、安装、启动和功能验证。
- 原生终端能构建的工程可以留在原有目录。DSHM 需要直接编辑时，先按 `ohos-workspace` 核对所选目录的实际权限；确需迁移或复制已有工程时，再与用户确认目标及副本用途。
- **DevEco Studio 可能采用自绘界面。** 能定位窗口但找不到控件时，构建、签名和日志直接走 CLI。必须操作界面时，身份和焦点确认后用当前截图定位，每次操作后重新观察确认；窗口移动、缩放、弹窗或登录页出现时重新定位。输入密码、验证码和账号授权由用户本人完成。画面无法可靠识别或没有适用的视觉工具时，报告具体待人工处理的界面步骤。
