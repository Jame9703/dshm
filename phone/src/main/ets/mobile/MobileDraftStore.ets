/** 会话草稿私有缓存：仅保存文本、光标与需要重新添加的附件数量，损坏或失败时安全降级为内存态。 */
import { fileIo as fs } from '@kit.CoreFileKit';
import { util } from '@kit.ArkTS';

export interface SavedMobileDraft {
  host: string;
  session: string;
  text: string;
  caret: number;
  needsAttachments: boolean;
  attachmentCount?: number;
}

interface StoredDraftRecord {
  host: string;
  session: string;
  text: string;
  caret: number;
  needsAttachments: boolean;
  attachmentCount?: number;
  updatedAt: number;
  line: string;
  lineBytes: number;
}

const CACHE_FILE_NAME: string = 'dshm-mobile-drafts-v1.cache';
const TMP_SUFFIX: string = '.tmp.';
const FORMAT_HEADER: string = 'DSHM-MOBILE-DRAFTS\t1';
const DEBOUNCE_MS: number = 300;
const MAX_ENTRIES: number = 64;
const MAX_TOTAL_BYTES: number = 2 * 1024 * 1024;
const MAX_TEXT_CHARS: number = MAX_TOTAL_BYTES;
const EXPIRE_MS: number = 7 * 24 * 60 * 60 * 1000;
const HEX: string = '0123456789ABCDEF';
let storeSequence: number = 0;
const FILE_VERSIONS: Map<string, number> = new Map<string, number>();
const FILE_WRITE_QUEUES: Map<string, Promise<void>> = new Map<string, Promise<void>>();

function getFileVersion(path: string): number {
  const value: number | undefined = FILE_VERSIONS.get(path);
  return value === undefined ? 0 : value;
}

function withFileLock(path: string, task: () => Promise<boolean>): Promise<boolean> {
  const previousValue: Promise<void> | undefined = FILE_WRITE_QUEUES.get(path);
  const previous: Promise<void> = previousValue === undefined ? Promise.resolve() : previousValue;
  let release: () => void = (): void => {};
  const gate: Promise<void> = new Promise<void>((resolve: () => void): void => {
    release = resolve;
  });
  const tail: Promise<void> = previous.then((): Promise<void> => gate);
  FILE_WRITE_QUEUES.set(path, tail);
  return previous.then(async (): Promise<boolean> => {
    try {
      return await task();
    } finally {
      release();
      if (FILE_WRITE_QUEUES.get(path) === tail) {
        FILE_WRITE_QUEUES.delete(path);
      }
    }
  });
}

function draftKey(host: string, session: string): string {
  return host.length + ':' + host + ':' + session;
}

function hex4(code: number): string {
  return HEX.charAt((code >> 12) & 15) + HEX.charAt((code >> 8) & 15) +
    HEX.charAt((code >> 4) & 15) + HEX.charAt(code & 15);
}

function encodeField(value: string): string {
  let out: string = '';
  let i: number = 0;
  while (i < value.length) {
    const code: number = value.charCodeAt(i);
    if (code === 0x25) {
      out += '%25';
    } else if (code < 0x20 || code === 0x7f) {
      out += '%' + HEX.charAt((code >> 4) & 15) + HEX.charAt(code & 15);
    } else if (code >= 0xD800 && code <= 0xDBFF) {
      if (i + 1 < value.length) {
        const next: number = value.charCodeAt(i + 1);
        if (next >= 0xDC00 && next <= 0xDFFF) {
          out += value.charAt(i) + value.charAt(i + 1);
          i += 2;
          continue;
        }
      }
      out += '%u' + hex4(code);
    } else if (code >= 0xDC00 && code <= 0xDFFF) {
      out += '%u' + hex4(code);
    } else {
      out += value.charAt(i);
    }
    i++;
  }
  return out;
}

function hexDigit(ch: string): number {
  const code: number = ch.charCodeAt(0);
  if (code >= 48 && code <= 57) return code - 48;
  if (code >= 65 && code <= 70) return code - 55;
  if (code >= 97 && code <= 102) return code - 87;
  return -1;
}

