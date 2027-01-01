import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { PassThrough } from 'node:stream';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildLegacyOfficeParser } from './lib/legacy-office-parser.mjs';
import { doc, deck } from './lib/legacy-office-samples.mjs';

const require = createRequire(import.meta.url);
const modules = fs.mkdtempSync(path.join(os.tmpdir(), 'dshm-office-modules-'));
fs.copyFileSync(new URL('../hostcore/app/dshm-office-content.cjs', import.meta.url), path.join(modules, 'dshm-office-content.cjs'));
fs.copyFileSync(new URL('../hostcore/app/dshm-legacy-office.cjs', import.meta.url), path.join(modules, 'dshm-legacy-office.cjs'));
fs.writeFileSync(path.join(modules, 'dshm-legacy-parser.cjs'), buildLegacyOfficeParser());
const { register, pythonCode } = require(path.join(modules, 'dshm-office-content.cjs'));
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dshm-office-content-'));
const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'dshm-office-outside-'));
const source = path.join(root, 'report.xlsx');
const original = Buffer.from('original workbook bytes');
fs.writeFileSync(source, original);
fs.writeFileSync(path.join(outside, 'external.xlsx'), 'external');
fs.symlinkSync(path.join(outside, 'external.xlsx'), path.join(root, 'linked.xlsx'));
const priorGrant = Object.getOwnPropertyDescriptor(globalThis, '__DSHM_PYTHON_UML__');
globalThis.__DSHM_PYTHON_UML__ = { workspace: () => root };

const routes = new Map();
const calls = [];
const version = 'a'.repeat(64);
let savedPath = '';
let stale = false;
let saveCount = 0;
const ctx = { webServer: { register(route) { routes.set(route.path, route); } } };
const token = 'legacy-office-token';
const pythonProcess = {
  async run(options) {
    calls.push(options);
    assert.equal(options.argv[0], '-c');
    assert.equal(options.cwd, root);
    assert.equal(options.sessionRoot, root);
    assert.equal(options.timeoutMs, 120000);
    assert.ok(options.signal instanceof AbortSignal);
    const [, code, action, filename, encoded] = options.argv;
    assert.equal(filename, source);
    assert.equal(code, pythonCode);
    const payload = JSON.parse(encoded);
    if (action === 'read') return { ok: true, rc: '0', stdout: JSON.stringify({ ok: true, version, summary: '5 sheets', page: payload.page, pageSize: 20, total: 41, pages: 3, items: [{ id: 'xlsx:Sheet One:A1', label: 'Sheet One!A1', value: 'sample', readOnly: false }] }) };
    if (stale || payload.version !== version) return { ok: true, rc: '0', stdout: JSON.stringify({ ok: false, code: 'stale', error: 'The source document changed. Reload it before saving.' }) };
    saveCount += 1;
    savedPath = path.join(root, saveCount === 1 ? 'report (edited).xlsx' : 'report (edited 2).xlsx');
    fs.writeFileSync(savedPath, Buffer.concat([original, Buffer.from(' edited')]));
    return { ok: true, rc: '0', stdout: JSON.stringify({ ok: true, path: savedPath, summary: '5 sheets', version: 'b'.repeat(64) }) };
  }
};

function response() {
  const output = new PassThrough();
  output.headers = {};
  output.headersSent = false;
  output.writeHead = (status, headers) => { output.statusCode = status; output.headers = headers; output.headersSent = true; };
  const chunks = [];
  output.on('data', chunk => chunks.push(Buffer.from(chunk)));
  output.collected = once(output, 'finish').then(() => Buffer.concat(chunks));
  return output;
}

async function request(body, options = {}) {
  const route = routes.get(options.route || '/dshm-office/content');
  const res = response();
  const req = Object.assign(new PassThrough(), {
    method: options.method || 'POST',
    url: options.url || options.route || '/dshm-office/content',
    headers: {
      host: '127.0.0.1:9000',
      ...('origin' in options ? (options.origin === undefined ? {} : { origin: options.origin }) : { origin: 'http://127.0.0.1:9000' }),
      ...('site' in options ? (options.site === undefined ? {} : { 'sec-fetch-site': options.site }) : { 'sec-fetch-site': 'same-origin' }),
      'content-type': 'application/json'
    },
    socket: { remoteAddress: options.remoteAddress || '127.0.0.1' }
  });
  if (options.method !== 'GET') req.end(JSON.stringify(body));
  await route.handler(req, res);
  if (!res.writableEnded && !res.headersSent) res.end();
  await res.collected;
  return res;
}

