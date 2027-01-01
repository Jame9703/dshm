import { getArray, getBoolean, getField, getNumber, getString, parseJson } from 'connection';
import { TrajectoryKind, ToolState } from 'appstate';
import type { TrajectoryItem } from 'appstate';
import { resolveToolFileLink } from './MobileFileLink';

export interface OfficeTarget {
  path: string;
  anchor: string;
  quote: string;
  note: string;
  page?: number;
  query?: string;
  outline?: OfficePassage[];
}

export interface OfficePassage {
  id: string;
  label: string;
  value: string;
  /** 旧回执与历史大纲没有写入许可，仅明确的 false 可进入编辑检查。 */
  readOnly?: boolean;
}

export interface OfficePage {
  items: OfficePassage[];
  focus: number;
}

function cleanId(value: string): boolean {
  return value.length <= 300 && !/[\x00-\x1F\x7F-\x9F\u2028-\u202E\u2066-\u2069]/.test(value);
}

/** Only a completed tool pair can request a view. Never take a path from model prose or a result string. */
export function officeTarget(item: TrajectoryItem, root: string, manual: boolean = false,
  includeOutline: boolean = true): OfficeTarget | undefined {
  const name = item.toolName;
  if (name !== 'doc_reveal' && (!manual || (name !== 'doc_read' && name !== 'doc_search' && name !== 'doc_outline'))) {
    return undefined;
  }
  if (item.kind !== TrajectoryKind.TOOL || item.toolState !== ToolState.SUCCESS ||
    !item.callId || item.id !== 'ev-call-' + item.callId || !item.toolCallTurn ||
    item.toolCallTurn !== item.toolSuccessTurn || item.toolDiffStatus === 'nested') { return undefined; }
  const data = parseJson(item.toolArgs);
  const path = getString(data, 'path')?.trim() ?? '';
  const anchor = getString(data, 'anchor')?.trim() ?? '';
  if (!path.startsWith('/') || (manual && name !== 'doc_reveal' ?
    !/\.(?:doc|docx|ppt|pptx|xlsx)$/i.test(path) : !/\.(docx|pptx|xlsx)$/i.test(path)) ||
    !cleanId(anchor) ||
    (getField(data, 'anchor') !== undefined && getString(data, 'anchor') === undefined) ||
    !resolveToolFileLink('doc_reveal', item.toolArgs, root)) { return undefined; }
  if (name !== 'doc_reveal') {
    const index = getNumber(data, 'page') ?? 0;
    const query = getString(data, 'query') ?? '';
    if ((getField(data, 'page') !== undefined && getNumber(data, 'page') === undefined) ||
      (getField(data, 'query') !== undefined && getString(data, 'query') === undefined) ||
      !Number.isSafeInteger(index) || index < 0 || index > 100000 || query.length > 500 ||
      (name === 'doc_search' && !query.trim())) { return undefined; }
    const target: OfficeTarget = { path: path, anchor: name === 'doc_read' ? anchor : '', page: index,
      query: query, quote: '', note: '' };
    if (name === 'doc_outline') {
      target.page = 0;
      target.query = '';
      if (includeOutline) { target.outline = officeOutline(item.toolOutput); }
    }
    return target;
  }
  return { path: path, anchor: anchor, quote: (getString(data, 'quote') ?? '').slice(0, 1000),
    note: (getString(data, 'note') ?? '').slice(0, 500) };
}

export function officePage(raw: Object | undefined, anchor: string): OfficePage | undefined {
  const entries = getArray(raw, 'items');
  if (!getBoolean(raw, 'ok') || !entries || entries.length > 20 || getNumber(raw, 'pageSize') !== 20) { return undefined; }
  const focus = getString(raw, 'focus') ?? '';
  if (anchor && (getString(raw, 'anchor') !== anchor || !focus.startsWith(anchor))) { return undefined; }
  if (anchor && /\d$/.test(anchor) && /^\d/.test(focus.substring(anchor.length))) { return undefined; }
  const items: OfficePassage[] = [];
  const seen = new Set<string>();
  const pageTruncated = getField(raw, 'truncated') !== undefined && getBoolean(raw, 'truncated') !== false;
  for (const entry of entries) {
    const id = getString(entry, 'id') ?? '';
    const label = getString(entry, 'label') ?? '';
    const value = getString(entry, 'value');
    if (!id || !cleanId(id) || seen.has(id) || value === undefined || value.length > 8192) { return undefined; }
    seen.add(id);
    const passage: OfficePassage = { id: id, label: label.slice(0, 300), value: value };
    const readOnly = getBoolean(entry, 'readOnly');
    if (readOnly !== undefined) {
      passage.readOnly = readOnly || pageTruncated ||
        (getField(entry, 'truncated') !== undefined && getBoolean(entry, 'truncated') !== false);
    }
    items.push(passage);
  }
  const index = items.findIndex((item: OfficePassage): boolean => item.id === focus);
  if (focus && index < 0) { return undefined; }
  return { items: items, focus: index };
}

