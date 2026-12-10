---
name: hdc-ui
description: "通过 HDC-direct 或 DevEco HDC 操作已连接的鸿蒙平板、手机或 2in1。在需要查看真机界面、定位和点击控件、输入文字、滑动或验证页面变化时使用。"
---

# HDC 真机界面操作

用 Node 运行本技能目录下的 `scripts/ui.mjs`。Windows PowerShell 中可将 `$ui` 设为脚本的绝对路径。脚本通过现有 HDC 连接调用设备上的 uitest，支持默认显示屏。HDC 来自 PATH，也可用 `HDC_BIN` 指定兼容 HDC CLI 的可执行文件。只需要一次操作时可以直接按名称执行。

```powershell
node $ui see --find 搜索
node $ui tap --name 搜索对话 --expect 搜索对话名称
node $ui type --name 搜索对话名称 --value '测试 A' --expect '测试 A'
node $ui tap --name 取消 --gone 搜索对话名称
```

上例使用大圣 DSH 已展开侧栏时的标签。其他页面以当次 `see` 返回的名称为准。默认只列前台窗口的控件。多台设备时用 `devices` 获取连接键，之后带 `--device KEY` 或设置 `HDC_UI_TARGET`。`--bundle NAME` 可以限定应用，执行输入时该窗口需要在前台。

打开已知包名的应用可直接用 `open --bundle com.mayun.dsh --expect 切换聊天角色`。脚本读取已安装应用的入口并确认前台窗口；有明确入口时可传 `--ability NAME`。

弹窗里文字和开关同名时，用 `tap --name '允许 AI 操作手机' --role switch` 指定类型。操作返回 `input-issued` 时，`nodes` 会优先列出新出现或状态变化的控件，`newOrChanged` 是其数量。可直接从这些控件读值，需要确认完成时仍以任务指定的页面内容为准。

- `see --find 关键词` 按文本、说明、组件 ID 或类型过滤。列表截断时用 `--limit 100` 或缩小查询。`tap --name` 精确匹配，重名时从候选的类型、边界选择 `--ref`。输入前会重新读取布局，过期引用需要重新定位。
- 有可观察的结果时，把 `--expect 名称` 或 `--gone 名称` 写在同一条操作命令中。脚本只轮询页面。`alreadyMatched: true` 表示动作前条件已经成立，不能据此判定发生了页面切换。读页面也可以单独用 `wait --expect 名称 --timeout 8`。
- `type` 在指定位置输入单行文字。覆盖、追加及可读回的内容由输入框决定。需要确认时观察字段值；密码等不可读字段改查下一步可见状态。`swipe --direction up` 表示手指向上滑，滚动区域可用 `--ref` 限定。`key --key Back` 和 `key --key Home` 适用于系统导航。
- 控件缺失、弹层遮挡或只有画布时，用 `shot --out 新文件.png` 获取完整屏幕并查看图片。按实际看到的**整张预览图**像素传 `tap --at X,Y --view 宽x高`，脚本会换算为设备坐标，并检查宽高比和窗口范围。不要用裁剪图估算坐标。弹层打开时以最上层可见内容为准。
- `input-issued` 表示指令已执行，结果仍需看返回的界面或截图。失败结果中的 `inputAttempted: true` 表示可能已经输入。先检查现状再决定下一步，尤其是发送、确认和切换开关。
