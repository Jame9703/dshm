import type { CookieJar } from './Cookies';
import type { HostAddress } from './HostAddress';
import { getBoolean, getString } from './JsonValue';
import { postOfficeContent } from './OfficeRead';

export interface OfficeChange {
  id: string;
  value: string;
}

/** .52 只写既有段落或单元格。空值在保存后会消失，宿主无法按 id 回读验证。 */
export function officeChangeValid(path: string, change: OfficeChange): boolean {
  if (!change || typeof change.id !== 'string' || typeof change.value !== 'string') { return false; }
  const id = change.id;
  const value = change.value;
  if (!id || id.length > 300 || !value || value.length > 8192 ||
    /[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/.test(id) ||
    /[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/.test(value)) { return false; }
  const broken = /[\ud800-\udbff](?![\udc00-\udfff])|(?:^|[^\ud800-\udbff])[\udc00-\udfff]/;
  if (broken.test(id) || broken.test(value)) { return false; }
  if (/\.docx$/i.test(path)) { return /^docx:(?:p:\d+|t:\d+:\d+:\d+)$/.test(id); }
  if (/\.pptx$/i.test(path)) { return /^pptx:(?:p:\d+:\d+:\d+|t:\d+:\d+:\d+:\d+)$/.test(id); }
  // openpyxl 会把等号开头的赋值自动转为公式。负数等普通文本仍可另存。
  return /\.xlsx$/i.test(path) && /^xlsx:[^:\\/?*\[\]]+:[A-Z]{1,3}[1-9]\d{0,6}$/.test(id) &&
    !value.trimStart().startsWith('=');
}

function validOfficeCopyPath(source: string, saved: string): boolean {
  const dot = source.lastIndexOf('.');
  const stem = source.slice(0, dot);
  const extension = source.slice(dot).toLowerCase();
  if (saved.length > 4096 || !saved.startsWith(stem) || !saved.endsWith(extension)) { return false; }
  const suffix = saved.slice(stem.length, saved.length - extension.length);
  return /^ \(edited(?: (?:[2-9]|[1-9]\d+))?\)$/.test(suffix);
}

/** 单次写入。只返回可信的工作区副本路径，绝不打开下载地址或重放可能已经生效的请求。 */
export async function writeOfficeCopy(address: HostAddress | undefined, jar: CookieJar, path: string,
  version: string, changes: OfficeChange[]): Promise<string> {
  if (!/^[a-f0-9]{64}$/i.test(version) || !Array.isArray(changes) || !changes.length || changes.length > 40 ||
    path.includes('//') || /[:?*\x7f-\x9f\u2028-\u202e\u2066-\u2069]/.test(path) ||
    path.lastIndexOf('.') <= path.lastIndexOf('/') + 1) { return ''; }
  const ids = new Set<string>();
  const edits: OfficeChange[] = [];
  for (const change of changes) {
    if (!officeChangeValid(path, change) || ids.has(change.id)) { return ''; }
    ids.add(change.id);
    edits.push({ id: change.id, value: change.value });
  }
  const payload: Record<string, Object> = { 'action': 'edit', 'path': path, 'version': version, 'changes': edits };
  const reply = await postOfficeContent(address, jar, payload);
  if (!reply) { return ''; }
  if (reply.status === 409) { return ':stale'; }
  if (reply.status >= 400 && reply.status < 500 && reply.status !== 408) { return ''; }
  if (reply.status !== 200) { return ':unknown'; }
  const ok = getBoolean(reply.value, 'ok');
  if (ok === false) { return ''; }
  const saved = getString(reply.value, 'path') ?? '';
  const digest = getString(reply.value, 'version') ?? '';
  return ok === true && /^[a-f0-9]{64}$/i.test(digest) && validOfficeCopyPath(path, saved) ? saved : ':unknown';
}
