#!/usr/bin/env node
/** 两个变更审阅 GET 的离线传输检查。只提供合成 JSON 和虚拟网络，不读取会话或调用宿主。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { createContext, runInContext } from 'node:vm';

const read = name => readFileSync(new URL('../connection/src/main/ets/' + name + '.ets', import.meta.url), 'utf8');
const transport = read('protocol/ChangeReview');
const connection = read('protocol/Connection');
const method = connection.match(/^  async readChangeReview\([\s\S]+?^  \}/m)?.[0];
assert.ok(method);
assert.match(method, /index: number = -1\): Promise<Object \| undefined>/);
assert.doesNotMatch(transport + method,
  /console\.|hilog\.|\.record\(|\.lastError|\.send\(|\.post\(|\.rebind\(|\.exchange\(|\.persistCookies\(/);
assert.doesNotMatch(transport, /fetch\(|XMLHttpRequest|https?:\/\/|127\.0\.0\.1|localhost/);
assert.equal(transport.match(/\/api\//g)?.length, 2);

const MAX = 2 * 1024 * 1024;
const NO_INDEX = Symbol('default-index');
const PENDING = Symbol('pending');

function compile(source, entry) {
  const json = read('protocol/JsonValue');
  const cookies = read('protocol/Cookies');
  const host = read('protocol/HostAddress');
  const script = [
    json,
    cookies.slice(cookies.indexOf('export class CookieJar')),
    host.slice(host.indexOf('const DEFAULT_HTTP_PORT')),
    source,
    'new class {',
    entry,
    'address = parseHostAddress("http://127.0.0.1:8765/__dshm_remote/test-host");',
    'jar = new CookieJar();',
    'mux = {};',
    '}'
  ].join('\n');
  return stripTypeScriptTypes(script.replace(/^import [^;]+;/gm, '').replaceAll('export ', ''));
}

function fixture(script, options = {}) {
  const network = Promise.withResolvers();
  const observed = { requests: 0, destroyed: 0, url: '', config: undefined };
  const http = {
    RequestMethod: { GET: 'GET', POST: 'POST' },
    HttpDataType: { ARRAY_BUFFER: 'ARRAY_BUFFER' },
    createHttp() {
      if (options.throwCreate) throw new Error('opaque create failure');
      return {
        request(url, config) {
          observed.url = url;
          observed.config = config;
          observed.requests++;
          return network.promise;
        },
        destroy() { observed.destroyed++; }
      };
    }
  };
  const sandbox = {
    http,
    util: { TextDecoder: { create: (encoding, settings) => {
      const decoder = new TextDecoder(encoding, settings);
      return { decodeToString: data => decoder.decode(data) };
    } } }
  };
  const context = createContext(sandbox);
  const api = runInContext(script, context);
  const makeBuffer = runInContext(
    '(bytes) => { const out = new ArrayBuffer(bytes.length); new Uint8Array(out).set(bytes); return out; }', context);
  api.jar.merge([
    { name: 'only', value: 'synthetic', authority: '127.0.0.1:8765' },
    { name: 'other', value: 'wrong', authority: 'elsewhere.invalid:123' }
  ]);
  return {
    api, observed, network,
    call: (sessionId, seq, index) => index === NO_INDEX
      ? api.readChangeReview(sessionId, seq) : api.readChangeReview(sessionId, seq, index),
    reply: (status, result) => network.resolve({
      responseCode: status,
      result: typeof result === 'string' || result === null ? result : makeBuffer(result)
    }),
    json: value => network.resolve({
      responseCode: 200, result: makeBuffer(Buffer.from(JSON.stringify(value)))
    })
  };
}

async function settle(promise) {
  const value = await Promise.race([
    promise,
    new Promise(resolve => setImmediate(() => resolve(PENDING)))
  ]);
  assert.notEqual(value, PENDING, '请求未收敛');
  return value;
}

async function verify(source, entry) {
  const script = compile(source, entry);
  const base = 'http://127.0.0.1:8765/__dshm_remote/test-host';
  const id = "测试 &?#/!()*~'";
  const summary = {
    turn: 1, cwd: '/w', files: [{ path: 'a', display: 'a', added: 1, deleted: 0 }],
    total: 1, added: 1, deleted: 0
  };
  const diff = {
    kind: 'text', path: 'a', display: 'a', before: false, after: true, coarse: false,
    hunks: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 1, lines: ['+x'] }]
  };
  const huge = Buffer.from('{"x":"' + 'a'.repeat(MAX) + '"}');
  assert.ok(huge.length > MAX);

  for (const [index, route, payload, seq] of [
    [NO_INDEX, 'summary', summary, 7], [-1, 'summary', summary, 0],
    [0, 'diff', diff, 7], [12, 'diff', diff, 7]
  ]) {
    const f = fixture(script);
    const task = f.call(id, seq, index);
    const { config, url } = f.observed;
    const query = new URLSearchParams({ sessionId: id, seq: String(seq) });
    if (route === 'diff') query.set('index', String(index));
    assert.equal(url, base + (route === 'summary' ? '/api/changes.summary?' : '/api/changes.diff?') + query);
    assert.equal(config.method, 'GET');
    assert.equal(config.usingCache, false);
    assert.equal(config.usingProxy, false);
    assert.equal(config.maxRedirects, 0);
    assert.equal(config.maxLimit, MAX);
    assert.equal(config.connectTimeout, 10000);
    assert.equal(config.readTimeout, 30000);
    assert.equal(config.extraData, undefined);
    assert.deepEqual(JSON.parse(JSON.stringify(config.header)), {
      cookie: 'only=synthetic', origin: 'http://127.0.0.1:8765', 'accept-encoding': 'identity',
      'cache-control': 'no-store', accept: 'application/json'
    });
    f.json(payload);
    const value = await settle(task);
    assert.ok(value);
    assert.deepEqual(JSON.parse(JSON.stringify(value)), payload);
    assert.equal(f.observed.destroyed, 1);
  }

  for (const status of [201, 204, 206, 301, 302, 401, 403, 404, 405, 413, 500, 503]) {
    const f = fixture(script);
    const task = f.call(id, 7, NO_INDEX);
    f.reply(status, Buffer.from(JSON.stringify(summary)));
    assert.equal(await settle(task), undefined, '非 200 必须丢弃');
    assert.equal(f.observed.requests, 1);
    assert.equal(f.observed.destroyed, 1);
  }
  for (const respond of [
    f => f.network.resolve({ responseCode: 200, result: JSON.stringify(summary) }),
    f => f.network.resolve({ responseCode: 200, result: null }),
    f => f.reply(200, Buffer.alloc(0)),
    f => f.reply(200, Buffer.from('{')),
    f => f.reply(200, Buffer.from([0x7b, 0x22, 0x78, 0x22, 0x3a, 0x22, 0xff, 0x22, 0x7d])),
    f => f.reply(200, Buffer.from('[]')),
    f => f.reply(200, Buffer.from('null')),
    f => f.reply(200, Buffer.from('"text"')),
    f => f.reply(200, Buffer.from('123')),
    f => f.reply(200, huge)
  ]) {
    const f = fixture(script);
    const task = f.call(id, 7, NO_INDEX);
    respond(f);
    assert.equal(await settle(task), undefined, '非法或超限响应必须丢弃');
    assert.equal(f.observed.destroyed, 1);
  }
  for (const fail of [
    f => f.network.reject({ code: 2300063, message: 'opaque failure' }),
    f => f.network.reject(new Error('opaque'))
  ]) {
    const f = fixture(script);
    const task = f.call(id, 7, NO_INDEX);
    fail(f);
    assert.equal(await settle(task), undefined);
    assert.equal(f.observed.destroyed, 1);
  }
  const thrown = fixture(script, { throwCreate: true });
  assert.equal(await settle(thrown.call(id, 7, NO_INDEX)), undefined);

  for (const [setup, sessionId, seq, index] of [
    [f => { f.api.address = undefined; }, id, 7, NO_INDEX],
    [f => { f.api.address = { ...f.api.address, baseUrl: 'https://elsewhere.invalid' }; }, id, 7, NO_INDEX],
    [f => { f.api.address = { ...f.api.address, origin: 'http://elsewhere.invalid' }; }, id, 7, NO_INDEX],
    [f => { f.api.address = { ...f.api.address, baseUrl: f.api.address.origin }; }, id, 7, NO_INDEX],
    [f => { f.api.address = { ...f.api.address, pathPrefix: '/../x', baseUrl: f.api.address.origin + '/../x' }; }, id, 7, NO_INDEX],
    [f => { f.api.address = { ...f.api.address, pathPrefix: '/a b', baseUrl: f.api.address.origin + '/a b' }; }, id, 7, NO_INDEX],
    [f => {
      const origin = 'ftp://127.0.0.1:8765';
      f.api.address = { ...f.api.address, scheme: 'ftp', origin, baseUrl: origin + f.api.address.pathPrefix };
    }, id, 7, NO_INDEX],
    [f => {}, '', 7, NO_INDEX],
    [f => {}, '   ', 7, NO_INDEX],
    [f => {}, 'bad\nid', 7, NO_INDEX],
    [f => {}, 'bad\x7fid', 7, NO_INDEX],
    [f => {}, id, -1, NO_INDEX],
    [f => {}, id, 1.5, NO_INDEX],
    [f => {}, id, NaN, NO_INDEX],
    [f => {}, id, Infinity, NO_INDEX],
    [f => {}, id, Number.MAX_SAFE_INTEGER + 1, NO_INDEX],
    [f => {}, id, '7', NO_INDEX],
    [f => {}, id, 7, -2],
    [f => {}, id, 7, 1.5],
    [f => {}, id, 7, NaN],
    [f => {}, id, 7, '0'],
    [f => { f.api.jar.replaceAll([]); }, id, 7, NO_INDEX],
    [f => {
      f.api.jar.merge([{ name: 'bad', value: 'x\ninjected', authority: '127.0.0.1:8765' }]);
    }, id, 7, NO_INDEX]
  ]) {
    const f = fixture(script);
    setup(f);
    assert.equal(await settle(f.call(sessionId, seq, index)), undefined);
    assert.equal(f.observed.requests, 0, '非法输入不得发起请求');
    assert.equal(f.observed.destroyed, 0);
  }

  for (const change of [
    f => { f.api.address = { ...f.api.address }; },
    f => { f.api.address = undefined; },
    f => { f.api.mux = {}; },
    f => { f.api.mux = undefined; }
  ]) {
    const f = fixture(script);
    const task = f.call(id, 7, NO_INDEX);
    assert.equal(f.observed.requests, 1);
    change(f);
    f.json(summary);
    assert.equal(await settle(task), undefined, '重连或切换后的旧回包必须拒绝');
    assert.equal(f.observed.destroyed, 1);
  }
}

await verify(transport, method);
if (process.argv.includes('--self-test')) {
  const mutations = [
    ['maxRedirects: 0', 'maxRedirects: 5'],
    ['usingCache: false', 'usingCache: true'],
    ['usingProxy: false', 'usingProxy: true'],
    ['maxLimit: MAX_BYTES', 'maxLimit: 8 * 1024 * 1024'],
    ['const MAX_BYTES: number = 2 * 1024 * 1024;', 'const MAX_BYTES: number = 4 * 1024 * 1024;'],
    ['if (data.length === 0 || data.length > MAX_BYTES) { return undefined; }',
      'if (data.length === 0) { return undefined; }'],
    ['connectTimeout: CONNECT_TIMEOUT_MS', 'connectTimeout: 0'],
    ['readTimeout: READ_TIMEOUT_MS', 'readTimeout: 0'],
    ['if (reply.responseCode !== 200 ||', 'if (false ||'],
    ['address.baseUrl + route', 'address.origin + route'],
    ["'/api/changes.summary?'", "'/api/changes.other?'"],
    ["'/api/changes.diff?'", "'/api/changes.other?'"],
    ["'sessionId=' + formEncode(sessionId)", "'sessionId=' + sessionId"],
    ["out += '+';", "out += '%20';"],
    ['if (!sessionId.trim() ||', 'if (false ||'],
    ['|| /[\\u0000-\\u001F\\u007F]/.test(sessionId)', '|| false'],
    ['if (!Number.isSafeInteger(seq) || seq < 0) { return undefined; }',
      'if (!Number.isSafeInteger(seq)) { return undefined; }'],
    ['if (!Number.isSafeInteger(index) || index < -1) { return undefined; }',
      'if (!Number.isSafeInteger(index)) { return undefined; }'],
    ['address.baseUrl !== address.origin + address.pathPrefix', 'false'],
    ["(address.scheme !== 'http' && address.scheme !== 'https')", 'false'],
    ["|| !/^(?:\\/[A-Za-z0-9_$.-]+)*$/.test(address.pathPrefix)", '|| false'],
    ["|| address.pathPrefix.includes('..')", '|| false'],
    ['if (!cookie || /[\\r\\n]/.test(cookie)) { return undefined; }',
      'if (!cookie) { return undefined; }'],
    ['return current();', 'return true;'],
    ['request?.destroy();', 'undefined;'],
    ['const parsed: Object | undefined = parseJson(decoder.decodeToString(data));',
      'const parsed: Object | undefined = undefined;'],
    ['if (parsed === undefined || !isRecord(parsed) || !currentValid(current))',
      'if (parsed === undefined || !currentValid(current))'],
    ["util.TextDecoder.create('utf-8', { fatal: true })",
      "util.TextDecoder.create('utf-8', { fatal: false })"],
    ["'cache-control': 'no-store'", "'cache-control': 'no-cache'"],
    ["'accept-encoding': 'identity'", "'accept-encoding': 'gzip'"],
    ["'accept': 'application/json'", "'accept': '*/*'"],
    ['method: http.RequestMethod.GET', 'method: http.RequestMethod.POST'],
    ['index < 0 ?', 'index > 0 ?']
  ];
  for (const [from, to] of mutations) {
    const broken = transport.replace(from, to);
    assert.notEqual(broken, transport, from);
    await assert.rejects(verify(broken, method), assert.AssertionError, from);
  }
  for (const [from, to] of [
    ['this.address === address && ', ''],
    [' && this.mux === mux', ''],
    ['index: number = -1', 'index: number = 0']
  ]) {
    const broken = method.replace(from, to);
    assert.notEqual(broken, method, from);
    await assert.rejects(verify(transport, broken), assert.AssertionError, from);
  }
  console.log(`PASS ${mutations.length + 3} 项变更审阅传输变异测试`);
}
console.log('PASS 变更审阅固定路由、同源 cookie、远端前缀、重定向/限额/超时、旧回包拒绝与异常丢弃');