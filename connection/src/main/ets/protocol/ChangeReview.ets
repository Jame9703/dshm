/** .52 变更审阅只读 GET：返回原始 JSON 对象，不经 RPC 信封、不重绑、不跟随重定向或记录内容。 */
import { http } from '@kit.NetworkKit';
import { util } from '@kit.ArkTS';
import type { CookieJar } from './Cookies';
import type { HostAddress } from './HostAddress';
import { isRecord, parseJson } from './JsonValue';

const MAX_BYTES: number = 2 * 1024 * 1024;
const CONNECT_TIMEOUT_MS: number = 10000;
const READ_TIMEOUT_MS: number = 30000;

/** 与上游 URLSearchParams 的查询编码一致。 */
function formEncode(value: string): string {
  const encoded: string = encodeURIComponent(value);
  let out: string = '';
  for (let i = 0; i < encoded.length; i++) {
    const ch: string = encoded.charAt(i);
    if (ch === '%' && encoded.substring(i, i + 3) === '%20') {
      out += '+';
      i += 2;
    } else if (ch === '!') {
      out += '%21';
    } else if (ch === "'") {
      out += '%27';
    } else if (ch === '(') {
      out += '%28';
    } else if (ch === ')') {
      out += '%29';
    } else if (ch === '~') {
      out += '%7E';
    } else {
      out += ch;
    }
  }
  return out;
}

function currentValid(current: () => boolean): boolean {
  try {
    return current();
  } catch (err) {
    return false;
  }
}

function sameOriginRoute(address: HostAddress, sessionId: string, seq: number, index: number): string | undefined {
  if (address.baseUrl !== address.origin + address.pathPrefix
    || address.origin !== address.scheme + '://' + address.authority
    || (address.scheme !== 'http' && address.scheme !== 'https')
    || !/^(?:\/[A-Za-z0-9_$.-]+)*$/.test(address.pathPrefix) || address.pathPrefix.includes('..')) {
    return undefined;
  }
  if (!sessionId.trim() || /[\u0000-\u001F\u007F]/.test(sessionId)) { return undefined; }
  if (!Number.isSafeInteger(seq) || seq < 0) { return undefined; }
  if (!Number.isSafeInteger(index) || index < -1) { return undefined; }
  const id: string = 'sessionId=' + formEncode(sessionId) + '&seq=' + formEncode(String(seq));
  return index < 0 ? '/api/changes.summary?' + id
    : '/api/changes.diff?' + id + '&index=' + formEncode(String(index));
}

/** 内部传输实现。仅由 Connection 入口传入当前地址与同主机 Cookie。 */
export async function requestChangeReview(address: HostAddress | undefined, jar: CookieJar,
  sessionId: string, seq: number, index: number, current: () => boolean): Promise<Object | undefined> {
  if (address === undefined) { return undefined; }
  const route: string | undefined = sameOriginRoute(address, sessionId, seq, index);
  if (route === undefined) { return undefined; }
  let cookie: string | undefined = undefined;
  try {
    cookie = jar.headerFor(address.authority);
  } catch (err) {
    return undefined;
  }
  if (!cookie || /[\r\n]/.test(cookie)) { return undefined; }
  if (!currentValid(current)) { return undefined; }
  const header: Record<string, string> = {
    'cookie': cookie, 'origin': address.origin, 'accept-encoding': 'identity', 'cache-control': 'no-store',
    'accept': 'application/json'
  };
  const options: http.HttpRequestOptions = {
    method: http.RequestMethod.GET, header: header, usingCache: false, usingProxy: false,
    maxRedirects: 0, maxLimit: MAX_BYTES, connectTimeout: CONNECT_TIMEOUT_MS, readTimeout: READ_TIMEOUT_MS,
    expectDataType: http.HttpDataType.ARRAY_BUFFER
  };
  let request: http.HttpRequest | undefined = undefined;
  try {
    request = http.createHttp();
    const reply: http.HttpResponse = await request.request(address.baseUrl + route, options);
    if (!currentValid(current)) { return undefined; }
    if (reply.responseCode !== 200 || !(reply.result instanceof ArrayBuffer)) { return undefined; }
    const data: Uint8Array = new Uint8Array(reply.result);
    if (data.length === 0 || data.length > MAX_BYTES) { return undefined; }
    const decoder: util.TextDecoder = util.TextDecoder.create('utf-8', { fatal: true });
    const parsed: Object | undefined = parseJson(decoder.decodeToString(data));
    if (parsed === undefined || !isRecord(parsed) || !currentValid(current)) { return undefined; }
    return parsed;
  } catch (err) {
    return undefined;
  } finally {
    try {
      request?.destroy();
    } catch (err) {
      // 释放失败不改变只读结果。
    }
  }
}