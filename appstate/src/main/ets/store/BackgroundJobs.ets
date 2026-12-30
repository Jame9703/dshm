/** 消息页的任务订阅。只观察 Host 的输出环，不调用模型工具、不读取落盘文件。 */
import { getArray, getBoolean, getField, getNumber, getRecord, getString } from 'connection';
import type { Connection, RpcResult, StreamSink } from 'connection';
import {
  argsFor, JOB_FOLLOW_ENDPOINT, JOB_KILL_ENDPOINT, JOB_LIST_ENDPOINT, REMOTE_ACCESS_FOLLOW_ENDPOINT
} from 'dshcompat';
import type { JobOutput, SessionJob } from '../model/Jobs';

let nextScope: number = 0;
const OUTPUT_LIMIT: number = 32768;
const RETRY_LIMIT: number = 3;

function stopStream(cancel: (() => void) | undefined): void {
  if (cancel !== undefined) {
    try { cancel(); } catch { /* 载体已关闭 */ }
  }
}

function coordinate(record: Object | undefined, key: string): number {
  const value: number = getNumber(record, key) ?? -1;
  return Number.isSafeInteger(value) && value >= 0 ? value : -1;
}

/** .52 JobChunk.at 和 output.next 是绝对 UTF-8 字节偏移，不能按 JS 字符数推进。 */
function outputBytes(text: string): number {
  let count: number = 0;
  for (let i: number = 0; i < text.length; i++) {
    const value: number = text.charCodeAt(i);
    if (value >= 0xD800 && value <= 0xDBFF && text.charCodeAt(i + 1) >= 0xDC00
      && text.charCodeAt(i + 1) <= 0xDFFF) {
      count += 4;
      i++;
    } else {
      count += value < 0x80 ? 1 : value < 0x800 ? 2 : 3;
    }
  }
  return count;
}

function readRow(raw: Object, scope: number): SessionJob | undefined {
  const id: string = getString(raw, 'id') ?? '';
  const kind: string = getString(raw, 'kind') ?? '';
  const label: string | undefined = getString(raw, 'label');
  const startedAt: number = coordinate(raw, 'startedAt');
  const output: Object | undefined = getRecord(raw, 'output');
  const total: number = coordinate(output, 'total');
  const earliest: number = coordinate(output, 'earliest');
  const owner: string | undefined = getString(raw, 'owner');
  const status: string = getString(raw, 'status') ?? '';
  const live: boolean = status === 'running' || status === 'stopping';
  if (!id || !kind || label === undefined || startedAt < 0 || earliest < 0 || earliest > total
    || (getField(raw, 'owner') !== undefined && !owner)
    || (!live && status !== 'completed' && status !== 'failed' && status !== 'killed')) { return undefined; }
  const exitCode: number | undefined = getNumber(raw, 'exitCode');
  return {
    id: id, kind: kind, label: label, startedAt: startedAt, owner: owner, jobScope: scope,
    status: status === 'completed' && exitCode !== undefined && exitCode !== 0 ? 'failed' : status,
    detail: getString(raw, 'detail'), progress: getString(raw, 'progress'), exitCode: exitCode,
    finishedAt: getNumber(raw, 'finishedAt'), canObserve: live || total > 0, canStop: false
  };
}

function sameJob(left: SessionJob, right: SessionJob): boolean {
  return left.id === right.id && left.kind === right.kind && left.owner === right.owner
    && left.startedAt === right.startedAt && left.jobScope === right.jobScope;
}

function sessionResource(resource: Object | undefined, sessionId: string): boolean {
  return getString(resource, 'kind') === 'session' && getString(resource, 'id') === sessionId;
}

function grantsStop(grant: Object): boolean {
  const actions: Object[] = getArray(grant, 'actions') ?? [];
  return actions.some((action: Object): boolean => typeof action === 'string' && action === JOB_KILL_ENDPOINT);
}

