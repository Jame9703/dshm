/**
 * 本机手动终端未确认关闭的三项记录：host、session、UUID。仅用于同主机同会话的显式重试。
 * 持久化使用沙箱 preferences，畸形或超限数据安全丢弃；不保存输出、命令、标题或凭证。
 */
import { preferences } from '@kit.ArkData';
import { common } from '@kit.AbilityKit';

interface CleanupEntry {
  host: string;
  session: string;
  id: string;
}

interface CleanupRecord {
  host?: Object | null;
  session?: Object | null;
  id?: Object | null;
}

const STORE_NAME: string = 'dshm_mobile_terminal_cleanup';
const STORE_KEY: string = 'pending';
const MAX_ENTRIES: number = 64;
const MAX_FIELD: number = 256;
const MAX_JSON: number = 64 * 1024;
const ID_PATTERN: RegExp = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/;
const CONTROL_PATTERN: RegExp = /[\x00-\x1f\x7f]/;

function validEntry(host: string, session: string, id: string): boolean {
  return typeof host === 'string' && typeof session === 'string' && typeof id === 'string' &&
    host.length <= MAX_FIELD && !CONTROL_PATTERN.test(host) &&
    session.length > 0 && session.length <= MAX_FIELD && !CONTROL_PATTERN.test(session) &&
    ID_PATTERN.test(id);
}

function textField(value: Object | null | undefined): string | undefined {
  if (typeof value === 'string') { return value; }
  return undefined;
}

function entryKey(host: string, session: string, id: string): string {
  return JSON.stringify([host, session, id]);
}

function groupKey(host: string, session: string): string {
  return JSON.stringify([host, session]);
}

export class MobileTerminalCleanup {
  private readonly entries: Map<string, CleanupEntry> = new Map<string, CleanupEntry>();
  private readonly inflight: Map<string, number> = new Map<string, number>();
  private readonly retryRuns: Map<string, Promise<void>> = new Map<string, Promise<void>>();
  private readonly listeners: Set<() => void> = new Set<() => void>();
  private store: preferences.Preferences | undefined = undefined;
  private opened: boolean = false;
  private sequence: number = 0;

  open(context: common.Context): void {
    if (this.opened) { return; }
    try {
      const store: preferences.Preferences = preferences.getPreferencesSync(context, { name: STORE_NAME });
      this.store = store;
      this.opened = true;
      try {
        const raw: string | undefined = textField(store.getSync(STORE_KEY, '[]'));
        if (raw !== undefined && raw.length <= MAX_JSON) { this.load(raw); }
      } catch (_readError) { /* 读取失败保持内存态。 */ }
    } catch (_openError) { /* 无持久化时仍可重试内存记录。 */ }
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    let active: boolean = true;
    return (): void => {
      if (!active) { return; }
      active = false;
      this.listeners.delete(fn);
    };
  }

  count(host: string, session: string): number {
    let total: number = 0;
    this.entries.forEach((entry: CleanupEntry): void => {
      if (entry.host !== host || entry.session !== session) { return; }
      if (!this.inflight.has(entryKey(entry.host, entry.session, entry.id))) { total++; }
    });
    return total;
  }

  begin(host: string, session: string, id: string): void {
    if (!validEntry(host, session, id)) { return; }
    const key: string = entryKey(host, session, id);
    const known: boolean = this.entries.has(key);
    if (!known && this.entries.size >= MAX_ENTRIES) { return; }
    if (!known) {
      this.entries.set(key, { host: host, session: session, id: id });
    }
    const wasInflight: boolean = this.inflight.has(key);
    this.inflight.set(key, ++this.sequence);
    if (!known) { this.persist(); }
    if (!known || !wasInflight) { this.emit(); }
  }

  finish(host: string, session: string, id: string, done: boolean): void {
    if (!validEntry(host, session, id)) { return; }
    this.complete(host, session, id, done === true, 0);
  }

