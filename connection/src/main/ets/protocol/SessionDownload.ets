/** .52 会话导出。两个 GET 均为原始字节响应，不经 RPC 信封、重绑重放或请求诊断。 */
import { util } from '@kit.ArkTS';
import type { BusinessError } from '@kit.BasicServicesKit';
import { http } from '@kit.NetworkKit';
import type { CookieJar } from './Cookies';
import type { HostAddress } from './HostAddress';
import { getArray, getString } from './JsonValue';

export interface SessionDownloadResult {
  ok: boolean;
  /** 失败时仅返回固定错误码，不传递协议原文。 */
  error: string;
  bytes?: ArrayBuffer;
}

export interface SessionDownload {
  result: Promise<SessionDownloadResult>;
  cancel: () => void;
}

const MAX_BYTES: number = 32 * 1024 * 1024;
const PAGE_BYTES: number = 128 * 1024;

function headerValue(headers: Object, name: string): string {
  let found: string = '';
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() !== name) { continue; }
    if (found) { return '!'; }
    const value: string | undefined = getString(headers, key);
    if (value !== undefined) {
      found = value.trim().toLowerCase();
    } else {
      const values: Object[] | undefined = getArray(headers, key);
      if (values?.length === 1 && typeof values[0] === 'string') {
        found = String(values[0]).trim().toLowerCase();
      }
    }
    if (!found) { return '!'; }
  }
  return found;
}

function statusError(status: number): string {
  if (status === 401 || status === 403) { return 'denied'; }
  if (status === 404) { return 'not-found'; }
  if (status === 405 || status === 501) { return 'unavailable'; }
  if (status === 413) { return 'too-large'; }
  return 'failed';
}

/** 主机生成一级标题并以一个换行收尾。分段严格检查 UTF-8，不重编码原件。 */
function validMarkdown(data: Uint8Array): boolean {
  if (data.length < 4 || data[0] !== 35 || data[1] !== 32 || data[data.length - 1] !== 10
    || data[data.length - 2] === 10 || data[2] <= 32) { return false; }
  const decoder: util.TextDecoder = util.TextDecoder.create('utf-8', { fatal: true });
  for (let offset: number = 0; offset < data.length; offset += PAGE_BYTES) {
    const end: number = Math.min(data.length, offset + PAGE_BYTES);
    const segment: string = decoder.decodeToString(data.subarray(offset, end), { stream: end < data.length });
    if (segment.includes('\u0000')) { return false; }
  }
  return true;
}

function permittedEntry(name: string, first: boolean): boolean {
  if (first) { return /^session(?:\.v[1-9][0-9]*)?\.jsonl$/.test(name); }
  if (/[\u0000-\u001F\u007F\\]/.test(name)) { return false; }
  const parts: string[] = name.split('/');
  if (parts.some((part: string): boolean => !part || part === '.' || part === '..')) { return false; }
  return name === 'attachments-missing.txt' || (parts.length === 2 && parts[0] === 'media')
    || (parts.length === 4 && parts[0] === 'files');
}

/**
 * .52 的 fflate 逐项写入本地头、压缩块、带签名的数据描述符，再写中央目录和无注释结束记录。
 * 交叉检查记录边界、名称、长度和两份 CRC，拒绝截断、多卷及额外的子会话。无需解压或落盘。
 */
