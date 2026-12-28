/**
 * .52 `workspace/changes` 改动摘要与逐文件对照的只读呈现契约（纯模型，不访问文件/网络）。
 * 校验严格对齐上游 dsh-client-ui-deliverables/src/changes.ts，并补充数量/长度上限与
 * 原始 index、路径、行数一致性校验；任何不可信响应整体拒绝，不做猜测或补造。
 */
import { getArray, getBoolean, getField, getNumber, getRecord, getString, isRecord } from 'connection';

/** 摘要里的单个改动文件；binary/oversized 归一为布尔值。 */
export interface TurnChangeFile {
  path: string;
  display: string;
  added: number;
  deleted: number;
  binary: boolean;
  oversized: boolean;
}

/** `workspace/changes` 宣告轮次的完整摘要（files 保原始 index 顺序）。 */
export interface TurnChangeSummary {
  turn: number;
  cwd: string;
  files: TurnChangeFile[];
  total: number;
  added: number;
  deleted: number;
  /** 仅本地成功工具回执聚合时为 true：表示累计工具修改，不是 git 净差异。 */
  toolOnly?: boolean;
}

/** 一个统一差异块；lines 每项以 '+'、' ' 或 '-' 开头。 */
export interface TurnChangeHunk {
  oldStart: number;
  newStart: number;
  oldLines: number;
  newLines: number;
  lines: string[];
}

/** 单文件对照：text 携带差异块，binary/oversized 为空字段拒绝读取。 */
export interface TurnChangeDiff {
  kind: string;
  path: string;
  display: string;
  before: boolean;
  after: boolean;
  coarse: boolean;
  hunks: TurnChangeHunk[];
}

export const TURN_CHANGE_PATH_LIMIT: number = 1024;
export const TURN_CHANGE_DISPLAY_LIMIT: number = 2048;
export const TURN_CHANGE_CWD_LIMIT: number = 4096;
export const TURN_CHANGE_FILE_LIMIT: number = 512;
export const TURN_CHANGE_HUNK_LIMIT: number = 1024;
export const TURN_CHANGE_LINE_LIMIT: number = 12000;
export const TURN_CHANGE_LINE_LENGTH: number = 16384;

const TURN_CHANGE_UNSAFE_CHARS: RegExp =
  /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/;

/** 严格校验改动路径：拒绝空白、控制/双向字符、穿越段、编码穿越、协议/UNC 与家目录。 */
export function safeTurnChangePath(path: string): boolean {
  if (typeof path !== 'string') {
    return false;
  }
  if (path.length === 0 || path.length > TURN_CHANGE_PATH_LIMIT || path.trim() !== path) {
    return false;
  }
  if (TURN_CHANGE_UNSAFE_CHARS.test(path)) {
    return false;
  }
  const lower: string = path.toLowerCase();
  if (lower.startsWith('//') || path.startsWith('\\\\')) {
    return false;
  }
  if (/^[a-z][a-z0-9+.-]*:/.test(lower) && !/^[a-z]:[\\/]/.test(lower)) {
    return false;
  }
  if (lower.includes('%2e') || lower.includes('%2f') || lower.includes('%5c') || lower.includes('%00')) {
    return false;
  }
  if (lower.startsWith('~')) {
    return false;
  }
  if (path.endsWith('/') || path.endsWith('\\')) {
    return false;
  }
  const normalized: string = path.replace(/\\/g, '/');
  const parts: string[] = normalized.split('/');
  for (let i = 0; i < parts.length; i++) {
    const part: string = parts[i];
    if (part === '..' || part === '.') {
      return false;
    }
    if (part.length === 0 && !(i === 0 && normalized.startsWith('/'))) {
      return false;
    }
  }
  return true;
}

function safeDisplay(display: string): boolean {
  if (display.length === 0 || display.length > TURN_CHANGE_DISPLAY_LIMIT || display.trim().length === 0) {
    return false;
  }
  return !TURN_CHANGE_UNSAFE_CHARS.test(display);
}

function safeCwd(cwd: string): boolean {
  if (cwd.length === 0 || cwd.length > TURN_CHANGE_CWD_LIMIT) {
    return false;
  }
  return !TURN_CHANGE_UNSAFE_CHARS.test(cwd);
}