  async retry(host: string, session: string, send: (id: string) => Promise<boolean>): Promise<void> {
    if (typeof host !== 'string' || typeof session !== 'string') { return; }
    const group: string = groupKey(host, session);
    const active: Promise<void> | undefined = this.retryRuns.get(group);
    if (active !== undefined) { return active; }
    const task: Promise<void> = this.runRetry(host, session, send);
    this.retryRuns.set(group, task);
    task.then((): void => {
      if (this.retryRuns.get(group) === task) { this.retryRuns.delete(group); }
    }, (_err: Object): void => {
      if (this.retryRuns.get(group) === task) { this.retryRuns.delete(group); }
    });
    return task;
  }

  private async runRetry(host: string, session: string, send: (id: string) => Promise<boolean>): Promise<void> {
    const pending: string[] = [];
    this.entries.forEach((entry: CleanupEntry): void => {
      if (entry.host !== host || entry.session !== session) { return; }
      if (!this.inflight.has(entryKey(entry.host, entry.session, entry.id))) {
        pending.push(entry.id);
      }
    });
    for (let i: number = 0; i < pending.length; i++) {
      const id: string = pending[i];
      const key: string = entryKey(host, session, id);
      if (!this.entries.has(key) || this.inflight.has(key)) { continue; }
      const token: number = ++this.sequence;
      this.inflight.set(key, token);
      this.emit();
      let done: boolean = false;
      try {
        done = (await send(id)) === true;
      } catch (_sendError) {
        done = false;
      }
      // 只接受仍在途且令牌一致的晚到结果，避免误删重开后新登记的同 id 记录。
      this.complete(host, session, id, done, token);
    }
  }

  private complete(host: string, session: string, id: string, done: boolean, token: number): void {
    const key: string = entryKey(host, session, id);
    const current: number | undefined = this.inflight.get(key);
    if (token !== 0 && current !== token) { return; }
    let changed: boolean = false;
    if (done) {
      if (this.entries.delete(key)) {
        changed = true;
        this.persist();
      }
      if (this.inflight.delete(key)) { changed = true; }
    } else if (current !== undefined && this.inflight.delete(key)) {
      changed = true;
    }
    if (changed) { this.emit(); }
  }

  private persist(): void {
    const store: preferences.Preferences | undefined = this.store;
    if (store === undefined) { return; }
    try {
      const list: CleanupEntry[] = [];
      this.entries.forEach((entry: CleanupEntry): void => {
        list.push({ host: entry.host, session: entry.session, id: entry.id });
      });
      const json: string = JSON.stringify(list);
      if (json.length > MAX_JSON) { return; }
      store.putSync(STORE_KEY, json);
      store.flush().catch((_err: Object): void => {});
    } catch (_err) { /* 保留内存态，下一次变更重试落盘。 */ }
  }

  private load(raw: string): void {
    let list: Array<CleanupRecord | null> = [];
    try {
      const parsed: Array<CleanupRecord | null> = JSON.parse(raw);
      if (Array.isArray(parsed)) { list = parsed; }
    } catch (_parseError) {
      return;
    }
    if (list.length > MAX_ENTRIES) { return; }
    for (let i: number = 0; i < list.length; i++) {
      const item: CleanupRecord | null = list[i];
      if (item === null || typeof item !== 'object' || Array.isArray(item)) { continue; }
      const host: string | undefined = textField(item.host);
      const session: string | undefined = textField(item.session);
      const id: string | undefined = textField(item.id);
      if (host === undefined || session === undefined || id === undefined) { continue; }
      if (!validEntry(host, session, id)) { continue; }
      const key: string = entryKey(host, session, id);
      if (this.entries.has(key)) { continue; }
      this.entries.set(key, { host: host, session: session, id: id });
    }
  }

  private emit(): void {
    if (this.listeners.size === 0) { return; }
    const snapshot: Array<() => void> = [];
    this.listeners.forEach((listener: () => void): void => { snapshot.push(listener); });
    for (let i: number = 0; i < snapshot.length; i++) {
      try {
        snapshot[i]();
      } catch (_err) { /* 单个监听器失败不影响其他监听器。 */ }
    }
  }
}

export const terminalCleanup: MobileTerminalCleanup = new MobileTerminalCleanup();
