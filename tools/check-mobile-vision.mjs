#!/usr/bin/env node
/**
 * 手机端图片上传协议回放：在 VM 中运行真实 Connection.uploadImage / ImageUpload.ets，
 * 模拟设备 HTTP 校验请求与响应边界，不联网；并基于真实用户 image 与 read_image 工具块导出可复用样例。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const base = 'connection/src/main/ets/protocol/';
const UPSTREAM = 'dist/core/work/dsh-core-0.3.0-rc.5+dshm.52/node_modules/@deepseek-ai/';
const MEDIA_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const PNG_BYTES = Buffer.from(PNG_BASE64, 'base64');
assert.equal(PNG_BYTES.length, 70);

const IMAGE_NAME = '图 1&2 #最终版.png';
const TOOL_PATH = '/work/设计/' + IMAGE_NAME;
const IMAGE_REF = Object.freeze({
  attachmentId: 'a3f1c9e2b7d45608f0e1d2c3b4a5968778695a4b3c2d1e0f1234567890abcdef',
  mediaType: 'image/png',
  bytes: PNG_BYTES.length,
  width: 1,
  height: 1,
  name: IMAGE_NAME,
  originalDimensions: Object.freeze({ width: 2, height: 2 })
});
const RECEIPT_ID = 'rcpt_7c1e9a2b4d6f8a0c';
const IMAGE_ENVELOPE = /^<path>[^\n]*<\/path>\n<type>image<\/type>\n<content>\n[\s\S]*\n<\/content>$/u;
const TOOL_TEXT = `<path>${TOOL_PATH}</path>\n<type>image</type>\n<content>\nimage/png image, 1x1 px, 70 bytes (downscaled from 2x2 px; multiply coordinates by 2.00 to locate features in the original file)\n</content>`;
const TOOL_CALL_ID = 'call_read_image_1';

/** 可复用样例：真实用户 image 块、read_image 工具消息/调用块、上传成功与业务失败回执。 */
export const VISION_FIXTURES = Object.freeze({
  png: Object.freeze({ base64: PNG_BASE64, bytes: PNG_BYTES.length, mediaType: 'image/png', width: 1, height: 1 }),
  uploadValue: Object.freeze({ receiptId: RECEIPT_ID, image: IMAGE_REF }),
  uploadFailure: Object.freeze({
    ok: false,
    error: { code: 'session/image-invalid', message: '图片无法识别', details: { reason: 'IMAGE_TYPE_UNSUPPORTED', limit: 26214400 } }
  }),
  userImageBlock: Object.freeze({ type: 'image', attachment: IMAGE_REF }),
  toolCallBlock: Object.freeze({ type: 'tool-call', id: TOOL_CALL_ID, name: 'read_image', arguments: JSON.stringify({ file_path: TOOL_PATH }) }),
  toolMessage: Object.freeze({
    id: 'msg_tool_image_1',
    role: 'tool',
    source: Object.freeze({ kind: 'tool', callId: TOOL_CALL_ID }),
    toolCallId: TOOL_CALL_ID,
    isError: false,
    content: Object.freeze([
      Object.freeze({ type: 'text', text: TOOL_TEXT }),
      Object.freeze({ type: 'image', attachment: IMAGE_REF })
    ])
  })
});