function failure(code: string): string {
  if (code === 'job/not-found') { return 'not-found'; }
  if (code === 'remote-access/denied' || code === 'auth/unauthorized') { return 'denied'; }
  return 'failed';
}

/** 一次会话页面观察。每次重订阅获得独立身份，防止旧卡片操作恰好同名的任务。 */
export class BackgroundJobs {
  readonly sessionId: string;
  rows: SessionJob[] | undefined = undefined;
  output: JobOutput | undefined = undefined;
  loading: boolean = true;
  error: string = '';
  stoppingId: string = '';

  private conn: Connection;
  private current: () => boolean;
  private notify: () => void;
  private scope: number = ++nextScope;
  private closed: boolean = false;
  private carrierLost: boolean = false;
  private resumePending: boolean = false;
  private cancelList: (() => void) | undefined = undefined;
  private cancelAccess: (() => void) | undefined = undefined;
  private cancelOutput: (() => void) | undefined = undefined;
  private observing: SessionJob | undefined = undefined;
  private generation: number = 0;
  private nextByte: number = -1;
  private stderrStart: number = -1;
  private comparable: boolean = true;
  private permitted: boolean = false;
  private stopping: SessionJob | undefined = undefined;
  private streamOpened: boolean = false;
  private retries: number = 0;
  private retryTimer: number = -1;

  constructor(conn: Connection, sessionId: string, current: () => boolean, notify: () => void) {
    this.conn = conn;
    this.sessionId = sessionId;
    this.current = current;
    this.notify = notify;
  }

  private live(): boolean {
    return !this.closed && !this.carrierLost && !this.error && this.current();
  }

  /** 只在旧观察者仍属当前同一会话且因载体中断时，接管未结束的只读输出锚点。 */
  resumeFrom(previous: BackgroundJobs): void {
    if (previous.sessionId !== this.sessionId || !previous.carrierLost || previous.closed
      || !previous.current() || previous.output === undefined || previous.observing === undefined
      || previous.nextByte < 0 || previous.output.done || previous.output.error.length > 0) { return; }
    this.output = previous.output;
    this.observing = previous.observing;
    this.nextByte = previous.nextByte;
    this.comparable = previous.comparable;
    this.stderrStart = previous.stderrStart;
    this.resumePending = true;
  }

  private resolve(job: SessionJob): SessionJob | undefined {
    if (!this.live()) { return undefined; }
    return this.rows?.find((row: SessionJob): boolean => sameJob(row, job));
  }

  start(): void {
    if (!this.live()) { return; }
    const payload: Record<string, string> = { 'sessionId': this.sessionId };
    const args: Object | undefined = argsFor(JOB_LIST_ENDPOINT, payload);
    if (args === undefined) { this.failList('unsupported'); return; }
    const sink: StreamSink = {
      onItem: (frame: Object): void => { if (this.live()) { this.listFrame(frame); } },
      onError: (code: string): void => {
        if (code === 'carrier/closed' || code === 'carrier/transport') {
          this.carrierStop();
        } else {
          this.failList(code === 'gateway/invocation-unavailable' ? 'unsupported' : 'failed');
        }
      },
      onEnd: (): void => { this.failList('failed'); }
    };
    const cancel: (() => void) | undefined = this.conn.openStream(JOB_LIST_ENDPOINT, args, sink);
    if (!this.live()) { stopStream(cancel); return; }
    if (cancel === undefined) { this.failList('failed'); return; }
    this.cancelList = cancel;
  }

  private failList(error: string): void {
    if (!this.live()) { return; }
    this.loading = false;
    this.error = error;
    this.dispose();
    this.notify();
  }