function decodeField(raw: string): string | undefined {
  let out: string = '';
  let i: number = 0;
  while (i < raw.length) {
    const code: number = raw.charCodeAt(i);
    if (code === 0x25) {
      if (i + 1 < raw.length && raw.charAt(i + 1) === 'u') {
        if (i + 5 >= raw.length) return undefined;
        let value: number = 0;
        for (let k: number = 2; k < 6; k++) {
          const digit: number = hexDigit(raw.charAt(i + k));
          if (digit < 0) return undefined;
          value = value * 16 + digit;
        }
        if (!((value >= 0xD800 && value <= 0xDBFF) || (value >= 0xDC00 && value <= 0xDFFF))) {
          return undefined;
        }
        out += String.fromCharCode(value);
        i += 6;
      } else {
        if (i + 2 >= raw.length) return undefined;
        const hi: number = hexDigit(raw.charAt(i + 1));
        const lo: number = hexDigit(raw.charAt(i + 2));
        if (hi < 0 || lo < 0) return undefined;
        const value: number = hi * 16 + lo;
        if (!(value === 0x25 || value < 0x20 || value === 0x7f)) return undefined;
        out += String.fromCharCode(value);
        i += 3;
      }
    } else if (code < 0x20 || code === 0x7f) {
      return undefined;
    } else {
      out += raw.charAt(i);
      i++;
    }
  }
  return encodeField(out) === raw ? out : undefined;
}

function parseInteger(raw: string): number | undefined {
  if (raw.length === 0 || raw.length > 16) return undefined;
  let index: number = 0;
  let negative: boolean = false;
  if (raw.charAt(0) === '-') {
    negative = true;
    index = 1;
    if (raw.length === 1) return undefined;
  }
  if (raw.charAt(index) === '0' && raw.length - index > 1) return undefined;
  let value: number = 0;
  while (index < raw.length) {
    const digit: number = hexDigit(raw.charAt(index));
    if (digit < 0 || digit > 9) return undefined;
    value = value * 10 + digit;
    if (!Number.isSafeInteger(value)) return undefined;
    index++;
  }
  if (negative && value === 0) return undefined;
  return negative ? -value : value;
}

function utf8Bytes(text: string): number {
  let total: number = 0;
  let i: number = 0;
  while (i < text.length) {
    const code: number = text.charCodeAt(i);
    if (code < 0x80) {
      total += 1;
    } else if (code < 0x800) {
      total += 2;
    } else if (code >= 0xD800 && code <= 0xDBFF && i + 1 < text.length) {
      const next: number = text.charCodeAt(i + 1);
      if (next >= 0xDC00 && next <= 0xDFFF) {
        total += 4;
        i += 2;
        continue;
      }
      total += 3;
    } else {
      total += 3;
    }
    i++;
  }
  return total;
}

function normalizeCaret(value: number, length: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < -1) return -1;
  if (value > length) return length;
  return value;
}

function encodeLine(record: StoredDraftRecord): string {
  return encodeField(record.host) + '\t' + encodeField(record.session) + '\t' +
    String(record.caret) + '\t' + (record.attachmentCount ? '1:' + record.attachmentCount : record.needsAttachments ? '1' : '0') + '\t' +
    String(record.updatedAt) + '\t' + encodeField(record.text);
}

function recordLine(record: StoredDraftRecord): string {
  if (record.line.length === 0) {
    record.line = encodeLine(record);
  }
  return record.line;
}

function recordLineBytes(record: StoredDraftRecord): number {
  if (record.lineBytes <= 0) {
    record.lineBytes = utf8Bytes(recordLine(record)) + 1;
  }
  return record.lineBytes;
}

