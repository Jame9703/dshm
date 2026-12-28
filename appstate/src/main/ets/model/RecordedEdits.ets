/**
 * 工具回执后备改动：仅聚合本会话真实成功匹配的 write/edit tool/result 元数据。
 * 纯函数、不访问文件/网络；不代表 git 净差异，增删为按序累计的工具修改，路径限制在工作区内。
 */
import type { RecordedToolChange } from './Trajectory';
import type { ToolDiff } from './ToolDiff';
import type { TurnChangeDiff, TurnChangeFile, TurnChangeHunk, TurnChangeSummary } from './TurnChanges';
import {
  TURN_CHANGE_CWD_LIMIT,
  TURN_CHANGE_FILE_LIMIT,
  TURN_CHANGE_HUNK_LIMIT,
  TURN_CHANGE_LINE_LENGTH,
  TURN_CHANGE_LINE_LIMIT,
  TURN_CHANGE_PATH_LIMIT,
  safeTurnChangePath
} from './TurnChanges';

export const RECORDED_CHANGE_TEXT_BUDGET: number = 524288;
export const RECORDED_CHANGE_ITEM_TEXT_LIMIT: number = 65536;
const RECORDED_CHANGE_RECEIPT_LIMIT: number = 1024;
const RECORDED_CHANGE_LCS_CELL_LIMIT: number = 1000000;
const RECORDED_CHANGE_UNSAFE_CHARS: RegExp =
  /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/;

interface RecordedLineDiff {
  lines: string[];
  oldCount: number;
  newCount: number;
  added: number;
  deleted: number;
}

interface RecordedFileView {
  path: string;
  display: string;
  added: number;
  deleted: number;
  before: boolean;
  hunks: TurnChangeHunk[];
  lineCount: number;
}

interface RecordedTurnView {
  turn: number;
  cwd: string;
  files: RecordedFileView[];
  added: number;
  deleted: number;
}

