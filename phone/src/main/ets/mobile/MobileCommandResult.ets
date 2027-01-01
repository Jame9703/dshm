import { ToolState, TrajectoryKind } from 'appstate';
import type { SessionJob, TrajectoryItem } from 'appstate';
import { getBoolean, getField, getNumber, getString, parseJson } from 'connection';
import { maskedDisplay } from './MobileSecretDisplay';

import type { CommandRun } from './MobileAnsi';
import { AnsiStyle } from './MobileAnsi';

export interface JobReceiptRow {
  id: string;
  kind: string;
  label: string;
  status: string;
}

/** user_terminal_read 只接受终端控制器生成的规范小写 v4 UUID。 */
const USER_TERMINAL_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export interface MobileCommandResult {
  jobs?: JobReceiptRow[];
  jobState?: string;
  terminalWait?: string;
  jobDetail?: string;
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

/** 丢弃 CSI 序列；未闭合或在结束字节前遇到换行、新转义时只丢弃已确认片段。 */
function skipCsi(text: string, start: number): number {
  let index: number = start;
  while (index < text.length) {
    const code: number = text.charCodeAt(index);
    if ((code >= 0x30 && code <= 0x3f) || (code >= 0x20 && code <= 0x2f)) {
      index++;
      continue;
    }
    if (code >= 0x40 && code <= 0x7e) { return index + 1; }
    return index;
  }
  return index;
}

/** 丢弃 OSC 等控制串：BEL、C1 ST 或 ESC \ 结束；未闭合时在换行或新 ESC 前截断。 */
function skipString(text: string, start: number): number {
  let index: number = start;
  while (index < text.length) {
    const code: number = text.charCodeAt(index);
    if (code === 0x07 || code === 0x9c) { return index + 1; }
    if (code === 0x1b) {
      if (index + 1 < text.length && text.charCodeAt(index + 1) === 0x5c) { return index + 2; }
      return index;
    }
    if (code === 0x0a) { return index; }
    index++;
  }
  return index;
}

/** 丢弃 ESC 引导的 CSI、控制串和普通转义；遇到换行或其他普通字符时保留它们。 */
function skipEscape(text: string, index: number): number {
  const next: number = index + 1;
  if (next >= text.length) { return text.length; }
  const code: number = text.charCodeAt(next);
  if (code === 0x5b) { return skipCsi(text, next + 1); }
  if (code === 0x5d || code === 0x50 || code === 0x58 || code === 0x5e || code === 0x5f) {
    return skipString(text, next + 1);
  }
  let cursor: number = next;
  while (cursor < text.length) {
    const current: number = text.charCodeAt(cursor);
    if (current >= 0x20 && current <= 0x2f) {
      cursor++;
      continue;
    }
    if (current >= 0x30 && current <= 0x7e) { return cursor + 1; }
    return cursor;
  }
  return cursor;
}

/** 清理展示和复制用的 ANSI 与控制符；普通文本保持原样，仅归一 CRLF。 */
function stripAnsi(value: string): string {
  const text: string = value.replace(/\r\n?/g, '\n');
  if (!/[\x1b\x80-\x9f]/.test(text)) { return text; }
  const parts: string[] = [];
  let start: number = 0;
  let index: number = 0;
  while (index < text.length) {
    const code: number = text.charCodeAt(index);
    let next: number = index;
    if (code === 0x1b) {
      next = skipEscape(text, index);
    } else if (code === 0x9b) {
      next = skipCsi(text, index + 1);
    } else if (code === 0x9d || code === 0x90 || code === 0x98 || code === 0x9e || code === 0x9f) {
      next = skipString(text, index + 1);
    }
    if (next > index) {
      if (index > start) { parts.push(text.slice(start, index)); }
      index = next;
      start = next;
    } else {
      index++;
    }
  }
  if (start < text.length) { parts.push(text.slice(start)); }
  return parts.join('');
}

/** 仅清理展示和复制用的文本。去除颜色、OSC、控制字符后再遮罩，避免转义序列打断匹配。 */
export function visibleOutput(value: string): string {
  return maskedDisplay(stripAnsi(value)
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, ''));
}

