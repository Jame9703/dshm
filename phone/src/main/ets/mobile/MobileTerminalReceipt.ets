import { ToolState, TrajectoryKind } from 'appstate';
import type { TrajectoryItem } from 'appstate';
import { getString, isRecord, parseJson } from 'connection';
import { maskedDisplay } from './MobileSecretDisplay';

export interface TerminalReceiptRow {
  id: string;
  name: string;
  kind: string;
  status: string;
  pid: string;
  exit: string;
  signal: string;
  output: string;
  control?: string;
}

const LIST_LIMIT = 64;
const LINE_LIMIT = 1024;
const USER_TITLE_LIMIT = 120;
const USER_LIST_EMPTY = '(no user terminals)';
const USER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const OUTPUT_LIMIT = 16384;
const TRUNCATED_MARKER = '[output truncated]';

/** 仅清理展示文本：去除颜色、OSC、控制字符后再遮罩，避免转义序列打断匹配。 */
function visibleText(value: string): string {
  return maskedDisplay(value.replace(/\r\n?/g, '\n')
    .replace(/\x1b\][^\x07\x1b\n]*(?:\x07|\x1b\\|$)/g, '')
    .replace(/(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]/g, '')
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, ''));
}

/** terminal_open: started terminal session <id> (<name>)? [type: <type>]\n<screen body> */
function openRows(text: string): TerminalReceiptRow[] | undefined {
  const end = text.indexOf('\n');
  if (end < 0 || end > LINE_LIMIT) { return undefined; }
  const head = /^started terminal session (\S+)(?: \((.*?)\))? \[type: ([^\]\r\n]+)\]$/.exec(text.slice(0, end));
  if (!head) { return undefined; }
  const body = text.slice(end + 1);
  if (body.length > OUTPUT_LIMIT || body.endsWith(TRUNCATED_MARKER)) { return undefined; }
  return [{
    id: visibleText(head[1]),
    name: visibleText(head[2] ?? ''),
    kind: visibleText(head[3]),
    status: 'started',
    pid: '',
    exit: '',
    signal: '',
    output: body === '(no startup output)' ? '' : visibleText(body)
  }];
}

/** terminal_list: (no terminal sessions) 或每行一个静态会话快照。 */
function listRows(text: string): TerminalReceiptRow[] | undefined {
  if (text === '(no terminal sessions)') { return []; }
  if (!text || text.endsWith(TRUNCATED_MARKER)) { return undefined; }
  const lines = text.split('\n');
  if (lines.length > LIST_LIMIT) { return undefined; }
  const rows: TerminalReceiptRow[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line || line.length > LINE_LIMIT) { return undefined; }
    const match = /^(\S+)(?: \((.*?)\))? \[([^\]]+)\] (running|exited code=(\S+) signal=(\S+))(?: pid=(\d+))?(?: control=(agent|user))?$/.exec(line);
    if (!match) { return undefined; }
    const rawSignal = match[6];
    const signal = rawSignal !== undefined && rawSignal !== 'null' ? rawSignal : '';
    rows.push({
      id: visibleText(match[1]),
      name: visibleText(match[2] ?? ''),
      kind: visibleText(match[3]),
      status: match[4] === 'running' ? 'running' : 'exited',
      control: match[8] ?? '',
      pid: visibleText(match[7] ?? ''),
      exit: visibleText(match[5] ?? ''),
      signal: visibleText(signal),
      output: ''
    });
  }
  return rows;
}

/** user_terminal_list: 每行 <uuid> · <标题> · <目录> · command running: yes|no|unknown；只取标题与当时状态。 */
function userListRows(text: string): TerminalReceiptRow[] | undefined {
  if (text === USER_LIST_EMPTY) { return []; }
  if (!text || text.endsWith(TRUNCATED_MARKER)) { return undefined; }
  const lines = text.split('\n');
  if (lines.length > LIST_LIMIT) { return undefined; }
  const rows: TerminalReceiptRow[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line || line.length > LINE_LIMIT) { return undefined; }
    const match = /^(\S+) · (.+?) · (.+) · command running: (yes|no|unknown)$/.exec(line);
    if (!match || !USER_ID.test(match[1])) { return undefined; }
    const rawTitle = match[2];
    if (!rawTitle || rawTitle.length > USER_TITLE_LIMIT || !rawTitle.trim()) { return undefined; }
    const running = match[4];
    rows.push({
      id: '',
      name: visibleText(rawTitle),
      kind: '',
      status: running === 'yes' ? 'busy' : running === 'no' ? 'idle' : 'unknown',
      pid: '',
      exit: '',
      signal: '',
      output: ''
    });
  }
  return rows;
}

