import { http } from '@kit.NetworkKit';
import { util } from '@kit.ArkTS';
import type { CookieJar } from './Cookies';
import type { HostAddress } from './HostAddress';
import { parseJson } from './JsonValue';

/** The Office handler only accepts same-origin requests on the device host. No remote fallback. */
export async function readOfficePage(address: HostAddress | undefined, jar: CookieJar, path: string,
  anchor: string, page: number = 0, query: string = ''): Promise<Object | undefined> {
  if (!address || !/^127\.0\.0\.1:\d{1,5}$/.test(address.authority) ||
    address.origin !== 'http://' + address.authority || address.baseUrl !== address.origin ||
    !path.startsWith('/') || path.length > 4096 || !/\.(docx|pptx|xlsx)$/i.test(path) ||
    /[\x00-\x1f\\]/.test(path) || path.split('/').some((part: string): boolean => part === '..' || part === '.') ||
    anchor.length > 300 || !Number.isSafeInteger(page) || page < 0 || page > 100000 || query.length > 500) { return undefined; }
  const cookie = jar.headerFor(address.authority);
  if (!cookie || /[\r\n]/.test(cookie)) { return undefined; }
  const payload: Record<string, Object> = { 'action': 'read', 'path': path, 'anchor': anchor, 'page': page, 'query': query };
  const body = new util.TextEncoder().encodeInto(JSON.stringify(payload));
  const header: Record<string, string> = {
    'cookie': cookie, 'origin': address.origin, 'content-type': 'application/json', 'content-length': String(body.byteLength),
    'accept': 'application/json', 'accept-encoding': 'identity', 'cache-control': 'no-store'
  };
  const request = http.createHttp();
  try {
    const options: http.HttpRequestOptions = {
      method: http.RequestMethod.POST, header: header, extraData: body.buffer, usingCache: false,
      usingProxy: false, maxRedirects: 0, maxLimit: 1048576, connectTimeout: 10000, readTimeout: 30000,
      expectDataType: http.HttpDataType.ARRAY_BUFFER
    };
    const reply = await request.request(address.origin + '/dshm-office/content', options);
    if (reply.responseCode !== 200 || !(reply.result instanceof ArrayBuffer) ||
      reply.result.byteLength > 1048576) { return undefined; }
    return parseJson(util.TextDecoder.create('utf-8', { fatal: true }).decodeToString(new Uint8Array(reply.result)));
  } catch (_err) {
    return undefined;
  } finally {
    request.destroy();
  }
}
