#!/usr/bin/env node
/** 两个导出 GET 的离线传输检查。只提供合成字节和虚拟网络，不读取会话或调用宿主。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import { crc32, deflateRawSync } from 'node:zlib';

const read = name => readFileSync(new URL('../connection/src/main/ets/' + name + '.ets', import.meta.url), 'utf8');
const transport = read('protocol/SessionDownload');
const method = read('protocol/Connection').match(/^  exportSession\([\s\S]+?^  \}/m)?.[0];
assert.ok(method);
assert.match(read('Index'), /export type \{ SessionDownload, SessionDownloadResult \}/);
assert.doesNotMatch(read('Index'), /export .*startSessionDownload/);
const cap = 32 * 1024 * 1024;
const markdown = Buffer.from('# 合成示例\n\n> 测试 😀\n');
const mdHeaders = { 'Content-Type': 'text/markdown; charset=utf-8' };
const zipHeaders = { 'content-type': ['application/zip'] };
const copy = buffer => Uint8Array.from(buffer).buffer;
const flush = () => new Promise(resolve => setImmediate(resolve));

// 模拟 .52 fflate 的流式压缩结构，数据描述符位只出现在本地头中。
function archive(entries) {
  const body = [], directory = [];
  let size = 0;
  for (const [name, data] of entries) {
    const filename = Buffer.from(name);
    const plain = Buffer.from(data);
    const packed = deflateRawSync(plain);
    const flags = filename.length === name.length ? 0 : 0x800;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags | 8, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(filename.length, 26);
    const dd = Buffer.alloc(16);
    dd.writeUInt32LE(0x08074b50, 0);
    dd.writeUInt32LE(crc32(plain), 4);
    dd.writeUInt32LE(packed.length, 8);
    dd.writeUInt32LE(plain.length, 12);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(8, 10);
    dd.copy(central, 16, 4);
    central.writeUInt16LE(filename.length, 28);
    central.writeUInt32LE(size, 42);
    body.push(local, filename, packed, dd);
    directory.push(central, filename);
    size += 30 + filename.length + packed.length + dd.length;
  }
  const index = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(index.length, 12);
  end.writeUInt32LE(size, 16);
  return Buffer.concat([...body, index, end]);
}

const root = ['session.v2.jsonl', '{}\n'];
const zip = archive([root, ['media/sample.png', 'abc'], ['files/ab/abc/测试.txt', 'def'],
  ['attachments-missing.txt', 'missing\n']]);

function compile(source, entry) {
  assert.doesNotMatch(source + entry, /console\.|hilog\.|\.record\(|\.lastError|\.send\(|\.post\(|\.rebind\(|\.exchange\(|\.persistCookies\(/);
  const script = [
    read('protocol/JsonValue'), read('protocol/Cookies').slice(read('protocol/Cookies').indexOf('export class CookieJar')),
    read('protocol/HostAddress').slice(read('protocol/HostAddress').indexOf('const DEFAULT_HTTP_PORT')),
    source.slice(source.indexOf('export interface SessionDownloadResult')), 'new class {', entry,
    'address = parseHostAddress("http://127.0.0.1:8765/__dshm_remote/test-host"); jar = new CookieJar(); mux = {}; }'
  ].join('\n').replaceAll('export ', '');
  return stripTypeScriptTypes(script);
}

function fixture(script, options = {}) {
  const events = new Map(), network = Promise.withResolvers();
  const observed = { requests: 0, destroyed: 0, current: true, timer: undefined };
  const http = {
    RequestMethod: { GET: 'GET' },
    createHttp() {
      return {
        on(event, callback) { events.set(event, callback); },
        requestInStream(url, config) {
          Object.assign(observed, { url, config, requests: observed.requests + 1 });
          return network.promise;
        },
        destroy() { observed.destroyed++; }
      };
    }
  };
  const api = runInNewContext(script, {
    http, util: { TextDecoder: { create: (encoding, settings) => {
      const decoder = new TextDecoder(encoding, settings);
      return { decodeToString: (data, settings) => decoder.decode(data, settings) };
    } } },
    setInterval(callback) { observed.timer = callback; return 4; },
    clearInterval() { observed.timer = undefined; }
  });
  api.jar.merge([{ name: 'only', value: 'synthetic', authority: '127.0.0.1:8765' },
    { name: 'other', value: 'wrong', authority: 'elsewhere.invalid:123' }]);
  if (options.setup) options.setup(api);
  const id = options.id ?? '测试&includeDescendants=true?#';
  const task = api.exportSession(id, options.format ?? 'markdown', () => observed.current);
  return { api, observed, network, task,
    head: headers => events.get('headersReceive')(headers),
    chunk: bytes => events.get('dataReceive')(copy(bytes)),
    end: () => events.get('dataEnd')() };
}

async function verify(source, entry) {
  const script = compile(source, entry);
  const start = options => fixture(script, options);
  async function result(f, error, expected) {
    const value = await Promise.race([f.task.result, flush().then(() => undefined)]);
    assert.ok(value, '未收敛的传输');
    assert.equal(value.ok, error === '');
    assert.equal(value.error, error);
    if (expected) assert.deepEqual(Buffer.from(value.bytes), expected);
    else assert.equal(value.bytes, undefined, '失败不得给出部分内容');
    assert.equal(f.observed.destroyed, f.observed.requests);
    assert.equal(f.observed.timer, undefined);
  }
  for (const [format, bytes, headers] of [['markdown', markdown, mdHeaders], ['zip', zip, zipHeaders]]) {
    for (const first of [true, false]) {
      const f = start({ format });
      const { config, url } = f.observed;
      assert.equal(config.method, 'GET');
      assert.equal(config.usingCache, false);
      assert.equal(config.usingProxy, false);
      assert.equal(config.maxRedirects, 0);
      assert.equal(config.maxLimit, cap);
      assert.equal(config.header.cookie, 'only=synthetic');
      assert.equal(config.header.origin, 'http://127.0.0.1:8765');
      assert.equal(config.header['cache-control'], 'no-store');
      assert.equal(config.header['accept-encoding'], 'identity');
      assert.equal(config.extraData, undefined);
      const route = format === 'zip' ? '/api/session.export' : '/api/session.markdown';
      assert.equal(url, 'http://127.0.0.1:8765/__dshm_remote/test-host' + route + '?sessionId='
        + encodeURIComponent('测试&includeDescendants=true?#') + (format === 'zip' ? '&includeDescendants=false' : ''));
      f.head(first ? headers : { ...headers, 'Content-Length': String(bytes.length) });
      if (first) f.network.resolve(200);
      for (let i = 0; i < bytes.length; i += 3) f.chunk(bytes.subarray(i, i + 3));
      let resolved = false;
      f.task.result.then(() => { resolved = true; });
      await flush();
      assert.equal(resolved, false, '缺少 dataEnd 不得交付');
      f.end();
      if (!first) {
        await flush();
        assert.equal(resolved, false, '缺少成功状态不得交付');
        f.network.resolve(200);
      }
      await result(f, '', bytes);
      f.task.cancel();
      assert.equal(f.observed.destroyed, 1);
    }
  }
  for (const [options, reason] of [
    [{ format: 'http://elsewhere.invalid/' }, 'invalid'], [{ id: '' }, 'invalid'],
    [{ id: 'bad\nid' }, 'invalid'], [{ setup: api => { api.address = undefined; } }, 'invalid'],
    [{ setup: api => { api.address.baseUrl = 'https://elsewhere.invalid'; } }, 'invalid'],
    [{ setup: api => api.jar.replaceAll([]) }, 'denied']
  ]) {
    const f = start(options);
    assert.equal(f.observed.requests, 0);
    await result(f, reason);
  }
  for (const [code, reason] of [[206, 'failed'], [302, 'failed'], [401, 'denied'], [403, 'denied'],
    [404, 'not-found'], [405, 'unavailable'], [413, 'too-large'], [500, 'failed']]) {
    const f = start();
    f.head(mdHeaders);
    f.chunk(markdown);
    f.end();
    f.network.resolve(code);
    await result(f, reason);
    assert.equal(f.observed.requests, 1);
  }
  for (const [change, reason] of [
    [f => f.task.cancel(), 'cancelled'],
    [f => { f.api.address = { ...f.api.address }; }, 'stale'],
    [f => { f.api.mux = {}; }, 'stale'],
    [f => { f.observed.current = false; }, 'stale']
  ]) {
    const f = start();
    f.head(mdHeaders);
    f.chunk(markdown);
    change(f);
    f.observed.timer?.();
    f.end();
    f.network.resolve(200);
    await result(f, reason);
  }
  const cancelled = start();
  cancelled.task.cancel();
  await result(cancelled, 'cancelled');
  const oversized = start();
  oversized.head({ ...mdHeaders, 'Content-Length': String(cap + 1) });
  await result(oversized, 'too-large');
  const streamed = start();
  streamed.head(mdHeaders);
  const block = Buffer.alloc(1024 * 1024);
  for (let i = 0; i < 32; i++) streamed.chunk(block);
  streamed.chunk(Buffer.from('x'));
  await result(streamed, 'too-large');
  for (const [code, reason] of [[2300018, 'failed'], [2300047, 'failed'], [2300063, 'too-large']]) {
    const f = start();
    f.head(mdHeaders);
    f.chunk(markdown);
    f.end();
    f.network.reject({ code, message: 'opaque failure' });
    await result(f, reason);
  }
  const multi = start();
  const largeText = Buffer.from('# ' + 'x'.repeat(131069) + '😀\n');
  multi.head(mdHeaders);
  multi.chunk(largeText);
  multi.end();
  multi.network.resolve(200);
  await result(multi, '', largeText);
  for (const [headers, bytes] of [
    [{}, markdown], [{ 'content-type': 'text/html' }, markdown], [mdHeaders, Buffer.from('not markdown\n')],
    [mdHeaders, markdown.subarray(0, -1)], [mdHeaders, Buffer.from([35, 32, 0xf1, 0x80, 10])],
    [{ ...mdHeaders, 'content-length': '123' }, markdown], [{ ...mdHeaders, 'content-length': 'NaN' }, markdown],
    [{ ...mdHeaders, 'Content-Range': 'bytes 0-15/42' }, markdown],
    [{ 'content-type': 'text/markdown;charset=utf-16' }, markdown]
  ]) {
    const f = start();
    f.head(headers);
    f.chunk(bytes);
    f.end();
    f.network.resolve(200);
    await result(f, 'invalid');
  }
  const changeByte = index => {
    const bad = Buffer.from(zip);
    bad[index] ^= 1;
    return bad;
  };
  const central = zip.readUInt32LE(zip.length - 6);
  for (const bytes of [
    markdown, zip.subarray(0, -1), zip.subarray(0, 39), changeByte(zip.length - 22),
    changeByte(30), changeByte(central + 16), changeByte(central + 20), changeByte(central + 42),
    archive([['wrong.jsonl', '{}\n']]), archive([root, ['subagents/other/session.v2.jsonl', '{}\n']]),
    archive([root, ['files/ab/../test', 'invalid']])
  ]) {
    const f = start({ format: 'zip' });
    f.head(zipHeaders);
    f.chunk(bytes);
    f.end();
    f.network.resolve(200);
    await result(f, 'invalid');
  }
}

await verify(transport, method);
if (process.argv.includes('--self-test')) {
  for (const [from, to] of [
    ['maxRedirects: 0', 'maxRedirects: 30'], ['usingCache: false', 'usingCache: true'],
    ['includeDescendants=false', 'includeDescendants=true'], ['encodeURIComponent(sessionId)', 'sessionId'],
    ['address.baseUrl + route', 'address.origin + route'], ['if (!this.ended ||', 'if (false ||'],
    ['!this.validHeaders ||', 'false ||'], ['this.size !== this.expected', 'false'],
    ['data[data.length - 1] !== 10', 'false'], ['validMarkdown(data)', 'true'],
    ['completeZip(data)', 'true'], ['view.getUint32(descriptor + 4, true) !== view.getUint32(central + 16, true)', 'false'],
    ["this.finish('cancelled');", "this.finish('failed');"], ['this.current()', 'true']
  ]) {
    const broken = transport.replace(from, to);
    assert.notEqual(broken, transport, from);
    await assert.rejects(verify(broken, method), assert.AssertionError, from);
  }
  const changed = method.replace('this.address === address && ', '');
  assert.notEqual(changed, method);
  await assert.rejects(verify(transport, changed), assert.AssertionError);
  console.log('PASS 15 项会话导出传输变异测试');
}
console.log('PASS 固定导出路由、同源鉴权、限流、取消、断流与 ZIP / Markdown 结构校验');
