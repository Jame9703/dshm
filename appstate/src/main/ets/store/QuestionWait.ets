/** .52 前台提问的两类等待。只在卡片可见期间占用业务流，绝不从模型入参猜测时限。 */
import type { Connection, StreamSink } from 'connection';
import { getBoolean, getNumber } from 'connection';
import {
  argsFor,
  USER_QUESTIONS_ATTACH_WAIT_ENDPOINT,
  USER_QUESTIONS_HOLD_TIMEOUT_ENDPOINT,
  USER_QUESTIONS_WATCH_TIMEOUT_ENDPOINT
} from 'dshcompat';

interface WaitArgs {
  agentId: string;
  callId?: string;
  id?: string;
}

export class QuestionWait {
  private conn: Connection;
  private args: WaitArgs;
  private current: () => boolean;
  private update: (state: string, seconds: number) => void;
  private expire: () => Promise<void>;
  private close?: () => void;
  private timer: number = -1;
  private deadline: number = 0;
  private pausedMs: number = 0;
  private opened: boolean = false;
  private expired: boolean = false;
  private stopped: boolean = false;
  private focused: boolean = false;
  private waiting: boolean = false;
  private holding: boolean = false;

  constructor(conn: Connection, agentId: string, callId: string | undefined, timeoutId: string | undefined,
    current: () => boolean, update: (state: string, seconds: number) => void, expire: () => Promise<void>) {
    this.conn = conn;
    this.args = { agentId: agentId };
    if (callId) { this.args.callId = callId; }
    else { this.args.id = timeoutId; }
    this.current = current;
    this.update = update;
    this.expire = expire;
  }

  start(): void {
    if (this.stopped || this.close !== undefined || !this.current()) { return; }
    const endpoint: string = this.args.callId ? USER_QUESTIONS_ATTACH_WAIT_ENDPOINT : USER_QUESTIONS_WATCH_TIMEOUT_ENDPOINT;
    const args: Object | undefined = argsFor(endpoint, this.args);
    if (args === undefined) { return; }
    const sink: StreamSink = {
      onItem: (frame: Object): void => this.receive(frame),
      onEnd: (): void => this.finish(''),
      onError: (): void => this.finish('')
    };
    // 首帧丢失时释放 claim，交回 Host 自身的时限，不凭本地超时发业务应答。
    this.timer = setTimeout((): void => this.finish(''), 10000);
    const close = this.conn.openStream(endpoint, args, sink);
    if (close === undefined) { this.dispose(); }
    else if (this.stopped) { close(); }
    else { this.close = close; }
  }

  private receive(frame: Object): void {
    if (this.stopped) { return; }
    if (!this.current()) { this.dispose(); return; }
    if (!this.args.callId && getBoolean(frame, 'held') === true) {
      this.finish('held');
      return;
    }
    const ms = getNumber(frame, 'remainingMs');
    if (this.opened || ms === undefined || !Number.isInteger(ms) || ms < 0 || ms > 2147483647) {
      this.finish('');
      return;
    }
    this.opened = true;
    this.deadline = Date.now() + ms;
    this.pausedMs = ms;
    this.tick();
  }

  private clearTimer(): void {
    if (this.timer >= 0) {
      clearTimeout(this.timer);
      this.timer = -1;
    }
  }

  private tick(): void {
    this.clearTimer();
    if (this.stopped) { return; }
    if (!this.current()) { this.dispose(); return; }
    if (this.waiting || this.focused) {
      this.update(this.waiting ? 'waiting' : 'focused', Math.ceil(this.pausedMs / 1000));
      return;
    }
    const ms: number = Math.max(0, this.deadline - Date.now());
    if (ms === 0) {
      this.expired = true;
      this.update('expired', 0);
      // timeout.id 的超时由 Host 处理，绝不能替用户构造审批结果。
      if (this.args.callId) { this.timeOut(); }
      return;
    }
    this.update(this.args.callId ? 'counting' : 'rejecting', Math.ceil(ms / 1000));
    this.timer = setTimeout((): void => this.tick(), Math.min(1000, ms));
  }

  private async timeOut(): Promise<void> {
    try {
      await this.expire();
    } finally {
      // 若 RPC 失败，关闭最后一个 claim 后 Host 会按原 deadline 接管。
      this.finish('');
    }
  }

  /** 输入框仅获焦时暂时暂停，失焦后按剩余时间继续。 */
  focus(active: boolean): void {
    if (!this.args.callId || this.expired || this.stopped || this.waiting || this.focused === active) { return; }
    this.focused = active;
    if (!this.opened) { return; }
    if (active) { this.pausedMs = Math.max(0, this.deadline - Date.now()); }
    else { this.deadline = Date.now() + this.pausedMs; }
    this.tick();
  }

  /** “慢慢回答”和实际编辑均保留当前 claim，直到作答或离开前台。 */
  takeTime(): void {
    if (!this.args.callId || this.expired || this.stopped || this.waiting) { return; }
    this.waiting = true;
    if (this.opened) { this.tick(); }
  }

  /** 限时审批只有 Host 明确确认 hold 后才能停表，不得自动重试授权类请求。 */
  async holdTimeout(): Promise<void> {
    if (!this.args.id || this.expired || this.stopped || this.holding || !this.current()) { return; }
    const args = argsFor(USER_QUESTIONS_HOLD_TIMEOUT_ENDPOINT, this.args);
    if (args === undefined) { return; }
    this.holding = true;
    try {
      const result = await this.conn.call(USER_QUESTIONS_HOLD_TIMEOUT_ENDPOINT, args, { allowAuthRetry: false });
      if (result.ok && result.value === true) { this.finish('held'); }
    } catch (err) { /* 未确认时保留倒计时，后续真实交互可以再次请求。 */ }
    finally { this.holding = false; }
  }

  private finish(state: string): void {
    if (this.stopped) { return; }
    if (this.current()) { this.update(state, 0); }
    this.dispose();
  }

  dispose(): void {
    if (this.stopped) { return; }
    this.stopped = true;
    this.update = (): void => {};
    this.clearTimer();
    this.close?.();
    this.close = undefined;
  }
}
