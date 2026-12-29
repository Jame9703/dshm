import { readLegacyWorkbook } from './MobileLegacyWorkbook';
import { readWorkbook } from './MobileWorkbook';
import type { WorkbookSheet } from './MobileWorkbook';
import { util } from '@kit.ArkTS';

@Concurrent
export async function parseWorkbook(bytes: Uint8Array, legacy: boolean): Promise<WorkbookSheet[] | string> {
  if (legacy) { return readLegacyWorkbook(bytes); }
  return await readWorkbook(bytes);
}

// Parse complete records, not the 120 physical lines in the text preview.
// The WebUI limits worksheet area, including missing cells in ragged rows.
@Concurrent
export function parseDelimited(bytes: Uint8Array, tab: boolean): string[][] | string {
  if (bytes.byteLength > 16 * 1024 * 1024) { return 'limit'; }
  const encoding = bytes[0] === 255 && bytes[1] === 254 ? 'utf-16le' :
    bytes[0] === 254 && bytes[1] === 255 ? 'utf-16be' : 'utf-8';
  let text: string;
  try {
    text = util.TextDecoder.create(encoding, { fatal: true }).decodeToString(bytes);
  } catch (_err) { return 'encoding'; }
  if (text.indexOf('\u0000') >= 0) { return 'encoding'; }
  const delimiter = tab ? '\t' : ',';
  const records: string[][] = [];
  let fields: string[] = [];
  let width = 1;
  let start = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  let quoted = false;
  let quoteEnd = -1;
  let escaped = false;
  for (let i = start; i <= text.length; i++) {
    const ch = text.charAt(i);
    if (quoted) {
      if (!ch) { return 'invalid'; }
      if (ch === '"') {
        if (text.charAt(i + 1) === '"') { escaped = true; i++; }
        else { quoted = false; quoteEnd = i; }
      }
      continue;
    }
    if (ch !== delimiter && ch !== '\r' && ch !== '\n' && ch) {
      if (quoteEnd >= 0) {
        // Papa Parse accepts padding before a separator, but not junk after a closing quote.
        if (ch.trim().length > 0) { return 'invalid'; }
        continue;
      }
      if (ch === '"' && i === start) { quoted = true; start++; }
      continue;
    }
    width = Math.max(width, fields.length + 1);
    if (width * (records.length + 1) > 250000) { return 'limit'; }
    if (!ch && quoteEnd >= 0 && quoteEnd + 1 !== i) { return 'invalid'; }
    const value = text.slice(start, quoteEnd >= 0 ? quoteEnd : i);
    fields.push(escaped ? value.replace(/""/g, '"') : value);
    quoteEnd = -1;
    escaped = false;
    if (ch !== delimiter) {
      records.push(fields);
      fields = [];
      if (ch === '\r' && text.charAt(i + 1) === '\n') { i++; }
    }
    start = i + 1;
  }
  return records;
}

export function tableColumn(index: number): string {
  let title = '';
  let value = index + 1;
  while (value > 0) {
    value--;
    title = String.fromCharCode(65 + value % 26) + title;
    value = Math.floor(value / 26);
  }
  return title;
}

export function tableSelection(rows: string[][], selected: number[], displays?: Record<string, string>): string {
  const values: string[] = [];
  let length = 0;
  for (const index of selected.slice().sort((a: number, b: number): number => a - b)) {
    if (!rows[index]) { return ''; }
    const valuesForRow = displays ? rows[index].map((raw: string, column: number): string =>
      displays[String(index) + ':' + column] ?? raw) : rows[index];
    const record = JSON.stringify(valuesForRow);
    length += record.length + (values.length > 0 ? 1 : 0);
    if (length > 32000) { return ''; }
    values.push(record);
  }
  return values.join('\n');
}