function completeZip(data: Uint8Array): boolean {
  const end: number = data.length - 22;
  const view: DataView = new DataView(data.buffer);
  if (end < 0 || view.getUint32(end, true) !== 0x06054B50 || view.getUint32(end + 4, true) !== 0
    || view.getUint16(end + 20, true) !== 0) { return false; }
  const count: number = view.getUint16(end + 10, true);
  const directory: number = view.getUint32(end + 16, true);
  if (count === 0 || count !== view.getUint16(end + 8, true)
    || directory + view.getUint32(end + 12, true) !== end) { return false; }
  let local: number = 0;
  let central: number = directory;
  const decoder: util.TextDecoder = util.TextDecoder.create('utf-8', { fatal: true });
  for (let i: number = 0; i < count; i++) {
    if (central + 46 > end || local + 30 > directory || view.getUint32(central, true) !== 0x02014B50
      || view.getUint32(local, true) !== 0x04034B50 || view.getUint32(central + 42, true) !== local) { return false; }
    const flags: number = view.getUint16(central + 8, true);
    const method: number = view.getUint16(central + 10, true);
    const packed: number = view.getUint32(central + 20, true);
    const size: number = view.getUint32(central + 24, true);
    const length: number = view.getUint16(central + 28, true);
    if ((flags & ~0x080E) !== 0 || view.getUint16(local + 6, true) !== (flags | 8) || method !== 8
      || view.getUint16(local + 8, true) !== method || !packed || (i === 0 && !size)
      || view.getUint16(local + 26, true) !== length || !length || view.getUint16(local + 28, true) !== 0
      || view.getUint32(central + 30, true) !== 0 || view.getUint16(central + 34, true) !== 0) { return false; }
    const descriptor: number = local + 30 + length + packed;
    if (central + 46 + length > end || descriptor + 16 > directory
      || view.getUint32(descriptor, true) !== 0x08074B50
      || view.getUint32(descriptor + 4, true) !== view.getUint32(central + 16, true)
      || view.getUint32(descriptor + 8, true) !== packed || view.getUint32(descriptor + 12, true) !== size) {
      return false;
    }
    for (let j: number = 0; j < length; j++) {
      if (data[local + 30 + j] !== data[central + 46 + j]) { return false; }
    }
    const name: string = decoder.decodeToString(data.subarray(local + 30, local + 30 + length));
    if (!permittedEntry(name, i === 0)) { return false; }
    local = descriptor + 16;
    central += 46 + length;
  }
  return local === directory && central === end;
}

/** 按固定块保存，避免碎片极多的响应创建无界数组。只有收到 dataEnd 和成功状态后才合并。 */
class SessionTransfer {
  private format: string;
  private current: () => boolean;
  private resolve: (value: SessionDownloadResult) => void;
  private request: http.HttpRequest | undefined = undefined;
  private timer: number = -1;
  private finished: boolean = false;
  private ended: boolean = false;
  private hasHeaders: boolean = false;
  private validHeaders: boolean = false;
  private status: number = 0;
  private expected: number = -1;
  private size: number = 0;
  private pages: Uint8Array[] = [];

  constructor(format: string, current: () => boolean, resolve: (value: SessionDownloadResult) => void) {
    this.format = format;
    this.current = current;
    this.resolve = resolve;
  }

  private valid(): boolean {
    if (this.finished) { return false; }
    try {
      if (this.current()) { return true; }
    } catch { /* 调用页面已释放 */ }
    this.finish('stale');
    return false;
  }

  private finish(error: string, bytes?: ArrayBuffer): void {
    if (this.finished) { return; }
    this.finished = true;
    if (this.timer >= 0) { clearInterval(this.timer); }
    this.pages = [];
    const request: http.HttpRequest | undefined = this.request;
    this.request = undefined;
    try { request?.destroy(); } catch { /* 取消时载体可能已经释放 */ }
    if (!error && bytes !== undefined) {
      this.resolve({ ok: true, bytes: bytes, error: '' });
    } else {
      this.resolve({ ok: false, error: error || 'failed' });
    }
  }

  cancel(): void {
    this.finish('cancelled');
  }

  start(address: HostAddress | undefined, jar: CookieJar, sessionId: string): void {
    if (!this.valid()) { return; }
    if (!address || address.baseUrl !== address.origin + address.pathPrefix
      || address.origin !== address.scheme + '://' + address.authority
      || (address.scheme !== 'http' && address.scheme !== 'https')
      || !/^(?:\/[A-Za-z0-9_$.-]+)*$/.test(address.pathPrefix) || address.pathPrefix.includes('..')
      || !sessionId.trim() || /[\u0000-\u001F\u007F]/.test(sessionId)
      || (this.format !== 'markdown' && this.format !== 'zip')) {
      this.finish('invalid');
      return;
    }
    try {
      const cookie: string | undefined = jar.headerFor(address.authority);
      if (!cookie || /[\r\n]/.test(cookie)) { this.finish('denied'); return; }
      const id: string = encodeURIComponent(sessionId);
      const route: string = this.format === 'zip' ? '/api/session.export?sessionId=' + id + '&includeDescendants=false'
        : '/api/session.markdown?sessionId=' + id;
      const header: Record<string, string> = {
        'cookie': cookie, 'origin': address.origin, 'accept-encoding': 'identity', 'cache-control': 'no-store',
        'accept': this.format === 'zip' ? 'application/zip' : 'text/markdown'
      };
      const options: http.HttpRequestOptions = {
        method: http.RequestMethod.GET, header: header, usingCache: false, usingProxy: false,
        maxRedirects: 0, maxLimit: MAX_BYTES, connectTimeout: 10000, readTimeout: 30000
      };
      const request: http.HttpRequest = http.createHttp();
      this.request = request;
      request.on('headersReceive', (headers: Object): void => { this.receiveHeaders(headers); });
      request.on('dataReceive', (part: ArrayBuffer): void => { this.receive(part); });
      request.on('dataEnd', (): void => {
        if (!this.valid()) { return; }
        this.ended = true;
        this.complete();
      });
      const deadline: number = Date.now() + 90000;
      this.timer = setInterval((): void => {
        if (this.valid() && Date.now() >= deadline) { this.finish('failed'); }
      }, 250);
      request.requestInStream(address.baseUrl + route, options).then((status: number): void => {
        if (!this.valid()) { return; }
        if (status !== 200) { this.finish(statusError(status)); return; }
        this.status = status;
        this.complete();
      }).catch((error: BusinessError): void => {
        if (this.valid()) { this.finish(error?.code === 2300063 ? 'too-large' : 'failed'); }
      });
    } catch {
      this.finish('failed');
    }
  }

