import { ToolState, TrajectoryKind } from 'appstate';
import type { SessionJob, TrajectoryItem } from 'appstate';
import { getBoolean, getField, getNumber, getString, parseJson } from 'connection';
import { maskedDisplay } from './MobileSecretDisplay';

export interface CommandRun {
  text: string;
  color: number;
  bold: boolean;
}

export interface MobileCommandResult {
  runs?: CommandRun[];
  command: string;
  output: string;
  repeated: boolean;
  exit: string;
  failed: boolean;
  range: string;
  truncated: boolean;
  cwd: string;
}

/** 仅清理展示和复制用的文本。去除颜色、OSC、控制字符后再遮罩，避免转义序列打断匹配。 */
function visibleOutput(value: string): string {
  return maskedDisplay(value.replace(/\r\n?/g, '\n')
    .replace(/\x1b\][^\x07\x1b\n]*(?:\x07|\x1b\\|$)/g, '')
    .replace(/(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]/g, '')
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, ''));
}

// Only attach styling when removing SGR yields exactly the sanitized clipboard text.
// Other controls, redaction, unsupported color modes and excessive spans fall back to plain text.
function commandRuns(raw: string, clean: string): CommandRun[] | undefined {
  if (!raw.includes('\x1b[') && !raw.includes('\x9b')) { return undefined; }
  const value = raw.replace(/\r\n?/g, '\n');
  const sgr = /(?:\x1b\[|\x9b)([0-9;]{0,48})m/g;
  const runs: CommandRun[] = [];
  let start = 0;
  let offset = 0;
  let color = 0;
  let bold = false;
  let styled = false;
  let changes = 0;
  while (start < value.length) {
    const match = sgr.exec(value);
    const end = match ? match.index : value.length;
    if (end > start) {
      const text = value.slice(start, end);
      if (!clean.startsWith(text, offset) || runs.length >= 192) { return undefined; }
      runs.push({ text: text, color: color, bold: bold });
      offset += text.length;
      if (color || bold) { styled = true; }
    }
    if (!match) { break; }
    if (++changes > 512) { return undefined; }
    start = sgr.lastIndex;
    for (const part of match[1].split(';')) {
      const code = Number(part);
      if (code === 0) { color = 0; bold = false; }
      else if (code === 1) { bold = true; }
      else if (code === 22) { bold = false; }
      else if (code === 39) { color = 0; }
      else if ((code >= 30 && code <= 37) || (code >= 90 && code <= 97)) { color = code; }
      else if (code === 38 || code === 48 || code === 58) { return undefined; }
    }
  }
  return styled && offset === clean.length ? runs : undefined;
}

function foreground(args: Object): boolean {
  return getField(args, 'run_in_background') === undefined || getBoolean(args, 'run_in_background') === false;
}

/** 仅对单次执行的 shell 使用宿主的结尾标记。持久终端可输出任意同形文本。 */
export function mobileCommandResult(item: TrajectoryItem): MobileCommandResult | undefined {
  const name = item.toolName;
  const shell = name === 'bash' || name === 'pwsh';
  if ((!shell && name !== 'terminal_send' && name !== 'terminal_read') ||
    item.kind !== TrajectoryKind.TOOL || item.toolState !== ToolState.SUCCESS || !item.callId ||
    item.id !== 'ev-call-' + item.callId || item.cardCall !== true || item.toolSingleText !== true ||
    item.toolDiffStatus === 'nested' || item.streaming || !item.toolCallTurn || !Number.isSafeInteger(item.toolCallTurn) ||
    item.toolCallTurn < 1 || item.toolSuccessTurn !== item.toolCallTurn ||
    item.toolArgs.length > 32768 || item.toolOutput.length > 262144) { return undefined; }
  const args = parseJson(item.toolArgs);
  if (!args || !foreground(args)) { return undefined; }
  const cwd = item.terminalCwd ?? '';
  let command = '';
  let exit = '';
  let output = item.toolOutput;
  let repeated = false;
  let range = '';
  let truncated = false;
  if (shell) {
    command = getString(args, 'command') ?? '';
    if (!command.trim() || (!cwd && getField(args, 'description') === undefined) ||
      (getField(args, 'description') !== undefined && !getString(args, 'description')?.trim()) ||
      (getField(args, 'timeoutMs') !== undefined && !((getNumber(args, 'timeoutMs') ?? 0) > 0)) ||
      (getField(args, 'workdir') !== undefined && getString(args, 'workdir') === undefined) ||
      output.includes(' Full formatted result stored at: ') ||
      /(?:^|\n)\[still running after [^;\n]+ms; moved to background job [^\]\n]+\]$/.test(output)) {
      return undefined;
    }
    const status = /\n\[(?:exit code: (-?\d+|null)|killed by signal: ([^\]\n]+))\]$/.exec(output);
    exit = status ? status[1] ?? status[2] : '0';
    if (status) { output = output.slice(0, status.index + 1); }
    const marker = '[stderr]\n';
    const pos = output.indexOf(marker);
    if (pos > 0 && output[pos - 1] === '\n' && output.length === pos * 2 + marker.length &&
      output.slice(0, pos) === output.slice(pos + marker.length)) {
      repeated = true;
      output = output.slice(0, pos);
    }
  } else {
    if (!getString(args, 'sessionId')?.trim()) { return undefined; }
    if (name === 'terminal_send') {
      const text = getString(args, 'text');
      if (text === undefined || (getField(args, 'submit') !== undefined && getBoolean(args, 'submit') === undefined)) {
        return undefined;
      }
      command = text;
    } else {
      const offset = getNumber(args, 'offset');
      const count = getNumber(args, 'count');
      if ((getField(args, 'offset') !== undefined &&
        (offset === undefined || !Number.isSafeInteger(offset) || offset < 0)) ||
        (getField(args, 'count') !== undefined &&
        (count === undefined || !Number.isSafeInteger(count) || count < 1))) { return undefined; }
      const tail = /\n\[lines: (\d+)-(\d+) of (\d+)\](\n\[output truncated\])?$/.exec(output);
      if (!tail || !Number.isSafeInteger(Number(tail[3])) ||
        !Number.isSafeInteger(Number(tail[2])) || Number(tail[1]) > Number(tail[2]) ||
        (Number(tail[2]) > Number(tail[3]) && Number(tail[1]) !== Number(tail[2]))) { return undefined; }
      range = tail[1] + '–' + tail[2] + ' / ' + tail[3];
      truncated = !!tail[4];
      output = output.slice(0, tail.index);
    }
  }
  const clean = visibleOutput(output);
  return { runs: commandRuns(output, clean), command: visibleOutput(command), output: clean, repeated: repeated,
    range: range, truncated: truncated, exit: visibleOutput(exit), failed: !!exit && exit !== '0', cwd: visibleOutput(cwd) };
}