  /** 列表随载体中断：停掉所有流与退避并禁用回调，只保留只读输出锚点和游标。 */
  private carrierStop(): void {
    if (!this.live()) { return; }
    this.carrierLost = true;
    const view: JobOutput | undefined = this.output;
    if (view && !view.done && !view.error) {
      if (this.nextByte < 0) {
        this.closeOutput(false);
      } else {
        this.output = { jobId: view.jobId, text: view.text, loading: true, done: false,
          truncated: view.truncated, error: '' };
      }
    }
    this.loading = false;
    this.error = 'failed';
    this.generation++;
    this.clearRetryTimer();
    this.retries = 0;
    this.streamOpened = false;
    const list: (() => void) | undefined = this.cancelList;
    const access: (() => void) | undefined = this.cancelAccess;
    const follow: (() => void) | undefined = this.cancelOutput;
    this.cancelList = undefined;
    this.cancelAccess = undefined;
    this.cancelOutput = undefined;
    this.rows = undefined;
    this.permitted = false;
    this.stopping = undefined;
    this.stoppingId = '';
    stopStream(list);
    stopStream(access);
    stopStream(follow);
    this.notify();
  }

  private listFrame(frame: Object): void {
    const raw: Object[] | undefined = getArray(frame, 'jobs');
    if (getString(frame, 'type') !== 'rows' || !raw) { this.failList('failed'); return; }
    const rows: SessionJob[] = [];
    const ids: Set<string> = new Set<string>();
    for (const entry of raw) {
      const row: SessionJob | undefined = readRow(entry, this.scope);
      if (!row || ids.has(row.id)) { this.failList('failed'); return; }
      if (row.owner !== undefined && row.owner !== this.sessionId) { continue; }
      ids.add(row.id);
      row.canStop = this.permitted && row.status === 'running';
      rows.push(row);
    }
    this.loading = false;
    this.rows = rows;
    if (this.resumePending) {
      this.resumePending = false;
      const anchor: SessionJob | undefined = this.observing;
      const view: JobOutput | undefined = this.output;
      const next: SessionJob | undefined = anchor
        ? rows.find((row: SessionJob): boolean => row.id === anchor.id && row.kind === anchor.kind
          && row.owner === anchor.owner && row.startedAt === anchor.startedAt) : undefined;
      if (!next || !next.canObserve || !view) {
        this.closeOutput(false);
      } else {
        this.observing = next;
        this.output = { jobId: view.jobId, text: view.text, loading: true, done: false,
          truncated: view.truncated, error: '' };
        this.streamOpened = false;
        this.startFollow(this.generation);
      }
    }
    if (this.observing && !this.resolve(this.observing)?.canObserve) { this.closeOutput(false); }
    if (this.stopping && this.resolve(this.stopping)?.status !== 'running') {
      this.stopping = undefined;
      this.stoppingId = '';
    }
    if (this.cancelAccess === undefined && rows.some((row: SessionJob): boolean => row.status === 'running')) {
      this.watchAccess();
    }
    if (this.live()) { this.notify(); }
  }

  /** 有运行中的任务才跟随权限；未收到基线或权限流中断时默认只读。 */
  private watchAccess(): void {
    const empty: Record<string, Object> = {};
    const args: Object | undefined = argsFor(REMOTE_ACCESS_FOLLOW_ENDPOINT, empty);
    if (args === undefined) { return; }
    let started: boolean = false;
    let ended: boolean = false;
    const end = (): void => {
      if (ended || !this.live()) { return; }
      ended = true;
      this.cancelAccess = undefined;
      this.allowStop(false);
    };
    const sink: StreamSink = {
      onItem: (frame: Object): void => {
        if (ended || !this.live()) { return; }
        const type: string = getString(frame, 'type') ?? '';
        if (type === 'baseline') {
          const owner: boolean | undefined = getBoolean(frame, 'owner');
          started = owner !== undefined;
          const grants: Object[] = getArray(frame, 'grants') ?? [];
          this.allowStop(owner === true || (owner === false && grants.some((grant: Object): boolean =>
            sessionResource(getRecord(grant, 'resource'), this.sessionId) && grantsStop(grant))));
        } else if (started && type === 'upsert') {
          const grant: Object | undefined = getRecord(frame, 'grant');
          if (grant && sessionResource(getRecord(grant, 'resource'), this.sessionId)) {
            this.allowStop(grantsStop(grant));
          }
        } else if (type === 'remove' && sessionResource(getRecord(frame, 'resource'), this.sessionId)) {
          this.allowStop(false);
        }
      },
      onError: end,
      onEnd: end
    };
    const cancel: (() => void) | undefined = this.conn.openStream(REMOTE_ACCESS_FOLLOW_ENDPOINT, args, sink);
    if (ended || !this.live()) { stopStream(cancel); return; }
    this.cancelAccess = cancel;
  }

