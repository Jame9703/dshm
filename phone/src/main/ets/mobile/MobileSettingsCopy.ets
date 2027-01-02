/**
 * 手机端通用设置：可见性过滤、中文文案与原生字号换算（零依赖，供 fixture 直接执行）。
 *
 * 文案取自官方 WebUI 各包的 zh 字典：
 *   dsh-client-ui-theme/src/client/locales.ts
 *   dsh-client-ui-conversation/src/client/locales.ts
 *   dsh-client-ui-chat/src/client/locale.ts
 * 只保留 ArkUI 原生界面实际能生效的设置项；仅 WebUI 支持的项在手机端隐藏。
 */

/** 该通用设置项是否在手机原生界面展示。 */
export function generalSettingVisible(key: string): boolean {
  if (key === 'agent-preset-registry.selectedDefault') {
    return false;
  }
  if (key.startsWith('ui-theme.')) {
    return key === 'ui-theme.fontSize' || key === 'ui-theme.codeFontSize' ||
      key === 'ui-theme.textFontFamily' || key === 'ui-theme.codeFontFamily' ||
      key === 'ui-theme.terminalFontSize' || key === 'ui-theme.terminalFontFamily';
  }
  if (key.startsWith('locale.')) {
    return false;
  }
  if (key.startsWith('ui-conversation.')) {
    return key === 'ui-conversation.busyEnter';
  }
  if (key.startsWith('ui-chat.')) {
    return key === 'ui-chat.transcriptView' || key === 'ui-chat.collapseTiming' ||
      key === 'ui-chat.foldedReplies' || key === 'ui-chat.performanceUsage';
  }
  return !key.startsWith('agent-default-model.') && !key.startsWith('permission.')
    && !key.startsWith('ui-settings-account.') && !key.startsWith('ui-onboarding.');
}

export const EXECUTION_KEYS: string[] = [
  'agent-loop.maxParallelToolCalls', 'bash-sandbox.timeoutMs', 'bash-sandbox.maxOutputBytes'
];

export function isExecutionLimit(key: string): boolean {
  return EXECUTION_KEYS.includes(key);
}

export function generalGroupIconKind(title: string): string {
  if (title === 'session-log-deepseek') { return 'general:session-log-deepseek'; }
  if (title === 'ui-theme') {
    return 'general:ui-theme';
  }
  if (title === 'ui-conversation') {
    return 'general:ui-conversation';
  }
  if (title === 'subagent') {
    return 'general:subagent';
  }
  if (title === 'execution') {
    return 'general:execution';
  }
  return 'general';
}

export function generalGroupLabel(title: string): string {
  if (title === 'session-log-deepseek') { return '数据与隐私'; }
  if (title === 'ui-theme') {
    return '字体与显示';
  }
  if (title === 'ui-conversation') {
    return '会话交互';
  }
  if (title === 'ui-chat') {
    return '对话显示';
  }
  if (title === 'subagent') {
    return '子智能体';
  }
  if (title === 'execution') {
    return '工具执行';
  }
  return title;
}

export function generalGroupSummary(title: string): string {
  if (title === 'session-log-deepseek') { return 'DeepSeek 会话日志'; }
  if (title === 'ui-theme') {
    return '会话内容、代码与终端的字体和字号';
  }
  if (title === 'ui-conversation') {
    return '繁忙时的发送行为';
  }
  if (title === 'ui-chat') {
    return '工作步骤、回复与用量';
  }
  if (title === 'subagent') {
    return '委派层数与并发数量';
  }
  if (title === 'execution') {
    return '控制模型调用工具和运行命令的方式';
  }
  if (title === '其他已修改项') {
    return '用户改过的其它 Host 设置';
  }
  return 'Host 通用设置分组';
}