function parseLine(line: string, now: number): StoredDraftRecord | undefined {
  const parts: string[] = line.split('\t');
  if (parts.length !== 6) return undefined;
  const host: string | undefined = decodeField(parts[0]);
  const session: string | undefined = decodeField(parts[1]);
  const text: string | undefined = decodeField(parts[5]);
  if (host === undefined || session === undefined || text === undefined) return undefined;
  const caret: number | undefined = parseInteger(parts[2]);
  const stamp: number | undefined = parseInteger(parts[4]);
  if (caret === undefined || stamp === undefined || stamp <= 0) return undefined;
  if (caret < -1 || caret > text.length) return undefined;
  // Old flags keep their original meaning. A counted flag carries no file identifiers.
  let count: number | undefined = undefined;
  if (parts[3] !== '0' && parts[3] !== '1') {
    if (!/^1:[1-9]\d{0,5}$/.test(parts[3])) return undefined;
    count = Number(parts[3].slice(2));
    if (count < 2) return undefined;
  }
  if (stamp > now + 5 * 60 * 1000) return undefined;
  let updatedAt: number = stamp;
  if (updatedAt > now) updatedAt = now;
  if (now - updatedAt > EXPIRE_MS) return undefined;
  const record: StoredDraftRecord = {
    host: host,
    session: session,
    text: text,
    caret: caret,
    needsAttachments: parts[3] !== '0',
    attachmentCount: count,
    updatedAt: updatedAt,
    line: stamp === updatedAt ? line : '',
    lineBytes: 0,
  };
  return record;
}

function parseCache(content: string, now: number): StoredDraftRecord[] {
  if (content.length === 0 || content.indexOf(FORMAT_HEADER + '\n') !== 0) return [];
  const lines: string[] = content.split('\n');
  if (lines.length === 0 || lines[0] !== FORMAT_HEADER) return [];
  const seen: Map<string, StoredDraftRecord> = new Map<string, StoredDraftRecord>();
  for (let i: number = 1; i < lines.length; i++) {
    const line: string = lines[i];
    if (line.length === 0) continue;
    const record: StoredDraftRecord | undefined = parseLine(line, now);
    if (record === undefined) continue;
    const key: string = draftKey(record.host, record.session);
    const existing: StoredDraftRecord | undefined = seen.get(key);
    if (existing === undefined || record.updatedAt >= existing.updatedAt) {
      seen.set(key, record);
    }
  }
  const list: StoredDraftRecord[] = [];
  seen.forEach((record: StoredDraftRecord): void => { list.push(record); });
  list.sort((a: StoredDraftRecord, b: StoredDraftRecord): number => {
    if (a.updatedAt !== b.updatedAt) return a.updatedAt > b.updatedAt ? -1 : 1;
    const ka: string = draftKey(a.host, a.session);
    const kb: string = draftKey(b.host, b.session);
    if (ka === kb) return 0;
    return ka < kb ? -1 : 1;
  });
  return list.length > MAX_ENTRIES ? list.slice(0, MAX_ENTRIES) : list;
}

export class MobileDraftStore {
  private entries: Map<string, StoredDraftRecord> = new Map<string, StoredDraftRecord>();
  private touched: Set<string> = new Set<string>();
  private waiters: Array<() => void> = [];
  private openPromise: Promise<void> | undefined = undefined;
  private opened: boolean = false;
  private disabled: boolean = false;
  private pumping: boolean = false;
  private urgentOnOpen: boolean = false;
  private revision: number = 0;
  private persistedRevision: number = 0;
  private timerId: number = -1;
  private filePath: string = '';
  private totalChars: number = 0;
  private syncedVersion: number = 0;
  private instanceId: number = 0;
  private tmpSequence: number = 0;
  private tmpNonce: string = '';

  private cacheName: string = CACHE_FILE_NAME;

  constructor() {}

  // Keep ordinary composer drafts and question progress in separate files and eviction queues.
  static forQuestions(): MobileDraftStore {
    const store = new MobileDraftStore();
    store.cacheName = 'dshm-question-progress-v1.cache';
    return store;
  }

  async open(cacheDir: string): Promise<void> {
    if (this.openPromise !== undefined) {
      await this.openPromise;
      return;
    }
    this.openPromise = this.doOpen(cacheDir);
    await this.openPromise;
  }

