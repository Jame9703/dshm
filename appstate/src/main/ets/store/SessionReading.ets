/**
 * 手机端会话已读状态投影（对齐 .52 dsh-client-ui-session-status）。
 * 只接收 Host 通过 sessionStatus/follow 推送的整条记录，不从请求回执推断状态。
 */
import { getArray, getBoolean, getNumber, getRecord, getString } from 'connection';

/** dshcompat Endpoints 已登记；上层不直接拼写上游参数细节。 */
export const SESSION_READING_FOLLOW_ENDPOINT: string = 'sessionStatus/follow';
export const SESSION_READING_MARK_ENDPOINT: string = 'sessionStatus/mark';

/** 单个会话的已读投影。unread = 显式提醒或存在未读的已完成轮次。 */
export interface SessionReadingRow {
  sessionId: string;
  completedTurn: number;
  readTurn: number;
  manualUnread: boolean;
  failed: boolean;
  unread: boolean;
}

function safeTurn(source: Object, key: string): number | undefined {
  const value: number | undefined = getNumber(source, key);
  if (value === undefined || !Number.isSafeInteger(value) || value < 0) {
    return undefined;
  }
  return value;
}

function validSessionId(value: string): boolean {
  if (value.length === 0 || value.length > 512) {
    return false;
  }
  for (let i: number = 0; i < value.length; i++) {
    const code: number = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      return false;
    }
  }
  return true;
}

function readRow(raw: Object): SessionReadingRow | undefined {
  const sessionId: string | undefined = getString(raw, 'sessionId');
  const completedTurn: number | undefined = safeTurn(raw, 'completedTurn');
  const readTurn: number | undefined = safeTurn(raw, 'readTurn');
  const manualUnread: boolean | undefined = getBoolean(raw, 'manualUnread');
  const failed: boolean | undefined = getBoolean(raw, 'failed');
  if (sessionId === undefined || !validSessionId(sessionId) || completedTurn === undefined
    || readTurn === undefined || manualUnread === undefined || failed === undefined) {
    return undefined;
  }
  return {
    sessionId: sessionId,
    completedTurn: completedTurn,
    readTurn: readTurn,
    manualUnread: manualUnread,
    failed: failed,
    unread: manualUnread || completedTurn > readTurn
  };
}

/** Host 已读记录的内存投影；baseline 整表替换，changed 仅在就绪后按会话替换。 */
export class SessionReadingModel {
  private records: Map<string, SessionReadingRow> = new Map<string, SessionReadingRow>();
  ready: boolean = false;

  /** 切主机时丢弃全部记录与就绪状态。 */
  reset(): void {
    this.records = new Map<string, SessionReadingRow>();
    this.ready = false;
  }

  /** 载体断开时保留最后一次记录，但禁止写操作直到新的 baseline。 */
  disconnect(): void {
    this.ready = false;
  }

  row(id: string): SessionReadingRow | undefined {
    return this.records.get(id);
  }

  rowsSnapshot(): Map<string, SessionReadingRow> {
    const copy: Map<string, SessionReadingRow> = new Map<string, SessionReadingRow>();
    this.records.forEach((value: SessionReadingRow, key: string): void => {
      copy.set(key, {
        sessionId: value.sessionId,
        completedTurn: value.completedTurn,
        readTurn: value.readTurn,
        manualUnread: value.manualUnread,
        failed: value.failed,
        unread: value.unread
      });
    });
    return copy;
  }

  /**
   * 消费一帧 follow。baseline 必须完整且无重复；changed 在 baseline 之前或字段畸形时丢弃，
   * 不修改现有记录与就绪状态。
   */
  applyFrame(frame: Object): boolean {
    const type: string = getString(frame, 'type') ?? '';
    if (type === 'baseline') {
      const rawItems: Object[] | undefined = getArray(frame, 'items');
      if (rawItems === undefined) {
        return false;
      }
      const next: Map<string, SessionReadingRow> = new Map<string, SessionReadingRow>();
      for (let i: number = 0; i < rawItems.length; i++) {
        const row: SessionReadingRow | undefined = readRow(rawItems[i]);
        if (row === undefined || next.has(row.sessionId)) {
          return false;
        }
        next.set(row.sessionId, row);
      }
      this.records = next;
      this.ready = true;
      return true;
    }
    if (type === 'changed') {
      if (!this.ready) {
        return false;
      }
      const state: Object | undefined = getRecord(frame, 'state');
      if (state === undefined) {
        return false;
      }
      const row: SessionReadingRow | undefined = readRow(state);
      if (row === undefined) {
        return false;
      }
      this.records.set(row.sessionId, row);
      return true;
    }
    return false;
  }
}