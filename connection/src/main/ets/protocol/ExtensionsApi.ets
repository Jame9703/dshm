import { http } from '@kit.NetworkKit';
import { util } from '@kit.ArkTS';
import type { CookieJar } from './Cookies';
import type { HostAddress } from './HostAddress';
import { getBoolean, getString, parseJson } from './JsonValue';

/**
 * DSHM 扩展（用户技能 / 用户斜杠命令）的本机 Host 管理接口。
 *
 * 对应宿主 `hostcore/app/dshm-extensions.cjs` 的同源 UI 路由：
 *   GET  /dshm-ext/list
 *   POST /dshm-ext/save-skill | delete-skill | save-command | delete-command（JSON）
 *
 * 宿主只接受 127.0.0.1 回环且 Origin/Content-Type 同源校验通过的请求，因此本模块只对本机 Host 生效，
 * 不向远端主机发送任何写请求。响应用 {ok, error} 描述成败。
 */

export interface ExtensionsReply {
  /** HTTP 状态码；0 表示网络失败/未收到有效回应。 */
  status: number;
  /** 解析后的 JSON 对象（宿主回复体）。 */
  value?: Object;
  /** 从宿主回复中取出的 ok 标志。 */
  ok: boolean;
  /** 宿主回复的错误文案（ok=false 时）。 */
  error: string;
}

const EXTENSION_ROUTES: string[] = [
  '/dshm-ext/list',
  '/dshm-ext/save-skill',
  '/dshm-ext/delete-skill',
  '/dshm-ext/save-command',
  '/dshm-ext/delete-command'
];
const MAX_REQUEST_BYTES: number = 300000;
const MAX_RESPONSE_BYTES: number = 524288;

function loopbackHost(address: HostAddress | undefined): boolean {
  if (!address) {
    return false;
  }
  return /^127\.0\.0\.1:\d{1,5}$/.test(address.authority) &&
    address.origin === 'http://' + address.authority && address.baseUrl === address.origin;
}

/** 当前连接是否具备调用扩展管理接口的条件（本机回环 Host + 可用登录态）。 */
export function extensionsHostAvailable(address: HostAddress | undefined, jar: CookieJar): boolean {
  if (!loopbackHost(address) || !address) {
    return false;
  }
  const cookie: string | undefined = jar.headerFor(address.authority);
  return cookie !== undefined && cookie.length > 0 && !/[\r\n]/.test(cookie);
}

async function requestExtensions(address: HostAddress | undefined, jar: CookieJar, route: string,
  method: string, payload: Record<string, Object> | undefined): Promise<ExtensionsReply> {
  const failed: ExtensionsReply = { status: 0, ok: false, error: '当前主机不支持扩展管理接口（仅本机 Host 可用）。' };
  if (!loopbackHost(address) || !address || EXTENSION_ROUTES.indexOf(route) < 0) {
    return failed;
  }
  const cookie: string | undefined = jar.headerFor(address.authority);
  if (cookie === undefined || cookie.length === 0 || /[\r\n]/.test(cookie)) {
    return failed;
  }
  const header: Record<string, string> = {
    'cookie': cookie, 'origin': address.origin, 'accept': 'application/json',
    'accept-encoding': 'identity', 'cache-control': 'no-store'
  };
  let bodyBytes: Uint8Array | undefined = undefined;
  if (method === http.RequestMethod.POST) {
    bodyBytes = new util.TextEncoder().encodeInto(JSON.stringify(payload === undefined ? {} : payload));
    if (bodyBytes.byteLength > MAX_REQUEST_BYTES) {
      return { status: 0, ok: false, error: '提交内容过长，已取消。' };
    }
    header['content-type'] = 'application/json';
    header['content-length'] = String(bodyBytes.byteLength);
  }
  const request = http.createHttp();
  try {
    const options: http.HttpRequestOptions = {
      method: method === http.RequestMethod.POST ? http.RequestMethod.POST : http.RequestMethod.GET,
      header: header, usingCache: false, usingProxy: false, maxRedirects: 0,
      maxLimit: MAX_RESPONSE_BYTES, connectTimeout: 8000, readTimeout: 20000,
      expectDataType: http.HttpDataType.ARRAY_BUFFER
    };
    if (bodyBytes !== undefined) {
      options.extraData = bodyBytes.buffer;
    }
    const reply = await request.request(address.origin + route, options);
    const status: number = reply.responseCode;
    let value: Object | undefined = undefined;
    if (reply.result instanceof ArrayBuffer && reply.result.byteLength <= MAX_RESPONSE_BYTES) {
      try {
        value = parseJson(util.TextDecoder.create('utf-8', { fatal: true }).decodeToString(new Uint8Array(reply.result)));
      } catch (_err) {
        value = undefined;
      }
    }
    const ok: boolean = status === 200 && value !== undefined && getBoolean(value, 'ok') === true;
    const errorText: string = value === undefined ? '' : (getString(value, 'error') ?? '');
    let error: string = '';
    if (!ok) {
      error = errorText.length > 0 ? errorText : `宿主返回异常（状态 ${status}）。`;
      if (status === 403) {
        error = '宿主拒绝了请求（来源校验未通过）。';
      } else if (status === 404) {
        error = '宿主未启用扩展管理接口。';
      }
    }
    return { status: status, value: value, ok: ok, error: error };
  } catch (_err) {
    return { status: 0, ok: false, error: '未能连接本机 Host 的扩展管理接口。' };
  } finally {
    request.destroy();
  }
}

/** 读取用户技能与用户斜杠命令清单（GET /dshm-ext/list）。 */
export async function listUserExtensions(address: HostAddress | undefined, jar: CookieJar): Promise<ExtensionsReply> {
  return await requestExtensions(address, jar, '/dshm-ext/list', http.RequestMethod.GET, undefined);
}

/** 新建或保存一个技能（POST /dshm-ext/save-skill）。 */
export async function saveUserSkill(address: HostAddress | undefined, jar: CookieJar,
  payload: Record<string, Object>): Promise<ExtensionsReply> {
  return await requestExtensions(address, jar, '/dshm-ext/save-skill', http.RequestMethod.POST, payload);
}

/** 删除一个用户技能（POST /dshm-ext/delete-skill）。 */
export async function deleteUserSkill(address: HostAddress | undefined, jar: CookieJar, name: string): Promise<ExtensionsReply> {
  const payload: Record<string, Object> = { 'name': name };
  return await requestExtensions(address, jar, '/dshm-ext/delete-skill', http.RequestMethod.POST, payload);
}

/** 新建或保存一个用户斜杠命令（POST /dshm-ext/save-command）。 */
export async function saveUserCommand(address: HostAddress | undefined, jar: CookieJar,
  payload: Record<string, Object>): Promise<ExtensionsReply> {
  return await requestExtensions(address, jar, '/dshm-ext/save-command', http.RequestMethod.POST, payload);
}

/** 删除一个用户斜杠命令（POST /dshm-ext/delete-command）。 */
export async function deleteUserCommand(address: HostAddress | undefined, jar: CookieJar, name: string): Promise<ExtensionsReply> {
  const payload: Record<string, Object> = { 'name': name };
  return await requestExtensions(address, jar, '/dshm-ext/delete-command', http.RequestMethod.POST, payload);
}
