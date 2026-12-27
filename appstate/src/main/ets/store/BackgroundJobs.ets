/** 消息页的任务订阅。只观察 Host 的输出环，不调用模型工具、不读取落盘文件。 */
import { getArray, getBoolean, getField, getNumber, getRecord, getString } from 'connection';
import type { Connection, RpcResult, StreamSink } from 'connection';
import {
  argsFor, JOB_FOLLOW_ENDPOINT, JOB_KILL_ENDPOINT, JOB_LIST_ENDPOINT, REMOTE_ACCESS_FOLLOW_ENDPOINT
} from 'dshcompat';
import type { JobOutput, SessionJob } from '../model/Jobs';

let nextScope: number = 0;
const OUTPUT_LIMIT: number = 32768;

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

  constructor(conn: Connection, sessionId: string, current: () => boolean, notify: () => void) {
    this.conn = conn;
    this.sessionId = sessionId;
    this.current = current;
    this.notify = notify;
  }

  private live(): boolean {
    return !this.closed && !this.error && this.current();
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
        this.failList(code === 'gateway/invocation-unavailable' ? 'unsupported' : 'failed');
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
    const payload: Record<string, string> = { 'sessionId': this.sessionId, 'jobId': row.id };
    const args: Object | undefined = argsFor(JOB_FOLLOW_ENDPOINT, payload);
    if (args === undefined) { return false; }
    this.closeOutput(false);
    this.observing = row;
    this.output = { jobId: row.id, text: '', loading: true, done: false, truncated: false, error: '' };
    const generation: number = this.generation;
    const valid = (): boolean => generation === this.generation && this.resolve(row) !== undefined;
    const sink: StreamSink = {
      onItem: (frame: Object): void => {
        if (valid()) { this.followFrame(frame, row); }
      },
      onError: (code: string): void => { if (valid()) { this.finishOutput(failure(code)); } },
      onEnd: (): void => { if (valid()) { this.finishOutput('failed'); } }
    };
    const cancel: (() => void) | undefined = this.conn.openStream(JOB_FOLLOW_ENDPOINT, args, sink);
    if (!valid()) { stopStream(cancel); return false; }
    if (cancel === undefined) { this.finishOutput('failed'); return false; }
    this.cancelOutput = cancel;
    this.notify();
    return true;
  }

  private followFrame(frame: Object, job: SessionJob): void {
    const view: JobOutput | undefined = this.output;
    if (!view) { return; }
    const type: string = getString(frame, 'type') ?? '';
    if (type === 'output' && this.nextByte >= 0) {
      if (!this.append(frame, view)) { this.finishOutput('failed'); }
      return;
    }
    const raw: Object | undefined = getRecord(frame, 'job');
    const row: SessionJob | undefined = raw ? readRow(raw, this.scope) : undefined;
    if (!row || !sameJob(row, job)) { this.finishOutput('failed'); return; }
    const output: Object | undefined = getRecord(raw, 'output');
    if (type === 'opened' && this.nextByte < 0 && coordinate(frame, 'from') === coordinate(output, 'earliest')) {
      this.nextByte = coordinate(frame, 'from');
      this.output = { jobId: job.id, text: '', loading: false, done: false, truncated: this.nextByte > 0, error: '' };
      this.notify();
    } else if (type === 'status' && this.nextByte >= 0 && row.status !== 'running' && row.status !== 'stopping'
      && coordinate(output, 'total') >= this.nextByte) {
      this.finishOutput('', coordinate(output, 'total') > this.nextByte);
    } else {
      this.finishOutput('failed');
    }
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
    this.generation++;
    const cancel: (() => void) | undefined = this.cancelOutput;
    this.cancelOutput = undefined;
    this.observing = undefined;
    this.output = undefined;
    this.nextByte = -1;
    this.comparable = true;
    this.stderrStart = -1;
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