  read(host: string, session: string): SavedMobileDraft | undefined {
    const key: string = draftKey(host, session);
    const record: StoredDraftRecord | undefined = this.entries.get(key);
    if (record === undefined) return undefined;
    if (Date.now() - record.updatedAt > EXPIRE_MS) {
      this.entries.delete(key);
      this.totalChars -= record.text.length;
      if (this.totalChars < 0) this.totalChars = 0;
      return undefined;
    }
    const copy: SavedMobileDraft = {
      host: record.host,
      session: record.session,
      text: record.text,
      caret: record.caret,
      needsAttachments: record.needsAttachments,
    };
    if (record.attachmentCount !== undefined) { copy.attachmentCount = record.attachmentCount; }
    return copy;
  }

  put(row: SavedMobileDraft): void {
    if (row === undefined || row === null || typeof row.host !== 'string' ||
      typeof row.session !== 'string' || typeof row.text !== 'string') {
      return;
    }
    const host: string = row.host;
    const session: string = row.session;
    const text: string = row.text;
    const needs: boolean = row.needsAttachments === true;
    const count = needs && row.attachmentCount !== undefined && Number.isSafeInteger(row.attachmentCount) &&
      row.attachmentCount > 1 && row.attachmentCount <= 999999 ? row.attachmentCount : undefined;
    const key: string = draftKey(host, session);
    if (text.length === 0 && !needs) {
      const existed: boolean = this.entries.has(key);
      const old: StoredDraftRecord | undefined = this.entries.get(key);
      this.entries.delete(key);
      if (old !== undefined) {
        this.totalChars -= old.text.length;
        if (this.totalChars < 0) this.totalChars = 0;
      }
      if (this.opened && !existed) return;
      this.touched.add(key);
      this.revision++;
      if (!this.opened) this.urgentOnOpen = true;
      this.schedule(0);
      return;
    }
    const caret: number = normalizeCaret(row.caret, text.length);
    if (text.length > MAX_TEXT_CHARS) {
      const existed: boolean = this.entries.has(key);
      const old: StoredDraftRecord | undefined = this.entries.get(key);
      this.entries.delete(key);
      if (old !== undefined) {
        this.totalChars -= old.text.length;
        if (this.totalChars < 0) this.totalChars = 0;
      }
      if (this.opened && !existed) return;
      this.touched.add(key);
      this.revision++;
      if (!this.opened) this.urgentOnOpen = true;
      this.schedule(0);
      return;
    }
    if (this.opened) {
      const existing: StoredDraftRecord | undefined = this.entries.get(key);
      if (existing !== undefined) {
        if (Date.now() - existing.updatedAt > EXPIRE_MS) {
          this.entries.delete(key);
          this.totalChars -= existing.text.length;
          if (this.totalChars < 0) this.totalChars = 0;
        } else if (existing.caret === caret && existing.needsAttachments === needs && existing.attachmentCount === count &&
          existing.text === text) {
          return;
        }
      }
    }
    const previous: StoredDraftRecord | undefined = this.entries.get(key);
    if (previous !== undefined) {
      this.totalChars -= previous.text.length;
      if (this.totalChars < 0) this.totalChars = 0;
    }
    const record: StoredDraftRecord = {
      host: host,
      session: session,
      text: text,
      caret: caret,
      needsAttachments: needs,
      attachmentCount: count,
      updatedAt: Date.now(),
      line: '',
      lineBytes: 0,
    };
    this.entries.set(key, record);
    this.totalChars += text.length;
    this.touched.add(key);
    this.trimMemory(key);
    this.revision++;
    this.schedule(DEBOUNCE_MS);
  }

  async flush(): Promise<void> {
    if (this.timerId >= 0) {
      clearTimeout(this.timerId);
      this.timerId = -1;
    }
    const opening: Promise<void> | undefined = this.openPromise;
    if (opening !== undefined && !this.opened) {
      try {
        await opening;
      } catch (err) { /* open 内部已降级，不拒绝调用方 */ }
    }
    if (!this.opened) return;
    await this.requestPump();
  }

