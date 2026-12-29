import { getArray, getBoolean, getField, getNumber, getString, parseJson } from 'connection';
import { TrajectoryKind, ToolState } from 'appstate';
import type { TrajectoryItem } from 'appstate';
import { resolveToolFileLink } from './MobileFileLink';

export interface OfficeTarget {
  path: string;
  anchor: string;
  quote: string;
  note: string;
}

export interface OfficePassage {
  id: string;
  label: string;
  value: string;
}

export interface OfficePage {
  items: OfficePassage[];
  focus: number;
}

function cleanId(value: string): boolean {
  return value.length <= 300 && !/[\x00-\x1F\x7F-\x9F\u2028-\u202E\u2066-\u2069]/.test(value);
}

/** Only a completed tool pair can request a view. Never take a path from model prose or a result string. */
export function officeTarget(item: TrajectoryItem, root: string): OfficeTarget | undefined {
  if (item.toolName !== 'doc_reveal' || item.kind !== TrajectoryKind.TOOL || item.toolState !== ToolState.SUCCESS ||
    !item.callId || item.id !== 'ev-call-' + item.callId || !item.toolCallTurn ||
    item.toolCallTurn !== item.toolSuccessTurn || item.toolDiffStatus === 'nested') { return undefined; }
  const data = parseJson(item.toolArgs);
  const path = getString(data, 'path')?.trim() ?? '';
  const anchor = getString(data, 'anchor')?.trim() ?? '';
  if (!path.startsWith('/') || !/\.(docx|pptx|xlsx)$/i.test(path) || !cleanId(anchor) ||
    (getField(data, 'anchor') !== undefined && getString(data, 'anchor') === undefined) ||
    !resolveToolFileLink('doc_reveal', item.toolArgs, root)) { return undefined; }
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
  for (const entry of entries) {
    const id = getString(entry, 'id') ?? '';
    const label = getString(entry, 'label') ?? '';
    const value = getString(entry, 'value');
    if (!id || !cleanId(id) || seen.has(id) || value === undefined || value.length > 8192) { return undefined; }
    seen.add(id);
    items.push({ id: id, label: label.slice(0, 300), value: value });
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
  const match = /^\[文档引用\] \/[^\r\n]*\/([^/\r\n]+\.(?:docx|xlsx|pptx))#[^\r\n]+\n/i.exec(body);
  return match ? match[1] + ' · ' + body.substring(match[0].length) : body;
}