// Only attach styling when removing SGR yields exactly the sanitized clipboard text.
// Other controls, redaction, unsupported color modes and excessive spans fall back to plain text.
export function commandRuns(raw: string, clean: string): CommandRun[] | undefined {
  if (!raw.includes('\x1b[') && !raw.includes('\x9b')) { return undefined; }
  const value = raw.replace(/\r\n?/g, '\n');
  const sgr = /(?:\x1b\[|\x9b)([0-9;]{0,48})m/g;
  const runs: CommandRun[] = [];
  let start = 0;
  let offset = 0;
  const style = new AnsiStyle();
  let styled = false;
  let changes = 0;
  while (start < value.length) {
    const match = sgr.exec(value);
    const end = match ? match.index : value.length;
    if (end > start) {
      const text = value.slice(start, end);
      if (!clean.startsWith(text, offset) || runs.length >= 192) { return undefined; }
      runs.push({ text: text, color: style.color, bold: style.bold });
      offset += text.length;
      if (style.color || style.bold) { styled = true; }
    }
    if (!match) { break; }
    if (++changes > 512) { return undefined; }
    start = sgr.lastIndex;
    if (!style.apply(match[1])) { return undefined; }
  }
  return styled && offset === clean.length ? runs : undefined;
}

function foreground(args: Object): boolean {
  return getField(args, 'run_in_background') === undefined || getBoolean(args, 'run_in_background') === false;
}

/** Historical snapshots have no authority over live jobs, including recycled ids. */
function jobResult(name: string, args: Object, text: string): MobileCommandResult | undefined {
  const result: MobileCommandResult = { command: '', output: '', repeated: false, failed: false,
    range: '', truncated: false, exit: '', cwd: '' };
  if (name === 'job_list') {
    const rows: JobReceiptRow[] = [];
    result.jobs = rows;
    if (text === '(no background jobs)') { return result; }
    if (!text || text.length > 65536) { return undefined; }
    const lines = text.split('\n');
    if (lines.length > 64) { return undefined; }
    for (const line of lines) {
      const row = /^(\S{1,256}) \[([^\]]{1,128})\] (running|stopping|completed|failed|killed) — (.*)$/.exec(line);
      if (!row) { return undefined; }
      rows.push({ id: visibleOutput(row[1]), kind: visibleOutput(row[2]), status: row[3], label: visibleOutput(row[4]) });
    }
    return result;
  }
  const id = getString(args, 'job_id');
  if (!id || id.length > 256 || /[\s\x00-\x1f\x7f]/.test(id)) { return undefined; }
  const requested = name === 'job_kill' && text === 'requested cancellation of job ' + id;
  const status = /\[status: (running|stopping|completed|failed|killed)(?:, ([^\]\r\n]{1,2048}))?\]$/.exec(text);
  if (name === 'job_kill') {
    if (!requested && (!status || text.slice(0, status.index) !== 'job ' + id + ' had already finished ' ||
      status[1] === 'running' || status[1] === 'stopping')) { return undefined; }
    const reason = getString(args, 'reason');
    if (getField(args, 'reason') !== undefined && reason === undefined) { return undefined; }
    result.jobs = [{ id: visibleOutput(id), kind: '', status: requested ? 'requested' : 'finished',
      label: visibleOutput(reason ?? '') }];
    return result;
  }
  if (!status || status.index < 1 || text[status.index - 1] !== '\n') { return undefined; }
  let output = text.slice(0, status.index - 1);
  const marker = '\n[output truncated]';
  if (output.endsWith(marker)) {
    result.truncated = true;
    output = output.slice(0, -marker.length);
  }
  const dropped = output.indexOf('[some output was dropped from memory; full output: ');
  if (dropped >= 0) {
    result.truncated = true;
    output = output.slice(0, dropped).trimEnd();
  }
  if (output === '(no new output)') { output = ''; }
  const separator = '\n[stderr]\n';
  const pos = output.indexOf(separator);
  if (pos > 0 && output.slice(0, pos) === output.slice(pos + separator.length)) {
    output = output.slice(0, pos);
    result.repeated = true;
  }
  result.jobState = status[1];
  result.failed = status[1] === 'failed';
  result.jobDetail = visibleOutput(status[2] ?? '');
  result.output = visibleOutput(output);
  result.runs = commandRuns(output, result.output);
  return result;
}