try {
  register(ctx, pythonProcess, { tokenOk: (url) => url.searchParams.get('token') === token });
  const route = routes.get('/dshm-office/content');
  assert.equal(route.kind, 'exact');
  assert.equal(route.auth, 'required');

  let res = await request({ action: 'read', path: source }, { origin: 'http://attacker.invalid' });
  assert.equal(res.statusCode, 403);
  assert.equal(calls.length, 0);
  res = await request({ action: 'read', path: path.join(outside, 'external.xlsx') });
  assert.equal(res.statusCode, 403, (await res.collected).toString());
  res = await request({ action: 'read', path: path.join(root, 'linked.xlsx') });
  assert.equal(res.statusCode, 403, (await res.collected).toString());
  res = await request({ action: 'read', path: source }, { remoteAddress: '192.0.2.10' });
  assert.equal(res.statusCode, 403);
  res = await request({ action: 'read', path: source }, { origin: undefined, site: undefined });
  assert.equal(res.statusCode, 403);

  res = await request({ action: 'read', path: source, page: 1, query: 'value' });
  const pageBody = JSON.parse((await res.collected).toString());
  assert.equal(res.statusCode, 200);
  assert.equal(pageBody.page, 1);
  assert.equal(pageBody.pages, 3);
  assert.equal(pageBody.items[0].id, 'xlsx:Sheet One:A1');
  assert.equal(calls.at(-1).argv[2], 'read');
  assert.equal(JSON.parse(calls.at(-1).argv[4]).query, 'value');

  const previousBytes = fs.readFileSync(source);
  const edit = await request({ action: 'edit', path: source, version, changes: [{ id: 'xlsx:Sheet One:A1', value: 'changed' }] });
  const saved = JSON.parse((await edit.collected).toString());
  assert.equal(edit.statusCode, 200);
  assert.notEqual(saved.path, source);
  assert.equal(fs.readFileSync(source).compare(previousBytes), 0);
  assert.match(saved.download, /^\/dshm-office\/content\?download=/);

  const secondEdit = await request({ action: 'edit', path: source, version, changes: [{ id: 'xlsx:Sheet One:A1', value: 'another change' }] });
  const secondSaved = JSON.parse((await secondEdit.collected).toString());
  assert.equal(secondEdit.statusCode, 200);
  assert.notEqual(secondSaved.path, saved.path);
  assert.equal(fs.readFileSync(source).compare(previousBytes), 0);

  const download = await request({}, { method: 'GET', url: saved.download });
  assert.equal(download.statusCode, 200);
  assert.match(download.headers['content-disposition'], /attachment/);
  assert.equal((await download.collected).compare(fs.readFileSync(savedPath)), 0);

  stale = true;
  const staleResult = await request({ action: 'edit', path: source, version, changes: [{ id: 'xlsx:Sheet One:A1', value: 'changed' }] });
  assert.equal(staleResult.statusCode, 409);
  assert.equal(fs.readdirSync(root).filter(name => name.includes('(edited')).length, 2);

  assert.match(pythonCode, /from docx import Document/);
  assert.match(pythonCode, /from openpyxl import load_workbook/);
  assert.match(pythonCode, /from pptx import Presentation/);
  assert.match(pythonCode, /hashlib\.sha256/);
  assert.ok(pythonCode.includes("suffix='.tmp'+suffix,dir=directory"), '临时副本须保留真实扩展名以供 openpyxl 回读');
  assert.match(pythonCode, /os\.link\(temporary,candidate\)/);
  assert.match(pythonCode, /version!=payload\.get\('version'\)/);
  assert.match(pythonCode, /sys\.path\[:\]=\[p for p in sys\.path if p and os\.path\.realpath\(p\) != cwd\]/);

  // Legacy binary .doc/.ppt are read-only through the authenticated content route and
  // the loopback tool route. Modules are loaded from a temporary directory so the worker
  // resolves the generated parser next to itself.
  const legacyCalls = calls.length;
  const docPath = path.join(root, 'legacy.doc');
  const pptPath = path.join(root, 'legacy.ppt');
  const docBytes = doc();
  const pptBytes = deck(true);
  fs.writeFileSync(docPath, docBytes);
  fs.writeFileSync(pptPath, pptBytes);
  const manyDocPath = path.join(root, 'many.doc');
  const manyRaw = Array.from({ length: 25 }, (_, i) => '段落' + (i + 1)).join('\r') + '\r';
  fs.writeFileSync(manyDocPath, doc(manyRaw));
  fs.writeFileSync(path.join(outside, 'external.doc'), docBytes);
  fs.writeFileSync(path.join(outside, 'external.ppt'), pptBytes);
  const brokenDocPath = path.join(root, 'broken.doc');
  const brokenPptPath = path.join(root, 'broken.ppt');
  fs.writeFileSync(brokenDocPath, Buffer.from('not a compound document'));
  fs.writeFileSync(brokenPptPath, Buffer.from('not a presentation'));
  const splitPath = path.join(root, 'split.DOC');
  const splitText = 'x'.repeat(767) + '🌳' + 'marker';
  fs.writeFileSync(splitPath, doc(splitText + '\r'));
  const oversized = path.join(root, 'too-large.ppt');
  fs.writeFileSync(oversized, '');
  fs.truncateSync(oversized, 16 * 1024 * 1024 + 1);
  const legacyListing = fs.readdirSync(root).sort();
  const toolOptions = { route: '/dshm-office/tool', url: '/dshm-office/tool?token=' + token };
  const jsonBody = async (response) => JSON.parse((await response.collected).toString());

  const splitResult = await jsonBody(await request({ action: 'read', path: splitPath, anchor: 'doc:p:0' }, toolOptions));
  assert.equal(splitResult.focus, 'doc:p:0:1');
  assert.equal(splitResult.items.length, 2);
  assert.equal(splitResult.items[0].value, 'x'.repeat(767));
  assert.equal(splitResult.items.map(item => item.value).join(''), splitText);
  assert.equal((await request({ action: 'read', path: oversized }, toolOptions)).statusCode, 413);
  assert.equal((await request({ action: 'read', path: docPath }, { ...toolOptions, url: toolOptions.route })).statusCode, 401);

  let legacyRes = await request({ action: 'read', path: docPath });
  let legacyBody = await jsonBody(legacyRes);
  assert.equal(legacyRes.statusCode, 200, JSON.stringify(legacyBody));
  assert.equal(legacyBody.ok, true);
  assert.equal(legacyBody.page, 0);
  assert.equal(legacyBody.pageSize, 20);
  assert.equal(legacyBody.total, 2);
  assert.equal(legacyBody.pages, 1);
  assert.equal(legacyBody.summary, '2 paragraphs');
  assert.match(legacyBody.version, /^[a-f\d]{64}$/);
  const docVersion = legacyBody.version;
  assert.deepEqual(legacyBody.items.map((item) => [item.id, item.label, item.value, item.readOnly]), [
    ['doc:p:0', 'Paragraph 1', '正文', true],
    ['doc:p:1', 'Paragraph 2', '结果', true]
  ]);

  legacyRes = await request({ action: 'read', path: pptPath });
  legacyBody = await jsonBody(legacyRes);
  assert.equal(legacyRes.statusCode, 200, JSON.stringify(legacyBody));
  assert.equal(legacyBody.ok, true);
  assert.equal(legacyBody.total, 1);
  assert.equal(legacyBody.pages, 1);
  assert.equal(legacyBody.summary, '1 slide');
  const pptVersion = legacyBody.version;
  assert.deepEqual(legacyBody.items.map((item) => [item.id, item.label, item.value, item.readOnly]), [
    ['ppt:s:1', 'Slide 1', '大纲', true]
  ]);

  legacyRes = await request({ action: 'outline', path: docPath }, toolOptions);
  legacyBody = await jsonBody(legacyRes);
  assert.equal(legacyRes.statusCode, 200, JSON.stringify(legacyBody));
  assert.equal(legacyBody.ok, true);
  assert.equal(legacyBody.version, docVersion);
  assert.equal(legacyBody.totalSections, 2);
  assert.deepEqual(legacyBody.sections.map((section) => [section.anchor, section.kind, section.label, section.text]), [
    ['doc:p:0', 'heading', 'Paragraph 1', '正文'],
    ['doc:p:1', 'heading', 'Paragraph 2', '结果']
  ]);
  legacyRes = await request({ action: 'outline', path: pptPath }, toolOptions);
  legacyBody = await jsonBody(legacyRes);
  assert.equal(legacyRes.statusCode, 200, JSON.stringify(legacyBody));
  assert.equal(legacyBody.version, pptVersion);
  assert.equal(legacyBody.totalSections, 1);
  assert.deepEqual(legacyBody.sections.map((section) => [section.anchor, section.kind, section.label, section.text]), [
    ['ppt:s:1', 'slide', 'Slide 1', '大纲']
  ]);

  legacyRes = await request({ action: 'read', path: docPath }, toolOptions);
  legacyBody = await jsonBody(legacyRes);
  assert.equal(legacyRes.statusCode, 200, JSON.stringify(legacyBody));
  assert.equal(legacyBody.total, 2);
  assert.equal(legacyBody.items[0].id, 'doc:p:0');
  legacyRes = await request({ action: 'search', path: docPath, query: '结果' }, toolOptions);
  legacyBody = await jsonBody(legacyRes);
  assert.equal(legacyRes.statusCode, 200, JSON.stringify(legacyBody));
  assert.equal(legacyBody.total, 1);
  assert.equal(legacyBody.items[0].id, 'doc:p:1');
  assert.equal(legacyBody.items[0].value, '结果');
  legacyRes = await request({ action: 'search', path: pptPath, query: '大纲' }, toolOptions);
  legacyBody = await jsonBody(legacyRes);
  assert.equal(legacyRes.statusCode, 200, JSON.stringify(legacyBody));
  assert.equal(legacyBody.total, 1);
  assert.equal(legacyBody.items[0].id, 'ppt:s:1');

  legacyRes = await request({ action: 'read', path: manyDocPath });
  legacyBody = await jsonBody(legacyRes);
  assert.equal(legacyRes.statusCode, 200, JSON.stringify(legacyBody));
  assert.equal(legacyBody.page, 0);
  assert.equal(legacyBody.pageSize, 20);
  assert.equal(legacyBody.total, 25);
  assert.equal(legacyBody.pages, 2);
  assert.equal(legacyBody.items.length, 20);
  assert.equal(legacyBody.items[0].id, 'doc:p:0');
  assert.equal(legacyBody.items[19].id, 'doc:p:19');
  legacyRes = await request({ action: 'read', path: manyDocPath, page: 1 });
  legacyBody = await jsonBody(legacyRes);
  assert.equal(legacyRes.statusCode, 200, JSON.stringify(legacyBody));
  assert.equal(legacyBody.page, 1);
  assert.equal(legacyBody.items.length, 5);
  assert.equal(legacyBody.items[0].id, 'doc:p:20');
  assert.equal(legacyBody.items[0].value, '段落21');
  assert.equal(legacyBody.items[4].value, '段落25');
  legacyRes = await request({ action: 'read', path: manyDocPath, anchor: 'doc:p:20' });
  legacyBody = await jsonBody(legacyRes);
  assert.equal(legacyRes.statusCode, 200, JSON.stringify(legacyBody));
  assert.equal(legacyBody.page, 1);
  assert.equal(legacyBody.anchor, 'doc:p:20');
  assert.equal(legacyBody.focus, 'doc:p:20');
  assert.equal(legacyBody.items.length, 5);
  legacyRes = await request({ action: 'search', path: manyDocPath, query: '段落', page: 1 }, toolOptions);
  legacyBody = await jsonBody(legacyRes);
  assert.equal(legacyRes.statusCode, 200, JSON.stringify(legacyBody));
  assert.equal(legacyBody.total, 25);
  assert.equal(legacyBody.pages, 2);
  assert.equal(legacyBody.page, 1);
  assert.equal(legacyBody.items.length, 5);
  assert.equal(legacyBody.items[0].id, 'doc:p:20');
  legacyRes = await request({ action: 'read', path: manyDocPath, query: '段落25' });
  legacyBody = await jsonBody(legacyRes);
  assert.equal(legacyRes.statusCode, 200, JSON.stringify(legacyBody));
  assert.equal(legacyBody.total, 1);
  assert.equal(legacyBody.items[0].id, 'doc:p:24');
  assert.equal(legacyBody.items[0].value, '段落25');

  legacyRes = await request({ action: 'read', path: docPath, anchor: 'doc:p:1' }, toolOptions);
  legacyBody = await jsonBody(legacyRes);
  assert.equal(legacyRes.statusCode, 200, JSON.stringify(legacyBody));
  assert.equal(legacyBody.anchor, 'doc:p:1');
  assert.equal(legacyBody.focus, 'doc:p:1');
  legacyRes = await request({ action: 'read', path: docPath, anchor: 'doc:p:99' });
  legacyBody = await jsonBody(legacyRes);
  assert.equal(legacyRes.statusCode, 400);
  assert.equal(legacyBody.ok, false);
  legacyRes = await request({ action: 'read', path: pptPath, anchor: 'ppt:s:9' }, toolOptions);
  legacyBody = await jsonBody(legacyRes);
  assert.equal(legacyRes.statusCode, 400);
  assert.equal(legacyBody.ok, false);

  for (const external of ['external.doc', 'external.ppt']) {
    legacyRes = await request({ action: 'read', path: path.join(outside, external) });
    legacyBody = await jsonBody(legacyRes);
    assert.equal(legacyRes.statusCode, 403, external + ' ' + JSON.stringify(legacyBody));
    assert.equal(legacyBody.ok, false);
  }
  for (const broken of [brokenDocPath, brokenPptPath]) {
    legacyRes = await request({ action: 'read', path: broken });
    legacyBody = await jsonBody(legacyRes);
    assert.equal(legacyRes.statusCode, 422, path.basename(broken) + ' ' + JSON.stringify(legacyBody));
    assert.equal(legacyBody.ok, false);
  }

  for (const [legacyPath, legacyVersion] of [[docPath, docVersion], [pptPath, pptVersion]]) {
    legacyRes = await request({ action: 'edit', path: legacyPath, version: legacyVersion, changes: [{ id: legacyPath.endsWith('.doc') ? 'doc:p:0' : 'ppt:s:1', value: 'changed' }] });
    legacyBody = await jsonBody(legacyRes);
    assert.equal(legacyRes.statusCode, 415, path.basename(legacyPath) + ' ' + JSON.stringify(legacyBody));
    assert.equal(legacyBody.ok, false);
    legacyRes = await request({ action: 'reveal', path: legacyPath, anchor: legacyPath.endsWith('.doc') ? 'doc:p:0' : 'ppt:s:1' }, toolOptions);
    legacyBody = await jsonBody(legacyRes);
    assert.equal(legacyRes.statusCode, 415, 'reveal ' + path.basename(legacyPath) + ' ' + JSON.stringify(legacyBody));
    assert.equal(legacyBody.ok, false);
  }
  legacyRes = await request({ action: 'outline', path: docPath });
  legacyBody = await jsonBody(legacyRes);
  assert.equal(legacyRes.statusCode, 415, 'content outline ' + JSON.stringify(legacyBody));
  legacyRes = await request({ action: 'edit', path: docPath }, toolOptions);
  legacyBody = await jsonBody(legacyRes);
  assert.equal(legacyRes.statusCode, 415, 'tool edit ' + JSON.stringify(legacyBody));
  assert.equal(calls.length, legacyCalls, 'legacy routes must not call the Python processor');
  assert.equal(fs.readFileSync(docPath).compare(docBytes), 0);
  assert.equal(fs.readFileSync(pptPath).compare(pptBytes), 0);
  assert.deepEqual(fs.readdirSync(root).sort(), legacyListing);

  const client = fs.readFileSync(new URL('../hostcore/plugins/dshm-office-system-preview/lib/client.js', import.meta.url), 'utf8');
  assert.match(client, /const previewPath = saved\?\.path \|\| path/);
  assert.match(client, /saved\.download/);
  assert.match(client, /page: paging\.page \?\? page/);
  console.log('PASS authenticated Office route, legacy DOC/PPT read-only routes, paging, stale protection, copied save, download and saved preview');
} finally {
  if (priorGrant) Object.defineProperty(globalThis, '__DSHM_PYTHON_UML__', priorGrant);
  else delete globalThis.__DSHM_PYTHON_UML__;
  fs.rmSync(modules, { recursive: true, force: true });
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(outside, { recursive: true, force: true });
}
