#!/usr/bin/env node
import { createHash } from 'node:crypto';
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
  assert.match(ui,/this\.pdfControlsPath !== this\.page\.path &&\s+this\.officeFindPath !== this\.page\.path\) \{\s+MobileSheetActions\(\{ actionHeight: 44/);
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
  const timers = new Map();
  let nextTimer = 0;
  const { documentBuffer, PdfSource, Panel } = runInNewContext(code, {
    setTimeout(fn) { timers.set(++nextTimer, fn); return nextTimer; },
    clearTimeout(id) { timers.delete(id); },
    readPdfPages:()=>{}, $r:id=>({id}),
    taskpool:{Task:class {constructor(fn,cache,bytes,pages,fullPage,mixed){this.pages=pages;this.fullPage=fullPage;this.mixed=mixed;} onReceiveData(cb){this.notify=cb;}}, cancel(t){t.cancelled=true;},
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
    cryptoFramework: { createMd() {
      const hash = createHash('sha256');
      return { async update(blob) { hash.update(blob.data); }, async digest() { return {data:hash.digest()}; } };
    } },
    pdfService: { PageFit:{FIT_NONE:0}, ParseResult: { PARSE_SUCCESS: 0, PARSE_ERROR_PASSWORD: 3 } }
  });
  const bytes = Buffer.from('x%PDF-1.7y').subarray(1, 9);
  assert.equal(documentBuffer(bytes, 8).byteLength, 8);
  assert.equal(documentBuffer(Buffer.alloc(8), 8), undefined);
  assert.equal(documentBuffer(bytes, 9), undefined);
  const make = () => {
    const findLog = { searches: [], indices: [], clears: 0, index: 0 };
    const p = Object.assign(new Panel(), { byteSize: 8, read: async () => bytes,
      source: new PdfSource(), phase: 'loading', index: 0, count: 0, generation: 0, listening: false,
      findTotal: 0, findIndex: 0, findTicket: 0, findText: '', findLog,
      getUIContext: () => ({ getHostContext: () => ({ cacheDir: '/cache' }),
        getFocusController: () => ({ clearFocus() {}, requestFocus() {} }),
        getPromptAction: () => ({ showToast() {} }) }),
      controller: {
        registerPageChangedListener(fn) { this.listener = fn; },
        goToPage(n) { calls.push(n); this.listener(n); },
        getPageCount: () => 2,
        loadDocumentFromMemory: async data => { calls.push(data.byteLength); return 0; },
        loadDocument: async path => { calls.push('load ' + path); return 0; },
        releaseDocument: () => calls.push('release'),
        searchKey(text, listener) {
          findLog.searches.push({ text, listener });
          findLog.index = 0;
          if (!text) findLog.clears++;
        },
        clearSearch() { findLog.clears++; findLog.index = 0; },
        getSearchIndex() { return findLog.index; },
        setSearchIndex(index) { findLog.indices.push(index); findLog.index = index; }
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
  const dedupe = runInNewContext(stripTypeScriptTypes(model)+'\ndedupePdfPages', {Uint8Array,ArrayBuffer});
  assert.deepEqual(Array.from(dedupe(['Report\nAlpha\nPage 1','Report\nBeta\nPage 2','Report\nPage 2'])),
    ['Report\nAlpha\nPage 1','Beta\nPage 2','']);
  assert.deepEqual(Array.from(dedupe(['Head\nOnly',null,'Head\nLater'])),['Head\nOnly',null,'Later']);
  assert.deepEqual(Array.from(dedupe(['Repeated\nalpha','repeated  beta'])),['Repeated\nalpha','repeated  beta'],
    'different lines are not merged by case or spacing alone');
  const resume = async (key, contents=bytes) => {
    const doc=make();
    doc.readingKey=key;
    doc.read=async()=>contents;
    Object.assign(doc.controller,{
      registerScaleChangedListener(fn){ this.scale=fn; },
      registerScrollListener(fn){ this.scroll=fn; },
      setViewOffset(x,y){ this.offset=[x,y]; },
      setPageZoom(value){ this.zoom=value; },
      setPageFit(){},
      releaseDocument(){},
      async loadDocumentFromMemory(data,password,index){this.start=index;return 0;}
    });
    await doc.open();
    assert.equal(doc.phase,'ready');
    return doc;
  };
  const firstDoc=await resume('host-A/session-A/file');
  firstDoc.controller.listener(1);
  firstDoc.controller.scale(2.5);
  firstDoc.controller.scroll({offsetX:0.3,offsetY:0.7});
  firstDoc.controller.scroll({offsetX:NaN,offsetY:-1});
  firstDoc.aboutToDisappear();
  firstDoc.controller.listener(0);
  firstDoc.controller.scale(1);
  firstDoc.controller.scroll({offsetX:0,offsetY:0});
  const same=await resume('host-A/session-A/file');
  assert.equal(same.controller.start,1);
  assert.equal(same.index,1);
  assert.equal(same.controller.zoom,2.5);
  assert.deepEqual(same.controller.offset,[0.3,0.7]);
  same.controller.scroll({offsetX:0.25,offsetY:0.68});
  same.controller.scale(2.4);
  const restored=await resume('host-A/session-A/file');
  assert.deepEqual(restored.controller.offset,[0.3,0.7]);
  assert.equal(restored.controller.zoom,2.5);
  for(const key of ['host-A/session-B/file','host-B/session-A/file','host-A/session-A/other']){
    assert.equal((await resume(key)).controller.start,0);
  }
  const replacement=await resume('host-A/session-A/file',Buffer.from('%PDF-1.5'));
  assert.equal(replacement.controller.start,0);
  assert.equal(replacement.controller.zoom,undefined);
  assert.equal(replacement.controller.offset,undefined);
  for(let n=0;n<12;n++) (await resume('other'+n)).controller.listener(1);
  assert.equal((await resume('host-A/session-A/file')).controller.start,0);
  const draft=[],alerts=[],busy=[];
  const scan=make();
  scan.phase='ready';
  scan.onControlsChange=value=>busy.push(value);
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
  scan.choosePages('scan');
  assert.equal(busy.at(-1), true);
  scan.pageInput = '3,1';
  scan.confirmPages();
  await new Promise(setImmediate);
  assert.equal(activeTask.fullPage,true);
  assert.deepEqual(Array.from(activeTask.pages),[0,2]);
  finish('["mixed","photo"]');
  await new Promise(setImmediate);
  assert.equal(busy.at(-1), false);
  assert.equal(draft[1], 'Page 1\nmixed\n\nPage 3\nphoto');
  scan.count=1;
  scan.choosePages('range');
  await new Promise(setImmediate);
  assert.equal(activeTask.fullPage,false);
  finish('["text"]');
  await new Promise(setImmediate);
  scan.choosePages('scan');
  await new Promise(setImmediate);
  assert.equal(activeTask.fullPage,true);
  finish('["image"]');
  await new Promise(setImmediate);
  assert.deepEqual(draft.slice(2), ['Page 1\ntext','Page 1\nimage']);
  await new Promise(setImmediate);
  scan.count=3;
  scan.choosePages('mixed');
  scan.pageInput='1,2';
  scan.confirmPages();
  await new Promise(setImmediate);
  assert.equal(activeTask.fullPage,false);
  assert.equal(activeTask.mixed,true);
  assert.deepEqual(Array.from(activeTask.pages),[0,1]);
  finish('["页眉\\n正文 A\\n页脚","页眉\\n图片文字\\n页脚"]');
  await new Promise(setImmediate);
  assert.equal(draft[4], 'Page 1\n页眉\n正文 A\n页脚\n\nPage 2\n图片文字');
  const retryScan=scan.extract([0,1],false,true);
  await new Promise(setImmediate);
  finish('[null,"重试成功"]');
  await retryScan;
  assert.equal(scan.extracting,false);
  assert.equal(draft[5], 'Page 1\napp.string.mobile_pdf_page_failed\n\nPage 2\n重试成功');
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
  locked.retry();
  assert.equal(locked.phase, 'locked');
  const retry = make();
  let attempts = 0, listeners = 0;
  retry.controller.loadDocumentFromMemory = async () => ++attempts===1 ? 1 : 0;
  retry.controller.registerPageChangedListener = () => listeners++;
  await retry.open();
  assert.equal(retry.phase,'failed');
  retry.retry();
  retry.retry();
  await new Promise(setImmediate);
  assert.equal(retry.phase,'ready');
  assert.equal(attempts,2);
  assert.equal(listeners,1);
  retry.aboutToDisappear();
  assert.deepEqual(calls.splice(0), ['release','release']);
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
  assert.match(methods, /^\s*(?:private\s+)?startFind\(\)\s*:\s*void\s*\{/m);
  assert.match(methods, /^\s*(?:private\s+)?searchPdf\(text\s*:\s*string\)\s*:\s*void\s*\{/m);
  assert.match(methods, /^\s*(?:private\s+)?moveMatch\(delta\s*:\s*number\)\s*:\s*void\s*\{/m);
  assert.match(methods, /^\s*(?:private\s+)?closeFind\(\)\s*:\s*void\s*\{/m);
  for (const [name, type] of [['findTotal', 'number'], ['findIndex', 'number'], ['findTicket', 'number'], ['findText', 'string']]) {
    assert.match(implementation, new RegExp('(?:^|\\n)\\s*(?:@State\\s+)?(?:private\\s+)?' + name + '\\s*:\\s*' + type + '\\b'));
  }
  const readyPanel = () => {
    const panel = make();
    panel.phase = 'ready';
    panel.count = 2;
    panel.startFind();
    assert.equal(panel.findText, '');
    assert.equal(panel.findTotal, 0);
    assert.ok(panel.findIndex === 0 || panel.findIndex === -1);
    return panel;
  };
  const typed = readyPanel();
  typed.scheduleFind('In');
  typed.scheduleFind('Inventory');
  assert.equal(timers.size, 1);
  assert.equal(typed.findLog.searches.length, 0);
  const fire = timers.get(nextTimer);
  timers.clear();
  fire();
  assert.equal(typed.findLog.searches.at(-1).text, 'Inventory');
  typed.scheduleFind('Inventory A');
  typed.closeFind();
  assert.equal(timers.size, 0);
  const find = readyPanel();
  const findLog = find.findLog;
  find.searchPdf('alpha');
  assert.equal(findLog.searches.at(-1).text, 'alpha');
  assert.equal(typeof findLog.searches.at(-1).listener, 'function');
  const alphaListener = findLog.searches.at(-1).listener;
  assert.equal(find.findText, 'alpha');
  assert.equal(find.findTotal, 0);
  alphaListener(4);
  assert.equal(find.findTotal, 4);
  assert.equal(find.findIndex, 0);
  findLog.indices.length = 0;
  find.moveMatch(1);
  assert.equal(find.findIndex, 1);
  assert.deepEqual(findLog.indices, [1]);
  find.moveMatch(1);
  assert.equal(find.findIndex, 2);
  assert.deepEqual(findLog.indices, [1, 2]);
  find.moveMatch(1);
  assert.equal(find.findIndex, 3);
  assert.deepEqual(findLog.indices, [1, 2, 3]);
  find.moveMatch(1);
  assert.equal(find.findIndex, 0);
  assert.deepEqual(findLog.indices, [1, 2, 3, 0]);
  find.moveMatch(-1);
  assert.equal(find.findIndex, 3);
  assert.deepEqual(findLog.indices, [1, 2, 3, 0, 3]);
  const clearsBeforeEmpty = findLog.clears;
  find.searchPdf('');
  assert.equal(find.findText, '');
  assert.equal(find.findTotal, 0);
  assert.ok(find.findIndex === 0 || find.findIndex === -1);
  assert.ok(findLog.clears > clearsBeforeEmpty, 'empty keyword must clear native highlight');
  alphaListener(9);
  assert.equal(find.findTotal, 0);
  assert.ok(find.findIndex === 0 || find.findIndex === -1);
  findLog.indices.length = 0;
  find.moveMatch(1);
  assert.deepEqual(findLog.indices, []);
  find.searchPdf('beta');
  const betaListener = findLog.searches.at(-1).listener;
  find.searchPdf('gamma');
  const gammaListener = findLog.searches.at(-1).listener;
  assert.equal(find.findText, 'gamma');
  assert.equal(find.findTotal, 0);
  gammaListener(5);
  assert.equal(find.findTotal, 5);
  assert.equal(find.findIndex, 0);
  const staleBefore = findLog.indices.length;
  betaListener(9);
  assert.equal(find.findTotal, 5);
  assert.equal(find.findIndex, 0);
  assert.equal(find.findText, 'gamma');
  assert.equal(findLog.indices.length, staleBefore);
  findLog.indices.length = 0;
  find.moveMatch(-1);
  assert.equal(find.findIndex, 4);
  assert.deepEqual(findLog.indices, [4]);
  find.searchPdf('delta');
  const deltaListener = findLog.searches.at(-1).listener;
  const clearsBeforeClose = findLog.clears;
  find.closeFind();
  assert.equal(find.findText, '');
  assert.equal(find.findTotal, 0);
  assert.ok(find.findIndex === 0 || find.findIndex === -1);
  assert.ok(findLog.clears > clearsBeforeClose, 'closing find must clear native highlight');
  const closedIndices = findLog.indices.length;
  deltaListener(7);
  assert.equal(find.findTotal, 0);
  assert.equal(find.findText, '');
  assert.equal(findLog.indices.length, closedIndices);
  findLog.indices.length = 0;
  find.moveMatch(1);
  find.moveMatch(-1);
  assert.deepEqual(findLog.indices, []);
  const zero = readyPanel();
  const zeroLog = zero.findLog;
  zero.searchPdf('absent');
  const missListener = zeroLog.searches.at(-1).listener;
  missListener(0);
  assert.equal(zero.findTotal, 0);
  assert.ok(zero.findIndex === 0 || zero.findIndex === -1);
  assert.ok(!Number.isNaN(zero.findIndex));
  zeroLog.indices.length = 0;
  zero.moveMatch(1);
  zero.moveMatch(-1);
  assert.deepEqual(zeroLog.indices, []);
  assert.equal(zero.findTotal, 0);
  zero.searchPdf('present');
  zeroLog.searches.at(-1).listener(3);
  assert.equal(zero.findTotal, 3);
  assert.equal(zero.findIndex, 0);
  zeroLog.indices.length = 0;
  zero.moveMatch(-1);
  assert.equal(zero.findIndex, 2);
  assert.deepEqual(zeroLog.indices, [2]);
  const dead = readyPanel();
  const deadLog = dead.findLog;
  dead.searchPdf('term');
  const deadListener = deadLog.searches.at(-1).listener;
  const deadIndices = deadLog.indices.length;
  dead.aboutToDisappear();
  deadListener(6);
  assert.equal(dead.findTotal, 0);
  assert.ok(dead.findIndex === 0 || dead.findIndex === -1);
  assert.equal(deadLog.indices.length, deadIndices);
  const deadSearches = deadLog.searches.length;
  dead.searchPdf('after');
  assert.equal(deadLog.searches.length, deadSearches);
  dead.moveMatch(1);
  assert.equal(deadLog.indices.length, deadIndices);
}
async function checkText(source) {
  const audit = [],progress=[];
  let unreadable=-1, ocrOff=false, textCalls=0, ocrCalls=0;
  const pages = [' raw one ', '', 'last'];
  let smallPage = false;
  const recognized = ['ocr0', 'scan', 'ocr2'];
  const program = source.replace(/^import .*$/gm, '').replace('@Concurrent', '').replaceAll('@Concurrent', '').replaceAll('export ', '');
  const deviceInfo = { sdkApiVersion: 26 };
  const worker = runInNewContext(stripTypeScriptTypes(program) + '\nreadPdfPages', {
    fileIO: { openSync(path, flags, mode) {
      assert.equal(path, '/cache/dshm-text-test.pdf');
      assert.ok(flags & 0o200);
      assert.equal(mode, 0o600);
      return 5;
    } },
    fs: { OpenMode: { CREATE: 64, NOFOLLOW: 131072, WRITE_ONLY: 1 },
      writeSync: (_, b) => b.byteLength, closeSync() { audit.push('close'); }, unlinkSync() { audit.push('unlink'); } },
    canIUse: () => !ocrOff,
    textRecognition: { recognizeText: async ({pixelMap}) => {
      assert.equal(pixelMap.format, 'rgba');
      ocrCalls++;
      return { value: recognized[pixelMap.page] };
    }},
    image: {
      PixelMapFormat: { RGBA_8888: 'rgba' },
      createImagePacker: () => ({
        packToData: async (map, options) => { assert.equal(options.format, 'image/png'); return map; },
        release: async () => audit.push('packer')
      }),
      createImageSource: encoded => ({
        createPixelMap: async options => ({ format: options.desiredPixelFormat, page: encoded.page, release: async () => audit.push('rgba') }),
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
          getTextContent: () => { textCalls++; return pages[i]; }, getWidth: () => smallPage ? 580 : 4000, getHeight: () => smallPage ? 760 : 8000,
          getAreaPixelMap(_, width, height) {
            assert.equal(width, smallPage ? 1160 : 1000);
            assert.equal(height, smallPage ? 1520 : 2000);
            return { page: i, release() { audit.push('bitmap'); } };
          },
          release() { audit.push('page' + i); }
        };
      }
    } },
    deviceInfo, taskpool: { Task: { isCanceled: () => false,sendData:pos=>progress.push(pos) } },
    util: { generateRandomUUID: () => 'test' }
  });
  const data = new ArrayBuffer(32);
  assert.equal(await worker('/cache', data, [0,1,2]), '["raw one","scan","last"]');
  assert.equal(textCalls, 3);
  assert.equal(ocrCalls, 1);
  assert.deepEqual(audit.splice(0), ['close', 'page0', 'packer', 'bitmap', 'rgba', 'source', 'page1', 'page2', 'release', 'unlink']);
  assert.deepEqual(progress.splice(0),[1,2,3]);
  textCalls=0; ocrCalls=0;
  assert.equal(await worker('/cache', data, [0,1,2], false, true), '["raw one\\nocr0","scan","last\\nocr2"]');
  assert.equal(textCalls, 3);
  assert.equal(ocrCalls, 3);
  audit.splice(0); progress.splice(0);
  textCalls=0; ocrCalls=0;
  assert.equal(await worker('/cache', data, [0], false, true), '["raw one\\nocr0"]');
  assert.equal(textCalls, 1);
  assert.equal(ocrCalls, 1);
  assert.ok(audit.includes('packer') && audit.includes('release') && audit.includes('unlink'));
  audit.splice(0); progress.splice(0);
  textCalls=0; ocrCalls=0;
  pages[0]='重复行\n正文';
  recognized[0]='重复行\n图片标记';
  assert.equal(await worker('/cache', data, [0], false, true), '["重复行\\n正文\\n图片标记"]');
  pages[0]=' raw one ';
  recognized[0]='ocr0';
  textCalls=0; ocrCalls=0;
  audit.splice(0); progress.splice(0);
  assert.equal(await worker('/cache', data, [0,1,2], false), '["raw one","scan","last"]');
  assert.equal(textCalls, 3);
  assert.equal(ocrCalls, 1);
  audit.splice(0);
  textCalls=0; ocrCalls=0;
  assert.equal(await worker('/cache', data, [0,1,2], true), '["ocr0","scan","ocr2"]');
  assert.equal(textCalls, 0);
  assert.equal(ocrCalls, 3);
  assert.deepEqual(audit.splice(0), ['close', 'packer', 'bitmap', 'rgba', 'source', 'page0', 'packer', 'bitmap', 'rgba', 'source', 'page1', 'packer', 'bitmap', 'rgba', 'source', 'page2', 'release', 'unlink']);
  smallPage = true;
  assert.equal(await worker('/cache',data,[0,2],true),'["ocr0","ocr2"]');
  smallPage = false;
  audit.splice(0);
  ocrOff=true; textCalls=0; ocrCalls=0;
  assert.equal(await worker('/cache', data, [0], true), '[null]');
  assert.equal(textCalls, 0);
  assert.equal(ocrCalls, 0);
  assert.ok(audit.includes('release') && audit.includes('unlink') && !audit.includes('packer'));
  audit.splice(0);
  assert.equal(await worker('/cache', data, [0,1,2]), '["raw one",null,"last"]');
  assert.equal(ocrCalls, 0);
  assert.ok(!audit.includes('packer') && audit.includes('release') && audit.includes('unlink'));
  audit.splice(0);
  assert.equal(await worker('/cache', data, [0,2], false, true), '["raw one","last"]',
    'mixed mode keeps the text layer when OCR is unavailable');
  assert.equal(await worker('/cache', data, [1], false, true), '[null]');
  assert.equal(ocrCalls, 0);
  assert.ok(!audit.includes('packer') && audit.includes('release') && audit.includes('unlink'));
  audit.splice(0); ocrOff=false;
  deviceInfo.sdkApiVersion = 22;
  textCalls=0; ocrCalls=0;
  assert.equal(await worker('/cache', data, [0,2]), '["ocr0","ocr2"]');
  assert.equal(textCalls, 0);
  assert.equal(ocrCalls, 2);
  audit.splice(0);
  ocrOff=true; ocrCalls=0;
  assert.equal(await worker('/cache', data, [2]), '[null]');
  assert.equal(textCalls, 0);
  assert.equal(ocrCalls, 0);
  audit.splice(0); ocrOff=false;
  deviceInfo.sdkApiVersion = 26;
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
    sheet: 'files', archiveBlockStateFor:()=>0, sessionInput: { text: 'original' }, messageSessionCurrent: () => true, dictationActive: () => false,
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
  assert.equal(ui.sessionInput.text, '', 'a stale insert must not edit the replacement draft');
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
  await assert.rejects(checkText(workerSource.replace(/push\(null\)/g, "push('')")), assert.AssertionError);
  await assert.rejects(checkText(workerSource.replace(/deviceInfo\.sdkApiVersion\s*>=\s*23/, 'true')), assert.AssertionError);
  const fullPageBody = workerSource.indexOf('{', workerSource.indexOf('function readPdfPages'));
  const ignoreFullPage = workerSource.slice(0, fullPageBody + 1) +
    workerSource.slice(fullPageBody + 1).replace(/\bfullPage\b/g, 'false');
  await assert.rejects(checkText(ignoreFullPage), assert.AssertionError);
  assert.throws(() => verify(workspace.replaceAll('this.readDocument(path)', ''), preview));
  await assert.rejects(test(preview, shell.replace('return current() ? bytes : undefined;', 'return bytes;')), assert.AssertionError);
  await assert.rejects(test(preview.replace('ticket !== this.findTicket ||', 'false ||'), shell), assert.AssertionError);
  await assert.rejects(test(preview.replace('this.controller.setSearchIndex(target)', 'this.controller.setSearchIndex(0)'), shell), assert.AssertionError);
  await assert.rejects(test(preview.replace('target >= this.count', 'false'), shell), assert.AssertionError);
  await assert.rejects(test(preview.replace('if (path) { fs.unlink', 'if (false) { fs.unlink'), shell), assert.AssertionError);
}
console.log('PASS PDF preview: search, stale matches, wraparound, ownership, paging, password, detachment, private cache cleanup');