export function generalItemLabel(key: string, fallback: string): string {
  if (key === 'session-log-deepseek.enabled') { return '上传会话日志'; }
  if (key === 'ui-theme.textFontFamily') {
    return '正文字体';
  }
  if (key === 'ui-theme.codeFontFamily') {
    return '代码字体';
  }
  if (key === 'ui-theme.terminalFontFamily') {
    return '终端字体';
  }
  if (key === 'ui-theme.terminalFontSize') {
    return '终端字号';
  }
  if (key === 'ui-chat.transcriptView') {
    return '工作步骤展示';
  }
  if (key === 'ui-chat.collapseTiming') {
    return '工作步骤收起时机';
  }
  if (key === 'ui-chat.foldedReplies') {
    return '收起后显示的回复';
  }
  if (key === 'ui-chat.performanceUsage') {
    return '性能与用量';
  }
  if (key === 'ui-settings.enabled') {
    return '显示代码工作视图';
  }
  if (key === 'ui-theme.fontSize') {
    return '字号大小';
  }
  if (key === 'ui-theme.codeFontSize') {
    return '代码字号';
  }
  if (key === 'ui-conversation.busyEnter') {
    return '繁忙时的发送行为';
  }
  if (key === 'subagent.maxDepth') {
    return '最大委派深度';
  }
  if (key === 'subagent.maxActiveSubagents') {
    return '最大并发数';
  }
  if (key === 'agent-loop.maxParallelToolCalls') {
    return '并行工具调用数';
  }
  if (key === 'bash-sandbox.timeoutMs') {
    return '命令超时';
  }
  if (key === 'bash-sandbox.maxOutputBytes') {
    return '单流输出上限';
  }
  return fallback;
}

export function generalItemHint(key: string, rawHint: string): string {
  if (key === 'session-log-deepseek.enabled') {
    return '开启后，使用 DeepSeek 官方接口或主机允许的自定义接口时，会随模型请求上传会话日志。';
  }
  if (key === 'ui-theme.textFontFamily') {
    return '输入手机已安装的字体名称，多个名称用英文逗号分隔。留空使用系统字体。';
  }
  if (key === 'ui-theme.codeFontFamily') {
    return '用于代码和工具输出。用英文逗号分隔多个字体，留空使用等宽字体。';
  }
  if (key === 'ui-theme.terminalFontFamily') {
    return '用于终端输出与命令输入。多个字体用英文逗号分隔，留空使用系统等宽字体。';
  }
  if (key === 'ui-chat.transcriptView') {
    return '设置工具调用和历史工作步骤的详细程度。';
  }
  if (key === 'ui-chat.collapseTiming') {
    return '选择回答结束时或收到下一条消息后自动收起工作步骤。';
  }
  if (key === 'ui-chat.foldedReplies') {
    return '工作步骤收起后，保留全部回复或仅保留最终回答。';
  }
  if (key === 'ui-chat.performanceUsage') {
    return '选择用量统计页显示的详细程度。';
  }
  if (key === 'ui-settings.enabled') {
    return '显示工具执行细节和编程专用 Agent 预设。此偏好与 WebUI 同步。';
  }
  if (key === 'ui-theme.fontSize') {
    return '仅影响会话内容的字号';
  }
  if (key === 'ui-theme.codeFontSize') {
    return '用于代码块、行内代码与工具输出';
  }
  if (key === 'ui-theme.terminalFontSize') {
    return '用于终端输出与命令输入，可选 10 到 20 px';
  }
  if (key === 'ui-conversation.busyEnter') {
    return '智能体运行时发送新消息的处理方式';
  }
  if (key === 'subagent.maxDepth') {
    return '设为 0 可关闭委派。设为 1 时仅主会话可委派，设为 2 时子智能体也可委派。';
  }
  if (key === 'subagent.maxActiveSubagents') {
    return '允许同时运行的子智能体数量上限。';
  }
  if (key === 'agent-loop.maxParallelToolCalls') {
    return '模型单步可同时执行的工具调用数上限。';
  }
  if (key === 'bash-sandbox.timeoutMs') {
    return '模型未指定时使用此时限，最长不超过主机上限。超时后命令可能转入后台。';
  }
  if (key === 'bash-sandbox.maxOutputBytes') {
    return '模型运行命令时，标准输出和错误输出分别计数。超出部分可能被截断。';
  }
  let hint: string = rawHint.replace(`Host 设置项 ${key}`, '').trim();
  while (hint.length > 0) {
    const tail: string = hint.substring(hint.length - 1);
    if (tail === ';' || tail === '；' || tail === ',' || tail === '，' || tail === ' ') {
      hint = hint.substring(0, hint.length - 1).trim();
    } else {
      break;
    }
  }
  return hint;
}

