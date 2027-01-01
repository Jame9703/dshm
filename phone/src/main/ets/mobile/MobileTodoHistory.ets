/**
 * 手机待办历史：对照已加载的上一条持久 todoSnapshot，语义对齐 .52 todo-diff-model。
 * 只读历史快照与独立 todo_write 参数，绝不读取当前实时清单；折叠展示由调用方控制，不主动扫描。
 */
import { getArray, getString, parseJson } from 'connection';
import { ToolState, TrajectoryKind } from 'appstate';
import type { TrajectoryItem, TurnTodo } from 'appstate';
import { maskedDisplay } from './MobileSecretDisplay';

export interface TodoHistoryRow {
  content: string;
  status: string;
  previous: string;
  change: string;
  fromIndex?: number;
  toIndex?: number;
}

export interface TodoHistory {
  rows: TodoHistoryRow[];
  unchanged: TodoHistoryRow[];
  ordered: TodoHistoryRow[];
  total: number;
  done: number;
  baseline: string;
  copy: string;
  currentCopy: string;
}

interface TodoEntry {
  content: string;
  status: string;
}

class BaselineResult {
  found: boolean = false;
  valid: boolean = false;
  list: TodoEntry[] = [];
}

const MAX_TODO_ARGS: number = 65536;
const MAX_TODO_ITEMS: number = 256;
const MAX_TODO_CONTENT: number = 1024;

function validTodoStatus(status: string): boolean {
  return status === 'completed' || status === 'in_progress' || status === 'pending';
}

function normalizeEntries(raw: TodoEntry[]): TodoEntry[] | undefined {
  if (raw.length > MAX_TODO_ITEMS) {
    return undefined;
  }
  const out: TodoEntry[] = [];
  const seen: Set<string> = new Set<string>();
  for (let i = 0; i < raw.length; i++) {
    const entry: TodoEntry = raw[i];
    const content: string = entry.content.trim();
    if (content.length === 0 || content.length > MAX_TODO_CONTENT || !validTodoStatus(entry.status)) {
      return undefined;
    }
    if (seen.has(content)) {
      return undefined;
    }
    seen.add(content);
    out.push({ content: content, status: entry.status });
  }
  return out;
}

function snapshotEntries(snapshot: TurnTodo[] | undefined): TodoEntry[] | undefined {
  if (snapshot === undefined || !Array.isArray(snapshot) || snapshot.length > MAX_TODO_ITEMS) {
    return undefined;
  }
  const raw: TodoEntry[] = [];
  for (let i = 0; i < snapshot.length; i++) {
    const item: TurnTodo | null | undefined = snapshot[i];
    if (item === undefined || item === null) {
      return undefined;
    }
    const content: string | undefined = getString(item, 'content');
    const status: string | undefined = getString(item, 'status');
    if (content === undefined || status === undefined) {
      return undefined;
    }
    raw.push({ content: content, status: status });
  }
  return normalizeEntries(raw);
}

function parseTodoArgs(toolArgs: string): TodoEntry[] | undefined {
  if (toolArgs.length === 0 || toolArgs.length > MAX_TODO_ARGS) {
    return undefined;
  }
  const args: Object | undefined = parseJson(toolArgs);
  if (args === undefined) {
    return undefined;
  }
  const list: Object[] | undefined = getArray(args, 'todos');
  if (list === undefined || list.length > MAX_TODO_ITEMS) {
    return undefined;
  }
  const raw: TodoEntry[] = [];
  for (let i = 0; i < list.length; i++) {
    const content: string | undefined = getString(list[i], 'content');
    const status: string | undefined = getString(list[i], 'status');
    if (content === undefined || status === undefined) {
      return undefined;
    }
    raw.push({ content: content, status: status });
  }
  return normalizeEntries(raw);
}