  private allowStop(value: boolean): void {
    if (this.permitted === value || !this.live()) { return; }
    this.permitted = value;
    this.rows = this.rows?.map((row: SessionJob): SessionJob => {
      return {
        id: row.id, kind: row.kind, label: row.label, owner: row.owner, jobScope: row.jobScope,
        status: row.status, detail: row.detail, progress: row.progress, exitCode: row.exitCode,
        startedAt: row.startedAt, finishedAt: row.finishedAt,
        canObserve: row.canObserve, canStop: value && row.status === 'running'
      };
    });
    this.notify();
  }

  async stop(job: SessionJob, confirmed: boolean): Promise<string> {
    const row: SessionJob | undefined = this.resolve(job);
    if (!row || confirmed !== true || this.stopping !== undefined) { return 'stale'; }
    if (row.status !== 'running') { return 'already-finished'; }
    if (!this.permitted || !row.canStop || !job.canStop) { return 'denied'; }
    const payload: Record<string, string> = { 'sessionId': this.sessionId, 'jobId': row.id };
    const args: Object | undefined = argsFor(JOB_KILL_ENDPOINT, payload);
    if (args === undefined) { return 'failed'; }
    this.stopping = row;
    this.stoppingId = row.id;
    this.notify();
    let result: string = 'failed';
    try {
      if (!this.resolve(row)?.canStop) { return 'stale'; }
      const receipt: RpcResult = await this.conn.call(JOB_KILL_ENDPOINT, args, { allowAuthRetry: false });
      const outcome: string | undefined = getString(receipt.value, 'outcome');
      if (!receipt.ok) {
        result = failure(receipt.error?.code ?? '');
      } else if (outcome === 'requested' || outcome === 'already-finished') {
        result = outcome;
      }
    } catch {
      result = 'failed';
    } finally {
      // 受理后等待整表帧，不能用请求回执伪造“已取消”状态或重复请求。
      if (this.live() && this.stopping === row && result !== 'requested' && result !== 'already-finished') {
        this.stopping = undefined;
        this.stoppingId = '';
        this.notify();
      }
    }
    return this.resolve(row) ? result : 'stale';
  }

  openOutput(job: SessionJob): boolean {
    const row: SessionJob | undefined = this.resolve(job);
    if (!row || !row.canObserve) { return false; }
    if (this.observing && sameJob(row, this.observing) && this.output && !this.output.error) { return true; }
    this.closeOutput(false);
    this.observing = row;
    this.output = { jobId: row.id, text: '', loading: true, done: false, truncated: false, error: '' };
    const opened: boolean = this.startFollow(this.generation);
    if (opened) { this.notify(); }
    return opened;
  }

  private clearRetryTimer(): void {
    if (this.retryTimer >= 0) {
      clearTimeout(this.retryTimer);
      this.retryTimer = -1;
    }
  }

