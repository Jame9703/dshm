import { ToolState, TrajectoryKind } from 'appstate';
import type { TrajectoryItem } from 'appstate';
import { getArray, getBoolean, getField, getNumber, getString, isStringArray, parseJson, toStringArray } from 'connection';
import { workspaceFile } from './MobileFileLink';
import type { MobileFileLink } from './MobileFileLink';
import { maskedDisplay, needsMask } from './MobileSecretDisplay';

export interface MobileFileResultRow {
  kind: string;
  group: number;
  count: number;
  line: number;
  text: string;
  target?: MobileFileLink;
}

export interface MobileFileResult {
  kind: string;
  label: string;
  lang: string;
  shown: number;
  total: number;
  truncated: boolean;
  files: number;
  copy: string;
  rows: MobileFileResultRow[];
}

export interface MobileFileResultRows {
  rows: MobileFileResultRow[];
  hidden: number;
  gapIndex: number;
}

const MAX_ROWS: number = 2000;
const MAX_CHARS: number = 524288;

interface CachedResult {
  workspace: string;
  callId: string;
  turn: number;
  name: string;
  args: string;
  output: string;
  meta: Object;
  result?: MobileFileResult;
}

const fileResults = new WeakMap<TrajectoryItem, CachedResult>();

/** 只接收原样文件系统路径。敏感路径不保留在行对象或复制文本中。 */
function resultFile(path: string, workspace: string, line: number): MobileFileLink | undefined {
  if (!path || path.length > 4096 || needsMask(path)) { return undefined; }
  return workspaceFile(path, workspace, line);
}

function goodInclude(include: string): boolean {
  if (!include) { return true; }
  if (!include.trim() || include.startsWith('!')) { return false; }
  let depth: number = 0;
  for (let i = 0; i < include.length; i++) {
    const ch = include.charAt(i);
    if (ch === '{') { depth++; }
    if (ch === '}' && depth > 0) { depth--; }
    if (ch === ',' && depth === 0) { return false; }
  }
  return true;
}

/** 同一文件合并后再遮罩，可覆盖跨行的密钥块。复制始终使用同一份安全行。 */
function appendLines(rows: MobileFileResultRow[], target: MobileFileLink, lines: Object[], group: number,
  offset: number, total: number, budget: number): number {
  const read = group < 0;
  const values: string[] = [];
  const numbers: number[] = [];
  let previous = offset - 1;
  for (const entry of lines) {
    const line = getNumber(entry, read ? 'number' : 'lineNumber');
    const text = getString(entry, read ? 'text' : 'line');
    if (line === undefined || !Number.isSafeInteger(line) || line < 1 ||
      (read && (line <= previous || line > total)) || text === undefined ||
      text.length > 8192 || /[\r\n\x00]/.test(text)) { return -1; }
    budget -= text.length + 1;
    if (budget < 0) { return -1; }
    values.push(text);
    numbers.push(line);
    previous = line;
  }
  const safe = maskedDisplay(values.join('\n')).split('\n');
  for (let i = 0; i < numbers.length; i++) {
    const line = numbers[i];
    rows.push({ kind: read ? 'read' : 'match', group: group, count: 0, line: line, text: safe[i],
      target: { path: target.path, line: line } });
  }
  return budget;
}

