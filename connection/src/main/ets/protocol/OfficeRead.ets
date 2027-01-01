import { http } from '@kit.NetworkKit';
import { util } from '@kit.ArkTS';
import type { CookieJar } from './Cookies';
import type { HostAddress } from './HostAddress';
import { getString, parseJson } from './JsonValue';

export interface OfficeResponse {
  status: number;
  value?: Object;
}

/** The Office handler only accepts same-origin requests on the device host. No remote fallback. */
export async function readOfficePage(address: HostAddress | undefined, jar: CookieJar, path: string,
  anchor: string, page: number = 0, query: string = ''): Promise<Object | undefined> {
  if (anchor.length > 300 || !Number.isSafeInteger(page) || page < 0 || page > 100000 || query.length > 500) {
    return undefined;
  }
  const payload: Record<string, Object> = { 'action': 'read', 'path': path, 'anchor': anchor, 'page': page, 'query': query };
  const reply = await postOfficeContent(address, jar, payload);
  return reply?.status === 200 ? reply.value : undefined;
}

/** undefined 表示未发起。发起后若未取得有效响应，用状态 0 区分，写操作不能重放。 */
export async function postOfficeContent(address: HostAddress | undefined, jar: CookieJar,
  payload: Record<string, Object>): Promise<OfficeResponse | undefined> {
  const path: string = getString(payload, 'path') ?? '';
  const legacyRead: boolean = getString(payload, 'action') === 'read' && /\.(doc|ppt)$/i.test(path);
  if (!address || !/^127\.0\.0\.1:\d{1,5}$/.test(address.authority) ||
    address.origin !== 'http://' + address.authority || address.baseUrl !== address.origin ||
    !path.startsWith('/') || path.length > 4096 ||
    (!/\.(docx|pptx|xlsx)$/i.test(path) && !legacyRead) ||
    /[\x00-\x1f\\]/.test(path) || path.split('/').some((part: string): boolean => part === '..' || part === '.')) {
    return undefined;
  }
  const cookie = jar.headerFor(address.authority);
  if (!cookie || /[\r\n]/.test(cookie)) { return undefined; }
  const body = new util.TextEncoder().encodeInto(JSON.stringify(payload));
  if (body.byteLength > 131072) { return undefined; }
  const header: Record<string, string> = {
    'cookie': cookie, 'origin': address.origin, 'content-type': 'application/json', 'content-length': String(body.byteLength),
    'accept': 'application/json', 'accept-encoding': 'identity', 'cache-control': 'no-store'
  };
  const request = http.createHttp();
  try {
    const options: http.HttpRequestOptions = {
      method: http.RequestMethod.POST, header: header, extraData: body.buffer, usingCache: false,
      // 宿主文档处理上限为 120 秒，留出结果校验与传输时间，避免另存尚未完成就误报超时。
      usingProxy: false, maxRedirects: 0, maxLimit: 1048576, connectTimeout: 10000, readTimeout: 130000,
      expectDataType: http.HttpDataType.ARRAY_BUFFER
    };
    const reply = await request.request(address.origin + '/dshm-office/content', options);
    if (reply.responseCode !== 200) { return { status: reply.responseCode }; }
    if (!(reply.result instanceof ArrayBuffer) || reply.result.byteLength > 1048576) { return { status: 0 }; }
    const value = parseJson(util.TextDecoder.create('utf-8', { fatal: true }).decodeToString(new Uint8Array(reply.result)));
    return { status: 200, value: value };
  } catch (_err) {
    return { status: 0 };
  } finally {
    request.destroy();
  }
}