  /** 每条新流独立 generation；重连请求传数字 from=上次 nextByte。 */
  private startFollow(generation: number): boolean {
    const row: SessionJob | undefined = this.observing;
    if (!row || !this.output || generation !== this.generation || !this.live()) { return false; }
    const body: Record<string, Object> = { 'sessionId': this.sessionId, 'jobId': row.id };
    if (this.nextByte >= 0) { body['from'] = this.nextByte; }
    const args: Object | undefined = argsFor(JOB_FOLLOW_ENDPOINT, body);
    if (args === undefined) { this.finishOutput('failed'); return false; }
    this.streamOpened = false;
    const valid = (): boolean => generation === this.generation && this.resolve(row) !== undefined;
    const sink: StreamSink = {
      onItem: (frame: Object): void => {
        if (valid()) { this.followFrame(frame, row); }
      },
      onError: (code: string): void => {
        if (!valid()) { return; }
        if (code === 'carrier/closed' || code === 'carrier/transport') {
          this.interrupted(failure(code));
        } else {
          this.finishOutput(failure(code));
        }
      },
      onEnd: (): void => {
        if (valid()) { this.interrupted('failed'); }
      }
    };
    const cancel: (() => void) | undefined = this.conn.openStream(JOB_FOLLOW_ENDPOINT, args, sink);
    if (!valid()) { stopStream(cancel); return false; }
    if (cancel === undefined) { this.interrupted('failed'); return false; }
    this.cancelOutput = cancel;
    return true;
  }

  private interrupted(error: string): void {
    // 首个 opened 之前没有可靠的续读位置。重试只观察原任务，不重新执行命令。
    if (this.nextByte < 0 || this.retries >= RETRY_LIMIT) { this.finishOutput(error); return; }
    const delay: number = 250 * Math.pow(2, this.retries);
    this.retries += 1;
    this.generation += 1;
    this.clearRetryTimer();
    this.streamOpened = false;
    const cancel: (() => void) | undefined = this.cancelOutput;
    this.cancelOutput = undefined;
    stopStream(cancel);
    const view: JobOutput | undefined = this.output;
    if (!view) { return; }
    this.output = { jobId: view.jobId, text: view.text, loading: true, done: false,
      truncated: view.truncated, error: '' };
    const generation: number = this.generation;
    this.retryTimer = setTimeout((): void => {
      if (generation !== this.generation) { return; }
      this.retryTimer = -1;
      this.startFollow(generation);
    }, delay);
    this.notify();
  }

  private followFrame(frame: Object, job: SessionJob): void {
    const view: JobOutput | undefined = this.output;
    if (!view) { return; }
    const type: string = getString(frame, 'type') ?? '';
    if (!this.streamOpened) {
      if (type !== 'opened') { this.finishOutput('failed'); return; }
      const raw: Object | undefined = getRecord(frame, 'job');
      const row: SessionJob | undefined = raw ? readRow(raw, this.scope) : undefined;
      const output: Object | undefined = raw ? getRecord(raw, 'output') : undefined;
      if (!row || !sameJob(row, job) || !output) { this.finishOutput('failed'); return; }
      const from: number = coordinate(frame, 'from');
      const total: number = coordinate(output, 'total');
      const expected: number = this.nextByte >= 0 ? this.nextByte : coordinate(output, 'earliest');
      if (from < 0 || total < 0 || from !== expected || from > total) {
        this.finishOutput('failed');
        return;
      }
      const first: boolean = this.nextByte < 0;
      this.streamOpened = true;
      this.nextByte = from;
      this.output = { jobId: job.id, text: first ? '' : view.text, loading: false, done: false,
        truncated: view.truncated || (first && from > 0) || from < coordinate(output, 'earliest'), error: '' };
      this.notify();
      return;
    }
    if (type === 'output') {
      if (this.nextByte < 0 || !this.append(frame, view)) { this.finishOutput('failed'); }
      return;
    }
    if (type !== 'status') { this.finishOutput('failed'); return; }
    const raw: Object | undefined = getRecord(frame, 'job');
    const row: SessionJob | undefined = raw ? readRow(raw, this.scope) : undefined;
    const output: Object | undefined = raw ? getRecord(raw, 'output') : undefined;
    if (!row || !sameJob(row, job) || !output || row.status === 'running' || row.status === 'stopping'
      || coordinate(output, 'total') < this.nextByte) {
      this.finishOutput('failed');
      return;
    }
    this.finishOutput('', coordinate(output, 'total') > this.nextByte);
  }