/** 顶层、完整、同轮成功的 todo_write 工具调用。 */
function completeTodoCall(item: TrajectoryItem): boolean {
  if (item.kind !== TrajectoryKind.TOOL || item.toolName !== 'todo_write') {
    return false;
  }
  if (item.toolDiffStatus === 'nested' || item.toolState !== ToolState.SUCCESS) {
    return false;
  }
  if (item.callId.length === 0 || item.callId.length > 256) {
    return false;
  }
  const callTurn: number | undefined = item.toolCallTurn;
  const successTurn: number | undefined = item.toolSuccessTurn;
  if (callTurn === undefined || successTurn === undefined) {
    return false;
  }
  if (!Number.isSafeInteger(callTurn) || !Number.isSafeInteger(successTurn)) {
    return false;
  }
  return callTurn >= 1 && callTurn === successTurn;
}

/** 仅当紧邻后项是持久 JOB 快照且与调用参数逐条一致时，视为同一次更新的重复投影。 */
export function pairedTodoCall(call: TrajectoryItem, next: TrajectoryItem | undefined): boolean {
  if (!completeTodoCall(call)) {
    return false;
  }
  if (next === undefined || next === call) {
    return false;
  }
  if (next.kind !== TrajectoryKind.JOB || next.todoSnapshot === undefined) {
    return false;
  }
  const current: TodoEntry[] | undefined = parseTodoArgs(call.toolArgs);
  const persisted: TodoEntry[] | undefined = snapshotEntries(next.todoSnapshot);
  if (current === undefined || persisted === undefined || current.length !== persisted.length) {
    return false;
  }
  for (let i = 0; i < current.length; i++) {
    if (current[i].content !== persisted[i].content || current[i].status !== persisted[i].status) {
      return false;
    }
  }
  return true;
}

function locateItem(item: TrajectoryItem, trajectory: TrajectoryItem[]): number {
  for (let i = 0; i < trajectory.length; i++) {
    if (trajectory[i] === item) {
      return i;
    }
  }
  return -1;
}

function previousBaseline(trajectory: TrajectoryItem[], index: number): BaselineResult {
  const result: BaselineResult = new BaselineResult();
  for (let i = index - 1; i >= 0; i--) {
    const item: TrajectoryItem = trajectory[i];
    if (item.kind !== TrajectoryKind.JOB || item.todoSnapshot === undefined) {
      continue;
    }
    const list: TodoEntry[] | undefined = snapshotEntries(item.todoSnapshot);
    result.found = true;
    if (list !== undefined) {
      result.valid = true;
      result.list = list;
    }
    return result;
  }
  return result;
}

function makeRow(content: string, status: string, previous: string, change: string): TodoHistoryRow {
  return { content: maskedDisplay(content), status: status, previous: previous, change: change };
}

function statusSymbol(status: string): string {
  if (status === 'completed') {
    return '✓';
  }
  if (status === 'in_progress') {
    return '▸';
  }
  return '·';
}