/** 只从后台启动工具的真实回执定位可观察任务。普通 shell 输出和通知文本均不能成为操作入口。 */
export function launchJob(item: TrajectoryItem, session: string, rows: SessionJob[]): SessionJob | undefined {
  if (!session || !rows.length || (item.toolName !== 'bash' && item.toolName !== 'pwsh') ||
    item.kind !== TrajectoryKind.TOOL || item.toolState !== ToolState.SUCCESS || !item.callId ||
    item.id !== 'ev-call-' + item.callId || !item.cardCall || !item.toolSingleText || item.streaming ||
    item.toolDiffStatus === 'nested' || !item.toolCallTurn || item.toolCallTurn !== item.toolSuccessTurn ||
    item.toolArgs.length > 32768 || item.toolOutput.length > 262144) { return undefined; }
  const args = parseJson(item.toolArgs);
  const command = getString(args, 'command');
  if (!command?.trim()) { return undefined; }
  const background = getBoolean(args, 'run_in_background');
  const match = background === true ? /^started background job ((bash|pwsh)-[a-f0-9]{16})$/.exec(item.toolOutput) :
    /(?:^|\n)\[still running after [^;\n]+ms; moved to background job ((bash|pwsh)-[a-f0-9]{16})\]$/.exec(item.toolOutput);
  if (!match || match[2] !== item.toolName) { return undefined; }
  return rows.find((job: SessionJob): boolean => job.id === match[1] && job.kind === match[2] &&
    job.owner === session && job.label === command && job.canObserve === true &&
    job.jobScope !== undefined && job.jobScope > 0);
}

/** .52 dsh-tool-jobs.inlineCompletionNotice 的完整正文；通知只还原静态文字，绝不发起 job/follow。 */
export function jobNoticeResult(item: TrajectoryItem): MobileCommandResult | undefined {
  if (item.relayKind !== 'tool-jobs' || item.kind !== TrajectoryKind.MESSAGE || item.humanPrompt ||
    item.streaming || item.internal || item.body.length > 262144) { return undefined; }
  const end = item.body.indexOf('\n');
  if (end < 0 || end > 2048) { return undefined; }
  const head = /^background job (bash|pwsh)-[a-f0-9]{16} \((bash|pwsh): (.+)\) finished \[status: (completed|failed), exit code: (-?\d{1,10})\]\. Output:$/.exec(item.body.slice(0, end));
  if (!head || head[1] !== head[2] || item.progress !== head[1] + ' ' + head[3] + ' [status: ' + head[4] +
    ', exit code: ' + head[5] + ']') { return undefined; }
  let output = item.body.slice(end + 1);
  const separator = '\n[stderr]\n';
  const pos = output.indexOf(separator);
  const repeated = pos > 0 && output.slice(0, pos) === output.slice(pos + separator.length);
  if (repeated) { output = output.slice(0, pos); }
  const clean = visibleOutput(output);
  return { runs: commandRuns(output, clean), command: visibleOutput(head[3]), output: clean, repeated: repeated, range: '',
    truncated: false, exit: head[5], failed: head[4] === 'failed' || head[5] !== '0', cwd: '' };
}