  private append(frame: Object, view: JobOutput): boolean {
    const chunks: Object[] | undefined = getArray(frame, 'chunks');
    const next: number = coordinate(frame, 'next');
    const lossy: boolean = getBoolean(frame, 'lossy') === true;
    if (!chunks || next < this.nextByte || (!lossy && next === this.nextByte)) { return false; }
    let cursor: number = this.nextByte;
    let truncated: boolean = view.truncated || lossy;
    let length: number = view.text.length;
    for (const chunk of chunks) {
      const at: number = coordinate(chunk, 'at');
      const data: string | undefined = getString(chunk, 'text');
      const gap: boolean = getBoolean(chunk, 'gapBefore') === true;
      if (data === undefined || at < cursor || (at > cursor && !gap && !lossy)) { return false; }
      const channel: string = getString(chunk, 'channel') ?? '';
      if (channel === 'stderr' && this.stderrStart < 0) {
        this.stderrStart = length;
      } else if (channel !== 'stderr' && (channel !== 'stdout' || this.stderrStart >= 0)) {
        this.comparable = false;
      }
      cursor = at + outputBytes(data);
      length += data.length;
      truncated = truncated || gap || length > OUTPUT_LIMIT;
    }
    if (cursor > next || (!lossy && cursor !== next)) { return false; }
    // 从尾部收集一次，避免一帧内大量小块反复复制整个已保留窗口。
    const tail: string[] = [];
    let remaining: number = OUTPUT_LIMIT;
    for (let i: number = chunks.length - 1; i >= 0 && remaining > 0; i--) {
      const data: string = getString(chunks[i], 'text') ?? '';
      if (!data) { continue; }
      tail.push(data.slice(-remaining));
      remaining -= data.length;
    }
    if (remaining > 0) { tail.push(view.text.slice(-remaining)); }
    let text: string = tail.reverse().join('');
    if (/^[\uDC00-\uDFFF]/.test(text)) { text = text.substring(1); }
    this.nextByte = next;
    this.output = { jobId: view.jobId, text: text, loading: false, done: false, truncated: truncated, error: '' };
    this.notify();
    return true;
  }

  private finishOutput(error: string, missing: boolean = false): void {
    const view: JobOutput | undefined = this.output;
    if (!view) { return; }
    this.generation++;
    this.clearRetryTimer();
    this.streamOpened = false;
    const cancel: (() => void) | undefined = this.cancelOutput;
    this.cancelOutput = undefined;
    const next: JobOutput = { jobId: view.jobId, text: view.text, loading: false, done: !error,
      truncated: view.truncated || missing, error: error };
    // 本机 UML 的两路管道可能转发同一份控制台输出。不基于重复行或工具名猜测。
    if (next.done && !next.truncated && this.comparable && this.stderrStart > 0 &&
      this.stderrStart * 2 === next.text.length && next.text.slice(0, this.stderrStart) === next.text.slice(this.stderrStart)) {
      next.duplicateChannel = true;
    }
    this.output = next;
    stopStream(cancel);
    this.notify();
  }

  closeOutput(publish: boolean = true): void {
    this.resumePending = false;
    this.generation++;
    this.clearRetryTimer();
    this.streamOpened = false;
    const cancel: (() => void) | undefined = this.cancelOutput;
    this.cancelOutput = undefined;
    this.observing = undefined;
    this.output = undefined;
    this.nextByte = -1;
    this.comparable = true;
    this.stderrStart = -1;
    this.retries = 0;
    stopStream(cancel);
    if (publish && this.live()) { this.notify(); }
  }

  streamCount(): number {
    return (this.cancelList ? 1 : 0) + (this.cancelAccess ? 1 : 0) + (this.cancelOutput ? 1 : 0);
  }

  dispose(): void {
    this.closed = true;
    this.closeOutput(false);
    stopStream(this.cancelList);
    stopStream(this.cancelAccess);
    this.cancelList = undefined;
    this.cancelAccess = undefined;
    this.rows = undefined;
    this.stopping = undefined;
    this.stoppingId = '';
  }
}