  private async doOpen(cacheDir: string): Promise<void> {
    try {
      if (typeof cacheDir !== 'string' || cacheDir.length === 0 || cacheDir.indexOf('\u0000') >= 0) {
        this.disabled = true;
      } else {
        let dir: string = cacheDir;
        while (dir.length > 1 && dir.charAt(dir.length - 1) === '/') {
          dir = dir.substring(0, dir.length - 1);
        }
        this.filePath = dir + (dir === '/' ? '' : '/') + this.cacheName;
        if (this.instanceId === 0) {
          storeSequence++;
          this.instanceId = storeSequence;
          this.tmpNonce = Date.now().toString(36) + '-' +
            Math.floor(Math.random() * 0x7fffffff).toString(36);
        }
        const baseVersion: number = getFileVersion(this.filePath);
        const loadedOption: StoredDraftRecord[] | undefined = await this.loadRecords();
        const loaded: StoredDraftRecord[] = loadedOption === undefined ? [] : loadedOption;
        const merged: Map<string, StoredDraftRecord> = new Map<string, StoredDraftRecord>();
        this.entries.forEach((record: StoredDraftRecord, key: string): void => {
          merged.set(key, record);
        });
        for (let i: number = 0; i < loaded.length; i++) {
          const record: StoredDraftRecord = loaded[i];
          const key: string = draftKey(record.host, record.session);
          if (this.touched.has(key) || merged.has(key)) continue;
          merged.set(key, record);
        }
        this.entries = this.trimMap(merged);
        this.syncedVersion = baseVersion;
      }
    } catch (err) {
      this.disabled = true;
    }
    if (this.disabled) {
      this.entries = this.trimMap(this.entries);
    }
    this.opened = true;
    const urgent: boolean = this.urgentOnOpen;
    this.urgentOnOpen = false;
    if (this.revision > this.persistedRevision) {
      this.schedule(urgent ? 0 : DEBOUNCE_MS);
    }
  }

  private trimMap(source: Map<string, StoredDraftRecord>): Map<string, StoredDraftRecord> {
    const list: StoredDraftRecord[] = [];
    source.forEach((record: StoredDraftRecord): void => { list.push(record); });
    list.sort((a: StoredDraftRecord, b: StoredDraftRecord): number => {
      if (a.updatedAt !== b.updatedAt) return a.updatedAt > b.updatedAt ? -1 : 1;
      const ka: string = draftKey(a.host, a.session);
      const kb: string = draftKey(b.host, b.session);
      if (ka === kb) return 0;
      return ka < kb ? -1 : 1;
    });
    const kept: Map<string, StoredDraftRecord> = new Map<string, StoredDraftRecord>();
    let total: number = 0;
    for (let i: number = 0; i < list.length; i++) {
      const record: StoredDraftRecord = list[i];
      if (kept.size >= MAX_ENTRIES) continue;
      if (record.text.length > MAX_TEXT_CHARS || total + record.text.length > MAX_TOTAL_BYTES) continue;
      kept.set(draftKey(record.host, record.session), record);
      total += record.text.length;
    }
    source.forEach((record: StoredDraftRecord, key: string): void => {
      if (!kept.has(key)) this.touched.add(key);
    });
    this.totalChars = total;
    return kept;
  }

  private trimMemory(keepKey: string): void {
    const now: number = Date.now();
    const expired: string[] = [];
    this.entries.forEach((record: StoredDraftRecord, key: string): void => {
      if (now - record.updatedAt > EXPIRE_MS) expired.push(key);
    });
    for (let i: number = 0; i < expired.length; i++) {
      const key: string = expired[i];
      const old: StoredDraftRecord | undefined = this.entries.get(key);
      if (old !== undefined) {
        this.totalChars -= old.text.length;
        if (this.totalChars < 0) this.totalChars = 0;
      }
      this.entries.delete(key);
      this.touched.add(key);
    }
    while (this.entries.size > MAX_ENTRIES || this.totalChars > MAX_TOTAL_BYTES) {
      const byCount: boolean = this.entries.size > MAX_ENTRIES;
      let victimKey: string = '';
      let bestAt: number = Number.MAX_SAFE_INTEGER;
      let bestSize: number = -1;
      this.entries.forEach((record: StoredDraftRecord, key: string): void => {
        if (key === keepKey) return;
        if (byCount) {
          if (record.updatedAt < bestAt) {
            bestAt = record.updatedAt;
            victimKey = key;
          }
        } else if (record.text.length > bestSize ||
          (record.text.length === bestSize && record.updatedAt < bestAt)) {
          bestSize = record.text.length;
          bestAt = record.updatedAt;
          victimKey = key;
        }
      });
      if (victimKey.length === 0) return;
      const victim: StoredDraftRecord | undefined = this.entries.get(victimKey);
      if (victim !== undefined) {
        this.totalChars -= victim.text.length;
        if (this.totalChars < 0) this.totalChars = 0;
      }
      this.entries.delete(victimKey);
      this.touched.add(victimKey);
    }
  }