export function officeReference(path: string, passage: OfficePassage): string {
  const value = passage.value.replace(/\r\n?/g, '\n').trim().slice(0, 400).replace(/[\uD800-\uDBFF]$/, '');
  return '[文档引用] ' + path + '#' + passage.id + (value ? '\n> ' + value.replace(/\n/g, '\n> ') : '') + '\n';
}

/** Compact caption only. Tapping a chip still shows the complete literal path and excerpt. */
export function officeCaption(body: string): string {
  const match = /^\[文档引用\] \/[^\r\n]*\/([^/\r\n]+\.(?:doc|docx|ppt|pptx|xlsx))#[^\r\n]+\n/i.exec(body);
  return match ? match[1] + ' · ' + body.substring(match[0].length) : body;
}

/** Historical outline labels are navigation hints only. A quote always comes from a fresh read. */
function officeOutline(text: string): OfficePassage[] {
  const result: OfficePassage[] = [];
  const seen = new Set<string>();
  for (const line of text.slice(0, 131072).split('\n')) {
    const match = /^\[((?:doc|docx|ppt|pptx|xlsx):.{1,295})\] (heading|table|sheet|slide) · (.{1,600})$/.exec(line);
    if (!match || seen.has(match[1]) || !cleanId(match[1])) { continue; }
    const parts = match[3].split(' — ');
    const label = parts[0];
    const value = match[2] === 'sheet' ? '' : parts.slice(1).join(' — ');
    seen.add(match[1]);
    result.push({ id: match[1], label: label, value: value });
    if (result.length === 200) { break; }
  }
  return result;
}

export interface OfficeWindow {
  items: OfficePassage[];
  focus: number;
  version: string;
  page: number;
  pages: number;
  total: number;
}

function parseOfficeWindow(raw: Object | undefined, anchor: string): OfficeWindow | undefined {
  const content = officePage(raw, anchor);
  const page = getNumber(raw, 'page') ?? -1;
  const pages = getNumber(raw, 'pages') ?? -1;
  const total = getNumber(raw, 'total') ?? -1;
  const version = getString(raw, 'version') ?? '';
  if (!content || !/^[0-9a-f]{64}$/i.test(version) || !Number.isSafeInteger(total) || total < 0 || total > 12000 ||
    pages !== Math.ceil(total / 20) || !Number.isSafeInteger(page) || page < 0 || page > 100000) { return undefined; }
  return { items: content.items, focus: content.focus, version: version, page: page, pages: pages, total: total };
}

export function documentWindow(raw: Object | undefined, anchor: string, requested: number): OfficeWindow | undefined {
  const content = parseOfficeWindow(raw, anchor);
  if (!content) { return undefined; }
  const page = content.page;
  if (page >= Math.max(1, content.pages) || (!anchor && (requested !== page || content.focus >= 0)) ||
    content.items.length !== Math.min(20, content.total - page * 20)) { return undefined; }
  return content;
}

/** The host echoes an out-of-range page with no rows. Only this response permits a retry at page zero. */
export function isOfficePageOverflow(raw: Object | undefined, anchor: string, requested: number): boolean {
  if (anchor || getField(raw, 'anchor') !== undefined || getField(raw, 'focus') !== undefined) { return false; }
  const content = parseOfficeWindow(raw, '');
  return content !== undefined && content.page === requested && requested >= Math.max(1, content.pages) &&
    content.items.length === 0;
}