/** terminal_close: 只接受两种固定关闭回执。 */
function closeRows(text: string, args: Object): TerminalReceiptRow[] | undefined {
  const id = getString(args, 'sessionId');
  if (!id || /\s/.test(id) || text.length > LINE_LIMIT) { return undefined; }
  const closed = text === 'closed terminal session ' + id;
  if (!closed && text !== 'terminal session ' + id + ' was already closing') { return undefined; }
  return [{
    id: visibleText(id), name: '', kind: '', status: closed ? 'closed' : 'closing',
    pid: '', exit: '', signal: '', output: ''
  }];
}

/** terminal_signal: 输出只含信号与前台进程组，会话 id 取自静态参数。 */
function signalRows(text: string, args: Object): TerminalReceiptRow[] | undefined {
  if (!text || text.length > LINE_LIMIT || text.endsWith(TRUNCATED_MARKER)) { return undefined; }
  const match = /^delivered (\S+) to foreground process group (\d+)$/.exec(text);
  if (!match || match[1] !== getString(args, 'signal')) { return undefined; }
  const id = getString(args, 'sessionId');
  if (!id || !id.trim() || id.length > LINE_LIMIT) { return undefined; }
  return [{
    id: visibleText(id),
    name: '',
    kind: '',
    status: 'signaled',
    pid: visibleText(match[2]),
    exit: '',
    signal: visibleText(match[1]),
    output: ''
  }];
}

/** 只按结构化失败码给出提示，不解析错误正文，不发起任何终端或设备操作。 */
export function terminalFailureHint(item: TrajectoryItem): Resource | undefined {
  const name = item.toolName;
  if ((name !== 'terminal_open' && name !== 'terminal_read' && name !== 'terminal_send' &&
    name !== 'terminal_list' && name !== 'terminal_close' && name !== 'terminal_signal') ||
    item.kind !== TrajectoryKind.TOOL || item.toolState !== ToolState.FAILED ||
    item.streaming || item.toolDiffStatus === 'nested' || !item.callId ||
    item.id !== 'ev-call-' + item.callId) { return undefined; }
  const code = item.terminalErrorCode;
  if (typeof code !== 'string') { return undefined; }
  switch (code) {
    case 'NO_SESSION': return $r('app.string.mobile_terminal_failure_no_session');
    case 'SESSION_CLOSING': return $r('app.string.mobile_terminal_failure_session_closing');
    case 'SESSION_EXITED': return $r('app.string.mobile_terminal_failure_session_exited');
    case 'NO_SANDBOX': return $r('app.string.mobile_terminal_failure_no_sandbox');
    case 'STARTUP_EXITED': return $r('app.string.mobile_terminal_failure_startup_exited');
    case 'STARTUP_TIMEOUT': return $r('app.string.mobile_terminal_failure_startup_timeout');
    case 'DUPLICATE_NAME': return $r('app.string.mobile_terminal_failure_duplicate_name');
    case 'NO_BACKEND': return $r('app.string.mobile_terminal_failure_no_backend');
    case 'SEND_ACTIVE': return $r('app.string.mobile_terminal_failure_send_active');
    case 'FOREIGN_SESSION': return $r('app.string.mobile_terminal_failure_foreign_session');
    case 'OWNER_NOT_LIVE': return $r('app.string.mobile_terminal_failure_owner_not_live');
    case 'CLEANUP_FAILED': return $r('app.string.mobile_terminal_failure_cleanup_failed');
    case 'SERVICE_DISPOSING': return $r('app.string.mobile_terminal_failure_service_disposing');
    case 'INIT_REJECTED': return $r('app.string.mobile_terminal_failure_init_rejected');
    default: return undefined;
  }
}

/** 只解析同轮成功的终端工具静态回执，不发起任何终端或设备操作。 */
export function terminalReceipt(item: TrajectoryItem): TerminalReceiptRow[] | undefined {
  const name = item.toolName;
  if ((name !== 'terminal_open' && name !== 'terminal_list' && name !== 'terminal_close' &&
    name !== 'terminal_signal' && name !== 'user_terminal_list') || item.kind !== TrajectoryKind.TOOL ||
    item.toolState !== ToolState.SUCCESS ||
    !item.callId || item.id !== 'ev-call-' + item.callId || item.cardCall !== true || item.toolSingleText !== true ||
    item.toolDiffStatus === 'nested' || item.streaming || !item.toolCallTurn ||
    !Number.isSafeInteger(item.toolCallTurn) || item.toolCallTurn < 1 ||
    item.toolSuccessTurn !== item.toolCallTurn || item.toolArgs.length > 32768 ||
    item.toolOutput.length > 262144) { return undefined; }
  const args = parseJson(item.toolArgs);
  if (args === undefined || !isRecord(args)) { return undefined; }
  if (name === 'user_terminal_list') { return userListRows(item.toolOutput); }
  if (name === 'terminal_open') { return openRows(item.toolOutput); }
  if (name === 'terminal_list') { return listRows(item.toolOutput); }
  if (name === 'terminal_close') { return closeRows(item.toolOutput, args); }
  return signalRows(item.toolOutput, args);
}