function buildHistory(current: TodoEntry[], previous: TodoEntry[] | undefined, hasMore: boolean): TodoHistory {
  const result: TodoHistory = {
    rows: [], unchanged: [], ordered: [], total: current.length, done: 0, baseline: '', copy: '', currentCopy: ''
  };
  for (let i = 0; i < current.length; i++) {
    if (current[i].status === 'completed') {
      result.done++;
    }
    result.ordered.push(makeRow(current[i].content, current[i].status, '', ''));
  }
  if (previous === undefined) {
    result.baseline = hasMore ? 'unavailable' : 'initial';
    for (let i = 0; i < current.length; i++) {
      result.rows.push(makeRow(current[i].content, current[i].status, '', hasMore ? '' : 'added'));
    }
  } else {
    result.baseline = 'previous';
    const previousByTitle: Map<string, string> = new Map<string, string>();
    const previousPosition: Map<string, number> = new Map<string, number>();
    for (let i = 0; i < previous.length; i++) {
      previousByTitle.set(previous[i].content, previous[i].status);
      previousPosition.set(previous[i].content, i);
    }
    const currentTitles: Set<string> = new Set<string>();
    for (let i = 0; i < current.length; i++) {
      currentTitles.add(current[i].content);
    }
    const retainedPositions: Map<string, number> = new Map<string, number>();
    let retained: number = 0;
    for (let i = 0; i < previous.length; i++) {
      if (currentTitles.has(previous[i].content)) {
        retainedPositions.set(previous[i].content, retained);
        retained++;
      }
    }
    let retainedIndex: number = 0;
    for (let i = 0; i < current.length; i++) {
      const item: TodoEntry = current[i];
      const before: string | undefined = previousByTitle.get(item.content);
      if (before === undefined) {
        result.rows.push(makeRow(item.content, item.status, '', 'added'));
        continue;
      }
      previousByTitle.delete(item.content);
      const position: number | undefined = retainedPositions.get(item.content);
      const moved: boolean = position !== undefined && position !== retainedIndex;
      retainedIndex++;
      if (before !== item.status) {
        result.rows.push(makeRow(item.content, item.status, before, 'updated'));
      } else if (moved) {
        const movedRow: TodoHistoryRow = makeRow(item.content, item.status, before, 'moved');
        const from: number | undefined = previousPosition.get(item.content);
        if (from !== undefined) {
          movedRow.fromIndex = from + 1;
          movedRow.toIndex = i + 1;
        }
        result.rows.push(movedRow);
      } else {
        result.unchanged.push(makeRow(item.content, item.status, before, 'unchanged'));
      }
    }
    previousByTitle.forEach((status: string, content: string): void => {
      result.rows.push(makeRow(content, status, status, 'removed'));
    });
  }
  const lines: string[] = [];
  lines.push(result.done + '/' + result.total);
  for (let i = 0; i < current.length; i++) {
    lines.push(statusSymbol(current[i].status) + ' ' + maskedDisplay(current[i].content));
  }
  result.currentCopy = lines.join('\n');
  for (let i = 0; i < result.rows.length; i++) {
    const row: TodoHistoryRow = result.rows[i];
    if (row.change === 'removed') {
      lines.push('− ' + statusSymbol(row.status) + ' ' + maskedDisplay(row.content));
    }
  }
  result.copy = lines.join('\n');
  return result;
}

/**
 * 生成待办历史。持久 JOB 以已加载的上一条 todoSnapshot 为基线；独立未配对 todo_write
 * 从安全有效的 toolArgs 解析当前清单。缺页时基线 unavailable，绝不推断新增。
 */
export function todoHistory(item: TrajectoryItem, trajectory: TrajectoryItem[], hasMore: boolean): TodoHistory | undefined {
  if (item.kind === TrajectoryKind.JOB) {
    if (item.todoSnapshot === undefined) {
      return undefined;
    }
    const current: TodoEntry[] | undefined = snapshotEntries(item.todoSnapshot);
    if (current === undefined) {
      return undefined;
    }
    const index: number = locateItem(item, trajectory);
    if (index < 0) {
      return buildHistory(current, undefined, true);
    }
    const baseline: BaselineResult = previousBaseline(trajectory, index);
    if (baseline.found && !baseline.valid) {
      return buildHistory(current, undefined, true);
    }
    return buildHistory(current, baseline.valid ? baseline.list : undefined, hasMore);
  }
  if (item.kind !== TrajectoryKind.TOOL || !completeTodoCall(item)) {
    return undefined;
  }
  const current: TodoEntry[] | undefined = parseTodoArgs(item.toolArgs);
  if (current === undefined) {
    return undefined;
  }
  const index: number = locateItem(item, trajectory);
  if (index < 0) {
    return undefined;
  }
  const next: TrajectoryItem | undefined = index + 1 < trajectory.length ? trajectory[index + 1] : undefined;
  if (pairedTodoCall(item, next)) {
    return undefined;
  }
  const baseline: BaselineResult = previousBaseline(trajectory, index);
  if (baseline.found && !baseline.valid) {
    return buildHistory(current, undefined, true);
  }
  return buildHistory(current, baseline.valid ? baseline.list : undefined, hasMore);
}