function normalizeRecordedRoot(cwd: string): string {
  if (typeof cwd !== 'string' || cwd.length === 0 || cwd.length > TURN_CHANGE_CWD_LIMIT || cwd.trim() !== cwd) {
    return '';
  }
  if (RECORDED_CHANGE_UNSAFE_CHARS.test(cwd)) {
    return '';
  }
  let root: string = cwd.replace(/\\/g, '/');
  while (root.length > 1 && root.endsWith('/')) {
    root = root.substring(0, root.length - 1);
  }
  if (root === '/' || /^[A-Za-z]:$/.test(root)) {
    return '';
  }
  if (!(root.startsWith('/') || /^[A-Za-z]:\//.test(root))) {
    return '';
  }
  const lower: string = root.toLowerCase();
  if (lower.includes('%2e') || lower.includes('%2f') || lower.includes('%5c') || lower.includes('%00')) {
    return '';
  }
  const parts: string[] = root.split('/');
  for (let i = 0; i < parts.length; i++) {
    const part: string = parts[i];
    if (part === '.' || part === '..') {
      return '';
    }
    if (part.length === 0 && !(i === 0 && root.startsWith('/'))) {
      return '';
    }
  }
  return root;
}

/** 仅接受工作区根内的绝对文件路径，返回相对 posix 路径；否则空串。 */
function relativeInsideRecordedRoot(root: string, absolute: string): string {
  if (typeof absolute !== 'string' || absolute.length === 0 || absolute.length > TURN_CHANGE_PATH_LIMIT) {
    return '';
  }
  if (!absolute.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(absolute)) {
    return '';
  }
  if (!safeTurnChangePath(absolute)) {
    return '';
  }
  const normalized: string = absolute.replace(/\\/g, '/');
  const drive: boolean = /^[A-Za-z]:\//.test(root);
  let cmpRoot: string = root;
  let cmpPath: string = normalized;
  if (drive) {
    if (!/^[A-Za-z]:\//.test(normalized)) {
      return '';
    }
    cmpRoot = root.charAt(0).toLowerCase() + root.substring(1);
    cmpPath = normalized.charAt(0).toLowerCase() + normalized.substring(1);
  }
  if (cmpPath === cmpRoot || !cmpPath.startsWith(cmpRoot + '/')) {
    return '';
  }
  const rel: string = normalized.substring(root.length + 1);
  if (rel.length === 0 || rel.length > TURN_CHANGE_PATH_LIMIT || !safeTurnChangePath(rel)) {
    return '';
  }
  return rel;
}

function recordedTextLines(text: string): string[] {
  if (text.length === 0) {
    return [];
  }
  const body: string = text.endsWith('\n') ? text.substring(0, text.length - 1) : text;
  return body.split('\n');
}

function recordedLineHunk(result: RecordedLineDiff): TurnChangeHunk {
  return {
    oldStart: 1,
    newStart: 1,
    oldLines: result.oldCount,
    newLines: result.newCount,
    lines: result.lines
  };
}

/** 对单个回执片段做有界行级对照；超限、二进制或超长行一律拒绝，不猜测内容。 */
function diffRecordedSnippet(oldText: string | null, newText: string): RecordedLineDiff | undefined {
  if (newText.indexOf('\u0000') >= 0 || (oldText !== null && oldText.indexOf('\u0000') >= 0)) {
    return undefined;
  }
  const oldLines: string[] = oldText === null ? [] : recordedTextLines(oldText);
  const newLines: string[] = recordedTextLines(newText);
  if (oldLines.length > TURN_CHANGE_LINE_LIMIT || newLines.length > TURN_CHANGE_LINE_LIMIT) {
    return undefined;
  }
  for (let i = 0; i < oldLines.length; i++) {
    if (oldLines[i].length + 1 > TURN_CHANGE_LINE_LENGTH) {
      return undefined;
    }
  }
  for (let i = 0; i < newLines.length; i++) {
    if (newLines[i].length + 1 > TURN_CHANGE_LINE_LENGTH) {
      return undefined;
    }
  }
  const totalOld: number = oldLines.length;
  const totalNew: number = newLines.length;
  let prefix: number = 0;
  while (prefix < totalOld && prefix < totalNew && oldLines[prefix] === newLines[prefix]) {
    prefix++;
  }
  let suffix: number = 0;
  while (suffix < totalOld - prefix && suffix < totalNew - prefix &&
    oldLines[totalOld - 1 - suffix] === newLines[totalNew - 1 - suffix]) {
    suffix++;
  }
  const oldStart: number = prefix;
  const oldEnd: number = totalOld - suffix;
  const newStart: number = prefix;
  const newEnd: number = totalNew - suffix;
  const oldMiddle: number = oldEnd - oldStart;
  const newMiddle: number = newEnd - newStart;
  const lines: string[] = [];
  for (let i = 0; i < prefix; i++) {
    lines.push(' ' + oldLines[i]);
  }
  if (oldMiddle > 0 && newMiddle > 0) {
    if (oldMiddle * newMiddle > RECORDED_CHANGE_LCS_CELL_LIMIT) {
      return undefined;
    }
    const cols: number = newMiddle + 1;
    const table: Int32Array = new Int32Array((oldMiddle + 1) * cols);
    for (let i = oldMiddle - 1; i >= 0; i--) {
      for (let j = newMiddle - 1; j >= 0; j--) {
        if (oldLines[oldStart + i] === newLines[newStart + j]) {
          table[i * cols + j] = table[(i + 1) * cols + j + 1] + 1;
        } else {
          const down: number = table[(i + 1) * cols + j];
          const right: number = table[i * cols + j + 1];
          table[i * cols + j] = down >= right ? down : right;
        }
      }
    }
    let i: number = 0;
    let j: number = 0;
    while (i < oldMiddle || j < newMiddle) {
      if (i < oldMiddle && j < newMiddle && oldLines[oldStart + i] === newLines[newStart + j]) {
        lines.push(' ' + oldLines[oldStart + i]);
        i++;
        j++;
      } else if (i < oldMiddle && (j >= newMiddle ||
        table[(i + 1) * cols + j] >= table[i * cols + j + 1])) {
        lines.push('-' + oldLines[oldStart + i]);
        i++;
      } else {
        lines.push('+' + newLines[newStart + j]);
        j++;
      }
    }
  } else {
    for (let i = oldStart; i < oldEnd; i++) {
      lines.push('-' + oldLines[i]);
    }
    for (let j = newStart; j < newEnd; j++) {
      lines.push('+' + newLines[j]);
    }
  }
  for (let i = 0; i < suffix; i++) {
    lines.push(' ' + oldLines[oldEnd + i]);
  }
  let oldCount: number = 0;
  let newCount: number = 0;
  let added: number = 0;
  let deleted: number = 0;
  for (let i = 0; i < lines.length; i++) {
    const head: string = lines[i].charAt(0);
    if (head === '+') {
      added++;
      newCount++;
    } else if (head === '-') {
      deleted++;
      oldCount++;
    } else {
      oldCount++;
      newCount++;
    }
  }
  return { lines: lines, oldCount: oldCount, newCount: newCount, added: added, deleted: deleted };
}

function findRecordedFile(files: RecordedFileView[], path: string): number {
  for (let i = 0; i < files.length; i++) {
    if (files[i].path === path) {
      return i;
    }
  }
  return -1;
}

function collectRecordedTurn(turn: number, cwd: string, receipts: RecordedToolChange[]): RecordedTurnView | undefined {
  if (!Number.isSafeInteger(turn) || turn < 1) {
    return undefined;
  }
  const root: string = normalizeRecordedRoot(cwd);
  if (root === '' || receipts.length === 0 || receipts.length > RECORDED_CHANGE_RECEIPT_LIMIT) {
    return undefined;
  }
  const files: RecordedFileView[] = [];
  let totalChars: number = 0;
  let totalAdded: number = 0;
  let totalDeleted: number = 0;
  for (let r = 0; r < receipts.length; r++) {
    const receipt: RecordedToolChange = receipts[r];
    if (receipt.turn !== turn) {
      continue;
    }
    if (!Number.isSafeInteger(receipt.seq) || receipt.seq < 1 || receipt.callId.length === 0 ||
      receipt.callId.length > 256 || receipt.path.length === 0 || receipt.path.length > TURN_CHANGE_PATH_LIMIT ||
      (receipt.operation !== 'create' && receipt.operation !== 'update' && receipt.operation !== 'edit')) {
      return undefined;
    }
    const rel: string = relativeInsideRecordedRoot(root, receipt.path);
    if (rel === '') {
      continue;
    }
    let fileAt: number = findRecordedFile(files, rel);
    let createdInTurn: boolean = false;
    const localHunks: TurnChangeHunk[] = [];
    let localAdded: number = 0;
    let localDeleted: number = 0;
    let localLines: number = 0;
    if (receipt.operation === 'create') {
      createdInTurn = true;
      const content: string | undefined = receipt.createdText;
      if (content === undefined || typeof content !== 'string' ||
        content.length > RECORDED_CHANGE_ITEM_TEXT_LIMIT) {
        return undefined;
      }
      totalChars += content.length;
      if (totalChars > RECORDED_CHANGE_TEXT_BUDGET) {
        return undefined;
      }
      const createdDiff: RecordedLineDiff | undefined = diffRecordedSnippet(null, content);
      if (createdDiff === undefined) {
        return undefined;
      }
      if (createdDiff.added > 0 || createdDiff.deleted > 0) {
        localHunks.push(recordedLineHunk(createdDiff));
        localLines += createdDiff.lines.length;
      }
      localAdded += createdDiff.added;
      localDeleted += createdDiff.deleted;
    } else {
      const parts: ToolDiff[] | undefined = receipt.diffs;
      if (parts === undefined || parts.length === 0) {
        return undefined;
      }
      for (let p = 0; p < parts.length; p++) {
        const part: ToolDiff = parts[p];
        if (part.path !== receipt.path || typeof part.newText !== 'string') {
          return undefined;
        }
        if (part.oldText !== null && typeof part.oldText !== 'string') {
          return undefined;
        }
        const oldLength: number = part.oldText === null ? 0 : part.oldText.length;
        if (oldLength > RECORDED_CHANGE_ITEM_TEXT_LIMIT || part.newText.length > RECORDED_CHANGE_ITEM_TEXT_LIMIT) {
          return undefined;
        }
        totalChars += oldLength + part.newText.length;
        if (totalChars > RECORDED_CHANGE_TEXT_BUDGET) {
          return undefined;
        }
        const partDiff: RecordedLineDiff | undefined = diffRecordedSnippet(part.oldText, part.newText);
        if (partDiff === undefined) {
          return undefined;
        }
        if (partDiff.added > 0 || partDiff.deleted > 0) {
          localHunks.push(recordedLineHunk(partDiff));
          localLines += partDiff.lines.length;
          localAdded += partDiff.added;
          localDeleted += partDiff.deleted;
        }
      }
    }
    if (!createdInTurn && localHunks.length === 0) {
      continue;
    }
    if (fileAt < 0) {
      if (files.length >= TURN_CHANGE_FILE_LIMIT) {
        return undefined;
      }
      const fresh: RecordedFileView = {
        path: rel,
        display: rel,
        added: 0,
        deleted: 0,
        before: !createdInTurn,
        hunks: [],
        lineCount: 0
      };
      files.push(fresh);
      fileAt = files.length - 1;
    }
    const group: RecordedFileView = files[fileAt];
    if (group.hunks.length + localHunks.length > TURN_CHANGE_HUNK_LIMIT ||
      group.lineCount + localLines > TURN_CHANGE_LINE_LIMIT) {
      return undefined;
    }
    if (!Number.isSafeInteger(group.added + localAdded) || !Number.isSafeInteger(group.deleted + localDeleted)) {
      return undefined;
    }
    for (let h = 0; h < localHunks.length; h++) {
      group.hunks.push(localHunks[h]);
    }
    group.lineCount += localLines;
    group.added += localAdded;
    group.deleted += localDeleted;
    totalAdded += localAdded;
    totalDeleted += localDeleted;
  }
  if (files.length === 0 || !Number.isSafeInteger(totalAdded) || !Number.isSafeInteger(totalDeleted)) {
    return undefined;
  }
  return { turn: turn, cwd: root, files: files, added: totalAdded, deleted: totalDeleted };
}

/** 无权威摘要时，按轮合并本会话真实成功工具回执，输出 toolOnly 摘要。 */
export function buildRecordedSummary(turn: number, cwd: string, receipts: RecordedToolChange[]):
  TurnChangeSummary | undefined {
  const view: RecordedTurnView | undefined = collectRecordedTurn(turn, cwd, receipts);
  if (view === undefined) {
    return undefined;
  }
  const files: TurnChangeFile[] = [];
  for (let i = 0; i < view.files.length; i++) {
    const file: RecordedFileView = view.files[i];
    files.push({
      path: file.path,
      display: file.display,
      added: file.added,
      deleted: file.deleted,
      binary: false,
      oversized: false
    });
  }
  return {
    turn: view.turn,
    cwd: view.cwd,
    files: files,
    total: files.length,
    added: view.added,
    deleted: view.deleted,
    toolOnly: true
  };
}

/** 无权威摘要时，从同一批真实工具回执还原指定文件的累计差异块。 */
export function buildRecordedDiff(turn: number, cwd: string, receipts: RecordedToolChange[], index: number,
  path: string): TurnChangeDiff | undefined {
  if (!Number.isSafeInteger(index) || index < 0 || path.length === 0) {
    return undefined;
  }
  const view: RecordedTurnView | undefined = collectRecordedTurn(turn, cwd, receipts);
  if (view === undefined || index >= view.files.length) {
    return undefined;
  }
  const file: RecordedFileView = view.files[index];
  if (file.path !== path) {
    return undefined;
  }
  const hunks: TurnChangeHunk[] = [];
  for (let i = 0; i < file.hunks.length; i++) {
    const source: TurnChangeHunk = file.hunks[i];
    hunks.push({
      oldStart: source.oldStart,
      newStart: source.newStart,
      oldLines: source.oldLines,
      newLines: source.newLines,
      lines: source.lines.slice()
    });
  }
  return {
    kind: 'text',
    path: file.path,
    display: file.display,
    before: file.before,
    after: true,
    coarse: false,
    hunks: hunks
  };
}