/** 选择项的显示文案（参照 WebUI zh 字典）；无译文时退回 fallback 或原值。 */
export function generalChoiceText(key: string, value: string, fallback: string): string {
  if (key === 'ui-chat.transcriptView') {
    if (value === 'compact') { return '简洁'; }
    if (value === 'standard') { return '标准'; }
    if (value === 'verbose') { return '完全展开'; }
    if (value === 'detailed' || value === 'normal' || value === 'expanded' || !value) { return '详细'; }
  }
  if (key === 'ui-chat.collapseTiming') {
    if (value === 'completion') { return '回答结束后'; }
    if (value === 'next-input') { return '下次有新消息时'; }
  }
  if (key === 'ui-chat.foldedReplies') {
    if (value === 'all') { return '全部回复'; }
    if (value === 'final') { return '仅最终回答'; }
  }
  if (key === 'ui-chat.performanceUsage') {
    if (value === 'compact') { return '简洁'; }
    if (value === 'detailed') { return '详细'; }
  }
  if (key === 'ui-conversation.busyEnter') {
    if (value === 'queue') {
      return '排队发送';
    }
    if (value === 'steer') {
      return '插话发送';
    }
  }
  return fallback.length > 0 ? fallback : value;
}

/** 纯文本值的显示文案：字号类补上 WebUI 的 px 单位。 */
export function generalSettingValueText(key: string, textValue: string): string {
  if ((key === 'ui-theme.fontSize' || key === 'ui-theme.codeFontSize' ||
    key === 'ui-theme.terminalFontSize') && textValue.length > 0) {
    return `${textValue} px`;
  }
  if (isExecutionLimit(key) && textValue.length > 0) {
    const trimmed: string = textValue.trim();
    if (trimmed.length === 0) {
      return textValue;
    }
    if (key === 'agent-loop.maxParallelToolCalls') {
      return `${trimmed} 个`;
    }
    if (key === 'bash-sandbox.maxOutputBytes') {
      return `${trimmed} 字节`;
    }
    if (/^[0-9]+$/.test(trimmed)) {
      const parsed: number = Number(trimmed);
      if (Number.isSafeInteger(parsed) && parsed > 0 && parsed % 1000 === 0) {
        return `${parsed / 1000} 秒`;
      }
    }
    return `${trimmed} 毫秒`;
  }
  return textValue;
}

/** 把 Host 字号设置（默认 14 px）换算为原生会话正文基准字号（默认 15）。 */
export function conversationBodyFontSize(settingText: string): number {
  let hostPx: number = 14;
  const trimmed: string = settingText.trim();
  if (trimmed.length > 0) {
    const parsed: number = Number(trimmed);
    if (parsed === parsed && parsed > 0) {
      hostPx = parsed;
    }
  }
  let nativeSize: number = 15 + (hostPx - 14);
  if (nativeSize < 11) {
    nativeSize = 11;
  }
  if (nativeSize > 23) {
    nativeSize = 23;
  }
  return Math.round(nativeSize);
}

/** 把 Host 代码字号设置（默认 11 px）换算为原生代码块字号（默认 13）。 */
export function conversationCodeFontSize(settingText: string): number {
  let hostPx: number = 11;
  const trimmed: string = settingText.trim();
  if (trimmed.length > 0) {
    const parsed: number = Number(trimmed);
    if (parsed === parsed && parsed > 0) {
      hostPx = parsed;
    }
  }
  let nativeSize: number = 13 + (hostPx - 11);
  if (nativeSize < 12) {
    nativeSize = 12;
  }
  if (nativeSize > 18) {
    nativeSize = 18;
  }
  return Math.round(nativeSize);
}

/** 安全转换 Host 终端字号（范围 10–20 px，默认 13）为原生终端字号。 */
export function terminalFontSize(raw: string): number {
  const trimmed: string = raw.trim();
  if (trimmed.length > 0) {
    const parsed: number = Number(trimmed);
    if (parsed === parsed && parsed > 0 && parsed !== Infinity) {
      let size: number = Math.round(parsed);
      if (size < 10) {
        size = 10;
      }
      if (size > 20) {
        size = 20;
      }
      return size;
    }
  }
  return 13;
}

/** 繁忙时是否采用插话发送（ui-conversation.busyEnter = steer）。 */
export function busyEnterSteers(settingText: string): boolean {
  return settingText === 'steer';
}

// WebUI 保存带引号的 CSS 字体列表，ArkUI 只接收字体名，不加载外部字体。
export function nativeFontList(value: string, code: boolean): string {
  const names: string[] = [];
  for (const part of value.split(',')) {
    const name: string = part.replace(/["'<>\\\x00-\x1f\x7f]/g, '').trim();
    if (name.length > 0 && name.length <= 100 && !name.includes('(') && names.indexOf(name) < 0) {
      names.push(name);
    }
  }
  if (code && names.indexOf('monospace') < 0) {
    names.push('monospace');
  }
  return names.join(',');
}

export function transcriptMode(value: string): string {
  return value === 'compact' || value === 'standard' || value === 'verbose' ? value : 'detailed';
}
