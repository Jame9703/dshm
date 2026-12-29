import { officeChangeValid } from 'connection';
import type { OfficeChange } from 'connection';
import type { OfficePassage } from './MobileRevealModel';
import { maskedDisplay, needsMask } from './MobileSecretDisplay';

const OFFICE_BODY_BYTES: number = 128 * 1024;
const OFFICE_CHANGE_COUNT: number = 40;
const OFFICE_CHANGE_LENGTH: number = 8192;

/** 按宿主实际接收的 JSON 计算 UTF-8 字节数，包含引号、换行等转义开销。 */
function officeBodyFits(path: string, changes: OfficeChange[]): boolean {
  const body: Record<string, Object> = {
    'action': 'edit', 'path': path, 'version': '0'.repeat(64), 'changes': changes
  };
  const text = JSON.stringify(body);
  let bytes = text.length;
  for (let i = 0; i < text.length && bytes <= OFFICE_BODY_BYTES; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0x800) {
      bytes += 2;
      if (code >= 0xd800 && code <= 0xdbff) { i++; }
    } else if (code >= 0x80) {
      bytes++;
    }
  }
  return bytes <= OFFICE_BODY_BYTES;
}

/** 仅供一次文档查看使用。原件留在只读页面，草稿只持有已通过校验的修改。 */
export class MobileOfficeDraft {
  private readonly path: string;
  private readonly edits: Map<string, string> = new Map<string, string>();

  constructor(path: string) {
    this.path = path;
  }

  canEdit(item: OfficePassage): boolean {
    if (item.readOnly !== false || !item.value || item.value.length > OFFICE_CHANGE_LENGTH ||
      needsMask(item.value) || needsMask(item.id) || needsMask(item.label)) { return false; }
    // Python 的读取窗口按 Unicode 码点截取 4096，JS 字符串长度按 UTF-16 计。
    if (item.value.length > 4096 && item.value.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, '.').length > 4096) {
      return false;
    }
    return officeChangeValid(this.path, { id: item.id, value: item.value });
  }

  value(item: OfficePassage): string {
    if (!this.canEdit(item)) { return maskedDisplay(item.value); }
    return this.edits.get(item.id) ?? item.value;
  }

  changed(id: string): boolean {
    return this.edits.has(id);
  }

  set(item: OfficePassage, value: string): string {
    if (!this.canEdit(item)) { return 'invalid'; }
    if (value === item.value) {
      this.edits.delete(item.id);
      return '';
    }
    if (value.length > OFFICE_CHANGE_LENGTH ||
      (!this.edits.has(item.id) && this.edits.size >= OFFICE_CHANGE_COUNT)) { return 'limit'; }
    if (item.id.startsWith('xlsx:') && value.trimStart().startsWith('=')) { return 'formula'; }
    const next: OfficeChange = { id: item.id, value: value };
    if (needsMask(value) || !officeChangeValid(this.path, next)) { return 'invalid'; }
    const changes = this.changes().filter((change: OfficeChange): boolean => change.id !== item.id);
    changes.push(next);
    if (!officeBodyFits(this.path, changes)) { return 'limit'; }
    this.edits.set(item.id, value);
    return '';
  }

  changes(): OfficeChange[] {
    const changes: OfficeChange[] = [];
    this.edits.forEach((value: string, id: string): void => { changes.push({ id: id, value: value }); });
    return changes;
  }

  count(): number { return this.edits.size; }

  clear(): void { this.edits.clear(); }
}
