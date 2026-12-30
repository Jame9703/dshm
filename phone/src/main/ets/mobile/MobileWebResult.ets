import { ToolState, TrajectoryKind } from 'appstate';
import type { TrajectoryItem } from 'appstate';
import { getArray, getBoolean, getNumber, getString, isStringArray, parseJson, toStringArray } from 'connection';
import { maskedDisplay, needsMask } from './MobileSecretDisplay';

export interface WebSourceRow {
  url: string;
  domain: string;
  title: string;
  snippet: string;
  date: string;
}

export interface MobileWebResult {
  status: number;
  truncated: boolean;
  answer: string;
  sources: WebSourceRow[];
}

function display(value: string): string {
  return maskedDisplay(value.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '').trim());
}

// Never link a hidden credential or let the displayed authority differ from the browser's.
export function webDomain(value: string): string {
  if (value.length > 4096 || /[\s\\\x00-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/.test(value) ||
    /[?&#](?:access_token|token|api[_-]?key|password|signature|x-amz-signature)=/i.test(value) ||
    needsMask(value)) { return ''; }
  const match = /^https?:\/\/([a-z0-9.-]+|\[[a-f0-9:]+\])(?::(\d{1,5}))?(?:[/?#]|$)/i.exec(value);
  if (!match || match[1].startsWith('.') || match[1].includes('..') || (match[2] && Number(match[2]) > 65535)) { return ''; }
  return match[1].toLowerCase() + (match[2] ? ':' + match[2] : '');
}

function sourceRow(value: Object, address: string, fetch: boolean): WebSourceRow {
  const domain = webDomain(address);
  const label = display(address.split(/[?#]/)[0]);
  const title = fetch ? label : display(getString(value, 'title') ?? '') || domain || label;
  const excerpt = fetch ? '' : display(getString(value, 'snippet') ?? '');
  const end = excerpt.indexOf('\n');
  const heading = end > 0 ? excerpt.slice(0, end).replace(/^#{1,6}\s+/, '').trim() : '';
  const date = fetch ? '' : display(getString(value, 'publishedAt') ?? '');
  return { url: domain ? address : '', domain: domain, title: title,
    snippet: heading && heading === title ? excerpt.slice(end + 1).trim() : excerpt,
    date: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(date) ? date.slice(0, 10) : date };
}

/** Project the bounded host metadata only. Do not mine instructions or links from the result text. */
export function mobileWebResult(item: TrajectoryItem): MobileWebResult | undefined {
  const name = item.toolName;
  const meta = item.webResultMeta;
  if ((name !== 'web_search' && name !== 'web_fetch') || !meta ||
    item.kind !== TrajectoryKind.TOOL || item.toolState !== ToolState.SUCCESS || item.streaming ||
    !item.callId || item.id !== 'ev-call-' + item.callId || item.toolDiffStatus === 'nested' ||
    !item.cardCall || !item.toolSingleText || !item.toolCallTurn || !Number.isSafeInteger(item.toolCallTurn) ||
    item.toolCallTurn < 1 || item.toolCallTurn !== item.toolSuccessTurn || item.toolArgs.length > 65536) {
    return undefined;
  }
  const args = parseJson(item.toolArgs);
  const truncated = getBoolean(meta, 'truncated');
  if (!args || truncated === undefined) { return undefined; }
  if (name === 'web_fetch') {
    const address = getString(meta, 'url');
    const status = getNumber(meta, 'statusCode');
    if (!getString(args, 'url')?.trim() || !address?.trim() || status === undefined ||
      !Number.isInteger(status) || status < 100 || status > 599) { return undefined; }
    return { status: status, truncated: truncated, answer: '', sources: [sourceRow(meta, address, true)] };
  }
  const queries = getArray(args, 'queries');
  const entries = getArray(meta, 'sources');
  if (!queries || !queries.length || queries.length > 10 || !isStringArray(queries) ||
    toStringArray(queries).some((query: string): boolean => !query.trim()) || !entries || entries.length > 32) {
    return undefined;
  }
  const sources: WebSourceRow[] = [];
  for (const entry of entries) {
    const address = getString(entry, 'url');
    if (!address?.trim()) { return undefined; }
    sources.push(sourceRow(entry, address, false));
  }
  return { status: 0, truncated: truncated, answer: display(getString(meta, 'answer') ?? ''), sources: sources };
}
