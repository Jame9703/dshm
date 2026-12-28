/** .52 会话图片上传：原始字节 POST /api/session/uploadFileBinary，不经过 RPC 信封或请求日志。 */
import { http } from '@kit.NetworkKit';
import { util } from '@kit.ArkTS';
import type { CookieJar } from './Cookies';
import type { HostAddress } from './HostAddress';
import {
  getBoolean,
  getField,
  getNumber,
  getRecord,
  getString,
  isRecord,
  parseJson,
  stringifyJson
} from './JsonValue';
import { RemoteFailure, rpcFail, rpcOk, RpcResult } from './RpcTypes';

const UPLOAD_PATH: string = '/api/session/uploadFileBinary';
const MAX_IMAGE_BYTES: number = 16 * 1024 * 1024;
const MAX_RESPONSE_BYTES: number = 1024 * 1024;
const CONTROL_CHARS: RegExp = /[\u0000-\u001F\u007F]/;

function failure(code: string, message: string, details: string = '', httpStatus: number = 0): RpcResult {
  return rpcFail(new RemoteFailure(code, message, details, httpStatus));
}

function staleFailure(): RpcResult {
  return failure('client/stale', '连接已切换，已丢弃图片上传结果');
}

function parseFailure(message: string): RpcResult {
  return rpcFail(RemoteFailure.parse(message));
}

function isCurrent(current: () => boolean): boolean {
  try {
    return current();
  } catch {
    return false;
  }
}

function validAddress(address: HostAddress): boolean {
  return address.authority.length > 0 && address.baseUrl === address.origin + address.pathPrefix
    && address.origin === address.scheme + '://' + address.authority
    && (address.scheme === 'http' || address.scheme === 'https')
    && /^(?:\/[A-Za-z0-9_$.-]+)*$/.test(address.pathPrefix) && !address.pathPrefix.includes('..');
}

function decodedBytes(base64: string, bytes: number): Uint8Array | undefined {
  if (!Number.isSafeInteger(bytes) || bytes < 1 || bytes > MAX_IMAGE_BYTES) { return undefined; }
  if (base64.length !== Math.ceil(bytes / 3) * 4) { return undefined; }
  try {
    const decoded: Uint8Array = new util.Base64Helper().decodeSync(base64);
    return decoded.length === bytes ? decoded : undefined;
  } catch {
    return undefined;
  }
}

function payloadBuffer(data: Uint8Array): ArrayBuffer {
  const buffer: ArrayBuffer = new ArrayBuffer(data.byteLength);
  const view: Uint8Array = new Uint8Array(buffer);
  view.set(data);
  return buffer;
}

function isNonNegativeInteger(value: number | undefined): boolean {
  return value !== undefined && Number.isSafeInteger(value) && value >= 0;
}

function isImageMediaType(value: string | undefined): boolean {
  return value === 'image/png' || value === 'image/jpeg' || value === 'image/webp' || value === 'image/gif';
}

function parseError(parsed: Object): RpcResult {
  const error: Object | undefined = getRecord(parsed, 'error');
  if (error === undefined) {
    return parseFailure('上传失败响应缺少 error');
  }
  const code: string | undefined = getString(error, 'code');
  const message: string | undefined = getString(error, 'message');
  if (code === undefined || message === undefined) {
    return parseFailure('上传失败响应格式无效');
  }
  const detailsRecord: Object | undefined = getRecord(error, 'details');
  const details: string = detailsRecord === undefined ? '' : (stringifyJson(detailsRecord) ?? '');
  return rpcFail(new RemoteFailure(code, message, details));
}

function parseSuccess(parsed: Object): RpcResult {
  const value: Object | undefined = getRecord(parsed, 'value');
  if (value === undefined) {
    return parseFailure('上传成功响应缺少 value');
  }
  const receiptId: string | undefined = getString(value, 'receiptId');
  if (receiptId === undefined || receiptId.length === 0) {
    return parseFailure('上传成功响应缺少 receiptId');
  }
  const image: Object | undefined = getRecord(value, 'image');
  if (image === undefined) {
    return parseFailure('上传成功响应缺少 image');
  }
  const attachmentId: string | undefined = getString(image, 'attachmentId');
  const mediaType: string | undefined = getString(image, 'mediaType');
  const imageBytes: number | undefined = getNumber(image, 'bytes');
  const width: number | undefined = getNumber(image, 'width');
  const height: number | undefined = getNumber(image, 'height');
  if (attachmentId === undefined || attachmentId.length === 0 || mediaType === undefined
    || !isImageMediaType(mediaType) || imageBytes === undefined || width === undefined || height === undefined
    || !isNonNegativeInteger(imageBytes) || !isNonNegativeInteger(width) || !isNonNegativeInteger(height)) {
    return parseFailure('上传成功响应的 image 格式无效');
  }
  const rawName: Object | undefined = getField(image, 'name');
  const imageName: string | undefined = getString(image, 'name');
  if (rawName !== undefined && imageName === undefined) {
    return parseFailure('上传成功响应的 image.name 格式无效');
  }
  const rawOriginal: Object | undefined = getField(image, 'originalDimensions');
  let original: Record<string, Object> | undefined = undefined;
  if (rawOriginal !== undefined) {
    if (!isRecord(rawOriginal)) {
      return parseFailure('上传成功响应的 image.originalDimensions 格式无效');
    }
    const originalWidth: number | undefined = getNumber(rawOriginal, 'width');
    const originalHeight: number | undefined = getNumber(rawOriginal, 'height');
    if (originalWidth === undefined || originalHeight === undefined
      || !isNonNegativeInteger(originalWidth) || !isNonNegativeInteger(originalHeight)) {
      return parseFailure('上传成功响应的 image.originalDimensions 格式无效');
    }
    original = { 'width': originalWidth, 'height': originalHeight };
  }
  const normalizedImage: Record<string, Object> = {
    'attachmentId': attachmentId,
    'mediaType': mediaType,
    'bytes': imageBytes,
    'width': width,
    'height': height
  };
  if (imageName !== undefined) {
    normalizedImage['name'] = imageName;
  }
  if (original !== undefined) {
    normalizedImage['originalDimensions'] = original;
  }
  const normalized: Record<string, Object> = { 'receiptId': receiptId, 'file': normalizedImage };
  return rpcOk(normalized);
}