function verifyFixtures() {
  const protocol = read(UPSTREAM + 'dsh-client-file-upload/src/protocol.ts');
  const route = read(UPSTREAM + 'dsh-client-file-upload/src/http-route.ts');
  const runtime = read(UPSTREAM + 'dsh-client-file-upload/src/client/runtime.ts');
  const card = read(UPSTREAM + 'dsh-client-ui-tool/src/client/tool/models/image-card-model.ts');
  const readImage = read(UPSTREAM + 'dsh-tool-fs/src/read-image.ts');
  assert.match(protocol, /FILE_UPLOAD_PATH\s*=\s*['"]\/api\/session\/uploadFileBinary['"]/);
  assert.match(route, /application\/octet-stream/);
  assert.match(route, /searchParams\.get\('sessionId'\)/);
  assert.match(route, /searchParams\.get\('mediaType'\)/);
  assert.match(route, /searchParams\.get\('name'\)/);
  for (const type of MEDIA_TYPES) assert.ok(runtime.includes(`'${type}'`), '上游缺少图片类型 ' + type);
  assert.match(runtime, /receiptId/);
  assert.match(runtime, /originalDimensions/);
  assert.match(readImage, /enum:\s*\['image\/png', 'image\/jpeg', 'image\/webp', 'image\/gif'\]/);
  assert.match(card, /const IMAGE_ENVELOPE = \/\^<path>\[\^\\n\]\*<\\\/path>\\n<type>image<\\\/type>\\n<content>\\n\[\\s\\S\]\*\\n<\\\/content>\$\/u/);
  assert.match(readImage, /<type>image<\/type>/);
  assert.ok(IMAGE_ENVELOPE.test(TOOL_TEXT), '工具图片信封不符合上游格式');
  assert.ok(TOOL_TEXT.includes('image/png image, 1x1 px, 70 bytes'));
  assert.deepEqual([...PNG_BYTES.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.deepEqual(VISION_FIXTURES.userImageBlock, { type: 'image', attachment: IMAGE_REF });
  assert.match(VISION_FIXTURES.toolMessage.content[0].text, IMAGE_ENVELOPE);
  assert.deepEqual(VISION_FIXTURES.toolMessage.content[1], { type: 'image', attachment: IMAGE_REF });
  assert.deepEqual(JSON.parse(VISION_FIXTURES.toolCallBlock.arguments), { file_path: TOOL_PATH });
}

function cleanup(source) {
  return source
    .replace(/^import\b[\s\S]*?from\s+['"][^'"]+['"];?/gm, '')
    .replace(/\bexport\s+/g, '');
}

function buildScript(uploadSource, connectionSource) {
  const entry = connectionSource.match(/^  (?:async )?uploadImage\([\s\S]*?^  \}/m);
  assert.ok(entry, 'Connection.uploadImage(session,name,mediaType,base64,bytes) 尚未实现');
  assert.match(entry[0], /uploadImage\s*\(/);
  assert.match(entry[0], /\)\s*:\s*Promise<RpcResult>/);
  const parts = [
    read(base + 'JsonValue.ets'),
    read(base + 'Cookies.ets'),
    read(base + 'HostAddress.ets'),
    read(base + 'RpcTypes.ets'),
    uploadSource,
    'class DeviceConnection {',
    entry[0],
    '  address = parseHostAddress("http://127.0.0.1:8765/__dshm_remote/test-host");',
    '  jar = new CookieJar();',
    '  mux = {};',
    '}',
    '({ api: new DeviceConnection() })'
  ];
  const code = parts.map(cleanup).join('\n');
  try {
    return stripTypeScriptTypes(code);
  } catch (error) {
    return stripTypeScriptTypes(code, { mode: 'transform' });
  }
}

class StrictBase64 {
  static decode(input) {
    if (typeof input !== 'string') throw new Error('base64 must be string');
    if (input.length % 4 !== 0 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(input)) {
      throw new Error('invalid base64');
    }
    const bytes = Buffer.from(input, 'base64');
    if (bytes.toString('base64') !== input) throw new Error('non-canonical base64');
    return new Uint8Array(bytes);
  }
}

const utilMock = {
  Base64Helper: class {
    decodeSync(text) { return StrictBase64.decode(text); }
    async decode(text) { return StrictBase64.decode(text); }
    encodeToStringSync(bytes) { return Buffer.from(bytes).toString('base64'); }
    async encodeToString(bytes) { return Buffer.from(bytes).toString('base64'); }
  },
  TextDecoder: {
    create(encoding = 'utf-8', options) {
      const decoder = new TextDecoder(encoding, options);
      return {
        decodeToString(data) { return decoder.decode(data); },
        decodeWithStream(data) { return decoder.decode(data, { stream: true }); }
      };
    }
  }
};

const plain = value => JSON.parse(JSON.stringify(value));

function createDevice(script, replies, setup) {
  const state = {
    requests: [],
    destroyed: 0,
    replies: [...replies],
    deferred: [],
    events: new Map(),
    api: undefined
  };
  const dataTypes = { STRING: 'string', OBJECT: 'object', ARRAY_BUFFER: 'array_buffer' };
  const makeResponse = (spec, config) => {
    let result = spec.result;
    if (result === undefined) {
      const body = spec.body ?? '';
      result = config && config.expectDataType === dataTypes.ARRAY_BUFFER
        ? Uint8Array.from(Buffer.from(body, 'utf8')).buffer
        : body;
    }
    return {
      responseCode: spec.status ?? 200,
      result,
      header: spec.headers ?? { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
      cookies: spec.cookies ?? ''
    };
  };
  const httpMock = {
    RequestMethod: { GET: 'GET', POST: 'POST' },
    HttpDataType: dataTypes,
    createHttp() {
      return {
        on(type, callback) { state.events.set(type, callback); },
        request(url, config) {
          state.requests.push({ url, config });
          const spec = state.replies.shift();
          if (spec === undefined) throw new Error('未预期的额外 HTTP 请求');
          if (spec.deferred) {
            const deferred = Promise.withResolvers();
            state.deferred.push({ spec, resolve: deferred.resolve, reject: deferred.reject, config });
            return deferred.promise;
          }
          if (spec.reject) return Promise.reject(spec.reject);
          return Promise.resolve(makeResponse(spec, config));
        },
        requestInStream(url, config) {
          state.requests.push({ url, config });
          const spec = state.replies.shift();
          if (spec === undefined) throw new Error('未预期的额外 HTTP 请求');
          if (spec.reject) return Promise.reject(spec.reject);
          queueMicrotask(() => {
            state.events.get('headersReceive')?.(spec.headers ?? { 'content-type': 'application/json; charset=utf-8' });
            state.events.get('dataReceive')?.(Uint8Array.from(Buffer.from(spec.body ?? '', 'utf8')).buffer);
            state.events.get('dataEnd')?.();
          });
          return Promise.resolve(spec.status ?? 200);
        },
        destroy() { state.destroyed++; }
      };
    }
  };
  state.api = runInNewContext(script, {
    http: httpMock, util: utilMock, URL, URLSearchParams,
    setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask
  }).api;
  state.api.jar.merge([
    { name: 'only', value: 'synthetic', authority: '127.0.0.1:8765' },
    { name: 'other', value: 'must-not-leak', authority: '127.0.0.1:9999' }
  ]);
  if (setup) setup(state.api);
  state.resolveNext = spec => {
    const pending = state.deferred.shift();
    if (spec.reject) {
      pending.reject(spec.reject);
      return;
    }
    pending.resolve(makeResponse({ ...pending.spec, ...spec }, pending.config));
  };
  return state;
}

function callUpload(state, args = {}) {
  const {
    session = 'session-01', name = IMAGE_NAME, mediaType = 'image/png',
    base64 = PNG_BASE64, bytes = PNG_BYTES.length
  } = args;
  return state.api.uploadImage(session, name, mediaType, base64, bytes);
}

function assertClean(state) {
  assert.equal(state.destroyed, state.requests.length, '每个请求必须 destroy 恰好一次');
}

function toBuffer(value) {
  if (Object.prototype.toString.call(value) === '[object ArrayBuffer]') return Buffer.from(value);
  if (ArrayBuffer.isView(value)) return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  return undefined;
}

function assertUploadRequest(request, { session = 'session-01', name = IMAGE_NAME, mediaType = 'image/png', body = PNG_BYTES } = {}) {
  const { url, config } = request;
  assert.equal(config.method, 'POST');
  assert.equal(config.usingCache, false);
  assert.equal(config.usingProxy, false);
  assert.equal(config.maxRedirects, 0);
  assert.ok(config.maxLimit >= 65536 && config.maxLimit <= 1024 * 1024);
  assert.ok(Number.isFinite(config.connectTimeout) && config.connectTimeout > 0);
  assert.ok(Number.isFinite(config.readTimeout) && config.readTimeout > 0);
  const header = {};
  for (const [key, value] of Object.entries(config.header ?? {})) header[key.toLowerCase()] = value;
  assert.equal(header['content-type'].split(';')[0].trim().toLowerCase(), 'application/octet-stream');
  assert.equal(header['cookie'], 'only=synthetic');
  assert.equal(header['authorization'], undefined);
  if (header['origin'] !== undefined) assert.equal(header.origin, 'http://127.0.0.1:8765');
  if (header['accept'] !== undefined) assert.match(header.accept, /application\/json/);
  if (header['accept-encoding'] !== undefined) assert.match(header['accept-encoding'], /identity/);
  if (header['cache-control'] !== undefined) assert.match(header['cache-control'], /no-store/);
  if (header['content-length'] !== undefined) assert.equal(Number(header['content-length']), body.length);
  const parsed = new URL(url);
  assert.equal(parsed.origin, 'http://127.0.0.1:8765');
  assert.equal(parsed.pathname, '/__dshm_remote/test-host/api/session/uploadFileBinary');
  const keys = [...parsed.searchParams.keys()];
  assert.deepEqual([...keys].sort(), ['mediaType', ...(name.length > 0 ? ['name'] : []), 'sessionId'].sort());
  assert.equal(new Set(keys).size, keys.length, '查询参数不得重复');
  assert.equal(parsed.searchParams.get('sessionId'), session);
  assert.equal(parsed.searchParams.get('mediaType'), mediaType);
  if (name.length > 0) assert.equal(parsed.searchParams.get('name'), name);
  else assert.ok(parsed.searchParams.get('name') === null || parsed.searchParams.get('name') === '');
  assert.doesNotMatch(url, /[\u0000-\u0020\u007F]/u, 'URL 不得含原始空白或控制字符');
  const sent = toBuffer(config.extraData);
  assert.ok(sent, 'extraData 必须是原始字节 ArrayBuffer');
  assert.ok(sent.equals(body), '上传字节必须与 base64 解码逐字节一致');
}

async function verify(uploadSource, connectionSource) {
  assert.doesNotMatch(uploadSource + connectionSource, /console\.|hilog\.|fetch\(|XMLHttpRequest|\beval\(|new Function/);
  const script = buildScript(uploadSource, connectionSource);
  const successBody = JSON.stringify({ ok: true, value: VISION_FIXTURES.uploadValue });
  const normalizedFile = plain(IMAGE_REF);

  // 1. 正常回放：归一化回执（file 供 projectFileUpload 使用）、请求头、查询编码、字节与销毁
  let device = createDevice(script, [{ status: 200, body: successBody }]);
  let result = await callUpload(device);
  assert.equal(result.ok, true);
  assert.equal(result.error, undefined);
  assert.deepEqual(plain(result.value), { receiptId: RECEIPT_ID, file: normalizedFile });
  assert.equal(device.requests.length, 1);
  assertUploadRequest(device.requests[0]);
  assertClean(device);

  // 2. 会话与文件名的 URL 编码、省略空 name、四种合法图片类型
  const specialSession = '会话/甲&x=1#frag?y=%';
  for (const mediaType of MEDIA_TYPES) {
    const replyImage = { ...normalizedFile, mediaType };
    device = createDevice(script, [{ status: 200, body: JSON.stringify({ ok: true, value: { receiptId: RECEIPT_ID, image: replyImage } }) }]);
    result = await callUpload(device, { session: specialSession, mediaType, name: mediaType === 'image/png' ? IMAGE_NAME : '' });
    assert.equal(result.ok, true, mediaType);
    assertUploadRequest(device.requests[0], {
      session: specialSession, mediaType, name: mediaType === 'image/png' ? IMAGE_NAME : ''
    });
    assert.deepEqual(plain(result.value.file), replyImage);
    assertClean(device);
  }

  // 3. 可选字段缺省时不伪造，且忽略响应中的额外字段（白名单投影）
  const minimal = { attachmentId: 'att-min', mediaType: 'image/jpeg', bytes: 256, width: 4, height: 4 };
  const allBytes = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
  device = createDevice(script, [{ status: 200, body: JSON.stringify({ ok: true, value: { receiptId: 'r-min', image: minimal } }) }]);
  result = await callUpload(device, { name: '', mediaType: 'image/jpeg', base64: allBytes.toString('base64'), bytes: 256 });
  assert.equal(result.ok, true);
  assert.deepEqual(plain(result.value), { receiptId: 'r-min', file: minimal });
  assert.equal(Object.prototype.hasOwnProperty.call(result.value.file, 'name'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(result.value.file, 'originalDimensions'), false);
  assertUploadRequest(device.requests[0], { name: '', mediaType: 'image/jpeg', body: allBytes });
  assertClean(device);

  const extraValue = {
    receiptId: RECEIPT_ID,
    extra: 'private-top',
    image: { ...IMAGE_REF, path: '/private/host.png', previewUri: 'file:///private', data: 'AAAA' }
  };
  device = createDevice(script, [{ status: 200, body: JSON.stringify({ ok: true, value: extraValue }) }]);
  result = await callUpload(device);
  assert.equal(result.ok, true);
  assert.deepEqual(plain(result.value), { receiptId: RECEIPT_ID, file: normalizedFile });
  assert.doesNotMatch(JSON.stringify(result), /private|previewUri|AAAA/);
  assertClean(device);

  // 4. 本地拒绝：参数、base64、字节数、地址与 cookie，均不得发出请求
  const invalidCalls = [
    ['空 session', { session: '' }],
    ['空白 session', { session: '   ' }],
    ['换行 session', { session: 'bad\nid' }],
    ['NUL session', { session: 'bad\u0000id' }],
    ['换行 name', { name: 'bad\nname.png' }],
    ['空 base64', { base64: '', bytes: 0 }],
    ['非法字符 base64', { base64: 'not base64!' }],
    ['错长 base64', { base64: 'QUJ' }],
    ['错误填充 base64', { base64: 'A===', bytes: 1 }],
    ['非规范填充 base64', { base64: 'AB==', bytes: 1 }],
    ['含换行 base64', { base64: PNG_BASE64 + '\n' }],
    ['data URI 前缀', { base64: 'data:image/png;base64,' + PNG_BASE64 }],
    ['非标准字母表', { base64: PNG_BASE64.replace('+', '-') }],
    ['字节数偏小', { bytes: PNG_BYTES.length - 1 }],
    ['字节数偏大', { bytes: PNG_BYTES.length + 1 }],
    ['字节数为零', { bytes: 0 }],
    ['字节数为负', { bytes: -1 }],
    ['字节数小数', { bytes: 1.5 }],
    ['字节数超出安全整数', { bytes: 2 ** 53 }],
    ['超过 16 MiB', { bytes: 16 * 1024 * 1024 + 1 }]
  ];
  for (const [label, args] of invalidCalls) {
    device = createDevice(script, []);
    result = await callUpload(device, args);
    assert.equal(result.ok, false, label);
    assert.ok(result.error && typeof result.error.code === 'string' && result.error.code.length > 0, label);
    assert.equal(result.value, undefined, label);
    assert.equal(device.requests.length, 0, label + ' 不应发请求');
    assertClean(device);
  }
  device = createDevice(script, []);
  device.api.jar.replaceAll([]);
  result = await callUpload(device);
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'auth/unauthorized');
  assert.equal(device.requests.length, 0);
  device = createDevice(script, []);
  device.api.jar.replaceAll([{ name: 'bad', value: 'x\r\ny', authority: '127.0.0.1:8765' }]);
  result = await callUpload(device);
  assert.equal(result.ok, false);
  assert.equal(device.requests.length, 0);
  for (const [label, patch] of [
    ['缺地址', api => { api.address = undefined; }],
    ['篡改 baseUrl', api => { api.address = { ...api.address, baseUrl: 'https://evil.invalid/x' }; }],
    ['篡改 origin', api => { api.address = { ...api.address, origin: 'https://evil.invalid' }; }],
    ['非法 scheme', api => { api.address = { ...api.address, scheme: 'file' }; }],
    ['路径含 ..', api => { api.address = { ...api.address, pathPrefix: '/a/../b' }; }]
  ]) {
    device = createDevice(script, [], patch);
    result = await callUpload(device);
    assert.equal(result.ok, false, label);
    assert.equal(device.requests.length, 0, label + ' 不应发请求');
    assertClean(device);
  }

  // 5. 非法 mediaType：允许本地拒绝，也允许交由 Host 以业务失败返回；绝不成功
  for (const mediaType of ['image/svg+xml', 'IMAGE/PNG', 'image/png; charset=utf-8', 'text/plain', 'image/bmp', '']) {
    const failure = { ok: false, error: { code: 'session/image-invalid', message: '不支持的图片类型', details: { reason: 'IMAGE_TYPE_UNSUPPORTED' } } };
    device = createDevice(script, [{ status: 200, body: JSON.stringify(failure) }]);
    result = await callUpload(device, { mediaType });
    assert.equal(result.ok, false, mediaType);
    assert.equal(result.value, undefined, mediaType);
    assert.ok(device.requests.length <= 1, mediaType);
    if (device.requests.length === 1) {
      assert.equal(new URL(device.requests[0].url).searchParams.get('mediaType'), mediaType);
    }
    assertClean(device);
  }

  // 6. HTTP 200 业务失败与畸形响应：绝不 reject，绝不误判成功
  device = createDevice(script, [{ status: 200, body: JSON.stringify(VISION_FIXTURES.uploadFailure) }]);
  result = await callUpload(device);
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'session/image-invalid');
  assert.equal(result.error.message, '图片无法识别');
  assert.equal(typeof result.error.details, 'string');
  assert.deepEqual(JSON.parse(result.error.details), VISION_FIXTURES.uploadFailure.error.details);
  assert.equal(result.value, undefined);
  assertClean(device);

  const badImage = (patch) => JSON.stringify({ ok: true, value: { receiptId: 'r', image: { ...minimal, ...patch } } });
  const malformed = [
    '', 'not json', '<html>err</html>', 'null', '[]', '"ok"', '{"ok":true', '{"ok":true} trailing',
    '{"ok":true,"value":null}', '{"ok":true,"value":{}}', '{"ok":false}',
    '{"ok":false,"error":{}}', '{"ok":false,"error":"oops"}',
    '{"ok":false,"error":{"code":1,"message":"x","details":{}}}',
    '{"ok":false,"error":{"code":"x","message":1,"details":{}}}',
    '{"ok":"true","value":{"receiptId":"r","image":' + JSON.stringify(minimal) + '}}',
    JSON.stringify({ ok: true, value: { receiptId: 1, image: minimal } }),
    JSON.stringify({ ok: true, value: { receiptId: '', image: minimal } }),
    JSON.stringify({ ok: true, value: { receiptId: 'r' } }),
    JSON.stringify({ ok: true, value: { receiptId: 'r', image: null } }),
    JSON.stringify({ ok: true, value: { receiptId: 'r', image: {} } }),
    badImage({ attachmentId: undefined }),
    badImage({ attachmentId: 42 }),
    badImage({ attachmentId: '' }),
    badImage({ mediaType: undefined }),
    badImage({ mediaType: 'image/svg+xml' }),
    badImage({ mediaType: 'IMAGE/PNG' }),
    badImage({ bytes: -1 }),
    badImage({ bytes: 1.5 }),
    badImage({ bytes: '256' }),
    badImage({ width: -1 }),
    badImage({ width: 1.5 }),
    badImage({ height: undefined }),
    badImage({ name: 42 }),
    badImage({ name: null }),
    badImage({ originalDimensions: { width: 2 } }),
    badImage({ originalDimensions: { width: 2, height: '2' } }),
    badImage({ originalDimensions: { width: -1, height: 2 } }),
    badImage({ originalDimensions: '2x2' }),
    badImage({ originalDimensions: null })
  ];
  for (const body of malformed) {
    device = createDevice(script, [{ status: 200, body }]);
    result = await callUpload(device);
    assert.equal(result.ok, false, '畸形响应必须失败：' + body);
    assert.ok(result.error && typeof result.error.code === 'string' && result.error.code.length > 0, body);
    assert.equal(result.value, undefined, body);
    assert.equal(device.requests.length, 1, body);
    assertClean(device);
  }
  for (const spec of [
    { status: 200, body: '', result: '' },
    { status: 200, body: 'ignored', result: new Uint8Array([1, 2, 3]) }
  ]) {
    device = createDevice(script, [spec]);
    result = await callUpload(device);
    assert.equal(result.ok, false);
    assert.equal(result.value, undefined);
    assertClean(device);
  }

  // 7. 非 200 状态、网络拒绝与连接切换：单次请求、失败语义、销毁
  for (const [status, code] of [[302, 'carrier/transport'], [400, 'carrier/transport'], [401, 'auth/unauthorized'],
    [403, 'auth/unauthorized'], [404, 'carrier/transport'], [405, 'carrier/transport'], [413, 'client/too-large'],
    [415, 'carrier/transport'], [500, 'carrier/transport']]) {
    device = createDevice(script, [{ status, body: 'plain failure' }]);
    result = await callUpload(device);
    assert.equal(result.ok, false, String(status));
    assert.equal(result.error.code, code, String(status));
    assert.equal(result.error.httpStatus, status, String(status));
    assert.equal(device.requests.length, 1, String(status));
    assertClean(device);
  }
  device = createDevice(script, [{ reject: { code: 2300018, message: 'network down' } }]);
  result = await callUpload(device);
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'carrier/transport');
  assert.equal(result.error.httpStatus, 0);
  assert.equal(device.requests.length, 1);
  assertClean(device);

  for (const switchConnection of [
    api => { api.address = { ...api.address }; },
    api => { api.mux = {}; }
  ]) {
    device = createDevice(script, [{ deferred: true, status: 200, body: successBody }]);
    const pending = callUpload(device);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(device.requests.length, 1);
    switchConnection(device.api);
    device.resolveNext({ status: 200, body: successBody });
    result = await pending;
    assert.equal(result.ok, false);
    assert.equal(result.error.code, 'client/stale');
    assert.equal(result.value, undefined);
    assertClean(device);
  }
  device = createDevice(script, [{ deferred: true, reject: { code: 2300018, message: 'late failure' } }]);
  const pendingReject = callUpload(device);
  await new Promise(resolve => setImmediate(resolve));
  device.api.address = { ...device.api.address };
  device.resolveNext({ reject: { code: 2300018, message: 'late failure' } });
  result = await pendingReject;
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'client/stale');
  assertClean(device);
}

async function selfTest(uploadSource, connectionSource) {
  const uploadMutations = [
    ['/api/session/uploadFileBinary', '/api/session/uploadFile'],
    ["'application/octet-stream'", "'application/json'"],
    ["'image/webp'", "'image/x-webp'"],
    ['http.RequestMethod.POST', 'http.RequestMethod.GET'],
    [/maxRedirects:\s*0/, 'maxRedirects: 5'],
    [/usingCache:\s*false/, 'usingCache: true'],
    [/usingProxy:\s*false/, 'usingProxy: true'],
    [/status\s*!==\s*200/, 'status !== 201'],
    [/'cookie':\s*cookie/, "'x-cookie': cookie"],
    [/'content-length':\s*String\(bytes\)/, "'content-length': String(bytes + 1)"],
    [/extraData:\s*payloadBuffer\(decoded\)/, 'extraData: base64'],
    ['bytes > MAX_IMAGE_BYTES', 'bytes > 1'],
    ["'receiptId'", "'receiptID'"],
    ["'attachmentId'", "'attachmentID'"],
    ["'originalDimensions'", "'originalDimension'"],
    ['CONTROL_CHARS.test(session)', 'false'],
    ['address.baseUrl === address.origin + address.pathPrefix', 'true'],
    ['return current();', 'return true;']
  ];
  for (const [find, replace] of uploadMutations) {
    const mutant = typeof find === 'string' ? uploadSource.replaceAll(find, replace) : uploadSource.replace(find, replace);
    assert.notEqual(mutant, uploadSource, 'self-test 变异未命中：' + String(find));
    await assert.rejects(() => verify(mutant, connectionSource), assert.AssertionError, String(find));
  }
  const connectionMutant = connectionSource.replaceAll('this.address === address && this.mux === mux', 'true');
  assert.notEqual(connectionMutant, connectionSource, 'self-test 变异未命中：连接身份校验');
  await assert.rejects(() => verify(uploadSource, connectionMutant), assert.AssertionError, '连接身份校验');
}

verifyFixtures();
console.log('PASS 上游 dsh-client-file-upload 协议与真实用户 image / read_image 工具块样例');
const uploadSource = read(base + 'ImageUpload.ets');
const connectionSource = read(base + 'Connection.ets');
await verify(uploadSource, connectionSource);
if (process.argv.includes('--self-test')) {
  await selfTest(uploadSource, connectionSource);
}
console.log('PASS 手机图片上传协议回放、回执白名单、取消/陈旧连接、状态映射与自检反例');