  private async loadRecords(): Promise<StoredDraftRecord[] | undefined> {
    const now: number = Date.now();
    let file: fs.File | undefined = undefined;
    try {
      file = await fs.open(this.filePath, fs.OpenMode.READ_ONLY);
      const info: fs.Stat = await fs.stat(file.fd);
      const size: number = Number(info.size);
      if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_TOTAL_BYTES) return undefined;
      const target: Uint8Array = new Uint8Array(size);
      let offset: number = 0;
      while (offset < size) {
        const remaining: number = size - offset;
        const chunk: ArrayBuffer = new ArrayBuffer(remaining);
        const count: number = await fs.read(file.fd, chunk);
        if (!Number.isSafeInteger(count) || count <= 0 || count > remaining) return undefined;
        target.set(new Uint8Array(chunk, 0, count), offset);
        offset += count;
      }
      const text: string = util.TextDecoder.create('utf-8').decodeToString(target);
      return parseCache(text, now);
    } catch (err) {
      return undefined;
    } finally {
      if (file !== undefined) {
        try {
          await fs.close(file);
        } catch (err) { /* 读句柄关闭失败不影响降级 */ }
      }
    }
  }

  private schedule(delay: number): void {
    if (this.timerId >= 0) {
      clearTimeout(this.timerId);
      this.timerId = -1;
    }
    if (!this.opened) return;
    if (this.disabled) return;
    this.timerId = setTimeout((): void => {
      this.timerId = -1;
      this.flush();
    }, delay);
  }

  private requestPump(): Promise<void> {
    if (this.disabled) {
      if (!this.pumping) this.persistedRevision = this.revision;
      return Promise.resolve();
    }
    const promise: Promise<void> = new Promise<void>((resolve: () => void): void => {
      this.waiters.push(resolve);
    });
    if (!this.pumping) {
      this.runPump();
    }
    return promise;
  }

  private async runPump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (this.opened && this.revision > this.persistedRevision) {
        if (this.disabled || this.filePath.length === 0) {
          this.persistedRevision = this.revision;
          break;
        }
        const rev: number = this.revision;
        const ok: boolean = await this.persistSnapshot();
        if (!ok) break;
        this.persistedRevision = rev;
        if (this.revision === rev) {
          this.touched.clear();
        }
      }
    } catch (err) {
      /* 写盘失败保留内存态，等待下一次编辑或显式 flush 重试 */
    }
    this.pumping = false;
    const pending: Array<() => void> = this.waiters;
    this.waiters = [];
    for (let i: number = 0; i < pending.length; i++) {
      pending[i]();
    }
  }

  private async persistSnapshot(): Promise<boolean> {
    if (this.filePath.length === 0) return false;
    return withFileLock(this.filePath, async (): Promise<boolean> => {
      const version: number = getFileVersion(this.filePath);
      let diskRecords: StoredDraftRecord[] | undefined = undefined;
      if (version !== this.syncedVersion) {
        diskRecords = await this.loadRecords();
        if (diskRecords === undefined) return false;
      }
      const content: string = this.serializeEntries(diskRecords);
      const ok: boolean = await this.writeAtomic(content);
      if (ok) {
        const nextVersion: number = version + 1;
        FILE_VERSIONS.set(this.filePath, nextVersion);
        // A merge includes other writers' rows that are absent from our in-memory map.
        // Keep merging on later writes until a fresh instance loads a complete snapshot.
        if (diskRecords === undefined) { this.syncedVersion = nextVersion; }
      }
      return ok;
    });
  }

  private serializeEntries(diskRecords: StoredDraftRecord[] | undefined): string {
    const now: number = Date.now();
    const selected: Map<string, StoredDraftRecord> = new Map<string, StoredDraftRecord>();
    if (diskRecords === undefined) {
      this.entries.forEach((record: StoredDraftRecord, key: string): void => {
        if (now - record.updatedAt > EXPIRE_MS) return;
        selected.set(key, record);
      });
    } else {
      for (let i: number = 0; i < diskRecords.length; i++) {
        const record: StoredDraftRecord = diskRecords[i];
        if (now - record.updatedAt > EXPIRE_MS) continue;
        selected.set(draftKey(record.host, record.session), record);
      }
      this.touched.forEach((key: string): void => {
        const local: StoredDraftRecord | undefined = this.entries.get(key);
        if (local === undefined || now - local.updatedAt > EXPIRE_MS) {
          selected.delete(key);
        } else {
          selected.set(key, local);
        }
      });
    }
    const list: StoredDraftRecord[] = [];
    selected.forEach((record: StoredDraftRecord): void => { list.push(record); });
    list.sort((a: StoredDraftRecord, b: StoredDraftRecord): number => {
      if (a.updatedAt !== b.updatedAt) return a.updatedAt > b.updatedAt ? -1 : 1;
      const ka: string = draftKey(a.host, a.session);
      const kb: string = draftKey(b.host, b.session);
      if (ka === kb) return 0;
      return ka < kb ? -1 : 1;
    });
    const lines: string[] = [FORMAT_HEADER];
    let total: number = utf8Bytes(FORMAT_HEADER) + 1;
    let count: number = 0;
    for (let i: number = 0; i < list.length && count < MAX_ENTRIES; i++) {
      const record: StoredDraftRecord = list[i];
      const line: string = recordLine(record);
      const size: number = recordLineBytes(record);
      if (size > MAX_TOTAL_BYTES || total + size > MAX_TOTAL_BYTES) continue;
      lines.push(line);
      total += size;
      count++;
    }
    return lines.join('\n') + '\n';
  }

  private nextTmpPath(): string {
    this.tmpSequence++;
    return this.filePath + TMP_SUFFIX + this.tmpNonce + '-' + String(this.instanceId) +
      '-' + String(this.tmpSequence);
  }

  private async writeAtomic(content: string): Promise<boolean> {
    if (this.filePath.length === 0) return false;
    const tmpPath: string = this.nextTmpPath();
    let file: fs.File | undefined = undefined;
    let committed: boolean = false;
    try {
      const encoded: Uint8Array = new util.TextEncoder().encodeInto(content);
      const buffer: ArrayBuffer = new ArrayBuffer(encoded.byteLength);
      new Uint8Array(buffer).set(encoded);
      file = await fs.open(tmpPath, fs.OpenMode.WRITE_ONLY | fs.OpenMode.CREATE | fs.OpenMode.TRUNC);
      const written: number = await fs.write(file.fd, buffer);
      if (written !== encoded.byteLength) return false;
      await fs.fsync(file.fd);
      const info: fs.Stat = await fs.stat(file.fd);
      if (Number(info.size) !== encoded.byteLength) return false;
      await fs.close(file);
      file = undefined;
      await fs.rename(tmpPath, this.filePath);
      committed = true;
      return true;
    } catch (err) {
      return false;
    } finally {
      if (file !== undefined) {
        try {
          await fs.close(file);
        } catch (err) { /* 关闭失败不覆盖写盘结果 */ }
      }
      if (!committed) {
        try {
          await fs.unlink(tmpPath);
        } catch (err) { /* 临时文件清理失败仅影响本次唯一临时文件 */ }
      }
    }
  }
}