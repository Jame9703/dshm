#!/usr/bin/env node
/** 只读导出组件源码。下载、Picker、文件描述符及所有内容均在内存中模拟。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { Script } from 'node:vm';

const source = readFileSync(new URL('../phone/src/main/ets/mobile/MobileSessionExport.ets', import.meta.url), 'utf8');
const target = 'file://picker/approved%20target';
const markdownText = '# 合成会话\n\n测试 😀\n';
const markdown = new TextEncoder().encode(markdownText).buffer;
const archive = new Uint8Array([80, 75, 3, 4, 0, 255, 1, 2]).buffer;
const ok = bytes => ({ ok: true, error: '', bytes });
const broken = () => new Error('synthetic failure');
const opened = ['open', 'truncate', 'write', 'fsync', 'stat', 'close'];
const tick = () => new Promise(resolve => setImmediate(resolve));

function compile(src) {
  const end = src.indexOf('  @Builder');
  const body = src.slice(src.indexOf('async function writeExport'), end);
  assert.match(body, /export struct MobileSessionExport/);
  const ui = src.slice(end);
  assert.match(ui, /\.enabled\(!this\.busy\(\) && this\.phase !== 'stale'\)[\s\S]*?this\.saveFile\(\)/);
  assert.doesNotMatch(ui, /this\.prepare\(|mobile_export_prepare|Text\(this\.title\)/);
  assert.match(ui, /mobile_export_privacy[\s\S]*mobile_export_md_privacy/);
  assert.equal(ui.match(/systemMaterial\(actionButtonMaterial/g)?.length, 2);
  assert.doesNotMatch(body, /\b(?:hilog|console|persistPermission|unlink|mkdir|rename)\b/);
  const code = body.replace('@Component', '').replace('export struct', 'class').replace(/@(?:Prop|State) /g, '');
  return new Script(stripTypeScriptTypes(code + '}\n({ MobileSessionExport, writeExport })'));
}

function fixture(script, zip = false) {
  const ctx = {}, file = { fd: 17 };
  const f = {
    session: 'test-session', host: 7, context: ctx, starts: [], cancels: 0, saved: [],
    picks: [], contexts: [], uris: [target], ops: [], writes: [], invalid: [], fault: '',
    copyFault: '', copyGate: undefined, copies: [], decoders: [], decoded: [],
    content: new Uint8Array(96).fill(1), after: () => {}
  };
  const copyText = text => {
    f.copies.push(text);
    if (f.copyFault === 'throw') { throw broken(); }
    const finish = () => f.copyFault === 'reject' ? Promise.reject(broken())
      : Promise.resolve(f.copyFault !== 'false');
    return f.copyGate ? f.copyGate.then(finish) : finish();
  };
  const util = {
    TextDecoder: {
      create(encoding, options) {
        f.decoders.push({ encoding, fatal: options?.fatal === true });
        if (f.copyFault === 'decoder') { throw broken(); }
        const decoder = new TextDecoder(encoding, options);
        return {
          decodeToString(data) {
            f.decoded.push(Array.from(new Uint8Array(data)));
            if (f.copyFault === 'decode') { throw broken(); }
            return decoder.decode(data);
          }
        };
      }
    }
  };
  function step(name, valid) {
    f.ops.push(name);
    if (!valid) f.invalid.push(name);
    f.after(name);
    if (f.fault === name) throw broken();
  }
  const fs = {
    OpenMode: { WRITE_ONLY: 2, CREATE: 4, TRUNC: 8 },
    async open(uri, mode) {
      step('open', uri === target && mode === 2);
      return file;
    },
    async truncate(fd, size) {
      step('truncate', fd === file.fd && size === 0);
      f.content = new Uint8Array(size);
    },
    async write(fd, bytes) {
      step('write', fd === file.fd);
      f.writes.push(bytes);
      const count = f.fault === 'short' ? bytes.byteLength - 1 : f.fault === 'zero' ? 0 : bytes.byteLength;
      if (f.content.length < count) f.content = new Uint8Array(count);
      f.content.set(new Uint8Array(bytes, 0, count));
      return count;
    },
    async fsync(fd) { step('fsync', fd === file.fd); },
    async stat(fd) {
      step('stat', fd === file.fd);
      return { size: f.content.length + (f.fault === 'mismatch' ? 1 : 0) };
    },
    async close(handle) { step('close', handle === file); }
  };
  class DocumentViewPicker {
    constructor(context) {
      f.contexts.push(context);
      if (f.fault === 'constructor') throw broken();
    }
    async save(options) {
      f.picks.push(JSON.parse(JSON.stringify(options)));
      if (f.fault === 'picker') throw broken();
      return f.uris;
    }
  }
  class Clock extends Date {
    constructor() { super('2026-12-27T05:06:07.123Z'); }
  }
  const api = script.runInNewContext({
    fs, picker: { DocumentViewPicker }, Date: Clock, $r: key => key,
    util, copyText, platform: { copyText }
  });
  const panel = Object.assign(new api.MobileSessionExport(), {
    sessionId: f.session, host: f.host, title: '../不应进入文件名或请求', initialZip: zip,
    canInteract: () => true,
    getUIContext: () => ({ getHostContext: () => f.context }),
    valid: (id, host) => id === f.session && host === f.host,
    start(id, host, format) {
      f.starts.push([id, host, format]);
      if (f.fault === 'start') throw broken();
      if (f.fault === 'unavailable') return;
      const result = f.download ?? Promise.resolve(ok(format === 'zip' ? archive : markdown));
      return { result, cancel: () => { f.cancels++; } };
    },
    onSaved(id, host) {
      f.saved.push([id, host, f.ops.at(-1), panel.exportBytes, panel.bytes]);
    }
  });
  panel.aboutToAppear();
  return Object.assign(f, { panel, writeExport: api.writeExport });
}

function ready(p, bytes = markdown) {
  assert.equal(p.phase, 'ready');
  assert.equal(p.bytes, bytes);
  assert.equal(p.exportBytes, bytes.byteLength);
}

function empty(p) {
  assert.equal(p.exportBytes, 0);
  assert.equal(p.bytes, undefined);
  assert.equal(p.download, undefined);
}

async function verify(src) {
  const script = compile(src);
  const make = zip => fixture(script, zip);
  {
    const { ops, writeExport } = make();
    assert.equal(await writeExport('', markdown, () => true), false);
    assert.equal(await writeExport(target, new ArrayBuffer(0), () => true), false);
    assert.equal(await writeExport(target, markdown, () => false), false);
    assert.deepEqual(ops, []);
  }
  for (const zip of [false, true]) {
    const f = make(zip), p = f.panel;
    f.uris = [];
    await Promise.all([p.saveFile(), p.saveFile(), p.copyMarkdown()]);
    assert.equal(f.picks.length, 1);
    assert.equal(f.copies.length, 0);
    assert.equal(f.saved.length, 0);
    ready(p, zip ? archive : markdown);
    f.uris = [target];
    await p.saveFile();
    assert.equal(f.starts.length, 1);
    assert.equal(f.picks.length, 2);
    assert.equal(f.saved.length, 1);
    empty(p);
  }
  for (const stop of ['background', 'close', 'switch', 'denied', 'reopen']) {
    const f = make(), p = f.panel, gate = Promise.withResolvers();
    f.download = gate.promise;
    const saving = p.saveFile();
    assert.equal(f.starts.length, 1);
    if (stop === 'background') p.canInteract = () => false;
    if (stop === 'switch') f.host++;
    if (stop === 'close' || stop === 'reopen') p.aboutToDisappear();
    if (stop === 'reopen') {
      p.aboutToAppear();
      f.download = undefined;
      await p.copyMarkdown();
      assert.equal(p.phase, 'copied');
    }
    gate.resolve(stop === 'denied' ? { ok: false, error: 'denied' } : ok(markdown));
    await saving;
    assert.equal(f.picks.length, 0, stop);
    assert.deepEqual(f.ops, []);
    if (stop === 'background') {
      await p.saveFile();
      assert.equal(f.picks.length, 0);
      p.canInteract = () => true;
      await p.saveFile();
      assert.equal(f.saved.length, 1);
      assert.equal(f.starts.length, 1);
    }
  }
  for (const zip of [false, true]) {
    const f = make(zip), p = f.panel, bytes = zip ? archive : markdown;
    await p.save();
    assert.equal(f.picks.length, 0);
    const pending = p.prepare();
    assert.equal(p.phase, 'loading');
    p.choose(!zip);
    const repeated = p.prepare();
    await Promise.all([pending, repeated]);
    ready(p, bytes);
    assert.equal(p.zip, zip);
    p.choose(zip);
    await p.prepare();
    assert.deepEqual(f.starts, [[f.session, f.host, zip ? 'zip' : 'markdown']]);
    assert.deepEqual([f.picks, f.ops], [[], []]);
    const saving = p.save();
    assert.equal(p.phase, 'saving');
    p.choose(!zip);
    await Promise.all([saving, p.save(), p.prepare()]);
    assert.deepEqual(f.picks, [{ newFileNames: ['DSHM-20261227T050607Z.' + (zip ? 'zip' : 'md')] }]);
    assert.deepEqual(f.contexts, [f.context]);
    assert.deepEqual(f.ops, opened);
    assert.deepEqual(f.invalid, []);
    assert.deepEqual(f.content, new Uint8Array(bytes));
    assert.equal(f.writes[0], bytes);
    assert.deepEqual(f.saved, [[f.session, f.host, 'close', 0, undefined]]);
    assert.equal(f.starts.length, 1);
    empty(p);
    await p.save();
    assert.equal(f.picks.length, 1);
  }
  {
    const f = make(), p = f.panel;
    await p.prepare();
    p.choose(true);
    empty(p);
    await p.save();
    assert.deepEqual(f.picks, []);
    await p.prepare();
    ready(p, archive);
    assert.deepEqual(f.starts.map(call => call[2]), ['markdown', 'zip']);
  }
  for (const fault of ['start', 'unavailable', 'rejected', 'zero', 'missing', 'denied', 'too-large', 'not-found']) {
    const f = make(), p = f.panel;
    f.fault = fault;
    f.download = fault === 'rejected' ? Promise.reject(broken()) :
      fault === 'zero' ? ok(new ArrayBuffer(0)) : fault === 'missing' ? ok() : { ok: false, error: fault, bytes: markdown };
    await p.prepare();
    assert.equal(p.phase, ['start', 'rejected', 'zero', 'missing'].includes(fault) ? 'failed' : fault);
    empty(p);
    await p.save();
    assert.equal(f.picks.length, 0);
    f.fault = '';
    f.download = undefined;
    await p.prepare();
    ready(p);
  }
  for (const fault of ['cancel', 'empty', 'multiple', 'context', 'constructor', 'picker']) {
    const f = make(), p = f.panel;
    await p.prepare();
    const cancelled = ['cancel', 'empty', 'multiple'].includes(fault);
    f.fault = fault;
    if (fault === 'context') f.context = undefined;
    if (cancelled) f.uris = fault === 'cancel' ? [] : fault === 'empty' ? [''] : [target, target];
    await p.save();
    assert.equal(p.phase, cancelled ? 'ready' : 'invalid-target');
    assert.deepEqual([f.ops, f.saved], [[], []]);
    assert.equal(p.bytes, markdown);
    await p.prepare();
    assert.equal(f.starts.length, 1);
    f.fault = '';
    f.context = {};
    f.uris = [target];
    await p.save();
    assert.equal(f.saved.length, 1);
    assert.equal(f.starts.length, 1);
  }
  for (const fault of [...opened, 'short', 'zero', 'mismatch']) {
    const f = make(), p = f.panel;
    await p.prepare();
    f.fault = fault;
    await p.save();
    assert.equal(p.phase, 'write-failed', fault);
    assert.equal(f.saved.length, 0);
    assert.equal(f.ops.filter(op => op === 'close').length, fault === 'open' ? 0 : 1);
    assert.equal(f.ops.filter(op => op === 'write').length <= 1, true);
    assert.equal(p.bytes, markdown);
    assert.deepEqual(f.invalid, []);
    f.fault = '';
    await p.prepare();
    await p.save();
    assert.equal(f.starts.length, 1);
    assert.equal(f.saved.length, 1);
    assert.deepEqual(f.content, new Uint8Array(markdown));
  }
  await isolation(make);
  await verifyCopy(make);
}

async function isolation(make) {
  {
    const f = make(), p = f.panel;
    f.host++;
    await p.prepare();
    f.host--;
    p.aboutToDisappear();
    await p.prepare();
    assert.deepEqual(f.starts, []);
  }
  {
    const f = make(), p = f.panel, old = Promise.withResolvers();
    f.download = old.promise;
    const loading = p.prepare();
    p.aboutToDisappear();
    assert.equal(f.cancels, 1);
    empty(p);
    p.initialZip = true;
    p.aboutToAppear();
    f.download = undefined;
    await p.prepare();
    old.resolve(ok(markdown));
    await loading;
    ready(p, archive);
  }
  for (const owner of ['host', 'session', 'external']) {
    const change = (f, updateOwner) => {
      if (owner === 'external') { f.host++; return; }
      if (owner === 'host') f.panel.host++;
      else f.panel.sessionId = 'other-session';
      if (updateOwner) {
        f.host = f.panel.host;
        f.session = f.panel.sessionId;
      }
    };
    {
      const f = make(), p = f.panel, request = Promise.withResolvers();
      f.download = request.promise;
      const loading = p.prepare();
      change(f, false);
      request.resolve(ok(markdown));
      await loading;
      empty(p);
      assert.equal(p.phase, 'stale');
    }
    {
      const f = make(), p = f.panel;
      await p.prepare();
      change(f, true);
      await p.save();
      empty(p);
      assert.equal(p.phase, 'stale');
      assert.deepEqual([f.picks, f.ops, f.saved], [[], [], []]);
    }
    {
      const f = make(), p = f.panel, pick = Promise.withResolvers();
      await p.prepare();
      f.uris = pick.promise;
      const saving = p.save();
      change(f, false);
      pick.resolve([target]);
      await saving;
      assert.deepEqual([f.ops, f.saved], [[], []]);
      assert.equal(p.phase, 'stale');
    }
  }
  for (const op of opened) {
    const f = make(), p = f.panel;
    await p.prepare();
    f.after = at => { if (at === op) f.host++; };
    await p.save();
    assert.equal(f.saved.length, 0, '写入中失去所有权 ' + op);
    assert.equal(f.ops.at(-1), 'close');
    if (op === 'open') assert.deepEqual(f.ops, ['open', 'close']);
    if (op === 'truncate') assert.deepEqual(f.ops, ['open', 'truncate', 'close']);
  }
  // 同一组件再次挂载并复用同一个 ArrayBuffer 时，旧 Picker 也不可写入或污染新操作。
  for (const reject of [true, false]) {
    const f = make(), p = f.panel;
    const old = Promise.withResolvers(), next = Promise.withResolvers();
    await p.prepare();
    f.uris = old.promise;
    const first = p.save();
    p.aboutToDisappear();
    empty(p);
    p.aboutToAppear();
    await p.prepare();
    f.uris = next.promise;
    const second = p.save();
    if (reject) old.reject(broken());
    else old.resolve([target]);
    await first;
    assert.equal(p.phase, 'saving');
    assert.deepEqual([f.ops, f.saved], [[], []]);
    next.resolve([target]);
    await second;
    assert.equal(f.saved.length, 1);
    assert.deepEqual(f.ops, opened);
  }
}

async function verifyCopy(make) {
  const strict = f => {
    assert.ok(f.decoders.length > 0, '未使用 util.TextDecoder');
    for (const call of f.decoders) {
      assert.equal(call.encoding, 'utf-8');
      assert.equal(call.fatal, true);
    }
  };
  {
    const f = make(), p = f.panel;
    assert.equal(typeof p.copyMarkdown, 'function');
    await p.prepare();
    ready(p);
    await p.copyMarkdown();
    assert.equal(p.phase, 'copied');
    assert.deepEqual(f.starts, [[f.session, f.host, 'markdown']]);
    assert.deepEqual(f.copies, [markdownText]);
    strict(f);
    assert.deepEqual(f.decoded, [Array.from(new Uint8Array(markdown))]);
    assert.equal(p.bytes, markdown);
    assert.equal(p.exportBytes, markdown.byteLength);
    assert.equal(f.saved.length, 0);
    await p.save();
    assert.deepEqual(f.saved, [[f.session, f.host, 'close', 0, undefined]]);
    assert.deepEqual(f.ops, opened);
    assert.deepEqual(f.invalid, []);
    assert.deepEqual(f.content, new Uint8Array(markdown));
  }
  {
    const f = make(), p = f.panel;
    await p.copyMarkdown();
    assert.equal(p.phase, 'copied');
    assert.deepEqual(f.starts, [[f.session, f.host, 'markdown']]);
    assert.deepEqual(f.copies, [markdownText]);
    strict(f);
    assert.equal(p.bytes, markdown);
    assert.equal(p.exportBytes, markdown.byteLength);
    await p.save();
    assert.deepEqual(f.saved, [[f.session, f.host, 'close', 0, undefined]]);
    assert.deepEqual(f.content, new Uint8Array(markdown));
  }
  for (const fault of ['false', 'reject', 'throw']) {
    const f = make(), p = f.panel;
    await p.prepare();
    f.copyFault = fault;
    await p.copyMarkdown();
    assert.equal(p.phase, 'copy-failed', '剪贴板失败 ' + fault);
    assert.deepEqual(f.copies, [markdownText]);
    strict(f);
    assert.equal(p.bytes, markdown);
    assert.equal(p.exportBytes, markdown.byteLength);
    assert.equal(f.saved.length, 0);
    f.copyFault = '';
    await p.copyMarkdown();
    assert.equal(p.phase, 'copied');
    assert.equal(f.copies.length, 2);
    await p.save();
    assert.equal(f.saved.length, 1);
    assert.deepEqual(f.content, new Uint8Array(markdown));
  }
  {
    const invalid = new Uint8Array([0x23, 0x20, 0xc3, 0x28, 0xff]).buffer;
    const f = make(), p = f.panel;
    f.download = Promise.resolve(ok(invalid));
    await p.copyMarkdown();
    assert.equal(p.phase, 'copy-failed');
    assert.equal(f.starts.length, 1);
    assert.equal(f.copies.length, 0);
    strict(f);
    assert.deepEqual(f.decoded, [Array.from(new Uint8Array(invalid))]);
    assert.equal(p.bytes, invalid);
    assert.equal(p.exportBytes, invalid.byteLength);
    await p.save();
    assert.deepEqual(f.ops, opened);
    assert.equal(f.saved.length, 1);
    assert.deepEqual(f.content, new Uint8Array(invalid));
  }
  for (const fault of ['decode', 'decoder']) {
    const f = make(), p = f.panel;
    await p.prepare();
    f.copyFault = fault;
    await p.copyMarkdown();
    assert.equal(p.phase, 'copy-failed', '解码失败 ' + fault);
    assert.equal(f.copies.length, 0);
    assert.equal(p.bytes, markdown);
    assert.equal(p.exportBytes, markdown.byteLength);
  }
  {
    const f = make(true), p = f.panel;
    await p.prepare();
    ready(p, archive);
    await p.copyMarkdown();
    assert.equal(f.copies.length, 0);
    assert.equal(f.decoders.length, 0);
    assert.notEqual(p.phase, 'copied');
    assert.equal(p.bytes, archive);
    assert.equal(p.exportBytes, archive.byteLength);
    await p.save();
    assert.equal(f.saved.length, 1);
    assert.deepEqual(f.content, new Uint8Array(archive));
  }
  {
    const f = make(true), p = f.panel;
    await p.copyMarkdown();
    assert.equal(f.copies.length, 0);
    assert.equal(f.decoders.length, 0);
    assert.notEqual(p.phase, 'copied');
  }
  {
    const f = make(), p = f.panel;
    await p.prepare();
    ready(p);
    p.canInteract = () => false;
    await p.copyMarkdown();
    assert.equal(f.copies.length, 0);
    assert.equal(f.decoders.length, 0);
    assert.notEqual(p.phase, 'copied');
    assert.equal(p.bytes, markdown);
    assert.equal(p.exportBytes, markdown.byteLength);
    await p.save();
    assert.equal(f.saved.length, 1);
  }
  {
    const f = make(), p = f.panel;
    p.canInteract = () => false;
    await p.copyMarkdown();
    assert.equal(f.copies.length, 0);
    assert.equal(f.decoders.length, 0);
    assert.notEqual(p.phase, 'copied');
  }
  {
    const f = make(), p = f.panel;
    f.download = Promise.resolve({ ok: false, error: 'denied', bytes: markdown });
    await p.copyMarkdown();
    assert.equal(p.phase, 'denied');
    assert.equal(f.copies.length, 0);
    assert.equal(f.decoders.length, 0);
    assert.equal(p.bytes, undefined);
    assert.equal(p.exportBytes, 0);
  }
  {
    const f = make(), p = f.panel, gate = Promise.withResolvers();
    await p.prepare();
    f.copyGate = gate.promise;
    const first = p.copyMarkdown();
    const second = p.copyMarkdown();
    await tick();
    assert.equal(f.copies.length, 1);
    assert.equal(f.decoders.length, 1);
    assert.notEqual(p.phase, 'copied');
    gate.resolve();
    await Promise.all([first, second]);
    assert.equal(p.phase, 'copied');
    assert.equal(f.copies.length, 1);
    assert.equal(f.decoders.length, 1);
    assert.equal(p.bytes, markdown);
    assert.equal(p.exportBytes, markdown.byteLength);
  }
  {
    const f = make(), p = f.panel, download = Promise.withResolvers();
    f.download = download.promise;
    const first = p.copyMarkdown();
    const second = p.copyMarkdown();
    assert.equal(f.starts.length, 1);
    download.resolve(ok(markdown));
    await Promise.all([first, second]);
    assert.equal(p.phase, 'copied');
    assert.equal(f.starts.length, 1);
    assert.equal(f.copies.length, 1);
    assert.equal(f.decoders.length, 1);
    strict(f);
  }
  const switchOwner = (f, owner, sync) => {
    if (owner === 'external') { f.host++; return; }
    if (owner === 'host') f.panel.host++;
    else f.panel.sessionId = 'other-session';
    if (sync) {
      f.host = f.panel.host;
      f.session = f.panel.sessionId;
    }
  };
  for (const owner of ['host', 'session', 'external']) {
    for (const sync of owner === 'external' ? [false] : [false, true]) {
      const f = make(), p = f.panel;
      await p.prepare();
      ready(p);
      switchOwner(f, owner, sync);
      await p.copyMarkdown();
      assert.equal(f.starts.length, 1, '切换后不得重新准备 ' + owner);
      assert.equal(f.copies.length, 0, '切换后不得写剪贴板 ' + owner);
      assert.equal(f.decoders.length, 0, '切换后不得解码 ' + owner);
      assert.notEqual(p.phase, 'copied');
    }
  }
  {
    const f = make(), p = f.panel;
    await p.prepare();
    ready(p);
    p.aboutToDisappear();
    await p.copyMarkdown();
    assert.equal(f.starts.length, 1);
    assert.equal(f.copies.length, 0);
    assert.equal(f.decoders.length, 0);
    assert.notEqual(p.phase, 'copied');
  }
  for (const owner of ['host', 'session', 'external', 'destroy']) {
    const f = make(), p = f.panel, request = Promise.withResolvers();
    f.download = request.promise;
    const copying = p.copyMarkdown();
    assert.equal(f.starts.length, 1, '复制前应自动准备 ' + owner);
    if (owner === 'destroy') p.aboutToDisappear();
    else switchOwner(f, owner, false);
    request.resolve(ok(markdown));
    await copying;
    assert.equal(f.copies.length, 0, '切换或销毁后不得写剪贴板 ' + owner);
    assert.equal(f.decoders.length, 0, '切换或销毁后不得解码 ' + owner);
    assert.notEqual(p.phase, 'copied');
  }
  for (const owner of ['host', 'session', 'external', 'destroy']) {
    const f = make(), p = f.panel, gate = Promise.withResolvers();
    await p.prepare();
    ready(p);
    f.copyGate = gate.promise;
    const copying = p.copyMarkdown();
    await tick();
    assert.equal(f.copies.length, 1);
    if (owner === 'destroy') p.aboutToDisappear();
    else switchOwner(f, owner, false);
    gate.resolve();
    await copying;
    assert.notEqual(p.phase, 'copied', '复制期间切换或销毁不得确认成功 ' + owner);
  }
}

await verify(source);
if (process.argv.includes('--self-test')) {
  const mutations = [
    ['ticket !== this.operation || !this.bytes || !this.canInteract()', '!this.bytes || !this.canInteract()'],
    ['ticket !== this.operation || !this.bytes || !this.canInteract()', 'ticket !== this.operation || !this.bytes'],
    ["this.phase === 'stale' || !this.canInteract()", "this.phase === 'stale'"],
    ['this.download?.cancel();', ''],
    ['this.bytes !== undefined || ', ''],
    ['!this.valid(id, host) || this.sessionId !== id || this.host !== host', 'false'],
    ['this.preparedId === id', 'true'],
    ['this.preparedHost === host', 'true'],
    ['this.operation === ticket', 'true'],
    ['if (uris.length !== 1 || !uris[0])', 'if (false)'],
    ['await fs.truncate(file.fd, 0);', ''],
    ['if (!current()) { return false; }', ''],
    ['written !== bytes.byteLength', 'false'],
    ['await fs.fsync(file.fd);', ''],
    ['info.size === written', 'true'],
    ['await fs.close(file);', ''],
    ['if (current()) {', 'if (true) {'],
    ['if (owns()) { this.phase = selected', 'if (this.active) { this.phase = selected'],
    ['return this.phase === \'loading\' || this.phase === \'saving\' || this.phase === \'copying\';',
      'return this.phase === \'loading\' || this.phase === \'saving\';'],
    ['      await this.prepare();\n      if (this.operation !== expected) return;', ''],
    ["util.TextDecoder.create('utf-8', { fatal: true })", "util.TextDecoder.create('utf-8', { fatal: false })"],
    ['    if (!this.active || ticket !== this.operation || this.bytes !== bytes) return;\n', ''],
    ['    if (this.sessionId !== id || this.host !== host || !this.valid(id, host)) {', '    if (false) {'],
    ["this.phase = copied ? 'copied' : 'copy-failed';", "this.phase = 'copied';"]
  ];
  for (const [before, after] of mutations) {
    assert(source.includes(before), '未命中变异 ' + before);
    await assert.rejects(verify(source.replace(before, after)), assert.AssertionError, '未识别回归 ' + before);
  }
  console.log('PASS ' + mutations.length + ' 项保存流程变异检查');
}
console.log('PASS 手机会话导出、取消和重试、Picker 授权、写入完整性、主机和会话隔离');
