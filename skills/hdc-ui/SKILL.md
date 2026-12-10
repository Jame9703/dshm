---
name: hdc-ui
description: "通过 HDC-direct 或 DevEco HDC 操作已连接的鸿蒙平板、手机或 2in1。在需要查看真机界面、定位和点击控件、输入文字、滑动或验证页面变化时使用。"
---

# HDC 真机界面操作

用 Node 运行本技能目录下的 `scripts/ui.mjs`。Windows PowerShell 中可将 `$ui` 设为脚本的绝对路径。脚本通过现有 HDC 连接操作默认显示屏。HDC 来自 PATH，也可用 `HDC_BIN` 指定兼容 HDC CLI 的可执行文件。

```powershell
node $ui open --bundle com.dshm.dshmbeta --ability EntryAbility
node $ui tap --bundle com.dshm.dshmbeta --name 鸿蒙特性设置 --role button --expect 配色
```

正式版 DSHM 的包名为 `com.dshm.dshclient`。以当次 `see` 返回的控件名称为准。多台设备时先用 `devices` 获取连接键，之后传 `--device KEY` 或设置 `HDC_UI_TARGET`。`--bundle NAME` 限定应用，输入限定在前台。

## 选择操作方式

- `open --bundle NAME` 等待系统启动回执。已知入口时加 `--ability NAME`，节省包信息查询。继续操作冷启动的应用时，可加 `--expect 页面控件` 等待可用内容。
- 只知道控件名时直接用 `tap --name 名称`。用 `--role` 消除文字标签和按钮同名，仍有多个候选时从返回列表选择 `--ref`。返回的 `nodes` 优先列出新出现或状态变化的控件。
- 已观察到目标按钮且页面未变化时，可用 `tap --at X,Y --frame TOKEN`。直接传 `see` 的节点 `at` 和同一结果的顶层 `frame`。20 秒内有效，设备、前台窗口和窗口范围须一致。窗口内内容仍可能更新，涉及提交或设置变更时优先实时定位并验证。无确认条件时，这条命令以输入回执返回。
- 有多个已知步骤时，用 `run --file path.json [--device KEY]` 一次执行。文件是 UTF-8 JSON，顶层数组包含 1–20 个命令参数数组。脚本按顺序执行并返回逐步耗时，遇到错误立即停下。根据已完成步骤和 `inputAttempted` 确定接下来从哪里继续。

```json
[
  ["open", "--bundle", "com.dshm.dshmbeta", "--ability", "EntryAbility", "--expect", "全局面板"],
  ["tap", "--bundle", "com.dshm.dshmbeta", "--name", "鸿蒙特性设置", "--role", "button", "--expect", "配色"],
  ["tap", "--bundle", "com.dshm.dshmbeta", "--name", "设备与连接", "--role", "button", "--expect", "本机操控"]
]
```

用 `--expect 名称` 或 `--gone 名称` 验证，或用 `wait` 单独等待。`alreadyMatched: true` 表示动作前条件已成立。`input-issued` 只表示输入已发出。下一步会读取界面时，可以对普通点击、输入、滑动和按键使用 `--no-readback`。若错误带 `inputAttempted: true`，先观察当前状态再继续。

`see --find 关键词` 按文本、说明、组件 ID 或类型过滤。`type` 输入单行文本。`swipe --direction up` 表示手指向上滑，可用 `--ref` 指定滚动区。`key --key Back` 和 `key --key Home` 用于系统导航。只有画布或控件缺失时，用 `shot --out 新文件.png` 查看整屏，再按整张预览的尺寸传 `tap --at X,Y --view 宽x高`。