function rawText(value: Object | undefined): string {
  return typeof value === 'string' ? value : '';
}

/**
 * 校验摘要响应：turn/cwd/files/total/added/deleted 全部可信且字段完整。
 * files 每项保留原始 index（不丢弃、不过滤）；重复路径、超限或伪造总计整体拒绝。
 */
export function parseTurnChangeSummary(value: Object | null | undefined): TurnChangeSummary | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const turn: number | undefined = getNumber(value, 'turn');
  const cwd: string | undefined = getString(value, 'cwd');
  const rawFiles: Object[] | undefined = getArray(value, 'files');
  const total: number | undefined = getNumber(value, 'total');
  const added: number | undefined = getNumber(value, 'added');
  const deleted: number | undefined = getNumber(value, 'deleted');
  if (turn === undefined || !Number.isSafeInteger(turn) || turn < 1) {
    return undefined;
  }
  if (cwd === undefined || !safeCwd(cwd)) {
    return undefined;
  }
  if (rawFiles === undefined || rawFiles.length === 0 || rawFiles.length > TURN_CHANGE_FILE_LIMIT) {
    return undefined;
  }
  if (total === undefined || !Number.isSafeInteger(total) || total < 0) {
    return undefined;
  }
  if (added === undefined || !Number.isSafeInteger(added) || added < 0) {
    return undefined;
  }
  if (deleted === undefined || !Number.isSafeInteger(deleted) || deleted < 0) {
    return undefined;
  }
  const totalCount: number = total;
  if (totalCount < rawFiles.length) {
    return undefined;
  }
  const files: TurnChangeFile[] = [];
  const seen: string[] = [];
  let sumAdded: number = 0;
  let sumDeleted: number = 0;
  for (let i = 0; i < rawFiles.length; i++) {
    const entry: Object | undefined = isRecord(rawFiles[i]) ? rawFiles[i] : undefined;
    if (entry === undefined) {
      return undefined;
    }
    const path: string | undefined = getString(entry, 'path');
    const display: string | undefined = getString(entry, 'display');
    const fileAdded: number | undefined = getNumber(entry, 'added');
    const fileDeleted: number | undefined = getNumber(entry, 'deleted');
    if (path === undefined || !safeTurnChangePath(path)) {
      return undefined;
    }
    if (display === undefined || !safeDisplay(display)) {
      return undefined;
    }
    if (fileAdded === undefined || !Number.isSafeInteger(fileAdded) || fileAdded < 0) {
      return undefined;
    }
    if (fileDeleted === undefined || !Number.isSafeInteger(fileDeleted) || fileDeleted < 0) {
      return undefined;
    }
    // 上游仅接受 true 或缺失；显式 false 或其它类型视为伪造。
    const binaryField: Object | undefined = getField(entry, 'binary');
    if (binaryField !== undefined && getBoolean(entry, 'binary') !== true) {
      return undefined;
    }
    const oversizedField: Object | undefined = getField(entry, 'oversized');
    if (oversizedField !== undefined && getBoolean(entry, 'oversized') !== true) {
      return undefined;
    }
    const binary: boolean = binaryField !== undefined;
    const oversized: boolean = oversizedField !== undefined;
    if (binary && oversized) {
      return undefined;
    }
    if (seen.indexOf(path) >= 0) {
      return undefined;
    }
    seen.push(path);
    const fileAddedValue: number = fileAdded;
    const fileDeletedValue: number = fileDeleted;
    if (!Number.isSafeInteger(sumAdded + fileAddedValue) || !Number.isSafeInteger(sumDeleted + fileDeletedValue)) {
      return undefined;
    }
    sumAdded += fileAddedValue;
    sumDeleted += fileDeletedValue;
    files.push({
      path: path,
      display: display,
      added: fileAddedValue,
      deleted: fileDeletedValue,
      binary: binary,
      oversized: oversized
    });
  }
  const addedValue: number = added;
  const deletedValue: number = deleted;
  if (totalCount === files.length) {
    if (addedValue !== sumAdded || deletedValue !== sumDeleted) {
      return undefined;
    }
  } else if (addedValue < sumAdded || deletedValue < sumDeleted) {
    return undefined;
  }
  return { turn: turn, cwd: cwd, files: files, total: totalCount, added: addedValue, deleted: deletedValue };
}

