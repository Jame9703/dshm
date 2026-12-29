#!/usr/bin/env node
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = name => readFileSync(new URL('../phone/src/main/ets/mobile/Mobile' + name + '.ets', import.meta.url), 'utf8');
const preview = read('PdfPreview');
const workspace = read('Workspace');
const shell = read('Shell');
function verify(ui, panel) {
  assert.ok(ui.includes('this.page.kind === PreviewKind.BINARY'));
  assert.ok(ui.includes("this.page.name.toLowerCase().endsWith('.pdf') && canShowPdf()"));
  assert.ok(ui.includes('MobilePdfPreview({'));
  assert.ok(ui.slice(ui.indexOf('MobilePdfPreview({')).includes('this.readDocument(path)'));
  assert.ok(panel.includes('pageFit: pdfService.PageFit.FIT_WIDTH'));
  assert.ok(panel.includes('this.controller.registerPageChangedListener'));
  assert.ok(panel.includes('this.controller.goToPage(target)'));
  assert.ok(!/registerActionClickListener|https?:|console\.|hilog/.test(panel));
}
verify(workspace, preview);

async function test(implementation, owner) {
  const calls = [];
  const model = implementation.slice(implementation.indexOf('function documentBuffer'), implementation.indexOf('@Component'));
  const methods = implementation.slice(implementation.indexOf('  aboutToAppear()'), implementation.indexOf('  @Builder'));
  const readMethod = owner.match(/^  private async readPreviewDocument\([\s\S]*?^  \}/m)[0];
  const deviceInfo = { sdkApiVersion: 26 };
  const code = stripTypeScriptTypes(model + '\nclass Panel {\n' + methods + '\n' + readMethod +
    '\n}\n({documentBuffer, PdfSource, Panel})');
  const fs = {
    OpenMode: { WRITE_ONLY: 1, CREATE: 64, NOFOLLOW: 131072 },
    async write(fd, data) { calls.push('write'); return data.byteLength; },
    async close() { calls.push('close'); },
    async unlink(path) { calls.push('unlink ' + path); }
  };
  let finish, activeTask;
  const { documentBuffer, PdfSource, Panel } = runInNewContext(code, {
    readPdfPages:()=>{}, $r:id=>({id}),
    taskpool:{Task:class {onReceiveData(cb){this.notify=cb;}}, cancel(t){t.cancelled=true;},
      execute(t){activeTask=t;return new Promise(resolve=>{finish=resolve;});}},
    deviceInfo, fs, Uint8Array, ArrayBuffer,
    util: { generateRandomUUID: () => 'test' },
    fileIO: { async open(path, flags, mode) {
      assert.equal(path, '/cache/dshm-preview-test.pdf');
      assert.ok(flags & 0o200);
      assert.ok(flags & fs.OpenMode.NOFOLLOW);
      assert.equal(mode, 0o600);
      return 3;
    } },
    pdfService: { ParseResult: { PARSE_SUCCESS: 0, PARSE_ERROR_PASSWORD: 3 } }
  });
  const bytes = Buffer.from('x%PDF-1.7y').subarray(1, 9);
  assert.equal(documentBuffer(bytes, 8).byteLength, 8);
  assert.equal(documentBuffer(Buffer.alloc(8), 8), undefined);
  assert.equal(documentBuffer(bytes, 9), undefined);
  const make = () => {
    const p = Object.assign(new Panel(), { byteSize: 8, read: async () => bytes,
      source: new PdfSource(), phase: 'loading', index: 0, count: 0,
      getUIContext: () => ({ getHostContext: () => ({ cacheDir: '/cache' }) }),
      controller: {
        registerPageChangedListener(fn) { this.listener = fn; },
        goToPage(n) { calls.push(n); this.listener(n); },
        getPageCount: () => 2,
        loadDocumentFromMemory: async data => { calls.push(data.byteLength); return 0; },
        loadDocument: async path => { calls.push('load ' + path); return 0; },
        releaseDocument: () => calls.push('release')
      } });
    p.aboutToAppear();
    return p;
  };
  const pick = runInNewContext(stripTypeScriptTypes(model)+'\nselectedPdfPages', {Uint8Array,ArrayBuffer});
  assert.deepEqual(Array.from(pick('23, 2，22-23、2',24)),[1,21,22]);
  assert.deepEqual(Array.from(pick('1–20',100)),Array.from({length:20},(_,i)=>i));
  assert.equal(pick('1-21',24),'limit');
  assert.equal(pick('1-20,25',25),'limit');
  for (const value of ['','0','+2','-1','2-1','2,','1.2','1e2','25','x3','1--2']) {
    assert.equal(pick(value,24),'invalid',value);
  }
  const draft=[],alerts=[];
  const scan=make();
  scan.phase='ready';
  scan.count=12;
  scan.insert=text=>{draft.push(text);return true;};
  scan.getUIContext=()=>({getPromptAction:()=>({showToast:msg=>alerts.push(msg.message.id)}),
    getHostContext:()=>({cacheDir:'/cache',resourceManager:{getStringSync:(id,n)=>n?'Page '+n:id}})});
  const first=scan.extract([1,5,9]);
  await new Promise(setImmediate);
  const cancelled=activeTask;
  cancelled.notify(2);
  assert.equal(scan.pageNumber,6);
  cancelled.notify(1);
  assert.equal(scan.progress,2);
  scan.cancelExtraction();
  assert.equal(cancelled.cancelled,true);
  finish('["1","2","3"]');
  await first;
  assert.deepEqual(draft,[]);
  assert.deepEqual(alerts,[]);
  assert.equal(scan.extracting,false);
  const second=scan.extract([1,5,9]);
  await new Promise(setImmediate);
  cancelled.notify(3);
  assert.equal(scan.progress,1);
  finish('["a",null,""]');
  await second;
  assert.equal(draft[0],'Page 2\na\n\nPage 6\napp.string.mobile_pdf_page_failed\n\nPage 10\napp.string.mobile_pdf_empty');
  const p = make();
  await p.open();
  assert.equal(p.phase, 'ready');
  p.choosePages('jump');
  p.pageInput='2';
  p.confirmPages();
  assert.equal(p.index,1);
  assert.equal(p.pageMode,'');
  p.turn(-1);
  p.turn(-1);
  p.turn(1);
  p.turn(1);
  assert.equal(p.index, 1);
  p.aboutToDisappear();
  p.controller.listener(0);
  assert.equal(p.index, 1);
  assert.deepEqual(calls.splice(0), [8, 1, 0, 1, 'release']);
  const locked = make();
  locked.controller.loadDocumentFromMemory = async () => 3;
  await locked.open();
  assert.equal(locked.phase, 'locked');
  const late = make();
  const opening = late.open();
  late.aboutToDisappear();
  await opening;
  assert.deepEqual(calls.splice(0), ['release']);
  deviceInfo.sdkApiVersion = 23;
  const legacy = make();
  await legacy.open();
  legacy.aboutToDisappear();
  assert.deepEqual(calls.splice(0), ['write', 'close', 'load /cache/dshm-preview-test.pdf', 'release', 'unlink /cache/dshm-preview-test.pdf']);
  fs.write = async () => 2;
  const failed = make();
  await failed.open();
  assert.equal(failed.phase, 'failed');
  failed.aboutToDisappear();
  assert.deepEqual(calls.splice(0), ['close', 'release', 'unlink /cache/dshm-preview-test.pdf']);
  const page = { path: 'docs/x.pdf', name: 'x.PDF', size: 8 };
  p.sheet = 'files';
  p.snap = { filePreview: page };
  p.messageSessionCurrent = () => true;
  p.hub = { snapshot: () => p.snap, workspaceOriginal: async () => bytes };
  assert.equal(await p.readPreviewDocument(page.path), bytes);
  assert.equal(await p.readPreviewDocument('other.pdf'), undefined);
  const stale = p.readPreviewDocument(page.path);
  p.snap.filePreview = { ...page };
  assert.equal(await stale, undefined);
  p.messageSessionCurrent = () => false;
  assert.equal(await p.readPreviewDocument(page.path), undefined);
}
async function checkText(source) {
  const audit = [],progress=[];
  let unreadable=-1;
  const pages = [' raw one ', '', 'last'];
  const program = source.replace(/^import .*$/gm, '').replace('@Concurrent', '').replace('export ', '');
  const worker = runInNewContext(stripTypeScriptTypes(program) + '\nreadPdfPages', {
    fileIO: { openSync(path, flags, mode) {
      assert.equal(path, '/cache/dshm-text-test.pdf');
      assert.ok(flags & 0o200);
      assert.equal(mode, 0o600);
      return 5;
    } },
    fs: { OpenMode: { CREATE: 64, NOFOLLOW: 131072, WRITE_ONLY: 1 },
      writeSync: (_, b) => b.byteLength, closeSync() { audit.push('close'); }, unlinkSync() { audit.push('unlink'); } },
    canIUse: () => true,
    textRecognition: { recognizeText: async ({pixelMap}) => {
      assert.equal(pixelMap.format, 'rgba');
      return { value: 'scan' };
    }},
    image: {
      PixelMapFormat: { RGBA_8888: 'rgba' },
      createImagePacker: () => ({
        packToData: async (map, options) => { assert.equal(options.format, 'image/png'); return map; },
        release: async () => audit.push('packer')
      }),
      createImageSource: () => ({
        createPixelMap: async options => ({ format: options.desiredPixelFormat, release: async () => audit.push('rgba') }),
        release: async () => audit.push('source')
      })
    },
    pdfService: { ParseResult: { PARSE_SUCCESS: 0 }, PdfMatrix: class {}, PdfDocument: class {
      loadDocument() { return 0; }
      getPageCount() { return pages.length; }
      releaseDocument() { audit.push('release'); }
      getPage(i) {
        if(i===unreadable)throw Error('page unavailable');
        return {
          getTextContent: () => pages[i], getWidth: () => 4000, getHeight: () => 8000,
          getAreaPixelMap(_, width, height) {
            assert.equal(width, 1000);
            assert.equal(height, 2000);
            return { release() { audit.push('bitmap'); } };
          },
          release() { audit.push('page' + i); }
        };
      }
    } },
    deviceInfo: { sdkApiVersion: 26 }, taskpool: { Task: { isCanceled: () => false,sendData:pos=>progress.push(pos) } },
    util: { generateRandomUUID: () => 'test' }
  });
  const data = new ArrayBuffer(32);
  assert.equal(await worker('/cache', data, [0,1,2]), '["raw one","scan","last"]');
  assert.deepEqual(audit.splice(0), ['close', 'page0', 'packer', 'bitmap', 'rgba', 'source', 'page1', 'page2', 'release', 'unlink']);
  assert.deepEqual(progress.splice(0),[1,2,3]);
  unreadable=1;
  assert.equal(await worker('/cache',data,[0,1,2]),'["raw one",null,"last"]');
  assert.deepEqual(audit.splice(0),['close','page0','page2','release','unlink']);
  unreadable=-1;
  assert.equal(await worker('/cache', data, [2]), '["last"]');
  assert.deepEqual(audit.splice(0), ['close', 'page2', 'release', 'unlink']);
  assert.equal(await worker('/cache', data, [0,2]), '["raw one","last"]');
  assert.deepEqual(audit.splice(0), ['close','page0','page2','release','unlink']);
  for (const ids of [[],[0,0],[2,1],[-1],[0.5],Array.from({length:21},(_,i)=>i)]) {
    assert.equal(await worker('/cache', data, ids), '');
  }
  assert.deepEqual(audit.splice(0), []);
  pages[0] = 'x'.repeat(32001);
  assert.equal(await worker('/cache', data, [0]), 'limit');
  assert.deepEqual(audit.splice(0), ['close', 'page0', 'release', 'unlink']);
}
function draftGuard(text) {
  const method = text.match(/^  private documentDraftTarget\([\s\S]*?^  \}/m)[0];
  const Panel = runInNewContext(stripTypeScriptTypes('class Shell {\n' + method + '\n}\nShell'));
  const page = { path: 'first.pdf' };
  let active = page, closes = 0;
  const ui = Object.assign(new Panel(), {
    snap: { filePreview: page }, hub: { snapshot: () => ({filePreview: active}) },
    sheet: 'files', sessionInput: { text: 'original' }, messageSessionCurrent: () => true, dictationActive: () => false,
    editSessionInput: value => { ui.sessionInput.text = value; },
    syncEditor() {}, closeSheet() { closes++; }
  });
  const insert = ui.documentDraftTarget();
  active = {...page};
  assert.equal(insert('first.pdf', 'old'), false);
  active = page;
  assert.equal(insert('another.pdf', 'not mine'), false);
  assert.equal(insert('first.pdf', 'new'), true);
  assert.equal(ui.sessionInput.text, 'original\nnew');
  assert.equal(ui.sessionInput.caret, ui.sessionInput.text.length);
  ui.sessionInput = { text: '' };
  assert.equal(insert('first.pdf', 'late'), false);
  assert.equal(closes, 1);
  assert.equal(ui.sheetDraftInserted, true);
}
const workerSource = read('PdfText');
await checkText(workerSource);
draftGuard(shell);
await test(preview, shell);
if (process.argv.includes('--self-test')) {
  assert.throws(() => draftGuard(shell.replace('this.sessionInput !== draft ||\n        this.sending || this.attachBusy', 'false ||\n        this.sending || this.attachBusy')), assert.AssertionError);
  await assert.rejects(checkText(workerSource.replace('pages.push(null);','')),assert.AssertionError);
  await assert.rejects(checkText(workerSource.replace('indices[i] <= indices[i - 1]', 'false')), assert.AssertionError);
  await assert.rejects(checkText(workerSource.replace('await bitmap.release();', '')), assert.AssertionError);
  assert.throws(() => verify(workspace.replaceAll('this.readDocument(path)', ''), preview));
  await assert.rejects(test(preview, shell.replace('return current() ? bytes : undefined;', 'return bytes;')), assert.AssertionError);
  await assert.rejects(test(preview.replace('target >= this.count', 'false'), shell), assert.AssertionError);
  await assert.rejects(test(preview.replace('if (path) { fs.unlink', 'if (false) { fs.unlink'), shell), assert.AssertionError);
}
console.log('PASS PDF preview: ownership, paging, password, detachment, private cache cleanup');