/** 仅对单次执行的 shell 使用宿主的结尾标记。持久终端可输出任意同形文本。 */
export function mobileCommandResult(item: TrajectoryItem): MobileCommandResult | undefined {
  const name = item.toolName;
  const shell = name === 'bash' || name === 'pwsh';
  const job = name === 'job_list' || name === 'job_output' || name === 'job_kill';
  if ((!shell && !job && name !== 'terminal_send' && name !== 'terminal_read' && name !== 'user_terminal_read') ||
    item.kind !== TrajectoryKind.TOOL || item.toolState !== ToolState.SUCCESS || !item.callId ||
    item.id !== 'ev-call-' + item.callId || item.cardCall !== true || item.toolSingleText !== true ||
    item.toolDiffStatus === 'nested' || item.streaming || !item.toolCallTurn || !Number.isSafeInteger(item.toolCallTurn) ||
    item.toolCallTurn < 1 || item.toolSuccessTurn !== item.toolCallTurn ||
    item.toolArgs.length > 32768 || item.toolOutput.length > 262144) { return undefined; }
  const args = parseJson(item.toolArgs);
  if (!args || !foreground(args)) { return undefined; }
  if (job) { return jobResult(name, args, item.toolOutput); }
  const cwd = item.terminalCwd ?? '';
  let command = '';
  let exit = '';
  let output = item.toolOutput;
  let repeated = false;
  let range = '';
  let terminalWait: string | undefined = undefined;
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
  } else if (name === 'user_terminal_read') {
    if (!USER_TERMINAL_ID.test(getString(args, 'id') ?? '')) { return undefined; }
    if (getField(args, 'lines') !== undefined) {
      const lines = getNumber(args, 'lines');
      if (lines === undefined || !Number.isSafeInteger(lines) || lines < 1) { return undefined; }
    }
    const tail = /\n\[lines: (\d+)-(\d+) of (\d+)\](\n\[output truncated\])?$/.exec(output);
    if (!tail || !Number.isSafeInteger(Number(tail[1])) || !Number.isSafeInteger(Number(tail[2])) ||
      !Number.isSafeInteger(Number(tail[3])) || Number(tail[1]) !== 0 ||
      Number(tail[2]) > Number(tail[3])) { return undefined; }
    range = tail[1] + '–' + tail[2] + ' / ' + tail[3];
    truncated = !!tail[4];
    output = output.slice(0, tail.index);
  } else {
    if (!getString(args, 'sessionId')?.trim()) { return undefined; }
    if (name === 'terminal_send') {
      const text = getString(args, 'text');
      if (text === undefined || (getField(args, 'submit') !== undefined && getBoolean(args, 'submit') === undefined)) {
        return undefined;
      }
      command = text;
      const send = item.terminalSend;
      if (send && send.raw === output && Number.isSafeInteger(send.outputLength) &&
        send.outputLength >= 0 && send.outputLength <= output.length) {
        output = output.slice(0, send.outputLength);
        terminalWait = send.waitReason;
        exit = send.exit;
        truncated = send.truncated;
      }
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
    terminalWait: terminalWait, range: range, truncated: truncated, exit: visibleOutput(exit), failed: !!exit && exit !== '0', cwd: visibleOutput(cwd) };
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