function parseHunk(value: Object | undefined, budget: number): TurnChangeHunk | undefined {
  if (value === undefined || !isRecord(value)) {
    return undefined;
  }
  const oldStart: number | undefined = getNumber(value, 'oldStart');
  const newStart: number | undefined = getNumber(value, 'newStart');
  const oldLines: number | undefined = getNumber(value, 'oldLines');
  const newLines: number | undefined = getNumber(value, 'newLines');
  if (oldStart === undefined || !Number.isSafeInteger(oldStart) || oldStart < 0) {
    return undefined;
  }
  if (newStart === undefined || !Number.isSafeInteger(newStart) || newStart < 0) {
    return undefined;
  }
  if (oldLines === undefined || !Number.isSafeInteger(oldLines) || oldLines < 0) {
    return undefined;
  }
  if (newLines === undefined || !Number.isSafeInteger(newLines) || newLines < 0) {
    return undefined;
  }
  const rawLines: Object[] | undefined = getArray(value, 'lines');
  if (rawLines === undefined || rawLines.length > budget || rawLines.length > TURN_CHANGE_LINE_LIMIT) {
    return undefined;
  }
  const lines: string[] = [];
  let oldCount: number = 0;
  let newCount: number = 0;
  for (let i = 0; i < rawLines.length; i++) {
    const line: string = rawText(rawLines[i]);
    if (line.length === 0 || line.length > TURN_CHANGE_LINE_LENGTH) {
      return undefined;
    }
    const head: string = line.charAt(0);
    if (head !== '+' && head !== '-' && head !== ' ') {
      return undefined;
    }
    if (head !== '+') {
      oldCount++;
    }
    if (head !== '-') {
      newCount++;
    }
    lines.push(line);
  }
  // 行数必须与块内标记真实一致，拒绝伪造计数。
  if (oldCount !== oldLines || newCount !== newLines) {
    return undefined;
  }
  return {
    oldStart: oldStart,
    newStart: newStart,
    oldLines: oldLines,
    newLines: newLines,
    lines: lines
  };
}

/**
 * 校验单文件对照响应：路径与显示名必须与已校验摘要中的目标文件完全一致；
 * binary/oversized 返回拒绝态，text 必须字段完整且差异块在预算内。
 */
export function parseTurnChangeDiff(value: Object | null | undefined, expectedPath: string,
  expectedDisplay: string): TurnChangeDiff | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const kind: string | undefined = getString(value, 'kind');
  const path: string | undefined = getString(value, 'path');
  const display: string | undefined = getString(value, 'display');
  if (kind === undefined || path === undefined || display === undefined) {
    return undefined;
  }
  if (path !== expectedPath || display !== expectedDisplay || !safeTurnChangePath(path) || !safeDisplay(display)) {
    return undefined;
  }
  if (kind === 'binary' || kind === 'oversized') {
    return { kind: kind, path: path, display: display, before: false, after: false, coarse: false, hunks: [] };
  }
  if (kind !== 'text') {
    return undefined;
  }
  const before: boolean | undefined = getBoolean(value, 'before');
  const after: boolean | undefined = getBoolean(value, 'after');
  const coarse: boolean | undefined = getBoolean(value, 'coarse');
  if (before === undefined || after === undefined || coarse === undefined) {
    return undefined;
  }
  const rawHunks: Object[] | undefined = getArray(value, 'hunks');
  if (rawHunks === undefined || rawHunks.length > TURN_CHANGE_HUNK_LIMIT) {
    return undefined;
  }
  const hunks: TurnChangeHunk[] = [];
  let budget: number = TURN_CHANGE_LINE_LIMIT;
  for (let i = 0; i < rawHunks.length; i++) {
    const hunk: TurnChangeHunk | undefined = parseHunk(rawHunks[i], budget);
    if (hunk === undefined) {
      return undefined;
    }
    budget -= hunk.lines.length;
    hunks.push(hunk);
  }
  return { kind: kind, path: path, display: display, before: before === true, after: after === true,
    coarse: coarse === true, hunks: hunks };
}