function parseUploadResponse(text: string): RpcResult {
  const parsed: Object | undefined = parseJson(text);
  if (parsed === undefined || !isRecord(parsed)) {
    return parseFailure('上传响应不是合法 JSON 对象');
  }
  const ok: boolean | undefined = getBoolean(parsed, 'ok');
  if (ok === undefined) {
    return parseFailure('上传响应缺少 ok');
  }
  return ok ? parseSuccess(parsed) : parseError(parsed);
}

/** 内部入口：由 Connection 提供已配置地址、Cookie 与连接身份校验。 */
export async function uploadSessionImage(address: HostAddress | undefined, jar: CookieJar,
  session: string, name: string, mediaType: string, base64: string, bytes: number,
  current: () => boolean): Promise<RpcResult> {
  if (!isCurrent(current)) { return staleFailure(); }
  if (address === undefined) { return rpcFail(RemoteFailure.carrier('未配置 Host 地址')); }
  if (!validAddress(address)) { return failure('client/invalid-request', '无效的 Host 地址'); }
  if (!session.trim() || CONTROL_CHARS.test(session) || !mediaType || CONTROL_CHARS.test(mediaType)
    || CONTROL_CHARS.test(name)) {
    return failure('client/invalid-request', '上传参数无效');
  }
  if (!Number.isSafeInteger(bytes) || bytes < 1) {
    return failure('client/invalid-request', '图片字节数无效');
  }
  if (bytes > MAX_IMAGE_BYTES) {
    return failure('client/too-large', '图片超过 16 MiB 上限');
  }
  const decoded: Uint8Array | undefined = decodedBytes(base64, bytes);
  if (decoded === undefined) {
    return failure('client/invalid-request', '图片 base64 与字节数不匹配');
  }
  let cookie: string | undefined = undefined;
  try {
    cookie = jar.headerFor(address.authority);
  } catch {
    cookie = undefined;
  }
  if (cookie === undefined || cookie.length === 0 || CONTROL_CHARS.test(cookie)) {
    return failure('auth/unauthorized', '未持有会话 cookie');
  }
  let url: string = address.baseUrl + UPLOAD_PATH + '?sessionId=' + encodeURIComponent(session);
  if (name.length > 0) {
    url += '&name=' + encodeURIComponent(name);
  }
  url += '&mediaType=' + encodeURIComponent(mediaType);
  const header: Record<string, string> = {
    'cookie': cookie,
    'origin': address.origin,
    'accept': 'application/json',
    'content-type': 'application/octet-stream',
    'accept-encoding': 'identity',
    'cache-control': 'no-store',
    'content-length': String(bytes)
  };
  const options: http.HttpRequestOptions = {
    method: http.RequestMethod.POST,
    header: header,
    extraData: payloadBuffer(decoded),
    usingCache: false,
    usingProxy: false,
    maxRedirects: 0,
    maxLimit: MAX_RESPONSE_BYTES,
    connectTimeout: 10000,
    readTimeout: 30000,
    expectDataType: http.HttpDataType.STRING
  };
  const request: http.HttpRequest = http.createHttp();
  try {
    const reply: http.HttpResponse = await request.request(url, options);
    if (!isCurrent(current)) { return staleFailure(); }
    const status: number = Number(reply.responseCode);
    if (status !== 200) {
      if (status === 401 || status === 403) {
        return failure('auth/unauthorized', '会话未认证或已过期（HTTP ' + status + '）', '', status);
      }
      if (status === 413) {
        return failure('client/too-large', '图片超过 Host 上限（HTTP 413）', '', status);
      }
      return failure('carrier/transport', '上传失败：HTTP ' + status, '', status);
    }
    const raw: string | Object | ArrayBuffer = reply.result;
    if (typeof raw !== 'string' || raw.length === 0) {
      return parseFailure('上传响应为空');
    }
    return parseUploadResponse(String(raw));
  } catch {
    if (!isCurrent(current)) { return staleFailure(); }
    return rpcFail(RemoteFailure.carrier('上传请求失败'));
  } finally {
    try {
      request.destroy();
    } catch { /* 请求可能已释放 */ }
  }
}