function readResult(item: TrajectoryItem, workspace: string, args: Object, meta: Object): MobileFileResult | undefined {
  const offset = getNumber(meta, 'offset') ?? 0;
  const total = getNumber(meta, 'totalLines') ?? -1;
  const lines = getArray(meta, 'lines');
  const lang = getString(meta, 'lang');
  if (!Number.isSafeInteger(offset) || offset < 1 || !Number.isSafeInteger(total) || total < 0 ||
    !lines || lines.length > MAX_ROWS || (getField(meta, 'lang') !== undefined && lang === undefined)) {
    return undefined;
  }
  const start = getField(args, 'offset') === undefined ? 1 : getNumber(args, 'offset');
  const limit = getField(args, 'limit') === undefined ? MAX_ROWS : getNumber(args, 'limit');
  if (start !== offset || limit === undefined || !Number.isSafeInteger(limit) || limit < 1 ||
    lines.length > limit) { return undefined; }
  const envelope = /^<path>([^\n]*)<\/path>\n<type>file<\/type>\n<content>\n[\s\S]*\n<\/content>$/.exec(item.toolOutput);
  if (!envelope) { return undefined; }
  const file = resultFile(getString(meta, 'path') ?? '', workspace, offset);
  if (!file || resultFile(getString(args, 'file_path') ?? '', workspace, offset)?.path !== file.path ||
    resultFile(envelope[1], workspace, offset)?.path !== file.path) { return undefined; }
  const rows: MobileFileResultRow[] = [];
  if (appendLines(rows, file, lines, -1, offset, total, MAX_CHARS) < 0) { return undefined; }
  return {
    kind: 'read', label: file.path, lang: lang && /^[a-z0-9_+#.-]{1,32}$/i.test(lang) && !needsMask(lang) ? lang : '',
    shown: rows.length, total: total, truncated: rows.length < total, files: 1,
    rows: rows, copy: rows.map((row: MobileFileResultRow): string => row.text).join('\n')
  };
}

function searchResult(name: string, workspace: string, args: Object, meta: Object): MobileFileResult | undefined {
  const grep = name === 'grep';
  const pattern = getString(args, 'pattern');
  if (!pattern || (!grep && !pattern.trim())) { return undefined; }
  if (getField(args, 'path') !== undefined) {
    const path = getString(args, 'path');
    if (!path || !path.trim() || (path !== '.' && path !== './' && path !== workspace &&
      !resultFile(path, workspace, 0))) { return undefined; }
  }
  if (grep && getField(args, 'include') !== undefined) {
    const include = getString(args, 'include');
    if (include === undefined || !goodInclude(include)) { return undefined; }
  }
  const truncated = getBoolean(meta, 'truncated');
  const total = getNumber(meta, 'total') ?? -1;
  const entries = getArray(meta, grep ? 'files' : 'paths');
  if (!entries || entries.length > MAX_ROWS || getString(meta, 'shape') !== (grep ? 'matches' : 'paths') ||
    truncated === undefined || !Number.isSafeInteger(total) || total < 0) { return undefined; }
  const rows: MobileFileResultRow[] = [];
  const copy: string[] = [];
  let budget = MAX_CHARS;
  let shown = 0;
  if (grep) {
    for (let i = 0; i < entries.length; i++) {
      const target = resultFile(getString(entries[i], 'path') ?? '', workspace, 0);
      const lines = getArray(entries[i], 'matches');
      if (!target || !lines || !lines.length || rows.length + lines.length + 1 > MAX_ROWS) { return undefined; }
      rows.push({ kind: 'file', group: i, count: lines.length, line: 0, text: target.path, target: target });
      budget = appendLines(rows, target, lines, i, 1, 0, budget - target.path.length);
      if (budget < 0) { return undefined; }
      shown += lines.length;
    }
    for (const row of rows) {
      if (row.kind === 'file' && row.group > 0) { copy.push(''); }
      copy.push(row.kind === 'file' ? row.text : row.line + ': ' + row.text);
    }
  } else {
    if (!isStringArray(entries)) { return undefined; }
    for (const path of toStringArray(entries)) {
      const target = resultFile(path, workspace, 0);
      if (!target) { return undefined; }
      budget -= target.path.length + 1;
      if (budget < 0) { return undefined; }
      rows.push({ kind: 'path', group: shown, count: 0, line: 0, text: target.path, target: target });
      copy.push(target.path);
      shown++;
    }
  }
  if (shown > total || (!truncated && shown !== total)) { return undefined; }
  return { kind: name, label: '', lang: '', shown: shown, total: total, truncated: truncated,
    files: entries.length, copy: copy.join('\n'), rows: rows };
}

/** 仅投影同一轮已配对的顶层成功回执。元数据是 Hub 替换的只读快照。 */
export function mobileFileResult(item: TrajectoryItem, workspace: string): MobileFileResult | undefined {
  const name = item.toolName;
  const meta = item.fileResultMeta;
  if ((name !== 'grep' && name !== 'glob' && name !== 'read') ||
    item.kind !== TrajectoryKind.TOOL || item.toolState !== ToolState.SUCCESS || item.streaming || item.cardCall !== true ||
    !item.callId || item.id !== 'ev-call-' + item.callId || item.toolDiffStatus === 'nested' ||
    !item.toolCallTurn || !Number.isSafeInteger(item.toolCallTurn) || item.toolCallTurn < 1 ||
    item.toolCallTurn !== item.toolSuccessTurn || !meta || !workspace ||
    item.toolArgs.length > 65536 || item.toolOutput.length > MAX_CHARS ||
    (name === 'read' && item.toolSingleText !== true)) { return undefined; }
  const hit = fileResults.get(item);
  if (hit && hit.workspace === workspace && hit.callId === item.callId && hit.turn === item.toolCallTurn &&
    hit.name === name && hit.args === item.toolArgs &&
    hit.meta === meta && hit.output === item.toolOutput) { return hit.result; }
  const args = parseJson(item.toolArgs);
  if (!args) { return undefined; }
  const result = name === 'read' ? readResult(item, workspace, args, meta) : searchResult(name, workspace, args, meta);
  fileResults.set(item, { workspace: workspace, callId: item.callId, turn: item.toolCallTurn, name: name,
    args: item.toolArgs, output: item.toolOutput, meta: meta, result: result });
  return result;
}

/** 与 SearchBlock 同步，尾部从匹配行开始时用首个尾部槽补回被截断的文件标题。 */
export function fileResultRows(result: MobileFileResult, expanded: boolean, collapsed: number[]): MobileFileResultRows {
  let rows = result.rows;
  if (result.kind === 'grep' && collapsed.length > 0) {
    const folded = new Set<number>(collapsed);
    rows = rows.filter((row: MobileFileResultRow): boolean => row.kind !== 'match' || !folded.has(row.group));
  }
  const hidden = Math.max(0, rows.length - 8);
  if (expanded || !hidden) { return { rows: rows, hidden: hidden, gapIndex: -1 }; }
  const head = rows.slice(0, 4);
  const tail = rows.slice(-4);
  const group = tail[0].group;
  if (tail[0].kind === 'match' && !head.some((row: MobileFileResultRow): boolean =>
    row.kind === 'file' && row.group === group)) {
    const header = rows.find((row: MobileFileResultRow): boolean => row.kind === 'file' && row.group === group);
    if (header) { tail[0] = header; }
  }
  return { rows: head.concat(tail), hidden: hidden, gapIndex: 4 };
}
