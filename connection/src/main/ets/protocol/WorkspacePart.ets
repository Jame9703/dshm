import { http } from '@kit.NetworkKit';
import { util } from '@kit.ArkTS';
import { getArray, getString, getRecord, getBoolean, getNumber, getField, parseJson } from './JsonValue';

// .52 fullResponse 按 bytes-0、metadata 顺序写入 FormData。用 stat 长度定位分隔线，
// 不扫描、解码或记录用户文件正文，也不允许拼接第二个数据段。
function asciiAt(bytes: Uint8Array, start: number, text: string): boolean {
  if (start < 0 || start + text.length > bytes.length) { return false; }
  for (let i = 0; i < text.length; i++) {
    if (bytes[start + i] !== text.charCodeAt(i)) { return false; }
  }
  return true;
}

function partStart(bytes: Uint8Array, start: number, boundary: string, name: string): number {
  if (!asciiAt(bytes, start, boundary + '\r\n')) { return -1; }
  const first = start + boundary.length + 2;
  let header: string = '';
  for (let i = first; i < Math.min(first + 1024, bytes.length); i++) {
    if (asciiAt(bytes, i, '\r\n\r\n')) {
      const lines = header.split('\r\n');
      if (lines.length > 2 || (lines.length === 2 && !/^content-type: application\/octet-stream$/i.test(lines[1]))) {
        return -1;
      }
      const match = /^content-disposition: form-data; name="([a-z0-9-]+)"(?:; filename="blob")?$/i.exec(lines[0]);
      return match && match[1] === name ? i + 4 : -1;
    }
    header += String.fromCharCode(bytes[i]);
  }
  return -1;
}

export function workspacePart(bytes: Uint8Array, mime: string, id: string, path: string, version: string,
  size: number): Uint8Array | undefined {
  const match = /^multipart\/form-data;\s*boundary=([A-Za-z0-9_-]{1,70})$/i.exec(mime.trim());
  if (!match || !Number.isSafeInteger(size) || size < 1 || bytes.length > size + 65536) { return undefined; }
  const boundary = '--' + match[1];
  const start = partStart(bytes, 0, boundary, 'bytes-0');
  if (start < 0 || !asciiAt(bytes, start + size, '\r\n')) { return undefined; }
  const meta = partStart(bytes, start + size + 2, boundary, 'metadata');
  const endMark = '\r\n' + boundary + '--';
  const end = bytes.length - endMark.length - (asciiAt(bytes, bytes.length - 2, '\r\n') ? 2 : 0);
  if (meta < 0 || meta >= end || !asciiAt(bytes, end, endMark)) { return undefined; }
  const decoder = util.TextDecoder.create('utf-8', { fatal: true });
  const envelope = parseJson(decoder.decodeToString(bytes.subarray(meta, end)));
  const parts = getArray(envelope, 'attachments');
  const result = getRecord(envelope, 'result');
  const value = getRecord(result, 'value');
  if (getString(envelope, 'type') !== 'server-response' || getString(envelope, 'rpcId') !== id ||
    !parts || parts.length !== 1 || getString(parts[0], 'part') !== 'bytes-0' ||
    getString(parts[0], 'codec') !== 'bytes' || JSON.stringify(getArray(parts[0], 'path')) !== '["data"]' ||
    getBoolean(result, 'ok') !== true || getField(value, 'data') !== null ||
    getString(value, 'absolutePath') !== path || getString(value, 'version') !== version ||
    getNumber(value, 'bytes') !== size || getNumber(value, 'offset') !== 0 || getBoolean(value, 'eof') !== true) {
    return undefined;
  }
  return bytes.slice(start, start + size);
}

export async function workspacePost(url: string, body: string, cookie: string, id: string,
  path: string, version: string, size: number): Promise<Uint8Array | undefined> {
  if (!cookie || !Number.isSafeInteger(size) || size < 1 || size > 16 * 1024 * 1024) { return undefined; }
  const request = http.createHttp();
  try {
    const header: Record<string, string> = {
      'cookie': cookie, 'content-type': 'application/json', 'accept-encoding': 'identity',
      'accept': 'multipart/form-data, application/json'
    };
    const options: http.HttpRequestOptions = {
      method: http.RequestMethod.POST, header: header, extraData: body, usingCache: false, usingProxy: false,
      maxRedirects: 0, maxLimit: size + 65536, connectTimeout: 10000, readTimeout: 30000,
      expectDataType: http.HttpDataType.ARRAY_BUFFER
    };
    const reply = await request.request(url, options);
    if (reply.responseCode !== 200 || !(reply.result instanceof ArrayBuffer)) { return undefined; }
    let mime = '';
    for (const key of Object.keys(reply.header)) {
      if (key.toLowerCase() !== 'content-type') { continue; }
      if (mime) { return undefined; }
      const list = getArray(reply.header, key);
      mime = getString(reply.header, key) ?? (list?.length === 1 ? String(list[0]) : '');
    }
    return workspacePart(new Uint8Array(reply.result), mime, id, path, version, size);
  } catch (err) {
    return undefined;
  } finally {
    request.destroy();
  }
}
