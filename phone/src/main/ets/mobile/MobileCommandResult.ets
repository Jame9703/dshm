import { ToolState, TrajectoryKind } from 'appstate';
import type { TrajectoryItem } from 'appstate';
import { getBoolean, getField, getNumber, getString, parseJson } from 'connection';
import { maskedDisplay } from './MobileSecretDisplay';

export interface MobileCommandResult {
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
  return { command: visibleOutput(command), output: visibleOutput(output), repeated: repeated,
    range: range, truncated: truncated, exit: visibleOutput(exit), failed: !!exit && exit !== '0', cwd: visibleOutput(cwd) };
}
