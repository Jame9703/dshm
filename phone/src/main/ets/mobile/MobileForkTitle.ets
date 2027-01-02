import type { SessionListItem } from 'appstate';
import { getRecord, getString } from 'connection';

// Match WebUI numbering without rounding long decimal suffixes.
function incrementForkNumber(value: string): string {
  const digits = value.replace(/^0+(?=[0-9])/, '');
  let i = digits.length - 1;
  while (i >= 0 && digits.charAt(i) === '9') { i--; }
  const prefix = i < 0 ? '1' : digits.slice(0, i) + String(Number(digits.charAt(i)) + 1);
  return prefix + '0'.repeat(digits.length - 1 - i);
}

// The bundled session-title service truncates to 80 UTF-8 bytes. Reserve the suffix first.
function forkPrefix(value: string, budget: number): string {
  let end = 0;
  while (end < value.length) {
    const point = value.codePointAt(end) ?? 0;
    budget -= point < 128 ? 1 : point < 2048 ? 2 : point < 65536 ? 3 : 4;
    if (budget < 0) { break; }
    end += point > 65535 ? 2 : 1;
  }
  return value.slice(0, end).trimEnd();
}

export function forkTitle(source: SessionListItem, child: SessionListItem, sessions: SessionListItem[]): string {
  const title = source.title.trim();
  if (!title || child.id === source.id || child.title !== source.title || child.origin || child.parentSessionId ||
    child.cwd !== source.cwd) { return ''; }
  // Never persist a fallback directory label as a title.
  const values = getRecord(getRecord(source.raw, 'projections'), 'values');
  if (getString(values, 'title') !== source.title && getString(source.raw, 'title') !== source.title) { return ''; }
  const match = /^(.*?)(?:\(([0-9]+)\)|（([0-9]+)）)$/.exec(title);
  const full = !!match && !!match[3];
  const base = match ? match[1] : title;
  const gap = !match || base.endsWith(' ') ? ' ' : '';
  const taken = new Set<string>();
  for (const row of sessions) { taken.add(row.title); }
  let number = match ? (match[2] || match[3]) : '0';
  for (let i = 0; i <= taken.size; i++) {
    number = incrementForkNumber(number);
    const budget = 80 - gap.length - number.length - (full ? 6 : 2);
    if (budget < 0) { return ''; }
    const suffix = full ? '（' + number + '）' : '(' + number + ')';
    const candidate = (forkPrefix(base, budget) + gap + suffix).trimStart();
    if (!taken.has(candidate)) { return candidate; }
  }
  return '';
}