  private receiveHeaders(headers: Object): void {
    if (!this.valid()) { return; }
    if (this.hasHeaders || this.ended) { this.finish('invalid'); return; }
    this.hasHeaders = true;
    const type: string = headerValue(headers, 'content-type');
    const encoding: string = headerValue(headers, 'content-encoding');
    const length: string = headerValue(headers, 'content-length');
    if (length && !/^[0-9]+$/.test(length)) { this.finish('invalid'); return; }
    this.expected = length ? Number(length) : -1;
    if (this.expected > MAX_BYTES) { this.finish('too-large'); return; }
    const mime: boolean = this.format === 'zip' ? type === 'application/zip'
      : /^text\/markdown(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/.test(type);
    this.validHeaders = mime && (!encoding || encoding === 'identity') && !headerValue(headers, 'content-range');
  }

  private receive(part: ArrayBuffer): void {
    if (!this.valid()) { return; }
    if (this.ended) { this.finish('invalid'); return; }
    if (part.byteLength > MAX_BYTES - this.size) { this.finish('too-large'); return; }
    try {
      const data: Uint8Array = new Uint8Array(part);
      let offset: number = 0;
      while (offset < data.length) {
        const position: number = this.size % PAGE_BYTES;
        if (position === 0) { this.pages.push(new Uint8Array(PAGE_BYTES)); }
        const take: number = Math.min(PAGE_BYTES - position, data.length - offset);
        this.pages[this.pages.length - 1].set(data.subarray(offset, offset + take), position);
        this.size += take;
        offset += take;
      }
    } catch {
      this.finish('failed');
    }
  }

  private complete(): void {
    if (!this.ended || this.status !== 200 || !this.valid()) { return; }
    if (!this.validHeaders || !this.size || (this.expected >= 0 && this.size !== this.expected)) {
      this.finish('invalid');
      return;
    }
    try {
      const bytes: ArrayBuffer = new ArrayBuffer(this.size);
      const data: Uint8Array = new Uint8Array(bytes);
      for (let i: number = 0; i < this.pages.length; i++) {
        const start: number = i * PAGE_BYTES;
        data.set(this.pages[i].subarray(0, this.size - start), start);
      }
      this.pages = [];
      const valid: boolean = this.format === 'zip' ? completeZip(data) : validMarkdown(data);
      if (!valid) { this.finish('invalid'); return; }
      if (this.valid()) { this.finish('', bytes); }
    } catch {
      this.finish('invalid');
    }
  }
}

/** 内部工厂。对外只从 Connection 入口取出已配置的地址与同主机 Cookie。 */
export function startSessionDownload(address: HostAddress | undefined, jar: CookieJar, sessionId: string,
  format: string, current: () => boolean): SessionDownload {
  let transfer: SessionTransfer | undefined = undefined;
  const result: Promise<SessionDownloadResult> = new Promise<SessionDownloadResult>((resolve) => {
    transfer = new SessionTransfer(format, current, resolve);
    transfer.start(address, jar, sessionId);
  });
  return { result: result, cancel: (): void => { transfer?.cancel(); } };
}
